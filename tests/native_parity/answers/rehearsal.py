"""The rehearsal room: roles taken, reports, decisions, versions, sessions that run out."""


async def story(s):
    at = '/api/operations/rehearsal'
    await s.get(at)

    async def join(role, facility=None, **named):
        answer = await s.post(f'{at}/join', {'name': role, 'role': role, 'facility_id': facility}, **named)
        return {'X-AeroDT-Session': answer.json.get('token', '')}
    psu, port = await join('psu'), await join('vertiport', 'VP001')
    await join('vertiport', 'none')
    for wrong in ({'role': 'admin'}, {'role': 'psu', 'name': 'x' * 33}, {}):
        await s.post(f'{at}/join', wrong)
    await s.get(at, headers=psu)
    request = (await s.post(f'{at}/reports', {'facility_id': 'VP001', 'note': 'F1 점검 연습'}, headers=port)).json
    await s.post(f'{at}/reports', {'facility_id': 'VP002', 'note': 'no'}, headers=port)
    await s.post(f'{at}/reports', {'facility_id': 'VP001', 'note': ''}, headers=port)
    decide = f'{at}/requests/{request["id"]}/decision'
    for headers, body in ((port, {'version': 1, 'action': 'hold'}), (psu, {'version': 1, 'action': 'acknowledged', 'note': '확인했습니다'}), (psu, {'version': 1, 'action': 'hold'}), (psu, {'version': 0, 'action': 'hold'})):
        await s.post(decide, body, headers=headers)
    await s.post(f'{at}/requests/none/decision', {'version': 1, 'action': 'hold'}, headers=psu)
    await s.post(f'{at}/examples', headers=port)
    seeded = (await s.post(f'{at}/examples', headers=psu)).json
    await s.post(f'{at}/examples', headers=psu)
    await s.post(f'{at}/examples')
    await s.post(f'{at}/examples', headers={**psu, 'origin': 'http://other.example'})
    path = f'{at}/requests/{seeded["requests"][0]["id"]}/decision'
    for version, action in ((1, 'hold'), (1, 'proceed'), (2, 'proceed'), (3, 'hold')):
        await s.post(path, {'version': version, 'action': action}, headers=psu)
    for number, row in enumerate(seeded['requests'][1:]):
        for version, action in ((1, 'acknowledged'), (1, ('hold', 'proceed', 'resequence', 'rejected')[number % 4]), (2, 'proceed')):
            await s.post(f'{at}/requests/{row["id"]}/decision', {'version': version, 'action': action, 'note': '확인'}, headers=psu, label=row['kind'])
    await s.get(at, headers=port)
    await s.post(f'{at}/leave', headers=port)
    await s.post(f'{at}/leave', headers=port)
    await s.wait(100)
    await s.get(at, headers=psu, label='run out')
    await s.get(at, label='run out')
