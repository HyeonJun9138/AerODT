"""A day of point traffic in which every clash is put to the traffic manager.

Flights are made from a daily count and planned one after another. A flight is
a point with a timetable over its route. Planning a flight means walking its
timetable in time order and, wherever it would meet something already planned,
stopping to ask the PSU seat what to do:

  departure_fato   its take-off FATO is in use at the moment it wants it
  in_trail         it would enter a link too close behind one going the same way
  crossing         it would pass a waypoint too close to one crossing its path
  arrival_fato     its landing FATO is in use when it gets there
  no_stand         no stand is free at its destination when it has landed
  late             its delay has grown past the late threshold

The seat answers with an action (wait on the ground, hold at the waypoint
before, slow down, take another route, another FATO or another level, divert,
cancel). The engine checks that the action can be done, applies it, and looks
again; an action that cannot be done is refused and the seat is asked for the
next. Every question and answer is kept as an event, which is what the lab
shows: what happened, where, which rule answered and what it cost.

The engine holds no judgement of its own. `digital_twin.contracts.role_seats.
PsuTrafficSeat` is what it expects of the seat. Nothing is random beyond the
seeded spread of demand, so the same network, traffic and seat give the same day.
"""
from __future__ import annotations

import bisect
import math
import random

from digital_twin.model_library import demand_profile, route_design

SCHEMA_VERSION = 1
SITUATIONS = ("departure_fato", "arrival_entry", "in_trail", "crossing", "arrival_fato", "no_stand", "late")
ACTIONS = ("ground_wait", "air_hold", "wait_on_fato", "slow_down", "reroute", "other_fato", "change_level", "divert", "cancel", "carry_on")
# What can be done about what. The first entry is also what an empty rulebook would do.
ALLOWED = {
    "departure_fato": ("ground_wait", "other_fato", "cancel"),
    "arrival_entry": ("ground_wait", "cancel"),
    "in_trail": ("ground_wait", "air_hold", "slow_down", "reroute", "change_level", "cancel"),
    "crossing": ("ground_wait", "air_hold", "slow_down", "reroute", "change_level", "cancel"),
    "arrival_fato": ("air_hold", "ground_wait", "slow_down", "other_fato", "divert", "cancel"),
    "no_stand": ("air_hold", "wait_on_fato", "ground_wait", "slow_down", "divert", "cancel"),
    "late": ("carry_on", "cancel"),
}
PRIORITY_KEYS = ("request", "passengers", "distance")
DEFAULT_TRAFFIC = {
    "daily_flights": 600, "start_minutes": 390, "end_minutes": 1290, "weights": {}, "seed": 1,
    "cruise_mps": 66.9, "terminal_mps": 47.3, "takeoff_s": 14.0, "landing_s": 23.0,
    "departure_separation_s": 60.0, "arrival_separation_s": 90.0, "link_separation_m": 1500.0,
    "crossing_separation_s": 25.0, "turnaround_s": 600.0, "altitude_levels": 1,
    "seats": 4, "load_factor": 0.8, "on_time_s": 300.0, "late_s": 600.0, "endurance_s": 2700.0,
}
MAX_FLIGHTS = 6000
MAX_EVENTS = 30000
_EPS = 1e-6
_ROUNDS = 60


def _number(raw, field, low, high, default):
    if raw is None:
        return default
    if isinstance(raw, bool) or not isinstance(raw, (int, float)) or not math.isfinite(raw):
        raise ValueError(f"{field}: number expected")
    if not low <= raw <= high:
        raise ValueError(f"{field}: must be between {low:g} and {high:g}")
    return float(raw)


