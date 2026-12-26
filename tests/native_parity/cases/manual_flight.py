"""solutions/aam/integrated_operations/mission/manual_flight.py: one flight by hand, from its first contact to the next leg.

A case is one cockpit with the calls its socket makes, one after the other: steps with a stick, requests, time that passes on
the stand. Most aircraft are made here: a point that goes where stick or goal say and can be put anywhere, so that a case gets
to the wing, to the stand or to an empty battery at once. Others fly the compiled libraries, but never for the record of
test_recorded.py, which has to stay true when an aircraft model is built anew.

What is compared after every call: the sample as the page gets it (its JSON, to the letter), what went to the log, what the
aircraft was told, and what the helpers say of themselves.

Different on purpose: a flight with the autopilot on, from there on (cases/manual_autopilot.py), and a comma where the reference
wrote a middle dot in the reasons. The record holds the answers of this program.
"""
import copy
import hashlib
import importlib.util
import itertools
import json
import math
import os
from pathlib import Path

STRICT_NUMBERS = True  # the state goes to the page and into the log as JSON: its text stays the same, 0 and 0.0 too
COMPARE_INPUTS = False

METRES = 111320.
RADIUS = 6371000.
FOR_THE_RECORD = os.environ.get('PARITY_REAL') == 'off'
MODELS = ('v12', 'conventional1600', 'joby_tiltrotor', 'amvlab_tiltrotor', 'kp2a_tiltrotor', 'front_tiltrotor_operational')
READERS = ('collective', 'actuator_observation', 'control_surfaces')
EVERYTHING = ('apply_pilot_command', 'guidance', 'guidance_writer', 'surface', 'deck', *READERS)
NOTHING = (math.nan, math.inf, -math.inf)
REPEATED = 'repeated'


def neighbour(name):
    spec = importlib.util.spec_from_file_location(f'{name}_cases', Path(__file__).with_name(f'{name}.py'))
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


ground_cases = neighbour('manual_ground')
advice, stand, square = ground_cases.advice, ground_cases.stand, ground_cases.square


def cases(rng, count):
    # In turn, so that the few cases of the record are of every kind.
    kinds = [first_contacts(), states(), commands(), plans(), holds(), routes(), requests(), charging(), next_legs()]
    if not FOR_THE_RECORD:
        kinds.append(on_real_wings())
    for row in itertools.zip_longest(*kinds):
        yield from (case for case in row if case is not None)
    while True:
        chance = rng.random()
        if chance < .3:
            yield turnaround(rng)
        elif chance < .55:
            yield hovering(rng)
        elif chance < .8:
            yield cruising(rng)
        elif chance < (.93 if not FOR_THE_RECORD else 1.):
            yield anything(rng)
        else:
            yield real_flight(rng)


# ---------------------------------------------------------------------------------------------------- the parts of a case
HOVER = .14
PARKED = {'down': 10.}
ALOFT = {'down': -70., 'grounded': 0., 'rotor': 90.}
ON_THE_WING = {'down': -170., 'grounded': 0., 'rotor': 60., 'tilt': 90., 'north_mps': 55.}


def stick(throttle=0., roll=0., pitch=0., yaw=0., mode='multirotor'):
    return {'throttle': throttle, 'roll': roll, 'pitch': pitch, 'yaw': yaw, 'flight_mode': mode}


WING = stick(1., mode='fixed_wing')


def plan(passengers=0, battery=80., **more):
    return {'id': 'plan', 'totals': {'battery_start_pct': battery}, 'vehicle': {'id': 'A1', 'passengers': passengers, 'capacity': 4},
            'aircraft': {'asset_id': 'made', 'battery_capacity_kwh': 110, 'charge_power_kw': 150}, 'flight': {'flight_id': 'F-1'},
            'arrival': {'vertiport': 'VP1', 'name': '잠실 버티포트', 'gate': 'G1', 'fato': 'F1'},
            'legs': [{'stage': 'climb', 'speed_mps': 30, 'path': [[0., 0., 30.], [0., .01, 200.]]},
                     {'stage': 'cruise', 'speed_mps': 55, 'path': [[0., .01, 200.], [0., .06, 200.], [.05, .06, 200.]]}], **more}


def one(calls, aircraft=None, has=EVERYTHING, **more):
    """At 0, 0 of the earth, on the deck of the only vertiport."""
    return {'plan': plan(), 'origin': (0., 0., 30.), 'aircraft': {'state': aircraft or PARKED, 'has': has}, 'decks': [(square(0., 0., 60.), 10.)] if 'deck' in has else [],
            'records': [{'id': 'VP1', 'layout': stand()}, {'id': 'VP2', 'layout': stand((0., 3.))}], 'terrain': None, 'calls': calls, **more}


def steps(count, command, ticks=25):
    return [('step', command, ticks)] * count


# ---------------------------------------------------------------------------------------------------- one thing after the other
def first_contacts():
    """The library says after some steps only that the aircraft stands on its deck."""
    for touched in range(8):
        yield one([('initialize',), *steps(2, stick())], {**PARKED, 'touches_after': touched})
        yield one([('initialize',), *steps(2, stick())], {**PARKED, 'touches_after': touched}, has=())
    for aircraft in (ALOFT, {**PARKED, 'grounded': .5}):
        yield one([*steps(1, stick(.3)), ('initialize',), *steps(1, stick(.3))], aircraft)
    yield one([('initialize',), ('hold', 'altitude'), ('initialize',)], decks=None)
    # A hold has nothing to say while the contact is looked for, the route has.
    for down in ({}, {'grounded': 1., 'still': True}):
        for mode in ('altitude', 'position'):
            yield one([*steps(2, stick(HOVER)), ('hold', mode), *steps(1, stick(HOVER)), ('aircraft', down), ('initialize',), *steps(2, stick(HOVER))], ALOFT)
        yield one([*steps(2, WING), ('autopilot', True), *steps(1, WING), ('aircraft', down), ('initialize',), *steps(2, WING)], ON_THE_WING)
    yield one([('initialize',)], plan=plan(battery=20.0001))


