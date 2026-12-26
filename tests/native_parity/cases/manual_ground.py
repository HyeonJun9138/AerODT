"""solutions/aam/integrated_operations/mission/manual_ground.py: door, passengers, charger and pilot round a parked aircraft.

A case is the life of one ground object: what it is told and asked, one after the other. The clock of a case is moved to the
times the procedure itself has set (the end of the walk, the moment the cable is in), so that every limit is met to the last
bit. Decks, doors and asset records are made here: the recorded answers do not move when an asset does.
"""
import contextlib
import copy
import hashlib
import importlib.util
import itertools
import json
import math
from pathlib import Path
import tempfile

from models import passenger_boarding

STRICT_NUMBERS = True  # the state goes to the page as JSON: its text stays the same, 0 and 0.0 too

METRES = 111320.
RADIUS = 6371000.
NEUTRAL = {'throttle': 0., 'roll': 0., 'pitch': 0., 'yaw': 0., 'flight_mode': 'multirotor'}
ACTIONS = ('open_door', 'reopen', 'disembark', 'charge', 'crew_out', 'crew_in', 'close_door', 'release')
PLAIN_DOOR = {'forward_m': .3, 'right_m': 1.1, 'height_m': .8}


def neighbour(name):
    spec = importlib.util.spec_from_file_location(f'{name}_cases', Path(__file__).with_name(f'{name}.py'))
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


boarding = neighbour('passenger_boarding')
COMMAS = True


def cases(rng, count):
    # In turn, so that the few cases of the record are of every kind.
    for row in itertools.zip_longest(places(), refusals(), limits(), doors(), advices(), [many_requests()], (turnaround(rng) for _ in range(300))):
        yield from (case for case in row if case is not None)
    while True:
        yield turnaround(rng) if rng.random() < .94 else {'function': rng.choice(('distance', 'offset')), 'rng': rng.random()}


# ---------------------------------------------------------------------------------------------------- a stand
def stand(centre=(0., 0.), radius=6., **more):
    """A vertiport at 0, 0 of the earth, where a metre is the same number north and east and comes out to the last bit."""
    layout = {'frame': {'latitude': 0., 'longitude': 0., 'altitude_m': 20., 'heading_deg': 0.},
              'gates': [{'id': 'G1', 'center_m': list(centre), 'radius_m': radius}, {'id': 'G2', 'center_m': [40., 0.], 'radius_m': 6.}],
              'chargers': [{'id': 'C2', 'gate': 'G2', 'center_m': [40., 12.]}, {'id': 'C1', 'gate': 'G1', 'center_m': [5., 12.]}]}
    if radius is None:
        del layout['gates'][0]['radius_m']
    return {**layout, **more}


def square(north, east, half):
    return [(north - half, east - half), (north + half, east - half), (north + half, east + half), (north - half, east + half)]


def parked(north=0., east=0., altitude=20., **changes):
    return {'time_s': 10.5, 'position': {'longitude': east / METRES, 'latitude': north / METRES, 'altitude_m': altitude}, 'heading_deg': 0.,
            'airborne': False, 'speed_mps': 0., 'rotor_radps': 0., **changes}


def a_plan(passengers=0, **arrival):
    return {'aircraft': {'asset_id': 'made'}, 'vehicle': {'passengers': passengers}, 'id': 'plan',
            'arrival': {'vertiport': 'VP1', 'name': '잠실 버티포트', 'gate': 'G1', 'fato': 'F1', **arrival}}


def one(calls, layout=None, sample=None, stick=None, plan=None, **more):
    return {'plan': plan or a_plan(), 'records': [{'id': 'VP1', 'layout': layout or stand()}, {'name': 'no id'}, 'no record',
                                                  {'id': 'VP2', 'layout': stand((0., 3.))}, {'id': 'VP3'}],
            'decks': [(square(0., 0., 60.), 10.)], 'origin': (0., 0., 30.), 'sample': sample or parked(), 'stick': stick or dict(NEUTRAL),
            'calls': calls, **more}


