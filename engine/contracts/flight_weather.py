"""Launch-station weather v1. No live data or mutable flight state. Calculated in C++: src/flight_weather.cpp.

The field order is also the six-double payload of the v1 pilot extensions.
See 20261213_uam_flight_weather.md for frames, water equivalent and bounds.
"""
from foundation.native import load

_native = load('flight_weather')
normalize = _native.normalize
fields = _native.fields
wire_values = _native.wire_values
