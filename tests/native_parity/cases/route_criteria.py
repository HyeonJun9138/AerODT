"""models/route_criteria.py: turns, legs and curves of a way through the air."""
import math

NAMES = ('CLIMB_END_M', 'CRUISE_END_M', 'SHARPEST_TURN_DEG', 'TURN_RADIUS_M')


def cases(rng, count):
    yield 'numbers', ()
    for turn in (0, .5, .5000001, 1., 30, 39.999, 40, 40.05, 41, 90, 120, 120.05, 121, 180, -3., 1e9):
        yield 'curve_reach_m', (turn,)
        yield 'curve_saves_m', (turn,)
    for places in ([], [(37.5, 127.)], [(37.5, 127.), (37.6, 127.)], [(37.5, 127.)]*4):
        yield 'problems', (places,)
        yield 'turns_along', (places,)
    while True:
        yield rng.choice((a_way, a_way, a_corner))(rng)


def step(rng, place, course, length):
    return (place[0] + length*math.cos(math.radians(course))/111195.,
            place[1] + length*math.sin(math.radians(course))/(111195.*math.cos(math.radians(place[0]))))


def a_way(rng):
    """Legs and turns round the limits, some of them straight on."""
    places, course = [(rng.choice((37.5, -33.9, 0., 64.1)), rng.choice((127., 151.2, -.1, 179.98)))], rng.uniform(0, 360)
    for _ in range(rng.randrange(1, 9)):
        places.append(step(rng, places[-1], course, rng.choice((rng.uniform(100, 4000), rng.uniform(4000, 12000), 800., 1455.9, 1071.8, 1527.9, 0.))))
        course += rng.choice((0., 0., .4, 30., -40., 40.04, 40.06, 120.04, 120.06, 180., rng.uniform(-60, 60), rng.uniform(-180, 180)))
    return rng.choice(('problems', 'curves_along', 'turns_along')), (places,)


def a_corner(rng):
    corner, course = (rng.choice((37.5, -33.9, 0.)), 127.), rng.uniform(0, 360)
    turn = rng.choice((90., 40., 41., 60., 60.1, 119.9, 120.1, 180., 0., rng.uniform(0, 180)))*rng.choice((1, -1))
    before = step(rng, corner, course + 180, rng.choice((2000., 0., rng.uniform(0, 9000))))
    after = step(rng, corner, course + turn, rng.choice((2000., rng.uniform(0, 9000))))
    return 'curve_around', (before, corner, after, *rng.choice(((), (), (rng.uniform(0, 1500),), (rng.uniform(0, 1500), rng.uniform(0, 1500)))))


def run(case):
    from models import route_criteria
    name, arguments = case
    return [getattr(route_criteria, each) for each in NAMES] if name == 'numbers' else getattr(route_criteria, name)(*arguments)
