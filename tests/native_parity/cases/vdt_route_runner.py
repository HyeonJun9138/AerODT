"""solutions/aam/integrated_operations/mission/vdt_route_runner.py: the text of a flight's request, the guidance along its waypoints
and the line of a state. The process around them flies JSBSim: scratch comparisons and tests/integration run that as a whole.
"""
import hashlib
import io
import math
import random
import struct
from types import SimpleNamespace

COMPARE_INPUTS = False
NAN, INF = math.nan, math.inf
# As far as the pilot reads the profile of the aircraft (vdt_kp2.definition('kp2a_v04').profile).
KP2A = {'climb_mps': 3, 'descent_mps': 2, 'cruise_mps': 59, 'full_tilt_mps': 42, 'transition_tuning': {'route_max_deceleration_mps2': 1.1}}


def cases(rng, count):
    yield 'constants',
    for text in TEXTS:
        yield 'options', text
    for sample in STATES:
        yield 'state', sample, 0., 3
    for seed in range(6):
        yield 'guided', seed, 150
    for stage in LIMITS:
        yield 'limit', len(stage), stage
    yield from captured()  # whole flights of the VDT KP-2A, where somebody has recorded what it told its pilot in every control period
    while True:
        kind = rng.random()
        if kind < .30:
            yield 'options', request(rng)
        elif kind < .45:
            yield 'state', state(rng), rng.uniform(-400, 10), rng.randrange(12)
        elif kind < .82:
            yield 'guided', rng.randrange(1 << 40), rng.randrange(20, 220)
        elif kind < .97:
            yield 'limit', rng.randrange(1 << 40), rng.choice(('climb', 'align', 'runup', 'wing', 'wing', 'wing', 'wing', 'recover', 'approach', 'approach', 'land', 'parked'))
        else:
            yield 'flight', rng.randrange(1 << 40)


def run(case):
    from solutions.aam.integrated_operations.mission import vdt_route_runner as runner
    kind, *arguments = case
    if kind == 'constants':
        return runner.CONTROL_S, runner.FT, runner.VDT_MODEL
    if kind == 'options':
        stream = io.StringIO(arguments[0])
        try:
            return runner.read_options(stream), stream.read()
        except ValueError as error:
            return str(error), stream.read()
    if kind == 'state':
        return runner.state_line(*arguments)
    return {'guided': run_guided, 'limit': run_limit, 'flight': run_flight, 'replay': run_replay}[kind](runner, *arguments)


# ---- the text of a request

GOOD = 'waypoint 0 0 -30 5 0 1\n'
TEXTS = (
    '', 'run\n', GOOD, GOOD + 'run\n' + GOOD, '\ufeff' + GOOD, '\ufeff\ufeff' + GOOD, '\n\ufeff' + GOOD, ' \ufeff' + GOOD, '# note\n\n   \n' + GOOD, '#' + GOOD + GOOD,
    GOOD.replace('\n', '\r\n') + 'run\r\n', GOOD.replace(' ', '\t'), GOOD.replace(' ', '\u3000'), GOOD.replace(' ', '\x1f\x85\u2003'), '\u200b' + GOOD,
    'step 0.004\nemit .2\ncapture 12\ntimeout 1800\ninitial_yaw -170.5\nsmooth_flight 1\nweather_v1 12.5 1009.2 3 -4.25 0 0\nlanding_yaw 12.25\n' + GOOD + 'run\n',
    'step\n' + GOOD, 'step x\n' + GOOD, 'step nan\n' + GOOD, 'step 1 2 3\n' + GOOD, 'smooth_flight\n' + GOOD, 'smooth_flight inf\n' + GOOD, 'emit\n' + GOOD,
    'emit 1 2\n' + GOOD, 'emit x\n' + GOOD, 'emit 1e400\n' + GOOD, 'emit 1e-400\n' + GOOD, 'emit 1_0\n' + GOOD, 'emit 1__0\n' + GOOD, 'emit \u0661\u0662\n' + GOOD,
    'emit 1,5\n' + GOOD, 'emit +.5e1\n' + GOOD, 'emit 0x10\n' + GOOD, 'emit 1\nemit 2\n' + GOOD, 'landing_yaw\n' + GOOD, 'landing_yaw 400\n' + GOOD, 'timeout -1\n' + GOOD,
    'weather_v1 1 2 3 4 5\n' + GOOD, 'weather_v1 1 2 3 4 5 6 7\n' + GOOD, 'weather_v1 1 2 3 4 5 x\n' + GOOD, 'weather_v1 1 2 3 4 5 nan\n' + GOOD,
    'waypoint 0 0 -30 5 0\n', 'waypoint 0 0 -30 5 0 1 1\n', 'waypoint 0 0 -30 0 0 1\n', 'waypoint 0 0 -30 -5 0 1\n', 'waypoint 0 0 -30 5 0 0\n', 'waypoint 0 0 -30 5 0 -1\n',
    'waypoint 0 0 -30 5 .5 1\n', 'waypoint 0 0 -30 5 1 1\n', 'waypoint 0 0 -30 5 -0 1\n', 'waypoint 0 0 -30 5 2 1\n', 'waypoint 0 0 -30 5 -1 1\n', 'waypoint 0 0 inf 5 1 1\n',
    'waypoint 0 0 -30 1e-300 1 1e-300\n', 'waypoint\n', 'waypoint a\n', 'waypoints 1\n', 'Emit 1\n' + GOOD, 'unknown\n' + GOOD, 'unknown x\n' + GOOD, 'unknown nan\n' + GOOD,
    '\uac00 1\n' + GOOD, 'run now\n' + GOOD, 'running\n' + GOOD, 'emit 1 # often\n' + GOOD, 'emit 1' + ' ' * 5000 + '\n' + GOOD, '  emit   3   \n' + GOOD, 'emit 3' + '\n' * 3 + GOOD.strip())


