"""Spoiled inputs for every calculation: each has to end as an answer or an error, never as a crash, an endless loop or a full memory.

python tests/native_parity/odd_inputs.py [NAME ...] [--seconds 60] [--seed 1] [--jobs 4]     all files of `cases/` without a NAME
python tests/native_parity/odd_inputs.py NAME --against-the-old        and say where the program answers otherwise than the reference
python tests/native_parity/odd_inputs.py NAME --against-the-old --same-kind    only finite numbers for numbers and text for text: there both have to agree
python tests/native_parity/odd_inputs.py NAME --only INDEX [--seed 1]  one input again: what was spoiled, and how it ends

In Python a wrong value ends as an exception. A calculation in C++ can take the whole server with it. So every case of compare.py is
taken, one to three of its values are replaced by something that does not belong there (no number, a huge one, another type, an entry
less, an array of another shape), and the call is made in a process of its own that may not take more than a few gigabytes. With a library
built by `tools/build_calculation.py --all --sanitize` (AERODT_NATIVE_LIBRARY) every read outside of memory counts as a crash too.
"""
import argparse
import collections
from concurrent.futures import ThreadPoolExecutor
import copy
import ctypes
import hashlib
import importlib.util
import json
import math
import os
from pathlib import Path
import random
import struct
import subprocess
import sys
import tempfile
import time

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
from compare import REFERENCE, ROOT, interpreter  # noqa: E402

MEMORY = 6 * 2 ** 30
HANGS_AFTER_S = 30.
# What a child writes down in the place of the index of a call that goes on. A file of cases may fly for minutes to make the next one.
BEFORE, THROUGH, BETWEEN = -1, -2, -3
MOST_FAULTS = 6
NUMBERS = (math.nan, math.inf, -math.inf, 0, 0., -1, -.5, 1e308, -1e308, 5e-324, 2 ** 31, 2 ** 63, -2 ** 63, 2 ** 64 + 1, 10 ** 30, 1e9, True, None, '7', 'x', '', [], {}, (1., 2.))
TEXTS = ('', 'x', 'y' * 3000, 'a\0b', '\ud800', '한글', None, 5, 1.5, True, [], {})
OTHERS = (None, 0, 1.5, math.nan, 'x', True, [], {}, (), [None], {'x': None})


def places(value, path=(), depth=0):
    """(path, container, key) of everything inside a value that can be replaced."""
    if depth > 12:
        return
    if isinstance(value, dict):
        for key in list(value):
            yield (*path, key), value, key
            yield from places(value[key], (*path, key), depth + 1)
    elif isinstance(value, list):
        for index in range(len(value)):
            yield (*path, index), value, index
            yield from places(value[index], (*path, index), depth + 1)
    elif isinstance(value, tuple):
        for index in range(len(value)):  # a tuple is replaced through what holds it
            yield (*path, index), value, index
            yield from places(value[index], (*path, index), depth + 1)
    elif hasattr(value, '__dict__') and not callable(value) and type(value).__module__ != 'numpy':
        for key in list(vars(value)):
            yield (*path, f'.{key}'), value, key
            yield from places(vars(value)[key], (*path, f'.{key}'), depth + 1)


def one_of(values, rng):
    return copy.deepcopy(rng.choice(values))  # a list of its own: another value may be put into it


