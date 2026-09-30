"""The PSU day view uses a separate, on-demand schedule read."""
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
