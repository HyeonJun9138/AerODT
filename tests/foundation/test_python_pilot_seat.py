"""C++ asks the pilots exactly as the Python engine did: the program's own ones directly, a class derived from them or anybody's
stand-in through its Python methods (communication/python/python_pilot_seat.hpp)."""
import gc
import importlib.util
import itertools
from pathlib import Path
import random
from types import SimpleNamespace
import weakref

import pytest

from engine.contracts.prediction import PredictionWaypoint
from engine.simulation import decision_policy
from engine.simulation.scenario_engine import Phase, Route
from engine.simulation.scenario_state import Aircraft
from foundation.native import load
from solutions.aam.integrated_operations.mission import scenario_pilots
from solutions.aam.integrated_operations.mission.scenario_pilots import ScenarioPilots
from tests.native_parity.pilots_through_cpp import ThroughCpp
from tests.native_parity.plain import turning_point

native = load('pilot_seat_checks')
RULES = decision_policy.defaults()['pilot']
PLACE = (37.5, 127., 100.)


class Derived(ScenarioPilots):
    """Does the same, but C++ cannot know that."""


def cases():
    path = Path(__file__).resolve().parents[1] / 'native_parity/cases/scenario_pilots.py'
    spec = importlib.util.spec_from_file_location('cases_of_scenario_pilots', path)
    module = importlib.util.module_from_spec(spec)
    module.turning_point = turning_point  # worker.py gives it to the cases
    spec.loader.exec_module(module)
    return module


def sample(**more):
    """What a pilot of a test answers: as much as the engine cannot do without."""
    return dict(dict(latitude_deg=37.5, longitude_deg=127., altitude_m=100., heading_deg=0., speed_mps=20., done=False, phase_index=2, phase_elapsed=3.),
                **more)


# ---- whose turn it is ----
def test_python_is_asked_as_soon_as_somebody_changed_a_method(monkeypatch):
    pilots = ScenarioPilots(None, workers=1, policy=RULES)

    def asks_python():
        return native.PilotCaller(pilots).is_python

    assert not asks_python()
    for name in ('advance', 'traffic_commands', 'departure_traffic'):
        setattr(pilots, name, lambda *a, **k: None)
        assert asks_python()
        delattr(pilots, name)
        assert not asks_python()
        with monkeypatch.context() as patch:
            patch.setattr(ScenarioPilots, name, lambda self, *a, **k: None)
            assert asks_python()
        assert not asks_python()
    pilots.note = 'an attribute that is no method changes nothing'
    assert not asks_python()
    assert native.PilotCaller(Derived(None, workers=1)).is_python


def test_rules_changed_in_place_reach_the_fleet_behind():
    route = SimpleNamespace(phases=[SimpleNamespace(stage='climb', points=[(37.5, 127., 20.), (37.5, 127., 300.)], speed_mps=12.),
                                    SimpleNamespace(stage='descent', points=[(37.5, 127., 300.), (37.55, 127., 20.)], speed_mps=20.)], descent_index=1)
    pilots = ScenarioPilots(None, workers=1, policy=dict(RULES))
    before = native.PilotCaller(pilots).estimate_to_entry(route, 0.)
    pilots.policy['climb_rate_mps'] = 1.5
    after = native.PilotCaller(pilots).estimate_to_entry(route, 0.)
    assert after > before and after == ScenarioPilots(None, workers=1, policy=dict(RULES, climb_rate_mps=1.5)).estimate_to_entry(route, 0.)


