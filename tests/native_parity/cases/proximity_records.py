"""data/simulation/proximity_records.py: the smallest distances between aircraft of a day, and the file they are kept in."""
import copy
import math

# The file is text: 12 and 12.0, 0 and 0.0 are two different answers there.
STRICT_NUMBERS = True
CONTENT = ('schema_version', 'scenario_id', 'policy', 'source', 'continuous_minimum_guaranteed', 'distance_method', 'pair_scope',
           'samples', 'last_sample_s', 'max_sample_gap_s', 'invalid_states', 'pairs', 'flight_waits')
POLICIES = ({}, {'psu': {'terminal_horizontal_m': 30, 'gain': .35, 'name': '이륙 "A"\n\\', 'none': None, 'on': True}, 'list': [1, 2.5, [], {}]},
            {'psu': {'big': 1e22, 'small': 1e-7, 'whole': 12345678901234}})


def cases(rng, count):
    yield 'nothing', {}, [('flush',)]
    yield '서울 "하루"', dict(POLICIES[1]), [('observe', 1, [state(rng, 0, 1.), state(rng, 1, 1.)]), ('flush',), ('observe', 2, [])]
    yield 'too far', {}, [('observe', 1., [dict(state(rng, 0, 0.), altitude_m=1e308, airborne=True), dict(state(rng, 1, 0.), altitude_m=-1e308)]), ('flush',)]
    yield 'day', {}, [('later', False, 1, 2, [state(rng, 0, 0.), state(rng, 1, 0.)]), ('later', True, 3, 4, [state(rng, 0, 0.)]), ('flush',)]
    yield 'no number', {'gain': math.nan}, [('observe', 1., [state(rng, 0, 0.)]), ('flush',)]
    yield 'no number', {'gain': [1, -math.inf]}, [('observe', 1., [state(rng, 0, 0.)]), ('flush',)]
    yield 'nowhere', {}, [*(('observe', moment + 1., [whole(0), whole(1, **{name: value})]) for moment, (name, value) in enumerate(
        (name, value) for name in ('latitude_deg', 'longitude_deg', 'altitude_m') for value in (math.nan, math.inf, -math.inf, None, 'x'))), ('flush',)]
    # Rounding makes them a little further apart than the globe allows.
    yield 'the other side of the globe', {}, [*(('observe', moment + 1., [whole(0, latitude_deg=lat, longitude_deg=10.), whole(1, latitude_deg=-lat, longitude_deg=-170.)])
                                                for moment, lat in enumerate((.08, .12, 37.5, .31))), ('flush',)]
    while True:
        yield rng.choice(('s', 'day-1', '하루')), rng.choice(POLICIES), list(day(rng))


def whole(index, **changes):
    return {'aircraft_id': f'UAM{index:04d}', 'flight_id': f'F{index}', 'phase': 'cruise', 'latitude_deg': 37.5, 'longitude_deg': 127. + index / 1000,
            'altitude_m': 300., 'airborne': True, 'hold_seconds': 0., **changes}


def day(rng):
    """Samples of a small fleet, as the recorder's thread hands them over."""
    fleet = [state(rng, index, spread) for spread in [rng.choice((0., 1e-6, .0005, .01, 1.))] for index in range(rng.choice((0, 1, 2, 3, 5, 9)))]
    moment = rng.choice((0, 0., 21600., 21600, rng.uniform(0, 9e4)))
    for _ in range(rng.choice((1, 3, 8, 20))):
        for aircraft in fleet:
            move(rng, aircraft)
        shown = [broken(rng, row) if rng.random() < .04 else dict(row) for row in fleet]
        rng.shuffle(shown)
        if rng.random() < .03:
            shown.append(dict(rng.choice(shown))) if shown else None  # the same aircraft twice
        yield 'checkpoint' if rng.random() < .06 else 'observe', moment, shown
        moment += rng.choice((1, 1., 1.2, 1.2, .4, 0, -1, 30.))
        pick = rng.random()
        if pick < .03:
            yield 'observe', rng.choice((math.nan, math.inf, -math.inf)), shown
        elif pick < .15:
            yield 'event', event(rng, moment)
        elif pick < .19:
            yield 'flush',
        elif pick < .21:
            yield 'fail', moment, shown
        elif pick < .23:
            yield 'later', rng.random() < .5, moment, moment + 1, shown
            moment += 2
    if rng.random() < .1:
        yield 'closed', moment + 5, shown


def state(rng, index, spread):
    lat, lon = rng.choice(((37.5, 127.), (37, 127), (-33.9, 151.2), (0., 0.), (89.9999, 10.), (0, 179.9999), (0., -180), (90, 0)))
    row = {'aircraft_id': f'{rng.choice(("UAM", "UAM", "가", "a"))}{index:04d}', 'flight_id': rng.choice((f'F{index}', f'F{index}', f'F{index % 2}', None, '')),
           'phase': rng.choice(('cruise', 'hold', 'landing', '주기', None)), 'latitude_deg': clip(lat + rng.gauss(0, spread or 1e-9), 90),
           'longitude_deg': clip(lon + rng.gauss(0, spread or 1e-9), 180), 'altitude_m': rng.choice((300., 300, rng.uniform(0, 600), -3.5)),
           'airborne': rng.choice((True, True, True, False, None, 1, 0, '')), 'hold_seconds': rng.choice((0, 0., 4, 3.5, None))}
    if spread == 0.:
        row.update(latitude_deg=lat, longitude_deg=lon)
    for name in ('flight_id', 'phase', 'airborne', 'hold_seconds'):
        if rng.random() < .05:
            del row[name]
    return row


def clip(value, limit):
    return max(-limit, min(limit, value))


