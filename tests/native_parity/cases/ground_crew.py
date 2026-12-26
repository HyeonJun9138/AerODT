"""solutions/aam/integrated_operations/mission/ground_crew.py: what the three people of every stand are doing.

A case is a place for a marshaller, or one keeper that is asked again and again while a small day goes on: what it answers depends
on when it was asked before, so single questions would not notice a wrong memory. The answers are compared as the browser gets them.
"""
import copy
import itertools
import json
import math
from types import SimpleNamespace as NS

PATTERNS = ('row', 'column', 'double', 'flank', 'split', 'radial', 'court')
ASSETS = ('kp2a', 'kp2a_skid', 'joby_s4', 'volocity', 'projectairsim_airtaxi', 'nobody_knows_it', None)
STATES = ('disconnected', 'connecting', 'charging', 'complete', 'unavailable')


def cases(rng, count):
    # The same seed is the same row of cases for every count: a recording keeps only the first of them.
    decks = [deck(rng) for _ in range(8)]
    for index in itertools.count():
        if index % 40 == 39 and len(decks) < 48:
            decks.append(deck(rng))
        if index == 600:  # a second each: what is kept has an end
            yield 'day', full_of_starts(rng, next(d for d in decks if len(d['gates']) > 1))
            yield 'day', full_of_walks(rng, decks[0])
        kind = rng.random()
        if kind < .05:
            yield 'distance', *([rng.choice((rng.uniform(-9., 9.), float(rng.randrange(-3, 4)))) for _ in range(2)] for _ in range(3))
        elif kind < .35:
            yield 'post', *post(rng, decks)
        elif kind < .7:
            yield 'day', at_the_stair(rng, decks)
        else:
            yield 'day', day(rng, decks)


# ---------------------------------------------------------------------------------------------------------- decks
def deck(rng):
    from models.vertiport_layout import generate_layout, validate_definition
    pads = rng.choice((1, 2, 2, 3))
    while True:
        try:
            return generate_layout(validate_definition(dict(
                name='V', latitude=37.5 + rng.uniform(-.2, .2), longitude=127. + rng.uniform(-.2, .2), pattern=rng.choice(PATTERNS),
                heading_deg=rng.choice((0, 0, 53., 90, 217.4, rng.uniform(0., 360.))), gates=rng.choice((1, 2, 3, 4, 6, 8)), platform_height_m=20.,
                vehicle_class=rng.choice(('small', 'medium', 'large')), fatos=[dict(role=('takeoff', 'landing', 'both')[i % 3]) for i in range(pads)])))
        except ValueError:  # not every pattern takes every number of stands
            pads = 1


def changed(rng, layout):
    """A deck of an earlier day, or one with something in the way. The original stays as it is."""
    layout = dict(layout)
    for _ in range(rng.choice((1, 1, 2, 3))):
        change = rng.randrange(14)
        if change == 0:
            layout['boarding_points'] = [{k: v for k, v in p.items() if k != 'lounge'} for p in layout.get('boarding_points', ())]
        elif change == 1:
            layout.pop('dimensions', None)
        elif change == 2:
            platform = layout.get('platform') or {}
            share = rng.choice((.2, .5, .7, .9))
            layout['platform'] = dict(platform, corners_m=[[x * share, y * share] for x, y in platform.get('corners_m', ())])
        elif change == 3:
            layout['platform'] = dict(layout['platform'], corner_radius_m=rng.choice((0, .9, 1, 1., 6., 15., 200.)))
        elif change == 4:
            layout['edges'] = [dict(e, width_m=rng.choice((0, 5., 14., 22.))) for e in layout.get('edges', ())]
        elif change == 5:
            layout['edges'] = [{k: v for k, v in e.items() if k not in ('width_m', rng.choice(('points_m', 'length_m')))} for e in layout.get('edges', ())]
        elif change == 6:
            layout['gates'] = [{k: v for k, v in g.items() if k != 'radius_m'} for g in layout['gates']]
        elif change == 7:
            layout['fatos'] = [{k: v for k, v in f.items() if k != rng.choice(('radius_m', 'safety_radius_m'))} for f in layout['fatos']]
        elif change == 8:
            layout['chargers'] = [*layout['chargers'], *(dict(id=f'X{i}', gate=None, center_m=[rng.uniform(-60., 60.), rng.uniform(-60., 60.)],
                                                              radius_m=rng.choice((1., 2.24, 8.))) for i in range(rng.choice((3, 12))))]
        elif change == 9:
            layout.pop('edges', None)
        elif change == 10:
            corners = layout['platform'].get('corners_m', [])
            layout['platform'] = rng.choice((dict(layout['platform'], corners_m=corners[:3]), {k: v for k, v in layout['platform'].items() if k != 'corner_radius_m'},
                                             dict(layout['platform'], corners_m=[[-1., -1.], [1., -1.], [1., 1.], [-1., 1.]])))
        elif change == 11:
            size = rng.choice((8, 14, 14., 22., 30.))
            layout['dimensions'] = dict(layout.get('dimensions') or {}, vehicle_d_m=size)
        elif change == 13:  # a lounge beside no stand
            layout['gates'] = layout['gates'][1:] or layout['gates']
        elif change == 12:  # whole metres
            for name in ('gates', 'fatos', 'chargers'):
                layout[name] = [dict(p, center_m=[round(v) for v in p['center_m']]) for p in layout.get(name, ())]
    return layout


