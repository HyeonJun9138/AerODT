"""engine/simulation/control/simple_flight/vdt_transition.py: the hinges of a KP-2 and its scenarios between hover and wing.

Most cases are flights: a simple aircraft follows the references step by step, as the control law does, while pilot, route and
wind change. What the scenario answers decides where the aircraft goes, so one different bit would grow.
"""
import math

MODES = ('auto', 'nacelle', 'pitch', 'attitude', 'climb', 'path', 'staged', 'short_stop')
SPEEDS = {'kp2a_v04': (13., 32., 41.), 'kp2c_v21': (6., 13., 17.5)}


def cases(rng, count):
    yield from edges()
    for _ in range(100):
        yield anywhere(rng)
        yield weighed(rng)
    yield from there_and_back()
    while True:
        yield rng.choice((share, hinges, hinges, flight, flight, flight, anywhere, weighed))(rng)


def run(case):
    from engine.simulation.control.simple_flight import vdt_transition as module
    kind, *arguments = case
    if kind == 'smooth_progress':
        return module.smooth_progress(*arguments)
    if kind == 'transition_options':
        return module.transition_options(*arguments)
    if kind == 'hinges':
        return move_hinges(module, *arguments)
    if kind == 'select':
        transition = module.Kp2Transition(tuning_of('kp2a_v04', {}))
        return [attempt(transition.select, *choice) or transition.snapshot() for choice in arguments[0]]
    if kind == 'deceleration':
        return decelerations(module, *arguments)
    if kind == 'fresh':
        tuning = tuning_of(*arguments)
        transition = module.Kp2Transition(tuning)
        assert transition.tuning is tuning
        return members(transition), transition.snapshot(), transition.handover_attitude(.1, .2)
    return fly(module, **arguments[0])


def attempt(function, *arguments):
    try:
        function(*arguments)
    except (ValueError, TypeError) as error:
        return type(error).__name__, str(error)


def tuning_of(identifier, changes):
    from models.vdt_kp2 import PROFILES
    tuning = {**PROFILES[identifier]['transition_tuning'], **changes}
    return {key: value for key, value in tuning.items() if value is not None}


def move_hinges(module, acceleration, ticks, plans, jitter):
    pair = module.NacellePair(acceleration, ticks)
    # Copies: the old module changed its two lists in place, and everybody reads them anew for each tick of the plant.
    angles, answers = (0., 0.), [(pair.acceleration, list(pair.angles), list(pair.rates), pair.target)]
    for at, (target, rate, duration, measured) in enumerate(plans):
        if measured is None:
            measured = tuple(angle + error for angle, error in zip(angles, jitter[at % len(jitter)]))
        angles = pair.plan(measured, target, rate, duration)
        answers.append((angles, pair.target, list(pair.angles), list(pair.rates)))
    return answers


def decelerations(module, identifier, changes):
    transition = module.Kp2Transition(tuning_of(identifier, changes))
    answers = [transition.deceleration]
    for handling in ('cinema', 'normal', 'sport'):
        transition.handling = handling
        answers += [transition.response_factor, [transition.deceleration_for(mode) for mode in (*MODES, None, 'other')]]
    return answers


def members(transition):
    """What the law, the flight and the screens read."""
    names = ['mode', 'cruise', 'direction', 'handover_left_s', 'handling', 'height_bounds', 'route_height',
             'follow_route_height', 'forward_rate_limit_deg_s', 'pilot_vertical', 'pilot_lateral', 'pilot_forward',
             'height_goal', 'selected', 'response_factor', 'deceleration']
    if transition.mode is not None:
        names += ['intermediate', 'stage_speed', 'vertical_overridden']
    return [dict(value) if isinstance(value, dict) else value for value in (getattr(transition, name) for name in names)]


def limited(value, low, high):
    return max(low, min(value, high))


