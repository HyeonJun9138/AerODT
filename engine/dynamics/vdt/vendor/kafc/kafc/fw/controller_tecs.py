"""
Fixed-Wing TECS Controller
==========================
Total-energy controller for fixed-wing altitude and airspeed tracking.

Author: LV Thang Nguyen
Date: 2026-05-16
"""

from __future__ import annotations

from dataclasses import dataclass

GRAVITY = 9.80665


@dataclass(frozen=True)
class TECSConfig:
    """TECS gains, trim values, and envelope limits."""

    dt: float
    throttle_trim: float
    throttle_min: float
    throttle_max: float
    pitch_trim_rad: float
    pitch_min_rad: float
    pitch_max_rad: float
    airspeed_min_mps: float
    airspeed_max_mps: float
    climb_rate_max_mps: float
    sink_rate_max_mps: float
    total_energy_p: float
    total_energy_i: float
    balance_p: float
    balance_i: float
    height_rate_p: float
    airspeed_rate_p: float
    integrator_max: float


class TECSController:
    """Coordinate pitch and throttle using specific energy errors."""

    def __init__(self, config: TECSConfig) -> None:
        self.config = config
        self.total_energy_integral = 0.0
        self.balance_integral = 0.0
        self.debug = {
            "h_sp": 0.0,
            "va_sp": 0.0,
            "total_energy_error": 0.0,
            "balance_error": 0.0,
            "throttle_sp": config.throttle_trim,
            "theta_sp": config.pitch_trim_rad,
        }

    def reset(self) -> None:
        """Reset TECS integrators and debug state."""
        self.total_energy_integral = 0.0
        self.balance_integral = 0.0

    def update(
        self,
        h_sp_m: float,
        va_sp_mps: float,
        h_m: float,
        hdot_mps: float,
        va_mps: float,
        hdot_sp_mps: float = 0.0,
    ) -> tuple[float, float]:
        """Return ``(theta_sp_rad, throttle_sp)``."""
        cfg = self.config
        va_sp = self._clamp(
            float(va_sp_mps),
            cfg.airspeed_min_mps,
            cfg.airspeed_max_mps,
        )
        hdot_sp = self._clamp(
            float(hdot_sp_mps),
            -cfg.sink_rate_max_mps,
            cfg.climb_rate_max_mps,
        )
        va = max(abs(float(va_mps)), 1.0)

        total_error = (
            GRAVITY * (float(h_sp_m) - float(h_m))
            + 0.5 * (va_sp**2 - va**2)
        )
        balance_error = (
            GRAVITY * (float(h_sp_m) - float(h_m))
            - 0.5 * (va_sp**2 - va**2)
        )

        self.total_energy_integral = self._clamp(
            self.total_energy_integral + total_error * cfg.dt,
            -cfg.integrator_max,
            cfg.integrator_max,
        )
        self.balance_integral = self._clamp(
            self.balance_integral + balance_error * cfg.dt,
            -cfg.integrator_max,
            cfg.integrator_max,
        )

        throttle = (
            cfg.throttle_trim
            + cfg.total_energy_p * total_error
            + cfg.total_energy_i * self.total_energy_integral
            + cfg.airspeed_rate_p * (va_sp - va)
        )
        theta = (
            cfg.pitch_trim_rad
            + cfg.balance_p * balance_error
            + cfg.balance_i * self.balance_integral
            + cfg.height_rate_p * (hdot_sp - float(hdot_mps))
        )

        throttle = self._clamp(throttle, cfg.throttle_min, cfg.throttle_max)
        theta = self._clamp(theta, cfg.pitch_min_rad, cfg.pitch_max_rad)

        self.debug = {
            "h_sp": float(h_sp_m),
            "va_sp": float(va_sp),
            "total_energy_error": float(total_error),
            "balance_error": float(balance_error),
            "throttle_sp": float(throttle),
            "theta_sp": float(theta),
        }
        return theta, throttle

    def get_debug(self) -> dict[str, float]:
        """Return latest TECS debug values."""
        return dict(self.debug)

    @staticmethod
    def _clamp(value: float, lo: float, hi: float) -> float:
        return max(lo, min(hi, value))
