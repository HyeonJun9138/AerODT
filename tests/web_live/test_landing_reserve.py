import pytest

from engine.simulation import arrival_allocation, psu_sequencing
from solutions.aam.integrated_operations.mission import traffic_awareness
from tests.web_live.test_arrival_allocation import setup


def permit(key='red', *, site='V1', pad='F2', now=0., book=None):
    book = book or psu_sequencing.PsuSequencer()
    c = book.request_arrival(flight_id=key, vertiport=site, fato=pad, stand='G1',
                             earliest_s=now+100, now_s=now, defer_stand=True)
    return book, c


def observed(direct=25., eta=100., **kwargs):
    return dict(unimpeded_touchdown_soc_pct=direct, hold_soc_pct_per_s=.08,
                reserve_soc_pct=20., critical_soc_pct=10., eta_s=eta, remaining_s=100., **kwargs)


def test_clear_approach_retains_ordinary_order_without_a_low_projection():
    book, c = permit()
    assert not book.reserve_priority.assess(c, observed(), 0.)
    assert book.reserve_priority.level('red') == 0
    assert not book.reserve_priority.assess(c, observed(8., manual=True), 0.)
    assert not book.reserve_priority.assess(c, observed(float('nan')), 0.)
    assert not book.reserve_priority.assess(c, {'estimated_pct': 0.}, 0.)
    assert book.reserve_priority.level('red') == 0


def test_charge_at_the_stand_includes_pending_wait_and_ground_movement():
    book, c = permit()
    c.arrival_forecast = {'expected_wait_s': 60.}
    action = book.reserve_priority.assess(c, observed(25., gate_cost_pct=.3), 1.)
    assert action['level'] == 'priority'
    assert action['touchdown_soc_pct'] == pytest.approx(20.2)
    assert action['stand_soc_pct'] == pytest.approx(19.9)
    assert action['wait_s'] == 60.
    assert book.reserve_priority.assess(c, observed(14., gate_cost_pct=.3), 2.)['level'] == 'emergency'
    assert book.reserve_priority.assess(c, observed(18.), 3.) is None
    assert book.reserve_priority.level('red') == 2
    book.mark_used('red', psu_sequencing.ARRIVAL, 101.)
    assert book.reserve_priority.level('red') == 0
    assert not book.reserve_priority.assess(c, observed(0.), 103.)


def test_an_overlapping_arrival_yields_only_before_its_approach():
    book, c = permit()
    _, other = permit('other', pad='F2', book=book)
    _, far = permit('far', site='V2', book=book)
    p = book.reserve_priority
    data = {'red': observed(18.), 'other': observed(), 'far': observed()}
    p.assess(c, data['red'], 1.)
    assert p.precedence([other, far, c], data, 90.) == {'other': 'red'}
    assert p.precedence([c, other, far], data, 90.) == {'other': 'red'}
    data['other']['eta_s'] = 10.
    assert not p.precedence([other, c], data, 90.)
    data['other']['eta_s'] = 103.
    data['red']['approach_ready'] = False
    assert not p.precedence([other, c], data, 90.)
    data['red']['approach_ready'] = True
    other.approach_started_s = 1.
    assert not p.precedence([other, c], data, 90.)
    book.reset()
    assert p.level('red') == 0


def test_priority_cannot_displace_vertical_flight_or_an_actual_pad_owner():
    book, c = permit()
    c.final_authorized_s = 5.
    assert not book.reserve_priority.assess(c, observed(4.), 6.)
    normal = dict(aircraft_id='A', approach_started_s=5., route_phase='descent', sequence=1,
                  requested_s=1., phase='descent', arrival_fato='F2', destination='V1')
    emergency = dict(normal, aircraft_id='B', reserve_level=2, sequence=2, approach_started_s=None)
    priority = dict(emergency, aircraft_id='C', reserve_level=1)
    for other in (dict(normal, final_authorized_s=5.), dict(normal, route_phase='landing')):
        assert traffic_awareness.arrival_priority(other) < traffic_awareness.arrival_priority(emergency)
    assert (traffic_awareness.arrival_priority(emergency) < traffic_awareness.arrival_priority(priority)
            < traffic_awareness.arrival_priority(normal))


def test_identical_no_risk_keeps_the_deferred_gate_rule(setup):
    e, a, calls = setup
    a.clearance.deferred_stand = True
    a.clearance.stand = None
    e.policy['psu']['assign_gate_after_touchdown'] = True
    assert not arrival_allocation.review(e, a, e.time_s)
    assert not calls


