"""solutions/satellite/mission_simulation/standin_functions.py: the stand-in operating rules, one view at a time.

The Python file stays complete because it is handed out with the link kit; the twin's own copy of the
rules is C++. Here the C++ copy answers wherever there is one, and the Python file on the reference."""
import copy
import math

NAMES = [f'SAT-{index:02d}' for index in range(1, 31)]
STATIONS = ['GS-DAEJEON', 'GS-JEJU', 'GS-SVALBARD', 'GS-세종']
TARGETS = ['TG-KOREA', 'TG-PACIFIC', 'TG-JEJU']


def view(rng, names=NAMES, stations=STATIONS, *, peers=4, routes=False):
    """One satellite's view as a run makes it, busier than most: more data, and values that tie."""
    me, busy = rng.choice(names), rng.random()
    others = [name for name in names if name != me]
    near = rng.sample(others, rng.randrange(0, min(peers, len(others)) + 1))
    links = []
    for other in near:
        up = rng.random() < .85
        links.append({'to': other, 'kind': 'isl', 'available': up, 'delay_ms': round(rng.uniform(1, 40), 2), 'loss': rng.choice((.002, 0, .002)) if up else 1.0,
                      'capacity_mbps': 200.0 if up else 0.0, 'range_km': round(rng.uniform(100, 12000), 1)})
    for station in rng.sample(stations, min(len(stations), rng.choice((0, 0, 0, 1, 2, 3)))):
        links.append({'to': station, 'kind': 'ground', 'available': rng.random() < .9, 'delay_ms': round(rng.uniform(1, 9), 2),
                      'loss': rng.choice((.0032, .0032, .0044, 0, round(rng.uniform(0, .12), 4))), 'capacity_mbps': 120.0, 'range_km': round(rng.uniform(500, 2500), 1)})
    rng.shuffle(links)
    neighbours = [{'id': other, 'alive': rng.random() < .9, 'compute_busy': rng.random() < .3, 'backlog': rng.choice((0, 0, 0, 1, 3)),
                   'storage_free_mb': rng.choice((4000.0, 4000.0, 4000, 300.0, 150.0, 149.9, 0.0, 0, round(rng.uniform(0, 4000), 1))),
                   'ground_in_view': rng.random() < .2, 'next_ground_contact_s': rng.choice((None, 445.0, 445.0, 5.0 * rng.randrange(0, 2000)))}
                  for other in sorted(near)]
    data = []
    for index in range(rng.choice((0, 1, 2, 3, 5, 8))):
        state = rng.choice(('raw', 'raw', 'raw', 'analysing', 'kept', 'kept', 'kept', 'kept', 'rejected'))
        item = {'id': f'D-{index * 3 + rng.randrange(3):05d}', 'size_mb': rng.choice((150.0, 150.0, 150, .05, 80, round(rng.uniform(1, 400), 1))),
                'created_s': 5.0 * rng.randrange(0, 2000), 'target_id': rng.choice(TARGETS), 'state': state, 'priority': rng.choice(('normal', 'normal', 'urgent')),
                'replicas': sorted(rng.sample(others, min(len(others), rng.choice((0, 0, 0, 1, 1, 2, 3))))), 'moving': rng.random() < .12 * (busy < .7),
                'copying': rng.random() < .12 * (busy < .7), 'delivered': rng.random() < .3 and state == 'kept'}
        if state in ('raw', 'analysing'):
            item['scene'] = {'content': 'standin_descriptor', 'cloud_fraction': rng.choice((.6, .599, .601, 0, 1, round(rng.random(), 3), round(rng.random(), 3))),
                             'objects': rng.randrange(12)}
        data.append(item)
    time_s = 5.0 * rng.randrange(0, 2000)
    made = {'run_id': 'SDC-TEST', 'seq': int(time_s / 5), 'sim_time_s': time_s, 'utc': '2026-11-20T00:02:05Z',
            'satellite': {'id': me, 'latitude_deg': round(rng.uniform(-53, 53), 4), 'longitude_deg': round(rng.uniform(-180, 180), 4), 'altitude_km': 550.0,
                          'position_ecef_m': [round(rng.uniform(-6e6, 6e6), 1) for _ in range(3)], 'velocity_ecef_mps': [round(rng.uniform(-7e3, 7e3), 3) for _ in range(3)],
                          'sunlit': rng.random() < .6, 'battery_soc': round(rng.random(), 4)},
            'resources': {'compute_busy': rng.random() < .3, 'storage_used_mb': round(sum(item['size_mb'] for item in data), 1), 'storage_capacity_mb': 4000.0},
            'links': links, 'neighbours': neighbours,
            'next_ground_contact_s': rng.choice((None, time_s, 565.0, 565.0, 565.1, 5.0 * rng.randrange(0, 2000))), 'data': data,
            'events': [{'type': 'transfer.aborted', 'time_s': time_s, 'data_id': item['id'], 'to': rng.choice(others)} for item in data[:1] if rng.random() < .2 and others]}
    if routes:
        made['routes'] = ways(rng, me, others, stations)
    return made


