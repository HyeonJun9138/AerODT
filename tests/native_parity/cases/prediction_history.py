"""data/simulation/prediction_history.py: the last seconds of an aircraft as evenly spaced rows for the learned forecast."""
import math

KEYS = (None, 'a', ('a', 1), (0, (37.5, 127., 300.), (37.6, 127., 300.), 20.), (1, (37.5, 127., 300.), (37.6, 127., 300.), 20.), 3, 3.)


def cases(rng, count):
    while True:
        settings = rng.choice(({}, {}, {}, dict(max_entities=2, max_samples=40), dict(max_entities=1, max_samples=3, retention_seconds=2),
                               dict(max_entities=128), dict(retention_seconds=5.5, max_gap_seconds=1)))
        yield settings, list(steps(rng))


def steps(rng):
    names = ['scenario:A', 'scenario:B', 'scenario:C'][:rng.choice((1, 1, 2, 3))]
    contexts = [(1, 'day', 'F1', 0), (1, 'day', 'F1', 0.), (1, 'day', None, 0), ('run', 2, 'key'), 'mission']
    start = rng.choice((0., 0, 1766534400., rng.uniform(0, 1e5)))
    clock = dict.fromkeys(names, start)
    held = dict.fromkeys(names, (contexts[0], KEYS[0]))
    pace = rng.choice((.2, .5, .1, 1., .05, 3.))
    rows = {name: row(rng) for name in names}
    for _ in range(rng.choice((3, 30, 90, 200))):
        name = rng.choice(names)
        pick = rng.random()
        if pick < .75:
            clock[name] += rng.choice((pace, pace, pace, pace*rng.random(), 0. if rng.random() < .2 else pace, -pace if rng.random() < .05 else pace,
                                       5. if rng.random() < .03 else pace))
            if rng.random() < .03:
                held[name] = rng.choice(contexts), held[name][1]
            if rng.random() < .08:
                held[name] = held[name][0], rng.choice(KEYS)
            rows[name] = [value+rng.gauss(0, 1) for value in rows[name]]
            for index in (4, 5, 6):
                rows[name][index] = (rows[name][index]+rng.choice((0, 0, 90, 179.9))+180) % 360-180
                if rng.random() < .05:  # not yet the shorter way round
                    rows[name][index] = rng.choice((180, 180., 190.5, -540., 360))
            values = rows[name] if rng.random() < .97 else broken(rng, rows[name])
            yield 'append', name, held[name][0], clock[name], rng.choice((tuple, list))(values), held[name][1]
        elif pick < .85:
            yield 'latest', name if rng.random() < .9 else 'nobody', held[name][0] if rng.random() < .8 else rng.choice(contexts)
        elif pick < .995:
            end = clock[name] if rng.random() < .8 else clock[name]+rng.choice((1e-7, 1e-5, -1., 2., -.3))
            yield ('window', name if rng.random() < .95 else 'nobody', held[name][0] if rng.random() < .9 else rng.choice(contexts), end,
                   rng.choice((.4, 1.2, .1, pace, .25, 1, 0.)), rng.choice((None, 25, 5, 3, 2, 1)))
        else:
            yield 'clear',
    yield 'latest', names[0], held[names[0]][0]


def row(rng):
    return [rng.choice((rng.uniform(-180, 180), 0, float(rng.randrange(-180, 180)))) for _ in range(21)]


def broken(rng, values):
    """Not 21 numbers, or one that is none."""
    return rng.choice((values[:20], [*values, 0.], [], [*values[:7], math.nan, *values[8:]], [math.inf, *values[1:]]))


def run(case):
    from data.simulation.prediction_history import PredictionHistory
    settings, calls = case
    history, answers = PredictionHistory(**settings), []
    for index, (name, *arguments) in enumerate(calls):
        if name == 'append':
            *arguments, key = arguments
            answers.append(history.append(*arguments, target_key=key) if key is not None else history.append(*arguments))
        elif name == 'window':
            *arguments, count = arguments
            answers.append(history.window(*arguments, **({} if count is None else {'steps': count})))
        else:
            answers.append(getattr(history, name)(*arguments))
        if index % 20 == 0:  # which aircraft are kept, in which order; the samples themselves at the end
            answers.append([(key, held, len(samples)) for key, (held, samples) in history.entries.items()])
    answers.append([(key, held, list(samples)) for key, (held, samples) in history.entries.items()])
    return answers
