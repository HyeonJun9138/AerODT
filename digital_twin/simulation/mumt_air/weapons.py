"""Weapons for the air MUMT run: the catalog, a shot's flyout and its outcome.

Flyout is simple and for the eye: a weapon flies at a constant speed and turns its velocity
toward a lead point (where the target will be when it gets there) no faster than its turn rate.
A cruise missile holds 100 m above the ground until the last 3 km and then dives; a glide bomb
and an anti-radiation missile fly at their aimpoint. A shot ends when it reaches the target
(inside its fuze radius or one step's travel), when its flight time runs out (a miss), or when
the target is gone.

Outcome: the probability of kill comes from a small table (weapon x target class) times what
the run's physics did to the shot:
- the aimpoint error e of a weapon guided to coordinates only (the guided bomb: GPS/INS, no seeker): x
  exp(-e^2 / 2 L^2), L the weapon's lethal radius. Weapons with a seeker (an anti-radiation
  missile homes on the emission, the standoff missile has an imaging infrared seeker, missiles home on their
  target) find the target themselves and pay nothing for the aimpoint;
- an anti-radiation missile whose radar stopped emitting: x 0.3;
- a command-guided surface-to-air missile whose radar lost the track for over 3 s: x 0.05.
Each shot draws from a random stream of its own, seeded by the run's seed, the shooter, the
target and how many times that shooter has fired at that target, so its outcome does not move
when something unrelated fires or draws random numbers first.

Ranges are scenario-scale (a box of about 90 x 60 km), not data-sheet figures.
"""
from __future__ import annotations

import math
import random
from dataclasses import dataclass

TWO_PI = 2.0 * math.pi
CRUISE_AGL_M = 100.0
CRUISE_DIVE_M = 3000.0
GUIDANCE_LOST_AFTER_S = 3.0
SHOT_SHOWN_AFTER_END_S = 6.0


@dataclass(frozen=True)
class Weapon:
    code: str
    kind: str            # bomb | cruise | arm | aam | sam | manpads
    speed_mps: float
    range_m: float       # longest launch range
    max_flight_s: float
    turn_dps: float
    lethal_m: float      # lethal radius on the ground, fuze radius in the air
    homing: bool = True  # False: guided to coordinates only, so the aimpoint error counts


CATALOG = {
    'BOMB': Weapon('BOMB', 'bomb', 230.0, 20_000.0, 160.0, 12.0, 30.0, homing=False),
    'STANDOFF': Weapon('STANDOFF', 'cruise', 260.0, 150_000.0, 700.0, 6.0, 30.0),
    'ARM': Weapon('ARM', 'arm', 650.0, 25_000.0, 80.0, 20.0, 20.0),
    'AAM-L': Weapon('AAM-L', 'aam', 1100.0, 60_000.0, 90.0, 25.0, 30.0),
    'AAM-S': Weapon('AAM-S', 'aam', 850.0, 12_000.0, 30.0, 40.0, 15.0),
    'SAM-A': Weapon('SAM-A', 'sam', 900.0, 15_000.0, 45.0, 20.0, 30.0),
    'SAM-B': Weapon('SAM-B', 'sam', 1200.0, 60_000.0, 120.0, 12.0, 40.0),
    'SAM-C': Weapon('SAM-C', 'sam', 1400.0, 30_000.0, 60.0, 20.0, 30.0),
    'SAM-P': Weapon('SAM-P', 'manpads', 570.0, 5_200.0, 16.0, 35.0, 5.0),
    'AAM-R': Weapon('AAM-R', 'aam', 1000.0, 35_000.0, 60.0, 25.0, 25.0),
}

# Probability of kill by target class: ground targets are 'ground' (an emitting radar is
# 'radar'); aircraft are their model, red fighters 'fighter' and red drones 'drone'.
PK = {
    'BOMB': {'ground': 0.9, 'radar': 0.9},
    'STANDOFF': {'ground': 0.95, 'radar': 0.95},
    'ARM': {'radar': 0.85},
    'AAM-L': {'fighter': 0.75, 'drone': 0.8},
    'AAM-S': {'fighter': 0.85, 'drone': 0.9},
    'SAM-A': {'kf21': 0.3, 'lowus': 0.45, 'ew_uav': 0.6, 'swarm_drone': 0.55},
    'SAM-B': {'kf21': 0.35, 'lowus': 0.45, 'ew_uav': 0.65, 'swarm_drone': 0.4},
    'SAM-C': {'kf21': 0.4, 'lowus': 0.55, 'ew_uav': 0.7, 'swarm_drone': 0.6},
    'SAM-P': {'kf21': 0.15, 'lowus': 0.25, 'ew_uav': 0.4, 'swarm_drone': 0.65},
    'AAM-R': {'kf21': 0.35, 'lowus': 0.6, 'ew_uav': 0.7, 'swarm_drone': 0.5},
}
ARM_QUIET_FACTOR = 0.3
GUIDANCE_LOST_FACTOR = 0.05


