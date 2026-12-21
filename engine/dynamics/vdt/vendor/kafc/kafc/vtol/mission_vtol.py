"""
VTOL Mission Manager
====================
Mission sequencer for vertical takeoff, transition, cruise, back-transition,
and vertical landing profiles.

Author: LV Thang Nguyen
Date: 2026-05-20
"""

from __future__ import annotations

from dataclasses import dataclass
import json
import math
from pathlib import Path
from typing import Any

import numpy as np

from kafc.vtol.vtol_manager import VTOL_FW
from kafc.vtol.vtol_manager import VTOL_MC
from kafc.vtol.vtol_manager import VTOL_TRANS_FW
from kafc.vtol.vtol_manager import VTOL_TRANS_MC
from dynamic.physic.earth_frames import geodetic_to_ecef
from dynamic.physic.earth_frames import rotation_ecef_to_ned


@dataclass(frozen=True)
class VTOLMissionConfig:
    """VTOL mission sequencing defaults and acceptance gates."""

    acceptance_radius_m: float = 80.0
    hover_acceptance_m: float = 3.0
    default_speed_mps: float = 25.0
    default_hover_speed_mps: float = 3.0
    default_altitude_m: float = 35.0
    min_transition_alt_m: float = 25.0
    front_transition_timeout_s: float = 70.0
    back_transition_lead_m: float = 0.0
    back_transition_climb_m: float = 0.0
    back_transition_climb_ramp_s: float = 10.0
    back_transition_speed_mps: float = 6.0
    min_fw_leg_time_s: float = 12.0
    min_fw_leg_progress_m: float = 250.0
    back_transition_rate_max_dps: float = 60.0
    mc_capture_hold_s: float = 3.0
    mc_capture_speed_mps: float = 6.0
    mc_capture_brake_enable: bool = True
    mc_capture_brake_decel_mps2: float = 0.5
    mc_capture_brake_speed_mps: float = 1.2
    mc_capture_brake_hold_s: float = 1.0
    mc_capture_brake_z_p: float = 0.5
    mc_capture_brake_z_vel_max_mps: float = 1.0
    mc_yaw_align_tolerance_deg: float = 8.0
    mc_yaw_align_timeout_s: float = 8.0
    mc_approach_lookahead_m: float = 35.0
    mc_approach_speed_max_mps: float = 2.5
    mc_approach_accel_mps2: float = 0.6
    mc_approach_z_p: float = 0.5
    mc_approach_z_vel_max_mps: float = 1.0
    mc_approach_acceptance_m: float = 4.0
    mc_land_settle_s: float = 2.0
    mc_land_settle_speed_mps: float = 1.0
    mc_land_settle_att_deg: float = 8.0
    mc_land_settle_rate_dps: float = 30.0
    mc_land_yaw_freeze_distance_m: float = 5.0
    mc_land_descent_rate_mps: float = 1.0


@dataclass(frozen=True)
class VTOLMissionCommand:
    """FlightController-facing VTOL mission command."""

    active_waypoint: int
    complete: bool
    phase: str
    setpoint: dict[str, Any]

    def as_fcs_setpoint(self) -> dict[str, Any]:
        """Return a setpoint dictionary compatible with ``FlightController``."""
        return dict(self.setpoint)


@dataclass(frozen=True)
class VTOLMissionWaypoint:
    """Parsed VTOL waypoint in local NED coordinates."""

    index: int
    waypoint_type: str
    ned: np.ndarray
    altitude_m: float
    speed_mps: float
    hold_s: float = 0.0


