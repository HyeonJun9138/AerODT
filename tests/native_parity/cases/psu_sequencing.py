"""engine/simulation/psu_sequencing.py: pad calendars, stands, permits, landing order and departures.

A `day` is a small world: a seed drives a few aircraft between two or three vertiports through plausible lives and
disturbances. Every call is kept with its answer and with all it changed, so the first entry that differs names the call to
look at. The other kinds put one question in many ways.

Never asked, because nothing in the program asks it: `PadTimeline.separation`, `PadTimeline.busy_until`,
`VertiportResourceMonitor.resource_ids`, `PsuSequencer.landing_number` and `free_stand` of the two stand tables. The words of a
TypeError or AttributeError are Python's own and are left out.
"""
from copy import copy, deepcopy
import json
import math
import random
from types import SimpleNamespace

ARRIVAL, DEPARTURE = 'arrival', 'departure'
COMMAS = True


# Changed on purpose (repair 8 of 25 December): the reference kept the bays and the reports over a reset, the pad of a flight it
# forgot, and the first pad of a departure that asked again at another one. The cases do that first, for both programs.
def give_back_pads(service, name):
    for kind in (ARRIVAL, DEPARTURE):
        permit = service.clearance(name, kind)
        if permit is not None:
            service.pad(permit.vertiport, permit.fato).release(name)


def move_departure(service, name, vertiport, fato):
    permit = service.clearance(name, DEPARTURE)
    if permit is not None and permit.used_s is None and permit.released_s is None and (permit.vertiport, permit.fato) != (vertiport, fato):
        service.pad(permit.vertiport, permit.fato).release(name)
        permit.vertiport, permit.fato = vertiport, fato


def cases(rng, count):
    kinds = (numbers, permit, calendar, calendar, stands, stands, monitor, monitor, blockers, blockers, blockers, blockers, capacity,
             capacity, capacity, bundle, bundle, bundle, plan, plan, plan, order, order, order, order, order, walk, walk, walk, walk,
             walk, story, story, day, day, day, day, day, day, day)
    while True:
        yield rng.choice(kinds)(rng)


def run(case):
    from engine.simulation import psu_sequencing as psu
    kind, *given = case
    return globals()[f'run_{kind}'](psu, *given)


def attempt(function, *given, **named):
    try:
        return function(*given, **named)
    except (ValueError, KeyError, RuntimeError) as error:
        return type(error).__name__, str(error)
    except (TypeError, AttributeError) as error:
        return type(error).__name__


def vars_of(answer, *names):
    return tuple(getattr(answer, name) for name in names)


# ---- the numbers of an operator ---------------------------------------------------------------------------------------------

TUNING = dict(fato_landing_separation_s=(90., 60, 45., 30., 0., 120.), fato_departure_separation_s=(60., 45, 90., 0.),
              fato_mixed_separation_s=(75., 90., 60., 120, 0.), minimum_hold_s=(20., 0., 5, 60.),
              maximum_hold_s=(1800., 600., 200, 90., 0.), stand_wait_s=(120., 30., 0), eat_revision_s=(20., 0., 5., 60),
              reassign_stand=(True, True, False), manual_arrival_priority=(True, False),
              arrival_sequence_policy=('balanced', 'reserve', 'eta'))
MEMBERS = ('landing_separation_s', 'departure_separation_s', 'mixed_separation_s', 'minimum_hold_s', 'maximum_hold_s',
           'stand_wait_s', 'reassign_stand', 'manual_arrival_priority', 'eat_revision_s', 'arrival_sequence_policy')


def tuning(rng, share=.4):
    return {name: rng.choice(values) for name, values in TUNING.items() if rng.random() < share}


def numbers(rng):
    given = tuning(rng, .6)
    for name in rng.sample(list(TUNING)[:-1], 2):
        if rng.random() < .4:
            given[name] = rng.choice((1, '45', ' 7.5 ', True, 0, '', None, 'x', math.nan, math.inf, [], [0]))
    if rng.random() < .5:  # as the policy of the operator is handed over: with numbers that are somebody else's
        given.update(final_guard_s=15., predictive_arrivals=True, approach_headway_s=30)
    written = {name: rng.choice((0., 33, 45.5)) for name in rng.sample(MEMBERS[:6], 2)}
    return 'numbers', given, dict(written, reassign_stand=rng.random() < .5)


def run_numbers(psu, given, written):
    made = attempt(psu.Tuning, **given)
    if not isinstance(made, psu.Tuning):
        return made
    before = [getattr(made, name) for name in MEMBERS]
    for name, value in written.items():
        setattr(made, name, value)
    kinds, after = [type(value).__name__ for value in before], [getattr(made, name) for name in MEMBERS]
    return before, kinds, after, attempt(setattr, made, 'other', 1)


# ---- a permit by itself -----------------------------------------------------------------------------------------------------

def forecast(rng):
    known = rng.random() < .8
    return dict(policy=rng.choice(('balanced', 'reserve', 'eta')), order=rng.randrange(1, 9), expected_wait_s=rng.uniform(0., 300.),
                group_warning=None, group_warning_level=None, touchdown_soc_pct=rng.uniform(5., 60.) if known else None,
                direct_touchdown_soc_pct=rng.uniform(5., 60.) if known else None, touchdown_shortfall_pct=0. if known else None,
                reserve_soc_pct=20. if known else None, critical_soc_pct=10. if known else None,
                expected_touchdown_s=rng.uniform(0., 900.), pad_vacate_s=rng.uniform(0., 60.), reason='도착 예측 갱신')


def bay(rng):
    place = tuple(rng.uniform(-1., 1.) for _ in range(3))
    return dict(owner='K1', port='VP001', slot='VP001/F1/1', target=place, rejoin=place[::-1],
                state=rng.choice(('assigned', 'enroute', 'holding', 'moving', 'returning')), assigned_s=rng.uniform(0., 90.),
                move_start=None)


def members(rng):
    """Everything somebody may write into a permit."""
    time = lambda: rng.choice((None, 0., 600., rng.uniform(0., 90000.)))
    return dict(stand=rng.choice((None, 'G1', 'G2')), state=rng.choice(('granted', 'holding', 'refused')),
                hold_s=rng.uniform(0., 90.), cleared_s=rng.uniform(0., 900.), reason=rng.choice(('대기 없음', '예측 슬롯 대기')),
                released_s=time(), eta_s=time(), approach_s=time(), approach_started_s=time(), final_authorized_s=time(),
                prediction_s=time(), revision=rng.choice((None, 0, 3)), used_s=time(), eat_s=time(),
                eat_revision=rng.choice((None, 0, 2)), eat_revised_s=time(), eat_moved_s=time(),
                planned_stand=rng.choice((None, 'G1')), gate_revision=rng.choice((None, 0, 1)),
                gate_reason=rng.choice((None, '계획 주기장 유지')), gate_release_aircraft_id=rng.choice((None, 'A1')),
                gate_available_s=time(), landing_staging=rng.choice((None, True, False)),
                approach_mode=rng.choice((None, 'initial', 'full')), holding_assignment=rng.choice((None, bay(rng))),
                deferred_stand=rng.choice((None, True, False)), arrival_forecast=rng.choice((None, forecast(rng))))


def permit(rng):
    given = dict(flight_id='K1', vertiport='VP001', fato='F1', kind=rng.choice((ARRIVAL, DEPARTURE)), sequence=rng.randrange(1, 90),
                 requested_s=rng.uniform(0., 900.), wanted_s=rng.uniform(0., 900.), **members(rng))
    written = members(rng)
    return 'permit', given, {name: written[name] for name in rng.sample(list(written), 6)}


def run_permit(psu, given, written):
    first = psu.Clearance(**given)
    before, holding = first.as_dict(), first.holding
    second = copy(first)
    for name, value in written.items():
        setattr(second, name, value)
    return (before, holding, first.as_dict(), second.as_dict(), second.holding, [getattr(second, name) for name in written],
            second.arrival_forecast is second.arrival_forecast, first == second, first in {first: 1},
            attempt(setattr, first, 'other', 1), json.dumps(before, ensure_ascii=False))


# ---- the calendar of a pad --------------------------------------------------------------------------------------------------

def calendar(rng):
    base, steps = rng.choice((0., 25000.)), []
    for _ in range(rng.choice((2, 5, 10, 25))):
        flight, kind = rng.choice('ABCDE'), rng.choice((ARRIVAL, DEPARTURE))
        start = base + rng.choice((0., 30, 60., 75., 90., 150., 160., 240., rng.uniform(0., 900.)))
        steps.append(rng.choice((('hold', start, rng.choice((90., 60, 45.5)), flight, kind), ('hold', start, 60., flight, kind),
                                 ('release', flight), ('earliest', start, kind, rng.choice((90., 60., 0)),
                                                       rng.choice((None, flight))),
                                 ('earliest', start, kind, rng.choice((90., 60.)), rng.choice((None, flight))),
                                 ('observed', start, flight, kind), ('slots', start, flight, kind),
                                 ('tuning', rng.choice(MEMBERS[:3]), rng.choice((0., 45, 90., 130.))))))
    return 'calendar', rng.choice((None, tuning(rng))), steps


