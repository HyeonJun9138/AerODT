"""
This module defines the aircraft class.
Author: LV Thang Nguyen
Email: nguyenlevietthang@gmail.com
Date: 2026-02-05
"""
import os
from pathlib import Path
import pandas as pd
import numpy as np
from dynamic.physic.aerodynamic import Aerodynamic
from dynamic.physic.propulsion.battery import Battery
from dynamic.physic.propulsion.harness import PowerHarness
from dynamic.physic.propulsion.propulsion import EPS as Propulsion
from dynamic.physic.gear import LandingGear


class Aircraft:
    """Main aircraft class that aggregates database, aerodynamics, propulsion, states, and controls."""
    
    # Environment constants (simplified)
    RHO = 1.225       # Air density [kg/m^3]
    GRAVITY = 9.80665 # Gravitational acceleration [m/s^2]
    REQUIRED_DATABASE_FILES = (
        "1_configuration.csv",
        "1_geometry.csv",
        "2_weight.csv",
        "3_propulsion_rotors.csv",
        "6_landing_gear.csv",
        os.path.join("aero", "aero_clean.csv"),
        os.path.join("aero", "aero_control.csv"),
        os.path.join("aero", "aero_dynamic.csv"),
    )
    
    def __init__(self):
        self.aircraft_id = "unloaded"
        self.db_path = ""
        self.on_database_loaded = None
        self.initial_battery_soc = 1.0
        self._reset_loaded_state()

    def _reset_loaded_state(self) -> None:
        """Reset database-backed state before loading a new aircraft."""
        self.db = {'config': {}, 'weight': {}, 'geometry': {}}
        self.aero = Aerodynamic()
        self.rotors = {}
        self.battery_bus = None
        self.battery_bus_mode = None
        self.power_harness = PowerHarness()
        self.gears: list = []  # List of LandingGear contact points

    def _validate_database_path(self, db_path: Path) -> None:
        """Validate the minimum Dynamic aircraft database files required at runtime."""
        if not db_path.exists():
            raise FileNotFoundError(f"Aircraft database directory does not exist: {db_path}")
        if not db_path.is_dir():
            raise NotADirectoryError(f"Aircraft database path is not a directory: {db_path}")

        missing = [
            relative
            for relative in self.REQUIRED_DATABASE_FILES
            if not (db_path / relative).exists()
        ]
        if missing:
            missing_lines = "\n".join(f"  - {db_path / relative}" for relative in missing)
            raise FileNotFoundError(
                "Aircraft database is missing required Dynamic runtime files:\n"
                f"{missing_lines}"
            )

    def load_database(self, db_path, aircraft_id: str | None = None):
        """Load an aircraft database from a Dynamic ``db/<aircraft_id>`` directory."""
        db_root = Path(db_path).expanduser()
        self._validate_database_path(db_root)
        db_root = db_root.resolve()

        self._reset_loaded_state()
        self.aircraft_id = str(aircraft_id or db_root.name)
        self.db_path = str(db_root)

        # 1. Load aircraft parameters from CSV (Mapping v23 structure to v22 keys for FDM3DOF)
        db_path = str(db_root)
        
        # Parse 1_configuration.csv
        config_path = os.path.join(db_path, "1_configuration.csv")
        if os.path.exists(config_path):
            df_config = pd.read_csv(config_path)
            for _, row in df_config.iterrows():
                param = row['parameter']
                val = row['value']
                # Map to old names
                if param == 'wingarea': self.db['config']['wing_area'] = val
                elif param == 'wingspan': self.db['config']['wingspan'] = val
                elif param == 'chord': self.db['config']['chord'] = val
                else: self.db['config'][param] = val
                
        # Parse 2_weight.csv
        weight_path = os.path.join(db_path, "2_weight.csv")
        if os.path.exists(weight_path):
            df_weight = pd.read_csv(weight_path)
            for _, row in df_weight.iterrows():
                param = row['parameter']
                val = row['value']
                # Map to old names
                if param == 'mtow': self.db['weight']['mass'] = val
                elif param == 'iyy': self.db['weight']['I_yy'] = val
                elif param == 'ixx': self.db['weight']['I_xx'] = val
                elif param == 'izz': self.db['weight']['I_zz'] = val
                elif param == 'ixz': self.db['weight']['I_xz'] = val
                else: self.db['weight'][param] = val
                
        # Parse 1_geometry.csv (for completeness, though aerodynamic loads it separately)
        geom_path = os.path.join(db_path, "1_geometry.csv")
        if os.path.exists(geom_path):
            df_geom = pd.read_csv(geom_path)
            for _, row in df_geom.iterrows():
                el = row['element']
                self.db['geometry'][f'{el}_x'] = row['x']
                self.db['geometry'][f'{el}_y'] = row['y']
                self.db['geometry'][f'{el}_z'] = row['z']
            
        # 2. Load aerodynamic data (new API without config argument)
        self.aero.load_database(db_path)
        
        # 3. Load multi-rotor propulsion configurations
        prop_path = os.path.join(db_path, "prop")
        rotors_path = os.path.join(db_path, "3_propulsion_rotors.csv")
        if os.path.exists(rotors_path):
            df_rotors = pd.read_csv(rotors_path)
            for _, row in df_rotors.iterrows():
                r_id = row['element']
                eps = Propulsion()
                eps.load_db(
                    dbpath=db_path, 
                    prop_path=prop_path, 
                    motor_file=row['motor'], 
                    inv_file=row['inverter'], 
                    prop_file=row['propeller']
                )
                direction_val = str(row['direction']).strip().lower()
                if direction_val == 'cw':
                    direction = 1.0
                elif direction_val == 'ccw':
                    direction = -1.0
                else:
                    try:
                        direction = float(direction_val)
                    except ValueError:
                        direction = 1.0 # Default fallback
                
                self.rotors[r_id] = {
                    'eps': eps,
                    'direction': direction,
                    'x': float(row['x']),
                    'y': float(row['y']),
                    'z': float(row['z']),
                    'pitch': float(row['pitch']),
                    'roll': float(row['roll']),
                    'yaw': float(row['yaw']),
                    'throttle_actuator': str(row.get('throttle_actuator', f'throttle{r_id[-1]}')).strip(),
                    'is_tiltable': str(row.get('is_tiltable', 'False')).strip().lower() in ['true', '1', 't', 'yes'],
                    'tilt_actuator': str(row.get('tilt_actuator', 'none')).strip(),
                    'mc_pitch': float(row.get('mc_pitch', row['pitch'])),
                    'fw_pitch': float(row.get('fw_pitch', row['pitch'])),
                    'mc_active': str(row.get('mc_active', 'True')).strip().lower() in ['true', '1', 't', 'yes'],
                    'fw_active': str(row.get('fw_active', 'False')).strip().lower() in ['true', '1', 't', 'yes']
                }

        self._load_shared_battery_bus(db_path)

        # 4. Load landing gear contact points
        self.gears = []
        gear_path = os.path.join(db_path, "6_landing_gear.csv")
        if os.path.exists(gear_path):
            df_gear = pd.read_csv(gear_path)

            # CG location in structural frame (X-aft, Z-up) from geometry db
            cg_x = self.db['geometry'].get('cg_x', 0.0)
            cg_y = self.db['geometry'].get('cg_y', 0.0)
            cg_z = self.db['geometry'].get('cg_z', 0.0)

            for _, row in df_gear.iterrows():
                # Structural -> Body frame conversion (relative to CG):
                #   Body X+ = forward  = -(struct X-aft)   -> r_x = -(x_struct - x_cg)
                #   Body Y+ = right    = struct Y+          -> r_y =  (y_struct - y_cg)
                #   Body Z+ = down     = -(struct Z-up)     -> r_z = -(z_struct - z_cg)
                r_body = [
                    -(float(row['x']) - cg_x),
                     (float(row['y']) - cg_y),
                    -(float(row['z']) - cg_z),
                ]
                gear = LandingGear(
                    name=str(row['name']),
                    r_body=r_body,
                    k_spring=float(row['spring_coeff']),
                    b_compress=float(row['damping_coeff']),
                    b_rebound=float(row['damping_coeff_rebound']),
                    mu_static=float(row['static_friction']),
                    mu_dynamic=float(row['dynamic_friction']),
                )
                self.gears.append(gear)

        if callable(self.on_database_loaded):
            self.on_database_loaded()

    def set_timestep(self, dt: float):
        """Set the simulation timestep for all propulsion units."""
        for r_data in self.rotors.values():
            r_data['eps'].set_timestep(dt)
        if self.battery_bus is not None:
            self.battery_bus.dt = float(dt)
        if self.power_harness is not None:
            self.power_harness.dt = float(dt)

    def _load_shared_battery_bus(self, db_path: str) -> None:
        """Load one aircraft-level battery for homogeneous electric rotors."""
        self.battery_bus = None
        self.battery_bus_mode = None

        motor_types = {
            getattr(r_data['eps'], 'motor_type', '').upper()
            for r_data in self.rotors.values()
            if getattr(r_data['eps'], 'motor_type', '')
        }
        if not motor_types:
            return
        if len(motor_types) > 1:
            raise ValueError(
                "Mixed electric rotor motor types are not supported for a shared "
                f"aircraft battery bus: {sorted(motor_types)}"
            )

        bus_mode = next(iter(motor_types))
        if bus_mode not in {'BLDC', 'PMSM'}:
            return

        battery_path = os.path.join(db_path, "3_propulsion_battery.csv")
        if not os.path.exists(battery_path):
            return

        self.battery_bus = Battery()
        self.battery_bus.load_db(battery_path)
        self.battery_bus_mode = bus_mode

    def set_initial_battery_soc(self, soc: float) -> None:
        """Set runtime initial SOC for the shared aircraft battery bus."""
        try:
            soc_value = float(soc)
        except (TypeError, ValueError):
            soc_value = 1.0
        if not np.isfinite(soc_value):
            soc_value = 1.0
        self.initial_battery_soc = max(0.0, min(1.0, soc_value))

    def initialize_battery_bus(self, initial_soc: float | None = None) -> None:
        """Reset the shared aircraft battery state, if present."""
        if self.battery_bus is not None:
            soc = self.initial_battery_soc if initial_soc is None else initial_soc
            self.battery_bus.initialize(soc)
        if self.power_harness is not None:
            self.power_harness.initialize()

    def get_battery_vars(self) -> dict:
        """Return a copy of shared battery telemetry for the FDM blackboard."""
        if self.battery_bus is None:
            return {}
        if not getattr(self.battery_bus, 'vars', None):
            self.battery_bus.initialize(self.initial_battery_soc)
        return dict(self.battery_bus.vars)

    def get_battery_bus_voltage(self) -> float | None:
        """Return the latest shared battery bus voltage, if available."""
        if self.battery_bus is None:
            return None
        if not getattr(self.battery_bus, 'vars', None):
            self.battery_bus.initialize(self.initial_battery_soc)
        try:
            voltage = float(self.battery_bus.vars.get('voltage', 0.0))
        except (TypeError, ValueError):
            return None
        return max(0.0, voltage) if np.isfinite(voltage) else None

    def get_power_vars(self) -> dict:
        """Return shared electrical harness and converter telemetry."""
        if self.power_harness is None:
            return {}
        harness_vars = dict(getattr(self.power_harness, 'vars', {}) or {})
        harness_vars['wiring_cable_temp'] = harness_vars.get('cable_temp', 25.0)
        harness_vars['wiring_current_load'] = harness_vars.get('current_load', 0.0)
        harness_vars['wiring_voltage_drop'] = harness_vars.get('voltage_drop', 0.0)
        harness_vars['wiring_load_voltage'] = harness_vars.get('load_voltage', 0.0)
        esc_converter = self._get_esc_converter_vars()
        if esc_converter:
            harness_vars['converter'] = esc_converter
        return harness_vars

    def _get_esc_converter_vars(self) -> dict:
        """Aggregate BLDC ESC telemetry into the VSM converter group."""
        temps = []
        efficiencies = []
        output_voltages = []
        input_voltages = []
        output_current = 0.0
        loss_power = 0.0

        for r_data in self.rotors.values():
            esc = getattr(r_data.get('eps'), 'esc', None)
            esc_vars = getattr(esc, 'vars', {}) or {}
            if not esc_vars:
                continue
            for source, target in (
                ('temperature', temps),
                ('efficiency', efficiencies),
                ('V_out', output_voltages),
                ('V_bus', input_voltages),
            ):
                try:
                    value = float(esc_vars.get(source, 0.0))
                except (TypeError, ValueError):
                    value = 0.0
                if np.isfinite(value):
                    target.append(value)
            try:
                output_current += max(0.0, float(esc_vars.get('I_limited', esc_vars.get('I_input', 0.0))))
                loss_power += max(0.0, float(esc_vars.get('P_loss_total', 0.0)))
            except (TypeError, ValueError):
                continue

        if not input_voltages and not output_voltages and output_current <= 0.0:
            return {}
        efficiency_values = [
            value * 100.0 if value <= 1.0 else value
            for value in efficiencies
        ]
        return {
            'temp': max(temps) if temps else 25.0,
            'input_voltage': sum(input_voltages) / len(input_voltages) if input_voltages else 0.0,
            'output_voltage': sum(output_voltages) / len(output_voltages) if output_voltages else 0.0,
            'output_current': output_current,
            'efficiency': sum(efficiency_values) / len(efficiency_values) if efficiency_values else 0.0,
            'loss_power': loss_power,
        }

    def _estimate_bldc_bus_current(self, eps: Propulsion, bus_voltage: float | None) -> float:
        """Estimate shared-bus current from BLDC motor electrical power."""
        if bus_voltage is None or bus_voltage <= 1e-6:
            return 0.0
        motor_vars = getattr(eps.motor, 'vars', {}) or {}
        try:
            voltage_in = float(motor_vars.get('V_inp', 0.0))
            current_motor = float(motor_vars.get('I_m', 0.0))
        except (TypeError, ValueError):
            return 0.0
        power_w = max(0.0, voltage_in * current_motor)
        return power_w / bus_voltage

    def _get_pmsm_bus_current(self, eps: Propulsion) -> float:
        """Return PMSM shared-bus current reported by the EPS channel."""
        try:
            current = float(getattr(eps, 'channel_vars', {}).get('dc_current', 0.0))
        except (TypeError, ValueError):
            return 0.0
        return max(0.0, current) if np.isfinite(current) else 0.0

    def _get_rotor_value(self, value, r_id: str, index: int, default: float = 0.0) -> float:
        """Resolve scalar/list/dict per-rotor inputs to one finite float."""
        if isinstance(value, dict):
            resolved = value.get(r_id, default)
        elif isinstance(value, (list, tuple, np.ndarray)):
            resolved = value[index] if index < len(value) else default
        else:
            resolved = value
        try:
            resolved = float(resolved)
        except (TypeError, ValueError):
            resolved = default
        return resolved if np.isfinite(resolved) else default

    def _resolve_env_state(self, env_state: dict | None) -> dict[str, float]:
        """Resolve optional FDM ambient state into EPS-friendly fields."""
        env_state = env_state or {}

        def finite_from(keys: tuple[str, ...], default: float) -> float:
            for key in keys:
                if key not in env_state:
                    continue
                try:
                    value = float(env_state[key])
                except (TypeError, ValueError):
                    continue
                if np.isfinite(value):
                    return value
            return default

        return {
            'rho': finite_from(('rho', 'density_kg_m3'), self.RHO),
            'P_amb': finite_from(('P_amb', 'pressure_pa'), 101325.0),
            'T_amb': finite_from(('T_amb', 'temperature_k'), 288.15),
            'a': finite_from(('a', 'speed_of_sound_ms'), 340.294),
            'mu': finite_from(('mu', 'dynamic_viscosity_pas'), 1.789e-5),
            'nu': finite_from(('nu', 'kinematic_viscosity_m2s'), 1.460e-5),
            'density_altitude_m': finite_from(('density_altitude_m',), 0.0),
        }

    def _get_propeller_blade_pitch(self, eps: Propulsion, rotor_state: dict) -> float:
        """Resolve fixed blade pitch for propeller lookup in aircraft runtime."""
        for key in ('blade_pitch', 'prop_pitch'):
            if key in rotor_state:
                try:
                    pitch = float(rotor_state[key])
                except (TypeError, ValueError):
                    pitch = 0.0
                return pitch if np.isfinite(pitch) else 0.0

        prop_db = getattr(getattr(eps, 'propeller', None), 'db', {}) or {}
        for key in ('pitch_default', 'default_pitch'):
            if key in prop_db:
                try:
                    pitch = float(prop_db[key])
                except (TypeError, ValueError):
                    pitch = 0.0
                return pitch if np.isfinite(pitch) else 0.0

        try:
            min_pitch = float(prop_db.get('min_pitch', 0.0))
            max_pitch = float(prop_db.get('max_pitch', min_pitch))
        except (TypeError, ValueError):
            return 0.0
        if np.isfinite(min_pitch) and np.isfinite(max_pitch):
            return 0.5 * (min_pitch + max_pitch)
        return 0.0

    def _get_bldc_esc_bus_voltage(
        self,
        eps: Propulsion,
        battery_bus_voltage: float | None,
    ) -> float | None:
        """Return the BLDC ESC bus voltage used by the propulsion model.

        The kp2b_v23 MC controller and allocation parameters were tuned against
        the ESC nominal bus. A full 7S pack can sit above that voltage, so cap
        the supplied bus at nominal while still allowing low battery voltage to
        reduce available motor voltage.
        """
        if battery_bus_voltage is None:
            return None
        esc = getattr(eps, 'esc', None)
        nominal_voltage = None
        if esc is not None:
            try:
                nominal_voltage = float(esc.db.get('voltage_nominal'))
            except (TypeError, ValueError):
                nominal_voltage = None
        if nominal_voltage is not None and nominal_voltage > 0.0 and np.isfinite(nominal_voltage):
            return min(battery_bus_voltage, nominal_voltage)
        return battery_bus_voltage

    def adjust_cg_to_ideal(self):
        """
        Manually shifts the aircraft CG to the geometric center of the rotors
        and updates landing gear offsets to maintain consistent ground physics.
        """
        # 1. Get current CG (structural frame)
        old_cg = np.array([
            self.db['geometry'].get('cg_x', 0.0),
            self.db['geometry'].get('cg_y', 0.0),
            self.db['geometry'].get('cg_z', 0.0)
        ])
        
        # 2. Calculate ideal CG (average of rotor positions)
        rotors = self.rotors
        xs = [r['x'] for r in rotors.values()]
        ys = [r['y'] for r in rotors.values()]
        zs = [r['z'] for r in rotors.values()]
        
        if not xs:
            print("[CG ADJ] Warning: No rotors found. Skipping CG adjustment.")
            return

        new_cg = np.array([
            sum(xs) / len(xs),
            sum(ys) / len(ys),
            sum(zs) / len(zs)
        ])
        
        # 3. Calculate structural shift
        d_cg = new_cg - old_cg
        
        # 4. Update Aircraft Database
        self.db['geometry']['cg_x'] = new_cg[0]
        self.db['geometry']['cg_y'] = new_cg[1]
        self.db['geometry']['cg_z'] = new_cg[2]
        
        # 5. Shift Landing Gear Body Offsets
        # Body X: forward, Body Y: right, Body Z: down
        # Structural Shift: d_cg_x (aft), d_cg_y (right), d_cg_z (up)
        # Gear Shift Req (Body): d_cg_x (fwd), -d_cg_y (left), d_cg_z (down)
        dr_body = np.array([d_cg[0], -d_cg[1], d_cg[2]])
        
        for gear in self.gears:
            gear.r_body += dr_body
            
        print(f"[CG ADJ] Shifted CG from {old_cg} to {new_cg} (Ideal Rotor Center)")
        print(f"[CG ADJ] Corrected {len(self.gears)} landing gears by body shift {dr_body}")

    def get_propulsion_forces(
        self,
        inflow: float | dict,
        throttle: float = 0.0,
        rotor_states: dict = None,
        aux_current: float | None = None,
        env_state: dict | None = None,
    ):
        """
        Runs all EPS instances and aggregates the total propulsive forces and moments.
        Args:
            inflow: scalar or dict of inflows per rotor
            throttle: scalar or dict/list of throttles per rotor
            rotor_states: optional dict of rotor overrides, e.g. {'rotor1': {'pitch': 90.0}}
            env_state: optional ambient state with rho, P_amb, and T_amb fields.
        Returns:
            F_prop: [Fx, Fy, Fz]
            M_prop: [L, M, N]
        """
        F_prop = np.zeros(3)
        M_prop = np.zeros(3)
        rotor_states = rotor_states or {}
        eps_env = self._resolve_env_state(env_state)
        
        # Get CG location
        cg_x = self.db['geometry'].get('cg_x', 0.0)
        cg_y = self.db['geometry'].get('cg_y', 0.0)
        cg_z = self.db['geometry'].get('cg_z', 0.0)
        cg_pos = np.array([cg_x, cg_y, cg_z])
        
        battery_bus_voltage = self.get_battery_bus_voltage()
        propulsion_bus_voltage = battery_bus_voltage
        if (
            battery_bus_voltage is not None
            and self.battery_bus_mode == 'BLDC'
            and self.power_harness is not None
        ):
            propulsion_bus_voltage = self.power_harness.compute_load_voltage(battery_bus_voltage)
        total_shared_bus_current = 0.0

        for i, (r_id, r_data) in enumerate(self.rotors.items()):
            eps = r_data['eps']
            
            # Extract individual throttle (support dict, list, or scalar)
            r_throttle = self._get_rotor_value(throttle, r_id, i, 0.0)
            r_inflow = self._get_rotor_value(inflow, r_id, i, 0.0)
                
            # Run the EPS iteration
            r_state = rotor_states.get(r_id, {})
            failed = bool(r_state.get('failed', False))
            if failed:
                r_throttle = 0.0
            eps.run_control(throttle=r_throttle)
            motor_type = getattr(eps, 'motor_type', '').upper()
            if motor_type == 'BLDC' and propulsion_bus_voltage is not None:
                esc_bus_voltage = self._get_bldc_esc_bus_voltage(eps, propulsion_bus_voltage)
                eps.run(
                    inflow=r_inflow,
                    motor_model='ECM',
                    V_dc=esc_bus_voltage,
                    **eps_env,
                )
                total_shared_bus_current += self._estimate_bldc_bus_current(eps, battery_bus_voltage)
            elif (
                motor_type == 'PMSM'
                and self.battery_bus_mode == 'PMSM'
                and battery_bus_voltage is not None
            ):
                blade_pitch = self._get_propeller_blade_pitch(eps, r_state)
                eps.run_pmsm_from_bus(
                    V_bus=battery_bus_voltage,
                    inflow=r_inflow,
                    pitch=blade_pitch,
                    rho=eps_env['rho'],
                    bemf_pole_factor=1.0,
                    cap_voltage=True,
                )
                total_shared_bus_current += self._get_pmsm_bus_current(eps)
            else:
                eps.run(inflow=r_inflow, motor_model='ECM', **eps_env)

            if failed:
                self._zero_failed_eps_state(eps)
            
            T_i = eps.propeller.vars.get('Thrust', 0.0)
            Q_i = eps.propeller.vars.get('Torque', 0.0)
            sigma_i = r_data['direction']
            
            # Use dynamic overrides if available
            pitch_deg = r_state.get('pitch', r_data['pitch'])
            roll_deg  = r_state.get('roll',  r_data['roll'])
            yaw_deg   = r_state.get('yaw',   r_data['yaw'])
            
            pitch_rad = np.radians(pitch_deg)
            roll_rad  = np.radians(roll_deg)
            yaw_rad   = np.radians(yaw_deg)
            
            # Rotation from rotor frame (+X thrust) to body frame
            cx, cy, cz = np.cos(roll_rad), np.cos(pitch_rad), np.cos(yaw_rad)
            sx, sy, sz = np.sin(roll_rad), np.sin(pitch_rad), np.sin(yaw_rad)
            
            # Thrust originally along X-axis: [1, 0, 0] in rotor frame
            n_i = np.array([
                cy * cz,
                cy * sz,
                -sy
            ])
            
            F_i = T_i * n_i
            F_prop += F_i
            

            # Moment arm relative to CG in Body Frame
            # Reference: Structural X-aft, Y-starboard, Z-up
            # Body Frame: X-forward, Y-starboard, Z-down
            dx_struct = r_data['x'] - cg_x
            dy_struct = r_data['y'] - cg_y
            dz_struct = r_data['z'] - cg_z
            
            r_cg = np.array([
                -dx_struct,
                 dy_struct,
                -dz_struct
            ])
            
            M_i = np.cross(r_cg, F_i) + sigma_i * Q_i * n_i
            M_prop += M_i

        if self.battery_bus is not None:
            bus_current = total_shared_bus_current
            if (
                self.power_harness is not None
                and battery_bus_voltage is not None
                and self.battery_bus_mode == 'BLDC'
            ):
                if aux_current is None:
                    harness_aux_current = None
                else:
                    base_aux = self.power_harness.db.get('aux_current', 0.0)
                    try:
                        harness_aux_current = max(0.0, float(base_aux)) + max(0.0, float(aux_current))
                    except (TypeError, ValueError):
                        harness_aux_current = None
                self.power_harness.run(
                    source_voltage=battery_bus_voltage,
                    current_load=total_shared_bus_current,
                    aux_current=harness_aux_current,
                    dt=getattr(self.power_harness, 'dt', None),
                )
                bus_current = self.power_harness.current_load
            self.battery_bus.run(bus_current, env_state=eps_env)

        return F_prop, M_prop

    def _zero_failed_eps_state(self, eps: Propulsion) -> None:
        """Force a failed propulsion channel to publish zero thrust and torque."""
        motor = getattr(eps, 'motor', None)
        if motor is not None:
            for attr in ('omega', 'rpm', 'I_m', 'I_q'):
                if hasattr(motor, attr):
                    setattr(motor, attr, 0.0)
            motor_vars = getattr(motor, 'vars', None)
            if isinstance(motor_vars, dict):
                for key in (
                    'rpm',
                    'omega',
                    'I_m',
                    'I_q',
                    'Torque',
                    'Q_motor',
                    'P_elec',
                    'P_mech',
                ):
                    if key in motor_vars:
                        motor_vars[key] = 0.0
                motor_vars['failed'] = True
        propeller = getattr(eps, 'propeller', None)
        if propeller is not None:
            propeller.vars.update(
                {
                    'rpm': 0.0,
                    'rps': 0.0,
                    'omega': 0.0,
                    'Thrust': 0.0,
                    'Torque': 0.0,
                    'Power': 0.0,
                    'failed': True,
                }
            )
        eps.vars.update(
            {
                'rpm': 0.0,
                'motor_rpm': 0.0,
                'propeller_rpm': 0.0,
                'Thrust': 0.0,
                'Torque': 0.0,
                'Power': 0.0,
                'failed': True,
            }
        )

