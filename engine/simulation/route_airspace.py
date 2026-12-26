"""Time reservations for shared pads, bidirectional corridors and at-grade crossings. Calculated in C++: src/route_airspace.cpp.
A day keeps its airspace to itself (route_traffic.analyze); what is here is what one deck and the tests use."""
from foundation.native import load

_native = load('route_airspace')
Calendar = _native.Calendar
Airspace = _native.Airspace
_crossing = _native._crossing
