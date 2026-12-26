"""mission/conventional_flight.py: departures and landings of the runway aircraft with their own flight models, and touchdowns and
contacts with states written here.

The reference flies the Python class over the library of the flight model, this program the C++ class over the model of its own extension.
Every state for the screen and every event of the log is compared with its members in their order: a hash over all of them, and a few of
them to read."""
import hashlib
import json
import math
from pathlib import Path

COMPARE_INPUTS = False
MODELS = 'kp2_mini', 'high_wing', 'powered_glider'


def field():
    return json.loads(Path('data/simulation/drone/gwangnaru_runway.json').read_text(encoding='utf-8'))


# ------------------------------------------------------------------ what happens in a flight

def direction(rng):
    return rng.choice([0, 1, -1, rng.uniform(-1, 1), rng.uniform(-.4, .4), rng.uniform(-.4, .4)])


def one_action(rng):
    name = rng.choice(['takeoff', 'cancel_assist', 'pause', 'photo', 'record', 'gimbal', 'playback_speed', 'wind', 'wind', 'land', 'mode', 'cruise'])
    value = {'gimbal': (-30, 21, 'x', None), 'record': (True, False, 1), 'playback_speed': (1, 8, 3, True),
             'wind': ({'speed_mps': 6, 'from_deg': 90}, {'speed_mps': 2.5, 'from_deg': 300.}, {'speed_mps': 0, 'from_deg': 1}, {}, None, True,
                      {'speed_mps': 5, 'from_deg': 3, 'profile': 'gust'})}.get(name, (None, 3))
    return 'action', name, rng.choice(value)


def site_changes(rng):
    changes = {}
    if rng.random() < .25:  # something to run into beside or beyond the runway
        along, aside = rng.uniform(20, 260), rng.uniform(-25, 25)
        changes['hut'] = along, aside, rng.uniform(3, 20), rng.choice([2.9, 6, 25.]), rng.choice(['시험 건물', '', None])
    if rng.random() < .2:
        changes['pole'] = rng.uniform(10, 200), rng.uniform(-12, 12), rng.choice([None, 5, 30.])
    if rng.random() < .15:
        changes['pond'] = rng.uniform(20, 200), rng.uniform(5, 60)
    if rng.random() < .1:
        changes['length_m'] = rng.choice([60, 90., 44])
    if rng.random() < .1:
        changes['bare'] = rng.choice(['field', 'water', 'windsock'])
    return changes


def assisted(rng):
    """The assistant rolls, lifts off and flies the departure; now and then somebody interferes."""
    orders = [('action', 'takeoff', None)]
    if rng.random() < .15:
        orders += [('step', rng.randint(1, 60), .04), rng.choice([('action', 'cancel_assist', None), ('set_input', {'yaw': .3}), ('action', 'pause', None)])]
    orders.append(('step', rng.randint(150, 420), .04))
    if rng.random() < .4:
        orders += [one_action(rng), ('step', rng.randint(1, 80), .04)]
    orders.append(('step', rng.randint(100, 700), .04))
    if rng.random() < .3:
        orders += [('set_input', {'climb': direction(rng), 'right': direction(rng)}), ('step', rng.randint(10, 200), .04)]
    return orders


def by_hand(rng):
    orders = [('set_input', {'forward': 1, 'yaw': rng.choice([0, 0, rng.uniform(-.1, .1)])}), ('step', rng.randint(20, 90), .04)]
    for _ in range(rng.randint(1, 7)):
        kind = rng.random()
        if kind < .6:
            orders += [('set_input', {name: direction(rng) for name in ('forward', 'right', 'climb', 'yaw') if rng.random() < .6}),
                       ('step', rng.randint(5, 120), .04)]
        elif kind < .8:
            orders += [('set_input', {'forward': 1, 'climb': rng.uniform(.1, .7)}), ('step', rng.randint(20, 160), .04)]
        elif kind < .9:
            orders += [('clear_input',), one_action(rng), ('step', rng.randint(1, 60), .04)]
        else:
            orders += [('clear_input',), ('action', 'takeoff', None), ('step', rng.randint(50, 500), .04)]
    if rng.random() < .5:  # and down again
        orders += [('set_input', {'forward': -1, 'climb': rng.uniform(-.3, .1)}), ('step', rng.randint(50, 500), .04)]
    return orders


