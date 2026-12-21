"""Ground targets with a mean-reverting random walk, and the air-defence radar/weapon threat.

Ported from DSS_KU modules/sim/runtime/targets.py (v1.7.69); the target-type table and the
terrain-following spawn and step come from modules/sim/runtime/sim_service.py. Randomness comes
from a random.Random the caller passes in (one shared stream reproduces DSS_KU's module-level
random with a fixed seed); without one, each object makes its own unseeded stream.
"""
from __future__ import annotations

import math
import random
from dataclasses import dataclass, field
from enum import Enum, auto
from typing import Any

from digital_twin.contracts.mumt import TARGET_TYPES

from .geo import GeoConverter, Ground, wrap_deg
from .turn_dynamics import clamp

GROUND_TARGET_SPAWN_HEIGHT_M = 1.0
MAX_THREAT_RANGE_M = 5000.0


class WeaponType(Enum):
    GUN = auto()
    MISSILE = auto()


@dataclass
class RadarParams:
    p_fa: float = 1e-6
    a: float = 1.0
    sigma: float = 1.0
    n: float = 1.5
    t_ref: float = 5.0


@dataclass
class WeaponParams:
    a_range: float = 1500.0
    b_slope: float = 2.0
    omega: float = 0.2
    weapon_type: WeaponType = WeaponType.GUN
    t_fire: float = 3.0
    reload: float = 6.0


@dataclass
class ThreatState:
    detected: bool = False
    t_exposed: float = 0.0
    ammo: int | None = None


@dataclass
class AirDefenseThreat:
    radar: RadarParams
    weapon: WeaponParams
    state: ThreatState = field(default_factory=ThreatState)
    rng: random.Random | None = field(default=None, kw_only=True, repr=False, compare=False)

    def __post_init__(self) -> None:
        if self.rng is None:
            self.rng = random.Random()

    def reset(self) -> None:
        self.state = ThreatState()

    def detection_prob(self, range_m: float, los: bool, dt: float) -> float:
        """Detection probability for one step; also draws whether the radar detects."""
        if not los:
            self.state.detected = False
            self.state.t_exposed = 0.0
            return 0.0
        self.state.t_exposed += max(0.0, dt)
        x = self.radar.n * (self.state.t_exposed / self.radar.t_ref - 1.0)
        x = min(x, 80.0)
        f_texposed = math.exp(x)
        range_km = max(0.001, range_m / 1000.0)
        pd = (f_texposed * self.radar.p_fa) / (self.radar.a * self.radar.sigma + range_km**4)
        pd = max(0.0, min(pd, 1.0))
        self.state.detected = pd >= 1.0 or self.rng.random() < pd
        return pd

    def kill_prob(self, range_m: float, dt: float) -> float:
        if not self.state.detected:
            return 0.0
        if self.weapon is None or self.weapon.omega <= 0.0 or self.weapon.a_range <= 0.0:
            return 0.0
        if self.weapon.weapon_type is WeaponType.MISSILE:
            if self.state.t_exposed < self.weapon.t_fire:
                return 0.0
            if self.state.ammo == 0:
                return 0.0
            if self.state.ammo is not None:
                self.state.ammo -= 1
        pn = 1.0 / (1.0 + (range_m / self.weapon.a_range) ** (2 * self.weapon.b_slope))
        pk = pn * self.weapon.omega * max(0.0, dt) / max(0.1, self.weapon.t_fire)
        return max(0.0, min(pk, 1.0))


