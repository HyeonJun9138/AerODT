"""engine/runtime/vdt_kp2.py: a KP-2 on JSBSim, its winds, its clock and the deck it starts from.

The law and long flights have cases of their own (vdt_controller, vdt_controller_flights). These flights are short, so that many ways to
begin one and to change it on the way fit in: --count 150. The power train of the operator (KFDS) is not installed on this computer: a plant
that adds made-up electrics to JSBSim stands for it, so its cases say what is read, written and refused, not how it flies.
"""
import contextlib
import functools
import math
import os
from pathlib import Path
import shutil
import sys
import tempfile
from unittest import mock

COMPARE_INPUTS = False
os.environ['JSBSIM_DEBUG'] = '0'  # no banner for each flight
NAMES = ('kp2a_v04', 'kp2c_v21')
CRUISE = {'kp2a_v04': 59., 'kp2c_v21': 22.}
READ = ('dt', 'tick', 'control_ticks', 'powertrain', 'identifier', 'reference_shift', 'datum', 'base_wind', 'wind', 'wind_profile', 'raw_keys')
RAW = ('aero/alpha-deg', 'velocities/vtrue-fps', 'position/h-agl-ft', 'gear/wow', 'atmosphere/T-R')
HOLD = (0., 0., 0., 0.)


COMMAS = True


def cases(rng, count):
    for name in NAMES:  # first, so that some flights are among the few cases that are recorded
        yield from beginnings(name)
    yield from clocks()
    yield from winds()
    for name in NAMES:
        yield from ways(name)
    yield from original_plant()
    while True:
        yield rng.choice((made_up_function, made_up_function, made_up_flight))(rng)


def run(case):
    kind, *arguments = case
    return function(*arguments) if kind == 'function' else flight(*arguments)


def function(name, *arguments):
    from engine.runtime import vdt_kp2
    answer = getattr(vdt_kp2, name)(*arguments)
    return answer, name == 'wind_at' and answer is arguments[0]


# ---- a flight ------------------------------------------------------------------------------------------------------------

def flight(name, settings, steps):
    from communication.python.vdt_control import VdtSimpleFlight
    from engine.runtime.vdt_kp2 import Kp2Runtime
    settings = dict(settings)
    fields = [made_field(settings.pop('wind_field', None))]
    with tempfile.TemporaryDirectory() as folder:
        if 'package' in settings:
            settings['package'] = changed_package(Path(folder), name, settings['package'])
        if 'original_fdm' in settings:
            settings['original_fdm'] = functools.partial(plant_with_electrics, settings['original_fdm'])
        with mock.patch.dict(sys.modules, jsbsim=None) if settings.pop('without_jsbsim', False) else contextlib.nullcontext():
            runtime = Kp2Runtime(name, VdtSimpleFlight, wind_field=fields[0], **settings)
        try:
            told = [look(runtime, fields), sorted(runtime.catalog), told_by(runtime.feedback())]
            for what, *arguments in steps:
                try:
                    told.append(take(runtime, fields, what, *arguments))
                except (ValueError, RuntimeError) as problem:
                    told.append((type(problem).__name__, str(problem)))
            return told + [look(runtime, fields), runtime.observe()]
        finally:
            runtime.close()
            assert runtime.fdm is None and runtime.battery is None and runtime.drives == []


def take(runtime, fields, what, *arguments):
    if what in ('step', 'observe', 'observe_native', 'charge_on_deck', 'set_cruise', 'update_wind'):
        return getattr(runtime, what)(*arguments)
    if what == 'steps':
        times, *arguments = arguments
        for _ in range(times):
            state = runtime.step(*arguments)
        return state
    if what == 'look':
        return look(runtime, fields)
    if what == 'feedback':
        return told_by(runtime.feedback())
    if what == 'wind':
        base, profile, *field = arguments
        field = made_field(*field) if field else None
        runtime.change_wind(base, profile, *([field] if field else []))
        fields.append(field)
        return look(runtime, fields)
    if what in ('base_wind', 'raw_keys'):
        setattr(runtime, what, *arguments)
    elif what == 'soc':
        runtime.battery.soc, = arguments
    elif what == 'enabled':
        runtime.battery.enabled, = arguments
    elif what == 'law':
        setattr(runtime.controller, *arguments)
    elif what == 'preset':
        name = list(runtime.model.profile['tuning_presets'])[0]
        runtime.controller.apply_tuning(name, runtime.model.profile['tuning_presets'][name])
    elif what == 'plant':
        for name, value in arguments[0].items():
            runtime.fdm[name] = value
    elif what == 'run':
        return bool(getattr(runtime.fdm, *arguments)())
    elif what == 'deck':
        from engine.runtime.vdt_deck import DeckFrame
        runtime.deck_frame = DeckFrame(*arguments) if arguments[0] else None
    elif what == 'taxi':
        line, heading, seconds = arguments
        runtime.deck_frame.drive(line, heading, 2.)
        for _ in range(round(seconds/.1)):
            runtime.deck_frame.advance(.1, 1., 0.)
        return runtime.observe()
    elif what == 'depart':
        runtime.depart_deck()
    else:
        raise AssertionError(what)
    return look(runtime, fields)