def shut_in(rng, layout):
    """A deck where some of the crew find no place to stand or no way to go: cabinets around a stand or a door, or an edge close by."""
    layout, what = dict(layout), rng.random()
    if what < .35:
        share = rng.choice((.25, .4, .6))
        layout['platform'] = dict(layout['platform'], corners_m=[[x * share, y * share] for x, y in layout['platform']['corners_m']])
        return layout
    x, y = rng.choice(layout['gates'] if what < .7 else layout.get('boarding_points') or layout['gates'])['center_m']
    reach, count = rng.choice((8., 12., 17.)), rng.choice((9, 14))
    layout['chargers'] = [*layout['chargers'], *(dict(id=f'W{i}', gate=None, center_m=[x + reach * math.cos(math.tau * i / 14), y + reach * math.sin(math.tau * i / 14)],
                                                      radius_m=reach * .22) for i in range(count))]
    return layout


def narrow(rng):
    """One stand on a bare platform that ends beside it, so that its edge and its round corners decide."""
    whole = rng.random() < .5  # metres without a fraction: places just on the edge
    number = (lambda low, high: rng.randrange(low, high)) if whole else rng.uniform
    turn, width, height = 0. if whole else rng.uniform(0., math.tau), number(1, 60), number(1, 60)
    along, across = (math.cos(turn), math.sin(turn)), (-math.sin(turn), math.cos(turn))
    corner = (number(-20, 20), number(-20, 20))
    at = lambda x, y: [corner[0] + along[0] * x + across[0] * y, corner[1] + along[1] * x + across[1] * y]  # noqa: E731
    gate = dict(id='G1', center_m=at(width * rng.choice((.5, .3, rng.random())), height * rng.choice((.5, .3, rng.random()))), radius_m=number(1, 9))
    layout = dict(frame=dict(latitude=37.5, longitude=127., heading_deg=0.), gates=[gate], fatos=[], edges=[], chargers=[], boarding_points=[],
                  platform=dict(corners_m=[at(0, 0), at(width, 0), at(width, height), at(0, height)], corner_radius_m=rng.choice((0, 1, 1.5, 6., number(1, 40), number(1, 40)))))
    if rng.random() < .3:  # so much room is needed that only the outer rings are left
        layout['platform']['corners_m'] = [at(-40, -40), at(90, -40), at(90, 90), at(-40, 90)]
        layout['chargers'] = [dict(id='C1', center_m=list(gate['center_m']), radius_m=number(3, 26))]
    if rng.random() < .3:
        layout['edges'] = [dict(points_m=[gate['center_m'], at(number(0, 60), number(0, 60))], width_m=number(0, 9))]
    return layout, gate, number(1, 12)


def post(rng, decks):
    if rng.random() < .5:
        return narrow(rng)
    layout = rng.choice(decks)
    if rng.random() < .7:
        layout = changed(rng, layout)
    gate = rng.choice(layout['gates'])
    if rng.random() < .1:
        gate = {k: v for k, v in gate.items() if k != 'radius_m'}
    return layout, gate, rng.choice((3., 5.5, 7., 7.5, 12., rng.uniform(1., 20.)))


