"""Where each stand's ground crew are and what they are about to do (display only).

2026-11-25, user: "계단 설치 요원 없음, 충전 요원 -> 비행기 뚫고 들어감, 사람들이 갑자기 생겨남, 뭔가 시설 내부 외부에
대기하고있다가 걸어가서 하게끔". Every stand with a lounge has three people: the stair hand, the marshaller and the
charging hand. When nothing is happening they stand in the lounge (`crew_m` in the layout), visible through its glass;
they walk out of its door when there is something to do and back in afterwards. Every walk goes round the deck's rooms,
shelters and cabinets and round any aircraft standing on the deck (passenger_boarding.crew_walk), and nobody stands
inside an aircraft: the charging hand plugs in from beside the port, not from inside the hull.

The answer is a timeline per person, not a position: segments with day times, so the display can draw them walking
between its requests (one request is twelve seconds of the day at 8x) and knows what comes next. Nothing here decides
anything - the energy model says when the cable is connected, the ground controller when an aircraft moves, and the
boarding schedules when people get on and off; this only says where a person would be while that happens.
"""
import math

from digital_twin.model_library import flight_plan
from digital_twin.model_library import passenger_boarding as boarding

SCHEMA = 2
CREW_ASSET_ID = "kenney_blocky_person_q"
CREW_HEIGHT_M = 1.75
CREW_MPS = boarding.CREW_MPS
CABLE_MPS = 1.0               # walking with the cable in hand
PLUG_S = 6.0                  # plugging in, or unplugging
MARSHAL_RANGE_M = 60.0        # the marshaller signals an aircraft this close
KEEP_S = 30.0                 # a finished job is still sent this long: longer than an answer takes at 8x (12 s)


def _marks(points):
    out = [0.0]
    for a, b in zip(points, points[1:]):
        out.append(out[-1] + math.dist(a, b))
    return out


def _metres(a, b):
    return math.hypot((b[0] - a[0]) * 111320.0 * math.cos(math.radians(a[1])), (b[1] - a[1]) * 111320.0)


def _bearing(a, b):
    return math.degrees(math.atan2((b[0] - a[0]) * math.cos(math.radians(a[1])), b[1] - a[1])) % 360


def _lonlat_marks(path):
    out = [0.0]
    for a, b in zip(path, path[1:]):
        out.append(out[-1] + _metres(a, b))
    return out


def moving(action, t0, path, speed, cable=False):
    """A walk along `path` ([lon, lat] points) at `speed`, starting at day time t0."""
    path = [[round(p[0], 8), round(p[1], 8)] for p in path]
    marks = _lonlat_marks(path)
    length = marks[-1]
    return {"action": action, "t0": round(t0, 2), "t1": round(t0 + length / speed, 2), "path": path,
            "d": [round(m, 3) for m in marks], "cable": cable}


def standing(action, t0, t1, point, heading):
    """Standing at `point` from t0 to t1 (None: until further notice), facing `heading` degrees."""
    return {"action": action, "t0": round(t0, 2), "t1": None if t1 is None else round(t1, 2),
            "path": [[round(point[0], 8), round(point[1], 8)]], "d": [0.0], "heading": round(heading % 360, 1)}


def _along(path, marks, at):
    at = max(0.0, min(marks[-1], at))
    for i in range(1, len(marks)):
        if marks[i] >= at or i == len(marks) - 1:
            span = marks[i] - marks[i - 1]
            f = (at - marks[i - 1]) / span if span > 0 else 0.0
            a, b = path[i - 1], path[i]
            return [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f]
    return list(path[-1])


def sub_path(path, marks, start, end):
    """The part of a path between two distances along it (reversed when end < start)."""
    lo, hi = sorted((start, end))
    inner = [p for p, m in zip(path, marks) if lo < m < hi]
    out = [_along(path, marks, lo), *inner, _along(path, marks, hi)]
    return out if end >= start else out[::-1]


