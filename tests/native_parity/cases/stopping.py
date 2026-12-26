"""solutions/aam/aircraft_analysis/vehicle_twin/stopping.py: the measured stops, with the wind on them, and their file."""
import json
from pathlib import Path
import tempfile

NAN, INF = float('nan'), float('inf')
MODELS = ('kp2a_v04', 'kp2c_v21')
MODES = ('auto', 'attitude', 'climb', 'nacelle', 'path', 'pitch', 'short_stop', 'staged', 'never measured')
ENGINES = (None, 'python', 'kfds', 'vdt_dynamic', 'never measured')
BAD_ROWS = (
    [], None, 5, [[0, 0, 0]], [[0, 0, 0], 5], [[0, 0, 0], [10, 50]], [[0, 0, 0], [10, 50, 10, 1]], [[1, 0, 0], [10, 50, 10]],
    [[0, 0, 1], [10, 50, 10]], [[0, 0, 0], [10, 0, 2]], [[0, 0, 0], [0, 1, 2]], [[0, 0, 0], [10, INF, 2]], [[0, 0, 0], [NAN, 5, 2]],
    [[0, 0, 0], [10, 1, -2]], [[0, 0, 0], [10, 50, 10], [9, 60, 11]], [[0, 0, 0], ['ten', 50, 10]], [[0, 0, 0], [None, 50, 10]],
    [[0, 0, 0], ['10', '50.5', '1e1']], [[-0., 0, -0.], (10, 50, 10)], [[0, 0, 0], [5, 40, 1], [10, 41, 1]],
    [[0, 0, 0], [10, 20, 3], [20, 20, 5]], [[0, 0, 0], [5, 3, 1], [10, 4, 2]],
    # Two last rows closer than a micrometre: what the deceleration at the top is then.
    [[0, 0, 0], [10, 20, 3], [11, 20.0000001, 3.1]], [[0, 0, 0], [10, 20, 3], [11, 20.0000005, 3.1]],
    [[0, 0, 0], [10, 20, 3], [11, 20.00000050025, 3.1]],
)
DOCUMENTS = (
    None, '', '{"models": ', '[]', '{}', '{"note": 1}', '{"models": {}}', '{"models": {"kp2": {}}}', '{"models": {"kp2": {"auto": null}}}',
    '{"models": {"kp2": {"auto": {}}}}', '{"models": {"kp2": {"path": {}}}}', '{"models": {"kp2": {"auto": {"stop_m": 1}}}}',
    '{"models": {"kp2": {"auto": {"rows": []}}}}', '{"models": {"kp2": {"auto": {"rows": [[0, 0, 0]]}}}}',
    '{"models": {"kp2": {"auto": {"rows": [[0, 0, 0], [10, 0, 1]]}}}}',
    '{"models": {"kp2": {"auto": {"rows": [[0, 0, 0], [10, 25, 6]]}, "path": {"rows": [[0, 0, 0], [10, 30, 6]]}},'
    ' "kp2@kfds": {"auto": {"rows": [[0, 0, 0], [10, 35, 6]]}}, "kp2@vdt_dynamic": {"path": {"rows": [[0, 0, 0], [10, 45, 6]]}},'
    ' "kp2@empty": {}}}',
)


def cases(rng, count):
    for rows in BAD_ROWS:
        yield 'table', rows, [3., 10., 12.]
    for document in DOCUMENTS:
        yield 'file', document
    for model in MODELS:
        for engine in ENGINES:
            yield 'key', model, engine
            for mode in MODES:
                yield 'shipped', model, mode, engine, [rng.uniform(-1, 90) for _ in range(12)]
    rows = [[0, 0, 0], [5, 12.5, 5], [20, 160, 20], [60, 1500, 55]]
    # As fast as the wind that pushes it; no way left, with a highest speed so small that the headwind stops it at once, or below zero.
    yield ('table', rows, [], [],
           [(5., 5., 3.), (8, 8, -1.), (.5, .5, .5), (0., -4., 2.), (12., 13., 2.), (12., 4., .5), (30., NAN, 3.), (30., 3., NAN)],
           [(distance, tail, highest) for distance in (0, 0., -3., 1e-9) for tail in (0., -12., -1e-9, 6., NAN)
            for highest in (1e-3, .5, 0., -5., 40.)])
    while True:
        if rng.random() < .1:
            yield 'shipped', rng.choice(MODELS), rng.choice(MODES), rng.choice(ENGINES), [rng.uniform(-1, 90) for _ in range(30)]
            continue
        rows = measured(rng)
        wind = lambda: rng.choice((0, 0., -0., rng.uniform(-15, 15), rng.uniform(-15, 15), rng.randrange(-15, 16)))
        speeds = [some(rng, [row[0] for row in rows], 95.) for _ in range(12)]
        yield ('table', rows, speeds, [some(rng, [row[1] for row in rows], 9000.) for _ in range(12)],
               [(some(rng, [row[0] for row in rows], 95.), wind(), wind()) for _ in range(12)],
               [(some(rng, [row[1] for row in rows], 9000.), wind(), rng.choice((None, 16., 120, rng.uniform(1, 150))))
                for _ in range(12)])


