"""The seats of the SDC twin: a model or a rule set written in Python sits in a C++ run as a C++ one
does, the rules that are handed out are the rules the twin runs, and what a browser test reads in a
Python file is what is calculated with."""
import copy
import gc
import importlib.util
import inspect
import json
import pickle
import random
import weakref
from pathlib import Path

import pytest

from engine.contracts import sdc
from foundation.native import load
from solutions.satellite.mission_simulation import orbit as geometry
from solutions.satellite.mission_simulation import cluster_functions, standin_functions, standin_models
from solutions.satellite.mission_simulation.configuration import default_configuration, epoch_unix_s
from solutions.satellite.verification.runtime.run import SdcRun

ROOT = Path(__file__).resolve().parents[2]
SEATS = ('SatelliteModel', 'CommunicationModel', 'ObservationModel', 'ResourceModel', 'MissionExecutionModel', 'OperatingFunctions')


def view_builder():
    """The made views the rules are compared with the reference on."""
    path = ROOT / 'tests/native_parity/cases/standin_functions.py'
    spec = importlib.util.spec_from_file_location('satellite_view_cases', path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def view_of_a_run():
    run = SdcRun(default_configuration(), 'R')
    while not any(run.holdings[s] for s in run.order):
        run.step()
    return run.view(next(s for s in run.order if run.holdings[s]))


class Suppliers:
    """All six seats in one Python object: it answers what it is told to and keeps what it was asked."""

    pairs = [('SAT-01', 'SAT-02')]

    def __init__(self):
        self.asked = []

    def state(self, satellite_id, time_s, step_s, load_w, battery_soc):
        self.asked.append(('state', satellite_id, time_s, step_s, load_w, battery_soc))
        return {'position_ecef_m': [7e6, 0, 0], 'velocity_ecef_mps': (0, 7500, 0), 'latitude_deg': 0, 'longitude_deg': 0, 'altitude_km': 621.9,
                'sunlit': True, 'battery_soc': .75, 'generation_w': 90}

    def links(self, time_s, satellites):
        self.asked.append(('links', time_s, satellites))
        return [{'id': 'SAT-01|SAT-02', 'a': 'SAT-01', 'b': 'SAT-02', 'kind': 'isl', 'available': True, 'range_km': 800.0, 'delay_ms': 2.67,
                 'loss': 0, 'capacity_mbps': 200}]

    def next_ground_contact_s(self, satellite_id, time_s):
        self.asked.append(('next_ground_contact_s', satellite_id, time_s))
        return time_s + 60

    def scenes(self, time_s, step_s, satellites):
        self.asked.append(('scenes', time_s, step_s, satellites))
        return [{'satellite_id': 'SAT-01', 'target_id': 'TG', 'time_s': time_s, 'latitude_deg': 0.0, 'longitude_deg': 0.0, 'size_mb': 80,
                 'scene': {'content': 'picture', 'file': '위성.png', 'bands': [1, 2]}}]

    def capacity(self, satellite_id):
        return {'storage_mb': 500}

    def analysis_seconds(self, satellite_id, size_mb):
        return size_mb / 2

    def transfer_megabytes(self, link, step_s):
        self.asked.append(('transfer_megabytes', link, step_s))
        return 12.5

    def load_w(self, computing, transmitting):
        return 80 if computing else 35

    def decide(self, view):
        self.asked.append(('decide', view))
        return [{'function': 'planning', 'command': 'drop', 'data_id': 'D-1'}, 'launch', {'command': 'send', 'data_id': 'D-1', 'to': 'SAT-02'}]


def ask(satellite, communication, observation, resource, mission_execution, functions, view, at='SAT-01', time_s=600.0):
    return load('sdc_checks').SeatedRun(satellite, communication, observation, resource, mission_execution, functions).ask(at, time_s, view)


# ---- Python in the seats
def test_a_python_object_takes_every_seat_of_a_native_run():
    supplied, view = Suppliers(), view_of_a_run()
    answers = ask(*[supplied] * 6, view)
    state = answers['state']
    # What was asked need not be said again; the rest is what the model answered.
    assert (state['id'], state['time_s'], state['load_w']) == ('SAT-01', 600.0, 35.0)
    assert (state['position_ecef_m'], state['battery_soc'], state['generation_w']) == ([7e6, 0.0, 0.0], .75, 90)
    assert (answers['contact_s'], answers['pairs'], answers['load_w']) == (660.0, [['SAT-01', 'SAT-02']], 80.0)
    assert (answers['capacity'], answers['analysis_s'], answers['carried_mb']) == ({'storage_mb': 500, 'jobs': 1}, 75.0, 12.5)
    assert answers['scenes'][0]['scene'] == {'content': 'picture', 'file': '위성.png', 'bands': [1, 2]}, 'a supplied scene is kept as it is'
    # The figures a run signs its data with keep the text they were given.
    assert json.dumps([answers['scenes'][0]['size_mb'], answers['links'][0]['capacity_mbps']]) == '[80, 200]'
    # The object is asked with plain values, as engine/contracts/sdc.py says.
    asked = {name: rest for name, *rest in supplied.asked}
    assert asked['state'] == ['SAT-01', 600.0, 5.0, 35.0, .8]
    assert asked['links'] == [600.0, {'SAT-01': state}] and asked['scenes'] == [600.0, 5.0, {'SAT-01': state}]
    assert asked['transfer_megabytes'] == [answers['links'][0], 5.0]
    assert asked['decide'] == [view] and list(asked['decide'][0]) == list(view)
    # A command that is none is told apart by the run, not by the seat, and an unknown function is not attributed.
    assert [command.get('to') for command in answers['commands']] == [None, None, 'SAT-02'] and 'function' not in answers['commands'][0]


def test_a_native_model_and_a_python_one_sit_next_to_each_other():
    config = default_configuration()
    members = geometry.members_of(config['constellation'])
    models = standin_models.build_models(config, members, epoch_unix_s(config))
    assert list(models) == ['satellite', 'communication', 'observation', 'resource', 'mission_execution']
    answers = ask(models['satellite'], Suppliers(), models['observation'], models['resource'], models['mission_execution'], None, view_of_a_run())
    assert answers['state'] == models['satellite'].state('SAT-01', 600.0, 5.0, 35.0, .8)
    assert answers['carried_mb'] == 200 / 8 * 5.0 and answers['commands'] is None, 'no functions were handed in'


def test_what_a_python_model_raises_reaches_the_caller_and_nothing_is_no_model():
    class Broken(Suppliers):
        def capacity(self, satellite_id):
            raise LookupError(f'no figures for {satellite_id}')
    supplied, view = Suppliers(), view_of_a_run()
    with pytest.raises(LookupError, match='no figures for SAT-01'):
        ask(supplied, supplied, supplied, Broken(), supplied, supplied, view)
    with pytest.raises(AttributeError, match='scenes'):
        ask(supplied, supplied, object(), supplied, supplied, supplied, view)
    with pytest.raises(TypeError, match='all five models'):
        ask(supplied, supplied, supplied, None, supplied, supplied, view)
    for seat in SEATS:
        with pytest.raises(TypeError):
            getattr(load('sdc'), seat)()  # the seat itself answers nothing


def test_a_class_derived_from_a_native_one_is_asked_for_its_own_methods():
    class Cautious(cluster_functions.ClusterFunctions):
        """The cluster's rules, but nothing is thrown away."""

        def decide(self, view):
            return [command for command in super().decide(view) if command['command'] != 'drop']

    class Heavy(standin_models.StandInMissionExecutionModel):
        def load_w(self, computing, transmitting):
            return 2 * super().load_w(computing, transmitting)
    config, supplied = default_configuration(), Suppliers()
    view = view_builder().quiet(data=[view_builder().datum('D-1', 'rejected'), view_builder().datum('D-2', 'raw')], routes={})
    plain = ask(*[supplied] * 5, cluster_functions.ClusterFunctions(), view)['commands']
    assert [command['command'] for command in plain] == ['drop', 'analyse']
    models = standin_models.build_models(config, geometry.members_of(config['constellation']), epoch_unix_s(config))
    heavy = Heavy(config['parameters']['mission'], config['parameters']['power'])
    answers = ask(supplied, supplied, supplied, supplied, heavy, Cautious(), view)
    assert [command['command'] for command in answers['commands']] == ['analyse']
    assert answers['load_w'] == 2 * models['mission_execution'].load_w(True, False)
    assert answers['analysis_s'] == models['mission_execution'].analysis_seconds('SAT-01', 150.0), 'what is not replaced is inherited'


def test_a_run_keeps_what_sits_in_its_seats_and_both_go_together():
    supplied = Suppliers()
    run = load('sdc_checks').SeatedRun(*[supplied] * 6)
    assert run.functions is supplied
    gone, asked = weakref.ref(supplied), supplied.asked
    supplied.run = run  # a model that knows its run
    del supplied
    gc.collect()
    assert run.ask('SAT-01', 600.0, view_of_a_run())['load_w'] == 80.0 and asked, 'the run keeps it'
    del run
    gc.collect()
    assert gone() is None, 'and nobody keeps the two of them'


def test_the_stand_ins_answer_to_what_the_contract_names():
    """Every method and attribute of the protocols is there on the C++ class that fills the seat."""
    seated = dict(zip(SEATS, (standin_models.StandInSatelliteModel, standin_models.StandInCommunicationModel, standin_models.StandInObservationModel,
                              standin_models.StandInResourceModel, standin_models.StandInMissionExecutionModel, load('standin_functions').StandInOperatingFunctions)))
    for name, stand_in in seated.items():
        seat = getattr(sdc, name)
        named = [entry for entry, value in vars(seat).items() if inspect.isfunction(value) and not entry.startswith('_')] + list(vars(seat).get('__annotations__', ()))
        assert named and all(hasattr(stand_in, entry) for entry in named), name
        assert issubclass(stand_in, getattr(load('sdc'), name))


# ---- the two copies of the stand-in rules
def test_the_rules_that_are_handed_out_are_the_rules_the_twin_runs():
    native, builder, rng = load('standin_functions'), view_builder(), random.Random(20261224)
    for name in ('KEEP_BELOW_CLOUD', 'COPIES', 'BACKLOG_TO_SHARE', 'SOONER_BY_S'):
        assert getattr(native, name) == getattr(standin_functions, name), name
    seat, asked_for = native.StandInOperatingFunctions(), set()
    for _ in range(1500):
        view = builder.view(rng) if rng.random() < .7 else builder.view(rng, builder.NAMES[:5], builder.STATIONS[:2])
        commands = standin_functions.decide(copy.deepcopy(view))
        assert seat.decide(view) == commands
        asked_for.update((command['function'], command['command']) for command in commands)
    assert asked_for == {('mission_composition', 'send'), ('observation_analysis', 'analyse'), ('storage_placement', 'drop'),
                         ('storage_placement', 'replicate'), ('transmission_control', 'send')}, 'every rule was put to use'


def test_the_twin_runs_the_native_rules():
    run = SdcRun(default_configuration(), 'R')
    assert type(run.functions) is load('standin_functions').StandInOperatingFunctions
    assert all(type(model).__module__.startswith('aerodt_native') for model in run.models.values())


# ---- the geometry's Python face
def test_the_constants_that_are_read_in_the_python_file_are_the_ones_calculated_with():
    native = load('orbit')
    for name in ('MU_M3_S2', 'EARTH_RADIUS_M', 'J2', 'EARTH_RATE_RAD_S', 'LIGHT_M_S', 'GRAZING_HEIGHT_M'):
        assert getattr(geometry, name) == getattr(native, name), name


def test_an_orbit_is_still_a_value():
    orbit = geometry.Orbit(altitude_m=550e3, inclination_rad=.9, raan_rad=.3, phase_rad=.1)
    same = geometry.Orbit(550000, .9, .3, .1)
    assert orbit == same and hash(orbit) == hash(same) and orbit != geometry.Orbit(550e3, .9, .3, .2)
    assert pickle.loads(pickle.dumps(orbit)) == copy.deepcopy(orbit) == orbit
    assert repr(orbit) == 'Orbit(altitude_m=550000.0, inclination_rad=0.9, raan_rad=0.3, phase_rad=0.1)'
    with pytest.raises(AttributeError):
        orbit.altitude_m = 1.0