def run_calendar(psu, given, steps):
    shared = None if given is None else psu.Tuning(**given)
    pad = psu.PadTimeline('VP001:F1', shared)
    found = [pad.id, shared is None or pad.tuning is shared]
    for name, *step in steps:
        if name in ('hold', 'release'):
            getattr(pad, name)(*step)
        elif name == 'earliest':
            wanted, kind, duration, exclude = step
            found.append(pad.earliest(wanted, kind, duration) if exclude is None
                         else pad.earliest(wanted, kind, duration, exclude=exclude))
        elif name == 'observed':
            pad.observed.append(tuple(step))
        elif name == 'slots':  # a calendar put together somewhere else, in order like every calendar
            start, flight, kind = step
            pad.slots = sorted([slot for slot in pad.slots if slot[2] != flight] + [(start, start+60., flight, kind)],
                               key=lambda slot: slot[0])
        else:
            setattr(pad.tuning, *step)
        found.append((list(pad.slots), list(pad.observed), len(pad.slots)))
    return found


# ---- stands -----------------------------------------------------------------------------------------------------------------

def layout(rng, stands=(1, 2, 3, 4, 6)):
    return dict(fatos=[dict(id=f'F{index+1}') for index in range(rng.choice((1, 2, 2, 3, 4)))],
                gates=[dict(id=f'G{index+1}') for index in range(rng.choice(stands))], chargers=[dict(id='C1')])


def operators_of(layouts, ttl=10.):
    from solutions.aam.integrated_operations.mission.vertiport_operator import VertiportOperators
    return VertiportOperators([dict(id=port, layout=given) for port, given in layouts.items()], report_ttl_s=ttl)


def stands(rng):
    layouts, steps = {'VP001': layout(rng, (2, 3)), 'VP002': layout(rng, (1, 2))}, []
    for _ in range(rng.choice((5, 15, 40))):
        port, stand = rng.choice(('VP001', 'VP001', 'VP002')), rng.choice(('G1', 'G1', 'G2', 'G2', 'G3', 'G9'))
        flight, aircraft = rng.choice(('K1', 'K2', 'K3')), rng.choice(('A1', 'A2', 'K1'))
        table = rng.choice(('by_stand', 'reserved'))
        place = (port, stand)
        steps.append(rng.choice((('occupant', *place), ('reservation', *place), ('free', *place, rng.choice((None, flight))),
                                 ('free', *place), ('reserve', *place, flight), ('reserve', *place, flight),
                                 ('occupant', port, None), ('reservation', port, None), ('free', port, None, flight),
                                 ('reserve_future', *place, flight, rng.choice((None, aircraft))),
                                 ('reserve_future', *place, flight, aircraft), ('unreserve', *place, flight),
                                 ('take', *place, aircraft), ('take', *place, aircraft),
                                 ('occupy_reserved', *place, flight, aircraft), ('occupy_reserved', *place, flight, aircraft),
                                 ('release', *place, rng.choice((None, aircraft))), ('release', *place),
                                 ('take_stand', *place, aircraft), ('leave_stand', *place, rng.choice((None, aircraft))),
                                 ('set', table, place, flight), ('set', table, place, aircraft), ('delete', table, place),
                                 ('clear', table), ('read', table, place), ('read', table, place),
                                 ('state', rng.choice(('stand', 'stand', 'fato')), port, rng.choice(('G1', 'G2', 'F1')),
                                  rng.choice(('available', 'closed', 'maintenance'))), ('time', rng.choice((1., 4., 11.))))))
    return 'stands', layouts, rng.random() < .6, steps


def table_read(table, key):
    """All the ways in which a table of stands is read."""
    return (attempt(lambda: table[key]), table.get(key), key in table, len(table), bool(table), list(table), list(table.items()),
            list(table.values()), dict(table), deepcopy(table), table == dict(table), table == {}, repr(table))


def run_stands(psu, layouts, reported, steps):
    now, operators = 100., operators_of(layouts) if reported else None
    service = psu.PsuSequencer(now=now)
    if operators:
        service.attach_vertiports(operators, now_s=now)
    found = []
    for name, *step in steps:
        held = service._stands
        if name in ('set', 'delete', 'clear', 'read'):
            table, *step = getattr(held, step[0]), *step[1:]
            answer = attempt({'set': table.__setitem__, 'delete': table.__delitem__, 'clear': table.clear,
                              'read': lambda key: table_read(table, key)}[name], *step)
        elif name in ('take_stand', 'leave_stand'):
            answer = attempt(getattr(service, name), *step)
        elif name == 'state':
            kind, port, identifier, state = step
            answer = attempt(lambda: operators and bool(operators.set_operational_state(port, kind, identifier, state, now_s=now)))
        elif name == 'time':
            now += step[0]
            answer = operators and len(operators.heartbeat(now))
        else:
            answer = attempt(getattr(held, name), *step)
        found.append((name, answer, dict(held.by_stand), dict(held.reserved), operators and service.resource_monitor.mutations))
    return found


# ---- what the operators report ----------------------------------------------------------------------------------------------

def report(rng, port, sequence, now):
    held = lambda owners: rng.choice((None, None, *owners))
    states = ('available',)*5 + ('closed', 'maintenance', 'unknown')
    resources = [dict(resource_id=identifier, resource_type=kind, operational_state=rng.choice(states),
                      occupant_id=held(('A1', 'A2', 'K1')), reservation_id=held(('K1', 'K2')), revision=rng.randrange(9))
                 for kind, identifiers in (('fato', ('F1', 'F2')), ('stand', ('G1', 'G2', '7')), ('charger', ('C1',)))
                 for identifier in identifiers]
    rng.shuffle(resources)
    return dict(vertiport_id=port, operator_id=f'vertiport:{port}', sequence=sequence, observed_s=now,
                valid_until_s=now+rng.choice((10., 0., 30.)), resources=resources[:rng.choice((6, 6, 3, 0))])


def monitor(rng):
    now, steps = 100., []
    for _ in range(rng.choice((4, 12, 30))):
        now += rng.choice((0., 0., 1., 6., 11.))
        port, kind = rng.choice(('VP001', 'VP002', 'VP003')), rng.choice(('stand', 'stand', 'fato', 'charger'))
        identifier = rng.choice(('G1', 'G2', '7', 7, 'F1', 'C1', 'G9'))
        when = rng.choice((None, None, now, now+rng.choice((-20., -5., 5., 20.))))
        steps.append(rng.choice((
            ('ingest', report(rng, port, rng.randrange(1, 12), now), rng.choice(('object', 'object', 'dict'))),
            ('ingest', report(rng, port, rng.randrange(1, 12), now), 'object'),
            ('ingest', rng.choice((None, 'x', {}, dict(message_type='other'))), 'odd'),
            ('advance', rng.choice((now, now, now-5.))), ('report', port, when), ('resource', port, kind, identifier, when),
            ('usable', port, kind, identifier, rng.choice((None, 'K1', 'A1')), when), ('usable', port, kind, identifier),
            ('occupants', kind, when), ('reservations', kind, when), ('occupants', kind), ('reservations', kind), ('clear',))))
    if rng.random() < .1:
        steps.append(('moments', kind, now-15.))
    return 'monitor', steps


def run_monitor(psu, steps):
    from engine.contracts.vertiport_resources import VertiportResourceReport, VertiportResourceState
    watch, taken, found = psu.VertiportResourceMonitor(), {}, []
    for name, *step in steps:
        if name == 'ingest':
            given, form = step
            if form != 'odd':
                given = VertiportResourceReport(**dict(given, resources=tuple(VertiportResourceState(**row)
                                                                              for row in given['resources'])))
                if form == 'dict':
                    given = given.as_dict()
                else:
                    taken[id(given)] = given
            answer = attempt(watch.ingest, given)
        elif name == 'moments':  # more of them than the old monitor kept answers for
            kind, first = step
            answer = [watch.occupants(kind, first + .5*index) for index in range(70)]
        else:
            answer = attempt(getattr(watch, name), *step)
            if name == 'report' and answer is not None:
                answer = answer.as_dict(), answer is watch.report(step[0], step[1])
            elif name == 'resource' and answer is not None:
                answer = answer.as_dict()
        found.append((name, answer, watch.now_s, watch.mutations, [(port, kept.sequence) for port, kept in watch._reports.items()]))
    return found


# ---- what stands in the way of a departure ----------------------------------------------------------------------------------

def overlap(rng):
    return dict(reason='terminal_paths_overlap', horizontal_m=rng.uniform(0., 150.), vertical_gap_m=rng.uniform(0., 50.),
                first_stage='takeoff', second_stage=rng.choice(('descent', 'landing')))


def arrival_row(rng, now):
    """An arrival whose path crosses that of the departure, as the engine describes it: one that has waited long enough to go
    first, except for up to three of the reasons why another one does not."""
    row = dict(departure_window=None, flight_id=f'K{rng.randrange(2, 9)}', airborne=True, failed=False,
               clearance_state=rng.choice(('granted', 'holding')), clearance_released_s=None, stand='G1',
               approach_s=rng.choice((now-100., now-1., now+.5, now+.4, now+.5002)), approach_started_s=None,
               hold_seconds=rng.choice((90., 120., 300.)), assignment=None, queue_return_clear=True, instruction_action=None,
               vertiport=rng.choice(('VP001', 'VP001', 'VP002')), fato=rng.choice(('F1', 'F2')),
               overlap=rng.choice((overlap(rng), overlap(rng), {}, None)))
    others = dict(airborne=(False, None), failed=(True,), clearance_state=('refused',), clearance_released_s=(now-5.,), stand=(None,),
                  approach_s=(None, now+.5, now+.6, now+90.), approach_started_s=(now-30.,),
                  hold_seconds=(0., 74.9, 75, 89.9, 90., None), assignment=(bay(rng), bay(rng), dict(bay(rng), state='holding')),
                  queue_return_clear=(False, None), instruction_action=('yield', 'wait_clear', 'proceed'))
    for name in rng.sample(list(others), rng.choice((0, 0, 1, 1, 2, 3))):
        row[name] = rng.choice(others[name])
    if rng.random() < .35:
        row['departure_window'] = rng.choice((dict(fits=False, reason='departure_window_unproven'),
                                              dict(fits=rng.random() < .4, reason='arrival_window_too_short',
                                                   departure_clear_s=now+rng.uniform(30., 90.),
                                                   arrival_guard_s=now+rng.uniform(10., 200.))))
    return row


