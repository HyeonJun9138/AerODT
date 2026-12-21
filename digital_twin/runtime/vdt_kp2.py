"""A single connection's KP2 six-DOF plant, driven from a fixed simulation clock."""

import math
from math import cos, degrees, pi, radians, sin
from digital_twin.model_library.vdt_kp2 import Kp2Definition, definition, PACKAGE, SURFACE_LIMIT, XML_SURFACES
from digital_twin.simulation.control.simple_flight.vdt_controller import Kp2Controller
from digital_twin.simulation.rotor_ground import disk_gain, disk_height
from digital_twin.simulation.vdt_electric import Battery, ElectricDrive, W_PER_FTLB_S, rotor_axial_speed

FT = 0.3048
LBF = 4.4482216152605
PSF = LBF / FT**2
CONTROL_DT = 0.02
WGS84_E2 = 0.0066943799901413165
WGS84_A = 6378137.0
ENG = tuple("propulsion/engine" + (f"[{i}]" if i else "") + "/" for i in range(4))
SURFACE = XML_SURFACES
DISKS = tuple(f"external_reactions/disk{i}/" for i in range(4))


def ticks_per_control(dt):
    """A controller sample must span a whole number of plant ticks in every KP-2 executor."""
    ratio = CONTROL_DT / dt if math.isfinite(dt) and dt > 0 else 0.
    if not math.isfinite(ratio) or ratio < 1 or abs(ratio - round(ratio)) > 1e-10:
        raise ValueError("물리 계산 주기가 20 ms 제어 주기를 정확히 나눠야 합니다.")
    return round(ratio)


def physics_steps(dt, remainder_s, elapsed_s):
    """Carry partial ticks across publications. Playback rate never changes the integrator."""
    total = remainder_s + elapsed_s
    count = int((total + 1e-12) / dt)
    return count, max(0., total - count * dt)


def wind_at(base_ned, profile, time_s):
    """Repeatable gusts at the aircraft, specified on the simulation clock."""
    if profile == "steady" or time_s <= 4.0:
        return base_ned
    event, phase = divmod(time_s - 4.0, 24.0)
    # Four seconds to peak, four at peak, four to recover, twelve at baseline.
    ramp = max(0.0, min(1.0, phase / 4.0, (12.0 - phase) / 4.0))
    envelope = 0.5 * (1.0 - cos(pi * ramp))
    n, e, d = base_ned
    speed = 1.0 + 0.5 * envelope
    if profile == "gust":
        return n * speed, e * speed, d
    signed = envelope if int(event) % 2 == 0 else -envelope
    angle = radians(45.0) * signed
    return (speed * (n * cos(angle) - e * sin(angle)),
            speed * (n * sin(angle) + e * cos(angle)),
            d - 0.2 * math.hypot(n, e) * signed)


def gps_latitude(geocentric, altitude):
    """Convert the VDT sensor latitude to the geodetic latitude used by Cesium."""
    latitude = geocentric
    for _ in range(3):
        normal = WGS84_A / math.sqrt(1 - WGS84_E2 * sin(latitude) ** 2)
        latitude = math.atan2(
            sin(geocentric), cos(geocentric) * (1 - WGS84_E2 * normal / (normal + altitude))
        )
    return degrees(latitude)


class Kp2Wind:
    """Both KP-2 plants accept a new wind between ticks without resetting the aircraft."""
    wind_start_tick = 0
    deck_frame = None

    def observe(self):
        state = self.observe_native()
        return self.deck_frame.locate(state) if self.deck_frame else state

    def depart_deck(self):
        self.deck_frame.release(self.observe_native())
        self.controller.track_wind = None
        self._apply_wind(getattr(self, "_site_wind", self.base_wind))

    def _apply_wind(self, wind):
        if self.deck_frame:
            self._site_wind = wind
            wind = self.deck_frame.to_native(*wind)
        self._set_wind(wind)

    def change_wind(self, base, profile, field=None):
        if len(base) != 3 or not all(map(math.isfinite, base)):
            raise ValueError("바람 벡터를 확인하세요.")
        if field is None and profile not in ("steady", "gust", "veer"):
            raise ValueError("바람 종류를 확인하세요.")
        self.base_wind, self.wind_profile = tuple(base), profile
        self.wind_field, self.local_field = field, getattr(field, "at_height", None)
        self.wind_start_tick = self.tick
        self._apply_wind(self.base_wind)

    def update_wind(self, height):
        seconds = (self.tick - self.wind_start_tick) * self.dt
        if self.local_field is not None:
            self._apply_wind(self.local_field(seconds, height))
        elif self.wind_field is not None:
            self._apply_wind(tuple(self.wind_field(seconds)))
        elif self.wind_profile != "steady":
            self._apply_wind(wind_at(self.base_wind, self.wind_profile, seconds))


