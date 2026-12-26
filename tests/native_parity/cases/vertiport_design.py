"""models/vertiport_design.py: decks drawn by hand, valid and broken, their taxi network, what is wrong with them and how they look."""
import copy
import json
import math

STRICT_NUMBERS = True  # the design is stored and its layout is drawn as they are

PATTERNS = ('row', 'column', 'double', 'flank', 'split', 'radial', 'court')
ROLES = ('takeoff', 'landing', 'both')
# Left out: a list or an object where the style or the end of a link belongs, and a whole number beyond a double. The reference
# stumbles over those (TypeError, OverflowError); C++ refuses them in the words of the same test.
ODD = (None, '', 0, 1, -0.0, 2.5, 1e300, True, False, 'x', '12.5', math.nan, math.inf, -math.inf, 2000.0, 2000.01, -2000, 359.96, -360, 361, 30, 4)
NAMES = ('A', 'F1', 'G1', 'J1', '게이트1', 'é', '²', '___', 'a_b', 'abcdefghijkl', 'abcdefghijklm', '가나다라마바사아자차카타', 'a-b', ' A', 'Ⅳ', '½', 'ａ', 'ا', '٣', '', '😀')


def cases(rng, count):
    yield from special()
    while True:
        what = rng.random()
        if what < .16:
            yield 'validate', broken(rng)
        elif what < .46:
            yield 'design', design(rng)
        elif what < .56:
            yield 'layout', design(rng)
        elif what < .66:
            yield 'from_layout', installed(rng)
        elif what < .74:
            yield 'clear_bearings', design(rng)
        elif what < .80:
            yield 'template', template(rng)
        elif what < .88:
            yield 'taxi_path', network(rng)
        elif what < .94:
            yield 'ring_reaches', ring(rng)
        else:
            yield 'links_meet', [dict(zip('xy', point)) for point in segments(rng)]


