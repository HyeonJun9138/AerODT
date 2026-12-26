"""solutions/aam/integrated_operations/mission/manual_autopilot.py: follow the climb and cruise of the plan.

Different on purpose since 2026-12-25 (hand_pilot P1): the goals (heading, height, speed), the piece it is on and the place where
it hands over. The guidance of the reference flew aircraft into the ground in sharp bends. The pieces of the route, their speeds,
engaging, letting go by the stick and the refusals are the same. The record holds the answers of this program.
"""
import copy
import math
import random

STRICT_NUMBERS = True  # what the page is told; the goal itself becomes floats on its way to the aircraft

LATITUDE_M = 111194.92664455874
ORIGIN = [127, 37, 80]
STICK = {'throttle': 1, 'roll': 0, 'pitch': 0, 'yaw': 0, 'flight_mode': 'fixed_wing'}
CORNER = [[127, 37, 250], [127, 37.06, 250], [127.08, 37.06, 250]]


def cases(rng, count):
    """Each case is a plan, a start point and the calls the autopilot gets, one after the other."""
    yield from routes()
    yield from refused()
    yield from released()
    yield from on_the_limits()
    yield from in_the_last_bit()
    yield from along()
    while True:
        yield flight(rng)


def plan_of(*paths, stage='cruise', **fields):
    return {'legs': [{'stage': stage, 'kind': 'air', 'speed_mps': 55, 'path': list(path), **fields} for path in paths]}


def seen(latitude=37.025, longitude=127., altitude=250., **changes):
    return {'position': {'latitude': latitude, 'longitude': longitude, 'altitude_m': altitude}, 'airborne': True, 'tilt_deg': 90,
            'speed_mps': 55, 'heading_deg': 0, 'mode': 'fixed_wing', 'velocity_ned_mps': [55., 0., 0.], **changes}


FLOWN = [('engage', seen()), ('update', seen(), STICK), ('update', seen(37.05), STICK), ('update', seen(37.0601), STICK)]


def routes():
    """What counts as a route: the stages, points that are none, speeds that are missing."""
    for plan in ({}, {'legs': []}, plan_of([]), plan_of(CORNER[:1]), {'legs': [{'stage': 'cruise'}]}, {'legs': [{'stage': 'cruise', 'path': None}]},
                 {'legs': [{'path': CORNER}]}, {'legs': [{'stage': None, 'path': CORNER}]}):
        yield plan, ORIGIN, FLOWN
    for stage in ('gate_out', 'takeoff', 'climb', 'cruise', 'descent', 'landing', 'Cruise', '', None, 3):
        yield plan_of(CORNER, stage=stage), ORIGIN, FLOWN
    for speed in (None, 0, 0., 55, 55.5, 1e-3, True):
        yield plan_of(CORNER, speed_mps=speed), ORIGIN, FLOWN
        yield plan_of(CORNER[:2], stage='climb', speed_mps=speed), ORIGIN, FLOWN
    yield {'legs': [{'stage': 'cruise', 'path': CORNER}]}, ORIGIN, FLOWN
    for odd in ([127, 37.03], [127, 37.03, None], [127, 37.03, '250'], [127, math.nan, 250], [math.inf, 37.03, 250], [127, 37.03, 250, 'terrain'],
                [127, 37.03, 250, None, 3], [True, 37.03, 250], [127, 37.03, True], [], 'abc', (127, 37.03, 250.)):
        yield plan_of([CORNER[0], odd, *CORNER[1:]]), ORIGIN, FLOWN
        yield plan_of([odd, *CORNER]), ORIGIN, FLOWN
        yield plan_of(tuple(CORNER) + (odd,)), ORIGIN, FLOWN
    # Pieces of one metre and less are no route. The step is close to a metre on either side of it.
    for metres in (0., .5, .999999, 1., 1.0000001, 1.1, 2.):
        yield plan_of([CORNER[0], [127, 37+metres/LATITUDE_M, 250]]), ORIGIN, [('engage', seen(37.)), ('update', seen(37.), STICK)]
        yield plan_of([CORNER[0], [127+metres/88800, 37, 250], *CORNER[1:]]), ORIGIN, FLOWN
    for origin in ([127., 37., 80.], (127, 37, 80), [126.9, 37.01, -3.5], [127, 37], [], [127, 37, 80, 0]):
        yield plan_of(CORNER), origin, FLOWN


