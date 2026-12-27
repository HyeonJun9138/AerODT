"""The same operating day flown by the Python reference and by this program, compared as it goes.

    python tests/native_parity/day.py [DAY ...] [--minutes 20] [--from-s 0] [--block-s 5] [--no-closer-look]
    python tests/native_parity/day.py DAY --prepare       only fly the reference and keep what it did
    python tests/native_parity/day.py DAY --record        put the reference's digests into records/ for test_recorded_day.py
    python tests/native_parity/day.py DAY --lines engine/simulation/x.py    only fly the reference and show the lines it did not reach
    python tests/native_parity/day.py --list

DAY is a file in days/. It says which day is flown, with which seats, and what is done to it on the way
(a hand-flown aircraft, a closed pad): see days/example.py. `drawn-17` is a day by lot: every number another one.

Both programs fly at the same time, each in its own process, in blocks of a few seconds. After every call
the place, phase and progress of each aircraft are compared; after every block everything the engine holds and
answers: aircraft records, permits, waiting bays, bookings, claims, facilities, events, the rows the browser
gets, and which of these names hold one and the same object. At the first difference both stop, the day is
flown again up to that block, and every tick of it is looked at closely.

A day may name in MUST_HAPPEN the events and decisions (node:outcome:rule) it was made for, and with `seen(engine)` tell others that
leave no event. It is not equal when one is missing.

What the reference did is kept beside the real day (AERODT_REAL_DAY/reference), so that the next comparison of the
same day only flies this program. --fly-both flies the reference again.

Equal means equal bits. 0, 0.0 and -0.0 are one number, a list and a tuple with the same members are one value,
and the order of the names in a record does not count.
"""
import argparse
from collections import Counter
from collections.abc import Sequence
import gzip
import hashlib
import importlib.util
import json
import marshal
import math
import os
from pathlib import Path
import pickle
import re
import subprocess
import sys
import time

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
sys.path.insert(0, str(HERE))
from flight_models import root_of_models  # noqa: E402
from plain import with_commas  # noqa: E402

DAYS, RECORDS = HERE / 'days', HERE / 'records' / 'days'
LAYOUT = 5  # another number when the digests are made of something else
TICK_S = .2
CALLS = (1, 3, 1, 5, 2)  # ticks per call, block after block
NUMBERS = ('latitude', 'longitude', 'altitude', 'heading', 'speed_mps', 'climb_mps', 'elapsed', 'ready_s',
           'hold_seconds', 'battery_pct')
OTHERS = ('phase', 'index', 'vertiport', 'stand', 'next_flight', 'completed', 'cancelled', 'passengers',
          'pilot_active', 'failed', 'gate_revision')
RECORD = ('aircraft_id', 'seats', 'seat_class', 'asset_id', 'type_id', 'label', *NUMBERS, *OTHERS, 'placed_altitude',
          'hold_slot', 'trail', 'trail_flight', 'departed_s', 'flights', 'flight', 'hold', 'external', 'telemetry',
          'unloading', 'instruction', 'ground', 'route', 'clearance', 'energy')
# Objects inside the records that are neither records nor dataclasses: the members that count.
MEMBERS = {
    'RouteGeometry': ('bounds', 'distances', 'points'),
    'SkidTransfer': ('equipment', 'phase', 'elapsed', 'distance', 'inbound', 'board', 'reverse', 'bay', 'bearing', 'line'),
    'BatteryState': ('soc_pct', 'used_kwh', 'charged_kwh', 'grid_kwh', 'deficit_kwh', 'power_kw', 'charge_power_kw',
                     'charge_state', 'connection', 'parked_at', 'flight_id', 'last_phase', 'warned', 'flight_start_used',
                     'flight_start_deficit', 'flight_start_charged', 'flight_start_grid'),
}


KEPT = ('hold', 'external', 'instruction', 'ground', 'clearance')  # records that others keep while the aircraft gets a new one


def day_path(name):
    """The file and the number of a day: `drawn-17` is the seventeenth day of days/drawn.py."""
    stem, _, number = name.partition('-')
    return DAYS / f'{stem}.py', number


def day_file(name):
    path, number = day_path(name)
    spec = importlib.util.spec_from_file_location(f'day_{path.stem}', path)
    module = importlib.util.module_from_spec(spec)
    if number:
        module.NUMBER = int(number)
    sys.path.insert(0, str(HERE))  # real_day.use has taken it out
    try:
        spec.loader.exec_module(module)
    finally:
        sys.path.remove(str(HERE))
    return module


