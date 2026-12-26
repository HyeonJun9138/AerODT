"""The program of the second computer: a flight with sensors, its packets, pauses and faults, its console, a whole fleet from a table."""
from given_day import timetable
from given_physical import SAVED, physical_app

WEIGHT = 6
LIMIT_S = 1200
AT = '/api/v1'
WITH_DASHBOARD = True
PROGRAM = {'configuration.rules.revision': ('any', 'the fingerprint of the files of the program itself'),
           'configuration.rules.files': ('any or none', 'the fingerprint of the files of the program itself')}


def app(root, workspace):
    example = root / 'data/simulation/examples/seoul_uam'
    kept = workspace / 'physical/simulation'
    kept.mkdir(parents=True, exist_ok=True)
    for name in ('vertiports.json', 'routes.json'):
        (kept / name).write_bytes((example / name).read_bytes())
    return physical_app(workspace / 'physical', autostart=False)


async def look(s, label):
    status = (await s.get(f'{AT}/status', label=label)).json
    process = status.get('process_id', '')
    for query in ('', f'?after=0&process={process}', f'?after=40&process={process}', f'?process={process}&delivery=latest', f'?process={process}&aircraft_id=UAM1', f'?process={process}&delivery=latest&shard=1&shards=4'):
        await s.get(f'{AT}/telemetry{query}', label=label)
    for path in ('flight-plan', 'truth', 'operations', 'console/operations', 'operations?run_id=none&after=3'):
        await s.get(f'{AT}/{path}', label=label, loose=PROGRAM)


async def story(s):
    for path in ('/', '/console.js', '/console.css', '/console_stream.js', '/console_connection.js', '/console_fleet.js', f'{AT}/console', f'{AT}/console/connection', f'{AT}/console/catalog/none', f'{AT}/operations?after=-1', f'{AT}/telemetry?delivery=none', f'{AT}/telemetry?shards=9', f'{AT}/telemetry?shards=2'):
        await s.get(path)
    await s.get(f'{AT}/console/connection', client='10.0.0.7', label='from another computer')
    await look(s, 'before a flight')
    for action in ('dance', 'disconnect', 'suspend'):
        await s.post(f'{AT}/console/connection/{action}', {})
    await s.post(f'{AT}/console/connection/connect', {'host': 'not an address'})
    await s.post(f'{AT}/console/connection/connect', {}, client='10.0.0.7', label='from another computer')
    for profile in ('ideal', 'stochastic', 'none', 5):
        await s.put(f'{AT}/sensor-profile', {'profile': profile})
    await s.put(f'{AT}/sensor-profile', [])
    await s.put(f'{AT}/sensor-profile', {'profile': 'ideal'}, client='10.0.0.7', label='from another computer')
    for body in ({'action': 'dance'}, [], {}):
        await s.post(f'{AT}/control', body)
    await s.post(f'{AT}/control', {'action': 'stop'}, headers={'origin': 'http://elsewhere'})
    await s.post(f'{AT}/control', {'action': 'restart'})
    await s.wait(3)
    await look(s, 'flying')
    for action, seconds in (('gnss_outage', 3), ('pause', 2), ('resume', 4), ('restart', 6)):
        await s.post(f'{AT}/control', {'action': action})
        await s.wait(seconds)
        await look(s, f'after {action}')
    await s.wait(100)
    await look(s, 'at the end')
    # the console: a plan of its own, a table of flights
    own = {**SAVED, 'flight': {**SAVED['flight'], 'aircraft_id': 'OTHER1', 'flight_id': 'FPL2'}}
    alone = (await s.post(f'{AT}/console/import?kind=plan', own, headers={'x-aerodt-filename': 'own.json'})).json.get('plan_id')
    table = (await s.post(f'{AT}/console/import?kind=plan', body=timetable(s.root, 10), headers={'x-aerodt-filename': 'day.csv'})).json.get('plan_id')
    await s.post(f'{AT}/console/import?kind=environment', body=(s.root / 'data/simulation/examples/seoul_uam/vertiports.json').read_bytes(), label='only the ports')
    for kind, body in (('plan', b'broken,file\n1,2'), ('plan', b'{"schema_version": 7}'), ('none', b'{}'), ('environment', b'{}'), ('plan', b'')):
        await s.post(f'{AT}/console/import?kind={kind}', body=body, label='refused')
    await s.get(f'{AT}/console', label='with two plans')
    flights = (await s.get(f'{AT}/console/catalog/{table}')).json.get('flights', [])
    await s.get(f'{AT}/console/catalog/{alone}')
    first = flights[0]['flight_id'] if flights else 'none'
    single = {'plan_id': table, 'flight_id': first, 'time_mode': 'plan', 'repeat': False, 'terrain': 'flat', 'flat_height_m': 20}
    for change in ({}, {'plan_id': alone, 'flight_id': 'FPL2', 'time_mode': 'now'}, {'plan_id': 'none'}, {'flight_id': 'none'}, {'seed': -1}, {'terrain': 'moon'}, {'scope': 'city'}, {'time_mode': 'at', 'start_at': '2027-01-01T10:00'}, {'scope': 'fleet'}):
        await s.post(f'{AT}/console/preview', {**single, **change})
    await s.post(f'{AT}/console/start', {**single, 'plan_id': 'none'})
    await s.post(f'{AT}/console/start', single)
    await s.wait(8)
    await look(s, 'a flight of the table')
    await s.post(f'{AT}/console/start', {**single, 'scope': 'fleet', 'seed': 5})
    for part in range(3):
        await s.wait(10)
        await look(s, f'the fleet {part}')
    await s.post(f'{AT}/control', {'action': 'stop'})
    await s.wait(1)
    await look(s, 'stopped')
