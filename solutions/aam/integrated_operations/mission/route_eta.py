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


def entry_path(route, policy, **observation):
    """[(seconds, (latitude, longitude, altitude)), ...] of the points up to the beginning of the descent, from the observed state on.

    `observation` as for `remaining_seconds`, without `end_index`. Empty once the descent has begun.
    """
    return _native.entry_path(vehicle_flight_models.catalog(), route, policy, **observation)


def flown_path(route, policy, horizon_s, **observation):
    """[(seconds, (latitude, longitude, altitude)), ...] of the way its pilot will fly, second by second, for at most `horizon_s`.

    `observation` as for `remaining_seconds`; with `stops_at` it goes on to that place only.
    """
    return _native.flown_path(vehicle_flight_models.catalog(), route, policy, horizon_s, **observation)


def remaining_seconds(route, policy, **observation):
    """Seconds to an exclusive phase boundary, from plan or observed state.

    `observation`: first_index, segment_index, position, velocity (north, east, down), heading, tilt_deg, end_index.
    """
    return _native.remaining_seconds(vehicle_flight_models.catalog(), route, policy, **observation)
