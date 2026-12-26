"""engine/simulation/vdt_electric.py: the pack, the inverters and the motors of a KP-2, alone and as one power train."""
import functools
import math
from pathlib import Path
import shutil
import tempfile
import xml.etree.ElementTree as ET

COMPARE_INPUTS = False
AIRCRAFT = ('kp2a_v04', 'kp2c_v21')
# The files of each aircraft's power train.
PARTS = {'kp2a_v04': ('motor_EMRAX348', 'bat_INR217', 'prop_X57CR18'), 'kp2c_v21': ('motor_KDE5215', 'bat_NSR35', 'prop_XOAR15x7j')}
PACK = ('cell_series', 'module_series', 'pack_number', 'cell_parallel', 'module_parallel', 'cell/table', 'cell/capacity',
        'cell/crate_max', 'cell/cutoffvoltage', 'cell/resistance', 'cell/heat_capacity', 'cell/heat_transfer', 'soc')
MOTOR = ('motor_type', 'resistance', 'inductance', 'kv', 'kt', 'current_peak', 'voltage_max', 'torque_peak', 'gear_efficiency',
         'fric_coeff', 'current_idle', 'power', 'power_peak', 'inertia', 'rpm_max')
INVERTER = ('Resistance', 'CurrentMax', 'VoltageMax', 'MinPWM', 'MaxPWM')
# What the runtime, the flight layer and the tests read of a pack and of a drive besides the telemetry.
PACK_NUMBERS = ('soc', 'enabled', 'voltage', 'cell_v', 'cutoff', 'power_w')
DRIVE_NUMBERS = ('imax', 'bus_a', 'bus_budget_a', 'duty_limit')


