"""Supplied waypoint order as a flown way, and the cruise in the right-hand half of its corridor. Calculated in C++:
src/scheduled_route.cpp.

This is planning geometry, not separation assurance or vehicle dynamics.
Source waypoint coordinates and the shared route network remain unchanged.
"""
from foundation.native import load

_native = load('scheduled_route')
RIGHT_OFFSET_M, MERGE_LENGTH_M = _native.RIGHT_OFFSET_M, _native.MERGE_LENGTH_M
resolve, right_cruise = _native.resolve, _native.right_cruise
