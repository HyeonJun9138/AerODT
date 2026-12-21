"""
Aircraft Power Harness Model
============================
Shared aircraft wiring model for bus voltage drop, cable heating, and
auxiliary electrical load telemetry.

Author: LV Thang Nguyen
Date: 2026-06-22
"""

from __future__ import annotations

import math

from dynamic.utils.module import Module


class PowerHarness(Module):
    """Shared DC bus harness with resistance and first-order thermal state."""

    def __init__(self) -> None:
        super().__init__()
        self.dt: float = 0.004
        self.current_load: float = 0.0
        self.temperature: float = 25.0
        self.voltage_drop: float = 0.0
        self.load_voltage: float = 0.0
        self.effective_resistance: float = 0.0
        self.db = {
            "resistance_ohm": 0.0045,
            "resistance_temp_coeff": 0.0039,
            "reference_temperature": 25.0,
            "initial_temperature": 25.0,
            "thermal_capacitance": 180.0,
            "thermal_conductance": 1.0,
            "temperature_warning": 90.0,
            "aux_current": 2.5,
            "aux_converter_efficiency": 0.94,
            "aux_output_voltage": 28.0,
        }
        self.initialize()

    def initialize(self) -> None:
        """Reset harness electrical and thermal states."""
        self.current_load = 0.0
        self.temperature = self._db_float("initial_temperature", 25.0)
        self.voltage_drop = 0.0
        self.load_voltage = 0.0
        self.effective_resistance = self._effective_resistance()
        self._publish_vars(source_voltage=0.0, aux_current=0.0)

    def reset(self) -> None:
        """Reset the harness state and blackboard."""
        self.initialize()

    def compute_load_voltage(self, source_voltage: float, current: float | None = None) -> float:
        """Return ESC bus voltage using the previous or supplied load current."""
        voltage = self._finite(source_voltage, 0.0)
        load_current = self.current_load if current is None else self._finite(current, 0.0)
        resistance = self._effective_resistance()
        drop = max(0.0, load_current) * resistance
        return max(0.0, voltage - drop)

    def run(
        self,
        source_voltage: float,
        current_load: float,
        *,
        dt: float | None = None,
        aux_current: float | None = None,
        temp_env: float = 25.0,
    ) -> None:
        """Advance harness voltage drop and cable temperature."""
        if dt is not None:
            self.dt = float(dt)

        source_voltage = self._finite(source_voltage, 0.0)
        propulsion_current = max(0.0, self._finite(current_load, 0.0))
        aux = self._db_float("aux_current", 0.0) if aux_current is None else max(0.0, self._finite(aux_current, 0.0))
        total_current = propulsion_current + aux

        resistance = self._effective_resistance()
        voltage_drop = total_current * resistance
        load_voltage = max(0.0, source_voltage - voltage_drop)
        power_loss = total_current * total_current * resistance

        capacitance = max(self._db_float("thermal_capacitance", 180.0), 1e-9)
        conductance = max(self._db_float("thermal_conductance", 1.0), 0.0)
        ambient = self._finite(temp_env, 25.0)
        q_cooling = conductance * (self.temperature - ambient)
        self.temperature += (power_loss - q_cooling) * self.dt / capacitance

        self.current_load = total_current
        self.voltage_drop = voltage_drop
        self.load_voltage = load_voltage
        self.effective_resistance = resistance
        self._publish_vars(source_voltage=source_voltage, aux_current=aux, power_loss=power_loss)

    def _publish_vars(
        self,
        *,
        source_voltage: float,
        aux_current: float,
        power_loss: float = 0.0,
    ) -> None:
        output_voltage = self._db_float("aux_output_voltage", 28.0)
        output_current = max(0.0, aux_current)
        efficiency = self._db_float("aux_converter_efficiency", 0.94)
        input_power = output_voltage * output_current / max(efficiency, 1e-6)
        self.vars = {
            "source_voltage": source_voltage,
            "load_voltage": self.load_voltage,
            "voltage_drop": self.voltage_drop,
            "current_load": self.current_load,
            "aux_current": output_current,
            "cable_temp": self.temperature,
            "effective_resistance": self.effective_resistance,
            "power_loss": power_loss,
            "thermal_warning": self.temperature >= self._db_float("temperature_warning", 90.0),
            "converter": {
                "temp": self.temperature,
                "input_voltage": max(0.0, source_voltage),
                "output_voltage": output_voltage,
                "output_current": output_current,
                "efficiency": efficiency * 100.0,
                "input_power": input_power,
            },
        }

    def _effective_resistance(self) -> float:
        base = max(self._db_float("resistance_ohm", 0.0045), 0.0)
        alpha = self._db_float("resistance_temp_coeff", 0.0039)
        ref_temp = self._db_float("reference_temperature", 25.0)
        return max(0.0, base * (1.0 + alpha * (self.temperature - ref_temp)))

    def _db_float(self, key: str, default: float) -> float:
        return self._finite(self.db.get(key, default), default)

    @staticmethod
    def _finite(value, default: float) -> float:
        try:
            result = float(value)
        except (TypeError, ValueError):
            return default
        return result if math.isfinite(result) else default
