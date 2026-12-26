"""The VDT delivery (engine/dynamics/vdt/vendor) and its C++ twin side by side, for the comparison cases of both.

Either side reads the same files: the database of a delivered aircraft, with some parameters or tables changed.
"""
import csv
import hashlib
import io
import math
from pathlib import Path
import re
import struct
import tempfile

DELIVERED = Path(__file__).resolve().parents[2] / 'engine/dynamics/vdt/vendor/db'
# Aircraft, motor, inverter or speed controller, propeller.
DRIVES = {'PMSM': ('kp2a_v05', 'EMRAX348', 'ECB2R1', 'X57CR18'), 'BLDC': ('kp2b_v23', 'KDE5215', 'FLAME80A', 'XOAR15x7j')}
PLACES = {'motor': 'prop/motor_{1}.csv', 'inverter': 'prop/inverter_{2}.csv', 'propeller': 'prop/propeller_{3}.csv',
          'converter': '3_propulsion_converter.csv', 'battery': '3_propulsion_battery.csv', 'CT': 'prop/table_CT.csv',
          'CP': 'prop/table_CP.csv', 'ocv': 'prop/table_ocv.csv', 'VocTb': 'prop/table_VocTb.csv', 'circuit': 'prop/table_c21700.csv'}
_held = {}


def native(name):
    """The C++ side, or nothing in the reference, where the delivery itself answers."""
    try:
        from foundation.native import load
    except ImportError:
        return None
    return load(name)


def delivery(name):
    """A module of the delivery, imported the way the program does it."""
    from importlib import import_module
    from engine.dynamics.vdt.loader import vendor
    vendor()
    return import_module('dynamic.' + name)


def workplace():
    """A folder of this process for the files both sides read. Its name is not English, as on many a computer here."""
    if 'folder' not in _held:
        _held['folder'] = tempfile.TemporaryDirectory(prefix='vdt_기체_')
    return Path(_held['folder'].name)


def written(name, content):
    """The path of a file with this content, or of none at all (None); one that has it already is left alone."""
    path = workplace() / name
    known = _held.setdefault('content', {})
    if name not in known or known[name] != content:
        path.parent.mkdir(parents=True, exist_ok=True)
        path.unlink(missing_ok=True) if content is None else path.write_bytes(content)
        known[name] = content
    return path


def delivered(kind, part):
    return (DELIVERED / DRIVES[kind][0] / place(kind, part)).read_bytes()


def changed(content, changes):
    """A `parameter,value` file with other values, further rows, or without a row (None)."""
    rows = list(csv.reader(io.StringIO(content.decode('utf-8-sig'))))
    left = dict(changes)
    kept = [rows[0]]
    for row in rows[1:]:
        name = row[0].strip() if row else ''
        if name in left:
            value = left.pop(name)
            if value is None:
                continue
            row = [name, value, *row[2:]]
        kept.append(row)
    kept += [[name, value] for name, value in left.items() if value is not None]
    text = io.StringIO()
    csv.writer(text, lineterminator='\n').writerows(kept)
    return text.getvalue().encode()


def place(kind, part):
    return PLACES[part].format(*DRIVES[kind])


def database(kind, changes):
    """The folder of a delivered database: `changes` holds new parameters of a part, the whole text of a file, or None for
    a file that is missing. A name with a slash is that of a further file."""
    originals = _held.setdefault(kind, {})
    for part in PLACES:
        if part not in originals:
            originals[part] = delivered(kind, part)
        change = changes.get(part, originals[part])
        written(f'{kind}/{place(kind, part)}', changed(originals[part], change) if isinstance(change, dict) else change)
    for name in changes:
        if '/' in name:
            written(f'{kind}/{name}', changes[name])
    return str(workplace() / kind)


def refusal(error):
    """Why something was refused, in words that both sides share.

    The delivery meets a text where it needs a number in the middle of a formula (TypeError), the C++ when it reads the
    file; an empty file ends the delivery's reader (StopIteration).
    """
    kind, text = type(error).__name__, str(error)
    if kind == 'TypeError' or 'is not a number' in text or 'invalid literal for int()' in text:
        return 'refused', 'a text where a number belongs'
    if kind == 'StopIteration' or 'without a first row' in text or kind == 'EmptyDataError':
        return 'refused', 'nothing in the file'
    if kind == 'ParserError' or 'longer than its first row' in text:
        return 'refused', 'a row that is too long'
    if kind == 'FileNotFoundError' or text.startswith('cannot read the file'):
        return 'refused', 'a file that is not there'
    if 'must ascend' in text:
        return 'refused', 'an axis that does not ascend'
    if text.startswith('Unsupported motor_type'):
        return 'refused', text.split("'")[1]
    return 'refused', kind, text


def ordinary(value):
    """A value of the delivery's blackboard as a plain Python one."""
    if isinstance(value, (str, bool)):
        return value
    if type(value).__name__ in ('bool', 'bool_'):
        return bool(value)
    return int(value) if isinstance(value, int) else float(value)


