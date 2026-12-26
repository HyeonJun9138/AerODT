"""The observation grid: what the sensors have said about each square metre of the deck, and when.

Calculated in C++: src/observation_grid.cpp, with the reasons in
include/aerodt/intelligence/prediction/landing_assist/observation_grid.hpp.
"""
from foundation.native import load

_native = load('observation_grid')
FEATURES = _native.FEATURES
GridSpec = _native.GridSpec
ObservationGrid = _native.ObservationGrid
