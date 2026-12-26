"""What is on the terminal floor: the way in, screening, lounges, shops, board. Calculated in C++: src/terminal_plan.cpp."""
from foundation.native import load

_native = load('terminal_plan')
plan = _native.plan
LANE_M = _native.LANE_M
_rect = _native.rectangle
_contains = _native.contains
_overlap = _native.overlap