def special():
    yield 'describe', None
    yield 'constants', None
    for definition in captured('vertiport_layout'):
        yield 'preset', definition
    for raw in (None, [], 'x', 5, {}):
        yield 'validate', raw
    base = small()
    for key in ('name', 'style', 'vehicle_d_m', 'deck_height_m', 'carrier_count', 'id', 'created_at', 'updated_at', 'fatos', 'stands', 'nodes', 'links'):
        for value in (*ODD, *(([], {}, [1], [{}], [[]]) if key != 'style' else ())):
            yield 'validate', dict(base, **{key: value})
        yield 'validate', {k: v for k, v in base.items() if k != key}
    fine = copy.deepcopy(base)
    for k, item in enumerate((*fine['fatos'], *fine['stands'], *fine['nodes'])):
        item['x'], item['y'] = item['x'] + 1.23456 * k, item['y'] - 2.34567 * k - .0049
    yield 'validate', fine
    yield 'design', fine
    for name in ('  이름 ', '역' * 80, '역' * 81, '\u3000', 'rooftop'):
        yield 'validate', dict(base, name=name, style=name)
    for style in ('ground', 'elevated', 'rooftop'):
        yield 'validate', dict(base, style=style, deck_height_m=None)
    for name in NAMES:
        for place in ('fatos', 'stands', 'nodes', 'links'):
            raw = copy.deepcopy(base)
            raw[place][0]['id'] = name
            yield 'validate', raw
    for place, fields in dict(fatos=('id', 'x', 'y', 'role', 'approach_deg', 'departure_deg'), stands=('id', 'x', 'y', 'charger'), nodes=('id', 'x', 'y'),
                              links=('id', 'from', 'to', 'direction')).items():
        for field in fields:
            for value in (*ODD, *(('G1', 'F1', 'J1', 'both', 'forward') if place == 'links' else ('takeoff', 'landing')), *(([1], {}) if field not in ('from', 'to') else ())):
                raw = copy.deepcopy(base)
                raw[place][-1][field] = value
                yield 'validate', raw
            raw = copy.deepcopy(base)
            del raw[place][-1][field]
            yield 'validate', raw
    for place, most in dict(fatos=8, stands=40, nodes=200, links=400).items():
        for count in (most, most + 1):
            raw = dict(base, **{place: [dict(base[place][0], id=f'Z{k}') for k in range(count)]})
            yield 'validate', dict(raw, links=[]) if place != 'links' else dict(raw, nodes=[dict(id=f'N{k}', x=k, y=0) for k in range(30)], links=[
                dict(id=f'Z{k}', **{'from': f'N{k % 30}', 'to': f'N{(k + 1 + k // 30) % 30}'}) for k in range(count)])
    for end in ('G1', 'F1', 'J1'):
        yield 'validate', dict(base, links=[{'id': 'L1', 'from': end, 'to': end}])
    for carriers in (0, 1, 2, 3, 40, '1', True, 1.0, []):
        yield 'validate', dict(base, carrier_count=carriers)
        yield 'layout', dict(base, carrier_count=1)
    for height in (0, 4.6, 5.199999999999999, 5.2, 60):
        yield 'layout', dict(base, deck_height_m=height)
    # Nothing on the deck, one thing on it, stands without anything to taxi along, pads in one place, a stand between two links.
    for left_out in (('fatos', 'stands', 'nodes', 'links'), ('fatos', 'stands', 'links'), ('stands', 'links'), ('fatos', 'links'), ('links',), ('nodes', 'links')):
        yield 'design', dict(base, **{key: [] for key in left_out})
        yield 'layout', dict(base, **{key: [] for key in left_out})
    same = copy.deepcopy(base)
    for item in (*same['fatos'], *same['stands'], *same['nodes']):
        item['x'], item['y'] = 3, 4
    yield 'design', same
    yield 'layout', same
    yield 'clear_bearings', same
    between = dict(base, stands=[dict(id='G1', x=0, y=0)], nodes=[dict(id='J1', x=30, y=0), dict(id='J2', x=-30, y=0)],
                   links=[{'id': 'L1', 'from': 'G1', 'to': 'J1'}, {'id': 'L2', 'from': 'J2', 'to': 'G1', 'direction': 'forward'}], fatos=base['fatos'][:1])
    yield 'design', between
    yield 'layout', between
    # A pad on every side: no bearing is clear.
    ringed = dict(base, links=[], nodes=[], fatos=[dict(id='F1', x=0, y=0, approach_deg=359.96, departure_deg=12.34)],
                  stands=[dict(id=f'G{k}', x=45 * math.sin(math.tau * k / 14), y=45 * math.cos(math.tau * k / 14)) for k in range(14)])
    yield 'clear_bearings', ringed
    yield 'clear_bearings', dict(ringed, stands=ringed['stands'][:9])
    for reach in (71.99, 72.0, 72.01):  # just inside and outside of six times the size of the aircraft
        yield 'design', dict(base, links=[], fatos=[dict(id='F1', x=0, y=0, approach_deg=0, departure_deg=15)], stands=[dict(id='G1', x=0, y=reach)])
    for step in range(-6, 7):  # two pads of a 12 m aircraft that overlap a hair, touch and stand a hair apart
        yield 'design', dict(base, links=[], fatos=[dict(id='F1', x=0, y=0, role='landing'), dict(id='F2', x=24.0 + step * .005, y=0, role='takeoff')], stands=[dict(id='G1', x=0, y=80)])
    for angle in (15.0, 14.9, 15.1, 345.0, 344.9):
        yield 'design', dict(base, links=[], fatos=[dict(id='F1', x=0, y=0, approach_deg=angle, departure_deg=360 - angle)], stands=[dict(id='G1', x=0, y=50)])
    for fatos in (0, 1, 8, 9, 10**8, -1, True, '1', 2.0, None):
        for pattern in ('row', 'court', 'star', None):
            if fatos != 10**8 or pattern == 'star':  # the reference makes that list before it counts it
                yield 'template', dict(pattern=pattern, fatos=min(fatos, 10**4) if type(fatos) is int else fatos)
    for request in ({}, dict(stands=0), dict(stands=21), dict(stands='4'), dict(vehicle_d_m=30.5), dict(vehicle_d_m='10'), dict(name='  '), dict(name=5), dict(name=''),
                    dict(name=' 가 '), dict(fatos=9, stands=99), dict(fatos=9, name='역' * 81)):
        yield 'template', request
    layout = dict(gates=[dict(id='G1', center_m=[0, 1])], fatos=[dict(id='F1', center_m=[0, 1], role='both')], nodes=[], edges=[], dimensions=dict(vehicle_d_m=12))
    for extra in ({}, dict(frame={}), dict(frame=dict(heading_deg=0)), dict(frame=dict(heading_deg=-0.0)), dict(frame=dict(heading_deg=90)), dict(platform={}),
                  dict(platform=dict(height_m=4.999)), dict(platform=dict(height_m=5)), dict(platform=dict(height_m=24.99)), dict(platform=dict(height_m=25)), dict(platform=dict(height_m=61)),
                  dict(carrier_count=None), dict(carrier_count=1), dict(carrier_count=2), dict(chargers=[dict(gate='G1')]), dict(gates=[]), dict(fatos=[]),
                  dict(dimensions=dict(vehicle_d_m=31)), dict(edges=[{'id': 'E1', 'from': 'G1', 'to': 'F1', 'direction': 'forward'}])):
        yield 'from_layout', (dict(layout, **extra), '이름')
        for key in ('gates', 'fatos', 'nodes', 'edges', 'dimensions'):
            yield 'from_layout', ({k: v for k, v in dict(layout, **extra).items() if k != key}, '이름')
    line = [dict(id='A', x=0, y=0), dict(id='B', x=0, y=9), dict(id='C', x=9, y=0)]
    for start, goal in (('A', 'C'), ('C', 'A'), ('A', 'A'), ('A', 'Z'), ('Z', 'A'), ('B', 'C')):
        for prepared in (None, {}, {'A': [('B', 'x', 1.0), ('C', 'y', 2.0)], 'B': [('C', 'z', 1.0)], 'C': []}):
            yield 'taxi_path', (dict(fatos=line[:1], stands=line[2:], nodes=line[1:2], links=[]), start, goal, prepared)
    square = [(0.0, 0.0), (4.0, 0.0), (4.0, 4.0), (0.0, 4.0)]
    for a, b, near in (((-1.0, 2.0), (5.0, 2.0), 0.0), ((-1.0, 2.0), (-1.0, 3.0), 1.0), ((-1.0, 2.0), (-1.0, 3.0), 1.0000000001), ((2.0, 2.0),) * 2 + (0.0,), ((5.0, 5.0),) * 2 + (2 ** .5,)):
        yield 'ring_reaches', (square, a, b, near)
    for four in (((0, 0), (4, 0), (2, 0), (6, 0)), ((0, 0), (4, 0), (4, 0), (6, 0)), ((0, 0), (4, 0), (5, 0), (6, 0)), ((0, 0), (4, 0), (2, 0), (2, 5)),
                 ((0, 0), (4, 0), (2, 1e-9), (2, 5)), ((0, 0), (4, 0), (2, 1e-8), (2, 5)), ((0, 0), (4, 4), (0, 4), (4, 0)), ((0, 0), (0, 0), (0, 0), (0, 0))):
        yield 'links_meet', [dict(zip('xy', point)) for point in four]