def validate_traffic(raw=None):
    raw = raw or {}
    if not isinstance(raw, dict):
        raise ValueError("traffic: object expected")
    d = DEFAULT_TRAFFIC

    def whole(key, low, high):
        value = raw.get(key, d[key])
        if isinstance(value, bool) or not isinstance(value, int) or not low <= value <= high:
            raise ValueError(f"{key}: whole number from {low} to {high}")
        return value

    start, end = whole("start_minutes", 0, 1439), whole("end_minutes", 1, 1440)
    if end - start < 30:
        raise ValueError("end_minutes: the operating window must be at least 30 minutes")
    weights_raw = raw.get("weights", d["weights"])
    if not isinstance(weights_raw, dict):
        raise ValueError("weights: object expected")
    out = {"daily_flights": whole("daily_flights", 1, MAX_FLIGHTS), "start_minutes": start, "end_minutes": end,
           "weights": {str(k): _number(v, f"weights.{k}", 0, 1000, 1.0) for k, v in weights_raw.items()},
           "seed": whole("seed", 0, 2 ** 31 - 1), "seats": whole("seats", 1, 30),
           "altitude_levels": whole("altitude_levels", 1, 4)}
    for key, low, high in (("cruise_mps", 5, 150), ("terminal_mps", 3, 150), ("takeoff_s", 0, 600), ("landing_s", 0, 600),
                           ("departure_separation_s", 5, 1800), ("arrival_separation_s", 5, 1800),
                           ("link_separation_m", 50, 50000), ("crossing_separation_s", 0, 600),
                           ("turnaround_s", 0, 14400), ("load_factor", 0, 1), ("on_time_s", 0, 3600),
                           ("late_s", 30, 14400), ("endurance_s", 300, 36000)):
        out[key] = _number(raw.get(key), key, low, high, d[key])
    # Existing studies have neither a mixed FATO gap nor an arrival meter.
    if raw.get("mixed_separation_s") is not None:
        out["mixed_separation_s"] = _number(raw["mixed_separation_s"], "mixed_separation_s", 5, 1800, None)
    if raw.get("entry_separation_s") is not None:
        out["entry_separation_s"] = _number(raw["entry_separation_s"], "entry_separation_s", 0, 1800, None)
        per_fato = raw.get("entry_per_fato", True)
        if not isinstance(per_fato, bool):
            raise ValueError("entry_per_fato: boolean expected")
        out["entry_per_fato"] = per_fato
    return out