def states():
    """What the aircraft can answer, and where a number becomes a word."""
    for change in ({'tilt': 0.}, {'tilt': 1.}, {'tilt': math.nextafter(1., 2.)}, {'tilt': 80.}, {'tilt': math.nextafter(80., 81.)}, {'tilt': 90.}, {'heading': -.5},
                   {'heading': 360.}, {'heading': 725.25}, {'heading': -1e-20}, {'grounded': 0.}, {'grounded': 1.}, {'grounded': .5}, {'pitch': -3., 'roll': 1e-7},
                   {'north': 1234.5, 'east': -987.6, 'down': -3.25}, {'north_mps': 3., 'east_mps': -4., 'down_mps': 12.}, {'north_mps': 1e-200}, {'rotor': 1.2345678901234567e2},
                   {'north': 1e308, 'east': 1e308}, {'down': math.nan}, {'heading': math.inf}):
        for has in (EVERYTHING, ()):
            yield one([*steps(1, stick()), ('aircraft', {**change, 'still': True}), *steps(2, stick())], has=has)
    for has in (('collective',), ('actuator_observation',), ('control_surfaces',), ('guidance',), ('guidance', 'guidance_writer'), ('apply_pilot_command', 'guidance')):
        yield one([('initialize',), ('autopilot', True), *steps(2, stick(.3))], has=(*has, 'surface', 'deck'))
    for measured in ({'collective': None}, {'collective': .37}, {'collective': 0.}, {'collective': 1.}, {'control_surfaces': None}, {'control_surfaces': (0., -12.5, 3e-9, 25.)},
                     {'actuator_observation': None}, {'actuator_observation': {}}, {'actuator_observation': {'package_id': '기체', 'mass_kg': 1600, 'rotors': {'R1': {'thrust_n': 1e-05, 'on': True,
                      'tilt': None, 'list': [1, 2.5, -0.0, 1e22, 'x"\\\n\u2028']}}, 'time_s': 0.1}}):
        yield one([*steps(2, stick(.8)), ('aircraft', measured), *steps(2, stick(.8)), ('autopilot', False)], ALOFT)
    # The battery: every step takes something, down to nothing.
    for battery in (100, 100., 20.02, 20.0004, 20., 19., .001, 0, 0., 120, -3.):
        for lever, elapsed in ((0., 25), (1., 25), (1., 2500), (.5, 0)):
            yield one([*steps(3, stick(lever), elapsed), ('advance', 5.)], ALOFT, plan=plan(battery=battery))
    # The height of the ground below, or something that is none.
    for heights in ([12.5], [3], [True], [None], [(12.5, 'dem')], [math.nan], [math.inf], ['12'], [0.], [-4.25, 7, None, 9.5], [[1.]]):
        yield one([('initialize',), *steps(4, stick(.4))], ALOFT if len(heights) > 1 else PARKED, terrain=heights)
        yield one([*steps(4, stick(.4))], terrain=heights, decks=[])
    for decks in (None, [], [(square(0., 0., 60.), 10.), (square(200., 0., 9.), 4)], [([(0, 0), (1, 0), (1, 1)], 10)]):
        yield one([('initialize',), ('ground', 'open_door'), *steps(2, stick())], decks=decks)


def commands():
    """What a pilot may send, and what is no command."""
    for command in (stick(), {'throttle': 0, 'roll': 0, 'pitch': 0, 'flight_mode': 'multirotor'}, stick(1, -1, 1, -1), stick(1, 1, 1, 1, 'fixed_wing'),
                    stick(.5, .1, -.1, .2, 'fixed_wing'), stick(True, 0, 0, 0), stick(1.0001), stick(-.0001), stick(0., 1.01), stick(0., 0., -1.01), stick(0., 0., 0., 2.),
                    stick(mode='transition'), stick(mode='fly'), stick(mode=''), *(stick(value) for value in NOTHING), *(stick(0., value) for value in NOTHING),
                    *(stick(0., 0., 0., value) for value in NOTHING)):
        for before in ([], [('initialize',)], [('initialize',), ('ground', 'open_door')]):
            yield one([*before, ('step', command, 12), *steps(1, stick(.2), 3)])
        for mode in ('altitude', 'position'):
            yield one([*steps(1, stick(.2)), ('hold', mode), ('step', command, 12), *steps(1, stick(.2), 3)], ALOFT)
        yield one([*steps(1, WING), ('autopilot', True), ('step', command, 12), *steps(2, WING, 3)], ON_THE_WING)
    for ticks in (0, 1, 12, 13, 25, 100):
        yield one([('step', stick(.3), ticks), ('step', stick(.3), ticks), ('hold', 'position'), ('step', stick(.3), ticks), ('step', stick(.3), 25)], ALOFT)
    # A step the library cannot make; the flight goes on when it can again.
    yield one([*steps(2, stick(.3)), ('aircraft', {'fails': '수치가 발산했습니다'}), *steps(2, stick(.4)), ('aircraft', {'fails': None}), *steps(2, stick(.5))], ALOFT)
    # A clock somebody has set.
    for moment in (0., 5.5, 1e6, -3.):
        yield one([*steps(1, stick(.3)), ('time', moment), *steps(2, stick(.3))], ALOFT)


