"""An exchange is admitted only after all departures have usable permissions.

These tests exercise scenario admission and real PSU/operator reservations.
Fixed route geometry and entry estimates isolate this from native dynamics.
"""
from contextlib import contextmanager
from copy import deepcopy
from types import SimpleNamespace

import pytest

from communication.python.native_pilot import NativePilotLibrary
from models import flight_schedule
from engine.simulation import rotation_parking
from engine.simulation import psu_sequencing as psu
from engine.simulation.scenario_engine import Phase, Route, ScenarioEngine
from solutions.aam.integrated_operations.mission.ground_control import VertiportGroundControl
from solutions.aam.integrated_operations.mission.scenario_pilots import ScenarioPilots
from solutions.aam.integrated_operations.mission.vertiport_operator import VertiportOperators
from test_scenario_engine import LINKS, NODES, build_network, row, schedule_of, vertiport


def test_ready_flights_use_planned_order_even_when_the_older_tail_is_listed_last():
    ports = [vertiport('VP1', 'A', 37.525, 126.920, gates=2),
             vertiport('VP2', 'B', 37.478, 126.941, gates=1)]
    schedule = schedule_of(row('EARLY', 'Z', 'VP1', 'VP2', '06:30:00', stand='G1', arrival_stand='G1'),
                           row('LATE', 'A', 'VP1', 'VP2', '06:35:00', stand='G2', arrival_stand='G1'),
                           vertiports=ports)
    engine = ScenarioEngine(schedule, vertiports=ports, network=build_network(NODES, LINKS, ports))
    # Both aircraft have just become eligible for the only open arrival gate.
    engine.aircraft = {key: engine.aircraft[key] for key in ('A', 'Z')}
    for aircraft in engine.aircraft.values():
        aircraft.ready_s = engine.opens_s+301
    engine.advance(engine.opens_s+302)
    assert [e['flight_id'] for e in engine.events if e['kind']=='taxi_requested'] == ['EARLY']
    assert engine.aircraft['A'].phase == 'parked'


def test_planning_removes_only_the_last_leg_with_room_at_its_origin():
    ports = [vertiport('VP1', 'A', 37.525, 126.920, gates=2),
             vertiport('VP2', 'B', 37.478, 126.941, gates=1),
             vertiport('VP3', 'C', 37.500, 127.001, gates=1)]
    # Cutting the latest leg would overfill VP3. Cutting A's return instead
    # preserves both the visit to VP3 and the connection of aircraft C.
    original = schedule_of(row('A1', 'A', 'VP2', 'VP1', '06:30:00'),
                           row('C1', 'C', 'VP1', 'VP3', '06:40:00', stand='G2'),
                           row('A2', 'A', 'VP1', 'VP2', '07:30:00', touchdown='08:00:00'),
                           row('B1', 'B', 'VP3', 'VP2', '07:40:00', touchdown='08:10:00'),
                           vertiports=ports)
    snapshot = deepcopy(original)
    plan = rotation_parking.fit_parking(original, ports)
    assert [f['flight_id'] for f in plan['flights']] == ['A1', 'C1', 'B1']
    assert next(t for t in plan['aircraft'] if t['aircraft_id'] == 'A')['flights'] == ['A1']
    excluded, = flight_schedule.summary(plan)['planning_exclusions']
    assert (excluded['flight_id'], excluded['destination'], excluded['required'], excluded['capacity']) == (
        'A2', 'VP2', 2, 1)
    assert original == snapshot
    assert rotation_parking.fit_parking(plan, ports) is plan


def test_excessive_shortfall_requires_replanning_without_mass_exclusions():
    ports = [vertiport('VP1', 'A', 37.525, 126.920, gates=5),
             vertiport('VP2', 'B', 37.478, 126.941, gates=1)]
    plan = schedule_of(*(row(f'F{i}', f'A{i}', 'VP1', 'VP2', '06:30:00', stand=f'G{i}')
                         for i in range(1, 6)), vertiports=ports)
    with pytest.raises(ValueError, match='3편'):
        rotation_parking.fit_parking(plan, ports)
    assert len(plan['flights']) == 5


