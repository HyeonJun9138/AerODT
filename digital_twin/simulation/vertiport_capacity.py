"""How many aircraft a vertiport deck can turn around, found by running it full.

Given a hand-drawn design (`model_library.vertiport_design`) and an operating
procedure, this schedules arrivals, taxi movements, the turnaround at the stand
and departures one after another, always as early as the deck's resources
allow, for a set number of hours. Demand is either unlimited (the answer is the
deck's capacity) or a fixed number of arrivals an hour (the answer is how well
the deck keeps up).

It is a scheduling calculation, not a flight simulation: aircraft appear at the
FATO and leave from it, taxi at one speed along the drawn links, and nothing is
random. The same input always gives the same result.

Resources and what holds them:
  FATO    from the start of a landing until the aircraft taxies off it, and
          from the moment a departure rolls onto it until it has lifted clear,
          each followed by `fato_buffer_s`.
  stand   reserved before landing until the departure and stand buffer clear it.
  link    a single lane in either direction. Links meeting at a junction or
          crossing on the drawing exclude each other during traversal.
          Under `one_at_a_time` all taxi movements also share one calendar.
"""
from __future__ import annotations

import math
from bisect import bisect_right, insort

from digital_twin.model_library import vertiport_design

SCHEMA_VERSION = 1
PRIORITIES = {"arrival_first": "도착 우선", "departure_first": "출발 우선", "fifo": "먼저 요청한 순서"}
GROUND_RULES = {"one_per_link": "링크와 교차점마다 한 대", "one_at_a_time": "지상 이동은 한 대씩"}
FATO_RULES = {"independent": "FATO마다 따로", "one_at_a_time": "한 번에 한 FATO만"}
DEFAULT_TURNAROUND = (
    {"id": "deboard", "label": "하기", "seconds": 120.0, "charger": False},
    {"id": "check", "label": "점검", "seconds": 60.0, "charger": False},
    {"id": "charge", "label": "충전", "seconds": 600.0, "charger": True},
    {"id": "board", "label": "탑승", "seconds": 180.0, "charger": False},
)
DEFAULT_OPERATIONS = {
    "hours": 16.0,
    "turnaround": [dict(step) for step in DEFAULT_TURNAROUND],
    "landing_s": 60.0,
    "takeoff_s": 45.0,
    "fato_buffer_s": 15.0,
    "stand_buffer_s": 30.0,
    "taxi_speed_mps": 1.5,
    "priority": "arrival_first",
    "ground_rule": "one_per_link",
    "fato_rule": "independent",
    "initial_aircraft": 0,
    "initial_ready_s": 0.0,
    # Which stands already hold an aircraft when the day starts, and when each one's turnaround is done:
    # [{'stand': 'G1', 'ready_s': 0.0}, ...]. None keeps the older rule: the first `initial_aircraft` stands,
    # all done at `initial_ready_s`.
    "initial_stands": None,
    # After its turnaround an aircraft waits this long at the stand before it may taxi out (doors shut, clearance).
    "departure_hold_s": 0.0,
    # With a set demand, an arrival that would have to wait longer than this in the air for a pad and a stand goes
    # elsewhere instead (counted as diverted). None: it waits however long it takes.
    "max_hold_s": None,
    "demand_per_hour": None,
    "seats": 4,
    "load_factor": 0.8,
}
# Assumed figures a user is expected to replace; won.
DEFAULT_FEES = {
    "currency": "KRW",
    "landing_fee": 30000.0,
    "parking_fee_per_min": 500.0,
    "parking_free_min": 10.0,
    "charging_price_per_kwh": 300.0,
    "energy_per_turn_kwh": 60.0,
    "passenger_fee": 3000.0,
}
MAX_STEPS = 12
_EPS = 1e-6


def _number(raw, field, low, high, default):
    if raw is None:
        return default
    if isinstance(raw, bool) or not isinstance(raw, (int, float)) or not math.isfinite(raw):
        raise ValueError(f"{field}: number expected")
    if not low <= raw <= high:
        raise ValueError(f"{field}: must be between {low:g} and {high:g}")
    return float(raw)


def _choice(raw, field, allowed, default):
    if raw is None:
        return default
    if raw not in allowed:
        raise ValueError(f"{field}: one of {', '.join(allowed)}")
    return raw


