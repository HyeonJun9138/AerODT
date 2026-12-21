"""Compatibility import for the AAM controller server implementation."""
import sys

from solutions.aam.aircraft_analysis import controller_server as implementation

sys.modules[__name__] = implementation
