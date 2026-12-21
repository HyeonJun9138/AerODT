"""KADA skid carrier. All distances are metres on the deck, in north/east order.

The empty AGV uses the taxi leg between a gate-side pocket and the pickup.
The loaded AGV follows the aircraft's authorised ground motion, never a second integrator.
"""
from bisect import bisect_right
from typing import NamedTuple
from math import atan2, cos, degrees, dist, hypot, radians, sin

from digital_twin.model_library.ground_motion import turn_delta
from digital_twin.model_library.ground_routes import route_geometry
from digital_twin.model_library.flight_plan import taxi_path
from digital_twin.model_library.vertiport_layout import carrier_count

LIFT_M = .18
GRIP_S, LIFT_S = 2., 3.
CLEAR_M = 7.
EMPTY_MPS = 3.
CARRY_MPS = 2.5
# Measured from the aircraft datum. The offset, bridge and outside corners
# occupy 4.3 m. Leave an additional 1.2 m for passing traffic on the deck.
EMPTY_RADIUS_M = 5.5


class CarrierSpeeds(NamedTuple):
    empty_mps: float = EMPTY_MPS
    dock_mps: float = 1.2
    loaded_mps: float = CARRY_MPS


# Scheduled transport keeps its dispatch and reservation timings.
MANUAL_SPEEDS = CarrierSpeeds(empty_mps=4., dock_mps=1.75, loaded_mps=3.25)


def skid_variant(asset, aircraft_id):
    """Same split as visual_variants.js. The low bit of FNV-1a is XOR parity over UTF-16 units."""
    if asset != "kp2a":
        return asset in ("kp2a_skid", "projectairsim_airtaxi", "volocity")
    value = 1
    for byte in ("scenario:" + aircraft_id).encode("utf-16-le")[::2]:
        value ^= byte & 1
    return bool(value)


def _unit(heading):
    return cos(radians(heading)), sin(radians(heading))


def _move(p, v, scale):
    return p[0] + v[0] * scale, p[1] + v[1] * scale


def _ease(t):
    t = max(0., min(1., t))
    return t * t * (3 - 2 * t)


def _bearing(a, b):
    return degrees(atan2(b[1] - a[1], b[0] - a[0])) % 360


def _interpolate(a, b, t):
    return tuple(x + (y - x) * t for x, y in zip(a, b))


def _at(line, marks, d):
    i = min(len(line) - 2, max(0, bisect_right(marks, d) - 1))
    return _interpolate(line[i], line[i+1], (d - marks[i]) / (marks[i+1] - marks[i]))


def _marks(line):
    marks = [0.]
    for a, b in zip(line, line[1:]):
        marks.append(marks[-1] + dist(a, b))
    return marks


def _bay(line, marks, layout, origin):
    """Pull off the gate branch, out of the through lane, clear of neighbouring facilities."""
    gate = line[0]
    axis = _unit(_bearing(gate, _at(line, marks, min(marks[-1], 9.))))
    normal = (-axis[1], axis[0])
    def xy(p):
        east, north = p
        return origin[0]+north, origin[1]+east
    obstacles = [(xy(node['center_m']), node.get('radius_m', 3.))
                 for key in ('chargers', 'boarding_points', 'gates', 'fatos') for node in layout.get(key, ())]
    outline = [xy(p) for p in layout.get('platform', {}).get('outline_m', ())]
    def inside(n, e):
        if not outline:
            return True
        return sum((a[0] > n) != (b[0] > n) and e < a[1]+(b[1]-a[1])*(n-a[0])/(b[0]-a[0])
                   for a, b in zip(outline, outline[1:]+outline[:1])) % 2 == 1
    options = []
    for along in (10., 11.5, 9.):
        for side in (1., -1.):
            for gap in (8., 9.5, 7.):
                pocket = _move(_move(gate, axis, along), normal, gap*side)
                edge = min((dist(pocket, p) - r for p, r in obstacles), default=5.)
                if all(inside(*_move(pocket, v, k)) for v in (axis, normal) for k in (-3., 3.)):
                    options.append((min(3., edge), pocket, along))
    if not options:
        raise ValueError("스키드 이송 장비 대기 위치를 확인하세요.")
    _, pocket, along = max(options, key=lambda option: option[0])
    return pocket, min(along, marks[-1] * .45)


