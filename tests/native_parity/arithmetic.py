"""Whether this computer calculates like the one the recorded answers were made on.

sin, pow and their kind come from the C library of the system and from numpy's kernels for the processor at hand. Between two
versions of Windows, or on Linux, they differ in the last bit now and then. The recorded answers are compared bit by bit, so they
only say something where these functions answer the same.

    python tests/native_parity/arithmetic.py --record     after making the records on another computer
"""
import hashlib
import json
import math
from pathlib import Path
import platform
import random
import struct
import sys

RECORD = Path(__file__).resolve().parent / 'records' / 'arithmetic.json'
REASON = 'the recorded answers were made with another C library or another numpy; compare.py and day.py compare with the reference'


def digest(count=30000):
    import numpy
    rng, rows = random.Random(20261224), hashlib.sha256()
    angles, units, sizes = [], [], []
    for _ in range(count):
        angle, unit, size = rng.uniform(-7., 7.), rng.uniform(-1., 1.), 10.**rng.uniform(-6., 6.)
        rows.update(struct.pack('<17d', math.sin(angle), math.cos(angle), math.tan(angle), math.atan(angle), math.sinh(angle), math.cosh(angle),
                                math.tanh(angle), math.exp(angle), math.expm1(unit), math.asin(unit), math.acos(unit), math.log(size),
                                math.log10(size), math.log2(size), math.log1p(size), math.atan2(angle, unit), size**unit))
        angles.append(angle)
        units.append(unit)
        sizes.append(size)
    angle, unit, size = map(numpy.array, (angles, units, sizes))
    for values in (numpy.sin(angle), numpy.cos(angle), numpy.tan(angle), numpy.arctan2(angle, unit), numpy.hypot(angle, unit), numpy.exp(angle),
                   numpy.log(size), numpy.power(size, unit), numpy.arcsin(unit), numpy.arccos(unit), numpy.sin(angle.astype('f4'))):
        rows.update(values.tobytes())
    return rows.hexdigest()


def as_recorded():
    return RECORD.is_file() and json.loads(RECORD.read_text(encoding='utf-8'))['digest'] == digest()


if __name__ == '__main__':
    import numpy
    here = {'digest': digest(), 'made_on': f'{platform.platform()}, Python {platform.python_version()}, numpy {numpy.__version__}'}
    if '--record' in sys.argv[1:]:
        RECORD.write_text(json.dumps(here, indent=1) + '\n', encoding='utf-8', newline='\n')
    print(here, 'as recorded' if as_recorded() else REASON)
