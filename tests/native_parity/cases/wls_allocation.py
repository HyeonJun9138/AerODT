"""engine/simulation/control/simple_flight/wls_allocation.py: the thrusts of many rotors for one wrench.

The Python module left its four matrix products and its linear solve to BLAS and LAPACK, whose last bits depend on the
library and the processor. The reference runs with plain loops in their place (plain_loops.py), every other line is the
module's own. The distance to the unchanged module is in the ledger.
"""
import math
from pathlib import Path
import runpy

import numpy as np

runpy.run_path(str(Path(__file__).resolve().parents[1] / 'plain_loops.py'))['install'](
    'engine.simulation.control.simple_flight.wls_allocation')


def cases(rng, count):
    yield from edges()
    while True:
        yield rng.choice((multirotor, multirotor, design, design, anything, anything, anything))(rng)


@np.errstate(all='ignore')
def run(case):
    from engine.simulation.control.simple_flight.wls_allocation import allocate
    start, working, answers = case.get('start'), case.get('working'), []
    for step in case['steps']:
        before = {name: value for name, value in (('start', start), ('working', working)) if value is not None}
        try:
            thrust, held, solved = allocate(case['effect'], step['request'], step['lower'], step['upper'], step['preferred'],
                                            **before, **case['options'])
        except ValueError as error:
            if case.get('misshapen'):  # numpy says it in its own words for every product
                return 'ValueError'
            raise error
        answers.append((thrust, held, solved, held is working))
        # As the two controllers go on: the multirotor's law always starts from its last answer, the drawn aircraft's only from
        # a solved one.
        start, working = (thrust, held) if case['carry'] == 'always' or solved else (None, None)
    return answers


def problem(effect, steps, carry='always', **options):
    named = {name: options.pop(name) for name in ('start', 'working', 'misshapen') if name in options}
    return dict(effect=effect, steps=steps, carry=carry, options=options, **named)


def step(request, lower, upper, preferred):
    return dict(request=np.asarray(request, float), lower=np.asarray(lower, float), upper=np.asarray(upper, float),
                preferred=np.asarray(preferred, float))