def test_session_confirms_a_fixed_plan_before_pilot_start_including_the_idle_tail():
    from test_scenario_engine import HEADER
    from solutions.aam.integrated_operations.mission.scenario_session import ScenarioSession
    ports = [vertiport('VP1', 'A', 37.525, 126.920, gates=2),
             vertiport('VP2', 'B', 37.478, 126.941, gates=1)]
    session = ScenarioSession(vertiports=lambda: ports, network=lambda: build_network(NODES, LINKS, ports),
                              manage_process_gc=False)
    try:
        csv = '\n'.join([HEADER, row('A', 'S1', 'VP1', 'VP2', '06:30:00', stand='G1', arrival_stand='G1'),
                         row('B', 'S2', 'VP1', 'VP2', '06:32:00', stand='G2', arrival_stand='G1')])
        result = session.load(csv)
        summary = result['schedule']
        assert summary['flights'] == 1 and summary['aircraft'] == 2
        assert [row['flight_id'] for row in summary['planning_exclusions']] == ['B']
        assert set(session.engine.flights) == {'A'}
        idle = session.engine.aircraft['S2']
        assert idle.stand == 'G2' and not idle.flights
        assert session.schedule == session.engine.schedule
    finally:
        session.close()


def overflow_engine(*, return_route=True):
    ports = [vertiport('VP1', 'A', 37.525, 126.920, gates=2),
             vertiport('VP2', 'B', 37.478, 126.941, gates=1)]
    links = [*LINKS]
    if return_route:
        for link in LINKS:
            links.append(dict(link, id=link['id']+'R', **{
                'from': link['from'].replace('VP1', 'VP2'),
                'to': link['to'].replace('VP2', 'VP1')}))
    schedule = schedule_of(row('A', 'S1', 'VP1', 'VP2', '06:30:00', stand='G1', arrival_stand='G1'),
                           row('B', 'S2', 'VP1', 'VP2', '06:32:00', stand='G2', arrival_stand='G1'),
                           vertiports=ports)
    network = build_network(NODES, links, ports)
    with pytest.raises(ValueError, match="주기장"):
        ScenarioEngine(schedule, vertiports=ports, network=network,
                       vertiport_operators=VertiportOperators(ports))
    # Only an explicit archive recovery may request additional ferry legs.
    schedule = rotation_parking.balance_parking(schedule, {p['id']: p for p in ports}, network)
    return ScenarioEngine(schedule, vertiports=ports, network=network,
                          vertiport_operators=VertiportOperators(ports))


def test_exchange_cannot_strand_the_only_departure_needed_for_a_later_transit():
    # B has two residents. Once the second one trades places with D, the
    # other is barred from closing A until the C-A-C service passes through.
    # A cannot vacate its last gate for that visit unless B can make room.
    fleet, flights = {}, {}
    for name, route in dict(first='BA', second='BD', incoming='DB', resident='AB', via='CAC').items():
        ids = []
        for origin, destination in zip(route, route[1:]):
            identifier = origin + destination
            flights[identifier] = dict(flight_id=identifier, aircraft_id=name, origin=origin, destination=destination)
            ids.append(identifier)
        fleet[name] = SimpleNamespace(flights=ids, next_flight=0)
    capacity = dict(A=1, B=2, C=1, D=2)
    demand = dict(A=1, B=2, C=1, D=1)
    visits = rotation_parking.terminal_visits(fleet, flights, capacity)

    def stranded(*bundle):
        return rotation_parking.strands_transit(visits, fleet, flights, bundle, capacity, demand)

    assert stranded('DB', 'BD')
    assert not stranded('BD')
    # Another permanent slot or an already committed transit removes the trap.
    assert not rotation_parking.strands_transit(visits, fleet, flights, ('DB', 'BD'), dict(capacity, B=3), demand)
    assert demand == dict(A=1, B=2, C=1, D=1) and all(a.next_flight == 0 for a in fleet.values())
    fleet['via'].next_flight = 1
    assert not stranded('DB', 'BD')


