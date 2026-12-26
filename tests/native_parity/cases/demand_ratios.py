"""models/demand_ratios.py: the reference shares of demand by deck, and the weights the setup panel shows."""
from types import SimpleNamespace

STRICT_NUMBERS = True  # the panel gets the defaults as JSON text, where 100 and 100.0 are two things
PLACES = ('여의도', '잠실', '상암', '용산', '목동', '미아', '봉천', '사당', '성수', '연신내', '천호', '광화문', '강남', '가산',
          '마곡', '망우', '수서')
NUMBERS = (0, 100, 5, 15, 125, 135, 4.999999999999999, 14.999999999999998, 95, 94.99999999999999, 295, 304.9, 305, -4, -5, -5.1, -15,
           1e300, -1e300, 123, 0., -0., True, False, float('inf'), float('-inf'), float('nan'), 10**400, '120', ' 137.5 ', '1e2', 'nan',
           'inf', '', 'nonsense', None, [], {}, (5,), b'7')


COMMAS = True


def cases(rng, count):
    yield from captured()
    yield 'constants', (), {}
    for number in NUMBERS:
        yield 'clamp_weight', (number,), {}
    for share in (None, 0, 0., .047, 1, -.1, 5., 1e308):
        for average in (None, 0, 0., .0472, 1, 1e-308, -.05):
            yield 'weight_of', (share, average), {}
    for shares in ({}, {'a': 0}, {'a': 0, 'b': -1.}, {'a': 3, 'b': 4}, {'a': .1, 'b': .2, 'c': .3, 'd': 0.}, {'a': 1., 'b': .1, 'c': 1e16}):
        yield 'average_share', (shares,), {}
    for vertiports in (None, [], (), [{}], [{'id': 'VP1'}], [{'name': '강남'}], [{'id': '', 'name': '강남'}], [{'id': 7, 'name': '강남'}],
                       [{'id': 'VP1', 'name': None}], [{'id': 'VP1', 'name': ''}], [{'id': 'VP1', 'name': 5}],
                       [{'id': 'VP1', 'name': '영등포\u00B7여의도'}], [SimpleNamespace(id='VP1', name='목동')], [SimpleNamespace(id='VP1')],
                       [SimpleNamespace(name='목동')], [SimpleNamespace(id='VP1', name=None)], [SimpleNamespace()], 5):
        yield 'defaults_for', (vertiports,), {}
    for name in ('shares', 'validate', 'summary'):
        for weights in ({}, {'A': {}}, {'A': None}, {'A': []}, {'A': [1]}, {'A': {'departure': 0, 'arrival': 0}},
                        {'A': {'departure': '30'}}, {'A': {'departure': 'x'}}, {'A': {'departure': None}},
                        {'A': {'arrival': float('nan')}}, {'A': {'arrival': float('inf')}}, {1: {'departure': 30}}, None,
                        'text', [1]):
            yield name, (weights,), {}
            for scope in (None, [], ['A'], ('A', 'B', 'A'), {'B': 1}, [1], 'AB'):
                yield name, (weights, scope), {}
    middle = dict(zip('ABCDEFG', (10, 30, 50, 290, 300, 300, 300)))  # n/128: just between two numbers of six decimals
    yield 'summary', ({deck: {'departure': weight, 'arrival': 310-weight} for deck, weight in middle.items()},), {}
    yield 'summary', ({deck: {'departure': 100, 'arrival': weight} for deck, weight in middle.items()},), {}
    while True:
        yield rng.choice((clamped, clamped, weighed, averaged, defaults, defaults, shared, shared, cleaned, summed, summed, summed))(rng)


def number(rng):
    return rng.choice((rng.randrange(0, 31)*10, rng.randrange(-50, 400), rng.uniform(-50, 400), rng.randrange(0, 61)*5,
                       rng.randrange(0, 61)*5+rng.choice((-1e-13, 1e-13)), rng.choice(NUMBERS)))


def clamped(rng):
    return 'clamp_weight', (number(rng),), {}


def weighed(rng):
    average = rng.choice((0.04723529411764706, rng.random(), rng.random()*.1, 1))
    return 'weight_of', (rng.choice((None, 0, rng.random()*.1, average*rng.randrange(0, 61)/20, 1)), average), {}


def averaged(rng):
    shares = {str(index): rng.choice((rng.random(), rng.random()-.5, 0., 1.)) for index in range(rng.randrange(0, 20))}
    return 'average_share', (shares,), {}


def defaults(rng):
    rows = []
    for index in range(rng.randrange(0, 20)):
        row = dict(id=rng.choice((f'VP{index:03d}', f'VP{index:03d}', index, None)),
                   name=rng.choice((rng.choice(PLACES), rng.choice(PLACES), '인천', '', None)))
        if rng.random() < .1:
            del row[rng.choice(('id', 'name'))]
        rows.append(SimpleNamespace(**row) if rng.random() < .2 else row)
    return 'defaults_for', (tuple(rows) if rng.random() < .1 else rows,), {}


def panel(rng, value):
    decks = [f'VP{index}' for index in range(rng.choice((0, 1, 2, 5, 18)))]
    weights = {deck: {direction: value(rng) for direction in ('departure', 'arrival') if rng.random() < .95} for deck in decks}
    if rng.random() < .1 and decks:
        weights[rng.choice(decks)] = rng.choice((None, {}))
    scope = rng.choice((None, None, decks, decks[::-1], decks[:3], [*decks[:2], 'VP99'], [*decks, *decks[:1]]))
    return weights, scope


def percent(rng):
    return rng.choice((0, 0, 100, 100, 100., rng.randrange(0, 31)*10, rng.uniform(0, 300), '80', -20, rng.randrange(1, 4)))


def shared(rng):
    weights, scope = panel(rng, percent)
    return 'shares', (weights,) if scope is None else (weights, scope), {}


def cleaned(rng):
    weights, scope = panel(rng, number)
    return 'validate', (weights,) if scope is None else (weights, scope), {}


def summed(rng):
    """Whole steps mostly, so that decks share a place in the order and some are silent."""
    weights, scope = panel(rng, rng.choice((lambda rng: rng.choice((0, 0, 100, 100, 200)), lambda rng: 100, percent)))
    names = {deck: rng.choice(PLACES) for deck in weights if rng.random() < .9}
    return 'summary', (weights, scope), rng.choice(({}, {'names': None}, {'names': {}}, {'names': names}, {'names': names}))


def run(case):
    from models import demand_ratios
    name, arguments, named = case
    if name == 'constants':
        constants = ('SCHEMA_VERSION', 'SOURCE', 'DEPARTURE_SHARES', 'ARRIVAL_SHARES', 'PLACE_NAMES', 'DEFAULT_WEIGHT',
                     'WEIGHT_STEP', 'WEIGHT_MIN', 'WEIGHT_MAX', 'DIRECTIONS')
        return [getattr(demand_ratios, constant) for constant in constants], demand_ratios.describe()
    return getattr(demand_ratios, name)(*arguments, **named)