def disturbed(rng):
    """The assistant is asked to fly and the air, the runway or the pilot do not let it."""
    orders = [('action', 'takeoff', None), ('step', rng.randint(20, 330), .04)]
    for _ in range(rng.randint(1, 5)):
        orders += [('action', 'wind', {'speed_mps': rng.uniform(4, 15), 'from_deg': rng.uniform(0, 360)}), ('step', rng.randint(20, 260), .04)]
    return orders


def real_case(rng):
    wind = rng.choice([(0., 0., 0.), (2.6, -.9, 0.), (rng.uniform(-7, 7), rng.uniform(-7, 7), 0.), (rng.uniform(-3, 3), rng.uniform(-3, 3), 0.)])
    mission = rng.choice(['departure', 'departure', 'departure', 'free'])
    return dict(kind='real', model=rng.choice(MODELS), wind=wind, turn=rng.choice([0., 0., 0., 0., 14.9, -15.1, 40.]), mission=mission,
                paths=rng.random() < .8, gates=gates(rng) if rng.random() < .3 else None, site=site_changes(rng), battery=rng.choice([None]*6 + [7.9, 8.]),
                orders=rng.choice([assisted, assisted, by_hand, disturbed])(rng) + [('snapshot',), ('close', rng.choice([None, '오류']))])


def gates(rng):
    """A departure of its own: gates ahead, to a side, near each other, back over the runway."""
    north, east, heading, places = 0., 0., math.radians(263) + rng.uniform(-.2, .2), []
    for index in range(rng.randint(1, 5)):
        length = rng.uniform(70, 260) if index == 0 else rng.uniform(15, 220)
        north, east = north + length*math.cos(heading), east + length*math.sin(heading)
        places.append({'north_m': round(north, 1), 'east_m': round(east, 1), 'altitude_m': rng.choice([14, rng.uniform(6, 60)])})
        heading += rng.uniform(-1.6, 1.6)
    return places


AIR = {'grounded': False, 'flight_phase': 'airborne', 'ground_speed_mps': 14., 'airspeed_mps': 14.}
DOWN = {'grounded': True, 'flight_phase': 'landing_roll', 'ground_speed_mps': 13., 'altitude_m': 0.}


