"""Would the comparison cases notice a mistake? Small mistakes are made in the old Python module, one at a time, and the cases
run on it. A mistake whose answers are all right was not noticed: either it changes nothing or a case is missing.

    mutate.py MODULE [--count 600] [--seed 5] [--workers 3] [--only FROM-TO] [--cases NAME] [--out LEFT.json] [--again LEFT.json]

Run it from the folder of the program:
    python tests/native_parity/mutate.py models/terminal_plan.py --count 300 --workers 4
It needs no build, only the reference, and may run on another computer. A change that finds no end or eats memory is stopped.
Each change is tried on those cases only that reach its statement: the others cannot tell. The cases are asked in another order than
at first. One whose answer depends on the cases before it (a cache, a module variable, an object kept between two calls) would notice
every change; it is left out and named.
"""
import argparse
import ast
import copy
import ctypes
import importlib
import importlib.util
import itertools
import json
import multiprocessing
import multiprocessing.connection
import os
from pathlib import Path
import random
import sys
import time
import types

LANE = Path(os.environ.get('AERODT_LANE') or Path(__file__).resolve().parents[2])
sys.path.insert(0, str(Path(__file__).resolve().parent))
from places import REFERENCE  # noqa: E402

SLOW_SUM = 'def _plain_sum(values):\n total = 0\n for value in values:\n  total = total + value\n return total\n'

COMPARE = {ast.Lt: (ast.LtE, ast.GtE), ast.LtE: (ast.Lt, ast.Gt), ast.Gt: (ast.GtE, ast.LtE), ast.GtE: (ast.Gt, ast.Lt),
           ast.Eq: (ast.NotEq,), ast.NotEq: (ast.Eq,), ast.In: (ast.NotIn,), ast.NotIn: (ast.In,), ast.Is: (ast.IsNot,), ast.IsNot: (ast.Is,)}
BINARY = {ast.Add: (ast.Sub,), ast.Sub: (ast.Add,), ast.Mult: (ast.Div,), ast.Div: (ast.Mult, ast.FloorDiv), ast.Mod: (ast.FloorDiv,),
          ast.FloorDiv: (ast.Div,)}


def number(value):
    return isinstance(value, (int, float)) and not isinstance(value, bool)


