"""engine/simulation/arrival_sequence.py ReservePriority, and what the traffic manager does with it: psu_sequencing.py.

`report` asks the small class by itself. `queue` is one vertiport with a few arrivals that run low, land first, change their pad
without a stand and take the share that is kept for departures.
"""
import math

ARRIVAL, DEPARTURE = 'arrival', 'departure'
COMMAS = True  # the reference puts middle dots into its texts
NAMES = ('K1', 'K2', 'K3', 'K4')


def cases(rng, count):
    while True:
        yield rng.choice((report, ranks, queue, queue, queue))(rng)


def run(case):
    from engine.simulation import arrival_sequence, psu_sequencing
    kind, *given = case
    return run_report(arrival_sequence, psu_sequencing, *given) if kind == 'report' else run_queue(psu_sequencing, *given)


def observation(rng):
    """The battery of one arrival, most of them close to a limit."""
    row = dict(unimpeded_touchdown_soc_pct=rng.choice((8., 10., 10., 12., 20., 20., 21., 35., rng.uniform(2., 45.))),
               hold_soc_pct_per_s=rng.choice((.02, .05, .2)), reserve_soc_pct=20., critical_soc_pct=10.,
               gate_cost_pct=rng.choice((0., 0., 1., .4, rng.uniform(0., 3.))))
    if rng.random() < .15:
        name = rng.choice(list(row))
        row[name] = rng.choice((None, math.nan, math.inf, -1., 101., 0.))
    if rng.random() < .1:
        del row[rng.choice(list(row))]
    if rng.random() < .1:
        row.update(critical_soc_pct=25.)
    if rng.random() < .1:
        row['manual'] = True
    if rng.random() < .15:
        row['approach_ready'] = rng.random() < .5  # the engine always says one or the other
    if rng.random() < .5:
        row['holding'] = rng.random() < .7
        if rng.random() < .5:  # it still has some time, but not much
            row.update(unimpeded_touchdown_soc_pct=rng.uniform(20., 30.), hold_soc_pct_per_s=.05, gate_cost_pct=0.)
    return row


def forecast(rng):
    return rng.choice((None, None, dict(expected_wait_s=rng.choice((0., 30., 100., 400., None, math.nan, -5.)))))


# ---- the class by itself ----------------------------------------------------------------------------------------------------

def report(rng):
    now, steps = rng.choice((0., 500., 25000.25)), []
    permits = [dict(flight_id=name, vertiport=rng.choice(('VP001',)*5 + ('VP002',)), fato=rng.choice(('F1', 'F1', 'F1', 'F2')), kind=ARRIVAL,
                    sequence=index, requested_s=0., wanted_s=0., deferred_stand=rng.choice((True, True, False, None)),
                    arrival_forecast=forecast(rng), **{name: rng.choice((None,)*share + (now-20.,)) for name, share in (
                        ('used_s', 9), ('released_s', 9), ('final_authorized_s', 9), ('approach_started_s', 2))})
               for index, name in enumerate(NAMES)]
    for _ in range(rng.choice((4, 8, 16))):
        name = rng.choice(NAMES)
        steps.append(rng.choice((('assess', name, observation(rng)),)*4 + (
            ('finish', name), ('needs', name, rng.choice((0., 30., 100., 400., rng.uniform(0., 900.)))), ('protects', rng.choice((name, name, None)), rng.random() < .5),
            ('precedence', rng.sample(NAMES, 4), {other: dict(observation(rng), eta_s=now+rng.choice((60., 60., 100., 149., 150., 300.)))
                                                 for other in NAMES if rng.random() < .9}, rng.choice((90., 60., 40., 0.))),
            ('precedence', list(NAMES), {other: dict(eta_s=now+60.*place) for place, other in enumerate(NAMES)}, 90.),
            ('write', name, *rng.choice((('approach_started_s', now), ('final_authorized_s', now), ('used_s', now),
                                         ('arrival_forecast', forecast(rng))))))))
    if rng.random() < .3:
        steps.insert(rng.randrange(len(steps)), ('reset',))
    return 'report', now, permits, steps


def ranks(rng):
    """The same deadline from reports at different times, or a priority that ends before an emergency: what decides is the next thing."""
    permits = [dict(flight_id=name, vertiport='VP001', fato='F1', kind=ARRIVAL, sequence=index, requested_s=0., wanted_s=0.,
                    arrival_forecast=None) for index, name in enumerate(NAMES)]
    steps, asked = [], rng.sample(NAMES, 4)
    for turn, name in enumerate(asked):
        burn, until = rng.choice((.125, .125, .0625)), rng.choice((200., 200., 160.))
        steps.append(('assess', name, dict(unimpeded_touchdown_soc_pct=burn*(until-7.5*(turn+1)), hold_soc_pct_per_s=burn,
                                           reserve_soc_pct=30., critical_soc_pct=rng.choice((0., 30., 30.)))))
    for _ in range(3):
        steps.append(('precedence', rng.sample(NAMES, 4), {name: dict(eta_s=rng.choice((60., 60., 150., 149.5)), manual=rng.random() < .15)
                                                           for name in NAMES}, 90.))
    return 'report', 0., permits, steps


def waits_until(reserve, flight):
    """Until when it could wait in the air before it runs low."""
    return turning_point(lambda clear_by_s: bool(reserve.needs_pad(flight, clear_by_s)), -1e7, 1e7)