def test_stand_ins_may_have_as_little_as_they_need():
    for nobody in (None, False, 0):
        assert native.PilotCaller(nobody).empty
    names = ('submit', 'submit_many', 'departure_traffic', 'separation_candidates', 'set_traffic', 'traffic_commands', 'estimate_to_entry',
             'estimate_many', 'cached_entry_estimate', 'prepare_entry_estimate', 'remaining_route_estimate', 'arrival_request_decision',
             'set_landing_yaw', 'replace_arrival')
    for bare in (object(), SimpleNamespace()):
        assert native.PilotCaller(bare).abilities() == dict.fromkeys(names, False)
    for name in names:
        assert native.PilotCaller(SimpleNamespace(**{name: print})).abilities() == dict(dict.fromkeys(names, False), **{name: True})
    assert all(native.PilotCaller(kind(None, workers=1)).abilities().values() for kind in (ScenarioPilots, Derived))
    without = native.PilotCaller(SimpleNamespace(submit=None, library=SimpleNamespace(arrival_reassignment_capable=True)))
    assert not without.abilities()['submit'] and without.can_replace_arrival('A')
    assert not native.PilotCaller(SimpleNamespace()).can_replace_arrival('A') and native.PilotCaller(SimpleNamespace()).plan_of('A') is None
    native.PilotCaller(SimpleNamespace()).set_departure_weather(None, [])
    with pytest.raises(ValueError, match='네이티브 비행 엔진이 필요합니다'):
        weather = dict(version=1, temperature_c=4., pressure_hpa=1009., wind_north_mps=3., wind_east_mps=-4., rain_mm_h=2., snow_water_mm_h=0.)
        native.PilotCaller(SimpleNamespace()).set_departure_weather(weather, [])


# ---- the same answers ----
@pytest.mark.parametrize('kind', [ScenarioPilots, Derived])
def test_a_cpp_caller_flies_and_decides_the_same(kind, monkeypatch):
    made, looked = cases(), 0
    for case in itertools.islice(made.cases(random.Random(41), 0), 260):
        if case['kind'] not in ('seat', 'ask', 'traffic', 'departure', 'separation') or case.get('seat') == 'sensor':
            continue
        if any(name == 'estimate_many' and len(given[0]) > 1000 for name, *given in case.get('steps', ())):
            continue  # more than are kept: the engine asks for each of them again
        if any('phase' not in row for rows in case['rows'] for row in rows) if case['kind'] == 'traffic' else False:
            continue  # the rows of an engine are complete
        expected = made.run(case)
        if any(defect in repr(expected) for defect in ('KeyError', 'ZeroDivisionError')):
            continue  # ends the tick for C++ and not only the flight
        with monkeypatch.context() as patch:
            patch.setattr(scenario_pilots, 'ScenarioPilots', lambda *given, **more: ThroughCpp(kind(*given, **more)))
            assert repr(made.run(case)) == repr(expected)
        looked += 1
    assert looked > 90


# ---- the steps of a tick ----
def test_several_aircraft_go_to_python_together_and_all_of_them_before_the_first_answer():
    told = []

    class Later:
        def __init__(self, name):
            self.name = name

        def result(self):
            told.append(self.name)
            return sample(altitude_m=float(self.name[1:]))

    def submit_many(steps):
        told.append(list(steps))
        return [Later(name) for name, _, _ in steps]

    for workers, sizes in ((3, [2, 2, 2, 1]), (None, [7]), (0, [7]), (9, [1] * 7)):
        told.clear()
        caller = native.PilotCaller(SimpleNamespace(submit=print, submit_many=submit_many, workers=workers))
        answers = caller.submit_many([(f'A{number}', .2, PLACE if number % 2 else None) for number in range(7)])
        assert not told and not any(answer.done() for answer in answers)
        assert [answer.result()['altitude_m'] for answer in answers] == [0., 1., 2., 3., 4., 5., 6.]
        assert [len(steps) for steps in told[:len(sizes)]] == sizes and told[len(sizes):] == [f'A{number}' for number in range(7)]
        assert told[0][0] == ('A0', .2, None) and [step for steps in told[:len(sizes)] for step in steps][1] == ('A1', .2, PLACE)
        assert caller.collect() == []


def test_a_pilot_that_takes_one_at_a_time_gets_each_as_it_comes():
    told = []

    def submit(name, seconds, hold):
        told.append((name, seconds, hold))
        return SimpleNamespace(result=lambda: sample(altitude_m=seconds))

    caller = native.PilotCaller(SimpleNamespace(submit=submit))
    first = caller.submit('A', .2, None)
    assert told == [('A', .2, None)]
    second = caller.submit('B', .4, PLACE)
    assert told == [('A', .2, None), ('B', .4, PLACE)] and (second.result()['altitude_m'], first.result()['altitude_m']) == (.4, .2)


