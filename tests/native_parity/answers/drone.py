"""The drone room: its places and aircraft, exercises and free flights of every family, an air taxi on its stand, refusals."""
from given_flight import Flight

WEIGHT = 7
LIMIT_S = 1500
AT = '/api/v1/drone'


async def story(s):
    configs = {}
    for query in ('', '?family=conventional', '?family=vdt', '?include_aam=true', '?site=namsan_baekbeom', '?include_aam=true&site=vertiport_vp002', '?family=conventional&site=ddp',
                  '?site=nowhere', '?site=../x', '?family=none', '?site=vertiport_vp002&family=conventional', '?site=vertiport_missing'):
        configs[query] = (await s.get(f'{AT}/config{query}')).json
    begin = {'type': 'start', 'family': 'multirotor', 'model': 'camera', 'scenario': 'free'}
    for wrong in ({}, {**begin, 'model': 'none'}, {**begin, 'scenario': 'none'}, {**begin, 'mode': 'none'}, {**begin, 'site': 'nowhere'}, {**begin, 'site': 7}, {**begin, 'family': 'none'},
                  {**begin, 'wind': {'speed_mps': 99, 'from_deg': 0, 'profile': 'steady'}}, {**begin, 'wind': {'speed_mps': 3, 'from_deg': 'x'}}, {'type': 'hello'}):
        await (await Flight.start(s, f'{AT}/flight', 'refused', wrong)).close()
    socket = await s.socket(f'{AT}/flight', 'elsewhere', origin='http://elsewhere')
    await socket.close()
    ids = lambda query: [row['id'] for row in configs[query].get('models', configs[query].get('aircraft', []))]
    missions = [row['id'] for row in configs[''].get('scenarios', [])]
    for family, query in (('multirotor', ''), ('conventional', '?family=conventional'), ('vdt', '?family=vdt')):
        for index, model in enumerate(ids(query)):
            flight = await Flight.start(s, f'{AT}/flight', f'{family} {model}', {**begin, 'family': family, 'model': model, 'mode': ('normal', 'sport', 'cinema')[index % 3],
                                                                                'wind': {'speed_mps': 2 + index, 'from_deg': 40 * index, 'profile': ('steady', 'gust', 'turbulence')[index % 3]}})
            if flight.ready:
                await flight.act('takeoff')
                await flight.fly(7)
                await flight.fly(3, {'forward': 1, 'right': -.5, 'climb': .4, 'yaw': .6})
                await flight.act('land')
                await flight.fly(2)
            await flight.close()
    for mission in missions:
        flight = await Flight.start(s, f'{AT}/flight', f'exercise {mission}', {**begin, 'scenario': mission, 'site': 'yeouido_hangang'})
        if flight.ready:
            await flight.act('takeoff')
            await flight.fly(5)
            await flight.fly(8, {'forward': .8, 'climb': .2})
        await flight.close()
    flight = await Flight.start(s, f'{AT}/flight', 'everything', begin)
    for action, value in (('gimbal', -30), ('gimbal', 'x'), ('mode', 'sport'), ('mode', 'x'), ('photo', 0), ('photo', 99999), ('record', True), ('record', 'x'), ('playback_speed', 2), ('playback_speed', 1),
                          ('cruise', True), ('wind', {'speed_mps': 5, 'from_deg': 200, 'profile': 'gust'}), ('takeoff', None), ('takeoff', None)):
        await flight.act(action, value)
        await flight.fly(.4)
    await flight.fly(6, {'climb': 1, 'forward': .5})
    await flight.act('pause', True)
    await flight.fly(.4)
    await flight.act('land')
    await flight.fly(.4)
    await flight.act('pause', False)
    await flight.act('return')
    await flight.fly(5)
    await flight.act('cancel_assist')
    await flight.fly(2)
    await flight.socket.send({'type': 'dance'})
    await flight.fly(.2)
    await flight.act('land')
    await flight.fly(60, every=100, until=lambda state: state.get('phase') in ('landed', 'ready', 'complete'))
    await flight.close()
    for model in ids('?include_aam=true')[-6:]:
        flight = await Flight.start(s, f'{AT}/flight', f'air taxi {model}', {**begin, 'model': model, 'site': 'vertiport_vp002', 'ground_service': {'exterior': 'skid'}})
        if flight.ready:
            await flight.act('takeoff')
            await flight.fly(6)
            await flight.fly(3, {'forward': 1, 'climb': .5})
        await flight.close()
