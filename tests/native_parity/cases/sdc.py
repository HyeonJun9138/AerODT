"""engine/contracts/sdc.py: the words of the contract, and its records read and written again by the twin.

A record that a model answers with, a view and a command are texts on the wire and in a recording,
so here every one of them has to come back from C++ as the same text. On the reference the record
itself is the answer, and a command is read as the run reads it."""
import importlib.util
import json
from pathlib import Path


def views():
    """The view builder of the stand-in rules' cases."""
    spec = importlib.util.spec_from_file_location('satellite_view_cases', Path(__file__).with_name('standin_functions.py'))
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def figure(rng, *choices):
    return rng.choice((0, 0.0, 1, 150, 150.0, round(rng.uniform(0, 5000), 1), rng.uniform(0, 1), *choices))


def state(rng):
    return {'id': 'SAT-01', 'time_s': 5.0 * rng.randrange(9), 'position_ecef_m': [round(rng.uniform(-7e6, 7e6), 1) for _ in range(3)],
            'velocity_ecef_mps': [round(rng.uniform(-7e3, 7e3), 3) for _ in range(3)], 'latitude_deg': round(rng.uniform(-90, 90), 4),
            'longitude_deg': round(rng.uniform(-180, 180), 4), 'altitude_km': round(rng.uniform(300, 2000), 2), 'sunlit': rng.random() < .5,
            'battery_soc': rng.choice((0.0, 1.0, rng.random())), 'generation_w': figure(rng, 120, 120.0), 'load_w': rng.uniform(0, 100)}


def link(rng):
    made = {'id': 'SAT-01|SAT-02', 'a': 'SAT-01', 'b': 'SAT-02', 'kind': rng.choice(('isl', 'ground')), 'available': rng.random() < .5,
            'range_km': round(rng.uniform(0, 9e3), 1)}
    if made['kind'] == 'ground':
        made['elevation_deg'] = round(rng.uniform(0, 90), 1)
    made.update(delay_ms=round(rng.uniform(0, 40), 2), loss=figure(rng, .002, 1.0), capacity_mbps=figure(rng, 200, 200.0))
    if rng.random() < .3:
        made['fault'] = True
    return made


def scene(rng):
    shown = {'content': 'standin_descriptor', 'cloud_fraction': rng.choice((0, 1, round(rng.random(), 3))), 'objects': rng.randrange(12)}
    if rng.random() < .3:  # a supplied model says more
        shown.update(picture={'file': '위성.png', 'bands': [1, 2.0, None]}, seen=rng.choice((True, None, 'ship')))
    if rng.random() < .1:
        del shown['cloud_fraction'], shown['objects']
    return {'satellite_id': 'SAT-01', 'target_id': 'TG-KOREA', 'time_s': 5.0, 'latitude_deg': 36.5, 'longitude_deg': 127.5, 'size_mb': figure(rng), 'scene': shown}


def command(rng):
    made = {'function': rng.choice(('mission_composition', 'observation_analysis', 'storage_placement', 'transmission_control', 'planning', None, 5)),
            'command': rng.choice(('analyse', 'analyse', 'analyse', 'replicate', 'send', 'drop', 'launch', 'Drop', '', None, 5, 1.5, True)),
            'data_id': rng.choice(('D-00001', 'D-00002', '', None, 7)), 'to': rng.choice(('SAT-02', 'GS-JEJU', None, 3, 'SAT-02')),
            'keep': rng.choice((True, False, True, 1, 'yes', None)), 'cloud_fraction': rng.choice((0, .25, 1, None, 'thick')), 'objects': rng.choice((0, 7, None, 'many')),
            'alert': rng.choice((None, 'urgent', 'normal', 'loud', 1, True))}
    for key in list(made):
        if rng.random() < (.03 if key in ('command', 'data_id') else .2):
            del made[key]
    return made


def edges(make):
    yield 'words', None
    for odd in ({}, {'command': 'drop'}, {'command': 'drop', 'data_id': 'D-1'}, {'command': 'analyse', 'data_id': 'D-1', 'keep': True},
                {'command': 'send', 'to': 'SAT-02'}, {'command': 'send', 'data_id': 'D-1'}, 'send it', None, 5, [], [{'command': 'drop'}]):
        yield 'command', odd
    whole = make.quiet(links=[make.link('SAT-01')], neighbours=[make.neighbour('SAT-01', contact=100.0)], data=[make.datum('D-1', 'raw')], routes={'SAT-01': ['SAT-02', 'SAT-01']})
    yield 'view', whole
    for path in (('run_id',), ('seq',), ('utc',), ('satellite',), ('satellite', 'sunlit'), ('resources', 'storage_used_mb'), ('links', 0, 'range_km'), ('neighbours', 0, 'backlog'),
                 ('next_ground_contact_s',), ('data', 0, 'size_mb'), ('data', 0, 'replicas'), ('events',)):
        yield 'missing', (whole, path)


def cases(rng, count):
    make = views()
    yield from edges(make)
    while True:
        kind = rng.choice(('view', 'state', 'link', 'scene', 'command', 'command'))
        yield kind, make.view(rng, routes=rng.random() < .3) if kind == 'view' else {'state': state, 'link': link, 'scene': scene, 'command': command}[kind](rng)


def run(case):
    from engine.contracts import sdc
    kind, record = case
    if kind == 'words':
        return sdc.SOURCES, sdc.SOURCE_SIMULATION, sdc.SOURCE_EM, sdc.SOURCE_SOFTWARE, sdc.COMMANDS, sdc.FUNCTIONS
    native = reading()
    if kind == 'missing':
        whole, (*way, last) = record
        inside = whole = json.loads(json.dumps(whole))
        for step in way:
            inside = inside[step]
        value = inside.pop(last)
        assert value is not ...
        return inside[last] if native is None else native.echo_view(whole)
    if kind == 'command':
        defect, name, judged, told = by_hand(sdc, record) if native is None else native.echo_command(record)
        return defect, name, judged, json.dumps(told, ensure_ascii=False)
    return json.dumps(record if native is None else getattr(native, f'echo_{kind}')(record), ensure_ascii=False)


def reading():
    """The C++ side of every record, or nothing on the reference."""
    if importlib.util.find_spec('foundation.native') is None:
        return None
    from foundation.native import load
    return load('sdc_checks')


def by_hand(sdc, command):
    """A command as SdcRun.apply reads it."""
    def text(value):
        return value if isinstance(value, str) else ''
    name = command.get('command') if isinstance(command, dict) else None
    if not isinstance(command, dict) or not isinstance(name, str) or name not in sdc.COMMANDS:
        return 'unknown_command', name, False, None
    if any(key not in command for key in sdc.COMMANDS[name]):
        return 'missing_field', name, False, None
    told = {'function': command['function']} if command.get('function') in sdc.FUNCTIONS else {}
    told.update(command=name, data_id=text(command['data_id']))
    if 'to' in sdc.COMMANDS[name]:
        told['to'] = text(command['to'])
    judged = name == 'analyse' and isinstance(command['keep'], bool) and command.get('alert') in (None, 'urgent', 'normal')
    if judged:
        told['keep'] = command['keep']
        told.update({key: command[key] for key in ('cloud_fraction', 'objects') if type(command.get(key)) in (int, float)})
        if command.get('alert') is not None:
            told['alert'] = command['alert']
    return None, name, judged, told
