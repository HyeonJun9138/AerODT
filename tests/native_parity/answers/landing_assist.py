"""The landing assistant: approaches with every scene, their frames, a small training and its model, a verification, stopped, refused."""
WEIGHT = 9
LIMIT_S = 1500
AT = '/api/landing-assist'
SPENT = {'frames[*].ai.ms': ('any', 'measured time of the calculation')}
RUN = {'elapsed_s': ('any', 'measured'), 'remaining_s': ('any', 'measured'), 'result.elapsed_s': ('any', 'measured'), 'result.ms': ('any', 'measured')}

# The thread of the job runs while its first answer is written; what it is at the end is compared in full.
BEGUN = {**RUN, **{name: ('any or none', 'how far the thread of the job was when it was asked') for name in ('run_id', 'state', 'stage', 'step', 'steps', 'history', 'result', 'message')}}


async def finished(s, identifier, label):
    await s.poll(f'{AT}/jobs/{identifier}', lambda answer: answer.json['state'] != 'running', 900, label=label, loose=RUN)


async def story(s):
    catalog = (await s.get(f'{AT}/catalog')).json
    await s.get(f'{AT}/trainer')
    await s.get(f'{AT}/models')
    scenes = [row['id'] for row in catalog.get('scenarios', []) if isinstance(row, dict)]
    for scene in scenes[:4] or ['clear', 'debris']:
        begun = await s.post(f'{AT}/episodes', {'scenario': scene, 'seed': 3}, label=scene)
        if begun.status == 200:
            for start, count in ((0, 5), (40, 2), (99999, 3)):
                await ready_frames(s, begun.json['id'], start, count)
    for body in ({'scenario': 'nope'}, {'scenario': 'clear', 'seed': 'x'}, {'scenario': 'clear', 'model': 'none'}, [1]):
        await s.post(f'{AT}/episodes', body)
    await s.post(f'{AT}/episodes', body=b'{')
    await s.post(f'{AT}/episodes', body=b'x' * 20000)
    for name in ('episodes', 'training', 'verification', 'jobs/none/stop'):
        await s.post(f'{AT}/{name}', {}, headers={'origin': 'http://elsewhere'}, label='from elsewhere')
    for address in ('episodes/none/frames', 'jobs/none', 'models/none', 'models/la-../x'):
        await s.get(f'{AT}/{address}')
    await s.post(f'{AT}/jobs/none/stop')
    for body in ({'episodes': 'x'}, {'epochs': None}, {'seed': 'x'}, []):
        await s.post(f'{AT}/training', body)
    job = await s.post(f'{AT}/training', {'episodes': 4, 'epochs': 3, 'seed': 3, 'deep': False}, loose=BEGUN)
    await s.post(f'{AT}/training', {}, label='while one is running')
    if job.status == 200:
        await finished(s, job.json['id'], 'trained')
    models = (await s.get(f'{AT}/models', label='trained')).json['models']
    for model in models[:1]:
        await s.get(f'{AT}/models/{model["id"]}', label='trained')
        begun = await s.post(f'{AT}/episodes', {'scenario': (scenes or ['clear'])[0], 'seed': 5, 'model': model['id']}, label='with my model')
        if begun.status == 200:
            await ready_frames(s, begun.json['id'], 0, 4)
    job = await s.post(f'{AT}/training', {'episodes': 8, 'epochs': 20, 'deep': False}, loose=BEGUN, label='to be stopped')
    if job.status == 200:
        await s.post(f'{AT}/jobs/{job.json["id"]}/stop', loose={**BEGUN, **{name: ('any', 'how far it was when it was stopped') for name in ('state', 'stage', 'step', 'steps', 'history')}})
        await s.poll(f'{AT}/jobs/{job.json["id"]}', lambda answer: answer.json['state'] != 'running', 300, label='stopped',
                     loose={**RUN, **{name: ('any', 'how far it was when it was stopped') for name in ('stage', 'step', 'steps', 'history')}})
    check = await s.post(f'{AT}/verification', {'models': ['rule']}, loose=BEGUN)
    if check.status == 200:
        await finished(s, check.json['id'], 'verified')
    await s.post(f'{AT}/verification', {'models': 5})


async def ready_frames(s, identifier, start, count):
    """The approach is calculated by a thread; the answer is compared when it is through."""
    at = f'{AT}/episodes/{identifier}/frames'
    await s.poll(f'{at}?start={start}&count=1', lambda answer: answer.json['done'], 300, keep=False)
    await s.get(f'{at}?start={start}&count={count}', loose=SPENT)