def plans():
    """The names in the envelope of a command, and what the page shows of the plan."""
    base = plan(3)
    without = {name: {key: value for key, value in base.items() if key != name} for name in base}
    names = [base, *without.values(), {**base, 'pilot_id': 'P7'}, {**base, 'pilot_id': ''}, {**base, 'pilot_id': 7}, {**base, 'vehicle': {**base['vehicle'], 'pilot_id': 'P8'}},
             {**base, 'pilot_id': 'P7', 'vehicle': {**base['vehicle'], 'pilot_id': 'P8'}}, {**base, 'vehicle': {'aircraft_id': 'A2', 'passengers': 1, 'capacity': 6}},
             {**base, 'vehicle': {'id': '', 'aircraft_id': 'A2', 'passengers': 1.0, 'capacity': 4.5}}, {**base, 'vehicle': {'passengers': 0, 'capacity': 4}},
             {**base, 'flight_id': 'F-9'}, {**base, 'flight_id': 'F-9', 'flight': {}}, {**base, 'flight_id': 'F-9', 'flight': {'flight_id': ''}}, {**base, 'flight': {}},
             {**base, 'flight_id': '', 'flight': {'flight_id': None}}, {**base, 'vehicle': {'capacity': 4}}, {**base, 'vehicle': {'passengers': 2}}, {**base, 'vehicle': {}},
             {**base, 'totals': {}}, {**base, 'totals': {'battery_start_pct': 55}}, {**base, 'aircraft': {}}, {**base, 'legs': []}]
    for made in names:
        yield one([('initialize',), ('autopilot', True), ('ground', 'disembark'), *steps(1, stick())], plan=made)
        yield one([*steps(2, WING), ('autopilot', True), *steps(2, WING)], ON_THE_WING, plan=made)
    for origin in ((127.05, 37.5, 30.), (-70., -33.4, 520.5), (0., 90., 0.), (127, 37, 80)):
        yield one([*steps(3, stick(.5, .2, -.4, .1)), ('hold', 'position'), *steps(3, stick(.5))], ALOFT, origin=origin, decks=[])


def holds():
    """Two holds on a button, and what takes them off."""
    for mode in ('altitude', 'position', 'off', 'fly', '', None, 5, True, ['altitude'], {'mode': 'altitude'}):
        yield one([('hold', mode), *steps(2, stick(HOVER)), ('hold', mode), *steps(3, stick(HOVER)), ('hold', 'off')], ALOFT)
        yield one([('initialize',), ('hold', mode), ('ground', 'open_door'), ('hold', mode)])
    for mode in ('altitude', 'position'):
        for state in ({}, {'north_mps': 7.}, {'north_mps': 9.}, {'down_mps': -6.}, {'tilt': 90., 'north_mps': 5.}):
            for command in (stick(HOVER), stick(HOVER, .17), stick(HOVER, .19), stick(HOVER, 0., 0., .5), stick(HOVER + .05), stick(HOVER + .07), stick(HOVER, mode='fixed_wing')):
                yield one([*steps(2, stick(HOVER)), ('aircraft', state), *steps(1, stick(HOVER)), ('hold', mode), *steps(4, stick(HOVER)), *steps(2, command, 12),
                           *steps(2, stick(HOVER))], ALOFT)
        yield one([*steps(2, stick(HOVER)), ('hold', mode), *steps(2, stick(HOVER)), ('aircraft', {'grounded': 1., 'still': True}), *steps(2, stick(HOVER)), ('hold', mode)], ALOFT)
        yield one([*steps(2, stick(HOVER)), ('hold', mode), *steps(1, stick(HOVER)), ('hold', 'position'), *steps(1, stick(HOVER)), ('hold', 'altitude'), *steps(2, stick(HOVER))], ALOFT)
    # One at a time: the hold and the route.
    for mode in ('altitude', 'position', 'off'):
        yield one([*steps(2, WING), ('autopilot', True), *steps(2, WING), ('hold', mode), *steps(2, WING), ('autopilot', True), *steps(2, WING)], ON_THE_WING)
        yield one([*steps(2, stick(HOVER)), ('hold', mode), ('assume', True, 'NAV / ALT / SPEED'), ('hold', mode), ('autopilot', True), *steps(2, stick(HOVER))], ALOFT)


def routes():
    """The route on the wing: on, along it, and every way it ends."""
    for enabled in (True, False, None, 1, 0, 'true', [True]):
        yield one([('autopilot', enabled), *steps(2, WING), ('autopilot', enabled), *steps(3, WING), ('autopilot', False), *steps(1, WING)], ON_THE_WING)
    for command in (stick(1., .18, mode='fixed_wing'), stick(1., math.nextafter(.18, 1.), mode='fixed_wing'), stick(1., 0., -.3, mode='fixed_wing'), stick(1., 0., 0., -.2, 'fixed_wing'),
                    stick(1., -.18, .1, .05, 'fixed_wing'), stick(1.)):
        yield one([*steps(2, command), ('autopilot', True), *steps(3, WING), ('autopilot', True), *steps(3, WING), *steps(2, command), *steps(2, WING)], ON_THE_WING)
    for change in ({'north_mps': 20.}, {'tilt': 40.}, {'grounded': 1.}, {'east': 5000.}, {'north': 6650.}, {'north': 6700., 'east': 5500.}, {'heading': 180.}, {'north_mps': 27.9}):
        yield one([*steps(1, WING), ('aircraft', change), *steps(1, WING), ('autopilot', True), *steps(4, WING)], ON_THE_WING)
        yield one([*steps(1, WING), ('autopilot', True), *steps(4, WING), ('aircraft', change), *steps(4, WING), ('autopilot', True)], ON_THE_WING)
    yield one([*steps(1, WING), ('autopilot', True), *steps(60, WING, 100)], {**ON_THE_WING, 'north': 6200.})
    yield one([('initialize',), ('ground', 'open_door'), ('autopilot', True), ('autopilot', False)])
    yield one([*steps(1, WING), ('autopilot', True), *steps(1, WING)], ON_THE_WING, has=('guidance', 'collective'))
    yield one([*steps(1, WING), ('autopilot', True), *steps(2, WING)], ON_THE_WING, has=('guidance', 'guidance_writer'))


