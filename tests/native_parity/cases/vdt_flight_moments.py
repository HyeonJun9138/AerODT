"""mission/vdt_flight.py and mission/vdt_seoul_route.py: a second or so of a flight at some place of a procedure, and every way a test can end.

vdt_flight.py flies whole routes, which take minutes. Here the aircraft is put somewhere, with some speed, charge, roll or a wall in its way, so that hundreds of
moments fit into the time of one route. tests/native_parity/mutate.py asks these: --cases vdt_flight_moments.
"""
import math
from pathlib import Path
import runpy

WHOLE = runpy.run_path(str(Path(__file__).resolve().parent / 'vdt_flight.py'))
NAMES, STAGES, TRANSITIONS, run = WHOLE['NAMES'], WHOLE['STAGES'], WHOLE['TRANSITIONS'], WHOLE['run']
COMPARE_INPUTS = False
AWAY, ALONG, HOME = STAGES[:3], STAGES[3:5], STAGES[5:]


def cases(rng, count):
    made = list(endings(rng))
    rng.shuffle(made)  # test_recorded.py keeps the first forty: some of every kind
    yield from made
    while True:
        name = rng.choice(NAMES)
        kind = rng.random()
        if kind < .1:
            yield settled(rng, name)
            continue
        yield moment(rng, name) if kind < .87 else ending(rng, name, rng.choice(STAGES), **{key: value for key, value in trouble(rng).items() if rng.random() < .4})


def trouble(rng):
    return dict(soc=rng.choice([0., .03, .06]), roll_deg=100., wall=True, off_m=rng.choice([2., 8.]), height_m=rng.choice([.1, 3.]), phase='landing')


def endings(rng):
    """One case for each reason, then those where several hold at once: the first of them counts."""
    for name in NAMES:
        for stage in ('pad_approach', 'land', 'depart_wait'):
            for reasons in (dict(wall=True), dict(soc=0.), dict(roll_deg=100.), dict(off_m=8.), dict(soc=0., roll_deg=100.), dict(wall=True, soc=0.),
                            dict(roll_deg=100., off_m=8.), dict(phase='landing', soc=.03), dict(phase='landing'), {}):
                height_m = rng.choice([.1, 5.])
                yield ending(rng, name, stage, **{'height_m': height_m, **reasons})
        for soc in (.03, .06):
            for height_m in (.1, 5.):
                yield ending(rng, name, 'route_cruise', soc=soc, height_m=height_m)
        for stage in STAGES:  # still on the wheels where it started, which is right for some of them, too far from the pad for others
            yield ending(rng, name, stage, on_wheels=True)
            yield ending(rng, name, stage, on_wheels=True, phase='landing', soc=.03)
            yield ending(rng, name, stage, on_wheels=True, soc=0.)
        for soc in (.0350, .0399, .0405, .0450):  # on both sides of 4 % charge
            yield ending(rng, name, 'pad_approach', phase='landing', soc=soc)
        yield ending(rng, name, 'depart_hover', off_m=1500., height_m=20., steps=(950, .2))  # never over its pad: the stage takes too long


def ending(rng, name, stage, *, soc=None, roll_deg=0., wall=False, off_m=.1, height_m=5., phase=None, steps=(6, .04), on_wheels=False):
    course, points = way(rng, name, rng.choice([1, 2]))
    goal = dict(north_m=0., east_m=0.) if stage in AWAY else points[-1]
    angle = rng.uniform(-math.pi, math.pi)
    where = dict(north_m=goal['north_m'] + off_m*math.cos(angle), east_m=goal['east_m'] + off_m*math.sin(angle), height_m=height_m, roll_deg=roll_deg)
    orders = [('step_free', 2, .04), *([] if on_wheels else [('place', where)]), ('continue_at', stage, 0 if stage in AWAY else len(points) - 1)]
    if soc is not None:
        orders.append(('soc', soc))
    if phase:
        orders.append(('set', 'phase', phase))
    north, east = where['north_m'], where['east_m']
    walls = [{'height_m': 60, 'footprint': [[north - 15, east - 15], [north + 15, east - 15], [north + 15, east + 15], [north - 15, east + 15]]}] if wall else []
    return dict(kind='flight', name=name, scenario='seoul_route', route=course, wind=WHOLE['wind'](rng, name, strength=.2), resolver=True, mode='normal',
                orders=[*orders, ('step', *steps), ('step', 3, .04)], buildings=walls)


