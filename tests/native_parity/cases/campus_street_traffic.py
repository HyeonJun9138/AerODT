"""engine/simulation/campus_street_traffic.py: the lanes of the campus and everybody who moves on and over them."""
import functools
import hashlib
import json
import math

COURSES = ('campus_landing_route', 'campus_landing', 'campus_arts', 'campus_street_users', 'campus_library', 'campus_library_corner',
           'campus_round_trip', 'campus_lakeside', 'campus_loop')
# How drone.py and the capture tools open the traffic of a course: (course, aircraft, options).
OPENED = (*((course, None, {}) for course in COURSES),
          ('campus_loop', False, {}), ('campus_loop', False, dict(crossings=True)), ('campus_loop', None, dict(crossings=True)),
          *(('campus_lakeside', True, dict(options, lakeside=True)) for options in
            (dict(crossings=True), dict(crossings=False), dict(crossings=True, parking_pass=True), dict(parking_pass=True))),
          ('campus_lakeside', None, dict(landing_route=True)), ('campus_lakeside', None, dict(crossings=True, landing_route=True, lakeside=True)),
          ('campus_landing_route', None, dict(landing_route=True)), ('campus_library', None, dict(crossings=True, lakeside=True)))
AREAS = (dict(north_m=0., east_m=0.), dict(north_m=12, east_m=-7), dict(north_m=-31.4, east_m=88.25, radius_m=9.))
STAGED = ('way/367251080', 'way/367553840')


def cases(rng, count):
    yield 'constants',
    for opened in OPENED:
        yield 'roster', opened
        yield 'sample', opened, [0, 1, 25, 30, 35, 73, 0., .04, 2.5, 5., 5.04, 7., 9., 9.04, 20., 60., 600., 1e5, -3.]
    yield from edges(rng)
    choices = ((sample, 5), (follow, 1), (landing, 3), (landing_route, 1), (corners, 4), (ends, 4), (circuit, 5), (air, 4), (made, 3), (hold, 4))
    while True:
        yield rng.choices([make for make, _ in choices], [weight for _, weight in choices])[0](rng)


