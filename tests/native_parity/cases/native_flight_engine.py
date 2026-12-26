"""engine/simulation/native_flight_engine.py: a plan as the runner's text, the runner's text back as states on the plan.

No runner program is started: its answer is part of the case. `replay` flies a whole plan with it and also keeps what the program
would have been given.
"""
import copy
import hashlib
import json
import math
import os
from pathlib import Path
import runpy
import subprocess
import sys
import tempfile
from types import SimpleNamespace

PLANS = runpy.run_path(str(Path(__file__).with_name('flight_simulation.py')))
made_plan, bare = PLANS['made_plan'], PLANS['bare']
METRES = 111320.
STATION = {'version': 1, 'temperature_c': 31.5, 'pressure_hpa': 1002.25, 'wind_north_mps': -4.0, 'wind_east_mps': 3.5, 'rain_mm_h': 6,
           'snow_water_mm_h': 0}


def cases(rng, count):
    # record_flights.py keeps whole flights of the real programs
    yield from captured()
    yield from edges()
    while True:
        yield rng.choice((flight, flight, flight, refused, refused, typed, route, headings, settings, output, output, timing, timing, stretch,
                          motors))(rng)


# ------------------------------------------------------------------------------------------ plans and answers

def whole_plan(rng, exact=True, longest_s=6., typed=False):
    plan = made_plan(rng, longest_s)
    plan['request'] = {'from_vertiport': 'VP1', 'battery_start_pct': plan['legs'][0]['battery_start_pct'],
                       'charge_target_pct': rng.choice((100., 95., 80, 0., 0, None))}
    plan['aircraft'] = {'asset_id': rng.choice(('projectairsim_airtaxi', 'joby_s4', None)), 'battery_capacity_kwh': rng.choice((110., 75.5, 2.5)),
                        'charge_power_kw': rng.choice((150., 150., 90., 0.)),
                        'power_kw': {'gate_out': 6., 'takeoff': 420.5, 'climb': 300., 'cruise': 140., 'descent': 180., 'landing': 400.,
                                     'gate_in': 6., 'charge': 0.}}
    if rng.random() < .5:
        plan['alighting'] = {'duration_s': 31.04, 'people': [(1, 2), {'seat': 1}]}
    if rng.random() < .3:
        unusual(rng, plan, typed)
    if not exact:
        plan = bare(plan, rng)
        for name in ('battery_capacity_kwh', 'charge_power_kw', 'power_kw'):
            if rng.random() < .15:
                plan['aircraft'][name] = rng.choice((None, 0, str(plan['aircraft'][name]) if name != 'power_kw' else {'climb': '300.5', 'cruise': 1}))
        if rng.random() < .2:
            plan['aircraft']['power_kw'] = {'climb': 300, 'cruise': 0}
        if rng.random() < .1:  # numbers written as text
            plan['request']['charge_target_pct'], plan['totals']['battery_start_pct'], plan['legs'][-1]['passenger_hold_s'] = '95', '81.5', '7'
    return plan


def unusual(rng, plan, typed):
    """What the program plans rarely or never, but a stored or a hand-made plan may say."""
    legs = plan['legs']
    first, *between, last = flown_legs(plan)
    kind = rng.randrange(10)
    if kind == 0:  # nothing says which way it points before it flies
        for leg in legs[:first]:
            leg['path'] = [leg['path'][0]]*rng.choice((1, 3))
            leg.pop('ground_motion', None)
    elif kind == 1:  # the taxi in begins on the spot, or never leaves it
        for leg in legs[last+1:]:
            leg['path'] = [leg['path'][0]]*rng.choice((1, 2)) + leg['path'][:rng.choice((1, 99))]
            leg.pop('ground_motion', None)
    elif kind == 2:  # long in the air for so short a way
        held = rng.uniform(900, 4000)
        legs[last]['duration_s'] += held
        legs[last]['end_s'] += held
        for leg in legs[last+1:]:
            leg['start_s'] += held
            leg['end_s'] += held
        plan['totals']['duration_s'] += held
    elif kind == 3 and between and not typed:
        legs[rng.choice(between)]['path'] = []
    elif kind == 4:  # another way on the ground before the taxi in
        legs.insert(last+1, dict(copy.deepcopy(legs[0]), start_s=legs[last]['end_s'], end_s=legs[last]['end_s']+legs[0]['duration_s']))
    elif kind == 5:
        legs[0]['stage'] = 'gate_in'
    elif kind == 6:
        plan['request']['charge_target_pct'] = None
        legs[-1]['battery_end_pct'] = 0. if typed else rng.choice((0., None))
    elif kind == 7:
        legs[last]['end_s'] += rng.random()
    elif kind == 8 and between:  # on the wing from the first metre
        del legs[first]
    elif kind == 9:
        for index in between:
            legs[index]['speed_mps'] = rng.choice((.4, .9995, 1.0005, 8.004, 7.99))