def written_case(rng):
    """States one after the other as they are written here: what the flight makes of them."""
    states = []
    for _ in range(rng.randint(2, 9)):
        state = dict(rng.choice([AIR, AIR, DOWN, {'flight_phase': rng.choice(['parked', 'ground_roll'])}]))
        if rng.random() < .8:
            state['climb_mps'] = rng.choice([-3., -3.0001, 0., rng.uniform(-6, 2)])
        if rng.random() < .3:
            state['roll_deg'] = rng.choice([22., -22.1, rng.uniform(-40, 40)])
        if rng.random() < .3:
            state['pitch_deg'] = rng.choice([-12., -12.1, rng.uniform(-30, 20)])
        if not state.get('grounded', True) or rng.random() < .05:
            state['altitude_m'] = rng.choice([.25, .2501, 8, 7.99, rng.uniform(0, 1), rng.uniform(0, 30), rng.uniform(0, 30)])
        if rng.random() < .3:
            state['ground_speed_mps'] = rng.choice([.5, .49, 0., rng.uniform(0, 20)])
        if rng.random() < .15:
            state.update(stalled=True)
        if rng.random() < .2:
            state['on_runway'] = False
        if rng.random() < .3:
            state['along_runway_m'] = rng.choice([115., 115.1, 148., 148.1, rng.uniform(0, 200)])
        if rng.random() < .3:
            state.update(cross_runway_m=rng.uniform(-9, 9), heading_deg=rng.uniform(200, 320))
        if rng.random() < .5:
            state.update(place=(rng.uniform(-20, 260), rng.uniform(-40, 40)))
        if rng.random() < .3:
            state.update(north_mps=rng.uniform(-14, 14), east_mps=rng.uniform(-14, 14))
        if rng.random() < .2:
            state['runway_loads'] = {'aileron_deg': rng.uniform(-25, 25), 'elevator_deg': rng.uniform(-25, 25), 'rudder_deg': rng.uniform(-25, 25)}
        states.append(state)
    orders = []
    for _ in range(len(states)):
        if rng.random() < .3:
            orders.append(rng.choice([('action', 'takeoff', None), ('action', 'takeoff', None), one_action(rng), ('set_input', {'forward': direction(rng)}),
                                      ('clear_input',), ('set', 'battery_pct', rng.choice([8., 7.9]))]))
        orders.append(('step', 1, rng.choice([.04, .04, .3])))
    case = dict(kind='written', model=rng.choice(MODELS), states=states, mission=rng.choice(['departure', 'free']), paths=rng.random() < .5,
                gates=gates(rng) if rng.random() < .3 else None, site=site_changes(rng), battery=None, wind=rng.choice([None, (0., 0., 0.), (3., -2., 0.)]),
                orders=orders + [('close', None)])
    if case['mission'] == 'departure' and case['wind'] is None:
        # Every runway aircraft of the program knows its wind. Without one the assistant of the reference stops with an AttributeError on the
        # first leg, that of this program flies in still air.
        case['wind'] = (0., 0., 0.)
    return case


def place_case(rng):
    """Two places after each other and what stands there."""
    questions = []
    for _ in range(40):
        questions.append([(rng.uniform(-20, 270), rng.uniform(-40, 40), rng.choice([0., 3., 5.4, rng.uniform(0, 30)])) for _ in range(2)])
    changes = site_changes(rng)
    changes.setdefault('hut', (rng.uniform(20, 200), rng.uniform(-25, 25), rng.uniform(3, 20), rng.choice([2.9, 9]), '격납고'))
    return dict(kind='places', model=rng.choice(MODELS), site=changes, questions=questions)


def assisted_states(rng):
    """The assistant flies along a departure, state after state: slow and fast air, stalls, a gate that is passed at its side."""
    case = written_case(rng)
    case.update(mission='departure', gates=case['gates'] or (gates(rng) if rng.random() < .6 else None), wind=rng.choice([(0., 0., 0.), (3., -2., 0.)]))
    along, aside, states = rng.uniform(60, 140), rng.uniform(-6, 6), []
    speed = rng.choice([1.5, 9., 14., 22.])
    for _ in range(rng.randint(8, 40)):
        along, aside = along + rng.uniform(.2, 2.5)*speed, aside + rng.uniform(-.6, .8)*speed*rng.choice([0, 1, 1])
        states.append({**AIR, 'place': (along, aside), 'altitude_m': rng.uniform(1, 40), 'climb_mps': rng.uniform(-3, 3), 'roll_deg': rng.uniform(-40, 40),
                       'north_mps': speed*rng.uniform(-1, .3), 'east_mps': speed*rng.uniform(-1, .3), 'ground_speed_mps': speed,
                       'airspeed_mps': speed*rng.uniform(.8, 1.2), 'stalled': rng.random() < .2})
    if rng.random() < .3:  # it rolls off the runway, or past its end, or into the river
        states[0] = {**DOWN, 'on_runway': rng.random() < .5, 'along_runway_m': rng.choice([120., 155.])}
    case['states'] = [{}, *states]
    case['orders'] = [('action', 'takeoff', None), *[('step', 1, rng.choice([.04, .12, .3])) for _ in states], ('close', None)]
    if rng.random() < .2:
        case['site']['pond'] = rng.uniform(20, 60), rng.uniform(-10, 10)
        case['states'].append({**DOWN, 'place': (case['site']['pond'][0] + 10, case['site']['pond'][1] + 10)})
        case['orders'].insert(-1, ('step', 1, .04))
    return case


