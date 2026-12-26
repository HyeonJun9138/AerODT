"""models/timetable_capacity.py: probe sizes, hourly quotas and the report of a day at a share of its capacity."""

STRICT_NUMBERS = True


def hours(rng, most=300):
    """As `hourly` makes them: by hour, in order."""
    named = sorted(rng.sample(range(-1, 31), rng.choice((0, 1, 2, 5, 17))))
    return {hour: rng.choice((0, 1, 2, rng.randrange(most))) for hour in named}


def percent(rng):
    return rng.choice((1, 100, 50, 37, rng.randint(1, 100), rng.randint(1, 100), 0, 101, -5, 10**30, True, 5., '50', None))


def cases(rng, count):
    for value in (1, 100, 0, 101, -1, True, False, 5., 5.5, '5', None, 10**25, -10**25, [5]):
        yield 'percentage', value
    yield 'describe', {}, 50, [], None
    yield 'describe', {7: 3}, 0, [], None
    # halves of a hundredth, and quotients that only the order of the steps makes one
    for assigned, target in ((1, 800), (3, 800), (5, 800), (9, 160), (23, 160), (49, 160), (93, 160), (161, 160)):
        yield 'describe', {7: target}, 100, [dict(passengers=1, flights=1)], {8: assigned}
    yield 'describe', {7: 3}, 100, [dict(passengers=1, flights=1)]
    # hours that did not come in order; one of them is the busiest
    for reference in ({9: 5, 7: 3, 8: 4}, {23: 1, 0: 7, 12: 2}, {9: 1, 8: 2}, {5: 0, 3: 30, 4: 0}):
        for share in (1, 10, 20, 33, 99):
            yield 'limits', reference, share
            yield 'describe', reference, share, [dict(passengers=1, flights=1), dict(passengers=1, flights=2)], {4: 1, 2: 2}
    while True:
        what = rng.random()
        if what < .2:
            fleet = [dict(seats=rng.choice((2, 4, 6, 8, 0))) for _ in range(rng.choice((0, 1, 3, 40)))]
            legs = {index: () for index in range(rng.choice((0, 1, 12, 300)))}
            yield 'probe_sizes', fleet, legs, rng.randrange(0, 1441), rng.randrange(0, 2881)
        elif what < .3:
            yield 'hourly', [(rng.randrange(-1, 28), rng.randrange(0, 9)) for _ in range(rng.choice((0, 1, 5, 60)))]
        elif what < .4:
            yield 'target_count', rng.choice((0, 1, 2, 49, 50, 51, rng.randrange(100000))), percent(rng)
        elif what < .7:
            yield 'limits', hours(rng, rng.choice((2, 5, 300, 100000))), percent(rng)
        else:
            trials = [dict(offered=rng.randrange(9000), passengers=rng.randrange(6), flights=rng.randrange(900))
                      for _ in range(rng.choice((1, 2, 2, 5)))]
            yield 'describe', hours(rng, rng.choice((2, 300))), percent(rng), trials, rng.choice((None, hours(rng), hours(rng)))


def run(case):
    from models import timetable_capacity
    what, *given = case
    answer = getattr(timetable_capacity, what)(*given)
    if what == 'describe':
        assert answer['trials'] is given[2]  # the caller's own list
    return answer
