"""
Minimal KAFC/Dynamic SITL Runner
=============================
Connects the KAFC controller to the Dynamic 6-DOF plant in a headless loop.

Author: LV Thang Nguyen
Date: 2026-09-30
"""

from __future__ import annotations

import argparse
import json
import logging
import math
from pathlib import Path
import sys
import time
from typing import Any


REPO_ROOT = Path(__file__).resolve().parent
KAFC_SOURCE = REPO_ROOT / "kafc"
if str(KAFC_SOURCE) not in sys.path:
    sys.path.insert(0, str(KAFC_SOURCE))

from kafc.vtol import FlightController
from dynamic.physic.fdm_6dof import FDM6DOF
from dynamic.sitl import MissionRuntime
from dynamic.sitl import MissionWebSocketBridge
from dynamic.sitl.flight_log import SimulationRecorder
from dynamic.sitl.pacing import SimulationPacer
from dynamic.sitl.pacing import validate_simulation_speed
from dynamic.sitl.websocket_bridge import build_flight_packet


LOGGER = logging.getLogger("dynamic.sitl")


def build_sitl(
    aircraft_name: str,
    dt: float,
    altitude_m: float,
    database_path: str | Path | None = None,
) -> tuple[FDM6DOF, FlightController]:
    """Build and initialize the plant and controller.

    Args:
        aircraft_name: Directory name below ``db``.
        dt: Simulation integration time step in seconds.
        altitude_m: Initial hover altitude above the local NED origin.
        database_path: Optional complete database snapshot for this run.

    Returns:
        Initialized flight-dynamics model and KAFC controller.

    Raises:
        FileNotFoundError: If the aircraft database is incomplete.
        ValueError: If a numeric argument is invalid.
    """
    if dt <= 0.0:
        raise ValueError("dt must be greater than zero")
    if altitude_m < 0.0:
        raise ValueError("altitude_m must be zero or greater")

    aircraft_db = (
        Path(database_path).expanduser().resolve()
        if database_path is not None
        else REPO_ROOT / "db" / aircraft_name
    )
    parameter_path = aircraft_db / "control" / "control_param.csv"
    allocator_path = aircraft_db / "control" / "allocation_matrix.csv"
    initial_path = aircraft_db / "0_initial.csv"
    required_paths = (
        aircraft_db,
        parameter_path,
        allocator_path,
        initial_path,
    )
    missing_paths = [path for path in required_paths if not path.exists()]
    if missing_paths:
        missing = ", ".join(str(path) for path in missing_paths)
        raise FileNotFoundError(f"Incomplete SITL database: {missing}")

    fdm = FDM6DOF(dt=dt)
    controller = FlightController(dt=dt)

    fdm.aircraft.load_database(str(aircraft_db), aircraft_id=aircraft_name)
    controller.load_param(str(parameter_path))
    controller.set_rotors_config(fdm.aircraft.rotors)
    controller.load_allocator(str(allocator_path))
    fdm.load_ic_from_file(str(initial_path))
    fdm.aircraft.adjust_cg_to_ideal()
    fdm.initialize({"z": -altitude_m})
    fdm.vars["control"] = controller.vars

    return fdm, controller