def move(rng, row):
    if rng.random() < .6:
        row['latitude_deg'] = clip(row['latitude_deg'] + rng.choice((0., 1e-7, 1e-4, -1e-4, rng.gauss(0, 1e-3))), 90)
        row['longitude_deg'] = clip(row['longitude_deg'] + rng.choice((0., 1e-7, 1e-4, -1e-4, rng.gauss(0, 1e-3))), 180)
    if rng.random() < .4:
        row['altitude_m'] += rng.choice((0., 1, -1, .5, rng.uniform(-20, 20)))
    if rng.random() < .1:
        row['phase'] = rng.choice(('cruise', 'hold', 'landing', '주기', None))
    if rng.random() < .1:
        row['airborne'] = rng.choice((True, False))
    if rng.random() < .1:
        row['flight_id'] = rng.choice(('F0', 'F1', 'F7', None, ''))
    if rng.random() < .3:
        row['hold_seconds'] = rng.choice((0, 0., 5, 5., rng.uniform(0, 100), None, -1., -1, math.nan, math.inf, '7'))


def broken(rng, row):
    """A state without a place or a name: skipped and counted."""
    row, name = dict(row), rng.choice(('latitude_deg', 'longitude_deg', 'altitude_m'))
    kind = rng.randrange(7)
    if kind == 0:
        del row[name]
    elif kind == 1:
        row[name] = rng.choice((None, 'x', [], math.nan, math.inf, -math.inf))
    elif kind == 2:
        row.update(latitude_deg=rng.choice((90.0001, -91, 1e9)))
    elif kind == 3:
        row.update(longitude_deg=rng.choice((180.0001, -181, 1e9)))
    elif kind == 4:
        row.update(aircraft_id=rng.choice((None, '')))
    elif kind == 5:
        del row['aircraft_id']
    else:
        row.update(latitude_deg=rng.choice((90, -90., 90.)), longitude_deg=rng.choice((180, -180.)))  # the last ones that are there
    return row


def event(rng, moment):
    row = {'kind': rng.choice(('touchdown', 'touchdown', 'touchdown', 'takeoff', None)), 'flight_id': rng.choice(('F0', 'F1', 'F9', '', None)),
           'aircraft_id': rng.choice(('UAM0000', 'UAM0001', None)), 'hold_s': rng.choice((0, 0., 17, 17.25, None, math.nan, -3, rng.uniform(0, 200))),
           'time_s': rng.choice((moment, moment, None))}
    for name in tuple(row):
        if rng.random() < .05:
            del row[name]
    return row


def run(case):
    from pathlib import Path
    import tempfile
    import threading
    import time
    from data.simulation.proximity_records import ProximityRecords
    scenario_id, policy, steps = case
    answers = []

    def tried(call, *arguments):
        try:
            answers.append(call(*arguments))
        except (OSError, ValueError) as error:
            answers.append((type(error).__name__, str(error)))

    with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as folder:
        records = ProximityRecords(Path(folder), scenario_id, policy, virtual_date='2026-12-24', series_id=scenario_id)
        path, native_write = records.directory / 'proximity.json', records._write_checkpoint
        answers.append(records.directory.relative_to(folder).parts[:2])
        try:
            for name, *arguments in steps:
                if name in ('observe', 'event'):
                    getattr(records, name)(*arguments)
                elif name == 'flush':
                    tried(records.flush)
                    answers.append((path.read_text(encoding='utf-8') if path.exists() else None, picture(records)))
                elif name == 'checkpoint':
                    # What is written meanwhile is what was seen up to then, on a thread of its own.
                    begun, seen = threading.Event(), []

                    def look(content):
                        seen.append(({name: content[name] for name in CONTENT}, threading.current_thread() is threading.main_thread()))
                        native_write(content)
                        seen.append(path.read_text(encoding='utf-8'))
                        begun.set()
                    records._write_checkpoint, records._last_flush = look, -math.inf
                    samples = records.samples
                    records.observe(*arguments)
                    if records.samples > samples:
                        assert begun.wait(20)
                    tried(records.flush)
                    records._write_checkpoint = native_write
                    answers.append(seen)
                elif name == 'later':
                    # The checkpoint has ended when the next sample comes, and that one says how it went.
                    failing, moment, after, states = arguments
                    ended = threading.Event()

                    def write(content):
                        try:
                            if failing:
                                raise OSError(f"disk full at {content['samples']}")
                            native_write(content)
                        finally:
                            ended.set()
                    records._write_checkpoint, records._last_flush = write, -math.inf
                    samples = records.samples
                    records.observe(moment, states)
                    if records.samples > samples:
                        assert ended.wait(20)
                        time.sleep(.05)
                    records._write_checkpoint, records._last_flush = native_write, math.inf  # and no other one begins by itself
                    tried(records.observe, after, states)
                    answers.append((path.read_text(encoding='utf-8') if path.exists() else None, picture(records)))
                elif name == 'fail':
                    def refuse(content):
                        raise OSError(f"disk full at {content['samples']}")
                    records._write_checkpoint = refuse
                    tried(records.flush)
                    records._write_checkpoint = native_write
                    records.observe(*arguments)
                elif name == 'closed':
                    tried(records.close)
                    records.observe(*arguments)
                    records.event({'kind': 'touchdown', 'flight_id': 'late', 'hold_s': 1, 'time_s': 2})
                    answers.append(picture(records))
            answers.append(picture(records))
            tried(records.close)
            answers.append(path.read_text(encoding='utf-8') if path.exists() else None)
            answers.append([name.name for name in sorted(records.directory.iterdir())])
        finally:
            records.logger._stream.close()
    return answers


def picture(records):
    return copy.deepcopy((records.pairs, records.waits, records.samples, records.invalid_states, records.last_time, records.max_gap))
