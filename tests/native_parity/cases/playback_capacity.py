"""solutions/aam/integrated_operations/mission/playback_capacity.py: the speed this computer keeps up, heartbeat by heartbeat."""
import math

# A speed goes to the page and into the log as it was given: 4 stays 4, 3.5 stays 3.5.
STRICT_NUMBERS = True
OPERATOR = (1, 2, 4, 6, 8, 10)


def cases(rng, count):
    yield (), 0., []
    yield from on_the_limits()
    while True:
        speeds = rng.choice((OPERATOR, OPERATOR, OPERATOR, (10, 1, 4, 2), (4,), (2, 2.0, 5), (1.0, 2, 4.0), (.5, 1, 1.5, 3), (12, 30), (0.25, .5)))
        start = rng.choice((0., 100., 0, rng.uniform(0, 1e6)))
        yield speeds, start, list(heartbeats(rng, speeds) if rng.random() < .75 else even_heartbeats(rng, speeds))


def on_the_limits():
    """Heartbeats as they were measured, whose numbers stand within a rounding of a limit."""
    for speed, wall, simulated, engine, rest in (
            (4, 1., 1., .2, .01), (4, 1., 2., .2, .01),  # work for exactly four steps, and eight
            (4, 1., 21600.6-21600.4, .15, .01), (4, .5, 21600.2-21600., .15, .01),  # one step, as the clock of the day gives it
            (4, .3, 1.2, .01, .01), (4, .300125, 1.2, .01, .01), (2, .6, 1.2, .01, .01),  # six steps in one heartbeat, or a little more
            (4, .2, .6, .01, .01),  # x3, a hair less by division
            (2, .5, 1., .05, .6155000000000002), (2, .5, 1., .05, .15264285714285716)):  # x2.5 and x7 fill the largest slice
        yield OPERATOR, 0., [('ask', speed), ('play', speed)] + [step for _ in range(8) for step in (
            *[('given', wall, simulated, engine, engine+rest)]*5, *(('look', asked, usual) for asked, usual in ((speed, .6), (speed, .2), (2.5, .2), (7, .2))))]
    # Behind at x2, then somebody plays at x8 all the same and gets x4 out of it: offered is what lies below x2.
    yield OPERATOR, 0., [('ask', 2), *[('beat', .5, 1., .01, .01, 0, None, 'stubborn')]*20, ('ask', 8), ('play', 8),
                         *[('beat', .5, 4., .01, .01, 0, None, 'stubborn')]*20, ('look', 8, .6)]
    # A speed that was not kept up is offered again after exactly a minute.
    yield OPERATOR, 0., [('ask', 4), *[('beat', .5, 2.5, .01, .01, 0, None, 'stubborn')]*20, ('play', 2), *[('beat', .5, 99., .01, .01, 0, None, 'stubborn')]*119,
                         ('look', 4, .6), ('beat', .5, 99., .01, .01, 0, None, 'stubborn'), ('look', 4, .6)]


def even_heartbeats(rng, speeds):
    """A computer that always takes the same time: sums, waits and speeds end exactly at their limits."""
    cycle, engine = rng.choice((.1, .1, .25, .5, 1.)), rng.choice((.9, .45, .16, .08, .8, .02, .3))
    best, rest = rng.choice((99., 6., 3., 7., 5., 2.5, 0.)), rng.choice((.005, .01, .05, .2, 0.))
    way = rng.choice(('limit', 'limit', 'limit', 'observe', 'stubborn'))
    yield 'ask', rng.choice(speeds)
    for index in range(rng.choice((60, 120, 250, 400))):
        if index in (100, 200) and rng.random() < .3:  # on at a speed that somebody else chose
            yield 'play', rng.choice((*speeds, 3, 5, 8))
        yield 'beat', cycle, best, engine, rest, 0, None, way
        if index % 10 == 9:
            yield 'look', rng.choice((1, 2, 3.5, 5, 6, 8, 10)), rng.choice((.2, 1., 2.))


