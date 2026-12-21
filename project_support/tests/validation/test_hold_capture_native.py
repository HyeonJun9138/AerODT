"""Regression for observed 1600 kg aircraft rocking around a fixed PSU hold."""
import math
from pathlib import Path

import pytest

from communication.python.native_model_artifacts import artifact_path
from communication.python.native_pilot import NativePilotLibrary
from data.python.aerodt.data.run_logger import RunLogger
from project_support.tests.validation.probe_hold_capture import run


@pytest.mark.parametrize('model', ['front_tiltrotor_operational','conventional1600'])
@pytest.mark.parametrize('heading', [0.,45.,-135.])
def test_fixed_hold_damps_velocity_then_retargets_and_resumes(model,heading):
    result=run(Path(artifact_path('pilot',model)),heading,'holding_capture_regression')
    assert result['pass'],result
    assert result['landed']
    for name in ('first','retarget'):
        assert result[name]['settling_s']<=60
        assert result[name]['last_30s_maximum_error_m']<1
        assert result[name]['last_30s_maximum_speed_mps']<.25
        assert result[name]['maximum_vertical_error_m']<1


def test_kp2a_brakes_into_assigned_bay_without_flying_back():
    model = artifact_path('pilot', 'front_tiltrotor_operational')
    result = run(model, heading=45., name='kp2a_planned_hold', lead_m=160.)
    assert result['landed']
    for stage in ('first', 'retarget'):
        assert result[stage]['last_30s_maximum_error_m'] < 1.
        assert result[stage]['last_30s_maximum_speed_mps'] < .25
        assert result[stage]['overshoot_m'] < 1.
        assert result[stage]['backward_speed_mps'] < .25


@pytest.mark.parametrize('lower_bay_m', [0., 40.])
def test_kp2a_cruise_hold_brakes_on_wing_then_resumes_and_lands(lower_bay_m):
    waypoints = [[0, 0, -80, 2, 0, 2], [1500, 0, -280, 47, 1, 150],
                 [8000, 0, -280, 60, 1, 150], [9500, 200, -50, 10, 0, 30],
                 [9500, 200, 0, 1.5, 0, 2]]
    library = NativePilotLibrary(artifact_path('pilot', 'front_tiltrotor_operational'))
    pilot = library.create(waypoints, 0., 0.)
    workspace = Path(__file__).resolve().parents[3] / 'data/workspace'
    log = RunLogger(workspace, 'kp2a_cruise_hold', {
        'waypoints': waypoints, 'physics_step_s': .004, 'lower_bay_m': lower_bay_m})
    fix = None
    started = released = False
    rotor_capture = False
    fast_tilts = []
    settled_s = 0.
    try:
        for _ in range(2400):
            state = pilot.advance(.5, fix)
            speed = math.hypot(*state[4:6])
            actuators = pilot.actuator_observation()
            log.log('observation', 'Cruise, assigned hold and arrival', data={
                'state': state, 'actuators': actuators,
                'guidance': pilot.guidance_status(), 'hold_target': fix})
            if not started and state[14] == 2 and speed > 50 and state[10] > 89:
                entry_down = state[3]
                fix = (state[1] + 2200., state[2] + 80., entry_down + lower_bay_m)
                started = True
            elif fix is not None:
                assert state[14] == 2
                if speed > 40:
                    fast_tilts.append(state[10])
                # Both hinges must have reversed, even if one leads the other.
                hinges = actuators['tilts'].values()
                rotor_capture |= speed <= 8 and all(abs(math.degrees(h['actual_rad'])) < 1 for h in hinges)
                if not rotor_capture:
                    assert state[3] - entry_down < 1, 'lost entry altitude during reversal to a lower bay'
                settled = math.dist(state[1:4], fix) < 1 and speed < .25 and state[10] < 1
                settled_s = settled_s + .5 if settled else 0.
                if settled_s >= 10:
                    released, fix = True, None
            if state[16]:
                break
        assert started and rotor_capture and released and state[13] and state[16]
        assert fast_tilts and min(fast_tilts) > 75, 'High-speed hold dumped wing tilt before braking'
        log.finish('passed')
    except BaseException as exc:
        log.finish('failed', str(exc))
        raise
    finally:
        pilot.close()
        print('CRUISE_HOLD_RUN=' + str(log.run_dir))
