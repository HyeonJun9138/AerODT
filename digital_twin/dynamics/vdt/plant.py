"""The VDT six-degree-of-freedom aircraft as an AeroDT plant.

One instance owns one aircraft of the delivery: its rigid body, aerodynamics, landing gear, rotors, drives and
battery, advanced by the delivery's own RK4 step. It is built the way the delivery's runner builds it
(run_sitl.build_sitl): the database, the initial conditions, then (`cg="rotor_centre"`) the CG moved to the
rotors' centre, which the delivery's controller is written for. `cg="database"` keeps the CG of the database, the
one its aerodynamic tables are referred to (AeroDT's own controller flies with that one).
"""

from math import ceil, cos, isfinite, radians, sin
from pathlib import Path

import numpy as np

from ..plant import FlightState
from . import fast
from .database import database_path, read
from .loader import manifest, vendor

# The shortest step the delivery's drives are integrated with without numerical chatter: its own FDM default.
# At 10 ms the KP-2A PMSM's current swings between 0 A and its 400 A limit each step (thrust +-6 %), at 4 ms and
# below it is steady (data/workspace/logs/runs/20261209-vdt-aerodt-control). The BLDC drives are steady at 10 ms.
DRIVE_STEP_S = 0.004
# Within this height of the ground a step is split as the landing gear needs: the delivery's gear damping makes the
# contact stiff, and its RK4 step stays stable while the fastest decay rate times the step is under about 2.8.
# KP-2B's gear (850 N s/m on 11.8 kg) rocks the aircraft on the pad by +-4 deg/s at 10 ms and not at 5 ms.
GROUND_MARGIN_M = 0.3
GEAR_STEP_LIMIT = 2.0
# Wheel friction can be stable yet integrate a different heading while the
# gear takes the load. Keep 10, 5 and 2.5 ms clocks on the same contact grid.
CONTACT_STEP_S = 0.0025
# The delivery keeps a history of its whole blackboard at this interval, for its own plots. A plant behind AeroDT
# is recorded by its consumer, so the interval is set beyond any flight: one sample is kept and no more.
NO_HISTORY_S = 1e12
STATE_KEYS = ("u", "v", "w", "p", "q", "r", "phi", "theta", "psi", "x", "y", "z")


