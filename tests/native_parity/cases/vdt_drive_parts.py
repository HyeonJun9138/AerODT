"""The parts of a VDT rotor drive one by one: propeller, converter, inverter, both motors, speed controller and battery."""
import math
from pathlib import Path
import runpy

import numpy as np

VDT = runpy.run_path(str(Path(__file__).resolve().parents[1] / 'vdt_delivery.py'))
amount = VDT['amount']
RADS_PER_RPM = 3.141592653589793 / 30
# Which delivered drive a part comes from, its file there, and the module that reads it. What only the chain reads is left
# out here: the cases of the chain change it.
PARTS = {
    'propeller': (('PMSM', 'BLDC'), 'propeller', 'propeller', ()),
    'converter': (('PMSM',), 'converter', 'converter', ()),
    'inverter': (('PMSM',), 'inverter', 'inverter', ()),
    'pmsm': (('PMSM',), 'motor', 'pmsm', ('gear_efficiency', 'gear_ratio', 'diameter')),
    'bldc': (('BLDC',), 'motor', 'bldc', ()),
    'esc': (('BLDC',), 'inverter', 'esc', ()),
    'battery': (('PMSM', 'BLDC'), 'battery', 'battery', ('cell_type', 'module_config', 'pack_config')),
}


# ---- made inputs

def layout(rng):
    if rng.random() < 0.6:  # with many cells the cooling air has nothing left to take
        return f'{rng.randint(1, 4)}S{rng.randint(1, 3)}P'
    return f'{rng.randint(1, 200)}S{rng.randint(1, 40)}P'


def curve(rng, names, rows):
    """A cell table: made numbers over a charge axis that ascends."""
    charge = sorted(round(rng.uniform(0, 1), 3) for _ in range(rows))
    if rows > 1 and rng.random() < 0.8:
        charge[0], charge[-1] = 0.0, 1.0
    lines = [','.join(('soc', *names))]
    lines += [','.join([repr(charge[i]), *(VDT['as_text'](rng, rng.uniform(*names[name])) for name in names)]) for i in range(rows)]
    return ('\n'.join(lines) + '\n').encode()


def propeller_changes(rng, changes):
    """Other tables, also ones that cannot answer: then the two constants of the propeller's file are taken."""
    for table in ('CT', 'CP'):
        kind = rng.random()
        if kind < 0.12:
            changes[table] = rng.choice((b'J,0\n', b'J,0,1\n', b'J,0,5\n0.1,0.2,0.3\n', b'J\n0\n1\n', b'J,0,5\n'))
        elif kind < 0.35:
            blades = rng.choice(((0.0,), (-5.0, 0.0, 10.0, 40.0), (0.0, 25.0)))
            rows = [['J', *blades]] + [[ratio, *(round(rng.uniform(-0.05, 0.2), 4) for _ in blades)] for ratio in sorted(rng.uniform(-1, 4) for _ in range(5))]
            changes[table] = '\n'.join(','.join(map(str, row)) for row in rows).encode()
    if rng.random() < 0.3:
        changes['propeller'] |= {name: rng.choice((None, '0.11', '0.05', '0', '-0.02')) for name in ('CT', 'CP')}


def battery_changes(rng, changes):
    """Another layout of the pack and other cells. At most one of them cannot be used."""
    battery = changes['battery']
    if rng.random() < 0.6:
        battery['module_config'], battery['pack_config'] = layout(rng), layout(rng)
    if rng.random() < 0.3:
        battery['aging_rate_pct_per_ah_cell'] = rng.choice(('0.5', '40', '2000', '-3'))
    if rng.random() < 0.3:
        battery['pack_number'] = rng.choice(('1', '2', '3.0', '2.7', '0', '-1', None))
    if rng.random() < 0.3:
        battery['resistance'] = rng.choice((None, '0', '0.012', '-1', 'nan', 'inf', 'abc', ''))
    kind = rng.random()
    if kind > 0.94:
        battery[rng.choice(('module_config', 'pack_config'))] = rng.choice((
            '14S', '3P', 'S3P', '14S0P', '0S3P', '12', '', '-2S3P', '14S3P2S', '1.5S3P', '14s3p', ' 14S3P', '14S 3P'))
    elif kind < 0.25:
        rows = rng.choice((1, 2, 3, 20))
        other = rows if rng.random() < 0.9 else rows + 1
        changes['ocv'] = curve(rng, {'ocv': (2.5, 4.3)}, other)
        changes['VocTb'] = curve(rng, {'VocTb': (-1e-3, 1e-3)}, rows)
        low = rng.choice((0.0, 1e-4))
        changes['circuit'] = curve(rng, {'R0': (0.001, 0.05), 'RTh': (low, 0.03), 'CTh': (low, 3000.0)}, rows)
    elif kind < 0.27:
        changes[rng.choice(('ocv', 'VocTb', 'circuit'))] = None
    elif kind < 0.29:
        battery['cell_radius'] = rng.choice(('-0.0105', '-0.05'))  # only this way the cooling air is fast enough for its other formula
    elif kind < 0.30:
        battery['cell_type'] = rng.choice(('other', None))


