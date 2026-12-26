"""models/route_conflicts.py: buildings and terrain under a link, and what a request may say.

Different on purpose: the reference took a corridor of any width and links at a pole, and then listed cells of the map
until the memory was full. Such a request is refused now and answers TOO_MUCH here on both sides (`read_links`); that
it is refused, and with which words, is asked in tests/web_live/test_route_conflicts.py.
"""
import math

NAMES = ('TIGHT_CLEARANCE_M', 'LINE_HALF_WIDTH_M', 'MAX_LINKS_PER_REQUEST', 'MAX_CLEARED_RINGS', 'MAX_CLEARED_POINTS')
LON, LAT = 126.97, 37.56
LIMITS = [(0, 90.), (0, -90.), (180., 0), (-180., 0), (0, math.nextafter(90, 91)), (0, math.nextafter(-90, -91)), (math.nextafter(180, 181), 0),
          (math.nextafter(-180, -181), 0)]  # the corners of the globe and the next numbers outside it
TOO_MUCH = 'too much ground for one request'
MOST_CELLS, WIDEST_M = 50_000, 5000.
EAST_M = 111320.*math.cos(math.radians(LAT))  # metres in a degree of longitude, about


def cases(rng, count):
    yield 'numbers',
    yield from refused_requests()
    square = [[0, 0], [1, 0], [1, 1], [0, 1]]
    yield from (('overlaps_cleared', None, square), ('overlaps_cleared', [square], None), ('overlaps_cleared', [square], []), ('overlaps_cleared', [square], square))
    for _ in range(40):
        yield cells_on_a_border(rng)
    while True:
        yield rng.choice((small_question, small_question, frame_question, outline_question, outline_question, lattice_question,
                          check, check, check, check_on_limits, whole_request, cleared_request, link_request))(rng)


# ------------------------------------------------------------------ parts

def place(rng, east_m, north_m, spread_m=0.):
    return [round(LON + (east_m + rng.gauss(0, spread_m))/EAST_M, 7), round(LAT + (north_m + rng.gauss(0, spread_m))/111320, 7)]


def outline(rng, east_m, north_m, size_m, *, closed=True):
    """A block, a long thin slab, an L or any star-shaped ring round a place, in degrees with seven decimals."""
    turn, kind = rng.uniform(0, math.tau), rng.randrange(4)
    if kind == 0:
        points = [(-1, -1), (1, -1), (1, 1), (-1, 1)]
    elif kind == 1:
        long = rng.uniform(3, 20)
        points = [(-long, -.3), (long, -.3), (long, .3), (-long, .3)]
    elif kind == 2:
        points = [(-1, -1), (1, -1), (1, 0), (0, 0), (0, 1), (-1, 1)]
    else:
        angles = sorted(rng.uniform(0, math.tau) for _ in range(rng.randrange(2, 9)))
        points = [(rng.uniform(.5, 1.5)*math.cos(angle), rng.uniform(.5, 1.5)*math.sin(angle)) for angle in angles]
    if rng.random() < .3:
        turn = 0.
    ring = [place(rng, east_m + size_m*(x*math.cos(turn) - y*math.sin(turn)), north_m + size_m*(x*math.sin(turn) + y*math.cos(turn)))
            for x, y in points]
    return ring + [list(ring[0])] if closed else ring


