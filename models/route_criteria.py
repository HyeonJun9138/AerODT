"""What a way through the air has to look like for the whole fleet to fly it on its wing. Calculated in C++:
include/aerodt/models/route_criteria.hpp has the numbers and where they come from.

    problems([(37.52, 126.92), (37.53, 126.93), ...])      from the takeoff pad over the waypoints to the landing pad
    curve_around(before, corner, after)                     the places of a curve instead of a corner, [] when it has no room
    curves_along([(37.52, 126.92), ...])                    the same for every place of a way
    turns_along([(37.52, 126.92), ...])                     of every place: degrees, metres saved by its curve, a corner without one
"""
from foundation.native import load

_native = load('route_criteria')
CLIMB_END_M = _native.CLIMB_END_M
CORNER_DEG = _native.CORNER_DEG
CRUISE_END_M = _native.CRUISE_END_M
SHARPEST_TURN_DEG = _native.SHARPEST_TURN_DEG
SHORTEST_REST_M = _native.SHORTEST_REST_M
TURN_RADIUS_M = _native.TURN_RADIUS_M
curve_reach_m = _native.curve_reach_m
problems = _native.problems
curve_around = _native.curve_around
curves_along = _native.curves_along
turns_along = _native.turns_along
curve_saves_m = _native.curve_saves_m
