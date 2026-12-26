"""Two holds a pilot can put on a button: keep this height, keep this spot. Calculated in C++: src/manual_hold.cpp."""
from foundation.native import load

_native = load('manual_hold')
ALTITUDE, POSITION, OFF = _native.ALTITUDE, _native.POSITION, _native.OFF
RELEASE, THROTTLE_RELEASE, AUTHORITY = _native.RELEASE, _native.THROTTLE_RELEASE, _native.AUTHORITY
CLIMB_LIMIT, GROUND_SPEED_LIMIT = _native.CLIMB_LIMIT, _native.GROUND_SPEED_LIMIT  # m/s
ENGAGE_SPEED_LIMIT = _native.ENGAGE_SPEED_LIMIT  # m/s
CLIMB_GAIN, CLIMB_TRIM = _native.CLIMB_GAIN, _native.CLIMB_TRIM
ManualHold = _native.ManualHold