def test_what_ends_one_flight_is_an_answer_and_what_does_not_ends_the_tick():
    def later(error):
        def result():
            if error is not None:
                raise error
            return sample()
        return SimpleNamespace(result=result)

    outcome = {'A': None, 'B': ValueError('no way'), 'C': RuntimeError('broken'), 'D': OSError('gone'), 'E': None}
    caller = native.PilotCaller(SimpleNamespace(submit_many=lambda steps: [later(outcome[name]) for name, _, _ in steps], workers=2))
    steps = [(name, .2, None) for name in outcome]
    caller.submit_many(steps)
    answers = caller.collect()
    assert [answer if isinstance(answer, tuple) else 'flies' for answer in answers] == [
        'flies', ('invalid', 'no way'), ('runtime', 'broken'), ('runtime', 'gone'), 'flies']

    outcome['C'] = KeyError('a defect')
    caller.submit_many(steps)
    with pytest.raises(KeyError, match='a defect'):
        caller.collect()
    assert caller.collect() == []  # nobody gets the answer of another tick

    def refuse(steps):
        if steps[0][0] == 'C':
            raise ValueError('too many')
        return [later(None) for _ in steps]

    caller = native.PilotCaller(SimpleNamespace(submit_many=refuse, workers=2))
    caller.submit_many(steps)
    assert [answer if isinstance(answer, tuple) else 'flies' for answer in caller.collect()] == [
        'flies', 'flies', ('invalid', 'too many'), ('invalid', 'too many'), 'flies']
    caller = native.PilotCaller(SimpleNamespace(advance=refuse_one))
    with pytest.raises(RuntimeError, match='nothing left'):
        caller.advance('A', .2)


def refuse_one(aircraft_id, seconds, hold):
    raise OSError('nothing left')


def test_an_answer_of_a_test_pilot_may_be_short():
    caller = native.PilotCaller(SimpleNamespace(advance=lambda *step: None))
    assert caller.advance('A', .2)['done'] is False
    caller = native.PilotCaller(SimpleNamespace(advance=lambda *step: sample(done=True)))
    answer = caller.advance('A', .2, PLACE)
    assert answer['done'] is True and answer['altitude_m'] == 100.


