"""UAV 3-DOF point-mass model: rate-limited attitude, banked-turn heading lag, climb envelope.

Ported from DSS_KU modules/sim/runtime/uav.py (v1.7.69). Internal pitch is the flight-path
angle (vz = u*sin(pitch)); reported_pitch_trim_deg is added only when attitude is reported.
The profile loader moved to parameters.py; the unused manual command helpers were not ported.
"""
from __future__ import annotations

import math
from dataclasses import dataclass

from .geo import wrap_deg
from .turn_dynamics import (
    REFERENCE_TURN_RADIUS_TABLE_MPS,
    TurnPerformance,
    clamp,
    coordinated_turn_rate_nav_dps,
    interpolate_turn_radius,
    max_achievable_turn_rate_dps,
    normalize_radius_table,
    normalize_turn_rate_scale_table,
)


@dataclass
class UAVParams:
    max_yaw_rate_dps: float = 30.0
    max_pitch_rate_dps: float = 20.0
    max_roll_rate_dps: float = 40.0
    max_speed: float = 150.0
    min_speed: float = 30.0
    accel: float = 15.0
    pitch_limit_deg: float = 25.0
    roll_limit_deg: float = 60.0
    min_turn_radius_m: float = 120.0
    turn_bank_limit_deg: float = 55.0
    turn_roll_gain: float = 2.2
    use_reference_turn_radius: bool = True
    reference_turn_radius_scale: float = 1.0
    reference_turn_radius_table_mps: tuple[tuple[float, float], ...] = REFERENCE_TURN_RADIUS_TABLE_MPS
    banked_turn_enabled: bool = True
    bank_yaw_rate_blend: float = 1.0
    coordinated_turn_rate_scale: float = 1.0
    coordinated_turn_rate_scale_table_mps: tuple[tuple[float, float], ...] = ()
    turn_rate_time_constant_s: float = 0.0
    roll_time_constant_s: float = 0.45
    max_climb_rate_mps: float = 5.0
    max_descent_rate_mps: float = 7.0
    reported_pitch_trim_deg: float = 0.0


@dataclass
class UAVState:
    x: float = 0.0
    y: float = 0.0
    z: float = 300.0
    roll: float = 0.0
    pitch: float = 0.0
    yaw: float = 0.0
    u: float = 60.0
    p: float = 0.0
    q: float = 0.0
    r: float = 0.0


