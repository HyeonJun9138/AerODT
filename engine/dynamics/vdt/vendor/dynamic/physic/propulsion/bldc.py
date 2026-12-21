"""
BLDC Motor Module
=================
Brushless DC Motor model with selectable simulation fidelity:
- Full DC Equivalent Circuit (RL dynamics, RK2 integration)
- Simplified Steady-State (algebraic, no inductance)

Author: LV Thang Nguyen
Date: 2026-03-04
"""

import numpy as np

from dynamic.utils.module import Module


class BLDC(Module):
    """Brushless DC Motor model with Euler/RK2 and steady-state modes."""

    def __init__(self) -> None:
        super().__init__()
        self.dt: float = 0.01

        # Persisted differential states
        self.I_m: float = 0.0       # Motor current [A]
        self.omega: float = 0.0     # Angular velocity [rad/s]
        self.rpm: float = 0.0       # Derived from omega
        self.temperature: float = 25.0
        self.effective_resistance: float = 0.0

    def initialize(self) -> None:
        """Reset motor electrical and thermal states."""
        self.I_m = 0.0
        self.omega = 0.0
        self.rpm = 0.0
        self.temperature = self._db_float('temperature_initial', 25.0)
        self.effective_resistance = self._effective_resistance()
        self.vars = {}

    def run(self, V_dc: float, solver: str = 'RK2') -> None:
        """Run the full DC Equivalent Circuit model for one timestep.

        Args:
            V_dc: Input DC voltage from ESC [V].
            solver: Integration scheme: 'Euler' or 'RK2'.
        """
        self.rpm = self.omega * 60.0 / (2.0 * np.pi)
        if self.rpm < 0.0:
            self.rpm = 0.0

        V_emf = self.rpm / self.db['kv']
        L = self.db['inductance']
        R = self._effective_resistance()
        self.effective_resistance = R

        if solver == 'Euler':
            di_dt = (V_dc - self.I_m * R - V_emf) / L
            self.I_m = self.I_m + di_dt * self.dt
        elif solver == 'RK2':
            k1 = (V_dc - self.I_m * R - V_emf) / L
            I_k1 = self.I_m + k1 * self.dt / 2.0
            k2 = (V_dc - I_k1 * R - V_emf) / L
            self.I_m = self.I_m + (self.dt / 2.0) * (k1 + k2)
        else:
            raise ValueError(f"Unsupported solver: '{solver}'. Use 'Euler' or 'RK2'.")

        self._apply_limits(V_dc)

    def run_s(self, V_inp: float) -> None:
        """Run the simplified steady-state model (no inductance).

        Args:
            V_inp: Input voltage from ESC [V].
        """
        self.rpm = self.omega * 60.0 / (2.0 * np.pi)
        if self.rpm < 0.0:
            self.rpm = 0.0

        V_emf = self.rpm / self.db['kv']
        resistance = self._effective_resistance()
        self.effective_resistance = resistance
        self.I_m = (V_inp - V_emf) / resistance

        self._apply_limits(V_inp)

    def _apply_limits(self, V_inp: float) -> None:
        """Clamp current, compute torque, and populate the Blackboard."""
        # Current clamping
        self.I_m = max(0.0, min(self.I_m, self.db['current_peak']))

        # Torque
        Torque = self.db['kt'] * (self.I_m - self.db['current_idle'])
        Torque = max(0.0, Torque)

        omega = max(0.0, float(self.omega))
        voltage = max(0.0, float(V_inp))
        p_elec = voltage * self.I_m
        p_mech = Torque * omega
        p_copper = self.I_m * self.I_m * self.effective_resistance
        p_loss = max(0.0, p_elec - p_mech)
        efficiency = p_mech / p_elec if p_elec > 1e-9 else 0.0
        efficiency = max(0.0, min(1.0, efficiency))
        self._update_temperature(p_copper)
        noise_dba = self._estimate_noise_dba()
        vibration_g = self._estimate_vibration_g(Torque)

        self.vars = {
            'rpm': self.rpm,
            'omega': self.omega,
            'V_inp': V_inp,
            'I_m': self.I_m,
            'Torque': Torque,
            'temperature': self.temperature,
            'resistance_effective': self.effective_resistance,
            'P_elec': p_elec,
            'P_mech': p_mech,
            'P_copper_loss': p_copper,
            'P_loss_total': p_loss,
            'efficiency': efficiency,
            'efficiency_pct': efficiency * 100.0,
            'noise_dba': noise_dba,
            'vibration_g': vibration_g,
            'thermal_warning': self.temperature >= self._db_float('temperature_warning', 120.0),
            'temperature_derate_warning': self.temperature >= self._db_float('temperature_derate_warning', 140.0),
        }

    def _effective_resistance(self) -> float:
        """Return winding resistance adjusted by current motor temperature."""
        base = max(self._db_float('resistance', 0.001), 1e-9)
        alpha = self._db_float('resistance_temp_coeff', 0.0039)
        ref_temp = self._db_float('temperature_ref', 25.0)
        return max(1e-9, base * (1.0 + alpha * (self.temperature - ref_temp)))

    def _update_temperature(self, heat_power: float) -> None:
        """Advance motor winding temperature from copper loss."""
        capacitance = max(self._db_float('thermal_capacitance', 45.0), 1e-9)
        conductance = max(self._db_float('thermal_conductance', 1.2), 0.0)
        ambient = self._db_float('ambient_temperature', 25.0)
        cooling = conductance * (self.temperature - ambient)
        self.temperature += (max(0.0, heat_power) - cooling) * self.dt / capacitance

    def _estimate_noise_dba(self) -> float:
        """Estimate rotor acoustic level from speed for VSM telemetry."""
        rpm = max(0.0, float(self.rpm))
        reference_rpm = max(self._db_float('noise_reference_rpm', 2500.0), 1.0)
        reference_dba = self._db_float('noise_reference_dba', 78.0)
        noise = reference_dba + 20.0 * np.log10(max(rpm, 1.0) / reference_rpm)
        return max(40.0, min(140.0, float(noise)))

    def _estimate_vibration_g(self, torque: float) -> float:
        """Estimate a bounded vibration index from speed and torque ripple."""
        rpm_ratio = max(0.0, float(self.rpm)) / max(self._db_float('rpm_max', 12000.0), 1.0)
        torque_ratio = max(0.0, float(torque)) / max(self._db_float('torque_reference', 1.0), 1.0)
        vibration = 0.05 + 0.65 * rpm_ratio + 0.15 * min(torque_ratio, 2.0)
        return max(0.0, min(20.0, float(vibration)))

    def _db_float(self, key: str, default: float) -> float:
        try:
            value = float(self.db.get(key, default))
        except (TypeError, ValueError):
            value = default
        return value if np.isfinite(value) else default
