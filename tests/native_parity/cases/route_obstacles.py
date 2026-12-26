"""solutions/aam/aircraft_analysis/vehicle_twin/route_obstacles.py: the buildings by the test route and the heights over them.

Made towns have many roofs of one height, so that the first of them (the order a Python set walks) decides; the
shipped building files are taken along the real routes.
"""
import json
from math import cos, hypot, nextafter, pi, sin, sqrt
from pathlib import Path
import tempfile

NAN, INF = float('nan'), float('inf')
DESTINATIONS = ('VP004', 'VP009', 'VP017')


def cases(rng, count):
    yield 'constants',
    for destination in DESTINATIONS:
        yield 'shipped', destination, (0., 0.), None, 60., rng.randrange(2**31)
        yield 'shipped', destination, (0., 0.), 5., 60., rng.randrange(2**31)
    yield 'missing', {'route': {'destination': 'VP999', 'corners': []}}, None
    yield 'missing', {'route': {'destination': 'VP004', 'corners': []}, 'vertiports': []}, 'nowhere.json'
    yield 'missing', {'route': {'destination': 'VP004', 'corners': []}}, 'README.md'
    yield 'missing', {'route': {}}, None
    yield 'missing', {}, None
    whole = document(rng)
    for part in ({}, *({name: value for name, value in whole.items() if name != left} for left in whole),
                 dict(whole, buildings=[]), dict(whole, buildings=[[3, 'a', []]]), dict(whole, corridor_m=161), dict(whole, corridor_m=160.),
                 dict(whole, route={'line': [[0, 0]]}), dict(whole, route={}), dict(whole, origin={'latitude': 37.5})):
        yield 'document', part, ground(rng)
    for ring in ([], [(0, 0)], [(0, 0), (10, 0)], [(0, 0), (0, 0), (0, 0)], [(NAN, 0), (5, 5), (0, 9)]):
        yield 'building', ring, [(0, 0), (5, 0), (5, 1), (3., 40.)]
    block = [(30., 'a', [(0, 0), (0, 10), (10, 10), (10, 0)])]
    for track in ([], [(5, 5)], [(5, 5), (5, 5)], [(5, 5), (5, 5.0000005), (5, 5.000001)], [(0, 0, 9), (0, NAN)], [(0, 0), (INF, 0)], [5], None):
        yield 'heights', block, [], track, (.07,), {}, [0., 3., -1.]
    for query in ((NAN, 0., 5.), (INF, 0., 5.), (0., -INF, 5.), (0., 0., NAN), (0., 0., INF), (5, 5, -1), (5, 5, -30)):
        yield 'field', block, [], [(*query, 10.)]
    for wrong in ([(0, 0)], [(0, 0, 5, 1)], [5], None):
        yield 'field', block, wrong, [(0, 0, 5., 10.)]
    yield from borders(rng)
    while True:
        kind = rng.choices(('field', 'heights', 'project', 'hover', 'building', 'distance', 'site', 'document', 'shipped'),
                           (6, 6, 1, 3, 3, 3, 3, 2, .12))[0]
        if kind == 'field':
            size, reach = rng.choice((0, 1, 5, 40, 150, 400)), rng.choice((60, 200, 500))
            buildings, discs = town(rng, size, reach), decks(rng, reach)
            yield 'field', buildings, discs, [question(rng, reach, buildings, discs) for _ in range(6)]
        elif kind == 'project':
            track = path(rng, 300)
            corners = [rng.choice(track)[:2] for _ in range(30)]
            yield ('project', track, [(n + rng.gauss(0, 30), e + rng.gauss(0, 30)) for n, e in corners],
                   [(rng.uniform(0, 3000), *rng.choice(((), (50.,), (300,)))) for _ in range(2)])
        elif kind == 'heights':
            size, reach = rng.choice((0, 3, 40, 150, 300)), rng.choice((200, 500, 1500))
            track = path(rng, reach)
            length = sum(((b[0] - a[0]) ** 2 + (b[1] - a[1]) ** 2) ** .5 for a, b in zip(track, track[1:]))
            named = {name: value for name, value in dict(
                approach_length_m=rng.choice((0., 0, 100., 800.)), approach_side_m=rng.choice((25., 90., 60)),
                side=rng.choice((60., 25., 0)), clearance=rng.choice((30., 0, 12.5))).items() if rng.random() < .4}
            places = [rng.choice((0, 0., -5., length, length * 1.2, 1e9, NAN, *(rng.uniform(0, length) for _ in range(9)))) for _ in range(8)]
            yield ('heights', town(rng, size, reach), decks(rng, reach), track,
                   (rng.choice((.07, .0699, .2)), *rng.choice(((), (.08,), (.05,), (rng.uniform(.03, .1),)))), named, places)
        elif kind == 'hover':
            reach = rng.choice((100, 300))
            named = {name: value for name, value in dict(side=rng.choice((25., 60., 40)), clearance=rng.choice((30., 0)),
                                                         step=rng.choice((10., 5, 33.))).items() if rng.random() < .3}
            start = place(rng, reach)
            yield 'hover', town(rng, rng.choice((0, 20, 200)), reach), decks(rng, reach), (
                *start, *rng.choice((start, place(rng, reach), place(rng, reach), (start[0] + 3., start[1])))), named
        elif kind == 'building':
            ring = footprint(rng, 0., 0.)
            yield 'building', ring, [on_wall(rng, ring) if rng.random() < .5 else (rng.uniform(-40, 40), rng.uniform(-40, 40)) for _ in range(12)]
        elif kind == 'distance':
            yield 'distance', [(place(rng, 50), a := place(rng, 50), rng.choice((place(rng, 50), (a[0] + rng.uniform(-.7, .7), a[1] + .5))))
                               for _ in range(4)], [
                rng.choice((0, 0., 20, 40.9, 59, 71, 200., -3., rng.uniform(0, 90), NAN)) for _ in range(4)]
        elif kind == 'site':
            yield 'site', site(rng)
        elif kind == 'document':
            yield 'document', document(rng), ground(rng)
        else:
            yield ('shipped', rng.choice(DESTINATIONS), (rng.choice((0., rng.gauss(0, 3e-4))), rng.choice((0., rng.gauss(0, 3e-4)))),
                   rng.choice((None, 5., 40., 120.)), rng.choice((25., 60., 90.)), rng.randrange(2**31))


