"""models/rotation_dispatch.py: whole timetables of small networks, from a few decks to an hour with too many legs to look at all."""
import importlib.util
from pathlib import Path

STRICT_NUMBERS = True  # the review and the summary are hashed as they are written

spec = importlib.util.spec_from_file_location('parity_small_networks', Path(__file__).with_name('network_slots.py'))
networks = importlib.util.module_from_spec(spec)
spec.loader.exec_module(networks)

ASSETS = {2: ('projectairsim_airtaxi',), 4: ('kp2a', 'joby_s4', 'kp2a_skid', 'x_57'), 6: ('amvlab_evtol', 'nasa_tiltwing', 'nasa_qsmr', 'nasa_quadrotor_rpm')}


COMMAS = True


def cases(rng, count):
    yield 'names',
    for origin, choices, free, most in (
            ('A', {'A': ['B'], 'B': ['A']}, {'A': {'G3': 0}, 'B': {}}, 6), ('B', {'A': ['B'], 'B': ['A']}, {'A': {'G3': 0}, 'B': {}}, 6),
            ('A', {'A': ['B', 'C'], 'B': ['C', 'A'], 'C': ['A', 'B']}, {}, 3), ('A', {'A': ['B', 'C'], 'B': ['C', 'A'], 'C': ['A', 'B']}, {}, 2),
            ('A', {'A': ['A']}, {'A': {'G1': 5}}, 6), ('A', {}, {}, 6), ('A', {'A': ['B'], 'B': ['B']}, {'B': {}}, 1),
            ('A', {a: [b for b in 'HGFEDCBA' if b != a] for a in 'ABCDEFGH'}, dict.fromkeys('ABCDEFGH', {}), 6)):
        yield 'cycles', origin, choices, free, most
    for pairs in (('AB', 'BA'), ('AB', 'BC'), ('AB', 'BC', 'CA'), ('AB', 'BC', 'CD', 'DA')):
        for changes in ({}, dict(passenger_limits={23: 1}), dict(passenger_limits={23: 5}), dict(charge=5.), dict(end_minutes=23 * 60 + 10), dict(visits=True),
                        dict(shared=False), dict(shared=False, visits=True), dict(demand_release='spread', passengers=90), dict(passengers=0),
                        dict(charge=60., powered=True, passengers=30)):
            yield 'full_decks', pairs, changes
    turn = 0
    while True:
        turn += 1
        if turn % 40 == 0:
            yield 'optimize', *crowded(rng)
        elif rng.random() < .1:
            names = 'ABCDEF'[:rng.randrange(1, 7)]
            choices = {a: rng.sample(names, rng.randrange(len(names) + 1)) for a in names if rng.random() < .9}
            yield 'cycles', rng.choice(names), choices, {a: rng.choice(({}, {}, {'G1': 0})) for a in names if rng.random() < .9}, rng.choice((1, 2, 3, 6))
        else:
            world = networks.small_network(rng, plain=rng.random() < .7)
            yield 'optimize', world, request(rng, world)


