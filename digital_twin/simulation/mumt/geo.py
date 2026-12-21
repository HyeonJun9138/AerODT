"""Flat lon/lat <-> local ENU conversion and the heading conventions of the MUMT models.

Ported from DSS_KU modules/sim/runtime/geo.py (v1.7.69); the heading conversions come from
modules/sim/runtime/sim_service.py. Local frame: x east, y north, metres. Aircraft yaw is
0 = east, 90 = south (the models advance with vy = -u*sin(yaw)); navigation heading is
0 = north, 90 = east; ground-target heading is the math angle (0 = east, 90 = north).

Terrain is never read here: callers pass ground(lat, lon), which returns metres above sea
level or None where it has no data.
"""
from __future__ import annotations

import math
from typing import Callable, Optional

Ground = Callable[[float, float], Optional[float]]


class GeoConverter:
    """Lightweight lon/lat <-> local ENU conversion (metres) about a reference point."""

    def __init__(self, ref_lon: float, ref_lat: float) -> None:
        self.ref_lon = float(ref_lon)
        self.ref_lat = float(ref_lat)
        self.m_per_deg_lat = 111320.0
        self.m_per_deg_lon = math.cos(math.radians(self.ref_lat)) * 111320.0
        if abs(self.m_per_deg_lon) < 1e-6:
            self.m_per_deg_lon = 1e-6

    def lonlat_to_xy(self, lon: float, lat: float) -> tuple[float, float]:
        x = (float(lon) - self.ref_lon) * self.m_per_deg_lon
        y = (float(lat) - self.ref_lat) * self.m_per_deg_lat
        return x, y

    def xy_to_lonlat(self, x: float, y: float) -> tuple[float, float]:
        lon = self.ref_lon + float(x) / self.m_per_deg_lon
        lat = self.ref_lat + float(y) / self.m_per_deg_lat
        return lon, lat

    def ground_height(self, ground: Ground | None, x: float, y: float) -> float | None:
        """Terrain height under local (x, y), or None without a finite sample."""
        if ground is None:
            return None
        lon, lat = self.xy_to_lonlat(x, y)
        value = ground(lat, lon)
        if value is None:
            return None
        value = float(value)
        return value if math.isfinite(value) else None


def wrap_deg(a: float) -> float:
    a %= 360.0
    if a < 0:
        a += 360.0
    return a


def yaw_to_nav_heading_deg(yaw_deg: float) -> float:
    """Aircraft yaw (0 = east, 90 = south) to navigation heading (0 = north, 90 = east)."""
    return (float(yaw_deg) + 90.0) % 360.0


def target_heading_to_nav_deg(heading_deg: float) -> float:
    """Ground-target math heading (0 = east, 90 = north) to navigation heading."""
    return (90.0 - float(heading_deg)) % 360.0
