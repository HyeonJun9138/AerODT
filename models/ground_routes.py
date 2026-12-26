"""Taxi routes, and the stretches on which an aircraft on one touches another. Calculated in C++: src/ground_routes.cpp."""
from foundation.native import load

_native = load('ground_routes')
RouteGeometry = _native.RouteGeometry
RouteOverlapTable = _native.RouteOverlapTable
route_geometry = _native.route_geometry
capsule_interval = _native.capsule_interval
same_route_geometry = _native.same_route_geometry
# The steps of the calculation, for the tests that put an answer together again.
_EPS = 1e-10
_CACHE_CLEARANCE_QUANTUM_M = 1e-3
_route_cache_clearance = _native.route_clearance
_circle_interval = _native.circle_interval
_merge = _native.merge
