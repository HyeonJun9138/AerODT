"""Metrology of the fixed civilian library meshes, in their native length units.

Calculated in C++: include/aerodt/models/electric_lab/library_layout.hpp says what the measurements are, src/library_layout.cpp
holds them.
"""
from foundation.native import load

_native = load("library_layout")
MULTI, JOINED = _native.MULTI, _native.JOINED
CONFIG = _native.CONFIG  # shell: the airframe it fits
boom_fit = _native.boom_fit
dimensions = _native.dimensions
boom_offsets = _native.boom_offsets
stations = _native.stations
