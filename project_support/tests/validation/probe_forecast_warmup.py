"""Time entry ETA preparation on a copied day without controlling the dashboard.

Default mode forbids native rehearsals. --precision explicitly runs the old
independent native forecasts. --source-run reuses preserved input instead of
reading the running dashboard. All timings and failures are logged separately.
"""
import argparse
from collections import Counter
import hashlib
import json
import os
from pathlib import Path
import sys
import threading
import time
from unittest.mock import patch
from urllib.request import urlopen

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT))
from data.python.aerodt.data.run_logger import RunLogger
from digital_twin.model_library.flight_schedule import read_schedule
from digital_twin.model_library.route_network import network
from digital_twin.model_library.vertiport_layout import generate_layout
from digital_twin.simulation.decision_policy import validate
from digital_twin.simulation.scenario_engine import ScenarioEngine
from user_application.uam_mission import scenario_pilots
from user_application.uam_mission.scenario_pilots import ScenarioPilots
from user_application.uam_mission.vehicle_execution import VehiclePilotLibraries


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--server', default='http://127.0.0.1:8766')
    parser.add_argument('--native-directory', type=Path, required=True)
    parser.add_argument('--workers', type=int, default=8)
    parser.add_argument('--precision', action='store_true')
    parser.add_argument('--source-run', type=Path)
    args = parser.parse_args()
    if args.workers < 1:
        parser.error('--workers must be positive')
    def get(path):
        with urlopen(args.server + path, timeout=15) as response:
            return response.read().decode('utf-8-sig')
    if args.source_run:
        saved = json.loads((args.source_run / 'manifest.json').read_text(encoding='utf-8'))['metadata']
        csv, profile, policy, ports, net = (saved[key] for key in
            ('schedule_csv', 'profile', 'policy', 'ports', 'network'))
    else:
        csv = get('/api/simulation/plans/multi/file')
        profile = json.loads(get('/api/simulation/operating-profile'))['values']
        policy = validate(json.loads(get('/api/decisions'))['values'])
        folder = ROOT / 'data/workspace/simulation'
        definitions = json.loads((folder / 'vertiports.json').read_text(encoding='utf-8'))['vertiports']
        ports = [dict(p, layout=generate_layout(p)) for p in definitions]
        source = json.loads((folder / 'routes.json').read_text(encoding='utf-8'))
        net = network(source['nodes'], source['links'], ports)
    schedule = read_schedule(csv, vertiports=ports)
    binaries = [{'name': p.name, 'sha256': hashlib.sha256(p.read_bytes()).hexdigest()}
                for p in args.native_directory.glob('aerodt_uam_pilot_*.dll')]
    logger = RunLogger(ROOT / 'data/workspace', 'forecast_warmup', {
        'schedule_csv': csv, 'profile': profile, 'policy': policy,
        'ports': ports, 'network': net, 'workers': args.workers, 'libraries': binaries,
        'mode': 'native_precision' if args.precision else 'nominal_eta'})
    print('WARMUP_RUN=' + str(logger.run_dir), flush=True)
    os.environ['AERODT_NATIVE_MODEL_DIRECTORY'] = str(args.native_directory.resolve())
    pilots = ScenarioPilots(VehiclePilotLibraries(ROOT), workers=args.workers, policy=policy['pilot'])
    forecast = pilots._forecast_entry if args.precision else pilots.estimate_to_entry
    if not args.precision:
        def forbidden(*_):
            raise AssertionError('default initialization attempted a native rehearsal')
        pilots._forecast_entry = forbidden
    lock = threading.Lock()
    results = []
    recorded = set()
    started = time.perf_counter()
    def timed(route, heading):
        key = pilots._estimate_key(route, heading)
        begin = time.perf_counter()
        answer = forecast(route, heading)
        record = {'model': route.flight_model, 'wall_s': time.perf_counter() - begin,
                  'entry_s': answer, 'heading': heading,
                  'phases': [{'stage': p.stage, 'points': p.points, 'speed_mps': p.speed_mps}
                             for p in route.phases]}
        with lock:
            if key in recorded:
                return answer
            recorded.add(key)
            results.append(record)
        logger.log('forecast' if args.precision else 'entry_estimate',
                   'entry timing prepared' if answer is not None else 'precision failed', data=record)
        return answer
    if args.precision:
        pilots._forecast_entry = timed
        pilots.estimate_many = pilots.precise_estimate_many
    else:
        pilots.estimate_to_entry = timed
    def progress(phase, done, total):
        print(phase, f'{done}/{total}', f'{time.perf_counter()-started:.2f}s', flush=True)
    engine = None
    report = {}
    try:
        # Limit this validation process only; leave the running server's budget alone.
        with patch.object(scenario_pilots.os, 'cpu_count', return_value=args.workers):
            engine = ScenarioEngine(schedule, vertiports=ports, network=net, profile=profile,
                policy=policy, pilots=pilots, on_prepare=progress)
        report = {'completed': True, 'wall_s': time.perf_counter() - started,
                  'mode': 'native_precision' if args.precision else 'nominal_eta',
                  'flights': len(schedule['flights']), 'unique_estimates': len(results),
                  'native_rehearsals': len(results) if args.precision else 0,
                  'estimation_wall_s': sum(r['wall_s'] for r in results),
                  'models': dict(Counter(r['model'] for r in results)),
                  'failed_models': dict(Counter(r['model'] for r in results if r['entry_s'] is None))}
        print(json.dumps(report), flush=True)
    finally:
        if engine is not None:
            engine.close()
        else:
            pilots.close()
        logger.log('result', 'isolated forecast warmup', data=report)
        (logger.run_dir / 'result.json').write_text(json.dumps(report, indent=2), encoding='utf-8')
        logger.finish('passed' if report.get('completed') and not report.get('failed_models') else 'failed')
    return 0 if report.get('completed') and not report.get('failed_models') else 1


if __name__ == '__main__':
    raise SystemExit(main())