def demand(network, traffic, reachable):
    """The day's requests in time order: {'id', 'origin', 'destination', 'requested_s', 'passengers'}."""
    weights = traffic["weights"]
    pairs = [(o, d, weights.get(o, 1.0) * weights.get(d, 1.0)) for o, ds in reachable.items() for d in ds]
    pairs = [pair for pair in pairs if pair[2] > 0]
    start, end = traffic["start_minutes"] * 60.0, traffic["end_minutes"] * 60.0
    hours = []
    for hour in range(int(start // 3600), int(math.ceil(end / 3600))):
        begin, finish = max(start, hour * 3600.0), min(end, (hour + 1) * 3600.0)
        share = demand_profile.HOURLY_DEPARTURE_PCT[hour % 24] * (finish - begin) / 3600.0
        if finish > begin and share > 0:
            hours.append((begin, finish, share))
    if not pairs or not hours:
        return []
    total = sum(hour[2] for hour in hours)
    exact = [traffic["daily_flights"] * hour[2] / total for hour in hours]
    counts = [int(math.floor(value)) for value in exact]
    for index in sorted(range(len(hours)), key=lambda i: (counts[i] - exact[i], i))[:traffic["daily_flights"] - sum(counts)]:
        counts[index] += 1
    total_pair, edges, running = sum(pair[2] for pair in pairs), [], 0.0
    for pair in pairs:
        running += pair[2]
        edges.append(running)
    rng, requests = random.Random(traffic["seed"]), []
    for hour, count in zip(hours, counts):
        if not count:
            continue
        first, order = rng.random(), list(range(count))
        rng.shuffle(order)
        for slot in range(count):
            pair = pairs[min(len(pairs) - 1, bisect.bisect_right(edges, (first + slot) / count * total_pair))]
            at = hour[0] + (order[slot] + rng.random()) / count * (hour[1] - hour[0])
            # Seats filled around the load factor, at least one aboard.
            aboard = max(1, sum(1 for _ in range(traffic["seats"]) if rng.random() < traffic["load_factor"]))
            requests.append((at, pair[0], pair[1], aboard))
    requests.sort()
    return [{"id": f"FPL{index + 1:06d}", "origin": o, "destination": d, "requested_s": round(at, 1), "passengers": aboard}
            for index, (at, o, d, aboard) in enumerate(requests)]


class _Lane:
    """Moments flights enter one link one way (or one level of it), each kept `gap` from the others."""

    __slots__ = ("times", "who")

    def __init__(self):
        self.times, self.who = [], []

    def earliest(self, at, gap):
        blocker, index = None, bisect.bisect_left(self.times, at - gap + _EPS)
        while index < len(self.times) and self.times[index] < at + gap - _EPS:
            blocker = blocker or self.who[index]
            at = self.times[index] + gap
            index += 1
        return at, blocker

    def add(self, at, flight):
        index = bisect.bisect_left(self.times, at)
        self.times.insert(index, at)
        self.who.insert(index, flight)


class _Pad:
    """Stretches one FATO or one stand is in use."""

    __slots__ = ("starts", "ends", "who")

    def __init__(self):
        self.starts, self.ends, self.who = [], [], []

    def earliest(self, at, duration):
        blocker, index = None, max(0, bisect.bisect_right(self.starts, at) - 1)
        while index < len(self.starts):
            if self.ends[index] <= at + _EPS:
                index += 1
            elif self.starts[index] >= at + duration - _EPS:
                break
            else:
                blocker = blocker or self.who[index]
                at = self.ends[index]
                index += 1
        return at, blocker

    def add(self, start, end, flight):
        index = bisect.bisect_left(self.starts, start)
        self.starts.insert(index, start)
        self.ends.insert(index, end)
        self.who.insert(index, flight)


class _Fato:
    def __init__(self, traffic):
        self.occupancy = _Pad()
        self.mixed = traffic.get("mixed_separation_s")
        self.gaps = {"departure": traffic["departure_separation_s"], "arrival": traffic["arrival_separation_s"]}
        self.durations = {"departure": traffic["takeoff_s"], "arrival": traffic["landing_s"]}
        self.starts = {kind: _Lane() for kind in self.gaps} if self.mixed is not None else None

    def earliest(self, at, kind, extra_s=0.0):
        if self.starts is None:
            duration = max(self.gaps[kind], self.durations[kind] + extra_s) if extra_s else self.gaps[kind]
            return self.occupancy.earliest(at, duration)
        blocker = None
        while True:
            next_at, owner = self.occupancy.earliest(at, self.durations[kind] + extra_s)
            blocker = blocker or owner
            for previous_kind, lane in self.starts.items():
                gap = self.gaps[kind] if previous_kind == kind else self.mixed
                next_at, owner = lane.earliest(next_at, gap)
                blocker = blocker or owner
            if next_at <= at + _EPS:
                return at, blocker
            at = next_at

    def add(self, at, kind, flight, extra_s=0.0):
        duration = self.durations[kind] if self.starts is not None else self.gaps[kind]
        if extra_s:
            duration = max(duration, self.durations[kind] + extra_s)
        self.occupancy.add(at, at + duration, flight)
        if self.starts is not None:
            self.starts[kind].add(at, flight)


class _Crossing:
    """Moments flights pass one waypoint, with the way each came and went."""

    __slots__ = ("times", "passes")

    def __init__(self):
        self.times, self.passes = [], []

    def earliest(self, at, gap, came, went):
        blocker, moved = None, True
        while moved:
            moved = False
            index = bisect.bisect_left(self.times, at - gap + _EPS)
            while index < len(self.times) and self.times[index] < at + gap - _EPS:
                flight, other_came, other_went = self.passes[index]
                # Following along the same way is the link's own spacing; the exact
                # reverse is the opposite lane. Anything else crosses or merges here.
                if not ((other_came == came and other_went == went) or (other_came == went and other_went == came)):
                    blocker = blocker or flight
                    at, moved = self.times[index] + gap, True
                    break
                index += 1
        return at, blocker

    def add(self, at, flight, came, went):
        index = bisect.bisect_left(self.times, at)
        self.times.insert(index, at)
        self.passes.insert(index, (flight, came, went))


def _stats(values):
    values = sorted(values)
    if not values:
        return {"count": 0, "mean_s": 0.0, "p95_s": 0.0, "max_s": 0.0}
    return {"count": len(values), "mean_s": round(sum(values) / len(values), 1),
            "p95_s": round(values[min(len(values) - 1, int(math.ceil(0.95 * len(values))) - 1)], 1),
            "max_s": round(values[-1], 1)}


class _Day:
    def __init__(self, network, traffic, seat, *, all_arrival_fatos=False):
        self.network, self.t, self.seat = network, traffic, seat
        self.speeds = {"C": traffic["terminal_mps"], "F": traffic["cruise_mps"], "G": traffic["terminal_mps"]}
        self.located = route_design.endpoints(network)
        graph = route_design.graph(network, self.located)
        self.options = {}
        for vertiport in network["vertiports"]:
            found = route_design.paths_from(network, vertiport["id"], self.speeds, self.located, graph,
                                            all_arrival_fatos=all_arrival_fatos)
            for destination, paths in found.items():
                self.options[(vertiport["id"], destination)] = paths
        self.reachable = {}
        for origin, destination in self.options:
            self.reachable.setdefault(origin, []).append(destination)
        self.position = {v["id"]: v for v in network["vertiports"]}
        self.lanes, self.crossings = {}, {}
        self.pads = {identifier: _Fato(traffic) for identifier, end in self.located.items() if end["kind"] == "fato"}
        self.entries = {}
        self.stands = {v["id"]: [_Pad() for _ in range(v["stands"])] for v in network["vertiports"]}
        self.events, self.flights = [], []

    # ------------------------------------------------------------------ timetable
    def entry_key(self, destination_fato):
        return destination_fato if self.t.get("entry_per_fato", True) else self.located[destination_fato]["vertiport"]

    def timetable(self, plan):
        """Arrival and leaving time at every end of the route, with holds and slow legs applied."""
        path, t = plan["path"], self.t
        arrive, leave, at = [plan["lift"]], [plan["lift"] + t["takeoff_s"]], plan["lift"] + t["takeoff_s"]
        for index, (_, _, _, length, segment) in enumerate(path["legs"]):
            at += length / self.speeds[segment] + plan["slow"].get(index, 0.0)
            arrive.append(at)
            at += plan["hold"].get(index + 1, 0.0)
            leave.append(at)
        return arrive, leave

    def first_clash(self, plan):
        """The earliest thing in the flight's way, or None: (situation, time, needed_s, place, blocker, index)."""
        t, path = self.t, plan["path"]
        nodes, legs = path["nodes"], path["legs"]
        arrive, leave = self.timetable(plan)
        at, blocker = self.pads[nodes[0]].earliest(plan["lift"], "departure")
        if at > plan["lift"] + _EPS:
            return "departure_fato", plan["lift"], at - plan["lift"], ("fato", nodes[0]), blocker, 0
        landing = leave[-1]
        meter = self.entries.get(self.entry_key(nodes[-1]))
        if meter:
            at, blocker = meter.earliest(landing, t["entry_separation_s"])
            if at > landing + _EPS:
                return "arrival_entry", plan["lift"], at - landing, ("fato", nodes[-1]), blocker, 0
        for index, (link_id, origin, target, _, segment) in enumerate(legs):
            level = plan["level"] if segment == "F" else 0
            gap = t["link_separation_m"] / self.speeds[segment]
            lane = self.lanes.get((link_id, origin, level))
            if lane:
                at, blocker = lane.earliest(leave[index], gap)
                if at > leave[index] + _EPS:
                    return "in_trail", leave[index], at - leave[index], ("link", link_id), blocker, index
            if index + 1 < len(nodes) - 1 and t["crossing_separation_s"] > 0:
                crossing = self.crossings.get((target, level))
                if crossing:
                    at, blocker = crossing.earliest(arrive[index + 1], t["crossing_separation_s"], origin, nodes[index + 2])
                    if at > arrive[index + 1] + _EPS:
                        return "crossing", arrive[index + 1], at - arrive[index + 1], ("node", target), blocker, index + 1
        at, blocker = self.pads[nodes[-1]].earliest(landing, "arrival", plan["fato_wait_s"])
        if at > landing + _EPS:
            return "arrival_fato", landing, at - landing, ("fato", nodes[-1]), blocker, len(nodes) - 1
        destination = self.located[nodes[-1]]["vertiport"]
        on_stand = landing + t["landing_s"] + plan["fato_wait_s"]
        free, blocker = min((pad.earliest(on_stand, t["turnaround_s"] + _EPS) for pad in self.stands[destination]),
                            key=lambda found: found[0])
        if free > on_stand + _EPS:
            return "no_stand", on_stand, free - on_stand, ("vertiport", destination), blocker, len(nodes) - 1
        return None

    def commit(self, flight, plan):
        t, path = self.t, plan["path"]
        nodes, legs = path["nodes"], path["legs"]
        arrive, leave = self.timetable(plan)
        self.pads[nodes[0]].add(plan["lift"], "departure", flight["id"])
        for index, (link_id, origin, target, _, segment) in enumerate(legs):
            level = plan["level"] if segment == "F" else 0
            self.lanes.setdefault((link_id, origin, level), _Lane()).add(leave[index], flight["id"])
            if index + 1 < len(nodes) - 1:
                self.crossings.setdefault((target, level), _Crossing()).add(arrive[index + 1], flight["id"], origin, nodes[index + 2])
        landing = leave[-1]
        self.pads[nodes[-1]].add(landing, "arrival", flight["id"], plan["fato_wait_s"])
        if t.get("entry_separation_s"):
            self.entries.setdefault(self.entry_key(nodes[-1]), _Lane()).add(landing, flight["id"])
        destination = self.located[nodes[-1]]["vertiport"]
        on_stand = landing + t["landing_s"] + plan["fato_wait_s"]
        pad = min(self.stands[destination], key=lambda item: item.earliest(on_stand, t["turnaround_s"] + _EPS)[0])
        pad.add(on_stand, on_stand + t["turnaround_s"], flight["id"])
        return arrive, leave

    # ------------------------------------------------------------------ actions
    def apply(self, flight, plan, clash, answer):
        """Do what the seat said. Returns what it absorbed, or None when it cannot be done."""
        situation, _, needed, _, _, index = clash
        action, limit = answer["action"], answer.get("limit")
        options = self.options[(flight["origin"], plan["destination"])]
        if action == "ground_wait":
            if limit is not None and plan["lift"] - flight["requested_s"] + needed > limit + _EPS:
                return None
            plan["lift"] += needed
            return {"ground_s": needed}
        if action == "air_hold":
            # At the waypoint before the trouble; a flight still on the pad has none.
            at = len(plan["path"]["nodes"]) - 2 if situation in ("arrival_fato", "no_stand") else index
            if at < 1:
                return None
            held = sum(plan["hold"].values())
            if held + needed > (self.t["endurance_s"] if limit is None else min(limit, self.t["endurance_s"])) + _EPS:
                return None
            plan["hold"][at] = plan["hold"].get(at, 0.0) + needed
            return {"hold_s": needed}
        if action == "wait_on_fato":
            # This timetable can prove a reserved stand release and a landing-only
            # pad. It has no moving taxi traffic; the rehearsal checks that separately.
            destination_fato = plan["path"]["nodes"][-1]
            total = plan["fato_wait_s"] + needed
            if self.located[destination_fato]["role"] != "landing" or total > (limit or 30.0) + _EPS:
                return None
            landing = self.timetable(plan)[1][-1]
            free_at, _ = self.pads[destination_fato].earliest(landing, "arrival", total)
            if free_at > landing + _EPS:
                return None
            plan["fato_wait_s"] = total
            return {"fato_wait_s": needed}
        if action == "slow_down":
            # Stretch the legs flown before the trouble, each by up to `limit` percent.
            share = (20.0 if limit is None else limit) / 100.0
            last = len(plan["path"]["legs"]) - 1 if situation in ("arrival_fato", "no_stand") else index - 1
            room = [(leg, plan["path"]["legs"][leg][3] / self.speeds[plan["path"]["legs"][leg][4]] * share - plan["slow"].get(leg, 0.0))
                    for leg in range(0, last + 1)]
            if sum(max(0.0, r) for _, r in room) + _EPS < needed:
                return None
            left = needed
            for leg, r in reversed(room):
                take = min(max(0.0, r), left)
                if take > 0:
                    plan["slow"][leg] = plan["slow"].get(leg, 0.0) + take
                    left -= take
            return {"slow_s": needed}
        if action in ("reroute", "other_fato"):
            current = plan["path"]
            same_pads = lambda path: (path["nodes"][0], path["nodes"][-1]) == (current["nodes"][0], current["nodes"][-1])
            pad_end = 0 if situation == "departure_fato" else -1
            for number, path in enumerate(options):
                if number in plan["tried"] or path is current:
                    continue
                if (action == "reroute") != same_pads(path):
                    continue
                if action == "other_fato" and path["nodes"][pad_end] == current["nodes"][pad_end]:
                    continue
                if limit is not None and path["time_s"] - options[0]["time_s"] > limit + _EPS:
                    continue
                plan["tried"].add(number)
                plan.update(path=path, hold={}, slow={}, fato_wait_s=0.0)
                return {"extra_m": max(0.0, path["distance_m"] - options[0]["distance_m"])}
            return None
        if action == "change_level":
            for level in range(self.t["altitude_levels"]):
                if level != plan["level"] and level not in plan["levels_tried"]:
                    plan["levels_tried"].add(level)
                    plan["level"] = level
                    return {}
            return None
        if action == "divert":
            if plan["diverted"]:
                return None
            home = self.position[plan["destination"]]
            others = sorted((d for d in self.reachable.get(flight["origin"], []) if d != plan["destination"]),
                            key=lambda d: route_design.distance_m(home, self.position[d]))
            for other in others[:3]:
                path = self.options[(flight["origin"], other)][0]
                plan.update(destination=other, path=path, hold={}, slow={}, fato_wait_s=0.0, tried={0}, diverted=True)
                return {"extra_m": max(0.0, path["distance_m"] - options[0]["distance_m"])}
            return None
        return None

    # ------------------------------------------------------------------ one flight
    def ask(self, flight, plan, situation, at, needed, place, blocker, index):
        """Put one situation to the seat until an answer can be carried out. Returns the answer or None."""
        held, ground = sum(plan["hold"].values()), plan["lift"] - flight["requested_s"]
        options = self.options[(flight["origin"], plan["destination"])]
        context = {
            "needed_s": round(needed, 1), "delay_s": round(ground + held + sum(plan["slow"].values()), 1),
            "ground_wait_s": round(ground, 1), "held_s": round(held, 1), "passengers": flight["passengers"],
            "distance_km": round(plan["path"]["distance_m"] / 1000.0, 1),
            "flight_time_s": round(plan["path"]["time_s"], 1),
            "reserve_s": round(self.t["endurance_s"] - plan["path"]["time_s"] - held, 1),
            "alternatives": sum(1 for number, _ in enumerate(options) if number not in plan["tried"]),
            "levels": self.t["altitude_levels"], "hour": int(at // 3600) % 24, "airborne": index >= 1,
            "landing_only_fato": int(self.located[plan["path"]["nodes"][-1]]["role"] == "landing"),
        }
        refused = []
        for _ in range(12):
            answer = self.seat.decide(situation, context, tuple(refused))
            if not answer or answer.get("action") not in ALLOWED[situation]:
                return None, context, refused
            if answer["action"] in ("cancel", "carry_on"):
                return answer, context, refused
            done = self.apply(flight, plan, (situation, at, needed, place, blocker, index), answer)
            if done is not None:
                answer = dict(answer, absorbed=done)
                return answer, context, refused
            refused.append(answer.get("rule"))
        return None, context, refused

    def record(self, flight, situation, at, needed, place, blocker, answer, context, refused):
        if len(self.events) >= MAX_EVENTS:
            return
        absorbed = (answer or {}).get("absorbed", {})
        self.events.append({
            "seq": len(self.events) + 1, "flight": flight["id"], "situation": situation, "at_s": round(at, 1),
            "needed_s": round(needed, 1), "place": {"kind": place[0], "id": place[1]}, "other": blocker,
            "rule": (answer or {}).get("rule"), "action": (answer or {}).get("action", "unresolved"),
            "ground_s": round(absorbed.get("ground_s", 0.0), 1), "hold_s": round(absorbed.get("hold_s", 0.0), 1),
            "slow_s": round(absorbed.get("slow_s", 0.0), 1), "fato_wait_s": round(absorbed.get("fato_wait_s", 0.0), 1),
            "extra_m": round(absorbed.get("extra_m", 0.0)),
            "refused": [rule for rule in refused if rule], "context": context})

    def plan_flight(self, flight):
        options = self.options.get((flight["origin"], flight["destination"]))
        if not options:
            return
        plan = {"path": options[0], "destination": flight["destination"], "lift": flight["requested_s"], "hold": {}, "slow": {}, "fato_wait_s": 0.0,
                "level": 0, "tried": {0}, "levels_tried": {0}, "diverted": False}
        status, judged_late = "completed", False
        for _ in range(_ROUNDS):
            clash = self.first_clash(plan)
            delay = plan["lift"] - flight["requested_s"] + sum(plan["hold"].values()) + sum(plan["slow"].values())
            if not judged_late and delay >= self.t["late_s"] - _EPS:
                # Asked once, when the delay first passes the threshold.
                judged_late = True
                answer, context, refused = self.ask(flight, plan, "late", plan["lift"], delay, ("vertiport", flight["origin"]), None, 0)
                self.record(flight, "late", plan["lift"], delay, ("vertiport", flight["origin"]), None, answer, context, refused)
                if answer and answer["action"] == "cancel":
                    status = "cancelled"
                    break
            if clash is None:
                break
            answer, context, refused = self.ask(flight, plan, *clash)
            self.record(flight, clash[0], clash[1], clash[2], clash[3], clash[4], answer, context, refused)
            if answer is None:
                status = "unresolved"
                break
            if answer["action"] == "cancel":
                status = "cancelled"
                break
        else:
            status = "unresolved"
        base = self.options[(flight["origin"], flight["destination"])][0]
        result = {**flight, "status": status}
        if status == "completed":
            arrive, leave = self.commit(flight, plan)
            held, slowed = sum(plan["hold"].values()), sum(plan["slow"].values())
            touchdown = leave[-1] + self.t["landing_s"]
            ideal = flight["requested_s"] + self.t["takeoff_s"] + base["time_s"] + self.t["landing_s"]
            if plan["diverted"]:
                result["status"] = "diverted"
                result["diverted_to"] = plan["destination"]
            result.update(lift_off_s=round(plan["lift"], 1), touchdown_s=round(touchdown, 1),
                          pad_release_s=round(touchdown + plan["fato_wait_s"], 1), fato_wait_s=round(plan["fato_wait_s"], 1),
                          ground_delay_s=round(plan["lift"] - flight["requested_s"], 1), hold_s=round(held, 1),
                          slow_s=round(slowed, 1), arrival_delay_s=round(touchdown - ideal, 1), level=plan["level"],
                          extra_m=round(max(0.0, plan["path"]["distance_m"] - base["distance_m"])),
                          nodes=plan["path"]["nodes"], arrive=[round(v, 1) for v in arrive], leave=[round(v, 1) for v in leave])
        self.flights.append(result)

    def run(self, order, requests=None):
        requests = demand(self.network, self.t, self.reachable) if requests is None else list(requests)
        window, key = order["window_s"], order["key"]
        if key != "request" and window > 0:
            # Flights asking within the same stretch are taken in the manager's order of preference.
            rank = {"passengers": lambda r: -r["passengers"],
                    "distance": lambda r: -self.options[(r["origin"], r["destination"])][0]["distance_m"]}[key]
            requests.sort(key=lambda r: (int(r["requested_s"] // window), rank(r), r["requested_s"]))
        for request in requests:
            self.plan_flight(request)
        return self


def analyze(network, traffic, seat, order=None, *, requests=None):
    """Run the day with the PSU seat, optionally using validated, reachable requests supplied by the caller."""
    network = route_design.validate(network)
    traffic = validate_traffic(traffic)
    checks = route_design.check(network)
    errors = [item for item in checks if item["level"] == "error"]
    if errors:
        raise ValueError("network: " + errors[0]["message"])
    order = order or {"key": "request", "window_s": 0.0}
    day = _Day(network, traffic, seat, all_arrival_fatos=requests is not None).run(order, requests)
    return _report(day, checks)


def _report(day, checks):
    t, flights, events = day.t, day.flights, day.events
    flown = [f for f in flights if f["status"] in ("completed", "diverted")]
    done = [f for f in flights if f["status"] == "completed"]
    start, end = t["start_minutes"] * 60.0, t["end_minutes"] * 60.0
    last = max([end] + [f["pad_release_s"] for f in flown])
    hours = range(int(start // 3600), int(math.ceil(last / 3600)))
    hourly = {h: {"hour": h, "requested": 0, "departures": 0, "arrivals": 0, "events": 0, "peak_airborne": 0} for h in hours}
    clamp = lambda value: min(max(int(value // 3600), hours.start), hours.stop - 1)
    for f in flights:
        hourly[clamp(f["requested_s"])]["requested"] += 1
    moves = []
    for f in flown:
        hourly[clamp(f["lift_off_s"])]["departures"] += 1
        hourly[clamp(f["touchdown_s"])]["arrivals"] += 1
        moves += [(f["lift_off_s"], 1), (f["touchdown_s"], -1)]
    for event in events:
        hourly[clamp(event["at_s"])]["events"] += 1
    airborne = peak = 0
    for at, change in sorted(moves):
        airborne += change
        peak = max(peak, airborne)
        hourly[clamp(at)]["peak_airborne"] = max(hourly[clamp(at)]["peak_airborne"], airborne)
    on_time = [f for f in done if f["arrival_delay_s"] <= t["on_time_s"]]
    count = lambda status: sum(1 for f in flights if f["status"] == status)
    totals = {
        "planned": len(flights), "completed": len(done), "diverted": count("diverted"), "cancelled": count("cancelled"),
        "unresolved": count("unresolved"),
        "completion_pct": round(100.0 * len(done) / len(flights), 1) if flights else 0.0,
        "on_time_pct": round(100.0 * len(on_time) / len(flights), 1) if flights else 0.0,
        "passengers_planned": sum(f["passengers"] for f in flights),
        "passengers_delivered": sum(f["passengers"] for f in done),
        "arrival_delay": _stats([f["arrival_delay_s"] for f in flown]),
        "ground_wait_min": round(sum(f["ground_delay_s"] for f in flown) / 60.0, 1),
        "air_hold_min": round(sum(f["hold_s"] for f in flown) / 60.0, 1),
        "fato_wait_min": round(sum(f["fato_wait_s"] for f in flown) / 60.0, 1),
        "slow_min": round(sum(f["slow_s"] for f in flown) / 60.0, 1),
        "extra_km": round(sum(f["extra_m"] for f in flown) / 1000.0, 1),
        "held_flights": sum(1 for f in flown if f["hold_s"] > 0),
        "longest_hold_s": round(max((f["hold_s"] for f in flown), default=0.0), 1),
        "peak_airborne": peak, "events": len(events), "events_truncated": len(events) >= MAX_EVENTS,
    }
    situations = []
    for name in SITUATIONS:
        mine = [e for e in events if e["situation"] == name]
        actions, rules = {}, {}
        for event in mine:
            actions[event["action"]] = actions.get(event["action"], 0) + 1
            rules[event["rule"] or "default"] = rules.get(event["rule"] or "default", 0) + 1
        situations.append({
            "id": name, "count": len(mine), "flights": len({e["flight"] for e in mine}), "actions": actions, "rules": rules,
            "ground_min": round(sum(e["ground_s"] for e in mine) / 60.0, 1),
            "hold_min": round(sum(e["hold_s"] for e in mine) / 60.0, 1),
            "fato_wait_min": round(sum(e["fato_wait_s"] for e in mine) / 60.0, 1),
            "slow_min": round(sum(e["slow_s"] for e in mine) / 60.0, 1),
            "extra_km": round(sum(e["extra_m"] for e in mine) / 1000.0, 1),
            "mean_needed_s": round(sum(e["needed_s"] for e in mine) / len(mine), 1) if mine else 0.0,
            "refusals": sum(len(e["refused"]) for e in mine)})
    places = {}
    for event in events:
        key = (event["place"]["kind"], event["place"]["id"])
        places[key] = places.get(key, 0) + 1
    hot = [{"kind": kind, "id": identifier, "count": number}
           for (kind, identifier), number in sorted(places.items(), key=lambda item: -item[1])[:40]]
    return {"schema_version": SCHEMA_VERSION, "network": day.network, "traffic": t, "checks": checks, "totals": totals,
            "situations": situations, "hourly": [hourly[h] for h in hours], "places": hot, "events": events,
            "replay": {"start_s": start, "end_s": last, "flights": flights}}


def describe():
    return {"schema_version": SCHEMA_VERSION, "traffic": validate_traffic(), "situations": list(SITUATIONS),
            "actions": list(ACTIONS), "allowed": {key: list(value) for key, value in ALLOWED.items()},
            "priority_keys": list(PRIORITY_KEYS), "limits": {"daily_flights": MAX_FLIGHTS, "events": MAX_EVENTS}}
