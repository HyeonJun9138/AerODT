"""engine/simulation/vertiport_capacity.py: drawn decks run full by many procedures, what they add up to, and procedures nobody can use."""
import copy
import json
import math

STRICT_NUMBERS = True  # the study is saved and shown as it is

PATTERNS = ('row', 'row', 'double', 'radial', 'court', 'column', 'flank', 'split')
ROLES = ('takeoff', 'landing', 'both')
# Left out: a list or an object as the name of a rule (TypeError in the reference, its ordinary refusal in C++) and whole numbers beyond a double.
ODD = (None, '', 0, 1, -0.0, 2.5, 1e300, True, False, 'x', '12.5', math.nan, math.inf, -math.inf, -1, -1e-9, 7200, 7200.01, 24, 24.001, 0.999, 30, 31, 40, 41, [], {})
RANGES = dict(hours=(1, 24), landing_s=(5, 900), takeoff_s=(5, 900), fato_buffer_s=(0, 600), stand_buffer_s=(0, 600), taxi_speed_mps=(.2, 15), initial_ready_s=(0, 7200),
              departure_hold_s=(0, 3600), max_hold_s=(0, 14400), demand_per_hour=(.1, 600), load_factor=(0, 1))
FEES = ('landing_fee', 'parking_fee_per_min', 'parking_free_min', 'charging_price_per_kwh', 'energy_per_turn_kwh', 'passenger_fee')
RULES = dict(priority=('arrival_first', 'departure_first', 'fifo'), ground_rule=('one_per_link', 'one_at_a_time', 'free'), fato_rule=('independent', 'one_at_a_time'))
QUICK = [dict(label='교대', seconds=60)]


def cases(rng, count):
    yield from decks()  # first, because a recording may keep only the beginning
    yield from procedures()
    while True:
        what = rng.random()
        if what < .12:
            yield 'validate_operations', broken(rng, operations(rng))
        elif what < .15:
            yield 'validate_fees', broken(rng, fees(rng))
        elif what < .6:
            yield 'template', (template(rng), changes(rng), operations(rng), fees(rng))
        else:
            yield 'analyze', (crossing(rng) if rng.random() < .5 else tee(rng), operations(rng), fees(rng))