def propeller_steps(rng, count):
    return [('run', amount(rng, *rng.choice(((0, 3000), (0, 9000), (-100, 100)))), amount(rng, -30, 80), amount(rng, -6, 32),
             amount(rng, 0.6, 1.4)) for _ in range(count)]


def converter_steps(rng, count):
    return [('run', amount(rng, *rng.choice(((0, 900), (0, 0)))), amount(rng, *rng.choice(((1, 900), (1, 900), (0, 0)))),
             amount(rng, *rng.choice(((0, 400), (0, 400), (0, 0))))) for _ in range(count)]


def inverter_steps(rng, count):
    return [('run', amount(rng, *rng.choice(((0, 1), (-0.3, 1.3), (0, 0)))), amount(rng, *rng.choice(((0, 900), (0, 900), (-9, 0)))),
             amount(rng, *rng.choice(((0, 400), (0, 400), (-9, 0))))) for _ in range(count)]


def pmsm_steps(rng, count):
    def electrical():
        limit = rng.choice((None, None, amount(rng, 1, 600)))
        return 'electrical', amount(rng, 0, 850), rng.choice((None, 1.0, amount(rng, 0.2, 10))), limit

    def mechanical():
        gear = rng.choice((1.0, amount(rng, 0.5, 12)))
        return 'mechanical', amount(rng, 0, 900), amount(rng, 0, 3), gear

    steps = [('state', amount(rng, 0, 400), amount(rng, 0, 400), rng.uniform(0, 7)), electrical(), mechanical()]
    for _ in range(count):
        steps += rng.choice(((electrical(), mechanical()), (electrical(), mechanical()), (electrical(),), (mechanical(),)))
    return steps


def bldc_steps(rng, count):
    start = rng.choice(((0.0, 0.0), (amount(rng, 0, 80), amount(rng, 0, 1200)), (amount(rng, 0, 80), amount(rng, 0, 0.1))))
    steps = [('initialize', *start), ('run', amount(rng, 0, 50))]
    for _ in range(count):
        steps.append(('run', amount(rng, 0, 50)) if rng.random() < 0.55 else ('accelerate', amount(rng, -60, 90)))
    return steps


def esc_steps(rng, count):
    steps = [('initialize',)]
    for _ in range(count):
        if rng.random() < 0.7:
            steps.append(('current', amount(rng, *rng.choice(((-5, 120), (0, 0.1))))))
        steps.append(('run', amount(rng, -0.05, 1.05), rng.choice((None, amount(rng, 0, 55), amount(rng, 0, 0.1)))))
    return steps


def battery_steps(rng, count):
    steps = [('initialize', rng.choice((None, None, amount(rng, -0.1, 1.1))))]
    heavy = rng.choice((50, 400, 3000))
    ambient = amount(rng, -30, 60)
    for _ in range(count):
        kind = rng.random()
        if kind < 0.05:
            steps.append(('charge', amount(rng, 0, 1)))
        elif kind < 0.08:
            steps.append(('initialize', rng.choice((None, amount(rng, 0, 1)))))
        air = () if rng.random() < 0.4 else (ambient,) if rng.random() < 0.4 else (ambient, amount(rng, 0.5, 1.4), amount(rng, 1e-5, 3e-5))
        steps.append(('run', amount(rng, -0.1 * heavy, heavy), *air))
    return steps


STEPS = {'propeller': propeller_steps, 'converter': converter_steps, 'inverter': inverter_steps, 'pmsm': pmsm_steps,
         'bldc': bldc_steps, 'esc': esc_steps, 'battery': battery_steps}


