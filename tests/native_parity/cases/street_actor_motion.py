"""engine/simulation/street_actor_motion.py: the speed a road user keeps along a closed lane, and where it is at a time."""
import hashlib
import math

KINDS = ('person', 'car', 'van', 'bus', 'bicycle', 'scooter')
METHODS = ('pose', 'time_at', 'distance_at')


def cases(rng, count):
    yield 'limits',
    yield from edges()
    while True:
        yield 'motion', street(rng), (rng.choice(KINDS), cruise(rng), stop(rng)), [probe(rng) for _ in range(24)]


def edges():
    straight, corner, flat = [(0, 0), (55, 0)], [(0, 0), (55, 0), (55, 42)], [(3., 4.)]
    around = [(method, 'number', value, 0) for method in METHODS for value in
              (0., -0., 0, 7, 1e-300, -1e-300, -1e-20, 1e-9, -1e-9, 1e9, -1e9, 1e17, math.inf, math.nan)]
    ends = [(method, 'number', 0., laps) for method in METHODS for laps in (-2, -1, 1, 2, 1000)]
    # The end of the body exactly at the seam, and one bit before it: the reference finds no segment there.
    ends += [('pose', 'radius', offset, laps) for offset in (0., -1e-16, 1e-16, -1e-9) for laps in (-1, 0, 1)]
    marks = [(method, base, index, 0) for method in METHODS for base in ('step', 'time', 'vertex') for index in range(-3, 40)]
    for kind in KINDS:
        for halt in (None, 0., 24., 24):
            yield 'motion', (corner, (0, 0), 2.4, None), (kind, 1.45 if kind == 'person' else 6., halt), around+ends+marks
    # A lane so short that it has the least number of steps, a lane of no width (its turns have no length), a circle around one point,
    # and one a bit longer than a whole number of steps.
    longer = [(0., 0.), (math.nextafter(55., 99.), 0.)]
    for points, lane in (([(0., 0.), (.5, 0.)], .1), (straight, 0.), (corner, 0.), (flat, .4), (flat, 3.), (straight, -1.5), (longer, 0.)):
        for kind, speed, halt in (('person', 1.2, None), ('bus', 4.5, 3.), ('car', 6, None)):
            yield 'motion', (points, (0., 0.), lane, None), (kind, speed, halt), around+ends+marks
    yield 'motion', (corner, (0, 0), 2.4, None), ('bus', 4.5), around+ends+marks  # the stop is left out
    yield 'motion', (flat, (0., 0.), 0., None), ('car', 5., None), around  # no length at all
    yield 'motion', (corner, (0., 0.), 2.4, None), ('car', 0., None), around  # never moves
    yield 'motion', (corner, (0., 0.), 2.4, None), ('car', 0, 5.), around
    yield 'motion', (corner, (0., 0.), 2.4, None), ('car', -3., None), around
    yield 'motion', (corner, (0., 0.), 2.4, 8.), ('car', 1e-3, None), around
    yield 'motion', (corner, (0., 0.), 2.4, None), ('child', 1.1, None), around
    yield 'motion', (corner, (0., 0.), 2.4, None), ('', 1.1, None), around
    for wrong in (math.nan, math.inf):  # a point that is no place
        yield 'motion', ([(0., 0.), (30., wrong), (30., 20.)], (0., 0.), 2.4, None), ('car', 5., None), around
    for halt in (-1., 1e6, -1e6, .625*3, math.nan, math.inf):
        yield 'motion', (corner, (0., 0.), 2.4, None), ('van', 5., halt), around


def street(rng):
    """The line of a street, where a flight begins, how far beside the line the lane is, and the lane's distance in its turns."""
    points, bearing = [(rng.uniform(-300, 300), rng.uniform(-300, 300))], rng.uniform(-math.pi, math.pi)
    for _ in range(rng.choice((1, 1, 2, 3, 5, 9))):
        metres = rng.choice((rng.uniform(4, 60), rng.uniform(4, 60), rng.uniform(.05, 4)))
        points.append((points[-1][0]+metres*math.cos(bearing), points[-1][1]+metres*math.sin(bearing)))
        bearing += rng.choice((rng.gauss(0, .3), rng.gauss(0, .3), rng.uniform(-2.8, 2.8), math.pi, 0.))
    lane = rng.choice((rng.uniform(.4, 6), rng.uniform(.4, 6), -rng.uniform(.4, 4), 0.))
    return points, rng.choice(((0., 0.), (12.5, -80.25))), lane, rng.choice((None, None, 4.2, 8., rng.uniform(1, 12)))


def cruise(rng):
    return rng.choice((1.22, 3.8, 4.5, 6., 5, rng.uniform(.3, 14), rng.uniform(.3, 14)))


def stop(rng):
    return rng.choice((None, None, 0., rng.uniform(0, 200), rng.uniform(-60, 60), rng.randrange(0, 90)))


def probe(rng):
    """(method, base, number, laps): a distance or a time, counted from a mark of the motion itself."""
    method, base = rng.choice(METHODS), rng.choice(('number', 'number', 'lap', 'step', 'time', 'vertex', 'radius'))
    laps = rng.choice((0, 0, 0, 1, -1, 7, -3))
    if base in ('step', 'time', 'vertex'):
        return method, base, rng.randrange(-5, 400), laps
    if base == 'radius':
        return method, base, rng.choice((0., 0., -1e-16, 1e-16, -1e-12, rng.gauss(0, .1))), laps
    if base == 'lap':  # a share of a lap
        return method, base, rng.random(), laps
    return method, base, rng.choice((rng.uniform(-50, 50), rng.uniform(0, 3000), rng.gauss(0, 1e-6), float(rng.randrange(400)), rng.randrange(400))), laps


def run(case):
    from engine.simulation.street_actor_motion import LIMITS, StreetMotion
    if case[0] == 'limits':
        return LIMITS
    from engine.simulation.campus_street_traffic import StreetCircuit
    _, (points, launch, lane, turn), who, probes = case
    path = StreetCircuit({'points': points}, launch, lane, turn_lane=turn)
    motion = StreetMotion(path, *who)
    assert motion.path is path
    return (motion.radius, motion.length, motion.ds, motion.stop, motion.dwell, short(motion.speed), short(motion.times),
            [answer(motion, path, *item) for item in probes])


def answer(motion, path, method, base, number, laps):
    if base in ('step', 'time', 'vertex'):
        marks = {'step': None, 'time': motion.times, 'vertex': path.chainage}[base]
        number = number*motion.ds if marks is None else marks[number % len(marks)]
    elif base == 'radius':
        number = motion.radius*(1+number)
    elif base == 'lap':
        number *= motion.times[-1] if method == 'distance_at' else motion.length
    if laps:
        number += laps*(motion.times[-1] if method == 'distance_at' else motion.length)
    try:
        return getattr(motion, method)(number)
    except (ValueError, ZeroDivisionError, OverflowError) as error:
        return type(error).__name__, str(error)


def short(values):
    """A list of some hundred numbers by its ends and a hash of all of it: type, length and every bit."""
    return len(values), values[:3], values[-3:], hashlib.sha256(repr(values).encode()).hexdigest()
