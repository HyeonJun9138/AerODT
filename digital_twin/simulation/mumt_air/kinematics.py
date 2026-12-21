"""Point-mass flight for the air MUMT run (visualization fidelity).

An aircraft is a point with a heading, a speed and a flight-path angle. Each step it turns toward
a commanded heading no faster than its turn rate, changes speed no faster than its
acceleration, and climbs or descends toward a commanded altitude within its climb and descent
rates; it never goes below a floor (the ground plus its minimum height). There is no
aerodynamics and no wind. Roll and pitch are what a coordinated turn and the climb imply
(tan(roll) = v * turn rate / g, pitch = flight-path angle), so the aircraft can be drawn banking.

Guidance turns an order into those commands: a route of waypoints (captured within the turn
radius), an orbit around a point (chasing a point a little ahead on the circle), a formation
slot offset from a leader (right, back, up in the leader's frame, flown by aiming ahead of the
slot and trimming speed on the along-track gap), and lead pursuit of a moving point.

Frame: local x east, y north in metres (simulation.mumt.geo.GeoConverter), z metres above sea
level. Heading 0 = north, clockwise: radians in this module, degrees in snapshots.

The performance table is the engine's default envelope per model, scaled for a scenario box of
about 90 x 60 km (turns of a few km radius); a scenario may override any value.
"""
from __future__ import annotations

import math
from dataclasses import dataclass, fields, replace

G = 9.80665
TWO_PI = 2.0 * math.pi
HEADING_GAIN = 1.2          # commanded turn rate per radian of heading error (1/s)
TURN_RATE_LAG_S = 0.6       # first-order lag on the turn rate: the bank eases in and out
ALTITUDE_GAIN = 0.25        # commanded climb rate per metre of altitude error (1/s)
MAX_PATH_ANGLE = math.radians(30.0)
SPEED_GAIN = 0.08           # formation: speed trim per metre of along-track gap (1/s)
FORMATION_CHASE_M = 3000.0  # farther than this from the slot, fly straight at it
ORBIT_LEAD_RAD = 0.6        # orbit: the chased point is this far ahead on the circle


@dataclass(frozen=True)
class Performance:
    cruise_mps: float
    min_mps: float
    max_mps: float
    turn_dps: float
    climb_mps: float
    descent_mps: float
    accel_mps2: float
    min_agl_m: float

    def turn_radius_m(self, speed: float) -> float:
        return float(speed) / max(1e-6, math.radians(self.turn_dps))


PERFORMANCE = {
    'kf21': Performance(240.0, 130.0, 420.0, 4.0, 120.0, 100.0, 8.0, 150.0),
    'lowus': Performance(220.0, 110.0, 300.0, 7.0, 70.0, 70.0, 6.0, 80.0),
    'ew_uav': Performance(160.0, 80.0, 200.0, 3.0, 25.0, 30.0, 3.0, 300.0),
    'swarm_drone': Performance(40.0, 22.0, 55.0, 12.0, 8.0, 10.0, 3.0, 60.0),
    'bandit_fighter': Performance(250.0, 130.0, 420.0, 4.5, 120.0, 100.0, 8.0, 150.0),
}
_FIELD_KEYS = {
    'cruiseMps': 'cruise_mps', 'minMps': 'min_mps', 'maxMps': 'max_mps', 'turnDps': 'turn_dps',
    'climbMps': 'climb_mps', 'descentMps': 'descent_mps', 'accelMps2': 'accel_mps2', 'minAglM': 'min_agl_m',
}


def performance_for(model: str, overrides: dict | None = None) -> Performance:
    """The default envelope of a model with a scenario's overrides (camelCase keys) applied."""
    base = PERFORMANCE.get(model)
    if base is None:
        raise ValueError(f'unknown aircraft model {model!r}')
    if not overrides:
        return base
    changes = {}
    names = {f.name for f in fields(Performance)}
    for key, value in overrides.items():
        name = _FIELD_KEYS.get(key, key)
        if name in names:
            changes[name] = float(value)
    return replace(base, **changes)


def bearing(x0: float, y0: float, x1: float, y1: float) -> float:
    """Navigation bearing from (x0, y0) to (x1, y1) in radians (0 = north, clockwise)."""
    return math.atan2(x1 - x0, y1 - y0) % TWO_PI


def wrap_pi(angle: float) -> float:
    return (angle + math.pi) % TWO_PI - math.pi


