"""Landing assist: what a sweep of the landing sensors hands perception, and the pad it looks at.

The simulation fills these; the perception in ``intelligence.prediction.uam.landing_assist`` reads them.
Coordinates are the deck frame (ADR 20261123_uam_landing_assist): origin at the centre of the
touchdown and lift-off area (TLOF) on the deck surface, x along the vertiport heading, y to its
left, z up, in metres. C++: include/aerodt/engine/contracts/landing_assist.hpp.
"""
from foundation.native import load

_native = load('contracts_landing_assist')
PadGeometry = _native.PadGeometry
SensorSweep = _native.SensorSweep