def terminal_row(rng):
    if rng.random() < .1:
        return dict(reason='terminal_geometry_missing', flight_id='K9', operation=DEPARTURE, vertiport='VP001', fato='F2')
    return dict(overlap(rng), flight_id=f'K{rng.randrange(2, 9)}', operation=rng.choice((ARRIVAL, DEPARTURE)), vertiport='VP001',
                fato=rng.choice(('F1', 'F2')))


def situation(rng, now):
    """The observations that come with the question of one departure."""
    pads = [((port, pad), rng.choice(('K1', 'K2', 'K3'))) for port in ('VP001', 'VP002') for pad in ('F1', 'F2', 'F3')
            if rng.random() < .3]
    return dict(terminal_conflicts=[terminal_row(rng) for _ in range(rng.choice((0, 0, 0, 1, 2)))], pad_occupants=pads,
                adjacent_fatos=rng.choice((['F1'], ['F1', 'F2'], ('F1', 'F2', 'F3'), [], {'F1', 'F2'})),
                arrival_conflicts=[arrival_row(rng, now) for _ in range(rng.choice((0, 0, 1, 1, 2, 5)))],
                predictive_arrivals=rng.random() < .9, terminal_enabled=rng.random() < .9,
                distinct_fatos_separated=rng.random() < .3, taxi_s=rng.choice((0., 0., 40., -5., rng.uniform(0., 200.))),
                climb_s=rng.choice((0., 52., rng.uniform(0., 90.))))


def blockers(rng):
    now = rng.choice((0., 500., 25000.5))
    named = situation(rng, now)
    if rng.random() < .2:
        for name in rng.sample(list(named), 6):
            del named[name]
    odd = [rng.choice((dict(flight_id='X', reason='terminal_overlap'), dict(flight_id='X'),
                       dict(flight_id='X', reason=None)))] if rng.random() < .15 else []
    return ('blockers', now, tuning(rng, .3), named, odd, rng.choice((None, 'open', 'closed', 'silent', 'unknown')),
            dict(needed=rng.choice((now, now+60., now-30., now+rng.uniform(0., 300.))), conflict=rng.random() < .15,
                 booked=rng.choice((None, now, now+100.)), repeat=rng.random() < .5,
                 arrivals=[deferred(rng, index) for index in range(rng.choice((0, 0, 1, 2, 3)))]))


def deferred(rng, index):
    """An arrival to the pad of the departure or the next one, its battery, and how far it has come."""
    return dict(name=rng.choice((f'A{index}', f'A{index}', 'K1')), fato=rng.choice(('F1', 'F1', 'F1', 'F2')), defer=rng.random() < .85,
                eta=rng.choice((30., 100., rng.uniform(0., 300.))), holding=rng.random() < .6,
                soc=rng.choice((60., 22., 24., 12., rng.uniform(5., 60.))), stage=rng.choice(('asks', 'asks', 'comes down', 'comes down', 'may land', 'has landed')))


def let_in(service, arrivals, now):
    for row in arrivals:
        service.request_arrival(flight_id=row['name'], vertiport='VP001', fato=row['fato'], stand='G1', earliest_s=now+row['eta'], now_s=now,
                                defer_stand=row['defer'])
    seen = {row['name']: dict(eta_s=now+row['eta'], remaining_s=row['eta'], unimpeded_touchdown_soc_pct=row['soc'],
                              hold_soc_pct_per_s=.05, reserve_soc_pct=20., critical_soc_pct=10., holding=row['holding'], approach_ready=True,
                              gate_cost_pct=.5) for row in arrivals}
    service.refresh_arrivals(seen, now)
    for name, row in seen.items():
        service.reserve_priority.assess(service.clearance(name), row, now)
    for row in arrivals:
        if row['stage'] != 'asks':
            attempt(service.begin_approach, row['name'], now)
        if row['stage'] in ('may land', 'has landed'):
            attempt(service.commit_final_arrival, row['name'], now)
        if row['stage'] == 'has landed':
            attempt(service.mark_used, row['name'], ARRIVAL, now)


def run_blockers(psu, now, given, named, odd, facility, asked):
    service = psu.PsuSequencer(now=now, tuning=psu.Tuning(**given))
    if facility:
        operators = operators_of({'VP001': dict(fatos=[] if facility == 'unknown' else [dict(id='F1'), dict(id='F2')],
                                                gates=[dict(id='G1')])})
        service.attach_vertiports(operators, now_s=now - (60. if facility == 'silent' else 0.))
        if facility == 'closed':
            operators.set_operational_state('VP001', 'fato', 'F1', 'closed', now_s=now)
    let_in(service, asked['arrivals'], now)
    found = attempt(service.departure_blockers, flight_id='K1', origin='VP001', fato='F1', now_s=now, **named)
    if not isinstance(found, list):
        return found
    def told(**moved):
        return [(row['flight_id'], row['reason']) for row in service.departure_blockers(
            flight_id='K1', origin='VP001', fato='F1', now_s=now, **{**named, **moved}) if 'arrival' in str(row.get('reason'))]

    limits = [turning_point(lambda seconds, name=name: told(**{name: seconds}), low, 600.) for name in ('taxi_s', 'climb_s') for low in (-50., 0.)]
    text, untouched = json.dumps(found, ensure_ascii=False), all(row is not given for row in found
                                                                 for given in named.get('terminal_conflicts', ()))
    rows = found + odd
    if asked['booked'] is not None:
        service.request_departure(flight_id='K2', vertiport='VP001', fato='F1', earliest_s=asked['booked'], now_s=now)
    first = service.assess_departure(flight_id='K1', blockers=rows)
    answers = [service.authorize_departure(flight_id='K1', vertiport='VP001', fato='F1', earliest_s=asked['needed'], now_s=now,
                                           blockers=rows, committed_arrival_conflict=asked['conflict'])
               for _ in range(1 + asked['repeat'])]
    return (found, text, untouched, [(answer.state, answer.reason, answer.blockers, answer.granted,
                                      answer.clearance and answer.clearance.as_dict()) for answer in (first, *answers)],
            [answer.clearance is service.clearance('K1', DEPARTURE) for answer in answers], list(service.pad('VP001', 'F1').slots),
            rows == found + odd, limits)


# ---- how many pads are kept for departures ----------------------------------------------------------------------------------

def capacity(rng):
    pads = [f'F{index+1}' for index in range(rng.choice((1, 2, 3, 4, 6)))]
    some = lambda share, extra=(): [pad for pad in (*pads, *extra) if rng.random() < share]
    named = dict(takeoff_fatos=some(.9, pads[:1]))
    for name, share in (('dedicated_takeoff_fatos', .2), ('unavailable_fatos', .15), ('currently_blocked_fatos', .3),
                        ('candidate_blocked_fatos', .5)):
        if rng.random() < .8:
            named[name] = rng.choice((list, tuple, set))(some(share, ('F9',)))
    if rng.random() < .9:
        named['pending_departures'] = rng.choice(((), ['K1'], ['K1', 'K2', 'K1'], ('K3', 'K2')))
    if rng.random() < .6:
        named['reserve_ratio'] = rng.choice((.5, 0., 1, .25, .34, 1.5, -1., math.nan, math.inf, 2/3))
    if rng.random() < .2:
        named['enabled'] = rng.random() < .5
    if rng.random() < .7:
        named['simultaneous_departure_capacity'] = rng.choice((None, 0, 0, 0, 1, 2, -1, 5))
    if rng.random() < .35:
        named['candidate_already_committed'] = rng.random() < .8
    return 'capacity', named


def run_capacity(psu, named):
    answer = psu.PsuSequencer().protect_departure_capacity(**named)
    return vars_of(answer, 'state', 'reason', 'required', 'available_before', 'available_after', 'pending_departures',
                   'blocked_fatos', 'granted')


# ---- departures that have to move together ----------------------------------------------------------------------------------

def bundle(rng):
    ports = [f'VP{index+1:03d}' for index in range(rng.choice((2, 3, 4, 6)))]
    rows = [dict(zip(('origin', 'destination'), rng.sample(ports, 2)), flight_id=f'K{index:02d}',
                 off_block_s=rng.choice((0., 60, 60., 300., rng.uniform(0., 900.))), aircraft_id=f'A{index}')
            for index in range(rng.choice((0, 1, 3, 6, 12, 25)))]
    rng.shuffle(rows)
    limits = {port: rng.choice((1, 2, 2, 3, 4, 0)) for port in ports if rng.random() < .95}
    demand = {port: max(0, limits.get(port, 2) + rng.choice((0, 0, 0, 0, -1, 1))) for port in ports if rng.random() < .95}
    for _ in range(rng.choice((0, 0, 1, 2))):  # numbers that make no sense, and halves
        rng.choice((limits, demand))[rng.choice(ports)] = rng.choice((math.nan, math.inf, -1, 1.5, .5, -math.inf))
    if rng.random() < .15:  # room for half an aircraft
        port = rng.choice(ports)
        limits[port] = demand.setdefault(port, 1) + .5
    if limits and rng.random() < .1:
        limits[rng.choice(list(limits))] = None
    return 'bundle', rows, limits, demand, [row['flight_id'] for row in rows[:6]] + ['K99'], rng.choice((None, 'all', 'some'))


