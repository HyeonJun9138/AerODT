"""A working day with the operating session, by the Python reference and by this program: every text that leaves it, compared.

    python tests/native_parity/session_day.py [DAY ...] [--minutes 6] [--every 2] [--same-values]
    python tests/native_parity/session_day.py DAY --prepare         only fly the reference and keep what it answered
    python tests/native_parity/session_day.py DAY --record --name parts --only ...      its digests into records/ for
                                                                    test_recorded_session_day.py: parts that take seconds
    python tests/native_parity/session_day.py DAY --fly-both        fly the reference again, whatever was kept
    python tests/native_parity/session_day.py DAY --cut-slices      this program twice, the second time in slices of one step
    python tests/native_parity/session_day.py DAY --thread          this program twice: flown by its own thread, and by a caller
    python tests/native_parity/session_day.py --only opened flown_by_hand      these parts of the story, in seconds
    python tests/native_parity/session_day.py --list                what happens on the way

day.py compares what the engine holds. This one compares what leaves the ScenarioSession around it: the text of every
heartbeat for each audience of the wire, the status with and without the lock, the answers of the HTTP routes, the past
the risk calculation sees, the samples of a watched flight, and every file of the recorder. DAY is a file in days/, as
for day.py; the seats, the rules and the plan are taken from it.

The wall clock is scripted, and so is the time the engine is said to need, so the pacing (slices, the speed this computer
keeps up) comes out the same on every computer. Each answer goes through json.dumps as Starlette does it, so a value
that is no plain JSON is an error here, as it is in the program. An answer that is a text already is taken as it is.

Equal means the same text, except for the times and names the computer's own clock gives (WALL) and the one place where the
names of a record come in another order than before (WAITS). With --same-values an answer may also be written differently as
long as it says the same: 5 for 5.0, other spaces, other order of the names.

What the reference answered is kept beside the real day (--keep FOLDER), as digests: the next comparison only flies this
program, and at the first difference both fly again up to that place to show the two texts.
"""
import argparse
from collections import Counter
import csv
import dataclasses
import gzip
import hashlib
import io
import json
import math
import os
from pathlib import Path
import pickle
import random
import re
import shutil
import subprocess
import sys
import tempfile
import threading
import time
import types
import uuid

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
sys.path.insert(0, str(HERE))
import day as engine_day  # noqa: E402
from flight_models import root_of_models  # noqa: E402
from plain import by_value, differences, plain, with_commas  # noqa: E402
from reserve_day import drain  # noqa: E402

RECORDS = HERE/'records'/'sessions'
LAYOUT = 1  # another number when the kept digests are made of something else
ROWS = 25  # heartbeats per block
CHARGES = (24., 32., 28., None, 36., 21., 17.)  # percent left when an arrival has asked for its landing, in `running_low`
SHORT_DAY = 2  # flights of the day that is flown to its end
PARTS = ('without_a_day', 'opened', 'watched_all_morning', 'stopped_for_a_while', 'slow_computer', 'flown_by_hand', 'failures',
         'over_and_again', 'short_day_and_the_next', 'put_away')  # methods of Side: the story, in this order
APART = ('running_low',)  # only when they are named
NEVER = ('OPERATORS', 'GROUND_CONTROL', 'CLOCK', 'RESET_S', 'TICK_S', 'given', 'act')  # a session makes its engine itself
# What the clock of the computer writes: times, the size of the file that holds one, and the names of folders that are made of them.
WALL = re.compile(r'((?:"(?:recorded_at|loaded_at|started_at|finished_at|saved_at|generated_at|received_at|timestamp|duration_seconds'
                  r'|directory|mtime_ns|file_id|platform|python)"|"name":\s*"summary\.json",\s*"bytes"):\s*)'
                  r'("(?:[^"\\]|\\.)*"|[-+.0-9eE]+|null)')
RUN = re.compile(r'\d{8}T\d{6}Z-[0-9a-f]{8}')
SIZE = re.compile(r'("bytes":\s*)\d+')
MESSAGE = re.compile(r'(?<=-)[0-9a-f]{32}\b')  # the random end of a message identifier: compared by the order in which they appear
# An aircraft that waits for a carrier: here the reference wrote the time first, as it did nowhere else. A record has one order.
WAITS = re.compile(r'("action":\s*"ground_wait",\s*)("updated_s":\s*[-+.0-9eE]+)(,\s*)'
                   r'("reason":\s*"(?:[^"\\]|\\.)*",\s*"blocked_by":\s*\[[^\]]*\])')


# How often the disk refused lines of the day: only the status of this program says it (2026-12-26, on_purpose.py).
REFUSED = re.compile(r'("recording":\{"rows":\d+,"events":\d+,"scenario_id":"[^"]*"),"write_errors":\d+\}')


def text_of(value):
    """The bytes a browser gets for this answer."""
    if isinstance(value, (bytes, bytearray)):
        return bytes(value).decode('utf-8')
    return value if isinstance(value, str) else json.dumps(value, ensure_ascii=False, allow_nan=False, separators=(',', ':'))


def digest(text):
    return hashlib.blake2b(text.encode('utf-8', 'surrogatepass'), digest_size=10).digest()


# ---- one side ---------------------------------------------------------------------------------------------------

class Clock:
    """The wall clock of the session, moved by hand."""

    def __init__(self):
        self.now = 1_760_000_000.0

    def __call__(self):
        return self.now


class WorkClock:
    """What the session reads just before and just after the engine flies: `cost_s` passes in between."""

    def __init__(self):
        self.now, self.cost_s = 0., .02

    def __call__(self):
        self.now += self.cost_s
        return self.now


def steady_ids():
    """uuid4 with a series of its own for every module, so that it does not matter which thread asks first."""
    series = {}

    def uuid4():
        name = sys._getframe(1).f_globals.get('__name__', '')
        return uuid.UUID(int=series.setdefault(name, random.Random(name)).getrandbits(128), version=4)
    uuid.uuid4 = uuid4