def ties():
    """Values exactly on a limit. With a time step of zero a part keeps the state it is given."""
    rpm = 4.0 * (60 / (2 * math.pi))
    limits = {'kt': '2', 'fric_coeff': '0.5', 'power_peak': '1000', 'power_cont': '1000', 'torque_peak': '18', 'torque_cont': '18',
              'current_cont': '10', 'rpm_max': repr(rpm)}
    for peak, limit, current in (('10', None, 10.0), ('12', 10.0, 10.0), ('12', 10.0, 11.0), ('12', 10.0, 12.0), ('10', 12.0, 12.0),
                                 ('12', 12.0, 13.0), ('10', None, -0.5), ('10', None, -5e-324)):
        yield 'pmsm', 'PMSM', {'motor': limits | {'current_peak': peak}}, 0.0, [
            ('state', current, 4.0, 0.0), ('electrical', 100.0, None, limit), ('mechanical', 0.0, 0.0, 1.0)]
    yield 'pmsm', 'PMSM', {}, 0.0, [('state', 0.0, 0.0, 0.0), ('electrical', 0.0, None, None), ('mechanical', 0.0, 0.0, 1.0)]

    for warning in (None, '100', '120', '140'):
        for warm in ('100', '120', '140'):
            heat = {'temperature_initial': warm, 'temperature_warning': warning, 'temperature_derate_warning': warning}
            yield 'bldc', 'BLDC', {'motor': heat}, 0.0, [('initialize', 1.0, 50.0), ('run', 1e-9)]
            yield 'esc', 'BLDC', {'inverter': heat | {'resistance': '0'}}, 0.0, [('initialize',), ('current', 1.0), ('run', 1.0, 1e-9)]
    for power in (1e-9, 1.0000000000000002e-9, 1.0005e-9, 0.3):  # from here on a motor or a controller has an efficiency
        yield 'bldc', 'BLDC', {'motor': {'current_idle': '0.1'}}, 0.0, [('initialize', 1.0, 50.0), ('run', power)]
        yield 'esc', 'BLDC', {'inverter': {'resistance': '0'}}, 0.0, [('initialize',), ('current', 1.0), ('run', 1.0, power)]
    for speed in (5e-324, 1e-5, 0.01, 0.05):
        yield 'bldc', 'BLDC', {}, 0.01, [('initialize', 0.0, speed), ('run', 1.0), ('accelerate', -speed), ('run', 1.0)]
        yield 'bldc', 'BLDC', {}, 0.01, [('initialize', 0.0, 0.0), ('accelerate', -speed), ('run', 1.0)]

    yield 'converter', 'PMSM', {'converter': {'resistance_mosfet': '0', 'voltage_drop_diode': '0', 'resistance_diode': '0', 'inductance': '1'}}, 0.01, [
        ('run', 1.0, 1.0, -1.0), ('run', 1.0, 1.0, 1.0), ('run', 2.0, 1.0, -2.0)]  # what it gives and loses adds up to nothing
    yield 'converter', 'PMSM', {}, 0.01, [('run', volts, none, current) for volts in (-5.0, -math.inf, 5.0, 0.0) for none in (0.0, -0.0)
                                          for current in (0.0, 10.0, -10.0)]
    for gear in (5e-324, 1e-170, 1e-160):  # the square of the first two is zero
        yield 'pmsm', 'PMSM', {}, 0.01, [('state', 10.0, 40.0, 0.0), ('electrical', 100.0, None, None), ('mechanical', 1.0, 0.1, gear)]

    # A pack of 2 x 1 cells whose voltage and spread are round numbers.
    pack = {'module_config': '2S1P', 'pack_config': '1S1P', 'pack_number': None, 'capacity': '5', 'soc': '1', 'cell_spread_base': '0.5',
            'cell_spread_soc_gain': '0', 'cell_spread_c_rate_gain': '0', 'cell_spread_current_gain': '0', 'resistance': '0'}
    level = b'soc,ocv\n0,3.2\n1,3.2\n', b'soc,R0,RTh,CTh\n0,0.01,0.02,2000\n1,0.01,0.02,2000\n', b'soc,VocTb\n0,0.0001\n1,0.0001\n'
    tables = dict(zip(('ocv', 'circuit', 'VocTb'), level))
    for sag in (None, '3.2', '3.1999999999999997'):
        for spread in (None, '0.5', '0.5000000000000001'):
            for hot in (None, '60', '60.00000000000001'):
                battery = pack | {'temperature': '60', 'overheat_warning_temp': hot, 'cell_imbalance_warning_v': spread, 'voltage_sag_warning_cell_v': sag}
                yield 'battery', 'PMSM', {'battery': battery} | tables, 0.01, [('initialize', None), ('run', 0.0), ('run', 0.5), ('run', 0.5000000000000001)]
    for volts, spread in (('3.2', '0.08004'), ('3.2000000000000006', '0.07996')):  # beside the limits a file need not name
        flat = tables | {'ocv': f'soc,ocv\n0,{volts}\n1,{volts}\n'.encode()}
        yield 'battery', 'PMSM', {'battery': pack | {'cell_spread_base': spread}} | flat, 0.01, [('initialize', None), ('run', 0.0)]
    for charge in ('abc', '', 'nan', 'inf', '-inf', None, '2', '-1', '0.4'):  # what a file may say of the charge
        yield 'battery', 'PMSM', {'battery': pack | {'soc': charge}} | tables, 0.01, [('initialize', None), ('run', 5.0)]
    yield 'battery', 'PMSM', {'battery': pack | {'cell_type': '셀'}, 'prop/table_셀.csv': tables['circuit']}, 0.01, [('initialize', None), ('run', 5.0)]
    for charge in (0.0, 1e-9, 1.0, 1.0000000000000002, -1e-9, -math.inf):  # empty and full
        yield 'battery', 'PMSM', {'battery': pack} | tables, 1.0, [('initialize', charge), ('run', 5.0), ('run', -5.0), ('charge', charge), ('run', -90.0),
                                                                   ('run', 90.0)]