def refused():
    for change in ({'airborne': False}, {'airborne': None}, {'tilt_deg': 85}, {'tilt_deg': 84.999}, {'tilt_deg': 0}, {'speed_mps': 28}, {'speed_mps': 27.999},
                   {'speed_mps': 0}, {'speed_mps': math.nan}, {'tilt_deg': math.nan}, {'heading_deg': math.nan}, {'heading_deg': 180}, {'heading_deg': 90.}):
        yield plan_of(CORNER), ORIGIN, [('engage', seen(**change)), ('update', seen(), STICK)]
    for name in ('position', 'airborne', 'tilt_deg', 'speed_mps', 'heading_deg'):
        yield plan_of(CORNER), ORIGIN, [('engage', {key: value for key, value in seen().items() if key != name}), ('update', seen(), STICK)]
    for name in ('latitude', 'longitude', 'altitude_m'):
        less = seen()
        del less['position'][name]
        yield plan_of(CORNER), ORIGIN, [('engage', less), ('engage', seen()), ('update', less, STICK), ('update', seen(), STICK)]
    for sample in (None, {}, [1], 'x'):
        yield plan_of(CORNER), ORIGIN, [('engage', sample)]
        yield plan_of([]), ORIGIN, [('engage', sample)]
    # Behind the end of the route, and 2 km beside it.
    for heading in (0, 90, 180, 270, 89.9999, 90.0001):
        yield plan_of(CORNER), ORIGIN, [('engage', seen(37.06, 127.081, heading_deg=heading)), ('update', seen(37.06, 127.081), STICK)]
        yield plan_of(CORNER[:2]), ORIGIN, [('engage', seen(37.0601, heading_deg=heading)), ('update', seen(37.0601), STICK)]
    for past in (1999., 2001., 5000.):  # over the end of the route and on the way back to it
        yield plan_of(CORNER[:2]), ORIGIN, [('engage', seen(37.06+past/LATITUDE_M, heading_deg=180))]
    for east in (1999., 1999.999, 2000.001, 2001., 9000.):
        yield plan_of(CORNER[:2]), ORIGIN, [('engage', seen(37.03, 127+east/(LATITUDE_M*math.cos(math.radians(37))))), ('update', seen(37.03), STICK)]


def released():
    for stick in ({}, *({name: value} for name in ('roll', 'pitch', 'yaw') for value in (.18, -.18, *neighbours(.18), .1800001, -.5, 1, math.nan)),
                  {'flight_mode': 'multirotor'}, {'flight_mode': None}, {'throttle': 0}, {'roll': math.nan, 'pitch': .5}, {'pitch': math.nan, 'yaw': .5}):
        yield plan_of(CORNER), ORIGIN, [('engage', seen()), ('update', seen(), {**STICK, **stick}), ('update', seen(), STICK)]
    yield plan_of(CORNER), ORIGIN, [('engage', seen()), ('update', seen(), {}), ('update', seen(), STICK)]
    yield plan_of(CORNER), ORIGIN, [('engage', seen()), ('update', seen(), {'flight_mode': 'fixed_wing'}), ('update', seen(), STICK)]
    for change in ({'airborne': False}, {'airborne': 0}, {'speed_mps': 25}, {'speed_mps': 25.}, {'speed_mps': 24.999}, {'speed_mps': math.nan},
                   {'position': {}}):
        yield plan_of(CORNER), ORIGIN, [('engage', seen()), ('update', seen(**change), STICK), ('update', seen(), STICK)]
    yield plan_of(CORNER), ORIGIN, [('engage', seen()), ('update', {'airborne': True}, STICK), ('engage', seen()), ('update', {}, STICK)]
    yield plan_of(CORNER), ORIGIN, [('disable',), ('disable', '유지 사용, AP 해제'), ('engage', seen()), ('disable',), ('update', seen(), STICK),
                                    ('update', None, None)]
    # The end of the route: 150 m before it, or eight seconds.
    for speed in (25., 30., 60.):
        for metres in (149., 151., speed*8-1e-6, speed*8+1e-6, 700.):
            end = seen(37.06-metres/LATITUDE_M, speed_mps=speed)
            yield plan_of(CORNER[:2]), ORIGIN, [('engage', seen()), ('update', end, STICK), ('update', end, STICK)]


