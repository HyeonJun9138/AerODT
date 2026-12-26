"""Satellites: the cluster simulation, its scenarios and faults, execution targets, orbit design, the three missions."""
import argparse
import importlib.util

WEIGHT = 4


async def story(s):
    first = await s.get('/api/sdc')
    config = (await s.get('/api/sdc/configuration')).json
    # by hand: single steps, a wrong action, a wrong speed, another page
    await s.post('/api/sdc/run/step', {'value': 3})
    await s.post('/api/sdc/run/step', {})
    for wrong in ({'value': 0}, {'value': 1001}, {'value': True}, {'value': 'two'}):
        await s.post('/api/sdc/run/step', wrong)
    await s.post('/api/sdc/run/fly', {})
    await s.post('/api/sdc/run/speed', {'value': 7})
    await s.post('/api/sdc/run/step', {}, headers={'origin': 'http://elsewhere'})
    await s.post('/api/sdc/run/step', body=b'[1]')
    # a fault of each kind while it plays
    order = [row['id'] for row in first.json['satellites']]
    link = next(row for row in first.json['links'] if row['kind'] == 'isl') if first.json.get('links') else {'a': order[0], 'b': order[1]}
    await s.post('/api/sdc/run/speed', {'value': 300})
    await s.post('/api/sdc/run/start', {})
    await s.wait(3)
    await s.get('/api/sdc')
    await s.post('/api/sdc/faults', {'kind': 'node', 'target': order[2], 'duration_s': 86400})
    await s.post('/api/sdc/faults', {'kind': 'link', 'target': link.get('id') or f'{link["a"]}~{link["b"]}', 'duration_s': 600})
    await s.post('/api/sdc/faults', {'kind': 'link', 'target': link['a'], 'duration_s': 900})
    await s.post('/api/sdc/faults', {'kind': 'station', 'target': config['stations'][0]['id'], 'duration_s': 60})
    for wrong in ({'kind': 'storm', 'target': order[0], 'duration_s': 60}, {'kind': 'node', 'target': 'SAT-99', 'duration_s': 60},
                  {'kind': 'node', 'target': order[0], 'duration_s': -1}, {}):
        await s.post('/api/sdc/faults', wrong)
    await s.wait(4)
    await s.get('/api/sdc')
    await s.delete('/api/sdc/faults/F-001')
    await s.delete('/api/sdc/faults/F-001')
    await s.post('/api/sdc/run/speed', {'value': 1200})
    await s.wait(6)
    await s.get('/api/sdc')
    await s.post('/api/sdc/run/pause', {})
    await s.get('/api/sdc/record')
    await s.post('/api/sdc/run/step', {'value': 1000})
    await s.post('/api/sdc/run/reset', {})
    # another configuration, a short one, flown to its end
    small = {**config, 'constellation': {**config['constellation'], 'planes': 2, 'per_plane': 9}, 'scenario': {**config['scenario'], 'duration_s': 3600}}
    await s.put('/api/sdc/configuration', small)
    await s.post('/api/sdc/run/step', {'value': 1000})
    await s.post('/api/sdc/run/start', {})
    await s.post('/api/sdc/run/step', {'value': 1000})
    await s.post('/api/sdc/run/step', {'value': 1000})
    await s.post('/api/sdc/run/step', {'value': 1000})
    await s.post('/api/sdc/run/start', {})
    await s.get('/api/sdc/record')
    for wrong in ({'constellation': {'planes': 0}}, {'constellation': 'many'}, {'scenario': {'duration_s': -5}}, {'nothing': 1}):
        await s.put('/api/sdc/configuration', wrong)
    # the four stories of the cluster
    for scenario in ('n1', 'n2', 'a1', 'a3'):
        await s.put('/api/sdc/scenario', {'id': scenario})
        await s.post('/api/sdc/run/speed', {'value': 10})
        await s.post('/api/sdc/run/start', {})
        for _ in range(4):
            await s.wait(2)
            await s.get('/api/sdc')
        await s.post('/api/sdc/run/speed', {'value': 60})
        await s.wait(8)
        await s.get('/api/sdc/record')
    for wrong in ({'id': 'zz'}, {'id': 4}):
        await s.put('/api/sdc/scenario', wrong)
    await s.put('/api/sdc/scenario', {'id': None}, headers={'origin': 'http://elsewhere'})
    await s.put('/api/sdc/scenario', {'id': None})
    await s.get('/api/sdc/missions')
    await targets(s, order)
    await orbits(s, config)