def number(rng):
    value = rng.choice((rng.uniform(-3000, 3000), rng.uniform(-1, 1), float(rng.randrange(-50, 50)), rng.uniform(0, 60)))
    return rng.choice((f'{value:g}', f'{value:.3f}', repr(value), str(int(value)), f'{value:.2e}'))


def request(rng):
    lines = [f'step {number(rng)}', f'emit {number(rng)}', f'capture {number(rng)}', f'timeout {number(rng)}', f'initial_yaw {number(rng)}', 'smooth_flight 1',
             'weather_v1 ' + ' '.join(number(rng) for _ in range(6)), f'landing_yaw {number(rng)}']
    lines = [line for line in lines if rng.random() < .6]
    for _ in range(rng.randrange(0, 8)):
        lines.append(f'waypoint {number(rng)} {number(rng)} {number(rng)} {abs(float(number(rng))) + .1:g} {rng.randrange(2)} {abs(float(number(rng))) + .1:.3f}')
    lines += ['run'] * rng.randrange(2)
    if rng.random() < .25:  # something wrong, or only odd
        at = rng.randrange(len(lines) + 1)
        lines[at:at] = [rng.choice(('', '# note', 'emit', 'emit x', f'landing_yaw {number(rng)} {number(rng)}', 'waypoint 1 2 3', 'capture inf', 'hold 5', 'run',
                                    f'waypoint 0 0 0 {number(rng)} {number(rng)} {number(rng)}'))]
    return rng.choice(('', '', '\ufeff')) + rng.choice(('\n', '\n', '\r\n')).join(lines) + rng.choice(('', '\n'))


# ---- the line of a state

def sample_of(tilts=(0., 0.), **changes):
    """An observation of the runtime, as far as the line or the pilot reads it."""
    return {**dict(time_s=0., north_m=0., east_m=0., north_mps=0., east_mps=0., climb_mps=0., heading_deg=0., pitch_deg=0., roll_deg=0., airspeed_mps=0.,
                   front_tilt_deg=90., altitude_m=0., grounded=True, rotors_rpm=[0., 0., 0., 0.],
                   vdt=dict(tilt_from_vertical_deg=tilts, control=dict(heading_ref_deg=0.))), **changes}


