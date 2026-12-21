"""Store simulation-clock flight records independently of UI telemetry.

Human author: LGM (project owner)
Implementation assistance: Codex
Date: 2026-11-13
"""

from __future__ import annotations

import csv
from datetime import datetime, timezone
import json
import math
from pathlib import Path
from typing import Any
from uuid import uuid4

from dynamic.sitl.websocket_bridge import build_flight_packet


def _number(value: Any) -> float | str:
    if isinstance(value, (int, float)) and math.isfinite(value):
        return float(value)
    return ""


def telemetry_row(packet: dict[str, Any]) -> dict[str, Any]:
    """Select unit-labelled physical signals and mission state from telemetry."""
    state, env = packet.get("state", {}), packet.get("env", {})
    velocity, aero = packet.get("velocity_ned_mps", {}), packet.get("aero", {})
    act, fcs = packet.get("act", {}), packet.get("fcs", {})
    row: dict[str, Any] = {
        "time_s": _number(packet.get("time")),
        "altitude_m": _number(env.get("alt_m", -state.get("z", 0))),
        "airspeed_mps": _number(aero.get("Va", aero.get("va"))),
        "groundspeed_mps": _number(aero.get("Vg", math.hypot(
            velocity.get("north", 0), velocity.get("east", 0)))),
        "north_m": _number(state.get("x")), "east_m": _number(state.get("y")),
        "down_m": _number(state.get("z")),
        "alpha_deg": _number(aero.get("alpha_deg")),
        "beta_deg": _number(aero.get("beta_deg")),
        "flight_mode": fcs.get("flight_mode", ""),
        "vtol_mode": fcs.get("vtol_mode", ""),
        "mission_phase": fcs.get("mission_phase", ""),
        "active_waypoint": fcs.get("active_waypoint", 0),
        "armed": bool(fcs.get("armed")),
    }
    for key, name in (("phi", "roll_deg"), ("theta", "pitch_deg"), ("psi", "yaw_deg"),
                      ("p", "p_deg_s"), ("q", "q_deg_s"), ("r", "r_deg_s")):
        value = _number(state.get(key))
        row[name] = math.degrees(value) if isinstance(value, float) else ""
    for key in ("u", "v", "w"):
        row[f"{key}_mps"] = _number(state.get(key))
    for key, axis in (("vn", "north"), ("ve", "east"), ("vd", "down")):
        row[f"{key}_mps"] = _number(velocity.get(axis))
    for key in ("throttle1", "throttle2", "throttle3", "throttle4"):
        row[key] = _number(act.get(key))
    for key in ("tilt_L", "tilt_R", "ail", "lrv", "rrv"):
        row[f"{key}_deg"] = _number(act.get(key))
    return row


class FlightLog:
    """Write simulation samples to CSV without UI or plotting dependencies."""

    def __init__(self, root: Path, aircraft: str, overrides: list[str],
                 packet: dict[str, Any], telemetry_hz: float) -> None:
        now = datetime.now(timezone.utc)
        self.id = now.strftime("%Y%m%dT%H%M%SZ_") + uuid4().hex[:8]
        self.directory = root / "logs" / "sitl" / self.id
        self.directory.mkdir(parents=True)
        self.metadata = {
            "id": self.id, "started_utc": now.isoformat(), "aircraft": aircraft,
            "overrides": overrides, "mission": packet.get("mission", {}).get("name", ""),
            "status": "recording", "samples": 0, "duration_s": 0.0,
            "telemetry_hz": telemetry_hz,
        }
        self.file = (self.directory / "flight.csv").open("w", encoding="utf-8-sig", newline="")
        self.writer = csv.DictWriter(self.file, fieldnames=list(telemetry_row(packet)))
        self.writer.writeheader()
        self.last_time = -math.inf
        self.first_time: float | None = None
        self.closed = False
        self._save_metadata()
        self.append(packet)

    def _save_metadata(self) -> None:
        temporary = self.directory / "metadata.tmp"
        temporary.write_text(json.dumps(self.metadata, ensure_ascii=False), encoding="utf-8")
        temporary.replace(self.directory / "metadata.json")

    def append(self, packet: dict[str, Any]) -> None:
        if self.closed:
            return
        row = telemetry_row(packet)
        stamp = float(row["time_s"])
        if stamp <= self.last_time:
            return  # Paused simulation: keep only one row for each simulated time.
        if self.first_time is None:
            self.first_time = stamp
        self.last_time = stamp
        self.writer.writerow(row)
        self.file.flush()
        self.metadata["samples"] += 1
        self.metadata["duration_s"] = round(stamp - self.first_time, 6)

    def finish(self, status: str) -> None:
        if self.closed:
            return
        self.closed = True
        self.file.close()
        self.metadata["status"] = status
        self.metadata["finished_utc"] = datetime.now(timezone.utc).isoformat()
        self._save_metadata()


