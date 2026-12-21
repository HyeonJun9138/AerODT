"""A finite fleet flying a requested day of OD traffic through a drawn network.

Tails transfer between real stands. Shared pad, corridor and crossing reservations
give each served flight a deterministic point trajectory and delay breakdown.
"""

from __future__ import annotations

import bisect
import math
import random
from collections import Counter, defaultdict, deque
import heapq

from digital_twin.model_library import demand_profile, route_design
from digital_twin.simulation.route_airspace import Airspace
from digital_twin.simulation.route_fleet import Fleet
from digital_twin.simulation.route_surface import Surface

SCHEMA_VERSION = 1
ARRIVAL_MANAGEMENT = {"hold": "공중 대기", "ground_delay": "출발 전 대기"}
DEFAULT_TRAFFIC = {
    "daily_flights": 600,
    "start_minutes": 390,  # 06:30
    "end_minutes": 1290,  # 21:30
    "weights": {},  # vertiport id -> share of demand; missing ones count 1
    "seed": 1,
    "cruise_mps": 66.9,  # 130 kt, the operating profile's cruise
    "terminal_mps": 47.3,  # on the links that leave and reach a FATO
    "takeoff_s": 14.0,
    "landing_s": 23.0,
    "departure_separation_s": 60.0,
    "arrival_separation_s": 90.0,
    "link_separation_m": 1500.0,
    "turnaround_s": 600.0,
    "arrival_management": "hold",
    "max_hold_s": 1800.0,
    "seats": 4,
    "load_factor": 0.8,
    "on_time_s": 300.0,
}
MAX_FLIGHTS = 20000
REPLAY_FLIGHTS = 8000
_EPS = 1e-6


def _number(raw, field, low, high, default):
    if raw is None:
        return default
    if isinstance(raw, bool) or not isinstance(raw, (int, float)) or not math.isfinite(raw):
        raise ValueError(f"{field}: number expected")
    if not low <= raw <= high:
        raise ValueError(f"{field}: must be between {low:g} and {high:g}")
    return float(raw)


