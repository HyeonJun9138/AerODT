"""A flight flown by hand: stick, holds, autopilot along the plan, pauses, refusals, what the map and the record show."""
from given_manual import NEUTRAL, Stick, decks

WEIGHT = 5
AT = '/api/simulation'


async def story(s):
    options = (await s.get(f'{AT}/plans/options', keep=False)).json
    ports = [row['id'] for row in options['vertiports']]
    models = [row['id'] for row in options.get('visual_models', options.get('models', []))]
    base = {'from_vertiport': ports[7], 'to_vertiport': ports[2], 'passengers': 2, 'control_mode': 'manual'}
    kept = (await s.post(f'{AT}/plans', base)).json
    identifier = kept.get('plan_id') or kept.get('id')
    # refused before the flight starts
    for first in ({'plan_id': 'none', 'altitude_m': 80}, {'plan_id': identifier, 'altitude_m': 'high'}, {'plan_id': identifier, 'altitude_m': 20000}, {'plan_id': identifier, 'altitude_m': 80},
                  {'plan_id': identifier, 'altitude_m': 60, 'contact_decks': [{'id': 4}]}, {'aircraft_id': 'UAM0001', 'altitude_m': 60}):
        socket = await s.socket(f'{AT}/manual', 'refused')
        await socket.send(first)
        await socket.receive(3)
        await socket.close()
    socket = await s.socket(f'{AT}/manual', 'elsewhere', origin='http://elsewhere')
    await socket.close()
    socket = await s.socket(f'{AT}/manual', 'by hand')
    await socket.send({'plan_id': identifier, 'altitude_m': 80, 'contact_decks': decks(kept, 80)})
    ready = await socket.receive(20)
    stick = Stick(s, socket, kept)
    await stick.ask(type='keepalive')
    await stick.ask(type='hold', request_id='h0', mode='nothing')
    await stick.ask(type='ground', request_id='g0', action='open_door')
    await stick.ask(type='ground', request_id='g1', action='fly')
    await stick.hold(1)
    await stick.hold(12, 2, throttle=.62)
    await s.get('/api/live/snapshot', label='while flown by hand')
    for index, mode in enumerate(('altitude', 'position', 'heading', 'hover', 'off')):
        await stick.ask(type='hold', request_id=f'h{index + 1}', mode=mode)
        await stick.hold(3, 2, throttle=.5)
    await stick.hold(5, 2, throttle=.6, roll=.3, pitch=-.2, yaw=.4)
    await stick.hold(4, 2, throttle=1., roll=-1., pitch=1., yaw=-1.)
    await stick.hold(10, 4, throttle=.6, pitch=-.1, flight_mode='fixed_wing')
    await stick.ask(type='pause')
    await stick.ask(type='autopilot', request_id='a0', enabled=True)
    await s.wait(1)
    await stick.ask(type='resume')
    await stick.hold(3, throttle=.55)
    await stick.ask(type='autopilot', request_id='a1', enabled=True)
    await stick.hold(2)
    await stick.ask(type='autopilot', request_id='a2', enabled=False)
    await s.wait(4)
    await socket.receive(4, label='silent')
    await stick.ask(type='resume')
    await socket.send({'sequence': 1, **NEUTRAL})
    await socket.receive(3, label='an old number')
    await socket.close()
    await s.wait(2)
    await s.get(f'{AT}/runs')
    # along the plan, by the autopilot, from the stand
    socket = await s.socket(f'{AT}/manual', 'autopilot')
    await socket.send({'plan_id': identifier, 'altitude_m': 80, 'contact_decks': decks(kept, 80)})
    await socket.receive(20)
    stick = Stick(s, socket, kept)
    await stick.hold(1)
    await stick.ask(type='autopilot', request_id='a', enabled=True)
    await stick.hold(150, 5)
    await s.get('/api/live/snapshot', label='along the plan')
    await socket.send({'type': 'stop'})
    await socket.receive(3, label='stopped')
    await socket.close()
    # the other aircraft
    for model in models:
        if model != models[0]:
            plan = await s.post(f'{AT}/plans', {**base, 'visual_asset_id': model}, label=model)
            if plan.status != 201:
                continue
            socket = await s.socket(f'{AT}/manual', model)
            await socket.send({'plan_id': plan.json.get('plan_id') or plan.json.get('id'), 'altitude_m': 40.5, 'contact_decks': decks(plan.json, 41.25)})
            await socket.receive(20)
            stick = Stick(s, socket, None)
            await stick.hold(8, 4, throttle=.65)
            await stick.hold(4, 4, throttle=.5, pitch=-.3, yaw=.2)
            await socket.close()
    await s.get(f'{AT}/runs', label='at the end')