def validate_operations(raw=None):
    raw = raw or {}
    if not isinstance(raw, dict):
        raise ValueError("operations: object expected")
    d = DEFAULT_OPERATIONS
    steps_raw = raw.get("turnaround", d["turnaround"])
    if not isinstance(steps_raw, list) or not 1 <= len(steps_raw) <= MAX_STEPS:
        raise ValueError(f"turnaround: 1 to {MAX_STEPS} steps expected")
    steps = []
    for index, step in enumerate(steps_raw):
        field = f"turnaround[{index}]"
        if not isinstance(step, dict):
            raise ValueError(f"{field}: object expected")
        label = step.get("label", "")
        if not isinstance(label, str) or not 1 <= len(label.strip()) <= 30:
            raise ValueError(f"{field}.label: 1-30 characters expected")
        charger = step.get("charger", False)
        if not isinstance(charger, bool):
            raise ValueError(f"{field}.charger: true or false expected")
        steps.append({"id": str(step.get("id") or f"step{index + 1}")[:20], "label": label.strip(),
                      "seconds": _number(step.get("seconds"), f"{field}.seconds", 0, 7200, 0.0), "charger": charger})
    demand = raw.get("demand_per_hour", d["demand_per_hour"])
    initial = raw.get("initial_aircraft", d["initial_aircraft"])
    if isinstance(initial, bool) or not isinstance(initial, int) or not 0 <= initial <= vertiport_design.MAX_STANDS:
        raise ValueError(f"initial_aircraft: whole number from 0 to {vertiport_design.MAX_STANDS}")
    seats = raw.get("seats", d["seats"])
    if isinstance(seats, bool) or not isinstance(seats, int) or not 1 <= seats <= 30:
        raise ValueError("seats: whole number from 1 to 30")
    ground_rule = raw.get("ground_rule")
    if ground_rule == "free":  # Older saved studies used an unrestricted taxi network.
        ground_rule = "one_per_link"
    parked = raw.get("initial_stands", d["initial_stands"])
    if parked is not None:
        if not isinstance(parked, list) or len(parked) > vertiport_design.MAX_STANDS:
            raise ValueError(f"initial_stands: list of at most {vertiport_design.MAX_STANDS} expected")
        seen, out = set(), []
        for index, item in enumerate(parked):
            field = f"initial_stands[{index}]"
            stand = item.get("stand") if isinstance(item, dict) else None
            if not isinstance(stand, str) or not 1 <= len(stand) <= 12:
                raise ValueError(f"{field}.stand: a stand id expected")
            if stand in seen:
                raise ValueError(f"{field}.stand: '{stand}' is listed twice")
            seen.add(stand)
            out.append({"stand": stand, "ready_s": _number(item.get("ready_s"), f"{field}.ready_s", 0, 7200, 0.0)})
        parked = out
        initial = len(out)
    max_hold = raw.get("max_hold_s", d["max_hold_s"])
    return {
        "hours": _number(raw.get("hours"), "hours", 1, 24, d["hours"]),
        "turnaround": steps,
        "landing_s": _number(raw.get("landing_s"), "landing_s", 5, 900, d["landing_s"]),
        "takeoff_s": _number(raw.get("takeoff_s"), "takeoff_s", 5, 900, d["takeoff_s"]),
        "fato_buffer_s": _number(raw.get("fato_buffer_s"), "fato_buffer_s", 0, 600, d["fato_buffer_s"]),
        "stand_buffer_s": _number(raw.get("stand_buffer_s"), "stand_buffer_s", 0, 600, d["stand_buffer_s"]),
        "taxi_speed_mps": _number(raw.get("taxi_speed_mps"), "taxi_speed_mps", 0.2, 15, d["taxi_speed_mps"]),
        "priority": _choice(raw.get("priority"), "priority", PRIORITIES, d["priority"]),
        "ground_rule": _choice(ground_rule, "ground_rule", GROUND_RULES, d["ground_rule"]),
        "fato_rule": _choice(raw.get("fato_rule"), "fato_rule", FATO_RULES, d["fato_rule"]),
        "initial_aircraft": initial,
        "initial_ready_s": _number(raw.get("initial_ready_s"), "initial_ready_s", 0, 7200, d["initial_ready_s"]),
        "initial_stands": parked,
        "departure_hold_s": _number(raw.get("departure_hold_s"), "departure_hold_s", 0, 3600, d["departure_hold_s"]),
        "max_hold_s": None if max_hold is None else _number(max_hold, "max_hold_s", 0, 14400, None),
        "demand_per_hour": None if demand is None else _number(demand, "demand_per_hour", 0.1, 600, None),
        "seats": seats,
        "load_factor": _number(raw.get("load_factor"), "load_factor", 0, 1, d["load_factor"]),
    }


