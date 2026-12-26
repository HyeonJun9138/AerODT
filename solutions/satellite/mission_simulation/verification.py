"""Test and verification of an SDC run: performance figures from the run's record, and each
requirement judged against them. Calculated in C++: src/verification.cpp.

A figure with nothing behind it is not a pass. Every figure carries how many samples it
was computed from, and a requirement whose figure has none is INVALID, not PASS. A
requirement about execution targets is not applicable (NA) to a run that has none.
"""
from foundation.native import load

_native = load('satellite_verification')
PASS, FAIL, INVALID, NOT_APPLICABLE = _native.PASS, _native.FAIL, _native.INVALID, _native.NOT_APPLICABLE
TARGET_KPIS = _native.TARGET_KPIS
# Performance figures of a run. `facts` is what the run recorded (SdcRun.facts).
figures = _native.figures
judge = _native.judge
# Figures, each requirement's verdict, and the verdict of the run as a whole.
evaluate = _native.evaluate


def now_s(facts):
    return facts['time_s']
