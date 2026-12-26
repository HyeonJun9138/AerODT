"""Read-only instruction intervals; these are not pad occupancy or causal loss. Calculated in C++: src/operations_waits.cpp.

The diagnostics call that C++ directly. Here its steps can be taken one at a time: what a step answers reads like a dict and is
what the next step takes. A change of such a dict does not reach the calculation.
"""
from foundation.native import load

_native = load('operations_waits')
prepare_facts = _native.prepare_facts
analyze_waits = _native.analyze_waits
summarize_waits = _native.summarize_waits
