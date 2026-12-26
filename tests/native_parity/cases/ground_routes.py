"""models/ground_routes.py: where a disc following one taxi path touches another path or something standing beside it.

A case is a few paths and the questions asked about them, in order, so that an answer kept from an earlier question is
met as well. Whole ticks of a flown day come first when somebody recorded them (`captured/ground_routes_ticks.pickle.gz`,
a list of such cases), then single calls kept by
    real_day.py --call models.ground_routes:RouteGeometry.occupied_intervals models.ground_routes:RouteGeometry.point_at
"""
import math

EPS = 1e-10
# What 7, 14 and 14.25 m between two aircraft become between two routes.
CLEARANCES = 7.001, 14.001, 14.251


def cases(rng, count):
    yield from captured('ground_routes_ticks')
    yield from captured()
    yield from edges()
    while True:
        paths = [path(rng)]
        for _ in range(rng.randrange(1, 5)):
            paths.append(related(rng, rng.choice(paths)) if rng.random() < .6 else path(rng))
        yield 'paths', tuple(paths), tuple(question(rng, paths) for _ in range(rng.randrange(6, 20)))


def edges():
    """The boundaries and the errors, written out."""
    straight, crossing = ((0., 0.), (50., 0.), (100., 0.)), ((40., -30.), (40., 30.))
    beside = ((0., 14.), (100., 14.))
    paths = straight, crossing, beside, ((60., 14.),), tuple((float(i), 0.) for i in range(101)), tuple(reversed(straight))
    yield 'paths', paths, tuple(limits())
    everything = range(len(paths))
    asked = [('route', item) for item in everything]
    asked += [('occupied', own, other, radius, {}) for own in everything for other in everything for radius in (0., 1e-5, 14., 13.9985)]
    for cut in ((0., 50.), (50., 50.), (50., 100.), (100., 100.), (0., 0.), (20., 10.), (-5., 500.), (-5., 40.), (150., 200.)):
        asked += [('occupied', own, other, 14., dict(start_m=cut[0], end_m=cut[1])) for own in (0, 4) for other in (1, 2, 3)]
        asked += [('occupied', own, other, 14., dict(other_start_m=cut[0], other_end_m=cut[1])) for own in (0, 4) for other in (1, 2, 4)]
    asked += [('occupied', 0, other, radius, {}) for other in (1, 2, 3) for radius in (-1., math.inf, math.nan, -math.inf)]
    asked += [('egress', own, tuple(everything), 14., start) for own in everything for start in (0., 26., 54., 100., 101.)]
    asked += [('egress', 0, tuple(everything), -1., 0.), ('egress', 0, tuple(everything), -1., 101.), ('egress', 0, (), 14., 0.)]
    asked += [('at', own, distance) for own in everything for distance in (-1., 0., 50., 100., 1e9, math.nan, math.inf)]
    asked += [('same', a, b) for a in everything for b in everything] + [('equal', a, b) for a in everything for b in everything]
    asked += [('text', own) for own in everything]
    asked += [('ends', own, other, radius) for own in everything for other in everything for radius in (0., 14.)]
    for first in range(0, len(asked), 60):
        yield 'paths', paths, tuple(asked[first:first+60])
    # An end that is no number, or beyond every number.
    yield 'paths', paths, tuple(('occupied', own, other, 14., {name: value}) for own in (0, 3, 4) for other in (1, 2, 3)
                                for name in ('start_m', 'end_m', 'other_start_m', 'other_end_m') for value in (math.nan, math.inf, -math.inf))
    yield 'paths', (straight,), (
        ('new', ()), ('new', []), ('new', [(0., 0.), (1., 1.)]), ('new', ([0., 0.], [1., 1.])), ('new', [(3., 4.)]), ('new', ((1, 2), (4, 6))),
        ('new', ((5., 5.),)*4), ('new', ((0., 0.), (1e-11, 0.), (1e-10, 0.), (1.0000001e-10, 0.))),
        *(('clearance', radius) for radius in (0., 1e-300, 1e-12, .001, .0005, 1., 14., 14.25, math.nextafter(14.25, 0.), math.nextafter(14.25, 99.),
                                               1e15, 1e100, 1.7976931348623157e308, -1., -0., math.nan, math.inf,
                                               4562852426334.351, 9.528685193984481e111)))  # a step is lost there, and the sum comes out below them
    yield 'paths', paths, tuple(('merge', stretches) for stretches in (
        (), ((0., 1.), (1.+EPS/2, 2.)), ((0., 1.), (1.+EPS, 2.)), ((0., 1.), (1.+2*EPS, 2.)), ((3., 4.), (0., 1.), (.5, .7), (1., 3.)),
        ((0., 5.), (1., 2.), (4., 4.5), (5., 6.)), ((1., 1.), (1., 1.-EPS/2), (0., 1.))))
    yield from touches()
    yield from centrelines()
    # Only the lengths differ, and by less than the tolerance of a centreline.
    yield 'paths', (((0., 0.), (3e-6, 0.)), ((0., 0.),), ((0., 0.), (0., 4e-6), (1e-6, 0.)), ((0., 0.), (5., 0.), (0., 1e-6))), tuple(
        (kind, a, b) for kind in ('same', 'equal') for a in range(4) for b in range(4))


