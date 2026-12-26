"""Stand-ins for the five simulation models other teams supply. Calculated in C++: src/standin_models.cpp.

Each fills one seat of engine/contracts/sdc.py with the simplest model that makes the
verification environment run end to end: a circular orbit with a battery, links decided by
geometry, scenes that are descriptions rather than pictures. They are placeholders with
stated rules, not the programme's models, and every run records that it used them.
"""
from foundation.native import load

_native = load('standin_models')
StandInSatelliteModel = _native.StandInSatelliteModel
StandInCommunicationModel = _native.StandInCommunicationModel
StandInObservationModel = _native.StandInObservationModel
StandInResourceModel = _native.StandInResourceModel
StandInMissionExecutionModel = _native.StandInMissionExecutionModel
# One model for each seat, as the configuration names them.
build_models = _native.build_models
