"""Aircraft of the VDT delivery (aircraft.py): what their databases say, broken ones too, and all rotors together on the
battery they share."""
import contextlib
import csv
import io
import math
from pathlib import Path
import runpy
from types import SimpleNamespace

VDT = runpy.run_path(str(Path(__file__).resolve().parents[1] / 'vdt_delivery.py'))
amount, as_text = VDT['amount'], VDT['as_text']
GEOMETRY, WEIGHT, ROTORS, WHEELS = '1_geometry.csv', '2_weight.csv', '3_propulsion_rotors.csv', '6_landing_gear.csv'
FILES = ('1_configuration.csv', GEOMETRY, WEIGHT, ROTORS, WHEELS, 'aero/aero_clean.csv', 'aero/aero_control.csv',
         'aero/aero_dynamic.csv')
PARTS, STATION, UNUSABLE = ('motor', 'inverter', 'propeller'), ('x', 'y', 'z'), ('nan', '', 'inf', '-inf', 'abc', '1,5')
NEEDED = {ROTORS: ('element', *PARTS, 'direction', *STATION, 'pitch', 'roll', 'yaw'),
          WHEELS: ('name', *STATION, 'spring_coeff', 'damping_coeff', 'damping_coeff_rebound', 'static_friction',
                   'dynamic_friction'),
          GEOMETRY: ('element', *STATION), WEIGHT: ('parameter', 'value')}
OPTIONAL = ('throttle_actuator', 'is_tiltable', 'tilt_actuator', 'mc_pitch', 'fw_pitch', 'mc_active', 'fw_active')
# pandas makes numbers of a column that holds nothing else, and with a gap or a fraction in it a 1 becomes 1.0: that is no yes.
ANSWERS = (('True', 'False', 'true', ' yes', 'T', 'no', 'on', '1'), ('True', 'False', 'yes', '', '1'), ('TRUE', ''),
           ('1', '0'), ('1', ''), ('1', ' 01', '+1', '-1'), ('1', '1.0', '0'), ('1', 'inf'))
WORDS = {'direction': ('cw', 'ccw', ' CW', 'Ccw ', '1', '-1.0', '0.25', 'left', '', 'inf'),
         'throttle_actuator': ('throttle1', ' throttle4 ', 'power', ''), 'tilt_actuator': ('none', 'tilt_L', ' tilt_R ', '')}


def delivered(kind, name):
    return (VDT['DELIVERED'] / VDT['DRIVES'][kind][0] / name).read_bytes()


def folder_of(kind, files, parts):
    """The database of a delivered aircraft with other `files`, each a new text or None for one that is missing, and with
    other parameters of the `parts` of its drives. The drive of the other aircraft lies there too."""
    folder = VDT['database'](kind, parts)
    for name in FILES:
        VDT['written'](f'{kind}/{name}', files[name] if name in files else delivered(kind, name))
    other = 'BLDC' if kind == 'PMSM' else 'PMSM'
    for part in PARTS:
        VDT['written'](f"{kind}/{VDT['PLACES'][part].format(*VDT['DRIVES'][other])}", VDT['delivered'](other, part))
    return folder


# ---- databases

class Table:
    """A file of the database as rows by column name."""

    def __init__(self, kind, name):
        self.names, *rows = [row for row in csv.reader(io.StringIO(delivered(kind, name).decode('utf-8-sig'))) if row]
        self.rows = [dict(zip(self.names, row)) for row in rows]

    def text(self, rng):
        return VDT['dressed'](rng, [self.names, *([row.get(name, '') for name in self.names] for row in self.rows)])


def moved(rng, table, names, share):
    for row in table.rows:
        for name in names:
            if rng.random() < share:
                row[name] = as_text(rng, rng.choice((0.0, 90.0, rng.uniform(-10, 10), rng.uniform(-180, 180))))


