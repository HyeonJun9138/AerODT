"""solutions/aam/aircraft_analysis/pilot_check.py: the pilot of the practice room with drawn aircraft."""
from pathlib import Path
import random
import runpy

import numpy as np

HERE = Path(__file__).resolve().parents[1]
DESIGNS = runpy.run_path(str(HERE / 'electric_designs.py'))
runpy.run_path(str(HERE / 'plain_loops.py'))['install']('engine.simulation.control.simple_flight.wls_allocation',
                                                       'engine.runtime.electric_lab.motion')
STRICT_NUMBERS = True
PRESETS = {design['name']: design for design in DESIGNS['PRESETS']}
# Seeds of `strained` by the end of the flight, and those that come within half a percent of a limit.
ENDS = dict(takeoff=(0,), attitude=(384, 668), battery=(440, 581), ground=(32, 71), settling=(68, 125), speed=(45, 188), braking=(1095, 9337), good=(3, 4),
            impact=(8325, 16692, 68369, 131407), too_high=(34, 48), too_steep=(70228, 82915, 109640, 114392), refused=(28, 18, 160, 65, 792))
NEAR_LIMITS = dict(height=(202, 2572, 4112, 6700), impact=(1296, 1990, 2126, 3140), angle=(13273, 15348, 18869, 21581), stop=(97105, 104070))


def strained(rng):
    """Too heavy, too weak, nearly empty or in a storm: the flights that end badly."""
    raw = dict(rng.choice((*PRESETS.values(), DESIGNS['drawn'](rng))))
    raw['motor_kw'] *= rng.uniform(.3, 1.)
    raw['mtow_kg'] *= rng.uniform(1., 1.8)
    raw['battery_kwh'] *= rng.choice((1., rng.uniform(.02, .5)))
    raw['cruise_mps'] *= rng.choice((1., rng.uniform(.02, .5)))
    size = rng.choice((1.5, 6., 12.))
    return raw, dict(heading=rng.uniform(-180, 180), wind=tuple(rng.gauss(0, size) for _ in range(3)), mode=rng.choice(('normal', 'cinema', 'sport')))


COMMAS = True


def cases(rng, count):
    for raw in PRESETS.values():
        yield 'limits', raw, bool(raw['area_m2'])
        yield 'check', raw, {}
    for mode in ('cinema', 'sport', 'fast', ''):
        yield 'check', PRESETS['NORI S'], {'mode': mode}
    for seeds in (*ENDS.values(), *NEAR_LIMITS.values()):
        for seed in seeds:
            yield 'check', *strained(random.Random(seed))
    while True:
        if rng.random() < .4:
            yield 'check', *strained(rng)
            continue
        raw = rng.choice((rng.choice(tuple(PRESETS.values())), DESIGNS['drawn'](rng)))
        yield 'limits', raw, rng.random() < .5
        conditions = {}
        if rng.random() < .8:
            conditions['heading'] = rng.choice((-65., 132., rng.uniform(-180, 360)))
        if rng.random() < .8:
            conditions['wind'] = tuple(rng.gauss(0, rng.choice((1.5, 6.))) for _ in range(3))
        if rng.random() < .3:
            conditions['mode'] = rng.choice(('cinema', 'normal', 'sport'))
        yield 'check', raw, conditions


@np.errstate(all='ignore')
def run(case):
    from models.packages.electric_lab.design import design
    from solutions.aam.aircraft_analysis import pilot_check
    name, raw, given = case
    return pilot_check.limits(design(raw), given) if name == 'limits' else pilot_check.check(design(raw), **given)
