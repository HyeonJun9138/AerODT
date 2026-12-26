"""vehicle_twin/flight_profile.py: plans, and whole flights by them on the real test routes and on short made-up ones.

Every state for the screen and every event of the log counts, with its members in their order: a hash over all of them and a few to read.
A flight takes seconds, so ask for few: --count 150.
"""
import contextlib
import functools
import hashlib
import importlib.util
import math
import os
from pathlib import Path
import runpy

COMPARE_INPUTS = False
os.environ['JSBSIM_DEBUG'] = '0'  # no banner for each flight
NAMES = ('kp2a_v04', 'kp2c_v21')
FORWARD = ('auto', 'nacelle', 'pitch', 'attitude', 'staged')
REVERSE = ('auto', 'nacelle', 'pitch', 'attitude', 'climb', 'path', 'staged', 'short_stop')
SHAPES = ('hold', 'climb', 'descend', 'bump', 'dip')
PROCEDURES = ('custom', 'T1', 'T2', 'T3', 'T4', 'T5')
GROUND_AND_CLIMB = ('idle', 'manual', 'depart_wait', 'climb', 'depart_hover', 'failed', 'complete')
CRUISE = {'kp2a_v04': 59., 'kp2c_v21': 22.}


@functools.lru_cache(maxsize=1)
def flights_case():
    """What the case of the other KP-2 flights has for places and logs."""
    spec = importlib.util.spec_from_file_location('vdt_flight_case', Path(__file__).with_name('vdt_flight.py'))
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


# ---- plans ---------------------------------------------------------------------------------------------------------------

def a_plan(rng, name, low=False):
    """One a flight may fly, `low` on a short route."""
    cruise = CRUISE[name]
    height = rng.choice([60, 80, 100., rng.uniform(50, 140)]) if low else rng.choice([100, 150, 300, 450, 600, rng.uniform(80, 690)])
    plan = {'cruise_altitude_m': height, 'transition_altitude_m': rng.choice([30, 40, 25., rng.uniform(15, 48)]),
            'arrival_altitude_m': rng.choice([30, 20, rng.uniform(15, 45)])}
    if rng.random() < .6:
        plan['cruise_speed_mps'] = rng.choice([round(cruise*factor) for factor in (.9, 1., 1.1, 1.2)] + [cruise*rng.uniform(.9, 1.1)])
    for field, choices in (('hover_s', (3, 6, 2.5, 0)), ('height_shape', SHAPES), ('height_change_m', (5, 10, 14.5)), ('method', FORWARD),
                           ('pace', ('slow', 'normal', 'fast')), ('return_method', REVERSE)):
        if rng.random() < .55:
            plan[field] = rng.choice(choices)
    if plan.get('height_shape') in ('descend', 'dip'):
        plan['transition_altitude_m'] = 45
    if rng.random() < .55:
        plan['departure_procedure'] = rng.choice(PROCEDURES)
    if rng.random() < .55:
        plan['arrival_procedure'] = rng.choice((*PROCEDURES, 'mirror'))
    return plan


def any_value(rng, field):
    number = rng.choice([0, 15, 14.999, 15., 700, 700.5, 50, 1e9, -3, 3600, 3601, 44.7, 44, 71, 72, 685, 686, True, None, '30', float('nan'), float('inf'), [30],
                         rng.uniform(0, 800)])
    word = rng.choice([*SHAPES, *REVERSE, *PROCEDURES, 'mirror', 'slow', 'fast', 'T6', '', None, 3, ['auto']])
    return number if field.endswith(('_m', '_s', '_mps')) or rng.random() < .1 else word


FIELDS = ('transition_altitude_m', 'hover_s', 'height_shape', 'height_change_m', 'method', 'pace', 'cruise_altitude_m', 'cruise_speed_mps', 'return_method',
          'arrival_altitude_m', 'departure_procedure', 'arrival_procedure')


