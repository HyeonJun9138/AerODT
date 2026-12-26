"""The battery: open-circuit voltage against state of charge and an internal resistance, as one pack.
Calculated in C++: src/multirotor_battery.cpp."""
from foundation.native import load

_native = load('multirotor_battery')
Battery = _native.Battery