def edges():
    ones = np.ones(2)
    pair = np.array([[1., 1.], [1., -1.]])
    hover = step((4., 0.), (0., 0.), (5., 5.), (2., 2.))
    yield problem(pair, [hover], wrench_weights=ones)
    yield problem(pair.tolist(), [hover], wrench_weights=[1, 2], gamma=100)  # lists are taken too
    yield problem(pair, [hover] * 3, wrench_weights=ones, gamma=1e6)
    # Both rotors are too weak: each meets its bound at the same moment, the first one is held first.
    yield problem(pair, [step((40., 0.), (0., 0.), (5., 5.), (2., 2.))], wrench_weights=ones)
    yield problem(pair, [step((-40., 0.), (0., 0.), (5., 5.), (2., 2.))], wrench_weights=ones)
    yield problem(pair, [step((40., 0.), (0., 0.), (5., 5.), (2., 2.)), hover, hover], wrench_weights=ones)  # let go again
    for iterations in (0, 1, 2, 3):
        yield problem(pair, [step((40., 9.), (0., 0.), (5., 5.), (2., 2.)), hover], wrench_weights=ones, iterations=iterations)
        yield problem(pair, [step((40., 9.), (0., 0.), (5., 5.), (2., 2.)), hover], 'solved', wrench_weights=ones,
                      iterations=iterations)
    # Rotors that can only give one thrust: none is left to solve for.
    yield problem(pair, [step((4., 1.), (0., 3.), (0., 3.), (2., 2.))], wrench_weights=ones)
    yield problem(pair, [step((4., 1.), (0., 0.), (0., 5.), (2., 2.))], wrench_weights=ones)
    # Bounds as wide as the tolerance.
    yield problem(pair, [step((4., 1.), (0., 1.), (1e-9, 1. + 1e-9), (2., 2.))], wrench_weights=ones)
    yield problem(pair, [step((4., 1.), (0., 1.), (1e-9, 1. + 1e-9), (2., 2.))], wrench_weights=ones, tolerance=0.)
    yield problem(pair, [step((4., 1.), (0., 0.), (math.nextafter(1e-9, 1.), 5.), (2., 2.))], wrench_weights=ones)
    yield problem(pair, [step((4., 1.), (3., 3.), (1., 1.), (2., 2.))], wrench_weights=ones)  # bounds the wrong way round
    yield problem(pair, [step((4., 1.), (-0., 0.), (0., 5.), (0., -0.))], wrench_weights=ones)
    yield problem(pair, [step((4., 0.), (0., 0.), (5., 5.), (0., 0.))], wrench_weights=ones, thrust_weights=np.zeros(2))
    yield problem(np.ones((2, 2)), [hover], wrench_weights=ones, thrust_weights=np.zeros(2))  # singular
    yield problem(np.zeros((2, 2)), [hover], wrench_weights=ones, thrust_weights=np.zeros(2))  # singular
    yield problem(np.ones((2, 2)), [hover], wrench_weights=ones, thrust_weights=[3, 1])
    yield problem(pair, [hover], wrench_weights=np.zeros(2))
    yield problem(np.zeros((0, 2)), [step((), (0., 0.), (5., 5.), (2., 9.))], wrench_weights=())  # no wrench at all
    yield problem(np.array([[1.]]), [step((3.,), (0.,), (5.,), (1.,)), step((30.,), (0.,), (5.,), (1.,))], wrench_weights=(1.,))
    yield from at_the_bounds()
    for bad in (math.nan, math.inf, -math.inf):
        yield problem(pair, [step((bad, 0.), (0., 0.), (5., 5.), (2., 2.)), hover], wrench_weights=ones)
        yield problem(pair, [step((4., 0.), (0., 0.), (5., bad), (2., 2.)), hover], wrench_weights=ones)
        yield problem(pair, [step((4., 0.), (0., bad), (5., 5.), (2., 2.)), hover], wrench_weights=ones)
        yield problem(pair, [step((4., 0.), (0., 0.), (5., 5.), (bad, 2.)), hover], wrench_weights=ones)
        yield problem(np.array([[1., bad], [1., -1.]]), [hover], wrench_weights=ones)
    yield problem(pair, [step((40., 9.), (0., 0.), (5., 5.), (2., 2.))], wrench_weights=ones, start=np.array([9., -9.]),
                  working=np.array([1, -1]))
    yield problem(pair, [hover], wrench_weights=ones, start=[1., 2.], working=[0, 1])
    yield problem(pair, [hover], wrench_weights=ones, working=np.array([-1, 1], np.int8))  # both held to begin with
    for request, wrench_weights, preferred in (((4., 0., 0.), ones, (2., 2.)), ((4., 0.), np.ones(3), (2., 2.)),
                                               ((4., 0.), ones, (2., 2., 2.))):
        yield problem(pair, [step(request, (0., 0.), (5., 5.), preferred)], wrench_weights=wrench_weights, misshapen=True)
    yield problem(pair, [step((4., 0.), (0., 0., 0.), (5., 5., 5.), (2., 2.))], wrench_weights=ones, misshapen=True)
    yield problem(np.ones(2), [hover], wrench_weights=ones, misshapen=True)