def ways(rng, me, others, stations):
    """Fewest-hop paths as the run gives them: to some of the others, then to some stations, both ends included."""
    reached, found = [me], {}
    for other in rng.sample(others, rng.randrange(0, len(others) + 1)):
        found[other] = [*found.get(rng.choice(reached), [me]), other]
        reached.append(other)
    for station in sorted(rng.sample(stations, rng.choice((0, 0, 1)))):
        found[station] = [*found.get(rng.choice(reached), [me]), station]
    return found


def quiet(**changes):
    """A view with nothing to do, changed."""
    return {'run_id': 'R', 'seq': 1, 'sim_time_s': 5.0, 'utc': '2026-11-20T00:00:05Z',
            'satellite': {'id': 'SAT-02', 'latitude_deg': 0.0, 'longitude_deg': 0.0, 'altitude_km': 550.0, 'position_ecef_m': [6928137.0, 0.0, 0.0],
                          'velocity_ecef_mps': [0.0, 7000.0, 0.0], 'sunlit': True, 'battery_soc': .8},
            'resources': {'compute_busy': False, 'storage_used_mb': 0, 'storage_capacity_mb': 4000.0}, 'links': [], 'neighbours': [],
            'next_ground_contact_s': None, 'data': [], 'events': [], **changes}


def link(to, kind='isl', available=True, loss=.002):
    return {'to': to, 'kind': kind, 'available': available, 'delay_ms': 2.0, 'loss': loss, 'capacity_mbps': 200.0, 'range_km': 700.0}


def datum(name, state='kept', **changes):
    made = {'id': name, 'size_mb': 150.0, 'created_s': 0.0, 'target_id': 'TG-KOREA', 'state': state, 'priority': 'normal', 'replicas': [], 'moving': False,
            'copying': False, 'delivered': False, **changes}
    if state in ('raw', 'analysing'):
        made.setdefault('scene', {'content': 'standin_descriptor', 'cloud_fraction': .2, 'objects': 3})
    return made


def neighbour(name, free=4000.0, contact=None, **changes):
    return {'id': name, 'alive': True, 'compute_busy': False, 'backlog': 0, 'storage_free_mb': free, 'ground_in_view': False,
            'next_ground_contact_s': contact, **changes}


