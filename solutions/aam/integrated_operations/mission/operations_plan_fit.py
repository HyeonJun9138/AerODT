"""Compare matching recorded milestones, without calibrating live planning. Calculated in C++: src/operations_plan_fit.cpp.

The diagnostics call that C++ directly. Here it takes the facts and the waits of operations_waits.
"""
from foundation.native import load

_native = load('operations_plan_fit')
analyze_plan_fit = _native.analyze_plan_fit
summarize_plan_fit = _native.summarize_plan_fit
