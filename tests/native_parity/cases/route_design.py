"""models/route_design.py: drawn networks, right and wrong, the decks in them, and the ways through them."""
import json
import math
from pathlib import Path

EXAMPLE = Path(__file__).resolve().parents[3] / 'data/simulation/examples/seoul_uam'
ODD = (None, '', ' ', 0, 1, 5, -3, 2.5, 1e300, True, False, 'x', '12.5', math.nan, math.inf, [], [1], {}, {'a': "it's"}, 'a:b', ' b', '역' * 40, '역' * 41, '역' * 80,
       '역' * 81, 'agl', 'landing')
PATTERNS = ('row', 'column', 'double', 'flank', 'split', 'radial', 'court')
ROLES = ('both', 'both', 'takeoff', 'landing')
CONSTANTS = ('SCHEMA_VERSION', 'MAX_VERTIPORTS', 'MAX_NODES', 'MAX_LINKS', 'MAX_STANDS', 'MAX_FATOS', 'SEGMENTS', 'FIX_ROLES', 'DEFAULT_ALTITUDE_M', 'DEFAULT_WIDTH_M',
             'EARTH_RADIUS_M')


def cases(rng, count):
    yield 'describe', None
    ports, routes = stored()
    yield 'existing', (ports, routes)
    yield 'catalog', (None, ports, routes, [p['id'] for p in ports], '전체', False)
    yield 'catalog', (None, ports, routes, [ports[0]['id'], ports[1]['id']], '둘', True)
    yield from special(ports, routes)
    while True:
        what = rng.random()
        if what < .30:
            yield 'network', (network(rng), speeds(rng))
        elif what < .62:
            yield 'validate', broken(rng, network(rng))
        elif what < .80:
            yield 'deck', broken(rng, deck(rng), .5)
        elif what < .84:
            yield 'distance', tuple({'latitude': rng.uniform(-90, 90), 'longitude': rng.uniform(-180, 180)} for _ in range(2))
        elif what < .92:
            yield 'subset', (network(rng), [f'VP{k}' for k in range(8) if rng.random() < .4])
        elif what < .96:
            yield 'existing', drawn_map(rng)
        elif what < .98:
            yield 'facility', network(rng)
        else:
            maps = drawn_map(rng)
            yield 'catalog', (network(rng, decks=False) if rng.random() < .6 else None, *maps, rng.sample([p['id'] for p in maps[0]], rng.randrange(1, len(maps[0]) + 1)),
                              '가져옴', rng.random() < .5)


