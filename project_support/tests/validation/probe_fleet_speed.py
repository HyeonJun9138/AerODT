"""Bounded offline fleet capacity probe using the real scheduled-day session.

The artificial wall clock requests x4 slices without sleeping. Capacity here is
not a browser's effective playback rate: HTTP, encoding and rendering are absent.
Aircraft states are advanced only by ScenarioSession and its native pilots.
"""
from __future__ import annotations

import argparse
import cProfile
from dataclasses import asdict
import hashlib
import importlib.machinery
import importlib.util
import json
import math
import os
from pathlib import Path
import pstats
import shutil
import subprocess
import sys
import time
import traceback

ROOT = Path(__file__).resolve().parents[3]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from data.python.aerodt.data.run_logger import RunLogger

DEFAULT_SCHEDULE = ROOT / 'data/workspace/logs/runs/20261007T101628Z-cdbbd826/generated-flight-plan.csv'
DEFAULT_MANIFEST = ROOT / 'data/workspace/logs/runs/20261007T080428Z-b3dba244/manifest.json'
SESSION_SOURCE = ROOT / 'user_application/uam_mission/scenario_session.py'
ENGINE_SOURCE = ROOT / 'digital_twin/simulation/scenario_engine.py'
SLICE_SIM_S = 0.6
REQUESTED_SPEED = 4


def digest(value):
    return hashlib.sha256(json.dumps(value, sort_keys=True, ensure_ascii=False,
                                    separators=(',', ':'), allow_nan=False).encode('utf-8')).hexdigest()


def write_json(path, value):
    path.write_text(json.dumps(value, indent=2, ensure_ascii=False, allow_nan=False), encoding='utf-8')


class Clock:
    def __init__(self):
        self.value = 1000.0

    def __call__(self):
        return self.value

    def advance(self, seconds):
        self.value += seconds


def load_source(path, name):
    loader = importlib.machinery.SourceFileLoader(name, str(path))
    spec = importlib.util.spec_from_loader(loader.name, loader)
    module = importlib.util.module_from_spec(spec)
    sys.modules[loader.name] = module
    loader.exec_module(module)
    return module


def load_session_class(path, engine_path=None):
    session_module = load_source(path, '_fleet_speed_session')
    if engine_path is not None:
        engine_module = load_source(engine_path, '_fleet_speed_engine')
        # Override the constructor binding only in this offline module. Methods
        # retain their captured source globals; the production module is untouched.
        session_module.ScenarioEngine = engine_module.ScenarioEngine
    return session_module.ScenarioSession


def run_phase(session, clock, duration, deadline, *, monotonic=time.perf_counter):
    """Only clock inputs and advance_view; no engine/aircraft state assignment."""
    initial = session.engine.time_s
    target = initial + duration
    began = monotonic()
    calls = 0
    minimum_airborne, maximum_airborne = len(session.engine.aircraft), 0
    minimum_slice, maximum_slice = None, 0.0
    sampled_max_writer_backlog = 0
    reason = 'complete'
    while target - session.engine.time_s > 1e-7:
        if monotonic() >= deadline:
            reason = 'wall_timeout'
            break
        if session.state != 'playing':
            reason = session.state
            break
        before = session.engine.time_s
        clock.advance(min(SLICE_SIM_S, target - before) / REQUESTED_SPEED)
        session.advance_view()
        advanced = session.engine.time_s - before
        if advanced <= 0:
            reason = 'no_progress'
            break
        calls += 1
        minimum_slice = advanced if minimum_slice is None else min(minimum_slice, advanced)
        maximum_slice = max(maximum_slice, advanced)
        airborne = sum(a.airborne for a in session.engine.aircraft.values())
        minimum_airborne = min(minimum_airborne, airborne)
        maximum_airborne = max(maximum_airborne, airborne)
        work_queue = getattr(session.recorder, '_queue', None)
        if work_queue is not None:
            sampled_max_writer_backlog = max(sampled_max_writer_backlog, work_queue.qsize())
    # Include the work asked of the background writer during this window.
    drain_start = monotonic()
    session.recorder._wait()
    drain_wall = monotonic() - drain_start
    wall = monotonic() - began
    advanced = session.engine.time_s - initial
    return {'initial_time_s': initial, 'final_time_s': session.engine.time_s,
            'requested_sim_s': duration, 'advanced_sim_s': advanced, 'wall_s': wall,
            'capacity_x': advanced / wall if wall else None,
            'calls': calls, 'min_slice_sim_s': minimum_slice, 'max_slice_sim_s': maximum_slice,
            'airborne_min': minimum_airborne if calls else None, 'airborne_max': maximum_airborne,
            'recording_drain_wall_s': drain_wall,
            'sampled_max_writer_backlog': sampled_max_writer_backlog,
            'complete': target - session.engine.time_s <= 1e-7, 'stop_reason': reason,
            'state': session.state, 'pilot_failures': sum(a.failed for a in session.engine.aircraft.values()),
            'flights_completed': sum(a.completed for a in session.engine.aircraft.values())}