def borders(rng):
    """Places and lengths where a rule just holds or just fails."""
    box = lambda n0, n1, e0, e1: [(n0, e0), (n0, e1), (n1, e1), (n1, e0)]
    # The corners against the strip whose buildings the file keeps, 240 m to either side here; for the last two the pad has moved since.
    whole = dict(document(rng), buildings=[], corridor_m=400., route={'line': [[0., 0.], [1000., 0.]]})
    for away in (nextafter(240., 0.), 240., 239.6, 239.95, 250., 345.):
        yield 'document', whole, dict(site(rng), origin=whole['origin'], route={'corners': [dict(north_m=500., east_m=away)]})
    for moved, corner in ((dict(latitude=37.5133), (1050., 200.)), (dict(longitude=127.0726), (500., 200.))):
        yield 'document', whole, dict(site(rng), origin=dict(whole['origin'], **moved),
                                      route={'corners': [dict(north_m=corner[0], east_m=corner[1])]})
    # Walls exactly as far as the radius on every side; the same to the last bit, from a place the box round the footprint just leaves out.
    yield 'field', [(20., 's', box(-5., 5., -5., 5.))], [], [(10., 0., 5., 5.), (-10., 0., 5., 5.), (0., 10., 5., 5.), (0., -10., 5., 5.)]
    for side in (1., -1.):
        beside, near, far = nextafter(side * 60.3 - side * 60., -side * INF), *sorted((side * 60.3, side * 70.3))
        yield 'field', [(20., 'n', box(near, far, -5., 5.)), (20., 'e', box(-5., 5., near, far))], [], [(beside, 0., 60., 5.), (0., beside, 60., 5.)]
    # Points of a track a micrometre apart, and the two ways to take that length.
    for step in ((0., 1e-6), (0., nextafter(1e-6, 1.)), on_circle(rng, 1e-6), on_circle(rng, 1e-6)):
        yield 'heights', [], [], [(0., 0.), step, (5., 5.)], (.07,), {}, [0., 3., 7.]
    # What only one station sees: where the approach begins, the last one, the last but one; a wide and a narrow approach.
    ends = [0., 685., 700., 705., 985., 990., 995., 1000., 1010., 699.]
    for ring in (box(615., 625., 45., 55.), box(895., 905., 40., 50.), box(1055., 1065., -5., 5.), box(980., 990., 59.9, 70.)):
        for named in ({}, dict(approach_length_m=300., approach_side_m=90.), dict(approach_length_m=300., approach_side_m=25.)):
            yield 'heights', [(45.5, 'x', ring)], [], [(0., 0.), (1000., 0.)], (.07,), named, ends
    # Another height at every station, falling and rising.
    for rise in (-7, 7):
        steps = [(100. + rise * k, str(k), box(10. * k - 1, 10. * k + 1, -1., 1.)) for k in range(12)]
        yield ('heights', steps, [], [(0., 0.), (110., 0.)], (.2,), dict(side=4.),
               [*(10. * k for k in range(12)), 3., 104.9, 5., 47., 111., 0., 110., 99.])
    # Halves in the summary.
    yield ('heights', [(12.25, 'a', box(-1., 1., -1., 1.)), (.15, 'b', box(8., 9., -1., 1.)), (2.65, 'c', box(16., 18., -1., 1.))], [],
           [(0., 0.), (17., 0.)], (.07,), dict(side=4.), [0., 8.5, 17.])
    # A track that comes back on itself, and one with a corner exactly at the end of the window round the hint.
    yield 'project', [(0., 0.), (100., 0.), (0., 0.), (0., 50.)], [(50., 10.), (100., 0.), (120., 3.), (0., 0.), (0., 25.)], [(150.,), (30., 20.)]
    yield ('project', [(100. * k, 0.) for k in range(31)], [(650., 5.), (1950., -5.), (1300., 0.), (0., 0.)],
           [(1300.,), (1300.25,), (1300.55,), (1299.75,), (1299.45,), (1300., 500.), (nextafter(1300., 0.),), (nextafter(1300., INF),)])
    # On the rotors: a building only the middle sees, for ways about as long as one step or shorter; only the goal, only the start,
    # only from over the deck; and one at the last bit of the reach from the first third.
    for goal in (8., 10., nextafter(10., 11.), 10.005, 10.2, 15.):
        yield 'hover', [(20., 'm', box(goal / 2 - .1, goal / 2 + .1, 25., 26.))], [], (0., 0., goal, 0.), {}
        yield 'hover', [(20., 'm', box(124.95, 126., 200 + goal / 4 - .1, 200 + goal / 4))], [], (100., 200., 100., 200. + goal), {}
    for _ in range(2):
        north, east = on_circle(rng, 10.)
        middle = north / 2 - 2.53 * east, east / 2 + 2.53 * north
        yield 'hover', [(20., 'm', box(middle[0] - .4, middle[0] + .4, middle[1] - .4, middle[1] + .4))], [], (0., 0., north, east), {}
    yield 'hover', [(20., 'g', box(50., 55., -1., 1.))], [], (0., 0., 30., 0.), {}
    yield 'hover', [(20., 's', box(-20., -15., -1., 1.))], [], (0., 0., 30., 0.), {}
    yield 'hover', [(20., 'd', box(42., 45., -1., 1.))], [(30., 0., 5.)], (0., 0., 30., 0.), dict(side=15.)
    wall = 25. * 1 / 3 + 3
    yield 'hover', [(20., 'w', box(wall, 12., -1., 1.))], [], (0., 0., 25., 0.), dict(side=3.)
    yield 'hover', [(20., 'w', box(-1., 1., wall, 12.))], [], (0., 0., 0., 25.), dict(side=3.)


