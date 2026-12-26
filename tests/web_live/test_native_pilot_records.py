"""The answer of a pilot and what is known of an aircraft are C++ records now. Python reads and writes them like the dicts they were."""
from copy import copy, deepcopy
import json

import pytest

from engine.contracts.pilot_vehicle import GuidanceStatus, Telemetry
from foundation.native import load

native = load('pilot_vehicle')
ACTUATORS = {'schema_version': 1, 'package_id': 'made', 'rotors': {'F1': {'thrust_n': 4000., 'speed_radps': 80.5}}, 'tilts': {}, 'surfaces': {}}
GUIDANCE = {'available': True, 'reason': 'route_tracking', 'waypoint_index': 3, 'landing_yaw_mutable': True}
# In the order the pilots of the program answer.
SAMPLE = {'latitude_deg': 37.51, 'longitude_deg': 127.07, 'altitude_m': 312.25, 'heading_deg': 360., 'pitch_deg': -2.5, 'roll_deg': .5, 'tilt_deg': 90.,
          'climb_mps': -.25, 'ground_speed_mps': 61., 'velocity_ned_mps': (60., -11., .25), 'route_target_index': 9, 'control_surface_deg': (1., -1., 0., 2.5),
          'actuator_observation': ACTUATORS, 'rotor_radps': 81., 'speed_mps': 61.1, 'grounded': False, 'north_mps': 60., 'east_mps': -11.,
          'segment_index': 0, 'phase_index': 4, 'phase_elapsed': 12.5, 'done': False, 'physics_time_s': 380.02, 'guidance': GUIDANCE}
NEEDED = ('latitude_deg', 'longitude_deg', 'altitude_m', 'heading_deg', 'speed_mps', 'phase_index', 'phase_elapsed', 'done')
SHORT = {name: SAMPLE[name] for name in NEEDED}


def kinds(record):
    return {name: type(value) for name, value in record.items() if name != 'guidance'}


def test_the_answer_of_a_pilot_arrives_as_it_was_given():
    assert native.copy_sample(SAMPLE) == SAMPLE and list(native.copy_sample(SAMPLE)) == list(SAMPLE)
    assert kinds(native.copy_sample(SAMPLE)) == kinds(SAMPLE)
    before_the_first_tick = dict(SAMPLE, control_surface_deg=None, actuator_observation=None, heading_deg=None)
    assert native.copy_sample(before_the_first_tick) == before_the_first_tick
    unknown = {'available': False, 'reason': 'unsupported', 'waypoint_index': None, 'landing_yaw_mutable': None}
    assert native.copy_sample(dict(SAMPLE, guidance=unknown))['guidance'] == unknown


def test_a_short_answer_leaves_the_rest_open_but_not_what_the_engine_needs():
    # The answer of a pilot has every name, a dict given in its place the names it came with.
    assert dict(native.telemetry_of_sample(SHORT)) == native.copy_sample(SHORT) and dict(Telemetry(SHORT)) == SHORT
    assert {name for name, value in native.copy_sample(SHORT).items() if value is None} == set(SAMPLE)-set(NEEDED)
    for name in NEEDED:
        with pytest.raises(KeyError, match=name):
            native.copy_sample({key: value for key, value in SHORT.items() if key != name})


def test_the_telemetry_has_every_member_of_the_sample():
    telemetry = native.telemetry_of_sample(SAMPLE)
    assert dict(telemetry) == SAMPLE and list(telemetry) == list(SAMPLE) and kinds(telemetry) == kinds(SAMPLE)
    assert Telemetry(SAMPLE) == telemetry == SAMPLE and dict(telemetry, aircraft_id='A1')['aircraft_id'] == 'A1'


def test_an_aircraft_on_the_ground_knows_nothing_and_a_cockpit_reports_some():
    telemetry = Telemetry()
    assert not telemetry and dict(telemetry) == {} and telemetry.get('segment_index', 0) == 0 and telemetry.get('guidance') is None
    telemetry['velocity_ned_mps'] = [1, 2., -3]
    telemetry['roll_deg'] = -8
    telemetry['control_surface_deg'] = (0, 1, 2, 3)
    assert dict(telemetry) == {'roll_deg': -8., 'velocity_ned_mps': (1., 2., -3.), 'control_surface_deg': (0., 1., 2., 3.)}
    assert type(telemetry['velocity_ned_mps']) is tuple and 'route_target_index' not in telemetry
    telemetry['velocity_ned_mps'] = None
    del telemetry['roll_deg']
    assert list(telemetry) == ['control_surface_deg'] and telemetry.get('tilt_deg', float('inf')) == float('inf')
    for name, value in (('velocity_ned_mps', (1., 2.)), ('roll_deg', 'level')):
        with pytest.raises((TypeError, ValueError, RuntimeError)):
            telemetry[name] = value
    with pytest.raises(KeyError):
        telemetry['rol_deg'] = 1.


def test_the_guidance_inside_is_live_and_the_next_one_does_not_change_it():
    telemetry = Telemetry(SAMPLE)
    earlier, deeper, kept = copy(telemetry), deepcopy(telemetry), telemetry['guidance']
    telemetry['guidance']['reason'] = 'vertical_landing'
    telemetry['guidance']['landing_yaw_mutable'] = False
    changed = dict(GUIDANCE, reason='vertical_landing', landing_yaw_mutable=False)
    # A copy holds the same one, as with a dict in a dict; a deep copy has its own.
    assert telemetry['guidance'] is kept and earlier['guidance'] is kept and kept == changed and deeper == SAMPLE
    telemetry['guidance'] = {'landing_yaw_mutable': False}
    assert telemetry['guidance'].get('landing_yaw_mutable') is False and telemetry['guidance']['available'] is False
    telemetry['guidance'] = None
    assert 'guidance' not in telemetry and kept == changed and earlier['guidance'] is kept
    assert GuidanceStatus(GUIDANCE) == GUIDANCE and dict(GuidanceStatus()) == {'available': False, 'reason': '', 'waypoint_index': None, 'landing_yaw_mutable': None}


def test_the_measurements_of_the_actuators_are_one_object():
    telemetry = Telemetry(SAMPLE)
    assert telemetry['actuator_observation'] is telemetry['actuator_observation'] == ACTUATORS
    read = native.telemetry_of_sample(SAMPLE)
    assert read['actuator_observation'] == ACTUATORS and read['actuator_observation'] is read['actuator_observation']
    # As the flight model writes it, until somebody looks.
    read['actuator_observation'] = json.dumps(ACTUATORS)
    assert read['actuator_observation'] == ACTUATORS
