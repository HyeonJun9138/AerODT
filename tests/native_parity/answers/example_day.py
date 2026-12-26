"""The example day: as a whole (refused, its last stands do not fit), as many flights of its morning as fit, the first quarter of an hour."""
import csv
import io

from given_day import AT, ECHO, control, kept_files, load, timetable

WEIGHT = 7
LIMIT_S = 1500


async def story(s):
    await s.post(f'{AT}/example', {})
    for flights, until in ((100000, '12:00:00'), (300, '09:00:00'), (160, '08:30:00'), (100, '08:00:00'), (70, '07:30:00'), (45, '07:20:00'), (30, '07:20:00')):
        content = timetable(s.root, flights, until)
        first = next(csv.DictReader(io.StringIO(content.decode('utf-8-sig'))))
        if (await load(s, content, f'{flights} flights before {until}')).status < 300:
            break
    s.sure((await s.get(f'{AT}/status', keep=False)).json.get('loaded'), 'a morning that fits')
    for path in (AT, f'{AT}/status', f'{AT}/vertiports', f'{AT}/pilots', f'{AT}/flights/{first["flight_plan_id"]}', f'{AT}/aircraft/{first["aircraft_id"]}', '/api/operations/context/vertiports/VP001/schedule'):
        await s.get(path)
    await control(s, 'open_control')
    await control(s, 'play', speed=10)
    for part in range(3):
        await s.wait(5)
        await control(s, 'renew_control')
        for path in (f'{AT}/status', '/api/live/snapshot', f'{AT}/holds', f'{AT}/passengers', '/api/operations/context/pilots'):
            await s.get(path, label=f'part {part}')
    await s.get('/api/simulation/analysis')
    await s.get('/api/simulation/analysis/sorties?hour=6&page_size=100')
    await s.get('/api/simulation/analysis/diagnostics', loose=ECHO)
    s.sure((await s.get(f'{AT}/status', keep=False)).json.get('state') == 'playing', 'a day that plays')
    await control(s, 'stop')
    kept_files(s, 'stopped')
    await s.get('/api/library/exports/scenario_flights')
