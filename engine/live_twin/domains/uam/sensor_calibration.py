"""Receiver-side inverse calibration. Never reads Physical truth or rewrites raw records.

Calculated in C++: src/uam_sensor_calibration.cpp.
"""
from foundation.native import load
from models.sensor_calibration import KNOWN_BIAS, MODEL

_calibration = load('uam_sensor_calibration').SensorCalibration(MODEL, KNOWN_BIAS)
calibrate_record = _calibration.calibrate_record
calibration_detail = _calibration.calibration_detail