def flown_legs(plan):
    return [index for index, leg in enumerate(plan['legs']) if leg['kind'] in ('air', 'vertical')]


def goals(plan):
    """The points the program flies to, in metres from where it starts, and the leg of each."""
    legs, flown = plan['legs'], flown_legs(plan)
    if not flown or not legs[flown[0]]['path']:
        return []
    start = legs[flown[0]]['path'][0]
    east_m = METRES*math.cos(math.radians(start[1]))
    return [((point[1]-start[1])*METRES, (point[0]-start[0])*east_m, start[2]-point[2], index)
            for index in range(flown[0], flown[-1]+1) for point in (legs[index].get('path') or [])[1:]]


def report(rng, t, place, waypoint, grounded, fields=20, digits=4):
    tilt = rng.choice((0., 5., 5.0001, 84.9999, 85., 90., rng.uniform(0, 90)))
    values = [t, *place, *(rng.uniform(-9, 9) for _ in range(3)), rng.choice((rng.uniform(-180, 180), 0., -0.0001)), rng.gauss(0, 4), rng.gauss(0, 6),
              tilt, tilt/90., rng.uniform(0, 60.)]
    text = 'state '+' '.join(f'{value:.{digits}f}' for value in values)+f' {int(grounded)} {waypoint}'
    if fields > 15:
        text += f' {rng.uniform(0, 260):.4f}'
    if fields > 16:
        text += ''.join(f' {rng.gauss(0, 9):.4f}' for _ in range(fields-16))
    return text


def actuators(rng, package='front_tiltrotor_uam', mass=None):
    value = dict(schema_version=1, package_id=package, package_version='0.1.0', airframe='vtol-quad-tiltrotor', physics_time_s=round(rng.uniform(0, 900), 4),
                 rotors={name: dict(thrust_n=round(rng.uniform(0, 6000), 3), speed_radps=rng.uniform(0, 260), tilt_actual_rad=rng.uniform(0, 1.6))
                         for name in ('Prop_FL_actuator', 'Prop_RR_actuator')},
                 tilts={'Prop_FL_tilt_actuator': dict(rotor_id='Prop_FL_actuator', command=rng.choice((0, 1, .25)), actual_rad=0.5)}, surfaces={})
    if mass:
        value['mass_kg'] = mass
    return 'actuators '+json.dumps(value, separators=rng.choice(((',', ':'), (', ', ': '))))


