"""mission/campus_observation.py and mission/campus_landing.py: the courses over the campus, flown by themselves and by hand, and the
landing on what a camera has seen, opened the way the page opens them. Every state for the screen is compared (a hash over all of them and
a few to read), and so is the log.

The detector of the landings is written here: it looks a few times a second and says what it saw, late, wrongly or not at all."""
import hashlib
import json
import math
from pathlib import Path
import random
import re
import runpy
import shutil

COMMAS = True

COMPARE_INPUTS = False
drone_flights = runpy.run_path(str(Path(__file__).with_name('drone_flights.py')))
flights, opener = drone_flights['flights'], drone_flights['opener']
COURSES = ('campus_arts', 'campus_street_users', 'campus_library', 'campus_library_corner', 'campus_lakeside', 'campus_loop', 'campus_round_trip')
WINDS = (False, True, {'speed_mps': 6, 'from_deg': 90}, {'speed_mps': 9.5, 'from_deg': 200.}, {'speed_mps': 0, 'from_deg': 12})
BAD_LOOKS = (None, 'H', [], {}, {'armed': True}, {'armed': 1, 'hold': False}, {'armed': True, 'hold': None}, {'armed': True, 'hold': 0},
             {'armed': None, 'hold': True}, {'hold': True})
BAD_TARGETS = ('H', 3, [], {}, {'source': 'X', 'north_m': 0, 'east_m': 0}, {'source': None}, {'source': ['H']}, {'source': 'H'},
               {'source': 'H', 'north_m': True, 'east_m': 0}, {'source': 'H', 'north_m': '1', 'east_m': 0}, {'source': 'V', 'north_m': 1e6, 'east_m': 0},
               {'source': 'V', 'north_m': float('nan'), 'east_m': 0}, {'source': 'point', 'north_m': 0, 'east_m': float('inf')})
BAD_TIMES = (None, True, '3', float('nan'), float('inf'), -1, -.01, [], 0)


# ------------------------------------------------------------------ what is flown

def request_for(rng, trial):
    return {'type': 'start', 'family': 'multirotor', 'model': 'camera', 'scenario': 'free', 'mode': rng.choice(['normal', 'sport', 'cinema']),
            'wind': rng.choice(WINDS), 'urban_trial': trial}


def by_itself(rng):
    trial = rng.choice(COURSES)
    request = request_for(rng, trial)
    if trial == 'campus_lakeside':
        request['observation_level'] = rng.choice(['standard', 'low', 'low', 'high'])
        request['traffic'] = rng.choice(['crossing', 'parking_pass', 'calm'])
    elif trial == 'campus_loop':
        request['observation_level'] = rng.choice(['standard', 'low'])
        request['traffic'] = rng.choice(['crossing', 'standard'])
    plan = [('action', 'takeoff', None), ('step', rng.randint(200, 1500))]
    for _ in range(rng.randint(0, 3)):
        plan.append(rng.choice([('action', 'pause', None), ('snapshot',), ('set', 'forecasting', rng.random() < .5), flights.one_action(rng),
                                ('set', 'battery_pct', rng.choice([14., 15.2, 4.1, 60.]))]))
        plan.append(('step', rng.randint(1, 60)))
    if rng.random() < .4:
        plan += [('set_input', flights.sticks(rng)), ('step', rng.randint(20, 160))]
    if rng.random() < .4:
        plan += [('set_input', {}), ('action', rng.choice(['land', 'return', 'land']), None), ('step', rng.randint(60, 500)),
                 ('action', 'takeoff', None), ('step', 60)]
    return dict(request=request, orders=plan)


def by_hand(rng):
    trial = rng.choice(('campus_lakeside', 'campus_lakeside', 'campus_library', 'campus_arts', 'campus_street_users'))
    request = {**request_for(rng, trial), 'pilot': 'manual'}
    if trial == 'campus_lakeside':
        request['observation_level'] = rng.choice(['standard', 'low'])
    plan = []
    for _ in range(rng.randint(2, 7)):
        plan += [('set_input', flights.sticks(rng)), ('step', rng.randint(10, 120))]
        if rng.random() < .3:
            plan += [flights.one_action(rng), ('step', rng.randint(1, 10))]
    if rng.random() < .5:  # down by hand, and off again on the climb key
        plan += [('set_input', {'climb': -1}), ('step', 300), ('set_input', {'climb': 1, 'forward': .5}), ('step', 90)]
    if rng.random() < .5:  # on into the nearest wall
        plan += [('set_input', {'forward': 1}), ('step', rng.randint(200, 700))]
    return dict(request=request, orders=plan)


