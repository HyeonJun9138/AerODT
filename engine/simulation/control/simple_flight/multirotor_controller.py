"""Velocity references, attitude and an all-rotor thrust allocation for a fixed-pitch multirotor.

The law is C++: include/aerodt/engine/control/multirotor_controller.hpp describes it. `AttitudeLaw(inertia)` is its own law for
the attitude; an object with the same `torque(errors, rate_goal, rates, gains)` can be passed in its place.
"""

from foundation import native

_native = native.load("multirotor_controller")
AttitudeLaw = _native.AttitudeLaw
MultirotorController = _native.MultirotorController
