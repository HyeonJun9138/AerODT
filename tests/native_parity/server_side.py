"""One side of server_answers.py: play the story of one area against the server of the program in ROOT.

    python tests/native_parity/server_side.py ROOT STORY.py WORKSPACE OUT.pickle

The application runs inside this process, without a port. So that two programs give the same answer to the same request,
everything that is chance or clock is taken away from them before the first line of the program is loaded:

- **One clock.** time.time, time.monotonic, time.perf_counter, datetime.now and the clock of the event loop are the same
  number. It moves only when nothing is left to do, and then straight to the next thing that waits for a time. A heartbeat
  every 0.1 s, a flight in steps of 0.04 s and a stream therefore run in their real order, as fast as the processor can.
- **One thread.** What the server hands to a worker thread (asyncio.to_thread, a plain `def` route) is done at once. A thread
  the program starts itself (planning a schedule, tuning a controller) runs beside; a story waits for it with `s.until`, and
  the clock stands still meanwhile.
- **Chance** comes from series with a fixed start: uuid4, secrets, random.
- **Plain sums**: where the reference calls BLAS and LAPACK, whose last bits depend on the processor, it adds from left to right as
  the C++ does (plain_loops.py, the same as in the comparison of these calculations one by one). Nothing else in it is touched.
- **No network**: a connection that leaves this computer is refused, so no provider is ever asked.
"""
import asyncio
import contextvars
import csv
import datetime as datetime_module
import hashlib
import heapq
import importlib.util
import json
import os
from pathlib import Path
import pickle
import random
import re
import runpy
import secrets
import selectors
import socket
import sys
import threading
import time
import traceback
from urllib.parse import quote, urlencode, urlsplit
import uuid
import zlib

HERE = Path(__file__).resolve().parent
# The modules of the multirotors and of the designs of the flight laboratory; their ledgers say how far the untouched reference lies away.
ADDS_PLAINLY = (
    'engine.simulation.control.simple_flight.wls_allocation', 'engine.simulation.control.simple_flight.multirotor_controller',
    'engine.runtime.electric_lab.motion', 'engine.dynamics.multirotor.airframe', 'engine.dynamics.multirotor.plant',
    'engine.dynamics.multirotor.runtime')
REAL = {name: getattr(time, name) for name in ('time', 'monotonic', 'perf_counter', 'sleep')}
OPENS = 1_791_590_400.  # 2026-10-10 00:00 UTC, 09:00 in Seoul
PORT = 18960  # only a name in the headers: nothing listens there
ORIGIN = f'http://127.0.0.1:{PORT}'
COPIES = [runpy.run_path(str(HERE / 'places.py'))[name] for name in ('ROOT', 'REFERENCE', 'WHOLE')]
KEPT_HEADERS = ('content-type', 'content-disposition', 'cache-control', 'location', 'set-cookie', 'retry-after', 'allow')


# ---- clock, chance, network ------------------------------------------------------------------------------------

class Clock:
    """Seconds since the story began."""

    def __init__(self):
        self.now, self.playing = 0., False

    def forward(self, moment):
        self.now = max(self.now, moment)


CLOCK = Clock()


def steady():
    return 1000. + CLOCK.now


def wall():
    return OPENS + CLOCK.now


def sleep(seconds):
    """The one thread of the server steps the clock on; any other thread really waits, but not for long."""
    if threading.current_thread() is threading.main_thread():
        CLOCK.forward(CLOCK.now + max(0., seconds))
    else:
        REAL['sleep'](min(max(0., seconds), .02))


