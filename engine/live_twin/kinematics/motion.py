"""How an aircraft state is carried forward between observations.

One home for the arithmetic: the current state, the predicted path and the C++
trajectories all use engine/live_twin/kinematics/src/kinematics_motion.cpp. The
two models (constant velocity, coordinated turn) are described in its header.
Pure functions in ECEF metres: no storage, transport or rendering here.
"""
from foundation.native import load

_native = load('kinematics_motion')

TURN_SIGN = _native.TURN_SIGN
NEGLIGIBLE_RATE_RAD_S = _native.NEGLIGIBLE_RATE_RAD_S
up_at = _native.up_at
turn_rate_between = _native.turn_rate_between
blend_turn_rate = _native.blend_turn_rate
advance_state = _native.advance_state
heading_after = _native.heading_after
