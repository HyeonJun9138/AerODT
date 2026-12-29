"""Two arrivals that stand in each other's way over a deck.

Each waits until the other is out of its way, so neither ever lands. The two stood nearer to each other than the distance they
keep in flight, and no place beside them could be reached without being too near for another moment: they hung there until the
end of the day. One of them now moves over as long as that brings it no nearer to anybody.
"""
import math

import pytest

from communication.python.native_pilot import NativePilotLibrary
from engine.simulation.scenario_engine import ScenarioEngine
from solutions.aam.integrated_operations.mission.scenario_pilots import ScenarioPilots
from solutions.aam.integrated_operations.mission.vertiport_operator import VertiportOperators
from tests.web_live.test_fato_assignment import multi_engine
from tests.web_live.test_scenario_engine import row, schedule_of
from tests.web_live.test_straight_in_native import SHARED

METRES = 111320.
PADS = [f'F{at}' for at in range(1, 5)]


def places(south_m, aside_m):
    """Two waiting places south of the pads, each on the way down from the other one."""
    def at(anchor, rank, width_m, latitude=37.478, longitude=126.941):
        east = METRES*math.cos(math.radians(latitude))
        return [(name, (latitude-south_m/METRES, longitude+side/east, anchor[2]))
                for name, side in (('east', aside_m), ('west', -aside_m))]
    return at


def apart(one, other):
    return math.hypot((one.latitude-other.latitude)*METRES,
                      (one.longitude-other.longitude)*METRES*math.cos(math.radians(one.latitude)))


@pytest.mark.parametrize('south_m, aside_m', [(100., 40.), (110., 35.)])
def test_one_moves_over_and_both_land(south_m, aside_m):
    fixture, _ = multi_engine()
    ports, network = list(fixture._vertiports.values()), fixture._network
    fixture.close()
    schedule = schedule_of(row('F1', 'A1', 'VP1', 'VP2', '06:30:00', stand='G1', arrival_stand='G1'),
                           row('F2', 'A2', 'VP1', 'VP2', '06:30:20', stand='G2', arrival_stand='G2'), vertiports=ports)
    operators = VertiportOperators(ports)
    engine = ScenarioEngine(schedule, vertiports=ports, network=network, vertiport_operators=operators,
                            elevation=lambda longitude, latitude: 0.,
                            policy={'psu': SHARED, 'pilot': {'traffic_horizontal_m': 50.}},
                            pilots=ScenarioPilots(NativePilotLibrary(), workers=2))
    engine._holding_places = places(south_m, aside_m)
    kept = engine.policy['pilot']

    def pads(state):
        for pad in PADS:
            operators.set_operational_state('VP2', 'fato', pad, state, now_s=engine.time_s)

    def fly_until(happens, within_s):
        until = engine.time_s+within_s
        while engine.time_s < until:
            engine.advance(engine.time_s+.2)
            if happens([aircraft for aircraft in engine.aircraft.values() if aircraft.airborne]):
                return
        pytest.fail(f'not within {within_s:.0f} s')

    try:
        fly_until(lambda air: len(air) == 2, 600.)
        pads('maintenance')  # so that both come to stand
        fly_until(lambda air: all(one.hold is not None and one.speed_mps < .1 for one in air), 900.)
        first, second = engine.aircraft.values()
        stood_m = apart(first, second)
        assert stood_m < 100.
        kept['traffic_horizontal_m'] = 120.  # nearer than two may come in flight, as over a deck in a busy hour
        pads('available')
        opened_s, nearest = engine.time_s, [stood_m]

        def one_is_down(air):
            nearest.append(apart(first, second) if len(air) == 2 else math.inf)
            return len(air) < 2

        fly_until(one_is_down, 300.)
        fly_until(lambda air: not air, 300.)
        assert not engine.problems
        assert min(nearest) > stood_m-5., 'and on the way they come no nearer to each other'
        circles = [event for event in engine.events if event['kind'] == 'circular_wait']
        assert circles and circles[0]['time_s']-opened_s < 90.
        assert '길을 비움' in circles[0]['reason'], 'nobody could go: this is the wait that one ends by moving over'
    finally:
        engine.close()
