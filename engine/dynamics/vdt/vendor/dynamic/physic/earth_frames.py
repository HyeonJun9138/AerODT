"""
Earth Frame Modeling Utilities
==============================
WGS84 Earth-frame helpers for geodetic, ECEF, and local NED conversions,
plus kinematic geodetic propagation from local NED velocity.

Author: LV Thang Nguyen
Date: 2026-03-17
"""

from __future__ import annotations

import math
from dataclasses import dataclass

import numpy as np

# WGS84 constants
WGS84_A = 6378137.0  # Semi-major axis [m]
WGS84_F = 1.0 / 298.257223563  # Flattening [-]
WGS84_E2 = WGS84_F * (2.0 - WGS84_F)  # Eccentricity squared [-]


def radii_of_curvature(lat_rad: float) -> tuple[float, float]:
    """
    Return WGS84 curvature radii at latitude.

    Args:
        lat_rad: Geodetic latitude [rad].

    Returns:
        Tuple (R_M, R_N) in meters:
            R_M: Meridian radius of curvature.
            R_N: Prime vertical radius of curvature.
    """
    sin_lat = math.sin(lat_rad)
    denom = math.sqrt(1.0 - WGS84_E2 * sin_lat * sin_lat)
    r_n = WGS84_A / denom
    r_m = WGS84_A * (1.0 - WGS84_E2) / (denom ** 3)
    return r_m, r_n


def geodetic_to_ecef(lat_rad: float, lon_rad: float, alt_m: float) -> np.ndarray:
    """
    Convert geodetic coordinates (WGS84) to ECEF.

    Args:
        lat_rad: Geodetic latitude [rad].
        lon_rad: Geodetic longitude [rad].
        alt_m: Altitude above ellipsoid [m].

    Returns:
        ECEF vector [x, y, z] [m].
    """
    sin_lat = math.sin(lat_rad)
    cos_lat = math.cos(lat_rad)
    sin_lon = math.sin(lon_rad)
    cos_lon = math.cos(lon_rad)

    r_n = WGS84_A / math.sqrt(1.0 - WGS84_E2 * sin_lat * sin_lat)

    x_e = (r_n + alt_m) * cos_lat * cos_lon
    y_e = (r_n + alt_m) * cos_lat * sin_lon
    z_e = (r_n * (1.0 - WGS84_E2) + alt_m) * sin_lat
    return np.array([x_e, y_e, z_e], dtype=float)


def ecef_to_geodetic(
    x_e: float,
    y_e: float,
    z_e: float,
    max_iter: int = 10,
    tol: float = 1e-12,
) -> tuple[float, float, float]:
    """
    Convert ECEF to geodetic coordinates using iterative WGS84 solution.

    Args:
        x_e: ECEF x [m].
        y_e: ECEF y [m].
        z_e: ECEF z [m].
        max_iter: Maximum iteration count.
        tol: Latitude iteration tolerance [rad].

    Returns:
        (lat_rad, lon_rad, alt_m)
    """
    lon = math.atan2(y_e, x_e)
    p = math.hypot(x_e, y_e)

    # Near-pole guard
    if p < 1e-9:
        lat = math.copysign(math.pi * 0.5, z_e)
        b = WGS84_A * (1.0 - WGS84_F)
        alt = abs(z_e) - b
        return lat, lon, alt

    lat = math.atan2(z_e, p * (1.0 - WGS84_E2))
    alt = 0.0

    for _ in range(max_iter):
        sin_lat = math.sin(lat)
        cos_lat = math.cos(lat)
        r_n = WGS84_A / math.sqrt(1.0 - WGS84_E2 * sin_lat * sin_lat)
        alt = (p / max(cos_lat, 1e-12)) - r_n
        lat_new = math.atan2(
            z_e,
            p * (1.0 - (WGS84_E2 * r_n / (r_n + alt))),
        )
        if abs(lat_new - lat) < tol:
            lat = lat_new
            break
        lat = lat_new

    sin_lat = math.sin(lat)
    r_n = WGS84_A / math.sqrt(1.0 - WGS84_E2 * sin_lat * sin_lat)
    alt = p / max(math.cos(lat), 1e-12) - r_n
    return lat, lon, alt


def rotation_ecef_to_ned(lat_rad: float, lon_rad: float) -> np.ndarray:
    """
    Return rotation matrix from ECEF to local NED.

    Args:
        lat_rad: Geodetic latitude [rad].
        lon_rad: Geodetic longitude [rad].

    Returns:
        3x3 matrix R_NE (ECEF -> NED).
    """
    s_lat = math.sin(lat_rad)
    c_lat = math.cos(lat_rad)
    s_lon = math.sin(lon_rad)
    c_lon = math.cos(lon_rad)

    return np.array(
        [
            [-s_lat * c_lon, -s_lat * s_lon, c_lat],
            [-s_lon, c_lon, 0.0],
            [-c_lat * c_lon, -c_lat * s_lon, -s_lat],
        ],
        dtype=float,
    )