def validate_fees(raw=None):
    raw = raw or {}
    if not isinstance(raw, dict):
        raise ValueError("fees: object expected")
    d = DEFAULT_FEES
    currency = raw.get("currency", d["currency"])
    if not isinstance(currency, str) or not 1 <= len(currency) <= 8:
        raise ValueError("fees.currency: short text expected")
    out = {"currency": currency}
    for key in ("landing_fee", "parking_fee_per_min", "parking_free_min", "charging_price_per_kwh",
                "energy_per_turn_kwh", "passenger_fee"):
        out[key] = _number(raw.get(key), f"fees.{key}", 0, 1e9, d[key])
    return out


class _Calendar:
    """Busy intervals of one resource, kept sorted; a new one goes in the first gap that fits."""

    __slots__ = ("busy",)

    def __init__(self):
        self.busy = []

    def earliest(self, start, duration):
        """The earliest moment at or after `start` with `duration` seconds free."""
        at = start
        index = bisect_right(self.busy, (start, math.inf))
        if index:
            at = max(at, self.busy[index - 1][1])
        while index < len(self.busy):
            begin, end = self.busy[index]
            if begin >= at + duration - _EPS:
                break
            at = end
            index += 1
        return at

    def add(self, start, end):
        if end <= start:
            return
        insort(self.busy, (start, end))

    def total(self, until):
        return sum(max(0.0, min(end, until) - max(0.0, begin)) for begin, end in self.busy)


def _links_meet(a, b, c, d):
    """Closed line segments, including a drawn X, T, or collinear overlap."""
    for axis in ("x", "y"):
        if max(a[axis], b[axis]) < min(c[axis], d[axis]) or max(c[axis], d[axis]) < min(a[axis], b[axis]):
            return False

    def side(p, q, r):
        cross = (q["x"] - p["x"]) * (r["y"] - p["y"]) - (q["y"] - p["y"]) * (r["x"] - p["x"])
        return 1 if cross > 1e-8 else -1 if cross < -1e-8 else 0

    return side(a, b, c) * side(a, b, d) <= 0 and side(c, d, a) * side(c, d, b) <= 0