def request(rng, world, crowd=False):
    """A fleet on the decks of `world`, some of them full, and what an operator may ask of it."""
    ports = list(world['decks'])
    stands = {port: [f'G{i}' for i in range(1, definition['gates'] + 1)] for port, definition in world['decks'].items()}
    easy = rng.random() < .6  # most of it can be flown
    if not easy and rng.random() < .08:
        del stands[rng.choice(ports)]
    mixed, fleet = rng.random() < .45, []
    share = rng.choice((.3, .6, 1., 1.))
    for port in ports:
        gates = list(stands.get(port, ('G1',)))
        for _ in range(max(1, round(share * len(gates))) + (rng.random() < .08)):
            seats = rng.choice((2, 4, 4, 6)) if mixed or rng.random() < .3 else 4
            row = dict(aircraft_id=f'{port}-{len(fleet) + 1}', vertiport=port, seats=seats)
            if easy or rng.random() < .9:
                row['stand'] = rng.choice((*gates, 'G9', None)) if rng.random() < .3 else gates[len(fleet) % len(gates)]
            if mixed and (easy or rng.random() < .95):
                row['asset_id'] = rng.choice(ASSETS[seats])
            if not easy and rng.random() < .8:
                row['soc_pct'] = rng.choice((100., 95., 60, rng.uniform(5, 100), rng.uniform(5, 100), 150., -3))
            fleet.append(row)
    if not easy and rng.random() < .06:
        fleet = []
    opens = rng.choice((0, 420, 450, 1380, 1425))
    lasts = rng.choice((60, 120, 180, 95)) if not crowd else 60
    demand = []
    for hour in range(opens // 60, (opens + lasts - 1) // 60 + 1 + (rng.random() < .1)):
        for origin, destination in rng.sample(list(world['legs']), len(world['legs'])):
            if rng.random() < .85:
                row = {'from': origin, 'to': destination, 'hour': hour % 24, 'passengers': rng.choice((0, 1, 3, 4, 9, rng.randrange(60)))}
                if rng.random() < .5:
                    row['service_hour'] = hour
                demand.append(row)
                if rng.random() < .1:
                    demand.append(dict(row, passengers=2))
        if rng.random() < .1:
            demand.append({'from': ports[0], 'to': 'Z', 'hour': hour % 24, 'passengers': 3})
        if rng.random() < .05:
            demand.append({'from': 'Z', 'to': ports[0], 'hour': hour % 24, 'passengers': 3})
    given = dict(fleet=fleet, stands=stands, demand=demand, start_minutes=opens, end_minutes=(opens + lasts) % 1440, seed=rng.choice((42, 1, rng.randrange(10**6))),
                 demand_release=rng.choice(('hour_start', 'spread', 'spread')), objective=rng.choice(('max_flights', 'passengers')))
    if easy:
        given['charger_gates'] = stands
    elif rng.random() < .8:
        given['charger_gates'] = {port: rng.sample(gates, rng.randrange(len(gates) + 1)) for port, gates in stands.items() if rng.random() < .9}
    if rng.random() < .4:
        given['names'] = {port: f'{port} 포트' for port in ports[1:]}
        given['scenario_date'] = '2026-12-24'
    if rng.random() < .3:
        given['passenger_limits'] = {hour: rng.choice((0, 1, 5, 40)) for hour in range(opens // 60, opens // 60 + 4) if rng.random() < .8}
    if rng.random() < .35:
        given['manual_preference'] = rng.choice((dict(seats=rng.choice((2, 4, 6))), dict(vertiport=rng.choice(ports)), {}, dict(seats=4, vertiport=ports[-1]),
                                                 dict(seats=None, vertiport=None)))
    return given


def crowded(rng):
    """36 legs and more in one hour."""
    world = networks.small_network(rng, ports=rng.choice((7, 8)), options=(1, 1, 1, 2), plain=True, joined=1., visits=rng.choice(
        (networks.table(rng, 'ABCDEFGH'), networks.table(rng, 'ABCDEFGH'), {})) or None)
    return world, request(rng, world, crowd=True)


def full_decks(pairs, changes):
    """One aircraft on the only stand of each deck."""
    ports = sorted(set(''.join(pairs)))
    names = {port: ('U', 'V') if changes.get('shared', True) else (port + 'U', port + 'V') for port in ports}
    decks = {port: dict(name='deck', latitude=37.51, longitude=126.9, gates=3, fatos=[dict(role='both')]) for port in ports}
    legs = {(a, b): [(dict(cruise_s=100., turnaround_s=350.), dict(from_fato='F1', to_fato='F1', route_path=[f'fato:{a}:F1', *names[a], f'fato:{b}:F1']))]
            for a, b in pairs}
    nodes = [dict(id=name, latitude=latitude, longitude=longitude) for port in ports
             for name, latitude, longitude in zip(names[port], (37.55, 37.57), (126.9, 126.92))]
    world = dict(decks=decks, network=dict(nodes=nodes), legs=legs, planning=None, visits='ground' if changes.get('visits') else None)
    given = dict(fleet=[dict(aircraft_id=port + '1', vertiport=port, seats=4, stand='G1', soc_pct=changes.get('charge', 100.)) for port in ports],
                 stands={port: ['G1'] for port in ports}, start_minutes=23 * 60, end_minutes=70, seed=42,
                 demand=[{'from': a, 'to': b, 'hour': 23, 'passengers': changes.get('passengers', 4)} for a, b in pairs])
    if changes.get('powered'):
        given['charger_gates'] = {port: ['G1'] for port in ports}
    given.update((name, changes[name]) for name in ('passenger_limits', 'demand_release', 'end_minutes') if name in changes)
    return world, given


def run(case):
    from models import rotation_dispatch
    what, *given = case
    if what == 'names':
        return rotation_dispatch.WAVE_S, rotation_dispatch.LOOKAHEAD_S, rotation_dispatch.GROUP_TRIALS
    if what == 'cycles':
        return list(rotation_dispatch._cycles(*given))
    world, wanted = full_decks(*given) if what == 'full_decks' else given
    steps = []
    answer = rotation_dispatch.optimize(networks.build(world), **wanted, on_progress=lambda *step: steps.append(step))
    return answer, steps