def cooling():
    """The heat that the air takes from the cells. The formula gives so little that rounding loses it behind everything else:
    here nothing else warms or cools, and a time step of ages lets it be seen."""
    air = (-20.0, 1.2, 1.5e-5), (35.0, 0.9, 1.8e-5), (10.0, 1.1, 1.3e-5)
    for warm in ('50', '0', '-20'):
        for module, pack in (('1S1P', '1S1P'), ('2S1P', '1S3P'), ('3S2P', '2S1P')):
            battery = {'heat_transfer': '0', 'temperature': warm, 'module_config': module, 'pack_config': pack}
            yield 'battery', 'PMSM', {'battery': battery}, 1e19, [('initialize', None), *(('run', 0.0, *each) for each in air)]
    # Only cells with a negative radius have air fast enough for the other formula, and only a negative number of them gives
    # numbers then. The first two viscosities are where the formula changes.
    for viscosity in (1.7500000000000002e-05, 1.7500000000000005e-05, 1.2e-5):
        battery = {'cell_radius': '-0.0525', 'temperature': '50', 'module_config': '2S-1P', 'pack_config': '1S1P'}
        yield 'battery', 'PMSM', {'battery': battery}, 0.01, [('initialize', None), ('run', 0.0, -20.0, 1.2, viscosity), ('run', 5.0, -20.0, 1.2, viscosity)]


def cases(rng, count):
    yield from ties()
    yield from cooling()
    yield from captured()  # the shared battery in real flights  # noqa: F821
    while True:
        part = rng.choice(('propeller', 'converter', 'inverter', 'pmsm', 'pmsm', 'bldc', 'bldc', 'esc', 'battery', 'battery'))
        kinds, file, module, left_out = PARTS[part]
        kind = rng.choice(kinds)
        read = VDT['read_by'](module, *left_out)
        changes = {file: VDT['altered'](rng, VDT['delivered'](kind, file), read)}
        if part in ('battery', 'propeller') and not VDT['stops'](changes[file], read):
            (battery_changes if part == 'battery' else propeller_changes)(rng, changes)
        seconds = rng.choice((0.001, 0.01, 0.02, rng.uniform(1e-4, 0.05), rng.uniform(1e-4, 0.05), amount(rng, 0, 1)))
        if rng.random() < 0.03:
            seconds = rng.choice((0.0, math.nan, math.inf))
        yield part, kind, changes, seconds, STEPS[part](rng, rng.randint(1, 8))


# ---- the two sides

