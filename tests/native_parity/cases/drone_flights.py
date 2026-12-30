"""The flights of the drone page, opened the way the page opens them (platform/server/web_dashboard/domains/drone.py) and flown with the
flight models of the program: every state for the screen and every line that the run writes into its log.

The states are compared as a hash over all of them and a few of them to read; so is the log, without its times of day.

Since 30 December 2026 the stick of the Joby S4, the AMVLab and the air taxi is followed within .18 s and no longer within .45 s
(docs/adr/20261230_hand_flight_clock.md): their three flights were recorded anew for that, the other eight are as they were."""
import hashlib
import importlib.util
import json
import math
from pathlib import Path
import re
import runpy
import shutil
import tempfile

COMMAS = True

# VoloCity: the reference adds plainly like the C++, where the program calls BLAS (plain_loops.py).
runpy.run_path(str(Path(__file__).resolve().parents[1] / 'plain_loops.py'))['install'](
    'engine.dynamics.multirotor.airframe', 'engine.dynamics.multirotor.plant', 'engine.dynamics.multirotor.runtime',
    'engine.simulation.control.simple_flight.multirotor_controller', 'engine.simulation.control.simple_flight.wls_allocation')
COMPARE_INPUTS = False
ROTOR = 'compact', 'camera', 'utility', 'hex_pro', 'vtol_pusher', 'kp2_mini'
RUNWAY = 'kp2_mini', 'high_wing', 'powered_glider'
PRACTICE = 'volocity', 'kp2a', 'joby_s4', 'amvlab_evtol', 'projectairsim_airtaxi'
PLACES = (None, None, 'gwangnaru_rotor', 'yeouido_hangang', 'banpo_hangang', 'nodeul_island', 'jamsil_hangang', 'olympic_park',
          'namsan_baekbeom', 'gwanghwamun_square', 'seoul_plaza', 'ddp', 'haneul_park')
WINDS = (False, True, {'speed_mps': 6, 'from_deg': 90}, {'speed_mps': 9.5, 'from_deg': 200.}, {'speed_mps': 0, 'from_deg': 12},
         {'speed_mps': 3, 'from_deg': -20, 'profile': 'gust'})
CAMPUS = ('campus_arts', 'campus_library', 'campus_library_corner', 'campus_lakeside', 'campus_street_users', 'campus_landing',
          'campus_landing_route')


def beside(name):
    """Another cases file of this folder."""
    spec = importlib.util.spec_from_file_location(f'parity_{name}', Path(__file__).with_name(f'{name}.py'))
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


flights, runway = beside('mission_flight'), beside('conventional_flight')


# ------------------------------------------------------------------ requests and what the pilot does

def rotor_case(rng, model=None):
    model = model or rng.choice(ROTOR)
    scenario = rng.choice(['free', 'free', 'free', 'course', 'photo', 'precision'])
    request = {'type': 'start', 'family': 'multirotor', 'model': model, 'scenario': scenario, 'mode': rng.choice(['normal', 'sport', 'cinema']),
               'wind': rng.choice(WINDS)}
    place = rng.choice(PLACES)
    if place:
        request['site'] = place
    dt, aim = .04, None
    plan = [('action', 'takeoff', None), ('step', rng.randint(60, 140), dt)]
    if scenario in ('course', 'photo'):
        plan += [('to_the_point', index, 140) for index in range(rng.randint(1, 4) if scenario == 'course' else 1)]
        plan += [('aim',), ('step', 2, dt), ('action', 'photo', None), ('step', 3, dt)]
    elif scenario == 'precision':
        plan += [('set_input', {'forward': 1, 'climb': .3}), ('step', rng.randint(60, 160), dt)]
    for _ in range(rng.randint(1, 5)):
        kind = rng.random()
        if kind < .6:
            plan += [('set_input', flights.sticks(rng)), ('step', rng.randint(10, 140), dt)]
        elif kind < .9:
            plan += [flights.one_action(rng), ('step', rng.randint(1, 40), dt)]
        else:
            plan += [('set', 'battery_pct', rng.choice([4.05, 8.1, 60.])), ('step', rng.randint(1, 60), dt)]
    if model in ('vtol_pusher', 'kp2_mini') and rng.random() < .8:
        plan += [('set_input', {'climb': 1}), ('step', 60, dt), ('action', 'cruise', True), ('set_input', {'forward': 1, 'right': rng.choice([0, .4, -1])}),
                 ('step', rng.randint(80, 260), dt), rng.choice([('action', 'cruise', False), ('step', 1, dt)])]
    if rng.random() < .75:
        plan += [('set_input', {}), ('action', rng.choice(['return', 'return', 'land']), None), ('step', rng.randint(100, 900), dt)]
    return dict(request=request, orders=plan)


