"""Over surveyed ground a descending aircraft gives its bay back once it is past the rejoin, not before."""
import pytest

from engine.simulation.scenario_engine import Phase, Route
from test_scenario_engine import VERTIPORTS, NETWORK, ScenarioEngine, row, schedule_of

METRE = 1/111320.
BAY = (37.4800, 126.9500, 150.)
REJOIN = (BAY[0]+300*METRE, BAY[1], 140.)


class OpenGround:
    require_coverage = False

    def top_agl(self, latitude, longitude, radius):
        return 0.


def still_waiting(north_m, *, segment=3, horizontal_m=120., obstacles=True, after_rejoin=2):
    engine = ScenarioEngine(schedule_of(row('F', 'A', 'VP1', 'VP2', '06:30:00')), vertiports=VERTIPORTS, network=NETWORK,
                            obstacles=OpenGround() if obstacles else None)
    try:
        engine.policy['pilot']['traffic_horizontal_m'] = horizontal_m
        aircraft = engine.aircraft['A']
        aircraft.flight = engine.flights['F']
        entry = (BAY[0]-200*METRE, BAY[1], 160.)
        ahead = [(REJOIN[0]+300*METRE*i, REJOIN[1], 140.-20*i) for i in range(1, after_rejoin+1)]
        descent = Phase('descent', 'in', [entry, BAY, REJOIN, *ahead], 90., 10.,
                        {'psu_bay_leg': 0, 'psu_rejoin': REJOIN, 'psu_direct': True, 'psu_original_entry': entry})
        end = descent.points[-1]
        aircraft.route = Route('r', [Phase('cruise', 'on', [(37.46, BAY[1], 160.), entry], 60., 40.), descent,
                                     Phase('landing', 'down', [end, (end[0], end[1], 20.)], 30., 1.)], {'fato': 'F2'}, {'fato': 'F1'})
        aircraft.index, aircraft.phase = 1, 'descent'
        # Too quick downwards for the settled capture, and beside the leg: only the way along it counts.
        aircraft.latitude, aircraft.longitude, aircraft.altitude = REJOIN[0]+north_m*METRE, REJOIN[1]+50*METRE, 139.
        aircraft.speed_mps, aircraft.climb_mps = 8., -2.
        aircraft.telemetry = {'segment_index': segment}
        aircraft.clearance = engine.psu.request_arrival(flight_id='F', vertiport='VP2', fato='F2', stand=None,
                                                        earliest_s=engine.time_s+100., now_s=engine.time_s)
        engine.psu.waiting.reservations['F'] = {
            'owner': 'F', 'port': 'VP2', 'slot': 'VP2/F2/SURVEY-1-040', 'target': BAY, 'rejoin': REJOIN, 'state': 'returning',
            'assigned_s': engine.time_s, 'planned_route': True, 'direct': True, 'final_gate': False}
        assert tuple(engine._queue_instruction(aircraft, False, engine.time_s, .2)) == (False, None)
        waiting = 'F' in engine.psu.waiting.reservations
        assert waiting == (aircraft.clearance.holding_assignment is not None)
        assert [event['kind'] for event in engine.events][-2:] == ['hold_released', 'holding_rejoin_complete'] or waiting
        return waiting
    finally:
        engine.close()


def test_the_bay_is_kept_until_fifteen_metres_past_the_rejoin():
    assert still_waiting(-20.) and still_waiting(14.)
    assert not still_waiting(16.) and not still_waiting(200.)


@pytest.mark.parametrize('kept', [dict(segment=1), dict(horizontal_m=600.), dict(obstacles=False), dict(after_rejoin=0)])
def test_the_bay_is_kept_while_the_way_past_the_rejoin_is_not_proven(kept):
    assert still_waiting(200., **kept)