STATES = (sample_of(), sample_of(climb_mps=-0.), sample_of(north_m=-1e-9, east_m=-.00005, roll_deg=-.00015), sample_of(north_m=1e22, east_m=123456789.123456789),
          sample_of(heading_deg=180.), sample_of(heading_deg=180.00000001), sample_of(heading_deg=359.99999), sample_of(heading_deg=540.), sample_of(heading_deg=-180.),
          sample_of([90., 90.]), sample_of([-3., 1.]), sample_of((100., 95.5)), sample_of([90., 90.00001]), sample_of(rotors_rpm=[1000.1, 1000.2, 1000.3, 1e-12]),
          sample_of(rotors_rpm=[1e16, 1., -1e16, 1.]), sample_of(rotors_rpm=(.1, .2, .3, .4)), sample_of(north_mps=NAN), sample_of(pitch_deg=INF), sample_of(pitch_deg=-INF),
          sample_of(grounded=False, north_mps=1.00005, east_mps=2.5, climb_mps=.12345), sample_of(time_s=.00005), sample_of(time_s=.00015), sample_of(time_s=343.08),
          sample_of(north_mps=3, east_mps=4, climb_mps=12))


def state(rng):
    return sample_of([rng.uniform(-2, 92), rng.uniform(-2, 92)], time_s=rng.uniform(0, 1800), north_m=rng.gauss(0, 9000), east_m=rng.gauss(0, 9000), north_mps=rng.gauss(0, 30), east_mps=rng.gauss(0, 30),
                     climb_mps=rng.gauss(0, 2), heading_deg=rng.uniform(0, 360), pitch_deg=rng.gauss(0, 5), roll_deg=rng.gauss(0, 9), grounded=rng.random() < .3,
                     rotors_rpm=[rng.uniform(0, 1800) for _ in range(4)])


# ---- the pilot on an aircraft that only writes down what is done to it

class Properties:
    def __init__(self, told):
        self.told = told

    def __setitem__(self, name, value):
        self.told.append((name, value))


def aircraft(profile, wind, start_sl_m, datum):
    told = []
    controller = SimpleNamespace(apply_tuning=lambda name, preset: told.append(('tuning', name, preset)))
    return SimpleNamespace(model=SimpleNamespace(profile=profile), base_wind=wind, start_sl_m=start_sl_m, datum=datum, controller=controller, fdm=Properties(told),
                           set_cruise=lambda enabled: told.append(('cruise', enabled))), told


def table(kind):
    from solutions.aam.aircraft_analysis.vehicle_twin import stopping
    if kind is None:
        return None
    return stopping.stopping_table('kp2a_v04', 'auto') if kind == 'measured' else stopping.StoppingTable(kind)


def observed(time_s, n, e, vn, ve, climb, heading, reference, airspeed, tilt, altitude, grounded):
    return dict(time_s=time_s, north_m=n, east_m=e, north_mps=vn, east_mps=ve, climb_mps=climb, heading_deg=heading, airspeed_mps=airspeed, front_tilt_deg=tilt,
                altitude_m=altitude, grounded=grounded, vdt=dict(control=dict(heading_ref_deg=reference)))


def route(rng):
    """The waypoints of a plan: up over the deck, some legs, the approach point, down on the pad."""
    height, slow = -rng.choice((30., 45., rng.uniform(5, 300))), rng.random() < .15
    n = e = 0.
    points = [dict(north_m=n, east_m=e, down_m=height, speed_mps=rng.choice((3., rng.uniform(1, 8))), fixed_wing=False, capture_m=rng.choice((.5, 1., 5., rng.uniform(.1, 12))))]
    bearing = rng.uniform(-math.pi, math.pi)
    for _ in range(rng.choice((0, 1, 1, 2, 3, 4, 6))):
        length = rng.choice((rng.uniform(100, 6000), rng.uniform(100, 6000), rng.uniform(1, 400), rng.uniform(0, 3), rng.uniform(0, .5)))
        n, e = n + length * math.cos(bearing), e + length * math.sin(bearing)
        height += rng.choice((0., 0., rng.uniform(-60, 60)))
        speed_mps = rng.uniform(4, 25) if slow else rng.choice((30., 45., 59., 59.5, 59.25, 60., rng.uniform(5, 75)))
        points.append(dict(north_m=n, east_m=e, down_m=height, speed_mps=speed_mps, fixed_wing=rng.random() < .75,
                           capture_m=rng.choice((12., 40., 120., rng.uniform(1, 200)))))
        bearing += rng.choice((0., rng.gauss(0, .4), rng.uniform(-math.pi, math.pi), math.radians(60), math.pi))
    if rng.random() < .9:
        points.append(dict(north_m=n + rng.choice((0., 0., 0., 0., rng.uniform(-3, 3), 2., 2.001)), east_m=e, down_m=rng.choice((0., height + rng.uniform(5, 120), rng.uniform(-60, 60))),
                           speed_mps=1.2, fixed_wing=False, capture_m=rng.choice((.5, 1., 3., rng.uniform(.1, 5)))))
    return points


