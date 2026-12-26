"""The rigid body of the VDT delivery (fdm_6dof.py): what acts in one motion, and whole steps under given rotor loads.

`captured()` holds flights of the runtime, step by step with the loads its rotors gave (record_vdt_flights.py).
"""
import csv
import functools
import math
from pathlib import Path
import runpy
from types import SimpleNamespace
import warnings

VDT = runpy.run_path(str(Path(__file__).resolve().parents[1] / 'vdt_delivery.py'))
amount, near = VDT['amount'], VDT['near']
warnings.filterwarnings('ignore', category=RuntimeWarning)  # numpy speaks up for what is not a number
COMPARE_INPUTS = False
STATES = ('u', 'v', 'w', 'p', 'q', 'r', 'phi', 'theta', 'psi', 'x', 'y', 'z')
SURFACES = ('ail', 'lrv', 'rrv')
BLEND = (18.0, 34.0)  # of the runtime
SEOUL = (37.527277, 126.923753, 0.3)
AIR = ('altitude_m', 'temperature_k', 'pressure_pa', 'density_kg_m3', 'gravity_mps2', 'speed_of_sound_ms',
       'dynamic_viscosity_pas', 'kinematic_viscosity_m2s', 'density_altitude_m')


@functools.lru_cache(maxsize=None)
def built(name):
    """Mass, Ixx, Iyy, Izz, Ixz and the wheels of a delivered aircraft."""
    def rows(file):
        with open(VDT['DELIVERED'] / name / file, encoding='utf-8-sig', newline='') as text:
            return list(csv.DictReader(text))
    weight = {row['parameter']: float(row['value']) for row in rows('2_weight.csv')}
    cg = next([float(row[axis]) for axis in 'xyz'] for row in rows('1_geometry.csv') if row['element'] == 'cg')
    wheels = [(row['name'], (-(float(row['x']) - cg[0]), float(row['y']) - cg[1], -(float(row['z']) - cg[2])),
               *(float(row[key]) for key in ('spring_coeff', 'damping_coeff', 'damping_coeff_rebound', 'static_friction')))
              for row in rows('6_landing_gear.csv')]
    return tuple(weight[key] for key in ('mtow', 'ixx', 'iyy', 'izz', 'ixz')), wheels


# ---- made inputs

def aircraft(rng):
    """A delivered aircraft, now and then with another mass, other wheels or none."""
    name = rng.choice(('kp2a_v05', 'kp2b_v23'))
    mass, wheels = built(name)
    if rng.random() < 0.3:
        mass = tuple(near(rng, value) for value in mass)
    if rng.random() < 0.03:  # without some of its inertia
        mass = (mass[0], *rng.choice(((0.0, 0.0, 0.0, 0.0), (0.0, 0.0, 0.0, mass[4]), (0.0, *mass[2:4], 0.0))))
    if rng.random() < 0.2:
        wheels = [(wheel[0], tuple(near(rng, value) for value in wheel[1]), *(near(rng, value) for value in wheel[2:]))
                  for wheel in wheels[:rng.randint(0, 4)]]
    return name, mass, wheels


def motion(rng, wheels):
    """Standing, hovering, on the wing, tumbling, and with the nose straight up."""
    speed, turn, lean = rng.choice(((0.0, 0.0, 0.0), (0.02, 0.01, 0.02), (3.0, 0.3, 0.2), (15.0, 1.0, 0.6), (70.0, 4.0, 4.0)))
    moves = [amount(rng, -speed, speed) for _ in range(3)] + [amount(rng, -turn, turn) for _ in range(3)]
    if rng.random() < 0.3:
        moves[:3] = [amount(rng, 0, 70), rng.gauss(0, 1), rng.gauss(0, 3)]
    angles = [amount(rng, -lean, lean), amount(rng, -lean, lean), amount(rng, -7, 7)]
    if rng.random() < 0.05:
        angles[1] = rng.choice((-1, 1)) * (math.pi / 2 + rng.choice((0.0, 0.99e-4, 1.0005e-4, rng.gauss(0, 1e-4))))
    if rng.random() < 0.02:
        moves[:3] = [rng.uniform(-3, 3) * 1e-161 for _ in range(3)]  # so slow that the square is rounded away
    lowest = -max([wheel[1][2] for wheel in wheels], default=0.0)
    height = rng.choice((lowest + amount(rng, -0.05, 0.05), lowest + amount(rng, -0.05, 0.3), -amount(rng, 0, 600),
                         -amount(rng, 0, 15000)))
    return [*moves, *angles, amount(rng, -3e3, 3e3), amount(rng, -3e3, 3e3), height]