def validate_traffic(raw=None, network=None):
    raw = {} if raw is None else raw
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
    weights = {str(key): _number(value, f"weights.{key}", 0, 1000, 1.0) for key, value in weights_raw.items()}
    management = raw.get("arrival_management", d["arrival_management"])
    if management not in ARRIVAL_MANAGEMENT:
        raise ValueError(f"arrival_management: one of {', '.join(ARRIVAL_MANAGEMENT)}")
    out = {
        "daily_flights": whole("daily_flights", 1, MAX_FLIGHTS),
        "start_minutes": start,
        "end_minutes": end,
        "weights": weights,
        "seed": whole("seed", 0, 2**31 - 1),
        "arrival_management": management,
        "seats": whole("seats", 1, 30),
    }
    for key, low, high in (
        ("cruise_mps", 5, 150),
        ("terminal_mps", 3, 150),
        ("takeoff_s", 0, 600),
        ("landing_s", 0, 600),
        ("departure_separation_s", 5, 1800),
        ("arrival_separation_s", 5, 1800),
        ("link_separation_m", 50, 50000),
        ("turnaround_s", 0, 14400),
        ("max_hold_s", 0, 14400),
        ("load_factor", 0, 1),
        ("on_time_s", 0, 3600),
    ):
        out[key] = _number(raw.get(key), key, low, high, d[key])

    def integer(value, field, lo, hi):
        if type(value) is not int or not lo <= value <= hi:
            raise ValueError(f"{field}: integer from {lo} to {hi}")
        return value

    mode = raw.get("demand_mode", "flights")
    if mode not in ("flights", "passengers", "schedule"):
        raise ValueError("demand_mode: flights, passengers or schedule expected")
    hourly = raw.get("hourly_weights", list(demand_profile.HOURLY_DEPARTURE_PCT))
    if not isinstance(hourly, list) or len(hourly) != 24:
        raise ValueError("hourly_weights: 24 hourly weights expected")
    out.update(
        demand_mode=mode,
        daily_passengers=integer(raw.get("daily_passengers", 1920), "daily_passengers", 0, 600000),
        hourly_weights=[_number(v, "hourly_weights", 0, 100000, 0) for v in hourly],
        altitude_layers=integer(raw.get("altitude_layers", 1), "altitude_layers", 1, 4),
        layer_spacing_m=_number(raw.get("layer_spacing_m"), "layer_spacing_m", 30, 1000, 120),
        taxi_speed_mps=_number(raw.get("taxi_speed_mps"), "taxi_speed_mps", 0.2, 15, 1.5),
        fleet=None,
        schedule=[],
    )
    kinds = raw.get("fleet")
    if kinds is not None:
        if not isinstance(kinds, list) or len(kinds) > 32:
            raise ValueError("fleet: at most 32 types expected")
        out["fleet"] = []
        ids = set()
        for kind in kinds:
            if not isinstance(kind, dict):
                raise ValueError("fleet: aircraft type expected")
            key, name = kind.get("id"), kind.get("name", kind.get("id"))
            if not isinstance(key, str) or not 1 <= len(key.strip()) <= 40 or key in ids:
                raise ValueError("fleet.id: unique aircraft type required")
            if not isinstance(name, str) or not 1 <= len(name.strip()) <= 80:
                raise ValueError("fleet.name: aircraft type name required")
            ids.add(key)
            count = integer(kind.get("count"), "fleet.count", 1, 256)
            initial = kind.get("initial", {})
            if not isinstance(initial, dict):
                raise ValueError("fleet.initial: vertiport counts expected")
            initial = {vp: integer(n, "fleet.initial", 0, count) for vp, n in initial.items()}
            if sum(initial.values()) > count:
                raise ValueError("fleet.initial: assigned more aircraft than the type count")
            out["fleet"].append(
                {
                    "id": key,
                    "name": name,
                    "count": count,
                    "initial": initial,
                    "seats": integer(kind.get("seats"), "fleet.seats", 1, 30),
                    "cruise_mps": _number(kind.get("cruise_mps"), "fleet.cruise_mps", 5, 150, out["cruise_mps"]),
                }
            )
    rows = raw.get("schedule", [])
    if not isinstance(rows, list) or len(rows) > MAX_FLIGHTS:
        raise ValueError("schedule: list of up to 20000 OD rows expected")
    for row in rows:
        if not isinstance(row, dict) or any(
            not isinstance(row.get(k), str) or not row[k] for k in ("origin", "destination")
        ):
            raise ValueError("schedule: origin and destination required")
        if row["origin"] == row["destination"]:
            raise ValueError("schedule: origin and destination must differ")
        minute = _number(row.get("departure_minutes"), "schedule.departure_minutes", 0, 1440, None)
        if minute is None or mode == "schedule" and not start <= minute < end:
            raise ValueError("schedule.departure_minutes: must be inside the operating window")
        parsed = {"origin": row["origin"], "destination": row["destination"], "departure_minutes": minute}
        for key, limit in (("count", MAX_FLIGHTS), ("passengers", 600000)):
            if row.get(key) is not None:
                parsed[key] = integer(row[key], "schedule." + key, 1 if key == "count" else 0, limit)
        if "count" not in parsed and "passengers" not in parsed:
            raise ValueError("schedule: count or passengers required")
        out["schedule"].append(parsed)
    if network is not None:
        if out["fleet"] is not None:
            Fleet(network, out)
        if mode == "schedule":
            ports = {vp["id"] for vp in network["vertiports"]}
            if any(r["origin"] not in ports or r["destination"] not in ports for r in out["schedule"]):
                raise ValueError("schedule: unknown origin or destination")
    if mode == "schedule":
        capacity = max((k["seats"] for k in out["fleet"] or []), default=out["seats"])
        if (
            sum(row.get("count", math.ceil(row.get("passengers", 0) / capacity)) for row in out["schedule"])
            > MAX_FLIGHTS
        ):
            raise ValueError("schedule: more than 20000 requested flights")
    return out


