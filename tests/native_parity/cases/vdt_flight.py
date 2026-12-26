"""mission/vdt_flight.py and mission/vdt_seoul_route.py: whole flights of both KP-2 on JSBSim, by hand and through their procedures.

Every state for the screen and every event of the log counts, with its members in their order: a hash over all of them and a few to read.
A route takes about four minutes of flight, so ask for few: --count 60.
"""
import hashlib
import math
import os
from pathlib import Path
import random
import runpy

COMMAS = True

PLAIN = runpy.run_path(str(Path(__file__).resolve().parent / 'vdt_controller_flights.py'))['plain']
COMPARE_INPUTS = False
os.environ['JSBSIM_DEBUG'] = '0'  # no banner for each flight
NAMES = ('kp2a_v04', 'kp2c_v21')
HOME = 37.5473334, 127.1193925, 9.5
TRANSITIONS = {'forward': ('auto', 'nacelle', 'pitch', 'attitude', 'climb', 'path', 'staged'),
               'reverse': ('auto', 'nacelle', 'pitch', 'attitude', 'climb', 'path', 'staged', 'short_stop')}
STAGES = ('depart_wait', 'climb', 'depart_hover', 'conversion', 'route_cruise', 'recover', 'pad_approach', 'arrival_hover', 'land', 'arrive_wait')
KINDS = ('steady', 'gust', 'veer', 'turbulence')


# ---- what is flown -------------------------------------------------------------------------------------------------------

def speed_of(name):
    return 59. if name == 'kp2a_v04' else 22.


def wind(rng, name, kinds=KINDS, strength=None):
    """As the vehicle flights give it; None for calm air."""
    kind = rng.choice(kinds)
    top = {'kp2a_v04': 15., 'kp2c_v21': 9.5}[name]
    given = {'speed_mps': round(top*(rng.uniform(0, 1) if strength is None else strength), 2), 'from_deg': rng.choice([rng.randrange(360), rng.uniform(0, 360)]),
             'kind': kind}
    if kind == 'turbulence':
        given.update(intensity=rng.choice(['light', 'moderate']), seed=rng.randrange(99))
    return given


def route(rng, name, legs=None):
    """A short one: straight legs from the pad, or the turns of a course."""
    speed, height = speed_of(name), rng.choice([72, 60., rng.uniform(32, 90)])
    if legs is None and rng.random() < .3:
        reach, angle = rng.uniform(65, 80)*speed, rng.uniform(-math.pi, math.pi)
        pad = {'id': 'pad', 'label': '패드', 'label_en': 'Pad', 'north_m': reach*math.cos(angle), 'east_m': reach*math.sin(angle), 'altitude_m': 0}
        return 'turns', pad, height, rng.choice([90, 60., 135]), rng.choice([1, -1])
    heading, north, east, points = rng.uniform(-math.pi, math.pi), 0., 0., []
    for i in range(legs or rng.choice([1, 2, 2, 3])):
        length = (rng.uniform(42, 60) if i == 0 else rng.uniform(16, 34))*speed
        north, east = north + length*math.cos(heading), east + length*math.sin(heading)
        points.append({'id': f'W{i}', 'label': '점', 'label_en': 'Point', 'north_m': round(north, rng.choice([0, 3])), 'east_m': round(east, 3),
                       'altitude_m': height})
        heading += rng.uniform(-1, 1)
    return 'legs', points


def flown_route(rng, name, given, ways=None, preset=None):
    ways = ways or {side: rng.choice(modes) for side, modes in TRANSITIONS.items() if rng.random() < .5}
    before = [('action', 'transition_mode', {'direction': side, 'mode': mode}) for side, mode in ways.items()]
    if preset:
        before.append(('action', 'preset', preset))
    dt = rng.choice([.04, .1, .2])
    return dict(kind='flight', name=name, scenario='seoul_route', route=route(rng, name), wind=given, resolver=rng.random() < .8, mode=rng.choice(['normal', 'sport']),
                orders=[*before, ('action', 'takeoff', None), ('until_over', round(420/dt), dt), ('step', 3, dt)])


def direction(rng):
    return rng.choice([0, 1, -1, 1., rng.uniform(-1, 1), rng.uniform(-1, 1)])


