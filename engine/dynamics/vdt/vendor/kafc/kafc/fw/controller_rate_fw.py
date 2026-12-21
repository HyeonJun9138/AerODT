"""
Fixed-Wing Rate Controller
==========================
Airspeed-scaled angular-rate control for fixed-wing surfaces.

Author: LV Thang Nguyen
Date: 2026-05-16
"""

from __future__ import annotations

from dataclasses import dataclass

import numpy as np

from kafc.controller_pid import PIDController


@dataclass(frozen=True)
class RateControllerFWConfig:
    """Rate-loop gains and airspeed-scaling limits."""

    dt: float
    roll_p: float
    roll_i: float
    roll_d: float
    pitch_p: float
    pitch_i: float
    pitch_d: float
    yaw_p: float
    yaw_i: float
    yaw_d: float
    rate_i_max: float
    rate_out_max: float
    dterm_cutoff_hz: float
    airspeed_trim_mps: float
    airspeed_min_mps: float
    airspeed_scale_min: float
    airspeed_scale_max: float


class RateControllerFW:
    """Close the body-rate loop and output normalized moment demands."""

    def __init__(self, config: RateControllerFWConfig) -> None:
        self.config = config
        self.pid_p = PIDController(
            kp=config.roll_p,
            ki=config.roll_i,
            kd=config.roll_d,
            dt=config.dt,
            i_max=config.rate_i_max,
            out_min=-config.rate_out_max,
            out_max=config.rate_out_max,
            d_filter_cutoff_hz=config.dterm_cutoff_hz,
        )
        self.pid_q = PIDController(
            kp=config.pitch_p,
            ki=config.pitch_i,
            kd=config.pitch_d,
            dt=config.dt,
            i_max=config.rate_i_max,
            out_min=-config.rate_out_max,
            out_max=config.rate_out_max,
            d_filter_cutoff_hz=config.dterm_cutoff_hz,
        )
        self.pid_r = PIDController(
            kp=config.yaw_p,
            ki=config.yaw_i,
            kd=config.yaw_d,
            dt=config.dt,
            i_max=config.rate_i_max,
            out_min=-config.rate_out_max,
            out_max=config.rate_out_max,
            d_filter_cutoff_hz=config.dterm_cutoff_hz,
        )
        self.debug = {
            "airspeed_scale": 1.0,
            "roll_cmd": 0.0,
            "pitch_cmd": 0.0,
            "yaw_cmd": 0.0,
        }

    def reset(self) -> None:
        """Reset integrators and derivative filters."""
        self.pid_p.reset()
        self.pid_q.reset()
        self.pid_r.reset()

    def update(
        self,
        rate_sp: np.ndarray,
        rates: np.ndarray,
        airspeed_mps: float,
        saturated: bool = False,
    ) -> np.ndarray:
        """Compute normalized roll, pitch, and yaw demands."""
        scale = self._airspeed_scale(airspeed_mps)
        raw = np.array(
            [
                self.pid_p.update(rate_sp[0], rates[0], saturated=saturated),
                self.pid_q.update(rate_sp[1], rates[1], saturated=saturated),
                self.pid_r.update(rate_sp[2], rates[2], saturated=saturated),
            ],
            dtype=float,
        )
        output = np.clip(
            raw * scale,
            -self.config.rate_out_max,
            self.config.rate_out_max,
        )
        self.debug = {
            "airspeed_scale": float(scale),
            "roll_cmd": float(output[0]),
            "pitch_cmd": float(output[1]),
            "yaw_cmd": float(output[2]),
        }
        return output

    def get_debug(self) -> dict[str, float]:
        """Return latest rate-loop debug values."""
        return dict(self.debug)

    def _airspeed_scale(self, airspeed_mps: float) -> float:
        va = max(abs(float(airspeed_mps)), self.config.airspeed_min_mps)
        scale = (self.config.airspeed_trim_mps / va) ** 2
        return float(
            np.clip(
                scale,
                self.config.airspeed_scale_min,
                self.config.airspeed_scale_max,
            )
        )