def special(ports, routes):
    for raw in (None, [], 'x', {}, {'name': 'n'}, {'name': ''}, {'name': None}, {'name': 5}, {'vertiports': {}}, {'vertiports': [1]}, {'nodes': 'x'}, {'links': [None]},
                {'id': 5, 'created_at': 'a', 'updated_at': 'b'}, {'id': 'i', 'name': ' 가 '}):
        yield 'validate', raw
    for limit, key in ((60, 'vertiports'), (800, 'nodes'), (2000, 'links')):
        yield 'validate', {key: [{}] * (limit + 1)}
        yield 'validate', {key: [{}] * limit}
    base = pair()
    for group in ('vertiports', 'nodes', 'links'):
        for key in {k for item in base[group] for k in item} | {'approach_deg', 'departure_deg', 'pattern', 'source', 'definition', 'deck', 'deck_kind', 'altitude_m',
                                                                'altitude_reference', 'fix', 'segment', 'width_m', 'name'}:
            for value in ODD:
                if key in ('pattern', 'altitude_reference', 'segment', 'from', 'to') and isinstance(value, (list, dict)):
                    continue  # TypeError in the reference: a list as the key of a table; refused with its words in C++
                yield 'validate', edited(base, group, 0, **{key: value})
            yield 'validate', edited(base, group, 1, without=key)
    port = lambda **more: edited(base, 'vertiports', 0, **more)
    for fatos in ([{'id': 'F1'}] * 2, [{}] * 8, [{}] * 9, [{}, {}], [5], [{'role': 'up'}], [{'id': None}], [{'id': 'F2', 'role': 'landing'}, {'role': 'takeoff', 'id': 'x'}], 'F1', {'a': 1}):
        yield 'validate', port(fatos=fatos)
    for degrees in (359.95, 359.949999, 360, -360, -.01, 360.1, -1e-18, 45, 45.05):
        yield 'validate', port(approach_deg=degrees, departure_deg=-degrees)
    for source in ({'catalog': 'a', 'id': 'b'}, {'catalog': 'a'}, {'catalog': 'c' * 180, 'id': 'i' * 40}, {'catalog': 'c' * 181, 'id': 'i'}, {'catalog': 'c', 'id': 'i' * 41}, 5, []):
        yield 'validate', port(source=source)
        yield 'validate', edited(base, 'nodes', 0, source=source)
        yield 'validate', edited(base, 'links', 0, source=source)
    good = square()
    for kind in ('saved', 'generated', 'x', None):
        yield 'validate', port(deck=good, deck_kind=kind)
    yield 'validate', port(deck_kind='saved')
    yield 'validate', port(definition=ports[0])
    yield 'validate', port(definition={'name': 'x'})
    for fix in ({'vertiport': 'VP001', 'role': 'exit'}, {'vertiport': 'VP001'}, {'vertiport': 'VP9', 'role': 'exit'}, {'vertiport': 'VP002', 'role': 'entry', 'x': 1}, 5):
        yield 'validate', edited(base, 'nodes', 2, fix=fix)
    link = lambda **more: edited(base, 'links', 4, **more)
    for start, goal in (('X1', 'X1'), ('fato:VP001:F1', 'fato:VP002:F2'), ('fato:VP002:F2', 'X1'), ('X1', 'fato:VP002:F1'), ('X2', 'E1'), ('E1', 'X2'), ('fato:VP001:F1', 'X1'),
                        ('fato:VP001:F9', 'X1'), ('X1', 'VP001'), (5, 'X1'), ('X1', True)):
        for segment in ('F', 'C', 'G', 'D', 'I', 'x', None):
            yield 'validate', link(**{'from': start, 'to': goal, 'segment': segment})
    for width in (20, 19.9, 5000, 5001, 300, None):
        yield 'validate', link(width_m=width)
        yield 'validate', link(width_m=width, segment='C')
    for name in ('역' * 81, 5, True, ['가', "it's"], {'가': 1.5}):
        yield 'validate', link(name=name)
    yield from decks(good)
    yield 'deck', None
    yield 'subset', (base, ['VP001', 'VP002', 'VP9'])
    yield 'subset', (base, [])
    for ids in ([], None, 'x', [5], ['none'], [ports[0]['id']] * 2, [ports[0]['id'], 'none']):
        yield 'catalog', (None, ports[:2], routes, ids, 'n', False)
    empty = {'nodes': [], 'links': []}
    yield 'existing', ([], {})
    yield 'existing', ([], empty)
    record = dict(id='VP1', latitude=37, longitude=127.5)
    for more in ({}, dict(gates=0), dict(gates='5'), dict(gates=99), dict(gates=3.9), dict(pattern='x'), dict(pattern='court'), dict(name='n', heading_deg=200), dict(heading_deg='20.5'),
                 dict(fatos=[]), dict(fatos=[{'id': 'F1'}]), dict(fatos=[{'id': 'F1', 'role': 'landing'}, {'id': 'F2', 'role': 'x'}])):
        yield 'existing', ([dict(record, **more)], empty)
    nodes = [dict(id='a', name='가', latitude=37.1, longitude=127.4, altitude_m=300, altitude_reference='msl', extra=1), dict(id='b', latitude=37.2, longitude=127.6),
             dict(id='a', name='나', latitude=37.3, longitude=127.7)]
    links = [{'id': 'l1', 'from': 'fato:VP1:F1', 'to': 'b'}, {'id': 'l2', 'from': 'fato:VP1:F1', 'to': 'a', 'segment': 'C', 'width_m': 50}, {'id': 'l3', 'from': 'a', 'to': 'fato:VP1:F1'},
             {'id': 'l4', 'from': 'a', 'to': 'b', 'problem': 'x'}, {'id': 'l5', 'from': 'a', 'to': 'zz'}, {'id': 'l6', 'from': 'a', 'to': 'b', 'segment': 'F', 'width_m': 100, 'name': '길'}]
    yield 'existing', ([dict(record, fatos=[{'id': 'F1'}])], {'nodes': nodes, 'links': links})
    yield 'catalog', (taken(), [dict(ports[0])], routes, [ports[0]['id']], 'n', False)
    # A second import of the same catalogue: what is there stays as it was edited.
    yield 'twice', (ports, routes, [ports[0]['id'], ports[2]['id']], [ports[1]['id']])
    yield 'twice', (ports, routes, [ports[0]['id']], [ports[0]['id']])
    for stands in (20, 21, 40):
        yield 'facility', edited(base, 'vertiports', 0, stands=stands)
    # Equal ways, a way that is better by less than a billionth, parallel links, a pad that would be a short cut.
    yield 'network', (diamond(), None)
    yield 'network', (diamond(1e-15), {'C': 40.0, 'F': 60.0, 'G': 50.0})
    yield 'network', (dict(base, links=[]), None)
    yield 'network', (dict(base, links=base['links'][:4]), None)
    yield 'network', ({**base, 'vertiports': base['vertiports'][:1], 'links': base['links'][:2]}, None)
    yield 'network', ({'vertiports': [dict(id=f'VP{k}', latitude=37, longitude=127 + k / 100, fatos=[{'id': 'F1', 'role': ROLES[k % 4]}]) for k in range(6)]}, None)


