"""engine/live_twin/domains/uam/sensor_covariance.py: the position and velocity filter of one axis at a time."""
import math


def cases(rng, count):
    yield 'axes_at', (0, 0)
    yield 'axes_at', (90., 180.)
    yield 'expand', ([20, 0, 0], ((1., 0., 0.), (0., 1., 0), (0., 0., 1.)))
    while True:
        axes = tuple(tuple(rng.uniform(-1, 1) for _ in range(3)) for _ in range(3))
        size = rng.choice((1e-3, 1., 100., 1e4, 6.4e6))
        vector = tuple(rng.uniform(-size, size) for _ in range(3))
        position, velocity = vector, tuple(rng.uniform(-60, 60) for _ in range(3))
        covariance = tuple(consistent(rng) for _ in range(3))
        yield rng.choice((
            ('axes_at', (rng.uniform(-89, 89), rng.uniform(-180, 180))),
            ('axes_at', (37.5 + rng.gauss(0, .1), 127 + rng.gauss(0, .1))),
            ('project', (rng.choice((vector, list(vector))), axes)),
            ('expand', (rng.choice((vector, list(vector))), axes)),
            ('predict', (position, velocity, covariance, rng.choice((0, 0., -1., .1, .2, 2, 5, rng.uniform(0, 3), rng.uniform(0, 40))),
                         rng.choice((.1, .5, 1, 4, 9)))),
            ('correct', (position, velocity, covariance, tuple(p + rng.gauss(0, 5) for p in position), tuple(v + rng.gauss(0, 1) for v in velocity),
                         tuple(rng.choice((.01, .25, .8, rng.uniform(.01, 30))) for _ in range(3)),
                         tuple(rng.choice((.001, .0144, .04, 1e-3)) for _ in range(3)))),
        ))


def consistent(rng):
    """Variance of position, covariance, variance of velocity; also at the floor and fully correlated, either way."""
    position, velocity = rng.choice((1e-9, .25, rng.uniform(1e-6, 100))), rng.choice((1e-9, .0144, rng.uniform(1e-6, 30)))
    both = math.sqrt(position*velocity)
    return position, rng.choice((0., both*rng.uniform(-1, 1), both, -both)), velocity


def run(case):
    from engine.live_twin.domains.uam import sensor_covariance
    name, arguments = case
    return getattr(sensor_covariance, name)(*arguments)
