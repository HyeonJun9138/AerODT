"""solutions/satellite/mission_simulation/standin_models.py: the five stand-in models, asked in the order a run asks them.

Two of them remember what they answered (when a target was last imaged, when a satellite next sees
the ground) and answer differently for it, so a case is a stretch of a run and not one question."""
import copy
import json
import math

EPOCH_S = 1795132800.0
CLUSTER = [{'id': f'SAT-{name}', 'name': name, 'plane': plane, 'altitude_km': 500, 'inclination_deg': 97.401808, 'raan_deg': raan, 'phase_deg': phase}
           for name, plane, raan, phase in (('A', 1, 354.591579, 33.677558), ('B', 1, 354.591579, 38.077558),
                                            ('C', 2, 357.091579, 35.277558), ('D', 2, 357.091579, 39.677558))]
DEFAULT = {
    'scenario': {'seed': 20261119},
    'constellation': {'altitude_km': 550, 'inclination_deg': 53, 'planes': 3, 'per_plane': 10, 'phasing': 1, 'raan_spread_deg': 360,
                      'raan_offset_deg': 160, 'layout': 'walker', 'orbits': []},
    'stations': [{'id': 'GS-DAEJEON', 'name': '대전', 'latitude_deg': 36.37, 'longitude_deg': 127.36, 'min_elevation_deg': 10},
                 {'id': 'GS-JEJU', 'name': '제주', 'latitude_deg': 33.39, 'longitude_deg': 126.50, 'min_elevation_deg': 10},
                 {'id': 'GS-SVALBARD', 'name': '스발바르', 'latitude_deg': 78.23, 'longitude_deg': 15.39, 'min_elevation_deg': 10}],
    'targets': [{'id': 'TG-KOREA', 'name': '한반도', 'latitude_deg': 36.5, 'longitude_deg': 127.8, 'radius_km': 450},
                {'id': 'TG-PACIFIC', 'name': '서태평양', 'latitude_deg': 20.0, 'longitude_deg': 140.0, 'radius_km': 600}],
    'parameters': {
        'power': {'panel_w': 120.0, 'base_load_w': 35.0, 'compute_load_w': 45.0, 'transmit_load_w': 25.0, 'battery_wh': 160.0, 'initial_soc': 0.8},
        'communication': {'isl_max_range_km': 5500.0, 'isl_capacity_mbps': 200.0, 'ground_capacity_mbps': 120.0, 'isl_loss': 0.002,
                          'ground_loss_at_mask': 0.12},
        'resource': {'storage_mb': 4000.0},
        'mission': {'analysis_s_per_mb': 0.25, 'transfer_timeout_s': 60.0},
        'observation': {'capture_interval_s': 20.0, 'scene_mb': 150.0, 'min_sun_elevation_deg': 5.0}}}


def changed(**parts):
    """The default configuration with some of it replaced: {'power.battery_wh': 0} or a whole part."""
    config = copy.deepcopy(DEFAULT)
    for name, value in parts.items():
        group, _, key = name.partition('__')
        if key:
            config['parameters'][group][key] = value
        else:
            config[group] = value
    return config


