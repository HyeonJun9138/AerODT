"""LAH (light armed helicopter) point-mass model and its operational envelope.

Ported from DSS_KU modules/sim/runtime/lah.py (v1.7.69). In the SIM the LAH is moved by
LAHGuidance, which writes this state directly; step() is the rate-command model that
WaypointGuidance's rotorcraft (allow_hover) path drives. The unused envelope predicates and
manual command helpers were not ported.
"""
from __future__ import annotations

import math
from dataclasses import dataclass

from .geo import wrap_deg
from .turn_dynamics import clamp


@dataclass(frozen=True)
class LAHOperationalEnvelope:
    max_speed_kmh: float = 265.0
    cruise_speed_kmh: tuple[float, float] = (240.0, 260.0)
    min_speed_kmh: float = 0.0
    climb_rate_mps: float = 8.9
    descent_rate_mps: float = 7.0
    max_turn_rate_dps: float = 20.0
    pitch_roll_limit_deg: float = 30.0
    max_altitude_m: float = 3500.0
    min_altitude_agl_m: float = 50.0
    max_los_distance_km: float = 10.0
    min_los_elevation_deg: float = 5.0
    endurance_hours: float = 4.75
    threat_avoid_distance_m: float = 500.0
    max_threat_exposure_s: float = 5.0
    max_accel_mps2: float = 4.0
    fuel_capacity_kg: float = 920.0
    fuel_flow_hover_kgph: float = 150.0
    fuel_flow_cruise_kgph: float = 100.0


DEFAULT_ENVELOPE = LAHOperationalEnvelope()


@dataclass
class LAHParams:
    max_yaw_rate_dps: float = 45.0
    max_pitch_rate_dps: float = 20.0
    max_roll_rate_dps: float = 30.0
    max_speed: float = 75.0
    min_speed: float = 0.0
    accel: float = 6.0
    pitch_limit_deg: float = 30.0
    roll_limit_deg: float = 30.0
    max_vertical_speed_mps: float = 8.0
    hover_blend_speed_mps: float = 18.0
    hover_drag_mps2: float = 8.0


@dataclass
class LAHState:
    x: float = 0.0
    y: float = 0.0
    z: float = 100.0
    roll: float = 0.0
    pitch: float = 0.0
    yaw: float = 0.0
    u: float = 0.0
    p: float = 0.0
    q: float = 0.0
    r: float = 0.0


class LAH:
    """LAH state plus the command fields the guidance writes."""

    def __init__(self, params: LAHParams):
        self.p = params
        self.s = LAHState()
        self.cmd_yaw_rate = 0.0
        self.cmd_pitch_rate = 0.0
        self.cmd_roll_rate = 0.0
        self.cmd_throttle = 0.0
        self.cmd_vertical_speed = 0.0
        self.hover_mode = False

    def step(self, dt: float) -> None:
        self.s.r = clamp(self.cmd_yaw_rate, -self.p.max_yaw_rate_dps, self.p.max_yaw_rate_dps)
        self.s.q = clamp(self.cmd_pitch_rate, -self.p.max_pitch_rate_dps, self.p.max_pitch_rate_dps)
        self.s.p = clamp(self.cmd_roll_rate, -self.p.max_roll_rate_dps, self.p.max_roll_rate_dps)

        self.s.yaw = wrap_deg(self.s.yaw + self.s.r * dt)
        self.s.pitch = clamp(self.s.pitch + self.s.q * dt, -self.p.pitch_limit_deg, self.p.pitch_limit_deg)
        self.s.roll = clamp(self.s.roll + self.s.p * dt, -self.p.roll_limit_deg, self.p.roll_limit_deg)

        throttle_cmd = clamp(self.cmd_throttle, -1.0, 1.0)
        a = self.p.accel * throttle_cmd
        self.s.u = clamp(self.s.u + a * dt, self.p.min_speed, self.p.max_speed)
        if self.hover_mode and self.s.u > 0.0:
            self.s.u = max(0.0, self.s.u - self.p.hover_drag_mps2 * dt)
        if abs(self.cmd_throttle) < 1e-6 and self.s.u < 0.5:
            self.s.u = 0.0

        yaw = math.radians(self.s.yaw)
        pitch = math.radians(self.s.pitch)
        cp, sp = math.cos(pitch), math.sin(pitch)
        cy, sy = math.cos(yaw), math.sin(yaw)
        vx = self.s.u * cp * cy
        vy = -self.s.u * cp * sy
        pitch_vz = self.s.u * sp
        hover_blend = 0.0
        if self.hover_mode:
            hover_blend = clamp(1.0 - self.s.u / max(1.0, self.p.hover_blend_speed_mps), 0.0, 1.0)
        hover_vz = clamp(self.cmd_vertical_speed, -self.p.max_vertical_speed_mps, self.p.max_vertical_speed_mps)
        vz = pitch_vz * (1.0 - hover_blend) + hover_vz * hover_blend

        self.s.x += vx * dt
        self.s.y += vy * dt
        self.s.z = max(0.0, self.s.z + vz * dt)
