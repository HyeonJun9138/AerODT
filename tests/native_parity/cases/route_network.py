"""models/route_network.py: what an editor sends for a waypoint or a link, and the network made of the stored ones."""
import json
import math
from pathlib import Path

EXAMPLE = Path(__file__).resolve().parents[3] / 'data/simulation/examples/seoul_uam'
ODD = (None, '', ' ', 0, 0.0, 1, 5, -3, 2.5, 1e300, True, False, 'x', '12.5', ' 1e1 ', '1_0', '1__0', '１２', 'nan', '-Infinity', math.nan, math.inf,
       [], [1], {}, {'a': "it's"}, '\u3000\xa0', ' 여의도\t', '역' * 80, '역' * 81)
SEGMENTS = ('C', 'D', 'E', 'F', 'G', 'H', 'I', 'f', ' g ', 'c', '\u0131', 'B', '', None, 0, 5, ['F'], 'FF')
ROLES = ('takeoff', 'landing', 'both')


def cases(rng, count):
    yield 'options', None
    ports, routes = stored()
    yield 'network', (routes['nodes'], routes['links'], ports)
    yield 'network', ([], [], [])
    yield 'network', ([], [], None)
    yield from special()
    while True:
        what = rng.random()
        if what < .25:
            raw = node(rng)
            if rng.random() < .7:
                raw[rng.choice(('name', 'place_name', 'latitude', 'longitude', 'altitude_m', 'altitude_reference', 'id', 'created_at'))] = rng.choice(ODD)
            yield 'node', (raw, [rng.choice(('지점', '지점 2', ' 지점 3 ', '여의도', 5, 'x')) for _ in range(rng.randrange(5))])
        elif what < .65:
            yield 'link', link(rng)
        elif what < .8:
            yield 'ends', [port(rng, k) for k in range(rng.randrange(4))]
        elif what < .9:
            yield 'problem', (changed(rng, dict(id='L', **{'from': end(rng), 'to': end(rng)}, segment=rng.choice(SEGMENTS[:8])), ('from', 'to', 'segment')),
                              {'fato:vp1:F1': {'role': rng.choice(ROLES)}, 'fato:vp1:F2': {}, 'fato:vp2:F1': {'role': rng.choice(ROLES)}})
        else:
            chosen = rng.sample(ports, rng.randrange(1, 6))
            nodes = rng.sample(routes['nodes'], rng.randrange(0, len(routes['nodes'])))
            links = [dict(k, **({'segment': rng.choice('CDEFGHI')} if rng.random() < .2 else {})) for k in routes['links'] if rng.random() < .7]
            turned = [dict(p, layout=dict(p['layout'], fatos=[dict(f, role=rng.choice(ROLES)) for f in p['layout']['fatos']])) for p in chosen]
            yield 'network', (nodes, links, turned)