def stair_times(schedule):
    """When the stair hand has the stair out, and when it is folded again (passenger_boarding.js stairTimes)."""
    crew = schedule.get("crew") or {}
    hold = float(crew.get("hold_s") or 0.0) if schedule.get("alighting") else 0.0
    return (max(boarding.STAIR_OPEN_S, float(crew.get("at_post_s") or 0.0)),
            float(schedule["duration_s"]) - boarding.STAIR_OPEN_S + hold)


def stair_segments(schedule, t0):
    """The stair hand's part in one boarding or getting off that starts at day time t0: out to the stair (getting off:
    from where they were waiting), there while people pass, back into the lounge once the stair is folded. The same
    times as passenger_boarding.js crewAt."""
    crew = schedule.get("crew")
    if not crew or not crew.get("path"):
        return []
    path, marks = crew["path"], crew["distances_m"]
    mps = float(crew.get("walk_mps") or CREW_MPS)
    total = marks[-1]
    alighting = bool(schedule.get("alighting"))
    start = float(crew.get("wait_m") or 0.0) if alighting else 0.0
    walk = (total - start) / mps
    _, close = stair_times(schedule)
    if alighting:
        releases = schedule.get("release_s") or [0.0]
        routes = schedule.get("passenger_routes") or []
        sill = (routes[-1].get("sill_distance_m") if routes else 0.0) or 0.0
        hold = float(crew.get("hold_s") or 0.0)
        clear = schedule.get("door_clear_s") if schedule.get("boarding_motion") else None
        done = max(close, clear if clear is not None else
                   releases[-1] + hold + (sill + 4.0) / float(schedule.get("walk_mps") or 1.15))
    else:
        done = max(walk + 0.5, close)
    done = max(done, walk)
    post = path[-1]
    face = _bearing(post, crew.get("face") or post)
    return [moving("stair", t0, sub_path(path, marks, start, total), mps),
            standing("assist", t0 + walk, t0 + done, post, face),
            moving("home", t0 + done, path[::-1], mps)]


def stair_wait(schedule, t0, facing):
    """An arriving aircraft's stair hand: out of the lounge as it taxis in, waiting a few metres short of the stair."""
    crew = schedule.get("crew")
    if not crew or not crew.get("path"):
        return []
    path, marks = crew["path"], crew["distances_m"]
    mps = float(crew.get("walk_mps") or CREW_MPS)
    wait = float(crew.get("wait_m") or 0.0)
    out = moving("out", t0, sub_path(path, marks, 0.0, wait), mps)
    spot = out["path"][-1]
    return [out, standing("ready", out["t1"], None, spot, _bearing(spot, facing))]


