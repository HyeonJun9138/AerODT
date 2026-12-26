"""The example day with the flight models, where Python stands between the clock and the step, as tests do it.

The function is put on the engine, so that C++ asks Python for every step and keeps Python's lock."""
PHYSICAL = True
MINUTES = 4
steps = []


def act(engine, now, note):
    if '_step' not in vars(engine):
        steps.clear()

        def watched(when, seconds):
            steps.append((when, seconds))
            type(engine)._step(engine, when, seconds)
        engine._step = watched
    note('steps', steps[-5:], len(steps))