def run_closed_loop(
    fdm: FDM6DOF,
    controller: FlightController,
    duration_s: float,
    altitude_m: float,
    realtime: bool = False,
) -> dict[str, Any]:
    """Run a finite multicopter position-hold SITL scenario.

    Args:
        fdm: Initialized 6-DOF plant.
        controller: Initialized KAFC controller.
        duration_s: Simulated duration in seconds.
        altitude_m: Position-hold altitude above the local NED origin.
        realtime: Pace the loop against wall-clock time when true.

    Returns:
        JSON-serializable final-state summary.

    Raises:
        RuntimeError: If the simulated state becomes non-finite.
        ValueError: If the requested duration is invalid.
    """
    if duration_s <= 0.0:
        raise ValueError("duration_s must be greater than zero")

    steps = max(1, math.ceil(duration_s / fdm.dt))
    wall_start = time.monotonic()
    setpoint = {
        "mode": "MC_POSITION",
        "vtol_mode": "VTOL_MC",
        "armed": True,
        "pos_sp": [0.0, 0.0, -altitude_m],
        "psi_sp": 0.0,
        "mission_phase": "SITL_HOVER",
    }

    for step_index in range(steps):
        controls = controller.step(fdm.vars, setpoint, fdm.time)
        fdm.vars["control"] = controller.vars
        fdm.set_controls(controls)
        fdm.run()

        if not all(math.isfinite(value) for value in fdm.states.values()):
            raise RuntimeError(
                f"Non-finite FDM state at t={fdm.time:.3f} s"
            )

        if realtime:
            deadline = wall_start + ((step_index + 1) * fdm.dt)
            time.sleep(max(0.0, deadline - time.monotonic()))

    final_altitude = -float(fdm.states["z"])
    return {
        "aircraft": fdm.vars["aircraft"]["id"],
        "sim_time_s": round(float(fdm.time), 6),
        "mode": str(controller.manager.vtol_mode),
        "target_altitude_m": float(altitude_m),
        "final_altitude_m": round(final_altitude, 6),
        "altitude_error_m": round(final_altitude - altitude_m, 6),
        "position_ned_m": [
            round(float(fdm.states[axis]), 6)
            for axis in ("x", "y", "z")
        ],
        "velocity_body_mps": [
            round(float(fdm.states[axis]), 6)
            for axis in ("u", "v", "w")
        ],
        "finite": True,
    }


def run_mission_server(
    fdm: FDM6DOF,
    controller: FlightController,
    host: str = "127.0.0.1",
    port: int = 8765,
    telemetry_hz: float = 20.0,
    simulation_speed: float = 1.0,
    recorder: SimulationRecorder | None = None,
) -> None:
    """Run fixed-step Mission SITL with independent wall speed and CSV sampling."""
    runtime = MissionRuntime(fdm, controller, simulation_speed)
    bridge = MissionWebSocketBridge(
        host=host,
        port=port,
        telemetry_hz=0,  # The loop below gates UI packets by wall-clock time.
    )
    bridge.start()
    LOGGER.info(
        "Mission SITL ready at ws://%s:%d (Ctrl+C to stop)",
        host,
        bridge.port,
    )

    pacer = SimulationPacer(fdm.dt, runtime.simulation_speed)
    stopping = False
    has_started = False
    failed = False
    next_telemetry = 0.0
    try:
        while not stopping:
            command = bridge.get_command()
            while command is not None:
                if command.get("command") == "shutdown":
                    stopping = True
                    break
                result = runtime.handle_command(command)
                if result["ok"]:
                    if result["command"] in ("upload_mission", "restart", "restart_simulation"):
                        has_started = False
                    if runtime.simulation_speed != pacer.speed:
                        pacer.set_speed(runtime.simulation_speed, fdm.time)
                    elif result["command"] in (
                        "upload_mission", "restart", "restart_simulation", "pause",
                        "pause_simulation", "stop_simulation", "resume", "resume_simulation",
                    ):
                        pacer.reset(fdm.time)
                    if recorder:
                        recorder.command(result["command"], runtime)
                LOGGER.info(
                    "Mission command %s: %s",
                    result["command"] or "<empty>",
                    result["message"],
                )
                command = bridge.get_command()

            if stopping:
                break
            now = time.monotonic()
            if runtime.armed and not has_started:
                has_started = True
                pacer.reset(fdm.time, now)
            if runtime.paused or not has_started:
                pacer.reset(fdm.time, now)
            else:
                for _ in range(pacer.steps_due(now)):
                    runtime.step()
                    if not all(
                        math.isfinite(value)
                        for value in fdm.states.values()
                    ):
                        raise RuntimeError(
                            f"Non-finite FDM state at t={fdm.time:.3f} s"
                        )
                    if recorder:
                        recorder.observe(runtime)
                    pacer.advance()

            now = time.monotonic()
            effective = pacer.measure(fdm.time, now)
            if now >= next_telemetry:
                packet = build_flight_packet(fdm, runtime.status())
                packet["simulation"].update({
                    "speed": runtime.simulation_speed, "effective_speed": effective,
                })
                bridge.send_packet(packet)
                next_telemetry = now + (1.0 / telemetry_hz if telemetry_hz > 0 else 0)
            delay = (0.01 if runtime.paused or not has_started
                     else min(0.01, pacer.next_step - now))
            if delay > 0:
                time.sleep(delay)
    except KeyboardInterrupt:
        LOGGER.info("Mission SITL stopped.")
    except Exception:
        failed = True
        raise
    finally:
        if recorder:
            recorder.close("error" if failed else "stopped", runtime)
        bridge.close()


