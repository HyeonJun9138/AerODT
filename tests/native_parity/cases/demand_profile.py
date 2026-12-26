"""models/demand_profile.py: the passengers of a day by hour and direction, in whole persons."""

STRICT_NUMBERS = True  # the rows and the summary are served as JSON text, where 5 and 5.0 are two things
MOST_TRIPS = 9007199254740991  # what a timetable request may ask for: 2**53 - 1
SEOUL = {'VP001': (.047, .045), 'VP002': (.055, .049), 'VP003': (.026, .028), 'VP004': (.025, .023), 'VP005': (.074, .074),
         'VP006': (.028, .032), 'VP007': (.038, .036), 'VP008': (.041, .040), 'VP009': (.050, .061), 'VP010': (.030, .032),
         'VP011': (.063, .069), 'VP012': (.055, .048), 'VP013': (.098, .075), 'VP014': (.046, .047), 'VP015': (.048, .057),
         'VP016': (.031, .040), 'VP017': (.048, .047), 'VP018': (.0472, .0472)}

# Whole days with hours that floor to more people than they hold: how many people, then the departure and arrival share of
# each deck. Each shows something else in how one is taken back: from whom, whether he had one, how the shares are rounded, and
# in the last day two of the same hour.
OVERFULL = (
    (59, (1., 1.00000001), (.05, 1.), (1., 1.00000001)),
    (66, (.03, 1.00000001), (1.00000001, 1.00000001), (1., 1.00000001)),
    (74, (1., 1.), (.05, .05), (1., 1.), (1., 1.)),
    (104, (1.000000003, 1.), (1.000000003, 1.000000003), (.03, 1.000000003)),
    (143, (1.000000001, 1.), (.03, 1.), (1.000000001, 1.000000001)),
    (81, (1., 1.), (.05, 1.), (1., 1.), (.05, 1.)),
)
# Cabins that are too few for everybody they are owed to: the size of one, then hour, leg and people. In the first two the most
# owed is served first, in the third equal ones by name, in the last two the way back counts when it is owed something itself.
SHORT_OF_CABINS = (
    (4, (2, 'CA', 1), (3, 'CA', 2), (4, 'AC', 1), (5, 'AC', 1), (6, 'CA', 3), (6, 'CB', 2), (7, 'CA', 3), (7, 'CB', 1),
     (8, 'AB', 1), (8, 'BA', 6), (9, 'AC', 2), (10, 'CB', 4), (11, 'BA', 5), (11, 'BC', 1), (11, 'CA', 3)),
    (2, (5, 'BC', 1), (5, 'CA', 6), (6, 'BA', 5), (6, 'CB', 1), (7, 'CA', 3), (8, 'BC', 1), (10, 'AC', 4), (10, 'CB', 6),
     (11, 'BA', 1)),
    (2, (0, 'CA', 1), (1, 'BA', 1), (1, 'AB', 1), (1, 'AC', 1), (1, 'BC', 1), (2, 'AB', 1), (2, 'BC', 1), (3, 'BC', 1),
     (3, 'CA', 1), (4, 'BC', 1), (4, 'CA', 1), (5, 'AB', 1), (5, 'CA', 1), (6, 'BA', 1), (6, 'BC', 1), (6, 'CA', 1)),
    (3, (0, 'AB', 1), (2, 'AB', 1), (5, 'BA', 3)),
    (4, (4, 'AB', 1), (6, 'BA', 2)),
)


def cases(rng, count):
    yield from captured()  # the calls of whole timetable requests on the Seoul network
    yield from edges()
    kinds = (planned, planned, planned, planned, drifting, allocated, allocated, windows, windows, grouped, grouped, grouped)
    while True:
        yield rng.choice(kinds)(rng)