def plan_question(rng):
    name = rng.choice(NAMES)
    plan = a_plan(rng, name)
    for _ in range(rng.choice([0, 0, 1, 1, 2])):
        field = rng.choice(FIELDS)
        plan[field] = any_value(rng, field)
    if rng.random() < .03:
        plan['more'] = 1
    controller = None
    if rng.random() < .6:
        controller = {'name': rng.choice(['own', '', None]), 'summary': 'x', 'limits': rng.choice([{}, None, {'tilt_deg': 9}]),
                      'profile': rng.choice([{}, {'cruise_mps': 60}, {'acceleration_limit_mps2': .8, 'cruise_mps': 59}, {'deceleration_limit_mps2': 1}]),
                      'handling': rng.choice([{}, {'normal': {'speed_up_mps': 3}}]), 'gains': rng.choice([{}, {'tilt_rate_deg_s': 3}, {'attitude_radps': 2.2}])}
    return 'plan', name, plan, controller, [rng.choice([0, 1, .5, -1, 2, rng.random()]) for _ in range(3)]


def corners(rng, name):
    """Of a route short enough to fly in minutes: the last bend and a final behind it."""
    speed, heading, north, east, points = CRUISE[name], rng.uniform(-math.pi, math.pi), 0., 0., []
    count = rng.choice([1, 2, 2, 2, 3])
    for i in range(count):
        length = (rng.uniform(95, 120) if count == 1 else rng.uniform(42, 62))*speed
        north, east = north + length*math.cos(heading), east + length*math.sin(heading)
        points.append({'id': f'W{i}', 'label': '점', 'label_en': 'Point', 'north_m': north, 'east_m': east})
        heading += rng.choice([rng.uniform(-1.3, 1.3), rng.uniform(-.8, .8), .01])
    return points


def towers(rng, points):
    """Beside and under the legs, a few above the heights of a plan."""
    found, last = [], (0., 0.)
    for point in points:
        goal = point['north_m'], point['east_m']
        for _ in range(rng.choice([0, 1, 3])):
            share, aside = rng.uniform(.05, .97), rng.choice([0., rng.uniform(-90, 90), rng.uniform(-400, 400)])
            length = math.dist(last, goal)
            along = (goal[0] - last[0])/length, (goal[1] - last[1])/length
            north, east = last[0] + share*length*along[0] - aside*along[1], last[1] + share*length*along[1] + aside*along[0]
            half = rng.uniform(8, 30)
            found.append((rng.choice([20., 45., 70.5, rng.uniform(5, 95)]), rng.choice(['', '높은 건물']),
                          [(north - half, east - half), (north + half, east - half), (north + half, east + half), (north - half, east + half)]))
        last = goal
    return found


def weather(rng, name, kinds=('steady', 'gust', 'veer', 'turbulence'), strength=None):
    if strength is None and rng.random() < .25:
        return None
    return flights_case().wind(rng, name, kinds, strength)


def controller_of(rng):
    if rng.random() < .8:
        return None
    return dict(id='tuned', name='조율', preset=rng.choice([{'gains': {'velocity_gain': .7}}, {'limits': {'altitude_hold_gain_per_s': .5}}, {'profile': {'cruise_mps': 21.}}]))


def flown(rng, name, place=None, plan=None, wind=None, powertrain='python', changes=True):
    if place is None:
        points = corners(rng, name)
        place = 'made', points, towers(rng, points) if rng.random() < .6 else []
    dt = rng.choice([.04, .04, .1, .2])
    orders = [('step', 2, dt), ('takeoff',)]
    if changes and rng.random() < .3:
        orders += [('until_over', round(rng.uniform(5, 260)/dt), dt),
                   rng.choice([('change_wind', weather(rng, name, strength=rng.uniform(0, 1))), ('action', 'cancel_assist', None), ('action', 'pause', True),
                               ('soc', .01), ('action', 'land', None), ('takeoff',)]), ('step', 30, dt), ('action', 'pause', False)]
    orders += [('until_over', round(1500/dt), dt), ('ask',), ('step', 2, dt), ('takeoff',), ('step', 60, dt)]
    return dict(kind='flight', name=name, place=place, plan=plan or a_plan(rng, name, place[0] == 'made'), wind=wind, powertrain=powertrain,
                controller=controller_of(rng), mode=rng.choice(['normal', 'sport']), orders=orders)


STAGES = ('climb', 'depart_hover', 'rotor_climb', 'conversion', 'route_cruise', 'recover', 'rotor_descent', 'pad_approach', 'arrival_hover', 'land', 'arrive_wait')


