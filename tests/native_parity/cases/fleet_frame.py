"""Rows of `states()` as finished entities: every value, the text of the live stream, and what the twin refuses.

The real rows are flown by tests/native_parity/session_day.py; here are rows a day never shows: every field away, None, a whole
number, no number at all, a deck exactly in the middle.
"""
import dataclasses
import math
import random
from types import SimpleNamespace

STRICT_NUMBERS = True  # 0 and 0.0 are different text

NUMBERS = ('latitude_deg', 'longitude_deg', 'altitude_m', 'heading_deg', 'speed_mps', 'climb_mps', 'pitch_deg', 'roll_deg',
           'tilt_deg', 'rotor_radps', 'battery_pct')
MAY_BE_NONE = ('flight_id', 'heading_deg', 'speed_mps', 'climb_mps', 'velocity_ned_mps', 'pitch_deg', 'roll_deg', 'tilt_deg',
               'rotor_radps', 'control_surface_deg', 'actuator_observation', 'skid_carrier', 'charging_connection',
               'battery_pct', 'energy', 'origin', 'destination')
MUST_BE_THERE = ('aircraft_id', 'flight_id', 'latitude_deg', 'longitude_deg', 'altitude_m', 'heading_deg', 'speed_mps', 'engine',
                 'asset_id', 'pitch_deg', 'roll_deg', 'tilt_deg', 'rotor_radps', 'phase', 'ground_waiting', 'instruction')
MAY_BE_AWAY = ('climb_mps', 'velocity_ned_mps', 'control_surface_deg', 'actuator_observation', 'skid_carrier',
               'charging_connection', 'battery_pct', 'energy', 'origin', 'destination')
KINDS = ('uam', 'aircraft', 'satellite')
PORTS = {  # name -> (place, deck)
    'VP1': ({'latitude': 37.5145, 'longitude': 127.0731}, 41.25), 'VP2': ({'latitude': 37.5299, 'longitude': 126.9648}, 20.0),
    'VP3': ({'latitude': 37, 'longitude': 127}, 0.0), 'VP4': (None, 5.5), 'VP5': ({'latitude': 37.6}, 7.5),
    'VP6': ({'latitude': 37.5, 'longitude': 127.0}, 8.0), 'VP0': ({'latitude': 37.5145, 'longitude': 127.0731}, 99.0)}
COMMAS = True


def cases(rng, count):
    for name in MUST_BE_THERE:
        yield 'fleet', [without(row(rng, 0), name)], 1766534400.25
    for name in MAY_BE_AWAY + MAY_BE_NONE:
        yield 'fleet', [without(row(rng, 0), name)], 1766534400.25
        yield 'fleet', [{**row(rng, 0), name: None}], 1766534400.25
    for name in NUMBERS:
        for value in (math.nan, math.inf, -math.inf, 0, -0.0, 7, 1e300):
            yield 'fleet', [{**row(rng, 0), name: value, 'destination': None}], 1766534400.25
    for place in ({}, dict(charger_id='C1'), dict(charging(rng), colour='green'), without(charging(rng), 'latitude_deg')):
        yield 'fleet', [{**row(rng, 0), 'charging_connection': place}], 1766534400.25
        yield 'fleet', [{**row(rng, 0), 'skid_carrier': place}], 1766534400.25
    while True:
        pick = rng.random()
        if pick < .1:
            yield 'ports', row(rng, 0), rng.uniform(1.7e9, 1.8e9)
        elif pick < .2:
            yield 'motion', number(rng, 90), number(rng, 180), rng.choice((None, number(rng, 360))), \
                rng.choice((None, 0, number(rng, 70))), rng.choice((None, 0, number(rng, 12)))
        else:
            fleet = [row(rng, index) for index in range(rng.randrange(0, 9))]
            if fleet and rng.random() < .1:
                fleet.append(dict(rng.choice(fleet)))  # two of one name
            if fleet and rng.random() < .1:
                rng.choice(fleet)[rng.choice(NUMBERS)] = rng.choice((math.nan, math.inf))
                for one in fleet:  # with a place that is no number the nearer of two decks is anybody's guess
                    one['destination'] = None
            yield 'fleet', fleet, rng.choice((1766534400., 1766534400.123456, rng.uniform(1.7e9, 1.8e9)))


