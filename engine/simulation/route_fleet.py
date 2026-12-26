"""Finite aircraft and their physical stands in a route studio timetable. C++: src/route_fleet.cpp. The planner
(integrated_operations_plan) reads and changes these very objects."""
from foundation.native import load

_native = load('route_fleet')
Stand = _native.Stand
Aircraft = _native.Aircraft
Fleet = _native.Fleet
