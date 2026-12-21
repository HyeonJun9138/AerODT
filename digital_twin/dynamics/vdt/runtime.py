"""AeroDT's control law flying the VDT delivery's plant, as one connection's aircraft.

`VdtRuntime` answers what `digital_twin.runtime.vdt_kp2.Kp2Runtime` answers (step, observe, set_cruise, the
controller and the aircraft definition), so the flights built on that runtime (VehicleTwin's tests and manual
flight, DroneSim's VDT) fly this plant unchanged. What differs is underneath: the plant is the delivery's
six-degree-of-freedom model (vendor/, untouched); the aircraft definition is read from the database it loaded
(definition.py); and the law's rotor thrusts reach the plant as throttles through each rotor's drive model and a
speed correction (drive.py). Sensors and landing-gear loads the plant does not give are worked out from its state.
"""

from math import atan2, cos, degrees, hypot, isfinite, pi, radians, sin, sqrt

import numpy as np

from digital_twin.model_library.vdt_kp2 import SURFACES
from digital_twin.runtime.vdt_kp2 import CONTROL_DT, Kp2Wind, physics_steps, ticks_per_control
from digital_twin.simulation.control.simple_flight.vdt_controller import Kp2Controller, approach
from digital_twin.simulation.control.simple_flight.vdt_transition import smooth_progress
from digital_twin.simulation.vdt_electric import discharge_current_a, rotor_axial_speed, terminal_limit_w
from digital_twin.simulation.rotor_ground import disk_gain, disk_height

from .definition import VdtDefinition, vdt_aircraft
from .drive import PitchSchedule, RotorDrive
from .plant import VdtPlant

SETTLE_S = 1.5
G = 9.80665
WGS84_A, WGS84_E2 = 6378137.0, 0.0066943799901413165
# The Earth's field over Seoul (WMM 2025): horizontal and downward, in microtesla. The declination is left out:
# the magnetometer heading is the true heading, as the JSBSim sensor's was.
FIELD_NORTH_UT, FIELD_DOWN_UT = 30.6, 39.4


def _pressure_altitude(pressure_pa):
    return 44330.77 * (1.0 - (max(pressure_pa, 1.0) / 101325.0) ** 0.190263)


