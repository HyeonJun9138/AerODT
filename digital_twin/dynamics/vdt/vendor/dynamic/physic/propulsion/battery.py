"""
Battery Module (Thevenin ECM)
=============================
Thevenin Equivalent Circuit Model for lithium-ion battery pack simulation,
including thermal dynamics and pack topology configuration.

Author: LV Thang Nguyen
Date: 2026-03-04
"""

from pathlib import Path
from typing import Optional

import numpy as np
import pandas as pd

from dynamic.utils.module import Module


DEFAULT_AIR_DENSITY_KG_M3 = 1.225
DEFAULT_KINEMATIC_VISCOSITY_M2S = 1.516e-5


class CellDB:
    """Cell-level lookup tables for OCV, ECM parameters, and dVoc/dT."""

    def __init__(self) -> None:
        self.soc_values: list = []
        self.ocv_values: list = []
        self.R0_values: list = []
        self.RTh_values: list = []
        self.CTh_values: list = []
        self.VocTb_values: list = []

    def load_ocv(self, filename: str) -> None:
        """Load Open Circuit Voltage table from CSV."""
        df = pd.read_csv(filename)
        self.soc_values = df['soc'].values.tolist()
        self.ocv_values = df['ocv'].values.tolist()

    def load_ecm(self, filename: str) -> None:
        """Load ECM circuit parameters (R0, RTh, CTh) from CSV."""
        df = pd.read_csv(filename)
        self.soc_values = df['soc'].values.tolist()
        self.R0_values = df['R0'].values.tolist()
        self.RTh_values = df['RTh'].values.tolist()
        self.CTh_values = df['CTh'].values.tolist()

    def load_VocTb(self, filename: str) -> None:
        """Load dVoc/dT table for thermal model from CSV."""
        df = pd.read_csv(filename)
        self.soc_values = df['soc'].values.tolist()
        self.VocTb_values = df['VocTb'].values.tolist()

    def get_ocv(self, soc: float) -> float:
        return float(np.interp(soc, self.soc_values, self.ocv_values))

    def get_VocTb(self, soc: float) -> float:
        return float(np.interp(soc, self.soc_values, self.VocTb_values))

    def get_R0(self, soc: float) -> float:
        return float(np.interp(soc, self.soc_values, self.R0_values))

    def get_RTh(self, soc: float) -> float:
        return float(np.interp(soc, self.soc_values, self.RTh_values))

    def get_CTh(self, soc: float) -> float:
        return float(np.interp(soc, self.soc_values, self.CTh_values))


