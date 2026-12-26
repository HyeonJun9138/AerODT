"""The answers of the server, by the Python reference and by this program: every address asked, every answer compared.

    python tests/native_parity/server_answers.py                        all areas, four at a time
    python tests/native_parity/server_answers.py --area satellites      one area (or several names)
    python tests/native_parity/server_answers.py --against-itself       the reference against the reference: has to be equal
    python tests/native_parity/server_answers.py --area shell --show    what is asked and answered, line by line
    python tests/native_parity/server_answers.py --list                 the areas

On the computer of the port it goes through the queue, from the folder of the program or of a lane:
    python tests/native_parity/server_answers.py
With four places it takes about six minutes, or twelve the first time, when the reference has to be played too.
After a change of one subject: --area with the areas of that subject.

An area is a file in answers/: a story of requests, one after the other, later ones with what earlier ones answered. The
same story is played against both programs, each in a process of its own with a fresh workspace of its own
(server_side.py: one clock that the story moves, chance from fixed series, no network). Then row by row: status, type and
headers, every number bit for bit, every text, the order of lists; a ZIP or a Word file by its members, a table by its rows.
The order of the names in a record and the writing of a number (5 or 5.0) do not count, but are counted ("written differently");
the order of rows that stand under their ids counts.
Where an answer may differ, the story names the field, the allowed difference and the reason; nothing else is let through.

The result: OUT/server_answers.md (address, requests, equal or not, first difference with its place in the answer),
OUT/server_answers.json, and exit code 1 when something differs. An address nobody asks is listed with the reason
(answers/not_asked.py) or as forgotten, which counts as a fault too.

What the reference answered is kept (--kept FOLDER): as long as neither the story nor the two programs of this comparison
nor the reference change, the next run plays only this program. --play-both forgets what was kept.

What was decided to be different (answers/on_purpose.py: addresses that left with the clean-up) is put into the answer of the
reference before comparing; against itself nothing is.

How to look into a difference: server_answers.json has all of them for each request ("different"), and what is equal in value but
written in another way ("written_differently"); --logs keeps what both programs printed. When it does not come back in a second run and
belongs to a thread of the program, it is a race: name the field in the story, with the reason. Otherwise it is a fault: report it.

Whether the check would notice a mistake: server_answers_planted.py puts mistakes into a running copy of this program, one at a time
(answers_planted.py: a number one part in a million larger, two rows swapped, a field left out, an error, a button without effect),
and says which were noticed. Run it after larger changes of the stories or of the comparison.

What lies elsewhere: the static files (nobody compares them here, see not_asked.py), the text of the running day on the stream
(tests/native_parity/session_day.py), whole days inside the engine (day.py).
"""
import argparse
import concurrent.futures
import csv
import difflib
import gzip
import hashlib
import importlib.util
import io
import json
import math
import os
from pathlib import Path
import pickle
import re
import shutil
import subprocess
import sys
import tempfile
import time
import zipfile
import zlib

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
STORIES = HERE / 'answers'
sys.path.insert(0, str(HERE))
from places import DATA, REFERENCE, WHOLE  # noqa: E402

KEPT = Path(os.environ.get('AERODT_KEPT_ANSWERS') or DATA / 'server_answers')


def areas():
    return sorted(path.stem for path in STORIES.glob('*.py') if path.stem not in ('not_asked', 'on_purpose') and not path.stem.startswith('given'))


def load(path):
    spec = importlib.util.spec_from_file_location(f'answers_{path.stem}', path)
    module = importlib.util.module_from_spec(spec)
    sys.path.insert(0, str(STORIES))
    try:
        spec.loader.exec_module(module)
    finally:
        sys.path.remove(str(STORIES))
    return module


def interpreter():
    for tree in (ROOT, WHOLE):
        for name in ('Scripts/python.exe', 'bin/python'):
            path = tree / 'data/workspace/environment/web_venv' / name
            if path.is_file():
                return str(path)
    return sys.executable


