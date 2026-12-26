"""engine/simulation/control/simple_flight/vdt_controller.py on the plants it was written for: flights by hand and whole missions on
JSBSim, and flights on the plant of the VDT delivery. One different bit in a step grows until the end of the flight.

A flight takes seconds, so ask for few: --count 40.
"""
import functools
import math
import os
from pathlib import Path
import random

COMPARE_INPUTS = False
os.environ['JSBSIM_DEBUG'] = '0'  # no banner for each flight
NAMES = ('kp2a_v04', 'kp2c_v21')
MODES = ('auto', 'nacelle', 'pitch', 'attitude', 'climb', 'path', 'staged', 'short_stop')


def cases(rng, count):
    for name in NAMES:
        for mode in MODES:
            yield 'there and back', name, 'jsbsim', mode
    yield 'mission', 'kp2c_v21', 'python', None, {'speed_mps': 3, 'from_deg': 270, 'kind': 'turbulence', 'intensity': 'moderate', 'seed': 5}, 20000
    for name in NAMES:
        yield 'there and back', name, 'vdt', 'auto'
        yield 'by hand', name, 'vdt', 11
        yield 'as it comes', name
    yield 'mission', 'kp2a_v04', 'python', None, {'speed_mps': 7, 'from_deg': 200, 'kind': 'veer'}, 20000
    yield 'mission', 'kp2c_v21', 'vdt_dynamic', None, {'speed_mps': 5, 'from_deg': 20, 'kind': 'gust'}, 1200
    while True:
        plant = 'vdt' if rng.random() < .12 else 'jsbsim'
        yield 'by hand', rng.choice(NAMES), plant, rng.randrange(1 << 40)


def run(case):
    kind, *arguments = case
    from engine.dynamics.vdt import runtime as delivered
    from engine.runtime import vdt_kp2 as packaged
    from engine.simulation.control.simple_flight import vdt_controller
    packaged.Kp2Controller = delivered.Kp2Controller = vdt_controller.Kp2Controller  # mutate.py exchanges the module only
    return python_numbers({'there and back': there_and_back, 'by hand': by_hand, 'as it comes': as_it_comes, 'mission': mission}[kind](*arguments))


def python_numbers(value):
    """An answer without numpy's numbers. The delivered plant passes some on that C++ code between it and the answer makes Python's."""
    if isinstance(value, dict):
        return {name: python_numbers(item) for name, item in value.items()}
    if isinstance(value, (list, tuple)):
        return type(value)(map(python_numbers, value))
    return value.item() if hasattr(value, 'item') else value


def plain(value):
    """numpy's numbers as Python's own: `sum` adds the ones with, the others without compensation."""
    if isinstance(value, tuple):
        return tuple(map(plain, value))
    return value.item() if hasattr(value, 'item') else value


def aircraft(name, plant, numbers=plain, **settings):
    from communication.python.vdt_control import VdtSimpleFlight
    if plant == 'jsbsim':
        from engine.runtime.vdt_kp2 import Kp2Runtime
        return Kp2Runtime(name, VdtSimpleFlight, **settings)
    from engine.dynamics.vdt.runtime import VdtRuntime
    runtime = VdtRuntime(name, VdtSimpleFlight, **settings)
    measured = runtime.feedback
    runtime.feedback = lambda: {key: numbers(value) for key, value in measured().items()}
    return runtime


def seen(runtime, state):
    control = runtime.controller
    return [state, control.targets, control.surfaces, control.nacelles.angles[-1], control.nacelles.rates[-1], control.blade, control.heading,
            control.transition.snapshot()]


def flown(runtime, legs, every=5):
    """Legs of (seconds, north, east, climb, turn), each after what is to be done first."""
    answers = []
    try:
        for before, seconds, *command in legs:
            for name, value in before:
                do(runtime, name, value)
            for step in range(round(seconds/.2)):
                state = runtime.step(*command, .2)
                if step % every == 0:
                    answers.append(seen(runtime, state))
        return answers + [seen(runtime, state)]
    finally:
        runtime.close()


def do(runtime, name, value):
    control = runtime.controller
    if name == 'cruise':
        runtime.set_cruise(value)
    elif name == 'select':
        control.transition.select(*value)
    elif name == 'preset':
        control.apply_tuning(value, runtime.model.profile['tuning_presets'].get(value))
    elif name == 'handling':
        control.handling_mode, control.transition.handling = value, value or 'normal'
    elif name == 'wind':
        runtime.change_wind(*value)
    else:
        setattr(control, name, value)


def there_and_back(name, plant, mode):
    quick = name == 'kp2c_v21'
    forward = 'auto' if mode == 'short_stop' else mode
    return flown(aircraft(name, plant, heading_deg=30., wind_ned_mps=(3., -2., 0.), wind_profile='gust'), [
        ([('select', ('forward', forward)), ('select', ('reverse', mode))], 10., 0., 0., 2., 0.),
        ([('cruise', True)], 18. if quick else 34., 0., 0., 0., 0.), ([], 4., 0., 0., 0., 6.), ([('cruise', False)], 20. if quick else 40., 0., 0., 0., 0.),
        ([], 8., 0., 0., -1.5, 0.)])