# ---- one side -------------------------------------------------------------------------------------------------

def compose(root, day):
    """The day's engine as the session puts it together, with the seats the day file asks for."""
    from engine.simulation.scenario_engine import ScenarioEngine
    from solutions.aam.integrated_operations.mission.ground_control import VertiportGroundControl
    from solutions.aam.integrated_operations.mission.vertiport_operator import VertiportOperators
    wanted = lambda name, default: getattr(day, name, default)  # noqa: E731
    if wanted('SCHEDULE', 'example') == 'real':
        from real_day import DAY
        from tools.simulation_speed_benchmark import load_operating_context
        context = load_operating_context(DAY/'day107.csv', DAY/'vertiports.json', DAY/'routes.json')
        schedule, ports, network = context['schedule'], context['ports'], context['network']
    else:
        from models import flight_schedule, route_network
        from models.vertiport_layout import generate_layout, validate_definition
        example, ports = root/'data/simulation/examples/seoul_uam', []
        for record in json.loads((example/'vertiports.json').read_text(encoding='utf-8'))['vertiports']:
            definition = validate_definition({k: v for k, v in record.items() if k not in ('id', 'layout')})
            ports.append({**definition, 'id': record['id'], 'layout': generate_layout(definition)})
        routes = json.loads((example/'routes.json').read_text(encoding='utf-8'))
        network = route_network.network(routes['nodes'], routes['links'], ports)
        schedule = flight_schedule.read_schedule((example/'examples/fpl_all.csv').read_text(encoding='utf-8'), vertiports=ports)
    from engine.simulation import rotation_parking
    schedule = rotation_parking.fit_parking(rotation_parking.balance_parking(
        schedule, {port['id']: port for port in ports}, network), ports)
    from engine.simulation import decision_policy
    rules = decision_policy.defaults()
    for group, values in (wanted('POLICY', None) or {}).items():
        rules[group].update(values)
    pilots = None
    if wanted('PHYSICAL', False):
        from tools.simulation_speed_benchmark import load_models
        from solutions.aam.integrated_operations.mission.vehicle_execution import VehiclePilotLibraries
        from solutions.aam.integrated_operations.mission.scenario_pilots import ScenarioPilots
        from server.web_dashboard.resource_budget import resource_budgets
        library = VehiclePilotLibraries(root=root_of_models())
        load_models(library, schedule['flights'])
        pilots = ScenarioPilots.for_operating_day(library, resource_budgets({}), rules['pilot'])
    given = dict(schedule=schedule, vertiports=ports, network=network, pilots=pilots,
                 ground_control=VertiportGroundControl() if wanted('GROUND_CONTROL', True) else None,
                 vertiport_operators=VertiportOperators(ports) if wanted('OPERATORS', True) else None)
    if wanted('POLICY', None):
        given['policy'] = rules
    if hasattr(day, 'given'):
        given = day.given(given)
    return ScenarioEngine(given.pop('schedule'), **given)


