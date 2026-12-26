"""solutions/aam/integrated_operations/mission/manual_hold.py: keep this height, keep this spot."""
import copy
import math

STRICT_NUMBERS = True  # the command a hold gives goes into the log of the flight, its height to the page

MODES = ('multirotor', 'transition', 'fixed_wing')
LATITUDE_M = 111194.92664455874
NEUTRAL = {'throttle': .5, 'roll': 0, 'pitch': 0, 'yaw': 0, 'flight_mode': 'multirotor'}
HERE = {'position': {'latitude': 37.5, 'longitude': 127., 'altitude_m': 200.}, 'airborne': True, 'mode': 'multirotor',
        'tilt_deg': 0., 'heading_deg': 0., 'speed_mps': 0., 'velocity_ned_mps': [0., 0., 0.]}
WING = {'mode': 'fixed_wing', 'tilt_deg': 90., 'speed_mps': 60.}


def cases(rng, count):
    """Each case is the life of one hold: the calls it gets, one after the other."""
    yield from refused()
    yield from released()
    yield from limits()
    while True:
        yield flight(rng)


def moved(north_m=0., east_m=0., up_m=0., **changes):
    at = HERE['position']
    return {**HERE, 'position': {'latitude': at['latitude']+north_m/LATITUDE_M, 'longitude': at['longitude']+east_m/88000.,
                                 'altitude_m': at['altitude_m']+up_m}, **changes}


def refused():
    """`engage` says no, in its order, and the state stays what it was; also while another hold is on."""
    for mode in ('altitude', 'position', 'off', '', 'ALTITUDE', None, 1, ['altitude']):
        for sample in (None, {}, HERE, {**HERE, 'airborne': False}, {**HERE, **WING}, {'airborne': True}):
            for command in (NEUTRAL, {}, {**NEUTRAL, 'yaw': .2}):
                for locked in (False, True):
                    yield [('engage', mode, sample, command, {'ground_locked': locked})]
                yield [('engage', 'altitude', HERE, NEUTRAL, {}), ('engage', mode, sample, command, {}), ('update', HERE, NEUTRAL, .05, {})]
    for stick in ('roll', 'pitch', 'yaw'):
        for value in (.18, -.18, math.nextafter(.18, 1), -math.nextafter(.18, 1), None, 1, -1, math.nan):
            yield [('engage', 'altitude', HERE, {**NEUTRAL, stick: value}, {})]
    yield [('engage', 'altitude', HERE, {**NEUTRAL, 'roll': math.nan, 'pitch': 1}, {})]
    yield [('engage', 'altitude', HERE, {**NEUTRAL, 'roll': 1, 'pitch': math.nan}, {})]
    for tilt in (None, 0, 14.999, 15, 15., math.nextafter(15., 16.), 90, math.nan):
        yield [('engage', 'position', {**HERE, 'tilt_deg': tilt}, NEUTRAL, {})]
    for speed in (None, 0, 8, 8., math.nextafter(8., 9.), 60, math.nan):
        yield [('engage', 'position', {**HERE, 'speed_mps': speed}, NEUTRAL, {})]
    for mode in (*MODES, 'ground', 'hover', None):
        for wanted in ('altitude', 'position'):
            yield [('engage', wanted, {**HERE, 'mode': mode}, NEUTRAL, {}), ('update', {**HERE, 'mode': mode}, NEUTRAL, .05, {})]
    for name in ('position', 'mode', 'tilt_deg', 'speed_mps', 'heading_deg', 'velocity_ned_mps', 'airborne'):
        less = {key: value for key, value in HERE.items() if key != name}
        for wanted in ('altitude', 'position'):
            yield [('engage', wanted, less, NEUTRAL, {}), ('update', HERE, NEUTRAL, .05, {})]
    for name in ('latitude', 'longitude', 'altitude_m'):
        less = {key: value for key, value in HERE['position'].items() if key != name}
        yield [('engage', 'position', {**HERE, 'position': less}, NEUTRAL, {}), ('update', HERE, NEUTRAL, .05, {})]
    yield [('engage', 'altitude', [HERE], NEUTRAL, {})]


