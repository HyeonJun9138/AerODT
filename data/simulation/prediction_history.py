"""Bounded past feature samples. No ownership of current simulation state.

Kept and interpolated in C++ (data/simulation/include/aerodt/data/simulation/
prediction_history.hpp). ``entries`` is a picture of what is kept at the moment.
"""
from foundation.native import load

_native = load('prediction_history')
PredictionHistory = _native.PredictionHistory
ReceivedFlightHistory = _native.ReceivedFlightHistory