def edges():
    steps = [{'time_s': 5.0 * index, 'step_s': 5.0, 'ask': ['SAT-01', 'SAT-07']} for index in range(4)]
    few, small = [{**step, 'ask': ['SAT-01']} for step in steps], {**DEFAULT['constellation'], 'planes': 2, 'per_plane': 2}
    yield DEFAULT, EPOCH_S, steps
    for time in (math.inf, -math.inf, math.nan):  # a time without end is an error and not a search without end
        yield changed(constellation=small), EPOCH_S, [{**few[0], 'time_s': time}]
    # Images are taken at once: the first satellites stand over Korea and it is morning there.
    yield changed(targets=[{'id': 'T', 'latitude_deg': 0, 'longitude_deg': 0, 'radius_km': 20000}], observation__min_sun_elevation_deg=-90), EPOCH_S, steps
    everywhere = {'targets': [{'id': 'T', 'latitude_deg': 0, 'longitude_deg': 0, 'radius_km': 20037.6}], 'observation__min_sun_elevation_deg': -90}
    yield changed(constellation=small, **everywhere), EPOCH_S, [{**few[0], 'time_s': at} for at in (-60.0, -0.0, 19.999999999999996, 40.0)]
    for name, value in (('power__battery_wh', 0), ('power__battery_wh', 0.0), ('observation__capture_interval_s', 0), ('observation__capture_interval_s', 0.0)):
        yield changed(constellation=small, **everywhere, **{name: value}), EPOCH_S, few[:2]
    for group, key in (('power', 'base_load_w'), ('power', 'battery_wh'), ('communication', 'isl_max_range_km'), ('resource', 'storage_mb'),
                       ('mission', 'analysis_s_per_mb'), ('observation', 'min_sun_elevation_deg')):
        config = changed(constellation=small)
        del config['parameters'][group][key]
        yield config, EPOCH_S, few[:1]
    for group, key in (('stations', 'id'), ('stations', 'latitude_deg'), ('stations', 'longitude_deg'), ('stations', 'min_elevation_deg'),
                       ('targets', 'latitude_deg'), ('targets', 'longitude_deg')):
        config = changed(constellation=small)
        del config[group][0][key]
        yield config, EPOCH_S, few[:1]
    for group in ('power', 'communication', 'resource', 'mission', 'observation'):
        config = changed(constellation=small)
        del config['parameters'][group]
        yield config, EPOCH_S, few[:1]
    for part in ('stations', 'targets', 'scenario', 'parameters'):
        config = changed(constellation=small)
        del config[part]
        yield config, EPOCH_S, few[:1]
    yield changed(stations=[], targets=[]), EPOCH_S, steps
    yield changed(constellation={**DEFAULT['constellation'], 'planes': 0}), EPOCH_S, few[:1]
    yield changed(constellation={**DEFAULT['constellation'], 'planes': 1, 'per_plane': 1}), EPOCH_S, [{**steps[0], 'ask': ['SAT-01']}]
    yield changed(constellation=small), EPOCH_S, [{**steps[0], 'ask': ['SAT-99']}]
    yield changed(constellation=small), EPOCH_S, [{**steps[0], 'state_of': 'SAT-99'}]
    yield changed(constellation=small), EPOCH_S, [{**steps[0], 'without': ['SAT-03'], 'links_without': True}]
    # Nothing comes into view: asked again only after half the horizon, and earlier times are searched as well.
    far = [{'id': 'GS-POLE', 'latitude_deg': 90, 'longitude_deg': 0, 'min_elevation_deg': 60}]
    asked = [{'time_s': at, 'step_s': 5.0, 'ask': ['SAT-01'], 'reach': reach} for at, reach in (
        (0.0, {}), (5000.0, {}), (5400.0, {}), (5401.0, {'horizon_s': 100.0}), (5450.0, {}), (5451.0, {'horizon_s': 0.0}), (5451.0, {'step_s': 60.0}))]
    yield changed(constellation=small, stations=far), EPOCH_S, asked
    yield changed(constellation=small), EPOCH_S, [{**step, 'ask': ['SAT-01', 'SAT-02']} for step in asked]
    # No contact for three hours, one an hour later: found by whoever asks when half of the three has passed, not before. Half of an
    # odd stretch is not a whole second.
    late = [{'id': 'GS-LATE', 'latitude_deg': 36, 'longitude_deg': 75, 'min_elevation_deg': 10}]
    for asked in (((0.0, {}), (5399.75, {}), (5400.0, {})), ((0.0, {'horizon_s': 10801.0}), (5400.25, {}), (5400.5, {}))):
        yield changed(constellation=small, stations=late), EPOCH_S, [{'time_s': at, 'step_s': 5.0, 'ask': ['SAT-01'], 'reach': reach} for at, reach in asked]
    # Distances that lie exactly between two rounded ones: 3.25 km between satellites, 550.25 km straight up.
    above = {'SAT-01': [6928387.0, 0.0, 0.0], 'SAT-02': [6928387.0, 3250.0, 0.0], 'SAT-03': [6928387.0, 0.0, 4750.0], 'SAT-04': [-6928387.0, 0.0, 0.0]}
    yield changed(constellation=small, stations=[{'id': 'GS-ZERO', 'latitude_deg': 0, 'longitude_deg': 0, 'min_elevation_deg': 10}]), EPOCH_S, \
        [{**steps[0], 'ask': [], 'made': above}]
    # The close cluster, and a grid with places nobody fills.
    yield changed(constellation={**small, 'layout': 'orbits', 'orbits': CLUSTER}), EPOCH_S, [{**step, 'ask': ['SAT-A', 'SAT-D']} for step in steps]
    gaps = [{**CLUSTER[0], 'id': 'P'}, {**CLUSTER[1], 'id': 'Q', 'plane': 4}, {**CLUSTER[2], 'id': 'R', 'plane': 5}, {**CLUSTER[3], 'id': 'S', 'plane': 5}]
    yield changed(constellation={**small, 'layout': 'orbits', 'orbits': gaps}), EPOCH_S, [{**steps[0], 'ask': ['P']}]


def number(rng, *choices, low=0.0, high=1.0):
    return rng.choice((*choices, rng.uniform(low, high)))


