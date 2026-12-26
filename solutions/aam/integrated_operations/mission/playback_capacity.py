"""How fast this computer can play the day, and the speed the day is played at.

Measured on the heartbeats the session reports, lowered on what they achieved, raised on what
their costs leave room for. Calculated in C++; the reasons are in
include/aerodt/solutions/aam/mission/playback_capacity.hpp.
"""
from foundation.native import load

_native = load('playback_capacity')
WINDOW_S = _native.WINDOW_S
WARMUP_S = _native.WARMUP_S
SETTLE_S = _native.SETTLE_S
BEHIND = _native.BEHIND
LOWER_AFTER_S = _native.LOWER_AFTER_S
RETRY_AFTER_S = _native.RETRY_AFTER_S
GAP_S = _native.GAP_S
DUTY = _native.DUTY
MAX_SLICE_S = _native.MAX_SLICE_S
VIEW_ENGINE_S = _native.VIEW_ENGINE_S
RAISE_AFTER_S = _native.RAISE_AFTER_S
LEVELS = _native.LEVELS
PlaybackCapacity = _native.PlaybackCapacity
