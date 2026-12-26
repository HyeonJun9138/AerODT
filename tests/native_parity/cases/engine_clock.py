"""engine/simulation/scenario_engine.py: the two clocks of a day, the instants and lengths of the steps they fly.

No aircraft, and a recorder in the place of the step: what is compared is the time alone. `advance` adds up the lengths and
lands on a whole number of steps, `advance_playback` counts nanoseconds and answers with what is left of the time.
"""


def cases(rng, count):
    yield 43200., [('advance', 1 + call % 25, 0.) for call in range(300)]
    yield 43200., [('advance_playback', 1 + call % 25, 0.) for call in range(300)]
    while True:
        opens = rng.choice((43200., 23400., 0., 21600.2, 86399.9, rng.uniform(0., 90000.), round(rng.uniform(0., 90000.), 1)))
        clock = rng.choice(('advance', 'advance_playback', None))
        calls = []
        for _ in range(rng.randrange(1, 60)):
            rest = rng.choice((0., 0., 0., .1, .05, -.2, -1e-9, 1e-9, -1e-10, 5e-10, rng.uniform(-.3, .3), rng.uniform(0., 30.)))
            calls.append((clock or rng.choice(('advance', 'advance_playback')), rng.choice((0, 1, 1, 2, 3, 5, 15, 25, rng.randrange(200))), rest))
        yield opens, calls


def run(case):
    from engine.simulation.scenario_engine import ScenarioEngine
    opens, calls = case
    engine = ScenarioEngine({'schedule_id': 'clock', 'flights': [], 'aircraft': [], 'window': {'start': '', 'start_s': opens, 'end_s': opens + 3600.}}, vertiports={}, network=None)
    try:
        steps, answers = [], []
        engine._step = lambda now, step: steps.append((now, step, engine.time_s, engine.started))
        for clock, count, rest in calls:
            answer = getattr(engine, clock)(engine.time_s + count*.2 + rest)
            answers.append((answer is engine if clock == 'advance' else answer, engine.time_s, engine.started, len(steps)))
        return steps, answers
    finally:
        del engine._step
        engine.close()
