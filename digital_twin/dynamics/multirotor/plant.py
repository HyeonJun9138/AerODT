"""A multirotor's six degrees of freedom, with every rotor, motor and the battery, in Python and numpy.

The state is the body's position and velocity (NED), its attitude (quaternion, body to NED), its body rates and the
speed of each rotor; a fixed step `dt` advances it by fourth-order Runge-Kutta, all rotors at once at each stage.

- Rotors (`rotor.RotorSet`): thrust and torque from the speed and the air at each hub (the body's air velocity plus
  omega x r), split into the part along the thrust axis and the part across the disc.
- Motors (`rotor.MotorSet`): the motor controllers hold the commanded speeds through a first-order speed loop, within
  each motor's peak torque and what the bus voltage leaves; their reaction torques turn the body, their rotors'
  angular momentum adds the gyroscopic moment. A failed motor gives no torque and its rotor runs down on its drag.
- Airframe: drag areas along the body axes acting at a drag centre; the rotor wake pushing down on the airframe
  (download), fading as forward speed carries the wake away.
- Skids: spring and damper contact points with Coulomb friction (regularised at low slip speed) on flat ground at
  NED z = 0.
- Battery: open-circuit voltage against state of charge, internal resistance; the bus voltage limits the motors.

Commands are rotor speeds (`{"rotor_speed_radps": [...]}`, rad/s). Units SI, NED, body forward-right-down.
"""

from math import asin, atan2, cos, degrees, hypot, radians, sin, sqrt

import numpy as np

from ..plant import FlightState
from .airframe import G, load
from .battery import Battery

RHO = 1.225


def _quaternion(roll, pitch, yaw):
    cr, sr, cp, sp, cy, sy = cos(roll / 2), sin(roll / 2), cos(pitch / 2), sin(pitch / 2), cos(yaw / 2), sin(yaw / 2)
    return (cr * cp * cy + sr * sp * sy, sr * cp * cy - cr * sp * sy, cr * sp * cy + sr * cp * sy,
            cr * cp * sy - sr * sp * cy)


def _rotation(qw, qx, qy, qz):
    """Body to NED."""
    return ((1 - 2 * (qy * qy + qz * qz), 2 * (qx * qy - qw * qz), 2 * (qx * qz + qw * qy)),
            (2 * (qx * qy + qw * qz), 1 - 2 * (qx * qx + qz * qz), 2 * (qy * qz - qw * qx)),
            (2 * (qx * qz - qw * qy), 2 * (qy * qz + qw * qx), 1 - 2 * (qx * qx + qy * qy)))


def euler(qw, qx, qy, qz):
    roll = atan2(2 * (qw * qx + qy * qz), 1 - 2 * (qx * qx + qy * qy))
    pitch = asin(max(-1.0, min(1.0, 2 * (qw * qy - qz * qx))))
    yaw = atan2(2 * (qw * qz + qx * qy), 1 - 2 * (qy * qy + qz * qz))
    return roll, pitch, yaw


