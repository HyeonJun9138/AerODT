"""engine/simulation/arrival_sequence.py: which waiting arrival touches down next on one pad."""
import math


def cases(rng, count):
    # python tests/native_parity/real_day.py --from-s 1500 --seconds 20 --keep 400 --call engine.simulation.arrival_sequence:plan_arrivals
    yield from captured()
    yield from odd_numbers()
    while True:
        yield rng.choices((contest, calm, on_a_grid, near_a_tolerance, crowd, by_quarters, alike, committed, long_line),
                          (30, 12, 16, 16, 10, 5, 4, 5, 2))[0](rng)


ENERGY = ('unimpeded_touchdown_soc_pct', 'hold_soc_pct_per_s', 'reserve_soc_pct', 'critical_soc_pct')
ODD = (None, True, math.nan, math.inf, -1., 101, '30')


def odd_numbers():
    """Every value that is no number, or none that can be, in every place of an observation once."""
    for name in (*ENERGY, 'unimpeded_duration_s', 'final_descent_s', 'pad_vacate_s', 'eta_s', 'pad_available_s', 'manual'):
        for value in (*ODD, 0, 0.):
            rows = [arrival(f'F{index}', 3 - index, 1000. + eta, 1000., cleared_s=1000. + index, soc=30. - index)
                    for index, eta in enumerate((10., 0., 35.))]
            rows[1][1][name] = value
            yield situation(rows, 1000., 12., dict(manual_arrival_priority=True))


def contest(rng):
    """Up to twenty arrivals at one pad, close enough to each other to compete for its slots."""
    now = rng.choice((0., 800, rng.uniform(20000., 60000.)))
    count = rng.choice((0, 1, 1, 2, 2, 2, 3, 3, 3, 4, 4, 5, 6, 8, 13, 20, 40))
    spacing = rng.choice((0., 0., 15., 40., 90., 200.))
    policy = rng.choice(('balanced', 'balanced', 'reserve', 'reserve', 'eta'))
    low = rng.choice((8., 18., 25., 60.))
    names, queue, observations = [f'F{index:02d}' for index in range(count)], [], {}
    numbers = rng.sample(range(1, 90), count)
    for index, name in enumerate(names):
        eta = now + rng.choice((-20., 30., 300.)) + spacing*index + rng.choice((0., 0., rng.uniform(-25., 25.)))
        seen = dict(eta_s=rng.choice((eta, eta, int(eta))), remaining_s=max(0., eta-now), approach_ready=True)
        soc = rng.choice((low, low + rng.uniform(-6., 6.), rng.uniform(5., 100.)))
        seen.update(unimpeded_touchdown_soc_pct=soc, hold_soc_pct_per_s=rng.choice((.02, .05, rng.uniform(.005, .4))),
                    reserve_soc_pct=rng.choice((20, 20., 30.)), critical_soc_pct=rng.choice((10, 10., 0)))
        if rng.random() < .8:
            seen['unimpeded_duration_s'] = rng.choice((max(0., eta-now), rng.uniform(0., 400.), 120))
        if rng.random() < .8:
            seen.update(final_descent_s=rng.choice((20., 35, rng.uniform(0., 90.))), pad_vacate_s=rng.choice((12., 0., 45, rng.uniform(0., 130.))))
        if rng.random() < .3:
            seen['pad_available_s'] = now + rng.choice((0., 100., rng.uniform(0., 400.)))
        if rng.random() < .05:
            seen['manual'] = rng.choice((True, 1, False))
        if rng.random() < .03:
            seen[rng.choice((*ENERGY, 'unimpeded_duration_s', 'final_descent_s', 'pad_vacate_s'))] = rng.choice(ODD)
        if rng.random() < .02:
            del seen[rng.choice(ENERGY)]
        requested = now - rng.choice((0., 100., rng.uniform(0., 900.)))
        clearance = dict(flight_id=name, vertiport='VP001', fato='F1', kind='arrival', sequence=numbers[index], state='holding',
                         requested_s=requested, wanted_s=rng.choice((eta, eta - rng.uniform(0., 500.), requested + 60.)))
        if rng.random() < .15:
            clearance['approach_started_s'] = rng.choice((now, 0., now - rng.uniform(0., 200.)))
        if rng.random() < .07:
            clearance['final_authorized_s'] = rng.choice((now, 0., now - rng.uniform(0., 60.)))
        if rng.random() < .8:
            clearance['cleared_s'] = eta + rng.choice((12., 90., rng.uniform(0., 300.)))
        issued = rng.random()
        if issued < .85:
            clearance['arrival_forecast'] = dict(policy=policy if issued < .8 else 'eta', order=index+1)
        queue.append(clearance)
        observations[name] = seen
    if rng.random() < .3:
        rng.shuffle(queue)
    if queue and rng.random() < .01:
        del observations[rng.choice(names)]
    pad = dict(observed=[(now - rng.uniform(0., 100.), rng.choice(('D1', 'D2', *names[:1])), rng.choice(('departure', 'arrival')))
                         for _ in range(rng.choice((0, 0, 1, 2)))], slots=[])
    for index in range(rng.choice((0, 0, 1, 2, 4))):
        start = now + rng.uniform(0., 90.*max(4, count))
        pad['slots'].append((start, start + rng.choice((60., 90., 120.)), f'D{index+3}', rng.choice(('departure', 'departure', 'arrival'))))
    pad['slots'].sort(key=lambda slot: slot[0])
    tuning = dict(arrival_sequence_policy=policy, manual_arrival_priority=rng.random() < .5,
                  eat_revision_s=rng.choice((20., 0., 5)), maximum_hold_s=rng.choice((900., 120., 0.)),
                  fato_landing_separation_s=rng.choice((90., 60, 30., 0.)), fato_departure_separation_s=rng.choice((60., 90.)),
                  fato_mixed_separation_s=rng.choice((90., 120., 45.)))
    return queue, observations, pad, now, rng.choice((12., 0., 30)), tuning, rng.choice((None, None, now + 40., now + 400., 0.))