def decks(good):
    for key in ('fatos', 'gates', 'nodes', 'edges'):
        for value in (None, [], 5, [1], [{}], {}):
            yield 'deck', dict(good, **{key: value})
        yield 'deck', {k: v for k, v in good.items() if k != key}
    corners = good['platform']['corners_m']
    for platform in (None, {}, 5, {'corners_m': corners[:2]}, {'corners_m': []}, {'corners_m': 'x'}, {'corners_m': [[0, 0]] * 512}, {'corners_m': [[0, 0]] * 513},
                     {'corners_m': corners, 'outline_m': []}, {'corners_m': [], 'outline_m': corners}, {'corners_m': [[0, 0, 0]] * 3}, {'corners_m': [[0, 'x']] * 3},
                     {'corners_m': [[0, None]] * 3}, {'corners_m': [[0, 10001]] * 3}, {'corners_m': [5] * 3}):
        yield 'deck', dict(good, platform=platform)
    pad = good['fatos'][0]
    for change in (dict(id=None), dict(id=' x '), dict(id=''), dict(id='역' * 41), dict(center_m=None), dict(center_m=[1]), dict(radius_m=None), dict(radius_m=0), dict(radius_m=.01),
                   dict(radius_m=1001), dict(radius_m='5')):
        yield 'deck', dict(good, fatos=[dict(pad, **change)])
    yield 'deck', dict(good, fatos=[dict(pad, id=f'F{k}') for k in range(9)])
    yield 'deck', dict(good, gates=[dict(pad, id=f'G{k}') for k in range(41)])
    for change in (dict(id=None), dict(id='F1'), dict(id='a:b'), dict(kind='x'), dict(kind=None), dict(position_m=None), dict(position_m=[-0.0, 0.00049])):
        yield 'deck', dict(good, nodes=[*good['nodes'], dict({'id': 'J9', 'kind': 'junction', 'position_m': [0, 0]}, **change)])
    yield 'deck', dict(good, fatos=[dict(pad, center_m=[3.0004, 3.00051])], gates=[dict(pad, id='E1')], nodes=[dict(id='J1', kind='junction', position_m=[-.0125, 7.7777])])
    line = {'points_m': [[0, 0], [30.0, 0]], 'width_m': 4}
    for edges in ([line], [line, line], [line, dict(points_m=[[30.0004, 0], [30, 40]], width_m=4)], [dict(line, id='E1'), line, dict(line, id='E3'), line],
                  [dict(line, id='E2'), line, line], [line, dict(line, id='E1'), dict(line, id='E2')],
                  [dict(line, id='E1'), dict(line, id='E1')], [dict(line, **{'from': 'F1', 'to': 'J1'}), line], [dict(line, **{'from': ' Q '}), dict(line, **{'to': 'Q'})],
                  [dict(line, **{'from': 5})], [dict(line, **{'from': ''})], [dict(line, direction='forward')], [dict(line, direction=None)], [dict(line, direction='back')],
                  [dict(line, points_m=[[0, 0]])], [dict(line, points_m=[[0, 0]] * 257)], [dict(line, length_m=5)], [dict(line, length_m=-1)], [dict(line, width_m=None)],
                  *([dict(line, width_m=width)] for width in (.01, .005, -.01, 1000, 1000.5, .3)),
                  [dict(line, id=5)], [dict(line, id='')], [dict(line, points_m=[[.1 * k, .3 * k * k] for k in range(40)])], [line] * 501,
                  [dict(line, points_m=[[k, 1], [k, 2]]) for k in range(30)]):
        yield 'deck', dict(good, edges=edges)
    # Two pads on one spot: an edge that ends there does not say at which.
    yield 'deck', dict(good, gates=[dict(pad, id='G1')], edges=[dict(line, points_m=[pad['center_m'], [50, 50]])])
    yield 'deck', dict(good, nodes=[], gates=[], fatos=[dict(pad, id='F1'), dict(pad, id='F1')], edges=[dict(line, points_m=[pad['center_m'], [50, 50]])])


