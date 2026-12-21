"""Coordinated-turn relations and turn-rate limits shared by the MUMT aircraft models.

Ported from DSS_KU modules/common/turn_dynamics.py (v1.7.69), only the parts the UAV model
and the waypoint guidance use (the reference turn-radius table, coordinated turn rate, bank
for a turn rate, the achievable turn-rate cap). Normalising a radius or coefficient table is
memoised for tuple tables, which the models pass several times per step; results are unchanged.
"""
from __future__ import annotations

import math
from collections.abc import Iterable, Sequence
from dataclasses import dataclass
from functools import lru_cache
from typing import Any, Optional

GRAVITY_MPS2 = 9.80665
REFERENCE_TURN_RADIUS_TABLE_MPS: tuple[tuple[float, float], ...] = (
    (30.0, 340.0),
    (40.0, 450.0),
    (50.0, 560.0),
)


def clamp(v: float, lo: float, hi: float) -> float:
    return max(lo, min(hi, v))


@dataclass(frozen=True)
class TurnPerformance:
    """Aircraft-specific constraints used by the shared turn model."""

    reference_radius_table_mps: tuple[tuple[float, float], ...] = REFERENCE_TURN_RADIUS_TABLE_MPS
    reference_radius_scale: float = 1.0
    use_reference_radius: bool = False
    min_turn_radius_m: float | None = None
    max_turn_rate_dps: float | None = None
    bank_limit_deg: float = 85.0
    roll_rate_limit_dps: float = 40.0
    roll_time_constant_s: float = 0.45
    turn_rate_scale: float = 1.0
    turn_rate_scale_table_mps: tuple[tuple[float, float], ...] = ()
    turn_rate_time_constant_s: float = 0.0


def _finite_float(value: Any) -> Optional[float]:
    try:
        result = float(value)
    except (TypeError, ValueError, OverflowError):
        return None
    return result if math.isfinite(result) else None


def _radius_rows(table: Iterable[Sequence[float]] | None) -> tuple[tuple[float, float], ...]:
    rows: dict[float, float] = {}
    for row in table or REFERENCE_TURN_RADIUS_TABLE_MPS:
        if not isinstance(row, Sequence) or len(row) < 2:
            continue
        speed = _finite_float(row[0])
        radius = _finite_float(row[1])
        if speed is None or radius is None or speed < 0.0 or radius <= 0.0:
            continue
        rows[float(speed)] = float(radius)
    if not rows:
        return REFERENCE_TURN_RADIUS_TABLE_MPS
    return tuple(sorted(rows.items()))


def _scale_rows(table: Iterable[Sequence[float]] | None) -> tuple[tuple[float, float], ...]:
    rows: dict[float, float] = {}
    for row in table or ():
        if not isinstance(row, Sequence) or len(row) < 2:
            continue
        speed = _finite_float(row[0])
        coefficient = _finite_float(row[1])
        if speed is None or coefficient is None or speed < 0.0 or coefficient <= 0.0:
            continue
        rows[float(speed)] = float(coefficient)
    return tuple(sorted(rows.items()))


_radius_rows_cached = lru_cache(maxsize=128)(_radius_rows)
_scale_rows_cached = lru_cache(maxsize=128)(_scale_rows)


def normalize_radius_table(table: Iterable[Sequence[float]] | None) -> tuple[tuple[float, float], ...]:
    if type(table) is tuple:
        try:
            return _radius_rows_cached(table)
        except TypeError:
            pass
    return _radius_rows(table)


def normalize_turn_rate_scale_table(
    table: Iterable[Sequence[float]] | None,
) -> tuple[tuple[float, float], ...]:
    """Return a finite speed-to-coordinated-turn coefficient table."""
    if type(table) is tuple:
        try:
            return _scale_rows_cached(table)
        except TypeError:
            pass
    return _scale_rows(table)


def interpolate_turn_rate_scale(
    speed_mps: Any,
    table: Iterable[Sequence[float]] | None = None,
    *,
    scale: Any = 1.0,
) -> float:
    """Interpolate the airframe coefficient multiplying g*tan(bank)/V."""
    base_scale = _finite_float(scale)
    if base_scale is None or base_scale <= 0.0:
        base_scale = 1.0
    rows = normalize_turn_rate_scale_table(table)
    if not rows:
        return float(base_scale)
    speed = _finite_float(speed_mps)
    if speed is None:
        speed = rows[0][0]
    if speed <= rows[0][0]:
        return float(base_scale * rows[0][1])
    if speed >= rows[-1][0]:
        return float(base_scale * rows[-1][1])
    for (speed0, value0), (speed1, value1) in zip(rows[:-1], rows[1:]):
        if speed0 <= speed <= speed1:
            alpha = (speed - speed0) / max(1.0e-9, speed1 - speed0)
            return float(base_scale * (value0 + ((value1 - value0) * alpha)))
    return float(base_scale * rows[-1][1])


def interpolate_turn_radius(
    speed_mps: Any,
    table: Iterable[Sequence[float]] | None = None,
    *,
    scale: Any = 1.0,
) -> float:
    rows = normalize_radius_table(table)
    speed = _finite_float(speed_mps)
    radius_scale = _finite_float(scale)
    if speed is None:
        speed = rows[0][0]
    if radius_scale is None or radius_scale <= 0.0:
        radius_scale = 1.0
    if speed <= rows[0][0]:
        return float(rows[0][1] * radius_scale)
    if speed >= rows[-1][0]:
        return float(rows[-1][1] * radius_scale)
    for (speed0, radius0), (speed1, radius1) in zip(rows[:-1], rows[1:]):
        if speed0 <= speed <= speed1:
            alpha = (speed - speed0) / max(1.0e-9, speed1 - speed0)
            return float((radius0 + ((radius1 - radius0) * alpha)) * radius_scale)
    return float(rows[-1][1] * radius_scale)


