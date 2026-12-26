"""An aircraft of a running day taken over by a person: offers, assignment, requests to the PSU, the stick, given back."""
import json

from given_day import AT, control, load, timetable
from manual_flight import Stick

WEIGHT = 8
LIMIT_S = 1500

# Since 2026-12-26 an aircraft of the day flown by hand has one battery: the flight begins with what the day left in it, and given back it goes on with what the flight left
# (docs/adr/20261226_aam_map.md; the reference began every flight by hand with 100 % and let the day count on by itself).
ONE_BATTERY = 'one battery for an aircraft of the day flown by hand'
FULL = {'plan.request.battery_start_pct': ('within 0.01', ONE_BATTERY)}
FORECAST = {f'{at}.{word}': ('within 10', ONE_BATTERY) for at in ('state.instruction.arrival_readback', 'state.clearance.arrival_forecast', 'clearance.arrival_forecast', 'events[*]')
            for word in ('touchdown_soc_pct', 'direct_touchdown_soc_pct', 'touchdown_shortfall_pct')}
FORECAST.update({f'{at}.{word}': ('within 400', ONE_BATTERY) for at in ('state.instruction.arrival_readback', 'state.clearance.arrival_forecast', 'clearance.arrival_forecast', 'events[*]')
                 for word in ('reserve_hold_budget_s', 'critical_hold_budget_s')})  # how long it could wait with that battery
GIVEN_BACK = {'state.battery_pct': ('within 10', ONE_BATTERY), 'state.energy.soc_pct': ('within 10', ONE_BATTERY), 'state.energy.remaining_kwh': ('within 15', ONE_BATTERY), **FORECAST}

A_LITTLE = {f'state.{word}': ('within 0.05', ONE_BATTERY) for word in ('battery_pct', 'energy.soc_pct', 'energy.remaining_kwh')}  # taken back early, as careless visitors do


def decks(root):
    """Every deck of the network, as the map sends them."""
    ports = json.loads((root / 'data/simulation/examples/seoul_uam/vertiports.json').read_text(encoding='utf-8'))['vertiports']
    return [{'id': port['id'], 'height_m': 80, 'outline': [[port['longitude'] + east, port['latitude'] + north] for east, north in ((-.003, -.003), (.003, -.003), (.003, .003), (-.003, .003))]}
            for port in ports]


async def story(s):
    content = timetable(s.root, 14)
    await load(s, content)
    for query in ('', '?seats=4', '?seats=9', '?vertiport=VP001', '?vertiport=none', '?asset_id=none'):
        await s.get(f'{AT}/manual/offers{query}')
    offers = (await s.get(f'{AT}/manual/offers', keep=False)).json
    for wrong in ({'aircraft_id': 'none'}, {'flight_id': 'none'}, {'seats': 9}, []):
        await s.post(f'{AT}/manual/assign', wrong)
    chosen = offers['flights'][2]
    aircraft = chosen.get('aircraft_id')
    await s.get(f'{AT}/manual/{aircraft}', label='not taken')
    given = (await s.post(f'{AT}/manual/assign', {'flight_id': chosen.get('flight_id')})).json
    aircraft = given.get('aircraft_id', aircraft)
    await s.post(f'{AT}/manual/assign', {'aircraft_id': aircraft}, label='a second time')
    await control(s, 'open_control')
    await control(s, 'play', speed=1)
    await s.wait(3)
    advice = (await s.get(f'{AT}/manual/{aircraft}')).json
    for number, kind in enumerate(('', 'dance', 'takeoff', 'landing', 'report_gate', 'departure')):
        await s.post(f'{AT}/manual/{aircraft}/request', {'kind': kind, 'eta_s': 600, 'message_id': f'm-{kind}', 'sequence': number + 1})
    await s.post(f'{AT}/manual/{aircraft}/request', {'kind': 'departure', 'message_id': 'late', 'sequence': 1}, label='an old number')
    for row in advice.get('requests', advice.get('actions', [])) or []:
        kind = row.get('kind') if isinstance(row, dict) else row
        await s.post(f'{AT}/manual/{aircraft}/request', {'kind': kind, 'message_id': f'n-{kind}', 'sequence': 2}, label='offered')
    socket = await s.socket('/api/simulation/manual', 'of the day', loose=FULL)
    await socket.send({'aircraft_id': aircraft, 'altitude_m': 80, 'contact_decks': decks(s.root)})
    ready = await socket.receive(20)
    s.sure(ready and ready.get('type') != 'error', f'the aircraft in the hands of the pilot, not {ready}')
    stick = Stick(s, socket, None)
    await stick.hold(20, 4)
    await s.get(f'{AT}/manual/{aircraft}', label='on the stand')
    for number, kind in enumerate(('departure', 'takeoff', 'hold', 'arrival', 'approach', 'landing', 'report_airborne', 'report_landed')):
        await s.post(f'{AT}/manual/{aircraft}/request', {'kind': kind, 'eta_s': 600, 'message_id': f'o-{kind}', 'sequence': 20 + number}, label='heard by the day')
        await stick.hold(1)
    await stick.ask(type='autopilot', request_id='a', enabled=True)
    for part in range(4):
        await stick.hold(30, 5)
        await control(s, 'renew_control')
        await s.get(f'{AT}/manual/{aircraft}', label=f'flown {part}')
    await stick.ask(type='autopilot', request_id='b', enabled=False)
    await stick.hold(15, 4, throttle=.62)
    await stick.hold(15, 4, throttle=.55, pitch=-.2)
    await s.get(f'{AT}/manual/{aircraft}', label='in the air')
    await s.get(f'{AT}/aircraft/{aircraft}', label='by hand', loose=A_LITTLE)
    await s.get('/api/live/snapshot', label='by hand', loose={'entities[2].battery_pct': ('within 0.05', ONE_BATTERY)})
    await stick.ask(type='ground', request_id='g', action='next_flight')
    await control(s, 'renew_control')
    await control(s, '', speed=10)
    await stick.hold(5, 4, throttle=.5)
    await socket.close()
    await s.wait(3)
    await s.get(f'{AT}/status', label='given back')
    await s.post(f'{AT}/manual/release', {'aircraft_id': aircraft})
    await s.post(f'{AT}/manual/release', {})
    await s.get(f'{AT}/aircraft/{aircraft}', label='given back', loose=GIVEN_BACK)
    await s.wait(10)
    await s.get('/api/live/snapshot', label='given back', loose={'entities[*].battery_pct': ('within 10', ONE_BATTERY)})
    await control(s, 'stop')
    await s.get(f'{AT}/events?limit=1000', loose=FORECAST)
