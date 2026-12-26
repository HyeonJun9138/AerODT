"""Buildings under a route, with a made building source in place of the provider."""
SETTINGS = {'vworld_enabled': True}


def prepare(root, workspace):
    import os

    import communication.external.vworld as vworld

    class Made(vworld.VWorldClient):
        def __init__(self, key, domain, **options):
            pass

        async def buildings(self, column, row):
            rows = []
            for index in range(14):
                lon, lat, size = column / 100 + .0007 * index, row / 100 + .0006 * (index % 5), .00012 + .00001 * index
                ring = [[lon - size, lat - size], [lon + size, lat - size], [lon + size, lat + size], [lon - size, lat + size], [lon - size, lat - size]]
                rows.append({'id': f'b{column}_{row}_{index}', 'name': f'건물 {index}', 'height_m': 18. + 13.5 * index, 'rings': [{'outer': ring, 'holes': []}]})
            return {'cell': [column, row], 'buildings': rows}

        async def aclose(self):
            pass
    vworld.VWorldClient = Made
    os.environ['AERODT_VWORLD_API_KEY'] = 'made-for-this-comparison'


async def story(s):
    link = {'id': 'rl-1', 'segment': 'F', 'width_m': 300, 'from': {'longitude': 126.97, 'latitude': 37.56, 'height': 100., 'ground': 20.},
            'to': {'longitude': 126.98, 'latitude': 37.56, 'height': 100., 'ground': 20.}, 'grounds': [20., 20., 20.]}
    at = '/api/simulation/routes/conflicts'
    climb = {**link, 'id': 'rl-2', 'segment': 'C', 'width_m': None, 'from': {**link['from'], 'height': 40.}, 'to': {**link['to'], 'latitude': 37.571, 'height': 330.}, 'grounds': [20., 25., 60., 31.]}
    long = {**link, 'id': 'rl-3', 'width_m': 5000, 'to': {**link['to'], 'longitude': 127.03, 'latitude': 37.59}}
    await s.post(at, {'links': [link]})
    await s.post(at, {'links': [climb, long]})
    await s.post(at, {'links': [{**link, 'to': link['from']}]})
    await s.post(at, {'links': [link] * 400})
    for body in ({'links': []}, {'links': [{'id': 'x'}]}, {'links': [{**link, 'width_m': 'wide'}]}, {}):
        await s.post(at, body)
    await s.get('/api/visualization/vworld/buildings/12697/3756', headers={'sec-fetch-site': 'same-origin'})
    await s.get('/api/visualization/vworld/prefetch')
