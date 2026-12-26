"""Around the map: sources of the library, risk around an aircraft, what a camera reports, zones, weather, the prepared day, the lists."""
import base64
import gzip
import io
import json
import math

from given_day import control, load, timetable

WEIGHT = 5
SEEN = {'session_id': 'session-1', 'entity_id': 'aircraft:1', 'camera': 'front', 'frame_id': 1, 'captured_at': 1234.5, 'width': 576, 'height': 288}


def ecef(lat, lon, alt):
    a, e2 = 6378137., 6.69437999014e-3
    lat, lon = math.radians(lat), math.radians(lon)
    n = a / math.sqrt(1 - e2 * math.sin(lat) ** 2)
    return [(n + alt) * math.cos(lat) * math.cos(lon), (n + alt) * math.cos(lat) * math.sin(lon), (n * (1 - e2) + alt) * math.sin(lat)]


def sighting(track='7', kind='drone', lat=37.55, lon=127.0, alt=300., **extra):
    return {'track_id': track, 'class_name': 'Drone', 'kind': kind, 'confidence': .8, 'latitude_deg': lat, 'longitude_deg': lon, 'altitude_m': alt,
            'position_ecef_m': ecef(lat, lon, alt), 'sigma_m': 12., 'heading_deg': 90., **extra}


