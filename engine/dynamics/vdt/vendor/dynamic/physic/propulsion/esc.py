"""
ESC (Electronic Speed Controller) Module
=========================================
Average-value ESC model that converts a throttle command [0..1] into
an output voltage for the BLDC motor.

Author: LV Thang Nguyen
Date: 2026-03-04
"""

import math

from dynamic.utils.module import Module


class ESC(Module):
    """Average-value Electronic Speed Controller (ESC)."""

    def __init__(self) -> None:
        super().__init__()
        self.I_input: float = 0.0
        self.dt: float = 0.01
        self.temperature: float = 25.0

    def initialize(self) -> None:
        """Reset ESC electrical and thermal states."""
        self.I_input = 0.0
        self.temperature = self._db_float("temperature_initial", 25.0)
        self.vars = {}

    def run(self, throttle_cmd: float, V_dc: float | None = None) -> None:
        """Run the ESC for one timestep.

        Args:
            throttle_cmd: Normalized throttle command [0.0 to 1.0].
            V_dc: Override bus voltage [V]. If None, uses self.db['voltage_nominal'].
        """
        V_bus = V_dc if V_dc is not None else self.db['voltage_nominal']

        duty = float(throttle_cmd)
        PWM = duty * (self.db['MaxPWM'] - self.db['MinPWM']) + self.db['MinPWM']

        # Current protection
        I_raw = max(0.0, float(self.I_input))
        I_mean = I_raw
        current_limit = False
        if I_mean > self.db['current_max']:
            I_mean = self.db['current_max']
            current_limit = True

        V_loss = I_mean * self.db['resistance']
        V_out = duty * V_bus - V_loss

        # Voltage protection
        if V_out > self.db['voltage_max']:
            V_out = self.db['voltage_max']
        if V_out < 0.0:
            V_out = 0.0

        p_loss = I_mean * I_mean * self.db['resistance']
        p_out = max(0.0, V_out * I_mean)
        p_in = p_out + p_loss
        efficiency = p_out / p_in if p_in > 1e-9 else 0.0
        self._update_temperature(p_loss)

        self.vars = {
            'V_out': V_out,
            'V_loss': V_loss,
            'PWM': PWM,
            'I_input': I_raw,
            'I_limited': I_mean,
            'throttle': duty,
            'V_bus': V_bus,
            'P_loss_total': p_loss,
            'P_out': p_out,
            'P_in': p_in,
            'efficiency': efficiency,
            'efficiency_pct': efficiency * 100.0,
            'temperature': self.temperature,
            'current_limit': current_limit,
            'thermal_warning': self.temperature >= self._db_float("temperature_warning", 100.0),
        }

    def _update_temperature(self, loss_power: float) -> None:
        capacitance = max(self._db_float("thermal_capacitance", 80.0), 1e-9)
        conductance = max(self._db_float("thermal_conductance", 1.0), 0.0)
        ambient = self._db_float("ambient_temperature", 25.0)
        cooling = conductance * (self.temperature - ambient)
        self.temperature += (max(0.0, loss_power) - cooling) * self.dt / capacitance

    def _db_float(self, key: str, default: float) -> float:
        try:
            result = float(self.db.get(key, default))
        except (TypeError, ValueError):
            return default
        return result if math.isfinite(result) else default