def special():
    base = dict(name='n', latitude=37.53, longitude=126.93)
    for key in ('name', 'place_name', 'latitude', 'longitude', 'altitude_m', 'altitude_reference', 'id', 'created_at', 'updated_at'):
        for value in ODD:
            yield 'node', (dict(base, **{key: value}), ())
            yield 'node', (dict({k: v for k, v in base.items() if k != 'name'}, **{key: value}), ['지점', '여의도', '지점 2'])
        yield 'node', ({k: v for k, v in base.items() if k != key}, ())
    for key, limits in dict(latitude=(-90, 90), longitude=(-180, 180), altitude_m=(0, 10000)).items():
        for limit in limits:
            for value in (limit, math.nextafter(limit, -1e9), math.nextafter(limit, 1e9)):
                yield 'node', (dict(base, **{key: value}), ())
    for value in ('MSL', ' agl ', 'ground', 'Agl', '\u212agl', 0, True):
        yield 'node', (dict(base, altitude_reference=value), ())
    for altitude in (304.8004, 304.8005, 304.80049999, 1.0005, 2.6755):
        yield 'node', (dict(base, altitude_m=altitude), ())
    for raw in (None, [], 'x', 5):
        yield 'node', (raw, ())
        yield 'link', (raw, {}, {}, ())
    nodes, fatos = ends_of_links()
    plain = {'from': 'a', 'to': 'b', 'segment': 'F'}
    for key in ('from', 'to', 'segment', 'width_m', 'name', 'id', 'created_at', 'updated_at'):
        for value in ODD:
            yield 'link', (dict(plain, **{key: value}), nodes, fatos, ())
        yield 'link', ({k: v for k, v in plain.items() if k != key}, nodes, fatos, ())
    for value in (20, 5000, 19.999999, 5000.0001, 300.0004, 300.0005, '450'):
        yield 'link', (dict(plain, width_m=value), nodes, fatos, ())
    for segment in SEGMENTS:
        for start, goal in (('a', 'b'), ('fato:vp1:F1', 'a'), ('a', 'fato:vp1:F2'), ('fato:vp1:F2', 'a'), ('a', 'fato:vp1:F1'), ('fato:vp1:F3', 'fato:vp1:F2'),
                            ('fato:vp1:F3', 'b'), ('b', 'fato:vp1:F3'), ('fato:none', 'a'), ('a', 'none'), (' a ', 'b')):
            yield 'link', ({'from': start, 'to': goal, 'segment': segment}, nodes, fatos, ())
    for own in (None, 'L1', 'L2', ''):
        for kept in ({'id': 'L1', 'from': 'b', 'to': 'a'}, {'id': 'L1', 'from': 'a', 'to': 'b'}, {'from': 'a', 'to': 'b'}, {'id': 'L1', 'from': 'fato:vp1:F3', 'to': 'a'},
                     {'id': '', 'from': 'a', 'to': 'b'}):
            for start, goal in (('a', 'b'), ('b', 'a'), ('fato:vp1:F3', 'a'), ('a', 'fato:vp1:F3')):
                yield 'link', ({'id': own, 'from': start, 'to': goal, 'segment': 'C' if start[0] == 'f' else 'G' if goal[0] == 'f' else 'F'}, nodes, fatos, [kept])
    long = {'a': {'name': '가' * 39}, 'b': {'name': '나' * 38}, 'c': {'name': '다' * 39}, 'd': {}}
    for goal in 'bcd':
        yield 'link', ({'from': 'a', 'to': goal, 'segment': 'F'}, long, {}, ())
    deck = dict(platform=dict(height_m=20.5), frame=dict(latitude=37.1, longitude=127.2), takeoff_height_m=25, landing_height_m=40.5,
                fatos=[dict(id='F1', role='landing', center_m=[3.3, -8]), dict(id='F2', role='takeoff', center_m=[0, 0]), dict(id='F3'), dict(id='F4', center_m=None)])
    row = dict(id='vp', name='여의도', latitude=37.5, longitude=127)
    for kept in (row, dict(row, layout=None), dict(row, layout=deck), dict(row, layout=dict(deck, frame=None)), dict(row, layout=dict(deck, frame={})),
                 dict(row, layout=dict(deck, frame=dict(latitude=None, longitude=1))), dict(row, layout=dict(deck, frame=dict(longitude=None))),
                 dict(row, layout=dict(deck, frame=dict(latitude=90.0))), dict(row, layout=dict(deck, frame=dict(latitude=-90))),
                 dict(row, layout=dict(deck, platform=None)), dict(row, layout=dict(deck, platform={})), dict(row, layout=dict(deck, platform=dict(height_m=None))),
                 dict(row, layout=deck, takeoff_height_m=11, landing_height_m=12.5), dict(row, layout={k: v for k, v in deck.items() if 'height' not in k}),
                 {k: v for k, v in dict(row, layout=deck).items() if k != 'name'}, dict(row, name='', layout=deck), dict(row, name=' x ', layout=deck),
                 {k: v for k, v in dict(row, layout=deck).items() if k != 'id'}, {'layout': dict(deck, frame={}), 'id': 'p'}):
        yield 'ends', [kept]
    for a, b in (('a', 'b'), ('b', 'a'), ('fato:x', 'a'), ('b', 'fato:x'), ('나', '가')):
        yield 'pair', (a, b)


