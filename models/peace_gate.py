"""Seoul Olympic Park's World Peace Gate, shared by the mesh and the flight's contact test.

Metres from the centre of the registered roof, x across the entrance, y towards Peace Plaza. Calculated in C++: src/peace_gate.cpp.
"""
from foundation.native import load

_native = load('peace_gate')
NAME = _native.NAME
NORTH, EAST = _native.NORTH, _native.EAST
C, S = _native.C, _native.S
HALF_LENGTH, HALF_WIDTH, HEIGHT = _native.HALF_LENGTH, _native.HALF_WIDTH, _native.HEIGHT
AISLE, PIER_EDGE = _native.AISLE, _native.PIER_EDGE
SIDE_OPENING, SIDE_CLEARANCE = _native.SIDE_OPENING, _native.SIDE_CLEARANCE
BEAM_IN, BEAM_OUT, BEAM_BOTTOM, BEAM_TOP = _native.BEAM_IN, _native.BEAM_OUT, _native.BEAM_BOTTOM, _native.BEAM_TOP
HEARTH_RADIUS, HEARTH_HEIGHT = _native.HEARTH_RADIUS, _native.HEARTH_HEIGHT
edge = _native.edge
soffit = _native.soffit
crown = _native.crown
touches = _native.touches
