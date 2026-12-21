"""Velocity references, attitude and an all-rotor thrust allocation for a fixed-pitch multirotor.

The structure of AeroDT's controllers (SimpleFlight, `vdt_controller.Kp2Controller`), for an aircraft whose rotors
all point one way and change thrust only by speed:

1. Velocity: proportional loops on the horizontal and vertical velocity errors ask for an acceleration, within the
   profile's limits.
2. Force: with the mass, that acceleration less gravity and less the airframe's own aerodynamic force (the
   package's drag areas at the known air velocity, and the rotor wake's download on the airframe) is the force the
   rotors must give. Its direction is the attitude to fly; its share along the present thrust axis, the collective.
3. Attitude: a natural frequency and damping give the angular acceleration, and the torque is
   I alpha + omega x I omega (SimpleFlight's TrackAttitude: the law of `VdtSimpleFlight.torque`; `AttitudeLaw` below
   is the same formula in Python, and either can be passed in).
4. Allocation: the collective and the three moments are shared among the rotors within each rotor's thrust now
   (idle to top speed in its present inflow), by bounded weighted least squares nearest an equal share
   (`wls_allocation`). Yaw comes from the rotors' reaction torques and gives way first when the rotors run out.
   A rotor its motor controller reports failed has no thrust to give: its bounds are zero and the rest share the
   load.
5. Drive: each rotor's thrust becomes the speed that gives it in its present inflow (the rotor model's inverse),
   the motor controller's speed command.
"""

from math import atan2, cos, hypot, pi, radians, remainder, sin, sqrt

import numpy as np

from .wls_allocation import allocate

G = 9.80665


def wrap(angle):
    return remainder(angle, 2.0 * pi)


def limit(value, low, high):
    return low if value < low else high if value > high else value


def advance_heading(target, measured, increment, lead):
    """DroneSim's heading reference (`AdvanceHeading`, drone_runtime.cpp): it turns with the command but leads the
    nose by no more than `lead`, and a gust that swings the nose does not drag a held reference along."""
    error = wrap(target - measured)
    return wrap(target + limit(increment, min(0.0, -lead - error), max(0.0, lead - error)))


class AttitudeLaw:
    """SimpleFlight's TrackAttitude in Python: the same arguments and the same answer as `VdtSimpleFlight.torque`."""

    def __init__(self, inertia):
        if len(inertia) != 9:
            raise ValueError("관성 텐서는 9개 성분이어야 합니다.")
        self.inertia = tuple(float(v) for v in inertia)

    def torque(self, errors, rate_goal, rates, gains):
        wn, yaw_wn, damping = gains
        e0, e1, e2 = (wrap(v) for v in errors)
        w0, w1, w2 = rates
        a = (wn * wn * e0 + 2 * damping * wn * (rate_goal[0] - w0),
             wn * wn * e1 + 2 * damping * wn * (rate_goal[1] - w1),
             yaw_wn * yaw_wn * e2 + 2 * damping * yaw_wn * (rate_goal[2] - w2))
        i = self.inertia
        ia = (i[0] * a[0] + i[1] * a[1] + i[2] * a[2], i[3] * a[0] + i[4] * a[1] + i[5] * a[2],
              i[6] * a[0] + i[7] * a[1] + i[8] * a[2])
        iw = (i[0] * w0 + i[1] * w1 + i[2] * w2, i[3] * w0 + i[4] * w1 + i[5] * w2, i[6] * w0 + i[7] * w1 + i[8] * w2)
        return (ia[0] + w1 * iw[2] - w2 * iw[1], ia[1] + w2 * iw[0] - w0 * iw[2], ia[2] + w0 * iw[1] - w1 * iw[0])


def body_to_ned(roll, pitch, yaw):
    cr, sr, cp, sp, cy, sy = cos(roll), sin(roll), cos(pitch), sin(pitch), cos(yaw), sin(yaw)
    return ((cp * cy, sr * sp * cy - cr * sy, cr * sp * cy + sr * sy),
            (cp * sy, sr * sp * sy + cr * cy, cr * sp * sy - sr * cy),
            (-sp, sr * cp, cr * cp))


