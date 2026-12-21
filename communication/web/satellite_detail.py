"""How many satellites one view needs, and which (ADR 20261120_satellite_view_detail).

The twin keeps and propagates the whole catalogue it is asked for; this only
decides what the satellite domain's stream carries. Sixteen thousand points do
not make a whole-Earth view read any better than four thousand, and a browser
handed eighteen megabytes a few times a second stops being a map. So:

- a whole-Earth view carries a fixed share of the catalogue (GLOBAL_BUDGET):
  the same satellites every second, picked by a stable hash of the id, so
  nothing flickers; the shells keep their shape, only thinner;
- a regional view carries what the twin found over it (follow_view), up to
  REGIONAL_BUDGET, which a zoomed-in view seldom reaches;
- what the operator has picked - asked a path for - is always carried, and so
  are the satellites with their own model (ISS, Hubble and the like);
- the counts go with it as `detail`, so the page can say "4,000 of 16,914".

Display detail only, as live_presence.py is display scoping: nothing here
changes what is propagated, collected or held.
"""
from __future__ import annotations

import dataclasses
import threading
import time
import zlib

GLOBAL_BUDGET = 4000
REGIONAL_BUDGET = 6000
# A reported view this wide is the whole disc of the Earth (or near enough):
# Cesium reports a pole-to-latitude band all the way round once a pole shows.
GLOBAL_LATITUDE_SPAN = 90.0
GLOBAL_LONGITUDE_SPAN = 180.0
# Satellites move a few kilometres a second; once a second is smooth on a map
# that interpolates, and the wire is rebuilt once per propagation, not per tick.
SATELLITE_WIRE_SECONDS = 1.0
FOCUS_SECONDS = 1800.0
FOCUS_LIMIT = 16
_MATCH_ORDER = {"exact": 1, "series": 2}


def _with_entities(snapshot, entities):
    if dataclasses.is_dataclass(snapshot):
        return dataclasses.replace(snapshot, entities=entities)
    return type(snapshot)(**{**vars(snapshot), "entities": entities})


def is_global(view):
    """True for no view at all or one that spans the whole Earth."""
    if not view:
        return True
    return (view["lamax"] - view["lamin"] >= GLOBAL_LATITUDE_SPAN
            or view["lomax"] - view["lomin"] >= GLOBAL_LONGITUDE_SPAN)


class Focus:
    """The objects the operator picked lately (a path was asked for). Kept for a
    while after, so a selection stays live without the page having to say so."""

    def __init__(self, clock=time.monotonic, seconds=FOCUS_SECONDS, limit=FOCUS_LIMIT):
        self._clock, self._seconds, self._limit = clock, float(seconds), int(limit)
        self._noted: dict = {}
        self._lock = threading.Lock()

    def note(self, entity_id):
        if not isinstance(entity_id, str) or not entity_id or len(entity_id) > 128:
            return
        with self._lock:
            self._noted.pop(entity_id, None)
            self._noted[entity_id] = self._clock()
            while len(self._noted) > self._limit:
                self._noted.pop(next(iter(self._noted)))

    def ids(self):
        now = self._clock()
        with self._lock:
            return frozenset(key for key, when in self._noted.items() if now - when < self._seconds)


class SatelliteDetail:
    """The satellite stream's presenter: ``(snapshot) -> (snapshot, encode options)``.

    ``view`` is a callable returning the operator's reported view
    ``{lamin, lamax, lomin, lomax}`` or None."""

    def __init__(self, view, focus=None, *, global_budget=GLOBAL_BUDGET, regional_budget=REGIONAL_BUDGET):
        self._view = view
        self._focus = focus
        self._budgets = {"global": max(1, int(global_budget)), "regional": max(1, int(regional_budget))}
        self._rank: dict = {}

    def _order(self, entity, keep):
        if entity.entity_id in keep:
            return (0, 0)
        rank = self._rank.get(entity.entity_id)
        if rank is None:
            if len(self._rank) > 100_000:
                self._rank.clear()
            rank = self._rank[entity.entity_id] = zlib.crc32(entity.entity_id.encode("utf-8"))
        return (_MATCH_ORDER.get(getattr(entity, "visual_match", None), 3), rank)

    def __call__(self, snapshot):
        satellites = [entity for entity in snapshot.entities if entity.kind == "satellite"]
        tier = "global" if is_global(self._view() if self._view else None) else "regional"
        budget = self._budgets[tier]
        if len(satellites) > budget:
            keep = self._focus.ids() if self._focus else frozenset()
            chosen = {id(entity) for entity in sorted(satellites, key=lambda item: self._order(item, keep))[:budget]}
            snapshot = _with_entities(snapshot, tuple(
                entity for entity in snapshot.entities if entity.kind != "satellite" or id(entity) in chosen))
        detail = {"satellite": {"shown": min(len(satellites), budget), "total": len(satellites), "view": tier}}
        return snapshot, {"compact_kinds": ("satellite",), "detail": detail}
