"""The landing judgement drawn from the grid: is the pad clear, how sure, and what to advise.

Advice for the cabin display; it commands nothing. Calculated in C++: src/pad_guidance.cpp, with the reasons in
include/aerodt/intelligence/prediction/landing_assist/pad_guidance.hpp.
"""
from foundation.native import load

_native = load('pad_guidance')
STALE_S = _native.STALE_S
PadAreas = _native.PadAreas
PadStatusFilter = _native.PadStatusFilter
advice = _native.advice
pad_status = _native.pad_status
sensing = _native.sensing
strong_evidence = _native.strong_evidence
