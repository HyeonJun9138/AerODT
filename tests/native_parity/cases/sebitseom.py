"""models/sebitseom.py: contact with the three floating islands, and islands of other shapes."""
import math

FIELDS = ('NAME', 'NORTH', 'EAST', 'HEIGHT', 'heading', 'a', 'b', 'profile')
ISLANDS = (
    ('가빛', 213.1, 13.6, 27., 20., 46., 34., ((1.3, .73), (6., .75), (14., .8), (18., .82), (18., .43), (26.5, .45), (27., .4))),
    ('채빛', 293.9, 105.7, 21., 63., 41., 25., ((1.3, .61), (6., .7), (12., .75), (16., .71), (18., .62), (20., .48), (21., .28))),
    ('솔빛', 303.8, 7.4, 13., 35., 25., 21., ((1.3, .72), (6., .75), (10., .74), (12., .62), (13., .53))),
)


def cases(rng, count):
    yield 'numbers'
    while True:
        island = rng.randrange(3)
        name, north, east, height, heading, a, b, profile = ISLANDS[island]
        if rng.random() < .15:
            name, north, east, heading = rng.choice(('가빛', '섬')), rng.uniform(-300, 300), rng.uniform(-300, 300), rng.uniform(-360, 360)
            a, b = rng.uniform(5, 60), rng.uniform(5, 60)
            steps = sorted(rng.choice((1.3, 6., round(rng.uniform(1, 20), 1))) for _ in range(rng.randrange(0, 7)))
            profile = tuple((step, round(rng.uniform(.2, 1.), 2)) for step in steps)
            island = name, north, east, height, heading, a, b, profile
        if rng.random() < .05:
            yield 'scale', island, rng.choice((0., math.pi, -math.pi, rng.uniform(-math.pi, math.pi)))
            continue
        # Round the outline of one height of the profile, mostly.
        angle, reach = rng.uniform(-math.pi, math.pi), rng.choice((rng.uniform(0, 1.3), rng.choice([part[1] for part in profile] or [1.])))
        scale = (1 + .072*math.cos(3*angle) + .046*math.sin(5*angle) if name == '가빛' else 1 + .04*math.sin(2*angle)) * reach
        x, y = scale*math.cos(angle)*a, scale*math.sin(angle)*b
        c, s = math.cos(math.radians(heading)), math.sin(math.radians(heading))
        place = north + x*c + y*s, east + x*s - y*c
        radius = rng.choice((0., .13, .3, .5, 1., rng.uniform(.1, 3.)))
        if rng.random() < .3:  # a rotor that just reaches one of the outlines from here
            radius = beside(rng, rng.choice(gaps(ISLANDS[island] if type(island) is int else island, *place) or [radius]))
        levels = [height, 1.33, *(part[0] for part in profile)]
        bottom = rng.choice((rng.uniform(-1., height + 3), beside(rng, rng.choice(levels) + rng.choice((-1, 1))*radius)))
        top = rng.choice((bottom, bottom + rng.uniform(0., 25.), beside(rng, rng.choice(levels) + rng.choice((-1, 1))*radius)))
        yield island, *place, bottom, top, radius


def gaps(island, north, east):
    """The radii with which a rotor at this place reaches exactly to the pontoon or to a level of the profile."""
    name, north0, east0, _, heading, a, b, profile = island
    dn, de = north - north0, east - east0
    c, s = math.cos(math.radians(heading)), math.sin(math.radians(heading))
    x, y = (dn*c + de*s)/a, (dn*s - de*c)/b
    angle = math.atan2(y, x)
    scale = 1 + .072*math.cos(3*angle) + .046*math.sin(5*angle) if name == '가빛' else 1 + .04*math.sin(2*angle)
    found = [(math.hypot(x, y) - 1)*b, *((math.hypot(x, y) - part[1]*scale)*b for part in profile)]
    return [gap for gap in found if 0 < gap < 5]


def beside(rng, value):
    """The value itself or one of its next neighbours."""
    for _ in range(rng.choice((0, 0, 1, 1, 2))):
        value = math.nextafter(value, rng.choice((-math.inf, math.inf)))
    return value


def run(case):
    from models import sebitseom
    if case == 'numbers':
        return [([getattr(island, name) for name in FIELDS], island.plan_bounds()) for island in sebitseom.ISLANDS]
    named = case[0] == 'scale'
    island = case[1] if named else case[0]
    island = sebitseom.ISLANDS[island] if type(island) is int else sebitseom.Island(*island)
    if named:
        return island.scale(case[2])
    return island.touches(*case[1:]), island.plan_bounds()