def test_last_transit_uses_the_only_remaining_stand_before_permanent_parking():
    base = overflow_engine()
    ports = list(base._vertiports.values())
    engine = ScenarioEngine(base.schedule, vertiports=ports, network=base._network,
                            elevation=lambda *args: 0., ground_control=VertiportGroundControl(),
                            vertiport_operators=VertiportOperators(ports),
                            pilots=ScenarioPilots(NativePilotLibrary(), workers=1))
    assert len(engine.schedule['flights']) == 3
    assert engine.flights['FERRY-A']['passengers'] == 0
    assert engine._ready_departure(engine.aircraft['S2'], engine.opens_s+500) is None
    airborne = set()
    try:
        for second in range(1, 6001):
            engine.advance(engine.opens_s+second)
            airborne.update(a.flight['flight_id'] for a in engine.aircraft.values()
                            if a.airborne and a.pilot_active and a.telemetry)
            if all(a.finished for a in engine.aircraft.values()):
                break
    finally:
        engine.close()
    assert not engine.problems
    assert airborne == {'A', 'B', 'FERRY-A'}
    actual = {event['flight_id']: event for event in engine.events if event['kind']=='in_block'}
    assert set(actual) == {'A', 'B', 'FERRY-A'}
    assert actual['A']['time_s'] < actual['FERRY-A']['time_s']
    release = next(e for e in engine.events if e['flight_id'] == 'FERRY-A' and e['kind'] == 'stand_cleared')
    assert actual['A']['time_s'] < release['time_s'] < actual['B']['time_s']
    assert all(a.phase == 'parked' and a.cancelled == 0 for a in engine.aircraft.values())
    assert engine.psu._stands.occupant('VP2', 'G1') == 'S2'
    assert engine.aircraft['S1'].vertiport == 'VP1'
    assert not dict(engine._active_pads)
    assert not engine.psu.clearances(active_only=True)
    assert not engine.direct_flights


def test_unreachable_reposition_and_short_day_do_not_fabricate_parking():
    with pytest.raises(ValueError, match='회송'):
        overflow_engine(return_route=False)
    engine = overflow_engine()
    engine.advance(engine.opens_s+10)
    assert engine.summary()['flights_completed'] == 0
    assert not any(event['kind']=='in_block' for event in engine.events)


@contextmanager
def exchange_engine(legs=None, gates=None):
    legs = legs or [('AB', 'A', 'VP1', 'VP2', 'G1'), ('BA', 'B', 'VP2', 'VP1', 'G1')]
    gates = gates or {'VP1': 1, 'VP2': 1}
    ports = [vertiport(port, port, 37.0 + index * .1, 127.0, gates=count)
             for index, (port, count) in enumerate(gates.items())]
    rows = [row(fid, aid, origin, dest, '06:30:00', stand=stand, arrival_stand='G1')
            for fid, aid, origin, dest, stand in legs]
    operators = VertiportOperators(ports)
    engine = ScenarioEngine(schedule_of(*rows, vertiports=ports), vertiports=ports,
                            network=None, vertiport_operators=operators)
    points = {port['id']: (port['latitude'], port['longitude'], 20.) for port in ports}
    routes = {}
    for identifier, flight in engine.flights.items():
        start, end = points[flight['origin']], points[flight['destination']]
        high_start, high_end = (*start[:2], 150.), (*end[:2], 150.)
        routes[identifier] = Route(identifier, [
            Phase('gate_out', 'taxi', [start, start], 20., 2.),
            Phase('takeoff', 'lift', [start, high_start], 40., 3.),
            Phase('cruise', 'cruise', [high_start, high_end], 200., 30.),
            Phase('descent', 'approach', [high_end, (*end[:2], 50.)], 40., 3.),
            Phase('landing', 'land', [(*end[:2], 50.), end], 30., 1.),
        ], {'fato': 'F2'}, {'fato': 'F1'})
    engine.pilots = SimpleNamespace(close=lambda: None)
    engine._select_fatos = lambda flight, now: (flight, routes[flight['flight_id']])
    engine._meter_arrival_entry = lambda *args, **kwargs: True

    def waiting(aircraft, flight, route, now):
        owner = flight['flight_id']
        existing = engine.psu.waiting.reservations.get(owner)
        end = points[flight['destination']]
        target = (end[0] + .01, end[1], 150.)
        reservation = existing or engine.psu.waiting.reserve(
            owner, flight['destination'], [(owner, target)], (*end[:2], 150.), now,
            120., 45., lambda _: True)
        return (route, reservation, existing is None) if reservation else None

    engine._build_waiting_route = waiting
    try:
        yield engine
    finally:
        engine.close()


def observed(engine):
    return ({identifier: (a.latitude, a.longitude, a.altitude, a.phase, a.flight, a.next_flight)
             for identifier, a in engine.aircraft.items()}, deepcopy(dict(engine.psu._stands.by_stand)))