class Shapes:
    """Any value of the engine as nested tuples of texts and exact numbers."""

    def __init__(self, whole_routes=False):
        self.routes, self.whole_routes = {}, whole_routes

    def of(self, value):
        kind = type(value)
        if kind is str:
            return with_commas(value)
        if value is None or kind is bool:
            return value
        if kind is int:
            return value
        if isinstance(value, float):
            if value != value:
                return 'nan'
            whole = int(value) if abs(value) < 2.**53 else None
            return whole if whole == value else ('float', float(value).hex())
        if kind.__module__ == 'numpy':
            return self.of(value.tolist())
        if isinstance(value, Sequence):  # lists, tuples and the lists inside C++ objects
            return ('list', *map(self.of, value))
        if hasattr(value, 'keys') and hasattr(value, '__getitem__'):
            return ('dict', *sorted(((self.of(key), self.of(value[key])) for key in value.keys()), key=lambda row: repr(row[0])))
        if isinstance(value, (set, frozenset)):
            return ('set', *sorted(map(self.of, value), key=repr))
        name = kind.__name__
        if hasattr(value, 'phases') and hasattr(value, 'key'):
            return self.route(value)
        if hasattr(value, 'as_dict'):
            return self.of(value.as_dict())
        if name in MEMBERS:
            return ('object', name, *((member, self.of(getattr(value, member))) for member in MEMBERS[name]))
        if hasattr(value, '__dataclass_fields__'):
            return ('object', name, *((member, self.of(getattr(value, member))) for member in sorted(value.__dataclass_fields__)))
        if hasattr(kind, 'FIELDS'):  # a C++ record class that names its members
            return ('object', name, *((member, self.of(getattr(value, member))) for member in sorted(kind.FIELDS)))
        raise TypeError(f'day.py does not know how to compare a {kind.__module__}.{name}')

    def route(self, route):
        known = self.routes.get(id(route))
        if known is not None and known[0] is route:
            return known[1]
        whole = ('route', self.of(route.key), self.of(route.flight_model), self.of(route.direct), self.of(route.arrival),
                 self.of(route.departure), self.of(route.boarding), self.of(route.alighting), self.of(route.distance_m),
                 self.of(route.duration_s), self.of(route.landing_index), self.of(route.descent_index),
                 *(('phase', phase.stage, phase.label, self.of(phase.points), self.of(phase.marks), self.of(phase.duration_s),
                    self.of(phase.speed_mps), self.of({key: phase.detail[key] for key in phase.detail.keys()  # None there means nothing
                                                       if phase.detail[key] is not None})) for phase in route.phases))
        if self.whole_routes:
            return whole
        if len(self.routes) > 4000:
            self.routes.clear()
        value = ('route', whole[1], digest(whole))
        self.routes[id(route)] = route, value
        return value


def digest(value):
    return hashlib.blake2b(repr(value).encode(), digest_size=10).hexdigest()


def tick_of(day):
    return getattr(day, 'TICK_S', TICK_S)