WINDS = ({'speed_mps': 6, 'from_deg': 90}, {'speed_mps': 0, 'from_deg': 225}, {'from_deg': 300., 'speed_mps': 3.5},
         {'speed_mps': 4., 'from_deg': 10, 'profile': 'gust'}, {'profile': 'veer', 'speed_mps': 5., 'from_deg': 700}, {'speed_mps': 3, 'from_deg': True},
         {'speed_mps': 4., 'from_deg': -10.5, 'profile': 'storm'}, None, {}, {'speed_mps': 3, 'from_deg': 3, 'more': 1}, {'speed_mps': 3}, [3, 4],
         {'speed_mps': 30, 'from_deg': 3}, {'speed_mps': 3.2, 'from_deg': 40, 'kind': 'turbulence', 'intensity': 'light', 'seed': 4})
TUNES = ({'angle': {'roll': 2.4}}, {}, {'angle': {'roll': -4}}, None, {'nothing': 3})


def one_action(rng):
    name = rng.choice(['mode', 'cruise', 'cruise', 'cruise', 'tilt', 'tilt', 'preset', 'preset', 'transition_mode', 'transition_mode', 'wind', 'wind', 'watch',
                       'tune', 'land', 'cancel_assist', 'return', 'takeoff', 'pause', 'playback_speed', 'loop'])
    side = rng.choice(list(TRANSITIONS))
    return 'action', name, rng.choice({
        'mode': ('cinema', 'normal', 'sport', 'warp'), 'cruise': (True, True, False), 'tilt': (0, 90, 90., 0., 30, rng.uniform(0, 90), None, None, 91, -.1, 'up'),
        'preset': ('standard', None, 0, 1, 'none', 3), 'wind': WINDS, 'tune': TUNES, 'pause': (True, False, False), 'playback_speed': (1, 2, 3),
        'transition_mode': (*({'direction': side, 'mode': mode} for mode in TRANSITIONS[side]), {'direction': 'up', 'mode': 'auto'}, {'direction': side}, None),
        'watch': (['aero/alpha-deg', 'gear/wow', 'aero/alpha-deg'], [], ['none'], 'gear/wow', None, [3], ['gear/wow']*33)}.get(name, (None,)))


def by_hand(rng, name, scenario='free'):
    speed, dt = speed_of(name), rng.choice([.04, .1])
    plan = [('action', 'takeoff', None), ('step', round(rng.uniform(6, 20)/dt), dt)]
    if rng.random() < .3:
        plan.insert(0, one_action(rng))
    for _ in range(rng.randint(4, 11)):
        kind = rng.random()
        if kind < .45:
            plan += [('set_input', {axis: direction(rng) for axis in ('forward', 'right', 'climb', 'yaw') if rng.random() < .5}), ('step', round(rng.uniform(1, 9)/dt), dt)]
        elif kind < .55:
            plan += [('set_input', {}), ('step', round(rng.uniform(2, 6)/dt), dt)]
        elif kind < .62:
            plan += [('action', 'cruise', True), ('step', round((16 if speed < 30 else 30)/dt), dt), one_action(rng)]
        elif kind < .92:
            plan += [one_action(rng), ('step', rng.randint(0, 40), dt)]
        elif kind < .96:
            plan += [('snapshot',), ('can_change_wind',), ('braking_mps2',), ('cruise_mps',), ('clear_input',)]
        else:
            plan.append(('set', 'battery_pct', rng.choice([4.2, 8.3, 40.])))
    plan += [('set_input', {}), ('action', rng.choice(['land', 'return', 'cruise']), False), ('step', round(rng.uniform(2, 20)/dt), dt)]
    if rng.random() < .5:  # the sticks take over again, once they were centred
        plan += [('set_input', {'forward': .4}), ('step', 5, dt), ('set_input', {}), ('step', 2, dt), ('set_input', {'yaw': .5}), ('step', 20, dt)]
    return dict(kind='flight', name=name, scenario=scenario, route=None, wind=wind(rng, name, strength=rng.choice([0., .3, .6, 1.])) if rng.random() < .7 else None,
                resolver=rng.random() < .5, mode=rng.choice(['normal', 'sport', 'cinema']), orders=plan, extra=rng.random() < .3,
                buildings=[wall(rng) for _ in range(rng.choice([0, 0, 0, 2]))], ceiling_m=rng.choice([None, None, 40, 150.]))


def wall(rng):
    north, east = rng.uniform(-150, 150), rng.uniform(-150, 150)
    return {'height_m': rng.uniform(10, 60), 'footprint': [[north, east], [north + 30, east], [north + 30, east + 40], [north, east + 40]]}


def scripted(rng, name, scenario):
    dt = rng.choice([.04, .1, .2])
    return dict(kind='flight', name=name, scenario=scenario, route=None, wind=wind(rng, name, strength=rng.choice([0., .4, .7])), resolver=rng.random() < .5,
                mode='normal', orders=[('action', 'takeoff', None), ('until_over', round(200/dt), dt), ('action', 'takeoff', None), ('step', 4, dt)])