def of_the_delivery(part, kind, folder, seconds):
    """What a step is called there, and how its readings are taken."""
    physic = 'physic.propulsion.'
    file = f'{folder}/{VDT["place"](kind, PARTS[part][1])}'
    name = {'propeller': 'Propeller', 'converter': 'Converter', 'inverter': 'Inverter', 'pmsm': 'PMSM', 'bldc': 'BLDC', 'esc': 'ESC',
            'battery': 'Battery'}[part]
    made = getattr(VDT['delivery'](physic + part), name)()
    made.load_db(file)
    made.dt = seconds
    actions = {'run': getattr(made, 'run', None)}
    if part == 'converter':  # the voltage of a battery under load is a numpy number, and that one may be divided by zero
        actions['run'] = lambda battery, *asked: made.run(np.float64(battery), *asked)
    if part == 'propeller':
        made.load_tables(f'{folder}/prop/table_CT.csv', f'{folder}/prop/table_CP.csv')
    elif part == 'pmsm':
        def state(current, speed, angle):
            made.I_q, made.omega, made.theta_m = current, speed, angle

        actions = {'state': state, 'electrical': made.run_motor, 'mechanical': made.run_mechanical_dynamic}
    elif part == 'bldc':
        def initialize(current, speed):
            made.initialize()
            made.I_m, made.omega = current, speed

        def accelerate(change):  # what the chain does after a step
            made.omega += change
            if made.omega < 0.0:
                made.omega = 0.0
            made.rpm = made.omega * 60.0 / (2.0 * 3.141592653589793)

        actions |= {'initialize': initialize, 'accelerate': accelerate}
    elif part == 'esc':
        actions |= {'initialize': made.initialize, 'current': lambda current: setattr(made, 'I_input', current)}
    elif part == 'battery':
        def run(current, ambient=20.0, density=None, viscosity=None):
            made.run(current, ambient, None if density is None else {'rho': density, 'nu': viscosity})

        actions = {'initialize': made.initialize, 'charge': lambda charge: setattr(made, 'soc', charge), 'run': run}
    return actions, lambda: {key: VDT['ordinary'](value) for key, value in made.vars.items()}


def of_the_twin(part, kind, folder, seconds):
    twin = VDT['native']('vdt_motor_chain')
    if part == 'battery':
        made = twin.Battery(folder)
    else:
        database = twin.DriveDatabase.read(folder, *VDT['DRIVES'][kind][1:])
        if part in ('converter', 'inverter'):
            last = {}
            call = twin.convert if part == 'converter' else twin.invert
            return {'run': lambda *values: last.update(call(database, *values))}, lambda: dict(last)
        if part == 'propeller':
            last, made = {}, twin.Propeller(database)
            return {'run': lambda *values: last.update(made.run(*values))}, lambda: dict(last)
        made = {'pmsm': twin.PmsmMotor, 'bldc': twin.BldcMotor, 'esc': twin.SpeedController}[part](database)
    made.set_time_step(seconds)
    if part == 'pmsm':
        def electrical(voltage, factor, limit):
            made.run_electrical(voltage, 1.0 if factor is None else factor, limit)

        actions = {'state': made.set_state, 'electrical': electrical, 'mechanical': made.run_mechanical}
    elif part == 'bldc':
        actions = {'initialize': made.initialize, 'run': made.run, 'accelerate': made.accelerate}
    elif part == 'esc':
        actions = {'initialize': made.initialize, 'current': made.set_current, 'run': made.run}
    else:
        actions = {'initialize': made.initialize, 'charge': lambda charge: setattr(made, 'charge', charge), 'run': made.run}
    return actions, made.readings


# What is read after which steps: the delivery publishes nothing before the first of them.
READ_AFTER = {'pmsm': ('mechanical',), 'battery': ('initialize', 'run')}
# The first use of a part, after which every parameter it needs has been looked up. The twin does that when it is made.
FIRST = {'propeller': [('run', 1000.0, 5.0, 5.0, 1.2)], 'converter': [('run', 400.0, 300.0, 10.0)], 'inverter': [('run', 0.5, 400.0, 10.0)],
         'pmsm': [('state', 1.0, 10.0, 0.0), ('electrical', 100.0, None, None), ('mechanical', 1.0, 0.1, 1.0)],
         'bldc': [('initialize', 0.0, 0.0), ('run', 1.0)], 'esc': [('initialize',), ('run', 0.1, None)],
         'battery': [('initialize', None), ('run', 0.0), ('run', 1e6)]}


def run(case):
    part, kind, changes, seconds, steps = case
    make = of_the_twin if VDT['native']('vdt_motor_chain') else of_the_delivery
    folder = VDT['database'](kind, changes)

    def fly(seconds, steps, answers):
        actions, readings = make(part, kind, folder, seconds)
        for name, *values in steps:
            actions[name](*values)
            if name in READ_AFTER.get(part, ('run',)):
                answers.append(readings())

    answers = []
    try:
        fly(0.001, FIRST[part], [])
        fly(seconds, steps, answers)
    except Exception as error:
        answers.append(VDT['refusal'](error))
    return answers