class VTOLMissionExecutor:
    """Sequence a full multi-mode VTOL mission."""

    def __init__(
        self,
        waypoints: list[VTOLMissionWaypoint],
        config: VTOLMissionConfig | None = None,
        name: str = "VTOLMission",
    ) -> None:
        if not waypoints:
            raise ValueError("VTOL mission requires at least one waypoint.")
        self.name = name
        self.waypoints = waypoints
        self.config = config or VTOLMissionConfig()
        self.index = 0
        self.complete = False
        self._entry_index = -1
        self._entry_time_s = 0.0
        self._entry_ned = np.zeros(3, dtype=float)
        self._live_direct_to_index: int | None = None
        self._live_direct_to_initial_distance_m: float | None = None
        self._back_transition_active_index = -1
        self._back_transition_start_time_s = 0.0
        self._land_stage_index = -1
        self._land_stage = "CAPTURE"
        self._land_stage_start_time_s = 0.0
        self._land_capture_ned = np.zeros(3, dtype=float)
        self._land_descend_start_ned = np.zeros(3, dtype=float)
        self._land_capture_entry_vel_xy = np.zeros(2, dtype=float)
        self._land_capture_entry_speed_mps = 0.0
        self._land_yaw_sp = 0.0

    @classmethod
    def from_json(
        cls,
        file_path: str | Path,
        config: VTOLMissionConfig | None = None,
    ) -> "VTOLMissionExecutor":
        """Create an executor from a VTOL mission JSON file."""
        with Path(file_path).open("r", encoding="utf-8") as handle:
            payload = json.load(handle)
        return cls.from_payload(payload, config=config)

    @classmethod
    def from_payload(
        cls,
        payload: dict[str, Any],
        config: VTOLMissionConfig | None = None,
    ) -> "VTOLMissionExecutor":
        """Create an executor from an in-memory mission payload."""
        mission_config = config or _config_from_payload(payload)
        waypoints = _parse_waypoints(payload, mission_config)
        return cls(
            waypoints=waypoints,
            config=mission_config,
            name=str(payload.get("mission_name", payload.get("name", "VTOLMission"))),
        )

    def start_live_direct_to(self, fdm_vars: dict[str, Any], index: int = 0) -> None:
        """Start a live mission replacement as a direct-to leg from current state."""
        target_index = int(index)
        if target_index < 0 or target_index >= len(self.waypoints):
            raise IndexError(f"Live direct-to index out of range: {target_index}")

        self.index = target_index
        self.complete = False
        self._entry_index = target_index
        self._entry_time_s = float(fdm_vars.get("time", 0.0))
        self._entry_ned = _state_ned(fdm_vars)
        self._live_direct_to_index = target_index
        self._live_direct_to_initial_distance_m = float(
            np.linalg.norm(self._entry_ned[:2] - self.waypoints[target_index].ned[:2])
        )
        self._back_transition_active_index = -1
        self._back_transition_start_time_s = 0.0
        self._land_stage_index = -1
        self._land_stage = "CAPTURE"
        self._land_stage_start_time_s = 0.0
        self._land_capture_ned = np.zeros(3, dtype=float)
        self._land_descend_start_ned = np.zeros(3, dtype=float)
        self._land_capture_entry_vel_xy = np.zeros(2, dtype=float)
        self._land_capture_entry_speed_mps = 0.0
        self._land_yaw_sp = 0.0

    def step(self, fdm_vars: dict[str, Any]) -> VTOLMissionCommand:
        """Advance the mission state machine and return the active command."""
        if self.complete:
            return self._complete_command(fdm_vars)

        waypoint = self.waypoints[self.index]
        waypoint_type = waypoint.waypoint_type
        control = fdm_vars.get("control", {}) or {}
        self._sync_entry_state(fdm_vars)

        if waypoint_type == "VTOL_TAKEOFF":
            command = self._takeoff_command(waypoint, fdm_vars)
            if self._altitude_reached(fdm_vars, waypoint.altitude_m):
                self._advance()
            return command

        if waypoint_type == "VTOL_HOLD":
            command = self._hold_command(waypoint, fdm_vars)
            if self._waypoint_elapsed_s(fdm_vars) >= waypoint.hold_s:
                self._advance()
            return command

        if waypoint_type == "VTOL_TRANSITION_FW":
            command = self._front_transition_command(waypoint)
            if str(control.get("vtol_mode", "")).upper() == VTOL_FW:
                self._advance()
            return command

        if waypoint_type == "FW_WAYPOINT":
            command = self._fw_waypoint_command(waypoint, fdm_vars)
            if self._fw_waypoint_ready(fdm_vars, waypoint.ned):
                self._advance()
            return command

        if waypoint_type == "VTOL_TRANSITION_MC":
            if (
                self._back_transition_active_index != self.index
                and not self._back_transition_should_start(fdm_vars, waypoint.ned)
            ):
                return self._fw_waypoint_command(waypoint, fdm_vars)
            if self._back_transition_active_index != self.index:
                self._back_transition_active_index = self.index
                self._back_transition_start_time_s = float(fdm_vars.get("time", 0.0))
            command = self._back_transition_command(waypoint, fdm_vars)
            airspeed = _extract_airspeed(fdm_vars)
            if (
                str(control.get("vtol_mode", "")).upper() == VTOL_MC
                and airspeed <= self.config.back_transition_speed_mps
                and self._body_rates_stable(fdm_vars)
            ):
                self._advance()
            return command

        if waypoint_type == "VTOL_LAND":
            command = self._land_command(waypoint, fdm_vars)
            if self._land_stage == "DESCEND" and self._landed(fdm_vars):
                self._advance()
            return command

        raise ValueError(f"Unsupported VTOL waypoint type: {waypoint_type}")

    def _takeoff_command(
        self,
        waypoint: VTOLMissionWaypoint,
        fdm_vars: dict[str, Any],
    ) -> VTOLMissionCommand:
        state = fdm_vars.get("state", {}) or {}
        pos_sp = np.array(
            [
                float(state.get("x", 0.0)),
                float(state.get("y", 0.0)),
                -waypoint.altitude_m,
            ],
            dtype=float,
        )
        return self._command(
            phase="VTOL_TAKEOFF",
            setpoint={
                "mode": "MC_POSITION",
                "vtol_mode": VTOL_MC,
                "armed": True,
                "pos_sp": pos_sp,
                "psi_sp": float(state.get("psi", 0.0)),
            },
        )

    def _hold_command(
        self,
        waypoint: VTOLMissionWaypoint,
        fdm_vars: dict[str, Any],
    ) -> VTOLMissionCommand:
        """Hold the vehicle at the initial ground point before arming takeoff."""
        state = fdm_vars.get("state", {}) or {}
        pos_sp = np.array(
            [
                float(state.get("x", 0.0)),
                float(state.get("y", 0.0)),
                -waypoint.altitude_m,
            ],
            dtype=float,
        )
        return self._command(
            phase="VTOL_HOLD",
            setpoint={
                "mode": "MC_POSITION",
                "vtol_mode": VTOL_MC,
                "armed": False,
                "pos_sp": pos_sp,
                "psi_sp": float(state.get("psi", 0.0)),
                "hold_s": waypoint.hold_s,
            },
        )

    def _front_transition_command(
        self,
        waypoint: VTOLMissionWaypoint,
    ) -> VTOLMissionCommand:
        return self._command(
            phase="VTOL_TRANSITION_FW",
            setpoint={
                "mode": "MC_ALTITUDE",
                "vtol_mode": VTOL_TRANS_FW,
                "altitude_sp_m": waypoint.altitude_m,
                "airspeed_sp_mps": waypoint.speed_mps,
                "min_transition_alt_m": self.config.min_transition_alt_m,
                "front_transition_timeout_s": self.config.front_transition_timeout_s,
            },
        )

    def _fw_waypoint_command(
        self,
        waypoint: VTOLMissionWaypoint,
        fdm_vars: dict[str, Any],
    ) -> VTOLMissionCommand:
        return self._command(
            phase="FW_WP_TRANSIT",
            setpoint={
                "mode": "FW_AUTO",
                "vtol_mode": VTOL_FW,
                "path_start_ned": self._segment_start(fdm_vars),
                "path_end_ned": waypoint.ned,
                "altitude_sp_m": waypoint.altitude_m,
                "airspeed_sp_mps": waypoint.speed_mps,
                "mission_phase": "FW_WP_TRANSIT",
            },
        )

    def _back_transition_command(
        self,
        waypoint: VTOLMissionWaypoint,
        fdm_vars: dict[str, Any],
    ) -> VTOLMissionCommand:
        altitude_sp_m = waypoint.altitude_m + self._back_transition_climb_offset(
            fdm_vars
        )
        return self._command(
            phase="VTOL_TRANSITION_MC",
            setpoint={
                "mode": "FW_CRUISE",
                "vtol_mode": VTOL_TRANS_MC,
                "altitude_sp_m": altitude_sp_m,
                "airspeed_sp_mps": waypoint.speed_mps,
                "back_transition_lead_m": self.config.back_transition_lead_m,
                "back_transition_climb_m": self.config.back_transition_climb_m,
                "back_transition_distance_to_wp_m": self._horizontal_distance_to(
                    fdm_vars,
                    waypoint.ned,
                ),
                "mission_phase": "VTOL_TRANSITION_MC",
            },
        )

    def _land_command(
        self,
        waypoint: VTOLMissionWaypoint,
        fdm_vars: dict[str, Any],
    ) -> VTOLMissionCommand:
        state = fdm_vars.get("state", {}) or {}
        self._sync_land_stage(fdm_vars)
        current_ned = _state_ned(fdm_vars)
        landing_above = np.array(
            [waypoint.ned[0], waypoint.ned[1], self._land_capture_ned[2]],
            dtype=float,
        )
        yaw_to_land = self._bearing_to(current_ned, waypoint.ned)
        distance_to_land_xy = float(np.linalg.norm(current_ned[:2] - waypoint.ned[:2]))

        if self._land_stage == "CAPTURE" and self._mc_capture_ready(fdm_vars):
            self._set_land_stage("YAW_ALIGN", fdm_vars)

        if self._land_stage == "CAPTURE_BRAKE" and self._mc_capture_brake_ready(
            fdm_vars
        ):
            self._set_land_stage("YAW_ALIGN", fdm_vars)

        if self._land_stage == "YAW_ALIGN":
            yaw_error = abs(_wrap_pi(yaw_to_land - float(state.get("psi", 0.0))))
            if (
                math.degrees(yaw_error) <= self.config.mc_yaw_align_tolerance_deg
                or self._land_stage_elapsed_s(fdm_vars)
                >= self.config.mc_yaw_align_timeout_s
            ):
                self._land_yaw_sp = yaw_to_land
                self._set_land_stage("APPROACH", fdm_vars)

        if (
            self._land_stage == "APPROACH"
            and distance_to_land_xy <= self.config.mc_approach_acceptance_m
        ):
            self._set_land_stage("SETTLE", fdm_vars)

        if self._land_stage == "SETTLE" and self._land_settle_ready(
            fdm_vars,
            waypoint.ned,
            self._land_yaw_sp,
        ):
            self._set_land_stage("DESCEND", fdm_vars)

        mode = "MC_POSITION"
        vel_sp: np.ndarray | None = None
        if self._land_stage == "CAPTURE":
            pos_sp = self._land_capture_ned.copy()
            psi_sp = self._land_yaw_sp
        elif self._land_stage == "CAPTURE_BRAKE":
            mode = "MC_VELOCITY"
            vel_sp = self._capture_brake_velocity_sp(fdm_vars)
            psi_sp = self._land_yaw_sp
            pos_sp = current_ned.copy()
        elif self._land_stage == "YAW_ALIGN":
            mode = "MC_VELOCITY"
            vel_sp = self._velocity_hold_sp(fdm_vars, self._land_capture_ned[2])
            psi_sp = yaw_to_land
            pos_sp = current_ned.copy()
        elif self._land_stage == "APPROACH":
            mode = "MC_VELOCITY"
            vel_sp = self._approach_velocity_sp(
                fdm_vars,
                current_ned,
                landing_above,
            )
            psi_sp = self._land_yaw_sp
            pos_sp = current_ned.copy()
        elif self._land_stage == "SETTLE":
            pos_sp = landing_above
            psi_sp = self._land_yaw_sp
        else:
            descent_z = self._land_descent_z_sp(fdm_vars, waypoint.ned[2])
            pos_sp = np.array([waypoint.ned[0], waypoint.ned[1], descent_z], dtype=float)
            psi_sp = self._land_yaw_sp

        setpoint = {
            "mode": mode,
            "vtol_mode": VTOL_MC,
            "armed": True,
            "pos_sp": pos_sp,
            "psi_sp": psi_sp,
            "mission_phase": f"VTOL_LAND_{self._land_stage}",
        }
        if vel_sp is not None:
            setpoint["vel_sp"] = vel_sp

        return self._command(
            phase=f"VTOL_LAND_{self._land_stage}",
            setpoint=setpoint,
        )

    def _complete_command(
        self,
        fdm_vars: dict[str, Any],
    ) -> VTOLMissionCommand:
        state = fdm_vars.get("state", {}) or {}
        pos_sp = np.array(
            [
                float(state.get("x", 0.0)),
                float(state.get("y", 0.0)),
                float(state.get("z", 0.0)),
            ],
            dtype=float,
        )
        return VTOLMissionCommand(
            active_waypoint=len(self.waypoints),
            complete=True,
            phase="VTOL_COMPLETE",
            setpoint={
                "mode": "MC_POSITION",
                "vtol_mode": VTOL_MC,
                "armed": True,
                "pos_sp": pos_sp,
                "mission_phase": "VTOL_COMPLETE",
                "active_waypoint": len(self.waypoints),
            },
        )

    def _command(self, phase: str, setpoint: dict[str, Any]) -> VTOLMissionCommand:
        setpoint = dict(setpoint)
        setpoint["mission_phase"] = phase
        setpoint["active_waypoint"] = self.index + 1
        return VTOLMissionCommand(
            active_waypoint=self.index + 1,
            complete=False,
            phase=phase,
            setpoint=setpoint,
        )

    def _advance(self) -> None:
        if self._live_direct_to_index == self.index:
            self._live_direct_to_index = None
            self._live_direct_to_initial_distance_m = None
        self.index += 1
        self._entry_index = -1
        self._back_transition_active_index = -1
        self._back_transition_start_time_s = 0.0
        self._land_stage_index = -1
        if self.index >= len(self.waypoints):
            self.complete = True

    def _sync_entry_state(self, fdm_vars: dict[str, Any]) -> None:
        """Capture time/position when entering a mission waypoint."""
        if self._entry_index == self.index:
            return
        state = fdm_vars.get("state", {}) or {}
        self._entry_index = self.index
        self._entry_time_s = float(fdm_vars.get("time", 0.0))
        self._entry_ned = np.array(
            [
                float(state.get("x", 0.0)),
                float(state.get("y", 0.0)),
                float(state.get("z", 0.0)),
            ],
            dtype=float,
        )

    def _segment_start(self, fdm_vars: dict[str, Any]) -> np.ndarray:
        if self.index <= 0:
            if self._entry_index == self.index:
                return self._entry_ned.copy()
            state = fdm_vars.get("state", {}) or {}
            return np.array(
                [
                    float(state.get("x", 0.0)),
                    float(state.get("y", 0.0)),
                    float(state.get("z", 0.0)),
                ],
                dtype=float,
            )
        return self.waypoints[self.index - 1].ned

    def _altitude_reached(
        self,
        fdm_vars: dict[str, Any],
        altitude_sp_m: float,
    ) -> bool:
        return _extract_altitude(fdm_vars) >= altitude_sp_m - self.config.hover_acceptance_m

    def _horizontal_reached(
        self,
        fdm_vars: dict[str, Any],
        target_ned: np.ndarray,
    ) -> bool:
        return bool(
            self._horizontal_distance_to(fdm_vars, target_ned)
            <= self.config.acceptance_radius_m
        )

    def _horizontal_distance_to(
        self,
        fdm_vars: dict[str, Any],
        target_ned: np.ndarray,
    ) -> float:
        state = fdm_vars.get("state", {}) or {}
        pos_xy = np.array(
            [float(state.get("x", 0.0)), float(state.get("y", 0.0))],
            dtype=float,
        )
        return float(np.linalg.norm(pos_xy - target_ned[:2]))

    def _back_transition_should_start(
        self,
        fdm_vars: dict[str, Any],
        target_ned: np.ndarray,
    ) -> bool:
        """Return whether the terminal back-transition may begin."""
        distance_m = self._horizontal_distance_to(fdm_vars, target_ned)
        if distance_m <= self.config.acceptance_radius_m:
            return True
        lead_m = max(0.0, float(self.config.back_transition_lead_m))
        if lead_m <= 0.0:
            return False
        return bool(distance_m <= lead_m)

    def _back_transition_climb_offset(self, fdm_vars: dict[str, Any]) -> float:
        """Return the smoothly-ramped conservative climb offset."""
        climb_m = max(0.0, float(self.config.back_transition_climb_m))
        if climb_m <= 0.0:
            return 0.0
        elapsed_s = max(
            0.0,
            float(fdm_vars.get("time", 0.0)) - self._back_transition_start_time_s,
        )
        ramp_s = max(float(self.config.back_transition_climb_ramp_s), 1e-6)
        lam = min(1.0, elapsed_s / ramp_s)
        smooth = lam * lam * (3.0 - 2.0 * lam)
        return climb_m * smooth

    def _fw_waypoint_ready(
        self,
        fdm_vars: dict[str, Any],
        target_ned: np.ndarray,
    ) -> bool:
        """Return whether a FW waypoint has real cruise progress and acceptance."""
        if not self._horizontal_reached(fdm_vars, target_ned):
            return False
        elapsed_s = self._waypoint_elapsed_s(fdm_vars)
        if elapsed_s < self.config.min_fw_leg_time_s:
            return False
        state = fdm_vars.get("state", {}) or {}
        pos_xy = np.array(
            [float(state.get("x", 0.0)), float(state.get("y", 0.0))],
            dtype=float,
        )
        progress_m = float(np.linalg.norm(pos_xy - self._entry_ned[:2]))
        if self._live_direct_to_index == self.index:
            initial_distance_m = self._live_direct_to_initial_distance_m
            if initial_distance_m is None:
                initial_distance_m = float(np.linalg.norm(target_ned[:2] - self._entry_ned[:2]))
            required_progress_m = min(
                self.config.min_fw_leg_progress_m,
                max(0.0, initial_distance_m - self.config.acceptance_radius_m),
            )
            return bool(progress_m >= required_progress_m)
        return bool(progress_m >= self.config.min_fw_leg_progress_m)

    def _body_rates_stable(self, fdm_vars: dict[str, Any]) -> bool:
        """Return whether p/q/r are small enough for MC mission handoff."""
        return self._body_rates_stable_for(
            fdm_vars,
            self.config.back_transition_rate_max_dps,
        )

    @staticmethod
    def _body_rates_deg_s(fdm_vars: dict[str, Any]) -> np.ndarray:
        """Return body rates in degrees per second."""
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

    def _sync_land_stage(self, fdm_vars: dict[str, Any]) -> None:
        """Initialize landing capture state when entering a land waypoint."""
        if self._land_stage_index == self.index:
            return
        current_ned = _state_ned(fdm_vars)
        self._land_stage_index = self.index
        self._land_stage = (
            "CAPTURE_BRAKE" if self.config.mc_capture_brake_enable else "CAPTURE"
        )
        self._land_stage_start_time_s = float(fdm_vars.get("time", 0.0))
        self._land_capture_ned = current_ned.copy()
        self._land_descend_start_ned = current_ned.copy()
        self._land_capture_entry_vel_xy = _horizontal_velocity_ned(fdm_vars)
        self._land_capture_entry_speed_mps = float(
            np.linalg.norm(self._land_capture_entry_vel_xy)
        )
        state = fdm_vars.get("state", {}) or {}
        self._land_yaw_sp = float(state.get("psi", 0.0))

    def _set_land_stage(self, stage: str, fdm_vars: dict[str, Any]) -> None:
        """Switch the landing substage and timestamp the transition."""
        self._land_stage = str(stage).upper()
        self._land_stage_start_time_s = float(fdm_vars.get("time", 0.0))
        if self._land_stage == "DESCEND":
            self._land_descend_start_ned = _state_ned(fdm_vars)

    def _mc_capture_ready(self, fdm_vars: dict[str, Any]) -> bool:
        """Return whether MC handoff is calm enough to start yaw alignment."""
        if self._land_stage_elapsed_s(fdm_vars) < self.config.mc_capture_hold_s:
            return False
        if _extract_airspeed(fdm_vars) > self.config.mc_capture_speed_mps:
            return False
        return self._body_rates_stable(fdm_vars)

    def _mc_capture_brake_ready(self, fdm_vars: dict[str, Any]) -> bool:
        """Return whether residual post-transition speed has been bled off."""
        if self._land_stage_elapsed_s(fdm_vars) < self.config.mc_capture_brake_hold_s:
            return False
        if _horizontal_speed_mps(fdm_vars) > self.config.mc_capture_brake_speed_mps:
            return False
        if _extract_airspeed(fdm_vars) > max(self.config.mc_capture_speed_mps, 3.0):
            return False
        if not self._attitude_stable(fdm_vars, self.config.mc_land_settle_att_deg):
            return False
        return self._body_rates_stable_for(
            fdm_vars,
            self.config.mc_land_settle_rate_dps,
        )

    def _land_settle_ready(
        self,
        fdm_vars: dict[str, Any],
        target_ned: np.ndarray,
        yaw_sp: float,
    ) -> bool:
        """Return whether the aircraft has slowed enough to start descent."""
        if self._land_stage_elapsed_s(fdm_vars) < self.config.mc_land_settle_s:
            return False
        if self._horizontal_distance_to(fdm_vars, target_ned) > self.config.mc_approach_acceptance_m:
            return False
        if _horizontal_speed_mps(fdm_vars) > self.config.mc_land_settle_speed_mps:
            return False
        if not self._attitude_stable(fdm_vars, self.config.mc_land_settle_att_deg):
            return False
        if not self._body_rates_stable_for(
            fdm_vars,
            self.config.mc_land_settle_rate_dps,
        ):
            return False
        state = fdm_vars.get("state", {}) or {}
        yaw_error_deg = abs(math.degrees(_wrap_pi(yaw_sp - float(state.get("psi", 0.0)))))
        return bool(yaw_error_deg <= self.config.mc_yaw_align_tolerance_deg)

    def _land_stage_elapsed_s(self, fdm_vars: dict[str, Any]) -> float:
        """Return elapsed simulation time in the current landing substage."""
        return float(fdm_vars.get("time", 0.0)) - self._land_stage_start_time_s

    @staticmethod
    def _bearing_to(current_ned: np.ndarray, target_ned: np.ndarray) -> float:
        """Return yaw angle from current position toward a target N/E point."""
        delta = np.asarray(target_ned[:2], dtype=float) - current_ned[:2]
        return float(math.atan2(delta[1], delta[0]))

    def _capture_brake_velocity_sp(self, fdm_vars: dict[str, Any]) -> np.ndarray:
        """Return a smooth velocity target that bleeds residual MC handoff speed."""
        current_vel_xy = _horizontal_velocity_ned(fdm_vars)
        current_speed = float(np.linalg.norm(current_vel_xy))
        elapsed_s = max(0.0, self._land_stage_elapsed_s(fdm_vars))
        decel = max(0.0, float(self.config.mc_capture_brake_decel_mps2))
        planned_speed = max(
            0.0,
            self._land_capture_entry_speed_mps - decel * elapsed_s,
        )
        target_speed = min(current_speed, planned_speed)
        if current_speed > 1e-6:
            direction_xy = current_vel_xy / current_speed
        elif self._land_capture_entry_speed_mps > 1e-6:
            direction_xy = (
                self._land_capture_entry_vel_xy / self._land_capture_entry_speed_mps
            )
        else:
            direction_xy = np.zeros(2, dtype=float)
        vel_z = self._altitude_hold_vel_z_sp(
            fdm_vars,
            self._land_capture_ned[2],
            self.config.mc_capture_brake_z_p,
            self.config.mc_capture_brake_z_vel_max_mps,
        )
        return np.array(
            [
                direction_xy[0] * target_speed,
                direction_xy[1] * target_speed,
                vel_z,
            ],
            dtype=float,
        )

    def _velocity_hold_sp(
        self,
        fdm_vars: dict[str, Any],
        target_z: float,
    ) -> np.ndarray:
        """Return a gentle zero-horizontal-velocity hold at target altitude."""
        return np.array(
            [
                0.0,
                0.0,
                self._altitude_hold_vel_z_sp(
                    fdm_vars,
                    target_z,
                    self.config.mc_capture_brake_z_p,
                    self.config.mc_capture_brake_z_vel_max_mps,
                ),
            ],
            dtype=float,
        )

    def _approach_velocity_sp(
        self,
        fdm_vars: dict[str, Any],
        current_ned: np.ndarray,
        target_ned: np.ndarray,
    ) -> np.ndarray:
        """Return a braking-aware velocity setpoint toward landing."""
        delta_xy = np.asarray(target_ned[:2], dtype=float) - current_ned[:2]
        distance = float(np.linalg.norm(delta_xy))
        speed_limit = max(0.0, float(self.config.mc_approach_speed_max_mps))
        accel = max(1e-6, float(self.config.mc_approach_accel_mps2))
        if distance <= 1e-6 or speed_limit <= 0.0:
            vel_xy = np.zeros(2, dtype=float)
        else:
            brake_speed = math.sqrt(max(0.0, 2.0 * accel * distance))
            target_speed = min(speed_limit, brake_speed)
            vel_xy = delta_xy / distance * target_speed
        vel_z = self._altitude_hold_vel_z_sp(
            fdm_vars,
            target_ned[2],
            self.config.mc_approach_z_p,
            self.config.mc_approach_z_vel_max_mps,
        )
        return np.array(
            [
                vel_xy[0],
                vel_xy[1],
                vel_z,
            ],
            dtype=float,
        )

    def _altitude_hold_vel_z_sp(
        self,
        fdm_vars: dict[str, Any],
        target_z: float,
        z_p: float,
        z_vel_max: float,
    ) -> float:
        """Return NED Z velocity needed to hold or recover a target altitude."""
        current_z = float((_state_ned(fdm_vars))[2])
        vel_z = max(0.0, float(z_p)) * (float(target_z) - current_z)
        limit = max(0.0, float(z_vel_max))
        if limit <= 0.0:
            return 0.0
        return float(np.clip(vel_z, -limit, limit))

    def _attitude_stable(self, fdm_vars: dict[str, Any], limit_deg: float) -> bool:
        """Return whether roll/pitch are inside a terminal stability bound."""
        state = fdm_vars.get("state", {}) or {}
        limit_rad = math.radians(abs(float(limit_deg)))
        return bool(
            abs(float(state.get("phi", 0.0))) <= limit_rad
            and abs(float(state.get("theta", 0.0))) <= limit_rad
        )

    def _body_rates_stable_for(
        self,
        fdm_vars: dict[str, Any],
        max_rate_dps: float,
    ) -> bool:
        """Return whether p/q/r are inside a supplied rate bound."""
        return bool(np.max(np.abs(self._body_rates_deg_s(fdm_vars))) <= max_rate_dps)

    def _land_descent_z_sp(self, fdm_vars: dict[str, Any], landing_z: float) -> float:
        """Return a ramped NED-Z setpoint for vertical landing descent."""
        elapsed_s = max(0.0, self._land_stage_elapsed_s(fdm_vars))
        step = max(0.0, self.config.mc_land_descent_rate_mps) * elapsed_s
        start_z = float(self._land_descend_start_ned[2])
        landing_z = float(landing_z)
        if landing_z >= start_z:
            return min(landing_z, start_z + step)
        return max(landing_z, start_z - step)

    def _waypoint_elapsed_s(self, fdm_vars: dict[str, Any]) -> float:
        """Return elapsed simulation time since the active waypoint began."""
        return float(fdm_vars.get("time", 0.0)) - self._entry_time_s

    @staticmethod
    def _landed(fdm_vars: dict[str, Any]) -> bool:
        gear = fdm_vars.get("gear", {}) or {}
        env = fdm_vars.get("env", {}) or {}
        terrain_alt_m = float(env.get("terrain_alt_m", 0.0))
        agl_m = _extract_altitude(fdm_vars) - terrain_alt_m
        return bool(gear.get("wow", False)) and agl_m <= 0.75


