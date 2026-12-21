"""Bounded, offline native-pilot and 115-aircraft operational speed benchmark.

Never contacts a dashboard or running scenario. One command measures one case.
The parent process enforces the total timeout and writes a JSON result.
"""
from __future__ import annotations

import argparse
import csv
import hashlib
import json
import os
import subprocess
import sys
import tempfile
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from data.simulation.storage_layout import operator_workspace

SPEEDS = (1, 2, 4, 6, 8, 10)
SIZES = (100, 200, 400)
WORKERS = (1, 4, 8, 12, 16, 20, 24, 28, 32)
DEFAULT_SCHEDULE = ROOT / "data/workspace/analysis/x4_tick_costs_20260926/day_restore_20260926.csv"
DEFAULT_OUTPUT_DIR = ROOT / "data/workspace/performance/speed_improvement_20260928"


def snapshot_digest(states):
    """Stable content hash independent of dict insertion and aircraft enumeration."""
    ordered = sorted(states, key=lambda state: state["aircraft_id"])
    payload = json.dumps(ordered, sort_keys=True, ensure_ascii=False, separators=(",", ":"), allow_nan=False)
    return hashlib.sha256(payload.encode("utf-8")).hexdigest()


def source_manifest(path):
    raw = Path(path).read_bytes()
    with Path(path).open(encoding="utf-8-sig", newline="") as stream:
        rows = list(csv.DictReader(stream))
    return {"path": str(Path(path).resolve()), "sha256": hashlib.sha256(raw).hexdigest(),
            "flights": len(rows), "aircraft": len({row["aircraft_id"] for row in rows})}


def require_fleet(manifest, count):
    if manifest["aircraft"] != count:
        raise ValueError(f"기체 수 불일치: 예상 {count}, 입력 {manifest['aircraft']}")


def run_window(advance, *, requested_speed, warmup_sim_s, measure_sim_s, max_wall_s,
               monotonic=time.perf_counter, sleep=time.sleep, paced=False,
               on_phase_end=None, sim_time=None):
    """Run fixed-bounded logical slices; `advance` retains its own 0.2 s steps."""
    if requested_speed not in SPEEDS or warmup_sim_s < 0 or measure_sim_s <= 0 or max_wall_s <= 0:
        raise ValueError("배속, 시간 범위가 올바르지 않습니다")
    started = monotonic()
    result = {}
    for label, goal in (("warmup", warmup_sim_s), ("measured", measure_sim_s)):
        phase_start = monotonic()
        start_s = sim_time() if sim_time is not None else None
        advanced = 0.0
        count = 0
        while advanced + 1e-9 < goal:
            if monotonic() - started >= max_wall_s:
                break
            amount = min(goal - advanced, max(.25, requested_speed * .12))
            if paced:
                intended_start = phase_start + advanced / requested_speed
                delay = intended_start - monotonic()
                if delay > 0:
                    sleep(delay)
            advance(amount)
            advanced += amount
            count += 1
            if paced:
                delay = phase_start + advanced / requested_speed - monotonic()
                if delay > 0:
                    sleep(delay)
        wall = monotonic() - phase_start
        # Playback can defer the last fraction of a decision tick. Charge
        # throughput only for simulated time that the engine actually flew.
        flown = round(sim_time() - start_s if sim_time is not None else advanced, 9)
        effective = flown / wall if wall > 0 else None
        result[label] = {"sim_s": flown, "target_sim_s": goal,
                         "wall_s": wall, "calls": count,
                         "capacity_x": effective if not paced else None,
                         "effective_x": effective,
                         "target_attainment": effective / requested_speed if effective is not None else None,
                         "complete": advanced + 1e-9 >= goal}
        if on_phase_end is not None:
            on_phase_end(label)
        if not result[label]["complete"]:
            break
    result.setdefault("measured", {"sim_s": 0.0, "target_sim_s": measure_sim_s,
                                   "wall_s": 0.0, "calls": 0, "capacity_x": None,
                                   "effective_x": None, "target_attainment": None, "complete": False})
    return result


def run_bounded(command, *, timeout_s):
    started = time.perf_counter()
    try:
        process = subprocess.run(command, capture_output=True, text=True, timeout=timeout_s, check=False)
    except subprocess.TimeoutExpired:
        return {"status": "timeout", "elapsed_wall_s": time.perf_counter() - started}
    return {"status": "ok" if process.returncode == 0 else "error",
            "elapsed_wall_s": time.perf_counter() - started,
            "exit_code": process.returncode, "stdout": process.stdout, "stderr": process.stderr}


