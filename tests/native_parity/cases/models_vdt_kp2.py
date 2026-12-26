"""models/vdt_kp2.py: the tables of a KP-2 package, and the aircraft model made from its files."""
import math
from pathlib import Path
import random
import shutil
import tempfile
import xml.etree.ElementTree as ET

COMMAS = True

AIRCRAFT = ('kp2a_v04', 'kp2c_v21')
ATTRIBUTES = ('identifier', 'surface_limits_deg', 'mass', 'area', 'span', 'chord', 'arms', 'senses', 'clearance',
              'gear_friction', 'capacity_ah', 'blades', 'diameter', 'gear', 'prop_inertia', 'blade_min', 'blade_max',
              'hover_rps', 'motor_rpm_limit', 'profile')
TABLES = [axis + surface for axis in ('CL', 'CD', 'CS', 'Cl', 'Cm', 'Cn') for surface in ('', '_ail', '_lrv', '_rrv')]


def cases(rng, count):
    yield from edges()
    while True:
        yield rng.choice((limited, limited, bracketed, bracketed, looked_up, looked_up, looked_up, made_table, made_table))(rng)


def run(case):
    from models import vdt_kp2
    kind, *arguments = case
    if kind == 'constants':
        return [getattr(vdt_kp2, name) for name in ('PROFILES', 'TRANSITION_MODES', 'REAR_MOTOR_SCHEDULE', 'SURFACES',
                                                    'XML_SURFACES', 'SURFACE_LIMIT')], vdt_kp2.PACKAGE.name
    if kind == 'definition':
        model = vdt_kp2.definition(*arguments)
        assert model is vdt_kp2.definition(*arguments)
        return aircraft(model)
    if kind == 'package':
        return from_package(vdt_kp2, *arguments)
    if kind == 'described':  # the numbers of a package as the configuration screen shows them
        from models.vdt_configuration import describe_model
        return describe_model(*arguments)
    if kind == 'profile':
        return vdt_kp2.control_profile(*arguments)
    if kind == 'look up':
        identifier, name, places = arguments
        model = vdt_kp2.definition(identifier)
        table = getattr(model, name) if name in ('ct', 'cp') else model.tables.get(name)
        return table and [table(*place) for place in places]
    if kind == 'table':
        text, places = arguments
        element = ET.Element('table')
        if text is not None:
            ET.SubElement(element, 'tableData').text = text
        table = vdt_kp2.Table(element)
        return contents(table), [answer(table, *place) for place in places]
    try:
        return getattr(vdt_kp2, kind)(*arguments)
    except TypeError:  # a text among the numbers; each language names it in its own words
        return 'TypeError'


def answer(function, *arguments):
    """The answer or the error: one table is asked about many places."""
    try:
        return function(*arguments)
    except (ValueError, IndexError, ZeroDivisionError) as error:
        return type(error).__name__, str(error)


def contents(table):
    return bool(table), table.grid, table.cols, table.values


def aircraft(model):
    elements = [(name, ET.tostring(getattr(model, name))) for name in ('motor', 'inverter', 'battery')]
    return ([(name, getattr(model, name)) for name in ATTRIBUTES], elements,
            [(name, contents(table)) for name, table in (*model.tables.items(), ('ct', model.ct), ('cp', model.cp))],
            model.surface_slopes(), model.estimated_pitch_shift(), [model.estimated_pitch_shift(source) for source in AIRCRAFT])


def from_package(vdt_kp2, identifier, changes, powertrain):
    """The aircraft of a package whose XML files were edited: (file, path, new text; a pair replaces a piece of it, None takes the
    element away)."""
    with tempfile.TemporaryDirectory() as folder:
        for path in vdt_kp2.PACKAGE.rglob('*.xml'):
            target = Path(folder) / path.relative_to(vdt_kp2.PACKAGE)
            target.parent.mkdir(parents=True, exist_ok=True)
            edits = [(place, text) for file, place, text in changes if path.stem == file]
            if not edits:
                shutil.copyfile(path, target)
                continue
            root = ET.parse(path)
            for place, text in edits:
                parents = {child: parent for parent in root.iter() for child in parent}
                for node in root.findall(place):
                    if text is None:
                        parents[node].remove(node)
                    elif isinstance(text, tuple):
                        assert text[0] in node.text
                        node.text = node.text.replace(*text, 1)
                    else:
                        node.text = text
            root.write(target, encoding='utf-8')
        return aircraft(vdt_kp2.Kp2Definition(identifier, Path(folder), **({'powertrain': powertrain} if powertrain else {})))