def run_bundle(psu, rows, limits, demand, flights, ordered):
    order = psu.PsuSequencer.bundle_order(rows)
    named = {} if ordered is None else dict(ordered=order if ordered == 'all' else [row for row in order
                                                                                    if row['off_block_s'] < 400.])
    service = psu.PsuSequencer()
    return ([rows.index(row) for row in order], all(any(row is own for own in rows) for row in order),
            [psu.PsuSequencer.departure_bundle(flight, candidates=rows, capacity=limits, demand=demand, **named)
             for flight in flights], service.bundle_order(rows) == order, service.departure_bundle(flights[0],
                                                                                                   candidates=tuple(rows),
                                                                                                   capacity=limits, demand=demand))


# ---- which pads a departure uses --------------------------------------------------------------------------------------------

def plan(rng):
    now, options, ground = rng.choice((0., 25000.)), [], None
    if rng.random() < .35:  # ways that are as good as each other in all that is compared first
        way = dict(stage='gate_out', taxi=45., total=rng.choice((45., 600.)), blocked=[], wait=0.)
        for _ in range(rng.choice((2, 3, 5))):
            ground = dict(route_id=rng.choice(('R0', 'R1', 'R2', None)), rank=rng.choice((1, 1, 2, None, 0)), distance_m=80,
                          clear_distance_m=rng.choice((None, 0., 0., .3)), blocked_by=())
            options.append(dict(way, flight=dict(flight_id='K1', origin='VP001', destination='VP002', _departure_ground_route=ground,
                                                 departure_fato=rng.choice(('F1', 'F1', 'F3')),
                                                 arrival_fato=rng.choice(('F1', 'F1', 'F2')))))
    for index in range(0 if options else rng.choice((0,)*1+(1, 2, 2, 4, 4, 8))):
        if rng.random() < .8:
            ground = rng.choice((None, {}, dict(route_id=f'R{rng.randrange(4)}', rank=rng.choice((1, 2, 3, None, 0)),
                                                distance_m=rng.choice((None, 80, 212.4)),
                                                clear_distance_m=rng.choice((None, 0., 45.5, 80, 212.4)),
                                                blocked_by=rng.choice(((), [], None, ['A7'], ('A7', 'A8'))))))
        options.append(dict(flight=dict(flight_id='K1', origin='VP001', destination='VP002',
                                        departure_fato=rng.choice(('F1', 'F2', 'F3')), arrival_fato=rng.choice(('F1', 'F2')),
                                        **({} if ground is None and rng.random() < .5 else dict(_departure_ground_route=ground))),
                            stage=rng.choice(('gate_out', 'gate_out', 'takeoff')), taxi=rng.choice((0., 45, 80.5, 80.5)),
                            total=rng.choice((600., 600., 640, 45., rng.uniform(300., 900.))),
                            blocked=[terminal_row(rng) for _ in range(rng.choice((0, 0, 0, 1)))],
                            wait=rng.choice((0., 0., -5., 30, .04, rng.uniform(0., 300.)))))
    booked = [(port, pad, now+rng.choice((0., 60., 90., rng.uniform(0., 900.))), rng.choice((60., 90.)), f'D{index}', kind)
              for index, (port, pad, kind) in enumerate(rng.choice((('VP001', 'F1', DEPARTURE), ('VP001', 'F2', DEPARTURE),
                                                                    ('VP001', 'F1', ARRIVAL), ('VP002', 'F1', ARRIVAL),
                                                                    ('VP002', 'F2', ARRIVAL)))
                                                        for _ in range(rng.choice((0, 0, 2, 5, 10))))]
    seen = [(port, pad, now-rng.uniform(0., 100.), 'S1', rng.choice((ARRIVAL, DEPARTURE)))
            for port, pad in (('VP001', 'F1'), ('VP002', 'F1')) if rng.random() < .3]
    arrivals = [dict(flight_id=rng.choice((f'D{index}', f'I{index}')), vertiport=rng.choice(('VP002', 'VP002', 'VP001')),
                     fato=rng.choice(('F1', 'F2')), eta_s=now+rng.choice((-30., 600., rng.uniform(0., 900.))))
                for index in range(rng.choice((0, 1, 3, 8)))]
    return 'plan', now, tuning(rng, .3), options, booked, seen, arrivals, rng.random() < .6


def run_plan(psu, now, given, options, booked, seen, arrivals, metered):
    service, asked = psu.PsuSequencer(now=now, tuning=psu.Tuning(**given)), []
    for port, pad, *slot in booked:
        service.pad(port, pad).hold(*slot)
    for port, pad, *operation in seen:
        service.pad(port, pad).observed.append(tuple(operation))
    routes = [SimpleNamespace(phases=[SimpleNamespace(stage=option['stage'], duration_s=option['taxi']),
                                      SimpleNamespace(stage='takeoff', duration_s=20.)], option=option,
                              remaining_to_touchdown=lambda index, elapsed, total=option['total']: total + 7*index + 3*elapsed)
              for option in options]
    available = [(option['flight'], route) for option, route in zip(options, routes)]

    def entry_wait(flight, route, leaves):
        asked.append(('wait', options.index(route.option), leaves))
        return route.option['wait']

    def observe(flight, route):
        asked.append(('blockers', options.index(route.option), flight is route.option['flight']))
        return route.option['blocked']

    answer = attempt(service.select_departure_plan, available, now, arrivals, observe,
                     **(dict(entry_wait=entry_wait) if metered else {}))
    pads = [(key, pad.id, list(pad.slots), list(pad.observed)) for key, pad in service._pads.items()]
    if len(answer) != 3:  # nothing to choose from: only the kind of error counts
        return answer[0], asked, pads
    flight, route, assessment = answer
    place = next(index for index, known in enumerate(routes) if known is route)
    return place, flight is options[place]['flight'], assessment, json.dumps(assessment, ensure_ascii=False), asked, pads


# ---- who lands next ---------------------------------------------------------------------------------------------------------

def order(rng):
    """Arrivals in every state that permits can have, most of them on one pad and many at nearly the same time."""
    now, arrivals = rng.choice((0., 500., 25000.25)), []
    for index in range(rng.choice((1, 2, 3, 3, 5, 8))):
        remaining = rng.choice((0., 0., 60., 60., 60., 61., 120., 150., 150., 150., 151., 240., rng.uniform(0., 700.)))
        ago = lambda *choices: now - rng.choice(choices)
        state = rng.choice(('waits', 'waits', 'waits', 'begun', 'begun', 'committed', 'landed', 'landed', 'released', 'refused',
                            'no stand'))
        written = dict(requested_s=ago(0., 0., 5.), approach_s=rng.choice((None, now, now+.5, now+.5002, now-20., now-20., now+40.)))
        if rng.random() < .3:
            written['cleared_s'] = now + 100.
        if state in ('begun', 'committed', 'landed'):
            written['approach_started_s'] = ago(0., 14.9, 15., 30., 30., 45., 100.)
        if state in ('committed', 'landed') and rng.random() < .9:
            written['final_authorized_s'] = ago(0., 5., 5., 20.)
        if state == 'committed' and rng.random() < .2:
            written['stand'] = None
        if state == 'landed':
            written.update(used_s=ago(0., 10., 50., 100.), arrival_forecast=rng.choice((None, forecast(rng), forecast(rng))))
        elif state == 'released':
            written.update(released_s=ago(0., 10.), approach_started_s=rng.choice((None, now-15.)))
        elif state == 'refused':
            written['state'] = 'refused'
        elif state == 'no stand':
            written.update(stand=None, deferred_stand=rng.choice((None, False, True)))
        if rng.random() < .1:
            written['eta_s'] = rng.choice((None, math.nan, now+90.))
        if rng.random() < .1:
            written['gate_reason'] = rng.choice((None, '', '출발편 이탈 대기'))
        rows = []
        for _ in range(2):
            row = dict(eta_s=now+remaining+rng.choice((0., 0., 0., -45., -30., 25., .5, .5002)), remaining_s=remaining,
                       manual=rng.random() < .3)
            if rng.random() < .2:
                row['approach_ready'] = rng.choice((False, False, None))
                row['approach_wait_reason'] = rng.choice((None, '', '지상 이동 경로 대기'))
            if rng.random() < .2:
                row['pad_available_s'] = now + rng.choice((0., 90., 200., rng.uniform(0., 300.)))
            if rng.random() < .5:
                row.update(unimpeded_touchdown_soc_pct=rng.uniform(5., 60.), hold_soc_pct_per_s=rng.choice((.02, .2)),
                           reserve_soc_pct=20., critical_soc_pct=10., unimpeded_duration_s=remaining, final_descent_s=20.,
                           pad_vacate_s=rng.choice((12., 0., 45.)))
            rows.append(row if rng.random() < .95 else rng.choice((None, {}, dict(row, remaining_s=-1.), dict(row, eta_s=math.inf))))
        arrivals.append(dict(pad=rng.choice((('VP001', 'F1'),)*6 + (('VP001', 'F2'), ('VP002', 'F1'))), remaining=remaining,
                             stand=rng.choice(('G1', 'G2', 'G3', 'G4')), written=written, rows=rows, defer=rng.random() < .2))
    named = dict(tuning(rng, .2), manual_arrival_priority=rng.random() < .6)
    return ('order', now, named, arrivals, [index for index in range(len(arrivals)) if rng.random() < .95], rng.random() < .3,
            [(rng.sample(range(len(arrivals)), len(arrivals)), rng.choice((0., 0., .5, 15., 60.)), rng.choice((0., 12., 30)),
              rng.choice((0., 15., 30.)), rng.choice((1, 2, 3, 3.))) for _ in range(2)])