def on_circle(rng, radius):
    """(north, east) whose length is above `radius` or not, depending on how it is taken: hypot or the root of the squares."""
    while True:
        angle = rng.uniform(0, 2 * pi)
        north, east = radius * cos(angle), radius * sin(angle)
        if (hypot(north, east) > radius) != (sqrt(north * north + east * east) > radius):
            return north, east


def on_wall(rng, ring):
    """A place on a wall of a footprint, or the next number beside it."""
    index = rng.randrange(len(ring))
    a, b = ring[index - 1], ring[index]
    if a[0] == b[0]:
        return a[0], rng.uniform(a[1], b[1])
    north = rng.uniform(a[0], b[0])
    east = a[1] + (north - a[0]) * (b[1] - a[1]) / (b[0] - a[0])
    return north, rng.choice((east, east, nextafter(east, INF), nextafter(east, -INF)))


def question(rng, reach, buildings, discs):
    """A place, a radius and a height; often a wall at the last bit of the radius, the height of a roof, the rim of a deck."""
    kind = rng.randrange(8)
    if kind < 3 and buildings:
        top, _, ring = rng.choice(buildings)
        north, east = [sum(values) / len(ring) for values in zip(*ring)]
        if kind == 0:
            return north, east, 0., top
        radius = rng.uniform(1, 90)
        edge = min(point[kind - 1] for point in ring) - radius if rng.random() < .5 else max(point[kind - 1] for point in ring) + radius
        edge = rng.choice((edge, nextafter(edge, INF), nextafter(edge, -INF)))
        return (edge, east, radius, top) if kind == 1 else (north, edge, radius, top)
    if kind == 3 and discs:
        north, east, radius = rng.choice(discs)
        away = rng.choice(((radius + 10., 0.), (0., -radius - 10.), on_circle(rng, radius + 10.)))
        return north + away[0], east + away[1], 25., 5.
    return *place(rng, reach), rng.choice((0, 0., 25, 60, 60., rng.uniform(0, 300), -5.)), rng.uniform(0, 120)


