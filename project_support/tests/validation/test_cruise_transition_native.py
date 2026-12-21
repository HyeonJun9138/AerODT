"""Physical cruise bends and the preserved dense KP2A route, with raw evidence."""
import hashlib
import json
import math
from pathlib import Path

import numpy as np
import pytest

from communication.python.native_model_artifacts import artifact_path
from communication.python.native_pilot import NativePilotLibrary, tuning_array
from data.python.aerodt.data.run_logger import RunLogger
from project_support.tests.validation.plot_transition_refinement import metrics

ROOT = Path(__file__).resolve().parents[3]


@pytest.mark.parametrize('fixture,mirror', [
    ('cruise_bends_route', 1), ('cruise_bends_route', -1), ('kp2a_dense_route', 1),
])
def test_front_tilt_cruise_and_return(fixture, mirror):
    route = json.loads((Path(__file__).parent / 'fixtures' / (fixture + '.json')).read_text(encoding='utf-8'))
    if mirror < 0:
        for waypoint in route['waypoints']:
            waypoint[1] *= -1
        route['heading_deg'] *= -1
        route['landing_yaw_deg'] *= -1
    binary = artifact_path('pilot', 'front_tiltrotor_operational')
    pilot = NativePilotLibrary(binary).create(route['waypoints'], route['heading_deg'],
        route['landing_yaw_deg'], tuning_array(route['policy']))
    logger = RunLogger(ROOT / 'data/workspace', 'cruise_transition_native', dict(route,
        fixture=fixture, mirror=mirror, library_sha256=hashlib.sha256(Path(binary).read_bytes()).hexdigest(),
        physics_step_s=.004, observation_step_s=.5))
    rows = []
    previous = 0
    try:
        for _ in range(2400):
            state = pilot.advance(.5)
            observation = pilot.actuator_observation()
            row = {'state': state, 'actuators': observation, 'guidance': pilot.guidance_status()}
            rows.append(row)
            logger.log('observation', 'physical route and actual actuators', data=row)
            index = int(state[14])
            assert previous <= index <= previous + 1, 'Ordered acquisition without skipped waypoints'
            previous = index
            assert all(math.isfinite(value) for value in state)
            assert max(abs(state[8]), abs(state[9])) < 45
            assert observation['mass_kg'] == 1600
            assert len(observation['tilts']) == 2
            for rotor in ('Prop_RL_actuator', 'Prop_RR_actuator'):
                assert observation['rotors'][rotor]['tilt_actual_rad'] == 0
            if state[16]:
                break
        values = np.asarray([row['state'] for row in rows])
        report = metrics(route, rows, values)
        (logger.run_dir / 'metrics.json').write_text(json.dumps(report, indent=2), encoding='utf-8')
        assert report['landed']
        assert report['acquired_indices'] == list(range(len(route['waypoints']) + 1))
        assert report['maximum_tilt_deg'] > 89
        assert report['cruise_level_target_altitude_error_max_m'] < 5
        assert abs(state[3] - route['waypoints'][-1][2]) < .01
        assert math.hypot(*state[4:6]) < .25
        assert report['transition_start']['waypoint'] == 1, 'Tilt begins during climb/transition'
        assert report['transition_start']['height_m'] < -route['waypoints'][1][2] - 20
        if fixture == 'cruise_bends_route':
            assert report['cruise_full_reversals'] == 0
            assert report['cruise_tilt_downward_travel_deg'] < 1
            assert report['cruise_adjacent_segment_deviation_max_m'] < route['waypoints'][2][5]
            assert abs(report['maximum_speed_mps'] - 66.87772) < .25
        else:
            # Some rotor support is needed on the tight Ulsan bends. Returning
            # to upright rotors and then accelerating back into cruise is not.
            approach = next(i for i, row in enumerate(rows) if row['guidance']['reason'] == 'reverse_transition')
            enroute = values[:approach]
            assert min(enroute[enroute[:, 14] >= 2, 10]) > 10, 'Upright rotors before the planned reversal'
            assert report['cruise_reentries_after_reversal'] == 0
            assert report['cruise_adjacent_segment_deviation_max_m'] < route['waypoints'][2][5]
        logger.log('result', 'physical cruise/return acceptance', data=report)
        logger.finish('passed')
    except BaseException as exc:
        logger.finish('failed', str(exc))
        raise
    finally:
        pilot.close()
        print('CRUISE_REGRESSION_RUN=' + str(logger.run_dir))
