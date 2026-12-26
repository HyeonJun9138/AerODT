"""mission/flight.py and mission/urban_observation_flight.py: flights of aircraft that hover, from the take-off to the landing or the
crash, with a simple aircraft that is written here.

The reference flies the Python classes, this program those of C++. Every state for the screen and every event of the log is compared with
its members in their order: a hash over all of them, and a few of them to read. The other kind of case asks a field for its ground, for
obstacles and for the way home."""
import hashlib
import json
import math
from pathlib import Path

COMPARE_INPUTS = False
PLACES = ('gwangnaru_rotor', 'konkuk_campus', 'places/banpo_hangang', 'places/ddp', 'places/gwanghwamun_square', 'places/haneul_park',
          'places/namsan_baekbeom', 'places/olympic_park', 'places/seoul_plaza')
LANDMARKS = {'places/banpo_hangang': ((213.1, 13.6), (293.9, 105.7), (303.8, 7.4)), 'places/gwanghwamun_square': ((282.3, 12.),),
             'places/olympic_park': ((-37.5, -90.7),)}


# ------------------------------------------------------------------ the parts of a flight

def box(rng, near=250.):
    n, e = rng.uniform(-near, near), rng.uniform(-near, near)
    a, b = rng.uniform(6, 40), rng.uniform(6, 40)
    turn = rng.choice([0., rng.uniform(0, 1.5)])
    corners = [(x*math.cos(turn) - y*math.sin(turn), x*math.sin(turn) + y*math.cos(turn)) for x, y in ((0, 0), (a, 0), (a, b), (0, b))]
    roof = {'height_m': rng.choice([15, 30., rng.uniform(4, 70)]), 'footprint': [[round(n + x, 1), round(e + y, 1)] for x, y in corners]}
    if rng.random() < .8:
        roof['label'] = rng.choice(['공학관', '', '탑', None])
    return roof


def field(rng):
    kind = rng.random()
    if kind < .06:
        return {}
    if kind < .26:
        return rng.choice(PLACES)
    site = {'id': 'test', 'range_m': rng.choice([420, 150., rng.uniform(20., 400.)]), 'origin': {'latitude': 37.54, 'longitude': 127.07,
            'orthometric_height_m': 20.}, 'buildings': [box(rng) for _ in range(rng.choice([0, 1, 4, 12, 48, 49, 90]))]}
    if rng.random() < .4:
        site['ceiling_m'] = rng.choice([60, 150., rng.uniform(5., 300.)])
    if rng.random() < .4:
        site['return_altitude_m'] = rng.choice([30, rng.uniform(8., 90.)])
    if rng.random() < .5:
        half, spacing = rng.randint(1, 7), rng.choice([30, 25., 60])
        top = rng.choice([4., 40., 90.])
        slope = rng.uniform(-top, top), rng.uniform(-top, top)
        site['terrain'] = {'spacing_m': spacing, 'half_cells': half, 'rise_m': [
            [round(slope[0]*i/half + slope[1]*j/half + rng.uniform(-3, 3), 1) if (i, j) != (0, 0) else 0 for j in range(-half, half + 1)]
            for i in range(-half, half + 1)]}
    if rng.random() < .6:
        site['ground'] = rng.choice(['terrain', 'plane'])
    if rng.random() < .3:
        site.pop('range_m' if rng.random() < .2 else 'origin')
    return site


def aircraft_profile(rng):
    profile = {'id': 'camera', 'speed_mps': rng.choice([15, rng.uniform(5, 28)]), 'climb_mps': rng.uniform(2, 6), 'descent_mps': rng.uniform(1.5, 4),
               'yaw_rate_deg_s': rng.uniform(40, 140), 'endurance_minutes': rng.choice([27, rng.uniform(1., 40.)]),
               'rotor_span_m': rng.choice([.6, rng.uniform(.3, 15.)])}
    if rng.random() < .3:
        profile['collision_radius_m'] = rng.uniform(.2, 8.)
    if rng.random() < .25:
        profile['takeoff_height_m'] = rng.choice([3, rng.uniform(1.5, 12.)])
    if rng.random() < .4:
        profile['cruise_supported'] = True
    if rng.random() < .3:
        profile.update(control_surfaces=[{'node': 'a'}], wing_speed_mps=rng.uniform(4., 18.))
    if rng.random() < .25:
        profile['wind_profiles'] = ['steady', 'gust', 'veer']
    if rng.random() < .2:
        profile['aam_practice'] = True
    return profile