def requests():
    """The ground crew: before the first step, with every action, with ids that are none."""
    actions = (*ground_cases.ACTIONS, 'fly', '', None, 3, ['open_door'])
    yield one([*(('ground', action) for action in actions), ('advance', 1.), ('next', plan(), None), *steps(1, stick()), *(('ground', action) for action in actions)])
    for request_id in ('x', '', 'x' * 80, 'x' * 81, '가' * 80, None, 5, ['x'], {'a': 1}):
        yield one([('ground', 'open_door', request_id), ('initialize',), ('ground', 'open_door', request_id), ('ground', 'open_door', request_id), *steps(1, stick())])
    for command in (stick(.3), stick(0., .5), stick()):
        yield one([('initialize',), ('step', command, 5), ('ground', 'open_door'), ('step', command, 5), ('ground', 'close_door'), ('step', command, 5), ('ground', 'close_door')])
    for told in (None, {}, advice(), advice(reported=False), advice('G2'), advice(completed=True, remaining_flights=0)):
        yield one([('initialize',), ('sync_psu', told), *steps(1, stick()), ('ground', 'disembark'), ('advance', 3.), ('sync_psu', told), ('advance', 3.), *steps(1, stick())])


def charging():
    """The cable: energy from the moment it is in until it is taken out, whatever way the time passes."""
    out = [('initialize',), ('ground', 'disembark'), ('advance_to', 'alighting_end_s', .5), ('ground', 'charge')]
    for battery, aircraft in ((50., {}), (19.99, {}), (20.3, {}), (.05, {}), (99.9, {}), (100, {'charge_power_kw': 3000}), (50, {'battery_capacity_kwh': 0, 'charge_power_kw': None}),
                              (50., {'battery_capacity_kwh': 75.5, 'charge_power_kw': 250.25})):
        made = plan(battery=battery, aircraft={'asset_id': 'made', **aircraft})
        for way in ([('advance_to', 'charging', -1.), ('advance_to', 'charging', 0., -1), ('advance_to', 'charging', 0.), ('advance_to', 'charging', 0., 1), ('advance', 1.)],
                    [('advance', 400.)], [('advance_to', 'charging', 0., 1), ('advance', 60.), ('advance', 6000.)], [('advance_to', 'charging', 0.), ('advance', .0001), ('advance', 0.5)],
                    [('advance_to', 'charging', -.04), *steps(6, stick(1.)), ('advance', 30.), *steps(2, stick(), 2500)],
                    [('advance_to', 'charging', 5.), ('ground', 'release'), ('advance', 1.), *steps(2, stick(1.)), ('advance', 1.), ('advance', 9.), ('advance', 1.), *steps(2, stick())],
                    [('advance_to', 'charging', -2.), ('ground', 'release'), ('advance', 4.), ('advance', 4.), ('advance', 4.)]):
            yield one([*out, *way], plan=made)
    # Low for a moment only: the last seconds before the cable is in take it below the limit, the cable brings it back at once.
    for battery in (20.02, 20.06, 20.1, 20.14, 20.18):
        yield one([*out, ('advance', 400.), *steps(1, stick())], plan=plan(battery=battery))
    for seconds in (0., -1., 1., 1e-9, math.nan, math.inf, 1e5):
        yield one([('advance', seconds), ('initialize',), ('advance', seconds), ('ground', 'open_door'), ('advance', seconds), ('advance', seconds), *steps(1, stick())])
    # An aircraft that is gone from its stand, and one that takes its procedure along.
    for metres in (7., 9.):
        yield one([*out, ('advance_to', 'charging', 1.), ('aircraft', {'north': metres}), ('advance', 1.), *steps(1, stick()), ('advance', 1.), ('ground', 'open_door'), *steps(1, stick(.5))])
    yield one([('initialize',), ('ground', 'open_door'), ('advance', 3.), ('ground', 'crew_out'), ('advance', 3.), ('ground', 'crew_in'), ('ground', 'close_door'), ('advance', 5.),
               ('ground', 'release'), ('advance', 5.), *steps(2, stick(.6))])


