"""Every type keeps to its route, also when it is slowed down for the sake of others.

The routes are places at which aircraft went astray in whole days of traffic (2026-12): a slowed aircraft on its wing had no
force left for the bend and flew straight on, one that ended a descent just before a bend lost its nose, and one flew backwards
because a slope before a bend had made it too slow for its wing. Beside a reversal some crept round a gentle bend at half a metre
per second for minutes. Each flight is alone, so nothing but its pilot and its flight model decide. The last test is about the way to a waiting place far below: the ground is looked at along the straight way there,
and an aircraft that came down first and went across afterwards was stuck over a hill for the rest of the day.
"""
import math
from pathlib import Path

import pytest

from engine.simulation import decision_policy
from engine.simulation.scenario_engine import Phase, Route
from models import vehicle_flight_models
from solutions.aam.integrated_operations.mission.scenario_pilots import ScenarioPilots
from solutions.aam.integrated_operations.mission.vehicle_execution import VehiclePilotLibraries

ROOT = Path(__file__).resolve().parents[2]
RULES = decision_policy.defaults()['pilot']
NORTH_M = 111320.
ORIGIN = (37.52, 126.93)

# Each way from the top of the climb column, and how many of its legs belong to the climb: north, east and height in metres.
WAYS = {
    'descent before a bend': (3, [(0, 0, 336), (-246, -290, 336), (-739, -871, 291), (-985, -1162, 340), (-1052, -1463, 339), (-1597, -2551, 337),
                                  (-1119, -3034, 335), (-881, -3690, 330), (-1783, -4239, 331), (-2496, -4464, 331), (-2804, -4483, 330)]),
    'slope before a bend': (0, [(0, 0, 358), (-309, 11, 364), (-522, 72, 369), (-1410, 496, 347), (-1041, 1171, 391), (-444, 1624, 435),
                                (417, 2722, 436), (674, 3526, 435), (1084, 4084, 390), (1598, 4305, 339), (1955, 4176, 336), (2212, 4004, 334)]),
    'gentle bends': (0, [(0, 0, 339), (-305, 50, 338), (-1318, 489, 336), (-2325, 587, 335), (-3555, 77, 336), (-4760, -882, 334),
                         (-5802, -232, 343), (-7351, -666, 331), (-8064, -371, 332), (-9992, -35, 334), (-10340, 1044, 334), (-10361, 1352, 334)]),
    'tight bends': (0, [(0, 0, 341), (-116, -287, 340), (-550, -884, 340), (-1104, -1535, 330), (-2300, -1091, 336), (-2280, -2744, 329),
                        (-2877, -3370, 330), (-3138, -3535, 330)]),
    'gentle bends beside a reversal': (2, [(0, 0, 207), (-497, 52, 221), (-1082, -83, 394), (-787, -25, 380), (-87, -25, 345), (13, 775, 344), (13, 2375, 344)]),
}
TYPES = ('kp2a', 'joby_s4', 'amvlab_evtol', 'nasa_lift_cruise', 'projectairsim_airtaxi')  # one of each flight model
CUTS_CORNERS_M = 125.  # it may pass a waypoint by 120 m
EAST_M = NORTH_M * math.cos(math.radians(ORIGIN[0]))


def place(north, east, up):
    return ORIGIN[0] + north / NORTH_M, ORIGIN[1] + east / EAST_M, up


def route_along(asset, climb_legs, way):
    points = [place(*at) for at in way]
    ground = place(*way[0][:2], 60)
    phases = [Phase('takeoff', 'up', [ground, points[0]], 110, 2.54, {})]
    if climb_legs:
        phases.append(Phase('climb', 'on', points[:climb_legs + 1], 40, 30, {}))
    phases.append(Phase('cruise', 'fly', points[climb_legs:], 200, 60, {}))
    phases.append(Phase('landing', 'down', [points[-1], place(*way[-1][:2], 60)], 230, 1.2, {}))
    return Route(asset, phases, {}, {}, vehicle_flight_models.for_aircraft(asset).id)


def off_the_way(at, way):
    """Metres from the nearest leg, seen from above."""
    nearest = math.inf
    for (n0, e0, _), (n1, e1, _) in zip(way, way[1:]):
        dn, de = n1 - n0, e1 - e0
        share = max(0., min(1., ((at[0] - n0) * dn + (at[1] - e0) * de) / (dn * dn + de * de)))
        nearest = min(nearest, math.dist(at, (n0 + share * dn, e0 + share * de)))
    return nearest


@pytest.fixture(scope='module')
def libraries():
    return VehiclePilotLibraries(ROOT)