def fly(module, aircraft, changes, start, events, dt, seconds, states=None, speeds=None):
    """The law's own order of calls, on an aircraft that is only as good as this needs."""
    transition = module.Kp2Transition(tuning_of(aircraft, changes))
    pair = module.NacellePair(80. if aircraft == 'kp2c_v21' else 40., 5)
    speeds = speeds or SPEEDS[aircraft]
    at = dict(north=0., east=0., height=30., vn=0., ve=0., vz=0., roll=0., pitch=0., yaw=.3, yaw_rate=0., tilt=0., wind=0.,
              grounded=False, cruise=False, manual=None, climb=0., turn=0., rotor_pitch=0., yaw_command=0., forward=None,
              wanted=None)  # the attitude the law would fly, if not its usual one
    at.update(start)
    tilts, answers, waiting = (at['tilt'], at['tilt']), [], sorted(events, key=lambda event: event[0])
    for step in range(int(seconds/dt)):
        while waiting and waiting[0][0] <= step*dt:
            _, name, value = waiting.pop(0)
            if name == 'select':
                answers.append(attempt(transition.select, *value))
            elif name in at:
                at[name] = value
            else:
                setattr(transition, name, value)
        if states:
            at.update(states[step % len(states)])
            tilts = at['tilt'], at['tilt']
        ground = math.hypot(at['vn'], at['ve'])
        along = at['vn']*math.cos(at['yaw']) + at['ve']*math.sin(at['yaw'])
        state = dict(grounded=at['grounded'], angles=(at['roll'], at['pitch'], at['yaw']), rates=(0., 0., at['yaw_rate']),
                     velocity=(at['vn'], at['ve'], at['vz']), position=(at['north'], at['east']), height=at['height'],
                     tilt_deg=sum(tilts)*.5, forward=along + at['wind'] if at['forward'] is None else at['forward'])
        transition.update(state, at['cruise'], at['manual'], speeds, dt)
        flying = transition.mode is not None
        climb = at['climb']
        if flying:
            climb = transition.vertical_goal(state, climb)
            if transition.vertical_overridden or transition.mode not in ('climb', 'path'):
                transition.height_goal = transition.route_height if transition.route_height is not None else at['height']
        fraction = limited((state['forward'] - speeds[0]) / (speeds[1] - speeds[0]), 0., 1.)
        target = 90.*fraction if at['cruise'] else min(90.*fraction, tilts[0])
        if flying:
            target = transition.tilt_target(state, target, fraction)
        tilts = pair.plan(tilts, (target + at['turn'], target - at['turn']), 12.*transition.response_factor, dt)
        braking = transition.deceleration
        pitch, bank = at['wanted'] or (-.02 if at['cruise'] else .05, at['turn']*.1)
        if flying:
            pitch, bank = transition.shape_attitude(pitch, bank, at['rotor_pitch'], state, climb, abs(at['turn']) > .05, dt)
        if flying or transition.handover_left_s:
            pitch, bank = transition.handover_attitude(pitch, bank)
        answers.append((tilts, climb, target, pitch, bank, braking, transition.snapshot()))
        if step % 25 == 0:
            answers.append(members(transition))
        wanted = speeds[2] if at['cruise'] else 0.
        if flying and transition.intermediate:
            wanted = transition.stage_speed
        push = limited(wanted - along, -braking, .5 + sum(tilts)*.03)
        speed = along + push*dt
        at['vn'], at['ve'] = speed*math.cos(at['yaw']), speed*math.sin(at['yaw'])
        at['vz'] += limited(climb - at['vz'], -2*dt, 2*dt)
        at['north'] += at['vn']*dt
        at['east'] += at['ve']*dt
        at['height'] += at['vz']*dt
        at['pitch'] += 3.*dt*(pitch - at['pitch'])
        at['roll'] += 3.*dt*(bank - at['roll'])
        at['yaw'] += at['yaw_command']*dt
        at['yaw_rate'] = at['yaw_command']
    return answers