def the_whole_course(rng, trial=None):
    """To the end of a short one, or over the end of a lap by the lake."""
    if (trial or rng.choice(('campus_street_users', 'campus_lakeside'))) == 'campus_street_users':
        return dict(request=request_for(rng, 'campus_street_users'), orders=[('action', 'takeoff', None), ('until', 'complete', 4500), ('step', 9)])
    plan = [('action', 'takeoff', None), ('until', 'lap', 5000), ('step', 90)]
    if rng.random() < .5:
        plan += [('set', 'battery_pct', 15.01), ('until', 'complete', 4500), ('step', 4)]
    return dict(request={**request_for(rng, 'campus_lakeside'), 'observation_level': 'low'}, orders=plan)


def landing(rng, trial='campus_landing'):
    eyes = dict(seed=rng.randrange(10**9), every=rng.choice([1, 3, 3, 5, 9]), late=rng.choice([0., .04, .12, .3]), wrong=rng.choice([0., 0., .02, .15]),
                blocked=rng.choice([0., .01, .04]), lost=rng.choice([0., .05, .3]), source=rng.choice(['H', 'V', 'point']), low=rng.choice([0., .65, .9, 1.4]),
                shift=[rng.uniform(-2.5, 2.5), rng.uniform(-2.5, 2.5)], wander=rng.choice([0., .02, .1, .5]))
    plan = [rng.choice([('action', 'departure_scan', None), ('look', BAD_LOOKS[rng.randrange(len(BAD_LOOKS))]), ('action', 'takeoff', None),
                        ('step', 3), ('set_input', flights.sticks(rng)), ('snapshot',)]) for _ in range(rng.randint(0, 4))]
    plan += [('see',), ('action', 'takeoff', None), ('land', 900 if trial == 'campus_landing' else 3300)]
    for _ in range(rng.randint(0, 3)):
        plan += [rng.choice([('action', 'pause', None), ('action', rng.choice(['land', 'return', 'cancel_assist', 'cruise']), None),
                             ('action', 'takeoff', None), ('action', 'departure_scan', None), ('set', 'phase', 'landing'), ('step', 40),
                             ('set', 'battery_pct', 3.9), ('set_input', {'forward': 1}), ('set_input', {}), ('look', rng.choice(BAD_LOOKS))]),
                 ('land', rng.randint(20, 200))]
    return dict(request=request_for(rng, trial), eyes=eyes, orders=plan)


def disturbed_landing(rng):
    """The parts of the way down that something goes wrong in."""
    case = landing(rng)
    case['eyes'].update(wrong=0., blocked=0., lost=0., late=0., every=3)
    at = rng.choice(['ready', 'aligning', 'descending', 'descending'])
    case['orders'] = [('see',), ('action', 'takeoff', None), ('until_phase', at, 1200), ('land', rng.randint(0, 120)),
                      rng.choice([('action', 'pause', None), ('look', rng.choice(BAD_LOOKS)), ('step', rng.randint(10, 90)), ('jump', rng.uniform(.3, 1.2)),
                                  ('set', 'phase', 'landing'), ('disarm',)]),
                      rng.choice([('step', 60), ('action', 'pause', None), ('land', 5)]), ('land', 700)]
    return case