def _config_from_payload(payload: dict[str, Any]) -> VTOLMissionConfig:
    raw = payload.get("vtol_config", {}) or {}
    return VTOLMissionConfig(
        acceptance_radius_m=float(raw.get("acceptance_radius_m", 80.0)),
        hover_acceptance_m=float(raw.get("hover_acceptance_m", 3.0)),
        default_speed_mps=float(raw.get("default_speed_mps", 25.0)),
        default_hover_speed_mps=float(raw.get("default_hover_speed_mps", 3.0)),
        default_altitude_m=float(raw.get("default_altitude_m", 35.0)),
        min_transition_alt_m=float(raw.get("min_trans_alt_m", 25.0)),
        front_transition_timeout_s=float(raw.get("front_trans_timeout_s", 70.0)),
        back_transition_lead_m=float(raw.get("back_transition_lead_m", 0.0)),
        back_transition_climb_m=float(raw.get("back_transition_climb_m", 0.0)),
        back_transition_climb_ramp_s=float(
            raw.get("back_transition_climb_ramp_s", 10.0)
        ),
        back_transition_speed_mps=float(raw.get("back_transition_speed_mps", 6.0)),
        min_fw_leg_time_s=float(raw.get("min_fw_leg_time_s", 12.0)),
        min_fw_leg_progress_m=float(raw.get("min_fw_leg_progress_m", 250.0)),
        back_transition_rate_max_dps=float(
            raw.get("back_transition_rate_max_dps", 60.0)
        ),
        mc_capture_hold_s=float(raw.get("mc_capture_hold_s", 3.0)),
        mc_capture_speed_mps=float(raw.get("mc_capture_speed_mps", 6.0)),
        mc_capture_brake_enable=_raw_bool(
            raw.get("mc_capture_brake_enable", True)
        ),
        mc_capture_brake_decel_mps2=float(
            raw.get("mc_capture_brake_decel_mps2", 0.5)
        ),
        mc_capture_brake_speed_mps=float(
            raw.get("mc_capture_brake_speed_mps", 1.2)
        ),
        mc_capture_brake_hold_s=float(raw.get("mc_capture_brake_hold_s", 1.0)),
        mc_capture_brake_z_p=float(raw.get("mc_capture_brake_z_p", 0.5)),
        mc_capture_brake_z_vel_max_mps=float(
            raw.get("mc_capture_brake_z_vel_max_mps", 1.0)
        ),
        mc_yaw_align_tolerance_deg=float(
            raw.get("mc_yaw_align_tolerance_deg", 8.0)
        ),
        mc_yaw_align_timeout_s=float(raw.get("mc_yaw_align_timeout_s", 8.0)),
        mc_approach_lookahead_m=float(raw.get("mc_approach_lookahead_m", 35.0)),
        mc_approach_speed_max_mps=float(raw.get("mc_approach_speed_max_mps", 2.5)),
        mc_approach_accel_mps2=float(raw.get("mc_approach_accel_mps2", 0.6)),
        mc_approach_z_p=float(raw.get("mc_approach_z_p", 0.5)),
        mc_approach_z_vel_max_mps=float(raw.get("mc_approach_z_vel_max_mps", 1.0)),
        mc_approach_acceptance_m=float(raw.get("mc_approach_acceptance_m", 4.0)),
        mc_land_settle_s=float(raw.get("mc_land_settle_s", 2.0)),
        mc_land_settle_speed_mps=float(raw.get("mc_land_settle_speed_mps", 1.0)),
        mc_land_settle_att_deg=float(raw.get("mc_land_settle_att_deg", 8.0)),
        mc_land_settle_rate_dps=float(raw.get("mc_land_settle_rate_dps", 30.0)),
        mc_land_yaw_freeze_distance_m=float(
            raw.get("mc_land_yaw_freeze_distance_m", 5.0)
        ),
        mc_land_descent_rate_mps=float(raw.get("mc_land_descent_rate_mps", 1.0)),
    )


