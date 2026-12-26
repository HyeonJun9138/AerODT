"""Which satellites are over the area on screen. Calculated in C++: src/visibility.cpp."""
from foundation.native import load

_native = load('visibility')
horizon_angle_deg = _native.horizon_angle_deg
separation_deg = _native.separation_deg
over_view = _native.over_view
