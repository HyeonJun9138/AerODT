"""Local outdoor radio planning on a north-first grid of terrain and roof heights. Calculated in C++: src/radio_coverage.cpp."""
from foundation.native import load

_native = load('radio_coverage')
analyze = _native.analyze
validate_inputs = _native.validate_inputs