def configuration(rng):
    if rng.random() < .3:
        orbits = [{**row, 'id': f'{row["id"]}{index}'} for index in range(rng.randrange(1, 3)) for row in CLUSTER]
        for item in orbits:
            item.update(plane=rng.randrange(1, 5), phase_deg=rng.choice((item['phase_deg'], rng.uniform(0, 360))), altitude_km=rng.choice((500, 550.5)))
        shell = {**DEFAULT['constellation'], 'layout': 'orbits', 'orbits': rng.sample(orbits, rng.randrange(1, len(orbits) + 1))}
    else:
        planes = rng.randrange(1, 5)
        shell = {**DEFAULT['constellation'], 'planes': planes, 'per_plane': rng.randrange(1, 13 // planes + 1),
                 'altitude_km': number(rng, 550, 500.5, low=300, high=2000), 'inclination_deg': number(rng, 53, 97.6, low=0, high=180),
                 'phasing': rng.choice((0, 1, 2, .5)), 'raan_offset_deg': number(rng, 0, 160, high=360)}
    stations = [{'id': f'GS-{index}', 'name': '지상국', 'latitude_deg': number(rng, 36.37, 90, -90, low=-90, high=90),
                 'longitude_deg': number(rng, 127.36, 0, low=-180, high=180), 'min_elevation_deg': number(rng, 0, 10, 10, 5.5, high=60)}
                for index in range(rng.choice((0, 1, 1, 2, 4)))]
    targets = [{'id': f'TG-{index}', 'name': '대상', 'latitude_deg': number(rng, 36.5, 0, low=-60, high=60), 'longitude_deg': number(rng, 127.8, low=-180, high=180),
                'radius_km': number(rng, 50, 3000, 3000, 9000, high=3000)} for index in range(rng.choice((0, 1, 2, 3)))]
    return {'scenario': {'seed': rng.choice((20261119, 7, 0, -3, '7', 'seed 한글', 7.0, 1e30, True, None, [1, 2.5, 'a'], {'a': None}, 2**70, rng.randrange(10**9)))},
            'constellation': shell, 'stations': stations, 'targets': targets,
            'parameters': {
                'power': {'panel_w': number(rng, 120, 120.0, 0, high=400), 'base_load_w': number(rng, 35, 35.0, high=300),
                          'compute_load_w': number(rng, 45, 45.0, high=100), 'transmit_load_w': number(rng, 25, 25.0, high=100),
                          'battery_wh': number(rng, 160, 160.0, .5, low=1, high=300), 'initial_soc': .8},
                'communication': {'isl_max_range_km': number(rng, 5500, 5500.0, 0, high=12000), 'isl_capacity_mbps': number(rng, 200, 200.0, 0, high=1e3),
                                  'ground_capacity_mbps': number(rng, 120, 120.0, high=500), 'isl_loss': number(rng, 0, .002),
                                  'ground_loss_at_mask': number(rng, .12, 0, 1)},
                'resource': {'storage_mb': number(rng, 4000, 4000.0, 0, high=1e4)},
                'mission': {'analysis_s_per_mb': number(rng, .25, 0, 1), 'transfer_timeout_s': 60},
                'observation': {'capture_interval_s': number(rng, 20, 20.0, 5.0, .7, low=1, high=100), 'scene_mb': number(rng, 150, 150.0, 80.5, high=500),
                                'min_sun_elevation_deg': rng.choice((0, 5.0, -90, 30))}}}


def cases(rng, count):
    yield from edges()
    while True:
        config = configuration(rng)
        shell, step_s = config['constellation'], rng.choice((1.0, 5.0, 5.0, 20.0, 60.0, 2.5))
        names = [item['id'] for item in shell['orbits']] if shell['layout'] == 'orbits' \
            else [f'SAT-{index + 1:02d}' for index in range(shell['planes'] * shell['per_plane'])]
        time_s, steps = rng.choice((0.0, 0.0, 5.0 * rng.randrange(0, 5000))), []
        for _ in range(rng.randrange(1, 7)):
            reach = rng.choice(({}, {'horizon_s': 600.0}, {'horizon_s': 600.0}, {'horizon_s': 1200, 'step_s': 7.5}))
            steps.append({'time_s': time_s, 'step_s': step_s, 'ask': [rng.choice(names) for _ in range(rng.randrange(0, 4))], 'reach': reach,
                          'without': rng.sample(names, rng.choice((0, 0, 0, min(1, len(names)))))})
            time_s += rng.choice((step_s, step_s, step_s, 300.0, -40.0))
        yield config, rng.choice((EPOCH_S, 1806890400.0, EPOCH_S + rng.randrange(0, 40000000))), steps


def beside(value):
    """The value and its two neighbours: a limit there tells `<` from `<=`, and the last bit of what is compared."""
    return math.nextafter(value, -math.inf), value, math.nextafter(value, math.inf)


def at_the_limits(geometry, models, config, members, epoch_unix_s, time_s, states):
    """The questions that have a limit, asked with the limit where the satellites are."""
    link, observation, told = config['parameters']['communication'], config['parameters']['observation'], []
    orbits = {identifier: orbit for identifier, _plane, _slot, orbit in members}
    names = list(states)[:2]
    for a, b in models.StandInCommunicationModel(members, [], epoch_unix_s, link).pairs[:2]:
        if a in states and b in states:
            distance = geometry.distance_m(states[a]['position_ecef_m'], states[b]['position_ecef_m'])
            for reach_km in beside(distance / 1000.0):
                model = models.StandInCommunicationModel(members, [], epoch_unix_s, {**link, 'isl_max_range_km': reach_km})
                told.append([row['available'] for row in model.links(time_s, states)] if len(states) == len(members) else None)
    for station in config['stations'][:1]:
        ground = geometry.surface_point(station['latitude_deg'], station['longitude_deg'])
        for name in names:
            shown = geometry.elevation_deg(ground, states[name]['position_ecef_m'])
            flown = geometry.elevation_deg(ground, geometry.earth_fixed_state(orbits[name], epoch_unix_s, time_s)[0])
            for mask in (*beside(shown), *beside(flown)):
                model = models.StandInCommunicationModel(members, [{**station, 'min_elevation_deg': mask}], epoch_unix_s, link)
                seen = [row for row in model.links(time_s, states) if row['kind'] == 'ground'] if len(states) == len(members) else None
                told.append((seen, model.next_ground_contact_s(name, time_s, horizon_s=0.0)))
    for target in config['targets'][:1]:
        place = target['latitude_deg'], target['longitude_deg']
        limits = [{'min_sun_elevation_deg': low, 'radius_km': 30000} for low in beside(geometry.sun_elevation_deg(*place, epoch_unix_s + time_s))]
        for name in names:
            away = geometry.ground_distance_m(states[name]['latitude_deg'], states[name]['longitude_deg'], *place)
            limits += [{'min_sun_elevation_deg': -90, 'radius_km': radius_km} for radius_km in beside(away / 1000.0)]
        for limit in limits:
            model = models.StandInObservationModel([{**target, 'radius_km': limit['radius_km']}], epoch_unix_s,
                                                   {**observation, 'min_sun_elevation_deg': limit['min_sun_elevation_deg']}, 7)
            told.append([scene['satellite_id'] for scene in model.scenes(time_s, 5.0, states)])
    return told


def run(case):
    from solutions.satellite.mission_simulation import orbit as geometry
    from solutions.satellite.mission_simulation import standin_models
    config, epoch_unix_s, steps = case
    members = geometry.members_of(config['constellation'])
    models = standin_models.build_models(config, members, epoch_unix_s)
    satellite, communication, mission = models['satellite'], models['communication'], models['mission_execution']
    order = [identifier for identifier, *_rest in members]
    charge, load = {name: config['parameters']['power']['initial_soc'] for name in order}, {name: mission.load_w(False, False) for name in order}
    # The orbit design analysis makes these two on its own.
    alone = standin_models.StandInCommunicationModel(members, config['stations'], epoch_unix_s, config['parameters']['communication'])
    told = [list(models), communication.pairs, alone.pairs == communication.pairs, models['resource'].capacity(order[0])]
    for place, step in enumerate(steps):
        states = {}
        for name in [step['state_of']] if 'state_of' in step else order:
            states[name] = satellite.state(name, step['time_s'], step['step_s'] if place else 0.0, load[name], charge[name])
            charge[name] = states[name]['battery_soc']
        for name, position in step.get('made', {}).items():
            states[name] = {**states[name], 'position_ecef_m': position}
        alive = {name: state for name, state in states.items() if name not in step.get('without', ())}
        links = communication.links(step['time_s'], alive if step.get('links_without') else states)
        scenes = models['observation'].scenes(step['time_s'], step['step_s'], alive)
        # A run hashes this text of every scene, where 150 and 150.0 are two sizes.
        hashed = [json.dumps({'created_s': scene['time_s'], 'scene': scene['scene'], 'size_mb': scene['size_mb']}, sort_keys=True, separators=(',', ':'))
                  for scene in scenes]
        contacts = [communication.next_ground_contact_s(name, step['time_s'], **step.get('reach', {})) for name in step['ask']]
        carried = [mission.transfer_megabytes(link, step['step_s']) for link in links[:3] + links[-3:]]
        load = {name: mission.load_w((index + place) % 2 == 0, (index + place) % 3 == 0) for index, name in enumerate(order)}
        told.append((states, links, scenes, hashed, contacts, carried, list(load.values())[:6], mission.analysis_seconds(order[0], 150 + place),
                     mission.analysis_seconds(order[0], 0.05)))
    if steps:
        told.append(at_the_limits(geometry, standin_models, config, members, epoch_unix_s, steps[-1]['time_s'], states))
    return told
