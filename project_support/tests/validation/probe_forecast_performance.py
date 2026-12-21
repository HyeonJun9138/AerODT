"""Compare native forecast cost and raw observations with two explicit DLLs.

Both pilots receive identical commands, alternating two-second advances to
reduce bias from other work on the host. No running dashboard is contacted.
"""
import argparse
import hashlib
import json
import math
from pathlib import Path
import sys
import time

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT))
from communication.python.native_pilot import NativePilotLibrary
from data.python.aerodt.data.run_logger import RunLogger


CASES = {
    'hover': [(0, 0, -150, 4, 0, 1.5), (0, 0, -160, 2, 0, 1.5)],
    'transition': [(0, 0, -30, 4, 0, 1.5), (5000, 0, -150, 66.87772, 1, 80),
                   (5000, 1200, -150, 40, 1, 80)],
    'turns': [(0, 0, -30, 4, 0, 1.5), (600, 0, -30, 30, 1, 35),
             (600, 200, -30, 25, 1, 35), (200, 200, -30, 25, 1, 35),
             (200, 200, 0, 3, 0, 1.5)],
}


def difference(a, b):
    if isinstance(a, dict):
        if a.keys() != b.keys():
            raise AssertionError('observation keys differ')
        return max((difference(a[k], b[k]) for k in a), default=0.)
    if isinstance(a, (tuple, list)):
        if len(a) != len(b):
            raise AssertionError('observation lengths differ')
        return max((difference(x, y) for x, y in zip(a, b)), default=0.)
    if isinstance(a, (int, float)) and not isinstance(a, bool):
        if not math.isfinite(a) or not math.isfinite(b):
            raise AssertionError('nonfinite observation')
        return abs(a - b)
    if a != b:
        raise AssertionError(f'observations differ: {a!r} != {b!r}')
    return 0.


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--baseline', type=Path, required=True)
    parser.add_argument('--candidate', type=Path, required=True)
    parser.add_argument('--seconds', type=int, default=180)
    parser.add_argument('--cases', nargs='+', choices=CASES, default=list(CASES))
    args = parser.parse_args()
    paths = [args.baseline.resolve(), args.candidate.resolve()]
    logger = RunLogger(ROOT / 'data/workspace', 'forecast_performance', {
        'libraries': [{'path': str(p), 'sha256': hashlib.sha256(p.read_bytes()).hexdigest()}
                      for p in paths], 'seconds': args.seconds,
        'cases': {name: CASES[name] for name in args.cases}})
    print('PERFORMANCE_RUN=' + str(logger.run_dir), flush=True)
    result = {'passed': True, 'cases': {}}
    libraries = [NativePilotLibrary(p) for p in paths]
    try:
        for name in args.cases:
            pilots = [lib.create(CASES[name], 0, 0) for lib in libraries]
            duration = [0., 0.]
            max_error = 0.
            try:
                for step in range(math.ceil(args.seconds / 2)):
                    observations = [None, None]
                    for index in ([0, 1] if step % 2 == 0 else [1, 0]):
                        start = time.perf_counter()
                        state = pilots[index].advance(2.)
                        duration[index] += time.perf_counter() - start
                        observations[index] = {'state': state,
                            'actuators': pilots[index].actuator_observation(),
                            'surfaces': pilots[index].control_surfaces()}
                    error = difference(*observations)
                    max_error = max(max_error, error)
                    logger.log('observation', name, data={'baseline': observations[0],
                        'candidate': observations[1], 'max_abs_error': error})
                    if error > 1e-9:
                        raise AssertionError(f'{name}: response changed by {error}')
                    if (step + 1) % 20 == 0:
                        print(name, 'sim_s', 2 * (step + 1), 'wall_s', duration, flush=True)
            finally:
                for pilot in pilots:
                    pilot.close()
            result['cases'][name] = {'baseline_s': duration[0], 'candidate_s': duration[1],
                'speedup': duration[0] / max(duration[1], 1e-12), 'max_abs_error': max_error}
            print(name, json.dumps(result['cases'][name]), flush=True)
    except BaseException as exc:
        result.update(passed=False, error=str(exc))
        raise
    finally:
        logger.log('result', 'native forecast performance comparison', data=result)
        (logger.run_dir / 'result.json').write_text(json.dumps(result, indent=2), encoding='utf-8')
        logger.finish('passed' if result['passed'] else 'failed', result.get('error'))
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
