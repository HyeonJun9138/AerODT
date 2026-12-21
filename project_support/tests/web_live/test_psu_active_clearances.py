"""A long day's completed permits must not lengthen active-traffic queries."""
from digital_twin.simulation import psu_sequencing as psu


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