def moved(rng, name):
    """At some place of the procedure, from a hover near the pad it goes to."""
    case = flown(rng, name, wind=weather(rng, name, ('steady', 'veer', 'veer', 'turbulence', 'turbulence', 'gust'), rng.choice([.3, .6, .8, 1.])))
    goal, near = case['place'][1][-1], rng.choice([.3, .9, 3., 30., 200.])
    stage = rng.choice(STAGES[5:] if rng.random() < .8 else STAGES)
    if stage == 'rotor_descent':
        case['plan'].update(arrival_procedure='T4', cruise_altitude_m=max(80, case['plan']['cruise_altitude_m']))
    elif stage == 'rotor_climb':
        case['plan'].update(departure_procedure='T4', cruise_altitude_m=max(80, case['plan']['cruise_altitude_m']))
    where = dict(north_m=goal['north_m'] + rng.uniform(-near, near), east_m=goal['east_m'] + rng.uniform(-near, near),
                 height_m=rng.choice([.2, 1.5, 6., 12., 25., case['plan']['arrival_altitude_m'], rng.uniform(1, 60)]), roll_deg=rng.choice([0., 0., 0., 8., 100.]))
    if stage in STAGES[:4]:
        where.update(north_m=rng.uniform(-9, 9), east_m=rng.uniform(-9, 9))
    dt = rng.choice([.04, .04, .2])
    case['orders'] = [('step_free', 3, dt), ('place', where), ('continue_at', stage, 0 if stage in STAGES[:4] else 'last'), ('step', round(rng.uniform(6, 60)/dt), dt),
                      ('ask',)]
    return case


def asked(rng, name):
    """The parts one by one, on states that never were: `count` questions."""
    case = flown(rng, name, wind=weather(rng, name, strength=rng.choice([.2, .7, 1.])), changes=False)
    questions = []
    for _ in range(30):
        goal = rng.choice(case['place'][1])
        near = rng.choice([5., 80., 900.])
        speed, course = rng.choice([0., 3., 8., rng.uniform(0, 1.2*CRUISE[name])]), rng.uniform(-math.pi, math.pi)
        state = dict(time_s=rng.uniform(0, 400), north_m=goal['north_m'] + rng.uniform(-near, near), east_m=goal['east_m'] + rng.uniform(-near, near),
                     altitude_m=rng.uniform(0, 120), climb_mps=rng.uniform(-4, 4), north_mps=speed*math.cos(course), east_mps=speed*math.sin(course),
                     heading_deg=rng.uniform(0, 360), roll_deg=rng.choice([0., rng.uniform(-30, 30)]), grounded=False,
                     vdt=dict(wind=dict(ned_mps=[rng.uniform(-15, 15), rng.uniform(-15, 15), rng.uniform(-3, 3)]), control=dict(heading_ref_deg=rng.uniform(-180, 540))))
        questions.append((rng.choice([None, None, ('brake_from_m', 300.), ('brake_from_m', None), ('approach_gust_mps', rng.uniform(0, 8)),
                                      ('final_crosswind_mps', rng.uniform(0, 20)), ('test_phase', rng.choice(STAGES)), ('mission_index', rng.randrange(8)),
                                      ('route_velocity', (state['time_s'] - .04, 3., 4.)), ('start_height', 33.)]),
                          state, speed, rng.uniform(0, 300), rng.choice(REVERSE), rng.uniform(-100, 900), rng.random() < .3))
    questions[0] = (('route_velocity', (questions[0][1]['time_s'] - .04, 3., 4.)), *questions[0][1:])  # what a leg goes on from
    case['orders'] = [('takeoff',), ('questions', questions)]
    return case