class Side:
    def __init__(self, root, day, whole=False):
        self.day, self.engine = day, compose(root, day)
        self.shapes, self.marks, self.whole = Shapes(whole), [0, 0], whole
        self.opens_s, self.ticks, self.blocks, self.calls, self.parts_now = self.engine.time_s, 0, 0, [], {}
        self.notes, self.act, self.error = [], getattr(day, 'act', None), None
        self.tick_s, self.with_advance = tick_of(day), getattr(day, 'CLOCK', 'playback') == 'advance'
        self.flown, self.reset_at = 0, round(getattr(day, 'RESET_S', 0)/self.tick_s)
        self.kept, self.kept_event, self.seen = {}, None, Counter()

    def happened(self):
        """How often each kind of event and decision came."""
        return dict(self.seen)

    def light(self):
        """What moves: one row per aircraft."""
        engine, rows = self.engine, []
        for aircraft in engine.aircraft.values():
            numbers = tuple(None if value is None else float(value)+0. for value in (getattr(aircraft, name) for name in NUMBERS))
            flight = aircraft.flight
            rows.append((numbers, tuple(getattr(aircraft, name) for name in OTHERS), flight['flight_id'] if flight else None))
        return float(engine.time_s), len(engine.events), rows

    def step(self, ticks, look=True):
        """Fly `ticks` ticks in one call. False when the day stopped with an error."""
        if self.error:
            return False
        engine = self.engine
        try:
            if self.reset_at and self.flown == self.reset_at:
                engine.psu.waiting.reservations.clear()  # changed on purpose (repair 8): the reference kept them over a reset
                engine.reset()
                self.ticks, self.marks = 0, [0, 0]
            if self.act:
                self.act(engine, engine.time_s, lambda *note: self.notes.append(self.shapes.of(note)))
            self.ticks += ticks
            self.flown += ticks
            began, until = time.perf_counter(), self.opens_s+round(self.ticks*self.tick_s, 6)
            if self.with_advance:
                engine.advance(until)
            else:
                engine.advance_playback(until)
            self.spent += time.perf_counter()-began
        except Exception as error:  # stopping is an answer too
            if os.environ.get('PARITY_TRACE'):
                raise
            self.error = f'{type(error).__name__}: {error}'
        if look:
            self.calls.append(marshal.dumps(self.light(), 2))
        return not self.error

    def block(self, ticks):
        """Digests of every call in the block and of everything at its end."""
        self.calls, self.spent, left = [], 0., ticks
        per_call = 1 if self.whole else CALLS[self.blocks % len(CALLS)]
        self.blocks += 1
        while left > 0 and self.step(min(left, per_call)):
            left -= per_call
        self.parts_now = self.parts()
        return ([hashlib.blake2b(call, digest_size=8).digest() for call in self.calls],
                {name: digest(value) for name, value in self.parts_now.items()}, self.spent, float(self.engine.time_s), self.error)

    def skip(self, seconds):
        """On to a later moment without looking."""
        self.spent, until = 0., round(seconds/self.tick_s)
        while self.flown < until:
            ahead = [until-self.flown, 25] + [self.reset_at-self.flown]*(self.reset_at > self.flown)
            if not self.step(1 if self.act else min(ahead), look=False):
                break
        self.marks = [len(self.engine.events), len(self.engine.diagnostics)]
        self.notes.clear()
        return self.spent

    def call(self, index):
        return self.calls[index]

    def part(self, name):
        return self.parts_now[name]

    def parts(self):
        engine, of = self.engine, self.shapes.of
        psu = engine.psu
        found = {
            'aircraft': ('dict', *((name, ('dict', *((field, of(getattr(aircraft, field))) for field in RECORD)))
                                   for name, aircraft in engine.aircraft.items())),
            'rows for the browser': of(engine.states()),
            'summary': of(engine.summary()),
            'permits': of(psu.clearances()),
            'waiting bays': of(psu.waiting.reservations),
            'holds': of(psu.holds()),
            'events': of(engine.events[self.marks[0]:]),
            'diagnostics': of(engine.diagnostics[self.marks[1]:]),
            'problems': of(engine.problems),
            'notes': of(self.notes),
            'carriers': of({port: engine.carrier_status(port) for port in engine._vertiports}),
            'terminal claims': of(engine._terminal.claims),
            'entry bookings': ('list', *((name, of(booked)) for name, booked in engine._entry_forecasts.items())),  # in their order
            'assigned plans': of(engine._assigned_plans),
            'arrival reviews': of(engine._arrival_reviews),
            'same objects': self.same_objects(),
        }
        if getattr(self.day, 'LOOKS_BACK', False):
            found['kept records'] = self.kept_records()
        reserve = getattr(psu, 'reserve_priority', None)
        if reserve is not None:
            found['reserve priority'] = ('list', *((name, reserve.level(name), of(reserve.deadline(name))) for name in engine.flights))
        monitor = getattr(psu, 'resource_monitor', None)
        if monitor is not None:
            for kind in ('fato', 'stand', 'charger'):
                found[f'{kind}s'] = ('list', self.held(monitor.occupants(kind)), self.held(monitor.reservations(kind)))
        flights = [aircraft.flight['flight_id'] for aircraft in engine.aircraft.values() if aircraft.flight][:3]
        found['details'] = of([engine.flight_detail(name) for name in flights])
        found['tracks'] = of([engine.track(name) for name in list(engine.aircraft)[:3]])
        for event in engine.events[self.marks[0]:]:
            self.seen[event['kind']] += 1
            for name in ('level', 'initial_approach'):
                if name in event:
                    self.seen[f'{event["kind"]}:{event[name]}'] += 1
            if event['kind'] == 'psu_decision':
                self.seen[':'.join(event[name] for name in ('node', 'outcome', 'rule') if event.get(name))] += 1
        for name in getattr(self.day, 'seen', lambda _: ())(engine):
            self.seen[name] += 1
        self.marks = [len(engine.events), len(engine.diagnostics)]
        self.notes = []
        return found

    def same_objects(self):
        """Which names hold one and the same object. A copy is equal today and wrong after the next change."""
        engine, psu, rows, routes = self.engine, self.engine.psu, [], {}
        for name, aircraft in engine.aircraft.items():
            flight, route = aircraft.flight, aircraft.route
            if route is not None:
                routes.setdefault(repr(self.shapes.of(route.key)), []).append(route)
            if not flight:
                continue
            identifier, hold, permit = flight['flight_id'], aircraft.hold, aircraft.clearance
            plan, bay = engine._assigned_plans.get(identifier), psu.waiting.reservations.get(identifier)
            rows.append((name, ('dict', *zip(
                ('hold', 'permit', 'planned flight', 'planned route', 'bay in the permit'),
                (hold is not None and engine._holds.get(flight['destination'], {}).get(name) is hold,
                 permit is not None and psu.clearance(identifier, permit.kind) is permit,
                 plan is not None and plan[0] is flight, plan is not None and plan[1] is route,
                 permit is not None and bay is not None and permit.holding_assignment is bay)))))
        for (identifier, kind), claim in engine._terminal.claims.items():
            routes.setdefault(repr(self.shapes.of(claim['route'].key)), []).append(claim['route'])
        # One route per key, whoever holds it.
        rows += sorted((key[:120], len({id(route) for route in held}), len(held)) for key, held in routes.items())
        return ('list', *rows)

    def kept_records(self):
        """What somebody kept of a record since the last look: still the one in its place, or an old one that stays what it was."""
        events, rows, now = self.engine.events, [], {}
        for name, aircraft in self.engine.aircraft.items():
            now[name] = [getattr(aircraft, member) for member in KEPT]
            before = self.kept.get(name, now[name])
            rows.append((name, *((old is new, self.shapes.of(old)) for old, new in zip(before, now[name]))))
        if self.kept_event and self.kept_event[0] < len(events):
            rows.append(('event', events[self.kept_event[0]] is self.kept_event[1]))
        self.kept, self.kept_event = now, (len(events)-1, events[-1]) if events else None
        return ('list', *rows)

    @staticmethod
    def held(holders):
        return ('dict', *sorted((repr(tuple(key)), value) for key, value in holders.items()))


