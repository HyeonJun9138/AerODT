"""engine/dynamics/vdt/runtime.py: AerODT's control law flying the plant of the VDT delivery. Every state is compared to the last bit.

The plant of the delivery passes on numbers of numpy, which `sum` adds without the compensation it has for Python's own. The reference gets
them as Python's here, like the C++.
"""
from pathlib import Path
import random
import runpy

HELP = runpy.run_path(str(Path(__file__).resolve().parent / 'vdt_controller_flights.py'))
python_numbers, plain, do = HELP['python_numbers'], HELP['plain'], HELP['do']
COMPARE_INPUTS = False
NAMES, MODES = HELP['NAMES'], HELP['MODES']
SPEED = {'kp2a_v04': 59., 'kp2c_v21': 22.}
RAW = ('prop/rotor1/rpm', 'battery/soc', 'gear/wow', 'aero/Va', 'env/density_kg_m3', 'time', 'prop/rotor9/rpm', 'battery', 'no such', 'force/Fx_aero/x', 'act/tilt_L',
       'power/total', 'aborted', '')


COMMAS = True


def cases(rng, count):
    for name in NAMES:
        for dt in (.01, .005, .0025, .02):
            yield 'flight', name, dict(dt=dt, heading_deg=30., wind_ned_mps=(3., -2., 0.), wind_profile='gust'), 11, 'short'
        yield 'refusals', name
        yield 'flight', name, dict(heading_deg=200., wind_ned_mps=(-2., 3., 0.), wind_profile='veer', home=(35.1, 129.0, 12.)), 12, 'conversion'
    while True:
        name = rng.choice(NAMES)
        wind = rng.uniform(0, .25)*SPEED[name]
        settings = dict(dt=rng.choice((.01, .01, .01, .005)), heading_deg=rng.uniform(-90, 400))
        if rng.random() < .8:
            settings.update(wind_ned_mps=(rng.uniform(-wind, wind), rng.uniform(-wind, wind), rng.uniform(-.5, .5)), wind_profile=rng.choice(('steady', 'gust', 'veer')))
        if rng.random() < .6:
            settings['home'] = rng.uniform(33, 38), rng.uniform(126, 130), rng.uniform(0, 300)
        if rng.random() < .3:
            settings['field'] = rng.choice(('time', 'height')), rng.uniform(-5, 5)
        yield 'flight', name, settings, rng.randrange(1 << 40), rng.choice(('short', 'conversion', 'by hand', 'by hand'))


def run(case):
    kind, *arguments = case
    return python_numbers({'flight': flight, 'refusals': refusals}[kind](*arguments))


def aircraft(name, field=None, **settings):
    from communication.python.vdt_control import VdtSimpleFlight
    from engine.dynamics.vdt.runtime import VdtRuntime

    class Runtime(VdtRuntime):
        def feedback(self):
            return {key: plain(value) for key, value in super().feedback().items()}

    if field:
        settings['wind_field'] = Field(field[1]) if field[0] == 'height' else lambda seconds: (field[1], .1*seconds, 0.)
    return Runtime(name, VdtSimpleFlight, **settings)


class Field:
    """A wind that grows with the height."""

    def __init__(self, north):
        self.north = north

    def __call__(self, seconds):
        return self.north, 0., 0.

    def at_height(self, seconds, height):
        return self.north*min(1., .3 + height/20), .05*seconds, 0.


def flight(name, settings, seed, manner):
    rng = random.Random(seed)
    runtime = aircraft(name, **settings)
    large = name == 'kp2a_v04'
    answers = [runtime.identifier, runtime.model.aircraft, runtime.datum, runtime.dt, sorted(runtime.catalog), looked(runtime)]
    runtime.raw_keys = RAW
    up = [([], 3., 0., 0., 2., 0.)]
    if manner == 'short':
        legs = up + [([('charge', .4)], 2., 1.5, -1., 0., 8.), ([], 5., 0., 0., -1.5, 0.), ([], 2., 0., 0., -.6, 0.), ([('charge', .99999)], 1., 0., 0., 0., 0.)]
    elif manner == 'conversion':
        legs = up + [([('cruise', True)], 34. if large else 18., 0., 0., 0., 0.), ([], 3., 0., 0., 0., 6.), ([('cruise', False)], 30. if large else 14., 0., 0., 0., 0.)]
    else:
        legs = up + by_hand(rng, runtime, SPEED[name])
    try:
        for before, seconds, *command in legs:
            for what, value in before:
                if what == 'charge':
                    runtime.charge_on_deck(value)
                elif what == 'tilt':
                    runtime.controller.manual_tilt = value
                else:
                    do(runtime, what, value)
            share = rng.choice((.2, .2, .04, .1, .0137))
            steps = round(seconds/share)
            every = max(1, round(1./share))
            for step in range(steps):
                state = runtime.step(*command, share)
                if step % every == 0:
                    answers.append(seen(runtime, state))
        return answers + [seen(runtime, state), looked(runtime), runtime.energy_wh if hasattr(runtime, 'energy_wh') else state['vdt']['battery']['energy_wh']]
    finally:
        runtime.close()


