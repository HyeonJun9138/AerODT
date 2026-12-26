"""Bounded past provider reports, never a copy of the current World state. Kept in C++: src/aircraft_prediction_history.cpp."""
from foundation.native import load

AircraftPredictionHistory = load('aircraft_prediction_history').AircraftPredictionHistory
