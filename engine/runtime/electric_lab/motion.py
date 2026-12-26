"""Deterministic six-degree-of-freedom design runtime, quaternion body to NED.

Independent of the compiled aircraft. Receives velocity demands, no geographic state
or stored plans. Calculated in C++: include/aerodt/engine/runtime/electric_lab_motion.hpp.
"""
from foundation.native import load

_native = load("electric_lab_motion")
attitude = _native.attitude
euler = _native.euler
ElectricFlight = _native.ElectricFlight
