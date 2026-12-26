"""Per-facility resource authority and its PSU reporting boundary.

Each :class:`VertiportOperator` knows only its own facility.  The simulation
feeds it observed occupancy; operator actions feed it availability changes;
and every accepted change produces the same typed report that a remote ICD
adapter can serialize later.  It never reads aircraft geometry and never
sequences traffic.

Written in C++: src/vertiport_operator.cpp.
"""
from foundation.native import load
from foundation.native_seat import passes_on

_native = load('vertiport_operator')
REPORT_TTL_S = _native.REPORT_TTL_S
HEARTBEAT_S = _native.HEARTBEAT_S
VertiportOperator = _native.VertiportOperator


@passes_on
class VertiportOperators:
    """Directory that routes every command to the named facility operator."""

    def __init__(self, vertiports, *, report_ttl_s=REPORT_TTL_S):
        self.native_seat = _native.VertiportOperators(vertiports, report_ttl_s)

    def operator(self, vertiport_id):
        return self.native_seat.operator(vertiport_id)

    def subscribe(self, listener):
        self.native_seat.subscribe(listener)

    def publish_all(self, now_s=0.0):
        return self.native_seat.publish_all(now_s)

    def heartbeat(self, now_s):
        return self.native_seat.heartbeat(now_s)

    def reset_observations(self, now_s=0.0):
        return self.native_seat.reset_observations(now_s)

    def resource_ids(self, vertiport_id, kind):
        return self.native_seat.resource_ids(vertiport_id, kind)

    def recommend_arrival_gate(self, vertiport_id, offers, *, needs_charge, wants_charge, reserve_arrivals):
        return self.native_seat.recommend_arrival_gate(vertiport_id, offers, needs_charge, wants_charge, reserve_arrivals)

    def set_operational_state(self, vertiport_id, kind, identifier, state, *, now_s=None):
        return self.native_seat.set_operational_state(vertiport_id, kind, identifier, state, now_s)

    def observe_occupancy(self, vertiport_id, kind, identifier, occupant_id, *, now_s=None):
        return self.native_seat.observe_occupancy(vertiport_id, kind, identifier, occupant_id, now_s)

    def reserve(self, vertiport_id, kind, identifier, flight_id, *, expected_occupant=None,
                expected_revision=None, now_s=None):
        return self.native_seat.reserve(
            vertiport_id, kind, identifier, flight_id, expected_occupant, expected_revision, now_s)

    def release_reservation(self, vertiport_id, kind, identifier, flight_id=None, *, now_s=None):
        return self.native_seat.release_reservation(vertiport_id, kind, identifier, flight_id, now_s)

    def occupy_reserved(self, vertiport_id, kind, identifier, flight_id, occupant_id, *,
                        expected_revision=None, now_s=None):
        return self.native_seat.occupy_reserved(
            vertiport_id, kind, identifier, flight_id, occupant_id, expected_revision, now_s)
