"""A whole aircraft of the VDT delivery in flight (fdm_6dof.py, `run`): its rigid body, and its rotors on their battery.

`captured()` holds the flights of cases/vdt_rigid_body.py, of which the motions, the wind and the commands are flown here.
"""
import csv
import functools
import io
import math
from pathlib import Path
import runpy
import warnings

VDT = runpy.run_path(str(Path(__file__).resolve().parents[1] / 'vdt_delivery.py'))
amount = VDT['amount']
warnings.filterwarnings('ignore', category=RuntimeWarning)  # numpy speaks up for what is not a number
COMPARE_INPUTS = False
STATES = ('u', 'v', 'w', 'p', 'q', 'r', 'phi', 'theta', 'psi', 'x', 'y', 'z')
SURFACES = ('ail', 'lrv', 'rrv')
ROTORS = '3_propulsion_rotors.csv'
SEOUL = (37.527277, 126.923753, 0.3)
# Height of the centre of gravity above the wheels, speed of the propellers in hover, and whether blades can be turned.
AIRCRAFT = {'kp2a_v05': (0.02, 2000.0, True), 'kp2b_v23': (0.3, 6000.0, False)}


# ---- made inputs

def wiring(rng, name):
    """The rotors on other actuators, fixed ones that tilt, and under other names."""
    rows = list(csv.DictReader(io.StringIO((VDT['DELIVERED'] / name / ROTORS).read_text(encoding='utf-8-sig'))))
    for row in rows:
        if rng.random() < 0.5:
            row['throttle_actuator'] = rng.choice(('throttle1', 'throttle2', 'throttle3', 'throttle4', 'power'))
        if rng.random() < 0.5:
            row['is_tiltable'] = rng.choice(('True', 'False'))
            row['tilt_actuator'] = rng.choice(('tilt_L', 'tilt_R', 'none', 'tilt_rear'))
            row['mc_pitch'] = str(rng.choice((90.0, rng.uniform(0, 95))))
    if rng.random() < 0.3:
        rows[rng.randrange(len(rows))]['element'] = 'tail'
    return VDT['dressed'](rng, [list(rows[0]), *(list(row.values()) for row in rows)], ('\n', '\r\n'))


def commands(rng, held, turnable):
    """The commands of a step: throttles and tilts that drift, surfaces that jump, now and then something odd."""
    for name, value in held.items():
        spread = 0.02 if name.startswith('throttle') else 1.0
        held[name] = value + rng.gauss(0, spread)
    given = {name: value for name, value in held.items() if turnable or not name.startswith('prop_pitch')}
    if rng.random() < 0.05:
        given[rng.choice(list(given))] = amount(rng, 0, 1)
    return given


def flight(rng, recorded):
    name = rng.choice(tuple(AIRCRAFT))
    standing, speed, turnable = AIRCRAFT[name]
    step, electrical = rng.choice(((0.01, 1), (0.01, 3), (0.0025, 1), (0.02, 2)))
    if recorded and rng.random() < 0.6:
        # The commands of a flight from the middle of it, with rotors that turn as in hover.
        made = rng.choice(recorded)
        name = made['aircraft']
        first = rng.randrange(len(made['steps']) - 20)
        part = made['steps'][first:first + rng.choice((2, 10, 20))]
        start, origin = part[0][0], made['origin']
        steps = [(blow, orders) for _, blow, _, orders, *_ in part]
        speed = AIRCRAFT[name][1]
    else:
        still = rng.random() < 0.3
        start = [0.0] * 6 + [0.0, 0.0, rng.uniform(-3, 3), 0.0, 0.0, -standing] if still else [
            rng.uniform(-5, 60), *(rng.gauss(0, 2) for _ in range(2)), *(rng.gauss(0, 0.2) for _ in range(5)),
            rng.uniform(-3, 3), rng.uniform(-900, 900), rng.uniform(-900, 900), -rng.uniform(0, 600)]
        origin = SEOUL if rng.random() < 0.7 else (rng.uniform(-90, 90), rng.uniform(-180, 180), rng.uniform(0, 3000))
        blow = rng.choice(((0.0, 0.0, 0.0), tuple(rng.gauss(0, 5) for _ in range(3))))
        tilt = rng.uniform(0, 95)
        held = {**{f'throttle{i}': rng.uniform(0, 1) for i in range(1, 5)},
                **{surface: rng.uniform(-20, 20) for surface in SURFACES}, 'tilt_L': tilt, 'tilt_R': tilt,
                **{f'prop_pitch{i}': rng.uniform(5, 30) for i in range(1, 5)}}
        if rng.random() < 0.4:  # one command for the blades of all rotors, or of those without one of their own
            held['prop_pitch'] = rng.uniform(5, 30)
        for i in rng.sample(range(1, 5), rng.choice((0, 0, 1, 4))):
            del held[f'prop_pitch{i}']
        steps = [(blow, commands(rng, held, turnable)) for _ in range(rng.choice((2, 10, 20)))]
    turning = rng.choice((0.0, rng.uniform(0.3, 1.2)))
    rotors = [tuple(turning * value * rng.uniform(0.9, 1.1) for value in (speed, 60.0, 3.0, 60.0)) for _ in range(4)]
    changed, centre = wiring(rng, name) if rng.random() < 0.2 else None, rng.random() < 0.2
    charge = rng.choice((1.0, rng.uniform(0.02, 1)))
    # As in AerODT's runtime: every rotor in an inflow of its own, and a push of the ground beside those of the rotors.
    flow = [rng.uniform(-5, 70) for _ in range(4)], *(tuple(rng.gauss(0, 100) for _ in range(3)) for _ in range(2))
    return name, changed, centre, step, electrical, start, origin, rotors, charge, steps, flow if rng.random() < 0.3 else None