def edges():
    for value in (0, 1, -0., .5, 2, -3., 1e-300, 1. - 1e-16, math.nan, math.inf, -math.inf):
        yield 'smooth_progress', value
    for direction in ('forward', 'reverse', 'sideways', ''):
        yield 'transition_options', direction
    yield 'select', [(direction, mode) for direction in ('forward', 'reverse') for mode in MODES]
    yield 'select', [('up', 'auto'), ('forward', 'other'), ('forward', None), (None, 'auto'), (3, 'auto'), ([], 'auto'),
                     ('forward', {}), ('reverse', 'short_stop'), ('forward', 'short_stop')]
    for aircraft in SPEEDS:
        yield 'deceleration', aircraft, {}
        yield 'fresh', aircraft, {}
    yield 'fly', dict(aircraft='kp2a_v04', changes={'attitude_handover_s': None}, start={}, dt=.04, seconds=1.,
                      events=[(0., 'cruise', True)])
    for ticks, acceleration in ((0, 80.), (-1, 80.), (5, 0.), (5, -1.), (5, math.nan), (5, math.inf), (1, 1e-3)):
        yield 'hinges', acceleration, ticks, [((90., 90.), 12., .04, None)], [(0., 0.)]
    for ticks in (1, 2, 5, 20):
        for target in ((90., 90.), (90., 0.), (0., -5.), (1e-13, 5e-13), (45., 200.)):
            yield 'hinges', 80., ticks, [(target, 40., .04, None)]*40 + [((0., 90.), 40., .04, None)]*40, [(0., 0.)]
    yield 'hinges', 80., 4, [((90., 90.), 40., 0., None)], [(0., 0.)]  # no time at all
    yield 'hinges', 80., 4, [((0., 0.), 40., 0., None)], [(0., 0.)]  # nothing to do either
    yield 'hinges', 80., 4, [((-0., 0.), 40., .04, (0., -0.))]*2, [(0., 0.)]
    for bad in (math.nan, math.inf):
        yield 'hinges', 80., 4, [((90., bad), 40., .04, None)], [(0., 0.)]
        yield 'hinges', 80., 4, [((90., 90.), bad, .04, None)]*3, [(0., 0.)]
        yield 'hinges', 80., 4, [((90., 90.), 40., .04, (3., bad))], [(0., 0.)]
    # So close that a hinge at rest counts as there, and just not.
    for target in ((.3, 1e-12), (1.0005e-12, 9.99e-13)):
        yield 'hinges', 40., 1, [(target, 40., .05, None)], [(0., 0.)]
    # The number of ticks to the target is whole: there the last bit decides, for hinges that rest and that move (found by search).
    for acceleration, ticks, away, duration in (
            (64., 1, 4.000000000000001, .25), (64., 1, .16, .05), (40., 1, .09999999999999999, .05),
            (80., 4, 1.8750000000000002, .25), (64., 4, .038400000000000004, .04)):
        yield 'hinges', acceleration, ticks, [((away, away), 40., duration, None), ((90., 90.), 12., duration, None),
                                              ((away, away), 500., duration, (0., 0.))], [(0., 0.)]
    yield from at_the_limits()


def near(limit):
    """A limit, its two neighbours and a value half a thousandth beyond."""
    return limit, math.nextafter(limit, math.inf), math.nextafter(limit, -math.inf), limit*1.0005