def parse_args() -> argparse.Namespace:
    """Parse command-line arguments."""
    parser = argparse.ArgumentParser(
        description="Run the minimal KAFC/Dynamic closed-loop SITL.",
    )
    parser.add_argument("--aircraft", default="kp2b_v23")
    parser.add_argument(
        "--database", type=Path,
        help="Load a complete aircraft database from this directory.",
    )
    parser.add_argument("--duration", type=float, default=5.0)
    parser.add_argument("--dt", type=float, default=0.01)
    parser.add_argument("--altitude", type=float, default=10.0)
    parser.add_argument(
        "--ui",
        action="store_true",
        help="Run the UMAP-controlled Mission WebSocket server.",
    )
    parser.add_argument(
        "--ws-host",
        "--host",
        dest="ws_host",
        default="127.0.0.1",
    )
    parser.add_argument(
        "--ws-port",
        "--port",
        dest="ws_port",
        type=int,
        default=8765,
    )
    parser.add_argument("--telemetry-hz", type=float, default=20.0)
    parser.add_argument("--speed", type=float, choices=(1, 2, 4), default=1,
                        help="Mission simulation wall-clock speed (dt is unchanged).")
    parser.add_argument("--record-root", type=Path,
                        help="Optional root for simulation-clock CSV records.")
    parser.add_argument("--record-info", type=Path,
                        help="Session recording status file used by the local launcher.")
    parser.add_argument("--record-overrides", default="[]", help=argparse.SUPPRESS)
    parser.add_argument(
        "--realtime",
        action="store_true",
        help="Pace the simulation against wall-clock time.",
    )
    return parser.parse_args()


def main() -> int:
    """Run the command-line SITL scenario."""
    logging.basicConfig(level=logging.INFO, format="%(message)s")
    args = parse_args()
    initial_altitude_m = 0.0 if args.ui else args.altitude
    fdm, controller = build_sitl(
        aircraft_name=args.aircraft,
        dt=args.dt,
        altitude_m=initial_altitude_m,
        database_path=args.database,
    )
    if args.ui:
        recorder = None
        if args.record_root:
            if args.record_info is None:
                raise ValueError("--record-info is required with --record-root")
            recorder = SimulationRecorder(
                args.record_root, args.aircraft, json.loads(args.record_overrides),
                args.record_info, fdm.dt, args.telemetry_hz,
                simulation_speed=args.speed,
            )
        run_mission_server(
            fdm=fdm,
            controller=controller,
            host=args.ws_host,
            port=args.ws_port,
            telemetry_hz=args.telemetry_hz,
            simulation_speed=validate_simulation_speed(args.speed),
            recorder=recorder,
        )
        return 0
    summary = run_closed_loop(
        fdm=fdm,
        controller=controller,
        duration_s=args.duration,
        altitude_m=args.altitude,
        realtime=args.realtime,
    )
    LOGGER.info(json.dumps(summary, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
