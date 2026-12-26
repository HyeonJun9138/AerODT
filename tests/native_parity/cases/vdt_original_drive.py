"""engine/simulation/vdt_original_drive.py: the governor and the readouts for the plant that runs the electrics itself.

That plant (the DTHub binary, KFDS) cannot be installed on this computer. A made-up table of its properties stands for it, so these cases
say what is read from it and what is done with it, not how it flies.
"""
import importlib.util
import math
from pathlib import Path

_spec = importlib.util.spec_from_file_location('vdt_electric_cases', Path(__file__).with_name('vdt_electric.py'))
parts = importlib.util.module_from_spec(_spec)  # the same aircraft with other parts
_spec.loader.exec_module(parts)

COMPARE_INPUTS = False
BATTERY = ('voltage', 'soc', 'power-out', 'voltage-cell', 'voltage-oc', 'current', 'current-cell', 'voltage-module', 'voltage-pack', 'power-loss',
           'power-elec', 'efficiency')
MOTOR = ('current', 'voltage', 'V_emf', 'torque', 'power-elec', 'power-mech')
INVERTER = ('duty', 'voltage-loss', 'current', 'PWM')
DRIVE_NUMBERS = (*parts.DRIVE_NUMBERS, 'inverter', 'is_esc')


def cases(rng, count):
    for _ in range(60):  # ahead of the slow edges, because the kept record is only as long as a second and a half
        yield rng.choice((battery, drive, drive, drive))(rng, [(name, ()) for name in parts.AIRCRAFT])
    yield from edges()
    fleet = [(parts.AIRCRAFT[0], ()), (parts.AIRCRAFT[1], ()), *(changed_aircraft(rng) for _ in range(max(4, min(40, count // 60))))]
    while True:
        yield rng.choice((battery, drive, drive, drive))(rng, fleet)


def run(case):
    from engine.simulation import vdt_original_drive
    kind, *arguments = case
    return (run_battery if kind == 'battery' else run_drive)(vdt_original_drive, *arguments)


def run_battery(vdt_original_drive, plant, steps):
    plant = dict(plant)
    battery = vdt_original_drive.OriginalBattery(plant)
    told = [battery.telemetry()]
    for name, *arguments in steps:
        if name == 'plant':
            plant.update(*arguments)
        else:
            told.append(parts.answer(getattr(battery, name), *arguments))
            told.append((battery.voltage, battery.soc, battery.enabled))
    return told


def run_drive(vdt_original_drive, identifier, changes, index, plant, steps):
    plant = dict(plant)
    drive = vdt_original_drive.OriginalDrive(parts.aircraft(identifier, changes), plant, index)
    told = [parts.answer(drive.telemetry)]
    for name, *arguments in steps:
        if name == 'plant':
            plant.update(*arguments)
        elif name in ('bus_budget_a', 'duty_limit'):
            setattr(drive, name, *arguments)
        else:
            if name == 'near':  # an advance at a share of the speed that is asked for
                rows = parts.answer(drive.telemetry)
                name, arguments = 'advance', [(rows['target_rpm'] if isinstance(rows, dict) else 1.) * arguments[0], *arguments[1:]]
            told.append(parts.answer(getattr(drive, name), *arguments))
        told.append((parts.answer(drive.telemetry), [getattr(drive, number) for number in DRIVE_NUMBERS]))
    return told


def table(paths, value):
    return {path: value(path) for path in paths}


def battery_paths():
    return ['propulsion/battery/' + name for name in BATTERY]


def drive_paths(index):
    suffix = f'[{index}]' if index else ''
    return [f'propulsion/motor{suffix}/{name}' for name in MOTOR] + [f'propulsion/inverter{suffix}/{name}' for name in INVERTER]


# ---- cases that are always there

def edges():
    pack = table(battery_paths(), lambda path: 10. + len(path))
    steps = [('advance', 5., .004, 20.), ('telemetry',), ('plant', {'propulsion/battery/voltage': 0.}), ('advance', 5., .004, 20.), ('telemetry',),
             ('plant', {'propulsion/battery/voltage': 700., 'propulsion/battery/soc': 0.}), ('advance', 5., .004, 20.), ('telemetry',),
             ('plant', table(battery_paths(), lambda path: math.nan)), ('telemetry',), ('advance', 5., .004, 20.), ('telemetry',),
             ('plant', table(battery_paths(), lambda path: -math.inf)), ('telemetry',)]
    yield 'battery', pack, steps
    for path in battery_paths():
        yield 'battery', {name: value for name, value in pack.items() if name != path}, steps[:2]
        for value in (math.nan, math.inf, 0., -1., 3):
            yield 'battery', {**pack, path: value}, steps[:2]
    moves = [('advance', 0., 0., 800., .004), ('demand', 900., 0., 1.225, 0.), ('advance', 0., 0., 800., .004), ('advance', 300., 9000., 800., .004),
             ('advance', 9.5, 9000., 800., .004), ('advance', 9.6, 9000., 800., .004), ('demand', 0., 0., 1.225, 0.), ('advance', 300., 9000., 800., .004),
             ('demand', 9e9, 0., 1.225, 0.), ('advance', 10., 9000., 800., .004), ('advance', 1e5, 9000., 800., .004), ('duty_limit', .5),
             ('advance', 10., 9000., 800., .004), ('duty_limit', 0.), ('advance', 10., 9000., 800., .004), ('duty_limit', 1.),
             ('demand', math.nan, 0., 1.225, 0.), ('advance', 10., 9000., 800., .004), ('demand', 900., 0., 1.225, 0.),
             ('advance', math.nan, 9000., 800., .004), ('advance', 10., math.nan, 800., .004), ('bus_budget_a', 5.),
             ('available_rps', 5., 1.225, 0., 800., 1.), ('available_rps', 5., 1.225, 0., 800.), ('available_rps', 5., 1.225, 0., 800., 0.),
             *(step for duty in (.999, .9989999, .999001) for step in (('duty_limit', duty), ('advance', 10., 9e6, 800., .004)))]
    for identifier, (motor, _, propeller) in parts.PARTS.items():
        for index in (0, 1, 3):
            plant = table(drive_paths(index), lambda path: 10. + len(path))
            yield 'drive', identifier, (), index, plant, moves
            limit = {'propulsion/motor/current' if not index else f'propulsion/motor[{index}]/current': 65. if identifier == 'kp2c_v21' else 400.}
            yield 'drive', identifier, (), index, {**plant, **limit}, moves[:3]
            for path in plant:
                yield 'drive', identifier, (), index, {name: value for name, value in plant.items() if name != path}, moves[:2]
        plant = table(drive_paths(0), lambda path: 1.5)
        for path in plant:
            for value in (math.nan, math.inf, 0.):
                yield 'drive', identifier, (), 0, {**plant, path: value}, moves[:3]
        for key, texts in (('VoltageNominal', (None, '0', 'x', '-5', '12')), ('InverterType', (None, 'ESC', ' ESC\n', 'esc', 'AVG', '')),
                           ('MaxPWM', (None, '0', '2000', 'x')), ('CurrentMax', ('0', '5'))):
            for text in texts:
                yield 'drive', identifier, ((identifier, ((f'propulsion/engine/esc/{key}', text),)),), 1, table(drive_paths(1), lambda path: 2.), moves
        for key in ('gear_efficiency', 'kt', 'kv'):
            for text in ('0', 'x', None, 'nan'):
                yield 'drive', identifier, ((motor, ((key, text),)),), 2, table(drive_paths(2), lambda path: 2.), moves[:4]
        yield 'drive', identifier, ((propeller, (('gearratio', '0'),)),), 2, table(drive_paths(2), lambda path: 2.), moves[:4]


# ---- made-up ones

def changed_aircraft(rng):
    identifier, changes = parts.changed_aircraft(rng)
    esc = tuple((f'propulsion/engine/esc/{key}', text) for key, text in (
        ('VoltageNominal', repr(rng.uniform(300, 900) if identifier == 'kp2a_v04' else rng.uniform(12, 44))),
        ('InverterType', rng.choice((' ESC ', ' AVG ')))) if rng.random() < .7)
    return identifier, (*changes, (identifier, esc))


def reading(rng):
    return rng.choice((rng.uniform(0, 900), rng.uniform(-5, 5), rng.uniform(0, 1), rng.choice((0., math.nan, math.inf, 1e-300))))


def battery(rng, _):
    steps = []
    for _ in range(rng.randrange(2, 12)):
        steps.append(('plant', table(rng.sample(battery_paths(), rng.randrange(1, len(BATTERY))), lambda path: reading(rng))))
        steps.append(('advance', rng.uniform(0, 500), rng.choice((.004, .001, 1.)), rng.uniform(-20, 45)))
        steps.append(('telemetry',))
    return 'battery', table(battery_paths(), lambda path: reading(rng)), steps


def drive(rng, fleet):
    identifier, changes = rng.choice(fleet)
    big, index = identifier == 'kp2a_v04', rng.randrange(4)
    thrust, steps = (9000. if big else 90.), []
    for _ in range(rng.randrange(3, 15)):
        axial_mps, density, blade = parts.flow(rng, identifier)
        speed = rng.choice((rng.uniform(0, 12), rng.uniform(0, 1800 if big else 10000)))
        steps.append(rng.choice((
            ('demand', rng.choice((0., rng.uniform(0, thrust), rng.uniform(0, 3 * thrust))), axial_mps, density, blade),
            ('advance', speed, rng.uniform(0, 1.3e5 if big else 1500), 800. if big else 27., .004),
            ('advance', speed, rng.uniform(0, 3e4 if big else 400), 800. if big else 27., .004),
            ('near', rng.gauss(1, .01), rng.uniform(0, 1.3e5 if big else 900), 800. if big else 27., .004),
            ('near', rng.choice((rng.gauss(1, .01), rng.gauss(1, .3))), rng.uniform(0, 3e4 if big else 200), 800. if big else 27., .004),
            ('near', rng.gauss(1, .1), rng.uniform(0, 40 if big else 1), 800. if big else 27., .004),
            ('demand', 10 ** rng.uniform(-4, 1), 0., density, blade),  # as good as no turning
            ('available_rps', axial_mps, density, blade, rng.uniform(.6, 1.1) * (850. if big else 27.), rng.choice((1., rng.uniform(0, 1)))),
            ('plant', table(rng.sample(drive_paths(index), 4), lambda path: reading(rng))),
            ('duty_limit', rng.choice((1., rng.uniform(0, 1), 0.))))))
    return 'drive', identifier, changes, index, table(drive_paths(index), lambda path: reading(rng)), steps