def heartbeats(rng, speeds):
    """A day played in a loop as the session does it: (cycle s, fastest rate, engine s per simulated s, rest s, extra)."""
    cycle = rng.choice((.1, .12, .25, .3, .5, 1.))
    best, engine, rest = conditions(rng)
    way = rng.choice(('limit', 'limit', 'limit', 'observe', 'stubborn'))
    yield 'ask', rng.choice(speeds)
    for index in range(rng.choice((6, 30, 60, 120, 250))):
        pick = rng.random()
        if pick < .02:
            best, engine, rest = conditions(rng)
        elif pick < .03:
            cycle = rng.choice((.1, .25, .5, .8))
        elif pick < .04:
            yield 'ask', rng.choice(speeds)
        elif pick < .045:
            yield rng.choice((('pause',), ('reset',), ('wait', rng.choice((.5, 7., 70.)))))
        elif pick < .05:
            yield 'play', rng.choice((1, 1.0, 3, 3.5, 5, 8.0))
        broken = rng.random() < .03
        yield ('beat', max(.01, cycle * rng.choice((1., 1., 1., rng.uniform(.6, 1.6), rng.choice((1., 6.))))), best * rng.choice((1., 1., rng.uniform(.5, 1.1))),
               engine * rng.uniform(.8, 1.2), rest * rng.uniform(.5, 1.5),
               rng.choice((None, math.nan, math.inf, -.1, 0.)) if broken else 0, rng.randrange(4) if broken else None, way)
        if index % 9 == 0:
            yield 'look', rng.choice((1, 2, 3.5, 5, 6, 8, 10, 40, .5)), rng.choice((.2, .4, .6, .8, 1., 1.2, 3.))


def conditions(rng):
    """(what the day flies at most, engine wall s per simulated s, the heartbeat's other work)."""
    return (rng.choice((99., 99., 17., 5.3, 3.4, 2., .9, 0., rng.uniform(.3, 12))),
            rng.choice((.01, .02, .05, .16, .2, .3, .94, 2., 0., rng.uniform(0, .5))),
            rng.choice((.005, .01, .015, .05, .075, .2, 0., rng.uniform(0, .4))))


def state(capacity):
    return (list(capacity.beats)[-3:], len(capacity.beats), bool(capacity.beats), capacity.speed, capacity.since, dict(capacity.failed), capacity.achieved)


def run(case):
    from solutions.aam.integrated_operations.mission import playback_capacity as module
    speeds, now, steps = case
    capacity, answers = module.PlaybackCapacity(speeds), []
    answers.append((capacity.speeds, capacity.levels, state(capacity)))
    speed = requested = capacity.speeds[0]
    for name, *values in steps:
        if name == 'ask':
            requested = values[0]
            ceiling = capacity.ceiling(now)
            speed = requested if ceiling is None else min(requested, ceiling)
        elif name == 'play':
            speed = values[0]
        elif name == 'wait':
            now += values[0]
        elif name in ('pause', 'reset'):
            getattr(capacity, name)()
        elif name == 'look':
            asked, usual = values
            answers.append((capacity.judged(now), capacity.costs(), capacity.keeps_up(asked), capacity.keeps_up(speed),
                            capacity.slice_for(speed, usual), capacity.slice_for(asked, usual), capacity.ceiling(now),
                            capacity.allowed(now), capacity.capacity(now), state(capacity)))
        elif name == 'given':
            now += values[0]
            capacity.observe(now, *values, speed)
            answers.append(capacity.limit(requested, speed, now))
        else:
            cycle, best, engine_per_s, rest, broken, place, way = values
            now += cycle
            simulated = min(speed, best) * cycle
            engine = engine_per_s * simulated
            measured = [cycle, float(simulated), float(engine), engine + rest]
            if place is not None:
                measured[place] = broken
            capacity.observe(now, *measured, speed)
            if way == 'observe':  # nobody asks for the speed yet
                continue
            answers.append(capacity.limit(requested, speed, now))
            if way == 'limit':  # otherwise somebody plays on as before
                speed = answers[-1]
    answers.append((state(capacity), list(capacity.beats), capacity.limit(requested, 77, now)))
    return answers, module.LEVELS, [getattr(module, name) for name in (
        'WINDOW_S', 'WARMUP_S', 'SETTLE_S', 'BEHIND', 'LOWER_AFTER_S', 'RETRY_AFTER_S', 'GAP_S', 'DUTY', 'MAX_SLICE_S',
        'VIEW_ENGINE_S', 'RAISE_AFTER_S')]