def released():
    """What makes a hold let go, for each kind of hold and way of flying."""
    for wanted in ('altitude', 'position'):
        for wing in ({}, WING):
            begin = {**HERE, **(wing if wanted == 'altitude' else {})}
            for change in ({}, {'airborne': False}, {'airborne': None}, WING, {'mode': 'transition', 'tilt_deg': 40.}, {'mode': None}):
                for stick in ({}, {'roll': .5}, {'pitch': -.5}, {'yaw': 1}, {'roll': .18}, {'pitch': -.18}, {'roll': None}, {'throttle': None},
                              {'throttle': .56}, {'throttle': .5600001}, {'throttle': .44}, {'throttle': .4399999}, {'throttle': 0},
                              {'throttle': 1}, {'throttle': math.nan}):
                    yield [('engage', wanted, begin, NEUTRAL, {}), ('update', {**begin, **change}, {**NEUTRAL, **stick}, .05, {}),
                           ('update', begin, NEUTRAL, .05, {})]
    # A sample without a place ends the flight, unless the hold has let go before it looked.
    bare = {'airborne': True, 'mode': 'multirotor'}
    for wanted in ('altitude', 'position'):
        for sample in (None, {}, bare, {**bare, 'mode': 'transition'}, {**bare, 'mode': 'fixed_wing'}, {'airborne': False}, {**bare, 'position': {}},
                       {**bare, 'position': {'latitude': None, 'longitude': None, 'altitude_m': None}}):
            for stick in (NEUTRAL, {}, {**NEUTRAL, 'roll': 1, 'pitch': 1}):
                yield [('engage', wanted, HERE, NEUTRAL, {}), ('update', sample, stick, .05, {}), ('update', HERE, NEUTRAL, .05, {})]
    yield [('update', HERE, NEUTRAL, .05, {}), ('disable', {}), ('disable', '유지 사용', {}), ('disable', {'reason': 'x'})]
    yield [('engage', 'position', HERE, NEUTRAL, {}), ('disable', '다음 비행 준비, 유지 해제', {}), ('update', HERE, NEUTRAL, .05, {})]


def limits():
    for elapsed in (None, 0, 0., False, True, 1, .5, .05, .004, .0039, 1e-9, -1., 2., math.nan, math.inf, -math.inf, 'x', ''):
        yield [('engage', 'altitude', HERE, NEUTRAL, {}), *(('update', moved(up_m=-3.), NEUTRAL, elapsed, {}) for _ in range(3))]
    # The lever against its stops: the trim stays where it is while the collective is cut off.
    for lever in (0, 0., -0., .005, .01, .02, .99, .995, 1, 1., None, 7, -7):
        for up in (-100., -5., 0., 5., 100.):
            for climb in (0., -4., 4.):
                sample = moved(up_m=up, velocity_ned_mps=[0., 0., climb])
                yield [('engage', 'altitude', HERE, {**NEUTRAL, 'throttle': lever}, {}),
                       *(('update', sample, {**NEUTRAL, 'throttle': lever}, .5, {}) for _ in range(4))]
    for velocity in (None, [], [1., 2.], [1., 2., 3., 4.], (1., 2., 3.), [1, 2, 3], [0, 0, 0], 'abc', {}, [math.nan, 0., 0.], [0., 0., math.nan],
                     [0., 0., math.inf]):
        for wanted, wing in (('altitude', {}), ('position', {}), ('altitude', WING)):
            yield [('engage', wanted, {**HERE, **wing}, NEUTRAL, {}),
                   ('update', {**moved(2., -3., 1.), **wing, 'velocity_ned_mps': velocity}, NEUTRAL, .05, {})]
    for heading in (None, 0, 0., 90, 90., 180., 270., 360., 359.99, -45., 725.):
        for north, east in ((0., 0.), (3., 0.), (-3., 0.), (0., 3.), (0., -3.), (40., -40.)):
            yield [('engage', 'position', HERE, NEUTRAL, {}), ('update', moved(north, east, heading_deg=heading), NEUTRAL, .05, {})]
    # A place without one of its numbers counts as 0 there. Only a hold a few metres from where all three are 0 shows it.
    near = {'latitude': 2/LATITUDE_M, 'longitude': -3/LATITUDE_M, 'altitude_m': 4.}
    for wanted, wing in (('altitude', {}), ('position', {}), ('altitude', WING)):
        for name in near:
            for place in ({**near, name: None}, {**near, name: 0}, {key: value for key, value in near.items() if key != name}):
                yield [('engage', wanted, {**HERE, **wing, 'position': near}, NEUTRAL, {}), ('update', {**HERE, **wing, 'position': place}, NEUTRAL, .05, {})]
    # Numbers without a point, and a command with more than the stick in it.
    whole = {**HERE, 'position': {'latitude': 37, 'longitude': 127, 'altitude_m': 200}}
    for wanted in ('altitude', 'position'):
        yield [('engage', wanted, whole, {'throttle': 1, 'more': [1, 2]}, {}), ('update', whole, {'more': [1, 2], 'throttle': 1}, 1, {}),
               ('update', whole, {'pitch': 0, 'roll': 0, 'throttle': 1, 'yaw': .5, 'flight_mode': 'multirotor', 'more': None}, 1, {})]
    yield [('engage', 'altitude', {**whole, **WING}, {}, {}), ('update', {**whole, **WING}, {}, 1, {})]


