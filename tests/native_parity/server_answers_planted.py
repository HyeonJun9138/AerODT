"""Would server_answers.py notice a mistake? Plants one at a time in the running program and plays an area with it.

    python tests/native_parity/server_answers_planted.py                      the mistakes of answers_planted.py, each in its area
    python tests/native_parity/server_answers_planted.py --only NAME ...      some of them
    python tests/native_parity/server_answers_planted.py --survey             which functions of the C++ calculations each area calls
    python tests/native_parity/server_answers_planted.py --every [--share 2/3]  after the survey: every such function once, all its numbers
                                                                              one part in a million too large, in the quickest area that calls it
    python tests/native_parity/server_answers_planted.py --again OUT/planted.json --by .1   what was not noticed there, in the four
                                                                              areas that call it most and with a larger mistake (a number that only decides
                                                                              something, like a distance to an obstacle, shows no small one)

No file of the program is changed: a mistake is put in when a module has been loaded, before anybody else takes a name out of it.
What the reference answered is taken from the folder server_answers.py keeps it in. Exit code 1 when a mistake was not noticed.
"""
import argparse
import concurrent.futures
import functools
import importlib.abc
import importlib.machinery
import json
import os
from pathlib import Path
import runpy
import shutil
import subprocess
import sys
import tempfile
import time

HERE = Path(__file__).resolve().parent


# ---- inside the process of the program -------------------------------------------------------------------------

class After(importlib.abc.MetaPathFinder):
    """Calls work[name](module) as soon as that module has been loaded."""

    def __init__(self, work):
        self.work = work

    def find_spec(self, name, path=None, target=None):
        if name not in self.work:
            return None
        spec = importlib.machinery.PathFinder.find_spec(name, path)
        if spec is None:
            return None
        work, run = self.work.pop(name), spec.loader.exec_module

        def exec_module(module):
            run(module)
            work(module)
        spec.loader.exec_module = exec_module
        return spec


def larger(value):
    """(the same with every number one part in a million larger, was there any); without a number: turned round, shorter or the opposite."""
    changed = scaled(value)
    if changed is not None:
        return changed, True
    if isinstance(value, bool):
        return not value, True
    if isinstance(value, (list, tuple)) and len(value) > 1 and type(value) in (list, tuple):
        return type(value)(reversed(value)), True
    if type(value) is dict and value:
        return dict(list(value.items())[:-1]), True
    if type(value) is int:
        return value + 1, True
    if type(value) is str and value:
        return value + '_', True
    if type(value) is bytes and value:
        return value[:-1] + bytes([value[-1] ^ 1]), True
    return value, False


def scaled(value):
    """A copy with larger numbers, or None when there is none in it."""
    import numpy
    if type(value) is float:
        return value * (1 + BY) if value and abs(value) < 1e300 else None
    if isinstance(value, numpy.ndarray) and value.dtype.kind == 'f' and value.size and numpy.any(value):
        return value * (1 + BY)
    if type(value) in (list, tuple):
        inner = [scaled(item) for item in value]
        return type(value)(old if new is None else new for old, new in zip(value, inner)) if any(item is not None for item in inner) else None
    if type(value) is dict:
        inner = {key: scaled(item) for key, item in value.items()}
        return {key: value[key] if new is None else new for key, new in inner.items()} if any(item is not None for item in inner.values()) else None
    if type(value).__module__.startswith('aerodt_native'):
        found = False
        for name in dir(type(value)):  # a record of the C++: the numbers in it that may be set
            if not name.startswith('_') and type(getattr(value, name, None)) is float and getattr(value, name):
                try:
                    setattr(value, name, getattr(value, name) * (1 + BY))
                    found = True
                except (AttributeError, TypeError, ValueError):
                    pass
        return value if found else None
    return None


BY = float(os.environ.get('AERODT_PLANTED_BY', '1e-6'))
CALLS = {}  # calculation.function: [calls, calls whose result could be changed]


