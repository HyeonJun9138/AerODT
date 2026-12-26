"""Route studio: a drawn network, its checks, a day of point traffic over it, stored studies."""
import json

WEIGHT = 5
AT = '/api/v1/route-studio'


def pair(**changes):
    return {'name': '둘', 'vertiports': [
        {'id': 'VP001', 'name': '서', 'latitude': 37.5, 'longitude': 127.0, 'stands': 2, 'fatos': [{'id': 'F1', 'role': 'both'}]},
        {'id': 'VP002', 'name': '동', 'latitude': 37.5, 'longitude': 127.1, 'stands': 2, 'fatos': [{'id': 'F1', 'role': 'takeoff'}, {'id': 'F2', 'role': 'landing'}]}],
        'nodes': [{'id': 'X1', 'latitude': 37.51, 'longitude': 127.01, 'fix': {'vertiport': 'VP001', 'role': 'exit'}},
                  {'id': 'E1', 'latitude': 37.49, 'longitude': 127.01, 'fix': {'vertiport': 'VP001', 'role': 'entry'}},
                  {'id': 'X2', 'latitude': 37.49, 'longitude': 127.09}, {'id': 'E2', 'latitude': 37.51, 'longitude': 127.09}],
        'links': [{'id': 'L1', 'from': 'fato:VP001:F1', 'to': 'X1'}, {'id': 'L2', 'from': 'E1', 'to': 'fato:VP001:F1'},
                  {'id': 'L3', 'from': 'fato:VP002:F1', 'to': 'X2'}, {'id': 'L4', 'from': 'E2', 'to': 'fato:VP002:F2'},
                  {'id': 'L5', 'from': 'X1', 'to': 'E2'}, {'id': 'L6', 'from': 'X2', 'to': 'E1'}], **changes}


def crossing():
    """Two pairs whose cruise legs cross: conflicts to be counted."""
    network, second = pair(name='넷'), pair()
    for port, (number, latitude) in zip(second['vertiports'], (('VP003', 37.45), ('VP004', 37.55))):
        network['vertiports'].append({**port, 'id': number, 'name': number, 'latitude': latitude, 'longitude': 127.05})
    rename = {'X1': 'X3', 'E1': 'E3', 'X2': 'X4', 'E2': 'E4'}
    spots = {'X3': (37.46, 127.045), 'E3': (37.46, 127.055), 'X4': (37.54, 127.055), 'E4': (37.54, 127.045)}
    network['nodes'] += [{'id': new, 'latitude': spots[new][0], 'longitude': spots[new][1]} for new in rename.values()]
    for link in second['links']:
        ends = [rename.get(link[key], link[key]).replace('VP001', 'VP003').replace('VP002', 'VP004') for key in ('from', 'to')]
        network['links'].append({'id': link['id'] + 'b', 'from': ends[0], 'to': ends[1]})
    return network


async def story(s):
    await s.get(f'{AT}/options')
    whole = (await s.get(f'{AT}/existing')).json
    catalog = (await s.get(f'{AT}/catalog')).json
    await s.get(f'{AT}/catalog?source=example/seoul_uam')
    await s.get(f'{AT}/catalog?source=../private')
    ids = [row['id'] for row in catalog['facilities'][:3]]
    await s.post(f'{AT}/catalog/import', {'source': 'active', 'ids': ids, 'network': pair()})
    await s.post(f'{AT}/catalog/import', {'source': 'example/seoul_uam', 'ids': ids[:1]})
    await s.post(f'{AT}/catalog/import', {'source': 'active', 'ids': ['absent']})
    await s.post(f'{AT}/catalog/import', {'source': 'active', 'ids': []})
    await s.post(f'{AT}/footprint', {'source': 'active', 'id': ids[0]})
    await s.post(f'{AT}/footprint', {'source': 'active', 'id': 'absent'})
    one_way = pair(links=[link for link in pair()['links'] if link['id'] not in ('L2', 'L6')])
    for network in (pair(), crossing(), one_way, pair(links=[]), pair(links=[{'id': 'L1', 'from': 'X1', 'to': 'nowhere'}]),
                    pair(nodes=[{'id': 'X1', 'latitude': 99, 'longitude': 127}]), 7):
        await s.post(f'{AT}/check', {'network': network})
    await s.post(f'{AT}/check', {'network': whole['network']} if 'network' in whole else whole, label='the network of the map')
    for network in (pair(), crossing()):
        for traffic in ({'daily_flights': 100}, {'daily_flights': 600, 'seed': 3}, {}):
            await s.post(f'{AT}/analyze', {'network': network, 'traffic': traffic}, label=json.dumps(traffic))
    await s.post(f'{AT}/analyze', {'network': whole.get('network', whole), 'traffic': {'daily_flights': 300}}, label='the network of the map')
    for body in ({'network': pair(links=[])}, {'network': pair(), 'traffic': {'daily_flights': -1}}, {'network': pair(), 'traffic': {'daily_flights': 'x'}}, {}):
        await s.post(f'{AT}/analyze', body)
    await s.post(f'{AT}/analyze', body=b'nope')
    await s.post(f'{AT}/export', {'network': crossing()})
    await s.post(f'{AT}/export', {'network': whole.get('network', whole)}, label='the network of the map')
    await s.post(f'{AT}/export', {'network': None})
    await s.get(f'{AT}/studies')
    await s.post(f'{AT}/studies', {'network': pair(), 'traffic': {'daily_flights': 300}})
    await s.post(f'{AT}/studies', {'network': pair(name=5)})
    await s.wait(61)
    await s.put(f'{AT}/studies/RD001', {'network': crossing()})
    await s.put(f'{AT}/studies/RD404', {'network': pair()})
    await s.get(f'{AT}/studies')
    await s.get(f'{AT}/studies/RD001')
    await s.get(f'{AT}/studies/RD404')
    await s.delete(f'{AT}/studies/RD001')
    await s.delete(f'{AT}/studies/RD001')
