"""Flight tests of the vehicle twin: planned, flown for their data and on the screen, their records, controllers kept and tuned."""
from given_flight import Flight
from vehicle_twin import AT, LARGE, SMALL

WEIGHT = 10
LIMIT_S = 1800
WHEN = {**{word: ('any or none', 'a rest under 10 s is not told since 2026-12-26') for word in ('eta_s', 'progress.eta_s')},
        'execution': ('any', 'which process flew it, and when by the clock of the computer'), 'cases[*].execution': ('any', 'which process flew it, and when by the clock of the computer'),
        'cases[*].wall_s': ('any', 'measured'), 'finished_at': ('any', 'the clock of the process that flew'), 'progress.elapsed_s': ('any', 'measured'), 'progress.remaining_s': ('any', 'measured')}


async def finished(s, address, label):
    await s.poll(address, lambda answer: answer.json.get('status') not in ('running', 'queued'), 900, label=label, loose=WHEN)


async def story(s):
    await s.get(f'{AT}/tests', label='none yet')
    bodies = {'altitudes of the transition': {'model': LARGE, 'name': 'altitudes', 'plan': {'cruise_altitude_m': 100}, 'vary': {'transition_altitude_m': [50, 100]}},
              'gusts on the small one': {'model': SMALL, 'name': 'gusts', 'repeats': 2, 'wind': {'speed_mps': 5, 'from_deg': 250, 'kind': 'turbulence', 'intensity': 'severe', 'seed': 7}, 'destination': 'VP017'}}
    made = {}
    for name, body in bodies.items():
        answer = await s.post(f'{AT}/tests', body, label=name, loose=WHEN)
        made[name] = answer.json.get('id') if answer.status == 201 else None
    for wrong in ({'model': SMALL, 'plan': {'cruise_speed_mps': 99}}, {'model': 'none'}, {'model': SMALL, 'destination': 'VP001'}, {'model': LARGE, 'destination': 'VP017'}, {'model': SMALL, 'repeats': 0},
                  {'model': SMALL, 'vary': {'nothing': [1]}}, {'model': SMALL, 'wind': {'speed_mps': 200}}, {'model': LARGE, 'mode': 'visual', 'conditions': []}, {'model': LARGE, 'controller': 'C0'}, {}):
        await s.post(f'{AT}/tests', wrong, label='refused')
    for name, identifier in made.items():
        if identifier:
            await finished(s, f'{AT}/tests/{identifier}', name)
            for address in ('cases/0', 'cases/1', 'cases/9', 'cases/0/csv', 'summary.csv'):
                await s.get(f'{AT}/tests/{identifier}/{address}', label=name, loose=WHEN)
    rows = [{'name': 'calm', 'plan': {'cruise_altitude_m': 100}, 'wind': {'seed': 10}, 'repeats': 2}, {'name': 'west', 'plan': {'cruise_altitude_m': 150}, 'vary': {'wind.speed_mps': [3, 6]}}]
    seen = (await s.post(f'{AT}/tests', {'model': LARGE, 'mode': 'visual', 'conditions': rows}, label='rows of conditions')).json
    await s.get(f'{AT}/tests/{seen["id"]}/summary.csv', label='rows of conditions')
    shown = (await s.post(f'{AT}/tests', {'model': SMALL, 'mode': 'visual', 'plan': {'cruise_altitude_m': 100}, 'wind': {'speed_mps': 3, 'from_deg': 270}}, label='on the screen')).json
    flight = await Flight.start(s, f'{AT}/flight', 'on the screen', {'type': 'start', 'family': 'vdt', 'test': {'id': shown['id'], 'case': 0}})
    if flight.ready:
        await flight.act('takeoff')
        await flight.fly(6)
        await flight.act('wind', {'speed_mps': 6, 'from_deg': 135, 'profile': 'gust'})
        await flight.act('playback_speed', 8)
        await flight.fly(400, every=100, until=lambda state: (state.get('mission') or {}).get('test_phase') in ('complete', 'failed'))
    await flight.close()
    await s.get(f'{AT}/tests/{shown["id"]}', label='on the screen', loose=WHEN)
    await s.get(f'{AT}/tests/{shown["id"]}/cases/0', label='on the screen', loose=WHEN)
    await s.post(f'{AT}/tests/{shown["id"]}/run', loose=WHEN)
    await s.post(f'{AT}/tests/{shown["id"]}/stop', loose=WHEN)
    await finished(s, f'{AT}/tests/{shown["id"]}', 'stopped')
    # controllers
    options = (await s.get(f'{AT}/controllers')).json['options']
    preset = {'gains': {}, 'limits': {}}
    for body in ({'schema': 'aerodt.vdt_controller.v1', 'model': SMALL, 'name': 'mine', 'preset': preset}, {'schema': 'none'}, {'schema': 'aerodt.vdt_controller.v1', 'model': SMALL, 'name': 'wild', 'preset': {'gains': {'nothing': 9}}}, {}):
        await s.post(f'{AT}/controllers/import', body)
    job = await s.post(f'{AT}/controllers/tune', {'model': SMALL, 'segments': [options['segments'][0]['id']], 'winds': ['calm'], 'effort': options['efforts'][0]['id'], 'name': 'tuned'}, loose=WHEN)
    for wrong in ({'model': 'none'}, {'model': SMALL, 'segments': []}, {'model': SMALL, 'effort': 'none'}, {'model': SMALL, 'winds': ['storm']}):
        await s.post(f'{AT}/controllers/tune', wrong, label='refused')
    if job.status == 201:
        name = job.json.get('id')
        await finished(s, f'{AT}/controllers/tune/{name}', 'tuned')
        await s.post(f'{AT}/controllers/tune/{name}/stop', loose=WHEN)
    await s.get(f'{AT}/controllers/tune/none')
    await s.post(f'{AT}/controllers/tune/none/stop')
    own = {'schema': 'aerodt.vdt_controller.v1', 'model': SMALL, 'name': 'quick tilt', 'preset': {'gains': {'tilt_rate_deg_s': 5.5, 'damping': .8, 'velocity_gain': .5}, 'limits': {}}}
    made = (await s.post(f'{AT}/controllers/import', own, label='with gains of its own')).json
    flight = await Flight.start(s, f'{AT}/flight', 'my controller', {'type': 'start', 'family': 'vdt', 'model': SMALL, 'scenario': 'free', 'controller': (made.get('controller') or made).get('id')})
    if flight.ready:
        await flight.act('takeoff')
        await flight.fly(12, {'climb': 1})
        await flight.act('cruise', True)
        await flight.fly(25, {'forward': 1})
    await flight.close()
    listed = (await s.get(f'{AT}/controllers?model={SMALL}', label='after tuning')).json['controllers']
    for record in listed[:2]:
        at = f'{AT}/controllers/{record["id"]}'
        await s.get(at)
        whole = (await s.get(f'{at}?download=true', label='as a file')).json
        await s.patch(at, {'name': 'another name'})
        await s.patch(at, {'name': ''})
        await s.post(f'{AT}/controllers/import', whole, label='its own file')
        await s.post(f'{AT}/tests', {'model': SMALL, 'mode': 'visual', 'controller': record['id']}, label='with my controller')
        await s.delete(at)
        await s.delete(at, label='again')
    for method, address in (('GET', 'controllers/none'), ('PATCH', 'controllers/none'), ('DELETE', 'controllers/none'), ('GET', 'tests/none'), ('POST', 'tests/none/run'), ('POST', 'tests/none/stop'),
                            ('DELETE', 'tests/none'), ('GET', 'tests/none/summary.csv'), ('GET', 'tests/none/cases/0'), ('GET', 'tests/none/cases/0/csv')):
        await s.ask(method, f'{AT}/{address}', json={'name': 'x'} if method == 'PATCH' else None)
    await s.get(f'{AT}/tests', label='all of them', loose={'tests[*].cases[*].execution': WHEN['execution'], 'tests[*].cases[*].wall_s': ('any', 'measured'), 'tests[*].finished_at': WHEN['finished_at'], 'tests[*].progress': WHEN['execution']})
    await s.delete(f'{AT}/tests/{seen["id"]}')
    await s.delete(f'{AT}/tests/{seen["id"]}', label='again')
