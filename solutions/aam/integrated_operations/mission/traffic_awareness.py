"""Observed traffic -> bounded pilot intent. Calculated in C++: src/traffic_awareness.cpp."""
from foundation.native import load

_native = load('traffic_awareness')
relative = _native.relative
velocity = _native.velocity
closest = _native.closest
arriving = _native.arriving
arrival_priority = _native.arrival_priority
resumed_approach = _native.resumed_approach
TrafficAwareness = _native.TrafficAwareness