def arrival(name, sequence, eta, now, *, soc=90., burn=.0625, reserve=20., critical=10., policy='balanced', **more):
    """(permit, observation) of an arrival that is on time unless `more` says otherwise."""
    seen = dict(eta_s=eta, unimpeded_touchdown_soc_pct=soc, hold_soc_pct_per_s=burn, reserve_soc_pct=reserve, critical_soc_pct=critical,
                unimpeded_duration_s=eta-now, final_descent_s=0., pad_vacate_s=0.)
    permit = dict(flight_id=name, vertiport='VP001', fato='F1', kind='arrival', sequence=sequence, state='holding', requested_s=now, wanted_s=eta,
                  arrival_forecast=dict(policy=policy, order=sequence))
    for key, value in more.items():
        (permit if key in ('requested_s', 'wanted_s', 'cleared_s', 'approach_started_s', 'final_authorized_s', 'arrival_forecast') else seen)[key] = value
    return permit, seen


def situation(rows, now, buffer_s, tuning, observed=(), slots=(), occupied=None):
    given = dict(arrival_sequence_policy='balanced', manual_arrival_priority=False, eat_revision_s=20., maximum_hold_s=900.,
                 fato_landing_separation_s=30., fato_departure_separation_s=60., fato_mixed_separation_s=45.)
    return ([permit for permit, _ in rows], {permit['flight_id']: seen for permit, seen in rows}, dict(observed=list(observed), slots=list(slots)),
            now, buffer_s, {**given, **tuning}, occupied)