def take_the_clock_away():
    time.time, time.sleep = wall, sleep
    time.monotonic = time.perf_counter = time.process_time = time.thread_time = steady
    time.time_ns = lambda: round(wall() * 1e9)
    time.monotonic_ns = time.perf_counter_ns = lambda: round(steady() * 1e9)
    for name in ('gmtime', 'localtime', 'ctime'):
        real = getattr(time, name)
        setattr(time, name, lambda seconds=None, real=real: real(wall() if seconds is None else seconds))
    strftime = time.strftime
    time.strftime = lambda form, moment=None: strftime(form, time.localtime() if moment is None else moment)

    real_datetime, real_date = datetime_module.datetime, datetime_module.date

    class AnyOf(type):
        def __instancecheck__(cls, item):
            return isinstance(item, cls.__mro__[1])

        def __subclasscheck__(cls, kind):
            return issubclass(kind, cls.__mro__[1])

    class DateTime(real_datetime, metaclass=AnyOf):
        @classmethod
        def now(cls, tz=None):
            return cls.fromtimestamp(wall(), tz)

        @classmethod
        def utcnow(cls):
            return cls.fromtimestamp(wall(), datetime_module.timezone.utc).replace(tzinfo=None)

        @classmethod
        def today(cls):
            return cls.now()

    class Date(real_date, metaclass=AnyOf):
        @classmethod
        def today(cls):
            return DateTime.now().date()

    DateTime.__name__ = DateTime.__qualname__ = 'datetime'
    Date.__name__ = Date.__qualname__ = 'date'
    datetime_module.datetime, datetime_module.date = DateTime, Date


def take_chance_away():
    """Every module and every thread has a series of its own, so that it does not matter which one asks first, nor whether another
    module makes its ids in C++ meanwhile."""
    series = {}
    makers = ('uuid', 'secrets', 'random', 'server_side', '__main__')

    def draw(bits):
        thread, frame = threading.current_thread(), sys._getframe(1)
        while frame.f_back is not None and frame.f_globals.get('__name__') in makers:
            frame = frame.f_back
        name = 'the server' if thread is threading.main_thread() else re.sub(r'\d+', '', thread.name)
        module = str(frame.f_globals.get('__name__'))
        if module.endswith('.run_logger') and frame.f_back is not None:  # the name of a record: a series for each kind of record, whichever thread opens it
            name, module = 'record of', frame.f_back.f_globals.get('__name__')
        name = f'{name} {module}'
        return series.setdefault(name, random.Random(name)).getrandbits(bits)

    uuid.uuid4 = lambda: uuid.UUID(int=draw(128), version=4)
    uuid.uuid1 = lambda *_: uuid.UUID(int=draw(128), version=1)
    secrets.token_bytes = lambda count=32: draw(8 * (count or 32)).to_bytes(count or 32, 'big')
    secrets.token_hex = lambda count=32: secrets.token_bytes(count).hex()
    import base64
    secrets.token_urlsafe = lambda count=32: base64.urlsafe_b64encode(secrets.token_bytes(count)).rstrip(b'=').decode()

    class SystemRandom(random.Random):
        def __init__(self, *_):
            super().__init__(draw(64))
    random.SystemRandom = SystemRandom
    random.seed(20261224)


def stay_on_this_computer():
    lookup, connect, connect_ex = socket.getaddrinfo, socket.socket.connect, socket.socket.connect_ex

    def here(host):
        return host in (None, '', b'', 'localhost', '::1') or str(host).startswith('127.')
    served = set()  # ports a story listens on; any other is refused at once, not after the two seconds Windows takes

    def getaddrinfo(host, *arguments, **named):
        if not here(host):
            raise socket.gaierror(11001, 'no network in this comparison')
        return lookup(host, *arguments, **named)

    def guarded(real):
        def call(self, address):
            if isinstance(address, tuple) and (not here(address[0]) or CLOCK.playing and address[1] not in served):
                raise ConnectionRefusedError(10061, 'no network in this comparison')
            return real(self, address)
        return call
    socket.getaddrinfo = getaddrinfo
    socket.socket.connect, socket.socket.connect_ex = guarded(connect), guarded(connect_ex)
    return served


# ---- the event loop --------------------------------------------------------------------------------------------

class Selector(selectors.SelectSelector):
    """Instead of waiting for a time, the clock is put there."""
    loop = None
    idle_since = None

    def select(self, timeout=None):
        # A story with real sockets of its own gives the other end a moment to be heard before the clock moves on.
        events = super().select(.004 if len(self.get_map()) > 1 and timeout != 0 else 0)
        if events or (timeout is not None and timeout <= 0):
            self.idle_since = None
            return events
        waiting = self.loop._scheduled
        if waiting:
            CLOCK.forward(waiting[0]._when - 1000.)
            self.idle_since = None
            return events
        self.idle_since = self.idle_since or REAL['monotonic']()
        if REAL['monotonic']() - self.idle_since > 120:
            raise RuntimeError('the story stands still: nothing is left to do and nothing comes')
        return super().select(.2)  # a thread of the program may still have something to say