def edges():
    yield 'constants', (), {}
    for start, end in ((390, 1290), (0, 1440), (0, 1439), (1380, 60), (405, 375), (540, 540), (0, 0), (1439, 1440), (1439, 0),
                       (370, 390), (-30, 30), (1500, 1560), (1441, 1440), (390.9, 1290.2), ('390', '1290'), (True, 61)):
        yield 'window_hours', (start, end), {}
        yield 'window_share', (start, end), {}
        for trips in (0, 1, -5, 67500, 67500.9, '800', MOST_TRIPS):
            yield 'window_demand', (trips, start, end), {}
            yield 'hourly_trips', (trips, start, end), {}
    for name in ('window_hours', 'window_share'):
        for start, end in ((None, 60), (60, None), ('x', 60), (float('nan'), 60), (float('inf'), 60)):
            yield name, (start, end), {}
    for trips in (None, 'many', float('nan'), [5]):
        yield 'window_demand', (trips, 390, 1290), {}
        yield 'hourly_trips', (trips, 390, 1290), {}
    three = [dict(vertiport=deck, departure_share=share, arrival_share=share)
             for deck, share in (('A', .5), ('B', .3), ('C', .2))]
    line = [{'from': 'A', 'to': 'B'}, {'from': 'B', 'to': 'C'}]
    for weights in ([], three[:1], three[:2], three, [{}], [dict(three[0]), {'departure_share': 1}], None, [('A', 1, 1)],
                    [None], [dict(row, departure_share='much') for row in three],
                    [dict(row, arrival_share=[1]) for row in three],
                    [dict(row, departure_share=0) for row in three], [dict(row, arrival_share=None) for row in three],
                    [dict(row, departure_share=-row['departure_share']) for row in three], tuple(three), three+three[:1]):
        for pairs in ([], None, line, tuple(line), [{'from': 'A'}, {'to': 'B'}, {}], [('A', 'B')], [{'from': 'B', 'to': 'B'}],
                      [{'from': 'A', 'to': 'Z'}], 5):
            yield 'od_allocation', (weights, pairs), {}
    for legs in ([], (), {}, [('A', 'B')], {('A', 'B'): 1, ('C', 'B'): 2}, {('B', 'A')}, [['B', 'C']], ['AB', 'CB'], 5):
        for name in ('od_allocation', 'od_shares'):
            yield name, (three, line), dict(available_legs=legs)
    for rate in (0, 1, 1.0, 2, -1, .85, '0.5', True, float('nan'), float('inf'), None, 'most'):
        yield 'od_allocation', (three, line), dict(redistribution_rate=rate)
    # A to B takes over just so much of the travel from C to B that it ends level with A to C: only their names order the two.
    level = [dict(vertiport='A', departure_share=3., arrival_share=4.),
             dict(vertiport='B', departure_share=3., arrival_share=2.),
             dict(vertiport='C', departure_share=4., arrival_share=4.)]
    flown = [('A', 'B'), ('A', 'C'), ('B', 'C')]
    yield 'od_allocation', (level, line+[{'from': 'A', 'to': 'C'}]), dict(available_legs=flown, redistribution_rate=.75)
    endless = [dict(three[0], departure_share=float('inf')), three[1]]  # refused before it gets here; nobody travels then
    yield 'od_allocation', (endless, line), {}
    yield 'demand_plan', (), dict(daily_trips=900, weights=endless, pairs=line, start_minutes=390, end_minutes=1290)
    whole = dict(daily_trips=10_000, weights=three, pairs=line, start_minutes=390, end_minutes=1290)
    yield 'demand_plan', (), whole
    for change in (dict(daily_trips=None), dict(start_minutes=None), dict(end_minutes='late'), dict(weights=None),
                   dict(pairs=None), dict(daily_trips=0), dict(daily_trips=-3), dict(daily_trips=-3, in_window=True),
                   dict(end_minutes=390), dict(end_minutes=390, in_window=True), dict(weights=[]), dict(weights=[], pairs=[]),
                   dict(daily_trips=1), dict(daily_trips=1, in_window=True), dict(daily_trips=12.7, in_window=True),
                   dict(in_window=1), dict(in_window=None), dict(daily_trips='15', in_window=True),
                   dict(daily_trips=MOST_TRIPS), dict(daily_trips=MOST_TRIPS, in_window=True),
                   dict(available_legs=[('A', 'B')]), dict(available_legs=[]), dict(redistribution_rate=0),
                   dict(redistribution_rate=1)):
        yield 'demand_plan', (), {**whole, **change}
    for people, *shares in OVERFULL:
        decks = 'ABCD'[:len(shares)]
        weights = [dict(vertiport=deck, departure_share=out, arrival_share=back) for deck, (out, back) in zip(decks, shares)]
        pairs = [{'from': a, 'to': b} for a in decks for b in decks]
        yield 'demand_plan', (), dict(daily_trips=people, weights=weights, pairs=pairs, start_minutes=0, end_minutes=1440,
                                      in_window=True)
    for size, *shown in SHORT_OF_CABINS:
        yield 'cabin_groups', ([{'hour': hour, 'service_hour': hour, 'from': leg[0], 'to': leg[1], 'passengers': people}
                                for hour, leg, people in shown], size), {}
    rows = [{'hour': 7, 'service_hour': 7, 'from': 'A', 'to': 'B', 'passengers': 5},
            {'hour': 8, 'service_hour': 8, 'from': 'B', 'to': 'A', 'passengers': 3}]
    for size in (0, 1, 2, 4, 1000, True, False, -2, MOST_TRIPS):
        yield 'cabin_groups', ([], size), {}
        yield 'cabin_groups', (rows, size), {}
    for key in ('service_hour', 'passengers', 'from', 'to'):
        yield 'cabin_groups', ([rows[0], {name: value for name, value in rows[1].items() if name != key}], 4), {}
    yield 'cabin_groups', (None, 4), {}
    yield 'cabin_groups', ((), 4), {}
    yield 'cabin_groups', (tuple(rows), 4), {}
    yield 'cabin_groups', (tuple(rows), 1), {}
    yield 'cabin_groups', ([dict(row, passengers=0) for row in rows], 4), {}