def calm(rng):
    """An ordinary quarter of an hour: nobody near a limit, nobody kept waiting for long, and one order better than another."""
    now, policy, rows = rng.uniform(20000., 60000.), rng.choice(('balanced', 'balanced', 'reserve')), []
    count = rng.choice((2, 2, 3, 3, 4, 5, 6))
    for index, number in enumerate(rng.sample(range(1, 40), count)):
        eta = now + rng.uniform(20., 90. + 40.*count)
        given = dict(soc=rng.uniform(40., 90.), burn=rng.uniform(.02, .12), reserve=rng.choice((20., 25.)), final_descent_s=rng.uniform(10., 40.),
                     pad_vacate_s=rng.uniform(20., 90.), requested_s=now - rng.uniform(0., 200.), wanted_s=eta - rng.choice((0., rng.uniform(0., 120.))))
        if rng.random() < .8:
            given['cleared_s'] = eta + rng.uniform(0., 200.)
        rows.append(arrival(f'F{index}', number, eta, now, policy=policy, **given))
    if rng.random() < .15:  # the operator has chosen another policy, or one of them is new
        rows[-1][0]['arrival_forecast'] = rng.choice((None, dict(policy='eta', order=1), dict(policy='reserve' if policy == 'balanced' else 'balanced', order=1)))
    observed = [(now - rng.uniform(0., 80.), 'D90', rng.choice(('departure', 'arrival')))] if rng.random() < .5 else []
    slots = [(start, start + 60., f'D{index}', rng.choice(('departure', 'arrival'))) for index, start in enumerate(sorted(now + rng.uniform(0., 500.) for _ in range(3)))]
    return situation(rows, now, 12., dict(arrival_sequence_policy=policy, eat_revision_s=rng.choice((20., 5.)), fato_landing_separation_s=rng.choice((90., 60.))),
                     observed, slots if rng.random() < .4 else (), rng.choice((None, None, now + rng.uniform(0., 60.))))


def on_a_grid(rng):
    """Times and charges in steps that binary numbers hold exactly: equal scores, charges exactly at a limit, halves to round."""
    now, step = rng.choice((0., 1000., 36000.)), rng.choice((.25, 1., 7.5, 15., 30.))
    count, policy = rng.choice((1, 2, 2, 3, 3, 4, 4, 5, 6, 7, 9)), rng.choice(('balanced', 'balanced', 'reserve'))
    rows, numbers = [], rng.sample(range(1, 40), count)
    same = rng.random() < .3  # everybody alike but for one member or two
    for index in range(count):
        eta = now + step*rng.randrange(0, 3 if same else 10)
        given = dict(soc=rng.choice((-2.5, .25, 10., 10.25, 12.5, 15., 20., 20.25, 22.5, 25., 30., 100)), burn=rng.choice((.03125, .0625, .125, .25)) if rng.random() < .98 else 0.,
                     reserve=rng.choice((20., 20, 25., 10., 100)), critical=rng.choice((10., 10, 0, 5.)))
        if same:
            given = dict(soc=rng.choice((12.5, 30.)), burn=.0625)
        given.update(final_descent_s=rng.choice((0, 7.25, 30.)), pad_vacate_s=rng.choice((0., 7.25, 12.75, 45.)),
                     requested_s=now - step*rng.randrange(0, 4), wanted_s=eta - step*rng.choice((0, 0, 1, 4, 20, -1, -6)))
        if rng.random() < .6:
            given['cleared_s'] = eta + step*rng.randrange(0, 5)
        if rng.random() < .15:
            given['unimpeded_duration_s'] = rng.choice((0, 0., step, 60.))
        if rng.random() < .12:
            given['approach_started_s'] = now - step*rng.randrange(0, 4)
        if rng.random() < .12:
            given['final_authorized_s'] = now - step*rng.randrange(0, 4)
        if rng.random() < .1:
            given['pad_available_s'] = now + step*rng.randrange(0, 12)
        if rng.random() < .02:
            given[rng.choice(('eta_s', 'pad_available_s'))] = rng.choice((None, True, math.nan, math.inf, str(eta), 'x'))
        rows.append(arrival(f'F{index}', numbers[index], eta, now, policy=policy, **given))
    rng.shuffle(rows)
    slots = [(now + step*start, now + step*start + rng.choice((30., 60.)), f'D{start}', rng.choice(('departure', 'arrival')))
             for start in sorted(rng.sample(range(0, 40), rng.choice((0, 0, 1, 3))))]
    observed = [(now - step*rng.randrange(0, 6), 'D90', rng.choice(('departure', 'arrival')))] if rng.random() < .4 else []
    return situation(rows, now, rng.choice((12., 0., 7.25)), dict(
        arrival_sequence_policy=policy, eat_revision_s=rng.choice((0., step, 5., 20.)), maximum_hold_s=rng.choice((0., 15., 30., 60., 900.)),
        fato_landing_separation_s=rng.choice((30., 60., step, 90.)), fato_mixed_separation_s=rng.choice((15., 45., 90.))), observed, slots,
        rng.choice((None, None, now + step, now + 60.)))