class Loop(asyncio.SelectorEventLoop):
    def __init__(self):
        chosen = Selector()
        super().__init__(chosen)
        chosen.loop, self._clock_resolution = self, 1e-9

    def time(self):
        return steady()

    def run_in_executor(self, executor, function, *arguments):
        future = self.create_future()
        try:
            future.set_result(function(*arguments))
        except BaseException as error:
            future.set_exception(error)
        return future


def one_thread():
    import anyio.to_thread

    async def run_sync(function, *arguments, **_):
        return contextvars.copy_context().run(function, *arguments)
    anyio.to_thread.run_sync = run_sync


def flights_on_this_loop():
    """A flight of its own process or thread is flown here, or it would have a clock of its own."""
    try:
        from communication.web import flight_publication

        async def publish(socket, drive, open_flight, start, *, coalesce=True):
            await drive(socket, open_flight, start)
        flight_publication.publish_independently = publish
    except ImportError:
        pass
    try:
        from communication.web import flight_process
        flight_process.open_flight_process = lambda factory, *arguments, **named: factory(*arguments, **named)
    except ImportError:
        pass


def day_with_this_clock():
    """A session that is given its clock is flown by the heartbeat of the server, whatever threads it could have."""
    os.environ['AERODT_DAY_THREAD'] = '0'
    from solutions.aam.integrated_operations.mission import scenario_session
    kind = scenario_session.ScenarioSession
    made = kind.__init__

    def init(self, *arguments, **named):
        # Not `wall` itself: that is time.time here, which a day in C++ takes for the clock of the computer and reads without Python.
        named.setdefault('now', lambda: wall())
        made(self, *arguments, **named)
        if hasattr(self, 'work_clock'):
            self.work_clock = steady
    kind.__init__ = init


# ---- asking the application ------------------------------------------------------------------------------------

class Answer:
    def __init__(self, status, headers, body):
        self.status, self.headers, self.body = status, headers, body

    @property
    def text(self):
        return self.body.decode('utf-8', 'replace')

    @property
    def json(self):
        return json.loads(self.body)

    def header(self, name):
        return next((value for key, value in self.headers if key == name), None)


def header_list(given, host):
    rows = {'host': host}
    rows.update({key.lower(): value for key, value in (given or {}).items() if value is not None})
    return [(key.encode('latin-1'), str(value).encode('utf-8')) for key, value in rows.items()]


def split(path, query):
    address, _, asked = path.partition('?')
    if query:
        asked = urlencode(query, doseq=True)
    return address, quote(address, safe="/%:@!$&'()*+,;=~-._"), asked


def scope_of(kind, path, query, headers, client):
    from urllib.parse import unquote
    address, raw, asked = split(path, query)
    return {'type': kind, 'asgi': {'version': '3.0', 'spec_version': '2.3'}, 'http_version': '1.1',
            'scheme': 'ws' if kind == 'websocket' else 'http', 'path': unquote(raw), 'raw_path': raw.encode(),
            'query_string': quote(asked, safe="=&%+:,;/?@!$'()*~-._").encode(), 'root_path': '', 'headers': headers,
            'client': (client, 50000), 'server': ('127.0.0.1', PORT), 'state': {}, 'extensions': {}}


