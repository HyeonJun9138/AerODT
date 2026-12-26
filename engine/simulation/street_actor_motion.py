"""Time-parametrized motion along a closed street or pavement, in metres and seconds. Calculated in C++: src/street_actor_motion.cpp."""
from foundation.native import load

_native = load('street_actor_motion')
# Longitudinal acceleration, braking, lateral acceleration, path smoothing
# half-length, and dwell at a designated stop. These are urban scenario parameters.
LIMITS = _native.LIMITS
StreetMotion = _native.StreetMotion