def names_of_decks(rng, count):
    """Names whose order as text is not their order as numbers."""
    pool = rng.choice(([f'VP{number:03d}' for number in range(1, 25)], [f'G{number}' for number in range(1, 25)],
                       ['강남', '용산', 'Z', 'a', 'B', '', 'VP2', 'VP10', 'vp1', '\U0001F681', '\uFF21', 'é']
                       + [f'D{number}' for number in range(12)]))
    return rng.sample(pool, count)


def share(rng, like):
    return like if rng.random() < .8 else rng.choice((0, 0., 1, .5, None, '', '0.25', ' 1 ', True, rng.random()))


def weights_of(rng, decks):
    kind = rng.choice(('equal', 'seoul', 'random', 'random', 'thin', 'odd'))
    rows = []
    for deck in decks:
        out, back = {'equal': (1/3, 1/3), 'seoul': rng.choice(list(SEOUL.values())), 'random': (rng.random(), rng.random()),
                     'thin': (rng.choice((0., 1e-9, 1.)), rng.choice((0., 1e-9, 1.))),
                     'odd': (share(rng, rng.random()), share(rng, rng.random()))}[kind]
        rows.append(dict(vertiport=deck, departure_share=out, arrival_share=back))
        if kind == 'odd' and rng.random() < .1:
            del rows[-1][rng.choice(('departure_share', 'arrival_share'))]
    if decks and rng.random() < .05:  # the last row of a deck counts, in the place of the first
        rows.append(dict(vertiport=rng.choice(decks), departure_share=rng.random(), arrival_share=rng.random()))
    return rows


def pairs_of(rng, decks):
    chance = rng.choice((0., .15, .4, .8, 1., 1.))
    pairs = [{'from': a, 'to': b} if rng.random() < .6 else {'from': b, 'to': a}
             for index, a in enumerate(decks) for b in decks[index+1:] if rng.random() < chance]
    if decks and rng.random() < .1:
        pairs += [{'from': decks[0], 'to': decks[0]}, {'from': decks[0], 'to': 'elsewhere'}, *pairs[:1]]
    rng.shuffle(pairs)
    return pairs


def legs_of(rng, pairs):
    """Nothing, or the directions a route was found for: the keys of a dict, as the timetable hands them over, or a list."""
    if rng.random() < .5:
        return {}
    chance = rng.choice((.3, .7, .95))
    legs = [leg for pair in pairs for leg in ((pair['from'], pair['to']), (pair['to'], pair['from'])) if rng.random() < chance]
    return {'available_legs': rng.choice((dict.fromkeys(legs, 0), legs, [list(leg) for leg in legs], set(legs)))}


def rate_of(rng):
    return {} if rng.random() < .8 else {'redistribution_rate': rng.choice((0, 0., 1, .5, 3, -.2, rng.random()))}


def trips_of(rng):
    return rng.choice((rng.randrange(0, 12), rng.randrange(1, 60), rng.randrange(60, 3000), rng.randrange(3000, 80000), 67500,
                       int(10**rng.uniform(5, 8)), rng.choice((int(10**rng.uniform(8, 15.95)), MOST_TRIPS-rng.randrange(5)))))