def push(rng, mass):
    """Force and moment of the rotors: none, about the weight, pulling forward, or a jolt."""
    weight = 9.8 * mass
    kind = rng.random()
    if kind < 0.1:
        return (0.0, 0.0, 0.0), (0.0, 0.0, 0.0)
    if kind < 0.15:  # what they lift is hardly anything: the thrust shown is their pull
        return (weight * rng.uniform(0, 0.3), 0.0, rng.choice((0.0, -0.5, 0.5))), (0.0, 0.0, 0.0)
    if kind < 0.8:
        force = weight * rng.uniform(0, 0.3), weight * rng.gauss(0, 0.01), -weight * rng.uniform(0.0, 1.3)
        return force, tuple(weight * rng.gauss(0, 0.02) for _ in range(3))
    return tuple(amount(rng, -2 * weight, 2 * weight) for _ in range(3)), tuple(amount(rng, -weight, weight) for _ in range(3))


def commands(rng):
    """Some of the actuators' commands."""
    ranges = {**{f'throttle{i}': (0, 1) for i in range(1, 5)}, **{name: (-25, 25) for name in SURFACES},
              'tilt_L': (0, 95), 'tilt_R': (0, 95)}
    chosen = rng.sample(sorted(ranges), rng.choice((0, 1, 3, 6, 9)))
    return {name: amount(rng, *ranges[name]) for name in chosen}


def wind(rng):
    return rng.choice(((0.0, 0.0, 0.0), (3.0, -2.0, 0.3), tuple(amount(rng, -15, 15) for _ in range(3))))


def edges():
    """A wind and an aircraft just as slow as something may be that has a direction, a little faster, and a step without end."""
    craft, nothing = ('kp2b_v23', *built('kp2b_v23')), (0.0, 0.0, 0.0)
    for slow, seconds, orders in ((1e-9, 0.01, {}), (1.0005e-9, 0.01, {}), (3.0, math.nan, {'tilt_L': 40.0, 'tilt_R': 60.0})):
        start = [-slow, *(0.0,) * 10, -50.0]
        yield 'flight', craft, start, SEOUL, None, [(start, (slow, 0.0, 0.0), seconds, orders, nothing, nothing, 0.0)]


def initial_values(rng):
    """0_initial.csv, now and then with a word in it, without a column or with nothing at all."""
    names = [*STATES, 'lat_deg', 'lon_deg', 'alt_m', ' theta ', 'phi', 'rotor1_rpm', 'wind_n', 'note']
    rows = [('parameter', 'value', 'unit')] + [(name, VDT['as_text'](rng, rng.uniform(-9, 9)), 'm')
                                               for name in rng.sample(names, rng.randint(1, 20))]
    kind = rng.random()
    if kind < 0.3:
        row = rng.randrange(1, len(rows))
        rows[row] = (rows[row][0], rng.choice(('abc', '', 'inf', ' 7 ', '1.2.3')), 'm')
    elif kind < 0.4:
        rows = [row[1:] if rng.random() < 0.5 else row[:1] for row in rows]
    elif kind < 0.45:
        return b''
    return VDT['dressed'](rng, rows, ('\n', '\r\n'))


def recorded(flight, kind, steps):
    name = flight['aircraft']
    return kind, (name, *built(name)), steps[0][0], flight['origin'], BLEND, steps