def next_legs():
    """The same aircraft, the next flight of the day."""
    done = [('initialize',), ('ground', 'disembark'), ('advance_to', 'alighting_end_s', .5), ('ground', 'charge'), ('advance_to', 'charging', 40.), ('ground', 'release'), ('advance', 6.)]
    follow = plan(3, 12., flight={'flight_id': 'F-2'})
    for way in ([], [('initialize',)], done[:3], done[:-1], done, [('initialize',), ('ground', 'open_door'), ('advance', 3.), ('ground', 'close_door'), ('advance', 3.)]):
        for told in (None, {}, advice(flight_id='F-2'), advice('G2', flight_id='F-2', next_flight={'flight_id': 'F-3'}), advice(completed=True)):
            yield one([*way, ('hold', 'altitude'), ('next', follow, told), *steps(2, stick()), ('ground', 'open_door'), ('advance', 3.), *steps(1, stick(.3))])
    for vehicle in ({}, {'passengers': None, 'capacity': None}, {'passengers': 2.9, 'capacity': 4.0}, {'passengers': 1, 'capacity': 4}):
        yield one([*done, ('next', {**follow, 'vehicle': vehicle}, None), *steps(1, stick())])
    for less in ('vehicle', 'totals', 'aircraft', 'arrival', 'legs', 'flight'):
        yield one([*done, ('next', {key: value for key, value in follow.items() if key != less}, advice()), *steps(1, stick())])
    for vehicle in ({'passengers': None, 'capacity': None}, {'passengers': 2.5, 'capacity': None}, {'passengers': None, 'capacity': 4}):
        yield one([('initialize',), *steps(2, stick(.3)), ('hold', 'altitude'), ('ground', 'charge'), *steps(1, stick(.3))], plan=plan(vehicle=vehicle))
    yield one([*done, ('next', follow, advice()), *steps(1, stick(.5)), ('aircraft', ON_THE_WING), *steps(2, WING), ('autopilot', True), *steps(4, WING)])


# ---------------------------------------------------------------------------------------------------- by chance
def some_stick(rng, size, mode='multirotor', lever=None):
    def axis():
        return rng.choice((0., 0., 0, rng.uniform(-size, size)))
    return stick(rng.random() if lever is None else lever, axis(), axis(), axis(), mode)


def some_plan(rng, **more):
    made = plan(rng.randrange(5), rng.choice((100, rng.uniform(5., 100.), rng.uniform(19.9, 20.1))), **more)
    if rng.random() < .3:
        made['aircraft'] = {'asset_id': 'made', **({'battery_capacity_kwh': rng.uniform(20., 200.)} if rng.random() < .8 else {}),
                            **({'charge_power_kw': rng.choice((rng.uniform(20., 400.), 9000.))} if rng.random() < .8 else {})}
    return made


def some_place(rng):
    return rng.uniform(-179., 179.), rng.uniform(-70., 70.), rng.uniform(0., 600.)


def some_aircraft(rng, state):
    has = EVERYTHING if rng.random() < .8 else tuple(name for name in EVERYTHING if name in ('surface', 'deck') or rng.random() < .6)
    if 'apply_pilot_command' in has and 'guidance' not in has:
        has = (*has, 'guidance')  # C++ gives the parts of a command itself, one after the other
    return {'state': {**state, 'heading': rng.choice((0., rng.uniform(-400., 760.)))}, 'has': has}


def hovering(rng):
    calls = steps(rng.randrange(1, 4), stick(HOVER))
    for _ in range(rng.choice((4, 10, 25))):
        chance = rng.random()
        if chance < .3:
            calls.append(('hold', rng.choice(('altitude', 'position', 'position', 'off'))))
        elif chance < .36:
            calls.append(('aircraft', {rng.choice(('north_mps', 'east_mps', 'down_mps')): rng.uniform(-9., 9.)}))
        elif chance < .4:
            calls.append(('autopilot', rng.random() < .7))
        calls += steps(rng.randrange(1, 9), some_stick(rng, rng.choice((.05, .17, 1.)), lever=HOVER + rng.choice((0., 0., rng.uniform(-.1, .5)))), rng.choice((1, 12, 25)))
    return one(calls, origin=some_place(rng), aircraft_record=some_aircraft(rng, {**ALOFT, 'down': rng.uniform(-300., -5.)}), plan=some_plan(rng), decks=[])


def cruising(rng):
    longitude, latitude, altitude = some_place(rng)
    east = 1 / math.cos(math.radians(latitude))

    def point(north, right, up):
        return [longitude + right / METRES * east, latitude + north / METRES, altitude + up]

    path = [point(0., 0., rng.uniform(80., 300.))]
    for _ in range(rng.randrange(1, 5)):
        at = rng.uniform(0., 2 * math.pi)
        last = path[-1]
        path.append([last[0] + rng.uniform(300., 4000.) * math.sin(at) / METRES * east, last[1] + rng.uniform(300., 4000.) * math.cos(at) / METRES, last[2] + rng.uniform(-60., 60.)])
    made = some_plan(rng, legs=[{'stage': 'climb', 'speed_mps': rng.uniform(25., 60.), 'path': [point(0., 0., 0.), path[0]]},
                                {'stage': 'cruise', 'speed_mps': rng.uniform(25., 80.), 'path': path}])
    calls = steps(2, WING)
    for _ in range(rng.choice((2, 6, 12))):
        chance = rng.random()
        if chance < .5:
            calls.append(('autopilot', rng.random() < .85))
        elif chance < .56:
            calls.append(('hold', rng.choice(('altitude', 'position', 'off'))))
        elif chance < .62:
            calls.append(('aircraft', rng.choice(({'north_mps': rng.uniform(-60., 60.)}, {'tilt': rng.uniform(0., 90.)}, {'heading': rng.uniform(0., 360.)}))))
        calls += steps(rng.randrange(1, 12), WING if rng.random() < .8 else some_stick(rng, .4, 'fixed_wing'), rng.choice((12, 25, 100)))
    speed, heading = rng.uniform(25., 80.), rng.uniform(0., 360.)
    state = {**ON_THE_WING, 'north': rng.uniform(-900., 900.), 'east': rng.uniform(-900., 900.), 'down': -rng.uniform(60., 320.), 'north_mps': speed * math.cos(math.radians(heading)),
             'east_mps': speed * math.sin(math.radians(heading))}
    return one(calls, origin=(longitude, latitude, altitude), aircraft_record={**some_aircraft(rng, state)}, plan=made, decks=[])


