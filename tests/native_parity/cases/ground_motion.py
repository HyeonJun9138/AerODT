"""models/ground_motion.py: taxi path smoothing, its speed profile, and the walk along it."""
import hashlib
import json
import math

LATITUDE_M = 111194.92664455874


def cases(rng, count):
    # python tests/native_parity/real_day.py --from-s 900 --call models.ground_motion:advance ... (every function of the module)
    yield from captured()
    yield from edges()
    while True:
        yield rng.choice((prepared, prepared, journey, pushback, pushback, taxi_step, taxi_step, taxi_step, progress, progress,
                          heading, heading, heading, mark_time, mark_time, alignment, alignment, turn))(rng)


def edges():
    yield 'constants', (), {}
    here, straight = (37, 127), [(37, 127), (37.0003, 127)]
    for points in ([], [here], [here, here], [(37.5, 127.), (37.5, 127.0000000001)]):
        for speed, hold in ((4, 8), (0, 8.), (-1., 0)):
            yield 'prepare', (points, speed, hold), {}
        yield 'prepare_pushback', (points, 180., 4., 8.), {}
    yield 'prepare', (straight, 0, 8), {}
    yield 'prepare', (straight, 4, 8), {}
    yield 'prepare', (((37, 127), (37.0003, 127.), (37.0003, 127.0004)), 4, 0), {}  # a tuple of points
    for metres in (.002, .1, 1., 1.9999, 2., 10.):  # one, two or many steps
        yield 'prepare', ([(37, 127), (37+metres/LATITUDE_M, 127)], 4, 8), {}
    # Forward and straight back again: stopped at the turn; too short for two different speeds (an error); a corner of a millimetre.
    yield 'prepare', ([(37, 127), (37.0003, 127), (37., 127.)], 4, 8), {}
    yield 'prepare', ([(37, 127), (37.00001, 127), (37., 127.)], 4, 8), {}
    yield 'prepare', ([(37, 127), (37+.0011/LATITUDE_M, 127), (37+.0011/LATITUDE_M, 127+.0011/88800)], 4, 8), {}
    ring = [(37.+.0002*math.cos(step/6), 127.+.0002*math.sin(step/6)) for step in range(20)]
    yield 'prepare', (ring, 6., 8.), {}
    stand = [(37, 127), (37.0003, 127.), (37.0003, 127.0004)]
    for speed, side in ((4., 1), (0., 1), (4., -1)):  # nobody can leave without a speed
        yield 'prepare_pushback', (stand, 180., speed, 8.), {'side': side}
    yield 'prepare_pushback', (stand[:2], 180., 4., 8.), {}
    yield 'prepare_pushback', ([stand[0], (37.000002, 127.000002), *stand[1:]], 180., 4., 8.), {}  # 30 cm away is no direction yet
    row = dict(times_s=[4., 10., 12.], distances_m=[0., 8., 9.], speeds_mps=[0., 2., 0.], headings_deg=[350., 10., 20.])
    for name, arguments in (('at', (3.,)), ('time_at_distance', (1.,)), ('advance', (0., 0., 9., 4., .2))):
        yield name, ({}, *arguments), {}
        yield name, (dict(times_s=[], distances_m=[], speeds_mps=[]), *arguments), {}
        yield name, ({key: value for key, value in row.items() if key != 'speeds_mps'}, *arguments), {}
        yield name, (row, 'x', *arguments[1:]), {}
        for key in row:  # lists that do not fit together
            for kept in (0, 1, 2):
                yield name, (dict(row, **{key: row[key][:kept]}), *arguments), {}
                yield name, (dict(row, **{key: row[key][:kept]}), 11., *arguments[1:]), {}
    yield 'at', (dict(row, distances_m=[0., 0., 0.]), 5.), {}
    yield 'at', (dict(row, speeds_mps=[1., 2., 0.]), 4.), {}  # moving before it starts: the first moment is still a standing one
    late = dict(row, distances_m=[1., 8., 9.])  # a path that does not begin at zero
    yield 'time_at_distance', (late, 0.), {}
    yield 'advance', (late, 0., 0., 9., 4., .2), {}
    yield 'time_at_distance', (row, math.nan), {}
    yield 'time_at_distance', (dict(row, speeds_mps=[1., 2., 0.]), -1.), {}
    for fraction in (-.25, 1.25, math.nan):
        yield 'heading_at', (row, fraction, 0.), {}
    yield 'heading_at', (late, 0., 0.), {}
    for fraction in (0., .5, 1.):
        yield 'heading_at', (dict(row, headings_deg=[350., 10.]), fraction, 0.), {}
        for kept in (0, 1, 2):
            yield 'heading_at', (dict(row, distances_m=row['distances_m'][:kept]), fraction, 0.), {}
    yield 'heading_at', (dict(row, heading_alignment={'from_deg': 3., 'duration_s': 0., 'start_s': 2.}), .5, 0.), {}
    yield 'heading_at', ({}, .5, 0.), {}
    yield 'heading_at', (dict(row, headings_deg=[]), .5, 0.), {}
    yield 'heading_at', (dict(headings_deg=[1., 2., 3.]), .5, 0.), {}
    yield 'heading_at', (dict(row, distances_m=[0., 0., 9.]), 0., 0.), {}
    yield 'heading_at', (dict(row, distances_m=[0., 9., 9.]), 1., 0.), {}  # no length to turn over: an error
    yield 'heading_at', (dict(row, heading_alignment={}), .5, 0.), {}
    yield 'heading_at', (dict(row, heading_alignment={'from_deg': 3.}), .5, 0.), {}
    yield 'align_start', ({'duration_s': 13., 'ground_motion': dict(row)}, math.nan), {}
    yield 'align_start', ({'duration_s': 13., 'ground_motion': dict(row)}, 10.), {'start_s': 5.}
    yield 'align_start', ({'duration_s': 3.}, 10.), {}
    yield 'align_start', ({'duration_s': 3., 'ground_motion': None}, 10.), {}
    yield 'align_start', ({'duration_s': 3., 'ground_motion': dict(row, headings_deg=[])}, 10.), {}
    yield 'align_start', ({'duration_s': 3., 'ground_motion': {'times_s': [1.]}}, 10.), {}
    flat = dict(distances_m=[0., 100.], speeds_mps=[4., 4.])
    for values in ((0., 0., 100., 4., -.1), (0., -1., 100., 4., .1), (math.nan, 0., 100., 4., .1), (0., 0., math.inf, 4., .1),
                   (0, 0, 100, 4, 0), (99., 4., 100., 4., .1), (100., 0., 100., 4., .5), (99.9999999999, 0., 100., 4., .5),
                   (99.6, .5, 100., 4., .5), (99.6, .5, 100., 4., 5.), (0., 4., 100., 2., 1.), (100.0000005, 0., 100., 4., .1),
                   (10., 0., 9.99999999, 4., .1), (0., 0., 100., 0., 1.), (1e-9, 0., 0., 4., .1), (150., 0., 200., 4., .1),
                   (100., .0009, 100., 4., .001), (100., .00316, 100., 4., .001),  # still rolling at the stop; the envelope does not hold the last
                   (100.0000005, .001, 100., 4., .001), (99.99999995, 0., 100., 4., .01)):
        yield 'advance', (flat, *values), {}
    for speed in (.01, .02, .029, .031, .04, .05):  # the last step of braking: just enough room, or somewhat more
        for share in (1., 1.1, 1.5, 2.5):
            yield 'advance', (flat, 50., speed, 50.+speed*speed/1.2*share, 4., .05), {}
    for values, place, step in (((50., 0., 50., 4., 0.), 0, 1.), ((50., 0., 53., 4., 0.), 1, 9.), ((100., 0., 100., 4., .001), 1, .003),
                                ((99.9999999, 0., 100., 4., .001), 1, .003), ((20., 0., 23.7, 4., .1), 1, 9.)):
        yield 'refused_from', (flat, values, place, step), {}
    yield 'turn_delta', (0, 180), {}
    yield 'turn_delta', (180, 0), {}