LOOK = [('eligibility',), ('snapshot',)]
OPEN = [('request', 'open_door'), ('snapshot',)]
OUT = [('wait', 'door'), ('request', 'disembark'), ('snapshot',)]


def places():
    """Where the aircraft may stand, and on what."""
    for metres in (0., 1.9, 2., math.nextafter(2., 3.), 2.0001, 2.7, 3.9, 4., math.nextafter(4., 5.), 4.0001, 5., -2., -4.):
        for radius in (None, 0., 2., 4.4, 4.5, 6., 8.8, 8.9, 9., 12., metres / .45, math.nextafter(metres / .45, 0.), math.nextafter(metres / .45, 99.)):
            yield one([*LOOK, *OPEN], stand(radius=radius), parked(north=metres))
        yield one([*LOOK, *OPEN], stand(radius=12.), parked(east=metres))
        yield one([*LOOK, *OPEN], stand((1., -2.), radius=12.), parked(north=metres / 2, east=metres / 2))
    for altitude in (20., 21.5, math.nextafter(21.5, 22.), 18.5, math.nextafter(18.5, 18.), 21.4, 30., 0.):
        for decks in ([(square(0., 0., 60.), 10.)], [(square(0., 0., 60.), 10.), (square(0., 0., 60.), 5.)], [(square(0., 0., 60.), 13.), (square(0., 0., 60.), 10.)],
                      [(square(200., 0., 60.), 10.)], []):
            yield one([*LOOK, *OPEN], sample=parked(altitude=altitude), decks=decks)
    # The middle of the stand on an edge and on a corner of the deck, and decks that are no area.
    for ring in (square(0., 0., 5.), square(5., 0., 5.), square(-5., 0., 5.), square(0., 5., 5.), square(0., -5., 5.), square(5., 5., 5.), square(-5., -5., 5.),
                 square(5., -5., 5.), square(-5., 5., 5.), square(0., 0., 5.)[::-1], [(5., 0.), (-5., 5.), (-5., -5.)], [(-5., 0.), (5., 5.), (5., -5.)],
                 [(1., -5.), (1., 5.)], [(3., 3.)], [], [(-5., -5.), (5., -5.), (5., 5.), (-2., 5.), (-2., 0.), (2., 0.), (2., -2.), (-5., -2.)]):
        for turned in (ring, ring[1:] + ring[:1]):
            yield one([*LOOK, *OPEN], decks=[(turned, 10.)])
    yield one([*LOOK, *OPEN], origin=None)
    yield one([*LOOK, *OPEN], origin=(127., 37.5, 30.))
    yield one([*LOOK, *OPEN], decks=())