class SimulationRecorder:
    """Sample at fixed simulated times, regardless of UI/network/wall speed."""

    def __init__(self, root: Path, aircraft: str, overrides: list[str],
                 info_path: Path, dt: float, telemetry_hz: float = 20.0,
                 log_hz: float = 20.0, simulation_speed: float = 1.0) -> None:
        if not math.isfinite(dt) or dt <= 0 or not math.isfinite(log_hz) or log_hz <= 0:
            raise ValueError("dt and log_hz must be finite and greater than zero")
        self.root = root
        self.aircraft = aircraft
        self.overrides = overrides
        self.info_path = info_path
        self.dt = dt
        self.telemetry_hz = telemetry_hz
        self.interval = max(dt, 1.0 / log_hz)
        self.log: FlightLog | None = None
        self.last_result: str | None = None
        self.error = ""
        self.speed = simulation_speed
        self._was_armed = self._was_running = False
        self._last_sim_time = 0.0
        self._origin_time = 0.0
        self._sample_index = 1
        self._publish()

    def _publish(self) -> None:
        value = {"last_result": self.last_result,
                 "recording": self.log is not None, "record_error": self.error,
                 "speed": self.speed}
        temporary = self.info_path.with_suffix(".tmp")
        temporary.write_text(json.dumps(value), encoding="utf-8")
        temporary.replace(self.info_path)

    def observe(self, runtime: Any) -> None:
        """Call after each command/physics step, never from a telemetry thread."""
        status = runtime.status()
        stamp = float(runtime.fdm.time)
        if self.speed != runtime.simulation_speed:
            self.speed = runtime.simulation_speed
            self._publish()
        running, armed = bool(status["running"]), bool(status["armed"])
        if self.log and stamp < self._last_sim_time - 1e-9:
            self.close("reset")
        triggered = ((running and not self._was_running)
                     or (armed and not self._was_armed))
        try:
            if self.log is None and triggered and not status["complete"]:
                packet = build_flight_packet(runtime.fdm, status)
                self.log = FlightLog(self.root, self.aircraft, self.overrides,
                                     packet, self.telemetry_hz)
                self.log.metadata.update({
                    "sampling_clock": "simulation", "log_hz": 1.0 / self.interval,
                    "dt_s": self.dt, "simulation_speed": runtime.simulation_speed,
                    "speed_changes": [{"time_s": stamp,
                                       "speed": runtime.simulation_speed}],
                })
                self.log._save_metadata()
                self.last_result = self.log.id
                self._origin_time, self._sample_index = stamp, 1
                self._publish()
            if self.log:
                changes = self.log.metadata["speed_changes"]
                if changes[-1]["speed"] != runtime.simulation_speed:
                    changes.append({"time_s": stamp, "speed": runtime.simulation_speed})
                due = self._origin_time + self._sample_index * self.interval
                if stamp >= due - 1e-9 or status["complete"]:
                    self.log.append(build_flight_packet(runtime.fdm, status))
                    self._sample_index = max(
                        self._sample_index + 1,
                        math.floor((stamp - self._origin_time + 1e-9) / self.interval) + 1,
                    )
                if status["complete"]:
                    self.close("complete")
                elif not armed and self._was_armed:
                    self.close("disarmed", runtime)
        except (OSError, ValueError, TypeError) as exc:
            self.error = f"Flight recording failed: {exc}"
            if self.log:
                self.log.file.close()
                self.log = None
            self._publish()
        self._was_running, self._was_armed = running, armed
        self._last_sim_time = stamp

    def command(self, name: str, runtime: Any) -> None:
        if name in ("upload_mission", "restart", "restart_simulation"):
            self.close("reset")
            self._was_running = self._was_armed = False
        self.observe(runtime)

    def close(self, status: str, runtime: Any | None = None) -> None:
        if self.log:
            if runtime is not None and runtime.fdm.time >= self.log.last_time:
                self.log.append(build_flight_packet(runtime.fdm, runtime.status()))
            self.log.finish(status)
            self.log = None
            self._publish()