def long_route(rng):
    """Legs that an aircraft can fly: long enough to get on the wing and to stop."""
    n = e = 0.
    height, bearing = -rng.uniform(20, 120), rng.uniform(-math.pi, math.pi)
    points = [dict(north_m=n, east_m=e, down_m=height, speed_mps=3., fixed_wing=False, capture_m=1.)]
    for _ in range(rng.randrange(1, 4)):
        length = rng.uniform(900, 3500)
        n, e, height = n + length * math.cos(bearing), e + length * math.sin(bearing), height + rng.uniform(-30, 30)
        points.append(dict(north_m=n, east_m=e, down_m=height, speed_mps=rng.choice((rng.uniform(44, 65), 59., 59.5, 45.35)), fixed_wing=rng.random() < .8,
                           capture_m=rng.uniform(20, 150)))
        bearing += rng.choice((rng.gauss(0, .4), rng.uniform(-1.5, 1.5)))
    points.append(dict(north_m=n, east_m=e, down_m=height + rng.uniform(5, 120), speed_mps=1.2, fixed_wing=False, capture_m=1.))
    return points


def setting(rng):
    """The aircraft, the wind and the headings of one flight."""
    profile = dict(KP2A)
    if rng.random() < .4:
        profile.update(climb_mps=rng.uniform(.5, 6), descent_mps=rng.uniform(.5, 4), cruise_mps=rng.uniform(8, 80), full_tilt_mps=rng.uniform(20, 50))
    if rng.random() < .25:
        profile.update(cruise_mps=rng.uniform(5, 25), full_tilt_mps=rng.uniform(3, 20))  # a small aircraft
    if rng.random() < .4:
        profile['route_turn_accel_mps2'] = rng.uniform(.5, 5)
    if rng.random() < .3:
        profile['transition_tuning'] = rng.choice(({}, {'route_max_deceleration_mps2': rng.uniform(.3, 3)}))
    if rng.random() < .1:
        del profile['transition_tuning']
    wind = rng.choice(((0., 0., 0.), (rng.uniform(-12, 12), rng.uniform(-12, 12), 0.), (rng.uniform(-70, 70), 3, 0)))
    stops = rng.choice((None, 'measured', 'measured', [(0, 0, 0), (10., rng.uniform(20, 60), 8.), (60., rng.uniform(900, 3000), 60.)]))
    return dict(profile=profile, wind=wind, start_sl_m=rng.uniform(-5, 200), datum=rng.uniform(.5, 3), stops=stops, initial_yaw=rng.choice((0., rng.uniform(-180, 180))),
                landing_yaw=rng.choice((None, rng.uniform(-180, 180), 90)))


def pilot_of(runner, points, setting):
    runtime, told = aircraft(setting['profile'], setting['wind'], setting['start_sl_m'], setting['datum'])
    return runner.VdtRoutePilot(runtime, points, initial_yaw=setting['initial_yaw'], landing_yaw=setting['landing_yaw'], stopping=table(setting['stops'])), told


def progress(pilot):
    return pilot.stage, pilot.index, pilot.reached(), pilot.complete()


def run_guided(runner, seed, steps):
    """Samples made for the stage the pilot is in: near what lets it go on, and often exactly on a limit."""
    rng = random.Random(seed)
    points, given = route(rng), setting(rng)
    pilot, told = pilot_of(runner, points, given)
    answers, now, reference = [progress(pilot)], 0., given['initial_yaw']
    eager = rng.choice((.3, .7, .95))  # how often a sample meets the conditions as a flight would: a stage may ask for that for seconds
    for _ in range(steps):
        now += rng.choice((.04, .04, .5, 1., 1.5, 3.))
        s, up = (settled if rng.random() < eager else sample_for)(rng, pilot.stage, pilot.index, points, given, now, reference)
        answers.append((pilot.command(s, up), progress(pilot)))
        reference = rng.choice((reference, rng.uniform(0, 360)))
    return answers, told