def small():
    return dict(name='시험', style='elevated', vehicle_d_m=12.0, deck_height_m=12.0,
                fatos=[dict(id='F1', x=0, y=60, role='both', approach_deg=0, departure_deg=0.0), dict(id='F2', x=50.004, y=60, role='landing', approach_deg=359.96, departure_deg=-90)],
                stands=[dict(id='G1', x=0, y=0, charger=True), dict(id='G2', x=25, y=0.005, charger=False)], nodes=[dict(id='J1', x=0, y=20), dict(id='J2', x=25, y=20)],
                links=[{'id': 'L1', 'from': 'G1', 'to': 'J1', 'direction': 'both'}, {'id': 'L2', 'from': 'G2', 'to': 'J2', 'direction': 'both'},
                       {'id': 'L3', 'from': 'J1', 'to': 'J2', 'direction': 'both'}, {'id': 'L4', 'from': 'J1', 'to': 'F1', 'direction': 'both'},
                       {'id': 'L5', 'from': 'F2', 'to': 'J2', 'direction': 'forward'}])


def design(rng):
    """A template with some of it moved, taken away, turned one way or linked anew by hand."""
    if rng.random() < .15:
        return scattered(rng)
    from models import vertiport_design
    drawn = vertiport_design.template(rng.choice(PATTERNS), rng.randrange(1, 13), rng.randrange(1, 5), rng.choice((8.0, 12.0, 16.0, rng.uniform(4, 30))))
    drawn['deck_height_m'] = rng.choice((0.0, 1.0, 5.2, 20.0))
    pads = [*drawn['fatos'], *drawn['stands'], *drawn['nodes']]
    for _ in range(rng.choice((0, 0, 1, 2, 5))):
        item = rng.choice(pads)
        digits = rng.choice((2, 2, 3, 9))  # a drag on the screen gives more digits than are kept
        item['x'], item['y'] = round(item['x'] + rng.uniform(-30, 30), digits), round(item['y'] + rng.uniform(-30, 30), digits)
    for fato in drawn['fatos']:
        fato['role'] = rng.choice(ROLES)
        if rng.random() < .3:
            fato['approach_deg'], fato['departure_deg'] = round(rng.uniform(0, 360), 1) % 360, float(rng.randrange(0, 360, 15))
    for stand in drawn['stands']:
        stand['charger'] = rng.random() < .8
    for k in range(rng.choice((0, 0, 1, 3))):
        drawn['nodes'].append(dict(id=f'X{k}', x=round(rng.uniform(-60, 60), 2), y=round(rng.uniform(-60, 60), 2)))
        drawn['links'] += [dict(id=f'N{k}{end}', direction=rng.choice(('both', 'forward')), **{'from': f'X{k}', 'to': other['id']})
                           for end, other in enumerate(rng.sample(pads, min(len(pads), rng.randrange(1, 4))))]
    for link in drawn['links']:
        if rng.random() < .1:
            link['direction'] = 'forward'
    for _ in range(rng.choice((0, 0, 0, 1, 3))):
        if drawn['links']:
            drawn['links'].pop(rng.randrange(len(drawn['links'])))
    return drawn


