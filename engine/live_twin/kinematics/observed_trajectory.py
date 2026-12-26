"""Bounded aircraft projection from the active estimation model, for the web and the tests.

Calculated in C++ (engine/live_twin/kinematics/src/observed_trajectory.cpp).
"""
from foundation.native import load

_native = load('observed_trajectory')

PREDICTION_STEP_SECONDS = _native.PREDICTION_STEP_SECONDS
MAX_PREDICTION_POINTS = _native.MAX_PREDICTION_POINTS
PREDICTION_LEAD_SECONDS = _native.PREDICTION_LEAD_SECONDS
aircraft_trajectory = _native.aircraft_trajectory
# The place at one moment between the points of a path or of a recorded track.
_at = _native.position_at
