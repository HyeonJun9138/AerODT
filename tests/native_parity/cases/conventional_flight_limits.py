"""mission/conventional_flight.py on its limits: flights whose states are written here stand exactly on a limit or a little beside it.
Drawn at large (cases/conventional_flight.py) such numbers hardly ever come up. Flown by the same code as there."""
import importlib.util
import math
from pathlib import Path


def beside(name):
    """Another cases file of this folder."""
    spec = importlib.util.spec_from_file_location(f'parity_{name}', Path(__file__).with_name(f'{name}.py'))
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


runway = beside('conventional_flight')
COMPARE_INPUTS = False
SMALL = .05  # how far beside a limit
AIR, DOWN = runway.AIR, runway.DOWN
PROFILE = {'rotation_speed_mps': 10., 'cruise_speed_mps': 12., 'approach_speed_mps': 9.}


def flight(rng, states, orders=(), *, dt=.12, takeoff=True, **changes):
    """The assistant is asked to start, then one step for each state."""
    orders = [*([('action', 'takeoff', None)] if takeoff else []), *orders, *[('step', 1, dt) for _ in states], ('snapshot',), ('close', None)]
    return {**dict(kind='written', model=rng.choice(runway.MODELS), states=[{}, *states], mission='departure', paths=True, gates=None, site={}, battery=None,
                   wind=(0., 0., 0.), orders=orders, changed=dict(PROFILE)), **changes}


def flying(along, aside, height, speed=14., **more):
    """Along the runway line, away from the field."""
    heading = math.radians(runway.field()['heading_deg'])
    return {**AIR, 'place': (along, aside), 'altitude_m': height, 'north_mps': speed*math.cos(heading), 'east_mps': speed*math.sin(heading),
            'ground_speed_mps': speed, 'airspeed_mps': speed, **more}


def settle(rng):
    """Up and down again: how slow is standing still, how high is flown."""
    states = [{**AIR, 'altitude_m': rng.choice([.25, .25 + SMALL, 5.]), 'climb_mps': rng.choice([-3., -3.0 - SMALL, -1.])}]
    for _ in range(4):
        slow = {'ground_speed_mps': rng.choice([.5, .5 - SMALL, .5 + SMALL, .9, 0., 4.])}
        states.append(rng.choice([{**DOWN, **slow}, {**DOWN, **slow}, {**AIR, 'altitude_m': rng.choice([.2, .25, .26]), **slow}, {'flight_phase': 'ground_roll', **slow}]))
        states[-1].update(roll_deg=rng.choice([22., 22. + SMALL, -22., 0.]), pitch_deg=rng.choice([-12., -12. - SMALL, 0.]))
    return flight(rng, states, takeoff=rng.random() < .2, mission=rng.choice(['free', 'departure']))


def legs(rng):
    """A departure of its own with legs of no length, a short last one, and the way past its end."""
    path, along = [(0., 0., 0.)], 0.
    for gap in (rng.choice([60., 90.]), rng.choice([0., .0005, .001, .0011, .3, .6]), rng.choice([40., 22., 5.]), rng.choice([10., 21.9, 22., 22.1, 60.])):
        along += gap
        path.append((along, 0., path[-1][2] + gap/9))
    states = [flying(at, rng.uniform(-3, 3), 12.) for at in (50., 75., along - 30., along - 21., along + 5., along + rng.choice([21.9, 22.1, 30.]))]
    if rng.random() < .4:  # it touches down out there
        states += [{**DOWN, 'place': (along + 25., 0.), 'on_runway': True, 'along_runway_m': 100.}]
    return flight(rng, states, legs=path, gates=None, dt=rng.choice([.12, .3]), mission=rng.choice(['departure', 'departure', 'free']))


def refusals(rng):
    """Where the assistant does not start, what starting it does to the sticks, and both sticks at once on the ground."""
    state = {'along_runway_m': rng.choice([0., 115., 115. + SMALL]), 'heading_deg': runway.field()['heading_deg'] + rng.choice([0., 15., -15., 15. + SMALL, -15.1, 345., 359.]),
             'on_runway': rng.random() < .85}
    orders = [('snapshot',), ('set_input', {'forward': rng.choice([1, 0]), 'yaw': rng.choice([1, .8, -1]), 'right': rng.choice([1, .7, -.4])})]
    if rng.random() < .4:
        orders += [('action', 'pause', None), ('action', 'takeoff', None), ('action', 'cancel_assist', None), ('action', 'pause', None)]
    orders += rng.choice([[('action', 'takeoff', None)], [], [('step', 1, .12)], [('set', 'battery_pct', rng.choice([8., 7.9]))]])
    case = flight(rng, [state, dict(state, ground_speed_mps=3.), dict(state, ground_speed_mps=5.)], orders, takeoff=False)
    case['states'][0] = dict(state)
    return case


