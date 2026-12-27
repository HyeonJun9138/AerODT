"""What the days of the arrivals that run low have in common: days/reserve_*.py."""
TIMES = ('off_block_s', 'lift_off_s', 'handoff_s', 'touchdown_s', 'in_block_s', 'turnaround_s')
# What leaves no event of its own: the beginning of a reason, and the short name under which day.py counts it.
SPOKEN = {'잔량 보호 우선 착륙 ': 'gives up its slot', '잔량 보호 착륙장 변경 ': 'pad changed without a stand',
          '비상 착륙을 위해 겸용': 'share of departures used', '착륙편과 이륙 경로 분리 대기': 'departure waits for a landing',
          '저속 접근편과 마주침': 'cruise slows for an approach', '변경 경로에서 주기장 도착 전': 'change would run the battery out',
          '진입 지점 도착 간격': 'both would reach the entry', '같은 착륙장의 접지 간격': 'both would touch down on one pad',
          '하강 중인 도착편의 상승': 'an arrival comes down through the climb', '상승 종료 지점 도착': 'an arrival waits at the end of the climb',
          '비행경로 교차 시각': 'paths cross', '같은 패드 접근편 도착 전': 'too late to climb away before an arrival'}
# Why a departure stays on its stand or on its pad, as its blockers say it.
KEEPS_WAITING = ('climb_merge', 'arrival_fix', 'approach_crossing', 'entry_merge', 'pad_merge', 'shared_leg', 'route_crossing',
                 'reserve_arrival_priority', 'arrival_wait_budget', 'arrival_on_approach')


def seen(engine):
    """The new rules as they show in permits, instructions and decisions, once per block and aircraft."""
    texts = []
    for aircraft in engine.aircraft.values():
        permit = aircraft.clearance
        texts += [permit.reason, permit.gate_reason] if permit is not None else []
        for told in (aircraft.instruction, aircraft.hold):
            texts.append((told or {}).get('reason'))
        if permit is not None and permit.deferred_stand and permit.approach_started_s and engine.psu.reserve_priority.level(permit.flight_id):
            yield 'reported approach'
        if permit is not None and aircraft.airborne and engine.psu.reserve_priority.level(permit.flight_id) == 2:
            texts.append(engine._arrival_departure_capacity(permit.vertiport, permit.fato, permit.flight_id, engine.time_s).reason)
    for event in engine.events[-60:]:
        texts += [event.get('reason'), *(row.get('reason') for row in event.get('candidates') or () if isinstance(row, dict))]
        yield from (row.get('reason') for row in event.get('blockers') or () if row.get('reason') in KEEPS_WAITING)
    for row in engine.diagnostics[-60:]:
        texts.append(str(row))
    yield from leaves_nevertheless(engine)
    for start, name in SPOKEN.items():
        yield from (name for text in texts if text and start in str(text))


def leaves_nevertheless(engine):
    """Departures on their pad that may go although an arrival comes down through their climb: it turns away first, or their pad is needed."""
    from solutions.aam.integrated_operations.mission import route_eta, traffic_awareness
    level, rules = engine.psu.reserve_priority.level, engine.policy
    spacing_s = rules['psu'].get('entry_spacing_s') or 150.
    for aircraft in engine.aircraft.values():
        if aircraft.phase not in ('gate_out', 'takeoff') or aircraft.external or not aircraft.flight or not aircraft.route:
            continue
        port, pad, phases = aircraft.flight['origin'], aircraft.flight['departure_fato'], aircraft.route.phases
        takeoff = next((index for index, phase in enumerate(phases) if phase.stage == 'takeoff'), None)
        if takeoff is None or max(abs(aircraft.latitude-phases[takeoff].points[0][0]), abs(aircraft.longitude-phases[takeoff].points[0][1])) > 2e-5:
            continue
        climb = [phases[takeoff].points[0], *(point for phase in phases if phase.stage == 'climb' for point in phase.points)]
        needed = any(permit.kind == 'arrival' and permit.vertiport == port and permit.fato == pad and permit.used_s is None and permit.released_s is None
                     and level(permit.flight_id) for permit in engine.psu.clearances())
        for other in engine.aircraft.values():
            route = other.route
            if (not other.flight or other.flight['destination'] != port or not route or route.descent_index is None or other.index != route.descent_index
                    or other.flight.get('arrival_fato') == pad):
                continue
            phase, leg = route.phases[other.index], max(0, int(other.telemetry.get('segment_index', 0) or 0))+1
            way = [(other.latitude, other.longitude, other.altitude), *phase.points[leg:]]
            if not traffic_awareness.approach_reaches_climb(climb, way, other.heading, 10., 120., 45., spacing_s):
                continue
            if needed:
                yield 'leaves a pad that is needed'
            if other.phase != 'hold' and phase.detail.get('psu_bay_leg') == leg and not level(other.flight['flight_id']):
                legs = sum(len(phase.points)-1 for phase in phases[takeoff:] if phase.stage in ('takeoff', 'climb'))
                outbound = route_eta.entry_path(aircraft.route, {}, first_index=takeoff, heading=aircraft.heading)[:legs+1]
                if traffic_awareness.climb_gap_at_bay(outbound, way, other.telemetry.get('velocity_ned_mps'), {}):
                    yield 'leaves before an arrival comes back from its bay'