class Socket:
    """A browser's end of a websocket."""

    def __init__(self, side, path, label, headers, query, loose, client, protocols=()):
        self.side, self.path, self.label, self.loose = side, path, label, loose
        self.inbox, self.outbox = asyncio.Queue(), asyncio.Queue()
        scope = scope_of('websocket', path, query, header_list(headers, urlsplit(ORIGIN).netloc), client)
        scope['subprotocols'] = list(protocols)
        self.closed, self.sent, self.spoiled = None, 0, 0
        self.outbox.put_nowait({'type': 'websocket.connect'})
        self.task = asyncio.create_task(self.run(scope))

    async def run(self, scope):
        try:
            await self.side.app(scope, self.outbox.get, self.inbox.put)
            await self.inbox.put({'type': 'websocket.close', 'code': 1000, 'reason': 'ended'})
        except Exception as error:
            traceback.print_exc()
            await self.inbox.put({'type': 'websocket.close', 'code': 1006, 'reason': f'{type(error).__name__}: {error}'})

    async def open(self):
        """The first answer: accepted or closed."""
        first = await self.inbox.get()
        if first['type'] == 'websocket.accept':
            self.side.keep('WS', self.path, f'{self.label} opened', 101, [], b'')
            return self
        self.closed = first.get('code', 1000)
        self.side.keep('WS', self.path, f'{self.label} refused', self.closed, [], b'')
        return self

    async def send(self, value):
        if CARELESS_SOCKETS and isinstance(value, dict):
            await self.send_spoiled(value)
        await self.pass_on(value)

    async def send_spoiled(self, value):
        """Now and then the same message with one thing wrong goes first: often at the opening, seldom later, so that most of a flight still happens."""
        self.sent += 1
        dice = random.Random(f'{CARELESS} {self.path} {self.label} {self.sent}')
        if dice.random() < (.3 if self.sent == 1 else .02 if self.spoiled else .06):
            self.spoiled += 1
            wrong, what = spoil(value, dice)
            self.side.keep('WS', self.path, f'{self.label} careless: {what}', 0, [], b'')
            await self.pass_on(json.dumps(wrong))

    async def pass_on(self, value):
        if isinstance(value, bytes):
            message = {'type': 'websocket.receive', 'bytes': value}
        else:
            message = {'type': 'websocket.receive', 'text': value if isinstance(value, str) else json.dumps(value)}
        await self.outbox.put(message)

    async def receive(self, seconds=30., *, keep=True, label=''):
        """The next message, as the value of its JSON, as bytes, or None when the socket was closed or nothing came."""
        if self.closed is not None:
            return None
        try:
            message = await asyncio.wait_for(self.inbox.get(), seconds)
        except asyncio.TimeoutError:
            if keep:
                self.side.keep('WS', self.path, f'{self.label} {label} silent', 0, [], b'')
            return None
        if message['type'] == 'websocket.close':
            self.closed = message.get('code', 1000)
            if keep:
                self.side.keep('WS', self.path, f'{self.label} {label} closed', self.closed, [],
                               str(message.get('reason') or '').encode())
            return None
        text, data = message.get('text'), message.get('bytes')
        body = text.encode() if text is not None else data
        if keep:
            self.side.keep('WS', self.path, f'{self.label} {label}'.strip(), 200,
                           [('content-type', 'application/json' if text is not None else 'application/octet-stream')], body, self.loose)
        if text is None:
            return data
        try:
            return json.loads(text)
        except ValueError:
            return text

    async def until(self, wanted, seconds=60., *, keep='all', label=''):
        """Messages until one says yes to `wanted`. keep: 'all' of them, the 'last' one, or None."""
        ends = CLOCK.now + seconds
        while CLOCK.now < ends:
            message = await self.receive(max(.001, ends - CLOCK.now), keep=False)
            if message is None:
                self.side.keep('WS', self.path, f'{self.label} {label} ended {self.closed}', self.closed or 0, [], b'')
                return None
            found = wanted(message)
            if keep == 'all' or (found and keep == 'last'):
                body = message if isinstance(message, bytes) else json.dumps(message, ensure_ascii=False).encode()
                self.side.keep('WS', self.path, f'{self.label} {label}'.strip(), 200, [('content-type', 'application/json')], body, self.loose)
            if found:
                return message
        self.side.keep('WS', self.path, f'{self.label} {label} waited in vain', 0, [], b'')
        return None

    async def close(self, code=1000):
        if not self.task.done():
            await self.outbox.put({'type': 'websocket.disconnect', 'code': code, 'reason': ''})
            for _ in range(200):
                if self.task.done():
                    break
                await asyncio.sleep(.05)
            else:
                self.task.cancel()
        await asyncio.gather(self.task, return_exceptions=True)
        self.closed = self.closed or code


# ---- a careless visitor ------------------------------------------------------------------------------------------

CARELESS = os.environ.get('CARELESS', '')
CARELESS_SOCKETS = bool(CARELESS and os.environ.get('CARELESS_SOCKETS'))  # the messages of the sockets are spoiled, not the questions
WRONG = (None, True, False, 0, -1, 1, .5, 1e-300, 1e308, -1e308, 2**31, 2**63, -2**63, 10**30, '', ' ', 'x', 'nobody', '0', 'NaN', '가'*300,
         float('nan'), float('inf'), [], [None], [0, 0, 0], [[]], {}, {'x': None})