# ---- playing ---------------------------------------------------------------------------------------------------

def play(root, area, work, limit_s, more=None):
    """One side. A side that dies leaves the end of its log."""
    folder = Path(work) / 'workspace'
    output, log = Path(work) / 'answers.pickle', Path(work) / 'log.txt'
    folder.mkdir(parents=True)
    # pytest puts this program into PYTHONPATH, where the reference would find it too
    environment = {**{name: value for name, value in os.environ.items() if name.upper() != 'PYTHONPATH'}, **(more or {})}
    with open(log, 'wb') as stream:
        try:
            code = subprocess.run([interpreter(), '-X', 'utf8', str(HERE / 'server_side.py'), str(root), str(STORIES / f'{area}.py'),
                                   str(folder), str(output)], stdout=stream, stderr=subprocess.STDOUT, stdin=subprocess.DEVNULL,
                                  timeout=limit_s, cwd=root, env=environment).returncode
        except subprocess.TimeoutExpired:
            code = f'nothing after {limit_s} s'
    text = log.read_text(encoding='utf-8', errors='replace')
    if code or not output.is_file():
        return {'rows': [], 'addresses': [], 'native': [], 'trouble': f'ended with {code}\n{text[-3000:]}', 'spent_s': 0., 'served_s': 0., 'log': text}
    with open(output, 'rb') as stream:
        return {**pickle.load(stream), 'log': text}


def played(root, area, limit_s, kept=None, again=False):
    if kept is not None:
        known = kept / f'{area}-{key_of(root, area)}.pickle.gz'
        if known.is_file() and not again:
            with gzip.open(known) as stream:
                return pickle.load(stream)
    work = tempfile.mkdtemp(prefix=f'answers_{area}_')
    try:
        result = play(root, area, work, limit_s)
    finally:
        shutil.rmtree(work, ignore_errors=True)
    if kept is not None and not result['trouble']:
        kept.mkdir(parents=True, exist_ok=True)
        for old in kept.glob(f'{area}-*.pickle.gz'):
            old.unlink(missing_ok=True)
        fresh = known.with_suffix(f'.{os.getpid()}')
        with gzip.open(fresh, 'wb', compresslevel=1) as stream:
            pickle.dump(result, stream)
        os.replace(fresh, known)
    return result


def key_of(root, area):
    """The reference never changes, so its path stands for it. The day does: JSBSim reads the Earth's magnetic field for today's date (UTC)."""
    text = hashlib.blake2b(f'{root} {time.strftime("%Y-%m-%d", time.gmtime())}'.encode(), digest_size=8)
    for path in (HERE / 'server_side.py', HERE / 'plain_loops.py', STORIES / f'{area}.py', *sorted(STORIES.glob('given*.py'))):
        text.update(path.read_bytes())
    return text.hexdigest()


# ---- comparing -------------------------------------------------------------------------------------------------

OLD_MARK = re.compile(r'(?<=\.js)\?v=[\w.-]+(?=["\'])')  # the addresses of modules carried such a mark, which nobody needs: the server says itself what is new