async def story(s):
    for path in ('/api/health', '/api/v1/solutions', '/api/visual-assets', '/api/live/snapshot?scope=none', '/api/live/snapshot?scope=wrong', '/openapi.json', '/docs', '/docs/oauth2-redirect', '/redoc', '/',
                 '/api/airspace/status', '/api/airspace', '/api/airspace?refresh=true', '/api/airspace?refresh=x', '/api/live/weather', '/api/v1/aam-watch/clock', '/api/v1/aam-watch/weather',
                 '/api/v1/aam-watch/weather?region=ulsan', '/api/v1/aam-watch/weather?region=mars', '/api/v1/aam-watch/none/day', f'/api/v1/aam-watch/{"a" * 20}/day'):
        await s.get(path)
    for view in ({'lamin': 37.2, 'lamax': 37.8, 'lomin': 126.5, 'lomax': 127.3}, {'lamin': 37.8, 'lamax': 37.2, 'lomin': 126.5, 'lomax': 127.3}, {'west': 126.5, 'south': 37.2, 'east': 127.3, 'north': 37.8}, {'latitude': 37.5, 'longitude': 127., 'height_m': 20000}, {'west': 'x'}, []):
        await s.post('/api/live/view', view)
    await s.post('/api/live/view', body=b'{')
    await s.post('/api/live/view', {}, headers={'origin': 'http://elsewhere'})
    # the sources
    at = '/api/library/sources'
    await s.get(at)
    for change in ({'sources': {'aircraft': {'poll_seconds': 120, 'enabled': False}}}, {'sources': {'aircraft': {'poll_seconds': 2}}}, {'sources': {'aircraft': {'poll_seconds': 'x'}}}, {'sources': {'nothing': {}}},
                   {'sources': {'uam': {'enabled': False}}}, {'sources': {'uam': {'enabled': True}}}, {}, []):
        await s.put(at, change)
    await s.put(at, body=b'{')
    await s.get(at, label='changed')
    await s.post(f'{at}/none/retry')
    await s.post(f'{at}/celestrak/retry')
    # the prepared day of the watch
    revision = '0123456789abcdef0123'
    folder = s.workspace / 'aam_watch' / revision
    folder.mkdir(parents=True)
    for part in ('day', '7'):
        (folder / f'{part}.json.gz').write_bytes(gzip.compress(json.dumps({'part': part, 'tracks': [[1.5, 2.25]]}).encode(), mtime=0))
    (folder.parent / 'current').write_text(revision, encoding='ascii')
    for address in ('clock', f'{revision}/day', f'{revision}/7', f'{revision}/8', f'{revision}/1234'):
        await s.get(f'/api/v1/aam-watch/{address}', label='with a prepared day')
    # what a camera reports
    at = '/api/perception/observations'
    await s.get(at)
    for body in ({'ownship_id': 'scenario:UAM0001', 'state_time': 10., 'objects': [sighting(), sighting('8', 'bird', alt=120., velocity_ecef_mps=[1, 2, 3], range_m=80, sightings=4)]},
                 {'ownship_id': 'scenario:UAM0001', 'state_time': -1, 'objects': []}, {'ownship_id': '', 'state_time': 1, 'objects': []}, {'ownship_id': 'a', 'state_time': 1, 'objects': [sighting(lat=95)]},
                 {'ownship_id': 'a', 'state_time': 1, 'objects': [{'track_id': '1', 'position_ecef_m': [1, 2, 3]}]}, {'ownship_id': 'a', 'state_time': 1, 'objects': [{}] * 500}, []):
        await s.post(at, body)
    await s.post(at, body=b'x' * 65537)
    await s.post(at, body=b'x')
    await s.post(at, {}, headers={'origin': 'http://elsewhere'})
    await s.get(at, label='two seen')
    await s.wait(30)
    await s.get(at, label='long after')
    # the picture detector (its answers need the network of the laboratory; here what it refuses, and what it says without one)
    from PIL import Image
    image = io.BytesIO()
    Image.new('RGB', (576, 288), (90, 120, 160)).save(image, 'JPEG')
    picture = base64.b64encode(image.getvalue()).decode()
    await s.get('/api/camera/model')
    for body in ({**SEEN, 'image_base64': 'bad'}, {**SEEN, 'image_base64': picture, 'width': 5}, {**SEEN, 'image_base64': picture}, [], {}):
        await s.post('/api/camera/detect', body)
    await s.post('/api/camera/detect', {}, headers={'origin': 'http://elsewhere'})
    await s.post('/api/camera/detect', body=b'A' * (1024 * 1024 + 8193))
    await s.delete('/api/camera/session/session-1')
    await s.delete('/api/camera/session/session-1', headers={'origin': 'http://elsewhere'})
    await s.delete(f'/api/camera/session/{"x" * 97}')
    # risk around an aircraft of a running day
    at = '/api/prediction/risk'
    await s.get(f'{at}/config')
    for query in ('', '?entity_id=none', f'?entity_id={"x" * 161}', '?entity_id=a&radius_m=5', '?entity_id=a&horizon_s=7', '?entity_id=a&altitude_band_m=x'):
        await s.get(f'{at}{query}')
    await load(s, timetable(s.root, 24, '07:00:00'))
    await control(s, 'open_control')
    await control(s, 'play', speed=10)
    for part in range(16):
        await s.wait(5)
        await control(s, 'renew_control')
    s.sure((await s.get('/api/simulation/scenario/status', keep=False)).json.get('state') == 'playing', 'a day that plays')
    world = (await s.get('/api/live/snapshot', label='during the day')).json
    flying = [row for row in world['entities'] if row.get('altitude_m', 0) or row.get('kind') == 'uam'][:4]
    for row in flying:
        for query in ('', '&radius_m=10000&horizon_s=15&altitude_band_m=all', '&radius_m=500&horizon_s=5&altitude_band_m=100'):
            await s.get(f'{at}?entity_id={row["entity_id"]}{query}')
    # twenty sightings of half a second at the speed of the clock on the wall: enough for a prediction
    await control(s, 'play', speed=1)
    air = [row for row in flying if row['kind'] == 'uam'] or flying
    for part in range(36):
        await s.wait(.5)
        for row in air[:2]:
            shown = await s.get(f'{at}?entity_id={row["entity_id"]}&radius_m=10000&horizon_s=15&altitude_band_m=all', label=f'{part} half seconds', keep=part % 12 == 11)
    s.note('the last risk', [shown.json.get('status'), shown.json.get('reason'), [track.get('status') for track in shown.json.get('tracks', [])]])
    world = (await s.get('/api/live/snapshot', label='later in the day')).json
    if flying:
        own, now = next((row for row in world['entities'] if row['entity_id'] == flying[0]['entity_id']), flying[0]), world['state_time']
        x, y, z = own['position_ecef_m']
        track = {'entity_id': 'intruder:test:drone:1', 'kind': 'drone', 'samples': [[now - 1 + part * .5, x + 60, y + 40 + part * 3, z] for part in range(3)]}
        epoch = world.get('epoch', 0)
        for body in ({'epoch': epoch, 'tracks': [track]}, {'epoch': epoch + 4, 'tracks': [track]}, {'epoch': epoch, 'tracks': [{**track, 'entity_id': own['entity_id']}]}, {'epoch': epoch, 'tracks': [{**track, 'samples': [[1, 0, 0, 0]]}]}, []):
            await s.post(f'{at}?entity_id={own["entity_id"]}', body)
        await s.post(f'{at}?entity_id={own["entity_id"]}', body=b'x' * 65537)
        await s.post(f'{at}?entity_id={own["entity_id"]}', {}, headers={'origin': 'http://elsewhere'})
    for change in ({'radius_m': 5000, 'horizon_s': 10}, {'radius_m': 1}, {'nothing': 1}, {'enabled': False}, []):
        await s.put(f'{at}/config', change)
    await s.put(f'{at}/config', {'enabled': True}, headers={'origin': 'http://elsewhere'})
    if flying:
        await s.get(f'{at}?entity_id={flying[0]["entity_id"]}', label='switched off')
    await control(s, 'stop')