def test_low_arrival_can_move_without_acquiring_a_gate(setup):
    e, a, calls = setup
    owner = a.flight['flight_id']
    filed = dict(e.flights[owner])
    c = a.clearance
    e.psu._stands.unreserve(c.vertiport, c.stand, owner)
    c.deferred_stand = True
    c.stand = None
    e.policy['psu']['assign_gate_after_touchdown'] = True
    e.psu.reserve_priority.assess(c, observed(8.), e.time_s)
    number = c.sequence
    assert arrival_allocation.review(e, a, e.time_s)
    assert calls and c.fato != 'F1' and c.sequence == number
    assert c.stand is None and c.deferred_stand
    assert all(e.psu._stands.reservation(c.vertiport, key) != owner
               for key in e._stands_of(c.vertiport))
    assert a.flight['arrival_fato'] == c.fato == a.route.arrival['fato']
    assert e.flights[owner] == filed


@pytest.mark.parametrize('error', [False, True])
def test_refused_replacement_leaves_both_pad_timelines_intact(error):
    book, c = permit()
    book.reserve_priority.assess(c, observed(7.), 0.)
    old, new = book.pad('V1', 'F2'), book.pad('V1', 'F4')
    new.hold(350., 90., 'other', psu_sequencing.ARRIVAL)
    before = (list(old.slots), list(new.slots))
    def refuse():
        if error:
            raise RuntimeError('pilot refused')
        return False
    if error:
        with pytest.raises(RuntimeError, match='pilot refused'):
            book.reassign_arrival('red', 'F4', None, 120., 1., refuse)
    else:
        assert not book.reassign_arrival('red', 'F4', None, 120., 1., refuse)
    assert before == (old.slots, new.slots)
    assert c.stand is None and c.fato == 'F2'


def reserve_bay(e, a, soc=8.):
    """Match the day planner's bay inserted before the surveyed final."""
    c = a.clearance
    e.psu._stands.unreserve(c.vertiport, c.stand, c.flight_id)
    e.policy['psu']['assign_gate_after_touchdown'] = True
    c.deferred_stand, c.stand = True, None
    e.psu.reserve_priority.assess(c, observed(soc), e.time_s)
    descent = a.route.phases[a.route.descent_index]
    descent.detail['psu_rejoin'] = descent.points[-1]
    bay = e.psu.waiting.reservations[c.flight_id]
    bay['rejoin'] = descent.points[-1]
    a.telemetry['segment_index'] = 0
    return c, bay, descent


@pytest.mark.parametrize('started', [False, True])
def test_deferred_bay_keeps_entry_and_live_target_and_changes_only_remaining_legs(setup, started):
    e, a, calls = setup
    c, bay, old = reserve_bay(e, a)
    if started:
        c.approach_started_s = e.time_s - 10.
        e._terminal.acquire(a.flight, e._arrival_authority_route(a.route), 'arrival')
    initial = tuple(old.points[:old.detail['psu_bay_leg'] + 2])
    pose = a.latitude, a.longitude, a.altitude
    assert arrival_allocation.review(e, a, e.time_s)
    path = a.route.phases[a.route.descent_index]
    assert tuple(path.points[:len(initial)]) == initial
    assert path.detail['psu_rejoin'] == bay['rejoin'] == path.points[len(initial)]
    assert calls and c.fato != 'F1' and c.stand is None
    assert c.final_authorized_s is None
    assert (a.latitude, a.longitude, a.altitude) == pose
    assert not arrival_allocation.review(e, a, e.time_s + 1.)


@pytest.mark.parametrize('forbid', ['manual', 'final', 'vertical', 'ground', 'native', 'active'])
def test_emergency_does_not_invalidate_live_authority_or_bypass_checks(setup, forbid):
    e, a, calls = setup
    c, bay, old = reserve_bay(e, a)
    c.approach_started_s = e.time_s - 10.
    if forbid == 'manual':
        a.external = {'manual': True}
    if forbid == 'final':
        c.final_authorized_s = e.time_s
    if forbid == 'vertical':
        a.telemetry['guidance'] = {'available': True, 'landing_yaw_mutable': False}
    if forbid == 'ground':
        e._holding_leg_clear = lambda *_: False
    if forbid == 'native':
        e.pilots.replace_arrival = lambda *args: False
    if forbid == 'active':
        e._active_pads[(c.vertiport, c.fato)] = c.flight_id
    prior = dict(bay)
    assert not arrival_allocation.review(e, a, e.time_s)
    assert not calls and c.fato == 'F1' and c.stand is None
    assert prior == bay and a.route.phases[a.route.descent_index] is old