class GroundCrew:
    """Keeps, per stand and role, the segments last worked out, so that a job that has just ended still ends with its
    walk back in, and a day moved backwards forgets them."""

    def __init__(self):
        self.memory = {}          # (deck, stand, role) -> {"segments": [...], "seen": t, "plugged": bool, "aircraft": id}
        self.completed = {}       # (aircraft, parked_at) -> first day time it was seen charged
        self.routes = {}
        self.footprints = {}      # one projected outline per aircraft, only for the current engine
        self.starts = {}          # (aircraft, phase, flight) -> the day time that phase was first seen to begin
        self.clock = None

    def _start(self, aircraft, now):
        """When the aircraft's current phase began, fixed the first time it is seen: the engine re-derives a taxi's
        elapsed time from the distance run, so `now - elapsed` wanders by a fraction of a second between answers."""
        key = (aircraft.aircraft_id, aircraft.phase, (aircraft.flight or {}).get("flight_id"))
        if key not in self.starts:
            if len(self.starts) > 4096:
                self.starts.clear()
            self.starts[key] = round(now - aircraft.elapsed, 2)
        return self.starts[key]

    # ---------------------------------------------------------------- geometry
    def _way(self, layout, deck, stand, role, target, rings_key, rings, reverse=False):
        """A member of the crew's walk between their spot in the lounge and a place on the deck ([lon, lat] points)."""
        key = (deck, stand, role, tuple(round(v, 2) for v in target), rings_key, reverse)
        found = self.routes.get(key)
        if found is None:
            local, position, _ = boarding.deck_axes(layout)
            station = boarding.crew_station(layout, stand, role)
            obstacles, bounds = boarding.deck_obstacles(layout, local)
            points = boarding.crew_way(station, target, obstacles, bounds, rings)
            found = [position(p) for p in (points[::-1] if reverse else points)]
            if len(self.routes) > 4096:
                self.routes.clear()
            self.routes[key] = found
        return found

    def _walk(self, layout, start, end, rings_key, rings):
        key = ("walk", id(layout), tuple(round(v, 2) for v in start), tuple(round(v, 2) for v in end), rings_key)
        found = self.routes.get(key)
        if found is None:
            local, position, _ = boarding.deck_axes(layout)
            obstacles, bounds = boarding.deck_obstacles(layout, local)
            found = [position(p) for p in boarding.crew_walk(start, end, obstacles, bounds, rings)]
            self.routes[key] = found
        return found

    def _standing_aircraft(self, engine, deck, layout):
        """Every aircraft standing still on this deck, as rings in its axes and a key that changes when one moves."""
        rings, key = [], []
        frame = layout["frame"]
        axes = frame["latitude"], frame["longitude"], frame.get("heading_deg", 0)
        for other in engine.aircraft.values():
            # parked, or held on its stand for boarding before it taxis (gate_out), or waiting on the deck
            on_deck = other.vertiport == deck or (other.phase == "gate_out" and (other.flight or {}).get("origin") == deck)
            if other.airborne or not on_deck or other.speed_mps > 0.05 or other.phase not in ("parked", "gate_out", "gate_in"):
                continue
            # The display route key below rounds positions. Footprint geometry
            # must follow even a sub-centimetre change on the stand.
            pose = other.asset_id, other.longitude, other.latitude, other.heading or 0.0
            cached = self.footprints.get(other.aircraft_id)
            if cached is None or cached[:2] != (axes, pose):
                found = boarding.parked_rings(layout, *pose)
                self.footprints[other.aircraft_id] = axes, pose, found
            else:
                found = cached[2]
            rings.extend(found)
            key.append((other.aircraft_id, round(other.longitude, 7), round(other.latitude, 7), round(other.heading or 0, 1)))
        return tuple(rings), tuple(sorted(key))

    # ---------------------------------------------------------------- the jobs
    def _marshal(self, engine, aircraft, deck, stand, layout, now, rings, rings_key):
        from user_application.uam_mission.scenario_observation import marshaller_post
        gate = next((g for g in layout.get("gates", ()) if g["id"] == stand), None)
        if not gate:
            return None
        radius = max(engine._ground_radius(aircraft), float(layout.get("dimensions", {}).get("vehicle_d_m", 14)) / 2)
        post = marshaller_post(layout, gate, radius)
        if post is None:
            return None            # no safe place on this deck: nobody stands in traffic
        local, position, _ = boarding.deck_axes(layout)
        target = local(post)
        lonlat = position(target)
        for other in engine.aircraft.values():          # another aircraft (manual taxi too) standing on the post
            if other is aircraft or other.airborne or other.vertiport not in (deck, None):
                continue
            if _metres(lonlat, (other.longitude, other.latitude)) < max(radius, engine._ground_radius(other)) + 2:
                return None
        t0 = self._start(aircraft, now)
        path = self._way(layout, deck, stand, "marshaller", target, rings_key, rings)
        if not path:
            return None
        out = moving("out", t0, path, CREW_MPS)
        gate_lat, gate_lon = flight_plan._local_to_global(layout["frame"], *gate["center_m"])
        near = _metres((aircraft.longitude, aircraft.latitude), (gate_lon, gate_lat)) <= MARSHAL_RANGE_M
        signalling = near and (aircraft.speed_mps > 0.1 or aircraft.instruction.get("action") == "ground_wait")
        face = _bearing(out["path"][-1], (aircraft.longitude, aircraft.latitude))
        return {"segments": [out, standing("signal" if signalling else "idle", out["t1"], None, out["path"][-1], face)],
                "aircraft": aircraft.aircraft_id, "flight_id": (aircraft.flight or {}).get("flight_id"),
                "rings": (rings_key, rings)}

    def _charge(self, engine, aircraft, layout, now, rings, rings_key, held):
        from digital_twin.simulation import scenario_energy
        energy = aircraft.energy
        socket = scenario_energy._connection(engine, aircraft)
        if not socket:
            return None
        charger = next(c for c in layout['chargers'] if c['id'] == socket['charger_id'])
        deck, stand = aircraft.vertiport, aircraft.stand
        local, position, from_position = boarding.deck_axes(layout)
        obstacles, _ = boarding.deck_obstacles(layout, local)
        # Where the hand stands at the cabinet: in front of its face toward the stand, clear of its box.
        centre = local(charger["center_m"])
        aircraft_at = from_position((aircraft.longitude, aircraft.latitude))
        toward = (aircraft_at[0] - centre[0], aircraft_at[1] - centre[1])
        length = math.hypot(*toward) or 1.0
        toward = (toward[0] / length, toward[1] / length)
        cabinet = boarding.clear_of(centre, toward, obstacles, ())
        # Where the hand stands to plug in: beside the port on the cabinet's side, outside the aircraft.
        heading = math.radians(aircraft.heading or 0.0)
        forward = local((math.sin(heading), math.cos(heading)))
        right = (forward[1], -forward[0])
        outlet = from_position((socket['longitude_deg'], socket['latitude_deg']))
        side = 1.0 if sum((outlet[i] - aircraft_at[i]) * right[i] for i in (0, 1)) >= 0 else -1.0
        outward = (right[0] * side, right[1] * side)
        port = tuple(aircraft_at[i] + forward[i] * socket["port_forward_m"] + outward[i] * socket["port_right_m"] for i in (0, 1))
        # The rings already include walking clearance. Stand at their edge to reach the inlet.
        approach = boarding.cabin_profile(aircraft.asset_id).get("charging_port", {}).get("worker_forward_m", 0.0)
        beside = tuple(port[i] + forward[i] * approach + outward[i] * .4 for i in (0, 1))
        plug = boarding.clear_of(beside, outward, obstacles, rings, clearance=0.0)
        port_ll, plug_ll = position(port), position(plug)
        face_port = _bearing(plug_ll, port_ll)
        out_way = self._way(layout, deck, stand, "charger", cabinet, rings_key, rings)
        cable_way = self._walk(layout, cabinet, plug, rings_key, rings)
        back_way = self._way(layout, deck, stand, "charger", plug, rings_key, rings, reverse=True)
        if not (out_way and cable_way and back_way):
            return None
        cable_s = _lonlat_marks(cable_way)[-1] / CABLE_MPS
        out_s = _lonlat_marks(out_way)[-1] / CREW_MPS
        eligible = energy.parked_at + energy.profile["connect_delay_s"]
        if aircraft.unloading:
            eligible = max(eligible, aircraft.unloading["from_s"] + aircraft.unloading["duration_s"])
        if held and held.get("parking") == (aircraft.aircraft_id, energy.parked_at):
            # Clearing the unloading schedule must not move an already announced job into the past.
            eligible = max(eligible, held["eligible"])
        begin = eligible - cable_s - out_s
        segments = [moving("out", begin, out_way, CREW_MPS),
                    moving("walk", begin + out_s, cable_way, CABLE_MPS, cable=True),
                    standing("plug", eligible, eligible + PLUG_S, plug_ll, face_port),
                    moving("back", eligible + PLUG_S, back_way, CREW_MPS)]
        key = (aircraft.aircraft_id, energy.parked_at)
        if energy.charge_state == "complete":
            seen = self.completed.get(key)
            if seen is None or seen > now:
                seen = self.completed[key] = now
            seen = max(seen, segments[-1]["t1"])
            segments += self._unplug(layout, deck, stand, seen, plug_ll, cabinet, plug, face_port, rings_key, rings)
        return {"segments": segments, "aircraft": aircraft.aircraft_id, "parking": key, "eligible": eligible,
                "connection": socket, "cabinet": [socket["longitude_deg"], socket["latitude_deg"]],
                "port": port_ll, "charger_id": socket["charger_id"], "state": energy.charge_state,
                "plugged": energy.charge_state != "complete",
                "unplug": (layout, deck, stand, plug_ll, cabinet, plug, face_port, rings_key, rings)}

    def _unplug(self, layout, deck, stand, t, plug_ll, cabinet, plug, face_port, rings_key, rings):
        """Charged (or leaving): out again to the port, unplug, the cable back to the cabinet, back in."""
        to_port = self._way(layout, deck, stand, "charger", plug, rings_key, rings)
        to_cabinet = self._walk(layout, cabinet, plug, rings_key, rings)[::-1]
        to_lounge = self._way(layout, deck, stand, "charger", cabinet, rings_key, rings, reverse=True)
        if not (to_port and to_cabinet and to_lounge):
            return []
        go = moving("return", t, to_port, CREW_MPS)
        unplug = standing("unplug", go["t1"], go["t1"] + PLUG_S, plug_ll, face_port)
        stow = moving("stow", unplug["t1"], to_cabinet, CABLE_MPS, cable=True)
        home = moving("home", stow["t1"], to_lounge, CREW_MPS)
        return [go, unplug, stow, home]

    # ---------------------------------------------------------------- the deck
    def _jobs(self, engine, now):
        """(deck, stand, role) -> what that member of the crew is doing, from what every aircraft is doing now."""
        jobs = {}
        standing_cache = {}

        def rings_of(deck, layout):
            if deck not in standing_cache:
                standing_cache[deck] = self._standing_aircraft(engine, deck, layout)
            return standing_cache[deck]
        for aircraft in engine.aircraft.values():
            flight = aircraft.flight
            if aircraft.phase in ("gate_out", "gate_in") and flight:
                departing = aircraft.phase == "gate_out"
                deck = flight["origin"] if departing else flight["destination"]
                stand = aircraft.stand if departing else (
                    (aircraft.clearance.stand if aircraft.clearance else None) or flight.get("arrival_stand"))
                layout = engine._layout(deck) if deck else None
                if not layout or not boarding.crew_station(layout, stand, "marshaller"):
                    continue
                rings, rings_key = rings_of(deck, layout)
                marshal = self._marshal(engine, aircraft, deck, stand, layout, now, rings, rings_key)
                if marshal:
                    jobs[(deck, stand, "marshaller")] = marshal
                route = aircraft.route
                t0 = self._start(aircraft, now)
                if departing and route and route.boarding and int(aircraft.passengers or 0):
                    segments = stair_segments(route.boarding, t0)
                    if segments:
                        jobs[(deck, stand, "stair")] = {"segments": segments, "aircraft": aircraft.aircraft_id}
                elif not departing and route and route.alighting and int(aircraft.passengers or 0):
                    gate = next((g for g in layout.get("gates", ()) if g["id"] == stand), None)
                    if gate:
                        lat, lon = flight_plan._local_to_global(layout["frame"], *gate["center_m"])
                        segments = stair_wait(route.alighting, t0, (lon, lat))
                        if segments:
                            jobs[(deck, stand, "stair")] = {"segments": segments, "aircraft": aircraft.aircraft_id,
                                                            "rings": (rings_key, rings)}
                continue
            if aircraft.phase != "parked" or aircraft.vertiport is None or not aircraft.stand:
                continue
            deck, stand = aircraft.vertiport, aircraft.stand
            layout = engine._layout(deck)
            if not boarding.crew_station(layout, stand, "charger"):
                continue
            unloading = aircraft.unloading
            if unloading and unloading.get("schedule"):
                segments = stair_segments(unloading["schedule"], unloading["from_s"])
                if segments:
                    jobs[(deck, stand, "stair")] = {"segments": segments, "aircraft": aircraft.aircraft_id}
            energy = aircraft.energy
            if energy.parked_at is not None and energy.charge_state in ("connecting", "charging", "complete"):
                rings, rings_key = rings_of(deck, layout)
                held = self.memory.get((deck, stand, "charger"))
                job = self._charge(engine, aircraft, layout, now, rings, rings_key, held)
                if job:
                    jobs[(deck, stand, "charger")] = job
        return jobs

    def _finish(self, held, now, engine):
        """A job that has just stopped being one: whatever was open-ended ends now, followed by the walk back in (and,
        for a charging hand whose cable is still in, unplugging it first)."""
        segments = [dict(s) for s in held["segments"]]
        end = held["seen"]
        last = segments[-1]
        if held.get("plugged") and held.get("unplug"):
            layout, deck, stand, plug_ll, cabinet, plug, face_port, rings_key, rings = held["unplug"]
            t = max(end, last["t1"] if last["t1"] is not None else end)
            segments += self._unplug(layout, deck, stand, t, plug_ll, cabinet, plug, face_port, rings_key, rings)
            return segments
        if last["t1"] is None:
            last["t1"] = round(max(end, last["t0"]), 2)
            back = held.get("home")
            if back:
                segments.append(moving("home", last["t1"], back, CREW_MPS))
        return segments

    def stations(self, engine):
        """Where every stand's crew wait, compactly (sent with every answer; the display stands anybody without a job
        there): deck -> {deck_m, stands: {stand: [lon, lat, dlon, dlat, bearing]}} - the stair hand's place, the step
        to the next one's (marshaller, then charging hand) and the way they face."""
        key = tuple(sorted((deck, id((record or {}).get("layout"))) for deck, record in getattr(engine, "_vertiports", {}).items()))
        if getattr(self, "_stations_key", None) == key:
            return self._stations
        out = {}
        for deck, record in getattr(engine, "_vertiports", {}).items():
            layout = (record or {}).get("layout") or {}
            stands = {}
            for point in layout.get("boarding_points", ()):
                stand = point.get("gate")
                first, second = (boarding.crew_station(layout, stand, role) for role in boarding.CREW_ROLES[:2])
                if not first or not second:
                    continue
                position = boarding.deck_axes(layout)[1]
                a, b = position(first["spot"]), position(second["spot"])
                stands[stand] = [round(a[0], 8), round(a[1], 8), round(b[0] - a[0], 9), round(b[1] - a[1], 9), first["bearing_deg"]]
            if stands:
                out[deck] = {"deck_m": round(engine._deck_height(deck), 2), "stands": stands}
        self._stations_key, self._stations = key, out
        return out

    def rows(self, engine, now):
        """The crew who have something to do (or are just walking back in); everybody else is in their place."""
        if self.clock is not None and now < self.clock - 1.0:       # the day was moved back: start again
            self.memory.clear()
            self.completed.clear()
            self.starts.clear()
        self.clock = now
        jobs = self._jobs(engine, now)
        rows = []
        for key in sorted(set(jobs) | set(self.memory)):
            deck, stand, role = key
            layout = engine._layout(deck)
            station = boarding.crew_station(layout, stand, role)
            if not station:
                self.memory.pop(key, None)
                continue
            job, held = jobs.get(key), self.memory.get(key)
            if job:
                job["seen"] = now
                last = job["segments"][-1]
                if last["t1"] is None:                   # open-ended: the way back in from where they stand
                    rings_key, rings = job.get("rings") or ((), ())
                    job["home"] = self._way(layout, deck, stand, role, boarding.deck_axes(layout)[2](last["path"][-1]),
                                            rings_key, rings, reverse=True)
                self.memory[key] = job
                segments = job["segments"]
            else:
                if "finished" not in held:
                    held["finished"] = self._finish(held, now, engine)
                segments = held["finished"]
                if segments[-1]["t1"] is not None and segments[-1]["t1"] < now - KEEP_S:
                    del self.memory[key]
                    continue
            # The whole job, finished parts too (a few segments): the display may first hear of it after its walk out is
            # over, and still has to draw that walk rather than put them at its end.
            spot = boarding.deck_axes(layout)[1](station["spot"])
            row = {"role": role, "vertiport": deck, "stand": stand, "owner": f"{role}:{deck}:{stand}",
                   "spot": [round(spot[0], 8), round(spot[1], 8)], "heading": station["bearing_deg"],
                   "deck_m": round(engine._deck_height(deck), 2), "segments": segments}
            source = job or held or {}
            for field in ("aircraft", "flight_id", "cabinet", "port", "connection", "charger_id", "state"):
                if source.get(field) is not None:
                    row["aircraft_id" if field == "aircraft" else field] = source[field]
            rows.append(row)
        return rows
