"""Compatibility import for the AAM hangar implementation."""
import sys

from solutions.aam.aircraft_analysis import hangar as implementation

sys.modules[__name__] = implementation
