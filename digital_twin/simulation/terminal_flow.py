"""Passengers through a vertiport terminal, against the aircraft schedule the deck works to.

`vertiport_capacity` schedules aircraft on the deck. This puts the people on those aircraft through the terminal
floor laid out in `model_library.terminal_design`: departing passengers come in at the entrance some time before
their flight boards, use a kiosk, buy a coffee, shop, go to the restroom, show their ID, go through security, wait
in the lounge and are called to their stand's gate; arriving passengers come down from the deck at their gate and
leave. Every service is a queue in front of a placed facility (a person joins the shortest one of its kind); food
and drink, shops and restrooms are places people stay a while; seats are where they sit.

What it gives back, after several runs with different draws (the study this grew from ran 500 for capacity):
per facility the people served, waiting times and how busy it was; per part of the floor the people there, the
waiting, the floor occupancy and the study's congestion index D = wA*A/Amax + wB*B/Bmax + wC*C/Cmax over time;
per flight whether its passengers made it (and how late it would be if not); the money (food and drink, shops,
staff); passenger satisfaction; and every passenger's path through one run for the replay.

The aircraft schedule is not changed by the passengers -- a flight their lateness would delay is reported as such
-- so the deck's capacity stays the one `vertiport_capacity` computed. Walking follows the floor round what stands
on it (a grid at GRID_M, eight directions). Random draws only, no I/O.
"""
from __future__ import annotations

import heapq
import math
import random
from statistics import mean

from digital_twin.model_library import terminal_design as design_model

GRID_M = 0.5
# A floor under a large deck (the 여의도 storey is 182 x 128 m) is walked on a coarser grid: the distance fields the
# walkers follow are what the run spends its time on, and a metre is still finer than a person. A cell there is
# closed when any quarter of it lies on something, so nothing on the floor becomes a way through.
GRID_FINE_AREA_M2 = 8000.0
GRID_COARSE_M = 1.0
MAX_REPLICATIONS = 50
LATE_CAP_S = 600.0            # assumption: a flight waits at most this long for a passenger, then leaves without them
SLOT_STEP_S = 0.8             # how long a step forward in a queue is drawn to take
STATES = {"walk": 0, "queue": 1, "service": 2, "sit": 3, "stand": 4, "inside": 5, "gone": 6}


# ---- the floor as something to walk on ----------------------------------------------------------------------

