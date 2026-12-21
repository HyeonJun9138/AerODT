"""
6-DOF Flight Dynamics Model
===========================
Implements rigid-body dynamics, environment, aerodynamics, and propulsion.

Author: LV Thang Nguyen
Date: 2026-03-06
"""
import math

import numpy as np
import pandas as pd

from dynamic.physic.aircraft import Aircraft
from dynamic.physic.earth_frames import EarthFrameTracker
from dynamic.physic.environment import SEA_LEVEL_DENSITY_KG_M3
from dynamic.physic.environment import SEA_LEVEL_PRESSURE_PA
from dynamic.physic.environment import SEA_LEVEL_TEMPERATURE_K
from dynamic.physic.environment import STANDARD_GRAVITY_MPS2
from dynamic.physic.environment import StandardAtmosphere
from dynamic.physic.environment import steady_wind_from_azimuth


_WIND_IC_KEYS = {"wind_n", "wind_e", "wind_d"}


class FDM6DOF:
    """6-DOF Flight Dynamics Engine."""
    
    def __init__(self, dt: float = 0.004):
        self.dt = float(dt)
        self.aircraft = Aircraft()
        
        # Default Initial Conditions (ICs)
        self._ic = {
            'u': 0.0, 'v': 0.0, 'w': 0.0,
            'p': 0.0, 'q': 0.0, 'r': 0.0,
            'phi': 0.0, 'theta': 0.0, 'psi': 0.0,
            'x': 0.0, 'y': 0.0, 'z': 0.0,
            'lat_deg': 0.0, 'lon_deg': 0.0, 'alt_m': 0.0
        }
        
        # 12-State vector (Body translations, Body rotations, Euler attitude, NED position)
        self.states = {
            'u': 0.0, 'v': 0.0, 'w': 0.0,     # Body velocities [m/s]
            'p': 0.0, 'q': 0.0, 'r': 0.0,     # Body angular rates [rad/s]
            'phi': 0.0, 'theta': 0.0, 'psi': 0.0, # Euler angles [rad]
            'x': 0.0, 'y': 0.0, 'z': 0.0      # NED Position [m]
        }

        # Blackboard: Stores the instantaneous value in a nested structure
        self.vars = {
            'time': 0.0,
            'aborted': 0.0,
            'aircraft': self._get_aircraft_metadata(),
            'state': {**self.states},
            'kine': {
                'du': 0.0, 'dv': 0.0, 'dw': 0.0, 'dp': 0.0, 'dq': 0.0, 'dr': 0.0,
                'p_deg': 0.0, 'q_deg': 0.0, 'r_deg': 0.0, 'vn': 0.0, 've': 0.0, 'vd': 0.0
            },
            'force': {
                'Fx': 0.0, 'Fy': 0.0, 'Fz': 0.0,
                'Fx_aero': 0.0, 'Fy_aero': 0.0, 'Fz_aero': 0.0,
                'Fx_prop': 0.0, 'Fy_prop': 0.0, 'Fz_prop': 0.0
            },
            'moment': {
                'L': 0.0, 'M': 0.0, 'N': 0.0,
                'L_aero': 0.0, 'M_aero': 0.0, 'N_aero': 0.0,
                'L_prop': 0.0, 'M_prop': 0.0, 'N_prop': 0.0
            },
            'aero': {
                'V': 0.0, 'Va': 0.0, 'Vg': 0.0, 'course_deg': 0.0, 'alpha_deg': 0.0, 'beta_deg': 0.0
            },
            'prop': {
                'thrust': 0.0
            },
            'act': {
                'lrv': 0.0, 'rrv': 0.0, 'ail': 0.0,
                'throttle1': 0.0, 'throttle2': 0.0, 'throttle3': 0.0, 'throttle4': 0.0,
                'tilt_L': 0.0, 'tilt_R': 0.0
            },
            'env': {
                'altitude': 0.0, 'climb_rate': 0.0, 'wind_n': 0.0, 'wind_e': 0.0,
                'wind_d': 0.0, 'density_kg_m3': SEA_LEVEL_DENSITY_KG_M3,
                'pressure_pa': SEA_LEVEL_PRESSURE_PA,
                'temperature_k': SEA_LEVEL_TEMPERATURE_K,
                'gravity_mps2': STANDARD_GRAVITY_MPS2,
                'speed_of_sound_ms': 0.0,
                'dynamic_viscosity_pas': 0.0,
                'kinematic_viscosity_m2s': 0.0,
                'density_altitude_m': 0.0,
                'isa_offset_k': 0.0,
            },
            'battery': {},
            'power': {},
            'systems': {},
            'failures': {
                'failed_rotors': '',
                'failed_rotor_count': 0,
                'rotor_failure_active': False,
            },
            'gear': {'wow': False, 'Fz_grnd': 0.0},
            'control': {},
        }
        self.aircraft.on_database_loaded = self.publish_aircraft_metadata
        
        # Environmental conditions
        self.wind = np.zeros(3)  # Wind vector in NED frame [Wn, We, Wd]
        self._wind_from_azimuth_deg = 0.0
        self._wind_speed_ms = 0.0
        self._z_terrain = 0.0   # Terrain altitude in NED (positive-down) [m]
        self.environment_model = StandardAtmosphere()
        self.failed_rotors: set[str] = set()
        
        # Earth-frame model configuration
        self._earth_model_mode = 'flat_ned'
        self._earth_origin = {'lat_deg': 0.0, 'lon_deg': 0.0, 'alt_m': 0.0}
        self._earth_tracker = None
        
        # Time-history log (arrays)
        self.log = {}
        self.time = 0.0
        
        # Temporary storage for propulsive forces (computed once per tick, not per RK4 sub-step)
        self._F_prop = np.zeros(3)
        self._M_prop = np.zeros(3)
        
        # Latest raw actuator commands (9-channel)
        self._controls = {
            'throttle1': 0.0, 
            'throttle2': 0.0, 
            'throttle3': 0.0, 
            'throttle4': 0.0,
            'lrv': 0.0, 
            'rrv': 0.0, 
            'ail': 0.0,
            'tilt_L': 0.0,
            'tilt_R': 0.0
        }
        
        # Logging Frequency Control
        self.log_dt = 0.05  # Log interval [s]. 0.0 = every simulation step.
        self._next_log_time = 0.0

        self._last_tilt_for_power = {
            'tilt_L': 0.0,
            'tilt_R': 0.0,
        }

    def _get_aircraft_metadata(self) -> dict:
        """Return metadata for the currently loaded aircraft database."""
        return {
            'id': getattr(self.aircraft, 'aircraft_id', 'unloaded'),
            'db_path': getattr(self.aircraft, 'db_path', ''),
        }

    def publish_aircraft_metadata(self) -> None:
        """Publish active aircraft metadata to the FDM blackboard."""
        self.vars['aircraft'] = self._get_aircraft_metadata()

    def set_earth_model(
        self,
        mode: str = 'flat_ned',
        lat_deg: float = 0.0,
        lon_deg: float = 0.0,
        alt_m: float = 0.0,
    ):
        """
        Configure Earth-frame kinematics behavior.

        Args:
            mode: 'flat_ned' or 'wgs84_kinematics'.
            lat_deg: Reference latitude [deg] for WGS84 mode.
            lon_deg: Reference longitude [deg] for WGS84 mode.
            alt_m: Reference altitude [m] for WGS84 mode.
        """
        valid_modes = {'flat_ned', 'wgs84_kinematics'}
        if mode not in valid_modes:
            raise ValueError(f"Invalid earth model mode: {mode}. Expected one of {valid_modes}.")

        self._earth_model_mode = mode
        self._earth_origin = {
            'lat_deg': float(lat_deg),
            'lon_deg': float(lon_deg),
            'alt_m': float(alt_m),
        }

        if mode == 'wgs84_kinematics':
            self._earth_tracker = EarthFrameTracker(
                ref_lat_deg=self._earth_origin['lat_deg'],
                ref_lon_deg=self._earth_origin['lon_deg'],
                ref_alt_m=self._earth_origin['alt_m'],
            )
            p_ned = np.array(
                [self.states['x'], self.states['y'], self.states['z']],
                dtype=float
            )
            self._earth_tracker.set_from_ned(p_ned)
        else:
            self._earth_tracker = None

        self._publish_earth_telemetry()

    def set_environment_model(self, environment_model=None):
        """
        Configure the runtime atmosphere/gravity model.

        Args:
            environment_model: Object exposing ``state_at(altitude_m, lat_deg)``.
                ``None`` resets to the standard ISA/WGS84 model.
        """
        self.environment_model = environment_model or StandardAtmosphere()
        self._publish_environment_telemetry()

    def set_steady_wind(
        self,
        speed_ms: float,
        from_azimuth_deg: float,
        wind_down_ms: float = 0.0,
    ) -> None:
        """Set steady wind using aviation wind-from azimuth convention."""
        wind = steady_wind_from_azimuth(
            speed_ms,
            from_azimuth_deg,
            wind_down_ms,
        )
        self.wind = np.array(
            [wind.wind_n_ms, wind.wind_e_ms, wind.wind_d_ms],
            dtype=float,
        )
        self._sync_wind_metadata_from_vector()
        self._publish_wind_telemetry()

    def set_failed_rotors(self, rotor_ids: list[str] | tuple[str, ...] | set[str] | None) -> None:
        """Declare rotors that are physically failed for plant-level OEI tests."""
        available = set(self.aircraft.rotors.keys())
        requested = {str(rotor_id) for rotor_id in (rotor_ids or [])}
        unknown = requested - available
        if unknown:
            raise ValueError(f"Unknown rotor failure ids: {sorted(unknown)}")
        self.failed_rotors = requested
        self._publish_failure_telemetry()

    def set_controls(self, controls: dict):
        """
        Receive and store raw actuator commands.
        Expected keys: throttle1..4, lrv, rrv, ail, tilt_L, tilt_R.
        Optional propeller pitch actuator keys: prop_pitch1..4 or
        blade_pitch1..4 [deg]. Scalar prop_pitch/blade_pitch is accepted as
        a shared fallback for sandbox validation runs.
        """
        self._controls.update(controls)

    def _get_rotor_blade_pitch_command(self, r_id: str, r_data: dict) -> float | None:
        """Return optional blade-pitch actuator command for one rotor."""
        suffix = r_id.replace("rotor", "")
        candidates = [
            r_data.get("prop_pitch_actuator", f"prop_pitch{suffix}"),
            f"blade_pitch{suffix}",
            f"prop_pitch{suffix}",
            "blade_pitch",
            "prop_pitch",
        ]
        for key in candidates:
            if key not in self._controls:
                continue
            value = self._controls.get(key)
            if value is None:
                continue
            try:
                pitch = float(value)
            except (TypeError, ValueError):
                continue
            if np.isfinite(pitch):
                return pitch
        return None

    def _apply_prop_pitch_controls(self, rotor_states: dict) -> dict:
        """Attach optional per-rotor propeller pitch actuator commands."""
        for r_id, r_data in self.aircraft.rotors.items():
            blade_pitch = self._get_rotor_blade_pitch_command(r_id, r_data)
            if blade_pitch is not None:
                rotor_states.setdefault(r_id, {})["blade_pitch"] = blade_pitch
        return rotor_states


    def initialize(self, initial_state: dict):
        """
        Initialize the simulation with initial conditions.
        
        Args:
            initial_state: Dictionary with keys from states
        """
        # Store for future resets
        for key in _WIND_IC_KEYS:
            self._ic.pop(key, None)
        self._ic.update(
            {
                key: value
                for key, value in initial_state.items()
                if key not in _WIND_IC_KEYS
            }
        )

        for var in self.states:
            self.states[var] = self._ic.get(var, 0.0)
        
        # Reset Blackboard completely to clear stale variables (force, moment, kine, etc.)
        self.vars = {
            'time': 0.0,
            'aborted': 0.0,
            'aircraft': self._get_aircraft_metadata(),
            'state': {**self.states},
            'kine': {
                'du': 0.0, 'dv': 0.0, 'dw': 0.0, 'dp': 0.0, 'dq': 0.0, 'dr': 0.0,
                'p_deg': 0.0, 'q_deg': 0.0, 'r_deg': 0.0, 'vn': 0.0, 've': 0.0, 'vd': 0.0
            },
            'force': {
                'Fx': 0.0, 'Fy': 0.0, 'Fz': 0.0,
                'Fx_aero': 0.0, 'Fy_aero': 0.0, 'Fz_aero': 0.0,
                'Fx_prop': 0.0, 'Fy_prop': 0.0, 'Fz_prop': 0.0
            },
            'moment': {
                'L': 0.0, 'M': 0.0, 'N': 0.0,
                'L_aero': 0.0, 'M_aero': 0.0, 'N_aero': 0.0,
                'L_prop': 0.0, 'M_prop': 0.0, 'N_prop': 0.0
            },
            'aero': {
                'V': 0.0, 'Va': 0.0, 'Vg': 0.0, 'course_deg': 0.0, 'alpha_deg': 0.0, 'beta_deg': 0.0
            },
            'prop': {
                'thrust': 0.0
            },
            'act': {
                'lrv': 0.0, 'rrv': 0.0, 'ail': 0.0,
                'throttle1': 0.0, 'throttle2': 0.0, 'throttle3': 0.0, 'throttle4': 0.0,
                'tilt_L': 0.0, 'tilt_R': 0.0
            },
            'env': {
                'altitude': 0.0, 'climb_rate': 0.0, 'wind_n': 0.0, 'wind_e': 0.0,
                'wind_d': 0.0, 'density_kg_m3': SEA_LEVEL_DENSITY_KG_M3,
                'pressure_pa': SEA_LEVEL_PRESSURE_PA,
                'temperature_k': SEA_LEVEL_TEMPERATURE_K,
                'gravity_mps2': STANDARD_GRAVITY_MPS2,
                'speed_of_sound_ms': 0.0,
                'dynamic_viscosity_pas': 0.0,
                'kinematic_viscosity_m2s': 0.0,
                'density_altitude_m': 0.0,
                'isa_offset_k': 0.0,
            },
            'battery': {},
            'power': {},
            'systems': {},
            'failures': {
                'failed_rotors': '',
                'failed_rotor_count': 0,
                'rotor_failure_active': False,
            },
            'gear': {'wow': False, 'Fz_grnd': 0.0},
            'control': {}
        }
        
        # Reset controls to idle and clear optional propeller pitch overrides.
        for key in list(self._controls):
            if key.startswith("blade_pitch") or key.startswith("prop_pitch"):
                self._controls.pop(key, None)
            else:
                self._controls[key] = 0.0
            
        self.time = 0.0
        
        # Wind is API-only in Phase 15.2 and resets to the zero baseline.
        self.wind = np.zeros(3)
        self._sync_wind_metadata_from_vector()
        
        # Earth-frame tracker initialization
        # Auto-detect geographic ICs: if lat/lon exist in IC, default to WGS84 mode
        if 'lat_deg' in self._ic and 'lon_deg' in self._ic:
            self._earth_model_mode = 'wgs84_kinematics'

        if self._earth_model_mode == 'wgs84_kinematics':
            lat_deg = float(self._ic.get('lat_deg', self._earth_origin['lat_deg']))
            lon_deg = float(self._ic.get('lon_deg', self._earth_origin['lon_deg']))
            alt_m = float(self._ic.get('alt_m', self._earth_origin['alt_m']))
            self._earth_origin = {
                'lat_deg': lat_deg,
                'lon_deg': lon_deg,
                'alt_m': alt_m,
            }
            self._earth_tracker = EarthFrameTracker(
                ref_lat_deg=lat_deg,
                ref_lon_deg=lon_deg,
                ref_alt_m=alt_m,
            )
            p_ned = np.array(
                [self.states['x'], self.states['y'], self.states['z']],
                dtype=float
            )
            self._earth_tracker.set_from_ned(p_ned)
        else:
            self._earth_tracker = None

        self._publish_derived_telemetry()
        self._publish_failure_telemetry()
        self._publish_system_health_telemetry()
        self._last_tilt_for_power = {
            'tilt_L': self._controls.get('tilt_L', 0.0),
            'tilt_R': self._controls.get('tilt_R', 0.0),
        }

        # Initialize multi-rotor propulsion array
        self._F_prop = np.zeros(3)
        self._M_prop = np.zeros(3)
        self.aircraft.set_timestep(self.dt)
        for r_id, r_data in self.aircraft.rotors.items():
            # Slice ICs for this specific rotor (e.g., rotor1_rpm -> rpm)
            rotor_ic = {}
            prefix = f"{r_id}_"
            for k, v in self._ic.items():
                if k.startswith(prefix):
                    rotor_ic[k.replace(prefix, "")] = v
            
            r_data['eps'].set_timestep(self.dt)
            r_data['eps'].initialize(initial_state=rotor_ic)
        self.aircraft.initialize_battery_bus()
        self.vars['battery'] = self.aircraft.get_battery_vars()
        self.vars['power'] = self.aircraft.get_power_vars()
        
        # Completely reset log
        self.log = {}
        
        self._next_log_time = 0.0
        # Log initial state
        self.logging()
        if self.log_dt > 0:
            self._next_log_time = self.log_dt

    def reset(self):
        """Reset simulation to the last set initial conditions."""
        self.initialize(self._ic)

    def set_initial_battery_soc(self, soc: float, reinitialize: bool = False) -> None:
        """Set the runtime initial battery SOC fraction for later resets."""
        self.aircraft.set_initial_battery_soc(soc)
        if reinitialize:
            self.aircraft.initialize_battery_bus()
            self.vars['battery'] = self.aircraft.get_battery_vars()

    def load_ic_from_file(self, filepath: str):
        """Loads initial conditions from a CSV file and updates self._ic."""
        try:
            df = pd.read_csv(filepath)
            # Standard Dynamic IC format: parameter, value, unit, description
            for _, row in df.iterrows():
                param = str(row['parameter']).strip()
                val = float(row['value'])
                
                # Convert degrees to radians for attitude
                if param in ['phi', 'theta', 'psi']:
                    val = math.radians(val)
                # Convert degrees/s to radians/s for rates
                elif param in ['p', 'q', 'r']:
                    val = math.radians(val)
                    
                self._ic[param] = val
            print(f"Loaded Initial Conditions from {filepath}")
        except FileNotFoundError:
            print(f"Warning: Initial condition file {filepath} not found. Using defaults.")
        except Exception as e:
            print(f"Error loading IC file: {e}")

    def _environment_altitude_m(self, z_m: float | None = None) -> float:
        """Return geodetic/pressure altitude for atmosphere lookup."""
        z_value = self.states.get('z', 0.0) if z_m is None else z_m
        if self._earth_model_mode == 'wgs84_kinematics':
            return float(self._earth_origin.get('alt_m', 0.0)) - float(z_value)
        return -float(z_value)

    def _environment_latitude_deg(self) -> float:
        """Return latitude for gravity lookup."""
        if self._earth_model_mode == 'wgs84_kinematics':
            return float(self._earth_origin.get('lat_deg', 0.0))
        return 0.0

    def _get_environment_state(self, z_m: float | None = None):
        """Return current atmosphere/gravity state."""
        altitude_m = self._environment_altitude_m(z_m)
        lat_deg = self._environment_latitude_deg()
        return self.environment_model.state_at(altitude_m, lat_deg=lat_deg)

    def _publish_environment_telemetry(self) -> None:
        """Publish atmosphere and gravity fields into env blackboard namespace."""
        env = self._get_environment_state()
        self.vars['env']['density_kg_m3'] = env.density_kg_m3
        self.vars['env']['pressure_pa'] = env.pressure_pa
        self.vars['env']['temperature_k'] = env.temperature_k
        self.vars['env']['gravity_mps2'] = env.gravity_mps2
        self.vars['env']['speed_of_sound_ms'] = env.speed_of_sound_ms
        self.vars['env']['dynamic_viscosity_pas'] = env.dynamic_viscosity_pas
        self.vars['env']['kinematic_viscosity_m2s'] = env.kinematic_viscosity_m2s
        self.vars['env']['density_altitude_m'] = env.density_altitude_m
        self.vars['env']['isa_offset_k'] = env.isa_offset_k
        self._publish_wind_telemetry()

    def _sync_wind_metadata_from_vector(self) -> None:
        """Resolve speed and wind-from azimuth from the current NED wind vector."""
        wind_n = float(self.wind[0])
        wind_e = float(self.wind[1])
        speed = math.sqrt(wind_n * wind_n + wind_e * wind_e)
        self._wind_speed_ms = speed
        if speed > 1e-9:
            self._wind_from_azimuth_deg = math.degrees(
                math.atan2(-wind_e, -wind_n)
            ) % 360.0
        else:
            self._wind_from_azimuth_deg = 0.0

    def _publish_wind_telemetry(self) -> None:
        """Publish steady-wind fields in the environment namespace."""
        self.vars.setdefault('env', {})
        self.vars['env']['wind_n'] = float(self.wind[0])
        self.vars['env']['wind_e'] = float(self.wind[1])
        self.vars['env']['wind_d'] = float(self.wind[2])
        self.vars['env']['wind_n_ms'] = float(self.wind[0])
        self.vars['env']['wind_e_ms'] = float(self.wind[1])
        self.vars['env']['wind_d_ms'] = float(self.wind[2])
        self.vars['env']['wind_speed_ms'] = float(self._wind_speed_ms)
        self.vars['env']['wind_speed_kts'] = float(self._wind_speed_ms) / 0.514444
        self.vars['env']['wind_from_azimuth_deg'] = float(self._wind_from_azimuth_deg)

    def _publish_failure_telemetry(self) -> None:
        """Publish plant-level rotor failure state."""
        failed = sorted(self.failed_rotors)
        self.vars.setdefault('failures', {})
        self.vars['failures']['failed_rotors'] = ",".join(failed)
        self.vars['failures']['failed_rotor_count'] = len(failed)
        self.vars['failures']['rotor_failure_active'] = bool(failed)
        for r_id in self.aircraft.rotors.keys():
            self.vars['failures'][f'{r_id}_failed'] = r_id in self.failed_rotors

    def _publish_earth_telemetry(self):
        """
        Publish Earth-frame telemetry fields into env blackboard namespace.
        """
        if self._earth_tracker is not None:
            earth = self._earth_tracker.as_dict_deg()
            self.vars['env']['lat_deg'] = earth['lat_deg']
            self.vars['env']['lon_deg'] = earth['lon_deg']
            self.vars['env']['alt_m'] = earth['alt_m']
            self.vars['env']['ecef_x'] = earth['ecef_x']
            self.vars['env']['ecef_y'] = earth['ecef_y']
            self.vars['env']['ecef_z'] = earth['ecef_z']
        else:
            self.vars['env']['lat_deg'] = float('nan')
            self.vars['env']['lon_deg'] = float('nan')
            self.vars['env']['alt_m'] = float('nan')
            self.vars['env']['ecef_x'] = float('nan')
            self.vars['env']['ecef_y'] = float('nan')
            self.vars['env']['ecef_z'] = float('nan')

        self.vars['env']['earth_model'] = self._earth_model_mode

    def _get_rotation_matrix(self, phi: float, theta: float, psi: float) -> np.ndarray:
        """
        Returns the 3x3 Body-to-NED rotation matrix (R_NB).
        """
        # Precompute trig
        c_phi, s_phi = math.cos(phi), math.sin(phi)
        c_th,  s_th  = math.cos(theta), math.sin(theta)
        c_psi, s_psi = math.cos(psi), math.sin(psi)
        
        R_NB = np.array([
            [c_psi * c_th,  -s_psi * c_phi + c_psi * s_th * s_phi,  s_psi * s_phi + c_psi * s_th * c_phi],
            [s_psi * c_th,   c_psi * c_phi + s_psi * s_th * s_phi, -c_psi * s_phi + s_psi * s_th * c_phi],
            [-s_th,          c_th * s_phi,                          c_th * c_phi]
        ])
        return R_NB

    def _air_relative_body_velocity(
        self,
        v_body: np.ndarray,
        phi: float,
        theta: float,
        psi: float,
    ) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
        """Return air-relative body velocity, wind body vector, and R_NB."""
        R_NB = self._get_rotation_matrix(phi, theta, psi)
        wind_body = R_NB.T @ self.wind
        v_air_body = v_body - wind_body
        return v_air_body, wind_body, R_NB

    def _rotor_inflow_map(
        self,
        v_air_body: np.ndarray,
        rotor_states: dict,
    ) -> dict[str, float]:
        """Resolve positive freestream speed along each rotor thrust axis."""
        inflows: dict[str, float] = {}
        for r_id, r_data in self.aircraft.rotors.items():
            r_state = rotor_states.get(r_id, {}) if rotor_states else {}
            pitch_deg = r_state.get('pitch', r_data['pitch'])
            yaw_deg = r_state.get('yaw', r_data['yaw'])
            pitch_rad = np.radians(float(pitch_deg))
            yaw_rad = np.radians(float(yaw_deg))
            n_i = np.array([
                np.cos(pitch_rad) * np.cos(yaw_rad),
                np.cos(pitch_rad) * np.sin(yaw_rad),
                -np.sin(pitch_rad),
            ])
            inflows[r_id] = max(0.0, float(np.dot(v_air_body, n_i)))
        return inflows

    def run_dynamic(self, time: float, state: list) -> list:
        """
        Compute the 12 state derivatives (ODEs) for a single integration step.
        """
        # 1. Unpack state vector
        u, v, w, p, q, r, phi, theta, psi, x, y, z = state
        
        V_b = np.array([u, v, w])
        omega_b = np.array([p, q, r])
        
        # Get aircraft properties
        mass = self.aircraft.db['weight']['mass']
        Ixx = self.aircraft.db['weight'].get('I_xx', 0.0)
        Iyy = self.aircraft.db['weight'].get('I_yy', 0.0)
        Izz = self.aircraft.db['weight'].get('I_zz', 0.0)
        Ixz = self.aircraft.db['weight'].get('I_xz', 0.0)
        env_state = self._get_environment_state(z)
        rho = env_state.density_kg_m3
        g = env_state.gravity_mps2
        
        # 2. Rotation Matrices
        vel_air, wind_body, R_NB = self._air_relative_body_velocity(
            V_b, phi, theta, psi
        )
        R_BN = R_NB.T
        
        # 4. Aerodynamics
        # Extract direct aerodynamic actuator surfaces
        lrv = self._controls.get('lrv', 0.0)
        rrv = self._controls.get('rrv', 0.0)
        ail = self._controls.get('ail', 0.0)
        
        aero_controls = {
            'lrv': lrv, 
            'rrv': rrv,
            'ail': ail
        }
        
        f_aero, m_aero = self.aircraft.aero.get_forces_and_moments(vel_air, omega_b, rho, aero_controls)
        
        # 5. Propulsion (Uses self._F_prop, self._M_prop pre-computed in run())
        F_prop = self._F_prop
        M_prop = self._M_prop
        
        # 6. Gravity (NED to Body)
        F_grav_N = np.array([0.0, 0.0, mass * g])
        F_grav_B = R_BN @ F_grav_N
        
        # 7. Ground Reaction Forces
        P_cg_ned = np.array([x, y, z])
        F_grnd_B, M_grnd_B, wow = self._compute_ground_reactions(
            V_b, omega_b, R_NB, R_BN, P_cg_ned
        )
        self.vars['gear']['wow'] = wow
        self.vars['gear']['Fz_grnd'] = F_grnd_B[2]

        # 8. Total Force and Moment (Vectorized)
        F_total = f_aero + F_prop + F_grav_B + F_grnd_B
        M_total = m_aero + M_prop + M_grnd_B
        
        L, M, N = M_total[0], M_total[1], M_total[2]
        
        # 8. Translational ODEs (Coriolis Coupling: dV = F/m - w x V)
        dV = (F_total / mass) - np.cross(omega_b, V_b)
        du, dv, dw = dV[0], dV[1], dV[2]
        
        # 9. Rotational ODEs (Inertial Coupling)
        # Assuming symmetric aircraft (Ixy = Iyz = 0), but Ixz != 0
        I_star = (Ixx * Izz) - (Ixz ** 2)
        
        # Prevent div-by-zero if database is missing inertia
        if I_star == 0: I_star = 1e-6
        if Iyy == 0: Iyy = 1e-6
        
        dp = (Izz * L + Ixz * N - (Izz * (Izz - Iyy) + Ixz**2) * q * r + Ixz * (Ixx - Iyy + Izz) * p * q) / I_star
        dq = (M + (Izz - Ixx) * p * r - Ixz * (p**2 - r**2)) / Iyy
        dr = (Ixz * L + Ixx * N + (Ixx * (Ixx - Iyy) + Ixz**2) * p * q - Ixz * (Ixx - Iyy + Izz) * q * r) / I_star
        
        # 10. Kinematic Equations (Euler Rates)
        # Protect against Gimbal Lock near theta = +/- 90 deg
        cos_theta = math.cos(theta)
        if abs(cos_theta) < 1e-4:
            cos_theta = 1e-4 * np.sign(cos_theta)
            
        dphi   = p + (q * math.sin(phi) + r * math.cos(phi)) * math.tan(theta)
        dtheta = q * math.cos(phi) - r * math.sin(phi)
        dpsi   = (q * math.sin(phi) + r * math.cos(phi)) / cos_theta
        
        # 11. Flight Path Equations (Earth Frame Velocity)
        dPos = R_NB @ V_b
        dx, dy, dz = dPos[0], dPos[1], dPos[2]
        
        # Save derived quantities to categorized blackboard for logging/visualization
        self.vars['kine']['du'] = du
        self.vars['kine']['dv'] = dv
        self.vars['kine']['dw'] = dw
        self.vars['kine']['dp'] = dp
        self.vars['kine']['dq'] = dq
        self.vars['kine']['dr'] = dr
        self.vars['force']['Fx'] = F_total[0]
        self.vars['force']['Fy'] = F_total[1]
        self.vars['force']['Fz'] = F_total[2]
        self.vars['moment']['L'] = L
        self.vars['moment']['M'] = M
        self.vars['moment']['N'] = N
        self.vars['moment']['L_prop'] = M_prop[0]
        self.vars['moment']['M_prop'] = M_prop[1]
        self.vars['moment']['N_prop'] = M_prop[2]
        self.vars['force']['Fx_aero'] = f_aero[0]
        self.vars['force']['Fy_aero'] = f_aero[1]
        self.vars['force']['Fz_aero'] = f_aero[2]
        self.vars['force']['Fx_prop'] = F_prop[0]
        self.vars['force']['Fy_prop'] = F_prop[1]
        self.vars['force']['Fz_prop'] = F_prop[2]
        self.vars['moment']['L_aero'] = m_aero[0]
        self.vars['moment']['M_aero'] = m_aero[1]
        self.vars['moment']['N_aero'] = m_aero[2]
        self.vars['act']['lrv'] = lrv
        self.vars['act']['rrv'] = rrv
        self.vars['act']['ail'] = ail
        self.vars['act']['throttle1'] = self._controls.get('throttle1', 0.0)
        self.vars['act']['throttle2'] = self._controls.get('throttle2', 0.0)
        self.vars['act']['throttle3'] = self._controls.get('throttle3', 0.0)
        self.vars['act']['throttle4'] = self._controls.get('throttle4', 0.0)
        self.vars['act']['tilt_L'] = self._controls.get('tilt_L', 0.0)
        self.vars['act']['tilt_R'] = self._controls.get('tilt_R', 0.0)
        for r_id, r_data in self.aircraft.rotors.items():
            blade_pitch = self._get_rotor_blade_pitch_command(r_id, r_data)
            if blade_pitch is not None:
                suffix = r_id.replace('rotor', '')
                self.vars['act'][f'prop_pitch{suffix}'] = blade_pitch
        
        return [du, dv, dw, dp, dq, dr, dphi, dtheta, dpsi, dx, dy, dz]

    def _compute_ground_reactions(
        self,
        V_b: np.ndarray,
        omega_b: np.ndarray,
        R_NB: np.ndarray,
        R_BN: np.ndarray,
        P_cg_ned: np.ndarray,
    ):
        """
        Compute aggregate ground reaction forces and moments over all contact points.
        Implements FDM 6-DOF Theory.md Section 5 (Equations 8a–8j).

        Returns:
            F_grnd_B: Total ground reaction force in Body frame [N]
            M_grnd_B: Total ground reaction moment in Body frame [N·m]
            wow:      Weight-On-Wheels flag (True if any gear in contact)
        """
        F_grnd_B = np.zeros(3)
        M_grnd_B = np.zeros(3)
        wow = False

        for gear in self.aircraft.gears:
            f_gear_b, m_gear_b, is_contact = gear.get_reaction_force_and_moment(
                V_b, omega_b, R_NB, R_BN, P_cg_ned, self.dt, self._z_terrain
            )
            
            if is_contact:
                wow = True
                F_grnd_B += f_gear_b
                M_grnd_B += m_gear_b

        return F_grnd_B, M_grnd_B, wow

            
    def _publish_derived_telemetry(self):
        """Update derived blackboard variables (kine, aero, env) from current state."""
        u, v, w = self.states['u'], self.states['v'], self.states['w']
        phi = self.states['phi']
        theta = self.states['theta']
        psi = self.states['psi']
        
        v_body = np.array([u, v, w], dtype=float)
        v_air_body, wind_body, R_NB = self._air_relative_body_velocity(
            v_body, phi, theta, psi
        )
        v_ned = R_NB @ v_body
        v_air_ned = R_NB @ v_air_body
        vg_xy = math.sqrt(v_ned[0]**2 + v_ned[1]**2)
        V_mag = math.sqrt(u**2 + v**2 + w**2)
        Va = float(np.linalg.norm(v_air_body))
        self.vars['aero']['V'] = V_mag
        self.vars['aero']['Va'] = Va
        self.vars['aero']['Vg'] = vg_xy
        self.vars['aero']['u_air_ms'] = float(v_air_body[0])
        self.vars['aero']['v_air_ms'] = float(v_air_body[1])
        self.vars['aero']['w_air_ms'] = float(v_air_body[2])
        self.vars['aero']['vn_air_ms'] = float(v_air_ned[0])
        self.vars['aero']['ve_air_ms'] = float(v_air_ned[1])
        self.vars['aero']['vd_air_ms'] = float(v_air_ned[2])
        self.vars['aero']['wind_body_x_ms'] = float(wind_body[0])
        self.vars['aero']['wind_body_y_ms'] = float(wind_body[1])
        self.vars['aero']['wind_body_z_ms'] = float(wind_body[2])
        self.vars['aero']['course_deg'] = (
            math.degrees(math.atan2(v_ned[1], v_ned[0]))
            if vg_xy > 1e-9 else 0.0
        )
        self.vars['aero']['alpha_deg'] = math.degrees(math.atan2(v_air_body[2], v_air_body[0])) if v_air_body[0] != 0 else 0.0
        self.vars['aero']['beta_deg'] = math.degrees(math.asin(v_air_body[1] / Va)) if Va > 0 else 0.0
        self.vars['kine']['p_deg'] = math.degrees(self.states['p'])
        self.vars['kine']['q_deg'] = math.degrees(self.states['q'])
        self.vars['kine']['r_deg'] = math.degrees(self.states['r'])

        # Publish Earth-frame translational velocity (NED)
        self.vars['kine']['vn'] = float(v_ned[0])
        self.vars['kine']['ve'] = float(v_ned[1])
        self.vars['kine']['vd'] = float(v_ned[2])

        self.vars['env']['altitude'] = -self.states['z']
        self.vars['env']['climb_rate'] = -float(v_ned[2])
        self._publish_wind_telemetry()
        
        if self._earth_model_mode == 'wgs84_kinematics' and self._earth_tracker is not None:
            self._earth_tracker.set_from_ned(np.array([self.states['x'], self.states['y'], self.states['z']]))
        self._publish_earth_telemetry()
        self._publish_environment_telemetry()
        self._publish_failure_telemetry()
        self._publish_system_health_telemetry()

    def _publish_actuator_power_telemetry(self) -> float:
        """Publish actuator loads and return their auxiliary current draw."""
        def finite(value, default: float = 0.0) -> float:
            try:
                result = float(value)
            except (TypeError, ValueError):
                return default
            return result if np.isfinite(result) else default

        va = finite(self.vars.get('aero', {}).get('Va'), 0.0)
        ail = finite(self._controls.get('ail'), 0.0)
        lrv = finite(self._controls.get('lrv'), 0.0)
        rrv = finite(self._controls.get('rrv'), 0.0)
        surface_deflection = abs(ail) + abs(lrv) + abs(rrv)
        surface_load = max(0.0, min(100.0, 0.035 * va * va + 0.75 * surface_deflection))

        tilt_l = finite(self._controls.get('tilt_L'), 0.0)
        tilt_r = finite(self._controls.get('tilt_R'), 0.0)
        last_l = finite(self._last_tilt_for_power.get('tilt_L'), tilt_l)
        last_r = finite(self._last_tilt_for_power.get('tilt_R'), tilt_r)
        rate_l = abs(tilt_l - last_l) / max(self.dt, 1e-9)
        rate_r = abs(tilt_r - last_r) / max(self.dt, 1e-9)
        hold_current = 0.12 + 0.002 * va
        tilt_left_current = min(8.0, max(0.0, hold_current + 0.003 * abs(tilt_l - 45.0) + 0.006 * rate_l))
        tilt_right_current = min(8.0, max(0.0, hold_current + 0.003 * abs(tilt_r - 45.0) + 0.006 * rate_r))
        control_surface_current = 0.10 + 0.018 * surface_load
        actuator_aux_current = control_surface_current + tilt_left_current + tilt_right_current

        self.vars.setdefault('act', {})
        self.vars['act']['control_surface_load'] = surface_load
        self.vars['act']['control_surface_current'] = control_surface_current
        self.vars['act']['tilt_left_current'] = tilt_left_current
        self.vars['act']['tilt_right_current'] = tilt_right_current
        self.vars['act']['tilt_servo_current'] = tilt_left_current + tilt_right_current
        self.vars['act']['aux_current'] = actuator_aux_current

        self._last_tilt_for_power['tilt_L'] = tilt_l
        self._last_tilt_for_power['tilt_R'] = tilt_r
        return actuator_aux_current

    def _publish_system_health_telemetry(self) -> None:
        """Publish runtime avionics, sensor, and FCC health telemetry."""
        va = float(self.vars.get('aero', {}).get('Va', 0.0) or 0.0)
        power_loss = float(self.vars.get('power', {}).get('power_loss', 0.0) or 0.0)
        loop_rate = 1.0 / self.dt if self.dt > 0.0 else 0.0
        self.vars['systems'] = {
            'avionics': {
                'cpu_load': max(0.0, min(100.0, 18.0 + 0.02 * loop_rate)),
                'mem_load': 42.0,
                'temp': 28.0 + 0.005 * power_loss,
                'link_margin': -62.0,
            },
            'sensors': {
                'gps_satellites': 18.0,
                'gps_hdop': 0.9,
                'imu_temp': 27.0 + 0.01 * va,
                'baro_altitude': float(self.vars.get('env', {}).get('altitude', 0.0) or 0.0),
            },
            'fcc': {
                'health_status': 'OK',
                'cpu_temp': 32.0 + 0.01 * loop_rate,
                'loop_rate': loop_rate,
            },
        }

    def _publish_rotor_physics_aliases(self, rotor_vars: dict) -> None:
        """Expose concise VSM-facing rotor field aliases."""
        if 'motor_efficiency' in rotor_vars:
            efficiency = float(rotor_vars.get('motor_efficiency') or 0.0)
            rotor_vars['motor_efficiency_pct'] = efficiency * 100.0 if efficiency <= 1.0 else efficiency
        if 'motor_noise_dba' in rotor_vars:
            rotor_vars['noise_dba'] = rotor_vars['motor_noise_dba']
        if 'motor_vibration_g' in rotor_vars:
            rotor_vars['vibration_g'] = rotor_vars['motor_vibration_g']

    def run(self):
        """
        Advance the simulation by one time step using RK4 integration.
        Propulsion is executed once per step, while aero/gravity are evaluated inside RK4.
        """
        state = [self.states[var] for var in ['u', 'v', 'w', 'p', 'q', 'r', 'phi', 'theta', 'psi', 'x', 'y', 'z']]
        
        # --- Run Propulsion Orchestrator (Once per RK tick) ---
        # Map raw individual throttles to specific rotors dynamically
        motor_cmds = {}
        for r_id, r_data in self.aircraft.rotors.items():
            act_name = r_data.get('throttle_actuator', f'throttle{r_id[-1]}')
            motor_cmds[r_id] = self._controls.get(act_name, 0.0)
        for r_id in self.failed_rotors:
            if r_id in motor_cmds:
                motor_cmds[r_id] = 0.0
        
        # Mapping Tilt Actuators dynamically based on aircraft configuration
        rotor_states = {}
        for r_id, r_data in self.aircraft.rotors.items():
            if r_data.get('is_tiltable', False):
                act_name = r_data.get('tilt_actuator', 'none')
                if act_name != 'none':
                    # Default to mc_pitch if the FCS doesn't explicitly send a tilt command
                    rotor_states[r_id] = {'pitch': self._controls.get(act_name, r_data.get('mc_pitch', 90.0))}
        for r_id in self.failed_rotors:
            rotor_states.setdefault(r_id, {})['failed'] = True
        rotor_states = self._apply_prop_pitch_controls(rotor_states)
        
        # Use scalar air-relative propulsion inflow until per-rotor projection
        # is retuned against VTOL transition behavior.
        v_body = np.array([state[0], state[1], state[2]], dtype=float)
        v_air_body, _, _ = self._air_relative_body_velocity(
            v_body,
            state[6],
            state[7],
            state[8],
        )
        propulsion_inflow = float(np.linalg.norm(v_air_body))
        
        # Aircraft natively handles distributing the throttle array and returning net [Fx, Fy, Fz] and [L, M, N]
        # Pass dynamic rotor orientation overrides
        aux_current = self._publish_actuator_power_telemetry()
        env_state = self._get_environment_state(state[11]).as_dict()
        self._F_prop, self._M_prop = self.aircraft.get_propulsion_forces(
            inflow=propulsion_inflow,
            throttle=motor_cmds,
            rotor_states=rotor_states,
            aux_current=aux_current,
            env_state=env_state,
        )
        self.vars['battery'] = self.aircraft.get_battery_vars()
        self.vars['power'] = self.aircraft.get_power_vars()
        
        # Publish standard EPS state through the dynamics blackboard.
        if len(self.aircraft.rotors) > 0:
            # Record total thrust metric
            self.vars['prop']['thrust'] = -self._F_prop[2] if self._F_prop[2] < 0 else self._F_prop[0]
            
            # Record individual EPS states
            for r_id, r_data in self.aircraft.rotors.items():
                eps = r_data['eps']
                eps.logging(self.time)
                
                if r_id not in self.vars['prop']:
                    self.vars['prop'][r_id] = {}
                    
                for key, val in eps.vars.items():
                    if key != 'time':
                        self.vars['prop'][r_id][key] = val
                if r_id in self.failed_rotors:
                    self.vars['prop'][r_id]['failed'] = True
                self._publish_rotor_physics_aliases(self.vars['prop'][r_id])
        self._publish_failure_telemetry()
        # ----------------------------------
        
        # Vectorized RK4 Integration
        k1 = self.run_dynamic(self.time, state)
        
        state_k2 = [state[i] + 0.5 * self.dt * k1[i] for i in range(12)]
        k2 = self.run_dynamic(self.time + 0.5 * self.dt, state_k2)
        
        state_k3 = [state[i] + 0.5 * self.dt * k2[i] for i in range(12)]
        k3 = self.run_dynamic(self.time + 0.5 * self.dt, state_k3)
        
        state_k4 = [state[i] + self.dt * k3[i] for i in range(12)]
        k4 = self.run_dynamic(self.time + self.dt, state_k4)
        
        # Combine k-steps
        new_state = [
            state[i] + (self.dt / 6.0) * (k1[i] + 2*k2[i] + 2*k3[i] + k4[i])
            for i in range(12)
        ]
        
        # Unpack back into dict
        state_keys = ['u', 'v', 'w', 'p', 'q', 'r', 'phi', 'theta', 'psi', 'x', 'y', 'z']
        for i, key in enumerate(state_keys):
            self.states[key] = new_state[i]
            
        # Update useful derived fields in the categorized blackboard
        self._publish_derived_telemetry()

        # Advance time
        self.time += self.dt
        self.vars['time'] = self.time
        self.vars['state'].update(self.states)
        
        # Handle decoupled logging
        if self.log_dt <= 0:
            self.logging()
        elif self.time >= self._next_log_time - 1e-9:
            self.logging()
            # Advance next log time, ensuring it stays ahead of current time
            self._next_log_time += self.log_dt
            if self._next_log_time < self.time:
                self._next_log_time = self.time + self.log_dt

    def _flatten_dict(self, d, parent_key='', sep='.'):
        """Recursively flattens a nested dictionary."""
        items = []
        for k, v in d.items():
            new_key = f"{parent_key}{sep}{k}" if parent_key else k
            if isinstance(v, dict):
                items.extend(self._flatten_dict(v, new_key, sep=sep).items())
            else:
                items.append((new_key, v))
        return dict(items)

    def _coerce_log_scalar(self, value) -> float | str:
        """Convert a blackboard scalar to a CSV-friendly log value."""
        if value is None:
            return float("nan")
        if isinstance(value, (bool, np.bool_)):
            return float(value)
        if isinstance(value, (int, float, np.integer, np.floating)):
            return float(value)
        if isinstance(value, str):
            return value
        return float(value)

    def logging(self):
        """Flatten self.vars and append to history log arrays.

        Keys that disappear from later samples (for example when switching
        control backends) are held at their last value so all channels stay the
        same length through finalize/export.
        """
        flat_vars = self._flatten_dict(self.vars)
        n_steps = len(self.log.get("time", []))

        for key in list(self.log.keys()):
            if key in flat_vars:
                continue
            history = self.log[key]
            hold = history[-1] if history else 0.0
            history.append(hold)

        for key, value in flat_vars.items():
            if key not in self.log:
                pad_val = "UNKNOWN" if isinstance(value, str) else 0.0
                self.log[key] = [pad_val] * n_steps
            self.log[key].append(self._coerce_log_scalar(value))

    def finalize(self):
        """
        Finalize the simulation log by converting all history lists to NumPy arrays.
        This allows for direct mathematical operations on logged data.
        Also truncates all arrays to the minimum length to safely handle KeyboardInterrupts.
        """
        if not self.log:
            return self.log

        min_len = min(len(v) for v in self.log.values() if isinstance(v, (list, np.ndarray)))
        
        for key in self.log:
            if isinstance(self.log[key], (list, np.ndarray)):
                self.log[key] = np.array(self.log[key][:min_len])
            else:
                self.log[key] = np.array(self.log[key])
        return self.log

    def export_csv(self, filename: str):
        df = pd.DataFrame(self.log)
        df.to_csv(filename, index=False)
        print(f"6-DOF Flight log exported to {filename}")

    def export_property_list(self, filename: str):
        properties = sorted(list(self.log.keys()))
        df = pd.DataFrame({'property_name': properties})
        df.to_csv(filename, index=False)
        print(f"Property list exported to {filename}")
