"""Satellite orbit propagation and bounded display trajectory. Calculated in C++: src/satellite_trajectory.cpp, src/sgp4_orbit*.cpp.

`Sgp4Orbit.from_omm(fields)` is the orbit of one catalogue entry; `satellite_states` answers for all orbits of a tick at once.
"""
from foundation.native import load

_native = load('satellite_trajectory')
MAX_POINTS = _native.MAX_POINTS
Sgp4Orbit = _native.Sgp4Orbit
propagate_ecef = _native.propagate_ecef
satellite_states = _native.satellite_states
orbit_summary = _native.orbit_summary
sample_times = _native.sample_times
satellite_trajectory = _native.satellite_trajectory