def watch(chosen):
    """Every function and method of every calculation counts its calls; the chosen one answers wrongly."""
    def around(name, function):
        @functools.wraps(function)
        def call(*arguments, **named):
            result = function(*arguments, **named)
            if chosen == name:
                result, changed = larger(result)
            elif chosen is None:
                changed = CALLS.get(name, (0, 0))[1] or larger(result)[1] if type(result).__module__.split('.')[0] != 'aerodt_native' else True
            else:
                return result
            count = CALLS.setdefault(name, [0, 0])
            count[0] += 1
            count[1] += bool(changed)
            return result
        return call

    methods = []  # class, name, as it is, as it is watched

    class Dressed(type(sys)):
        """In the place of a calculation: the same but for the functions that are watched. The C++ itself keeps the real one."""

        def __init__(self, real, instead):
            super().__init__(real.__name__)
            object.__setattr__(self, '_kept', (real, instead))

        def __getattribute__(self, name):
            real, instead = object.__getattribute__(self, '_kept')
            return instead[name] if name in instead else getattr(real, name)

        def __setattr__(self, name, value):
            real, instead = object.__getattribute__(self, '_kept')
            instead.pop(name, None)
            setattr(real, name, value)

    def dress(module):
        calculation, instead = module.__name__.rpartition('.')[2], {}
        for name, value in list(vars(module).items()):
            if name.startswith('_'):
                continue
            if type(value).__name__ in ('builtin_function_or_method', 'pybind11_detail_function_record_v1_system_msvc') or type(value).__name__ == 'instancemethod':
                if chosen in (None, f'{calculation}.{name}'):
                    instead[name] = around(f'{calculation}.{name}', value)
            elif isinstance(value, type) and value.__module__.startswith('aerodt_native'):
                for method, inner in list(vars(value).items()):
                    full = f'{calculation}.{name}.{method}'
                    if method.startswith('_') or chosen not in (None, full):
                        continue
                    if type(inner).__name__ == 'instancemethod':
                        methods.append((value, method, inner, around(full, inner)))
                    elif isinstance(inner, staticmethod):
                        methods.append((value, method, inner, staticmethod(around(full, inner.__func__))))
        return Dressed(module, instead)

    def native(module):
        load, dressed, depth = module.load, {}, [0]

        def put(which):
            for kind, method, *pair in methods:
                setattr(kind, method, pair[which])

        def loaded(name):
            if name not in dressed:
                if not depth[0]:
                    put(0)  # a class of the C++ that is made now may stand on one with a watched method, which pybind11 refuses
                depth[0] += 1
                try:
                    dressed[name] = dress(load(name))
                finally:
                    depth[0] -= 1
                    if not depth[0]:
                        put(1)
            return dressed[name]
        module.load = loaded
    return {'foundation.native': native}


def inside(plant, arguments):
    """One side, like server_side.py, with something planted."""
    kind, _, name = plant.partition(':')
    work = watch(name if kind == 'larger' else None) if kind in ('larger', 'survey') else runpy.run_path(str(HERE / 'answers_planted.py'))['PLANTS'][name].work()
    sys.meta_path.insert(0, After(work))
    leave = os._exit

    def written(code):
        if kind in ('larger', 'survey'):
            Path(arguments[3]).with_name('calls.json').write_text(json.dumps(CALLS), encoding='utf-8')
        leave(code)
    os._exit = written
    sys.argv = [str(HERE / 'server_side.py'), *arguments]
    sys.path.insert(0, str(HERE))
    runpy.run_path(sys.argv[0], run_name='__main__')


# ---- outside ---------------------------------------------------------------------------------------------------

def play(answers, area, plant, limit_s):
    work = Path(tempfile.mkdtemp(prefix='planted_'))
    began, log = time.perf_counter(), work / 'log.txt'
    try:
        with open(log, 'wb') as stream:
            try:
                code = subprocess.run([answers.interpreter(), '-X', 'utf8', str(Path(__file__).resolve()), '--inside', plant, str(answers.ROOT), str(answers.STORIES / f'{area}.py'), str(work / 'workspace'),
                                       str(work / 'answers.pickle')], stdout=stream, stderr=subprocess.STDOUT, stdin=subprocess.DEVNULL, timeout=limit_s, cwd=answers.ROOT).returncode
            except subprocess.TimeoutExpired:
                code = 'too long'
        calls = json.loads((work / 'calls.json').read_text(encoding='utf-8')) if (work / 'calls.json').is_file() else {}
        side = None
        if not code and (work / 'answers.pickle').is_file():
            import pickle
            side = pickle.loads((work / 'answers.pickle').read_bytes())
        return side, calls, '' if side else f'ended with {code}: ' + log.read_text(encoding='utf-8', errors='replace')[-600:], round(time.perf_counter() - began, 1)
    finally:
        shutil.rmtree(work, ignore_errors=True)


def judge(answers, area, plant):
    """What the comparison says to an area played with a mistake in it."""
    story = answers.load(answers.STORIES / f'{area}.py')
    limit = getattr(story, 'LIMIT_S', 600)
    old = answers.played(answers.REFERENCE, area, limit, answers.KEPT)
    side, calls, trouble, spent = play(answers, area, plant, limit)
    row = {'plant': plant, 'area': area, 'seconds': spent, 'calls': calls.get(plant.partition(':')[2])}
    if side is None or side['trouble'] or old['trouble']:
        return {**row, 'noticed': True, 'answers': None, 'first': 'the story stopped: ' + (trouble or (side['trouble'] or '') or old['trouble']).strip()[-300:]}
    wrong = [found for found in answers.compare_rows(old, side, answers.load(answers.STORIES / 'on_purpose.py')) if not found['equal']]
    return {**row, 'noticed': bool(wrong), 'answers': len(wrong), 'first': f'{wrong[0]["method"]} {wrong[0]["path"]} {wrong[0]["label"]}: {wrong[0]["differences"][0]}'[:400] if wrong else ''}


