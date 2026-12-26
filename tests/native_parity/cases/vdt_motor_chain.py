"""Whole rotor channels of the VDT delivery (EPS in propulsion.py), both kinds, over flights made of random commands."""
import math
from pathlib import Path
import runpy

VDT = runpy.run_path(str(Path(__file__).resolve().parents[1] / 'vdt_delivery.py'))
amount = VDT['amount']
FILES = {'PMSM': (('motor', 'pmsm', ()), ('inverter', 'inverter', ()), ('propeller', 'propeller', ()), ('converter', 'converter', ()),
                  ('battery', 'battery', ('cell_type', 'module_config', 'pack_config'))),
         'BLDC': (('motor', 'bldc', ()), ('inverter', 'esc', ()), ('propeller', 'propeller', ()))}
NEEDED, LIMIT = VDT['Parameter'](), VDT['Parameter'](forgiving=True)
# What the chain itself looks up.
CHAIN = {'PMSM': {'motor': {'gear_efficiency': NEEDED, 'voltage_max': NEEDED, 'current_peak': LIMIT, 'rpm_max': LIMIT},
                  'inverter': {'voltage_nominal': LIMIT, 'current_max': LIMIT},
                  'propeller': {'ixx': NEEDED, 'gear_ratio': NEEDED, 'max_rpm': LIMIT}},
         'BLDC': {'propeller': {'ixx': VDT['Parameter'](1e-4, optional=True)}}}
TABLES = {'PMSM': ('CT', 'CP', 'ocv', 'VocTb', 'circuit'), 'BLDC': ('CT', 'CP')}


def commands(rng, kind, count):
    """A flight: a start, then commands that drift or jump, in steps on the own battery or on a shared bus."""
    own = kind == 'BLDC' or rng.random() < 0.3
    volts, amps = (600, 400) if kind == 'PMSM' else (45, 60)
    bus, throttle, pitch, inflow, density = rng.uniform(0.6, 1.2) * volts, rng.random(), rng.uniform(0, 25), rng.uniform(-3, 40), 1.225
    steps = []
    for _ in range(count):
        kind_of_step = rng.random()
        if kind_of_step < 0.03:
            steps.append(('initialize', rng.choice((None, {'rpm': amount(rng, 0, 3000), 'I_q': amount(rng, 0, amps), 'I_m': amount(rng, 0, amps),
                                                            'theta_m': rng.uniform(0, 7), 'converter_current': amount(rng, 0, amps)}))))
        elif kind_of_step < 0.05:
            steps.append(('step', rng.choice((0.001, 0.005, 0.02, amount(rng, 0, 0.1)))))
        if rng.random() < 0.1:
            throttle, pitch = amount(rng, -0.1, 1.1), amount(rng, -6, 32)
        throttle += rng.gauss(0, 0.01)
        inflow += rng.gauss(0, 0.3)
        density += rng.gauss(0, 0.001)
        if rng.random() < 0.9:
            steps.append(('control', throttle, pitch))
        if own:
            volts_now = rng.choice((None, amount(rng, 0, 1.3 * volts))) if rng.random() < 0.1 else bus
            steps.append(('run', inflow, volts_now if kind == 'BLDC' else None, density if rng.random() < 0.97 else amount(rng, 0, 1.4)))
        else:
            bus_step = [bus, inflow, pitch, density, None, True]
            if rng.random() < 0.15:
                bus_step = [amount(rng, 0, 1.6 * volts), amount(rng, -30, 80), amount(rng, -6, 32), amount(rng, 0, 1.4),
                            rng.choice((None, 1.0, amount(rng, 0.2, 8))), rng.random() < 0.7]
            if rng.random() < 0.05:
                bus_step[rng.randrange(5)] = rng.choice((math.nan, math.inf, -math.inf, -1.0, 0.0))
            if rng.random() < 0.03:
                bus_step[0] = rng.choice((5e-7, 1e-6, 1.0000000000000002e-6, 1.0005e-6, 0.3))  # from 1e-6 V on a bus gives current
            steps.append(('bus', *bus_step))
        if rng.random() < 0.05:
            own = kind == 'BLDC' or not own
    return steps