def courses(rng):
    """The functions that make a course ready."""
    line = [(0., 0.)]
    for _ in range(rng.randint(1, 9)):
        line.append((line[-1][0] + rng.choice([rng.uniform(-60, 60), rng.randint(1, 30)]), line[-1][1] + rng.uniform(-60, 60)))
    chainage = [0.]
    for a, b in zip(line, line[1:]):
        chainage.append(chainage[-1] + math.dist(a, b))
    marks = sorted(rng.uniform(0, chainage[-1]) for _ in range(rng.randint(2, 6)))
    if rng.random() < .3:
        marks[rng.randrange(len(marks))] = rng.choice([*chainage, marks[0], round(marks[-1])])
    offsets = [[mark, 0 if index in (0, len(marks) - 1) and rng.random() < .97 else rng.uniform(-5, 5)] for index, mark in enumerate(marks)]
    area = dict(north_m=rng.uniform(-3, 3), east_m=rng.uniform(-3, 3), radius_m=rng.choice([6.5, 6.5, 5, 40., 0, -1, math.inf]))
    pads = [dict(symbol=rng.choice('HHHX') if index else rng.choice('VVVH'), north_m=area['north_m'] + rng.uniform(-3, 3), east_m=area['east_m'] + rng.uniform(-3, 3),
                 side_m=rng.choice([3.4, 2., 0, -1.]) if rng.random() < .3 else 1.5, heading_deg=rng.choice([90, 0, 359.9, 360, -1]) if rng.random() < .3 else 90)
            for index in range(rng.choice([2, 2, 2, 2, 2, 1, 3]))]
    if rng.random() < .5:
        pads.reverse()
    size = rng.uniform(8, 40)
    paved = [dict(points=[[a*size + 10, b*size - 5] for a, b in ((-1, -1), (1, -1), (1, 1), (-1, 1))]) for _ in range(rng.randint(0, 2))]
    return dict(functions=dict(points=tuple(line), chainage=tuple(chainage), offsets=rng.choice([None, [], offsets, offsets, offsets]),
                               layout=dict(area=area, pads=pads), site=dict(paved=paved), launch=(10., -5.)))


def refused(rng):
    good = request_for(rng, 'campus_lakeside')
    return dict(request={**good, **rng.choice([{'observation_level': 'top'}, {'urban_trial': 'campus_arts', 'observation_level': 'low'}, {'pilot': 'robot'},
                                               {'scenario': 'photo'}, {'model': 'compact'}, {'mode': 'warp'}])}, orders=[('step', 1)])


def cases(rng, count):
    yield dict(described=True)
    # A photo asks for a picture of its own, and that one makes the forecast when it is the first after forecasting was off.
    yield dict(request={'type': 'start', 'family': 'multirotor', 'model': 'camera', 'scenario': 'free', 'mode': 'normal', 'wind': WINDS[2],
                        'urban_trial': 'campus_arts'},
               orders=[('action', 'takeoff', None), ('step', 400), ('set', 'forecasting', False), ('step', 31), ('set', 'forecasting', True),
                       ('action', 'photo', None), ('step', 7), ('action', 'photo', None), ('step', 60)])
    yield landing(rng)
    yield disturbed_landing(rng)
    yield by_hand(rng)
    yield landing(rng, 'campus_landing_route')
    yield the_whole_course(rng, 'campus_street_users')
    yield the_whole_course(rng, 'campus_lakeside')
    while True:
        kind = rng.random()
        yield (by_itself(rng) if kind < .2 else by_hand(rng) if kind < .32 else landing(rng) if kind < .5 else disturbed_landing(rng) if kind < .66 else
               landing(rng, 'campus_landing_route') if kind < .69 else the_whole_course(rng) if kind < .72 else courses(rng) if kind < .97 else refused(rng))


# ------------------------------------------------------------------ flying it

class Eyes:
    """The camera and its detector."""

    def __init__(self, how, course):
        self.how, self.rng, self.steps = how, random.Random(how['seed']), 0
        area = course.landing['area']
        self.aim = area['north_m'] + how['shift'][0], area['east_m'] + how['shift'][1]
        self.armed = True

    def look(self, flight, state):
        self.steps += 1
        how, rng = self.how, self.rng
        if self.steps % how['every']:
            return None
        time = max(0., state['time_s'] - how['late'])
        ready = state['visual_landing']['phase'] not in ('departure', 'approach', 'cruise', 'approach_high')
        target = None
        if ready and state['altitude_m'] > how['low'] and rng.random() >= how['lost']:
            target = dict(source=how['source'], north_m=self.aim[0] + rng.uniform(-1, 1)*how['wander'], east_m=self.aim[1] + rng.uniform(-1, 1)*how['wander'])
        seen = dict(time_s=time, armed=ready and self.armed, hold=rng.random() < how['blocked'], target=target)
        if target:
            seen['target_time_s'] = time
        if rng.random() < how['wrong']:
            change = rng.randrange(5)
            if change == 0:
                return rng.choice(BAD_LOOKS)
            if change == 1:
                seen['time_s'] = rng.choice(BAD_TIMES)
            elif change == 2:
                seen.update(target=rng.choice(BAD_TARGETS), target_time_s=time)
            elif change == 3:
                seen.update(target=target or dict(source='H', north_m=self.aim[0], east_m=self.aim[1]), target_time_s=rng.choice([*BAD_TIMES, time + .1, time - .6]))
            else:
                seen['armed'] = not seen['armed']
        return seen


