"""solutions/satellite/orbit_design/analysis.py: what a constellation gives, and one observation to be brought down."""
import json

CLUSTER = [{'id': f'SAT-{name}', 'name': f'위성 {name}', 'plane': plane, 'altitude_km': 500, 'inclination_deg': 97.401808, 'raan_deg': raan, 'phase_deg': phase}
           for name, plane, raan, phase in (('A', 1, 354.591579, 33.677558), ('B', 1, 354.591579, 38.077558), ('C', 2, 357.091579, 35.277558), ('D', 2, 357.091579, 39.677558))]
WRONG = ('a ring of ten', None, {'hours': 0}, {'hours': 72.5}, {'hours': True}, {'hours': '6'}, {'hours': None}, {'hours': float('nan')}, {'constellation': {'altitude_km': 50}},
         *({'hours': 1, 'opportunity': value} for value in (None, [], {}, {'target_id': 'unknown'}, {'target_id': 'TG-KOREA', 'light': 'dusk'}, {'target_id': 'TG-KOREA', 'light': 5},
                                                            {'target_id': 'TG-KOREA', 'relay': 'true'}, {'target_id': 'TG-KOREA', 'relay': 1}, {'target_id': 'TG-KOREA', 'station_id': 'unknown'},
                                                            {'target_id': 'TG-KOREA', 'station_id': 3}, {'target_id': 'TG-KOREA', 'more': 1})))


def cases(rng, count):
    for design in WRONG:
        yield 'design', design
    yield 'design', {'hours': 1, 'stations': [], 'targets': [], 'constellation': {'planes': 1, 'per_plane': 1}}
    yield 'design', {'hours': 1, 'opportunity': {'target_id': 'TG-KOREA', 'station_id': None}, 'nonsense': 4}
    for light, relay in (('day', True), ('all', False)):   # large enough to be shared out over threads
        yield 'design', {'hours': 9, 'constellation': {'planes': 5, 'per_plane': 6}, 'opportunity': {'target_id': 'TG-KOREA', 'station_id': 'GS-DAEJEON', 'light': light, 'relay': relay}}
    for relay in (True, False):   # a station the observing satellite never sees by itself
        yield 'design', {'hours': 5, 'constellation': {'planes': 3, 'per_plane': 8, 'inclination_deg': 97.6, 'altitude_km': 1200}, 'parameters': {'communication': {'isl_max_range_km': 12000}},
                         'stations': [{'id': 'GS-FAR', 'name': '먼 곳', 'latitude_deg': 78.2, 'longitude_deg': 15.4, 'min_elevation_deg': 10}],
                         'opportunity': {'target_id': 'TG-KOREA', 'station_id': 'GS-FAR', 'light': 'all', 'relay': relay}}
    while True:
        if rng.random() < .25:
            yield 'window', {'seed': rng.randrange(10**6), 'samples': rng.choice((1, 2, 7, 60)), 'light': rng.choice(('all', 'day', 'night')), 'station': rng.random() < .8}
            continue
        design = {'hours': rng.choice((1, 1.5, 2, 3, 1.0041, 6))}
        if rng.random() < .3:
            design['constellation'] = {'layout': 'orbits', 'orbits': [dict(orbit) for orbit in rng.choice((CLUSTER, CLUSTER[::-1], CLUSTER[:3], CLUSTER[:1], CLUSTER[::2]))]}
        else:
            planes = rng.randrange(1, 5)
            design['constellation'] = {'planes': planes, 'per_plane': rng.randrange(1, 16 // planes + 1), 'altitude_km': rng.choice((550, 1200, 2000.0, 303.3)), 'inclination_deg': rng.choice((0, 53, 97.6)),
                                       'phasing': rng.choice((0, 1, .5)), 'raan_spread_deg': rng.choice((180, 360, 20))}
            if rng.random() < .05:   # shared out over two to four threads
                design['hours'] = rng.choice((9, 11.0041, 13))
                design['constellation'].update(planes=4, per_plane=rng.choice((6, 7, 9)))
        design['scenario'] = {'epoch_utc': rng.choice(('2026-11-20T00:00:00Z', '2027-04-05T02:00:00Z', '2027-06-21T12:00:00Z'))}
        design['stations'] = [{'id': f'GS-{index}', 'name': f'지상국 {index}', 'latitude_deg': rng.uniform(-60, 80), 'longitude_deg': rng.uniform(-180, 180), 'min_elevation_deg': rng.choice((0, 5, 10, 40)),
                               **rng.choice(({}, {'colour': 'red'}, {'count': 'mine'}))} for index in range(rng.randrange(0, 5))]
        design['targets'] = [{'id': f'TG-{index}', 'name': f'대상 {index}', 'latitude_deg': rng.uniform(-60, 60), 'longitude_deg': rng.uniform(-180, 180), 'radius_km': rng.choice((3000, 1500, 200.5, 0))}
                             for index in range(rng.randrange(0, 5))]
        design['parameters'] = {'communication': {'isl_max_range_km': rng.choice((5000, 12000, 300))}, 'observation': {'min_sun_elevation_deg': rng.choice((0, 10, 45))}}
        if design['targets'] and rng.random() < .7:
            design['opportunity'] = {'target_id': rng.choice(design['targets'])['id'], 'light': rng.choice(('all', 'day', 'night')), 'relay': rng.random() < .5}
            if design['stations'] and rng.random() < .85:
                design['opportunity']['station_id'] = rng.choice(design['stations'])['id']
            if rng.random() < .1:
                del design['opportunity'][rng.choice(('light', 'relay'))]
        yield 'design', design


def window(case):
    """The bookkeeping of one observation and the hops over a small network, by hand."""
    import random
    from solutions.satellite.mission_simulation.configuration import default_configuration
    from solutions.satellite.orbit_design.analysis import _Opportunity, _reachable
    rng, config, names = random.Random(case['seed']), default_configuration(), ('A', 'B', 'C', 'D', 'E')
    request = {'target_id': config['targets'][0]['id'], 'light': case['light'], **({'station_id': config['stations'][0]['id']} if case['station'] else {})}
    kept, told = _Opportunity(request, config, case['samples']), []
    for index in range(case['samples']):
        kept.sample(index, {name for name in names if rng.random() < .3}, rng.random() < .5, {name for name in names if rng.random() < .15})
        told.append(kept.report(case['samples'] * 30.0))
    pairs = [(a, b) for a in names for b in names if a < b and rng.random() < .4]
    neighbours = {name: [b if a == name else a for a, b in pairs if name in (a, b)] for name in names}
    hops = _reachable({name for name in names if rng.random() < .3}, neighbours, {pair for pair in pairs if rng.random() < .7})
    return told, sorted(hops.items())


def run(case):
    from solutions.satellite.orbit_design.analysis import analyse
    kind, given = case
    if kind == 'window':
        return window(given)
    found = analyse(given)
    return found, json.dumps(found, ensure_ascii=False)
