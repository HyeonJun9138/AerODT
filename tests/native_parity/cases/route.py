"""solutions/aam/aircraft_analysis/route.py: drawn aircraft along plans of the network, in a quick look and in full flight."""
import copy
import math
from pathlib import Path
import random
import runpy

import numpy as np

HERE = Path(__file__).resolve().parents[1]
DESIGNS = runpy.run_path(str(HERE / 'electric_designs.py'))
PLANS = runpy.run_path(str(Path(__file__).with_name('flight_simulation.py')))
runpy.run_path(str(HERE / 'plain_loops.py'))['install']('engine.simulation.control.simple_flight.wls_allocation',
                                                       'engine.runtime.electric_lab.motion')
PRESETS = {design['name']: design for design in DESIGNS['PRESETS']}
ALTO, NORI = PRESETS['ALTO 5'], PRESETS['NORI S']
# A flight that came down without the energy to taxi left its plan half timed. Its caller throws that copy away.
STRICT_NUMBERS = True
COMPARE_INPUTS = False


def cases(rng, count):
    # record_routes.py keeps plans of the network
    yield from captured()
    small = plan_of(rng, NORI, 60.)
    for rate in (.99, 1, 50.01, 'x', '5', None, math.nan, True, [5], 10**400):
        yield 'fly', small, NORI, rate
    yield 'fly', plan_of(rng, NORI, 0.), NORI, 5
    yield 'estimate', plan_of(rng, NORI, 0.), NORI
    for legs in ([], small['legs'][:2] + small['legs'][-2:], small['legs'][:2] + small['legs'][-3:]):
        yield 'fly', {**small, 'legs': legs}, NORI, 5
        yield 'estimate', {**small, 'legs': legs}, NORI
    for number in (1020, 1022, 1027):  # loses its height, touches down too hard, empties its battery
        yield 'fly', *weak(random.Random(number)), 5
    long = plan_of(rng, ALTO, 300.)
    long['legs'][3]['duration_s'] = 2701.
    yield 'fly', long, ALTO, 5
    yield 'estimate', long, ALTO
    slow = plan_of(rng, NORI, 400.)
    for leg in slow['legs'][2:-3]:
        leg['speed_mps'] = .4
    yield 'fly', slow, NORI, 1
    yield 'estimate', slow, NORI
    while True:
        raw = dict(rng.choice((*PRESETS.values(), DESIGNS['drawn'](rng))))
        plan = plan_of(rng, raw)
        if rng.random() < .2:
            yield 'fly', plan, raw, rng.choice((5, 5., 2, 1., 7.3, 20.))
        else:
            yield 'estimate', plan, raw


def weak(rng):
    """A heavy aircraft with weak drives in thin air and wind."""
    raw = dict(rng.choice(tuple(PRESETS.values())))
    raw['motor_kw'] *= rng.uniform(.35, 1.)
    raw['mtow_kg'] *= rng.uniform(1., 1.6)
    raw['battery_kwh'] *= rng.uniform(1., 1.3)
    plan = plan_of(rng, raw, 40.)
    plan['request']['flight_weather'] = dict(temperature_c=40., pressure_hpa=rng.uniform(700, 1000), wind_north_mps=rng.gauss(0, 8),
                                             wind_east_mps=rng.gauss(0, 8))
    plan['legs'][-3]['speed_mps'] = rng.uniform(2, 9)
    return plan, raw