def cases(rng, count):
    yield 'options',
    # Each reason a plan is refused for, and what is on either side of a limit.
    high, short = {'cruise_altitude_m': 60, 'arrival_altitude_m': 60}, {'cruise_altitude_m': 60, 'transition_altitude_m': 60}
    yield 'plans', [(name, plan) for name in NAMES for plan in (
        None, [], 'T1', {'more': 1}, {'method': 'fast'}, *({**height, side: way} for height in (high, short) for side in ('departure_procedure', 'arrival_procedure')
                                                           for way in ('T1', 'T4', 'T5')),
        *({'height_shape': shape, 'transition_altitude_m': height, 'height_change_m': change, 'cruise_altitude_m': 700} for shape in SHAPES
          for height in (10, 15, 29, 29.5, 30, 45, 600, 686, 700) for change in (5, 14.5, 15)),
        *({field: value} for field in ('hover_s', 'cruise_speed_mps', 'cruise_altitude_m') for value in (0, -1, 3, 1000, 'x', None, True, float('nan'))))]
    for name in NAMES:
        for plan in ({}, {'departure_procedure': 'T4'}, {'departure_procedure': 'T5', 'arrival_procedure': 'T2'}):
            yield flown(rng, name, plan={**plan, 'cruise_altitude_m': 100, 'arrival_altitude_m': 25}, changes=False)
        for given in (('veer', 1.), ('turbulence', 1.), ('steady', .9)):
            yield flown(rng, name, wind=weather(rng, name, given[:1], given[1]), changes=False)
    for name, destination in (('kp2a_v04', 'VP004'), ('kp2c_v21', 'VP004'), ('kp2c_v21', 'VP009'), ('kp2c_v21', 'VP017')):
        plan = {'cruise_altitude_m': 150, 'transition_altitude_m': 30, 'height_shape': 'climb', 'height_change_m': 30, 'cruise_speed_mps': 20} if name == 'kp2c_v21' else {}
        yield flown(rng, name, ('real', destination), plan, changes=False)
    yield flown(rng, 'kp2c_v21', ('real', 'VP004'), {'cruise_speed_mps': 26}, changes=False)
    for name, kind in (('kp2a_v04', 'turbulence'), ('kp2c_v21', 'turbulence'), ('kp2c_v21', 'steady')):
        # The wind changes on the way, a wall stands in it, and the battery is not enough for a second flight.
        case = flown(rng, name, wind=weather(rng, name, ('turbulence',), .8), changes=False)
        case['orders'] = [('takeoff',), ('until_over', 1500, .04), ('change_wind', weather(rng, name, (kind,), 1.)), *case['orders'][2:]]
        yield case
    for name in NAMES:
        case = flown(rng, name, plan={'cruise_altitude_m': 100}, wind=None, changes=False)
        (north, east), width = [case['place'][1][0][key]*.6 for key in ('north_m', 'east_m')], 250.
        yield {**case, 'place': (*case['place'][:2], [(400., rng.choice(['', '벽']), [(north - width, east - width), (north + width, east - width),
                                                                                       (north + width, east + width), (north - width, east + width)])])}
    yield dict(flown(rng, 'kp2a_v04', wind=None, changes=False), orders=[('soc', .03), ('takeoff',), ('step', 50, .04), ('ask',), ('soc', .002), ('step', 200, .04)])
    # More wind than the battery reaches the other end in, a wind that turns with all its strength, and a flight set down inside a building.
    yield flown(rng, 'kp2c_v21', ('real', 'VP004'), {'cruise_speed_mps': 20}, dict(speed_mps=15., from_deg=270, kind='veer'), changes=False)
    for heading in (270, rng.uniform(0, 360)):
        yield flown(rng, 'kp2c_v21', wind=dict(speed_mps=15., from_deg=heading, kind='veer'), changes=False)
    for kind, speed in (('veer', 15.), ('veer', 13.), ('turbulence', 9.), ('turbulence', 7.)):
        wind = dict(speed_mps=speed, from_deg=rng.uniform(0, 360), kind=kind, **(dict(intensity='severe', seed=rng.randrange(99)) if kind == 'turbulence' else {}))
        yield dict(flown(rng, 'kp2c_v21', wind=wind, changes=False), numbers='kfds')
    for behind in (0, 180):  # along the first leg, so that it departs without turning into the wind
        case = flown(rng, 'kp2c_v21', changes=False)
        first = case['place'][1][0]
        course = math.degrees(math.atan2(first['east_m'], first['north_m']))
        yield dict(case, numbers='kfds', wind=dict(speed_mps=9., from_deg=(course + behind) % 360, kind='turbulence', intensity='severe', seed=rng.randrange(99)))
    for name in NAMES:  # a gust pushes it down while it waits over the pad
        case = flown(rng, name, plan={'cruise_altitude_m': 100, 'arrival_altitude_m': 20, 'return_method': 'path'}, wind=dict(speed_mps=15., from_deg=200, kind='veer'), changes=False)
        goal = case['place'][1][-1]
        yield {**case, 'orders': [('step_free', 3, .04), ('place', dict(north_m=goal['north_m'], east_m=goal['east_m'], height_m=17., roll_deg=0., sink_mps=1.)),
                                  ('continue_at', 'arrival_hover', 'last'), ('step', 100, .04), ('ask',)]}
    for name, called in zip(NAMES, ('', '높은 건물')):
        case = flown(rng, name, plan={'cruise_altitude_m': 100}, wind=None, changes=False)
        north, east = (case['place'][1][0][key]*.5 for key in ('north_m', 'east_m'))
        yield {**case, 'place': (*case['place'][:2], [(60., called, [(north - 20, east - 20), (north + 20, east - 20), (north + 20, east + 20), (north - 20, east + 20)])]),
               'orders': [('takeoff',), ('step', 100, .04), ('place', dict(north_m=north, east_m=east, height_m=30., roll_deg=0.)), ('step', 20, .04), ('ask',)]}
    for name in NAMES:
        yield flown(rng, name, wind=weather(rng, name, ('steady',), .6), powertrain='vdt_dynamic', changes=False)
    for name in NAMES:  # nobody measured how far it needs to stop
        yield dict(flown(rng, name, wind=weather(rng, name, ('steady',), .5), changes=False), unmeasured=True)
    yield dict(asked(rng, 'kp2a_v04'), unmeasured=True)
    while True:
        name, kind = rng.choice(NAMES), rng.random()
        if kind < .22:
            yield flown(rng, name, wind=weather(rng, name))
        elif kind < .5:
            yield moved(rng, name)
        elif kind < .62:
            yield asked(rng, name)
        else:
            yield plan_question(rng)