def abilities(rng, start):
    """What the aircraft of a case has besides a place and a speed."""
    offers = {}
    if rng.random() < .7:
        offers.update(live_wind=rng.random() < .9, wind_ned_mps=(rng.uniform(-6, 6), rng.choice([0., -0., rng.uniform(-6, 6)]), 0.))
        if rng.random() < .3:
            offers['local_wind_ned_mps'] = rng.uniform(-6, 6), rng.uniform(-6, 6), rng.uniform(-1, 1)
        if rng.random() < .4:
            offers['wind_profile'] = rng.choice(['steady', 'gust'])
    return dict(start=start, offers=offers, lag=rng.choice([1., 1., .3, .08]), battery=rng.choice([None, None, None, .01, .2]),
                regime=rng.random() < .5, surfaces=rng.random() < .4, brakes=rng.random() < .1)


def surroundings(rng):
    return rng.choice([None, None, 'land', 'roofs', 'both', 'both'])


def scenario(rng):
    kind = rng.choice(['free', 'free', 'free', 'photo', 'course', 'course', 'precision', 'free_bare'])
    return kind


def direction(rng):
    return rng.choice([0, 1, -1, 1., rng.uniform(-1, 1), rng.uniform(-1.4, 1.4), '.5', True])


def sticks(rng):
    if rng.random() < .02:
        return rng.choice([None, [1, 0], 'forward', 3, True])
    axes = {name: direction(rng) for name in ('forward', 'right', 'climb', 'yaw') if rng.random() < .55}
    if rng.random() < .04:
        axes[rng.choice(['forward', 'yaw'])] = rng.choice([None, 'up', float('nan'), float('inf'), [], 10**20, 10**400, '1e999', '٣', ' 1 ', '1\ud800'])
    return axes


WINDS = ({'speed_mps': 6, 'from_deg': 90}, {'speed_mps': 0, 'from_deg': 225}, {'from_deg': 300., 'speed_mps': 3.5},
         {'speed_mps': 4., 'from_deg': 10, 'profile': 'gust'}, {'profile': 'veer', 'speed_mps': 4., 'from_deg': 10},
         {'speed_mps': 7, 'from_deg': 700., 'profile': 'steady'}, {'speed_mps': 11, 'from_deg': -90, 'profile': 'gust'},
         {'speed_mps': 4., 'from_deg': 10, 'profile': 'storm'}, {'speed_mps': 4., 'from_deg': 10, 'profile': 3}, None, True, {}, 'gust',
         {'speed_mps': 16, 'from_deg': 0}, {'speed_mps': 3, 'from_deg': False}, {'speed_mps': 3, 'from_deg': 3, 'more': 1},
         {'speed_mps': 3}, [3, 4], {'speed_mps': None, 'from_deg': 3}, {'speed_mps': 10**20, 'from_deg': 3}, '\ud800',
         {'speed_mps': 4., 'from_deg': 10, 'profile': '\ud800'}, {'speed_mps': 4., '\ud800': 10})


def one_action(rng):
    name = rng.choice(['mode', 'mode', 'gimbal', 'gimbal', 'pause', 'photo', 'photo', 'record', 'cruise', 'cruise', 'takeoff', 'takeoff', 'land',
                       'return', 'return', 'cancel_assist', 'wind', 'wind', 'playback_speed', 'loop', '\ud800'])
    value = {'mode': ('cinema', 'normal', 'sport', 'sport', 'warp', None, 3, ['sport'], '\ud800'), 'gimbal': (-30, -90.5, 20.5, rng.uniform(-90, 20), '-12', None, 10**400, '\ud800'),
             'record': (True, False, 1, None), 'cruise': (True, True, False, 1, 'on'), 'playback_speed': (1, 2, 4, 8, 3, True, 2., '2'),
             'wind': WINDS}.get(name, (None, None, 7, '\ud800'))
    return 'action', name, rng.choice(value)