def place(rng, container=None):
    latitude, longitude = 37.5+rng.gauss(0, .05), 127.+rng.gauss(0, .05)
    return (container or rng.choice((tuple, tuple, list)))((latitude, longitude))


def stepped(point, north_m, east_m, container=tuple):
    return container((point[0]+north_m/LATITUDE_M, point[1]+east_m/(LATITUDE_M*math.cos(math.radians(point[0])))))


def taxiway(rng):
    """Waypoints of a deck: mostly right angles, sometimes nearly straight, doubled or turned back."""
    container = rng.choice((tuple, tuple, list))
    points, bearing = [place(rng, container)], rng.choice((0., 90., rng.uniform(0, 360)))
    for _ in range(rng.choice((1, 1, 2, 3, 4, 6))):
        metres = rng.choice((rng.uniform(5, 80), rng.uniform(5, 80), rng.uniform(.0005, 3.)))
        points.append(stepped(points[-1], metres*math.cos(math.radians(bearing)), metres*math.sin(math.radians(bearing)), container))
        if rng.random() < .05:
            points.append(container(points[-1]))
        bearing += rng.choice((90., -90., rng.uniform(-.4, .4), rng.uniform(-170, 170), 180. if rng.random() < .15 else 45.))
    return points


def prepared(rng):
    hold = rng.choice((8, 8., 0, 0., rng.uniform(0, 90)))
    return 'prepare', (taxiway(rng), rng.choice((4, 4., 1.54, 1.337554, .1, rng.uniform(.05, 9))), hold), {}


