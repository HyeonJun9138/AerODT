"""engine/simulation/control/simple_flight/electric_design.py: the controller of a drawn aircraft and the mixer of its motors.

The mixer solves for the thrusts with the plain loops of wls_allocation (plain_loops.py), so that every bit can be compared.
"""
import math
from pathlib import Path
import runpy

import numpy as np

COMMAS = True  # the reasons of a refused design were written with a middle dot

HERE = Path(__file__).resolve().parents[1]
DESIGNS = runpy.run_path(str(HERE / 'electric_designs.py'))
runpy.run_path(str(HERE / 'plain_loops.py'))['install']('engine.simulation.control.simple_flight.wls_allocation')
PRESETS = DESIGNS['PRESETS']
ALTO, KITE = (next(preset for preset in PRESETS if preset['name'] == name) for name in ('ALTO 5', 'KITE VT'))
# So light that the wing carries below 5 m/s, and with next to no dynamic pressure.
GLIDER = dict(KITE, mtow_kg=2.5, span_m=4, area_m2=1.5)
MOTH = dict(KITE, mtow_kg=.15, length_m=.5, width_m=.05, span_m=1.5, area_m2=.3, diameter_m=.2, motor_kw=.05, battery_kwh=.02, cruise_mps=5)
NAN, INF = math.nan, math.inf


def cases(rng, count):
    for x in (0., -0., .5, 1., -3., 1e300, NAN, INF, -INF, math.pi, -math.pi, 3*math.pi):
        yield 'words', x, .4
        yield 'words', x, 0.
    for preset in PRESETS:
        yield 'fly', preset, 0., [moment(rng, preset) for _ in range(12)]
        for pull in (0., .5, -.5):  # newton: to the least force backwards the drives stay upright
            still = dict(moment(rng, preset), command=(0., 0., 0., 0.), velocity=(0., 0., 0.), angles=(0., .1, 0.), airspeed=0.,
                         aero=(pull, 0., 0.), tilt=0.)
            yield 'fly', preset, 0., [still]
    for raw in (*PRESETS, GLIDER, MOTH, dict(ALTO, length_m=5, span_m=20)):
        for _ in range(3):
            yield 'fly', raw, 0., held(rng, raw)
    for share in (.62, .65, .68, .75):  # the wing begins to carry, in next to no wind
        yield 'fly', MOTH, 0., held(rng, MOTH, share)
    while True:
        if rng.random() < .1:
            yield 'words', rng.gauss(0, 5), rng.random()
            continue
        raw = rng.choice((*PRESETS, GLIDER, DESIGNS['drawn'](rng), DESIGNS['drawn'](rng), DESIGNS['odd'](rng)))
        steps = held(rng, raw) if rng.random() < .3 else [moment(rng, raw) for _ in range(rng.choice((1, 4, 12)))]
        if rng.random() < .1:
            wild = rng.choice(steps)
            name = rng.choice(('velocity', 'angles', 'command', 'rates', 'load'))
            # No angle is ever infinite: they come from atan2 and asin.
            bad = (NAN,) if name == 'angles' else (NAN, INF, -INF)
            wild[name] = tuple(rng.choice((*bad, value)) for value in wild[name])
        yield 'fly', raw, rng.uniform(-math.pi, math.pi), steps


def moment(rng, raw):
    """What the controller meets in one step: from a hover to twice the cruise speed, level or thrown about."""
    top, spread = raw['cruise_mps'], rng.choice((.02, .2, .6))
    speed = rng.choice((0., rng.uniform(0, 4), rng.uniform(0, 1.6*top), -rng.uniform(0, 5)))
    weight = 9.80665*raw['mtow_kg']
    return dict(dt=rng.choice((.02, .02, .02, .1)),
                command=(rng.uniform(-1, 1.2)*top, rng.gauss(0, 3), rng.gauss(0, 2), rng.choice((0., rng.uniform(-30, 30)))),
                angles=(rng.gauss(0, spread), rng.gauss(0, spread), rng.uniform(-math.pi, math.pi)),
                rates=tuple(rng.gauss(0, spread) for _ in range(3)),
                velocity=(speed*rng.uniform(-1, 1), speed*rng.uniform(-1, 1), rng.gauss(0, 1.5)), airspeed=speed,
                rho=rng.choice((1.225, rng.uniform(.8, 1.4))),
                load=tuple(rng.gauss(0, .03)*weight*raw['span_m'] for _ in range(3)),
                aero=tuple(rng.gauss(0, .2)*weight for _ in range(3)), tilt=rng.choice((0., math.pi/2, rng.uniform(0, 1.57))),
                wind_down=rng.choice((None, 0., rng.gauss(0, 3))),
                share=tuple(rng.choice((0., 1., 1., 1., rng.uniform(.2, 1))) for _ in range(9)))


def held(rng, raw, share=None):
    """One demand for some seconds in a motion that stays the same, so that drives and attitude arrive where they are sent."""
    design = {**DESIGNS['BOOK']['defaults'], **raw}
    weight, wing = 9.80665*design['mtow_kg'], design['area_m2']
    slow = math.sqrt(2*weight/(1.225*wing*1.47*math.cos(math.radians(design['sweep_deg'])))) if wing else design['cruise_mps']  # about to stall
    speed = rng.choice((0., slow*rng.uniform(.55, 1.5), slow*rng.uniform(.9, 1.35), slow*rng.uniform(.9, 1.35)))
    speed = speed if share is None else slow*share
    carried = rng.uniform(0, 1.1)*min(1., (speed/slow)**2)
    step = dict(moment(rng, raw), dt=.1, command=(speed + rng.choice((5., rng.uniform(-8, 8))), 0., rng.choice((0., rng.gauss(0, 3))), 0.),
                angles=(rng.gauss(0, .05), rng.uniform(-.2, .3), 0.), velocity=(speed, 0., rng.gauss(0, 1)), airspeed=speed, rho=1.225,
                aero=(-rng.uniform(0, .15)*weight, 0., -carried*weight))
    return [step, *(dict(step, tilt=None) for _ in range(rng.choice((20, 45))))]


@np.errstate(all='ignore')
def run(case):
    from engine.simulation.control.simple_flight import electric_design as control
    from models.packages.electric_lab.design import design, power_limits, report
    if case[0] == 'words':
        _, x, limit = case
        return control.clip(x, limit), control.wrap(x), control.smooth(x)
    _, raw, heading, steps = case
    d = design(raw)
    r = report(d)
    tuned = control.tune(d, np.array(r['geometry']['inertia']))
    controller = control.DesignController(d, r, heading)
    answer, tilt = [tuned, controller.n], 0.
    top = power_limits(d, r['geometry'], 1.225)['thrust_n']
    for step in steps:
        share = np.array(step.pop('share')[:controller.n])
        given = {name: np.array(step.pop(name)) for name in ('rates', 'velocity', 'load')}
        wind = {} if step['wind_down'] is None else dict(wind_down=step['wind_down'])
        now = tilt if step['tilt'] is None else step['tilt']  # nothing: where the last step has left it
        tilt, goal = controller.steer(step['dt'], step['command'], step['angles'], given['rates'], given['velocity'], step['airspeed'],
                                      step['rho'], given['load'], step['aero'], now, **wind)
        thrust = controller.mix(tilt, goal, top*share)
        answer.append((float(tilt), goal.tolist(), np.asarray(controller.servo_request).tolist(), np.asarray(controller.limits).tolist(),
                       np.asarray(controller.effect).tolist(), thrust.tolist(), float(controller.trim), float(controller.yaw)))
    return answer
