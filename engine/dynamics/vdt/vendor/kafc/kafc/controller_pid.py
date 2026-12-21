"""
PID Controller
==============
Single-axis discrete PID with anti-windup and filtered D-term.

Author: LV Thang Nguyen
Date: 2026-03-12
"""

from __future__ import annotations

import math


class PIDController:
    """Generic single-axis PID controller."""

    def __init__(
        self,
        kp: float,
        ki: float,
        kd: float,
        dt: float,
        i_max: float | None = None,
        out_min: float | None = None,
        out_max: float | None = None,
        d_filter_cutoff_hz: float | None = None,
    ):
        if dt <= 0.0:
            raise ValueError("dt must be > 0.")

        self.kp = float(kp)
        self.ki = float(ki)
        self.kd = float(kd)
        self.dt = float(dt)

        self.i_max = None if i_max is None else abs(float(i_max))
        self.out_min = out_min
        self.out_max = out_max
        self.d_filter_cutoff_hz = d_filter_cutoff_hz

        self._integral = 0.0
        self._meas_filt = 0.0
        self._meas_filt_prev = 0.0
        self._filter_initialized = False

        self._debug = {
            "error": 0.0,
            "integral_state": 0.0,
            "p_term": 0.0,
            "i_term": 0.0,
            "d_term": 0.0,
            "output": 0.0,
        }

    def reset(self) -> None:
        """Reset controller state, including integral and derivative memory."""
        self._integral = 0.0
        self._meas_filt = 0.0
        self._meas_filt_prev = 0.0
        self._filter_initialized = False
        for key in self._debug:
            self._debug[key] = 0.0

    def update(self, setpoint: float, measurement: float, saturated: bool = False) -> float:
        """
        Compute one PID step.

        Notes:
            - Derivative is calculated on measurement to avoid derivative kick.
            - Integrator freezes when saturated=True (conditional anti-windup).
        """
        error = float(setpoint) - float(measurement)

        p_term = self.kp * error

        if not saturated:
            self._integral += error * self.dt
        if self.i_max is not None:
            self._integral = self._clamp(self._integral, -self.i_max, self.i_max)
        i_term = self.ki * self._integral

        meas_filt = self._apply_lpf(float(measurement))
        d_meas = (meas_filt - self._meas_filt_prev) / self.dt
        d_term = -self.kd * d_meas
        self._meas_filt_prev = meas_filt

        output = p_term + i_term + d_term
        output = self._apply_output_clamp(output)

        self._debug["error"] = error
        self._debug["integral_state"] = self._integral
        self._debug["p_term"] = p_term
        self._debug["i_term"] = i_term
        self._debug["d_term"] = d_term
        self._debug["output"] = output
        return output

    def get_debug(self) -> dict[str, float]:
        """Return latest PID terms for telemetry/debugging."""
        return dict(self._debug)

    def _apply_lpf(self, measurement: float) -> float:
        if self.d_filter_cutoff_hz is None or self.d_filter_cutoff_hz <= 0.0:
            if not self._filter_initialized:
                self._meas_filt_prev = measurement
                self._filter_initialized = True
            return measurement

        tau = 1.0 / (2.0 * math.pi * float(self.d_filter_cutoff_hz))
        alpha = tau / (tau + self.dt)
        if not self._filter_initialized:
            self._meas_filt = measurement
            self._meas_filt_prev = measurement
            self._filter_initialized = True
        else:
            self._meas_filt = alpha * self._meas_filt + (1.0 - alpha) * measurement
        return self._meas_filt

    def _apply_output_clamp(self, value: float) -> float:
        lo = -float("inf") if self.out_min is None else float(self.out_min)
        hi = float("inf") if self.out_max is None else float(self.out_max)
        return self._clamp(value, lo, hi)

    @staticmethod
    def _clamp(value: float, lo: float, hi: float) -> float:
        return max(lo, min(hi, value))
