"""One side of a comparison: run the cases of a file with the program in ROOT.

worker.py ROOT CASES.py SEED COUNT OUT.pickle
"""
import copy
import importlib.util
import os
from pathlib import Path
import pickle
import random
import sys
import time
import traceback

HERE = Path(__file__).resolve().parent


def main():
    root, cases_path, seed, count, output = sys.argv[1:6]
    root = Path(root).resolve()
    sys.path[:] = [str(root), str(root / 'platform'), *(path for path in sys.path
                                                        if path and Path(path).resolve() not in (HERE, root))]
    os.chdir(root)
    os.environ['AERODT_CELESTRAK'] = 'off'
    watched = [root / name for name in os.environ.get('PARITY_LINES', '').split(os.pathsep) if name]
    passed = watch_lines(watched) if watched else None
    spec = importlib.util.spec_from_file_location('parity_plain', HERE / 'plain.py')
    helper = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(helper)
    spec = importlib.util.spec_from_file_location('parity_cases', cases_path)
    module = importlib.util.module_from_spec(spec)
    module.captured, module.rebuild, module.turning_point = captured(Path(cases_path).stem), helper.rebuild, helper.turning_point
    spec.loader.exec_module(module)
    look_at_inputs = getattr(module, 'COMPARE_INPUTS', True)
    shape = helper.plain if getattr(module, 'STRICT_NUMBERS', False) else lambda value: helper.by_value(helper.plain(value))
    if getattr(module, 'COMMAS', False):  # texts of events: the reference put a middle dot where a comma stands now
        exact = shape
        shape = lambda value: helper.with_commas(exact(value))  # noqa: E731
    results, spent, opened = [], 0., time.perf_counter()
    for index, case in enumerate(module.cases(random.Random(int(seed)), int(count))):
        if index >= int(count):
            break
        given = copy.deepcopy(case)
        began = time.perf_counter()
        try:
            answer = ('answer', module.run(given))
        except Exception as error:  # an error is an answer too
            answer = ('raised', type(error).__name__, str(error))
            if os.environ.get('PARITY_TRACE'):
                traceback.print_exc()
        spent += time.perf_counter() - began
        results.append((shape(answer), shape(given) if look_at_inputs else None))
    with open(output, 'wb') as stream:
        pickle.dump({'results': results, 'seconds': spent, 'wall': time.perf_counter()-opened,
                     'lines': {path.relative_to(root).as_posix(): sorted(lines_of(path)-passed[path]) for path in watched}}, stream)


def watch_lines(paths):
    """Note each line of these files the first time it runs."""
    passed, known = {path: set() for path in paths}, {os.path.normcase(str(path)): path for path in paths}
    monitoring = sys.monitoring

    def line(code, number):
        path = known.get(os.path.normcase(code.co_filename))
        if path is not None:
            passed[path].add(number)
        return monitoring.DISABLE

    monitoring.use_tool_id(monitoring.COVERAGE_ID, 'parity')
    monitoring.register_callback(monitoring.COVERAGE_ID, monitoring.events.LINE, line)
    monitoring.set_events(monitoring.COVERAGE_ID, monitoring.events.LINE)
    return passed


def lines_of(path):
    """The lines of a file that can run."""
    found, stack = set(), [compile(path.read_text(encoding='utf-8-sig'), str(path), 'exec')]
    while stack:
        code = stack.pop()
        found.update(number for _, _, number in code.co_lines() if number)
        stack += [item for item in code.co_consts if hasattr(item, 'co_lines')]
        if code.co_name != '<module>':
            found.discard(code.co_firstlineno)
    return found


def captured(name):
    """Inputs taken from a flown day by real_day.py, if there are any."""
    def read(other=name):
        import gzip
        path = HERE / 'captured' / f'{other}.pickle.gz'
        if os.environ.get('PARITY_REAL') == 'off' or not path.is_file():
            return []
        with gzip.open(path) as stream:
            return pickle.load(stream)
    return read


if __name__ == '__main__':
    main()