def main():
    if sys.argv[1:2] == ['--inside']:
        return inside(sys.argv[2], sys.argv[3:7])
    sys.stdout.reconfigure(encoding='utf-8', errors='replace')
    sys.path.insert(0, str(HERE))
    import server_answers as answers
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument('--only', nargs='+', default=[])
    parser.add_argument('--survey', action='store_true')
    parser.add_argument('--area', nargs='+', help='with --survey: only these, added to what is known')
    parser.add_argument('--every', action='store_true')
    parser.add_argument('--share', default='1/1', help='with --every: this part of the list, for several computers')
    parser.add_argument('--again', nargs='+', help='planted.json of earlier runs')
    parser.add_argument('--by', default='1e-6', help='how much too large')
    parser.add_argument('--below', type=float, default=100., help='with --every: areas that take less than so many seconds')
    parser.add_argument('--called', default=str(HERE / 'captured/called.json'), help='what the survey has found')
    parser.add_argument('--out', default=str(answers.KEPT.parent / 'planted'))
    parser.add_argument('--places', type=int, default=4)
    arguments = parser.parse_args()
    os.environ['AERODT_PLANTED_BY'] = arguments.by
    out, called = Path(arguments.out), Path(arguments.called)
    out.mkdir(parents=True, exist_ok=True)
    pool = concurrent.futures.ThreadPoolExecutor(arguments.places)
    weight = lambda area: -getattr(answers.load(answers.STORIES / f'{area}.py'), 'WEIGHT', 1)  # noqa: E731
    if arguments.survey:
        found = json.loads(called.read_text(encoding='utf-8')) if arguments.area and called.exists() else {}
        for area, (side, calls, trouble, spent) in zip(areas := sorted(arguments.area or answers.areas(), key=weight), pool.map(lambda area: play(answers, area, 'survey:', 2400), areas)):
            print(f'{area}: {spent} s, {len(calls)} functions {trouble[-160:]!r}', flush=True)
            found[area] = {'seconds': spent, 'calls': calls}
        for path in (called, out / 'called.json'):
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(json.dumps(found, indent=1), encoding='utf-8')
        return 0
    if arguments.every:
        found = json.loads(called.read_text(encoding='utf-8'))
        quickest = {}
        for area, row in sorted(found.items(), key=lambda item: item[1]['seconds']):
            for name, (_, changed) in row['calls'].items():
                if changed:
                    quickest.setdefault(name, (area, row['seconds']))
        part, parts = map(int, arguments.share.split('/'))
        work = [(area, f'larger:{name}') for name, (area, seconds) in sorted(quickest.items(), key=lambda item: -item[1][1]) if seconds < arguments.below][part - 1::parts]
    elif arguments.again:
        found = json.loads(called.read_text(encoding='utf-8'))
        missed = sorted({row['plant'] for path in arguments.again for row in json.loads(Path(path).read_text(encoding='utf-8')) if not row['noticed'] and row['calls'] and row['calls'][1]})
        calling = lambda plant: [area for area, row in sorted(found.items(), key=lambda item: -item[1]['calls'].get(plant.partition(':')[2], [0])[0]) if plant.partition(':')[2] in row['calls'] and row['seconds'] < arguments.below][:4]  # noqa: E731
        work = [(calling(plant), plant) for plant in missed]
    else:
        plants = runpy.run_path(str(HERE / 'answers_planted.py'))['PLANTS']
        work = [(plants[name].area, f'by_hand:{name}') for name in (arguments.only or plants)]
        work.sort(key=lambda item: weight(item[0]))

    def judged(item):
        where, plant = item
        for area in where if isinstance(where, list) else [where]:
            row = judge(answers, area, plant)
            if row['noticed']:
                break
        return row
    rows = []
    for row in pool.map(judged, [item for item in work if item[0]]):
        rows.append(row)
        print(f'{"noticed" if row["noticed"] else "NOT NOTICED"} | {row["plant"]} | {row["area"]} | {row["calls"]} | {row["answers"]} answers | {row["first"][:260]!r}', flush=True)
        (out / 'planted.json').write_text(json.dumps(rows, ensure_ascii=False, indent=1), encoding='utf-8')
    seen = {row['plant'] for row in rows if row['noticed']}
    without = {row['plant'] for row in rows if row['calls'] and not row['calls'][1]} - seen  # its answers hold nothing that could be changed: no mistake was made
    missed = {row['plant'] for row in rows} - seen - without
    print(f'{len({row["plant"] for row in rows})} mistakes, {len(without)} of them changed nothing, {len(missed)} not noticed: {", ".join(sorted(missed))}')
    return 1 if missed else 0


if __name__ == '__main__':
    raise SystemExit(main())