def scattered(rng):
    """Points on a coarse grid, so that ways are equally long and pads lie on links."""
    place = lambda: dict(x=float(rng.randrange(-4, 5) * 20), y=float(rng.randrange(-4, 5) * 20))
    raw = dict(small(), fatos=[dict(place(), id=f'F{k}', role=rng.choice(ROLES), approach_deg=float(rng.randrange(0, 360, 15)), departure_deg=0.0) for k in range(rng.randrange(4))],
               stands=[dict(place(), id=f'G{k}', charger=rng.random() < .7) for k in range(rng.randrange(6))], nodes=[dict(place(), id=f'J{k}') for k in range(rng.randrange(8))])
    names = [item['id'] for key in ('fatos', 'stands', 'nodes') for item in raw[key]]
    pairs = {tuple(sorted(rng.sample(names, 2))) for _ in range(rng.randrange(14))} if len(names) > 1 else ()
    raw['links'] = [{'id': f'L{k}', 'from': pair[k % 2], 'to': pair[1 - k % 2], 'direction': rng.choice(('both', 'both', 'forward'))} for k, pair in enumerate(sorted(pairs))]
    return raw


def broken(rng):
    raw = copy.deepcopy(small())
    for _ in range(rng.choice((1, 2, 3))):
        items = raw[rng.choice(('fatos', 'stands', 'nodes', 'links'))]
        item = rng.choice(items)
        if rng.random() < .1:
            items.append(dict(item))
        elif rng.random() < .3:
            item['id'] = rng.choice(NAMES)
        else:
            item[rng.choice(list(item))] = rng.choice(ODD)
    return raw