def procedures():
    yield 'describe', None
    yield 'constants', None
    for raw in (None, 0, '', [], False, {}, [1], 'x', 5, True):
        yield 'validate_operations', raw
        yield 'validate_fees', raw
        yield 'analyze', (tiny(), raw, None)
        yield 'analyze', (tiny(), dict(hours=1), raw)
        yield 'analyze', (raw, None, None)
    for key in (*RANGES, *RULES, 'turnaround', 'initial_aircraft', 'initial_stands', 'seats', 'more'):
        low, high = RANGES.get(key, (0, 0))
        for value in (*(ODD if key not in RULES else ODD[:-2]), low, high, math.nextafter(low, -1), math.nextafter(high, 1e9), *RULES.get(key, ())):
            yield 'validate_operations', {key: value}
    for key in ('currency', *FEES):
        for value in (*ODD, 1e9, 1000000000.0000001, '원', '원' * 8, '원' * 9, '  '):
            yield 'validate_fees', {key: value}
    for value in (*ODD, '  내림 ', '내' * 30, '내' * 31, ' ' + '내' * 30 + '\u3000', '\u2003', 'a\0b', '😀' * 20 + 'x', '😀' * 21, [1, 'a', None], {'a': 1.5, 'b': "it's"}):
        for key in ('label', 'id', 'charger', 'seconds'):
            step = dict(label='하기', seconds=1)
            yield 'validate_operations', dict(turnaround=[step, dict(step, **{key: value})])
    for steps in ([1], [{}], [None], [dict(label='a')], [dict(label='a', seconds=None, charger=True)], QUICK * 12, QUICK * 13, QUICK + [{'label': '둘', 'charger': 1, 'seconds': -1}]):
        yield 'validate_operations', dict(turnaround=steps)
    for value in (*ODD, 'G1', 'G' * 12, 'G' * 13, '게' * 12, '게' * 13, 'G\0'):
        yield 'validate_operations', dict(initial_stands=[dict(stand='A'), dict(stand=value)])
        yield 'validate_operations', dict(initial_stands=[dict(stand='A', ready_s=value)])
        yield 'validate_operations', dict(initial_stands=[value])
    for stands in ([dict(stand='A')] * 2, [dict(stand='A\0B')] * 2, [dict(stand=f'G{k}') for k in range(40)], [dict(stand=f'G{k}') for k in range(41)]):
        yield 'validate_operations', dict(initial_stands=stands, initial_aircraft=7)
    yield 'validate_operations', dict(initial_stands=[], initial_aircraft=41)
    # Several things wrong at once: the first one named is the one that counts.
    wrong = dict(turnaround=[dict(label='', charger=0, seconds=-1)], initial_aircraft=-1, seats=0, initial_stands=[1], hours=0, landing_s=0, takeoff_s=0, fato_buffer_s=-1, stand_buffer_s=-1,
                 taxi_speed_mps=0, priority='x', ground_rule='x', fato_rule='x', initial_ready_s=-1, departure_hold_s=-1, max_hold_s=-1, demand_per_hour=0, load_factor=2)
    while wrong:
        yield 'validate_operations', copy.deepcopy(wrong)
        yield 'validate_operations', dict(reversed(wrong.items()))
        del wrong[next(iter(wrong))]
    yield 'validate_fees', dict(currency=5, landing_fee=-1)
    # Whole numbers beyond 64 bits.
    for key in ('hours', 'seats', 'initial_aircraft', 'demand_per_hour'):
        for value in (10 ** 30, -10 ** 30, 2 ** 63, -2 ** 63 - 1):
            yield 'validate_operations', {key: value}


