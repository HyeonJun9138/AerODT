"""Compatibility import for the AAM route implementation."""
import sys

from solutions.aam.aircraft_analysis import route as implementation

sys.modules[__name__] = implementation
