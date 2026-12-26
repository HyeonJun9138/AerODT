"""Rank controller gains against independent, repeatable closed-loop flights.

The unchanged aircraft is always candidate zero. All candidates must face the
same commands, atmosphere, mass, actuator limits and cold start. No OEI credit
is inferred from these healthy-aircraft runs.

Calculated in C++: include/aerodt/solutions/aam/aircraft_analysis/tuning.hpp.
"""
from foundation.native import load

_native = load("tuning")
SCENES, PARAMETERS = _native.SCENES, _native.PARAMETERS
TRIALS, SEEDS = _native.TRIALS, _native.SEEDS
measure = _native.measure
guarded = _native.guarded
search = _native.search
