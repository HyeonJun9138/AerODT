"""mission/scenarios.py: the way of a departure through its gates, and points in, beside and on the edges of outlines."""
import json
import math
from pathlib import Path

PLACES = 'gwangnaru_rotor', 'gwangnaru_runway', 'konkuk_campus', 'places/gwanghwamun_square', 'places/olympic_park', 'places/yeouido_hangang'


def outlines():
    found = []
    for name in PLACES:
        path = Path('data/simulation/drone') / f'{name}.json'
        if path.is_file():
            site = json.loads(path.read_text(encoding='utf-8'))
            found += [item['footprint'] for item in site.get('buildings', [])] + [item['points'] for item in site.get('water', [])]
    return found


def cases(rng, count):
    yield 'numbers',
    yield 'departure_path', None, 20.
    yield 'departure_path', [], 20.
    yield 'departure_path', [{'north_m': 1.}], 20.
    yield 'departure_path', [{'north_m': 1., 'east_m': 4.}], 20.
    yield 'departure_path', [{'east_m': 1., 'altitude_m': 4.}], 20.
    yield 'departure_path', 5, 20.
    yield 'contains', [], 0., 0.
    yield 'distance_to_edge', [], 0., 0.
    known = outlines()
    while True:
        kind = rng.random()
        if kind < .4:
            yield 'departure_path', gates(rng), rng.choice([18, 21.5, rng.uniform(5., 45.)])
            continue
        polygon = rng.choice(known) if known and rng.random() < .3 else outline(rng)
        yield rng.choice(['contains', 'contains', 'distance_to_edge']), polygon, *point(rng, polygon)


def gates(rng):
    places, north, east, heading = [], 0., 0., rng.uniform(-math.pi, math.pi)
    for _ in range(rng.choice([1, 1, 2, 2, 2, 3, 4, 6])):
        if rng.random() < .08:  # two gates at one place, or closer than a metre
            step = rng.choice([0., .3, .999, 1., 1.001])
        else:
            step = rng.choice([rng.uniform(1., 60.), rng.uniform(40., 400.)])
        heading += rng.choice([0., math.radians(6), math.radians(164), math.pi, rng.uniform(-.13, .13), rng.uniform(-3.2, 3.2)])
        north, east = north + step*math.cos(heading), east + step*math.sin(heading)
        gate = {'north_m': north, 'east_m': east, 'altitude_m': rng.choice([0, 14, rng.uniform(2., 60.)])}
        if rng.random() < .15:
            gate = {key: round(value) for key, value in gate.items()}
        places.append(gate)
    return places


def outline(rng):
    corners, turn = [], rng.uniform(0, 6)
    size = rng.randint(1, 9)
    middle = rng.uniform(-80, 80), rng.uniform(-80, 80)
    for index in range(size):
        angle, reach = turn + index*2*math.pi/size, rng.uniform(2, 40)
        corner = middle[0] + reach*math.cos(angle), middle[1] + reach*math.sin(angle)
        if rng.random() < .5:
            corner = round(corner[0]), round(corner[1])
        corners.append(corner if rng.random() < .5 else list(corner))
        if rng.random() < .1:
            corners.append(corners[-1])
    return corners


def point(rng, polygon):
    north, east = rng.choice(polygon)
    other = rng.choice(polygon)
    share = rng.choice([0., 1., .5, rng.random()])
    north, east = north + (other[0] - north)*share, east + (other[1] - east)*share  # on an edge or a diagonal
    if rng.random() < .6:
        north, east = north + rng.gauss(0, 9), east + rng.gauss(0, 9)
    if rng.random() < .1:
        east = rng.choice(polygon)[1]
    return north, east


def run(case):
    from solutions.aam.flight_simulation.mission import scenarios
    name, *arguments = case
    if name == 'numbers':
        return scenarios.GRAVITY_MPS2, scenarios.DEPARTURE_GATE_RADIUS_M
    try:
        return getattr(scenarios, name)(*arguments)
    except TypeError:  # something that is no list: each side has its own words for it
        return 'TypeError'