def fingerprint(readings):
    """The values of a step in their order, every bit of them; 0 and -0 are the same number."""
    digest = hashlib.sha256()
    for value in readings.values():
        if isinstance(value, bool):
            digest.update(b'1' if value else b'0')
        elif isinstance(value, str):
            digest.update(value.encode())
        else:
            digest.update(b'nan' if value != value else struct.pack('<d', value + 0.0))
    return digest.hexdigest()[:12]


# ---- made inputs

def near(rng, value, spread=1.0):
    """A number like the delivered one: the same, a little off, or up to five times as large or small. For a zero any small one."""
    kind = rng.random()
    if value == 0 and kind > 0.5:
        return 10 ** rng.uniform(-4, 0)
    if kind < 0.3 or value == 0:
        return value
    if kind < 0.7:
        return value * (1 + rng.uniform(-0.2, 0.2) * spread)
    return value * math.exp(rng.uniform(-1.6, 1.6) * spread)


def amount(rng, low, high):
    """A number from a range, now and then its end, nothing, or something far outside or that is no number."""
    kind = rng.random()
    if kind < 0.06:
        return rng.choice((0.0, 0.0, 0.0, -0.0, 1.0, float(low), float(high)))
    if kind < 0.085:
        return rng.choice((math.nan, math.inf, -math.inf, -1.0, 5e-324, 1e-12, 1e20))
    return rng.uniform(low, high)


class Parameter:
    """How a component of the delivery looks a parameter up: `db[...]`, `db.get(..., default)`, or through a helper of its
    own that takes the default (None: no limit) for whatever is not a usable number."""

    def __init__(self, default=None, *, optional=False, forgiving=False):
        self.default, self.optional, self.forgiving = default, optional or forgiving, forgiving


def read_by(module, *left_out):
    """The parameters a component looks up."""
    source = Path(__file__).resolve().parents[2] / f'engine/dynamics/vdt/vendor/dynamic/physic/propulsion/{module}.py'
    found = {}
    for way, name, default in re.findall(r"""(db\[|db\.get\(|_db_float\(|_db_value\()\s*['"](\w+)['"](?:,\s*(-?[\d.]+))?""",
                                         source.read_text(encoding='utf-8')):
        if name not in left_out:
            found[name] = Parameter(float(default) if default else None, optional=way != 'db[', forgiving=way.startswith('_db'))
    return found


# What a component that insists on a parameter cannot go on with.
UNUSABLE = (None, 'abc', '', '0', '0.0', '-0.0')


def stops(changes, read):
    """Whether one of the new values may stop a component. One such thing in a case is enough: which of two is met first is
    not the same on both sides."""
    return any(value in UNUSABLE and not read[name].forgiving or name == 'pack_number' and value in ('nan', 'inf', '-inf')
               for name, value in changes.items())


def altered(rng, content, read):
    """New values for some of the parameters that are `read`. At most one of them is unusable."""
    held = {}
    for row in csv.reader(io.StringIO(content.decode('utf-8-sig'))):
        if len(row) > 1 and row[0].strip() in read:
            try:
                held[row[0].strip()] = float(row[1])
            except ValueError:
                pass
    share, left_out = rng.choice((0.0, 0.1, 0.5, 1.0)), rng.choice((0.0, 0.0, 0.1, 0.6))
    changes = {}
    for name, how in read.items():
        value = held.get(name, how.default)
        if how.optional and rng.random() < left_out:
            changes[name] = rng.choice((None, 'abc', '', 'nan', 'inf', '-1', '0', '-0.5', '1e-13')) if how.forgiving and rng.random() < 0.5 else None
        elif rng.random() < share:
            changes[name] = as_text(rng, near(rng, 1.0 if value is None else value))
    if rng.random() < 0.3:
        changes[rng.choice(sorted(read))] = rng.choice((None, '0', '-0.0', 'nan', 'inf', '-inf', '-1.5', 'abc', '', '1e-13', '1e20'))
    if changes.get('pack_number') == '1e20':
        del changes['pack_number']  # more cells than an integer of the C++ can count
    if changes.get('cell_height') in ('inf', '-inf'):
        del changes['cell_height']  # the delivery cools with a complex number, and infinite times complex is no number
    return changes


def as_text(rng, value):
    """A number as somebody writes it into a file. Rounding makes no zero of one that is none: that is a mistake of its own."""
    text = rng.choice((repr, repr, '{:.4g}'.format, '{:.3f}'.format, '{:e}'.format, ' {} '.format))(float(value))
    return text if value == 0 or float(text) != 0 else repr(float(value))


def dressed(rng, rows, ends=('\n', '\n', '\n', '\r\n', '\r\n', '\r')):
    """Rows of cells as a file may hold them: byte order mark, line ends, quotes, blank lines, no end of the last line."""
    quoted = rng.random() < 0.15
    end = rng.choice(ends)
    lines = []
    for row in rows:
        whole = quoted and ''.join(row).strip()
        cells = ['"' + cell.replace('"', '""') + '"' if whole or any(c in cell for c in ',"\r\n') else cell for cell in row]
        lines.append(','.join(cells))
    text = end.join(lines) + (end if rng.random() < 0.8 else '')
    return (b'\xef\xbb\xbf' if rng.random() < 0.3 else b'') + text.encode()