def turnaround(rng):
    """A life of the ground procedures (cases/manual_ground.py) as the calls of a cockpit, with flights before and after."""
    made = ground_cases.turnaround(rng)
    origin, sample = made['origin'], made['sample']
    position = sample['position']
    state = {'north': (position['latitude'] - origin[1]) * math.pi / 180 * RADIUS, 'heading': sample['heading_deg'], 'rotor': 0., 'down': origin[2] - position['altitude_m'],
             'east': (position['longitude'] - origin[0]) * math.pi / 180 * RADIUS * math.cos(math.radians(origin[1])), 'still': True}
    calls = [('initialize',)]
    for name, *given in made['calls']:
        if name == 'request':
            calls.append(('ground', *given))
        elif name == 'wait':
            if given[0] == 'now' and rng.random() < .5:
                calls += steps(rng.randrange(1, 4), some_stick(rng, 1.), rng.choice((1, 25, 500)))
            else:
                calls.append(('advance_to', *given))
        elif name == 'move':
            calls += [('aircraft', {'north': state['north'] + given[0], 'east': state['east'] + given[1]}), *steps(1, stick())]
        elif name == 'look':
            calls.append(('aircraft', {'north_mps': given[0]['speed_mps'], 'rotor': given[0]['rotor_radps']}))
        elif name == 'stick':
            calls += steps(1, stick(**given[0]))
        elif name == 'next_plan':
            calls.append(('next', some_plan(rng, arrival=given[0]['arrival'], vehicle=given[0]['vehicle']), given[1]))
        elif name == 'sync_psu':
            calls.append((name, *given))
    if rng.random() < .3:
        calls += [('aircraft', {'still': False}), *steps(4, stick(.7)), ('hold', 'altitude'), *steps(4, stick(.7))]
    return one(calls, origin=origin, aircraft_record=some_aircraft(rng, state) | {'state': state}, decks=made['decks'], records=made['records'], door=made.get('door'),
               plan=some_plan(rng, arrival=made['plan']['arrival'], vehicle={'id': 'A1', 'capacity': 7, **made['plan']['vehicle']}), terrain=rng.choice((None, None, [rng.uniform(0., 50.), None, 4])))


def anything(rng):
    calls = []
    for _ in range(rng.choice((6, 20, 40))):
        calls.append(rng.choice((lambda: ('step', some_stick(rng, 1., rng.choice(('multirotor', 'fixed_wing'))), rng.choice((0, 1, 12, 25, 250))),
                                 lambda: ('step', stick(rng.choice((0., HOVER)), mode=rng.choice(('multirotor', 'fixed_wing'))), 25), lambda: ('step', stick(), 25),
                                 lambda: ('hold', rng.choice(('altitude', 'position', 'off', None))), lambda: ('autopilot', rng.choice((True, False, None))),
                                 lambda: ('ground', rng.choice(ground_cases.ACTIONS)), lambda: ('ground', rng.choice(ground_cases.ACTIONS), f'again {rng.randrange(4)}'),
                                 lambda: ('advance', rng.choice((rng.uniform(0., 3.), rng.uniform(0., 90.)))), lambda: ('initialize',),
                                 lambda: ('advance_to', rng.choice(('door', 'charging', 'alighting_end_s', 'closed')), rng.uniform(-1., 1.)),
                                 lambda: ('sync_psu', rng.choice((None, advice(), advice('G2'), advice(reported=False)))),
                                 lambda: ('next', some_plan(rng), rng.choice((None, advice(flight_id='F-2')))),
                                 lambda: ('aircraft', rng.choice((PARKED | {'north_mps': 0., 'east_mps': 0., 'tilt': 0., 'rotor': 0., 'grounded': 1.}, ALOFT, ON_THE_WING))),
                                 lambda: ('aircraft', {'collective': rng.choice((None, rng.random()))})))())
    return one(calls, aircraft_record=some_aircraft(rng, rng.choice((PARKED, PARKED, ALOFT, ON_THE_WING))), plan=some_plan(rng))


# ---------------------------------------------------------------------------------------------------- compiled aircraft
def on_real_wings():
    """The whole of it with every library: contact, up, a hold, onto the wing, along the route, and a turnaround."""
    for model in MODELS:
        calls = [('initialize',), ('ground', 'disembark'), ('advance_to', 'alighting_end_s', .1), ('ground', 'charge'), ('advance_to', 'charging', 30.), ('ground', 'release'), ('advance', 6.),
                 *steps(40, stick(.6)), *steps(20, stick(HOVER)), ('hold', 'altitude'), *steps(30, stick(HOVER)), ('hold', 'position'), *steps(30, stick(HOVER)), ('hold', 'off'),
                 *steps(200, WING), ('autopilot', True), *steps(120, WING), *steps(3, stick(1., .5, mode='fixed_wing')), ('autopilot', True), *steps(5, WING)]
        yield one(calls, plan=plan(1), aircraft_record={'model': model})


def real_flight(rng):
    calls = [('initialize',)]
    for _ in range(rng.choice((2, 5))):
        calls += steps(rng.randrange(5, 40), some_stick(rng, .4, lever=rng.choice((.2, .4, .7))), rng.choice((12, 25)))
        calls.append(rng.choice((('hold', 'altitude'), ('hold', 'position'), ('hold', 'off'), ('autopilot', True), ('ground', 'open_door'))))
        calls += steps(rng.randrange(5, 20), stick(HOVER))
    origin = some_place(rng)
    return one(calls, origin=origin, plan=some_plan(rng), aircraft_record={'model': rng.choice(MODELS), 'yaw': rng.uniform(0., 360.)}, terrain=[origin[2] - 40.])


