"""Passengers through a vertiport terminal, against the aircraft schedule the deck works to. Calculated in C++:
src/terminal_flow_floor.cpp (the ways over the floor), src/terminal_flow_run.cpp (what each passenger does), src/terminal_flow.cpp
(the runs and what is reported of them)."""
from foundation.native import load

_native = load('terminal_flow')
concourse = _native.concourse
simulate = _native.simulate
Floor = _native.Floor

GRID_M = _native.GRID_M
GRID_COARSE_M = _native.GRID_COARSE_M
MAX_REPLICATIONS = _native.MAX_REPLICATIONS
STATES = _native.STATES