def pushback(rng):
    """Nose-in stands: a straight stem behind the parked aircraft, then a turn onto the taxiway."""
    container = rng.choice((tuple, tuple, list))
    bearing, stem = rng.uniform(0, 360), rng.choice((rng.uniform(5, 60), rng.uniform(9, 14)))
    north, east = math.cos(math.radians(bearing)), math.sin(math.radians(bearing))
    points = [place(rng, container)]
    marks = [stem*(step+1)/count for count in (rng.choice((1, 1, 2, 9)),) for step in range(count)]
    points += [stepped(points[0], mark*north, mark*east, container) for mark in marks]
    if rng.random() < .3:  # the stem goes on, up to 15 cm aside and 1 cm back still count as straight
        ahead, aside = stem+rng.choice((-rng.uniform(0, .02), rng.uniform(0, 9))), rng.uniform(-.2, .2)
        points.append(stepped(points[0], ahead*north-aside*east, ahead*east+aside*north, container))
    if rng.random() < .8:
        turned = math.radians(bearing+rng.choice((90, -90, rng.uniform(-179, 179))))
        points.append(stepped(points[-1], 30*math.cos(turned), 30*math.sin(turned), container))
        if rng.random() < .3:
            points.append(stepped(points[-1], *(rng.uniform(-40, 40) for _ in range(2)), container))
    heading = bearing+180+rng.choice((0., rng.uniform(-7.9, 7.9), rng.uniform(-12, 12), 8., -8.))
    named = {} if rng.random() < .2 else {'side': rng.choice((1, -1, 0, -2.5))}
    return 'prepare_pushback', (points, heading if rng.random() < .8 else heading % 360,
                                rng.choice((4., 4, 1.2, rng.uniform(.3, 7))), rng.choice((8, 8., 0., rng.uniform(0, 60)))), named


def profile(rng, *, repeated=False, words=()):
    """Rows like those of a prepared path."""
    marks, speeds = [0.], [0.]
    for _ in range(rng.randrange(2, 90)):
        marks.append(marks[-1]+(0. if repeated and rng.random() < .1 else rng.choice((rng.uniform(.002, .2), rng.uniform(.5, 2.), 2.))))
        speeds.append(rng.choice((0., rng.uniform(.3, 2.))) if rng.random() < .1 else rng.uniform(1., 4.))
    speeds[-1] = 0.
    times, headings = [rng.choice((4., 0., rng.uniform(0, 60)))], [rng.uniform(0, 360)]
    for index in range(1, len(marks)):
        total = speeds[index]+speeds[index-1]
        times.append(times[-1]+(2*(marks[index]-marks[index-1])/total if total else 1.))
        headings.append((headings[-1]+rng.choice((0., rng.uniform(-9, 9), rng.uniform(-180, 180) if rng.random() < .05 else 0.))) % 360)
    rows = dict(times_s=times, distances_m=marks, speeds_mps=speeds, headings_deg=headings)
    if 'alignment' in words and rng.random() < .6:
        rows['heading_alignment'] = {'from_deg': rng.choice((0., 180, rng.uniform(0, 360))), 'duration_s': rng.uniform(.1, 27)}
        if rng.random() < .4:
            rows['heading_alignment']['start_s'] = rng.choice((0, 5, rng.uniform(0, 60)))
    return rows


def taxi_step(rng):
    rows = profile(rng, repeated=True)
    if rng.random() < .3:
        rows = {key: rows[key] for key in ('distances_m', 'speeds_mps')}
    total = rows['distances_m'][-1]
    distance = rng.choice((0., rng.uniform(0, total), rng.choice(rows['distances_m'])))
    speed = rng.choice((0., 0, rng.uniform(0, 1.5), rng.uniform(0, 4)))
    needed = speed*speed/1.2
    stop = rng.choice((total, distance+needed, distance+needed+rng.uniform(0, 8), rng.uniform(0, total*1.2), distance,
                       distance+needed+rng.choice((1e-9, 1e-7, 1e-5, 1e-3, rng.uniform(0, .03), rng.uniform(0, .5)))))
    return 'advance', (rows, distance, speed, stop, rng.choice((4., 1.5, 0., rng.uniform(0, 5))),
                       rng.choice((.2, .2, .05, 1., .1, rng.uniform(0, 3)))), {}


def progress(rng):
    rows = profile(rng)
    times = rows['times_s']
    return 'at', (rows, rng.choice((rng.uniform(times[0], times[-1]), rng.choice(times), times[0]-1, times[-1]+1, 0, -3.))), {}