def cases(rng, count):
    yield dict(kind='open', profile={})
    yield dict(kind='open', profile={'id': 'x', 'wingspan_m': 3.})
    yield dict(kind='open', profile={'id': 'x', 'cruise_speed_mps': 3.}, scenario={'id': 'departure', 'waypoints': None})
    yield dict(kind='open', profile={'cruise_speed_mps': 3.}, scenario={'id': 'departure', 'waypoints': []})
    while True:
        kind = rng.random()
        yield (real_case(rng) if kind < .3 else written_case(rng) if kind < .65 else assisted_states(rng) if kind < .92 else place_case(rng))


# ------------------------------------------------------------------ flying them

_kept = {}


def catalog():
    if not _kept:
        from communication.python.drone_conventional_runtime import load_profiles
        from solutions.aam.flight_simulation.mission.catalog import read_runway_catalog
        _kept.update(read_runway_catalog(Path('data/simulation/drone/gwangnaru_runway.json'), load_profiles(),
                                         Path('models/visual_assets/aircraft/civilian')))
    return _kept


def on_plan(site, along, aside):
    heading = math.radians(site['heading_deg'])
    return along*math.cos(heading) - aside*math.sin(heading), along*math.sin(heading) + aside*math.cos(heading)


def square(site, along, aside, size):
    n, e = on_plan(site, along, aside)
    return [[n, e], [n + size, e], [n + size, e + size*.7], [n, e + size*.7]]


def changed(changes):
    site = field()
    if 'hut' in changes:
        along, aside, size, height, label = changes['hut']
        site['buildings'] = [{'label': label, 'height_m': height, 'footprint': square(site, along, aside, size)}]
    if 'pole' in changes:
        along, aside, height = changes['pole']
        n, e = on_plan(site, along, aside)
        origin = site['origin']
        site['field']['windsock'] = {'at': [origin['latitude'] + n/111320, origin['longitude'] + e/111320/math.cos(math.radians(origin['latitude']))]}
        if height is not None:
            site['field']['windsock']['pole_m'] = height
    if 'pond' in changes:
        site['water'] = [*site['water'], {'points': square(site, *changes['pond'], 40.)}]
    if 'length_m' in changes:
        site['runway'] = {**site['runway'], 'length_m': changes['length_m']}
    if 'bare' in changes:
        site.pop(changes['bare']) if changes['bare'] in site else site['field'].pop('windsock')
    return site


class Written:
    """An aircraft that is wherever the case says: each step moves on to the next state."""

    def __init__(self, site, states, wind):
        base = {'time_s': 0., 'north_m': 0., 'east_m': 0., 'altitude_m': 0., 'north_mps': 0., 'east_mps': 0., 'climb_mps': 0.,
                'heading_deg': site['heading_deg'], 'pitch_deg': 0., 'roll_deg': 0., 'prop_rpm': 0., 'throttle': 0., 'airspeed_mps': 0.,
                'ground_speed_mps': 0., 'along_runway_m': 0., 'cross_runway_m': 0., 'battery_pct': 97.5, 'alpha_deg': 0.,
                'rotors_rpm': [0.], 'grounded': True, 'on_runway': True, 'stalled': False, 'flight_phase': 'parked', 'sensors': {}}
        self.states, self.index, self.commands = [], 0, []
        for index, state in enumerate(states):
            whole = {name: value if type(value) is not int else float(value) for name, value in {**base, 'time_s': index*.12, **state}.items()}
            place = whole.pop('place', None)
            if place:
                whole['north_m'], whole['east_m'] = on_plan(site, *place)
            self.states.append(whole)
        if wind is not None:
            self.live_wind, self.wind_ned_mps = True, wind

    def observe(self):
        return dict(self.states[self.index])

    def set_wind(self, ned):
        self.wind_ned_mps = ned

    def step(self, *command):
        self.commands.append(command)
        self.index = min(self.index + 1, len(self.states) - 1)
        return self.observe()

    def close(self):
        self.states[self.index]['closed'] = True


