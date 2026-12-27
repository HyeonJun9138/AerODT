"""Another pad or stand for an arrival that has not begun its approach; src/arrival_allocation.cpp.

Observations are read, never repositioned. The engine asks in C++.
"""
from foundation.native import load

_native = load('arrival_allocation')

# review(engine, aircraft, now, ground_observations=None) -> whether something was changed
review = _native.review


def candidate_route(engine, aircraft, fato, stand, cache):
    """(flight, route) to another pad and stand, None when no way leads there. `cache` keeps the answers a caller asks for."""
    key = fato, stand, aircraft.route.key
    if key not in cache:
        cache[key] = _native.candidate_route(engine, aircraft, fato, stand)
    return cache[key]
