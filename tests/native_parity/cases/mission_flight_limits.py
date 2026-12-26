"""mission/flight.py on its limits: short flights that stand exactly on a limit or a little beside it, and orders in the situations
where they are refused. Drawn at large (cases/mission_flight.py) such numbers hardly ever come up. Flown by the same code as there."""
import importlib.util
import math
from pathlib import Path


def beside(name):
    """Another cases file of this folder."""
    spec = importlib.util.spec_from_file_location(f'parity_{name}', Path(__file__).with_name(f'{name}.py'))
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


flights = beside('mission_flight')
COMPARE_INPUTS = False
SMALL, HARD = .05, (0., .05, -.05, .9, -.9, 1.5, -1.5)  # how far beside a limit
ISLANDS = ((168.34, 257.86, -22.01, 49.21), (264.87, 322.93, 67.45, 143.95), (280.04, 327.56, -14.99, 29.79))


def flight(rng, start, orders, *, profile=(), site=(), offers=None, **changes):
    place = {'north_m': 0., 'east_m': 0., 'altitude_m': 0., 'heading_deg': 0., 'grounded': False, **start}
    known = {'id': 'camera', 'speed_mps': 10., 'climb_mps': 4., 'descent_mps': 3., 'yaw_rate_deg_s': 90., 'endurance_minutes': 20,
             'rotor_span_m': .6, **dict(profile)}
    field = {'id': 'test', 'range_m': 150., 'origin': {'latitude': 37.54, 'longitude': 127.07, 'orthometric_height_m': 20.}, 'buildings': [],
             **dict(site)} if not isinstance(site, str) else site
    offers = dict(live_wind=True, wind_ned_mps=(2., -1., 0.)) if offers is None else offers
    aircraft = dict(start=place, offers=offers, lag=rng.choice([1., .3]), battery=None, regime=False, surfaces=False, brakes=False)
    aircraft.update({name: changes.pop(name) for name in list(changes) if name in aircraft or name == 'uneven'})
    return {**dict(kind='flight', site=field, profile=known, aircraft=aircraft, scenario='free', mode=rng.choice(['normal', 'sport']), fixed_area=False,
                   surroundings=None, log=True, one_by_one=False, orders=[*orders, ('close',)]), **changes}


def wing(rng):
    """Flight on the wing: from which height it may begin, how the sticks steer it, what ends it."""
    height = rng.choice([4., 4. - SMALL, 4. + SMALL, 4.4, 12.])
    plan = [('action', 'pause', None), ('action', 'cruise', True), ('action', 'pause', None)] if rng.random() < .3 else []
    plan += [('action', 'cruise', True), ('step', rng.randint(1, 9), .1)]
    for _ in range(2):
        plan += [('set_input', {'forward': 1, 'right': rng.choice([1, -1, .4, -.7]), 'yaw': rng.choice([0, .8, -.8, .3])}), ('step', 3, .1)]
    plan += rng.choice([[('action', 'land', None)], [('action', 'return', None)], [('set', 'battery_pct', rng.choice([4.01, 4., 3.9, 4.6]))],
                        [('action', 'cruise', False)], [('move', {'altitude_m': 0., 'climb_mps': 0.}), ('set_input', {'climb': -1})]])
    plan += [('step', 10, .1), ('action', 'cruise', rng.choice([True, False])), ('step', 6, .1), ('action', 'cancel_assist', None), ('step', 3, .1)]
    return flight(rng, {'altitude_m': height, 'north_m': 12.}, plan, profile={'cruise_supported': True}, regime=rng.random() < .8)


def battery(rng):
    left = rng.choice([7., 7.5, 8., 7.99, 8.01, 4., 4.5, 4.01])
    if rng.random() < .5:
        return flight(rng, {'grounded': True}, [('set', 'battery_pct', left), ('action', 'takeoff', None), ('step', 30, .1)])
    if rng.random() < .3:  # until nothing is left, and beyond
        return flight(rng, {'altitude_m': 9.}, [('set', 'battery_pct', .02), ('set_input', {'climb': .1}), ('step', 40, .2)],
                      profile={'endurance_minutes': rng.uniform(1, 3)})
    return flight(rng, {'altitude_m': 9.}, [('action', 'land', None), ('step', 2, .1), ('set', 'battery_pct', left), ('action', 'cancel_assist', None),
                                            ('step', 4, .1), ('action', 'takeoff', None), ('step', 90, .1)], uneven=rng.random() < .5)


