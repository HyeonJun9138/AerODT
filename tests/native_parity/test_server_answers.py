"""The answers of the server, a few quick areas against the Python reference; all of them: server_answers.py."""
from pathlib import Path
import subprocess
import sys

import pytest

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
from places import REFERENCE  # noqa: E402


@pytest.mark.skipif(not (REFERENCE / 'platform/server').is_dir(), reason='the Python reference is not on this computer')
@pytest.mark.parametrize('area', ['shell', 'conflicts', 'rules'])
def test_the_server_answers_as_the_reference(area, tmp_path):
    done = subprocess.run([sys.executable, str(HERE / 'server_answers.py'), '--area', area, '--kept', 'no', '--out', str(tmp_path)],
                          capture_output=True, text=True, encoding='utf-8', errors='replace', timeout=900)
    assert done.returncode == 0, done.stdout[-4000:] + done.stderr[-2000:]


def test_a_changed_number_is_seen():
    sys.path.insert(0, str(HERE))
    from server_answers import Difference
    seen = Difference({'spent_s': ('any', 'measured'), 'image[*]': (1e-6, 'BLAS')})
    seen.value({'a': [1., 2.], 'spent_s': 3, 'image': [1.], 'b': 1}, {'b': 1., 'a': [1., 2.0000000000000004], 'spent_s': 4, 'image': [1.0000001]})
    assert len(seen.found) == 1 and seen.found[0].startswith('a[1]'), seen.found


def test_ids_made_by_chance_are_compared_by_their_places():
    sys.path.insert(0, str(HERE))
    from server_answers import by_order
    first, second = (f'psu-{digit * 12}4{digit * 3}8{digit * 15}'.encode() for digit in 'ab')
    ids = {}
    assert by_order(first + b' ' + second, ids) == b'psu-1 psu-2'
    assert by_order(second + b' m-3 ' + first, ids) == b'psu-2 m-3 psu-1'