class Difference:
    """Collects where two answers differ; keeps apart what is only written in another way."""

    def __init__(self, loose):
        self.found, self.writing, self.let_through = [], [], []
        self.loose = [(self.pattern(where), allowed, why) for where, (allowed, why) in loose.items()]

    @staticmethod
    def pattern(where):
        return re.compile(re.escape(where).replace(r'\*\*', '.*').replace(r'\*', r'[^.\[\]]*') + r'(?:[.\[].*)?$')

    def add(self, where, old, new):
        where = where or 'answer'
        for pattern, allowed, why in self.loose:
            if pattern.match(where.removeprefix('answer.')) and lets(allowed, old, new):
                self.let_through.append(f'{where}: {why}')
                return
        self.found.append(f'{where}: {short(old)} became {short(new)}')

    def value(self, old, new, where=''):
        if len(self.found) > 40:
            return
        if isinstance(old, dict) and isinstance(new, dict):
            for name in old:
                inner = f'{where}.{name}' if where else str(name)
                if name not in new:
                    self.add(inner, old[name], MISSING)
                else:
                    self.value(old[name], new[name], inner)
            for name in new:
                if name not in old:
                    self.add(f'{where}.{name}' if where else str(name), MISSING, new[name])
            if old.keys() == new.keys() and list(old) != list(new):
                if any(any(mark.isdigit() for mark in name) for name in old):  # rows under their ids: a page shows them in this order
                    self.add(f'{where or "answer"} order of the entries', list(old)[:12], list(new)[:12])
                else:
                    self.writing.append(f'{where or "answer"}: other order of names')
        elif isinstance(old, list) and isinstance(new, list):
            if len(old) != len(new):
                self.add(f'{where}.length', len(old), len(new))
            for index, (a, b) in enumerate(zip(old, new)):
                self.value(a, b, f'{where}[{index}]')
        elif isinstance(old, bool) or isinstance(new, bool) or not (isinstance(old, (int, float)) and isinstance(new, (int, float))):
            if type(old) is not type(new) or old != new:
                self.add(where, old, new)
        elif old != new and not (isinstance(old, float) and isinstance(new, float) and math.isnan(old) and math.isnan(new)):
            self.add(where, old, new)
        elif type(old) is not type(new) or (old == 0 and math.copysign(1, old) != math.copysign(1, new)):
            self.writing.append(f'{where or "answer"}: {old!r} is written {new!r}')

    def body(self, old, new, kind, where=''):
        """Two files or answers, by what they are."""
        if old == new:
            return
        name = where or 'answer'
        if old[:2] == new[:2] == b'\x1f\x8b':
            return self.body(gzip.decompress(old), gzip.decompress(new), '', where)
        if old[:4] == new[:4] == b'PK\x03\x04':
            with zipfile.ZipFile(io.BytesIO(old)) as left, zipfile.ZipFile(io.BytesIO(new)) as right:
                if left.namelist() != right.namelist():
                    self.add(f'{name} members', left.namelist(), right.namelist())
                for member in left.namelist():
                    if member in right.namelist():
                        self.body(left.read(member), right.read(member), Path(member).suffix, f'{name}/{member}')
            return
        if 'json' in kind or 'jsonl' in kind or old[:1] in b'{[' and new[:1] in b'{[':
            try:
                self.value(json.loads(old), json.loads(new), where)
                if not self.found and not self.writing and not self.let_through:
                    self.writing.append(f'{name}: {first_line(old, new)}')
                return
            except ValueError:
                pass  # lines of JSON, or not JSON at all
        try:
            left, right = old.decode('utf-8-sig'), new.decode('utf-8-sig')
        except UnicodeDecodeError:
            at = next((index for index, (a, b) in enumerate(zip(old, new)) if a != b), min(len(old), len(new)))
            self.add(f'{name} byte {at}', f'{len(old)} bytes {digest(old)}', f'{len(new)} bytes {digest(new)}')
            return
        if 'csv' in kind:
            rows, others = list(csv.reader(io.StringIO(left))), list(csv.reader(io.StringIO(right)))
            if len(rows) != len(others):
                self.add(f'{name} rows', len(rows), len(others))
            head = rows[0] if rows else []
            for index, (a, b) in enumerate(zip(rows, others)):
                for column, (x, y) in enumerate(zip(a, b)):
                    if x != y:
                        self.add(f'{name} row {index} {head[column] if column < len(head) else column}', number(x), number(y))
                if len(a) != len(b):
                    self.add(f'{name} row {index} columns', len(a), len(b))
            if not self.found and not self.let_through:
                self.writing.append(f'{name}: other marks between the cells')
            return
        lines, others = OLD_MARK.sub('', left).splitlines(), right.splitlines()
        if len(lines) != len(others):
            self.add(f'{name} lines', len(lines), len(others))
        for index, (a, b) in enumerate(zip(lines, others)):
            if a == b:
                continue
            try:
                self.value(json.loads(a), json.loads(b), f'{name} line {index}')
            except ValueError:
                at = next((k for k, (x, y) in enumerate(zip(a, b)) if x != y), min(len(a), len(b)))
                self.add(f'{name} line {index}', a[max(0, at - 40):at + 80], b[max(0, at - 40):at + 80])
        if not self.found and not self.writing and not self.let_through:
            self.writing.append(f'{name}: other line ends')