def orders(rng, grounded, site):
    """What the pilot does with the flight and what happens to its aircraft."""
    dt = rng.choice([.04, .04, .1, .2])
    plan = []
    if grounded and rng.random() < .9:
        plan += [('action', 'takeoff', None), ('step', rng.randint(20, 60), dt)]
    for _ in range(rng.randint(1, 9)):
        kind = rng.random()
        if kind < .45:
            plan += [('set_input', sticks(rng)), ('step', rng.randint(1, 60), dt)]
        elif kind < .8:
            plan += [one_action(rng), ('step', rng.randint(0, 8), dt)]
        elif kind < .84:
            plan.append(('clear_input',))
        elif kind < .88:
            plan.append(('capture', rng.randint(0, 5)))
        elif kind < .92:
            plan.append(('set', 'battery_pct', rng.choice([4.3, 4., 8., 7.99, rng.uniform(0, 100)])))
        elif kind < .95:
            plan.append(('set', 'phase', rng.choice(['flying', 'landing', 'return_travel', 'return_climb', 'return_descend', 'takeoff', 'ready'])))
        elif kind < .97:
            plan.append(('move', {'north_m': rng.uniform(-40, 40), 'east_m': rng.uniform(-40, 40)}))
        else:
            plan += [('snapshot',), ('can_change_wind',)]
    end = rng.random()
    if end < .55:
        plan += [('set_input', {}), ('action', rng.choice(['return', 'land', 'return']), None), ('step', rng.randint(20, 260), .2)]
    if rng.random() < .3:
        plan += [('action', 'takeoff', None), ('step', 12, dt)]
    plan.append(('close', rng.choice([None, None, '', '비행 오류']), rng.choice(['completed', 'aborted'])))
    return plan


def flight_case(rng):
    site = field(rng)
    place = {'north_m': 0., 'east_m': 0., 'altitude_m': 0., 'heading_deg': rng.choice([0., 90, rng.uniform(0, 360)]), 'grounded': True}
    where = rng.random()
    if where < .55:
        reach = rng.choice([20., 120., 350.])
        place.update(north_m=rng.uniform(-reach, reach), east_m=rng.uniform(-reach, reach), altitude_m=rng.choice([3., 6, rng.uniform(1, 90)]),
                     grounded=False)
    if where < .3 and isinstance(site, str) and site in LANDMARKS:
        north, east = rng.choice(LANDMARKS[site])
        place.update(north_m=north + rng.uniform(-40, 40), east_m=east + rng.uniform(-40, 40), altitude_m=rng.uniform(2., 40.))
    return dict(kind='flight', site=site, profile=aircraft_profile(rng), aircraft=abilities(rng, place), scenario=scenario(rng),
                mode=rng.choice(['normal', 'sport', 'sport', 'cinema']), fixed_area=rng.random() < .15, surroundings=surroundings(rng),
                log=rng.random() < .9, one_by_one=rng.random() < .1, orders=orders(rng, place['grounded'], site))