def stored():
    from models import vertiport_layout
    ports = json.loads((EXAMPLE / 'vertiports.json').read_text(encoding='utf-8'))['vertiports']
    routes = json.loads((EXAMPLE / 'routes.json').read_text(encoding='utf-8'))
    return [dict(p, layout=vertiport_layout.generate_layout(vertiport_layout.validate_definition(p))) for p in ports], routes


def ends_of_links():
    return ({'a': {'name': 'A'}, 'b': {'name': '나'}, 'c': {}, 'd': {'name': ' 라 '}},
            {f'fato:vp1:F{k}': dict(name=f'항 F{k}', role=role) for k, role in enumerate(ROLES, 1)} | {'fato:vp2:F1': {'name': 'x'}})


def end(rng):
    return rng.choice(('a', 'b', 'c', 'd', 'fato:vp1:F1', 'fato:vp1:F2', 'fato:vp1:F3', 'fato:vp2:F1', 'fato:vp9:F1', 'z'))


def changed(rng, row, keys):
    if rng.random() < .3:
        del row[rng.choice(keys)]
    return row


def node(rng):
    raw = dict(name=rng.choice(('가', ' 나 ', '')), latitude=rng.uniform(-90, 90), longitude=rng.uniform(-180, 180), place_name=rng.choice(('여의도', '', None)))
    if rng.random() < .7:
        raw['altitude_m'] = rng.choice((rng.uniform(0, 9999), rng.randrange(0, 5000), str(rng.randrange(0, 900))))
        raw['altitude_reference'] = rng.choice(('agl', 'MSL', ' msl', 'x'))
    return raw


def link(rng):
    nodes, fatos = ends_of_links()
    raw = {'from': end(rng), 'to': end(rng), 'segment': rng.choice(SEGMENTS), 'name': rng.choice(('', None, '출발', ' b '))}
    if rng.random() < .5:
        raw['width_m'] = rng.choice((rng.uniform(10, 5100), 300, *ODD))
    if rng.random() < .4:
        raw['id'] = rng.choice(('L1', 'L2', None, 7))
    raw = changed(rng, raw, ('from', 'to', 'segment', 'name'))
    kept = [{'id': f'L{k}', 'from': end(rng), 'to': end(rng)} for k in range(rng.randrange(3))]
    return raw, nodes, fatos, kept


def port(rng, number):
    deck = dict(frame=dict(latitude=rng.uniform(33, 39), longitude=rng.uniform(125, 130)), platform=dict(height_m=rng.uniform(0, 60)),
                fatos=[dict(id=f'F{k}', role=rng.choice(ROLES), center_m=[rng.uniform(-90, 90), rng.uniform(-90, 90)]) for k in range(1, rng.randrange(1, 6))])
    if rng.random() < .5:
        deck.update(takeoff_height_m=rng.uniform(1, 300), landing_height_m=rng.uniform(1, 300))
    row = dict(id=f'vp{number}', name=rng.choice(('가', '나 다')), latitude=rng.uniform(33, 39), longitude=rng.uniform(125, 130), layout=deck)
    if rng.random() < .3:
        row.update(takeoff_height_m=rng.randrange(1, 300))
    return row


def run(case):
    from models import route_network as module
    name, given = case
    if name == 'node':
        return module.validate_node(*given)
    if name == 'link':
        return module.validate_link(*given)
    if name == 'ends':
        return module.fato_endpoints(given)
    if name == 'network':
        return module.network(*given)
    if name == 'problem':
        return module.link_problem(*given), module.fato_segment(given[0].get('from'), given[0].get('to'))
    if name == 'pair':
        return module.pair_key(*given), module.fato_id(*given), module.fato_segment(*given)
    return module.describe_options(), module.MERGED_SEGMENTS, module.FATO_HOVER_M
