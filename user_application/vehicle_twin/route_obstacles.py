"""The buildings under the VehicleTwin test route, and the heights a flight keeps above them.

Until 2026-12-03 the route's heights were the plan's alone (transition, cruise and arrival heights, and a
four-degree descent to the arrival height), drawn over a city they did not know: a low plan flew through the
towers round Jamsil and Yongsan. The buildings come from the V-World register near the route
(project_support/tools/fetch_vehicle_twin_buildings.py writes the file). The flight's heights are above the
ground the display draws under the aircraft (drone_scene.js surfaceOffset), so a building's height is its top.

What a flight keeps:
- On the wing, `CLEARANCE_M` above every building within `WING_SIDE_M` of its track, reached early enough to
  climb at `CLIMB_SLOPE` and left no faster than the plan's own descent (`safe_heights`).
- On the rotors near the pads (`HOVER_SIDE_M`), the same clearance; over a deck itself, nothing: the deck's own
  building is the vertiport's and the last metres are a vertical descent onto it.
"""

from bisect import bisect_right
from functools import lru_cache
import json
from math import ceil, hypot
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
BUILDINGS_FILE = ROOT / "data/simulation/vehicle_twin/seoul_route_buildings.json"
BUILDING_FILES = {"VP004": BUILDINGS_FILE, "VP009": BUILDINGS_FILE.with_name("seongsu_route_buildings.json"),
                  "VP017": BUILDINGS_FILE.with_name("suseo_route_buildings.json")}
# How far either side of the route the file keeps buildings (the route's bend is flown up to 90 m inside its corner).
CORRIDOR_M = 400.0
# The vertical clearance over a building top, the one the AAM route check warns below (route_conflicts.TIGHT_CLEARANCE_M).
CLEARANCE_M = 30.0
# How far beside the track a building is cleared: on the wing the span, the turn and the track error; on the rotors less.
WING_SIDE_M = 60.0
HOVER_SIDE_M = 25.0
# The climb the plan reserves for a rise. On the wing the aircraft climbs at 0.1 of its speed
# (VdtProfileFlight.wing_climb_mps), but through the conversion at 2 m/s whatever its speed: about 0.05 at the
# full-size aircraft's 40 m/s. With 0.08 it passed the 198 m tower 1.2 km out 8 m over its roof.
CLIMB_SLOPE = 0.08
CONVERSION_CLIMB_MPS = 2.0


def climb_slope(cruise_mps):
    """The rise per metre an aircraft can be counted on for: its conversion climb at 0.7 of its cruise speed, at most
    CLIMB_SLOPE (0.05 for the full-size aircraft, 0.08 for the small one, which converts in a few hundred metres)."""
    return min(CLIMB_SLOPE, CONVERSION_CLIMB_MPS / max(1.0, 0.7 * cruise_mps))
# The spacing of the height profile along the route.
STEP_M = 10.0
# Round each deck, past its outline, a descent onto it is vertical.
DECK_MARGIN_M = 10.0
GRID_M = 50.0


def segment_distance(point, a, b):
    """The distance from a point to the segment a-b, all as (north, east)."""
    an, ae = point[0] - a[0], point[1] - a[1]
    bn, be = b[0] - a[0], b[1] - a[1]
    length = bn * bn + be * be
    t = 0.0 if length <= 0 else max(0.0, min(1.0, (an * bn + ae * be) / length))
    return hypot(an - t * bn, ae - t * be)


def route_polyline(site):
    """The route's corners from the origin, as (north, east): the line the building file is kept along."""
    return [(0.0, 0.0)] + [(c["north_m"], c["east_m"]) for c in site["route"]["corners"]]


def _inside(ring, n, e):
    inside, previous = False, ring[-1]
    for point in ring:
        if (point[0] > n) != (previous[0] > n):
            cross = previous[1] + (n - previous[0]) * (point[1] - previous[1]) / (point[0] - previous[0])
            if e < cross:
                inside = not inside
        previous = point
    return inside


class Building:
    __slots__ = ("top", "name", "ring", "box")

    def __init__(self, top, name, ring):
        self.top, self.name, self.ring = top, name, ring
        ns, es = [p[0] for p in ring], [p[1] for p in ring]
        self.box = (min(ns), min(es), max(ns), max(es))

    def distance(self, n, e):
        """0 inside the footprint, else to its nearest wall."""
        if _inside(self.ring, n, e):
            return 0.0
        ring = self.ring
        return min(segment_distance((n, e), ring[i - 1], ring[i]) for i in range(len(ring)))


