"""engine/runtime/electric_lab/motion.py: whole flights of drawn aircraft, step by step.

The Python flight left its matrix products and the mixer's linear solve to BLAS and LAPACK, whose last bits depend on the
library and the processor. The reference flies with plain loops in their place (plain_loops.py), every other line is its own,
and so every bit can be compared. How far that is from the untouched flight is in the ledger (1e-6 relative, 1e-7 absolute).
"""
import math
from pathlib import Path
import runpy

import numpy as np

COMMAS = True  # the reasons of a refused design were written with a middle dot

HERE = Path(__file__).resolve().parents[1]
DESIGNS = runpy.run_path(str(HERE / 'electric_designs.py'))
runpy.run_path(str(HERE / 'plain_loops.py'))['install']('engine.simulation.control.simple_flight.wls_allocation',
                                                       'engine.runtime.electric_lab.motion')
PRESETS = {design['name']: design for design in DESIGNS['PRESETS']}
ALTO, TERRA, NORI, LUMI, HAN, KP2C, COMPACT = (PRESETS[name] for name in ('ALTO 5', 'TERRA 5', 'NORI S', 'LUMI 2', 'HAN 4', 'KP-2C', 'AeroDT Compact'))
NAN, INF = math.nan, math.inf
MOTORS = {'quadrotor-x': 4, 'hexarotor-x': 6, 'vtol-front-tiltrotor': 4, 'vtol-quad-tiltrotor': 4, 'vtol-joby-tiltrotor': 6,
          'vtol-octo-tiltrotor': 8, 'vtol-quad-pusher': 5}


def cases(rng, count):
    yield 'refused', NORI
    yield 'turn', [tuple(rng.gauss(0, 1) for _ in range(4)) for _ in range(40)], [
        ((1., 0., 0.), (0., 1., 0.), (down, 0., 1.)) for down in (0., -0., .5, 1., -1., 1 + 2**-52, -1 - 2**-52, 1.5, -1.5, NAN)]
    for design in (ALTO, TERRA):
        for motor in (0, 3, MOTORS[design['airframe']] - 1):
            yield 'fly', design, dict(altitude=60.), [('fly', 6, .1, (0., 0., 0., 0.)), ('fail', motor), ('fly', 8, .1, (0., 0., 0., 0.))], 10
    yield from ends()
    yield 'starts', NORI, (0, 0., -0., 5e-324, 1e-4, .3, -1., 20)
    yield 'fly', NORI, dict(battery_pct=.4), [('fly', 30, .1, (4., 0., 1., 5.))], 10
    yield 'fly', ALTO, dict(battery_pct=1, altitude=100), [('fly', 60, .5, (40., 0., 0., 0.))], 10
    yield 'fly', NORI, {}, [('fly', 2, 1., (0., 0., 2., 0.)), ('push', 3, 9.), ('fly', 1, .1, (0., 0., 2., 0.))], 1
    yield 'fly', NORI, dict(altitude=5.), [('push', 1, NAN), ('fly', 1, .1, (0., 0., 2., 0.))], 1
    for value in (NAN, INF, -INF):
        yield 'fly', KP2C, dict(altitude=5.), [('fly', 3, .1, (value, 0., 0., 0.))], 1
        yield 'fly', KP2C, dict(altitude=5.), [('fly', 3, .1, (0., 0., value, 0.))], 1
        yield 'fly', KP2C, dict(altitude=5.), [('fly', 3, .1, (0., 0., 0., value))], 1
    for design in PRESETS.values():
        yield 'fly', design, {}, mission(design), 25
    while True:
        raw = rng.choice((*PRESETS.values(), DESIGNS['drawn'](rng)))
        start = {}
        if rng.random() < .6:
            start['heading_deg'] = rng.choice((90, 180., rng.uniform(-200, 380)))
        if rng.random() < .6:
            start['altitude'] = rng.choice((0, 20, rng.uniform(0, 80), rng.uniform(0, 3)))
        if rng.random() < .5:
            start['wind_ned_mps'] = tuple(rng.gauss(0, 4) for _ in range(3)) if rng.random() < .7 else [3, 0, 0]
        if rng.random() < .3:
            start['rho'] = rng.uniform(.8, 1.4)
        if rng.random() < .2:
            start['battery_pct'] = rng.choice((0, 5, .05, rng.uniform(0, 100)))
        yield 'fly', raw, start, list(legs(rng, raw)), 10