class Floor:
    """The floor as a grid of walkable cells, with distance fields to every place people go."""

    def __init__(self, terminal):
        self.w, self.d = terminal["floor"]["width_m"], terminal["floor"]["depth_m"]
        self.g = GRID_M if self.w * self.d <= GRID_FINE_AREA_M2 else GRID_COARSE_M
        self.nx, self.ny = int(math.ceil(self.w / self.g)), int(math.ceil(self.d / self.g))
        self.blocked = bytearray(self.nx * self.ny)
        probes = ((0.0, 0.0),) if self.g == GRID_M else tuple((sx * self.g / 4, sy * self.g / 4) for sx in (-1, 1) for sy in (-1, 1))
        for item in terminal["facilities"]:
            if item["kind"] in ("queue_post",):
                continue
            ring = design_model.footprint(item)
            xs, ys = [p[0] for p in ring], [p[1] for p in ring]
            for i in range(max(0, self.col(min(xs))), min(self.nx, self.col(max(xs)) + 1)):
                for j in range(max(0, self.row(min(ys))), min(self.ny, self.row(max(ys)) + 1)):
                    x, y = self.centre(i, j)
                    if any(design_model._inside((x + dx, y + dy), ring) for dx, dy in probes):
                        self.blocked[j * self.nx + i] = 1
        self.fields = {}

    def col(self, x):
        return int((x + self.w / 2) / self.g)

    def row(self, y):
        return int((y + self.d / 2) / self.g)

    def centre(self, i, j):
        return (-self.w / 2 + (i + 0.5) * self.g, -self.d / 2 + (j + 0.5) * self.g)

    def cell(self, point):
        i = min(self.nx - 1, max(0, self.col(point[0])))
        j = min(self.ny - 1, max(0, self.row(point[1])))
        if not self.blocked[j * self.nx + i]:
            return i, j
        best = None                                  # nearest open cell to a point that lies on something
        for r in range(1, 12):
            for di in range(-r, r + 1):
                for dj in (-r, r) if abs(di) != r else range(-r, r + 1):
                    a, b = i + di, j + dj
                    if 0 <= a < self.nx and 0 <= b < self.ny and not self.blocked[b * self.nx + a]:
                        d = di * di + dj * dj
                        if best is None or d < best[0]:
                            best = (d, a, b)
            if best:
                return best[1], best[2]
        return i, j

    def field(self, target):
        key = (round(target[0], 2), round(target[1], 2))
        if key in self.fields:
            return self.fields[key]
        nx, ny = self.nx, self.ny
        dist = [math.inf] * (nx * ny)
        ti, tj = self.cell(target)
        dist[tj * nx + ti] = 0.0
        heap = [(0.0, ti, tj)]
        steps = [(1, 0, 1.0), (-1, 0, 1.0), (0, 1, 1.0), (0, -1, 1.0), (1, 1, 1.4142), (1, -1, 1.4142), (-1, 1, 1.4142), (-1, -1, 1.4142)]
        blocked = self.blocked
        while heap:
            d, i, j = heapq.heappop(heap)
            if d > dist[j * nx + i]:
                continue
            for di, dj, c in steps:
                a, b = i + di, j + dj
                if 0 <= a < nx and 0 <= b < ny and not blocked[b * nx + a]:
                    if di and dj and (blocked[j * nx + a] or blocked[b * nx + i]):
                        continue                     # no cutting a corner
                    nd = d + c
                    if nd < dist[b * nx + a]:
                        dist[b * nx + a] = nd
                        heapq.heappush(heap, (nd, a, b))
        self.fields[key] = dist
        return dist

    def path(self, start, target):
        """[(x, y), ...] from start to target round what stands on the floor, and its length in metres."""
        dist = self.field(target)
        nx = self.nx
        i, j = self.cell(start)
        if not math.isfinite(dist[j * nx + i]):
            return [start, target], math.dist(start, target)
        cells = [(i, j)]
        while dist[j * nx + i] > 0:
            best = None
            for di in (-1, 0, 1):
                for dj in (-1, 0, 1):
                    a, b = i + di, j + dj
                    if (di or dj) and 0 <= a < nx and 0 <= b < self.ny:
                        v = dist[b * nx + a]
                        if best is None or v < best[0]:
                            best = (v, a, b)
            if best is None or best[0] >= dist[j * nx + i]:
                break
            i, j = best[1], best[2]
            cells.append((i, j))
        points = [start] + [self.centre(a, b) for a, b in cells[1:-1]] + [target]
        simple = [points[0]]                         # keep only the turns
        for k in range(1, len(points) - 1):
            a, b, c = simple[-1], points[k], points[k + 1]
            if abs((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])) > 1e-6:
                simple.append(b)
        simple.append(points[-1])
        length = sum(math.dist(simple[k], simple[k + 1]) for k in range(len(simple) - 1))
        return simple, length


# ---- the run ------------------------------------------------------------------------------------------------

class Station:
    """One placed facility that serves people: its queue and its servers."""

    def __init__(self, item):
        self.item, self.kind = item, item["kind"]
        self.spec = design_model.KINDS[self.kind]
        self.servers = item.get("servers", 1)
        self.busy, self.queue = 0, []
        self.point = design_model.service_point(item)
        self.served, self.waits, self.busy_s, self.max_queue = 0, [], 0.0, 0


def _normal(rng, pair, low=0.0):
    m, s = pair
    return max(low, rng.gauss(m, s)) if s > 0 else max(low, m)