def hill(rng):
    """Ground that stands above the pad: too high to land on, a floor under a descent, a wall."""
    rise = rng.choice([4., 5., 5.1, 5.6, 6., 6.4, 7., .5, .9, 1.1, 30.])
    site = {'terrain': {'spacing_m': 30, 'half_cells': 3, 'rise_m': [[rise]*7 for _ in range(7)]}, 'ceiling_m': rng.choice([60, 41., 40.]),
            'return_altitude_m': rng.choice([8, 30.])}
    height = max(.1, rise + rng.choice([-6.6, -6., -5.7, -5., -4.5, -6 + SMALL, -6 - SMALL, 0., 2., 9.]))
    plan = rng.choice([[('step', 1, .04)], [('set_input', {'climb': -1}), ('step', 30, .1)], [('action', 'land', None), ('step', 50, .1)],
                       [('action', 'return', None), ('step', 60, .2)]])
    return flight(rng, {'north_m': rng.choice([60., -31.]), 'altitude_m': height}, [*plan, ('action', 'land', None), ('step', 3, .1)],
                  site={**site, 'ground': 'terrain'}, surroundings=rng.choice([None, 'land', 'roofs']))


def fence(rng):
    """The end of the exercise area, fast, and the ceiling."""
    reach = rng.choice([60., 150., 20.])
    if rng.random() < .3:
        ceiling = rng.choice([30., 34])
        return flight(rng, {'altitude_m': ceiling + rng.choice(HARD), 'north_m': 5.}, [('set_input', {'climb': 1}), ('step', 3, .1)],
                      site={'ceiling_m': ceiling, 'return_altitude_m': 9.})
    return flight(rng, {'north_m': max(0., reach - 32 + rng.choice(HARD)), 'altitude_m': 9., 'heading_deg': rng.choice([0., 170.])},
                  [('set_input', {'forward': 1, 'right': rng.choice([0, .5])}), ('step', 3, .04), ('step', 40, .1)], site={'range_m': reach},
                  profile={'speed_mps': 28.}, mode='sport', fixed_area=True, lag=1.)


def winds(rng):
    calm = rng.choice([(0., 0., 0.), (0., 3., 0.), (0., -2., 0.), (2., 0., 0.), (-1., 2., .7)])
    offers = dict(live_wind=rng.random() < .9, wind_ned_mps=calm)
    if rng.random() < .7:
        offers['wind_profile'] = 'steady'
    if rng.random() < .3:
        offers['local_wind_ned_mps'] = rng.choice([(0., 0., 0.), (0., .4, .2), (3., 3., -1.)])
    plan = [('snapshot',), ('step', 2, .1)]
    for setting in rng.sample(flights.WINDS, 9):
        plan += [('action', 'wind', setting), ('snapshot',)]
    plan += [('can_change_wind',), ('set', 'phase', 'collision'), ('can_change_wind',), ('action', 'wind', flights.WINDS[0])]
    profile = {'wind_profiles': ['steady', 'gust', 'veer']} if rng.random() < .8 else {}
    if rng.random() < .3:
        profile['aam_practice'] = True
    return flight(rng, {'altitude_m': 9.}, plan, offers=offers if rng.random() < .9 else {}, surfaces=True,
                  profile={**profile, 'control_surfaces': [{'node': 'a'}], 'wing_speed_mps': rng.choice([5., 9.])})


