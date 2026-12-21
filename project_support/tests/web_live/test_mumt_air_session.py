"""MUMT · FighterSim in the dashboard (air_session.py) and its API (air_routes.py): which scenarios
can be carried out, loading one, pacing the run, and who may change it. The run itself is a
stand-in that records what it was asked to do; the real one is tested in test_mumt_air.py."""
import asyncio
import json

import pytest

from user_application.apps.web_dashboard.domains.mumt.air_session import AirTeamingSession


class StandInRun:
    """The run's API (digital_twin/runtime/mumt_air/run.py), counting what it is asked."""
    STEP_S = 0.1

    def __init__(self, ground=None, *, seed=0):
        self.ground, self.steps, self.resets, self.scenario = ground, 0, 0, None

    def load(self, scenario):
        if 'aircraft' not in scenario:
            raise KeyError('aircraft')
        self.scenario = scenario

    @property
    def sim_time_s(self):
        return self.steps * self.STEP_S

    @property
    def finished(self):
        return self.steps >= 3000

    def step(self):
        self.steps += 1

    def reset(self):
        self.steps, self.resets = 0, self.resets + 1

    def snapshot(self):
        return {'simTimeS': self.sim_time_s, 'finished': self.finished,
                'scenario': {'id': self.scenario['id'], 'title': self.scenario['title'], 'summary': ''},
                'phase': {'index': 0, 'id': 'join', 'name': '집결', 'detail': ''},
                'phases': [{'id': 'join', 'name': '집결', 'state': 'active'}],
                'aircraft': [{'id': 'lead1', 'callsign': '보라매 1', 'role': 'lead', 'side': 'blue', 'latitude': 38.0, 'longitude': 127.6,
                              'altitude': 6000}],
                'threats': [{'id': 's1', 'latitude': 38.2, 'longitude': 128.0}], 'targets': [], 'jammers': [], 'shots': [],
                'bearings': [], 'events': [], 'metrics': {}}


def write_scenarios(folder):
    folder.mkdir(parents=True, exist_ok=True)
    for name, order in (('air_defense_breakthrough', 1), ('sky_patrol', 2)):
        (folder / f'{name}.json').write_text(json.dumps({'id': name, 'title': f'{name} 제목', 'summary': '요약', 'order': order,
                                                         'aircraft': []}), encoding='utf-8')
    (folder / 'broken.json').write_text('{', encoding='utf-8')
    (folder / 'no_aircraft.json').write_text(json.dumps({'id': 'no_aircraft', 'title': '기체 없음', 'order': 9}), encoding='utf-8')
    return folder


def session(tmp_path, **options):
    return AirTeamingSession(write_scenarios(tmp_path / 'scenarios'), run_factory=StandInRun, **options)


def test_the_scenarios_are_listed_in_their_order_and_a_broken_file_is_left_out(tmp_path):
    rows = session(tmp_path).scenarios()['scenarios']
    assert [row['id'] for row in rows] == ['air_defense_breakthrough', 'sky_patrol', 'no_aircraft']
    assert rows[0]['title'] == 'air_defense_breakthrough 제목' and rows[0]['summary'] == '요약'
    assert AirTeamingSession(tmp_path / 'missing').scenarios()['scenarios'] == []


def test_a_scenario_loads_by_its_name_only(tmp_path):
    s = session(tmp_path, geoid=lambda lat, lon: 26.5, ground=lambda lat, lon: 300.0)
    assert s.status()['run']['state'] == 'empty'
    for bad in ('../air_defense_breakthrough', 'broken', 'no_aircraft', 7, None):
        with pytest.raises(ValueError):
            asyncio.run(s.control('load', bad))
    status = asyncio.run(s.control('load', 'air_defense_breakthrough'))
    run = status['run']
    assert run['state'] == 'ready' and run['scenarioID'] == 'air_defense_breakthrough' and run['revision'] == 1 and run['simTimeS'] == 0
    assert status['scenario']['title'] == 'air_defense_breakthrough 제목' and status['aircraft'][0]['callsign'] == '보라매 1'
    assert 'simTimeS' not in status, 'the clock is in the run block only'
    assert status['geoidM'] == 26.5, 'heights above sea level are lifted to the map\'s ellipsoid'
    assert s.run.ground(38.0, 127.6) == 300.0, 'the run reads the ground through the cache'
    assert asyncio.run(s.control('load', 'sky_patrol'))['run']['revision'] == 2


def test_the_run_is_paced_at_the_chosen_speed_and_stops_when_paused(tmp_path):
    async def scenario():
        s = session(tmp_path)
        with pytest.raises(ValueError):
            await s.control('play')
        await s.control('load', 'air_defense_breakthrough')
        await s.control('speed', 30)
        with pytest.raises(ValueError):
            await s.control('speed', 7)
        await s.control('play')
        await asyncio.sleep(0.45)
        playing = s.status()
        await s.control('pause')
        steps = s.run.steps
        await asyncio.sleep(0.25)
        assert s.run.steps == steps, 'paused means no steps'
        await s.control('reset')
        reset = s.status()
        await s.close()
        return playing, steps, reset
    playing, steps, reset = asyncio.run(scenario())
    # 30x for about 0.4 s is about 120 steps of 0.1 s; the loop may run behind but never ahead.
    assert playing['run']['state'] == 'running' and 20 <= steps <= 140
    assert reset['run']['state'] == 'ready' and reset['run']['simTimeS'] == 0


def test_a_finished_run_starts_again_from_the_beginning_on_play(tmp_path):
    s = session(tmp_path)
    asyncio.run(s.control('load', 'air_defense_breakthrough'))
    s.playing = True
    s._advance(3000)
    assert s.status()['run']['state'] == 'finished'

    async def again():
        status = await s.control('play')
        await s.close()
        return status
    assert asyncio.run(again())['run']['state'] == 'running' and s.run.resets == 1


def test_the_api_reads_freely_and_changes_only_from_the_dashboard(tmp_path):
    from fastapi import FastAPI
    from fastapi.testclient import TestClient
    from communication.web.domains.mumt.air_routes import create_mumt_air_router
    s = session(tmp_path)
    app = FastAPI()
    app.include_router(create_mumt_air_router(s))
    with TestClient(app) as client:
        empty = client.get('/api/mumt/air')
        assert empty.status_code == 200 and empty.json()['run']['state'] == 'empty'
        assert empty.headers['cache-control'] == 'no-store'
        assert [row['id'] for row in client.get('/api/mumt/air/scenarios').json()['scenarios']][:2] == ['air_defense_breakthrough', 'sky_patrol']
        assert client.post('/api/mumt/air/load', json={'value': 'air_defense_breakthrough'},
                           headers={'origin': 'http://elsewhere.example'}).status_code == 403
        assert client.post('/api/mumt/air/launch', json={}).status_code == 404
        assert client.post('/api/mumt/air/load', content=b'x' * 5000, headers={'content-type': 'application/json'}).status_code == 400
        loaded = client.post('/api/mumt/air/load', json={'value': 'air_defense_breakthrough'})
        assert loaded.status_code == 200 and loaded.json()['run']['scenarioID'] == 'air_defense_breakthrough'
        assert client.post('/api/mumt/air/load', json={'value': 'nowhere'}).status_code == 400
        assert client.post('/api/mumt/air/speed', json={'value': 4}).status_code == 400
        assert client.post('/api/mumt/air/speed', json={'value': 10}).json()['run']['speed'] == 10