def limits(rng, changes):
    """The limits that the chain itself puts on a bus: voltages, currents and speeds, near what the flights reach."""
    motor, inverter, propeller = (changes.setdefault(part, {}) for part in ('motor', 'inverter', 'propeller'))
    unlimited = rng.random() < 0.15
    motor['current_peak'] = None if unlimited else str(rng.uniform(5, 500))
    inverter['current_max'] = None if unlimited else rng.choice((motor['current_peak'], str(rng.uniform(5, 500)), None))
    motor['voltage_max'], inverter['voltage_nominal'] = (str(rng.uniform(100, 900)) for _ in range(2))
    motor['rpm_max'], propeller['max_rpm'] = (rng.choice((None, str(rng.uniform(10, 3000)))) for _ in range(2))
    if rng.random() < 0.2:
        propeller['gear_ratio'] = rng.choice(('1', '-1.5', 'nan', 'inf', '1e-10', '1e-9'))
    if rng.random() < 0.2:
        motor['gear_efficiency'] = rng.choice(('1', '-1.5', 'nan', 'inf', '1e-10', '1e-9'))


def ties():
    """A bus step exactly on the limits. With a time step of zero the motor keeps the state it starts from."""
    omega = 1000.0 * (2.0 * 3.141592653589793 / 60.0)
    rpm = repr(omega * (60 / (2 * math.pi)))
    for current in ('50', '40'):
        for volts in ('500', '499.99999999999994', '600'):
            changes = {'motor': {'current_peak': '50', 'voltage_max': volts, 'rpm_max': rpm}, 'inverter': {'current_max': current, 'voltage_nominal': volts},
                       'propeller': {'gear_ratio': '1', 'max_rpm': rpm}}
            for start in (40.0, 50.0, 60.0):
                yield 'PMSM', changes, 0.0, [('initialize', {'rpm': 1000.0, 'I_q': start}), ('control', 1.0, 5.0),
                                             ('bus', 500.0, 10.0, 5.0, 1.2, None, True), ('bus', 500.0, 10.0, 5.0, 1.2, None, False)]
    for volts in ('0', '-0.0', '-5'):  # a motor that asks for nothing from a battery that has fallen below zero
        yield 'PMSM', {'motor': {'voltage_max': volts}}, 0.02, [('initialize', {'converter_current': 1e6, 'I_q': start}) for start in (0.0, 50.0)]
    for volts in ('5e-07', '1e-06', '1.0000000000000002e-06'):  # one that takes next to no voltage from a live bus
        yield 'PMSM', {'motor': {'voltage_max': volts}}, 0.02, [('control', 1.0, 5.0), ('bus', 500.0, 10.0, 5.0, 1.2, None, True)]
    # A loss, and then a power, that no number can hold: both count as none.
    endless = {'motor': {'kt': '0', 'inductance': '1e20', 'current_peak': None}, 'inverter': {'current_max': None, 'resistance_mosfet': '1e20'}}
    yield 'PMSM', endless, 0.02, [('initialize', {'I_q': 1e150}), ('control', 1.0, 5.0), ('bus', 500.0, 10.0, 5.0, 1.2, None, True),
                                  ('bus', 1e200, 10.0, 5.0, 1.2, None, False)]
    yield 'BLDC', {}, 0.01, [('initialize', {'rpm': 0.005}), ('control', 0.0, 0.0), ('run', 0.0, None, 1.2)]


def named():
    """Motor files that name their kind in other ways: the first row with a value counts, even the title."""
    for kind, other in (('PMSM', 'BLDC'), ('BLDC', 'PMSM')):
        title, *rows = VDT['delivered'](kind, 'motor').decode('utf-8-sig').splitlines()
        rows = [row for row in rows if not row.startswith('motor_type')]
        for name in (f'motor_type,{kind}', f' motor_type , {kind.lower()} ,-', f'motor_type\nmotor_type,{kind}', f'\n\nmotor_type,{kind}',
                     f'motor_type,{kind}\nmotor_type,{other}'):
            yield kind, {'motor': '\n'.join((title, name, *rows)).encode()}, 0.01, [('control', 0.5, 5.0), ('run', 5.0, None, 1.2)]
        yield kind, {'motor': '\n'.join((f'motor_type,{kind}', *rows)).encode()}, 0.01, [('control', 0.5, 5.0), ('run', 5.0, None, 1.2)]


def spoiled():
    """One file of the database missing, or with nothing in it."""
    for kind, tables in TABLES.items():
        for file in (*(file for file, _, _ in FILES[kind]), *tables):
            for content in (None, b''):
                yield kind, {file: content}, 0.02, [('control', 0.5, 5.0)]


