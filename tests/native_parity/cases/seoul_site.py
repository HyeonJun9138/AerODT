"""solutions/aam/aircraft_analysis/vehicle_twin/seoul_site.py: the legs of a test route (the rest of that file reads files).

A corner always has the five fields that seoul_site() gives it.
"""
from math import cos, pi, sin
from pathlib import Path


def cases(rng, count):
    for destination in ('VP004', 'VP009', 'VP017', 'VP999'):
        yield 'site', destination, 300, 59, 46.2
        yield 'site', destination, 150., 21., None
    named = dict(id='WP', label='탄천', label_en='Tancheon')
    pad = dict(named, north_m=1000, east_m=900)
    for corners in ([], [pad], *([{key: value for key, value in dict(named, north_m=900, east_m=0).items() if key != left}, pad]
                                 for left in (*named, 'north_m', 'east_m'))):
        yield 'route', corners, 300, 59, {}
    # A leg whose bend may begin exactly one metre before its end: the shortest that still gets an arc.
    for leg in (2.2222222222222223, 2.222222222222222, 2.2222222222222228):
        yield 'route', [dict(named, north_m=leg, east_m=0), dict(pad, north_m=leg, east_m=100)], 300, 59, {}
    while True:
        speed = rng.choice((21, 40.9, 59, 71., 0, rng.uniform(5, 90)))
        named = {name: value for name, value in dict(final_speed_mps=rng.choice((None, 0, 0., 46.2, 20, rng.uniform(5, 60))),
                                                     lateral_accel_mps2=rng.choice((2.4, 1, rng.uniform(.5, 5)))).items() if rng.random() < .7}
        altitude = rng.choice((300, 150, 600., rng.uniform(20, 700)))
        if rng.random() < .1:
            yield 'site', rng.choice(('VP004', 'VP009', 'VP017')), altitude, speed, named.get('final_speed_mps')
        else:
            yield 'route', route(rng), altitude, speed, named


def route(rng):
    """Bends of every kind: straight on, nearly straight on, back on itself, legs of no length."""
    north, east, heading, corners = 0., 0., rng.uniform(-pi, pi), []
    for index in range(rng.randrange(1, 9)):
        leg = rng.choice((0., 1., 3., 60, 400, rng.uniform(5, 4000), rng.uniform(300, 4000)))
        heading += rng.choice((0., .017, .0175, pi, -pi, pi / 2, rng.uniform(-1, 1), rng.uniform(-pi, pi), rng.gauss(0, .02)))
        north, east = north + leg * cos(heading), east + leg * sin(heading)
        if rng.random() < .1:
            north, east = round(north), round(east)
        corners.append(dict(id=f'WP_{index}', label=rng.choice(('탄천', '한강 경유점 1', '')), label_en='Fix', north_m=north, east_m=east))
    return corners


def run(case):
    from solutions.aam.aircraft_analysis.vehicle_twin import seoul_site
    kind, given, altitude, speed, more = case
    if kind == 'site':
        site = seoul_site.cached_site((Path('data/simulation/examples/seoul_uam/vertiports.json').resolve(),), given)
        return site['route'], seoul_site.route_waypoints(site, altitude, speed, final_speed_mps=more), (
            seoul_site.CEILING_M, seoul_site.FINAL_TURN_ACCEL_MPS2, seoul_site.metres_per_degree(site['origin']['latitude']))
    points = seoul_site.route_waypoints({'route': {'corners': given}}, altitude, speed, **more)
    assert not any(point is corner for point in points for corner in given), 'the corners of the site are never handed out'
    return points
