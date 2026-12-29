"""A flight plan that does not state the charge to leave with gets the scheduler's own estimate, and nobody runs flat."""
import csv
import io
import json
from pathlib import Path

import pytest

from data.terrain.local_dem import LocalDem
from engine.simulation import decision_policy
from models import flight_schedule, route_network
from models.operations_buildings import OperationsBuildings
from models.vertiport_layout import generate_layout, validate_definition
from solutions.aam.integrated_operations.mission.needed_charge import state_needed_charge
from solutions.aam.integrated_operations.mission.operations_elevation import OperationsElevation
from solutions.aam.integrated_operations.mission.scenario_session import ScenarioSession
from solutions.aam.integrated_operations.mission.turnaround_planning import PlanningSurvey

ROOT = Path(__file__).resolve().parents[2]
EXAMPLES = ROOT / 'data/simulation/examples/seoul_uam'
NEED = 'required_departure_soc_pct'


@pytest.fixture(scope='module')
def seoul():
    ports = []
    for record in json.loads((EXAMPLES / 'vertiports.json').read_text(encoding='utf-8'))['vertiports']:
        definition = validate_definition({key: value for key, value in record.items() if key not in ('id', 'layout')})
        ports.append({**definition, 'id': record['id'], 'layout': generate_layout(definition)})
    return ports, json.loads((EXAMPLES / 'routes.json').read_text(encoding='utf-8'))


def read(name, ports):
    return flight_schedule.read_schedule((EXAMPLES / 'examples' / name).read_bytes(), vertiports=ports)


def test_the_estimate_is_the_scheduler_s(seoul):
    ports, network = seoul
    network = route_network.network(network['nodes'], network['links'], ports)
    day = read('seoul_day.csv', ports)
    stated = {flight['flight_id']: flight.pop(NEED) for flight in day['flights']}

    def apart(survey=None):
        for flight in day['flights']:
            flight.pop(NEED, None)
        state_needed_charge(day, ports, network, survey)
        return [flight[NEED] - stated[flight['flight_id']] for flight in day['flights']]

    # Without the heights of the roofs around the pads every deck counts as an ordinary one: that asks for more, never for less.
    without = apart()
    assert len(without) == 1373 and min(without) > -.1 and max(without) < 7.5
    terrain = ROOT / json.loads((ROOT / 'configs/web_dashboard/platform.json').read_text(encoding='utf-8'))['bare_earth_dem_directory']
    if not terrain.is_dir():
        pytest.skip('the terrain package is not installed')
    with_roofs = apart(lambda records: PlanningSurvey(
        records, OperationsElevation(None, LocalDem(terrain)),
        OperationsBuildings(ROOT / 'data/simulation/operations_buildings.zip', records), decision_policy.defaults()['pilot']))
    assert min(with_roofs) > -.1 and max(with_roofs) < .5


def test_what_the_plan_states_stays_and_what_cannot_be_measured_stays_open(seoul):
    ports, network = seoul
    day = read('seoul_day.csv', ports)
    stated, lost, wayless, *_ = day['flights']
    stated[NEED] = 33.
    del lost[NEED], wayless[NEED]
    lost['route_path'], wayless['route_path'] = [lost['route_path'][0], 'nowhere', lost['route_path'][-1]], None
    state_needed_charge(day, ports, network)
    assert stated[NEED] == 33. and lost.get(NEED) is None and wayless.get(NEED) is None


def test_a_flight_beyond_its_battery_stays_on_its_stand(seoul):
    ports, network = seoul
    rows, first = list(csv.DictReader((EXAMPLES / 'examples/fpl_all.csv').open(encoding='utf-8-sig'))), {}
    for row in rows:
        first.setdefault(row['aircraft_id'], row)
    text = io.StringIO()
    table = csv.DictWriter(text, list(rows[0]))
    table.writeheader()
    table.writerows(list(first.values())[:36])
    roads = route_network.network(network['nodes'], network['links'], ports)
    session = ScenarioSession(vertiports=lambda: ports, network=lambda: roads, provisional_names=('지점 20',))
    try:
        session.load(text.getvalue(), name='outside')
        engine = session.engine
        need = {flight['aircraft_id']: flight[NEED] for flight in session.schedule['flights']}
        far = {name for name, pct in need.items() if pct > 100}
        assert len(need) == 36 and 12 < len(far) < 30
        lowest = 100.
        for minute in range(1, 41):
            engine.advance_playback(engine.opens_s + 60. * minute)
            lowest = min(lowest, *(aircraft.energy.soc_pct for aircraft in engine.aircraft.values()))
        assert lowest > 20 and session.status()['flights_completed'] == 36 - len(far)
        for name in far:
            assert engine.aircraft[name].phase == 'parked'
            assert engine.aircraft[name].instruction['reason'] == '필요 출발 잔량이 충전 목표를 초과해 기체 재배정 필요'
    finally:
        session.close()
