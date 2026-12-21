"""
Mission WebSocket Bridge
========================
Provides the bidirectional UMAP command and Dynamic telemetry channel.

Author: LV Thang Nguyen
Date: 2026-09-30
"""

from __future__ import annotations

import asyncio
import json
import logging
import math
import numbers
import queue
import threading
import time
from typing import Any

from websockets.asyncio.server import ServerConnection
from websockets.asyncio.server import serve


LOGGER = logging.getLogger(__name__)


def euler_to_quaternion_xyzw(
    roll_rad: float,
    pitch_rad: float,
    yaw_rad: float,
) -> tuple[float, float, float, float]:
    """Convert aerospace ZYX Euler angles to an XYZW quaternion."""
    half_roll = 0.5 * float(roll_rad)
    half_pitch = 0.5 * float(pitch_rad)
    half_yaw = 0.5 * float(yaw_rad)
    cr = math.cos(half_roll)
    sr = math.sin(half_roll)
    cp = math.cos(half_pitch)
    sp = math.sin(half_pitch)
    cy = math.cos(half_yaw)
    sy = math.sin(half_yaw)
    return (
        sr * cp * cy - cr * sp * sy,
        cr * sp * cy + sr * cp * sy,
        cr * cp * sy - sr * sp * cy,
        cr * cp * cy + sr * sp * sy,
    )