def aimed_case(rng):
    """A flight that meets something: a building, a gate of the course, the point of the picture, the pad."""
    case = flight_case(rng)
    site = case['site'] = field(rng)
    kind = rng.choice(['building', 'building', 'course', 'photo', 'precision', 'home', 'landmark'])
    start = case['aircraft']['start']
    if kind == 'landmark':  # under it, beside it and over it
        case['site'] = rng.choice(list(LANDMARKS))
        north, east = rng.choice(LANDMARKS[case['site']])
        start.update(north_m=north + rng.uniform(-14, 14), east_m=east + rng.uniform(-14, 14), altitude_m=rng.uniform(1., 40.), grounded=False)
        case['profile'].pop('collision_radius_m', None)
        case['profile'].update(rng.choice([{'collision_radius_m': .3}, {'collision_radius_m': .8}, {'collision_radius_m': 2.}, {'rotor_span_m': 3.}]))
        case['orders'] = [('step', 2, .04), ('action', 'return', None), ('step', rng.randint(20, 200), .1), *case['orders'][-3:]]
        return case
    if kind == 'building':
        roofs = register(site)
        if roofs:
            roof = rng.choice(roofs)
            north, east = rng.choice(roof['footprint'])
            angle, distance = rng.uniform(-math.pi, math.pi), rng.uniform(0, 25)
            start.update(north_m=north + distance*math.cos(angle), east_m=east + distance*math.sin(angle), grounded=False,
                         altitude_m=max(1., roof['height_m'] + rng.uniform(-12, 4)), heading_deg=math.degrees(angle) + 180 + rng.uniform(-9, 9))
        case['orders'] = [('set_input', {'forward': 1}), ('step', rng.randint(5, 40), .1), ('step', 3, .04), *case['orders'][-4:]]
    elif kind == 'home':
        start.update(north_m=rng.uniform(-320, 320), east_m=rng.uniform(-320, 320), grounded=False, altitude_m=rng.uniform(5, 120))
        case['orders'] = [('action', 'return', None), ('step', rng.randint(100, 500), .2), *case['orders'][-3:]]
    else:
        case['scenario'], case['fixed_area'] = kind, False
        case['aim'] = rng.randint(0, 3), rng.choice([0., 7.9, 8., 8.1, 14.9, 15., 15.2, rng.uniform(0, 17)]), rng.uniform(-math.pi, math.pi), \
            rng.choice([0., 5.9, 6.1, 11.9, 12.1, rng.uniform(-13, 13)]), rng.uniform(-26, 26), rng.uniform(-19, 19)
    return case


def register(site):
    return (read(site) if isinstance(site, str) else site).get('buildings', [])


_read = {}


def read(name):
    if name not in _read:
        path = Path('data/simulation/drone') / f'{name}.json'
        _read[name] = json.loads(path.read_text(encoding='utf-8'))
    return _read[name]


def field_case(rng):
    site = field(rng)
    while site == {}:
        site = field(rng)
    roofs, questions = register(site), []
    for _ in range(40):
        if isinstance(site, str) and site in LANDMARKS and rng.random() < .4:
            north, east = rng.choice(LANDMARKS[site])
            questions.append((north + rng.uniform(-45, 45), east + rng.uniform(-45, 45), rng.uniform(0, 45)))
        elif roofs and rng.random() < .7:
            roof = rng.choice(roofs)
            north, east = rng.choice(roof['footprint'])
            questions.append((north + rng.gauss(0, 6), east + rng.gauss(0, 6), roof['height_m'] + rng.choice([-1., 0., rng.uniform(-20, 9)])))
        else:
            questions.append((rng.uniform(-500, 500), rng.uniform(-500, 500), rng.uniform(0, 90)))
    grid = (read(site) if isinstance(site, str) else site).get('terrain')
    if grid:  # on the lines and round the edge of the survey
        edge = grid['spacing_m']*grid['half_cells']
        for _ in range(12):
            along = rng.choice([edge, -edge, edge - .01, edge + .01, edge - grid['spacing_m'], 0., grid['spacing_m']])
            questions.append(rng.choice([(along, rng.uniform(-edge, edge), 2.), (rng.uniform(-edge, edge), along, 2.), (along, along, 2.)]))
    return dict(kind='field', site=site, profile=aircraft_profile(rng), scenario=rng.choice(['free', 'course', 'free_bare']),
                surroundings=surroundings(rng), one_by_one=rng.random() < .2, questions=questions)


def street_case(rng):
    wind = dict(live_wind=True, wind_ned_mps=(1., 2., 0.)) if rng.random() < .6 else {}
    start = {'north_m': 0., 'east_m': 0., 'altitude_m': 0., 'heading_deg': rng.choice([0., 170., 350., 181.]), 'grounded': True}
    plan = [('action', 'takeoff', None), ('step', rng.randint(30, 90), .04)]
    if rng.random() < .5:
        plan += [rng.choice([('set_input', {'forward': .4}), ('set_input', {}), ('set_input', {'yaw': 1}), one_action(rng),
                             ('action', 'wind', {'speed_mps': 3, 'from_deg': 0})])]
    plan.append(('step', rng.randint(200, 1200), .04))
    if rng.random() < .5:  # it has left the height of its way
        plan += [('move', {'altitude_m': rng.uniform(.5, 8.)}), ('step', rng.randint(20, 400), .04)]
    plan += [('set_input', sticks(rng)), ('step', 30, .04), ('close', None, 'completed')]
    return dict(kind='street', site={**rng.choice([{}, {'id': 'x'}]), 'range_m': rng.choice([220, 60.]), 'buildings': []},
                profile=aircraft_profile(rng), scenario='free_bare', mode=rng.choice(['normal', 'sport']), log=True,
                aircraft=dict(abilities(rng, start), offers=wind, lag=rng.choice([1., .3, .3])), orders=plan)


