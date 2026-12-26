"""engine/simulation/electric_loads.py: air loads, thrust and power of a drawn aircraft, and the sweep of the analysis screen."""
import math
from pathlib import Path
import runpy

import numpy as np

DESIGNS = runpy.run_path(str(Path(__file__).resolve().parents[1] / 'electric_designs.py'))
PRESETS = DESIGNS['PRESETS']
NAN, INF = math.nan, math.inf
# The sweep shows the speed and the angle as they were asked for: 61 stays 61.
STRICT_NUMBERS = True


COMMAS = True


def cases(rng, count):
    for preset in PRESETS:
        yield 'sweep', preset, 1.225, preset['cruise_mps'], 4
        for relative in ((0., 0., 0.), (30., 0., 0.), (-5., 1., 0.), (0., 3., 4.), (1e-9, 0., 9.), (30., -4., 8.), (-0., -0., -0.)):
            yield 'loads', preset, 1.225, relative, (0., 0., 0.), 0.
    for bad in (NAN, INF, -INF):
        yield 'loads', PRESETS[0], 1.225, (bad, 1., 1.), (0., 0., 0.), 0.
        yield 'loads', PRESETS[0], 1.225, (30., bad, 1.), (0., bad, 0.), 0.
        yield 'loads', PRESETS[0], 1.225, (30., 1., bad), (0., 0., 0.), bad
        yield 'drives', PRESETS[0], 1.225, [bad, 1.], [1., 2.]
        yield 'drives', PRESETS[0], 1.225, [1., bad], [1., bad]
    # Never infinite: an angle comes from atan2 or from the screen, which has limits.
    yield 'polar', PRESETS[0], (NAN, 0., -0., math.pi/2, -math.pi/2, math.pi, -math.pi)
    yield 'drives', PRESETS[0], 1.225, [0., -0., -300., 1e6, 1e9], [0., -0., 1e9, -5., .5]
    for speed, alpha in ((0, 0), (0., -0.), (125, 22), (125., -12.), (3, 15.5)):
        yield 'sweep', PRESETS[0], 1.225, speed, alpha
        yield 'sweep', PRESETS[1], .9, speed, alpha
    while True:
        kind, raw = rng.random(), rng.choice((*PRESETS, DESIGNS['drawn'](rng), DESIGNS['drawn'](rng)))
        rho = rng.choice((1.225, rng.uniform(.6, 1.45)))
        if kind < .5:
            speed = rng.choice((rng.uniform(0, 5), rng.uniform(0, 80), -rng.uniform(0, 20)))
            relative = speed, rng.gauss(0, rng.choice((.1, 2, 20))), rng.gauss(0, rng.choice((.1, 2, 20)))
            yield 'loads', raw, rho, relative, tuple(rng.gauss(0, 1) for _ in range(3)), rng.choice((0., 1., rng.random()))
        elif kind < .65:
            yield 'polar', raw, tuple(rng.uniform(-widest, widest) for widest in (.3, .4, .5, .6, .7, .8, 1., 1.5, math.pi))
        elif kind < .9:
            n = rng.randrange(1, 9)
            yield ('drives', raw, rho, [rng.choice((0., rng.uniform(0, 8), rng.uniform(0, 120))) for _ in range(n)],
                   [rng.choice((0., rng.random(), rng.random())) for _ in range(n)])
        else:
            yield 'sweep', raw, rho, rng.choice((rng.randrange(126), rng.uniform(0, 125))), rng.choice((rng.randrange(-12, 23), rng.uniform(-12, 22)))


def simply(value):
    """Without numpy's own number types: the flight lab stores plain ones."""
    if isinstance(value, np.ndarray):
        return value.tolist()
    if isinstance(value, np.floating):
        return float(value)
    if isinstance(value, dict):
        return {key: simply(item) for key, item in value.items()}
    return type(value)(map(simply, value)) if isinstance(value, (list, tuple)) else value


@np.errstate(all='ignore')
def run(case):
    from engine.simulation import electric_loads as loads
    from models.packages.electric_lab.design import design, power_limits, report
    kind, raw, *given = case
    d = design(raw)
    if kind == 'polar':
        wing = report(d)['coefficients']
        return [simply(loads.polar(wing, alpha)) for alpha in given[0]]
    rho, *given = given
    r = report(d, rho)
    if kind == 'loads':
        relative, rates, brake = given
        return simply(loads.aero_loads(d, r, np.array(relative), np.array(rates), brake))
    if kind == 'sweep':
        return simply(loads.sweep(d, r, *given))
    axial, share = map(np.array, given)
    spec = power_limits(d, r['geometry'], rho)
    top = loads.available(spec, axial, rho)
    electric, induced = loads.power(d, rho, spec, top*share, axial)
    return simply((top, electric, induced, *loads.power(d, rho, spec, spec['thrust_n']*share, axial)))