def edges(rng):
    square = [(0., 0.), (20., 0.), (20., 20.)]
    for points in ([], (), [(1., 2.)], [(0., 0.), (20., 0.)], square, tuple(square), [(0, 0), (20, 0), (20, 20)], [(0., 0.), (20., 0.), (40., 5.)],
                   [(0., 0.), (20., 0.), (0., 0.)], [(0., 0.), (0., 0.), (0., 0.)], [(0., 0.), (10., 0.), (20., 10.)]):  # the last bend is `sharp` itself
        yield 'corners', (points,)
        yield 'corners', (points, 0.)
        yield 'corners', (points, math.pi/2, 2.)
        yield 'ends', (points, 16.)
        yield 'ends', (points, 0.)
        yield 'circuit', points, (0., 0.), 1.5, None, [], [0., 5.]
        yield 'circuit', points, (0., 0.), 1.5, 8., [], [0., 5.]
    for metres in (30., 33.9, 34., 34.0000001, 40., 100.):
        yield 'ends', ([(0., 0.), (metres, 0.)], 16.)
        yield 'ends', ([(0., 0.), (15.5, 0.), (metres, 0.)], 16.)
        yield 'ends', ([(0., 0.), (15., 0.), (metres, 0.)], 16.)
        yield 'ends', ([(0., 0.), (16., 0.), (16., 0.), (metres, 0.)], 16.)
    for area in AREAS:
        yield 'route', area, [(None, None, time_s) for time_s in (0., 7., 21.5, 48., 90.)]
    indexes = [(index, returning) for index in range(-20, 24) for returning in (False, True)]
    yield 'circuit', square, (3., -4.), 2.4, None, indexes, [0, 0., -0., 1e-300, -1e-20, 1e9, math.nan, math.inf]
    yield 'circuit', square, (3., -4.), 0., None, indexes, [0., 1., 20., -1e-20]
    yield 'circuit', [(1., 1.)], (0., 0.), 0., None, [], [0., 1.]  # no length at all
    yield 'circuit', [(1., 1.)], (0., 0.), 2., 5., [], [0., 1.]
    loop = [(0., 0.), (50., 0.), (50., 40.), (0., 40.), (0., 0.)]
    along = [0., 50., 90., 140., 180.]
    for points, chainage in ((loop, along), (tuple(loop), tuple(along)), (loop[:-1], along[:-1]), (loop, [0.]*5), (loop, [0., 1., 2., 3., -1.]),
                             ([], []), ((), ()), ([(0., 0.), (9., 0.), (0., 0.)], [0., 9., 18.]), ([(0., 0.), (.4, 0.), (0., 0.)], [0., .4, .8]),
                             ([(0., 0.), (0., 0.)], [0., 5.])):
        for options in ({}, dict(lakeside=True), dict(profiles=((3., 1., 9., .5),)), dict(profiles=()), dict(profiles=((3, -2, 9, 0),), lakeside=True)):
            yield 'air', points, chainage, options, [0., 1, 74./3.7, 6.571428571428571, 20.000000000000004, 1e6, -5.]
    for area in (*AREAS, {}, dict(north_m=1.), dict(east_m=1.)):
        yield 'landing', area, [(None, None), (1.5, None), (23., 0.), (23.0000001, 5.74), (0., 5.740001), (5.5, None), (12, 3), (-1., -1.), (math.nan, None),
                                (3.,), (None,), (12., 3., 9.)]
    for kind in ('road', 'avenue', 'walk', 'steps', 'plaza', ''):
        for metres in (44.9999, 45., 59.9, 79.9, 80., 85., 121., 169.5, 171., 189.5, 190., 260., 700.):
            for crossings in (False, True):
                yield 'made', dict(paths=[way(kind, [(0., 0.), (metres, 0.)], 367251080+int(metres))]), (0., 0.), dict(crossings=crossings), [0., 11.3]
    whole = way('road', [(0., 0.), (60., 0.), (60., 60.), (120., 60.), (120., 90.), (160., 95.)], 367251080)
    # Its length is not sqrt(n*n+e*e) in the last bit.
    yield 'made', dict(paths=[way('road', [(0., 0.), (60.1, 56.3)], 7)]), (0., 0.), {}, [3.]
    for name in STAGED:  # a crossing staged on a pavement: its own walkers stay
        yield 'made', dict(paths=[dict(whole, kind='walk', osm=name)]), (0., 0.), dict(crossings=True), [3., 35.]
    for lacks in ('kind', 'points', 'osm', 'width_m', None):
        for options in ({}, dict(crossings=True), dict(lakeside=True), dict(landing_route=True)):
            for name in (whole['osm'], 'way/367251088', 'way/367553840'):
                broken = {key: value for key, value in dict(whole, osm=name).items() if key != lacks}
                yield 'made', dict(paths=[broken]), (0., 0.), options, [3.]
    for name in ('vworld/library_forecourt', '12', 'way/', 'way/-5', 'way/7x', 'way/12/34'):
        for options in ({}, dict(crossings=True)):
            yield 'made', dict(paths=[dict(whole, osm=name)]), (0., 0.), options, [3.]
    for wrong in (math.nan, math.inf):  # a point that is no place
        lost = way('road', [(0., 0.), (60., wrong), (60., 60.), (9., 70.)], 367251080)
        for options in ({}, dict(crossings=True), dict(landing_route=True)):
            yield 'made', dict(paths=[lost]), (0., 0.), options, [3.]
        yield 'circuit', lost['points'], (0., 0.), 2.4, None, [(0, False), (2, True)], [0., 5.]
        yield 'circuit', lost['points'], (0., 0.), 2.4, 8., [(0, False), (2, True)], [0., 5.]
        yield 'air', [*lost['points'], [0., 0.]], [0., 1., 2., 3., 4.], {}, [0., 1., 2.]
    for lacks in ('width_m', 'osm'):  # a way too short for anybody may lack them
        short = {key: value for key, value in way('road', [(0., 0.), (9., 0.)], 5).items() if key != lacks}
        yield 'made', dict(paths=[short, whole]), (0., 0.), {}, [3.]
    for site in ({}, dict(paths=[])):
        for options in ({}, dict(crossings=True), dict(lakeside=True), dict(landing_route=True)):
            yield 'made', site, (0., 0.), options, [3.]
    shore = dict(whole, osm='way/367251088')
    shuttle = dict(points=[[94., -322.], [52., -338.]], lane_offset_m=5.7, speed_mps=3.7, initial_time_s=15.)
    for lacks in ('points', 'lane_offset_m', 'speed_mps', 'initial_time_s', None):
        given = {key: value for key, value in shuttle.items() if key != lacks}
        yield 'made', dict(paths=[shore], parking_shuttle=given), (60., 4.), dict(lakeside=True, parking_pass=True), [0., 3., 25.]
    for width in (2.935, 2.999, 1.009, 5.2, 7.988):  # at the narrow ones the order of an addition shows in the last bit
        yield 'made', dict(paths=[dict(shore, width_m=width)]), (60., 4.), dict(lakeside=True), [3.]
        # The landing route passes the launch point here too, and yet nobody waits there.
        yield 'made', dict(paths=[dict(whole, width_m=width)]), (60., 4.), dict(landing_route=True), [3., 40.]
    yield 'made', dict(paths=[shore]), (60., 4.), dict(lakeside=True, parking_pass=True), [3.]
    yield 'made', dict(paths=[whole], parking_shuttle=shuttle), (60., 4.), dict(parking_pass=True), [3.]  # no shuttle without the lake
    # The launch point at the limits of what counts: 2.5 m from the nearer lane, 4 m from the other one, between two steps of the search,
    # and where the circuit closes.
    wide, narrow = 28.57142857142857, 5.357142857142857  # their lanes are exactly 8 m and 1.5 m from the middle
    step = 97.25-math.hypot(16, 6.5)  # where a step of the search falls on the narrow road, whose lane opens to 8 m at its ends
    for width, launch in ((wide, (80., 10.5)), (wide, (80., 10.501)), (wide, (80., 10.6)), (wide, (80.125, 8.5)), (wide, (60.125, 8.)), (wide, (100.125, 9.)),
                          (wide, (60.125, -6.)), (narrow, (step, -2.5)), (narrow, (step, 2.5)), (narrow, (step, -2.501)), (narrow, (step, -2.2)),
                          (narrow, (0., 8.)), (narrow, (.1, 7.8)), (narrow, (-.2, 8.)), (narrow, (160., -8.)), (7.2, (70., 2.)), (8.5, (70., -2.4))):
        for busy in (False, True):
            yield 'made', dict(paths=[way('road', [*[(0., 0.)]*3, (160., 0.)], 367251088, width)]), launch, dict(lakeside=True, crossings=busy), [3.]
    lift = dict(time_s=6., north_m=.1, east_m=-.1, altitude_m=0.)
    for state in (lift, dict(lift, altitude_m=4.), dict(lift, altitude_m=3.9999), dict(lift, north_m=4., east_m=0.), dict(lift, time_s=6),
                  dict(lift, time_s=1.), dict(lift, altitude_m=9.), {},
                  *(dict(lift, north_m=n, east_m=e) for n, e in ((3., 3.), (2.6, 0.), (0., -2.6), (-3., 2.6), (3.9985, 0.), (0., 4.), (0., -3.99)))):
        yield 'follow', ('campus_lakeside', None, dict(lakeside=True)), [('follow', state), ('sample', 6.), ('clock', 7.), ('sample', 40.)]
        yield 'follow', ('campus_loop', None, {}), [('follow', state), ('sample', 6.), ('clock', 7.)]


