"""Compatibility import for the AAM trials implementation."""
import sys

from solutions.aam.aircraft_analysis import trials as implementation

sys.modules[__name__] = implementation