def along():
    """Down the corner step by step, over it, and past pieces shorter than the look ahead."""
    short = [[127, 37+step/LATITUDE_M*30, 250+step] for step in range(60)]
    for path in (CORNER, short, [*CORNER, *reversed(CORNER)], [CORNER[0], CORNER[1], CORNER[0]]):
        for speed in (25., 26, 60, 99., 100., 101., 140):
            for beside in (0., .0004):
                yield plan_of(path), ORIGIN, [('engage', seen(37.0001, 127+beside, speed_mps=max(28, speed))),
                                              *(('update', seen(37+step*.0025, 127+beside, 240+step, speed_mps=speed), STICK) for step in range(26))]
    # Two pieces at the same distance: the first of them.
    for latitude, heading in ((37.03, 90), (37.03, 90.), (37., 45), (37.06, 135), (37.03, 0)):
        yield plan_of([[127, 37, 250], [127.1, 37, 250]], [[127, 37.06, 250], [127.1, 37.06, 250]]), [127, 37.03, 80], [
            ('engage', seen(latitude, 127.05, heading_deg=heading)), ('update', seen(latitude, 127.05), STICK)]
        yield plan_of(CORNER, CORNER), ORIGIN, [('engage', seen(latitude, heading_deg=heading)), ('update', seen(latitude), STICK)]


def metres(degrees):
    """From a start point at 0, 0, as the autopilot measures it."""
    return degrees*math.pi/180*6371000


def degrees_of(wanted):
    """The number whose metres are exactly the wanted ones; None when there is none."""
    degrees = wanted/LATITUDE_M*(1-1e-15)
    while metres(degrees) < wanted:
        degrees = math.nextafter(degrees, 90)
    return degrees if metres(degrees) == wanted else None


def neighbours(value):
    return math.nextafter(value, -math.inf), value, math.nextafter(value, math.inf)


def on_the_limits():
    """Lengths, distances, speeds and scores that are exactly one of the limits, and their neighbours in the last bit."""
    start = [0, 0, 80]
    for step in neighbours(degrees_of(1.)):
        for piece in ([[0, 0, 250], [0, step, 250]], [[0, 0, 250], [step, 0, 250]]):
            yield plan_of(piece), start, [('engage', seen(0, 0)), ('update', seen(0, 0), STICK)]
    # Beside the route: 2 km.
    route, beside = next((a, b) for a, b in ((degrees_of(near), degrees_of(near+2000.)) for near in range(1, 400)) if a and b)
    for east in neighbours(beside):
        yield plan_of([[route, 0, 250], [route, .05, 250]]), start, [('engage', seen(0, east)), ('update', seen(0, east), STICK)]
    # The end of the route: eight seconds.
    for latitude in (.047, .048):
        for speed in neighbours((metres(.05)-metres(latitude))/8):
            yield plan_of([[0, 0, 250], [0, .05, 250]]), start, [('engage', seen(.01, 0)), ('update', seen(latitude, 0, speed_mps=speed), STICK)]
    # At its very end, and past it with the route across.
    for latitude in neighbours(.05):
        for heading in (0, 90, 180):
            yield plan_of([[0, 0, 250], [0, .05, 250]]), start, [('engage', seen(latitude, 0, heading_deg=heading))]
    for heading in (0, 1e-9, 359.999, 180):
        yield plan_of([[0, 0, 250], [.05, 0, 250]]), start, [('engage', seen(0, .0505, heading_deg=heading)), ('update', seen(0, .0505), STICK)]
    # A route ahead that is 200 m away, beside or above, counts as much as one right here that crosses.
    crossing = [[-.03, 0, 250], [.03, 0, 250]]
    for ahead in ([[degrees_of(200.), 0, 250], [degrees_of(200.), .05, 250]], [[0, 0, 450], [0, .05, 450]], [[0, 0, 50], [0, .05, 50]]):
        for paths in ((crossing, ahead), (ahead, crossing)):
            yield plan_of(*paths), start, [('engage', seen(0, 0)), ('update', seen(0, 0), STICK)]
    # One above the other: the nearer, the first of equals.
    for altitude in (260., 274.999, 275., 275.001, 290.):
        for heights in ((250, 300), (300, 250)):
            yield plan_of(*([[0, 0, height], [0, .05, height]] for height in heights)), start, [
                ('engage', seen(.01, 0, altitude)), ('update', seen(.01, 0, altitude), STICK)]
    # The look ahead ends exactly at a corner: a piece of 240 m at 60 m/s.
    corner = degrees_of(240.)
    for speed in neighbours(60.):
        for east in (0, .0003):
            yield plan_of([[0, 0, 250], [0, corner, 260], [.05, corner, 300]]), start, [
                ('engage', seen(0, east, speed_mps=speed)), ('update', seen(0, east, speed_mps=speed), STICK)]


