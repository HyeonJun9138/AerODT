"""models/network_slots.py: the calendar of timed resources, where links cross, and what one leg takes from both decks and the air.

`small_network` and `build` make whole networks, also for cases/rotation_dispatch.py.
"""
from functools import lru_cache
import json

STRICT_NUMBERS = False  # a leg is typed in C++: 12000 comes back as 12000.0

# Decks with measured terminal times, and one that has none.
SITES = ((37.5248, 126.9204), (37.5122, 127.0718), (37.5619, 126.8908), (37.53, 126.96), (37.55, 127.), (37.5583, 126.9701), (37.6281, 127.0269),
         (37.4753, 126.9834))
FAMILIES = (None, None, 'quad_tilt1600', 'front_tilt1600', 'joby_tilt6', 'kp2a_tilt', 'amvlab_tilt8')


def deck(rng, site):
    return dict(name='deck', latitude=site[0], longitude=site[1], heading_deg=rng.choice((0, 30, 90, 215.5)), gates=rng.choice((2, 3, 4, 6, 8)),
                pattern=rng.choice(('row', 'row', 'column', 'double', 'flank', 'split', 'radial')), vehicle_d_m=rng.choice((12., 16., 16.)),
                fatos=rng.choice(([dict(role='both')], [dict(role='takeoff'), dict(role='landing')], [dict(role='both'), dict(role='both')])),
                takeoff_height_m=rng.choice((30, 30, 50, 70)), landing_height_m=rng.choice((30, 30, 50, 70)))


def leg(rng, origin, destination, pads, nodes, plain=False):
    """One way from pad to pad through the network, as a request brings it before the phase floors are applied."""
    middle = [rng.choice(nodes) for _ in range(rng.choice((1, 2, 2, 3, 4, 6)))]
    if plain or rng.random() < .5:  # over the node beside each deck, as a real network has them
        middle = ['N' + origin, *middle[:rng.choice((0, 0, 1, 2))], 'N' + destination]
    if not plain:
        shape = rng.random()
        if shape < .06:
            middle = middle[:1] * 2  # nowhere to go in between
        elif shape < .1:
            middle = [*middle, middle[0], rng.choice(nodes)]  # a loop over one node
        elif shape < .13:
            middle = []
        elif shape < .16:
            middle.insert(rng.randrange(len(middle) + 1), 'nobody')
    seconds = dict(cruise_s=rng.choice((60., 100, rng.uniform(20, 200 if plain else 900))), turnaround_s=rng.choice((350., 600, rng.uniform(100, 900))))
    if not plain and rng.random() < .3:
        seconds.update(takeoff_s=rng.choice((90., 90, 300)), landing_s=rng.uniform(10, 260), climb_s=rng.uniform(10, 260), gate_out_s=rng.uniform(100, 700),
                       gate_in_s=rng.uniform(100, 700))
    more = dict(from_fato=rng.choice(pads[origin]), to_fato=rng.choice(pads[destination]))
    if not plain:
        if rng.random() < .3:
            more.update(crossing_gap_s=rng.choice((0., 10, 15., 40.)), terminal_gap_s=rng.choice((3., rng.uniform(0, 90))), cruise_gap_s=rng.uniform(0, 60),
                        taxi_out_mps=rng.choice((4., 2.5, 5)), taxi_in_mps=rng.uniform(1, 6))
        if rng.random() < .3:
            more.update(meter_gap_s=rng.choice((0., 0, 60., 95.5)), meter_id=rng.choice((destination, f"fato:{destination}:{more['to_fato']}")))
        if rng.random() < .3:
            more.update(surveyed=rng.choice((True, False)))
        if rng.random() < .04:
            more.update(rng.choice((dict(from_fato=''), dict(to_fato=None), dict(from_fato='F9'), dict(to_fato='G1'))))
    if rng.random() < .6:
        more['route_distance_m'] = rng.choice((12000., 8000.5))
    more['route_path'] = [f"fato:{origin}:{more['from_fato']}", *middle, f"fato:{destination}:{more['to_fato']}"]
    return seconds, more


