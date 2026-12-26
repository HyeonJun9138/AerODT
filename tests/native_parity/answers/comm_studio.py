"""Radio study: places, a prepared area, coverage and quality per point, reflections, stored studies.

Preparing a new area asks providers for heights and buildings; that is refused in this comparison, so a made area with
hills and blocks is installed first, the way an import leaves it.
"""
import math

WEIGHT = 3
AT = '/api/v1/comm-studio'
BOUNDS = [127.0, 37.5, 127.02, 37.516]


def prepare(root, workspace):
    from data.terrain.radio_area import RadioAreas
    columns, rows = 41, 41
    terrain = [round(30 + 45 * math.exp(-((x - 12) ** 2 + (y - 25) ** 2) / 60) + 20 * math.exp(-((x - 30) ** 2 + (y - 10) ** 2) / 90), 2)
               for y in range(rows) for x in range(columns)]
    building = [float(24 + 3 * ((x * 7 + y * 3) % 11)) if x % 6 in (2, 3) and y % 7 in (3, 4) else 0. for y in range(rows) for x in range(columns)]
    building[5] = None
    area = {'schema_version': 1, 'id': 'made_hills', 'name': '만든 지역', 'bounds': BOUNDS, 'cols': columns, 'rows': rows, 'terrain_m': terrain, 'building_m': building}
    RadioAreas(workspace).install_custom(area)


async def story(s):
    options = (await s.get(f'{AT}/options')).json
    for path in ('globe', 'geography', 'area/made_hills', 'area/missing', 'area/yeouido', 'studies'):
        await s.get(f'{AT}/{path}')
    places = [('A', 127.004, 37.504), ('B', 127.016, 37.512), ('C', 127.010, 37.508)]
    for preset in options['presets']:
        site = [{'id': name, 'preset': preset['id'], 'lon': lon, 'lat': lat} for name, lon, lat in places[:2]]
        await s.post(f'{AT}/analyze', {'area_id': 'made_hills', 'settings': {'service': preset['service']}, 'sites': site}, label=preset['id'])
        await s.post(f'{AT}/analyze', {'area_id': 'made_hills', 'settings': {'service': preset['service'], 'altitude_m': 300, 'probe': [127.0101, 37.5074]},
                                       'sites': [{**site[0], 'azimuth_deg': 90, 'tilt_deg': 6}]}, label=preset['id'] + ' probe')
    nr = [{'id': name, 'preset': 'nr', 'lon': lon, 'lat': lat, 'azimuth_deg': 40 * index, 'tilt_deg': 4, 'height_m': 35} for index, (name, lon, lat) in enumerate(places)]
    base = {'area_id': 'made_hills', 'name': '대안 A', 'settings': {'service': 'nr'}, 'sites': nr}
    route = [[127.002, 37.502], [127.010, 37.509], [127.018, 37.514]]
    await s.post(f'{AT}/analyze', base)
    await s.post(f'{AT}/analyze', {**base, 'view_bounds': [127.004, 37.504, 127.012, 37.51]}, label='a part')
    await s.post(f'{AT}/analyze', {**base, 'settings': {'service': 'nr', 'route': route}}, label='a route')
    await s.post(f'{AT}/analyze', {**base, 'settings': {'service': 'nr', 'altitude_m': 0, 'min_sinr_db': 20}}, label='low')
    await s.post(f'{AT}/analyze', {**base, 'sites': []}, label='no station')
    for body in ({**base, 'view_bounds': [126.9, 37.5, 126.97, 37.54]}, {**base, 'sites': [{'id': 'S2', 'preset': 'bad'}]}, {**base, 'settings': {'service': ['nr']}},
                 {**base, 'settings': {'service': 'nr', 'reflection_loss_db': 61}}, {**base, 'sites': nr * 6}, {**base, 'settings': {'service': 'nr', 'probe': [127.1, 37.5]}}, {**base, 'area_id': 'missing'}, {**base, 'area_id': 'yeouido'},
                 {**base, 'sites': [{**nr[0], 'height_m': -4}]}, []):
        await s.post(f'{AT}/analyze', body)
    await s.post(f'{AT}/studies', base)
    study = (await s.get(f'{AT}/studies/CS001')).json['study']
    study['sites'][0]['height_m'] = 40
    await s.wait(65)
    await s.put(f'{AT}/studies/CS001', study)
    await s.put(f'{AT}/studies/CS404', study)
    await s.post(f'{AT}/studies', {**base, 'name': ''})
    await s.get(f'{AT}/studies')
    await s.get(f'{AT}/studies/none')
    # a place inside the made area is ready at once; another one asks for data that is not there, and says so
    job = (await s.post(f'{AT}/view/prepare', {'bounds': [127.004, 37.504, 127.014, 37.512]})).json['job']
    await s.get(f'{AT}/areas/jobs/{job["id"]}')
    job = (await s.post(f'{AT}/areas/prepare', {'lon': 126.53, 'lat': 33.49, 'width_km': 1.2, 'height_km': 1.2, 'name': '제주'})).json['job']
    await s.poll(f'{AT}/areas/jobs/{job["id"]}', lambda answer: answer.json['job']['state'] != 'running')
    for body in ({'lon': 140, 'lat': 33.5, 'width_km': 1, 'height_km': 1, 'name': '밖'}, {'lon': 126.5, 'lat': 33.5, 'width_km': .1, 'height_km': 1, 'name': '작음'}, {}):
        await s.post(f'{AT}/areas/prepare', body)
    await s.post(f'{AT}/view/prepare', {'bounds': [124, 33, 131, 38]})
    await s.get(f'{AT}/areas/jobs/unknown')
