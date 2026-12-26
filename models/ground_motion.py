"""Conservative taxi preview geometry and timing, not tyre/contact dynamics. Calculated in C++: src/ground_motion.cpp."""
from foundation.native import load

_native = load('ground_motion')
ACCEL_MPS2 = _native.ACCEL_MPS2
LATERAL_MPS2 = _native.LATERAL_MPS2
CORNER_TRIM_M = _native.CORNER_TRIM_M
YAW_RATE_DPS = _native.YAW_RATE_DPS
TAXI_START_STOP_HOLD_S = _native.TAXI_START_STOP_HOLD_S
turn_delta = _native.turn_delta
prepare = _native.prepare
heading_at = _native.heading_at
align_start = _native.align_start
at = _native.at
time_at_distance = _native.time_at_distance
advance = _native.advance
prepare_pushback = _native.prepare_pushback