def edges():
    yield quiet()
    pair = {'links': [link('SAT-03'), link('SAT-01')], 'neighbours': [neighbour('SAT-01', contact=100.0), neighbour('SAT-03', contact=100.0)]}
    yield quiet(**pair, data=[datum('D-1'), datum('D-2'), datum('D-3', replicas=['SAT-01'])])  # the most room, then by name
    yield quiet(**pair, data=[datum('D-1', replicas=['SAT-05'])], next_ground_contact_s=220.0)  # exactly as much sooner as asked: not enough
    yield quiet(**pair, data=[datum('D-1', replicas=['SAT-05'])], next_ground_contact_s=220.1)
    at_once = {'links': [link('SAT-01')], 'neighbours': [neighbour('SAT-01', free=150.0, contact=0.0)]}
    for mine in (120.0, math.nextafter(120.0, 121.0), 500.0):  # the least that is sooner, and just the room for it
        yield quiet(**at_once, data=[datum('D-1', replicas=['SAT-05'])], next_ground_contact_s=mine)
    yield quiet(**at_once, data=[datum('D-1', replicas=['SAT-05'], size_mb=150.1)], next_ground_contact_s=500.0)
    yield quiet(**pair, data=[datum('D-1', replicas=['SAT-01', 'SAT-05'])], next_ground_contact_s=None)  # another holder forwards
    yield quiet(**pair, data=[datum(f'D-{index}', 'raw') for index in range(4)])
    yield quiet(**pair, data=[datum(f'D-{index}', 'raw') for index in range(3)], resources={'compute_busy': True, 'storage_used_mb': 0, 'storage_capacity_mb': 0})
    # A station that carries the name of a satellite: the later link takes the place of the first.
    yield quiet(links=[link('SAT-01'), link('GS', 'ground', loss=.1), link('SAT-01', 'ground', loss=.1)], neighbours=[neighbour('SAT-01')], data=[datum('D-1')])
    yield quiet(links=[link('GS-B', 'ground', loss=.01), link('GS-A', 'ground', loss=.01)], data=[datum('D-1'), datum('D-2', moving=True), datum('D-3', delivered=True),
                                                                                                datum('D-4', 'rejected'), datum('D-5', 'rejected', moving=True)])
    yield quiet(data=[datum('D-1', 'raw', scene={'cloud_fraction': .6, 'objects': 0}), datum('D-2', 'raw')])
    # What is missing is said by name.
    for part in ('satellite', 'links', 'neighbours', 'data'):
        yield {key: value for key, value in quiet(**pair, data=[datum('D-1')]).items() if key != part}
    yield {key: value for key, value in quiet(data=[datum('D-1', 'raw')]).items() if key != 'resources'}
    for part in ('to', 'available', 'kind'):
        yield quiet(links=[{key: value for key, value in link('SAT-01').items() if key != part}])
    yield quiet(links=[{key: value for key, value in link('GS', 'ground').items() if key != 'loss'}])
    for part in ('id', 'alive', 'storage_free_mb'):
        yield quiet(links=[link('SAT-01')], neighbours=[{key: value for key, value in neighbour('SAT-01').items() if key != part}])
    for part in ('id', 'state', 'delivered', 'moving'):
        broken = datum('D-1', 'rejected')
        del broken[part]
        yield quiet(data=[broken])
    broken = datum('D-1', 'raw')
    del broken['scene']
    yield quiet(data=[broken])
    yield quiet(data=[datum('D-1', 'raw', scene={'objects': 1})])
    yield quiet(data=[datum('D-1', 'raw', scene={'cloud_fraction': .1})])


def cases(rng, count):
    yield from captured()  # views a run showed (scratch script capture_views.py)
    yield from edges()
    while True:
        yield view(rng) if rng.random() < .7 else view(rng, NAMES[:5], STATIONS[:2])


def rules(name):
    """The C++ copy of the rules, or the Python file where there is none."""
    import importlib
    import importlib.util
    if importlib.util.find_spec('foundation.native') is not None:
        from foundation.native import load
        return load(name)
    return importlib.import_module(f'solutions.satellite.mission_simulation.{name}')


def run(case):
    module = rules('standin_functions')
    commands = module.decide(copy.deepcopy(case))
    assert module.StandInOperatingFunctions().decide(case) == commands
    return commands
