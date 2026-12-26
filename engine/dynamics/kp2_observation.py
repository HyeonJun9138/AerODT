"""A KP-2 VDT sample as the AAM `actuator_observation` v1 (communication/external/actuator_observation.py).

The UAM single flight, the operations display and the AAM practice field read rotors and nacelles in that
form. A VDT flight reports the VDT airframe it flew under its own identity (`vdt_kp2` 1.0.0), never a
FastPhysics package's, so a reader can tell the two tiers apart (ADR 20261214_kp2a_dynamics_tiers).

C++: include/aerodt/engine/dynamics/kp2_observation.hpp.
"""
from foundation.native import load

_native = load('kp2_observation')
PACKAGE_ID, PACKAGE_VERSION, CONTROLLER_ID = _native.PACKAGE_ID, _native.PACKAGE_VERSION, _native.CONTROLLER_ID
actuator_observation = _native.actuator_observation
