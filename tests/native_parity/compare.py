"""The same inputs through the reference and through this program; every difference is shown.

python tests/native_parity/compare.py NAME [NAME ...] [--count 2000] [--seed 1] [--reference FOLDER]
python tests/native_parity/compare.py NAME --record     keep the reference's answers for test_recorded.py
                                                        (made inputs only, not the ones of a real day)
python tests/native_parity/compare.py NAME --lines engine/simulation/x.py [...]
                                                        and show the lines of the reference no case reached

NAME is a file in `cases/`. It defines

    def cases(rng, count):      yields up to `count` inputs (anything that can be copied); `rng` is a random.Random
    def run(case):              imports the module under test inside the function and returns its result

and may use `captured()` for inputs taken from a real day (real_day.py; `rebuild(arguments)` makes the objects in
them again), and set COMPARE_INPUTS = False when what a call leaves in its arguments does not matter. An exception counts as an answer (type and text).
Equal means equal: the type, the order of keys, and every bit of a float. Only 0 and 0.0 count as the same
number, unless the file sets STRICT_NUMBERS = True (needed where the text of the JSON is hashed or compared).

The reference is another copy of the program (AERODT_REFERENCE or --reference): the one from before a change, or the program as it
was in Python. This program is compared as it was last built.
"""
import argparse
import gzip
import hashlib
import json
import os
from pathlib import Path
import pickle
import runpy
import subprocess
import sys
import tempfile

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
sys.path.insert(0, str(HERE))
from places import REFERENCE  # noqa: E402
from plain import differences, readable  # noqa: E402


def interpreter():
    environment = ROOT / 'data/workspace/environment/web_venv'
    return str(next((path for path in (environment / 'Scripts/python.exe', environment / 'bin/python') if path.is_file()),
                    sys.executable))


def start(root, name, seed, count, output, native=True, lines=(), real=True):
    env = dict(os.environ, PYTHONIOENCODING='utf-8', PYTHONDONTWRITEBYTECODE='1', OMP_NUM_THREADS='1',
               OPENBLAS_NUM_THREADS='1', PYTHONHASHSEED='0')
    env.pop('PYTHONPATH', None)
    env['PARITY_LINES'] = os.pathsep.join(lines)
    env['PARITY_REAL'] = 'on' if real else 'off'
    if not native:
        env.pop('AERODT_NATIVE_LIBRARY', None)
    return subprocess.Popen([interpreter(), str(HERE / 'worker.py'), str(root), str(HERE / 'cases' / f'{name}.py'),
                             str(seed), str(count), str(output)], env=env, stdout=subprocess.PIPE, stderr=subprocess.STDOUT)


# JSBSim takes the Earth's magnetic field for today's date (UTC) from the clock, so these flights read another magnetometer every day.
# Both programs are asked on the same day and compared whole; only the answers that are kept leave the reading out.
OF_THE_DAY = {'runtime_vdt_kp2': 'magnetometer', 'vdt_controller_flights': 'magnetometer'}


def digest(value, name=None):
    return hashlib.sha256(repr(without(value, OF_THE_DAY.get(name))).encode()).hexdigest()[:16]


def without(value, part):
    if part is None or not isinstance(value, tuple):
        return value
    if len(value) == 2 and value[0] == part:
        return (part,)
    return tuple(without(item, part) for item in value)


def show_missed(path, missed):
    text = path.read_text(encoding='utf-8-sig').splitlines()
    print(f'  {path.name}: {len(missed)} lines no case reached')
    for number in missed[:400]:
        print(f'    {number}: {text[number - 1].strip()[:140]}')


def main():
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument('names', nargs='+')
    parser.add_argument('--count', type=int, default=2000)
    parser.add_argument('--seed', type=int, default=1)
    parser.add_argument('--reference', default=str(REFERENCE))
    parser.add_argument('--show', type=int, default=8)
    parser.add_argument('--record', action='store_true')
    parser.add_argument('--lines', nargs='+', default=[], metavar='PATH')
    arguments = parser.parse_args()
    if runpy.run_path(str(ROOT / 'foundation/native.py'))['state']() in ('missing', 'changed'):
        built = 'The C++ sources were changed after the last build. First: python tools/build_calculation.py --all'
        if arguments.record:
            raise SystemExit(built)
        print(built)
    failed = False
    for name in arguments.names:
        with tempfile.TemporaryDirectory() as folder:
            sides = {}
            for side, root in (('old', arguments.reference), ('new', ROOT)):
                output = Path(folder) / f'{side}.pickle'
                sides[side] = start(root, name, arguments.seed, arguments.count, output, side == 'new',
                                     arguments.lines if side == 'old' else (), not arguments.record), output
            loaded = {}
            for side, (process, output) in sides.items():
                text = process.communicate()[0].decode('utf-8', 'replace')
                if process.returncode:
                    print(f'{name}: the {side} side failed\n{text[-6000:]}')
                    failed = True
                    continue
                if text.strip():
                    print(f'[{side}] {text[-3000:]}')
                loaded[side] = pickle.loads(output.read_bytes())
        if len(loaded) != 2:
            continue
        old, new = loaded['old']['results'], loaded['new']['results']
        wrong = [index for index, (a, b) in enumerate(zip(old, new)) if a != b or repr(a) != repr(b)]  # Python says True == 1
        raised = sum(1 for (answer, _) in old if answer[1:2] == ('raised',))
        speed = loaded['old']['seconds'] / max(1e-9, loaded['new']['seconds'])
        print(f'{name}: {len(old)} cases, {len(wrong)} different, {raised} of them errors in the reference, '
              f'{loaded["old"]["seconds"]:.3f} s -> {loaded["new"]["seconds"]:.3f} s ({speed:.1f}x)')
        if not old or len(old) != len(new):
            print(f'  {len(old)} cases against {len(new)}')
            failed = True
        for path, missed in loaded['old']['lines'].items():
            show_missed(Path(arguments.reference) / path, missed)
        for index in wrong[:arguments.show]:
            failed = True
            for part, label in ((0, 'answer'), (1, 'inputs after the call')):
                for line in differences(old[index][part], new[index][part]):
                    print(f'  case {index} {label} {line}')
        if arguments.record and not wrong and old:
            # Checked again with every test run, so as many cases as take about a second and a half.
            old = old[:min(2000, max(40, int(len(old)*1.5/max(1.5, loaded['new']['wall']))))]
            record = {'seed': arguments.seed, 'count': len(old), 'digests': [digest(item, name) for item in old],
                      'examples': {str(index): readable(old[index][0])[:4000] for index in range(0, len(old), max(1, len(old) // 5))}}
            path = HERE / 'records' / f'{name}.json.gz'
            with gzip.GzipFile(path, 'wb', mtime=0) as stream:
                stream.write(json.dumps(record, ensure_ascii=False).encode('utf-8'))
            print(f'  {len(old)} cases kept in {path.relative_to(ROOT)} ({path.stat().st_size // 1024} KB)')
    return 1 if failed else 0


if __name__ == '__main__':
    raise SystemExit(main())