def another(value, rng):
    """Something in the place of a value that does not belong there."""
    kind = type(value)
    if kind.__module__ == 'numpy' and kind.__name__ == 'ndarray':
        import numpy
        def filled(x):
            other = value.astype(float) if value.dtype != object else value.copy()
            if other.size:
                other.flat[rng.randrange(other.size)] = x
            return other
        ways = [lambda: value[:0], lambda: value[:-1], lambda: value.reshape(-1), lambda: value[::2], lambda: value.astype(numpy.float32), lambda: value.astype(numpy.int32),
                lambda: value.tolist(), lambda: value[None], lambda: numpy.asfortranarray(value), lambda: filled(math.nan), lambda: filled(math.inf), lambda: filled(1e308), lambda: None]
        try:
            return rng.choice(ways)()
        except (ValueError, TypeError, IndexError, OverflowError):
            return None
    if isinstance(value, bool):
        return rng.choice((None, 2, 'yes', not value, .5, []))
    if isinstance(value, (int, float)):
        return one_of((*NUMBERS, -value, value * 1e6 if abs(value) < 1e300 else 0., value * 1e-6), rng)
    if isinstance(value, str):
        return one_of(TEXTS, rng)
    if isinstance(value, (list, tuple)):
        items = list(value)
        way = rng.randrange(8)
        if way == 0:
            items = []
        elif way == 1:
            items = items[:rng.randrange(len(items) + 1)]
        elif way == 2 and items:
            items.append(copy.deepcopy(rng.choice(items)))
        elif way == 3:
            items.reverse()
        elif way == 4 and items:
            items[rng.randrange(len(items))] = one_of(OTHERS, rng)
        elif way == 5:
            deep = []
            for _ in range(rng.choice((40, 700))):
                deep = [deep]
            return deep
        elif way == 6:
            return one_of(OTHERS, rng)
        else:
            return tuple(items) if isinstance(value, list) else items
        return items if isinstance(value, list) else tuple(items) if type(value) is tuple else items
    if isinstance(value, dict):
        other, way = dict(value), rng.randrange(6)
        if way == 0:
            return {}
        if way == 1 and other:
            del other[rng.choice(list(other))]
        elif way == 2:
            other[rng.choice((5, None, 'more', ''))] = one_of(OTHERS, rng)
        elif way == 3 and len(other) > 1:
            a, b = rng.sample(list(other), 2)
            other[a], other[b] = other[b], other[a]
        elif way == 4 and other:
            other[rng.choice(list(other))] = one_of(OTHERS, rng)
        else:
            return one_of(OTHERS, rng)
        return other
    return one_of(OTHERS, rng)


def another_of_its_kind(value, rng):
    """Something a page or a file could hold in the place of a value: a finite number for a number, text for text."""
    if isinstance(value, bool):
        return not value
    if isinstance(value, (int, float)):
        return rng.choice((0, 0., 1, -1, -.5, 90., 360, 1e5, -1e5, -value, value * 1.5, value * 1e-6))
    if isinstance(value, str):
        return rng.choice(('', 'x', 'deck:', 'a b', '\ud55c\uae00'))
    if isinstance(value, list) and value:
        return rng.choice((value[:rng.randrange(len(value) + 1)], value[::-1], [*value, copy.deepcopy(rng.choice(value))]))
    return value


def put(case, path, value):
    """The case with another value at a path; tuples on the way are made anew."""
    if not path:
        return value
    key, rest = path[0], path[1:]
    if isinstance(case, dict) or isinstance(case, list):
        case[key] = put(case[key], rest, value)
        return case
    if isinstance(case, tuple):
        items = list(case)
        items[key] = put(items[key], rest, value)
        return type(case)(*items) if hasattr(case, '_fields') else tuple(items)
    object.__setattr__(case, key[1:], put(getattr(case, key[1:]), rest, value))
    return case


def spoil(case, rng, told=None, replace=another):
    """The case with one to three values replaced. A way of a case file to say what to do (its first word) is left alone half of the time."""
    for _ in range(rng.choice((1, 1, 1, 2, 3))):
        found, seen = None, 0
        for path, _, _ in places(case):
            seen += 1
            if rng.random() * seen < 1.:
                found = path
            if seen > 4000:
                break
        if found is None:
            return case
        old = holder = case
        for key in found:
            holder = old
            old = getattr(old, key[1:]) if isinstance(key, str) and key.startswith('.') and not isinstance(old, dict) else old[key]
        if len(found) == 1 and isinstance(old, str) and rng.random() < .5:
            continue
        if replace is another_of_its_kind and isinstance(holder, tuple) and found[-1] == 0 and isinstance(old, str):
            continue  # the name of what to call
        new = replace(old, rng)
        if told is not None:
            told.append(('/'.join(map(str, found)), repr(old)[:120], repr(new)[:120]))
        try:
            case = put(case, found, new)
        except (AttributeError, TypeError):
            continue
    return case


