"""Whole VoloCity flights: the runtime and its controller on the plant, as DroneSim flies it.

The reference runs with plain loops in place of BLAS (plain_loops.py). Short flights with everything a caller may do are in
multirotor_runtime.py.
"""
import os
from pathlib import Path
import runpy

import numpy as np

LOOPS = runpy.run_path(str(Path(__file__).resolve().parents[1] / 'plain_loops.py'))
LOOPS['install'](
    'engine.dynamics.multirotor.airframe', 'engine.dynamics.multirotor.plant', 'engine.dynamics.multirotor.runtime',
    'engine.simulation.control.simple_flight.multirotor_controller', 'engine.simulation.control.simple_flight.wls_allocation')


def python_numbers(value):
    """The answer without numpy's numbers: a reading of the inertial sensor had some, now every number is Python's."""
    if isinstance(value, dict):
        return {name: python_numbers(item) for name, item in value.items()}
    if isinstance(value, (list, tuple)):
        return type(value)(map(python_numbers, value))
    return value.item() if isinstance(value, np.generic) else value


def _legs(rng):
    yield rng.uniform(6, 14), (0., 0., rng.choice((2.5, 3., 4.)), 0.)
    for _ in range(rng.randrange(2, 7)):
        if rng.random() < .25:
            yield 'fail', rng.sample(range(18), rng.choice((0, 1, 1, 2))), rng.random() < .4
        elif rng.random() < .2:
            yield 'wind', tuple(rng.gauss(0, 5) for _ in range(3)), rng.choice(('steady', 'gust', 'veer'))
        speed = rng.choice((0., rng.uniform(0, 28)))
        yield rng.uniform(2, 12), (speed*rng.uniform(-1, 1), speed*rng.uniform(-1, 1), rng.choice((0., 0., rng.uniform(-2, 2.5))),
                                   rng.choice((0., 0., rng.uniform(-20, 20))))
    yield rng.uniform(5, 20), (0., 0., -2., 0.)


def cases(rng, count):
    if os.environ.get('PARITY_REAL') == 'off':
        return
    while True:
        start = dict(heading_deg=rng.uniform(-180, 180), wind_ned_mps=(rng.gauss(0, 5), rng.gauss(0, 5), rng.choice((0., rng.gauss(0, 1)))),
                     wind_profile=rng.choice(('steady', 'gust', 'veer')))
        if rng.random() < .4:
            start['mass_kg'] = rng.uniform(720, 1000)
        if rng.random() < .5:
            start['altitude_m'] = rng.choice((0., 50., rng.uniform(.1, 5)))
        yield start, rng.choice((.04, .1, .02, .033)), list(_legs(rng))


def run(case):
    from engine.dynamics.multirotor.runtime import MultirotorRuntime
    start, every, legs = case
    runtime = MultirotorRuntime('volocity', **start)
    answer = [runtime.observe(), runtime.model_info()]
    for index, leg in enumerate(legs):
        if leg[0] == 'fail':
            answer.append(runtime.set_failed_rotors(leg[1], seized=leg[2]))
        elif leg[0] == 'wind':
            runtime.change_wind(*leg[1:])
        else:
            seconds, command = leg
            for step in range(int(seconds/every)):
                if index == 1 and step < 5:
                    answer.append(runtime.step_camera_imu(command, every))
                else:
                    seen = runtime.step(*command, every)
                if step % 10 == 9:
                    answer.append(seen if step % 50 == 49 else [seen[name] for name in ('north_m', 'east_m', 'altitude_m', 'roll_deg',
                                                                                         'pitch_deg', 'heading_deg', 'battery_pct')])
    runtime.close()
    return python_numbers(answer)