# ---- how it is asked -----------------------------------------------------------------------------------------------------

@functools.lru_cache(maxsize=1)
def catalog():
    from solutions.aam.aircraft_analysis.vehicle_twin.flights import twin_catalog
    return twin_catalog(Path.cwd(), Path('no workspace'))  # the shipped vertiports only


def site_of(place):
    from solutions.aam.aircraft_analysis.vehicle_twin import flight_profile, route_obstacles
    from solutions.aam.aircraft_analysis.vehicle_twin.seoul_site import cached_site
    from solutions.aam.flight_simulation.mission.vertiport_sites import vertiport_files
    kind, *rest = place
    files = vertiport_files(Path.cwd(), Path('no workspace'))
    if kind == 'real':
        flight_profile.route_field = route_obstacles.route_field
        return cached_site(files, rest[0])
    points, buildings = rest
    flight_profile.route_field = lambda site: route_obstacles.ObstacleField([route_obstacles.Building(*building) for building in buildings])
    named = lambda key, role, point: dict(id=key, name=key + '역', name_en=key, role=role, record=None, **point)
    length = sum(math.dist((a['north_m'], a['east_m']), (b['north_m'], b['east_m'])) for a, b in zip([dict(north_m=0., east_m=0.), *points], points))
    goal = {key: points[-1][key] for key in ('north_m', 'east_m')}
    return dict(cached_site(files), vertiports=[named('A', 'origin', dict(north_m=0., east_m=0.)), named('B', 'destination', goal)],
                route=dict(origin='A', destination='B', corners=points, length_m=length))


def checked(name, plan):
    from models.vdt_kp2 import PROFILES, TRANSITION_MODES
    from solutions.aam.aircraft_analysis.vehicle_twin.flight_profile import check_plan
    return check_plan(PROFILES[name], TRANSITION_MODES, plan)


def run(case):
    valued = flights_case().valued
    if isinstance(case, dict):
        from solutions.aam.aircraft_analysis.vehicle_twin import flight_profile
        with drive_numbers(case.get('numbers')), without_stops(flight_profile) if case.get('unmeasured') else contextlib.nullcontext():
            return fly(case)
    if case[0] == 'plans':
        return [valued(refusal(*plan)) for plan in case[1]]
    return valued(options() if case[0] == 'options' else planned(*case[1:]))


@contextlib.contextmanager
def drive_numbers(drive):
    """The control numbers a package keeps for another drive: its own trim against the wind, flare and reserve."""
    from models import vdt_kp2
    kept = vdt_kp2._PACKAGE_PROFILES['powertrain_control']
    own = kept['python']
    if drive:
        kept['python'] = kept[drive]
        vdt_kp2.definition.cache_clear()
    try:
        yield
    finally:
        if drive:
            kept['python'] = own
            vdt_kp2.definition.cache_clear()


