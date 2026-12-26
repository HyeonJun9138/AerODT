"""Live aircraft, satellites and weather out of made sources: collected, estimated, propagated, streamed, thinned out, failing, kept and shown again."""
import math

WEIGHT = 4
MODELS = ({'state_estimation': 'coordinated_turn_v1'}, {'trajectory_prediction': 'gru_direct_v1_1'}, {'trajectory_prediction': 'coordinated_turn_v1'}, {'state_estimation': 'constant_velocity_v1', 'trajectory_prediction': 'constant_velocity_v1'},
          {'trajectory_prediction': 'same_as_estimation'})
START = 1_791_590_400.
CALLS = {'aircraft': 0, 'broken': 0}


def elements(count):
    """Satellites of all kinds of orbit: low, polar, eccentric, high; two that cannot be right."""
    from datetime import datetime, timezone
    rows = []
    for index in range(count):
        epoch = datetime.fromtimestamp(START - 3600 * (index % 30), timezone.utc).strftime('%Y-%m-%dT%H:%M:%S.%f')
        motion, ecc, incl = ((15.2, .001, 53), (14.2, .0004, 97.6), (2.00563, .01, 55), (1.00271, .0002, .1), (2.006, .72, 63.4))[index % 5]
        rows.append(dict(OBJECT_NAME='ISS (ZARYA)' if index == 0 else f'MADE {index}', OBJECT_ID=f'2026-{index:03d}A', NORAD_CAT_ID=25544 if index == 0 else 70000 + index, EPOCH=epoch, MEAN_MOTION=motion + .003 * (index % 7),
                         ECCENTRICITY=ecc, INCLINATION=incl, RA_OF_ASC_NODE=(index * 111.246117) % 360, ARG_OF_PERICENTER=(index * 47.3) % 360, MEAN_ANOMALY=(index * 137.507764) % 360, EPHEMERIS_TYPE=0,
                         CLASSIFICATION_TYPE='U', ELEMENT_SET_NO=1, REV_AT_EPOCH=0, BSTAR=.0001 * (index % 3), MEAN_MOTION_DOT=0, MEAN_MOTION_DDOT=0))
    return [*rows, {**rows[1], 'NORAD_CAT_ID': 1, 'MEAN_MOTION': 0}, {**rows[2], 'NORAD_CAT_ID': 2, 'ECCENTRICITY': 1.4}, {'OBJECT_NAME': 'nothing'}]


def sources():
    import time

    from server.web_dashboard.application import SourceBinding

    async def satellites():
        return elements(120)

    async def aircraft():
        CALLS['aircraft'] += 1
        now, rows = time.time(), []
        for index in range(12):
            angle = (now - START) / (150 + 20 * index) + index
            rows.append([f'a{index:05x}', f'MADE{index} ', 'Korea', now - index % 3, now, 126.6 + .1 * index + .06 * math.cos(angle), 37.3 + .03 * index + .05 * math.sin(angle), 3000. + 200 * index, False, 90. + index,
                         (-math.degrees(angle)) % 360, (-4., 0., 3.)[index % 3], None, 3100. + 200 * index, None, False, 0])
        rows += [[*rows[0][:13], None, *rows[0][14:]], [*rows[1][:6], 95., *rows[1][7:]], ['short']]
        if CALLS['aircraft'] in (4, 5):
            raise RuntimeError('made to fail')
        return {'time': now, 'states': rows if CALLS['aircraft'] != 6 else rows[:7]}

    async def weather():
        return [{'latitude': 37.5 + .3 * index, 'longitude': 127. - .2 * index, 'current': {'time': '2026-10-10T00:00', 'cloud_cover': 40 + index, 'visibility': 9000. - 2500 * index, 'wind_speed_10m': 4.5 + index,
                 'wind_direction_10m': 250, 'temperature_2m': 14.25, 'weather_code': 3, 'surface_pressure': 1011.5}} for index in range(3)] + [{'latitude': 'x'}, 7]

    async def broken():
        CALLS['broken'] += 1
        raise OSError('made to fail')
    return (SourceBinding('celestrak', 'celestrak_gp', satellites, 7200, persist=True, provenance='fixture'), SourceBinding('opensky', 'opensky_states', aircraft, 15, provenance='fixture'),
            SourceBinding('open_meteo', 'open_meteo_v1', weather, 900, provenance='fixture'), SourceBinding('broken', 'aircraft_v1', broken, 30, provenance='fixture'))


async def story(s):
    sockets = [await s.socket(f'/ws/live{query}', f'live{query}') for query in ('', '?scope=satellite', '?scope=uam')]
    await s.wait(3)
    await s.get('/api/live/snapshot', label='satellites paused')
    await s.put('/api/library/sources', {'sources': {'satellite': {'enabled': True}}})
    await s.wait(4)
    whole = (await s.get('/api/live/snapshot')).json
    kinds = {row['kind'] for row in whole['entities']}
    s.sure({'aircraft', 'satellite'} <= kinds, f'aircraft and satellites, not {kinds}')
    for scope in ('uam', 'satellite', 'none', 'aircraft'):
        await s.get(f'/api/live/snapshot?scope={scope}')
    await s.get('/api/live/weather')
    await s.get('/api/library/sources')
    picked = [row['entity_id'] for kind in ('aircraft', 'satellite') for row in [row for row in whole['entities'] if row['kind'] == kind][:6]]
    # every model that may be chosen for where they are and where they go
    for models in MODELS:
        await s.put('/api/library/sources', {'sources': {job: {'enabled': True, 'model': model} for job, model in models.items()}}, label=' '.join(models.values()))
        await s.wait(6)
        await s.get('/api/live/snapshot?scope=aircraft', label=' '.join(models.values()))
        for identifier in picked[:4]:
            await s.get(f'/api/live/trajectory/{identifier}', label=' '.join(models.values()))
    for part in range(8):
        await s.wait((1, 4, 5, 10, 15, 20, 30, 60)[part])
        await s.get('/api/live/snapshot', label=f'part {part}')
        for socket in sockets:
            while not socket.inbox.empty():
                await socket.receive(.1, keep=False)
            await socket.receive(5, label=f'part {part}')
        for identifier in picked:
            await s.get(f'/api/live/trajectory/{identifier}', label=f'part {part}')
        await s.get('/api/library/sources', label=f'part {part}')
        if part == 3:
            for view in ({'lamin': 30, 'lamax': 45, 'lomin': 120, 'lomax': 135}, {'lamin': -80, 'lamax': 80, 'lomin': -180, 'lomax': 180}):
                await s.post('/api/live/view', view)
        if part == 5:
            await s.put('/api/library/sources', {'sources': {'aircraft': {'enabled': False}}})
            await s.post('/api/library/sources/broken/retry')
            await s.post('/api/library/sources/opensky/retry')
    for socket in sockets:
        await socket.close()