class MultirotorPlant:
    engine = "multirotor_python"

    def __init__(self, model_id="volocity", *, dt=None, mass_kg=None, airframe=None):
        a = self.airframe = airframe if airframe is not None else load(model_id, mass_kg=mass_kg)
        self.dt = float(dt if dt is not None else a.profile["step_s"])
        self.n = n = a.rotor_count
        self.rx, self.ry, self.rz = (np.ascontiguousarray(a.hubs[:, k]) for k in range(3))
        self.ax, self.ay, self.az = (np.ascontiguousarray(a.axes[:, k]) for k in range(3))
        moment = np.cross(a.hubs, a.axes)
        self.mx, self.my, self.mz = (np.ascontiguousarray(moment[:, k]) for k in range(3))
        self.vertical = bool(np.allclose(a.axes, (0.0, 0.0, -1.0)))
        self.spin = a.spin.astype(float)
        self.mass = a.mass
        self.inertia = a.inertia
        self.inverse = np.linalg.inv(a.inertia)
        self.inertia_t = tuple(tuple(float(v) for v in row) for row in a.inertia)
        self.inverse_t = tuple(tuple(float(v) for v in row) for row in self.inverse)
        self.j_rotor = a.motors.inertia
        self.contacts = [tuple(float(v) for v in point) for point in a.contacts]
        self.reach = max(sqrt(sum(v * v for v in point)) for point in self.contacts) + 0.05
        skid = a.data["skids"]
        self.k_contact, self.c_contact = skid["stiffness_n_m"], skid["damping_n_s_m"]
        self.friction, self.slip = skid["friction"], skid["slip_regularisation_mps"]
        self.drag_area = a.drag_area_m2
        self.drag_centre = tuple(float(v) for v in a.drag_centre)
        self.battery = Battery(**a.data["battery"])
        self.reset()

    # ---- setting up

    def reset(self, *, altitude_m=0.0, north_m=0.0, east_m=0.0, heading_deg=0.0, velocity_ned_mps=(0.0, 0.0, 0.0),
              wind_ned_mps=(0.0, 0.0, 0.0), soc=1.0, rho=RHO, rotor_speed_radps=None):
        """On the skids at rest (altitude 0) or airborne with the rotors at the speeds that hold the weight.
        `altitude_m`: skid bottoms above the ground."""
        a = self.airframe
        self.time_s = 0.0
        self.rho = float(rho)
        self.wind = tuple(float(v) for v in wind_ned_mps)
        self.failed = np.zeros(self.n, bool)
        self.seized = np.zeros(self.n, bool)
        self.battery.reset(soc)
        q = _quaternion(0.0, 0.0, radians(heading_deg))
        grounded = altitude_m <= 0.0
        settle = a.weight / (len(self.contacts) * self.k_contact) if grounded else 0.0
        height = a.cg_height_m + max(0.0, altitude_m) - settle
        if rotor_speed_radps is None:
            rotor_speed_radps = 0.0 if grounded else a.hover_speed(self.rho)
        speeds = np.broadcast_to(np.asarray(rotor_speed_radps, float), (self.n,))
        self.x = np.concatenate([(north_m, east_m, -height), velocity_ned_mps, q, (0.0, 0.0, 0.0), speeds])
        self.targets = np.array(speeds)
        self._loads = None

    def set_wind(self, wind_ned_mps):
        if len(wind_ned_mps) != 3 or not all(np.isfinite(wind_ned_mps)):
            raise ValueError("북, 동, 하 방향 풍속이 필요합니다.")
        self.wind = tuple(float(v) for v in wind_ned_mps)

    def set_failed_rotors(self, rotors, *, seized=False):
        """Stop the motors of these rotors (indices; empty to repair them all). A failed motor leaves its rotor to run
        down on its own drag; `seized` stops the rotor at once (a seized bearing, a lost blade): its thrust is gone
        in an instant and its spin's angular momentum passes to the body."""
        mask = np.zeros(self.n, bool)
        for i in rotors:
            if not 0 <= int(i) < self.n:
                raise ValueError(f"로터 번호는 0~{self.n - 1}입니다.")
            mask[int(i)] = True
        if seized:
            stopping = mask & ~self.seized
            spin = self.j_rotor * self.spin[stopping] * self.x[13:][stopping]
            momentum = spin @ self.airframe.axes[stopping]  # body frame
            self.x[10:13] += self.inverse @ momentum
            self.x[13:][stopping] = 0.0
            self.seized = self.seized | stopping
        else:
            self.seized = self.seized & mask
        self.failed = mask
        self._loads = None

    # ---- the equations

    @property
    def bus_v(self):
        return self.battery.voltage_v

    def flow(self, x=None):
        """Axial and edgewise air speed at each hub (m/s): positive axial is the hub moving along its thrust axis."""
        x = self.x if x is None else x
        rot = _rotation(x[6], x[7], x[8], x[9])
        wn, we, wd = self.wind
        an, ae, ad = x[3] - wn, x[4] - we, x[5] - wd
        u = rot[0][0] * an + rot[1][0] * ae + rot[2][0] * ad
        v = rot[0][1] * an + rot[1][1] * ae + rot[2][1] * ad
        w = rot[0][2] * an + rot[1][2] * ae + rot[2][2] * ad
        p, q, r = x[10], x[11], x[12]
        hx = u + q * self.rz - r * self.ry
        hy = v + r * self.rx - p * self.rz
        hz = w + p * self.ry - q * self.rx
        if self.vertical:
            axial = -hz
            edge = np.sqrt(hx * hx + hy * hy)
        else:
            axial = hx * self.ax + hy * self.ay + hz * self.az
            edge = np.sqrt(np.maximum(hx * hx + hy * hy + hz * hz - axial * axial, 0.0))
        return rot, (u, v, w), axial, edge

    def _derivative(self, x, record=False):
        a = self.airframe
        rot, (u, v, w), axial, edge = self.flow(x)
        omega = x[13:]
        thrust, torque, _, induced = a.rotors.loads(omega, axial, edge, self.rho)
        motor = a.motors.torque(omega, self.targets, torque, self.battery.voltage_v, ~self.failed)
        d_omega = (motor - torque - a.motors.drag * omega) / self.j_rotor
        if self.seized.any():
            d_omega[self.seized] = 0.0
        lift = float(thrust.sum())
        spin_torque = self.spin * motor
        p, q, r = x[10], x[11], x[12]
        if self.vertical:
            fx, fy, fz = 0.0, 0.0, -lift
            nx, ny, nz = 0.0, 0.0, float(spin_torque.sum())
            hx, hy, hz = 0.0, 0.0, -self.j_rotor * float(self.spin @ omega)
        else:
            fx, fy, fz = float(thrust @ self.ax), float(thrust @ self.ay), float(thrust @ self.az)
            nx, ny, nz = -float(spin_torque @ self.ax), -float(spin_torque @ self.ay), -float(spin_torque @ self.az)
            h = self.j_rotor * self.spin * omega
            hx, hy, hz = float(h @ self.ax), float(h @ self.ay), float(h @ self.az)
        mx = float(thrust @ self.mx) + nx
        my = float(thrust @ self.my) + ny
        mz = float(thrust @ self.mz) + nz
        # Airframe drag at its centre, and the wake's download on the airframe.
        speed = sqrt(u * u + v * v + w * w)
        k = -0.5 * self.rho * speed
        dx, dy, dz = k * self.drag_area[0] * u, k * self.drag_area[1] * v, k * self.drag_area[2] * w
        down = a.download_share * lift / (1.0 + (u * u + v * v) / a.download_fade_mps**2)
        dz += down
        cx, cy, cz = self.drag_centre
        mx += cy * dz - cz * dy
        my += cz * dx - cx * dz
        mz += cx * dy - cy * dx
        fx, fy, fz = fx + dx, fy + dy, fz + dz
        an = (rot[0][0] * fx + rot[0][1] * fy + rot[0][2] * fz) / self.mass
        ae = (rot[1][0] * fx + rot[1][1] * fy + rot[1][2] * fz) / self.mass
        ad = (rot[2][0] * fx + rot[2][1] * fy + rot[2][2] * fz) / self.mass + G
        # Skids.
        contact = 0.0
        if -x[2] < self.reach:
            gn, ge, gd, gx, gy, gz, contact = self._skids(x, rot, p, q, r)
            an, ae, ad = an + gn / self.mass, ae + ge / self.mass, ad + gd / self.mass
            mx, my, mz = mx + gx, my + gy, mz + gz
        # Body rates: I dw/dt = M - w x (I w + H_rotors).
        i = self.inertia_t
        lx = i[0][0] * p + i[0][1] * q + i[0][2] * r + hx
        ly = i[1][0] * p + i[1][1] * q + i[1][2] * r + hy
        lz = i[2][0] * p + i[2][1] * q + i[2][2] * r + hz
        ex, ey, ez = mx - (q * lz - r * ly), my - (r * lx - p * lz), mz - (p * ly - q * lx)
        j = self.inverse_t
        qw, qx, qy, qz = x[6], x[7], x[8], x[9]
        out = np.empty_like(x)
        out[0], out[1], out[2] = x[3], x[4], x[5]
        out[3], out[4], out[5] = an, ae, ad
        out[6] = -0.5 * (qx * p + qy * q + qz * r)
        out[7] = 0.5 * (qw * p + qy * r - qz * q)
        out[8] = 0.5 * (qw * q - qx * r + qz * p)
        out[9] = 0.5 * (qw * r + qx * q - qy * p)
        out[10] = j[0][0] * ex + j[0][1] * ey + j[0][2] * ez
        out[11] = j[1][0] * ex + j[1][1] * ey + j[1][2] * ez
        out[12] = j[2][0] * ex + j[2][1] * ey + j[2][2] * ez
        out[13:] = d_omega
        power = float(a.motors.bus_power(omega, motor).sum())
        if record:
            self._loads = dict(thrust=thrust, torque=torque, motor=motor, axial=axial, edge=edge, induced=induced,
                               contact=contact, download=down, drag=(dx, dy, dz - down), power=power,
                               accel=(an, ae, ad))
        return out, power

    def _skids(self, x, rot, p, q, r):
        """Ground loads (NED force, body moment) and the total normal force."""
        fn = fe = fd = gx = gy = gz = total = 0.0
        for cx, cy, cz in self.contacts:
            depth = x[2] + rot[2][0] * cx + rot[2][1] * cy + rot[2][2] * cz
            if depth <= 0.0:
                continue
            # Velocity of the point: v + R (w x c).
            wx, wy, wz = q * cz - r * cy, r * cx - p * cz, p * cy - q * cx
            vn = x[3] + rot[0][0] * wx + rot[0][1] * wy + rot[0][2] * wz
            ve = x[4] + rot[1][0] * wx + rot[1][1] * wy + rot[1][2] * wz
            vd = x[5] + rot[2][0] * wx + rot[2][1] * wy + rot[2][2] * wz
            normal = self.k_contact * depth + self.c_contact * vd
            if normal <= 0.0:
                continue
            slip = hypot(vn, ve)
            grip = -self.friction * normal / max(slip, self.slip)
            pn, pe, pd = grip * vn, grip * ve, -normal
            # To body, then c x F.
            bx = rot[0][0] * pn + rot[1][0] * pe + rot[2][0] * pd
            by = rot[0][1] * pn + rot[1][1] * pe + rot[2][1] * pd
            bz = rot[0][2] * pn + rot[1][2] * pe + rot[2][2] * pd
            gx += cy * bz - cz * by
            gy += cz * bx - cx * bz
            gz += cx * by - cy * bx
            fn, fe, fd, total = fn + pn, fe + pe, fd + pd, total + normal
        return fn, fe, fd, gx, gy, gz, total

    # ---- stepping

    def step(self, controls=None):
        if controls is not None:
            speeds = controls.get("rotor_speed_radps") if hasattr(controls, "get") else controls
            if speeds is not None:
                self.targets = np.clip(np.asarray(speeds, float), 0.0, None)
        dt, x = self.dt, self.x
        k1, p1 = self._derivative(x, record=True)
        k2, p2 = self._derivative(x + 0.5 * dt * k1)
        k3, p3 = self._derivative(x + 0.5 * dt * k2)
        k4, p4 = self._derivative(x + dt * k3)
        x = x + dt / 6.0 * (k1 + 2.0 * k2 + 2.0 * k3 + k4)
        x[6:10] /= sqrt(float(x[6:10] @ x[6:10]))
        np.maximum(x[13:], 0.0, out=x[13:])
        self.x = x
        self.battery.draw((p1 + 2.0 * p2 + 2.0 * p3 + p4) / 6.0 + self.airframe.hotel_load_w, dt)
        self.time_s += dt

    # ---- reading

    def loads(self):
        """The loads recorded at the start of the last step (thrust, torque, motor torque, inflow, contact, download,
        drag, bus power, acceleration), worked out for the present state if no step has been taken."""
        if self._loads is None:
            self._derivative(self.x, record=True)
        return self._loads

    @property
    def attitude(self):
        return euler(*self.x[6:10])

    @property
    def on_ground(self):
        return self._loads is not None and self._loads["contact"] > 0.0

    def state(self):
        x = self.x
        rot, air, _, _ = self.flow()
        vn, ve, vd = x[3], x[4], x[5]
        ground_body = tuple(rot[0][k] * vn + rot[1][k] * ve + rot[2][k] * vd for k in range(3))
        u, v, w = air
        speed = sqrt(u * u + v * v + w * w)
        return FlightState(
            time_s=self.time_s, position_ned_m=(float(x[0]), float(x[1]), float(x[2])),
            velocity_ned_mps=(float(vn), float(ve), float(vd)), velocity_body_mps=tuple(map(float, ground_body)),
            attitude_rad=self.attitude, rates_radps=(float(x[10]), float(x[11]), float(x[12])),
            airspeed_mps=speed, alpha_rad=atan2(w, u) if abs(u) > 1e-9 or abs(w) > 1e-9 else 0.0,
            beta_rad=asin(max(-1.0, min(1.0, v / speed))) if speed > 1e-9 else 0.0, on_ground=self.on_ground)

    def telemetry(self):
        """Rotor by rotor, the battery and the totals, at the start of the last step (the loads of the present state
        if no step has been taken)."""
        loads, a, b = self.loads(), self.airframe, self.battery
        omega = self.x[13:]
        b_power = a.motors.bus_power(omega, loads["motor"])
        return dict(
            rotor_speed_radps=omega.copy(), rotor_rpm=omega * 30.0 / np.pi, target_rpm=self.targets * 30.0 / np.pi,
            thrust_n=loads["thrust"].copy(), aero_torque_nm=loads["torque"].copy(), motor_torque_nm=loads["motor"].copy(),
            motor_bus_power_w=b_power, axial_inflow_mps=loads["axial"].copy(), edgewise_mps=loads["edge"].copy(),
            induced_mps=loads["induced"].copy(), failed=self.failed.copy(), seized=self.seized.copy(),
            thrust_total_n=float(loads["thrust"].sum()),
            download_n=loads["download"], airframe_drag_body_n=loads["drag"], contact_normal_n=loads["contact"],
            accel_ned_mps2=loads["accel"],
            battery=dict(soc=b.soc, voltage_v=b.voltage_v, ocv_v=b.ocv(), current_a=b.current_a, power_w=b.power_w,
                         energy_wh=b.energy_wh, charge_ah=b.charge_ah, cell_v=b.cell_v, enabled=b.enabled))