def ends():
    """Flights that are over because the aircraft lies too far over: by roll, by pitch with little roll, and by turning faster than 18 rad/s."""
    calm = 0., 0., 0., 0.
    yield 'fly', LUMI, dict(altitude=60., wind_ned_mps=(-6., 0., 0.)), [('fly', 1, 1., calm), ('fail', 0), ('fly', 3, .1, calm)], 10
    for design, wind, along, down, motor, demand, seconds in (
            (ALTO, (19., 0., -15.), -68., 0., 5, (-183., 0., -4., 0.), 4.5), (HAN, (35., 0., -26.), -34., -30., 1, (-162., 0., 0., 0.), 3.5),
            (KP2C, (21., 0., 5.), 29., -30., 1, (66., 0., 4., 0.), 5.5)):
        yield ('fly', design, dict(altitude=60., wind_ned_mps=wind),
               [('push', 0, along), ('push', 2, down), ('fail', motor), ('fly', seconds, .1, demand)], 10)
    yield 'fly', COMPACT, dict(altitude=60.), [('fly', 1, .1, calm), ('fly', 5, .1, (0., 0., 0., 1500.))], 10


def mission(design):
    """Up, over into forward flight, back and down again."""
    v = design['cruise_mps']
    return [('fly', 8, .1, (0., 0., 2.5, 0.)), ('cruise', True), ('fly', 9 + v/2.25, .1, (0., 0., 0., 0.)), ('fly', 3, .02, (0., 0., .5, 4.)),
            ('cruise', False), ('fly', 9 + v/1.95, .1, (0., 0., 0., 0.)), ('fly', 14, .1, (0., 0., -1.8, 0.))]


def legs(rng, raw):
    top = raw['cruise_mps']
    if rng.random() < .8:
        yield 'fly', rng.uniform(2, 9), .1, (0., 0., rng.choice((1., 2.5, 4)), 0.)
    for _ in range(rng.randrange(1, 6)):
        event = rng.random()
        if event < .12:
            yield 'fail', rng.choice((None, rng.randrange(MOTORS[raw['airframe']]), rng.randrange(MOTORS[raw['airframe']])))
        elif event < .3:
            yield 'wind', rng.choice((tuple(rng.gauss(0, 5) for _ in range(3)), [2, -1, 0], np.array([0., 5., 0.])))
        elif event < .45:
            yield 'cruise', rng.random() < .7
        elif event < .5:
            yield 'push', rng.randrange(3), rng.gauss(0, .5*top)
        speed = rng.choice((0., rng.uniform(0, 1.2)*top, rng.uniform(0, 4)))
        yield ('fly', rng.uniform(1, 12), rng.choice((.02, .1, .1, .033, .25, 2)),
               (speed*rng.uniform(-1, 1), speed*rng.uniform(-1, 1), rng.choice((0., 0, rng.uniform(-3, 3))), rng.choice((0., 0, rng.uniform(-40, 40)))))
    if rng.random() < .5:
        yield 'fly', rng.uniform(3, 20), .1, (0., 0., -1.5, 0.)


@np.errstate(all='ignore')
def run(case):
    from engine.runtime.electric_lab.motion import ElectricFlight, attitude, euler
    from models.packages.electric_lab.design import design
    if case[0] == 'turn':
        turned = [attitude(np.array(q)/math.sqrt(math.fsum(part*part for part in q))) for q in case[1]]
        return turned, [euler(rotation) for rotation in (*turned, *map(np.array, case[2]))]
    if case[0] == 'refused':
        return refused(ElectricFlight, design(case[1]))
    if case[0] == 'starts':
        return [ElectricFlight(design(case[1]), altitude=altitude).observe() for altitude in case[2]]
    _, raw, start, legs, every = case
    flight = ElectricFlight(design(raw), **start)
    answer = [flight.observe(), len(flight.thrust), flight.wind_ned_mps, flight.r]
    for kind, *leg in legs:
        if kind == 'fail':
            flight.lost = leg[0]
        elif kind == 'wind':
            flight.set_wind(leg[0])
            answer.append(flight.wind_ned_mps)
        elif kind == 'cruise':
            flight.set_cruise(leg[0])
        elif kind == 'push':
            flight.velocity[leg[0] % 3] = leg[1]
        else:
            seconds, elapsed, command = leg
            for step in range(max(1, round(seconds/elapsed))):
                seen = flight.step(*command, elapsed)
                if step % every == every - 1:
                    answer.append((seen, flight.thrust.tolist(), flight.induced.tolist(), flight.time, float(flight.brake)))
            answer.append((seen, flight.aborted))
    flight.close()
    return answer


def refused(ElectricFlight, design):
    answer = []
    flight = ElectricFlight(design)
    for elapsed in (-.1, 2.1, NAN, INF, -1e-300, 0, 0., 2, .019, .001):
        try:
            answer.append(flight.step(0., 0., 2., 0., elapsed))
        except ValueError as error:
            answer.append(str(error))
    flight.close()
    try:
        flight.step(0., 0., 2., 0., .1)
    except ValueError as error:
        answer.append(str(error))
    return answer, flight.observe(), ElectricFlight.DT, hasattr(flight, 'live_wind')
