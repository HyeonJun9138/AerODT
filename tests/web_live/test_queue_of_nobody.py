"""Asked for an aircraft that is not there, or that has neither flight nor route, the queue raises an error; it never ends the server."""
import pytest

from engine.simulation.scenario_engine import Aircraft, Phase, Route
from test_scenario_engine import engine_of, row

ABOUT_AN_AIRCRAFT = {
    '_queue_instruction': (True, 1., .2), '_separation_observations': (), '_holding_above_final': (), '_separation_fix': (),
    '_under_active_final': (('VP2', 'F2'),), '_at_final_gate': (), '_unimpeded_remaining': (), '_remaining_native': (),
    '_compute_remaining_native': (), '_manual_route_projection': (), '_manual_remaining_route_eta': (), '_prepare_waiting_route': (1.,),
    'reserve_manual_bay': (1.,), '_near_queue_entry': (), '_queue_transfer_clear': ((37.5, 127., 50.),), '_queue_return_clear': (),
    '_queue_anchor': (), '_arrival_queue_rank': ()}
NOTHING_TO_SAY = {'_holding_above_final': False, '_under_active_final': False, '_unimpeded_remaining': 0., '_remaining_native': 0.,
                  '_compute_remaining_native': 0., 'reserve_manual_bay': None, '_arrival_queue_rank': 1}


@pytest.fixture(scope='module')
def engine():
    engine = engine_of(row('F', 'A', 'VP1', 'VP2', '06:30:00'))
    yield engine
    engine.close()


@pytest.mark.parametrize('name', ABOUT_AN_AIRCRAFT)
def test_nobody_is_an_error(engine, name):
    with pytest.raises((TypeError, AttributeError)):
        getattr(engine, name)(None, *ABOUT_AN_AIRCRAFT[name])


@pytest.mark.parametrize('name', ABOUT_AN_AIRCRAFT)
def test_an_aircraft_that_is_not_under_way_is_answered_or_refused(engine, name):
    idle = Aircraft(dict(aircraft_id='idle', seats=4, type_id='t', home='VP1', stand='G1', flights=[]))
    ask = getattr(engine, name)
    if name in NOTHING_TO_SAY:
        assert ask(idle, *ABOUT_AN_AIRCRAFT[name]) == NOTHING_TO_SAY[name]
    else:
        with pytest.raises(Exception):
            ask(idle, *ABOUT_AN_AIRCRAFT[name])


def test_a_route_or_a_leg_that_is_missing_is_an_error(engine):
    aircraft, flight = engine.aircraft['A'], engine.flights['F']
    route = Route('r', [Phase('cruise', 'on', [(37.5, 127., 300.), (37.6, 127., 300.)], 60., 40.)], {}, {})
    for ask in (lambda: engine._build_waiting_route(aircraft, None, route, 1.), lambda: engine._build_waiting_route(aircraft, flight, None, 1.),
                lambda: engine._commit_waiting_route(None, flight, route, 1.), lambda: engine._planned_bay_passed(aircraft, None),
                lambda: engine._arrival_authority_route(None), lambda: engine._holding_leg_index(None), lambda: engine._holding_leg_index(route),
                lambda: engine._planned_holding_rank(aircraft, None, route), lambda: engine._phase_leg_etas(None),
                lambda: engine._route_leg_eta((37., 127., 0.), (37., 127., 9.), None), lambda: list(engine._queue_candidates(None)),
                lambda: list(engine._queue_candidates(aircraft)), lambda: engine._holding_floor(37.5, 127., 30.)):
        with pytest.raises(Exception):
            ask()
