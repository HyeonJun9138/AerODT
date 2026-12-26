"""The pads a waiting flight could use instead of the planned ones; src/fato_assignment.cpp has the rules.

The PSU compares the alternatives and selects one: nothing is decided here, and the route of an aircraft
that has left is not touched.
"""
from foundation.native import load

_native = load('fato_assignment')

# options(engine, flight) -> ([(flight, route), ...], [{'departure_fato', 'arrival_fato', 'reason'}, ...])
options = _native.options


def choose(available, psu, now, arrival_forecasts, blocked, *, entry_wait=None):
    """Compatibility wrapper; the PSU owns candidate ordering and selection."""
    return psu.select_departure_plan(available, now, arrival_forecasts, blocked,
                                     entry_wait=entry_wait)
