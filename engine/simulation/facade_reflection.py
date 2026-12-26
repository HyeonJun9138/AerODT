"""Finite vertical-wall image-source reflections for a single selected radio link. Calculated in C++: src/facade_reflection.cpp."""
from foundation.native import load

reflected_paths = load('facade_reflection').reflected_paths
