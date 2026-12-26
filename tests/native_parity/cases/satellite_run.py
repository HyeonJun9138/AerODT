"""solutions/satellite/verification/runtime/run.py: whole runs told by a script.

A case is a configuration, who decides, and a script of what is done to the run between its steps: faults, data put on
board, commands from outside, restarts. The answer is what a caller sees of the run on the way and everything it has at the end."""
import copy
import json
import random

CLUSTER = [{'id': f'SAT-{name}', 'name': f'위성 {name}', 'plane': plane, 'altitude_km': 500, 'inclination_deg': 97.401808, 'raan_deg': raan, 'phase_deg': phase}
           for name, plane, raan, phase in (('A', 1, 354.591579, 33.677558), ('B', 1, 354.591579, 38.077558), ('C', 2, 357.091579, 35.277558), ('D', 2, 357.091579, 39.677558))]
REPORTED = ('delivery_ratio', 'delivery_latency_median_min', 'analysis_latency_median_min', 'storage_overflows', 'battery_min_pct', 'isl_availability_pct',
            'target_latency_p95_ms', 'target_missing_pct', 'nothing', None, 7)


def configuration(rng):
    config = {'scenario': {'step_s': rng.choice((1, 5, 5.0, 10, 2.5)), 'duration_s': rng.choice((60, 600, 3600.0)), 'seed': rng.randrange(1000),
                           'epoch_utc': rng.choice(('2026-11-20T00:00:00Z', '2027-04-05T02:00:00Z', '2027-04-05T02:00:00.750Z', '2028-02-29T23:59:58Z', '1999-12-31T23:59:59Z'))}}
    if rng.random() < .5:
        config['scenario']['epoch_utc'] = '2027-04-05T02:00:00Z'
        config['constellation'] = {'layout': 'orbits', 'orbits': copy.deepcopy(CLUSTER if rng.random() < .8 else CLUSTER[:rng.randrange(1, 4)])}
    else:
        planes, per_plane = rng.choice(((4, 6), (5, 4), *[(planes, rng.randrange(1, 12 // planes + 1)) for planes in (1, 2, 2, 3, 3)]))
        config['constellation'] = {'planes': planes, 'per_plane': per_plane, 'phasing': rng.choice((0, 1, .5)), 'altitude_km': rng.choice((550, 1200, 2000)),
                                   'raan_spread_deg': rng.choice((180, 360, 20))}
        if rng.random() < .1:
            # As large as a constellation may be: many routes of the same length.
            planes, per_plane = rng.choice(((10, 12), (12, 5), (6, 15)))
            config['constellation'].update(planes=planes, per_plane=per_plane)
    if rng.random() < .85:
        # Wide masks and large targets: a short run sees contacts and scenes.
        config['stations'] = [{'id': f'GS-{index}', 'name': f'지상국 {index}', 'latitude_deg': rng.choice((36.37, 20, -10, 78.2)), 'longitude_deg': rng.choice((127.36, 118, 150, 15)),
                               'min_elevation_deg': rng.choice((0, 0, 5, 10))} for index in range(rng.randrange(0, 4))]
        config['targets'] = [{'id': f'TG-{index}', 'name': f'대상 {index}', 'latitude_deg': rng.choice((33.36, 20, 0, -30)), 'longitude_deg': rng.choice((126.53, 118, 150, 10)),
                              'radius_km': rng.choice((3000, 2000, 500))} for index in range(rng.randrange(1, 4))]
    if rng.random() < .3 and 'orbits' in config['constellation']:
        # Names whose order is not the one they are given in, some of them a station's too; not everybody has one to be shown by.
        orbits = config['constellation']['orbits']
        rng.shuffle(orbits)
        for orbit, name in zip(orbits, rng.sample(('위성-가', 'Z9', 'a', 'SAT-10', 'SAT-9', 'é1', 'GS-0', '𝔸'), len(orbits))):
            orbit['id'] = name
            if rng.random() < .5:
                del orbit['name']
    config['parameters'] = {
        'observation': {'capture_interval_s': rng.choice((0, 5, 20, 60, 600)), 'scene_mb': rng.choice((150, 150.0, 20, 33.3, 0)), 'min_sun_elevation_deg': rng.choice((0, 10))},
        'resource': {'storage_mb': rng.choice((1000, 400, 200.0, 170, 64000.0, 0))},
        'mission': {'analysis_s_per_mb': rng.choice((.25, .01, 0, .1)), 'transfer_timeout_s': rng.choice((30, 10, 0, 120.0))},
        'communication': {'isl_max_range_km': rng.choice((5000, 1e4, 400)), 'isl_capacity_mbps': rng.choice((200, 40.0, 8)), 'ground_capacity_mbps': rng.choice((400.0, 50, 5))},
        'power': {'initial_soc': rng.choice((.8, 1, .12, .1005, .0999)), 'battery_wh': rng.choice((160.0, 160.0, 5, 1)), 'base_load_w': 35.5, 'panel_w': rng.choice((90, 0, 200.5))}}
    if rng.random() < .5:
        config['requirements'] = [{'id': f'R-{index}', 'name': f'요구 {index}', 'kpi': rng.choice(REPORTED), 'compare': rng.choice(('>=', '<=')),
                                   'threshold': rng.choice((0, 90.0, 10, 1.5))} for index in range(rng.randrange(0, 6))]
    return config


def cases(rng, count):
    # Slow analyses and transfers over a cluster that sees much: data handed on while they are analysed, links cut under a transfer, satellites that fail at work.
    for seed in range(6):
        config = {'scenario': {'step_s': 1, 'duration_s': 600, 'epoch_utc': '2027-04-05T02:00:00Z'}, 'constellation': {'layout': 'orbits', 'orbits': copy.deepcopy(CLUSTER)},
                  'targets': [{'id': 'TG-0', 'name': '넓은 곳', 'latitude_deg': 33.36, 'longitude_deg': 126.53, 'radius_km': 3000}],
                  'parameters': {'observation': {'capture_interval_s': 5, 'min_sun_elevation_deg': 0}, 'mission': {'analysis_s_per_mb': .25, 'transfer_timeout_s': 120.0}}}
        yield {'config': config, 'functions': 'silent', 'routes': seed % 2 == 0, 'script': ['step', *rng.sample(('hurry', 'cut', 'strike', 'hurry', 'step', 'cut'), 6), 'step', 'step', 'clear', 'step', 'look'],
               'steps': 12, 'seed': seed, 'outside': False}
    while True:
        script = []
        for _ in range(rng.randrange(3, 14)):
            script.append(rng.choices(('step', 'fault', 'clear', 'restart', 'seed', 'apply', 'look', 'refused', 'longer', 'dry', 'crowd', 'queue', 'farewell', 'hurry', 'cut', 'strike'), (30, 7, 2, 3, 6, 6, 8, 2, 1, 1, 3, 1, 3, 3, 2, 2))[0])
        yield {'config': configuration(rng), 'functions': rng.choice(('standin', 'standin', 'cluster', 'cluster', 'restless', 'restless', 'silent')), 'routes': rng.random() < .7,
               'script': ['step', *script, 'step', 'look'], 'steps': rng.choice((3, 8, 15, 30)), 'seed': rng.randrange(10**6), 'outside': rng.random() < .4}


def wishes(rng, view, stations):
    """Commands for one view, sensible and not."""
    held = [item['id'] for item in view['data']]
    reached = [link['to'] for link in view['links'] if link['available']]
    commands = []
    for _ in range(rng.randrange(0, 6)):
        data = rng.choice(held) if held and rng.random() < .93 else rng.choice(('D-00001', 'D-99999', 7, None))
        to = rng.choice(reached) if reached and rng.random() < .8 else rng.choice((*stations, 'SAT-A', 'SAT-B', 'SAT-01', 'SAT-02', view['satellite']['id'], 'nobody', None, 3))
        name = rng.choice(('analyse', 'analyse', 'replicate', 'send', 'send', 'drop', 'launch') if rng.random() < .5 else ('analyse', 'send', 'replicate'))
        command = {'function': rng.choice(('mission_composition', 'observation_analysis', 'storage_placement', 'transmission_control', 'planning', None)), 'command': name, 'data_id': data}
        if name == 'analyse':
            command.update(keep=rng.choice((True, True, True, False, False, 'yes', 1)))
            if rng.random() < .5:
                command['alert'] = rng.choice(('urgent', 'urgent', 'normal', None, 'loud'))
            if rng.random() < .5:
                command.update(cloud_fraction=rng.choice((.3, 0, 1)), objects=rng.randrange(9))
        elif name != 'drop':
            command['to'] = to
        if rng.random() < .04 and len(command) > 2:
            del command[rng.choice([key for key in command if key != 'command'])]
        commands.append(command if rng.random() > .02 else rng.choice(('send it', None, 5, {}, {'data_id': 'D-00001'})))
    return commands


class Restless:
    """Functions in Python that ask for all sorts of things and note what they were shown."""

    def __init__(self, seed, stations):
        self.rng, self.stations, self.shown = random.Random(seed), stations, 0

    def decide(self, view):
        self.shown += len(json.dumps(view))
        if self.rng.random() < .01:
            return self.rng.choice((None, 'nothing', {'command': 'drop'}))
        commands = wishes(self.rng, view, self.stations)
        return tuple(commands) if self.rng.random() < .1 else commands


class Silent:
    def decide(self, view):
        return []


def played(case):
    from solutions.satellite.mission_simulation.cluster_functions import ClusterFunctions
    from solutions.satellite.verification.runtime.run import SdcRun
    config = case['config']
    stations = [item['id'] for item in config.get('stations', [{'id': 'GS-DAEJEON'}])]
    functions = {'standin': lambda: None, 'cluster': lambda: ClusterFunctions(watch={'TG-0', 'TG-1'}, urgent=case['seed'] % 3 > 0), 'restless': lambda: Restless(case['seed'], stations),
                 'silent': Silent}[case['functions']]()
    return SdcRun(config, 'R', functions=functions, routes=case['routes']), random.Random(case['seed']), stations


def attempt(what, *arguments, **more):
    try:
        return what(*arguments, **more)
    except (ValueError, KeyError) as error:
        return type(error).__name__, str(error) if isinstance(error, ValueError) else ''


def seen(run):
    """All a run keeps, as plain values."""
    return {'time': (run.time_s, run.sequence, run.duration_s, run.step_s, run.finished, run.utc(), run.utc(86399.9999997), run.event_total), 'events': [dict(event) for event in run.events],
            'data': copy.deepcopy(run.data), 'holdings': copy.deepcopy(run.holdings), 'analyses': [(key, job['data_id'], job['remaining_s']) for key, job in run.analyses.items()],
            'transfers': [dict(item) for item in run.transfers], 'faults': [dict(item) for item in run.faults], 'counts': dict(run.counts), 'samples': dict(run.samples), 'carried': dict(run.carried_mb),
            'soc': dict(run.soc), 'load': dict(run.load), 'busy': dict(run.busy_share), 'links': [dict(link) for link in run.links], 'states': dict(run.states), 'dead': run.dead(),
            'names': (run.run_id, run.epoch, list(run.order), dict(run.names), dict(run.place), run.stations, dict(run.peers)), 'pairs': [tuple(pair) for pair in run.models['communication'].pairs],
            'states of data': [run.datum_state(datum) for datum in run.data.values()], 'used': [run.used_mb(name) for name in run.order]}


def pressed(run, rng, action):
    """What seldom happens by itself: a full receiver, more transfers than are shown, a contact that ends in the middle, a datum handed on while it is analysed."""
    capacity = run.config['parameters']['resource']['storage_mb']
    up = [link for link in run.links if link['available'] and (link['kind'] == 'ground') == (action == 'farewell')]
    if not up:
        return None
    link = rng.choice(up)
    source, target = link['a'], link['b']
    if action == 'crowd':
        datum = attempt(run.seed, [source], 20.5)
        filled = attempt(run.seed, [target], round(capacity - run.used_mb(target) - rng.choice((1, 20, 20.5)), 3))
        return datum, filled, run.apply(source, [{'command': rng.choice(('replicate', 'send')), 'data_id': datum, 'to': target}], 'sw')
    if action == 'queue':
        data = [attempt(run.seed, [source], .5) for _ in range(rng.choice((40, 43)))]
        return [run.apply(source, [{'command': 'replicate', 'data_id': datum, 'to': target}], 'em') for datum in data], json.dumps(run.snapshot())
    if action == 'farewell':
        return run.apply(source, [{'command': 'send', 'data_id': attempt(run.seed, [source], rng.choice((3000, 900.5))), 'to': target}], 'sim')
    if action == 'cut':
        asked = run.apply(source, [{'command': 'send', 'data_id': attempt(run.seed, [source], 900.5), 'to': target}], 'sim')
        return asked, run.step(), attempt(run.inject_fault, 'link', link['id'], 30), run.step()
    if action == 'strike':
        return run.step(), [attempt(run.inject_fault, 'node', name, 20) for name in run.analyses][:1], run.step(), dict(run.load)
    raw = [datum for datum in run.data.values() if datum['analysed_s'] is None and source in datum['holders']]
    return [run.apply(source, [{'command': 'send', 'data_id': datum['id'], 'to': target}, {'command': 'analyse', 'data_id': datum['id'], 'keep': True}], 'sim') for datum in raw[:2]]


def run(case):
    run, rng, stations = played(case)
    told = [json.dumps(run.snapshot()), seen(run)]
    outside = frozenset(rng.sample(run.order, rng.randrange(1, len(run.order) + 1))) if case['outside'] else frozenset()
    for action in case['script']:
        if action == 'step':
            for _ in range(case['steps']):
                incoming = {}
                for name in sorted(outside):
                    if rng.random() < .3:
                        incoming[name] = [(wishes(rng, run.view(name), stations) if rng.random() < .97 else 'everything', rng.choice(('em', 'sw', 'em', 'sw', 'ground')))
                                          for _ in range(rng.randrange(1, 3))]
                views = run.step(outside, incoming) if outside else run.step()
                told.append((sorted(views), run.outcomes))
            told.append(json.dumps(views))
        elif action == 'fault':
            kind = rng.choice(('node', 'node', 'link', 'link', 'station'))
            target = {'node': rng.choice(run.order), 'station': rng.choice([*stations, 'GS-DAEJEON']),
                      'link': rng.choice([link['id'] for link in run.links] + ['|'.join(pair) for pair in run.models['communication'].pairs] + run.order[:1])}[kind]
            told.append(attempt(run.inject_fault, kind, target, rng.choice((1, 20, 45.5, 300, 86400))))
        elif action == 'refused':
            for wrong in (('meteor', run.order[0], 60), ('node', 'nobody', 60), ('node', 'GS-0', 60), ('station', run.order[0], 60), ('node', run.order[0], 0), ('node', run.order[0], True),
                          ('node', run.order[0], '60'), ('link', run.order[0], 86400.5), ('node', run.order[0], .999), (None, run.order[0], 60), ('node', None, 60), ('node', run.order[0], None)):
                told.append(attempt(run.inject_fault, *wrong))
            told += [run.clear_fault('F-999'), attempt(run.restart, 'nobody', True), attempt(run.view, 'nobody'), attempt(run.used_mb, 'nobody'), run.routes('nobody')]
        elif action == 'clear':
            told.append(run.clear_fault(rng.choice([fault['id'] for fault in run.faults] or ['F-001'])))
        elif action == 'restart':
            told.append(attempt(run.restart, rng.choice(sorted(run.dead()) or run.order), rng.random() < .5))
        elif action == 'seed':
            holders = rng.sample(run.order, min(len(run.order), rng.randrange(1, 4)))
            wrong = rng.random()
            if wrong < .3:
                holders = rng.choice(([], [*holders, holders[0]], ['nobody'], holders))
            more = {} if rng.random() < .5 else {'priority': rng.choice(('urgent', 'normal', 'high')), 'delivered': rng.random() < .4, 'target_id': 'TG-한글',
                                                 'origin': rng.choice((None, run.order[-1], 'nobody'))}
            told.append(attempt(run.seed, holders, rng.choice((10, 10.0, 120, .05, 300, 0, -1, True, '5', 1e6, 1000001)) if wrong > .5 else 25, **more))
        elif action == 'apply':
            name = rng.choice(run.order)
            commands = wishes(rng, run.view(name), stations)
            told.append(run.apply(name, commands * (1 if rng.random() < .9 else 30), rng.choice(('sim', 'em', 'sw', 'sw', 'ground'))))
            told.append(run.apply(name, rng.choice((commands, tuple(commands), 'drop', None)), 'sw'))
        elif action == 'longer':
            run.duration_s = min(run.duration_s, run.time_s)
        elif action in ('crowd', 'queue', 'farewell', 'hurry', 'cut', 'strike'):
            told.append(pressed(run, rng, action))
        elif action == 'dry':
            told.append((run.apply(run.order[0], [], 'em'), run.apply(run.order[0], [], 'ground')))
        else:
            told += [json.dumps(run.snapshot({run.order[0]: 'em'}, rng.choice((60, 3, 1, 0, -2)), rng.choice((40, 5, 1, 0, -2)))), json.dumps(run.view(rng.choice(run.order))), json.dumps([run.routes(name) for name in run.order]),
                     run.facts(), run.verify(rng.choice((None, {'bound': 2, 'sent': 9, 'missing': 1, 'latencies_ms': [20.5, 11.25, 900.0]})))]
    functions = run.functions
    return told, seen(run), getattr(functions, 'shown', None)
