"""Compatibility import for the AAM desain implementation."""
import sys

from solutions.aam.aircraft_design import desain as implementation

sys.modules[__name__] = implementation
