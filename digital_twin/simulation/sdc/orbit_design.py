"""Compatibility import for the satellite orbit design analysis."""
import sys

from solutions.satellite.orbit_design import analysis

sys.modules[__name__] = analysis