def changes_of(node):
    """(what, function that changes a copy of this node in place or returns a new one)"""
    if isinstance(node, ast.Compare):
        for index, operator in enumerate(node.ops):
            for other in COMPARE.get(type(operator), ()):
                def change(n, index=index, other=other):
                    n.ops[index] = other()
                yield f'{type(operator).__name__} -> {other.__name__}', change
    if isinstance(node, ast.BinOp):
        for other in BINARY.get(type(node.op), ()):
            def change(n, other=other):
                n.op = other()
            yield f'{type(node.op).__name__} -> {other.__name__}', change
        yield 'left only', lambda n: n.left
        yield 'right only', lambda n: n.right
        if isinstance(node.op, (ast.Add, ast.Mult)) and isinstance(node.left, ast.BinOp) and type(node.left.op) is type(node.op):
            # (a + b) + c -> a + (b + c): the last bit
            def regroup(n):
                return ast.BinOp(n.left.left, n.op, ast.BinOp(n.left.right, n.op, n.right))
            yield 'grouped from the right', regroup
        if isinstance(node.op, ast.Div) and isinstance(node.left, ast.BinOp) and isinstance(node.left.op, ast.Mult):
            def divide_first(n):
                return ast.BinOp(n.left.left, ast.Mult(), ast.BinOp(n.left.right, ast.Div(), n.right))
            yield 'divided first', divide_first
    if isinstance(node, ast.BoolOp):
        def change(n):
            n.op = ast.Or() if isinstance(n.op, ast.And) else ast.And()
        yield 'and <-> or', change
        for index in range(len(node.values)):
            def drop(n, index=index):
                del n.values[index]
                return n.values[0] if len(n.values) == 1 else n
            yield f'without part {index}', drop
    if isinstance(node, ast.UnaryOp):
        yield f'without {type(node.op).__name__}', lambda n: n.operand
    if isinstance(node, ast.Constant):
        if number(node.value):
            steps = (node.value + 1, node.value - 1) if isinstance(node.value, int) else (
                node.value + .5, node.value * (1 + 1e-3) if node.value else 1e-3, node.value * (1 + 3e-16) if node.value else 5e-324, -node.value)
            for value in steps:
                if repr(value) != repr(node.value):
                    def change(n, value=value):
                        n.value = value
                    yield f'{node.value!r} -> {value!r}', change
        elif isinstance(node.value, bool):
            def change(n):
                n.value = not n.value
            yield 'other truth', change
        elif isinstance(node.value, str):
            def change(n):
                n.value = n.value + 'x'
            yield f'{node.value!r} + x', change
        elif node.value is None:
            def change(n):
                n.value = 0
            yield 'None -> 0', change
    if isinstance(node, ast.IfExp):
        yield 'always the first', lambda n: n.body
        yield 'always the second', lambda n: n.orelse
    if isinstance(node, (ast.If, ast.While)):
        def change(n):
            n.test = ast.UnaryOp(ast.Not(), n.test)
        yield 'opposite condition', change
        if isinstance(node, ast.If):
            def always(n):
                n.test = ast.Constant(True)
            yield 'always', always

            def never(n):
                n.test = ast.Constant(False)
            yield 'never', never
    if isinstance(node, ast.comprehension) and node.ifs:
        def change(n):
            n.ifs = []
        yield 'without the condition', change
    if isinstance(node, ast.Call):
        name = node.func.id if isinstance(node.func, ast.Name) else node.func.attr if isinstance(node.func, ast.Attribute) else ''
        swap = {'min': 'max', 'max': 'min', 'all': 'any', 'any': 'all', 'sorted': 'list', 'sum': '_plain_sum', 'ceil': 'floor', 'floor': 'ceil',
                'sin': 'cos', 'cos': 'sin', 'round': '_other_round', 'hypot': '_other_hypot', 'dist': '_other_dist', 'radians': '_other_radians',
                'float': '_same', 'int': '_same', 'list': '_same'}.get(name)
        if swap in ('floor', 'ceil', 'sin', 'cos'):
            def change(n, swap=swap):  # `math.floor(x)` and `floor(x)` after `from math import floor`
                n.func = ast.Name('_' + swap, ast.Load())
            yield f'{name} -> {swap}', change
        elif swap == 'list':
            def change(n):
                n.func = ast.Name('list', ast.Load())
                n.keywords = []
            yield 'not sorted', change
        elif swap:
            def change(n, swap=swap):
                n.func = ast.Name(swap, ast.Load())
            yield f'{name} -> {swap}', change
        if name in ('min', 'max', 'round') and len(node.args) == 2:
            yield f'{name}: first only', lambda n: n.args[0]
            yield f'{name}: second only', lambda n: n.args[1]
        if name in ('max', 'min') and len(node.args) == 2:
            def change(n):
                n.args.reverse()
            yield f'{name}: other order', change
        if name == 'get' and len(node.args) >= 1:
            yield '.get -> None', lambda n: ast.Constant(None)
    if isinstance(node, (ast.Break, ast.Continue)):
        yield 'pass', lambda n: ast.Pass()
    if isinstance(node, ast.Tuple) and isinstance(node.ctx, ast.Load) and len(node.elts) > 1:
        def change(n):
            n.elts[0], n.elts[1] = n.elts[1], n.elts[0]
        yield 'first two swapped', change
        def change_last(n):
            n.elts[-1], n.elts[-2] = n.elts[-2], n.elts[-1]
        if len(node.elts) > 2:
            yield 'last two swapped', change_last

            def without_last(n):
                n.elts.pop()
            yield 'without the last', without_last
    if isinstance(node, ast.Subscript) and isinstance(node.slice, ast.Slice):
        yield 'whole list', lambda n: n.value
    if isinstance(node, ast.AugAssign) or (isinstance(node, ast.Expr) and isinstance(node.value, ast.Call)) or isinstance(node, ast.Return):
        yield 'statement left out', lambda n: ast.Pass()


HELPERS = SLOW_SUM + '''
import math as _math
_floor, _ceil, _sin, _cos = _math.floor, _math.ceil, _math.sin, _math.cos
def _other_round(value, digits=0):
    scale = 10. ** digits
    return _math.floor(value * scale + .5) / scale
def _other_hypot(*values):
    return _math.sqrt(sum(value * value for value in values))
def _other_dist(a, b):
    return _math.sqrt(sum((x - y) * (x - y) for x, y in zip(a, b)))
def _other_radians(value):
    return value * _math.pi / 180.
def _same(value):
    return value
'''