def lets(allowed, old, new):
    """'any': any value of the same kind, but not a missing one ('any or none': that too); 'port': the same text but for the number of a port; 'within 20': so much more or less; else a relative difference."""
    numbers = [isinstance(value, (int, float)) and not isinstance(value, bool) for value in (old, new)]
    if allowed == 'any or none':
        return True
    if allowed == 'any':
        return MISSING not in (old, new) and (all(numbers) or type(old) is type(new) or old is None or new is None)
    if allowed == 'port':
        return isinstance(old, str) and isinstance(new, str) and re.sub(r'\b\d{4,5}\b', 'PORT', old) == re.sub(r'\b\d{4,5}\b', 'PORT', new)
    if str(allowed).startswith('within '):
        return all(numbers) and abs(old - new) <= float(allowed[7:])
    return all(numbers) and abs(old - new) <= allowed * max(1., abs(old))


class Missing:
    def __repr__(self):
        return 'nothing'


MISSING = Missing()


def number(text):
    try:
        return float(text)
    except ValueError:
        return text


def short(value):
    text = repr(value) if not isinstance(value, float) else repr(value)
    return text if len(text) < 170 else text[:165] + ' ...'


def digest(data):
    return hashlib.blake2b(data, digest_size=6).hexdigest()


def first_line(old, new):
    at = next((index for index, (a, b) in enumerate(zip(old, new)) if a != b), min(len(old), len(new)))
    return f'{old[max(0, at - 30):at + 30]!r} is written {new[max(0, at - 30):at + 30]!r}'


DIGEST = re.compile(r'\b(?!0{64})[0-9a-f]{64}\b')  # of a content that may have changed on purpose: what lies there is compared
# Ids that the C++ makes from the chance of the computer (NewMessageId in engine/contracts/src/pilot_psu.cpp): nobody can give
# it a fixed series from outside, so on both sides the first one is called 1, the second 2 ... : the same id has to be in the same places.
CHANCE = re.compile(rb'\b(psu|pilot|message)-[0-9a-f]{12}4[0-9a-f]{3}[89ab][0-9a-f]{15}\b')


def by_order(body, ids):
    return CHANCE.sub(lambda found: b'%s-%d' % (found[1], ids.setdefault(found[0], len(ids) + 1)), body)


def shape(value, where=''):
    """The names and kinds of an answer without its values: {'sample.speed_mps number', ...}."""
    if isinstance(value, dict):
        return {f'{where or "answer"} object'}.union(*(shape(inner, f'{where}.{name}' if where else str(name)) for name, inner in value.items()))
    if isinstance(value, list):
        return {f'{where or "answer"} list'}.union(*(shape(inner, f'{where}[]') for inner in value))
    kind = 'number' if isinstance(value, (int, float)) and not isinstance(value, bool) else type(value).__name__
    return {f'{where or "answer"} {kind}'}