def rotors(rng, kind, share):
    table = Table(kind, ROTORS)
    moved(rng, table, (*STATION, 'pitch', 'roll', 'yaw', 'mc_pitch', 'fw_pitch'), share)
    for name, words in WORDS.items():
        for row in table.rows:
            if rng.random() < share:
                row[name] = rng.choice(words)
    for name in ('is_tiltable', 'mc_active', 'fw_active'):
        if rng.random() < share:
            words = rng.choice(ANSWERS)
            for row in table.rows:
                row[name] = rng.choice(words)
    for name in OPTIONAL:
        if rng.random() < 0.3 * share:
            table.names.remove(name)
    if rng.random() < 0.3 * share:
        rng.shuffle(table.names)
    if rng.random() < 0.5 * share:
        table.rows = [dict(rng.choice(table.rows)) for _ in range(rng.choice((0, 1, 2, 3, 5, 8)))]
    if rng.random() < 0.3 * share:
        for row in table.rows:
            row['element'] = rng.choice(('rotor1', 'rotor2', 'left', 'R', '왼쪽'))
    if rng.random() < 0.1 * share:
        for place, row in enumerate(table.rows):
            row['element'] = str(place)
    return table


def broken(rng, kind, files):
    """One thing wrong with one file."""
    name = rng.choice(tuple(NEEDED))
    table = Table(kind, name)
    column = rng.choice(NEEDED[name])
    used = [row for row in table.rows if name not in (GEOMETRY, WEIGHT) or row.get('element', row.get('parameter')) in
            ('cg', 'mtow', 'ixx', 'iyy', 'izz', 'ixz')]
    row = rng.choice(used if rng.random() < 0.7 else table.rows)
    way = rng.random()
    if way < 0.3:
        table.names.remove(column)
    elif way < 0.5 and name in (GEOMETRY, WEIGHT):
        table.rows.remove(row)
    elif way < 0.6 and name in (GEOMETRY, WEIGHT):
        table.rows.append(row | {column: as_text(rng, rng.uniform(-3, 3)) for column in ('x', 'y', 'z', 'value')})
    elif column not in ('element', 'name', 'parameter', 'direction'):
        row[column] = rng.choice(UNUSABLE)
    elif column != 'direction':
        row[column] = ''
    files[name] = table.text(rng)


def database(rng, kind):
    """What is changed in the files of an aircraft."""
    files, parts, share = {}, {}, rng.choice((0.1, 0.5, 1.0))
    if rng.random() < 0.5:
        files[ROTORS] = rotors(rng, kind, share).text(rng)
    if rng.random() < 0.4:
        wheels = Table(kind, WHEELS)
        moved(rng, wheels, NEEDED[WHEELS][1:], share)
        for row in wheels.rows:
            row['name'] = rng.choice((row['name'], 'left wheel', '', ' tail '))
        wheels.rows = wheels.rows[:rng.randrange(len(wheels.rows) + 1)] if rng.random() < 0.3 else wheels.rows
        files[WHEELS] = wheels.text(rng)
    if rng.random() < 0.4:
        geometry = Table(kind, GEOMETRY)
        moved(rng, geometry, STATION, share)
        files[GEOMETRY] = geometry.text(rng)
    if rng.random() < 0.4:
        weight = Table(kind, WEIGHT)
        moved(rng, weight, ('value',), share)
        weight.rows = [row for row in weight.rows if row['parameter'] == 'mtow' or rng.random() < 0.9]
        files[WEIGHT] = weight.text(rng)
    way = rng.random()
    if way < 0.25:
        for _ in range(rng.choice((1, 1, 2, 3))):  # of several faults the first one is named
            broken(rng, kind, files)
    elif way < 0.35:
        files.update(dict.fromkeys(rng.sample(FILES, rng.choice((1, 1, 2, 8))), None))
    elif way < 0.42:
        parts['battery'] = None
    elif way < 0.5:
        # Another motor in one of the rotors, or parts that nobody delivered.
        table, other = Table(kind, ROTORS), VDT['DRIVES']['BLDC' if kind == 'PMSM' else 'PMSM']
        names = dict(zip(PARTS, other[1:])) if rng.random() < 0.6 else {rng.choice(PARTS): 'X1'}
        for row in rng.sample(table.rows, rng.randrange(1, 5)):
            row.update(names)
        files[ROTORS] = table.text(rng)
    return files, parts


