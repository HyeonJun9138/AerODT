"""A small day: loaded, played, watched from every side, stopped, its records, its files; and what is refused without one.

What a running day sends to the browser message by message is the work of tests/native_parity/session_day.py; here only a
few of those messages are kept, between the other answers.
"""
from given_day import AT, ECHO, control, kept_files, load, timetable

WEIGHT = 11
LIMIT_S = 1500
CONTEXT = '/api/operations/context'
WRITING = {**ECHO, 'files[*].bytes': ('within 40000', 'the files of a playing day: what waits in memory is not in them yet, the recorder in C++ passes it on earlier; afterwards the files are compared line by line')}
COMMAS = 'an answer of the server with commas for middle dots (repair 3 of 2026-12-25) is shorter by two bytes for each and has another digest'
SHORTER = {'rows[*].*bytes': ('within 4000', COMMAS), 'rows[*].payload_ref': ('any', COMMAS), 'rows[*].*digest': ('any', COMMAS)}
VIEWS = ('', '/status', '/events', '/events?since=5&limit=10', '/holds', '/pilots', '/passengers', '/vertiports', '/recording', '/manual/offers')


async def look(s, label, flight, aircraft, ports):
    for view in VIEWS:
        await s.get(AT + view, label=label, loose=WRITING if view == '/recording' else None)
    for path in (f'{AT}/flights/{flight}', f'{AT}/aircraft/{aircraft}', f'{AT}/aircraft/{aircraft}/track', f'{AT}/vertiports/{ports[0]}', f'{AT}/vertiports/{ports[1]}',
                 f'{CONTEXT}/status', f'{CONTEXT}/revision', f'{CONTEXT}/vertiports', f'{CONTEXT}/vertiports/{ports[0]}', f'{CONTEXT}/vertiports/{ports[1]}/schedule',
                 f'{CONTEXT}/pilots', f'{CONTEXT}/aircraft/{aircraft}', f'{CONTEXT}/passengers', '/api/live/snapshot', f'/api/live/trajectory/scenario:{aircraft}', f'/api/live/trajectory/{aircraft}'):
        await s.get(path, label=label)


async def analysis(s, label, flight, port, aircraft, recording=''):
    at, more = '/api/simulation/analysis', f'&recording={recording}' if recording else ''
    first = f'?recording={recording}' if recording else ''
    await s.get(at + first, label=label)
    for query in ('?page=1', '?page=2&page_size=3', f'?vertiport={port}', f'?aircraft={aircraft}', '?status=completed', '?hour=6', '?delay_bin=0', '?query=UAM', '?page=0', '?page_size=101'):
        await s.get(f'{at}/sorties{query}{more}', label=label)
    await s.get(f'{at}/sorties/{flight}{first}', label=label)
    await s.get(f'{at}/sorties/none{first}', label=label)
    await s.get(f'{at}/export{first}', label=label)
    diagnosis = await s.get(f'{at}/diagnostics{first}', label=label, loose=ECHO)
    snapshot = (diagnosis.json.get('meta') or {}).get('snapshot_id', '') if diagnosis.status == 200 else ''
    await s.get(f'{at}/diagnostics?origin={port}&page_size=2{more}', label=label, loose=ECHO)
    await s.get(f'{at}/diagnostics/sorties/{flight}?snapshot_id={snapshot}{more}', shown=f'{at}/diagnostics/sorties/{flight}?snapshot_id=ITS OWN{more}', label=label, loose=ECHO)
    await s.get(f'{at}/diagnostics/sorties/{flight}?snapshot_id=old{more}', label=label, loose=ECHO)
    await s.get(f'{at}/diagnostics/export?snapshot_id={snapshot}{more}', shown=f'{at}/diagnostics/export?snapshot_id=ITS OWN{more}', label=label, loose=ECHO)


async def fleet(s, label):
    """Every aircraft of the day, with all the figures of its state; how many of them move."""
    moving = 0
    for row in (await s.get('/api/live/snapshot', label=label)).json['entities']:
        state = (await s.get(f'{AT}/aircraft/{row["entity_id"].removeprefix("scenario:")}', label=label)).json
        moving += bool((state.get('state') or {}).get('flight_id'))
        await s.get(f'/api/live/trajectory/{row["entity_id"]}', label=label)
    return moving