def cases(rng, count):
    flights = captured()
    if count >= 2000:
        for flight in flights:
            yield recorded(flight, 'flight', flight['steps'])
    yield from edges()
    while True:
        if flights and rng.random() < 0.4:
            flight = rng.choice(flights)
            first = rng.randrange(len(flight['steps']) - 20)
            yield recorded(flight, 'flight', flight['steps'][first:first + 20])
            yield recorded(flight, 'stage', flight['steps'][first:first + 1])
        craft = aircraft(rng)
        start = motion(rng, craft[2])
        origin = SEOUL if rng.random() < 0.7 else (amount(rng, -90, 90), amount(rng, -180, 180), amount(rng, -100, 5000))
        kind = rng.choice(('stage', 'stage', 'flight'))
        steps, blow, loads = [], wind(rng), push(rng, craft[1][0])
        seconds = rng.choice((0.01, 0.01, 0.005, 0.0025, 0.0, amount(rng, 1e-3, 0.03)))
        for _ in range(1 if kind == 'stage' else rng.choice((1, 3, 12))):
            if rng.random() < 0.2:
                blow = wind(rng)
            if rng.random() < 0.3:
                loads = push(rng, craft[1][0])
            if rng.random() < 0.1:
                seconds = rng.choice((0.01, 0.0025, 1e-4))
            steps.append((start, blow, seconds, commands(rng), *loads, rng.choice((0.0, amount(rng, 0, 500)))))
        yield kind, craft, start, origin, rng.choice((None, BLEND)), steps
        if rng.random() < 0.2:
            yield 'file', initial_values(rng)


# ---- the two sides

@functools.lru_cache(maxsize=None)
def fdm(name):
    """The delivery's rigid body with rotors that only pass on what they are asked and given."""
    body = VDT['delivery']('physic.fdm_6dof').FDM6DOF(dt=0.01)
    body.log_dt = 1e12
    body.aircraft.load_database(str(VDT['DELIVERED'] / name), aircraft_id=name)
    body.load_ic_from_file(str(VDT['DELIVERED'] / name / '0_initial.csv'))

    def nothing(*args, **kwargs):
        pass

    for rotor in body.aircraft.rotors.values():
        rotor['eps'] = SimpleNamespace(set_timestep=nothing, initialize=nothing, logging=nothing, vars={})
    body.aircraft.get_battery_vars = dict
    return body


class Delivered:
    def __init__(self, name, mass, wheels, seconds):
        import numpy
        self.array = numpy.array
        self.fdm = body = fdm(name)
        body.dt = seconds
        body.aircraft.db['weight'] = dict(zip(('mass', 'I_xx', 'I_yy', 'I_zz', 'I_xz'), mass))
        gear = VDT['delivery']('physic.gear').LandingGear
        body.aircraft.gears = [gear(*wheel, 0.5) for wheel in wheels]
        body.aircraft.get_power_vars = dict

    def initialize(self, state, origin):
        self.fdm.initialize(dict(zip(STATES, state)) | dict(zip(('lat_deg', 'lon_deg', 'alt_m'), origin)))

    def blend(self, blend):
        vars(self.fdm.aircraft.aero).pop('get_aero_state', None)
        if blend:
            from engine.dynamics.vdt.runtime import VdtRuntime
            VdtRuntime._connect_rate_axes(SimpleNamespace(plant=SimpleNamespace(fdm=self.fdm),
                                                          model=SimpleNamespace(incidence_blend_deg=blend)))

    def set(self, blow, seconds, orders):
        self.fdm.wind = self.array(blow, dtype=float)
        self.fdm._sync_wind_metadata_from_vector()
        self.fdm.dt = seconds
        self.fdm.set_controls(orders)

    def step(self, force, moment, loss):
        asked = []

        def rotors(inflow, throttle, rotor_states, aux_current, env_state):
            asked.extend((inflow, aux_current, {name: env_state[name] for name in AIR}))
            return self.array(force), self.array(moment)

        self.fdm.aircraft.get_propulsion_forces = rotors
        self.fdm.aircraft.get_power_vars = lambda: {'power_loss': loss}
        self.fdm.run()
        return asked

    def stage(self, state, force, moment):
        body = self.fdm
        body._F_prop, body._M_prop = self.array(force), self.array(moment)
        rate = [float(value) for value in body.run_dynamic(0.0, state)]
        group = {name: {key: VDT['ordinary'](value) for key, value in body.vars[name].items()}
                 for name in ('force', 'moment', 'gear')}
        return {'rate': rate, 'force': tuple(group['force'][key] for key in ('Fx', 'Fy', 'Fz')),
                'moment': tuple(group['moment'][key] for key in 'LMN'),
                'aero_force': tuple(group['force'][key] for key in ('Fx_aero', 'Fy_aero', 'Fz_aero')),
                'aero_moment': tuple(group['moment'][key] for key in ('L_aero', 'M_aero', 'N_aero')), **group['gear']}

    def motion(self):
        return [float(self.fdm.states[name]) for name in STATES]

    def readings(self, loss):
        held = self.fdm.vars
        groups = {name: held[name] for name in ('state', 'kine', 'force', 'moment', 'aero')}
        groups['prop'] = {'thrust': held['prop']['thrust']}
        # The pitch of the blades belongs to the rotors, which only vdt_flight_dynamics.py has.
        groups['act'] = {name: value for name, value in held['act'].items() if not name.startswith('prop_pitch')}
        groups['env'] = held['env']
        groups |= {f'systems/{name}': values for name, values in held['systems'].items()}
        groups['gear'] = held['gear']
        return held['time'], {name: {key: VDT['ordinary'](value) for key, value in values.items()}
                              for name, values in groups.items()}


