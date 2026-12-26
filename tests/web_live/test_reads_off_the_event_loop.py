"""Answers made from many files are read away from the loop that sends the live positions, and the catalogue of models is kept."""
import json
import os
import threading

from fastapi import FastAPI
from fastapi.testclient import TestClient
import pytest

from communication.web.domains.uam.demand_routes import create_demand_router
from communication.web.domains.uam.run_routes import create_run_router
from communication.web.live_routes import create_router
from communication.web.solution_routes import create_solution_router
from data.simulation.flight_runs import FlightRuns
from models import visual_catalog


def test_no_reader_runs_on_the_event_loop():
    threads = {}

    def reader(name, answer):
        def read(*arguments, **options):
            threads[name] = threading.get_ident()
            return answer
        return read

    class Runs:
        list = staticmethod(reader('list', []))
        get = staticmethod(reader('get', {'run_id': 'r'}))
        plan = staticmethod(reader('plan', {}))
        states = staticmethod(reader('states', [{'t': 0}]))
        delete = staticmethod(reader('delete', True))

    app = FastAPI()

    @app.get('/loop')
    async def loop():
        return threading.get_ident()

    app.include_router(create_router(lambda: '{}', reader('assets', {'assets': []})))
    app.include_router(create_solution_router(reader('solutions', {})))
    app.include_router(create_run_router(Runs()))
    app.include_router(create_demand_router(reader('vertiports', [])))
    with TestClient(app) as client:
        for path in ('/api/visual-assets', '/api/v1/solutions', '/api/simulation/runs', '/api/simulation/runs/r',
                     '/api/simulation/runs/r/states', '/api/simulation/demand/defaults'):
            assert client.get(path).status_code == 200, path
        assert client.delete('/api/simulation/runs/r').status_code == 204
        assert client.get('/loop').json() not in threads.values()
    assert set(threads) == {'list', 'get', 'plan', 'states', 'delete', 'assets', 'solutions', 'vertiports'}


@pytest.mark.parametrize('path', ['/api/simulation/runs', '/api/simulation/runs/{}', '/api/simulation/runs/{}/states'])
def test_a_run_is_not_deleted_while_its_files_are_read(tmp_path, monkeypatch, path):
    runs = FlightRuns(tmp_path)
    run_id = runs.create({'departure': {'name': 'A'}, 'arrival': {'name': 'B'}}, [{'t': 0}], {})['run_id']
    reading, go_on, events = threading.Event(), threading.Event(), []
    manifest, delete = runs._manifest, runs.delete

    def slow(name):
        with open(tmp_path / name / 'manifest.json', encoding='utf-8'):
            reading.set()
            go_on.wait(5)
            events.append('read')
        return manifest(name)

    monkeypatch.setattr(runs, '_manifest', slow)
    monkeypatch.setattr(runs, 'delete', lambda name: (events.append('deleted'), delete(name))[1])
    app = FastAPI()
    app.include_router(create_run_router(runs))
    with TestClient(app) as client:
        reader = threading.Thread(target=lambda: events.append(client.get(path.format(run_id)).status_code), daemon=True)
        reader.start()
        assert reading.wait(5)
        threading.Timer(0.3, go_on.set).start()
        assert client.delete(f'/api/simulation/runs/{run_id}').status_code == 204
        reader.join(5)
    assert events.index('read') < events.index('deleted') and 200 in events
    assert not (tmp_path / run_id).exists()


def test_a_failing_vertiport_list_leaves_a_trace_and_the_same_answer(caplog):
    def broken():
        raise OSError('deck file held open')

    answers = []
    for vertiports in (lambda: [], broken):
        app = FastAPI()
        app.include_router(create_demand_router(vertiports))
        answers.append(TestClient(app).get('/api/simulation/demand/defaults').content)
    assert answers[0] == answers[1]
    assert 'deck file held open' in caplog.text


def test_the_catalogue_is_kept_until_a_file_behind_it_changes(tmp_path):
    minute = iter(range(1, 100))

    def write(name, text):
        path = tmp_path / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(text, encoding='utf-8')
        os.utime(path, (1_700_000_000 + 60 * next(minute),) * 2)

    def asset(title):
        return json.dumps({'asset_id': 'craft', 'title': title, 'category': 'aircraft/civilian', 'rights': {'public_export': True},
                           'model': {'path': 'craft.glb'}})

    def titles():
        return [entry['title'] for entry in visual_catalog.read_visual_catalog(tmp_path)['assets']]

    write('catalog.json', json.dumps({'assets': [{'asset_id': 'craft', 'metadata': 'craft/asset.json'}]}))
    write('craft/asset.json', asset('A'))
    assert titles() == []
    write('craft/craft.glb', 'model')
    assert titles() == ['A']
    assert visual_catalog.read_visual_catalog(tmp_path) is visual_catalog.read_visual_catalog(str(tmp_path))
    write('craft/asset.json', asset('B'))
    assert titles() == ['B']
    write('procedural_catalog.json', json.dumps({'assets': [{'asset_id': 'box', 'title': 'C'}]}))
    assert titles() == ['B', 'C']
    (tmp_path / 'craft/craft.glb').unlink()
    assert titles() == ['C']
    # A time that lies ahead, from a computer whose clock is wrong, is as good a stamp as any other.
    os.utime(tmp_path / 'catalog.json', (4_000_000_000,) * 2)
    assert visual_catalog.read_visual_catalog(tmp_path) is visual_catalog.read_visual_catalog(tmp_path)
