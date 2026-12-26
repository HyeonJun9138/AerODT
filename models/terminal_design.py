"""A vertiport's passenger floor as it is drawn in the studio. Calculated in C++: src/terminal_design.cpp (what may stand on it, how
people use it, what is wrong with it) and src/terminal_design_layouts.cpp (the floors the program lays out itself)."""
from foundation.native import load

_native = load('terminal_design')
validate = _native.validate
check = _native.check
template = _native.template
fit = _native.fit
describe = _native.describe
footprint = _native.footprint
service_point = _native.service_point
queue_slot = _native.queue_slot

KINDS = _native.KINDS
