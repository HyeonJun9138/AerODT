"""engine/simulation/managed_traffic.py: whole days of point traffic with every kind of seat, and what a traffic profile may be."""
import importlib.util
import math
import sys
from pathlib import Path


def neighbour(name):
    if name not in sys.modules:
        spec = importlib.util.spec_from_file_location(name, Path(__file__).with_name(f'{name}.py'))
        module = sys.modules[name] = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
    return sys.modules[name]


BOOKS, DESIGN = neighbour('psu_rulebook'), neighbour('route_design')
WHOLE = {'daily_flights': (1, 6000), 'start_minutes': (0, 1439), 'end_minutes': (1, 1440), 'seed': (0, 2 ** 31 - 1), 'seats': (1, 30), 'altitude_levels': (1, 4)}
REAL = {'cruise_mps': (5, 150), 'terminal_mps': (3, 150), 'takeoff_s': (0, 600), 'landing_s': (0, 600), 'departure_separation_s': (5, 1800), 'arrival_separation_s': (5, 1800),
        'link_separation_m': (50, 50000), 'crossing_separation_s': (0, 600), 'turnaround_s': (0, 14400), 'load_factor': (0, 1), 'on_time_s': (0, 3600), 'late_s': (30, 14400),
        'endurance_s': (300, 36000), 'mixed_separation_s': (5, 1800), 'entry_separation_s': (0, 1800)}
ODD = (None, '', 0, 1, 5, -1, 2.5, 7.0, 1e300, 10 ** 30, True, False, 'x', '12', math.nan, math.inf, -math.inf, [], [1], {}, {'a': 1})


def city(rng, ports=None, busy=1.0):
    """Vertiports around a few crossing corridors: every one reaches most of the others, often by two ways."""
    ports = ports or rng.randint(2, 6)
    where = [(37.5 + rng.uniform(-.09, .09), 126.95 + rng.uniform(-.13, .13)) for _ in range(ports)]
    nodes, links, vertiports = [], [], []
    centre = [(37.5 + .03 * math.cos(k * 2.1), 126.95 + .04 * math.sin(k * 2.1)) for k in range(3)]
    for k, (lat, lon) in enumerate(centre):
        nodes.append({'id': f'C{k}', 'name': f'교차 {k}', 'latitude': lat, 'longitude': lon, 'altitude_m': 300.0, 'altitude_reference': 'agl'})
    link = lambda a, b, **more: links.append({'id': f'L{len(links)}', 'from': a, 'to': b, **more})
    for a, b in ((0, 1), (1, 2), (2, 0)):
        link(f'C{a}', f'C{b}', segment='F')
    for k, (lat, lon) in enumerate(where):
        name = f'VP{k}'
        fatos = rng.choice(([{'id': 'F1', 'role': 'both'}], [{'id': 'F1', 'role': 'takeoff'}, {'id': 'F2', 'role': 'landing'}],
                            [{'id': 'F1', 'role': 'both'}, {'id': 'F2', 'role': 'landing'}, {'id': 'F3', 'role': 'both'}]))
        vertiports.append({'id': name, 'name': f'포트 {k}', 'latitude': lat, 'longitude': lon, 'stands': max(1, round(rng.randint(1, 9) * busy)), 'fatos': fatos})
        out, into = f'O{k}', f'I{k}'
        nodes.append({'id': out, 'name': out, 'latitude': lat + .008, 'longitude': lon + .004})
        nodes.append({'id': into, 'name': into, 'latitude': lat - .006, 'longitude': lon + .007})
        for fato in fatos:
            if fato['role'] != 'landing':
                link(f'fato:{name}:{fato["id"]}', out if rng.random() < .8 else f'C{rng.randrange(3)}')
            if fato['role'] != 'takeoff':
                link(into if rng.random() < .8 else f'C{rng.randrange(3)}', f'fato:{name}:{fato["id"]}')
        for end in (out, into):
            for middle in rng.sample(range(3), rng.choice((1, 2, 2, 3))):
                link(end, f'C{middle}', segment='F')
    return {'name': '도시', 'vertiports': vertiports, 'nodes': nodes, 'links': links}