def answer_of(rng, plan, rate, *, weather=False, package='front_tiltrotor_uam', mass=None):
    """Lines as the programs write them: off the deck, round every goal, down again."""
    lines = [f'weather_v1 {rng.uniform(1.05, 1.3):.14g}'] if weather else []
    points, t, place = goals(plan), 0., (0., 0., 0.)
    step = rng.choice((1./rate, 1./rate, .25/rate, 2.4/rate))
    fields, digits, measured = rng.choice((15, 16, 20, 20, 20)), rng.choice((4, 4, 7)), rng.choice((0, 1, 1, 3))
    lines.append(report(rng, 0., place, 0, True, fields, digits))
    for index, (north, east, down, _) in enumerate(points):
        count = rng.randrange(1, 7)
        for part in range(1, count+1):
            share = part/count
            here = tuple(a+(b-a)*share for a, b in zip(place, (north, east, down)))
            if rng.random() < .35:  # still short of the goal it has passed, or drifting past it
                here = tuple(value+rng.gauss(0, 25.) for value in here)
            t += step*rng.choice((1., 1., 1., rng.uniform(.5, 1.5)))
            lines.append(report(rng, t, here, index, False, fields, digits))
            if measured and part % measured == 0:
                lines.append(actuators(rng, package, mass))
        place = (north, east, down)
        if rng.random() < .05:
            lines.append('battery 100.000 92.1000 -4.0')
    lines.append(report(rng, t+step, place, len(points), True, fields, digits))
    if measured:
        lines.append(actuators(rng, package, mass))
    lines.append(f'done {len(points)} {len(points)} {t+step+rng.choice((0., 0., rng.uniform(0, 5))):.4f} 0.004')
    return lines


def spoiled(rng, lines):
    """Something in the answer that a program should not write."""
    if not any(line.startswith('state') for line in lines):
        return lines
    kind = rng.randrange(18)
    at = rng.randrange(len(lines))
    if kind == 0:
        return lines[:-1]
    if kind == 1:
        return [*lines[:-1], rng.choice(('done 1 9 30.0', 'done 0 0 1', 'done 3 2 4.5 .004 more', 'done 3 2', 'done x 2 4.5', 'done 1.0 2 4.5', 'done 1 2 x'))]
    if kind == 2:
        return [*lines, rng.choice(('error', 'error no waypoints given', '  error  two   words ', 'error 무언가'))]
    if kind == 3:
        return [line for line in lines if not line.startswith('state')]
    if kind == 4:
        return [line[:-1] if index == at else line for index, line in enumerate(lines)][:at+1]
    if kind == 5:  # no touchdown
        return [' '.join((*line.split(' ')[:14], '0', *line.split(' ')[15:])) if line.startswith('state') else line for line in lines]
    if kind == 6:
        first = next(index for index, line in enumerate(lines) if line.startswith('state'))
        return [line for index, line in enumerate(lines) if index == first or not line.startswith('state')]
    if kind in (7, 8, 9, 10, 11):
        states = [index for index, line in enumerate(lines) if line.startswith('state')]
        at = rng.choice(states)
        words = lines[at].split(' ')
        words[rng.randrange(1, len(words))] = rng.choice(('x', 'nan', 'inf', '-inf', '1_0', '+3', '-nan(ind)', '1e3', '', '-3', '99', '0.49999', '.5', '1e400'))
        return [*lines[:at], ' '.join(words), *lines[at+1:]]
    if kind == 12:
        return [*lines[:at], 'actuators '+rng.choice(('{', '{"schema_version":2}', 'null', '[1,]', '{"schema_version":1}', '')), *lines[at:]]
    if kind == 13:
        return [*lines[:at], rng.choice(('', '   ', 'actuators', 'state', 'state 1 2', 'hello', '\t')), *lines[at:]]
    if kind == 14:
        return ['  '+line.replace(' ', '   ')+'  ' for line in lines if not line.startswith('actuators')]
    if kind == 15:
        return [line for line in lines if not line.startswith('actuators')]
    if kind == 16:  # as many words as a state has
        return [*lines[:at], rng.choice(('motion'+' 1'*16, 'JSBSim'+' word'*20, 'done 1 1 3.5'+' 1'*14)), *lines[at:]]
    return [*lines[:-1], f'done {rng.randrange(0, 4)} 4 12.5 .004']


# ------------------------------------------------------------------------------------------------- calls