def runway_case(rng):
    request = {'type': 'start', 'family': 'conventional', 'model': rng.choice(RUNWAY), 'scenario': rng.choice(['departure', 'departure', 'free']),
               'mode': 'normal', 'wind': rng.choice(WINDS)}
    return dict(request=request, orders=(runway.assisted if rng.random() < .7 else runway.by_hand)(rng))


def on_its_rotors(model, action):
    """All air taxis but the VoloCity take off for the wing with this since 26 December 2026. The old program refused it."""
    return ('step', 1, .04) if action[:2] == ('action', 'cruise') and model != 'volocity' else action


def practice_case(rng, model=None):
    model = model or rng.choice(PRACTICE)
    request = {'type': 'start', 'family': 'multirotor', 'model': model, 'scenario': 'free', 'mode': rng.choice(['normal', 'sport']),
               'wind': rng.choice(WINDS[:-1]) if model != 'volocity' else rng.choice(WINDS)}
    plan = [('action', 'takeoff', None), ('step', 80, .04), ('set_input', {'forward': rng.choice([.5, 1]), 'yaw': rng.choice([0, .3])}),
            ('step', rng.randint(20, 90), .04), ('action', 'wind', rng.choice(flights.WINDS)), on_its_rotors(model, flights.one_action(rng)),
            ('step', 25, .04),
            ('set_input', {}), ('action', rng.choice(['return', 'land']), None), ('step', rng.randint(10, 60), .04)]
    return dict(request=request, orders=plan)


def street_case(rng):
    """Down a road near the field: over a wide pass that stands in the class itself, and by hand over the empty field."""
    request = {'type': 'start', 'family': 'multirotor', 'model': 'camera', 'scenario': 'free', 'mode': 'normal', 'wind': rng.choice(WINDS[:4]),
               'urban_trial': rng.choice(['street_pass', 'street_pass', 'manual'])}
    plan = [('action', 'takeoff', None), ('step', rng.randint(100, 900), .04), ('set_input', flights.sticks(rng)), ('step', 40, .04),
            ('action', 'return', None), ('step', rng.randint(10, 300), .04)]
    return dict(request=request, orders=plan)


def campus_case(rng):
    """The courses over the campus stay Python; their aircraft is the one of the extension."""
    trial = rng.choice(CAMPUS)
    request = {'type': 'start', 'family': 'multirotor', 'model': 'camera', 'scenario': 'free', 'mode': 'normal', 'wind': rng.choice(WINDS[:4]),
               'urban_trial': trial, 'observation_level': rng.choice(['standard', 'low'])}
    if trial == 'campus_lakeside' and rng.random() < .5:
        request['pilot'] = 'manual'
    return dict(request=request, orders=[('action', 'takeoff', None), ('step', rng.randint(60, 200), .04), ('set_input', flights.sticks(rng)),
                                         ('step', 20, .04)])


def refused(rng):
    good = {'type': 'start', 'family': 'multirotor', 'model': 'camera', 'scenario': 'free', 'mode': 'normal', 'wind': False}
    changes = ({'family': 'balloon'}, {'model': 'x'}, {'scenario': 'departure'}, {'mode': 'warp'}, {'mode': None}, {'site': 3}, {'site': 'atlantis'},
               {'wind': 'gale'}, {'wind': {'speed_mps': 16, 'from_deg': 0}}, {'wind': {'speed_mps': True}}, {'urban_trial': 'moon'},
               {'model': 'kp2a', 'urban_trial': 'manual'}, {'model': 'volocity', 'wind': {'speed_mps': 3, 'profile': 'storm'}},
               {'family': 'conventional', 'site': 'vertiport_x'}, {'family': 'conventional', 'urban_trial': 'campus_landing'},
               {'family': 'conventional', 'mode': 'sport', 'model': 'high_wing'}, {'site': 'vertiport_none'})
    return dict(request={**good, **rng.choice(changes)}, orders=[('step', 1, .04)])


def cases(rng, count):
    for model in ROTOR:
        yield rotor_case(rng, model)
    for model in PRACTICE:
        yield practice_case(rng, model)
    while True:
        kind = rng.random()
        yield (rotor_case(rng) if kind < .6 else runway_case(rng) if kind < .77 else street_case(rng) if kind < .84 else
               practice_case(rng) if kind < .87 else campus_case(rng) if kind < .9 else refused(rng))


