"""solutions/aam/integrated_operations/mission/manual_surfaces.py: the decks the page draws, checked for the aircraft."""
import math
import random

STRICT_NUMBERS = True  # the start point keeps the numbers of the plan and of the page

LATITUDE_M = 111194.92664455874
ORIGIN = [127, 37, 80]
SQUARE = [[126.999, 36.999], [127.001, 36.999], [127.001, 37.001], [126.999, 37.001]]
DECK = {'id': 'VP012', 'height_m': 80., 'outline': SQUARE}
ODD = (None, True, False, 0, 1, -1, 7.5, '', 'text', '80', [], [1, 2], {}, {'a': 1}, math.nan, math.inf, -math.inf)


def cases(rng, count):
    yield from outlines()
    yield from departures()
    while True:
        yield scene(rng)


def outlines():
    """What the page may send that is no deck, and what is just about one."""
    def decks(*items):
        return 'contact_decks', (list(items), ORIGIN)

    for value in (*ODD, (DECK,), [None], [DECK, None], [(DECK,)], [[DECK]], ['deck'], [DECK]*128, [DECK]*129, [{}], [{'height_m': 80.}], [{'outline': SQUARE}]):
        yield 'contact_decks', (value, ORIGIN)
    for height in (*ODD, -500, -500., math.nextafter(-500., -501.), 10000, 10000., math.nextafter(10000., 10001.), 80, 79.99, 0., -0.):
        yield decks({**DECK, 'height_m': height})
        yield decks(DECK, {**DECK, 'height_m': height})
    for ring in (*ODD, tuple(SQUARE), SQUARE[:2], SQUARE[:3], SQUARE*64, SQUARE*64+SQUARE[:1], [*SQUARE[:3], tuple(SQUARE[3])], [*SQUARE[:3], None],
                 [*SQUARE, SQUARE[0]], list(reversed(SQUARE)), [SQUARE[0], SQUARE[2], SQUARE[1], SQUARE[3]]):
        yield decks({**DECK, 'outline': ring})
    for value in ODD:
        yield decks({**DECK, 'outline': [*SQUARE[:3], value]})
        yield decks({**DECK, 'outline': [*SQUARE[:3], [value, 37.]]})
        yield decks({**DECK, 'outline': [*SQUARE[:3], [127., value]]})
    for point in ([127.], [127., 37., 80.], [127, 37], [136.3, 37.], [138.2617, 37.], [138.263, 37.], [127., 45.99], [127., 45.9932], [127., 45.9934]):
        yield decks({**DECK, 'outline': [*SQUARE[:3], point]})
    # The area: one square metre and ten square kilometres are still decks.
    for side in (.9, .999999, 1., 1.0000001, 1.1, 3162., 3162.27, 3162.28, 3163., 5000.):
        north, east = side/LATITUDE_M, side/(LATITUDE_M*math.cos(math.radians(37)))
        yield decks({**DECK, 'outline': [[127, 37], [127+east, 37], [127+east, 37+north], [127, 37+north]]})
        yield decks({**DECK, 'outline': [[127, 37], [127, 37+north], [127+east, 37+north], [127+east, 37]]})
    for origin in ([127., 37., 80.], (127, 37, 80), [127, 37, 100.5], [0, 0, 0], [127, 90, 0], [127, 37], [127, 37, 80, 1]):
        yield 'contact_decks', ([DECK, {**DECK, 'height_m': 80, 'id': 3}], origin)
    for ring in on_the_limits():
        yield 'contact_decks', ([{**DECK, 'outline': ring}], [0, 0, 0])


def metres(degrees):
    """As the module calculates them from a start point at 0, 0."""
    return degrees*math.pi/180*6371000