# ---- flights

def drives(rng, kind):
    """Other parameters of the parts, those that the aircraft itself looks up."""
    parts = {}
    if kind == 'PMSM' and rng.random() < 0.5:
        angles = {name: rng.choice((None, None, as_text(rng, rng.uniform(-5, 30)), 'abc', 'nan', 'inf', '')) for name in
                  ('pitch_default', 'default_pitch', 'min_pitch', 'max_pitch')}
        if rng.random() < 0.5:  # a propeller without an angle of its own stands between its limits
            angles['pitch_default'] = angles['default_pitch'] = None
        parts['propeller'] = angles
    if kind == 'BLDC' and rng.random() < 0.5:
        volts = as_text(rng, rng.uniform(15, 32))
        parts['inverter'] = {'voltage_nominal': rng.choice((None, '0', '-24', 'nan', 'inf', 'abc', '1e-9', volts))}
    if rng.random() < 0.3:
        parts['battery'] = {name: as_text(rng, value * rng.uniform(0.7, 1.4)) for name, value in
                            (('capacity', 4.0), ('resistance', 0.02)) if rng.random() < 0.7}
    if kind == 'BLDC' and rng.random() < 0.1:
        parts['battery'] = None
    return parts


def commands(rng, kind, count):
    """A flight: throttles, tilts and speeds that drift, now and then something odd, a restart or a charge."""
    throttle, inflow = [rng.uniform(0, 1) for _ in range(4)], [rng.uniform(0, 50 if kind == 'PMSM' else 25) for _ in range(4)]
    tilt, density, viscosity = rng.uniform(-5, 95), rng.uniform(0.9, 1.3), rng.uniform(1.4e-5, 2e-5)
    form, steps = rng.choice(('names', 'names', 'names', 'places', 'one')), []
    pitched, servo = rng.random() < 0.6, rng.random() < 0.8
    for _ in range(count):
        way = rng.random()
        if way < 0.02:
            steps.append(('initialize', [{} if rng.random() < 0.4 else {
                'rpm': amount(rng, 0, 2000), 'I_q': amount(rng, 0, 300), 'I_m': amount(rng, 0, 60),
                'theta_m': rng.uniform(0, 7), 'converter_current': amount(rng, 0, 300)} for _ in range(4)]))
        elif way < 0.04:
            steps.append(('initial_charge', amount(rng, -0.1, 1.1)))
        elif way < 0.06:
            steps.append(('charge', rng.choice((rng.random(), rng.random(), 0.02, 1.0, 0.0))))
        elif way < 0.08:
            steps.append(('step', rng.choice((0.0025, 0.004, 0.01, 0.02))))
        throttle = [value + rng.gauss(0, 0.02) for value in throttle]
        inflow = [value + rng.gauss(0, 0.3) for value in inflow]
        tilt += rng.gauss(0, 1.0)
        density, viscosity = density + rng.gauss(0, 1e-3), viscosity + rng.gauss(0, 1e-8)
        thrust, speed = list(throttle), list(inflow)
        if rng.random() < 0.1:
            thrust[rng.randrange(4)] = amount(rng, -0.1, 1.1)
        if rng.random() < 0.1:
            speed[rng.randrange(4)] = amount(rng, -20, 60)
        if form == 'one':
            thrust, speed = [rng.choice(thrust)] * 4, [rng.choice(speed)] * 4
        elif rng.random() < 0.05:  # nothing for the last rotors
            thrust[rng.randrange(4):] = ()
            speed[rng.randrange(1, 5):] = ()
        tilts, blades = [tilt + rng.gauss(0, 0.1), None, tilt, None], [None] * 4
        if rng.random() < 0.05:
            tilts = [rng.choice((None, rng.uniform(-200, 200))) for _ in range(4)]
        if pitched:
            blades = [amount(rng, -5, 32) if rng.random() < 0.2 else rng.uniform(5, 15) for _ in range(4)]
        steps.append(('run', form, thrust, speed, tilts, blades, amount(rng, 0, 9) if servo else None, density, viscosity))
    return steps