def link_of(rng):
    """A link of 0 to 4 km with the heights at both ends, as a request leaves it."""
    length, turn = rng.choice((0., rng.uniform(1, 60), rng.uniform(100, 1500), rng.uniform(500, 4000))), rng.uniform(0, math.tau)
    if rng.random() < .03:
        length = rng.uniform(.01, 1)
    if rng.random() < .3:
        turn = rng.randrange(4)*math.pi/2
    start = place(rng, rng.uniform(-50, 50), rng.uniform(-50, 50))
    end = [start[0] + length*math.cos(turn)/EAST_M, start[1] + length*math.sin(turn)/111320]
    height = rng.choice((100., rng.uniform(40, 400)))
    ends = [dict(longitude=lon, latitude=lat, height=level, ground=ground) for (lon, lat), level, ground in (
        (start, height, rng.choice((0., 20., rng.uniform(-5, 90)))), (end, rng.choice((height, height, rng.uniform(40, 400))), rng.uniform(-5, 90)))]
    link = dict(id='rl-1', width_m=rng.choice((None, None, 300, 150., 0, rng.uniform(5, 500))), segment=rng.choice('CFG'), **{
        'from': ends[0], 'to': ends[1]})
    if rng.random() < .25:
        link['terrain_available'] = rng.random() < .5
    if rng.random() < .8:
        level = rng.choice((20., rng.uniform(0, 80)))
        link['grounds'] = [rng.choice((level, level + rng.gauss(0, 15))) for _ in range(rng.choice((0, 1, 2, 3, 5, 17, 40)))]
        if link['grounds'] and rng.random() < .06:
            # All of them: with one bad sample among good ones the order of the listed buildings follows no rule.
            link['grounds'] = [rng.choice((math.nan, math.inf))]*len(link['grounds'])
    return link


def along_link(rng, link):
    """A place on the link or a little beside it, in metres from the origin of `place`."""
    part, side = rng.uniform(-.05, 1.05), rng.choice((0., rng.gauss(0, 20), rng.uniform(-300, 300)))
    (x0, y0), (x1, y1) = (((link[end]['longitude'] - LON)*EAST_M, (link[end]['latitude'] - LAT)*111320) for end in ('from', 'to'))
    length = math.hypot(x1 - x0, y1 - y0) or 1.
    return x0 + (x1 - x0)*part - (y1 - y0)/length*side, y0 + (y1 - y0)*part + (x1 - x0)/length*side


def buildings_of(rng, link, decks):
    """The buildings of the cells round a link: most of them beside it, some high enough to matter."""
    path = min(link['from']['height'], link['to']['height'])
    found = []
    for number in range(rng.choice((0, 1, 3, 12, 40))):
        size = rng.choice((8., rng.uniform(2, 60)))
        height = rng.choice((0., 95., rng.uniform(3, 60), path - 20 + rng.uniform(-40, 30), round(path - 20 + rng.uniform(-40, 30), 1)))
        rings = [dict(outer=outline(rng, *along_link(rng, link), size, closed=rng.random() < .9), holes=[]) for _ in range(rng.choice((1, 1, 1, 2, 3)))]
        building = dict(id=rng.choice((f'b{number}', number, None)), name=rng.choice(('', '타워', 'Tower 1')), height_m=height, floors=3, rings=rings)
        if rng.random() < .15:
            for key in rng.sample(('id', 'name', 'height_m', 'rings'), rng.randrange(1, 4)):
                building.pop(key)
        if rng.random() < .1:
            building.update(rng.choice((dict(rings=[]), dict(rings=None), dict(height_m=None), dict(height_m=int(height)))))
        if rng.random() < .1 and building.get('rings'):
            building['rings'][0].update(rng.choice((dict(outer=[]), dict(outer=None), dict(outer=building['rings'][0]['outer'][:3]))))
        if rng.random() < .1:
            # One box for the whole building replaces the box of each ring, also when it is wrong.
            middle = place(rng, *along_link(rng, link))
            reach = rng.choice((0., .001, .02))
            building['bbox'] = rng.choice((list, tuple))((middle[0] - reach, middle[1] - reach, middle[0] + reach, middle[1] + reach))
        found.append(building)
        if rng.random() < .15:
            found.append(dict(building))  # a building on the border of two cells is handed out by both
    for deck in decks:
        if rng.random() < .5:
            found.append(dict(id='host', name='', height_m=120., rings=[dict(outer=[list(point) for point in (*deck, deck[0])], holes=[])]))
    return found


def decks_of(rng, link):
    return [[tuple(point) for point in outline(rng, *along_link(rng, link), rng.uniform(5, 60), closed=False)]
            for _ in range(rng.choice((0, 0, 1, 3)))]


