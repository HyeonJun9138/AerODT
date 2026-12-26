"""Runway training procedures around the native fixed-wing flight. Calculated in C++: src/conventional_flight.cpp."""
from foundation.native import load

_native = load('conventional_flight')
ConventionalFlight = _native.ConventionalFlight
# What a touchdown may be before it is a crash: the sink the gear takes, how far a wing may be down and the nose.
HARD_LANDING_SINK_MPS = _native.HARD_LANDING_SINK_MPS
WING_STRIKE_ROLL_DEG = _native.WING_STRIKE_ROLL_DEG
NOSE_STRIKE_PITCH_DEG = _native.NOSE_STRIKE_PITCH_DEG
# The aircraft has taken off once it is this far above the ground.
LIFTED_HEIGHT_M = _native.LIFTED_HEIGHT_M