def refusals():
    """Each reason not to begin, in its order, and drawings with something missing."""
    for change in ({}, {'airborne': True}, {'airborne': None}, {'airborne': 0}, {'speed_mps': .15}, {'speed_mps': math.nextafter(.15, 1.)}, {'speed_mps': 3.},
                   {'speed_mps': math.nan}, {'rotor_radps': 2.}, {'rotor_radps': math.nextafter(2., 3.)}, {'rotor_radps': 40.}, {'rotor_radps': math.nan},
                   {'speed_mps': 3., 'rotor_radps': 40.}):
        for stick in ({}, {'throttle': .001}, {'throttle': math.nextafter(.001, 1.)}, {'throttle': -.5}, {'roll': -.001}, {'roll': -.0011}, {'pitch': .0011},
                      {'yaw': .0011}, {'yaw': math.nan}):
            yield one([*LOOK, ('request', 'open_door'), ('request', 'disembark')], sample=parked(**change), stick={**NEUTRAL, **stick})
        # The same reasons once a procedure runs: opening again, and the cable.
        charging = [*OPEN, *OUT, ('wait', 'alighting_end_s', .5), ('look', change), ('request', 'charge'), ('request', 'open_door'), ('snapshot',)]
        yield one(charging)
    for stick in ({'throttle': .5}, {'throttle': .001}, {'roll': .5}, {'pitch': -.5}, {'yaw': .5}, {'yaw': None}):
        yield one([*OPEN, *OUT, ('wait', 'alighting_end_s', .5), ('stick', stick), ('request', 'charge'), ('snapshot',)])
    for name in ('airborne', 'speed_mps', 'rotor_radps'):
        yield one([('look', {name: None}), *LOOK, ('request', 'open_door')])
        yield one([*OPEN, ('look', {name: None}), ('wait', 'door'), ('request', 'open_door'), ('snapshot',)])
    for command in ({}, {'throttle': 0}, {'throttle': 0., 'roll': 0, 'pitch': 0}, {'roll': 0., 'pitch': 0., 'yaw': 0.}):
        yield one([*LOOK, *OPEN], stick=command)
    yield {**one([('snapshot',), ('eligibility',), *(('request', action) for action in ACTIONS), ('snapshot',)]), 'sample': None}
    yield {**one([('snapshot',), ('request', 'open_door')]), 'sample': {}, 'stick': {}}
    for plan in (a_plan(gate='G9'), a_plan(gate=None), a_plan(vertiport='VP9'), a_plan(vertiport=None), a_plan(vertiport='VP3'), {'vehicle': {'passengers': 0}},
                 a_plan(name=None), a_plan(name=''), {'arrival': {'vertiport': 'VP1', 'gate': 'G1'}}, {'arrival': {'vertiport': 'VP1', 'gate': 'G1'}, 'vehicle': {}},
                 {**a_plan(), 'vehicle': {'passengers': 2.7}}):
        for north in (0., 9.):
            yield one([*LOOK, *OPEN, ('request', 'disembark'), ('snapshot',)], sample=parked(north=north), plan=plan)
    made, _ = boarding.made_deck(_Fixed())
    for passengers in (0, 2):
        for layout in (stand(), made):
            for path in ('frame', 'frame.latitude', 'frame.longitude', 'frame.heading_deg', 'gates', 'gates.0.id', 'gates.0.center_m', 'gates.0.radius_m', 'chargers',
                         'chargers.0.gate', 'chargers.0.center_m', 'chargers.0.id', 'chargers.1.id', 'chargers.1.center_m', 'boarding_points', 'boarding_points.0.gate',
                         'boarding_points.0.center_m', 'platform', 'boarding_points.0.lounge', 'boarding_points.0.lounge.door_m', 'boarding_points.0.lounge.aisle_m'):
                less = without(layout, path)
                if less is not None:
                    centre = standing_on(layout, 'G1')
                    yield one([*LOOK, *OPEN, *OUT, ('request', 'reopen')], less, sample=centre, plan=a_plan(passengers), decks=[(square(0., 0., 1e9), 10.)], first=True)


class _Fixed:
    """A deck of a row of stands without anything by chance."""
    def choice(self, items):
        return items[0] if items[0] != 1 else 3

    def uniform(self, low, high):
        return (low + high) / 2

    def random(self):
        return .5

    def gauss(self, middle, _):
        return middle


def without(record, path):
    record, names = copy.deepcopy(record), path.split('.')
    holder = record
    for name in names[:-1]:
        holder = holder[int(name)] if isinstance(holder, list) else holder.get(name)
        if not holder:
            return None
    if names[-1] not in holder:
        return None
    del holder[names[-1]]
    return record


def standing_on(layout, gate, north=0., east=0., altitude=20., **changes):
    centre = next(row['center_m'] for row in layout['gates'] if row['id'] == gate)
    frame = layout['frame']
    return {'time_s': 10.5, 'heading_deg': 0., 'airborne': False, 'speed_mps': 0., 'rotor_radps': 0.,
            'position': {'longitude': frame['longitude'] + (centre[0] + east) / (METRES * math.cos(math.radians(frame['latitude']))),
                         'latitude': frame['latitude'] + (centre[1] + north) / METRES, 'altitude_m': altitude}, **changes}