def flight(rng):
    exact = rng.random() < .8
    plan, rate = whole_plan(rng, exact), rng.choice((5., 5., 2., 1., 7.3, 10., 5))
    asked = {'plan': plan, 'rate': rate}
    choice = rng.random()
    if choice < .25:  # the plant of the single KP-2A
        asked['single'] = 2192.76
        plan['aircraft'].update(asset_id='kp2a', flight_model={'model': 'kp2a_tilt'})
    elif choice < .6:
        plan['aircraft']['flight_model'] = {'model': 'quad'}
    else:
        asked['runner'] = True
    weather = rng.random() < .3
    if weather:
        plan['request']['flight_weather'] = dict(STATION, wind_north_mps=round(rng.uniform(-8, 8), 2))
    lines = answer_of(rng, plan, float(rate), weather=weather,
                      **({'package': 'vdt_kp2' if rng.random() < .95 else 'vdt_kp3', 'mass': 2192.76 if rng.random() < .95 else 2192.75} if 'single' in asked
                         else {'package': 'front_tiltrotor_uam' if rng.random() < .95 else 'another_uam'}))
    if rng.random() < .1:
        asked['step_s'] = rng.choice((.002, .01, 1/300))
    if rng.random() < .15 and 'single' not in asked:
        lines = spoiled(rng, lines)
        exact = False
    asked['stdout'] = '\n'.join(lines)+rng.choice(('\n', '\n', ''))
    return 'replay', asked, {'text': exact}


def typed(rng):
    """A flight that a caller in C++ makes of a plan of models/flight_plan.hpp."""
    plan, rate = whole_plan(rng, typed=True), rng.choice((5., 2., 7.3))
    return 'typed', {'plan': plan, 'rate': rate, 'stdout': '\n'.join(answer_of(rng, plan, rate))+'\n'}, {}


def refused(rng):
    """A plan or an answer that a flight cannot be made of."""
    name, asked, _ = flight(rng)
    plan = asked['plan']
    kind = rng.randrange(8)
    if kind < 4:
        asked['stdout'] = '\n'.join(spoiled(rng, asked['stdout'].splitlines()))+'\n'
    elif kind == 4:
        leg = rng.choice(plan['legs'])
        place = rng.choice((leg, leg, plan['aircraft'], plan['request'], plan['totals'], leg.get('ground_motion') or leg, plan))
        field = rng.choice(sorted(place))
        if rng.random() < .6 and field != 'path':
            del place[field]
        else:
            # An empty dict in place of a list answers another error than an empty list, and only in Python.
            place[field] = rng.choice((None, [], [] if isinstance(place[field], list) else {}, 0))
    elif kind == 5:
        asked['fails'] = rng.choice(('late', 'missing'))
    elif kind == 6:
        plan['request']['flight_weather'] = dict(STATION, **rng.choice(({'version': 2}, {'rain_mm_h': 1e9}, {'wind_north_mps': 11.9}, {'more': 1}, {})))
    else:
        asked['rate'] = rng.choice((0, .5, 51, 'x', None, '5', math.nan, [], 50.0, 1))
    return name, asked, {}


def route(rng):
    plan = whole_plan(rng, exact=rng.random() < .5)
    if rng.random() < .2:
        for leg in plan['legs']:
            if rng.random() < .2:
                leg['kind'] = rng.choice(('ground', 'air', 'vertical', None))
            if rng.random() < .1:
                leg['path'] = rng.choice((leg['path'][:rng.randrange(3)], None))
            if rng.random() < .1:
                leg['speed_mps'] = rng.choice((None, 0, '12.5', 3))
    return rng.choice(('waypoints_of', 'waypoints_of', 'air_block')), (plan,), {}


def headings(rng):
    plan = whole_plan(rng, exact=rng.random() < .5)
    for leg in plan['legs']:
        if leg['stage'] in ('gate_in', 'gate_out') and rng.random() < .5:
            motion = rng.choice((None, {}, {'headings_deg': None}, {'headings_deg': []}, {'headings_deg': [math.nan]}, {'headings_deg': [725.5, -30]},
                                 {'headings_deg': [360, 360.]}, {'headings_deg': [10., math.inf]}))
            leg['ground_motion'] = motion
        if rng.random() < .1:
            leg['path'] = leg['path'][:1]*rng.randrange(4)
    if rng.random() < .1:
        plan['legs'] = [leg for leg in plan['legs'] if leg['stage'] != rng.choice(('gate_in', 'landing', 'charge'))]
    if rng.random() < .5:
        return 'arrival_heading_of', (plan,), {}
    return 'departure_heading', (plan['legs'][:rng.randrange(0, 3)],), {}