def limits():
    """One segment against another where a comparison is met exactly, or missed by less than its tolerance of 1e-10."""
    start, end, tiny = (0., 0.), (100., 0.), (9.778320463656801e-06, 2.093907569600586e-06)  # the square of its length is 1e-10 to the last bit
    yield 'circle', start, tiny, (-14., 0.), start, 14.
    yield 'circle', tiny, tiny, start, start, 0.
    for gap in (5e-11, 1e-10, 2e-10):
        yield 'circle', start, (1., 0.), (-gap, 0.), start, 0.
    yield 'circle', start, (1., 0.), (0., 1.1864761703907844e-05), start, 6.38534026427082e-06  # its discriminant is -1e-10
    # The upper end comes out one bit above 1.
    yield 'circle', (7., -1.), (-6.5, 8.), (-4.17141756154994, 1.3986589372051101), start, 7.
    yield 'circle', (7.5, 1.), (14.5, -1.5), (.2731639899332343, -2.312180486509946), start, 14.25
    for length in (9.9e-11, 1e-10):
        yield 'capsule', (-20., 0.), (20., 0.), start, (length, 0.), 14.
    for y in (3., 14., 14.00000000005, 15.):  # no step at all, over the middle of the line
        yield 'capsule', (50., y), (50., y), start, end, 14.
    for side in (1, -1):
        yield 'capsule', (10., side*1e-10), (20., side*2e-10), start, end, 5e-11  # moves away by 1e-10 to the last bit
        for y, radius in ((1e-10, 0.), (1.5e-10, 0.), (14.00000000005, 14.), (14.0000000002, 14.)):
            yield 'capsule', (10., side*y), (20., side*y), start, end, radius
        for y, radius in ((14.00000000001, 14.), (14.00000000005, 14.), (14.0000000005, 14.), (1e-10, 0.)):
            yield 'capsule', (10., side*y), (10., side*(y+1.)), start, end, radius
            yield 'capsule', (10., side*(y+1.)), (10., side*y), start, end, radius
    # Past a corner of the band, where the disc begins.
    yield 'capsule', (14.37487638657417, 4.710540163390361), (9.944827469980224, 7.02887288251952), start, (10., 0.), 7.
    yield 'capsule', (32.39228309405685, 6.015761890536886), (12.567233682158552, 8.65534818687025), start, (25., 0.), 7.
    yield 'capsule', (21.125969833210977, 9.786573262423408), (25.184996675316192, 6.8669326860734055), start, (25., 0.), 7.