def fly(root, address, name, whole):
    """The child process: does what the parent asks for."""
    from multiprocessing.connection import Client
    from real_day import use
    with Client(address, authkey=os.environ['PARITY_KEY'].encode()) as line:
        began = time.perf_counter()
        watched = [root/name for name in os.environ.get('PARITY_LINES', '').split(os.pathsep) if name]
        if watched:
            import worker
            passed = worker.watch_lines(watched)
        try:
            side = Side(use(root), day_file(name), whole == 'whole')
        except Exception as error:
            if os.environ.get('PARITY_TRACE'):
                raise
            line.send(('failed', f'{type(error).__name__}: {error}'))
            return
        line.send(('ready', time.perf_counter()-began, side.opens_s, float(side.engine.closes_s), len(side.engine.aircraft)))
        while True:
            order, *arguments = line.recv()
            if order == 'stop':
                break
            if order == 'missed':
                line.send([(str(path), sorted(worker.lines_of(path)-passed[path])) for path in watched])
                continue
            line.send(getattr(side, order)(*arguments))
        side.engine.close()


# ---- both sides ------------------------------------------------------------------------------------------------

class Pair:
    """The two programs, asked the same things at the same moment."""

    def __init__(self, roots, name, whole=False):
        from multiprocessing.connection import Listener
        key = os.urandom(16).hex()
        environment = dict(os.environ, PARITY_KEY=key, PYTHONIOENCODING='utf-8', PYTHONDONTWRITEBYTECODE='1', OMP_NUM_THREADS='1',
                           OPENBLAS_NUM_THREADS='1', PYTHONHASHSEED='0', AERODT_CELESTRAK='off')
        environment.pop('PYTHONPATH', None)
        self.lines, self.programs = [], []
        with Listener(authkey=key.encode()) as listener:
            for root in roots:
                self.programs.append(subprocess.Popen(
                    [sys.executable, str(HERE/'day.py'), '--fly', str(root), str(listener.address), name, 'whole' if whole else 'digests'],
                    env=environment))
                self.lines.append(listener.accept())
        self.ready = [line.recv() for line in self.lines]

    def ask(self, *order):
        for line in self.lines:
            line.send(order)
        return [line.recv() for line in self.lines]

    def close(self):
        for line in self.lines:
            try:
                line.send(('stop',))
            except OSError:
                pass
        for program in self.programs:
            program.wait(120)
        for line in self.lines:
            line.close()


def clock(seconds):
    whole = int(seconds)
    return f'{whole//3600:02d}:{whole//60%60:02d}:{seconds-whole//60*60:04.1f}'


def said(error):
    """The error a day stopped with. Reading from None and reading from a part that is not there are one and the same."""
    return re.sub(r"^AttributeError: ('NoneType' object has no attribute '\w+'|there is no \w+ here(: .*)?)$", 'AttributeError: nothing there', error or '')


