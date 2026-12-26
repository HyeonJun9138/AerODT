"""Point samples and exact grid maxima for the operating area's read-only terrain. Calculated in C++: src/operations_elevation.cpp."""
from foundation.native import load

OperationsElevation = load('operations_elevation').OperationsElevation