def roll(rng):
    """The assistant on the ground: when it raises the nose, when it gives up, how it steers."""
    states = []
    for _ in range(4):
        states.append({'flight_phase': 'ground_roll', 'along_runway_m': rng.choice([30., 60., 147.5, 148., 148. + SMALL, 148.9]), 'cross_runway_m': rng.choice([0., .6, -3., 9.]),
                       'ground_speed_mps': rng.choice([3.5, 3.5 - SMALL, 3.5 + SMALL, 1., 9.]), 'airspeed_mps': rng.choice([10., 10. + SMALL, 10.5, 10.9, 14.]),
                       'heading_deg': runway.field()['heading_deg'] + rng.choice([0., 4., -9.]), 'north_mps': rng.uniform(-1, 1), 'east_mps': rng.uniform(-9, 1)})
    return flight(rng, states)


def gale(rng):
    """In the air with a strong wind, a steep bank, a course far off: every clamp of the assistant."""
    wind = rng.choice([(9., -6., 0.), (3., -2., 0.), (0., 2., 0.), (-7., 0., 0.)])
    speed, roll_deg = rng.choice([0., .4, 1.5, 3.9, 4.1, 9., 25.]), rng.choice([0., 35., 59., 61., 75., -80.])
    course = rng.uniform(-math.pi, math.pi)
    states = []
    for index in range(rng.choice([6, 14])):
        course += rng.choice([0., 0., .5])
        states.append({**AIR, 'place': (90. + index, 4.), 'altitude_m': rng.choice([5., 20.]), 'north_mps': speed*math.cos(course), 'east_mps': speed*math.sin(course),
                       'ground_speed_mps': speed, 'airspeed_mps': rng.choice([2., 8., 13., 24.]), 'roll_deg': roll_deg, 'stalled': rng.random() < .3,
                       'climb_mps': rng.uniform(-4, 4)})
    return flight(rng, states, wind=wind, dt=.3)


def trim(rng):
    """Long stretches a little too slow or too fast wind the trim of the throttle up to its ends and stop there."""
    states = []
    for _ in range(rng.randint(2, 4)):
        off, height = rng.choice([1.6, .4, .1, -.1, -.6, -2.5]), rng.choice([0.3, 60., 9.])
        states += [flying(100., 0., height, 12., airspeed_mps=12. - off, climb_mps=0.) for _ in range(rng.choice([4, 25, 45]))]
    return flight(rng, states, dt=.3)


def low_gate(rng):
    """A gate just over the ground, passed in the air, on the wheels or in a crash; its reach exactly."""
    away, above = rng.choice([22., 22. - SMALL, 22. + SMALL, 0.]), rng.choice([10., 10. - SMALL, 10. + SMALL, 6., 6.])
    places = [{'north_m': 100., 'east_m': 0., 'altitude_m': above}, {'north_m': 300., 'east_m': 0., 'altitude_m': 20.}]
    there = {'north_m': 100. + away, 'east_m': 0.}
    states = [rng.choice([{**AIR, **there, 'altitude_m': 0.}, {**DOWN, **there}, {**AIR, 'north_m': -200., 'altitude_m': 3., 'climb_mps': -5.}]) for _ in range(3)]
    return flight(rng, states, gates=places, takeoff=rng.random() < .5)


def walls(rng):
    """Beside the walls of a shelter and beside the windsock, just within a wing's reach and just out of it."""
    site, reach = runway.field(), rng.choice([3., 2., .8])
    heading, size, tall = math.radians(site['heading_deg']), rng.choice([6., 14.]), rng.choice([2.9, 6])
    n, e = runway.on_plan(site, 60., 12.)
    questions = []

    def ask(north, east, height):
        return north*math.cos(heading) + east*math.sin(heading), east*math.cos(heading) - north*math.sin(heading), height
    pole = runway.on_plan(site, 100., -8.)
    for _ in range(30):
        pair = []
        for _ in range(2):
            if rng.random() < .5:
                off, along = reach*rng.choice([.2, .95, 1.05]), rng.random()
                spot = rng.choice([(n - off, e + along*size*.7), (n + size + off, e + along*size*.7), (n + along*size, e - off), (n + .5*size, e + .35*size)])
                pair.append(ask(*spot, tall + rng.choice([0., .3, .3 - SMALL, .3 + SMALL, .7, -.2])))
            else:
                off, turn = reach*rng.choice([.2, .95, 1.05]), rng.uniform(0, 6)
                pair.append(ask(pole[0] + off*math.cos(turn), pole[1] + off*math.sin(turn), rng.choice([5.4, 5.4 + SMALL, 5.4 - SMALL, 5., 9.])))
        questions.append(pair)
    changes = {'hut': (60., 12., size, tall, rng.choice(['격납고', '', None])), 'pole': (100., -8., rng.choice([None, None, 9.]))}
    profile = {'collision_radius_m': reach} if rng.random() < .5 else {'collision_radius_m': None, 'wingspan_m': 2*reach}
    if rng.random() < .5:
        return dict(kind='places', model=rng.choice(runway.MODELS), site=changes, questions=questions, changed=profile)
    states = [{**AIR, 'place': place[:2], 'altitude_m': place[2]} for place, _ in questions[:3]]
    return flight(rng, states, takeoff=False, site=changes, changed={**PROFILE, **profile})


SCRIPTS = settle, legs, refusals, roll, gale, trim, low_gate, walls


def cases(rng, count):
    while True:
        for script in SCRIPTS:
            yield script(rng)


def run(case):
    return runway.run(case)
