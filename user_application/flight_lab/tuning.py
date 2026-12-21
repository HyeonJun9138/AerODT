"""Compatibility import for the AAM tuning implementation."""
import sys

from solutions.aam.aircraft_analysis import tuning as implementation

sys.modules[__name__] = implementation
