"""An air taxi flown by hand from its stand and back: boarding, the way over the deck, instruments and gains in the air, landing, charging."""
from given_flight import Flight

WEIGHT = 6
LIMIT_S = 1500
AT = '/api/v1/uam/vehicle-twin/vdt'
BEGIN = {'type': 'start', 'family': 'vdt', 'model': 'kp2a_v04', 'scenario': 'free'}


def stage(flight):
    return (flight.state.get('ground_service') or {}).get('stage')


async def ground(flight, what, seconds=.4):
    await flight.act('ground', what)
    await flight.fly(seconds)


async def after(flight, *stages, seconds=240):
    """Until the procedure has come to one of these stages."""
    await flight.fly(seconds, every=200, until=lambda state: (state.get('ground_service') or {}).get('stage') in stages)


async def drive(flight, seconds=300):
    """Along the line on the deck to its end, as a pilot follows the arrow of the page."""
    for _ in range(int(seconds / .2)):
        way = (flight.state.get('ground_service') or {}).get('drive')
        if not way or way['remaining_m'] <= .6 * way['dock_radius_m']:
            break
        turn = (way['bearing_deg'] - flight.state['heading_deg'] + 180) % 360 - 180
        await flight.fly(.2, {'forward': 0 if abs(turn) > 12 else .3 if way['next_m'] < 3 else 1, 'yaw': max(-1, min(1, turn / 12))}, every=100)
    await flight.fly(4, {'forward': 0, 'yaw': 0}, every=50)


async def story(s):
    free = {'speed_mps': 3, 'from_deg': 220, 'profile': 'steady'}
    for wrong in ({'passengers': 99}, {'passengers': 'x'}, {'vertiport': 'nowhere', 'gate': 'G1'}, {'vertiport': 7, 'gate': 1}, {'seat': 'none'}):
        await (await Flight.start(s, f'{AT}/flight', 'refused', {**BEGIN, 'ground_service': wrong})).close()
    for change in ({'powertrain': 'steam'}, {'aero_setup': 'none'}, {'controller': 'C0'}, {'mode': 'none'}, {'powertrain': 'kfds'}):
        await (await Flight.start(s, f'{AT}/flight', 'refused', {**BEGIN, **change})).close()
    flight = await Flight.start(s, f'{AT}/flight', 'wheels', {**BEGIN, 'mode': 'normal', 'wind': free, 'ground_service': {'passengers': 3, 'exterior': 'wheels'}})
    s.sure(flight.ready, 'an aircraft on its stand')
    meta = flight.ready.get('instruments') or {}
    await flight.fly(1)
    for early in ('dock', 'taxi_out', 'alight', 'charge', 'dance'):
        await ground(flight, early)
    await ground(flight, 'board')
    await after(flight, 'boarded')
    await ground(flight, 'taxi_out')
    await drive(flight)
    await ground(flight, 'dock')
    s.sure(stage(flight) == 'departure', f'the aircraft on its pad, not {stage(flight)}')
    signals = meta.get('properties', [])
    for value in (signals[:6], signals[:33], ['nothing'], 'x', signals[-3:]):
        await flight.act('watch', value)
        await flight.fly(.4, every=5)
    await flight.act('takeoff')
    await flight.fly(12)  # no climb by hand, which is faster than in the reference (docs/adr/20261226_aam_room.md)
    gains = dict(meta.get('defaults') or {})
    for value in ({name: number * 1.2 for name, number in gains.items()}, {name: number * 9 for name, number in gains.items()}, {'none': 1}, 7):
        await flight.act('tune', value)
        await flight.fly(2, {'forward': .5, 'yaw': .3})
    for value in ([row['id'] for row in meta.get('presets', [])] + ['none', 'standard']):
        await flight.act('preset', value)
        await flight.fly(3)
    for value in (30, 91, 'x', 0, None):
        await flight.act('tilt', value)
        await flight.fly(4, {'forward': .4})
    await flight.act('cruise', True)
    await flight.fly(10, {'forward': 1})
    await flight.act('return')
    await flight.fly(400, every=250, until=lambda state: state.get('grounded') and state.get('phase') in ('ready', 'landed', 'complete'))
    await after(flight, 'arrival', 'departure', 'away', seconds=60)
    s.note('where it stands', stage(flight))
    if stage(flight) in ('arrival', 'departure'):
        await ground(flight, 'taxi_in')
        await drive(flight)
        await ground(flight, 'dock')
        await ground(flight, 'alight')
        await after(flight, 'service')
        await ground(flight, 'charge', 20)
        await ground(flight, 'disconnect')
        await ground(flight, 'next')
        s.sure(stage(flight) == 'gate', f'the aircraft at its gate again, not {stage(flight)}')
    await flight.close()
    # on a skid: a carrier takes it to the pad; the seat of a room says from which gate
    room = await s.socket(f'{AT}/together', 'room')
    await room.send({'type': 'join', 'nickname': 'one', 'model': BEGIN['model'], 'exterior': 'skid'})
    seat = await room.receive(5) or {}
    ticket = seat.get('ticket') or (seat.get('seat') or {}).get('ticket')
    s.sure(ticket, 'a seat in the room')
    flight = await Flight.start(s, f'{AT}/flight', 'skid', {**BEGIN, 'aero_setup': 'source', 'ground_service': {'passengers': 2, 'exterior': 'skid', 'seat': ticket}})
    s.sure(flight.ready, 'an aircraft on its skid')
    await flight.fly(1)
    await ground(flight, 'board')
    await ground(flight, 'call_carrier')
    await flight.fly(300, every=250, until=lambda state: ((state.get('ground_service') or {}).get('carrier') or {}).get('phase') == 'secured')
    await ground(flight, 'board')
    await flight.fly(300, every=250, until=lambda state: ((state.get('ground_service') or {}).get('carrier') or {}).get('phase') == 'loaded')
    await ground(flight, 'taxi_out')
    await drive(flight)
    await ground(flight, 'dock')
    await after(flight, 'departure')
    await flight.act('takeoff')
    await flight.fly(6)
    await flight.close()
    await room.close()