def near_a_tolerance(rng):
    """The order issued before, and one that is better by about as much as it takes to change the advice.

    Everybody arrives at the same moment and lands 30 s after the one before. A was to land before B. What counts next in the
    list of objectives then speaks for A, so that each tolerance shows by itself."""
    now, policy, revision = rng.choice((1000., 1000., 40000.7)), rng.choice(('balanced', 'reserve')), rng.choice((5., 20.))
    kind = rng.choice(('largest shortfall', 'all shortfalls', 'the only shortfall', 'longest wait', 'all waits', 'exactly at the limit'))
    critical = kind != 'longest wait' and rng.random() < .5  # for the critical charge, not the reserve
    objective = {'largest shortfall': 0, 'all shortfalls': 1, 'the only shortfall': 0, 'exactly at the limit': 0}.get(kind)
    objective = {'longest wait': 2, 'all waits': 5}[kind] if objective is None else objective if critical else objective + 3
    gain = (.1, .1, 1., .25, .25, revision)[objective]*rng.choice((.5, .95, 1., 1.0005, 1.0005, 1.05, 2., 4.)) + rng.choice((0., 0., 1e-9, -1e-9))
    level, hold = 10. if critical else 20., 0. if critical else 900.
    limits = dict(reserve=20., critical=10. if critical else 0.)
    rows, a, twins = [], dict(soc=100.), 0
    if kind == 'largest shortfall':  # is smaller, but all of them together are larger
        a, b = dict(soc=level - 1., burn=.0625), dict(soc=level - 1.9375 - gain, burn=.03125, wanted_s=now - rng.choice((0., 60.)))
    elif kind == 'all shortfalls':  # C has the largest whatever the order; A has waited for long
        rows.append(arrival('C', 1, now, now, soc=level - 8., burn=.0625, cleared_s=now + 1., policy=policy, **limits))
        a, b = dict(soc=level - 1., burn=.03125, wanted_s=now - 100.), dict(soc=level - 1., burn=.03125 + gain/30.)
    elif kind == 'the only shortfall':  # nobody is short when B goes first
        b, limits['reserve'] = dict(soc=level + 1.875 - gain, burn=.0625), level
    elif kind == 'exactly at the limit':  # whoever goes first has just enough
        a, b = [dict(soc=level + rng.choice((0., 0., .9375, -.0625, .0625)), burn=.03125) for _ in 'AB']
    else:  # the longest wait is shorter, but A needs its charge
        waited, twins = rng.choice((10., 0., -20., 10.3)), rng.choice((0, 0, 1, 2))
        if kind == 'longest wait':
            a, limits, hold = dict(soc=15.), dict(reserve=20., critical=0.), rng.choice((0., max(0., waited) + 30.*(twins+1), max(0., waited) + 29.5))
        a['wanted_s'], b = now - waited, dict(soc=100., wanted_s=now - max(0., waited) - gain)
    numbers = rng.sample(range(2, 40), 4)
    rows += [arrival(f'A{index}', numbers[index], now, now, cleared_s=now + 2., policy=policy, **a, **limits) for index in range(1 + twins)]
    rows.append(arrival('B', numbers[3], now, now, cleared_s=now + 3., policy=policy, **b, **limits))
    rng.shuffle(rows)
    return situation(rows, now, rng.choice((12., 0.)), dict(arrival_sequence_policy=policy, eat_revision_s=revision, maximum_hold_s=hold,
                                                            fato_landing_separation_s=30. if now == 1000. else 30.1))


