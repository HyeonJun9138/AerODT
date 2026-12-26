"""Cheap, nominal route timing for PSU sequencing, never a flight controller. Calculated in C++: src/route_eta.cpp.

No runtime is created here. Distances, concurrent climb, speed changes, turns
and actuator transition time estimate an unimpeded flight. Live calls replace
the unflown first leg with the observed pose and velocity. Traffic clearance
and feasibility still belong to the existing PSU and actual native flight.
"""
from foundation.native import load
from models import vehicle_flight_models

_native = load('route_eta')
travel_time = _native.travel_time
EntryEstimates = _native.EntryEstimates


def remaining_seconds(route, policy, **observation):
    """Seconds to an exclusive phase boundary, from plan or observed state.

    `observation`: first_index, segment_index, position, velocity (north, east, down), heading, tilt_deg, end_index.
    """
    return _native.remaining_seconds(vehicle_flight_models.catalog(), route, policy, **observation)
