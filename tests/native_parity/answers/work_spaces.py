"""Work spaces and the research lock: two visitors who do not see each other's work, a lock with four digits, the notice of a restart."""
WEIGHT = 4
FIRST = {'cookie': 'aerodt_profile=' + '1a' * 24}
SECOND = {'cookie': 'aerodt_profile=' + '2b' * 24}
RESEARCH = ('/api/live/uam', '/api/twinning-test', '/api/landing-assist/catalog', '/api/v1/drone/urban/training', '/api/v1/drone/urban/photoreal')


def prepare(root, workspace):
    from server.simulation_host.research_pin import configure
    configure(workspace / 'settings/research_pin.json', '4711')


async def story(s):
    # the lock
    for path in RESEARCH:
        await s.get(path, headers=FIRST, label='locked')
    unlock, lock = '/api/v1/research/unlock', '/api/v1/research/lock'
    for body in ({'pin': '0000'}, {'pin': 'x'}, {'pin': 4711}, {}, [], {'pin': '4711', 'more': 'x' * 96}):
        await s.post(unlock, body, headers=FIRST)
    await s.post(unlock, {'pin': '4711'}, headers={**FIRST, 'origin': 'http://elsewhere'}, label='from elsewhere')
    await s.post(unlock, {'pin': '4711'}, label='without a name')
    await s.post(unlock, {'pin': '4711'}, headers=FIRST)
    for path in RESEARCH:
        await s.get(path, headers=FIRST, label='open')
        await s.get(path, headers=SECOND, label='another visitor')
    await s.post(lock, {}, headers=FIRST)
    await s.get(RESEARCH[0], headers=FIRST, label='locked again')
    for count in range(7):
        await s.post(unlock, {'pin': '0001'}, headers=SECOND, label='again and again')
    await s.post(unlock, {'pin': '4711'}, headers=SECOND, label='too often')
    await s.wait(3600)
    await s.post(unlock, {'pin': '4711'}, headers=SECOND, label='an hour later')
    # two work spaces
    first, second = {**FIRST, 'x-aerodt-workspace': 't0'}, {**SECOND, 'x-aerodt-workspace': 't0'}
    ports = '/api/simulation/vertiports'
    for headers, name in ((first, 'first'), (second, 'second')):
        await s.get('/api/health', headers=headers, label=name)
        await s.get(ports, headers=headers, label=name)
    listed = (await s.get(ports, headers=first, keep=False)).json
    rows = listed.get('vertiports', listed)
    await s.delete(f'{ports}/{rows[0]["id"]}', headers=first, label='first')
    for headers, name in ((first, 'first'), (second, 'second'), (None, 'the shared one')):
        await s.get(ports, headers=headers, label=f'{name}, after one was deleted by the first')
    for name in ('../x', '', 'T0', 't' * 80, 't999'):
        await s.get('/api/health', headers={**FIRST, 'x-aerodt-workspace': name}, label='a wrong name')
    await s.get('/api/health', headers={'x-aerodt-workspace': 't0'}, label='without a visitor')
    live = await s.socket('/ws/live?scope=uam&adt_workspace=t0', 'first', headers=FIRST)
    await live.receive(5)
    await live.close()
    # the notice of a restart
    await (await s.socket('/ws/server-notice', 'elsewhere', origin='http://elsewhere')).close()
    await (await s.socket('/ws/server-notice', 'without an origin', origin=False)).close()
    page = await s.socket('/ws/server-notice?updates=1', 'notice')
    await page.receive(5)
    other = await s.socket('/ws/server-notice', 'notice, short')
    await other.receive(5)
    task = s.app
    while task is not None and not hasattr(task, 'notice'):
        task = getattr(task, 'app', None)
    s.note('a restart is said', task is not None)
    if task is not None:
        import asyncio
        said = asyncio.ensure_future(task.notice.begin('restart')) if asyncio.iscoroutinefunction(task.notice.begin) else task.notice.begin('restart')
        await page.receive(5, label='restart')
        await other.receive(5, label='restart')
        await s.wait(2)
        late = await s.socket('/ws/server-notice', 'late')
        await late.receive(5)
        await late.close()
        if asyncio.isfuture(said):
            said.cancel()
    await page.close()
    await other.close()