def capture(session, directory, label):
    snapshot = {'time_s': session.engine.time_s,
                'states': sorted(session.engine.states(), key=lambda s: s['aircraft_id']),
                'entities': sorted((asdict(e) for e in session.entities()), key=lambda e: e['entity_id'])}
    events = session._operations_history.events
    diagnostics = session.engine.diagnostics
    write_json(directory / f'{label}_snapshot.json', snapshot)
    write_json(directory / f'{label}_events.json', events)
    write_json(directory / f'{label}_diagnostics.json', diagnostics)
    return {'snapshot_sha256': digest(snapshot), 'events_sha256': digest(events),
            'diagnostics_sha256': digest(diagnostics), 'event_count': len(events),
            'retained_diagnostic_count': len(diagnostics),
            'last_diagnostic_sequence': session.engine._diagnostic_sequence,
            'summary': session.engine.summary()}


def parse_args(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--library-dir', type=Path, required=True)
    parser.add_argument('--session-source', type=Path, default=SESSION_SOURCE)
    parser.add_argument('--engine-source', type=Path, default=ENGINE_SOURCE)
    parser.add_argument('--workers', type=int, default=24)
    parser.add_argument('--warmup-sim', type=float, default=1200)
    parser.add_argument('--measure-sim', type=float, default=60)
    parser.add_argument('--profile', action='store_true', help='Separate final 30 simulation seconds under main-thread cProfile')
    parser.add_argument('--timeout-wall', type=float, default=300)
    parser.add_argument('--schedule', type=Path, default=DEFAULT_SCHEDULE)
    parser.add_argument('--vertiports', type=Path, default=ROOT / 'data/workspace/simulation/vertiports.json')
    parser.add_argument('--routes', type=Path, default=ROOT / 'data/workspace/simulation/routes.json')
    parser.add_argument('--input-manifest', type=Path, default=DEFAULT_MANIFEST)
    parser.add_argument('--run-directory', type=Path, help=argparse.SUPPRESS)
    args = parser.parse_args(argv)
    if (not 1 <= args.workers <= 64 or not math.isfinite(args.warmup_sim)
            or not math.isfinite(args.measure_sim) or args.warmup_sim < 0 or args.measure_sim <= 0):
        parser.error('workers must be 1..64; warmup >= 0; measure > 0')
    if not 0 < args.timeout_wall <= 300:
        parser.error('wall timeout must be positive and at most 300 seconds')
    return args


def run_child(args):
    from digital_twin.model_library.route_network import network
    from digital_twin.model_library.vertiport_layout import generate_layout
    from user_application.uam_mission.scenario_pilots import ScenarioPilots
    from user_application.uam_mission.vehicle_execution import VehiclePilotLibraries
    from user_application.apps.web_dashboard.timer_resolution import raise_timer_resolution

    directory = args.run_directory
    started = time.perf_counter()
    deadline = started + args.timeout_wall - 3
    result = {'status': 'running', 'phases': {}, 'captures': {},
              'scope': 'offline unpaced capacity; real Session, recorder and entities; no HTTP/rendering',
              'profile_scope': 'optional separate final window; one cProfile collector, timing distorted; thread work may overlap'}
    session = None
    restore_timer = raise_timer_resolution()
    result['windows_timer_resolution_1ms'] = restore_timer is not None
    try:
        inputs = directory / 'inputs'
        port_document = json.loads((inputs / 'vertiports.json').read_text(encoding='utf-8-sig'))
        ports = [dict(p, layout=generate_layout(p)) for p in port_document['vertiports']]
        routes = json.loads((inputs / 'routes.json').read_text(encoding='utf-8-sig'))
        route_network = network(routes['nodes'], routes['links'], ports)
        policy = json.loads((inputs / 'policy.json').read_text(encoding='utf-8'))
        profile = json.loads((inputs / 'profile.json').read_text(encoding='utf-8'))
        os.environ['AERODT_NATIVE_MODEL_DIRECTORY'] = str(args.library_dir.resolve())
        libraries = VehiclePilotLibraries(ROOT)
        clock = Clock()
        Session = load_session_class(inputs / 'scenario_session.py', inputs / 'scenario_engine.py')
        session = Session(vertiports=lambda: ports, network=lambda: route_network,
            profile=profile, policy=policy, now=clock,
            pilots_factory=lambda p: ScenarioPilots(libraries, workers=args.workers, policy=(p or {}).get('pilot')),
            provisional_names=('지점 20',),
            directory=directory / 'recording', log_workspace=directory / 'recording_workspace')
        session.load((inputs / 'schedule.csv').read_text(encoding='utf-8-sig'), name='frozen 1141-flight capacity probe')
        if len(session.engine.aircraft) != 80 or len(session.engine.flights) != 1141:
            raise ValueError('This probe requires the preserved 80-aircraft / 1141-flight schedule')
        writer_timing = {}
        profile_writer = [False]
        if args.profile:
            for method in ('_write_track', '_write_event', '_write_diagnostic'):
                original = getattr(session.recorder, method)
                def profiled_write(*values, _original=original, _method=method):
                    if not profile_writer[0]:
                        return _original(*values)
                    began, cpu_began = time.perf_counter(), time.thread_time()
                    try:
                        return _original(*values)
                    finally:
                        elapsed, cpu = time.perf_counter() - began, time.thread_time() - cpu_began
                        row = writer_timing.setdefault(_method, {'calls': 0, 'wall_s': 0.0,
                            'thread_cpu_s': 0.0, 'max_call_wall_s': 0.0})
                        row['calls'] += 1
                        row['wall_s'] += elapsed
                        row['thread_cpu_s'] += cpu
                        row['max_call_wall_s'] = max(row['max_call_wall_s'], elapsed)
                setattr(session.recorder, method, profiled_write)
        result['writer_profile_scope'] = 'per-job wall and same-thread CPU in final profile window; excludes idle queue waits'
        session.open_control()
        session.set_speed(REQUESTED_SPEED)
        session.play()
        result['preparation_wall_s'] = time.perf_counter() - started
        result['captures']['initial'] = capture(session, directory, 'initial')
        for name, duration in (('warmup', args.warmup_sim), ('measured', args.measure_sim),
                               *((('profile', 30.0),) if args.profile else ())):
            profiler = cProfile.Profile() if name == 'profile' else None
            profile_writer[0] = profiler is not None
            if profiler:
                profiler.enable()
            try:
                phase = run_phase(session, clock, duration, deadline)
            finally:
                if profiler:
                    profiler.disable()
                    profile_writer[0] = False
                    profiler.dump_stats(str(directory / 'profile.pstats'))
                    with (directory / 'profile.txt').open('w', encoding='utf-8') as out:
                        pstats.Stats(profiler, stream=out).sort_stats('cumulative').print_stats()
                    write_json(directory / 'writer_timing.json', writer_timing)
            phase['instrumented'] = profiler is not None
            result['phases'][name] = phase
            result['captures'][name] = capture(session, directory, name)
            write_json(directory / 'result.json', result)
            print(json.dumps({'phase': name, **phase}), flush=True)
            if not phase['complete'] or phase['pilot_failures']:
                break
        measured = result['phases'].get('measured', {})
        result['status'] = 'complete' if measured.get('complete') and not measured.get('pilot_failures') else 'incomplete'
        if args.profile and not result['phases'].get('profile', {}).get('complete'):
            result['status'] = 'incomplete'
        result['recording_directory'] = str(session.recorder.directory)
        result['recorder_write_errors'] = session.recorder.write_errors
        if session.recorder.write_errors:
            result['status'] = 'recording_error'
    except BaseException as error:
        result['status'] = 'error'
        result['error'] = str(error)
        (directory / 'error.txt').write_text(traceback.format_exc(), encoding='utf-8')
        if session and session.engine:
            result['captures']['error'] = capture(session, directory, 'error')
    finally:
        if session:
            close_start = time.perf_counter()
            session.close()
            result['close_recording_and_runtime_wall_s'] = time.perf_counter() - close_start
        if restore_timer:
            restore_timer()
        result['total_child_wall_s'] = time.perf_counter() - started
        recording = Path(result['recording_directory']) if result.get('recording_directory') else None
        if recording:
            result['raw_recording_sha256'] = {
                name: hashlib.sha256((recording / name).read_bytes()).hexdigest()
                for name in ('tracks.jsonl', 'events.jsonl', 'diagnostics.jsonl') if (recording / name).exists()}
        write_json(directory / 'result.json', result)
    return 0 if result['status'] == 'complete' else 1


def main(argv=None):
    args = parse_args(argv)
    if args.run_directory:
        return run_child(args)
    sources = {'schedule.csv': args.schedule, 'vertiports.json': args.vertiports,
               'routes.json': args.routes, 'source_manifest.json': args.input_manifest,
               'scenario_session.py': args.session_source, 'scenario_engine.py': args.engine_source,
               'probe_fleet_speed.py': Path(__file__)}
    metadata = {'sources': {name: {'path': str(path.resolve()),
                                  'sha256': hashlib.sha256(path.read_bytes()).hexdigest()}
                            for name, path in sources.items()},
                'workers': args.workers, 'warmup_sim_s': args.warmup_sim, 'measure_sim_s': args.measure_sim,
                'profile_sim_s': 30 if args.profile else 0, 'timeout_wall_s': args.timeout_wall,
                'requested_speed': REQUESTED_SPEED, 'slice_sim_s': SLICE_SIM_S,
                'logical_step_s': 0.2, 'native_step_s': 0.004,
                'library_dir': str(args.library_dir.resolve()),
                'libraries': {p.name: hashlib.sha256(p.read_bytes()).hexdigest()
                              for p in sorted(args.library_dir.glob('aerodt_uam_pilot*.dll'))},
                'claim': 'offline capacity only; not live UI effective playback speed'}
    log = RunLogger(ROOT / 'data/workspace', 'fleet_speed_probe', metadata)
    print('FLEET_SPEED_RUN=' + str(log.run_dir), flush=True)
    inputs = log.run_dir / 'inputs'
    inputs.mkdir()
    for name, source in sources.items():
        shutil.copyfile(source, inputs / name)
    saved = json.loads((inputs / 'source_manifest.json').read_text(encoding='utf-8'))['metadata']
    write_json(inputs / 'policy.json', saved['policy'])
    write_json(inputs / 'profile.json', saved['profile'])
    command = [sys.executable, str(Path(__file__).resolve()), '--library-dir', str(args.library_dir.resolve()),
               '--workers', str(args.workers), '--warmup-sim', str(args.warmup_sim),
               '--measure-sim', str(args.measure_sim), '--timeout-wall', str(args.timeout_wall),
               '--run-directory', str(log.run_dir)]
    if args.profile:
        command.append('--profile')
    start = time.perf_counter()
    try:
        with (log.run_dir / 'stdout.log').open('w', encoding='utf-8') as out, (log.run_dir / 'stderr.log').open('w', encoding='utf-8') as err:
            proc = subprocess.run(command, cwd=ROOT, stdout=out, stderr=err, timeout=args.timeout_wall, check=False)
        status = 'passed' if proc.returncode == 0 else 'incomplete'
        result = {'status': status, 'returncode': proc.returncode, 'wall_s': time.perf_counter() - start}
    except subprocess.TimeoutExpired:
        status = 'timeout'
        result = {'status': status, 'wall_s': time.perf_counter() - start,
                  'note': 'Child terminated at bounded wall deadline; partial raw records retained'}
    write_json(log.run_dir / 'completion.json', result)
    log.log('finished', 'Offline capacity run completed; see result.json and raw records', data=result)
    log.finish(status)
    print(json.dumps({'run': str(log.run_dir), **result}), flush=True)
    return 0 if status == 'passed' else 1


if __name__ == '__main__':
    raise SystemExit(main())
