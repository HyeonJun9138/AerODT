import copy
import json
from concurrent.futures import ThreadPoolExecutor
from types import SimpleNamespace

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from communication.web.domains.uam.analysis_routes import create_analysis_router
from data.simulation.operations_records import OperationsRecords, write_operations
from solutions.aam.integrated_operations.mission.operations_reports import OperationsReports
from solutions.aam.integrated_operations.mission.operations_diagnostics import SnapshotExpired
from user_application.apps.web_dashboard.operating_context import OperatingReports
from test_operations_analysis import Session

BASE = '/api/simulation/analysis/diagnostics'


def test_snapshot_cache_lazy_singleflight_and_ttl_detail(tmp_path, monkeypatch):
    import solutions.aam.integrated_operations.mission.operations_reports as module
    calls = []
    build = module.build_diagnostics
    def count(*args):
        calls.append(1)
        return build(*args)
    monkeypatch.setattr(module, 'build_diagnostics', count)
    session = Session(); before = copy.deepcopy(session.data); now = [0]
    reports = OperationsReports(session, OperationsRecords(tmp_path), clock=lambda: now[0])
    reports.summary(); assert not calls
    with ThreadPoolExecutor(4) as pool:
        results = list(pool.map(lambda _: reports.diagnostics(), range(4)))
    snapshot = results[0]['meta']['snapshot_id']
    assert len(calls) == session.calls == 1
    assert all(r['meta']['snapshot_id'] == snapshot for r in results)
    now[0] = 6; session.data['meta']['observed_s'] += 100
    reports.summary()
    assert reports.diagnostics_sortie('F0', snapshot_id=snapshot)['meta']['observed_s'] == 5000
    newer = reports.diagnostics()['meta']['snapshot_id']
    assert newer != snapshot
    with pytest.raises(SnapshotExpired): reports.diagnostics_export(snapshot_id=snapshot)
    session.data['meta']['scenario_id'] = 'changed'
    with pytest.raises(SnapshotExpired): reports.diagnostics_sortie('F0', snapshot_id=newer)
    assert before['events'] == session.data['events']


def test_http_validation_export_and_actual_operating_wrapper(tmp_path):
    simulation, physical = Session(), Session(); physical.selected = False
    records = OperationsRecords(tmp_path); write_operations(tmp_path/'day-1', physical.data)
    context = SimpleNamespace(scenario=simulation, physical=physical)
    reports = OperatingReports(context, records, records)
    app = FastAPI(); app.include_router(create_analysis_router(reports))
    with TestClient(app) as client:
        response = client.get(BASE); assert response.status_code == 200
        snapshot = response.json()['meta']['snapshot_id']
        detail = client.get(BASE+'/sorties/F0', params={'snapshot_id':snapshot})
        assert detail.status_code == 200
        assert detail.json()['meta']['snapshot_id'] == snapshot
        exported = client.get(BASE+'/export', params={'snapshot_id':snapshot, 'aircraft':'A0'})
        assert exported.status_code == 200
        assert exported.headers['cache-control'] == 'no-store'
        assert exported.json()['meta']['selected_sorties'] == 4
        assert client.get(BASE+'/sorties/F0?snapshot_id=expired').status_code == 409
        assert client.get(BASE+'?page_size=101').status_code == 422
        assert client.get(BASE+'?seats=0').status_code == 422
        assert client.get(BASE+'?recording=../bad').status_code == 404
        assert client.post(BASE).status_code == 405
        assert client.get(BASE+'?recording=simulation').json()['meta']['snapshot_id'] == snapshot
        physical.selected = True
        assert client.get(BASE+'/sorties/F0',params={'snapshot_id':snapshot}).status_code == 409
        observed = client.get(BASE+'?recording=physical').json()
        assert observed['meta']['source_kind'] == 'physical'
        assert observed['meta']['snapshot_id'] != snapshot
        assert client.get(BASE+'?recording=physical:day-1').json()['meta']['source_kind'] == 'physical'


def test_failed_build_recovers(tmp_path, monkeypatch):
    import solutions.aam.integrated_operations.mission.operations_reports as module
    reports = OperationsReports(Session(), OperationsRecords(tmp_path)); build = module.build_diagnostics
    def fail(*args): raise ValueError('broken')
    monkeypatch.setattr(module, 'build_diagnostics', fail)
    with pytest.raises(ValueError): reports.diagnostics()
    monkeypatch.setattr(module, 'build_diagnostics', build)
    assert reports.diagnostics()['available']