# ------------------------------------------------------------------ questions

def small_question(rng):
    u = rng.choice((0, 1, .5, 0., 1., -0.2, 1.7, math.nan, rng.random(), rng.random()))
    grounds = [rng.choice((rng.randrange(0, 90), rng.uniform(0, 90))) for _ in range(rng.choice((0, 1, 2, 2, 3, 5, 17)))]
    width = rng.choice((None, 0, 0., 5e-4, -5, 300, 62.5, math.nan, math.inf, True, False, '', '300', ' 1_0 ', 'wide', [], {}, [300]))
    return rng.choice((('height_profile', u), ('path_height', rng.uniform(0, 300), rng.uniform(0, 300), u),
                       ('path_height', rng.randrange(300), rng.randrange(300), u), ('ground_along', grounds, u),
                       ('ground_along', tuple(grounds), u), ('half_width_of', {'width_m': width}), ('half_width_of', {})))


def frame_question(rng):
    if rng.random() < .1:
        start, end = ({'longitude': rng.uniform(-180, 180), 'latitude': rng.choice((90., -90., rng.uniform(-90, 90)))} for _ in range(2))
    else:
        link = link_of(rng)
        start, end = link['from'], link['to']
    if rng.random() < .05:
        end = rng.choice(({'longitude': 127, 'latitude': 37}, {'longitude': 127.}, {}))
    points = outline(rng, rng.uniform(-300, 300), rng.uniform(-300, 300), rng.uniform(5, 200), closed=rng.random() < .8)
    if start == end or rng.random() < .1:  # due north, due east and at the start itself: a link without length looks east
        points += [[start['longitude'], start['latitude'] + .0001], [start['longitude'] + .0001, start['latitude']], [start['longitude'], start['latitude']]]
    return 'frame', start, end, points, rng.choice((25., rng.uniform(1, 250)))


def outline_question(rng):
    """Two outlines that miss, touch, cross or contain each other."""
    size = rng.uniform(5, 60)
    building = outline(rng, 0, 0, size, closed=rng.random() < .7)
    cleared = []
    for _ in range(rng.choice((1, 1, 1, 2, 4))):
        distance, turn = rng.choice((0., size, rng.uniform(0, 3*size))), rng.uniform(0, math.tau)
        cleared.append([tuple(point) for point in outline(rng, distance*math.cos(turn), distance*math.sin(turn), rng.uniform(2, 90), closed=rng.random() < .3)])
    chance = rng.random()
    if chance < .12:  # a shared corner, a shared wall
        deck = cleared[0]
        shift = rng.choice(building)
        cleared[0] = [(point[0] - deck[0][0] + shift[0], point[1] - deck[0][1] + shift[1]) for point in deck]
    elif chance < .2:  # boxes that touch and no more
        west, east = min(point[0] for point in building), max(point[0] for point in building)
        south, north = min(point[1] for point in building), max(point[1] for point in building)
        cleared = [rng.choice(([(east, south), (east + .001, south), (east + .001, north), (east, north)],
                               [(west - .001, south), (west, south), (west, north), (west - .001, north)],
                               [(west, north), (east, north), (east, north + .001), (west, north + .001)],
                               [(west, south - .001), (east, south - .001), (east, south), (west, south)]))]
    elif chance < .26:
        cleared = rng.choice(([], [building[:2]], [building[:2], building], ()))
    elif chance < .3:
        building = building[:rng.randrange(0, 4)]
    return 'overlaps_cleared', cleared, building


def lattice_question(rng):
    """Outlines on a few whole numbers, so that corners fall on walls and walls on walls."""
    def ring(size):
        return [(float(rng.randrange(5)), float(rng.randrange(5))) for _ in range(size)]
    return 'overlaps_cleared', [ring(rng.choice((3, 3, 4, 5))) for _ in range(rng.choice((1, 1, 2)))], ring(rng.choice((3, 3, 4, 5)))