def only(arguments, flights):
    """The day with these flights and the aircraft that fly them."""
    schedule, names = arguments['schedule'], {flight['aircraft_id'] for flight in flights}
    arguments['schedule'] = dict(schedule, flights=flights, aircraft=[row for row in schedule['aircraft'] if row['aircraft_id'] in names])
    return arguments


def earliest(arguments, fleet):
    """The aircraft that leave first, with all their flights."""
    first = sorted(arguments['schedule']['aircraft'], key=lambda row: (row['first_off_block_s'], row['aircraft_id']))[:fleet]
    names = {row['aircraft_id'] for row in first}
    only(arguments, [flight for flight in arguments['schedule']['flights'] if flight['aircraft_id'] in names])
    return [row['aircraft_id'] for row in first]


def rush(arguments, ports, spacing_s, together=1):
    """The first flights to a few vertiports leave shortly after each other and arrive as a crowd."""
    first = {}
    for flight in arguments['schedule']['flights']:
        first.setdefault(flight['aircraft_id'], flight)
    opens, moved = min(flight['off_block_s'] for flight in first.values()), {}
    for port in ports:
        for turn, flight in enumerate(flight for flight in first.values() if flight['destination'] == port):
            earlier = flight['off_block_s']-(opens+spacing_s*(turn//together))
            moved[flight['flight_id']] = dict(flight, **{name: flight[name]-earlier for name in TIMES if flight.get(name) is not None})
    names = {flight['aircraft_id'] for flight in moved.values()}
    only(arguments, [moved.get(flight['flight_id'], flight) for flight in arguments['schedule']['flights'] if flight['aircraft_id'] in names])
    return sorted(names)


def meet(arguments, ports, spacing_s, leaves_s, together=1):
    """A crowd as in `rush`, and the aircraft that stand at these vertiports leave when it arrives."""
    first = {}
    for flight in arguments['schedule']['flights']:
        first.setdefault(flight['aircraft_id'], flight)
    opens = min(flight['off_block_s'] for flight in first.values())
    away = {flight['flight_id'] for port in ports for flight in [row for row in first.values() if row['origin'] == port][:14]}
    leaving, moved = {}, {}
    for flight in first.values():
        if flight['flight_id'] in away:
            port = flight['origin']
            leaving[port] = leaving.get(port, -1)+1
            due = opens+leaves_s+spacing_s*leaving[port]
        elif flight['destination'] in ports:
            port = flight['destination'], 'comes'
            leaving[port] = leaving.get(port, -1)+1
            due = opens+spacing_s*(leaving[port]//together)
        else:
            continue
        moved[flight['flight_id']] = dict(flight, **{name: flight[name]-flight['off_block_s']+due for name in TIMES if flight.get(name) is not None})
    names = {flight['aircraft_id'] for flight in moved.values()}
    only(arguments, [moved.get(flight['flight_id'], flight) for flight in arguments['schedule']['flights'] if flight['aircraft_id'] in names])
    return sorted(names)


def drain(engine, charges, drained, note):
    """Nobody leaves with too little, so an arrival loses its charge when it has asked for its landing. None: it keeps what it has."""
    for aircraft in engine.aircraft.values():
        permit = aircraft.clearance
        if permit is None or not aircraft.airborne or permit.flight_id in drained:
            continue
        drained[permit.flight_id] = charge = charges[len(drained) % len(charges)]
        if charge is not None and aircraft.energy.soc_pct > charge:
            aircraft.energy.soc_pct = charge
            note('drained', permit.flight_id, charge)
