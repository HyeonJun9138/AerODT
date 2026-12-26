"""The approach a scenario flies: a decelerating glide, a stop over the pad, a vertical descent.

A kinematic profile, not FastPhysics (ADR 20261123_uam_landing_assist). Calculated in C++: src/approach.cpp.
"""
from foundation.native import load

ApproachProfile = load('approach').ApproachProfile