asked_before = {}


def places_in(value, way=()):
    """The way to every value inside a value, itself first."""
    yield way
    if isinstance(value, dict):
        for name, part in value.items():
            yield from places_in(part, (*way, name))
    elif isinstance(value, list):
        for index, part in enumerate(value[:6]):
            yield from places_in(part, (*way, index))


def spoil(value, dice):
    """A copy with one thing wrong, and what that is."""
    value = json.loads(json.dumps(value))
    way = dice.choice(list(places_in(value)) or [()])
    if not way:
        wrong = dice.choice(WRONG)
        return wrong, f'all of it is {wrong!r}'[:60]
    *before, last = way
    inside = value
    for step in before:
        inside = inside[step]
    now, kind = inside[last], dice.random()
    if kind < .12:
        del inside[last]
        return value, f'without {".".join(map(str, way))}'
    if kind < .2 and isinstance(inside, dict):
        inside['nobody asked for this'] = now
        return value, f'one name too many beside {".".join(map(str, way))}'
    if kind < .5 and isinstance(now, (int, float)) and not isinstance(now, bool):
        # A page often sends what stands in a field or a list of choices: the number as text.
        inside[last] = dice.choice((str(now), str(now), f' {now} ', float(now), int(now), -now, now*1000, now+.5, now*1.01, now/7))
    elif kind < .45 and isinstance(now, str):
        inside[last] = dice.choice((now[:len(now)//2], now+now, now.upper(), now+' '))
    elif kind < .45 and isinstance(now, list):
        inside[last] = dice.choice((now[::-1], now+now, now[1:], now[:1]))
    else:
        inside[last] = dice.choice(WRONG)
    return value, f'{".".join(map(str, way))} is {inside[last]!r}'[:100]


def careless(method, path, named):
    """Four spoiled copies of a question, for the first three times an address is asked."""
    plain, _, tail = path.partition('?')
    address = method, re.sub(r'(?<=/)[^/]*\d[^/]*', '*', plain)
    asked_before[address] = count = asked_before.get(address, 0)+1
    given, query = named.get('json'), named.get('query') or (dict(part.partition('=')[::2] for part in tail.split('&')) if tail else None)
    if count > 3 or not (isinstance(given, (dict, list)) and given or query):
        return
    dice = random.Random(f'{CARELESS} {address} {count}')
    for _ in range(4):
        if isinstance(given, (dict, list)) and given and (not query or dice.random() < .7):
            wrong, what = spoil(given, dice)
            yield what, {'json': wrong} if wrong is not None else {'json': None, 'body': b'null', 'headers': {
                **(named.get('headers') or {}), 'content-type': 'application/json'}}
        else:
            name = dice.choice(sorted(query))
            wrong = dice.choice([value for value in WRONG if not isinstance(value, (list, dict))])
            yield f'{name}={wrong!r}'[:60], {'query': {**query, name: '' if wrong is None else str(wrong)}}


class Side:
    """What a story has in its hand."""

    def __init__(self, app, root, workspace, ports):
        self.ports = ports
        self.app, self.root, self.workspace = app, Path(root), Path(workspace)
        self.rows, self.headers, self.client = [], {}, '127.0.0.1'
        self.places = [(str(place).replace('\\', mark).encode(), name) for place, name in
                       ((self.workspace, b'<workspace>'), (self.root, b'<program>')) for mark in ('\\\\', '\\', '/')]

    def without_places(self, body):
        for place, name in self.places:
            if place in body:
                body = body.replace(place, name)
        return body

    def keep(self, method, path, label, status, headers, body, loose=None):
        kind = next((value for key, value in headers if key == 'content-type'), '')
        if any(word in kind for word in ('json', 'text', 'csv', 'javascript')):
            body = self.without_places(body)
        self.rows.append((method, path, label, status, headers, zlib.compress(body, 1), dict(loose or {}), round(CLOCK.now, 6)))

    def note(self, label, value):
        """Something else both sides must agree on."""
        self.keep('NOTE', label, '', 0, [('content-type', 'application/json')], json.dumps(value, ensure_ascii=False, default=str).encode())

    def files(self, label, folder, *names, loose=None):
        """What the program wrote into its workspace: every file by its content, like an answer."""
        kinds = {'.json': 'application/json', '.jsonl': 'application/jsonl', '.csv': 'text/csv'}
        for name in names:
            path = Path(folder) / name
            self.keep('NOTE', f'the file {name}', label, 200 if path.is_file() else 404, [('content-type', kinds.get(path.suffix, 'text/plain'))], path.read_bytes() if path.is_file() else b'', loose)

    def sure(self, holds, what):
        """What the story is built on (the day runs, the aircraft flies). A story that only collects refusals is a fault, also when both sides refuse alike."""
        if not holds and CARELESS:
            self.note('careless: the story goes on without', what)
        elif not holds:
            raise AssertionError(f'the story needs: {what}')

    async def ask(self, method, path, **named):
        """One request, see ask_once(). With CARELESS set, a careless visitor asks before (server_careless.py)."""
        if CARELESS and not CARELESS_SOCKETS and named.get('client') is None and named.get('keep', True):  # an answer nobody keeps depends on how far a thread is
            for what, spoiled in careless(method, path, named):
                asked = path.partition('?')[0] if 'query' in spoiled else path
                await self.ask_once(method, asked, **{**named, 'keep': True, 'shown': None, **spoiled, 'label': f'careless: {what}'})
        return await self.ask_once(method, path, **named)

    async def ask_once(self, method, path, *, json=None, body=None, form=None, headers=None, query=None, label='', keep=True, loose=None,
                       client=None, origin=True, shown=None):
        """One request. `shown`: the address to write down when it holds something that may differ. `loose` names parts of the answer that may differ: {'items[*].spent_s': ('any', 'a measured time')},
        {'image': (1e-6, 'BLAS')}."""
        given = {**self.headers, **(headers or {})}
        given = {key.lower(): value for key, value in given.items()}
        if origin and method != 'GET':
            given.setdefault('origin', ORIGIN)
        if json is not None:
            body = globals()['json'].dumps(json, ensure_ascii=False).encode()
            given.setdefault('content-type', 'application/json')
        elif form is not None:
            body = urlencode(form).encode()
            given.setdefault('content-type', 'application/x-www-form-urlencoded')
        body = body or b''
        if body or method not in ('GET', 'DELETE'):
            given.setdefault('content-length', len(body))
        scope = scope_of('http', path, query, header_list(given, urlsplit(ORIGIN).netloc), client or self.client)
        scope['method'] = method
        asked, over, parts, started = [], asyncio.Event(), [], {}

        async def receive():
            if not asked:
                asked.append(True)
                return {'type': 'http.request', 'body': body, 'more_body': False}
            await over.wait()
            return {'type': 'http.disconnect'}

        async def send(message):
            if message['type'] == 'http.response.start':
                started.update(message)
            elif message['type'] == 'http.response.body':
                parts.append(bytes(message.get('body', b'')))
                if not message.get('more_body'):
                    over.set()
            elif message['type'] == 'http.response.pathsend':
                parts.append(Path(message['path']).read_bytes())
                over.set()
        try:
            await self.app(scope, receive, send)
        except Exception as error:  # what uvicorn answers with 500 has a reason, and that must be the same too
            traceback.print_exc()
            started, parts = {'status': 500, 'headers': []}, [f'{type(error).__name__}: {error}'.encode()]
        headers_given = [(bytes(key).decode('latin-1').lower(), bytes(value).decode('latin-1')) for key, value in started.get('headers', [])]
        answer = Answer(started.get('status', 0), headers_given, b''.join(parts))
        if keep:
            shown = shown or path + ('' if not query else '?' + urlencode(query, doseq=True))
            kept = sorted((key, value) for key, value in headers_given if key in KEPT_HEADERS or key.startswith('x-'))
            self.keep(method, shown, label, answer.status, kept, answer.body, loose)
        return answer

    async def get(self, path, **named):
        return await self.ask('GET', path, **named)

    async def post(self, path, json=None, **named):
        return await self.ask('POST', path, json=json, **named)

    async def put(self, path, json=None, **named):
        return await self.ask('PUT', path, json=json, **named)

    async def patch(self, path, json=None, **named):
        return await self.ask('PATCH', path, json=json, **named)

    async def delete(self, path, **named):
        return await self.ask('DELETE', path, **named)

    async def socket(self, path, label='', *, headers=None, query=None, loose=None, client=None, origin=True):
        given = {**self.headers, **({'origin': ORIGIN} if origin else {}), **(headers or {})}
        return await Socket(self, path, label, given, query, loose, client or self.client).open()

    async def wait(self, seconds):
        """Let this much time of the server pass: heartbeats, flights and streams go on."""
        await asyncio.sleep(seconds)

    async def until(self, ready, seconds=120., step=.005):
        """Wait for a thread of the program with the clock standing still. `ready` may be async; its answer comes back."""
        ends = REAL['monotonic']() + seconds
        while True:
            found = ready()
            if asyncio.iscoroutine(found):
                found = await found
            if found:
                return found
            if REAL['monotonic']() > ends:
                raise RuntimeError(f'waited {seconds} s in vain')
            REAL['sleep'](step)
            await asyncio.sleep(0)

    async def poll(self, path, ready, seconds=120., **named):
        """Ask until the answer says yes to `ready`; only that answer is kept."""
        async def look():
            answer = await self.get(path, keep=False)
            return answer if ready(answer) else None
        await self.until(look, seconds, step=.02)
        return await self.get(path, **named)


# ---- the story -------------------------------------------------------------------------------------------------

def addresses(app):
    """Method and path of every route; FastAPI opens included routers late, so they are walked."""
    found = []

    def walk(routes, prefix=''):
        for route in routes:
            if type(route).__name__ == '_IncludedRouter':
                for inner in (*route.effective_candidates(), *route.effective_low_priority_routes()):
                    if type(inner).__name__ == '_IncludedRouter':
                        walk([inner], prefix)
                        continue
                    shown, original = getattr(inner, 'starlette_route', None) or inner, getattr(inner, 'original_route', None)
                    path = getattr(shown, 'path', None) or getattr(inner, 'path', None) or getattr(original, 'path', '')
                    add(prefix + path, original or shown)
                continue
            if type(route).__name__ != 'AssetRoute':
                add(prefix + (getattr(route, 'path', '') or ''), route)

    def add(path, route):
        kind = type(route).__name__
        methods = ['MOUNT'] if kind == 'Mount' else ['WS'] if 'WebSocket' in kind else \
            sorted(set(getattr(route, 'methods', None) or ['GET']) - {'HEAD'})
        found.extend((method, path) for method in methods)
    if hasattr(app, 'routes'):
        walk(app.routes)
    return found


def compiled(root):
    """Modules of the program whose calculation came from its compiled extension, and modules that came from another copy of the program."""
    native, strangers = [], []
    for name, module in sorted(sys.modules.items()):
        path = Path(getattr(module, '__file__', None) or '')
        if any(getattr(value, '__name__', '').startswith('aerodt_native') for value in list(vars(module).values()) if type(value).__name__ == 'module'):
            native.append(name)
        for copy in COPIES:
            if path.is_relative_to(copy) and not path.is_relative_to(root) and not path.is_relative_to(sys.base_prefix) \
                    and 'web_venv' not in path.parts and 'native_parity' not in path.parts:
                strangers.append(f'{name}: {path}')
                break
    return native, strangers


def dashboard(story, root, workspace):
    """The application as the server makes it, with a workspace of its own and no provider."""
    from server.web_dashboard.application import create_app
    settings = {'workspace_directory': str(workspace), 'cache_directory': str(workspace / 'live_ingestion'),
                'desktop_workspace': True, 'collection_guard': str(workspace / 'collection/guard.json'),
                'research_pin_file': str(workspace / 'settings/research_pin.json'), 'vworld_prefetch_radius_m': 0,
                'celestrak_enabled': False, 'opensky_enabled': False}
    settings.update(getattr(story, 'SETTINGS', {}))
    sources = story.sources() if hasattr(story, 'sources') else ()
    return create_app(settings, sources=sources)


async def play(story, root, workspace, output, ports):
    began = REAL['perf_counter']()
    app = story.app(root, workspace) if hasattr(story, 'app') else dashboard(story, root, workspace)
    if asyncio.iscoroutine(app):
        app = await app
    built = REAL['perf_counter']() - began
    side = Side(app, root, workspace, ports)
    known = sorted({*addresses(app), *getattr(story, 'ADDRESSES', ())})
    # The lifespan as a server runs it: one task that stays until the end.
    inbox, outbox, trouble = asyncio.Queue(), asyncio.Queue(), None
    life = None
    if not getattr(story, 'NO_LIFESPAN', False):
        life = asyncio.create_task(app({'type': 'lifespan', 'asgi': {'version': '3.0', 'spec_version': '2.0'}, 'state': {}}, inbox.get, outbox.put))
        await inbox.put({'type': 'lifespan.startup'})
        reply = asyncio.create_task(outbox.get())
        await asyncio.wait((life, reply), return_when=asyncio.FIRST_COMPLETED)
        if not reply.done() or reply.result()['type'] != 'lifespan.startup.complete':
            raise RuntimeError('the server did not start: ' + (reply.result().get('message', '') if reply.done() else repr(life.exception())))
    try:
        await story.story(side)
    except Exception:
        trouble = traceback.format_exc()
        print(trouble, file=sys.stderr)
        side.keep('NOTE', 'the story stopped', '', 0, [], trouble.strip().splitlines()[-1].encode())
    if life is not None:
        try:
            await inbox.put({'type': 'lifespan.shutdown'})
            await asyncio.wait((life,), timeout=3600)
        except Exception:
            traceback.print_exc()
    native, strangers = compiled(root)
    if strangers:
        trouble = f'{trouble or ""}\nnot the program that was asked for: {strangers[:5]}'
    with open(output, 'wb') as stream:
        pickle.dump({'native': native, 'rows': side.rows, 'addresses': known, 'trouble': trouble, 'built_s': built,
                     'spent_s': REAL['perf_counter']() - began, 'served_s': CLOCK.now}, stream)


def main():
    root, story_path, workspace, output = (Path(value).resolve() for value in sys.argv[1:5])
    sys.dont_write_bytecode = True
    sys.path[:] = [str(root), str(root / 'platform'), str(story_path.parent),
                   *(path for path in sys.path if path and Path(path).resolve() not in (HERE, root))]
    workspace.mkdir(parents=True, exist_ok=True)
    for name in ('LOCALAPPDATA', 'APPDATA', 'TEMP', 'TMP', 'PROGRAMDATA'):
        folder = workspace / 'computer' / name.lower()
        folder.mkdir(parents=True, exist_ok=True)
        os.environ[name] = str(folder)
    for name in [name for name in os.environ if name.startswith('AERODT_') and any(word in name for word in ('KEY', 'TOKEN', 'SECRET', 'CLIENT'))]:
        del os.environ[name]
    os.environ.update(AERODT_CELESTRAK='off', AERODT_STORAGE_MODE='test', PYTHONDONTWRITEBYTECODE='1')
    os.chdir(root)
    # These must have seen the real clock and the real datetime before both are replaced.
    import concurrent.futures, logging, multiprocessing, queue, sqlite3, subprocess, tempfile  # noqa: E401, F401
    import anyio, fastapi.testclient, httpx, numpy, pandas, pydantic.v1, starlette.testclient  # noqa: E401, F401
    numpy.random.seed(20261224)
    spec = importlib.util.spec_from_file_location('server_story', story_path)
    story = importlib.util.module_from_spec(spec)
    sys.path.append(str(story_path.parent))  # for the help of the stories (given_*.py)
    if 'KEEP_CLOCK = True' not in story_path.read_text(encoding='utf-8'):
        take_the_clock_away()
    take_chance_away()
    ports = stay_on_this_computer()
    runpy.run_path(str(HERE / 'plain_loops.py'))['install'](*ADDS_PLAINLY)
    one_thread()
    spec.loader.exec_module(story)
    if hasattr(story, 'prepare'):
        story.prepare(root, workspace)
    if not hasattr(story, 'app') or getattr(story, 'WITH_DASHBOARD', False):
        flights_on_this_loop()
        day_with_this_clock()
    loop = Loop()
    CLOCK.playing = True
    asyncio.set_event_loop(loop)
    code = 0
    try:
        loop.run_until_complete(play(story, root, workspace, output, ports))
    except BaseException:
        traceback.print_exc()
        code = 3
    sys.stdout.flush()
    sys.stderr.flush()
    os._exit(code)  # threads of the program that never end must not keep this side alive


if __name__ == '__main__':
    main()
