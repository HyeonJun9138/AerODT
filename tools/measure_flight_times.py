"""The flight times that 임무 생성 shows: every pair of vertiports flown once with each flight model, without a server.

    python tools/measure_flight_times.py FOLDER [--processes 8] [--models kp2a]

FOLDER holds copies of the workspace's vertiports.json, routes.json and operating_profile.json. The plan is made and
flown by the program's own functions, as POST /api/simulation/plans does. Written is
solutions/aam/flight_simulation/ui/mission/flown_times.json: for each flight model the seconds of the five stages in the
air for every pair, and a rule fitted to all of them for a route that is changed later. Run it again after the network,
the profile of the flights or a flight model has changed (about 15 minutes for 396 pairs and five models). With --models
the others keep what the file has."""
import argparse
import json
import math
from multiprocessing import Pool
import os
from pathlib import Path
import sys

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / 'solutions/aam/flight_simulation/ui/mission/flown_times.json'
MODELS = ('kp2a', 'joby_s4', 'projectairsim_airtaxi', 'amvlab_evtol', 'x_57')
STAGES = ('takeoff', 'climb', 'cruise', 'descent', 'landing')
# What the time of a stage follows, named as in mission_forecast.js routeShape().
FOLLOWS = {'takeoff': ['hu'], 'climb': ['dc', 'first', 'hc'], 'cruise': ['d', 'turn', 'first', 'last', 'n'], 'descent': ['dd', 'last', 'hd'], 'landing': ['hl', 'last']}
DEGREE = 180 / math.pi


def world(folder):
    os.environ['AERODT_CELESTRAK'] = 'off'
    for path in (ROOT, ROOT / 'platform'):
        if str(path) not in sys.path:
            sys.path.insert(0, str(path))
    from data.settings.operating_profile_settings import OperatingProfileSettings
    from data.simulation.route_records import RouteRecords
    from data.simulation.vertiport_records import VertiportRecords
    from models import route_network
    from models.vertiport_layout import generate_layout, validate_definition
    ports = [dict(port, layout=generate_layout(port)) for port in map(validate_definition, VertiportRecords(folder / 'vertiports.json').list())]
    routes = RouteRecords(folder / 'routes.json')
    return ports, route_network.network(routes.nodes(), routes.links(), ports), OperatingProfileSettings(folder / 'operating_profile.json').read()


def planner(ports, network, profile):
    """The plans of a single flight as the server makes them, over the roofs beside the decks."""
    from data.terrain.local_dem import LocalDem
    from models.operations_buildings import OperationsBuildings
    from solutions.aam.integrated_operations.mission.flight_planning import FlightPlanning
    from solutions.aam.integrated_operations.mission.operations_elevation import OperationsElevation
    settings = json.loads((ROOT / 'configs/web_dashboard/platform.json').read_text(encoding='utf-8'))
    ground = [LocalDem(ROOT / settings[name]) if settings.get(name) else None for name in ('local_dem_directory', 'bare_earth_dem_directory')]
    obstacles = OperationsBuildings(ROOT / 'data/simulation/operations_buildings.zip', ports)
    return FlightPlanning(vertiports=lambda: ports, network=lambda: network, plans=None, profile=lambda: profile,
                          elevation=OperationsElevation(*ground), obstacles_for=lambda _: obstacles)


def fly(task):
    folder, model, pairs = task
    ports, network, profile = world(folder)
    from engine.simulation import native_flight_engine
    planning = planner(ports, network, profile)
    rows = []
    for start, end in pairs:
        plan = planning.build({'visual_asset_id': model, 'from_vertiport': start, 'to_vertiport': end, 'passengers': 2})
        flown = native_flight_engine.run(json.loads(json.dumps(plan)), 1, root=ROOT)
        legs = (flown.get('plan') or plan)['legs']
        seconds = [sum(leg['duration_s'] for leg in legs if leg['stage'] == stage) for stage in STAGES]
        rows.append((model, start, end, shape(plan), seconds))
    return rows


