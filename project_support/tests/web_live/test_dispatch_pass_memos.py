"""The departure dispatch pass keeps answers for one pass; they must change nothing.

`ScenarioEngine._dispatch_memo_open` keeps, for one dispatch pass only, answers
the pass would otherwise work out again and again while no aircraft moves: the
ready departures, the parking facts, the manual-priority scan and (in later
steps) proposals, previews, bays and terminal blockers. These tests build two
identical engines from the same random day, run the same dispatch passes on
both, one with the memos (and the check mode that recomputes every kept answer
the original way) and one without, and require every observable piece of
simulation state to stay identical. Smaller tests pin the bookkeeping the memos
rely on.
"""
import random

import pytest

from digital_twin.model_library import flight_schedule, route_network, vertiport_layout
from digital_twin.simulation import decision_policy, psu_sequencing, rotation_parking
from digital_twin.simulation import scenario_engine
from digital_twin.simulation.scenario_engine import PHASE_PARKED, ScenarioEngine
from user_application.uam_mission.ground_control import VertiportGroundControl
from user_application.uam_mission.scenario_pilots import ScenarioPilots
from user_application.uam_mission.vertiport_operator import VertiportOperators

HEADER = ("flight_plan_id,aircraft_id,seat_capacity,passenger_count,origin_vertiport_id,"
          "destination_vertiport_id,departure_stand_id,departure_fato_id,arrival_stand_id,"
          "arrival_fato_id,off_block_time,touchdown_time,flight_status,scenario_date")
PORTS = (('VP1', 37.525, 126.920), ('VP2', 37.478, 126.941), ('VP3', 37.548, 126.982))
LEGS = (('VP1', 'VP2'), ('VP2', 'VP1'), ('VP2', 'VP3'), ('VP3', 'VP2'), ('VP1', 'VP3'), ('VP3', 'VP1'))


def _ports(gates):
    records = []
    for identifier, latitude, longitude in PORTS:
        definition = vertiport_layout.validate_definition({
            'name': identifier, 'latitude': latitude, 'longitude': longitude, 'heading_deg': 0,
            'gates': gates, 'platform_height_m': 20, 'fatos': [{'role': 'both'}, {'role': 'both'}]})
        records.append({**definition, 'id': identifier, 'layout': vertiport_layout.generate_layout(definition)})
    return records


def _network(records):
    nodes, links = [], []
    for identifier, latitude, longitude in PORTS:
        node = f'WP{identifier[-1]}'
        nodes.append({'id': node, 'name': node, 'latitude': latitude + .004, 'longitude': longitude + .004,
                      'altitude_m': 304.8, 'altitude_reference': 'agl'})
        for pad in ('F1', 'F2'):
            links.append({'id': f'C{identifier}{pad}', 'from': f'fato:{identifier}:{pad}', 'to': node,
                          'segment': 'C', 'width_m': None, 'name': 'out'})
            links.append({'id': f'G{identifier}{pad}', 'from': node, 'to': f'fato:{identifier}:{pad}',
                          'segment': 'G', 'width_m': None, 'name': 'in'})
    for first, second in LEGS:
        links.append({'id': f'F{first}{second}', 'from': f'WP{first[-1]}', 'to': f'WP{second[-1]}',
                      'segment': 'F', 'width_m': 300.0, 'name': 'cruise'})
    return route_network.network(nodes, links, records)


def _schedule_text(seed, aircraft=9, flights=3, gates=3):
    """Every gate filled at opening, so a departure needs an exchange partner."""
    rng = random.Random(seed)
    rows, homes = [], {}
    names = [f'A{index}' for index in range(aircraft)]
    for index, name in enumerate(names):
        homes[name] = (PORTS[index % len(PORTS)][0], f'G{index // len(PORTS) + 1}')
    for name in names:
        port, stand = homes[name]
        off = 6 * 3600 + 30 * 60 + rng.randrange(0, 150)
        for leg in range(flights):
            destination = rng.choice([p for p, _, _ in PORTS if p != port])
            clock = flight_schedule.clock_text(off)
            rows.append(f'{name}-{leg},{name},4,{rng.randrange(1, 4)},{port},{destination},{stand},'
                        f'F{rng.randrange(1, 3)},G{rng.randrange(1, gates + 1)},F{rng.randrange(1, 3)},'
                        f'{clock},{flight_schedule.clock_text(off + 900)},ready,2026-10-10')
            port, stand, off = destination, f'G{rng.randrange(1, gates + 1)}', off + 1200 + rng.randrange(0, 300)
    return '\n'.join([HEADER, *rows]) + '\n'


