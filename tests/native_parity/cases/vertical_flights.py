"""An air taxi flown by hand on its rotors only, from the take-off to the end: held in the wind, up to the ceiling, far away, home and down.

These four can also change to the wing (tests/web_live/test_air_taxi_cruise.py). A flight that never does is flown as before they could: every
state is compared to its last bit. The flights are long on purpose, since the ones of drone_flights end before the wind has carried
an aircraft away, before it is high and before it has landed.

One thing is not as before: in the strong wind an aircraft that was told to go home or down drifted on for ever and never began. Since 26 December
it leans against the wind after 15 s (kStopWithinS, drone_flight.cpp), so these flights are compared until then. The KP2A holds its place by itself:
its flights are compared to the end.

Since 30 December the estimated battery is used no more once the rotors stand (below a turn a minute, practice_aircraft.cpp): the model lets
them run down for ever, and at 1e-60 turns a minute they still used it. The five of these flights that end standing on the ground tell 0.15 to
2.62 % more of it, and nothing else of them has changed. They were recorded anew for that.

On the same day the stick of the Joby S4, the AMVLab and the air taxi came to be followed within .18 s and no longer within .45 s
(docs/adr/20261230_hand_flight_clock.md): their twelve flights were recorded anew, the four of the KP2A are as they were."""
import importlib.util
from pathlib import Path

spec = importlib.util.spec_from_file_location('parity_drone_flights', Path(__file__).with_name('drone_flights.py'))
rooms = importlib.util.module_from_spec(spec)
spec.loader.exec_module(rooms)
COMPARE_INPUTS = False
AIR_TAXIS = 'amvlab_evtol', 'joby_s4', 'projectairsim_airtaxi', 'kp2a'
WINDS = ({'speed_mps': 9.5, 'from_deg': 200.}, False, {'speed_mps': 3, 'from_deg': -20, 'profile': 'gust'}, True)
STEP_S = .04
UNTIL_IT_LEANS_S = 14.


def seconds(time_s):
    return 'step', round(time_s/STEP_S), STEP_S


def held(time_s, **sticks):
    return [('set_input', sticks), seconds(time_s)]


UP = [('action', 'takeoff', None), seconds(5)]
PLANS = {
    'let go in the wind, then home': [*UP, *held(45, climb=1), *held(25), *held(30, forward=1), *held(6, yaw=.6, forward=.5), *held(8, climb=-1),
                                      *held(4), ('action', 'return', None), seconds(150)],
    'down beside the pad': [*UP, *held(35, climb=1), *held(20, forward=1, yaw=.2), *held(5), ('action', 'land', None), seconds(110)],
    'as high as it may': [*UP, *held(260, climb=1), *held(10), *held(30, climb=-1), ('action', 'return', None), seconds(60)],
    # More than the 800 m from which an aircraft that has been on its wing goes home on it.
    'far away and home': [*UP, *held(110, climb=1), *held(230, forward=1), *held(5), ('action', 'return', None), seconds(260)],
}


def flight(model, plan, wind, mode='normal', place=None):
    request = {'type': 'start', 'family': 'multirotor', 'model': model, 'scenario': 'free', 'mode': mode, 'wind': wind}
    leans = wind is WINDS[0] and model != 'kp2a'
    orders = [*PLANS[plan][:-1], seconds(UNTIL_IT_LEANS_S)] if leans else PLANS[plan]
    return dict(request=request if place is None else {**request, 'site': place}, orders=orders)


def cases(rng, count):
    for number, plan in enumerate(PLANS):
        for turn, model in enumerate(AIR_TAXIS):
            yield flight(model, plan, WINDS[(number + turn) % len(WINDS)], 'sport' if plan == 'far away and home' else 'normal')
    while True:
        yield flight(rng.choice(AIR_TAXIS), rng.choice(list(PLANS)), rng.choice(WINDS), rng.choice(['cinema', 'normal', 'sport']),
                     rng.choice(rooms.PLACES))


run = rooms.run
