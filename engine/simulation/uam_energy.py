"""Read-only flight coupling: energy demand never changes propulsion or goals. Calculated in C++: src/simulation_uam_energy.cpp."""
from foundation.native import load
from models.uam_energy import charge_step  # noqa: F401  callers have always found it here as well

_native = load('simulation_uam_energy')
demand_kw = _native.demand_kw
BatteryState = _native.BatteryState
