"""Replay the practice room's actual pilot inputs on a flat, clear test site.

Calculated in C++: include/aerodt/solutions/aam/aircraft_analysis/pilot_check.hpp.
"""
from foundation.native import load

_native = load("pilot_check")
limits = _native.limits
check = _native.check