def on_the_limits():
    """Outlines whose distance or area is one of the limits, and their neighbours in the last bit."""
    far = 1e6/LATITUDE_M*(1-1e-14)
    while metres(far) < 1e6:
        far = math.nextafter(far, 90)
    for degrees in (math.nextafter(far, 0), far, math.nextafter(far, 90)):
        for sign in (1, -1):
            yield [[0, 0], [.001, 0], [sign*degrees, .000001]]
            yield [[0, 0], [0, .001], [.000001, sign*degrees]]
    def terms(ring):
        points = [(metres(north), metres(east)) for east, north in ring]
        return [a[0]*b[1]-b[0]*a[1] for a, b in zip(points, points[1:]+points[:1])]

    def one_after_the_other(values):
        total = 0.
        for value in values:
            total += value
        return total

    rng, octagon = random.Random(1), ((1, .4), (.4, 1), (-.4, 1), (-1, .4), (-1, -.4), (-.4, -1), (.4, -1), (1, -.4))
    for limit, bits in ((1., 1.1e-16), (1e7, 1.1e-16), (1e7, 2e-8)):
        found = 0
        while found < 6:  # the area lies on this side of the limit when it is added up to the last bit, on that one when it is not
            ring = [[east*rng.uniform(.8, 1.2), north*rng.uniform(.8, 1.2)] for east, north in octagon]
            size = math.sqrt(limit*2/abs(sum(terms(ring))))
            for step in range(-12, 13):
                scale = size*(1+step*bits)
                tried = [[east*scale, north*scale] for east, north in ring]
                exact, plain = abs(sum(terms(tried)))/2, abs(one_after_the_other(terms(tried)))/2
                if exact == limit or (exact <= limit) != (plain <= limit) or bits > 1e-15:
                    yield tried
                    found += 1


def plan_of(point, **request):
    return {'legs': [{'stage': 'gate_out', 'path': [point, [127.0001, 37.0001, 0.]]}], **({'request': request} if request else {})}


def departures():
    here = [127, 37, 0, 'deck:VP012']
    away = {'id': 'VP013', 'height_m': 30, 'outline': [[east+.01, north] for east, north in SQUARE]}
    # Which deck: the name in the plan's first point, else the vertiport of the request, else none.
    for point in (here, here[:3], [127., 37., 12.5, 'deck:VP012'], [127, 37, 0, 'deck:'], [127, 37, 0, 'terrain'], [127, 37, 0, None], [127, 37, 0, 5],
                  [127, 37, 0, 'deck:VP013'], [127, 37, 0, 'deck:vp012'], [127, 37, 0, 'deck:VP012', 'more'], [127, 37], (127, 37, 0, 'deck:VP012')):
        for request in ({}, {'from_vertiport': 'VP012'}, {'from_vertiport': 'VP013'}, {'from_vertiport': None}, {'from_vertiport': ''},
                        {'to_vertiport': 'VP012'}):
            for decks in ([], [DECK], [away, DECK], [DECK, DECK], [away]):
                yield 'departure_surface', (plan_of(point, **request), 98.83935368787957, decks)
    for value in (*ODD, (DECK,), [DECK, None], [DECK, {}], [{**DECK, 'height_m': None}], [{**DECK, 'id': None}], [{**DECK, 'id': 5}],
                  [{**DECK, 'id': ['VP012']}], [{key: item for key, item in DECK.items() if key != 'id'}], [DECK]*129):
        yield 'departure_surface', (plan_of(here), 60, value)
        yield 'departure_surface', (plan_of(here[:3]), 60, value)
    # Two decks with the name, and one with a number that equals the one asked for.
    for identifier, name in ((5, 5), (5, 5.), (5., 5), (1, True), ('5', 5), ('VP012', 'VP012')):
        yield 'departure_surface', (plan_of(here[:3], from_vertiport=identifier), 60, [away, {**DECK, 'id': name}])
    # The height of the deck instead of the one the page sent, in the number it was written with; both count from it.
    for height in (80, 80., 0, -3.25, 10000):
        for altitude in (0, 98.5, -500):
            yield 'departure_surface', (plan_of(here), altitude, [{**away, 'height_m': 12.5}, {**DECK, 'height_m': height}])
    # The start point against the outline: on a side, on a corner, just inside, just outside.
    for east in (0., .001, .0010000001, .0009999999, -.001, -.0010000001, .002):
        for north in (0., .001, .0010000001, .0009999999, -.001, .002):
            yield 'departure_surface', (plan_of([127+east, 37+north, 0, 'deck:VP012']), 60, [DECK])
    # Exactly on a slanted side of a deck, where the last bit decides, and half a metre beside it.
    side = 1/1024
    turned = {**DECK, 'outline': [[127, 37+side], [127+side, 37], [127, 37-side], [127-side, 37]]}
    for step in range(1, 128):
        for beside in (0., .000005, -.000005) if step % 8 == 0 else (0.,):
            east, north = side*step/128, side-side*step/128
            for point in ([127+east+beside, 37+north], [127-east+beside, 37-north]):
                yield 'departure_surface', (plan_of([*point, 0, 'deck:VP012']), 60, [turned])
    legs = [plan_of(here)['legs'][0], plan_of([127.01, 37, 0, 'deck:VP013'])['legs'][0]]
    for order in (legs, legs[::-1]):
        yield 'departure_surface', ({'legs': order}, 60, [away, DECK])
    star = [[127+.001*radius*math.sin(step*math.pi/5), 37+.001*radius*math.cos(step*math.pi/5)] for step in range(10) for radius in ((1, .3)[step % 2],)]
    for east, north in ((0., 0.), (0., .0009), (.0005, .0005), (.0002, 0.), (0., -.0009)):
        yield 'departure_surface', (plan_of([127+east, 37+north, 0, 'deck:VP012']), 60, [{**DECK, 'outline': star}])
    for plan in ({}, {'legs': []}, {'legs': [{}]}, {'legs': [{'path': []}]}, plan_of([127])):
        yield 'departure_surface', (plan, 60, [DECK])