@dataclass
class GroundTarget:
    """A ground target; moving ones walk around their spawn point (heading in math degrees)."""

    id: int
    type_id: int
    name: str
    x: float
    y: float
    z: float
    moving: bool
    vmin: float
    vmax: float
    roam_center: tuple[float, float] | None
    roam_radius: float | None
    threat: AirDefenseThreat | None
    alive: bool = True
    heading: float = 0.0
    heading_rate: float = 0.0
    v: float = 0.0
    v_tau: float = 4.0
    v_sigma: float = 1.0
    turn_tau: float = 1.2
    turn_sigma: float = 2.0
    spawn_x: float = 0.0
    spawn_y: float = 0.0
    spawn_z: float = 0.0
    first_tracked_sim_time: float | None = None
    first_tracked_by: int | None = None
    attacked_sim_time: float | None = None
    attacked_by: int | None = None
    rng: random.Random | None = field(default=None, kw_only=True, repr=False, compare=False)

    def __post_init__(self) -> None:
        if self.rng is None:
            self.rng = random.Random()
        if self.spawn_x == 0.0 and self.spawn_y == 0.0 and self.spawn_z == 0.0:
            self.spawn_x = float(self.x)
            self.spawn_y = float(self.y)
            self.spawn_z = float(self.z)
        self._draw_motion()

    def _draw_motion(self) -> None:
        if self.moving:
            self.heading = self.rng.uniform(0.0, 360.0)
            self.v = self.rng.uniform(self.vmin, self.vmax) if self.vmax > 0 else 0.0
        else:
            self.heading = 0.0
            self.v = 0.0

    def reset(self) -> None:
        self.x = float(self.spawn_x)
        self.y = float(self.spawn_y)
        self.z = float(self.spawn_z)
        self.alive = True
        self.first_tracked_sim_time = None
        self.first_tracked_by = None
        self.attacked_sim_time = None
        self.attacked_by = None
        self.heading_rate = 0.0
        self._draw_motion()
        if self.threat is not None:
            self.threat.reset()

    def step(self, dt: float) -> None:
        if not self.alive or not self.moving or not math.isfinite(dt) or dt <= 0:
            return
        self.heading_rate += (-self.heading_rate / self.turn_tau + self.turn_sigma * self.rng.gauss(0, 1)) * dt
        self.heading_rate = clamp(self.heading_rate, -90.0, 90.0)
        self.heading = wrap_deg(self.heading + self.heading_rate * dt)
        dv = (-(self.v - 0.5 * (self.vmin + self.vmax)) / self.v_tau + self.v_sigma * self.rng.gauss(0, 1)) * dt
        self.v = clamp(self.v + dv, self.vmin, self.vmax)
        if self.roam_center is not None and self.roam_radius is not None and self.roam_radius > 0:
            vec_x = self.roam_center[0] - self.x
            vec_y = self.roam_center[1] - self.y
            dist = math.hypot(vec_x, vec_y)
            if dist > max(1.0, self.roam_radius * 0.7):
                desired = math.degrees(math.atan2(vec_y, vec_x))
                err = ((desired - self.heading + 540.0) % 360.0) - 180.0
                self.heading_rate += 35.0 * clamp(err / 90.0, -1.0, 1.0) * dt
        rad = math.radians(self.heading)
        self.x += math.cos(rad) * self.v * dt
        self.y += math.sin(rad) * self.v * dt
        if self.roam_center is not None and self.roam_radius is not None and self.roam_radius > 0:
            dx = self.x - self.roam_center[0]
            dy = self.y - self.roam_center[1]
            dist = math.hypot(dx, dy)
            if dist > self.roam_radius and dist > 1e-6:
                scale = self.roam_radius / dist
                self.x = self.roam_center[0] + dx * scale
                self.y = self.roam_center[1] + dy * scale