def edges():
    yield 'constants',
    for identifier in (*AIRCRAFT, 'kp2z', None):
        yield 'definition', identifier
        yield 'definition', identifier, 'kfds'
        yield 'described', identifier
    yield 'definition', 'kp2a_v04', 'steam'
    a, c = AIRCRAFT
    yield 'profile', a, {}
    yield 'profile', a, {'transition_tuning': {'climb_height_m': 9, 'new': {'x': [1, 2]}}, 'cruise_mps': {'a': 1}, 'extra': [3]}
    yield 'profile', 'kp2z', {}
    scale = ".//aerosurface_scale[@name='fcs/aileron-control']/range/"
    coefficient, thrust = "aerodynamics/function[@name='aero/coefficient/{}']/table".format, "table[@name='C_THRUST']/tableData"
    for changes in ([], [(a, 'mass_balance/emptywt', '1900.5')], [(a, scale + 'max', '25')], [(a, scale + 'max', '-20')],
                    [(a, scale + 'max', 'nan')], [(a, scale + 'max', None)],
                    [(a, scale + 'min', '-inf'), (a, scale + 'max', 'inf')],
                    [(a, scale + 'min', '0'), (a, scale + 'max', '0')],
                    [(a, 'ground_reactions/contact[2]/static_friction', '0.05'),
                     (a, 'ground_reactions/contact[3]/location/z', '-9')],
                    [(a, 'ground_reactions/contact/static_friction', None)],
                    [(a, coefficient('CL') + '/tableData', '0 10\n-5 .1 .2\n5 .3 .4\n')], [(a, coefficient('CL_lrv'), None)],
                    [('prop_X57CR18', 'gearratio', None), ('prop_XOAR15x7j', 'gearratio', '2.5')],
                    [('motor_EMRAX348', 'rpm_max', None)], [('motor_KDE5215', 'rpm_max', '4321')],
                    [('prop_X57CR18', 'diameter', '100')], [('prop_X57CR18', thrust, '0 20\n0 0 0\n1 0 0\n')],
                    [('prop_X57CR18', thrust, '0 20\n0 -1 -1\n1 0 0\n')]):
        parts_of_c = {c, 'motor_KDE5215', 'prop_XOAR15x7j'}
        for identifier in AIRCRAFT:
            if not changes or any((file in parts_of_c) == (identifier == c) for file, _, _ in changes):
                yield 'package', identifier, changes, 'python'
    # Clean lift and moment that differ from the calibrated ones in one place, one column or one value.
    for name, place, value in (('CL', '-180.00\t', '-0.0222'), ('Cm', '-180.00\t', '0.0774')):
        table = coefficient(name) + '/tableData'
        for text in ((place + value, '-181.00\t' + value), (place + value, place + value + '1'), ('-90.00\t', '-91.00\t')):
            yield 'package', a, [(a, table, text)], 'python'
    for powertrain in (None, 'kfds', 'coal'):
        yield 'package', c, [], powertrain
    numbers = random.Random(7)
    for _ in range(10):
        yield 'package', c, drawn(numbers), 'python'
    for value in (math.nan, math.inf, -math.inf, 0., -0., 0, 1):
        for low, high in ((0., 1.), (-0., 0.), (0, 1), (1., 0.), (-1, 1.), (math.nan, 1.), (0., math.nan)):
            yield 'limit', value, low, high
    grid = [0., 1., 2.5, 4.]
    for value in (-1., -0., 0., .5, 1., 2.4999, 2.5, 4., 9., math.nan, math.inf, -math.inf, 3):
        yield 'bracket', grid, value
        yield 'bracket', [1., 1.], value
        yield 'bracket', [0., 1., 1.], value
    yield 'bracket', [1.], 1.
    yield 'bracket', [], 1.
    yield 'bracket', [0, 5, 9], 3
    yield 'limit', 'a', 0., 1.
    yield 'bracket', grid, 'a'
    places = [(0.,), (.5,), (.5, .5), (3., 9.), (9, 1), (math.nan, 1.), (1., math.nan), (-math.inf, math.inf)]
    # Rows of different lengths are not here: the C++ table refuses them at once, the reference when it met the gap.
    for text in ('0 1\n1 2\n', '\n  0 1\n\n 1 2\n 2 5\n', '0 5 10\n0 1 2 3\n1 4 5 6\n', '5\n0 1\n1 4\n', '0 1\n', '',
                 '0 1 2\n1 3 4\n', '0 5 10\n0 1 2\n1 4 5\n', '0 5 5\n0 1 2 3\n1 4 5 6\n', '0 1\n0 2\n', '0\n1\n',
                 '-3 -1 2\n0 1 2 4\n1 4 9 3\n', '0 5\n0 1 2\n', '0 x\n1 2\n', '0 5\n0 1 2 3\n1 4 5 6\n', '0 1e400\n1 2\n', None):
        yield 'table', text, places


