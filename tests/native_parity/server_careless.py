"""Careless visitors: the questions of server_answers.py with something wrong in them, to the reference and to this program.

    python tests/native_parity/server_careless.py                       all areas, four at a time
    python tests/native_parity/server_careless.py --area schedules --seed 3 --show
    python tests/native_parity/server_careless.py --sockets --seeds 1-20     the messages of the pages that fly by hand, watch the day or share a room

Before a story asks a question of an address for the first few times, the same question is asked with one value spoiled: another kind, far
too large, left out, one too many (server_side.py does it when CARELESS names a seed). With --sockets the questions stay as they are, and
some of the messages a page sends over its open sockets are sent once more before, spoiled in the same way. Both programs have to refuse alike, or go on alike,
and neither may end. What such a question changes in the program stays changed, so a story may soon do something else than it says; that
is no fault as long as both programs do it. Prints for every area how many questions were asked, how many of them spoiled, and what differs.
"""
import argparse
import concurrent.futures
import json
import os
from pathlib import Path
import shutil
import sys
import tempfile
import time
import zlib

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import server_answers  # noqa: E402


def same_failure(old, new):
    """Both answered 500 for the same kind of error. Its text is for the log of the server: nobody at a screen sees it, and Python and C++ word it in their own way."""
    texts = [zlib.decompress(row[5]).decode('utf-8', 'replace') for row in (old, new)]
    return old[3] == new[3] in (500, 1006) and texts[0].partition(':')[0] == texts[1].partition(':')[0]  # 1006: a socket whose end of the server broke


def refused_now(old, new):
    """The old program broke at this question (500), this one refuses it and says why. Better, and no page asks it."""
    return old[3] == 500 and 400 <= new[3] < 500


def areas_with_sockets():
    return [area for area in server_answers.areas() if any(word in (HERE/'answers'/f'{area}.py').read_text(encoding='utf-8') for word in ('.socket(', 'given_flight', 'given_manual'))]


def end_of(side):
    """How a side ended when it did not come to the end of its story: the last line of its error."""
    if not side['trouble']:
        return ''
    lines = [line for line in side['trouble'].strip().splitlines() if line.strip()]
    first = lines[0].strip() if lines else ''
    return f'{first} {lines[-1].strip()[:200]}' if first.startswith('ended with 3') else first


def one_area(area, seed, roots, arguments):
    began = time.perf_counter()
    sides = []
    environment = {'CARELESS': str(seed), **({'CARELESS_SOCKETS': '1'} if arguments.sockets else {})}
    for root in roots:
        work = tempfile.mkdtemp(prefix=f'careless_{area}_')
        try:
            sides.append(server_answers.play(root, area, work, arguments.limit, environment))
        finally:
            shutil.rmtree(work, ignore_errors=True)
    old, new = sides
    if arguments.logs:
        for name, side in (('old', old), ('new', new)):
            path = Path(arguments.logs)/f'{area}_{seed}_{name}.txt'
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(side['log'], encoding='utf-8')
    decided = server_answers.load(HERE/'answers'/'on_purpose.py') if roots[0] != roots[1] else None
    rows = server_answers.compare_rows(old, new, decided, area)
    if len(old['rows']) == len(new['rows']) == len(rows):
        for row, one, two in zip(rows, old['rows'], new['rows']):
            if not row['equal'] and same_failure(one, two):
                row.update(equal=True, reworded=True)
            elif not row['equal'] and 'careless' in row['label'] and refused_now(one, two):
                row.update(equal=True, refused_now=True)
    return {'area': area, 'seed': seed, 'asked': len(rows), 'spoiled': sum('careless' in row['label'] for row in rows),
            'refused': sum('careless' in row['label'] and row['status'] >= 400 for row in rows),
            'broken': sum(row['status'] == 500 for row in rows), 'refused_now': [row for row in rows if row.get('refused_now')],
            'different': [row for row in rows if not row['equal']],
            'ends': [end_of(old), end_of(new)], 'seconds': round(time.perf_counter()-began)}


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('--reference', default=str(server_answers.REFERENCE))
    parser.add_argument('--root', default=str(HERE.parents[1]))
    parser.add_argument('--area', nargs='+')
    parser.add_argument('--seed', type=int, default=1)
    parser.add_argument('--seeds', help='several of them, for example 1-20')
    parser.add_argument('--sockets', action='store_true', help='spoil messages of the open sockets, not the questions')
    parser.add_argument('--workers', type=int, default=4)
    parser.add_argument('--limit', type=float, default=1500)
    parser.add_argument('--show', action='store_true', help='every difference, not the first ten of an area')
    parser.add_argument('--out', help='a file for the whole result')
    parser.add_argument('--logs')
    arguments = parser.parse_args()
    sys.stdout.reconfigure(encoding='utf-8')
    roots = [Path(arguments.reference).resolve(), Path(arguments.root).resolve()]
    first, _, last = (arguments.seeds or str(arguments.seed)).partition('-')
    seeds = range(int(first), int(last or first)+1)
    chosen = arguments.area or (areas_with_sockets() if arguments.sockets else server_answers.areas())
    results, bad = [], 0
    with concurrent.futures.ThreadPoolExecutor(arguments.workers) as pool:
        for done in concurrent.futures.as_completed([pool.submit(one_area, area, seed, roots, arguments) for seed in seeds for area in chosen]):
            found = done.result()
            results.append(found)
            same_end = found['ends'][0] == found['ends'][1]
            bad += bool(found['different']) or not same_end
            print(f"{found['area']}{f' {found["seed"]}' if len(seeds) > 1 else ''}: {found['asked']} asked, {found['spoiled']} spoiled of them, {found['refused']} refused, {found['broken']} times 500, "
                  f"{len(found['different'])} different, {found['seconds']} s", flush=True)
            if not same_end or found['ends'][0]:
                print(f"    the story {'ends alike' if same_end else 'ENDS OTHERWISE'}: {found['ends'][0] or 'to the end'} | {found['ends'][1] or 'to the end'}")
            for row in found['refused_now']:
                print(f"    refused now, broke before: {row['method']} {row['path'][:90]} [{row['label'][:110]}]")
            for row in found['different'][:None if arguments.show else 10]:
                print(f"    {row['method']} {row['path'][:90]} [{row['label'][:110]}] {row['status']}: {str(row['differences'][:2])[:420]}")
    if arguments.out:
        Path(arguments.out).write_text(json.dumps(results, ensure_ascii=False, indent=1, default=str), encoding='utf-8')
    print(f"{sum(row['asked'] for row in results)} questions, {sum(row['spoiled'] for row in results)} spoiled, "
          f"{sum(len(row['different']) for row in results)} answers different, {bad} areas to look at")
    return 1 if bad else 0


if __name__ == '__main__':
    sys.exit(main())