def headings(path):
    kept = [path[0]]
    for before, point in zip(path, path[1:]):
        if math.hypot((point[0] - before[0]) * 88500, (point[1] - before[1]) * 111200) > 5:
            kept.append(point)
    return [math.atan2((b[0] - a[0]) * math.cos(a[1] / DEGREE), b[1] - a[1]) for a, b in zip(kept, kept[1:])]


def shape(plan):
    leg = {row['stage']: row for row in plan['legs']}
    turn = lambda a, b: abs((b - a + 3 * math.pi) % (2 * math.pi) - math.pi) * DEGREE
    climb, cruise, descent = (headings(leg[stage]['path']) for stage in ('climb', 'cruise', 'descent'))
    turns = [turn(a, b) for a, b in zip(cruise, cruise[1:])]
    height = lambda stage, index: leg[stage]['path'][index][2]
    top = height('cruise', 0)
    return {'d': leg['cruise']['distance_m'], 'dc': leg['climb']['distance_m'], 'dd': leg['descent']['distance_m'], 'turn': sum(turns), 'n': len(turns),
            'first': turn(climb[-1], cruise[0]), 'last': turn(cruise[-1], descent[0]), 'hc': top - height('climb', 0), 'hd': top - height('descent', -1),
            'hu': height('takeoff', -1) - height('takeoff', 0), 'hl': height('landing', 0) - height('landing', -1)}


def fit(rows):
    """Least absolute differences: a few routes with an extra turn before the landing do not bend the rule of all the others."""
    import numpy as np
    rule = {}
    for index, stage in enumerate(STAGES):
        names = FOLLOWS[stage]
        shapes = np.array([[1] + [row[3][name] for name in names] for row in rows], float)
        seconds = np.array([row[4][index] for row in rows], float)
        size = shapes.std(0)
        size[0] = 1
        size[size == 0] = 1
        weight = np.ones(len(rows))
        for _ in range(12):
            found = np.linalg.lstsq(shapes / size * weight[:, None], seconds * weight, rcond=None)[0] / size
            weight = np.sqrt(1 / np.maximum(np.abs(shapes @ found - seconds), 3))
        rule[stage] = {name: round(float(value), 5) for name, value in zip(['c'] + names, found)}
    return rule


def table(rows):
    models = {}
    for model in MODELS:
        own = sorted((row for row in rows if row[0] == model), key=lambda row: row[1:3])
        if own:
            models[model] = {'pairs': {f'{start} {end}': [round(form['d'])] + [round(value, 1) for value in seconds] for _, start, end, form, seconds in own}, 'rule': fit(own)}
    return {'models': models}


def write(found, path=OUT):
    """One pair to a line, so that a change of a route shows as a change of its lines."""
    text = json.dumps(found, ensure_ascii=False, separators=(',', ':'))
    text = text.replace('],"', '],\n"').replace('"pairs":{', '"pairs":{\n').replace('},"rule"', '},\n"rule"').replace('}},"', '}},\n"')
    json.loads(text)
    path.write_text(text + '\n', encoding='utf-8', newline='\n')


def main():
    asked = argparse.ArgumentParser(description=__doc__.split('\n')[0])
    asked.add_argument('folder', type=Path)
    asked.add_argument('--processes', type=int, default=8)
    asked.add_argument('--models', nargs='+', choices=MODELS, default=MODELS)
    given = asked.parse_args()
    ports, network, _ = world(given.folder)
    from models import flight_plan
    options = flight_plan.plan_options(ports, network)
    pairs = [(start, end) for start, ends in options['reachable'].items() for end in ends]
    tasks = [(given.folder, model, pairs[at:at + 6]) for model in given.models for at in range(0, len(pairs), 6)]
    with Pool(given.processes) as pool:
        rows = [row for part in pool.imap_unordered(fly, tasks) for row in part]
    kept = {} if set(given.models) == set(MODELS) else json.loads(OUT.read_text(encoding='utf-8'))['models']
    found = {**kept, **table(rows)['models']}
    write({'models': {model: found[model] for model in MODELS if model in found}})
    print(len(rows), 'flights', OUT)


if __name__ == '__main__':
    main()