def test_traffic_on_the_ground_now_does_not_keep_a_landing_off_a_free_pad(setup):
    """It gets its stand after the touchdown: whoever taxies there now has gone by then."""
    e, a, calls = setup
    c, _, _ = reserve_bay(e, a)
    e._gate_path_blockers = lambda *args, **kwargs: ['crossing']
    assert arrival_allocation.review(e, a, e.time_s)
    assert calls and c.fato != 'F1' and c.stand is None


def test_priority_protects_only_competing_pad_slots():
    book, c = permit()
    _, parallel = permit('parallel', pad='F4', book=book)
    _, same = permit('same', book=book)
    p = book.reserve_priority
    data = {'red': observed(3.), 'parallel': observed(), 'same': observed()}
    p.assess(c, data['red'], 0.)
    assert p.precedence([same, parallel, c], data, 90.) == {'same': 'red'}


def test_emergency_precedes_priority_for_a_shared_slot_and_keeps_physical_interlock():
    book, c = permit()
    _, other = permit('other', book=book)
    p = book.reserve_priority
    data = {'red': observed(17.), 'other': observed(8.)}
    p.assess(c, data['red'], 0.)
    p.assess(other, data['other'], 0.)
    assert p.precedence([other, c], data, 90.) == {'red': 'other'}
    condition = dict(takeoff_fatos=['F2', 'F4'], pending_departures=['next'],
                     candidate_blocked_fatos=['F2'], currently_blocked_fatos=['F4'])
    assert not book.protect_departure_capacity(**condition, arrival_id='red').granted
    assert book.protect_departure_capacity(**condition, arrival_id='other').granted
    condition.update(currently_blocked_fatos=['F2'], simultaneous_departure_capacity=0)
    assert not book.protect_departure_capacity(**condition, arrival_id='other').granted


def test_after_bay_no_rejoin_or_return_to_previous_pad_even_during_a_hold(setup):
    e, a, calls = setup
    c, _, path = reserve_bay(e, a)
    c.approach_started_s = e.time_s - 40.
    a.telemetry['segment_index'] = path.detail['psu_bay_leg'] + 1
    assert a.telemetry['segment_index'] < len(path.points)-1
    before = tuple(path.points)
    assert not arrival_allocation.review(e, a, e.time_s)
    assert arrival_allocation.candidate_route(e, a, 'F2', 'G2', {}) is None
    assert not calls and c.fato == 'F1' and tuple(path.points) == before


def test_pad_change_must_leave_positive_energy_through_taxi(setup):
    e, a, calls = setup
    c, _, _ = reserve_bay(e, a)
    a.energy.soc_pct = 0.1
    assert not arrival_allocation.review(e, a, e.time_s)
    assert not calls and c.fato == 'F1'


def test_two_emergencies_merge_by_hold_budget_including_taxi_even_after_approach():
    book, first = permit('first', pad='F4')
    _, next_in = permit('next', pad='F2', book=book)
    p = book.reserve_priority
    first.approach_started_s, next_in.approach_started_s = 1., 5.
    p.assess(first, observed(9.9), 10.)
    next_in.arrival_forecast = {'expected_wait_s': 190.8}
    p.assess(next_in, observed(10., gate_cost_pct=.6), 13.)
    assert p.deadline('next') < p.deadline('first')
    def row(c):
        return dict(aircraft_id=c.flight_id, destination=c.vertiport, arrival_fato=c.fato,
                    sequence=c.sequence, phase='descent', route_phase='descent',
                    approach_started_s=c.approach_started_s, reserve_level=p.level(c.flight_id),
                    reserve_deadline_s=p.deadline(c.flight_id), latitude_deg=35., longitude_deg=129.,
                    altitude_m=200., heading_deg=0., speed_mps=5.)
    leader = row(first)
    urgent = dict(row(next_in), latitude_deg=35.0013, heading_deg=180.)
    for pair in ([urgent, leader], [leader, urgent]):
        result = traffic_awareness.TrafficAwareness().commands(pair, {}, 14.)
        assert result['next']['action'] == 'monitor'
        assert result['first']['action'] == 'yield'
    assert traffic_awareness.arrival_priority(dict(leader, final_authorized_s=15.)) < (
        traffic_awareness.arrival_priority(urgent))
    assert traffic_awareness.arrival_priority(dict(leader, route_phase='landing')) < (
        traffic_awareness.arrival_priority(urgent))
    pending = [dict(leader, approach_started_s=None, psu_order=1),
               dict(urgent, approach_started_s=None, arrival_fato='F4', psu_order=2)]
    rank = traffic_awareness._merge_priorities(pending)
    assert rank[1] < rank[0]
    for key in (None, float('nan'), 'bad', p.deadline('first')):
        later = dict(urgent, reserve_deadline_s=key)
        assert traffic_awareness.arrival_priority(leader) < traffic_awareness.arrival_priority(later)
    p.finish('next')
    assert p.deadline('next') == float('inf')


