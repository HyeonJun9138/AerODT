"""engine/simulation/rotor_ground.py: thrust gained by a rotor close to flat ground."""
import math


def cases(rng, count):
    for values in ((1., .5, 1., 0., 100., 1.225), (3., 1., 1., 0., 100., 1.225), (2.9999999, 1., 1., 0., 100., 1.225), (1., 1., 1., 0., 100., 1.225),
                   (0., 1., 1., 0., 100., 1.225), (-1., 1., 1., 0., 100., 1.225), (1., 1., 0., 0., 100., 1.225), (1., 1., -.1, 0., 100., 1.225),
                   (1., 1., 1., 0., 0., 1.225), (1., 1., 1., 0., -5., 1.225), (1., 1., 1., 0., 100., 0.), (-1., 0., 1., 0., 100., 1.225),
                   (1, 1, 1, 0, 100, 1), (1., 1., 1., -4., 100., 1.225), (3.001, 1., 1., 0., 100., 1.225), (1., 1., 5e-4, 0., 100., 1.225),
                   (4e-4, 5e-4, 1., 0., 100., 1.225), (math.nan, 1., 1., 0., 100., 1.225), (1., 1., 1., math.nan, 100., 1.225),
                   *((1., 1., 1., 9., thrust, rho) for thrust, rho in ((.3, 1.225), (5e-4, 1.225), (100., .3), (100., 5e-4)))):
        yield 'thrust_gain', values
    while True:
        radius = rng.choice((.2, 1.5, rng.uniform(.1, 2.5)))
        height = radius*rng.choice((rng.uniform(0, 1), rng.uniform(1, 2), rng.uniform(2, 3), rng.uniform(3, 9), rng.uniform(1, 3)))
        thrust, rho = rng.choice((rng.uniform(0, 9000), rng.uniform(0, 9000), 0., -20.)), rng.uniform(.8, 1.3)
        roll, pitch = rng.gauss(0, .15), rng.gauss(0, .15)
        arm = tuple(rng.uniform(-4, 4) for _ in range(2))+(rng.uniform(-1.5, .5),)
        up = rng.choice((1., 0., rng.uniform(-1, 1)))
        if rng.random() < .15:  # hovering close to the pad in still air: here the last bit of the wake's direction shows
            yield 'disk_gain', (radius*rng.uniform(.3, 1.2), roll, pitch, (0., 0., 0.), radius, rng.uniform(-.5, .5), rng.uniform(.6, 1),
                                (0., 0., 0.), (0., 0., 0.), rng.uniform(50, 9000), rho)
            continue
        yield rng.choice((
            ('thrust_gain', (height, radius, up, rng.choice((0., rng.uniform(0, 900))), thrust, rho)),
            ('disk_height', (height, roll, pitch, arm if rng.random() < .8 else list(arm))),
            (rng.choice(('disk_gain', 'disk_gain', 'delivered_plant')),
             (height, roll, pitch, arm, radius, rng.uniform(-1, 1), up, tuple(rng.gauss(0, 9) for _ in range(3)),
              tuple(rng.gauss(0, .5) for _ in range(3)), thrust, rho))))


def run(case):
    from engine.simulation import rotor_ground
    name, arguments = case
    if name == 'delivered_plant':  # the VDT plant hands over numpy values
        import numpy
        arguments = [numpy.array(item) if index == 7 else tuple(map(numpy.float64, item)) if type(item) is tuple else numpy.float64(item)
                     for index, item in enumerate(arguments)]
        return float(rotor_ground.disk_gain(*arguments))
    return getattr(rotor_ground, name)(*arguments)
