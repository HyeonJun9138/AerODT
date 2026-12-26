"""The departures and arrivals board for one deck. Calculated in C++: src/terminal_board.cpp."""
from foundation.native import load

_native = load('terminal_board')
AHEAD_S = _native.AHEAD_S
BEHIND_S = _native.BEHIND_S
BOARDING_OPENS_S = _native.BOARDING_OPENS_S
LATE_S = _native.LATE_S
DEPARTURE = _native.DEPARTURE
ARRIVAL = _native.ARRIVAL
board = _native.board
day_schedule = _native.day_schedule
waiting_by_gate = _native.waiting_by_gate