@pytest.mark.parametrize('case', ['priority', 'emergency', 'ordinary', 'in_column', 'manual', 'other_port',
                                  'separate', 'same_pad', 'on_ground', 'unstarted', 'vertical_gap'])
def test_liftoff_rechecks_a_nearby_low_energy_arrival_before_starting_the_climb(setup, case):
    from engine.simulation.mission_phases import Phase, Route
    from engine.simulation.scenario_state import Aircraft
    e, a, _ = setup
    c, _, _ = reserve_bay(e, a, soc={'ordinary': 30., 'in_column': 30., 'priority': 16.}.get(case, 7.))
    c.approach_started_s = None if case == 'unstarted' else e.time_s - 5.
    e._terminal.assume_mixed_separated = True
    e._terminal.enabled = True
    e.pilots.departure_traffic = lambda *args: []
    if case == 'on_ground':
        a.phase = 'gate_in'
    landing = a.route.phases[a.route.landing_index].points
    lat, lon, z = landing[-1]
    if case == 'in_column':
        a.latitude, a.longitude, a.altitude = lat, lon, z+100.
    elif case == 'ordinary':
        a.latitude, a.longitude, a.altitude = lat+.005, lon, z+100.
    lat += (500. if case == 'separate' else 30.) / 111320.
    if case == 'vertical_gap':
        z = max(a.altitude, landing[0][2]) + e.policy['pilot']['traffic_vertical_m'] + 10.
    gate = (lat, lon, z)
    top = (lat, lon, z + 150.)
    flight = dict(a.flight, flight_id='depart', aircraft_id='D',
                  origin='V0' if case == 'other_port' else c.vertiport,
                  departure_fato=c.fato if case == 'same_pad' else 'F4')
    route = Route('depart', [Phase(stage, stage, [p, q], 50., 3.)
                             for stage, p, q in [('gate_out', gate, gate), ('takeoff', gate, top),
                                                 ('climb', top, (lat+.005, lon, z+200.))]], {}, {})
    dep = Aircraft(dict(aircraft_id='D', seats=4, type_id='a4', home=c.vertiport, stand='G1', flights=[]))
    dep.route, dep.index, dep.flight, dep.instruction = route, 0, flight, {}
    dep.external = {'manual': True} if case == 'manual' else None
    log = []
    e._record = lambda *args, **kwargs: log.append(kwargs)
    blocked = case in ('priority', 'emergency', 'in_column')
    assert e._departure_merge_clear(dep, e.time_s) is (not blocked)
    if blocked:
        assert dep.instruction['blocked_by'] == [a.aircraft_id]
        assert not e._departure_merge_clear(dep, e.time_s + 1.)
        assert len(log) == 1
        if case == 'in_column':
            a.latitude += .005
        else:
            c.used_s = e.time_s + 2.
            e.psu.reserve_priority.finish(c.flight_id)
        assert e._departure_merge_clear(dep, e.time_s + 2.)
        assert not dep.instruction


def test_a_settled_arrival_whose_pilot_tells_no_leg_may_still_change(setup):
    e, a, calls = setup
    reserve_bay(e, a)
    a.telemetry = {}
    assert arrival_allocation.candidate_route(e, a, 'F2', 'G2', {}) is not None
    a.latitude += .001
    assert arrival_allocation.candidate_route(e, a, 'F2', 'G2', {}) is None


