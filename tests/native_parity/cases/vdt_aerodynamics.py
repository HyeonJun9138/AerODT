"""The aerodynamic model of the VDT delivery (aerodynamic.py): its files, delivered and made up, and the loads it gives."""
import functools
import logging
import math
from pathlib import Path
import runpy
from types import SimpleNamespace
import warnings

VDT = runpy.run_path(str(Path(__file__).resolve().parents[1] / 'vdt_delivery.py'))
amount, as_text = VDT['amount'], VDT['as_text']
warnings.filterwarnings('ignore', category=RuntimeWarning)  # numpy speaks up for what is not a number
logging.disable(logging.WARNING)  # and the delivery for every file and column that is not there
COEFFICIENTS = ('CL', 'CD', 'CS', 'CMX', 'CMY', 'CMZ')
SURFACES = ('ail', 'lrv', 'rrv')
WORDS = ('abc', '1.2.3')


# ---- made inputs

def table(rng, rows, *, spoiled):
    """A file with these rows; `spoiled` puts a word or nothing into some cell, or takes a row or a column away."""
    rows = [list(row) for row in rows]
    if spoiled and len(rows) > 1:
        kind, row, column = rng.random(), rng.randrange(1, len(rows)), rng.randrange(len(rows[0]))
        if kind < 0.3:
            rows[row][column] = rng.choice(WORDS)
        elif kind < 0.5 and rows[row][column][:1] in '-.0123456789':
            rows[row][column] = '' if column > 1 else rows[row][column]  # a place on an axis is always there
        elif kind < 0.75:
            rows.pop(row)
        else:
            rows = [cells[:column] + cells[column + 1:] for cells in rows]
    return VDT['dressed'](rng, rows, ('\n', '\r\n'))


def axis(rng, count, reach):
    whole = rng.random() < 0.5
    return sorted({float(rng.randint(-int(reach), int(reach))) if whole else round(rng.uniform(-reach, reach), 3)
                   for _ in range(count)})


def small(rng, reach=2.0):
    return as_text(rng, rng.choice((0.0, rng.uniform(-reach, reach), rng.uniform(-reach, reach))))


def database(rng):
    """Small files in the form of the delivered ones, at most one of them spoiled, incomplete, absent or with angles twice."""
    trouble = rng.choice((*(None,) * 9, 'configuration', 'geometry', 'clean', 'control', 'rates', 'incomplete', 'absent',
                          'twice'))
    configuration = [('parameter', 'value', 'unit')] + [(name, as_text(rng, rng.uniform(0.2, 20)), 'm') for name in rng.sample(
        ('wingarea', 'wingspan', 'chord', 'htailarm', 'chord'), 3 if trouble == 'incomplete' else 5)]
    geometry = [('element', 'x', 'y', 'z', 'description')] + [
        (name, *(as_text(rng, rng.uniform(-3, 8)) for _ in range(3)), 'a place')
        for name in rng.sample(('nose', 'cg', 'aerorp', 'cg'), 4)]
    alpha, beta = axis(rng, rng.randint(2, 7), 180), axis(rng, rng.randint(2, 6), 180)
    named = [name for name in ('CL', 'CD', 'CS', 'CX', 'CMX', 'CMY', 'CMZ') if rng.random() < 0.95]
    rng.shuffle(named)
    pairs = [(a, b) for b in beta for a in alpha if rng.random() < 0.99]
    if rng.random() < 0.2:
        rng.shuffle(pairs)
    if trouble == 'twice':
        pairs.append(rng.choice(pairs))
    clean = [('Beta', 'Alpha', *named)] + [(repr(b), repr(a), *(small(rng) for _ in named)) for a, b in pairs]
    known = [f'{coefficient}_{surface}' for coefficient in COEFFICIENTS for surface in SURFACES]
    columns = rng.sample(known, rng.randint(0, len(known)))
    columns += rng.sample(('CX_lrv', 'CL_flap', 'CL', 'CMX_lrv_x', '_ail', 'CD_'), rng.randint(0, 2))
    rng.shuffle(columns)
    if columns and rng.random() < 0.1:
        columns.append(rng.choice(columns))  # pandas gives the second one another name
    control = [(rng.choice(('lrv', 'deflection')), *columns)] + [(repr(place), *(small(rng, 0.2) for _ in columns))
                                                                 for place in axis(rng, rng.randint(1, 6), 30)]
    derivatives = [f'{coefficient}{rate}' for coefficient in COEFFICIENTS for rate in 'pqr']
    derivatives += ['CYp', 'CYr', 'CXq', 'CMXa', 'Cq', 'p']
    rates = [('Coefficient', 'value')] + [(name, small(rng, 20.0)) for name in rng.choices(derivatives, k=rng.randint(0, 14))]
    files = {'configuration': configuration, 'geometry': geometry, 'clean': clean, 'control': control, 'rates': rates}
    files = {name: table(rng, rows, spoiled=trouble == name) for name, rows in files.items()}
    if trouble == 'absent':
        files[rng.choice(('clean', 'control', 'rates', 'clean', 'control', 'rates', 'configuration', 'geometry'))] = None
    return files