def seconds(rng):
    return rng.choice((rng.randrange(15000)*.04, rng.randrange(15000)*.04, rng.uniform(0, 600), rng.uniform(0, 12), float(rng.randrange(600)),
                       rng.randrange(600), 5.+rng.gauss(0, 1e-9), 9.+rng.gauss(0, 1e-9), -rng.uniform(0, 5)))


def sample(rng):
    return 'sample', rng.choice(OPENED), [seconds(rng) for _ in range(4)]


def follow(rng):
    """A flight that lifts off late, and what the column does meanwhile."""
    opened, now, steps = rng.choice([entry for entry in OPENED if entry[2].get('lakeside')]), rng.uniform(0, 9), []
    for _ in range(rng.randrange(2, 7)):
        now += rng.choice((.04, rng.uniform(0, 3)))
        state = dict(time_s=now, north_m=rng.gauss(0, 2.4), east_m=rng.gauss(0, 2.4), altitude_m=rng.choice((0., 0., rng.uniform(0, 6), 4.)))
        steps += [('follow', state), ('sample', now), ('clock', now+rng.uniform(-1, 9))]
    return 'follow', opened, steps


def landing(rng):
    clock = lambda: rng.choice((None, rng.uniform(-1, 27), rng.uniform(-1, 27), rng.choice((0., 1.5, 5.74, 23., 5.5, 7.8, 14.5, 18.6, 25)), rng.randrange(27)))
    area = dict(north_m=rng.uniform(-90, 90), east_m=rng.uniform(-90, 90), radius_m=14.)
    return 'landing', rng.choice((area, area, *AREAS)), [(clock(), clock(), 9.)[:rng.choice((1, 2, 2, 3))] for _ in range(12)]