def picture(rng):
    """The picture of a subject straight north of its point: distance, height, direction and tilt on their limits."""
    away, above = rng.choice([0., 15., 15. - SMALL, 15. + SMALL, 15.9]), rng.choice([0., 0., 12., -12., 12. + SMALL, -12. - SMALL, 12.9])
    turn, tilt = rng.choice([24., 24. - SMALL, 24. + SMALL, 24.9, 336., 335.9, 0., 180., 204.]), rng.choice([17., -17., 17. - SMALL, 17. + SMALL, 17.9, 0.])
    limit = rng.randrange(4)
    away, above = away if limit == 0 else 0., above if limit == 1 else 0.
    heading, tilt = turn if limit == 2 else 0., tilt if limit == 3 else 0.
    point = {'north_m': 0., 'east_m': 0., 'altitude_m': 18.}
    if rng.random() < .15:
        point['altitude_m'], above = 9., -9.  # the point is within reach from the ground
    subject = {'north_m': 40., 'east_m': 0., 'height_m': 18. + above}
    ground = point['altitude_m'] + above == 0
    buildings = [{'label': '탑', 'height_m': 30., 'footprint': [[-9, -9], [-9, 9], [20, 9], [20, -9]]}] if rng.random() < .15 else []
    return flight(rng, {'north_m': away, 'altitude_m': point['altitude_m'] + above, 'heading_deg': heading, 'grounded': ground},
                  [('action', 'gimbal', tilt), ('snapshot',), ('step', 1, .04), ('action', 'photo', None), ('snapshot',), ('action', 'photo', None),
                   ('capture', 0)], site={'missions': {'photo': {'waypoint': point, 'subject': subject}}, 'buildings': buildings}, scenario='photo')


def gates(rng):
    """A gate of the course that is just reached, and the way out and back of the precise landing."""
    if rng.random() < .5:
        course = [{'north_m': 20., 'east_m': -12., 'altitude_m': 18.}, {'north_m': 28., 'east_m': -12., 'altitude_m': 24.}]
        away, above = rng.choice([8., 8. - SMALL, 8. + SMALL, 0., 8.9]), rng.choice([6., -6., 6. + SMALL, -6. - SMALL, 0., 6.9])
        return flight(rng, {'north_m': 20. - away, 'east_m': -12., 'altitude_m': 18. - above}, [('step', 1, .04), ('move', {'north_m': 28.}), ('step', 2, .04),
                      ('move', {'altitude_m': 24.}), ('step', 2, .04)], site={'missions': {'course': course}}, scenario='course')
    out, high = 35. + rng.choice(HARD), 5. + rng.choice(HARD)
    if rng.random() < .5:
        out = 60.
    back = rng.choice([2.5, 2.5 - SMALL, 2.5 + SMALL, 3.4, 0.])
    return flight(rng, {'north_m': out, 'altitude_m': high}, [('step', 1, .04), ('move', {'north_m': back, 'altitude_m': .03}), ('set', 'phase', 'landing'),
                  ('step', 3, .1), ('step', 1, .1)], scenario='precision')


def way_back(rng):
    """The return and its phases, and what moves the aircraft on its way."""
    start = {'north_m': rng.choice([30., .75, .75 + SMALL, .9, .4, 6.]), 'altitude_m': rng.choice([22., 21.4, 21.4 - SMALL, 3., 40.])}
    speed = rng.choice([.35, .35 + SMALL, .35 - SMALL, .85, .85 + SMALL, .85 - SMALL, 0., 3.])
    phase = rng.choice(['return_climb', 'return_travel', 'return_descend', 'landing', 'takeoff'])
    plan = [('step', 1, .04), ('set', 'phase', phase), ('move', {'north_mps': speed, 'east_mps': 0.}), ('step', 1, .04),
            ('move', {'altitude_m': rng.choice([1.7, 9., 20., 24., 40.])}), ('step', 2, .04), ('move', {'north_m': rng.choice([.7, 2., 2.7, 5., -4.]), 'east_m': 3.}),
            ('step', 2, .1), ('set', 'phase', 'return_descend'), ('step', 2, .1), ('action', 'pause', None), ('step', 1, .1), ('action', 'pause', None),
            ('step', 60, .2)]
    return flight(rng, start, plan, regime=rng.random() < .5, profile={'takeoff_height_m': rng.choice([3, 3.5, 22.])})


def passage(rng):
    """Under a gate a return would climb into its ceiling; an island reaches past the outline of its register entry."""
    place = rng.choice(['places/gwanghwamun_square', 'places/olympic_park', 'places/banpo_hangang'])
    north, east = flights.LANDMARKS[place][0]
    start = {'north_m': north + rng.uniform(-6, 6), 'east_m': east + rng.uniform(-9, 9), 'altitude_m': rng.uniform(.5, 6)}
    if place == 'places/banpo_hangang':
        n0, n1, e0, e1 = rng.choice(ISLANDS)
        along, inward = rng.uniform(.3, .7), rng.uniform(-1., 4.)
        start.update(rng.choice([{'north_m': n0 + inward, 'east_m': e0 + along*(e1 - e0)}, {'north_m': n1 - inward, 'east_m': e0 + along*(e1 - e0)},
                                 {'east_m': e0 + inward, 'north_m': n0 + along*(n1 - n0)}, {'east_m': e1 - inward, 'north_m': n0 + along*(n1 - n0)}]))
        start['altitude_m'] = rng.uniform(.5, 5.)
    return flight(rng, start, [('snapshot',), ('action', 'return', None), ('step', 4, .1), ('move', {'altitude_m': 60.}), ('action', 'return', None),
                               ('step', 3, .1)], site=place, profile={'collision_radius_m': rng.choice([.2, .6, 1.4])})