def limits():
    """Every time at which something changes: just before it, at it, just after it."""
    ways = {'door': [*OPEN], 'closing': [*OPEN, ('wait', 'door', 1.), ('request', 'close_door')],
            'reopening': [*OPEN, ('wait', 'now', 1.2), ('request', 'close_door'), ('wait', 'now', .3), ('request', 'open_door')],
            'alighting_start_s': [('request', 'disembark')], 'alighting_end_s': [('request', 'disembark')], 'clear': [('request', 'disembark')],
            'charging': [('request', 'disembark'), ('wait', 'alighting_end_s', .25), ('request', 'charge')],
            'disconnected': [('request', 'disembark'), ('wait', 'alighting_end_s', .25), ('request', 'charge'), ('wait', 'charging', 2.), ('request', 'release')],
            'closed': [('request', 'disembark'), ('wait', 'alighting_end_s', .25), ('request', 'charge'), ('wait', 'charging', 2.), ('request', 'release')],
            'shut': [*OPEN, ('wait', 'door', 1.), ('request', 'release')]}
    marks = {'closing': 'door', 'reopening': 'door', 'shut': 'closed'}
    made, _ = boarding.made_deck(_Fixed())
    for passengers, layout, sample in ((0, stand(), parked()), (0, stand(chargers=[]), parked()), (3, made, standing_on(made, 'G1')),
                                       (3, without(made, 'chargers'), standing_on(made, 'G1'))):
        for name, way in ways.items():
            for ulps in (-1, 0, 1):
                for action in (None, *ACTIONS):
                    calls = [*way, ('wait', marks.get(name, name), 0., ulps), ('snapshot',)]
                    if action:
                        calls += [('request', action), ('snapshot',), ('wait', 'now', .75), ('snapshot',)]
                    elif ulps:
                        calls += [('wait', marks.get(name, name), ulps * 1e-6), ('snapshot',), ('wait', marks.get(name, name), ulps * 1e-3), ('snapshot',)]
                    yield one(calls, layout, sample=sample, plan=a_plan(passengers), decks=[(square(0., 0., 1e9), 10.)])
    # An aircraft that leaves, and how long the reason stays.
    for metres in (7.9, 8., math.nextafter(8., 9.), 8.1, 300.):
        for more in ([], [('request', 'disembark')], [('wait', 'door'), ('request', 'release')], [('wait', 'door', 3.), ('request', 'crew_out')]):
            yield one([*OPEN, *more, ('move', metres, 0.), ('snapshot',), ('move', 0., 0.), ('snapshot',), ('request', 'open_door'), ('snapshot',)], stand(chargers=[]))
        yield one([*OPEN, ('move', 0., -metres), ('request', 'charge'), ('wait', 'now', 3.), ('snapshot',)])
    for later in (-12., -11.999, 0., 11.999, 12., 12.001):
        for ulps in (-1, 0, 1):
            yield one([*OPEN, ('move', 30., 0.), ('snapshot',), ('wait', 'now', later, ulps), ('snapshot',), ('request', 'disembark'), ('snapshot',)], sample=parked(time_s=16.))
    # The clock of the samples stands still or goes back.
    yield one([*OPEN, ('wait', 'now', -4.), ('snapshot',), ('request', 'close_door'), ('snapshot',), ('wait', 'now', 9.), ('snapshot',)])


