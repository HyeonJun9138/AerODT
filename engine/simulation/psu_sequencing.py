"""PSU: who lands next, and who has to wait.

A flight plan says a flight will touch down at 06:48. Two of them saying that about the same pad is not a contradiction in a
spreadsheet, but it is one in the air. This is the part of the Provider of Services for UAM that resolves it: an arriving pilot
asks before starting the approach, the service answers with a landing number and the time it may touch down, and if that time
is later than the aircraft would have arrived, the aircraft has to hold.

All of it is C++: the seat and what each question means in `psu_seat.hpp`, this way of deciding in `psu_sequencing.hpp`, the
permits in `psu_permits.hpp`, the calendar of a pad in `pad_timeline.hpp`, stands and the operators' reports in
`stand_tables.hpp`. Here the questions have the names and defaults Python callers use. A permit, a calendar and the tuning are
the C++ objects themselves: whoever writes into one writes into the one everybody has.
"""
from dataclasses import dataclass

from foundation.native import load
from foundation.replaceable import ReplaceableMethods, refuse_replaced
from .holding_queue import HoldingQueue

_calendar, _tables, _permits, _native = map(load, ('pad_timeline', 'stand_tables', 'psu_permits', 'psu_sequencing'))

ARRIVAL, DEPARTURE = 'arrival', 'departure'
GRANTED, HOLDING, REFUSED = 'granted', 'holding', 'refused'

Tuning, PadTimeline = _calendar.Tuning, _calendar.PadTimeline
VertiportResourceMonitor = _tables.VertiportResourceMonitor
StandTimeline, ReportedStandResources = _tables.StandTimeline, _tables.ReportedStandResources
Clearance = _permits.Clearance

# The numbers this service was written with; pad_timeline.hpp says why.
_written = Tuning()
FATO_LANDING_SEPARATION_S = _written.landing_separation_s
FATO_MIXED_SEPARATION_S = _written.mixed_separation_s
MAXIMUM_HOLD_S = _written.maximum_hold_s


@dataclass(frozen=True)
class DepartureDecision:
    """The answer at one decision point of a departure. `blockers` are the rows that stood in the way."""

    state: str
    reason: str
    blockers: tuple = ()
    clearance: object = None

    @property
    def granted(self):
        return self.state == GRANTED


@dataclass(frozen=True)
class ArrivalCapacityDecision:
    """Whether one more landing leaves enough pads for the departures that are due."""

    state: str
    reason: str
    required: int = 0
    available_before: int = 0
    available_after: int = 0
    pending_departures: tuple = ()
    blocked_fatos: tuple = ()

    @property
    def granted(self):
        return self.state == GRANTED