def small_network(rng, *, ports=None, options=(1, 1, 2, 3), plain=False, joined=.8, visits=None):
    """Decks drawn as the program draws them, the nodes between them, and the legs a request found."""
    names = 'ABCDEFGH'[:ports or rng.choice((1, 2, 2, 3, 3, 4, 5))]
    decks = {name: deck(rng, site) for name, site in zip(names, rng.sample(SITES, len(names)))}
    pads = {name: [f'F{i}' for i in range(1, len(drawn['fatos']) + 1)] for name, drawn in decks.items()}
    nodes = {name: (rng.uniform(37.52, 37.58), rng.uniform(126.92, 127.01)) for name in 'NOPQRSTUVW'[:rng.choice((3, 5, 7, 10))]}
    if rng.random() < .1:
        nodes['N'] = nodes['O']
    beside = {'N' + name: (drawn['latitude'] + rng.uniform(-.008, .008), drawn['longitude'] + rng.uniform(-.008, .008)) for name, drawn in decks.items()}
    known = [dict(id=name, latitude=place[0], longitude=place[1]) for name, place in (nodes | beside).items()]
    if not plain and rng.random() < .2:
        known.append(dict(id='nowhere'))
    network = dict(nodes=known)
    if rng.random() < .85:  # the pads as nodes of the network; without them a leg has no shape
        network['fatos'] = [dict(id=f'fato:{name}:{pad}', latitude=drawn['latitude'] + .0002 * i, longitude=drawn['longitude'], vertiport=name)
                            for name, drawn in decks.items() for i, pad in enumerate(pads[name])]
    legs = {}
    for origin in names:
        for destination in names:
            if (origin != destination or not plain and rng.random() < .15) and rng.random() < joined:
                legs[origin, destination] = [leg(rng, origin, destination, pads, list(nodes), plain) for _ in range(rng.choice(options))]
    if legs and not plain and rng.random() < .1:
        legs[rng.choice(list(legs))] = []
    if rng.random() < .3:  # all ways of a plan are tuples (integrated_operations_plan) or all are lists (plan_generation)
        for _, more in (option for options in legs.values() for option in options):
            more['route_path'] = tuple(more['route_path'])
    planning = rng.choice((None, None, {}, dict(turnaround_recovery_s=rng.choice((0, 60, 200.5)), fato_headway_s=rng.uniform(0, 200)),
                           dict(arrival_entry_headway_s=0, phase_floor_s=dict(gate_out=0, gate_in=rng.uniform(0, 300), climb=1.5))))
    return dict(decks=decks, network=network, legs=legs, planning=planning, visits=rng.choice(
        (None, 'ground', table(rng, decks), table(rng, decks), table(rng, decks))) if visits is None else visits)


def table(rng, decks):
    """What `Visits` answers."""
    gates = [f'G{i}' for i in range(1, 9)]
    return dict(walk={gate: rng.choice((0, 30, 58, 92)) for gate in gates}, carried={
        (port, gate, inbound): rng.choice((None, *[(rng.randrange(20, 90), rng.randrange(10, 80), units) for units in (('K1', 'K2'), ('K1',), ('K3', 'K2'))] * 3))
        for port in decks for gate in gates for inbound in (False, True)},
        refused=[(rng.choice(list(decks)), rng.choice(('kp2a', 'amvlab_evtol', 'joby_s4')), rng.choice((None, 'G1', 'G2')), rng.choice((None, None, 'F1')))
                 for _ in range(rng.choice((0, 0, 2, 5)))],
        skids=rng.choice(((), ('1',), ('1', '2', '3'))))


class Visits:
    """A ground service that answers from a table."""

    def __init__(self, given):
        self.given = given

    def fits(self, port, asset, stand=None, fato=None):
        return not any(port == p and asset == a and s in (None, stand) and f in (None, fato) for p, a, s, f in self.given['refused'])

    def skid(self, seats, identifier, asset_id=None):
        return identifier[-1] in self.given['skids'] and asset_id != 'joby_s4'

    def speed(self, speed, skid):
        return min(speed, 2.5) if skid else speed

    def service(self, port, nodes, seats, skid, inbound):
        gate = nodes[-1] if inbound else nodes[0]
        walk = self.given['walk'].get(gate, 5) + 2 * seats
        if not skid:
            return walk, 0, 0, ()
        carried = self.given['carried'].get((port, gate, inbound))
        return (walk, *carried) if carried else None


@lru_cache(maxsize=None)
def drawn(definition):
    from models.vertiport_layout import generate_layout, validate_definition
    return generate_layout(validate_definition(json.loads(definition)))


