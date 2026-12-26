"""Bounded weighted least squares for many actuators: the rotor thrusts of a multirotor.

Calculated in C++. The method and what each weight means: include/aerodt/engine/control/wls_allocation.hpp.
"""
from foundation.native import load

allocate = load('wls_allocation').allocate