def rotation_ned_to_ecef(lat_rad: float, lon_rad: float) -> np.ndarray:
    """
    Return rotation matrix from local NED to ECEF.

    Args:
        lat_rad: Geodetic latitude [rad].
        lon_rad: Geodetic longitude [rad].

    Returns:
        3x3 matrix R_EN (NED -> ECEF).
    """
    return rotation_ecef_to_ned(lat_rad, lon_rad).T


def geodetic_rates_from_v_ned(
    vn: float,
    ve: float,
    vd: float,
    lat_rad: float,
    h_m: float,
) -> tuple[float, float, float]:
    """
    Compute geodetic rates from NED velocity.

    Args:
        vn: North velocity [m/s].
        ve: East velocity [m/s].
        vd: Down velocity [m/s].
        lat_rad: Geodetic latitude [rad].
        h_m: Altitude [m].

    Returns:
        (dlat_dt, dlon_dt, dh_dt) with [rad/s, rad/s, m/s].
    """
    r_m, r_n = radii_of_curvature(lat_rad)
    cos_lat = math.cos(lat_rad)
    if abs(cos_lat) < 1e-8:
        cos_lat = math.copysign(1e-8, cos_lat if cos_lat != 0.0 else 1.0)

    dlat = vn / (r_m + h_m)
    dlon = ve / ((r_n + h_m) * cos_lat)
    dh = -vd
    return dlat, dlon, dh


@dataclass
class EarthFrameState:
    """Container for Earth-frame state."""

    lat_rad: float
    lon_rad: float
    alt_m: float
    ecef: np.ndarray


class EarthFrameTracker:
    """
    Stateful WGS84 tracker for local NED to geodetic/ECEF propagation.

    The tracker keeps a fixed geodetic reference origin and integrates
    geodetic coordinates from local NED velocity.
    """

    def __init__(self, ref_lat_deg: float, ref_lon_deg: float, ref_alt_m: float):
        self.ref_lat_rad = math.radians(ref_lat_deg)
        self.ref_lon_rad = math.radians(ref_lon_deg)
        self.ref_alt_m = float(ref_alt_m)
        self.ref_ecef = geodetic_to_ecef(
            self.ref_lat_rad, self.ref_lon_rad, self.ref_alt_m
        )
        self.state = EarthFrameState(
            lat_rad=self.ref_lat_rad,
            lon_rad=self.ref_lon_rad,
            alt_m=self.ref_alt_m,
            ecef=self.ref_ecef.copy(),
        )

    def reset(self, lat_deg: float, lon_deg: float, alt_m: float) -> None:
        """Reset the current geodetic and ECEF state."""
        lat_rad = math.radians(float(lat_deg))
        lon_rad = math.radians(float(lon_deg))
        alt = float(alt_m)
        self.state = EarthFrameState(
            lat_rad=lat_rad,
            lon_rad=lon_rad,
            alt_m=alt,
            ecef=geodetic_to_ecef(lat_rad, lon_rad, alt),
        )

    def set_from_ned(self, p_ned: np.ndarray) -> None:
        """
        Set geodetic/ECEF state from NED position relative to reference origin.

        Args:
            p_ned: Position [north, east, down] [m] relative to reference.
        """
        p_ned = np.asarray(p_ned, dtype=float).reshape(3)
        r_en = rotation_ned_to_ecef(self.ref_lat_rad, self.ref_lon_rad)
        ecef = self.ref_ecef + r_en @ p_ned
        lat_rad, lon_rad, alt_m = ecef_to_geodetic(*ecef)
        self.state = EarthFrameState(
            lat_rad=lat_rad,
            lon_rad=lon_rad,
            alt_m=alt_m,
            ecef=ecef,
        )

    def step_from_v_ned(self, v_ned: np.ndarray, dt: float) -> None:
        """
        Integrate geodetic coordinates from local NED velocity.

        Args:
            v_ned: Velocity [vn, ve, vd] [m/s].
            dt: Time step [s].
        """
        vn, ve, vd = np.asarray(v_ned, dtype=float).reshape(3)
        dlat, dlon, dh = geodetic_rates_from_v_ned(
            vn, ve, vd, self.state.lat_rad, self.state.alt_m
        )
        self.state.lat_rad += dlat * dt
        self.state.lon_rad += dlon * dt
        self.state.lon_rad = (self.state.lon_rad + math.pi) % (2.0 * math.pi) - math.pi
        self.state.alt_m += dh * dt
        self.state.ecef = geodetic_to_ecef(
            self.state.lat_rad, self.state.lon_rad, self.state.alt_m
        )

    def as_dict_deg(self) -> dict[str, float]:
        """Return current Earth-frame state in convenient telemetry format."""
        return {
            'lat_deg': math.degrees(self.state.lat_rad),
            'lon_deg': math.degrees(self.state.lon_rad),
            'alt_m': float(self.state.alt_m),
            'ecef_x': float(self.state.ecef[0]),
            'ecef_y': float(self.state.ecef[1]),
            'ecef_z': float(self.state.ecef[2]),
        }
