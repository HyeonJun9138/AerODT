"""The network of the map: vertiports, points and links edited one after the other, demand defaults, building conflicts."""
import json

WEIGHT = 4
AT = '/api/simulation'
LINK = {'id': 'rl-1', 'segment': 'F', 'width_m': 300,
        'from': {'longitude': 126.97, 'latitude': 37.56, 'height': 100., 'ground': 20.},
        'to': {'longitude': 126.98, 'latitude': 37.56, 'height': 100., 'ground': 20.}, 'grounds': [20., 20., 20.]}


def deck(**changes):
    return {'name': '김포 버티허브', 'latitude': 37.558, 'longitude': 126.79, 'heading_deg': 0, 'gates': 6,
            'fatos': [{'role': 'takeoff'}, {'role': 'landing'}], **changes}


async def story(s):
    for path in ('vertiports', 'vertiports/options', 'vertiports/edit-state', 'vertiports/VP001', 'vertiports/vp-missing', 'routes', 'routes/options', 'revision', 'demand/defaults'):
        await s.get(f'{AT}/{path}')
    options = (await s.get(f'{AT}/vertiports/options', keep=False)).json
    # every arrangement of a deck, the sides of its FATOs, its largest and smallest size
    for pattern in options['patterns']:
        for gates, fatos in ((1, 1), (6, 2), (20, 8)):
            body = deck(pattern=pattern['id'], gates=gates, fatos=[{'role': ('takeoff', 'landing', 'both')[i % 3], 'side': ('front', 'back', 'left', 'right')[i % 4]} for i in range(fatos)],
                        heading_deg=37.5, vehicle_class=('small', 'medium', 'large')[gates % 3])
            await s.post(f'{AT}/vertiports/preview', body, label=f'{pattern["id"]} {gates} {fatos}')
    for body in (deck(gates=21), deck(gates=0), deck(latitude=200), deck(fatos=[]), deck(pattern='star'), deck(vehicle_class='custom'), deck(vehicle_class='custom', vehicle_d_m=30.), deck(name=''), 3):
        await s.post(f'{AT}/vertiports/preview', body)
        await s.post(f'{AT}/vertiports', body)
    await s.post(f'{AT}/vertiports', body=b'nope')
    mine = (await s.post(f'{AT}/vertiports', deck())).json['vertiport']['id']
    await s.wait(70)
    await s.put(f'{AT}/vertiports/{mine}', deck(heading_deg=90, gates=2, group='수도권'))
    await s.put(f'{AT}/vertiports/{mine}', deck(gates=99))
    await s.put(f'{AT}/vertiports/vp-missing', deck())
    # points and links to it
    spots = [(37.575, 126.80, '방화동'), (37.60, 126.85, '방화동'), (37.545, 126.80, '')]
    nodes = [(await s.post(f'{AT}/routes/nodes', {'latitude': lat, 'longitude': lon, 'place_name': place})).json['node']['id'] for lat, lon, place in spots]
    for body in ({'latitude': 95, 'longitude': 127}, {'latitude': 37.5, 'longitude': 127, 'altitude_m': 20000}, {}):
        await s.post(f'{AT}/routes/nodes', body)
    await s.put(f'{AT}/routes/nodes/{nodes[0]}', {'name': '진입', 'latitude': 37.576, 'longitude': 126.801, 'altitude_m': 450, 'altitude_reference': 'msl'})
    await s.put(f'{AT}/routes/nodes/rn-missing', {'name': 'x', 'latitude': 37.5, 'longitude': 127})
    links = []
    for body in ({'from': f'fato:{mine}:F1', 'to': nodes[0], 'segment': 'C'}, {'from': nodes[0], 'to': nodes[1], 'segment': 'F', 'width_m': 400},
                 {'from': nodes[1], 'to': nodes[2], 'segment': 'F'}, {'from': nodes[2], 'to': f'fato:{mine}:F2', 'segment': 'I'},
                 {'from': f'fato:{mine}:F2', 'to': nodes[0], 'segment': 'C'}, {'from': nodes[0], 'to': nodes[0]}, {'from': nodes[0], 'to': 'nowhere'}, {'from': nodes[0], 'to': nodes[1], 'width_m': 5}):
        answer = await s.post(f'{AT}/routes/links', body)
        if answer.status == 201:
            links.append(answer.json['link'])
    await s.put(f'{AT}/routes/links/{links[1]["id"]}', {**links[1], 'segment': 'E'})
    await s.put(f'{AT}/routes/links/rl-missing', {'from': nodes[0], 'to': nodes[2], 'segment': 'F'})
    for path in ('routes', 'vertiports', 'revision', 'demand/defaults'):
        await s.get(f'{AT}/{path}', label='with the new ones')
    # the names of places come from a provider: none here
    await s.get(f'{AT}/routes/place?latitude=37.5&longitude=127')
    await s.get(f'{AT}/routes/place?latitude=95&longitude=127')
    await s.get(f'{AT}/routes/place')
    for body in ({'links': [LINK]}, {'links': []}, {'links': [{**LINK, 'grounds': []}]}):
        await s.post(f'{AT}/routes/conflicts', body)
    await s.delete(f'{AT}/routes/links/{links[-1]["id"]}')
    await s.delete(f'{AT}/routes/links/{links[-1]["id"]}')
    await s.delete(f'{AT}/routes/nodes/{nodes[0]}')
    await s.delete(f'{AT}/routes/nodes/{nodes[0]}')
    await s.delete(f'{AT}/vertiports/{mine}')
    await s.delete(f'{AT}/vertiports/{mine}')
    await s.delete(f'{AT}/vertiports/VP019')
    await s.get(f'{AT}/routes', label='at the end')
    await s.get(f'{AT}/revision', label='at the end')
