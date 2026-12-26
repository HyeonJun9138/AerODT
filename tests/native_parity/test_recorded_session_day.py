"""This program against the working day of the operating session recorded from the Python reference: its light parts, and a short day flown
to its end with the beginning of the next one. How the records were made, one command each:

    python tests/native_parity/session_day.py example --record --name parts --only without_a_day opened stopped_for_a_while flown_by_hand \\
        failures over_and_again put_away
    python tests/native_parity/session_day.py example --record --name short_day --only opened short_day_and_the_next put_away

On a computer whose sine is another one the recorded digests say nothing; the reference itself is flown there if it is at hand.
"""
import argparse
import gzip
import json
from pathlib import Path
import sys

import pytest

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import arithmetic  # noqa: E402
import session_day  # noqa: E402
from compare import REFERENCE  # noqa: E402


@pytest.mark.parametrize('name', sorted(path.name.removesuffix('.json.gz') for path in session_day.RECORDS.glob('*.json.gz')))
def test_the_session_answers_as_it_did(name):
    recorded = json.loads(gzip.decompress((session_day.RECORDS/f'{name}.json.gz').read_bytes()))
    asked = argparse.Namespace(**{key: recorded[key] for key in ('minutes', 'every', 'only')})
    then, day = recorded['blocks'], recorded['day']
    if not arithmetic.as_recorded():
        if not Path(REFERENCE).is_dir():
            pytest.skip(arithmetic.REASON)
        then = session_day.shortened(session_day.alone(Path(REFERENCE), day, asked)[0])
    now = session_day.shortened(session_day.alone(session_day.ROOT, day, asked)[0])
    for old, new in zip(then, now):
        changed = [kind for kind in {**old[2], **new[2]} if old[2].get(kind) != new[2].get(kind)]
        assert old == new, (f'{name}, from "{old[0]}" to "{old[1]}": {", ".join(changed) or "another story"} is different. '
                            f'See: tests/native_parity/session_day.py {day} --only {" ".join(asked.only)}')
    assert len(now) == len(then)