def traffic(rng, flights):
    start = rng.randint(0, 1200)
    given = {'daily_flights': flights, 'start_minutes': start, 'end_minutes': min(1440, start + rng.randint(30, 420)), 'seed': rng.randrange(1000)}
    options = {'cruise_mps': (30, 90), 'terminal_mps': (15, 60), 'takeoff_s': (0, 60), 'landing_s': (0, 60), 'departure_separation_s': (5, 120), 'arrival_separation_s': (5, 180),
               'link_separation_m': (50, 4000), 'crossing_separation_s': (0, 60), 'turnaround_s': (0, 1500), 'load_factor': (0, 1), 'on_time_s': (0, 600), 'late_s': (30, 1500),
               'endurance_s': (300, 4000), 'mixed_separation_s': (5, 200), 'entry_separation_s': (0, 150)}
    for key, (low, high) in options.items():
        if rng.random() < .45:
            given[key] = rng.choice((low, high, rng.uniform(low, high), rng.randint(low, high)))
    if rng.random() < .5:
        given['altitude_levels'] = rng.randint(1, 4)
    if rng.random() < .3:
        given['seats'] = rng.randint(1, 12)
    if rng.random() < .4:
        given['entry_per_fato'] = rng.random() < .5
    if rng.random() < .3:
        given['weights'] = {f'VP{k}': rng.choice((0, 1, 2.5, None, rng.uniform(0, 5))) for k in range(5) if rng.random() < .6}
    return given


def seat_of(rng):
    kind = rng.random()
    if kind < .7:
        return 'rules', BOOKS.rulebook(rng) | {'name': 'n'}
    if kind < .8:
        return 'derived', BOOKS.rulebook(rng) | {'name': 'n'}
    if kind < .9:
        return 'drawn', rng.randrange(10 ** 6)
    if kind < .97:
        return 'insists', rng.choice(('wait_on_fato', 'wait_on_fato', 'divert', 'other_fato', 'reroute', 'change_level', 'slow_down'))
    return 'stubborn', None


def requests_of(rng, network, count):
    ports = [port['id'] for port in network['vertiports']]
    rows = []
    for k in range(count):
        origin, destination = rng.sample(ports, 2)
        rows.append({'id': f'R{k}', 'requested_s': round(rng.uniform(20000, 30000), 1), 'origin': origin, 'destination': destination, 'passengers': rng.randint(1, 8), 'group': [k],
                     **({'status': 'asked'} if k % 7 == 0 else {})})
    return rows


def cases(rng, count):
    yield 'words', None
    for raw in (None, [], '', 0, [1], 'x', 5, {}):
        yield 'traffic', raw
    for limits in (WHOLE, REAL):
        for key, (low, high) in limits.items():
            for value in (*ODD, low, high, low - 1, high + 1, float(low), low + .5):
                yield 'traffic', {key: value}
    for value in ODD:
        yield 'traffic', {'weights': value}
        yield 'traffic', {'weights': {'a': 1, 'b': value}}
        yield 'traffic', {'entry_per_fato': value}
        yield 'traffic', {'entry_separation_s': 10, 'entry_per_fato': value}
    for start, end in ((0, 29), (0, 30), (700, 700), (1410, 1440), (1439, 1440), (800, 100)):
        yield 'traffic', {'start_minutes': start, 'end_minutes': end}
    yield 'day', ({}, {}, ('stubborn', None), None, None)
    yield 'day', ({'vertiports': 5}, {'daily_flights': 0}, ('stubborn', None), None, None)
    yield 'day', (city(rng, 3), {'daily_flights': 0}, ('stubborn', None), None, None)
    yield 'day', (city(rng, 3) | {'links': []}, {}, ('stubborn', None), None, None)
    for n in range(6):  # full days
        yield 'day', (city(rng, 5), {'daily_flights': 600 + 150 * n, 'altitude_levels': 1 + n % 3, **({'entry_separation_s': 40, 'mixed_separation_s': 50} if n % 2 else {})}, ('template', n % 3),
                      {'key': ('request', 'passengers', 'distance')[n % 3], 'window_s': 120.0}, None)
    while True:
        what = rng.random()
        if what < .08:
            yield 'calendar', (traffic(rng, 5), [(rng.random() < .6, round(rng.uniform(0, 900), rng.choice((0, 3))), rng.choice(('departure', 'arrival')), rng.choice((0.0, 0.0, 12.5, 90.0)))
                                                 for _ in range(40)])
        elif what < .14:
            ports = [f'VP{k}' for k in range(rng.randint(1, 6))]
            yield 'demand', (traffic(rng, rng.randint(1, 400)), {a: [b for b in ports if b != a and rng.random() < .8] for a in ports})
        elif what < .17:
            network = DESIGN.network(rng)
            wanted = requests_of(rng, network, 9) if len(network['vertiports']) > 1 and rng.random() < .3 else None  # no way leads to some of them
            yield 'day', (network, traffic(rng, rng.randint(1, 60)), seat_of(rng), None, wanted)
        else:
            network = city(rng, busy=rng.choice((.4, 1, 1, 2)))
            order = rng.choice((None, None, {}, {'key': rng.choice(('request', 'passengers', 'distance')), 'window_s': rng.choice((0, 120.0, 600))}))
            wanted = requests_of(rng, network, rng.randint(1, 90)) if rng.random() < .3 else None
            yield 'day', (network, traffic(rng, rng.randint(1, 160)), seat_of(rng), order, wanted)


