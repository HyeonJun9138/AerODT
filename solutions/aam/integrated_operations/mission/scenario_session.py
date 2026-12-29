"""Running a whole scheduled day, and letting an operator drive it.

The single-flight tool prepares intent, executes it and plays the recording
back. A day of 947 flights cannot work that way: precomputing it would settle
every hold before anybody watched, and the holds are the point. So this runs the
day forward on a clock the operator controls — play, pause, faster, stop — and
the twin reads whatever the day is doing at that moment.

Three things are kept apart on purpose. The schedule is a document somebody else
wrote and this never edits it. The engine owns positions and phases and is the
only thing that moves an aircraft. This session owns the *clock*: how scenario
time relates to wall time, what happens when the speed changes, and when the day
is being recorded. Nothing here decides where an aircraft is.

While the day is playing the twin follows the scenario's clock rather than the
wall clock, so the satellites overhead are the ones that were overhead on the
day being flown, and the aircraft on the map are the day's, not the ones flying
outside the window right now. That is what "저장 정보 재생" means here: not a
recording being replayed, but the twin's own clock moved to the day in question.
"""
import codecs
import csv
import io
import json
from copy import deepcopy
from engine.simulation import manual_takeover
from solutions.aam.integrated_operations.mission import needed_charge, twin_custody
from solutions.aam.integrated_operations.mission.scenario_observation import ScenarioObservation
from functools import wraps
import inspect
import threading
import copy
from collections import deque
import gc
import logging
import os
import time
import uuid
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

from data.python.aerodt.data.run_logger import operating_system
from data.simulation import operations_records  # here and not where it is used: there the day stands still meanwhile
from data.simulation.proximity_records import ProximityRecords
from engine.contracts import flight_weather as station
from foundation.native import load
from foundation.plain import plain
from foundation.replaceable import ReplaceableMethods
from models import flight_schedule
from engine.simulation import psu_sequencing, rotation_parking
from engine.simulation.scenario_engine import ScenarioEngine
from solutions.aam.integrated_operations.mission.ground_control import VertiportGroundControl
from solutions.aam.integrated_operations.mission.vertiport_operator import VertiportOperators

_frames = load('fleet_frame')
_recorders = load('day_recorder')
_days = load('played_day')

SCHEMA_VERSION = 1

# The speeds the control panel offers. One is the day at its own pace.
SPEEDS = (1, 2, 4, 6, 8, 10)
DEFAULT_SPEED = 1
# The day is flown in Korean local time and that is what the file's clock
# columns mean. Korea keeps no summer time, so a fixed offset is exact.
LOCAL_OFFSET = timezone(timedelta(hours=9))

IDLE, READY, PLAYING, PAUSED, FINISHED = "idle", "ready", "playing", "paused", "finished"
# How much scenario time one advance may cover (played_day.hpp).
MAX_ADVANCE_S = _days.PlayedDay.MAX_ADVANCE_S
# How often the tick sweeps what the day has allocated since the last sweep
# and freezes what survived (cheap: only that much is walked), and how often
# it thaws the whole day and collects it (the one long pass, so frozen
# objects that have since become garbage are given back).
GC_SWEEP_S = 30.0
GC_FULL_S = 900.0
# The full pass stops every thread of Python for about 50 ms, a missed picture.
# While the day plays fast a due pass waits for the next pause, stop, finish,
# reset or close, or until it has waited an hour. How far the frozen count grew
# says nothing about what a pass would give back: it is the day's own record.
GC_FULL_DEFER_SPEED = 4
GC_FULL_DEFER_LIMIT_S = 3600.0
# How often a watched cockpit's clearance is recomputed. Wall time rather than
# scenario time, because a paused day still has somebody holding the stick and
# their clearances still have to arrive.
MANUAL_ADVICE_INTERVAL_S = _days.PlayedDay.MANUAL_ADVICE_INTERVAL_S


def _virtual_date(date_text):
    """Canonical simulated day, safe for use as a directory name."""
    try:
        return date.fromisoformat(str(date_text)).isoformat()
    except (TypeError, ValueError):
        return datetime.now(LOCAL_OFFSET).date().isoformat()


def _midnight_of(date_text):
    """The instant a day begins, or None for what is no date."""
    try:
        year, month, day = (int(part) for part in str(date_text).split("-"))
        return datetime(year, month, day, tzinfo=LOCAL_OFFSET).timestamp()
    except (TypeError, ValueError):
        return None


def epoch_of(date_text, seconds):
    """The real instant a scenario second falls on, so satellites can be placed.

    Without a date the day is anchored to today, which keeps everything else
    working and only means the sky above it is today's.
    """
    midnight = _midnight_of(date_text)
    if midnight is None:
        now = datetime.now(LOCAL_OFFSET)
        midnight = datetime(now.year, now.month, now.day, tzinfo=LOCAL_OFFSET).timestamp()
    return midnight + float(seconds)


def _include_idle_aircraft(schedule, inventory):
    """CSV contains flights only; retain unused airframes on their real stands."""
    scheduled = {row["aircraft_id"] for row in schedule["aircraft"]}
    for item in inventory:
        if item["aircraft_id"] in scheduled:
            continue
        cabin = flight_schedule.seat_class(item["seats"])
        schedule["aircraft"].append({
            "aircraft_id": item["aircraft_id"], "type_id": cabin["type_id"],
            "seats": item["seats"], "seat_class": cabin["seats"],
            "asset_id": item.get("asset_id") or cabin["asset_id"], "label": cabin["label"],
            "home": item["vertiport"], "stand": item["stand"],
            "first_off_block_s": schedule["window"]["start_s"], "flights": [],
        })
        schedule["vertiports"] = sorted(set(schedule["vertiports"]) | {item["vertiport"]})


class PreparedDay:
    """A day that has been built but is not on the decks (ScenarioSession.prepare)."""

    __slots__ = ("schedule", "engine", "name", "daily_request", "infrastructure_revision", "policy")

    def __init__(self, schedule, engine, name, daily_request, infrastructure_revision, policy):
        self.schedule, self.engine, self.name = schedule, engine, name
        self.daily_request, self.infrastructure_revision, self.policy = daily_request, infrastructure_revision, policy

    def close(self):
        """Give the engine back. Publishing takes the engine, so this is then nothing."""
        engine, self.engine = self.engine, None
        if engine is not None:
            engine.close()


class LinesOf:
    """The whole lines a file has at this moment, as pieces of UTF-8 with a plain line feed at each end of a line."""

    PIECE = 1 << 20

    def __init__(self, path):
        self.path, self.size = path, 0  # of the file, as far as it is handed over
        with open(path, "rb") as file:
            end = file.seek(0, os.SEEK_END)
            while end and not self.size:
                begin = max(0, end - self.PIECE)
                file.seek(begin)
                self.size = begin + file.read(end - begin).rfind(b"\n") + 1
                end = begin
                if self.size == begin:
                    self.size = 0
        # Of what is handed over: a browser shows how far it is.
        self.bytes, before = self.size, b""
        for piece in self._pieces():
            self.bytes -= piece.count(b"\r\n") + (before.endswith(b"\r") and piece.startswith(b"\n"))
            before = piece

    def _pieces(self):
        left = self.size
        with open(self.path, "rb") as file:
            while left and (piece := file.read(min(self.PIECE, left))):
                left -= len(piece)
                yield piece

    def __iter__(self):
        # Byte for byte: a line that a full disk has cut in the middle of a letter must not end the download.
        ends = io.IncrementalNewlineDecoder(codecs.getincrementaldecoder("latin-1")(), translate=True)
        for piece in self._pieces():
            yield ends.decode(piece).encode("latin-1")


