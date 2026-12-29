"""Over a shared deck an arrival nobody waits for goes straight down: it does not fly to its waiting place first."""
import math

import pytest

from communication.python.native_pilot import NativePilotLibrary
from engine.simulation.scenario_engine import ScenarioEngine
from models.route_network import network as network_of
from solutions.aam.integrated_operations.mission.scenario_pilots import ScenarioPilots
from solutions.aam.integrated_operations.mission.vertiport_operator import VertiportOperators
from tests.web_live.test_fato_assignment import multi_engine
from tests.web_live.test_scenario_engine import LINKS, NODES, row, schedule_of

SHARED = {'terminal_separation': True, 'assume_mixed_separated': True, 'assign_gate_after_touchdown': True,
          'progressive_approach': True, 'direct_approach': True, 'predictive_arrivals': True,
          'hold_min_radius_m': 400., 'hold_radius_m': 600.}


class OpenGround:
    require_coverage = False

    def top_agl(self, latitude, longitude, radius):
        return 0.


PADS = [f'F{at}' for at in range(1, 5)]
TURNED = {'C': 'G', 'G': 'C'}


def with_a_way_back(ports):
    """The two vertiports joined in both directions, every pad of theirs, the way back a kilometre to the west."""
    there = [*[dict(LINKS[0], id=f'D{pad}', **{'from': f'fato:VP1:{pad}'}) for pad in PADS], LINKS[1],
             *[dict(LINKS[2], id=f'A{pad}', to=f'fato:VP2:{pad}') for pad in PADS]]
    beside = {node['id']: node['id']+'-back' for node in NODES}
    back = [dict(link, id=link['id']+'-back', segment=TURNED.get(link['segment'], link['segment']),
                 **{'from': beside.get(link['to'], link['to']), 'to': beside.get(link['from'], link['from'])})
            for link in there]
    nodes = [*NODES, *[dict(node, id=beside[node['id']], longitude=node['longitude']-.01) for node in NODES]]
    return network_of(nodes, [*there, *back], ports)


def turning_back(behind_m):
    """The way to VP2 goes past its deck, turns back by 166 degrees so far behind it and comes down from there; those who leave fly
    the same way the other way round, as on both sides of a deck in Ulsan."""
    def joined(ports):
        deck = next(port for port in ports if port['id'] == 'VP2')
        east = 111195*math.cos(math.radians(deck['latitude']))
        behind = -.949*behind_m, .314*behind_m
        places = {'past': (behind[0]+4986, behind[1]-375), 'corner': behind}
        nodes = [NODES[0], *[dict(NODES[1], id=name, name=name, latitude=deck['latitude']+north_m/111195, longitude=deck['longitude']+east_m/east)
                             for name, (north_m, east_m) in places.items()]]
        there = [*[dict(LINKS[0], id=f'D{pad}', **{'from': f'fato:VP1:{pad}'}) for pad in PADS], dict(LINKS[1], to='past'),
                 dict(LINKS[1], id='L2b', **{'from': 'past', 'to': 'corner'}),
                 *[dict(LINKS[2], id=f'A{pad}', **{'from': 'corner', 'to': f'fato:VP2:{pad}'}) for pad in PADS]]
        back = [dict(link, id=link['id']+'-back', segment=TURNED.get(link['segment'], link['segment']), **{'from': link['to'], 'to': link['from']})
                for link in there]
        return network_of(nodes, [*there, *back], ports)
    return joined


def flown(*flights, back=(), operated=False, meanwhile=lambda engine: None, joined=with_a_way_back):
    """The events of these flights, each a tuple of flight, aircraft, stand and departure, all to the same vertiport. Those in
    `back`, of the same form, leave from there, over the network of `joined`. `operated` vertiports report their pads, `meanwhile`
    sees every step."""
    fixture, _ = multi_engine()
    ports, network = list(fixture._vertiports.values()), fixture._network
    fixture.close()
    network = joined(ports) if back else network
    schedule = schedule_of(*[row(flight, aircraft, origin, destination, leaves, stand=stand, arrival_stand=stand)
                             for origin, destination, those in (('VP1', 'VP2', flights), ('VP2', 'VP1', back))
                             for flight, aircraft, stand, leaves in those], vertiports=ports)
    engine = ScenarioEngine(schedule, vertiports=ports, network=network, obstacles=OpenGround(),
                            elevation=lambda longitude, latitude: 0., policy={'psu': SHARED},
                            vertiport_operators=VertiportOperators(ports) if operated else None,
                            pilots=ScenarioPilots(NativePilotLibrary(), workers=2))
    try:
        route = engine.route(engine.flights[flights[0][0]])
        assert len(route.phases[route.descent_index].points) == 3, 'its cruise ends beside the pad: entry, end of the lane, pad'
        count = len(flights) + len(back)
        while engine.time_s < 8 * 3600 and engine.summary()['flights_completed'] < count:
            engine.advance(engine.time_s + .2)
            meanwhile(engine)
        assert not engine.problems and engine.summary()['flights_completed'] == count
        return list(engine.events)
    finally:
        engine.close()


