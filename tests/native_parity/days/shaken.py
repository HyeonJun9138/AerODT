"""The example day without flight models, disturbed every second: what no day reaches by itself.

Aircraft stand turned before they taxi, lose their stand, wait for merging traffic, stop, hurry or fail for a
while; landings are suddenly far apart and places close. The numbers SHAKEN gives in the environment are other days of the same kind,
every second one over buildings.
"""
import os
import random

MINUTES = 30
SEED = int(os.environ.get('SHAKEN', 1))
EVERY_TICKS = 5


class Buildings:
    """Here and there a roof."""
    require_coverage = False

    def top_agl(self, latitude, longitude, radius):
        cell = round(latitude*2000.)*31+round(longitude*2000.)*17
        return 0. if cell % 11 else float(cell % 70)


def given(arguments):
    dice.seed(SEED)
    undone.clear()
    count[0] = 0
    if SEED % 2 == 0:
        arguments['obstacles'] = Buildings()
    return arguments


dice, undone, count = random.Random(), [], [0]


def later(now, seconds, undo):
    undone.append((now+seconds, undo))


def on_the_ground(engine, aircraft, now):
    ground, way = aircraft.ground, dice.randrange(9)
    if way < 3 and (aircraft.phase == 'parked' or ground is None):
        aircraft.heading = dice.choice((None, 0., dice.uniform(0., 360.), dice.uniform(0., 360.)))
        return 'turned'
    if ground is None or aircraft.phase not in ('gate_out', 'gate_in'):
        return None
    if way == 3 and aircraft.phase == 'gate_out':
        aircraft.instruction = {'action': 'departure_wait', 'reason': 'x', 'merge_traffic': ['A1'], 'updated_s': now}
        return 'merges'
    if way == 4 and aircraft.clearance is not None and aircraft.phase == 'gate_in':
        permit, state, stand = aircraft.clearance, aircraft.clearance.state, aircraft.clearance.stand
        permit.state, permit.stand, aircraft.speed_mps = 'refused', None, 0.
        later(now, 6., lambda: (setattr(permit, 'state', state), setattr(permit, 'stand', stand)))
        return 'no stand'
    if way == 5:
        ground['ready_s'] += dice.uniform(0., 4.)
        return 'hurries'
    # Begun again on its stand it has a way of one point and no profile (`ground_motion` None): there the old program
    # stops with an AttributeError in _gate_path_blockers and the new one goes on. No taxi begins there by itself.
    if way == 6 and aircraft.phase == 'gate_in' and ground['length_m']-ground['distance_m'] > 5.:
        engine.ground_control.release(aircraft.aircraft_id)
        aircraft.ground = None
        return 'begins again'
    if way == 7 and ground.get('carrier'):
        carrier = ground['carrier']
        carrier.elapsed = max(0., carrier.elapsed+dice.uniform(-2., 2.))
        return 'robot jumps'
    aircraft.speed_mps = 0.
    return 'stops'


def in_the_air(engine, aircraft, now):
    way = dice.randrange(7)
    if way == 0:
        aircraft.elapsed += dice.uniform(0., 30.)
        return 'ahead'
    if way == 1:
        aircraft.instruction = dice.choice(({}, {'action': 'yield', 'traffic_id': 'A1'}, {'action': 'wait_clear', 'reason': 'x'}))
        return 'told'
    if way == 2 and aircraft.clearance is not None:
        aircraft.clearance.cleared_s = dice.choice((0., now-60., now+40., now+200., now+600.))
        return 'cleared'
    if way == 3 and aircraft.clearance is not None:
        permit, state = aircraft.clearance, aircraft.clearance.state
        permit.state = dice.choice(('refused', 'holding', 'granted'))
        later(now, 40., lambda: setattr(permit, 'state', state))
        return permit.state
    if way == 4:
        aircraft.latitude += dice.uniform(-300., 300.)/111320.
        aircraft.altitude += dice.uniform(-20., 20.)
        return 'moved'
    return None


def act(engine, now, note):
    count[0] += 1
    for entry in [entry for entry in undone if now >= entry[0]]:
        undone.remove(entry)
        entry[1]()
    if count[0] % EVERY_TICKS:
        return
    fleet = [aircraft for aircraft in engine.aircraft.values() if not aircraft.external]
    busy = [aircraft for aircraft in fleet if aircraft.phase != 'parked'] or fleet
    aircraft = dice.choice(busy if dice.random() < .8 else fleet)
    if aircraft.phase in ('parked', 'gate_out', 'gate_in', 'charge'):
        done = on_the_ground(engine, aircraft, now)
    else:
        done = in_the_air(engine, aircraft, now)
    chance = dice.random()
    if chance < .02:
        aircraft.failed = True
        later(now, 20., lambda: setattr(aircraft, 'failed', False))
        done = 'fails'
    elif chance < .05:
        engine.psu.tuning.landing_separation_s = dice.choice((90., 90., 240., 420.))
    elif chance < .08:
        engine.psu.tuning.minimum_hold_s = dice.choice((5., 20., 60.))
    elif chance < .13 and engine.vertiport_operators:
        port, kind = dice.choice(list(engine._vertiports)), dice.choice(('stand', 'fato'))
        names = engine.vertiport_operators.resource_ids(port, kind)
        if len(names) > 1:
            name = dice.choice(names)
            engine.vertiport_operators.set_operational_state(port, kind, name, 'closed', now_s=now)
            later(now, 60., lambda: engine.vertiport_operators.set_operational_state(port, kind, name, 'available', now_s=engine.time_s))
    note(aircraft.aircraft_id, done)
