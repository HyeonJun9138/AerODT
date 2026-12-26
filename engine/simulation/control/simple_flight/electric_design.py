"""Velocity/attitude cascade and geometry-dependent mixer for electric design studies.

Calculated in C++: include/aerodt/engine/control/electric_design.hpp.
"""
from foundation.native import load

_native = load("electric_design")
clip = _native.clip
wrap = _native.wrap
smooth = _native.smooth
tune = _native.tune
DesignController = _native.DesignController
