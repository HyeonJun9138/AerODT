"""Model Library: conservative parameters for building a publishable UAM day.

Calculated in C++, where the parameters and their evidence are described: include/aerodt/models/schedule_planning.hpp.
"""
from foundation.native import load

_native = load("schedule_planning")

SCHEMA_VERSION = _native.SCHEMA_VERSION
CALIBRATION_ID = _native.CALIBRATION_ID
DEFAULTS = _native.validate()
PHASE_MEAN_SECONDS = DEFAULTS["phase_mean_s"]
PHASE_FLOOR_SECONDS = DEFAULTS["phase_floor_s"]

validate = _native.validate
apply_phase_floors = _native.apply_phase_floors
event_specs = _native.event_specs


def defaults():
    """A detached copy safe for a caller to include in a result."""
    return validate()