def all_changes(tree, first, last):
    """Every change as (number of the node in ast.walk order, number of the change, line, description)."""
    found = []
    docs = {id(node.body[0].value) for node in ast.walk(tree) if isinstance(node, (ast.Module, ast.FunctionDef)) and node.body
            and isinstance(node.body[0], ast.Expr) and isinstance(node.body[0].value, ast.Constant)}
    for number_, node in enumerate(ast.walk(tree)):
        if id(node) in docs or isinstance(node, ast.Expr) and id(node.value) in docs:
            continue
        line = getattr(node, 'lineno', None)
        if line is None:
            line = getattr(getattr(node, 'iter', None), 'lineno', None) or getattr(getattr(node, 'left', None), 'lineno', 0)
        if not first <= line <= last:
            continue
        for change_number, (what, _) in enumerate(changes_of(node)):
            found.append((number_, change_number, line, what))
    return found


def changed(source, node_number, change_number):
    tree = ast.parse(source)
    parents = {}
    for parent in ast.walk(tree):
        for field, value in ast.iter_fields(parent):
            if isinstance(value, ast.AST):
                parents[id(value)] = (parent, field, None)
            elif isinstance(value, list):
                for index, item in enumerate(value):
                    if isinstance(item, ast.AST):
                        parents[id(item)] = (parent, field, index)
    node = next(itertools.islice(ast.walk(tree), node_number, None))
    _, change = next(itertools.islice(changes_of(node), change_number, None))
    new = change(node)
    if new is not None and new is not node:
        parent, field, index = parents[id(node)]
        if index is None:
            setattr(parent, field, new)
        else:
            getattr(parent, field)[index] = new
    tree = ast.fix_missing_locations(tree)
    return tree


def prepare(module_path, case_file, seed, count):
    os.environ['AERODT_CELESTRAK'] = 'off'
    sys.path[:0] = [str(REFERENCE), str(REFERENCE / 'platform')]
    os.chdir(REFERENCE)
    spec = importlib.util.spec_from_file_location('parity_plain', LANE / 'tests/native_parity/plain.py')
    helper = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(helper)
    spec = importlib.util.spec_from_file_location('parity_cases', case_file)
    cases = importlib.util.module_from_spec(spec)
    cases.captured, cases.rebuild, cases.turning_point = (lambda *a: []), helper.rebuild, helper.turning_point
    spec.loader.exec_module(cases)
    shape = helper.plain if getattr(cases, 'STRICT_NUMBERS', False) else lambda value: helper.by_value(helper.plain(value))
    inputs = list(itertools.islice(cases.cases(random.Random(seed), count), count))
    return cases, shape, inputs


def answer_of(index):
    given = copy.deepcopy(STATE['inputs'][index])
    try:
        answer = ('answer', STATE['cases'].run(given))
    except RecursionError:
        raise
    except Exception as error:
        answer = ('raised', type(error).__name__, str(error))
    return STATE['shape'](answer)


def ask_all(code):
    """What the unchanged module answers, which of its lines each case reaches, and which cases are quick."""
    watch, lines, costs = sys.monitoring, set(), []
    watch.use_tool_id(watch.PROFILER_ID, 'reached lines')

    def at(_, line):
        lines.add(line)
        return watch.DISABLE
    watch.register_callback(watch.PROFILER_ID, watch.events.LINE, at)
    parts = [code]
    for part in parts:  # grows while it is read
        watch.set_local_events(watch.PROFILER_ID, part, watch.events.LINE)
        parts += [value for value in part.co_consts if isinstance(value, types.CodeType)]
    STATE.update(expected=[], reached=[])
    for index in range(len(STATE['inputs'])):
        lines.clear()
        watch.restart_events()
        began = time.perf_counter()
        STATE['expected'].append(answer_of(index))
        costs.append(time.perf_counter() - began)
        STATE['reached'].append(frozenset(lines))
    watch.free_tool_id(watch.PROFILER_ID)
    STATE['order'] = sorted(range(len(costs)), key=costs.__getitem__)
    began, dependent = time.perf_counter(), []
    for index in STATE['order']:
        if time.perf_counter() - began > 20.:
            break
        if answer_of(index) != STATE['expected'][index]:
            dependent.append(index)
    STATE['order'] = [index for index in STATE['order'] if index not in set(dependent)]
    return dependent