def composed(root, day, directory, clock, work_clock):
    """The session as the application makes it, the text of the plan and the ports."""
    from engine.simulation import decision_policy, rotation_parking
    from models import route_network
    from models.vertiport_layout import generate_layout, validate_definition
    from solutions.aam.integrated_operations.mission import scenario_session
    real = getattr(day, 'SCHEDULE', 'example') == 'real'
    if real:
        from real_day import DAY as folder
        records = json.loads((folder/'vertiports.json').read_text(encoding='utf-8'))['vertiports']
        ports = [dict(record, layout=generate_layout(record)) for record in records]
        plan = (folder/'day107.csv').read_text(encoding='utf-8-sig')
        plan = re.sub(r'(?m)^,,(?=FPL)', ',2026-10-10,', plan)  # it has no date, and then the day would be today
    else:
        folder, ports = root/'data/simulation/examples/seoul_uam', []
        for record in json.loads((folder/'vertiports.json').read_text(encoding='utf-8'))['vertiports']:
            definition = validate_definition({k: v for k, v in record.items() if k not in ('id', 'layout')})
            ports.append({**definition, 'id': record['id'], 'layout': generate_layout(definition)})
        plan = (folder/'examples/fpl_all.csv').read_text(encoding='utf-8-sig')
    routes = json.loads((folder/'routes.json').read_text(encoding='utf-8'))
    network = route_network.network(routes['nodes'], routes['links'], ports)
    # Aircraft have to stand where their first flight begins, as in day.py.
    fit = rotation_parking.fit_parking
    rotation_parking.fit_parking = lambda schedule, given: fit(
        rotation_parking.balance_parking(schedule, {port['id']: port for port in ports}, network), given)
    # Most flights of the example go beyond their battery and would stay on their stands. Here they fly: this is about the session.
    if (root/'solutions/aam/integrated_operations/mission/needed_charge.py').is_file():
        from solutions.aam.integrated_operations.mission import needed_charge
        needed_charge.state_needed_charge = lambda schedule, *_: schedule
    rules = decision_policy.defaults()
    for group, values in (getattr(day, 'POLICY', None) or {}).items():
        rules[group].update(values)
    pilots = None
    if getattr(day, 'PHYSICAL', False):
        from server.web_dashboard.resource_budget import resource_budgets
        from solutions.aam.integrated_operations.mission.scenario_pilots import ScenarioPilots
        from solutions.aam.integrated_operations.mission.vehicle_execution import VehiclePilotLibraries
        library = VehiclePilotLibraries(root=root_of_models())

        def pilots(policy=None):
            return ScenarioPilots.for_operating_day(library, resource_budgets({}), (policy or {}).get('pilot'))
    session = scenario_session.ScenarioSession(
        vertiports=lambda: ports, network=lambda: network, directory=directory, now=clock, pilots_factory=pilots,
        policy=rules if getattr(day, 'POLICY', None) else None, manage_process_gc=False)
    if hasattr(session, 'work_clock'):
        session.work_clock = work_clock
    else:  # the Python session reads the module's clock, twice around the engine and once for the age of its status
        scenario_session.time = types.SimpleNamespace(
            monotonic=time.monotonic, time=time.time,
            perf_counter=lambda: work_clock() if sys._getframe(1).f_code.co_name == 'tick' else clock())
    from engine.simulation import manual_procedure
    if hasattr(manual_procedure, 'time'):  # a pose is fresh for three seconds, of the scripted clock here
        manual_procedure.time = types.SimpleNamespace(monotonic=clock)
    return session, plan, ports