class Run:
    def __init__(self, terminal, flights, operations, rng, floor, record=False):
        self.t, self.flights, self.ops, self.rng, self.floor = terminal, flights, operations, rng, floor
        self.people = terminal["passengers"]
        self.heap, self.seq, self.now = [], 0, 0.0
        self.record = record
        self.stations = {}
        self.seats = {"fnb": [], "lounge": []}
        for item in terminal["facilities"]:
            role = design_model.KINDS[item["kind"]]["role"]
            if role in ("server", "dwell", "gate"):
                self.stations[item["id"]] = Station(item)
        by_kind = {}
        for station in self.stations.values():
            by_kind.setdefault(station.kind, []).append(station)
        self.by_kind = by_kind
        counters = by_kind.get("cafe_counter", [])
        for item in terminal["facilities"]:
            spec = design_model.KINDS[item["kind"]]
            if spec["role"] != "seats":
                continue
            # a table belongs to the café it is nearest; beam seats and sofas to the lounge
            area = "fnb" if item["kind"] == "table_set" and counters else "lounge"
            for sx, sz, facing in spec["seats_m"]:
                self.seats[area].append({"at": design_model.to_floor(item, (sx, sz)), "heading": (item["heading_deg"] + facing) % 360,
                                         "taken": False})
        doors = lambda kind: [Station(item) for item in terminal["facilities"] if item["kind"] == kind]
        self.entrances = doors("entrance")
        self.exits = doors("exit") or self.entrances
        self.gates = by_kind.get("gate", [])
        self.events = []                             # (time, area, +1/-1, waiting +1/-1)
        self.waits = {area: [] for area in design_model.AREAS}
        self.passengers, self.tracks = [], []
        self.flight_late = {}
        self.missed = 0
        self.fnb_visits = self.shop_buyers = 0

    # -- a small event kernel: a passenger is a generator of things to do --
    def at(self, time, fn):
        self.seq += 1
        heapq.heappush(self.heap, (time, self.seq, fn))

    def start(self, time, process):
        self.at(time, lambda: self.step(process, None))

    def step(self, process, value):
        try:
            command = process.send(value)
        except StopIteration:
            return
        what = command[0]
        if what == "wait":
            self.at(self.now + max(0.0, command[1]), lambda: self.step(process, None))
        elif what == "join":
            self._join(command[1], command[2], process)

    def run(self):
        while self.heap:
            self.now, _, fn = heapq.heappop(self.heap)
            fn()

    # -- tracks for the replay --
    def mark(self, person, state, point, time=None, heading=-1.0):
        if self.record:
            track = person["track"]
            track.extend((round(self.now if time is None else time, 1), round(point[0], 2), round(point[1], 2), STATES[state],
                          round(heading % 360, 1) if heading >= 0 else -1))
        person["at"] = point

    @staticmethod
    def facing(station):
        """The way someone waiting at or being served by a facility looks: at it."""
        return (station.item["heading_deg"] + 180.0) % 360

    def area_event(self, area, delta, waiting=0):
        if area:
            self.events.append((self.now, area, delta, waiting))

    # -- queues --
    def _choose(self, kind_or_station, person):
        if isinstance(kind_or_station, Station):
            return kind_or_station
        options = self.by_kind.get(kind_or_station, [])
        if not options:
            return None
        here = person["at"]
        return min(options, key=lambda s: (len(s.queue) + s.busy - s.servers, math.dist(here, s.point)))

    def _join(self, station, service_s, process):
        person = process.person
        station.queue.append((person, process, service_s, self.now))
        station.max_queue = max(station.max_queue, len(station.queue))
        area = station.spec.get("area")
        self.area_event(area, 0, +1)
        if station.busy < station.servers and station.queue[0][0] is person:
            self._serve(station)
        else:
            self.mark(person, "queue", design_model.queue_slot(station.item, len(station.queue) - 1), heading=self.facing(station))

    def _serve(self, station):
        person, process, service_s, joined = station.queue.pop(0)
        station.busy += 1
        wait = self.now - joined
        station.waits.append(wait)
        area = station.spec.get("area")
        if area:
            self.waits[area].append((self.now, wait))
        person["waits"].append(wait)
        self.area_event(area, +1, -1)
        look = self.facing(station)
        self.mark(person, "service", station.point, heading=look)
        for k, (other, _, _, _) in enumerate(station.queue):     # everyone behind takes a step forward
            if self.record:
                self.mark(other, "queue", design_model.queue_slot(station.item, k + 1), self.now, heading=look)
                self.mark(other, "queue", design_model.queue_slot(station.item, k), self.now + SLOT_STEP_S, heading=look)
        duration = service_s

        def done():
            self.area_event(area, -1)
            station.busy -= 1
            station.served += 1
            station.busy_s += duration
            if station.queue and station.busy < station.servers:
                self._serve(station)
            self.step(process, wait)
        self.at(self.now + duration, done)

    # -- moving --
    def walk(self, person, target, anchor=None):
        if anchor is not None:
            path, _ = self.floor.path(person["at"], anchor)
            if math.dist(path[-1], target) > 1e-6:
                path = path + [target]
        else:
            path, _ = self.floor.path(person["at"], target)
        speed = self.people["walk_mps"] * person["pace"]
        t = self.now
        self.mark(person, "walk", path[0], t)
        for a, b in zip(path, path[1:]):
            t += math.dist(a, b) / speed
            if self.record:
                person["track"].extend((round(t, 1), round(b[0], 2), round(b[1], 2), STATES["walk"], -1))
        person["at"] = target
        return t - self.now

    def take_seat(self, person, area):
        free = [s for s in self.seats[area] if not s["taken"]]
        if not free:
            return None
        seat = min(free, key=lambda s: math.dist(person["at"], s["at"]))
        seat["taken"] = True
        return seat

    # -- departing --
    def departing(self, person, flight):
        rng, p = self.rng, self.people
        call = flight["call_s"]
        screening_first = p["screening"] == "before_amenities"

        def need_after():
            """What is still needed after the optional stops: the walks and queues of screening and the gate."""
            need = 120.0
            if not person["screened"]:
                for kind in ("id_check", "security_lane"):
                    s = self._choose(kind, person)
                    if s:
                        need += math.dist(person["at"], s.point) * 1.3 / p["walk_mps"]
                        need += (len(s.queue) + 1) * s.item.get("service_s", [10, 0])[0] / max(1, s.servers)
            return need

        def screening():
            for kind in ("id_check", "security_lane"):
                station = self._choose(kind, person)
                if station is None:
                    continue
                yield ("wait", self.walk(person, design_model.queue_slot(station.item, len(station.queue)), station.point))
                yield ("join", station, _normal(rng, station.item["service_s"], 1.0))
                if kind == "security_lane":
                    through = design_model.to_floor(station.item, design_model.KINDS[kind]["through"])
                    person["at"] = through
                    self.mark(person, "walk", through, self.now + 2.0)
                    yield ("wait", 2.0)
            person["screened"] = True

        def stay(kind, share, minutes, area):
            if rng.random() >= share:
                return
            station = self._choose(kind, person)
            if station is None:
                return
            planned = _normal(rng, minutes) * 60.0
            room = call - self.now - need_after() - 60.0
            planned = min(planned, room)
            if planned < 30.0:
                return
            yield ("wait", self.walk(person, design_model.queue_slot(station.item, len(station.queue)), station.point))
            started = self.now
            if kind in ("cafe_counter",):
                yield ("join", station, _normal(rng, station.item["service_s"], 5.0))
                self.fnb_visits += 1
                self.area_event(area, +1)
                seat = self.take_seat(person, "fnb")
                if seat:
                    yield ("wait", self.walk(person, seat["at"]))
                    self.mark(person, "sit", seat["at"], heading=seat["heading"])
                else:
                    spot = self._near(station.point, 2.5)
                    yield ("wait", self.walk(person, spot, station.point))
                    self.mark(person, "stand", spot, heading=math.degrees(math.atan2(station.point[0] - spot[0], station.point[1] - spot[1])))
                yield ("wait", max(10.0, planned - (self.now - started)))
                if seat:
                    seat["taken"] = False
                self.area_event(area, -1)
            elif kind == "shop":
                self.area_event(area, +1)
                inside = design_model.to_floor(station.item, (rng.uniform(-1.4, 1.4), rng.uniform(-0.8, 0.8)))
                yield ("wait", self.walk(person, station.point))
                self.mark(person, "stand", inside, self.now + 3.0)
                yield ("wait", planned)
                self.area_event(area, -1)
                if rng.random() < self.t["economics"]["shop_buy_share"]:
                    self.shop_buyers += 1
                    self.mark(person, "walk", station.point)
                    yield ("join", station, _normal(rng, station.item["service_s"], 5.0))
            elif kind == "restroom":
                yield ("join", station, planned)       # a stall is the server; the visit is the service
            self.mark(person, "walk", person["at"])

        def amenities():
            yield from stay("cafe_counter", p["fnb_share"], p["fnb_min"], "fnb")
            yield from stay("shop", p["shop_share"], p["shop_min"], "shop")
            yield from stay("restroom", p["restroom_share"], p["restroom_min"], "restroom")

        def process():
            entrance = rng.choice(self.entrances) if self.entrances else None
            person["at"] = entrance.point if entrance else (0.0, 0.0)
            self.mark(person, "walk", person["at"])
            if rng.random() < p["kiosk_share"] and self.by_kind.get("kiosk"):
                station = self._choose("kiosk", person)
                yield ("wait", self.walk(person, design_model.queue_slot(station.item, len(station.queue)), station.point))
                yield ("join", station, _normal(rng, station.item["service_s"], 5.0))
            if screening_first:
                yield from screening()
                yield from amenities()
            else:
                yield from amenities()
                yield from screening()
            # the lounge, until the flight is called
            self.area_event("lounge", +1)
            seat = self.take_seat(person, "lounge")
            gate = self._gate_for(flight, person)
            if seat:
                yield ("wait", self.walk(person, seat["at"]))
                self.mark(person, "sit", seat["at"], heading=seat["heading"])
            else:
                spot = self._near(gate.point if gate else person["at"], 3.0)
                yield ("wait", self.walk(person, spot, gate.point if gate else None))
                self.mark(person, "stand", spot)
                person["unseated"] = True
            if self.now < call:
                yield ("wait", call - self.now)
            if seat:
                seat["taken"] = False
            self.area_event("lounge", -1)
            if gate:
                yield ("wait", self.walk(person, design_model.queue_slot(gate.item, len(gate.queue)), gate.point))
                yield ("join", gate, _normal(rng, gate.item["service_s"], 1.0))
                self.mark(person, "walk", gate.point)
            at_stand = self.now + p["deck_walk_s"]
            self.mark(person, "gone", person["at"], self.now + 1.0)
            late = at_stand - flight["ready_s"]
            if late > LATE_CAP_S:
                person["missed"] = True
                self.missed += 1
            else:
                self.flight_late[flight["key"]] = max(self.flight_late.get(flight["key"], 0.0), late)
        gen = process()
        gen_person = person
        gen = _Bound(gen, gen_person)
        return gen

    # -- arriving --
    def arriving(self, person, flight):
        rng, p = self.rng, self.people

        def process():
            gate = self._gate_for(flight, person)
            start = gate.point if gate else (self.exits[0].point if self.exits else (0.0, 0.0))
            person["at"] = start
            self.mark(person, "walk", start)
            self.area_event("arrivals", +1)
            if rng.random() < p["arrival_restroom_share"] and self.by_kind.get("restroom"):
                station = self._choose("restroom", person)
                yield ("wait", self.walk(person, design_model.queue_slot(station.item, len(station.queue)), station.point))
                yield ("join", station, _normal(rng, p["restroom_min"]) * 60.0 + 30.0)
            out = rng.choice(self.exits) if self.exits else None
            if out:
                yield ("wait", self.walk(person, out.point))
            self.area_event("arrivals", -1)
            self.mark(person, "gone", person["at"], self.now + 1.0)
        return _Bound(process(), person)

    def _gate_for(self, flight, person):
        named = [g for g in self.gates if g.item.get("stand") == flight["stand"]]
        if named:
            return named[0]
        if not self.gates:
            return None
        return min(self.gates, key=lambda g: math.dist(person["at"], g.point))

    def _near(self, point, radius):
        for _ in range(12):
            angle, r = self.rng.uniform(0, 2 * math.pi), self.rng.uniform(0.6, radius)
            candidate = (point[0] + r * math.cos(angle), point[1] + r * math.sin(angle))
            i, j = self.floor.col(candidate[0]), self.floor.row(candidate[1])
            if 0 <= i < self.floor.nx and 0 <= j < self.floor.ny and not self.floor.blocked[j * self.floor.nx + i]:
                return candidate
        return point