def show_call(one, other):
    """Two sets of light rows, as text."""
    a, b = marshal.loads(one), marshal.loads(other)
    lines = [f'time {a[0]} became {b[0]}'] if a[0] != b[0] else []
    if a[1] != b[1]:
        lines.append(f'number of events {a[1]} became {b[1]}')
    for index, (x, y) in enumerate(zip(a[2], b[2])):
        for name, old, new in (*zip(NUMBERS, x[0], y[0]), *zip(OTHERS, x[1], y[1]), ('flight', x[2], y[2])):
            if old != new:
                lines.append(f'aircraft {index} ({x[2] or y[2]}, {x[1][0]}): {name} {old!r} became {new!r}')
    return lines


def named_rows(value):
    """Lists of rows with an id compare by id, so that one missing row is one difference."""
    if isinstance(value, tuple) and value[:1] == ('list',):
        for name in ('aircraft_id', 'event_sequence', 'flight_id'):
            keys = [dict(row[1:]).get(name) if isinstance(row, tuple) and row[:1] == ('dict',) else None for row in value[1:]]
            if keys and None not in keys and len(set(keys)) == len(keys):
                return ('dict', *zip(keys, value[1:]))
    return value


def show_parts(pair, names, limit=14):
    from plain import differences
    for name in names:
        one, other = map(named_rows, pair.ask('part', name))
        found = differences(one, other, name, limit)
        print('\n'.join('    '+line[:360] for line in found) or f'    {name}: the same members in another order')


def closer_look(roots, name, from_s, block_ticks):
    """Fly to the start of the block again, then compare everything after every single tick."""
    pair = Pair(roots, name, whole=True)
    try:
        pair.ask('skip', from_s)
        for tick in range(1, block_ticks+1):
            one, other = pair.ask('block', 1)
            if said(one[4]) != said(other[4]):
                print(f'  the reference: {one[4] or "goes on"}\n  this program:  {other[4] or "goes on"}')
            names = [part for part in one[1] if one[1][part] != other[1].get(part)]
            if names or said(one[4]) != said(other[4]):
                print(f'  first seen after the tick at {clock(one[3])} ({tick} ticks into the block): {", ".join(names)}')
                show_parts(pair, names)
                return
            if one[4]:
                return
        print('  not seen again when every tick is a call of its own: look at what a call of several ticks does differently,'
              ' at threads, or fly it once more (this computer has had processor errors)')
    finally:
        pair.close()


def text_of_day(path):
    """The file of a day with those it takes something from: day_file('another') and the helpers beside this program."""
    text = path.read_bytes()
    others = [DAYS/f'{name.decode()}.py' for name in re.findall(rb"day_file\('(\w+)'\)", text)]
    others += [HERE/f'{name.decode()}.py' for name in re.findall(rb'^(?:from|import) (\w+_day)\b', text, re.M)]
    return b''.join([text, *(text_of_day(other) for other in others)])


def kept_file(name, reference, block_ticks):
    from real_day import DAY
    key = hashlib.sha256(repr((LAYOUT, block_ticks, str(reference))).encode()+text_of_day(day_path(name)[0])).hexdigest()[:12]
    return DAY/'reference'/f'{name}-{key}.pickle'


def kept_rows(path):
    try:
        return pickle.loads(path.read_bytes())
    except (OSError, EOFError, pickle.UnpicklingError):
        return []


def keep_rows(path, rows):
    """Keeps what the reference did: the longest flight, unless it begins otherwise than the newest one."""
    kept = kept_rows(path)
    if len(rows) > len(kept) or any(old[:2] != row[:2] for old, row in zip(kept, rows)):
        path.parent.mkdir(parents=True, exist_ok=True)
        draft = path.with_suffix(f'.{os.getpid()}')
        draft.write_bytes(pickle.dumps(rows))
        draft.replace(path)


