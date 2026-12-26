"""dynamic/utils/lookuptable.py of the VDT delivery: curves and surfaces from lists and from files, and numpy.interp under them.

An axis that does not ascend is no table: numpy searches it in an order nobody promised, and the C++ refuses it.
"""
from itertools import pairwise
import math
from pathlib import Path
import runpy

VDT = runpy.run_path(str(Path(__file__).resolve().parents[1] / 'vdt_delivery.py'))
STRICT_NUMBERS = True


def axis(rng, count):
    """Ascending nodes, now and then with equal neighbours or an endless end."""
    kind = rng.randrange(4)
    if kind == 0:
        first, width = rng.uniform(-5, 5), rng.choice((0.05, 0.1, 1.0, 2.5))
        nodes = [first + i * width for i in range(count)]
    elif kind == 1:
        nodes = sorted(rng.uniform(-30, 30) for _ in range(count))
    elif kind == 2:
        nodes = sorted(rng.choice((-2.0, -1.0, 0.0, 0.5, 1.0, 3.0)) for _ in range(count))
    else:
        nodes = sorted({rng.randint(-20, 20) for _ in range(count)})
    if nodes and rng.random() < 0.05:
        nodes[-1] = math.inf
    return nodes


def value(rng):
    if rng.random() < 0.04:
        return rng.choice((math.nan, math.inf, -math.inf, 0.0, -0.0))
    return rng.choice((rng.uniform(-2, 2), round(rng.uniform(-1, 1), 4), rng.uniform(-1e6, 1e6)))


def places(rng, nodes):
    """Where to look something up: on the nodes, between them, beside them, and where there is nothing."""
    around = [math.nan, math.inf, -math.inf, 0.0, -0.0]
    if nodes:
        low, high = nodes[0], nodes[-1] if nodes[-1] < 1e300 else nodes[0] + 9.0
        around += [low - 1, high + 1, low, nodes[-1], math.nextafter(float(low), -1e9), math.nextafter(float(high), 1e9)]
        for _ in range(6):
            node = rng.choice(nodes)
            around += [rng.uniform(low - 0.1, high + 0.1), node, math.nextafter(float(node), rng.choice((-1e9, 1e9)))]
    return rng.sample(around, min(len(around), 12))


def cells(rng, rows):
    """The numbers of a table as text."""
    return [[VDT['as_text'](rng, cell) if isinstance(cell, (int, float)) else cell for cell in row] for row in rows]


def file(rng):
    """The text of a table file: a curve or a surface, with everything that goes wrong in one now and then."""
    kind = rng.random()
    x = axis(rng, rng.choice((0, 1, 2, 3, 5, 12)))
    if kind < 0.45:
        rows = [['J/pitch', '0'], *([node, value(rng)] for node in x)]
    else:
        y = axis(rng, rng.choice((0, 1, 2, 3, 6)))
        if len(y) == 1:
            y = [y[0], y[0] + 1, y[0] + 2]
        rows = [['J/pitch', *y], *([node, *(value(rng) for _ in y)] for node in x)]
    rows = cells(rng, rows)
    if rng.random() < 0.15:  # a row that does not fit, a blank line, or one more cell everywhere
        rows.insert(rng.randint(1, len(rows)), rng.choice(([], ['1'], ['1', '2', '3', '4', '5', '6', '7', '8'], [''])))
    if rng.random() < 0.08:
        row = rng.choice(rows)
        if row:
            row[rng.randrange(len(row))] = rng.choice(('', 'abc', '1.2.3', 'nan', 'inf', ' 7 ', '0x10', '1_000'))
    if rng.random() < 0.02:
        rows = rng.choice(([], [[]], [[], []], [['only']], [['only'], ['1'], ['2']]))
    return VDT['dressed'](rng, rows), x, rows[0][1:] if rows and len(rows[0]) != 2 else []


def numbers(texts):
    found = []
    for text in texts:
        try:
            found.append(float(text))
        except ValueError:
            pass
    return found


def cases(rng, count):
    for kind in ('PMSM', 'BLDC'):  # the delivered tables, looked up densely
        for part in ('CT', 'CP'):
            spots = [(rng.uniform(-0.3, 3.0), rng.uniform(-3, 23)) for _ in range(300)]
            yield 'file', VDT['delivered'](kind, part), [*spots, *((x, None) for x, _ in spots[:40])]
    yield 'nothing', [(0.0, None), (1.5, 2.0), (math.nan, math.nan)]
    while True:
        kind = rng.choice(('interpolate', 'curve', 'curve', 'surface', 'surface', 'file', 'file', 'file'))
        if kind == 'file':
            text, x, y = file(rng)
            ys = places(rng, sorted(numbers(y)))
            yield kind, text, [(spot, rng.choice((None, *ys))) for spot in places(rng, x)]
            continue
        x = axis(rng, rng.choice((0, 1, 2, 2, 3, 4, 5, 6, 9, 40)))
        if kind == 'surface':
            y = axis(rng, rng.choice((0, 1, 2, 3, 7)))
            ys = places(rng, y)
            yield kind, x, y, [[value(rng) for _ in y] for _ in x], [(spot, rng.choice((None, *ys))) for spot in places(rng, x)]
        else:
            values = [value(rng) for _ in x]
            if rng.random() < 0.05:
                values = values[:-1] if values and rng.random() < 0.5 else [*values, 1.0]
            yield kind, x, values, [(spot, rng.choice((None, 3.0))) for spot in places(rng, x)]


def asked(look, spots):
    """One answer for each place, an error where there is none."""
    answers = []
    for spot in spots:
        try:
            answers.append(look(*spot))
        except Exception as error:
            answers.append(VDT['refusal'](error))
    return answers


def interpolated(nodes, values, spots):
    twin = VDT['native']('vdt_lookup_table')
    if twin:
        return asked(lambda x, y: twin.interpolate(nodes, values, x), spots)
    import numpy
    return asked(lambda x, y: float(numpy.interp(x, nodes, values)), spots)


def made(kind, content):
    """The table, and what it holds as (x axis, y axis, values row by row)."""
    twin = VDT['native']('vdt_lookup_table')
    if twin:
        maker = twin.LookupTable
        table = (maker() if kind == 'nothing' else maker.from_csv(*content) if kind == 'file' else maker.curve(*content)
                 if kind == 'curve' else maker.surface(*content[:2], [cell for row in content[2] for cell in row]))
        return (lambda x, y: table.at(x) if y is None else table.at(x, y)), (table.x_axis, table.y_axis, table.values)
    table = VDT['delivery']('utils.lookuptable').LookupTable()
    if kind == 'file':
        table.load_csv(str(VDT['written']('table.csv', *content)))
    elif kind == 'curve':
        table.set_data(*content)
    elif kind == 'surface':
        table.table_type, table.x_list, table.y_list, table.values = 'table2D', *content
    flat = [cell for row in table.values for cell in (row if isinstance(row, list) else [row])]
    held = tuple([float(cell) for cell in part] for part in (table.x_axis, table.y_axis, flat))
    if not all(node == node for axis in held[:2] for node in axis) or any(b < a for axis in held[:2] for a, b in pairwise(axis)):
        raise ValueError('the axis of a table must ascend')
    return table.get_value, held


def run(case):
    kind, *content, spots = case
    if kind == 'interpolate':
        return interpolated(*content, spots)
    try:
        look, held = made(kind, content)
    except Exception as error:
        return VDT['refusal'](error)
    answers = asked(look, spots)
    if kind == 'curve' and len(content[0]) != len(content[1]):
        return answers[0]  # the C++ refuses such a curve when it is made, numpy at every lookup
    return held, answers
