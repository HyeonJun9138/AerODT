"""foundation/geodesy.py, and the spherical distance and bearing of the route planning."""


def cases(rng, count):
    yield from (('from_ecef', ((0., 0., 6356752.),)), ('from_ecef', ((0., 0., -6356800.),)), ('from_ecef', ((1e-7, 0., 0.),)),
                ('distance', ((90., 0.), (-90., 0.))), ('distance', ((0., 0.), (0., 180.))), ('distance', ((37.5, 127.), (37.5, 127.))),
                ('bearing', ((37.5, 127.), (37.5, 127.))), ('bearing', ((0., 0.), (-1e-18, 0.))))
    while True:
        latitude, longitude = rng.choice(((37.5+rng.gauss(0, .3), 127.+rng.gauss(0, .3)),
                                          (rng.uniform(-90, 90), rng.uniform(-180, 180))))
        altitude = rng.choice((0., rng.uniform(-100, 1000), rng.uniform(4e5, 4e7)))
        near = latitude+rng.gauss(0, .02), longitude+rng.gauss(0, .02)
        yield rng.choice((('to_ecef', (latitude, longitude, altitude)),
                          ('from_ecef', (tuple(rng.uniform(-7e6, 7e6) for _ in range(3)),)),
                          ('velocity_ecef', (latitude, longitude, rng.uniform(-360, 720), rng.uniform(0, 8000), rng.uniform(-10, 10))),
                          ('distance', ((latitude, longitude), near)), ('bearing', ((latitude, longitude), near)),
                          ('distance', ((latitude, longitude), (rng.uniform(-90, 90), rng.uniform(-180, 180))))))


def run(case):
    name, arguments = case
    if name == 'distance':
        try:
            from foundation.native import load
        except ImportError:
            from models.flight_plan import haversine_m
            return haversine_m(*arguments)
        return load('geodesy').great_circle_distance(*arguments[0], *arguments[1])
    if name == 'bearing':
        try:
            from foundation.native import load
        except ImportError:
            from engine.simulation.mission_phases import _bearing
            return _bearing(*arguments)
        return load('geodesy').initial_bearing(*arguments[0], *arguments[1])
    from foundation import geodesy
    return getattr(geodesy, name)(*arguments)