def cases(rng, count):
    kinds = (axial, axial, current_budget, power_limit, pack, pack, drive, drive, drive, held, starved, flight, flight)
    for _ in range(60):  # ahead of the slow edges, because the kept record is only as long as a second and a half
        yield rng.choice(kinds)(rng, [(name, ()) for name in AIRCRAFT])
    yield from edges()
    # A few aircraft with other parts, each flown many times: making one means writing its files.
    fleet = [(AIRCRAFT[0], ()), (AIRCRAFT[1], ()), *(changed_aircraft(rng) for _ in range(max(4, min(40, count // 60))))]
    while True:
        yield rng.choice(kinds)(rng, fleet)


def run(case):
    from engine.simulation import vdt_electric
    kind, *arguments = case
    if kind == 'constant':
        return vdt_electric.W_PER_FTLB_S
    if kind == 'pack':
        return run_pack(vdt_electric, *arguments)
    if kind == 'drive':
        return run_drive(vdt_electric, *arguments)
    if kind == 'flight':
        return run_flight(vdt_electric, *arguments)
    return getattr(vdt_electric, kind)(*arguments)


def answer(function, *arguments):
    """The answer, or the error: the object goes on being used after one."""
    try:
        return function(*arguments)
    except (ValueError, IndexError, ZeroDivisionError, OverflowError, TypeError) as error:
        return type(error).__name__, str(error)


# ---- the parts

@functools.lru_cache(maxsize=None)
def package():
    from models import vdt_kp2
    return vdt_kp2.PACKAGE


def edited(root, changes):
    """An element with other texts; None takes the element away, a new name adds one."""
    for path, text in changes:
        parent = root.find(path.rpartition('/')[0]) if '/' in path else root
        node = root.find(path)
        if text is None:
            if node is not None:
                parent.remove(node)
        elif node is None:
            ET.SubElement(parent, path.rpartition('/')[2]).text = text
        else:
            node.text = text
    return root


@functools.lru_cache(maxsize=None)
def aircraft(identifier, changes):
    """The model of a package whose files were edited: ((file, ((path, text), ...)), ...)."""
    from models import vdt_kp2
    if not changes:
        return vdt_kp2.definition(identifier)
    with tempfile.TemporaryDirectory() as folder:
        for path in package().rglob('*.xml'):
            target = Path(folder) / path.relative_to(package())
            target.parent.mkdir(parents=True, exist_ok=True)
            wanted = [change for file, edits in changes if file == path.stem for change in edits]
            if wanted:
                ET.ElementTree(edited(ET.parse(path).getroot(), wanted)).write(target, encoding='utf-8')
            else:
                shutil.copyfile(path, target)
        return vdt_kp2.Kp2Definition(identifier, Path(folder))


def pack_state(battery):
    return [getattr(battery, name) for name in PACK_NUMBERS]


def run_pack(vdt_electric, file, changes, steps):
    battery = vdt_electric.Battery(edited(ET.parse(package() / 'engine' / f'{file}.xml').getroot(), changes))
    told = [pack_state(battery), battery.telemetry()]
    for name, *arguments in steps:
        if name in ('soc', 'enabled'):
            setattr(battery, name, *arguments)
        else:
            told.append(answer(getattr(battery, name), *arguments))
        told.append((pack_state(battery), battery.telemetry()))
    return told


def run_drive(vdt_electric, identifier, changes, steps):
    drive = vdt_electric.ElectricDrive(aircraft(identifier, changes))
    told = [drive.telemetry()]
    for name, *arguments in steps:
        if name in ('bus_budget_a', 'duty_limit'):
            setattr(drive, name, *arguments)
            continue
        if name == 'near':  # an advance at a share of the speed that is asked for
            name, arguments = 'advance', [drive.telemetry()['target_rpm'] * arguments[0], *arguments[1:]]
        told.append(answer(getattr(drive, name), *arguments))
        if name != 'available_rps':
            told.append((drive.telemetry(), [getattr(drive, number) for number in DRIVE_NUMBERS]))
    return told


def run_flight(vdt_electric, identifier, changes, soc, dt, periods):
    """Four drives on one pack as the runtime runs them; a small propeller model answers with the next speed and load."""
    model = aircraft(identifier, changes)
    battery = vdt_electric.Battery(model.battery)
    battery.soc = soc
    battery.advance(0., 0., 20.)
    drives = [vdt_electric.ElectricDrive(model) for _ in range(4)]
    power_scale = float(model.motor.findtext('power', '0'))
    speeds, told = [0.] * 4, []
    for thrusts, axial_mps, density, blade, reserve_v, duty_limits, ambient_c in periods:
        if reserve_v is not None:
            weights = [thrust ** 1.5 for thrust in thrusts]
            total, budget = sum(weights), battery.discharge_budget(reserve_v)
            for one, share in zip(drives, weights):
                one.bus_budget_a = budget * share / total if total else 0.
        for one, thrust, limit in zip(drives, thrusts, duty_limits):
            one.duty_limit = limit
            one.demand(thrust, axial_mps, density, blade)
        told.append(drives[0].available_rps(axial_mps, density, blade, battery.voltage, duty_limits[0]))
        for _ in range(5):
            supply = battery.voltage if battery.enabled else 0.
            for i, one in enumerate(drives):
                rps = speeds[i]
                omega = rps * 2 * math.pi
                load_w = density * rps**3 * model.diameter**5 * model.cp(axial_mps / (max(.01, rps) * model.diameter), blade)
                shaft_w = one.advance(rps * 60, load_w, supply, dt) * power_scale
                torque = (shaft_w - load_w) / max(1., omega)
                speeds[i] = max(0., rps + torque / model.prop_inertia * dt / (2 * math.pi))
            battery.advance(sum(one.bus_a for one in drives), dt, ambient_c)
        told.append((speeds[:], [one.telemetry() for one in drives], battery.telemetry(),
                     None if reserve_v is None else battery.discharge_limit_w(reserve_v)))
    return told


# ---- cases that are always there

def edges():
    yield 'constant',
    yield 'rotor_axial_speed', (1, 2, 3), (0, 0, 0), (0, 0, 0), 1, 0
    yield 'rotor_axial_speed', [math.nan, 0., 0.], (0., 0., 0.), (0., 0., 0.), 0., 1.
    for resistance in (.0015, 0., -1.):
        for ocv in (3.5, 2.8, 2., math.nan):
            yield 'discharge_current_a', ocv, resistance, 48., 8400., 2.8, .01
            yield 'terminal_limit_w', ocv, resistance, 210., 48., 5000.
    yield 'terminal_limit_w', 3.5, .0015, 210., 0., 5000.
    yield 'terminal_limit_w', 3.5, .0005, 210., 48., 1e6
    yield 'terminal_limit_w', 3.5, 0., 210., 0., 5000.
    steps = [('advance', 100., .004, 15.), ('discharge_budget', .01), ('discharge_limit_w', .01), ('advance', 1e9, .004, 15.),
             ('advance', -5., .004, 15.), ('advance', math.nan, .004, 15.), ('soc', 0.), ('advance', 100., .004, 15.),
             ('discharge_limit_w', .01), ('soc', .5), ('enabled', True), ('discharge_limit_w', .01), ('advance', 10., 36000., 15.),
             ('enabled', False), ('discharge_limit_w', 0.), ('soc', math.nan), ('advance', 10., .004, 15.), ('soc', 7.), ('soc', 1),
             ('advance', 10, 1, 20)]
    for _, file, _ in PARTS.values():
        yield 'pack', file, [], steps
        for key in PACK:
            for text in (None, '0', '', '-1', 'x', ' nan ', 'inf', '1e-3'):
                yield 'pack', file, [(key, text)], steps[:4]
        for table in ('0 3\n1 4', '0 3', '', '0 3\n0 4', '0 1 2\n0 3 4\n1 4 5', '0 3\n1'):
            yield 'pack', file, [('cell/table/tableData', table)], steps[:3]
        yield 'pack', file, [('cell/resistance', '0'), ('cell/heat_capacity', '0')], steps[:3]
        yield 'pack', file, [('cell/table/tableData', '0 3\n1 4'), ('cell/cutoffvoltage', '3.5'), ('soc', '.5')], steps[:3]  # exactly at the cutoff
        yield 'pack', file, [('cell/capacity', 'inf'), ('cell_parallel', '0')], steps[:3]
    still = [('demand', 900., 0., 1.225, 0.), ('advance', 0., 0., 800., .004), ('advance', 10., 5., 800., .004), ('advance', 0., 0., 0., .004),
             ('demand', 0., 0., 1.225, 0.), ('advance', 900., 4000., 800., .004), ('demand', .0001, 0., 1.225, 5.), ('demand', -5., 0., 1.225, 5.),
             ('demand', 9e9, 0., 1.225, 0.), ('advance', 100., 10., 800., .004), ('bus_budget_a', 0.), ('advance', 100., 10., 800., .004),
             ('bus_budget_a', math.nan), ('advance', 100., 10., 800., .004), ('duty_limit', 0.), ('advance', 100., 10., 800., .004),
             ('available_rps', 0., 1.225, 0., 800., 0.), ('available_rps', 0., 1.225, 0., 800., 0), ('available_rps', 0., 1.225, 0., 800.),
             ('available_rps', 5., 1.225, 10., 0.), ('available_rps', 5., 1.225, 10., 800., math.nan), ('demand', math.nan, 0., 1.225, 0.),
             ('advance', 100., math.nan, 800., .004), ('advance', math.nan, 10., 800., .004), ('advance', 100., 10., math.nan, .004),
             ('demand', 500., math.nan, 1.225, 0.), ('available_rps', math.nan, 1.225, 0., 800.), ('advance', 100., 10., 800., 0.)]
    # Above and below 0.01 rad/s of the shaft and exactly there, exactly at the share of the duty that counts as the limit,
    # and a supply that is no number while the current is limited.
    creep = .01 / (2 * math.pi / 60)
    limits = [('demand', 900., 0., 1.225, 0.), *(('advance', speed, 5., 800., .004) for speed in (creep, math.nextafter(creep, 1), .0955, .1)),
              *(step for duty in (.999, .9989999, .999001) for step in (('duty_limit', duty), ('near', .3, 5e4, 60., .004), ('near', 1.2, 9e5, 60., .004))),
              ('duty_limit', 1.), ('bus_budget_a', 1.), ('advance', 0., 50., 30., .004), ('advance', 0., 50., math.nan, .004), ('advance', 0., 50., math.inf, .004)]
    for identifier, (motor, _, propeller) in PARTS.items():
        yield 'drive', identifier, (), still
        yield 'drive', identifier, (), limits
        for key in MOTOR:
            for text in (None, '0', '', 'x', '-1', 'nan'):
                yield 'drive', identifier, ((motor, ((key, text),)),), still[:12]
        for key in INVERTER:
            for text in (None, '0', '', 'x', 'nan', '400'):
                yield 'drive', identifier, ((identifier, ((f'propulsion/engine/esc/{key}', text),)),), still[:12]
        for key in ('gearratio', 'ixx', 'maxrpm', 'minpitch'):
            for text in ('0', '3.5'):
                yield 'drive', identifier, ((propeller, ((key, text),)),), still
        yield 'drive', identifier, ((motor, (('inertia', '0'),)), (propeller, (('ixx', '0'),))), still[:3]
        yield 'drive', identifier, ((propeller, (('diameter', '.5'),)),), still


# ---- made-up ones

def axial(rng, _):
    air = tuple(rng.gauss(0, 20) for _ in range(3))
    rates = tuple(rng.gauss(0, .5) for _ in range(3))
    arm = tuple(rng.gauss(0, 3) for _ in range(3))
    angle = rng.uniform(-.1, 1.7)
    return 'rotor_axial_speed', air, rates, arm, math.sin(angle), math.cos(angle)


def current_budget(rng, _):
    return ('discharge_current_a', rng.uniform(2.5, 4.2), rng.choice((.0015, rng.uniform(1e-4, .01), 0.)), float(rng.randrange(1, 60)),
            rng.uniform(10, 9000), 2.8, rng.choice((.01, 0., rng.uniform(0, .5))))


def power_limit(rng, _):
    return ('terminal_limit_w', rng.uniform(2.5, 4.2), rng.choice((.0015, rng.uniform(1e-4, .01), 0.)), float(rng.randrange(1, 300)),
            float(rng.randrange(1, 60)), rng.choice((rng.uniform(0, 9000), rng.uniform(0, 1e6))))


def pack(rng, _):
    file = rng.choice([parts[1] for parts in PARTS.values()])
    changes = [(key, repr(value)) for key, value in (
        ('cell_series', float(rng.randrange(1, 60))), ('module_series', float(rng.randrange(1, 8))),
        ('cell_parallel', float(rng.randrange(1, 30))), ('module_parallel', rng.randrange(1, 4)),
        ('cell/capacity', rng.uniform(1, 12)), ('cell/crate_max', rng.uniform(5, 50)), ('cell/resistance', rng.uniform(2e-4, .02)),
        ('cell/cutoffvoltage', rng.uniform(2.4, 3.3)), ('cell/heat_capacity', rng.uniform(100, 2000)),
        ('cell/heat_transfer', rng.uniform(0, 20)), ('soc', rng.uniform(0, 1))) if rng.random() < .5]
    limit = 60. if file == 'bat_NSR35' else 1500.
    steps = []
    for _ in range(rng.randrange(3, 30)):
        steps.append(rng.choice((
            ('advance', rng.uniform(0, limit), rng.choice((.004, .001, .02, 1., 60.)), rng.uniform(-20, 45)),
            ('advance', rng.uniform(-.1, 6) * limit, .004, 20.),
            ('discharge_budget', rng.uniform(0, .3)), ('discharge_limit_w', rng.uniform(0, .3)),
            ('soc', rng.choice((rng.uniform(0, 1), rng.uniform(0, .06)))))))
    return 'pack', file, changes, steps


def changed_aircraft(rng):
    """An aircraft with another motor, inverter and gear."""
    identifier = rng.choice(AIRCRAFT)
    motor, battery, propeller = PARTS[identifier]
    big = identifier == 'kp2a_v04'
    size = 1. if big else .01

    def some(pairs):
        return tuple((key, repr(value)) for key, value in pairs if rng.random() < .55)
    return identifier, (
        (motor, some((('resistance', rng.uniform(.005, .06)), ('inductance', rng.uniform(5e-5, 5e-4)),
                      ('kv', rng.uniform(2, 6) if big else rng.uniform(250, 700)),
                      ('kt', rng.uniform(1, 3) if big else rng.uniform(.01, .04)), ('current_peak', rng.uniform(150, 700) if big else rng.uniform(20, 90)),
                      ('voltage_max', rng.uniform(500, 900) if big else rng.uniform(12, 50)), ('torque_peak', rng.uniform(100, 1200) * (1 if big else .002)),
                      ('gear_efficiency', rng.uniform(.8, 1)), ('fric_coeff', rng.uniform(0, .1) * size * size), ('current_idle', rng.uniform(0, 3)),
                      ('power', rng.uniform(1e5, 3e5) * size), ('power_peak', rng.uniform(5e4, 3e5) * size), ('inertia', rng.uniform(0, .4) * size * size)))),
        (identifier, some((('propulsion/engine/esc/Resistance', rng.uniform(0, .02)), ('propulsion/engine/esc/CurrentMax', rng.uniform(100, 600) if big else rng.uniform(20, 120)),
                           ('propulsion/engine/esc/VoltageMax', rng.uniform(500, 1100) if big else rng.uniform(12, 50)),
                           ('propulsion/engine/esc/MinPWM', 900. + rng.randrange(300)), ('propulsion/engine/esc/MaxPWM', 1800. + rng.randrange(300))))),
        (battery, some((('soc', rng.uniform(.05, 1)), ('cell/resistance', rng.uniform(2e-4, .01)), ('cell/crate_max', rng.uniform(10, 40))))),
        (propeller, some((('gearratio', rng.uniform(1, 4)), ('ixx', rng.uniform(.6, 2) if big else rng.uniform(2e-4, 9e-4))))))


def flow(rng, identifier):
    """Axial speed, density and blade angle as a flight meets them."""
    big = identifier == 'kp2a_v04'
    return (rng.choice((0., rng.uniform(-4, 6), rng.uniform(0, 70 if big else 22))), rng.uniform(.9, 1.35),
            rng.choice((0., rng.uniform(0, 20))) if big else rng.choice((5.4, 5.4, rng.uniform(0, 8))))


def drive(rng, fleet):
    identifier, changes = rng.choice(fleet)
    big = identifier == 'kp2a_v04'
    thrust, bus = (9000., 850.) if big else (90., 27.)
    steps = []
    for _ in range(rng.randrange(3, 20)):
        axial_mps, density, blade = flow(rng, identifier)
        speed = rng.choice((0., rng.uniform(0, 1800))) if big else rng.choice((0., rng.uniform(0, 10000)))
        steps.append(rng.choice((
            ('demand', rng.choice((0., rng.uniform(0, thrust), rng.uniform(0, 3 * thrust))), axial_mps, density, blade),
            ('available_rps', axial_mps, density, blade, rng.uniform(.6, 1.1) * bus, rng.choice((1., 1., rng.uniform(0, 1), 0.))),
            ('advance', speed, rng.uniform(0, 1.3e5 if big else 1500), rng.choice((bus, bus * rng.uniform(.5, 1.1), 0.)), rng.choice((.004, .001))),
            ('advance', speed, rng.uniform(0, 3e4 if big else 400), bus, .004),
            ('bus_budget_a', rng.choice((math.inf, rng.uniform(0, 200 if big else 60)))),
            ('duty_limit', rng.choice((1., rng.uniform(0, 1), 0.))))))
    return 'drive', identifier, changes, steps


def held(rng, fleet):
    """One point for some time: the current settles, at a limit of the motor, of the inverter, of the shaft or of none."""
    identifier, changes = rng.choice(fleet)
    big = identifier == 'kp2a_v04'
    axial_mps, density, blade = flow(rng, identifier)
    bus = (850. if big else 27.) * rng.choice((1., rng.uniform(.05, 1.1)))
    share, load_w = rng.choice((rng.gauss(1, .01), rng.uniform(.3, 1.3), 0.)), rng.choice((0., rng.uniform(0, 1.6e5 if big else 1500)))
    steps = [('demand', rng.uniform(0, 9000. if big else 90.), axial_mps, density, blade)]
    for _ in range(rng.randrange(4, 25)):
        steps.append(('near', share, load_w, bus, .004))
        if rng.random() < .15:
            steps.append(rng.choice((('bus_budget_a', rng.choice((math.inf, rng.uniform(0, 250 if big else 60)))), ('duty_limit', rng.choice((1., .999, rng.uniform(.2, 1)))))))
    return 'drive', identifier, changes, steps


def starved(rng, fleet):
    """Hardly any voltage: the bus counts as one volt at least."""
    identifier, changes = rng.choice(fleet)
    steps = [('demand', rng.uniform(.0001, 9000. if identifier == 'kp2a_v04' else 90.), 0., 1.2, 5.)]
    for _ in range(rng.randrange(3, 12)):
        steps.append(rng.choice((('bus_budget_a', rng.choice((rng.uniform(0, 2), rng.uniform(0, 40)))), ('demand', 10 ** rng.uniform(-4, 1), 0., 1.2, 5.))))
        steps.append(('advance', rng.choice((0., 0., rng.uniform(0, .2), rng.uniform(0, 12))), rng.uniform(0, 5), rng.choice((rng.uniform(0, 1), rng.uniform(.5, 3))), .004))
    return 'drive', identifier, changes, steps


def flight(rng, fleet):
    identifier, changes = rng.choice(fleet)
    big = identifier == 'kp2a_v04'
    reserve_v = None if big and rng.random() < .8 else rng.choice((.01, .01, rng.uniform(0, .2)))
    weight, periods, thrust = (5400. if big else 28.), [], rng.uniform(0, 1.5)
    axial_mps, density, blade = flow(rng, identifier)
    for _ in range(rng.randrange(4, 16)):
        thrust = min(2.5, max(0., thrust + rng.gauss(0, .15)))
        axial_mps += rng.gauss(0, .4)
        rear = rng.choice((1., 1., 1., rng.uniform(0, 1), 0.))
        thrusts = [max(0., weight * thrust * rng.gauss(1, .08)) if rng.random() < .97 else 0. for _ in range(4)]
        periods.append((thrusts, axial_mps, density, blade, reserve_v, (1., rear, 1., rear), rng.uniform(-10, 35)))
    return 'flight', identifier, changes, rng.choice((1., rng.uniform(.03, 1))), rng.choice((.004, .004, .001)), periods
