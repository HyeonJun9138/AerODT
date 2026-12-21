"""
Fixed-Wing Flight Control System
================================
Cascaded fixed-wing FCS using rate, attitude, TECS, L1, and allocation.

Author: LV Thang Nguyen
Date: 2026-05-16
"""

from __future__ import annotations

import math
import os
from pathlib import Path
from typing import Any

import numpy as np

from kafc.fw.allocator_fw import ControlAllocatorFW
from kafc.fw.allocator_fw import FixedWingActuatorLimits
from kafc.fw.controller_attitude_fw import AttitudeControllerFW
from kafc.fw.controller_attitude_fw import AttitudeControllerFWConfig
from kafc.fw.controller_l1 import L1Config
from kafc.fw.controller_l1 import L1Controller
from kafc.fw.controller_l1 import L1Result
from kafc.fw.controller_rate_fw import RateControllerFW
from kafc.fw.controller_rate_fw import RateControllerFWConfig
from kafc.fw.controller_tecs import TECSConfig
from kafc.fw.controller_tecs import TECSController
from kafc.parameter import ParameterStore

DEG2RAD = math.pi / 180.0


class FCSFixedWing:
    """Fixed-wing flight-control orchestrator."""

    def __init__(self, dt: float, param_path: str | None = None) -> None:
        if dt <= 0.0:
            raise ValueError("dt must be > 0.")
        self.dt = float(dt)
        self.params = ParameterStore()
        schema_path = Path(__file__).resolve().parents[1] / "config"
        self._schema_path = schema_path / "param.schema.csv"
        self.params.load_schema(str(self._schema_path))
        if param_path is not None:
            self.load_param(param_path)
        else:
            default_path = Path("db/param/param_kp2b_universal.csv")
            if default_path.exists():
                self.load_param(str(default_path))
            else:
                self._setup()
                self.reset()

    def load_param(self, path: str) -> None:
        """Load fixed-wing parameters from CSV or JSON."""
        if not os.path.exists(path):
            raise FileNotFoundError(path)
        self.params.load(path)
        self._setup()
        self.reset()

    def reconfigure(self, reset: bool = True) -> None:
        """Rebuild fixed-wing controller internals from current parameters."""
        self._setup()
        if reset:
            self.reset()

    def reset(self) -> None:
        """Reset all controller state."""
        self.rate_controller.reset()
        self.tecs.reset()
        self.vars = self._empty_vars()
        self._last_surface_saturated = False

    def set_rotors_config(self, rotors_config: dict[str, Any]) -> None:
        """Inject aircraft rotor configuration to the allocator."""
        if hasattr(self, "allocator"):
            self.allocator.rotors_config = rotors_config

    def step(
        self,
        fdm_vars: dict[str, Any],
        setpoint: dict[str, Any],
        sim_time: float,
    ) -> dict[str, float]:
        """Run one fixed-wing FCS tick and return actuator commands."""
        state = self._extract_state(fdm_vars)
        airspeed = self._extract_airspeed(fdm_vars, state)
        ground_velocity = self._extract_ground_velocity(fdm_vars, state)
        mode = str(setpoint.get("mode", "FW_STABILIZE")).upper()

        if mode == "FW_RATE":
            rate_sp = np.asarray(
                setpoint.get("rate_sp", [0.0, 0.0, 0.0]),
                dtype=float,
            )
            throttle_sp = float(setpoint.get("throttle_sp", self.throttle_trim))
            att_sp = np.array([state["phi"], state["theta"], state["psi"]])
            phase = "FW_RATE"
        elif mode == "FW_CRUISE":
            h_sp = float(setpoint.get("altitude_sp_m", -state["z"]))
            va_sp = float(setpoint.get("airspeed_sp_mps", self.airspeed_trim))
            theta_sp, throttle_sp = self.tecs.update(
                h_sp_m=h_sp,
                va_sp_mps=va_sp,
                h_m=-state["z"],
                hdot_mps=-ground_velocity[2],
                va_mps=airspeed,
                hdot_sp_mps=float(setpoint.get("height_rate_sp_mps", 0.0)),
            )
            phi_sp = float(setpoint.get("roll_sp", 0.0))
            att_sp = np.array([phi_sp, theta_sp, state["psi"]], dtype=float)
            rate_sp = self.attitude_controller.update(att_sp, state, airspeed)
            phase = "FW_CRUISE"
        elif mode == "FW_AUTO":
            att_sp, rate_sp, throttle_sp, phase = self._step_auto(
                fdm_vars,
                setpoint,
                state,
                airspeed,
                ground_velocity,
            )
        else:
            mode = "FW_STABILIZE"
            att_sp = np.array(
                [
                    float(setpoint.get("roll_sp", 0.0)),
                    float(setpoint.get("pitch_sp", 0.0)),
                    state["psi"],
                ],
                dtype=float,
            )
            throttle_sp = float(setpoint.get("throttle_sp", self.throttle_trim))
            rate_sp = self.attitude_controller.update(att_sp, state, airspeed)
            phase = "FW_STABILIZE"

        rates = np.array([state["p"], state["q"], state["r"]], dtype=float)
        moments = self.rate_controller.update(
            rate_sp=rate_sp,
            rates=rates,
            airspeed_mps=airspeed,
            saturated=self._last_surface_saturated,
        )
        controls = self.allocator.allocate(
            roll=moments[0],
            pitch=moments[1],
            yaw=moments[2],
            throttle=throttle_sp,
        )
        allocator_status = self.allocator.get_status()
        self._last_surface_saturated = bool(
            allocator_status["surface_saturated"]
        )
        self._publish_vars(
            sim_time=sim_time,
            mode=mode,
            phase=phase,
            state=state,
            airspeed=airspeed,
            ground_velocity=ground_velocity,
            att_sp=att_sp,
            rate_sp=rate_sp,
            moments=moments,
            throttle_sp=throttle_sp,
            setpoint=setpoint,
            allocator_status=allocator_status,
        )
        return controls

    def get_debug(self) -> dict[str, Any]:
        """Return latest fixed-wing FCS blackboard values."""
        return dict(self.vars)

    def _step_auto(
        self,
        fdm_vars: dict[str, Any],
        setpoint: dict[str, Any],
        state: dict[str, float],
        airspeed: float,
        ground_velocity: np.ndarray,
    ) -> tuple[np.ndarray, np.ndarray, float, str]:
        position = np.array([state["x"], state["y"], state["z"]], dtype=float)
        phase = str(setpoint.get("mission_phase", "FW_AUTO")).upper()
        takeoff_heading_rad = float(setpoint.get("takeoff_heading_rad", 0.0))

        if "TAKEOFF" in phase:
            throttle_sp = 1.0
            phi_sp = 0.0
            if "ROLL" in phase:
                theta_sp = 2.0 * DEG2RAD
            else:  # CLIMB
                theta_sp = 12.0 * DEG2RAD

            att_sp = np.array([phi_sp, theta_sp, state["psi"]], dtype=float)
            rate_sp = self.attitude_controller.update(att_sp, state, airspeed)
            
            # Active yaw steering to stay straight on the runway heading
            yaw_err = (takeoff_heading_rad - state["psi"] + math.pi) % (2.0 * math.pi) - math.pi
            rate_sp[2] = np.clip(1.5 * yaw_err, -self.attitude_controller.config.rate_sp_max_rad_s, self.attitude_controller.config.rate_sp_max_rad_s)

            # Telemetry L1 mock during takeoff
            self._l1_debug = L1Result(
                lateral_accel_mps2=0.0,
                roll_sp_rad=phi_sp,
                cross_track_error_m=0.0,
                along_track_m=0.0,
                target_bearing_rad=takeoff_heading_rad,
                reached_end=False,
            )
            return att_sp, rate_sp, throttle_sp, phase

        path_start = np.asarray(
            setpoint.get("path_start_ned", position),
            dtype=float,
        )
        path_end = np.asarray(
            setpoint.get("path_end_ned", position),
            dtype=float,
        )

        if phase == "FW_COMPLETE":
            l1_result = self.l1.update(
                position_ned=position,
                ground_velocity_ned=ground_velocity,
                path_start_ned=path_start,
                path_end_ned=path_end,
                loiter_center_ned=path_end,
                loiter_radius_m=150.0,
                loiter_direction=1,
            )
        else:
            l1_result = self.l1.update(
                position_ned=position,
                ground_velocity_ned=ground_velocity,
                path_start_ned=path_start,
                path_end_ned=path_end,
            )

        h_sp = float(setpoint.get("altitude_sp_m", -path_end[2]))
        va_sp = float(setpoint.get("airspeed_sp_mps", self.airspeed_trim))
        theta_sp, throttle_sp = self.tecs.update(
            h_sp_m=h_sp,
            va_sp_mps=va_sp,
            h_m=-state["z"],
            hdot_mps=-ground_velocity[2],
            va_mps=airspeed,
            hdot_sp_mps=float(setpoint.get("height_rate_sp_mps", 0.0)),
        )
        att_sp = np.array(
            [l1_result.roll_sp_rad, theta_sp, state["psi"]],
            dtype=float,
        )
        rate_sp = self.attitude_controller.update(att_sp, state, airspeed)
        self._l1_debug = l1_result
        return (
            att_sp,
            rate_sp,
            throttle_sp,
            phase,
        )

    def _setup(self) -> None:
        self.airspeed_trim = self._p("FW_AIRSPEED_TRIM")
        self.throttle_trim = self._p("FW_THROTTLE_TRIM")
        self.allocator = ControlAllocatorFW(
            FixedWingActuatorLimits(
                surface_limit_deg=self._p("FW_SURFACE_MAX_DEG"),
                throttle_min=self._p("FW_THROTTLE_MIN"),
                throttle_max=self._p("FW_THROTTLE_MAX"),
            )
        )
        self.rate_controller = RateControllerFW(
            RateControllerFWConfig(
                dt=self.dt,
                roll_p=self._p("FW_ROLLRATE_P"),
                roll_i=self._p("FW_ROLLRATE_I"),
                roll_d=self._p("FW_ROLLRATE_D"),
                pitch_p=self._p("FW_PITCHRATE_P"),
                pitch_i=self._p("FW_PITCHRATE_I"),
                pitch_d=self._p("FW_PITCHRATE_D"),
                yaw_p=self._p("FW_YAWRATE_P"),
                yaw_i=self._p("FW_YAWRATE_I"),
                yaw_d=self._p("FW_YAWRATE_D"),
                rate_i_max=self._p("FW_RATE_I_MAX"),
                rate_out_max=self._p("FW_RATE_OUT_MAX"),
                dterm_cutoff_hz=self._p("FW_DTERM_CUTOFF_HZ"),
                airspeed_trim_mps=self._p("FW_AIRSPEED_TRIM"),
                airspeed_min_mps=self._p("FW_AIRSPEED_MIN"),
                airspeed_scale_min=self._p("FW_AIRSPEED_SCALE_MIN"),
                airspeed_scale_max=self._p("FW_AIRSPEED_SCALE_MAX"),
            )
        )
        self.attitude_controller = AttitudeControllerFW(
            AttitudeControllerFWConfig(
                roll_p=self._p("FW_ROLL_P"),
                pitch_p=self._p("FW_PITCH_P"),
                yaw_damping_p=self._p("FW_YAW_DAMPING_P"),
                turn_coord_gain=self._p("FW_TURN_COORD_GAIN"),
                rate_sp_max_rad_s=self._p("FW_RATE_SP_MAX_DEG") * DEG2RAD,
                airspeed_min_mps=self._p("FW_AIRSPEED_MIN"),
            )
        )
        self.tecs = TECSController(
            TECSConfig(
                dt=self.dt,
                throttle_trim=self._p("FW_THROTTLE_TRIM"),
                throttle_min=self._p("FW_THROTTLE_MIN"),
                throttle_max=self._p("FW_THROTTLE_MAX"),
                pitch_trim_rad=self._p("FW_PITCH_TRIM_DEG") * DEG2RAD,
                pitch_min_rad=self._p("FW_PITCH_MIN_DEG") * DEG2RAD,
                pitch_max_rad=self._p("FW_PITCH_MAX_DEG") * DEG2RAD,
                airspeed_min_mps=self._p("FW_AIRSPEED_MIN"),
                airspeed_max_mps=self._p("FW_AIRSPEED_MAX"),
                climb_rate_max_mps=self._p("FW_CLIMB_RATE_MAX"),
                sink_rate_max_mps=self._p("FW_SINK_RATE_MAX"),
                total_energy_p=self._p("FW_TECS_TOTAL_P"),
                total_energy_i=self._p("FW_TECS_TOTAL_I"),
                balance_p=self._p("FW_TECS_BALANCE_P"),
                balance_i=self._p("FW_TECS_BALANCE_I"),
                height_rate_p=self._p("FW_TECS_HDOT_P"),
                airspeed_rate_p=self._p("FW_TECS_VA_P"),
                integrator_max=self._p("FW_TECS_I_MAX"),
            )
        )
        self.l1 = L1Controller(
            L1Config(
                period_s=self._p("FW_L1_PERIOD"),
                damping=self._p("FW_L1_DAMPING"),
                bank_max_rad=self._p("FW_BANK_MAX_DEG") * DEG2RAD,
                airspeed_min_mps=self._p("FW_AIRSPEED_MIN"),
            )
        )
        self._l1_debug = None

    def _publish_vars(
        self,
        sim_time: float,
        mode: str,
        phase: str,
        state: dict[str, float],
        airspeed: float,
        ground_velocity: np.ndarray,
        att_sp: np.ndarray,
        rate_sp: np.ndarray,
        moments: np.ndarray,
        throttle_sp: float,
        setpoint: dict[str, Any],
        allocator_status: dict[str, bool],
    ) -> None:
        l1 = self._l1_debug
        self.vars.clear()
        self.vars.update(
            {
                "sim_time": float(sim_time),
                "flight_mode": mode,
                "mission_phase": phase,
                "active_waypoint": int(setpoint.get("active_waypoint", 0)),
                "airspeed_mps": float(airspeed),
                "groundspeed_mps": float(np.linalg.norm(ground_velocity[:2])),
                "altitude_m": -float(state["z"]),
                "att_sp_phi": float(att_sp[0]),
                "att_sp_theta": float(att_sp[1]),
                "att_sp_psi": float(att_sp[2]),
                "rate_sp_p": float(rate_sp[0]),
                "rate_sp_q": float(rate_sp[1]),
                "rate_sp_r": float(rate_sp[2]),
                "moment_sp_l": float(moments[0]),
                "moment_sp_m": float(moments[1]),
                "moment_sp_n": float(moments[2]),
                "throttle_sp": float(throttle_sp),
                "surface_saturated": bool(
                    allocator_status.get("surface_saturated", False)
                ),
                "throttle_saturated": bool(
                    allocator_status.get("throttle_saturated", False)
                ),
            }
        )
        self.vars.update(self.rate_controller.get_debug())
        self.vars.update(self.attitude_controller.get_debug())
        self.vars.update(self.tecs.get_debug())
        self.vars.update(
            {
                "l1_xte_m": 0.0 if l1 is None else l1.cross_track_error_m,
                "l1_along_m": 0.0 if l1 is None else l1.along_track_m,
                "l1_roll_sp_rad": 0.0 if l1 is None else l1.roll_sp_rad,
                "l1_lat_accel_mps2": (
                    0.0 if l1 is None else l1.lateral_accel_mps2
                ),
            }
        )

    def _empty_vars(self) -> dict[str, Any]:
        return {
            "sim_time": 0.0,
            "flight_mode": "FW_STABILIZE",
            "mission_phase": "FW_STABILIZE",
            "active_waypoint": 0,
            "airspeed_mps": 0.0,
            "groundspeed_mps": 0.0,
            "altitude_m": 0.0,
            "att_sp_phi": 0.0,
            "att_sp_theta": 0.0,
            "att_sp_psi": 0.0,
            "rate_sp_p": 0.0,
            "rate_sp_q": 0.0,
            "rate_sp_r": 0.0,
            "moment_sp_l": 0.0,
            "moment_sp_m": 0.0,
            "moment_sp_n": 0.0,
            "throttle_sp": self.throttle_trim,
            "surface_saturated": False,
            "throttle_saturated": False,
            # Pre-allocated Rate Controller Debug keys
            "airspeed_scale": 1.0,
            "roll_cmd": 0.0,
            "pitch_cmd": 0.0,
            "yaw_cmd": 0.0,
            # Pre-allocated Attitude Controller Debug keys
            "roll_error": 0.0,
            "pitch_error": 0.0,
            "yaw_rate_ff": 0.0,
            # Pre-allocated TECS Controller Debug keys
            "h_sp": 0.0,
            "va_sp": 0.0,
            "total_energy_error": 0.0,
            "balance_error": 0.0,
            "theta_sp": 0.0,
            # Pre-allocated L1 Controller Debug keys
            "l1_xte_m": 0.0,
            "l1_along_m": 0.0,
            "l1_roll_sp_rad": 0.0,
            "l1_lat_accel_mps2": 0.0,
        }

    def _p(self, name: str) -> float:
        return float(self.params.require(name))

    @staticmethod
    def _extract_state(fdm_vars: dict[str, Any]) -> dict[str, float]:
        raw = fdm_vars.get("state", {}) or {}
        return {
            key: float(raw.get(key, 0.0))
            for key in (
                "u",
                "v",
                "w",
                "p",
                "q",
                "r",
                "phi",
                "theta",
                "psi",
                "x",
                "y",
                "z",
            )
        }

    @staticmethod
    def _extract_ground_velocity(
        fdm_vars: dict[str, Any],
        state: dict[str, float],
    ) -> np.ndarray:
        kine = fdm_vars.get("kine", {}) or {}
        if {"vn", "ve", "vd"}.issubset(kine):
            return np.array(
                [
                    float(kine.get("vn", 0.0)),
                    float(kine.get("ve", 0.0)),
                    float(kine.get("vd", 0.0)),
                ],
                dtype=float,
            )
        return _rotation_matrix(
            state["phi"],
            state["theta"],
            state["psi"],
        ) @ np.array([state["u"], state["v"], state["w"]], dtype=float)

    @staticmethod
    def _extract_airspeed(
        fdm_vars: dict[str, Any],
        state: dict[str, float],
    ) -> float:
        aero = fdm_vars.get("aero", {}) or {}
        if "Va" in aero:
            return float(aero["Va"])
        return float(
            np.linalg.norm([state["u"], state["v"], state["w"]])
        )


def _rotation_matrix(phi: float, theta: float, psi: float) -> np.ndarray:
    c_phi, s_phi = math.cos(phi), math.sin(phi)
    c_th, s_th = math.cos(theta), math.sin(theta)
    c_psi, s_psi = math.cos(psi), math.sin(psi)
    return np.array(
        [
            [
                c_psi * c_th,
                -s_psi * c_phi + c_psi * s_th * s_phi,
                s_psi * s_phi + c_psi * s_th * c_phi,
            ],
            [
                s_psi * c_th,
                c_psi * c_phi + s_psi * s_th * s_phi,
                -c_psi * s_phi + c_psi * s_th * c_phi,
            ],
            [-s_th, c_th * s_phi, c_th * c_phi],
        ],
        dtype=float,
    )