def moved(rng, name):
    """At some place of a procedure, from a hover near the pad it goes to: what does not depend on how the flight got there."""
    course = route(rng, name, 1)
    goal, stage = course[1][-1], rng.choice(STAGES[3:] if rng.random() < .8 else STAGES)
    near = rng.choice([.3, .9, 3., 30., 200.])
    place = dict(north_m=goal['north_m'] + rng.uniform(-near, near), east_m=goal['east_m'] + rng.uniform(-near, near),
                 height_m=rng.choice([.2, 1.5, 6., 12., 25., rng.uniform(1, 60)]), roll_deg=rng.choice([0., 0., 0., 8., 100.]))
    if stage in STAGES[:3] or rng.random() < .1:
        place.update(north_m=rng.uniform(-9, 9), east_m=rng.uniform(-9, 9))
    kind = rng.choice(['steady', 'gust', 'veer', 'veer', 'veer', 'turbulence', 'turbulence', 'turbulence'])
    dt = rng.choice([.04, .04, .2])
    plan = [('step_free', 3, dt), ('place', place), ('continue_at', stage, 0), ('step', round(rng.uniform(4, 45)/dt), dt)]
    if rng.random() < .5:
        plan.insert(0, ('action', 'transition_mode', {'direction': 'reverse', 'mode': rng.choice(TRANSITIONS['reverse'])}))
    for _ in range(rng.choice([0, 0, 1])):
        plan += [rng.choice([one_action(rng), ('set', 'battery_pct', 3.), ('soc', 0.), ('action', 'cancel_assist', None)]), ('step', 40, dt)]
    return dict(kind='flight', name=name, scenario='seoul_route', route=course, wind=wind(rng, name, (kind,), rng.choice([.45, .7, .9, 1.])), resolver=True,
                mode='normal', orders=plan, start_wind_only=True, buildings=[wall(rng)] if rng.random() < .05 else [])


def sinking(rng, name, height_m, roll_deg):
    """Over the pad in a wind that veers, with a transition of the pilot's choice: a little below the hover it holds, or rolled over."""
    case = moved(rng, name)
    goal = case['route'][1][-1]
    place = dict(north_m=goal['north_m'] + .1, east_m=goal['east_m'], height_m=height_m, roll_deg=roll_deg)
    orders = [('action', 'transition_mode', {'direction': 'reverse', 'mode': 'staged'}), ('step_free', 3, .04), ('place', place),
              ('continue_at', 'arrival_hover', 0), ('step', 500, .04)]
    return dict(case, wind=wind(rng, name, ('veer',), .8), buildings=[], orders=orders)


def cases(rng, count):
    # The first are kept as recorded answers: the short ones before the whole routes.
    yield dict(kind='opened')
    for name in NAMES:
        for height_m, roll_deg in ((10.6, 0.), (10.2, 0.), (14., 12.), (30., 25.)):
            yield sinking(rng, name, height_m, roll_deg)
        for scenario in ('conversion', 'step'):
            yield scripted(rng, name, scenario)
    for given in (('turbulence', .75), ('veer', .8), ('steady', .7), None):
        for name in NAMES:
            yield flown_route(rng, name, given and wind(rng, name, given[:1], given[1]), {})
    ways = [(name, side, mode) for name in NAMES for side, modes in TRANSITIONS.items() for mode in modes[1:]]
    rng.shuffle(ways)
    while True:
        name, kind = rng.choice(NAMES), rng.random()
        if kind < .16:
            if ways:
                name, side, mode = ways.pop()
                yield flown_route(rng, name, wind(rng, name), {side: mode}, rng.choice([None, None, 0]))
            else:
                yield flown_route(rng, name, wind(rng, name), None, rng.choice([None, None, 0]))
        elif kind < .46:
            yield by_hand(rng, name)
        elif kind < .5:  # the same flight on the plant of the VDT delivery
            yield dict(by_hand(rng, name) if rng.random() < .7 else scripted(rng, name, rng.choice(['conversion', 'step'])), plant='vdt')
        elif kind < .58:
            yield scripted(rng, name, rng.choice(['conversion', 'step']))
        elif kind < .62:
            yield by_hand(rng, name, rng.choice(['conversion', 'step']))
        else:
            yield moved(rng, name)


# ---- how it is flown -----------------------------------------------------------------------------------------------------

# The magnetic field of JSBSim is that of today, so a recorded answer goes without the magnetometer. compare.py looks at it.
DATED = ('magnetometer',) if os.environ.get('PARITY_REAL') == 'off' else ()


