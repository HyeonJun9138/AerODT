"""Replay a preserved route and an interrupted corner using native observations."""
import argparse
import hashlib
import json
import math
from pathlib import Path
import sys

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT))
from communication.python.native_pilot import NativePilotLibrary, tuning_array
from data.python.aerodt.data.run_logger import RunLogger


def run(fixture, library, *, interrupt=True, timeout=3600, name='interrupted_turn'):
    route = json.loads(fixture.read_text(encoding='utf-8'))
    pilot = NativePilotLibrary(library).create(route['waypoints'], route['heading_deg'],
                                              route['landing_yaw_deg'], tuning_array(route['policy']))
    logger = RunLogger(ROOT / 'data/workspace', name, dict(route, library=str(library),
        library_sha256=hashlib.sha256(library.read_bytes()).hexdigest(), interrupted=interrupt,
        physics_step_s=.004, observation_step_s=.5,
        acceptance_scope='Ordered recovery and physical landing; route deviation is reported separately.'))
    print('INTERRUPTED_TURN_RUN=' + str(logger.run_dir), flush=True)
    state = pilot.advance(0)
    first = {}
    maximum_attitude = 0
    maximum_distance = 0
    terminal_deviation = 0
    points = [[0., 0., 0.], *[p[:3] for p in route['waypoints']]]
    result = {'pass': False, 'acceptance_scope': 'ordered_recovery_and_landing'}
    previous_index = 0
    try:
        while state[0] < timeout:
            hold = None
            if interrupt and route['hold_start_s'] <= state[0] < route['hold_release_s']:
                hold = (list(state[1:4]) if route['hold_blocked_s'] <= state[0] < route['hold_move_again_s']
                        else route['hold_target_ned'])
            state = pilot.advance(.5, hold)
            index = int(state[14])
            if not previous_index <= index <= previous_index + 1:
                raise RuntimeError('Waypoint acquisition skipped the ordered route')
            previous_index = index
            if str(index) not in first:
                first[str(index)] = state[0]
                print(round(state[0], 1), 'WP', index, 'speed', round(state[12], 2), flush=True)
            maximum_attitude = max(maximum_attitude, abs(state[8]), abs(state[9]))
            minimum = math.inf
            terminal_minimum = math.inf
            for j, (start, end) in enumerate(zip(points, points[1:])):
                dx, dy = end[0] - start[0], end[1] - start[1]
                squared = dx * dx + dy * dy
                fraction = max(0., min(1., ((state[1] - start[0]) * dx + (state[2] - start[1]) * dy) / squared)) if squared else 0.
                distance = math.hypot(state[1] - start[0] - dx * fraction,
                                      state[2] - start[1] - dy * fraction)
                minimum = min(minimum, distance)
                if abs(index - j) <= 1:
                    terminal_minimum = min(terminal_minimum, distance)
            maximum_distance = max(maximum_distance, minimum)
            if index < len(route['waypoints']) and index > 0 and not route['waypoints'][index][4] and hold is None:
                terminal_deviation = max(terminal_deviation, terminal_minimum)
            logger.log('observation', 'native interrupted route', data={
                'state': state, 'actuators': pilot.actuator_observation(),
                'guidance': pilot.guidance_status(), 'hold_target': hold})
            if not all(math.isfinite(v) for v in state) or maximum_attitude >= 45:
                raise RuntimeError('Physical state outside existing research attitude acceptance')
            if state[16]:
                hold_s = route['hold_release_s'] - route['hold_start_s'] if interrupt else 0.
                result['pass'] = bool(state[13]) and state[0] - hold_s < route['timeout_s']
                break
        result.update(elapsed_s=state[0], first_reached_at=first,
                      original_timeout_s=route['timeout_s'],
                      maximum_attitude_deg=maximum_attitude, maximum_path_distance_m=maximum_distance,
                      terminal_path_deviation_m=terminal_deviation,
                      final_state=state, waypoint_count=len(route['waypoints']))
        (logger.run_dir / 'acceptance.json').write_text(json.dumps(result, indent=2), encoding='utf-8')
        logger.finish('passed' if result['pass'] else 'failed')
        print(json.dumps(result), flush=True)
        return result
    except BaseException as exc:
        logger.finish('failed', str(exc))
        raise
    finally:
        pilot.close()


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--fixture', type=Path, required=True)
    parser.add_argument('--library', type=Path, required=True)
    parser.add_argument('--no-interrupt', action='store_true')
    parser.add_argument('--timeout', type=float, default=3600)
    parser.add_argument('--name', default='interrupted_turn')
    args = parser.parse_args()
    raise SystemExit(0 if run(args.fixture, args.library, interrupt=not args.no_interrupt,
                             timeout=args.timeout, name=args.name)['pass'] else 1)
