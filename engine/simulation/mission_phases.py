"""Mission Model: one flight's task sequence as geometry and time.

A `Phase` is one stretch of a flight (taxi, climb, cruise, hold, landing, ...)
with its path in absolute metres and its duration; a `Route` is the ordered
phases between two stands. Both are C++ objects (`mission_phases.hpp`): the
flight and everything that asks about it share one, and nobody changes one
that others can see.
"""
from foundation.native import load

_native = load('mission_phases')
_initial_bearing = load('geodesy').initial_bearing

Phase, Route = _native.Phase, _native.Route


def _bearing(a, b):
    """Degrees clockwise from north, from (lat, lon) `a` to `b`."""
    return _initial_bearing(a[0], a[1], b[0], b[1])