def limit_memory():
    """This process may not take more than MEMORY: what asks for more gets a MemoryError and not the memory of everybody else."""
    if os.name != 'nt':
        import resource
        resource.setrlimit(resource.RLIMIT_DATA, (MEMORY, MEMORY))
        return

    class Basic(ctypes.Structure):
        _fields_ = [('process_time', ctypes.c_int64), ('job_time', ctypes.c_int64), ('flags', ctypes.c_uint32), ('smallest', ctypes.c_size_t), ('largest', ctypes.c_size_t),
                    ('processes', ctypes.c_uint32), ('affinity', ctypes.c_size_t), ('priority', ctypes.c_uint32), ('scheduling', ctypes.c_uint32)]

    class Extended(ctypes.Structure):
        _fields_ = [('basic', Basic), ('counters', ctypes.c_uint64 * 6), ('process_memory', ctypes.c_size_t), ('job_memory', ctypes.c_size_t),
                    ('peak_process', ctypes.c_size_t), ('peak_job', ctypes.c_size_t)]

    kernel = ctypes.WinDLL('kernel32', use_last_error=True)
    kernel.SetErrorMode(3)  # a crash ends the process at once, without a window and without a report to Windows
    kernel.CreateJobObjectW.restype = kernel.GetCurrentProcess.restype = ctypes.c_void_p
    kernel.SetInformationJobObject.argtypes = [ctypes.c_void_p, ctypes.c_int, ctypes.c_void_p, ctypes.c_uint32]
    kernel.AssignProcessToJobObject.argtypes = [ctypes.c_void_p, ctypes.c_void_p]
    job, limits = kernel.CreateJobObjectW(None, None), Extended()
    limits.basic.flags, limits.process_memory = 0x100, MEMORY  # JOB_OBJECT_LIMIT_PROCESS_MEMORY
    if not kernel.SetInformationJobObject(job, 9, ctypes.byref(limits), ctypes.sizeof(limits)) or not kernel.AssignProcessToJobObject(job, kernel.GetCurrentProcess()):
        raise ctypes.WinError(ctypes.get_last_error())


def load_cases(root, name):
    """The file of cases as worker.py loads it."""
    from worker import captured
    root = Path(root).resolve()
    sys.path[:] = [str(root), str(root / 'platform'), *(path for path in sys.path if path and Path(path).resolve() not in (HERE, root))]
    os.chdir(root)
    os.environ['AERODT_CELESTRAK'] = 'off'
    loaded = []
    for label, path in (('parity_plain', HERE / 'plain.py'), ('parity_cases', HERE / 'cases' / f'{name}.py')):
        spec = importlib.util.spec_from_file_location(label, path)
        module = importlib.util.module_from_spec(spec)
        if loaded:
            module.captured, module.rebuild, module.turning_point = captured(name), loaded[0].rebuild, loaded[0].turning_point
        spec.loader.exec_module(module)
        loaded.append(module)
    return loaded


