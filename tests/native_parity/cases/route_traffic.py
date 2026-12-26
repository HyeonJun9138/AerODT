"""engine/simulation/route_traffic.py with route_airspace, route_surface and route_fleet: whole days over drawn networks, what a traffic
profile may be, the requests of a day, one calendar, one deck, one fleet, and the operator's plan that reads and changes the fleet."""
import copy
import importlib.util
import json
import math
import sys
from pathlib import Path


def neighbour(name):
    if name not in sys.modules:
        spec = importlib.util.spec_from_file_location(name, Path(__file__).with_name(f'{name}.py'))
        module = sys.modules[name] = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
    return sys.modules[name]


DESIGN, CITY = neighbour('route_design'), neighbour('managed_traffic')
WHOLE = {'daily_flights': (1, 20000), 'start_minutes': (0, 1439), 'end_minutes': (1, 1440), 'seed': (0, 2 ** 31 - 1), 'seats': (1, 30), 'daily_passengers': (0, 600000), 'altitude_layers': (1, 4)}
REAL = {'cruise_mps': (5, 150), 'terminal_mps': (3, 150), 'takeoff_s': (0, 600), 'landing_s': (0, 600), 'departure_separation_s': (5, 1800), 'arrival_separation_s': (5, 1800),
        'link_separation_m': (50, 50000), 'turnaround_s': (0, 14400), 'max_hold_s': (0, 14400), 'load_factor': (0, 1), 'on_time_s': (0, 3600), 'layer_spacing_m': (30, 1000),
        'taxi_speed_mps': (.2, 15)}
ODD = (None, '', 0, 1, 5, -1, 2.5, 7.0, 1e300, 10 ** 30, True, False, 'x', '12', math.nan, math.inf, -math.inf, [], [1], {}, {'a': 1})
GOOD_KIND = {'id': 'A', 'name': '기체', 'count': 3, 'seats': 4, 'cruise_mps': 60, 'initial': {'VP0': 2}}
GOOD_ROW = {'origin': 'VP0', 'destination': 'VP1', 'departure_minutes': 400, 'count': 2, 'passengers': 7}


def ports_of(rng, count=3, stands=3):
    return {'vertiports': [{'id': f'VP{k}', 'stands': stands, 'fatos': [{'id': 'F1'}]} for k in range(count)]}


def profiles(rng):
    """Every field of a profile with every kind of wrong value, in the order in which they are looked at."""
    for raw in (None, [], '', 0, [1], 'x', 5, {}, False):
        yield raw, None
    for limits in (WHOLE, REAL):
        for key, (low, high) in limits.items():
            for value in (*ODD, low, high, low - 1, high + 1, float(low), low + .5):
                yield {key: value}, None
    for value in ODD:
        for key in ('weights', 'hourly_weights', 'fleet', 'schedule'):
            yield {key: value}, None
        for key in ('arrival_management', 'demand_mode'):
            if not (key == 'arrival_management' and isinstance(value, (list, dict))):  # TypeError in the reference: a list as the key of a table
                yield {key: value}, None
        yield {'weights': {'a': 1, 'b': value}}, None
        yield {'hourly_weights': [1] * 23 + [value]}, None
        yield {'fleet': [value]}, None
        yield {'schedule': [value]}, None
        for key in GOOD_KIND:
            yield {'fleet': [GOOD_KIND | {key: value}]}, None
        yield {'fleet': [GOOD_KIND | {'initial': {'VP0': value}}]}, None
        for key in GOOD_ROW:
            yield {'schedule': [GOOD_ROW | {key: value}]}, None
            yield {'schedule': [GOOD_ROW | {key: value}], 'demand_mode': 'schedule'}, None
    for key in GOOD_KIND:
        yield {'fleet': [{k: v for k, v in GOOD_KIND.items() if k != key}]}, None
    for key in GOOD_ROW:
        yield {'schedule': [{k: v for k, v in GOOD_ROW.items() if k != key}]}, None
    for text in ('', ' ', 'x' * 40, 'x' * 41, ' ' + '역' * 40 + '\u3000', '역' * 80, '역' * 81, '\x1f a \u2029'):
        yield {'fleet': [GOOD_KIND | {'id': text}]}, None
        yield {'fleet': [GOOD_KIND | {'name': text}]}, None
    yield {'fleet': [GOOD_KIND, GOOD_KIND]}, None
    for count in (32, 33):
        yield {'fleet': [GOOD_KIND | {'id': f'T{k}', 'initial': {}} for k in range(count)]}, None
    for value in (0, 256, 257, 3, 2, 1):
        yield {'fleet': [GOOD_KIND | {'count': value}]}, None
    yield {'fleet': [GOOD_KIND | {'initial': {'VP0': 2, 'VP1': 2}}]}, None
    for value in (0, 1, 20000, 20001, 600000, 600001):
        yield {'schedule': [{'origin': 'a', 'destination': 'b', 'departure_minutes': 5, 'count': value}]}, None
        yield {'schedule': [{'origin': 'a', 'destination': 'b', 'departure_minutes': 5, 'passengers': value}]}, None
        yield {'schedule': [{'origin': 'a', 'destination': 'b', 'departure_minutes': 400, 'passengers': value}], 'demand_mode': 'schedule', 'seats': 30}, None
        yield {'schedule': [{'origin': 'a', 'destination': 'b', 'departure_minutes': 400, 'passengers': value}], 'demand_mode': 'schedule', 'fleet': [GOOD_KIND, GOOD_KIND | {'id': 'B', 'seats': 30}]}, None
    for minute in (389, 390, 389.999, 1289.99, 1290, 1440, 1440.5, 0):
        for mode in ('flights', 'schedule'):
            yield {'schedule': [GOOD_ROW | {'departure_minutes': minute}], 'demand_mode': mode}, None
    yield {'schedule': [GOOD_ROW] * 20001}, None
    yield {'schedule': [GOOD_ROW | {'destination': 'VP0'}]}, None
    yield {'schedule': [{k: v for k, v in GOOD_ROW.items() if k not in ('count', 'passengers')}]}, None
    for last in (1, 2):
        for mode in ('flights', 'schedule'):
            yield {'schedule': [GOOD_ROW | {'count': 19999}, GOOD_ROW | {'count': last}], 'demand_mode': mode}, None
    for start, end in ((0, 29), (0, 30), (700, 700), (1410, 1440), (1439, 1440), (800, 100)):
        yield {'start_minutes': start, 'end_minutes': end}, None
    for change in ({}, {'count': 9}, {'count': 10}, {'initial': {'VP9': 0}}, {'initial': {'VP0': 3}}, {'count': 5, 'initial': {'VP0': 4}}, {'initial': {'VP2': 0}}):
        yield {'fleet': [GOOD_KIND | change]}, ports_of(rng)
        yield {'fleet': [GOOD_KIND | change]}, ports_of(rng, stands=0)
    for change in ({}, {'origin': 'VP9'}, {'destination': 'VP9'}):
        for mode in ('flights', 'schedule', 'passengers'):
            yield {'schedule': [GOOD_ROW | change], 'demand_mode': mode}, ports_of(rng)