class _Deck:
    def __init__(self, design, operations):
        self.design, self.ops = design, operations
        speed = operations["taxi_speed_mps"]
        self.clearance_s = design["vehicle_d_m"] / speed
        network = vertiport_design.graph(design)
        self.landing = [f["id"] for f in design["fatos"] if f["role"] in ("landing", "both")]
        self.takeoff = [f["id"] for f in design["fatos"] if f["role"] in ("takeoff", "both")]
        charging = any(step["charger"] and step["seconds"] > 0 for step in operations["turnaround"])
        self.unserved = [s["id"] for s in design["stands"] if charging and not s["charger"]]
        self.stands = [s["id"] for s in design["stands"] if not (charging and not s["charger"])]
        if not self.stands:
            raise ValueError("design: 충전 단계가 있는데 충전기가 있는 주기장이 없습니다")
        self.link = {link["id"]: _Calendar() for link in design["links"]}
        self.ground = _Calendar()
        self.link_runs = {link["id"]: 0 for link in design["links"]}
        located = vertiport_design.points(design)
        segments = [(link["id"], located[link["from"]], located[link["to"]]) for link in design["links"]]
        self.conflicts = {link_id: [self.link[link_id]] for link_id in self.link}
        for i, (first, a, b) in enumerate(segments):
            for second, c, d in segments[i + 1:]:
                if _links_meet(a, b, c, d):
                    self.conflicts[first].append(self.link[second])
                    self.conflicts[second].append(self.link[first])
        self.paths = {}
        for stand in self.stands:
            for fato in self.landing:
                path = vertiport_design.taxi_path(design, fato, stand, network)
                if path is not None:
                    self.paths[(fato, stand)] = self._legs(path, speed)
            for fato in self.takeoff:
                path = vertiport_design.taxi_path(design, stand, fato, network)
                if path is not None:
                    self.paths[(stand, fato)] = self._legs(path, speed)
        self.stands = [stand for stand in self.stands
                       if any((f, stand) in self.paths for f in self.landing)
                       and any((stand, f) in self.paths for f in self.takeoff)]
        if not self.stands:
            raise ValueError("design: 착륙 FATO에서 진입하여 이륙 FATO로 나갈 수 있는 주기장이 없습니다")
        self.landing = [f for f in self.landing if any((f, s) in self.paths for s in self.stands)]
        self.takeoff = [f for f in self.takeoff if any((s, f) in self.paths for s in self.stands)]
        self.lone_fato = len(set(self.landing + self.takeoff)) == 1
        shared = operations["fato_rule"] == "one_at_a_time"
        one_fato = _Calendar()
        self.fato = {f["id"]: one_fato if shared else _Calendar() for f in design["fatos"]}
        self.fato_use = {f["id"]: _Calendar() for f in design["fatos"]}

    def _legs(self, path, speed):
        legs, claims, offset = [], {}, 0.0
        for link_id, origin, target, length in path:
            duration = length / speed
            legs.append((link_id, origin, target, offset, duration))
            # The whole segment is an exclusive block. Allow a vehicle length
            # to clear a shared endpoint before another aircraft enters it.
            for calendar in self.conflicts[link_id]:
                spans = claims.setdefault(calendar, [])
                begin, end = offset - self.clearance_s, offset + duration + self.clearance_s
                if spans and begin <= spans[-1][1]:
                    begin = spans.pop()[0]
                spans.append((begin, end))
            offset += duration
        windows = [(cal, begin, end - begin) for cal, spans in claims.items() for begin, end in spans]
        if self.ops["ground_rule"] == "one_at_a_time":
            windows.append((self.ground, 0.0, offset))
        return {"legs": legs, "duration": offset, "claims": windows, "earliest_start": 0.0,
                "nodes": [path[0][1]] + [leg[2] for leg in path]}

    def taxi_start(self, path, earliest, extra=()):
        """Earliest taxi start at or after `earliest` with the links free, plus any
        `extra` (calendar, offset, duration) that must be free in step with it."""
        claims = [*extra, *path["claims"]]
        # Reservations only accumulate, and successive requests using this
        # directed pad-to-stand route have nondecreasing release times.
        start = max(path["earliest_start"], earliest)
        while True:
            moved = False
            for calendar, offset, duration in claims:
                at = calendar.earliest(start + offset, duration)
                if at > start + offset + _EPS:
                    start, moved = at - offset, True
            if not moved:
                path["earliest_start"] = start
                return start

    def commit_taxi(self, path, start):
        for link_id, _, _, offset, duration in path["legs"]:
            self.link_runs[link_id] += 1
            self.link[link_id].add(start + offset, start + offset + max(duration, _EPS))
        if self.ops["ground_rule"] == "one_at_a_time":
            self.ground.add(start, start + path["duration"])


def _fato_bound(deck, ops):
    """Turnarounds an hour the FATOs alone could carry."""
    shortest_in = min(deck.paths[(f, s)]["duration"] for s in deck.stands for f in deck.landing if (f, s) in deck.paths)
    shortest_out = min(deck.paths[(s, f)]["duration"] for s in deck.stands for f in deck.takeoff if (s, f) in deck.paths)
    landing = ops["landing_s"] + ops["fato_buffer_s"] + min(deck.clearance_s, shortest_in)
    approach = shortest_out if deck.lone_fato else min(deck.clearance_s, shortest_out)
    takeoff = ops["takeoff_s"] + ops["fato_buffer_s"] + approach
    if ops["fato_rule"] == "one_at_a_time":
        return 3600.0 / (landing + takeoff) if deck.landing and deck.takeoff else 0.0
    both = len(set(deck.landing) & set(deck.takeoff))
    only_landing, only_takeoff = len(deck.landing) - both, len(deck.takeoff) - both
    if not deck.landing or not deck.takeoff:
        return 0.0
    cap_l, cap_t, pool = only_landing * 3600.0 / landing, only_takeoff * 3600.0 / takeoff, both * 3600.0
    low, high = 0.0, cap_l + cap_t + pool / min(landing, takeoff) + 1.0
    for _ in range(60):
        mid = (low + high) / 2
        need = max(0.0, mid - cap_l) * landing + max(0.0, mid - cap_t) * takeoff
        low, high = (mid, high) if need <= pool else (low, mid)
    return low


