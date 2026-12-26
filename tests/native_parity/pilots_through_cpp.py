"""The pilots of a day with C++ in between.

Whatever an engine asks of them goes through `engine::contracts::PilotSeat` and without the interpreter lock, as the C++ day engine
asks (communication/python/native_module/bindings/pilot_seat_checks.cpp). What is no part of the seat is asked directly.
"""
from foundation.native import load


class ThroughCpp:
    CALLER = load('pilot_seat_checks').PilotCaller

    def __init__(self, pilots):
        self.__dict__.update(pilots=pilots, seat=None, asked=None)

    @property
    def caller(self):
        """As an engine that begins to run: it asks which seat it is, and rules changed in place are told now."""
        seat = getattr(self.pilots, 'native_seat', None)
        if self.asked is None or seat is not self.seat:
            self.__dict__.update(seat=seat, asked=self.CALLER(self.pilots))
        return self.asked

    def __getattr__(self, name):
        return getattr(self.caller if hasattr(self.CALLER, name) else self.pilots, name)

    def __setattr__(self, name, value):
        setattr(self.pilots, name, value)

    def estimate_many(self, requests, on_progress=None):
        """The seat only prepares the answers: who wants them asks for one after the other."""
        self.caller.estimate_many(requests, on_progress)
        return [self.caller.cached_entry_estimate(route, heading) for route, heading in requests]

    def remaining_route_estimate(self, route, *, policy=None, **observed):
        """The seat is always told by which rules."""
        return self.caller.remaining_route_estimate(route, policy=self.pilots.policy if policy is None else policy, **observed)
