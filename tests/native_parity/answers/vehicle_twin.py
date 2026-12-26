"""The vehicle twin by hand: the data of both aircraft, a changed configuration, the free flight, several in one sky."""
from given_flight import Flight

WEIGHT = 8
LIMIT_S = 1500
AT = '/api/v1/uam/vehicle-twin/vdt'
SMALL, LARGE = 'kp2c_v21', 'kp2a_v04'


async def story(s):
    config = (await s.get(f'{AT}/config')).json
    models = {row['id']: (await s.get(f'{AT}/models/{row["id"]}')).json for row in config['models']}
    await s.get(f'{AT}/models/wrong')
    bank = models[LARGE]['aerodb']['coefficients']['CL']
    row, column = bank['rows'].index(0), bank['columns'].index(0)
    recipe = {'version': 1, 'model': SMALL, 'aero': LARGE, 'values': {'mass': 12, 'soc': .83, 'capacity': 9, 'inverter_current': 65},
              'edits': {'CL': {f'{row},{column}': .234}, 'Cmq': {'0,0': -3.25}, 'V_oc': {'0,0': 2.95}}}
    own = {**models[SMALL]['aerodb'], 'name': 'trial'}
    own['coefficients'] = {**own['coefficients'], 'CL': {'rows': [-10, 0, 15], 'columns': [-5, 5], 'values': [[.1, .2], [.3, .4], [.5, .6]]}}
    imported = {'version': 1, 'model': SMALL, 'aerodb': own}
    for setup in ({'version': 1, 'model': SMALL}, {'version': 1, 'model': LARGE, 'values': {'soc': 1}}, recipe, imported,
                  {**recipe, 'values': {'mass': -1}}, {**recipe, 'values': {'soc': 2}}, {**recipe, 'values': {'wings': 2}}, {**recipe, 'aero': 'none'}, {**recipe, 'version': 9},
                  {**recipe, 'edits': {'CL': {'900,0': 1}}}, {'version': 1, 'model': SMALL, 'aerodb': {**own, 'coefficients': {}}}, {}):
        await s.post(f'{AT}/preview', setup)
    await s.post(f'{AT}/preview', [])
    begin = {'type': 'start', 'family': 'vdt', 'model': SMALL, 'scenario': 'free'}
    for wrong in ({}, {**begin, 'type': 'fly'}, {**begin, 'model': 'none'}, {**begin, 'scenario': 'none'}, {**begin, 'setup': {'version': 7}}, {**begin, 'wind': {'speed_mps': 99}}, {'type': 'start', 'test': {'id': 'none', 'case': 0}}):
        await (await Flight.start(s, f'{AT}/flight', 'refused', wrong)).close()
    for model, setup in ((SMALL, recipe), (LARGE, None)):
        flight = await Flight.start(s, f'{AT}/flight', f'free {model}', {**begin, 'model': model, **({'setup': setup} if setup else {})})
        if not flight.ready:
            continue
        await flight.fly(1)
        for action, value in (('playback_speed', 3), ('playback_speed', True), ('transition_mode', {'direction': 'forward', 'mode': 'short_stop'}),
                              ('transition_mode', {'direction': 'reverse', 'mode': 'path'}), ('mode', 'none'), ('dance', None), ('takeoff', None)):
            await flight.act(action, value)
            await flight.fly(.2)
        await flight.fly(10, {'climb': 1})
        await flight.fly(5, {'forward': 1, 'right': .4, 'yaw': -.5})
        await flight.act('cruise', True)
        await flight.fly(12, {'forward': 1})
        await flight.act('wind', {'speed_mps': 6, 'from_deg': 135, 'profile': 'gust'})
        await flight.fly(6, {'forward': .5, 'climb': .3})
        await flight.act('wind', {'speed_mps': 400})
        await flight.act('cruise', False)
        await flight.act('playback_speed', 4)
        await flight.fly(5)
        await flight.act('pause', True)
        await flight.fly(1)
        await flight.act('pause', False)
        await flight.act('return')
        await flight.fly(8)
        await flight.socket.send('no json')
        await flight.fly(.2)
        await flight.close()
    # several in one sky
    await s.get(f'{AT}/together')
    first = await s.socket(f'{AT}/together', 'first')
    await first.send({'type': 'join', 'nickname': 'one', 'model': LARGE, 'exterior': 'skid'})
    await first.receive(5)
    second = await s.socket(f'{AT}/together', 'second')
    await second.send({'type': 'join', 'nickname': 'x' * 60, 'model': LARGE, 'exterior': 'wheels'})
    await second.receive(5)
    await first.receive(2, label='heard')
    pose = {'t': 1000., 'north_m': 1., 'east_m': 2., 'altitude_m': 0., 'body_m': .4, 'heading_deg': 90., 'pitch_deg': 0., 'roll_deg': 0., 'grounded': True, 'stage': 'gate', 'tilt': [90., 90.], 'rpm': [0., 0.]}
    for change in ({'north_m': 17.5}, {'north_m': 1e9}, {'heading_deg': 'x'}, {'altitude_m': 40.25, 'grounded': False, 'stage': 'cruise'}):
        await first.send({'type': 'pose', 'pose': {**pose, **change}})
        await s.wait(.3)
    for part in range(3):
        await second.receive(2, label=f'heard {part}')
    await s.get(f'{AT}/together', label='two there')
    third = await s.socket(f'{AT}/together', 'third')
    await third.send({'type': 'join', 'nickname': 'x', 'model': LARGE, 'exterior': 'floats'})
    await third.receive(2)
    await third.close()
    await first.send({'type': 'leave'})
    await second.receive(2, label='after one left')
    await first.close()
    await second.close()
    await s.wait(1)
    await s.get(f'{AT}/together', label='empty again')