def cases(rng, count):
    yield dict(kind='open', mode='warp')
    yield dict(kind='open', mode='normal', scenario={})
    yield dict(kind='open', mode='normal', profile={'id': 'x'}, steps=2)
    yield dict(kind='open', mode='sport', profile={'id': 'x', 'rotor_span_m': 1.}, steps=2, grounded=False)
    yield dict(kind='open', mode='sport', profile={'rotor_span_m': 1., 'speed_mps': 4.}, steps=2, grounded=False)
    yield dict(kind='open', mode='sport', site={'terrain': {'spacing_m': 30}}, steps=1)
    yield dict(kind='open', mode='sport', site={'buildings': [{'height_m': 3.}]}, steps=1)
    yield dict(kind='open', mode='sport', site={'buildings': [{'footprint': [[1, 2], [3, 4], [5, 1]]}]}, steps=1)
    while True:
        kind = rng.random()
        yield flight_case(rng) if kind < .45 else aimed_case(rng) if kind < .75 else field_case(rng) if kind < .92 else street_case(rng)


# ------------------------------------------------------------------ flying them

class Aircraft:
    """Goes where it is told over a level ground. Its numbers have decimals, as those of every flight model."""

    def __init__(self, values, start):
        self.values, self.offers = values, dict(values['offers'])
        start = {key: value if key == 'grounded' else float(value) for key, value in start.items()}
        self.state = {'time_s': 0., 'pitch_deg': 0., **start, 'north_mps': 0., 'east_mps': 0., 'climb_mps': 0., 'sensors': {'gps': [1, 2.]}}
        if values['battery'] is None:
            self.state['rotors_rpm'] = [0.]*4
        else:
            self.state['battery_pct'] = 60.
        if values['regime']:
            self.state['flight_regime'] = 'hover'
        if values['surfaces']:
            self.state['surfaces_deg'] = {'WingL': 0., 'WingR': 0., 'Elevator': 0.}
        self.cruise, self.since = False, 99

    def __getattr__(self, name):
        if name in ('live_wind', 'wind_ned_mps', 'local_wind_ned_mps', 'wind_profile') and name in self.__dict__.get('offers', ()):
            return self.offers[name]
        raise AttributeError(name)

    def observe(self):
        return dict(self.state)

    def set_cruise(self, enabled):
        self.cruise, self.since = enabled, 0

    def set_wind(self, ned):
        self.offers['wind_ned_mps'] = ned

    def change_wind(self, ned, profile):
        self.offers.update(wind_ned_mps=ned, wind_profile=profile)

    def step(self, north, east, climb, yaw, elapsed):
        s, lag = self.state, self.values['lag']
        s['time_s'] += elapsed
        for key, wanted in (('north_mps', north), ('east_mps', east), ('climb_mps', climb)):
            s[key] += (wanted - s[key])*lag
        s['north_m'] += s['north_mps']*elapsed
        s['east_m'] += s['east_mps']*elapsed
        s['altitude_m'] = max(0., s['altitude_m'] + s['climb_mps']*elapsed)
        s['grounded'] = s['altitude_m'] == 0
        s['heading_deg'] = (s['heading_deg'] + yaw*elapsed) % 360
        if 'battery_pct' in s:
            s['battery_pct'] = max(0., s['battery_pct'] - self.values['battery'])
        else:
            speed = 0. if s['grounded'] and climb <= 0 else 900. + 30*climb
            s['rotors_rpm'] = [0., speed]*2 if self.values.get('uneven') else [speed]*4
        self.since += 1
        if 'flight_regime' in s:
            names = ('transition_to_cruise', 'cruise') if self.cruise else ('transition_to_hover', 'hover')
            s['flight_regime'] = names[self.since > 6]
        if 'surfaces_deg' in s:
            s['surfaces_deg'] = {'WingL': yaw/9, 'WingR': -yaw/7, 'Elevator': 8*climb - 3.}
        return self.observe()

    def close(self):
        if self.values['brakes']:
            raise RuntimeError('비행 모델을 닫을 수 없습니다.')