def build(world):
    from models import network_slots, schedule_planning
    from solutions.aam.integrated_operations.mission.turnaround_planning import GroundVisits
    layouts = {name: drawn(json.dumps(definition)) for name, definition in world['decks'].items()}
    timings = {pair: [dict(schedule_planning.apply_phase_floors(seconds, world['planning']), **more) for seconds, more in options]
               for pair, options in world['legs'].items()}
    visits = world['visits'] if world['visits'] in (None, 'ground') else Visits(world['visits'])
    model = network_slots.Network(layouts, world['network'], timings, world['planning'], visits=GroundVisits(layouts) if visits == 'ground' else visits)
    assert model.layouts is layouts and model.timings is timings
    return model


def cases(rng, count):
    yield 'names',
    yield 'crossings', [('A', 'B'), ('C', 'D'), ('B', 'A')], dict(A=(0., 0.), B=(2., 2.), C=(0., 1.), D=(2., 0.))
    yield 'crossings', [('A', 'B'), ('B', 'C'), ('A', 'A'), ('D', 'E'), ('X', 'A')], dict(A=(0., 0.), B=(2., 2.), C=(0., 1.), D=(0., 1.), E=(2., 3.))
    yield 'crossings', [('A', 'B'), ('C', 'D')], dict(A=(0., 0.), B=(2., 0.), C=(1., 0.), D=(1., 2.))  # they only touch
    yield 'crossings', [('A', 'B'), ('C', 'D')], dict(A=(0., 0.), B=(1., 1e-14), C=(0., 1e-15), D=(1., 0.))  # nearly parallel
    yield 'crossings', [], {}
    taxi, air, pool = ('taxi', 'A', 'G1', 'J1'), ('air', 'U', 'V'), ('carrier_pool', 'A', ('K1', 'K2'))
    yield 'book', [('reserve', 30, [(taxi, 10, 32), (air, 90, 110)]), ('find', 0, [(taxi, 10, 32), (air, 90, 110)], 300),
                   ('find', 25, [(taxi, 10, 32), (air, 90, 110)], 300), ('find', 25, [(taxi, 10, 32)], 51), ('find', 25, [(taxi, 10, 32)], 52),
                   ('undo', 30, [(taxi, 10, 32), (air, 90, 110)]), ('undo', 30, [(taxi, 10, 32)]), ('reserve', 1, [(taxi, 0, 9)]), ('undo', 2, [(taxi, 0, 9)]),
                   ('undo', 0, [(('junction', 'A', 'J1'), 0, 9)]), ('audit',)]
    yield 'book', [('take', 0, [(pool, 0, 240)], 0), ('take', 10, [(pool, 0, 240)], 10), ('find', 10, [(('carrier_pool', 'A', ('K1',)), 90, 230)], 149),
                   ('find', 10, [(('carrier_pool', 'A', ('K1',)), 90, 230)], 150.5), ('find', 10, [(('carrier_pool', 'A', ()), 90, 230)], 1000), ('audit',)]
    yield 'book', [('charge', 'A', 'G1', 100., 400, 120.), ('charge', 'A', 'G1', 100., 200, 120.), ('charge', 'A', "G'2", 100, 400, 120), ('audit',)]
    yield 'book', [('charge', 'A', 'G1', 400., 400, 0.), ('charge', 'A', 'G1', 100.5, 220, 119.5), ('charge', 'A', 'G1', float('inf'), 220, 1.), ('audit',)]
    yield 'book', [('find', 5, [], 4), ('find', 5, [], 5), ('earliest', 5, [(taxi, 0, 5)], 4.5), ('earliest', 5, [(taxi, 0, 5)], 5), ('audit',)]
    # a leg between decks of which nothing is known
    yield 'network', dict(small_network(rng, ports=2, joined=1.), network={}), [
        ('profile', 'A', 'B', 0, 4, None), ('leg', 'A', 'B', 'G1', 'G1', 0, 4, False, None), ('profile', 'A', 'Z', 0, 4, None),
        ('profile', 'A', 'B', 7, 4, None), ('leg', 'A', 'B', 'nowhere', 'G1', 0, 4, False, None), ('leg', 'A', 'B', 'F1', 'G1', 0, 4, False, None)]
    while True:
        what = rng.random()
        if what < .3:
            yield 'book', script(rng)
        elif what < .4:
            names = 'ABCDEFGHIJ'
            spread = rng.choice((1., 3., .05))
            points = {name: (rng.choice((0., 1., rng.uniform(0, spread))), rng.uniform(0, spread)) for name in names if rng.random() < .95}
            yield 'crossings', [(rng.choice(names), rng.choice(names)) for _ in range(rng.randrange(14))], points
        else:
            world = small_network(rng)
            yield 'network', world, list(questions(rng, world))