def at_the_limits():
    """The first steps of a scenario at each of its limits, where an aircraft that flies never is exactly."""
    tuning = dict(staged_fraction=.5, staged_forward_tilt_deg=40., staged_return_tilt_deg=50., staged_dwell_s=3., pitch_lead_mps=8.,
                  tilt_lead_deg=5., yaw_handover_tilt_deg=10., yaw_handover_ground_mps=2., attitude_return_limit_s=3.)
    turn_deg_s = math.radians(15.)
    rest = dict(north=0., east=0., height=30., vn=0., ve=0., vz=0., roll=-.05, pitch=.1, yaw=0., tilt=0.)

    def out(mode, first, *later, dt=.04, changes={}, speeds=None, **pilot):
        states = [{**rest, **first, **state} for state in ({}, *later)]
        return 'fly', dict(aircraft='kp2a_v04', changes={**tuning, **changes}, dt=dt, seconds=dt*2.5, speeds=speeds, start={},
                           states=states, events=[(0., 'select', ('forward', mode)), *((0., *item) for item in pilot.items()),
                                                  (0., 'cruise', True)])

    def back(mode, *states, **options):
        kind, flight = out('auto', *states, **options)
        flight['events'] += [(0., 'select', ('reverse', mode)), (flight['dt']*.5, 'cruise', False)]
        return kind, {**flight, 'seconds': flight['dt']*3.5}

    for touch in near(.01):  # the pilot takes over an axis
        yield out('auto', {}, pilot_forward=touch)
        yield out('auto', {}, pilot_forward=-touch)
        yield back('climb', dict(tilt=.5, vn=5., forward=5.), dt=.7, pilot_forward=touch)
        yield back('climb', dict(tilt=.5, vn=5., forward=5.), dt=.7, pilot_forward=-touch)
    for push in near(.8):  # and goes on with the turn of the nacelles
        yield out('staged', {}, pilot_forward=push)
        yield back('staged', dict(tilt=80., forward=30.), pilot_forward=-push)
    for speed in near(2.):
        yield back('path', dict(yaw=.3, vn=speed, tilt=80., forward=30., north=40., east=10.), dict(north=0., east=0.))
        yield out('nacelle', dict(vn=speed, forward=20.))
    for vn, ve in ((3., 2.8), (4.4, 6.8), (5.1, .3), (5.8, 7.3), (6.5, .3)):  # whose length another formula rounds the other way
        yield back('path', dict(vn=vn, ve=ve, tilt=80., forward=30., north=37.1, east=12.3, height=0.), dict(north=0., east=0.),
                   height_bounds=(-99., 99.))
    for tilt in near(3.):
        yield out('pitch', dict(tilt=tilt))
        yield out('nacelle', dict(tilt=tilt, vn=1., forward=20.), changes=dict(yaw_handover_tilt_deg=None))
    for tilt in near(75.):
        yield back('pitch', dict(tilt=tilt, forward=40.))
    for tilt in near(10.):
        yield out('nacelle', dict(tilt=tilt, forward=20.))
    yield out('nacelle', dict(vn=2., forward=20.), changes=dict(pitch_lead_mps=20.))
    yield out('nacelle', dict(vn=2., forward=20.), changes=dict(pitch_lead_mps=0.))  # nothing to divide by
    # Whether a staged scenario starts between its two modes: 22.5 m/s, 40 deg on the way out, 50 deg on the way back.
    for tilt, tilt_back in zip(near(48.), near(42.)):
        yield out('staged', dict(tilt=tilt))
        yield back('staged', dict(tilt=tilt_back, forward=30.))
    for speed in near(23.5):
        yield out('staged', dict(forward=speed))
        yield back('staged', dict(tilt=80., forward=speed))
    slow = dict(staged_fraction=-13/19, staged_forward_tilt_deg=.5, staged_return_tilt_deg=9.)  # 0 m/s
    for one in near(1.):
        yield out('staged', dict(tilt=one + 7.5, forward=.5), changes=slow)
        yield out('staged', dict(tilt=.5, forward=one), changes=slow)
        yield back('staged', dict(tilt=one, forward=2.), changes=slow)
        yield back('staged', dict(tilt=5., forward=one), changes=slow)
    for rate in near(turn_deg_s):
        for way in (1., -1.):
            yield out('nacelle', dict(vn=5., forward=20., yaw_rate=rate*way))
    for speed in near(8.):
        yield out('pitch', dict(vn=5., forward=speed))
    for speed in near(.45*8.):
        yield out('pitch', dict(vn=speed, forward=10.))
    yield out('pitch', dict(vn=1., forward=20.))  # a headwind: fast enough to tilt, but hardly moving
    for speed in near(1.05*32.):
        yield back('pitch', dict(tilt=80., forward=speed))
    # Steady there: within 12 % of 25 m/s, within 1.2 m/s of a slow one, within 8 deg, climbing by less than 0.8 m/s.
    there = dict(tilt=40., forward=25.)
    for off in (3., math.nextafter(28., 0) - 25., 3.0015):
        for way in (1., -1.):
            yield out('staged', there, dict(forward=25. + off*way), changes=dict(staged_fraction=12/19))
    for speed in near(1.2):
        yield out('staged', dict(tilt=.5, forward=0.), dict(forward=speed), changes=slow)
    for off in (8., math.nextafter(48., 0) - 40., 8.004):
        for way in (1., -1.):
            yield out('staged', there, dict(tilt=40. + off*way), changes=dict(staged_fraction=12/19))
    for climb in near(.8):
        for way in (1., -1.):
            yield out('staged', there, dict(vz=climb*way), changes=dict(staged_fraction=12/19))
    # Times: one step as long as the limit.
    for dt in near(16.):
        yield out('nacelle', dict(vn=5., forward=20., yaw_rate=1.), dt=dt)
    for dt in near(12.):
        yield out('pitch', dict(forward=0.), dt=dt)
    for dt in near(1.6):
        yield back('pitch', dict(tilt=80., forward=40.), dt=dt)
    for tilt in (83.137, 88.91):
        yield 'fly', {**back('pitch', dict(tilt=tilt, forward=40.), dt=.013)[1], 'seconds': 1.7}
    for dt in (3.7, 4.3, 4.9, 5.7, 6.3):
        yield back('attitude', dict(tilt=60., vn=25., forward=25.), dt=dt)
    for dt in near(3.):
        yield out('staged', there, dt=dt, changes=dict(staged_fraction=12/19))
    for dt in near(50.):
        yield out('staged', dict(tilt=40., forward=20., vz=5.), dt=dt)
    for dt in near(1.8):
        yield out('nacelle', dict(forward=20.), dt=dt)
        yield back('nacelle', dict(tilt=60., forward=20.), dt=dt)
    for dt in near(.6):
        yield back('climb', dict(tilt=.5, vn=.3, forward=.3), dt=dt)
        yield out('climb', dict(tilt=90., forward=40.), dt=dt)
    for dt in (.0005, 4., 6.):
        yield out('staged', there, dt=dt, changes=dict(staged_fraction=12/19))
        yield back('attitude', dict(tilt=60., vn=25., forward=25.), dt=dt)
        yield out('attitude', dict(vn=1., forward=20.), dt=dt)
    # Arrived: 1 deg, 0.65 m/s, 0.9 m/s of climb, 67 % of the wing's speed on the way back; 88 deg and that speed on the way out.
    for tilt in near(1.):
        yield back('climb', dict(tilt=tilt, vn=.3, forward=.3), dt=.7)
    for speed in near(.65):
        yield back('climb', dict(tilt=.5, vn=speed, forward=.3), dt=.7)
    for climb in near(.9):
        for way in (1., -1.):
            yield back('climb', dict(tilt=.5, vn=.3, forward=.3, vz=climb*way), dt=.7)
    for speed in near(32.*.67):
        yield back('climb', dict(tilt=.5, vn=5., forward=speed), dt=.7, pilot_forward=.5)
    for axis in ('pilot_lateral', 'pilot_vertical'):
        yield back('climb', dict(tilt=.5, vn=5., forward=5., vz=.5), dt=.7, **{axis: True})
        yield back('climb', dict(tilt=.5, vn=.3, forward=.3, vz=5.), dt=.7, **{axis: True})
    yield back('climb', dict(tilt=.5, vn=.3, forward=.3), dict(tilt=5.), dt=.5995)  # not yet when it begins, then for almost 0.6 s
    for tilt in near(88.):
        yield out('climb', dict(tilt=tilt, forward=40.), dt=.7)
    for speed in near(.88*41.):
        yield out('climb', dict(tilt=90., forward=speed), dt=.7)
    for speed in near(32.):
        yield out('climb', dict(tilt=90., forward=speed), dt=.7, speeds=(13., 32., 33.))
    # Pitch and bank to be kept, more than 3 and 2 deg to either side.
    for mode in ('nacelle', 'attitude', 'climb', 'pitch'):
        for roll, pitch in ((-.05, -.1), (.05, .1), (.01, .02)):
            yield out(mode, dict(roll=roll, pitch=pitch, tilt=20., vn=9., forward=20.))
            yield back(mode, dict(roll=roll, pitch=pitch, tilt=60., vn=25., forward=25.))
    # Hardly faster than the wing needs, and an aircraft that is slow altogether.
    yield back('climb', dict(tilt=40., vn=15., forward=18.8), dict(forward=19.))
    yield back('climb', dict(tilt=40., vn=1., forward=3.5), speeds=(1., 3., 4.))