def build_engine(seed, policy=None, gates=3, aircraft=9):
    records = _ports(gates)
    schedule = flight_schedule.read_schedule(_schedule_text(seed, aircraft=aircraft, gates=gates),
                                             vertiports=records)
    policy = decision_policy.validate(policy)
    # Keep the same dense rotations and positioning legs for both engines.
    network = _network(records)
    schedule = rotation_parking.balance_parking(schedule, {p['id']: p for p in records}, network)
    return ScenarioEngine(schedule, vertiports=records, network=network,
                          elevation=lambda longitude, latitude: 0.0, policy=policy,
                          pilots=ScenarioPilots(None, workers=1, policy=policy['pilot']),
                          ground_control=VertiportGroundControl(),
                          vertiport_operators=VertiportOperators(records))


def dispatch_pass(engine, now, *, memo, check=False):
    """The dispatch section of `_step_observations` (and the `_step` bookkeeping
    around it), run on its own so no native flight is needed."""
    engine.time_s = now
    if engine.psu.resource_monitor is not None:
        engine.psu.resource_monitor.advance(now)
    if engine.vertiport_operators is not None:
        engine.vertiport_operators.heartbeat(now)
    engine._remaining_step_cache, engine._holding_network_step_cache = {}, {}
    try:
        due = tuple(a for a in engine.aircraft.values()
                    if a.phase == PHASE_PARKED and not a.external and not a.failed
                    and a.next_flight < len(a.flights) and
                    (engine.flights.get(a.flights[a.next_flight]) or {}).get('off_block_s', now) <= now)
        engine._dispatch_admission = (due, {})
        engine._dispatch_ground = tuple(engine._ground_observations()) if engine.ground_control else None
        engine._dispatch_memo = engine._dispatch_memo_open(check=check) if memo else None
        for aircraft in engine.aircraft.values():
            if (aircraft.phase == PHASE_PARKED and not aircraft.external
                    and not aircraft.failed and not aircraft.finished):
                engine._maybe_depart(aircraft, now)
        engine._dispatch_memo_close(finished=True)
    finally:
        engine._remaining_step_cache = engine._holding_network_step_cache = None
        engine._dispatch_ground = engine._dispatch_admission = None
        engine._dispatch_memo_close()


def observed(engine):
    """Everything a dispatch pass can write, routes by key (two engines, two route objects)."""
    psu = engine.psu
    return {
        'events': engine.events, 'diagnostics': engine.diagnostics, 'problems': engine.problems,
        'decisions': engine._decision_states, 'ground_proposals': engine._ground_proposal_states,
        'bookings': [(k, dict(v)) for k, v in engine._entry_forecasts.items()],
        'bays': [(k, dict(v)) for k, v in psu.waiting.reservations.items()],
        'claims': [(k, v['vertiport'], v['fato'], v['route'].key) for k, v in engine._terminal.claims.items()],
        'log': [c.as_dict() for c in psu._log],
        'clearances': [(k, c.as_dict()) for k, c in psu._clearances.items()],
        'unreleased': list(psu._unreleased_clearances),
        'pads': [(k, p.id, list(p.observed), list(p.slots)) for k, p in psu._pads.items()],
        'numbers': dict(psu._numbers),
        'aircraft': [(a.aircraft_id, a.phase, a.flight and a.flight['flight_id'], a.route and a.route.key,
                      a.next_flight, a.cancelled, a.instruction, a.index, a.clearance and a.clearance.flight_id)
                     for a in engine.aircraft.values()],
        'assigned': [(k, f, r.key) for k, (f, r) in engine._assigned_plans.items()],
        'reports': [(k, r.sequence) for k, r in psu.resource_monitor._reports.items()],
        'estimates': list(getattr(engine.pilots, '_entry_estimates', {})),
        'route_keys': list(engine._routes),
    }


