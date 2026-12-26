"""Low order force model for pre-flight comparisons. Not a rotor wake CFD solver.

Calculated in C++: include/aerodt/engine/simulation/electric_loads.hpp.
"""
from foundation.native import load

_native = load("electric_loads")
polar = _native.polar
aero_loads = _native.aero_loads
power = _native.power
available = _native.available


def sweep(d, report, speed, alpha):
    # The screen gets back the numbers it asked for: 61 stays 61.
    return {**_native.sweep(d, report, speed, alpha), "speed": speed, "alpha": alpha}