def cases(rng, count):
    yield from ties()
    yield from named()
    yield from spoiled()
    yield from captured()  # two rotors of a KP-2A and a KP-2C in flights of AerODT  # noqa: F821
    for kind in ('PMSM', 'BLDC'):  # the delivered aircraft, a long flight each
        yield kind, {}, 0.02 if kind == 'PMSM' else 0.01, commands(rng, kind, 400)
    while True:
        kind = rng.choice(('PMSM', 'PMSM', 'BLDC'))
        changes = {}
        for file, module, left_out in FILES[kind]:
            if rng.random() < 0.3:
                read = VDT['read_by'](module, *left_out) | CHAIN[kind].get(file, {})
                changes[file] = VDT['altered'](rng, VDT['delivered'](kind, file), read)
                if VDT['stops'](changes[file], read):
                    break
        if kind == 'PMSM' and rng.random() < 0.3:
            changes = {part: {name: value for name, value in new.items() if value not in VDT['UNUSABLE']} for part, new in changes.items()}
            limits(rng, changes)
        if rng.random() < 0.02:
            changes = rng.choice(({'motor': {'motor_type': rng.choice(('bldc', 'pmsm', ' Pmsm ', 'PISTONS', '', 'dc', None))}},
                                  {rng.choice(('CT', 'CP')): b'J,0\n0,1\n'}, {rng.choice(('CT', 'CP')): b'J,0,1\n0,1,2\n'}))
        yield kind, changes, rng.choice((0.001, 0.01, 0.02, 0.02, rng.uniform(1e-4, 0.05))), commands(rng, kind, rng.choice((3, 10, 30)))


# ---- the two sides

class Delivered:
    def __init__(self, kind, folder, seconds):
        self.chain = VDT['delivery']('physic.propulsion.propulsion').EPS()
        self.chain.load_db(folder, folder + '/prop', *VDT['DRIVES'][kind][1:])
        self.chain.set_timestep(seconds)
        self.step = self.chain.set_timestep
        self.initialize = self.chain.initialize

    def control(self, throttle, pitch):
        self.chain.run_control(throttle=throttle, pitch=pitch)

    def run(self, inflow, bus_voltage, density):
        self.chain.run(inflow, 'ECM', V_dc=bus_voltage, rho=density)

    def bus(self, voltage, inflow, pitch, density, factor, cap):
        self.chain.run_pmsm_from_bus(voltage, inflow, pitch, density, factor, cap)

    def readings(self):
        self.chain.logging(0.0)
        return {name: VDT['ordinary'](value) for name, value in self.chain.vars.items() if name != 'time'}


class Twin:
    def __init__(self, kind, folder, seconds):
        twin = VDT['native']('vdt_motor_chain')
        self.chain = twin.MotorChannel(twin.DriveDatabase.read(folder, *VDT['DRIVES'][kind][1:]), seconds)
        self.step, self.control, self.run = self.chain.set_time_step, self.chain.set_control, self.chain.run
        self.readings = self.chain.readings

    def initialize(self, start):
        start = start or {}
        current = start.get('I_m' if 'esc_V_out' in self.chain.readings() else 'I_q', 0.0)
        self.chain.initialize(start.get('rpm', 0.0), current, start.get('theta_m', 0.0), start.get('converter_current', 0.0))

    def bus(self, voltage, inflow, pitch, density, factor, cap):
        self.chain.run_from_bus(voltage, inflow, pitch, density, 1.0 if factor is None else factor, cap)


def run(case):
    kind, changes, seconds, steps = case
    make = Twin if VDT['native']('vdt_motor_chain') else Delivered
    folder = VDT['database'](kind, changes)
    answers = []
    try:
        probe = make(kind, folder, 0.001)  # every parameter has been looked up after this; the twin does that at once
        probe.initialize({})
        if kind == 'PMSM':
            probe.initialize({'converter_current': 1e6})
        channel = make(kind, folder, seconds)
        channel.initialize({})
        readings = channel.readings()
        answers += [list(readings), readings]
        for name, *values in steps:
            getattr(channel, name)(*values)
            if name not in ('step', 'control'):
                readings = channel.readings()
                answers.append(readings if len(steps) < 100 else VDT['fingerprint'](readings))
                # A motor without a current limit can run away. Python refuses to square such a speed in the end
                # (OverflowError), the C++ goes on with infinity.
                if abs(readings['motor_rpm']) > 1e30:
                    break
        answers.append(readings)
    except Exception as error:
        answers.append(VDT['refusal'](error))
    return answers
