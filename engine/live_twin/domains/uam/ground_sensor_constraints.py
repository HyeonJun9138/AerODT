"""Ground observations constrain the existing posterior, never simulator truth.

An explicit stop captures a candidate pose immediately and confirms it using
advancing observations. Retained measurements keep their original sample age.
Calculated in C++: src/ground_sensor_constraints.cpp.
"""
from functools import partial

from foundation.native import load
from models.uam_alignment import ALIGNMENT

constrain = partial(load('ground_sensor_constraints').constrain, ALIGNMENT)