def without(value, name):
    return {key: item for key, item in value.items() if key != name}


def number(rng, limit):
    pick = rng.random()
    if pick < .1:
        return rng.randrange(-int(limit), int(limit)+1)
    if pick < .15:
        return rng.choice((0., -0., 0))
    return rng.uniform(-limit, limit)


def row(rng, index):
    def maybe(value, chance=.3):
        return None if rng.random() < chance else value

    value = dict(
        aircraft_id=rng.choice((f'KP2A-{index:03d}', f'기체 {index}', f'"{index}"')),
        flight_id=rng.choice((None, '', f'F-{index}', '잠실 1편', 'a\\b\n')),
        latitude_deg=37+rng.random(), longitude_deg=126.5+rng.random(), altitude_m=number(rng, 700),
        heading_deg=maybe(number(rng, 360), .1), speed_mps=maybe(abs(number(rng, 70)), .05), climb_mps=number(rng, 8),
        velocity_ned_mps=rng.choice((None, [], [1., 2.], [0., 0., 0.], (0, 0, 0), [3, 4, 0], [math.nan, 1., 2.], [math.inf, 0., 0.],
                                     *[[number(rng, 60), number(rng, 60), number(rng, 8)] for _ in range(6)])),
        pitch_deg=maybe(number(rng, 20)), roll_deg=maybe(number(rng, 40)), tilt_deg=maybe(number(rng, 90)),
        rotor_radps=maybe(number(rng, 200)), control_surface_deg=maybe([number(rng, 25) for _ in range(4)]),
        actuator_observation=maybe(actuators(rng), .7), phase=rng.choice(('cruise', 'taxi_out', 'landing', '')),
        engine=rng.choice(('native-fastphysics-simpleflight', 'kinematic-ground', '')), asset_id=rng.choice(('kp2a', 'joby_s4', '')),
        ground_waiting=rng.random() < .3, instruction=rng.choice(({}, {'action': None}, {'action': 'taxi'}, {'action': '대기', 'x': 1})),
        battery_pct=maybe(number(rng, 100)),
        energy=rng.choice((None, {}, {'charge_state': 'charging', 'power_kw': 12.5}, {'charge_state': None, 'power_kw': None})),
        skid_carrier=maybe(dict(equipment='skid', phase='lift', north_m=number(rng, 5), east_m=number(rng, 5), heading_deg=number(rng, 360),
                                reverse=rng.random() < .5, lift_m=.1, grip=1, travel_m=number(rng, 50)), .7),
        charging_connection=maybe(charging(rng), .7),
        origin=rng.choice((None, *PORTS)), destination=rng.choice((None, *PORTS)),
        airborne=rng.random() < .5, holding=False, hold_seconds=rng.choice((0, 12.5)))
    if rng.random() < .2:
        value = without(value, rng.choice(MAY_BE_AWAY))
    if rng.random() < .05:  # the middle of two decks: the name decides
        value.update(latitude_deg=37.5145, longitude_deg=127.0731, origin='VP1', destination='VP0')
    return value


def charging(rng):
    value = dict(charger_id='C1', vertiport_id='VP1', longitude_deg=127.1, latitude_deg=37, altitude_m=number(rng, 50),
                 port_right_m=1.2, port_height_m=2)
    if rng.random() < .5:
        value.update(state=rng.choice(('charging', 'connected')), port_forward_m=number(rng, 3))
    return value


def actuators(rng):
    value = dict(schema_version=1, package_id='kp2a', package_version='1.0', airframe='tilt', physics_time_s=number(rng, 1000),
                 rotors={f'r{i}': dict(thrust_n=number(rng, 4000), speed_radps=number(rng, 200), tilt_actual_rad=number(rng, 1.6))
                         for i in range(rng.randrange(3))},
                 tilts={'t0': dict(rotor_id='r0', command=number(rng, 1), actual_rad=number(rng, 1.6))} if rng.random() < .5 else {},
                 surfaces={'left': dict(actual_rad=number(rng, .4))})
    if rng.random() < .5:
        value.update(controller_id='auto', mass_kg=2192.76, commanded_speed_mps=None)
    return value