def load_operating_context(schedule_path, vertiports_path, routes_path):
    from models import flight_schedule, route_network
    from models.vertiport_layout import generate_layout

    port_document = json.loads(Path(vertiports_path).read_text(encoding="utf-8"))
    ports = [dict(record, layout=generate_layout(record)) for record in port_document["vertiports"]]
    route_document = json.loads(Path(routes_path).read_text(encoding="utf-8"))
    network = route_network.network(route_document["nodes"], route_document["links"], ports)
    schedule = flight_schedule.read_schedule(Path(schedule_path).read_text(encoding="utf-8-sig"),
                                             vertiports=ports)
    return {"schedule": schedule, "ports": ports, "network": network}


def parse_args(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--mode", choices=("native", "integrated"), required=True)
    parser.add_argument("--aircraft", type=int, required=True)
    parser.add_argument("--workers", type=int, choices=WORKERS, required=True)
    parser.add_argument("--speed", type=int, choices=SPEEDS, required=True)
    parser.add_argument("--pace", choices=("paced", "unpaced"), default="unpaced")
    parser.add_argument("--warmup-sim-s", type=float, default=2.0)
    parser.add_argument("--measure-sim-s", type=float, default=10.0)
    parser.add_argument("--timeout-wall-s", type=float, default=30.0)
    parser.add_argument("--schedule", type=Path, default=DEFAULT_SCHEDULE)
    parser.add_argument("--vertiports", type=Path)
    parser.add_argument("--routes", type=Path)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--no-record", action="store_true")
    parser.add_argument("--operating-day-pool", action="store_true",
                        help="Use the dashboard's CPU budget and heavy aircraft scheduling for integrated runs")
    parser.add_argument("--child", action="store_true", help=argparse.SUPPRESS)
    parser.add_argument("--record-root", type=Path, help=argparse.SUPPRESS)
    args = parser.parse_args(argv)
    if args.vertiports is None or args.routes is None:
        simulation = operator_workspace(ROOT) / "simulation"
        args.vertiports = args.vertiports or simulation / "vertiports.json"
        args.routes = args.routes or simulation / "routes.json"
    if args.mode == "native" and args.aircraft not in SIZES:
        parser.error("native 기체 수는 100/200/400이어야 합니다")
    if args.mode == "integrated" and args.aircraft != 115:
        parser.error("통합 시험은 실제 계획의 기체 115대만 허용합니다")
    if args.operating_day_pool and args.mode != "integrated":
        parser.error("운항일 물리 작업 배분은 통합 시험에서 사용하세요")
    if args.warmup_sim_s < 0 or args.measure_sim_s <= 0 or args.timeout_wall_s <= 0:
        parser.error("시간은 양수여야 합니다 (warmup은 0 허용)")
    if args.output.exists():
        parser.error("출력 파일이 이미 있습니다")
    return args


def write_result(output, result):
    output = Path(output)
    output.parent.mkdir(parents=True, exist_ok=True)
    with output.open("x", encoding="utf-8") as stream:
        json.dump(result, stream, ensure_ascii=False, indent=2, allow_nan=False)


def advance_pilot_batch(pilots, aircraft_ids, seconds, previous_states=None, *, requested_start_s=0.0):
    """Fly independent native pilots at the engine's 0.2 s decision resolution."""
    states = {}
    previous_times = {state["aircraft_id"]: float(state["physics_time_s"])
                      for state in (previous_states or ())}
    remaining = seconds
    requested = requested_start_s
    chunk_size = max(1, (len(aircraft_ids) + pilots.workers * 2 - 1) // (pilots.workers * 2))
    while remaining > 1e-9:
        step = min(.2, remaining)
        requested += step
        answers = []
        for start in range(0, len(aircraft_ids), chunk_size):
            ids = aircraft_ids[start:start + chunk_size]
            answers.extend(zip(ids, pilots.submit_many([(aircraft_id, step, None) for aircraft_id in ids])))
        for aircraft_id, answer in answers:
            try:
                state = dict(answer.result(), aircraft_id=aircraft_id)
            except Exception as error:
                raise RuntimeError(f"{aircraft_id}: {error}") from error
            if state.get("done"):
                raise RuntimeError(f"{aircraft_id}: native pilot completed during capacity window")
            physics_time = float(state["physics_time_s"])
            if physics_time + 1e-4 < previous_times.get(aircraft_id, 0.0):
                raise RuntimeError(f"{aircraft_id}: native physics time moved backwards")
            lag = requested - physics_time
            if lag < -1e-4 or lag >= .004 - 1e-7:
                raise RuntimeError(f"{aircraft_id}: native physics time stalled or jumped: "
                                   f"requested {requested:.6f}, got {physics_time:.6f}")
            previous_times[aircraft_id] = physics_time
            states[aircraft_id] = state
        remaining -= step
    return [states[aircraft_id] for aircraft_id in aircraft_ids]


def native_progress(states):
    counts = {}
    pilot_states = {}
    for state in states:
        phase = int(state["phase_index"])
        counts[str(phase)] = counts.get(str(phase), 0) + 1
        pilot_states[state["aircraft_id"]] = {
            "phase_index": phase, "altitude_m": float(state["altitude_m"]),
            "physics_time_s": float(state["physics_time_s"]), "done": bool(state["done"])}
    return {"phase_counts": counts, "pilot_states": pilot_states}


def _hash_json(value):
    payload = json.dumps(value, sort_keys=True, ensure_ascii=False, separators=(",", ":"), allow_nan=False)
    return hashlib.sha256(payload.encode("utf-8")).hexdigest()


def _lower_priority():
    if os.name != "nt":
        return False
    import ctypes
    kernel = ctypes.WinDLL("kernel32", use_last_error=True)
    kernel.GetCurrentProcess.restype = ctypes.c_void_p
    kernel.SetPriorityClass.argtypes = (ctypes.c_void_p, ctypes.c_uint)
    kernel.SetPriorityClass.restype = ctypes.c_int
    return bool(kernel.SetPriorityClass(kernel.GetCurrentProcess(), 0x00004000))


def load_models(libraries, flights):
    """Preflight the dashboard's per-model pilots outside the measurement window."""
    from engine.dynamics import resolve_flight
    from models.flight_schedule import seat_class

    assets = {f.get("asset_id") or seat_class(f["seats"])["asset_id"] for f in flights}
    models = {}
    for asset in sorted(assets):
        selected = resolve_flight("aam", asset)
        if selected.model in models:
            continue
        lib = libraries.for_model(selected.model)
        models[selected.model] = dict(selected.reference(), abi=lib.abi, path=str(lib.lib._name))
    abis = {entry["abi"] for entry in models.values()}
    return dict(native_libraries=models, native_abi=next(iter(abis)) if len(abis) == 1 else None,
                native_library=next(iter(models.values()))["path"] if len(models) == 1 else None)


def _native_case(context, args):
    from solutions.aam.integrated_operations.mission.vehicle_execution import VehiclePilotLibraries
    from engine.simulation.scenario_engine import ScenarioEngine
    from solutions.aam.integrated_operations.mission.scenario_pilots import ScenarioPilots

    route_engine = ScenarioEngine(context["schedule"], vertiports=context["ports"],
                                  network=context["network"])
    try:
        route = route_engine.route(context["schedule"]["flights"][0])
    finally:
        route_engine.close()
    library = VehiclePilotLibraries()
    selection = load_models(library, context["schedule"]["flights"][:1])
    pilots = ScenarioPilots(library, workers=args.workers)
    aircraft_ids = [f"benchmark-{index:04d}" for index in range(args.aircraft)]
    latest = []
    requested_total = 0.0
    try:
        for aircraft_id in aircraft_ids:
            pilots.start(aircraft_id, route, 0.0)

        def advance(seconds):
            nonlocal latest, requested_total
            latest = advance_pilot_batch(pilots, aircraft_ids, seconds, latest,
                                         requested_start_s=requested_total)
            requested_total += seconds

        windows = run_window(advance, requested_speed=args.speed,
                             warmup_sim_s=args.warmup_sim_s,
                             measure_sim_s=args.measure_sim_s,
                             max_wall_s=args.timeout_wall_s,
                             paced=args.pace == "paced")
        if not latest:
            latest = advance_pilot_batch(pilots, aircraft_ids, .001)
        return {"windows": windows, "state_sha256": snapshot_digest(latest),
                "event_sha256": _hash_json([]), "physics_failures": 0,
                "pilot_samples": len(latest), **selection,
                "progress": native_progress(latest),
                "logical_step_max_s": .2, "native_integrator_step_s": .004,
                "scenario_kind": "independent_native_pilots_same_route_no_psu_or_recording"}
    finally:
        pilots.close()


def _integrated_case(context, args, record_root):
    from data.simulation.operations_records import OperationsHistory
    from solutions.aam.integrated_operations.mission.vehicle_execution import VehiclePilotLibraries
    from engine.simulation.scenario_engine import ScenarioEngine
    from solutions.aam.integrated_operations.mission.ground_control import VertiportGroundControl
    from solutions.aam.integrated_operations.mission.scenario_pilots import ScenarioPilots
    from solutions.aam.integrated_operations.mission.scenario_session import ScenarioRecorder
    from solutions.aam.integrated_operations.mission.vertiport_operator import VertiportOperators

    library = VehiclePilotLibraries()
    selection = load_models(library, context["schedule"]["flights"])
    if getattr(args, "operating_day_pool", False):
        from user_application.apps.web_dashboard.resource_budget import resource_budgets

        budget = resource_budgets({"scenario_physics_workers": args.workers})
        pilots = ScenarioPilots.for_operating_day(library, budget)
    else:
        pilots = ScenarioPilots(library, workers=args.workers)
    selection.update(physics_workers=pilots.workers, fast_workers=pilots.fast_workers)
    engine = None
    recorder = None
    started = time.perf_counter()
    try:
        engine = ScenarioEngine(context["schedule"], vertiports=context["ports"],
                                network=context["network"], pilots=pilots,
                                ground_control=VertiportGroundControl(),
                                vertiport_operators=VertiportOperators(context["ports"]))
        preparation_s = time.perf_counter() - started
        if not args.no_record:
            recorder = ScenarioRecorder(record_root, "offline_benchmark", workspace=record_root,
                                        policy=engine.policy)
        requested_s = engine.time_s
        next_track = engine.time_s + 1.
        history = OperationsHistory()
        history.observe(engine.events)
        event_count = diagnostic_sequence = peak_queue = 0
        warmup_summary = None
        warmup_state_sha256 = None

        def fly_to(deadline):
            engine.advance_playback(deadline)
            # Use the dashboard's history for both hashing and recording. The
            # engine keeps only the newest part of a long day's event stream.
            history.observe(engine.events)

        def advance(seconds):
            nonlocal requested_s, next_track, event_count, diagnostic_sequence, peak_queue
            requested_s = round(requested_s + seconds, 9)
            # Record the same instants even when a fast slice spans two
            # samples. Engine decisions retain the dashboard playback grid.
            while recorder is not None and next_track <= requested_s:
                fly_to(next_track)
                recorder.track(engine.time_s, engine.states())
                next_track += 1.
            if requested_s > engine.time_s:
                fly_to(requested_s)
            if recorder is not None:
                for event in history.events[event_count:]:
                    recorder.event(event)
                event_count = len(history.events)
                first = len(engine.diagnostics)
                while first and engine.diagnostics[first - 1]["diagnostic_sequence"] > diagnostic_sequence:
                    first -= 1
                for diagnostic in engine.diagnostics[first:]:
                    sequence = int(diagnostic.get("diagnostic_sequence") or 0)
                    if sequence > diagnostic_sequence:
                        recorder.diagnostic(diagnostic)
                        diagnostic_sequence = sequence
                peak_queue = max(peak_queue, recorder._queue.qsize())

        def capture_phase(label):
            nonlocal warmup_summary, warmup_state_sha256
            if label == "warmup":
                warmup_summary = engine.summary()
                warmup_state_sha256 = snapshot_digest(engine.states())

        windows = run_window(advance, requested_speed=args.speed,
                             warmup_sim_s=args.warmup_sim_s,
                             measure_sim_s=args.measure_sim_s,
                             max_wall_s=args.timeout_wall_s,
                             paced=args.pace == "paced", on_phase_end=capture_phase,
                             sim_time=lambda: engine.time_s)
        summary = engine.summary()
        return {"windows": windows, "preparation_wall_s": preparation_s,
                "warmup_end_time_s": engine.opens_s + windows["warmup"]["sim_s"],
                "warmup_summary": warmup_summary,
                "warmup_state_sha256": warmup_state_sha256,
                "state_sha256": snapshot_digest(engine.states()),
                "event_sha256": _hash_json(history.events),
                "physics_failures": summary["pilot_failures"], "problems": summary["problems"],
                "summary": summary, "events": len(history.events),
                "failed_aircraft_ids": [aircraft.aircraft_id for aircraft in engine.aircraft.values()
                                        if aircraft.failed],
                "problem_samples": [str(problem) for problem in engine.problems[:10]],
                "recording": {"enabled": recorder is not None,
                              "rows": recorder.rows if recorder else 0,
                              "events": recorder.events if recorder else 0,
                              "queue_peak_observed": peak_queue,
                              "queue_end_before_drain": recorder._queue.qsize() if recorder else 0},
                **selection,
                "logical_step_max_s": .2, "native_integrator_step_s": .004,
                "scenario_kind": "real_115_aircraft_offline_engine_psu_ground_record_no_http_or_web"}
    finally:
        if recorder is not None:
            recorder.close()
        if engine is not None:
            engine.close()
        else:
            pilots.close()


def run_case(args, record_root):
    start = time.perf_counter()
    manifests = {"schedule": source_manifest(args.schedule),
                 "vertiports": {"path": str(args.vertiports.resolve()),
                                 "sha256": hashlib.sha256(args.vertiports.read_bytes()).hexdigest()},
                 "routes": {"path": str(args.routes.resolve()),
                            "sha256": hashlib.sha256(args.routes.read_bytes()).hexdigest()}}
    if args.mode == "integrated":
        require_fleet(manifests["schedule"], 115)
    context = load_operating_context(args.schedule, args.vertiports, args.routes)
    if args.mode == "integrated" and len(context["schedule"]["aircraft"]) != 115:
        raise ValueError("실제 계획 기체 수가 115대가 아닙니다")
    if context["schedule"]["problem_count"]:
        raise ValueError("입력 비행계획에 검증 문제가 있습니다")
    prepare_input_s = time.perf_counter() - start
    output = (_native_case(context, args) if args.mode == "native" else
              _integrated_case(context, args, record_root))
    return {"status": result_status(output),
            "mode": args.mode, "pace": args.pace, "requested_speed": args.speed,
            "aircraft": args.aircraft, "workers": args.workers,
            "preparation_input_wall_s": prepare_input_s, "sources": manifests,
            "concurrent_workload_warning": "다른 프로그램이 실행 중이므로 단독 하드웨어 상한 아님",
            **output}


def result_status(result):
    if result.get("physics_failures"):
        return "physics_failure"
    if result.get("problems"):
        return "engine_problem"
    if not result["windows"]["measured"]["complete"]:
        return "wall_limit"
    return "ok"


def main(argv=None):
    args = parse_args(argv)
    if args.child:
        priority_lowered = _lower_priority()
        if args.record_root is None:
            raise ValueError("격리 기록 폴더가 없습니다")
        result = run_case(args, args.record_root)
        result["priority_below_normal"] = priority_lowered
        print(json.dumps(result, ensure_ascii=False, allow_nan=False), flush=True)
        return 0

    args.output.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="aerodt_speed_records_", dir=args.output.parent) as directory:
        command = [sys.executable, str(Path(__file__).resolve()),
                   "--mode", args.mode, "--aircraft", str(args.aircraft),
                   "--workers", str(args.workers), "--speed", str(args.speed),
                   "--pace", args.pace, "--warmup-sim-s", str(args.warmup_sim_s),
                   "--measure-sim-s", str(args.measure_sim_s),
                   "--timeout-wall-s", str(args.timeout_wall_s),
                   "--schedule", str(args.schedule), "--vertiports", str(args.vertiports),
                   "--routes", str(args.routes), "--output", str(args.output),
                   "--record-root", directory, "--child"]
        if args.no_record:
            command.append("--no-record")
        if args.operating_day_pool:
            command.append("--operating-day-pool")
        bounded = run_bounded(command, timeout_s=args.timeout_wall_s)
    if bounded["status"] == "ok":
        result = json.loads(bounded["stdout"])
        result["total_wall_s"] = bounded["elapsed_wall_s"]
    else:
        result = {"status": bounded["status"], "mode": args.mode, "pace": args.pace,
                  "requested_speed": args.speed, "aircraft": args.aircraft,
                  "workers": args.workers, "total_wall_s": bounded["elapsed_wall_s"],
                  "state_sha256": None, "event_sha256": None, "physics_failures": None,
                  "error": bounded.get("stderr", "")[-2000:],
                  "concurrent_workload_warning": "다른 프로그램이 실행 중이므로 단독 하드웨어 상한 아님"}
    write_result(args.output, result)
    print(json.dumps({"output": str(args.output.resolve()), "status": result["status"]}, ensure_ascii=False))
    return 0 if result["status"] == "ok" else 1


if __name__ == "__main__":
    raise SystemExit(main())