def another_flight(old, new, reason):
    """Rows of two flights that differ on purpose: the same questions, statuses, names and kinds of values; not the same values."""
    sides = []
    for side in (old, new):
        kinds = {}
        for method, path, label, status, headers, body, *_ in side:
            found = kinds.setdefault((method, path.partition('?')[0], label, status), set())
            kind = dict(headers).get('content-type', '')
            found |= {f'header {name}' for name, _ in headers} | {f'content-type {kind}'}
            body = zlib.decompress(body)
            found |= shape(json.loads(body)) if body[:1] in (b'{', b'[') else {f'body {kind}'}
        sides.append(kinds)
    result = []
    for name in sorted({*sides[0], *sides[1]}):
        left, right = (side.get(name) for side in sides)
        found = [f'only {"this program" if left is None else "the reference"} answered so: status {name[3]}'] if left is None or right is None else \
            [f'only in the reference: {row}' for row in sorted(left - right)] + [f'only in this program: {row}' for row in sorted(right - left)]
        result.append({'method': name[0], 'path': name[1], 'label': name[2], 'status': name[3], 'equal': not found, 'differences': found[:40],
                       'writing': [], 'loose': [f'changed on purpose, names and kinds compared: {reason}']})
    return result


def compare_rows(old, new, decided=None, area=None):
    """One line for each request: what was asked, equal or not, and where not. `decided`: answers/on_purpose.py, when two programs are compared."""
    note, reason = decided.ANOTHER_FLIGHT.get(area, (None, '')) if decided else (None, '')
    if note:
        cut = [next((index for index, row in enumerate(side['rows']) if (row[0], row[1]) == ('NOTE', note)), None) for side in (old, new)]
        if None not in cut:
            first, rest = ([rows(side['rows'], at + 1) for side, at in zip((old, new), cut)]
                           for rows in (lambda whole, at: whole[:at], lambda whole, at: whole[at:]))
            return compare_rows({'rows': first[0]}, {'rows': first[1]}, decided) + another_flight(*rest, reason)
    called = {}, {}  # the ids of each side
    result, names = [], [[(row[0], DIGEST.sub('digest', row[1]), row[2]) for row in side['rows']] for side in (old, new)]
    for kind, a, b, c, d in difflib.SequenceMatcher(None, *names, autojunk=False).get_opcodes() if names[0] != names[1] else \
            [('equal', 0, len(names[0]), 0, len(names[1]))]:
        if kind != 'equal':
            for side, first, last, word in ((old, a, b, 'only asked of the reference'), (new, c, d, 'only asked of this program')):
                for row in side['rows'][first:last]:
                    result.append({'method': row[0], 'path': row[1], 'label': row[2], 'status': row[3], 'equal': False, 'differences':
                                   [f'{word}: status {row[3]}, {zlib.decompress(row[5])[:200].decode("utf-8", "replace")}'], 'writing': [], 'loose': []})
            continue
        for index in range(b - a):
            one, two = old['rows'][a + index], new['rows'][c + index]
            seen = Difference({**one[6], **two[6]})
            if one[3] != two[3]:
                seen.add('status', one[3], two[3])
            if one[4] != two[4]:
                left, right = decided.headers_now(one[3], dict(one[4])) if decided else dict(one[4]), dict(two[4])
                for name in sorted({*left, *right}):
                    if left.get(name) != right.get(name):
                        seen.add(f'header {name}', left.get(name), right.get(name))
            kind = dict(one[4]).get('content-type', '')
            left, right = (by_order(zlib.decompress(row[5]), ids) for row, ids in zip((one, two), called))
            if decided:
                left = decided.body_now(one[3], left)
            change = decided.CHANGED.get((one[0], one[1].partition('?')[0])) if decided and one[3] == 200 else None
            if change:
                left = json.dumps(change[0](json.loads(left)), ensure_ascii=False).encode()
                seen.let_through.append(f'changed on purpose: {change[1]}')
            if decided:
                left, dotted = decided.with_commas(left)
                if dotted:
                    seen.let_through.append(f'changed on purpose: {decided.COMMAS}')
            seen.body(left, right, kind)
            if abs(one[7] - two[7]) > 1e-6 and not seen.found:
                seen.add('time of the server when it answered', one[7], two[7])
            result.append({'method': one[0], 'path': one[1], 'label': one[2], 'status': one[3], 'equal': not seen.found,
                           'differences': seen.found, 'writing': seen.writing[:3], 'loose': sorted(set(seen.let_through))[:5]})
    return result