def near(rng, value, spread, limits=()):
    return value + rng.choice((0., rng.gauss(0, spread), rng.uniform(-1, 1) * spread, *(rng.choice((-1, 1)) * limit for limit in limits)))


def approach_of(points):
    final = len(points) - 1
    if final >= 1 and math.hypot(points[final]['north_m'] - points[final - 1]['north_m'], points[final]['east_m'] - points[final - 1]['east_m']) \
            < max(2., points[final]['capture_m']):
        return points[final - 1]
    return points[final]


def course_of(start, end, wind, speed=10.):
    """The heading along a leg with the nose in the wind, as the pilot reckons it."""
    bearing = math.atan2(end['east_m'] - start['east_m'], end['north_m'] - start['north_m'])
    across = -wind[0] * math.sin(bearing) + wind[1] * math.cos(bearing)
    return math.degrees(bearing - math.asin(max(-.85, min(.85, across / speed))))


def settled(rng, stage, index, points, given, now, reference):
    """The aircraft where the stage wants it, with a little of everything left."""
    target, hold = points[min(index, len(points) - 1)], points[max(0, min(index, len(points) - 1) - 1)]
    small = lambda size: rng.uniform(-size, size)
    vn, ve, climb, heading, airspeed, tilt, grounded, place = small(.15), small(.15), small(.25), reference, 0., rng.uniform(89.1, 90), False, hold
    if stage in ('spin_up', 'climb'):
        place = target
    elif stage == 'align':
        heading = course_of(hold, target, given['wind']) + small(2.)
    elif stage == 'runup':
        speed = .9 * min(10., .38 * max(given['profile']['cruise_mps'], target['speed_mps'])) + rng.uniform(.01, 2)
        course = math.atan2(target['east_m'] - hold['east_m'], target['north_m'] - hold['north_m'])
        vn, ve = speed * math.cos(course), speed * math.sin(course)
    elif stage == 'wing':
        share, course = rng.choice((rng.uniform(0, 1), rng.uniform(.8, 1.01))), math.atan2(target['east_m'] - hold['east_m'], target['north_m'] - hold['north_m'])
        place = {'north_m': hold['north_m'] + (target['north_m'] - hold['north_m']) * share, 'east_m': hold['east_m'] + (target['east_m'] - hold['east_m']) * share,
                 'down_m': target['down_m'] + small(30.)}
        airspeed = rng.uniform(30, 70)
        vn, ve, tilt = airspeed * math.cos(course), airspeed * math.sin(course), rng.uniform(0, 5)
    elif stage in ('recover', 'approach'):
        place = approach_of(points)
    else:
        place, grounded = points[-1], stage == 'parked' or rng.random() < .3
    if stage in ('recover', 'approach', 'land') and given['landing_yaw'] is not None:
        heading = given['landing_yaw'] + small(4.)
    return (observed(now, place['north_m'] + small(.3), place['east_m'] + small(.3), vn, ve, climb, heading % 360, reference, airspeed, tilt, rng.uniform(0, 4), grounded),
            -place['down_m'] + small(.4))