def moment(events, flight, kind):
    return next((event['time_s'] for event in events if event['kind'] == kind and event['flight_id'] == flight), None)


def test_an_arrival_alone_goes_straight_down():
    events = flown(('F', 'A', 'G1', '06:30:00'))
    assert moment(events, 'F', 'final_arrival_authorized') == moment(events, 'F', 'holding_passed') is not None
    assert moment(events, 'F', 'holding_movement') is None, 'it never turned off to its waiting place'


def test_one_that_has_to_wait_still_flies_to_its_waiting_place():
    flights = [f'F{at}' for at in range(1, 5)]
    events = flown(*[(flight, flight.replace('F', 'A'), flight.replace('F', 'G'), '06:30:00') for flight in flights])
    passed = [flight for flight in flights if moment(events, flight, 'holding_passed') is not None]
    waited = [flight for flight in flights if moment(events, flight, 'holding_movement') is not None]
    assert sorted(passed + waited) == flights and waited
    assert min(flights, key=lambda flight: moment(events, flight, 'touchdown')) in passed
    assert all(moment(events, flight, 'holding_rejoin_complete') is not None for flight in waited)
    held = [event for event in events if event['kind'] == 'psu_decision' and event.get('node') == 'terminal_arrival'
            and event['outcome'] == 'hold' and event.get('blockers')]
    assert {event['flight_id'] for event in held} <= set(waited)
    assert any(blocker['flight_id'] in flights for event in held for blocker in event['blockers']), 'and it is told for whom'


def test_it_comes_by_its_waiting_place_when_a_take_off_stands_ready():
    """Straight in it has the deck from the moment it turns in, and the take-off would stand beside it for five minutes."""
    lands_alone = moment(flown(('IN', 'A', 'G1', '06:30:00')), 'IN', 'touchdown')
    events = flown(('IN', 'A', 'G1', '06:30:00'), back=[('OUT', 'B', 'G2', '06:32:30')])
    assert moment(events, 'IN', 'holding_passed') is None
    assert moment(events, 'OUT', 'takeoff') < moment(events, 'IN', 'final_arrival_authorized')
    assert moment(events, 'OUT', 'takeoff') - moment(events, 'OUT', 'off_block') < 150.
    assert moment(events, 'IN', 'touchdown') - lands_alone < 30., 'and that costs it next to nothing'


def test_it_goes_straight_down_before_a_take_off_that_is_not_ready_yet():
    events = flown(('IN', 'A', 'G1', '06:30:00'), back=[('OUT', 'B', 'G2', '06:34:30')])
    assert moment(events, 'IN', 'holding_passed') < moment(events, 'OUT', 'off_block') < moment(events, 'IN', 'touchdown')


@pytest.mark.parametrize('behind_m', [1066., 1600.])
def test_nobody_goes_straight_in_where_a_take_off_turns_back_on_its_way(behind_m):
    """Both get around such a corner only slowly, and the arrival came straight there while the other one turned: 37 m apart."""
    nearest = {'across': math.inf}

    def look(engine):
        air = [aircraft for aircraft in engine.aircraft.values() if aircraft.airborne and aircraft.flight]
        if len(air) == 2 and abs(air[0].altitude-air[1].altitude) < 45.:
            nearest['across'] = min(nearest['across'], math.hypot((air[0].latitude-air[1].latitude)*111195.,
                                                                  (air[0].longitude-air[1].longitude)*88250.))

    events = flown(('IN', 'A', 'G1', '06:30:00'), back=[('OUT', 'B', 'G2', '06:31:00')], meanwhile=look, joined=turning_back(behind_m))
    assert moment(events, 'IN', 'holding_passed') is None and moment(events, 'OUT', 'takeoff') < moment(events, 'IN', 'final_arrival_authorized')
    assert nearest['across'] > 120.


def test_it_comes_by_its_waiting_place_when_its_turn_is_gone_before_its_descent():
    """Every pad closes just after it was let past, for four minutes. It used to go on without a turn and never asked again."""
    seen = {}

    def close_the_pads(engine):
        passed = moment(engine.events, 'F', 'holding_passed')
        for state, due_s in (('maintenance', 0.), ('available', 240.)):
            if passed is not None and state not in seen and engine.time_s >= passed+due_s:
                seen[state] = engine.time_s
                for pad in engine.vertiport_operators.resource_ids('VP2', 'fato'):
                    engine.vertiport_operators.set_operational_state('VP2', 'fato', pad, state, now_s=engine.time_s)

    events = flown(('F', 'A', 'G1', '06:30:00'), operated=True, meanwhile=close_the_pads)
    turns = [event['time_s'] for event in events if event['kind'] == 'final_arrival_authorized']
    assert len(turns) == 2 and seen['available'] <= turns[1] < seen['available']+5.
    assert seen['maintenance'] < moment(events, 'F', 'holding_movement') < seen['available']
    assert turns[1] < moment(events, 'F', 'holding_rejoin_complete') < moment(events, 'F', 'touchdown') < turns[1]+240.
