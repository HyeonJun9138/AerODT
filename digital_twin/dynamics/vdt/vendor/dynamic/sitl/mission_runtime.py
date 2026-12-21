"""
Headless Mission Runtime
========================
Executes UMAP missions through KAFC while keeping the Dynamic plant UI-free.

Author: LV Thang Nguyen
Date: 2026-09-30
"""

from __future__ import annotations

import copy
import logging
import math
from typing import Any

import numpy as np

from kafc.vtol.mission_vtol import VTOLMissionExecutor
from kafc.vtol.vtol_manager import VTOL_FW
from kafc.vtol.vtol_manager import VTOL_MC
from dynamic.sitl.pacing import validate_simulation_speed


LOGGER = logging.getLogger(__name__)


class MissionRuntime:
    """Own Mission/C2 state between UMAP, KAFC, and the Dynamic plant."""

    def __init__(self, fdm: Any, controller: Any,
                 simulation_speed: float = 1.0) -> None:
        self.fdm = fdm
        self.controller = controller
        self.simulation_speed = validate_simulation_speed(simulation_speed)
        self.armed = False
        self.paused = False
        self.pre_pause_mode: str | None = None
        self.current_mode = "HOLD"
        self.mission_executor: VTOLMissionExecutor | None = None
        self.mission_name = ""
        self.mission_origin_alt_m = 0.0
        self.last_mission_payload: dict[str, Any] | None = None
        self.last_mission_context: dict[str, Any] | None = None
        self.hold_pos: np.ndarray | None = None
        self.hold_psi = float(self.fdm.states.get("psi", 0.0))
        self.last_command_result: dict[str, Any] = {
            "ok": True,
            "command": "startup",
            "message": "Mission runtime ready.",
        }
        self._publish_control_state("STANDBY")

    def handle_command(self, command: dict[str, Any]) -> dict[str, Any]:
        """Apply one UMAP command and return a status object."""
        command_name = str(command.get("command", "")).strip().lower()
        payload = command.get("payload", {})
        if not isinstance(payload, dict):
            return self._result(False, command_name, "payload must be an object")

        try:
            if command_name == "set_simulation_speed":
                self.simulation_speed = validate_simulation_speed(payload.get("speed"))
            elif command_name == "upload_mission":
                mission_payload = self._unwrap_mission(payload)
                self._replace_mission(mission_payload, live_update=False)
            elif command_name == "update_mission":
                mission_payload = self._unwrap_mission(payload)
                self._replace_mission(mission_payload, live_update=True)
            elif command_name == "arm":
                self.armed = True
            elif command_name == "disarm":
                self.armed = False
            elif command_name == "start_mission":
                self._start_mission()
            elif command_name == "hold":
                self._enter_hold()
            elif command_name == "rtl":
                self._enter_rtl()
            elif command_name == "land":
                self._enter_land()
            elif command_name in ("pause", "pause_simulation", "stop_simulation"):
                self._pause()
            elif command_name in ("resume", "resume_simulation"):
                self._resume()
            elif command_name in ("restart", "restart_simulation"):
                self._restart()
            elif command_name == "set_mode":
                self._set_mode(str(payload.get("mode", "HOLD")))
            else:
                return self._result(
                    False,
                    command_name,
                    f"unsupported command: {command_name or '<empty>'}",
                )
        except (KeyError, TypeError, ValueError, RuntimeError) as exc:
            LOGGER.warning("Mission command rejected: %s", exc)
            return self._result(False, command_name, str(exc))

        self._publish_control_state()
        return self._result(True, command_name, "accepted")

    def step(self) -> None:
        """Advance KAFC and Dynamic by one integration step."""
        if self.paused:
            self._publish_control_state("PAUSED")
            return

        setpoint = self._active_setpoint()
        controls = self.controller.step(
            self.fdm.vars,
            setpoint,
            self.fdm.time,
        )
        self.fdm.vars["control"] = self.controller.vars
        self._publish_control_state(
            str(setpoint.get("mission_phase", self.current_mode))
        )
        self.fdm.set_controls(controls)
        self.fdm.run()

        if self.mission_executor and self.mission_executor.complete:
            self._enter_hold()

    def status(self) -> dict[str, Any]:
        """Return a JSON-safe Mission status summary."""
        executor = self.mission_executor
        waypoint_count = len(executor.waypoints) if executor else 0
        active_waypoint = int(executor.index + 1) if executor else 0
        return {
            "name": self.mission_name,
            "loaded": executor is not None,
            "running": bool(
                executor is not None
                and not executor.complete
                and not self.paused
                and self.current_mode in ("AUTO", "AUTO.MISSION")
            ),
            "complete": bool(executor.complete) if executor else False,
            "armed": self.armed,
            "paused": self.paused,
            "simulation_speed": self.simulation_speed,
            "mode": self.current_mode,
            "active_waypoint": active_waypoint,
            "waypoint_count": waypoint_count,
            "last_command": dict(self.last_command_result),
        }

    def _active_setpoint(self) -> dict[str, Any]:
        if (
            self.current_mode in ("AUTO", "AUTO.MISSION")
            and self.mission_executor is not None
        ):
            mission_command = self.mission_executor.step(self.fdm.vars)
            setpoint = mission_command.as_fcs_setpoint()
            setpoint["armed"] = self.armed
            setpoint["mission_phase"] = mission_command.phase
            setpoint["active_waypoint"] = mission_command.active_waypoint
            return setpoint

        if self.hold_pos is None:
            self._capture_hold_position()
        if self.current_mode == "LAND":
            self._update_land_target()
        return {
            "mode": "MC_POSITION",
            "vtol_mode": VTOL_MC,
            "armed": self.armed,
            "pos_sp": self.hold_pos.copy(),
            "psi_sp": self.hold_psi,
            "mission_phase": self.current_mode,
            "active_waypoint": 0,
        }

    def _replace_mission(
        self,
        payload: dict[str, Any],
        live_update: bool,
    ) -> None:
        waypoints = payload.get("waypoints")
        if not isinstance(waypoints, list) or not waypoints:
            raise ValueError("Mission payload contains no waypoints")

        executor_payload = copy.deepcopy(payload)
        if live_update:
            self._validate_live_update(executor_payload)
            executor = VTOLMissionExecutor.from_payload(executor_payload)
            executor.start_live_direct_to(self.fdm.vars, index=0)
        else:
            context = self._mission_start_context(executor_payload)
            self._apply_mission_start_context(context)
            executor = VTOLMissionExecutor.from_payload(executor_payload)
            self.last_mission_context = context
            self.current_mode = "HOLD"
            self.armed = False

        self.mission_executor = executor
        self.mission_name = str(
            payload.get("mission_name", payload.get("name", executor.name))
        )
        self.last_mission_payload = executor_payload
        self.hold_pos = None
        LOGGER.info(
            "%s Mission '%s' with %d waypoints.",
            "Updated" if live_update else "Loaded",
            self.mission_name,
            len(executor.waypoints),
        )

    def _validate_live_update(self, payload: dict[str, Any]) -> None:
        if self.paused:
            raise RuntimeError("Live update requires a running simulation")
        if not self.armed:
            raise RuntimeError("Live update requires an armed vehicle")
        if self.current_mode not in ("AUTO", "AUTO.MISSION"):
            raise RuntimeError("Live update requires AUTO mission mode")
        if str(self.controller.manager.vtol_mode).upper() != VTOL_FW:
            raise RuntimeError("Live update requires VTOL_FW mode")
        if self.last_mission_context is None:
            raise RuntimeError("No original Mission reference is available")

        waypoints = payload.get("waypoints", [])
        if len(waypoints) < 2:
            raise ValueError("Live route-to-land update needs 2+ waypoints")
        payload["reference_origin"] = {
            "lat": float(self.last_mission_context["lat"]),
            "lon": float(self.last_mission_context["lon"]),
            "alt": float(self.last_mission_context["alt"]),
            "groundElevation": float(self.last_mission_context["alt"]),
        }
        for index, waypoint in enumerate(waypoints):
            if index == len(waypoints) - 1:
                waypoint["type"] = "VTOL_LAND"
            elif index == len(waypoints) - 2:
                waypoint["type"] = "VTOL_TRANSITION_MC"
            else:
                waypoint["type"] = "FW_WAYPOINT"
            waypoint["hold_s"] = 0.0

    def _mission_start_context(
        self,
        payload: dict[str, Any],
    ) -> dict[str, float]:
        waypoints = payload["waypoints"]
        first = waypoints[0]
        lat = float(first["lat"])
        lon = float(first["lon"])
        altitude = float(
            first.get("groundElevation", first.get("alt_m", 0.0))
        )
        yaw_rad = 0.0
        if len(waypoints) >= 3:
            yaw_rad = math.radians(
                _bearing_deg(
                    float(waypoints[1]["lat"]),
                    float(waypoints[1]["lon"]),
                    float(waypoints[2]["lat"]),
                    float(waypoints[2]["lon"]),
                )
            )
        return {
            "lat": lat,
            "lon": lon,
            "alt": altitude,
            "yaw_rad": yaw_rad,
        }

    def _apply_mission_start_context(
        self,
        context: dict[str, float],
    ) -> None:
        self.fdm.reset()
        self.controller.reset()
        altitude = float(context["alt"])
        self.mission_origin_alt_m = altitude
        self.fdm.states["z"] = -altitude
        self.fdm.states["psi"] = float(context["yaw_rad"])
        self.fdm._z_terrain = -altitude
        self.fdm.set_earth_model(
            mode="wgs84_kinematics",
            lat_deg=float(context["lat"]),
            lon_deg=float(context["lon"]),
            alt_m=0.0,
        )
        self.fdm.vars["state"].update(self.fdm.states)
        self.fdm.vars.setdefault("env", {})[
            "mission_origin_alt_m"
        ] = altitude
        self.fdm.vars.setdefault("env", {})["terrain_alt_m"] = altitude
        self.fdm._publish_derived_telemetry()
        self.fdm.vars["control"] = self.controller.vars
        self.hold_pos = None
        self.hold_psi = float(context["yaw_rad"])

    def _start_mission(self) -> None:
        if self.mission_executor is None:
            raise RuntimeError("No Mission is loaded")
        if self.mission_executor.complete:
            self.mission_executor.index = 0
            self.mission_executor.complete = False
        self.armed = True
        self.current_mode = "AUTO"

    def _enter_hold(self) -> None:
        self.current_mode = "HOLD"
        self._capture_hold_position()

    def _enter_rtl(self) -> None:
        self.current_mode = "RTL"
        target_altitude = max(
            60.0,
            -float(self.fdm.states.get("z", 0.0)),
        )
        self.hold_pos = np.array(
            [0.0, 0.0, -target_altitude],
            dtype=float,
        )

    def _enter_land(self) -> None:
        self.current_mode = "LAND"
        self._capture_hold_position()

    def _pause(self) -> None:
        if not self.paused:
            self.pre_pause_mode = self.current_mode
            self.paused = True

    def _resume(self) -> None:
        if self.paused:
            self.current_mode = self.pre_pause_mode or "HOLD"
            self.pre_pause_mode = None
            self.paused = False

    def _restart(self) -> None:
        self.armed = False
        self.paused = False
        self.pre_pause_mode = None
        self.current_mode = "HOLD"
        self.hold_pos = None
        if self.last_mission_payload is not None:
            context = self.last_mission_context or self._mission_start_context(
                self.last_mission_payload
            )
            self._apply_mission_start_context(context)
            self.mission_executor = VTOLMissionExecutor.from_payload(
                self.last_mission_payload
            )
            self.last_mission_context = context
        else:
            self.fdm.reset()
            self.controller.reset()
        self.fdm.vars["control"] = self.controller.vars

    def _set_mode(self, mode: str) -> None:
        normalized = mode.strip().upper()
        if normalized in ("AUTO", "AUTO.MISSION"):
            self._start_mission()
        elif normalized == "RTL":
            self._enter_rtl()
        elif normalized == "LAND":
            self._enter_land()
        elif normalized == "HOLD":
            self._enter_hold()
        else:
            raise ValueError(f"Unsupported flight mode: {normalized}")

    def _capture_hold_position(self) -> None:
        self.hold_pos = np.array(
            [
                float(self.fdm.states.get("x", 0.0)),
                float(self.fdm.states.get("y", 0.0)),
                float(self.fdm.states.get("z", 0.0)),
            ],
            dtype=float,
        )
        self.hold_psi = float(self.fdm.states.get("psi", 0.0))

    def _update_land_target(self) -> None:
        if self.hold_pos is None:
            self._capture_hold_position()
        terrain_z = float(getattr(self.fdm, "_z_terrain", 0.0))
        self.hold_pos[2] = min(
            terrain_z,
            float(self.hold_pos[2]) + self.fdm.dt,
        )
        gear = self.fdm.vars.get("gear", {}) or {}
        if bool(gear.get("wow", False)):
            if abs(float(self.fdm.states["z"]) - terrain_z) <= 0.75:
                self.armed = False
                self.current_mode = "HOLD"

    def _publish_control_state(self, phase: str | None = None) -> None:
        control = self.controller.vars
        control["flight_mode"] = "PAUSED" if self.paused else self.current_mode
        control["mission_phase"] = phase or control.get(
            "mission_phase",
            self.current_mode,
        )
        control["active_waypoint"] = (
            self.mission_executor.index + 1
            if self.mission_executor is not None
            else 0
        )
        control["simulation_paused"] = self.paused
        control["simulation_pre_pause_mode"] = self.pre_pause_mode
        control["authority_mode"] = "GCS_MISSION"
        control["manual_enabled"] = False
        control["joystick_connected"] = False
        control["armed"] = self.armed
        self.fdm.vars["control"] = control
        self.fdm.vars["armed"] = self.armed

    def _result(
        self,
        ok: bool,
        command: str,
        message: str,
    ) -> dict[str, Any]:
        result = {
            "ok": bool(ok),
            "command": command,
            "message": message,
        }
        self.last_command_result = result
        return result

    @staticmethod
    def _unwrap_mission(payload: dict[str, Any]) -> dict[str, Any]:
        mission = payload.get("mission")
        if isinstance(mission, dict):
            return mission
        return payload


def _bearing_deg(
    lat1_deg: float,
    lon1_deg: float,
    lat2_deg: float,
    lon2_deg: float,
) -> float:
    lat1 = math.radians(lat1_deg)
    lat2 = math.radians(lat2_deg)
    delta_lon = math.radians(lon2_deg - lon1_deg)
    x_value = math.sin(delta_lon) * math.cos(lat2)
    y_value = (
        math.cos(lat1) * math.sin(lat2)
        - math.sin(lat1) * math.cos(lat2) * math.cos(delta_lon)
    )
    return math.degrees(math.atan2(x_value, y_value)) % 360.0