def plan_of(rng, raw, metres=None):
    """A plan as models/flight_plan.build_plan makes it for a drawn aircraft: from stand to charger, a few hundred metres of air."""
    way, taxi_clock, metres_between = PLANS['way'], PLANS['taxi_clock'], PLANS['metres_between']
    place, bearing = [round(127. + rng.gauss(0, .05), 7), round(37.5 + rng.gauss(0, .05), 7)], rng.uniform(0, 360)
    hovers = rng.choice((9., 15., 30.48)), rng.choice((9., 15., 30.))
    cruise = round(max(hovers) + rng.choice((0., 5., rng.uniform(0, 120))), 2)
    length = rng.choice((40., 150., 400., 1200.)) if metres is None else metres
    speed = round(rng.uniform(.4, 1.)*raw['cruise_mps'], 2)
    clock, battery = 0., rng.choice((100., 100., round(rng.uniform(4, 100), 2)))
    legs = []
    for number, (stage, kind, *_) in enumerate(PLANS['STAGES']):
        deck, hover, extra = f'deck:VP{1 + (number > 4)}', hovers[number > 4], {}
        if kind == 'air':
            if stage != 'cruise' and rng.random() < .08:
                continue  # a corridor without a climb or without a descent of its own
            points, bearing = way(rng, place, bearing, length) if length else ([place, place], bearing)
            low, high = {'climb': (hovers[0], cruise), 'cruise': (cruise, cruise), 'descent': (cruise, hovers[1])}[stage]
            heights = [round(low + (high - low)*index/(len(points) - 1), 2) for index in range(len(points))]
            path = [[*point, height, 'agl'] for point, height in zip(points, heights)]
            if stage != 'cruise':
                path[0 if stage == 'climb' else -1][3] = deck
            pace = speed
        elif kind == 'vertical':
            down, up = [*place, 0., deck], [*place, hover, deck]
            path, pace, extra = [down, up] if number < 4 else [up, down], round(rng.uniform(1., 3.), 2), {'climb_m': hover}
        elif stage == 'charge':
            path, pace, extra = [[*place, 0., deck]]*2, 0., {'charger': None, 'gate': 'G1', 'charge_power_kw': 150.}
            if rng.random() < .4:
                extra['passenger_hold_s'] = round(rng.uniform(0, 90), 1)
        else:
            points, turned = way(rng, place, bearing, rng.choice((3., 14.)))
            motion = taxi_clock(rng, points, bearing)
            if motion and len(set(motion['distances_m'])) < len(motion['distances_m']):
                motion = None  # a point twice: the taxi planner makes no such profile, cases/ground_motion.py has them
            path, pace, bearing = [[*point, 0., deck] for point in points], 4., turned
            extra = {'ground_motion': motion} if motion else {}
        place = path[-1][:2]
        metres_flown = round(sum(metres_between(a, b) for a, b in zip(path, path[1:])), 1)
        seconds = round(extra['ground_motion']['times_s'][-1] + 4., 1) if extra.get('ground_motion') else round(
            (hover if kind == 'vertical' else metres_flown)/pace, 1) if pace else 30.
        used = 0. if stage == 'charge' else round(rng.uniform(0, 1), 2)
        legs.append(dict(stage=stage, kind=kind, name=f'{stage} {number}', path=path, distance_m=metres_flown, duration_s=seconds, speed_mps=pace,
                         **extra, start_s=round(clock, 1), end_s=round(clock + seconds, 1), energy_kwh=round(used*raw['battery_kwh']/100, 3),
                         battery_start_pct=battery, battery_end_pct=round(battery - used, 2)))
        clock, battery = round(clock + seconds, 1), round(battery - used, 2)
    kilowatts = {'gate_out': 6., 'gate_in': rng.choice((6., 6., .02*raw['battery_kwh'], 40.*raw['battery_kwh'])), 'takeoff': 40., 'cruise': 20.}
    aircraft = dict(asset_id='lab_7', flight_model={'model': 'electric', 'revision': 3}, battery_capacity_kwh=raw['battery_kwh'],
                    charge_power_kw=rng.choice((150., raw['battery_kwh'], 2.5*raw['battery_kwh'])), power_kw=kilowatts)
    request = dict(from_vertiport='VP1', to_vertiport='VP2', charge_target_pct=rng.choice((100., 90., 40.)))
    if rng.random() < .5:
        request['flight_weather'] = weather(rng)
    return dict(schema_version=1, request=request, aircraft=aircraft, legs=legs,
                totals=dict(duration_s=clock, flight_duration_s=legs[-1]['start_s'], battery_start_pct=legs[0]['battery_start_pct'], waypoints=5))


def weather(rng):
    full = dict(version=1, temperature_c=rng.choice((15, rng.uniform(-20, 40))), pressure_hpa=round(rng.uniform(930, 1040), 1),
                wind_north_mps=rng.gauss(0, 3), wind_east_mps=rng.gauss(0, 3), rain_mm_h=2., snow_water_mm_h=0.)
    return rng.choice((full, full, None, {}, {name: full[name] for name in rng.sample(sorted(full), 3)}))


def told(states):
    """The rows around the pads, where the two motions meet, and every ninth of the others."""
    pads = [i for i in range(1, len(states)) if states[i]['engine'] != states[i-1]['engine']]
    return [row for i, row in enumerate(states) if i % 9 == 0 or i > len(states) - 3 or any(abs(i - pad) < 40 for pad in pads)]


@np.errstate(all='ignore')
def run(case):
    from models.packages.electric_lab.design import design
    from solutions.aam.aircraft_analysis import route
    name, plan, raw, *rate = case
    plan = copy.deepcopy(plan)
    if name == 'estimate':
        return route.estimate(plan, design(raw)), plan
    flown = route.fly(plan, design(raw), *rate)
    same = flown['plan'] is plan
    flown['states'] = told(flown['states'])
    return flown, same
