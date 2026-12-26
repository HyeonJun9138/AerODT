"""data/ingestion/aircraft_prediction_history.py: the last reports of each provider aircraft."""


def cases(rng, count):
    while True:
        names, clock, calls = ['live:a', 'live:b', '한:c'][:rng.randrange(1, 4)], rng.choice((0., 100., 1.7e9)), []
        for _ in range(rng.choice((5, 40, 160))):
            pick, name = rng.random(), rng.choice(names)
            if pick < .85:
                clock += rng.choice((5., 5, 1., .1, 0., -3., 44.9)) if rng.random() < .97 else rng.choice((45., 45.0001, 46., 300.))
                vector = lambda: rng.choice((tuple, list))(rng.choice((rng.uniform(-6e6, 6e6), rng.randrange(9))) for _ in range(3))
                calls.append(('observe', name, clock, vector(), vector(), *rng.choice(((), (), (), (False,), (True,)))))
            elif pick < .95:
                calls.append(('read', rng.choice((name, 'nobody'))))
            elif pick < .99:
                calls.append(('keep', rng.choice((dict.fromkeys, set, tuple))(rng.sample(names, rng.randrange(len(names) + 1)))))
            else:
                calls.append(('clear',))
        yield names, calls
        if rng.random() < .1:  # more than are kept, without a break
            yield ['live:a'], [('observe', 'live:a', clock + 5*index, (index, 0., 1.), (0., index, 1.)) for index in range(rng.randrange(30, 36))]


def run(case):
    from data.ingestion.aircraft_prediction_history import AircraftPredictionHistory
    names, calls = case
    history = AircraftPredictionHistory()
    return [getattr(history, name)(*arguments) for name, *arguments in calls], [history.read(name) for name in names]
