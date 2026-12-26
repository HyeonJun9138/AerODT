"""Time a taxi path over an imported vertiport's directed, metre-based deck. Calculated in C++: src/route_surface.cpp."""
from foundation.native import load

_native = load('route_surface')
gate_ids = _native.gate_ids
Surface = _native.Surface