def undated(value):
    if hasattr(value, 'item'):  # the plant of the delivery in Python has numbers of numpy
        return value.item()
    if isinstance(value, dict):
        return {name: undated(item) for name, item in value.items() if name not in DATED}
    return type(value)(map(undated, value)) if type(value) in (list, tuple) else value


def valued(value):
    """2 and 2.0 are the same number: the gains of a preset are whole numbers in the files of the package."""
    if isinstance(value, dict):
        return {name: valued(item) for name, item in value.items() if name not in DATED}
    if isinstance(value, (list, tuple)):
        return type(value)(map(valued, value))
    if hasattr(value, 'item'):
        value = value.item()
    return float(value) if type(value) is int else value


class Log:
    def __init__(self):
        self.events = []

    def log(self, event, message, *, level='info', component=None, data=None):
        self.events.append((event, message, level, component, repr(valued(data))))

    def finish(self, status, error=None):
        self.events.append(('finish', status, error))


def flight_class():
    from solutions.aam.flight_simulation.mission import vdt_flight
    return vdt_flight.VdtFlight


def model_of(name):
    from models.vdt_kp2 import PROFILES, definition
    profile, m = PROFILES[name], definition(name)
    return dict(id=name, mass_kg=m.mass, span_m=m.span, rotor_span_m=m.span, handling=profile['handling'], cruise_supported=True, heading_deg=250.,
                speed_mps=profile['cruise_mps'], climb_mps=profile['climb_mps'], descent_mps=profile['descent_mps'], yaw_rate_deg_s=profile['yaw_rate_deg_s'],
                takeoff_height_m=25. if name == 'kp2a_v04' else 12., collision_radius_m=m.span/2)


def scenario_of(case):
    from solutions.aam.flight_simulation.mission.vdt_turn_course import turn_waypoints
    if not case['route']:
        return dict(id=case['scenario'], waypoints=[])
    kind, *rest = case['route']
    if kind == 'legs':
        return dict(id='seoul_route', waypoints=rest[0])
    item = dict(id='seoul_turn', procedure='seoul_route', waypoints=[])
    pad, height, sweep, side = rest
    return dict(item, aircraft_routes={case['name']: dict(item, waypoints=turn_waypoints(pad, height, speed_of(case['name']), sweep, side))})


def open_flight(case, log):
    from communication.python.vdt_control import VdtSimpleFlight
    from engine.runtime.vdt_kp2 import Kp2Runtime
    from solutions.aam.aircraft_analysis.vehicle_twin.flights import _resolve_live_wind, flight_wind, wind_inputs
    from solutions.aam.flight_simulation.mission.vdt_flight import vdt_start_heading
    model, scenario = model_of(case['name']), scenario_of(case)
    base, profile, field, given = (0., 0., 0.), 'steady', None, None
    if case['wind']:
        given = flight_wind(case['wind'])
        base, profile, field = wind_inputs(given)
    from engine.dynamics.vdt.runtime import VdtRuntime
    runtime = {'jsbsim': Kp2Runtime, 'vdt': VdtRuntime}[case.get('plant', 'jsbsim')](
        case['name'], VdtSimpleFlight, heading_deg=vdt_start_heading(model, scenario, base), home=HOME, wind_ned_mps=base, wind_profile=profile, wind_field=field)
    if case.get('plant') == 'vdt':  # `sum` adds the numbers of numpy without compensation
        measured = runtime.feedback
        runtime.feedback = lambda: {key: PLAIN(value) for key, value in measured().items()}
    site = dict(id='made_up', range_m=25000, pad_radius_m=6, origin=dict(latitude=HOME[0], longitude=HOME[1], orthometric_height_m=HOME[2]),
                buildings=case.get('buildings', []))
    if case.get('ceiling_m'):
        site['ceiling_m'] = case['ceiling_m']
    options = dict(wind_resolver=_resolve_live_wind, initial_wind=given) if case['resolver'] else {}
    flight = flight_class()(runtime, site, model, scenario, mode=case['mode'], logger=log, setup_receipt={'a': 1}, **options)
    if case.get('extra'):
        own = dict(list(runtime.model.profile['tuning_presets'].values())[0], name='own')
        flight.extra_presets = {'own': own}
    return flight, runtime


def continue_at(flight, runtime, stage, leg):
    if hasattr(flight, '_continue_at'):
        return flight._continue_at(stage, leg)
    flight.armed_test, flight.mission_index = True, leg
    flight.route_velocity, flight.route_turn = (0., 0., 0.), (0., 0.)
    flight.arrival_transition = flight.transition.selected['reverse']  # planned when the recovery began
    flight._stage(stage, runtime.tick*runtime.dt)