class Kp2Runtime(Kp2Wind):
    def __init__(
        self,
        identifier,
        control_factory,
        *,
        heading_deg=0.0,
        home=(37.0, 127.0, 0.0),
        wind_ned_mps=(0.0, 0.0, 0.0),
        wind_profile="steady",
        aero_setup="flight_trim",
        aero_source=None,
        original_fdm=None,
        package=PACKAGE,
        wind_field=None,
    ):
        # `wind_field(time_s)` answers the air's velocity (north, east, down) itself; the profile then only names it.
        if wind_field is None and wind_profile not in ("steady", "gust", "veer"):
            raise ValueError("일정풍, 돌풍 또는 풍향 변화 돌풍을 선택하세요.")
        self.wind_field = wind_field
        if len(wind_ned_mps) != 3 or not all(map(math.isfinite, wind_ned_mps)):
            raise ValueError("북·동·하 방향 풍속이 필요합니다.")
        self.base_wind = tuple(wind_ned_mps)
        self.wind_profile = wind_profile
        if original_fdm is None:
            try:
                from jsbsim import FGFDMExec
            except ImportError as error:
                raise RuntimeError("대시보드 Python 환경에 JSBSim 1.2.3을 설치하세요.") from error
        else:
            FGFDMExec = original_fdm
        self.powertrain = "kfds" if original_fdm else "python"
        self.model = m = (definition(identifier, self.powertrain) if package == PACKAGE
                          else Kp2Definition(identifier, package, powertrain=self.powertrain))
        self.identifier = identifier
        self.fdm = f = FGFDMExec(str(package))
        f.set_debug_level(0)
        self.dt = 0.001 if original_fdm else 0.004
        self.control_ticks = ticks_per_control(self.dt)
        f.set_dt(self.dt)
        f["vdt/reference-shift-chords"] = 0.0
        if not f.load_model(identifier):
            raise RuntimeError("KP2 기체 정의를 불러오지 못했습니다.")
        lat, lon, elevation = home
        if aero_setup not in ("flight_trim", "source"):
            raise ValueError("공력 설정을 확인하세요.")
        self.reference_shift = m.estimated_pitch_shift(aero_source) if aero_setup == "flight_trim" else 0.
        f["vdt/reference-shift-chords"] = self.reference_shift
        f["ic/lat-geod-deg"], f["ic/long-gc-deg"] = lat, lon
        f["ic/terrain-elevation-ft"] = elevation / FT
        f["ic/h-agl-ft"], f["ic/psi-true-deg"] = (m.clearance + 0.035) / FT, heading_deg
        for side in ("left", "right"):
            f[f"fcs/tilt-{side}-cmd-rad"] = pi / 2
        for engine in ENG:
            f[engine + "constant-speed-mode"] = 0.0
        if not f.run_ic():
            raise RuntimeError("KP2 초기 조건을 적용하지 못했습니다.")
        # run_ic initializes the atmosphere, including its wind components.
        self._set_wind(self.base_wind)
        for _ in range(round(1.5 / self.dt)):
            f.run()
        # Each contact's compression parked with the rotors still: what carrying its share of the weight is.
        self.gear_rest = [f[f"gear/unit[{i}]/compression-ft"] * FT for i in range(4)]
        self.start = f.get_sim_time()
        self.lat, self.lon = f["position/lat-geod-deg"], f["position/long-gc-deg"]
        normal = 1 - WGS84_E2 * sin(radians(self.lat)) ** 2
        self.m_per_lat = pi / 180 * WGS84_A * (1 - WGS84_E2) / normal**1.5
        self.m_per_lon = pi / 180 * WGS84_A * cos(radians(self.lat)) / math.sqrt(normal)
        self.datum = f["position/h-agl-ft"] * FT
        ix, iy, iz, ixy, ixz, iyz = [
            f[f"inertia/{k}-slugs_ft2"] * 1.3558179483314 for k in ("ixx", "iyy", "izz", "ixy", "ixz", "iyz")
        ]
        inertia = (ix, ixy, ixz, ixy, iy, iyz, ixz, iyz, iz)
        self.controller = Kp2Controller(m, control_factory(inertia), radians(heading_deg), control_ticks=self.control_ticks)
        self.cell_reserve_v = None if original_fdm else m.profile.get("cell_voltage_reserve_v")
        if original_fdm:
            from digital_twin.simulation.vdt_original_drive import OriginalBattery, OriginalDrive

            self.battery = OriginalBattery(f)
            self.drives = [OriginalDrive(m, f, i) for i in range(4)]
        else:
            self.battery = Battery(m.battery)
            self.drives = [ElectricDrive(m) for _ in ENG]
        self.tick = 0
        self.remainder = 0.0
        self.raw_keys = ()
        self.catalog = frozenset(p.split(" (")[0] for p in f.get_property_catalog() if "(R" in p)
        if original_fdm:
            self.catalog = self.catalog.difference(
                drive.inverter + signal for drive in self.drives if not drive.is_esc
                for signal in ("voltage-loss", "voltage-input", "PWM")
            )
        self.ground_force = [0.] * 4
        self.ground_gain = [1.] * 4
        self.ground_enabled = aero_setup != "source" and all(e + "magnitude" in self.catalog for e in DISKS)
        self.local_field = getattr(wind_field, "at_height", None)
        self.controller.update(self.feedback(), (0.0, 0.0, 0.0, 0.0), CONTROL_DT)

    def _set_wind(self, wind):
        self.wind = wind
        for axis, value in zip(("north", "east", "down"), wind):
            self.fdm[f"atmosphere/wind-{axis}-fps"] = value / FT

    def _position(self):
        f = self.fdm
        return (
            (f["position/lat-geod-deg"] - self.lat) * self.m_per_lat,
            math.remainder(f["position/long-gc-deg"] - self.lon, 360) * self.m_per_lon,
        )

    def feedback(self):
        f = self.fdm
        front_tilts = tuple(90. - degrees(f[ENG[i] + "pitch-angle-rad"]) for i in (2, 0))
        return dict(
            angles=tuple(f["attitude/" + k] for k in ("phi-rad", "theta-rad", "psi-rad")),
            rates=tuple(f["velocities/" + k + "-rad_sec"] for k in "pqr"),
            velocity=(
                f["velocities/v-north-fps"] * FT,
                f["velocities/v-east-fps"] * FT,
                -f["velocities/v-down-fps"] * FT,
            ),
            body_air=tuple(f["velocities/" + k + "-aero-fps"] * FT for k in "uvw"),
            forward=f["velocities/u-aero-fps"] * FT,
            front_tilts=front_tilts,
            tilt_deg=sum(front_tilts) * .5,
            height=f["position/h-agl-ft"] * FT - self.datum,
            position=self._position(),
            grounded=bool(f["gear/wow"]),
            wind=tuple(f[f"atmosphere/total-wind-{axis}-fps"] * FT for axis in ("north", "east", "down")),
            available_rps=self.drives[0].available_rps,
            bus_v=self.battery.voltage,
            qbar=f["aero/qbar-psf"] * PSF,
            rho=f["atmosphere/rho-slugs_ft3"] * 515.3788184,
            thrust=tuple(f[e + "thrust-lbs"] * LBF + extra for e, extra in zip(ENG, self.ground_force)),
            rpm=tuple(f[e + "propeller-rpm"] for e in ENG),
            drag_torque=tuple(f[e + "propeller-torque-ftlb"] * W_PER_FTLB_S for e in ENG),
            aero_force=tuple(f[f"forces/fb{k}-aero-lbs"] * LBF for k in "xyz"),
            aero_moment=tuple(f[f"moments/{k}-aero-lbsft"] * W_PER_FTLB_S for k in "lmn"),
            surfaces=tuple(f[f"fcs/{s}-pos-deg"] / d for s, d in zip(SURFACE, self.model.surface_limits_deg)),
        )

    def _disk_forces(self, s):
        """Hold only the incremental force for this control period, at the actual hub."""
        height = s["height"] + self.datum
        if height > self.model.span + 1.5 * self.model.diameter and not any(self.ground_force):
            return
        roll, pitch, _ = s["angles"]
        left, right = map(radians, s["front_tilts"])
        for i, tilt in enumerate((right, 0., left, 0.)):
            x, up = sin(tilt), cos(tilt)
            free = s["thrust"][i] - self.ground_force[i]
            factor = disk_gain(height, roll, pitch, self.model.arms[i], .5*self.model.diameter,
                               x, up, s["body_air"], s["rates"], free, s["rho"])
            if factor == 1. and not self.ground_force[i]:
                continue
            self.ground_gain[i] = factor
            self.ground_force[i] = (factor - 1.) * free
            key = DISKS[i]
            self.fdm[key + "x"], self.fdm[key + "z"] = x, -up
            self.fdm[key + "magnitude"] = self.ground_force[i] / LBF

    def _control(self, command):
        f, control = self.fdm, self.controller
        s = self.feedback()
        control.update(s, command, CONTROL_DT)
        if self.ground_enabled:
            self._disk_forces(s)
        angles = tuple(radians(90. - tilt) for tilt in control.front_tilts)
        for name, v in zip(SURFACE, control.surfaces):
            f[f"fcs/{name}-cmd-norm"] = v
        if self.cell_reserve_v is not None:
            # Rotor power in hover scales with thrust^(3/2). Retain differential
            # thrust authority when the battery cannot supply all four requests.
            power_weights = [thrust ** 1.5 for thrust in control.targets]
            total_weight = sum(power_weights)
            budget = self.battery.discharge_budget(self.cell_reserve_v)
            for drive, share in zip(self.drives, power_weights):
                drive.bus_budget_a = budget * share / total_weight if total_weight else 0.
        for i, (eng, drive, arm, thrust) in enumerate(
            zip(ENG, self.drives, self.model.arms, control.targets)
        ):
            drive.duty_limit = control.rear_duty_limit if i in (1, 3) else 1.
            a = angles[1 if i == 0 else 0] if i in (0, 2) else pi / 2
            axial = rotor_axial_speed(s["body_air"], s["rates"], arm, cos(a), sin(a))
            drive.demand(thrust / self.ground_gain[i], axial, s["rho"], control.blade)
            f[eng + "blade-angle"] = control.blade

    def set_cruise(self, enabled):
        if not isinstance(enabled, bool):
            raise ValueError("순항 상태를 확인하세요.")
        self.controller.cruise = enabled
        self.controller.manual_tilt = None

    def step(self, north, east, climb, yaw, elapsed_s):
        if not all(math.isfinite(v) for v in (north, east, climb, yaw, elapsed_s)) or not 0 < elapsed_s <= 60:
            raise ValueError("조종 입력과 적분 시간을 확인하세요.")
        dt = self.dt
        steps, self.remainder = physics_steps(dt, self.remainder, elapsed_s)
        f = self.fdm
        for _ in range(steps):
            substep = self.tick % self.control_ticks
            if substep == 0:
                if self.wind_field is not None or self.wind_profile != "steady":
                    self.update_wind(f["position/h-agl-ft"] * FT if self.local_field else 0.)
                self._control((north, east, climb, yaw))
            left, right = self.controller.nacelles.angles[substep]
            f["fcs/tilt-left-cmd-rad"] = radians(90. - left)
            f["fcs/tilt-right-cmd-rad"] = radians(90. - right)
            supply = self.battery.voltage if self.battery.enabled else 0.0
            for i, (eng, drive) in enumerate(zip(ENG, self.drives)):
                fraction = drive.advance(
                    f[eng + "propeller-rpm"], f[eng + "propeller-power-ftlbps"] * W_PER_FTLB_S, supply, dt
                )
                f[f"fcs/throttle-cmd-norm[{i}]"] = fraction
            if not f.run():
                raise RuntimeError("KP2 적분이 중단됐습니다.")
            self.battery.advance(
                sum(d.bus_a for d in self.drives), dt, (f["atmosphere/T-R"] - 491.67) * 5 / 9
            )
            self.tick += 1
        return self.observe()

    def charge_on_deck(self, soc):
        # The KFDS pack is read-only. Never change only its displayed SOC.
        if self.powertrain != "python":
            raise ValueError("선택한 전동계는 충전 요청만 지원합니다.")
        self.battery.soc = min(1., max(self.battery.soc, soc))

    def observe_native(self):
        f, c = self.fdm, self.controller
        s = self.feedback()
        roll, pitch, yaw = map(degrees, s["angles"])
        left, right = map(radians, s["front_tilts"])
        motors = [
            {
                **d.telemetry(),
                "rpm": f[e + "propeller-rpm"],
                "motor_rpm": f[e + "engine-rpm"],
                "thrust_n": t,
                "advance_ratio": f[e + "advance-ratio"],
                "axial_inflow_mps": rotor_axial_speed(s["body_air"], s["rates"], arm, sin(angle), cos(angle)),
                "blade_deg": f[e + "blade-angle"],
                "tip_mach": f[e + "helical-tip-Mach"],
                "ct": f[e + "thrust-coefficient"],
                "induced_mps": f[e + "prop-induced-velocity_fps"] * FT,
                "prop_torque_nm": q,
                "prop_load_w": f[e + "propeller-power-ftlbps"] * W_PER_FTLB_S,
            }
            for e, d, t, q, arm, angle in zip(ENG, self.drives, s["thrust"], s["drag_torque"],
                                               self.model.arms, (right, 0., left, 0.))
        ]
        for i, motor in enumerate(motors):
            motor.update(hub_agl_m=disk_height(s["height"] + self.datum, *s["angles"][:2], self.model.arms[i]),
                         radius_m=.5 * self.model.diameter, ground_gain=self.ground_gain[i],
                         ground_force_n=self.ground_force[i], hub_body_m=self.model.arms[i])
        actual = 90. - s["tilt_deg"]
        regime = (
            ("cruise" if actual < 3 else "transition_to_cruise")
            if c.cruise
            else ("hover" if actual > 89 else "transition_to_hover")
        )
        n, e = s["position"]
        vn, ve, climb = s["velocity"]
        elapsed = self.tick * self.dt
        if not all(map(math.isfinite, (n, e, s["height"], roll, pitch, yaw))):
            raise RuntimeError("KP2 상태가 유한 범위를 벗어났습니다.")
        imu = dict(
            specific_force_mps2=[f[f"sensor/imu/accel{a}_fps2"] * FT for a in "XYZ"],
            angular_velocity_radps=[f[f"sensor/imu/gyro{a}_rps"] for a in "XYZ"],
        )
        latitude_gc, altitude = f["sensor/gps/lat_rad"], f["sensor/gps/alt_m"]
        gps = dict(
            latitude_deg=gps_latitude(latitude_gc, altitude),
            geocentric_latitude_deg=degrees(latitude_gc),
            longitude_deg=degrees(f["sensor/gps/long_rad"]),
            altitude_m=altitude,
            has_3d_fix=True,
            velocity_ned_mps=[f["sensor/gps/v" + axis + "_mps"] for axis in ("North", "East", "Down")],
        )
        baro = dict(
            pressure_pa=f["sensor/baro/press_static_psf"] * PSF,
            altitude_m=f["sensor/baro/press_alt"] * FT,
            temperature_c=f["sensor/baro/temp_C"],
        )
        aero = dict(
            alpha_deg=f["aero/alpha-deg"],
            beta_deg=f["aero/beta-deg"],
            qbar_pa=s["qbar"],
            rho_kg_m3=s["rho"],
            tas_mps=f["velocities/vtrue-fps"] * FT,
            lift_n=f["aero/force/LIFT"] * LBF,
            drag_n=f["aero/force/DRAG"] * LBF,
            force_body_n=s["aero_force"],
            moment_body_nm=s["aero_moment"],
        )
        wind_n, wind_e, wind_d = s["wind"]
        pack = self.battery.telemetry()
        if self.cell_reserve_v is not None:
            pack["discharge_limit_w"] = self.battery.discharge_limit_w(self.cell_reserve_v)
        params = {k: f[k] if math.isfinite(f[k]) else None for k in self.raw_keys}
        return dict(
            time_s=elapsed,
            altitude_m=max(0.0, s["height"]),
            north_m=n,
            east_m=e,
            north_mps=vn,
            east_mps=ve,
            climb_mps=climb,
            heading_deg=yaw % 360,
            roll_deg=roll,
            pitch_deg=pitch,
            grounded=s["grounded"],
            front_tilt_deg=actual,
            flight_regime=regime,
            airspeed_mps=aero["tas_mps"],
            wing_lift_n=aero["lift_n"],
            rotors_rpm=[motors[i]["rpm"] for i in (2, 0, 1, 3)],
            battery_pct=self.battery.soc * 100,
            sensors=dict(
                imu=imu,
                gps=gps,
                barometer=baro,
                magnetometer=dict(
                    field_body_ut=[f[f"sensor/imu/mag{k}_nT"] * 0.001 for k in "XYZ"],
                    heading_deg=degrees(math.atan2(-f["sensor/imu/magY_nT"], f["sensor/imu/magX_nT"])) % 360,
                ),
            ),
            vdt=dict(
                model=self.identifier,
                powertrain=self.powertrain,
                aero=aero,
                wind=dict(profile=self.wind_profile, ned_mps=s["wind"],
                          speed_mps=math.hypot(wind_n, wind_e),
                          from_deg=degrees(math.atan2(-wind_e, -wind_n)) % 360 if wind_n or wind_e else 0.0,
                          up_mps=-wind_d),
                drives=motors,
                battery=pack,
                rates_deg_s=[degrees(v) for v in s["rates"]],
                tilt_from_vertical_deg=list(s["front_tilts"]),
                tilt_target_from_vertical_deg=list(c.nacelles.target),
                tilt_rate_deg_s=list(c.nacelles.rates[(self.tick - 1) % self.control_ticks]),
                surface_limit_deg=list(self.model.surface_limits_deg),
                surface_deg=[p * d for p, d in zip(s["surfaces"], self.model.surface_limits_deg)],
                surface_cmd_deg=[f[f"fcs/{name}-cmd-norm"] * limit
                                 for name, limit in zip(SURFACE, self.model.surface_limits_deg)],
                gear_wow=[bool(f[f"gear/unit[{i}]/WOW"]) for i in range(4)],
                # How far each contact's spring is pressed (m), and that over its compression parked: 1 is its share
                # of the weight with the rotors still, less while they lift, more at a touchdown (the display's struts).
                gear_compression_m=[f[f"gear/unit[{i}]/compression-ft"] * FT for i in range(4)],
                gear_load=[f[f"gear/unit[{i}]/compression-ft"] * FT / rest if rest > 1e-5 else 0.0
                           for i, rest in enumerate(self.gear_rest)],
                # The tuning in force, also while the plant waits on the pad or in a pause.
                control=dict(c.diagnostics, preset=c.preset, gains=dict(c.gains), manual_tilt_deg=c.manual_tilt,
                             transition=c.transition.snapshot()),
                reference_shift_chords=self.reference_shift,
                raw=params,
            ),
        )

    def close(self):
        self.drives.clear()
        self.battery = None
        self.fdm = None