class ScenarioRecorder(ReplaceableMethods, _recorders.DayRecorder):
    """What the day leaves behind: operations, developer detail and tracks.

    Written as the day runs rather than at the end, so a day that is stopped
    half way still leaves everything up to that point. Files are opened on the
    first write, so a session nobody plays writes nothing. Operational events
    and developer diagnostics are deliberately written to different files.

    The lines and the thread that writes them are C++ (day_recorder.hpp):
    `track`, `event` and `diagnostic` hand the work over and count it (`rows`,
    `events`), `_wait` returns when everything asked for so far is on the disk.
    Here is what is made when the files are opened and what is read rather than
    replayed at the end.
    """

    def __init__(self, directory, scenario_id, *, workspace=None, policy=None,
                 virtual_date=None, series_id=None, day_index=1, previous_scenario_id=None,
                 timing=None):
        date_text = _virtual_date(virtual_date) if virtual_date is not None else None
        folder = Path(directory) / date_text / scenario_id if date_text else Path(directory) / scenario_id
        super().__init__(str(folder), __name__)
        self._use_methods_of_class()
        if timing is not None:
            self._measure(timing.rows)
        self.timing = timing
        self.virtual_date = date_text
        self.series_id = series_id or scenario_id
        self.day_index = day_index
        self.previous_scenario_id = previous_scenario_id
        self.flight_weather = None
        self.directory = folder
        self.scenario_id = scenario_id
        self.started_at = None
        self._proximity_workspace = Path(workspace) if workspace is not None else Path(directory)
        self._proximity_policy = deepcopy(policy or {})
        self._proximity = None
        self._run_made = False
        self.finalized = False
        self._files, self._taken, self._written = threading.Lock(), 0, 0  # take, write

    def _open(self):
        """The folder and the run, once until `close`; asked for by the thread that writes, before it opens its files."""
        if not self._run_made:
            self.directory.mkdir(parents=True, exist_ok=True)
            self.started_at = time.time()
            (self.directory / "recording.json").write_text(json.dumps({
                "schema_version": SCHEMA_VERSION, "scenario_id": self.scenario_id,
                "virtual_date": self.virtual_date, "series_id": self.series_id,
                "day_index": self.day_index,
                **station.fields(self.flight_weather),
                "previous_scenario_id": self.previous_scenario_id,
            }, ensure_ascii=False, indent=1), encoding="utf-8")
            self._proximity = ProximityRecords(self._proximity_workspace, self.scenario_id,
                self._proximity_policy, virtual_date=self.virtual_date, series_id=self.series_id)
            self._run_made = True
        return self._proximity

    def finish(self, engine, schedule, *, analysis, final=True):
        """The two files that are read rather than replayed: flights and holds."""
        return self.write(self.take(engine, schedule, final=final), analysis)

    def take(self, engine, schedule, *, final=True):
        """What those files say of the engine, while it stands still. `write` needs it no more, and may go on without
        the day's lock: so the files are opened here, where nobody else can begin with the recorder."""
        self.wait_until_open()
        self._taken += 1
        return {"number": self._taken, "final": final, "schedule": schedule, "result": engine.summary(),
                "statistics": engine.psu.statistics(), "holds": engine.psu.holds(),
                "track_rows": self.rows, "events": self.events}

    def write(self, facts, analysis):
        """The files of one `take`. One that somebody has overtaken meanwhile writes nothing: the later files stay."""
        with self._files:
            if facts["number"] > self._written:
                self._written = facts["number"]
                self._write_files(facts, analysis)
        return self.manifest()

    def read(self, name):
        """A file as text, None when there is none. Nobody writes it anew meanwhile."""
        path = self.directory / name
        with self._files:
            if not path.exists():
                return None
            return path.read_text(encoding="utf-8-sig" if path.suffix == ".csv" else "utf-8")

    def lines(self, name):
        """A file of lines piece by piece, as a day leaves hundreds of megabytes of them; None when there is none. It may grow
        meanwhile: what is handed over ends with the last whole line of this moment."""
        path = self.directory / name
        if not path.exists():
            return None
        return LinesOf(path)

    def _put(self, name, text, encoding="utf-8", newline=None):
        """A whole file: beside its name first, so that whoever reads or fetches it meanwhile has the one of before."""
        path = self.directory / name
        temporary = path.with_name(f".{name}.pending")  # one writer at a time: `_files`
        try:
            with open(temporary, "w", encoding=encoding, newline=newline) as handle:
                handle.write(text)
            for wait_s in (.02, .05, .1, .2, None):
                try:
                    temporary.replace(path)
                    break
                except PermissionError:  # Windows, while somebody reads the one of before
                    if wait_s is not None:
                        time.sleep(wait_s)
                        continue
                    # A program that keeps it open and lets others write: into the file itself, as ever.
                    with open(path, "w", encoding=encoding, newline=newline) as handle:
                        handle.write(text)
        finally:
            temporary.unlink(missing_ok=True)

    def _write_files(self, facts, analysis):
        self.flush()
        schedule = facts["schedule"]
        actual = {}
        energy_by_flight, minimum_soc = {}, {}
        for event in analysis['events']:
            row = actual.setdefault(event["flight_id"], {})
            row[event["kind"]] = event
            if isinstance(event.get('energy'), dict):
                energy_by_flight[event['flight_id']] = event['energy']
                minimum_soc[event['flight_id']] = min(minimum_soc.get(event['flight_id'], 100), event['energy']['soc_pct'])
        energy_by_flight.update(analysis.get('energy_current', {}))
        for identifier, energy in energy_by_flight.items():
            minimum_soc[identifier] = min(minimum_soc.get(identifier, 100), energy['soc_pct'])
        buffer = io.StringIO()
        writer = csv.writer(buffer)
        writer.writerow(["flight_plan_id", "aircraft_id", "seats", "origin", "destination",
                         "planned_off_block", "actual_off_block", "off_block_delay_s",
                         "planned_touchdown", "actual_touchdown", "touchdown_delay_s",
                         "hold_seconds", "landing_sequence", "direct_corridor", "status",
                         "energy_used_kwh", "energy_deficit_kwh", "charge_grid_kwh", "battery_min_pct"])
        for flight in schedule["flights"]:
            rows = actual.get(flight["flight_id"], {})
            off = rows.get("off_block")
            touch = rows.get("touchdown")
            request = rows.get("arrival_request", {})
            energy = energy_by_flight.get(flight['flight_id'], {})
            writer.writerow([
                flight["flight_id"], flight["aircraft_id"], flight["seats"],
                flight["origin"], flight["destination"],
                flight_schedule.clock_text(flight["off_block_s"]),
                off["clock"] if off else "", round(off["delay_s"], 1) if off else "",
                flight_schedule.clock_text(flight["touchdown_s"]),
                touch["clock"] if touch else "",
                round(touch["time_s"] - flight["touchdown_s"], 1) if touch and flight["touchdown_s"] else "",
                round(touch.get("hold_s", 0.0), 1) if touch else "",
                request.get("sequence", ""), "yes" if (off or {}).get("direct") else "",
                "flown" if touch else ("started" if off else "not started"),
                energy.get('flight_used_kwh', ''), energy.get('flight_deficit_kwh', ''),
                energy.get('flight_grid_kwh', ''), minimum_soc.get(flight['flight_id'], ''),
            ])
        # csv.writer already ends its rows the way a spreadsheet expects. Writing
        # that through a text file which translates line endings again turns every
        # row into two, so the translation is switched off here rather than the
        # writer being told to produce something no spreadsheet reads.
        self._put("flights.csv", buffer.getvalue(), encoding="utf-8-sig", newline="")
        self._put("holds.json", json.dumps({
            "schema_version": SCHEMA_VERSION, "scenario_id": self.scenario_id,
            "statistics": facts["statistics"], "holds": facts["holds"],
        }, ensure_ascii=False, indent=1))
        self._put("summary.json", json.dumps({
            "schema_version": SCHEMA_VERSION, "scenario_id": self.scenario_id,
            "virtual_date": self.virtual_date, "series_id": self.series_id,
            "day_index": self.day_index, "previous_scenario_id": self.previous_scenario_id,
            **station.fields(self.flight_weather),
            "schedule": flight_schedule.summary(schedule), "result": facts["result"],
            "track_rows": facts["track_rows"], "events": facts["events"],
            "write_errors": self.write_errors,
            "recorded_at": time.time(),
        }, ensure_ascii=False, indent=1))
        self.write_analysis(analysis)
        self.finalized = facts["final"]  # In-flight exports are only checkpoints.

    def write_analysis(self, source):
        try:
            operations_records.write_operations(self.directory, source)
        except operations_records.OperationsSizeLimitError:
            # Keep an earlier checkpoint, but never mistake it for the full day.
            for name in ('operations.json', 'operations.index.json'):
                path = self.directory / name
                if path.exists():
                    try:
                        path.replace(self.directory / f'{path.stem}.checkpoint{path.suffix}')
                    except OSError:
                        # A concurrent reader may hold the file open on Windows.
                        # The error marker also makes readers ignore this stale body.
                        logging.getLogger(__name__).warning('analysis checkpoint could not be renamed: %s', path)
            (self.directory / 'analysis_error.json').write_text(json.dumps({
                'schema_version': SCHEMA_VERSION, 'scenario_id': self.scenario_id,
                'virtual_date': self.virtual_date, 'status': 'size_limit_exceeded',
                'message': '전체 분석 JSON이 크기 제한을 넘었습니다. 원본 이벤트와 편별 CSV를 보존했습니다.',
            }, ensure_ascii=False, indent=1), encoding='utf-8')
            logging.getLogger(__name__).warning('scenario analysis size limit exceeded: %s', self.scenario_id)
        else:
            (self.directory / 'analysis_error.json').unlink(missing_ok=True)

    def manifest(self):
        files = []
        for name in ("recording.json", "tracks.jsonl", "events.jsonl", "diagnostics.jsonl",
                     "flights.csv", "holds.json", "summary.json", "analysis_error.json"):
            path = self.directory / name
            if path.exists():
                files.append({"name": name, "bytes": path.stat().st_size})
        return {"scenario_id": self.scenario_id, "virtual_date": self.virtual_date,
                "series_id": self.series_id, "day_index": self.day_index,
                "previous_scenario_id": self.previous_scenario_id,
                **station.fields(self.flight_weather),
                "files": files, "rows": self.rows, "write_errors": self.write_errors,
                "proximity": None if self._proximity is None else {
                    "run_id": self._proximity.logger.run_id,
                    "path": (self._proximity.directory/'proximity.json').relative_to(self._proximity_workspace).as_posix(),
                    "continuous_minimum_guaranteed": False}}

    def give_up_writes(self):
        """What was taken and is not written yet stays unwritten. Waits for a write that is under way."""
        with self._files:
            self._written = self._taken

    def close(self):
        self.give_up_writes()
        self._stop_writing()
        if self._proximity is not None:
            self._proximity.close()
        self._run_made = False


