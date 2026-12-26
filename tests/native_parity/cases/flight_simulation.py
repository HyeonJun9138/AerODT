"""engine/simulation/flight_simulation.py: a plan walked at the speeds it asks for, state by state."""
import copy
import hashlib
import json
import math

DEGREE_M = 111194.92664455874
STAGES = (('gate_out', 'ground', 0., 0.), ('takeoff', 'vertical', 0., 0.), ('climb', 'air', 0., 90.), ('cruise', 'air', 90., 90.),
          ('descent', 'air', 90., 0.), ('landing', 'vertical', 0., 0.), ('gate_in', 'ground', 0., 0.), ('charge', 'ground', 0., 0.))


def cases(rng, count):
    # record_flights.py keeps whole plans of every aircraft
    yield from captured()
    yield from edges()
    while True:
        yield rng.choice((along, along, along, far, instant, instant, instant, instant, ties, flight, damaged, mode))(rng)


# ------------------------------------------------------------------------------------------------- plans

def stepped(place, north_m, east_m):
    """[longitude, latitude] this far from another, as plans store them."""
    return [round(place[0]+east_m/(DEGREE_M*math.cos(math.radians(place[1]))), 7), round(place[1]+north_m/DEGREE_M, 7)]


def way(rng, start, bearing, metres):
    """Points of one leg, a turn at each of them, sometimes one twice."""
    points = [list(start)]
    for _ in range(rng.choice((1, 1, 2, 3, 6)) if metres > 100 else rng.choice((1, 2, 5, 14))):
        length = metres*rng.uniform(.3, 1.)
        points.append(stepped(points[-1], length*math.cos(math.radians(bearing)), length*math.sin(math.radians(bearing))))
        if rng.random() < .06:
            points.append(list(points[-1]))
        bearing += rng.choice((0., rng.uniform(-30, 30), rng.choice((90., -90.))))
    return points, bearing


def metres_between(a, b):
    north, east = (b[1]-a[1])*DEGREE_M, (b[0]-a[0])*DEGREE_M*math.cos(math.radians(a[1]))
    return math.hypot(north, east)


