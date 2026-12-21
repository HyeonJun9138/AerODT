"""
Fixed-Wing L1 Guidance
======================
Classic L1 straight-line path following for fixed-wing aircraft.

Author: LV Thang Nguyen
Date: 2026-05-16
"""

from __future__ import annotations

from dataclasses import dataclass
import math

import numpy as np

GRAVITY = 9.80665


@dataclass(frozen=True)
class L1Config:
    """L1 guidance tuning and bank-envelope limits."""

    period_s: float
    damping: float
    bank_max_rad: float
    airspeed_min_mps: float


@dataclass(frozen=True)
class L1Result:
    """Output packet from L1 guidance."""

    lateral_accel_mps2: float
    roll_sp_rad: float
    cross_track_error_m: float
    along_track_m: float
    target_bearing_rad: float
    reached_end: bool


class L1Controller:
    """Track straight line segments using the Park-Deyst-How L1 law."""

    def __init__(self, config: L1Config) -> None:
        self.config = config

    def update(
        self,
        position_ned: np.ndarray,
        ground_velocity_ned: np.ndarray,
        path_start_ned: np.ndarray,
        path_end_ned: np.ndarray,
        loiter_center_ned: np.ndarray | None = None,
        loiter_radius_m: float = 150.0,
        loiter_direction: int = 1,
    ) -> L1Result:
        """Return lateral guidance for the active line segment or circular loiter."""
        pos_xy = np.asarray(position_ned, dtype=float)[:2]
        vel_xy = np.asarray(ground_velocity_ned, dtype=float)[:2]

        if loiter_center_ned is not None:
            center_xy = np.asarray(loiter_center_ned, dtype=float)[:2]
            r_vec = pos_xy - center_xy
            d = float(np.linalg.norm(r_vec))
            if d < 1e-6:
                d = 1e-6
                r_vec = np.array([1.0, 0.0], dtype=float) * d
            r_unit = r_vec / d

            phi_ac = math.atan2(r_unit[1], r_unit[0])

            vg = max(float(np.linalg.norm(vel_xy)), self.config.airspeed_min_mps)
            l1_dist = max(
                1.0,
                (self.config.period_s * self.config.damping * vg) / math.pi,
            )

            R = abs(loiter_radius_m)
            cos_alpha = (d * d + R * R - l1_dist * l1_dist) / (2.0 * d * R)
            cos_alpha = np.clip(cos_alpha, -1.0, 1.0)
            alpha = math.acos(cos_alpha)

            theta_target = phi_ac + loiter_direction * alpha
            target_xy = center_xy + R * np.array([math.cos(theta_target), math.sin(theta_target)], dtype=float)

            los = target_xy - pos_xy
            if np.linalg.norm(los) < 1e-6:
                los = np.array([-r_unit[1] * loiter_direction, r_unit[0] * loiter_direction], dtype=float)
            los_unit = los / max(float(np.linalg.norm(los)), 1e-6)

            if float(np.linalg.norm(vel_xy)) < 1e-6:
                vel_unit = np.array([-r_unit[1] * loiter_direction, r_unit[0] * loiter_direction], dtype=float)
            else:
                vel_unit = vel_xy / float(np.linalg.norm(vel_xy))

            eta = math.atan2(
                vel_unit[0] * los_unit[1] - vel_unit[1] * los_unit[0],
                float(np.dot(vel_unit, los_unit)),
            )
            lateral_accel = 2.0 * vg * vg / l1_dist * math.sin(eta)
            roll_sp = math.atan2(lateral_accel, GRAVITY)
            roll_sp = float(
                np.clip(
                    roll_sp,
                    -self.config.bank_max_rad,
                    self.config.bank_max_rad,
                )
            )
            target_bearing = math.atan2(los_unit[1], los_unit[0])
            return L1Result(
                lateral_accel_mps2=float(lateral_accel),
                roll_sp_rad=roll_sp,
                cross_track_error_m=d - R,
                along_track_m=d * phi_ac,
                target_bearing_rad=float(target_bearing),
                reached_end=False,
            )

        start_xy = np.asarray(path_start_ned, dtype=float)[:2]
        end_xy = np.asarray(path_end_ned, dtype=float)[:2]

        path_vec = end_xy - start_xy
        path_len = float(np.linalg.norm(path_vec))
        if path_len < 1e-6:
            path_unit = np.array([1.0, 0.0], dtype=float)
        else:
            path_unit = path_vec / path_len

        rel = pos_xy - start_xy
        along = float(np.dot(rel, path_unit))
        cross = float(path_unit[0] * rel[1] - path_unit[1] * rel[0])

        vg = max(float(np.linalg.norm(vel_xy)), self.config.airspeed_min_mps)
        l1_dist = max(
            1.0,
            (self.config.period_s * self.config.damping * vg) / math.pi,
        )
        lookahead_along = min(max(along + l1_dist, 0.0), path_len)
        target_xy = start_xy + lookahead_along * path_unit
        los = target_xy - pos_xy
        if np.linalg.norm(los) < 1e-6:
            los = path_unit
        los_unit = los / max(float(np.linalg.norm(los)), 1e-6)

        if float(np.linalg.norm(vel_xy)) < 1e-6:
            vel_unit = path_unit
        else:
            vel_unit = vel_xy / float(np.linalg.norm(vel_xy))

        eta = math.atan2(
            vel_unit[0] * los_unit[1] - vel_unit[1] * los_unit[0],
            float(np.dot(vel_unit, los_unit)),
        )
        lateral_accel = 2.0 * vg * vg / l1_dist * math.sin(eta)
        roll_sp = math.atan2(lateral_accel, GRAVITY)
        roll_sp = float(
            np.clip(
                roll_sp,
                -self.config.bank_max_rad,
                self.config.bank_max_rad,
            )
        )
        target_bearing = math.atan2(los_unit[1], los_unit[0])
        return L1Result(
            lateral_accel_mps2=float(lateral_accel),
            roll_sp_rad=roll_sp,
            cross_track_error_m=cross,
            along_track_m=along,
            target_bearing_rad=float(target_bearing),
            reached_end=along >= path_len,
        )