def run_report(arrivals, psu, now, permits, steps):
    reserve, found = arrivals.ReservePriority(), []
    permits = {row['flight_id']: psu.Clearance(**{'hold_s': 0., 'cleared_s': 0., 'stand': None, 'state': 'granted', 'reason': '', **row})
               for row in permits}
    for name, *step in steps:
        now += 7.5
        answer = None
        if name == 'assess':
            answer = reserve.assess(permits[step[0]], step[1], now)
        elif name == 'needs':
            answer = bool(reserve.needs_pad(step[0], now+step[1]))
        elif name == 'protects':
            answer = bool(reserve.protects_approach(step[0] and permits[step[0]], inside_column=step[1]))
        elif name == 'precedence':
            answer = sorted(reserve.precedence([permits[flight] for flight in step[0]], *step[1:]).items())
        elif name == 'write':
            setattr(permits[step[0]], *step[1:])
        else:
            getattr(reserve, name)(*step)
        found.append((name, answer, [(reserve.level(flight), reserve.deadline(flight), waits_until(reserve, flight)) for flight in (*NAMES, 'K9')]))
    return found


# ---- with the traffic manager -----------------------------------------------------------------------------------------------

def queue(rng):
    now, deferred = rng.choice((0., 500., 25000.25)), rng.random() < .8
    arrivals = [dict(name=name, fato=rng.choice(('F1', 'F1', 'F1', 'F2')), stand=f'G{place+1}', eta=rng.choice((60., 60., 80., 120., 150., 240.)),
                     defer=deferred if rng.random() < .9 else not deferred) for place, name in enumerate(NAMES[:rng.choice((2, 3, 4))])]
    names, steps = [row['name'] for row in arrivals], []
    for _ in range(rng.choice((5, 10, 20))):
        name = rng.choice(names)
        steps.append((rng.choice((0., 1., 15., 15., 60.)), *rng.choice((
            ('look', {other: observation(rng) for other in names if rng.random() < .9}), ('look', {name: observation(rng)}),
            ('look', {other: observation(rng) for other in names}), ('blockers', rng.choice(('F1', 'F1', 'F2')), rng.choice((0., 20., 200.)), rng.choice((0., 52.))), ('refresh', rng.choice((0., 0., 12.))), ('refresh', 0.),
            ('begin', name), ('begin', name), ('commit', name), ('used', name, ARRIVAL), ('complete', name, rng.choice((ARRIVAL, DEPARTURE))),
            ('forget', name), ('reset',) if rng.random() < .3 else ('refresh', 0.),
            ('reassign', name, rng.choice(('F1', 'F2', 'F3')), rng.choice((None, None, None, 'G1', 'G4')), rng.random() < .8),
            ('reassign', name, rng.choice(('F2', 'F3')), None, rng.random() < .8),
            ('capacity', rng.choice((name, name, None, 'K9')), rng.choice((None, 0, 1, 2, 2)), rng.random() < .1, rng.random() < .2)))))
    return 'queue', now, rng.choice(({}, {}, dict(fato_landing_separation_s=30.), dict(arrival_sequence_policy='reserve'))), arrivals, steps


def run_queue(psu, now, tuning, arrivals, steps):
    service, found, seen = psu.PsuSequencer(now=now, tuning=psu.Tuning(**tuning)), [], {}
    due = {row['name']: now+row['eta'] for row in arrivals}
    for row in arrivals:
        service.request_arrival(flight_id=row['name'], vertiport='VP001', fato=row['fato'], stand=row['stand'], earliest_s=due[row['name']],
                                now_s=now, defer_stand=row['defer'])
    reserve = service.reserve_priority

    def refresh(buffer_s):
        service.refresh_arrivals({name: dict(eta_s=max(now, due[name]), remaining_s=max(0., due[name]-now), **row)
                                  for name, row in seen.items()}, now, buffer_s=buffer_s)

    def look(rows):
        seen.update(rows)
        return [reserve.assess(service.clearance(name), row, now) for name, row in rows.items() if service.clearance(name)]

    def capacity(name, together, committed, blocked):
        return service.protect_departure_capacity(takeoff_fatos=['F1', 'F2'], pending_departures=['D1'], arrival_id=name,
                                                  candidate_blocked_fatos=['F1', 'F2'] if blocked else ['F1'],
                                                  currently_blocked_fatos=['F2'] if together else [], reserve_ratio=.5,
                                                  simultaneous_departure_capacity=together, candidate_already_committed=committed)

    def forget(name):  # the old program kept the pads of a flight it forgot; that was changed on purpose
        for kind in (ARRIVAL, DEPARTURE):
            permit = service.clearance(name, kind)
            if permit is not None:
                service.pad(permit.vertiport, permit.fato).release(name)
        service.forget(name)

    def blockers(pad, taxi_s, climb_s):
        return service.departure_blockers(flight_id='D1', origin='VP001', fato=pad, now_s=now, predictive_arrivals=True, terminal_enabled=True,
                                          taxi_s=taxi_s, climb_s=climb_s)

    ask = {'look': look, 'blockers': blockers, 'refresh': refresh, 'capacity': capacity, 'forget': forget, 'reset': service.reset,
           'begin': lambda name: service.begin_approach(name, now), 'commit': lambda name: service.commit_final_arrival(name, now),
           'used': lambda name, kind: bool(service.mark_used(name, kind, now)), 'complete': lambda name, kind: bool(service.complete(name, kind, now)),
           'reassign': lambda name, pad, stand, taken: service.reassign_arrival(name, pad, stand, now+60., now, lambda: taken)}
    for wait, name, *step in steps:
        now += wait
        found.append((name, ask[name](*step), [permit.as_dict() for permit in service._log], dict(service._stands.reserved),
                      [(key, list(pad.slots)) for key, pad in service._pads.items()],
                      [(reserve.level(flight), reserve.deadline(flight)) for flight in due]))
    return found