def scene(rng):
    """The decks of a map as the page sends them: turned rectangles and polygons, the aircraft on one of them."""
    latitude, longitude = rng.uniform(33, 39), rng.uniform(124, 131)
    decks = []
    for number in range(rng.choice((1, 2, 5, 28))):
        north, east = (0., 0.) if number == 0 else (rng.uniform(-30000, 30000), rng.uniform(-30000, 30000))
        size, turned, corners = rng.uniform(5, 120), rng.uniform(0, 2*math.pi), rng.choice((4, 4, 4, 3, 8, 40))
        ring = []
        for corner in range(corners):
            angle = turned+2*math.pi*(corner+(rng.uniform(-.3, .3) if corners > 4 else 0))/corners
            ring.append([longitude+(east+size*math.sin(angle))/(LATITUDE_M*math.cos(math.radians(latitude))),
                         latitude+(north+size*math.cos(angle))/LATITUDE_M])
        if rng.random() < .1:
            ring.append(list(ring[0]))
        decks.append({'id': f'VP{number:03d}', 'height_m': rng.choice((rng.uniform(0, 200), rng.randrange(0, 200))), 'outline': ring})
    rng.shuffle(decks)
    altitude = rng.choice((rng.uniform(-5, 300), rng.randrange(0, 300)))
    if rng.random() < .3:
        return 'contact_decks', (decks, [longitude, latitude, altitude])
    beside = rng.choice((0., 0., rng.gauss(0, 60)))
    point = [longitude+beside/88000., latitude+rng.choice((0., rng.gauss(0, 40)))/LATITUDE_M, 0., *rng.choice((('deck:VP000',), ('deck:VP001',), ()))]
    return 'departure_surface', (plan_of(point, **rng.choice(({}, {'from_vertiport': 'VP000'}))), altitude, decks)


def run(case):
    from solutions.aam.integrated_operations.mission import manual_surfaces
    name, arguments = case
    try:
        answer = getattr(manual_surfaces, name)(*arguments)
    except (TypeError, AttributeError) as error:  # not from the page: a plan without the parts every plan has
        return type(error).__name__
    origin, decks = answer if name == 'departure_surface' else (None, answer)
    # The aircraft library and the procedures on the ground take the height as a double, whether 80 or 80.0 was drawn.
    return origin, [(ring, float(down)) for ring, down in decks]
