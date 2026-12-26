"""Observed terminal movements reserve intersecting route volumes.

Conservative on purpose: whoever leaves or reaches a pad claims the airspace its
route crosses there, and others whose way crosses it wait until the claim is
released. The claims and the geometry are C++ (`terminal_reservations.hpp`);
`claims` reads and writes like a dict by (flight, 'departure' or 'arrival').
"""
from foundation.native import load
from foundation.replaceable import ReplaceableMethods

_native = load('terminal_reservations')


class TerminalReservations(ReplaceableMethods, _native.TerminalReservations):
    """`blockers` and `acquire` may be replaced on an object."""

    def __init__(self, *rules, **more):
        super().__init__(*rules, **more)
        self._use_methods_of_class()
        self._no_new_attributes()