def by_quarters(rng):
    """Shortfalls of a quarter of a percent and its multiples: orders that are equally good in one respect and not in the next."""
    now, policy, critical = 1000., rng.choice(('balanced', 'balanced', 'reserve')), rng.random() < .5
    level, limits = (10., dict(critical=10., reserve=rng.choice((10., 20.)))) if critical else (20., dict(critical=0., reserve=20.))
    numbers = rng.sample(range(1, 40), 4)
    rows = [arrival(f'A{index}', number, now, now, soc=level + .25*rng.randrange(-1, 9), burn=.0078125*rng.randrange(1, 7), cleared_s=now + rng.randrange(0, 5),
                    wanted_s=now - 8.*rng.randrange(0, 4), policy=policy, **limits) for index, number in enumerate(numbers[:rng.choice((3, 3, 4))])]
    if rng.random() < .5:  # behind A0 either the largest shortfall is smallest (A1, A2) or all of them together (A2, A1), and both are next to nothing
        little = rng.choice((.125, .125, 1/4096))
        rows = [arrival(f'A{index}', numbers[index], now, now, soc=level - short, burn=more/32., cleared_s=now - index, policy=policy, **limits)
                for index, (short, more) in enumerate(((0., 1.), (2.*little, little), (-little, 2.*little)))]
        rng.shuffle(rows)
    return situation(rows, now, 12., dict(arrival_sequence_policy=policy, fato_landing_separation_s=32., eat_revision_s=rng.choice((0., 8., 20.))))


def alike(rng):
    """C has to go first, and the order of the others makes no difference: the last bit of a sum decides."""
    what, policy, burn = rng.choice(('critical', 'reserve', 'waits')), rng.choice(('balanced', 'reserve')), rng.uniform(.01, .06)
    now = rng.uniform(0., 1.) if what == 'waits' else rng.uniform(20000., 60000.)  # later in the day the clock has no such bits
    level, critical = (10., 10.) if what == 'critical' else (20., 0.)
    rows = [arrival('C', 1, now, now, burn=burn, critical=critical, cleared_s=now + 9., policy=policy, **(
        dict(soc=100., wanted_s=now - 300.) if what == 'waits' else dict(soc=level - 8.)))]
    for index in range(rng.choice((2, 3))):
        rows.append(arrival(f'A{index}', 2 + index, now, now, burn=burn, critical=critical, cleared_s=now + index, policy=policy, **(
            dict(soc=100., wanted_s=now - rng.uniform(0., 50.)) if what == 'waits' else dict(soc=level - rng.uniform(.5, 2.)))))
    rng.shuffle(rows)
    return situation(rows, now, 12., dict(arrival_sequence_policy=policy, fato_landing_separation_s=rng.choice((30., 30.1))))


def crowd(rng):
    """More arrivals at once than every order of them is tried for: sometimes the oldest request first is best, sometimes the
    least charge, sometimes the earliest deadline."""
    now, policy, rows = rng.choice((1000., rng.uniform(20000., 60000.))), rng.choice(('balanced', 'reserve')), []
    who = rng.choice(('waits', 'charge', 'deadlines'))
    count, together = rng.choice((5, 5, 6, 6, 7, 9)), rng.random() < .5
    for index, number in enumerate(rng.sample(range(1, 40), count)):
        eta, waited = now + (0. if together else rng.choice((0., 0., 5., 10.))), rng.choice((0., 60., 120., 240., rng.uniform(0., 400.)))
        given = dict(requested_s=now - waited, wanted_s=eta - waited, soc=rng.choice((60., 70., 80., 90.)), burn=.03125)
        if who != 'waits':
            given.update(soc=20. + rng.choice((1., 2., 4., rng.uniform(1., 25.))), burn=.03125 if who == 'charge' and rng.random() < .5 else rng.uniform(.01, .3),
                         critical=rng.choice((10., 18.)), requested_s=now - 60., wanted_s=eta)
        rows.append(arrival(f'F{index}', number, eta, now, cleared_s=now + index, policy=policy, **given))
    if who == 'waits' and together and rng.random() < .5:  # the oldest two asked at the same time
        rows[0][0].update(requested_s=now - 500., wanted_s=now - 500.)
        rows[1][0].update(requested_s=now - 500., wanted_s=now - 500.)
        rows[rng.randrange(2)][1]['pad_available_s'] = now + rng.choice((0., 20., 40.))
    rng.shuffle(rows)
    return situation(rows, now, 12., dict(arrival_sequence_policy=policy, eat_revision_s=rng.choice((0., 5.)), maximum_hold_s=rng.choice((0., 900.)),
                                          fato_landing_separation_s=rng.choice((30., 60.))))