def place(runtime, north_m, east_m, height_m, roll_deg, home=HOME, sink_mps=0., forward_mps=0., turned_deg=0.):
    fdm = runtime.fdm
    curve = 1 - .00669438*math.sin(math.radians(home[0]))**2
    fdm['ic/lat-geod-deg'] = home[0] + north_m/(111319.49*(1 - .00669438)/curve**1.5)
    fdm['ic/long-gc-deg'] = home[1] + east_m/(111319.49*math.cos(math.radians(home[0]))/curve**.5)
    fdm['ic/h-agl-ft'] = (height_m + 1.5)/.3048
    fdm['ic/phi-deg'], fdm['ic/theta-deg'], fdm['ic/psi-true-deg'] = roll_deg, 0., (math.degrees(runtime.controller.heading) + turned_deg) % 360
    for axis, speed_mps in (('u', forward_mps), ('v', 0.), ('w', 0.)):
        fdm[f'ic/{axis}-fps'] = speed_mps/.3048
    if sink_mps:
        fdm['ic/vd-fps'] = sink_mps/.3048
    fdm.run_ic()


def brief(state):
    control = state['vdt']['control']
    return [state[key] for key in ('time_s', 'north_m', 'east_m', 'altitude_m', 'heading_deg', 'phase', 'obstacle', 'battery_pct', 'wind_target', 'mission')] + [
        control['heading_ref_deg'], control['tilt_ref_deg']]


def run(case):
    if case['kind'] == 'opened':
        return opened()
    log = Log()
    flight, runtime = open_flight(case, log)
    seen, story, last = hashlib.sha256(), [], [flight.snapshot()]
    presets = [*runtime.model.profile['tuning_presets'], 'own']

    def step(seconds):
        last[0] = flight.step(seconds)
        seen.update(repr(valued(last[0])).encode())

    for name, *rest in case['orders']:
        try:
            if name == 'step' or name == 'step_free':
                if name == 'step_free':
                    flight.phase = 'flying'
                for _ in range(rest[0]):
                    step(rest[1])
                story.append(brief(last[0]))
            elif name == 'until_over':
                for i in range(rest[0]):
                    step(rest[1])
                    if i % 200 == 0:
                        story.append(brief(last[0]))
                    if last[0]['mission']['test_phase'] in ('complete', 'failed'):
                        break
                story.append(brief(last[0]))
            elif name == 'snapshot':
                story.append(flight.snapshot())
            elif name == 'set':
                setattr(flight, *rest)
            elif name == 'soc':
                runtime.battery.soc = rest[0]
            elif name == 'place':
                place(runtime, **rest[0])
            elif name == 'continue_at':
                continue_at(flight, runtime, *rest)
                if rest[0] in ('land', 'arrive_wait'):
                    flight.phase = 'landing'
            else:
                if rest[:1] == ['preset'] and isinstance(rest[1], int) and rest[1] < len(presets):
                    rest = 'preset', presets[rest[1]]
                story.append(getattr(flight, name)(*rest))
        except (ValueError, KeyError, RuntimeError) as error:
            story.append((name, type(error).__name__, str(error)))
        except OverflowError:  # an aircraft that fell through the ground: Python cannot square its speed, the C++ says what is wrong in the same step
            story.append((name, 'RuntimeError', 'KP2 상태가 유한 범위를 벗어났습니다.'))
        story.append((flight.phase, flight.mode, flight.battery_pct, flight.playback_speed, flight.test_phase, flight.armed_test, runtime.raw_keys))
    flight.close(None, status='completed')
    events = log.events
    return undated((story, seen.hexdigest(), last[0], hashlib.sha256(repr(events).encode()).hexdigest(),
            [event for event in events if event[0] != 'flight_sample'][:60]))


def opened():
    """What the panels of a flight offer, and the wind it shows when none was given."""
    answers = []
    for name in NAMES:
        case = dict(kind='flight', name=name, scenario='free', route=None, wind={'speed_mps': 3., 'from_deg': 200, 'kind': 'gust'}, resolver=False, mode='normal')
        flight, _ = open_flight(case, None)
        offered = flight.instruments()
        answers.append([offered, sorted(flight.tuning_presets()), flight.wind_target, flight.dynamics.reference(), flight.metrics, flight.failure_reason,
                        flight.scenario, flight.transition.snapshot()])
        flight.close('비행 오류')
    return answers