def assert_aborted(engine, before, *, retained_slots=()):
    assert observed(engine) == before
    assert not engine.psu.waiting.reservations
    assert not engine._terminal.claims
    assert not dict(engine._active_pads)
    assert sorted(slot[2] for pad in engine.psu._pads.values() for slot in pad.slots) == list(retained_slots)
    assert not any(event['kind'] == 'taxi_requested' for event in engine.events)


def test_full_exchange_commits_both_but_does_not_release_observed_stands():
    with exchange_engine() as engine:
        before_stands = deepcopy(dict(engine.psu._stands.by_stand))
        engine._maybe_depart(engine.aircraft['A'], engine.time_s)
        assert {a.flight['flight_id'] for a in engine.aircraft.values()} == {'AB', 'BA'}
        assert all(a.phase == 'gate_out' and a.next_flight == 1 for a in engine.aircraft.values())
        assert dict(engine.psu._stands.by_stand) == before_stands
        assert set(engine.psu.waiting.reservations) == {'AB', 'BA'}
        assert set(engine._terminal.claims) == {('AB', 'departure'), ('BA', 'departure')}
        assert engine._parking_admission_facts(engine.time_s) == (
            {'VP1': 1, 'VP2': 1}, {'VP1': 1, 'VP2': 1})


def test_closed_partner_fato_rolls_back_first_members_intent():
    with exchange_engine() as engine:
        engine.vertiport_operators.set_operational_state(
            'VP2', 'fato', 'F1', 'closed', now_s=engine.time_s)
        before = observed(engine)
        engine._maybe_depart(engine.aircraft['A'], engine.time_s)
        assert_aborted(engine, before)
        assert 'FATO' in engine.aircraft['B'].instruction['reason']


def test_partner_with_no_clear_ground_exit_cannot_supply_exchange_capacity():
    with exchange_engine() as engine:
        engine.flights['BA']['_departure_ground_route'] = {
            'route_id': 'blocked', 'blocked_by': ['IMMOBILE'], 'clear_distance_m': 0.,
            'distance_m': 60., 'points': [(37.1, 127.), (37.101, 127.)]}
        before = observed(engine)
        engine._maybe_depart(engine.aircraft['A'], engine.time_s)
        assert_aborted(engine, before)


def test_selected_ground_exit_reads_live_blockers_without_projecting_another_taxi_plan():
    with exchange_engine() as engine:
        flight = engine.flights['BA']
        flight['_departure_ground_route'] = {'route_id': 'selected', 'blocked_by': []}
        blocker = SimpleNamespace(route_id='selected', blocked_by=('CROSSING',))
        engine.ground_control = SimpleNamespace(propose_routes=lambda *args, **kwargs: (blocker,))
        before = observed(engine)
        engine._maybe_depart(engine.aircraft['A'], engine.time_s)
        assert_aborted(engine, before)
        assert engine.aircraft['B'].instruction['blocked_by'] == ['CROSSING']

        # Hosts that supply their own executable proposals retain that hook.
        engine._departure_ground_proposals = lambda flight: (
            {'route_id': 'selected', 'blocked_by': ['OTHER']},)
        engine._maybe_depart(engine.aircraft['A'], engine.time_s)
        assert_aborted(engine, before)
        assert engine.aircraft['B'].instruction['blocked_by'] == ['OTHER']


def test_second_members_future_pad_slot_is_returned_when_exchange_aborts():
    with exchange_engine() as engine:
        engine.psu.request_departure(flight_id='KEEP', vertiport='VP2', fato='F1',
            earliest_s=engine.time_s + 20., now_s=engine.time_s)
        before = observed(engine)
        engine._maybe_depart(engine.aircraft['A'], engine.time_s)
        assert_aborted(engine, before, retained_slots=('KEEP',))
        for identifier in ('AB', 'BA'):
            clearance = engine.psu.clearance(identifier, psu.DEPARTURE)
            assert clearance is not None and clearance.state == psu.HOLDING
            assert clearance.used_s is None and clearance.released_s is None


def test_exception_after_second_members_reservations_leaves_both_at_gate():
    with exchange_engine() as engine:
        acquire = engine._terminal.acquire

        def fail_second(flight, route, kind):
            result = acquire(flight, route, kind)
            if flight['flight_id'] == 'BA':
                raise RuntimeError('injected prepare failure')
            return result

        engine._terminal.acquire = fail_second
        before = observed(engine)
        with pytest.raises(RuntimeError, match='injected prepare failure'):
            engine._maybe_depart(engine.aircraft['A'], engine.time_s)
        assert_aborted(engine, before)