def session_of(rows):
    from solutions.aam.integrated_operations.mission.scenario_session import ScenarioSession
    session = getattr(ScenarioSession, 'bare', lambda: object.__new__(ScenarioSession))()  # the reference has no such method
    layouts = {name: {'frame': frame} if frame else {} for name, (frame, _) in PORTS.items()}
    if hasattr(ScenarioSession, 'bare'):
        from engine.simulation.scenario_engine import ScenarioEngine
        session.engine = ScenarioEngine.bare(time_s=100.0, _vertiports={name: {'layout': layout} for name, layout in layouts.items()},
                                             _deck_heights={name: height for name, (_, height) in PORTS.items()})
    else:
        session.engine = SimpleNamespace(time_s=100.0, states=lambda: rows, _layout=layouts.get, _deck_height=lambda name: PORTS[name][1])
    return session


def members(entity):
    value = dataclasses.asdict(entity)
    if value['control_surface_deg'] is not None:
        value['control_surface_deg'] = tuple(value['control_surface_deg'])  # was the list of the row itself
    return value


def answer(call):
    """What it gives, or the kind of error: a row with one thing wrong; the words of Python about its own calls are not kept."""
    try:
        return call()
    except (KeyError, TypeError, ValueError) as error:
        return type(error).__name__


def refused(call):
    try:
        return call().state_time
    except ValueError as error:
        return str(error)


def run(case):
    from communication.web.live_presence import scoped_snapshot
    from communication.web.wire_snapshot import encode_snapshot
    from data.simulation.risk_history import RiskHistory
    from engine.contracts.live import Snapshot
    from engine.live_twin.twin_state_update import prepare
    from engine.runtime.real_time_twin.world import TwinWorld
    kind, *given = case
    if kind == 'motion':
        # Whatever way it is going, and however little of that is known: seen in the entity of such an aircraft.
        latitude, longitude, heading, speed, climb = given
        moving = {**row(random.Random(5), 0), 'latitude_deg': latitude, 'longitude_deg': longitude, 'altitude_m': speed or 0.,
                  'heading_deg': heading, 'speed_mps': speed, 'climb_mps': climb, 'velocity_ned_mps': None, 'origin': None,
                  'destination': None}
        return answer(lambda: members(session_of([])._entity(moving, 1766534400.25)))
    if kind == 'ports':
        session = session_of([])
        return [answer(lambda: members(session._entity({**given[0], 'origin': one, 'destination': other}, given[1])))
                for one in PORTS for other in PORTS]
    rows, moment = given
    session = session_of(rows)
    single = [answer(lambda: members(session._entity(one, moment))) for one in rows]
    entities = answer(lambda: session._entities_from(rows, moment))
    if isinstance(entities, str):
        return single, entities
    snapshot = Snapshot(1, 3, moment, entities, (), 2)
    texts = [refused_text(lambda: encode_snapshot(shown, {}, compact_kinds=compact))
             for shown in (snapshot, scoped_snapshot(snapshot, 'uam'), scoped_snapshot(snapshot, 'satellite'))
             for compact in ((), ('uam',), ('satellite',))]
    world, past = TwinWorld(), RiskHistory(clock=lambda: 5.)
    past.observe(snapshot)
    return (single, [members(one) for one in entities], texts, [past.window(one.entity_id, moment) for one in entities],
            refused(lambda: Snapshot(1, 0, len(prepare(entities)), (), ())), refused(lambda: world.rebase(entities, moment, ())),
            len(world.snapshot().entities), entities == tuple(entities), [one.name for one in entities[1:4]], bool(entities))


def refused_text(call):
    try:
        return call()
    except ValueError as error:
        return 'refused', str(error)
