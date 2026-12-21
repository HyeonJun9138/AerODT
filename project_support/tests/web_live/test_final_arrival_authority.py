"""Final landing permission is separate from an initial approach slot."""
from types import SimpleNamespace

from project_support.tests.web_live.test_fato_assignment import multi_engine
from digital_twin.simulation import scenario_engine as scenario_module


def test_final_commit_is_idempotent_and_respects_physical_occupant():
    engine, _ = multi_engine()
    try:
        clearance = engine.psu.request_arrival(
            flight_id='A1', vertiport='VP2', fato='F1', stand='G1',
            earliest_s=engine.time_s, now_s=engine.time_s, defer_stand=True)
        clearance.approach_started_s = engine.time_s
        aircraft = SimpleNamespace(clearance=clearance,
                                   flight=dict(engine.flights['F1'], flight_id='A1'))
        pad = ('VP2', 'F1')
        assert engine._active_pad_owner(pad) is None
        engine._observe_pad_occupied(pad, 'OTHER', engine.time_s)
        assert not engine._commit_final_arrival(aircraft, pad, engine.time_s)
        assert clearance.final_authorized_s is None
        engine._release_pad_observation(pad, 'OTHER', engine.time_s)
        assert engine._commit_final_arrival(aircraft, pad, engine.time_s)
        assert engine._commit_final_arrival(aircraft, pad, engine.time_s + 1)
        assert clearance.final_authorized_s == engine.time_s
        assert engine._active_pad_owner(pad) == 'A1'
        assert sum(event['kind'] == 'final_arrival_authorized' for event in engine.events) == 1
    finally:
        engine.close()


def ready_final_engine():
    engine, flight = multi_engine()
    aircraft = engine.aircraft['A1']
    engine.pilots = SimpleNamespace()
    engine._maybe_depart(aircraft, engine.time_s)
    assert aircraft.flight is not None
    aircraft.index = aircraft.route.landing_index
    aircraft.phase = 'landing'
    aircraft.place(*aircraft.route.phases[aircraft.index].points[0])
    engine._ask_psu(aircraft, engine.time_s)
    clearance = aircraft.clearance
    clearance.approach_s = engine.time_s
    clearance.approach_started_s = engine.time_s
    aircraft.pilot_active = True
    aircraft.instruction = {}
    engine._at_final_gate = lambda _: True
    engine._remaining_native = lambda _: 10
    engine._queue_return_clear = lambda _: True
    engine._terminal.blockers = lambda *args: []
    engine._observe_native = lambda *args: None
    engine.pilots = SimpleNamespace(advance=lambda *args: None, set_traffic=lambda *args: None)
    return engine, aircraft, flight


def test_native_final_gate_commits_arrival_once_before_contact():
    engine, aircraft, flight = ready_final_engine()
    try:
        engine._fly_native(aircraft, engine.time_s, .2)

        assert aircraft.clearance.final_authorized_s == engine.time_s, (
            aircraft.clearance.as_dict(),
            [event for event in engine.events if event['kind'] == 'psu_decision'][-3:],
            aircraft.instruction)
        assert engine._active_pad_owner((flight['destination'], aircraft.route.arrival['fato'])) == flight['flight_id']
        assert sum(event['kind'] == 'final_arrival_authorized' for event in engine.events) == 1
    finally:
        engine.pilots = None
        engine.close()


def test_full_initial_approach_geometry_does_not_claim_fato():
    engine, aircraft, flight = ready_final_engine()
    try:
        engine._at_final_gate = lambda _: False
        engine._remaining_native = lambda _: 100
        engine._arrival_entry_route = lambda *args: None
        aircraft.clearance.approach_started_s = None
        engine._fly_native(aircraft, engine.time_s, .2)
        assert aircraft.clearance.approach_mode == 'full'
        assert aircraft.clearance.final_authorized_s is None
        assert engine._active_pad_owner((flight['destination'], aircraft.route.arrival['fato'])) is None
    finally:
        engine.pilots = None
        engine.close()


def test_committed_landing_survives_later_gate_shortage(monkeypatch):
    engine, aircraft, flight = ready_final_engine()
    try:
        engine._fly_native(aircraft, engine.time_s, .2)
        authorized = aircraft.clearance.final_authorized_s
        monkeypatch.setattr(scenario_module.arrival_allocation, 'review', lambda *args: None)
        engine.ground_control = SimpleNamespace()
        engine._ensure_arrival_gate = lambda *args, **kwargs: False

        engine._fly_native(aircraft, engine.time_s + 1, .2)

        decisions = [event for event in engine.events
                     if event['kind'] == 'psu_decision' and event.get('node') == 'terminal_arrival']
        assert decisions[-1]['outcome'] == 'granted'
        assert aircraft.clearance.final_authorized_s == authorized
        assert engine._active_pad_owner((flight['destination'], aircraft.route.arrival['fato'])) == flight['flight_id']
    finally:
        engine.pilots = None
        engine.close()