# ---- what Python gets to see ----
def test_python_pilots_are_told_what_the_engine_always_told_them():
    told = {}

    def remember(name, answer):
        def call(*given, **more):
            told[name] = given, more
            return answer
        return call

    row = dict(aircraft_id='A', latitude_deg=37.5, longitude_deg=127., altitude_m=300., heading_deg=10., speed_mps=30., phase='cruise',
               climb_mps=.5, right_room_m=80., right_offset_m=2., resume_target=PLACE, route_phase='cruise', destination='V2', arrival_fato='F1',
               sequence=3, requested_s=100., approach_started_s=None, final_authorized_s=None, terminal_arrival_active=False,
               psu_holding_assigned=False, ground_speed_mps=29., north_mps=28., east_mps=5.)
    parked = dict(aircraft_id='B', latitude_deg=37.6, longitude_deg=127.1, altitude_m=20., airborne=False)
    waiting = dict(aircraft_id='A', latitude_deg=37.5, longitude_deg=127., altitude_m=300., airborne=True, speed_mps=3., heading_deg=20.,
                   instruction={'traffic_id': 'B'}, guidance={'landing_yaw_mutable': True}, separation_target=PLACE)
    departing = dict(aircraft_id='C', flight_id='F7', position=PLACE, climb_end=(37.51, 127., 300.), inbound=False, holding=False)
    away, home = (Route(name, [Phase('takeoff', '', [PLACE, (37.5, 127., 200.)], 40., 2.5), Phase('climb', '', [(37.5, 127., 200.), (37.51, 127., 300.)], 60., 30.),
                               Phase('descent', '', [(37.51, 127., 300.), (37.52, 127., 90.)], 60., 10.), Phase('landing', '', [(37.52, 127., 90.), (37.52, 127., 20.)], 50., 1.2)],
                        {}, {}) for name in ('away', 'home'))
    outbound = dict(takeoff_index=0, departure_heading=10.)
    landing = dict(aircraft_id='D', flight_id='F8', position=PLACE, climb_end=None, inbound=True, holding=False, approach=[PLACE, (37.52, 127., 90.)],
                   approach_heading=None, bay_velocity=None, outbound=away, **outbound, vacating=True, entry_spacing_s=150.,
                   climb=[PLACE, (37.5, 127., 200.), (37.51, 127., 300.)])
    crossing = dict(aircraft_id='E', flight_id='F9', position=PLACE, climb_end=None, inbound=False, holding=False, same_origin=False, same_fato=True,
                    departure_route=away, **outbound, entry_spacing_s=150., shared_entry=True, route=home, first_index=1, heading=90., segment_index=0,
                    velocity=(1., 2., -3.), tilt_deg=None)
    readback = dict(fato='F1', order=2, reported_s=12., expected_wait_s=30., touchdown_soc_pct=40., reserve_soc_pct=30., critical_soc_pct=20.,
                    level='reserve', reason='', reserve_hold_budget_s=5., critical_hold_budget_s=9.)
    pilots = SimpleNamespace(
        traffic_commands=remember('traffic', {'A': {'action': 'slow', 'speed_factor': .7, 'traffic_id': 'B', 'observed_s': 12.}, 'B': {'arrival_readback': readback}}),
        separation_candidates=remember('candidates', [PLACE, (1., 2., 3.)]), separation_clear=remember('clear', 1),
        departure_traffic=remember('departure', [dict(flight_id='F7', aircraft_id='C', operation='departure', reason='climb_merge')]),
        arrival_request_decision=remember('asks', dict(due=True, lead_s=180., remaining_s=170., reason='lead_time', owner='pilot')),
        set_traffic=remember('intent', None), set_landing_yaw=remember('yaw', None), estimate_many=remember('many', None),
        remaining_route_estimate=remember('remaining', 61), prepare_entry_estimate=remember('prepare', True), start=remember('start', None))
    caller = native.PilotCaller(pilots)
    assert caller.traffic_commands([row], RULES, 12.) == {'A': {'action': 'slow', 'speed_factor': .7, 'traffic_id': 'B', 'observed_s': 12.},
                                                          'B': {'arrival_readback': readback}}
    (rows, rules, now_s), _ = told['traffic']
    assert dict(rules) == RULES and now_s == 12.
    assert {name: value for name, value in rows[0].items() if name in row} == row and set(row) <= set(rows[0])
    assert caller.separation_candidates(waiting, [parked, waiting], RULES) == [PLACE, (1., 2., 3.)]
    own, rows, _ = told['candidates'][0]
    assert own is rows[1] and own['guidance']['landing_yaw_mutable'] is True and own['separation_target'] == PLACE
    assert (own['instruction']['traffic_id'], rows[0]['airborne'], rows[0]['aircraft_id']) == ('B', False, 'B')
    assert caller.separation_clear(waiting, PLACE, [parked, waiting], RULES) is True and told['clear'][0][1] == PLACE
    assert caller.departure_traffic(PLACE, (37.51, 127., 300.), [departing, landing, crossing], RULES) == [
        dict(flight_id='F7', aircraft_id='C', operation='departure', reason='climb_merge')]
    start, end, seen = told['departure'][0][:3]
    assert (start, end, seen[0]) == (PLACE, (37.51, 127., 300.), departing)
    assert [list(row) for row in seen] == [list(departing), list(landing), list(crossing)]
    for row, given in zip(seen, (departing, landing, crossing)):
        for name, value in given.items():
            assert row[name] is value if isinstance(value, Route) else row[name] == value, name
    asked = dict(remaining_s=170., phase_index=2, descent_index=4, near_entry=False)
    assert caller.arrival_request_decision(**asked) == dict(due=True, lead_s=180., remaining_s=170., reason='lead_time', owner='pilot')
    assert told['asks'] == ((), asked)
    caller.set_traffic('A', {'right_m': 20., 'speed_factor': .7})
    assert told['intent'] == (('A', {'right_m': 20., 'speed_factor': .7}), {}) and caller.set_landing_yaw('A', 90.) is False
    aircraft = Aircraft(dict(aircraft_id='A', seats=4, type_id='t', home='VP001', stand='G1', flights=[]))
    caller.set_traffic('A', aircraft.instruction)  # nothing said yet, in a record of C++
    assert told['intent'][0] == ('A', {'right_m': 0., 'speed_factor': 1.})
    pilots.library = SimpleNamespace(terminal_guidance_capable=False)
    told.pop('yaw')
    assert caller.set_landing_yaw('A', 90.) is False and 'yaw' not in told
    route = scenario_route()
    caller.estimate_many([(route, 10.), (route, None)], lambda done, total: None)
    (requests,), more = told['many']
    assert [(one is route, heading) for one, heading in requests] == [(True, 10.), (True, None)] and callable(more['on_progress'])
    caller.estimate_many([])
    assert told['many'] == (([],), {'on_progress': None})
    assert caller.remaining_route_estimate(route, policy=RULES, first_index=1, position=PLACE, velocity=(1., 2., 3.), heading=5., tilt_deg=80.) == 61.
    (one,), more = told['remaining']
    assert one is route and dict(more.pop('policy')) == RULES and more == dict(
        first_index=1, segment_index=0, position=PLACE, velocity=(1., 2., 3.), heading=5., tilt_deg=80., end_index=None)
    assert caller.prepare_entry_estimate(route, 10.) is True and told['prepare'][0][0] is route
    caller.start('A', route, None)
    assert told['start'][0][0] == 'A' and told['start'][0][1] is route and told['start'][0][2] is None