def _parse_waypoints(
    payload: dict[str, Any],
    config: VTOLMissionConfig,
) -> list[VTOLMissionWaypoint]:
    raw_waypoints = payload.get("waypoints", [])
    if not raw_waypoints:
        raise ValueError("VTOL mission payload contains no waypoints.")

    reference_origin = payload.get("reference_origin") or payload.get("mission_origin")
    origin = reference_origin or raw_waypoints[0]
    ref_lat_rad = math.radians(float(origin["lat"]))
    ref_lon_rad = math.radians(float(origin["lon"]))
    ref_alt_m = float(origin.get("groundElevation", origin.get("alt_m", origin.get("alt", 0.0))))
    ref_ecef = geodetic_to_ecef(ref_lat_rad, ref_lon_rad, ref_alt_m)
    r_ne = rotation_ecef_to_ned(ref_lat_rad, ref_lon_rad)

    waypoints: list[VTOLMissionWaypoint] = []
    for idx, raw in enumerate(raw_waypoints):
        altitude_m = _raw_altitude(raw, config)
        lat_rad = math.radians(float(raw["lat"]))
        lon_rad = math.radians(float(raw["lon"]))
        ecef = geodetic_to_ecef(lat_rad, lon_rad, altitude_m)
        ned = r_ne @ (ecef - ref_ecef)
        ned[2] = -altitude_m
        waypoints.append(
            VTOLMissionWaypoint(
                index=int(raw.get("id", idx)),
                waypoint_type=str(raw.get("type", "FW_WAYPOINT")).upper(),
                ned=ned,
                altitude_m=altitude_m,
                speed_mps=_raw_speed(raw, config),
                hold_s=float(raw.get("hold_s", raw.get("duration_s", 0.0))),
            )
        )
    return waypoints