def test_committed_landing_not_revoked_by_earlier_uncommitted_approach():
    engine, aircraft, flight = ready_final_engine()
    try:
        engine._fly_native(aircraft, engine.time_s, .2)
        authorized = aircraft.clearance.final_authorized_s
        other = engine.psu.request_arrival(
            flight_id='EARLIER', vertiport=flight['destination'],
            fato=aircraft.route.arrival['fato'], stand='G3',
            earliest_s=engine.time_s + 10, now_s=engine.time_s,
            defer_stand=True)
        other.approach_started_s = engine.time_s - 30
        other.requested_s = engine.time_s - 60

        engine._fly_native(aircraft, engine.time_s + 1, .2)

        decisions = [event for event in engine.events
                     if event['kind'] == 'psu_decision' and event.get('node') == 'terminal_arrival']
        assert decisions[-1]['outcome'] == 'granted'
        assert aircraft.clearance.final_authorized_s == authorized
    finally:
        engine.pilots = None
        engine.close()


def test_nonpredictive_arrival_also_commits_only_at_final_gate():
    engine, aircraft, flight = ready_final_engine()
    try:
        engine.policy['psu']['predictive_arrivals'] = False
        aircraft.clearance.stand = 'G2'
        aircraft.clearance.cleared_s = engine.time_s
        aircraft.clearance.approach_started_s = None
        engine._fly_native(aircraft, engine.time_s, .2)
        assert aircraft.clearance.final_authorized_s == engine.time_s, (
            aircraft.clearance.as_dict(),
            [event for event in engine.events if event['kind'] == 'psu_decision'][-3:],
            aircraft.instruction)
        assert engine._active_pad_owner((flight['destination'], aircraft.route.arrival['fato'])) == flight['flight_id']
    finally:
        engine.pilots = None
        engine.close()


def test_native_final_gate_holds_for_another_physical_fato_occupant():
    engine, aircraft, flight = ready_final_engine()
    try:
        pad = (flight['destination'], aircraft.route.arrival['fato'])
        engine._observe_pad_occupied(pad, 'OTHER', engine.time_s)
        engine._fly_native(aircraft, engine.time_s, .2)
        assert aircraft.clearance.final_authorized_s is None
        decisions = [event for event in engine.events
                     if event['kind'] == 'psu_decision' and event.get('node') == 'terminal_arrival']
        assert decisions[-1]['outcome'] == 'hold'
        assert engine._active_pad_owner(pad) == 'OTHER'
    finally:
        engine.pilots = None
        engine.close()


def test_late_eta_cannot_guide_a_lower_arrival_under_a_descending_pad_owner():
    engine, aircraft, flight = ready_final_engine()
    try:
        # Two routes can have very different heights above the same FATO.
        # At Seongsu the lower aircraft still had a long predicted descent
        # at 170 m range. Waiting for its ETA guard put it under the owner.
        pad = (flight['destination'], aircraft.route.arrival['fato'])
        engine._at_final_gate = lambda _: False
        engine._remaining_native = lambda _: 130.
        aircraft.index = aircraft.route.descent_index
        aircraft.phase = 'descent'
        lat, lon, _ = aircraft.route.phases[aircraft.route.landing_index].points[-1]
        aircraft.place(lat + 170 / 111320, lon, 165., 180.)
        aircraft.speed_mps = 10.
        engine.psu.waiting.release(flight['flight_id'])
        aircraft.clearance.holding_assignment = None
        engine.flights['IN'] = dict(flight, flight_id='IN', aircraft_id='LEAD')
        engine.aircraft['LEAD'] = SimpleNamespace(
            flight=engine.flights['IN'], airborne=True, altitude=241., latitude=lat, longitude=lon,
            next_flight=1, flights=['IN'], aircraft_id='LEAD', phase='landing',
            clearance=SimpleNamespace(final_authorized_s=engine.time_s, released_s=None))
        engine._observe_pad_occupied(pad, 'IN', engine.time_s)
        engine._fly_native(aircraft, engine.time_s, .2)
        assert aircraft.hold and aircraft.hold['fix'] == (aircraft.latitude, lon, 165.)
        assert aircraft.clearance.final_authorized_s is None
        assert engine._active_pad_owner(pad) == 'IN'
        engine._release_pad_observation(pad, 'IN', engine.time_s+1)
        engine._fly_native(aircraft, engine.time_s+1, .2)
        assert aircraft.hold is None
    finally:
        engine.pilots = None
        engine.close()


def test_vertical_landing_guard_keeps_terminal_conflict_blocked():
    engine, aircraft, _ = ready_final_engine()
    try:
        aircraft.telemetry['guidance'] = {'available': True, 'landing_yaw_mutable': False}
        engine._terminal.blockers = lambda *args: [{'flight_id': 'OTHER', 'reason': 'terminal_paths_overlap'}]
        engine._fly_native(aircraft, engine.time_s, .2)
        assert aircraft.clearance.final_authorized_s is None
        decisions = [event for event in engine.events
                     if event['kind'] == 'psu_decision' and event.get('node') == 'terminal_arrival']
        assert decisions[-1]['outcome'] == 'hold'
    finally:
        engine.pilots = None
        engine.close()