# ---- addresses -------------------------------------------------------------------------------------------------

def matcher(address):
    """/api/x/{name}/{rest:path} as a pattern; the more fixed letters, the closer."""
    parts = re.split(r'(\{[^}]*\})', address)
    text = ''.join(('.+' if part.endswith(':path}') else '[^/]+') if part.startswith('{') else re.escape(part) for part in parts)
    return re.compile(text + '$'), len(re.sub(r'\{[^}]*\}', '', address))


def by_address(known, rows):
    """{(method, address): rows}; what matches no known address goes under its own path."""
    ways, found = [(method, address, *matcher(address)) for method, address in known], {}
    for row in rows:
        if row['method'] == 'NOTE':
            found.setdefault(('NOTE', row['path']), []).append(row)
            continue
        path = row['path'].partition('?')[0]
        fitting = [(weight, method, address) for method, address, pattern, weight in ways
                   if (method == row['method'] and pattern.match(path)) or (method == 'MOUNT' and address and path.startswith(address + '/'))]
        chosen = max(fitting)[1:] if fitting else (row['method'], path)
        found.setdefault(chosen, []).append(row)
    return found


# ---- the run ---------------------------------------------------------------------------------------------------

def one_area(area, roots, arguments):
    began = time.perf_counter()
    story = load(STORIES / f'{area}.py')
    limit = getattr(story, 'LIMIT_S', 600)
    if arguments.show:
        side = played(roots[0], area, limit)
        return {'area': area, 'side': side}
    kept = Path(arguments.kept) if arguments.kept != 'no' else None
    old = played(roots[0], area, limit, kept, arguments.play_both)
    new = played(roots[1], area, limit)
    if arguments.logs:
        for name, side in (('old', old), ('new', new)):
            path = Path(arguments.logs) / f'{area}_{name}.txt'
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(side['log'], encoding='utf-8')
    decided = load(STORIES / 'on_purpose.py') if roots[0] != roots[1] else None
    rows = compare_rows(old, new, decided, area)
    known = sorted({*map(tuple, old['addresses']), *map(tuple, new['addresses'])})
    left = {tuple(name.split(' ', 1)) for name in decided.LEFT} if decided else set()
    known = [row for row in known if row not in left]
    changed = sorted((set(map(tuple, old['addresses'])) - left) ^ set(map(tuple, new['addresses'])))
    return {'area': area, 'rows': rows, 'known': known, 'changed': changed, 'trouble': [old['trouble'], new['trouble']],
            'seconds': [round(old['spent_s'], 1), round(new['spent_s'], 1)], 'served_s': round(new['served_s'], 1),
            'native': [old['native'], new['native']], 'wall_s': round(time.perf_counter() - began, 1)}


def show(side):
    for method, path, label, status, headers, body, loose, at in side['rows']:
        body = zlib.decompress(body)
        print(f'{at:9.2f} {method} {path[:110]} | {label} | {status} | {len(body)} | {body[:200].decode("utf-8", "replace")!r}')
    print(f'{len(side["rows"])} answers, {side["spent_s"]:.1f} s of work, {side["served_s"]:.1f} s of the server')
    print(side['log'][-3500:])
    if side['trouble']:
        print(side['trouble'])


