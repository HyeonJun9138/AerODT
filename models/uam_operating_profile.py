"""Model Library: how fast a UAM is flown, in the numbers a pilot would set. Calculated in C++: src/uam_operating_profile.cpp.

Speeds only, in knots and feet per minute. Nothing here builds a flight. It says how fast, and `flight_plan.py` reads it.
"""
from foundation.native import load

_native = load('uam_operating_profile')
SCHEMA_VERSION = _native.SCHEMA_VERSION
KNOT_MPS, FOOT_M, FPM_MPS = _native.KNOT_MPS, _native.FOOT_M, _native.FPM_MPS
DEFAULTS = _native.DEFAULTS
FIELDS = _native.FIELDS
FIELD_NAMES = tuple(field['name'] for field in FIELDS)
BY_NAME = {field['name']: field for field in FIELDS}
OURS = _native.OURS
SOURCE = _native.SOURCE
NOT_TAKEN = _native.NOT_TAKEN
defaults = _native.defaults
validate = _native.validate
transition_speed_kt = _native.transition_speed_kt
speeds = _native.speeds
by_phase = _native.by_phase
describe = _native.describe