def doors():
    """The door of an asset record, or none, and one put in its place."""
    asked = [('door',), *OPEN, ('wait', 'door'), ('snapshot',)]
    for asset in (None, {}, {'cockpit': {}}, {'cockpit': {'seat': 1}}, {'cockpit': {'ground_door': {}}}, {'cockpit': {'ground_door': None}},
                  {'cockpit': {'ground_door': PLAIN_DOOR}}, {'cockpit': {'ground_door': boarding.KP2A}}, {'cockpit': {'ground_door': {**boarding.DUCTED, 'name': '왼쪽 문', 'n': 3}}},
                  {'cockpit': {'ground_door': {'right_m': 1.}}}, {'cockpit': {'ground_door': {'forward_m': 1.}}}):
        for name in ('made', 'made_2', '', None, '../made', 'made-1', 'ma de'):
            plan = a_plan()
            plan['aircraft'] = {} if name is None else {'asset_id': name}
            yield one(asked, plan=plan, asset=asset)
    yield one(asked, plan={key: value for key, value in a_plan().items() if key != 'aircraft'}, asset={'cockpit': {'ground_door': boarding.KP2A}})
    for door in (PLAIN_DOOR, {}, {'forward_m': 1.}, {'right_m': 1.}, {'walk_visible': False}, boarding.KP2A, boarding.DUCTED, boarding.OUTSIDE, boarding.ONE_SEAT):
        for passengers in (0, 1, 4, 7):
            made, _ = boarding.made_deck(_Fixed())
            yield one([*asked, ('request', 'disembark'), ('wait', 'clear', .1), ('snapshot',)], made, sample=standing_on(made, 'G1', .4, -.6),
                      plan=a_plan(passengers), decks=[(square(0., 0., 1e9), 10.)], door=door)
    # On which side the door is, without people to tell it.
    for heading in (0., 90., 180., 270., 45., -30.):
        for north, east in ((0., 0.), (1., 0.), (-1., 0.), (0., 1.), (0., -1.), (1., 1.)):
            yield one([*OPEN], sample=parked(north, east, heading_deg=heading))


def advice(gate='G1', reported=True, destination='VP1', **more):
    procedure = {'destination': destination, 'arrival_gate': gate, 'arrival_fato': 'F2', 'reports': {'report_gate': 12.5} if reported else {}}
    return {'procedure': procedure, 'next_flight': None, 'remaining_flights': 2, 'completed': False, **more}


def advices():
    """What PSU says before, during and after a procedure."""
    follow = {'flight_id': 'F-2', 'departure_s': 1200, 'route': ['VP1', 'VP2'], 'legs': [{'speed_mps': 41.5, 'name': '한강'}], 'delay_s': 0.}
    told = [None, {}, advice(), advice(reported=False), advice('G2'), advice('G2', False), advice(None), advice(destination=None), advice(destination=''),
            advice('G1', destination='VP2'), advice(next_flight=follow), advice(remaining_flights=None), advice(remaining_flights=0, completed=True), {'procedure': None},
            {'procedure': {}}, {'procedure': {'destination': 'VP1'}}, {'procedure': {'destination': 'VP2', 'arrival_gate': 'G1', 'reports': ['report_gate']}},
            {'next_flight': follow, 'completed': 1}]
    for first in told:
        yield one([('sync_psu', first), *LOOK, ('request', 'open_door'), ('snapshot',), ('wait', 'now', 12.), ('snapshot',)])
        yield one([*OPEN, ('sync_psu', first), ('snapshot',), ('wait', 'door'), ('request', 'close_door'), ('wait', 'door'), ('request', 'release'), ('snapshot',)])
        for second in (None, {}, advice('G2'), advice()):
            yield one([('sync_psu', first), ('sync_psu', second), *LOOK, ('move', 0., 40.), *LOOK, *OPEN])
        for plan in (a_plan(3, vertiport='VP2'), a_plan(gate='G2'), {'vehicle': {'passengers': 1}}):
            yield one([*OPEN, ('next_plan', plan, first), *LOOK, ('move', 0., 40.), ('request', 'open_door'), ('snapshot',)])
    yield one([('sync_psu', advice('G2')), ('next_plan', a_plan(gate='G2')), *LOOK])
    yield {**one([('sync_psu', advice('G2')), ('snapshot',), ('sync_psu', advice('G1')), ('snapshot',)]), 'sample': None, 'stick': {}}
    # Drawings are the caller's own and may change while somebody flies.
    for change in (('chargers', []), ('gates', []), ('chargers', [{'id': 'C7', 'gate': 'G1', 'center_m': [-3., 7.]}])):
        yield one([('layout', *change), *OPEN, *OUT, ('wait', 'alighting_end_s', .5), ('request', 'charge'), ('snapshot',)])
        yield one([*OPEN, ('layout', *change), *OUT, ('wait', 'alighting_end_s', .5), ('request', 'charge'), ('snapshot',)])


