"""Validation for the optional actuator_observation v1 wire extension. Calculated in C++: src/external_actuator_observation.cpp."""
from foundation.native import load

validate_actuator_observation = load('external_actuator_observation').validate_actuator_observation
