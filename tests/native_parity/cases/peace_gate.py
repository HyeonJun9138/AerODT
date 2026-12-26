"""models/peace_gate.py: contact with the World Peace Gate, and the curves its drawn mesh is made from."""
import math

NORTH, EAST, C, S = -37.5, -90.7, math.cos(math.radians(20)), math.sin(math.radians(20))
NUMBERS = ('NAME', 'NORTH', 'EAST', 'C', 'S', 'HALF_LENGTH', 'HALF_WIDTH', 'HEIGHT', 'AISLE', 'PIER_EDGE', 'SIDE_OPENING',
           'SIDE_CLEARANCE', 'BEAM_IN', 'BEAM_OUT', 'BEAM_BOTTOM', 'BEAM_TOP', 'HEARTH_RADIUS', 'HEARTH_HEIGHT')
TURN = (18.5**2 + 9**2)/18  # past this the curve of the eaves has no width


def cases(rng, count):
    yield 'numbers'
    while True:
        if rng.random() < .15:
            y = rng.choice((0., 18.5, -18.5, 22, TURN, -TURN, 23.6, -30, rng.uniform(-18.5, 18.5), rng.uniform(-25, 25)))
            yield rng.choice(('edge', 'soffit', 'crown')), y
            continue
        if rng.random() < .03:  # over the middle of the hearth, exactly as high as it reaches
            radius = rng.choice((0., .13, 1., rng.uniform(.1, 4.)))
            bottom = beside(rng, .92 + radius)
            yield NORTH, EAST, bottom, bottom, radius
            continue
        if rng.random() < .03:  # under the lowest part of the roof, beside the piers: only the roof's own curve decides
            radius = rng.choice((0., .13, .3, 1., rng.uniform(.1, 3.)))
            x, y = rng.uniform(9. + radius, 21.), rng.uniform(-1.5, 1.5)*max(radius, .3)
            near = max(0., abs(y) - radius)
            top = beside(rng, 15.2 + 7.45*(near/18.5)**2 - radius + rng.choice((0., 0., .001, .005, -.001)))
            yield NORTH - x*C + y*S, EAST + x*S + y*C, top - rng.choice((0., 2.)), top, radius
            continue
        part = rng.randrange(6)
        x, y = ((rng.uniform(0, 34), rng.uniform(0, 22)), (rng.uniform(0, 5), rng.uniform(6, 13)), (rng.uniform(3, 10), rng.uniform(4, 9)),
                (rng.gauss(0, 1.5), rng.gauss(0, 1.5)), (rng.uniform(20, 33), rng.uniform(0, 20)), (rng.uniform(4, 32), rng.uniform(17, 20)))[part]
        x, y = x*rng.choice((-1, 1)), y*rng.choice((-1, 1))
        north, east = NORTH - x*C + y*S, EAST + x*S + y*C
        dn, de = north - NORTH, east - EAST
        x, y = abs(de*S - dn*C), abs(de*C + dn*S)  # as the calculation sees them
        radius = rng.choice((0., .13, .3, .5, 1., rng.uniform(.1, 3.)))
        if rng.random() < .5:  # a rotor that just reaches a limit from here
            gaps = [y - 18.5, 18.5 - y, x - 31., x - 4.2, 4.2 - x, x - 8.85, 8.1 - y, y - 11.2, 7.5 - y, math.hypot(x, y) - 1.86, y, eaves_from(x, y)]
            radius = beside(rng, rng.choice([gap for gap in gaps if 0 < gap < 4] or [radius]))
        levels = heights(x, y, radius)
        bottom = rng.choice((rng.uniform(-1., 26.), rng.uniform(*rng.sample(levels, 2)), beside(rng, rng.choice(levels))))
        top = rng.choice((bottom, bottom, bottom + rng.uniform(0., 25.), beside(rng, rng.choice(levels))))
        yield north, east, bottom, top, radius


def eaves_from(x, y):
    """The radius of a rotor that just reaches the outer eaves, which are further out the further it reaches along them."""
    radius = 0.
    for _ in range(60):
        far = min(18.5, y + max(0., radius))
        turn = (18.5**2 + 9**2)/18
        radius = x - (22 + turn - math.sqrt(turn**2 - far**2))
    return radius


def heights(x, y, radius):
    """The heights at which an answer changes over this point."""
    near, far = max(0., y - radius), min(18.5, y + radius)
    return [24. + radius, .92 + radius, 15.1 - radius, 18.65 + radius, 9.4 - radius, 18.25 + (24. - 18.25)*(far/18.5)**2 + radius,
            15.2 + 7.45*(near/18.5)**2 - radius]


def beside(rng, value):
    """The value itself or one of its next neighbours."""
    for _ in range(rng.choice((0, 0, 1, 1, 2))):
        value = math.nextafter(value, rng.choice((-math.inf, math.inf)))
    return value


def run(case):
    from models import peace_gate
    if case == 'numbers':
        return [getattr(peace_gate, name) for name in NUMBERS]
    if len(case) == 2:
        return getattr(peace_gate, case[0])(case[1])
    return peace_gate.touches(*case)
