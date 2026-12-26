"""models/terminal_plan.py: the fit-out of a terminal floor, on the floors of generated decks and on made-up ones."""
import math

STRICT_NUMBERS = True  # the JSON text of a compiled deck is hashed, so -0.0 is not 0.0 here


def cases(rng, count):
    yield from captured()  # the decks installed in the operator's program
    yield from special()
    while True:
        what = rng.random()
        if what < .3:
            yield 'plan', deck_floor(rng)
        elif what < .65:
            yield 'plan', made_floor(rng)
        elif what < .85:
            yield 'plan', floor_on_halves(rng)
        else:
            yield geometry(rng)


def special():
    square = [[-40.0, -30.0], [40.0, -30.0], [40.0, 30.0], [-40.0, 30.0]]
    stairs = [core(index, x, y) for index, (x, y) in enumerate(((-25.0, 12.0), (0.0, 12.0), (25.0, 12.0)), start=1)]
    yield 'plan', (None, [], 0)
    yield 'plan', ([], [], 0)
    yield 'plan', ([[0, 0], [1, 0]], [], 0)
    yield 'plan', ([[-6, -6], [6, -6], [6, 6], [-6, 6]], [], 0)
    yield 'plan', ([[5.0, 5.0]] * 4, [], 0)
    yield 'plan', (square, stairs, None)
    yield 'plan', (tuple(map(tuple, square)), tuple(stairs), 0)
    # The operator's Yeouido: a stair twelve metres from the middle of the entrance wall.
    turned = [[-90, 30], [3, -96], [90, -30], [-3, 96]]
    blocker = dict(id='B1', gate='G1', charger='C1', size_m=[2.6, 3.6], height_m=2.8, center_m=[-45.0, -33.0])
    yield 'plan', (turned, [], 53)
    yield 'plan', (turned, [blocker], 53)
    yield 'plan', (square, [core(1, 0.0, 0.0)], 0)  # a stair in the very middle faces nowhere
    yield 'plan', (square, [core(1, 0.0, 12.0), core(2, 0.0, 12.0)], 180.0)  # two at one place
    yield 'plan', ([[-40.0, 0.0], [40.0, 0.0], [-40.0, 0.0], [40.0, 0.0]], [], 0)  # a floor with no width
    yield 'plan', ([*square, square[-1]], stairs, 90)  # a corner written twice
    yield 'plan', ([*square, [math.nan] * 2], stairs, 0)  # a corner nobody knows: a hall, but no wall for the shops
    # Stairs over the whole floor leave no place for a hall; more lanes than a hall is wide leave no wall.
    yield 'plan', (square, [core(k, -38.0 + 7.0 * (k % 12), -28.0 + 7.0 * (k // 12)) for k in range(108)], 0)
    wide = [[-150.0, -110.0], [150.0, -110.0], [150.0, 110.0], [-150.0, 110.0]]
    yield 'plan', (wide, [core(k, -140.0 + 14.0 * (k % 21), 40.0 + 14.0 * (k // 21)) for k in range(48)], 0)
    yield 'plan', ([[-13.0, -40.0], [13.0, -40.0], [13.0, 40.0], [-13.0, 40.0]],
                   [core(k, -11.0 + 5.5 * (k % 5), 4.0 + 5.0 * (k // 5)) for k in range(35)], 0)
    for missing in ('center_m', 'size_m', 'id', 'gate'):
        yield 'plan', (square, [stairs[0], {key: value for key, value in stairs[1].items() if key != missing}], 0)
    yield from limits(square, stairs)


def limits(square, stairs):
    """Where a number decides: on it, and one float or one millimetre beside it."""
    for back in (.5, .499, .501):  # a corner that far behind the front is part of the entrance wall, or is not
        yield 'plan', ([[-40.0, -30.0], [20.0, -30.0], [40.0, -30.0 + back], *square[2:]], stairs, 0)
    for x in (1e-9, math.nextafter(1e-9, 1), .25):  # a stair so near the middle that it faces nowhere, or faces it
        yield 'plan', (square, [core(1, x, 0.0)], 0)
    for y in (-5.2, -5.201, -5.199):  # the place kept clear round a stair touches the hall
        yield 'plan', (square, [core(1, 0.0, y)], 0)
    # Only the very last place is free: for a hall beside a block 88 m wide, for a lounge behind its stair.
    yield 'plan', ([[-100.0, -75.0], [100.0, -75.0], [100.0, 75.0], [-100.0, 75.0]], [core(1, 0.0, -31.0, (84.0, 84.0))], 0)
    yield 'plan', ([[-80.0, -30.0], [80.0, -30.0], [80.0, 30.0], [-80.0, 30.0]],
                   [core(1, 0.0, 20.0), core(2, 0.0, -2.5, (40.0, 40.0)), core(3, 5.4, 24.5), core(4, -5.4, 24.5)], 0)
    # An hourglass: its two halves run opposite ways round, so it has no area and yet has room.
    for top in (100.0, 100.001, 99.999):
        yield 'plan', ([[-100.0, -100.0], [100.0, -100.0], [-top, 100.0], [top, 100.0]], [core(1, 20.0, -60.0)], 0)
    yield 'plan', (unit_at_a_corner(), [], 180)
    # The last shop stands at the very end of the walk round the walls, 7e-15 m behind the last wall. (That corner points into
    # the floor, in any other a shop does not fit, and the stair covers every place before it.)
    end = [[29.189, 12.291], [29.189, 35.23500000000008], [0.0, 35.23500000000008], [0.0, 0.0], [68.765, 0.0], [68.765, 12.291]]
    yield 'plan', (end, [core(1, 69.189, 12.291, (62.0, 60.0))], 90)
    # Benches down the whole length of a floor that is narrow and turned.
    steep, flat = math.sin(math.radians(60)), .5
    strip = [[along * flat - across * steep, along * steep + across * flat]
             for along, across in ((-95.0, -14.0), (95.0, -14.0), (95.0, 14.0), (-95.0, 14.0))]
    for turned in (30, 210):
        yield 'plan', (strip, [core(k, 500.0, 20.0 * k) for k in range(9)], turned)
    for turned in (-90, 450, 1e5, True, False):
        yield 'plan', (square, stairs, turned)
    for name in ('', 'T', '계단3', 'é1', 'T10'):
        yield 'plan', (square, [dict(stairs[0], id=name, gate=''), stairs[1]], 0)


def unit_at_a_corner():
    """A floor on which an eighth of the way round, the place of the first shop, is exactly the end of the first wall."""
    height = 60.0
    while True:
        ring = [[0.0, 0.0], [35.0, -1.0], [80.0, 0.0], [80.0, height], [0.0, height]]
        lengths = [math.dist(ring[i], ring[(i + 1) % 5]) for i in range(5)]
        missing = 8 * lengths[0] - sum(lengths)
        if not missing:
            return ring
        height = height + missing / 2 if abs(missing) > 1e-12 else math.nextafter(height, math.copysign(1e9, missing))


def core(number, x, y, size=(2.6, 3.6)):
    return dict(id=f'T{number}', boarding=f'B{number}', gate=f'G{number}', charger=f'C{number}', center_m=[x, y],
                size_m=list(size), deck_height_m=2.8, landing_m=[x, y], deck_exit_m=[x, y])


def deck_floor(rng):
    """The storey under a deck of any arrangement, as `vertiport_layout` hands it over."""
    from models import vertiport_layout
    fatos = [dict(role=rng.choice(('takeoff', 'landing', 'both')), side=rng.choice(('front', 'back', 'left', 'right')))
             for _ in range(rng.randrange(1, 6))]
    layout = vertiport_layout.generate_layout(vertiport_layout.validate_definition(dict(
        name='시험', latitude=37.5, longitude=127.0, pattern=rng.choice(tuple(vertiport_layout.PATTERNS)), fatos=fatos,
        heading_deg=heading(rng), gates=rng.randrange(1, 21), vehicle_class='custom', vehicle_d_m=round(rng.uniform(6, 20), 1),
        platform_height_m=rng.choice((6.0, 20, 35.0)))))
    storey = layout['terminal']
    return storey['outline_m'], storey['cores'], layout['frame']['heading_deg']


def heading(rng):
    return rng.choice((0, 0.0, 53, 90.0, 180, 270, 360.0, 45.0, rng.randrange(0, 360), rng.uniform(0, 360)))


def made_floor(rng):
    """A convex floor of any outline and winding, turned whichever way, with stairs scattered over it."""
    width, depth = rng.uniform(16, 210), rng.uniform(16, 150)
    middle = rng.choice(((0.0, 0.0), (rng.uniform(-80, 80), rng.uniform(-80, 80))))
    turn = math.radians(rng.choice((0.0, 0.0, 90.0, 45.0, rng.uniform(0, 360))))
    shape = rng.random()
    if shape < .5:
        ring = [(-width / 2, -depth / 2), (width / 2, -depth / 2), (width / 2, depth / 2), (-width / 2, depth / 2)]
    elif shape < .7:
        ring = [(width / 2 * math.cos(math.tau * k / 128), width / 2 * math.sin(math.tau * k / 128)) for k in range(128)]
    else:
        angles = sorted(rng.uniform(0, math.tau) for _ in range(rng.randrange(3, 9)))
        ring = [(width / 2 * math.cos(angle), depth / 2 * math.sin(angle)) for angle in angles]
    if rng.random() < .3:
        ring.reverse()
    digits = rng.choice((3, 3, 3, 9))
    whole = rng.random() < .1

    def place(x, y):
        x, y = (middle[0] + x * math.cos(turn) - y * math.sin(turn), middle[1] + x * math.sin(turn) + y * math.cos(turn))
        return [int(x), int(y)] if whole else [round(x, digits), round(y, digits)]

    size = rng.choice(((2.6, 3.6), (2.6, 3.6), (3.6, 2.6), (rng.uniform(1, 9), rng.uniform(1, 9))))
    stairs = [core(number, *place(rng.uniform(-.48, .48) * width, rng.uniform(-.48, .48) * depth), size)
              for number in range(1, rng.choice((1, 2, 5, 9, 13, 21, 30)))]
    return [place(*point) for point in ring], stairs, rng.choice((heading(rng), math.degrees(turn)))


def floor_on_halves(rng):
    """Walls, middle and stairs on halves of a millimetre, along the axes or the sides of a 3-4-5 triangle: there the last bit
    of a sum decides which way a coordinate is rounded, so every formula has to add in the old order."""
    east, north = rng.choice(((5, 0), (0, 5), (3, 4), (-4, 3)))
    start = rng.randrange(-20000, 20000), rng.randrange(-20000, 20000)

    def place(along, across):  # in steps of 2.5 mm, which are whole halves of a millimetre on both axes
        return [(start[0] + along * east - across * north) / 2000, (start[1] + along * north + across * east) / 2000]

    width, depth = 2 * rng.randrange(5000, 36000), 2 * rng.randrange(5000, 24000)
    ring = [place(0, 0), place(width, 0), place(width, depth), place(0, depth)]
    if rng.random() < .3:
        ring.reverse()
    stairs = []
    for number in range(1, rng.choice((1, 3, 5, 9, 10))):
        along, across = rng.randrange(width), rng.randrange(depth)
        if rng.random() < .6:  # straight to one side of the middle, so that its lounge stands on the axes too
            along, across = rng.choice(((width // 2, across), (along, depth // 2)))
        stairs.append(core(number, *place(along, across), rng.choice(((3.0, 4.0), (3.0, 4.0), (2.6, 3.6)))))
    return ring, stairs, math.degrees(math.atan2(-north, east)) + rng.choice((0, 0, 90, 180, 270))


def geometry(rng):
    """What the tests ask of a floor: whether a point is on it, a rectangle on it, and whether two rings meet."""
    ring = made_floor(rng)[0]
    along = rng.uniform(0, math.tau)
    centre, size = (rng.uniform(-60, 60), rng.uniform(-60, 60)), (rng.uniform(0, 40), rng.uniform(0, 40))
    rectangle = 'rectangle', (centre, (math.cos(along), math.sin(along)), size)
    near = (centre[0] + rng.uniform(-40, 40), centre[1] + rng.uniform(-40, 40))
    return rng.choice((
        rectangle, ('rectangle', ((10, 20), rng.choice(((1, 0), (0, 1), (-1, 0))), (4, 6))),
        ('inside', (ring, [*ring, *([rng.uniform(-110, 110), rng.uniform(-80, 80)] for _ in range(20))])),
        ('meet', (rectangle[1], (near, (math.cos(along * 3), math.sin(along * 3)), size), rng.choice((0.0, 1.2, 2.4)))),
        ('meet', (((0, 0), (1, 0), (10, 10)), ((10 + rng.choice((0, 1.2, 2.4, 1.2 + 1e-9, 1.2 - 1e-9)), 0), (1, 0), (10, 10)),
                  rng.choice((0.0, 1.2, 2.4))))))


def run(case):
    from models import terminal_plan
    name, arguments = case
    if name == 'plan':
        return terminal_plan.plan(*arguments)
    if name == 'rectangle':
        return terminal_plan._rect(*arguments)
    if name == 'inside':
        ring, points = arguments
        inside = terminal_plan._contains(ring)
        return [inside(point) for point in points]
    first, second, gap = arguments
    first, second = terminal_plan._rect(*first), terminal_plan._rect(*second)
    return terminal_plan._overlap(first, second), terminal_plan._overlap(second, tuple(map(tuple, first)), gap)