def _pool_pocket(join, layout, origin, neighbours, fallback):
    """Prefer a recessed space clear of every taxi centreline, including the return spur."""
    platform = layout.get('platform', {})
    def local(p):
        return origin[0]+p[1], origin[1]+p[0]
    ring = [local(p) for p in platform.get("outline_m") or platform.get("corners_m", ())]
    if not ring:
        return fallback
    border = list(zip(ring, ring[1:]+ring[:1]))
    segments = []
    for e in layout.get('edges', ()):
        points = [local(p) for p in e.get('points_m', ())]
        segments.extend(zip(points, points[1:]))
    gates = [local(g["center_m"]) for k in ("gates", "fatos") for g in layout[k]]
    furniture = [local(g["center_m"]) for k in ("chargers", "boarding_points") for g in layout.get(k, ())]
    def gap(p, a, b):
        n, e = b[0]-a[0], b[1]-a[1]
        t = max(0., min(1., ((p[0]-a[0])*n+(p[1]-a[1])*e)/max(1.e-10,n*n+e*e)))
        return dist(p, (a[0]+t*n,a[1]+t*e))
    best, score = fallback, -1.
    for radius in (13., 15., 18., 22., 10., 8.):
        for angle in range(0, 360, 15):
            p = _move(join, _unit(angle), radius)
            if sum((a[0]>p[0]) != (b[0]>p[0]) and
                   p[1]<a[1]+(b[1]-a[1])*(p[0]-a[0])/(b[0]-a[0]) for a,b in border)%2 != 1:
                continue
            if any(gap(p, a, b)<3.6 for a,b in border) or any(dist(p,f)<5.5 for f in furniture):
                continue
            # Do not park across another robot's exit or behind a parked aircraft.
            if any(gap(g,p,join)<min(12.51,dist(g,join)-.01) for g in gates):
                continue
            if any(gap(b,p,join)<11. or gap(p,b,j)<11. for b,j in neighbours):
                continue
            margin = min([dist(p,g) for g in gates]+[gap(p,a,b) for a,b in segments])
            if margin > score:
                best, score = p, margin
            if score >= 12.6:
                return best
    return best