def roofs(rng):
    """Beside the walls of a field with many buildings, whose cells end between two of them, and short ways home."""
    buildings = [flights.box(rng, 180.) for _ in range(rng.choice([48, 49, 49, 70]))]
    if rng.random() < .5:
        buildings[0] = {'height_m': 26., 'label': '격납고', 'footprint': [[4, -5], [4, 5], [30, 5], [30, -5]]}
    reach, questions = rng.choice([.3, 2., 7.]), []
    for index in range(48):
        if index % 6 == 0:
            far, angle = rng.choice([0., .5, 1., 1. - SMALL, 1.2, 1.6, 9.9, 10., 10.4, 25., 110.]), rng.choice([0., rng.uniform(-3.1, 3.1)])
            questions.append((far*math.cos(angle), far*math.sin(angle), 3.))
            continue
        roof = rng.choice(buildings)
        (n0, e0), (n1, e1) = rng.choice(list(zip(roof['footprint'], roof['footprint'][1:] + roof['footprint'][:1])))
        length, along, off = math.hypot(n1 - n0, e1 - e0), rng.random(), reach*rng.choice([.2, .9, 1., 1.05, -.3])
        questions.append((n0 + along*(n1 - n0) + off*(e1 - e0)/length, e0 + along*(e1 - e0) - off*(n1 - n0)/length,
                          roof['height_m'] + rng.choice([-1., reach, reach - SMALL, reach + SMALL])))
    site = {'id': 'test', 'range_m': 200., 'origin': {'latitude': 37.54, 'longitude': 127.07}, 'buildings': buildings,
            **rng.choice([{}, {'ceiling_m': rng.choice([60., 33, 90])}])}
    return dict(kind='field', site=site, profile={'id': 'camera', 'speed_mps': 9., 'rotor_span_m': 2*reach}, scenario=rng.choice(['free', 'course']),
                surroundings=rng.choice([None, None, 'roofs']), one_by_one=rng.random() < .2, questions=questions)


def orders(rng):
    """Every order once more where nobody would give it, and what a pause does to the sticks."""
    ask = [('action', 'mode', ['sport']), ('action', 'mode', 'sport'), ('action', 'playback_speed', 2), ('action', 'playback_speed', 2.), ('action', 'playback_speed', 8),
           ('action', 'record', True), ('action', 'photo', None), ('action', 'gimbal', 20), ('action', 'gimbal', '-90'), ('action', 'pause'),
           ('action', 'photo'), ('action', 'takeoff'), ('action', 'cancel_assist'), ('action', 'land', None), ('action', 'cruise', False),
           ('action', 'cruise', 1), ('action', ['land'], None), ('action', None, None), ('set_input', {'forward': 1}), ('set_input', {'climb': '1'})]
    plan = [('set_input', {'forward': 1, 'yaw': .5}), ('step', 1, .1)]
    if rng.random() < .5:
        plan += [('action', 'pause', None), ('step', 1, .1), ('action', 'pause', None), ('step', 2, .1)]
    for order in rng.sample(ask, 9):
        plan += [order, ('step', 1, .1)]
    start = {'altitude_m': 9.} if rng.random() < .6 else {'grounded': True}
    if rng.random() < .3:
        plan.insert(1, ('move', {'altitude_m': 0.}))
    return flight(rng, start, plan, profile={'cruise_supported': rng.random() < .7}, brakes=rng.random() < .3, log=rng.random() < .8,
                  scenario=rng.choice(['free', 'free_bare', 'precision']))


SCRIPTS = wing, battery, hill, fence, winds, picture, gates, way_back, passage, roofs, orders


def cases(rng, count):
    while True:
        for script in SCRIPTS:
            yield script(rng)


def run(case):
    return flights.run(case)