def build_flight_packet(
    fdm: Any,
    mission_status: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Build the UMAP-compatible Dynamic telemetry packet."""
    vars_dict = getattr(fdm, "vars", {})
    states = getattr(fdm, "states", {})
    kine = vars_dict.get("kine", {}) or {}
    control = vars_dict.get("control", {}) or {}

    roll = float(states.get("phi", 0.0))
    pitch = float(states.get("theta", 0.0))
    yaw = float(states.get("psi", 0.0))
    vn = float(kine.get("vn", 0.0))
    ve = float(kine.get("ve", 0.0))
    vd = float(kine.get("vd", 0.0))
    aircraft = vars_dict.get("aircraft", {}) or {}

    state_keys = (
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
    packet = {
        "schema_version": "1.0",
        "time": float(getattr(fdm, "time", 0.0)),
        "aircraft": dict(aircraft),
        "state": {key: states.get(key, 0.0) for key in state_keys},
        "attitude_euler_rad": {
            "roll": roll,
            "pitch": pitch,
            "yaw": yaw,
        },
        "attitude_quat_xyzw": list(
            euler_to_quaternion_xyzw(roll, pitch, yaw)
        ),
        "position_ned_m": {
            "north": states.get("x", 0.0),
            "east": states.get("y", 0.0),
            "down": states.get("z", 0.0),
        },
        "velocity_ned_mps": {
            "north": vn,
            "east": ve,
            "down": vd,
            "true": math.sqrt(vn**2 + ve**2 + vd**2),
        },
        "aero": dict(vars_dict.get("aero", {})),
        "prop": dict(vars_dict.get("prop", {})),
        "act": dict(vars_dict.get("act", {})),
        "env": dict(vars_dict.get("env", {})),
        "geodetic_origin": _resolve_geodetic_origin(fdm),
        "simulation": {
            "paused": bool(control.get("simulation_paused", False)),
            "pre_pause_mode": control.get("simulation_pre_pause_mode"),
        },
        "fcs": {
            "active_waypoint": control.get("active_waypoint", 0),
            "flight_mode": str(control.get("flight_mode", "HOLD")),
            "vtol_mode": str(control.get("vtol_mode", "VTOL_MC")),
            "mission_phase": str(control.get("mission_phase", "STANDBY")),
            "authority_mode": "GCS_MISSION",
            "manual_enabled": False,
            "joystick_connected": False,
            "armed": bool(vars_dict.get("armed", False)),
        },
        "mission": dict(mission_status or {}),
    }
    return _sanitize_for_json(packet)


class MissionWebSocketBridge:
    """Receive UMAP commands and broadcast Dynamic telemetry."""

    def __init__(
        self,
        host: str = "127.0.0.1",
        port: int = 8765,
        telemetry_hz: float = 20.0,
    ) -> None:
        self.host = host
        self.port = int(port)
        self.telemetry_hz = float(telemetry_hz)
        self.command_queue: queue.Queue[dict[str, Any]] = queue.Queue()
        self._loop: asyncio.AbstractEventLoop | None = None
        self._server: Any | None = None
        self._thread: threading.Thread | None = None
        self._clients: set[ServerConnection] = set()
        self._ready = threading.Event()
        self._start_error: BaseException | None = None
        self._last_send = 0.0

    @property
    def client_count(self) -> int:
        """Return the current number of connected UMAP clients."""
        return len(self._clients)

    def start(self) -> None:
        """Start the WebSocket server on a background event loop."""
        if self._thread is not None:
            return
        self._start_error = None
        self._thread = threading.Thread(
            target=self._run_loop,
            name="dynamic-mission-websocket",
            daemon=True,
        )
        self._thread.start()
        self._ready.wait(timeout=3.0)
        if self._start_error is not None:
            raise RuntimeError("Failed to start Mission WebSocket") from (
                self._start_error
            )
        if not self._ready.is_set():
            raise TimeoutError("Timed out starting Mission WebSocket")

    def close(self) -> None:
        """Close clients and stop the background event loop."""
        if self._loop is None:
            return
        future = asyncio.run_coroutine_threadsafe(
            self._shutdown(),
            self._loop,
        )
        try:
            future.result(timeout=3.0)
        except Exception as exc:
            LOGGER.warning("WebSocket shutdown warning: %s", exc)
        if self._loop.is_running():
            self._loop.call_soon_threadsafe(self._loop.stop)
        if self._thread is not None:
            self._thread.join(timeout=3.0)
        self._loop = None
        self._thread = None
        self._server = None
        self._clients.clear()
        self._ready.clear()

    def get_command(self) -> dict[str, Any] | None:
        """Return the next received command without blocking."""
        try:
            return self.command_queue.get_nowait()
        except queue.Empty:
            return None

    def send_flight_data(
        self,
        fdm: Any,
        mission_status: dict[str, Any] | None = None,
    ) -> bool:
        """Broadcast one rate-limited telemetry frame."""
        return self.send_packet(build_flight_packet(fdm, mission_status))

    def send_packet(self, packet: dict[str, Any]) -> bool:
        """Broadcast a JSON-serializable packet to all clients."""
        if self._loop is None or not self._ready.is_set():
            return False
        now = time.monotonic()
        if self.telemetry_hz > 0.0:
            min_period = 1.0 / self.telemetry_hz
            if now - self._last_send < min_period:
                return False
        self._last_send = now
        message = json.dumps(
            _sanitize_for_json(packet),
            separators=(",", ":"),
            ensure_ascii=True,
        )
        asyncio.run_coroutine_threadsafe(
            self._broadcast(message),
            self._loop,
        )
        return True

    def _run_loop(self) -> None:
        self._loop = asyncio.new_event_loop()
        asyncio.set_event_loop(self._loop)
        try:
            self._loop.run_until_complete(self._start_async())
            self._ready.set()
            self._loop.run_forever()
        except BaseException as exc:
            self._start_error = exc
            self._ready.set()
        finally:
            self._loop.run_until_complete(self._shutdown())
            self._loop.close()

    async def _start_async(self) -> None:
        self._server = await serve(self._handle_client, self.host, self.port)
        sockets = getattr(self._server, "sockets", None)
        if sockets:
            self.port = int(sockets[0].getsockname()[1])
        LOGGER.info(
            "Mission WebSocket listening on ws://%s:%s",
            self.host,
            self.port,
        )

    async def _handle_client(self, websocket: ServerConnection) -> None:
        self._clients.add(websocket)
        try:
            async for raw_message in websocket:
                try:
                    command = json.loads(raw_message)
                except (json.JSONDecodeError, TypeError):
                    await websocket.send(
                        json.dumps(
                            {
                                "message_type": "command_error",
                                "error": "Command must be a JSON object.",
                            }
                        )
                    )
                    continue
                if not isinstance(command, dict):
                    continue
                self.command_queue.put(command)
        except Exception as exc:
            LOGGER.debug("WebSocket client closed: %s", exc)
        finally:
            self._clients.discard(websocket)

    async def _broadcast(self, message: str) -> None:
        clients = list(self._clients)
        if not clients:
            return
        results = await asyncio.gather(
            *(client.send(message) for client in clients),
            return_exceptions=True,
        )
        for client, result in zip(clients, results):
            if isinstance(result, Exception):
                self._clients.discard(client)

    async def _shutdown(self) -> None:
        clients = list(self._clients)
        self._clients.clear()
        for client in clients:
            try:
                await client.close()
            except Exception as exc:
                LOGGER.debug("WebSocket client close failed: %s", exc)
        if self._server is not None:
            self._server.close()
            await self._server.wait_closed()
            self._server = None


def _resolve_geodetic_origin(fdm: Any) -> dict[str, float] | None:
    origin = getattr(fdm, "_earth_origin", None)
    if not isinstance(origin, dict):
        return None
    lat = origin.get("lat_deg")
    lon = origin.get("lon_deg")
    alt = origin.get("alt_m", 0.0)
    if not isinstance(lat, numbers.Real):
        return None
    if not isinstance(lon, numbers.Real):
        return None
    if not math.isfinite(float(lat)) or not math.isfinite(float(lon)):
        return None
    return {
        "lat_deg": float(lat),
        "lon_deg": float(lon),
        "alt_m": float(alt) if isinstance(alt, numbers.Real) else 0.0,
    }


def _sanitize_for_json(value: Any) -> Any:
    if isinstance(value, bool) or value is None:
        return value
    if isinstance(value, numbers.Integral):
        return int(value)
    if isinstance(value, numbers.Real):
        value_float = float(value)
        return value_float if math.isfinite(value_float) else None
    if isinstance(value, dict):
        return {
            str(key): _sanitize_for_json(item)
            for key, item in value.items()
        }
    if isinstance(value, (list, tuple)):
        return [_sanitize_for_json(item) for item in value]
    if hasattr(value, "tolist"):
        return _sanitize_for_json(value.tolist())
    return str(value)