def drawn(rng):
    """The small aircraft with other numbers wherever something is calculated from them."""
    aircraft, propeller, number = 'kp2c_v21', 'prop_XOAR15x7j', lambda low, high: repr(rng.uniform(low, high))
    travel = number(.3, 30)
    changes = [(aircraft, 'mass_balance/emptywt', number(5, 40)), (propeller, 'diameter', number(8, 30)),
               (propeller, "table[@name='C_THRUST']/tableData", f'-2 {number(.02, .1)}\n3 {number(.02, .1)}\n'),
               (aircraft, ".//aerosurface_scale[@name='fcs/aileron-control']/range/min", '-' + travel),
               (aircraft, ".//aerosurface_scale[@name='fcs/aileron-control']/range/max", travel)]
    for place in ("mass_balance/location[@name='CG']", 'propulsion/engine[1]/thruster/location',
                  'ground_reactions/contact[2]/location'):
        changes += [(aircraft, f'{place}/{axis}', number(-1, 1)) for axis in 'xyz']
    for name in ('CD_lrv', 'CS_ail', 'CL_rrv', 'Cn_lrv'):
        changes.append((aircraft, f"aerodynamics/function[@name='aero/coefficient/{name}']/table/tableData",
                        f'-5 {number(-1, 1)}\n0 {number(-1, 1)}\n5 {number(-1, 1)}\n'))
    return changes


def limited(rng):
    low, high = (rng.choice((0., 0, rng.gauss(0, 5), -1.)) for _ in range(2))
    return 'limit', rng.choice((rng.gauss(0, 6), low, high)), low, rng.choice((high, low + abs(high)))


def ticks(rng, count, whole=False):
    place, grid = rng.uniform(-40, 5), []
    for _ in range(count):
        place += rng.choice((rng.uniform(.01, 9), 5.))
        grid.append(float(round(place)) if whole else place)
    return sorted(set(grid))


def bracketed(rng):
    grid = ticks(rng, rng.randrange(2, 40), rng.random() < .5)
    if len(grid) < 2:
        grid = [0., 1.]
    return 'bracket', grid, rng.choice((rng.uniform(grid[0] - 3, grid[-1] + 3), rng.choice(grid)))


def looked_up(rng):
    """Where the controller and the drives ask: incidence and sideslip, a deflection, an advance ratio and a blade angle."""
    name = rng.choice((*TABLES, 'ct', 'cp', 'ct', 'cp', 'CL', 'CL'))
    if name in ('ct', 'cp'):
        places = [(rng.choice((0, rng.uniform(0, 3), rng.uniform(-.5, 4))), rng.uniform(10, 50)) for _ in range(8)]
    elif '_' in name:
        places = [(rng.choice((3, -3, rng.uniform(-25, 25))),) for _ in range(8)]
    else:
        places = [(rng.choice((float(rng.randrange(-20, 25)), rng.uniform(-200, 200))),
                   rng.choice((0, 0., rng.uniform(-40, 40), rng.uniform(-200, 200)))) for _ in range(8)]
    return 'look up', rng.choice(AIRCRAFT), name, places


def made_table(rng):
    rows, columns = ticks(rng, rng.randrange(2, 9)), ticks(rng, rng.randrange(1, 7))
    if len(rows) < 2:
        rows = [0., 1.]
    if rng.random() < .3:
        columns = []
    lines = [columns] if columns else []
    lines += [[row, *(rng.gauss(0, 2) for _ in columns or [0])] for row in rows]
    text = '\n'.join('  '.join(rng.choice((repr, '{:.4f}'.format))(value) for value in line) for line in lines)
    places = [(rng.choice((rng.choice(rows), rng.uniform(rows[0] - 5, rows[-1] + 5))),
               rng.choice((rng.choice(columns or [0.]), rng.uniform(-60, 60)))) for _ in range(6)]
    return 'table', text, places
