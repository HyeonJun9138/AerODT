"""The C++ class behind ScenarioEngine: what it keeps, what it asks Python for, and what it tells the caller's own records."""
import copy
import gc
import weakref

import pytest

from engine.simulation.scenario_engine import ScenarioEngine
from solutions.aam.integrated_operations.mission.vertiport_operator import VertiportOperators
from tests.web_live.test_scenario_engine import NETWORK, VERTIPORTS, engine_of, row, schedule_of

PATH = ['fato:VP1:F1', 'WP1', 'WP2', 'fato:VP2:F2']


def day(*paths):
    schedule = schedule_of(*(row(f'F{i}', f'A{i}', 'VP1', 'VP2', f'06:{30+i}:00', stand=f'G{i}') for i in range(1, len(paths)+1)))
    for flight, path in zip(schedule['flights'], paths):
        if path is not None:
            flight['route_path'] = path
    return schedule


def test_the_findings_about_a_route_are_told_in_the_callers_own_day():
    unknown = ['fato:VP1:F1', 'nowhere', 'fato:VP2:F2']
    schedule = day(PATH, unknown, None, ['fato:VP1:F1', 'WP1', 'soon', 'WP2', 'fato:VP2:F2'])
    problems, count = list(schedule['problems']), schedule['problem_count']
    before = copy.deepcopy(schedule['flights'])
    engine = ScenarioEngine(schedule, vertiports=VERTIPORTS, network=NETWORK, provisional_names=['soon'])
    good, bad, plain, provisional = schedule['flights']
    text = "F2: 경유점 'nowhere': 지도에 없습니다"
    assert bad['route_error'] == text and 'provisional_waypoints' not in bad
    assert schedule['problems'] == [*problems, text] and schedule['problem_count'] == count+1
    assert good['provisional_waypoints'] == [] and provisional['provisional_waypoints'] == ['soon']
    assert plain == before[2]
    assert list(engine._supplied_routes) == [tuple(PATH), ('fato:VP1:F1', 'WP1', 'soon', 'WP2', 'fato:VP2:F2')]
    assert engine.schedule is schedule and all(engine.flights[f['flight_id']] is f for f in schedule['flights'])


def test_of_two_flights_with_one_id_the_last_counts_in_the_place_of_the_first():
    schedule = day(None, None, None)
    schedule['flights'].append(dict(schedule['flights'][0], passengers=1))
    engine = ScenarioEngine(schedule, vertiports=VERTIPORTS, network=NETWORK)
    assert list(engine.flights) == ['F1', 'F2', 'F3'] and engine.flights['F1'] is schedule['flights'][3]


@pytest.mark.parametrize('layout, refused', [({'gates': []}, True), ({}, False), (None, False)])
def test_a_port_that_lists_no_stands_has_room_for_nobody(layout, refused):
    # A layout that says nothing about stands is not one without stands: nobody is counted there.
    schedule = day(None)
    ports = [VERTIPORTS[0], dict(VERTIPORTS[1], layout=layout), VERTIPORTS[2]]
    make = lambda: ScenarioEngine(schedule, vertiports=ports, network=NETWORK,  # noqa: E731
                                  vertiport_operators=VertiportOperators(VERTIPORTS))
    if refused:
        with pytest.raises(ValueError, match='^VP2 주기장 0곳에 1대가 예정되어 있습니다. 편성을 확인하세요.$'):
            make()
    else:
        make()


def test_an_engine_without_a_day_has_the_rule_book_and_an_empty_psu():
    engine = ScenarioEngine.bare(policy={'psu': {'terminal_separation': False}}, time_s=5.)
    assert engine.time_s == 5. and engine.policy['psu']['terminal_separation'] is False
    assert engine.policy['pilot']['turn_capture_m'] == ScenarioEngine.bare().policy['pilot']['turn_capture_m']
    assert not engine.aircraft and not engine.flights and engine.events == [] and engine.pilots is None
    assert engine._layout('nobody') == {} and engine._stands_of('nobody') == []
    with pytest.raises(AttributeError):
        engine._no_such_name = 1


def test_reading_a_route_an_aircraft_does_not_have_is_an_error_and_the_program_goes_on():
    # An aircraft that was put into the air by hand has a flight and no route. Read through an empty pointer, the whole server ended here.
    engine = engine_of(row('F1', 'A1', 'VP1', 'VP2', '06:30:00'))
    aircraft = engine.aircraft['A1']
    aircraft.phase, aircraft.flight = 'cruise', engine.flights['F1']
    assert aircraft.route is None
    with pytest.raises(AttributeError, match='^there is no Route here'):
        engine._pilot_arrival_request_decision(aircraft)
    assert engine.states()[0]['aircraft_id'] == 'A1'


def test_an_engine_goes_though_somebody_keeps_its_parts():
    engine = engine_of(row('F1', 'A1', 'VP1', 'VP2', '06:30:00'))
    parts, watch = (engine.psu, engine._terminal, engine.aircraft, engine.events, engine.schedule), weakref.ref(engine)
    enabled = gc.isenabled()
    gc.disable()
    try:
        del engine
        assert watch() is None and parts[2]['A1'].vertiport == 'VP1'
    finally:
        if enabled:
            gc.enable()


def test_a_function_in_the_place_of_the_layout_is_read_by_both_sides():
    engine = engine_of(row('F1', 'A1', 'VP1', 'VP2', '06:30:00'))
    engine._layout = lambda port: {'gates': [{'id': f'{port}-1'}]}
    assert engine._stands_of('VP9') == ['VP9-1']
    del engine._layout
    assert engine._stands_of('VP1') == [gate['id'] for gate in VERTIPORTS[0]['layout']['gates']]


def test_a_reset_begins_the_same_day_again():
    engine = engine_of(row('F1', 'A1', 'VP1', 'VP2', '06:30:00'))
    aircraft, events, terminal, opened = engine.aircraft['A1'], engine.events, engine._terminal, engine.states()
    engine.advance(engine.opens_s+90.)
    assert engine.states() != opened and engine.events
    assert engine.reset() is engine
    assert engine.states() == opened and engine.time_s == engine.opens_s and not engine.started
    assert engine.aircraft['A1'] is aircraft and engine.events is not events and events and engine._terminal is not terminal


def test_nobody_in_the_place_of_an_aircraft_or_a_flight_is_an_error():
    # A question that is asked with None by mistake ends with an error and does not take the program with it.
    engine = ScenarioEngine.bare()
    for ask in (lambda: engine._maybe_depart(None, 0.), lambda: engine._prepare_departure(None, 0.), lambda: engine._select_fatos(None, 0.),
                lambda: engine._departure_options(None, False), lambda: engine._ask_psu(None, 0.),
                lambda: engine._pilot_arrival_request_decision(None), lambda: engine._review_arrival_allocation(None, 0.),
                lambda: engine._preview_arrival_entry(None, None, None, 0.), lambda: engine._meter_arrival_entry(None, None, None, 0.)):
        with pytest.raises(TypeError):
            ask()
