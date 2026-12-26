"""plan_generation.py on the operator's own network, with the installed terrain and buildings, and the day after each day.

Needs the real day (real_day.py), so nothing of it is recorded. One case takes seconds: --count 6 has all of them.
"""
import functools
import json
import os
from pathlib import Path
import runpy

PLACES = runpy.run_path(str(Path(__file__).resolve().parents[1] / 'places.py'))
DAY = Path(os.environ.get('AERODT_REAL_DAY') or PLACES['DATA'] / 'day')
SEOUL = ('VP001', 'VP002', 'VP003', 'VP004', 'VP005', 'VP007', 'VP009', 'VP013')


COMMAS = True


def cases(rng, count):
    if not DAY.is_dir():
        return
    asked = [(SEOUL[:4], dict(mode='window', window_trips=600), {}), (SEOUL[:4], dict(mode='capacity', capacity_pct=70), {}),
             (SEOUL, dict(mode='direct', daily_trips=9000, od_timing='compare'), dict(fleet_policy='aam_mix')),
             (SEOUL[2:6], dict(mode='baseline', daily_trips=4000, objective='max_flights'), dict(manual=dict(want=True, seats=4, vertiport=None))),
             (('VP021', 'VP022', 'VP023', 'VP024'), dict(mode='window', window_trips=400, od_timing='proportional'), {}),
             (('VP001', 'VP018', 'VP015'), dict(mode='window', window_trips=250), dict(demand_release='hour_start'))]
    for index in range(count):
        ports, demand, more = asked[index % len(asked)]
        share = round(1 / len(ports), 6)
        yield dict(
            version=1, vertiports=list(ports), pairs=[{'from': a, 'to': b} for i, a in enumerate(ports) for b in ports[i + 1:]],
            demand={**demand, 'distribution': dict(vertiports=[dict(vertiport=p, departure_share=share, arrival_share=share) for p in ports])},
            operating=dict(start='07:00', end=('09:00', '10:30')[index % 2]), seed=dict(mode='fixed', value=index + 1), scenario_date='2026-12-25',
            fleet=[dict(vertiport=p, aircraft_by_class=dict(seat2=index % 2, seat4=2, seat6=1)) for p in ports], **more)


@functools.lru_cache(maxsize=1)
def day():
    from data.terrain.local_dem import LocalDem
    from models.operations_buildings import OperationsBuildings
    from solutions.aam.integrated_operations.mission.operations_elevation import OperationsElevation
    from tools.simulation_speed_benchmark import load_operating_context
    settings = json.loads(Path('configs/web_dashboard/platform.json').read_text(encoding='utf8'))
    context = load_operating_context(DAY/'day107.csv', DAY/'vertiports.json', DAY/'routes.json')
    elevation = OperationsElevation(None, LocalDem(PLACES['WHOLE'] / settings['bare_earth_dem_directory']))
    return context['ports'], context['network'], elevation, lambda ports: OperationsBuildings(Path('data/simulation/operations_buildings.zip'), ports)


def where_they_stand(request, answer):
    """The aircraft at the end of the day, where it left them and not all of them full."""
    last = {}
    for flight in answer['flights']:
        last[flight['aircraft_id']] = flight
    return [dict(aircraft_id=aircraft, vertiport=flight['destination_vertiport_id'], stand=flight['arrival_stand_id'], seats=flight['seat_capacity'],
                 soc_pct=(100., 62.5, 31.)[i % 3]) for i, (aircraft, flight) in enumerate(sorted(last.items()))]


def run(case):
    from solutions.aam.integrated_operations.mission import plan_generation
    from solutions.aam.integrated_operations.mission.turnaround_planning import PlanningSurvey
    ports, network, elevation, buildings = day()

    def survey(records):
        return PlanningSurvey(records, elevation, buildings(records), dict(landing_rate_mps=1.5), None)

    said = []
    asked = plan_generation.validate_request(case)
    first = plan_generation.generate(asked, vertiports=lambda: ports, network=lambda: network, survey_factory=survey, on_progress=lambda *step: said.append(step))
    assert first['answer']['flights'], first['summary']
    after = plan_generation.generate({**asked, 'scenario_date': '2026-12-26', 'seed': asked['seed'] + 1}, vertiports=lambda: ports, network=lambda: network,
                                     survey_factory=survey, fleet_override=where_they_stand(asked, first['answer']))
    return first, after, said