# TargetInfo targetType (names in digital_twin.contracts.mumt.TARGET_TYPES): mobility, speed band
# (m/s), roam radius (m) and weapon.
TARGET_TYPE_CONFIG: dict[int, dict[str, Any]] = {
    1: {
        "label": TARGET_TYPES[1],
        "moving": True,
        "speed": (0.45, 0.8),
        "roam": 80.0,
        "weapon": WeaponParams(a_range=1200.0, omega=0.12, weapon_type=WeaponType.GUN),
    },
    2: {
        "label": TARGET_TYPES[2],
        "moving": True,
        "speed": (0.6, 1.0),
        "roam": 80.0,
        "weapon": WeaponParams(a_range=1400.0, omega=0.15, weapon_type=WeaponType.GUN),
    },
    3: {
        "label": TARGET_TYPES[3],
        "moving": True,
        "speed": (0.4, 0.7),
        "roam": 60.0,
        "weapon": WeaponParams(a_range=1600.0, omega=0.18, weapon_type=WeaponType.GUN),
    },
    4: {
        "label": TARGET_TYPES[4],
        "moving": False,
        "speed": (0.0, 0.0),
        "roam": 0.0,
        "weapon": WeaponParams(a_range=1800.0, omega=0.16, weapon_type=WeaponType.GUN),
    },
    5: {
        "label": TARGET_TYPES[5],
        "moving": False,
        "speed": (0.0, 0.0),
        "roam": 0.0,
        "weapon": WeaponParams(a_range=2600.0, omega=0.35, weapon_type=WeaponType.MISSILE, t_fire=4.0),
    },
    6: {
        "label": TARGET_TYPES[6],
        "moving": False,
        "speed": (0.0, 0.0),
        "roam": 0.0,
        "weapon": WeaponParams(a_range=600.0, omega=0.05, weapon_type=WeaponType.GUN),
    },
}


def ground_target_spawn_altitude(
    x: float,
    y: float,
    requested_z: float,
    *,
    geo: GeoConverter | None = None,
    ground: Ground | None = None,
) -> float:
    """Stand a target on the terrain unless an altitude was given (> 0) or there is no terrain."""
    try:
        requested = float(requested_z)
    except (TypeError, ValueError):
        requested = 0.0
    if requested > 0.0 or geo is None:
        return requested
    ground_m = geo.ground_height(ground, x, y)
    if ground_m is None:
        return requested
    return float(ground_m) + GROUND_TARGET_SPAWN_HEIGHT_M


def build_ground_target(
    type_id: int,
    *,
    target_id: int,
    x: float,
    y: float,
    z: float = 0.0,
    rng: random.Random | None = None,
    name: str | None = None,
    geo: GeoConverter | None = None,
    ground: Ground | None = None,
) -> GroundTarget:
    """A target of a TargetInfo targetType at local (x, y); rng also drives its threat."""
    cfg = TARGET_TYPE_CONFIG.get(type_id)
    if cfg is None:
        raise ValueError("invalid target type")
    if rng is None:
        rng = random.Random()
    z = ground_target_spawn_altitude(x, y, z, geo=geo, ground=ground)
    label = cfg.get("label") or f"T{type_id}"
    weapon_proto = cfg.get("weapon")
    weapon = WeaponParams(**vars(weapon_proto)) if isinstance(weapon_proto, WeaponParams) else WeaponParams()
    threat = AirDefenseThreat(radar=RadarParams(), weapon=weapon, rng=rng)
    moving = bool(cfg.get("moving", False))
    speed = cfg.get("speed") or (0.0, 0.0)
    try:
        vmin, vmax = float(speed[0]), float(speed[1])
    except Exception:
        vmin, vmax = 0.0, 0.0
    roam = float(cfg.get("roam") or 0.0)
    return GroundTarget(
        id=int(target_id),
        type_id=int(type_id),
        name=str(name) if name else f"{label}_{int(target_id)}",
        x=float(x),
        y=float(y),
        z=float(z),
        moving=moving,
        vmin=vmin,
        vmax=vmax,
        roam_center=(x, y) if moving and roam > 0 else None,
        roam_radius=roam if moving and roam > 0 else None,
        threat=threat,
        spawn_x=float(x),
        spawn_y=float(y),
        spawn_z=float(z),
        rng=rng,
    )


def step_ground_target(
    target: GroundTarget,
    dt: float,
    *,
    geo: GeoConverter | None = None,
    ground: Ground | None = None,
) -> None:
    """Step a target and keep a moved target standing on the terrain."""
    previous_xy = (target.x, target.y)
    target.step(dt)
    if (target.x, target.y) != previous_xy and geo is not None:
        ground_m = geo.ground_height(ground, target.x, target.y)
        if ground_m is not None:
            target.z = ground_m + GROUND_TARGET_SPAWN_HEIGHT_M
