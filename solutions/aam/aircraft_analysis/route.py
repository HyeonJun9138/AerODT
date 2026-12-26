"""Fly a single saved design through the existing AAM corridor.

The corridor supplies *demands*. Only measured 6-DOF positions, attitudes, rotor speeds and
energy are written to airborne frames. Taxi and charge retain the deck's planned ground motion.

Calculated in C++: include/aerodt/solutions/aam/aircraft_analysis/route.hpp.
"""
from foundation.native import load

_native = load("route")
estimate = _native.estimate
fly = _native.fly
