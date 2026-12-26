"""What the server answers to the pages while the tour walks: every number, not only those a screen rounds and shows.

host.py puts `Recorder` in front of the program. The browser of a scene carries the cookie `tour_scene`, so each answer is written
down under its scene and its address. An answer is kept as leaves: `flights[3].altitude_m` and every value seen there. What the page
asked is kept the same way (`asked.wind.speed_mps`), and so are the words of a text socket.

Pages ask again and again and a day runs on, so many values depend on the moment. Two walks through the same old program tell which:
a leaf with the same values in both is steady, and only a steady leaf is compared (`keep`, `differences`).
"""
import hashlib
import json
import lzma
from pathlib import Path
from datetime import date, datetime, timedelta
import queue
import re
import shutil
import threading
import time
from urllib.parse import parse_qsl
import zlib

from wording import as_now, digests

COOKIE = 'tour_scene'
ASK = 'write'  # a file of this name in the folder asks for the answers
MANY = 6  # so many different values and more: it moves
LONG = 24  # a longer list is kept by columns: one sum of every field over all rows
IDENTITY = re.compile(r'[0-9a-f]{8}-?[0-9a-f-]{8,}|(?<=/)[0-9a-f]{12,}|(?<=/)\d{5,}')
GROUND = re.compile(r'visualization/vworld/|/(tiles|buildings|terrain|imagery|photo)\b.*\d')  # pieces of the map: which ones are asked for depends on the way of the camera
PICTURES = '/api/v1/drone/urban/'
SKIP = re.compile(r'/(performance|frame-stats)$')


def days():
    """The names of yesterday, today and tomorrow in every way the program writes a date: the kept walks were made on another day."""
    for shift, name in ((0, '<today>'), (-1, '<yesterday>'), (1, '<tomorrow>')):
        day = date.today() + timedelta(shift)
        for text in (f'{day}', f'{day:%Y%m%d}', f'{day.year}. {day.month}. {day.day}.', f'{day.month}월 {day.day}일', f'{day.month}/{day.day}/{day.year}'):
            yield text, name


def timeless(text):
    for day, name in days():
        text = text.replace(day, name)
    return text


def moment(value):
    """A time of these days as the seconds since midnight, for the same reason. Every other number stays as it is."""
    if type(value) in (int, float) and 1.5e9 < value < 3e12:
        seconds = value / 1000 if value > 1e12 else value
        midnight = datetime.combine(date.today(), datetime.min.time()).timestamp()
        if abs(seconds - midnight) < 3 * 86400:
            return f'midnight{value - midnight * (1000 if value > 1e12 else 1):+.6f}'
    return value


def said(value):
    """The texts of a value as this program writes them (wording.py), so that both programs are written down alike."""
    if isinstance(value, str):
        return as_now(value)
    if isinstance(value, dict):
        return {name: said(item) for name, item in value.items()}
    return [said(item) for item in value] if isinstance(value, list) else value


def brief(value):
    return written(said(value))


def written(value):
    value = [moment(item) for item in value] if isinstance(value, list) else moment(value)
    text = json.dumps(value, ensure_ascii=False, sort_keys=False)
    return text if len(text) <= 40 else '#' + hashlib.sha256(text.encode()).hexdigest()[:16]


def leaves(value, name=''):
    """(name, value) of everything in a JSON value. Rows of a long list are read field by field, so that one restless field
    does not hide the steady ones beside it."""
    if isinstance(value, dict):
        if not value:
            yield name, '{}'
        names = [IDENTITY.sub('{id}', str(key)) for key in value]
        if len(value) > LONG and all(isinstance(x, (dict, list)) for x in value.values()):  # a table with a name for each row
            yield name + '{names}', brief(names)
            yield from leaves(list(value.values()), name)
            return
        for key, item in zip(names, value.values()):
            yield from leaves(item, f'{name}.{key}' if name else key)
    elif isinstance(value, list):
        yield name + '[length]', str(len(value))
        if len(value) > LONG and all(isinstance(x, dict) for x in value):
            for key in dict.fromkeys(key for row in value for key in row):
                yield from column([row.get(key, 'left out') for row in value], f'{name}[*].{IDENTITY.sub("{id}", str(key))}')
        elif len(value) > LONG:
            yield name + '[*]', brief(value)
        else:
            for index, item in enumerate(value):
                yield from leaves(item, f'{name}[{index}]')
    else:
        yield name, brief(value)


def column(values, name):
    if any(isinstance(x, dict) for x in values):
        rows = [x if isinstance(x, dict) else {'': x} for x in values]
        for key in dict.fromkeys(key for row in rows for key in row):
            yield from column([row.get(key, 'left out') for row in rows], f'{name}.{IDENTITY.sub("{id}", str(key))}')
    else:
        yield name, brief(values)