def look(runtime, fields):
    field = fields[-1]
    return ([getattr(runtime, name) for name in READ], runtime.wind_field is field, runtime.local_field is None, runtime.deck_frame is None,
            runtime.battery.soc, runtime.controller.cruise, runtime.controller.targets, runtime.controller.track_wind,
            [drive.imax for drive in runtime.drives])


def told_by(feedback):
    return {key: value(3., 1.2, 5., 700., .9) if callable(value) else value for key, value in feedback.items()}


# ---- its air, its files and its plant ------------------------------------------------------------------------------------

class Layered:
    """Air that says more than its speed high up."""
    def __init__(self, speed):
        self.speed = speed

    def __call__(self, seconds):
        raise AssertionError('the height is known')

    def at_height(self, seconds, height):
        return self.speed*math.sin(seconds), height*.01, -.1


def made_field(given):
    if given is None:
        return None
    kind, *arguments = given
    if kind == 'turbulence':
        from solutions.aam.aircraft_analysis.vehicle_twin.wind_field import TurbulentWind
        return TurbulentWind(*arguments)
    return Layered(*arguments) if kind == 'layered' else lambda seconds: [arguments[0]*math.cos(seconds), 2, 0.]


def changed_package(folder, name, changes):
    from models.vdt_kp2 import PACKAGE
    target = folder / 'package'
    for part in ('aircraft', 'engine', 'systems'):
        if (PACKAGE / part).is_dir():
            shutil.copytree(PACKAGE / part, target / part)
    path = target / 'aircraft' / name / f'{name}.xml'
    text = path.read_text(encoding='utf-8')
    for old, new in changes:
        assert old in text, old
        text = text.replace(old, new, 1)
    path.write_text(text, encoding='utf-8')
    return target


def plant_with_electrics(settings, package):
    """JSBSim with the names the operator's build adds. `settings`: numbers in the place of what JSBSim says, names that are missing in the
    catalogue, and the call of load_model, run_ic or run that fails."""
    from jsbsim import FGFDMExec
    settings = dict(settings)
    shown, missing, fails = settings.get('shown', {}), settings.get('missing', ()), dict(settings.get('fails', {}))

    class Plant:
        def __init__(self):
            self.inner = FGFDMExec(package)
            self.calls = dict.fromkeys(('load_model', 'run_ic', 'run'), 0)

        def __getitem__(self, name):
            if name in shown:
                return shown[name]
            if name.startswith(('propulsion/battery/', 'propulsion/motor', 'propulsion/inverter')):
                return electrics(self.inner, name)
            return self.inner[name]

        def __setitem__(self, name, value):
            self.inner[name] = value

        def __getattr__(self, name):
            return getattr(self.inner, name)

        def counted(self, name, *arguments):
            self.calls[name] += 1
            return getattr(self.inner, name)(*arguments) and self.calls[name] != fails.get(name)

        def load_model(self, *arguments):
            return self.counted('load_model', *arguments)

        def run_ic(self):
            return self.counted('run_ic')

        def run(self):
            return self.counted('run')

        def get_property_catalog(self):
            added = [f'propulsion/inverter{suffix}/{signal} (R)' for suffix in ('', '[1]', '[2]', '[3]')
                     for signal in ('duty', 'voltage-loss', 'voltage-input', 'PWM')]
            return [line for line in self.inner.get_property_catalog() if not any(part in line for part in missing)] + added

    return Plant()


def electrics(inner, name):
    base = {'voltage': 700., 'soc': .8, 'power-out': 5e4, 'duty': .4}.get(name.rsplit('/', 1)[-1], 12.)
    return base + 1e-3*inner['propulsion/engine/propeller-rpm'] if name.endswith(('voltage', 'power-out')) else base


# ---- cases that are always there -----------------------------------------------------------------------------------------