class _Bound:
    """A passenger's generator, carrying the passenger (the kernel needs both)."""

    def __init__(self, gen, person):
        self.gen, self.person = gen, person

    def send(self, value):
        return self.gen.send(value)


# ---- what is reported -----------------------------------------------------------------------------------------

def _areas_m2(terminal):
    """The floor each area is taken to have: what stands in it with AROUND_M of room round each."""
    out = {area: 0.0 for area in design_model.AREAS}
    counters = any(item["kind"] == "cafe_counter" for item in terminal["facilities"])
    for item in terminal["facilities"]:
        spec = design_model.KINDS[item["kind"]]
        area = spec.get("area")
        if spec["role"] == "seats":
            area = "fnb" if item["kind"] == "table_set" and counters else "lounge"
        if item["kind"] in ("entrance", "exit"):
            area = "arrivals" if item["kind"] == "exit" else "checkin"
        if not area:
            continue
        w, d = spec["size"]
        out[area] += (w + 2 * AROUND) * (d + 2 * AROUND)
    return out


AROUND = design_model.AROUND_M


def _series(run, window, bin_s, areas_m2, congestion):
    bins = max(1, int(math.ceil(window[1] - window[0]) / bin_s))
    t0 = window[0]
    occupants = {area: [0.0] * bins for area in design_model.AREAS}
    waiting = {area: [0.0] * bins for area in design_model.AREAS}
    level = {area: 0 for area in design_model.AREAS}
    queued = {area: 0 for area in design_model.AREAS}
    events = sorted(run.events)
    k = 0
    for b in range(bins):
        end = t0 + (b + 1) * bin_s
        peak_o = {area: level[area] + queued[area] for area in level}
        peak_q = dict(queued)
        while k < len(events) and events[k][0] < end:
            _, area, delta, wq = events[k]
            level[area] += delta
            queued[area] += wq
            peak_o[area] = max(peak_o[area], level[area] + queued[area])
            peak_q[area] = max(peak_q[area], queued[area])
            k += 1
        for area in level:
            occupants[area][b] = peak_o[area]
            waiting[area][b] = peak_q[area]
    wait_s = {area: [0.0] * bins for area in design_model.AREAS}
    for area, items in run.waits.items():
        sums, counts = [0.0] * bins, [0] * bins
        for t, w in items:
            b = int((t - t0) // bin_s)
            if 0 <= b < bins:
                sums[b] += w
                counts[b] += 1
        wait_s[area] = [sums[b] / counts[b] if counts[b] else 0.0 for b in range(bins)]
    return occupants, waiting, wait_s, bins


def simulate(terminal, flights, operations, *, replications=10, seed=1, window=None):
    """Run the terminal `replications` times against these aircraft (vertiport_capacity's timeline flights)."""
    replications = max(1, min(MAX_REPLICATIONS, int(replications)))
    floor = Floor(terminal)
    board_s = next((step["seconds"] for step in operations["turnaround"] if step["id"] == "board"), 180.0)
    deboard_s = next((step["seconds"] for step in operations["turnaround"] if step["id"] == "deboard"), 120.0)
    seats, load = operations["seats"], operations["load_factor"]
    p = terminal["passengers"]
    window = window or (0.0, max([f.get("ready_s") or 0.0 for f in flights] + [3600.0]))
    plan = []
    for index, flight in enumerate(flights):
        key = f"{flight['aircraft']}@{index}"
        if flight.get("ready_s") is not None and flight.get("at_stand_s") is not None:
            # Boarding ends with the turnaround; a hold for departure after it is not boarding time.
            board_start = flight["ready_s"] - operations.get("departure_hold_s", 0.0) - board_s
            plan.append({"key": key, "aircraft": flight["aircraft"], "stand": flight["stand"], "ready_s": flight["ready_s"],
                         "board_s": board_start, "call_s": board_start - p["boarding_call_min"] * 60.0,
                         "arrive": not flight.get("initial") and flight.get("landing_s") is not None,
                         "at_stand_s": flight["at_stand_s"]})
    runs = []
    for r in range(replications):
        rng = random.Random(seed * 1000 + r)
        run = Run(terminal, plan, operations, rng, floor, record=(r == 0))
        count = 0
        for flight in plan:
            departing = sum(1 for _ in range(seats) if rng.random() < load)
            arriving = sum(1 for _ in range(seats) if rng.random() < load) if flight["arrive"] else 0
            for k in range(departing):
                person = {"id": f"P{count + 1}", "flight": flight["key"], "dir": "dep", "waits": [], "track": [], "screened": False,
                          "pace": rng.uniform(0.85, 1.15), "cast": rng.randrange(1 << 16)}
                count += 1
                arrive_at = flight["board_s"] - max(3.0, _normal(rng, p["arrive_before_min"], 3.0)) * 60.0
                run.passengers.append(person)
                run.start(arrive_at, run.departing(person, flight))
            for k in range(arriving):
                person = {"id": f"P{count + 1}", "flight": flight["key"], "dir": "arr", "waits": [], "track": [],
                          "pace": rng.uniform(0.85, 1.15), "cast": rng.randrange(1 << 16)}
                count += 1
                down = flight["at_stand_s"] + deboard_s * (k + 1) / (arriving + 1) + p["deck_walk_s"]
                run.passengers.append(person)
                run.start(down, run.arriving(person, flight))
        run.run()
        runs.append(run)
    return _report(terminal, plan, runs, window, operations)


def _ci(values):
    if not values:
        return {"mean": 0.0, "ci95": 0.0}
    m = mean(values)
    if len(values) < 2:
        return {"mean": round(m, 3), "ci95": 0.0}
    sd = math.sqrt(sum((v - m) ** 2 for v in values) / (len(values) - 1))
    return {"mean": round(m, 3), "ci95": round(1.96 * sd / math.sqrt(len(values)), 3)}


def _report(terminal, plan, runs, window, operations):
    congestion = terminal["congestion"]
    bin_s = congestion["bin_s"]
    areas_m2 = _areas_m2(terminal)
    space = congestion["space_per_person_m2"]
    wa, wb, wc = congestion["weights"]
    # time series, averaged over the runs
    per_run = [_series(run, window, bin_s, areas_m2, congestion) for run in runs]
    bins = per_run[0][3]
    series = {}
    for area in design_model.AREAS:
        occ = [mean(r[0][area][b] for r in per_run) for b in range(bins)]
        que = [mean(r[1][area][b] for r in per_run) for b in range(bins)]
        wai = [mean(r[2][area][b] for r in per_run) for b in range(bins)]
        m2 = areas_m2[area]
        ratio = [o * space / m2 if m2 > 0 else 0.0 for o in occ]
        a_max, b_max, c_max = max(occ) or 1.0, max(wai) or 1.0, max(ratio) or 1.0
        index = [wa * o / a_max + wb * w / b_max + wc * c / c_max for o, w, c in zip(occ, wai, ratio)]
        series[area] = {"occupants": [round(v, 2) for v in occ], "queue": [round(v, 2) for v in que],
                        "wait_s": [round(v, 1) for v in wai], "occupancy": [round(v, 3) for v in ratio],
                        "congestion": [round(v, 3) for v in index]}
    areas = []
    for area, label in design_model.AREAS.items():
        s = series[area]
        waits = [w for run in runs for _, w in run.waits[area]]
        areas.append({"id": area, "label": label, "area_m2": round(areas_m2[area], 1),
                      "mean_occupants": round(mean(s["occupants"]), 2) if s["occupants"] else 0.0,
                      "max_occupants": round(max(s["occupants"]), 2) if s["occupants"] else 0.0,
                      "mean_wait_s": round(mean(waits), 1) if waits else 0.0,
                      "max_wait_s": round(max(waits), 1) if waits else 0.0,
                      "mean_occupancy": round(mean(s["occupancy"]), 3) if s["occupancy"] else 0.0,
                      "max_occupancy": round(max(s["occupancy"]), 3) if s["occupancy"] else 0.0,
                      "very_congested_share": round(sum(1 for v in s["congestion"] if v >= congestion["very_congested"])
                                                    / max(1, len(s["congestion"])), 3),
                      "m2_per_person_at_peak": round(areas_m2[area] / max(s["occupants"]), 1) if s["occupants"] and max(s["occupants"]) > 0 else None})
    facilities = []
    hours = max(1e-9, (window[1] - window[0]) / 3600.0)
    for ident, station in runs[0].stations.items():
        waits = [w for run in runs for w in run.stations[ident].waits]
        facilities.append({"id": ident, "kind": station.kind, "label": station.spec["label"], "servers": station.servers,
                           "served": round(mean(run.stations[ident].served for run in runs), 1),
                           "mean_wait_s": round(mean(waits), 1) if waits else 0.0,
                           "p95_wait_s": round(sorted(waits)[int(0.95 * (len(waits) - 1))], 1) if waits else 0.0,
                           "max_wait_s": round(max(waits), 1) if waits else 0.0,
                           "max_queue": max(run.stations[ident].max_queue for run in runs),
                           "utilization": round(mean(run.stations[ident].busy_s for run in runs)
                                                / (station.servers * hours * 3600.0), 3)})
    # flights: how late the passengers would make them
    flights = []
    for flight in plan:
        lates = [run.flight_late.get(flight["key"]) for run in runs]
        lates = [v for v in lates if v is not None]
        late = mean(lates) if lates else 0.0
        flights.append({"key": flight["key"], "aircraft": flight["aircraft"], "stand": flight["stand"],
                        "ready_s": round(flight["ready_s"], 1), "late_s": round(max(0.0, late), 1)})
    economics = terminal["economics"]
    staffed = sum(station.servers for station in runs[0].stations.values() if station.spec.get("staffed"))
    kiosks = sum(station.servers for station in runs[0].stations.values() if station.kind == "kiosk")
    money = {
        "fnb": _ci([run.fnb_visits * economics["fnb_spend"] for run in runs]),
        "shop": _ci([run.shop_buyers * economics["shop_spend"] for run in runs]),
        "staff": round(staffed * hours * economics["staff_per_hour"]),
        "kiosks": round(kiosks * hours * economics["kiosk_per_hour"]),
    }
    money["net"] = round(money["fnb"]["mean"] + money["shop"]["mean"] - money["staff"] - money["kiosks"])

    def satisfaction(person):
        score = 100.0
        for w in person["waits"]:
            score -= max(0.0, w / 60.0 - economics["satisfied_wait_min"]) * 4.0
        if person.get("unseated"):
            score -= 5.0
        if person.get("missed"):
            score -= 60.0
        return max(0.0, min(100.0, score))
    summary = {
        "passengers": _ci([len(run.passengers) for run in runs]),
        "departing": _ci([sum(1 for p in run.passengers if p["dir"] == "dep") for run in runs]),
        "arriving": _ci([sum(1 for p in run.passengers if p["dir"] == "arr") for run in runs]),
        "satisfaction": _ci([mean(satisfaction(p) for p in run.passengers) if run.passengers else 100.0 for run in runs]),
        "missed": _ci([run.missed for run in runs]),
        "late_flights": _ci([sum(1 for v in run.flight_late.values() if v > 0) for run in runs]),
        "mean_wait_s": _ci([mean(w for p in run.passengers for w in p["waits"]) if any(p["waits"] for p in run.passengers) else 0.0
                            for run in runs]),
        "replications": len(runs),
    }
    worst = max(areas, key=lambda a: (a["very_congested_share"], a["mean_wait_s"]))
    summary["bottleneck"] = {"area": worst["id"], "label": worst["label"], "mean_wait_s": worst["mean_wait_s"],
                             "very_congested_share": worst["very_congested_share"]}
    first = runs[0]
    replay = {"states": list(STATES), "passengers": [
        {"id": p["id"], "dir": p["dir"], "flight": p["flight"], "cast": p["cast"], "track": p["track"]}
        for p in first.passengers if p["track"]]}
    return {"schema_version": 1, "window_s": [round(window[0], 1), round(window[1], 1)], "bin_s": bin_s,
            "summary": summary, "areas": areas, "facilities": facilities, "series": series,
            "flights": flights, "economics": money, "replay": replay}
