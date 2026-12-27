"""solutions/aam/integrated_operations/mission/route_eta.py: seconds that are left on a route; and the entry estimates that are kept."""
import math

MODELS = (None, 'quad_tilt1600', 'front_tilt1600', 'joby_tilt6', 'kp2a_tilt', 'amvlab_tilt8')
CALM = dict(version=1, temperature_c=15., pressure_hpa=1013.25, wind_north_mps=0., wind_east_mps=0., rain_mm_h=0., snow_water_mm_h=0.)
POLICIES = ({}, {'traffic_right_m': 10.}, {'pilot_self_hold': False}, {'approach_brake_mps2': .4},
            {'approach_brake_mps2': 0, 'climb_rate_mps': 4}, {'approach_brake_mps2': 9., 'reverse_transition_s': 5},
            {'climb_rate_mps': .05, 'descent_rate_mps': 0., 'landing_rate_mps': .3}, {'approach_horizontal_speed_mps': 25., 'descent_rate_mps': 4.},
            {'approach_horizontal_speed_mps': 0., 'reverse_transition_s': 45., 'traffic_right_m': 10})


def cases(rng, count):
    # python tests/native_parity/real_day.py --from-s 900 --call solutions.aam.integrated_operations.mission.route_eta:remaining_seconds
    yield from (('real', call) for call in captured()[:max(100, count//3)] if call[0] == 'remaining_seconds')
    for distance, first, last, acceleration in ((0, 5, 10, 1), (-1, 5., 10., 1.), (50., 0., 10., 1.), (150., 0., 10., 1.), (50., 10., 1., 1.), (50., 10., 10., 2.),
                                                (1e-9, 0., 60., 1.5), (50., -3., 10., 1.), (50., 10., 0., 1.), (50., 10., -4., 1.), (51.2, 10., 3., .7),
                                                (49.5, 10., .1, 1.), (0, -3., 10., 1.), (-1., -3., 10., 1.),
                                                # the ramp ends exactly at the end of the way, and the square root has another last bit
                                                (1029.8166666666668, 11.2, 56.7, 1.5), (508.25666666666666, 39.9, 8.2, 1.5)):
        yield 'travel_time', (distance, first, last, acceleration)
    for tenth in (8.983111749910169e-07, 8.98311174991017e-07, 8.9876e-07):  # degrees of latitude that are exactly 0.1 m, one bit more, 0.10005 m
        for up in (0., 30., -30.):
            for stage in ('climb', 'landing'):
                legs = [(stage, [(0., 127., 100.), (tenth, 127., 100.+up), (tenth, 127.001, 100.+up)], 1.)]
                yield from (('remaining', (dict(model='kp2a_tilt', phases=legs), {}, dict(heading=heading))) for heading in (0., 90.))
    for model in ('unknown_model', "o'brien", ''):
        yield 'remaining', (dict(model=model, phases=[]), {}, {})
        yield 'estimates', ({}, [('known', dict(model=model, phases=[]), 0.), ('estimate', dict(model=model, phases=[]), 0.)])
    hop = dict(model='quad_tilt1600', phases=[('takeoff', [(37.5, 127., 20.), (37.5, 127., 50.)], 2.5), ('climb', [(37.5, 127., 50.), (37.51, 127.002, 300.)], 40.),
                                              ('descent', [(37.51, 127.002, 300.), (37.52, 127.01, 60.)], 30.)])
    yield from (('estimates', overflow(rng, hop, number, .001)) for number in (1023, 1024, 1025, 1100))  # different to the third decimal: thrown away once
    yield 'estimates', overflow(rng, route(rng, 'quad_tilt1600'), 60, .0001)  # the same question, asked with other headings
    yield 'estimates', overflow(rng, hop, 2100, .0004)
    for way in (route(rng, 'quad_tilt1600'), route(rng, 'joby_tilt6'), route(rng, 'kp2a_tilt')):
        yield from (('estimates', ({}, [('estimate', way, 10.), ('known', other, 10.), ('estimate', other, 10.), ('known', way, 10.)])) for other in variants(way))
    one, other = {'approach_brake_mps2': 9., 'reverse_transition_s': 5}, {'reverse_transition_s': 5, 'approach_brake_mps2': 9.}
    yield 'estimates', (one, [('estimate', way, 1.0005), ('known', way, 1.), ('known', way, 1.001), ('policy', other), ('known', way, 1.), ('quiet', [(way, 1.), (way, 2.)])])
    windy = dict(CALM, wind_east_mps=3.)             # the weather is a part of the question, not of the answer
    yield 'estimates', ({}, [('estimate', way, 1.), *(step for sky in (CALM, windy, CALM, None) for step in (('weather', sky), ('known', way, 1.), ('estimate', way, 2.)))])
    bends = [(37.5+at*6e-5, 127.+at % 2*2e-5, 20.) for at in range(14)]  # beside the steady taxi path: the first turn is not the one of the plan
    yield 'remaining', (dict(model=None, phases=[('gate_out', bends, 4.)]), {}, dict(position=(37.50015, 127.00004, 20.), segment_index=2, velocity=(4., 0., 0.), heading=0.))
    asked = [(dict(hop, model='joby_tilt6'), rng.uniform(0, 360))]  # more than are kept, asked for at once
    asked += [(asked[0][0], rng.uniform(0, 360)) for _ in range(1099)]
    yield 'estimates', ({}, [('many', asked), *(('known', *asked[at]) for at in (0, 1, 75, 76, 77, 1023, 1024, 1025, 1099)), ('many', asked[:30])])
    while True:
        chance = rng.random()
        if chance < .06:
            yield 'travel_time', (rng.uniform(0, 400), rng.uniform(0, 60), rng.uniform(0, 60), rng.uniform(.3, 2.5))
        elif chance < .16:
            yield 'estimates', questions(rng)
        elif chance < .26:
            yield 'remaining', taxi(rng)
        elif chance < .4:
            yield 'remaining', one_leg(rng)
        else:
            spec = route(rng)
            yield 'remaining', (spec, rng.choice((POLICIES[0], *POLICIES)), observation(rng, spec))
            seen = {name: value for name, value in observation(rng, spec).items() if name != 'end_index'}
            index = seen.setdefault('first_index', 0)
            if index < len(spec['phases']) and spec['phases'][index][0] == 'gate_out':
                seen.pop('position', None)  # an aircraft on the ground asks from its pad
            yield 'entry_path', (spec, rng.choice((POLICIES[0], *POLICIES)), seen)


def route(rng, model=False):
    """The phases of a flight; some of them missing, bent, without length or with a single point."""
    here = [37.5+rng.uniform(-.05, .05), 127.+rng.uniform(-.05, .05), rng.choice((0., 20., rng.uniform(0, 80)))]
    phases = []

    def go(stage, legs, speed, spread, climb=0.):
        points = [tuple(here)]
        for _ in range(legs):
            here[0] += rng.choice((0., rng.gauss(0, spread), spread))
            here[1] += rng.choice((0., rng.gauss(0, spread)))
            here[2] += climb/max(1, legs)*rng.choice((1., 1., rng.uniform(-1, 2)))
            points.append(tuple(here))
        phases.append((stage, points, speed))

    if rng.random() < .1:
        go(rng.choice(('parked', 'charge', 'gate_in')), rng.choice((0, 2)), 0., 1e-4)
    if rng.random() < .85:
        go('gate_out', rng.choice((0, 1, 3, 11, 12, 13, 40)*9+(2048, 2049)), rng.choice((0., 2., 4.115, 3, 8., 20.)),
           rng.choice((1.3e-4, 5e-5, 1e-6)), rng.choice((0., 0., 0., 1e-6, .5)))
    if rng.random() < .1:
        go('parked', 1, 0., 0.)
    if rng.random() < .9:
        go('takeoff', rng.choice((1, 1, 2)), rng.choice((2.5, 5.)), rng.choice((0., 0., 1e-4)), rng.uniform(10, 60))
    for _ in range(rng.choice((0, 1, 1, 2))):
        go('climb', rng.randrange(1, 5), rng.choice((12., 15., 15.0001, 30., 60, 66.87772)), rng.choice((.003, .01)), rng.uniform(-50, 300))
    for _ in range(rng.choice((0, 1, 1, 1, 3))):
        go('cruise', rng.randrange(1, 9), rng.choice((12., 15., 40., 66.87772, 90.)), rng.choice((.01, .03, 1e-3)), rng.choice((0., 0., rng.uniform(-80, 80))))
    if rng.random() < .15:
        go(rng.choice(('hold', 'hold_return', 'hold_exit')), rng.choice((1, 4)), rng.choice((0., 8.)), .001, rng.uniform(-5, 5))
    if rng.random() < .9:
        go('descent', rng.randrange(0, 6), rng.choice((8., 10., 30., 66.)), rng.choice((.002, .008)), rng.uniform(-300, 10))
    if rng.random() < .9:
        go('landing', rng.choice((1, 1, 2, 3)), rng.choice((1.2, 2.5, 0.)), rng.choice((0., 1e-7, 2e-6)), rng.uniform(-60, 0))
    if rng.random() < .6:
        go('gate_in', rng.choice((1, 5)), 4., 1e-4)
        go(rng.choice(('charge', 'parked')), rng.choice((0, 1)), 0., 0.)
    if rng.random() < .05:
        phases.append((rng.choice(('cruise', 'gate_out')), [], 30.))
    return dict(model=rng.choice(MODELS) if model is False else model, phases=phases)


def bearing(a, b):
    return math.degrees(math.atan2((b[1]-a[1])*111320.*math.cos(math.radians((a[0]+b[0])*.5)), (b[0]-a[0])*111320.))


def ahead(degrees, speed, down):
    return math.cos(math.radians(degrees))*speed, math.sin(math.radians(degrees))*speed, down


def taxi(rng):
    """From the stand to the pad: level, a point every few metres, at a steady speed, as every aircraft does it before its flight."""
    speed, here, course, points = rng.choice((.8, 1.2, 4.115, 3., 3, 7.2, 14.9, 15., 16.)), [37.5, 127.], rng.uniform(0, 360), []
    square, axis = rng.random() < .3, rng.randrange(4)  # square: along the meridian and the parallel, so that one bearing is the next one to the last bit
    for _ in range(rng.choice((11, 12, 13, 14, 15, 31, 61))):
        points.append((*here, 20.))
        course += rng.choice((0., 0., 0., 3., 4.999, 5.001, 20., -45., 90.))
        length = rng.choice((.5, 2., 5., 12.))/111320
        if square:
            axis += rng.choice((0, 0, 0, 1, 3))
            here[axis % 2] += length*(1 if axis % 4 < 2 else -1)
        else:
            here[0] += math.cos(math.radians(course))*length
            here[1] += math.sin(math.radians(course))*length/math.cos(math.radians(37.5))
    pad, up = points[-1], (*points[-1][:2], 50.)
    phases = [('gate_out', points, speed), *([('takeoff', [pad, up], 2.5)] if rng.random() < .5 else ())]
    if rng.random() < .3:
        phases.append(('climb', [phases[-1][1][-1], (up[0]+.004, up[1]+rng.choice((0., .004)), 300.)], 40.))
    segment, share = rng.randrange(-1, len(points)+1), rng.choice((0., 1., rng.random()))
    a, b = points[min(max(segment, 0), len(points)-2)], points[min(max(segment+1, 1), len(points)-1)]
    moving = rng.choice((None, 0., speed, speed, rng.uniform(0, speed)))
    return dict(model=rng.choice(MODELS), phases=phases), rng.choice(POLICIES), dict(
        first_index=0, segment_index=segment, position=(a[0]+share*(b[0]-a[0]), a[1]+share*(b[1]-a[1]), 20.), heading=bearing(a, b),
        velocity=None if moving is None else ahead(bearing(a, b), moving, 0.), end_index=rng.choice((None, 1)))


def one_leg(rng):
    """A single leg seen in flight: the sum is so short that the last bit of each part shows."""
    a = (37.5+rng.uniform(-.05, .05), 127., 0.)
    b = (a[0]+rng.gauss(0, 3e-4), 127.+rng.gauss(0, 3e-4), rng.choice((0., .1, .10000000000000002, .10005, .5, -.5, rng.uniform(-9, 9))))
    if rng.random() < .3:
        b = (*a[:2], b[2])  # straight up or down
    speed = rng.choice((0., .5, .9, 1., 3., 10., 15., 15.5, 30.))
    course = bearing(a, b)+rng.choice((0., 0., 4.999, 5.002, -5.002, rng.uniform(-180, 180)))
    phases = [(rng.choice(('gate_out', 'takeoff', 'climb', 'cruise', 'descent', 'landing')), [a, b], speed)]
    return dict(model=rng.choice(MODELS), phases=phases), rng.choice(POLICIES), dict(
        first_index=0, segment_index=0, position=a, heading=bearing(a, b)+rng.choice((0., 4.998, 5.002, -5.002, 180., rng.uniform(-180, 180))),
        velocity=rng.choice((None, (1.0000000000000002, 0., 0.), ahead(course, rng.choice((0., speed, rng.uniform(0, 30))), rng.uniform(-3, 3)))),
        tilt_deg=rng.choice((None, 0., 45., 88., 90.)))


def observation(rng, spec):
    phases, seen = spec['phases'], {}
    if rng.random() < .25 or not phases:
        if rng.random() < .5:
            seen['heading'] = rng.choice((0, 0., None, -0., 90., rng.uniform(0, 360)))
        if rng.random() < .5:
            seen['end_index'] = rng.choice((None, rng.randrange(0, len(phases)+1)))
        return seen
    index = rng.randrange(0, len(phases))
    points = phases[index][1] or [(37.5, 127., 30.)]
    segment = rng.choice((0, 0, rng.randrange(0, len(points)+1), rng.randrange(0, len(points)), -1))
    at = points[min(max(segment, 0), len(points)-1)]
    near = rng.choice((0., 1e-7, 9e-7, 1e-4, .003))
    place = (at[0]+rng.uniform(-near, near), at[1]+rng.uniform(-near, near), at[2]+rng.choice((0., .1, -.1, .05, .5, -.5, rng.uniform(-30, 30))))
    seen.update(first_index=index, **({} if rng.random() < .1 else {'segment_index': segment}))
    if rng.random() < .85:
        seen['position'] = rng.choice((place, list(place)))
    if rng.random() < .8:
        seen['velocity'] = rng.choice(((0., 0., 0.), [rng.gauss(0, 20), rng.gauss(0, 20), rng.gauss(0, 3)], (1., 0., 0.), (1.0000001, 0., -2.), (1.0000000000000002, 0., 0.),
                                       (rng.uniform(-60, 60), rng.uniform(-60, 60), rng.uniform(-8, 8)), None))
    if rng.random() < .8:
        seen['heading'] = rng.choice((None, 0, 0., 5., 355., rng.uniform(0, 360), rng.uniform(-180, 180)))
    if rng.random() < .7:
        seen['tilt_deg'] = rng.choice((None, 0., 90., 90, 45., 120., rng.uniform(-10, 100)))
    if rng.random() < .8:
        seen['end_index'] = rng.choice((None, len(phases), rng.randrange(index, len(phases)+1)))
    return seen


def overflow(rng, way, count, step):
    """One route asked for with ever other headings, then the first ones again."""
    start = rng.randrange(300)+.0002
    headings = [start+step*index for index in range(count)]
    return {}, [*(('estimate', way, heading) for heading in headings), *(('known', way, heading) for heading in (*headings[:3], *headings[-3:])),
                ('many', [(way, heading) for heading in (*headings[:2], *headings[-2:])])]


def variants(way):
    """Routes that ask the same question, and some that ask nearly the same one."""
    phases, stand = way['phases'], [(37.5, 127., 20.)]
    yield dict(way, phases=[*phases[:-1], *([('landing', [(37., 127., 9.), (37., 127., 0.)], 1.)] if phases else [])])  # the end after the descent begins does not count
    yield dict(way, phases=[(stage, points[:1] if stage in ('gate_out', 'parked', 'charge', 'gate_in') else points, speed) for stage, points, speed in phases])  # the taxi neither
    yield dict(way, phases=[('parked', stand, 0.), ('charge', stand, 0.), ('gate_in', stand, 4.), *phases])
    yield dict(way, model=None)  # the usual coefficients are those of one model, and still it is another question
    for at, (stage, points, speed) in enumerate(phases):
        yield dict(way, phases=[*phases[:at], (stage, points, speed+.5), *phases[at+1:]])
        yield dict(way, phases=[*phases[:at], ('hold', points, speed), *phases[at+1:]])
        yield dict(way, phases=[*phases[:at], (stage, [(*point[:2], point[2]+1.) for point in points], speed), *phases[at+1:]])


def questions(rng):
    """What the engine asks: whole days at once, one route again and again, copies of it, other rules, another weather."""
    ways = [route(rng) for _ in range(rng.randrange(1, 6))]
    ways += [dict(way, model=rng.choice(MODELS)) for way in ways[:2]]
    for way in ways[:2]:
        several = list(variants(way))
        ways += rng.sample(several, 3)
    headings = [None, 0, 0., -0., .0004, -.0004, 90., 90.0004, 89.9996, 1., 1.0005, 1.001, rng.uniform(0, 360)]
    steps = []
    for _ in range(rng.randrange(3, 14)):
        chance = rng.random()
        if chance < .3:
            steps.append(('known', rng.choice(ways), rng.choice(headings)))
        elif chance < .7:
            steps.append(('estimate', rng.choice(ways), rng.choice(headings)))
        elif chance < .85:
            steps.append((rng.choice(('many', 'many', 'quiet')), [(rng.choice(ways), rng.choice(headings)) for _ in range(rng.randrange(0, 9))]))
        elif chance < .93:
            steps.append(('policy', rng.choice(POLICIES)))
        else:
            steps.append(('weather', rng.choice((None, CALM, dict(CALM, wind_east_mps=3.)))))
    return rng.choice((POLICIES[0], *POLICIES)), steps


def built(spec):
    from engine.simulation.scenario_engine import Phase, Route
    return Route('way', [Phase(stage, stage, points, 60., speed) for stage, points, speed in spec['phases']], {}, {}, spec['model'])


def real(arguments):
    from engine.simulation.scenario_engine import Phase, Route
    return rebuild(arguments, Phase=lambda fields: Phase(fields['stage'], fields['label'], fields['points'], fields['duration_s'], fields['speed_mps']),
                   Route=lambda fields: Route('way', fields['phases'], {}, {}, fields['flight_model']))


class Kept:
    """The estimates one caller keeps: a class of its own in the new program, a part of the pilots in the reference."""

    def __init__(self, policy):
        from solutions.aam.integrated_operations.mission import route_eta
        self.own = None
        if hasattr(route_eta, 'EntryEstimates'):
            from models import vehicle_flight_models
            self.own = route_eta.EntryEstimates(vehicle_flight_models.catalog(), policy)
        else:
            from solutions.aam.integrated_operations.mission.scenario_pilots import ScenarioPilots
            self.pilots = ScenarioPilots(object(), policy=policy)

    def known(self, route, heading):
        return self.pilots.cached_entry_estimate(route, heading) if self.own is None else self.own.known(route, heading)

    def estimate(self, route, heading):
        return self.pilots.estimate_to_entry(route, heading) if self.own is None else self.own.estimate(route, heading)

    def many(self, requests):
        told = []
        answers = (self.pilots if self.own is None else self.own).estimate_many(requests, on_progress=lambda done, total: told.append((done, total)))
        return answers, told

    def quiet(self, requests):
        return (self.pilots if self.own is None else self.own).estimate_many(iter(requests))

    def policy(self, policy):
        if self.own is None:
            self.pilots.policy = dict(policy)
        else:
            self.own.set_policy(policy)

    def weather(self, sample):
        if self.own is None:
            self.pilots.set_departure_weather(sample, [])
        else:
            self.own.set_weather(sample)


def run(case):
    from solutions.aam.integrated_operations.mission import route_eta
    name, given = case
    if name == 'travel_time':
        return route_eta.travel_time(*given)
    if name == 'real':
        return route_eta.remaining_seconds(*real(given[1]), **real(given[2]))
    if name == 'entry_path':
        spec, policy, seen = given
        return [(seconds, tuple(place)) for seconds, place in route_eta.entry_path(built(spec), policy, **seen)]
    if name == 'remaining':
        spec, policy, seen = given
        return route_eta.remaining_seconds(built(spec), policy, **seen)
    policy, steps = given
    ways, answers, kept = {}, [], Kept(policy)

    def way(spec):  # the engine asks with the same object many times
        return ways.setdefault(id(spec), None) or ways.__setitem__(id(spec), built(spec)) or ways[id(spec)]

    for step in steps:
        if step[0] in ('many', 'quiet'):
            answers.append(getattr(kept, step[0])([(way(spec), heading) for spec, heading in step[1]]))
        elif step[0] in ('policy', 'weather'):
            getattr(kept, step[0])(step[1])
        else:
            try:
                answers.append(getattr(kept, step[0])(way(step[1]), step[2]))
            except ValueError as error:
                answers.append(str(error))
    return answers if len(answers) < 200 else (len(answers), math.fsum(answer for answer in answers[:-7]), answers[::97], answers[-7:])
