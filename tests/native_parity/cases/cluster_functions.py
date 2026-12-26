"""solutions/satellite/mission_simulation/cluster_functions.py: the rules of the ISDC close cluster, one view at a time."""
import copy
import importlib.util
from pathlib import Path


def views():
    """The view builder of the stand-in rules' cases."""
    spec = importlib.util.spec_from_file_location('satellite_view_cases', Path(__file__).with_name('standin_functions.py'))
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


CLUSTER = ['SAT-A', 'SAT-B', 'SAT-C', 'SAT-D']
STATIONS = ['GS-DAEJEON', 'GS-JEJU']
OPTIONS = ({}, {}, {'watch': ['TG-JEJU']}, {'watch': ['TG-JEJU', 'TG-KOREA']}, {'watch': ['TG-JEJU'], 'urgent': False}, {'reroute': False},
           {'rereplicate': False}, {'watch': [], 'urgent': False, 'reroute': False, 'rereplicate': False})


def edges(make):
    quiet, link, datum = make.quiet, make.link, make.datum

    def seen_by(name, **changes):
        made = quiet(**changes)
        made['satellite'] = {**made['satellite'], 'id': name}
        return made
    whole = {'SAT-B': ['SAT-A', 'SAT-B'], 'SAT-C': ['SAT-A', 'SAT-C'], 'SAT-D': ['SAT-A', 'SAT-B', 'SAT-D']}
    round_by_c = {'SAT-C': ['SAT-A', 'SAT-C'], 'SAT-D': ['SAT-A', 'SAT-C', 'SAT-D'], 'SAT-B': ['SAT-A', 'SAT-C', 'SAT-D', 'SAT-B']}
    for routes in (whole, round_by_c, {}, None, {'SAT-D': ['SAT-A']}):
        for links in ([link('SAT-B'), link('SAT-C')], [link('SAT-B', available=False), link('SAT-C')], []):
            for item in (datum('D-1'), datum('D-1', priority='urgent'), datum('D-1', replicas=['SAT-B']), datum('D-1', delivered=True),
                         datum('D-1', delivered=True, replicas=['SAT-B']), datum('D-1', delivered=True, replicas=['SAT-B', 'SAT-C']),
                         datum('D-1', delivered=True, replicas=['SAT-C'])):
                yield seen_by('SAT-A', links=links, data=[item], routes=routes), {}
    made = seen_by('SAT-A', links=[link('SAT-B')], data=[datum('D-1')])   # no routes in the view at all
    yield made, {}
    yield seen_by('SAT-B', links=[link('SAT-A')], data=[datum('D-1')], routes=whole), {'reroute': False}
    for loss in ((.01, .01), (.02, .01)):
        yield seen_by('SAT-D', links=[link(name, 'ground', loss=value) for name, value in zip(('GS-B', 'GS-A'), loss)], data=[datum('D-1'), datum('D-2')], routes={}), {}
    yield seen_by('SAT-D', data=[datum('D-1')], routes={}), {}
    # The downlink satellite waits for a station, whatever else a view may offer it.
    yield seen_by('SAT-D', links=[link('SAT-D')], data=[datum('D-1')], routes={'SAT-D': ['SAT-D', 'SAT-C']}), {}
    for state in ('raw', 'analysing', 'rejected', 'kept'):
        for change in ({}, {'moving': True}, {'copying': True}):
            yield seen_by('SAT-B', links=[link('SAT-D')], data=[datum('D-1', state, **change)], routes={'SAT-D': ['SAT-B', 'SAT-D']}), {'watch': ['TG-KOREA']}
    yield seen_by('SAT-A', data=[datum('D-1', 'raw', scene={'cloud_fraction': .6, 'objects': 2}), datum('D-2', 'raw')], routes={}), {}
    yield seen_by('SAT-A', data=[datum('D-1', 'raw')], routes={}, resources={'compute_busy': True, 'storage_used_mb': 0, 'storage_capacity_mb': 0}), {}
    for part in ('satellite', 'links', 'data'):
        yield {key: value for key, value in seen_by('SAT-A', data=[datum('D-1')], routes=whole).items() if key != part}, {}
    yield {key: value for key, value in seen_by('SAT-A', data=[datum('D-1', 'raw')]).items() if key != 'resources'}, {}
    for part in ('id', 'state', 'moving', 'copying', 'delivered', 'priority', 'replicas'):
        broken = datum('D-1')
        del broken[part]
        yield seen_by('SAT-A', links=[link('SAT-B')], data=[broken], routes=whole), {}
    for part in ('scene', 'target_id'):
        broken = datum('D-1', 'raw')
        del broken[part]
        yield seen_by('SAT-A', data=[broken], routes=whole), {'watch': ['TG-KOREA']}


def cases(rng, count):
    make = views()
    yield from ((view, {'watch': ['TG-JEJU']} if index % 2 else {}) for index, view in enumerate(captured()))
    yield from edges(make)
    while True:
        view = make.view(rng, CLUSTER, STATIONS, peers=3, routes=rng.random() < .9)
        yield view, rng.choice(OPTIONS)


def run(case):
    from solutions.satellite.mission_simulation import cluster_functions
    view, options = case
    commands = cluster_functions.decide(copy.deepcopy(view), **options)
    seat = cluster_functions.ClusterFunctions(**options)
    assert seat.decide(view) == commands
    return commands, seat.watch, seat.urgent, seat.reroute, seat.rereplicate
