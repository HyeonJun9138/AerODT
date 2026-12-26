"""intelligence/prediction/uam/uam_features.py: what the learned forecast sees of an aircraft and its active target."""
import math
import types

START = 1766534400.


def cases(rng, count):
    yield 'constants',
    for entity, intent in captured('uam_trajectory')[::3]:  # aircraft of a real day with their intent
        yield 'kept', entity, intent, rng.uniform(0, 900), rng.choice((None, .2, .5, 1., 2.6))
    while True:
        pick = rng.random()
        if pick < .1:
            yield 'local_position', (37.5+rng.gauss(0, .2), 127+rng.gauss(0, .2), rng.choice((300, 300.5, None)))
        elif pick < .2:
            point = [rng.uniform(-3e4, 3e4), rng.uniform(-3e4, 3e4), rng.uniform(0, 600)]
            yield 'local_to_ecef', (rng.choice((tuple, list))(point),)
        elif pick < .25:
            yield 'route_points', [(waypoint(rng)) for _ in range(rng.randrange(5))]
        else:
            yield 'feature_sample', sample(rng)


def waypoint(rng, here=(37.55, 127., 300.)):
    start = tuple(value+rng.gauss(0, spread) for value, spread in zip(here, (.01, .01, 30)))
    end = rng.choice((start, tuple(value+rng.gauss(0, spread) for value, spread in zip(start, (.01, .01, 30))), (start[0], start[1], start[2]-40)))
    return dict(start=start, end=end, speed_mps=rng.choice((0, 20, 55., rng.uniform(0, 60))), phase='cruise')


def sample(rng):
    here = (37.55+rng.gauss(0, .1), 127.+rng.gauss(0, .1), rng.choice((300, rng.uniform(0, 600))))
    entity = dict(latitude_deg=here[0], longitude_deg=here[1], altitude_m=here[2], velocity_ecef_mps=tuple(rng.uniform(-60, 60) for _ in range(3)),
                  heading_deg=rng.choice((0, 90, 270., 269.9999999, 359.99, rng.uniform(0, 360))), pitch_deg=rng.choice((None, 0, rng.uniform(-30, 30))),
                  roll_deg=rng.choice((None, 0, rng.uniform(-60, 60))), state_time=START+rng.uniform(0, 86400))
    points = [waypoint(rng, here) for _ in range(rng.choice((1, 1, 1, 2, 0)))]
    elapsed, previous = rng.choice((0, 12, rng.uniform(-5, 900))), None
    if rng.random() < .8:
        gap = rng.choice((.2, .5, 1., 2.5, 2.5000001, 1e-6, 1e-7, 0., -.2, 30, rng.uniform(0, 3)))
        row = tuple(rng.uniform(-180, 180) for _ in range(21))
        previous = (entity['state_time']-gap, row) if rng.random() < .5 else (entity['state_time']-gap, row, ('key', 1))
    if rng.random() < .1:
        entity.update(rng.choice(({'velocity_ecef_mps': None}, {'heading_deg': None}, {'latitude_deg': None}, {'velocity_ecef_mps': (1., 2.)},
                                  {'longitude_deg': math.inf}, {'altitude_m': math.nan}, {'velocity_ecef_mps': (math.inf, 0., 0.)}, {'pitch_deg': math.nan},
                                  {'velocity_ecef_mps': ('1', 2, 3)}, {'altitude_m': 1e308, 'latitude_deg': 1e308})))
    if rng.random() < .03:
        elapsed = rng.choice((None, math.nan, math.inf))
    if rng.random() < .03 and points:
        points[0].update(rng.choice(({'speed_mps': math.nan}, {'end': (37., math.inf, 1.)}, {'start': (37., 127.)}, {'speed_mps': None})))
    return entity, points, elapsed, previous


def run(case):
    from engine.contracts.prediction import PredictionWaypoint, UamPredictionIntent
    from intelligence.prediction.uam import uam_features
    way, *rest = case
    if way == 'constants':
        return (uam_features.ORIGIN_LAT, uam_features.ORIGIN_LON, uam_features.METRES_PER_DEGREE, uam_features.LONGITUDE_SCALE,
                uam_features.INPUT_QUALITY)
    if way in ('local_position', 'local_to_ecef'):
        return getattr(uam_features, way)(*rest[0])
    if way == 'kept':
        entity, intent, elapsed, gap = rest
        entity, intent = rebuild(entity), rebuild(intent)
        first = uam_features.feature_sample(entity, intent, elapsed)
        if first is None or gap is None:
            return first
        return first, uam_features.feature_sample(entity, intent, elapsed+gap, (entity.state_time-gap, (*first[:4], first[4]+2, first[5]-1, -first[6], *first[7:])))
    points = tuple(PredictionWaypoint(**point) for point in (rest[0] if way == 'route_points' else rest[0][1]))
    if way == 'route_points':
        return uam_features.route_points(types.SimpleNamespace(waypoints=points))
    entity, _, elapsed, previous = rest[0]
    return uam_features.feature_sample(types.SimpleNamespace(**entity), types.SimpleNamespace(waypoints=points), elapsed, previous)
