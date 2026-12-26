"""Speeds of the aircraft and rules of the roles: read, moved to their limits, refused, put back."""


async def story(s):
    profile = (await s.get('/api/simulation/operating-profile')).json
    at = '/api/simulation/operating-profile'
    await s.put(at, {'values': {'cruise_kt': 110}})
    await s.put(at, {'taxi_in_kt': 3.5})
    for field in profile['fields']:
        name = field['name']
        await s.put(at, {'values': {name: field['max']}}, label=f'{name} largest')
        await s.put(at, {'values': {name: field['max'] * 2 + 1}}, label=f'{name} too large')
        await s.put(at, {'values': {name: field['min']}}, label=f'{name} smallest')
    for body in ({'values': {'cruise_kt': 'fast'}}, {'values': {'nothing': 1}}, []):
        await s.put(at, body)
    await s.put(at, body=b'not json')
    await s.get('/api/operations/context/profile')
    await s.post(f'{at}/reset')
    at = '/api/decisions'
    first = (await s.get(at)).json
    for role, values in first['values'].items():
        moved = {key: value + 1 if type(value) in (int, float) else (not value) if isinstance(value, bool) else value for key, value in values.items()}
        await s.put(at, {'values': {role: moved}}, label=role)
        await s.put(at, {'values': {role: {key: 1e9 if type(value) in (int, float) else value for key, value in values.items()}}}, label=f'{role} far too large')
    await s.put(at, {'psu': {'approach_capacity': 5}, 'pilot': {'arrival_request_lead_s': 210}})
    await s.put(at, [])
    await s.put(at, body=b'{')
    await s.patch(at, {'psu': {'landing_staging_wait_s': 45}})
    await s.patch(at, {'psu': {'arrival_request_lead_s': 240}})
    await s.patch(at, {'psu': {'approach_capacity': -4}})
    await s.patch(at, {'psu': {}})
    await s.patch(at, {'pilot': {}})
    await s.get('/api/operations/context/decisions')
    await s.post(f'{at}/reset')
    await s.get(at)
