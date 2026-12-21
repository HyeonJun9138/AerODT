"""A multirotor flown by AeroDT's multirotor law on the Python plant, in the shape of DroneSim's runtime.

`MultirotorRuntime` answers what `communication.python.drone_runtime.DroneRuntime` answers (`observe`, `step`,
`set_wind`, `model_info`, `set_cruise`, `step_camera_imu`, `close`, `wind_ned_mps`, `live_wind`), so DroneSim's
flight layer can fly it as it flies the native airframes. The pilot layer is the native one's (`ShapeVelocity`,
drone_runtime.cpp): the velocity command is slewed by the aircraft's pilot response, a hover point is caught and
held once the pilot lets go, the altitude is held when no climb is asked for, and on the skids with no climb asked
for the rotors stop. Below it the control law (`multirotor_controller.MultirotorController`) and the plant
(`plant.MultirotorPlant`) run at the package's steps.

What the native observation has, this one has under the same names (local north, east and up; the altitude is zero
on the skids); `rotors_rpm` has every rotor, in the package's rotor order (`model_info()["rotor_ids"]`), and
`battery_pct` the plant's state of charge. `multirotor` holds the rest: rotor by rotor thrust, torque, power and
failure, the battery, the power drawn, the wind and the law's diagnostics.

`set_failed_rotors` stops motors; the motor controllers report it to the law after the package's
`fault.report_delay_s`, and until then the law keeps asking those rotors for thrust.

The wind is a base wind and a profile, as on the VDT runtimes (`Kp2Wind`): steady, gusts or veering gusts with
up and down drafts, the same repeatable gusts on the simulation clock (`vdt_kp2.wind_at`). `set_wind` changes the
base and keeps the profile; `change_wind` changes both. `wind_ned_mps` is the base wind, and the observation's
`multirotor.wind` the air at the aircraft now.
"""

from math import atan2, cos, degrees, exp, hypot, isfinite, pi, radians, sin, sqrt
from threading import Lock

import numpy as np

from digital_twin.runtime.vdt_kp2 import wind_at
from digital_twin.simulation.control.simple_flight.multirotor_controller import MultirotorController

from .plant import MultirotorPlant

WIND_PROFILES = ("steady", "gust", "veer")

WGS84_A, WGS84_E2 = 6378137.0, 0.0066943799901413165
FIELD_NORTH_UT, FIELD_DOWN_UT = 30.6, 39.4  # Seoul (WMM 2025), as the VDT runtime's magnetometer
RANGEFINDER_MAX_M = 40.0


def _limit_length(x, y, length):
    norm = hypot(x, y)
    if norm <= length or norm == 0.0:
        return x, y
    return x * length / norm, y * length / norm


def _slew(value, target, delta):
    return value + max(-delta, min(delta, target - value))