class Log:
    def __init__(self):
        self.events = []

    def log(self, event, message, *, level='info', component=None, data=None):
        self.events.append((event, message, level, component, dict(data)))

    def finish(self, status, error=None):
        self.events.append(('finish', status, error))


def land(longitude, latitude):
    height = 40*math.sin(longitude*900) + 35*math.cos(latitude*700) + 20.
    return None if height > 88 else height


def roofs(latitude, longitude, reach):
    height = 45*math.sin(latitude*1300) + 10
    return None if height > 50 else height


def around(site, kind):
    from solutions.aam.flight_simulation.mission.places import FlightSurroundings
    if kind is None or 'range_m' not in site or 'origin' not in site:
        return None
    return FlightSurroundings(site, elevation_msl=land if kind in ('land', 'both') else None, roof_agl=roofs if kind in ('roofs', 'both') else None)


def flight_class():
    from solutions.aam.flight_simulation.mission import flight
    return flight.DroneFlight


def mission(site, name):
    from solutions.aam.flight_simulation.mission.scenarios import scenario_catalog
    if name == 'free_bare':
        return {'id': 'free'}
    return next(item for item in scenario_catalog(site) if item['id'] == name)


def aimed(case, start, chosen):
    """The start beside a gate, the point of the picture or the pad, looking at the subject."""
    gate, distance, angle, height, turn, tilt = case['aim']
    points = chosen['waypoints']
    point = points[gate % len(points)]
    north, east = point['north_m'] + distance*math.cos(angle), point['east_m'] + distance*math.sin(angle)
    start.update(north_m=north, east_m=east, altitude_m=max(1., point['altitude_m'] + height), grounded=False)
    if 'subject' not in chosen:
        plan = []
        for target in points[gate % len(points):] + points:
            plan += [('fly_to', target, 160)]
        return [('set', 'mode_name', None), *plan] if chosen['id'] == 'course' else [
            ('move', {'north_m': 60., 'altitude_m': 6.}), ('step', 2, .04), ('move', {'north_m': north/3, 'east_m': east/3}),
            ('action', 'land', None), ('step', 120, .1)]
    subject = chosen['subject']
    dn, de = subject['north_m'] - north, subject['east_m'] - east
    start['heading_deg'] = (math.degrees(math.atan2(de, dn)) + turn) % 360
    pitch = math.degrees(math.atan2(subject['height_m'] - start['altitude_m'], math.hypot(dn, de)))
    return [('action', 'gimbal', pitch + tilt), ('snapshot',), ('move', {'heading_deg': (start['heading_deg'] + 170) % 360}),
            ('action', 'gimbal', 0), ('capture', 0), ('snapshot',), ('move', {'heading_deg': start['heading_deg']}),
            ('action', 'gimbal', pitch), ('action', 'photo', None), ('snapshot',), ('action', 'photo', 3)]


def brief(state):
    return [state.get(key) for key in ('time_s', 'north_m', 'east_m', 'altitude_m', 'phase', 'obstacle', 'battery_pct', 'terrain_rise_m', 'mission')]


