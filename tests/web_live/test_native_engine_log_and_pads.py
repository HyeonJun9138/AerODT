"""Rules of the routes, the log and the pads of a day that a flown day hardly ever comes to."""
import pytest

from tests.web_live.test_scenario_engine import NETWORK, engine_of, row


@pytest.fixture
def engine():
    engine = engine_of(row('F1', 'A1', 'VP1', 'VP2', '06:30:00'), row('F2', 'A2', 'VP2', 'VP1', '06:31:00', stand='G2'))
    yield engine
    engine.close()


def test_a_long_log_loses_its_oldest_lines_and_keeps_counting(engine):
    flight, first = engine.flights['F1'], engine._event_sequence + 1
    for _ in range(20001):
        engine._record(engine.time_s, 'probe', flight)
    kept = [event['event_sequence'] for event in engine.events]
    assert kept == list(range(kept[0], first + 20001)) and 15001 <= len(kept) < 20001
    before = engine._diagnostic_sequence
    for _ in range(50001 - len(engine.diagnostics)):
        engine._diagnostic(engine.time_s, 'part', 'probe')
    assert len(engine.diagnostics) == 40001 and engine.diagnostics[-1]['diagnostic_sequence'] == before + 50001


def test_a_name_that_the_head_of_a_line_has_already_keeps_its_place(engine):
    engine._record(engine.time_s, 'probe', engine.flights['F1'], reason='why', clock='mine')
    line = dict(engine.events[-1])
    assert line['clock'] == 'mine' and list(line)[:5] == ['event_sequence', 'departure_fato', 'arrival_fato', 'time_s', 'clock']
    assert list(line)[-1] == 'reason'


def test_a_line_about_no_flight_is_an_error(engine):
    events = len(engine.events)
    for ask in (lambda: engine._record(engine.time_s, 'probe', None), lambda: engine._decision(engine.time_s, None, 'node', 'held', 'why'),
                lambda: engine.route(None), lambda: engine._state(None)):
        with pytest.raises((TypeError, AttributeError)):
            ask()
    assert len(engine.events) == events


def test_the_oldest_route_goes_when_too_many_are_kept(engine):
    flight, route, built = engine.flights['F1'], engine.route(engine.flights['F1']), []
    engine._build_route = lambda flight, key: built.append(key) or route

    def ask(number):
        way = {'route_id': f'R{number}', 'nodes': ['G1', 'F1'], 'points': [(37.5, 126.9), (37.51, 126.9)], 'distance_m': 1.}
        return engine.route(dict(flight, _departure_ground_route=way))
    for number in range(4097):
        assert ask(number) is route
    assert len(engine._routes) == 4096 and len(built) == 4097
    ask(1), ask(4096)
    assert len(built) == 4097
    ask(0)
    assert len(built) == 4098


def test_a_stand_that_the_drawing_does_not_have_is_named(engine):
    with pytest.raises(ValueError, match='VP1: Gate G99가 실제 레이아웃에 없습니다'):
        engine._stand_place('VP1', 'G99')


def test_a_corridor_to_a_place_that_is_not_there_has_no_bearing(engine):
    known = {port: set(bearings) for port, bearings in engine._corridor_bearings().items()}
    lost = dict(NETWORK['links'][0], id='lost', to='nowhere')
    engine._network = dict(NETWORK, links=[*NETWORK['links'], lost])
    assert {port: set(bearings) for port, bearings in engine._corridor_bearings().items()} == known


def test_a_pad_is_given_back_only_by_the_flight_that_holds_it(engine):
    pad = ('VP1', 'F1')
    assert engine._release_pad_observation(pad) is False
    engine._observe_pad_occupied(pad, 'F1', engine.time_s)
    assert engine._release_pad_observation(pad, 'F2') is False and engine._active_pad_owner(pad) == 'F1'
    engine._release_pads_by_owner('F1', engine.time_s)
    assert engine._active_pad_owner(pad) is None
