"""Observed traffic -> bounded pilot intent. Calculated in C++: src/traffic_awareness.cpp.

And whether a departure would meet somebody who is in the air already: src/departure_conflict.cpp.
"""
from foundation.native import load

_native = load('traffic_awareness')
relative = _native.relative
velocity = _native.velocity
closest = _native.closest
arriving = _native.arriving
arrival_priority = _native.arrival_priority
_merge_priorities = _native.merge_priorities
resumed_approach = _native.resumed_approach
TrafficAwareness = _native.TrafficAwareness

_before_takeoff = load('departure_conflict')
climb_gap_at_bay = _before_takeoff.climb_gap_at_bay
approach_reaches_climb = _before_takeoff.approach_reaches_climb
climb_intersects_approach = _before_takeoff.climb_intersects_approach
departure_conflict = _before_takeoff.departure_conflict
