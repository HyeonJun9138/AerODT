"""The flights of the reality view: every course over the campus with its traffic, by hand and by itself; the exercises of the runway and tilt aircraft."""
import json

from given_flight import Flight

WEIGHT = 7
LIMIT_S = 1500
AT = '/api/v1/drone/flight'
BEGIN = {'type': 'start', 'family': 'multirotor', 'model': 'camera', 'scenario': 'free', 'mode': 'normal'}


async def by_camera(flight, pad, seconds):
    """The camera of the page finds the letter on the pad five times a second and says so; for a moment somebody stands in the way."""
    await flight.act('departure_scan')
    for step in range(int(seconds / .2)):
        now = flight.state.get('time_s', 0)
        seen = {'armed': True, 'hold': 60 <= step < 70, 'time_s': now, 'target': {'source': pad['symbol'], 'north_m': pad['north_m'], 'east_m': pad['east_m'] + .05 * (step % 3)}, 'target_time_s': now}
        await flight.act('visual_landing', seen)
        await flight.fly(.2, every=25)
        if step == 1:
            await flight.act('takeoff')
        if (flight.state.get('visual_landing') or {}).get('phase') in ('landed', 'aborted'):
            break
    for wrong in ({}, {'armed': 1, 'hold': False}, {'armed': True, 'hold': False, 'time_s': 0}, {'armed': True, 'hold': False, 'time_s': 1e9}):
        await flight.act('visual_landing', wrong)
        await flight.fly(.2)
    return (flight.state.get('visual_landing') or {}).get('phase')


async def story(s):
    about = json.loads((s.root / 'data/simulation/drone/konkuk_observation_courses.json').read_text(encoding='utf-8'))['courses']
    courses = list(about)
    for wrong in ({'urban_trial': 'campus_nowhere'}, {'urban_trial': 'campus_loop', 'model': 'fpv'}, {'urban_trial': 'campus_loop', 'observation_level': 'none'}, {'urban_trial': 'campus_loop', 'pilot': 'nobody'},
                  {'urban_trial': 'campus_landing', 'family': 'conventional'}, {'urban_trial': 'campus_loop', 'site': 'vertiport_vp002'}, {'urban_trial': 'campus_loop', 'scenario': 'photo'}):
        await (await Flight.start(s, AT, 'refused', {**BEGIN, **wrong})).close()
    flown = 0
    for index, course in enumerate([*courses, 'street_pass', 'manual']):
        flight = await Flight.start(s, AT, course, {**BEGIN, 'urban_trial': course, 'wind': {'speed_mps': 2.5 + index, 'from_deg': 35 * index}})
        if flight.ready:
            flown += 1
            await flight.act('takeoff')
            await flight.fly(25, every=50)
            await flight.act('pause', True)
            await flight.fly(.4)
            await flight.act('pause', False)
            await flight.fly(4, {'forward': .6, 'yaw': .4})
            await flight.act('land')
            await flight.fly(3)
        await flight.close()
    s.sure(flown == len(courses) + 2, f'every course flown, not {flown}')
    for traffic in ('standard', 'crossing', 'parking_pass', 'none'):
        for course in ('campus_lakeside', 'campus_loop'):
            flight = await Flight.start(s, AT, f'{course} {traffic}', {**BEGIN, 'urban_trial': course, 'traffic': traffic, 'observation_level': 'low', 'pilot': 'manual'})
            if flight.ready:
                await flight.fly(12, {'forward': .7}, every=50)
                await flight.fly(6, {'right': .5, 'climb': .3}, every=50)
            await flight.close()
    for course, seconds in (('campus_landing', 90), ('campus_landing_route', 260)):
        flight = await Flight.start(s, AT, f'{course} by camera', {**BEGIN, 'urban_trial': course})
        s.sure(await by_camera(flight, about[course]['landing']['pads'][0], seconds) == 'landed', f'a landing by the camera, not {flight.state.get("visual_landing")}')
        await flight.close()
    for family in ('conventional', 'vdt'):
        about = (await s.get(f'/api/v1/drone/config?family={family}')).json
        models, exercises = [row['id'] for row in about['models']], [row['id'] for row in about.get('scenarios', []) if row['id'] != 'free']
        for number, exercise in enumerate(exercises):
            flight = await Flight.start(s, AT, f'{family} {exercise}', {**BEGIN, 'family': family, 'model': models[number % len(models)], 'scenario': exercise})
            if flight.ready:
                await flight.act('takeoff')
                await flight.act('playback_speed', 4)
                await flight.fly(24, every=50)
                await flight.fly(3, {'forward': .5, 'right': .3}, every=25)
                await flight.act('return')
                await flight.fly(8, every=50)
            await flight.close()