def scenario_route():
    from engine.simulation.scenario_engine import Phase, Route
    return Route('route', [Phase('cruise', 'cruise', [(37.5, 127., 300.), (37.55, 127., 300.)], 100., 50.),
                           Phase('land', 'land', [(37.55, 127., 300.), (37.55, 127., 20.)], 100., 2.)], {}, {}, None)


def test_a_flight_shows_the_plan_a_prediction_needs():
    legs = [PredictionWaypoint((37.5, 127., 20.), PLACE, 4., 'climb'), PredictionWaypoint(PLACE, (37.55, 127., 100.), 50., 'cruise')]
    flying = SimpleNamespace(prediction_points=legs, prediction_policy=dict(RULES, max_speed_mps=41.))
    plan = native.PilotCaller(SimpleNamespace(flights={'A': flying})).plan_of('A')
    assert plan['max_speed_mps'] == 41. and dict(plan['policy']) == dict(RULES, max_speed_mps=41.) and list(plan['legs']) == legs
    assert native.PilotCaller(SimpleNamespace(flights={'A': flying})).plan_of('B') is None


def test_errors_of_python_pass_through_the_caller_unchanged():
    class Refused(ValueError):
        pass

    for wrong in (Refused, OSError, AssertionError, KeyboardInterrupt):
        def fail(*arguments, wrong=wrong, **more):
            raise wrong('not today')
        caller = native.PilotCaller(SimpleNamespace(start=fail, set_landing_yaw=fail, traffic_commands=fail, estimate_to_entry=fail))
        for ask in (lambda: caller.start('A', scenario_route(), 0.), lambda: caller.set_landing_yaw('A', 0.),
                    lambda: caller.traffic_commands([], RULES, 0.), lambda: caller.estimate_to_entry(scenario_route(), 0.)):
            with pytest.raises(wrong, match='not today'):
                ask()


def test_an_adapter_neither_keeps_nor_loses_its_python_object():
    class Told(SimpleNamespace):
        def finish(self, *arguments):
            self.heard = arguments

    given = Told()
    gone = weakref.ref(given)
    caller = native.PilotCaller(given)
    assert caller.given is given
    given.caller = caller  # a stand-in that knows who asks it
    del given
    gc.collect()
    caller.finish('A')
    assert caller.given.heard == ('A',)
    del caller
    gc.collect()
    assert gone() is None
