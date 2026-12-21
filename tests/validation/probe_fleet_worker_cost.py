"""Compare small native/telemetry tasks with identical independent runtimes.

This excludes PSU, recorder and HTTP. It measures worker contention, not the
capacity of an entire operating day. No active server is contacted.
"""
import argparse
from concurrent.futures import ThreadPoolExecutor
import hashlib
import json
import math
from pathlib import Path
import sys
import time

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))
from communication.python.native_pilot import NativePilotLibrary
from data.python.aerodt.data.run_logger import RunLogger


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--library-dir', type=Path, required=True)
    parser.add_argument('--workers', type=int, nargs='+', default=[1, 4, 8, 24])
    parser.add_argument('--aircraft', type=int, default=24)
    parser.add_argument('--front', type=int, default=4)
    parser.add_argument('--warmup', type=float, default=220.)
    parser.add_argument('--seconds', type=float, default=15.)
    args = parser.parse_args()
    paths = [args.library_dir / ('aerodt_uam_pilot_' + model + '.dll')
             for model in ('front_tiltrotor_operational', 'conventional1600')]
    libs = [NativePilotLibrary(path) for path in paths]
    points = [(0, 0, -30, 4, 0, 1.5), (5000, 0, -300, 66.88, 1, 80),
              (30000, 0, -300, 66.88, 1, 80), (30000, 10000, -300, 66.88, 1, 80)]
    logger = RunLogger(ROOT / 'data/workspace', 'fleet_worker_cost', {
        **vars(args), 'library_dir': str(args.library_dir), 'waypoints': points,
        'dll_sha256': {p.name: hashlib.sha256(p.read_bytes()).hexdigest() for p in paths},
        'physics_step_s': .004, 'observation_step_s': .2,
        'scope': 'Native independent aircraft and 4 telemetry calls; excludes PSU/recording/HTTP.'})
    print('WORKER_RUN=' + str(logger.run_dir), flush=True)
    variants = []
    try:
        for workers in args.workers:
            pilots = [libs[int(i >= args.front)].create(points, 0, 0) for i in range(args.aircraft)]
            variant = {'workers': workers, 'pilots': pilots,
                       'pool': ThreadPoolExecutor(max_workers=workers) if workers > 1 else None,
                       'wall_s': 0., 'last': None}
            variants.append(variant)
            # Preparation cost is excluded; no state is assigned or restored.
            def warmup(pilot):
                left = args.warmup
                while left > 1e-9:
                    dt = min(2., left)
                    pilot.advance(dt)
                    left -= dt
            with ThreadPoolExecutor(max_workers=4) as prepare:
                list(prepare.map(warmup, pilots))
        def advance_many(pilots):
            return [{'state': p.advance(.2), 'surfaces': p.control_surfaces(),
                     'actuators': p.actuator_observation(), 'guidance': p.guidance_status()} for p in pilots]
        for step in range(math.ceil(args.seconds / .2)):
            ordered = variants if step % 2 == 0 else list(reversed(variants))
            for variant in ordered:
                pilots, pool = variant['pilots'], variant['pool']
                chunk = math.ceil(len(pilots) / variant['workers'])
                started = time.perf_counter()
                if pool:
                    futures = [pool.submit(advance_many, pilots[i:i + chunk]) for i in range(0, len(pilots), chunk)]
                    samples = [sample for future in futures for sample in future.result()]
                else:
                    samples = advance_many(pilots)
                variant['wall_s'] += time.perf_counter() - started
                variant['last'] = samples
                logger.log('observation', 'worker cost', data={'workers': variant['workers'],
                           'step': step, 'samples': samples})
            reference = variants[0]['last']
            assert all(v['last'] == reference for v in variants), 'Worker count changed a physical/telemetry observation'
        results = [{key: variant[key] for key in ('workers', 'wall_s')} for variant in variants]
        for row in results:
            row['capacity_x'] = args.seconds / row['wall_s']
        (logger.run_dir / 'result.json').write_text(json.dumps(results, indent=2), encoding='utf-8')
        logger.finish('identical_observations')
        print(json.dumps(results), flush=True)
    except BaseException as exc:
        logger.finish('failed', str(exc))
        raise
    finally:
        for variant in variants:
            if variant['pool']:
                variant['pool'].shutdown()
            for pilot in variant['pilots']:
                pilot.close()


if __name__ == '__main__':
    main()