def who_reaches(lines):
    """The cases that come to one of these lines, quick ones first; all of them when it is not known (None)."""
    return [index for index in STATE['order'] if lines is None or not lines.isdisjoint(STATE['reached'][index])]


def noticed(lines):
    """The number of a case whose answer is another one than before. A case that noticed the last mistakes is asked first: it
    often notices the next one."""
    for index in who_reaches(lines):
        if answer_of(index) != STATE['expected'][index]:
            STATE['order'].remove(index)
            STATE['order'].insert(0, index)
            return index
    return None


def lines_of(source):
    """For every node, in the order of ast.walk, the lines of the statement it belongs to; None for what is read once at the import."""
    tree = ast.parse(source)
    found = {id(tree): None}

    def go(node, lines, inside):
        for field, value in ast.iter_fields(node):
            runs = inside or field == 'body' and isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef))  # not at the import
            for child in value if isinstance(value, list) else [value]:
                if not isinstance(child, ast.AST):
                    continue
                own = lines
                if isinstance(child, (ast.If, ast.While, ast.For, ast.With)):  # what stands before its body
                    own = frozenset(range(child.lineno, max(child.lineno, child.body[0].lineno - 1) + 1)) if runs else None
                elif isinstance(child, (ast.stmt, ast.ExceptHandler, ast.match_case)):
                    known = runs and not hasattr(child, 'body') and not isinstance(child, ast.Match)
                    own = frozenset(range(child.lineno, child.end_lineno + 1)) if known else None
                found[id(child)] = own
                go(child, own, runs)
    go(tree, None, False)
    return [found[id(node)] for node in ast.walk(tree)]


STATE = {}


def begin(module_path, case_file, seed, count):
    sys.setrecursionlimit(4000)
    name = module_path[:-3].removeprefix('platform/').replace('/', '.')  # `platform` is a folder of the path, not a package
    cases, shape, inputs = prepare(module_path, case_file, seed, count)
    loader = importlib.import_module(name).__spec__.loader
    STATE.update(name=name, cases=cases, shape=shape, inputs=inputs, source=(REFERENCE / module_path).read_text(encoding='utf-8-sig'),
                 path=module_path, loader=loader if hasattr(loader, 'rewritten') else None)
    STATE['lines'] = lines_of(STATE['source'])
    return ask_all(install(ast.parse(STATE['source'])))


def install(tree):
    name = STATE['name']
    package, _, short = name.rpartition('.')
    module = types.ModuleType(name)
    module.__package__, module.__file__ = package, STATE['path']
    exec(HELPERS, module.__dict__)
    if STATE['loader']:  # the cases have this module loaded with plain loops instead of BLAS (plain_loops.py)
        module.__dict__.update(STATE['loader'].LOOPS)
        tree = STATE['loader'].rewritten(tree)
    code = compile(tree, STATE['path'], 'exec')
    exec(code, module.__dict__)
    sys.modules[name] = module
    setattr(sys.modules[package], short, module)
    # Modules that hold the old one by name, `from x import module`, get the changed one too.
    for other in list(sys.modules.values()):
        if getattr(other, short, None) is not module and isinstance(getattr(other, short, None), types.ModuleType) and getattr(other, short).__name__ == name:
            setattr(other, short, module)
    return code


def try_one(change):
    node_number, change_number, line, what = change
    try:
        install(changed(STATE['source'], node_number, change_number))
        return noticed(STATE['lines'][node_number])
    except Exception as error:  # the module cannot even be made with it
        return f'broken: {type(error).__name__}'


def limit_memory(gigabytes):
    """A list that grows for ever gets a MemoryError here, long before the computer is full."""
    class Limits(ctypes.Structure):
        _fields_ = [('times', ctypes.c_longlong * 2), ('flags', ctypes.c_ulong), ('sets', ctypes.c_size_t * 2), ('processes', ctypes.c_ulong),
                    ('affinity', ctypes.c_size_t), ('classes', ctypes.c_ulong * 2), ('io', ctypes.c_ulonglong * 6),
                    ('process_memory', ctypes.c_size_t), ('others', ctypes.c_size_t * 3)]
    kernel = ctypes.WinDLL('kernel32')
    kernel.CreateJobObjectW.restype = kernel.GetCurrentProcess.restype = ctypes.c_void_p
    job = kernel.CreateJobObjectW(None, None)
    limits = Limits(flags=0x100, process_memory=int(gigabytes * 2**30))
    kernel.SetInformationJobObject(ctypes.c_void_p(job), 9, ctypes.byref(limits), ctypes.sizeof(limits))
    kernel.AssignProcessToJobObject(ctypes.c_void_p(job), ctypes.c_void_p(kernel.GetCurrentProcess()))


