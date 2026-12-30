"""The lever of a stick: the share of the thrust the motors give, with nothing between the hand and them."""
import math

import pytest

from communication.python.manual_runtime import ManualRuntime
from communication.python.native_model_artifacts import artifact_path

MODELS = ('kp2a_tiltrotor', 'conventional1600', 'front_tiltrotor_operational', 'joby_tiltrotor', 'amvlab_tiltrotor')


def fly(aircraft, throttle, seconds, **stick):
    for _ in range(round(seconds * 10)):
        state = aircraft.step(throttle, steps=25, **stick)
        assert all(map(math.isfinite, state))
    return state


@pytest.fixture(params=MODELS)
def hovering(request):
    """In the air, its height held, and the thrust that takes."""
    aircraft = ManualRuntime(path=artifact_path('manual', request.param))
    fly(aircraft, .13, 100)
    state = fly(aircraft, .10, 10)
    assert abs(state[6]) < .1 and not state[12]
    yield aircraft, state, aircraft.collective()
    aircraft.close()


def test_the_lever_is_the_thrust(hovering):
    aircraft, state, level = hovering
    aircraft.direct_power(True)
    for lever in (level, .9, .5, 1., .25):
        turning = fly(aircraft, lever, 1.5)[11]
        assert aircraft.collective() == lever
        # Thrust grows with the square of the rotor speed.
        assert turning / state[11] == pytest.approx(math.sqrt(lever / level), rel=.04)


def test_at_the_thrust_that_carries_it_nothing_moves_and_a_little_more_gains_speed(hovering):
    aircraft, state, level = hovering
    aircraft.direct_power(True)
    assert abs(fly(aircraft, level, 5)[6]) < .5
    slow = -fly(aircraft, level + .05, 3)[6]
    assert -fly(aircraft, level + .05, 3)[6] > slow + .5, 'no climb is held for the hand'


def test_none_of_the_lever_stops_the_motors_and_the_aircraft_falls(hovering):
    aircraft, state, level = hovering
    aircraft.direct_power(True)
    falling = fly(aircraft, 0, 3)
    assert aircraft.collective() == 0 and falling[11] < .05 * state[11]
    assert falling[6] > 20, 'nearly the 29 m/s of a free fall'


def test_all_of_it_is_more_than_any_climb_that_was_limited(hovering):
    aircraft, state, level = hovering
    aircraft.direct_power(True)
    assert -fly(aircraft, 1, 6)[6] > 15


@pytest.mark.parametrize('model', MODELS)
def test_on_the_deck_the_rotors_run_up_and_it_leaves_when_the_thrust_carries_it(model):
    aircraft = ManualRuntime(path=artifact_path('manual', model))
    try:
        aircraft.direct_power(True)
        turning, lifted = [], None
        for percent in range(5, 101, 5):
            state = fly(aircraft, percent / 100, 1.5)
            if not state[12]:
                lifted = percent / 100
                break
            assert abs(state[3]) < .02
            turning.append(state[11])
        assert turning == sorted(turning) and turning[0] > 0 and lifted
    finally:
        aircraft.close()


def test_a_command_says_whether_its_lever_is_the_thrust():
    from engine.contracts.pilot_vehicle import PilotVehicleCommand
    said = dict(command_id='c', pilot_id='p', vehicle_id='v', source='manual', sequence=1, issued_at_s=0., expires_at_s=1.,
                throttle=.4, roll=0., pitch=0., yaw=0., flight_mode='multirotor')
    assert 'direct_power' not in PilotVehicleCommand(**said).as_dict()
    direct = PilotVehicleCommand(**said, direct_power=True)
    assert direct.as_dict()['direct_power'] is True and PilotVehicleCommand.from_dict(direct.as_dict()) == direct
    aircraft = ManualRuntime(path=artifact_path('manual', 'kp2a_tiltrotor'))
    try:
        aircraft.apply_pilot_command(direct, steps=25)
        assert aircraft.collective() == .4
        aircraft.fly(PilotVehicleCommand(**said), steps=1)
        assert aircraft.collective() != .4, 'the same number asks for a climb again'
    finally:
        aircraft.close()


def test_the_page_says_it_only_when_it_is_so():
    from communication.web.domains.uam.manual_routes import validate_command
    said = dict(throttle=.4, roll=0, pitch=0, yaw=0, flight_mode='multirotor')
    assert 'direct_power' not in validate_command(said) and 'direct_power' not in validate_command({**said, 'direct_power': 1})
    assert validate_command({**said, 'direct_power': True})['direct_power'] is True