def stored():
    ports = json.loads((EXAMPLE / 'vertiports.json').read_text(encoding='utf-8'))['vertiports']
    return ports, json.loads((EXAMPLE / 'routes.json').read_text(encoding='utf-8'))


def edited(base, group, index, without=None, **changes):
    items = [dict(item) for item in base[group]]
    items[index].update(changes)
    items[index].pop(without, None)
    return dict(base, **{group: items})


def pair():
    return {'name': '둘', 'vertiports': [
        {'id': 'VP001', 'name': '서', 'latitude': 37.5, 'longitude': 127.0, 'stands': 2, 'fatos': [{'id': 'F1', 'role': 'both'}]},
        {'id': 'VP002', 'name': '동', 'latitude': 37.5, 'longitude': 127.1, 'stands': 2, 'fatos': [{'id': 'F1', 'role': 'takeoff'}, {'id': 'F2', 'role': 'landing'}]}],
        'nodes': [{'id': 'X1', 'latitude': 37.51, 'longitude': 127.01, 'fix': {'vertiport': 'VP001', 'role': 'exit'}},
                  {'id': 'E1', 'latitude': 37.49, 'longitude': 127.01, 'fix': {'vertiport': 'VP001', 'role': 'entry'}},
                  {'id': 'X2', 'latitude': 37.49, 'longitude': 127.09}, {'id': 'E2', 'latitude': 37.51, 'longitude': 127.09}],
        'links': [{'id': 'L1', 'from': 'fato:VP001:F1', 'to': 'X1'}, {'id': 'L2', 'from': 'E1', 'to': 'fato:VP001:F1'}, {'id': 'L3', 'from': 'fato:VP002:F1', 'to': 'X2'},
                  {'id': 'L4', 'from': 'E2', 'to': 'fato:VP002:F2'}, {'id': 'L5', 'from': 'X1', 'to': 'E2'}, {'id': 'L6', 'from': 'X2', 'to': 'E1'}]}


def square():
    return {'platform': {'corners_m': [[-40, -30], [40, -30.5], [40, 30], [-40, 30]]}, 'fatos': [{'id': 'F1', 'center_m': [-20.0, 5], 'radius_m': 9}],
            'gates': [{'id': 'G1', 'center_m': [20, 5.25], 'radius_m': 7.2}], 'nodes': [{'id': 'J1', 'kind': 'junction', 'position_m': [0, 5]}],
            'edges': [{'id': 'E1', 'from': 'F1', 'to': 'J1', 'points_m': [[-20.0, 5], [0, 5]], 'width_m': 4.2},
                      {'id': 'E2', 'from': 'J1', 'to': 'G1', 'points_m': [[0, 5], [20, 5.25]], 'width_m': 4.2, 'length_m': 20.0, 'direction': 'forward'}]}


