"""Gwanghwamun: one shape for the mesh and the flight's contact test. Calculated in C++: src/gwanghwamun.cpp."""
from foundation.native import load

_native = load('gwanghwamun')
NAME = _native.NAME
NORTH, EAST, HEIGHT = _native.NORTH, _native.EAST, _native.HEIGHT
HALF_WIDTH, HALF_DEPTH = _native.HALF_WIDTH, _native.HALF_DEPTH
# Across the facade, spring height, radius.
ARCHES = _native.ARCHES
# Half span, half depth, gallery floor, eave height and rise to ridge.
STOREYS = _native.STOREYS
OVERHANG_X, OVERHANG_Y = _native.OVERHANG_X, _native.OVERHANG_Y
touches = _native.touches
