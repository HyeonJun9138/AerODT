"""engine/live_twin/kinematics/motion.py: a state carried forward, straight or around a turn."""
import math


def cases(rng, count):
    yield 'constants',
    while True:
        name = rng.choice(('up', 'rate', 'rate', 'blend', 'advance', 'advance', 'advance', 'heading'))
        if name == 'up':
            yield 'up_at', (place(rng), place(rng))
        elif name == 'rate':
            previous, heading = angle(rng), angle(rng)
            if rng.random() < .3 and isinstance(previous, (int, float)):
                heading = previous+rng.choice((0, 180, -180, 360, 180.0000001, 1e-9))
            yield 'turn_rate_between', (previous, heading, rng.choice((None, 0, 0., -1., 1e-9, 1, 10, math.inf, math.nan, rng.uniform(.01, 60))),
                                        rng.choice((3., 3, 0, rng.uniform(0, 10))))
        elif name == 'blend':
            yield 'blend_turn_rate', (rate(rng), rate(rng), rng.choice((0, 1, .6, rng.random())))
        elif name == 'heading':
            yield 'heading_after', (angle(rng), rate(rng), seconds(rng) or 0.)
        else:
            yield 'advance_state', (vector(rng, 6.4e6), vector(rng, 250), upward(rng), rate(rng), seconds(rng))


def angle(rng):
    return rng.choice((None, 0, 90, 360, -0., 359.9999999999999, math.nan)) if rng.random() < .12 else rng.uniform(-200, 560)


def place(rng):
    return rng.choice((0, 90, -90, 180, math.inf, math.nan)) if rng.random() < .1 else rng.uniform(-180, 180)


def rate(rng):
    if rng.random() < .4:  # around the limit under which the arc is a line
        return rng.choice((None, 0, 0., 5e-8, 5.7295779513082e-8, 5.72957795130824e-8, -5.7e-8, -5.8e-8, 3, -3.))
    return rng.uniform(-4, 4)*10.**rng.randrange(-8, 1)


def seconds(rng):
    return rng.choice((None, 0, 0., -0., 1, 1e-12, -5., 1e9)) if rng.random() < .25 else rng.uniform(-10, 300)


def vector(rng, size):
    values = [rng.uniform(-size, size) for _ in range(3)]
    if rng.random() < .1:
        values[rng.randrange(3)] = rng.choice((0, 0., -0., 7))
    if rng.random() < .01:
        values[rng.randrange(3)] = rng.choice((math.nan, math.inf))
    return tuple(values) if rng.random() < .8 else values


def upward(rng):
    latitude, longitude = rng.uniform(-1.5, 1.5), rng.uniform(-3.1, 3.1)
    return math.cos(latitude)*math.cos(longitude), math.cos(latitude)*math.sin(longitude), math.sin(latitude)


def run(case):
    from engine.live_twin.kinematics import motion
    if case[0] == 'constants':
        return motion.TURN_SIGN, motion.NEGLIGIBLE_RATE_RAD_S
    return getattr(motion, case[0])(*case[1])