def way(rng, name, legs=None):
    from solutions.aam.flight_simulation.mission.vdt_turn_course import turn_waypoints
    course = WHOLE['route'](rng, name, legs)
    if course[0] == 'legs':
        return course, course[1]
    _, pad, height, sweep, side = course
    return course, turn_waypoints(pad, height, WHOLE['speed_of'](name), sweep, side)


def settled(rng, name):
    """In a hover or on the pad for as long as a stage waits before the next one begins."""
    case = moment(rng, name)
    stage = rng.choice(('depart_wait', 'depart_hover', 'recover', 'arrival_hover', 'arrival_hover', 'pad_approach'))
    course, points = way(rng, name)
    goal = dict(north_m=0., east_m=0.) if stage in AWAY else points[-1]
    height = {'depart_wait': .1, 'depart_hover': points[0]['altitude_m'], 'recover': points[-1]['altitude_m']}.get(stage, {'kp2a_v04': 25., 'kp2c_v21': 12.}[name] - rng.choice([0., .4]))
    where = dict(north_m=goal['north_m'] + rng.uniform(-.2, .2), east_m=goal['east_m'] + rng.uniform(-.2, .2), height_m=height, roll_deg=0.)
    orders = [order for order in case['orders'] if order[0] == 'action' and order[1] != 'cruise']
    return {**case, 'route': course, 'wind': WHOLE['wind'](rng, name, (rng.choice(['steady', 'turbulence']),), rng.choice([.05, .3, .6])),
            'orders': [*orders, ('step_free', 2, .04), ('place', where), ('continue_at', stage, 0 if stage in AWAY else len(points) - 1), ('step', 70, .2)]}


def moment(rng, name):
    speed = WHOLE['speed_of'](name)
    stage = rng.choice((*STAGES, 'conversion', 'conversion', 'route_cruise', 'route_cruise', 'route_cruise', 'land'))
    course, points = way(rng, name)
    last = len(points) - 1
    leg = 0 if stage in AWAY else last if stage in HOME or rng.random() < .5 else rng.randrange(len(points))
    goal = points[leg]
    high = points[0]['altitude_m']
    if stage in AWAY or stage == 'conversion':
        goal, near = dict(north_m=0., east_m=0.), rng.choice([.2, 3., 9.])
        height = rng.choice([high, high, high, high - rng.uniform(0, 14), .2])
    elif stage == 'route_cruise':
        near, height = rng.choice([20., 5.*speed, 15.*speed]), high + rng.uniform(-4, 4)
    else:
        near = rng.choice([.2, .5, 1.2, 9., 150.])
        hover = {'kp2a_v04': 25., 'kp2c_v21': 12.}[name]
        height = rng.choice([hover, hover + rng.uniform(-2, 2), high, rng.uniform(.5, 4)] if stage != 'land' else [rng.uniform(.3, 9), 3., 25.])
    forward = rng.choice([0., 0., .3, .8]) if stage not in ALONG else rng.choice([0., 3., .33*speed, .9*speed, speed])
    where = dict(north_m=goal['north_m'] + rng.uniform(-near, near), east_m=goal['east_m'] + rng.uniform(-near, near), height_m=max(.2, height),
                 roll_deg=rng.choice([0., 0., 0., 7., 11.]), forward_mps=forward, turned_deg=rng.choice([0., 0., 10., 100., 180.]))
    orders = [('action', 'transition_mode', {'direction': side, 'mode': rng.choice(modes)}) for side, modes in TRANSITIONS.items() if rng.random() < .6]
    if rng.random() < .15:
        orders.append(('action', 'preset', 0))
    orders.append(('step_free', 2, .04))
    if stage == 'route_cruise' or (stage == 'conversion' and rng.random() < .4):
        orders.append(('action', 'cruise', True))
    orders += [('place', where), ('continue_at', stage, leg), ('step', *rng.choice([(12, .04), (12, .04), (8, .1), (6, .2), (50, .2)]))]
    kind = rng.choice(['steady', 'gust', 'veer', 'veer', 'turbulence', 'turbulence'])
    given = WHOLE['wind'](rng, name, (kind,), rng.choice([.15, .45, .7, .9, 1.])) if rng.random() < .9 else None
    return dict(kind='flight', name=name, scenario='seoul_route', route=course, wind=given, resolver=True, mode=rng.choice(['normal', 'sport']), orders=orders)