def flight(rng):
    kind = rng.choice(('PMSM', 'BLDC'))
    files, share = {}, rng.choice((0.0, 0.0, 0.1, 0.5))
    if share:
        table = Table(kind, ROTORS)
        moved(rng, table, (*STATION, 'pitch', 'roll', 'yaw'), share)
        for row in table.rows:
            row['direction'] = rng.choice(('cw', 'ccw', '0.3'))
        table.rows = rng.sample(table.rows, rng.choice((4, 4, 4, 2, 1, 0)))
        files[ROTORS] = table.text(rng)
    return ('fly', kind, files, drives(rng, kind), rng.random() < 0.3, rng.choice((0.0025, 0.004, 0.004, 0.01, 0.02)),
            commands(rng, kind, rng.choice((2, 5, 25))))


# Drives at the edges of what the aircraft looks up in them. A battery with that much resistance falls below zero volts, and
# with the largest one its voltage is no number any more.
EDGES = [('PMSM', {'propeller': angles}) for angles in (
    {'pitch_default': '12.5'}, {'default_pitch': '8'}, {'pitch_default': 'nan', 'default_pitch': '8'}, {'min_pitch': None},
    {'min_pitch': '4', 'max_pitch': None}, {'min_pitch': 'abc'}, {'min_pitch': 'inf'}, {'max_pitch': 'inf'})]
EDGES += [('BLDC', {'inverter': {'voltage_nominal': volts}}) for volts in (None, 'abc', 'inf', '0', '-24', '12')]
EDGES += [(kind, {'battery': {'resistance': ohms}}) for kind in ('PMSM', 'BLDC') for ohms in ('5', '1e308')]
EDGES += [('BLDC', {'battery': None})]


def moment(kind):
    """A restart at speed with a battery asked to be more than full, commands that are no number, and an empty battery."""
    air, tilts, blades = (1.2, 1.5e-5), [90.0, None, 80.0, None], [None] * 4
    steady = 'names', [0.7, 0.6, 0.8, 0.5], [3.0, 2.0, 5.0, 0.0], tilts, blades
    odd = 'places', [math.nan, math.inf, -0.2, 1.2], [math.inf, -5.0, math.nan, 4.0], tilts, [None, math.nan, 9.0, math.inf]
    start = {'rpm': 1500.0, 'I_q' if kind == 'PMSM' else 'I_m': 40.0}
    return [('initial_charge', 1.3), ('initialize', [start] * 4), ('run', *steady, None, *air), ('run', *steady, -3.0, *air),
            ('run', *odd, math.inf, *air), ('run', *steady, 4.0, *air),
            ('initial_charge', -0.2), ('initialize', [{}] * 4), ('run', *steady, 0.0, *air)]


def cases(rng, count):
    yield from captured()  # the rotors of a KP-2A and a KP-2C in flights of AerODT  # noqa: F821
    steps = 150 if count > 200 else 8  # record with --count 200: the kept answers are asked with a small count
    for kind in ('PMSM', 'BLDC'):
        for centre in (False, True):  # the delivered aircraft
            yield 'read', kind, {}, {}, ''
            yield 'fly', kind, {}, {}, centre, 0.004 if kind == 'PMSM' else 0.01, commands(rng, kind, steps)
        nameless, unweighed = Table(kind, ROTORS), Table(kind, WEIGHT)  # two faults at once
        for place, row in enumerate(nameless.rows):
            row['element'] = str(place)
        unweighed.rows = [row for row in unweighed.rows if row['parameter'] != 'mtow']
        yield 'read', kind, {ROTORS: nameless.text(rng), WEIGHT: unweighed.text(rng)}, {}, ''
        for place in ('nowhere', f'{kind}/{WEIGHT}'):
            yield 'read at', kind, place
    yield 'fly', 'BLDC', {}, {}, False, 0.01, [step for charge in (math.nan, -math.inf, 0.5)
                                               for step in (('initial_charge', charge), ('initialize', [{}] * 4))]
    for kind in ('PMSM', 'BLDC'):  # rotors that stand askew and hand over a part of their torque
        table = Table(kind, ROTORS)
        for place, row in enumerate(table.rows):
            row |= {'direction': '0.3', 'pitch': str(70 + place), 'yaw': str(10 * place)}
        yield 'fly', kind, {ROTORS: table.text(rng)}, {}, False, 0.01, moment(kind)
    for kind, parts in EDGES:
        yield 'fly', kind, {}, parts, False, 0.01, moment(kind)
    while True:
        kind = rng.choice(('PMSM', 'BLDC'))
        if rng.random() < 0.5:
            yield 'read', kind, *database(rng, kind), rng.choice(('', '', 'kp2a_v04', 'X 1'))
        else:
            yield flight(rng)