def there_and_back():
    """Every scenario as a flight without anything unusual."""
    for aircraft, (start, full, cruise) in SPEEDS.items():
        for forward in MODES[:-1]:
            yield 'fly', dict(aircraft=aircraft, changes={}, start={}, dt=.04, seconds=45., events=[
                (0., 'select', ('forward', forward)), (.2, 'cruise', True)])
        for reverse in MODES:
            yield 'fly', dict(aircraft=aircraft, changes={}, dt=.04, seconds=50., start=dict(
                vn=cruise*math.cos(.3), ve=cruise*math.sin(.3), tilt=90., pitch=.04, roll=-.03, cruise=True), events=[
                (0., 'select', ('reverse', reverse)), (2., 'cruise', False)])


def share(rng):
    return 'smooth_progress', rng.choice((rng.uniform(0, 1), rng.gauss(0, 2)))


def hinges(rng):
    plans, target, rate = [], (0., 0.), 12.
    for _ in range(rng.randrange(1, 60)):
        if rng.random() < .15:
            target = rng.choice(((90., 90.), (0., 0.), (rng.uniform(-5, 95), rng.uniform(-5, 95))))
        if rng.random() < .1:
            rate = rng.choice((rng.uniform(1, 60), 12.))
        measured = (rng.uniform(0, 90), rng.uniform(0, 90)) if rng.random() < .03 else None
        plans.append((target, rate, rng.choice((.04, .02, .05)), measured))
    jitter = [(rng.gauss(0, .02), rng.gauss(0, .02)) for _ in range(7)] if rng.random() < .5 else [(0., 0.)]
    return 'hinges', rng.choice((40., 80., rng.uniform(5, 200))), rng.choice((1, 2, 4, 5, 20)), plans, jitter


