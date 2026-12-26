"""models/gwanghwamun.py: contact with the palace gate, its three passages and the two galleries above the wall."""
import math

NORTH, EAST, HEIGHT, PARAPET = 282.3, 12., 19.5, 7.94
WIDTH, DEPTH = 14.9, 6.4
ARCHES = ((-8.3, 2.9, 1.85), (0., 3.35, 2.23), (8.3, 2.9, 1.85))
STOREYS = ((10.8, 4.05, 7.28, 11.5, 2.12), (9.6, 3.05, 12.45, 15.94, 3.05))
RIDGE_END = 9.6 + 2.2 - (3.05 + 2.25) + .4
NUMBERS = ('NAME', 'NORTH', 'EAST', 'HEIGHT', 'HALF_WIDTH', 'HALF_DEPTH', 'ARCHES', 'STOREYS', 'OVERHANG_X', 'OVERHANG_Y')


def cases(rng, count):
    yield 'numbers'
    while True:
        if rng.random() < .1:
            yield at_a_gallery(rng)
            continue
        x, y = rng.uniform(-WIDTH - 4, WIDTH + 4), rng.uniform(-DEPTH - 4, DEPTH + 4)
        if rng.random() < .5:
            center, _, half = rng.choice(ARCHES)
            x = center + rng.uniform(-1.1, 1.1)*half
        elif rng.random() < .4:
            width, depth, *_ = rng.choice(STOREYS)
            x, y = rng.uniform(-1.4, 1.4)*width, rng.choice((0., rng.gauss(0, .3), rng.uniform(-1.8, 1.8)*depth))
        north, east = NORTH + y, EAST + x
        x, y = east - EAST, north - NORTH  # as the calculation sees them
        radius = rng.choice((0., .13, .3, .5, 1., rng.uniform(.1, 3.)))
        if rng.random() < .5:  # a rotor that just reaches a limit from here
            radius = beside(rng, rng.choice([gap for gap in limits(abs(x), abs(y), x) if 0 < gap < 4] or [radius]))
        levels = heights(x, y, radius)
        bottom = rng.choice((rng.uniform(-1., 23.), rng.uniform(*rng.sample(levels, 2)), beside(rng, rng.choice(levels))))
        top = rng.choice((bottom, bottom, bottom + rng.uniform(0., 25.), beside(rng, rng.choice(levels))))
        yield north, east, bottom, top, radius


def at_a_gallery(rng):
    """Beside the wall of a gallery, above everything below it and under its eaves: only the wall decides."""
    storey = rng.randrange(2)
    width, depth, *_ = STOREYS[storey]
    radius = rng.choice((0., .13, .3))
    if rng.random() < .3:  # at the end of the upper ridge, higher than the roof slopes there
        x = RIDGE_END + radius + beside(rng, rng.choice((0., 2e-4, -2e-4)))
        return NORTH + rng.uniform(-.2, .2), EAST + rng.choice((-1, 1))*x, *[rng.uniform(18.8, 19.4) + radius]*2, radius
    level = rng.uniform(*((7.95 + radius, 10.49 - radius), (12.7 + radius, 14.9 - radius))[storey])
    away = beside(rng, rng.choice((0., 5e-4, -5e-4)))
    x, y = ((width + .3 + radius + away, rng.uniform(0, depth)) if rng.random() < .5 else (rng.uniform(0, width), depth + .31 + radius + away))
    return NORTH + rng.choice((-1, 1))*y, EAST + rng.choice((-1, 1))*x, level, level, radius


def limits(x, y, across):
    """How far a point is from each limit of the plan."""
    found = [x - WIDTH, y - DEPTH, y - .26]
    for center, _, half in ARCHES:
        found.append(half - abs(across - center))
    for width, depth, *_ in STOREYS:
        rx, ry = width + 2.2, depth + 2.25
        found += [x - width - .3, y - depth - .31, x - rx, y - ry, x - (rx - ry + .4)]
    return found


def heights(x, y, radius):
    """The heights at which an answer changes over this point."""
    found = [HEIGHT + radius, PARAPET + radius]
    for center, spring, half in ARCHES:
        reach = abs(x - center) + radius
        if reach < half:
            found.append(spring + math.sqrt(half**2 - reach**2) - radius)
    x, y = max(0., abs(x) - radius), max(0., abs(y) - radius)
    for width, depth, floor, eaves, rise in STOREYS:
        rx, ry = width + 2.2, depth + 2.25
        t = min(rx - x, ry - y)/ry
        found += [floor - radius, eaves + radius, eaves - 1. - radius, eaves + rise + .51 + radius,
                  eaves + .88*(1 - t) + rise*(.37*t + .63*t*t) + radius]
    return found


def beside(rng, value):
    """The value itself or one of its next neighbours."""
    for _ in range(rng.choice((0, 0, 1, 1, 2))):
        value = math.nextafter(value, rng.choice((-math.inf, math.inf)))
    return value


def run(case):
    from models import gwanghwamun
    if case == 'numbers':
        return [getattr(gwanghwamun, name) for name in NUMBERS]
    return gwanghwamun.touches(*case)
