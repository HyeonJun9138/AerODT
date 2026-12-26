"""Three floating venues of Banpo Hangang Park: one shape for the mesh and the flight's contact test.

An island has NAME, NORTH, EAST, HEIGHT, heading, a, b and profile, pairs of (height, fraction of platform radius).
Calculated in C++: src/sebitseom.cpp.
"""
from foundation.native import load

_native = load('sebitseom')
Island = _native.Island
ISLANDS = _native.ISLANDS
