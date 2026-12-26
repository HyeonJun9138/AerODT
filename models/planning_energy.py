"""Representative preflight energy and gate-charge estimates for timetables. Calculated in C++: src/planning_energy.cpp."""
from foundation.native import load

from .uam_energy import energy_table

_native = load('planning_energy')
CALIBRATION_ID = _native.CALIBRATION_ID
charge_wait_s = _native.charge_wait_s


def estimate_kwh(seats, airborne_reference_s):
    """What a flight takes from the pack of the airframe that seats this many."""
    return _native.estimate_kwh(energy_table(), seats, airborne_reference_s)
