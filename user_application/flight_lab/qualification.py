"""Compatibility import for the AAM qualification implementation."""
import sys

from solutions.aam.aircraft_analysis import qualification as implementation


if __name__ == "__main__":
    implementation.main()
else:
    sys.modules[__name__] = implementation