def fly(flight, eyes, plan):
    seen, story, state = hashlib.sha256(), [], flight.snapshot()

    def note(now):
        nonlocal state
        state = now
        seen.update(repr(now).encode())

    def attempt(call, *rest):
        try:
            return call(*rest)
        except (ValueError, KeyError, TypeError, RuntimeError, AttributeError) as error:
            story.append((state['time_s'], type(error).__name__, str(error) if not isinstance(error, AttributeError) else ''))

    def with_eyes(limit, until=None):
        for _ in range(limit):
            look = eyes.look(flight, state)
            if look is not None or eyes.steps % eyes.how['every'] == 0:
                attempt(flight.action, 'visual_landing', look)
            note(flight.step(.04))
            if until and state['visual_landing']['phase'] == until or state['visual_landing']['phase'] in ('landed', 'aborted') and state['grounded']:
                break

    note(state)
    for name, *rest in plan:
        if name == 'step':
            for _ in range(rest[0]):
                note(flight.step(.04))
        elif name == 'until':
            for _ in range(rest[1]):
                note(flight.step(.04))
                if state['urban_course']['complete'] if rest[0] == 'complete' else state['urban_course'].get('lap', 1) > 1:
                    break
        elif name == 'snapshot':
            note(flight.snapshot())
        elif name == 'set':
            attempt(setattr, flight, *rest)
        elif name == 'look':
            attempt(flight.action, 'visual_landing', rest[0])
        elif name == 'see':
            attempt(flight.action, 'visual_landing', dict(time_s=state['time_s'], armed=False, hold=False, target=None))
        elif name == 'land':
            with_eyes(rest[0])
        elif name == 'until_phase':
            with_eyes(rest[1], rest[0])
        elif name == 'jump':
            eyes.aim = eyes.aim[0] + rest[0], eyes.aim[1]
        elif name == 'disarm':
            eyes.armed = False
        else:
            attempt(getattr(flight, name), *rest)
        story.append((name, flights.brief(state), state.get('visual_landing'), state['urban_course'], len(state.get('urban_actors', ()))))
        seen.update(repr((flight.segment if eyes is None else None, flight.phase)).encode())
    return story, seen.hexdigest(), state


def run(case):
    if case.get('described') or 'functions' in case:
        from solutions.aam.flight_simulation.mission.campus_observation import campus_courses, clearance_course, launch_site, validate_landing_layout
        if case.get('described'):
            site, all_courses = campus_courses(Path('data/simulation/drone'))
            return [(course.description(), course.points, course.chainage, launch_site(site, course)['origin'],
                     hashlib.sha256(repr(launch_site(site, course)['buildings']).encode()).hexdigest()) for course in all_courses.values()]
        answers, given = [], case['functions']
        for call, names in ((clearance_course, ('points', 'chainage', 'offsets')), (validate_landing_layout, ('layout', 'site', 'launch'))):
            try:
                answers.append(call(*(given[name] for name in names)))
            except (ValueError, KeyError, TypeError) as error:
                answers.append((type(error).__name__, str(error)))
        return answers
    flight = opener()['open'](case['request'])
    folder = flight.logger.run_dir
    try:
        answer = fly(flight, Eyes(case['eyes'], flight.course) if 'eyes' in case else None, case['orders'])
    finally:
        flight.close()
    lines = [re.sub(r'"timestamp":"[^"]*",', '', line) for line in (folder / 'events.jsonl').read_text(encoding='utf-8').splitlines()]
    manifest = json.loads((folder / 'manifest.json').read_text(encoding='utf-8'))
    shutil.rmtree(folder)
    return (*answer, type(flight).__name__, hashlib.sha256('\n'.join(lines).encode()).hexdigest(), len(lines),
            [line for line in lines if '"event":"flight_sample"' not in line and '"event":"course_sample"' not in line][:40], manifest['status'])
