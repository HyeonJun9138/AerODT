"""Received sensor state estimation; the World snapshot owns the filter posterior.

Calculated in C++: src/sensor_fusion.cpp.
"""
from foundation.native import load
from engine.live_twin.domains.uam.sensor_alignment import FILTER

_native = load('sensor_fusion')
FUSION = _native.SensorFusion(FILTER)
estimate = FUSION.estimate
prediction_intent = _native.prediction_intent
