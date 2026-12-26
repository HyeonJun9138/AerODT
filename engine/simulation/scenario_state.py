"""The records of a flying day, kept in C++ (`scenario_state.hpp`): the aircraft and everything that hangs on one.

An `Aircraft` has attributes. What hangs on it - its hold, its instruction, its job on the ground, the people getting off -
reads and writes like a dict: `aircraft.hold['fix']`, `aircraft.instruction.get('action')`. A dict assigned in
its place becomes a new record, so whoever wants to change it afterwards goes on with what the aircraft now has.
"""
from foundation.native import load

_native = load('scenario_state')

Aircraft = _native.Aircraft
# When a flight that still stands at its gate comes to the entry of its destination, and when it has to leave for that.
EntryBooking = _native.EntryBooking
# A departure that has been checked and may still be withdrawn.
PreparedDeparture = _native.PreparedDeparture
# Which pads and stands an arrival has been looked at for, and when it is looked at again.
ArrivalReview = _native.ArrivalReview
# An empty list of events. Each line is one dict that stays as it was written.
log_lines = _native.log_lines