# ------------------------------------------------------------------ opening and flying them

_opened = {}


def opener():
    """The function that opens a flight, taken where it is handed to the page."""
    if not _opened:
        from server.web_dashboard.domains import drone
        from solutions.aam.flight_simulation.mission import aam_practice
        # By hand an air taxi climbs faster since 26 December (docs/adr/20261226_aam_room.md). Here it climbs as it did, so that
        # everything else is compared.
        aam_practice.CLIMB_MPS = .8
        workspace = Path(tempfile.mkdtemp(prefix='parity_flights_'))
        route = drone.create_drone_router
        drone.create_drone_router = lambda catalog, open_flight, *_, **__: (catalog, open_flight)
        try:
            catalog, open_flight = drone.drone_router(Path.cwd(), workspace, flights_only=True, elevation_msl=flights.land)
        finally:
            drone.create_drone_router = route
        _opened.update(open=open_flight, workspace=workspace)
        import atexit
        atexit.register(shutil.rmtree, workspace, ignore_errors=True)
    return _opened


def steer(flight, state, target):
    dn, de, dz = (target[key] - state[key] for key in ('north_m', 'east_m', 'altitude_m'))
    far, heading = max(1., math.hypot(dn, de)/14), math.radians(state['heading_deg'])
    flight.set_input({'forward': (dn*math.cos(heading) + de*math.sin(heading))/14/far, 'right': (de*math.cos(heading) - dn*math.sin(heading))/14/far,
                      'climb': max(-1, min(1, dz/5))})


# An air taxi reports these since 2026-12-30 only (they are compared in the vdt_flight case). The drones always have: theirs stay in.
LATER = ('surface_deg', 'control_surface_deg')


def fly(flight, plan, model):
    def told(state):
        return {name: value for name, value in state.items() if name not in LATER} if model in PRACTICE else state

    seen, story, state, asked = hashlib.sha256(), [], flight.snapshot(), flight.scenario
    seen.update(repr(told(state)).encode())
    for name, *rest in plan:
        try:
            if name == 'step':
                for _ in range(rest[0]):
                    state = flight.step(rest[1])
                    seen.update(repr(told(state)).encode())
            elif name == 'to_the_point':
                point = asked['waypoints'][rest[0] % len(asked['waypoints'])]
                for _ in range(rest[1]):
                    steer(flight, state, point)
                    for _ in range(5):
                        state = flight.step(.04)
                        seen.update(repr(told(state)).encode())
                    if state['phase'] != 'flying' or math.hypot(point['north_m'] - state['north_m'], point['east_m'] - state['east_m']) < 4:
                        break
            elif name == 'aim':
                if 'subject' not in asked:
                    continue
                subject = asked['subject']
                dn, de = subject['north_m'] - state['north_m'], subject['east_m'] - state['east_m']
                for _ in range(80):
                    off = (math.degrees(math.atan2(de, dn)) - state['heading_deg'] + 180) % 360 - 180
                    flight.set_input({'yaw': max(-1, min(1, off/20))})
                    state = flight.step(.04)
                    seen.update(repr(told(state)).encode())
                flight.action('gimbal', math.degrees(math.atan2(subject['height_m'] - state['altitude_m'], math.hypot(dn, de))))
            elif name == 'set':
                setattr(flight, *rest)
            else:
                getattr(flight, name)(*rest)
        except (ValueError, KeyError, TypeError, RuntimeError, AttributeError) as error:
            story.append((name, type(error).__name__, str(error) if not isinstance(error, AttributeError) else ''))
        story.append((name, flights.brief(state)))
    return story, seen.hexdigest(), told(state)


def run(case):
    flight = opener()['open'](case['request'])
    folder = flight.logger.run_dir
    try:
        answer = fly(flight, case['orders'], case['request'].get('model'))
    finally:
        flight.close()
    left_out = r'"timestamp":"[^"]*",' + (r'|,"(control_)?surface_deg":\[[^]]*\]' if case['request'].get('model') in PRACTICE else '')
    lines = [re.sub(left_out, '', line) for line in (folder / 'events.jsonl').read_text(encoding='utf-8').splitlines()]
    manifest = json.loads((folder / 'manifest.json').read_text(encoding='utf-8'))
    shutil.rmtree(folder)
    return (*answer, type(flight).__name__, hashlib.sha256('\n'.join(lines).encode()).hexdigest(), len(lines),
            [line for line in lines if '"event":"flight_sample"' not in line][:40], manifest['status'], manifest['metadata'])