def by_hand(name, plant, seed):
    """What a pilot may do: every mode, pedals, a tilt of his own, a preset, and down again, in wind."""
    rng = random.Random(seed)
    speed = {'kp2a_v04': 59., 'kp2c_v21': 22.}[name]
    wind = rng.uniform(0, .3)*speed
    runtime = aircraft(name, plant, heading_deg=rng.uniform(0, 360), wind_profile=rng.choice(('steady', 'gust', 'veer')),
                       wind_ned_mps=(rng.uniform(-wind, wind), rng.uniform(-wind, wind), rng.uniform(-.5, .5)))
    legs, cruise = [([], rng.uniform(4, 9), 0., 0., rng.uniform(1, 2.5), 0.)], False
    presets = [None, *runtime.model.profile['tuning_presets']]
    for _ in range(rng.randrange(3, 7)):
        before, command = [], [0., 0., 0., 0.]
        for _ in range(rng.randrange(0, 3)):
            before.append(rng.choice((
                ('handling', rng.choice((None, 'cinema', 'normal', 'sport'))), ('preset', rng.choice(presets)), ('select', ('forward', rng.choice(MODES[:-1]))),
                ('select', ('reverse', rng.choice(MODES))), ('pilot_pedal', rng.choice((None, rng.uniform(-1, 1)))), ('manual_tilt', rng.choice((None, rng.uniform(0, 90)))),
                ('wind_tilt_deg', rng.uniform(0, 14)), ('route_speed_limit_mps', rng.choice((None, .9*speed))), ('track_wind', None),
                ('wind', ((rng.uniform(-wind, wind), rng.uniform(-wind, wind), 0.), rng.choice(('steady', 'gust')))))))
        if rng.random() < .6:
            cruise = not cruise
            before.append(('cruise', cruise))
        if not cruise and rng.random() < .5:
            command[:2] = rng.uniform(-.15, .15)*speed, rng.uniform(-.15, .15)*speed
        if rng.random() < .4:
            command[2] = rng.uniform(-1, 2)
        if rng.random() < .4:
            command[3] = rng.uniform(-9, 9)
        legs.append((before, rng.uniform(3, 14 if plant == 'jsbsim' else 5), *command))
    legs += [([('cruise', False), ('manual_tilt', None), ('pilot_pedal', None)], 12. if plant == 'jsbsim' else 3., 0., 0., -1.5, 0.), ([], 8. if plant == 'jsbsim' else 2., 0., 0., -.6, 0.)]
    return flown(runtime, legs)


def as_it_comes(name):
    """The VDT plant's feedback holds numpy's numbers. The reference then adds some sums without compensation: only the residual may show it."""
    answers = flown(aircraft(name, 'vdt', lambda value: value, heading_deg=200., wind_ned_mps=(-2., 3., 0.), wind_profile='veer'), [
        ([], 5., 0., 0., 2., 0.), ([], 4., 2., 1., 0., 5.), ([('cruise', True)], 12., 0., 0., 0., 0.), ([('cruise', False)], 12., 0., 0., 0., 0.)])
    for state, *_ in answers:
        assert state['vdt']['control'].pop('residual') >= 0.
    return [plain(tuple(answer[1:])) for answer in answers], [state for state, *_ in answers]


# ---- missions, as VehicleTwin flies them

@functools.lru_cache(maxsize=1)
def catalog():
    from solutions.aam.aircraft_analysis.vehicle_twin.flights import twin_catalog
    return twin_catalog(Path.cwd(), Path('no workspace'))  # the shipped vertiports only


def mission(name, powertrain, plan, wind, steps):
    from models.vdt_kp2 import PACKAGE, PROFILES, TRANSITION_MODES
    from solutions.aam.aircraft_analysis.vehicle_twin.flight_profile import check_plan
    from solutions.aam.aircraft_analysis.vehicle_twin.flights import make_flight
    from solutions.aam.aircraft_analysis.vehicle_twin.wind_field import check_wind
    model = next(item for item in catalog()['models'] if item['id'] == name)
    flight = make_flight(catalog()['site'], model, PACKAGE, wind=check_wind(wind), plan=check_plan(PROFILES[name], TRANSITION_MODES, plan), powertrain=powertrain)
    if powertrain == 'vdt_dynamic':
        measured = flight.runtime.feedback
        flight.runtime.feedback = lambda: {key: plain(value) for key, value in measured().items()}
    answers = []
    try:
        flight.step(.04)
        flight.action('takeoff')
        for step in range(steps):
            state = flight.step(.04)
            stage = state['mission']['test_phase']
            if step % 50 == 0 or stage in ('complete', 'failed'):
                answers.append(state)
            if stage in ('complete', 'failed'):
                break
        return len(answers), math.fsum(flight.runtime.controller.targets), answers
    finally:
        flight.close()