def diamond(shift=0.0):
    ports = [dict(id='A', latitude=37.0, longitude=127.0, fatos=[{'id': 'F1', 'role': 'both'}, {'id': 'F2', 'role': 'both'}]),
             dict(id='B', latitude=37.0, longitude=127.2, fatos=[{'id': 'F2', 'role': 'both'}, {'id': 'F1', 'role': 'both'}]), dict(id='C', latitude=37.0, longitude=127.1)]
    nodes = [dict(id=k, latitude=37 + y, longitude=127.0 + x) for k, x, y in (('s', .02, 0), ('n', .1, .05 + shift), ('m', .1, -.05), ('t', .18, 0))]
    ends = [('fato:A:F1', 's'), ('fato:A:F2', 's'), ('s', 'n'), ('s', 'm'), ('n', 't'), ('m', 't'), ('t', 'fato:B:F1'), ('t', 'fato:B:F2'), ('s', 'fato:C:F1'), ('fato:C:F1', 't'),
            ('fato:B:F1', 't'), ('s', 'fato:A:F1')]
    return dict(vertiports=ports, nodes=nodes, links=[{'id': f'L{k}', 'from': a, 'to': b} for k, (a, b) in enumerate(ends)])


def taken():
    """A study in which ids of the catalogue are used already."""
    base = pair()
    ports, routes = stored()
    base['vertiports'][0]['id'] = ports[0]['id']
    for item in base['links']:
        for key in ('from', 'to'):
            item[key] = item[key].replace('VP001', ports[0]['id'])
    base['nodes'][0].pop('fix'), base['nodes'][1].pop('fix')
    base['nodes'].append(dict(id=routes['links'][0]['id'], latitude=37, longitude=127))
    base['nodes'].append(dict(id='VP0001', latitude=37, longitude=127))
    return base


def speeds(rng):
    return rng.choice((None, {}, {'C': 47.3, 'F': 66.9, 'G': 47.3}, {k: rng.uniform(5, 90) for k in 'CFG'}))


def network(rng, decks=True):
    count = rng.randrange(2, 8)
    ports, pads = [], []
    grid = rng.random() < .3  # equal lengths, so that the order of the search decides
    place = (lambda: {'latitude': 37 + rng.randrange(5) / 50, 'longitude': 127 + rng.randrange(5) / 50}) if grid else (
        lambda: {'latitude': rng.uniform(37, 37.3), 'longitude': rng.uniform(126.8, 127.2)})
    for k in range(count):
        fatos = [{'id': f'F{n}', 'role': rng.choice(ROLES)} for n in range(1, rng.randrange(2, 5))]
        port = dict(id=f'VP{k}', name=rng.choice(('가', '나', f'P{k}')), **place(), stands=rng.randrange(1, 24), pattern=rng.choice(PATTERNS), fatos=fatos)
        if rng.random() < .5:
            port.update(approach_deg=rng.uniform(-360, 360), departure_deg=rng.randrange(-360, 361))
        if decks and rng.random() < .3:
            port['deck'] = square() if rng.random() < .5 else deck(rng)
        ports.append(port)
        pads += [(f'fato:VP{k}:{f["id"]}', f['role']) for f in fatos]
    nodes = [dict(id=f'N{k}', **place()) for k in range(rng.randrange(1, 14))]
    for node in nodes:
        if rng.random() < .3:
            node.update(altitude_m=rng.uniform(0, 900), altitude_reference=rng.choice(('agl', 'msl')), name='지점')
    links, pairs = [], set()

    def join(a, b, **more):
        if (a, b) not in pairs and a != b:
            pairs.update(((a, b), (b, a)) if a[0] == b[0] == 'N' else ((a, b),))
            links.append({'id': f'L{len(links)}', 'from': a, 'to': b, **more})
    for pad, role in pads:
        for _ in range(rng.randrange(0, 3)):
            if role != 'landing':
                join(pad, rng.choice(nodes)['id'])
            if role != 'takeoff':
                join(rng.choice(nodes)['id'], pad)
    for _ in range(rng.randrange(0, 3 * len(nodes))):
        join(rng.choice(nodes)['id'], rng.choice(nodes)['id'], **({'segment': rng.choice('FFCDG'), 'width_m': rng.uniform(20, 900)} if rng.random() < .3 else {}))
    rng.shuffle(links)
    return dict(name='그물', vertiports=ports, nodes=nodes, links=links)