def cases(rng, count):
    recorded = captured('vdt_rigid_body')  # noqa: F821
    while True:
        yield flight(rng, recorded)


# ---- the two sides

def folder_of(name, rotors):
    """The database of an aircraft, with other `rotors` if there are any."""
    if rotors is None:
        return str(VDT['DELIVERED'] / name)
    for path in (VDT['DELIVERED'] / name).rglob('*'):
        if path.is_file():
            VDT['written'](path.relative_to(VDT['DELIVERED']), rotors if path.name == ROTORS else path.read_bytes())
    return str(VDT['workplace']() / name)


def flat(tree, before=''):
    """The readings under one name each, as the readings of the twin."""
    for name, value in tree.items():
        if isinstance(value, dict):
            yield from flat(value, f'{before}{name}/')
        else:
            yield before + name, VDT['ordinary'](value)


class Delivered:
    def __init__(self, folder, name, centre):
        self.fdm = VDT['delivery']('physic.fdm_6dof').FDM6DOF(dt=0.01)
        self.fdm.log_dt = 1e12
        self.fdm.aircraft.load_database(folder, aircraft_id=name)
        self.fdm.load_ic_from_file(str(Path(folder) / '0_initial.csv'))
        if centre:
            self.fdm.aircraft.adjust_cg_to_ideal()

    def begin(self, start, origin, rotors, charge, step, electrical, flow):
        body = self.fdm
        body.dt = step
        body.set_initial_battery_soc(charge)
        kind = next(iter(body.aircraft.rotors.values()))['eps'].motor_type
        names = ('rpm', 'I_q' if kind == 'PMSM' else 'I_m', 'theta_m', 'converter_current')
        body.initialize({**dict(zip(STATES, start)), **dict(zip(('lat_deg', 'lon_deg', 'alt_m'), origin)),
                         **{f'{rotor}_{name}': value for rotor, values in zip(body.aircraft.rotors, rotors)
                            for name, value in zip(names, values)}})
        body.aircraft.set_timestep(step / electrical)
        vars(body.aircraft).pop('get_propulsion_forces', None)
        whole = body.aircraft.get_propulsion_forces

        def subcycled(**given):
            if flow:
                given['inflow'] = dict(zip(body.aircraft.rotors, flow[0]))
            for _ in range(electrical - 1):
                whole(**given)
            force, moment = whole(**given)
            return (force + flow[1], moment + flow[2]) if flow else (force, moment)

        body.aircraft.get_propulsion_forces = subcycled

    def step(self, blow, orders):
        import numpy
        self.fdm.wind = numpy.array(blow, dtype=float)
        self.fdm._sync_wind_metadata_from_vector()
        self.fdm.set_controls(orders)
        self.fdm.run()

    def motion(self):
        return [float(self.fdm.states[name]) for name in STATES]

    def readings(self):
        return {name: value for name, value in flat(self.fdm.vars) if not name.startswith('aircraft/')}  # its name and folder


class Twin:
    def __init__(self, folder, name, centre):
        self.flight = VDT['native']('vdt_flight_dynamics').FlightDynamics(folder, 0.01, centre)
        self.motion = self.flight.motion

    def begin(self, start, origin, rotors, charge, step, electrical, flow):
        self.orders, self.electrical, self.flow = {}, electrical, flow
        self.flight.set_steps(step, step)
        self.flight.set_initial_charge(charge)
        self.flight.initialize(start, origin, rotors)
        self.flight.set_steps(step, step / electrical)

    def step(self, blow, orders):
        self.orders.update(orders)
        held = self.orders.get
        self.flight.set_wind(blow)
        self.flight.set_commands([held(f'throttle{i}', 0.0) for i in range(1, 5)], [held(name, 0.0) for name in SURFACES],
                                 (held('tilt_L', 0.0), held('tilt_R', 0.0)), [held(f'prop_pitch{i}') for i in range(1, 5)],
                                 held('prop_pitch'))
        if self.flow:
            self.flight.step_with(self.electrical, *self.flow)
        else:
            self.flight.step(self.electrical)

    def readings(self):
        return {f'{group}/{name}'.lstrip('/'): value for group, values in self.flight.readings().items()
                for name, value in values.items()}


def side():
    return Twin if VDT['native']('vdt_flight_dynamics') else Delivered


@functools.lru_cache(maxsize=None)
def delivered(name, centre):
    return side()(folder_of(name, None), name, centre)


def run(case):
    name, rotors, centre, step, electrical, start, origin, turning, charge, steps, flow = case
    aircraft = delivered(name, centre) if rotors is None else side()(folder_of(name, rotors), name, centre)
    aircraft.begin(start, origin, turning, charge, step, electrical, flow)
    answers = [aircraft.motion(), dict(sorted(aircraft.readings().items()))]
    try:
        for blow, orders in steps:
            aircraft.step(blow, orders)
            answers.append((aircraft.motion(), VDT['fingerprint'](dict(sorted(aircraft.readings().items())))))
    except Exception as error:
        return [*answers, ('refused', type(error).__name__, str(error))]
    return [*answers, dict(sorted(aircraft.readings().items()))]
