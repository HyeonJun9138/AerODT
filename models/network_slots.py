"""Timed resources for UAM timetable search. Times are relative to off-block. Calculated in C++: src/network_slots.cpp."""
from functools import lru_cache

from foundation.native import load

from . import schedule_planning
from .uam_energy import energy_table

_native = load('network_slots')
TAXI_GAP_S, JUNCTION_GAP_S, WAYPOINT_GAP_S = _native.TAXI_GAP_S, _native.JUNCTION_GAP_S, _native.WAYPOINT_GAP_S
ResourceBook = _native.ResourceBook
crossings = _native.crossings


class Network(_native.PlannedNetwork):
    """Reusable route geometry for one request. Bookings belong to each trial."""

    def __init__(self, layouts, network, timings, planning, *, visits=None):
        self.layouts, self.timings, self.visits = layouts, timings, visits
        self.planning = schedule_planning.validate(planning)
        self.points = {p['id']: (p['latitude'], p['longitude'])
                       for group in ('nodes', 'fatos') for p in network.get(group, ())
                       if 'latitude' in p and 'longitude' in p}
        super().__init__(layouts, self.points, timings, self.planning, energy_table(), visits)
        # The planner of integrated operations asks for the same few records again and again.
        self.profile = lru_cache(maxsize=None)(self._profile)
        self.leg = lru_cache(maxsize=8192)(self._leg)

    def _profile(self, origin, destination, index, seats, flight_model=None):
        return self.priced(self.timings[origin, destination][index], origin, destination, index, seats, flight_model)

    def _leg(self, origin, destination, stand, target, index, seats=4, skid=False, flight_model=None):
        """The option from this stand to that one with its times, and what it takes: (resource, begin, end) after off-block."""
        option = self.timings[origin, destination][index]
        return self.stand_to_stand(option, origin, destination, stand, target, index, seats, skid, flight_model)
