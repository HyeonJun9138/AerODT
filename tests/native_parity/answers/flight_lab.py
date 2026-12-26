"""The flight laboratory: example aircraft, a design checked, drawn, saved, tried in the air, tuned, given to a plan, archived."""
from given_flight import Flight

WEIGHT = 9
LIMIT_S = 1500
AT = '/api/v1/flight-lab'
COOKIE = {'cookie': 'aerodt_profile=' + 'a1' * 24}
OTHER = {'cookie': 'aerodt_profile=' + 'b2' * 24}
QUEUE = {word: ('any', 'the study runs in a program of its own on the clock of the computer')
         for word in ('running', 'servers[*].running', 'jobs', 'items', 'studies', 'queue', 'queued')}

# New on 26 December 2026 (docs/adr/20261226_aam_model.md): the reference has nothing in these places.
FLOWN = ('any or none', 'the aerodynamic model a design flies with')
MODEL = {'model': FLOWN}
TESTS = {f'[*].{word}': ('any or none', 'the flights of every revision, with the model they were flown with') for word in ('revision', 'model', 'current')}
QUEUE.update({f'jobs[*].{word}': ('any or none', 'whose study it is, and the model it was flown with') for word in ('root', 'model', 'current')})
SEAT = {'plan.aircraft.electric_visual.cockpit': ('any or none', 'the seat of an own design'),
        **{f'{place}.execution.plan_sha256': ('any', 'the checksum over a plan that names the seat') for place in ('plan', 'run.summary')}}
CABIN = {'answer byte *': ('any', 'the panel reaches down behind the lower displays, the inner skin of the windows is clear')}
TWO_SKINS = ('han', 'mira', 'kp2a', 'kp2a_skid')  # windows with an inner skin

# How quickly each controller answers a step is told with the result since the steps of 설계 (docs/adr/20261226_aam_design.md; its own tests: step_response).
ANSWERED = {word: ('any or none', 'the answer to a step, told since 2026-12-26') for word in ('response', 'result.response', 'answer line *.response', 'answer line *.result.response')}
TUNED = {**ANSWERED, **{word: ('any', 'measured') for word in ('elapsed_s', 'result.elapsed_s', 'answer line *.elapsed_s', 'answer line *.result.elapsed_s')},
         'model': FLOWN, 'result.model': FLOWN}

# An own design with a wing flies on the guidance of the air taxis since 2026-12-26 (docs/adr/20261226_aam_room.md): it hovers until T is pressed, and goes home as they do.
HOVERS = {'state.flight_regime': ('any', 'a design with a wing is in the hover until T is pressed')}
GOES_HOME = {'state': ('any', 'an own design goes home as the air taxis do')}
GIVES_WAY = {'state': ('any', 'a push gives way when a rotor of an own design is at its end; its own tests: test_design_aerodynamics.py')}


