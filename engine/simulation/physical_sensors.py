"""Scheduled synthetic sensors over native observations, never aircraft state ownership.

NED navigation, FRD body axes. IMU is specific force and body angular rate;
AHRS is an emulated onboard attitude solution, not a second raw IMU.
Calculated in C++: src/physical_sensors.cpp.
"""
from foundation.native import load
from models.sensor_calibration import KNOWN_BIAS

_native = load('physical_sensors')
body_from_ned = _native.body_from_ned


class PhysicalSensors(_native.PhysicalSensors):
    """The sensors of one aircraft for one flight. The same seed gives the same readings."""

    def __init__(self, model, seed=42):
        super().__init__(model, seed, KNOWN_BIAS)