def report(results, roots, whole, out):
    """The table for people and the same as JSON. True when everything is equal."""
    unasked = load(STORIES / 'not_asked.py')
    reasons, why_refused = unasked.REASONS, unasked.ONLY_REFUSED
    known, rows, fine = set(), [], True
    lines = ['# Answers of the server, old program against this program', '', f'Old: {roots[0]}  ', f'New: {roots[1]}  ', f'Made: {time.strftime("%Y-%m-%d %H:%M")}', '',
             '| area | requests | different | written differently | old s | new s | server time s |', '|---|---|---|---|---|---|---|']
    for result in results:
        known.update(map(tuple, result['known']))
        for row in result['rows']:
            rows.append({'area': result['area'], **row})
        wrong = sum(not row['equal'] for row in result['rows'])
        fine = fine and not wrong and not result['changed'] and not any(result['trouble'])
        lines.append(f'| {result["area"]} | {len(result["rows"])} | {wrong} | {sum(bool(row["writing"]) for row in result["rows"])} | '
                     f'{result["seconds"][0]} | {result["seconds"][1]} | {result["served_s"]} |')
    grouped = by_address(known, rows)
    table = []
    for (method, address), found in sorted(grouped.items(), key=lambda item: (item[0][1], item[0][0])):
        wrong = [row for row in found if not row['equal']]
        first = f'{wrong[0]["path"]} {wrong[0]["label"]}: {wrong[0]["differences"][0]}' if wrong else ''
        table.append({'method': method, 'address': address, 'areas': sorted({row['area'] for row in found}), 'requests': len(found),
                      'statuses': sorted({row['status'] for row in found}), 'different': len(wrong), 'first_difference': first,
                      'loose': sorted({item for row in found for item in row['loose']})[:6]})
    missing = [{'method': method, 'address': address, 'reason': reasons.get(f'{method} {address}', reasons.get(address, ''))}
               for method, address in sorted(known - set(grouped), key=lambda item: item[1])]
    forgotten = [row for row in missing if not row['reason']]
    asked = len([key for key in grouped if key in known])
    lines += ['', f'{asked} of {len(known)} addresses asked, {len(rows)} answers compared, {sum(not row["equal"] for row in rows)} different.']
    for result in results:
        for name, trouble in zip(('old', 'new'), result['trouble']):
            if trouble:
                lines += ['', f'**{result["area"]}, {name} program: the story stopped.**', '```', trouble.strip()[-1500:], '```']
        if result['changed']:
            lines += ['', f'**{result["area"]}: addresses only one program has:** {result["changed"]}']
    native = [sorted({name for result in results for name in result['native'][side]}) for side in (0, 1)]
    lines += ['', f'Modules of the new program with a calculation in C++ that these areas loaded: {len(native[1])}: {", ".join(native[1]) or "none"}. In the old one: {len(native[0])}.']
    cell = lambda text: str(text).replace('|', '\\|').replace('\n', ' ')  # noqa: E731
    wrong = [row for row in table if row['different']]
    if wrong:
        lines += ['', '## Different', '', '| address | requests | different | first difference |', '|---|---|---|---|']
        lines += [f'| {row["method"]} {cell(row["address"])} | {row["requests"]} | {row["different"]} | {cell(row["first_difference"])[:700]} |' for row in wrong]
    lines += ['', '## Asked', '', '| address | area | requests | statuses | result | may differ |', '|---|---|---|---|---|---|']
    lines += [f'| {row["method"]} {cell(row["address"])} | {", ".join(row["areas"])} | {row["requests"]} | {", ".join(map(str, row["statuses"]))} | '
              f'{"equal" if not row["different"] else "DIFFERENT"} | {cell("; ".join(row["loose"]))} |' for row in table]
    if whole and roots[0] != roots[1]:
        lines += ['', '## Left the program on purpose (answers/on_purpose.py)', '', '| address | reason |', '|---|---|']
        lines += [f'| {name} | {reason} |' for name, reason in load(STORIES / 'on_purpose.py').LEFT.items()]
    if whole:
        refused = [row for row in table if (row['method'], row['address']) in known and not any(200 <= status < 400 or status in (101, 1000) for status in row['statuses'])]
        lines += ['', '## Asked, but only refused', '', '| address | statuses | reason |', '|---|---|---|']
        lines += [f'| {row["method"]} {cell(row["address"])} | {", ".join(map(str, row["statuses"]))} | {why_refused.get(row["method"] + " " + row["address"], "no reason given yet")} |' for row in refused]
    if whole:
        lines += ['', '## Not asked', '', '| address | reason |', '|---|---|']
        lines += [f'| {row["method"]} {cell(row["address"])} | {cell(row["reason"] or "FORGOTTEN: ask it in a story or give the reason in answers/not_asked.py")} |' for row in missing]
        fine = fine and not forgotten
    out.mkdir(parents=True, exist_ok=True)
    (out / 'server_answers.md').write_text('\n'.join(lines) + '\n', encoding='utf-8', newline='\n')
    (out / 'server_answers.json').write_text(json.dumps({'old': str(roots[0]), 'new': str(roots[1]), 'equal': fine, 'addresses': table, 'not_asked': missing if whole else [],
        'areas': [{key: value for key, value in result.items() if key not in ('rows', 'known')} for result in results],
        'different': [row for row in rows if not row['equal']], 'written_differently': [row for row in rows if row['equal'] and row['writing']]}, ensure_ascii=False, indent=1), encoding='utf-8', newline='\n')
    print('\n'.join(lines[6:6 + 3 + len(results) + 3]))
    for row in wrong:
        print(f'DIFFERENT {row["method"]} {row["address"]}: {row["different"]} of {row["requests"]}: {row["first_difference"][:600]}')
    if whole:
        for row in forgotten:
            print('NOT ASKED', row['method'], row['address'])
    print(f'{"everything is equal" if fine else "NOT EQUAL"}; {out / "server_answers.md"}')
    return fine