class Made:
    """An aircraft in Python. It has the functions the case names and answers with what the case has set."""

    def __init__(self, given, told):
        self.told, self.time, self.answers, self.goal = told, 0., 0, None
        self.state = {'north': 0., 'east': 0., 'down': 0., 'north_mps': 0., 'east_mps': 0., 'down_mps': 0., 'heading': 0., 'pitch': 0., 'roll': 0., 'tilt': 0., 'rotor': 0.,
                      'grounded': 1., 'touches_after': 0, 'still': False, 'fails': None, 'collective': .25, 'control_surfaces': (1., -2.5, 0., 3.25),
                      'actuator_observation': {'mass_kg': 1600, 'rotors': {'R1': {'thrust_n': 4000.25}}}, **given['state']}
        self.deck_down = self.state['down'] if self.state['grounded'] else 0.
        for name in given['has']:
            setattr(self, name, True if name == 'guidance_writer' else getattr(self, f'_{name}'))

    def step(self, throttle, roll, pitch, wing, steps, yaw=0):
        self.told.append(('step', float(throttle), float(roll), float(pitch), wing is not False if isinstance(wing, bool) else repr(wing), steps, float(yaw)))
        now = self.state
        if now['fails']:
            raise RuntimeError(now['fails'])
        passed = steps * .004
        self.time += passed
        self.answers += 1
        if not now['still']:
            self.move(throttle, roll, pitch, wing, yaw, passed)
        touches = now['grounded'] if self.answers > now['touches_after'] else 0.
        return [self.time, *(now[name] for name in ('north', 'east', 'down', 'north_mps', 'east_mps', 'down_mps', 'heading', 'pitch', 'roll', 'tilt', 'rotor')), touches]

    def move(self, throttle, roll, pitch, wing, yaw, passed):
        now = self.state
        if now['grounded'] and throttle < .2:
            return
        heading, speed = math.radians(now['heading']), math.hypot(now['north_mps'], now['east_mps'])
        now['tilt'] = min(90., now['tilt'] + 12. * passed) if wing else max(0., now['tilt'] - 12. * passed)
        if self.goal:
            turn = (self.goal[0] - now['heading'] + 180) % 360 - 180
            now['heading'] += max(-8. * passed, min(8. * passed, turn))
            climb, wanted = max(-5., min(5., now['down'] - self.goal[1])), self.goal[2]
        elif wing:
            now['heading'] += (roll * 9. + yaw * 3.) * passed
            climb, wanted = pitch * 9., 30. + 50. * throttle
        else:
            now['heading'] += yaw * 30. * passed
            climb, wanted = (throttle - HOVER) * 60., -pitch * 14.
        gain = min(1., 1.5 * passed)
        ahead = wanted if wing else speed + (wanted - speed) * gain
        aside = 0. if wing else roll * 14.
        now['north_mps'] += (ahead * math.cos(heading) - aside * math.sin(heading) - now['north_mps']) * gain
        now['east_mps'] += (ahead * math.sin(heading) + aside * math.cos(heading) - now['east_mps']) * gain
        now['down_mps'] += (-climb - now['down_mps']) * gain
        now['north'] += now['north_mps'] * passed
        now['east'] += now['east_mps'] * passed
        now['down'] += now['down_mps'] * passed
        now['pitch'], now['roll'], now['rotor'] = pitch * 20., roll * 25., 40. + 160. * throttle
        now['grounded'] = 1. if now['down'] >= self.deck_down else 0.
        if now['grounded']:
            now.update(down=self.deck_down, north_mps=0., east_mps=0., down_mps=0.)

    def close(self):
        self.told.append('close')

    def _apply_pilot_command(self, command, steps):  # as the class of the compiled aircraft does it
        goal = command.guidance
        self._guidance(goal is not None, goal.heading_deg if goal else 0, goal.down_m if goal else 0, goal.speed_mps if goal else 0)
        return self.step(command.throttle, command.roll, command.pitch, command.flight_mode == 'fixed_wing', steps, yaw=command.yaw)

    def _guidance(self, enabled, heading=0, down=0, speed=0):
        self.goal = (heading, down, speed) if enabled else None
        self.told.append(('guidance', enabled, float(heading), float(down), float(speed)))

    def _surface(self, down):
        self.told.append(('surface', float(down)))

    def _deck(self, points, down):
        self.told.append(('deck', [(float(north), float(east)) for north, east in points], float(down)))

    def _collective(self):
        return self.state['collective']

    def _control_surfaces(self):
        return self.state['control_surfaces']

    def _actuator_observation(self):
        return self.state['actuator_observation']


def compiled(given):
    from communication.python.manual_runtime import ManualRuntime
    path = Path.cwd() / f"data/workspace/build/aerodt/windows-release/bin/vehicle_models/aerodt_uam_manual_{given['model']}.dll"
    return ManualRuntime(given.get('yaw', 0), path)


# ---------------------------------------------------------------------------------------------------- the calls
def compact(value):
    return json.dumps(value, ensure_ascii=False, separators=(',', ':'))


class Log:
    """In place of the RunLogger. The program before took records, the one in C++ takes their text."""
    lines = []

    def __init__(self, _workspace, application, metadata):
        self.run_id = '20261224T120000Z-0000abcd'
        self.lines = Log.lines = [(application, compact(metadata))]

    def log(self, event, message, *, level='info', component=None, data=None):
        self.log_text(event, message, compact(data) if data else '', level=level, component=component)

    def log_text(self, event, message, data='', *, level='info', component=None):
        self.lines.append((event, message, level, component, data))

    def finish(self, status, error=None):
        self.lines.append(('finish', status, error))