def compare(name, arguments):
    roots = Path(arguments.reference).resolve(), Path(arguments.root).resolve()
    day = day_file(name)
    block_ticks = max(1, round(arguments.block_s/tick_of(day)))
    minutes, block_s = arguments.minutes or getattr(day, 'MINUTES', 10), block_ticks*tick_of(day)
    kept = kept_file(name, roots[0], block_ticks)
    rows = [] if arguments.fly_both or arguments.from_s else kept_rows(kept)
    alone = bool(rows) and (len(rows)*block_s >= minutes*60.-1e-6 or bool(rows[-1][4]))
    pair, spent, blocks, flown = Pair(roots[1:] if alone else roots, name), [0., 0.], 0, []
    try:
        for line in pair.ready:
            if line[0] == 'failed':
                print(f'{name}: ' + ', '.join(line[1] if line[0] == 'failed' else 'loaded' for line in pair.ready))
                return not alone and pair.ready[0] == pair.ready[1]
        _, loaded, opens_s, closes_s, fleet = pair.ready[-1]
        now = opens_s+arguments.from_s
        until = min(closes_s, now+minutes*60.)
        wanted = math.ceil((until-now)/block_s-1e-6)
        print(f'{name}: {fleet} aircraft from {clock(now)} for {(until-now)/60:g} minutes, loaded in {loaded:.1f} s'
              + (', against the kept reference' if alone else ''), flush=True)
        if arguments.from_s:
            pair.ask('skip', arguments.from_s)
        while blocks < wanted:
            answers = pair.ask('block', block_ticks)
            one, other = rows[blocks] if alone else answers[0], answers[-1]
            flown.append(one)
            blocks += 1
            spent[0] += one[2]
            spent[1] += other[2]
            if one[0] != other[0] or one[1] != other[1] or said(one[4]) != said(other[4]):
                print(f'{name}: DIFFERENT in the {block_s:g} s from {clock(now)}')
                first = next((index for index, calls in enumerate(zip(one[0], other[0])) if calls[0] != calls[1]), None)
                if first is not None and not alone:
                    found = show_call(*pair.ask('call', first))
                    print(f'  call {first+1} of {len(one[0])} in the block:')
                    print('\n'.join('    '+line for line in found[:12]) + (f'\n    and {len(found)-12} more' if len(found) > 12 else ''))
                if said(one[4]) != said(other[4]):
                    print(f'  the reference: {one[4] or "goes on"}\n  this program:  {other[4] or "goes on"}')
                names = [part for part in one[1] if one[1][part] != other[1].get(part)]
                print(f'  different at the end of the block: {", ".join(names) or "nothing"}', flush=True)
                if arguments.no_closer_look:
                    if not alone:
                        show_parts(pair, names, 6)
                else:
                    pair.close()
                    closer_look(roots, name, arguments.from_s+(blocks-1)*block_s, block_ticks)
                return False
            if one[4]:
                print(f'{name}: both stop at {clock(one[3])}: {one[4]}')
                break
            now = other[3]
        if not alone and not arguments.from_s:
            keep_rows(kept, flown)
        if hasattr(day, 'MUST_HAPPEN') and tell_what_happened(name, pair.ask('happened')[-1]):
            return False
        seconds = blocks*block_s
        print(f'{name}: equal, {seconds/60:.1f} minutes in {blocks} blocks; the reference {seconds/max(spent[0], 1e-9):.1f} times real '
              f'time, this program {seconds/max(spent[1], 1e-9):.1f} times ({spent[0]/max(spent[1], 1e-9):.2f} times faster)', flush=True)
        return True
    finally:
        pair.close()


def tell_what_happened(name, happened):
    """The counts, and what the day was made for but did not come."""
    print(f'{name}: ' + ', '.join(f'{kind} {count}' for kind, count in sorted(happened.items())))
    missing = [kind for kind in day_file(name).MUST_HAPPEN if not any(found == kind or found.startswith(f'{kind}:') for found in happened)]
    if missing:
        print(f'{name}: it NEVER HAPPENED: {", ".join(missing)}')
    return missing


def fly_alone(root, name, minutes, block_ticks):
    """One program by itself: a row per block, [digests of the calls, {part: digest}, seconds, time, error]."""
    pair, rows = Pair([root], name), []
    try:
        if pair.ready[0][0] == 'failed':
            raise SystemExit(f'{name}: {pair.ready[0][1]}')
        opens_s, closes_s = pair.ready[0][2:4]
        wanted = math.ceil(min(closes_s-opens_s, minutes*60.)/(block_ticks*tick_of(day_file(name)))-1e-6)
        while len(rows) < wanted and not (rows and rows[-1][4]):
            rows.append(pair.ask('block', block_ticks)[0])
        if hasattr(day_file(name), 'MUST_HAPPEN'):
            tell_what_happened(name, pair.ask('happened')[0])
        if os.environ.get('PARITY_LINES'):
            from compare import show_missed
            for path, missed in pair.ask('missed')[0]:
                show_missed(Path(path), missed)
        return opens_s, rows
    finally:
        pair.close()