def landing_route(rng):
    clock = lambda: rng.choice((None, rng.uniform(-1, 27), rng.choice((1.5, 17., 3.5, .5, 13.5, 2., 10., 14., 8.25, 15.5))))
    return 'route', rng.choice(AREAS), [(clock(), clock(), seconds(rng))[:rng.choice((1, 2, 3, 3, 3, 3))] for _ in range(4)]


def line(rng, container=list):
    # Near the origin the last bit of a length shows in the point that comes out.
    start = rng.choice(((rng.uniform(-300, 300), rng.uniform(-300, 300)), (0., 0.)))
    points, bearing = [start], rng.uniform(-math.pi, math.pi)
    for _ in range(rng.choice((0, 1, 1, 2, 3, 5, 9, 15))):
        metres = rng.choice((rng.uniform(4, 90), rng.uniform(4, 90), rng.uniform(.05, 4), 0.))
        points.append((points[-1][0]+metres*math.cos(bearing), points[-1][1]+metres*math.sin(bearing)))
        bearing += rng.choice((rng.gauss(0, .3), rng.gauss(0, .3), rng.uniform(-2.8, 2.8), math.pi, math.pi/4, 0.))
    return container(points)


def corners(rng):
    points = line(rng, rng.choice((list, tuple)))
    if len(points) > 2 and rng.random() < .4:  # the limit is the bend of one of its corners itself: it stays, one bit more and it is cut
        at = rng.randrange(len(points)-2)
        a, p, b = points[at:at+3]
        bend = (math.atan2(b[1]-p[1], b[0]-p[0])-math.atan2(p[1]-a[1], p[0]-a[0])+math.pi) % (2*math.pi)-math.pi
        return 'corners', (points, abs(bend), rng.uniform(0, 30))
    return 'corners', (points, *rng.choice(((), (), (rng.uniform(0, 3),), (rng.uniform(0, 3), rng.uniform(0, 30)))))


def ends(rng):
    return 'ends', (line(rng, rng.choice((list, tuple))), rng.choice((16., rng.uniform(0, 60), 8)))


def circuit(rng):
    lane = rng.choice((rng.uniform(.3, 9), rng.uniform(.3, 9), -rng.uniform(.3, 4), 0.))
    indexes = [(rng.randrange(-60, 60), rng.random() < .5) for _ in range(6)]
    probes = [rng.choice((rng.uniform(-900, 900), ('vertex', rng.randrange(60), rng.choice((0., 0., 1e-12, -1e-12))), rng.uniform(0, 50))) for _ in range(12)]
    return 'circuit', line(rng), rng.choice(((0., 0.), (12.5, -80.25))), lane, rng.choice((None, 4.2, 8., rng.uniform(1, 12))), indexes, probes


def air(rng):
    options = rng.choice(({}, dict(lakeside=True), dict(profiles=tuple((rng.uniform(-90, 600), rng.uniform(-6, 6), rng.uniform(3, 40), rng.gauss(0, 2))
                                                                       for _ in range(rng.randrange(1, 5))))))
    times = [seconds(rng) for _ in range(6)]
    if rng.random() < .5:
        return 'air', rng.choice(('campus_loop', 'campus_lakeside', 'campus_library', 'campus_round_trip')), None, options, times
    points = line(rng)
    points = tuple(points+[points[0]])
    chainage = [0.]
    for a, b in zip(points, points[1:]):
        chainage.append(chainage[-1]+math.dist(a, b))
    return 'air', points, tuple(chainage), options, times