def by_hand(rng, runtime, speed):
    legs, cruise, presets = [], False, [None, *runtime.model.profile['tuning_presets']]
    for _ in range(rng.randrange(2, 5)):
        before, command = [], [0., 0., 0., 0.]
        for _ in range(rng.randrange(0, 3)):
            before.append(rng.choice((
                ('handling', rng.choice((None, 'cinema', 'normal', 'sport'))), ('preset', rng.choice(presets)), ('select', ('forward', rng.choice(MODES[:-1]))),
                ('select', ('reverse', rng.choice(MODES))), ('pilot_pedal', rng.choice((None, rng.uniform(-1, 1)))), ('tilt', rng.choice((None, rng.uniform(0, 90)))),
                ('charge', rng.uniform(0, 1.1)), ('wind', ((rng.uniform(-6, 6), rng.uniform(-6, 6), 0.), rng.choice(('steady', 'gust', 'veer')))))))
        if rng.random() < .5:
            cruise = not cruise
            before.append(('cruise', cruise))
        if not cruise and rng.random() < .5:
            command[:2] = rng.uniform(-.15, .15)*speed, rng.uniform(-.15, .15)*speed
        if rng.random() < .4:
            command[2] = rng.uniform(-1, 2)
        if rng.random() < .4:
            command[3] = rng.uniform(-9, 9)
        legs.append((before, rng.uniform(2, 6), *command))
    return legs + [([('cruise', False), ('tilt', None), ('pilot_pedal', None)], 3., 0., 0., -1.5, 0.), ([], 3., 0., 0., -.8, 0.)]


def seen(runtime, state):
    control = runtime.controller
    return [state, control.targets, control.surfaces, control.nacelles.angles[-1], control.blade, control.heading, runtime.tick, runtime.wind]


def looked(runtime):
    """The view of the control law, and what its rotors can give."""
    s = runtime.feedback()
    rotors = [(s['thrust_capacity'](i, axial, 1.2, 7., s['bus_v'], duty), s['rotor_blade'](i, axial, 7.)) for i in range(4) for axial in (0., 12.) for duty in (1., .6)]
    able = s['available_rps'](10., 1.2, 7., s['bus_v']), s['available_rps'](-1., 1.2, 7., s['bus_v'], .5)
    return {name: value for name, value in s.items() if not callable(value)}, rotors, able


def refusals(name):
    answers = []
    for settings in (dict(wind_profile='storm'), dict(wind_ned_mps=(1., 2.)), dict(wind_ned_mps=(1., 2., float('nan'))), dict(dt=.003)):
        try:
            aircraft(name, **settings).close()
            answers.append('accepted')
        except ValueError as error:
            answers.append(str(error))
    runtime = aircraft(name, package='elsewhere', aero_source=None)
    for command in ((float('nan'), 0., 0., 0., .1), (0., 0., 0., 0., 0.), (0., 0., 0., 0., 61.)):
        try:
            runtime.step(*command)
        except ValueError as error:
            answers.append(str(error))
    for change in (lambda: runtime.set_cruise(1), lambda: runtime.change_wind((1., 2.), 'steady'), lambda: runtime.change_wind((1., 2., 3.), 'storm')):
        try:
            change()
        except ValueError as error:
            answers.append(str(error))
    runtime.close()
    runtime.close()
    try:
        runtime.step(0., 0., 0., 0., .1)
    except RuntimeError as error:
        answers.append(str(error))
    return answers