@pytest.mark.parametrize('slowed', [False, True], ids=['free', 'slowed'])
@pytest.mark.parametrize('name', WAYS)
@pytest.mark.parametrize('asset', TYPES)
def test_it_keeps_to_its_route(libraries, asset, name, slowed):
    climb_legs, way = WAYS[name]
    pilots = ScenarioPilots(libraries, workers=1, policy=RULES)
    heading = math.degrees(math.atan2(way[1][1], way[1][0])) % 360
    pilots.start('A', route_along(asset, climb_legs, way), heading)
    lowest = min(up for _, _, up in way) - 60
    before, seen = None, []
    try:
        for second in range(1800):
            pilots.set_traffic('A', {'speed_factor': .75 if slowed and second % 90 < 40 else 1.})
            now = pilots.advance('A', 1.)
            at = ((now['latitude_deg'] - ORIGIN[0]) * NORTH_M, (now['longitude_deg'] - ORIGIN[1]) * EAST_M)
            stage = now['phase_index']
            if stage > (2 if climb_legs else 1):
                break
            if stage >= 1:
                track = math.degrees(math.atan2(at[1] - before[1], at[0] - before[0]))
                nose = abs((now['heading_deg'] - track + 180) % 360 - 180) if now['speed_mps'] > 20 else 0.
                seen.append((off_the_way(at, way), nose, now['altitude_m']))
            before = at
        else:
            pytest.fail('it does not arrive')
    finally:
        pilots.close()
    assert max(row[0] for row in seen) < CUTS_CORNERS_M, 'it leaves its route'
    assert max(row[1] for row in seen) < 60, 'its nose turns away from where it flies'
    assert min(row[2] for row in seen) > lowest, 'it sinks away'


@pytest.mark.parametrize('asset', TYPES)
def test_it_does_not_creep_round_a_gentle_bend_beside_a_sharp_one(libraries, asset):
    climb_legs, way = WAYS['gentle bends beside a reversal']
    pilots = ScenarioPilots(libraries, workers=1, policy=RULES)
    pilots.start('A', route_along(asset, climb_legs, way), math.degrees(math.atan2(way[1][1], way[1][0])) % 360)
    creeps, turns = 0, way[climb_legs]
    try:
        for _ in range(1800):
            now = pilots.advance('A', 1.)
            if now['phase_index'] > 2:
                break
            at = ((now['latitude_deg'] - ORIGIN[0]) * NORTH_M, (now['longitude_deg'] - ORIGIN[1]) * EAST_M)
            creeps += now['phase_index'] >= 1 and now['speed_mps'] < 2 and math.dist(at, turns[:2]) > 60
        else:
            pytest.fail('it does not arrive')
    finally:
        pilots.close()
    assert creeps < 20, 'it creeps along'


@pytest.mark.parametrize('before_m', [250, 0, -150], ids=['before', 'in', 'behind'])
@pytest.mark.parametrize('asset', TYPES)
def test_it_goes_on_after_a_stop_at_a_bend(libraries, asset, before_m):
    """It stops straight ahead of the bend, so beside its route. From there it flew back to the bend, went over to its wing with
    the nose half round and was carried seven kilometres away."""
    climb_legs, way = WAYS['tight bends']
    bend = way[5]
    pilots = ScenarioPilots(libraries, workers=1, policy=RULES)
    pilots.start('A', route_along(asset, climb_legs, way), math.degrees(math.atan2(way[1][1], way[1][0])) % 360)
    stop, stood, went_on, left = None, 0, None, []
    before = (0., 0.)
    try:
        for second in range(1800):
            now = pilots.advance('A', 1., hold=stop if stood < 40 else None)
            at = ((now['latitude_deg'] - ORIGIN[0]) * NORTH_M, (now['longitude_deg'] - ORIGIN[1]) * EAST_M)
            speed = math.dist(at, before)
            if stop is None and now['phase_index'] == 1 and at[0] < -2000 and at[1] < bend[1] + before_m:
                ahead = speed * speed / (2 * RULES['approach_brake_mps2']) + speed * 4
                stop = place(at[0] + (at[0] - before[0]) / speed * ahead, at[1] + (at[1] - before[1]) / speed * ahead, now['altitude_m'])
            elif stop and stood < 40:
                stood += now['speed_mps'] < 1.5
            elif stop:
                went_on = went_on or second
                left.append(off_the_way(at, way))
                if now['phase_index'] > 1:
                    break
            before = at
        else:
            pytest.fail('it does not arrive')
    finally:
        pilots.close()
    assert max(left) < left[0] + 60, 'it flies away from its route'
    assert second - went_on < 420, 'it takes a long way round'


@pytest.mark.parametrize('asset', TYPES)
def test_it_goes_straight_down_to_a_waiting_place(libraries, asset):
    climb_legs, way = WAYS['gentle bends']
    pilots = ScenarioPilots(libraries, workers=1, policy=RULES)
    pilots.start('A', route_along(asset, climb_legs, way), math.degrees(math.atan2(way[1][1], way[1][0])) % 360)
    north, east, up = -2500., 2400., 120.
    left = []
    try:
        for _ in range(240):
            now = pilots.advance('A', 1.)
        for _ in range(900):
            now = pilots.advance('A', 1., hold=place(north, east, up))
            at = ((now['latitude_deg'] - ORIGIN[0]) * NORTH_M, (now['longitude_deg'] - ORIGIN[1]) * EAST_M)
            left.append((math.dist(at, (north, east)), now['altitude_m']))
            if left[-1][0] < 3 and abs(left[-1][1] - up) < 3 and now['speed_mps'] < 1:
                break
        else:
            pytest.fail('it does not come to its waiting place')
    finally:
        pilots.close()
    far, high = left[0]
    for metres, height in left:
        far, high = max((far, high), (metres, height))
        assert height > up + (high - up) * metres / far - 10, 'it goes down before it goes across'
