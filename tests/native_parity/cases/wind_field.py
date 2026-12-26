"""solutions/aam/aircraft_analysis/vehicle_twin/wind_field.py: a flight test's wind, checked, and its gusts."""
from decimal import Decimal

NAN, INF = float('nan'), float('inf')
KINDS = ('steady', 'gust', 'veer', 'turbulence')
INTENSITIES = ('light', 'moderate', 'severe')
# The checked wind is stored with the test: 3 has to stay 3 and 3.0 to stay 3.0.
STRICT_NUMBERS = True
WRONG = dict(
    speed_mps=(-1, -1e-9, 15.0000001, 16, NAN, INF, -INF, True, False, None, '3', [], 10**30, Decimal(3)),
    from_deg=(-361, -360.5, 720.5, 721, NAN, INF, True, None, '270', {}, 10**30, Decimal(3)),
    kind=('storm', '', None, 3, True, [], {}, ['steady'], 'Steady'),
    intensity=('none', '', None, 1, False, [], {}, ('light',)),
    seed=(-1, 2**31, 2**70, 1., True, None, '7', [], NAN))
EDGES = dict(speed_mps=(0, 0., -0., 15, 15., 5e-324), from_deg=(-360, -360., 720, 720., 0, -0., 360, 360., -1, -1e-300, 359.99999999999994),
             kind=KINDS, intensity=INTENSITIES, seed=(0, 2**31 - 1))


def cases(rng, count):
    yield 'words',
    yield 'check',
    for raw in (None, {}, [], 'steady', 0, False, True, ('speed_mps',), {1: 2}, {None: 1}, {'speed': 3}, {'speed_mps': 3, 'profile': 'gust'}):
        yield 'check', raw
    for table in (WRONG, EDGES):
        for name, values in table.items():
            for value in values:
                yield 'check', {name: value}
                yield 'check', dict(setting(rng), **{name: value})
    yield 'check', {'kind': 'storm', 'intensity': []}
    yield 'check', {'kind': [], 'speed_mps': 99}
    for wrong in (dict(kind='steady'), dict(from_deg=270), dict(speed_mps=3), dict(speed_mps=3, from_deg=270, kind='turbulence'),
                  dict(speed_mps=3, from_deg=270, kind='turbulence', intensity='none', seed=1), dict(speed_mps=3, from_deg=270, kind='gust'),
                  dict(speed_mps=3, from_deg=270, kind='veer', intensity='light')):
        yield 'inputs', wrong, []
    for base, intensity, seed in (((3, 4, 0), 'none', 1), ((3, 4, 0), None, 1), ((3, 4, 0), 'light', '7'), ((3, 4, 0), 'light', 3.9),
                                  ((3, 4, 0), 'light', 'x'), (None, 'light', 1), ((3, 'x', 0), 'light', 1), ((3, '4', 0), 'light', 1)):
        yield 'field', base, intensity, seed, [0.]
    # Where a mean wind begins to have a direction of its own.
    for east in (1e-6, 1.0000000000000002e-6, 1.0005e-6, 9.99e-7, -1.0000000000000002e-6):
        yield 'field', (0., east, 0.), 'light', 5, [(12., 5.), (30., 20.)]
    while True:
        kind = rng.randrange(4)
        if kind == 0:
            raw = setting(rng)
            raw = {name: raw[name] for name in rng.sample(list(raw), rng.randrange(len(raw) + 1))}
            for _ in range(rng.choice((0, 0, 1, 2))):
                name = rng.choice(list(WRONG))
                raw[name] = rng.choice(rng.choice((WRONG, EDGES))[name])
            yield 'check', raw
        elif kind == 1:
            yield 'inputs', setting(rng), times(rng)
        else:
            base = [rng.choice((0, 0., -0., rng.uniform(-15, 15), rng.randrange(-15, 16), 1e-7)) for _ in range(3)]
            yield ('field', tuple(base) if rng.random() < .5 else base, rng.choice(INTENSITIES),
                   rng.choice((0, 7, -7, 2**31 - 1, 2**40 + 3, rng.randrange(2**31))), times(rng))


def setting(rng):
    return dict(speed_mps=rng.choice((0, 0., 3, 6, 9, 15, rng.uniform(0, 15), round(rng.uniform(0, 15), 2))),
                from_deg=rng.choice((270, 0, 90, 180, 341, -90, 450., rng.randrange(-360, 721), rng.uniform(-360, 720))),
                kind=rng.choice((*KINDS, 'turbulence', 'turbulence')), intensity=rng.choice(INTENSITIES), seed=rng.randrange(2**31))


def times(rng):
    return [(rng.choice((0, 8., 8, 20, 20., -5., 14, NAN, rng.uniform(0, 30), rng.uniform(0, 3000), rng.randrange(0, 200000) * .02)),
             rng.choice((0, 0., -2., 10, 10., .03, 9.999999, NAN, 300., 1e-9, rng.uniform(0, .05), rng.uniform(0, 12), rng.uniform(0, 12))))
            for _ in range(8)]


def answer(function, *arguments):
    """The text of a TypeError names the function's C++ signature; that it is one stays."""
    try:
        return function(*arguments)
    except TypeError:
        return 'TypeError'


def run(case):
    from solutions.aam.aircraft_analysis.vehicle_twin import wind_field
    kind, *arguments = case
    if kind == 'words':
        return wind_field.KINDS, wind_field.INTENSITIES
    if kind == 'check':
        return wind_field.check_wind(*arguments)
    if kind == 'inputs':
        wind, samples = arguments
        base, name, field = wind_field.wind_inputs(wind)
        return base, name, None if field is None else look(wind_field, field, samples)
    base, intensity, seed, samples = arguments
    field = answer(wind_field.TurbulentWind, base, intensity, seed)
    if field == 'TypeError':
        return field
    if len(samples) == 1:  # a wrong wind that Python took: only that it is taken
        return field.base[:2], field.sigma
    default = wind_field.TurbulentWind(base)
    return look(wind_field, field, samples), default.sigma, default(25.)


def look(wind_field, field, samples):
    assert isinstance(field, wind_field.TurbulentWind) and field.uniform is False
    found = [(field(time), field.at_height(time, height)) for time, height in samples]
    field.uniform = True
    return found, [field.at_height(time, height) for time, height in samples[:2]], field.uniform, field.base, field.sigma, (
        field.vertical_sigma, field.along)