def child(root, name, seed, first, last, seconds, note, replace):
    """Make the calls from `first` on and write down before each which one it is."""
    limit_memory()
    helper, module = load_cases(root, name)
    shape = helper.with_commas if getattr(module, 'COMMAS', False) else lambda value: value  # as in worker.py
    began = time.monotonic()
    with open(note, 'r+b', buffering=0) as progress, open(f'{note}.{first}', 'wb', buffering=0) as outcomes:
        def at(place):
            progress.seek(0)
            progress.write(struct.pack('<qd', place, time.time()))

        def ended(*row):
            at(BETWEEN)
            outcomes.write(json.dumps(row).encode() + b'\n')
        for index, case in enumerate(module.cases(random.Random(seed), last)):
            if index >= last or time.monotonic() - began > seconds:
                break
            if index < first:
                continue
            try:
                spoiled = spoil(copy.deepcopy(case), random.Random(f'{seed} {index}'), replace=replace)
            except Exception:  # a value that takes no other one, or lists of lists of lists too deep to copy
                continue
            at(index)
            answer = None
            try:
                answer = module.run(spoiled)
                try:
                    row = 'answer', hashlib.sha256(repr(shape(helper.by_value(helper.plain(answer)))).encode('utf-8', 'surrogatepass')).hexdigest()[:16]
                except RecursionError:
                    row = 'answer', 'too deep to compare'
            except Exception as error:
                row = type(error).__name__, str(error)[:200]
            answer = spoiled = None  # what filled the memory goes before anything is written down
            ended(index, *row)
        at(THROUGH)


def attend(root, name, options, last=None, seconds=None, only=None):
    """Run children until all inputs are through; (outcomes, faults). A fault is (index, what happened, last words)."""
    first, faults, outcomes, seconds = 0 if only is None else only, [], [], seconds or options.seconds
    last = last if only is None else only + 1
    env = dict(os.environ, PYTHONIOENCODING='utf-8', PYTHONDONTWRITEBYTECODE='1', OMP_NUM_THREADS='1', OPENBLAS_NUM_THREADS='1', PYTHONHASHSEED='0', PYTHONFAULTHANDLER='1')
    if Path(root).resolve() != ROOT:
        env.pop('AERODT_NATIVE_LIBRARY', None)
    end = time.monotonic() + seconds
    while (last is None or first < last) and len(faults) < MOST_FAULTS and time.monotonic() < end:
        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as folder:
            note, words = Path(folder) / 'note', Path(folder) / 'words'
            note.write_bytes(struct.pack('<qd', BEFORE, time.time()))
            with words.open('wb') as stream:
                process = subprocess.Popen([interpreter(), str(HERE / 'odd_inputs.py'), '--child', str(root), name, str(options.seed), str(first), str(last or 10 ** 9),
                                            str(max(1., end - time.monotonic())), str(note), *(['--same-kind'] if options.same_kind else [])], env=env, stdout=stream, stderr=subprocess.STDOUT, cwd=ROOT)
            hung = False
            while process.poll() is None:
                time.sleep(.1)
                index, began = struct.unpack('<qd', note.read_bytes())
                if time.time() - began > (options.hangs if index >= 0 else 300.):
                    process.kill()
                    process.wait()
                    hung = True
            index, _ = struct.unpack('<qd', note.read_bytes())
            result = Path(f'{note}.{first}')
            if result.is_file():
                outcomes += [tuple(json.loads(line)) for line in result.read_bytes().splitlines(keepends=True) if line.endswith(b'\n')]
            if process.returncode == 0:
                break
            text = words.read_text(encoding='utf-8', errors='replace').strip()
            if hung and index == BETWEEN:  # the file of cases makes the next one for too long
                break
            if index < 0:
                return outcomes, [*faults, (index, {BEFORE: 'did not begin', THROUGH: 'did not end'}.get(index, 'stopped between two calls'), text[-1500:])]
            faults.append((index, f'no end within {options.hangs:.0f} s' if hung else f'crash {process.returncode & 0xffffffff:#x}', text[-1500:]))
            first = index + 1
    return outcomes, faults