def clocks():
    for dt in (.02, .01, .005, .004, .001, .0005, .02/3, .0066, .003, .04, .021, 0., -.004, math.nan, math.inf, 1e-9, .02*(1 + 1e-11), .02/(3 + 9e-11), .02/(3 + 2e-10),
               1):
        yield 'function', 'ticks_per_control', dt
    for dt, rest, elapsed in ((.004, 0., .02), (.004, .003, .001), (.004, .0039999999999, 0.), (.001, 0., 60.), (.004, 0., .0039999999999999), (.004, 0., .003999999),
                              (.004, 0., -.01), (.004, 0., -1e-13), (.004, 0., 0), (.01, .005, .1), (0., 0., 1.), (.004, math.nan, 1.), (.004, .1, 1)):
        yield 'function', 'physics_steps', dt, rest, elapsed


def winds():
    base = (4., -3., .5)
    for profile in ('steady', 'gust', 'veer', 'other'):
        for seconds in (0., 3.9, 4., math.nextafter(4., 5.), 5., 6., 8., 10., 12., 14., 16., 16.1, 20., 28., 30., 34., 38., 52., 54., 76., 1e6, -1.):
            yield 'function', 'wind_at', base, profile, seconds
    yield 'function', 'wind_at', (3, 0, 0), 'gust', 9.
    yield 'function', 'wind_at', (0., 0., 0.), 'veer', 9.
    for altitude in (0., 30., 5000., -100.):
        for latitude in (0., .65, -.65, 1.2, math.pi/2, -math.pi/2):
            yield 'function', 'gps_latitude', latitude, altitude


def beginnings(name):
    hover = [('step', 0., 0., 1.5, 0., 2.), ('observe',), ('look',)]
    for settings in (
            {'wind_profile': 'calm'}, {'wind_ned_mps': (1., 2.)}, {'wind_ned_mps': (1., math.nan, 0.)}, {'aero_setup': 'other'}, {'without_jsbsim': True},
            {'wind_profile': 'calm', 'wind_ned_mps': (1.,)}, {'wind_ned_mps': (1., math.inf, 0.), 'wind_field': ('plain', 1.)}):
        yield 'flight', name, settings, []
    yield 'flight', 'kp2z', {}, []
    yield 'flight', name, {'heading_deg': 211.5, 'home': (-33.9, -151.2, 45.), 'aero_setup': 'source', 'wind_ned_mps': (3, -2, 0)}, hover
    yield 'flight', name, {'home': (37.5, 179.99999999, 12.), 'wind_ned_mps': (6., 8., 0.)}, [*hover, ('steps', 20, 0., 3., 1., 0., .2)]
    yield 'flight', name, {'aero_source': name}, hover
    yield 'flight', name, {'aero_source': 'somebody'}, hover
    yield 'flight', name, {'package': ()}, hover
    yield 'flight', name, {'package': (), 'aero_source': name}, hover
    yield 'flight', name, {'wind_field': ('plain', 3.), 'wind_profile': 'my air', 'wind_ned_mps': (1., 0., 0.)}, hover
    yield 'flight', name, {'wind_field': ('layered', 3.), 'wind_profile': 'steady'}, hover
    yield 'flight', name, {'wind_field': ('turbulence', (4., 2., 0.), 'severe', 7), 'wind_profile': 'turbulence', 'wind_ned_mps': (4., 2., 0.)}, [
        ('step', 0., 0., 2., 0., 9.), *(('step', 0., 0., 1., 0., .5) for _ in range(12))]