class Stubborn:
    def decide(self, situation, context, refused=()):
        return None if refused else {'rule': 'only', 'action': 'air_hold', 'limit': 20.0}


class Insists:
    """One answer to everything, whether it helped or not."""
    def __init__(self, action):
        self.action = action

    def decide(self, situation, context, refused=()):
        return {'rule': 'only', 'action': self.action, 'limit': 60.0} if situation != 'departure_fato' else {'action': 'ground_wait'}


class Drawn:
    """Answers anything, also what is not allowed, and keeps what it was asked."""
    def __init__(self, seed):
        import random
        self.random, self.asked = random.Random(seed), []

    def decide(self, situation, context, refused=()):
        self.asked.append((situation, context, refused))
        action = self.random.choice(('ground_wait', 'air_hold', 'wait_on_fato', 'slow_down', 'reroute', 'other_fato', 'change_level', 'divert', 'carry_on', 'cancel', 'ground_wait', 'fly'))
        answer = {'action': action}
        if self.random.random() < .8:
            answer['rule'] = self.random.choice(('a', 'b', 'c', None))
        if self.random.random() < .4:
            answer['limit'] = self.random.choice((None, 0, 5, 40.0, 600))
        return answer if self.random.random() < .97 else self.random.choice((None, {}))


def seat_from(kind, given):
    from solutions.aam.integrated_operations.stakeholders import psu_rulebook
    if kind == 'stubborn':
        return Stubborn()
    if kind == 'insists':
        return Insists(given)
    if kind == 'drawn':
        return Drawn(given)
    if kind == 'template':
        return psu_rulebook.RulebookSeat(psu_rulebook.templates()[given]['rulebook'])
    if kind == 'rules':
        return psu_rulebook.RulebookSeat(given)

    class Derived(psu_rulebook.RulebookSeat):
        def __init__(self, rulebook):
            super().__init__(rulebook)
            self.omitted = []

        def decide(self, situation, context, refused=()):
            tried = list(refused)
            while True:
                answer = super().decide(situation, context, tried)
                if answer is None or answer['action'] not in ('air_hold', 'slow_down'):
                    return answer
                self.omitted.append(answer['action'])
                tried.append(answer['rule'])
    return Derived(given)


def run(case):
    from engine.simulation import managed_traffic as module
    name, given = case
    if name == 'traffic':
        return module.validate_traffic(given)
    if name == 'words':
        return module.describe(), module.validate_traffic(), sorted(module.DEFAULT_TRAFFIC.items(), key=lambda item: item[0]), module.MAX_FLIGHTS, module.MAX_EVENTS
    if name == 'demand':
        return module.demand(None, module.validate_traffic(given[0]), given[1])
    if name == 'calendar':
        pad, answers = module._Fato(module.validate_traffic(given[0])), []
        for add, at, kind, extra in given[1]:
            if add:
                pad.add(at, kind, f'{kind}{at}', extra)
            answers.append(pad.earliest(at + 3, kind, extra))
        return answers
    network, traffic, seat, order, requests = given
    seat = seat_from(*seat)
    result = module.analyze(network, traffic, seat, order, requests=requests)
    return result, getattr(seat, 'asked', None), getattr(seat, 'omitted', None)