def weapon(code: str, overrides: dict | None = None) -> Weapon:
    base = CATALOG.get(code)
    if base is None:
        raise ValueError(f'unknown weapon {code!r}')
    if not overrides:
        return base
    names = {'speedMps': 'speed_mps', 'rangeM': 'range_m', 'maxFlightS': 'max_flight_s', 'turnDps': 'turn_dps', 'lethalM': 'lethal_m'}
    changes = {names[key]: float(value) for key, value in overrides.items() if key in names}
    return Weapon(**{**base.__dict__, **changes})


def base_pk(code: str, target_class: str, table: dict | None = None) -> float:
    row = (table or {}).get(code) or PK.get(code) or {}
    return float(row.get(target_class, 0.0))


def aim_factor(aim_error_m: float, lethal_m: float) -> float:
    """Pk factor for an aimpoint error: exp(-e^2 / 2 L^2)."""
    e = max(0.0, float(aim_error_m))
    return math.exp(-0.5 * (e / max(1.0, float(lethal_m))) ** 2)


def shot_rng(seed: int, shooter: str, target: str, nth: int) -> random.Random:
    return random.Random(f'{int(seed)}:shot:{shooter}:{target}:{int(nth)}')


class Shot:
    """One weapon in flight toward an aircraft, a threat or a ground target."""

    __slots__ = ('id', 'serial', 'weapon', 'shooter', 'target', 'target_kind', 'x', 'y', 'z', 'vx', 'vy', 'vz',
                 't0', 'state', 'end_t', 'aim', 'pk', 'guidance_lost_s', 'note', 'task', 'step_index', 'effect')

    def __init__(self, shot_id: str, serial: int, weapon_spec: Weapon, shooter: str, target: str, target_kind: str,
                 x: float, y: float, z: float, heading: float, pitch: float, t0: float, aim) -> None:
        self.id, self.serial, self.weapon = shot_id, int(serial), weapon_spec
        self.shooter, self.target, self.target_kind = shooter, target, target_kind
        self.x, self.y, self.z = float(x), float(y), float(z)
        speed = weapon_spec.speed_mps
        self.vx = speed * math.cos(pitch) * math.sin(heading)
        self.vy = speed * math.cos(pitch) * math.cos(heading)
        self.vz = speed * math.sin(pitch)
        self.t0, self.state, self.end_t = float(t0), 'flying', None
        self.aim = aim            # (x, y, z) the weapon flies at
        self.pk = None            # the probability it was resolved with
        self.guidance_lost_s = 0.0
        self.note = ''
        self.task = None          # the task and step it was launched for, and what a hit destroys
        self.step_index = None
        self.effect = None

    @property
    def heading(self) -> float:
        return math.atan2(self.vx, self.vy) % TWO_PI

    @property
    def pitch(self) -> float:
        horizontal = math.hypot(self.vx, self.vy)
        return math.atan2(self.vz, horizontal)

    def step(self, dt: float, target_velocity=(0.0, 0.0, 0.0), ground_z: float | None = None) -> bool:
        """Fly one step toward the aimpoint; True when it got there this step."""
        spec = self.weapon
        speed = spec.speed_mps
        ax, ay, az = self.aim
        dx, dy, dz = ax - self.x, ay - self.y, az - self.z
        distance = math.sqrt(dx * dx + dy * dy + dz * dz)
        if distance <= max(spec.lethal_m, speed * dt):
            self.x, self.y, self.z = ax, ay, az
            return True
        t_go = distance / speed
        tvx, tvy, tvz = target_velocity
        lx, ly, lz = dx + tvx * t_go, dy + tvy * t_go, dz + tvz * t_go
        if spec.kind == 'cruise' and ground_z is not None and math.hypot(dx, dy) > CRUISE_DIVE_M:
            lz = (ground_z + CRUISE_AGL_M - self.z) * 8.0
        norm = math.sqrt(lx * lx + ly * ly + lz * lz) or 1.0
        wx, wy, wz = lx / norm * speed, ly / norm * speed, lz / norm * speed
        cos_angle = (self.vx * wx + self.vy * wy + self.vz * wz) / (speed * speed)
        angle = math.acos(max(-1.0, min(1.0, cos_angle)))
        limit = math.radians(spec.turn_dps) * dt
        if angle > limit and angle > 1e-9:
            # Rotate part of the way: spherical interpolation between the two directions.
            f = limit / angle
            s = math.sin(angle)
            a, b = math.sin((1.0 - f) * angle) / s, math.sin(f * angle) / s
            self.vx, self.vy, self.vz = a * self.vx + b * wx, a * self.vy + b * wy, a * self.vz + b * wz
        else:
            self.vx, self.vy, self.vz = wx, wy, wz
        self.x += self.vx * dt
        self.y += self.vy * dt
        self.z += self.vz * dt
        return False

    def expired(self, t: float) -> bool:
        return t - self.t0 > self.weapon.max_flight_s
