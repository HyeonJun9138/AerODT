"""Passenger targets from complete trial timetables. Calculated in C++: include/aerodt/models/timetable_capacity.hpp."""
from foundation.native import load

_native = load("timetable_capacity")

percentage = _native.percentage
probe_sizes = _native.probe_sizes
hourly = _native.hourly
target_count = _native.target_count
limits = _native.limits
describe = _native.describe