class Terrain:
    def __init__(self, heights, told):
        self.heights, self.told, self.asked = heights, told, 0

    def __call__(self, longitude, latitude):
        self.told.append(('terrain', longitude, latitude))
        self.asked += 1
        return self.heights[(self.asked - 1) % len(self.heights)]


def changes(before, now, depth=2):
    """What is new: a sample has some forty members, and a walk of the passengers is longer than all the rest."""
    if not isinstance(before, dict) or not isinstance(now, dict):
        return now
    news = {} if list(before) == list(now) else {'members': list(now)}
    for key, value in now.items():
        if key not in before or compact(before[key]) != compact(value):
            news[key] = changes(before.get(key), value, depth - 1) if depth else value
    return news


class Seen:
    """The samples of a case, each as what it changes in the one before.

    Two things are left out. A stand-in without a lever to read had no `throttle`, now it says null; the library of an aircraft
    always has one. And the comparison takes True for 1, the page and whoever reads the log do not: a digest of the text tells.
    """

    def __init__(self, has_lever):
        self.has_lever = has_lever
        self.page = self.logged = None

    def plain(self, sample):
        return {name: sample[name] for name in sample.keys() if self.has_lever or name != 'throttle' or sample[name] is not None}

    def page_text(self, sample):
        if sample is None:
            return None
        text = sample.text() if hasattr(sample, 'text') else compact(sample)
        page = self.plain(json.loads(text))
        news = changes(self.page, page)
        self.page = page
        return news, digest(compact(page)), compact(json.loads(text)) == text, compact(self.plain(sample)) == compact(page)

    def log(self, line):
        if len(line) != 5 or not line[4]:
            return line
        data = json.loads(line[4])
        well_written = compact(data) == line[4]
        if data.get('sample'):
            data['sample'] = self.plain(data['sample'])
        mark = digest(compact(data))
        if 'sample' in data:
            sample, before, self.logged = data['sample'], self.logged, data['sample']
            data['sample'] = changes(before, sample)
        return (*line[:4], data, mark, well_written)


def digest(text):
    return hashlib.sha1(text.encode()).hexdigest()[:12]


def call(flight, aircraft, name, given, number):
    if name == 'step':
        return flight.step(*given)
    if name == 'initialize':
        return flight.initialize_grounded()
    if name == 'advance':
        return flight.advance_ground(*given)
    if name == 'advance_to':
        what, more, ulps = (*given, *(0., 0)[len(given) - 1:])
        now = flight.observation['time_s'] if flight.observation else 0.
        seconds = ground_cases.moment(flight.ground, what, now) + more - now
        for _ in range(abs(ulps)):
            seconds = math.nextafter(seconds, math.copysign(math.inf, ulps))
        return flight.advance_ground(seconds)
    if name == 'ground':
        return flight.ground_request(*(*given, f'request {number}')[:2])
    if name == 'hold':
        return flight.hold_request(*given)
    if name == 'autopilot':
        return flight.autopilot_request(*given)
    if name == 'next':
        return flight.continue_plan(*given)
    if name == 'sync_psu':
        return flight.ground.sync_psu(*given)
    if name == 'time':
        flight.observation['time_s'] = given[0]
    elif name == 'assume':
        flight.autopilot.enabled, flight.autopilot.reason = given
    elif isinstance(aircraft, Made):
        aircraft.state.update(given[0])
    return None


def run(case):
    from solutions.aam.integrated_operations.mission import manual_flight
    manual_flight.RunLogger = Log
    case = copy.deepcopy(case)
    given = case.get('aircraft_record') or case['aircraft']
    told, seen = [], Seen('model' in given or 'collective' in given['has'])
    aircraft = compiled(given) if 'model' in given else Made(given, told)
    terrain = Terrain(case['terrain'], told) if case['terrain'] else None
    try:
        flight = manual_flight.ManualFlight(case['plan'], case['origin'], aircraft, Path('nowhere'), case['decks'], terrain, records=case['records'])
    except (KeyError, ValueError) as error:
        return type(error).__name__, str(error)
    if case.get('door'):
        flight.ground.door = case['door']
    answers, before = [(Log.lines[0], told[:])], None
    del told[:]
    for number, (name, *arguments) in enumerate(case['calls']):
        logged = len(Log.lines)
        try:
            answer = call(flight, aircraft, name, arguments, number)
        except (KeyError, ValueError, RuntimeError) as error:
            answer = type(error).__name__, str(error)
        if isinstance(answer, dict) and 'accepted' in answer:
            answer = list(answer), answer['accepted'], answer['message'], answer['sample'] is flight.observation, seen.page_text(answer['sample'])
        elif not isinstance(answer, tuple) and answer is not None:
            answer = answer is flight.observation, seen.page_text(answer)
        hold, autopilot = flight.hold, flight.autopilot
        command = {'yaw': 0., **flight.command} if flight.command else {}  # an old page sends no yaw
        state = [flight.battery, flight.low, [(axis, value if isinstance(value, str) else float(value)) for axis, value in sorted(command.items())], hold.mode, hold.reason,
                 float(hold.trim), autopilot.enabled, autopilot.reason, flight.ground.locked, flight.ground.plan.get('arrival')]
        answers.append((name, answer, [seen.log(line) for line in Log.lines[logged:]], told[:], REPEATED if state == before else state))
        del told[:]
        before = state
    last = flight.observation and {name: value for name, value in seen.plain(flight.observation).items() if name != 'ground_handling'}
    logged = len(Log.lines)
    flight.close('failed') if len(case['calls']) % 2 else flight.close()
    return answers, last, Log.lines[logged:], told
