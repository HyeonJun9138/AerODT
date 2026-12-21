"""The PSU day view uses a separate, on-demand schedule read."""
from threading import RLock
from types import SimpleNamespace

from fastapi import FastAPI
from fastapi.testclient import TestClient

from communication.web.domains.uam.operating_context_routes import create_operating_context_router
from data.simulation.operations_records import OperationsHistory
from user_application.apps.web_dashboard.operating_context import OperatingContext


def test_schedule_route_reads_only_the_selected_vertiport():
    calls = []

    class Context:
        def read(self, name, identifier):
            calls.append((name, identifier))
            return {"vertiport_id": identifier, "movements": []}

    app = FastAPI()
    app.include_router(create_operating_context_router(Context()))
    response = TestClient(app).get('/api/operations/context/vertiports/VP1/schedule')
    assert response.status_code == 200
    assert response.json() == {"vertiport_id": "VP1", "movements": []}
    assert calls == [('schedules', 'VP1')]
    assert response.headers['cache-control'] == 'no-store'


def test_physical_source_discloses_missing_day_plan():
    context = OperatingContext.__new__(OperatingContext)
    context.physical = type('Physical', (), {'selected': True})()
    assert context.read('schedules', 'VP1') == {
        'vertiport_id': 'VP1', 'available': False, 'source': 'physical',
        'reason': 'Physical 송신원의 하루 운항 계획이 제공되지 않습니다.'}


def test_completed_outcome_survives_engine_inspection_ring_rollover():
    history = OperationsHistory()
    first = {'flight_id': 'F1', 'kind': 'in_block'}
    history.observe([first])
    history.observe([{'flight_id': 'F2', 'kind': 'cancelled'}])
    assert history.flight_outcomes == {'F1': 'in_block', 'F2': 'cancelled'}


def test_actual_times_survive_ring_rollover_without_replacing_first_event():
    history = OperationsHistory()
    history.observe([{'flight_id': 'F1', 'kind': 'off_block', 'time_s': 0},
                     {'flight_id': 'F1', 'kind': 'takeoff', 'time_s': 88.5}])
    history.observe([{'flight_id': 'F1', 'kind': 'off_block', 'time_s': 300},
                     {'flight_id': 'F1', 'kind': 'touchdown', 'time_s': 918},
                     {'flight_id': 'F1', 'kind': 'in_block', 'time_s': 1012},
                     {'flight_id': 'F2', 'kind': 'in_block', 'time_s': None},
                     {'flight_id': 'F3', 'kind': 'off_block', 'time_s': float('nan')}])
    assert history.flight_times == {'F1': {'off_block': 0, 'takeoff': 88.5,
                                            'touchdown': 918, 'in_block': 1012}}


def test_scenario_schedule_projects_completed_flight_after_aircraft_reassignment():
    from solutions.aam.integrated_operations.mission.scenario_session import ScenarioSession

    session = ScenarioSession.__new__(ScenarioSession)
    session._lock = RLock()
    session._operations_history = OperationsHistory()
    session.schedule = {'date': '2026-12-17'}
    flight = {'flight_id': 'F1', 'origin': 'VP1', 'destination': 'VP2',
              'off_block_s': 130, 'in_block_s': 960}
    engine = session.engine = SimpleNamespace(aircraft={}, flights=[flight], time_s=200,
        events=[{'flight_id': 'F1', 'kind': 'off_block', 'time_s': 151}])
    departure = session.vertiport_schedule('VP1')['movements'][0]
    assert (departure['atd_s'], departure['ata_s']) == (151, None)
    engine.time_s = 1100
    engine.events = [{'flight_id': 'F1', 'kind': 'in_block', 'time_s': 999}]
    arrival = session.vertiport_schedule('VP2')['movements'][0]
    assert (arrival['atd_s'], arrival['ata_s'], arrival['status']) == (151, 999, 'arrived')