def changed_tuning(rng):
    if rng.random() < .5:
        return {}
    changes = dict(rng.sample([
        ('yaw_handover_tilt_deg', rng.choice((0, 0., None, rng.uniform(1, 40)))),
        ('yaw_handover_ground_mps', rng.uniform(.5, 4)),
        ('attitude_return_limit_s', rng.choice((0, None, rng.uniform(.5, 9)))),
        ('short_stop_pitch_slew_deg_s', rng.choice((None, 15))), ('attitude_handover_s', rng.uniform(.3, 4)),
        ('staged_dwell_s', rng.uniform(.5, 6)), ('staged_fraction', rng.uniform(.1, .9)),
        ('staged_return_tilt_deg', rng.uniform(5, 85)), ('staged_forward_tilt_deg', rng.uniform(5, 85)),
        ('path_slope', rng.uniform(.01, .3)), ('climb_height_m', rng.uniform(0, 30)), ('tilt_lead_deg', rng.uniform(0, 20)),
        ('pitch_lead_mps', rng.uniform(1, 12))], rng.randrange(1, 6)))
    if changes.get('yaw_handover_tilt_deg') is not None:  # the two belong together
        changes.setdefault('yaw_handover_ground_mps', 1.65)
    return changes


def flight(rng):
    """There and back, or turned round halfway, with a pilot, a route and wind that come in between."""
    aircraft = rng.choice(tuple(SPEEDS))
    start, full, cruise = SPEEDS[aircraft]
    changes, seconds = changed_tuning(rng), rng.choice((8., 16., 30.))
    events = [(0., 'select', ('forward', rng.choice(MODES[:-1]))), (0., 'select', ('reverse', rng.choice(MODES)))]
    wing = rng.random() < .5
    begin = dict(yaw=rng.uniform(-3, 3), climb=rng.choice((0., 0., rng.gauss(0, 1.5))), height=rng.uniform(5, 200),
                 pitch=rng.gauss(0, .1), roll=rng.gauss(0, .1), wind=rng.choice((0., rng.gauss(0, 6))),
                 rotor_pitch=rng.gauss(0, .1), cruise=wing)
    if wing:
        speed = rng.uniform(.7, 1.1)*cruise
        begin.update(tilt=rng.choice((90., rng.uniform(60, 90))), vn=speed*math.cos(begin['yaw']),
                     ve=speed*math.sin(begin['yaw']))
    else:
        begin.update(tilt=rng.choice((0., 0., rng.uniform(0, 30))), vn=rng.choice((0., rng.gauss(0, 2))))
    events.append((rng.uniform(0, 1), 'cruise', not wing))
    if rng.random() < .5:
        turned = not wing
        for _ in range(rng.randrange(1, 4)):
            turned = not turned
            events.append((rng.uniform(1, seconds), 'cruise', turned))
    if rng.random() < .2:
        events.append((0., 'handling', rng.choice(('cinema', 'sport'))))
    if rng.random() < .4:
        when = rng.uniform(0, seconds)
        axis, value = rng.choice((('pilot_vertical', True), ('pilot_lateral', True), ('pilot_forward', rng.uniform(-1, 1)),
                                  ('pilot_forward', rng.choice((-1., 1.))), ('turn', rng.uniform(-3, 3)),
                                  ('yaw_command', rng.uniform(-1, 1))))
        events += [(when, axis, value), (when + rng.uniform(.1, 5), axis, type(value)(0))]
    if rng.random() < .3:
        events += [(rng.uniform(0, seconds), 'route_height', rng.choice((None, begin['height'] + rng.gauss(0, 15))))
                   for _ in range(4)]
        events.append((0., 'follow_route_height', rng.random() < .5))
    if rng.random() < .2:
        events.append((0., 'height_bounds', (begin['height'] - 3., begin['height'] + rng.uniform(1, 6))))
    if rng.random() < .15:
        events += [(rng.uniform(0, seconds), 'manual', rng.choice((None, 0, 0., 90, 90., 45.))) for _ in range(2)]
    if rng.random() < .1:
        when = rng.uniform(0, seconds)
        events += [(when, 'grounded', True), (when + .5, 'grounded', False)]
    return 'fly', dict(aircraft=aircraft, changes=changes, start=begin, events=events, dt=rng.choice((.04, .02, .05)),
                       seconds=seconds)


