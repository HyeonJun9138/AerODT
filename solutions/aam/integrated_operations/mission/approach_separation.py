"""Bounded, level separation goals for a stopped, yielding approach. Calculated in C++: src/approach_separation.cpp.

The leader remains stopped. A follower may vacate only along a checked segment;
an already deficient separation must increase, never become a new crossing.
These are pilot goals, not edits to physical state or landing permissions.
"""
from foundation.native import load

_native = load('approach_separation')
clear_transfer = _native.clear_transfer
candidates = _native.candidates