def make_airborne(engine, rng):
    """Turn some committed departures into arrivals on their approach, the same way on every engine."""
    moving = [a for a in engine.aircraft.values() if a.flight and a.route and a.route.descent_index]
    for aircraft in moving:
        if rng.random() < .5:
            continue
        route, flight = aircraft.route, aircraft.flight
        aircraft.index = route.descent_index if rng.random() < .6 else route.descent_index - 1
        aircraft.phase = route.phases[aircraft.index].stage
        point = route.phases[aircraft.index].points[0]
        aircraft.place(point[0], point[1], point[2], 0.0)
        aircraft.speed_mps = 20.0
        clearance = engine.psu.request_arrival(
            flight_id=flight['flight_id'], vertiport=flight['destination'],
            fato=(route.arrival or {}).get('fato') or flight['arrival_fato'], stand=None,
            earliest_s=engine.time_s + rng.randrange(30, 400), now_s=engine.time_s, defer_stand=True)
        clearance.approach_s = engine.time_s + rng.randrange(-30, 60)
        clearance.eta_s = engine.time_s + rng.randrange(20, 300)
        if rng.random() < .5:
            clearance.final_authorized_s = engine.time_s
        aircraft.clearance = clearance
        aircraft.hold_seconds = rng.choice((0.0, 200.0))


POLICIES = {
    'reference': {},
    'terminal_checked': {'psu': {'assume_mixed_separated': False, 'assume_distinct_fatos_separated': False}},
    'gate_before_touchdown': {'psu': {'assign_gate_after_touchdown': False}},
    'port_queue': {'psu': {'entry_per_fato': False}},
}


def crowd_bays(engine, rng):
    """Hold some of the bays around each landing pad, the same way on every engine, so that
    departures meet taken and missing bays."""
    from digital_twin.simulation.holding_queue import fato_positions
    for flight in list(engine.flights.values())[:6]:
        try:
            route = engine.route(flight)
        except ValueError:
            continue
        anchor = tuple(route.phases[route.landing_index].points[0])
        for name, point in fato_positions(anchor, 1, 120.):
            if rng.random() < .45:
                owner = f'X-{flight["flight_id"]}-{name}'
                engine.psu.waiting.reservations[owner] = dict(
                    owner=owner, port=flight['destination'], slot=name, target=tuple(point), rejoin=anchor,
                    state='holding', assigned_s=engine.time_s, move_start=None)


@pytest.mark.parametrize('policy', sorted(POLICIES))
@pytest.mark.parametrize('seed', [3, 11, 28, 40])
@pytest.mark.parametrize('check', [False, True])
@pytest.mark.parametrize('crowded', [False, True])
def test_kept_answers_leave_every_dispatch_pass_unchanged(policy, seed, check, crowded):
    size = {'gates': 3, 'aircraft': 9} if seed % 2 else {'gates': 4, 'aircraft': 12}
    kept = build_engine(seed, POLICIES[policy], **size)
    original = build_engine(seed, POLICIES[policy], **size)
    try:
        if crowded:
            crowd_bays(kept, random.Random(seed))
            crowd_bays(original, random.Random(seed))
        assert observed(kept) == observed(original)
        rng_kept, rng_original = random.Random(seed), random.Random(seed)
        now = kept.time_s
        for index in range(60):
            now += 0.2 if index % 4 else 17.0
            dispatch_pass(kept, now, memo=True, check=check)
            dispatch_pass(original, now, memo=False)
            assert observed(kept) == observed(original), f'pass {index} at {now}'
            if index % 9 == 8:
                make_airborne(kept, rng_kept)
                make_airborne(original, rng_original)
        assert any(e['kind'] == 'taxi_requested' or e.get('node') == 'departure_slot' and 'PSU' in str(e.get('reason'))
                   for e in original.events), 'the day must dispatch or meet a missing bay'
    finally:
        kept.close()
        original.close()


def test_memos_live_only_inside_the_pass_and_a_replaced_method_switches_them_off():
    engine = build_engine(5)
    try:
        seen = []
        ready = engine._ready_departure

        def watch(aircraft, now):
            seen.append(engine._dispatch_memo)
            return ready(aircraft, now)
        assert engine._dispatch_memo is None
        dispatch_pass(engine, engine.time_s + 30., memo=True)
        assert engine._dispatch_memo is None
        engine._ready_departure = watch
        dispatch_pass(engine, engine.time_s + 30., memo=True)
        assert seen and all(memo is None for memo in seen)
    finally:
        engine.close()