def look(name, options):
    """One file of cases: its spoiled inputs through this program; what goes wrong is tried in the reference as well."""
    began = time.monotonic()
    outcomes, faults = attend(ROOT, name, options)
    rows = []
    for index, what, words in faults:
        there = '' if index < 0 else said(attend(options.reference, name, options, only=index, seconds=options.hangs * 3))
        rows.append((index, what, there, words))
    kinds = collections.Counter('answer' if kind == 'answer' else 'error' for _, kind, _ in outcomes)
    others = []
    if options.against_the_old and outcomes:
        before = {index: (kind, text) for index, kind, text in attend(options.reference, name, options, last=outcomes[-1][0] + 1, seconds=options.seconds * 20)[0]}
        others = [(index, before[index], (kind, text)) for index, kind, text in outcomes if index in before and differs(before[index], (kind, text))]
    return name, kinds, rows, others, len(outcomes), time.monotonic() - began


def differs(old, new):
    """An answer in the place of an error, another answer, an error of another kind. The words of an error may differ."""
    return old != new if old[0] == new[0] == 'answer' else old[0] != new[0]


def said(result):
    outcomes, faults = result
    return faults[0][1] if faults else ' '.join(outcomes[0][1:])[:120] if outcomes else 'nothing'


def main():
    sys.stdout.reconfigure(errors='backslashreplace')  # half of a character is one of the spoiled texts
    if sys.argv[1:2] == ['--child']:
        root, name, seed, first, last, seconds, note = sys.argv[2:9]
        return child(root, name, int(seed), int(first), int(last), float(seconds), note, another_of_its_kind if '--same-kind' in sys.argv else another)
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument('names', nargs='*')
    parser.add_argument('--seconds', type=float, default=60., help='for each file of cases')
    parser.add_argument('--seed', type=int, default=1)
    parser.add_argument('--jobs', type=int, default=4)
    parser.add_argument('--hangs', type=float, default=HANGS_AFTER_S, help='seconds after which a call counts as endless')
    parser.add_argument('--reference', default=REFERENCE)
    parser.add_argument('--against-the-old', action='store_true')
    parser.add_argument('--same-kind', action='store_true')
    parser.add_argument('--only', type=int)
    options = parser.parse_args()
    names = options.names or sorted(path.stem for path in (HERE / 'cases').glob('*.py') if 'def cases' in path.read_text(encoding='utf-8'))
    if options.only is not None:
        _, module = load_cases(ROOT, names[0])
        case = next(case for index, case in enumerate(module.cases(random.Random(options.seed), options.only + 1)) if index == options.only)
        told = []
        spoil(copy.deepcopy(case), random.Random(f'{options.seed} {options.only}'), told, another_of_its_kind if options.same_kind else another)
        for path, old, new in told:
            print(f'  {path}: {old} -> {new}')
        for label, root in (('reference', options.reference), ('this program', ROOT)):
            outcomes, faults = attend(root, names[0], options, only=options.only, seconds=options.hangs * 3)
            print(f'{label}:', said((outcomes, faults)), *(f'\n{words}' for _, _, words in faults))
        return 0
    failed = False
    with ThreadPoolExecutor(options.jobs) as pool:
        for name, kinds, rows, others, count, took in pool.map(lambda name: look(name, options), names):
            worse = [row for row in rows if row[1] != row[2]]
            failed |= bool(worse)
            same = f' ({len(rows) - len(worse)} of them the same in the reference)' if len(rows) > len(worse) else ''
            print(f'{name}: {count} spoiled inputs, {kinds["answer"]} answers, {kinds["error"]} errors, {len(rows)} bad ends{same}, {took:.0f} s', flush=True)
            for index, what, there, words in rows:
                print(f'  input {index}: {what}; the reference: {there}\n    ' + '\n    '.join(words.splitlines()[-14:]), flush=True)
            for index, old, new in others[:12]:
                print(f'  input {index}: the reference {" ".join(old)[:150]} | here {" ".join(new)[:150]}', flush=True)
            if others:
                print(f'  {len(others)} of {count} end otherwise than in the reference', flush=True)
    return 1 if failed else 0


if __name__ == '__main__':
    raise SystemExit(main())