class Log:
    def __init__(self):
        self.events = []

    def log(self, event, message, *, level='info', component=None, data=None):
        self.events.append((event, message, level, component, dict(data)))

    def finish(self, status, error=None):
        self.events.append(('finish', status, error))


def runtime_class():
    try:
        from foundation.native import load
    except ImportError:
        from communication.python.drone_conventional_runtime import ConventionalDroneRuntime
        return ConventionalDroneRuntime
    return load('drone_conventional_runtime').ConventionalDroneRuntime


def brief(state):
    return [state.get(key) for key in ('time_s', 'north_m', 'east_m', 'altitude_m', 'roll_deg', 'phase', 'obstacle', 'battery_pct', 'mission',
                                       'departure_assist', 'departure_assist_end_reason', 'departure_assist_block')]


def fly(flight, plan):
    seen, story, state = hashlib.sha256(), [], flight.snapshot()
    for name, *rest in plan:
        try:
            if name in ('step', 'snapshot'):
                for _ in range(rest[0] if rest else 1):
                    state = flight.step(rest[1]) if rest else flight.snapshot()
                    seen.update(repr(state).encode())
                story.append(brief(state))
            elif name == 'set':
                setattr(flight, *rest)
            else:
                story.append(getattr(flight, name)(*rest))
        except (ValueError, KeyError, TypeError, RuntimeError, AttributeError) as error:
            story.append((name, type(error).__name__, str(error) if not isinstance(error, AttributeError) else ''))
        story.append((flight.phase, flight.battery_pct, flight.departure_assist))
    return story, seen.hexdigest(), state


def run(case):
    from solutions.aam.flight_simulation.mission.conventional_flight import ConventionalFlight
    if case['kind'] == 'open':
        site = field()
        return ConventionalFlight(Written(site, [{}], None), site, case['profile'], case.get('scenario', {'id': 'free', 'waypoints': []})).snapshot()
    site = changed(case['site'])
    values = catalog()
    profile = {**next(model for model in values['models'] if model['id'] == case['model']), **case.get('changed', {})}
    profile = {name: value for name, value in profile.items() if value is not None}
    if case['kind'] == 'places':
        free = next(item for item in values['scenarios'] if item['id'] == 'free')
        flight = ConventionalFlight(Written(site, [{}], None), site, profile, free)
        answers = [flight.poles]
        for now, before in case['questions']:
            here, there = ({**flight.runtime.states[0], 'north_m': n, 'east_m': e, 'altitude_m': height}
                           for (n, e), height in ((on_plan(site, *place[:2]), place[2]) for place in (now, before)))
            answers.append(flight._standing_in_the_way(here, there))
        return answers
    mission = dict(next(item for item in values['scenarios'] if item['id'] == case['mission']))
    if not case['paths'] or case['gates']:
        mission.pop('departure_paths', None)
    if case['gates'] and case['mission'] == 'departure':
        mission['waypoints'] = case['gates']
    if 'legs' in case:
        mission['departure_paths'] = {case['model']: [(*on_plan(site, along, aside), height) for along, aside, height in case['legs']]}
    log = Log()
    if case['kind'] == 'written':
        runtime = Written(site, case['states'], case['wind'])
    else:
        runtime = runtime_class()(case['model'], heading_deg=site['heading_deg'] + case['turn'], wind_ned_mps=case['wind'],
                                  runway_length_m=site['runway']['length_m'], runway_width_m=site['runway']['width_m'])
    flight = ConventionalFlight(runtime, site, profile, mission, logger=log)
    if case['battery'] is not None:
        flight.battery_pct = case['battery']
    answer = fly(flight, case['orders'])
    return (*answer, runtime.commands if case['kind'] == 'written' else None, hashlib.sha256(repr(log.events).encode()).hexdigest(),
            [event for event in log.events if event[0] != 'flight_sample'][:40])