def refusal(name, raw):
    try:
        return checked(name, raw)
    except (ValueError, TypeError) as error:
        return type(error).__name__, str(error)


def options():
    from models.vdt_kp2 import PROFILES, TRANSITION_MODES
    from solutions.aam.aircraft_analysis.vehicle_twin import flight_profile as module
    offered = module.plan_options([dict(id=name, profile=PROFILES[name]) for name in PROFILES], TRANSITION_MODES)
    # The two numbers of a pace are in the C++ code.
    words = {key: {name: text for name, text in item.items() if type(text) is str} for key, item in module.PACES.items()}
    ranges = {key: {field: tuple(span) for field, span in item.items()} for key, item in offered.pop('numeric_ranges').items()}
    return offered, ranges, words, module.DEFAULT_PLAN, module.MAX_FLIGHT_S, module.LOWEST_CONVERSION_M, module.DESCENT_SLOPE, module.APPROACH_SHARE, [
        module.sustained_tailwind(1., (3., 4., 1.), (1., 1., 0.), .6, .8, dt, 2.) for dt in (0., .04, -1., 5.)]


def planned(name, raw, controller, progress):
    from models.vdt_kp2 import PROFILES
    from solutions.aam.aircraft_analysis.vehicle_twin import flight_profile as module
    from solutions.aam.aircraft_analysis.vehicle_twin.transition_procedures import procedure_ids
    plan = checked(name, raw)
    scenario = module.profile_scenario(site_of(('real', 'VP009')), plan, None if progress[0] < .5 else 20.)
    points = scenario['waypoints']
    lengths = module.leg_lengths(points)
    return (plan, procedure_ids(plan), module.plan_tuning(name, PROFILES[name], plan, controller), [module.conversion_height(plan, share) for share in progress],
            scenario, lengths, [module.cruise_wind_delay(points, lengths, 20., 9*a, 9*b) for a, b in ((0, 0), progress[:2], (-progress[2], 1), (3, 0))])


def ask(flight):
    """What a flight answers about itself."""
    answers = [flight.wind_departure, flight.start_height, flight.downflow_margin_m, flight.approach_speed_mps, flight.nominal_approach_mps, flight.cruise_timeout_s,
               flight.runup_speed, flight.leg_lengths, flight.final_north, flight.final_east, flight.final_crosswind_mps, flight.approach_gust_mps,
               flight.approach_in_gust(), flight.tailwind(), dict(flight.metrics), flight.brake_from_m, flight.mission_index, flight.heights.length,
               bool(flight.turbulence_flare), flight.failure_reason]
    for mode in REVERSE:
        answers.append([flight.final_airspeed(mode), *(flight.braking_distance(speed, mode) for speed in (0., 6., 20.5, 48.))])
    return answers


def question(flight, change, state, speed, to_exit, mode, remaining, diagonal):
    if change:
        value = change[1]
        if change[0] == 'mission_index':
            value %= len(flight.scenario['waypoints'])
        setattr(flight, change[0], value)
    answers = [flight.local_floor(state), flight.hover_departure_heading(state), flight.capturing_final(state, speed, to_exit, mode), flight.path_offset(remaining),
               flight.final_airspeed(mode), flight.braking_distance(speed, mode), flight.approach_in_gust(), flight.wind_departure,
               # Before the first leg there is no velocity it could go on from.
               flight.test_phase not in GROUND_AND_CLIMB and flight.runup_command(state, to_exit, speed, state['altitude_m'] + 1., diagonal=diagonal)]
    return answers


@contextlib.contextmanager
def breaking_plant():
    """JSBSim whose step raises an error, from the call on that is asked for: broken.update(error=..., after=1000)."""
    import jsbsim
    whole, broken = jsbsim.FGFDMExec, {}

    class Breaking(whole):
        def run(self):
            if broken:
                broken['after'] -= 1
                if broken['after'] < 0:
                    raise broken['error']
            return super().run()

    jsbsim.FGFDMExec = Breaking
    try:
        yield broken
    finally:
        jsbsim.FGFDMExec = whole


def broken_by(name):
    """The error of the library itself is a RuntimeError; an OverflowError is none."""
    import jsbsim
    return {'library': jsbsim.BaseError, 'runtime': RuntimeError, 'overflow': OverflowError, 'value': ValueError}[name]('the plant broke down')


