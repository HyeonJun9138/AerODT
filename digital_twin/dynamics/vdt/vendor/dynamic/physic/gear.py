"""
Landing Gear Contact Point Model
=================================
Defines the LandingGear dataclass representing a single landing gear
contact point in the Dynamic physic engine. Properties map 1-to-1 with
the columns in db/kp2b_v23/6_landing_gear.csv.

Author: LV Thang Nguyen
Date: 2026-03-12
"""
import numpy as np


class LandingGear:
    """
    Represents a single landing gear contact point (BOGEY type).

    All positions are stored in the Body Frame (X-forward, Y-right, Z-down),
    relative to the aircraft Center of Gravity (CG).
    """

    def __init__(
        self,
        name: str,
        r_body: np.ndarray,
        k_spring: float,
        b_compress: float,
        b_rebound: float,
        mu_static: float,
        mu_dynamic: float,
    ):
        """
        Args:
            name:       Gear label (e.g. 'RIGHT_FRONT')
            r_body:     [x, y, z] offset from CG in Body Frame [m]
            k_spring:   Spring stiffness [N/m]
            b_compress: Damping coefficient during compression [N·s/m]
            b_rebound:  Damping coefficient during rebound [N·s/m]
            mu_static:  Static / rolling friction coefficient [-]
            mu_dynamic: Dynamic (sliding) friction coefficient [-]
        """
        self.name = name
        self.r_body = np.array(r_body, dtype=float)
        self.k_spring = float(k_spring)
        self.b_compress = float(b_compress)
        self.b_rebound = float(b_rebound)
        self.mu_static = float(mu_static)
        self.mu_dynamic = float(mu_dynamic)

    def get_reaction_force_and_moment(self, V_b: np.ndarray, omega_b: np.ndarray, R_NB: np.ndarray, R_BN: np.ndarray, P_cg_ned: np.ndarray, dt: float, z_terrain: float = 0.0):
        """
        Calculates the reaction force and moment for this specific gear pad.
        
        Args:
            V_b: CG Velocity in Body frame [m/s]
            omega_b: CG Angular Rate in Body frame [rad/s]
            R_NB: Rotation matrix (Body to NED)
            R_BN: Rotation matrix (NED to Body)
            P_cg_ned: CG position in NED frame [m]
            dt: Integration time step [s]
            z_terrain: Z-coordinate of the ground [m]
        
        Returns:
            F_gear_b: Force vector in Body frame [N]
            M_gear_b: Moment vector in Body frame [N·m]
            wow: Boolean indicating if this individual gear is in contact
        """
        # A. Contact Detection
        p_gear_ned = P_cg_ned + R_NB @ self.r_body
        penetration = p_gear_ned[2] - z_terrain

        if penetration <= 0:
            return np.zeros(3), np.zeros(3), False

        # B. Contact Patch Velocity
        v_gear_body = V_b + np.cross(omega_b, self.r_body)
        v_gear_ned = R_NB @ v_gear_body

        # Compression speed + clamp
        v_compress = v_gear_ned[2]
        v_compress = min(v_compress, penetration / dt)

        # C. Asymmetric Normal Force
        b = self.b_compress if v_compress >= 0 else self.b_rebound
        f_norm = min(-self.k_spring * penetration - b * v_compress, 0.0)

        # D. 2D Lateral Friction
        v_lat = np.array([v_gear_ned[0], v_gear_ned[1], 0.0])
        v_lat_mag = np.linalg.norm(v_lat)
        if v_lat_mag > 1e-3:
            f_fric = -self.mu_static * abs(f_norm) * (v_lat / v_lat_mag)
        else:
            f_fric = np.zeros(3)

        # E. Assemble and rotate
        f_gear_ned = np.array([f_fric[0], f_fric[1], f_norm])
        F_gear_b = R_BN @ f_gear_ned
        M_gear_b = np.cross(self.r_body, F_gear_b)

        return F_gear_b, M_gear_b, True

    def __repr__(self):
        return (
            f"LandingGear(name={self.name!r}, r_body={self.r_body}, "
            f"k={self.k_spring}, b_c={self.b_compress}, b_r={self.b_rebound}, "
            f"mu_s={self.mu_static}, mu_d={self.mu_dynamic})"
        )