def interpolate_reference_turn_radius(speed_mps: Any) -> float:
    return interpolate_turn_radius(speed_mps, REFERENCE_TURN_RADIUS_TABLE_MPS)


def horizontal_speed_mps(speed_mps: Any, pitch_deg: Any = 0.0) -> Optional[float]:
    speed = _finite_float(speed_mps)
    pitch = _finite_float(pitch_deg)
    if speed is None or pitch is None or speed < 0.0 or abs(pitch) > 89.9:
        return None
    return max(0.0, speed * math.cos(math.radians(pitch)))


def coordinated_turn_rate_nav_dps(
    roll_deg: Any,
    speed_mps: Any,
    pitch_deg: Any = 0.0,
    *,
    turn_rate_scale: Any = 1.0,
    turn_rate_scale_table_mps: Iterable[Sequence[float]] | None = None,
) -> Optional[float]:
    roll = _finite_float(roll_deg)
    speed_xy = horizontal_speed_mps(speed_mps, pitch_deg)
    scale = interpolate_turn_rate_scale(speed_xy, turn_rate_scale_table_mps, scale=turn_rate_scale)
    if roll is None or speed_xy is None or speed_xy <= 0.1 or abs(roll) > 85.0 or scale <= 0.0:
        return None
    return math.degrees(GRAVITY_MPS2 * math.tan(math.radians(roll)) / speed_xy) * scale


def bank_angle_for_turn_rate_deg(
    speed_mps: Any,
    turn_rate_nav_dps: Any,
    pitch_deg: Any = 0.0,
    *,
    turn_rate_scale: Any = 1.0,
    turn_rate_scale_table_mps: Iterable[Sequence[float]] | None = None,
) -> Optional[float]:
    speed_xy = horizontal_speed_mps(speed_mps, pitch_deg)
    turn_rate = _finite_float(turn_rate_nav_dps)
    if speed_xy is None or turn_rate is None:
        return None
    scale = interpolate_turn_rate_scale(speed_xy, turn_rate_scale_table_mps, scale=turn_rate_scale)
    return math.degrees(math.atan(speed_xy * math.radians(turn_rate) / (GRAVITY_MPS2 * scale)))


def turn_rate_for_radius_nav_dps(
    speed_mps: Any,
    radius_m: Any,
    pitch_deg: Any = 0.0,
    *,
    turn_sign: Any = 1.0,
) -> Optional[float]:
    speed_xy = horizontal_speed_mps(speed_mps, pitch_deg)
    radius = _finite_float(radius_m)
    sign = _finite_float(turn_sign)
    if speed_xy is None or radius is None or radius <= 0.0 or sign is None:
        return None
    rate = math.degrees(speed_xy / radius)
    return math.copysign(rate, sign) if sign != 0.0 else 0.0


def turn_rate_for_radius_rad_s(
    speed_mps: Any,
    radius_m: Any,
    pitch_deg: Any = 0.0,
    *,
    turn_sign: Any = 1.0,
) -> Optional[float]:
    rate_dps = turn_rate_for_radius_nav_dps(speed_mps, radius_m, pitch_deg, turn_sign=turn_sign)
    return math.radians(rate_dps) if rate_dps is not None else None


def turn_radius_from_rate_m(speed_mps: Any, turn_rate_dps: Any, pitch_deg: Any = 0.0) -> Optional[float]:
    speed_xy = horizontal_speed_mps(speed_mps, pitch_deg)
    turn_rate = _finite_float(turn_rate_dps)
    if speed_xy is None or speed_xy <= 0.1 or turn_rate is None:
        return None
    angular_rate = abs(math.radians(turn_rate))
    if angular_rate <= 1.0e-9:
        return None
    return float(speed_xy / angular_rate)


def max_achievable_turn_rate_dps(
    speed_mps: Any,
    performance: TurnPerformance,
    pitch_deg: Any = 0.0,
) -> float:
    """The tightest of the direct rate cap, reference radius, bank limit and minimum radius."""
    speed_xy = horizontal_speed_mps(speed_mps, pitch_deg)
    if speed_xy is None or speed_xy <= 0.1:
        return 0.0
    limits: list[float] = []
    direct_limit = _finite_float(performance.max_turn_rate_dps)
    if direct_limit is not None and direct_limit > 0.0:
        limits.append(abs(direct_limit))
    if performance.use_reference_radius:
        reference_radius = interpolate_turn_radius(
            speed_xy,
            performance.reference_radius_table_mps,
            scale=performance.reference_radius_scale,
        )
        rate = turn_rate_for_radius_nav_dps(speed_xy, reference_radius)
        if rate is not None:
            limits.append(abs(rate))
    bank_limit = _finite_float(performance.bank_limit_deg)
    if bank_limit is not None and 0.1 < abs(bank_limit) <= 85.0:
        rate = coordinated_turn_rate_nav_dps(
            abs(bank_limit),
            speed_xy,
            turn_rate_scale=performance.turn_rate_scale,
            turn_rate_scale_table_mps=performance.turn_rate_scale_table_mps,
        )
        if rate is not None:
            limits.append(abs(rate))
    min_radius = _finite_float(performance.min_turn_radius_m)
    if min_radius is not None and min_radius > 0.0:
        rate = turn_rate_for_radius_nav_dps(speed_xy, min_radius)
        if rate is not None:
            limits.append(abs(rate))
    return max(0.0, min(limits)) if limits else math.inf