class HeartbeatTiming:
    """Where the heartbeats' wall time went, a second at a time.

    Only with AERODT_HEARTBEAT_TIMING=1. Rows of [count, total ms, max ms] are
    added from whichever thread did the work and handed to the run log once a
    second, then started again. Nothing here is read back by the day, so the
    day runs the same with it on or off. The collector's own passes are noted
    without taking a lock: a pass can start inside `add` on the same thread.
    """

    def __init__(self, clock=time.perf_counter):
        self.clock = clock
        self.rows = _recorders.HeartbeatRows()  # any thread adds, those of C++ as well
        self.add, self.note = self.rows.add, self.rows.note
        self._since = clock()
        # Read only by take(), once a second while the dashboard's heartbeat runs; without it
        # (a tool, a test) the oldest passes are dropped rather than kept for ever.
        self._collections = deque(maxlen=4096)
        self._collecting = {}
        gc.callbacks.append(self._collector)

    def lap(self, name, began):
        """Add the time since `began` and answer now, for the next lap."""
        now = self.clock()
        self.add(name, now - began)
        return now

    def serialized(self, lock, name, method, owner, args, kwargs):
        """`_serialized` with the wait for the day's lock and the hold measured.

        A call made while this thread already holds the lock waited for
        nothing and is part of its caller's hold, so it is not counted again.
        """
        if lock._is_owned():
            with lock:
                return method(owner, *args, **kwargs)
        began = self.clock()
        with lock:
            locked = self.clock()
            try:
                return method(owner, *args, **kwargs)
            finally:
                self.add(f"lock.{name}.wait", locked - began)
                self.add(f"lock.{name}.hold", self.clock() - locked)

    def take(self):
        """The rows since the last take, and a fresh start."""
        now = self.clock()
        collections, self._collections = self._collections, deque(maxlen=4096)
        for generation, seconds in collections:
            self.add(f"gc.generation{generation}", seconds)
        since, self._since = self._since, now
        return {"seconds": round(now - since, 3), "notes": self.rows.notes(),
                "rows": {name: [count, round(total, 3), round(longest, 3)]
                         for name, (count, total, longest) in self.rows.take().items()}}

    def _collector(self, phase, info):
        key = (threading.get_ident(), info.get("generation"))
        if phase == "start":
            self._collecting[key] = self.clock()
            return
        began = self._collecting.pop(key, None)
        if began is not None:
            self._collections.append((info.get("generation"), self.clock() - began))

    def close(self):
        if self._collector in gc.callbacks:
            gc.callbacks.remove(self._collector)


def _serialized(method):
    @wraps(method)
    def read(self, *args, **kwargs):
        timing = self.timing
        if timing is not None:
            return timing.serialized(self._lock, method.__name__, method, self, args, kwargs)
        with self._lock:
            return method(self, *args, **kwargs)
    return read


class _Part:
    """A part of the day in C++ whose every question takes the day's lock: the thread that flies changes it."""

    def __init__(self, session, part):
        self.__dict__.update(_session=session, _name=part)

    def __getattr__(self, name):
        session = self._session
        with session._lock:
            value = getattr(getattr(session, self._name), name)
        if not callable(value):
            return value

        def ask(*given, **named):
            with session._lock:
                return getattr(getattr(session, self._name), name)(*given, **named)
        return ask