# ---- the two sides

def number(value):
    """What a flight does with a value of the database: a text there ends it, also one that looks like a number."""
    return float(value + 0.0)


class Delivered:
    def __init__(self, folder, name=''):
        module = VDT['delivery']('physic.aircraft')
        module.Aerodynamic = lambda: SimpleNamespace(load_database=lambda folder: None)  # has cases of its own
        self.aircraft = module.Aircraft()
        self.aircraft.load_database(folder, name)

    def centre(self):
        with contextlib.redirect_stdout(io.StringIO()):
            self.aircraft.adjust_cg_to_ideal()

    def values(self):
        weight, geometry = self.aircraft.db['weight'], self.aircraft.db['geometry']
        rotors = []
        for name, rotor in self.aircraft.rotors.items():
            eps = rotor['eps']
            rotors.append({
                'id': name, 'pmsm': eps.motor_type.upper() == 'PMSM', 'motor': eps.motor.db['name'],
                'inverter': (eps.inverter or eps.esc).db['name'], 'propeller': eps.propeller.db['name'],
                'direction': rotor['direction'], 'station_m': tuple(rotor[axis] for axis in STATION),
                'pitch_deg': rotor['pitch'], 'roll_deg': rotor['roll'], 'yaw_deg': rotor['yaw'],
                'throttle_actuator': rotor['throttle_actuator'], 'tiltable': rotor['is_tiltable'],
                'tilt_actuator': rotor['tilt_actuator'], 'hover_pitch_deg': rotor['mc_pitch'],
                'cruise_pitch_deg': rotor['fw_pitch'], 'runs_in_hover': rotor['mc_active'],
                'runs_in_cruise': rotor['fw_active']})
        wheels = [{'name': wheel.name, 'position_body_m': tuple(number(value) for value in wheel.r_body),
                   'spring_n_per_m': wheel.k_spring, 'compression_damping_n_s_per_m': wheel.b_compress,
                   'rebound_damping_n_s_per_m': wheel.b_rebound, 'static_friction': wheel.mu_static,
                   'dynamic_friction': wheel.mu_dynamic} for wheel in self.aircraft.gears]
        return {'id': self.aircraft.aircraft_id, 'mass_kg': number(weight['mass']),
                'inertia_kg_m2': tuple(number(weight.get(name, 0.0)) for name in ('I_xx', 'I_yy', 'I_zz', 'I_xz')),
                'centre_of_gravity_m': tuple(number(geometry['cg_' + axis]) for axis in STATION), 'rotors': rotors,
                'battery': self.aircraft.battery_bus is not None, 'wheels': wheels}

    def take_off(self, seconds):
        self.step = self.aircraft.set_timestep
        self.initial_charge = self.aircraft.set_initial_battery_soc
        self.step(seconds)
        self.initialize([{}] * len(self.aircraft.rotors))

    def initialize(self, starts):
        for rotor, start in zip(self.aircraft.rotors.values(), starts):
            rotor['eps'].initialize(initial_state=dict(start))
        self.aircraft.initialize_battery_bus()

    def charge(self, value):
        if self.aircraft.battery_bus:
            self.aircraft.battery_bus.soc = value

    def run(self, form, throttle, inflow, tilts, blades, servo, density, viscosity):
        names = list(self.aircraft.rotors)
        given = {'names': lambda values: dict(zip(names, values)), 'places': list, 'one': lambda values: values[0]}[form]
        states = {name: {key: value for key, value in (('pitch', tilt), ('blade_pitch', blade)) if value is not None}
                  for name, tilt, blade in zip(names, tilts, blades)}
        force, moment = self.aircraft.get_propulsion_forces(
            inflow=given(inflow), throttle=given(throttle), aux_current=servo,
            rotor_states={name: state for name, state in states.items() if state},
            env_state={'rho': density, 'density_kg_m3': density, 'nu': viscosity, 'kinematic_viscosity_m2s': viscosity})
        return [float(value) for value in (*force, *moment)]

    def readings(self):
        power, rotors = {}, []
        for name, value in self.aircraft.get_power_vars().items():  # the group of the converter as paths, where it stands
            power |= {f'{name}/{part}': one for part, one in value.items()} if isinstance(value, dict) else {name: value}
        for rotor in self.aircraft.rotors.values():
            rotor['eps'].logging(0.0)
            rotors.append({name: value for name, value in rotor['eps'].vars.items() if name != 'time'})
        return [{name: VDT['ordinary'](value) for name, value in part.items()}
                for part in (self.aircraft.get_battery_vars(), power, *rotors)]


