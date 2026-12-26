"""How a tiltrotor is flying right now: on its rotors, through the transition, or on the wing. Calculated in C++: src/flight_mode.cpp."""
from foundation.native import load

_native = load('flight_mode')
GROUND, ROTOR, TRANSITION, WING = MODES = _native.MODES
LABELS = _native.LABELS
ROTOR_TILT_DEG = _native.ROTOR_TILT_DEG
WING_TILT_DEG = _native.WING_TILT_DEG
GROUND_STAGES = _native.GROUND_STAGES
STAGE_TILT = _native.STAGE_TILT
tilt_for = _native.tilt_for
mode_of = _native.mode_of
label = _native.label