class VdtPlant:
    engine = "vdt_python"

    def __init__(self, aircraft, *, dt=0.01, database=None, accelerate=True, cg="rotor_centre", drive_substeps=1,
                 ground_substeps=1):
        if cg not in ("rotor_centre", "database"):
            raise ValueError("무게중심 기준은 rotor_centre 또는 database입니다.")
        self.aircraft_id = aircraft
        self.database = Path(database) if database is not None else database_path(aircraft)
        self.data = read(aircraft, self.database)
        self.dt = float(dt)
        fdm = self.fdm = vendor().FDM6DOF(dt=self.dt)
        fdm.log_dt = NO_HISTORY_S
        fdm.aircraft.load_database(str(self.database), aircraft_id=aircraft)
        fdm.load_ic_from_file(str(self.database / "0_initial.csv"))
        self.cg = cg
        if cg == "rotor_centre":
            fdm.aircraft.adjust_cg_to_ideal()
        self.accelerated = fast.apply(fdm) if accelerate else ()
        delivery = manifest() if accelerate else None
        self._surface_step = fast.surface_step(fdm, delivery) if accelerate else None
        if self._surface_step:
            self.accelerated += (("surface_terms", 1),)
        self.drive_substeps = self._substeps(drive_substeps)
        self.ground_substeps = self._gear_substeps(ground_substeps)
        # The shorter contact step already subdivides the electrical clock.
        # Only subdivide it further if still needed, or explicitly requested.
        self.ground_drive_substeps = (ceil(self.drive_substeps / self.ground_substeps)
                                      if drive_substeps == "auto" else self.drive_substeps)
        if self.drive_substeps > 1:
            # Keep all electrical steps on the same commands and inflow. Only
            # the last wrench enters the rigid-body integration.
            whole = fdm.aircraft.get_propulsion_forces
            bus_only = accelerate and fast.supports_pmsm_bus(fdm.aircraft, delivery)
            if bus_only:
                self.accelerated += (("pmsm_bus", self.drive_substeps - 1),)

            def subcycled(*args, **kwargs):
                steps = self.drive_substeps if fdm.dt == self.dt else self.ground_drive_substeps
                for _ in range(steps - 1):
                    if not bus_only or not fast.pmsm_substep(fdm.aircraft, *args, **kwargs):
                        whole(*args, **kwargs)
                return whole(*args, **kwargs)

            fdm.aircraft.get_propulsion_forces = subcycled
        self.reset()

    def _gear_substeps(self, requested):
        """Explicit count, or resolve both contact timing and the gear's fastest damping mode."""
        if requested != "auto":
            if not isinstance(requested, int) or requested < 1:
                raise ValueError("접지 분할 수는 1 이상의 정수 또는 auto입니다.")
            return requested
        aircraft = self.fdm.aircraft
        weight = aircraft.db["weight"]
        mass = float(weight["mass"])
        inertia = (float(weight.get("I_xx", 0.0)), float(weight.get("I_yy", 0.0)))
        damping = [max(g.b_compress, g.b_rebound) for g in aircraft.gears]
        rates = [sum(damping) / mass]
        if inertia[0] > 0:
            rates.append(sum(b * float(g.r_body[1]) ** 2 for b, g in zip(damping, aircraft.gears)) / inertia[0])
        if inertia[1] > 0:
            rates.append(sum(b * float(g.r_body[0]) ** 2 for b, g in zip(damping, aircraft.gears)) / inertia[1])
        frequency = max(1. / CONTACT_STEP_S, max(rates) / GEAR_STEP_LIMIT)
        return max(1, ceil(frequency * self.dt - 1e-9))

    def near_ground(self):
        """Whether a wheel is within GROUND_MARGIN_M of the ground (or on it)."""
        st = self.fdm.states
        phi, theta = st["phi"], st["theta"]
        down = (-sin(theta), sin(phi) * cos(theta), cos(phi) * cos(theta))
        lowest = st["z"] + max(down[0] * g.r_body[0] + down[1] * g.r_body[1] + down[2] * g.r_body[2]
                               for g in self.fdm.aircraft.gears)
        return lowest > self.fdm._z_terrain - GROUND_MARGIN_M

    def _substeps(self, requested):
        """`requested` a count, or "auto": as many as bring a PMSM drive's step to DRIVE_STEP_S (BLDC: one)."""
        if requested == "auto":
            kinds = {getattr(r["eps"], "motor_type", "") for r in self.fdm.aircraft.rotors.values()}
            return max(1, ceil(self.dt / DRIVE_STEP_S - 1e-9)) if "PMSM" in kinds else 1
        if not isinstance(requested, int) or requested < 1:
            raise ValueError("전동계 분할 수는 1 이상의 정수 또는 auto입니다.")
        return requested

    def reset(self, *, altitude_m=0.0, north_m=0.0, east_m=0.0, heading_deg=0.0, soc=None, wind_ned_mps=(0.0, 0.0, 0.0),
              home=None):
        """Stand the aircraft still at a place, with a battery charge (a fraction) and a wind, at time zero.

        `altitude_m` is the CG's height over the ground plane (NED z = -altitude); `home` (latitude, longitude,
        elevation) places the NED origin on the Earth, for the atmosphere, gravity and the GNSS position."""
        if not altitude_m >= -5.0:
            raise ValueError("고도를 확인하세요.")
        if soc is not None:
            self.fdm.set_initial_battery_soc(float(soc))
        initial = {"x": float(north_m), "y": float(east_m), "z": -float(altitude_m), "psi": radians(heading_deg)}
        if home is not None:
            initial.update(lat_deg=float(home[0]), lon_deg=float(home[1]), alt_m=float(home[2]))
        self.fdm.initialize(initial)
        if self.drive_substeps > 1:
            # initialize() sets every propulsion step back to the rigid-body step.
            self.fdm.aircraft.set_timestep(self.dt / self.drive_substeps)
        self.set_wind(wind_ned_mps)

    def set_wind(self, ned_mps):
        """The air's velocity over the ground (north, east, down), held until it is set again."""
        self.fdm.wind = np.array(ned_mps, dtype=float)
        self.fdm._sync_wind_metadata_from_vector()

    @property
    def time_s(self):
        return self.fdm.time

    def step(self, controls=None):
        """One step. `controls`: the actuators that change (throttle1..4 0..1; tilt_L, tilt_R, ail, lrv, rrv in degrees)."""
        fdm = self.fdm
        if controls:
            fdm.set_controls(controls)
        integrate = self._surface_step or fdm.run
        split = self.ground_substeps if self.ground_substeps > 1 and self.near_ground() else 1
        if split == 1:
            integrate()
        else:
            # On or near the ground the step is taken in shorter ones, the drives' with them.
            fdm.dt = self.dt / split
            try:
                fdm.aircraft.set_timestep(fdm.dt / self.ground_drive_substeps)
                for _ in range(split):
                    integrate()
            finally:
                fdm.dt = self.dt
                fdm.aircraft.set_timestep(self.dt / self.drive_substeps)
        if not all(isfinite(fdm.states[key]) for key in STATE_KEYS):
            raise RuntimeError(f"VDT 플랜트 상태가 발산했습니다 (t={fdm.time:.2f} s).")

    def state(self):
        s, v = self.fdm.states, self.fdm.vars
        kine, aero = v["kine"], v["aero"]
        return FlightState(
            time_s=self.fdm.time,
            position_ned_m=(s["x"], s["y"], s["z"]),
            velocity_ned_mps=(kine["vn"], kine["ve"], kine["vd"]),
            velocity_body_mps=(s["u"], s["v"], s["w"]),
            attitude_rad=(s["phi"], s["theta"], s["psi"]),
            rates_radps=(s["p"], s["q"], s["r"]),
            airspeed_mps=aero["Va"], alpha_rad=radians(aero["alpha_deg"]), beta_rad=radians(aero["beta_deg"]),
            on_ground=bool(v["gear"]["wow"]),
        )

    def telemetry(self):
        """The delivery's blackboard as it stands after the last step: state, kine, aero, env, force, moment,
        act, prop (each rotor), battery, power, gear. Read, not kept: the next step writes over it."""
        return self.fdm.vars
