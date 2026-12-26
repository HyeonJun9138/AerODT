"""The example day with the flight models, disturbed on the way: pilots who cannot do everything, orders to give way, landings that
are told late, stands taken away. The numbers SHAKEN gives in the environment are other days of the same kind.
"""
import os
import random

PHYSICAL = True
MINUTES = 20
SEED = int(os.environ.get('SHAKEN', 1))
EVERY_TICKS = 5
# What the pilots of a day do not know how to do, and whether anybody clears the taxiing.
CANNOT = ((), ('separation_candidates', 'separation_clear'), ('submit', 'submit_many'),
          ('separation_candidates', 'separation_clear', 'departure_traffic'))[SEED % 4]
GROUND_CONTROL = OPERATORS = SEED % 3 != 0
POLICY = {'psu': {'predictive_arrivals': SEED % 5 != 0}}
dice, undone, count, yielding = random.Random(), [], [0], {}


class Pilots:
    def __init__(self, seat):
        self.seat = seat

    def __getattr__(self, name):
        if name in CANNOT:
            raise AttributeError(name)
        return getattr(self.seat, name)

    def traffic_commands(self, traffic, policy, now):
        commands = dict(self.seat.traffic_commands(traffic, policy, now))
        for name, (until, command) in list(yielding.items()):
            if now >= until:
                del yielding[name]
            else:
                commands[name] = dict(command)
        return commands


def given(arguments):
    dice.seed(SEED)
    undone.clear(), yielding.clear()
    count[0] = 0
    arguments['pilots'] = Pilots(arguments['pilots'])
    return arguments


def later(now, seconds, undo):
    undone.append((now+seconds, undo))


def act(engine, now, note):
    count[0] += 1
    for entry in [entry for entry in undone if now >= entry[0]]:
        undone.remove(entry)
        entry[1]()
    if count[0] % EVERY_TICKS:
        return
    flying = [aircraft for aircraft in engine.aircraft.values() if aircraft.pilot_active]
    if not flying:
        return
    arriving = [aircraft for aircraft in flying if aircraft.phase in ('descent', 'hold', 'landing')] or flying
    aircraft, way, done = dice.choice(arriving), dice.randrange(10), None
    permit = aircraft.clearance
    if way < 3:
        others = [other.aircraft_id for other in flying if other is not aircraft] or ['nobody']
        action = dice.choice(('yield', 'yield', 'wait_clear', 'slow'))
        yielding[aircraft.aircraft_id] = now+dice.uniform(3., 30.), {
            'action': action, 'right_m': dice.uniform(-20., 20.), 'speed_factor': dice.uniform(0., 1.), 'traffic_id': dice.choice(others),
            'cpa_s': 5., 'miss_m': 20., 'observed_s': now, 'reason': 'x'}
        done = action
    elif way == 3 and permit is not None:
        permit.cleared_s = dice.choice((0., now-60., now+40., now+300.))
        done = 'cleared'
    elif way == 4 and permit is not None:
        state = permit.state
        permit.state = dice.choice(('refused', 'holding', 'granted'))
        later(now, 15., lambda: setattr(permit, 'state', state))
        done = permit.state
    elif way == 5 and permit is not None and permit.stand is not None and not GROUND_CONTROL:
        permit.stand = None
        done = 'no stand'
    elif way == 6 and permit is not None:
        permit.approach_started_s = dice.choice((None, now-100., now))
        done = 'started'
    elif way == 7 and aircraft.telemetry.get('guidance'):
        aircraft.telemetry['guidance'] = dict(aircraft.telemetry['guidance'], landing_yaw_mutable=False,
                                              reason=dice.choice(('vertical_landing', 'x')))
        done = 'locked'
    elif way == 8 and permit is not None and permit.landing_staging is None:
        permit.landing_staging = True
        later(now, 10., lambda: setattr(permit, 'landing_staging', None))
        done = 'staged'
    note(aircraft.aircraft_id, done)