def test_a_wrong_kept_answer_is_caught_by_the_check():
    engine = build_engine(7)
    try:
        now = engine.time_s + 200.
        engine.time_s = now
        due = tuple(a for a in engine.aircraft.values() if a.phase == PHASE_PARKED)
        engine._dispatch_admission = (due, {})
        engine._dispatch_ground = tuple(engine._ground_observations())
        engine._dispatch_memo = engine._dispatch_memo_open(check=True)
        engine._remaining_step_cache, engine._holding_network_step_cache = {}, {}
        first = next(a for a in due if engine._ready_departure(a, now))
        engine._maybe_depart(first, now)
        memo = engine._dispatch_memo
        if memo['candidates'] is None:
            pytest.skip('no ready set was kept')
        kept_due, kept_now, candidates = memo['candidates']
        memo['candidates'] = (kept_due, kept_now, dict(list(candidates.items())[1:]))
        memo['stale'].clear()
        other = next(a for a in due if a.phase == PHASE_PARKED and a is not first
                     and engine._ready_departure(a, now))
        with pytest.raises(AssertionError, match='dispatch memo candidates'):
            engine._maybe_depart(other, now)
    finally:
        engine._dispatch_admission = engine._dispatch_ground = None
        engine._dispatch_memo_close()
        engine.close()


def test_one_kind_reads_match_the_combined_permit_index():
    rng = random.Random(4)
    sequencer = psu_sequencing.PsuSequencer()
    flights = [f'F{index}' for index in range(30)]
    for _ in range(400):
        flight, action = rng.choice(flights), rng.random()
        if action < .3:
            sequencer.request_arrival(flight_id=flight, vertiport='V', fato=rng.choice('AB'), stand=None,
                                      earliest_s=rng.random() * 100, now_s=0., defer_stand=True)
        elif action < .6:
            sequencer.request_departure(flight_id=flight, vertiport='V', fato=rng.choice('AB'),
                                        earliest_s=rng.random() * 100, now_s=0.)
        elif action < .8:
            sequencer.complete(flight, rng.choice((psu_sequencing.ARRIVAL, psu_sequencing.DEPARTURE)), 50.)
        elif action < .95:
            sequencer.forget(flight)
        else:
            sequencer.reset()
        combined = tuple(sequencer._unreleased_clearances.values())
        for kind in (psu_sequencing.ARRIVAL, psu_sequencing.DEPARTURE):
            for flags in ({'active_only': True}, {'unreleased_only': True}):
                expected = tuple(c for c in combined if c.kind == kind)
                if flags.get('active_only'):
                    expected = tuple(c for c in expected if c.released_s is None and c.state != psu_sequencing.REFUSED)
                else:
                    expected = tuple(c for c in expected if c.released_s is None)
                got = sequencer.clearances(kind=kind, **flags)
                assert len(got) == len(expected) and all(a is b for a, b in zip(got, expected))


def test_the_monitor_counts_every_report_it_takes_and_its_clear():
    records = _ports(2)
    operators = VertiportOperators(records)
    monitor = psu_sequencing.VertiportResourceMonitor()
    operators.subscribe(monitor.ingest)
    before = monitor.mutations
    operators.publish_all(0.)
    assert monitor.mutations == before + len(records)
    report = monitor.report('VP1')
    assert not monitor.ingest(report), 'an old sequence is refused and not counted'
    assert monitor.mutations == before + len(records)
    monitor.clear()
    assert monitor.mutations == before + len(records) + 1


def test_the_earliest_committed_arrival_answers_every_conflict_question():
    rng = random.Random(8)
    for _ in range(200):
        sequencer = psu_sequencing.PsuSequencer()
        for index in range(rng.randrange(0, 8)):
            clearance = sequencer.request_arrival(
                flight_id=f'F{index}', vertiport=rng.choice('VW'), fato=rng.choice(('F1', 'F2', 'F3')),
                stand=None, earliest_s=rng.random() * 100, now_s=0., defer_stand=True)
            clearance.final_authorized_s = rng.choice((None, 5.))
            clearance.eta_s = rng.choice((None, rng.random() * 200, rng.randrange(0, 200)))
            if rng.random() < .2:
                sequencer.complete(f'F{index}', psu_sequencing.ARRIVAL, 1.)
        adjacent = rng.sample(['F1', 'F2', 'F3'], rng.randrange(0, 4))
        earliest = sequencer.committed_arrival_earliest(vertiport='V', adjacent_fatos=adjacent)
        assert earliest is not False
        for needed in (-1., 0., 50., 99.5, 100., 150., 1e9):
            expected = sequencer.committed_arrival_conflict(vertiport='V', adjacent_fatos=adjacent,
                                                            needed_by_s=needed)
            assert (earliest is not None and earliest <= needed) is expected
    sequencer = psu_sequencing.PsuSequencer()
    clearance = sequencer.request_arrival(flight_id='N', vertiport='V', fato='F1', stand=None,
                                          earliest_s=1., now_s=0., defer_stand=True)
    clearance.final_authorized_s, clearance.eta_s = 1., float('nan')
    assert sequencer.committed_arrival_earliest(vertiport='V', adjacent_fatos=['F1']) is False