def analyze(design, operations=None, fees=None):
    """The schedule a full deck works to and what it adds up to. Raises ValueError
    when the design cannot be operated; `vertiport_design.check` says why."""
    design = vertiport_design.validate(design)
    ops = validate_operations(operations)
    fees = validate_fees(fees)
    checks = vertiport_design.check(design)
    errors = [item for item in checks if item["level"] == "error"]
    if errors:
        raise ValueError("design: " + errors[0]["message"])
    deck = _Deck(design, ops)
    horizon = ops["hours"] * 3600.0
    landing_s, takeoff_s, buffer_s = ops["landing_s"], ops["takeoff_s"], ops["fato_buffer_s"]
    turn_s = sum(step["seconds"] for step in ops["turnaround"])
    hold_s = ops["departure_hold_s"]
    interval = 3600.0 / ops["demand_per_hour"] if ops["demand_per_hour"] else None
    max_hold = ops["max_hold_s"] if interval is not None else None

    stand_free = {stand: 0.0 for stand in deck.stands}   # None while an aircraft with no departure yet holds it
    parked, flights, sequence, diverted = [], [], 0, []
    # The aircraft already on the deck: on the stands named (a stand this deck cannot use is reported, not filled),
    # or, as studies saved before stands could be named, on the first stands.
    if ops["initial_stands"] is not None:
        starting = [(item["stand"], item["ready_s"]) for item in ops["initial_stands"] if item["stand"] in stand_free]
        unplaced = [item["stand"] for item in ops["initial_stands"] if item["stand"] not in stand_free]
    else:
        starting = [(stand, ops["initial_ready_s"]) for stand in deck.stands[:ops["initial_aircraft"]]]
        unplaced = []
    for stand, ready in starting:
        sequence += 1
        flight = {"aircraft": f"A{sequence:03d}", "stand": stand, "initial": True, "arrival_fato": None,
                  "requested_s": None, "landing_s": None, "taxi_in_s": None, "at_stand_s": 0.0,
                  "ready_s": ready + hold_s, "taxi_in_nodes": None}
        flights.append(flight)
        parked.append(flight)
        stand_free[stand] = None
    arrival_request, offered = 0.0, 0

    def arrival_plan():
        if interval is not None and arrival_request >= horizon:
            return None
        best = None
        for stand, free_at in stand_free.items():
            if free_at is None:
                continue
            for fato in deck.landing:
                path = deck.paths.get((fato, stand))
                if path is None:
                    continue
                calendar = deck.fato[fato]
                clear_s = min(deck.clearance_s, path["duration"])
                # Reserve stand, pad and complete taxi route together. Any wait
                # happens before landing, so traffic never queues on a junction.
                earliest = max(arrival_request, free_at) + landing_s
                lower_bound = max(earliest, path["earliest_start"])
                if best and (lower_bound - landing_s, lower_bound + path["duration"]) >= best["key"]:
                    continue
                taxi = deck.taxi_start(path, earliest, ((calendar, -landing_s, landing_s + clear_s + buffer_s),))
                landing = taxi - landing_s
                key = (landing, taxi + path["duration"])
                if best is None or key < best["key"]:
                    best = {"key": key, "kind": "arrival", "fato": fato, "stand": stand, "path": path,
                            "fato_start": landing, "pad_end": taxi + clear_s, "taxi": taxi, "requested": arrival_request}
        return best

    def departure_plan():
        best = None
        for flight in parked:
            for fato in deck.takeoff:
                path = deck.paths.get((flight["stand"], fato))
                if path is None:
                    continue
                earliest = max(path["earliest_start"], flight["ready_s"])
                if best and (earliest + path["duration"], flight["ready_s"]) >= best["key"]:
                    continue
                # On a lone mixed pad, a dispatched departure owns the pad
                # through liftoff. An arrival cannot slip in front of it.
                approach = path["duration"] if deck.lone_fato else min(deck.clearance_s, path["duration"])
                offset = path["duration"] - approach
                taxi = deck.taxi_start(path, flight["ready_s"], ((deck.fato[fato], offset, approach + takeoff_s + buffer_s),))
                key = (taxi + path["duration"], flight["ready_s"])
                if best is None or key < best["key"]:
                    best = {"key": key, "kind": "departure", "fato": fato, "flight": flight, "path": path,
                            "fato_start": taxi + path["duration"], "pad_start": taxi + offset,
                            "taxi": taxi, "requested": flight["ready_s"]}
        return best

    for _ in range(200000):
        arrival, departure = arrival_plan(), departure_plan()
        if arrival and arrival["fato_start"] >= horizon:
            arrival = None
        if departure and departure["fato_start"] >= horizon:
            departure = None
        if not arrival and not departure:
            break
        if arrival and departure:
            if ops["priority"] == "arrival_first":
                chosen = arrival if arrival["fato_start"] <= departure["fato_start"] + takeoff_s + buffer_s else departure
            elif ops["priority"] == "departure_first":
                chosen = departure if departure["fato_start"] <= arrival["fato_start"] + landing_s + buffer_s else arrival
            else:
                first = (arrival["fato_start"], arrival["requested"]) <= (departure["fato_start"], departure["requested"])
                chosen = arrival if first else departure
        else:
            chosen = arrival or departure
        if chosen["kind"] == "arrival" and max_hold is not None and chosen["fato_start"] - chosen["requested"] > max_hold + _EPS:
            # The earliest it could land is final once it is the next thing on the deck: waiting longer than the
            # limit, it goes elsewhere and takes nothing here.
            sequence += 1
            diverted.append({"aircraft": f"A{sequence:03d}", "initial": False, "stand": None, "arrival_fato": None,
                             "requested_s": round(chosen["requested"], 2), "diverted_s": round(chosen["requested"] + max_hold, 2),
                             "landing_s": None, "taxi_in_s": None, "at_stand_s": None, "ready_s": None, "taxi_in_nodes": None})
            offered += 1
            arrival_request = offered * interval
            continue
        path = chosen["path"]
        if chosen["kind"] == "arrival":
            landing, taxi = chosen["fato_start"], chosen["taxi"]
            pad_clear = chosen["pad_end"] + buffer_s
            deck.fato[chosen["fato"]].add(landing, pad_clear)
            deck.fato_use[chosen["fato"]].add(landing, chosen["pad_end"])
            deck.commit_taxi(path, taxi)
            sequence += 1
            at_stand = taxi + path["duration"]
            flight = {"aircraft": f"A{sequence:03d}", "stand": chosen["stand"], "initial": False,
                      "arrival_fato": chosen["fato"], "requested_s": chosen["requested"], "landing_s": landing,
                      "arrival_fato_clear_s": pad_clear,
                      "taxi_in_s": taxi, "at_stand_s": at_stand, "ready_s": at_stand + turn_s + hold_s,
                      "taxi_in_nodes": path["nodes"]}
            flights.append(flight)
            parked.append(flight)
            stand_free[chosen["stand"]] = None
            offered += 1
            arrival_request = offered * interval if interval is not None else landing
        else:
            flight, taxi = chosen["flight"], chosen["taxi"]
            roll = chosen["fato_start"]
            pad_clear = roll + takeoff_s + buffer_s
            stand_release = taxi + max(ops["stand_buffer_s"], min(deck.clearance_s, path["duration"]))
            deck.fato[chosen["fato"]].add(chosen["pad_start"], pad_clear)
            deck.fato_use[chosen["fato"]].add(roll - min(deck.clearance_s, path["duration"]), roll + takeoff_s)
            deck.commit_taxi(path, taxi)
            flight.update(departure_fato=chosen["fato"], departure_fato_reserved_s=chosen["pad_start"],
                          departure_fato_clear_s=pad_clear, stand_release_s=stand_release, taxi_out_s=taxi, takeoff_s=roll,
                          airborne_s=roll + takeoff_s, taxi_out_nodes=path["nodes"])
            parked.remove(flight)
            stand_free[flight["stand"]] = stand_release
    else:
        raise RuntimeError("the schedule did not finish")

    report = _report(design, ops, fees, deck, flights, checks, horizon, turn_s)
    report["summary"].update(initial_parked=len(starting), initial_unplaced=unplaced, diverted=len(diverted),
                             departure_hold_s=hold_s)
    report["timeline"]["flights"].extend(diverted)
    window = report["timeline"]["window_s"]
    while arrival_request < window:
        sequence += 1
        report["timeline"]["flights"].append({
            "aircraft": f"A{sequence:03d}", "initial": False, "stand": None,
            "arrival_fato": deck.landing[0] if len(deck.landing) == 1 else None,
            "requested_s": round(arrival_request, 2), "landing_s": None, "taxi_in_s": None,
            "at_stand_s": None, "ready_s": None, "taxi_in_nodes": None,
        })
        if interval is None:  # Saturated demand generates one new request per admission.
            break
        offered += 1
        arrival_request = offered * interval
    return _with_ground_limit(report, design, ops, fees)