def measured(rng):
    """Rows as a calibration writes them: speed and distance rise, the time may stand still."""
    speed = distance = time = 0.
    found = [[0, 0.0, 0.0]]
    rounded = rng.random() < .8
    for _ in range(rng.choice((1, 2, 14, 40))):
        speed += rng.choice((1., .5, rng.uniform(.02, 5)))
        distance += rng.choice((rng.uniform(.2, 200), .1 + speed * rng.uniform(.5, 2)))
        time += rng.choice((0., rng.uniform(0, 4)))
        found.append([round(speed, 2), round(distance, 1), round(time, 2)] if rounded else (speed, distance, time))
    return found


def some(rng, exact, top):
    kind = rng.randrange(8)
    if kind == 0:
        return rng.choice(exact)
    if kind == 1:
        return rng.choice((0, 0., -0., -3., 1e-9, NAN, INF, -INF, exact[-1] * 1.5, 5000))
    if kind == 2:
        return rng.randrange(0, int(top))
    return rng.uniform(0, top)


def answer(function, *arguments):
    """The text of a TypeError names the function's C++ signature; that it is one stays."""
    try:
        return function(*arguments)
    except TypeError:
        return 'TypeError'


def tried(function, *arguments):
    """The table or the error, so that one wrong look-up does not hide the next."""
    try:
        return look(answer(function, *arguments))
    except Exception as error:
        return type(error).__name__, str(error)


def run(case):
    from solutions.aam.aircraft_analysis.vehicle_twin import stopping
    kind = case[0]
    if kind == 'key':
        return stopping.table_key(*case[1:]), stopping.table_key(case[1])
    if kind == 'shipped':
        _, model, mode, engine, speeds = case
        table = stopping.stopping_table(model, mode, engine=engine)
        assert engine is not None or stopping.stopping_table(model, mode).rows == table.rows
        return look(table), [table.at(speed) for speed in speeds], (
            stopping.STOP_SHARE, stopping.STOP_SHORT_M, stopping.ENTRY_S, stopping.STOPPING_FILE.name)
    if kind == 'file':
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / 'stops.json'
            if case[1] is not None:
                path.write_text(case[1], encoding='utf-8')
            found = [tried(stopping.stopping_table, model, mode, path, engine) for model in ('kp2', 'other') for mode in ('auto', 'path')
                     for engine in (None, 'python', 'kfds', 'vdt_dynamic', 'empty')]
            assert found[0] == tried(stopping.stopping_table, 'kp2', 'auto', str(path)), 'a path as text finds the same'
        return found
    table = answer(stopping.StoppingTable, case[1])
    if table == 'TypeError' or len(case) == 3:
        return look(table), [] if table == 'TypeError' else [table.at(speed) for speed in case[2]]
    _, _, speeds, distances, stops, reaches = case
    return (look(table), [table.at(speed) for speed in speeds], [table.speed_at(distance) for distance in distances],
            [(stopping.ground_stop(table, speed, tail), stopping.crosswind_reserve(table, speed, tail, cross))
             for speed, tail, cross in stops],
            [stopping.ground_speed_for(table, distance, tail, *(() if highest is None else (highest,)))
             for distance, tail, highest in reaches],
            [stopping.ground_speed_for(table, stopping.ground_stop(table, speed, tail), tail, speed) for speed, tail, _ in stops])


def look(table):
    if table is None or isinstance(table, str):
        return table
    return table.rows, table.speeds, table.distances, table.top_deceleration
