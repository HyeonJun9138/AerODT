"""Compatibility import for the AAM pilot check implementation."""
import sys

from solutions.aam.aircraft_analysis import pilot_check as implementation

sys.modules[__name__] = implementation
