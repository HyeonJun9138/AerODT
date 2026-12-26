"""Orbit geometry for the SDC twin's stand-in satellite model and for orbit design. Calculated in C++: src/orbit.cpp.

Design level only: circular orbits, two-body motion with the J2 drift of the node, a
low-precision Sun and a spherical Earth for visibility. It lays out a constellation and
counts contacts; it is not an orbit determination tool, and nothing here is fitted to a
tracked object (the live satellite view keeps using SGP4 on published elements).
"""
from foundation.native import load

# As in include/aerodt/solutions/satellite/mission_simulation/orbit.hpp. The orbit viewer's browser test
# (odt_orbit.test.mjs) reads the first four from this file, and test_sdc_seats.py holds them against the C++ ones.
MU_M3_S2 = 3.986004418e14
EARTH_RADIUS_M = 6378137.0
J2 = 1.08262668e-3
EARTH_RATE_RAD_S = 7.2921150e-5
LIGHT_M_S = 299792458.0
# Rays that graze the atmosphere are not links: a line of sight must clear this height.
GRAZING_HEIGHT_M = 80e3

_native = load('orbit')
Orbit = _native.Orbit

# A constellation as rows of (id, plane, slot, Orbit).
satellite_id = _native.satellite_id
walker = _native.walker
explicit = _native.explicit
members_of = _native.members_of

# Motion, the Earth and the Sun.
greenwich_angle = _native.greenwich_angle
sun_direction_eci = _native.sun_direction_eci
inertial_state = _native.inertial_state
ring_points = _native.ring_points
rotate_to_earth = _native.rotate_to_earth
earth_fixed_state = _native.earth_fixed_state

# Places, distances and sight lines.
geodetic = _native.geodetic
surface_point = _native.surface_point
distance_m = _native.distance_m
elevation_deg = _native.elevation_deg
line_of_sight = _native.line_of_sight
sunlit = _native.sunlit
sun_elevation_deg = _native.sun_elevation_deg
ground_distance_m = _native.ground_distance_m