class Mover:
    """The flying point: position, heading, speed, flight-path angle and turn rate."""

    __slots__ = ('x', 'y', 'z', 'heading', 'speed', 'gamma', 'turn_rate')

    def __init__(self, x: float, y: float, z: float, heading: float, speed: float) -> None:
        self.x, self.y, self.z = float(x), float(y), float(z)
        self.heading = float(heading) % TWO_PI
        self.speed = float(speed)
        self.gamma = 0.0
        self.turn_rate = 0.0

    @property
    def roll(self) -> float:
        return math.atan(self.speed * self.turn_rate / G)

    def velocity(self) -> tuple[float, float, float]:
        horizontal = self.speed * math.cos(self.gamma)
        return horizontal * math.sin(self.heading), horizontal * math.cos(self.heading), self.speed * math.sin(self.gamma)

    def step(self, dt: float, perf: Performance, heading_cmd: float, speed_cmd: float, z_cmd: float, floor_z: float) -> None:
        """One step toward the commands within the envelope; never below floor_z."""
        error = (heading_cmd - self.heading + math.pi) % TWO_PI - math.pi
        max_rate = math.radians(perf.turn_dps)
        rate_cmd = error * HEADING_GAIN
        if rate_cmd > max_rate:
            rate_cmd = max_rate
        elif rate_cmd < -max_rate:
            rate_cmd = -max_rate
        self.turn_rate += (rate_cmd - self.turn_rate) * min(1.0, dt / TURN_RATE_LAG_S)
        self.heading = (self.heading + self.turn_rate * dt) % TWO_PI

        if speed_cmd > perf.max_mps:
            speed_cmd = perf.max_mps
        elif speed_cmd < perf.min_mps:
            speed_cmd = perf.min_mps
        change = speed_cmd - self.speed
        limit = perf.accel_mps2 * dt
        if change > limit:
            change = limit
        elif change < -limit:
            change = -limit
        self.speed += change

        target = z_cmd if z_cmd > floor_z else floor_z
        path_limit = self.speed * math.sin(MAX_PATH_ANGLE)
        climb = (target - self.z) * ALTITUDE_GAIN
        up = perf.climb_mps if perf.climb_mps < path_limit else path_limit
        down = perf.descent_mps if perf.descent_mps < path_limit else path_limit
        if climb > up:
            climb = up
        elif climb < -down:
            climb = -down
        self.z += climb * dt
        if self.z < floor_z:
            self.z = floor_z
        self.gamma = math.asin(climb / self.speed) if self.speed > 1.0 else 0.0
        horizontal = self.speed * math.cos(self.gamma)
        self.x += horizontal * math.sin(self.heading) * dt
        self.y += horizontal * math.cos(self.heading) * dt


class Route:
    """Waypoints flown in order: (x, y, z) with z None to keep the altitude commanded so far.

    A waypoint is captured inside the capture radius (at least the turn radius, so the aircraft
    never circles a point it cannot reach) or once it has been passed close by."""

    __slots__ = ('points', 'index', 'loop', 'done')

    def __init__(self, points, loop: bool = False) -> None:
        self.points = [(float(p[0]), float(p[1]), None if p[2] is None else float(p[2])) for p in points]
        self.index = 0
        self.loop = bool(loop) and len(self.points) > 1
        self.done = not self.points

    def current(self):
        if self.done:
            return self.points[-1] if self.points else None
        return self.points[self.index]

    def command(self, mover: Mover, perf: Performance) -> tuple[float, float | None]:
        """(heading, z or None) toward the current waypoint, advancing past captured ones."""
        if self.done:
            point = self.points[-1]
            return bearing(mover.x, mover.y, point[0], point[1]), point[2]
        capture = max(250.0, 0.8 * perf.turn_radius_m(mover.speed))
        while True:
            tx, ty, tz = self.points[self.index]
            dx, dy = tx - mover.x, ty - mover.y
            distance = math.hypot(dx, dy)
            passed = False
            if distance < 3.0 * capture and self.index > 0:
                px, py, _ = self.points[self.index - 1]
                passed = (tx - px) * (mover.x - tx) + (ty - py) * (mover.y - ty) > 0.0
            if distance > capture and not passed:
                return math.atan2(dx, dy) % TWO_PI, tz
            if self.index + 1 < len(self.points):
                self.index += 1
            elif self.loop:
                self.index = 0
            else:
                self.done = True
                return mover.heading, tz


def orbit_heading(mover: Mover, cx: float, cy: float, radius: float, clockwise: bool = True) -> float:
    """Heading toward a point a little ahead on the circle (outside it, toward the circle)."""
    dx, dy = mover.x - cx, mover.y - cy
    if dx * dx + dy * dy < 1.0:
        return mover.heading
    theta = math.atan2(dx, dy)
    ahead = theta + (ORBIT_LEAD_RAD if clockwise else -ORBIT_LEAD_RAD)
    return bearing(mover.x, mover.y, cx + radius * math.sin(ahead), cy + radius * math.cos(ahead))


def slot_position(leader: Mover, slot) -> tuple[float, float, float]:
    """A formation slot (right, back, up metres in the leader's frame) in local coordinates."""
    right, back, up = slot
    s, c = math.sin(leader.heading), math.cos(leader.heading)
    return leader.x + right * c - back * s, leader.y - right * s - back * c, leader.z + up


def formation_command(mover: Mover, perf: Performance, leader: Mover, slot) -> tuple[float, float, float, float]:
    """(heading, speed, z, distance to the slot) for keeping a slot on a leader."""
    sx, sy, sz = slot_position(leader, slot)
    ex, ey = sx - mover.x, sy - mover.y
    gap = math.hypot(ex, ey)
    if gap > FORMATION_CHASE_M:
        return math.atan2(ex, ey) % TWO_PI, perf.max_mps, sz, gap
    fx, fy = math.sin(leader.heading), math.cos(leader.heading)
    ahead = max(400.0, leader.speed * 3.0)
    heading = bearing(mover.x, mover.y, sx + fx * ahead, sy + fy * ahead)
    along = ex * fx + ey * fy
    return heading, leader.speed + SPEED_GAIN * along, sz, gap


def pursuit_heading(mover: Mover, tx: float, ty: float, tvx: float = 0.0, tvy: float = 0.0, lead_max_s: float = 30.0) -> float:
    """Lead pursuit: aim at where the target will be halfway through the time to reach it."""
    distance = math.hypot(tx - mover.x, ty - mover.y)
    lead = min(lead_max_s, distance / max(1.0, mover.speed)) * 0.5
    return bearing(mover.x, mover.y, tx + tvx * lead, ty + tvy * lead)