def ways(name):
    yield 'flight', name, {}, [
        ('step', math.nan, 0., 0., 0., .1), ('step', 0., 0., 0., math.inf, .1), ('step', *HOLD, 0.), ('step', *HOLD, 60.1), ('step', *HOLD, -1.), ('step', *HOLD, math.nan),
        ('set_cruise', 1), ('set_cruise', None), ('wind', (1., 2.), 'steady'), ('wind', (1., 2., math.inf), 'steady'), ('wind', (1., 2., 0.), 'storm'),
        ('step', *HOLD, .001), ('look',), ('step', *HOLD, .001), ('step', *HOLD, .001), ('step', *HOLD, .001), ('look',), ('step', 0, 0, 1, 0, .03), ('look',),
        ('step', *HOLD, .02), ('set_cruise', True), ('observe',), ('set_cruise', False), ('law', 'manual_tilt', 20.), ('step', 0., 0., 1., 0., .3), ('set_cruise', False), ('look',), ('step', *HOLD, 60.)]
    yield 'flight', name, {'wind_ned_mps': (2., 1., 0.), 'wind_profile': 'gust'}, [
        ('step', 0., 0., 2., 0., 5.), ('feedback',), ('wind', (3., -2., .1), 'veer'), ('steps', 40, 0., 0., .5, 4., .2), ('update_wind', 3.), ('look',), ('base_wind', (0., 1., 0.)),
        ('look',), ('step', *HOLD, 1.), ('wind', (1, 0, 0), 'steady'), ('update_wind', 3.), ('step', *HOLD, .5), ('wind', (1., 0., 0.), 'air', ('layered', 2.)), ('update_wind', 7.),
        ('step', *HOLD, .5), ('wind', (1., 0., 0.), 'air', ('plain', 2.)), ('update_wind', 7.), ('look',), ('step', *HOLD, .5)]
    yield 'flight', name, {}, [
        ('raw_keys', RAW), ('step', *HOLD, .1), ('observe',), ('raw_keys', ()), ('observe',),
        ('soc', .4), ('look',), ('charge_on_deck', .3), ('look',), ('charge_on_deck', .6), ('look',), ('charge_on_deck', 1.7), ('look',), ('observe',), ('soc', .02), ('steps', 10, 0., 0., 2., 0., .2),
        ('enabled', False), ('steps', 5, 0., 0., 1., 0., .1), ('soc', 0.), ('steps', 5, 0., 0., 1., 0., .1)]
    # Somebody moves the aircraft and the plant without the runtime: what it reports is asked anew every time.
    yield 'flight', name, {'heading_deg': 30.}, [
        ('step', 0., 0., 2., 0., 1.), ('plant', {'ic/h-agl-ft': 900., 'ic/vc-kts': 40., 'ic/psi-true-deg': 271., 'ic/phi-deg': 12.}), ('run', 'run_ic'), ('observe',),
        ('plant', {'fcs/aileron-cmd-norm': .4, 'fcs/left-ruddervator-cmd-norm': -.7, 'fcs/right-ruddervator-cmd-norm': 1.5}), ('run', 'run'), ('observe',),
        ('feedback',), ('step', *HOLD, .2), ('plant', {'atmosphere/delta-T': 20., 'atmosphere/P-sl-psf': 2000.}), ('steps', 5, *HOLD, .1)]
    speed = CRUISE[name]
    yield 'flight', name, {'wind_ned_mps': (0., .1*speed, 0.)}, [
        ('step', 0., 0., 2.5, 0., 6.), ('steps', 3, 0., 0., 1., 0., 1.), ('set_cruise', True), *(('step', 0., 0., 0., 0., 3.) for _ in range(9 if speed < 30 else 16)), ('step', 0., 0., 0., 5., 3.),
        ('law', 'manual_tilt', 45.), ('step', *HOLD, 2.), ('set_cruise', False), *(('step', 0., 0., -.5, 0., 3.) for _ in range(6))]
    yield 'flight', name, {}, [('step', 0., 0., 2., 0., 3.), *(('step', 0., 0., -1., 0., 1.) for _ in range(8)), ('step', *HOLD, 2.)]
    # The deck: standing, driving, away from it, and down again.
    stand, scales = (120., -40., 77.), (111000., 88000.)
    yield 'flight', name, {'heading_deg': 10., 'wind_ned_mps': (3., 1., .2), 'wind_profile': 'gust'}, [
        ('deck', stand, scales), ('observe',), ('observe_native',), ('look',), ('step', *HOLD, .4), ('wind', (2., 2., 0.), 'veer'), ('step', *HOLD, .4),
        ('taxi', [(120., -40.), (128., -40.), (140., -30.)], 0., 3.), ('look',), ('depart',), ('step', 0., 0., 2., 0., 5.), ('observe_native',), ('wind', (1., -2., 0.), 'steady'),
        ('step', 1., 1., 0., 3., 2.), ('step', 0., 0., -1., 0., 4.), ('deck', None), ('observe',)]
    yield 'flight', name, {'wind_ned_mps': (3., 1., .2)}, [('deck', stand, scales), ('law', 'track_wind', (1., 1.)), ('depart',), ('step', 0., 0., 2., 0., 2.), ('preset',), ('step', *HOLD, 1.)]


