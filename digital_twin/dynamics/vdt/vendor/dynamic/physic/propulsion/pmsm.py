"""
Simplified PMSM Motor Module
=============================
DC-equivalent single-axis PMSM model with RK2 electrical dynamics.

Author: LV Thang Nguyen
Date: 2026-03-04
"""

import numpy as np

from dynamic.physic.propulsion.propeller import SEA_LEVEL_AIR_DENSITY
from dynamic.utils.module import Module

RPM_TO_RADS = (2 * np.pi) / 60
RADS_TO_RPM = 60 / (2 * np.pi)


class PMSM(Module):
    """Simplified PMSM motor model (DC-equivalent single q-axis circuit)."""

    def __init__(self) -> None:
        super().__init__()
        self.dt: float = 0.001

        # Differential states (persist across timesteps for integration)
        self.I_q: float = 0.0
        self.omega: float = 0.0
        self.theta_m: float = 0.0

    def run_motor(
        self,
        V_inp: float,
        bemf_pole_factor: float | None = None,
        current_limit: float | None = None,
    ) -> None:
        """Run the simplified PMSM electrical model using RK2 integration.

        Args:
            V_inp: Motor input voltage from inverter [V].
            bemf_pole_factor: Optional multiplier for the back-EMF term. A
                value of 1.0 preserves the original Dynamic convention, while
                KP2A validation can pass the motor pole-pair count for VFDS
                parity checks.
            current_limit: Optional channel-level hard current limit [A].
        """
        try:
            V_inp = float(V_inp)
        except (TypeError, ValueError):
            V_inp = 0.0
        if not np.isfinite(V_inp) or V_inp < 0.0:
            V_inp = 0.0

        if bemf_pole_factor is None:
            bemf_pole_factor = 1.0
        try:
            bemf_pole_factor = float(bemf_pole_factor)
        except (TypeError, ValueError):
            bemf_pole_factor = 1.0
        if not np.isfinite(bemf_pole_factor) or bemf_pole_factor <= 0.0:
            bemf_pole_factor = 1.0

        motor_current_peak = self._positive_db_value('current_peak')
        current_limit_value = motor_current_peak
        requested_current_limit = self._sanitize_positive(current_limit)
        if requested_current_limit is not None:
            current_limit_value = min(current_limit_value, requested_current_limit)

        Ke = 1.0 / self.db['kv']
        rpm = self.omega * RADS_TO_RPM
        Voltage_emf = Ke * rpm * bemf_pole_factor

        R = self.db['resistance']
        L = max(self.db['inductance'], 1e-12)

        # RK2 electrical dynamics
        k1 = (V_inp - R * self.I_q - Voltage_emf) / L
        I_k1 = self.I_q + (k1 * self.dt / 2)
        k2 = (V_inp - R * I_k1 - Voltage_emf) / L
        self.I_q = self.I_q + (self.dt / 2) * (k1 + k2)
        if not np.isfinite(self.I_q):
            self.I_q = 0.0

        # Current limits
        limit_current_peak = False
        limit_current_command = False
        limit_current_floor = False
        unclamped_I_q = self.I_q
        if self.I_q > current_limit_value:
            self.I_q = current_limit_value
            limit_current_command = True
            limit_current_peak = unclamped_I_q > motor_current_peak
        elif self.I_q < 0:
            self.I_q = 0.0
            limit_current_floor = True
        current_cont = self._positive_db_value('current_cont')
        limit_current_cont = self.I_q > current_cont

        # Torques
        Q_motor_emf = self.db['kt'] * self.I_q
        Q_fric = self.db['fric_coeff'] * self.omega
        Q_motor = Q_motor_emf - Q_fric

        # Power
        P_elec = V_inp * self.I_q
        P_mech = Q_motor * self.omega
        efficiency = P_mech / P_elec if P_elec != 0 else 0.0
        if not np.isfinite(efficiency):
            efficiency = 0.0

        power_peak = self._positive_db_value('power_peak')
        power_cont = self._positive_db_value('power_cont')
        torque_peak = self._positive_db_value('torque_peak')
        torque_cont = self._positive_db_value('torque_cont')
        rpm_max = self._positive_db_value('rpm_max')

        # Populate blackboard
        self.vars.update({
            'V_inp': V_inp,
            'V_emf': Voltage_emf,
            'bemf_pole_factor': bemf_pole_factor,
            'I_q': self.I_q,
            'I_q_unclamped': unclamped_I_q,
            'current_limit': current_limit_value,
            'rpm': rpm,
            'Q_motor_emf': Q_motor_emf,
            'Q_fric': Q_fric,
            'Q_motor': Q_motor,
            'P_elec': P_elec,
            'P_mech': P_mech,
            'efficiency': efficiency,
            'limit_current_peak': limit_current_peak,
            'limit_current_command': limit_current_command,
            'limit_current_cont': limit_current_cont,
            'limit_current_floor': limit_current_floor,
            'limit_power_peak': P_elec > power_peak,
            'limit_power_cont': P_elec > power_cont,
            'limit_torque_peak': abs(Q_motor) > torque_peak,
            'limit_torque_cont': abs(Q_motor) > torque_cont,
            'limit_rpm_max': rpm > rpm_max,
        })

    def run_mechanical_dynamic(
        self,
        Q_load: float,
        Ixx_prop: float,
        gear_ratio: float = 1.0,
    ) -> None:
        """Run mechanical dynamics (Newton's 2nd law for rotation).

        Args:
            Q_load: Load torque reflected to motor shaft [Nm].
            Ixx_prop: Propeller inertia [kg·m²].
        """
        try:
            Q_load = float(Q_load)
        except (TypeError, ValueError):
            Q_load = 0.0
        if not np.isfinite(Q_load):
            Q_load = 0.0
        try:
            Ixx_prop = float(Ixx_prop)
        except (TypeError, ValueError):
            Ixx_prop = 0.0
        if not np.isfinite(Ixx_prop) or Ixx_prop < 0.0:
            Ixx_prop = 0.0
        gear_ratio = self._sanitize_positive(gear_ratio) or 1.0

        Ixx_prop_reflected = Ixx_prop / (gear_ratio ** 2)
        Ixx_system = max(self.db['inertia'] + Ixx_prop_reflected, 1e-12)
        dw_m = (self.vars.get('Q_motor', 0.0) - Q_load) / Ixx_system
        self.omega += dw_m * self.dt
        limit_rpm_floor = False
        if not np.isfinite(self.omega) or self.omega < 0.0:
            self.omega = 0.0
            limit_rpm_floor = True
        self.theta_m += self.omega * self.dt

        # Update blackboard with mechanical state
        self.vars.update({
            'Q_load': Q_load,
            'dw_m': dw_m,
            'omega': self.omega,
            'rpm': self.omega * RADS_TO_RPM,
            'theta_m': self.theta_m,
            'Ixx_prop_raw': Ixx_prop,
            'Ixx_prop_reflected': Ixx_prop_reflected,
            'Ixx_system': Ixx_system,
            'gear_ratio_for_inertia': gear_ratio,
            'limit_rpm_floor': limit_rpm_floor,
        })

    def _positive_db_value(self, key: str) -> float:
        """Return a positive finite DB value, or infinity when absent."""
        value = self._sanitize_positive(self.db.get(key))
        return value if value is not None else float('inf')

    @staticmethod
    def _sanitize_positive(value) -> float | None:
        try:
            result = float(value)
        except (TypeError, ValueError):
            return None
        if not np.isfinite(result) or result <= 0.0:
            return None
        return result

    def calc_voltage_max(self, propeller) -> float:
        """Estimate max voltage input required for the motor.

        Args:
            propeller: Propeller object with CP_table and db dict.

        Returns:
            Estimated maximum motor voltage [V].
        """
        P_motor_max = self.db['power_peak']
        P_prop_max = P_motor_max / self.db['gear_efficiency']

        CP = propeller.CP_table.get_value(0, 0)
        D = propeller.db['diameter']
        prop_rps_max = (P_prop_max / (CP * SEA_LEVEL_AIR_DENSITY * D ** 5)) ** (1 / 3)
        prop_rpm_max = prop_rps_max * 60
        motor_rpm_max = prop_rpm_max * propeller.db['gear_ratio']
        voltage_max = motor_rpm_max / self.db['kv']

        return voltage_max