def run_order(psu, now, named, arrivals, seen, listed, rounds):
    service, found = psu.PsuSequencer(now=now, tuning=psu.Tuning(**named)), []
    permits = [service.request_arrival(flight_id=f'K{index+1}', vertiport=given['pad'][0], fato=given['pad'][1], stand=given['stand'],
                                       earliest_s=now+given['remaining'], now_s=now, defer_stand=given['defer'],
                                       **(dict(stands=['G1', 'G2', 'G3']) if listed else {}))
               for index, given in enumerate(arrivals)]

    def note(*answers):
        found.append((answers, [permit.as_dict() for permit in permits], [(key, list(pad.slots)) for key, pad in service._pads.items()]))

    note()
    for permit, given in zip(permits, arrivals):
        for name, value in given['written'].items():
            setattr(permit, name, value)
    for number, (turn, later, buffer_s, headway_s, capacity) in enumerate(rounds):
        names = [permits[index].flight_id for index in turn]
        note([service.begin_approach(name, now, headway_s=headway_s, capacity=capacity) for name in names])
        now += later
        note(attempt(service.refresh_arrivals, {f'K{index+1}': arrivals[index]['rows'][number] for index in seen}, now,
                     buffer_s=buffer_s))
        note([service.begin_approach(name, now+after) for after in (0., 30.) for name in names])
        note([service.commit_final_arrival(name, now) for name in names])
        note([(service.committed_arrival_earliest(vertiport='VP001', adjacent_fatos=pads),
               [service.committed_arrival_conflict(vertiport='VP001', adjacent_fatos=pads, needed_by_s=now+after)
                for after in (0., 60., 90., 150., 300.)]) for pads in (['F1'], ['F1', 'F2'], [])])
    return found


# ---- a few flights, any question at any moment -------------------------------------------------------------------------------

def walk(rng):
    """What a day asks rarely or never: a permit released before it was used, a second change of the pad, a stand that becomes
    free after the landing was due, an arrival and a departure of one flight on one pad. Times are relative to the moment."""
    steps = []
    for _ in range(rng.choice((6, 12, 12, 20))):
        flight, kind = rng.choice(('K1', 'K1', 'K1', 'K2')), rng.choice((ARRIVAL, ARRIVAL, DEPARTURE))
        pad, stand, eta = rng.choice(('F1', 'F2')), rng.choice(('G1', 'G2')), rng.choice((-30., 0., 0., 60., 150.))
        named = rng.choice(({}, {}, dict(stands=['G2', 'G1']), dict(stands=['G1']), dict(stands=[]), dict(defer_stand=True)))
        steps.append((rng.choice((0., 0., 0., .5, 15., 90., 200.)), *rng.choice((
            ('arrive', flight, pad, stand, eta, named), ('arrive', 'K1', pad, stand, eta, named), ('leave', flight, pad, eta),
            ('authorize', flight, pad, eta, rng.choice(({}, {}, dict(committed_arrival_conflict=True)))),
            ('refresh', {name: (eta, rng.choice(({}, {}, dict(approach_ready=False), dict(manual=True))))
                         for name in rng.choice((['K1'], ['K1', 'K2']))}),
            ('refresh', {'K1': (eta, {}), 'K2': (rng.choice((0., 60., 150.)), {})}), ('begin', flight), ('begin', 'K1'),
            ('commit', flight), ('commit', 'K1'), ('used', flight, kind), ('complete', flight, kind), ('complete', flight, kind),
            ('defer', flight), ('assign', flight, stand, rng.choice((None, 'A1'))),
            ('reassign', flight, pad, stand, eta, rng.random() < .7), ('reassign', 'K1', pad, stand, eta, rng.random() < .7),
            ('reconsider', flight), ('give back', flight), ('take', stand, rng.choice(('A1', 'K1', 'K2'))),
            ('go', stand, rng.choice((None, 'A1', 'K1'))), ('forget', flight),
            ('write', flight, kind, *rng.choice((('approach_s', .5), ('approach_s', .5002), ('cleared_s', 100.), ('stand', None),
                                                 ('eta_s', None))))))))
    return ('walk', rng.choice((0., 500.)), rng.choice((None, tuning(rng, .2))), rng.choice((None, None, 'at once', 'later')), steps)


def run_walk(psu, now, given, operated, steps):
    port, named = 'VP001', {} if given is None else dict(now=now, tuning=psu.Tuning(**given))
    service, found = psu.PsuSequencer(stands=lambda asked: ['G1', 'G2'], **named), []
    if operated:
        operators = operators_of({port: dict(fatos=[dict(id='F1'), dict(id='F2')], gates=[dict(id='G1'), dict(id='G2')])}, 1e6)
        service.attach_vertiports(operators, **({} if operated == 'later' else dict(now_s=now)))

    def write(flight, kind, name, value):
        permit = service.clearance(flight, kind)
        if permit is not None:
            setattr(permit, name, now + value if isinstance(value, float) else value)

    ask = {
        'arrive': lambda flight, pad, stand, eta, named: service.request_arrival(
            flight_id=flight, vertiport=port, fato=pad, stand=stand, earliest_s=now+eta, now_s=now, **named),
        'leave': lambda flight, pad, eta: move_departure(service, flight, port, pad) or service.request_departure(flight_id=flight, vertiport=port, fato=pad, earliest_s=now+eta,
                                                                    now_s=now),
        'authorize': lambda flight, pad, eta, named: move_departure(service, flight, port, pad) or service.authorize_departure(flight_id=flight, vertiport=port, fato=pad,
                                                                                 earliest_s=now+eta, now_s=now, **named),
        'refresh': lambda rows: service.refresh_arrivals({name: dict(eta_s=now+eta, remaining_s=max(0., eta), **more)
                                                          for name, (eta, more) in rows.items()}, now),
        'begin': lambda flight: service.begin_approach(flight, now), 'commit': lambda flight: service.commit_final_arrival(flight, now),
        'used': lambda flight, kind: service.mark_used(flight, kind, now),
        'complete': lambda flight, kind: service.complete(flight, kind, now),
        'defer': lambda flight: service.defer_departure(flight, '출발 연결 조정'),
        'assign': lambda flight, stand, leaving: service.assign_arrival_stand(flight, stand, now, '배정', expected_departure=leaving),
        'reassign': lambda flight, pad, stand, eta, taken: service.reassign_arrival(flight, pad, stand, now+eta, now, lambda: taken),
        'reconsider': lambda flight: service.reconsider_arrival(flight, now), 'give back': service.release_uncommitted_stand,
        'take': lambda stand, holder: service.take_stand(port, stand, holder), 'forget': lambda flight: give_back_pads(service, flight) or service.forget(flight), 'write': write,
        'go': lambda stand, holder: service.leave_stand(port, stand, holder)}
    for wait, name, *step in steps:
        now += wait
        answer = attempt(ask[name], *step)
        if isinstance(answer, psu.Clearance):
            answer = [service._log[index] is answer for index in range(len(service._log))]
        elif isinstance(answer, psu.DepartureDecision):
            answer = (answer.state, answer.reason, answer.clearance and answer.clearance.as_dict())
        found.append((name, answer, [permit.as_dict() for permit in service._log], list(service._clearances),
                      list(service._unreleased_clearances),
                      [(key, list(pad.slots), list(pad.observed)) for key, pad in service._pads.items()],
                      dict(service._stands.by_stand), dict(service._stands.reserved), service.statistics(),
                      [[permit.sequence for permit in service.clearances(**scope)] for scope in Day.SCOPES]))
    return found


# ---- one rule alone decides -------------------------------------------------------------------------------------------------

def story(rng):
    """Situations the other kinds hardly ever meet, each put so that the answer hangs on one rule."""
    return rng.choice((certain_landing, waits_in_its_bay, only_the_names_differ, named_stands, asked_again, side_by_side,
                       side_by_side, equal_slots))(rng)


def certain_landing(rng):
    """Nothing can land and take off at the same time here and the pad is in use: only a landing that is certain goes on."""
    return 'capacity', dict(takeoff_fatos=['F1', 'F2'], currently_blocked_fatos=['F1'],
                            candidate_blocked_fatos=rng.choice((['F1'], ['F2'], ['F1', 'F2'])), pending_departures=['K1'],
                            simultaneous_departure_capacity=0, candidate_already_committed=rng.random() < .7)


def waits_in_its_bay(rng):
    """Told to yield, an arrival without a bay lets the departure go first; one in its bay with a clear way out does not."""
    row = dict(departure_window=None, flight_id='K2', airborne=True, failed=False, clearance_state='holding', stand='G1',
               clearance_released_s=None, approach_s=499., approach_started_s=None, hold_seconds=300., overlap=overlap(rng),
               assignment=rng.choice((None, dict(bay(rng), state='holding'))), queue_return_clear=rng.random() < .8,
               instruction_action=rng.choice(('yield', 'wait_clear', 'proceed')), vertiport='VP001', fato='F2')
    return ('blockers', 500., {}, dict(arrival_conflicts=[row]), [], None,
            dict(needed=500., conflict=False, booked=None, repeat=False))