class UAV:
    """Point-mass UAV driven by yaw/pitch/roll-rate and throttle commands."""

    def __init__(self, params: UAVParams):
        self.p = params
        self.s = UAVState()
        self.cmd_yaw_rate = 0.0
        self.cmd_pitch_rate = 0.0
        self.cmd_roll_rate = 0.0
        self.cmd_throttle = 0.0

    def horizontal_speed_mps(self) -> float:
        pitch = math.radians(float(self.s.pitch))
        return max(0.0, abs(float(self.s.u) * math.cos(pitch)))

    def reported_pitch_deg(self) -> float:
        """Pitch as the airframe reports it (flight-path angle + trim)."""
        trim = float(getattr(self.p, "reported_pitch_trim_deg", 0.0) or 0.0)
        return float(self.s.pitch) + trim

    def reference_turn_radius_m(self) -> float:
        scale = max(0.05, float(getattr(self.p, "reference_turn_radius_scale", 1.0)))
        return float(
            interpolate_turn_radius(
                self.horizontal_speed_mps(),
                getattr(self.p, "reference_turn_radius_table_mps", REFERENCE_TURN_RADIUS_TABLE_MPS),
                scale=scale,
            )
        )

    def turn_rate_limit_dps(self) -> float:
        p = self.p
        speed_xy = max(1.0, self.horizontal_speed_mps())
        performance = TurnPerformance(
            reference_radius_table_mps=normalize_radius_table(
                getattr(p, "reference_turn_radius_table_mps", REFERENCE_TURN_RADIUS_TABLE_MPS)
            ),
            reference_radius_scale=max(0.05, float(getattr(p, "reference_turn_radius_scale", 1.0))),
            use_reference_radius=bool(getattr(p, "use_reference_turn_radius", True)),
            min_turn_radius_m=float(getattr(p, "min_turn_radius_m", 0.0) or 0.0),
            max_turn_rate_dps=float(getattr(p, "max_yaw_rate_dps", 0.0) or 0.0),
            bank_limit_deg=min(
                abs(float(getattr(p, "roll_limit_deg", 60.0))),
                abs(float(getattr(p, "turn_bank_limit_deg", 55.0))),
            ),
            roll_rate_limit_dps=abs(float(getattr(p, "max_roll_rate_dps", 40.0))),
            roll_time_constant_s=max(
                0.05,
                float(
                    getattr(
                        p,
                        "roll_time_constant_s",
                        1.0 / max(0.1, float(getattr(p, "turn_roll_gain", 2.2))),
                    )
                ),
            ),
            turn_rate_scale=max(0.05, float(getattr(p, "coordinated_turn_rate_scale", 1.0))),
            turn_rate_scale_table_mps=normalize_turn_rate_scale_table(
                getattr(p, "coordinated_turn_rate_scale_table_mps", ())
            ),
            turn_rate_time_constant_s=max(0.0, float(getattr(p, "turn_rate_time_constant_s", 0.0))),
        )
        return max(0.0, float(max_achievable_turn_rate_dps(speed_xy, performance)))

    def step(self, dt: float) -> None:
        turn_rate_limit = self.turn_rate_limit_dps()
        cmd_yaw_rate = clamp(self.cmd_yaw_rate, -turn_rate_limit, turn_rate_limit)
        self.s.q = clamp(self.cmd_pitch_rate, -self.p.max_pitch_rate_dps, self.p.max_pitch_rate_dps)
        self.s.p = clamp(self.cmd_roll_rate, -self.p.max_roll_rate_dps, self.p.max_roll_rate_dps)

        self.s.pitch = clamp(self.s.pitch + self.s.q * dt, -self.p.pitch_limit_deg, self.p.pitch_limit_deg)
        self.s.roll = clamp(self.s.roll + self.s.p * dt, -self.p.roll_limit_deg, self.p.roll_limit_deg)

        if bool(getattr(self.p, "banked_turn_enabled", False)):
            speed_xy = max(1.0, self.horizontal_speed_mps())
            bank_yaw_rate = coordinated_turn_rate_nav_dps(
                self.s.roll,
                speed_xy,
                turn_rate_scale=max(0.05, float(getattr(self.p, "coordinated_turn_rate_scale", 1.0))),
                turn_rate_scale_table_mps=getattr(self.p, "coordinated_turn_rate_scale_table_mps", ()),
            )
            if bank_yaw_rate is None:
                bank_yaw_rate = 0.0
            bank_yaw_rate = clamp(bank_yaw_rate, -turn_rate_limit, turn_rate_limit)
            blend = clamp(float(getattr(self.p, "bank_yaw_rate_blend", 1.0)), 0.0, 1.0)
            target_yaw_rate = clamp(
                (cmd_yaw_rate * (1.0 - blend)) + (bank_yaw_rate * blend),
                -turn_rate_limit,
                turn_rate_limit,
            )
            response_s = max(0.0, float(getattr(self.p, "turn_rate_time_constant_s", 0.0)))
            if response_s > 0.0 and dt > 0.0:
                response_alpha = 1.0 - math.exp(-float(dt) / response_s)
                self.s.r += (target_yaw_rate - self.s.r) * response_alpha
                self.s.r = clamp(self.s.r, -turn_rate_limit, turn_rate_limit)
            else:
                self.s.r = target_yaw_rate
        else:
            self.s.r = cmd_yaw_rate

        self.s.yaw = wrap_deg(self.s.yaw + self.s.r * dt)

        a = self.p.accel * clamp(self.cmd_throttle, -1.0, 1.0)
        self.s.u = clamp(self.s.u + a * dt, self.p.min_speed, self.p.max_speed)

        speed_u = max(0.1, abs(float(self.s.u)))
        max_climb_mps = float(getattr(self.p, "max_climb_rate_mps", 0.0) or 0.0)
        if max_climb_mps > 0.0:
            climb_pitch_cap_deg = math.degrees(math.asin(min(1.0, max_climb_mps / speed_u)))
            if self.s.pitch > climb_pitch_cap_deg:
                self.s.pitch = climb_pitch_cap_deg
        max_descent_mps = float(getattr(self.p, "max_descent_rate_mps", 0.0) or 0.0)
        if max_descent_mps > 0.0:
            descent_pitch_cap_deg = -math.degrees(math.asin(min(1.0, max_descent_mps / speed_u)))
            if self.s.pitch < descent_pitch_cap_deg:
                self.s.pitch = descent_pitch_cap_deg

        yaw = math.radians(self.s.yaw)
        pitch = math.radians(self.s.pitch)
        cp, sp = math.cos(pitch), math.sin(pitch)
        cy, sy = math.cos(yaw), math.sin(yaw)
        vx = self.s.u * cp * cy
        vy = -self.s.u * cp * sy
        vz = self.s.u * sp

        self.s.x += vx * dt
        self.s.y += vy * dt
        self.s.z = max(0.0, self.s.z + vz * dt)


def merge_uav_params(merged: dict[str, object], raw_params: object) -> None:
    """Overlay profile values onto a UAVParams field dict, coercing like DSS_KU's loader."""
    if not isinstance(raw_params, dict):
        return
    for key in UAVParams.__dataclass_fields__:
        if key not in raw_params:
            continue
        value = raw_params.get(key)
        try:
            if key == "reference_turn_radius_table_mps":
                merged[key] = normalize_radius_table(value)
            elif key == "coordinated_turn_rate_scale_table_mps":
                merged[key] = normalize_turn_rate_scale_table(value)
            elif isinstance(merged.get(key), bool):
                if isinstance(value, str):
                    merged[key] = value.strip().casefold() not in {"0", "false", "no", "off"}
                else:
                    merged[key] = bool(value)
            else:
                merged[key] = float(value)
        except Exception:
            continue