def touches():
    """Paths and spots exactly a clearance away or a hair beside it, met by a path of few pieces and by one of many."""
    reach = CLEARANCES[1]
    paths = [((0., 0.), (50., 0.), (100., 0.)), tuple((k*.25, 0.) for k in range(401))]
    for gap in (0., EPS/2, EPS, 2*EPS, -EPS):
        far = reach+gap
        paths += [((100.+far, -5.), (100.+far, 5.)), ((-far, -5.), (-far, 5.)), ((50., far), (60., far)), ((50., -far), (60., -far)),
                  ((40., far), (45., far+2.), (50., far), (55., far-1.)), ((35.-far, -6.), (35.-far, 0.), (35.-far, 6.))]
    asked = [question for other in range(2, len(paths)) for own in (0, 1) for question in (
        ('ends', own, other, 14.), ('ends', other, own, 14., dict(other_start_m=1.)), ('egress', own, (other,), 14., 0.))]
    yield 'paths', tuple(paths), tuple(asked)
    spots = [((x, y),) for far in (14., 14.+EPS/2, 14.+2*EPS) for x, y in ((100.+far, 0.), (-far, 0.), (50., far), (50., -far), (0., far), (100., -far))]
    yield 'paths', (*paths[:2], *spots), tuple(('ends', own, other, 14.) for own in (0, 1) for other in range(2, len(spots)+2))
    # A path that rises 3 on 4 is left a hair before one of its vertices: the last two pieces end there, one of them a bit later.
    rising, steps = tuple((k*.5, k*.375) for k in range(200)), tuple(1.5*k-6. for k in range(9))
    for vertex, gap in ((91, -1.3968969624290848e-11), (152, -6.249146353970235e-11), (130, -9.286643175546876e-12)):
        middle = vertex*.625-reach+gap
        across = tuple((middle*.8-.6*aside, middle*.6+.8*aside) for aside in steps)
        yield 'paths', (rising, across), (('occupied', 0, 1, 14., {}), ('occupied', 0, 1, 14., dict(other_start_m=.5, other_end_m=11.5)), ('ends', 1, 0, 14.))
    # Hundreds of pieces near each other, cut within a piece: only the first and the last piece of the other path reach that far.
    near_by = tuple((k*.05, 0.) for k in range(201)), tuple((k*.1, 13.9) for k in range(101))
    yield 'paths', near_by, tuple(('occupied', 0, 1, 14., dict(start_m=start, end_m=end, other_start_m=first, other_end_m=last))
                                  for start in (.88, .9, .91, .93) for end in (7.67, 7.69, 7.7) for first, last in ((2.55, 6.02), (2.5, 6.), (2.55, 2.58)))
    # Most pieces of a long way out need no look at all; something stands beside each corner, outside and inside.
    spiral = tuple((4.*k*math.cos(.4*k), 4.*k*math.sin(.4*k)) for k in range(90))
    beside = tuple(((x*(1.+gap/(4.*k)), y*(1.+gap/(4.*k))),) for k, (x, y) in enumerate(spiral) if k for gap in (13., -13.9))
    yield 'paths', (spiral, *beside), tuple(('occupied', 0, k, 14., {}) for k in range(1, len(beside)+1))
    yield 'paths', (spiral, *beside), tuple(('ends', 0, k, 14.) for k in range(1, len(beside)+1, 5))
    # Steps so short that they count as a point, in reach and out of it.
    stuttering = tuple((k*.5+step, 0.) for k in range(101) for step in (0., 5e-6))
    slanted = ((0., 20.), (50., 8.)), ((0., 20.), (25., 14.), (50., 8.))
    yield 'paths', (stuttering, *slanted), (('occupied', 0, 1, 14., {}), ('occupied', 0, 2, 14., {}), ('ends', 1, 0, 14.))


def centrelines():
    """One centreline or two: ends exactly at the tolerance of 1e-5 m or a bit beside it, and paths that only cover each other."""
    for x, y in ((0., 1e-5), (0., math.nextafter(1e-5, 1.)), (0., 1.0005e-5), (6.692632042067086e-07, -9.97757920356912e-06),
                 (7.831777691600288e-06, -6.217978625675075e-06)):
        lines = ((0., 0.), (100., 0.)), ((x, y), (100., 0.))
        lines += tuple(tuple(reversed(line)) for line in lines)
        yield 'paths', lines, tuple(('same', a, b) for a in range(4) for b in range(4))
    ring = (0., 0.), (10., 0.), (10., 10.), (0., 10.)
    others = ((*ring, ring[0]), (*ring[1:], *ring[:2]), ((0., 0.), (100., 0.)), ((0., 0.), (60., 0.), (40., 0.), (100., 0.)),
              ((0., 0.), (1e-5, 0.)), ((0., 0.), (2e-5, 0.)), ((0., 0.), (100., 0.), (0., 0.)))
    yield 'paths', others, tuple(('same', a, b) for a in range(len(others)) for b in range(len(others)))


