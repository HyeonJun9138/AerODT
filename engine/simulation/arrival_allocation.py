"""Another pad or stand for an arrival that has not begun its approach; src/arrival_allocation.cpp.

Observations are read, never repositioned. The engine asks in C++.
"""
from foundation.native import load

_native = load('arrival_allocation')

# review(engine, aircraft, now, ground_observations=None) -> whether something was changed
review = _native.review
