"""
Aerodynamic Module (6-DOF)
==========================
Comprehensive 6-DOF aerodynamic model using vector/matrix computation 
and table-lookup interpolation.

Author: LV Thang Nguyen
Date: 2026-03-05
"""

import os
import numpy as np
import pandas as pd
import logging

from dynamic.utils.lookuptable import LookupTable

logger = logging.getLogger(__name__)


class Aerodynamic:
    """6-DOF Aerodynamic model using database tables and matrix operations."""

    def __init__(self) -> None:
        """Initialize empty coefficient storage, dynamic matrix, and database."""
        # 6 wind-axis coefficients: CL, CD, CS, CMX (Roll), CMY (Pitch), CMZ (Yaw)
        self.coeff_keys = ['CL', 'CD', 'CS', 'CMX', 'CMY', 'CMZ']
        
        # Nested dict to store LookupTable objects per coefficient and source
        # Structure: self.coeff['CL']['clean'] = LookupTable(2D)
        #            self.coeff['CL']['lrv'] = LookupTable(1D)
        self.coeff = {k: {} for k in self.coeff_keys}
        
        # 6x3 dynamic derivative matrix: 
        # Rows: [CL, CD, CS, Cl, Cm, Cn]
        # Cols: [p, q, r] (roll, pitch, yaw rates)
        self.dyn_matrix = np.zeros((6, 3))
        
        # Configuration and geometry data (S_ref, b, c_bar, offsets)
        self.db = {
            'config': {},
            'geometry': {}
        }

    def load_database(self, db_path: str) -> None:
        """
        Load all aerodynamic databases from the specified directory.
        
        Args:
            db_path: Path to the aircraft database directory (e.g., 'db/kp2b_v23')
        """
        # 1. Parse 1_configuration.csv
        config_path = os.path.join(db_path, "1_configuration.csv")
        if os.path.exists(config_path):
            df_config = pd.read_csv(config_path)
            for _, row in df_config.iterrows():
                self.db['config'][row['parameter']] = row['value']
        else:
            logger.warning(f"Configuration file not found: {config_path}")

        # 2. Parse 1_geometry.csv
        geom_path = os.path.join(db_path, "1_geometry.csv")
        if os.path.exists(geom_path):
            df_geom = pd.read_csv(geom_path)
            for _, row in df_geom.iterrows():
                # Element names are like 'cg', 'aerorp'
                el = row['element']
                self.db['geometry'][f'{el}_x'] = row['x']
                self.db['geometry'][f'{el}_y'] = row['y']
                self.db['geometry'][f'{el}_z'] = row['z']
        else:
            logger.warning(f"Geometry file not found: {geom_path}")

        # 3. Parse aero_clean.csv (2D grid: Beta × Alpha)
        clean_path = os.path.join(db_path, "aero", "aero_clean.csv")
        if os.path.exists(clean_path):
            self._load_clean_aero(clean_path)
        else:
            logger.warning(f"Clean aero file not found: {clean_path}")

        # 4. Parse aero_control.csv (1D lookup per surface)
        control_path = os.path.join(db_path, "aero", "aero_control.csv")
        if os.path.exists(control_path):
            self._load_control_aero(control_path)
        else:
            logger.warning(f"Control aero file not found: {control_path}")

        # 5. Parse aero_dynamic.csv (Fill the 6x3 dyn_matrix)
        dyn_path = os.path.join(db_path, "aero", "aero_dynamic.csv")
        if os.path.exists(dyn_path):
            self._load_dynamic_aero(dyn_path)
        else:
            logger.warning(f"Dynamic aero file not found: {dyn_path}")

    def _load_clean_aero(self, filepath: str) -> None:
        """Parse aero_clean.csv and build 2D LookupTables."""
        df = pd.read_csv(filepath)
        
        # Ensure we sort the data properly for interpolation (by Beta, then Alpha)
        df = df.sort_values(by=['Beta', 'Alpha'])
        
        # Clean Data variables are 'Beta' and 'Alpha'
        # According to LookupTable: 
        # x_list is primary axis (Alpha), y_list is secondary (Beta)
        # values should be a list of lists where values[i][j] corresponds to x_list[i], y_list[j]
        betas = np.sort(df['Beta'].unique())
        alphas = np.sort(df['Alpha'].unique())
        
        # Create 2D LookupTables for each predefined coefficient
        for coeff_name in self.coeff_keys:
            if coeff_name not in df.columns:
                logger.warning(f"Coefficient {coeff_name} not found in {filepath}")
                continue
                
            # Create a 2D grid: rows=Alpha, columns=Beta
            grid_df = df.pivot(index='Alpha', columns='Beta', values=coeff_name)
            
            # Create and populate the LookupTable manually
            lut = LookupTable()
            lut.table_type = 'table2D'
            lut.x_list = grid_df.index.tolist()    # Alphas
            lut.y_list = grid_df.columns.tolist()  # Betas
            
            # Extract values as a 2D list: list of rows (Alpha varies outer, Beta varies inner)
            lut.values = grid_df.values.tolist()
            
            self.coeff[coeff_name]['clean'] = lut

    def _load_control_aero(self, filepath: str) -> None:
        """Parse aero_control.csv and build 1D LookupTables per surface."""
        df = pd.read_csv(filepath)
        
        # The first column is the independent variable (lrv, rrv, ail deflections)
        # Note: The CSV might share the lookup index (e.g., 'lrv' column used for rrv limits)
        # We assume the first column represents the surface deflection in degrees.
        deflection_axis = df.iloc[:, 0].values
        
        # Mapping from CSV column regex to (Surface Name, Internal Key)
        # E.g., 'CL_lrv' -> ('lrv', 'CL')
        for col in df.columns[1:]:
            parts = col.split('_')
            if len(parts) == 2:
                # E.g. 'CL_lrv', 'CMX_rrv'
                raw_coeff, surf = parts
                
                if raw_coeff in self.coeff_keys:
                    lut = LookupTable()
                    lut.set_data(deflection_axis, df[col].values)
                    # We store it by surface name keys, e.g. self.coeff['CL']['lrv']
                    self.coeff[raw_coeff][surf] = lut

    def _load_dynamic_aero(self, filepath: str) -> None:
        """Parse aero_dynamic.csv and populate the 6x3 dyn_matrix."""
        df = pd.read_csv(filepath)
        
        # Mapping definition for dyn_matrix[row, col]
        # Rows: [CL=0, CD=1, CS=2, CMX=3, CMY=4, CMZ=5]
        # Cols: [p=0, q=1, r=2]
        dyn_map = {
            'CLp': (0, 0), 'CLq': (0, 1), 'CLr': (0, 2),
            'CDp': (1, 0), 'CDq': (1, 1), 'CDr': (1, 2),
            'CSp': (2, 0), 'CSq': (2, 1), 'CSr': (2, 2),
            'CMXp': (3, 0), 'CMXq': (3, 1), 'CMXr': (3, 2),
            'CMYp': (4, 0), 'CMYq': (4, 1), 'CMYr': (4, 2),
            'CMZp': (5, 0), 'CMZq': (5, 1), 'CMZr': (5, 2),
        }
        
        for _, row in df.iterrows():
            coeff_name = row['Coefficient']
            val = row['value']
            
            # Skip CY aliased derivatives as we use wind-frame CS
            if coeff_name.startswith('CY'):
                continue
                
            if coeff_name in dyn_map:
                r_idx, c_idx = dyn_map[coeff_name]
                self.dyn_matrix[r_idx, c_idx] = val
            else:
                logger.debug(f"Unknown dynamic derivative '{coeff_name}' ignored.")

    def get_aero_state(self, vel_b: np.ndarray, omega_b: np.ndarray, rho: float) -> dict:
        """
        Compute aerodynamic states (Va, alpha, beta, dynamic pressure, rates_hat).
        
        Args:
            vel_b: Body velocity vector [u, v, w] (m/s)
            omega_b: Body angular rate vector [p, q, r] (rad/s)
            rho: Air density (kg/m^3)
            
        Returns:
            Dict containing alpha, beta, Va, q_bar, and rates_hat.
        """
        u, v, w = vel_b
        p, q, r = omega_b
        
        va = np.sqrt(u**2 + v**2 + w**2)
        
        # Avoid division by zero
        if va < 0.1:
            return {
                'alpha': 0.0, 'beta': 0.0, 'va': va, 
                'q_bar': 0.5 * rho * va**2, 
                'rates_hat': np.zeros(3)
            }
            
        alpha = np.rad2deg(np.arctan2(w, u))
        beta = np.rad2deg(np.arcsin(np.clip(v / va, -1.0, 1.0)))
        q_bar = 0.5 * rho * va**2
        
        # Non-dimensional rates
        b = self.db['config']['wingspan']
        c_bar = self.db['config']['chord']
        
        p_hat = (p * b) / (2 * va)
        q_hat = (q * c_bar) / (2 * va)
        r_hat = (r * b) / (2 * va)
        
        return {
            'alpha': alpha,
            'beta': beta,
            'va': va,
            'q_bar': q_bar,
            'rates_hat': np.array([p_hat, q_hat, r_hat])
        }

    def get_coefficients(self, alpha: float, beta: float, 
                         controls: dict, rates_hat: np.ndarray) -> np.ndarray:
        """
        Compute total aerodynamic coefficients by summing static, control, and dynamic components.
        
        Args:
            alpha: Angle of attack (deg)
            beta: Sideslip angle (deg)
            controls: Dict mapping surface name to deflection (deg)
            rates_hat: Non-dimensional rates [p_hat, q_hat, r_hat]
            
        Returns:
            6x1 array of coefficients [CL, CD, CS, Cl, Cm, Cn]
        """
        # 1. Static (Clean) component
        c_static = np.zeros(6)
        for i, key in enumerate(self.coeff_keys):
            if 'clean' in self.coeff[key]:
                c_static[i] = self.coeff[key]['clean'].get_value(alpha, beta)
                
        # 2. Control increments
        c_control = np.zeros(6)
        for i, key in enumerate(self.coeff_keys):
            for surf, lut in self.coeff[key].items():
                if surf == 'clean':
                    continue
                if surf in controls:
                    c_control[i] += lut.get_value(controls[surf])
                    
        # 3. Dynamic component (Matrix multiplication)
        c_dynamic = self.dyn_matrix @ rates_hat
        
        # 4. Total summation
        return c_static + c_control + c_dynamic

    def get_forces_and_moments(self, vel_b: np.ndarray, omega_b: np.ndarray, 
                                rho: float, controls: dict) -> tuple:
        """
        Compute total aerodynamic forces and moments about the CoG in the body frame.
        
        Args:
            vel_b: Body velocity vector [u, v, w] (m/s)
            omega_b: Body angular rate vector [p, q, r] (rad/s)
            rho: Air density (kg/m^3)
            controls: Dict mapping surface name to deflection (deg)
            
        Returns:
            Tuple (F_body, M_body) as 3x1 numpy arrays.
        """
        # 1. Get aerodynamic state
        state = self.get_aero_state(vel_b, omega_b, rho)
        va = state['va']
        alpha = state['alpha']
        beta = state['beta']
        q_bar = state['q_bar']
        rates_hat = state['rates_hat']
        
        # 2. Get total coefficients
        # [CL, CD, CS, CMX, CMY, CMZ]
        c_total = self.get_coefficients(alpha, beta, controls, rates_hat)
        
        cl, cd, cs, cmx, cmy, cmz = c_total
        
        # 3. Dimensionalize (in Wind Frame)
        s_ref = self.db['config']['wingarea']
        b = self.db['config']['wingspan']
        c_bar = self.db['config']['chord']
        
        # Forces: [Drag, Side, Lift] -> Note: D is positive back, L is positive up
        # We use Stability frame convention: Force = [-D, S, -L]
        f_wind = q_bar * s_ref * np.array([-cd, cs, -cl])
        
        # Moments about ARP (Stability frame)
        m_wind = q_bar * s_ref * np.array([b * cmx, c_bar * cmy, b * cmz])
        
        # 4. Rotation Matrix (Body to Stability/Wind)
        alpha_rad = np.deg2rad(alpha)
        ca = np.cos(alpha_rad)
        sa = np.sin(alpha_rad)
        
        # R_sw (Body -> Stability)
        r_sw = np.array([
            [ca,  0, sa],
            [0,   1, 0 ],
            [-sa, 0, ca]
        ])
        
        # Rotate forces to body frame: F_body = R_sw^T * F_wind
        f_body = r_sw.T @ f_wind
        
        # Rotate moments to body frame
        m_body_arp = r_sw.T @ m_wind
        
        # 5. Moment Transfer (ARP to CoG) in Body Frame
        # r_cg_arp = r_cg - r_arp
        dx = self.db['geometry']['cg_x'] - self.db['geometry']['aerorp_x']
        dy = self.db['geometry']['cg_y'] - self.db['geometry']['aerorp_y']
        dz = self.db['geometry']['cg_z'] - self.db['geometry']['aerorp_z']
        r_cg_arp = np.array([dx, dy, dz])
        
        # M_cg = M_arp + r x F_body, with r pointing from the CG to the ARP.
        # The geometry CSV is in structural axes (+X aft, +Y starboard, +Z up)
        # while F_body is in body axes (+X forward, +Y starboard, +Z down).
        # r must therefore be converted with [-X, +Y, -Z] before the cross
        # product - the same rule used for the rotor arms in
        # Aircraft.get_propulsion_forces and by FGMassBalance::StructuralToBody
        # in the VFDS source the tables come from.
        #   r_struct = r_arp - r_cg = -r_cg_arp
        #   r_body   = [-r_struct.x, r_struct.y, -r_struct.z]
        r_torque_arm = np.array([r_cg_arp[0], -r_cg_arp[1], r_cg_arp[2]])
        
        m_body_cg = m_body_arp + np.cross(r_torque_arm, f_body)
        
        return f_body, m_body_cg

