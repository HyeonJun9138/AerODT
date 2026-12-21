"""When each external source may next be asked, kept on disk.

A provider does not see processes, it sees an address. A restart, a second
dashboard, a validation run and another project on the same machine are one
client to CelesTrak, and this address was blocked once for exactly that: nothing
held the schedule outside a running process, so every restart was a fresh
request and every failure was retried by each instance on its own.

The schedule therefore lives in a file. Whoever is about to ask claims the slot
first, so a crash mid-request still holds it, and anyone else - including the
next run, minutes or days later - sees the claim. Storage only: what the waits
should be is the application's policy, and the HTTP is the communication layer's.

What the application may hand in on top (ADR 20261120_provider_request_guard):

- `spacing`: the least time between two requests to a source, kept through
  everything - a restart, a second process, the operator switching the source
  off and on, a schedule that cannot be read. CelesTrak publishes every two
  hours and asks to be downloaded once per update.
- `daily_limit`: the most requests to a source in any 24 hours, a backstop that
  holds even if something else here goes wrong.
- `daily_bytes`: the most a source may be downloaded in any 24 hours. A provider
  that blocks an address for how much it took, not only for how often it asked,
  is held off while one more download of the size last seen would pass this.
- `mirrors`: more copies of the schedule to keep in step. Every checkout on the
  computer shares one file (`machine_schedule_path`); a checkout's own older
  file is kept as a mirror so a run that only knows that one still sees the
  claims, and so nothing it wrote is lost. Copies are read together and the
  most cautious reading wins.
"""
import json
import math
import os
import re
import time
from contextlib import ExitStack, contextmanager
from pathlib import Path

# Answers that will not come good by asking again: the address moved, the client
# is not welcome, or the resource is gone. CelesTrak's usage policy asks a client
# to stop and let a person look rather than keep knocking.
FATAL_STATUS_CODES = frozenset({301, 302, 303, 307, 308, 400, 401, 403, 404, 410, 451})
JOURNAL_LIMIT = 200
DAY_SECONDS = 86400.0
_SOURCE = re.compile(r"[a-zA-Z0-9_-]+")
_TIMES = ("next_allowed", "last_attempt", "last_success", "last_failure")


def machine_schedule_path(environ=None, home=None):
    """The schedule every AeroDT checkout on this computer shares.

    It sits beside the operator's credentials (credentials.py), outside any
    checkout: a second checkout, a worktree or a cleaned workspace is still the
    same address to the provider."""
    env = os.environ if environ is None else environ
    local = env.get("LOCALAPPDATA")
    root = Path(local) / "AeroDT" if local else (Path(home) if home else Path.home()) / ".aerodt"
    return root / "collection" / "guard.json"


def _number(value):
    return float(value) if isinstance(value, (int, float)) and math.isfinite(value) else 0.0


def _empty():
    return {"schema_version": 1, "sources": {}, "journal": []}


def _check(source):
    if not isinstance(source, str) or not _SOURCE.fullmatch(source):
        raise ValueError("Invalid source identifier")


def _activity(entry):
    return max((_number(entry.get(key)) for key in ("last_attempt", "last_success", "last_failure")), default=0.0)


def _merge_entry(first, second):
    """Two copies of one source's schedule, read cautiously: the newer copy's
    details, the later of every time, any stop, every recorded attempt."""
    if not first:
        return dict(second)
    if not second:
        return dict(first)
    newer, older = (first, second) if _activity(first) >= _activity(second) else (second, first)
    merged = {**older, **newer}
    for key in _TIMES:
        values = [_number(entry.get(key)) for entry in (first, second) if key in entry]
        if values:
            merged[key] = max(values)
    merged["stopped_reason"] = newer.get("stopped_reason") or older.get("stopped_reason") or ""
    attempts = sorted({round(_number(value), 3) for entry in (first, second)
                       for value in entry.get("attempts", ()) if _number(value)})
    if attempts:
        merged["attempts"] = attempts
    transfers = sorted({(round(_number(item[0]), 3), int(_number(item[1]))) for entry in (first, second)
                        for item in entry.get("transfers", ())
                        if isinstance(item, (list, tuple)) and len(item) == 2 and _number(item[0])})
    if transfers:
        merged["transfers"] = [list(item) for item in transfers]
    return merged