def many_requests():
    """The answer to a request is kept for the next 63 others; an id is between 1 and 80 characters."""
    calls = [('look', {'airborne': True}), ('request', 'open_door', 'first'), ('request', 'open_door', 'second')]
    calls += [('request', 'crew_in', f'other {k}') for k in range(62)]
    calls += [('look', {'airborne': False}), ('request', 'open_door', 'second'), ('request', 'open_door', 'first'), ('snapshot',), ('request', 'crew_in', 'one more'),
              ('request', 'crew_in', 'second'), ('request', 'open_door', 'second'), ('request', 'close_door', 'other 1'), ('request', 'close_door', 'other 2')]
    calls += [('request', 'open_door', name) for name in ('', 'x', 'x' * 80, 'x' * 81, '가' * 80, '가' * 81, None, 5, b'x', ['x'])]
    calls += [('request', name, f'unknown {k}') for k, name in enumerate(('fly', '', None, 3, ['open_door'], 'OPEN_DOOR'))]
    return one([*calls, ('request', 'open_door', 'unknown 0'), ('snapshot',)])


# ---------------------------------------------------------------------------------------------------- a turnaround
def turnaround(rng):
    layout, exits = boarding.made_deck(rng)
    for row in layout['gates']:
        if row['radius_m'] is None:
            del row['radius_m']  # a drawing says it or does not
    gate = rng.choice(list(exits))
    passengers = rng.choice((0, 1, 2, 3, 4, 4, 5, 6, 7))
    if rng.random() < .1:
        layout['chargers'] = [row for row in layout['chargers'] if row['gate'] != gate]
    frame = layout['frame']
    origin = (frame['longitude'] + rng.uniform(-.2, .2), frame['latitude'] + rng.uniform(-.1, .1), rng.uniform(5., 60.))
    if rng.random() < .1:
        origin = (frame['longitude'], frame['latitude'], 20.)

    def local(point, lift=1.):  # metres north and east of the start point
        longitude, latitude = boarding.geographic(layout, boarding.turned(point, -frame['heading_deg']))
        return ((latitude - origin[1]) * math.pi / 180 * RADIUS * lift,
                (longitude - origin[0]) * math.pi / 180 * RADIUS * math.cos(math.radians(origin[1])) * lift)

    decks = [([local(corner) for corner in layout['platform']['corners_m']], origin[2] - 20.)]
    if rng.random() < .3:  # the roof under it, the deck of somebody else
        decks.insert(rng.randrange(2), ([local(corner) for corner in layout['platform']['corners_m']], origin[2] - rng.uniform(5., 22.)))
        decks.append((square(900., -400., 25.), origin[2] - 20.))
    off, angle = rng.choice((0., .2, .8, rng.uniform(0., 2.), rng.uniform(1.8, 4.4))), rng.uniform(0., 2 * math.pi)
    sample = standing_on(layout, gate, off * math.cos(angle), off * math.sin(angle), 20. + rng.gauss(0., .1), time_s=rng.uniform(0., 4000.),
                         heading_deg=rng.choice((0., rng.uniform(0., 360.), rng.uniform(0., 360.))), speed_mps=rng.uniform(0., .1), rotor_radps=rng.uniform(0., 1.5))
    case = one([], layout, sample, plan=a_plan(passengers, gate=gate), decks=decks, origin=origin)
    if rng.random() < .8:
        door = boarding.made_door(rng)
        if door is not None:
            case['door'] = door
    usual = rng.choice((['open_door', 'disembark', 'charge', 'crew_out', 'crew_in', 'close_door'], ['disembark', 'charge', 'release'],
                        ['open_door', 'disembark', 'close_door', 'open_door', 'charge', 'close_door'], ['disembark', 'crew_out', 'crew_in', 'release', 'reopen', 'release']))
    waits = {'open_door': 'door', 'reopen': 'door', 'close_door': 'door', 'disembark': 'alighting_end_s', 'charge': 'charging', 'crew_out': 'now', 'crew_in': 'now', 'release': 'closed'}
    calls = case['calls']
    for index in range(rng.choice((3, 6, 9, 14))):
        action = usual[index % len(usual)] if rng.random() < .85 else rng.choice(ACTIONS)
        calls.append(('request', action, *([f'again {rng.randrange(3)}'] if rng.random() < .06 else [])))
        calls.append(('snapshot',))
        chance = rng.random()
        if chance < .5:
            calls.append(('wait', waits[action], rng.uniform(0., 2.)))
        elif chance < .8:
            calls.append(('wait', 'now', rng.choice((0., .05, 1., 2., rng.uniform(0., 40.)))))
        else:
            calls.append(('wait', rng.choice(('clear', 'alighting_start_s', 'alighting_end_s', 'charging', 'closed')), rng.uniform(-1., 1.)))
        calls.append(('snapshot',))
        chance = rng.random()
        if chance < .04:
            calls += [('move', rng.uniform(-12., 12.), rng.uniform(-12., 12.)), ('snapshot',), ('move', 0., 0.)]
        elif chance < .08:
            calls.append(('sync_psu', advice(rng.choice(list(exits)), rng.random() < .8)))
        elif chance < .1:
            calls += [('next_plan', a_plan(rng.randrange(5), gate=gate), rng.choice((None, advice(gate)))), ('snapshot',)]
        elif chance < .13:
            calls += [('look', {'speed_mps': 2., 'rotor_radps': 9.}), ('request', rng.choice(ACTIONS)), ('look', {'speed_mps': 0., 'rotor_radps': 0.})]
        elif chance < .15:
            calls += [('stick', {'throttle': .4}), ('request', rng.choice(ACTIONS)), ('stick', {'throttle': 0.})]
    return case


