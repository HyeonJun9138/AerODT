"""Records of the day that are one object in two places, and records replaced while somebody keeps the old one.

Nothing else notices when one of these goes wrong: with a hold, a hand-flown seat, an instruction and a telemetry sample held as
places in the aircraft instead of objects of their own, the other tests of the engine give the same results and ten minutes of the
physical day are the same to the last bit.
"""
import copy
from collections import UserDict, UserList
from types import SimpleNamespace

import pytest

from data.simulation.operations_records import OperationsHistory
from engine.simulation import manual_takeover
from engine.simulation.scenario_engine import Phase, Route, ScenarioEngine
from tests.web_live.test_manual_holding_bay import busy_pad, flying
from tests.web_live.test_scenario_engine import NETWORK, VERTIPORTS, engine_of, row, run_to, schedule_of


def held_by_hand():
    engine = engine_of(row('F1', 'A1', 'VP1', 'VP2', '06:30:00'))
    aircraft = flying(engine)
    busy_pad(engine, aircraft)
    assert manual_takeover.request_hold(engine, 'A1')['state'] == 'holding'
    return engine, aircraft


def test_the_other_arrivals_look_at_the_hold_of_the_aircraft_itself():
    engine, aircraft = held_by_hand()
    entry = engine._holds['VP2']['A1']
    assert entry is aircraft.hold
    # The aircraft stops where it is (approach_separation_stopped): the next one must not be sent there.
    free, _ = engine._holding_fix('VP2', (37.56, 127.06, 300.))
    aircraft.hold['fix'] = free
    assert entry['fix'] == free
    assert engine._holding_fix('VP2', (37.56, 127.06, 300.))[0] != free


def test_a_hold_that_somebody_keeps_stays_what_it_was():
    engine, aircraft = held_by_hand()
    kept, then = aircraft.hold, dict(aircraft.hold)
    aircraft.hold = None
    assert dict(kept) == then
    aircraft.hold = {'fix': (37., 127., 100.), 'slot': None, 'entered_s': 1.}
    assert aircraft.hold is not kept and dict(kept) == then


def test_the_permit_shows_the_bay_as_it_was_assigned():
    engine, aircraft = held_by_hand()
    reservation = engine.psu.waiting.reservations['F1']
    shown = aircraft.clearance.holding_assignment
    assert shown == reservation and shown is not reservation
    before = shown['state']
    reservation['state'] = 'ready_check' if before != 'ready_check' else 'holding'
    assert shown['state'] == before


def test_the_next_pilot_of_an_aircraft_gets_a_seat_of_its_own():
    # ScenarioSession.prediction_input asks `cache['owner'] is not aircraft.external` to start its reference again.
    engine = engine_of(row('F1', 'A1', 'VP1', 'VP2', '06:30:00'))
    aircraft = engine.aircraft['A1']
    manual_takeover.hand_over(engine, 'A1')
    first, then = aircraft.external, dict(aircraft.external)
    manual_takeover.release(engine, 'A1')
    assert dict(first) == then
    manual_takeover.hand_over(engine, 'A1')
    assert aircraft.external is not first


def test_what_a_seat_collects_stays_in_it():
    engine = engine_of(row('F1', 'A1', 'VP1', 'VP2', '06:30:00'))
    manual_takeover.hand_over(engine, 'A1')
    seat = engine.aircraft['A1'].external
    seat.setdefault('communications', []).append({'kind': 'takeoff'})
    seat.setdefault('reports', {})['report_airborne'] = 5.
    seat['violations'].append({'kind': 'pad', 'time_s': 1.})
    shown = seat['violations'][-1]
    seat['violations'][-1]['time_s'] = 7.
    again = engine.aircraft['A1'].external
    assert [dict(entry) for entry in again['communications']] == [{'kind': 'takeoff'}]
    assert dict(again['reports']) == {'report_airborne': 5.}
    assert again['violations'][-1]['time_s'] == shown['time_s'] == 7.