def main():
    sys.stdout.reconfigure(encoding='utf-8', errors='replace')
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument('--area', nargs='+', default=[])
    parser.add_argument('--old', default=str(REFERENCE))
    parser.add_argument('--new', default=str(ROOT))
    parser.add_argument('--against-itself', action='store_true', help='the reference twice')
    parser.add_argument('--places', type=int, default=4, help='areas at the same time')
    parser.add_argument('--out', default=str(KEPT.parent / 'result'))
    parser.add_argument('--kept', default=str(KEPT), help='folder of the answers of the reference, or: no')
    parser.add_argument('--play-both', action='store_true', help='do not use what was kept')
    parser.add_argument('--show', action='store_true', help='play the old program (or --old ROOT) and print its answers')
    parser.add_argument('--logs', help='folder for what both sides printed')
    parser.add_argument('--list', action='store_true')
    arguments = parser.parse_args()
    if arguments.list:
        for area in areas():
            print(f'{area:22} {(load(STORIES / f"{area}.py").__doc__ or "").strip().splitlines()[0]}')
        return 0
    chosen = arguments.area or areas()
    unknown = set(chosen) - set(areas())
    if unknown:
        raise SystemExit(f'no such area: {", ".join(sorted(unknown))}; --list shows them')
    roots = [Path(arguments.old).resolve(), Path(arguments.old if arguments.against_itself else arguments.new).resolve()]
    began, results = time.perf_counter(), []
    # The longest stories first, so that none of them is left over at the end.
    chosen.sort(key=lambda area: -getattr(load(STORIES / f'{area}.py'), 'WEIGHT', 1))
    with concurrent.futures.ThreadPoolExecutor(max(1, arguments.places)) as pool:
        for result in pool.map(lambda area: one_area(area, roots, arguments), chosen):
            if arguments.show:
                show(result['side'])
                continue
            results.append(result)
            print(f'{result["area"]}: {len(result["rows"])} answers, {sum(not row["equal"] for row in result["rows"])} different, {result["wall_s"]} s', flush=True)
    if arguments.show:
        return 0
    fine = report(sorted(results, key=lambda result: result['area']), roots, not arguments.area, Path(arguments.out))
    print(f'{time.perf_counter() - began:.0f} s')
    return 0 if fine else 1


if __name__ == '__main__':
    raise SystemExit(main())
