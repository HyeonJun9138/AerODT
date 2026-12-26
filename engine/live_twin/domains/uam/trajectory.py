"""Bounded, deterministic UAM intent prediction. This does not run the pilot.

Calculated in C++ (engine/live_twin/domains/uam/src/uam_trajectory.cpp): starts
with measured velocity, approaches route guidance with bounded changes, and
stops at the currently granted hold/terminal target.
"""
from foundation.geodesy import to_ecef as _ecef  # noqa: F401 - the tests place their aircraft with it
from foundation.native import load

_native = load('uam_trajectory')

MAX_SECONDS = _native.MAX_SECONDS
LEAD_SECONDS = _native.LEAD_SECONDS
MAX_POINTS = _native.MAX_POINTS
STEP_SECONDS = _native.STEP_SECONDS
uam_trajectory = _native.uam_trajectory