# ---------------------------------------------------------------------------------------------------- the calls
def moment(ground, name, now):
    """When something changes, by the procedure's own account; now, when it has nothing of the kind."""
    operation = ground.operation
    if operation is None or name == 'now':
        return now
    if name == 'door':
        return operation['door_motion_s'] + 2
    if name == 'clear':
        clear = operation['walk'] and operation['walk'].get('door_clear_s')
        return now if operation['alighting_start_s'] is None or clear is None else operation['alighting_start_s'] + clear
    if name == 'charging':
        return operation['start_s'] + operation['charge_at_s']
    if name in ('disconnected', 'closed'):
        return now if 'release_s' not in operation else operation['release_s'] + operation['disconnect_s'] + (2 if name == 'closed' else 0)
    return now if operation[name] is None else operation[name]


@contextlib.contextmanager
def workspace(plan, asset):
    if asset is None:
        yield None
        return
    with tempfile.TemporaryDirectory() as folder:
        path = Path(folder) / 'models/visual_assets/aircraft/civilian/made/asset.json'
        path.parent.mkdir(parents=True)
        path.write_text(json.dumps(asset, ensure_ascii=False), encoding='utf-8')
        yield folder


def as_the_page_gets_it(record, walks):
    """Lists for tuples. A walk is long and stays as it is: a case shows it once. The digest tells true from 1, the comparison does not."""
    text = json.dumps(dict(record), ensure_ascii=False).replace(' \u00b7 ', ', ')  # COMMAS
    record = {**json.loads(text), 'digest': hashlib.sha1(text.encode()).hexdigest()[:12]}
    if record.get('walk'):
        text = json.dumps(record['walk'])
        if text in walks:
            record['walk'] = f'walk {walks.index(text)}'
        else:
            walks.append(text)
    return record