class Battery(Module):
    """Thevenin ECM battery pack model with thermal dynamics."""

    def __init__(self) -> None:
        super().__init__()
        self.cell = CellDB()
        self.dt: float = 0.001

        # Differential states (persist across timesteps)
        self.soc: float = 1.0
        self.temperature: float = 20.0
        self.V_Th: float = 0.0
        self.soh: float = 100.0
        self.temp_max: float = 20.0
        self.cell_volt_min: float = 0.0
        self.cell_volt_max: float = 0.0
        self.fault_active: bool = False
        self.fault_mode: str = "OFF"
        self.fault_severity_pct: float = 0.0
        self.fault_current_a: float = 0.0
        self.fault_heat_w: float = 0.0
        self.fault_elapsed_s: float = 0.0
        self.air_density_kg_m3: float = DEFAULT_AIR_DENSITY_KG_M3
        self.kinematic_viscosity_m2s: float = DEFAULT_KINEMATIC_VISCOSITY_M2S

    def load_db(self, filename: str) -> None:
        """Load battery configuration and aircraft-local cell tables.

        Args:
            filename: Path to the battery parameter CSV.
        """
        super().load_db(filename)

        prop_dir = Path(filename).resolve().parent / "prop"
        table_paths = {
            "ocv": prop_dir / "table_ocv.csv",
            "temperature": prop_dir / "table_VocTb.csv",
            "ecm": prop_dir / f"table_{self.db['cell_type']}.csv",
        }
        missing_paths = [
            path for path in table_paths.values() if not path.is_file()
        ]
        if missing_paths:
            missing = ", ".join(str(path) for path in missing_paths)
            raise FileNotFoundError(
                f"Aircraft battery database is incomplete: {missing}"
            )

        self.cell.load_ocv(str(table_paths["ocv"]))
        self.cell.load_VocTb(str(table_paths["temperature"]))
        self.cell.load_ecm(str(table_paths["ecm"]))

        self._configure_pack()

    def _configure_pack(self) -> None:
        """Parse pack/module config strings and compute cell topology."""
        module_cfg = str(self.db['module_config'])
        pack_cfg = str(self.db['pack_config'])
        pack_number = max(1, int(self.db.get('pack_number', 1)))

        self.db['num_cell_series'] = int(module_cfg.split('S')[0])
        self.db['num_cell_parallel'] = int(module_cfg.split('S')[1].split('P')[0])
        self.db['num_module_series'] = int(pack_cfg.split('S')[0])
        self.db['num_module_parallel'] = int(pack_cfg.split('S')[1].split('P')[0])
        self.db['total_cell_series'] = self.db['num_cell_series'] * self.db['num_module_series']
        self.db['total_cell_parallel'] = self.db['num_cell_parallel'] * self.db['num_module_parallel']
        self.db['effective_total_cell_parallel'] = self.db['total_cell_parallel'] * pack_number
        self.db['effective_capacity_ah'] = (
            self.db['capacity'] * self.db['effective_total_cell_parallel']
        )
        self.db['num_total_cell'] = (
            self.db['total_cell_series'] * self.db['effective_total_cell_parallel']
        )

        print('\n======Battery Configuration=========')
        print(f"  Module: {module_cfg}, Pack: {pack_cfg}")
        print(
            f"  Series cells: {self.db['total_cell_series']}, "
            f"Parallel cells per pack: {self.db['total_cell_parallel']}, "
            f"Parallel packs: {pack_number}"
        )
        print(f"  Effective capacity: {self.db['effective_capacity_ah']} Ah")
        print(f"  Total cells: {self.db['num_total_cell']}")

    def initialize(self, initial_soc: Optional[float] = None) -> None:
        """Initialize battery state from runtime SOC or a legacy DB fallback."""
        soc = initial_soc
        if soc is None:
            soc = self.db.get('soc', 1.0)
        try:
            soc = float(soc)
        except (TypeError, ValueError):
            soc = 1.0
        if not np.isfinite(soc):
            soc = 1.0
        self.soc = max(0.0, min(1.0, soc))
        self.temperature = self.db['temperature']
        self.soh = max(0.0, min(100.0, self._db_float('soh_initial', 100.0)))
        self.temp_max = self.temperature
        self.V_Th = 0.0
        self.reset_fault()
        voltage_cell = self.cell.get_ocv(self.soc)
        voltage_pack = voltage_cell * self.db['total_cell_series']
        self._update_cell_spread(voltage_cell, current_cell=0.0, c_rate=0.0)
        self._publish_vars(
            current_pack=0.0,
            propulsion_current_pack=0.0,
            current_cell=0.0,
            voltage_cell=voltage_cell,
            voltage_pack=voltage_pack,
            power_elec=0.0,
            c_rate=0.0,
            q_heat=0.0,
            efficiency=1.0,
        )

    def run(
        self,
        current: float,
        temp_env: float = 20.0,
        env_state: Optional[dict[str, float]] = None,
    ) -> None:
        """Run full battery simulation for one timestep.

        Optional ``env_state`` may provide air density and viscosity using
        ``rho``/``density_kg_m3`` and ``nu``/``kinematic_viscosity_m2s``.

        Args:
            current: Pack operating current [A].
            temp_env: Ambient temperature [°C].
            env_state: Optional environment state dictionary.
        """
        propulsion_current_pack = self._finite_float(current, 0.0)
        self._advance_fault_state()
        current_pack = propulsion_current_pack + self.fault_current_a
        voltage_cell = self.cell.get_ocv(self.soc)
        voltage_pack = voltage_cell * self.db['total_cell_series']
        current_cell = current_pack / self.db['effective_total_cell_parallel']

        c_rate = current_cell / self.db['capacity']
        voltage_cell = self._compute_voltage(current_cell, self.soc)
        voltage_pack = voltage_cell * self.db['total_cell_series']
        power_elec = voltage_pack * current_pack

        # SOC update
        capacity_drain = current_cell * self.dt / 3600
        self.soc = max(0.0, min(1.0, self.soc - capacity_drain / self.db['capacity']))
        self._update_soh(current_cell)

        # Thermal
        self.air_density_kg_m3 = self._env_float(
            env_state,
            ('rho', 'density_kg_m3'),
            DEFAULT_AIR_DENSITY_KG_M3,
        )
        self.kinematic_viscosity_m2s = self._env_float(
            env_state,
            ('nu', 'kinematic_viscosity_m2s'),
            DEFAULT_KINEMATIC_VISCOSITY_M2S,
        )
        q_heat = self._compute_temperature(
            current_cell,
            voltage_cell,
            temp_env,
            self.kinematic_viscosity_m2s,
            self.air_density_kg_m3,
        )
        self._apply_fault_heat()
        total_q_heat = q_heat + self.fault_heat_w
        self._update_temp_max(current_cell, c_rate)
        self._update_cell_spread(voltage_cell, current_cell=current_cell, c_rate=c_rate)

        # Efficiency
        power = voltage_cell * current_cell
        denominator = power + total_q_heat
        if denominator == 0 or power == 0:
            efficiency = 0.0
        else:
            efficiency = power / denominator

        self._publish_vars(
            current_pack=current_pack,
            propulsion_current_pack=propulsion_current_pack,
            current_cell=current_cell,
            voltage_cell=voltage_cell,
            voltage_pack=voltage_pack,
            power_elec=power_elec,
            c_rate=c_rate,
            q_heat=total_q_heat,
            efficiency=efficiency,
        )

    def apply_fault(self, mode: str = "INTERNAL_SHORT", severity_pct: float = 50.0) -> None:
        """Apply a runtime battery/BMS fault scenario."""
        mode_name = str(mode or "INTERNAL_SHORT").strip().upper()
        severity = self._clamp_float(severity_pct, 0.0, 100.0, 0.0)
        if mode_name in ("OFF", "NONE", "RESET", "") or severity <= 0.0:
            self.reset_fault()
            return
        if mode_name != "INTERNAL_SHORT":
            raise ValueError(f"Unsupported battery fault mode: {mode}")

        self.fault_active = True
        self.fault_mode = mode_name
        self.fault_severity_pct = severity
        self.fault_elapsed_s = 0.0
        self._update_fault_load()
        self._publish_fault_state_to_vars()

    def reset_fault(self) -> None:
        """Clear the runtime battery fault state."""
        self.fault_active = False
        self.fault_mode = "OFF"
        self.fault_severity_pct = 0.0
        self.fault_current_a = 0.0
        self.fault_heat_w = 0.0
        self.fault_elapsed_s = 0.0
        self._publish_fault_state_to_vars()

    def _publish_vars(
        self,
        *,
        current_pack: float,
        propulsion_current_pack: float,
        current_cell: float,
        voltage_cell: float,
        voltage_pack: float,
        power_elec: float,
        c_rate: float,
        q_heat: float,
        efficiency: float,
    ) -> None:
        """Publish instantaneous pack telemetry to the Dynamic blackboard."""
        cell_spread = max(0.0, self.cell_volt_max - self.cell_volt_min)
        overheat_warning = bool(
            self.temp_max >= self._db_float('overheat_warning_temp', 60.0)
        )
        cell_imbalance_warning = bool(
            cell_spread >= self._db_float('cell_imbalance_warning_v', 0.08)
        )
        voltage_sag_warning = bool(
            voltage_cell <= self._db_float('voltage_sag_warning_cell_v', 3.2)
        )
        bms_status = (
            "FAULT"
            if self.fault_active
            else "WARNING"
            if overheat_warning or cell_imbalance_warning or voltage_sag_warning
            else "OK"
        )
        self.vars = {
            'current': current_pack,
            'propulsion_current': propulsion_current_pack,
            'fault_current': self.fault_current_a,
            'fault_heat_w': self.fault_heat_w,
            'current_cell': current_cell,
            'voltage': voltage_pack,
            'voltage_cell': voltage_cell,
            'soc': self.soc,
            'soh': self.soh,
            'temperature': self.temperature,
            'temp_max': self.temp_max,
            'c_rate': c_rate,
            'q_heat': q_heat,
            'power_elec': power_elec,
            'efficiency': efficiency,
            'cell_volt_min': self.cell_volt_min,
            'cell_volt_max': self.cell_volt_max,
            'cell_spread': cell_spread,
            'total_cell_series': self.db['total_cell_series'],
            'effective_total_cell_parallel': self.db['effective_total_cell_parallel'],
            'effective_capacity_ah': self.db['effective_capacity_ah'],
            'fault_active': self.fault_active,
            'fault_mode': self.fault_mode,
            'fault_severity_pct': self.fault_severity_pct,
            'fault_elapsed_s': self.fault_elapsed_s,
            'bms_status': bms_status,
            'overheat_warning': overheat_warning,
            'cell_imbalance_warning': cell_imbalance_warning,
            'voltage_sag_warning': voltage_sag_warning,
            'air_density_kg_m3': self.air_density_kg_m3,
            'kinematic_viscosity_m2s': self.kinematic_viscosity_m2s,
        }

    def _compute_voltage(self, current: float, soc: float) -> float:
        """Compute cell output voltage using Thevenin ECM."""
        c_rate = current / self.db['capacity']

        R_0 = self._get_ohmic_resistance(soc)
        R_Th = self.cell.get_RTh(soc)
        C_Th = self.cell.get_CTh(soc)

        # Calibration at high C-rates
        cal_alpha = self.db.get('cal_alpha', 0.0)
        cal_beta = self.db.get('cal_beta', 0.0)
        cal_gamma = self.db.get('cal_gamma', 0.5)
        cal_delta = self.db.get('cal_delta', 5.0)

        if c_rate > 0.1:
            R_0 = R_0 * (1 - cal_alpha * np.exp(c_rate * cal_beta))
            R_Th = R_Th * (cal_gamma / c_rate)
            C_Th = C_Th * (cal_delta * c_rate)

        v_oc = self.cell.get_ocv(soc)

        # Thevenin transient voltage
        dV_Th = current / C_Th - self.V_Th / (R_Th * C_Th)
        self.V_Th = self.V_Th + dV_Th * self.dt

        return v_oc - self.V_Th - current * R_0

    def _get_ohmic_resistance(self, soc: float) -> float:
        """Return the configured cell resistance, falling back to the ECM table."""
        try:
            configured_resistance = float(self.db.get('resistance'))
        except (TypeError, ValueError):
            configured_resistance = 0.0

        if configured_resistance > 0.0 and np.isfinite(configured_resistance):
            return configured_resistance
        return self.cell.get_R0(soc)

    def _update_soh(self, current_cell: float) -> None:
        """Update a lightweight capacity-health state from throughput."""
        aging_rate = max(0.0, self._db_float('aging_rate_pct_per_ah_cell', 0.00002))
        throughput_ah = abs(float(current_cell)) * self.dt / 3600.0
        self.soh = max(0.0, min(100.0, self.soh - aging_rate * throughput_ah))

    def _update_temp_max(self, current_cell: float, c_rate: float) -> None:
        """Publish a conservative hottest-cell estimate from pack temperature."""
        gradient = self._db_float('temp_cell_gradient_per_c_rate', 0.4)
        ripple = self._db_float('temp_cell_current_gradient', 0.002)
        self.temp_max = self.temperature + abs(c_rate) * gradient + abs(current_cell) * ripple

    def _update_cell_spread(self, voltage_cell: float, current_cell: float, c_rate: float) -> None:
        """Publish min/max cell voltages around the ECM average cell voltage."""
        base_spread = max(0.0, self._db_float('cell_spread_base', 0.012))
        soc_spread = max(0.0, (1.0 - self.soc)) * self._db_float('cell_spread_soc_gain', 0.018)
        load_spread = abs(float(c_rate)) * self._db_float('cell_spread_c_rate_gain', 0.004)
        current_spread = abs(float(current_cell)) * self._db_float('cell_spread_current_gain', 0.0002)
        spread = base_spread + soc_spread + load_spread + current_spread
        half_spread = 0.5 * spread
        self.cell_volt_min = max(0.0, voltage_cell - half_spread)
        self.cell_volt_max = max(self.cell_volt_min, voltage_cell + half_spread)

    def _advance_fault_state(self) -> None:
        if not self.fault_active:
            self.fault_current_a = 0.0
            self.fault_heat_w = 0.0
            return
        self.fault_elapsed_s += max(0.0, self._finite_float(self.dt, 0.0))
        self._update_fault_load()

    def _update_fault_load(self) -> None:
        if not self.fault_active or self.fault_mode != "INTERNAL_SHORT":
            self.fault_current_a = 0.0
            self.fault_heat_w = 0.0
            return
        severity = max(0.0, min(1.0, self.fault_severity_pct / 100.0))
        current_max = max(0.0, self._db_float('fault_internal_short_current_max_a', 240.0))
        heat_max = max(0.0, self._db_float('fault_internal_short_heat_max_w', 6000.0))
        self.fault_current_a = severity * current_max
        self.fault_heat_w = severity * severity * heat_max

    def _apply_fault_heat(self) -> None:
        if self.fault_heat_w <= 0.0:
            return
        thermal_capacitance = max(
            1e-6,
            self._db_float('fault_thermal_capacitance_j_per_c', 5000.0),
        )
        self.temperature += self.fault_heat_w * self.dt / thermal_capacitance

    def _publish_fault_state_to_vars(self) -> None:
        if not isinstance(getattr(self, "vars", None), dict):
            return
        self.vars.update(
            {
                'fault_active': self.fault_active,
                'fault_mode': self.fault_mode,
                'fault_severity_pct': self.fault_severity_pct,
                'fault_current': self.fault_current_a,
                'fault_heat_w': self.fault_heat_w,
                'fault_elapsed_s': self.fault_elapsed_s,
                'bms_status': "FAULT" if self.fault_active else "OK",
            }
        )

    def _db_float(self, key: str, default: float) -> float:
        try:
            value = float(self.db.get(key, default))
        except (TypeError, ValueError):
            value = default
        return value if np.isfinite(value) else default

    def _finite_float(self, value: float, default: float) -> float:
        try:
            number = float(value)
        except (TypeError, ValueError):
            return default
        return number if np.isfinite(number) else default

    def _env_float(
        self,
        env_state: Optional[dict[str, float]],
        keys: tuple[str, ...],
        default: float,
    ) -> float:
        """Return a positive finite float from an optional environment state."""
        if not env_state:
            return default
        for key in keys:
            if key not in env_state:
                continue
            value = self._finite_float(env_state[key], default)
            if value > 0.0:
                return value
        return default

    def _clamp_float(self, value: float, low: float, high: float, default: float) -> float:
        number = self._finite_float(value, default)
        return max(low, min(high, number))

    def _compute_temperature(
        self,
        current: float,
        V_ul: float,
        temperature_env: float,
        kinematic_viscosity: float,
        air_density: float,
    ) -> float:
        """Compute battery cell temperature dynamics."""
        soc = self.soc
        radius = self.db['cell_radius']
        diameter = radius * 2
        height = self.db['cell_height']
        cp = self.db['heat_capacity']
        heat_transfer = self.db['heat_transfer']

        cp_air = 1004

        St = Sd = 1.25 * radius
        Sl = St * np.sqrt(3) / 2
        coolant_flow = 0.1
        Nt = self.db['effective_total_cell_parallel']
        Nl = self.db['total_cell_series']
        surface_area = 2 * np.pi * radius * (radius + height)

        V_oc = self.cell.get_ocv(soc)
        dVoc_dTb = self.cell.get_VocTb(soc)

        q_joule = current * (V_oc - V_ul)
        q_entropy = -current * self.temperature * dVoc_dTb
        q_heat = q_joule + q_entropy

        q_convection = heat_transfer * surface_area * (self.temperature - temperature_env)

        if 2 * Sd < St + diameter:
            V_max = (St / (2 * (St - diameter))) * coolant_flow
        else:
            V_max = (St / (St - diameter)) * coolant_flow

        Re_dmax = V_max * diameter / kinematic_viscosity

        if Re_dmax > 1000:
            C_val = 0.35 * (St / Sl) ** 0.2
            m_val = 0.6
        else:
            C_val = 0.51
            m_val = 0.5

        Pr_air = 0.730
        Pr_batcell = np.polyval(
            [1.1014279687e-13, -6.491057176096544e-11,
             1.469966294072144e-08, -9.314074046864e-07,
             -2.513459077933e-04, 7.3622455143984e-01],
            self.temperature
        )

        Nu = C_val * (Re_dmax ** m_val) * (Pr_air ** 0.36) * ((Pr_air / Pr_batcell) ** 0.25)

        thermal_conductivity_air = np.polyval(
            [-4.29041116848e-17, 1.932927981431e-14, -2.846895245698e-12,
             1.327631509222e-10, -2.224066045322805e-08, 7.535622782765373e-05,
             2.363760504847368e-02],
            temperature_env
        )

        heat_transfer_average = Nu * thermal_conductivity_air / diameter
        fraction_term = np.exp(
            -np.pi * diameter * Nt * Nl * self.db['heat_transfer']
        ) / (air_density * coolant_flow * Nt * St * cp_air)
        T_0 = temperature_env
        T_i = 2 * self.temperature - T_0
        delta_T_LM = (T_0 - T_i) / np.log(fraction_term)

        q_cooling = Nt * Nl * heat_transfer_average * surface_area * delta_T_LM
        q_cooling = np.real(q_cooling)

        q_bat = q_heat - q_cooling - q_convection
        delta_temp = q_bat * self.dt / (m_val * cp)
        self.temperature += delta_temp

        return q_heat
