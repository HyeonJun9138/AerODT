"""solutions/satellite/mission_simulation/configuration.py: what the calculations read in a run configuration.

The document, its defaults and its limits stay Python. On the reference a case answers with the
values a run takes out of the checked document; in the lane with what the typed reading holds."""
import copy
import json

STRICT_NUMBERS = False
ORBITS = [{'id': f'SAT-{name}', 'plane': plane, 'altitude_km': 500, 'inclination_deg': 97.401808, 'raan_deg': raan, 'phase_deg': phase}
          for name, plane, raan, phase in (('A', 1, 354.591579, 33.677558), ('B', 1, 354.591579, 38.077558), ('C', 2, 357.091579, 35.277558), ('D', 2, 357.091579, 39.677558))]
SEEDS = (20261119, 0, -3, '7', 'seed 한글', 7.0, 0.1, 1e30, -0.0, True, None, 2**62)
# What a run hands on as it was given: these keep the kind of number, and a run writes them into texts it hashes.
KEPT = (('power', 'panel_w'), ('communication', 'isl_capacity_mbps'), ('communication', 'ground_capacity_mbps'), ('communication', 'isl_loss'),
        ('resource', 'storage_mb'), ('observation', 'scene_mb'))


def edges():
    yield {}
    for seed in SEEDS:
        yield {'scenario': {'seed': seed}}
    yield {'constellation': {'layout': 'orbits', 'orbits': ORBITS}}
    yield {'constellation': {'layout': 'orbits', 'orbits': [{**ORBITS[0], 'name': ' 위성 A '}, {**ORBITS[1], 'plane': 60}]}, 'stations': [], 'targets': []}
    yield {'bindings': {'SAT-03': {'kind': 'em', 'host': '192.168.0.21', 'port': 47001}, 'SAT-01': {'kind': 'sw', 'host': '127.0.0.1', 'port': 47002}}}
    # Names, measured values and units are not checked.
    yield {'stations': [{'id': 'GS', 'latitude_deg': 0, 'longitude_deg': 0, 'min_elevation_deg': 0}, {'id': 'GS-2', 'name': 5, 'latitude_deg': 1.5, 'longitude_deg': 0, 'min_elevation_deg': 90}],
           'targets': [{'id': 'TG', 'name': None, 'latitude_deg': 0, 'longitude_deg': 0, 'radius_km': 0, 'colour': 'red'}]}
    yield {'requirements': [{'id': 'R', 'compare': '>=', 'threshold': 1}, {'id': 'R', 'compare': '<=', 'threshold': -.5, 'kpi': 7, 'name': '이름', 'note': [1, {'a': None}]}]}
    yield {'requirements': []}
    for key, value in (('step_s', 0), ('duration_s', 10), ('epoch_utc', 'yesterday')):
        yield {'scenario': {key: value}}


def cases(rng, count):
    yield from edges()
    while True:
        given = {}
        if rng.random() < .7:
            given['scenario'] = {'duration_s': rng.choice((60, 3600, 21600.0, 604800)), 'step_s': rng.choice((1, 5, 2.5, 60)), 'seed': rng.choice((*SEEDS, rng.randrange(10**12), rng.random())),
                                 'epoch_utc': rng.choice(('2026-11-20T00:00:00Z', '2027-04-05T02:00:00Z', '2026-11-20T09:00:00+09:00', '2026-11-20T00:00:00.250', '2026-11-20'))}
        if rng.random() < .7:
            planes = rng.randrange(1, 13)
            given['constellation'] = {'altitude_km': rng.choice((550, 300, 2000, rng.uniform(300, 2000))), 'inclination_deg': rng.choice((0, 53, 180, rng.uniform(0, 180))), 'planes': planes,
                                      'per_plane': rng.randrange(1, 120 // planes + 1), 'phasing': rng.choice((0, 1, .5, 60)), 'raan_spread_deg': rng.choice((1, 180, 360)),
                                      'raan_offset_deg': rng.choice((0, 160, 360.0))}
            if rng.random() < .4:
                given['constellation'].update(layout='orbits', orbits=[{**row, 'plane': rng.randrange(1, 61), 'phase_deg': rng.uniform(0, 360)} for row in rng.sample(ORBITS, rng.randrange(1, 5))])
        for group, extra, high in (('stations', 'min_elevation_deg', 90), ('targets', 'radius_km', 3000)):
            if rng.random() < .5:
                given[group] = [{'id': f'P-{index}', 'name': f'곳 {index}', 'latitude_deg': rng.uniform(-90, 90), 'longitude_deg': rng.choice((-180, 180, rng.uniform(-180, 180))),
                                 extra: rng.choice((0, high, rng.uniform(0, high)))} for index in range(rng.randrange(0, 25))]
        if rng.random() < .6:
            given['parameters'] = {}
            for block, key in rng.sample((('power', 'base_load_w'), ('power', 'battery_wh'), ('power', 'initial_soc'), ('mission', 'analysis_s_per_mb'), ('mission', 'transfer_timeout_s'),
                                          ('observation', 'capture_interval_s'), ('observation', 'min_sun_elevation_deg'), ('communication', 'ground_loss_at_mask'), *KEPT), rng.randrange(1, 9)):
                given['parameters'].setdefault(block, {})[key] = rng.choice((0, 1, 150, 150.0, .5, 1e7, rng.uniform(0, 1e3)))
        yield given


def run(case):
    from solutions.satellite.mission_simulation.configuration import epoch_unix_s, validate
    document = validate(copy.deepcopy(case))
    epoch = epoch_unix_s(document)
    read = reading()
    told = read(document, epoch) if read else by_hand(document, epoch)
    return told, json.dumps([told['parameters'][block][key] for block, key in KEPT])


def reading():
    """The typed reading, or nothing on the reference."""
    import importlib.util
    if importlib.util.find_spec('foundation.native') is None:
        return None
    from foundation.native import load
    return load('configuration').read


def by_hand(document, epoch):
    def text(value):
        return value if isinstance(value, str) else ''
    scenario, shell = document['scenario'], document['constellation']
    keys = ('altitude_km', 'inclination_deg', 'planes', 'per_plane', 'phasing', 'raan_spread_deg', 'raan_offset_deg')
    return {
        'scenario': {'id': scenario['id'], 'epoch_unix_s': epoch, 'duration_s': scenario['duration_s'], 'step_s': scenario['step_s'], 'seed': f'{scenario["seed"]}'},
        'constellation': {'layout': 'orbits', 'orbits': shell['orbits']} if shell['layout'] == 'orbits' else {'layout': 'walker', **{key: shell[key] for key in keys}},
        'stations': [{'id': item['id'], 'name': text(item.get('name')), 'latitude_deg': item['latitude_deg'], 'longitude_deg': item['longitude_deg'],
                      'min_elevation_deg': item['min_elevation_deg']} for item in document['stations']],
        'targets': [{'id': item['id'], 'name': text(item.get('name')), 'latitude_deg': item['latitude_deg'], 'longitude_deg': item['longitude_deg'],
                     'radius_km': item['radius_km']} for item in document['targets']],
        'models': document['models'], 'parameters': document['parameters'], 'bindings': document['bindings'],
        'requirements': [{'id': item['id'], 'kpi': text(item.get('kpi')), 'compare': item['compare'], 'threshold': item['threshold'], 'document': item}
                         for item in document['requirements']]}