def sample_for(rng, stage, index, points, given, now, reference):
    """The same with the limits of the stage hit exactly, just missed or missed by far."""
    final = len(points) - 1
    approach, target, hold = approach_of(points), points[min(index, final)], points[max(0, min(index, final) - 1)]
    still = rng.random() < .6
    vn, ve = (rng.gauss(0, .2), rng.gauss(0, .2)) if still else (rng.gauss(0, 12), rng.gauss(0, 12))
    if rng.random() < .2:  # exactly at one of the speed limits, along an axis
        vn, ve = rng.choice((.25, .35, .5, .6, 9., 5., 7., 10.)), 0.
    climb = rng.choice((0., rng.gauss(0, .3), .3, -.3, .5, -.5, rng.gauss(0, 3)))
    heading, tilt, grounded, airspeed = rng.uniform(0, 360), 90., rng.random() < .3, rng.uniform(0, 75)
    if stage == 'spin_up':
        now = rng.choice((now, 2.))
    if stage in ('spin_up', 'climb'):
        place, up = target, near(rng, -target['down_m'], 3., (.55, target['capture_m'], 1.))
    elif stage == 'align':
        place, up = hold, near(rng, -hold['down_m'], 3.)
        heading = near(rng, course_of(hold, target, given['wind']), 4., (3.,)) % 360
    elif stage == 'runup':
        place, up = hold, near(rng, -hold['down_m'], 3.)
        speed = .9 * min(10., .38 * max(given['profile']['cruise_mps'], target['speed_mps']))
        if rng.random() < .5:
            vn, ve = near(rng, speed, 1.), 0.
    elif stage == 'wing':
        share = rng.choice((rng.uniform(0, 1), rng.uniform(.9, 1.02), 1., 1.))
        place = dict(north_m=hold['north_m'] + (target['north_m'] - hold['north_m']) * share, east_m=hold['east_m'] + (target['east_m'] - hold['east_m']) * share)
        up, tilt = near(rng, -target['down_m'], 40.), rng.uniform(-2, 90)
        course = math.atan2(target['east_m'] - hold['east_m'], target['north_m'] - hold['north_m']) + rng.gauss(0, .3)
        speed = rng.uniform(5, 75)
        vn, ve, airspeed = speed * math.cos(course), speed * math.sin(course), max(0., speed + rng.gauss(0, 6))
    else:
        place = points[final] if stage in ('land', 'parked', 'complete') else approach
        up = near(rng, -place['down_m'], 4., (.6,))
        tilt = rng.choice((90., 89., 89.5, rng.uniform(0, 90)))
        if given['landing_yaw'] is not None:
            heading = near(rng, given['landing_yaw'], 4., (5.,)) % 360
        grounded = rng.random() < (.8 if stage == 'parked' else .15)
    spread = rng.choice((0., .3, 1., 30., 400. if stage == 'wing' else 60.))
    n, e = place['north_m'] + rng.gauss(0, spread), place['east_m'] + rng.gauss(0, spread)
    if rng.random() < .15:
        n = place['north_m'] + rng.choice((.85, 1., 1.5, 2., .001, .002, target['capture_m']))
        e = place['east_m']
    altitude = rng.choice((rng.uniform(0, 3), rng.uniform(0, 120), 0.))
    return observed(now, n, e, vn, ve, climb, heading, reference, airspeed, tilt, altitude, grounded), up


# ---- where exactly one number of a sample changes what the pilot decides

# What a stage looks at, and how far around the sample to look for the limit.
LIMITS = {'spin_up': (('time_s', 2.),), 'climb': (('up', 3.), ('climb_mps', 2.)),
          'align': (('heading_deg', 9.), ('north_mps', 2.), ('time_s', 3.)), 'runup': (('north_mps', 9.), ('east_mps', 9.)),
          'wing': (('north_m', 4000.), ('east_m', 4000.), ('north_m', 200.), ('airspeed_mps', 60.), ('up', 150.)),
          'recover': (('front_tilt_deg', 3.), ('climb_mps', 2.), ('north_mps', 2.), ('time_s', 3.)),
          'approach': (('north_m', 3.), ('up', 3.), ('climb_mps', 2.), ('north_mps', 2.), ('heading_deg', 12.), ('time_s', 4.)),
          'land': (('north_m', 4.), ('east_m', 4.)), 'parked': (('north_mps', 2.), ('time_s', 3.))}