def check_on_limits(rng):
    """A link along the equator or the zero meridian, where degrees become metres without rounding: corners and walls at its
    very ends or just at the edge of the strip, roofs exactly at the path and 30 m below, boxes that only touch the strip's."""
    turned, length = rng.random() < .5, rng.choice((.01, .02))
    side = rng.choice((.001, .0005, .0013))  # how far the building reaches to the side, in degrees
    half_width = side*111320 if rng.random() < .5 else 200.
    size = rng.uniform(.0002, .001)
    quarter = (rng.randrange(int(length*111320)) + rng.choice((.25, .75)))/111320  # as far along that rounding to tenths meets a tie
    at, away = rng.choice(((0., -size), (length, length + size), (rng.uniform(0, length),)*2, (quarter,)*2))
    across = rng.choice((side, -side, 0.))
    ring = rng.choice(([(at, across), (away, across + size), (away, across - size), (at, across)],   # a corner at the end
                       [(at, -5*side), (at, 5*side), (away, 5*side), (away, -5*side), (at, -5*side)],  # a wall across the end
                       [(at - size, side), (at + size, side), (at, 3*side), (at - size, side)],     # a wall at the edge of the strip
                       [(at, 0.), (away, side), (away, 2*side), (at, 0.)]))
    level, ground = rng.choice((100., 100., 100.25, 100.75)), rng.choice((0., 20., 19.75, 70.0495))
    roof = rng.choice((level - ground, level - ground - 30., level - ground - 30. + 1e-9, level - ground + 1e-9, 60., 60.25, 60.75, 50.0495, None))
    building = dict(id='b', name='', height_m=roof, rings=[dict(outer=[[y, x] if turned else [x, y] for x, y in ring], holes=[])])
    if rng.random() < .5:
        margin = (half_width + 5)/111320
        far = length*111320/111320
        west, south, east, north = (-margin, -margin, far + margin, margin) if not turned else (-margin, -margin, margin, far + margin)
        near = rng.choice((0., 0., -1e-9, 1e-9))
        building['bbox'] = rng.choice(((west - 1, south, west + near, north), (east + near, south, east + 1, north),
                                       (west, south - 1, east, south + near), (west, north + near, east, north + 1)))
    ends = [dict(longitude=0., latitude=0., height=level), dict(longitude=0. if turned else length, latitude=length if turned else 0., height=level)]
    link = dict(id='rl-1', width_m=2*half_width, **{'from': ends[0], 'to': ends[1]})
    if ground or rng.random() < .5:
        link['grounds'] = [ground]*rng.choice((1, 1, 2))
    if rng.random() < .2:
        link['grounds'] = [level]*rng.randrange(1, 4)
    return 'check_link', link, [building], ()


def check(rng):
    link = link_of(rng)
    decks = decks_of(rng, link)
    return 'check_link', link, buildings_of(rng, link, decks), rng.choice((decks, tuple(decks), [])) if decks else rng.choice(([], (), None))


def whole_request(rng):
    """What the server does with a request: read it, list the cells, measure each link."""
    links = [link_of(rng) for _ in range(rng.randrange(1, 4))]
    decks = [[dict(longitude=lon, latitude=lat) if rng.random() < .5 else [lon, lat] for lon, lat in deck] for deck in decks_of(rng, links[0])]
    return 'request', dict(links=links, cleared=rng.choice((decks, None))), buildings_of(rng, links[0], [])


def number(rng, usual):
    """A number, or something else a body can hold in its place."""
    return rng.choice((usual,)*30 + (str(usual), f' {usual} ', '1_0.5', '\u0663\u0667.5', '\u3000\uff11\uff12\u00a0', '1__0', '_1', '1_', '1_.5', '+5', '.5', '5.', '.', '',
                                     ' ', '1e2', '1e400', '-1e400', '1e-400', '1e', '0x10', 'inf', '-Infinity', 'nan', '+nan', 'infinit', 'x', None, True, False,
                                     math.nan, math.inf, [usual], {}, 10**15, int(usual)))