def test_two_part_bay_search_takes_the_bay_and_builds_the_reservation_reserve_would():
    from digital_twin.simulation.holding_queue import HoldingQueue
    rng = random.Random(12)
    spread = [.02]

    def point():
        return (37.5 + rng.random() * spread[0], 127. + rng.random() * spread[0], 100. + rng.random() * 150.)
    for trial in range(400):
        spread[0] = .02 if trial % 2 else .006
        reference, split = HoldingQueue(), HoldingQueue()
        owners = [f'R{index}' for index in range(rng.randrange(0, 12))]
        for owner in owners:
            bay = dict(owner=owner, port='P', slot=owner, target=point(), rejoin=point(),
                       state='assigned', assigned_s=0., move_start=None)
            reference.reservations[owner], split.reservations[owner] = bay, dict(bay)
        tentative = {owner: True for owner in owners if rng.random() < .3}
        candidates = [(f'S{index}', point()) for index in range(rng.randrange(0, 10))]
        rejoin, now = point(), rng.random() * 100.
        expected = reference.reserve('NEW', 'P', iter(candidates), rejoin, now, 120., 45., lambda _: True)
        persistent = [owner for owner in split.reservations if owner not in tentative]
        free = tuple(split.unblocked(candidates, rejoin, 120., 45., persistent))
        found = next(split.unblocked(free, rejoin, 120., 45., tentative), None)
        got = None if found is None else split.reserve_free('NEW', 'P', found[0], found[1], rejoin, now)
        assert (got is None) is (expected is None)
        if got is not None:
            assert list(got.items()) == list(expected.items())
            assert list(split.reservations) == list(reference.reservations)


def _terminal_route(rng, name):
    from digital_twin.simulation.mission_phases import Phase, Route
    latitude, longitude = 37.5 + rng.random() * .006, 127. + rng.random() * .006
    climb = (latitude + rng.random() * .004, longitude + rng.random() * .004, 100. + rng.random() * 80.)
    entry = (latitude - rng.random() * .004, longitude - rng.random() * .004, 90. + rng.random() * 80.)
    return Route(name, [Phase('takeoff', 'up', [(latitude, longitude, 20.), (latitude, longitude, 70.)], 30, 2),
                        Phase('climb', 'climb', [(latitude, longitude, 70.), climb], 60, 10),
                        Phase('descent', 'down', [entry, (latitude, longitude, 60.)], 60, 5),
                        Phase('landing', 'land', [(latitude, longitude, 60.), (latitude, longitude, 20.)], 30, 1)],
                 {'fato': 'F1'}, {'fato': 'F1'})


@pytest.mark.parametrize('limit', [3, 8192])
@pytest.mark.parametrize('check', [False, True])
def test_terminal_answers_in_a_pass_match_reading_every_claim(limit, check):
    """Answers, claims and kept answers stay identical; the pair-geometry cache too, except in the
    check mode, whose second reading of every claim may refill a cache that was emptied meanwhile."""
    from digital_twin.simulation.terminal_reservations import TerminalReservations
    rng = random.Random(21 + limit)
    for _ in range(80):
        flags = dict(assume_mixed_separated=rng.random() < .4,
                     assume_distinct_fatos_separated=rng.random() < .5)
        whole, split = TerminalReservations(120., 45., **flags), TerminalReservations(120., 45., **flags)
        for terminal in (whole, split):
            terminal.geometry_limit, terminal.blockers_limit = limit, max(2, limit)
        routes = [_terminal_route(rng, f'R{index}') for index in range(10)]
        flights = [{'flight_id': f'F{index}', 'origin': rng.choice('VW'), 'destination': rng.choice('VW'),
                    'departure_fato': rng.choice(('F1', 'F2')), 'arrival_fato': rng.choice(('F1', 'F2'))}
                   for index in range(10)]
        for index in range(rng.randrange(0, 6)):
            kind = rng.choice(('departure', 'arrival'))
            assert split.acquire(flights[index], routes[index], kind) == whole.acquire(
                flights[index], routes[index], kind)
        split.begin_pass(check=check)
        for _ in range(60):
            action, index = rng.random(), rng.randrange(10)
            flight = flights[index]
            route = routes[rng.randrange(10)] if rng.random() < .2 else routes[index]
            if action < .5:
                assert split.blockers(flight, route, 'departure') == whole.blockers(flight, route, 'departure')
            elif action < .75:
                assert split.acquire(flight, route, 'departure') == whole.acquire(flight, route, 'departure')
            elif action < .9:
                assert (split.release(flight['flight_id'], 'departure')
                        == whole.release(flight['flight_id'], 'departure'))
            else:
                split.confirm(flight['flight_id'], 'departure')
            assert list(split.claims) == list(whole.claims)
            if not check:
                assert list(split._geometry) == list(whole._geometry), 'the same pair geometry is read and kept'
            assert list(split._blockers) == list(whole._blockers)
        split.end_pass()