def test_another_plan_of_the_way_or_a_closed_leg_gives_no_other_pad(setup):
    e, a, calls = setup
    _, _, descent = reserve_bay(e, a)
    free = e._holding_leg_clear
    e._holding_leg_clear = lambda *_: False
    assert arrival_allocation.candidate_route(e, a, 'F2', 'G2', {}) is None
    e._holding_leg_clear = free
    assert arrival_allocation.candidate_route(e, a, 'F2', 'G2', {}) is not None
    descent.detail['supplied_waypoints'] = ['another', 'way']
    assert arrival_allocation.candidate_route(e, a, 'F2', 'G2', {}) is None


@pytest.mark.parametrize('soc', [6., 17.])
def test_priority_arrival_keeps_its_deferred_pad_free_before_taxi(soc):
    book, c = permit()
    def blocked(site='V1', pad='F2', **options):
        return book.departure_blockers(flight_id='later', origin=site, fato=pad, now_s=50., **options)
    assert not blocked()
    book.reserve_priority.assess(c, observed(soc), 5.)
    assert c.stand is None and c.approach_started_s is None
    assert [item['flight_id'] for item in blocked()] == ['red']
    assert not blocked('V2') and not blocked(pad='F4')
    assert not blocked(predictive_arrivals=False) and not blocked(terminal_enabled=False)
    c.fato = 'F4'
    assert not blocked() and blocked(pad='F4')
    book.mark_used('red', psu_sequencing.ARRIVAL, 90.)
    assert not blocked(pad='F4')


def test_departure_path_rechecks_observed_merges_without_reserving_a_whole_route():
    point = lambda t, n, e=0., z=300.: (t, (37.+n/111320., 127.+e/88600., z))
    risk = traffic_awareness.departure_conflict
    own = [point(0, 0), point(100, 3000), point(200, 6000)]
    def check(other, **kw):
        return risk(own, other, horizontal=120., vertical=45., spacing=150., **kw)
    assert check([point(0, 5000), point(90, 6000)], shared_entry=True) == 'entry_merge'
    assert not check([point(0, 5000), point(30, 6000)], shared_entry=True)
    assert check([point(0, 6000), point(200, 0)]) == 'route_crossing'
    assert check([point(0, 3000, 3000), point(200, 3000, -3000)]) == 'route_crossing'
    assert not check([point(0, 6000, z=350), point(200, 0, z=350)])
    assert not check([point(0, 6000, 400), point(200, 0, 400)])
    assert not check([point(0, 3000, 3000), point(60, 3000, -3000)])
    assert not check([point(0, 6000)])
    # An intermediate leg can converge even when the two destinations differ.
    assert check([point(0, 0, 700), point(210, 3000), point(310, 6000)]) == 'shared_leg'
    assert not check([point(0, 0, 700), point(300, 3000), point(400, 6000)])


def test_departure_checks_held_reserve_before_the_next_priority_report():
    book, c = permit()
    def blockers():
        return book.departure_blockers(flight_id='depart', origin='V1', fato='F2', now_s=100.)
    priority = book.reserve_priority
    assert not priority.assess(c, observed(22., holding=True), 100.)
    assert priority.level('red') == 0
    assert [b['reason'] for b in blockers()] == ['arrival_wait_budget']
    assert not priority.assess(c, observed(48., holding=True), 101.)
    assert not blockers()
    priority.assess(c, observed(22., holding=False), 102.)
    assert not blockers()
    priority.assess(c, observed(22., holding=True), 103.)
    book.complete('red', psu_sequencing.ARRIVAL, 104.)
    assert not blockers()


def test_departure_keeps_a_committed_arrivals_pad_clear_only_for_the_conflicting_window():
    book, c = permit()
    def blocked(pad='F2', taxi=50.):
        return book.departure_blockers(flight_id='later', origin='V1', fato=pad, now_s=100., taxi_s=taxi)
    c.eta_s = 100. + 50. + book.tuning.mixed_separation_s
    assert not blocked()
    c.approach_started_s = 95.
    assert [b['reason'] for b in blocked()] == ['arrival_on_approach']
    assert not blocked('F1') and not blocked(taxi=49.)
    during_climb = book.departure_blockers(flight_id='later', origin='V1', fato='F2',
                                            now_s=100., taxi_s=49., climb_s=10.)
    assert book.assess_departure(flight_id='later', blockers=during_climb).state == psu_sequencing.HOLDING
    c.eta_s = None
    assert not blocked()
    c.final_authorized_s = 99.
    assert blocked()
    book.mark_used('red', psu_sequencing.ARRIVAL, 110.)
    assert not blocked()