class ScenarioSession(ReplaceableMethods, _days.PlayedDay, ScenarioObservation):
    """One loaded day, and the clock the operator drives it with.

    The day and its clock are C++ (played_day.hpp): `tick`, the pace, what is
    recorded, the frame of a heartbeat and the numbers of a status. `engine`,
    `recorder`, `state`, `speed`, `requested_speed`, `control_open`,
    `manual_aircraft`, `_rollover_pending` and `_status_version` are its
    properties: read at any time, set with the day's lock. Here are the
    commands, the leases and the texts, and what the day asks for on its way:
    `_collect_garbage_quietly` and `_day_over`.
    """

    # HeartbeatTiming with AERODT_HEARTBEAT_TIMING=1, otherwise None.
    timing = None
    # Told of every collector pass the tick runs (a dict: pass, ms, reason, ...).
    on_collect = None
    # Whether a due full pass has been put off (GC_FULL_DEFER_*).
    _gc_deferred = False
    # What of a status only a command changes, as status() last wrote it: (version, texts).
    # `_status_version` goes up under the lock on entry to every change a
    # status reader must not miss.
    _status_texts = None

    def __init__(self, *, vertiports, network, elevation=None, directory=None, now=time.time,
                 pilots_factory=None, provisional_names=(), profile=None, policy=None, log_workspace=None,
                 custody=None, obstacles_for=None, manage_process_gc=True):
        super().__init__(SPEEDS)
        self._use_methods_of_class()
        # freeze/unfreeze apply to the whole interpreter. A tab must never
        # freeze another simulation's engine or prevent its reclamation.
        self._manage_process_gc = manage_process_gc
        # The speeds every flight of a loaded day is built to, read when the day
        # is loaded so it does not change speed halfway through.
        self._profile = profile
        self._obstacles_for = obstacles_for
        # The decision charts' numbers, read the same way and for the same
        # reason: a day is one rehearsal of one set of rules. Saving a change
        # while a day is playing takes effect when it is loaded again, which is
        # the honest behaviour - half a day flown under each rule answers
        # nothing.
        self._policy = policy
        self._provisional_names = provisional_names
        self._pilots_factory = pilots_factory
        self._vertiports, self._network, self._elevation = vertiports, network, elevation
        self._directory = Path(directory) if directory else None
        self._log_workspace = log_workspace
        self._now = now
        # The browser's short control lease is distinct from the day's custody
        # of the simulation. Losing a tab must not end or restart that day.
        self._console_owner = None
        self._console_until = 0.0
        if os.environ.get("AERODT_HEARTBEAT_TIMING") == "1":
            self.timing = HeartbeatTiming()
            self._measure(self.timing.rows)
        self._gc_sweep_at = self._gc_full_at = time.monotonic()
        self.schedule = None
        self._day_date = None
        self._series_id = None
        self._day_index = 0
        self.name = ""
        self.scenario_id = ""
        self.loaded_at = None
        # The speed to put back when the person who flies gives the aircraft back.
        self.manual_previous_speed = None
        # One globe, one clock, one fleet: the day and a single flight cannot
        # both be driving them. Without one of these the twin is this session's
        # alone, which is what the tests do.
        self.custody = custody or twin_custody.TwinCustody()
        # What a cockpit has posted, and what it is told back: live faces of
        # the mailbox in C++ (pilot_mailbox.hpp), one object each for good.
        self._manual_poses = self._mailbox.poses      # aircraft_id -> pose; newest wins, drained by the tick
        self._manual_watch = self._mailbox.watched    # aircraft_id with a cockpit currently flying it
        self._manual_advice = self._mailbox.advice    # aircraft_id -> the last advisory the tick computed
        self._daily_request = None
        self._rollover_error = ""
        self._transition_generation = 0

    @classmethod
    def bare(cls, **fields):
        """A session without a plan, for tests that put a small engine of their own into it."""
        session = cls(vertiports=lambda: (), network=lambda: None, manage_process_gc=False)
        for name, value in fields.items():
            setattr(session, name, value)
        return session

    @property
    def _day_date(self):
        return self.__dict__.get('_date')

    @_day_date.setter
    def _day_date(self, date_text):
        """The day of the engine that is on, or will be: the instant it begins goes with it."""
        self.__dict__['_date'] = date_text
        self._set_midnight(_midnight_of(date_text), date_text)

    @property
    def playback(self):
        """How fast this computer can play the day (playback_capacity.py)."""
        return _Part(self, '_pace')

    @property
    def _operations_history(self):
        return _Part(self, '_history')

    @_operations_history.setter
    def _operations_history(self, history):
        self._history = history

    def _make_pilots(self, policy):
        """Build the pilots, telling them the rules if they want to be told.

        A factory that takes nothing is a factory that flies the numbers it was
        compiled with, which is a fair thing to want and what every caller
        wanted until the charts existed. Asking rather than assuming keeps
        those callers working."""
        if self._pilots_factory is None:
            return None
        try:
            wants_policy = bool(inspect.signature(self._pilots_factory).parameters)
        except (TypeError, ValueError):
            wants_policy = False
        return self._pilots_factory(policy) if wants_policy else self._pilots_factory()

    def close(self, *, release_day=False):
        """Retain a closed day for inspection unless the workspace is going away."""
        self.stop_flying()
        timing = getattr(self, 'timing', None)
        if timing is not None:
            timing.close()
        with self._lock:
            self._transition_generation += 1
            self._status_version += 1
            self._rollover_pending = False
            if self.engine:
                self.engine.close()
            self._close_recorder()
            if release_day:
                if self.control_open:
                    self.custody.clear(twin_custody.DAY)
                self._discard_day()
            self.state = PAUSED if self.engine else IDLE

    # ---- loading -----------------------------------------------------------
    def _require_plan_replaceable(self):
        """Reject a new day while another operator is using this shared one.

        Call under ``_lock`` both before the expensive build and at publish:
        another client may open or play the current day during preparation.
        """
        if self.control_open or self.state in (PLAYING, PAUSED) or self._rollover_pending:
            raise PermissionError("공유 시뮬레이션이 운항 중입니다. 운항을 종료한 뒤 비행계획을 다시 불러오세요.")

    def load(self, text, *, name="", on_progress=None, daily_request=None, verify_review=None):
        """Read a flight-plan file and set the day out on the decks."""
        prepared = self.prepare(text, name=name, on_progress=on_progress,
                                daily_request=daily_request, verify_review=verify_review)
        try:
            return self.publish(prepared, on_progress=on_progress, verify_review=verify_review)
        except Exception:
            prepared.close()
            raise

    def prepare(self, text, *, name="", on_progress=None, daily_request=None, verify_review=None):
        """Read a flight-plan file and build its day, without touching the day on the decks.

        This is the long part of loading (the routes over the terrain, each
        aircraft's first leg), so a schedule can be made ready while the
        operator is still reading it. `publish` then swaps it in at once.
        The caller owns what this returns until it is published, and closes it
        if it never is.
        """
        if on_progress:on_progress("initialize", 0, 1)
        with self._lock:
            self._require_plan_replaceable()
            if verify_review:
                verify_review()
            infrastructure_revision = getattr(self, "_infrastructure_revision", 0)
            records = list(self._vertiports())
        schedule = flight_schedule.read_schedule(text, vertiports=records, name=name)
        schedule["date"] = _virtual_date(schedule.get("date"))
        if daily_request is not None:
            from solutions.aam.integrated_operations.mission.plan_generation import _fleet_rows
            stands = {record["id"]: [gate["id"] for gate in
                      (record.get("layout") or {}).get("gates") or ()] for record in records}
            layouts = {record["id"]: record.get("layout") or {} for record in records}
            _include_idle_aircraft(schedule, _fleet_rows(daily_request, stands, layouts))
        policy = self.policy_now()
        schedule = needed_charge.state_needed_charge(rotation_parking.fit_parking(schedule, records), records, self._network(),
                                                     self._survey(policy))
        operating_system()  # the recording names it when the day begins, and the day would stand still for the answer
        operators = VertiportOperators(records)
        engine = ScenarioEngine(schedule, vertiports=records, network=self._network(),
                                obstacles=self._obstacles_for(records) if self._obstacles_for else None,
                                elevation=self._elevation, profile=self._profile, policy=policy,
                                pilots=self._make_pilots(policy),
                                provisional_names=self._provisional_names,
                                ground_control=VertiportGroundControl(), on_prepare=on_progress,
                                vertiport_operators=operators)
        return PreparedDay(engine.schedule, engine, name, daily_request, infrastructure_revision, policy)

    def _survey(self, policy):
        """What looks at the roofs around the pads, for a plan that is made or read here. None: nobody knows the buildings."""
        if not self._obstacles_for:
            return None
        from solutions.aam.integrated_operations.mission.turnaround_planning import PlanningSurvey
        return lambda ports: PlanningSurvey(
            ports, self._elevation, self._obstacles_for(ports), (policy or {}).get("pilot", {}))

    def policy_now(self):
        """The decision rules a day built at this moment would fly."""
        return self._policy() if callable(self._policy) else self._policy

    def publish(self, prepared, *, on_progress=None, verify_review=None):
        """Put a day `prepare` built on the decks. Quick: nothing is computed here.

        A refusal (another operator is flying the shared day, or the review is
        out of date) leaves the prepared day as it was, so it can be published
        later or closed by whoever holds it.
        """
        if prepared.engine is None:
            raise ValueError("준비한 운항일이 이미 적용되었거나 폐기되었습니다")
        if on_progress:on_progress("publish", 0, 1)
        with self._lock:
            self._require_plan_replaceable()
            if verify_review:
                verify_review()
            self._transition_generation += 1
            self._status_version += 1
            self._rollover_pending = False
            self._rollover_error = ""
            self._close_recorder()
            if self.engine is not None:
                self.engine.close()
            # The day before is put away: only now is the prepared one taken from whoever holds it.
            schedule, engine, name = prepared.schedule, prepared.engine, prepared.name
            daily_request, infrastructure_revision = prepared.daily_request, prepared.infrastructure_revision
            prepared.engine = None
            self._daily_request = deepcopy(daily_request) if daily_request is not None else None
            self.schedule, self.engine = schedule, engine
            self._day_date = schedule["date"]
            self._infrastructure_dirty = infrastructure_revision != getattr(self, "_infrastructure_revision", 0)
            self._begin()
            self._reset_prediction_history()
            self.name = name or schedule.get("name") or "비행계획"
            self.scenario_id = f"{schedule['schedule_id']}-{uuid.uuid4().hex[:6]}"
            self._series_id = self.scenario_id
            self._day_index = 1
            self.state, self.speed = READY, DEFAULT_SPEED
            self.requested_speed = DEFAULT_SPEED
            self.control_open = False
            self._console_owner = None
            self.manual_aircraft, self.manual_previous_speed = None, None
            self.loaded_at = self._now()
            self.recorder = ScenarioRecorder(self._directory, self.scenario_id,
                workspace=self._log_workspace, policy=plain(self.engine.policy),
                virtual_date=self._day_date, series_id=self._series_id,
                day_index=self._day_index, timing=self.timing) if self._directory else None
        self._freeze_day()
        return self.description()

    # The collector's oldest-generation pass stops every thread of Python, not
    # the day, while it walks every tracked object of the process: about 50 ms
    # for the 120,000 of the server, of which a loaded day is only some 7,000
    # (107 aircraft, 2026-12-25; it was 200-290 ms while the day was Python).
    # That is still a missed picture, so what is alive once a day is loaded is
    # moved to the collector's permanent generation and never walked again.
    def _freeze_day(self):
        if not self._manage_process_gc:
            return
        gc.unfreeze()
        gc.collect()
        gc.freeze()
        self._gc_sweep_at = self._gc_full_at = time.monotonic()
        self._gc_deferred = False

    # What the server keeps as it runs piles up behind the freeze, and every
    # pass would walk all of it. So the pile is swept every GC_SWEEP_S and what
    # survived is frozen, which keeps each pass to a few milliseconds, and every
    # GC_FULL_S everything is thawed and collected once, so nothing that died
    # frozen stays. Only when garbage is collected changes; nothing the day
    # computes does.
    def _collect_garbage_quietly(self):
        # An idle host has no loaded day to maintain. A process-wide sweep
        # from its heartbeat would pause all independently running tabs.
        if self.engine is None or not self._manage_process_gc:
            return
        now = time.monotonic()
        reason = self._full_pass_reason(now) if now - self._gc_full_at >= GC_FULL_S else None
        if reason is not None:
            began = time.perf_counter()
            self._gc_full_at = self._gc_sweep_at = now
            gc.unfreeze()
            found = gc.collect()
            gc.freeze()
            self._gc_deferred = False
            self._collected("full", reason, began, found)
        elif now - self._gc_sweep_at >= GC_SWEEP_S:
            began = time.perf_counter()
            self._gc_sweep_at = now
            found = gc.collect()
            gc.freeze()
            self._collected("sweep", None, began, found)

    def _full_pass_reason(self, now):
        """Why a due full pass runs now, or None while it waits (GC_FULL_DEFER_*)."""
        if self.state != PLAYING or self.speed < GC_FULL_DEFER_SPEED:
            return "deferred" if self._gc_deferred else "due"
        if now - self._gc_full_at >= GC_FULL_DEFER_LIMIT_S:
            return "limit"
        self._gc_deferred = True
        return None

    def _collected(self, kind, reason, began, found):
        """Say how long a pass stopped the process: run log, timing and logger."""
        seconds = time.perf_counter() - began
        record = {"pass": kind, "ms": round(seconds * 1000, 1), "reason": reason, "unreachable": found,
                  "state": self.state, "speed": self.speed}
        if self.timing is not None:
            self.timing.add(f"gc.{kind}_pass", seconds)
        logging.getLogger(__name__).info("collector %s pass %.1f ms (%s)", kind, seconds * 1000, reason or "sweep")
        if self.on_collect is not None:
            try:
                self.on_collect(record)
            except Exception:  # noqa: BLE001 - a report that cannot be written must not stop the day
                logging.getLogger(__name__).exception("collector pass report failed")

    def _thaw_day(self):
        if not self._manage_process_gc:
            return
        gc.unfreeze()
        gc.collect()

    def clear(self, *, console=None, expected=None):
        with self._lock:
            if console is not None:
                if self.control_open or not expected or expected != self.scenario_id or self._console_owner != console:
                    raise PermissionError("계획이 변경됐거나 사용 중입니다. 현재 운용을 확인하세요.")
            elif self._console_owner is not None:
                raise PermissionError("제어창에서 운용을 종료한 뒤 계획을 내리세요.")
            self._console_owner = None
            if self.control_open:
                self.custody.clear(twin_custody.DAY)
            self._transition_generation += 1
            self._status_version += 1
            self._rollover_pending = False
            self._daily_request = None
            self._close_recorder()
            if self.engine is not None:
                self.engine.close()
            self._discard_day()
        self._thaw_day()
        return self.description()

    def _discard_day(self):
        # Only after pilots, analysis and recording are finished. A closed
        # web app can live longer than its day through request callbacks.
        self.schedule = self.engine = None
        self._operations_history = None
        self._day_date = self._series_id = self._daily_request = None
        self._day_index = 0
        self._console_owner = None
        self._forget_manual()
        self._reset_prediction_history()
        self.state, self.control_open = IDLE, False
        self.scenario_id, self.name = "", ""

    def _close_recorder(self):
        """Lets go of the recording. An error of the disk loses what could not be written, and never holds the day back:
        it can be put away, replaced and followed all the same."""
        recorder = self.recorder
        if recorder is None:
            return
        try:
            try:
                if self.engine is not None and self.engine.events and not recorder.finalized:
                    snapshot = self.analysis_input()
                    snapshot['meta']['state'] = 'finished'
                    recorder.give_up_writes()  # an export that is still at it would write its older analysis over this one
                    recorder.write_analysis(snapshot)
            finally:
                self.recorder = None
                recorder.close()
        except Exception:
            logging.getLogger(__name__).exception("the recording of %s could not be finished", recorder.scenario_id)

    @_serialized
    def analysis_cache_key(self):
        # Wall-clock TTL owns freshness; simulation speed must not defeat sharing.
        return (self.scenario_id, self.state, self._day_number, getattr(self, '_analysis_epoch', 0))

    @_serialized
    def analysis_stamp(self):
        return (self.scenario_id, self.state, int(self.engine.time_s // 5) if self.engine else None)

    def analysis_input(self):
        """The document of the day at this moment, for whoever evaluates it: his own copy."""
        return self._analysis_of(self._take_day())

    @staticmethod
    def _analysis_of(taken):
        # A line of the day's history is never edited (OperationsHistory), so
        # what was taken under the lock is copied after it has been let go:
        # that is most of the work, about 0.1 s by mid-morning.
        from solutions.aam.integrated_operations.mission.operations_analysis import _own_event
        if taken is None:
            return None
        source = taken.document()
        source['events'] = [_own_event(event) for event in taken.events()]
        return source

    # ---- the clock ---------------------------------------------------------
    def console_command(self, console, action, *, expected=None, speed=None, previous=None,
                        flight_weather=None):
        """Validate the tab and target under the same lock as the operation."""
        with self._lock:
            if expected is not None and expected != self.scenario_id:
                raise PermissionError("다른 비행계획으로 변경되었습니다. 현재 계획을 다시 확인하세요.")
            if console is None:
                if self._console_owner is not None or action in ("release_control", "renew_control"):
                    raise PermissionError("운용 중인 제어창에서 조작하세요.")
            elif action == "open_control":
                reloading = bool(expected and previous and self._console_owner == previous)
                if self.control_open and self._console_owner != console and not reloading and self._now() < self._console_until:
                    raise PermissionError("다른 창에서 운용 중입니다. 해당 창이 닫혔다면 30초 후 다시 연결하세요.")
                if speed is not None:
                    raise ValueError("제어창 연결 후 배속을 설정하세요.")
                if not self.control_open:
                    self.open_control()
                self._console_owner = console
                self._console_until = self._now() + 30
                return self.status()
            elif not self.control_open or self._console_owner != console:
                raise PermissionError("제어권이 변경됐습니다. 운용 화면을 다시 연결하세요.")
            elif action == "release_control":
                self._console_owner = ""
                self._console_until = 0.0
                return self.status()
            else:
                self._console_until = self._now() + 30
                if action == "renew_control":
                    return self.status()
            if flight_weather is not None and action != "play":
                raise ValueError("flight_weather: 운용 시작 시에만 기상을 지정할 수 있습니다.")
            if speed is not None:
                self.set_speed(speed)
            if action:
                # The route accepts only the published set of commands.
                if action not in ("open_control", "close_control", "play", "pause", "stop", "reset"):
                    raise ValueError("지원되지 않는 운용 명령입니다.")
                if action == "play" and flight_weather is not None:
                    self.play(flight_weather=flight_weather)
                else:
                    getattr(self, action)()
            return self.status()

    def open_control(self):
        """Hand the twin over to the day without starting it.

        This is the switch the operator throws when the control panel opens: the
        clock moves to the scheduled date, the live traffic outside the window
        stops being drawn, and the day's aircraft appear on their stands. The
        day is not running yet — nothing moves until play.
        """
        with self._lock:
            self._status_version += 1
            if self.engine is None:
                raise ValueError("비행계획을 먼저 불러오세요")
            if self.state == FINISHED:
                self.reset()
                # reset() answered with its own status, and this change goes on:
                # status_now() must not hand that half-way answer out meanwhile.
                self._status_version += 1
            if not self.control_open:
                # Raises by name when a single flight has it, so the operator is
                # told what to end rather than left with a day that will not open.
                self.custody.take(twin_custody.DAY)
            self.control_open = True
        return self.status()

    def close_control(self):
        """Closing the console ends simulation, releases native pilots and hides entities."""
        with self._lock:
            self._status_version += 1
            try:
                self.stop()
            finally:  # files that cannot be written are told to whoever closes, but the console is closed
                # stop() answered with its own status, and this change goes on (see open_control).
                self._status_version += 1
                if self.engine:
                    self.engine.close()
                self.control_open = False
                self.manual_aircraft, self.manual_previous_speed = None, None
                self._forget_anchor()
                self.custody.clear(twin_custody.DAY)
        return self.status()

    @staticmethod
    def _bind_weather(engine, sample):
        bind = getattr(engine.pilots, "set_departure_weather", None)
        if not bind:
            if sample is not None:
                raise ValueError("flight_weather: 기상 모사에는 네이티브 비행 엔진이 필요합니다.")
            return
        bind(sample, (aircraft.asset_id for aircraft in engine.aircraft.values()))

    def play(self, *, flight_weather=None):
        with self._lock:
            self._status_version += 1
            if getattr(self, "_infrastructure_dirty", False):
                raise ValueError("버티포트 설정이 변경되었습니다. 비행계획을 다시 불러와 경로를 생성해 주세요.")
            if self.engine is None:
                raise ValueError("비행계획을 먼저 불러오세요")
            if self.state == FINISHED:
                return self.status()
            if any(a.failed for a in self.engine.aircraft.values()):
                raise ValueError("물리 비행 오류가 있습니다. 초기화 후 다시 실행하세요")
            if flight_weather is not None:
                sample = station.normalize(flight_weather)
                if self.state == READY:
                    self._bind_weather(self.engine, sample)
                    self.schedule["flight_weather"] = sample
                    if self.recorder is not None:
                        self.recorder.flight_weather = station.normalize(sample)
                elif self.schedule.get("flight_weather") != sample:
                    raise ValueError("flight_weather: 초기화 후 기상을 바꿀 수 있습니다.")
            self._anchor(self.engine.time_s)
            self.state = PLAYING
            self.control_open = True
        return self.status()

    def pause(self):
        with self._lock:
            self._status_version += 1
            if self.state == PLAYING:
                try:
                    if not self.engine.pilots:
                        self.tick()
                except Exception:
                    if self.state == PLAYING:  # files that cannot be opened: it stands all the same
                        self.state = PAUSED
                    raise
                self.state = PAUSED
        return self.status()

    def stop(self):
        """End the day here and write what it produced."""
        with self._lock:
            self._transition_generation += 1
            self._status_version += 1
            self._rollover_pending = False
            if self.engine is None:
                return self.status()
            try:
                if self.state == PLAYING and not self.engine.pilots:
                    self.tick()
            finally:  # a last step that cannot be recorded does not leave a day that plays on
                self.state = FINISHED
                self._forget_anchor()
            if self.recorder is not None and not self.recorder.finalized:
                self.recorder.finish(self.engine, self.schedule, analysis=self.analysis_input())
        return self.status()

    def reset(self):
        """Back to the start of the day, with the sequence forgotten too."""
        with self._lock:
            self._transition_generation += 1
            self._status_version += 1
            self._rollover_pending = False
            self._rollover_error = ""
            if self.engine is None:
                return self.status()
            self._close_recorder()
            self.engine.reset()
            if self.schedule.pop("flight_weather", None) is not None:
                self._bind_weather(self.engine, None)
            self._analysis_epoch = getattr(self, "_analysis_epoch", 0) + 1
            self._begin()
            self._reset_prediction_history()
            self.state = READY
            self.speed = self.requested_speed = DEFAULT_SPEED
            self.scenario_id = f"{self.schedule['schedule_id']}-{uuid.uuid4().hex[:6]}"
            self._series_id = self.scenario_id
            self._day_index = 1
            if self._directory:
                self.recorder = ScenarioRecorder(self._directory, self.scenario_id,
                    workspace=self._log_workspace, policy=plain(self.engine.policy),
                    virtual_date=self._day_date, series_id=self._series_id,
                    day_index=self._day_index, timing=self.timing)
        return self.status()

    def set_speed(self, speed):
        speed = int(speed)
        if speed not in SPEEDS:
            raise ValueError(f"배속: {', '.join(str(item) for item in SPEEDS)} 중에서 고르세요")
        with self._lock:
            self._status_version += 1
            if self.state == PLAYING and not self.engine.pilots:
                # Re-anchor first, or the time already flown is re-flown at the
                # new speed and the day jumps.
                self.tick()
            self.requested_speed = speed
            self.speed = self._playable(speed)
            if self.state == PLAYING:
                self._anchor(self.engine.time_s)
        return self.status()

    def _playable(self, speed):
        """`speed`, or the fastest level this computer keeps up when that is slower."""
        ceiling = self.playback.ceiling(self._now())
        return speed if ceiling is None else min(speed, ceiling)

    def _day_over(self):
        """The end of the day, asked for by the tick that reached it: its files, and the next day of a daily plan."""
        # While a command is under way it answers with its own status.
        answers = self._numbers() is not None
        daily = self._daily_request and not any(a.failed for a in self.engine.aircraft.values())
        if self.recorder is not None and not self.recorder.finalized:
            try:
                self.recorder.finish(self.engine, self.schedule, analysis=self.analysis_input())
            except Exception:
                if not daily:
                    raise  # nothing follows: whoever stops the day tries again
                logging.getLogger(__name__).exception("the files of %s could not be written; the next day begins without them",
                                                      self.scenario_id)
        if daily:
            self.state = PLAYING
            try:
                self._start_next_day()
            except Exception as error:
                logging.getLogger(__name__).exception("next operating day could not start")
                self._rollover_pending = False
                self._rollover_error = str(error) or error.__class__.__name__
                self.state = FINISHED
        if answers:
            self.status()

    def _start_next_day(self):
        """Plan the next operating day off-thread from the actual parked fleet."""
        from solutions.aam.integrated_operations.mission.plan_generation import generate

        current = self.engine
        mixed = self._daily_request.get("fleet_policy") == "aam_mix"
        inventory = tuple({"aircraft_id": aircraft.aircraft_id,
                           **({"asset_id": aircraft.asset_id} if mixed else {}),
                           "vertiport": aircraft.vertiport, "stand": aircraft.stand,
                           "seats": aircraft.seats, "soc_pct": aircraft.battery_pct}
                          for aircraft in current.aircraft.values())
        if any(not item["vertiport"] or not item["stand"] for item in inventory):
            self.state = FINISHED
            self._rollover_error = "기체의 최종 게이트가 확인되지 않아 다음 날 계획을 만들지 않았습니다"
            return
        request = deepcopy(self._daily_request)
        try:
            base = datetime.strptime(self._day_date, "%Y-%m-%d").date()
        except ValueError:
            base = datetime.now(LOCAL_OFFSET).date()
        next_date = base + timedelta(days=1)
        old_epoch = epoch_of(self._day_date, current.time_s)
        while epoch_of(next_date.isoformat(), request["start_minutes"] * 60) <= old_epoch:
            next_date += timedelta(days=1)
        request["scenario_date"] = next_date.isoformat()
        self._rollover_pending = True
        self._rollover_error = ""
        self._transition_generation += 1
        self._status_version += 1
        generation = self._transition_generation
        weather = station.normalize(self.schedule.get("flight_weather"))
        current.close()

        def prepare():
            new_engine = None
            try:
                policy = self._policy() if callable(self._policy) else self._policy
                survey = self._survey(policy)
                options = {"survey_factory": survey} if survey else {}
                built = generate(request, vertiports=self._vertiports, network=self._network,
                                 profile=self._profile() if callable(self._profile) else self._profile,
                                 fleet_override=inventory, **options)
                if "answer" in built and not built["answer"]["flights"]:
                    raise ValueError("실제 기체 위치와 잔량에서 다음 날 배정 가능한 편이 없습니다")
                records = self._vertiports()
                schedule = flight_schedule.read_schedule(built["csv"], vertiports=records)
                # Carry-over charging starts at opening. The first booked
                # off-block can be later precisely because the fleet is charging.
                window = schedule["window"]
                start = min(window["start_s"], request["start_minutes"] * 60)
                window.update(start_s=start, start=flight_schedule.clock_text(start),
                              seconds=window["end_s"] - start)
                _include_idle_aircraft(schedule, inventory)
                schedule = rotation_parking.fit_parking(schedule, records)
                new_engine = ScenarioEngine(schedule, vertiports=records,
                    obstacles=self._obstacles_for(records) if self._obstacles_for else None,
                    network=self._network(), elevation=self._elevation, profile=self._profile,
                    policy=policy, pilots=self._make_pilots(policy),
                    provisional_names=self._provisional_names,
                    ground_control=VertiportGroundControl(),
                    vertiport_operators=VertiportOperators(records),
                    initial_soc={item["aircraft_id"]: item["soc_pct"] for item in inventory})
                schedule = new_engine.schedule
                if weather is not None:
                    self._bind_weather(new_engine, weather)
                    schedule["flight_weather"] = weather
                placed = {item["aircraft_id"]: item for item in new_engine.initial_state["placements"]}
                if (set(placed) != {item["aircraft_id"] for item in inventory}
                        or any((placed[item["aircraft_id"]]["vertiport_id"],
                                placed[item["aircraft_id"]]["stand_id"])
                               != (item["vertiport"], item["stand"]) for item in inventory)):
                    raise ValueError("다음 날 계획이 실제 기체 위치 또는 게이트를 보존하지 못했습니다")
                with self._lock:
                    if generation != self._transition_generation or not self._rollover_pending:
                        return
                    self._status_version += 1
                    self._close_recorder()
                    previous_scenario_id = self.scenario_id
                    self.schedule, self.engine = schedule, new_engine
                    self._day_date = schedule["date"]
                    self._day_index += 1
                    self._begin()
                    self._reset_prediction_history()
                    self.scenario_id = f"{schedule['schedule_id']}-{uuid.uuid4().hex[:6]}"
                    self.recorder = ScenarioRecorder(self._directory, self.scenario_id,
                        workspace=self._log_workspace, policy=plain(new_engine.policy),
                        virtual_date=self._day_date, series_id=self._series_id,
                        day_index=self._day_index,
                        previous_scenario_id=previous_scenario_id,
                        timing=self.timing) if self._directory else None
                    if self.recorder is not None:
                        self.recorder.flight_weather = station.normalize(weather)
                    self._rollover_pending = False
                    if self.state == PLAYING:
                        self._anchor(new_engine.time_s)
                    new_engine = None
                    self.status()
                    self._freeze_day()
            except Exception as error:
                logging.getLogger(__name__).exception("next operating day planning failed")
                with self._lock:
                    if generation == self._transition_generation and self._rollover_pending:
                        self._status_version += 1
                        self._rollover_pending = False
                        self._rollover_error = str(error) or error.__class__.__name__
                        self.state = FINISHED
                        self.status()
            finally:
                if new_engine is not None:
                    new_engine.close()

        threading.Thread(target=prepare, name="next-day-planning", daemon=True).start()

    @property
    def stationary_view(self):
        """Hint for an unattended tab. A paused schedule may still have a live pilot."""
        return (self.showing and self.state in (READY, PAUSED, FINISHED)
                and not self._rollover_pending and not self.manual_aircraft
                and not self._manual_watch and not self._manual_poses)

    @property
    def collection_due(self):
        """NO LOCK. Whether a day that flies itself has a collector pass waiting (`collect_garbage`)."""
        if self.engine is None or not self._manage_process_gc:
            return False
        # A full pass that was put off runs as soon as the day pauses or slows down.
        waited_for = self._gc_deferred and (self.state != PLAYING or self.speed < GC_FULL_DEFER_SPEED)
        return waited_for or time.monotonic() - self._gc_sweep_at >= GC_SWEEP_S

    def collect_garbage(self):
        """NO LOCK. What a tick does on its way, for a day that flies itself: its thread never calls the collector,
        and does not wait for it either."""
        self._collect_garbage_quietly()

    def advance_view(self):
        """One bounded physical slice and its consistent read-only wire view.

        Called on a worker, never the ASGI loop. Controls need wait for at most
        this slice, not twelve simulated seconds of every aircraft.
        """
        epoch, entities, rate, notes = self._advance()
        for note in notes:
            logging.getLogger(__name__).warning(note)
        texts = self._status_texts
        if texts is None or texts[0] != self._status_version:
            self.status()  # a change that was not answered with one
        return epoch, () if entities is None else entities, rate

    # ---- what the twin sees ------------------------------------------------
    @property
    def showing(self):
        """Whether the twin is on this day rather than on the live clock.

        It is opening the console that decides this, not playing: an operator
        who has opened it is looking at the scheduled morning with 84 aircraft
        standing on their decks, and that is already the day rather than now.
        """
        return self.engine is not None and self.control_open

    @_serialized
    def epoch_time(self):
        """The real instant the day is currently at, for everything else in the
        sky. None when no day is loaded, so the caller keeps the wall clock."""
        if not self.showing:
            return None
        return epoch_of(self._day_date, self.engine.time_s)

    @_serialized
    def entities(self):
        """The day's aircraft as twin entities, in the shape the live wire uses."""
        if not self.showing:
            return ()
        moment = self.epoch_time() or self._now()
        return self._entities_from(self.engine.states(), moment)

    def _entities_from(self, states, moment):
        """The fleet states the engine has just given as finished wire entities; the states are only read."""
        return _frames.frame_of(self.engine.time_s, moment, states, self.engine)

    def _entity(self, state, moment):
        return _frames.entity_of(state, moment, self.engine)

    # What a forecast is given: C++, include/aerodt/solutions/aam/mission/prediction_samples.hpp. `prediction_input(entity_id)`
    # is the (entity, intent) of this moment.
    def learned_prediction_input(self, entity_id):
        """The same with the evenly spaced past a learned model looks back on. The flight is sampled for a minute from now on."""
        return self._learned_prediction_input(entity_id, self.scenario_id)

    def prediction_context_matches(self, captured):
        """Whether an answer worked out from `captured` still belongs to this day, this flight and this instruction."""
        return self._prediction_still_holds(captured, self.scenario_id)

    # ---- what the panel reads ----------------------------------------------
    @_serialized
    def description(self):
        if self.schedule is None:
            return {"schema_version": SCHEMA_VERSION, "state": IDLE, "loaded": False,
                    "speeds": list(SPEEDS)}
        return {
            "schema_version": SCHEMA_VERSION, "state": self.state, "loaded": True,
            "scenario_id": self.scenario_id, "name": self.name,
            **station.fields(self.schedule.get("flight_weather")),
            "speeds": list(SPEEDS), "speed": self.speed,
            "schedule": flight_schedule.summary(self.schedule),
            "initial_state": self.engine.initial_state,
            "problems": self.schedule.get("problems", [])[:20],
        }

    @_serialized
    def edit_infrastructure(self, operation):
        """Serialize stored infrastructure changes against play/pause transitions."""
        with self._lock:
            if self.state in (PLAYING, PAUSED):
                raise PermissionError("시뮬레이션 진행 중에는 이착륙 높이를 변경할 수 없습니다. 시뮬레이션을 종료한 뒤 수정해 주세요.")
            result = operation()
            self._infrastructure_revision = getattr(self, "_infrastructure_revision", 0) + 1
            self._infrastructure_dirty = self.engine is not None
            return result

    @_serialized
    def status(self):
        texts = None if self.schedule is None or self.engine is None else {
            "scenario_id": self.scenario_id, "name": self.name,
            "weather": station.fields(self.schedule.get("flight_weather")),
            "date": self._day_date, "daily_repeat": bool(self._daily_request),
            "next_day_error": self._rollover_error,
            "recording": None if self.recorder is None else self.recorder.scenario_id}
        numbers = self._put_numbers()
        self._status_texts = (numbers["version"], texts)
        return self._status_of(texts, numbers)

    def status_now(self):
        """NO LOCK. What status() last answered, unless a change has begun since.

        None once a control, a load or a manual request has begun and not yet
        been answered for: the caller then asks status(), which waits for it.
        Every tick that moves the day puts new numbers, so a poll does not
        wait behind a heartbeat's physics for the day as the last one left it.
        Who holds the twin changes outside the day's lock, so it is read now, as
        status() reads it.
        """
        texts, numbers = self._status_texts, self._numbers()
        if texts is None or numbers is None or texts[0] != numbers["version"]:
            return None
        return self._status_of(texts[1], numbers)

    def _status_of(self, texts, numbers):
        """A status of its own for whoever asked: he may edit it freely."""
        recorder = self.recorder  # read once: without the lock the day may be put away meanwhile
        if texts is None:
            return {"schema_version": SCHEMA_VERSION, "state": IDLE, "loaded": False,
                    "speeds": list(SPEEDS), "speed": numbers["speed"], "control_open": False,
                    "manual_aircraft": None, "twin_holder": self.custody.holder}
        return {
            "schema_version": SCHEMA_VERSION, "state": numbers["state"], "loaded": True,
            "scenario_id": texts["scenario_id"], "name": texts["name"],
            **copy.deepcopy(texts["weather"]),
            "speeds": list(SPEEDS), "speed": numbers["speed"], "control_open": numbers["control_open"],
            # The operator's speed, and the fastest this computer keeps up now
            # (None until a few seconds of the day have been played).
            "requested_speed": numbers["requested_speed"], "max_speed": numbers["max_speed"],
            "capacity_x": numbers["capacity_x"],
            "speed_limited": numbers["speed"] < numbers["requested_speed"] and not numbers["manual_aircraft"],
            "manual_aircraft": numbers["manual_aircraft"],
            "twin_holder": self.custody.holder,
            "date": texts["date"],
            "daily_repeat": texts["daily_repeat"],
            "charging_aircraft": numbers["charging_aircraft"],
            "next_day_planning": numbers["next_day_planning"],
            "next_day_error": texts["next_day_error"],
            "epoch_time": numbers["epoch_time"],
            "recording": None if texts["recording"] is None else
                         {"rows": numbers["rows"], "events": numbers["events"], "scenario_id": texts["recording"],
                          "write_errors": 0 if recorder is None else recorder.write_errors},
            **numbers["engine"],
        }

    # ---- the panels --------------------------------------------------------
    # Each is worked out in C++ in one hold of the day's lock (day_panels.hpp).
    # `panel_text(name, identifier, more)` is the same answer as the text a
    # browser gets, made without Python.
    def events(self, since=0, limit=200):
        return self._events(*self._event_range(since, limit))

    def events_text(self, since=0, limit=200):
        return self._events_text(*self._event_range(since, limit))

    @staticmethod
    def _event_range(since, limit):
        most = 1 << 60
        return min(max(0, int(since)), most), min(max(-most, int(limit)), most)

    # ---- one aircraft flown by a person ----------------------------------
    # The day keeps running around them, so all of this is taken under the same
    # lock as everything else that touches the engine.
    @_serialized
    def manual_models(self, vertiport=None):
        return [] if self.engine is None else manual_takeover.models(self.engine, vertiport=vertiport)

    @_serialized
    def manual_candidates(self, asset_id=None, vertiport=None, seats=None):
        return [] if self.engine is None else manual_takeover.candidates(
            self.engine, asset_id=asset_id, vertiport=vertiport, seats=seats)

    @_serialized
    def assign_manual(self, aircraft_id=None, *, flight_id=None, asset_id=None, vertiport=None, seats=None):
        """Hand one airframe to a person, choosing it for them when they did not.

        Flying by hand only works in real time, so the day drops to x1 and the
        speed it was running at is kept to be put back. Doing it for them beats
        refusing: the operator asked to fly, not to think about the clock.
        """
        self._status_version += 1
        if self.engine is None:
            raise ValueError("비행계획을 먼저 불러오세요")
        if aircraft_id is None:
            offered = manual_takeover.candidates(self.engine, asset_id=asset_id, vertiport=vertiport, seats=seats)
            if not offered:
                raise ValueError("조건에 맞는 출발 예정편이 없습니다. 기체나 출발지를 바꾸거나 시간을 더 진행하세요.")
            chosen = next((row for row in offered if row["flight_id"] == flight_id), None) if flight_id else None
            aircraft_id = (chosen or offered[0])["aircraft_id"]
        answer = manual_takeover.hand_over(self.engine, aircraft_id)
        self.manual_aircraft = aircraft_id
        if self.speed != 1 or self.requested_speed != 1:
            self.manual_previous_speed = self.requested_speed
            if self.state == PLAYING and not self.engine.pilots:
                self.tick()
            self.speed = 1
            if self.state == PLAYING:
                self._anchor(self.engine.time_s)
        return {**answer, "speed": self.speed, "restored_speed": self.manual_previous_speed}

    @_serialized
    def release_manual(self, aircraft_id=None):
        self._status_version += 1
        identifier = aircraft_id or self.manual_aircraft
        released = bool(identifier) and self.engine is not None and manual_takeover.release(self.engine, identifier)
        if identifier == self.manual_aircraft:
            self.manual_aircraft = None
        restored = self.manual_previous_speed
        if restored and self.engine is not None:
            if self.state == PLAYING and not self.engine.pilots:
                self.tick()
            self.requested_speed = restored
            self.speed = self._playable(restored)
            if self.state == PLAYING:
                self._anchor(self.engine.time_s)
        self.manual_previous_speed = None
        return {"released": released, "speed": self.speed}

    @_serialized
    def manual_assignment(self, aircraft_id):
        return None if self.engine is None else manual_takeover.assignment(self.engine, aircraft_id)

    @_serialized
    def manual_battery(self, aircraft_id, measured_pct=None):
        """Percent in the battery of this airframe. A flight by hand begins with it and leaves
        behind what its cockpit measured, so the number on the screen goes on."""
        aircraft = self.engine.aircraft[aircraft_id]
        if measured_pct is not None:
            aircraft.battery_pct = measured_pct
        return aircraft.battery_pct

    @_serialized
    def continue_manual(self, aircraft_id, *, battery_pct):
        """Keep the same cockpit and airframe for its next scheduled flight."""
        self._status_version += 1
        if self.engine is None:
            raise ValueError("비행계획을 먼저 불러오세요")
        answer = manual_takeover.continue_flight(
            self.engine, aircraft_id, battery_pct=battery_pct)
        # The socket reads the lock-free advisory cache. Replace it as one
        # finished dict so the next ground sync cannot briefly show the old
        # completed flight after the assignment has advanced.
        if aircraft_id in self._manual_watch:
            self._tell_pilot(aircraft_id)
        return answer

    # C++ (played_day_by_hand.cpp): `place_manual` and `manual_advice`, which a
    # cockpit asks many times a second and which take no lock of the day,
    # `_pump_manual`, which the tick begins with, and for one aircraft
    # `_place_pose` and `_advice_now`. The three with an underscore may be
    # replaced on a session.

    @_serialized
    def manual_watch(self, aircraft_id):
        """A cockpit has taken this airframe. Registers it AND computes the first
        advisory immediately, so `manual_advice` has an answer from the first read."""
        self._manual_watch.add(aircraft_id)
        self.manual_work()
        return self._tell_pilot(aircraft_id)

    @_serialized
    def manual_unwatch(self, aircraft_id):
        """The cockpit has gone. Drops the registration, the cached advice and any
        pose still waiting in the mailbox."""
        return self._mailbox.leave(aircraft_id)

    @_serialized
    def manual_advisory(self, aircraft_id):
        # Checking here rather than in the step: it is the reading that has to
        # be honest, and a violation found is one the pilot is told about now.
        return self._advice_now(aircraft_id)

    @_serialized
    def manual_request(self, aircraft_id, kind, **detail):
        self._status_version += 1
        if self.engine is None:
            raise ValueError("비행계획을 먼저 불러오세요")
        if kind == "resume_day":
            aircraft=self.engine.aircraft.get(aircraft_id)
            if aircraft is None or not aircraft.external:raise ValueError("수동 배정된 기체가 아닙니다")
            self.play()
            # play() answered with its own status, and this request goes on (see open_control).
            self._status_version += 1
            flight=manual_takeover._flight_of(self.engine,aircraft)
            self.engine._record(self.engine.time_s,'simulation_clock_resumed',flight,
                                role='scenario_operator',aircraft_id=aircraft_id)
            # Compatibility action on the historical request URL. This is a
            # whole-scenario clock command, never a Pilot -> PSU message.
            return {"state":"accepted","reason":"운항 시계 재생, 전체 기체 운항이 진행됩니다",
                    "message_type":"simulation_clock_command_result",
                    "direction":"application_to_user"}
        return manual_takeover.request(self.engine, aircraft_id, kind, **detail)

    def holds(self):
        return self._panel('holds')

    def flight(self, flight_id):
        return self._panel('flight', flight_id)

    def aircraft(self, aircraft_id):
        """One airframe, whether it is flying or standing on a deck."""
        return self._panel('aircraft', str(aircraft_id))

    def track(self, aircraft_id):
        """Where one airframe has been on the flight it is flying or just flew."""
        return self._panel('track', aircraft_id)

    def passengers(self):
        """Everybody on foot on the decks (ScenarioObservation.passengers), with the instant and the day it is of."""
        return self._panel('passengers')

    def vertiport(self, vertiport_id):
        """What one deck is doing: who is on it, who is coming, who is waiting."""
        return self._panel('vertiport', vertiport_id)

    def vertiport_schedule(self, vertiport_id):
        """Every planned movement of one deck, with what has been seen of it."""
        return self._panel('schedule', vertiport_id)

    def vertiport_summary(self):
        """Every deck at once: what is on it, coming to it and waiting for it."""
        return self._panel('vertiports')

    def pilot_operations(self):
        return self._panel('pilots')

    @_serialized
    def recording(self):
        return None if self.recorder is None else self.recorder.manifest()

    # What the day has produced, as the files themselves. A download taken while
    # the day is still running is of everything up to this moment: the derived
    # files are rebuilt first rather than handing over whatever was last written
    # at the end of some earlier run.
    EXPORTS = ("tracks.jsonl", "events.jsonl", "flights.csv", "holds.json", "summary.json")

    def export(self, name):
        if self.recorder is None or self.engine is None or name not in self.EXPORTS:
            return None
        with self._lock:
            # Asked with the lock: the day may be put away while this waits for it, and its tick may begin the next one.
            if self.recorder is None or self.engine is None:
                return None
            self._status_version += 1
            if self.state == PLAYING:
                self.tick()
            recorder, facts = self.recorder, None
            if not recorder.finalized:
                facts = recorder.take(self.engine, self.schedule, final=self.state == FINISHED)
                taken = self._take_day()
        if facts is not None:  # the day flies on while its files are written
            recorder.write(facts, self._analysis_of(taken))
        if name.endswith(".jsonl"):
            return recorder.lines(name)
        return recorder.read(name)

    @_serialized
    def export_summary(self, name):
        """One line about what that file holds, for the Library to show."""
        if self.engine is None:
            return "재생한 비행계획 없음", False
        result = self.engine.summary()
        rows = self.recorder.rows if self.recorder else 0
        if name == "flights.csv":
            return (f"비행 {result['flights']}편, 완료 {result['flights_completed']}편, "
                    f"대기 {result['psu']['held']}건"), result["flights_started"] > 0
        if name == "tracks.jsonl":
            return f"항적 {rows:,}행, {self.name}", rows > 0
        if name == "holds.json":
            statistics = result["psu"]
            return (f"대기 {statistics['held']}건, 평균 {statistics['hold_seconds_mean']:.0f}초, "
                    f"최대 {statistics['hold_seconds_max']:.0f}초"), statistics["held"] > 0
        return f"{self.name}, {result['clock']}", result["flights_started"] > 0