class Twin:
    def __init__(self, name, mass, wheels, seconds):
        self.body = VDT['native']('vdt_rigid_body').RigidBody(self.aerodynamics(name), mass, wheels, seconds)
        self.orders = {}

    @staticmethod
    @functools.lru_cache(maxsize=None)
    def aerodynamics(name):
        return VDT['native']('vdt_rigid_body').Aerodynamics.read(str(VDT['DELIVERED'] / name))

    def initialize(self, state, origin):
        self.body.initialize(state, origin)
        self.orders = {}

    def blend(self, blend):
        self.body.set_rate_axis_blend(blend)

    def set(self, blow, seconds, orders):
        self.orders.update(orders)
        held = self.orders.get
        self.body.set_wind(blow)
        self.body.set_step_seconds(seconds)
        self.body.set_commands([held(f'throttle{i}', 0.0) for i in range(1, 5)], [held(name, 0.0) for name in SURFACES],
                               (held('tilt_L', 0.0), held('tilt_R', 0.0)))

    def step(self, force, moment, loss):
        _, inflow, current, air = self.body.begin_step()
        self.body.finish_step(force, moment)
        return [inflow, current, air]

    def stage(self, state, force, moment):
        return self.body.stage_at(state, force, moment)

    def motion(self):
        return self.body.motion()

    def readings(self, loss):
        return self.body.time_s, self.body.readings(loss)


def values_read(content):
    """What is taken over from a file, and whether something was wrong with it."""
    twin = VDT['native']('vdt_rigid_body')
    if twin:
        motion, origin, fault = twin.read_start(content.decode('utf-8'))
        return motion, origin, fault != ''
    module, said = VDT['delivery']('physic.fdm_6dof'), []
    body, before = module.FDM6DOF(), module.print
    module.print = said.append
    body.load_ic_from_file(str(VDT['written']('0_initial.csv', content)))
    module.print = before
    held = body._ic.get
    origin = tuple(float(held(name, 0.0)) for name in ('lat_deg', 'lon_deg', 'alt_m'))
    return [float(held(name, 0.0)) for name in STATES], origin, said[0].startswith('Error')


def run(case):
    if case[0] == 'file':
        return values_read(case[1])
    kind, craft, start, origin, blend, steps = case
    body = (Twin if VDT['native']('vdt_rigid_body') else Delivered)(*craft, steps[0][2])
    answers = []
    try:
        body.blend(None)
        body.initialize(start, origin)
        answers.append(body.readings(0.0))
        body.blend(blend)
        for state, blow, seconds, orders, force, moment, loss in steps:
            body.set(blow, seconds, orders)
            if kind == 'stage':
                answers.append(body.stage(state, force, moment))
            else:
                asked = body.step(force, moment, loss)
                answers.append((asked, body.motion()) if len(steps) < 100 else
                               VDT['fingerprint']({**dict(enumerate([*asked[:2], *asked[2].values(), *body.motion()]))}))
        if kind == 'flight':
            answers.append(body.readings(steps[-1][-1]))
    except Exception as error:
        answers.append(('refused', type(error).__name__, str(error)))
    return answers