def heading(rng):
    rows = profile(rng, words=('alignment',))
    marks = rows['distances_m']
    fraction = rng.choice((0., 1., 0, 1, rng.random(), rng.uniform(-.5, 1.5), rng.choice(marks)/marks[-1]))
    aligned = rows.get('heading_alignment')
    begins = aligned.get('start_s', 0) if aligned else 0.
    ends = begins+aligned['duration_s'] if aligned else 30.
    turning = [*(rng.uniform(begins, ends) for _ in range(3)), ends-rng.random()]
    return 'heading_at', (rows, fraction, rng.choice((0., ends, rng.uniform(0, ends), rng.uniform(0, 90), -1., *turning))), {}


def mark_time(rng):
    rows = profile(rng)
    marks = rows['distances_m']
    just_before = math.nextafter(rng.choice(marks[1:]), 0.)
    return 'time_at_distance', (rows, rng.choice((rng.uniform(0, marks[-1]), rng.choice(marks), marks[-1]+1, -1., 0, just_before,
                                                  just_before-1e-7, marks[-1]-1e-7))), {}


def alignment(rng):
    rows = profile(rng)
    if rng.random() < .1:
        rows['heading_alignment'] = {'from_deg': 1., 'duration_s': 2., 'start_s': 3.}
    leg = {'stage': 'gate_in', 'ground_motion': rows, 'duration_s': rows['times_s'][-1]+rng.choice((4., rng.uniform(0, 9)))}
    named = {} if rng.random() < .4 else {'start_s': rng.choice((0, 0., rng.uniform(0, 90), rng.uniform(0, 90)))}
    return 'align_start', (leg, rng.choice((0., 180, rng.uniform(0, 360), rows['headings_deg'][0]))), named


def turn(rng):
    return 'turn_delta', (rng.choice((rng.uniform(-360, 720), rng.randrange(-360, 720))),
                          rng.choice((rng.uniform(-360, 720), rng.randrange(-360, 720)))), {}


def journey(rng):
    """One taxi from the stand to the pad as the engine runs it: every function on the same profile."""
    return 'journey', (taxiway(rng), rng.uniform(1., 5.), rng.choice((8, 0., 25.)), rng.uniform(0, 360),
                       rng.choice((None, rng.uniform(1, 40))), [rng.uniform(.05, .6) for _ in range(rng.randrange(1, 40))]), {}


def run(case):
    from models import ground_motion
    name, arguments, named = case
    if name == 'constants':
        return (ground_motion.ACCEL_MPS2, ground_motion.LATERAL_MPS2, ground_motion.CORNER_TRIM_M, ground_motion.YAW_RATE_DPS,
                ground_motion.TAXI_START_STOP_HOLD_S)
    if name == 'journey':
        return taxi(ground_motion, *arguments)
    if name == 'refused_from':
        return refused_from(ground_motion, *arguments)
    try:
        answer = getattr(ground_motion, name)(*arguments, **named)
    except TypeError:  # Python names the operator that failed, the C++ module the argument
        return 'TypeError'
    if name in ('prepare', 'align_start') and type(arguments[1]) is float:
        # It goes into plans that are hashed as text, where 4 is not 4.0.
        return answer, hashlib.sha256(json.dumps([answer, arguments]).encode()).hexdigest()
    return answer


def refused_from(ground_motion, rows, values, place, step):
    """The smallest value of one argument of `advance` that is refused, to the last bit, and the words of the refusal."""
    def refusal(value):
        try:
            ground_motion.advance(rows, *values[:place], value, *values[place+1:])
        except ValueError as error:
            return str(error)
        return ''
    low, high = values[place], values[place]+step
    first, last = refusal(low), refusal(high)
    while not first and last and low < (middle := (low+high)/2) < high:
        low, high = (low, middle) if refusal(middle) else (middle, high)
    return first, last, high, refusal(high)


def taxi(ground_motion, points, speed_limit, hold_s, parked_heading, stop_m, steps):
    path, profile, length, duration = ground_motion.prepare(points, speed_limit, hold_s)
    leg = {'ground_motion': profile, 'duration_s': duration}
    ground_motion.align_start(leg, parked_heading)
    seen = [path, length, duration, leg]
    if profile is None:
        return seen
    distance = speed = 0.
    stop = length if stop_m is None else min(stop_m, length)
    for seconds in steps:
        distance, speed = ground_motion.advance(profile, distance, speed, stop, speed_limit, seconds)
        clock = ground_motion.time_at_distance(profile, distance)
        seen.append((distance, speed, clock, ground_motion.at(profile, clock),
                     ground_motion.heading_at(profile, distance/length, clock)))
    return seen
