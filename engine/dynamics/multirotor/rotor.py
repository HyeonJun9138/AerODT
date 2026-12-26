"""Fixed-pitch rotors and their motors, every rotor of the aircraft in one call. Calculated in C++: src/rotor.cpp."""
from foundation.native import load

_native = load('rotor')
RotorSet = _native.RotorSet
MotorSet = _native.MotorSet