class ObstacleField:
    """The buildings near the route, found by a grid; the decks the flight uses are taken out of it."""

    def __init__(self, buildings, decks=(), source=None):
        self.source = source or {}
        self.decks = [tuple(deck) for deck in decks]   # (north, east, radius)
        self.buildings = [b for b in buildings if not any(b.distance(n, e) < r for n, e, r in self.decks)]
        self.cleared = len(buildings) - len(self.buildings)
        self.grid = {}
        for index, building in enumerate(self.buildings):
            n0, e0, n1, e1 = building.box
            for i in range(int(n0 // GRID_M), int(n1 // GRID_M) + 1):
                for j in range(int(e0 // GRID_M), int(e1 // GRID_M) + 1):
                    self.grid.setdefault((i, j), []).append(index)

    def __len__(self):
        return len(self.buildings)

    def near(self, n, e, radius):
        """The buildings whose footprint comes within `radius` of a place."""
        found = set()
        for i in range(int((n - radius) // GRID_M), int((n + radius) // GRID_M) + 1):
            for j in range(int((e - radius) // GRID_M), int((e + radius) // GRID_M) + 1):
                found.update(self.grid.get((i, j), ()))
        for index in found:
            building = self.buildings[index]
            n0, e0, n1, e1 = building.box
            if n0 - radius <= n <= n1 + radius and e0 - radius <= e <= e1 + radius and building.distance(n, e) <= radius:
                yield building

    def highest(self, n, e, radius):
        """The tallest building within `radius`, or None."""
        return max(self.near(n, e, radius), key=lambda b: b.top, default=None)

    def top_near(self, n, e, radius):
        building = self.highest(n, e, radius)
        return building.top if building else 0.0

    def hit(self, n, e, height):
        """The building a place at a height is inside, or None."""
        for building in self.near(n, e, 0.0):
            if height < building.top:
                return building
        return None

    def on_deck(self, n, e):
        return any(hypot(n - dn, e - de) <= r + DECK_MARGIN_M for dn, de, r in self.decks)


def deck_discs(site):
    """(north, east, radius) of the decks the route uses, as the display draws them (site_vertiports.js deckDisc)."""
    discs = []
    for item in site.get("vertiports", []):
        platform = ((item.get("record") or {}).get("layout") or {}).get("platform")
        if item.get("role") in ("origin", "destination") and platform:
            east, north = platform.get("outline_center_m", [0, 0])
            radius = platform.get("outline_radius_m") or hypot(*platform.get("size_m", [60, 60])) / 2
            discs.append((item["north_m"] + north, item["east_m"] + east, radius))
    return discs


@lru_cache(maxsize=3)
def _read(path):
    try:
        return json.loads(Path(path).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None


def route_field(site, path=None):
    """The buildings of the shipped file for this site, or an empty field (with `source.missing`) when there is none."""
    if path is None:
        path = BUILDING_FILES.get(site["route"]["destination"])
    document = _read(str(path)) if path else None
    decks = deck_discs(site)
    if not document:
        return ObstacleField([], decks, dict(missing=True))
    # The file's footprints are about its own origin; a deck moved since (VertiSim) moves the frame with it.
    from .seoul_site import metres_per_degree
    origin, kept = site["origin"], document["origin"]
    north_m, east_m = metres_per_degree(origin["latitude"])
    shift_n = (kept["latitude"] - origin["latitude"]) * north_m
    shift_e = (kept["longitude"] - origin["longitude"]) * east_m
    buildings = [Building(float(height), name, [(n + shift_n, e + shift_e) for n, e in zip(flat[0::2], flat[1::2])])
                 for height, name, flat in document["buildings"]]
    line = [(n + shift_n, e + shift_e) for n, e in document["route"]["line"]]
    # The route's corners must lie well inside the kept strip (its bend is flown up to 90 m inside the corner).
    reach = document["corridor_m"] - WING_SIDE_M - 100.0
    covered = all(min(segment_distance(corner, a, b) for a, b in zip(line, line[1:])) < reach for corner in route_polyline(site))
    return ObstacleField(buildings, decks, dict(source=document["source"], fetched=document["fetched"],
                                                corridor_m=document["corridor_m"], covered=covered))


class RouteHeights:
    """The heights to keep along one flown ground track (vdt_turn_course.plot_path), by distance along it."""

    def __init__(self, field, track, descent_slope, climb_slope=CLIMB_SLOPE, side=WING_SIDE_M, clearance=CLEARANCE_M,
                 *, approach_length_m=0., approach_side_m=WING_SIDE_M):
        self.field = field
        points = [(p[0], p[1]) for p in track]
        points = [p for i, p in enumerate(points) if i == 0 or hypot(p[0] - points[i - 1][0], p[1] - points[i - 1][1]) > 1e-6]
        self.points = points
        self.cumulative = [0.0]
        for a, b in zip(points, points[1:]):
            self.cumulative.append(self.cumulative[-1] + hypot(b[0] - a[0], b[1] - a[1]))
        self.length = self.cumulative[-1]
        count = max(2, ceil(self.length / STEP_M) + 1)
        self.stations = [self.length * k / (count - 1) for k in range(count)]
        floor, tops = [], []
        for s in self.stations:
            n, e = self.at(s)
            width = max(side, approach_side_m) if approach_length_m and self.length - s <= approach_length_m else side
            building = None if field.on_deck(n, e) else field.highest(n, e, width)
            tops.append(building)
            floor.append(building.top + clearance if building else 0.0)
        self.floor, self.tops = floor, tops
        # Climb in time for what is ahead, and come down from what is behind no faster than the plan descends.
        safe = list(floor)
        for k in range(1, count):
            safe[k] = max(safe[k], safe[k - 1] - descent_slope * (self.stations[k] - self.stations[k - 1]))
        for k in range(count - 2, -1, -1):
            safe[k] = max(safe[k], safe[k + 1] - climb_slope * (self.stations[k + 1] - self.stations[k]))
        self.safe = safe
        # The highest floor from each station to the end: what a reconversion over the last stretch must keep above.
        remaining = list(floor)
        for k in range(count - 2, -1, -1):
            remaining[k] = max(remaining[k], remaining[k + 1])
        self.remaining = remaining

    def at(self, s):
        """(north, east) at a distance along the track."""
        s = max(0.0, min(self.length, s))
        k = min(len(self.points) - 2, max(0, bisect_right(self.cumulative, s) - 1))
        a, b = self.points[k], self.points[k + 1]
        span = self.cumulative[k + 1] - self.cumulative[k]
        t = 0.0 if span <= 0 else (s - self.cumulative[k]) / span
        return a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])

    def _sample(self, values, s):
        s = max(0.0, min(self.length, s))
        position = s / self.length * (len(self.stations) - 1) if self.length else 0.0
        k = min(int(position), len(values) - 2)
        t = position - k
        return values[k] * (1 - t) + values[k + 1] * t

    def safe_at(self, s):
        return self._sample(self.safe, s)

    def highest_between(self, s0, s1):
        """The highest safe height from s0 to s1 along the track."""
        if not self.length:
            return self.safe[0]
        scale = (len(self.stations) - 1) / self.length
        k0 = max(0, min(len(self.safe) - 1, int(max(0.0, s0) * scale)))
        k1 = max(k0, min(len(self.safe) - 1, int(ceil(max(0.0, s1) * scale))))
        return max(self.safe[k0:k1 + 1])

    def remaining_at(self, s):
        """The highest floor from here to the end of the track (stations at or after s)."""
        s = max(0.0, min(self.length, s))
        k = min(len(self.stations) - 1, int(s / self.length * (len(self.stations) - 1))) if self.length else 0
        return self.remaining[k]

    def project(self, n, e, hint=None, window=600.0):
        """The distance along the track nearest a place (searched round `hint` when one is given)."""
        best, best_s = float("inf"), 0.0
        for k, (a, b) in enumerate(zip(self.points, self.points[1:])):
            if hint is not None and (self.cumulative[k + 1] < hint - window or self.cumulative[k] > hint + window):
                continue
            bn, be = b[0] - a[0], b[1] - a[1]
            length = bn * bn + be * be
            t = 0.0 if length <= 0 else max(0.0, min(1.0, ((n - a[0]) * bn + (e - a[1]) * be) / length))
            gap = hypot(n - a[0] - t * bn, e - a[1] - t * be)
            if gap < best:
                best, best_s = gap, self.cumulative[k] + t * (self.cumulative[k + 1] - self.cumulative[k])
        return best_s

    def summary(self):
        """What the setup and the result show: the tallest buildings under the track and where."""
        seen, tallest = set(), []
        for s, building in zip(self.stations, self.tops):
            if building is not None and id(building) not in seen:
                seen.add(id(building))
                tallest.append((building.top, s, building.name))
        tallest.sort(reverse=True)
        return [dict(height_m=round(top, 1), along_m=round(s), name=name) for top, s, name in tallest[:8]]


def hover_floor(field, n, e, goal_n, goal_e, side=HOVER_SIDE_M, clearance=CLEARANCE_M, step=10.0):
    """The height to keep moving on the rotors from a place to a goal (a pad): the highest building near the way,
    the decks excepted."""
    length = hypot(goal_n - n, goal_e - e)
    count = max(1, ceil(length / step))
    highest = 0.0
    for k in range(count + 1):
        pn, pe = n + (goal_n - n) * k / count, e + (goal_e - e) * k / count
        if field.on_deck(pn, pe):
            continue
        building = field.highest(pn, pe, side)
        if building is not None:
            highest = max(highest, building.top + clearance)
    return highest