def path(rng):
    kind = rng.choice(('taxi', 'taxi', 'taxi', 'turn', 'graph', 'graph', 'free', 'steps', 'back', 'spot', 'away', 'long'))
    if kind == 'spot':
        return ((rng.uniform(-60, 60), rng.uniform(-60, 60)),)*rng.choice((1, 1, 1, 3))
    if kind == 'graph':  # the raw nodes of a deck, where a clearance is met exactly
        cell, points = rng.choice((2.5, 5., 7., 12.5, 12.5, 2e5)), [[rng.randrange(-5, 6), rng.randrange(-5, 6)]]
        for _ in range(rng.randrange(1, 12)):
            points.append(list(points[-1]))
            points[-1][rng.randrange(2)] += rng.randrange(-4, 5)
        return tuple((x*cell, y*cell) for x, y in points)
    if kind == 'free':
        return tuple((rng.uniform(-60, 60), rng.uniform(-60, 60)) for _ in range(rng.randrange(2, 30)))
    if kind == 'long':  # dozens of long pieces
        x, y, heading, points = 0., 0., rng.uniform(0, 6), []
        for _ in range(rng.randrange(33, 120)):
            points.append((x, y))
            step, heading = rng.uniform(3, 25), heading+rng.uniform(-.9, 1.)
            x, y = x+step*math.cos(heading), y+step*math.sin(heading)
        return tuple(points)
    if kind == 'steps':  # steps around the length below which one is dropped, or counts as a point
        points = [(rng.uniform(-20, 20), rng.uniform(-20, 20))]
        for _ in range(rng.randrange(1, 40)):
            step = rng.choice((0., 1e-11, 1e-10, 1.1e-10, 3e-8, 9e-6, 1.1e-5, 1e-3, .3, 6.))
            points.append((points[-1][0]+step*rng.choice((-1, 0, 1)), points[-1][1]+step*rng.choice((-1, 0, 1))))
        return tuple(points)
    points = taxi(rng) if kind != 'turn' else turn(rng)
    if kind == 'back':
        return points + tuple(reversed(points[:-1]))
    if kind == 'away':
        north, east = rng.choice((1e3, 3e5, 1e8))*rng.choice((-1, 1)), rng.uniform(-1e4, 1e4)
        return tuple((x+north, y+east) for x, y in points)
    return points


def taxi(rng):
    """Straight legs and turns sampled as the ground motion samples them."""
    gap = rng.choice((.1, .25, .5, 1., 1., 1., 2., 4.))
    x, y, heading, points = rng.uniform(-50, 50), rng.uniform(-50, 50), rng.choice((0., 90., 180., rng.uniform(0, 360))), []
    for _ in range(rng.randrange(1, 5)):
        turn = rng.choice((0., 0., gap/rng.uniform(4, 15)))*rng.choice((-1, 1))
        for _ in range(min(300, int(rng.uniform(2, 60)/gap)+1)):
            points.append((x, y))
            x, y = x+gap*math.cos(math.radians(heading)), y+gap*math.sin(math.radians(heading))
            heading += math.degrees(turn)
    return (*points, (x, y))


def turn(rng):
    """In, round on the spot with hundreds of points a few millimetres apart, and out: a third of the day's paths."""
    x, y, heading = rng.uniform(-20, 20), rng.uniform(-20, 20), rng.uniform(0, 6)
    step, sharp = rng.choice((.0024, .0027, .005, .02)), rng.choice((.01, .15, .4, 3.))*rng.choice((-1, 1))
    points = [(x-k*1.9*math.cos(heading), y-k*1.9*math.sin(heading)) for k in range(rng.randrange(1, 15), 0, -1)]
    for _ in range(rng.randrange(20, 400)):
        points.append((x, y))
        heading += step/sharp
        x, y = x+step*math.cos(heading), y+step*math.sin(heading)
    return (*points, *((x+k*1.9*math.cos(heading), y+k*1.9*math.sin(heading)) for k in range(rng.randrange(1, 15))))


def near(rng, size):
    """A size at which an answer changes, or a hair or a ten-thousandth beside it."""
    return size*rng.choice((1., 1., 1.-1e-4, 1.+1e-4, 1.-2e-4, 1.+2e-4, 1.-1e-9, 1.+1e-9)) + rng.choice((0., 0., EPS, -EPS, 2e-16))