def carrier_bays(port, layout, origin=(0., 0.)):
    """Stable home pockets beside gate branches, spread along the deck."""
    gates = layout.get("gates", ())
    if not gates:
        return {}
    count = carrier_count(len(gates), layout.get("carrier_count"))
    nodes = {n["id"]: (origin[0]+n["position_m"][1], origin[1]+n["position_m"][0])
             for n in layout.get("nodes", ())}
    bays, neighbours = {}, []
    for index in range(count):
        gate = gates[round(index*(len(gates)-1)/(count-1)) if count > 1 else (len(gates)-1)//2]["id"]
        link = next((e for e in layout.get("edges", ()) if gate in (e["from"], e["to"])), None)
        if not link:
            continue
        join = link["to"] if link["from"] == gate else link["from"]
        line = [nodes[gate], nodes[join]]
        pocket = _pool_pocket(line[1], layout, origin, neighbours, None)
        if pocket is None:
            pocket, _ = _bay(line, _marks(line), layout, origin)
        neighbours.append((pocket, line[1]))
        bays[f"{port}-K{index+1:02d}"] = (pocket, join, _bearing(*line))
    return bays


class EmptyRun:
    """Approach/withdraw on the skid axis. An omnidirectional base can crab at the junction."""
    def __init__(self, route, target, heading, bay_heading, returning, *, speeds=CarrierSpeeds()):
        axis = _unit(heading)
        # Go round the footprint to the straight docking lead-in instead of cutting across the skids.
        bearing = _bearing(target, route[-1])
        delta = turn_delta(bearing, heading)
        approach = [_move(target, _unit(bearing + delta*i/steps), CLEAR_M)
                    for steps in [max(1, int(abs(delta)/30)+1)] for i in range(steps)]
        approach.append(_move(target, axis, CLEAR_M))
        self.path = [route[0]]
        for p in [*route[1:], *approach]:
            if dist(self.path[-1], p) > .01:
                self.path.append(p)
        self.marks = _marks(self.path)
        self.target, self.heading, self.bay_heading = target, heading, bay_heading
        self.returning = returning
        self.travel = max(1., 1.5*self.marks[-1]/speeds.empty_mps, abs(turn_delta(bay_heading, heading))/28.)
        self.dock = 1.5 * CLEAR_M / speeds.dock_mps
        self.duration = self.travel + self.dock
        self.corridor = route_geometry(tuple(self.path) + (target,))

    def remaining(self, seconds):
        """The last seven metres under the skids are part of the same crossing."""
        # A dock's nominal CLEAR_M and its Euclidean length can differ by
        # an ulp. The swept interval is measured on the reserved polyline.
        at = min(self.corridor.length_m, max(0., self.at(seconds)[2]))
        return (0., at) if self.returning else (at, self.corridor.length_m)

    def blocked_by(self, traffic):
        """Admission only. Existing aircraft authorities and entered crossings have priority."""
        return tuple(sorted({key for key, route, radius, start, end in traffic
                             if self.corridor.occupied_intervals(route, EMPTY_RADIUS_M+radius,
                                                                 other_start_m=start, other_end_m=end)}))

    def at(self, seconds):
        t = self.duration - seconds if self.returning else seconds
        if t >= self.travel:
            share = _ease((t-self.travel)/self.dock)
            return _interpolate(self.path[-1], self.target, share), self.heading, self.marks[-1]+share*CLEAR_M
        share = _ease(t/self.travel)
        yaw = self.bay_heading + turn_delta(self.bay_heading, self.heading)*share
        d = self.marks[-1]*share
        return _at(self.path, self.marks, d), yaw % 360, d


class CarrierRouteUnavailable(ValueError):
    """This home has no permitted approach and return for this assignment."""


class SkidTransfer:
    """A single assignment, from a pool bay to pickup and back via a deck branch."""
    def __init__(self, equipment, line, inbound, heading, layout, origin=(0., 0.), *, home=None, board=False,
                 speeds=CarrierSpeeds()):
        self.speeds = speeds
        self.equipment = equipment
        self.board = board and not inbound
        self.inbound = inbound
        self.line = [line[-1] if inbound else line[0]]
        for p in (reversed(line) if inbound else line):
            if dist(p, self.line[-1]) > .01:
                self.line.append(p)
        self.marks = _marks(self.line)
        if self.marks[-1] < 2*CLEAR_M:
            raise ValueError("스키드 이송 경로의 길이를 확인하세요.")
        self.access = {}
        if home is None:
            self.bay, self.join = _bay(self.line, self.marks, layout, origin)
            self.bearing = _bearing(self.line[0], self.line[1])
        else:
            self.bay, join, self.bearing = home
            nodes = {n["id"]: (origin[0]+n["position_m"][1], origin[1]+n["position_m"][0])
                     for n in layout["nodes"]}
            for pad, end, kind in [(False, self.line[0], "gates"), (True, self.line[-1], "fatos")]:
                target = min((v["id"] for v in layout[kind]), key=lambda key: dist(end,nodes[key]))
                # The return animation traverses its stored points backwards.
                # Ask for the permitted direction first, including one-way links.
                returning = pad != inbound
                path = taxi_path(layout, target, join) if returning else taxi_path(layout, join, target)
                if not path:
                    raise CarrierRouteUnavailable("장비 출동과 복귀 유도로 연결을 확인하세요.")
                keys = path["nodes"][::-1] if returning else path["nodes"]
                self.access[pad] = [self.bay, *(nodes[k] for k in keys[:-1])]
        start, towards = (self.line[-1], self.line[-2]) if inbound else (self.line[0], self.line[1])
        self.reverse = abs(turn_delta(heading, _bearing(start, towards))) > 90
        self.elapsed = self.distance = 0.
        self.run = self._run(inbound, heading, False)
        self.phase = "approach"

    def _run(self, pad, heading, returning):
        d = self.marks[-1] - CLEAR_M if pad else CLEAR_M
        if self.access:
            route = self.access[pad].copy()
        else:
            route = [self.bay, _at(self.line, self.marks, self.join)]
            if pad:
                route += [p for p, m in zip(self.line, self.marks) if self.join < m < d]
        route.append(_at(self.line, self.marks, d))
        yaw = (heading + (180 if self.reverse else 0)) % 360
        return EmptyRun(route, self.line[-1 if pad else 0], yaw, self.bearing, returning, speeds=self.speeds)

    @property
    def duration(self):
        return {"engage": GRIP_S, "lift": LIFT_S, "lower": LIFT_S, "release": GRIP_S,
                "approach": self.run.duration, "clear": self.run.duration}.get(self.phase, 0.)

    def unload(self, heading, *, position=None):
        # Manual taxi can finish off the nominal centre. Back straight out of
        # the actual skid contact before turning onto the reserved return path.
        if position is not None:
            self.line[0 if self.inbound else -1] = position
            self.marks = _marks(self.line)
        self.run = self._run(not self.inbound, heading, True)
        self.elapsed, self.phase = 0., "lower"

    def advance(self, seconds, obstacles=()):
        duration = self.duration
        if not duration:
            return
        t = min(self.elapsed + seconds, duration)
        if obstacles and self.phase in ("approach", "clear"):
            start, end = sorted((self.run.at(self.elapsed)[2], self.run.at(t)[2]))
            if any(self.run.corridor.occupied_intervals(route_geometry((other,)), radius + EMPTY_RADIUS_M,
                                                        start, end) for other, radius in obstacles):
                return
        self.elapsed = t
        if t >= duration:
            self.phase = {"approach":"engage", "engage":"secured" if self.board else "lift", "lift":"loaded",
                          "lower":"release", "release":"clear", "clear":"parked"}[self.phase]
            self.elapsed = 0.

    def sample(self, position, heading, distance=0.):
        stage = self.phase
        progress = self.elapsed / self.duration if self.duration else 0.
        load = {"lift":_ease(progress), "loaded":1., "lower":1.-_ease(progress)}.get(stage, 0.)
        grip = {"engage":_ease(progress), "release":1.-_ease(progress)}.get(stage, float(stage in ("secured","lift","loaded","lower")))
        pos, yaw, travel = position, (heading + (180 if self.reverse else 0)) % 360, distance
        if stage == "parked":
            pos, yaw, travel = self.bay, self.bearing, 0.
        elif stage in ("approach", "clear"):
            pos, yaw, travel = self.run.at(self.elapsed)
        return dict(equipment=self.equipment, phase=stage, north_m=pos[0]-position[0], east_m=pos[1]-position[1],
                    heading_deg=yaw, reverse=self.reverse, lift_m=load*LIFT_M, grip=grip, travel_m=travel)

    def deck_position(self, aircraft_ne, heading, distance):
        """Read the current contact point and remaining leg in layout order (east, north)."""
        pose = self.sample(aircraft_ne, heading, distance)
        east = aircraft_ne[1]+pose["east_m"]
        north = aircraft_ne[0]+pose["north_m"]
        path = []
        if self.phase == "approach":
            path = [p for p, mark in zip(self.run.corridor.points, self.run.corridor.distances)
                    if mark > pose["travel_m"]]
        elif self.phase == "clear":
            path = [p for p, mark in zip(self.run.path, self.run.marks) if mark < pose["travel_m"]][::-1]
        elif self.phase == "loaded":
            if self.inbound:
                path = [p for p, mark in zip(self.line, self.marks) if mark < self.marks[-1]-distance][::-1]
            else:
                path = self.line[bisect_right(self.marks, distance):]
        return dict(position_m=[east, north], heading_deg=pose["heading_deg"],
                    remaining_m=[[e, n] for n, e in path])