def window_of(rng):
    if rng.random() < .3:
        return 390, 1290
    start, end = rng.randrange(1440), rng.randrange(1440)
    if rng.random() < .4:
        start, end = start//30*30, end//30*30
    if rng.random() < .03:
        start, end = start-1440*rng.randrange(-1, 2), end+1440*rng.randrange(-1, 2)
    return start, end


def question(rng, decks):
    pairs = pairs_of(rng, decks)
    start, end = window_of(rng)
    return dict(daily_trips=trips_of(rng), weights=weights_of(rng, decks), pairs=pairs, start_minutes=start, end_minutes=end,
                **legs_of(rng, pairs), **rate_of(rng))


def planned(rng):
    asked = question(rng, names_of_decks(rng, rng.choice((0, 1, 2, 2, 3, 3, 4, 5, 7, 12, 18))))
    if rng.random() < .1:
        return 'demand_rows', (), asked
    if rng.random() < .5:
        asked['in_window'] = rng.random() < .8
    if rng.random() < .3:
        return 'plan_and_groups', (rng.choice((1, 2, 4, 6, 8)),), asked
    return 'demand_plan', (), asked


def drifting(rng):
    """Few people an hour on uneven legs: what was rounded up is owed in the next hour, now and then more than it holds."""
    decks = names_of_decks(rng, rng.randrange(3, 7))
    near = rng.choice((1., 1., 1.000000001, 1.000000003, 1.00000001))  # level or not once it is rounded to nine digits
    shares = rng.choice(((1., near, .1, .01), (1., near, near, rng.choice((.01, .03, .05, .1)))))
    weights = [dict(vertiport=deck, departure_share=rng.choice(shares), arrival_share=rng.choice(shares)) for deck in decks]
    pairs = [{'from': a, 'to': b} for index, a in enumerate(decks) for b in decks[index+1:] if rng.random() < .9]
    return 'demand_plan', (), dict(daily_trips=rng.randrange(20, 400), weights=weights, pairs=pairs, start_minutes=0,
                                   end_minutes=1440, in_window=True)


def allocated(rng):
    asked = question(rng, names_of_decks(rng, rng.choice((0, 1, 2, 3, 4, 6, 9, 18))))
    named = {key: value for key, value in asked.items() if key in ('available_legs', 'redistribution_rate')}
    return rng.choice(('od_allocation', 'od_allocation', 'od_shares')), (asked['weights'], asked['pairs']), named


def windows(rng):
    name, window = rng.choice(('window_hours', 'window_share', 'window_demand', 'hourly_trips')), window_of(rng)
    return name, ((trips_of(rng), *window) if name in ('window_demand', 'hourly_trips') else window), {}


def grouped(rng):
    decks = names_of_decks(rng, rng.choice((2, 2, 3, 4, 5, 8)))
    first, hours = rng.choice((-3, 0, 6, 21)), rng.randrange(1, 13)
    chance, most = rng.choice((.2, .8, 1.)), rng.choice((1, 2, 3, 6, 12, 45, 45, 900, 10**6, 10**12))
    rows = [{'hour': hour % 24, 'service_hour': hour, 'from': a, 'to': b, 'passengers': rng.randint(1, most)}
            for hour in range(first, first+hours) for a in decks for b in decks if a != b and rng.random() < chance]
    if rows and rng.random() < .2:  # the same hour and direction twice, and nobody at all
        rows += [dict(rng.choice(rows)), dict(rng.choice(rows), passengers=0)]
    if rng.random() < .5:
        rng.shuffle(rows)
    return 'cabin_groups', (rows, rng.choice((2, 2, 4, 4, 6, 8, 3, 50, 10**7))), {}


def run(case):
    from models import demand_profile
    name, arguments, named = case
    if name == 'constants':
        constants = ('SCHEMA_VERSION', 'SOURCE', 'OD_REDISTRIBUTION_RATE', 'HOURLY_DEPARTURE_PCT', 'HOURLY_ARRIVAL_PCT')
        return [getattr(demand_profile, constant) for constant in constants], demand_profile.describe()
    if name == 'plan_and_groups':
        plan = demand_profile.demand_plan(**named)
        return plan, demand_profile.cabin_groups(plan['rows'], *arguments)
    answer = getattr(demand_profile, name)(*arguments, **named)
    if name == 'cabin_groups':
        return answer, answer is arguments[0]
    if name == 'od_allocation':  # nobody serves these sums; that of no legs is the whole number 0 in Python
        return {key: float(value) if key.endswith('_share') else value for key, value in answer.items()}
    return answer
