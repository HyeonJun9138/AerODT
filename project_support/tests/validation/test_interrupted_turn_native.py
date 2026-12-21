"""A clearance interruption must not strand an ordered rounded waypoint."""
import json
from pathlib import Path

import pytest

from communication.python.native_model_artifacts import artifact_path
from project_support.tests.validation.probe_interrupted_turn import run


@pytest.mark.parametrize('mirror', [1, -1])
def test_missed_rounded_turn_recaptures_and_lands(tmp_path, mirror):
    source = Path(__file__).parent / 'fixtures' / 'kp2a_interrupted_turn.json'
    route = json.loads(source.read_text(encoding='utf-8'))
    for waypoint in route['waypoints']:
        waypoint[1] *= mirror
    route['hold_target_ned'][1] *= mirror
    route['heading_deg'] *= mirror
    route['landing_yaw_deg'] *= mirror
    route['mirror'] = mirror
    fixture = tmp_path / source.name
    fixture.write_text(json.dumps(route), encoding='utf-8')
    hold_s = route['hold_release_s'] - route['hold_start_s']
    result = run(fixture, Path(artifact_path('pilot', 'front_tiltrotor_operational')),
                 timeout=route['timeout_s'] + hold_s,
                 name='interrupted_turn_regression')
    assert result['pass'], result
    assert list(map(int, result['first_reached_at'])) == list(range(len(route['waypoints']) + 1))
    assert result['elapsed_s'] - hold_s < route['timeout_s']
    assert result['maximum_attitude_deg'] < 45
    state = result['final_state']
    assert state[13] and state[16]
    assert abs(state[3] - route['waypoints'][-1][2]) < .01
    assert abs(state[4]) < .25 and abs(state[5]) < .25
    assert result['terminal_path_deviation_m'] < 150, 'Terminal turn left the published approach'