def flight(rng):
    """A few seconds to minutes of an aircraft that drifts about the place it holds."""
    wanted, wing = rng.choice((('altitude', {}), ('altitude', WING), ('altitude', {'mode': 'transition', 'tilt_deg': 50.}), ('position', {}), ('position', {})))
    lever = rng.choice((.5, .14, 0, 1, rng.random()))
    at = {'latitude': rng.uniform(33, 39), 'longitude': rng.uniform(124, 131), 'altitude_m': rng.choice((rng.uniform(0, 600), 200))}
    stick = {'throttle': lever, 'roll': rng.choice((0, rng.uniform(-.18, .18))), 'pitch': rng.choice((0, 0., rng.uniform(-.18, .18))),
             'yaw': rng.choice((0, rng.uniform(-.18, .18))), 'flight_mode': 'fixed_wing' if wing is WING else 'multirotor'}

    def sample(spread_m):
        spot = {'latitude': at['latitude']+rng.gauss(0, spread_m)/LATITUDE_M, 'longitude': at['longitude']+rng.gauss(0, spread_m)/88000.,
                'altitude_m': at['altitude_m']+rng.gauss(0, spread_m)}
        return {'position': spot, 'airborne': True, 'mode': 'multirotor', 'tilt_deg': rng.uniform(0, 1), 'heading_deg': rng.uniform(0, 360),
                'speed_mps': rng.uniform(0, 8), 'velocity_ned_mps': [rng.gauss(0, 1.5) for _ in range(3)], **wing}

    calls = [('engage', wanted, {**sample(0.), 'position': at}, stick, {'ground_locked': False})]
    spread = rng.choice((0., .001, .5, 5., 60.))
    for _ in range(rng.choice((1, 5, 20, 80))):
        now = dict(stick)
        if rng.random() < .3:
            now['throttle'] = lever+rng.uniform(-.06, .06)
        if rng.random() < .3 and (wanted == 'altitude' and not wing):
            now.update(roll=rng.uniform(-1, 1), pitch=rng.uniform(-1, 1), yaw=rng.uniform(-1, 1))  # the stick stays the pilot's
        calls.append(('update', sample(spread), now, rng.choice((.05, .05, .1, .048, rng.uniform(0, .6), None)), {}))
        if rng.random() < .01:
            calls.append(rng.choice((('disable', 'AP 사용, 유지 해제', {}), ('update', {**sample(spread), 'airborne': False}, now, .05, {}),
                                     ('update', sample(spread), {**now, 'roll': .5, 'pitch': .5, 'throttle': 1}, .05, {}))))
        if rng.random() < .03:
            calls.append(('engage', rng.choice(('altitude', 'position')), sample(spread), stick, {}))
    return calls


def run(case):
    from solutions.aam.integrated_operations.mission import manual_hold
    hold, answers = manual_hold.ManualHold(), []
    for name, *arguments, named in case:
        command = arguments[2] if name == 'engage' else arguments[1] if name == 'update' else None
        before = copy.deepcopy(command)
        try:
            answer = getattr(hold, name)(*arguments, **named)
            assert answer is None or answer is not command
        except TypeError as error:  # a value of the wrong kind; nobody shows this text
            answer = type(error).__name__
        except Exception as error:
            answer = type(error).__name__, str(error)
        assert repr(command) == repr(before)
        # The place, the trim and the lever are only calculated with, so whether they are 0 or 0.0 reaches nobody. The height the page
        # gets is that of a sample, and a cockpit writes its samples with floats.
        seen = hold.snapshot()
        if seen['altitude_m'] is not None:
            seen['altitude_m'] = float(seen['altitude_m'])
        answers.append((answer, hold.mode, hold.engaged, hold.reason, hold.target and tuple(map(float, hold.target)), float(hold.trim),
                        float(hold.entry_throttle), seen))
    constants = [getattr(manual_hold, name) for name in ('ALTITUDE', 'POSITION', 'OFF', 'RELEASE', 'THROTTLE_RELEASE', 'AUTHORITY', 'CLIMB_LIMIT',
                                                         'GROUND_SPEED_LIMIT', 'ENGAGE_SPEED_LIMIT', 'CLIMB_GAIN', 'CLIMB_TRIM')]
    return answers, constants
