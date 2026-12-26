"""The calculations still answer what the Python version answered when they were moved to C++.

`compare.py NAME --record` keeps a digest of each answer of the reference. The inputs are made again
from the same seed, so a changed answer names its case; run compare.py against the reference copy, or
git's last Python version, to see the values.
"""
import gzip
import json
from pathlib import Path
import pickle
import tempfile

import pytest

from tests.native_parity import arithmetic, compare
from tests.native_parity.plain import readable

HERE = Path(__file__).resolve().parent


@pytest.mark.skipif(not arithmetic.as_recorded(), reason=arithmetic.REASON)
@pytest.mark.parametrize('name', sorted(path.name[:-8] for path in (HERE / 'records').glob('*.json.gz')))
def test_answers_are_the_recorded_ones(name):
    record = json.loads(gzip.open(HERE / 'records' / f'{name}.json.gz').read())
    with tempfile.TemporaryDirectory() as folder:
        output = Path(folder) / 'new.pickle'
        process = compare.start(compare.ROOT, name, record['seed'], record['count'], output, real=False)
        text = process.communicate()[0].decode('utf-8', 'replace')
        assert process.returncode == 0, text[-4000:]
        results = pickle.loads(output.read_bytes())['results']
    assert len(results) == record['count']
    changed = [index for index, item in enumerate(results) if compare.digest(item, name) != record['digests'][index]]
    shown = [f'case {index}: {record["examples"].get(str(index), "")[:300]} -> {readable(results[index][0])[:300]}'
             for index in changed[:5]]
    assert not changed, f'{len(changed)} of {len(results)} answers changed\n' + '\n'.join(shown)
