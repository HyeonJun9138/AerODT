"""User-selected manoeuvres. Only the runtime advances aircraft state.

Calculated in C++: include/aerodt/solutions/aam/aircraft_analysis/trials.hpp says what is flown and how it is graded.
"""
from foundation.native import load

_native = load("trials")
CASES = _native.CASES
conditions = _native.conditions
trial_wind = _native.trial_wind
examine = _native.examine
trial = _native.trial
recommend = _native.recommend
auto_tune = load("tuning").auto_tune