def anywhere(rng):
    """States that have nothing to do with each other: no aircraft flies like this, every branch is met."""
    aircraft = rng.choice(tuple(SPEEDS))
    cruise = SPEEDS[aircraft][2]
    events, turned = [], False
    for _ in range(8):
        turned = not turned
        events += [(rng.uniform(0, 3), 'select', (rng.choice(('forward', 'reverse')), rng.choice(MODES))),
                   (rng.uniform(0, 3), 'cruise', turned),
                   (rng.uniform(0, 3), *rng.choice((('pilot_vertical', rng.random() < .3), ('pilot_lateral', rng.random() < .3),
                                                    ('pilot_forward', rng.uniform(-1, 1)), ('turn', rng.choice((0., .3))),
                                                    ('route_height', rng.uniform(0, 99)), ('climb', rng.gauss(0, 1)),
                                                    ('grounded', rng.random() < .5), ('manual', rng.choice((None, 0, 90, 45.))),
                                                    ('handling', rng.choice(('cinema', 'normal', 'sport'))),
                                                    ('height_bounds', (rng.uniform(0, 40), rng.uniform(40, 90))),
                                                    ('follow_route_height', rng.random() < .5))))]
    states = [dict(tilt=rng.choice((0., 90., rng.uniform(0, 90))), roll=rng.gauss(0, .2), pitch=rng.gauss(0, .2),
                   yaw=rng.uniform(-4, 4), vn=rng.gauss(0, cruise/2), ve=rng.choice((0., rng.gauss(0, 4))), vz=rng.gauss(0, 1),
                   north=rng.gauss(0, 50), east=rng.gauss(0, 50), height=rng.uniform(0, 90), wind=rng.gauss(0, 3),
                   wanted=(rng.gauss(0, .1), rng.gauss(0, .1)))
              for _ in range(9)]
    return 'fly', dict(aircraft=aircraft, changes=changed_tuning(rng), start={}, events=events, dt=.1, seconds=4.,
                       states=states)


def weighed(rng):
    """The attitude while a scenario keeps some of its own: slewed so fast that no limit hides a last bit of the weights."""
    aircraft, out = rng.choice(tuple(SPEEDS)), rng.random() < .6
    full = SPEEDS[aircraft][1]
    mode = rng.choice(('nacelle', 'attitude', 'climb') if out else ('pitch', 'attitude', 'climb'))
    fast, slow = 1.3 if mode == 'pitch' else 1., rng.random() < .5  # the nacelles wait for a slow aircraft
    states = [dict(tilt=rng.uniform(76, 90) if mode == 'pitch' else rng.uniform(0, 8) if out and slow else rng.uniform(0, 55),
                   forward=rng.uniform(.5, 1.05)*full*fast, vn=rng.uniform(.7, 1.9) if slow else rng.uniform(2, full),
                   vz=rng.gauss(0, .3), roll=rng.gauss(0, .05), pitch=rng.gauss(0, .08), yaw=rng.uniform(-4, 4), yaw_rate=.3,
                   height=30., climb=rng.gauss(0, .3), wanted=(rng.gauss(0, .1), rng.gauss(0, .1))) for _ in range(9)]
    events = [(0., 'select', ('forward' if out else 'reverse', mode)), (0., 'cruise', True)] + [(.01, 'cruise', False)]*(not out)
    changes = dict(pitch_slew_deg_s=9000., climb_height_m=rng.uniform(0, 1), attitude_handover_s=.1)
    if out and rng.random() < .7:
        changes.update(yaw_handover_tilt_deg=10., yaw_handover_ground_mps=2.)
    dt = rng.uniform(.1, .3) if mode == 'pitch' else rng.uniform(.2, 1.4)
    return 'fly', dict(aircraft=aircraft, changes=changes, start={}, events=events, dt=dt, seconds=dt*9.5, states=states)