def in_the_last_bit():
    """Where a length from a root of squares, or a score added up in another order, would decide otherwise."""
    rng, start = random.Random(3), [0, 0, 80]

    def aslant(limit):
        """A place at this distance from the start point, over the limit with hypot() and not with a root, or the reverse."""
        while True:
            angle = rng.uniform(.3, 1.2)
            north, east = limit*math.cos(angle)/LATITUDE_M, limit*math.sin(angle)/LATITUDE_M
            for _ in range(20):
                a, b = metres(north), metres(east)
                if (math.hypot(a, b) > limit) != (math.sqrt(a*a+b*b) > limit):
                    return north, east
                north = math.nextafter(north, 90 if math.hypot(a, b) <= limit else 0)
    for _ in range(6):
        north, east = aslant(1.)
        yield plan_of([[0, 0, 250], [east, north, 250]]), start, [('engage', seen(0, 0, heading_deg=45))]
        north, east = aslant(2000.)  # behind the first point of the route
        yield plan_of([[0, 0, 250], [0, .05, 250]]), start, [('engage', seen(-north, east))]
    found = 0
    while found < 6:  # the end of the route, eight seconds away on a slant
        north, east = rng.uniform(.0015, .003), rng.uniform(.0005, .003)
        a, b = metres(.05)-metres(.05-north), 0-metres(east)
        speed = max(math.hypot(a, b), math.sqrt(a*a+b*b))/8
        if math.hypot(a, b) != math.sqrt(a*a+b*b) and speed > 28:
            yield plan_of([[0, 0, 250], [0, .05, 250]]), start, [
                ('engage', seen(.01, 0)), ('update', seen(.05-north, east, speed_mps=speed), STICK)]
            found += 1
    found = 0
    while found < 6:  # straight across the route, over its end: which side the heading is on depends on how it became radians
        north, east = rng.uniform(.01, .05), rng.uniform(.01, .05)
        a, b, heading = metres(north), metres(east), math.degrees(math.atan2(metres(east), metres(north)))+90
        for heading in neighbours(heading):
            ahead = [a*math.cos(angle)+b*math.sin(angle) > 0 for angle in (math.radians(heading), heading*math.pi/180)]
            if ahead[0] != ahead[1]:
                yield plan_of([[0, 0, 250], [east, north, 250]]), start, [('engage', seen(north*1.01, east*1.01, heading_deg=heading))]
                found += 1
    found = 0
    while found < 6:  # the look ahead ends at a corner, whose height the first piece reaches only nearly
        south, north, low, high = rng.uniform(0, .01), rng.uniform(.0012, .0025), rng.uniform(79, 81), rng.uniform(260, 420)
        length, down, below = metres(south+north)-metres(south), 80-high, 80-low
        if below+(down-below) != down:
            yield plan_of([[0, south, low], [0, south+north, high], [.05, south+north, 500]]), start, [
                ('engage', seen(south, 0, speed_mps=length/4)), ('update', seen(south, 0, speed_mps=length/4), STICK)]
            found += 1
    found = 0
    while found < 8:  # a route that crosses at some distance, against one ahead that is exactly as good in one of the two orders
        beside, altitude = rng.uniform(.0005, .002), rng.uniform(255, 400)
        near, high = metres(beside)**2, ((80-250.)-(80-altitude))**2
        for score in {near+high+40000, near+(high+40000)} if near+high+40000 != near+(high+40000) else ():
            ahead = degrees_of(math.sqrt(score))
            if ahead and metres(ahead)**2 == score:
                crossing = [[-.03, beside, altitude], [.03, beside, altitude]]
                for paths in ((crossing, [[ahead, 0, 250], [ahead, .05, 250]]), ([[ahead, 0, 250], [ahead, .05, 250]], crossing)):
                    yield plan_of(*paths), start, [('engage', seen(0, 0)), ('update', seen(0, 0), STICK)]
                found += 1


