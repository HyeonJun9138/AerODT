"""
Flight Controller
=================
Facade that orchestrates multicopter and fixed-wing flight-control backends.

Author: LV Thang Nguyen
Date: 2026-05-20
"""

from __future__ import annotations

import math
from typing import Any

import numpy as np

from kafc.fw import FCSFixedWing
from kafc.mc import FCSMulticopter
from kafc.vtol.vtol_manager import TRANSITION_MODES
from kafc.vtol.vtol_manager import VTOL_FW
from kafc.vtol.vtol_manager import VTOL_MC
from kafc.vtol.vtol_manager import VTOL_TRANS_FW
from kafc.vtol.vtol_manager import VTOL_TRANS_MC
from kafc.vtol.vtol_manager import VTOLManager
from kafc.vtol.vtol_tiltrotor import TiltrotorVTOL
from kafc.vtol.vtol_type import VTOLType


class FlightController:
    """Top-level facade for pure MC/FW control and VTOL transitions."""

    def __init__(
        self,
        dt: float,
        vtol_type: VTOLType | None = None,
        param_path: str | None = None,
    ) -> None:
        self.dt = float(dt)
        self.mc = FCSMulticopter(dt=self.dt)
        self.fw = FCSFixedWing(dt=self.dt)
        self.fw.params = self.mc.params
        self.fw.reconfigure(reset=True)
        self.manager = VTOLManager()
        self.vtol_type = vtol_type or TiltrotorVTOL()
        self.active_backend = "MC"
        self.vars: dict[str, Any] = {}
        self._last_tilt_angle_deg = 90.0
        self._back_decel_pitch_integral = 0.0
        self._back_prev_airspeed_mps: float | None = None
        self._back_prev_time_s: float | None = None
        self._back_decel_actual_mps2 = 0.0

        if param_path is not None:
            self.load_param(param_path)
        else:
            self._publish_backend_vars(self.mc.vars, "MC")

    @property
    def failsafe_enabled(self) -> bool:
        """Expose failsafe toggle from parameter store.
        
        Note: Disabled at this phase of the project.
        """
        return False

    @property
    def params(self):
        """Expose the shared parameter store through the MC backend."""
        return self.mc.params

    def __getattr__(self, name: str) -> Any:
        """Delegate existing MC-oriented attributes to the MC backend."""
        return getattr(self.mc, name)

    def load_param(self, path: str) -> None:
        """Load a shared parameter file into both mode-specific backends."""
        self.mc.load_param(path)
        self.fw.load_param(path)
        self._publish_backend_vars(self.mc.vars, "MC")

    def load_allocator(self, matrix_path: str) -> None:
        """Load the multicopter allocator matrix."""
        self.mc.load_allocator(matrix_path)

    def set_rotors_config(self, rotors_config: dict[str, Any]) -> None:
        """Inject aircraft rotor configuration into FW and VTOL-type logic."""
        self.fw.set_rotors_config(rotors_config)
        self.vtol_type.set_rotors_config(rotors_config)

    def reconfigure(self, reset: bool = True) -> None:
        """Rebuild both backend controllers from their current parameters."""
        self.mc.reconfigure(reset=reset)
        self.fw.reconfigure(reset=reset)
        if reset:
            self.manager.reset()
        self._publish_backend_vars(self._active_vars(), self.active_backend)

    def reset(self) -> None:
        """Reset both backends and top-level telemetry."""
        self.mc.reset()
        self.fw.reset()
        self.manager.reset()
        self.active_backend = "MC"
        self._last_tilt_angle_deg = 90.0
        self._back_decel_pitch_integral = 0.0
        self._back_prev_airspeed_mps = None
        self._back_prev_time_s = None
        self._back_decel_actual_mps2 = 0.0
        self._publish_backend_vars(self.mc.vars, "MC")

    def step(
        self,
        fdm_vars: dict[str, Any],
        setpoint: dict[str, Any],
        sim_time: float,
    ) -> dict[str, float]:
        """Dispatch pure MC/FW or blended VTOL transition setpoints."""
        mode = str(setpoint.get("mode", "MC_POSITION")).upper()
        requested_vtol_mode = setpoint.get("vtol_mode")
        if requested_vtol_mode is not None:
            requested_vtol_mode = str(requested_vtol_mode).upper()
            if requested_vtol_mode in TRANSITION_MODES:
                return self._step_transition(
                    fdm_vars,
                    setpoint,
                    sim_time,
                    requested_vtol_mode,
                )
            self.manager.set_mode(requested_vtol_mode)
            if requested_vtol_mode == VTOL_FW:
                return self._step_fw(fdm_vars, setpoint, sim_time)
            if requested_vtol_mode == VTOL_MC:
                return self._step_mc(fdm_vars, setpoint, sim_time)

        if self.manager.vtol_mode in TRANSITION_MODES:
            return self._step_transition(
                fdm_vars,
                setpoint,
                sim_time,
                self.manager.vtol_mode,
            )

        if self.failsafe_enabled and self._quadchute_required(fdm_vars, setpoint, sim_time, mode):
            return self._step_quadchute(fdm_vars, setpoint, sim_time)

        if mode.startswith("FW_"):
            return self._step_fw(fdm_vars, setpoint, sim_time)
        if mode.startswith("MC_"):
            return self._step_mc(fdm_vars, setpoint, sim_time)

        return self._step_mc(fdm_vars, setpoint, sim_time)

    def get_debug(self) -> dict[str, Any]:
        """Return merged top-level/backend telemetry."""
        return dict(self.vars)

    def _step_mc(
        self,
        fdm_vars: dict[str, Any],
        setpoint: dict[str, Any],
        sim_time: float,
    ) -> dict[str, float]:
        controls = self.mc.step(fdm_vars, setpoint, sim_time)
        controls.update(self.vtol_type.tilt_defaults(VTOL_MC))
        tilt = self._mean_tilt_from_controls(controls, default=90.0)
        self._last_tilt_angle_deg = tilt
        self.manager.set_pure_backend("MC", tilt)
        self._publish_backend_vars(self.mc.vars, "MC")
        self._publish_setpoint_tags(setpoint)
        return controls

    def _step_fw(
        self,
        fdm_vars: dict[str, Any],
        setpoint: dict[str, Any],
        sim_time: float,
    ) -> dict[str, float]:
        controls = self.fw.step(fdm_vars, setpoint, sim_time)
        controls.update(self.vtol_type.tilt_defaults(VTOL_FW))
        tilt = self._mean_tilt_from_controls(controls, default=0.0)
        self._last_tilt_angle_deg = tilt
        self.manager.set_pure_backend("FW", tilt)
        self._publish_backend_vars(self.fw.vars, "FW")
        self._publish_setpoint_tags(setpoint)
        return controls

    def _step_transition(
        self,
        fdm_vars: dict[str, Any],
        setpoint: dict[str, Any],
        sim_time: float,
        transition_mode: str,
    ) -> dict[str, float]:
        """Run both backends and blend actuators for a VTOL transition."""
        transition_mode = str(transition_mode).upper()
        transition_started = (
            self.manager.vtol_mode != transition_mode
            or self.manager.transition_start_time is None
        )
        self.manager.request_transition(transition_mode, sim_time)
        if transition_started and transition_mode == VTOL_TRANS_MC:
            self._back_decel_pitch_integral = 0.0
            self._back_prev_airspeed_mps = None
            self._back_prev_time_s = None
            self._back_decel_actual_mps2 = 0.0

        if self.failsafe_enabled and self._quadchute_required(
            fdm_vars,
            setpoint,
            sim_time,
            transition_mode,
        ):
            return self._step_quadchute(fdm_vars, setpoint, sim_time)

        elapsed = (
            0.0
            if self.manager.transition_start_time is None
            else max(0.0, float(sim_time) - float(self.manager.transition_start_time))
        )
        airspeed = self._extract_airspeed(fdm_vars)
        altitude = self._extract_altitude(fdm_vars)
        altitude_sp = self._extract_altitude_sp(fdm_vars, setpoint)
        back_schedule: dict[str, float] | None = None
        target_tilt_lambda = 0.0
        tilt_rate_max = self._p("TR_TILT_RATE_MAX", 20.0)

        if transition_mode == VTOL_TRANS_FW:
            time_lambda = self._front_transition_time_lambda(elapsed)
            blend_lambda = time_lambda
            completion_lambda = blend_lambda
            target_tilt_lambda = blend_lambda
        elif transition_mode == VTOL_TRANS_MC:
            back_schedule = self._back_transition_schedule(elapsed, airspeed)
            blend_lambda = back_schedule["fw_weight"]
            completion_lambda = blend_lambda
            target_tilt_lambda = back_schedule["tilt_lambda"]
            tilt_rate_max = self._p(
                "TR_BACK_TILT_RATE_MAX",
                self._p("TR_TILT_RATE_MAX", 20.0),
            )
        else:
            raise ValueError(f"Unknown transition mode: {transition_mode}")

        target_tilt = self.vtol_type.tilt_from_lambda(target_tilt_lambda)
        tilt = self._rate_limit_tilt(target_tilt, tilt_rate_max)

        mc_sp = self._build_mc_transition_setpoint(
            fdm_vars,
            setpoint,
            altitude_sp,
            transition_mode,
            airspeed,
        )
        fw_sp = self._build_fw_transition_setpoint(
            fdm_vars,
            setpoint,
            altitude_sp,
            transition_mode,
            sim_time,
        )
        mc_controls = self.mc.step(fdm_vars, mc_sp, sim_time)
        fw_controls = self.fw.step(fdm_vars, fw_sp, sim_time)
        if transition_mode == VTOL_TRANS_FW:
            mc_controls = self._shape_front_mc_controls(mc_controls, blend_lambda)
        elif transition_mode == VTOL_TRANS_MC and back_schedule is not None:
            mc_controls = self._shape_back_mc_controls(mc_controls, back_schedule)

        controls = self._blend_transition_controls(
            mc_controls=mc_controls,
            fw_controls=fw_controls,
            transition_mode=transition_mode,
            blend_lambda=blend_lambda,
            tilt_angle_deg=tilt,
            elapsed_s=elapsed,
            airspeed_mps=airspeed,
            back_schedule=back_schedule,
        )

        self.manager.update_transition(
            transition_lambda=completion_lambda,
            tilt_angle_deg=tilt,
            sim_time=sim_time,
            reason=transition_mode,
        )
        self._publish_transition_vars(
            fdm_vars=fdm_vars,
            setpoint=setpoint,
            transition_mode=transition_mode,
            airspeed_mps=airspeed,
            altitude_m=altitude,
            altitude_sp_m=altitude_sp,
            blend_lambda=blend_lambda,
        )
        if transition_mode == VTOL_TRANS_FW:
            self._publish_front_transition_schedule(airspeed, tilt, blend_lambda)
        elif transition_mode == VTOL_TRANS_MC and back_schedule is not None:
            self._publish_back_transition_schedule(
                fdm_vars,
                airspeed,
                tilt,
                elapsed,
                back_schedule,
            )

        if transition_mode == VTOL_TRANS_FW and self._front_transition_complete(
            airspeed,
            tilt,
        ):
            self.manager.complete_transition(VTOL_FW, tilt_angle_deg=0.0)
            controls = self._step_fw(fdm_vars, fw_sp, sim_time)
        elif transition_mode == VTOL_TRANS_MC and self._back_transition_complete(
            fdm_vars,
            airspeed,
            tilt,
            elapsed,
        ):
            self.manager.complete_transition(VTOL_MC, tilt_angle_deg=90.0)
            controls = self._step_mc(fdm_vars, mc_sp, sim_time)

        return controls

    def _step_quadchute(
        self,
        fdm_vars: dict[str, Any],
        setpoint: dict[str, Any],
        sim_time: float,
    ) -> dict[str, float]:
        """Emergency transition reversion into multicopter stabilization.

        Placeholder: This method is currently disabled at this phase of the project.
        """
        altitude_sp = self._extract_altitude_sp(fdm_vars, setpoint)
        mc_sp = self._build_mc_transition_setpoint(
            fdm_vars,
            setpoint,
            altitude_sp,
        )
        mc_sp["mode"] = "MC_ALTITUDE"
        controls = self.mc.step(fdm_vars, mc_sp, sim_time)
        tilt = self._rate_limit_tilt(90.0)
        controls.update(self._tilt_controls(tilt))
        self.manager.activate_quadchute(sim_time, tilt)
        self._publish_transition_vars(
            fdm_vars=fdm_vars,
            setpoint=setpoint,
            transition_mode="QUADCHUTE",
            airspeed_mps=self._extract_airspeed(fdm_vars),
            altitude_m=self._extract_altitude(fdm_vars),
            altitude_sp_m=altitude_sp,
            blend_lambda=0.0,
        )
        self.vars["flight_mode"] = "VTOL_QUADCHUTE"
        self.vars["mission_phase"] = "VTOL_QUADCHUTE"
        return controls

    def _blend_transition_controls(
        self,
        mc_controls: dict[str, float],
        fw_controls: dict[str, float],
        transition_mode: str,
        blend_lambda: float,
        tilt_angle_deg: float,
        elapsed_s: float,
        airspeed_mps: float = 0.0,
        back_schedule: dict[str, float] | None = None,
    ) -> dict[str, float]:
        """Blend backend actuator outputs into a single FDM command."""
        lam = self._clamp01(blend_lambda)
        surface_weight = lam
        if transition_mode == VTOL_TRANS_FW:
            surface_weight = self._front_fw_surface_weight(
                min(lam, self._airspeed_lambda(airspeed_mps))
            )
        elif transition_mode == VTOL_TRANS_MC and back_schedule is not None:
            surface_weight = self._clamp01(back_schedule["fw_surface_weight"])
        controls = {
            "lrv": surface_weight * float(fw_controls.get("lrv", 0.0)),
            "rrv": surface_weight * float(fw_controls.get("rrv", 0.0)),
            "ail": surface_weight * float(fw_controls.get("ail", 0.0)),
        }

        _ = elapsed_s
        back_thr = self._clamp01(self._p("TR_B_TRANS_THR", 0.25))

        for rotor in self._rotor_actuators():
            key = rotor["throttle"]
            mc_value = self._clamp01(mc_controls.get(key, 0.0))
            fw_value = self._clamp01(fw_controls.get(key, 0.0))
            is_tiltable = bool(rotor["is_tiltable"])

            if transition_mode == VTOL_TRANS_FW:
                if is_tiltable:
                    fw_weight = self._front_fw_throttle_weight(lam)
                    value = (1.0 - lam) * mc_value + lam * fw_weight * fw_value
                else:
                    value = self._front_rear_motor_weight(lam) * mc_value
            elif transition_mode == VTOL_TRANS_MC and back_schedule is not None:
                mc_weight = self._clamp01(back_schedule["mc_throttle_weight"])
                idle_throttle = self._clamp01(back_schedule["mc_idle_throttle"])
                fw_back_throttle = self._clamp01(back_schedule["fw_throttle"])
                if is_tiltable:
                    fw_component = (1.0 - mc_weight) * min(fw_value, fw_back_throttle)
                    mc_component = mc_weight * mc_value
                    value = max(idle_throttle, fw_component + mc_component)
                else:
                    value = max(idle_throttle, mc_weight * mc_value)
            else:
                if is_tiltable:
                    value = (1.0 - lam) * max(mc_value, back_thr) + lam * fw_value
                else:
                    value = (1.0 - lam) * mc_value + lam * back_thr

            controls[key] = self._clamp01(value)

        controls.update(self._tilt_controls(tilt_angle_deg))
        return controls

    def _build_mc_transition_setpoint(
        self,
        fdm_vars: dict[str, Any],
        setpoint: dict[str, Any],
        altitude_sp_m: float,
        transition_mode: str = "",
        airspeed_mps: float = 0.0,
    ) -> dict[str, Any]:
        """Build an MC altitude-hold setpoint for transition stabilization."""
        state = fdm_vars.get("state", {}) or {}
        altitude = self._extract_altitude(fdm_vars)
        alt_error = float(altitude_sp_m) - altitude
        vel_z_sp = self._clamp(
            -0.5 * alt_error,
            -float(getattr(self.mc, "vel_z_max", 3.0)),
            float(getattr(self.mc, "vel_z_max", 3.0)),
        )
        mc_sp = {
            "mode": "MC_ALTITUDE",
            "armed": bool(setpoint.get("armed", True)),
            "vel_z_sp": vel_z_sp,
            "psi_sp": float(setpoint.get("psi_sp", state.get("psi", 0.0))),
            "active_waypoint": int(setpoint.get("active_waypoint", 0)),
        }
        if (
            transition_mode == VTOL_TRANS_FW
            and airspeed_mps < self._p("TR_ARSP_BLEND", 15.0)
        ):
            pitch_deg = self._p("TR_FRONT_ACCEL_PITCH_DEG", -1.0)
            mc_sp.update(
                {
                    "mode": "MC_ATTITUDE",
                    "alt_hold": True,
                    "att_sp": [
                        0.0,
                        math.radians(pitch_deg),
                        float(setpoint.get("psi_sp", state.get("psi", 0.0))),
                    ],
                }
            )
        return mc_sp

    def _build_fw_transition_setpoint(
        self,
        fdm_vars: dict[str, Any],
        setpoint: dict[str, Any],
        altitude_sp_m: float,
        transition_mode: str = "",
        sim_time: float = 0.0,
    ) -> dict[str, Any]:
        """Build an FW setpoint for surface and forward-thrust guidance."""
        if str(transition_mode).upper() == VTOL_TRANS_FW:
            return {
                "mode": "FW_STABILIZE",
                "roll_sp": float(setpoint.get("roll_sp", 0.0)),
                "pitch_sp": math.radians(
                    self._p("TR_FRONT_FW_PITCH_SP_DEG", 0.0)
                ),
                "throttle_sp": self._p("FW_THROTTLE_MAX", 1.0),
                "active_waypoint": int(setpoint.get("active_waypoint", 0)),
                "mission_phase": str(
                    setpoint.get("mission_phase", "VTOL_TRANSITION")
                ),
            }

        if str(transition_mode).upper() == VTOL_TRANS_MC:
            return {
                "mode": "FW_STABILIZE",
                "roll_sp": float(setpoint.get("roll_sp", 0.0)),
                "pitch_sp": self._back_decel_pitch_sp_rad(fdm_vars, sim_time),
                "throttle_sp": self._p("TR_BACK_FW_THR", 0.0),
                "active_waypoint": int(setpoint.get("active_waypoint", 0)),
                "mission_phase": str(
                    setpoint.get("mission_phase", "VTOL_TRANSITION_MC")
                ),
            }

        mode = str(setpoint.get("fw_mode", setpoint.get("mode", ""))).upper()
        if mode == "FW_AUTO":
            fw_sp = dict(setpoint)
            fw_sp["mode"] = "FW_AUTO"
            fw_sp["altitude_sp_m"] = altitude_sp_m
            return fw_sp

        return {
            "mode": "FW_CRUISE",
            "altitude_sp_m": altitude_sp_m,
            "airspeed_sp_mps": float(
                setpoint.get(
                    "airspeed_sp_mps",
                    self._p("FW_AIRSPEED_TRIM", 25.0),
                )
            ),
            "height_rate_sp_mps": float(setpoint.get("height_rate_sp_mps", 0.0)),
            "roll_sp": float(setpoint.get("roll_sp", 0.0)),
            "active_waypoint": int(setpoint.get("active_waypoint", 0)),
            "mission_phase": str(setpoint.get("mission_phase", "VTOL_TRANSITION")),
        }

    def _publish_transition_vars(
        self,
        fdm_vars: dict[str, Any],
        setpoint: dict[str, Any],
        transition_mode: str,
        airspeed_mps: float,
        altitude_m: float,
        altitude_sp_m: float,
        blend_lambda: float,
    ) -> None:
        """Publish a merged transition blackboard for logging and visualization."""
        self.active_backend = "VTOL"
        self.vars.clear()
        self.vars.update(self.mc.vars)
        for key, value in self.fw.vars.items():
            self.vars[f"fw_{key}"] = value
            self.vars.setdefault(key, value)
        self.vars.update(self.manager.as_dict())
        self.vars.update(
            {
                "active_backend": "VTOL",
                "flight_mode": transition_mode,
                "mission_phase": str(
                    setpoint.get("mission_phase", transition_mode)
                ),
                "active_waypoint": int(setpoint.get("active_waypoint", 0)),
                "airspeed_mps": float(airspeed_mps),
                "altitude_m": float(altitude_m),
                "altitude_sp_m": float(altitude_sp_m),
                "transition_blend_lambda": self._clamp01(blend_lambda),
                "transition_airspeed_lambda": self._airspeed_lambda(airspeed_mps),
            }
        )
        self.vars.setdefault("sim_time", float(fdm_vars.get("time", 0.0)))

    def _quadchute_required(
        self,
        fdm_vars: dict[str, Any],
        setpoint: dict[str, Any],
        sim_time: float,
        candidate_mode: str,
    ) -> bool:
        """Return True when transition/FW safety guards require MC recovery.

        Placeholder: Safety failsafes are disabled at this phase of the project.
        """
        return False

    def _shape_front_mc_controls(
        self,
        controls: dict[str, float],
        blend_lambda: float,
    ) -> dict[str, float]:
        """Apply PX4-style MC axis weighting for front transition."""
        lam = self._clamp01(blend_lambda)
        fz_sp = float(self.mc.vars.get("fz_sp", self.mc.fz_sp_cache))
        fz_norm = fz_sp * (4.0 / max(self.mc.fz_max, 1e-6))
        diff_weight = self._lerp(
            self._p("TR_FRONT_MC_DIFF_W0", 1.0),
            self._p("TR_FRONT_MC_DIFF_W1", 0.0),
            lam,
        )
        torque_sp = np.array(
            [
                self.mc.vars.get("torque_sp_L", 0.0),
                self.mc.vars.get("torque_sp_M", 0.0),
                self.mc.vars.get("torque_sp_N", 0.0),
            ],
            dtype=float,
        )
        torque_sp[0] *= self._p("TR_FRONT_MC_ROLL_W", 0.0) * diff_weight
        torque_sp[1] *= self._p("TR_FRONT_MC_PITCH_W", 1.0) * diff_weight
        torque_sp[2] *= self._p("TR_FRONT_MC_YAW_W", 0.0) * diff_weight
        shaped = self.mc.allocator.allocate(fz_norm, torque_sp)
        for key in ("lrv", "rrv", "ail"):
            shaped[key] = float(controls.get(key, 0.0))
        return shaped

    def _shape_back_mc_controls(
        self,
        controls: dict[str, float],
        schedule: dict[str, float],
    ) -> dict[str, float]:
        """Apply staged MC axis authority during back transition."""
        fz_sp = float(self.mc.vars.get("fz_sp", self.mc.fz_sp_cache))
        fz_norm = fz_sp * (4.0 / max(self.mc.fz_max, 1e-6))
        torque_sp = np.array(
            [
                self.mc.vars.get("torque_sp_L", 0.0),
                self.mc.vars.get("torque_sp_M", 0.0),
                self.mc.vars.get("torque_sp_N", 0.0),
            ],
            dtype=float,
        )
        torque_sp[0] *= schedule["mc_roll_weight"]
        torque_sp[1] *= schedule["mc_pitch_weight"]
        torque_sp[2] *= schedule["mc_yaw_weight"]
        shaped = self.mc.allocator.allocate(fz_norm, torque_sp)
        for key in ("lrv", "rrv", "ail"):
            shaped[key] = float(controls.get(key, 0.0))
        return shaped

    def _front_transition_time_lambda(self, elapsed_s: float) -> float:
        """Return the slow tilt/control handoff lambda for front transition."""
        delay_s = max(self._p("TR_FRONT_TILT_DELAY_S", 0.0), 0.0)
        duration_s = max(self._p("TR_FRONT_TILT_TIME_S", 14.0), self.dt)
        raw = (float(elapsed_s) - delay_s) / duration_s
        return self._smoothstep(raw)

    def _front_transition_complete(
        self,
        airspeed_mps: float,
        tilt_angle_deg: float,
    ) -> bool:
        """Return whether geometry and airspeed are ready for pure FW mode."""
        tilt_norm = self._tilt_norm_from_angle(tilt_angle_deg)
        min_tilt_norm = self._clamp01(
            self._p("TR_FRONT_FW_SWITCH_TILT_NORM", 0.95)
        )
        min_airspeed = self._p(
            "TR_FRONT_FW_MIN_ARSP",
            self._p("TR_ARSP_TRANS", 22.0),
        )
        return bool(tilt_norm >= min_tilt_norm and airspeed_mps >= min_airspeed)

    def _front_rear_motor_weight(self, blend_lambda: float) -> float:
        """Return rear vertical motor weight during front transition."""
        lam = self._clamp01(blend_lambda)
        start = self._clamp01(
            self._p(
                "TR_REAR_MOT_FADE_START_L",
                self._p("TR_REAR_MOT_OFF_L", 0.75),
            )
        )
        end = self._clamp01(self._p("TR_REAR_MOT_FADE_END_L", 1.0))
        if end <= start:
            return 0.0 if lam >= end else 1.0
        fade = self._clamp01((lam - start) / (end - start))
        return 1.0 - fade

    def _front_fw_surface_weight(self, blend_lambda: float) -> float:
        """Return FW surface blend weight during front transition."""
        return self._lerp(
            self._p("TR_FRONT_FW_SURF_W0", 0.0),
            self._p("TR_FRONT_FW_SURF_W1", 1.0),
            blend_lambda,
        )

    def _front_fw_throttle_weight(self, blend_lambda: float) -> float:
        """Return FW tiltable-motor throttle weight during front transition."""
        return self._lerp(
            self._p("TR_FRONT_FW_THR_W0", 0.2),
            self._p("TR_FRONT_FW_THR_W1", 1.0),
            blend_lambda,
        )

    def _publish_front_transition_schedule(
        self,
        airspeed_mps: float,
        tilt_angle_deg: float,
        blend_lambda: float,
    ) -> None:
        """Publish staged front-transition schedule diagnostics."""
        lam = self._clamp01(blend_lambda)
        diff_weight = self._lerp(
            self._p("TR_FRONT_MC_DIFF_W0", 1.0),
            self._p("TR_FRONT_MC_DIFF_W1", 0.0),
            lam,
        )
        self.vars.update(
            {
                "transition_tilt_lambda": lam,
                "front_rear_motor_weight": self._front_rear_motor_weight(lam),
                "front_fw_surface_weight": self._front_fw_surface_weight(
                    min(lam, self._airspeed_lambda(airspeed_mps))
                ),
                "front_fw_throttle_weight": self._front_fw_throttle_weight(lam),
                "front_mc_diff_weight": diff_weight,
                "front_mc_roll_weight": (
                    self._p("TR_FRONT_MC_ROLL_W", 0.0) * diff_weight
                ),
                "front_mc_pitch_weight": (
                    self._p("TR_FRONT_MC_PITCH_W", 1.0) * diff_weight
                ),
                "front_mc_yaw_weight": (
                    self._p("TR_FRONT_MC_YAW_W", 0.0) * diff_weight
                ),
                "front_fw_switch_tilt_norm": self._p(
                    "TR_FRONT_FW_SWITCH_TILT_NORM",
                    0.95,
                ),
                "front_fw_min_airspeed_mps": self._p(
                    "TR_FRONT_FW_MIN_ARSP",
                    self._p("TR_ARSP_TRANS", 22.0),
                ),
                "front_transition_complete": self._front_transition_complete(
                    airspeed_mps,
                    tilt_angle_deg,
                ),
            }
        )

    def _back_transition_schedule(
        self,
        elapsed_s: float,
        airspeed_mps: float,
    ) -> dict[str, float]:
        """Return independent back-transition schedules for tilt and authority."""
        elapsed = max(0.0, float(elapsed_s))
        tilt_time = max(self._p("TR_BACK_TILT_TIME_S", 2.0), self.dt)
        tilt_lambda = 1.0 - self._smoothstep(elapsed / tilt_time)

        idle_s = max(self._p("TR_BACK_MC_IDLE_S", 1.0), 0.0)
        ramp_s = max(self._p("TR_BACK_MC_RAMP_S", 2.0), self.dt)
        mc_throttle_weight = self._smoothstep((elapsed - idle_s) / ramp_s)
        yaw_delay = max(self._p("TR_BACK_MC_YAW_DELAY_S", 3.0), 0.0)
        yaw_ramp = max(self._p("TR_BACK_MC_YAW_RAMP_S", 5.0), self.dt)
        yaw_lambda = self._smoothstep((elapsed - yaw_delay) / yaw_ramp)

        fw_surface_weight = self._back_fw_surface_weight(airspeed_mps)
        return {
            "tilt_lambda": self._clamp01(tilt_lambda),
            "fw_weight": 1.0 - mc_throttle_weight,
            "fw_surface_weight": self._clamp01(fw_surface_weight),
            "fw_throttle": self._clamp01(self._p("TR_BACK_FW_THR", 0.0)),
            "mc_throttle_weight": self._clamp01(mc_throttle_weight),
            "mc_idle_throttle": self._clamp01(
                self._p("TR_BACK_MC_IDLE_THR", 0.05)
            ),
            "mc_roll_weight": (
                self._clamp01(self._p("TR_BACK_MC_ROLL_W", 0.8))
                * mc_throttle_weight
            ),
            "mc_pitch_weight": (
                self._clamp01(self._p("TR_BACK_MC_PITCH_W", 0.8))
                * mc_throttle_weight
            ),
            "mc_yaw_weight": (
                self._clamp01(self._p("TR_BACK_MC_YAW_W", 0.25))
                * yaw_lambda
            ),
        }

    def _back_fw_surface_weight(self, airspeed_mps: float) -> float:
        """Keep FW surfaces strong while speed is high enough to decelerate."""
        min_weight = self._clamp01(self._p("TR_BACK_FW_SURF_MIN_W", 0.25))
        low = self._p(
            "TR_BACK_FW_SURF_FADE_LOW_ARSP",
            self._p("TR_BACK_COMPLETE_ARSP", 8.0),
        )
        high = self._p(
            "TR_BACK_FW_SURF_FADE_HIGH_ARSP",
            self._p("TR_ARSP_BLEND", 15.0),
        )
        if high <= low:
            return 1.0 if airspeed_mps > low else min_weight
        speed_lambda = self._smoothstep((airspeed_mps - low) / (high - low))
        return self._lerp(min_weight, 1.0, speed_lambda)

    def _back_decel_pitch_sp_rad(
        self,
        fdm_vars: dict[str, Any],
        sim_time: float,
    ) -> float:
        """Return PX4-style pitch-up setpoint for back-transition decel."""
        target_decel = -abs(self._p("TR_BACK_DECEL_SP_MPS2", -1.5))
        actual_accel = self._back_decel_from_airspeed(fdm_vars, sim_time)
        decel_error = actual_accel - target_decel
        limit_deg = abs(self._p("TR_BACK_DECEL_PITCH_LIM_DEG", 12.0))
        self._back_decel_pitch_integral = self._clamp(
            self._back_decel_pitch_integral
            + self._p("TR_BACK_DECEL_PITCH_I_DEG", 0.10) * decel_error * self.dt,
            -limit_deg,
            limit_deg,
        )
        pitch_deg = (
            self._p("TR_BACK_DECEL_PITCH_FF_DEG", 7.0)
            + self._p("TR_BACK_DECEL_PITCH_P_DEG", 1.0) * decel_error
            + self._back_decel_pitch_integral
        )
        return math.radians(self._clamp(pitch_deg, -limit_deg, limit_deg))

    def _back_decel_from_airspeed(
        self,
        fdm_vars: dict[str, Any],
        sim_time: float,
    ) -> float:
        """Return filtered dVa/dt for back-transition deceleration feedback."""
        airspeed = self._extract_airspeed(fdm_vars)
        if self._back_prev_airspeed_mps is None or self._back_prev_time_s is None:
            self._back_prev_airspeed_mps = airspeed
            self._back_prev_time_s = float(sim_time)
            self._back_decel_actual_mps2 = 0.0
            return self._back_decel_actual_mps2

        dt = max(float(sim_time) - self._back_prev_time_s, self.dt)
        raw = (airspeed - self._back_prev_airspeed_mps) / dt
        tau = max(self._p("TR_BACK_DECEL_FILTER_TAU_S", 0.35), self.dt)
        alpha = self._clamp01(dt / (tau + dt))
        self._back_decel_actual_mps2 += alpha * (raw - self._back_decel_actual_mps2)
        self._back_prev_airspeed_mps = airspeed
        self._back_prev_time_s = float(sim_time)
        return self._back_decel_actual_mps2

    def _back_transition_complete(
        self,
        fdm_vars: dict[str, Any],
        airspeed_mps: float,
        tilt_angle_deg: float,
        elapsed_s: float,
    ) -> bool:
        """Return whether back transition has reached stable MC handoff."""
        if elapsed_s < self._p("TR_BACK_MIN_TIME_S", 6.0):
            return False
        if airspeed_mps > self._p("TR_BACK_COMPLETE_ARSP", 8.0):
            return False
        if tilt_angle_deg < self._p("TR_BACK_COMPLETE_TILT_DEG", 89.0):
            return False
        max_rate = self._p("TR_BACK_COMPLETE_RATE_DPS", 60.0)
        return bool(np.max(np.abs(self._body_rates_deg_s(fdm_vars))) <= max_rate)

    def _publish_back_transition_schedule(
        self,
        fdm_vars: dict[str, Any],
        airspeed_mps: float,
        tilt_angle_deg: float,
        elapsed_s: float,
        schedule: dict[str, float],
    ) -> None:
        """Publish back-transition schedule diagnostics."""
        rates = self._body_rates_deg_s(fdm_vars)
        self.vars.update(
            {
                "back_tilt_lambda": schedule["tilt_lambda"],
                "back_fw_weight": schedule["fw_weight"],
                "back_fw_surface_weight": schedule["fw_surface_weight"],
                "back_fw_throttle": schedule["fw_throttle"],
                "back_mc_throttle_weight": schedule["mc_throttle_weight"],
                "back_mc_idle_throttle": schedule["mc_idle_throttle"],
                "back_mc_roll_weight": schedule["mc_roll_weight"],
                "back_mc_pitch_weight": schedule["mc_pitch_weight"],
                "back_mc_yaw_weight": schedule["mc_yaw_weight"],
                "back_decel_actual_mps2": self._back_decel_actual_mps2,
                "back_decel_pitch_sp_deg": math.degrees(
                    float(self.fw.vars.get("att_sp_theta", 0.0))
                ),
                "back_completion_airspeed_mps": self._p(
                    "TR_BACK_COMPLETE_ARSP",
                    8.0,
                ),
                "back_transition_complete": self._back_transition_complete(
                    fdm_vars,
                    airspeed_mps,
                    tilt_angle_deg,
                    elapsed_s,
                ),
                "body_rate_p_deg_s": rates[0],
                "body_rate_q_deg_s": rates[1],
                "body_rate_r_deg_s": rates[2],
            }
        )

    def _airspeed_lambda(self, airspeed_mps: float) -> float:
        blend = self._p("TR_ARSP_BLEND", 15.0)
        trans = self._p("TR_ARSP_TRANS", 22.0)
        if trans <= blend:
            return 1.0 if airspeed_mps >= trans else 0.0
        return self._clamp01((float(airspeed_mps) - blend) / (trans - blend))

    def _rate_limit_tilt(
        self,
        target_deg: float,
        rate_max_deg_s: float | None = None,
    ) -> float:
        rate = (
            max(self._p("TR_TILT_RATE_MAX", 20.0), 0.0)
            if rate_max_deg_s is None
            else max(float(rate_max_deg_s), 0.0)
        )
        max_delta = rate * self.dt
        current = float(self._last_tilt_angle_deg)
        delta = self._clamp(float(target_deg) - current, -max_delta, max_delta)
        self._last_tilt_angle_deg = current + delta
        return self._last_tilt_angle_deg

    def _tilt_controls(self, tilt_angle_deg: float) -> dict[str, float]:
        controls: dict[str, float] = {}
        for rotor in self.vtol_type.rotors_config.values():
            if not bool(rotor.get("is_tiltable", False)):
                continue
            actuator = str(rotor.get("tilt_actuator", "none"))
            if actuator != "none":
                controls[actuator] = float(tilt_angle_deg)
        if not controls:
            controls = {"tilt_L": float(tilt_angle_deg), "tilt_R": float(tilt_angle_deg)}
        return controls

    def _rotor_actuators(self) -> list[dict[str, Any]]:
        if self.vtol_type.rotors_config:
            rotors = []
            for rotor_id, rotor in self.vtol_type.rotors_config.items():
                rotors.append(
                    {
                        "id": rotor_id,
                        "throttle": str(
                            rotor.get("throttle_actuator", f"throttle{str(rotor_id)[-1]}")
                        ),
                        "is_tiltable": bool(rotor.get("is_tiltable", False)),
                    }
                )
            return rotors
        return [
            {"id": "rotor1", "throttle": "throttle1", "is_tiltable": True},
            {"id": "rotor2", "throttle": "throttle2", "is_tiltable": False},
            {"id": "rotor3", "throttle": "throttle3", "is_tiltable": True},
            {"id": "rotor4", "throttle": "throttle4", "is_tiltable": False},
        ]

    @staticmethod
    def _extract_airspeed(fdm_vars: dict[str, Any]) -> float:
        aero = fdm_vars.get("aero", {}) or {}
        if "Va" in aero:
            return float(aero["Va"])
        state = fdm_vars.get("state", {}) or {}
        return math.sqrt(
            float(state.get("u", 0.0)) ** 2
            + float(state.get("v", 0.0)) ** 2
            + float(state.get("w", 0.0)) ** 2
        )

    @staticmethod
    def _body_rates_deg_s(fdm_vars: dict[str, Any]) -> np.ndarray:
        state = fdm_vars.get("state", {}) or {}
        return np.degrees(
            np.array(
                [
                    float(state.get("p", 0.0)),
                    float(state.get("q", 0.0)),
                    float(state.get("r", 0.0)),
                ],
                dtype=float,
            )
        )

    @staticmethod
    def _extract_altitude(fdm_vars: dict[str, Any]) -> float:
        env = fdm_vars.get("env", {}) or {}
        if "altitude" in env:
            return float(env["altitude"])
        state = fdm_vars.get("state", {}) or {}
        return -float(state.get("z", 0.0))

    def _extract_altitude_sp(
        self,
        fdm_vars: dict[str, Any],
        setpoint: dict[str, Any],
    ) -> float:
        if "altitude_sp_m" in setpoint:
            return float(setpoint["altitude_sp_m"])
        if "alt_m" in setpoint:
            return float(setpoint["alt_m"])
        if "pos_sp" in setpoint:
            pos_sp = setpoint["pos_sp"]
            if len(pos_sp) >= 3:
                return -float(pos_sp[2])
        return self._extract_altitude(fdm_vars)

    def _publish_backend_vars(
        self,
        backend_vars: dict[str, Any],
        backend_name: str,
    ) -> None:
        self.active_backend = backend_name
        self.vars.clear()
        self.vars.update(backend_vars)
        self.vars.update(self.manager.as_dict())
        self.vars["active_backend"] = backend_name
        self.vars.setdefault("flight_mode", f"{backend_name}_STANDBY")
        self.vars.setdefault("mission_phase", self.vars["flight_mode"])
        self.vars.setdefault("active_waypoint", 0)

    def _publish_setpoint_tags(self, setpoint: dict[str, Any]) -> None:
        """Preserve mission command tags after backend debug publication."""
        if "mission_phase" in setpoint:
            self.vars["mission_phase"] = str(setpoint["mission_phase"])
        if "active_waypoint" in setpoint:
            self.vars["active_waypoint"] = int(setpoint["active_waypoint"])
        self.vars["armed"] = bool(setpoint.get("armed", True))

    def _active_vars(self) -> dict[str, Any]:
        return self.fw.vars if self.active_backend == "FW" else self.mc.vars

    def _p(self, name: str, default: float) -> float:
        return float(self.params.get(name, default))

    @staticmethod
    def _clamp(value: float, lo: float, hi: float) -> float:
        return max(lo, min(hi, float(value)))

    @staticmethod
    def _clamp01(value: float) -> float:
        return max(0.0, min(1.0, float(value)))

    @classmethod
    def _smoothstep(cls, value: float) -> float:
        x = cls._clamp01(value)
        return x * x * (3.0 - 2.0 * x)

    @classmethod
    def _lerp(cls, start: float, end: float, lam: float) -> float:
        lam = cls._clamp01(lam)
        return (1.0 - lam) * float(start) + lam * float(end)

    def _tilt_norm_from_angle(self, tilt_angle_deg: float) -> float:
        hover = float(self.vtol_type.hover_tilt_deg)
        cruise = float(self.vtol_type.cruise_tilt_deg)
        denom = max(abs(hover - cruise), 1e-6)
        return self._clamp01((hover - float(tilt_angle_deg)) / denom)

    @staticmethod
    def _mean_tilt_from_controls(
        controls: dict[str, float],
        default: float,
    ) -> float:
        values = [
            float(value)
            for key, value in controls.items()
            if key.lower().startswith("tilt")
        ]
        if not values:
            return float(default)
        return float(sum(values) / len(values))