def related(rng, points):
    """A path that has to do with another one: the other way round, denser, beside it at a clearance, a part, nearly the same."""
    kind = rng.choice(('reversed', 'denser', 'beside', 'parallel', 'parallel', 'part', 'jitter', 'same', 'spot', 'across'))
    if kind == 'parallel' and len(points) > 1:
        gap, moved = near(rng, rng.choice(CLEARANCES))*rng.choice((-1, 1)), []
        for a, b in zip(points, points[1:]):
            step = math.dist(a, b)
            if step > 1e-4:
                moved += [(p[0]-(b[1]-a[1])/step*gap, p[1]+(b[0]-a[0])/step*gap) for p in (a, b)]
        return tuple(moved) or points
    if kind == 'reversed':
        return tuple(reversed(points))
    if kind == 'denser' and len(points) < 600:  # of two paths of 7600 points the reference makes tables of gigabytes, and may find no room
        return tuple((a[0]+(b[0]-a[0])*k/4, a[1]+(b[1]-a[1])*k/4) for a, b in zip(points, points[1:]) for k in range(4)) + points[-1:]
    if kind == 'beside':
        gap, axis = near(rng, rng.choice((*CLEARANCES, 7., 12.5, 14., 20.)))*rng.choice((-1, 1)), rng.randrange(2)
        return tuple((x+gap*axis, y+gap*(1-axis)) for x, y in points)
    if kind == 'part':
        first = rng.randrange(len(points))
        return points[first:rng.randrange(first, len(points))+1]
    if kind == 'jitter':
        size = rng.choice((1e-9, 4e-6, 9.9e-6, 1.1e-5))
        return tuple((x+rng.uniform(-size, size), y) for x, y in points)
    if kind == 'spot':
        x, y = rng.choice(points)
        reach = near(rng, rng.choice((0., 7., 14., 14., 15.)))
        return ((x+reach, y),) if rng.random() < .5 else ((x, y-reach),)
    if kind == 'across':
        x, y = rng.choice(points)
        return (x-rng.uniform(1, 40), y), (x, y), (x+rng.uniform(1, 40), y+rng.choice((0., 3.)))
    return points


def question(rng, paths):
    own, other = rng.randrange(len(paths)), rng.randrange(len(paths))
    kind = rng.choice(('occupied',)*8+('egress', 'at', 'same', 'route', 'equal', 'text', 'capsules', 'capsules', 'circle', 'merge', 'ends', 'ends'))
    if kind == 'occupied':
        arguments = {name: along(rng, paths[item]) for name, item, share in (
            ('start_m', own, .5), ('end_m', own, .5), ('other_start_m', other, .6), ('other_end_m', other, .5)) if rng.random() < share}
        for first, last in (('start_m', 'end_m'), ('other_start_m', 'other_end_m')):
            if first in arguments and last in arguments and rng.random() < .9 and arguments[first] > arguments[last]:
                arguments[first], arguments[last] = arguments[last], arguments[first]
        return kind, own, other, radius(rng, paths[own], paths[other]), arguments
    if kind == 'egress':
        others = tuple(rng.randrange(len(paths)) for _ in range(rng.randrange(1, 7)))
        return kind, own, others, radius(rng, paths[own], paths[other]), along(rng, paths[own])
    if kind == 'at':
        return kind, own, along(rng, paths[own])
    if kind == 'merge':
        points = [along(rng, paths[own]) for _ in range(4)]
        return kind, tuple(tuple(sorted((rng.choice(points), rng.choice(points)))) for _ in range(rng.randrange(8)))
    if kind == 'circle':
        a, b, c, d = (rng.choice(paths[item]) for item in (own, own, other, other))
        return kind, a, b, c, d, radius(rng, (a, b), (c, d))
    if kind == 'capsules':
        reach = radius(rng, paths[own], paths[other])
        return kind, tuple(tuple((x+rng.uniform(-1, 1), y+rng.uniform(-1, 1)) for x, y in (rng.choice(paths[item]) for item in (own, own, other, other)))
                           for _ in range(30)), reach
    if kind == 'ends':
        return kind, own, other, radius(rng, paths[own], paths[other]), *([dict(other_start_m=along(rng, paths[other]))] if rng.random() < .4 else ())
    if kind in ('route', 'text'):
        return kind, own
    return kind, own, other