class PsuSequencer(ReplaceableMethods, _native.PsuSequencer):
    """First come, first served, per vertiport.

    `stands` answers which stands a vertiport has, so an arrival can be given a different one when the planned stand is still
    occupied. Without it the service only sequences pads, which is still correct, just stricter.
    """

    def __init__(self, *, stands=None, now=0.0, tuning=None):
        super().__init__(stands, now, tuning)
        self._use_methods_of_class()
        self.waiting = HoldingQueue()
        self._no_new_attributes()

    def _use_methods_of_class(self):
        """The methods below only pass on, so C++ goes straight to its own. Those of a derived class stand in for them."""
        for name in self._replaceable_names:
            method = getattr(type(self), name)
            if method is not getattr(PsuSequencer, name):
                self._replace(name, method, True)

    @property
    def waiting(self):
        """Who waits in which bay. Another queue put here is the one C++ goes on with."""
        return self._queue

    @waiting.setter
    def waiting(self, queue):
        self._use_waiting(queue)
        self._queue = queue

    # ---- the day ----

    def attach_vertiports(self, commands, *, now_s=0.0):
        """From now on pads and stands are known from the reports of these operators alone (`resource_monitor`)."""
        refuse_replaced(ReportedStandResources)
        self._attach_vertiports(commands, now_s)
        return self

    def reset(self):
        self._reset()

    def statistics(self):
        """What waiting cost so far."""
        return self._statistics()

    # ---- permits ----

    def clearance(self, flight_id, kind=ARRIVAL):
        return self._clearance(flight_id, kind)

    def clearances(self, *, kind=None, active_only=False, unreleased_only=False):
        """In the order they were asked for. `active_only`: released ones and refused ones are left out."""
        return self._clearances_of(kind, active_only, unreleased_only)

    def mark_used(self, flight_id, kind, now_s):
        """The take-off has begun, or the aircraft has touched down."""
        self._mark_used(flight_id, kind, now_s)

    def complete(self, flight_id, kind, now_s):
        """The pad is clear of it."""
        return self._complete(flight_id, kind, now_s)

    # ---- departures ----

    def departure_blockers(self, *, flight_id, origin, fato, now_s, terminal_conflicts=(), pad_occupants=(),
                           adjacent_fatos=(), arrival_conflicts=(), predictive_arrivals=True, terminal_enabled=True,
                           distinct_fatos_separated=False, taxi_s=0., climb_s=0.):
        """What stands in the way of a departure, from what the engine has observed: new dicts, the caller's are not touched."""
        return self._departure_blockers(flight_id, origin, fato, now_s, terminal_conflicts, pad_occupants, adjacent_fatos,
                                        arrival_conflicts, predictive_arrivals, terminal_enabled, distinct_fatos_separated,
                                        taxi_s, climb_s)

    def assess_departure(self, *, flight_id, blockers=()):
        """The answer before a slot is asked for."""
        blockers = tuple(dict(item) for item in blockers)
        return DepartureDecision(*self._assess_departure(blockers), blockers)

    def authorize_departure(self, *, flight_id, vertiport, fato, earliest_s, now_s, blockers=(),
                            committed_arrival_conflict=False):
        """The final answer, with the slot; it never moves an aircraft."""
        blockers = tuple(dict(item) for item in blockers)
        state, reason, clearance = self._authorize_departure(flight_id, vertiport, fato, earliest_s, now_s, blockers,
                                                             committed_arrival_conflict)
        return DepartureDecision(state, reason, blockers, clearance)

    def request_departure(self, *, flight_id, vertiport, fato, earliest_s, now_s):
        return self._request_departure(flight_id, vertiport, fato, earliest_s, now_s)

    def defer_departure(self, flight_id, reason):
        """Gives back a slot that was not used."""
        return self._defer_departure(flight_id, reason)

    def select_departure_plan(self, available, now_s, arrival_forecasts, observe_blockers, *, entry_wait=None):
        """The best of the (flight, route) in `available`, and what speaks for it: (flight, route, assessment)."""
        return self._select_departure_plan(available, now_s, arrival_forecasts, observe_blockers, entry_wait)

    @staticmethod
    def bundle_order(candidates):
        """The order in which `departure_bundle` looks at ready departures."""
        return _native.bundle_order(candidates)

    @staticmethod
    def departure_bundle(flight_id, *, candidates, capacity, demand, ordered=None):
        """The ready departures that have to move together so that this one finds a stand; none when that is not possible.
        `ordered` are the candidates in the order of `bundle_order`, for a caller who has them already."""
        return _native.departure_bundle(flight_id, candidates if ordered is None else ordered, capacity, demand)

    def protect_departure_capacity(self, *, takeoff_fatos, dedicated_takeoff_fatos=(), unavailable_fatos=(),
                                   currently_blocked_fatos=(), candidate_blocked_fatos=(), pending_departures=(),
                                   reserve_ratio=.5, enabled=True, simultaneous_departure_capacity=None,
                                   candidate_already_committed=False, arrival_id=None):
        """Whether one more landing leaves enough pads for the departures that are due."""
        return ArrivalCapacityDecision(*self._protect_departure_capacity(
            takeoff_fatos, dedicated_takeoff_fatos, unavailable_fatos, currently_blocked_fatos, candidate_blocked_fatos,
            pending_departures, reserve_ratio, enabled, simultaneous_departure_capacity, candidate_already_committed,
            arrival_id))

    # ---- arrivals ----

    def request_arrival(self, *, flight_id, vertiport, fato, stand, earliest_s, now_s, stands=None, defer_stand=False):
        """A landing number, and when it may land: at or after `earliest_s`, when it would touch down if it flew straight in."""
        return self._request_arrival(flight_id, vertiport, fato, stand, earliest_s, now_s, stands, defer_stand)

    def refresh_arrivals(self, observations, now_s, *, buffer_s=12.0):
        """Books every arrival anew from how it flies now: {flight: {'eta_s', 'remaining_s', 'approach_ready', ...}}."""
        self._refresh_arrivals(observations, now_s, buffer_s)

    def reconsider_arrival(self, flight_id, now_s):
        """Looks again for a stand when the permit has none."""
        return self._reconsider_arrival(flight_id, now_s)

    def begin_approach(self, flight_id, now_s, *, headway_s=30.0, capacity=3):
        return self._begin_approach(flight_id, now_s, headway_s, capacity)

    def commit_final_arrival(self, flight_id, now_s):
        """From here on the pad is kept for this landing."""
        return self._commit_final_arrival(flight_id, now_s)

    def committed_arrival_conflict(self, *, vertiport, adjacent_fatos, needed_by_s):
        """Whether such a landing is due on one of the pads until then."""
        return self._committed_arrival_conflict(vertiport, adjacent_fatos, needed_by_s)

    def committed_arrival_earliest(self, *, vertiport, adjacent_fatos):
        """When the first of them is due: None without one, False when their times cannot be ordered. A caller who asks about
        one pad for many departures may keep this and compare, as long as no permit changes."""
        return self._committed_arrival_earliest(vertiport, adjacent_fatos)

    def assign_arrival_stand(self, flight_id, stand, now_s, reason, *, expected_departure=None):
        """`expected_departure` is the aircraft that still stands there and will have left."""
        return self._assign_arrival_stand(flight_id, stand, reason, expected_departure)

    def reassign_arrival(self, flight_id, fato, stand, eta_s, now_s, apply_route):
        """Another pad and stand of the same vertiport, or nothing at all: `apply_route()` tells whether the aircraft took the
        new route. No stand for an arrival that gets its stand after the touchdown."""
        return self._reassign_arrival(flight_id, fato, stand, eta_s, now_s, apply_route)

    def release_uncommitted_stand(self, flight_id):
        """Takes back a stand the arrival cannot use at present, so that another one can."""
        return self._release_uncommitted_stand(flight_id)

    # ---- pads and stands ----

    def pad(self, vertiport, fato):
        """The calendar of a pad."""
        return self._pad(vertiport, fato)

    def fato_usable(self, vertiport, fato, flight_id=None, now_s=None):
        return self._fato_usable(vertiport, fato, flight_id, now_s)

    def fato_occupants(self, now_s=None):
        """{(vertiport, pad): flight}, as the operators see them."""
        return self._fato_occupants(now_s)

    def take_stand(self, vertiport, stand, flight_id):
        self._take_stand(vertiport, stand, flight_id)

    def leave_stand(self, vertiport, stand, flight_id=None):
        self._leave_stand(vertiport, stand, flight_id)