def _merge(first, second):
    sources = dict(first["sources"])
    for name, entry in second["sources"].items():
        if isinstance(entry, dict):
            sources[name] = _merge_entry(sources.get(name) or {}, entry)
    seen, journal = set(), []
    for item in sorted((item for item in first["journal"] + second["journal"] if isinstance(item, dict)),
                       key=lambda item: _number(item.get("at"))):
        key = (item.get("at"), item.get("source"), item.get("outcome"))
        if key not in seen:
            seen.add(key)
            journal.append(item)
    return {"schema_version": 1, "sources": sources, "journal": journal}


@contextmanager
def _hold(lock):
    """A short exclusive hold on one schedule file. Writes are sub-millisecond; a
    lock older than the timeout is treated as abandoned, because a crashed holder
    must never stop collection for good. Windows answers "access denied" rather
    than "exists" for a lock that is being removed, so both mean "wait"."""
    handle, stolen = None, False
    deadline = time.monotonic() + 2.0
    try:
        lock.parent.mkdir(parents=True, exist_ok=True)
    except OSError:
        pass
    while True:
        try:
            handle = os.open(str(lock), os.O_CREAT | os.O_EXCL | os.O_WRONLY)
            break
        except (FileExistsError, PermissionError):
            if time.monotonic() <= deadline:
                time.sleep(.01)
                continue
            if stolen:
                break  # cleared once and still not ours: go on rather than hang
            stolen = True
            try:
                lock.unlink()
            except OSError:
                pass
            deadline = time.monotonic() + .2
        except OSError:
            break  # an unwritable directory must not hang the caller either
    try:
        yield
    finally:
        if handle is not None:
            os.close(handle)
            try:
                lock.unlink()
            except OSError:
                pass