def _raw_altitude(raw: dict[str, Any], config: VTOLMissionConfig) -> float:
    if "alt_m" in raw:
        return float(raw["alt_m"])
    if "alt" in raw:
        return float(raw["alt"])
    return config.default_altitude_m


def _raw_speed(raw: dict[str, Any], config: VTOLMissionConfig) -> float:
    if "speed_mps" in raw:
        return float(raw["speed_mps"])
    if "flightSpeed" in raw:
        return float(raw["flightSpeed"])
    if str(raw.get("type", "")).upper().startswith("VTOL"):
        return config.default_hover_speed_mps
    return config.default_speed_mps


def _raw_bool(value: Any) -> bool:
    """Parse booleans from JSON-like mission configuration values."""
    if isinstance(value, bool):
        return value
    if isinstance(value, (int, float)):
        return bool(value)
    return str(value).strip().lower() in {"1", "true", "yes", "on"}


def _extract_altitude(fdm_vars: dict[str, Any]) -> float:
    env = fdm_vars.get("env", {}) or {}
    if "altitude" in env:
        return float(env["altitude"])
    state = fdm_vars.get("state", {}) or {}
    return -float(state.get("z", 0.0))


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


def _state_ned(fdm_vars: dict[str, Any]) -> np.ndarray:
    """Extract current local NED position from FDM variables."""
    state = fdm_vars.get("state", {}) or {}
    return np.array(
        [
            float(state.get("x", 0.0)),
            float(state.get("y", 0.0)),
            float(state.get("z", 0.0)),
        ],
        dtype=float,
    )


def _horizontal_speed_mps(fdm_vars: dict[str, Any]) -> float:
    """Extract local horizontal ground speed for MC landing settle gates."""
    return float(np.linalg.norm(_horizontal_velocity_ned(fdm_vars)))


def _horizontal_velocity_ned(fdm_vars: dict[str, Any]) -> np.ndarray:
    """Extract local N/E velocity for terminal mission shaping."""
    kine = fdm_vars.get("kine", {}) or {}
    if "vn" in kine and "ve" in kine:
        return np.array([float(kine["vn"]), float(kine["ve"])], dtype=float)
    aero = fdm_vars.get("aero", {}) or {}
    if "Vg" in aero and "course_rad" in aero:
        vg = float(aero["Vg"])
        course = float(aero["course_rad"])
        return np.array([vg * math.cos(course), vg * math.sin(course)], dtype=float)
    state = fdm_vars.get("state", {}) or {}
    return np.array(
        [float(state.get("u", 0.0)), float(state.get("v", 0.0))],
        dtype=float,
    )


def _wrap_pi(angle_rad: float) -> float:
    """Wrap an angle to [-pi, pi]."""
    return (float(angle_rad) + math.pi) % (2.0 * math.pi) - math.pi
