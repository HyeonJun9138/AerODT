"""solutions/aam/aircraft_analysis/trials.py: the manoeuvres a designer flies, the steady views and the trades of a recommendation.

The flights are those of electric_lab_motion.py: the reference flies with plain loops in place of BLAS and LAPACK (plain_loops.py).
"""
import math
from pathlib import Path
import random
import runpy

import numpy as np

HERE = Path(__file__).resolve().parents[1]
DESIGNS = runpy.run_path(str(HERE / 'electric_designs.py'))
runpy.run_path(str(HERE / 'plain_loops.py'))['install']('engine.simulation.control.simple_flight.wls_allocation',
                                                       'engine.runtime.electric_lab.motion')
SIMPLY = runpy.run_path(str(Path(__file__).with_name('electric_loads.py')))['simply']  # some coefficients were numpy's own numbers
PRESETS = {design['name']: design for design in DESIGNS['PRESETS']}
ALTO, NORI, ORION, KP2C = (PRESETS[name] for name in ('ALTO 5', 'NORI S', 'ORION 8', 'KP-2C'))
CASES = ('mission', 'takeoff', 'transition', 'cruise', 'reverse', 'landing', 'oei', 'gust', 'step')
LIMITS = {'height': (5, 90), 'temp': (-30, 50), 'elevation': (0, 4500), 'wind': (-14, 14), 'wind_speed_mps': (0, 14),
          'wind_azimuth_deg': (-180, 180), 'wind_elevation_deg': (-90, 90), 'motor': (1, 9), 'speed': (0, 125), 'alpha': (-12, 22)}
WINDS = ('wind_speed_mps', 'wind_azimuth_deg', 'wind_elevation_deg')
# Flights of flight(random.Random(number)) that end in a way few others do.
RARE = (400207, 400017, 200018, 200359, 129, 200236, 300173, 157, 300073, 400182, 0, 200232, 500023, 200220)


COMMAS = True


def cases(rng, count):
    yield 'constants',
    for name, (low, high) in LIMITS.items():
        for value in (low, high, math.nextafter(low, -math.inf), math.nextafter(high, math.inf), float(low), True, None, '5', math.nan, math.inf,
                      10**400, -10**400, np.float64(6.), [5]):
            yield from asked(ALTO, {name: value})
    for azimuth in range(-180, 181, 45):
        for elevation in (-90, 0, 30, 90):
            yield 'trial_wind', {'wind_speed_mps': 3, 'wind_azimuth_deg': azimuth, 'wind_elevation_deg': elevation}
    for case in (*CASES, 'hover', 5, None, '', 'Mission'):
        for design in (NORI, ALTO):
            yield 'trial', design, {'case': case, 'height': 5}, False
    yield 'trial', ALTO, {}, False
    yield 'trial', ALTO, {'wind': 5}, True
    yield 'trial', ORION, {'case': 'oei', 'height': 5, 'motor': 7}, False
    for number in RARE:
        yield 'trial', *flight(random.Random(number)), False
    limits = DESIGNS['BOOK']['limits']
    for name in ('span_m', 'area_m2', 'diameter_m', 'motor_kw'):
        for edge in limits[name]:
            yield 'recommend', {**ALTO, name: edge}, {}
            yield 'recommend', {**NORI, name: edge}, {}
    for goal in ('speed', None, 3, ''):
        yield 'recommend', NORI, {'goal': goal}
    while True:
        kind = rng.random()
        if kind < .5:
            yield 'trial', *flight(rng), rng.random() < .3
            continue
        raw = rng.choice((*PRESETS.values(), DESIGNS['drawn'](rng), DESIGNS['drawn'](rng)))
        if kind < .7:
            goal = rng.choice(({}, {'goal': 'range'}, {'goal': 'hover'}, {'goal': 'reserve'}))
            yield 'recommend', raw, {**some(rng, ('temp', 'elevation'), .2), **goal}
        else:
            yield from asked(raw, some(rng, LIMITS, .3))


def flight(rng):
    """An aircraft and what is asked of it; now and then in air that it cannot rise or sink in."""
    raw = rng.choice((*PRESETS.values(), DESIGNS['drawn'](rng), DESIGNS['drawn'](rng)))
    options = chosen(rng, raw)
    if rng.random() < .15:
        options.update(wind_speed_mps=rng.choice((14, rng.uniform(5, 14))), wind_elevation_deg=rng.choice((-90, 90, rng.uniform(-90, 90))))
    return raw, options


def asked(raw, options):
    yield 'conditions', options
    yield 'trial_wind', options
    yield 'examine', raw, options
    yield 'trial', raw, {'case': 'takeoff', 'height': 5, **options}, False


def some(rng, names, wrong=0.):
    """A few choices; `wrong` of them the screen does not send."""
    options = {}
    for name in names:
        if rng.random() < .35:
            low, high = LIMITS[name]
            options[name] = rng.choice((low, high, rng.uniform(low, high), rng.randint(low, high)))
            if rng.random() < wrong:
                options[name] = rng.choice((low - 1, high + .5, True, None, 'x', math.nan))
    return options


def chosen(rng, raw):
    """What a designer sends for a flight, mostly low ones: they are as good and take less time."""
    options = {'height': rng.choice((5, 5., 6.5, 8, 12, rng.uniform(5, 30), 60)), **some(rng, ('temp', 'elevation'))}
    if rng.random() < .85:
        options['case'] = rng.choice((*CASES, 'oei', 'oei', 'step', 'gust', 'landing'))
    if rng.random() < .35:
        options['wind'] = rng.choice((0, 3, rng.gauss(0, 4)))
        options['wind'] = min(14, max(-14, options['wind']))
    if rng.random() < .4:
        options.update({name: value for name, value in some(rng, WINDS).items()})
        if 'wind_speed_mps' in options and rng.random() < .7:
            options['wind_speed_mps'] = rng.uniform(0, 5)
    if rng.random() < .3 or options.get('case') == 'oei':
        options['motor'] = rng.choice((1, 2, 3, 4, 5, 2., 6, 7, 1.5, 8, 9))
    return options


@np.errstate(all='ignore')
def run(case):
    from models.packages.electric_lab.design import design
    from solutions.aam.aircraft_analysis import trials
    name, *arguments = case
    if name == 'constants':
        return trials.CASES
    if name in ('conditions', 'trial_wind'):
        return getattr(trials, name)(*arguments)
    raw, options, *more = arguments
    if name != 'trial':
        return SIMPLY(getattr(trials, name)(design(raw), options))
    flown = trials.trial(design(raw), options, targets=True) if more[0] else trials.trial(design(raw), options)
    frames = flown['frames']
    # A difference stays in a flight: every fifth instant of a long one shows it.
    flown['frames'] = len(frames), frames if len(frames) < 150 else frames[::5] + frames[-3:]
    return flown