def original_plant():
    """The operator's power train in name only."""
    lift = [('step', 0., 0., 1., 0., .3), ('look',), ('charge_on_deck', .9), ('raw_keys', ('gear/wow', 'propulsion/battery/soc')), ('step', *HOLD, .0005), ('step', *HOLD, .2)]
    for name in NAMES:
        yield 'flight', name, {'original_fdm': {}}, lift
        for settings in ({'fails': {'load_model': 1}}, {'fails': {'run_ic': 1}}, {'fails': {'run': 1600}}, {'missing': ('disk2/magnitude',)},
                         {'shown': {'gear/unit[1]/compression-ft': 0., 'gear/unit[2]/compression-ft': 1e-5/.3048}},
                         {'shown': {'propulsion/battery/voltage': 0.}}, {'shown': {'aero/alpha-deg': math.nan, 'aero/beta-deg': math.inf}}):
            yield 'flight', name, {'original_fdm': settings}, lift + [('raw_keys', ('aero/alpha-deg', 'aero/beta-deg')), ('observe',)]
    # The angles at which the phase of a flight changes its name, and their neighbours.
    for angle in (0., 3., math.nextafter(3., 0.), math.nextafter(3., 9.), 89., math.nextafter(89., 0.), math.nextafter(89., 99.), 90.):
        shown = dict.fromkeys(('propulsion/engine/pitch-angle-rad', 'propulsion/engine[2]/pitch-angle-rad'), math.radians(angle))
        yield 'flight', NAMES[1], {'original_fdm': {'shown': shown}}, [('observe',), ('set_cruise', True), ('observe',), ('step', *HOLD, .02)]
    for name, wrong in (('position/h-agl-ft', math.nan), ('attitude/phi-rad', math.nan), ('position/lat-geod-deg', math.nan)):
        yield 'flight', NAMES[0], {'original_fdm': {'shown': {name: wrong}}, 'aero_setup': 'source'}, [('observe',)]


# ---- made-up ones --------------------------------------------------------------------------------------------------------

def made_up_function(rng):
    return rng.choice((
        ('function', 'ticks_per_control', rng.choice((.02/rng.randrange(1, 60), rng.uniform(.0001, .03)))),
        ('function', 'physics_steps', rng.choice((.004, .001, .01)), rng.uniform(0, .004), rng.choice((rng.uniform(0, 3), rng.randrange(1, 900)*.004))),
        ('function', 'wind_at', tuple(rng.uniform(-9, 9) for _ in range(3)), rng.choice(('gust', 'veer', 'steady')), rng.uniform(0, 200)),
        ('function', 'gps_latitude', rng.uniform(-1.57, 1.57), rng.uniform(-50, 4000))))


def made_up_flight(rng):
    name = rng.choice(NAMES)
    wind = .25*CRUISE[name]
    blow = lambda: (rng.uniform(-wind, wind), rng.uniform(-wind, wind), rng.uniform(-.5, .5))
    field = rng.choice((None, None, ('plain', rng.uniform(0, 4)), ('layered', rng.uniform(0, 4)), ('turbulence', blow(), rng.choice(('light', 'severe')), rng.randrange(99))))
    settings = {'heading_deg': rng.uniform(-180, 360), 'home': (rng.uniform(-60, 60), rng.uniform(-180, 180), rng.uniform(0, 300)), 'wind_ned_mps': blow(),
                'wind_profile': rng.choice(('steady', 'gust', 'veer')), 'wind_field': field}
    if rng.random() < .2:
        settings['aero_setup'] = 'source'
    steps = [('deck', (rng.uniform(-99, 99), rng.uniform(-99, 99), rng.uniform(0, 360)), (111000., 88000.)), ('step', *HOLD, .3), ('depart',)] if rng.random() < .3 else []
    steps.append(('step', 0., 0., rng.uniform(.5, 2.5), 0., rng.uniform(2, 6)))
    for _ in range(rng.randrange(3, 9)):
        steps.append(rng.choice((
            ('set_cruise', rng.random() < .6), ('wind', blow(), rng.choice(('steady', 'gust', 'veer'))), ('wind', blow(), 'air', ('plain', rng.uniform(0, 4))),
            ('law', 'manual_tilt', rng.uniform(0, 90)), ('soc', rng.uniform(.01, 1)), ('charge_on_deck', rng.random()), ('feedback',), ('observe_native',), ('raw_keys', RAW[:rng.randrange(6)]))))
        steps.append(('step', rng.uniform(-3, 3), rng.uniform(-3, 3), rng.uniform(-1, 1.5), rng.choice((0., rng.uniform(-8, 8))), rng.choice((.2, rng.uniform(.001, 5)))))
    return 'flight', name, settings, steps