def fly(flight, aircraft, plan):
    seen, story, frames = hashlib.sha256(), [], [flight.snapshot()]

    def look(state):
        seen.update(repr(state).encode())
        frames.append(state)

    for name, *rest in plan:
        try:
            if name == 'step':
                for _ in range(rest[0]):
                    look(flight.step(rest[1]))
                story.append(brief(frames[-1]))
            elif name == 'fly_to':  # by the sticks, facing north
                target, limit = rest
                for _ in range(limit):
                    state = frames[-1]
                    dn, de, dz = (target[key] - state[key] for key in ('north_m', 'east_m', 'altitude_m'))
                    far = max(1., math.hypot(dn, de)/12)
                    heading = math.radians(state['heading_deg'])
                    flight.set_input({'forward': (dn*math.cos(heading) + de*math.sin(heading))/12/far,
                                      'right': (de*math.cos(heading) - dn*math.sin(heading))/12/far, 'climb': max(-1, min(1, dz/4))})
                    index = state['mission']['index']
                    look(flight.step(.2))
                    if frames[-1]['mission']['index'] != index or frames[-1]['phase'] != 'flying':
                        break
                story.append(brief(frames[-1]))
            elif name == 'snapshot':
                look(flight.snapshot())
                story.append(brief(frames[-1]))
            elif name == 'capture':
                flight.capture(frames[-1 - rest[0] % len(frames)])
            elif name == 'move':
                aircraft.state.update(rest[0])
            elif name == 'set':
                if rest[0] != 'mode_name':
                    setattr(flight, *rest)
            elif name == 'close':
                flight.close(*rest[:1], **({'status': rest[1]} if rest[1:] else {}))
            else:
                story.append(getattr(flight, name)(*rest))
        except (ValueError, KeyError, TypeError, RuntimeError) as error:
            story.append((name, type(error).__name__, str(error)))
        story.append((flight.phase, flight.mode, flight.battery_pct, flight.playback_speed))
        del frames[:-6]
    return story, seen.hexdigest(), frames[-1]


def run(case):
    kind = case['kind']
    if kind == 'open':
        values = dict(offers={}, battery=None, regime=False, surfaces=False, lag=1., brakes=False)
        start = {'north_m': 0., 'east_m': 0., 'altitude_m': 9., 'heading_deg': 0., 'grounded': case.get('grounded', True)}
        flight = flight_class()(Aircraft(values, start), case.get('site', {}), case.get('profile', {}), case.get('scenario', {'id': 'free'}),
                                mode=case['mode'])
        flight.action('takeoff') if case.get('grounded', True) else None
        return [flight.step(.04) for _ in range(case['steps'])]
    site = read(case['site']) if isinstance(case['site'], str) else case['site']
    chosen = mission(site, case['scenario'])
    area = around(site, case.get('surroundings'))
    if kind == 'field':
        start = {'north_m': 0., 'east_m': 0., 'altitude_m': 0., 'heading_deg': 0., 'grounded': True}
        aircraft = Aircraft(dict(offers={}, battery=None, regime=False, surfaces=False, lag=1., brakes=False), start)
        flight = flight_class()(aircraft, site, case['profile'], chosen, surroundings=area)
        if case['one_by_one']:
            flight.building_cells = None
        answers = [flight.building_cells is None, flight.terrain is None, flight.roof_clearance_m, flight.ceiling_m, flight.return_altitude_m,
                   [flight.roof_tops[id(roof)] for roof in site.get('buildings', [])]]
        for north, east, altitude in case['questions']:
            answers.append((flight._ground_rise(north, east), flight._obstacle_at(north, east, altitude)))
        for north, east, _ in case['questions'][::6]:
            try:
                answers.append(flight._clear_way_home({'north_m': north, 'east_m': east}))
            except ValueError as error:
                answers.append(str(error))
        return answers
    start, plan = case['aircraft']['start'], case['orders']
    if 'aim' in case:
        plan = aimed(case, start, chosen) + plan
    log = Log() if case['log'] else None
    aircraft = Aircraft(case['aircraft'], start)
    if kind == 'street':
        from solutions.aam.flight_simulation.mission.urban_observation_flight import UrbanObservationFlight
        flight = UrbanObservationFlight(aircraft, site, case['profile'], chosen, mode=case['mode'], logger=log)
    else:
        flight = flight_class()(aircraft, site, case['profile'], chosen, mode=case['mode'], logger=log, fixed_area=case['fixed_area'],
                                surroundings=area)
        if case['one_by_one']:
            flight.building_cells = None
    answer = fly(flight, aircraft, plan)
    events = log.events if log else []
    return (*answer, hashlib.sha256(repr(events).encode()).hexdigest(), [event for event in events if event[0] != 'flight_sample'][:40])
