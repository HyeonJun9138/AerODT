"""The autopilot of a flight by hand on a route with sharp bends, on the flight models of the aircraft a visitor can choose."""
import math

import pytest

from solutions.aam.integrated_operations.mission.manual_flight import ManualFlight
from solutions.aam.integrated_operations.mission.vehicle_execution import manual_for_plan
from tests.web_live.test_flight_plan import plan as planned

LATITUDE_M = math.pi/180*6371000
ORIGIN = (126.94, 37.52, 80.)
LONGITUDE_M = LATITUDE_M*math.cos(math.radians(ORIGIN[1]))
# From the 8th to the 3rd vertiport of the network of 2026-12, as metres north and east of the stand. In its last bend, 98
# degrees, the autopilot of before put the default aircraft into the ground.
CLIMB = [(79, -44, 30), (31, -1294, 305)]
CRUISE = [(31, -1294), (381, -2038), (701, -2675), (953, -3790), (1453, -4582), (1666, -5231), (4551, -6651), (6431, -6504), (7680, -6968), (8197, -6359)]
STICK = {'throttle': 0, 'roll': 0, 'pitch': 0, 'yaw': 0, 'flight_mode': 'multirotor'}


def place(north, east, height):
    return [ORIGIN[0]+east/LONGITUDE_M, ORIGIN[1]+north/LATITUDE_M, height]


def bad_route(aircraft, cruise_mps=66.9, cruise=CRUISE):
    plan = planned(visual_asset_id=aircraft)
    plan['legs'] = [{'stage': 'climb', 'kind': 'air', 'speed_mps': 47.3, 'path': [place(*point) for point in CLIMB]},
                    {'stage': 'cruise', 'kind': 'air', 'speed_mps': cruise_mps, 'path': [place(*point, 305) for point in cruise]}]
    return plan


def turned(angle):
    return (angle+180) % 360-180


def switched_on(plan, folder, off_deg):
    """In the air at the height of the cruise, engines forward, the nose `off_deg` beside the route."""
    along = math.degrees(math.atan2(CLIMB[1][1]-CLIMB[0][1], CLIMB[1][0]-CLIMB[0][0]))
    flight = ManualFlight(plan, ORIGIN, manual_for_plan(along, plan), folder)
    sample = flight.step(STICK, 0)
    while abs(left := 305-sample['position']['altitude_m']) > 1.5 or abs(turned(along+off_deg-sample['heading_deg'])) > 3:
        assert sample['time_s'] < 300
        turn = turned(along+off_deg-sample['heading_deg'])
        sample = flight.step({**STICK, 'throttle': .1+max(-.028, min(.03, .004*left)), 'yaw': max(-.6, min(.6, .05*turn)) if left < 60 else 0}, 12)
    while sample['tilt_deg'] < 86 or sample['speed_mps'] < 33:
        assert sample['time_s'] < 400
        sample = flight.step({**STICK, 'throttle': .6, 'flight_mode': 'fixed_wing'}, 12)
    reply = flight.autopilot_request(True)
    assert reply['accepted']
    return flight, reply['sample']


def beside(sample):
    """How far from the nearest piece of the route."""
    north, east = (sample['position']['latitude']-ORIGIN[1])*LATITUDE_M, (sample['position']['longitude']-ORIGIN[0])*LONGITUDE_M
    found = []
    for (a, b), (c, d) in zip([CLIMB[0][:2], *CRUISE], CRUISE):
        share = max(0, min(1, ((north-a)*(c-a)+(east-b)*(d-b))/((c-a)**2+(d-b)**2)))
        found.append(math.hypot(north-a-share*(c-a), east-b-share*(d-b)))
    return min(found)


@pytest.mark.parametrize('aircraft, off_deg, cruise_mps, widest_m', [
    ('projectairsim_airtaxi', 0, 66.9, 700), ('kp2a', 0, 66.9, 700), ('kp2a', 80, 66.9, 1400), ('projectairsim_airtaxi', 90, 66.9, 1400),
    ('joby_s4', 90, 66.9, 400), ('amvlab_evtol', -90, 66.9, 400), ('x_57', 0, 40, 400)])  # the X-57 dives when it sinks in a turn at 40 m/s