def at_the_bounds():
    """Rotors that do not touch each other: with these weights each wants (request + preferred) / 2."""
    alone, apart = np.eye(1), np.eye(2)
    even = dict(gamma=1., wrench_weights=(1., 1.))
    single = dict(gamma=1., wrench_weights=(1.,))
    # Wanted: 3 and 1. The bound lies there, a little before it or a little behind it; within the tolerance nothing is held.
    for tolerance in (0., .01):
        for bound in (3., 2.995, 3.005, 2.99, 3.01):
            yield problem(alone, [step((4.,), (0.,), (bound,), (2.,))], tolerance=tolerance, **single)
        for bound in (1., .995, 1.005, .99, 1.01):
            yield problem(alone, [step((0.,), (bound,), (5.,), (2.,))], tolerance=tolerance, **single)
    # The first is over its bound by less than the tolerance, though by more of its step than the second.
    for way in (1., -1.):
        lower, upper = (min(0., way), min(0., 99.9*way)), (max(0., way), max(0., 99.9*way))
        yield problem(apart, [step((2.01*way, 200.*way), lower, upper, (0., 0.))], tolerance=.01, **even)
    # Steps of less than one.
    yield problem(apart, [step((2., 0.), (0., .8), (1.2, 5.), (1., 1.))], **even)
    yield problem(apart, [step((0., 2.), (.8, 0.), (5., 1.2), (1., 1.))], **even)
    # A tolerance nobody would ask for: held, let go and held again until the rounds are used up.
    for request in ((9., 0.), (9., 9.), (-9., 9.)):
        for tolerance in (-.25, -1.):
            yield problem(apart, [step(request, (0., 0.), (3., 3.), (1., 1.))], tolerance=tolerance, **even)
            yield problem(apart, [step(request, (0., 2.), (3., 1.), (1., 1.))], tolerance=tolerance, **even)


def ring(count, radius, turned=0.):
    return [(radius*math.cos(turned + 2*math.pi*k/count), radius*math.sin(turned + 2*math.pi*k/count)) for k in range(count)]


def multirotor(rng):
    """Eighteen canted rotors on rings, or fewer: four rows in the units of multirotor_controller.py, warm starts, failures."""
    places = rng.choice((ring(6, 1.9) + ring(12, 4.1, .2), ring(6, 1.9) + ring(12, 4.1, .2), ring(6, 2.), ring(8, 3., .39)))
    n, weight = len(places), rng.choice((8826., 8826., rng.uniform(3000, 12000)))
    spin = [1 if k % 2 else -1 for k in range(n)]
    cant = rng.choice((0., .07, rng.uniform(0, .15)))
    axes = np.array([(cant*math.cos(k), cant*math.sin(k), -math.sqrt(1 - cant*cant)) for k in range(n)])
    hubs = np.array([(x, y, -1.2) for x, y in places])
    moment = np.cross(hubs, axes)
    failed, steps = set(), []
    level = rng.uniform(.6, 1.3)
    sideways, turning = (rng.uniform(-900, 900) for _ in range(2)), rng.choice((0., 0., rng.uniform(-3000, 3000)))
    roll, pitch = sideways
    options = dict(wrench_weights=np.array(rng.choice(((1000., 100., 100., 1.), (1., 1., 1., .01), (10., 5., 5., .1)))),
                   gamma=rng.choice((1e6, 1e6, 1e4)))
    for tick in range(rng.choice((1, 3, 6))):
        if rng.random() < .15:
            failed ^= {rng.randrange(n)}
        top = np.array([0. if k in failed else rng.uniform(.95, 1.)*rng.choice((850., 560., weight*1.3/n)) for k in range(n)])
        idle = np.array([0. if k in failed else rng.uniform(.9, 1.1)*20. for k in range(n)])
        ratio = np.array([0. if k in failed else rng.uniform(.08, .14) for k in range(n)])
        yaw_arm = float(ratio[ratio > 0].mean()) if (ratio > 0).any() else 1.
        effect = np.empty((4, n))
        effect[0] = axes[:, 2]
        effect[1:] = (moment - (np.array(spin)*ratio)[:, None]*axes).T
        effect[1:3] /= 3.
        effect[3] /= yaw_arm
        level += rng.gauss(0, .02)
        roll, pitch, turning = roll + rng.gauss(0, 60), pitch + rng.gauss(0, 60), turning + rng.gauss(0, 60)
        share = min(max(weight*level/max(1, n - len(failed)), 20.), 850.)
        steps.append(step((-weight*level, roll/3., pitch/3., turning/yaw_arm), idle, top,
                          np.where(top > 0, np.clip(share, idle, top), 0.)))
    return problem(effect, steps, **options)