def settings(rng):
    points = [dict(north_m=rng.uniform(-9000, 9000), east_m=rng.choice((rng.uniform(-9000, 9000), 0, .0005, -.0004)), down_m=rng.choice((-30, -0., 0., -152.4)),
                   speed_mps=rng.choice((2, 2.5, 60.05, .0005)), fixed_wing=rng.choice((True, False, 1, 0)), capture_m=rng.choice((8, 1.5, 150., 2.74321)))
              for _ in range(rng.randrange(0, 6))]
    named = {}
    for name, values in (('step_s', (.004, .0040000001, 1/3, 1, 1e-7, 123456789.)),
                         ('emit_s', (.2, 1/7.3, 1., .02, 1e22)), ('timeout_s', (600., 90, 1234.5678, 1234567.8, 999999.5, 100000., 1e5+.5)),
                         ('initial_yaw_deg', (0., 55, 359.999999, 1e-5, math.nan, math.inf, -0., 123.456789)),
                         ('landing_yaw_deg', (None, 275, 0., 359.9999999, math.nan, -math.inf, 0)),
                         ('flight_weather', (None, STATION, dict(STATION, rain_mm_h=1e-7), dict(STATION, wind_north_mps=9.87654321), {},
                                             dict(STATION, version=2)))):
        if rng.random() < .5:
            named[name] = rng.choice(values)
    if not math.isfinite(named.get('initial_yaw_deg', 0.)):  # one refusal at a time
        named.pop('flight_weather', None)
    return 'render_input', (points,), named


def output(rng):
    lines = answer_of(rng, whole_plan(rng), 5., weather=rng.random() < .2)
    for _ in range(rng.choice((0, 1, 1, 2))):
        lines = spoiled(rng, lines)
    return 'parse_output', (rng.choice(('\n', '\n', '\n', '\r\n', '\x0b', '\n\n')).join(lines),), {}


def timing(rng):
    plan = whole_plan(rng, exact=rng.random() < .6)
    durations = {index: rng.uniform(.1, 90.) for index in flown_legs(plan) if rng.random() < .9}
    if rng.random() < .2:
        durations[rng.randrange(0, 12)] = rng.choice((0., 12, 3.25))
    if rng.random() < .1:
        plan['legs'] = plan['legs'][:rng.randrange(0, 4)]
    if rng.random() < .1:
        plan['totals'] = rng.choice(({}, None, {'battery_start_pct': 0}))
    if rng.random() < .1:
        plan['request'] = rng.choice(({}, None))
    if rng.random() < .1:
        plan[rng.choice(('totals', 'request', 'aircraft'))] = {}
    if rng.random() < .1:
        plan.pop(rng.choice(('totals', 'request', 'aircraft')), None)
    target = () if rng.random() < .6 else (rng.choice((100., 0., 0, 55.5, None)),)
    return 'retime', (plan, durations, *target), {}