def flight(rng):
    """A route like the ones of the planner, and an aircraft that follows its goals roughly."""
    latitude, longitude = rng.uniform(33, 39), rng.uniform(124, 131)
    origin = rng.choice((list, tuple))((longitude, latitude, rng.uniform(0, 120)))
    point, bearing, height = (latitude, longitude), rng.uniform(0, 360), rng.uniform(150, 600)
    legs = []
    for stage in rng.choice((('climb', 'cruise'), ('gate_out', 'takeoff', 'climb', 'cruise', 'descent', 'landing'), ('climb', 'cruise', 'cruise', 'cruise'))):
        path = []
        for _ in range(rng.choice((1, 2, 3, 12))):
            path.append([point[1], point[0], height, *rng.choice(((), ('terrain',), ('deck:VP001',)))])
            metres = rng.choice((rng.uniform(300, 4000), rng.uniform(300, 4000), rng.uniform(1, 90), rng.uniform(0, 2)))
            bearing += rng.choice((0., rng.uniform(-40, 40), rng.uniform(-40, 40), rng.uniform(-180, 180)))
            point = (point[0]+metres*math.cos(math.radians(bearing))/LATITUDE_M,
                     point[1]+metres*math.sin(math.radians(bearing))/(LATITUDE_M*math.cos(math.radians(latitude))))
            height += rng.choice((0., 0., rng.uniform(-60, 60)))
        path.append([point[1], point[0], height])
        legs.append({'stage': stage, 'path': path, 'speed_mps': rng.choice((55, 66.878, rng.uniform(30, 70), None, 0))})
    flown = [(leg, index) for leg in legs if leg['stage'] in ('climb', 'cruise') for index in range(len(leg['path'])-1)]
    leg, index = rng.choice(flown)
    a, b = leg['path'][index], leg['path'][index+1]
    share, spread = rng.random(), rng.choice((0., 5., 80., 900.))
    here = [a[1]+(b[1]-a[1])*share+rng.gauss(0, spread)/LATITUDE_M, a[0]+(b[0]-a[0])*share+rng.gauss(0, spread)/88000., a[2]+rng.gauss(0, 20)]
    heading = math.degrees(math.atan2((b[0]-a[0])*math.cos(math.radians(a[1])), b[1]-a[1]))+rng.choice((0., rng.gauss(0, 20), rng.uniform(-180, 180)))
    speed = rng.uniform(28, 75)

    def sample():
        return {'position': {'latitude': here[0], 'longitude': here[1], 'altitude_m': here[2]}, 'airborne': True, 'tilt_deg': rng.uniform(85, 90),
                'speed_mps': speed, 'heading_deg': heading % 360}

    calls = [('engage', sample())]
    for _ in range(rng.choice((1, 10, 60))):
        ahead = speed*rng.choice((.05, 5., 20.))
        here[0] += ahead*math.cos(math.radians(heading))/LATITUDE_M
        here[1] += ahead*math.sin(math.radians(heading))/(LATITUDE_M*math.cos(math.radians(here[0])))
        here[2] += rng.gauss(0, 2)
        heading += rng.gauss(0, 6)
        stick = {**STICK, **{name: rng.uniform(-.18, .18) for name in ('roll', 'pitch', 'yaw') if rng.random() < .3}}
        calls.append(('update', sample(), stick))
        if rng.random() < .03:
            calls.append(('engage', sample()))
    return {'legs': legs, 'vehicle': {'passengers': 2}}, origin, calls


def run(case):
    from solutions.aam.integrated_operations.mission import manual_autopilot
    plan, origin, calls = case
    autopilot, answers = manual_autopilot.ManualAutopilot(plan, origin), []
    pieces = [tuple(tuple(map(float, point)) for point in piece) for piece in autopilot.segments]
    for name, *arguments in calls:
        before = copy.deepcopy(arguments)
        try:
            answer = getattr(autopilot, name)(*arguments)
            if name == 'update' and answer is not None:
                answer = tuple(map(float, answer))  # PilotGuidanceGoal does the same
        except TypeError as error:  # a value of the wrong kind; nobody shows this text
            answer = type(error).__name__
        except Exception as error:
            answer = type(error).__name__, str(error)
        assert repr(before) == repr(arguments)
        answers.append((answer, autopilot.enabled, autopilot.index, autopilot.reason, autopilot.snapshot()))
    autopilot.enabled, autopilot.reason = True, 'NAV'  # a test does this from outside
    return pieces, autopilot.speeds, answers, autopilot.snapshot() if pieces else None, autopilot.enabled, autopilot.reason
