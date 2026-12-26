"""Vertiport studio: decks and terminals drawn, checked, run full and stored."""
WEIGHT = 5
AT = '/api/v1/vertiport-studio'


def tiny(**changes):
    return {'name': 'T', 'vehicle_d_m': 12.0,
            'fatos': [{'id': 'F1', 'x': 0, 'y': 40, 'role': 'both', 'approach_deg': 0, 'departure_deg': 0}],
            'stands': [{'id': 'G1', 'x': -20, 'y': 0}, {'id': 'G2', 'x': 20, 'y': 0}], 'nodes': [{'id': 'J1', 'x': 0, 'y': 0}],
            'links': [{'id': 'E1', 'from': 'F1', 'to': 'J1'}, {'id': 'E2', 'from': 'J1', 'to': 'G1'}, {'id': 'E3', 'from': 'J1', 'to': 'G2'}], **changes}


async def story(s):
    options = (await s.get(f'{AT}/options')).json
    presets = (await s.get(f'{AT}/presets')).json['presets']
    for row in presets[:4]:
        await s.get(f'{AT}/presets/{row["id"]}')
    await s.get(f'{AT}/presets/NOPE')
    # every pattern the page offers, then sizes at the limits
    drawn = {}
    for pattern in options['design']['patterns']:
        drawn[pattern['id']] = (await s.post(f'{AT}/template', {'pattern': pattern['id'], 'stands': 6, 'fatos': 2})).json.get('design')
    for body in ({}, {'pattern': 'double', 'stands': 24, 'fatos': 4}, {'pattern': 'double', 'stands': 1, 'fatos': 1, 'vehicle_d_m': 14},
                 {'pattern': 'spiral'}, {'stands': 0}, {'stands': 'many'}, []):
        await s.post(f'{AT}/template', body)
    await s.post(f'{AT}/template', body=b'{')
    design = next(value for value in drawn.values() if value)
    for body in ({'design': tiny()}, {'design': tiny(links=[])}, {'design': tiny(stands=[{'id': 'G1', 'x': 0, 'y': 38}, {'id': 'G2', 'x': 2, 'y': 0}])},
                 {'design': tiny(style='tower')}, {'design': 4}, {}):
        await s.post(f'{AT}/check', body)
        await s.post(f'{AT}/layout', body)
    for value in drawn.values():
        if value:
            await s.post(f'{AT}/layout', {'design': value})
            await s.post(f'{AT}/analyze', {'design': value, 'operations': {'hours': 2}})
    await s.post(f'{AT}/analyze', {'design': tiny(), 'operations': {'hours': 1, 'priority': 'departure_first'}})
    await s.post(f'{AT}/analyze', {'design': design})
    for body in ({'design': tiny(links=[])}, {'design': tiny(), 'operations': {'hours': 0}}, {'design': tiny(), 'operations': {'hours': 'x'}},
                 {'design': tiny(), 'operations': {'priority': 'nobody'}}):
        await s.post(f'{AT}/analyze', body)
    # the terminal under the deck
    built = (await s.post(f'{AT}/terminal/template', {'design': design})).json
    await s.post(f'{AT}/terminal/template', {'design': design, 'fit': False})
    await s.post(f'{AT}/terminal/template', {})
    await s.post(f'{AT}/terminal/check', {'design': design, 'terminal': built['terminal']})
    await s.post(f'{AT}/terminal/check', {'design': design, 'terminal': {**built['terminal'], 'facilities': built['terminal']['facilities'][:1]}})
    await s.post(f'{AT}/terminal/check', {'design': design, 'terminal': 1})
    whole = {'design': design, 'terminal': built['terminal'], 'operations': {'hours': 2}}
    await s.post(f'{AT}/terminal/analyze', {**whole, 'replications': 2})
    await s.post(f'{AT}/terminal/analyze', {**whole, 'replications': 1, 'seed': 7})
    await s.post(f'{AT}/terminal/analyze', {**whole, 'replications': 0})
    preset = (await s.get(f'{AT}/presets/{presets[0]["id"]}', label='again', keep=False)).json
    if preset.get('terminal') and preset.get('design'):
        await s.post(f'{AT}/terminal/analyze', {'design': preset['design'], 'terminal': preset['terminal'], 'operations': {'hours': 3}, 'replications': 1}, label='preset')
    # stored studies
    await s.get(f'{AT}/studies')
    await s.post(f'{AT}/studies', {'design': design})
    await s.post(f'{AT}/studies', {'design': design, 'terminal': built['terminal']})
    await s.post(f'{AT}/studies', {'design': tiny(name='')})
    await s.post(f'{AT}/studies', {})
    await s.wait(90)
    await s.put(f'{AT}/studies/VD001', {'design': {**design, 'name': '잠실 옥상'}})
    await s.put(f'{AT}/studies/VD404', {'design': design})
    await s.get(f'{AT}/studies/VD001')
    await s.get(f'{AT}/studies/VD002')
    await s.get(f'{AT}/studies/VD404')
    await s.get(f'{AT}/studies')
    await s.delete(f'{AT}/studies/VD001')
    await s.delete(f'{AT}/studies/VD001')
    await s.post(f'{AT}/studies', {'design': design}, label='a number is not given twice')
