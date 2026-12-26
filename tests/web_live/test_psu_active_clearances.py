"""A long day's completed permits must not lengthen active-traffic queries."""
from engine.simulation import psu_sequencing as psu


def departure(service, name, now):
    return service.request_departure(flight_id=name, vertiport='V', fato='F', earliest_s=now, now_s=now)


def test_active_query_does_not_scan_completed_history():
    service = psu.PsuSequencer()
    for i in range(200):
        departure(service, str(i), i*100.)
        service.complete(str(i), psu.DEPARTURE, i*100.+1)
    active = departure(service, 'active', 30000.)
    history = service.clearances()
    assert len(history) == 201

    class NoHistoryScan(dict):
        def values(self):
            raise AssertionError('active query scanned completed permits')

    service._clearances = NoHistoryScan(service._clearances)
    assert service.clearances(active_only=True) == (active,)
    assert service.clearances(unreleased_only=True) == (active,)
    assert service.clearances(kind=psu.ARRIVAL, active_only=True) == ()
    service._clearances = dict(service._clearances)
    assert service.clearances() == history


def test_active_order_and_identity_follow_completion_forget_and_reset():
    service = psu.PsuSequencer()
    a = departure(service, 'A', 100.)
    b = service.request_arrival(flight_id='B', vertiport='W', fato='F', stand=None,
                               earliest_s=200., now_s=100., defer_stand=True)
    c = departure(service, 'C', 300.)
    assert service.clearances(active_only=True) == (a, b, c)
    # Rebooking edits the original permit and retains issuance order.
    assert departure(service, 'A', 101.) is a
    assert service.clearances(active_only=True) == (a, b, c)
    b.state = psu.REFUSED
    assert service.clearances(active_only=True) == (a, c)
    assert service.clearances(unreleased_only=True) == (a, b, c)
    b.state = psu.GRANTED
    assert service.clearances(kind=psu.ARRIVAL, active_only=True) == (b,)
    service.complete('A', psu.DEPARTURE, 500.)
    service.complete('A', psu.DEPARTURE, 501.)
    assert departure(service, 'A', 600.) is a
    assert service.clearances(active_only=True) == (b, c)
    assert service.clearance('A', psu.DEPARTURE) is a
    service.forget('B')
    assert service.clearances(active_only=True) == (c,)
    service.forget('missing')
    service.reset()
    assert service.clearances(active_only=True) == service.clearances() == ()


def test_a_flight_that_is_forgotten_gives_its_pad_back():
    service = psu.PsuSequencer()
    departure(service, 'A', 100.)
    service.request_arrival(flight_id='B', vertiport='V', fato='G', stand=None, earliest_s=200., now_s=100., defer_stand=True)
    service.forget('A')
    service.forget('B')
    assert not service.pad('V', 'F').slots and not service.pad('V', 'G').slots
    assert departure(service, 'C', 100.).cleared_s == 100.


def test_a_departure_that_asks_again_at_another_pad_has_a_permit_for_that_pad():
    service = psu.PsuSequencer()
    permit = departure(service, 'A', 100.)
    again = service.request_departure(flight_id='A', vertiport='V', fato='G', earliest_s=110., now_s=105.)
    assert again is permit and (permit.vertiport, permit.fato) == ('V', 'G')
    assert not service.pad('V', 'F').slots
    assert [slot[2] for slot in service.pad('V', 'G').slots] == ['A']
    service.complete('A', psu.DEPARTURE, 130.)
    assert not service.pad('V', 'G').slots


def test_a_departure_that_has_to_wait_for_another_pad_frees_the_first():
    service = psu.PsuSequencer()
    permit = departure(service, 'A', 100.)
    blockers = [{'flight_id': 'B', 'reason': 'waiting_arrival_priority'}]
    review = service.authorize_departure(flight_id='A', vertiport='V', fato='G', earliest_s=110., now_s=105., blockers=blockers)
    assert not review.granted and (permit.vertiport, permit.fato) == ('V', 'G')
    assert not service.pad('V', 'F').slots and not service.pad('V', 'G').slots
    assert departure(service, 'C', 105.).cleared_s == 105.


def test_a_departure_that_has_begun_keeps_its_pad():
    service = psu.PsuSequencer()
    permit = departure(service, 'A', 100.)
    service.mark_used('A', psu.DEPARTURE, 101.)
    assert service.request_departure(flight_id='A', vertiport='V', fato='G', earliest_s=110., now_s=105.) is permit
    assert permit.fato == 'F'