async def story(s):
    await look(s, 'no day', 'FPL000001', 'UAM0001', ('VP001', 'VP013'))
    await analysis(s, 'no day', 'FPL000001', 'VP001', 'UAM0001')
    for path in ('/environment', '/decisions', '/profile', '/vertiports/none'):
        await s.get(CONTEXT + path)
    await control(s, 'play')
    await control(s, 'dance')
    content = timetable(s.root, 24)
    header = content.split(b'\r\n')[0]
    for wrong in (b'', b'no table', header, content.replace(b'VP013', b'VP999'), content.replace(b'06:30:00', b'25:99:00', 1)):
        await load(s, wrong, 'refused file')
    loaded = (await load(s, content)).json
    flights = (await s.get(AT, label='loaded')).json
    rows = [line.split(b',') for line in content.split(b'\r\n')[1:4]]
    flight, aircraft, ports = rows[0][2].decode(), rows[0][3].decode(), (rows[0][8].decode(), rows[0][10].decode())
    await look(s, 'loaded', flight, aircraft, ports)
    # who may give orders
    await control(s, 'play', 'other')
    await control(s, 'open_control')
    await control(s, 'open_control', 'other')
    await control(s, 'pause', 'other')
    # a page that was loaded again takes the controls of its former self, once
    for console, former in (('again', 'nobody'), ('again', 'x' * 200), ('again', 'story'), ('story', 'again')):
        await s.post(f'{AT}/control', {'action': 'open_control', 'scenario_id': loaded.get('scenario_id')}, headers={'x-aerodt-console': console, 'x-aerodt-previous-console': former}, label=f'{console} was {former[:9]}')
    await control(s, '', speed=None)
    await control(s, '', speed=1e9)
    await control(s, '', speed=-1)
    await control(s, 'play', scenario_id='another')
    await s.post('/api/simulation/scenario/example', {}, label='while one is in use')
    await s.put('/api/simulation/vertiports/VP001', {'name': 'x'}, label='while one is in use')
    socket = await s.socket('/ws/live?scope=uam', 'live')
    await socket.receive(5)
    await control(s, 'play', speed=30)
    await control(s, 'play', speed=10, flight_weather={'version': 1, 'temperature_c': 12, 'pressure_hpa': 1009, 'wind_north_mps': 3, 'wind_east_mps': 2, 'rain_mm_h': 1, 'snow_water_mm_h': 0})
    for part in range(3):
        for _ in range(4):
            await s.wait(5)
            await control(s, 'renew_control')
        await socket.receive(5, label=f'part {part}')
        await look(s, f'playing {part}', flight, aircraft, ports)
        s.sure(await fleet(s, f'playing {part}'), 'aircraft of the day that move')
    await analysis(s, 'playing', flight, ports[0], aircraft)
    await s.get('/api/simulation/vertiports/edit-state', label='playing')
    await control(s, 'pause')
    await s.wait(5)
    await s.get(f'{AT}/status', label='paused')
    await control(s, 'play', speed=8)
    for part in range(8):
        for _ in range(4):
            await s.wait(6)
            await control(s, 'renew_control')
        await s.get(f'{AT}/status', label=f'later {part}')
        await fleet(s, f'later {part}')
    await look(s, 'late', flight, aircraft, ports)
    done = (await s.get('/api/simulation/analysis/sorties?status=completed', label='late', keep=False)).json
    s.sure(done.get('rows') or done.get('sorties') or done.get('total'), 'flights that were completed')
    await socket.close()
    await analysis(s, 'late', flight, ports[0], aircraft)
    flows = (await s.get('/api/simulation/analysis/flows?limit=200', loose=SHORTER)).json
    await s.get('/api/simulation/analysis/flows?limit=20&before=60', loose=SHORTER)
    await s.get('/api/simulation/analysis/flows?limit=0')
    digest = next((row['payload_ref'] if isinstance(row.get('payload_ref'), str) else row['payload_digest'] for row in flows['rows'] if row.get('payload_ref') or row.get('payload_digest')), '0' * 64)
    await s.get(f'/api/simulation/analysis/flow-payload/{digest}', loose={'payload_ref': ('any', COMMAS), 'payload.response.bytes': ('within 4000', COMMAS)})
    await s.get('/api/simulation/analysis/flow-payload/none')
    await control(s, 'stop')
    await look(s, 'stopped', flight, aircraft, ports)
    kept_files(s, 'stopped')
    for kind in ('scenario_flights', 'scenario_tracks', 'scenario_holds'):
        await s.get(f'/api/library/exports/{kind}')
    records = (await s.get('/api/simulation/analysis/records')).json
    flown = [row.get('id') or row.get('recording') or row.get('run_id') for row in records.get('records', [])]
    if flown:
        await analysis(s, 'a record', flight, ports[0], aircraft, flown[0])
    await analysis(s, 'no such record', flight, ports[0], aircraft, 'none')
    await s.get('/api/simulation/analysis/flow-records', loose={'records[*].modified': ('any', 'the time of the file on the disk')})
    await s.get('/api/simulation/analysis/flows?run_id=none')
    await control(s, 'reset')
    await control(s, 'release_control')
    await control(s, 'renew_control')
    await control(s, 'close_control')
    await s.delete(AT, headers={'x-aerodt-console': 'story', 'x-aerodt-scenario': 'other'})
    await control(s, 'open_control')
    await s.wait(40)
    await s.delete(AT, headers={'x-aerodt-console': 'other', 'x-aerodt-scenario': 'other'})
    await s.delete(AT, headers={'x-aerodt-console': 'story', 'x-aerodt-scenario': str(loaded.get('scenario_id', ''))})
    await control(s, 'close_control')
    await s.delete(AT, headers={'x-aerodt-console': 'story', 'x-aerodt-scenario': (await s.get(f'{AT}/status', keep=False)).json.get('scenario_id', '')}, label='closed')
    s.sure(not (await s.get(f'{AT}/status', label='unloaded')).json.get('loaded'), 'the day unloaded')
    await s.delete(AT)