class CollectionGuard:
    def __init__(self, path, clock=time.time, journal_limit=JOURNAL_LIMIT, *,
                 spacing=None, daily_limit=None, daily_bytes=None, mirrors=()):
        self._path = Path(path)
        paths, seen = [self._path], {os.path.normcase(os.path.abspath(self._path))}
        for mirror in mirrors or ():
            key = os.path.normcase(os.path.abspath(mirror))
            if key not in seen:
                seen.add(key)
                paths.append(Path(mirror))
        self._paths = tuple(paths)
        self._clock = clock
        self._journal_limit = journal_limit
        self._spacing = {str(name): max(0.0, float(value)) for name, value in (spacing or {}).items()}
        self._daily_limit = {str(name): max(1, int(value)) for name, value in (daily_limit or {}).items()}
        self._daily_bytes = {str(name): max(1, int(value)) for name, value in (daily_bytes or {}).items()}

    @property
    def paths(self):
        return self._paths

    # -- reading -------------------------------------------------------------

    @staticmethod
    def _load(path):
        """(content, trusted). A missing file is a schedule nobody has written
        yet. One that cannot be read or parsed is not the same as an empty one:
        it may be hiding a request made a minute ago."""
        for attempt in range(6):
            try:
                text = path.read_text(encoding="utf-8")
            except FileNotFoundError:
                return _empty(), True
            except OSError:
                # Windows refuses a read for the moment another process is
                # swapping the file in. That is not "never asked".
                time.sleep(.01 * (attempt + 1))
                continue
            try:
                content = json.loads(text)
            except ValueError:
                return _empty(), False
            if not isinstance(content, dict) or not isinstance(content.get("sources"), dict):
                return _empty(), False
            if not isinstance(content.get("journal"), list):
                content["journal"] = []
            return content, True
        return _empty(), False

    def _read_all(self):
        merged, trusted = None, True
        for path in self._paths:
            content, readable = self._load(path)
            trusted = trusted and readable
            merged = content if merged is None else _merge(merged, content)
        return merged, trusted

    def _read(self):
        return self._read_all()[0]

    def state(self, source):
        """What is known about one source. Empty when it has never been asked."""
        return dict(self._read()["sources"].get(source, {}))

    def journal(self, limit=JOURNAL_LIMIT):
        """The most recent attempts, newest last. This is what answers 'how
        often did we actually ask them?' after the fact."""
        return list(self._read()["journal"])[-max(0, int(limit)):]

    def stopped(self, source):
        """Why automatic collection is stopped, or None."""
        return self.state(source).get("stopped_reason") or None

    def seconds_until_allowed(self, source):
        """How long before this source may be asked. Infinite while stopped."""
        content, trusted = self._read_all()
        if not trusted and self._spacing.get(source):
            return max(self._spacing[source], self._wait(source, content["sources"].get(source, {}), self._clock()))
        return self._wait(source, content["sources"].get(source, {}), self._clock())

    def recent_attempts(self, source):
        """Requests recorded for this source in the last 24 hours, oldest first."""
        return self._recent(self.state(source), self._clock())

    @staticmethod
    def _recent(entry, now):
        return sorted(value for value in (_number(item) for item in entry.get("attempts", ()))
                      if now - DAY_SECONDS < value <= now + 60)

    def received_bytes(self, source):
        """What this source's downloads of the last 24 hours add up to."""
        return sum(size for _, size in self._transfers(self.state(source), self._clock()))

    @staticmethod
    def _transfers(entry, now):
        """(when, bytes) of each download recorded in the last 24 hours, oldest first."""
        return sorted((_number(item[0]), int(_number(item[1]))) for item in entry.get("transfers", ())
                      if isinstance(item, (list, tuple)) and len(item) == 2
                      and now - DAY_SECONDS < _number(item[0]) <= now + 60)

    def _wait(self, source, entry, now):
        if entry.get("stopped_reason"):
            return float("inf")
        wait = _number(entry.get("next_allowed")) - now
        spacing = self._spacing.get(source, 0.0)
        if spacing and _number(entry.get("last_attempt")):
            # Whatever else was written - an older run's "ask at once", a lost
            # success - the last request is the one the provider counts.
            wait = max(wait, _number(entry["last_attempt"]) + spacing - now)
        limit = self._daily_limit.get(source)
        if limit:
            recent = self._recent(entry, now)
            if len(recent) >= limit:
                wait = max(wait, recent[-limit] + DAY_SECONDS - now)
        allowance = self._daily_bytes.get(source)
        if allowance:
            transfers = self._transfers(entry, now)
            if transfers:
                # The next download is taken to be the size of the last one. It
                # waits until enough of the day's earlier ones are a day old.
                total, expected = sum(size for _, size in transfers), transfers[-1][1]
                for when, size in transfers:
                    if total + expected <= allowance:
                        break
                    total -= size
                    wait = max(wait, when + DAY_SECONDS - now)
        return max(0.0, wait)

    # -- writing -------------------------------------------------------------

    @contextmanager
    def _locked(self):
        """Every copy held at once, always in the same order, so two processes
        cannot both read the old schedule and write over each other's claim."""
        with ExitStack() as stack:
            for path in sorted(self._paths, key=lambda item: os.path.normcase(os.path.abspath(item))):
                stack.enter_context(_hold(path.with_suffix(".lock")))
            yield

    @staticmethod
    def _save(path, content):
        data = json.dumps(content, ensure_ascii=False, allow_nan=False)
        temporary = path.with_suffix(".tmp")
        for attempt in range(6):
            try:
                path.parent.mkdir(parents=True, exist_ok=True)
                temporary.write_text(data, encoding="utf-8")
                temporary.replace(path)
                return True
            except PermissionError:
                # A reader has the file open for that moment; try again shortly.
                time.sleep(.01 * (attempt + 1))
            except OSError:
                # The schedule is a guard, not twin state. If it cannot be
                # written the caller goes on; it just loses the memory.
                return False
        return False

    def _commit(self, content, source, changes, outcome=None, code=None, now=None):
        entry = dict(content["sources"].get(source, {}))
        entry.update(changes(entry) if callable(changes) else changes)
        content["sources"][source] = entry
        if outcome:
            moment = self._clock() if now is None else now
            content["journal"] = (content["journal"] + [{
                "at": round(moment, 3), "source": source, "outcome": outcome,
                **({"code": code} if code else {}),
                "next_allowed": round(_number(entry.get("next_allowed")), 3),
            }])[-self._journal_limit:]
        for path in self._paths:
            self._save(path, content)
        return entry

    def _write(self, source, changes, outcome=None, code=None):
        _check(source)
        with self._locked():
            content, _ = self._read_all()
            return self._commit(content, source, changes, outcome, code)

    def claim(self, source, interval_seconds):
        """Take the next slot, or refuse. Checked and written under one hold, so
        two processes cannot both see the slot free. The claim is written before
        the request, so a process that dies mid-request still holds the interval."""
        _check(source)
        spacing = self._spacing.get(source, 0.0)
        with self._locked():
            content, trusted = self._read_all()
            now = self._clock()
            entry = content["sources"].get(source, {})
            if not trusted and spacing:
                # When this source was last asked cannot be told. Take it to have
                # been just now: one interval late is cheap, one request too many
                # is how an address gets blocked. Written once, so the wait ends.
                if _number(entry.get("next_allowed")) <= now:
                    self._commit(content, source, {
                        "last_attempt": round(max(_number(entry.get("last_attempt")), now), 3),
                        "next_allowed": round(now + spacing, 3)}, outcome="schedule_unreadable", now=now)
                return False
            if self._wait(source, entry, now) > 0:
                return False
            self._commit(content, source, {
                "last_attempt": round(now, 3),
                "next_allowed": round(now + max(0.0, float(interval_seconds), spacing), 3),
                "attempts": self._recent(entry, now) + [round(now, 3)],
            }, outcome="attempt", now=now)
            return True

    def record_success(self, source, interval_seconds):
        now = self._clock()
        wait = max(0.0, float(interval_seconds), self._spacing.get(source, 0.0))
        return self._write(source, {"last_success": round(now, 3), "failures": 0, "stopped_reason": "",
                                    "next_allowed": round(now + wait, 3)}, outcome="success")

    def record_failure(self, source, delay_seconds, code=None):
        """Hold the source off for delay_seconds, or stop it for good when the
        answer is one that will not change by asking again."""
        now = self._clock()
        wait = max(0.0, float(delay_seconds), self._spacing.get(source, 0.0))

        def changes(entry):
            result = {"failures": int(_number(entry.get("failures"))) + 1,
                      "next_allowed": round(now + wait, 3),
                      "last_failure": round(now, 3), "last_code": code or 0}
            if code in FATAL_STATUS_CODES:
                result["stopped_reason"] = f"HTTP {code}"
            return result

        self._write(source, changes, outcome="failure", code=code)
        return f"HTTP {code}" if code in FATAL_STATUS_CODES else None

    def stop(self, source, reason):
        self._write(source, {"stopped_reason": str(reason)[:200]}, outcome="stopped")

    def resume(self, source):
        """The operator has looked and wants collection to start again: the stop
        and the backoff are cleared. The provider's spacing is not - switching a
        source off and on must never be a way to ask twice inside it."""
        spacing = self._spacing.get(source, 0.0)

        def changes(entry):
            last = _number(entry.get("last_attempt"))
            return {"stopped_reason": "", "failures": 0,
                    "next_allowed": round(last + spacing, 3) if spacing and last else 0}

        self._write(source, changes, outcome="resumed")

    def remember_success(self, source, received_time, interval_seconds):
        """A copy kept from a request the schedule no longer knows of - a cleaned
        or new schedule with the saved catalogue still on disk. Count it as the
        last request, so losing the record of asking is not a reason to ask
        again inside the interval. Nothing changes when the schedule knows more."""
        _check(source)
        when = _number(received_time)
        if not when:
            return False
        wait = max(0.0, float(interval_seconds), self._spacing.get(source, 0.0))
        with self._locked():
            content, _ = self._read_all()
            entry = content["sources"].get(source, {})
            if max(_number(entry.get("last_attempt")), _number(entry.get("last_success"))) >= when:
                return False
            self._commit(content, source, {
                "last_success": round(when, 3),
                "last_attempt": round(when, 3),
                "next_allowed": round(max(_number(entry.get("next_allowed")), when + wait), 3),
            }, outcome="remembered")
            return True

    def validator(self, source):
        """The value to send back as If-Modified-Since, or empty."""
        return str(self.state(source).get("last_modified") or "")

    def record_validator(self, source, last_modified):
        if last_modified:
            self._write(source, {"last_modified": str(last_modified)[:100]})

    def record_transfer(self, source, size):
        """What a download just made weighed, counted against `daily_bytes`."""
        size = int(_number(size))
        if size <= 0:
            return
        now = self._clock()
        self._write(source, lambda entry: {
            "transfers": [list(item) for item in self._transfers(entry, now)] + [[round(now, 3), size]]})


class _Unguarded:
    """A source that never leaves the machine needs no schedule, and writing one
    for a five second fixture would churn the file and bury the journal."""

    def state(self, source):
        return {}

    def stopped(self, source):
        return None

    def seconds_until_allowed(self, source):
        return 0.0

    def recent_attempts(self, source):
        return []

    def claim(self, source, interval_seconds):
        return True

    def record_success(self, source, interval_seconds):
        pass

    def record_failure(self, source, delay_seconds, code=None):
        return None

    def resume(self, source):
        pass

    def remember_success(self, source, received_time, interval_seconds):
        return False

    def validator(self, source):
        return ""

    def record_validator(self, source, last_modified):
        pass

    def record_transfer(self, source, size):
        pass

    def received_bytes(self, source):
        return 0


UNGUARDED = _Unguarded()