def demand(network, traffic, reachable):
    """The day's requests: [{'id', 'origin', 'destination', 'requested_s'}], in time order.

    Each hour of the window gets the share of the stored hourly departure profile;
        within an hour each ordered pair with a route is drawn in proportion to
        weight(origin) x weight(destination).
    """
    capacity = max((kind["seats"] for kind in traffic["fleet"] or []), default=traffic["seats"])
    if traffic["demand_mode"] == "schedule":
        requests = []
        ports = {v["id"] for v in network["vertiports"]}
        for row in traffic["schedule"]:
            if row["origin"] not in ports or row["destination"] not in ports:
                raise ValueError("schedule: unknown origin or destination")
            count = row.get("count", math.ceil(row.get("passengers", 0) / capacity))
            pax = row.get("passengers", round(count * traffic["seats"] * traffic["load_factor"]))
            if len(requests) + count > MAX_FLIGHTS:
                raise ValueError("schedule: more than 20000 requested flights")
            for i in range(count):
                requests.append(
                    {
                        "origin": row["origin"],
                        "destination": row["destination"],
                        "requested_s": row["departure_minutes"] * 60,
                        "requested_passengers": pax // count + (i < pax % count),
                    }
                )
        requests.sort(key=lambda r: r["requested_s"])
        return [dict(r, id=f"FPL{i+1:06d}") for i, r in enumerate(requests)]
    passenger_mode = traffic["demand_mode"] == "passengers"
    pax = (
        traffic["daily_passengers"]
        if passenger_mode
        else round(traffic["daily_flights"] * traffic["seats"] * traffic["load_factor"])
    )
    count_requested = math.ceil(pax / capacity) if passenger_mode else traffic["daily_flights"]
    if count_requested > MAX_FLIGHTS:
        raise ValueError("daily_passengers: more than 20000 flights required at the chosen seat capacity")
    weights = traffic["weights"]
    pairs = [
        (origin, destination, weights.get(origin, 1.0) * weights.get(destination, 1.0))
        for origin, destinations in reachable.items()
        for destination in destinations
    ]
    pairs = [pair for pair in pairs if pair[2] > 0]
    start, end = traffic["start_minutes"] * 60.0, traffic["end_minutes"] * 60.0
    hours = []
    for hour in range(int(start // 3600), int(math.ceil(end / 3600))):
        begin, finish = max(start, hour * 3600.0), min(end, (hour + 1) * 3600.0)
        share = traffic["hourly_weights"][hour % 24] * (finish - begin) / 3600.0
        if finish > begin and share > 0:
            hours.append((begin, finish, share))
    if count_requested and not pairs:
        raise ValueError("weights: at least one reachable OD pair needs demand weight")
    if count_requested and not hours:
        raise ValueError("hourly_weights: at least one operating hour needs demand weight")
    if not count_requested:
        return []
    # Hours first, by largest remainder, so the day adds up to the daily figure and
    # follows the profile even when there are far more pairs than flights.
    total_hour = sum(hour[2] for hour in hours)
    exact = [count_requested * hour[2] / total_hour for hour in hours]
    counts = [int(math.floor(value)) for value in exact]
    short = count_requested - sum(counts)
    for index in sorted(range(len(hours)), key=lambda i: (counts[i] - exact[i], i))[:short]:
        counts[index] += 1
    # Within an hour the pairs are drawn evenly along their cumulative weights from
    # a random start: every pair gets its share over the day without clumping.
    total_pair, edges, running = sum(pair[2] for pair in pairs), [], 0.0
    for pair in pairs:
        running += pair[2]
        edges.append(running)
    rng, requests = random.Random(traffic["seed"]), []
    for hour, count in zip(hours, counts):
        if not count:
            continue
        first = rng.random()
        order = list(range(count))
        rng.shuffle(order)
        for slot in range(count):
            pick = (first + slot) / count * total_pair
            pair = pairs[min(len(pairs) - 1, bisect.bisect_right(edges, pick))]
            at = hour[0] + (order[slot] + rng.random()) / count * (hour[1] - hour[0])
            requests.append((at, pair[0], pair[1]))
    requests.sort()
    return [
        {
            "id": f"FPL{index + 1:06d}",
            "origin": origin,
            "destination": destination,
            "requested_s": min(round(at, 1), end - 0.1),
            "requested_passengers": pax // count_requested + (index < pax % count_requested),
        }
        for index, (at, origin, destination) in enumerate(requests)
    ]


def _stats(values):
    values = sorted(values)
    if not values:
        return {"count": 0, "mean_s": 0.0, "p50_s": 0.0, "p95_s": 0.0, "max_s": 0.0}
    pick = lambda q: values[min(len(values) - 1, int(math.ceil(q * len(values))) - 1)]
    return {
        "count": len(values),
        "mean_s": round(sum(values) / len(values), 1),
        "p50_s": round(pick(0.5), 1),
        "p95_s": round(pick(0.95), 1),
        "max_s": round(values[-1], 1),
    }


def analyze(network, traffic=None):
    """The day's timetable over the network and what it adds up to. Raises
    ValueError when the network cannot carry a flight; `route_design.check` says why."""
    network = route_design.validate(network)
    traffic = validate_traffic(traffic)
    checks = route_design.check(network)
    errors = [item for item in checks if item["level"] == "error"]
    if errors:
        raise ValueError("network: " + errors[0]["message"])
    speeds = {"C": traffic["terminal_mps"], "F": traffic["cruise_mps"], "G": traffic["terminal_mps"]}
    located = route_design.endpoints(network)
    network_graph = route_design.graph(network, located)
    routes = {
        vertiport["id"]: route_design.paths_from(
            network, vertiport["id"], speeds, located, network_graph, all_arrival_fatos=True
        )
        for vertiport in network["vertiports"]
    }
    routes_by_speed = {traffic["cruise_mps"]: routes}
    requests = demand(network, traffic, routes)
    names = {v["id"]: v["name"] for v in network["vertiports"]}
    fleet = Fleet(network, traffic)
    surfaces = {v["id"]: Surface(v, traffic["taxi_speed_mps"]) for v in network["vertiports"]}
    air = Airspace(network, located, traffic)
    end = traffic["end_minutes"] * 60
    queues = defaultdict(deque)
    for request in requests:
        queues[(request["origin"], request["destination"])].append(request)
    heap, queued, blocked = [], {}, {}
    by_port = defaultdict(set)
    for od in queues:
        by_port[od[0]].add(od)
        by_port[od[1]].add(od)

    def wake(od):
        if queues[od] and queues[od][0]["id"] != queued.get(od):
            r = queues[od][0]
            heapq.heappush(heap, (r["requested_s"], r["id"], od))
            queued[od] = r["id"]

    for od in queues:
        wake(od)

    def candidate(request, tails, target, stand_free):
        best, rejected = None, "no_aircraft"
        origin, destination = request["origin"], request["destination"]
        if destination not in routes[origin]:
            return None, "no_route"
        for a in tails:
            ready = max(request["requested_s"], a.ready_s)
            if ready >= end:
                rejected = "operating_window"
                continue
            cruise = a.kind["cruise_mps"]
            routes_for_type = routes_by_speed.setdefault(cruise, {})
            if origin not in routes_for_type:
                routes_for_type[origin] = route_design.paths_from(
                    network, origin, {**speeds, "F": cruise}, located, network_graph, all_arrival_fatos=True
                )
            capacity = min(a.kind["seats"], request["requested_passengers"])
            for path in routes_for_type[origin][destination]:
                outbound = surfaces[origin].path(a.stand.gate, located[path["nodes"][0]]["fato"])
                inbound = surfaces[destination].path(located[path["nodes"][-1]]["fato"], target.gate)
                if outbound is None or inbound is None:
                    if rejected == "no_aircraft":
                        rejected = "no_taxi_path"
                    continue
                earliest_lift = max(ready, max(a.ready_s, traffic["start_minutes"] * 60) + outbound["duration"])
                ideal = max(earliest_lift + traffic["takeoff_s"] + path["time_s"], stand_free) + traffic["landing_s"]
                for layer in range(traffic["altitude_layers"]):
                    if best and (-capacity, ideal, earliest_lift, a.id, layer) >= best[0]:
                        break
                    p = air.plan(
                        path,
                        a,
                        request["requested_s"],
                        stand_free,
                        layer,
                        outbound,
                        inbound,
                        surfaces[origin].single_pad,
                    )
                    if p["lift_off_s"] >= end:
                        rejected = "operating_window"
                        continue
                    if p["hold_s"] > traffic["max_hold_s"] + _EPS:
                        rejected = "hold_limit"
                        continue
                    score = (-capacity, p["touchdown_s"], p["lift_off_s"], a.id, layer)
                    if best is None or score < best[0]:
                        best = score, a, p
        return (best[1:] if best else None), rejected

    flights = []

    def finish(request, a, destination, plan):
        path = plan["path"]
        flight = {k: v for k, v in plan.items() if k not in ("path", "bookings")}
        flight.update(
            request,
            status="completed",
            aircraft_id=a.id,
            type_id=a.kind["id"],
            origin_stand=a.stand.id,
            destination_stand=destination.id,
            passengers=min(a.kind["seats"], request["requested_passengers"]),
            departure_fato=path["nodes"][0],
            arrival_fato=path["nodes"][-1],
            distance_m=round(path["distance_m"]),
            nodes=path["nodes"],
            links=[leg[0] for leg in path["legs"]],
            altitudes_m=[
                (air.altitudes[n] + plan["altitude_layer"] * traffic["layer_spacing_m"]) if n in air.altitudes else 0
                for n in path["nodes"]
            ],
        )
        flights.append(flight)
        return a, destination, flight

    def full_cycle(od):
        # Find the shortest chain of pending departures that closes a loop
        # of full facilities, starting with the requested destination.
        origin, destination = od
        previous = {destination: None}
        todo = deque([destination])
        while todo:
            here = todo.popleft()
            for nxt in sorted(by_port[here]):
                a, b = nxt
                if a != here or not queues[nxt] or b not in routes[a]:
                    continue
                if b == origin:
                    cycle = [nxt]
                    while previous[here] is not None:
                        step = previous[here]
                        cycle.append(step)
                        here = step[0]
                    return [od, *reversed(cycle)]
                if b not in previous and fleet.free(b) is None:
                    previous[b] = nxt
                    todo.append(b)
        return []

    def exchange(cycle):
        # Bind each inbound flight to the stand its successor actually frees.
        requests = [queues[od][0] for od in cycle]
        tails = [
            min(
                fleet.candidates(r["origin"]),
                key=lambda a: (-min(a.kind["seats"], r["requested_passengers"]), a.ready_s, a.id),
            )
            for r in requests
        ]
        n = len(tails)
        for first in range(n):
            floor = [0.0] * n
            for _ in range(n + 2):
                booked, plans = [], [None] * n
                for step in range(n):
                    i = (first + step) % n
                    target = tails[(i + 1) % n].stand
                    chosen, _ = candidate(requests[i], [tails[i]], target, floor[i])
                    if not chosen:
                        break
                    plans[i] = chosen[1]
                    booked.extend(air.commit(plans[i]))
                if all(plans):
                    release = [plans[(i + 1) % n]["stand_release_s"] for i in range(n)]
                    if all(p["touchdown_s"] - traffic["landing_s"] + _EPS >= release[i] for i, p in enumerate(plans)):
                        return [finish(requests[i], tails[i], tails[(i + 1) % n].stand, plans[i]) for i in range(n)]
                air.undo(booked)
                if not all(plans):
                    break
                floor = release
        return None

    while heap:
        _, head, od = heapq.heappop(heap)
        if queued.get(od) != head:
            continue  # An exchange consumed this head.
        del queued[od]
        if not queues[od]:
            continue
        request = queues[od][0]
        orig, dest = od
        tails = fleet.candidates(orig)
        target = fleet.free(dest)
        consumed = [od]
        moves = None
        if not routes[orig].get(dest):
            reason = "no_route"
        elif not tails:
            reason = "no_aircraft"
        elif target is None:
            reason = "destination_full"
            if fleet.free(orig) is None:
                cycle = full_cycle(od)
                if cycle and all(fleet.candidates(port) for port, _ in cycle):
                    moves = exchange(cycle)
                    if moves:
                        consumed = cycle
        else:
            available = sorted((s for s in fleet.stands[dest] if s.aircraft is None), key=lambda s: s.free_s)
            for target in available:
                chosen, reason = candidate(request, tails, target, target.free_s)
                if chosen:
                    a, p = chosen
                    air.commit(p)
                    moves = [finish(request, a, target, p)]
                    break
        if not moves:
            blocked[od] = reason
            continue
        wakeable = set()
        for src, dst in consumed:
            queues[src, dst].popleft()
            wakeable.update(by_port[src], by_port[dst])
        fleet.dispatch(moves, traffic["turnaround_s"])
        for changed in wakeable:
            if changed in blocked or changed in consumed:
                blocked.pop(changed, None)
                wake(changed)

    for od, queue in queues.items():
        for r in queue:
            flights.append({**r, "status": "unresolved", "reason": blocked.get(od, "no_aircraft")})
    flights.sort(key=lambda f: f["id"])
    unresolved = [f for f in flights if f["status"] == "unresolved"]
    report = _report(network, traffic, checks, flights, len(unresolved), located, speeds, air, names, routes)
    for vp in report["vertiports"]:
        vp["surface_model"] = surfaces[vp["id"]].kind
    report["fleet"] = fleet.report()
    report["unresolved_requests"] = [
        {
            "id": f["id"],
            "origin": f["origin"],
            "destination": f["destination"],
            "requested_s": f["requested_s"],
            "passengers": f["requested_passengers"],
            "reason": f["reason"],
        }
        for f in unresolved
    ]
    unmet = Counter()
    for flight in flights:
        missing = flight["requested_passengers"] - flight.get("passengers", 0)
        if missing:
            unmet[flight.get("reason", "seat_capacity")] += missing
    report["totals"].update(
        fleet_size=len(fleet.aircraft),
        unmet_passenger_reasons=dict(unmet),
        unresolved_reasons=dict(Counter(f["reason"] for f in unresolved)),
        delay_reasons=dict(Counter(reason for f in flights for reason in f.get("delay_reasons", []))),
    )
    return report


def _report(network, traffic, checks, flights, unresolved, located, speeds, air, names, routes):
    done = [flight for flight in flights if flight["status"] == "completed"]
    start, end = traffic["start_minutes"] * 60.0, traffic["end_minutes"] * 60.0
    last = max([end] + [flight["at_stand_s"] for flight in done])
    hours = range(int(start // 3600), int(math.ceil(last / 3600)))
    hourly = {
        hour: {
            "hour": hour,
            "requested": 0,
            "departures": 0,
            "arrivals": 0,
            "hold_aircraft_minutes": 0.0,
            "peak_airborne": 0,
        }
        for hour in hours
    }
    for flight in flights:
        hourly[min(max(int(flight["requested_s"] // 3600), hours.start), hours.stop - 1)]["requested"] += 1
    events = []
    from_port, to_port, by_link = defaultdict(list), defaultdict(list), defaultdict(list)
    for flight in done:
        from_port[flight["origin"]].append(flight)
        to_port[flight["destination"]].append(flight)
        for i, link in enumerate(flight["links"]):
            entry = flight["times"][i] + (flight["hold_s"] if i == len(flight["links"]) - 1 else 0)
            by_link[link].append((entry, flight["nodes"][i]))
        hourly[int(flight["lift_off_s"] // 3600)]["departures"] += 1
        hourly[min(int(flight["touchdown_s"] // 3600), hours.stop - 1)]["arrivals"] += 1
        if flight["hold_s"] > 0:
            at = flight["times"][-2]
            until = at + flight["hold_s"]
            while at < until:
                hour = int(at // 3600)
                stop = min(until, (hour + 1) * 3600)
                hourly[hour]["hold_aircraft_minutes"] += (stop - at) / 60.0
                at = stop
        events += [(flight["lift_off_s"], 1), (flight["touchdown_s"], -1)]
    airborne = peak_airborne = 0
    for at, change in sorted(events):
        airborne += change
        peak_airborne = max(peak_airborne, airborne)
        row = hourly[min(int(at // 3600), hours.stop - 1)]
        row["peak_airborne"] = max(row["peak_airborne"], airborne)
    for row in hourly.values():
        row["hold_aircraft_minutes"] = round(row["hold_aircraft_minutes"], 1)

    requested_pax = sum(f["requested_passengers"] for f in flights)
    carried_pax = sum(f["passengers"] for f in done)
    on_time = [flight for flight in done if flight["arrival_delay_s"] <= traffic["on_time_s"]]
    affected = [flight for flight in done if flight["hold_s"] > 0 or flight["arrival_delay_s"] > traffic["on_time_s"]]
    totals = {
        "planned": len(flights),
        "completed": len(done),
        "unresolved": unresolved,
        "completion_pct": round(100.0 * len(done) / len(flights), 1) if flights else 0.0,
        "on_time_count": len(on_time),
        "on_time_pct": round(100.0 * len(on_time) / len(done), 1) if done else 0.0,
        "congestion_pct": round(100.0 * len(affected) / len(done), 1) if done else 0.0,
        "planned_passengers": requested_pax,
        "transported_passengers": carried_pax,
        "unmet_passengers": requested_pax - carried_pax,
        "departure_delay": _stats([flight["departure_delay_s"] for flight in done]),
        "arrival_delay": _stats([flight["arrival_delay_s"] for flight in done]),
        "hold": _stats([flight["hold_s"] for flight in done if flight["hold_s"] > 0]),
        "held_flights": sum(1 for flight in done if flight["hold_s"] > 0),
        "hold_total_s": round(sum(flight["hold_s"] for flight in done), 1),
        "peak_airborne": peak_airborne,
        "flight_km": round(sum(flight["distance_m"] for flight in done) / 1000.0, 1),
        "mean_flight_time_s": (
            round(sum(flight["touchdown_s"] - flight["lift_off_s"] for flight in done) / len(done), 1) if done else 0.0
        ),
    }
    window = max(1.0, end - start)
    vertiports = []
    for vertiport in network["vertiports"]:
        out, into = from_port[vertiport["id"]], to_port[vertiport["id"]]
        used = sum(
            air.pads[route_design.route_network.fato_id(vertiport["id"], item["id"])].busy(start, end)
            for item in vertiport["fatos"]
        )
        peak = 0
        for hour in hours:
            count = sum(1 for flight in out if int(flight["lift_off_s"] // 3600) == hour) + sum(
                1 for flight in into if int(flight["touchdown_s"] // 3600) == hour
            )
            peak = max(peak, count)
        vertiports.append(
            {
                "id": vertiport["id"],
                "name": vertiport["name"],
                "departures": len(out),
                "arrivals": len(into),
                "movements": len(out) + len(into),
                "peak_hour_movements": peak,
                "mean_departure_delay_s": round(sum(f["departure_delay_s"] for f in out) / len(out), 1) if out else 0.0,
                "mean_hold_s": round(sum(f["hold_s"] for f in into) / len(into), 1) if into else 0.0,
                "held_arrivals": sum(1 for f in into if f["hold_s"] > 0),
                "fato_utilization": round(min(1.0, used / (window * len(vertiport["fatos"]))), 4),
            }
        )
    link_rows = []
    for link in network["links"]:
        passing = by_link[link["id"]]
        forward = sum(1 for _, origin in passing if origin == link["from"])
        by_hour = {}
        for at, origin in passing:
            direction = origin == link["from"]
            key = (int(at // 3600), direction)
            by_hour[key] = by_hour.get(key, 0) + 1
        peak = max(by_hour.values(), default=0)
        capacity = 3600.0 * speeds[link["segment"]] / traffic["link_separation_m"]
        layers = traffic["altitude_layers"] if link["segment"] == "F" else 1
        occupied = sum(
            cal.busy(start, end)
            for i in range(layers)
            if (cal := air.calendars.get(("link", link["id"], i))) is not None
        )
        link_rows.append(
            {
                "id": link["id"],
                "from": link["from"],
                "to": link["to"],
                "segment": link["segment"],
                "length_m": round(route_design.distance_m(located[link["from"]], located[link["to"]])),
                "flights": len(passing),
                "forward": forward,
                "backward": len(passing) - forward,
                "peak_hour_one_way": peak,
                "capacity_per_hour": round(capacity, 1),
                "occupied_fraction": round(occupied / (layers * window), 4),
                "peak_utilization": round(min(1.0, peak / capacity), 4) if capacity else 0.0,
            }
        )
    pairs = {}
    for flight in done:
        row = pairs.setdefault(
            (flight["origin"], flight["destination"]),
            {"flights": 0, "delay": 0.0, "hold": 0.0, "time": 0.0, "distance_m": flight["distance_m"]},
        )
        row["flights"] += 1
        row["delay"] += flight["arrival_delay_s"]
        row["hold"] += flight["hold_s"]
        row["time"] += flight["touchdown_s"] - flight["lift_off_s"]
    pair_rows = [
        {
            "origin": origin,
            "destination": destination,
            "origin_name": names[origin],
            "destination_name": names[destination],
            "flights": row["flights"],
            "distance_km": round(row["distance_m"] / 1000.0, 1),
            "mean_flight_time_s": round(row["time"] / row["flights"], 1),
            "mean_arrival_delay_s": round(row["delay"] / row["flights"], 1),
            "mean_hold_s": round(row["hold"] / row["flights"], 1),
        }
        for (origin, destination), row in sorted(pairs.items(), key=lambda item: -item[1]["flights"])
    ]
    bins = [
        ("≤0", lambda d: d <= 0),
        ("0–5분", lambda d: 0 < d <= 300),
        ("5–15분", lambda d: 300 < d <= 900),
        ("15–30분", lambda d: 900 < d <= 1800),
        ("30분 이상", lambda d: d > 1800),
    ]
    delay_bins = [
        {"label": label, "count": sum(1 for flight in done if test(flight["arrival_delay_s"]))} for label, test in bins
    ]
    connected = sum(len(destinations) for destinations in routes.values())
    return {
        "schema_version": SCHEMA_VERSION,
        "network": network,
        "traffic": traffic,
        "checks": checks,
        "totals": totals,
        "hourly": [hourly[hour] for hour in hours],
        "vertiports": vertiports,
        "links": link_rows,
        "pairs": pair_rows,
        "delay_bins": delay_bins,
        "connected_pairs": connected,
        "replay": {
            "start_s": start,
            "end_s": last,
            "truncated": len(done) > REPLAY_FLIGHTS,
            "flights": [
                {
                    key: flight[key]
                    for key in (
                        "id",
                        "origin",
                        "destination",
                        "lift_off_s",
                        "touchdown_s",
                        "hold_s",
                        "nodes",
                        "times",
                        "aircraft_id",
                        "type_id",
                        "passengers",
                        "altitude_layer",
                        "altitudes_m",
                        "origin_stand",
                        "destination_stand",
                        "requested_s",
                        "requested_passengers",
                        "delay_reasons",
                        "links",
                        "taxi_out_s",
                        "taxi_in_s",
                        "at_stand_s",
                        "taxi_out_points_m",
                        "taxi_in_points_m",
                        "stand_release_s",
                    )
                }
                for flight in done[:REPLAY_FLIGHTS]
            ],
        },
    }


def describe():
    return {
        "schema_version": SCHEMA_VERSION,
        "traffic": validate_traffic(),
        "arrival_management": [{"id": key, "label": label} for key, label in ARRIVAL_MANAGEMENT.items()],
        "hourly_departure_pct": list(demand_profile.HOURLY_DEPARTURE_PCT),
        "limits": {
            "daily_flights": MAX_FLIGHTS,
            "daily_passengers": 600000,
            "fleet_types": 32,
            "type_count": 256,
            "schedule_rows": MAX_FLIGHTS,
            "altitude_layers": [1, 4],
            "layer_spacing_m": [30, 1000],
        },
    }