class MultirotorRuntime:
    """One independently stepped multirotor. Velocities are local north, east and up (m/s)."""

    live_wind = True

    def __init__(self, model_id="volocity", *, heading_deg=0.0, home=(37.5665, 126.9780, 38.0),
                 wind_ned_mps=(0.0, 0.0, 0.0), wind_profile="steady", mass_kg=None, law_factory=None, dt=None,
                 altitude_m=0.0):
        """`altitude_m` above zero starts the flight hovering there instead of on the skids; `law_factory` builds the
        attitude law from the inertia tensor (`communication.python.vdt_control.VdtSimpleFlight` flies the C++ law)."""
        if len(home) != 3 or len(wind_ned_mps) != 3:
            raise ValueError("GPS origin and wind must each have three components.")
        if not all(isfinite(float(v)) for v in (*home, *wind_ned_mps, heading_deg, altitude_m)) or altitude_m < 0:
            raise ValueError("GPS origin, wind, heading and altitude must be finite.")
        if wind_profile not in WIND_PROFILES:
            raise ValueError("일정풍, 돌풍 또는 풍향 변화 돌풍을 선택하세요.")
        self.wind_profile = wind_profile
        self.wind_start_tick = 0
        self._lock = Lock()
        self.model_id = model_id
        self.plant = plant = MultirotorPlant(model_id, mass_kg=mass_kg, dt=dt)
        a = self.airframe = plant.airframe
        self.profile = a.profile
        self.dt = plant.dt
        self.control_ticks = max(1, round(self.profile["control_step_s"] / self.dt))
        self.control_dt = self.control_ticks * self.dt
        self.response = self.profile["pilot_response"]
        self.home = tuple(float(v) for v in home)
        lat = radians(self.home[0])
        normal = 1 - WGS84_E2 * sin(lat) ** 2
        self.m_per_lat = pi / 180 * WGS84_A * (1 - WGS84_E2) / normal**1.5
        self.m_per_lon = pi / 180 * WGS84_A * cos(lat) / sqrt(normal)
        self.wind_ned_mps = tuple(float(v) for v in wind_ned_mps)
        plant.reset(altitude_m=0.0, heading_deg=heading_deg, wind_ned_mps=self.wind_ned_mps)
        law = law_factory(tuple(float(v) for v in a.inertia.ravel())) if law_factory else None
        self.controller = MultirotorController(a, law, radians(heading_deg))
        for _ in range(round(0.5 / self.dt)):  # settle onto the skids
            plant.step()
        self.datum = -float(plant.x[2])  # centre of gravity height on the skids: altitude zero
        if altitude_m > 0:
            plant.reset(altitude_m=altitude_m + self.datum - a.cg_height_m, heading_deg=heading_deg,
                        wind_ned_mps=self.wind_ned_mps)
        plant.time_s = 0.0
        # The law flies on an estimate of the wind (an air data estimate lags the gusts), not the wind itself.
        self.wind_estimate = self.wind_ned_mps
        self.wind_filter_s = self.profile["estimator"]["wind_time_constant_s"]
        self.landed = altitude_m <= 0
        self.tick = 0
        self.remainder_ns = 0
        self.step_ns = round(self.dt * 1e9)
        self.fault_seen = np.zeros(a.rotor_count, bool)
        self.fault_since = {}
        self._reset_pilot()
        self.imu_sequence = 0

    # ---- the pilot layer (drone_runtime.cpp ShapeVelocity)

    def _reset_pilot(self):
        self.command_velocity = [0.0, 0.0, 0.0]  # NED
        self.commanded_yaw_rate = 0.0
        self.hover_point = None
        self.altitude_hold = None
        self.controller.reset_heading(self.plant.attitude[2])

    def _shape(self, north, east, climb, dt):
        x = self.plant.x
        r = self.response
        cn, ce, cd = self.command_velocity
        change_n, change_e = north - cn, east - ce
        rate = r["brake_mps2"] if change_n * cn + change_e * ce < 0 else r["acceleration_mps2"]
        step_n, step_e = _limit_length(change_n, change_e, rate * dt)
        cn, ce = cn + step_n, ce + step_e
        cd = _slew(cd, -climb, r["vertical_mps2"] * dt)
        self.command_velocity = [cn, ce, cd]
        response = r["response_time_s"]
        pn, pe = _limit_length(north - cn, east - ce, rate * 0.8 * response)
        hold_n = hold_e = 0.0
        if north * north + east * east > 1e-8:
            self.hover_point = None
        elif self.hover_point is None and cn * cn + ce * ce < 0.01:
            vn, ve = x[3], x[4]
            accel = self.plant.loads()["accel"]
            if vn * vn + ve * ve < 0.06 or (vn * vn + ve * ve < 1.5**2 and accel[0] ** 2 + accel[1] ** 2 < 0.01):
                self.hover_point = (x[0] + vn * response, x[1] + ve * response)
        if self.hover_point is not None:
            hold_n, hold_e = _limit_length((self.hover_point[0] - x[0]) * 0.65, (self.hover_point[1] - x[1]) * 0.65, 1.5)
        vertical = 0.0
        if abs(climb) > 1e-4:
            self.altitude_hold = None
        elif self.altitude_hold is None and abs(cd) < 0.06 and abs(x[5]) < 0.16 and not self._grounded():
            self.altitude_hold = float(x[2])
        if self.altitude_hold is not None:
            vertical = max(-0.85, min(0.85, (self.altitude_hold - x[2]) * 0.65))
        return cn + pn + hold_n, ce + pe + hold_e, -(cd + vertical)

    # ---- one control step and the physics steps it covers

    def _grounded(self):
        """On the skids: the ground carries weight and the aircraft is all but still."""
        x = self.plant.x
        # Plain bools: the observation goes to the browser as JSON, which has no numpy types.
        return bool(float(self.plant.loads()["contact"]) > 0.05 * self.airframe.weight and float(x[3:6] @ x[3:6]) < 0.25)

    def _report_faults(self):
        plant, delay = self.plant, self.profile["fault"]["report_delay_s"]
        for i in np.flatnonzero(plant.failed != self.fault_seen):
            self.fault_since[int(i)] = plant.time_s
        self.fault_seen = plant.failed.copy()
        reported = self.controller.failed.copy()
        for i, since in list(self.fault_since.items()):
            if plant.time_s - since >= delay - 1e-9:
                reported[i] = bool(plant.failed[i])
                del self.fault_since[i]
        self.controller.set_failed_rotors(reported)

    def feedback(self, dt=0.0):
        """What the law reads: the state, the rotors' inflow and the bus voltage, measured; the wind, estimated
        (`dt`: the time since the last estimate)."""
        plant = self.plant
        share = 1.0 - exp(-dt / self.wind_filter_s) if self.wind_filter_s > 0 else 1.0
        self.wind_estimate = tuple(e + share * (w - e) for e, w in zip(self.wind_estimate, plant.wind))
        _, _, axial, edge = plant.flow()
        x = plant.x
        return dict(angles=plant.attitude, rates=(float(x[10]), float(x[11]), float(x[12])),
                    velocity_ned=(float(x[3]), float(x[4]), float(x[5])), wind_ned=self.wind_estimate, rho=plant.rho,
                    rotor_axial_mps=axial, rotor_edge_mps=edge, rotor_speed_radps=x[13:], bus_v=plant.bus_v)

    def _control(self, north, east, climb, yaw_rate_deg):
        self._report_faults()
        if climb > 0:
            self.landed = False
        elif self.landed or self.plant.loads()["contact"] > 0.0:
            # On the skids with no climb asked for, the rotors stop, and they stay stopped until a climb is asked
            # for: a bounce as the skids take the weight must not lift the aircraft back into a hover.
            self.landed = True
            self._reset_pilot()
            self.plant.targets = np.zeros(self.airframe.rotor_count)
            return
        dt = self.control_dt
        r = self.response
        self.commanded_yaw_rate = _slew(self.commanded_yaw_rate, yaw_rate_deg, r["yaw_acceleration_deg_s2"] * dt)
        north, east, up = self._shape(north, east, climb, dt)
        self.plant.targets = self.controller.update(self.feedback(dt), (north, east, up, self.commanded_yaw_rate), dt)

    def _update_wind(self):
        """The air at the aircraft now: the base wind, or its gusts on the simulation clock."""
        if self.wind_profile != "steady":
            seconds = (self.tick - self.wind_start_tick) * self.dt
            self.plant.set_wind(wind_at(self.wind_ned_mps, self.wind_profile, seconds))

    def _advance(self, north, east, climb, yaw_rate_deg, elapsed_s):
        self.remainder_ns += round(elapsed_s * 1e9)
        while self.remainder_ns >= self.step_ns:
            if self.tick % self.control_ticks == 0:
                self._update_wind()
                self._control(north, east, climb, yaw_rate_deg)
            self.plant.step()
            self.tick += 1
            self.remainder_ns -= self.step_ns

    # ---- DroneRuntime's surface

    def _require_open(self):
        if self.plant is None:
            raise RuntimeError("Drone runtime is closed.")

    @staticmethod
    def _check_command(north, east, climb, yaw_rate_deg_s, elapsed_s):
        values = (north, east, climb, yaw_rate_deg_s, elapsed_s)
        if (not all(isinstance(v, (int, float)) and isfinite(v) for v in values) or not 0 <= elapsed_s <= 30
                or sqrt(north * north + east * east + climb * climb) > 100 or abs(yaw_rate_deg_s) > 720):
            raise ValueError("Drone command outside native bounds.")

    def set_wind(self, velocity):
        """A new base wind (north, east, down), the profile kept: its gusts start again from it."""
        with self._lock:
            self._require_open()
            self._change_wind(velocity, self.wind_profile)

    def change_wind(self, base, profile):
        """A new base wind and profile ("steady", "gust" or "veer"), as the VDT runtimes take them."""
        with self._lock:
            self._require_open()
            self._change_wind(base, profile)

    def _change_wind(self, base, profile):
        if profile not in WIND_PROFILES:
            raise ValueError("일정풍, 돌풍 또는 풍향 변화 돌풍을 선택하세요.")
        self.plant.set_wind(base)
        self.wind_ned_mps, self.wind_profile, self.wind_start_tick = self.plant.wind, profile, self.tick

    def set_failed_rotors(self, rotors, *, seized=False):
        """Stop these rotors' motors (indices into `model_info()["rotor_ids"]`; empty to repair them). `seized` stops
        the rotors themselves at once (a seized bearing, a lost blade) instead of letting them run down."""
        with self._lock:
            self._require_open()
            self.plant.set_failed_rotors(rotors, seized=seized)
            return self._observe()

    def model_info(self):
        with self._lock:
            self._require_open()
            a = self.airframe
            return dict(model=a.id, airframe=f"multirotor-{a.rotor_count}", mass_kg=a.mass, step_ns=self.step_ns,
                        powered_rotor_count=a.rotor_count, tilt_count=0, rotor_ids=list(a.rotor_ids),
                        rotor_spin=["ccw" if s > 0 else "cw" for s in a.spin], engine=self.plant.engine,
                        controller="aerodt_multirotor")

    def set_cruise(self, enabled):
        """A multirotor has no wing to cruise on: asking for cruise is refused as the native runtime refuses it."""
        if not isinstance(enabled, bool):
            raise ValueError("Cruise command must be a boolean.")
        with self._lock:
            self._require_open()
            if enabled:
                raise ValueError("Cruise requires a winged VTOL.")
            return self._observe()

    def step(self, north_mps, east_mps, climb_mps, yaw_rate_deg_s, elapsed_s):
        with self._lock:
            self._require_open()
            self._check_command(north_mps, east_mps, climb_mps, yaw_rate_deg_s, elapsed_s)
            self._advance(north_mps, east_mps, climb_mps, yaw_rate_deg_s, elapsed_s)
            return self._observe()

    def step_camera_imu(self, command, elapsed_s):
        """Hold one velocity command, collecting an IMU sample each physics step."""
        with self._lock:
            self._require_open()
            self._check_command(*command, elapsed_s)
            samples = []
            self.remainder_ns += round(elapsed_s * 1e9)
            while self.remainder_ns >= self.step_ns:
                if self.tick % self.control_ticks == 0:
                    self._update_wind()
                    self._control(*command)
                self.plant.step()
                self.tick += 1
                self.remainder_ns -= self.step_ns
                imu = self._imu()
                samples.append((imu["sequence"], imu["time_s"], *imu["angular_velocity_radps"],
                                *imu["specific_force_mps2"]))
            return self._observe(), samples

    def observe(self):
        with self._lock:
            self._require_open()
            return self._observe()

    def close(self):
        with self._lock:
            self.plant = None

    def __enter__(self):
        return self

    def __exit__(self, exc_type, exc_value, traceback):
        self.close()

    # ---- what the flight reads

    def _imu(self):
        plant = self.plant
        x = plant.x
        rot = _rotation_from(x)
        an, ae, ad = plant.loads()["accel"]
        g = 9.80665
        specific = [rot[0][k] * an + rot[1][k] * ae + rot[2][k] * (ad - g) for k in range(3)]
        self.imu_sequence = self.tick
        return dict(sequence=self.tick, time_s=plant.time_s, orientation_wxyz=[float(v) for v in x[6:10]],
                    angular_velocity_radps=[float(v) for v in x[10:13]], specific_force_mps2=specific)

    def _observe(self):
        plant, a = self.plant, self.airframe
        x = plant.x
        loads = plant.telemetry()
        roll, pitch, yaw = plant.attitude
        grounded = bool(self.landed or self._grounded())
        height = -float(x[2])
        altitude = 0.0 if grounded else max(0.0, height - self.datum)
        rot = tuple(tuple(float(v) for v in row) for row in _rotation_from(x))
        n, e = float(x[0]), float(x[1])
        vn, ve, vd = float(x[3]), float(x[4]), float(x[5])
        time_s = plant.time_s
        sequence = self.tick
        field = [rot[0][k] * FIELD_NORTH_UT + rot[2][k] * FIELD_DOWN_UT for k in range(3)]
        msl = self.home[2] + height
        pressure = 101325.0 * (1.0 - msl / 44330.77) ** (1.0 / 0.190263)
        tilt = rot[2][2]
        distance = height / tilt if tilt > 0.2 else None
        valid = bool(distance is not None and distance <= RANGEFINDER_MAX_M)
        battery = loads["battery"]
        wn, we, wd = plant.wind
        failed = loads["failed"]
        c = self.controller
        _, air, _, _ = plant.flow()
        airspeed = sqrt(sum(v * v for v in air))
        return dict(
            time_s=time_s, north_m=n, east_m=e, altitude_m=altitude, north_mps=vn, east_mps=ve, climb_mps=-vd,
            heading_deg=degrees(yaw) % 360.0, pitch_deg=degrees(pitch), roll_deg=degrees(roll), grounded=grounded,
            rotors_rpm=[float(v) for v in loads["rotor_rpm"]], flight_regime="hover", wing_lift_n=0.0,
            airspeed_mps=airspeed, battery_pct=100.0 * battery["soc"],
            sensors=dict(
                imu=self._imu(),
                gps=dict(sequence=sequence, time_s=time_s, latitude_deg=self.home[0] + n / self.m_per_lat,
                         longitude_deg=self.home[1] + e / self.m_per_lon, altitude_m=msl,
                         velocity_ned_mps=[vn, ve, vd], has_3d_fix=True),
                barometer=dict(sequence=sequence, time_s=time_s, pressure_pa=pressure, altitude_m=msl),
                magnetometer=dict(sequence=sequence, time_s=time_s,
                                  heading_deg=degrees(atan2(-field[1], field[0])) % 360.0, field_body_ut=field),
                rangefinder=dict(sequence=sequence, time_s=time_s, distance_m=distance if valid else None,
                                 valid=valid)),
            multirotor=dict(
                model=a.id, engine=plant.engine, mass_kg=a.mass, rotor_ids=list(a.rotor_ids),
                rotors=dict(rpm=[float(v) for v in loads["rotor_rpm"]],
                            target_rpm=[float(v) for v in loads["target_rpm"]],
                            thrust_n=[float(v) for v in loads["thrust_n"]],
                            motor_torque_nm=[float(v) for v in loads["motor_torque_nm"]],
                            bus_power_w=[float(v) for v in loads["motor_bus_power_w"]],
                            axial_inflow_mps=[float(v) for v in loads["axial_inflow_mps"]],
                            failed=[bool(v) for v in failed], spin=["ccw" if s > 0 else "cw" for s in a.spin]),
                thrust_total_n=loads["thrust_total_n"], weight_n=a.weight, power_w=battery["power_w"],
                energy_wh=battery["energy_wh"],
                battery=dict(soc_pct=100.0 * battery["soc"], voltage_v=battery["voltage_v"],
                             ocv_v=battery["ocv_v"], current_a=battery["current_a"], power_w=battery["power_w"],
                             energy_wh=battery["energy_wh"], cell_v=battery["cell_v"],
                             enabled=bool(battery["enabled"])),
                wind=dict(ned_mps=[wn, we, wd], speed_mps=hypot(wn, we),
                          from_deg=degrees(atan2(-we, -wn)) % 360.0 if wn or we else 0.0,
                          base_ned_mps=list(self.wind_ned_mps), kind=self.wind_profile),
                rates_deg_s=[degrees(float(v)) for v in x[10:13]],
                control=dict(c.diagnostics, gains=dict(c.gains)),
            ),
        )


def _rotation_from(x):
    qw, qx, qy, qz = x[6], x[7], x[8], x[9]
    return ((1 - 2 * (qy * qy + qz * qz), 2 * (qx * qy - qw * qz), 2 * (qx * qz + qw * qy)),
            (2 * (qx * qy + qw * qz), 1 - 2 * (qx * qx + qz * qz), 2 * (qy * qz - qw * qx)),
            (2 * (qx * qz - qw * qy), 2 * (qy * qz + qw * qx), 1 - 2 * (qx * qx + qy * qy)))