async def targets(s, order):
    """An execution target of our own: the reference program of the kit, on this computer."""
    await s.get('/api/sdc/kit/sdc_operating_functions.py')
    path = s.root / 'solutions/satellite/verification/ui/sdc/kit/reference_operations_sw.py'
    spec = importlib.util.spec_from_file_location('reference_operations_sw', path)
    kit = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(kit)
    import asyncio
    server = await asyncio.start_server(lambda reader, writer: kit.serve(reader, writer, 'REF-1', .05, True), '127.0.0.1', 0, limit=kit.MAX_LINE_BYTES)
    port = server.sockets[0].getsockname()[1]
    s.ports.add(port)
    loose = {'bindings[*].port': ('any', 'the port is a free one of the computer'), 'binding.port': ('any', 'the port is a free one of the computer'),
             'notes[*].message': ('port', 'the port is a free one of the computer'), 'configuration.bindings.**': ('any', 'the port'),
             'bindings[*].last_input.at_unix_ms': ('any', 'clock of the socket')}
    unit = f'/api/sdc/targets/{order[0]}'
    await s.put('/api/sdc/targets/SAT-02', {'kind': 'em', 'host': '127.0.0.1', 'port': 47999})
    await s.put(unit, {'kind': 'em', 'host': '8.8.8.8', 'port': 47001})
    await s.put(unit, {'kind': 'pc', 'host': '127.0.0.1', 'port': 47001})
    await s.put('/api/sdc/targets/SAT-77', {'kind': 'em', 'host': '127.0.0.1', 'port': 47001})
    await s.put(unit, {'kind': 'sw', 'host': '127.0.0.1', 'port': port}, client='192.168.0.50', loose=loose)
    await s.put(unit, {'kind': 'sw', 'host': '127.0.0.1', 'port': port}, loose=loose)
    await s.wait(2)
    await s.get('/api/sdc', loose=loose)
    await s.post('/api/sdc/run/start', {}, loose=loose)
    await s.wait(5)
    await s.get('/api/sdc', loose=loose)
    await s.post(f'{unit}/inject', {'battery_soc': .2, 'sunlit': False, 'ground_in_view': True, 'scene': {'cloud_fraction': .1, 'objects': 5}}, loose=loose)
    await s.wait(1)
    await s.get('/api/sdc', loose=loose)
    for wrong in ({'battery_soc': -1}, {'sunlit': 3}, {'colour': 1}, {'scene': {'objects': 9999}}):
        await s.post(f'{unit}/inject', wrong, loose=loose)
    await s.post('/api/sdc/targets/SAT-02/inject', {})
    await s.get('/api/sdc/record', loose=loose)
    await s.delete('/api/sdc/targets/SAT-02', loose=loose)
    await s.delete(unit, loose=loose)
    await s.delete(unit, client='192.168.0.50')
    server.close()


async def orbits(s, config):
    target = config['targets'][0]['id']
    await s.post('/api/sdc/orbit-design', {'constellation': {'planes': 1, 'per_plane': 9}, 'hours': 2})
    await s.post('/api/sdc/orbit-design', {'hours': 1, 'opportunity': {'target_id': target, 'light': 'day'}})
    await s.post('/api/sdc/orbit-design', {'hours': 24, 'constellation': {'planes': 2, 'per_plane': 4, 'altitude_km': 600, 'inclination_deg': 97.6}})
    from solutions.satellite.mission_simulation.configuration import ISDC_CLUSTER
    await s.post('/api/sdc/orbit-design', {'hours': 3, 'constellation': {'layout': 'orbits', 'orbits': [dict(orbit) for orbit in ISDC_CLUSTER]}})
    for wrong in ({'opportunity': {}}, {'hours': 500}, {'hours': 'long'}, {'constellation': {'altitude_km': 10}}):
        await s.post('/api/sdc/orbit-design', wrong)
    await s.post('/api/sdc/orbit-design', body=b'x' * 70000)