class Side:
    """One program with its session, and the story it goes through."""

    def __init__(self, root, name, minutes, every_s, slices='', only=''):
        self.minutes, self.every_s = float(minutes), float(every_s)
        steady_ids()
        self.clock, self.work_clock, self.folder = Clock(), WorkClock(), Path(tempfile.mkdtemp(prefix='session_day_'))
        self.session, self.plan, self.ports = composed(root, engine_day.day_file(name), self.folder, self.clock, self.work_clock)
        from communication.web.live_presence import ScopedWires
        from communication.web.wire_snapshot import encode_snapshot
        from data.simulation.risk_history import RiskHistory
        from engine.contracts.live import CAPABILITIES
        from engine.runtime.real_time_twin.world import TwinWorld
        self.world, self.source, self.risk = TwinWorld(), 'live', RiskHistory(clock=self.clock)
        self.wires = ScopedWires(lambda snapshot, rate, **options: encode_snapshot(snapshot, CAPABILITIES, rate, **options),
                                 repeat_seconds={'uam': .5}, clock=self.clock)
        self.wires.publish(self.world.snapshot())
        self.row, self.rows, self.spent, self.watched, self.messages = {}, [], {}, None, {}
        self.story = self.slices(slices == 'cut') if slices else self.work(only.split() or PARTS)

    # ---- what the parent process asks for
    def block(self, count):
        """The next heartbeats: their labels and the digest of every answer."""
        self.rows = []
        for label in self.story:
            self.rows.append((label, self.row))
            self.row = {}
            if len(self.rows) >= count:
                break
        return [(label, {name: digest(text) for name, text in row.items()}) for label, row in self.rows]

    def skip(self, blocks, count):
        for _ in range(blocks):
            self.block(count)

    def text(self, index, name):
        return self.rows[index][1].get(name) if index < len(self.rows) else None

    def costs(self):
        return self.spent

    def close(self):
        self.session.close(release_day=True)
        shutil.rmtree(self.folder, ignore_errors=True)

    # ---- asking and flying
    def ask(self, name, call, /, *given, **named):
        """The answer as text. An error is an answer too."""
        while name in self.row:  # twice between two labels
            name += ' again'
        began = time.perf_counter()
        try:
            text = text_of(call(*given, **named))
        except Exception as error:
            if os.environ.get('PARITY_TRACE'):
                raise
            text = engine_day.said(f'{type(error).__name__}: {error}')
        spent = self.spent.setdefault(name.split(' of ')[0], [0, 0.])
        spent[0] += 1
        spent[1] += time.perf_counter()-began
        text = MESSAGE.sub(lambda found: f'message {self.messages.setdefault(found[0], len(self.messages)+1)}', text)
        text = REFUSED.sub(r'\1}', text)
        text = SIZE.sub(r'\g<1>0', with_commas(text))  # a middle dot takes more bytes than a comma; what is in the file is compared
        self.row[name] = WAITS.sub(r'\1\4\3\2', RUN.sub('RUN', WALL.sub(r'\1"*"', text)))

    def beat(self, seconds=.1, cost_s=.03):
        """One heartbeat of the application: the view, and what update_once() makes of it for each audience."""
        session, view = self.session, []
        self.clock.now += seconds

        def advance():
            view[:] = session.advance_view()
            return [view[0], view[2], len(view[1]), session.state, session.speed, session.requested_speed]
        self.ask('view', advance)
        if view:
            self.send(*view)
            if session.showing:
                session.note_heartbeat(cost_s)
        self.ask('status now', session.status_now)
        return bool(view)

    def send(self, epoch, entities, rate):
        """As application.py does it: one instant of the twin, the past of every aircraft, one text per audience."""
        from engine.live_twin.twin_state_update import prepare
        source = 'scenario' if epoch is not None else 'live'
        now = self.world.snapshot().state_time
        rebased = source != self.source or (epoch is not None and epoch < now)
        self.source = source
        commit = self.world.rebase if rebased else self.world.replace
        snapshot = commit(prepare(entities), epoch if epoch is not None else self.clock.now, ())
        self.risk.observe(snapshot)
        shown, texts, before = rate if epoch is not None else None, {}, self.wires.payload('uam')
        for scope in ('uam', None, 'satellite', 'none'):
            self.ask(f'wire of {scope or "all"}', lambda: texts.setdefault(scope, self.wires.encode(snapshot, scope, shown)))
        self.wires.publish(snapshot, shown, texts)
        self.row['sent again'] = str(texts.get('uam') is before)

    def questions(self, turn):
        """What the open windows of a browser ask, in turn."""
        session, engine, ask = self.session, self.session.engine, self.ask
        fleet, ports = list(engine.aircraft), [port['id'] for port in self.ports]
        flying = [(a.aircraft_id, a.flight['flight_id']) for a in engine.aircraft.values() if a.flight]
        one, port = fleet[turn % len(fleet)], ports[turn % len(ports)]
        ask('status', session.status)
        ask('holds', session.holds)
        ask('events', session.events, max(0, len(engine.events)-150), 200)
        ask('aircraft', session.aircraft, one)
        ask('track', session.track, one)
        ask('passengers', session.passengers)
        ask('pilots', session.pilot_operations)
        ask('vertiport', session.vertiport, port)
        if flying:
            busy, flight = flying[turn % len(flying)]
            ask('flight', session.flight, flight)
            ask('aircraft in flight', session.aircraft, busy)
            ask('track in flight', session.track, busy)
            self.predicted(f'scenario:{flying[turn//8 % len(flying)][0]}')
        ids = [f'scenario:{name}' for name in fleet[::7]]
        now, epoch = self.world.snapshot().state_time, self.world.snapshot().epoch
        self.row['risk windows'] = self.exact(self.risk.windows(ids, now-.7, epoch))
        if turn % 10 == 0:
            ask('vertiports', session.vertiport_summary)
            ask('schedule', session.vertiport_schedule, port)
            ask('description', session.description)
            ask('recording', self.recording)
            ask('offers', lambda: [session.manual_models(), session.manual_candidates(vertiport=port)])
            ask('analysis', session.analysis_input)

    def recording(self):
        """What the recorder has made, once it is on the disk: the sizes of its files say otherwise how far its thread has come."""
        recorder = self.session.recorder
        if recorder is not None:
            recorder._wait()
            if getattr(recorder, '_tracks', None):  # the reference: its _wait leaves the tracks in their buffer
                recorder._tracks.flush()
        return self.session.recording()

    def entities(self):
        return [dataclasses.asdict(entity) for entity in self.session.entities()]

    def predicted(self, entity_id):
        """What the learned prediction is given, and whether the last one still holds."""
        session = self.session
        self.row['prediction still holds'] = str(self.watched is not None and session.prediction_context_matches(self.watched))
        self.watched = session.learned_prediction_input(entity_id)
        self.row['prediction input'] = self.exact(self.watched)

    @staticmethod
    def exact(value):
        return repr(with_commas(by_value(plain(value))))

    # ---- the story
    def work(self, parts):
        for part in parts:
            for label in getattr(self, part)():
                yield f'{part}: {label}'

    def export(self, name):
        """The text that a download brings: this program hands over a file of lines in pieces."""
        answer = self.session.export(name)
        return answer if answer is None or isinstance(answer, str) else b''.join(answer).decode('utf-8')

    def without_a_day(self):
        """No plan is loaded: idle answers, and commands that are refused."""
        session = self.session
        self.beat()
        for name in ('status', 'description', 'epoch_time', 'entities', 'holds', 'events', 'passengers', 'pilot_operations',
                     'vertiport_summary', 'recording', 'analysis_input', 'manual_models', 'manual_candidates'):
            self.ask(name, getattr(self if name in ('entities', 'recording') else session, name))
        for name in ('play', 'open_control', 'assign_manual', 'pause', 'stop', 'close_control'):
            self.ask(name, getattr(session, name))
        self.ask('place', session.place_manual, 'UAM0001', latitude=37.5, longitude=127., altitude=20)
        self.ask('export', self.export, 'events.jsonl')
        self.ask('export line', session.export_summary, 'events.jsonl')
        yield 'nothing loaded'

    def opened(self):
        """The plan is loaded, two windows want the console, the day begins at x4."""
        session, console = self.session, self.session.console_command
        self.ask('load', session.load, self.plan, name='하루')
        self.beat()
        self.ask('status', session.status)
        self.ask('play', session.play)  # without a console, as a tool does it
        self.beat()
        self.ask('stop', session.stop)
        self.ask('reset', session.reset)
        self.ask('open', console, 'window-1', 'open_control', expected=session.scenario_id)
        self.ask('another window', console, 'window-2', 'open_control')
        self.ask('another plan', console, 'window-1', 'play', expected='gone')
        self.ask('load while open', session.load, self.plan)
        self.ask('clear while open', session.clear, console='window-1', expected=session.scenario_id)
        yield 'opened'
        for speed in (3, 4, '4', True, 2, 4):
            self.ask(f'speed of {speed!r}', console, 'window-1', None, speed=speed)
        self.ask('play', console, 'window-1', 'play')
        self.ask('nonsense', console, 'window-1', 'fly')
        self.ask('edit', session.edit_infrastructure, lambda: 42)
        yield 'playing'

    def watched_all_morning(self):
        """--minutes of the day at x4 with every window open; late, early and uneven heartbeats; files taken on the way."""
        session = self.session
        ask_every, until, beat, turn = max(1, round(self.every_s/.4)), session.engine.time_s+self.minutes*60., 0, 0
        while session.engine.time_s < until-1e-6 and session.state == 'playing':
            beat += 1
            # One heartbeat of 2.4 s: more than two slices late. One of 10 ms: no step is due.
            self.beat({30: 2.4, 45: .01, 46: .02}.get(beat, .13 if beat % 7 == 0 else .1), .02+.001*(beat % 9))
            if beat % ask_every == 0:
                self.questions(turn)
                turn += 1
            if beat % 150 == 60:
                for name in session.EXPORTS:
                    self.ask(f'export of {name}', self.export, name)
                    self.ask(f'export line of {name}', session.export_summary, name)
                self.ask('renew', session.console_command, 'window-1', 'renew_control')
            yield f'{session.engine.time_s:.1f} s'

    def stopped_for_a_while(self):
        """Pause, a stationary view, an answer somebody edits, and on."""
        session = self.session
        self.ask('pause', session.pause)
        for index in range(8):
            self.beat(.1 if index else .7)
            self.row['stationary'] = str(session.stationary_view)
            yield f'paused {index}'
        for name in ('status', 'status_now'):
            given = getattr(session, name)()
            if isinstance(given, dict):
                given['recording']['rows'], given['psu'] = -1, None
            self.ask(f'{name} after somebody edited one', getattr(session, name))
        self.ask('speed while paused', session.set_speed, 6)
        self.ask('play', session.play)
        for index in range(10):
            self.beat()
            yield f'at x6 {index}'

    def running_low(self):
        """--minutes of the day at x10; arrivals lose their charge as in the days reserve_*, and somebody wants each one that gets another pad.
        The names in the record of a bay have one order here, in the reference the one in which they came: --same-values."""
        session, engine, drained, wanted, turn = self.session, self.session.engine, {}, 0, 0
        until = engine.time_s+self.minutes*60.
        self.ask('speed', session.set_speed, 10)
        while engine.time_s < until-1e-6 and session.state == 'playing':
            drain(engine, CHARGES, drained, lambda *told: self.row.update({f'{told[0]} {told[1]}': str(told[2])}))
            self.beat(.2, .02)
            for event in engine.events[wanted:]:
                if event['kind'] == 'arrival_reassigned':
                    self.ask(f'take {event["aircraft_id"]}', session.assign_manual, event['aircraft_id'])
                    self.ask(f'flight of {event["flight_id"]}', session.flight, event['flight_id'])
            wanted, turn = len(engine.events), turn+1
            if turn % 15 == 0:
                self.questions(turn//15)
            if turn % 150 == 0:
                self.ask('pause', session.pause)
                self.beat(.7)
                self.ask('play', session.play)
            yield f'{engine.time_s:.1f} s'
        counts = Counter(event['kind'] for event in engine.events)
        if not (counts['arrival_priority'] and counts['arrival_reassigned']):
            raise RuntimeError('nobody ran low or got another pad: more minutes, or another day')
        yield ', '.join(f'{kind} {counts[kind]}' for kind in ('arrival_priority', 'arrival_reassigned', 'touchdown'))

    def slow_computer(self):
        """x8 with late heartbeats and an engine that needs long: larger slices, down to x1, up to x1.5 again, and x10 asked."""
        session, self.work_clock.cost_s = self.session, .3
        self.ask('speed', session.set_speed, 8)
        for index in range(32):
            self.beat(.4, .38)
            if index % 8 == 7:
                self.ask('status', session.status)
            yield f'late {index}'
        self.work_clock.cost_s = .01
        for index in range(55):  # kept up for ten seconds: one level faster
            self.beat(.25, .02)
            yield f'faster {index}'
        self.ask('speed', session.set_speed, 10)
        for index in range(20):
            self.beat(.1, .02)
            yield f'fast again {index}'
        self.ask('speed', session.set_speed, 4)

    def flown_by_hand(self):
        """A person takes an aircraft: poses, advice, requests, violations, the paused day, and the aircraft given back."""
        session = self.session
        self.ask('assign', session.assign_manual)
        name = session.manual_aircraft
        if name is None:
            yield 'nobody could be handed over'
            return
        self.ask('assignment', session.manual_assignment, name)
        self.ask('assign again', session.assign_manual, name)
        self.ask('watch', session.manual_watch, name)
        given = session.manual_assignment(name)
        latitude, longitude, altitude, sequence = given['latitude'], given['longitude'], given['altitude_m'], 0

        def request(kind, **detail):
            nonlocal sequence
            sequence += 1
            self.ask(f'request of {kind}', session.manual_request, name, kind,
                     **{'message_id': f'm{sequence}', 'sequence': sequence, 'eta_s': None, 'reference_message_id': None,
                        'reason': None, **detail})
        for index in range(110):  # real numbers where the sample of a flight has them: a record holds a heading as one
            pose = dict(latitude=latitude, longitude=longitude, altitude=altitude, heading=180., step=.05, airborne=index >= 40,
                        speed_mps=0)
            if index >= 40:  # off the ground, whether cleared or not
                altitude, longitude = altitude+.4, longitude+4e-5
                pose.update(altitude=altitude, longitude=longitude, heading=90.5, speed_mps=35.5, telemetry={
                    'pitch_deg': 3, 'roll_deg': -1.5, 'tilt_deg': 45., 'rotor_radps': 120, 'control_surface_deg': [1., 0., -1.5, 0.],
                    'velocity_ned_mps': [0., 35.5, -1.6]})
            self.ask('pose', session.place_manual, name, **{**pose, 'step': .05})
            self.ask('pose', session.place_manual, name, **{**pose, 'step': .05})  # the first one was not taken yet
            if index == 5:
                for wrong in ({'latitude': True}, {'altitude': math.nan}, {'longitude': '127'}, {'altitude': None}):
                    self.ask(f'wrong pose of {list(wrong)[0]}', session.place_manual, name, **{**pose, **wrong})
                self.ask('unknown aircraft', session.place_manual, 'nobody', **pose)
            if index == 8:
                request('departure')
                request('departure', sequence=1)  # out of order
                request('nonsense')
                self.ask('next flight', session.continue_manual, name, battery_pct=100)
            if index == 50:
                self.ask('pause', session.pause)
            if index == 60:
                request('resume_day')
            if index == 70:
                for kind in ('report_airborne', 'arrival', 'hold'):
                    request(kind)
            self.beat(.25)
            self.ask('advice', session.manual_advice, name)
            if index % 10 == 9:
                self.ask('advisory', session.manual_advisory, name)
                self.ask('status', session.status)
                self.ask('aircraft', session.aircraft, name)
                self.predicted(f'scenario:{name}')
            yield f'by hand {index}'
        self.ask('unwatch', session.manual_unwatch, name)
        self.ask('release', session.release_manual, name)
        self.ask('release', session.release_manual, name)
        self.beat()
        self.ask('status', session.status)
        yield 'given back'

    def failures(self):
        """A flight that failed pauses the day; a step that raises is the caller's error and the day goes on after it."""
        session, engine = self.session, self.session.engine
        failed = next((aircraft for aircraft in engine.aircraft.values() if aircraft.flight and not aircraft.external), None)
        if failed is not None:
            failed.failed = True
            for index in range(3):
                self.beat()
                self.ask('status', session.status)
                self.ask('play', session.play)
                yield f'failed flight {index}'
            failed.failed = False
            self.ask('play', session.play)

        def broken(target):
            raise RuntimeError('no step today')
        engine.advance_playback = broken
        for index in range(2):
            self.beat()
            self.ask('status', session.status)
            yield f'failing step {index}'
        del engine.advance_playback
        for index in range(4):
            self.beat()
            yield f'after it {index}'

    def over_and_again(self):
        """Stop, files, back to the start, the console closed and opened, the day taken off the decks."""
        session = self.session
        self.ask('stop', session.stop)
        self.beat()
        self.ask('status', session.status)
        self.ask('play when finished', session.play)
        session.engine.psu.waiting.reservations.clear()  # changed on purpose (repair 8): the reference kept them over a reset
        self.ask('reset', session.reset)
        self.beat()
        yield 'reset'
        self.ask('play', session.play)
        for index in range(15):
            self.beat()
            yield f'again {index}'
        self.ask('close control', session.close_control)
        self.beat()
        self.ask('status', session.status)
        yield 'console closed'
        self.ask('edit', session.edit_infrastructure, lambda: 42)
        self.ask('open control', session.open_control)
        self.beat()
        self.ask('play after the edit', session.play)
        self.ask('close control', session.close_control)
        self.ask('clear', session.clear)
        self.ask('clear by its window', session.clear, console='window-1', expected=session.scenario_id)
        self.beat()
        self.ask('status', session.status)
        yield 'cleared'

    def short_day_and_the_next(self):
        """The first flights only, flown to the end at x10; the next day is planned from where the aircraft stand, and begins."""
        from solutions.aam.integrated_operations.mission import plan_generation
        session, rows = self.session, list(csv.reader(io.StringIO(self.plan)))
        column = {name: rows[0].index(name) for name in rows[0]}

        def written(chosen):
            stream = io.StringIO()
            csv.writer(stream, lineterminator='\n').writerows([rows[0], *chosen])
            return stream.getvalue()

        go, made = threading.Event(), []

        def generate(request, *, fleet_override, **_options):
            """The next plan: the first aircraft that some flight of the plan could start with, from its own gate."""
            made.append(text_of([request, fleet_override]))
            go.wait(300)
            for aircraft in fleet_override:
                for row in rows[1:]:
                    if row[column['origin_vertiport_id']] == aircraft['vertiport']:
                        flight = list(row)
                        for name, value in (('scenario_date', request['scenario_date']), ('aircraft_id', aircraft['aircraft_id']),
                                            ('seat_capacity', aircraft['seats']), ('passenger_count', 1),
                                            ('departure_stand_id', aircraft['stand'])):
                            flight[column[name]] = str(value)
                        return {'csv': written([flight])}
            raise ValueError('no flight for these aircraft')
        original, plan_generation.generate = plan_generation.generate, generate
        if session.control_open:  # with --only: the day before is still open, and no other one would be loaded
            session.close_control()
        before = session.scenario_id
        self.ask('load', session.load, written(rows[1:1+SHORT_DAY]), daily_request={'fleet': [], 'start_minutes': 390})
        if session.scenario_id == before:
            raise RuntimeError(f'the short day was not loaded: {self.row["load"]}')
        self.ask('open control', session.open_control)
        self.ask('speed', session.set_speed, 10)
        self.ask('play', session.play)
        first, beat = session.scenario_id, 0
        while session.scenario_id == first and session.state == 'playing' and beat < 5_000:
            beat += 1
            self.beat(.2)  # two seconds of the day, the longest slice there is
            if beat % 40 == 0:
                self.questions(beat//40)
            if '"next_day_planning":true' in self.row.get('status now', ''):
                self.beat()  # a view while the next day is planned: the old one stands still
                go.set()
                until = time.monotonic()+300
                while session.status()['next_day_planning'] and time.monotonic() < until:
                    time.sleep(.01)
                self.row['next day is made from'] = made[-1]
                self.ask('status', session.status)
            yield f'short day {beat}'
        plan_generation.generate = original
        for index in range(40):
            self.beat(.12)
            if index % 10 == 0:
                self.questions(index//10)
            yield f'next day {index}'
        self.ask('stop', session.stop)
        self.ask('status', session.status)

    def put_away(self):
        """The session is closed; every file it wrote."""
        session = self.session
        self.ask('close', session.close, release_day=True)
        self.ask('status', session.status)
        self.ask('description', session.description)
        # The folder of a run is named after the clock and a random number: call it after the day it belongs to.
        about = {path.parent.name: json.loads(path.read_text(encoding='utf-8')) for path in self.folder.rglob('manifest.json')
                 if RUN.fullmatch(path.parent.name)}
        runs = {}
        for run in sorted(about, key=lambda run: about[run]['started_at']):
            day = about[run]['metadata']['scenario_id']
            runs[run] = f'{day}#{sum(value.startswith(day) for value in runs.values())}'
        files = {RUN.sub(lambda found: runs[found[0]], path.relative_to(self.folder).as_posix()): path
                 for path in self.folder.rglob('*') if path.is_file()}
        for name in sorted(files):
            self.ask(f'file of {name}', lambda path=files[name]: path.read_bytes().decode('utf-8'))
        yield 'closed'

    def slices(self, cut):
        """The same minutes at x4 in whole slices, or with every slice cut into single steps."""
        session = self.session
        session.load(self.plan)
        session.open_control()
        session.set_speed(4)
        session.play()
        engine, sent = session.engine, 0
        begin = engine.time_s
        for row in range(1, round(self.minutes*60./.6)+1):  # one view with three steps, or three views with one each
            until, wait = begin+.6*row-1e-6, .05 if cut else .15
            while engine.time_s < until and session.state == 'playing':
                self.clock.now += wait
                session.advance_view()
                wait = wait if cut else 1e-4  # the rounding of the scripted clock may leave a step for the next view
            self.ask('states', engine.states)
            self.ask('summary', engine.summary)
            self.ask('new events', lambda: engine.events[sent:])
            sent = len(engine.events)
            yield f'{engine.time_s:.1f} s'
        directory = session.recorder.directory
        session.stop()
        session.recorder._wait()
        for name in ('events.jsonl', 'diagnostics.jsonl', 'flights.csv', 'holds.json'):  # tracks are taken at the views
            self.ask(f'file of {name}', (directory/name).read_text, encoding='utf-8')
        yield 'stopped'


def fly(root, address, name, *options):
    """The child process: does what the parent asks for."""
    from multiprocessing.connection import Client
    from real_day import use
    with Client(address, authkey=os.environ['PARITY_KEY'].encode()) as line:
        began = time.perf_counter()
        try:
            side = Side(use(root), name, *options)
        except Exception as error:
            if os.environ.get('PARITY_TRACE'):
                raise
            line.send(('failed', f'{type(error).__name__}: {error}'))
            return
        line.send(('ready', time.perf_counter()-began))
        try:
            while True:
                order, *arguments = line.recv()
                if order == 'stop':
                    break
                try:
                    line.send(('answer', getattr(side, order)(*arguments)))
                except Exception as error:  # of the story itself: an answer the story needed was not there
                    if os.environ.get('PARITY_TRACE'):
                        raise
                    line.send(('failed', f'{type(error).__name__}: {error}'))
        finally:
            side.close()


# ---- both sides --------------------------------------------------------------------------------------------------

class Pair(engine_day.Pair):
    """The two programs, going through the same story at the same time."""

    def __init__(self, roots, name, arguments, slices=('', '')):
        from multiprocessing.connection import Listener
        key = os.urandom(16).hex()
        environment = dict(os.environ, PARITY_KEY=key, PYTHONIOENCODING='utf-8', PYTHONDONTWRITEBYTECODE='1', OMP_NUM_THREADS='1',
                           OPENBLAS_NUM_THREADS='1', PYTHONHASHSEED='0', AERODT_CELESTRAK='off')
        environment.pop('PYTHONPATH', None)
        self.lines, self.programs = [], []
        with Listener(authkey=key.encode()) as listener:
            for root, way in zip(roots, slices[-len(roots):]):
                self.programs.append(subprocess.Popen(
                    [sys.executable, str(HERE/'session_day.py'), '--fly', str(root), str(listener.address), name,
                     repr(arguments.minutes), repr(arguments.every), way, ' '.join(arguments.only)], env=environment))
                self.lines.append(listener.accept())
        self.ready = [line.recv() for line in self.lines]
        for root, line in zip(roots, self.ready):
            if line[0] == 'failed':
                self.close()
                raise SystemExit(f'{name}: {root}: {line[1]}')

    def answers(self, *order):
        found = self.ask(*order)
        for kind, value in found:
            if kind == 'failed':
                raise SystemExit(f'the story stopped: {value}')
        return [value for _, value in found]


def place(one, other):
    """Where two texts part, with a little of what stands around it."""
    index = next((i for i, (a, b) in enumerate(zip(one, other)) if a != b), min(len(one), len(other)))
    start = max(0, index-70)
    return f'      the reference: ...{one[start:index+70]!r}\n      this program:  ...{other[start:index+70]!r}'


def same_values(one, other):
    """Whether two texts say the same: 5 is 5.0, and neither spaces nor the order of the names count. And what differs."""
    one, other = (SIZE.sub(r'\g<1>0', text) for text in (one, other))  # a file with 5.0 is longer than one with 5
    try:
        read = [[json.loads(line) for line in text.splitlines()] if text.count('\n') and text.partition('\n')[0].strip() not in ('{', '[')
                else json.loads(text) for text in (one, other)]
    except ValueError:
        return False, []

    def loose(value):
        if type(value) is tuple:
            value = tuple(map(loose, value))
            return (value[0], *sorted(value[1:], key=repr)) if value[:1] == ('dict',) else value
        return value
    a, b = (loose(by_value(plain(value))) for value in read)
    return a == b, differences(a, b, limit=8, order=False)


def kept_file(folder, name, reference, arguments):
    key = hashlib.sha256(repr((LAYOUT, ROWS, arguments.minutes, arguments.every, arguments.only, str(reference))).encode()
                         + engine_day.text_of_day(engine_day.day_path(name)[0]) + (HERE/'session_day.py').read_bytes()).hexdigest()[:12]
    return Path(folder)/f'session-{name}-{key}.pickle'


def kept_rows(path):
    try:
        return pickle.loads(path.read_bytes())
    except (OSError, EOFError, pickle.UnpicklingError):
        return None


def compare(name, arguments):
    day = engine_day.day_file(name)
    asked = [member for member in NEVER if hasattr(day, member)]
    if asked:
        print(f'{name}: a session cannot fly it, the file sets {", ".join(asked)}')
        return False
    roots = Path(arguments.reference).resolve(), Path(arguments.root).resolve()
    slices = ('whole', 'cut') if arguments.cut_slices else ('', '')
    if arguments.cut_slices:
        roots = roots[1], roots[1]
    kept = kept_file(arguments.keep, name, roots[0], arguments)
    known = None if arguments.fly_both or arguments.cut_slices or arguments.same_values else kept_rows(kept)
    if arguments.prepare:
        if known is None:
            keep(kept, alone(roots[0], name, arguments))
        print(f'{name}: the reference is kept in {kept}')
        return True
    began, pair = time.perf_counter(), Pair(roots[1:] if known else roots, name, arguments, slices)
    print(f'{name}: loaded in {pair.ready[-1][1]:.1f} s' + (', against the kept reference' if known else ''), flush=True)
    counts, flown, shown, block, apart = {}, [], 0, 0, False  # by answer: how often asked, other text, other values
    try:
        while not apart:
            answers = pair.answers('block', ROWS)
            one, other = known[0][block] if known and block < len(known[0]) else answers[0], answers[-1]
            if known and block >= len(known[0]):
                one = []
            if not one and not other:
                break
            flown.append(one)
            block += 1
            for index in range(max(len(one), len(other))):
                (label, left), (label_now, right) = (rows[index] if index < len(rows) else ('nothing', {}) for rows in (one, other))
                if label != label_now:
                    apart = True  # what comes after this row has nothing to do with each other
                    print(f'  the stories part: {label} | {label_now}')
                    counts['the story'] = [1, 1, 1]
                for question in [*left, *(item for item in right if item not in left)]:
                    count = counts.setdefault(question.split(' of ')[0], [0, 0, 0])
                    count[0] += 1
                    if left.get(question) == right.get(question):
                        continue
                    count[1] += 1
                    if known:  # only digests were kept: fly both up to here
                        print(f'  {label}: {question} is different; both programs fly to it again')
                        pair.close()
                        pair, known = Pair(roots, name, arguments, slices), None
                        pair.answers('skip', block-1, ROWS)
                        pair.answers('block', ROWS)
                    texts = pair.answers('text', index, question)
                    equal, lines = same_values(*texts) if None not in texts else (False, [])
                    count[2] += not equal
                    if (not equal or not arguments.same_values) and count[1] <= 3 and shown < arguments.show:
                        shown += 1
                        print(f'  {label}: {question}: ' + ('the same values, written differently' if equal else 'DIFFERENT'))
                        print('\n'.join('      '+line[:360] for line in lines) if lines else
                              place(*(text if text is not None else '(not asked)' for text in texts)), flush=True)
                if apart:
                    break
        costs = pair.answers('costs')
        earlier = known[1] if known else costs[0]
    finally:
        pair.close()
    if known is None and not arguments.cut_slices and not apart:
        keep(kept, (flown, earlier))
    print(f'  {"answer":28s} {"asked":>7s} {"other text":>10s} {"other values":>12s} {"ms before":>9s} {"ms now":>7s}')
    for question, (total, written, wrong) in counts.items():
        ms = [1000*side[question][1]/side[question][0] if question in side else math.nan for side in (earlier, costs[-1])]
        print(f'  {question:28s} {total:7d} {written:10d} {wrong:12d} {ms[0]:9.2f} {ms[1]:7.2f}')
    same = not any(wrong or (written and not arguments.same_values) for _, written, wrong in counts.values())
    print(f'{name}: {"THE SAME" if same else "DIFFERENT"}, {sum(map(len, flown))} rows with {sum(c[0] for c in counts.values())} '
          f'answers in {time.perf_counter()-began:.0f} s', flush=True)
    return same


def alone(root, name, arguments):
    """One program by itself: what it answered, as digests, and what each question cost."""
    pair, rows = Pair([root], name, arguments), []
    try:
        while found := pair.answers('block', ROWS)[0]:
            rows.append(found)
        return rows, pair.answers('costs')[0]
    finally:
        pair.close()


def by_its_thread(name, minutes):
    """The day flown by its own thread, by the clock on the wall and with questions in between, then by a caller to the same moment."""
    sys.path[:0] = [str(ROOT), str(ROOT/'platform')]
    from engine.simulation import rotation_parking
    os.environ['AERODT_DAY_THREAD'] = '1'
    fit, fleets = rotation_parking.fit_parking, []

    def fleet(session):
        with session._lock:
            return [text_of(plain(list(session.engine.states()))), text_of(plain(list(session.engine.events)))]

    def moment(session):  # the engine refuses who asks it while its own thread is flying it
        with session._lock:
            return session.engine.time_s
    began, end_s = time.perf_counter(), None
    for own in (True, False):
        folder, clock = Path(tempfile.mkdtemp(prefix='session_day_')), Clock()
        steady_ids()
        rotation_parking.fit_parking = fit
        session, plan, _ = composed(ROOT, engine_day.day_file(name), folder, time.time if own else clock, None)
        try:
            session.load(plan, name='day')
            session.open_control()
            session.set_speed(max(session.status()['speeds']))
            if own:
                if not session.start_flying(.1):
                    raise SystemExit('the day does not fly itself')
                until = moment(session)+60*minutes
                session.play()
                looks = 0
                while moment(session) < until and session.state == 'playing':
                    session.newest_view(), session.status(), session.passengers()
                    looks += 1
                    time.sleep(.007)  # so that many slices are cut
                session.pause()
                end_s = moment(session)
            else:
                session.play()
                while session.engine.time_s < end_s-1e-6 and session.state == 'playing':
                    clock.now += min(1.6, end_s-session.engine.time_s+.001)/float(session.speed)
                    session.tick()
            fleets.append([f'{session.engine.time_s:.3f}', *fleet(session)])
        finally:
            session.close(release_day=True)
            shutil.rmtree(folder, ignore_errors=True)
    rotation_parking.fit_parking = fit
    same = fleets[0] == fleets[1]
    print(f'{name} by its own thread: {"THE SAME" if same else "DIFFERENT"} at {fleets[0][0]} and {fleets[1][0]} s after {looks} questions, '
          f'{len(fleets[0][2])} bytes of events, {time.perf_counter()-began:.0f} s', flush=True)
    return same


def shortened(blocks):
    """As a record has them: for every block its first and last label, and one digest for each kind of answer."""
    found = []
    for block in blocks:
        kinds = {}
        for label, answers in block:
            for question, value in sorted(answers.items()):
                kinds.setdefault(question.split(' of ')[0], hashlib.blake2b(digest_size=6)).update(f'{label}/{question}/'.encode()+value)
        found.append([block[0][0], block[-1][0], {kind: total.hexdigest() for kind, total in kinds.items()}])
    return found


def record(name, arguments):
    root = Path(arguments.reference).resolve()
    known = None if arguments.fly_both else kept_rows(kept_file(arguments.keep, name, root, arguments))
    blocks = (known or alone(root, name, arguments))[0]
    RECORDS.mkdir(parents=True, exist_ok=True)
    path = RECORDS/f'{"-".join(filter(None, (name, arguments.name)))}.json.gz'
    kept = {'day': name, **{key: getattr(arguments, key) for key in ('minutes', 'every', 'only')}, 'blocks': shortened(blocks)}
    path.write_bytes(gzip.compress(json.dumps(kept).encode(), mtime=0))
    print(f'{path.name}: {sum(map(len, blocks))} rows for test_recorded_session_day.py')


def keep(path, rows):
    path.parent.mkdir(parents=True, exist_ok=True)
    draft = path.with_suffix(f'.{os.getpid()}')
    draft.write_bytes(pickle.dumps(rows))
    draft.replace(path)


def main():
    if sys.argv[1:2] == ['--fly']:
        return fly(Path(sys.argv[2]), *sys.argv[3:9])
    from compare import REFERENCE, interpreter
    from real_day import DAY
    if Path(sys.executable).resolve() != Path(interpreter()).resolve() and not os.environ.get('PARITY_KEY'):
        return subprocess.call([interpreter(), str(HERE/'session_day.py'), *sys.argv[1:]], env=dict(os.environ, PARITY_KEY='-'))
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument('days', nargs='*', default=['example'])
    parser.add_argument('--minutes', type=float, default=6., help='of the day at x4 with all windows open')
    parser.add_argument('--every', type=float, default=2., help='simulated seconds between two rounds of questions')
    parser.add_argument('--only', nargs='+', default=[], choices=(*PARTS, *APART), metavar='PART', help='most parts need `opened` before them')
    parser.add_argument('--reference', default=REFERENCE)
    parser.add_argument('--root', default=str(ROOT))
    parser.add_argument('--keep', default=str(DAY/'reference'), help='folder for what the reference answered')
    parser.add_argument('--fly-both', action='store_true')
    parser.add_argument('--prepare', action='store_true', help='only fly the reference and keep what it answered')
    parser.add_argument('--record', action='store_true')
    parser.add_argument('--name', default='', help='of the record, when one day has several')
    parser.add_argument('--same-values', action='store_true', help='another text that says the same is good enough')
    parser.add_argument('--cut-slices', action='store_true', help='this program against itself in slices of one step')
    parser.add_argument('--thread', action='store_true', help='this program flown by its own thread against itself flown by a caller')
    parser.add_argument('--show', type=int, default=20, help='at most this many differences in full')
    parser.add_argument('--list', action='store_true')
    arguments = parser.parse_args()
    if arguments.list:
        print('\n'.join(f'{part}: {getattr(Side, part).__doc__.strip().splitlines()[0]}' for part in (*PARTS, *APART)))
        return 0
    if arguments.thread:
        return 0 if all([by_its_thread(name, arguments.minutes) for name in arguments.days]) else 1
    if arguments.record:
        for name in arguments.days:
            record(name, arguments)
        return 0
    return 0 if all([compare(name, arguments) for name in arguments.days]) else 1


if __name__ == '__main__':
    sys.exit(main())
