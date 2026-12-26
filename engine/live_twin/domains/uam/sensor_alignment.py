"""Bounded, time-aligned analytical navigation with covariance and innovation gates.

Calculated in C++: src/sensor_alignment.cpp.
"""
from foundation.native import load
from models.sensor_calibration import KNOWN_BIAS
from models.uam_alignment import ALIGNMENT

FILTER = load('sensor_alignment').NavigationFilter(ALIGNMENT, KNOWN_BIAS)
aligned_state = FILTER.aligned_state
