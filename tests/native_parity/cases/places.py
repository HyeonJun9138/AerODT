"""mission/places.py: the ground and the roofs beyond a field, and which buildings of a register stand for a landmark."""
import json
import math
from pathlib import Path

PLACES = ('gwangnaru_rotor', 'konkuk_campus', 'places/banpo_hangang', 'places/gwanghwamun_square', 'places/olympic_park',
          'places/ddp', 'places/haneul_park')


def cases(rng, count):
    for name in PLACES:
        yield 'landmarks', name, None
        yield 'landmarks', name, 7
    yield 'landmarks', {}, None
    yield 'landmarks', {'id': 'olympic_park'}, None
    yield 'landmarks', {'id': 'olympic_park', 'buildings': []}, None
    for site in ({}, {'range_m': 200.}, {'range_m': 200., 'origin': {'latitude': 37., 'longitude': 127.}},
                 {'range_m': 200., 'origin': {'latitude': 37., 'orthometric_height_m': 20.}},
                 {'origin': {'latitude': 37., 'longitude': 127., 'orthometric_height_m': 20.}}):
        yield 'surroundings', site, 'none', []
    while True:
        site = {'range_m': rng.choice([220, 220., rng.uniform(50., 900.)]),
                'origin': {'latitude': rng.uniform(-70, 70), 'longitude': rng.uniform(-179, 179),
                           'orthometric_height_m': rng.choice([20, rng.uniform(-3., 400.)])}}
        if rng.random() < .4:
            site['terrain'] = {'spacing_m': 30, 'half_cells': 1, 'rise_m': [[0.]*3]*3}
        questions = []
        for _ in range(8):
            angle = rng.uniform(-math.pi, math.pi)
            distance = site['range_m'] + rng.choice([0., 30., -5., rng.uniform(-60, 0), rng.uniform(0, 31), rng.uniform(0, 31), rng.uniform(0, 4000)])
            questions.append((distance*math.cos(angle), distance*math.sin(angle), rng.uniform(1., 9.)))
        questions.append((float(site['range_m']), 0., 2.))
        yield 'surroundings', site, rng.choice(['none', 'land', 'roofs', 'both', 'both', 'both']), questions


def land(longitude, latitude):
    height = 60*math.sin(longitude*900) + 45*math.cos(latitude*700)
    return None if height > 90 else float('nan') if height < -95 else height


def roofs(latitude, longitude, reach):
    height = 50*math.sin(latitude*1300 + reach) + 30
    return None if height > 72 else float('inf') if height > 68 else height


def run(case):
    from solutions.aam.flight_simulation.mission import places
    kind, site, *rest = case
    if kind == 'landmarks':
        if isinstance(site, str):
            site = json.loads((Path('data/simulation/drone') / f'{site}.json').read_text(encoding='utf-8'))
        if rest[0]:  # the register in another order
            site['buildings'] = site['buildings'][rest[0]:] + site['buildings'][:rest[0]]
        order = {id(roof): index for index, roof in enumerate(site.get('buildings', ()))}
        return [(order[key], shape.NAME, shape.HEIGHT) for key, shape in places.building_shapes(site).items()]
    sources, questions = rest
    asked = []

    def ask(question):
        def answer(*place):
            asked.append(place)
            return question(*place)
        return answer

    area = places.FlightSurroundings(site, elevation_msl=ask(land) if sources in ('land', 'both') else None,
                                     roof_agl=ask(roofs) if sources in ('roofs', 'both') else None)
    return area.radius, [(area.rise(north, east), area.roof(north, east, reach)) for north, east, reach in questions], asked
