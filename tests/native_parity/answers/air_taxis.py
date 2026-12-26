"""The air taxis of the practice list, each in the air over an open place: takeoff in wind, forward, turn, a gust, landing."""
from given_flight import Flight

WEIGHT = 5
# Taken to the wing by hand since 2026-12-26 (docs/adr/20261226_aam_room.md), which the reference refused: here they stay in vertical flight,
# and that is the same bit for bit, but for a climb by hand, which is faster now: here nobody asks them for one. Both are flown in
# tests/web_live/test_air_taxi_cruise.py.
NOW_ON_THE_WING = {'projectairsim_airtaxi', 'kp2a', 'joby_s4', 'amvlab_evtol'}
AT = '/api/v1/drone'


async def story(s):
    models = [model for model in (await s.get(f'{AT}/config?include_aam=true')).json['models'] if model.get('aam_practice')]
    s.sure(len(models) >= 5, f'the air taxis, not only {[model["id"] for model in models]}')
    for index, model in enumerate(models):
        winds = model.get('wind_profiles') or ['steady']
        winds = [kind if isinstance(kind, str) else kind['id'] for kind in winds]
        wind = {'speed_mps': 3 + index, 'from_deg': 50 * index, 'profile': winds[index % len(winds)]}
        flight = await Flight.start(s, f'{AT}/flight', model['id'], {'type': 'start', 'family': 'multirotor', 'model': model['id'], 'scenario': 'free', 'mode': 'normal', 'wind': wind})
        s.sure(flight.ready, f'a flight of {model["id"]}')
        await flight.act('takeoff')
        await flight.fly(16)
        high = flight.state.get('altitude_m', 0)
        s.sure(high > 3, f'{model["id"]} in the air, not at {high} m')
        cruises = model['id'] not in NOW_ON_THE_WING
        await flight.fly(4, {'forward': 0, 'climb': 1 if cruises else 0})
        if cruises:
            await flight.act('cruise', True)
        await flight.fly(20, {'forward': 1})
        await flight.fly(5, {'forward': .6, 'right': .5, 'yaw': .8})
        await flight.act('wind', {'speed_mps': 7, 'from_deg': 120, 'profile': winds[(index + 1) % len(winds)]})
        if cruises:
            await flight.act('cruise', False)
        await flight.fly(20, {'forward': -.3})
        await flight.act('land')
        await flight.fly(90, every=50, until=lambda state: state.get('phase') in ('landed', 'ready', 'complete'))
        await flight.close()