def test_a_route_with_sharp_bends_is_flown_to_its_end_at_its_height(tmp_path, aircraft, off_deg, cruise_mps, widest_m):
    flight, sample = switched_on(bad_route(aircraft, cruise_mps), tmp_path, off_deg)
    try:
        begun, on_route, lowest, widest, bank = sample['time_s'], False, math.inf, 0., 0.
        while sample['autopilot']['enabled']:
            sample = flight.step({**STICK, 'throttle': .6, 'flight_mode': 'fixed_wing'}, 24)
            assert sample['time_s']-begun < 420, 'does not come to its end'
            on_route |= beside(sample) < 60
            lowest, bank = min(lowest, sample['position']['altitude_m']), max(bank, abs(sample['roll_deg']))
            widest = max(widest, beside(sample) if on_route else 0)
        assert sample['autopilot']['message'].startswith('접근 구간')
        assert lowest > 285, 'height comes before the turn'
        assert bank < 15
        assert widest < widest_m
        assert sample['speed_mps'] > 38
        assert math.hypot(*(a-b for a, b in zip(place(*CRUISE[-1], 0)[:2], (sample['position']['longitude'], sample['position']['latitude']))))*LATITUDE_M < 900
    finally:
        flight.close()


@pytest.mark.parametrize('aircraft', ['projectairsim_airtaxi', 'joby_s4'])
def test_after_a_reversal_near_the_end_it_still_comes_to_the_end(tmp_path, aircraft):
    """The last piece is too short to come back onto it. It is not given back kilometres away: from there it turns back to the end."""
    cruise = [(31, -1294), (31, -7000), (3300, -4800)]
    flight, sample = switched_on(bad_route(aircraft, cruise=cruise), tmp_path, 0)
    try:
        begun = sample['time_s']
        while sample['autopilot']['enabled']:
            sample = flight.step({**STICK, 'throttle': .6, 'flight_mode': 'fixed_wing'}, 24)
            assert sample['time_s']-begun < 700, 'circles round the end'
            assert sample['position']['altitude_m'] > 285
        assert sample['autopilot']['message'].startswith('접근 구간')
        north, east = (sample['position']['latitude']-ORIGIN[1])*LATITUDE_M, (sample['position']['longitude']-ORIGIN[0])*LONGITUDE_M
        assert math.hypot(north-cruise[-1][0], east-cruise[-1][1]) < 1500
    finally:
        flight.close()


def test_past_the_end_in_line_with_it_it_turns_back(tmp_path):
    flight, sample = switched_on(bad_route('x_57', cruise=[(31, -1294), (31, -7000)]), tmp_path, 0)
    try:
        def turns(east):
            seen = {**sample, 'position': dict(zip(('longitude', 'latitude', 'altitude_m'), place(40, east, 305))), 'heading_deg': 270.,
                    'speed_mps': 60., 'velocity_ned_mps': [0., -60., 0.]}
            goal = flight.autopilot.update(seen, {**STICK, 'throttle': .6, 'flight_mode': 'fixed_wing'})
            return goal and abs(turned(goal[0]-270))
        assert turns(-4000) < 1
        assert turns(-10500) > 2
        assert turns(-8000) is None and flight.autopilot.reason.startswith('접근 구간')
    finally:
        flight.close()


def test_an_aircraft_that_sinks_leaves_the_turn(tmp_path):
    """Below its height and still sinking it is told to fly straight on; as soon as the height comes back it turns again."""
    flight, sample = switched_on(bad_route('kp2a'), tmp_path, 90)
    try:
        def off_course(below_m, sinking_mps):
            seen = {**sample, 'position': dict(zip(('longitude', 'latitude', 'altitude_m'), place(200, -1600, 305-below_m))), 'heading_deg': 0.,
                    'speed_mps': 60., 'velocity_ned_mps': [60., 0., sinking_mps]}
            return abs(turned(flight.autopilot.update(seen, {**STICK, 'throttle': .6, 'flight_mode': 'fixed_wing'})[0]))
        assert off_course(0, 0) > 2
        assert off_course(20, 2) == 0
        assert off_course(20, 0) > 2
    finally:
        flight.close()