def test_the_end_of_a_pass_notices_a_standing_claim_that_moved():
    from digital_twin.simulation.terminal_reservations import TerminalReservations
    rng = random.Random(2)
    terminal = TerminalReservations(120., 45., assume_distinct_fatos_separated=True)
    flight = {'flight_id': 'F1', 'origin': 'V', 'destination': 'W', 'departure_fato': 'F1', 'arrival_fato': 'F1'}
    terminal.claims[('F0', 'departure')] = {'route': _terminal_route(rng, 'R0'), 'vertiport': 'V', 'fato': 'F2'}
    terminal.begin_pass(check=True)
    assert terminal.acquire(flight, _terminal_route(rng, 'R1'), 'departure') == []
    terminal.confirm('F1', 'departure')
    terminal.end_pass(check=True)
    terminal.begin_pass(check=True)
    terminal.release('F0', 'departure')
    with pytest.raises(AssertionError, match='terminal claims'):
        terminal.end_pass(check=True)


@pytest.mark.parametrize('limit', [3, 40, 8192])
def test_terminal_answers_follow_the_bundle_attempts_of_a_pass(limit):
    """The pass pattern: members acquire in turn while others ask, then all commit or all withdraw."""
    from digital_twin.simulation.terminal_reservations import TerminalReservations
    rng = random.Random(40 + limit)
    for _ in range(30):
        flags = dict(assume_mixed_separated=rng.random() < .4,
                     assume_distinct_fatos_separated=rng.random() < .5)
        whole, split = TerminalReservations(120., 45., **flags), TerminalReservations(120., 45., **flags)
        for terminal in (whole, split):
            terminal.geometry_limit, terminal.blockers_limit = limit, max(2, limit)
        routes = [_terminal_route(rng, f'R{index}') for index in range(14)]
        flights = [{'flight_id': f'F{index}', 'origin': rng.choice('VW'), 'destination': rng.choice('VW'),
                    'departure_fato': rng.choice(('F1', 'F2')), 'arrival_fato': rng.choice(('F1', 'F2'))}
                   for index in range(14)]
        for index in range(rng.randrange(0, 6)):
            kind = rng.choice(('departure', 'arrival'))
            assert split.acquire(flights[index], routes[index], kind) == whole.acquire(
                flights[index], routes[index], kind)
        split.begin_pass(check=False)
        for _ in range(30):
            prepared = []
            for member in rng.sample(range(14), rng.randrange(1, 4)):
                if (flights[member]['flight_id'], 'departure') in whole.claims:
                    continue
                for asked in rng.sample(range(14), 3):
                    assert (split.blockers(flights[asked], routes[asked], 'departure')
                            == whole.blockers(flights[asked], routes[asked], 'departure'))
                answer = split.acquire(flights[member], routes[member], 'departure')
                assert answer == whole.acquire(flights[member], routes[member], 'departure')
                if not answer:
                    prepared.append(member)
                assert list(split._geometry) == list(whole._geometry)
            if rng.random() < .3:
                for member in prepared:
                    split.confirm(flights[member]['flight_id'], 'departure')
            else:
                for member in reversed(prepared):
                    assert (split.release(flights[member]['flight_id'], 'departure')
                            == whole.release(flights[member]['flight_id'], 'departure'))
            assert list(split.claims) == list(whole.claims)
            assert list(split._blockers) == list(whole._blockers)
        split.end_pass(check=True)