def stretch(rng):
    """Where between two points a state is, next to the point behind."""
    points = [dict(north_m=rng.uniform(-200, 200), east_m=rng.uniform(-200, 200), down_m=rng.uniform(-200, 0), leg=index//2, f=1., from_f=0.)
              for index in range(rng.randrange(1, 6))]
    for before, point in zip(points, points[1:]):
        if rng.random() < .4:  # a climb over one place
            point.update(north_m=before['north_m']+rng.choice((0., .5, 1., -1., 1.0004)), east_m=before['east_m'],
                         down_m=before['down_m']+rng.choice((-30., .5, .50001, -.5, 0.)))
    index = min(rng.choice((0, 1, 1, rng.randrange(len(points)))), len(points)-1)
    near = points[max(0, index-rng.choice((0, 0, 1)))]
    flown = {'north_m': near['north_m']+rng.gauss(0, 60.), 'east_m': near['east_m']+rng.gauss(0, 60.), 'down_m': near['down_m']+rng.gauss(0, 20.)}
    if index and rng.random() < .3:  # it has only just passed the goal before, or not yet
        share = rng.choice((.0004, 1e-9, 0., -.0004))
        flown = {name: points[index-1][name]+(points[index][name]-points[index-1][name])*share for name in flown}
    if rng.random() < .1:
        flown[rng.choice(sorted(flown))] = math.nan
    return '_segment', (points, index, flown), {}


def motors(rng):
    plan = whole_plan(rng, exact=rng.random() < .7)
    states = []
    for _ in range(rng.randrange(0, 9)):
        leg = rng.randrange(len(plan['legs']))
        states.append({'t': rng.uniform(0, 60.) if rng.random() < .3 else plan['legs'][leg]['end_s']-rng.choice((0, 6., 6.003, 3, rng.uniform(-1, 9))),
                       'leg': leg, 'stage': rng.choice(('gate_in', 'gate_in', 'charge', plan['legs'][leg]['stage']))})
    touchdown = {'t': 3., **rng.choice(({}, {'rotor_radps': None}, {'rotor_radps': 190}, {'rotor_radps': rng.uniform(0, 260)}, {'rotor_radps': -4.}))}
    return '_ground_motor_lifecycle', (states, plan, touchdown), {}


def edges():
    yield 'constants', (), {}
    yield 'runner_path', (), {}
    for plan in (None, {}, {'legs': None}, {'legs': []}, {'legs': [{}]}, {'legs': [{'kind': 'ground'}]}, {'legs': [{'kind': 'air'}]},
                 {'legs': [{'kind': 'air', 'path': [], 'stage': 'climb'}]}, {'legs': [{'kind': 'air', 'path': [[127, 37, 5]], 'stage': 'climb'}]},
                 {'legs': [{'kind': 'air', 'path': [[127, 37, 5], [127, 38, 6]]}]},
                 {'legs': [{'kind': 'vertical', 'stage': 'climb', 'path': [[127, 90, 5], [127, 90, 6, 'x']]}]},
                 {'legs': [{'kind': 'vertical', 'stage': 'takeoff', 'path': [[127, 37, 5], [127, 37, 6], [127, 37, 6], [127, 37, 4], [127, 37, 300]]}]}):
        yield 'air_block', (plan,), {}
        yield 'waypoints_of', (plan,), {}
        yield 'arrival_heading_of', (plan,), {}
        yield 'replay', {'plan': plan, 'rate': 5., 'stdout': '', 'runner': True}, {}
        yield 'replay', {'plan': plan, 'rate': 5., 'stdout': ''}, {}
    small = {'legs': [dict(stage='takeoff', kind='vertical', path=[[127, 37, 0], [127, 37, 30]], start_s=0, end_s=9)]}
    yield 'replay', {'plan': small, 'rate': 5., 'stdout': '', 'runner': 'nowhere/runner'}, {}
    yield 'departure_heading', ([],), {}
    yield 'departure_heading', ([{}, {'path': [[127, 37, 0], [127.001, 37, 0]]}, {'path': []}],), {}
    for text in (None, '', '\n', 'state', 'state 1', 'done', 'done 1 2 3', 'done 1 2', 'error', 'error a', 'error a\nerror b',
                 'actuators {}', 'state '+'0 '*15, 'state '+'0 '*14, 'state '+'1 '*16+'5 6 7', 'state '+'1 '*16+'5 6 7 8 9', 'state '+'1 '*16+'5 6 7 x',
                 'state '+'0 '*15+'\nactuators', 'state '+'0 '*15+'\nactuators {}', 'state '+'0 '*15+'\nactuators {"schema_version":1}',
                 'state '+'0 '*15+'\nactuators\t{}', 'state '+'0 '*15+'\n actuators {}', 'done 1 2 3\ndone 4 5 6', 'state '+'0 '*13+'nan 0',
                 'state '+'1 '*16+'x', 'motion '+'1 '*16, 'state '+'0 '*13+'.5 0', 'state '+'0 '*13+'.4999 0', 'error  two   words ',
                 'state '+'0 '*14+'nan', 'state '+'0 '*14+'inf', 'state '+'0 '*14+'2.99 7', 'state '+'0 '*14+'-2.99 7',
                 'done -3 1 2', 'done +3 1_0 2', 'state\u3000'+'0 '*15, 'done 1 2 nan'):
        yield 'parse_output', (text,), {}
    for value in ('nan', 'x', None):
        yield 'render_input', ([],), {'initial_yaw_deg': value}
    yield 'render_input', ([{}],), {}
    yield 'render_input', ([{'north_m': 0, 'east_m': 0, 'down_m': 0, 'speed_mps': 1, 'fixed_wing': 0.5, 'capture_m': 1}],), {}
    yield 'retime', ({}, {}), {}
    yield 'retime', ({'legs': []}, {0: 3.}, 50), {}
    yield '_ground_motor_lifecycle', ([{'t': 1, 'leg': 0, 'stage': 'gate_in'}, {'t': 38, 'leg': 0, 'stage': 'gate_in'}], {'legs': [{'end_s': 40}]},
                                      {'t': 0, 'rotor_radps': 200}), {}


# ------------------------------------------------------------------------------------------------- answers

def run(case):
    from engine.simulation import native_flight_engine as native
    name, arguments, named = case
    if name == 'constants':
        return [getattr(native, item) for item in ('ENGINE', 'VDT_ENGINE', 'VDT_ENGINES', 'VDT_PACKAGE_ID', 'VDT_RUNNER_MODULE', 'GROUND_ENGINE',
                                                   'RUNNER_ENV', 'METRES_PER_DEGREE', 'DEFAULT_STEP_S', 'TIMEOUT_MARGIN',
                                                   'MINIMUM_TIMEOUT_S', 'HOVER_CAPTURE_M', 'ROUTE_CAPTURE_M', 'DEFAULT_RATE_HZ', 'RATE_RANGE_HZ')]
    if name == 'runner_path':
        return places(native)
    if name == 'typed':
        return by_types(native, arguments)
    try:
        if name == 'replay':
            return replay(native, arguments, named)
        answer = getattr(native, name)(*arguments, **named)
        if name == '_segment':  # one of the very points that were given
            return [index for index, point in enumerate(arguments[0]) if point is answer[0]], answer[1]
        return answer
    except (TypeError, AttributeError):  # Python names the operator that failed, the C++ module the argument
        return 'TypeError'
    except json.JSONDecodeError as error:
        raise ValueError(str(error)) from None


def replay(native, asked, how):
    """native.run with a program that answers what the case says."""
    given = []

    def started(command, **named):
        if not how.get('text'):  # a height that is a whole number knows no -0
            named['input'] = named['input'].replace(' -0.000 ', ' 0.000 ')
        given.append(([str(part).replace(str(sys.executable), 'python') for part in command],
                      {key: str(value).replace(str(native.ROOT), 'ROOT') if key == 'cwd' and value else value for key, value in named.items()}))
        if asked.get('fails') == 'late':
            raise subprocess.TimeoutExpired(command, 1)
        if asked.get('fails') == 'missing':
            raise OSError(2, 'No such file or directory')
        return SimpleNamespace(stdout=asked['stdout'], stderr='', returncode=0)

    def observed(observation):
        if observation is not None and observation['package_id'] != 'front_tiltrotor_uam':
            raise ValueError('flight_model: another aircraft')

    stand_ins = {'subprocess': SimpleNamespace(run=started, TimeoutExpired=subprocess.TimeoutExpired),
                 'artifact_path': lambda kind, variant, root=None, weather=None: Path(f'{kind}-{variant}')}
    if 'name' not in asked:  # a made plan names no aircraft of the catalogue
        stand_ins['aam_for_plan'] = lambda plan: SimpleNamespace(package=SimpleNamespace(native_variant='quad'), check_observation=observed)
        stand_ins['single_mass_kg'] = lambda selected: asked['single']
        single = SimpleNamespace(engine='vdt_jsbsim', model='kp2a_v04', step_s=.004, reference=lambda: {'engine': 'vdt_jsbsim', 'model': 'kp2a_v04'})
        stand_ins['_single_flight'] = lambda plan: single if 'single' in asked else None
    kept = {name: getattr(native, name) for name in stand_ins}
    named = {'step_s': asked['step_s']} if 'step_s' in asked else {}
    if asked.get('runner'):
        named['runner'] = asked['runner'] if asked['runner'] is not True else sys.executable
    try:
        for name, value in stand_ins.items():
            setattr(native, name, value)
        answer = native.run(asked['plan'], asked['rate'], **named)
    except (TypeError, AttributeError):
        return 'TypeError', given
    except Exception as error:
        return type(error).__name__ if not isinstance(error, json.JSONDecodeError) else 'ValueError', str(error), given
    finally:
        for name, value in kept.items():
            setattr(native, name, value)
    if how.get('text'):  # stored as text, where 0 is not 0.0
        return answer, given, hashlib.sha256(json.dumps(answer, ensure_ascii=False).encode()).hexdigest()
    return answer, given


STATE = ('t', 'leg', 'f', 'stage', 'mode', 'latitude', 'longitude', 'altitude_m', 'datum', 'heading_deg', 'pitch_deg', 'tilt_deg', 'speed_mps',
         'battery_pct', 'distance_done_m', 'physics_altitude_m', 'roll_deg', 'fixed_wing_blend', 'grounded', 'height_error_m', 'planned_altitude_m',
         'rotor_radps', 'rotor_visual_radps', 'motor_state')
LEG = ('duration_s', 'start_s', 'end_s', 'energy_kwh', 'battery_start_pct', 'battery_end_pct', 'charge_kwh', 'shutdown_hold_s')


def by_types(native, asked):
    """The walk and the flight of one plan: in C++ of the types that a caller there has, in Python of the plan it kept."""
    from engine.simulation import flight_simulation
    plan, rate = asked['plan'], asked['rate']
    if hasattr(native, '_native'):
        from foundation.native import load
        checks = load('planned_flight_checks')
        return checks.walk(plan, rate), checks.fly(plan, rate, asked['stdout'])

    def told(row, names):
        return {name: row[name] for name in names if name in row}

    walked = [told(state, STATE) for state in flight_simulation.run(plan, rate)['states']]
    answer, given, *_ = replay(native, dict(asked, runner=True), {'text': True})
    if isinstance(answer, str):  # the kind of an error, and its words
        raise {'ValueError': ValueError, 'IndexError': IndexError, 'ZeroDivisionError': ZeroDivisionError}[answer](given)
    legs = [told(leg, LEG) | ({'times_s': leg['ground_motion']['times_s']} if leg.get('ground_motion') else {}) for leg in answer['plan']['legs']]
    asked_for = given[0][1]
    return walked, (asked_for['input'], asked_for['timeout'], [told(state, STATE) for state in answer['states']], legs,
                    answer['plan']['totals']['duration_s'], answer['plan']['totals']['energy_kwh'])


def places(native):
    """Where a runner program is looked for."""
    found = []
    was = os.environ.pop(native.RUNNER_ENV, None)
    try:
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)

            def look(*asked, **named):
                path = native.runner_path(*asked, **named)
                return path and str(path).replace(str(root), 'ROOT').replace('\\', '/')

            found.append(look(root))
            # The folder of the builds is another one than in the old program: only a runner that is named is compared.
            path = root / 'built.exe'
            path.write_bytes(b'')
            found.append(look(root, str(path)))
            found.append(look(str(root), str(path)+'.gone'))
            os.environ[native.RUNNER_ENV] = str(path)
            found.append(look())
            os.environ[native.RUNNER_ENV] = str(root / 'gone')
            found.append(look(root))
    finally:
        os.environ.pop(native.RUNNER_ENV, None)
        if was is not None:
            os.environ[native.RUNNER_ENV] = was
    return found
