"""Wind for a flight test: the mean wind, and on top of it gusts that differ from flight to flight.

Calculated in C++: include/aerodt/solutions/aam/aircraft_analysis/wind_field.hpp says what the gusts are, src/wind_field.cpp
holds the kinds of wind and their words.
"""

from foundation.native import load

_native = load("wind_field")
INTENSITIES = _native.INTENSITIES
KINDS = _native.KINDS
TurbulentWind = _native.TurbulentWind
# A flight test's wind: speed, the bearing it blows from, its kind and, for turbulence, intensity and seed.
check_wind = _native.check_wind
# What the KP-2 runtime is given for a checked wind: the mean (north, east, down), the profile's name and the field.
wind_inputs = _native.wind_inputs