def deck(rng):
    from models import vertiport_layout
    layout = vertiport_layout.generate_layout(vertiport_layout.validate_definition(dict(
        name='x', latitude=37, longitude=127, pattern=rng.choice(PATTERNS), gates=rng.randrange(1, 13), fatos=[{}] * rng.randrange(1, 4), heading_deg=rng.uniform(0, 360))))
    layout = {key: layout[key] for key in ('platform', 'fatos', 'gates', 'nodes', 'edges')}
    if rng.random() < .5:  # an old preview: only the lines
        layout['nodes'] = []
        layout['edges'] = [{k: v for k, v in e.items() if k not in ('from', 'to', 'id') or rng.random() < .1} for e in layout['edges']]
    return layout


def broken(rng, raw, chance=.85):
    """One value somewhere in it is something else."""
    raw = json.loads(json.dumps(raw))
    if rng.random() > chance:
        return raw
    here = raw
    while True:
        inside = [k for k, v in (here.items() if isinstance(here, dict) else enumerate(here)) if isinstance(v, (dict, list)) and v]
        if inside and rng.random() < .75:
            here = here[rng.choice(inside)]
            continue
        key = rng.choice(list(here) if isinstance(here, dict) else range(len(here)))
        value = rng.choice(ODD)
        if key in ('pattern', 'altitude_reference', 'segment', 'from', 'to', 'vertiport') and isinstance(value, (list, dict)):
            return raw
        if isinstance(here, dict) and rng.random() < .2:
            del here[key]
        else:
            here[key] = value
        return raw


def drawn_map(rng):
    """Vertiports and routes as the map keeps them."""
    raw = network(rng, decks=False)
    ports = [dict(id=p['id'], name=p['name'], latitude=p['latitude'], longitude=p['longitude'], gates=rng.randrange(1, 13), pattern=p['pattern'],
                  heading_deg=rng.uniform(0, 360), fatos=p['fatos'][:1]) for p in raw['vertiports']]
    for item in ports:
        item['fatos'] = [dict(item['fatos'][0], role='both')]
    if rng.random() < .2:
        ports[0]['layout'] = dict(deck(rng))
    return ports, dict(nodes=[dict(n, name=n.get('name', n['id']), altitude_m=300.0, altitude_reference='agl') for n in raw['nodes']],
                       links=[dict(k, name='', segment='C' if k['from'][0] == 'f' else 'G' if k['to'][0] == 'f' else k.get('segment', 'F'),
                                   **({'problem': 'x'} if rng.random() < .05 else {})) for k in raw['links']])


def run(case):
    from models import route_design as module
    name, given = case
    if name == 'validate':
        first = module.validate(given)
        return first, module.validate(first)
    if name == 'network':
        network, speeds = module.validate(given[0]), given[1]
        located = module.endpoints(network)
        graph = module.graph(network, located)
        ways = {p['id']: [module.paths_from(network, p['id'], speeds, located, graph, all_arrival_fatos=each) for each in (False, True)] for p in network['vertiports']}
        return located, {key: list(graph[key]) for key in graph}, ways, module.paths_from(network, 'none'), module.paths_from(network, network['vertiports'][0]['id']), module.check(network)
    if name == 'deck':
        first = module.deck_outline(given)
        return first, module.deck_outline(first)
    if name == 'distance':
        return module.distance_m(*given)
    if name == 'subset':
        network = module.validate(given[0])
        part = module.catalog_subset(network, set(given[1]))
        return part, part is network
    if name == 'existing':
        network = module.from_existing(*given)
        return network, module.to_existing(network), module.check(network)
    if name == 'facility':
        network = module.validate(given)
        return [answer(module.facility_deck, port) for port in network['vertiports']], answer(module.to_existing, network)
    if name == 'catalog':
        current, ports, routes, ids, title, saved = given
        return module.import_catalog(current, 'active', ports, routes, ids, title, saved)
    if name == 'twice':
        ports, routes, first, second = given
        network = module.import_catalog(None, 'active', ports, routes, first, '처음')
        network['vertiports'][0]['name'] = '고친 이름'
        network = module.import_catalog(network, 'active', ports, routes, second, '다음', True)
        return module.import_catalog(network, 'other', ports, routes, first, '다른 자료')
    return module.describe(), {key: getattr(module, key) for key in CONSTANTS}


def answer(function, *given):
    try:
        return function(*given)
    except ValueError as error:
        return str(error)