async def story(s):
    s.headers = dict(COOKIE)
    await s.get(f'{AT}/catalog')
    await s.get(f'{AT}/designs', label='none yet')
    await s.get(f'{AT}/controllers', label='none yet')
    await s.get(f'{AT}/controllers/none')
    from models.packages.electric_lab.design import presets
    examples = presets()
    for row in examples:
        await s.get(f'{AT}/presets/{row["id"]}.png', loose=CABIN if row['id'] in TWO_SKINS else {})
        await s.post(f'{AT}/examine', {'design': row['design']}, label=row['id'], loose=MODEL)
    await s.get(f'{AT}/presets/none.png')
    alto = next((row['design'] for row in examples if row['id'] == 'alto'), examples[0]['design'])
    quad = next((row['design'] for row in examples if row['id'] == 'nori'), examples[1]['design'])
    for change in ({'span_m': 1e4}, {'span_m': 'x'}, {'shell': 'bad'}, {'length_m': 0}, {'name': ''}, {'nothing': 1}):
        await s.post(f'{AT}/examine', {'design': {**alto, **change}}, label='refused')
    for options in ({'temp': -800}, {'temp': 40, 'elevation': 1500}, {'wind': 'x'}):
        await s.post(f'{AT}/examine', {'design': alto, 'options': options}, loose=MODEL)
    await s.post(f'{AT}/examine', {})
    await s.post(f'{AT}/examine', [])
    await s.post(f'{AT}/examine', body=b'{')
    await s.post(f'{AT}/examine', body=b'{}', headers={'content-type': 'text/plain'})
    await s.post(f'{AT}/examine', {'design': alto, 'invalid': 'A' * 16384}, label='too long')
    await s.post(f'{AT}/save', {'design': alto}, headers={'origin': 'https://other.invalid'}, label='from elsewhere')
    await s.post(f'{AT}/dance', {})
    for design in (alto, quad):
        await s.post(f'{AT}/preview', {'design': design}, loose=CABIN if design is alto else {})
        await s.post(f'{AT}/portrait', {'design': design})
        await s.post(f'{AT}/suggest', {'design': design})
    await s.post(f'{AT}/avl', {'design': alto})
    await s.post(f'{AT}/avl', {'design': quad})
    await s.post(f'{AT}/optimize', {'design': alto, 'options': {'python': 'invalid'}})
    kept = (await s.post(f'{AT}/save', {'design': alto})).json
    small = (await s.post(f'{AT}/save', {'design': quad})).json
    for address in (f'{AT}/designs', f'{AT}/models/{kept["id"]}.png', f'{AT}/models/{kept["id"]}.glb', f'{AT}/models/none.png', f'{AT}/models/none.glb', f'{AT}/designs/{kept["id"]}/tests'):
        await s.get(address, loose=CABIN if address.endswith('.glb') else {})
    await s.get(f'{AT}/models/{kept["id"]}.glb', headers={'sec-fetch-mode': 'navigate'}, label='opened as a page')
    for design, model in ((alto, kept), (quad, small)):
        for case in ('takeoff', 'landing', 'mission', 'step', 'gust', 'transition', 'oei'):
            await s.post(f'{AT}/trial', {'id': model['id'], 'design': design, 'options': {'case': case}}, label=case, loose=MODEL)
    for options in ({'case': 'gust', 'wind_speed_mps': 8, 'wind_azimuth_deg': 210, 'wind_elevation_deg': 15}, {'case': 'takeoff', 'temp': 35, 'elevation': 900, 'height': 12}, {'case': 'oei', 'motor': 1},
                    {'case': 'gust', 'wind_speed_mps': 20}, {'case': 'oei', 'motor': 50}, {'case': 'dance'}, {'case': 'step', 'height': 1e6}):
        await s.post(f'{AT}/trial', {'id': small['id'], 'design': quad, 'options': options}, label='changed', loose=MODEL)
    await s.post(f'{AT}/trial', {'id': 'none', 'design': quad, 'options': {'case': 'takeoff'}})
    await s.get(f'{AT}/designs/{small["id"]}/tests', loose=TESTS)
    await s.get(f'{AT}/designs/none/tests')
    await s.post(f'{AT}/tune', {'design': quad}, loose=TUNED)
    await s.post(f'{AT}/tune', {'design': alto}, headers={'accept': 'application/x-ndjson'}, label='as it goes on', loose=TUNED)
    await s.post(f'{AT}/tune', {'design': {**alto, 'shell': 'bad'}})
    await s.post(f'{AT}/tune', {'design': {**alto, 'shell': 'bad'}}, headers={'accept': 'application/x-ndjson'}, label='as it goes on')
    # somebody else
    for action, body in (('archive', {'id': kept['id']}), ('save', {'id': kept['id'], 'design': alto}), ('qualify', {'id': kept['id']})):
        await s.post(f'{AT}/{action}', body, headers=OTHER, label='of somebody else')
    await s.get(f'{AT}/designs', headers=OTHER, label='of somebody else')
    await s.get(f'{AT}/designs', headers={'cookie': None}, label='of nobody')
    # the saved aircraft in a plan and in the drone room
    plan = {'visual_asset_id': kept['id'], 'from_vertiport': 'VP001', 'to_vertiport': 'VP002', 'passengers': 2}
    await s.post('/api/simulation/plans/preview', plan, label='without a work space')
    room, theirs = {**COOKIE, 'x-aerodt-workspace': 't0'}, {**OTHER, 'x-aerodt-workspace': 't0'}
    await s.post('/api/simulation/plans/preview', plan, headers=room, loose=SEAT)
    await s.post('/api/simulation/plans/preview', {**plan, 'control_mode': 'manual'}, headers=room)
    await s.post('/api/simulation/plans/preview', plan, headers=theirs, label='of somebody else')
    await s.post('/api/simulation/runs', {**plan, 'rate_hz': 1}, headers=room, loose=SEAT)
    flight = await Flight.start(s, '/api/v1/drone/flight?adt_workspace=t0', 'my aircraft', {'type': 'start', 'model': kept['id'], 'family': 'multirotor', 'scenario': 'free', 'mode': 'normal'}, loose=HOVERS)
    if flight.ready:
        await flight.act('takeoff')
        await flight.fly(8)
        flight.socket.loose = GIVES_WAY
        await flight.fly(4, {'forward': 1, 'yaw': .3})
        flight.socket.loose = GOES_HOME
        await flight.act('return')
        await flight.fly(6)
    await flight.close()
    # another revision, the queue of the long study, thrown away
    second = (await s.post(f'{AT}/save', {'id': small['id'], 'design': alto})).json
    await s.post(f'{AT}/save', {'id': small['id'], 'design': quad}, label='an old revision')
    await s.post(f'{AT}/qualify', {'id': small['id']}, label='an old revision')
    await s.post(f'{AT}/qualify', {'id': 'none'})
    await s.post(f'{AT}/qualify', {'id': second.get('id')}, loose=QUEUE)
    await s.get(f'{AT}/controllers/{second.get("id")}', label='not calculated yet')
    await s.post(f'{AT}/archive', {'id': second.get('id')})
    await s.post(f'{AT}/archive', {'id': second.get('id')}, label='again')
    await s.get(f'{AT}/designs', label='at the end')