def run_limit(runner, seed, wanted_stage):
    """The number is halved between two values with other decisions until the two are neighbours: a limit that lies a last bit
    elsewhere gives other neighbours."""
    rng = random.Random(seed)
    points, given = route(rng), setting(rng)
    if rng.random() < .8:
        points = long_route(rng)
    pilot, told = pilot_of(runner, points, given)
    before, now, reference, seen = [], 0., given['initial_yaw'], []
    while len(before) < 80 and not (seen and pilot.stage != wanted_stage):
        now += rng.choice((.5, 1., 1.5))
        s, up = settled(rng, pilot.stage, pilot.index, points, given, now, reference)
        if pilot.stage == wanted_stage:
            seen.append((len(before), s, up))
        before.append((s, up))
        pilot.command(s, up)
    if not seen:
        return pilot.stage
    count, s, up = seen[-1] if rng.random() < .8 else rng.choice(seen)  # the last one let the pilot go on
    del before[count:]
    name, width = rng.choice(LIMITS[wanted_stage])

    def decision(value):
        fresh, done = pilot_of(runner, points, given)
        for one, height in before:
            fresh.command(one, height)
        command = fresh.command(s, value) if name == 'up' else fresh.command({**s, name: value}, up)
        return progress(fresh), done[-2:], len(done), command == (0., 0., 0., 0.), command[2] > 0, command[2] < 0

    middle = up if name == 'up' else s[name]
    found = []
    for far in (middle - width * rng.random(), middle + width * rng.random()):
        near_side, far_side = middle, far
        kept = decision(near_side)
        if decision(far_side) == kept:
            continue
        while True:
            half = (near_side + far_side) / 2
            if half in (near_side, far_side):
                break
            if decision(half) == kept:
                near_side = half
            else:
                far_side = half
        found.append((near_side, far_side, kept, decision(far_side)))
    return wanted_stage, name, found


# ---- the pilot on a simple aircraft that follows it

def run_flight(runner, seed):
    rng = random.Random(seed)
    points, given = long_route(rng), setting(rng)
    given['wind'] = (rng.uniform(-6, 6), rng.uniform(-6, 6), 0.)
    pilot, told = pilot_of(runner, points, given)
    wind_n, wind_e, _ = given['wind']
    agility, lag = rng.uniform(.8, 3), rng.uniform(.2, 1.5)
    dt = .04
    n = e = up = vn = ve = climb = forward = 0.
    heading = reference = given['initial_yaw']
    tilt, cruise, cruise_mps, ground = 90., False, 59., 0.
    digest, answers, seen, time_s, last = hashlib.sha256(), [], 0, 0., None
    for step in range(12000):
        grounded = up <= ground and climb <= 0.
        airspeed = math.hypot(vn - wind_n, ve - wind_e) if not grounded else 0.
        command = pilot.command(observed(time_s, n, e, vn, ve, climb, heading % 360, reference % 360, airspeed, tilt, max(0., up - ground), grounded), up)
        digest.update(struct.pack('<4d', *command))
        for name, *value in told[seen:]:
            if name == 'cruise':
                cruise = value[0]
            elif name == 'tuning':
                cruise_mps = value[1]['profile']['cruise_mps']
            else:
                ground = value[0] * runner.FT + given['datum'] - given['start_sl_m']
        seen = len(told)
        if progress(pilot) != last or step % 200 == 0:
            last = progress(pilot)
            answers.append((step, command, last, n, e, up, digest.hexdigest()[:12]))
        if pilot.complete():
            break
        reference += command[3] * dt
        heading += (reference - heading) * min(1., dt / lag)
        tilt += max(-12 * dt, min(12 * dt, (0. if cruise else 90.) - tilt))
        if cruise:  # on the wing: along the nose through the air, and with the wind
            forward += max(-agility * dt, min(agility * dt, cruise_mps - forward))
            vn, ve = forward * math.cos(math.radians(heading)) + wind_n, forward * math.sin(math.radians(heading)) + wind_e
        else:
            gone = math.hypot(command[0] - vn, command[1] - ve)
            share = min(1., agility * dt / max(1e-9, gone))
            vn, ve = vn + (command[0] - vn) * share, ve + (command[1] - ve) * share
            forward = math.hypot(vn - wind_n, ve - wind_e)
        climb += (command[2] - climb) * min(1., dt / lag)
        n, e, up, time_s = n + vn * dt, e + ve * dt, up + climb * dt, time_s + dt
        if up < ground:
            up, climb = ground, 0.
            vn *= .8
            ve *= .8
    return answers, told


# ---- what a flown aircraft told its pilot

def run_replay(runner, points, given, samples):
    pilot, told = pilot_of(runner, points, given)
    digest, answers, last = hashlib.sha256(), [], None
    for step, (values, up) in enumerate(samples):
        command = pilot.command(observed(*values), up)
        digest.update(struct.pack('<4d', *command))
        if progress(pilot) != last or step % 100 == 0:
            last = progress(pilot)
            answers.append((step, command, last, digest.hexdigest()[:12]))
    return answers, told
