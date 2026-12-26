"""manual_altitude of engine/simulation/manual_altitude.py: from the height a cockpit reports to the height of the fleet."""
import math


def cases(rng, count):
    yield from given()
    while True:
        latitude, longitude = rng.uniform(33, 39), rng.uniform(124, 131)
        width, depth = rng.uniform(5, 120), rng.uniform(5, 120)
        corners = [[-width, -depth], [width, -depth], [width, depth], [-width, depth]][:rng.choice((0, 3, 4, 4, 4))]
        layout = {'frame': {'latitude': latitude, 'longitude': longitude}, 'platform': {'corners_m': corners}}
        reference = rng.uniform(-10, 300)
        contact = reference+rng.choice((-.03, 0, rng.gauss(0, 1), rng.gauss(0, 60), rng.gauss(0, 400)))
        away, bearing = rng.choice((0, rng.uniform(0, 200), rng.uniform(0, 500))), rng.uniform(0, 2*math.pi)
        yield (layout, reference, contact, latitude+away*math.cos(bearing)/111320,
               longitude+away*math.sin(bearing)/111320/math.cos(math.radians(latitude)), reference+rng.uniform(-60, 700))


def given():
    layout = {'frame': {'latitude': 37., 'longitude': 127.}, 'platform': {'corners_m': [[-100, -100], [100, -100], [100, 100], [-100, 100]]}}
    here = (10., 42.68, 37., 127., 45.)
    yield layout, *here
    for place in range(5):  # what is no number changes nothing
        for wrong in (math.nan, math.inf, None, True, '37'):
            yield layout, *here[:place], wrong, *here[place+1:]
    for broken in ({}, {'frame': None}, {'frame': {'latitude': 37.}}, {'frame': {'latitude': '37', 'longitude': 127.}}, {'frame': layout['frame']},
                   {'frame': layout['frame'], 'platform': {}}):
        yield broken, *here
    for height in (9.99, 10., 10.03, 20., 62.336, 160., 160.0001, 900.):
        for top in (-30, 9.97, 42.68, 500):
            yield layout, 10, top, 37, 127, height


def run(case):
    from engine.simulation.manual_altitude import fleet_altitude
    return fleet_altitude(*case)
