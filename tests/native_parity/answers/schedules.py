"""Timetables made from demand: every way of asking, the review, its file, the day it becomes, and what is refused."""
from given_day import AT as DAY, control

WEIGHT = 8
LIMIT_S = 1500
AT = '/api/simulation/plans/multi'
SCOPE = ['VP001', 'VP004', 'VP013', 'VP008']


def wanted(demand=None, **changes):
    share = round(1 / len(SCOPE), 6)
    return {'version': 1, 'vertiports': SCOPE, 'pairs': [{'from': a, 'to': b} for index, a in enumerate(SCOPE) for b in SCOPE[index + 1:]],
            'demand': {'mode': 'direct', 'daily_trips': 240, 'distribution': {'basis': 'weight_pct', 'vertiports': [
                {'vertiport': port, 'departure_share': share, 'arrival_share': share} for port in SCOPE]}, **(demand or {})},
            'operating': {'start': '07:00', 'end': '09:00', 'minutes': 120}, 'seed': {'mode': 'fixed', 'value': 42},
            'fleet': [{'vertiport': port, 'gates': 4, 'aircraft': 2, 'seats': 10, 'aircraft_by_class': {'seat2': 0, 'seat4': 1, 'seat6': 1}} for port in SCOPE],
            'scenario_date': '2026-10-10', **changes}


async def made(s, body, label):
    started = await s.post(AT, body, label=label)
    if started.status != 202:
        return None
    await s.poll(f'{AT}/status', lambda answer: answer.json['state'] != 'running', 600)
    state = (await s.get(f'{AT}/status', label=label)).json
    review = state.get('review_id')
    if review:
        await s.get(f'{AT}/review/{review}', label=label)
        await s.get(f'{AT}/review/{review}/file', label=label)
    return review


async def story(s):
    await s.get(f'{AT}/status')
    await s.get(f'{AT}/file')
    for body in (wanted(vertiports=['VP001']), wanted(pairs=[]), wanted({'daily_trips': 0}), wanted({'mode': 'guess'}), wanted({'mode': 'capacity', 'capacity_pct': 300}),
                 wanted(operating={'start': '07:00', 'end': '07:00'}), wanted(operating={'start': '7', 'end': 'x'}), wanted(seed={'mode': 'fixed', 'value': 0}), wanted(fleet=[]),
                 wanted(fleet_policy='invalid'), wanted(manual={'want': True, 'seats': 5}), wanted(capacity_only=True), []):
        await s.post(AT, body, label='refused')
    await s.post(AT, body=b'{')
    await made(s, wanted(review_only=True, planning={'nothing': 1}), 'daily demand')
    await made(s, wanted({'mode': 'window', 'window_trips': 160, 'objective': 'max_flights'}, review_only=True, fleet_policy='aam_mix'), 'most flights, mixed fleet')
    await made(s, wanted({'mode': 'window', 'window_trips': 300, 'objective': 'passengers', 'od_timing': 'proportional'}, review_only=True, demand_release='hour_start'), 'most passengers')
    await made(s, wanted({'mode': 'capacity', 'capacity_pct': 60}, review_only=True, capacity_only=True), 'capacity only')
    review = await made(s, wanted({'mode': 'capacity', 'capacity_pct': 60}, review_only=True, manual={'want': True, 'seats': 4, 'vertiport': 'VP001'}), 'sixty of a hundred')
    await s.get(f'{AT}/status?job_id=none')
    await s.get(f'{AT}/review/none')
    await s.get(f'{AT}/review/none/file')
    await s.post(f'{AT}/review/none/apply')
    if review:
        await s.post(f'{AT}/review/{review}/apply')
        await s.post(f'{AT}/review/{review}/apply', label='again')
        await s.poll(f'{AT}/status', lambda answer: answer.json['state'] != 'running', 600)
        await s.get(f'{AT}/status', label='applied')
    await s.get(f'{AT}/file', label='applied')
    await s.get(DAY, label='applied')
    await control(s, 'open_control')
    await control(s, 'play', speed=10)
    await s.wait(20)
    await s.get(f'{DAY}/status', label='flown')
    await s.get('/api/live/snapshot', label='flown')
    await s.post(AT, wanted(), label='while a day is running')
    await s.poll(f'{AT}/status', lambda answer: answer.json['state'] != 'running', 600)
    await s.get(f'{AT}/status', label='while a day is running')
    await control(s, 'stop')