def only_the_names_differ(rng):
    """Ways that are equally good: then the pad to leave from counts, the pad to land on, and last the name of the taxi route.
    A free distance nobody knows is one of zero."""
    ways = [(rng.choice(('F1', 'F1', 'F2')), rng.choice(('F1', 'F2')), name, rng.choice((None, 0.)))
            for name in rng.sample(('R0', 'R1', 'R2'), 3)]
    options = [dict(stage='gate_out', taxi=45., total=600., blocked=[], wait=0., flight=dict(
        flight_id='K1', origin='VP001', destination='VP002', departure_fato=leave, arrival_fato=land,
        _departure_ground_route=dict(route_id=name, rank=1, distance_m=80, clear_distance_m=clear, blocked_by=())))
               for leave, land, name, clear in ways]
    return 'plan', 0., {}, options, [], [], [], False


def named_stands(rng):
    """An arrival gets one of the stands it named; after a change of its pad it may get any."""
    return 'walk', 500., None, None, [(0., 'arrive', 'K1', 'F1', 'G2', 60., dict(stands=['G2'])),
                                      (0., 'reassign', 'K1', 'F2', 'G2', 60., rng.random() < .7), (0., 'give back', 'K1'),
                                      (0., 'reconsider', 'K1')]


def asked_again(rng):
    """Whoever was forgotten and asks again has named nothing so far."""
    return 'walk', 500., None, None, [(0., 'arrive', 'K1', 'F1', 'G2', 60., dict(stands=['G2'])),
                                      *([(0., 'forget', 'K1')] if rng.random() < .8 else []),
                                      (0., 'arrive', 'K1', 'F1', 'G2', 60., rng.choice(({}, {}, dict(stands=['G1'])))),
                                      (0., 'give back', 'K1'), (0., 'reconsider', 'K1')]


def side_by_side(rng):
    """Arrivals that could land at the same moment follow each other in the order of their requests, however late they are. The
    clock of the requests goes back now and then: then the landing number is not that order."""
    names = rng.sample(('K1', 'K2', 'K3'), 3)
    by_hand, etas = rng.choice((None, *names)), rng.choice(((60.,), (60.,), (0., -10., -30.)))
    steps = [(rng.choice((0., 0., 5., -5.)), 'arrive', name, 'F1', None, 0., dict(defer_stand=True)) for name in names]
    rows = {name: (rng.choice(etas), dict(manual=True) if name == by_hand else {}) for name in names}
    return 'walk', 500., dict(manual_arrival_priority=rng.random() < .8), None, [*steps, (0., 'refresh', rows)]


def equal_slots(rng):
    """Two that have the same slot do not wait for each other; behind an earlier one the later one does."""
    written = dict(K1=(('approach_s', .5), ('cleared_s', rng.choice((100., 100., 40.)))),
                   K2=(('approach_s', .5), ('cleared_s', 100.)))
    return 'walk', 500., None, None, [
        (0., 'arrive', 'K1', 'F1', 'G1', 60., {}), (0., 'arrive', 'K2', 'F1', 'G2', 60., {}),
        (0., 'refresh', {'K1': (60., {}), 'K2': (60., {})}),
        *((0., 'write', name, ARRIVAL, *member) for name, members_of in written.items() for member in members_of),
        (0., 'begin', 'K2'), (30., 'begin', 'K1')]


# ---- days -------------------------------------------------------------------------------------------------------------------

def day(rng):
    layouts = {f'VP{index+1:03d}': layout(rng) for index in range(rng.choice((2, 2, 3)))}
    return 'day', dict(seed=rng.getrandbits(40), steps=rng.choice((10, 25, 50, 100)), now=rng.choice((0., 25000., 25000.25)),
                       layouts=layouts, tuning=tuning(rng, rng.choice((0., .2, .6))), reported=rng.random() < .55,
                       ttl=rng.choice((10., 10., 30., 1.)), own_stands=rng.random() < .8, defer=rng.choice((0., .5, 1.)),
                       flights=rng.choice((2, 4, 7, 12)))


def run_day(psu, given):
    return Day(psu, given).run()


def alike(first, second):
    if isinstance(first, float) and isinstance(second, float) and first != first and second != second:
        return True
    if isinstance(first, dict) and isinstance(second, dict):
        return list(first) == list(second) and all(alike(first[name], second[name]) for name in first)
    if isinstance(first, (list, tuple)) and isinstance(second, (list, tuple)):
        return len(first) == len(second) and all(map(alike, first, second))
    return first == second