def taxi_clock(rng, points, bearing):
    """Rows like those of models/ground_motion.prepare for a driven path."""
    marks = [0.]
    for a, b in zip(points, points[1:]):
        marks.append(marks[-1]+metres_between(a, b))
    if not marks[-1]:
        return None
    speeds = [0., *(rng.uniform(.4, 4.) for _ in marks[2:]), 0.] if len(marks) > 2 else [.5, 0.]
    times, headings = [rng.choice((4., 15., rng.uniform(0, 20)))], [bearing % 360]
    for index in range(1, len(marks)):
        times.append(times[-1]+max(.05, 2*(marks[index]-marks[index-1])/max(.1, speeds[index]+speeds[index-1])))
        headings.append((headings[-1]+rng.choice((0., rng.uniform(-9, 9)))) % 360)
    rows = dict(times_s=times, distances_m=marks, speeds_mps=speeds, headings_deg=headings)
    if rng.random() < .15:
        rows['heading_alignment'] = {'from_deg': rng.uniform(0, 360), 'duration_s': rng.uniform(.1, 9)}
    if rng.random() < .1:
        rows['pushback_end_m'] = marks[len(marks)//2]
    return rows


def made_plan(rng, longest_s=12.):
    """A flight as models/flight_plan.build_plan makes it, from the stand it leaves to the charger; short."""
    place = [round(127.+rng.gauss(0, .05), 7), round(37.5+rng.gauss(0, .05), 7)]
    bearing, clock, battery = rng.uniform(0, 360), 0., rng.choice((100., round(rng.uniform(20, 100), 2)))
    decks, hovers, cruise = ('deck:VP1', 'deck:VP2'), (rng.choice((30., 45.72)), rng.choice((30., 30.48))), round(rng.uniform(120, 600), 2)
    plan = {'schema_version': 1, 'legs': [], 'totals': {}}
    for number, (stage, kind, tilt_from, tilt_to) in enumerate(STAGES):
        deck, hover = decks[number > 4], hovers[number > 4]
        if kind == 'air' and rng.random() < .08 and stage != 'cruise':
            continue  # a corridor without a climb or without a descent of its own
        speed, extra = round(rng.uniform(1., 60.), 2), {}
        if kind == 'air':
            points, bearing = way(rng, place, bearing, rng.choice((300., 2500.)))
            low, high = {'climb': (hovers[0], cruise), 'cruise': (cruise, cruise), 'descent': (cruise, hovers[1])}[stage]
            ends = len(points)-1
            heights = [round(low+(high-low)*index/ends, 2) for index in range(len(points))]
            path = [[*point, height, 'agl'] for point, height in zip(points, heights)]
            if stage == 'climb':
                path[0][3] = decks[0]
            if stage == 'descent':
                path[-1][3] = decks[1]
        elif kind == 'vertical':
            up, down = [*place, hover, deck], [*place, 0., deck]
            path, speed = ([down, up] if stage == 'takeoff' else [up, down]), round(rng.uniform(1.5, 3.), 2)
            extra = {'climb_m': hover}
        elif stage == 'charge':
            path, speed = [[*place, 0., deck], [*place, 0., deck]], 0.
            extra = {'charger': None, 'gate': 'G1', 'charge_kwh': round(rng.uniform(0, 60), 2), 'charge_power_kw': 150.}
            if rng.random() < .3:
                extra['passenger_hold_s'] = round(rng.uniform(0, 9), 1)
        else:
            points, turned = way(rng, place, bearing, rng.choice((3., 14.)))
            path, speed = [[*point, 0., deck] for point in points], 4.
            motion = taxi_clock(rng, points, bearing)
            bearing = turned
            extra = {'taxi_nodes': ['G1', 'F1'], **({'ground_motion': motion} if motion else {})}
        place = path[-1][:2]
        length = round(sum(metres_between(a, b) for a, b in zip(path, path[1:])), 1)
        seconds = round(rng.uniform(.1, longest_s), 1) if rng.random() < .97 else 0.
        if extra.get('ground_motion') and rng.random() < .8:
            seconds = round(extra['ground_motion']['times_s'][-1]+rng.choice((4., 6., 0.)), 1)
        used = 0. if stage == 'charge' else rng.uniform(0, 4)
        leg = {'stage': stage, 'stage_label': stage.title(), 'kind': kind, 'segment': 'ABCFGJK-'[number], 'name': f'{stage} {number}',
               'tilt_start_deg': tilt_from, 'tilt_end_deg': tilt_to, 'path': path, 'distance_m': length if kind != 'vertical' else 0.,
               'duration_s': seconds, 'speed_mps': speed, **extra, 'start_s': round(clock, 1)}
        clock += seconds
        leg['end_s'] = round(clock, 1)
        leg['energy_kwh'] = -leg['charge_kwh'] if stage == 'charge' else round(used, 3)
        leg['battery_start_pct'] = round(battery, 2)
        battery = max(battery, 95.) if stage == 'charge' else max(0., battery-used)
        leg['battery_end_pct'] = round(battery, 2)
        plan['legs'].append(leg)
    plan['totals'] = {'duration_s': round(clock, 1), 'flight_duration_s': plan['legs'][-1]['start_s'],
                      'battery_start_pct': plan['legs'][0]['battery_start_pct'], 'waypoints': 4}
    return plan


def bare(plan, rng):
    """The same plan as an older or a hand-made file has it: whole numbers, points without a datum, parts missing."""
    for leg in plan['legs']:
        if rng.random() < .3:
            leg['path'] = [[int(value) if value == int(value) else value for value in point[:3]] for point in leg['path']]
        if rng.random() < .1:
            leg['path'] = [tuple(point) for point in leg['path']]
        for name in ('distance_m', 'speed_mps', 'tilt_end_deg', 'tilt_start_deg', 'battery_end_pct', 'end_s', 'start_s'):
            if rng.random() < .1 and leg[name] is not None:
                leg[name] = int(leg[name])
        for name in ('tilt_start_deg', 'tilt_end_deg', 'ground_motion'):
            if rng.random() < .1:
                leg.pop(name, None)
            elif rng.random() < .05:
                leg[name] = None
    if rng.random() < .3 and 'duration_s' in plan['totals']:
        plan['totals']['duration_s'] = rng.choice((int(plan['totals']['duration_s']), str(plan['totals']['duration_s']),
                                                   plan['totals']['duration_s']+rng.uniform(-20, 20), 0, 0., None))
    return plan


# ------------------------------------------------------------------------------------------------- calls

def along(rng):
    leg = rng.choice(made_plan(rng)['legs'])
    if rng.random() < .2:
        leg = bare({'legs': [leg], 'totals': {'duration_s': 1.}}, rng)['legs'][0]
    if rng.random() < .1:
        leg['path'] = leg['path'][:rng.randrange(0, 2)]
    if rng.random() < .2:
        leg = {'path': leg['path']}
    points = len(leg['path'])
    fraction = rng.choice((rng.random(), rng.random(), rng.random(), rng.uniform(-.3, 1.3), 0, 1, 0., 1.,
                           rng.randrange(points)/(points-1) if points > 1 else .5))
    return 'along_leg', (leg, fraction), {}


def far(rng):
    """A way across half the world: the last digit of a distance reaches the answer only there."""
    path = [[rng.uniform(-170, 170), rng.uniform(-80, 80), rng.uniform(0, 900.)] for _ in range(rng.randrange(2, 6))]
    return 'along_leg', ({'path': path}, rng.random()), {}


def moments(rng, plan):
    legs, total = plan['legs'], float(plan['totals'].get('duration_s') or 0.)
    return rng.choice((rng.uniform(0, total), rng.uniform(0, total), rng.uniform(0, total), rng.choice(legs)['end_s'],
                       rng.choice(legs)['start_s'], total, 0, 0., -1., total+5., round(rng.uniform(0, total))))


def instant(rng):
    plan = shortened(rng, made_plan(rng, longest_s=60.))
    exact = rng.random() < .7
    if not exact:
        plan = bare(plan, rng)
    heading = () if rng.random() < .3 else (rng.choice((rng.uniform(0, 360), 0., round(rng.uniform(0, 360), 2))),)
    second = moments(rng, plan)
    # Every caller counts in decimal numbers; a whole second would be stored as one.
    return 'state_at', (plan, float(second) if exact else second, *heading), {'text': True} if exact else {}


def shortened(rng, plan):
    """Sometimes a flight that begins with its climb, where nothing says yet which way it points, or one that does not say how long it takes."""
    if rng.random() < .1:
        del plan['legs'][0]
    if rng.random() < .05:
        del plan['totals']['duration_s']
    return plan


def ties(rng):
    """Every number of the state lies in the middle between two that can be stored."""
    whole = rng.randrange(1, 40)
    place = [whole+.00390625, whole+.00390625, whole+rng.choice((.125, .625))]
    leg = {'path': [place, list(place)], 'start_s': 0., 'end_s': 8., 'kind': rng.choice(('ground', 'air')), 'stage': 'cruise', 'distance_m': 32.,
           'speed_mps': whole+rng.choice((.125, .625, .045)), 'battery_start_pct': whole+.0625, 'battery_end_pct': whole+.0625}
    leg['tilt_start_deg'] = leg['tilt_end_deg'] = whole+rng.choice((.125, .625))
    return 'state_at', ({'legs': [leg], 'totals': {'duration_s': 8.}}, .0625*rng.randrange(1, 127), whole+rng.choice((.125, .625))), {'text': True}


def flight(rng):
    plan = shortened(rng, made_plan(rng, longest_s=rng.choice((3., 8., 20.))))
    exact = rng.random() < .8
    if not exact:
        plan = bare(plan, rng)
    rate = () if rng.random() < .3 else (rng.choice((1., 2, 2., 3., 5, 5., 7.3, 10., 50. if rng.random() < .1 else 4., 1, '5',
                                                     rng.uniform(1, 12))),)
    return 'run', (plan, *rate), {'text': True} if exact else {}


def damaged(rng):
    """One thing of a plan is not what it should be."""
    plan = made_plan(rng, longest_s=4.)
    leg = rng.choice(plan['legs'])
    place = rng.choice((leg, leg, leg, leg.get('ground_motion') or leg, plan['totals'], plan))
    name = rng.choice(sorted(place))
    if name == 'duration_s' and place is plan['totals']:
        place[name] = rng.choice((None, 'long', [], math.nan))
    elif rng.random() < .6:
        del place[name]
    else:
        # An empty dict in place of a list answers another error than an empty list, and only in Python.
        place[name] = rng.choice((None, 'x', [], [] if isinstance(place[name], list) else {}, 0, -1., math.nan))
    if rng.random() < .3:
        return 'along_leg', (leg, rng.random()), {}
    if rng.random() < .4:
        return 'run', (plan, 2.), {}
    return 'state_at', (plan, rng.uniform(0, 30.), 10.), {}


def mode(rng):
    return 'mode_of', (rng.choice((rng.uniform(-10, 100), 5, 85, 5., 85., 4.999999, 5.0000001, 84.9999999, 0, 90, math.nan)),), {}


def edges():
    yield 'constants', (), {}
    here = [127, 37.5, 12, 'agl']
    centimetre = 8.993216059187305e-08  # so many degrees of the equator are .01 m, and the next number is more
    for path in (None, [], (), [here], [here[:3]], [here, here], [here[:3], here[:3]], [[127, 37.5, 0], [127, 37.5, 30]],
                 [here, [127.00000001, 37.5, 13, 'msl']], [here, [127.0000002, 37.5, 13, 'msl']], [here, here, [127.001, 37.5, 90, 'msl']],
                 [here, [127.001, 37.5, 12, 'x'], [127.001, 37.5, 12, 'y'], [127.002, 37.5, 12, 'z']],
                 [[179.9999, 0, 0], [-179.9999, 0, 0]], [[0, 89.9999, 0], [180, 89.9999, 0]], [[0, 0, 0], [180, 0, 0]],
                 [[0, 0, 0], [centimetre, 0, 9]], [[0, 0, 0], [math.nextafter(centimetre, 1), 0, 9]], [[0, 0, 0], [math.nextafter(centimetre, 0), 0, 9]],
                 *([[0., latitude, 0.], [180., -latitude, 5.]] for latitude in (.08, .12, .31, .5, 45.)),  # rounded, some are more than half around
                 [[127, 37.5, 0, 'a'], [127, 37.5, 10, 'b'], [127, 37.5, 30, 'c']], [[127, 37.5, 0], [127, 37.5, 30], [127.001, 37.5, 90]],
                 [[127, 37, 0, None], [127, 38, 5, 3]], [[127, 37], [127, 38]], [['a', 37, 0], [127, 38, 5]], [7, 8], 5, 'ab'):
        for fraction in (0., .25, .5, 1., -1, 2, math.nan):
            yield 'along_leg', ({'path': path}, fraction), {}
    yield 'along_leg', ({}, .5), {}
    yield 'along_leg', (None, .5), {}
    yield 'along_leg', ({'path': [here, here]}, 'x'), {}
    leg = {'path': [here, [127.001, 37.5, 90, 'msl']], 'start_s': 0, 'end_s': 10, 'duration_s': 10, 'battery_start_pct': 100,
           'battery_end_pct': 90, 'kind': 'air', 'stage': 'climb', 'distance_m': 88, 'speed_mps': 9}
    for change in ({}, {'distance_m': 1}, {'distance_m': 1.0001}, {'distance_m': 0}, {'distance_m': 0, 'stage': 'charge', 'kind': 'ground'},
                   {'distance_m': 0, 'kind': 'ground'}, {'kind': 'vertical', 'stage': 'charge'}, {'kind': 'vertical'}, {'end_s': 0},
                   {'stage': 'charge', 'kind': 'ground'}, {'stage': 'charge', 'kind': 'ground', 'distance_m': .5}, {'distance_m': 1.0001, 'path': [here]},
                   {'end_s': 3}, {'start_s': 12}, {'path': []}, {'path': [here]}, {'path': None}, {'path': [[127, 37, 90], [127, 37.001, 0]]},
                   {'ground_motion': {}}, {'ground_motion': {'times_s': [0., 9.]}}, {'ground_motion': [1]},
                   {'ground_motion': {'times_s': [], 'distances_m': [], 'speeds_mps': []}},
                   {'ground_motion': {'times_s': [1., 9.], 'distances_m': [0., 88.], 'speeds_mps': [0., 0.]}},
                   {'ground_motion': {'times_s': [1., 9.], 'distances_m': [0., 88.], 'speeds_mps': [0., 0.], 'headings_deg': [350., 10.]}},
                   {'tilt_start_deg': '5', 'tilt_end_deg': 90}, {'tilt_end_deg': 'x'}, {'tilt_end_deg': 84.99999}, {'stage': None}, {'kind': 4}):
        plan = {'legs': [dict(leg, **change)], 'totals': {'duration_s': 10}}
        for seconds in (0, 5, 9.99, 10, 11):
            yield 'state_at', (plan, seconds), {}
        yield 'run', (plan, 1), {}
    yield 'state_at', ({'legs': [leg]}, 5), {}
    yield 'state_at', ({'legs': [leg], 'totals': None}, 5), {}
    yield 'state_at', ({'legs': []}, 5), {}
    yield 'state_at', ({}, 5), {}
    yield 'state_at', (None, 5), {}
    yield 'state_at', ({'legs': [leg, {}], 'totals': {'duration_s': 20}}, 15), {}
    yield 'state_at', ({'legs': [{'end_s': 10}, dict(leg, start_s=10, end_s=20)], 'totals': {'duration_s': 20}}, 15), {}
    yield 'state_at', ({'legs': [leg], 'totals': {'duration_s': 10}}, 'x'), {}
    yield 'state_at', ({'legs': [leg], 'totals': {'duration_s': 10}}, math.nan), {}
    for plan in (None, {}, {'legs': None}, {'legs': []}, {'legs': [], 'totals': 3}):
        yield 'run', (plan,), {}
    plan = {'legs': [leg], 'totals': {'duration_s': 10}}
    for rate in (0, .99999, 1, 50, 50.0001, -5, math.nan, math.inf, None, 'fast', '7', [], True):
        yield 'run', (plan, rate), {}
    yield 'run', ({'legs': [leg]}, 5), {}
    yield 'run', ({'legs': [leg], 'totals': {'duration_s': .0004}}, 5), {}  # one state: the last one is no later
    yield 'run', ({'legs': [leg], 'totals': {'duration_s': 10.0004}}, 5), {}
    yield 'run', ({'legs': [leg], 'totals': {'duration_s': math.nan}}, 5), {}


def run(case):
    from engine.simulation import flight_simulation
    name, arguments, asked = case
    if name == 'constants':
        return (flight_simulation.SCHEMA_VERSION, flight_simulation.DEFAULT_RATE_HZ, flight_simulation.RATE_RANGE_HZ, flight_simulation.ENGINE)
    try:
        answer = getattr(flight_simulation, name)(*copy.deepcopy(arguments))
    except (TypeError, AttributeError):  # Python names the operator that failed, the C++ module the argument
        return 'TypeError'
    if asked.get('text'):  # stored as text, where 0 is not 0.0
        return answer, hashlib.sha256(json.dumps(answer).encode()).hexdigest()
    return answer
