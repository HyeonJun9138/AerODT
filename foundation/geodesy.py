"""WGS84/ECEF coordinates in metres; unrelated to the native UAM NED frame. Calculated in C++: src/geodesy."""
from foundation.native import load

A = 6378137.0
E2 = 6.69437999014e-3

_native = load('geodesy')
to_ecef = _native.to_ecef
from_ecef = _native.from_ecef
velocity_ecef = _native.velocity_ecef
