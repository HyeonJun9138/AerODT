"""Fast pre-dispatch estimates from native phases, never a flight clearance. Calculated in C++: src/rotation_estimate.cpp."""
from foundation.native import load

from .uam_energy import energy_table

_native = load('rotation_estimate')
CALIBRATION_ID = _native.CALIBRATION_ID
WAIT_ALLOWANCE_S = _native.WAIT_ALLOWANCE_S
WAIT_IN_PACK_S = _native.WAIT_IN_PACK_S
geometry = _native.geometry
block_seconds = _native.block_seconds


def load_factor(seats, passengers):
    """The energy in the air with this many people on board, as a share of what a full cabin takes."""
    return _native.load_factor(energy_table(), seats, passengers)


def loaded_cost(leg, seats, passengers):
    """The state of charge to leave with and the energy taken, for a leg that `estimate` has priced."""
    return _native.loaded_cost(energy_table(), leg, seats, passengers)


def estimate(leg, shape, seats, flight_model=None):
    """The leg with the times and the energy to expect on a way of this `geometry`. Longer authored times stay."""
    return _native.estimate(energy_table(), leg, shape, seats, flight_model)