@pytest.mark.parametrize('state', ['failed', 'external', 'finished', 'not_ready'])
def test_nonready_resident_counts_as_demand_but_cannot_offer_departure(state):
    with exchange_engine() as engine:
        partner = engine.aircraft['B']
        if state == 'failed':
            partner.failed = True
        elif state == 'external':
            partner.external = {'manual': True}
        elif state == 'finished':
            partner.next_flight = len(partner.flights)
        else:
            partner.ready_s = engine.time_s + 60.
        before = observed(engine)
        assert engine._parking_admission_facts(engine.time_s)[1] == {'VP1': 1, 'VP2': 1}
        engine._maybe_depart(engine.aircraft['A'], engine.time_s)
        assert_aborted(engine, before)


def test_active_inbound_is_counted_once_despite_origin_occupancy_and_gate_reservation():
    legs = [('AB', 'A', 'VP1', 'VP2', 'G1'), ('BA', 'B', 'VP2', 'VP1', 'G1'),
            ('IB', 'I', 'VP3', 'VP2', 'G1')]
    with exchange_engine(legs, {'VP1': 1, 'VP2': 2, 'VP3': 1}) as engine:
        inbound = engine.aircraft['I']
        inbound.flight, inbound.phase = engine.flights['IB'], 'gate_out'
        engine.psu._stands.reserve('VP2', 'G2', 'IB')
        engine.aircraft['B'].next_flight = len(engine.aircraft['B'].flights)
        assert engine._parking_admission_facts(engine.time_s)[1] == {
            'VP1': 1, 'VP2': 2, 'VP3': 0}
        before = observed(engine)
        engine._maybe_depart(engine.aircraft['A'], engine.time_s)
        assert_aborted(engine, before)


def test_an_alternative_ready_partner_can_replace_a_blocked_oldest_candidate():
    legs = [('AB', 'A', 'VP1', 'VP2', 'G1'), ('BA1', 'B1', 'VP2', 'VP1', 'G1'),
            ('BA2', 'B2', 'VP2', 'VP1', 'G2')]
    with exchange_engine(legs, {'VP1': 1, 'VP2': 2}) as engine:
        prepare = engine._prepare_departure
        attempted = []

        def blocked_first(aircraft, now):
            attempted.append(aircraft.aircraft_id)
            if aircraft.aircraft_id == 'B1':
                aircraft.instruction = {'action': 'departure_wait', 'reason': '지상 이동권 대기'}
                return None
            return prepare(aircraft, now)

        engine._prepare_departure = blocked_first
        before_stands = deepcopy(dict(engine.psu._stands.by_stand))
        engine._maybe_depart(engine.aircraft['A'], engine.time_s)
        assert attempted == ['A', 'B1', 'A', 'B2']
        assert engine.aircraft['B1'].flight is None
        assert engine.aircraft['A'].flight['flight_id'] == 'AB'
        assert engine.aircraft['B2'].flight['flight_id'] == 'BA2'
        assert dict(engine.psu._stands.by_stand) == before_stands
        assert set(engine.psu.waiting.reservations) == {'AB', 'BA2'}


def test_partner_whose_mature_entry_forecast_slips_does_not_start_half_an_exchange():
    with exchange_engine() as engine:
        engine._entry_forecasts['BA'] = {'departure_s': engine.time_s - 10.,
                                         'entry_s': engine.time_s + 300.}

        def meter(aircraft, flight, route, now):
            if flight['flight_id'] == 'BA':
                engine._entry_forecasts['BA']['departure_s'] = now + 60.
                aircraft.instruction = {'action': 'departure_wait', 'reason': '진입 순서 갱신 대기'}
                return False
            return True

        engine._meter_arrival_entry = meter
        before = observed(engine)
        engine._maybe_depart(engine.aircraft['A'], engine.time_s)
        assert_aborted(engine, before)
        assert engine._entry_forecasts['BA']['departure_s'] == engine.time_s + 60.


def test_stale_destination_resource_report_is_not_treated_as_spare_capacity():
    with exchange_engine() as engine:
        now = engine.time_s + 1000.
        before = observed(engine)
        assert engine._parking_admission_facts(now)[0] == {'VP1': 0, 'VP2': 0}
        engine._maybe_depart(engine.aircraft['A'], now)
        assert_aborted(engine, before)


