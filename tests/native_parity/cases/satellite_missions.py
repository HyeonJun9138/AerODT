"""solutions/satellite/mission_simulation/missions.py: the four stories, told to the end and watched with things happening to them."""
import itertools
import json
import random


def cases(rng, count):
    for mission in ('n1', 'n2', 'a1', 'a3', 'a9'):
        yield {'mission': mission, 'rules': {}, 'way': 'play'}
        yield {'mission': mission, 'rules': {}, 'way': 'run'}
    for mission, rules in itertools.product(('n1', 'n2', 'a1', 'a3'), ({'priority': False}, {'reroute': False}, {'rereplicate': False})):
        yield {'mission': mission, 'rules': rules, 'way': 'play'}
    yield {'mission': None, 'rules': {}, 'way': 'document'}
    # The area or the station further along the track: a story has to be waited for. At another hour it never starts.
    for mission, (area, station) in itertools.product(('n1', 'n2', 'a1', 'a3'), (((36.178, 125.797), (39.283, 127.836)), ((45.862, 122.909), (51.746, 123.62)), ((33.36, 126.53), (80.524, 79.91)))):
        yield {'mission': mission, 'rules': {}, 'way': 'play', 'places': {'JEJU': area, 'DAEJEON': station}}
    for mission in ('n1', 'a1'):
        yield {'mission': mission, 'rules': {}, 'way': 'play', 'epoch': '2027-04-05T09:00:00Z'}
    yield {'mission': 'a1', 'rules': {}, 'way': 'flood'}
    while True:
        # Watched step by step, with faults, restarts and data the story did not plan.
        yield {'mission': rng.choice(('n1', 'n2', 'a1', 'a3')), 'rules': {name: False for name in ('priority', 'reroute', 'rereplicate') if rng.random() < .2}, 'way': 'watch',
               'seed': rng.randrange(10**6), 'trouble': rng.choice((0, .03, .1, .3))}


def told(mission):
    checks, duration, recovery = mission.judge()
    return {'judged': (checks, duration, recovery), 'entry': mission.entry(), 'live': json.dumps(mission.live(), ensure_ascii=False), 'digest': mission.digest(),
            'plan': [dict(item) for item in mission.plan], 'about': (mission.id, mission.priority, mission.reroute, mission.rereplicate, mission.peak_mb, mission.told_s, mission.start_s,
                                                                     mission.done, mission.over(), mission.finished, mission.run.time_s, mission.run.duration_s, mission.run.run_id)}


def trouble(rng, run):
    kind = rng.choice(('node', 'link', 'station', 'clear', 'drop', 'restart', 'restart'))
    if kind == 'clear':
        for fault in list(run.faults):
            run.clear_fault(fault['id'])
    elif kind == 'restart':
        if run.dead():
            run.restart(sorted(run.dead())[0], rng.random() < .6)
    elif kind == 'drop':
        name = rng.choice(run.order)
        run.apply(name, [{'command': 'drop', 'data_id': data} for data in run.holdings[name][:rng.randrange(1, 4)]], 'sw')
    else:
        target = {'node': rng.choice(run.order), 'station': 'GS-DAEJEON', 'link': rng.choice(['|'.join(pair) for pair in run.models['communication'].pairs])}[kind]
        run.inject_fault(kind, target, rng.choice((5, 30, 200)))


def run(case):
    from solutions.satellite.mission_simulation import missions
    if case['way'] == 'document':
        return missions.run_missions(), missions.choices(), missions.SCENARIOS, missions.MISSIONS, missions.NAMES, missions.JEJU, missions.DAEJEON, missions.EPOCH_UTC, missions.MODEL
    if case['way'] == 'run':
        return missions.run_mission(case['mission'], **case['rules'])
    if case['way'] == 'flood':   # more than a run keeps: its record has no digest any more
        mission = missions.begin(case['mission'])
        for _ in range(79):
            mission.run.apply('SAT-A', [{'command': 'launch'}] * 64, 'sw')
        try:
            return mission.run.event_total, len(mission.run.events), mission.run.events[0], mission.digest()
        except ValueError as error:
            return mission.run.event_total, len(mission.run.events), mission.run.events[0], str(error)
    if case['way'] == 'play':
        # Moved where they stand: the stories of the reference hold these very dicts.
        usual, places = missions.EPOCH_UTC, {'JEJU': dict(missions.JEJU), 'DAEJEON': dict(missions.DAEJEON)}
        missions.EPOCH_UTC = case.get('epoch', usual)
        for place, (latitude, longitude) in case.get('places', {}).items():
            getattr(missions, place).update(latitude_deg=latitude, longitude_deg=longitude)
        try:
            mission = missions.play(case['mission'], **case['rules'])
        finally:
            missions.EPOCH_UTC = usual
            for place, item in places.items():
                getattr(missions, place).update(item)
        return told(mission), [dict(event) for event in mission.run.events], mission.run.config
    rng, seen = random.Random(case['seed']), []
    mission = missions.begin(case['mission'], run_id=rng.choice((None, 'SDC-1')), **case['rules'])
    seen.append(told(mission))
    while not mission.over() and len(seen) < 140:
        if rng.random() < case['trouble']:
            trouble(rng, mission.run)
        mission.run.step()
        mission.advance()
        if len(seen) % 5 == 0 or mission.done and rng.random() < .3:
            seen.append(told(mission))
        else:
            seen.append((mission.told_s, mission.peak_mb))
    return seen, [dict(event) for event in mission.run.events]