def place(rng, reach):
    """Somewhere in a square; often on the lines of a coarse net, where walls and the cells of 50 m begin."""
    return tuple(rng.choice((rng.uniform(-reach, reach), rng.uniform(-reach, reach), rng.randrange(-reach, reach + 1) // 25 * 25,
                             float(rng.randrange(-reach, reach + 1) // 10 * 10))) for _ in range(2))


def footprint(rng, north, east):
    kind = rng.randrange(6)
    half = rng.choice((5, 10, 10., rng.uniform(2, 40)))
    if kind < 3:
        ring = [(north - half, east - half), (north - half, east + half), (north + half, east + half), (north + half, east - half)]
        return [*ring, ring[0]] if kind == 2 else ring
    if kind == 3:  # an L
        return [(north, east), (north, east + 3 * half), (north + half, east + 3 * half), (north + half, east + half),
                (north + 3 * half, east + half), (north + 3 * half, east)]
    if kind == 4:  # walls that cross
        return [(north - half, east - half), (north + half, east + half), (north - half, east + half), (north + half, east - half)]
    corners = sorted(rng.uniform(0, 2 * pi) for _ in range(rng.randrange(3, 12)))
    return [(north + half * rng.uniform(.4, 1.) * cos(a), east + half * rng.uniform(.4, 1.) * sin(a)) for a in corners]


def town(rng, size, reach):
    tops = rng.choice(([12.], [9.9, 13.2, 16.5], [30, 30., 45.5], [rng.uniform(5, 200) for _ in range(40)]))
    names = ('', '', '', 'tower', '래미안', '힐스테이트 1차', 'Tower B')
    return [(rng.choice(tops), rng.choice(names), footprint(rng, *place(rng, reach))) for _ in range(size)]


def decks(rng, reach):
    return [rng.choice((tuple, list))((*place(rng, reach), rng.choice((20, 60., rng.uniform(5, 100))))) for _ in range(rng.choice((0, 0, 1, 2)))]


def path(rng, reach):
    north, east = place(rng, reach)
    points = [(north, east)]
    for _ in range(rng.choice((1, 2, 5, 40))):
        step = rng.choice((0., 5e-7, 1e-6, 1.0000001e-6, 10., 50, rng.uniform(1, reach), rng.uniform(1, reach)))
        heading = rng.choice((0., pi / 2, rng.uniform(-pi, pi)))
        north, east = north + step * cos(heading), east + step * sin(heading)
        points.append((north, east))
    return [rng.choice((tuple, list))((*point, 120.)) if rng.random() < .3 else point for point in points]


def site(rng):
    """As much of a site as the polyline and the discs read."""
    result = {'route': {'corners': [{'id': str(i), 'north_m': rng.choice((0, rng.uniform(-9000, 9000))), 'east_m': rng.uniform(-9000, 9000)}
                                    for i in range(rng.randrange(0, 6))]}}
    ports = []
    for _ in range(rng.randrange(0, 6)):
        platform = {name: value for name, value in dict(
            outline_center_m=rng.choice(([0, 0], [rng.uniform(-5, 5), rng.uniform(-5, 5)], (1, 2.5))),
            outline_radius_m=rng.choice((None, 0, 0., 94.39, 80)),
            size_m=rng.choice(([188.78, 188.78], [92.0, 122.79], [rng.uniform(20, 200), rng.uniform(20, 200)])),
            height_m=6.).items() if rng.random() < .7}
        record = rng.choice((None, {}, {'layout': None}, {'layout': {}}, {'layout': {'platform': None}}, {'layout': {'platform': {}}},
                             *[{'layout': {'platform': platform, 'pattern': 'x'}}] * 8))
        ports.append({name: value for name, value in dict(role=rng.choice(('origin', 'destination', 'other', None)), record=record, name='잠실',
                                                          north_m=rng.uniform(-9000, 9000), east_m=rng.choice((3, rng.uniform(-9000, 9000)))).items()
                      if rng.random() < .97})
    if rng.random() < .9:
        result['vertiports'] = ports
    return result


def document(rng):
    """A small buildings file as tools/fetch_vehicle_twin_buildings.py writes it."""
    town_of = town(rng, rng.choice((0, 3, 30)), 400)
    flat = [(top, name, [round(value, 1) for point in ring for value in point]) for top, name, ring in town_of]
    return dict(source='V-World', fetched='2026-12-03', origin=dict(latitude=37.5123, longitude=127.0716),
                route=dict(destination='VP004', line=[[0.0, 0.0], *([round(v, 1) for v in place(rng, 900)] for _ in range(rng.randrange(1, 5)))]),
                corridor_m=rng.choice((400., 400, 700.5)),
                buildings=[[top, name, values if rng.random() < .9 else values[:-1]] for top, name, values in flat])


def ground(rng):
    """The place such a file is read for: the same, or one whose deck was moved a little or far."""
    far = rng.choice((0., 0., 1e-4, 5e-3))
    return dict(site(rng), origin=dict(latitude=37.5123 + rng.uniform(-far, far), longitude=127.0716 + rng.uniform(-far, far)))


def answer(function, *arguments, **named):
    """The text of a TypeError names the function's C++ signature; that it is one stays."""
    try:
        return function(*arguments, **named)
    except TypeError:
        return 'TypeError'


def run(case):
    from solutions.aam.aircraft_analysis.vehicle_twin import route_obstacles as obstacles
    kind, *arguments = case
    if kind == 'constants':
        return ({name: getattr(obstacles, name) for name in (
            'CORRIDOR_M', 'CLEARANCE_M', 'WING_SIDE_M', 'HOVER_SIDE_M', 'CLIMB_SLOPE', 'CONVERSION_CLIMB_MPS', 'STEP_M', 'DECK_MARGIN_M', 'GRID_M')},
            obstacles.BUILDINGS_FILE.name, {key: path.name for key, path in obstacles.BUILDING_FILES.items()})
    if kind == 'distance':
        return [obstacles.segment_distance(*three) for three in arguments[0]], [obstacles.climb_slope(speed) for speed in arguments[1]]
    if kind == 'site':
        return obstacles.route_polyline(*arguments), obstacles.deck_discs(*arguments)
    if kind == 'missing':
        site, name = arguments
        field = obstacles.route_field(site, None if name is None else obstacles.ROOT / name)
        return len(field), field.source, field.decks, field.highest(0., 0., 50.), field.top_near(0., 0., 50.), list(field.near(0., 0., 50.))
    if kind == 'building':
        ring, places = arguments
        building = obstacles.Building(12.5, 'x', ring)
        return building.top, building.name, building.ring, building.box, [building.distance(*place) for place in places]
    if kind == 'shipped':
        return shipped(obstacles, *arguments)
    if kind == 'project':
        track, places, hints = arguments
        heights = obstacles.RouteHeights(obstacles.ObstacleField([]), track, .07)
        return [[heights.project(n, e, *hint) for hint in ((), *hints)] for n, e in places]
    if kind == 'document':
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / 'buildings.json'
            path.write_text(json.dumps(arguments[0]), encoding='utf-8')
            field = obstacles.route_field(arguments[1], path)
        return (len(field), field.cleared, field.source, field.decks, [(b.top, b.name, b.ring, b.box) for b in field.buildings[:5]],
                [field.top_near(n, 0., 150.) for n in (-300., 0., 200.)])
    buildings = [obstacles.Building(*entry) for entry in arguments[0]]
    field = answer(obstacles.ObstacleField, buildings, *(() if arguments[1] == [] else (arguments[1],)))
    if field == 'TypeError':
        return field
    at = {id(building): index for index, building in enumerate(buildings)}
    which = lambda building: building if building is None else at[id(building)]
    if kind == 'field':
        queries = [([which(building) for building in field.near(n, e, radius)], which(field.highest(n, e, radius)),
                    field.top_near(n, e, radius), which(field.hit(n, e, height)), field.on_deck(n, e)) for n, e, radius, height in arguments[2]]
        return len(field), bool(field), field.cleared, field.decks, field.source, [which(building) for building in field.buildings], queries
    if kind == 'hover':
        return obstacles.hover_floor(field, *arguments[2], **arguments[3])
    _, _, track, slopes, named, places = arguments
    heights = answer(obstacles.RouteHeights, field, track, *slopes, **named)
    if heights == 'TypeError':
        return heights
    assert heights.field is field
    return look(heights, places), [which(building) for building in heights.tops]


def look(heights, places):
    if len(heights.points) == 1:
        return (heights.points, heights.length, heights.safe, heights.at(places[0]), heights.safe_at(places[0]), heights.summary(),
                heights.highest_between(*places[:2]), heights.remaining_at(places[0]), heights.project(*places[:2]))
    return dict(points=heights.points, cumulative=heights.cumulative, length=heights.length, stations=heights.stations, floor=heights.floor,
                safe=heights.safe, remaining=heights.remaining, at=[heights.at(s) for s in places], safe_at=[heights.safe_at(s) for s in places],
                remaining_at=[heights.remaining_at(s) for s in places],
                between=[heights.highest_between(a, b) for a, b in zip(places, places[1:])],
                project=[heights.project(*heights.at(s)) for s in places], summary=heights.summary(),
                hint=[heights.project(places[-1], places[0], hint, *window) for hint in (None, *places[:3]) for window in ((), (50.,))])


def shipped(obstacles, destination, moved, arc_step, side, seed):
    """A route of the program over its own buildings; the origin may have been moved since they were fetched."""
    from random import Random
    from solutions.aam.aircraft_analysis.vehicle_twin.seoul_site import cached_site, route_waypoints
    from solutions.aam.flight_simulation.mission.vdt_turn_course import plot_path
    rng = Random(seed)
    site = cached_site((Path('data/simulation/examples/seoul_uam/vertiports.json').resolve(),), destination)
    site = dict(site, origin=dict(site['origin'], latitude=site['origin']['latitude'] + moved[0], longitude=site['origin']['longitude'] + moved[1]))
    field = obstacles.route_field(site)
    speed = rng.choice((21., 40.9, 59., 71.))
    track = obstacles.route_polyline(site) if arc_step is None else plot_path(route_waypoints(site, 300, speed, final_speed_mps=min(speed, 46.2)))
    heights = obstacles.RouteHeights(field, track, .0699, obstacles.climb_slope(speed), side)
    places = [rng.uniform(-10, heights.length + 10) for _ in range(12)]
    around = [(n + rng.gauss(0, 60), e + rng.gauss(0, 60)) for n, e in map(heights.at, places)]
    name = lambda building: building if building is None else (building.top, building.name, building.box)
    return (len(field), field.cleared, field.source, field.decks, name(field.buildings[len(field) // 2]), field.buildings[0].ring, look(heights, places),
            [name(building) for building in heights.tops],
            [([name(b) for b in field.near(n, e, radius)], name(field.highest(n, e, radius)), name(field.hit(n, e, 10.)))
             for n, e in around for radius in (25., 250.)],
            [obstacles.hover_floor(field, *a, *b) for a, b in zip(around, around[1:])])