def network(rng):
    raw = scattered(rng)
    names = [item['id'] for key in ('fatos', 'stands', 'nodes') for item in raw[key]] or ['Q']
    if rng.random() < .5:
        return raw, rng.choice(names), rng.choice(names), None
    prepared = {name: [] for name in rng.sample(names, len(names))}
    for link in raw['links']:
        prepared[link['from']].append((link['to'], link['id'], rng.choice((1.0, 2.0, 2.0 + 5e-10, rng.uniform(1, 3)))))
    return dict(fatos=raw['fatos'], stands=raw['stands']), rng.choice(names), rng.choice(names), prepared


def installed(rng):
    from models import vertiport_layout
    definition = vertiport_layout.validate_definition(dict(
        name='시험', latitude=37.5, longitude=127, pattern=rng.choice(PATTERNS), gates=rng.randrange(1, 21), heading_deg=rng.choice((0, 30, rng.uniform(-360, 360))),
        vehicle_d_m=rng.choice((8, 12, 16)), platform_height_m=rng.choice((1, 5, 25, 30)), fatos=[dict(role=rng.choice(ROLES), side=rng.choice(('front', 'back', 'left', 'right')))
                                                                                             for _ in range(rng.randrange(1, 5))]))
    return vertiport_layout.generate_layout(definition), rng.choice(('여의도', ' a ', '새 버티포트'))


def template(rng):
    return dict(pattern=rng.choice(PATTERNS), stands=rng.randrange(1, 21), fatos=rng.randrange(1, 9), vehicle_d_m=rng.choice((8, 12.0, rng.uniform(4, 30))), name=rng.choice(('가', 'b ')))


def ring(rng):
    turn, size = rng.uniform(0, math.tau), rng.uniform(1, 12)
    corners = [(size * math.cos(turn + math.tau * k / 4), size * math.sin(turn + math.tau * k / 4)) for k in range(4)]
    point = lambda: (rng.uniform(-20, 20), rng.uniform(-20, 20))
    a = point()
    return corners, a, rng.choice((a, point())), rng.choice((0.0, 0.3, 2.0, 8.0))


def segments(rng):
    if rng.random() < .6:
        return [(rng.randrange(-3, 4), rng.randrange(-3, 4)) for _ in range(4)]
    return [(rng.uniform(-9, 9), rng.uniform(-9, 9)) for _ in range(4)]


def run(case):
    from models import vertiport_design as module
    name, given = case
    if name == 'design':
        valid = module.validate(given)
        return valid, module.points(valid), module.graph(valid), module.bounds(valid), module.bounds(valid, 1.5), module.check(valid), module.dimensions(valid), [
            module.link_length(valid, link) for link in valid['links'][:3]], [module.link_length(valid, link, module.points(valid)) for link in valid['links'][:3]]
    if name == 'layout':
        drawn = module.layout(given)
        return drawn, json.dumps(drawn, ensure_ascii=False), module.terminal_storey(module.validate(given)), module.terminal_storey(module.validate(given), drawn)
    if name == 'preset':
        from models import vertiport_layout
        layout = vertiport_layout.generate_layout(vertiport_layout.validate_definition(given))
        drawn = module.clear_bearings(module.from_layout(layout, given['name']))
        return drawn, module.check(drawn), module.layout(drawn)
    if name in ('from_layout', 'taxi_path'):
        return getattr(module, name)(*given)
    if name == 'template':
        return module.template(**given)
    if name == 'describe':
        return module.describe(), json.dumps(module.describe(), ensure_ascii=False)
    if name == 'constants':
        return module.STYLES, list(module.STYLES), module.DECK_HEIGHT, module.MAX_STANDS
    if name == 'ring_reaches':
        return module._ring_reaches(*given)
    if name == 'links_meet':
        if not hasattr(module, 'links_meet'):
            from engine.simulation import vertiport_capacity
            return vertiport_capacity._links_meet(*given)
        return module.links_meet(*given)
    return getattr(module, name)(given)
