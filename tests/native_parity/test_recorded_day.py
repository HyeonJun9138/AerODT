"""This program against the operating days recorded from the Python reference (day.py --record).

AERODT_DAY_MINUTES flies more of each day than the first minutes."""
import gzip
import json
import os
from pathlib import Path
import sys

import pytest

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import arithmetic  # noqa: E402
import day  # noqa: E402

MINUTES = float(os.environ.get('AERODT_DAY_MINUTES', 5))


@pytest.mark.skipif(not arithmetic.as_recorded(), reason=arithmetic.REASON)
@pytest.mark.parametrize('name', sorted(path.name.removesuffix('.json.gz') for path in day.RECORDS.glob('*.json.gz')))
def test_the_day_goes_as_it_did(name):
    recorded = json.loads(gzip.decompress((day.RECORDS/f'{name}.json.gz').read_bytes()))
    ticks, tick_s = recorded['block_ticks'], day.tick_of(day.day_file(name))
    wanted = recorded['blocks'][:round(MINUTES*60./(ticks*tick_s))]
    opens_s, flown = day.fly_alone(day.ROOT, name, len(wanted)*ticks*tick_s/60., ticks)
    for index, (old, row) in enumerate(zip(wanted, flown)):
        new = day.short(row)
        changed = [part for part in old[1] if old[1][part] != new[1].get(part)] + ['the calls in between']*(old[0] != new[0])
        assert old == new, (f'{name} goes another way in the {ticks*tick_s:g} s before {day.clock(row[3])}: {", ".join(changed)}; '
                            f'{old[2] or "no error"} then, {new[2] or "no error"} now. See: tests/native_parity/day.py {name}')
    assert len(flown) == len(wanted)