def way(kind, points, number, width=5.2):
    return dict(kind=kind, width_m=width, osm=f'way/{number}', points=[list(point) for point in points])


def made(rng):
    """A map of a few ways that nobody drew."""
    ways = []
    for number in range(rng.choice((1, 2, 3, 14))):
        kind = rng.choice(('road', 'road', 'avenue', 'walk', 'walk', 'steps'))
        points = line(rng) if rng.random() < .7 else [(0., 0.), (rng.uniform(40, 420), 0.)]
        ways.append(way(kind, points, rng.randrange(10**9), rng.choice((5.2, 2.2, 12., rng.uniform(1, 14)))))
    options = rng.choice(({}, {}, dict(crossings=True), dict(lakeside=True), dict(landing_route=True), dict(crossings=True, lakeside=True)))
    if options.get('lakeside'):
        rng.choice(ways)['osm'] = 'way/367251088'
    elif options.get('landing_route'):
        rng.choice(ways)['osm'] = STAGED[0]
    elif options and rng.random() < .6:
        rng.choice(ways)['osm'] = rng.choice(STAGED)
    launch = ways[-1]['points'][len(ways[-1]['points'])//2]
    if options.get('lakeside') or options.get('landing_route'):  # the flight begins on the road's lane, near it or somewhere else
        road = next(item for item in ways if item['osm'] == ('way/367251088' if options.get('lakeside') else STAGED[0]))['points']
        launch = [value+rng.choice((0., .5, 2., 9.)) for value in road[min(len(road)-1, rng.choice((2, 3, 5)))]]
    return 'made', dict(paths=ways), rng.choice((tuple, list))(launch), options, [seconds(rng) for _ in range(3)]


def hold(rng):
    """A road by the lake that passes the launch point: on one of its lanes, beside it, or at an end, where they open into their turns."""
    width, bearing, points = rng.choice((5.2, 5.2, rng.uniform(2, 13))), rng.uniform(-math.pi, math.pi), [(0., 0.)]*3
    for _ in range(rng.choice((1, 2, 3))):
        metres = rng.uniform(40, 120)
        points.append((points[-1][0]+metres*math.cos(bearing), points[-1][1]+metres*math.sin(bearing)))
        bearing += rng.gauss(0, .3)
    at, share = rng.randrange(2, len(points)-1), rng.choice((0., rng.random(), rng.random()))
    (n, e), (to_n, to_e) = points[at:at+2]
    bearing = math.atan2(to_e-e, to_n-n)
    side = rng.choice((-1, 1))*(width*.28 if share else 8.)+rng.gauss(0, 1.3)
    launch = (n+share*(to_n-n)-side*math.sin(bearing), e+share*(to_e-e)+side*math.cos(bearing))
    return 'made', dict(paths=[way('road', points, 367251088, width)]), launch, dict(lakeside=True, crossings=rng.random() < .4), [seconds(rng)]


@functools.lru_cache(None)
def campus():
    from pathlib import Path
    from solutions.aam.flight_simulation.mission.campus_observation import campus_courses
    return campus_courses(Path('data/simulation/drone'))


def opened(module, entry):
    course, lakeside, options = entry
    site, courses = campus()
    course = courses[course]
    aircraft = None if lakeside is None else module.CampusAirTraffic(course.points, course.chainage, lakeside=lakeside)
    return module.CampusStreetTraffic(site, course.launch_ne_m, aircraft, **options)


# The traffic of a course is opened once for all the cases that only ask it for rows (once for every module: mutate.py tries many).
@functools.lru_cache(len(OPENED)+len(AREAS))
def standing(module, text):
    return opened(module, json.loads(text))


# The landing route from the launch point of its course and from two others: the circuit over the lake is counted from there.
@functools.lru_cache(len(AREAS))
def standing_route(module, index):
    site, courses = campus()
    launch = (courses['campus_landing_route'].launch_ne_m, (0., 0.), (12.5, -80.25))[index]
    return module.CampusLandingRouteTraffic(AREAS[index], site, launch)


def run(case):
    from engine.simulation import campus_street_traffic as module
    name, *given = case
    if name == 'constants':
        traffic = module.CampusStreetTraffic
        return (traffic.HOLD_S, traffic.RAMP_S, traffic.CLEAR_M, traffic.HALF_LENGTH_M, traffic.HALF_WIDTH_M, traffic.SWING_M,
                module.StreetCircuit.OPENING_M, issubclass(module.CampusLandingRouteTraffic, module.CampusLandingTraffic))
    if name in ('corners', 'ends'):
        arguments = given[0]
        return (module.cut_corners if name == 'corners' else module.mark_ends)(*arguments)
    if name == 'circuit':
        points, launch, lane, turn, indexes, probes = given
        path = module.StreetCircuit({'points': points}, launch, lane, turn_lane=turn)
        places = [path.chainage[probe[1] % len(path.chainage)]+probe[2] if isinstance(probe, tuple) else probe for probe in probes]
        return (path.points, path.chainage, path.vertices, [kept(lambda: path.at_vertex(*index)) for index in indexes],
                [kept(lambda: path.pose(place)) for place in places])
    if name == 'air':
        points, chainage, options, times = given
        if chainage is None:
            course = campus()[1][points]
            points, chainage = course.points, course.chainage
        traffic = module.CampusAirTraffic(points, chainage, **options)
        return [kept(lambda: traffic.sample(time_s)) for time_s in times]
    if name == 'landing':
        traffic = module.CampusLandingTraffic(given[0])
        return traffic.north, traffic.east, [traffic.sample(clocks[0], **later(clocks)) for clocks in given[1]]
    if name == 'route':
        traffic = standing_route(module, AREAS.index(given[0]))
        return [short(traffic.sample(clocks[0], **later(clocks))) for clocks in given[1]]
    if name == 'roster':
        return roster(opened(module, given[0]))
    if name == 'sample':
        traffic = standing(module, json.dumps(given[0]))
        return [kept(lambda: short(traffic.sample(time_s))) for time_s in given[1]]
    if name == 'follow':
        traffic, answers = opened(module, given[0]), []
        for what, value in given[1]:
            answers.append(kept(lambda: dict(follow=traffic.follow, clock=traffic.column_time,
                                             sample=lambda t: short(traffic.sample(t)))[what](value)))
            answers.append(traffic.release_s)
        return answers
    site, launch, options, times = given
    traffic = module.CampusStreetTraffic(site, launch, **options)
    return roster(traffic), [kept(lambda: short(traffic.sample(time_s))) for time_s in times]


def later(clocks):
    """The clocks after the landing's own; the ones left out keep their defaults."""
    return dict(zip(('departure_s', 'time_s'), clocks[1:]))


def kept(call):
    """An answer or an error, so that one refused question does not hide the ones after it."""
    try:
        return call()
    except (ArithmeticError, LookupError, ValueError) as error:
        return type(error).__name__, str(error)


def short(rows):
    """Some of the rows as they are and a hash of all of them: the order, the keys, the types and every bit."""
    return len(rows), rows[::max(1, len(rows)//5)], hashlib.sha256(repr(rows).encode()).hexdigest()


def roster(traffic):
    """Who is on the way, on which lane and with which motion: shared ones have the same number."""
    lanes, motions = [], []

    def number(items, item):
        found = next((at for at, known in enumerate(items) if known is item), None)
        if found is None:
            items.append(item)
        return len(items)-1 if found is None else found

    travellers = [(key, kind, number(lanes, path), speed, offset) for key, kind, path, speed, offset in traffic.travellers]
    moving = {key: (number(motions, model), clock, gap) for key, (model, clock, gap) in traffic.motion.items()}
    return (hashlib.sha256(repr((travellers, moving)).encode()).hexdigest(), len(travellers), travellers[:4], travellers[-4:],
            list(moving.items())[:4], sorted(traffic.held), traffic.release_s,
            [(lane.vertices, lane.chainage[-1]) for lane in lanes], [(model.stop, model.times[-1]) for model in motions])