def radius(rng, own, other):
    if rng.random() < .3:
        return max(0., near(rng, math.dist(rng.choice(own), rng.choice(other))))
    return rng.choice((14., 14.25, 14., 14.25+rng.uniform(0, 1e-6), 7., 5.5+7.2, rng.uniform(0, 30), 0., 1e-6, 1e-5, 40., math.nextafter(14., 99.)))


def along(rng, points):
    """An arc length: most often exactly a vertex, or a hair beside it."""
    marks = [0.]
    for a, b in zip(points, points[1:]):
        marks.append(marks[-1]+math.dist(a, b))
    mark = rng.choice(marks)
    return rng.choice((mark, mark, mark+EPS/2, mark-EPS/2, mark-2*EPS, math.nextafter(mark, 1e9), 0., marks[-1], marks[-1]+1., -1., marks[-1]/2,
                       *(rng.uniform(0., marks[-1]) for _ in range(8))))


def run(case):
    import copy
    import pickle
    from models import ground_routes as geometry
    if case[0] != 'paths':
        (route, *arguments), named = rebuild(case[1:], RouteGeometry=lambda fields: geometry.RouteGeometry(
            fields['points'], fields['distances'], fields['bounds']))
        answer = getattr(route, case[0].rpartition('.')[2])(*arguments, **named)
        return answer if isinstance(answer, tuple) else tuple(answer)
    _, paths, asked = case
    routes = {}

    def route(item):
        if type(item) is not int:
            return geometry.route_geometry((item,))
        if item not in routes:
            routes[item] = geometry.route_geometry(paths[item])
        return routes[item]

    def ask(kind, *given):
        if kind == 'occupied':
            own, other, reach, *cut = given
            named = cut.pop() if cut and type(cut[-1]) is dict else {}
            return route(own).occupied_intervals(route(other), reach, *cut, **named)
        if kind == 'egress':
            own, others, reach, start = given
            return tuple(route(own).potential_egress_intervals(tuple(map(route, others)), reach, start))
        if kind == 'ends':  # cut at the ends of the answer itself, and a hair beside them
            own, other, reach, *named = given
            own, other, named = route(own), route(other), named[0] if named else {}
            whole = own.occupied_intervals(other, reach, **named)
            cuts = [mark+beside for mark in {mark: None for stretch in (*whole[:2], *whole[-1:]) for mark in stretch}
                    for beside in (0., EPS/2, -EPS/2, EPS, -EPS, 2*EPS, -2*EPS)]
            return whole, *((own.occupied_intervals(other, reach, cut, **named), own.occupied_intervals(other, reach, 0., cut, **named),
                             tuple(own.potential_egress_intervals((other,), reach, cut))) for cut in cuts)
        if kind == 'capsules':
            return tuple(geometry.capsule_interval(*points, given[1]) for points in given[0])
        if kind == 'at':
            return route(given[0]).point_at(given[1])
        if kind == 'same':
            return geometry.same_route_geometry(*map(route, given))
        if kind == 'equal':
            a, b = map(route, given)
            return a == b, a != b, a == 3, a is b or a != b or hash(a) == hash(b)
        if kind == 'text':
            known = route(*given)
            made = geometry.RouteGeometry(known.points, known.distances, known.bounds)
            same = known.points is known.points and known.distances is known.distances and geometry.route_geometry(known.points) == known
            return repr(known), same, made == known, hash(made) == hash(known), copy.deepcopy(known) == known, pickle.loads(pickle.dumps(known)) == known
        if kind in ('route', 'new'):
            made = route(*given) if kind == 'route' else geometry.route_geometry(*given)
            return tuple(map(tuple, made.points)), made.distances, made.bounds, made.length_m
        if kind == 'circle':
            return geometry._circle_interval(*given[:3], given[4])
        return {'capsule': geometry.capsule_interval, 'merge': geometry._merge, 'clearance': geometry._route_cache_clearance}[kind](*given)

    answers = []
    for kind, *given in asked:
        try:
            answers.append(ask(kind, *given))
        except Exception as error:
            answers.append((type(error).__name__, str(error)))
    return answers