class Twin:
    def __init__(self, folder, name=''):
        self.module = VDT['native']('vdt_aircraft')
        self.database = self.module.AircraftDatabase.read(folder, name)
        self.centre = self.database.move_centre_of_gravity_to_rotors

    def values(self):
        values = self.database.values()
        for wheel in values['wheels']:
            wheel['position_body_m'] = tuple(value + 0.0 for value in wheel['position_body_m'])
        return values

    def take_off(self, seconds):
        self.flown = self.module.Powertrain(self.database, seconds)
        self.step, self.initial_charge = self.flown.set_time_step, self.flown.set_initial_charge

    def initialize(self, starts):
        rotors = self.database.values()['rotors']
        names = 'rpm', 'I_q' if rotors and rotors[0]['pmsm'] else 'I_m', 'theta_m', 'converter_current'
        self.flown.initialize([[start.get(name, 0.0) for name in names] for start in starts])

    def charge(self, value):
        if self.flown.battery():
            self.flown.charge = value

    def run(self, form, throttle, inflow, tilts, blades, servo, density, viscosity):
        at = lambda values, place: values[place] if place < len(values) else 0.0  # noqa: E731
        rotors = [(at(throttle, place), at(inflow, place), tilts[place], blades[place]) for place in range(4)]
        force, moment = self.flown.run(rotors, density, viscosity, 0.0 if servo is None else servo)
        return [*force, *moment]

    def readings(self):
        return [self.flown.battery(), self.flown.power(), *self.flown.rotors()]


def refusal(error):
    text = str(error)
    if text.startswith('Aircraft database'):
        return 'refused', text.replace(str(VDT['workplace']()), '')
    if 'is not subscriptable' in text or text == 'a rotor without a name in words':
        return 'refused', 'a rotor without a name'
    if text.startswith('could not convert string to float'):
        return 'refused', 'a text where a number belongs'
    return VDT['refusal'](error)


def read(make, kind, files, parts, name):
    aircraft = make(folder_of(kind, files, parts), name)
    answers = [aircraft.values()]
    aircraft.centre()
    return [*answers, aircraft.values()]


def fly(make, kind, files, parts, centre, seconds, steps):
    aircraft = make(folder_of(kind, files, parts))
    if centre:
        aircraft.centre()
    aircraft.take_off(seconds)
    readings = aircraft.readings()
    answers = [readings, [list(part) for part in readings]]
    for name, *values in steps:
        answer = getattr(aircraft, name)(*values)
        if name in ('run', 'initialize'):
            readings = aircraft.readings()
            answers += [answer, readings if len(steps) < 10 else [VDT['fingerprint'](part) for part in readings]]
    return [*answers, readings]


def run(case):
    make = Twin if VDT['native']('vdt_aircraft') else Delivered
    what, *case = case
    try:
        if what == 'read at':
            folder_of(case[0], {}, {})
            return make(str(VDT['workplace']() / case[1])).values()
        return (read if what == 'read' else fly)(make, *case)
    except Exception as error:
        return refusal(error)