class Day:
    """Everything is drawn from the seed of the case, so both programs do the same for as long as they answer the same."""

    def __init__(self, psu, given):
        self.psu, self.given, self.rng, self.now, self.layouts = psu, given, random.Random(given['seed']), given['now'], given['layouts']
        self.log, self.permits, self.known, self.calendars, self.tables = [], [], [], {}, None
        self.service = psu.PsuSequencer(stands=self.stands_of if given['own_stands'] else None, now=self.now,
                                        tuning=psu.Tuning(**given['tuning']))
        self.operators = operators_of(self.layouts, given['ttl']) if given['reported'] else None
        if self.operators:
            assert self.service.attach_vertiports(self.operators, now_s=self.now) is self.service
        self.count = 0
        self.flights = [self.flight(f'A{index+1}') for index in range(given['flights'])]

    def stands_of(self, port):
        return [gate['id'] for gate in self.layouts[port]['gates']] if port in self.layouts else ()

    def pads_of(self, port):
        return [pad['id'] for pad in self.layouts[port]['fatos']]

    def flight(self, aircraft, origin=None):
        rng = self.rng
        self.count += 1
        ports = sorted(self.layouts)
        origin = origin or rng.choice(ports)
        destination = rng.choice([port for port in ports if port != origin])
        return dict(flight_id=f'K{self.count}', aircraft_id=aircraft, origin=origin, destination=destination,
                    departure_fato=rng.choice(self.pads_of(origin)), arrival_fato=rng.choice(self.pads_of(destination)),
                    departure_stand=rng.choice(self.stands_of(origin)), arrival_stand=rng.choice((*self.stands_of(destination),
                                                                                                  *self.stands_of(destination),
                                                                                                  'G9', None, '')),
                    manual=rng.random() < .15, stage=rng.choice(('parked', 'cruise', 'cruise', 'cruise')),
                    remaining_s=rng.uniform(20., 700.), entry_s=rng.uniform(20., 150.), soc=rng.uniform(12., 60.))

    # ---- keeping the record ----

    def call(self, name, function, *given, **named):
        answer = attempt(function, *given, **named)
        self.log.append((name, round(self.now, 3), self.plain(answer), self.changed()))
        return answer

    def plain(self, answer):
        """Permits by their place in the order in which they were first seen, everything else as it is."""
        if isinstance(answer, self.psu.Clearance):
            for index, permit in enumerate(self.permits):
                if permit is answer:
                    return 'permit', index
            self.permits.append(answer)
            self.known.append({})
            return 'permit', len(self.permits) - 1
        if isinstance(answer, self.psu.DepartureDecision):
            return answer.state, answer.reason, answer.blockers, answer.granted, self.plain(answer.clearance)
        if isinstance(answer, self.psu.ArrivalCapacityDecision):
            return vars_of(answer, 'state', 'reason', 'required', 'available_before', 'available_after', 'pending_departures',
                           'blocked_fatos')
        if isinstance(answer, tuple):
            return tuple(map(self.plain, answer))
        return answer

    def changed(self):
        """What the last call wrote, wherever it wrote it."""
        found = []
        for index, permit in enumerate(self.permits):
            before = self.known[index]
            if before.get('released_s') is not None:
                continue  # looked at again when the day ends
            members = self.known[index] = permit.as_dict()
            written = {name: value for name, value in members.items() if name not in before or not alike(value, before[name])}
            if written:
                found.append((index, written))
        calendars = {key: (pad.id, list(pad.observed), list(pad.slots)) for key, pad in self.service._pads.items()}
        found.extend((key, calendar) for key, calendar in calendars.items() if not alike(calendar, self.calendars.get(key)))
        tables = dict(self.service._stands.by_stand), dict(self.service._stands.reserved)
        if tables != self.tables:
            found.append(tables)
        self.calendars, self.tables = calendars, tables
        return found

    # ---- what happens ----

    def run(self):
        for _ in range(self.given['steps']):
            chance = self.rng.random()
            if chance < .17:
                self.pass_time()
            elif chance < .38:
                self.refresh()
            elif chance < .80:
                self.live(self.rng.choice(self.flights))
            elif chance < .90:
                self.rng.choice((self.look, self.look_at_pads, self.look_at_capacity))()
            else:
                self.rng.choice(self.DISTURBANCES)(self)
        return self.log, self.ending()

    def ending(self):
        service = self.service
        every = [permit.as_dict() for permit in self.permits]
        return (every, json.dumps(every, ensure_ascii=False), service.holds(), service.statistics(),
                json.dumps(service.statistics()), [self.plain(permit) for permit in service._log], dict(service._numbers),
                list(service._unreleased_clearances), [(key, self.plain(permit)) for key, permit in service._clearances.items()],
                [self.plain(service.clearances(**named)) for named in self.SCOPES], [permit.holding for permit in self.permits],
                service.fato_occupants(), dict(service._stands.by_stand), dict(service._stands.reserved))

    SCOPES = [dict(kind=kind, **scope) for kind in (None, ARRIVAL, DEPARTURE) for scope in ({}, dict(active_only=True),
                                                                                            dict(unreleased_only=True))]

    def pass_time(self):
        seconds = self.rng.choice((0., .2, 1., 5., 5., 12., 30., 30., 120.))
        self.now += seconds
        for flight in self.flights:
            if flight['stage'] == 'cruise':
                permit = self.service.clearance(flight['flight_id'])
                nearest = 0. if permit is not None and permit.approach_started_s is not None else flight['entry_s']
                flight['remaining_s'] = min(flight['remaining_s'], max(nearest, flight['remaining_s'] - seconds))
                flight['soc'] -= .01*seconds
        if self.operators and self.rng.random() < .85:
            self.operators.heartbeat(self.now)
            self.service.resource_monitor.advance(self.now)

    def observation(self, flight):
        rng, now = self.rng, self.now
        remaining = max(0., flight['remaining_s'] + rng.choice((0., 0., rng.uniform(-4., 4.), rng.uniform(-30., 60.))))
        row = dict(eta_s=now+remaining, remaining_s=remaining, approach_ready=rng.random() < .92, manual=flight['manual'], holding=rng.random() < .3)
        if not row['approach_ready'] and rng.random() < .5:
            row['approach_wait_reason'] = rng.choice(('지상 이동 경로 대기', '', None))
        if rng.random() < .85:
            row.update(unimpeded_touchdown_soc_pct=flight['soc'], hold_soc_pct_per_s=rng.choice((.02, .05, .2)),
                       reserve_soc_pct=20., critical_soc_pct=10., unimpeded_duration_s=remaining,
                       final_descent_s=rng.choice((20., 35.)), pad_vacate_s=rng.choice((12., 0., 45.)))
        if rng.random() < .1:
            row['pad_available_s'] = now + rng.uniform(0., 200.)
        if rng.random() < .03:
            row[rng.choice(('approach_ready', 'manual'))] = rng.choice((None, 0, 1, 'x'))
        if rng.random() < .03:
            row = rng.choice((None, 'x', {}, *(dict(row, **{name: odd}) for name,
                                               odd in (('eta_s', None), ('eta_s', True), ('eta_s', '160'), ('eta_s', math.nan),
                                                       ('remaining_s', -1.), ('remaining_s', math.inf), ('pad_available_s', None),
                                                       ('unimpeded_touchdown_soc_pct', None), ('hold_soc_pct_per_s', math.nan)))))
        return row

    def refresh(self):
        rows = {flight['flight_id']: self.observation(flight) for flight in self.flights if flight['stage'] == 'cruise'
                and self.rng.random() < .96}
        named = dict(buffer_s=self.rng.choice((0., 30, 12.))) if self.rng.random() < .2 else {}
        self.call('refresh_arrivals', self.service.refresh_arrivals, rows, self.now, **named)

    def live(self, flight):
        getattr(self, flight['stage'])(flight)

    def parked(self, flight):
        rng, service, name, now = self.rng, self.service, flight['flight_id'], self.now
        pad = dict(vertiport=flight['origin'], fato=flight['departure_fato'])
        beside = [other for other in self.pads_of(flight['origin']) if other == flight['departure_fato'] or rng.random() < .3]
        self.call('take_stand', service.take_stand, flight['origin'], flight['departure_stand'], flight['aircraft_id'])
        occupants = [((port, other), holder) for port in self.layouts for other in self.pads_of(port) for holder in ('K1',)
                     if rng.random() < .05]
        rows = self.call('departure_blockers', service.departure_blockers, flight_id=name, origin=flight['origin'],
                         fato=flight['departure_fato'], now_s=now, terminal_conflicts=[terminal_row(rng)] if rng.random() < .05
                         else [], pad_occupants=occupants, adjacent_fatos=beside,
                         arrival_conflicts=[self.conflict(permit) for permit in service.clearances(kind=ARRIVAL, active_only=True)
                                            if rng.random() < .3],
                         taxi_s=rng.choice((0., rng.uniform(0., 90.))), climb_s=rng.choice((0., 52.)))
        ready = now + rng.choice((0., 45., rng.uniform(0., 90.)))
        landing = self.call('committed_arrival_conflict', service.committed_arrival_conflict, vertiport=flight['origin'],
                            adjacent_fatos=beside, needed_by_s=ready+60.)
        self.call('committed_arrival_earliest', service.committed_arrival_earliest, vertiport=flight['origin'],
                  adjacent_fatos=beside)
        move_departure(service, name, **pad)
        answer = self.call('authorize_departure', service.authorize_departure, flight_id=name, **pad, earliest_s=ready, now_s=now,
                           blockers=rows, committed_arrival_conflict=landing)
        if getattr(answer, 'granted', False):
            flight['stage'] = 'leaving'
        elif rng.random() < .3:
            self.call('defer_departure', service.defer_departure, name, '지상 이동 허가 대기')

    def conflict(self, permit):
        """The engine's row about an arrival, from its permit."""
        rng = self.rng
        return dict(arrival_row(rng, self.now), flight_id=permit.flight_id, clearance_state=permit.state,
                    clearance_released_s=permit.released_s, stand=permit.stand, approach_s=permit.approach_s,
                    approach_started_s=permit.approach_started_s, vertiport=permit.vertiport, fato=permit.fato,
                    assignment=permit.holding_assignment and dict(permit.holding_assignment))

    def leaving(self, flight):
        self.call('mark_used', self.service.mark_used, flight['flight_id'], DEPARTURE, self.now)
        self.call('leave_stand', self.service.leave_stand, flight['origin'], flight['departure_stand'],
                  self.rng.choice((None, flight['aircraft_id'])))
        self.on_pad(flight['origin'], flight['departure_fato'], flight['flight_id'])
        flight['stage'] = 'climbing'

    def on_pad(self, port, pad, holder):
        if self.operators:
            self.call('observe_occupancy', lambda: bool(self.operators.observe_occupancy(port, 'fato', pad, holder,
                                                                                         now_s=self.now)))

    def climbing(self, flight):
        self.call('complete', self.service.complete, flight['flight_id'], DEPARTURE, self.now)
        self.on_pad(flight['origin'], flight['departure_fato'], None)
        flight['stage'] = 'cruise'

    def cruise(self, flight):
        rng, service, name, now = self.rng, self.service, flight['flight_id'], self.now
        permit = service.clearance(name)
        if permit is None or rng.random() < .05:
            named = dict(defer_stand=True) if rng.random() < self.given['defer'] else {}
            if rng.random() < .3:
                named['stands'] = rng.choice((self.stands_of(flight['destination'])[::-1], [flight['arrival_stand'] or 'G1'], (),
                                              ('G2', 'G1')))
            self.call('request_arrival', service.request_arrival, flight_id=name, vertiport=flight['destination'],
                      fato=flight['arrival_fato'], stand=flight['arrival_stand'], earliest_s=now+flight['remaining_s'], now_s=now,
                      **named)
        elif permit.final_authorized_s is not None and flight['remaining_s'] <= 20. or rng.random() < .03:
            self.call('mark_used', service.mark_used, name, ARRIVAL, now)
            self.on_pad(flight['destination'], permit.fato, name)
            flight['stage'] = 'landed'
        elif permit.approach_started_s is not None:
            self.call('commit_final_arrival', service.commit_final_arrival, name, now)
        else:
            rules = dict(headway_s=rng.choice((0., 15., 60)), capacity=rng.choice((1, 2, 3., 1.5))) if rng.random() < .4 else {}
            self.call('begin_approach', service.begin_approach, name, now, **rules)

    def landed(self, flight):
        rng, service, name, port = self.rng, self.service, flight['flight_id'], flight['destination']
        permit = service.clearance(name)
        if permit is None:
            flight['stage'] = 'done'
        elif permit.stand is None or rng.random() < .1:
            stand = rng.choice((*self.stands_of(port), 'G9'))
            there = service._stands.occupant(port, stand)
            self.call('assign_arrival_stand', service.assign_arrival_stand, name, stand, self.now, '접지 후 주기장 배정',
                      expected_departure=rng.choice((None, there, there, 'A9')))
        else:
            self.call('complete', service.complete, name, ARRIVAL, self.now)
            self.on_pad(port, permit.fato, None)
            flight['stage'] = 'taxi'

    def taxi(self, flight):
        permit = self.service.clearance(flight['flight_id'])
        if permit is not None and permit.stand is not None:
            self.call('occupy_reserved', self.service._stands.occupy_reserved, flight['destination'], permit.stand,
                      flight['flight_id'], flight['aircraft_id'])
        flight['stage'] = 'done'

    def done(self, flight):
        """The aircraft leaves again as another flight; now and then its last one is forgotten altogether."""
        if self.rng.random() < .25:
            give_back_pads(self.service, flight['flight_id'])
            self.call('forget', self.service.forget, flight['flight_id'])
        self.flights[self.flights.index(flight)] = dict(self.flight(flight['aircraft_id'], flight['destination']), stage='parked')

    # ---- what somebody wants to know ----

    def look(self):
        service, named = self.service, self.rng.choice(self.SCOPES)
        self.call('clearances', service.clearances, **named)
        self.call('statistics', service.statistics)
        self.call('holds', lambda: len(service.holds()))
        name = self.rng.choice(self.flights)['flight_id']
        self.call('clearance', service.clearance, name, self.rng.choice((ARRIVAL, DEPARTURE)))
        self.call('same permit', lambda: all(service.clearance(*key) is permit and service._clearances[key] is permit
                                             and service._clearances.get(key) is permit for key,
                                             permit in service._clearances.items()))

    def look_at_pads(self):
        rng, service, port = self.rng, self.service, self.rng.choice(sorted(self.layouts))
        pad = rng.choice((*self.pads_of(port), 'F9'))
        self.call('fato_usable', service.fato_usable, port, pad, rng.choice((None, 'K1', 'K2')),
                  rng.choice((None, self.now, self.now+60.)))
        self.call('fato_usable', service.fato_usable, port, pad)
        self.call('fato_occupants', service.fato_occupants, *rng.choice(((), (None,), (self.now+5.,))))
        self.call('earliest', service.pad(port, pad).earliest, self.now, rng.choice((ARRIVAL, DEPARTURE)), 60.)
        for name, asked in (('committed_arrival_earliest', {}), ('committed_arrival_conflict',
                                                                 dict(needed_by_s=self.now+rng.uniform(0., 300.)))):
            self.call(name, getattr(service, name), vertiport=port, adjacent_fatos=self.pads_of(port), **asked)

    def look_at_capacity(self):
        rng, port = self.rng, self.rng.choice(sorted(self.layouts))
        pads = self.pads_of(port)
        self.call('protect_departure_capacity', self.service.protect_departure_capacity, takeoff_fatos=pads,
                  candidate_blocked_fatos=pads[:1], unavailable_fatos=[pad for pad in pads
                                                                       if not self.service.fato_usable(port, pad)],
                  pending_departures=['K1'][:rng.randrange(2)])

    # ---- what goes otherwise than planned ----

    def any_flight(self, stage='cruise'):
        """Most often one that is in that stage of its life."""
        chosen = [flight for flight in self.flights if flight['stage'] == stage]
        return self.rng.choice(chosen if chosen and self.rng.random() < .7 else self.flights)

    def reassign(self):
        rng, flight = self.rng, self.any_flight()
        port, seen = flight['destination'], []
        pad, stand = rng.choice((*self.pads_of(port), 'F8')), rng.choice((*self.stands_of(port), 'G9'))
        outcome = rng.choice((True, True, True, False, None, 'refuse'))

        def apply_route():
            seen.append([(key, list(calendar.slots)) for key, calendar in self.service._pads.items()])
            if outcome == 'refuse':
                raise RuntimeError('경로 전환 불가')
            return outcome

        answer = self.call('reassign_arrival', self.service.reassign_arrival, flight['flight_id'], pad, stand,
                           self.now+flight['remaining_s'], self.now, apply_route)
        self.log.append(seen)
        if answer is True:
            flight.update(arrival_fato=pad, arrival_stand=stand)

    def reconsider(self):
        self.call('reconsider_arrival', self.service.reconsider_arrival, self.any_flight()['flight_id'], self.now)

    def release_stand(self):
        self.call('release_uncommitted_stand', self.service.release_uncommitted_stand, self.any_flight()['flight_id'])

    def defer(self):
        self.call('defer_departure', self.service.defer_departure, self.any_flight('leaving')['flight_id'], '출발 연결 조정')

    def write(self):
        """The engine and the manual procedure write into permits too."""
        rng, now = self.rng, self.now
        permit = self.service.clearance(self.any_flight()['flight_id'], rng.choice((ARRIVAL, ARRIVAL, DEPARTURE)))
        if permit is None:
            return
        for name, value in rng.choice((dict(approach_mode=rng.choice(('initial', 'full', None))), dict(approach_started_s=None),
                                       dict(holding_assignment=rng.choice((None, bay(rng)))),
                                       dict(gate_release_aircraft_id='A1', gate_available_s=now+60., landing_staging=True,
                                            gate_reason='출발편 이탈 대기'), dict(gate_release_aircraft_id=None, gate_available_s=None,
                                                                           landing_staging=None), dict(landing_staging=False),
                                       dict(state='granted', reason='수동 착륙 허가', approach_s=now), dict(approach_s=now),
                                       dict(stand=None), dict(stand='G2'), dict(final_authorized_s=None),
                                       dict(final_authorized_s=now), dict(eta_s=None),
                                       dict(final_authorized_s=now, eta_s=rng.choice((math.nan, None))), dict(prediction_s=None),
                                       dict(deferred_stand=rng.random() < .5), dict(state='refused'),
                                       dict(arrival_forecast=rng.choice((None, forecast(rng)))),
                                       dict(fato=rng.choice(self.pads_of(permit.vertiport))))).items():
            setattr(permit, name, value)
        self.log.append(('write', self.plain(permit), self.changed()))

    def retune(self):
        name, value = self.rng.choice((('landing_separation_s', 60.), ('mixed_separation_s', 120.), ('minimum_hold_s', 5.),
                                       ('maximum_hold_s', 100.), ('eat_revision_s', 3.), ('reassign_stand', False),
                                       ('manual_arrival_priority', True), ('arrival_sequence_policy', 'reserve')))
        setattr(self.service.tuning, name, value)

    def facility(self):
        if self.operators:
            port, kind = self.rng.choice(sorted(self.layouts)), self.rng.choice(('stand', 'fato'))
            identifier = self.rng.choice(self.stands_of(port) if kind == 'stand' else self.pads_of(port))
            self.call('state', lambda: bool(self.operators.set_operational_state(port, kind, identifier,
                                                                                 self.rng.choice(('available', 'closed')),
                                                                                 now_s=self.now)))

    def edit_tables(self):
        port = self.rng.choice(sorted(self.layouts))
        place, table = (port, self.rng.choice(self.stands_of(port))), getattr(self.service._stands,
                                                                              self.rng.choice(('by_stand', 'reserved')))
        self.call(*self.rng.choice((('set', table.__setitem__, place, 'K99'), ('delete', table.__delitem__, place),
                                    ('clear', table.clear))))

    def reset(self):
        self.service.waiting.reservations.clear()
        if self.operators:
            self.service.resource_monitor.clear()
        self.call('reset', self.service.reset)
        self.calendars = {}

    def forget(self):
        name = self.any_flight()['flight_id']
        give_back_pads(self.service, name)
        self.call('forget', self.service.forget, name)

    def ask_departure(self):
        rng, flight = self.rng, self.any_flight('parked')
        fato = rng.choice(self.pads_of(flight['origin']))
        move_departure(self.service, flight['flight_id'], flight['origin'], fato)
        self.call('request_departure', self.service.request_departure, flight_id=flight['flight_id'], vertiport=flight['origin'],
                  fato=fato, earliest_s=self.now+rng.choice((-500., 0., 60.)), now_s=self.now)

    def ask_late(self):
        """It would have been there long ago: the wait is longer than anybody may hold."""
        flight = self.any_flight()
        self.call('request_arrival', self.service.request_arrival, flight_id=flight['flight_id'], vertiport=flight['destination'],
                  fato=flight['arrival_fato'], stand=flight['arrival_stand'], earliest_s=self.now-self.rng.choice((50., 150.,
                                                                                                                   5000.)),
                  now_s=self.now, defer_stand=self.rng.random() < .5)

    def out_of_turn(self):
        rng, service = self.rng, self.service
        name, kind = rng.choice((self.any_flight()['flight_id'], 'K999')), rng.choice((ARRIVAL, DEPARTURE))
        self.call(*rng.choice((('complete', service.complete, name, kind, self.now),
                               ('mark_used', service.mark_used, name, kind, self.now),
                               ('commit_final_arrival', service.commit_final_arrival, name, self.now),
                               ('begin_approach', service.begin_approach, name, self.now),
                               ('assign_arrival_stand', service.assign_arrival_stand, name, 'G1', self.now, '배정'),
                               ('clearance', service.clearance, name, kind))))

    def book_for_others(self):
        rng, port = self.rng, self.rng.choice(sorted(self.layouts))
        pad = self.service.pad(port, rng.choice(self.pads_of(port)))
        if rng.random() < .7:
            pad.hold(self.now+rng.uniform(0., 200.), 90., 'OTHER', rng.choice((ARRIVAL, DEPARTURE)))
        else:
            pad.release('OTHER')
        self.log.append(('book', self.changed()))

    def other_permit(self):
        """Somebody puts a permit of his own into the table, or takes one out."""
        table = self.service._clearances
        if ('OTHER', ARRIVAL) in table:
            self.call('take out', table.pop, ('OTHER', ARRIVAL), None)
        elif table:
            made = copy(next(iter(table.values())))
            made.flight_id = 'OTHER'
            table['OTHER', ARRIVAL] = made
            self.call('put in', self.service.clearance, 'OTHER')

    def issue_time(self):
        permit = self.service.clearance(self.any_flight()['flight_id'])
        if permit is not None:
            self.call('_issue_approach_time', self.service._issue_approach_time, permit, self.now)

    DISTURBANCES = (reassign, reassign, reassign, reassign, reconsider, release_stand, release_stand, defer, write, write, write,
                    write, retune, facility, facility, edit_tables, reset, forget, ask_departure, ask_departure, ask_late, ask_late,
                    out_of_turn, out_of_turn, out_of_turn, book_for_others, other_permit, issue_time)
