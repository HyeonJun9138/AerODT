"""Local rotor clearance and quasi-steady, constant-power ground effect (SI, FRD). Calculated in C++: src/rotor_ground.cpp."""
from foundation.native import load

_native = load('rotor_ground')
thrust_gain = _native.thrust_gain
disk_height = _native.disk_height
disk_gain = _native.disk_gain