# ------------------------------------------------------------------------------------------------------------ a day
def schedule(rng, layout, stand, alighting):
    """The stair hand's part of a boarding schedule, as they are made now and as they were before."""
    lat, lon, spread = layout['frame']['latitude'], layout['frame']['longitude'], 3e-4
    if rng.random() < .04:
        return rng.choice(({}, dict(duration_s=9.), dict(duration_s=9., crew=None), dict(duration_s=9., crew=dict(path=[], distances_m=[]))))
    path = [[lon + rng.uniform(-spread, spread), lat + rng.uniform(-spread, spread)] for _ in range(rng.choice((1, 2, 3, 5)))]
    if rng.random() < .15:
        path.insert(1, list(path[0]))  # two marks that are equal
    marks = [0.]
    for a, b in zip(path, path[1:]):
        marks.append(round(marks[-1] + math.hypot((b[0]-a[0]) * 88000., (b[1]-a[1]) * 111320.), 3))
    crew = dict(path=path, distances_m=marks)
    if rng.random() < .8:
        crew['walk_mps'] = rng.choice((1.4, 1.4, 1, 0, None, 2.2))
    if rng.random() < .8:
        crew['face'] = rng.choice(([lon, lat], path[-1], None))
    if rng.random() < .8:
        crew['wait_m'] = rng.choice((0., None, marks[-1], marks[-1] + 5., marks[len(marks) // 2], rng.uniform(0., marks[-1])))
    if rng.random() < .8:
        crew['at_post_s'] = rng.choice((None, rng.uniform(0., 30.)))
    if rng.random() < .7:
        crew['hold_s'] = rng.choice((None, 0., rng.uniform(0., 9.)))
    made = dict(gate=stand, duration_s=rng.choice((3, 12., 60., rng.uniform(0., 90.))), crew=crew)
    if alighting or rng.random() < .5:
        made['alighting'] = alighting
    if rng.random() < .8:
        made['release_s'] = rng.choice(([], [0.], [0., 2., 4.], [3.5, 70.]))
    if rng.random() < .7:
        made['passenger_routes'] = rng.choice(([], [dict(sill_distance_m=9.), dict(sill_distance_m=rng.uniform(3., 60.))], [{}], [dict(sill_distance_m=None)]))
    if rng.random() < .7:
        made['walk_mps'] = rng.choice((1.15, 1.15, 0, None, .7))
    if rng.random() < .6:
        made['door_clear_s'] = rng.choice((None, 20., 95., rng.uniform(0., 90.)))
    if rng.random() < .6:
        made['boarding_motion'] = rng.choice((None, dict(version=1)))
    return made


def place_at(layout, east, north):
    from models import flight_plan
    lat, lon = flight_plan._local_to_global(layout['frame'], east, north)
    return lat, lon


def day(rng, decks):
    """What the fleet looks like at every question. Layouts and schedules are kept, so none gets the place of another in memory."""
    ports = {f'VP{i + 1}': rng.choice(decks) for i in range(rng.choice((1, 1, 2, 3)))}
    if rng.random() < .25:
        name = rng.choice(list(ports))
        ports[name] = changed(rng, ports[name])
    if rng.random() < .3:
        name = rng.choice(list(ports))
        ports[name] = shut_in(rng, ports[name])
    fleet = [new_aircraft(rng, f'A{i}', ports) for i in range(rng.choice((1, 2, 4, 7)))]
    now, seen = rng.choice((0., 21600., rng.uniform(0., 80000.))), []
    ask_at_places = rng.random() < .3
    for _ in range(rng.choice((4, 10, 18))):
        for aircraft in fleet:
            if rng.random() < .45:
                go_on(rng, aircraft, ports, now)
        if rng.random() < .04:
            name = rng.choice(list(ports))
            ports = dict(ports, **{name: rng.choice((copy.deepcopy(ports[name]), changed(rng, ports[name]), rng.choice(decks)))})
        monitor = rng.choice((None, None, None, 'free', 'taken'))
        seen.append((now, dict(ports), [dict(a) for a in fleet], monitor, rng.random() < .25, ask_at_places and rng.random() < .3))
        now += rng.choice((0., .2, 1.5, 1.5, 6., 12., 12., 29., 31., 45., 200., -.5, -1., -1.5, -300.))
    return seen


def new_aircraft(rng, name, ports):
    port = rng.choice(list(ports))
    gate = rng.choice(ports[port]['gates'])
    lat, lon = place_at(ports[port], *gate['center_m'])
    return dict(aircraft_id=name, asset_id=rng.choice(ASSETS), phase='parked', vertiport=port, stand=gate['id'], flight=None, latitude=lat, longitude=lon,
                heading=rng.choice((None, 0., rng.uniform(0., 360.))), airborne=False, speed_mps=0., elapsed=0., route=None, passengers=0, clearance=None,
                instruction={}, unloading=None, radius=rng.choice((5.5, 7., 7., 9.)),
                energy=dict(parked_at=None, charge_state='disconnected', flight_id=None))


def go_on(rng, a, ports, now):
    """The next thing this aircraft does; mostly in the order of a day, now and then something that should not be."""
    layout = ports[a['vertiport']] if a['vertiport'] in ports else next(iter(ports.values()))
    what = rng.random()
    gate = rng.choice(layout['gates'])
    if a['phase'] == 'parked':
        if what < .12:
            a['energy'] = dict(a['energy'], parked_at=rng.choice((now, now - 30., now - rng.uniform(0., 900.))), charge_state='connecting')
        elif what < .62:
            here = STATES.index(a['energy']['charge_state'])
            since = a['energy']['parked_at']
            a['energy'] = dict(a['energy'], charge_state=rng.choice((STATES[min(3, here + 1)], rng.choice(STATES))), parked_at=now if since is None and rng.random() < .9 else since)
        elif what < .72:
            a['unloading'] = rng.choice((None, dict(from_s=now - rng.choice((0., 5., 40.)), duration_s=rng.uniform(5., 120.),
                                                    schedule=rng.choice((None, schedule(rng, layout, a['stand'], True))))))
        elif what < .77:  # taxied by hand, or parked askew
            a['longitude'] += rng.uniform(-1., 1.) * rng.choice((1e-9, 3e-8, 1e-6, 1e-5))
            a['heading'] = rng.uniform(0., 360.)
        elif what < .785 and layout.get('boarding_points'):  # in front of somebody's door
            east, north = rng.choice(layout['boarding_points'])['center_m']
            a['latitude'], a['longitude'] = place_at(layout, east + rng.uniform(-4., 4.), north + rng.uniform(-4., 4.))
        elif what < .8:
            a['stand'] = rng.choice(('', None, 'G99', a['stand']))
        elif what < .82:
            a['vertiport'] = rng.choice((None, 'NOWHERE'))
        else:
            leave(rng, a, ports, layout, now)
    elif a['phase'] == 'gate_out':
        if what < .6:
            taxi(rng, a, layout, gate)
        else:
            a.update(phase='cruise', airborne=True, speed_mps=45., elapsed=0., vertiport=None)
    elif a['phase'] == 'cruise':
        port = rng.choice(list(ports))
        gate = rng.choice(ports[port]['gates'])
        flight = dict(a['flight'] or {}, flight_id=f'F{rng.randrange(6)}', origin='VP1', destination=port)
        stand = gate['id']
        if rng.random() < .5:
            flight['arrival_stand'] = rng.choice((stand, None))
        cleared = rng.choice((NS_(stand=stand), NS_(stand=stand), NS_(stand=None), None))
        a.update(phase='gate_in', airborne=False, vertiport=port, stand='', flight=flight, clearance=cleared, elapsed=rng.uniform(0., 9.),
                 passengers=rng.choice((0, 3)),
                 route=rng.choice((None, NS_(boarding=None, alighting=schedule(rng, ports[port], stand, True)), NS_(boarding=None, alighting=schedule(rng, ports[port], stand, True)))))
        taxi(rng, a, ports[port], gate)
    else:
        if what < .5:
            taxi(rng, a, layout, gate)
        else:
            stand = (a['clearance'] or {}).get('stand') or (a['flight'] or {}).get('arrival_stand') or gate['id']
            spot = next((g for g in layout['gates'] if g['id'] == stand), gate)
            lat, lon = place_at(layout, *spot['center_m'])
            a.update(phase='parked', stand=stand, latitude=lat, longitude=lon, speed_mps=0., flight=None, route=None, clearance=None, passengers=0,
                     energy=dict(parked_at=now, charge_state='connecting', flight_id=None),
                     unloading=rng.choice((None, dict(from_s=now, duration_s=rng.uniform(5., 90.), schedule=schedule(rng, layout, stand, True)))))


def leave(rng, a, ports, layout, now):
    flight = dict(flight_id=f'F{rng.randrange(6)}', origin=a['vertiport'] or 'VP1', destination=rng.choice((*ports, 'VP9')), arrival_stand='G1')
    if rng.random() < .05:
        flight = None
    a.update(phase='gate_out', flight=flight, elapsed=rng.choice((0., 0., rng.uniform(0., 60.))), passengers=rng.choice((None, 0, 1, 4)), unloading=None,
             energy=dict(a['energy'], parked_at=rng.choice((None, a['energy']['parked_at'])), charge_state='disconnected'),
             route=rng.choice((None, NS_(boarding=None, alighting=None), *[NS_(boarding=schedule(rng, layout, a['stand'], False), alighting=None)] * 3)))


def full_of_starts(rng, layout):
    """The first aircraft is seen again after more than 4096 others, whose stand has no place on the deck any more."""
    gone, stand = layout['gates'][0]['id'], layout['gates'][-1]['id']
    ports = {'VP1': dict(layout, gates=layout['gates'][-1:]) if gone != stand else layout}
    first = dict(new_aircraft(rng, 'A', ports), phase='gate_out', stand=stand, passengers=2, flight=dict(flight_id='F', origin='VP1', destination='VP1'),
                 route=NS_(boarding=schedule_with_way(rng, layout, stand), alighting=None))
    others = [dict(first, aircraft_id=f'B{i}', stand=gone, route=None) for i in range(4200)]
    return [(0., ports, [first], None, True, False), (1., ports, others[:4090], None, False, False), (4., ports, [dict(first, elapsed=1.)], None, False, False),
            (5., ports, others[4090:], None, False, False), (9., ports, [dict(first, elapsed=1.)], None, False, False)]


def at_the_stair(rng, decks):
    """One aircraft with people, and two questions: what the stair hand does for it."""
    layout = rng.choice(decks)
    ports, stand = {'VP1': layout}, rng.choice(layout['gates'])['id']
    alighting, now = rng.random() < .7, rng.choice((0., 43200.1234))
    a, made = new_aircraft(rng, 'A', ports), schedule(rng, layout, stand, alighting)
    flight = dict(flight_id=rng.choice(('F1', None)), origin='VP1', destination='VP1', arrival_stand=stand)
    if alighting and rng.random() < .6:
        a.update(stand=stand, unloading=dict(from_s=now - rng.uniform(0., 20.), duration_s=30., schedule=made))
        after = dict(a, unloading=None)
    else:
        a.update(phase='gate_in' if alighting else 'gate_out', stand='' if alighting else stand, flight=flight, elapsed=rng.uniform(0., 9.), passengers=2,
                 route=NS_(boarding=None if alighting else made, alighting=made if alighting else None))
        after = dict(a, elapsed=a['elapsed'] + rng.choice((1.5, 1.7))) if rng.random() < .5 else dict(a, flight=dict(flight, flight_id='F2'))
    return [(now, ports, [a], None, False, False), (now + 1.5, ports, [after], None, False, False)]


def schedule_with_way(rng, layout, stand):
    while True:
        made = schedule(rng, layout, stand, False)
        if (made.get('crew') or {}).get('path'):
            return made


def full_of_walks(rng, layout):
    """A charging aircraft that is pushed on by a centimetre at every question, and then by a little less from the beginning again."""
    ports, asked = {'VP1': layout}, []
    first = dict(new_aircraft(rng, 'A', ports), asset_id='kp2a', heading=0.)
    first['energy'] = dict(first['energy'], parked_at=0., charge_state='charging')
    for i in range(1500):
        step = i % 1420
        asked.append((i / 10., ports, [dict(first, longitude=round(first['longitude'], 7) + step * 1e-7 + (3e-8 if i != step else 0.))], None, False, False))
    return asked


def taxi(rng, a, layout, gate):
    a['elapsed'] += rng.uniform(0., 12.)
    a['speed_mps'] = rng.choice((0., .05, .06, .1, .2, 3.))
    a['instruction'] = rng.choice(({}, {}, dict(action='ground_wait'), dict(action='taxi'), dict(action=None)))
    reach = rng.choice((0., 4., 20., 70.))
    a['latitude'], a['longitude'] = place_at(layout, gate['center_m'][0] + rng.uniform(-reach, reach), gate['center_m'][1] + rng.uniform(-reach, reach))
    if rng.random() < .5:
        a['heading'] = rng.uniform(-20., 380.)


def NS_(**values):
    return values


# --------------------------------------------------------------------------------------------------- and the answers
def run(case):
    kind, *given = case
    if kind != 'day':
        from solutions.aam.integrated_operations.mission import scenario_observation as observation
        return (observation._segment_distance if kind == 'distance' else observation.marshaller_post)(*given)
    from engine.simulation import scenario_energy
    from solutions.aam.integrated_operations.mission.ground_crew import GroundCrew
    scenario_energy._connection = socket_of  # the one of the program wants a day of its own, not a stand-in for one
    crew, told = GroundCrew(), []
    for now, ports, fleet, monitor, stations, standing in given[0]:
        engine = engine_of(now, ports, fleet, monitor)
        told.append(json.loads(json.dumps(crew.rows(engine, now))))
        if stations:
            told.append(json.loads(json.dumps(crew.stations(engine))))
        if standing:
            told.append([crew._standing_aircraft(engine, port, layout) for port, layout in ports.items()])
    return told


def socket_of(engine, aircraft):
    """Where the cable begins and ends, as the energy of the day says it. The crew only draws it."""
    from models.flight_plan import _local_to_global
    from models.passenger_boarding import cabin_profile
    layout, monitor = engine._layout(aircraft.vertiport), engine.psu.resource_monitor
    charger = next((c for c in layout.get('chargers', ()) if c.get('gate') == aircraft.stand), None)
    gate = next((g for g in layout.get('gates', ()) if g['id'] == aircraft.stand), None)
    if not charger or not gate or monitor is not None and not monitor.resource().usable:
        return None
    x, y = charger['center_m']
    dx, dy = gate['center_m'][0] - x, gate['center_m'][1] - y
    t = layout.get('dimensions', {}).get('charger_size_m', 2) / 2 / max(abs(dx), abs(dy), .01)
    latitude, longitude = _local_to_global(layout['frame'], x + dx * t, y + dy * t)
    port = cabin_profile(aircraft.asset_id).get('charging_port', {})
    return {'charger_id': charger['id'], 'vertiport_id': aircraft.vertiport, 'longitude_deg': longitude, 'latitude_deg': latitude,
            'altitude_m': engine._deck_height(aircraft.vertiport) + 1.1, 'port_forward_m': port.get('forward_m', 0.),
            'port_right_m': port.get('right_m', PROFILE['connector_right_m']), 'port_height_m': port.get('height_m', PROFILE['connector_height_m'])}


PROFILE = dict(connect_delay_s=45., connector_right_m=1.4, connector_height_m=1.1)


def engine_of(now, ports, fleet, monitor):
    def object_of(a):
        route = a['route'] and NS(**a['route'])
        clearance = a['clearance'] and NS(**a['clearance'])
        return NS(**dict(a, route=route, clearance=clearance, energy=NS(**a['energy'], profile=PROFILE, connection=None)))

    aircraft = {a['aircraft_id']: object_of(a) for a in fleet}
    report = NS(usable=monitor == 'free', occupant_id=None, reservation_id=None)
    return NS(time_s=now, aircraft=aircraft, flights={}, _vertiports={port: dict(layout=layout) for port, layout in ports.items()} | {'EMPTY': {}},
              _layout=lambda port: ports.get(port) or {}, _deck_height=lambda port: 31.23456 + len(port), _ground_radius=lambda a: a.radius,
              psu=NS(resource_monitor=monitor and NS(resource=lambda *place: report)))