def traffic(rng, flights, ports, stands=4):
    start = rng.randint(0, 1200)
    end = min(1440, start + rng.randint(30, 420))
    given = {'daily_flights': flights, 'start_minutes': start, 'end_minutes': end, 'seed': rng.randrange(1000)}
    options = {'cruise_mps': (30, 90), 'terminal_mps': (15, 60), 'takeoff_s': (0, 60), 'landing_s': (0, 60), 'departure_separation_s': (5, 120), 'arrival_separation_s': (5, 180),
               'link_separation_m': (50, 4000), 'turnaround_s': (0, 1500), 'max_hold_s': (0, 1800), 'load_factor': (0, 1), 'on_time_s': (0, 600), 'layer_spacing_m': (30, 300),
               'taxi_speed_mps': (.5, 8)}
    for key, (low, high) in options.items():
        if rng.random() < .45:
            given[key] = rng.choice((low, high, rng.uniform(low, high), rng.randint(math.ceil(low), high)))
    if rng.random() < .5:
        given['altitude_layers'] = rng.randint(1, 4)
    if rng.random() < .3:
        given['seats'] = rng.randint(1, 12)
    if rng.random() < .4:
        given['arrival_management'] = rng.choice(('hold', 'ground_delay', 'ground_delay'))
    if rng.random() < .25:
        given['weights'] = {name: rng.choice((0, 1, 2.5, None, rng.uniform(0, 5))) for name in ports if rng.random() < .6}
    if rng.random() < .25:
        given['hourly_weights'] = [rng.choice((0, 1, None, rng.uniform(0, 9))) for _ in range(24)]
    mode = rng.random()
    if mode < .2:
        given.update(demand_mode='passengers', daily_passengers=rng.choice((0, 1, flights * 3, rng.randint(1, flights * 5))))
    elif mode < .5:
        rows = []
        for _ in range(rng.randint(1, max(1, flights // 3))):
            a, b = rng.sample(ports, 2) if len(ports) > 1 else (ports[0], 'nowhere')
            row = {'origin': a, 'destination': b, 'departure_minutes': rng.choice((start, rng.randrange(start, end), rng.uniform(start, end - .01), start + 5))}
            what = rng.random()
            if what < .7:
                row['count'] = rng.randint(1, 4)
            if what > .5:
                row['passengers'] = rng.randint(0, 20)
            rows.append(row)
        given.update(demand_mode='schedule', schedule=rows)
    if rng.random() < .5:
        kinds = []
        for k in range(rng.randint(1, 3)):
            initial = {name: rng.randint(0, 2) for name in ports if rng.random() < .4}
            kinds.append({'id': f'T{k}', 'count': max(1, sum(initial.values()) + rng.randint(0, 2)), 'seats': rng.randint(1, 9), 'initial': initial,
                          **({'name': f'기종 {k}'} if rng.random() < .7 else {}), **({'cruise_mps': rng.choice((40, 66.9, rng.uniform(30, 90)))} if rng.random() < .7 else {})})
        given['fleet'] = kinds
    return given


def full_decks(rng, n=None):
    """A ring of ports whose stands are all taken: nobody moves unless a whole circle does."""
    n = n or rng.randint(2, 4)
    names, spin = [chr(65 + k) for k in range(n)], rng.uniform(0, 6)
    place = {name: (37.5 + .05 * math.cos(spin + 2 * math.pi * k / n), 127 + .06 * math.sin(spin + 2 * math.pi * k / n)) for k, name in enumerate(names)}
    stands = rng.choice((1, 1, 2, 3))
    network = {'name': '가득', 'vertiports': [{'id': k, 'name': k, 'latitude': la, 'longitude': lo, 'stands': stands, 'fatos': rng.choice(([{'id': 'F1', 'role': 'both'}],
                                                                                                    [{'id': 'F1', 'role': 'both'}, {'id': 'F2', 'role': 'both'}]))} for k, (la, lo) in place.items()],
               'nodes': [{'id': 'N' + k, 'latitude': la + .01, 'longitude': lo, 'altitude_m': rng.choice((300, 300, 420))} for k, (la, lo) in place.items()], 'links': []}
    for name in names:
        network['links'] += [{'id': 'out' + name, 'from': f'fato:{name}:F1', 'to': 'N' + name}, {'id': 'in' + name, 'from': 'N' + name, 'to': f'fato:{name}:F1'}]
    pairs = [(a, b) for k, a in enumerate(names) for b in names[k + 1:]]
    network['links'] += [{'id': a + b, 'from': 'N' + a, 'to': 'N' + b} for a, b in (pairs if rng.random() < .7 else pairs[:n - 1])]
    network['drawn_decks'] = [name for name in names if rng.random() < .6]
    given = traffic(rng, rng.randint(3, 25), names)
    given['fleet'] = [{'id': 'X', 'count': stands * n - rng.choice((0, 0, 0, 1)), 'seats': rng.randint(1, 6), 'initial': {}}]
    if stands * n > 2 and rng.random() < .4:
        given['fleet'] = [{'id': 'X', 'count': 1, 'seats': 2, 'cruise_mps': 45}, {'id': 'Y', 'count': stands * n - 1, 'seats': 5, 'cruise_mps': 80}]
        if stands * n > 4:
            given['fleet'] = [{'id': f'K{k}', 'count': rng.randint(1, stands * n // 3), 'seats': rng.randint(1, 5), 'cruise_mps': rng.choice((40, 40, 70))} for k in range(3)]
            given['fleet'][0]['count'] += stands * n - sum(kind['count'] for kind in given['fleet'])
    return network, given


def crossing(rng):
    """Links that cross, touch, overlap or lie on one line at the same and at different heights."""
    step = rng.choice((.01, .013))
    on_grid = lambda: (37.5 + step * rng.randint(-3, 3), 127 + step * rng.randint(-3, 3))
    nodes = [{'id': f'N{k}', 'latitude': (p := on_grid())[0], 'longitude': p[1], 'altitude_m': rng.choice((300, 300, 300, 380, 420, 900)), 'altitude_reference': rng.choice(('agl', 'agl', 'agl', 'msl'))}
             for k in range(rng.randint(3, 9))]
    ports = [{'id': f'VP{k}', 'name': f'포트 {k}', 'latitude': (p := on_grid())[0], 'longitude': p[1], 'stands': rng.randint(1, 5),
              'fatos': rng.choice(([{'id': 'F1', 'role': 'both'}], [{'id': 'F1', 'role': 'takeoff'}, {'id': 'F2', 'role': 'landing'}]))} for k in range(rng.randint(2, 4))]
    links, known = [], set()
    for port in ports:
        out, into = rng.sample(range(len(nodes)), 2)
        links.append({'id': f'L{len(links)}', 'from': f'fato:{port["id"]}:F1', 'to': f'N{out}'})
        links.append({'id': f'L{len(links)}', 'from': f'N{into}', 'to': f'fato:{port["id"]}:{port["fatos"][-1]["id"]}'})
    for _ in range(rng.randint(4, 14)):
        a, b = sorted(rng.sample(range(len(nodes)), 2))
        if (a, b) not in known:
            known.add((a, b))
            links.append({'id': f'L{len(links)}', 'from': f'N{a}', 'to': f'N{b}'})
    return {'name': '교차', 'vertiports': ports, 'nodes': nodes, 'links': links}


def forked_circles(rng):
    """Full decks and few wishes: a circle closes only through one of several third ports, and which one is taken first is the order of their names."""
    network, given = full_decks(rng, rng.randint(4, 6))
    names = [port['id'] for port in network['vertiports']]
    count = sum(port['stands'] for port in network['vertiports'])
    given['fleet'] = [{'id': 'X', 'count': count, 'seats': 4, 'initial': {}}]
    a, b, *others = rng.sample(names, len(names))
    wishes = [(a, b), *((b, c) for c in others), *((c, a) for c in others if rng.random() < .8)]
    wishes += [(c, d) for c in others for d in others if c != d and rng.random() < .3]
    rows = [{'origin': o, 'destination': d, 'departure_minutes': given['start_minutes'] + rng.choice((0, 0, 0, 1)), 'count': rng.randint(1, 2), 'passengers': rng.randint(0, 9)} for o, d in wishes]
    given.update(demand_mode='schedule', schedule=rng.sample(rows, len(rows)))
    given.pop('daily_passengers', None)
    return network, given


def one_line(rng):
    """Waypoints on one line at different heights: links lie on each other for a part of their length, and climb or sink meanwhile."""
    along, sideways = .01, rng.choice((0, .01, .02))
    at = lambda i: {'latitude': 37.5 + along * i, 'longitude': 127 + sideways * i}
    places = rng.sample(range(9), rng.randint(4, 7))
    nodes = [{'id': f'N{k}', **at(i), 'altitude_m': rng.choice((300, 360, 420, 480, 600, 900)), 'altitude_reference': rng.choice(('agl',) * 5 + ('msl',))} for k, i in enumerate(places)]
    ports, links = [], []
    for k in range(rng.randint(2, 4)):
        beside = at(rng.randrange(9))
        ports.append({'id': f'VP{k}', 'name': f'포트 {k}', 'latitude': beside['latitude'] - .005, 'longitude': beside['longitude'] + .012, 'stands': rng.randint(2, 6), 'fatos': [{'id': 'F1', 'role': 'both'}]})
        out, into = rng.sample(range(len(nodes)), 2)
        links += [{'id': f'P{k}o', 'from': f'fato:VP{k}:F1', 'to': f'N{out}'}, {'id': f'P{k}i', 'from': f'N{into}', 'to': f'fato:VP{k}:F1'}]
    pairs = [(a, b) for a in range(len(nodes)) for b in range(a + 1, len(nodes))]
    for a, b in rng.sample(pairs, min(len(pairs), rng.randint(3, 12))):
        a, b = rng.choice(((a, b), (b, a)))
        links.append({'id': f'{rng.choice("KLM")}{len(links)}', 'from': f'N{a}', 'to': f'N{b}'})
    given = traffic(rng, rng.randint(10, 60), [port['id'] for port in ports])
    given.update(altitude_layers=rng.randint(1, 4), layer_spacing_m=rng.choice((30, 60, 120, 150)), end_minutes=min(1440, given['start_minutes'] + rng.choice((30, 60, 120))))
    if given.get('demand_mode') == 'schedule':
        given['schedule'] = [row | {'departure_minutes': given['start_minutes'] + rng.randrange(30)} for row in given['schedule']]
    return {'name': '한 줄', 'vertiports': ports, 'nodes': nodes, 'links': links}, given


def even_times(rng):
    """Times that fall on whole minutes and hours, delays of exactly 5, 15 and 30 minutes, links that are full with one flight."""
    network = CITY.city(rng, rng.randint(2, 3))
    names = [port['id'] for port in network['vertiports']]
    start = 60 * rng.randint(1, 20) - rng.choice((0, 0, 30))
    rows = [{'origin': (ends := rng.sample(names, 2))[0], 'destination': ends[1], 'departure_minutes': start + rng.choice((0, 0, 1, 2, 5, 10, 59)), 'count': rng.randint(1, 9)} for _ in range(rng.randint(1, 5))]
    given = {'start_minutes': start, 'end_minutes': start + rng.choice((60, 90, 120)), 'demand_mode': 'schedule', 'schedule': rows, 'link_separation_m': 50, 'taxi_speed_mps': rng.choice((1.5, 1, 3)),
             'departure_separation_s': rng.choice((40, 80, 100, 180, 280)), 'arrival_separation_s': 5, 'turnaround_s': rng.choice((0, 60, 600)), 'on_time_s': rng.choice((0, 300, 900)), 'max_hold_s': 14400}
    if rng.random() < .3:
        given.update(link_separation_m=50000, terminal_mps=rng.choice((3, 15)), cruise_mps=rng.choice((5, 15, 60)))
    return network, given


def crowded_requests(rng):
    """Thousands of requests, so that some fall into the last tenth of a second, and shares that are whole numbers but for the last bit."""
    names = [f'VP{k}' for k in range(rng.randint(2, 7))]
    start = rng.choice((0, 390, 600, 1410))
    given = {'start_minutes': start, 'end_minutes': min(1440, start + rng.choice((30, 30, 90, 600, 1440))), 'seed': rng.randrange(2 ** 31), 'daily_flights': rng.choice((12, 60, 120, 1000, 9000, 20000)),
             'hourly_weights': [rng.choice((.1, .1, .2, .3, .7, 1 / 3)) for _ in range(24)], 'weights': {name: rng.choice((.1, .1, .2, .3, 1 / 3, 1000)) for name in names if rng.random() < .8}}
    if rng.random() < .3:
        given.update(demand_mode='passengers', daily_passengers=rng.choice((1, 13, 4000, 79999)), seats=rng.choice((4, 7)))
    return given, {a: {b: [] for b in names if b != a} for a in names}, {'vertiports': [{'id': name} for name in names]}, {}


def crowded_calendar(rng):
    """Bookings close together with very different headways and lengths: a later one may reach further back than the next."""
    steps = [('add', rng.randint(0, 240), rng.choice((0, 1, 10, 45.5)), rng.choice((-1, 0, 1)), rng.choice((0, 0, 3, 90, 150.25))) for _ in range(rng.randint(2, 12))]
    return steps + [(rng.choice(('ask', 'ask', 'ask', 'busy', 'undo')), rng.randint(-60, 260), rng.choice((0, 5, 20, 45.5)), rng.choice((-1, 0, 1)), rng.choice((0, 2, 60))) for _ in range(30)]


def deck(rng):
    """A deck drawn on a small grid, so that its taxi links meet, overlap and end nowhere."""
    at = lambda: [rng.randint(-5, 5) * 10, rng.randint(-5, 5) * 10] if rng.random() < .8 else [rng.uniform(-50, 50), rng.uniform(-50, 50)]
    pads = [{'id': f'F{k + 1}', 'radius_m': 8} for k in range(rng.randint(1, 3))]
    gates = [{'id': f'G{k + 1}', 'radius_m': rng.choice((6, 6, 7.5, 9))} for k in range(rng.randint(0, 5))]
    names = [p['id'] for p in pads + gates] + [f'J{k}' for k in range(rng.randint(0, 4))]
    where = {name: at() for name in names}
    edges = []
    junctions = [name for name in names if name[0] == 'J']
    for k in range(rng.randint(1, 16)):
        a, b = rng.choice(names), rng.choice(names)
        if junctions and rng.random() < .8:  # a way that leads on: pads are ends only
            a = rng.choice(junctions)
            b = names[k % len(names)]
        if rng.random() < .1:
            a, b = rng.choice(((a, 'gone'), ('gone', b)))
        edges.append({'id': f'E{k}', 'from': a, 'to': b, 'direction': rng.choice(('both', 'both', 'forward')),
                      'points_m': [where.get(a, at()), *(at() for _ in range(rng.choice((0, 0, 1, 2)))), where.get(b, at())]})
    return {'fatos': pads, 'gates': gates, 'nodes': [{'id': name} for name in names], 'edges': edges}


def cases(rng, count):
    """The written cases and drawn ones by turns, so that a short run has some of every kind."""
    yield 'words', None
    wrong = [('traffic', given) for given in profiles(rng)]
    rng.shuffle(wrong)
    drawn = drawn_cases(rng)
    for case in (*written_days(rng), *wrong[:300], *long_days(rng), *wrong[300:]):
        yield case
        yield next(drawn)
    yield from drawn


def written_days(rng):
    yield 'day', ({}, {})
    yield 'day', ({'vertiports': 5}, {'daily_flights': 0})
    yield 'day', (CITY.city(rng, 3), {'daily_flights': 0})
    yield 'day', (CITY.city(rng, 3) | {'links': []}, {})
    yield 'day', (CITY.city(rng, 3), {'weights': {f'VP{k}': 0 for k in range(3)}})
    yield 'day', (CITY.city(rng, 3), {'hourly_weights': [0] * 24})
    yield 'day', (CITY.city(rng, 3), {'demand_mode': 'passengers', 'daily_passengers': 0})
    yield 'day', (CITY.city(rng, 3), {'demand_mode': 'passengers', 'daily_passengers': 600000, 'seats': 1})
    yield 'day', (CITY.city(rng, 3), {'demand_mode': 'schedule', 'schedule': [{'origin': 'VP0', 'destination': 'VP7', 'departure_minutes': 400, 'count': 1}]})
    yield 'day', (CITY.city(rng, 3), {'demand_mode': 'schedule'})
    yield 'day', (CITY.city(rng, 3), {'fleet': []})
    yield 'day', (CITY.city(rng, 3), {'fleet': [{'id': 'A', 'count': 256, 'seats': 4}]})
    yield 'day', (DESIGN.pair(), {'demand_mode': 'schedule', 'schedule': [{'origin': 'VP001', 'destination': 'VP002', 'departure_minutes': 391, 'count': 20000, 'passengers': 600000}], 'fleet': []})
    for number, stands in ((1, 1), (2, 3), (3, 1)):  # a port that nobody reaches and one that nobody leaves, in a timetable that asks for both
        city = CITY.city(rng, 5)
        city['links'] = [link for link in city['links'] if not link['to'].startswith(f'fato:VP{number}:') and not link['from'].startswith('fato:VP4:')]
        for port in city['vertiports']:
            port['stands'] = stands
        yield 'day', (city, {'demand_mode': 'schedule', 'fleet': [{'id': 'A', 'count': 5 * stands, 'seats': 4}], 'schedule': [
            {'origin': f'VP{a}', 'destination': f'VP{b}', 'departure_minutes': 400 + 10 * k, 'count': 1 + k % 2} for k, (a, b) in enumerate((a, b) for a in range(5) for b in range(5) if a != b)]})
    for stands, kinds in (((1, 1, 0), None), ((3, 1, 2), None), ((3, 1, 2), 6), ((3, 1, 2), 7), ((1, 4), 3)):  # decks of one stand, a fleet that just fits
        yield 'fleet', ({'vertiports': [{'id': f'VP{k}', 'stands': n, 'fatos': []} for k, n in enumerate(stands)]}, kinds and [{'id': 'K', 'count': kinds, 'seats': 4, 'initial': {}}], 5,
                        [('VP0', 'VP1', 30.0, 60), ('VP1', 'VP0', 90.5, 0)])
    yield 'deck', ({'id': 'VP', 'stands': 2, 'fatos': [{'id': 'F1'}]}, 1.7, [('F1', 'G1')])
    twice = {'schedule': [GOOD_ROW | {'count': 19999}, GOOD_ROW | {'count': 2}]}
    yield 'demand', (twice, {}, {'vertiports': [{'id': 'VP0'}, {'id': 'VP1'}]}, {'demand_mode': 'schedule'})
    yield 'demand', ({'schedule': [GOOD_ROW]}, {}, {'vertiports': [{'id': 'VP0'}]}, {'demand_mode': 'schedule'})


def long_days(rng):
    for n in range(4):  # full days
        yield 'day', (CITY.city(rng, 5), {'daily_flights': 300 + 150 * n, 'altitude_layers': 1 + n % 3, 'arrival_management': ('hold', 'ground_delay')[n % 2]})
    yield 'installed', {'daily_flights': 350}
    yield 'installed', {'daily_flights': 500, 'start_minutes': 420, 'end_minutes': 600, 'altitude_layers': 3, 'seed': 5}
    for body in ({'demand_mode': 'capacity', 'capacity_pct': 100, 'seed': 44}, {'demand_mode': 'capacity', 'capacity_pct': 60}, {}, {'demand_mode': 'flights', 'daily_flights': 40},
                 {'demand_mode': 'flights', 'daily_flights': 30, 'fleet': [{'id': 'A', 'name': '넷', 'count': 5, 'seats': 4, 'initial': {'VP001': 2}}]},
                 {'demand_mode': 'passengers', 'daily_passengers': 90, 'seats': 6}, {'demand_mode': 'flights', 'daily_flights': 49}, {'demand_mode': 'x'},
                 {'demand_mode': 'flights', 'daily_flights': 20, 'fleet': [{'id': 'A', 'count': 900, 'seats': 4}]}):
        yield 'plan', body


def drawn_cases(rng):
    while True:
        if rng.random() < .3:
            kind, make = rng.choice((('day', forked_circles), ('day', one_line), ('day', one_line), ('day', even_times), ('demand', crowded_requests), ('calendar', crowded_calendar)))
            yield kind, make(rng)
            continue
        what = rng.random()
        if what < .08:
            yield 'calendar', [(rng.choice(('add', 'add', 'ask', 'ask', 'busy', 'undo')), round(rng.uniform(0, 900), rng.choice((0, 0, 3))), rng.choice((0, 10, 30.0, rng.uniform(0, 200))),
                                rng.choice((-1, 0, 0, 1)), rng.choice((0, 5, 20.0, 60))) for _ in range(60)]
        elif what < .14:
            grid = lambda: (rng.randint(-3, 3) * rng.choice((1, 1, .01)), rng.randint(-3, 3)) if rng.random() < .8 else (rng.uniform(-3, 3), rng.uniform(-3, 3))
            on_line = lambda: (lambda x: (x, 2 * x))(rng.randint(-4, 4))
            yield 'crossing', [tuple((on_line if rng.random() < .3 else grid)() for _ in range(4)) if k % 4 else tuple(on_line() for _ in range(4)) for k in range(40)]
        elif what < .20:
            names = [f'VP{k}' for k in range(rng.randint(1, 6))]
            yield 'demand', (traffic(rng, rng.randint(1, 400), names), {a: {b: [] for b in names if b != a and rng.random() < .8} for a in names}, {'vertiports': [{'id': n} for n in names]}, {})
        elif what < .30:
            drawn = deck(rng)
            ends = [n['id'] for n in drawn['nodes']] + ['none']
            port = rng.choice(({'deck': drawn, 'deck_kind': 'saved'}, {'deck': drawn}, {'deck': drawn, 'deck_kind': 'generated'}, {}))
            yield 'deck', ({'id': 'VP', 'stands': rng.randint(1, 5), 'fatos': drawn['fatos'], **port}, rng.choice((1.5, 2, rng.uniform(.5, 8))),
                           [(rng.choice(ends), rng.choice(ends)) for _ in range(8)])
        elif what < .36:
            names = [f'VP{k}' for k in range(rng.randint(1, 5))]
            kinds = traffic(rng, 5, names).get('fleet') if rng.random() < .5 else [{'id': f'K{k}', 'count': rng.randint(1, 9), 'seats': rng.randint(1, 6), 'initial': rng.choice(({}, {}, {}, {names[0]: 1}, {'VP4': 1}))}
                                                                                   for k in range(rng.randint(1, 2))]
            yield 'fleet', ({'vertiports': [{'id': n, 'stands': rng.randint(0, 6), 'fatos': []} for n in names]}, kinds, rng.randint(1, 8),
                            [(rng.choice(names), rng.choice(names), rng.uniform(0, 500), rng.randint(0, 900)) for _ in range(12)])
        elif what < .52:
            yield 'day', full_decks(rng)
        elif what < .70:
            network = crossing(rng)
            yield 'day', (network, traffic(rng, rng.randint(1, 40), [p['id'] for p in network['vertiports']]))
        elif what < .76:
            network = DESIGN.network(rng)
            yield 'day', (network, traffic(rng, rng.randint(1, 40), [p['id'] for p in network['vertiports']] or ['VP0']))
        elif what < .77:
            yield 'plan', traffic(rng, rng.randint(1, 30), ['VP001', 'VP002', 'VP003'])
        else:
            network = CITY.city(rng, busy=rng.choice((.4, 1, 1, 2)))
            if rng.random() < .5:
                network['drawn_decks'] = [port['id'] for port in network['vertiports'] if rng.random() < .7]
            yield 'day', (network, traffic(rng, rng.randint(1, 110), [p['id'] for p in network['vertiports']]))


class RouteStudies:
    def __init__(self):
        from solutions.aam.integrated_operations.mission.psu_lab import demo_network
        self.study = {'id': 'saved', 'name': '시험장', 'network': demo_network(), 'traffic': {
            'start_minutes': 390, 'end_minutes': 450, 'demand_mode': 'schedule',
            'schedule': [{'origin': 'VP001', 'destination': 'VP003', 'departure_minutes': 390, 'count': 2, 'passengers': 4}]}}

    def list(self):
        return [{'id': 'saved', 'name': '시험장'}]

    def get(self, key):
        return self.study if key == 'saved' else None

    def existing(self):
        return {'network': self.study['network']}


class PsuStudies:
    def list(self):
        return []

    def describe(self):
        from solutions.aam.integrated_operations.mission.psu_lab import simulation_basis
        return {'rulebook': {'templates': [simulation_basis()[0]]}}

    def network(self, key):
        return {'network': self.describe() and RouteStudies().study['network']}

    def get(self, key):
        return None


def use_calendar(steps):
    from engine.simulation.route_airspace import Airspace, Calendar
    calendar, held, answers = Calendar(), [], []
    for what, at, duration, direction, gap in steps:
        if what == 'add':
            held.append((calendar, calendar.add(at, duration, direction, gap)))
        elif what == 'undo':
            Airspace.undo(held[-2:])
            del held[-2:]
        elif what == 'busy':
            answers.append(calendar.busy(at, at + 3 * duration))
        else:
            reasons = set()
            answers.append((calendar.earliest(at, duration, direction, gap), calendar.earliest(at, duration),
                            Airspace.settle(at, [(calendar, -5, duration, direction, gap, 'corridor'), (calendar, 7.5, 3, 0, 0, 'stand')], reasons), sorted(reasons)))
    return answers, [tuple(run) for run in calendar.runs], calendar.max_span


def use_deck(port, speed, ways):
    from engine.simulation.route_airspace import Airspace
    from engine.simulation.route_surface import Surface, gate_ids
    surface, answers, seen = Surface(port, speed), [], []
    for a, b in ways:
        path = surface.path(a, b)
        if path is None:
            answers.append(None)
            continue
        claims = path['claims']
        for claim in claims:
            if not any(claim[0] is known for known in seen):
                seen.append(claim[0])
        reasons = set()
        start = Airspace.settle(3, claims, reasons)
        for cal, offset, duration, direction, gap, _ in claims:
            cal.add(start + offset, duration, direction, gap)
        answers.append((path['duration'], path['clear'], path['points'], [(next(i for i, known in enumerate(seen) if known is claim[0]), *claim[1:]) for claim in claims], start, sorted(reasons)))
    return gate_ids(port), surface.kind, surface.single_pad, answers


def use_fleet(network, kinds, seats, moves):
    from engine.simulation.route_fleet import Fleet
    from engine.simulation import route_traffic
    fleet = Fleet(network, {**route_traffic.validate_traffic({'fleet': kinds, 'seats': seats}), 'more': 1})
    answers = [fleet.report()]
    for number, (a, b, leaves, stays) in enumerate(moves):
        tails, stand = fleet.candidates(a), fleet.free(b)
        answers.append([t.id for t in tails])
        if not tails or stand is None:
            continue
        tail = tails[0]
        assert tail.stand.aircraft is tail and stand in fleet.stands[b] and tail in fleet.aircraft
        answers.append((tail.kind['seats'], tail.kind.get('asset_id'), tail.stand.id, tail.stand.gate, tail.stand.vertiport, stand.id, stand.free_s, tail.ready_s, tail.initial_stand.id, tail.flights))
        if number == 7:  # as the planner takes one out that fits nowhere
            tail.stand.aircraft = None
            tail.stand = None
            continue
        tail.kind = dict(tail.kind, asset_id=f'model {number}')
        fleet.dispatch([(tail, stand, {'stand_release_s': leaves, 'at_stand_s': leaves + 100})], stays)
        assert tail.stand is stand and stand.aircraft is tail
    return answers, [(t.id, sorted(t.kind.items()), t.flights, t.stand is None, t.initial_stand.vertiport) for t in fleet.aircraft], [
        [(s.id, s.free_s, s.aircraft and s.aircraft.id) for s in stands] for stands in fleet.stands.values()]


def names_anew():
    """mutate.py puts a changed module in the place of one of the four; the others took its names when they were imported."""
    parts = {name: importlib.import_module(f'engine.simulation.{name}') for name in ('route_airspace', 'route_surface', 'route_fleet', 'route_traffic')}
    for user, name, source in (('route_traffic', 'Airspace', 'route_airspace'), ('route_traffic', 'Fleet', 'route_fleet'), ('route_traffic', 'Surface', 'route_surface'), ('route_surface', 'Calendar', 'route_airspace')):
        if hasattr(parts[user], name):
            setattr(parts[user], name, getattr(parts[source], name))


def run(case):
    from engine.simulation import route_traffic as module
    names_anew()
    name, given = case
    if name == 'traffic':
        return module.validate_traffic(*given)
    if name == 'words':
        return module.describe(), module.validate_traffic(), sorted(module.DEFAULT_TRAFFIC.items(), key=lambda item: item[0]), module.MAX_FLIGHTS, module.REPLAY_FLIGHTS, module.ARRIVAL_MANAGEMENT
    if name == 'demand':
        profile, reachable, network, unchecked = given
        return module.demand(network, module.validate_traffic(profile) | unchecked, reachable)
    if name == 'calendar':
        return use_calendar(given)
    if name == 'crossing':
        from engine.simulation.route_airspace import _crossing
        return [_crossing(*ends) for ends in given]
    if name == 'deck':
        return use_deck(*given)
    if name == 'fleet':
        return use_fleet(*given)
    if name == 'plan':
        from solutions.aam.integrated_operations.mission.integrated_operations_plan import OperationsPlanner
        return OperationsPlanner(RouteStudies(), PsuStudies(), max_requests=48).plan({'route_study': 'example', 'rulebook': 'standard', 'traffic': given})
    if name == 'installed':
        from models import route_design
        example = DESIGN.EXAMPLE
        ports = json.loads((example / 'vertiports.json').read_text(encoding='utf-8'))['vertiports']
        return module.analyze(route_design.from_existing(ports, json.loads((example / 'routes.json').read_text(encoding='utf-8'))), given)
    network, profile = given
    if isinstance(network, dict) and 'drawn_decks' in network:
        from models import route_design
        network = copy.deepcopy(network)
        for port in network['vertiports']:
            if port['id'] in network['drawn_decks']:
                port['deck'], port['deck_kind'] = route_design.facility_deck({'pattern': 'row', 'departure_deg': 40.0} | port), 'generated'
    result = module.analyze(network, profile)
    return json.dumps(result, ensure_ascii=False) if len(result['replay']['flights']) < 60 else result  # as the browser gets it: 0 is not 0.0