@pytest.mark.parametrize('wait', ['off_block', 'turnaround', 'entry_forecast'])
def test_nonready_first_member_explanation_cannot_bypass_admission(wait):
    with exchange_engine() as engine:
        if wait == 'off_block':
            engine.flights['AB']['off_block_s'] = engine.time_s + 60.
        elif wait == 'turnaround':
            engine.aircraft['A'].ready_s = engine.time_s + 60.
        else:
            engine._entry_forecasts['AB'] = {
                'departure_s': engine.time_s + 60., 'entry_s': engine.time_s + 300.}
        before = observed(engine)
        engine._maybe_depart(engine.aircraft['A'], engine.time_s)
        assert_aborted(engine, before)
        assert engine.aircraft['A'].instruction['action'] == 'departure_wait'


def test_aborted_preparation_keeps_a_preexisting_bay_and_terminal_claim():
    with exchange_engine() as engine:
        flight, route = engine._select_fatos(engine.flights['AB'], engine.time_s)
        _, reservation, created = engine._build_waiting_route(
            engine.aircraft['A'], flight, route, engine.time_s)
        assert created
        assert not engine._terminal.acquire(flight, route, 'departure')
        before_reservation = deepcopy(reservation)
        before_claim = engine._terminal.claims[('AB', 'departure')]
        engine.vertiport_operators.set_operational_state(
            'VP2', 'fato', 'F1', 'closed', now_s=engine.time_s)
        before = observed(engine)
        engine._maybe_depart(engine.aircraft['A'], engine.time_s)
        assert observed(engine) == before
        assert engine.psu.waiting.reservations == {'AB': before_reservation}
        assert engine._terminal.claims == {('AB', 'departure'): before_claim}
        assert all(not pad.slots for pad in engine.psu._pads.values())


def test_unchanged_failed_exchange_records_one_gate_admission_decision():
    with exchange_engine() as engine:
        engine.vertiport_operators.set_operational_state(
            'VP2', 'fato', 'F1', 'closed', now_s=engine.time_s)
        before = observed(engine)
        for _ in range(100):
            engine._maybe_depart(engine.aircraft['A'], engine.time_s)
        assert_aborted(engine, before)
        decisions = [event for event in engine.events
                     if event['kind'] == 'psu_decision' and event.get('node') == 'gate_admission']
        assert len(decisions) == 1
        assert decisions[0]['flight_id'] == 'AB' and decisions[0]['outcome'] == 'hold'


def test_future_departure_checks_its_own_readiness_before_scanning_transfers():
    class CountFleetReads(dict):
        scans = 0

        def values(self):
            self.scans += 1
            return super().values()

    with exchange_engine() as engine:
        engine.aircraft = CountFleetReads(engine.aircraft)
        aircraft = engine.aircraft['A']
        aircraft.ready_s = engine.time_s + 60
        engine._maybe_depart(aircraft, engine.time_s)
        assert aircraft.instruction['action'] == 'departure_wait'
        # The manual-priority review may visit the fleet. The exchange planner
        # only needs to find other ready flights when this one can participate.
        assert engine.aircraft.scans <= 1


def test_shared_admission_refreshes_on_facility_edit_expiry_and_dispatch():
    with exchange_engine(gates={'VP1': 1, 'VP2': 2}) as engine:
        now = engine.time_s
        admission = {}
        before = engine._parking_admission_facts(now, admission)
        engine.vertiport_operators.set_operational_state('VP2', 'stand', 'G2', 'closed', now_s=now)
        assert engine._parking_admission_facts(now, admission)[0]['VP2'] == 1
        engine.vertiport_operators.set_operational_state('VP2', 'stand', 'G2', 'available', now_s=now)
        assert engine._parking_admission_facts(now, admission) == before
        engine._dispatch_admission = (tuple(engine.aircraft.values()), admission)
        engine._maybe_depart(engine.aircraft['A'], now)
        assert engine.aircraft['A'].flight['flight_id'] == 'AB'
        assert engine._parking_admission_facts(now, admission)[1] == {'VP1': 0, 'VP2': 2}
        assert engine._parking_admission_facts(now + 1000, admission)[0] == {'VP1': 0, 'VP2': 0}
