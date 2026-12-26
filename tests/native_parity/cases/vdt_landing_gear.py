"""One wheel of the VDT delivery on the ground and above it (gear.py)."""
import math
from pathlib import Path
import runpy
import warnings

VDT = runpy.run_path(str(Path(__file__).resolve().parents[1] / 'vdt_delivery.py'))
amount, near = VDT['amount'], VDT['near']
warnings.filterwarnings('ignore', category=RuntimeWarning)  # numpy speaks up for what is not a number
# KP-2A's and KP-2B's front right wheels: from the centre of gravity, spring, damping in compression and in rebound, friction.
WHEELS = ((1.95, 1.35, 1.655, 80000.0, 9000.0, 14000.0, 0.8), (0.23, 0.27, 0.29, 4500.0, 850.0, 850.0, 0.8))


def wheel(rng):
    x, y, z, *rest = rng.choice(WHEELS)
    place = (rng.choice((-1, 1)) * near(rng, x), rng.choice((-1, 1)) * near(rng, y), near(rng, z))
    values = [near(rng, value) if rng.random() < 0.95 else rng.choice((0.0, -1.0, math.nan)) for value in rest]
    return ('wheel', place if rng.random() < 0.95 else tuple(rng.choice((0.0, -0.0, 1.0)) for _ in range(3)), *values)


def motion(rng, place):
    """u v w, p q r, roll pitch yaw, x y z: standing, touching down, sliding, tumbling."""
    speed, turn, lean = rng.choice(((0.0, 0.0, 0.0), (1e-3, 1e-4, 0.01), (0.5, 0.05, 0.05), (3.0, 0.5, 0.2), (60.0, 3.0, 3.2)))
    moves = [amount(rng, -speed, speed) for _ in range(3)] + [amount(rng, -turn, turn) for _ in range(3)]
    angles = [amount(rng, -lean, lean), amount(rng, -lean, lean), amount(rng, -7, 7)]
    depth = rng.choice((0.0, amount(rng, -0.02, 0.05), amount(rng, -0.02, 0.05), amount(rng, -2, 1)))
    return [*moves, *angles, rng.uniform(-50, 50), rng.uniform(-50, 50), depth - place[2]]


def cases(rng, count):
    yield ('wheel', (1.0, 0.5, 1.5), 8e4, 9e3, 1.4e4, 0.8), [0.0] * 11 + [-1.5], 0.01  # it just touches
    yield ('wheel', (0.0, 0.0, 1.0), 8e4, 9e3, 1.4e4, 0.8), [0.0] * 6 + [math.inf] + [0.0] * 5, 0.01
    for slip in (1e-3, math.nextafter(1e-3, 1), 1.0005e-3):  # from where on it rubs
        yield ('wheel', (1.0, 0.5, 1.5), 8e4, 9e3, 1.4e4, 0.8), [slip] + [0.0] * 10 + [-1.49], 0.01
    while True:
        one = wheel(rng)
        yield one, motion(rng, one[1]), rng.choice((0.01, 0.005, 0.0025, 0.0, amount(rng, 1e-4, 0.05)))


def run(case):
    (name, place, spring, compression, rebound, friction), state, seconds = case
    twin = VDT['native']('vdt_rigid_body')
    if twin:
        return twin.reaction((name, place, spring, compression, rebound, friction), state, seconds)
    import numpy
    gear = VDT['delivery']('physic.gear').LandingGear(name, place, spring, compression, rebound, friction, 0.5)
    turn = VDT['delivery']('physic.fdm_6dof').FDM6DOF._get_rotation_matrix(None, *state[6:9])
    force, moment, touches = gear.get_reaction_force_and_moment(
        numpy.array(state[:3]), numpy.array(state[3:6]), turn, turn.T, numpy.array(state[9:]), seconds, 0.0)
    return (tuple(force.tolist()), tuple(moment.tolist())) if touches else None
