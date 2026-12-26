"""Conservative protected volumes for configured terminal flight paths: whether two of them come too close, and whether an
aircraft has left one. Calculated in C++: src/terminal_paths.cpp."""
from foundation.native import load

_native = load('terminal_paths')
segments = _native.segments
segment_distance = _native.segment_distance
conflict = _native.conflict
clear_of = _native.clear_of