def run(case):
    from solutions.aam.integrated_operations.mission import manual_ground
    if 'function' in case:
        return function(case)
    if case.get('first'):  # Python keeps finished walks and would not see what the drawing lacks when it has walked there before
        getattr(passenger_boarding, '_WALKS', {}).clear()
    with workspace(case['plan'], case.get('asset')) as folder:
        ground = manual_ground.ManualGround(case['plan'], case['records'], case['decks'], case['origin'], folder)
    if 'door' in case:
        ground.door = case['door']
    sample, stick, walks, answers = case['sample'], case['stick'], [], []
    home = dict(sample['position']) if sample else None
    for number, (name, *given) in enumerate(case['calls']):
        if name == 'wait':
            what, more, ulps = (*given, *(0., 0)[len(given) - 1:])
            sample['time_s'] = moment(ground, what, sample['time_s']) + more
            for _ in range(abs(ulps)):
                sample['time_s'] = math.nextafter(sample['time_s'], math.copysign(math.inf, ulps))
            continue
        if name == 'move':
            sample['position'].update(latitude=home['latitude'] + given[0] / METRES,
                                      longitude=home['longitude'] + given[1] / (METRES * math.cos(math.radians(home['latitude']))))
            continue
        if name in ('look', 'stick'):
            holder = sample if name == 'look' else stick
            for key, value in given[0].items():
                if value is None and key != 'airborne':
                    holder.pop(key, None)
                else:
                    holder[key] = value
            continue
        if name == 'layout':
            ground.records['VP1']['layout'][given[0]] = given[1]
            continue
        before = ground.operation
        try:
            if name == 'request':
                action, request_id = (*given, f'request {number}')[:2]
                answer = dict(ground.request(action, request_id, sample, stick))
            elif name == 'snapshot':
                answer = as_the_page_gets_it(ground.snapshot(sample, stick), walks)
            elif name == 'eligibility':
                answer = ground.eligibility(sample, stick)
            elif name == 'door':
                answer = json.loads(json.dumps(ground.door))
            else:
                answer = getattr(ground, name)(*given)
        except (ValueError, KeyError, IndexError) as error:
            answer = type(error).__name__, str(error)
        operation = ground.operation
        notice = ground.notice if ground.notice is None or isinstance(ground.notice, str) else ground.notice[1]
        answers.append((answer, ground.locked, ground.crew_outside, notice, None if ground.psu is None else ground.psu['reported'],
                        ground.plan.get('arrival') if name in ('sync_psu', 'next_plan') else None,
                        operation if operation is None else as_the_page_gets_it(operation, walks) if name == 'request' else 'as before' if operation is before else 'new'))
    return answers


def function(case):
    from solutions.aam.integrated_operations.mission import manual_ground
    import random
    rng = random.Random(case['rng'])
    place = [rng.uniform(124., 131.), rng.uniform(33., 39.), rng.uniform(0., 600.)]
    if case['function'] == 'distance':
        other = [place[0] + rng.gauss(0., 1e-4), place[1] + rng.gauss(0., 1e-4), *rng.choice(((), (3.,)))]
        return manual_ground.distance(place, other), manual_ground.distance(tuple(other), tuple(place))
    given = place, rng.uniform(-360., 720.), rng.uniform(-9., 9.), rng.uniform(-9., 9.)
    return manual_ground.offset(*given), manual_ground.offset(*given, rng.uniform(-2., 2.)), manual_ground.offset(*given, height=.85)
