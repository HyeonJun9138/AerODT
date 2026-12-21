"""
Fixed-Wing Attitude Controller
==============================
Maps fixed-wing roll and pitch setpoints to body-rate setpoints.

Author: LV Thang Nguyen
Date: 2026-05-16
"""

from __future__ import annotations

from dataclasses import dataclass
import math

import numpy as np

GRAVITY = 9.80665


@dataclass(frozen=True)
class AttitudeControllerFWConfig:
    """Attitude-loop gains and limits."""

    roll_p: float
    pitch_p: float
    yaw_damping_p: float
    turn_coord_gain: float
    rate_sp_max_rad_s: float
    airspeed_min_mps: float


class AttitudeControllerFW:
    """Generate body-rate setpoints from bank and pitch commands."""

    def __init__(self, config: AttitudeControllerFWConfig) -> None:
        self.config = config
        self.debug = {
            "roll_error": 0.0,
            "pitch_error": 0.0,
            "yaw_rate_ff": 0.0,
        }

    def update(
        self,
        att_sp: np.ndarray,
        state: dict[str, float],
        airspeed_mps: float,
    ) -> np.ndarray:
        """Return ``[p_sp, q_sp, r_sp]`` in rad/s."""
        phi = float(state.get("phi", 0.0))
        theta = float(state.get("theta", 0.0))
        r_rate = float(state.get("r", 0.0))

        phi_sp = float(att_sp[0])
        theta_sp = float(att_sp[1])
        roll_error = _wrap_pi(phi_sp - phi)
        pitch_error = _wrap_pi(theta_sp - theta)

        va = max(abs(float(airspeed_mps)), self.config.airspeed_min_mps)
        yaw_rate_ff = (
            self.config.turn_coord_gain
            * GRAVITY
            * math.tan(phi_sp)
            / va
            * math.cos(theta_sp)
        )

        rate_sp = np.array(
            [
                self.config.roll_p * roll_error,
                self.config.pitch_p * pitch_error,
                yaw_rate_ff - self.config.yaw_damping_p * r_rate,
            ],
            dtype=float,
        )
        rate_sp = np.clip(
            rate_sp,
            -self.config.rate_sp_max_rad_s,
            self.config.rate_sp_max_rad_s,
        )
        self.debug = {
            "roll_error": float(roll_error),
            "pitch_error": float(pitch_error),
            "yaw_rate_ff": float(yaw_rate_ff),
        }
        return rate_sp

    def get_debug(self) -> dict[str, float]:
        """Return latest attitude-loop debug values."""
        return dict(self.debug)


def _wrap_pi(angle_rad: float) -> float:
    return (angle_rad + math.pi) % (2.0 * math.pi) - math.pi