def _with_ground_limit(report, design, ops, fees):
    """Say so when the taxi rule, not a pad, is what holds the deck back.

    The FATO and stand figures are what each could carry alone. When the
    deck-wide taxi restriction limits the schedule, the normal single-lane
    schedule on the same deck provides the comparison.
    """
    limits, achieved = report["limits"], report["summary"]["turnarounds_per_hour"]
    lowest = min(limits["turnarounds_per_hour"].values())
    if ops["ground_rule"] != "one_at_a_time" or achieved >= 0.95 * lowest:
        return report
    free = analyze(design, {**ops, "ground_rule": "one_per_link"}, fees)["summary"]["turnarounds_per_hour"]
    limits["turnarounds_per_hour"]["free_ground"] = free
    if free > achieved * 1.03:
        limits["limiting"], limits["limiting_label"] = "ground", "지상 이동"
    return report


def _report(design, ops, fees, deck, flights, checks, horizon, turn_s):
    hours = int(math.ceil(horizon / 3600.0 - 1e-9))
    hourly = [{"hour": index, "arrivals": 0, "departures": 0} for index in range(hours)]
    arrivals = [f for f in flights if f["landing_s"] is not None]
    departures = [f for f in flights if f.get("takeoff_s") is not None]
    for flight in arrivals:
        hourly[min(hours - 1, int(flight["landing_s"] // 3600))]["arrivals"] += 1
    for flight in departures:
        hourly[min(hours - 1, int(flight["takeoff_s"] // 3600))]["departures"] += 1
    for row in hourly:
        row["movements"] = row["arrivals"] + row["departures"]
    # The first hour fills an empty deck and the last may be cut short: the steady
    # figure is the mean of the whole hours between them.
    whole = [row for index, row in enumerate(hourly) if (index + 1) * 3600.0 <= horizon + 1e-6]
    steady = whole[1:] if len(whole) >= 3 else whole
    per_hour = sum(row["movements"] for row in steady) / len(steady) if steady else 0.0
    turns_per_hour = sum(row["departures"] for row in steady) / len(steady) if steady else 0.0

    def mean(values):
        values = list(values)
        return sum(values) / len(values) if values else 0.0

    turned = [f for f in departures if not f["initial"]]
    departure_waits = [f["taxi_out_s"] - f["ready_s"] for f in departures]
    stand_time = [f["taxi_out_s"] - f["at_stand_s"] for f in departures]
    holds = [f["landing_s"] - f["requested_s"] for f in arrivals] if ops["demand_per_hour"] else []
    stand_rows = {s["id"]: {"id": s["id"], "kind": "stand", "turns": 0, "busy_s": 0.0, "charger": s["charger"],
                            "used": s["id"] in deck.stands} for s in design["stands"]}
    for flight in flights:
        row = stand_rows[flight["stand"]]
        end = flight.get("taxi_out_s", horizon)
        row["busy_s"] += max(0.0, min(end, horizon) - flight["at_stand_s"])
        row["turns"] += 1 if flight.get("taxi_out_s") is not None else 0
    fato_rows = []
    for fato in design["fatos"]:
        landed = sum(1 for f in arrivals if f["arrival_fato"] == fato["id"])
        left = sum(1 for f in departures if f["departure_fato"] == fato["id"])
        fato_rows.append({"id": fato["id"], "kind": "fato", "role": fato["role"], "landings": landed, "takeoffs": left,
                          "busy_s": round(deck.fato_use[fato["id"]].total(horizon), 1),
                          "utilization": round(min(1.0, deck.fato_use[fato["id"]].total(horizon) / horizon), 4)})
    stand_list = []
    for row in stand_rows.values():
        row["utilization"] = round(min(1.0, row["busy_s"] / horizon), 4)
        row["busy_s"] = round(row["busy_s"], 1)
        stand_list.append(row)
    located = vertiport_design.points(design)
    link_rows = [{"id": link["id"], "kind": "link", "from": link["from"], "to": link["to"],
                  "length_m": round(vertiport_design.link_length(design, link, located), 2),
                  "runs": deck.link_runs[link["id"]],
                  "utilization": round(min(1.0, deck.link[link["id"]].total(horizon) / horizon), 4)}
                 for link in design["links"]]

    taxi_in = mean(deck.paths[(f, s)]["duration"] for f in deck.landing for s in deck.stands if (f, s) in deck.paths)
    taxi_out = mean(deck.paths[(s, f)]["duration"] for f in deck.takeoff for s in deck.stands if (s, f) in deck.paths)
    stand_bound = 0.0
    for stand in deck.stands:
        shortest_in = min(deck.paths[(f, stand)]["duration"] for f in deck.landing if (f, stand) in deck.paths)
        shortest_out = min(deck.paths[(stand, f)]["duration"] for f in deck.takeoff if (stand, f) in deck.paths)
        release = max(ops["stand_buffer_s"], min(deck.clearance_s, shortest_out))
        stand_bound += 3600.0 / (ops["landing_s"] + shortest_in + turn_s + ops["departure_hold_s"] + release)
    fato_bound = _fato_bound(deck, ops)
    demand = ops["demand_per_hour"]
    limits = {"fato": round(fato_bound, 2), "stand": round(stand_bound, 2)}
    if demand:
        limits["demand"] = round(demand, 2)
    names = {"fato": "FATO", "stand": "주기장", "demand": "수요"}
    limiting = min(limits, key=limits.get)

    timeline = [{key: (round(value, 2) if isinstance(value, float) else value) for key, value in flight.items()}
                for flight in flights]

    pax_per_flight = ops["seats"] * ops["load_factor"]
    landings, takeoffs = len(arrivals), len(departures)
    parking_min = sum(max(0.0, (f["taxi_out_s"] - f["at_stand_s"]) / 60.0 - fees["parking_free_min"]) for f in departures)
    energy_kwh = fees["energy_per_turn_kwh"] * len([f for f in departures if any(
        step["charger"] and step["seconds"] > 0 for step in ops["turnaround"])])
    passengers = pax_per_flight * (landings + takeoffs)
    items = [
        {"id": "landing", "label": "착륙료", "quantity": landings, "unit": "회", "amount": landings * fees["landing_fee"]},
        {"id": "parking", "label": "주기료", "quantity": round(parking_min, 1), "unit": "분",
         "amount": parking_min * fees["parking_fee_per_min"]},
        {"id": "charging", "label": "충전료", "quantity": round(energy_kwh, 1), "unit": "kWh",
         "amount": energy_kwh * fees["charging_price_per_kwh"]},
        {"id": "passenger", "label": "여객 이용료", "quantity": round(passengers, 1), "unit": "명",
         "amount": passengers * fees["passenger_fee"]},
    ]
    total = sum(item["amount"] for item in items)
    for item in items:
        item["amount"] = round(item["amount"])
    per_turn = total / takeoffs if takeoffs else 0.0
    # One turnaround carries an arriving and a departing load.
    per_passenger = per_turn / (2 * pax_per_flight) if pax_per_flight > 0 else 0.0

    return {
        "schema_version": SCHEMA_VERSION,
        "design": design,
        "operations": ops,
        "fees": fees,
        "checks": checks,
        "summary": {
            "hours": ops["hours"],
            "saturated": demand is None,
            "arrivals": landings, "departures": takeoffs, "movements": landings + takeoffs,
            "movements_per_hour": round(per_hour, 2),
            "turnarounds_per_hour": round(turns_per_hour, 2),
            "peak_hour_movements": max((row["movements"] for row in hourly), default=0),
            "passengers": round(passengers, 1),
            "aircraft": len(flights),
            "turnaround_s": round(turn_s, 1),
            "mean_stand_time_s": round(mean(stand_time), 1),
            "mean_departure_wait_s": round(mean(departure_waits), 1),
            "max_departure_wait_s": round(max(departure_waits, default=0.0), 1),
            "mean_arrival_hold_s": round(mean(holds), 1) if holds else None,
            "max_arrival_hold_s": round(max(holds), 1) if holds else None,
            "mean_taxi_in_s": round(taxi_in, 1), "mean_taxi_out_s": round(taxi_out, 1),
            "stands_in_use": len(deck.stands), "stands_without_charger": deck.unserved,
        },
        "limits": {"turnarounds_per_hour": limits, "limiting": limiting, "limiting_label": names[limiting]},
        "hourly": hourly,
        "resources": {"fatos": fato_rows, "stands": stand_list, "links": link_rows},
        "timeline": {"window_s": horizon, "flights": timeline},
        "charges": {"currency": fees["currency"], "items": items, "total": round(total),
                    "per_hour": round(total / ops["hours"]), "per_turnaround": round(per_turn),
                    "per_passenger": round(per_passenger)},
    }


def describe():
    return {
        "schema_version": SCHEMA_VERSION,
        "operations": validate_operations(),
        "fees": validate_fees(),
        "priorities": [{"id": key, "label": label} for key, label in PRIORITIES.items()],
        "ground_rules": [{"id": key, "label": label} for key, label in GROUND_RULES.items()],
        "fato_rules": [{"id": key, "label": label} for key, label in FATO_RULES.items()],
        "limits": {"turnaround_steps": MAX_STEPS, "hours": [1, 24]},
    }