@contextlib.contextmanager
def without_stops(module):
    """The Python module read one table after the other, the C++ flight is handed all of them."""
    name = 'stopping_table' if hasattr(module, 'stopping_table') else 'stopping_distances'
    kept = getattr(module, name)
    setattr(module, name, lambda *_, **__: None)
    try:
        yield
    finally:
        setattr(module, name, kept)


def numbers_of_python():
    """The plant of the VDT delivery passes on numbers of numpy, which `sum` adds without the compensation it has for Python's own."""
    from engine.dynamics.vdt import runtime
    VdtRuntime = runtime.VdtRuntime
    measured = vars(VdtRuntime).get('feedback')
    if measured and not hasattr(measured, 'plain'):
        plain = runpy.run_path(str(Path(__file__).with_name('vdt_controller_flights.py')))['plain']

        def feedback(self):
            return {key: plain(value) for key, value in measured(self).items()}

        feedback.plain = True
        VdtRuntime.feedback = feedback
        height = getattr(runtime, 'disk_height', None)  # in C++ now
        if height:
            runtime.disk_height = lambda *given: float(height(*given))


def fly(case):
    from models.vdt_kp2 import PACKAGE
    from solutions.aam.aircraft_analysis.vehicle_twin import flight_profile, flights
    from solutions.aam.aircraft_analysis.vehicle_twin.wind_field import check_wind
    other = flights_case()
    valued, log = other.valued, other.Log()
    flights.VdtProfileFlight = flight_profile.VdtProfileFlight  # mutate.py exchanges the module only
    site = site_of(case['place'])
    model = next(item for item in catalog()['models'] if item['id'] == case['name'])
    plan = checked(case['name'], case['plan'])
    if case['powertrain'] == 'vdt_dynamic':
        numbers_of_python()
    flight = flights.make_flight(site, model, PACKAGE, wind=check_wind(case['wind']) if case['wind'] else check_wind(), plan=plan, controller=case['controller'],
                                 powertrain=case['powertrain'], mode=case['mode'], logger=log, receipt=None)
    runtime = flight.runtime
    offered = flight.instruments()
    seen, story, last = hashlib.sha256(), [offered['scenario'], offered['plan'], offered['obstacles'], ask(flight)], [flight.snapshot()]

    def step(seconds):
        last[0] = flight.step(seconds)
        seen.update(repr(valued(last[0])).encode())

    for name, *rest in case['orders']:
        try:
            if name in ('step', 'step_free'):
                if name == 'step_free':
                    flight.phase = 'flying'
                for _ in range(rest[0]):
                    step(rest[1])
                story.append(other.brief(last[0]))
            elif name == 'until_over':
                stage = None
                for i in range(rest[0]):
                    step(rest[1])
                    now = last[0]['mission']['test_phase']
                    if i % 400 == 0 or now != stage:
                        story.append(other.brief(last[0]))
                    stage = now
                    if now in ('complete', 'failed', 'manual'):
                        break
            elif name == 'takeoff':
                flight.action('takeoff')
            elif name == 'soc':
                runtime.battery.soc = rest[0]
            elif name == 'place':
                other.place(runtime, **rest[0], home=(site['origin']['latitude'], site['origin']['longitude']))
            elif name == 'continue_at':
                stage, leg = rest
                other.continue_at(flight, runtime, stage, len(flight.scenario['waypoints']) - 1 if leg == 'last' else leg)
                if stage in ('land', 'arrive_wait'):
                    flight.phase = 'landing'
            elif name == 'ask':
                story.append(ask(flight))
            elif name == 'questions':
                story.extend(question(flight, *each) for each in rest[0])
            else:
                story.append(getattr(flight, name)(*rest))
        except (ValueError, KeyError, RuntimeError) as error:
            story.append((name, type(error).__name__, str(error)))
        story.append((flight.phase, flight.test_phase, flight.armed_test, runtime.controller.wind_tilt_deg, runtime.controller.route_speed_limit_mps))
    flight.close(None, status='completed')
    events = log.events
    return other.undated((valued(story), seen.hexdigest(), last[0], hashlib.sha256(repr(events).encode()).hexdigest(),
                          [event for event in events if event[0] != 'flight_sample'][:60]))