def work(pipe, *start):
    dependent = begin(*start)
    limit_memory(4)
    pipe.send(dependent)
    while True:
        pipe.send(try_one(pipe.recv()))


def try_all(changes, workers, start, limit_s):
    """{change: answer of try_one}. A change that finds no end is stopped with its process."""
    waiting, answers_, busy, told = list(reversed(changes)), {}, {}, False

    def more():
        ours, theirs = multiprocessing.Pipe()
        process = multiprocessing.Process(target=work, args=(theirs, *start), daemon=True)
        process.start()
        theirs.close()
        busy[ours] = [process, None, time.time() + 300]
    for _ in range(min(workers, len(changes))):
        more()
    while busy:
        for pipe in multiprocessing.connection.wait(list(busy), timeout=2):
            process, change, _ = busy[pipe]
            try:
                answer = pipe.recv()
            except (EOFError, OSError):
                answer = 'broken: the process died'
                process.kill()
                del busy[pipe]
                if change is None:
                    raise SystemExit('the cases cannot be run')
                answers_[change] = answer
                if waiting:
                    more()
                continue
            if change is None and answer and not told:
                told = True
                print(f'  {len(answer)} cases answer something else in another order and are left out: {answer[:12]}', flush=True)
            if change is not None:
                answers_[change] = answer
                if len(answers_) % 200 == 0:
                    print(f'  {len(answers_)} of {len(changes)}', file=sys.stderr, flush=True)
            if waiting:
                busy[pipe][1:] = waiting.pop(), time.time() + limit_s
                pipe.send(busy[pipe][1])
            else:
                process.kill()
                del busy[pipe]
        for pipe, (process, change, until) in list(busy.items()):
            if time.time() > until:
                process.kill()
                del busy[pipe]
                answers_[change] = 'no end'
                if waiting:
                    more()
    return answers_


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('module')
    parser.add_argument('--count', type=int, default=600)
    parser.add_argument('--seed', type=int, default=5)
    parser.add_argument('--workers', type=int, default=3)
    parser.add_argument('--only', default='1-100000')
    parser.add_argument('--cases', help='name of the cases file when it is not that of the module')
    parser.add_argument('--out')
    parser.add_argument('--limit', type=float, default=60., help='seconds for one change')
    parser.add_argument('--again', help='only the survivors of this earlier answer')
    arguments = parser.parse_args()
    sys.stdout.reconfigure(encoding='utf-8', errors='replace')  # a line of the module may hold any character
    case_file = str(LANE / f'tests/native_parity/cases/{arguments.cases or Path(arguments.module).stem}.py')
    first, last = map(int, arguments.only.split('-'))
    source = (REFERENCE / arguments.module).read_text(encoding='utf-8-sig')
    changes = all_changes(ast.parse(source), first, last)
    if arguments.again:
        kept = {tuple(row) for row in json.loads(Path(arguments.again).read_text(encoding='utf-8'))}
        changes = [change for change in changes if change in kept]
    began = time.time()
    found = try_all(changes, arguments.workers, (arguments.module, case_file, arguments.seed, arguments.count), arguments.limit)
    survivors = [change for change in changes if found[change] is None]
    endless = [change for change in changes if found[change] == 'no end']
    lines = source.splitlines()
    print(f'{arguments.module}: {len(changes)} changes, {len(survivors)} not noticed by {arguments.count} cases of seed {arguments.seed}, '
          f'{time.time() - began:.0f} s')
    for node_number, change_number, line, what in survivors:
        print(f'  {line}: {what}   | {lines[line - 1].strip()[:130]}')
    for node_number, change_number, line, what in endless:
        print(f'  no end: {line}: {what}   | {lines[line - 1].strip()[:100]}')
    if arguments.out:
        Path(arguments.out).write_text(json.dumps(survivors), encoding='utf-8')


if __name__ == '__main__':
    main()