def prepare(name, arguments, minutes):
    """The reference's rows for that many minutes, flown now if they are not kept yet."""
    root, tick_s = Path(arguments.reference).resolve(), tick_of(day_file(name))
    block_ticks = max(1, round(arguments.block_s/tick_s))
    kept = kept_file(name, root, block_ticks)
    rows = kept_rows(kept)
    if not rows or len(rows)*block_ticks*tick_s < minutes*60.-1e-6 and not rows[-1][4]:
        rows = fly_alone(root, name, minutes, block_ticks)[1]
        keep_rows(kept, rows)
    return rows


def short(row):
    """A row as it stands in a record: one digest for the calls of the block."""
    return [hashlib.blake2b(b''.join(row[0]), digest_size=8).hexdigest(), {name: value[:12] for name, value in row[1].items()}, row[4]]


def record(name, arguments):
    minutes = arguments.minutes or getattr(day_file(name), 'RECORD_MINUTES', 5)
    tick_s = tick_of(day_file(name))
    block_ticks = max(1, round(arguments.block_s/tick_s))
    rows = prepare(name, arguments, minutes)[:round(minutes*60./(block_ticks*tick_s))]
    RECORDS.mkdir(parents=True, exist_ok=True)
    with open(RECORDS/f'{name}.json.gz', 'wb') as stream:
        stream.write(gzip.compress(json.dumps({'block_ticks': block_ticks, 'blocks': [short(row) for row in rows]}).encode(), mtime=0))
    print(f'{name}: {len(rows)} blocks of {block_ticks*tick_s:g} s kept for test_recorded_day.py')


def main():
    if sys.argv[1:2] == ['--fly']:
        return fly(Path(sys.argv[2]), *sys.argv[3:6])
    from compare import REFERENCE, interpreter
    if Path(sys.executable).resolve() != Path(interpreter()).resolve() and not os.environ.get('PARITY_KEY'):
        return subprocess.call([interpreter(), str(HERE/'day.py'), *sys.argv[1:]], env=dict(os.environ, PARITY_KEY='-'))
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument('days', nargs='*', default=['example'])
    parser.add_argument('--minutes', type=float)
    parser.add_argument('--from-s', type=float, default=0.)
    parser.add_argument('--block-s', type=float, default=5.)
    parser.add_argument('--reference', default=REFERENCE)
    parser.add_argument('--root', default=str(ROOT))
    parser.add_argument('--no-closer-look', action='store_true')
    parser.add_argument('--fly-both', action='store_true')
    parser.add_argument('--record', action='store_true')
    parser.add_argument('--prepare', action='store_true', help='only fly the reference and keep what it did')
    parser.add_argument('--lines', nargs='+', default=[], help='files of the reference')
    parser.add_argument('--list', action='store_true')
    arguments = parser.parse_args()
    if arguments.list:
        for path in sorted(DAYS.glob('*.py')):
            print(f'{path.stem}: {(day_file(path.stem).__doc__ or "").strip().splitlines()[0]}')
        return 0
    if arguments.lines:
        os.environ['PARITY_LINES'] = os.pathsep.join(arguments.lines)
        for name in arguments.days:
            day = day_file(name)
            fly_alone(Path(arguments.reference).resolve(), name, arguments.minutes or getattr(day, 'MINUTES', 10),
                      max(1, round(arguments.block_s/tick_of(day))))
        return 0
    if arguments.record or arguments.prepare:
        for name in arguments.days:
            if arguments.record:
                record(name, arguments)
            else:
                rows = prepare(name, arguments, arguments.minutes or getattr(day_file(name), 'MINUTES', 10))
                print(f'{name}: {len(rows)} blocks kept, {rows[-1][4] or "no error"}')
        return 0
    if len(arguments.days) > 1:  # at the same time, each with its own output
        asked = [value for value in sys.argv[1:] if value not in arguments.days]
        running = [subprocess.Popen([sys.executable, str(HERE/'day.py'), name, *asked], stdout=subprocess.PIPE,
                                    stderr=subprocess.STDOUT) for name in arguments.days]
        for program in running:
            sys.stdout.buffer.write(program.communicate()[0])
            sys.stdout.flush()
        return max(program.returncode for program in running)
    return 0 if compare(arguments.days[0], arguments) else 1


if __name__ == '__main__':
    sys.exit(main())