def decks():
    yield 'analyze', (tiny(vehicle_d_m=99), dict(hours=0), dict(currency=5))
    yield 'analyze', (tiny(links=[]), dict(hours=0), dict(currency=5))
    yield 'analyze', (tiny(links=[]), None, dict(currency=5))
    # Decks that cannot be operated: no pad, no stand, no way, no charger, a way in and out but for no stand both, a stand lost, a pad lost.
    for key in ('fatos', 'stands', 'nodes', 'links'):
        yield 'analyze', (tiny(**{key: [], **({'links': []} if key != 'links' else {})}), None, None)
    for role in ROLES:
        yield 'analyze', (tiny(fatos=[dict(id='F1', x=0, y=40, role=role)]), None, None)
    dark = [dict(id='G1', x=-20, y=0, charger=False), dict(id='G2', x=20, y=0, charger=False)]
    for stands in (dark, [dict(dark[0], charger=True), dark[1]]):
        for charging in (0, .5):
            yield 'analyze', (tiny(stands=stands), dict(hours=2, initial_aircraft=1, turnaround=[dict(label='충전', seconds=charging, charger=True)]), None)
    ways = tiny()['links']
    for shut in ((1,), (2,), (1, 2), (0,)):
        for turned in (False, True):
            links = [dict(link, direction='forward') if k in shut else link for k, link in enumerate(ways)]
            links = [dict(link, **{'from': link['to'], 'to': link['from']}) if turned and k in shut else link for k, link in enumerate(links)]
            yield 'analyze', (tiny(links=links), dict(hours=1, initial_aircraft=2), None)
    apart = dict(tiny(), fatos=[dict(id='F1', x=0, y=40, role='landing'), dict(id='F2', x=0, y=-40, role='takeoff'), dict(id='F3', x=200, y=0)],
                 links=[*ways, {'id': 'E4', 'from': 'J1', 'to': 'F2'}])
    yield 'analyze', (apart, dict(hours=2), None)
    apart = dict(apart, links=[dict(ways[0]), dict(ways[1], direction='forward'), dict(ways[2]), {'id': 'E4', 'from': 'G2', 'to': 'F2'}])
    yield 'analyze', (apart, dict(hours=2), None)
    apart = dict(apart, links=[dict(ways[0]), dict(ways[1], direction='forward'), {'id': 'E4', 'from': 'G2', 'to': 'F2'}])
    yield 'analyze', (apart, dict(hours=2), None)
    # Every rule with every other, a deck without and with ties, aircraft on it at the start or not, demand or not.
    for priority in RULES['priority']:
        for ground in RULES['ground_rule']:
            for fato in RULES['fato_rule']:
                rules = dict(hours=3, priority=priority, ground_rule=ground, fato_rule=fato)
                for more in ({}, dict(initial_aircraft=2, demand_per_hour=30, max_hold_s=300, taxi_speed_mps=1, turnaround=QUICK), dict(demand_per_hour=6, departure_hold_s=60)):
                    yield 'analyze', (tiny(), {**rules, **more}, None)
                    yield 'template', (dict(pattern='double', stands=6, fatos=2), [], {**rules, **more}, None)
    for hours in (1, 1.0001, 1.5, 2, 2.9999, 3, 3.5, 24):
        yield 'analyze', (tiny(), dict(hours=hours, demand_per_hour=7.3), None)
    for parked in ([], [dict(stand='G2', ready_s=0), dict(stand='G9'), dict(stand='G1', ready_s=7200)], [dict(stand='J1')], [dict(stand='G2'), dict(stand='G1')]):
        for more in ({}, dict(demand_per_hour=600, max_hold_s=0), dict(initial_ready_s=99, departure_hold_s=3600)):
            yield 'analyze', (tiny(), dict(hours=1, initial_stands=parked, initial_aircraft=1, **more), None)
    # A landing and a departure that meet to the second: every time a whole one, the difference moved over the point where the order turns.
    apart = dict(tiny(), fatos=[dict(id='F1', x=0, y=40, role='landing'), dict(id='F2', x=0, y=-40, role='takeoff')], links=[*ways, {'id': 'E4', 'from': 'J1', 'to': 'F2'}])
    for priority in RULES['priority']:
        for ready in (0, 1, 19, 20, 21, 40, 60, 79, 80, 81, 100, 120, 140):
            for deck in (tiny(), apart):
                yield 'analyze', (deck, dict(hours=1, priority=priority, taxi_speed_mps=1, landing_s=20, takeoff_s=20, fato_buffer_s=0, stand_buffer_s=0, turnaround=[dict(label='교대', seconds=80)],
                                             initial_stands=[dict(stand='G1', ready_s=ready)], **(dict(demand_per_hour=60) if ready % 2 else {})), None)
    # The same second for both, on two pads whose taxi ways hinder each other: who goes first decides the rest.
    meeting = dict(apart, vehicle_d_m=20, stands=[*tiny()['stands'], dict(id='G3', x=20, y=10)], links=[*apart['links'], {'id': 'E5', 'from': 'J1', 'to': 'G3'}])
    one_place = {part: [dict(item, x=0, y=0) for item in meeting[part]] for part in ('fatos', 'stands', 'nodes')}
    for priority in RULES['priority']:
        for deck in (meeting, dict(meeting, **one_place)):
            for ready in (155, 160, 165, 180, 185, 190, 215, 220, 225, 235, 240, 245):
                yield 'analyze', (deck, dict(hours=1, priority=priority, taxi_speed_mps=1, landing_s=5, takeoff_s=20, fato_buffer_s=0, stand_buffer_s=0, turnaround=[dict(label='교대', seconds=2000)],
                                             initial_stands=[dict(stand='G1', ready_s=ready)], demand_per_hour=15), None)
    # A whole day on every kind of deck that the map draws, half its stands taken.
    for pattern, gates, pads, size in (('split', 8, 4, 16.0), ('radial', 12, 4, 16.0), ('double', 4, 2, 16.0), ('split', 8, 4, 12.0), ('radial', 8, 4, 12.0), ('row', 4, 1, 12.0)):
        definition = dict(name='시험', latitude=37.5, longitude=127.0, pattern=pattern, gates=gates, vehicle_d_m=size, fatos=[dict(role='both')] * pads)
        for more in ({}, dict(demand_per_hour=25, max_hold_s=240, departure_hold_s=45), dict(ground_rule='one_at_a_time', priority='fifo', hours=5)):
            yield 'preset', (definition, dict(hours=16, initial_aircraft=(gates + 1) // 2) | more)
    # A text of blanks as the id of a step, nothing with a sign.
    for steps in ([dict(label='a', id='  ', seconds=-0.0, charger=True)], [dict(label='a', seconds=s) for s in (.1, .2, .3, .7, 1e-9)]):
        for ground in RULES['ground_rule']:
            yield 'analyze', (tiny(), dict(hours=2, ground_rule=ground, turnaround=steps, fato_buffer_s=-0.0, stand_buffer_s=-0.0, load_factor=-0.0), dict(landing_fee=-0.0))
            yield 'template', (dict(pattern='court', stands=12, fatos=3), [], dict(hours=3, ground_rule=ground, turnaround=steps, demand_per_hour=77.7), None)
    # Everything in one place: no way is longer than nothing.
    for ground in RULES['ground_rule']:
        yield 'analyze', (tiny(fatos=[dict(id='F1', x=0, y=0)], stands=[dict(id='G1', x=0, y=0), dict(id='G2', x=0, y=0)]), dict(hours=1, ground_rule=ground, stand_buffer_s=0, fato_buffer_s=0), None)
    # Nothing leaves within the time, nothing lands within it.
    yield 'analyze', (tiny(), dict(hours=1, departure_hold_s=3600), None)
    yield 'analyze', (tiny(), dict(hours=1, initial_aircraft=2, initial_ready_s=7200, demand_per_hour=600), None)
    yield 'analyze', (tiny(), dict(hours=1, initial_aircraft=2, initial_ready_s=7200), dict(parking_free_min=0))
    yield 'analyze', (tiny(), dict(hours=1, landing_s=900, taxi_speed_mps=.2, demand_per_hour=.1), None)
    # Money beyond a machine's whole numbers, and none.
    yield 'analyze', (tiny(), dict(hours=6), {key: 1e9 for key in FEES})
    yield 'analyze', (tiny(), dict(hours=6), {key: 0 for key in FEES})
    yield 'analyze', (tiny(), dict(hours=2, load_factor=0, turnaround=QUICK), dict(currency='USD', landing_fee=.5, parking_fee_per_min=.1, parking_free_min=0))
    # The end of the wait exactly at, just under and just over the limit.
    for limit in (59.999998, 59.999999, 60, 60.000001, 135, 195, 390):
        yield 'analyze', (tiny(), dict(hours=2, demand_per_hour=60, taxi_speed_mps=1, max_hold_s=limit, turnaround=QUICK), None)
        yield 'analyze', (tiny(), dict(hours=2, demand_per_hour=77.7, taxi_speed_mps=1, max_hold_s=limit, turnaround=QUICK), None)
    for pattern, stands, fatos in (('row', 4, 1), ('court', 12, 3), ('court', 20, 4)):
        yield 'template', (dict(pattern=pattern, stands=stands, fatos=fatos), [], None, None)
    yield 'template', (dict(pattern='court', stands=12, fatos=3), [], dict(hours=6, ground_rule='one_at_a_time'), None)
    yield 'template', (dict(pattern='row', stands=6, fatos=1), [], dict(hours=5, ground_rule='one_at_a_time', demand_per_hour=30), None)
    for definition in captured('vertiport_layout'):
        if isinstance(definition, dict):
            yield 'preset', (definition, dict(hours=2, demand_per_hour=20, initial_aircraft=3))


def tiny(**new):
    """One FATO and two stands on a T."""
    return {'name': 'T', 'vehicle_d_m': 12.0, 'fatos': [dict(id='F1', x=0, y=40)], 'stands': [dict(id='G1', x=-20, y=0), dict(id='G2', x=20, y=0)],
            'nodes': [dict(id='J1', x=0, y=0)], 'links': [{'id': 'E1', 'from': 'F1', 'to': 'J1'}, {'id': 'E2', 'from': 'J1', 'to': 'G1'}, {'id': 'E3', 'from': 'J1', 'to': 'G2'}], **new}


def tee(rng):
    fatos = [dict(id='F1', x=0, y=40, role=rng.choice(('both', 'both', 'landing'))), dict(id='F2', x=rng.choice((0, 30)), y=-40, role=rng.choice(ROLES))]
    deck = tiny(vehicle_d_m=rng.choice((4, 8, 12.0, 20)), fatos=fatos)
    deck['links'].append({'id': 'E4', 'from': 'J1', 'to': 'F2'})
    if rng.random() < .3:
        deck['links'].append({'id': 'E5', 'from': 'G2', 'to': rng.choice(('F1', 'F2'))})
    for stand in deck['stands']:
        stand['charger'] = rng.random() < .9
    return deck


def crossing(rng):
    """Points anywhere, linked anyhow: links cross on the drawing and some lead nowhere."""
    step = rng.choice((1, 10, 10, 20, .37))
    place = lambda: dict(x=rng.randrange(-6, 7) * step, y=rng.randrange(-6, 7) * step)
    deck = dict(name='X', vehicle_d_m=rng.choice((4, 6, 10, 12.0, rng.uniform(4, 30))),
                fatos=[dict(id=f'F{k}', role=rng.choice(ROLES + ('both',)), **place()) for k in range(rng.randrange(1, 5))],
                stands=[dict(id=f'G{k}', charger=rng.random() < .85, **place()) for k in range(rng.randrange(1, 9))],
                nodes=[dict(id=f'J{k}', **place()) for k in range(rng.randrange(1, 6))])
    nodes = [node['id'] for node in deck['nodes']]
    pairs = [(nodes[k], nodes[k + 1]) for k in range(len(nodes) - 1)]
    pairs += [(item['id'], rng.choice(nodes)) for item in deck['fatos'] + deck['stands']]
    everything = nodes + [item['id'] for item in deck['fatos'] + deck['stands']]
    pairs += [tuple(rng.sample(everything, 2)) for _ in range(rng.randrange(0, 5))]
    links, seen = [], set()
    for a, b in pairs:
        if frozenset((a, b)) not in seen:
            seen.add(frozenset((a, b)))
            links.append({'id': f'L{len(links)}', 'from': a, 'to': b, 'direction': 'forward' if rng.random() < .1 else 'both'})
    rng.shuffle(links)
    return dict(deck, links=links)


def template(rng):
    return dict(pattern=rng.choice(PATTERNS), stands=rng.choice((1, 2, 3, 4, 4, 6, 8, 12)), fatos=rng.choice((1, 1, 2, 2, 3, 4)), vehicle_d_m=rng.choice((8, 12.0, 16, rng.uniform(4, 30))))


def changes(rng):
    found = []
    for _ in range(rng.choice((0, 0, 1, 2, 4))):
        found.append(rng.choice((('stands', rng.randrange(20), dict(charger=False)), ('fatos', rng.randrange(8), dict(role=rng.choice(ROLES))),
                                 ('links', rng.randrange(40), dict(direction='forward')), ('links', rng.randrange(40), None),
                                 ('stands', rng.randrange(20), dict(x=rng.randrange(-60, 60), y=rng.randrange(-60, 60))))))
    return found


def number(rng, key):
    low, high = RANGES[key]
    plain = dict(hours=(1, 1, 2, 3, 3, 4), landing_s=(10, 30, 60), takeoff_s=(10, 30, 45), fato_buffer_s=(0, 10, 15), stand_buffer_s=(0, 10, 30, 90), taxi_speed_mps=(.5, 1, 2, 4),
                 initial_ready_s=(0, 60, 600), departure_hold_s=(0, 30), max_hold_s=(0, 30, 60, 300, 600), demand_per_hour=(2, 6, 12, 20, 30, 60), load_factor=(0, .5, 1))[key]
    if rng.random() < .7:
        return rng.choice(plain)
    return rng.uniform(1, 6) if key == 'hours' else low + (high - low) * rng.random() ** 3


def operations(rng):
    if rng.random() < .03:
        return None
    raw = {key: number(rng, key) for key in RANGES if key not in ('max_hold_s', 'demand_per_hour') and (key == 'hours' or rng.random() < .5)}
    if rng.random() < .03:
        raw['hours'] = rng.choice((16, 24, rng.uniform(6, 24)))
    raw.update({key: rng.choice(names) for key, names in RULES.items() if rng.random() < .7})
    if rng.random() < .5:
        raw['demand_per_hour'] = number(rng, 'demand_per_hour')
    if rng.random() < .4:
        raw['max_hold_s'] = number(rng, 'max_hold_s')
    if rng.random() < .6:
        raw['turnaround'] = [dict(label=rng.choice(('하기', ' 점검 ', 'x')), seconds=rng.choice((0, 30, 60, 120.0, rng.uniform(0, 900))), charger=rng.random() < .25,
                                  **({'id': rng.choice(('board', 'deboard', 7, 'x' * 25))} if rng.random() < .5 else {})) for _ in range(rng.randrange(1, 5))]
    if rng.random() < .4:
        raw['initial_aircraft'] = rng.randrange(0, 8)
    if rng.random() < .3:
        names = [f'G{k}' for k in range(9)]
        raw['initial_stands'] = [dict(stand=name, ready_s=rng.choice((0, 0, 60, 300, rng.uniform(0, 2000)))) for name in rng.sample(names, rng.randrange(0, 5))]
    if rng.random() < .4:
        raw['seats'] = rng.randrange(1, 31)
    return raw


def fees(rng):
    if rng.random() < .5:
        return None
    return {key: rng.choice((0, 1, 2.5, 30000, rng.uniform(0, 1e5))) for key in FEES if rng.random() < .6}


def broken(rng, raw):
    raw = dict(raw or {})
    for _ in range(rng.choice((0, 1, 1, 2))):
        key = rng.choice((*RANGES, 'seats', 'initial_aircraft', 'turnaround', 'initial_stands', *FEES, 'currency'))
        raw[key] = rng.choice(ODD)
    return raw


def run(case):
    from engine.simulation import vertiport_capacity as module
    name, given = case
    if name == 'constants':
        return [list(table.items()) for table in (module.PRIORITIES, module.GROUND_RULES, module.FATO_RULES)]
    if name == 'describe':
        return module.describe()
    if name == 'template':
        from models import vertiport_design
        arrangement, edits, procedure, money = given
        design = vertiport_design.template(**arrangement)
        for part, index, new in edits:
            index %= len(design[part]) or 1
            if new is None or not design[part]:
                del design[part][index:index + 1]
            else:
                design[part][index].update(new)
        given = design, procedure, money
    if name == 'preset':
        from models import vertiport_design, vertiport_layout
        definition, procedure = given
        layout = vertiport_layout.generate_layout(vertiport_layout.validate_definition(definition))
        given = vertiport_design.clear_bearings(vertiport_design.from_layout(layout, definition['name'])), procedure, None
    if name in ('analyze', 'template', 'preset'):
        result = module.analyze(*given)
        json.dumps(result)
        return result
    return getattr(module, name)(given)