def cells_on_a_border(rng):
    """Cells of such a size that a side of the strip lies on their border, as near as a double can: floor(x / size), not x // size."""
    start, end = place(rng, 0, 0, 900.), place(rng, 0, 0, 900.)
    width, side = rng.uniform(1, 90), rng.randrange(4)
    limit = [min, max][side//2](start[side % 2], end[side % 2])
    limit += (1 if side//2 else -1)*(width/2 + 5)/(111320.*(1 if side % 2 else math.cos(math.radians(start[1]))))
    ends = [dict(longitude=longitude, latitude=latitude, height=0.) for longitude, latitude in (start, end)]
    return 'cells_for_link', {'from': ends[0], 'to': ends[1], 'width_m': width}, limit/rng.randrange(4000, 13000)


def cleared_request(rng):
    rings = []
    for _ in range(rng.choice((0, 1, 2, 5))):
        ring = [rng.choice((list, tuple, lambda p: dict(longitude=p[0], latitude=p[1]), lambda p: dict(longitude=p[0], latitude=p[1], height=3.),
                            lambda p: [*p, 5.]))([number(rng, value) for value in point])
                for point in outline(rng, 0, 0, 40)[:rng.choice((0, 2, 3, 4, 9))]]
        if ring and rng.random() < .1:
            ring[rng.randrange(len(ring))] = rng.choice((None, 5, [], [1.], {}, {'longitude': 1}, True, [None, 1.], [190., 1.], [1., 90.5], [-180, -90], [180., 90]))
        rings.append(ring)
    if rng.random() < .1:
        rings = rng.choice((None, 'ring', {}, 5, [None], [5], ['ring'], [{}], [[]], 0, False))
    return 'validate_cleared', rng.choice((dict(cleared=rings),)*9 + ({}, None, dict(cleared=None)))


def link_request(rng):
    links = []
    for _ in range(rng.randrange(1, 4)):
        link = link_of(rng)
        if rng.random() < .5:
            end = link[rng.choice(('from', 'to'))]
            key = rng.choice(('longitude', 'latitude', 'height', 'ground', 'ground'))
            end[key] = number(rng, end[key])
        if rng.random() < .1:
            link[rng.choice(('from', 'to'))] = rng.choice((None, 5, 'x', [], {}, {'longitude': 1., 'latitude': 2.}, [1, 2, 3], {'longitude': 180, 'latitude': -90, 'height': 1},
                                                          {'longitude': -180.0000001, 'latitude': 0, 'height': 1}, {'longitude': 0, 'latitude': 90.0000001, 'height': 1}))
        if rng.random() < .15:
            link['grounds'] = rng.choice((None, [], 'tall', '12', ['tall'], [None], [1, '2', True], 5, {}, {'3': 1}, True, [[1]]))
        if rng.random() < .15:
            link['terrain_available'] = rng.choice((None, 0, 1, 'yes', True, False))
        if rng.random() < .15:
            link['id'] = rng.choice(('', None, 0, 0., False, [], 5, 5., 1e22, True, 'x', '항로 1', -3))
        if rng.random() < .15:
            link['width_m'] = rng.choice((None, 'wide', [1], {'a': None}, True, 0, '300'))
        if rng.random() < .1:
            link.pop(rng.choice(('id', 'width_m', 'segment', 'from', 'to')))
        links.append(rng.choice((link,)*30 + (None, 5, [], 'link')))
    return 'validate_request', dict(links=links)


def refused_requests():
    link = {'id': 'a', 'from': {'longitude': 127., 'latitude': 37.5, 'height': 100.}, 'to': {'longitude': 127.01, 'latitude': 37.5, 'height': 100.}}
    for body in (None, [], 5, 'links', {}, {'links': None}, {'links': 'x'}, {'links': {}}, {'links': []}, {'links': [link]*24}, {'links': [link]*25}, {'links': [{}]}):
        yield 'validate_request', body
    for longitude, latitude in LIMITS:
        for end in ('from', 'to'):
            yield 'validate_request', {'links': [dict(link, **{end: dict(link[end], longitude=longitude, latitude=latitude)})]}
        end = dict(longitude=longitude, latitude=latitude, height=100.)
        yield 'validate_request', {'links': [dict(link, **{'from': end, 'to': dict(end)})]}  # a small strip there, but at the poles
        yield 'validate_cleared', {'cleared': [[[longitude, latitude]]*3]}
    for latitude in (90., 89.99, 89.9999, -89.99, 85.):
        yield 'validate_request', {'links': [dict(link, **{end: dict(link[end], latitude=latitude) for end in ('from', 'to')})]}
    for width in (1e12, 5000, 5000., math.nextafter(5000, 6000), 4999.9, '5000', '6000', -1e12):
        yield 'validate_request', {'links': [link, dict(link, width_m=width)]}
    ring = [[0, 0], [1, 1], [2, 2]]
    for body in ([], 0, '', {'cleared': [ring]*256}, {'cleared': [ring]*257}, {'cleared': [ring[:1]*512]}, {'cleared': [ring[:1]*513]}, {'cleared': [ring, 'x']},
                 {'cleared': [ring, [[0, 0]]*513]}, {'cleared': [ring, [[0, 91]]]}, {'cleared': [ring, [[None, 1]]]}):
        yield 'validate_cleared', body


def cells(link):
    """How many cells of 0.01 degree the strip of a link lies in."""
    (lon, lat), (to_lon, to_lat) = ((link[end]['longitude'], link[end]['latitude']) for end in ('from', 'to'))
    narrow = math.cos(math.radians(lat))
    east, north = (to_lon - lon)*111320.*narrow, (to_lat - lat)*111320.
    length = math.hypot(east, north)
    if length > 0:
        to_lon, to_lat = lon + east/length*length/(111320.*narrow), lat + north/length*length/111320.
    else:
        to_lon, to_lat = lon, lat
    half = width_of(link)/2 + 5
    aside, up = half/(111320.*narrow), half/111320.
    columns, rows = ((math.floor((max(ends) + margin)/.01) - math.floor((min(ends) - margin)/.01) + 1)
                     for ends, margin in (((lon, to_lon), aside), ((lat, to_lat), up)))
    return float(columns)*float(rows)


def width_of(link):
    try:
        width = float(link.get('width_m'))
    except (TypeError, ValueError):
        width = 0.
    return width if width > 0 else 50.


def read_links(module, body):
    try:
        links = module.validate_request(body)
    except ValueError as error:
        if str(error).endswith('니다.'):
            return TOO_MUCH
        raise
    return TOO_MUCH if any(width_of(link) > WIDEST_M for link in links) or sum(map(cells, links)) > MOST_CELLS else links


def run(case):
    from models import route_conflicts as module

    def report(*arguments, **named):
        # Its names in one order: the reference has another order for a link without length.
        return dict(sorted(module.check_link(*arguments, **named).items()))

    name, *arguments = case
    if name == 'numbers':
        return [getattr(module, item) for item in NAMES]
    if name == 'frame':
        start, end, points, half_width = arguments
        frame = module.LinkFrame(start, end)
        # A strip without a border shows where each corner lies along and across the link.
        return (frame.length, module.strip_hit(frame, points, half_width), [module.strip_hit(frame, [point], math.inf) for point in points],
                module.cells_for_link({'from': dict(start, height=0.), 'to': dict(end, height=0.), 'width_m': 2*half_width}, 1e-3)
                if frame.length < 2000 and abs(start['latitude']) < 60 else None)
    if name == 'check_link':
        link, buildings, decks = arguments
        return module.half_width_of(link), module.cells_for_link(link), report(link, buildings, cleared=decks), report(link, buildings)
    if name == 'request':
        body, buildings = arguments
        links, cleared = read_links(module, body), module.validate_cleared(body)
        if links == TOO_MUCH:
            return links
        return links, cleared, [(module.cells_for_link(link), report(link, buildings, cleared=cleared)) for link in links]
    if name == 'validate_request':
        return read_links(module, *arguments)
    return getattr(module, name)(*arguments)