class VdtRuntime(Kp2Wind):
    powertrain = "vdt_dynamic"

    def __init__(self, identifier, control_factory, *, heading_deg=0.0, home=(37.0, 127.0, 0.0),
                 wind_ned_mps=(0.0, 0.0, 0.0), wind_profile="steady", wind_field=None, dt=0.01, **unused):
        # `unused`: what Kp2Runtime also takes for the earlier delivery (package, aero_setup, aero_source,
        # original_fdm); this plant flies the delivery's database as it is.
        if wind_field is None and wind_profile not in ("steady", "gust", "veer"):
            raise ValueError("일정풍, 돌풍 또는 풍향 변화 돌풍을 선택하세요.")
        if len(wind_ned_mps) != 3 or not all(map(isfinite, wind_ned_mps)):
            raise ValueError("북·동·하 방향 풍속이 필요합니다.")
        self.wind_field, self.wind_profile = wind_field, wind_profile
        self.base_wind = self.wind = tuple(float(v) for v in wind_ned_mps)
        self.identifier = identifier
        self.control_ticks = ticks_per_control(dt)
        self.plant = plant = VdtPlant(vdt_aircraft(identifier), dt=dt, cg="database", drive_substeps="auto",
                                          ground_substeps="auto")
        self.model = m = VdtDefinition(identifier, plant)
        self.dt = plant.dt
        self.surface_step_deg = m.profile["surface_motion"]["rate_deg_s"] * self.dt
        self.reference_shift = 0.0
        self.home = tuple(float(v) for v in home)
        lat = radians(self.home[0])
        normal = 1 - WGS84_E2 * sin(lat) ** 2
        self.m_per_lat = pi / 180 * WGS84_A * (1 - WGS84_E2) / normal**1.5
        self.m_per_lon = pi / 180 * WGS84_A * cos(lat) / sqrt(normal)
        fdm = plant.fdm
        self.rotors = list(fdm.aircraft.rotors.values())
        self.propellers = tuple(r["eps"].propeller for r in self.rotors)
        self.gears = list(fdm.aircraft.gears)
        w = plant.data.inertia_kgm2
        inertia = (w["ixx"], w.get("ixy", 0.0), w.get("ixz", 0.0), w.get("ixy", 0.0), w["iyy"], w.get("iyz", 0.0),
                   w.get("ixz", 0.0), w.get("iyz", 0.0), w["izz"])
        law = control_factory(inertia)
        self.drives = [RotorDrive(r["eps"]) for r in self.rotors]
        for drive in self.drives:
            drive.prepare(law)
        bus_v = float(fdm.vars["battery"].get("voltage") or 0.0) or 1.0
        self.pitch_schedule = PitchSchedule(self.drives[0], m.blade_min, m.blade_max, bus_v)
        self.rear = tuple(i for i, r in enumerate(self.rotors) if not r.get("is_tiltable"))
        self.front = {r.get("tilt_actuator"): i for i, r in enumerate(self.rotors) if r.get("is_tiltable")}
        # The controller and the display both use FR, RL, FL, RR. A different
        # installation must be mapped explicitly before flying that delivery.
        if (self.front != {"tilt_R": 0, "tilt_L": 2} or self.rear != (1, 3)
                or any(r["yaw"] != 0 or r["pitch"] != 90 for r in self.rotors)):
            raise ValueError("KP-2 로터 배치와 틸트 축을 확인하세요.")
        self.ground_force = [0.] * 4
        self.ground_gain = [1.] * 4
        self.local_field = getattr(wind_field, "at_height", None)
        self._connect_rotor_flow()
        self._connect_rate_axes()
        self.cutoff_v = float(plant.data.battery.get("cutoffvoltage") or 0.0)
        self.cell_resistance = float(plant.data.battery.get("resistance") or 0.0)
        self.max_c_rate = float(plant.data.battery.get("crate_max") or 0.)
        self.cell_reserve_v = m.profile.get("cell_voltage_reserve_v")
        # On the wheels: the CG as high as its lowest wheel reaches down, a little above, and left to settle.
        standing = max(float(g.r_body[2]) for g in self.gears) + 0.02
        plant.reset(altitude_m=standing, heading_deg=heading_deg, home=self.home, wind_ned_mps=self.base_wind)
        self.commands = {"tilt_L": 90.0, "tilt_R": 90.0, "ail": 0.0, "lrv": 0.0, "rrv": 0.0, "prop_pitch": m.blade_min}
        idle = {f"throttle{i + 1}": 0.0 for i in range(len(self.rotors))}
        for _ in range(round(SETTLE_S / self.dt)):
            plant.step({**self.commands, **idle})
        self.gear_rest = [max(1e-6, float(c)) for c in self._compressions()]
        self.datum = -fdm.states["z"]
        self.start_s = plant.time_s
        self.controller = Kp2Controller(m, law, radians(heading_deg), control_ticks=self.control_ticks)
        self.tick = 0
        self.remainder = 0.0
        self.energy_wh = 0.0
        # The plant's acceleration over its last step (NED), for the accelerometer: its own derivatives are those of
        # the last Runge-Kutta stage, which on the wheels say little about the step.
        self._velocity = self._ned_velocity()
        self._accel = (0.0, 0.0, 0.0)
        self.raw_keys = ()
        self.catalog = frozenset(self._paths(fdm.vars))
        self.controller.update(self.feedback(), (0.0, 0.0, 0.0, 0.0), CONTROL_DT)

    # ---- the plant's state, as the law reads a state

    def _compressions(self):
        st = self.plant.fdm.states
        phi, theta, psi = st["phi"], st["theta"], st["psi"]
        cph, sph, cth, sth, cps, sps = cos(phi), sin(phi), cos(theta), sin(theta), cos(psi), sin(psi)
        # The third row of body-to-NED: how far down each wheel is from the CG.
        down = (-sth, sph * cth, cph * cth)
        z0 = st["z"] - self.plant.fdm._z_terrain
        return [max(0.0, z0 + sum(a * b for a, b in zip(down, g.r_body))) for g in self.gears]

    def _ned_velocity(self):
        kine = self.plant.fdm.vars["kine"]
        return float(kine["vn"]), float(kine["ve"]), float(kine["vd"])

    def _air(self):
        aero = self.plant.fdm.vars["aero"]
        return aero["u_air_ms"], aero["v_air_ms"], aero["w_air_ms"]

    def _connect_rate_axes(self):
        """Keep the nominal rate derivatives and a dissipative high-incidence extension.

        The delivery rotates the moments from stability to body axes, but feeds
        body rates to those derivatives. At 180 degrees this turns roll and yaw
        damping into positive feedback. At large incidence apply the matching
        body-to-stability rotation to the input. Both rates use span / (2 V).
        Only this runtime's aerodynamic model sees the adapted rates.
        """
        aero = self.plant.fdm.aircraft.aero
        body_state = aero.get_aero_state
        low, high = self.model.incidence_blend_deg

        def state_for_loads(vel_b, omega_b, rho):
            state = body_state(vel_b, omega_b, rho)
            alpha = state["alpha"]
            if abs(alpha) > low:
                angle = radians(alpha)
                ca, sa = cos(angle), sin(angle)
                share = smooth_progress((abs(alpha) - low) / (high - low))
                rates = state["rates_hat"]
                p, r = rates[0], rates[2]
                rates[0] = (1. - share) * p + share * (ca * p + sa * r)
                rates[2] = (1. - share) * r + share * (ca * r - sa * p)
            return state

        aero.get_aero_state = state_for_loads

    def _connect_rotor_flow(self):
        """Supply local advance speeds to the delivery's existing per-rotor input.

        Install only on this flight's aircraft, outside the motor subcycles.
        The raw VdtPlant and KAFC delivery comparison retain their scalar input.
        """
        fdm = self.plant.fdm
        aircraft = fdm.aircraft
        propulsion = aircraft.get_propulsion_forces
        hubs = tuple(zip(aircraft.rotors, self.model.arms))

        def with_flow(*, rotor_states, inflow, **inputs):
            # The aerodynamic blackboard is from the preceding RK stage.
            # Use the integrated state and this tick's wind, even at touchdown.
            s = fdm.states
            air, _, _ = fdm._air_relative_body_velocity(
                np.array((s["u"], s["v"], s["w"])), s["phi"], s["theta"], s["psi"])
            rates = s["p"], s["q"], s["r"]
            speeds = {}
            for name, arm in hubs:
                angle = radians(rotor_states.get(name, {}).get("pitch", 90.))
                speeds[name] = max(0., rotor_axial_speed(air, rates, arm, cos(angle), sin(angle)))
            force, moment = propulsion(rotor_states=rotor_states, inflow=speeds, **inputs)
            height = fdm._z_terrain - s["z"]
            if height <= self.model.span + 1.5 * self.model.diameter or any(self.ground_force):
                rho = fdm.vars["env"]["density_kg_m3"]
                for i, (name, arm) in enumerate(hubs):
                    angle = radians(rotor_states.get(name, {}).get("pitch", 90.))
                    forward, up = cos(angle), sin(angle)
                    thrust = self.propellers[i].vars.get("Thrust", 0.)
                    gain = disk_gain(height, s["phi"], s["theta"], arm, .5*self.model.diameter,
                                     forward, up, air, rates, thrust, rho)
                    self.ground_gain[i] = gain
                    extra = self.ground_force[i] = thrust * (gain - 1.)
                    # Add r cross F after motor subcycling, once per rigid body evaluation.
                    fx, fz = forward * extra, -up * extra
                    x, y, z = arm
                    force[0] += fx
                    force[2] += fz
                    moment[0] += y * fz
                    moment[1] += z * fx - x * fz
                    moment[2] -= y * fx
            return force, moment

        aircraft.get_propulsion_forces = with_flow

    def _capacity(self, i, axial, rho, blade, bus_v, duty_limit):
        """What rotor i can give now: at the plant's inflow and the blade angle the rotors will be set to (the law
        passes its own schedule's angle, which this runtime raises while rotor-borne)."""
        return self.drives[i].capacity(max(0., axial), self._rotor_blade(i, axial, blade), rho, bus_v, duty_limit)

    def _rotor_blade(self, i, speed, blade):
        if i in self.rear:
            return self.pitch_schedule.at(speed)
        control = self.controller
        wing_borne = control.cruise and control.tilt >= 85.0 and self._air()[0] >= control.cfg("full_tilt_mps")
        return blade if wing_borne else max(blade, self.pitch_schedule.at(speed))

    def _available_rps(self, axial, rho, blade, bus_v, duty_limit=1.0):
        return self.drives[0].max_speed(max(0., axial), blade, rho, bus_v, duty_limit)

    def feedback(self):
        fdm = self.plant.fdm
        st, v = fdm.states, fdm.vars
        kine, aero, force, moment = v["kine"], v["aero"], v["force"], v["moment"]
        air = self._air()
        rho = v["env"]["density_kg_m3"]
        c = v["act"]
        front_tilts = (90.0 - c["tilt_L"], 90.0 - c["tilt_R"])
        props = [prop.vars for prop in self.propellers]
        return dict(
            angles=(st["phi"], st["theta"], st["psi"]),
            rates=(st["p"], st["q"], st["r"]),
            velocity=(kine["vn"], kine["ve"], -kine["vd"]),
            body_air=air,
            forward=air[0],
            front_tilts=front_tilts,
            tilt_deg=0.5 * sum(front_tilts),
            height=-st["z"] - self.datum,
            position=(st["x"], st["y"]),
            grounded=bool(v["gear"]["wow"]),
            wind=tuple(float(x) for x in fdm.wind),
            available_rps=self._available_rps,
            thrust_capacity=self._capacity,
            rotor_blade=self._rotor_blade,
            bus_v=v["battery"].get("voltage", 0.0),
            qbar=0.5 * rho * (air[0] ** 2 + air[1] ** 2 + air[2] ** 2),
            rho=rho,
            thrust=tuple(p.get("Thrust", 0.0) + extra for p, extra in zip(props, self.ground_force)),
            rpm=tuple(p.get("rpm", 0.0) for p in props),
            drag_torque=tuple(p.get("Torque", 0.0) for p in props),
            aero_force=(force["Fx_aero"], force["Fy_aero"], force["Fz_aero"]),
            aero_moment=(moment["L_aero"], moment["M_aero"], moment["N_aero"]),
            surfaces=tuple(c[name] / stop for name, stop in zip(SURFACES, self.model.surface_limits_deg)),
        )

    # ---- the law, then the drives, each step

    def _set_wind(self, wind):
        self.wind = tuple(float(x) for x in wind)
        self.plant.set_wind(self.wind)

    def _control(self, command):
        control = self.controller
        s = self.feedback()
        control.update(s, command, CONTROL_DT)
        left, right = control.front_tilts
        self.commands = {
            "tilt_L": 90.0 - left, "tilt_R": 90.0 - right,
            **{name: stop * value for name, stop, value in zip(
                SURFACES, self.model.surface_limits_deg, control.surfaces)},
        }
        for i, (drive, thrust) in enumerate(zip(self.drives, control.targets)):
            speed = self._advance_speed(i, s["body_air"], s["rates"])
            pitch = self._rotor_blade(i, speed, control.blade)
            self.commands[f"prop_pitch{i + 1}"] = pitch
            drive.demand(thrust / self.ground_gain[i], speed, pitch, s["rho"], s["bus_v"], self._duty_limit(i))

    def _advance_speed(self, i, air, rates, controls=None):
        a = radians((controls or self.commands).get(self.rotors[i]["tilt_actuator"], 90.))
        return max(0., rotor_axial_speed(air, rates, self.model.arms[i], cos(a), sin(a)))

    def _duty_limit(self, i):
        return self.controller.rear_duty_limit if i in self.rear else 1.0

    def set_cruise(self, enabled):
        if not isinstance(enabled, bool):
            raise ValueError("순항 상태를 확인하세요.")
        self.controller.cruise = enabled
        self.controller.manual_tilt = None

    def step(self, north, east, climb, yaw, elapsed_s):
        if self.plant is None:
            raise RuntimeError("종료된 KP-2 비행입니다.")
        if not all(isfinite(v) for v in (north, east, climb, yaw, elapsed_s)) or not 0 < elapsed_s <= 60:
            raise ValueError("조종 입력과 적분 시간을 확인하세요.")
        dt = self.dt
        steps, self.remainder = physics_steps(dt, self.remainder, elapsed_s)
        plant = self.plant
        for _ in range(steps):
            substep = self.tick % self.control_ticks
            if substep == 0:
                if self.wind_field is not None or self.wind_profile != "steady":
                    self.update_wind(plant.fdm._z_terrain - plant.fdm.states["z"])
                self._control((north, east, climb, yaw))
            st, v = plant.fdm.states, plant.fdm.vars
            air, rates = self._air(), (st["p"], st["q"], st["r"])
            rho, bus_v = v["env"]["density_kg_m3"], v["battery"].get("voltage", 0.)
            controls = dict(self.commands)
            # The delivery applies angles immediately. Move from the measured
            # position each physics tick, including ground steering and trim.
            for name in SURFACES:
                controls[name] = approach(v["act"][name], controls[name], self.surface_step_deg)
            left, right = self.controller.nacelles.angles[substep]
            controls["tilt_L"], controls["tilt_R"] = 90. - left, 90. - right
            # Propeller replaces its vars dict on every integration. A cached dict
            # would hold the first RPM for an entire accelerated batch.
            for i, (drive, prop) in enumerate(zip(self.drives, self.propellers)):
                speed, pitch = self._advance_speed(i, air, rates, controls), self.commands[f"prop_pitch{i + 1}"]
                controls[f"throttle{i + 1}"] = drive.advance(prop.vars.get("rpm", 0.0) / 60.0, speed, pitch, rho, bus_v,
                                                            self._duty_limit(i), dt)
            plant.step(controls)
            velocity = self._ned_velocity()
            self._accel = tuple((a - b) / dt for a, b in zip(velocity, self._velocity))
            self._velocity = velocity
            self.energy_wh += plant.fdm.vars["battery"].get("power_elec", 0.0) * dt / 3600.0
            self.tick += 1
        return self.observe()

    # ---- what the flights read

    def _battery(self):
        b = self.plant.fdm.vars["battery"]
        cell = b.get("voltage_cell", 0.0)
        current_cell = b.get("current_cell", 0.0)
        series, parallel = b.get("total_cell_series") or 1, b.get("effective_total_cell_parallel") or 1
        current = b.get("current", 0.0)
        out = dict(
            soc_pct=100.0 * b.get("soc", 0.0),
            voltage_v=b.get("voltage", 0.0),
            current_a=current,
            cell_v=cell,
            cell_ocv_v=cell + current_cell * self.cell_resistance,
            cutoff_v=self.cutoff_v,
            capacity_ah=b.get("effective_capacity_ah", 0.0),
            energy_wh=self.energy_wh,
            power_w=b.get("power_elec", 0.0),
            loss_w=current * current * self.cell_resistance * series / parallel,
            cell_temperature_c=b.get("temperature", 25.0),
            enabled=b.get("soc", 0.0) > 0.0 and cell > self.cutoff_v,
        )
        if self.cell_reserve_v is not None and self.max_c_rate > 0.:
            # Add back only the ohmic drop. The plant's current polarization
            # remains part of the voltage available for the next load.
            ocv = out["cell_ocv_v"]
            budget = discharge_current_a(ocv, self.cell_resistance, parallel, self.max_c_rate * out["capacity_ah"],
                                         self.cutoff_v, self.cell_reserve_v)
            out["discharge_limit_w"] = (terminal_limit_w(ocv, self.cell_resistance, series, parallel, budget)
                                        if out["enabled"] else 0.)
        return {k: (bool(v) if isinstance(v, (bool, np.bool_)) else float(v)) for k, v in out.items()}

    def _drive(self, i):
        eps, drive = self.rotors[i]["eps"], self.drives[i]
        motor, prop = eps.motor.vars, eps.propeller.vars
        rpm, n = prop.get("rpm", 0.0), prop.get("rpm", 0.0) / 60.0
        pmsm = drive.kind == "PMSM"
        current = motor.get("I_q" if pmsm else "I_m", 0.0)
        voltage = motor.get("V_inp", 0.0) if pmsm else eps.esc.vars.get("V_out", 0.0)
        limited = drive.limited or bool(eps.channel_vars.get("limit_motor_current_peak") if pmsm else eps.esc.vars.get("current_limit"))
        speed = prop.get("inflow", 0.0)
        thrust = prop.get("Thrust", 0.0)
        out = {
            "target_rpm": drive.target_rps * 60.0,
            "target_thrust_n": drive.target_thrust,
            "duty": drive.throttle,
            "voltage_v": voltage,
            "current_a": current,
            "back_emf_v": motor.get("V_emf", motor.get("rpm", 0.0) / drive.kv if drive.kv else 0.0),
            "torque_nm": motor.get("Q_motor", motor.get("Torque", 0.0)),
            "electrical_w": motor.get("P_elec", 0.0),
            "shaft_w": prop.get("Power", 0.0),
            "bus_current_a": eps.channel_vars.get("dc_current", 0.0) if pmsm else eps.esc.vars.get("I_input", 0.0) * drive.throttle,
            "inverter_current_a": current,
            "inverter_drop_v": 0.0,
            "pwm_us": 1000.0 + 1000.0 * drive.throttle,
            "limited": limited,
            "rpm": rpm,
            "motor_rpm": motor.get("rpm", rpm * drive.gear),
            "thrust_n": thrust + self.ground_force[i],
            "ground_force_n": self.ground_force[i],
            "ground_gain": self.ground_gain[i],
            "radius_m": drive.diameter * .5,
            "advance_ratio": speed / (n * drive.diameter) if n > 1e-3 else 0.0,
            "axial_inflow_mps": speed,
            "blade_deg": prop.get("pitch", self.model.blade_min),
            "tip_mach": hypot(pi * drive.diameter * n, speed) / 340.3,
            "ct": thrust / (prop.get("rho", 1.225) * n * n * drive.diameter**4) if n > 1e-3 else 0.0,
            "induced_mps": sqrt(max(0.0, thrust) / (2.0 * prop.get("rho", 1.225) * pi * (0.5 * drive.diameter) ** 2)),
            "prop_torque_nm": prop.get("Torque", 0.0),
            "prop_load_w": prop.get("Power", 0.0),
        }
        return {k: (bool(v) if isinstance(v, (bool, np.bool_)) else float(v)) for k, v in out.items()}

    @staticmethod
    def _paths(tree, prefix=""):
        for key, value in tree.items():
            path = f"{prefix}/{key}" if prefix else str(key)
            if isinstance(value, dict):
                yield from VdtRuntime._paths(value, path)
            elif isinstance(value, (int, float, bool, np.floating, np.integer)) and not isinstance(value, str):
                yield path

    def _raw(self, path):
        node = self.plant.fdm.vars
        for part in path.split("/"):
            if not isinstance(node, dict) or part not in node:
                return None
            node = node[part]
        try:
            value = float(node)
        except (TypeError, ValueError):
            return None
        return value if isfinite(value) else None

    def charge_on_deck(self, soc):
        pack = self.plant.fdm.aircraft.battery_bus
        pack.soc = min(1., max(pack.soc, soc))

    def observe_native(self):
        fdm, c = self.plant.fdm, self.controller
        st, v = fdm.states, fdm.vars
        s = self.feedback()
        roll, pitch, yaw = map(degrees, s["angles"])
        motors = [self._drive(i) for i in range(len(self.rotors))]
        for arm, motor in zip(self.model.arms, motors):
            motor.update(hub_agl_m=disk_height(s["height"] + self.datum + self.plant.fdm._z_terrain,
                                               *s["angles"][:2], arm), hub_body_m=arm)
        actual = 90.0 - s["tilt_deg"]
        regime = (("cruise" if actual < 3 else "transition_to_cruise") if c.cruise
                  else ("hover" if actual > 89 else "transition_to_hover"))
        n, e = s["position"]
        vn, ve, climb = s["velocity"]
        elapsed = self.tick * self.dt
        if not all(map(isfinite, (n, e, s["height"], roll, pitch, yaw))):
            raise RuntimeError("VDT 상태가 유한 범위를 벗어났습니다.")
        phi, theta, psi = s["angles"]
        cph, sph, cth, sth, cps, sps = cos(phi), sin(phi), cos(theta), sin(theta), cos(psi), sin(psi)
        # NED to body, row by row.
        to_body = ((cth * cps, cth * sps, -sth),
                   (sph * sth * cps - cph * sps, sph * sth * sps + cph * cps, sph * cth),
                   (cph * sth * cps + sph * sps, cph * sth * sps - sph * cps, cph * cth))
        p, q, r = s["rates"]
        gravity = v["env"].get("gravity_mps2", G)
        an, ae, ad = self._accel
        specific = [row[0] * an + row[1] * ae + row[2] * (ad - gravity) for row in to_body]
        field = [row[0] * FIELD_NORTH_UT + row[2] * FIELD_DOWN_UT for row in to_body]
        height = s["height"]
        env = v["env"]
        latitude = env.get("lat_deg", self.home[0] + n / self.m_per_lat)
        longitude = env.get("lon_deg", self.home[1] + e / self.m_per_lon)
        air = s["body_air"]
        tas = sqrt(sum(x * x for x in air))
        alpha, beta = atan2(air[2], air[0]) if abs(air[0]) > 1e-9 else 0.0, (np.arcsin(air[1] / tas) if tas > 1e-9 else 0.0)
        fx, fy, fz = s["aero_force"]
        ca, sa, cb, sb = cos(alpha), sin(alpha), cos(beta), sin(beta)
        lift = fx * sa - fz * ca
        drag = -(fx * ca * cb + fy * sb + fz * sa * cb)
        wind_n, wind_e, wind_d = s["wind"]
        compressions = [float(x) for x in self._compressions()]
        aero = dict(alpha_deg=degrees(alpha), beta_deg=degrees(beta), qbar_pa=s["qbar"], rho_kg_m3=s["rho"], tas_mps=tas,
                    lift_n=lift, drag_n=drag, force_body_n=s["aero_force"], moment_body_nm=s["aero_moment"])
        battery = self._battery()
        surfaces = [v["act"][name] for name in SURFACES]
        return dict(
            time_s=elapsed,
            altitude_m=max(0.0, height),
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
            airspeed_mps=tas,
            wing_lift_n=lift,
            rotors_rpm=[motors[i]["rpm"] for i in (2, 0, 1, 3)],
            battery_pct=battery["soc_pct"],
            sensors=dict(
                imu=dict(specific_force_mps2=specific, angular_velocity_radps=[p, q, r]),
                gps=dict(latitude_deg=latitude, geocentric_latitude_deg=latitude, longitude_deg=longitude,
                         altitude_m=self.home[2] + height, has_3d_fix=True, velocity_ned_mps=[vn, ve, -climb]),
                barometer=dict(pressure_pa=env.get("pressure_pa", 101325.0),
                               altitude_m=_pressure_altitude(env.get("pressure_pa", 101325.0)),
                               temperature_c=env.get("temperature_k", 288.15) - 273.15),
                magnetometer=dict(field_body_ut=field, heading_deg=degrees(atan2(-field[1], field[0])) % 360),
            ),
            vdt=dict(
                model=self.identifier,
                aircraft=self.plant.aircraft_id,
                powertrain=self.powertrain,
                aero=aero,
                wind=dict(profile=self.wind_profile, ned_mps=s["wind"], speed_mps=hypot(wind_n, wind_e),
                          from_deg=degrees(atan2(-wind_e, -wind_n)) % 360 if wind_n or wind_e else 0.0, up_mps=-wind_d),
                drives=motors,
                battery=battery,
                rates_deg_s=[degrees(x) for x in s["rates"]],
                tilt_from_vertical_deg=list(s["front_tilts"]),
                tilt_target_from_vertical_deg=list(c.nacelles.target),
                tilt_rate_deg_s=list(c.nacelles.rates[(self.tick - 1) % self.control_ticks]),
                surface_limit_deg=list(self.model.surface_limits_deg),
                surface_deg=surfaces,
                surface_cmd_deg=[self.commands[name] for name in SURFACES],
                gear_wow=[bool(x > 0.0) for x in compressions],
                gear_compression_m=compressions,
                gear_load=[x / rest for x, rest in zip(compressions, self.gear_rest)],
                control=dict(c.diagnostics, preset=c.preset, gains=dict(c.gains), manual_tilt_deg=c.manual_tilt,
                             transition=c.transition.snapshot()),
                reference_shift_chords=0.0,
                raw={key: self._raw(key) for key in self.raw_keys},
            ),
        )

    def close(self):
        if self.plant is None:
            return
        # The inflow and drive subcycle wrappers hold this flight's FDM and
        # bound propulsion method. Break the cycle on disconnect, even if a
        # session still holds the completed flight for its result.
        del self.plant.fdm.aircraft.get_propulsion_forces
        del self.plant.fdm.aircraft.aero.get_aero_state
        vars(self.plant.fdm).pop("run_dynamic", None)
        self.propellers = ()
        self.gears = []
        self.drives = []
        self.rotors = []
        self.wind_field = None
        self.plant = None
