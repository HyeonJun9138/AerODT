"""Simple physical-side measurement errors over an immutable native observation.

Calculated in C++: src/physical_sensor_bias.cpp.
"""
from functools import partial

from foundation.native import load
from models.sensor_calibration import KNOWN_BIAS

biased_measurement = partial(load('physical_sensor_bias').biased_measurement, KNOWN_BIAS)
