"""engine/live_twin/domains/satellite/visibility.py: which satellites a screen could see."""
import math

ODD = (math.nan, math.inf, -math.inf, 0., -0., 0, 90., -90., 180., -180., 360., 540., -541.)


def view(rng):
    south, west = rng.choice((37.3, -90., 0, rng.uniform(-90, 85))), rng.choice((126.7, -180., 170, rng.uniform(-180, 175)))
    box = dict(lamin=south, lamax=south + rng.choice((.5, 5, 0., rng.uniform(0, 60))), lomin=west, lomax=west + rng.choice((.6, 9, 0., rng.uniform(0, 200))))
    if rng.random() < .04:
        box[rng.choice(tuple(box))] = rng.choice((math.nan, math.inf, -math.inf))
    if rng.random() < .1:  # the order of the fields and others beside them do not matter
        box = dict(reversed(box.items()), zoom=5)
    if rng.random() < .06:
        for name in rng.sample(('lamin', 'lamax', 'lomin', 'lomax'), rng.randrange(1, 4)):
            del box[name]
    return box


def cases(rng, count):
    whole = dict(lamin=37.3, lamax=37.8, lomin=126.7, lomax=127.3)
    for height in (None, math.nan, math.inf, -math.inf, 0, 0., -10., -.5, -1e-9, 1e-9, 1, 550e3, 35786e3, 1e300):
        yield 'horizon_angle_deg', (height,), {}
        yield 'over_view', (whole, 57., 127., height), {}
    for box in (None, {}, dict(whole, lamin=None), dict(whole, lomax='9')):
        yield 'over_view', (box, 0, 0, 550e3), {}
        yield 'over_view', (box, math.nan, 0., None), dict(margin_deg=200.)
        yield 'separation_deg', (box, math.nan, 5.), {}
        yield 'separation_deg', (box, 10., 5.), {}
    for wrong in (None, 'north', [1.]):
        yield 'separation_deg', (whole, wrong, 127.), {}
        yield 'over_view', (whole, 37., wrong, 550e3), {}
        yield 'over_view', (whole, 37., 127., 550e3, wrong), {}
    yield 'horizon_angle_deg', ('high',), {}
    for beyond in (-1e-3, -5e-4, -1e-9, 0., 1e-9, 5e-4, 1e-3):  # a height from which the horizon lies about where the view begins
        height = 6371008.8 / math.cos(math.radians(57. - whole['lamax'] + beyond)) - 6371008.8
        for margin in ({}, dict(margin_deg=-1.), dict(margin_deg=5e-4)):
            yield 'over_view', (whole, 57., 127., height), margin
    for low, high, longitude in ((170., 180., -175.), (-180., -170., 175.), (0., 180., -90.), (-90., 90., 180.), (10., 20., 195.), (10., 10., -170.), (10., 20., 740.)):
        yield 'separation_deg', (dict(lamin=0., lamax=1., lomin=low, lomax=high), 0.5, longitude), {}
    while True:
        latitude = rng.choice((rng.uniform(-90, 90), rng.uniform(-90, 90), rng.uniform(30, 45), 37.3))
        longitude = rng.choice((rng.uniform(-180, 180), rng.uniform(-180, 180), rng.uniform(110, 140), 126.7, rng.uniform(-720, 720)))
        if rng.random() < .05:
            latitude, longitude = rng.choice((latitude, rng.choice(ODD))), rng.choice((longitude, rng.choice(ODD)))
        height = rng.choice((rng.uniform(1.5e5, 2e6), rng.uniform(1.5e5, 2e6), 35786e3, rng.uniform(0, 4e7), rng.choice((None, 0, -5., math.nan))))
        box = view(rng)
        south, north, west, east = sides = [box.get(name, 0.) for name in ('lamin', 'lamax', 'lomin', 'lomax')]
        if rng.random() < .3 and all(map(math.isfinite, sides)):  # under the view, on its corner, and on the other side of the earth
            latitude, longitude = rng.choice(((rng.uniform(south, north), rng.uniform(west, east)), (rng.choice((south, north)), rng.choice((west, east))),
                                              (latitude, (west + east) / 2 + 180 + rng.uniform(-2, 2))))
        kind = rng.random()
        if kind < .1:
            yield 'horizon_angle_deg', (height,), {}
        elif kind < .5:
            yield 'separation_deg', (box, latitude, longitude), {}
        elif kind < .8:
            yield 'over_view', (box, latitude, longitude, height), rng.choice(({}, dict(margin_deg=3), dict(margin_deg=rng.choice((-4., 0., 25., math.nan)))))
        else:
            yield 'over_view', (box,), dict(latitude_deg=latitude, longitude_deg=longitude, altitude_m=height)


def run(case):
    from engine.live_twin.domains.satellite import visibility
    name, arguments, named = case
    try:
        return getattr(visibility, name)(*arguments, **named)
    except TypeError:  # the wording is the binding's own
        return 'TypeError'
