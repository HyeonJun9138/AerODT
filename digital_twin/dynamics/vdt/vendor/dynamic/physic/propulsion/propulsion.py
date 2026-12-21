"""
Electric Propulsion System (EPS) Orchestrator
==============================================
Main class that wires all EPS components together and provides
built-in simulation logging via the Dynamic vars/log pattern.

Author: LV Thang Nguyen
Date: 2026-03-04
"""

import csv
import math
import os
from typing import Dict, List, Optional
import pandas as pd

from dynamic.physic.propulsion.fuel import FuelSystem
from dynamic.physic.propulsion.pmsm import PMSM
from dynamic.physic.propulsion.propeller import Propeller
from dynamic.physic.propulsion.propeller import SEA_LEVEL_AIR_DENSITY
from dynamic.physic.propulsion.converter import Converter
from dynamic.physic.propulsion.battery import Battery
from dynamic.physic.propulsion.inverter import Inverter
from dynamic.physic.propulsion.controller import Controller
from dynamic.physic.propulsion.bldc import BLDC
from dynamic.physic.propulsion.esc import ESC
from dynamic.physic.propulsion.piston import PistonEngine


class EPS:
    """Electric Propulsion System orchestrator.

    Dynamically wires together components based on the loaded motor type:
    - PMSM mode: Battery → Converter → Inverter → PMSM Motor → Propeller
    - BLDC mode: ESC → BLDC Motor → Propeller (with Euler torque dynamics)

    Provides built-in state logging using the Dynamic Blackboard Pattern.
    """

    def __init__(self) -> None:
        # Components are null-initialized until load_db is called
        self.motor = None
        self.propeller = None
        self.converter = None
        self.battery = None
        self.inverter = None
        self.esc = None
        self.control = None
        self.fuel = None

        self.motor_type: str = 'UNKNOWN'

        # Named component registry for auto-collect logging
        self._components: Dict[str, object] = {}

        self.control_type: str = 'throttle'
        self.timestep: Optional[float] = None
        self.label: Optional[str] = None

        # Built-in logging
        self.vars: Dict[str, float] = {}
        self.channel_vars: Dict[str, float] = {}
        self.log: Dict[str, List[float]] = {}

    def set_timestep(self, timestep: float) -> None:
        """Set the simulation timestep for all active components.

        Args:
            timestep: Time step [s].
        """
        self.timestep = timestep
        if self.motor:
            self.motor.dt = timestep
        if self.esc:
            self.esc.dt = timestep
        if self.battery:
            self.battery.dt = timestep
        if self.control:
            self.control.set_timestep(timestep)
        if self.fuel:
            self.fuel.set_timestep(timestep)

    def load_db(
        self,
        dbpath: str,
        prop_path: str,
        motor_file: str,
        inv_file: str,
        prop_file: str,
    ) -> None:
        """Load databases and dynamically configure the EPS architecture.

        Detects motor type (PMSM or BLDC) from the motor CSV and instantiates
        only the required support components.

        Args:
            dbpath: Path to the component database directory.
            prop_path: Path to the propulsion specific database directory.
            motor_file: Motor name (e.g. 'KDE5215').
            inv_file: Inverter/ESC name (e.g. 'FLAME80A').
            prop_file: Propeller name (e.g. 'XOAR15x7j').
        """
            
        # 1. Peek at motor CSV to detect architecture
        motor_csv_path = f'{prop_path}/motor_{motor_file}.csv'
        try:
            with open(motor_csv_path, 'r', encoding='utf-8-sig') as f:
                reader = csv.reader(f)
                for row in reader:
                    if len(row) >= 2 and row[0].strip() == 'motor_type':
                        self.motor_type = row[1].strip().upper()
                        break
        except FileNotFoundError:
            raise FileNotFoundError(f"Could not find motor configuration at {motor_csv_path}")

        # 2. Build component tree based on motor_type
        if self.motor_type == 'PMSM':
            self.motor      = PMSM()
            self.battery    = Battery()
            self.converter  = Converter()
            self.inverter   = Inverter()
            self.propeller  = Propeller()
            self.control    = Controller()

            self._components = {
                'motor': self.motor,
                'battery': self.battery,
                'converter': self.converter,
                'inverter': self.inverter,
                'propeller': self.propeller,
                'control': self.control
            }

            self.converter.load_db(f'{dbpath}/3_propulsion_converter.csv')
            self.inverter.load_db(f'{prop_path}/inverter_{inv_file}.csv')
            self.battery.load_db(f'{dbpath}/3_propulsion_battery.csv')

        elif self.motor_type == 'BLDC':
            self.motor      = BLDC()
            self.esc        = ESC()
            self.propeller  = Propeller()
            self.control    = Controller()

            self._components = {
                'motor': self.motor,
                'esc': self.esc,
                'propeller': self.propeller,
                'control': self.control
            }

            self.esc.load_db(f'{prop_path}/inverter_{inv_file}.csv')

        elif self.motor_type == 'PISTON':
            self.motor      = PistonEngine()
            self.propeller  = Propeller()
            self.control    = Controller()
            self.fuel       = None

            self._components = {
                'motor': self.motor,
                'propeller': self.propeller,
                'control': self.control
            }

            tanks_path = f'{dbpath}/3_propulsion_tanks.csv'
            if os.path.exists(tanks_path):
                self.fuel = FuelSystem()
                self.fuel.load_db(tanks_path)
                self._components['fuel'] = self.fuel

        else:
            raise ValueError(
                f"Unsupported motor_type: '{self.motor_type}' "
                f"found in {motor_csv_path}"
            )

        # Common components
        self.motor.load_db(motor_csv_path)
        
        propeller_csv_path = f'{prop_path}/propeller_{prop_file}.csv'
        self.propeller.load_db(propeller_csv_path)
        
        table_ct_path = f'{prop_path}/table_CT.csv'
        table_cp_path = f'{prop_path}/table_CP.csv'
        self.propeller.load_tables(table_ct_path, table_cp_path)

    def initialize(self, initial_state: Optional[Dict[str, float]] = None) -> None:
        """Initialize all active EPS component states.
        
        Args:
            initial_state: Optional dict with keys like 'rpm', 'I_q', etc.
        """
        if initial_state is None:
            initial_state = {}

        if self.battery:
            self.battery.initialize()
        if self.converter:
            self.converter.current = initial_state.get('converter_current', 0.0)
        if self.esc and hasattr(self.esc, 'initialize'):
            self.esc.initialize()
            
        if self.motor:
            if self.motor_type == 'PISTON':
                self.motor.initialize(initial_state)
            else:
                if hasattr(self.motor, 'initialize'):
                    self.motor.initialize()
                # Handle RPM -> Omega conversion for initialization convenience
                init_rpm = initial_state.get('rpm', 0.0)
                init_omega = init_rpm * (2.0 * 3.141592653589793 / 60.0)

                if hasattr(self.motor, 'omega'): self.motor.omega = init_omega
                if hasattr(self.motor, 'rpm'): self.motor.rpm = init_rpm
                if hasattr(self.motor, 'theta_m'):
                    self.motor.theta_m = initial_state.get('theta_m', 0.0)
                if hasattr(self.motor, 'I_q'): self.motor.I_q = initial_state.get('I_q', 0.0)
                if hasattr(self.motor, 'I_m'): self.motor.I_m = initial_state.get('I_m', 0.0)

        if self.fuel:
            self.fuel.initialize(initial_state.get('fuel_contents_kg'))

        self.run_control(throttle=0, rpm=None, pitch=0)
        if self.motor_type != 'PISTON':
            self.run()

    def run_control(self, throttle: Optional[float] = None,
                    rpm: Optional[float] = None,
                    pitch: Optional[float] = None,
                    mixture: Optional[float] = None,
                    magnetos: Optional[int] = None) -> None:
        """Dispatch control commands.

        Args:
            throttle: Direct throttle command [0..1].
            rpm: RPM setpoint for PID control. If None, uses throttle mode.
            pitch: Blade pitch angle [deg]. Defaults to 0.
        """
        if rpm is None:
            self.control_type = 'throttle'
            self.control.rpm = 0.0
            self.control.throttle = throttle if throttle is not None else 0.0
        else:
            self.control_type = 'rpm'
            self.control.run_rpm_control(rpm_cmd=rpm,
                                        rpm_measured=self.motor.vars.get('rpm', 0.0))

        self.control.pitch = pitch if pitch is not None else 0.0
        self.control.mixture = mixture if mixture is not None else 1.0
        self.control.magnetos = magnetos if magnetos is not None else 3
        self.control.update_vars()

    def run_pmsm_from_bus(
        self,
        V_bus: float,
        inflow: float = 0.0,
        pitch: float = 10.0,
        rho: float = SEA_LEVEL_AIR_DENSITY,
        bemf_pole_factor: Optional[float] = None,
        cap_voltage: bool = True,
    ) -> None:
        """Run one PMSM channel from an external shared DC bus.

        This Phase 14.3.1 seam is for standalone KP2A propulsion validation.
        It intentionally bypasses rotor-local battery/converter state so a
        caller can advance one aircraft-level battery from summed channel
        current.

        Args:
            V_bus: Shared aircraft bus voltage [V].
            inflow: Local propeller inflow speed [m/s].
            pitch: Blade pitch angle [deg].
            rho: Ambient air density [kg/m^3].
            bemf_pole_factor: Optional back-EMF multiplier for VFDS parity
                studies. ``None`` preserves Dynamic's current PMSM convention.
            cap_voltage: If true, cap bus voltage to inverter nominal voltage
                and motor maximum voltage before applying throttle.
        """
        if self.motor_type != 'PMSM':
            raise RuntimeError(
                f"run_pmsm_from_bus() requires PMSM motor_type, got {self.motor_type!r}"
            )

        def finite_float(value, default: float = 0.0) -> float:
            try:
                result = float(value)
            except (TypeError, ValueError):
                return default
            return result if math.isfinite(result) else default

        def positive_db(component, key: str) -> Optional[float]:
            value = finite_float(getattr(component, 'db', {}).get(key), 0.0)
            return value if value > 0.0 else None

        bus_voltage = max(0.0, finite_float(V_bus, 0.0))
        inflow = finite_float(inflow, 0.0)
        pitch = finite_float(pitch, 10.0)
        rho = max(0.0, finite_float(rho, SEA_LEVEL_AIR_DENSITY))
        if rho <= 0.0:
            rho = SEA_LEVEL_AIR_DENSITY
        raw_throttle = finite_float(getattr(self.control, 'throttle', 0.0), 0.0)
        throttle = min(max(raw_throttle, 0.0), 1.0)
        limit_throttle_clip = throttle != raw_throttle

        drive_voltage = bus_voltage
        if cap_voltage:
            caps = [bus_voltage]
            for component, key in (
                (self.inverter, 'voltage_nominal'),
                (self.motor, 'voltage_max'),
            ):
                value = positive_db(component, key)
                if value is not None:
                    caps.append(value)
            drive_voltage = min(caps)
        limit_voltage_cap = cap_voltage and drive_voltage < bus_voltage

        self.control.pitch = pitch
        self.control.throttle = throttle
        self.control.update_vars()

        self.inverter.run(
            throttle,
            V_dc=drive_voltage,
            current=self.motor.I_q,
        )

        current_limits = [
            value for value in (
                positive_db(self.motor, 'current_peak'),
                positive_db(self.inverter, 'current_max'),
            )
            if value is not None
        ]
        current_limit = min(current_limits) if current_limits else None

        self.motor.run_motor(
            V_inp=self.inverter.vars.get('V_out', 0.0),
            bemf_pole_factor=bemf_pole_factor,
            current_limit=current_limit,
        )

        gear_ratio = max(finite_float(self.propeller.db.get('gear_ratio', 1.0), 1.0), 1e-9)
        gear_efficiency = max(finite_float(self.motor.db.get('gear_efficiency', 1.0), 1.0), 1e-9)
        motor_rpm_for_prop = finite_float(self.motor.vars.get('rpm', 0.0), 0.0)
        propeller_rpm = motor_rpm_for_prop / gear_ratio
        self.propeller.run(
            rpm=propeller_rpm,
            pitch=pitch,
            inflow=inflow,
            rho=rho,
        )

        Q_load = self.propeller.vars.get('Torque', 0.0) / (
            gear_ratio * gear_efficiency
        )
        self.motor.run_mechanical_dynamic(
            Q_load=Q_load,
            Ixx_prop=self.propeller.db['ixx'],
            gear_ratio=gear_ratio,
        )

        motor_power = finite_float(self.motor.vars.get('P_elec', 0.0), 0.0)
        drive_loss = finite_float(self.inverter.vars.get('P_loss_total', 0.0), 0.0)
        if bus_voltage <= 1e-6 or drive_voltage <= 1e-6:
            dc_power = 0.0
            dc_current = 0.0
        else:
            dc_power = max(0.0, motor_power + drive_loss)
            dc_current = dc_power / max(bus_voltage, 1e-6)

        motor_rpm = finite_float(self.motor.vars.get('rpm', 0.0), 0.0)
        motor_rpm_max = positive_db(self.motor, 'rpm_max') or 0.0
        prop_rpm_max = positive_db(self.propeller, 'max_rpm') or 0.0
        inverter_current_max = positive_db(self.inverter, 'current_max') or 0.0
        motor_vars = getattr(self.motor, 'vars', {}) or {}
        motor_iq = finite_float(motor_vars.get('I_q', 0.0), 0.0)
        motor_torque = finite_float(motor_vars.get('Q_motor', 0.0), 0.0)

        self.channel_vars = {
            'shared_bus_voltage': bus_voltage,
            'drive_voltage': drive_voltage,
            'throttle': throttle,
            'throttle_raw': raw_throttle,
            'dc_current': dc_current,
            'dc_power': dc_power,
            'drive_loss_power': max(0.0, drive_loss),
            'motor_elec_power': max(0.0, motor_power),
            'current_limit': current_limit if current_limit is not None else 0.0,
            'inverter_current_max': inverter_current_max,
            'motor_iq': motor_iq,
            'motor_torque': motor_torque,
            'motor_rpm': motor_rpm,
            'motor_rpm_for_prop': motor_rpm_for_prop,
            'prop_rpm': propeller_rpm,
            'prop_pitch': pitch,
            'q_load': Q_load,
            'gear_ratio': gear_ratio,
            'gear_efficiency': gear_efficiency,
            'prop_inertia_raw': finite_float(motor_vars.get('Ixx_prop_raw', 0.0), 0.0),
            'prop_inertia_reflected': finite_float(motor_vars.get('Ixx_prop_reflected', 0.0), 0.0),
            'system_inertia': finite_float(motor_vars.get('Ixx_system', 0.0), 0.0),
            'limit_voltage_cap': bool(limit_voltage_cap),
            'limit_throttle_clip': bool(limit_throttle_clip),
            'limit_inverter_current_max': bool(
                inverter_current_max > 0.0
                and bool(motor_vars.get('limit_current_command', False))
                and current_limit == inverter_current_max
            ),
            'limit_motor_current_peak': bool(motor_vars.get('limit_current_peak', False)),
            'warn_motor_current_cont': bool(motor_vars.get('limit_current_cont', False)),
            'limit_motor_power_peak': bool(motor_vars.get('limit_power_peak', False)),
            'warn_motor_power_cont': bool(motor_vars.get('limit_power_cont', False)),
            'limit_motor_torque_peak': bool(motor_vars.get('limit_torque_peak', False)),
            'warn_motor_torque_cont': bool(motor_vars.get('limit_torque_cont', False)),
            'limit_motor_rpm_max': bool(motor_rpm_max > 0.0 and motor_rpm > motor_rpm_max),
            'limit_prop_rpm_max': bool(prop_rpm_max > 0.0 and propeller_rpm > prop_rpm_max),
        }
        self.vars.update(self.channel_vars)

    def run(self, inflow: float = 0.0, motor_model: str = 'ECM', **kwargs) -> None:
        """Run the active EPS simulation chain for one timestep.

        Args:
            inflow: Freestream inflow velocity [m/s].
            motor_model: Solver mode for BLDC ('ECM' or 'DC'). Ignored for PMSM.
            V_dc: Optional BLDC ESC bus voltage supplied by a shared aircraft battery.
        """
        V_dc = kwargs.get('V_dc')
        rho = kwargs.get('rho', SEA_LEVEL_AIR_DENSITY)
        if self.motor_type == 'PMSM':
            # PMSM Execution Chain: Battery → Converter → Inverter → PMSM → Propeller
            self.battery.run(self.converter.current)
            Vmax_motor = self.motor.db['voltage_max']

            self.converter.run(self.battery.vars.get('voltage', 0.0),
                               V_out=Vmax_motor,
                               current=self.motor.I_q)

            self.inverter.run(self.control.throttle,
                              V_dc=self.converter.vars.get('V_out', 0.0),
                              current=self.motor.I_q)

            self.motor.run_motor(V_inp=self.inverter.vars.get('V_out', 0.0))

            propeller_rpm = self.motor.vars.get('rpm', 0.0) / self.propeller.db['gear_ratio']
            self.propeller.run(rpm=propeller_rpm,
                               pitch=self.control.pitch,
                               inflow=inflow,
                               rho=rho)

            Q_load = self.propeller.vars.get('Torque', 0.0) / (
                self.propeller.db['gear_ratio'] * self.motor.db['gear_efficiency']
            )
            self.motor.run_mechanical_dynamic(
                Q_load=Q_load,
                Ixx_prop=self.propeller.db['ixx'],
                gear_ratio=self.propeller.db['gear_ratio'],
            )

        elif self.motor_type == 'BLDC':
            # BLDC Execution Chain: ESC → BLDC → Propeller
            self.esc.run(self.control.throttle, V_dc=V_dc)
            V_out = self.esc.vars['V_out']

            if motor_model == 'ECM':
                self.motor.run(V_dc=V_out)
            elif motor_model == 'DC':
                self.motor.run_s(V_inp=V_out)
            else:
                raise ValueError(f"Invalid motor_model '{motor_model}'. Use 'ECM' or 'DC'.")

            self.esc.I_input = self.motor.I_m
            self.propeller.run(rpm=self.motor.rpm, inflow=inflow, rho=rho)

            motor_torque = self.motor.vars.get('Torque', 0.0)
            prop_torque = self.propeller.vars.get('Torque', 0.0)
            inertia = self.propeller.db.get('ixx', 1e-4)

            excess_torque = motor_torque - prop_torque
            dw_dt = excess_torque / inertia
            self.motor.omega += dw_dt * self.timestep
            if self.motor.omega < 0.0:
                self.motor.omega = 0.0
            self.motor.rpm = self.motor.omega * 60.0 / (2.0 * 3.141592653589793)

        elif self.motor_type == 'PISTON':
            # Piston Execution Chain: PistonEngine -> Propeller
            # Note: For piston, we use the throttle/mixture controls
            # P_amb, T_amb, rho should ideally come from environmental state.
            # For now, we assume sea-level ISA for standalone runs if not provided.
            fuel_available = True
            if self.fuel:
                fuel_available = self.fuel.has_fuel(
                    kwargs.get('engine_id', 'engine1')
                )

            self.motor.run_control(
                throttle=self.control.throttle,
                mixture=self.control.mixture,
                magnetos=self.control.magnetos,
                fuel_available=fuel_available,
                starved=not fuel_available
            )
            
            self.motor.run(
                P_amb=kwargs.get('P_amb', 101325.0),
                T_amb=kwargs.get('T_amb', 288.15),
                rho=rho,
                inflow=inflow
            )

            if self.fuel:
                self.fuel.drain_for_engine(
                    engine_id=kwargs.get('engine_id', 'engine1'),
                    m_dot_fuel_kg_s=self.motor.vars.get('m_dot_fuel', 0.0),
                    dt=self.timestep if self.timestep else self.motor.dt
                )
            
            self.propeller.run(
                rpm=self.motor.rpm,
                inflow=inflow,
                pitch=self.control.pitch,
                rho=rho,
            )
            
            q_load = self.propeller.vars.get('Torque', 0.0)
            self.motor.integrate_rpm(
                Q_load=q_load,
                Ixx_prop=self.propeller.db.get('ixx', 0.1)
            )

    # ---- Built-in Auto-Collecting Logging (Dynamic Pattern) ----

    def logging(self, time: float) -> None:
        """Auto-collect all component vars and append to the log.

        Args:
            time: Current simulation time [s].
        """
        self.vars = {'time': time}

        # Auto-collect from all registered components
        for name, component in self._components.items():
            for key, val in component.vars.items():
                self.vars[f'{name}_{key}'] = val

        for key, val in self.channel_vars.items():
            self.vars[f'eps_{key}'] = val

        # Smart-append to log (Dynamic auto-discovery pattern)
        n_steps = len(self.log.get('time', []))
        for key, val in self.vars.items():
            if key not in self.log:
                self.log[key] = [0.0] * n_steps
            self.log[key].append(val)

    def export_csv(self, filename: str) -> None:
        """Export logged data to CSV.

        Args:
            filename: Output CSV file path.
        """
        pd.DataFrame(self.log).to_csv(filename, index=False)
        print(f"\nSimulation data exported to {filename}")