def committed(rng):
    """Approaches that have begun or have their final clearance, just after midnight too, and one or two behind them."""
    now, rows = rng.choice((.5, .5, 1000., 40000.3)), []
    begun = rng.randrange(1, 5)
    for index, number in enumerate(rng.sample(range(1, 40), begun + rng.choice((0, 1, 2)))):
        given, eta = {}, now + rng.choice((0., 10., 30.))
        if index < begun:
            started, final = (now - rng.choice((0., .25, .4995, .5, .75, 30.)) for _ in range(2))
            given = rng.choice((dict(approach_started_s=started), dict(final_authorized_s=final), dict(approach_started_s=started, final_authorized_s=final),
                                dict(approach_started_s=started, final_authorized_s=now - .5)))
            if rng.random() < .15:
                given['hold_soc_pct_per_s'] = rng.choice((None, 0., 0))  # its battery is not known
        rows.append(arrival(f'F{index}', number, eta, now, soc=rng.choice((15., 20.9375, 30., 60.)), burn=.03125, cleared_s=now + rng.choice((1., 2.)), **given))
    rng.shuffle(rows)
    return situation(rows, now, 12., {})


def long_line(rng):
    """More arrivals than neighbours are exchanged for (32): two near the end of the line stand the wrong way round."""
    now, policy, count = 1000., rng.choice(('balanced', 'reserve')), rng.choice((33, 34, 34, 35))
    wrong = rng.choice((count - 2, count - 2, 31, 32)) if count > 33 else 31
    etas = [now + 10.*index for index in range(count)]
    etas[wrong], etas[wrong+1] = etas[wrong+1], etas[wrong]
    rows = [arrival(f'F{index:02d}', index+1, eta, now, soc=100. - rng.randrange(0, 5), burn=.0078125, reserve=5., critical=0.,
                    cleared_s=now + index, requested_s=now - rng.randrange(0, 50), policy=policy) for index, eta in enumerate(etas)]
    rng.shuffle(rows)
    return situation(rows, now, 12., dict(arrival_sequence_policy=policy, maximum_hold_s=0., eat_revision_s=0.))


def run(case):
    from engine.simulation import psu_sequencing
    from engine.simulation.arrival_sequence import plan_arrivals

    def tuning_of(given):
        if 'landing_separation_s' in given:  # as the real one keeps them
            given = {**given, **{f'fato_{kind}_separation_s': given[f'{kind}_separation_s'] for kind in ('landing', 'departure', 'mixed')}}
        return psu_sequencing.Tuning(**given)

    def pad_of(given):
        pad = psu_sequencing.PadTimeline('VP001:F1', given['tuning'])
        pad.observed, pad.slots = given['observed'], given['slots']
        return pad

    class Permit:  # not a Clearance: the sequencer's own always has a time it is cleared for
        cleared_s = approach_started_s = final_authorized_s = arrival_forecast = None

        def __init__(self, given):
            vars(self).update(given)

    if case[0] == 'plan_arrivals':
        arguments, named = rebuild(case[1:], Tuning=tuning_of, PadTimeline=pad_of, Clearance=Permit)
    else:
        queue, observations, pad, now, buffer, tuning, occupied = case
        tuning = tuning_of(tuning)
        arguments = ([Permit(given) for given in queue], observations, pad_of(dict(pad, tuning=tuning)), now, buffer, tuning)
        named = {} if occupied is None else dict(occupied_until=occupied)
    plan = plan_arrivals(*arguments, **named)
    queue = list(arguments[0])
    return [(next(index for index, known in enumerate(queue) if known is clearance), slot, forecast) for clearance, slot, forecast in plan]
