"""Who is listening to the live stream, and as which domain.

A dashboard says on /ws/live which domain it is showing (``?scope=uam``,
``?scope=satellite``, or ``?scope=none`` before one is chosen). Its stream then
carries only that domain's kinds of entity, a page showing no domain gets the
clock and the source status alone, and the server can leave out work that no
listener needs: a snapshot is encoded only for the audiences that are
listening, and satellites are propagated only while someone may want them.

Display scoping only. Nothing here stops a collector, a scheduled day, an SDC
run or another browser's view (communication/AGENTS.md): it decides what is
sent and what is derived for sending, never what runs. A client that names no
scope (an older page, a tool, a test) still receives everything.
"""
from __future__ import annotations

import dataclasses
import threading
import time

from engine.contracts.live_entities import LiveEntities

# The kinds each dashboard domain draws (platform/web/domains/domain_catalog.js).
SCOPE_KINDS = {
    "uam": frozenset({"uam", "aircraft", "bird", "drone"}),
    "satellite": frozenset({"satellite"}),
    # DroneSim publishes its own aircraft via /flight. Its map draws no
    # shared entities. Unknown scopes otherwise mean the entire catalogue.
    "drone": frozenset(),
    "none": frozenset(),
}
# A page reloading into the same domain must not drop what it was watching.
GRACE_SECONDS = 30.0


def parse_scope(value):
    """The scope a client asked for, or None for an unscoped (everything) stream."""
    return value if value in SCOPE_KINDS else None


def scoped_snapshot(snapshot, scope):
    """The snapshot as one audience receives it. None keeps everything."""
    if scope is None:
        return snapshot
    kinds = SCOPE_KINDS[scope]
    entities = snapshot.entities
    if isinstance(entities, LiveEntities):
        return dataclasses.replace(snapshot, entities=entities.only(kinds))
    return dataclasses.replace(snapshot, entities=tuple(e for e in entities if e.kind in kinds))


class LivePresence:
    """Counts of live listeners by scope, with a grace after the last one leaves."""

    def __init__(self, clock=time.monotonic, grace_seconds=GRACE_SECONDS, *, eager=True):
        self.clock, self.grace_seconds = clock, grace_seconds
        self._listeners: dict = {}
        self._left: dict = {}
        # Only the unkeyed server has legacy snapshot-only readers. An
        # individual tab must opt into a sky before its very first tick.
        self._eager = eager
        self._lock = threading.Lock()

    def enter(self, scope):
        with self._lock:
            self._listeners[scope] = self._listeners.get(scope, 0) + 1
            self._left.pop(scope, None)
            self._eager = self._eager and scope is None

    def leave(self, scope):
        with self._lock:
            count = self._listeners.get(scope, 0) - 1
            if count > 0:
                self._listeners[scope] = count
            else:
                self._listeners.pop(scope, None)
                self._left[scope] = self.clock()

    def scopes(self):
        """The audiences listening now."""
        with self._lock:
            return tuple(self._listeners)

    def counts(self):
        with self._lock:
            return {("all" if scope is None else scope): count for scope, count in self._listeners.items()}

    def wanted(self, kind):
        """Whether anyone may want this kind of entity derived.

        On the legacy server everything is wanted until the first scoped listener,
        so tools and tests that only read /api/live/snapshot see what they always
        did. After that a kind is wanted while an unscoped listener, or one whose
        scope draws it, is connected or left less than the grace ago.
        """
        with self._lock:
            if self._eager:
                return True
            now = self.clock()
            recent = {scope for scope, left in self._left.items() if now - left < self.grace_seconds}
            for scope in set(self._listeners) | recent:
                if scope is None or kind in SCOPE_KINDS[scope]:
                    return True
            return False


class ScopedWires:
    """The newest snapshot's wire string for each audience, encoded once per snapshot.

    ``publish`` takes the snapshot of a tick together with the strings already
    encoded for the audiences that were listening; ``payload(scope)`` returns
    that audience's string, encoding it on first use for an audience that arrived
    between ticks (and for /api/live/snapshot, which reads the unscoped one).
    The returned string is the same object until the next publish, which is what
    the stream uses to tell a new frame from a repeat.

    Two per-audience options (ADR 20261120_satellite_view_detail):
    ``present[scope]`` turns the scoped snapshot into what that audience is sent
    and the extra encoding options for it (satellite_detail.SatelliteDetail,
    where ``clock_rate`` replaces the rate of the snapshot);
    ``hold_seconds[scope]`` keeps that audience's string for so long, so a 10 Hz
    tick does not rebuild a once-a-second sky ten times. A held string is the
    same object, so the stream does not send it twice.
    """

    def __init__(self, encode, *, present=None, hold_seconds=None, repeat_seconds=None, clock=time.monotonic):
        self._encode = encode
        self._present = dict(present or {})
        self._hold = {scope: float(seconds) for scope, seconds in (hold_seconds or {}).items() if seconds}
        self._clock = clock
        self._held = {}
        self._repeat = dict(repeat_seconds or {})
        self._encoded_at = {}
        self._current = (None, None, {})
        self._lock = threading.Lock()

    def publish(self, snapshot, clock_rate=None, prepared=None):
        with self._lock:
            wires = dict(prepared or {})
            for scope in self._repeat:
                if scope not in wires:
                    self._encoded_at.pop(scope, None)
                elif wires[scope] is not self._current[2].get(scope):
                    self._encoded_at[scope] = self._clock()
            self._current = (snapshot, clock_rate, wires)

    def encode(self, snapshot, scope, clock_rate=None):
        # A scheduled 200 ms step can span two 100 ms heartbeats. Reuse only
        # the last published wire, comparing the entire immutable snapshot
        # except its sequence. Manual updates can arrive at a frozen time.
        repeat = self._repeat.get(scope)
        if repeat and clock_rate is not None:
            with self._lock:
                previous, rate, wires = self._current
                wire = wires.get(scope)
                sent = self._encoded_at.get(scope)
            if (wire is not None and sent is not None and rate == clock_rate
                    and self._clock() - sent < repeat and snapshot.sequence > previous.sequence
                    and snapshot.state_time == previous.state_time
                    and dataclasses.replace(snapshot, sequence=previous.sequence) == previous):
                return wire
        hold = self._hold.get(scope)
        epoch = getattr(snapshot, "epoch", 0)
        if hold:
            with self._lock:
                held = self._held.get(scope)
            if held and held[1] == epoch and held[2] == clock_rate and self._clock() - held[0] < hold:
                return held[3]
        view, present = scoped_snapshot(snapshot, scope), self._present.get(scope)
        if present is None:
            wire = self._encode(view, clock_rate)
        else:
            view, options = present(view)
            wire = self._encode(view, options.pop("clock_rate", clock_rate), **options)
        if hold:
            with self._lock:
                self._held[scope] = (self._clock(), epoch, clock_rate, wire)
        return wire

    def payload(self, scope=None):
        with self._lock:
            snapshot, clock_rate, wires = self._current
            wire = wires.get(scope)
        if wire is None:
            wire = self.encode(snapshot, scope, clock_rate)
            with self._lock:
                # Kept only if no newer snapshot was published meanwhile.
                if self._current[2] is wires:
                    wire = wires.setdefault(scope, wire)
        return wire