def test_a_changed_landing_order_is_recorded_while_the_advice_stays_the_same():
    engine = engine_of(row('F1', 'A1', 'VP1', 'VP2', '06:30:00'))
    aircraft, order = flying(engine), [3]

    def commands(rows, policy, now):
        return {'A1': {'action': 'yield', 'traffic_id': 'B1', 'reason': 'x',
                       'traffic_order': {'fato': 'F2', 'own_order': order[0], 'other_order': 1}}}
    engine.pilots = SimpleNamespace(traffic_commands=commands, close=lambda: None)

    def advisories():
        return [event['traffic_order']['own_order'] for event in engine.events if event['kind'] == 'traffic_advisory']
    engine._refresh_predictions(engine.time_s)
    engine._refresh_predictions(engine.time_s)
    assert advisories() == [3]
    order[0] = 2
    engine._refresh_predictions(engine.time_s)
    assert advisories() == [3, 2]
    assert aircraft.instruction['traffic_order']['own_order'] == 2


def test_the_history_of_a_day_has_every_event_once():
    engine, history = engine_of(row('F1', 'A1', 'VP1', 'VP2', '06:30:00')), OperationsHistory()
    for _ in range(12):
        run_to(engine, engine.time_s + 60)
        history.observe(engine.events)
    numbers = [event['event_sequence'] for event in history.events]
    assert len(numbers) > 5 and numbers == list(range(1, len(engine.events) + 1))
    assert engine.events[-1] is engine.events[-1]


def test_a_route_that_cannot_be_read_is_noted_in_the_schedule_that_was_given():
    # console.py makes the engine from its own dict and then asks engine.route(flight) with its own flight.
    schedule = schedule_of(row('F1', 'A1', 'VP1', 'VP2', '06:30:00'))
    flight = schedule['flights'][0]
    flight['route_path'], before = ['여의도 F1', 'nowhere', '성수 F2'], schedule['problem_count']
    engine = ScenarioEngine(schedule, vertiports=VERTIPORTS, network=NETWORK)
    assert flight['route_error'].startswith('F1: ')
    assert schedule['problem_count'] == before + 1 and schedule['problems'][-1] == flight['route_error']
    with pytest.raises(ValueError) as error:
        engine.route(flight)
    assert str(error.value) == flight['route_error']


@pytest.mark.parametrize('direct', [True, False])
def test_a_bay_on_the_way_says_whether_it_is_flown_directly(direct):
    engine, _ = held_by_hand()
    reservation = engine.psu.waiting.reservations['F1']
    place = tuple(reservation['target'])
    phases = [Phase('cruise', 'c', [place, place], 1., 0.), Phase('descent', 'd', [place, place], 1., 0., {'psu_direct': direct})]
    route = Route('r', phases, {}, {})
    assert route.descent_index == 1
    engine._commit_waiting_route(reservation, engine.flights['F1'], route, engine.time_s)
    assert 'direct' in reservation and dict(reservation)['direct'] is direct


def test_a_deep_copy_of_a_bay_shares_nothing():
    engine, _ = held_by_hand()
    reservation = engine.psu.waiting.reservations['F1']
    other = copy.deepcopy(reservation)
    other['state'] = 'other'
    assert reservation['state'] != 'other'


def test_a_decision_that_tells_of_a_record_is_the_same_decision():
    # A record of C++ is a mapping and no dict, a live list is a sequence and no list; UserDict and UserList stand for them here.
    engine = engine_of(row('F1', 'A1', 'VP1', 'VP2', '06:30:00'))
    for bay in (UserDict(slot='N1', nodes=UserList(['a'])), {'slot': 'N1', 'nodes': ['a']}, {'slot': 'N1', 'nodes': ['b']}):
        engine._decision(0., engine.flights['F1'], 'pad', 'held', 'waits', bay=bay)
    told = [event['bay'] for event in engine.events if event['kind'] == 'psu_decision' and event['reason'] == 'waits']
    assert [list(bay['nodes']) for bay in told] == [['a'], ['b']]