def flow(rng):
    """Velocity through the air, body rates, density, deflections, and where the rates change their axes."""
    speed = rng.choice((0.0, 0.01, 0.05, 0.1, 3.0, 20.0, 60.0, 60.0))
    velocity = [amount(rng, -speed, speed) for _ in range(3)]
    if rng.random() < 0.4:
        velocity = [speed, speed * rng.gauss(0, 0.05), speed * rng.gauss(0, 0.2)]  # forward flight
    if rng.random() < 0.1:
        velocity[rng.randrange(3)] = rng.choice((0.0, -0.0))
    rates = [amount(rng, -1, 1) * rng.choice((0.1, 1, 3)) for _ in range(3)]
    surfaces = [rng.choice((0.0, amount(rng, -30, 30), float(rng.randint(-25, 25)))) for _ in range(3)]
    return velocity, rates, rng.choice((1.225, amount(rng, 0.2, 1.3))), surfaces, rng.choice((None, (18.0, 34.0), (0.0, 90.0)))


def cases(rng, count):
    limits = (0.1, math.nextafter(0.1, 0), math.nextafter(0.1, 1))  # slower than this the flow has no angles
    for name in ('kp2a_v05', 'kp2b_v23'):
        slow = [((speed, 0.0, 0.0), [0.1, 0.2, 0.3], 1.225, [1.0, 2.0, 3.0], None) for speed in limits]
        yield name, slow + [flow(rng) for _ in range(297)]
    while True:
        if rng.random() < 0.4:
            yield rng.choice(('kp2a_v05', 'kp2b_v23')), [flow(rng) for _ in range(20)]
        else:
            yield database(rng), [flow(rng) for _ in range(6)]


# ---- the two sides

FILES = {'configuration': '1_configuration.csv', 'geometry': '1_geometry.csv', 'clean': 'aero/aero_clean.csv',
         'control': 'aero/aero_control.csv', 'rates': 'aero/aero_dynamic.csv'}


def read(folder):
    twin = VDT['native']('vdt_rigid_body')
    if twin:
        return twin.Aerodynamics.read(folder)
    model = VDT['delivery']('physic.aerodynamic').Aerodynamic()
    model.load_database(folder)
    # An axis that does not ascend is no table (vdt_lookup_table.py): numpy searches it in an order nobody promised.
    for place in (table.x_list for held in model.coeff.values() for source, table in held.items() if source in SURFACES):
        if any(value != value or before > value for before, value in zip([-math.inf, *place], place)):
            raise ValueError('the axis of a table must ascend')
    return model


@functools.lru_cache(maxsize=None)
def delivered(name):
    return read(str(VDT['DELIVERED'] / name))


def tables(model):
    if VDT['native']('vdt_rigid_body'):
        return model.tables()
    nodes = {}
    for coefficient in model.coeff_keys:
        for source, held in model.coeff[coefficient].items():
            if source == 'clean':
                nodes[coefficient] = held.x_list, held.y_list, [value for row in held.values for value in row]
            elif source in SURFACES:
                nodes[f'{coefficient}_{source}'] = held.x_list, held.y_list, held.values
    return {name: tuple([float(value) for value in part] for part in parts) for name, parts in nodes.items()}


def loads(model, velocity, rates, density, surfaces, blend):
    if VDT['native']('vdt_rigid_body'):
        return model.loads(velocity, rates, density, surfaces, blend)
    import numpy
    from engine.dynamics.vdt.runtime import VdtRuntime
    velocity, rates, controls = numpy.array(velocity), numpy.array(rates), dict(zip(SURFACES, surfaces))
    vars(model).pop('get_aero_state', None)
    if blend:
        flight = SimpleNamespace(plant=SimpleNamespace(fdm=SimpleNamespace(aircraft=SimpleNamespace(aero=model))),
                                 model=SimpleNamespace(incidence_blend_deg=blend))
        VdtRuntime._connect_rate_axes(flight)
    state = model.get_aero_state(velocity, rates, density)
    total = model.get_coefficients(state['alpha'], state['beta'], controls, state['rates_hat']).tolist()
    force, moment = model.get_forces_and_moments(velocity, rates, density, controls)
    lift, drag, side, roll, pitch, yaw = total
    seen = (*(float(state[name]) for name in ('alpha', 'beta', 'va', 'q_bar')), tuple(state['rates_hat'].tolist()))
    return seen, [drag, side, lift, roll, pitch, yaw], tuple(force.tolist()), tuple(moment.tolist())


def run(case):
    files, flows = case
    if isinstance(files, str):
        model = delivered(files)
        answers = [loads(model, *one) for one in flows]
        return [tables(model), *answers] if len(flows) == 300 else answers
    for name, path in FILES.items():
        VDT['written'](f'aerodynamics/{path}', files[name])
    try:
        model = read(str(VDT['workplace']() / 'aerodynamics'))
        answers = [loads(model, *one) for one in flows]
        return [tables(model), *answers]
    except Exception as error:
        if 'must ascend' in str(error):
            return 'refused', 'an axis that does not ascend'
        # The delivery meets a word in the middle of a formula, the C++ when it reads the file.
        kind = type(error).__name__
        return 'refused', {'KeyError': 'something is missing', 'RuntimeError': 'something is missing',
                           'IndexError': 'an axis that is too short'}.get(kind, 'not a number')