class Recorder:
    """An ASGI program around another one. It changes nothing; reading what passed is done by a thread of its own."""

    def __init__(self, program, folder, side=''):
        self.program, self.folder, self.side = program, Path(folder), side
        self.folder.mkdir(parents=True, exist_ok=True)
        self.scenes, self.waiting, self.seen, self.pictures = {}, queue.SimpleQueue(), set(), {}
        self.lock = threading.Lock()
        self.thread = threading.Thread(target=self.read, daemon=True)
        self.thread.start()

    def __getattr__(self, name):  # the server asks the program for its notice
        return getattr(self.program, name)

    async def __call__(self, scope, receive, send):
        scene = self.scene(scope)
        path = scope.get('path', '')
        if not scene or SKIP.search(path) or path.startswith('/account'):  # sign-in: nothing of it is written down
            return await self.program(scope, receive, send)
        if PICTURES in path:  # twenty recognised pictures a second: reading them all would slow the recognition itself down
            count = self.pictures[scene, path] = self.pictures.get((scene, path), 0) + 1
            if count > 10:
                return await self.program(scope, receive, send)
        if scope['type'] == 'websocket':
            return await self.socket(scene, path, scope, receive, send)
        asked, answer, about = [], [], {}

        async def hear():
            message = await receive()
            if message['type'] == 'http.request':
                asked.append(message.get('body', b''))
            return message

        async def say(message):
            if message['type'] == 'http.response.start':
                about['status'] = message['status']
                about.update({key.decode('latin1').lower(): value.decode('latin1') for key, value in message.get('headers', [])
                              if key.lower() in (b'content-type', b'content-encoding')})
                kind = about.get('content-type', '')
                about['read'] = 'json' in kind or 'csv' in kind or (path.startswith('/api/') and not kind.startswith(('text/event-stream', 'image/', 'video/')))
            elif message['type'] == 'http.response.body' and about.get('read'):
                answer.append(message.get('body', b''))
                if not message.get('more_body'):
                    query = re.sub(r'(?i)(key|token)=[^&]*', r'\1=', scope.get('query_string', b'').decode('latin1'))
                    self.waiting.put((scene, f'{scope["method"]} {path}', query, b''.join(asked), dict(about), answer[:]))
            await send(message)
        await self.program(scope, hear, say)

    async def socket(self, scene, path, scope, receive, send):
        count = {'asked': 0, 'said': 0}

        def note(side, text):
            count[side] += 1
            if text and (count[side] <= 40 or count[side] % 25 == 0):
                self.waiting.put((scene, f'SOCKET {path}', side, text))

        async def hear():
            message = await receive()
            if message['type'] == 'websocket.receive':
                note('asked', message.get('text'))
            return message

        async def say(message):
            if message['type'] == 'websocket.send':
                note('said', message.get('text'))
            await send(message)
        await self.program(scope, hear, say)

    @staticmethod
    def scene(scope):
        if scope['type'] not in ('http', 'websocket'):
            return None
        for key, value in scope.get('headers', []):
            if key == b'cookie':
                found = re.search(rf'(?:^|;\s*){COOKIE}=([\w.-]+)', value.decode('latin1'))
                return found and found.group(1)

    def read(self):
        while True:
            try:
                item = self.waiting.get(timeout=.5)
            except queue.Empty:  # everything heard so far is read: now it can be written, when somebody asks for it
                if (self.folder / ASK).exists():
                    self.write()
                    (self.folder / ASK).unlink()
                continue
            try:
                if item[1].startswith('SOCKET'):
                    scene, address, side, text = item
                    self.add(scene, address, [(f'{side}.{name}', value) for name, value in leaves(json.loads(text))])
                else:
                    self.answer(*item)
            except Exception as error:  # an answer that cannot be read is written down as such and hurts nothing else
                self.add(item[0], item[1], [('not readable', type(error).__name__)])

    def answer(self, scene, address, query, asked, about, answer):
        body = b''.join(answer)
        query, asked = timeless(query), asked and timeless(asked.decode('utf-8', 'surrogateescape')).encode('utf-8', 'surrogateescape')
        mark = hash((scene, address, query, asked, body))
        if mark in self.seen:  # the same question with the same answer again
            return
        self.seen.add(mark)
        if about.get('content-encoding') == 'gzip':
            body = zlib.decompress(body, 47)
        kind, found = about.get('content-type', ''), [('status', str(about['status']))]
        found += [(f'asked with.{name}', brief(value)) for name, value in parse_qsl(query, keep_blank_values=True)]
        if asked:
            try:
                found += [('asked.' + name, value) for name, value in leaves(json.loads(asked))]
            except ValueError:
                found.append(('asked', f'{len(asked)} bytes'))
        if body and ('json' in kind or 'csv' in kind):
            body = timeless(body.decode('utf-8')).encode()
        if 'json' in kind and body:
            found += list(leaves(json.loads(body), 'answer'))
        elif 'csv' in kind:
            rows = [line.split(',') for line in body.decode('utf-8-sig').splitlines()]
            found += list(leaves([dict(zip(rows[0], row)) for row in rows[1:]], 'rows')) if rows else []
        elif body:
            found.append((kind.split(';')[0], hashlib.sha256(body).hexdigest()[:16]))
        self.add(scene, IDENTITY.sub('{id}', timeless(address)), found)

    def add(self, scene, address, found):
        place = self.scenes.setdefault(scene, {}).setdefault(address, {})
        for name, value in found:
            values = place.setdefault(name, [])
            if value not in values and len(values) < MANY:
                values.append(value)

    def write(self):
        for scene, places in list(self.scenes.items()):
            name, again = re.fullmatch(r'(.*?)(\.\d+)?', scene).groups('')
            save(self.folder / f'{name}{"+" + self.side if self.side else ""}{again}.json.xz', places)