class MultirotorController:
    """One aircraft's control law. `update` takes the feedback and the velocity command each control step and
    returns the rotor speed commands (rad/s); `targets` keeps the thrusts it allocated."""

    def __init__(self, airframe, law=None, heading_rad=0.0):
        a = self.airframe = airframe
        self.profile = airframe.profile
        self.gains = dict(self.profile["gains"])
        self.limits = dict(self.profile["limits"])
        self.law = law if law is not None else AttitudeLaw(tuple(airframe.inertia.ravel()))
        n = airframe.rotor_count
        alloc = self.profile["allocation"]
        self.arm = float(alloc["moment_arm_m"])
        self.wrench_weights = np.array([alloc["weight_force"], alloc["weight_roll"], alloc["weight_pitch"],
                                        alloc["weight_yaw"]], float)
        self.gamma = float(alloc["gamma"])
        self.idle_share = float(alloc["idle_speed_share"])
        self.unit_moment = np.cross(airframe.hubs, airframe.axes)  # per newton of thrust, body frame
        self.heading = heading_rad
        self.last_yaw_rate = 0.0
        self.failed = np.zeros(n, bool)
        self.targets = np.zeros(n)
        self.speeds = np.zeros(n)
        self.working = None
        self.diagnostics = {}
        self.hover_speed = airframe.hover_speed()
        self.aero_coefficient = airframe.aero_torque_coefficient()

    def set_failed_rotors(self, failed):
        """The rotors the motor controllers report failed (indices or a mask); they are given no thrust."""
        mask = np.zeros(self.airframe.rotor_count, bool)
        if len(failed) and np.asarray(failed).dtype == bool:
            mask[:] = failed
        else:
            mask[list(failed)] = True
        if (mask != self.failed).any():
            self.working = None
        self.failed = mask

    def reset_heading(self, heading_rad):
        self.heading = heading_rad
        self.last_yaw_rate = 0.0

    def _air_force(self, rotation, air_ned, rho):
        """The airframe's drag (NED) at the air velocity, its moment about the centre of gravity (body), and the share
        of rotor thrust the wake pushes back down."""
        a = self.airframe
        u = sum(rotation[k][0] * air_ned[k] for k in range(3))
        v = sum(rotation[k][1] * air_ned[k] for k in range(3))
        w = sum(rotation[k][2] * air_ned[k] for k in range(3))
        speed = sqrt(u * u + v * v + w * w)
        q = -0.5 * rho * speed
        fx, fy, fz = q * a.drag_area_m2[0] * u, q * a.drag_area_m2[1] * v, q * a.drag_area_m2[2] * w
        drag = tuple(rotation[k][0] * fx + rotation[k][1] * fy + rotation[k][2] * fz for k in range(3))
        cx, cy, cz = a.drag_centre
        moment = (cy * fz - cz * fy, cz * fx - cx * fz, cx * fy - cy * fx)
        download = a.download_share / (1.0 + (u * u + v * v) / a.download_fade_mps**2)
        return drag, moment, download

    def update(self, s, command, dt):
        a, g, lim = self.airframe, self.gains, self.limits
        north, east, climb, yaw_rate_deg = command
        roll, pitch, yaw = s["angles"]
        vn, ve, vd = s["velocity_ned"]
        wind = s["wind_ned"]
        rho = s["rho"]
        rotation = body_to_ned(roll, pitch, yaw)
        # Heading: the commanded turn, never far ahead of the nose (the yaw authority of a large multirotor is small).
        yaw_rate = radians(limit(yaw_rate_deg, -lim["yaw_rate_deg_s"], lim["yaw_rate_deg_s"]))
        self.heading = advance_heading(self.heading, yaw, yaw_rate * dt, lim["heading_lead_rad"])
        # 1. Velocity. The horizontal command is held within the airspeed limit for the wind of the moment.
        air_n, air_e = north - wind[0], east - wind[1]
        air = hypot(air_n, air_e)
        if air > lim["max_airspeed_mps"]:
            scale = lim["max_airspeed_mps"] / air
            north, east = wind[0] + air_n * scale, wind[1] + air_e * scale
        climb = limit(climb, -lim["max_sink_mps"], lim["max_climb_mps"])
        an, ae = g["velocity_gain"] * (north - vn), g["velocity_gain"] * (east - ve)
        horizontal = hypot(an, ae)
        if horizontal > lim["horizontal_accel_mps2"]:
            an, ae = an * lim["horizontal_accel_mps2"] / horizontal, ae * lim["horizontal_accel_mps2"] / horizontal
        up = limit(g["vertical_gain"] * (climb + vd), -lim["sink_accel_mps2"], lim["climb_accel_mps2"])
        # 2. Force: what the rotors must give per kilogram, NED.
        drag, drag_moment, download = self._air_force(rotation, (vn - wind[0], ve - wind[1], vd - wind[2]), rho)
        fn, fe, fd = an - drag[0] / a.mass, ae - drag[1] / a.mass, -up - G - drag[2] / a.mass
        cy, sy = cos(yaw), sin(yaw)
        forward, right = fn * cy + fe * sy, -fn * sy + fe * cy
        tilt_limit = radians(lim["max_tilt_deg"])
        level = hypot(forward, right)
        if level > -fd * np.tan(tilt_limit):  # keep the vertical, lean no further than the tilt limit
            k = -fd * np.tan(tilt_limit) / level
            forward, right, fn, fe = forward * k, right * k, fn * k, fe * k
        total = sqrt(forward * forward + right * right + fd * fd)
        pitch_ref = atan2(-forward, -fd)
        roll_ref = atan2(right, hypot(forward, fd))
        axis = (-rotation[0][2], -rotation[1][2], -rotation[2][2])  # present thrust axis, NED
        along = max(fn * axis[0] + fe * axis[1] + fd * axis[2], 0.7 * total)
        collective = a.mass * along / (1.0 - download)
        # 3. Attitude, less the moment the airframe's own drag already gives (it acts above the centre of gravity).
        sr, cr, sp, cp = sin(roll), cos(roll), sin(pitch), cos(pitch)
        torque = self.law.torque((roll_ref - roll, pitch_ref - pitch, self.heading - yaw),
                                 (-yaw_rate * sp, yaw_rate * sr * cp, yaw_rate * cr * cp), s["rates"],
                                 (g["attitude_radps"], g["yaw_radps"], g["damping"]))
        # The commanded turn's own angular acceleration (the pilot layer slews the yaw rate): without it the heading
        # lags a starting turn by alpha / yaw_wn^2 and overshoots as the turn stops.
        yaw_accel = (yaw_rate - self.last_yaw_rate) / dt if dt > 0 else 0.0
        self.last_yaw_rate = yaw_rate
        torque = tuple(t - m + i * yaw_accel for t, m, i in zip(torque, drag_moment, a.inertia[:, 2]))
        # 4. Allocation within each rotor's thrust now.
        v_axial, v_edge = s["rotor_axial_mps"], s["rotor_edge_mps"]
        healthy = ~self.failed
        top = self.airframe.motors.top_speed(s["bus_v"], self.aero_coefficient)
        idle = self.idle_share * self.hover_speed
        rotors = a.rotors
        upper, top_torque, _, _ = rotors.loads(np.full(a.rotor_count, top), v_axial, v_edge, rho)
        lower = rotors.loads(np.full(a.rotor_count, idle), v_axial, v_edge, rho)[0]
        upper, lower = np.where(healthy, upper, 0.0), np.where(healthy, lower, 0.0)
        ratio = np.where(upper > 1.0, top_torque / np.maximum(upper, 1.0), 0.0)  # reaction torque per newton
        # Rows in comparable units: roll and pitch per the array's arm, yaw per the rotors' own torque-to-thrust
        # ratio (a fraction of a metre). On one scale a feasible yaw request would lose to the equal-share preference.
        yaw_arm = float(ratio[healthy].mean()) if healthy.any() else 1.0
        effect = np.empty((4, a.rotor_count))
        effect[0] = a.axes[:, 2]
        effect[1:] = (self.unit_moment - (a.spin * ratio)[:, None] * a.axes).T
        effect[1:3] /= self.arm
        effect[3] /= yaw_arm
        request = np.array([-collective, torque[0] / self.arm, torque[1] / self.arm, torque[2] / yaw_arm])
        residual = 0.0
        if self.failed.any() and "rotor_speed_radps" in s:
            # A failed rotor keeps turning for a while and still lifts. What it gives (from its measured speed) is
            # part of the wrench already, not the law's to allocate; its stopped motor gives no reaction torque.
            gone = self.failed
            lift = rotors.loads(np.asarray(s["rotor_speed_radps"])[gone], v_axial[gone], v_edge[gone], rho)[0]
            moment = self.unit_moment[gone].T @ lift
            request -= np.array([a.axes[gone, 2] @ lift, moment[0] / self.arm, moment[1] / self.arm, moment[2] / yaw_arm])
            residual = float(lift.sum())
        share = (collective - residual) / max(1, int(healthy.sum()))
        preferred = np.where(healthy, np.clip(share, lower, upper), 0.0)
        thrust, self.working, solved = allocate(effect, request, lower, upper, preferred,
                                                wrench_weights=self.wrench_weights, gamma=self.gamma,
                                                start=self.targets, working=self.working)
        # 5. Drive.
        speeds = np.where(healthy, rotors.speed_for(thrust, v_axial, v_edge, rho), 0.0)
        self.targets, self.speeds = thrust, speeds
        achieved = effect @ thrust
        self.diagnostics = dict(
            attitude_ref_deg=[float(np.degrees(roll_ref)), float(np.degrees(pitch_ref)),
                              float(np.degrees(self.heading) % 360.0)],
            acceleration_ned_mps2=[float(an), float(ae), float(-up)], collective_n=float(collective),
            download_share=float(download), torque_nm=[float(t) for t in torque],
            achieved_torque_nm=[float(achieved[1]) * self.arm, float(achieved[2]) * self.arm, float(achieved[3]) * yaw_arm],
            saturated=int((thrust >= upper - 1e-6).sum() - (~healthy).sum()), solved=bool(solved),
            known_failed=[int(i) for i in np.flatnonzero(self.failed)])
        return speeds