def script(rng):
    """What a search does with its calendar, and what nobody should."""
    names = [('taxi', 'A', 'G1', 'J1'), ('taxi', 'A', 'J1', 'J2'), ('junction', 'A', 'J1'), ('air', 'U', 'V'), ('waypoint', 'U'), ('fato', 'fato:A:F1'),
             ('arrival_entry', 'entry:B:V'), ('crossing', 'U', 'V', 'W', 'X'), ('carrier', 'A', 'K1')]
    pools = [('carrier_pool', 'A', ('K1', 'K2')), ('carrier_pool', 'A', ('K2', 'K1')), ('carrier_pool', 'A', ('K1',)), ('carrier_pool', 'B', ('K1', 'K3'))]
    steps, spread = [], rng.choice((20, 100, 400))
    for _ in range(rng.choice((3, 10, 30))):
        slots = [(name, left, left + rng.randrange(1, spread)) for name in rng.sample(names, rng.choice((1, 2, 3, 5))) for left in [rng.randrange(-10, spread)]]
        if rng.random() < .4:
            slots.insert(rng.randrange(len(slots) + 1), (rng.choice(pools), 0, rng.randrange(1, 2 * spread)))
        start = rng.randrange(3 * spread)
        latest = rng.choice((start, start + rng.randrange(6 * spread), start + rng.uniform(0, 9 * spread), 100 * spread, start - 1))
        steps.append((rng.choice(('take', 'take', 'take', 'find', 'earliest')), start, rng.choice((slots, tuple(slots))), latest))
        if rng.random() < .25:
            steps.append(('back', rng.randrange(8)))
        if rng.random() < .1:
            steps.append(('charge', rng.choice('AB'), rng.choice(('G1', 'G2')), rng.uniform(0, 4 * spread), rng.randrange(4 * spread), rng.choice((0., 20., 120.5))))
        if rng.random() < .05:
            steps.append(('reserve', start, [slot for slot in slots if slot[0][0] != 'carrier_pool']))  # whether it is free or not
    return [*steps, ('audit',)]


def questions(rng, world):
    pairs = list(world['legs']) or [('A', 'B')]
    gates = {name: [f'G{i}' for i in range(1, definition['gates'] + 1)] for name, definition in world['decks'].items()}
    for _ in range(rng.choice((4, 10, 16))):
        origin, destination = rng.choice(pairs)
        seats, skid, family = rng.choice((2, 4, 4, 6, 3, 8)), rng.random() < .4, rng.choice(FAMILIES)
        index = rng.choice((0, 0, 0, 1, 2))
        stand, gate = rng.choice(gates[origin]), rng.choice(gates.get(destination, ('G1',)))
        what = rng.random()
        if what < .2:
            yield 'profile', origin, destination, index, seats, family
        elif what < .8 or (destination, origin) not in world['legs']:
            yield 'leg', origin, destination, stand, gate, index, seats, skid, family
        else:
            yield 'can_exchange', (origin, stand, seats, skid, family), (destination, gate, rng.choice((seats, 4)), rng.random() < .4, rng.choice((family, None)))


def replay(steps):
    from models import network_slots
    book, taken, answers = network_slots.ResourceBook(), [], []
    for what, *given in steps:
        try:
            if what == 'take':
                found = book.find(*given)
                if found:
                    book.reserve(*found)
                    taken.append(found)
            elif what == 'back':
                found = book.undo(*taken.pop(given[0])) if given[0] < len(taken) else 'nothing'
            else:
                found = getattr(book, what)(*given)
            if what in ('find', 'take') and found and not any(slot[0][0] == 'carrier_pool' for slot in given[1]):
                assert found[1] is given[1]
        except IndexError:  # taken back without having been there
            found = 'IndexError'
        except ValueError as error:
            found = str(error)
        answers.append(found)
    return answers


def ask(model, questions):
    for what, *given in questions:
        try:
            yield getattr(model, what)(*given)
        except (KeyError, IndexError, ValueError, TypeError) as error:
            yield type(error).__name__, str(error)


def run(case):
    from models import network_slots
    what, *given = case
    if what == 'names':
        return network_slots.TAXI_GAP_S, network_slots.JUNCTION_GAP_S, network_slots.WAYPOINT_GAP_S
    if what == 'book':
        return replay(*given)
    if what == 'crossings':
        return dict(network_slots.crossings(*given))
    world, questions = given
    model = build(world)
    return list(ask(model, questions)), model.points, model.planning