def fetch(source, target, seconds=90):
    """The answers of the scenes just walked take the place of older ones of the same scenes. The server is still running."""
    ask = source / ASK
    ask.touch()
    end = time.time() + seconds
    while ask.exists() and time.time() < end:
        time.sleep(.2)
    target.mkdir(parents=True, exist_ok=True)
    fresh = sorted(source.glob('*.json.xz'))
    for path in fresh:
        if not re.search(r'\.\d+\.json\.xz$', path.name):
            (target / path.name.replace('.json.xz', '.2.json.xz')).unlink(missing_ok=True)
    for path in fresh:
        shutil.copy2(path, target / path.name)


def save(path, value):
    path.parent.mkdir(parents=True, exist_ok=True)
    text = json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(',', ':')).encode()
    path.write_bytes(lzma.compress(text, preset=9))


def load(path):
    return json.loads(as_now(lzma.decompress(path.read_bytes()).decode())) if path.exists() else {}


def load_old(path, old_root):
    """Kept answers of the old program. Those written down before 26 December 2026 hold the digests of its texts with a middle dot."""
    now = digests(old_root, written) if Path(old_root).is_dir() else {}
    return {scene: {address: leaves if leaves is None else {name: [now.get(value, value) for value in values] if isinstance(values, list) else values
                                                            for name, values in leaves.items()}
                    for address, leaves in places.items()} for scene, places in load(path).items()}


def walked(folder):
    """{scene: {address: {leaf: values}}}: of a scene that was walked twice the last walk (`area.name.2`)."""
    found = {}
    for path in sorted(folder.glob('*.json.xz')):
        scene = path.name.removesuffix('.json.xz')
        found[re.sub(r'\.\d+$', '', scene)] = load(path)
    return found


def together(walks):
    """Walks through the same program: the values of a leaf that is steady, null for one that moves, and what was not asked in each of them."""
    both = {}
    for scene in set().union(*walks):
        said = [walk[scene] for walk in walks if scene in walk]
        if len(said) < 2:
            continue
        places = both[scene] = {}
        for address in set().union(*said):
            if not all(address in walk for walk in said):
                places[address] = None
                continue
            here = [walk[address] for walk in said]
            places[address] = {name: 'sometimes' if not all(name in one for one in here) else
                               sorted(here[0][name]) if all(set(one[name]) == set(here[0][name]) for one in here) and len(here[0][name]) < MANY else None
                               for name in set().union(*here)}
    return both


def differences(old, new):
    """What a scene of the new program got from its server that the old one did not say, in sentences. `old` is made by `together`."""
    found = []
    for address, before in sorted(old.items()):
        now = new.get(address)
        if before is None:
            continue
        if now is None:
            if not address.startswith('SOCKET') and not GROUND.search(address):
                found.append(f'{address}: not asked any more')
            continue
        wrong = []
        for name, values in before.items():
            if values == 'sometimes':
                continue
            if name not in now:
                wrong.append((f'{name} is left out', name))
            elif values is not None:
                other = [value for value in now[name] if value not in values]
                if other:
                    wrong.append((f'{name}: {" or ".join(values[:2])} / {" or ".join(other[:2])}', name))
        wrong += [(f'{name} is new', name) for name in now if name not in before]
        if wrong:
            wrong.sort(key=lambda item: (item[1].startswith('asked'), len(item[1]), item[1]))
            found.append(f'{address}: ' + '; '.join(text for text, _ in wrong[:4]) + (f'; and {len(wrong) - 4} more' if len(wrong) > 4 else ''))
    found += [f'{address}: asked only in the new one' for address in sorted(new) if address not in old and not address.startswith('SOCKET') and not GROUND.search(address)]
    return found