def design(rng):
    """An aircraft drawn in the flight lab: five rows, lift rotors that may tilt, perhaps a pusher (electric_design.py)."""
    lift, pusher, tilting = rng.choice((4, 4, 6, 8)), rng.random() < .3, rng.choice((0, 0, 2, 4))
    places = [(x*rng.uniform(.8, 1.2), y, -.1, .024*rng.choice((1, -1))) for x, y in ring(lift, rng.uniform(.3, 4.), .4)]
    places += [(-2., 0., .05, .02)] * pusher
    x, y, z, spin = np.array(places).T
    n, mass = len(places), rng.uniform(2., 2200.)
    scale = np.array([1., 1., 2/rng.uniform(.5, 12), 2/rng.uniform(.5, 9), 3/rng.uniform(.5, 12)])
    steps, tilt = [], rng.uniform(0, 1.5)
    for tick in range(rng.choice((1, 4, 8))):
        forward, up = np.zeros(n), np.ones(n)
        forward[:tilting], up[:tilting] = math.sin(tilt), math.cos(tilt)
        if pusher:
            forward[-1], up[-1] = 1, 0
        effect = np.array([forward, up, -y*up + spin*forward, x*up + z*forward, -y*forward - spin*up])
        goal = np.array([rng.choice((0., rng.uniform(0, .5)))*mass*9.81, rng.uniform(.5, 1.6)*mass*9.81,
                         *(rng.gauss(0, .1)*mass for _ in range(3))])
        upper = np.full(n, rng.uniform(1.2, 2.6)*mass*9.81/lift)
        preferred = goal[1]*up/lift + goal[0]*forward/max(tilting, 1)
        steps.append(step(goal*scale, np.zeros(n), upper, preferred))
        tilt = min(1.57, max(0., tilt + rng.gauss(0, .02)))
    return problem(effect*scale[:, None], steps, 'solved', wrench_weights=np.array([1.5, 9., 10., 10., 2.]), gamma=120.)


def anything(rng):
    m, n = rng.randrange(1, 7), rng.randrange(1, 10)
    whole = rng.random() < .3  # small whole numbers meet their bounds together
    number = (lambda size: float(rng.randrange(-size, size + 1))) if whole else (lambda size: rng.gauss(0, size))
    effect = np.array([[number(2) for _ in range(n)] for _ in range(m)])
    options = dict(wrench_weights=np.array([abs(number(3)) for _ in range(m)]))
    if rng.random() < .8:
        options['gamma'] = rng.choice((1., 100., 1e4, 1e6))
    if rng.random() < .3:
        options['thrust_weights'] = np.array([abs(number(2)) + rng.choice((0., .1, 1.)) for _ in range(n)])
    if rng.random() < .3:
        options['iterations'] = rng.choice((1, 2, 4, 10))
    if rng.random() < .2:
        options['tolerance'] = rng.choice((0., 1e-6, .01))
    steps = []
    for _ in range(rng.choice((1, 1, 3))):
        lower = np.array([number(3) for _ in range(n)])
        upper = lower + np.array([0. if rng.random() < .15 else abs(number(4)) for _ in range(n)])
        steps.append(step([number(5) for _ in range(m)], lower, upper, [number(3) for _ in range(n)]))
    if rng.random() < .3:
        options['start'] = np.array([number(6) for _ in range(n)])
    if rng.random() < .3:
        options['working'] = np.array([rng.choice((-1, 0, 0, 1)) for _ in range(n)], np.int8)
    return problem(effect, steps, rng.choice(('always', 'solved')), **options)
