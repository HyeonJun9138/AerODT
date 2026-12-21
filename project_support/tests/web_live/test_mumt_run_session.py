"""MUMT 임무 수행 in the dashboard (session.py) and its API (run_routes.py): what can be carried out,
loading it, pacing the run, and the controls that stood for DSS_KU's 0903 and 0803. The run
itself is replaced by a stand-in that records what it was asked to do."""
import asyncio
import json
from pathlib import Path

import pytest

from data.simulation.mumt_mission_records import MumtMissionRecords
from user_application.apps.web_dashboard.domains.mumt.planning import MumtPlanning
from user_application.apps.web_dashboard.domains.mumt.session import CachedGround, MumtSession, plan_view

ROOT = Path(__file__).resolve().parents[3]
EXAMPLES = ROOT / 'data/simulation/examples/mumt'


class StandInRun:
    """The run's API (digital_twin/runtime/mumt/run.py), counting what it is asked."""
    STEP_S = 1.0 / 15.0

    def __init__(self, ground=None, **_):
        self.ground, self.steps, self.advanced, self.resets = ground, 0, 0, 0
        self.loaded = None

    def load(self, payload, *, name='', targets=()):
        self.loaded = {'payload': payload, 'name': name, 'targets': list(targets)}

    @property
    def sim_time_s(self):
        return self.steps * self.STEP_S

    @property
    def finished(self):
        return self.steps >= 600

    def step(self):
        self.steps += 1

    def next_mission(self, aircraft_id=None):
        self.advanced += 1
        return 6

    def reset(self):
        self.steps, self.resets = 0, self.resets + 1

    def snapshot(self):
        return {'simTimeS': self.sim_time_s, 'finished': self.finished, 'currentInputMissionID': 1, 'inputMissionIDs': [1, 2],
                'agentStateList': [{'aircraftID': 4, 'isUnmanned': True, 'coordinate': {'latitude': 38.0, 'longitude': 127.4, 'altitude': 1200}}],
                'targetList': []}


def session(tmp_path, runs=None, ground=lambda lat, lon: 200.0, examples=EXAMPLES):
    planning = MumtPlanning(MumtMissionRecords(tmp_path / 'workspace', examples=examples))
    return MumtSession(planning, runs or tmp_path / 'runs', ground=ground, run_factory=StandInRun)


def examples_with_an_enemy(tmp_path):
    """The Type 3 example with one tank placed in its first area mission."""
    folder = tmp_path / 'examples' / 'Type3_Test_1'
    folder.mkdir(parents=True)
    for document in (EXAMPLES / 'Type3_Test_1').iterdir():
        (folder / document.name).write_bytes(document.read_bytes())
    target_file = folder / 'TargetInfo_Type3_Test_1.json'
    info = json.loads(target_file.read_text(encoding='utf-8'))
    info['targetList'] = [{'targetID': 1, 'targetType': 1, 'inputMissionID': 4,
                           'location': {'latitude': 38.05, 'longitude': 127.4, 'altitude': 300}}]
    target_file.write_text(json.dumps(info), encoding='utf-8')
    return tmp_path / 'examples'


def dss_ku_folder(base):
    """The smallest DSS_KU run folder: one UAV route of one input mission."""
    def write(path, value):
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(json.dumps(value), encoding='utf-8')
    sbc3 = base / 'SBC3'
    write(sbc3 / 'MissionPlan/700000001.json', {'missionPlanID': 700000001, 'inputMissionPackageID': 5,
                                                'aircraftList': [{'aircraftID': 4, 'individualMissionPackageID': 804}]})
    write(sbc3 / 'IndividualMissionPlan/804.json', {'individualMissionPackageID': 804, 'aircraftID': 4, 'individualMissionList': [
        {'individualMissionID': 41, 'relatedMission': {'inputMissionID': 1}, 'pathID': 4001}]})
    write(sbc3 / 'FlightPath/4001.json', {'pathID': 4001, 'aircraftID': 4, 'waypointList': [
        {'waypointID': 1, 'coordinate': {'latitude': 38.0, 'longitude': 127.4, 'altitude': 1200}, 'nextWaypointID': 2},
        {'waypointID': 2, 'coordinate': {'latitude': 38.05, 'longitude': 127.45, 'altitude': 1200}, 'nextWaypointID': 0}]})
    write(sbc3 / 'InputMissionPlan/5.json', {'inputMissionPackageID': 5, 'inputMissionList': [{'inputMissionID': 1, 'inputMissionType': 2,
        'missionDetail': {'areaList': [{'isHole': False, 'coordinateList': [
            {'latitude': 38.0, 'longitude': 127.4}, {'latitude': 38.0, 'longitude': 127.5}, {'latitude': 38.1, 'longitude': 127.5}]}]}}]})
    write(sbc3 / 'DSS_Internal/targetInfo.json', {'targetList': {'1': {'targetID': 1, 'targetType': 2}}})
    return base


def test_examples_saved_plans_and_dss_ku_runs_can_be_carried_out(tmp_path):
    dss_ku_folder(tmp_path / 'runs' / 'scenario_a')
    (tmp_path / 'runs' / 'not_a_run').mkdir(parents=True)
    sources = session(tmp_path).sources()['sources']
    kinds = {(source['kind'], source['name']) for source in sources}
    assert ('example', 'Type1_Test_1') in kinds and ('run', 'scenario_a') in kinds
    assert not any(source['name'] == 'not_a_run' for source in sources), 'a folder without a mission plan is not offered'


def test_a_plan_is_routed_by_the_standin_planner_and_its_enemy_comes_along(tmp_path):
    s = session(tmp_path, examples=examples_with_an_enemy(tmp_path))
    status = asyncio.run(s.control('load', 'example:Type3_Test_1'))
    assert status['run']['state'] == 'ready' and status['run']['planName'] == 'Type3_Test_1'
    loaded = s.run.loaded
    assert loaded['payload']['planner'] == 'standin'
    assert [target['targetType'] for target in loaded['targets']] == [1], 'TargetInfo targets go to the run'
    plan = s.plan()
    assert plan['revision'] == status['run']['revision'] == 1
    assert {route['aircraftID'] for route in plan['routes']} == {1, 2, 3, 4, 5, 6}
    assert plan['missions'] and plan['reference']['takeOver'] and plan['reference']['rtb']
    assert all(route['unmanned'] == (route['aircraftID'] >= 4) for route in plan['routes'])


def test_a_dss_ku_run_is_carried_out_as_its_planner_wrote_it(tmp_path):
    dss_ku_folder(tmp_path / 'runs' / 'scenario_a')
    s = session(tmp_path)
    asyncio.run(s.control('load', 'run:scenario_a'))
    assert s.run.loaded['payload']['missionPlanID'] == 700000001
    assert s.run.loaded['targets'] == [{'targetID': 1, 'targetType': 2}]
    view = s.plan()
    assert [route['aircraftID'] for route in view['routes']] == [4] and len(view['routes'][0]['points']) == 2
    with pytest.raises(ValueError):
        asyncio.run(s.control('load', 'run:../scenario_a'))


def test_the_run_is_paced_at_the_chosen_speed_and_controlled_like_0803(tmp_path):
    async def scenario():
        s = session(tmp_path)
        with pytest.raises(ValueError):
            await s.control('play')
        await s.control('load', 'example:Type1_Test_1')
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
        await s.control('next')
        assert s.run.advanced == 1
        await s.control('reset')
        reset = s.status()
        await s.close()
        return playing, steps, reset
    playing, steps, reset = asyncio.run(scenario())
    # 30x for about 0.4 s is about 180 steps of 1/15 s; the loop may run behind but never ahead.
    assert playing['run']['state'] == 'running' and 30 <= steps <= 200
    assert playing['agentStateList'][0]['aircraftID'] == 4 and playing['run']['inputMissionIDs'] == [1, 2]
    assert reset['run']['state'] == 'ready' and reset['run']['simTimeS'] == 0


class QuestionRun(StandInRun):
    """A run that reaches the end of mission 1 at 30 s and has UAV 5 follow target 7 from 10 s."""

    def __init__(self, ground=None, **options):
        super().__init__(ground, **options)
        self.auto_advance = options.get('auto_advance', True)
        self.mission, self.ignored, self.attacks, self.repeats = 1, set(), [], 0

    def next_mission(self, aircraft_id=None):
        self.mission += 1
        return 6

    def repeat_mission(self):
        self.repeats += 1
        self.steps = 0
        return 6

    def ignore_target(self, target_id):
        self.ignored.add(target_id)
        return True

    def assign_attack(self, aircraft_id, target_id, weapon_type=None):
        self.attacks.append((aircraft_id, target_id))
        return True

    def command(self, aircraft_id, kind):
        self.commands = [*getattr(self, 'commands', []), (aircraft_id, kind)]
        return aircraft_id in (1, 2, 3, 4, 5, 6)

    def snapshot(self):
        t = self.sim_time_s
        following = 7 if t >= 10 and 7 not in self.ignored and not self.attacks else None
        lah = lambda n, lat: {'aircraftID': n, 'isUnmanned': False, 'health': 1, 'coordinate': {'latitude': lat, 'longitude': 127.4},
                              'mannedInfo': {'weapons': {'type1': 4}}}
        return {'simTimeS': t, 'currentInputMissionID': self.mission, 'inputMissionIDs': [1, 2],
                'missionComplete': self.mission == 1 and t >= 30, 'finished': self.finished,
                'agentStateList': [lah(1, 38.05), lah(2, 38.2), lah(3, 38.1),
                                   {'aircraftID': 5, 'isUnmanned': True, 'coordinate': {'latitude': 38.0, 'longitude': 127.4},
                                    'unmannedInfo': {'targetFollowing': {'targetID': following} if following else None}}],
                'targetList': [{'targetID': 7, 'targetType': 1, 'isDestroyed': 0, 'coordinate': {'latitude': 38.05, 'longitude': 127.4}}]}


def question_session(tmp_path):
    planning = MumtPlanning(MumtMissionRecords(tmp_path / 'workspace', examples=EXAMPLES))
    return MumtSession(planning, tmp_path / 'runs', run_factory=QuestionRun)


def test_the_operator_is_asked_about_a_followed_target_while_the_run_flies_on_at_real_time(tmp_path):
    s = question_session(tmp_path)
    asyncio.run(s.control('load', 'example:Type1_Test_1'))
    asyncio.run(s.control('speed', 30))
    assert s.run.auto_advance is False, 'the operator moves the missions on'
    s.playing = True
    s._advance(15 * 20)
    status = s.status()
    prompt = status['run']['prompt']
    assert status['run']['waiting'] and prompt['kind'] == 'options' and prompt['targetID'] == 7 and prompt['trackedBy'] == 5
    assert 15.0 <= status['run']['simTimeS'] <= 16.1, 'asked about 5 s after the following began'
    attack = prompt['options'][0]
    assert attack['id'] == 'attack' and attack['recommend'] and attack['shooter'] == 3, 'the nearer wingman, never the commander'
    assert [option['name'] for option in prompt['options']] == ['공격 특화', '공격 배제', '정찰 특화']
    # The aircraft fly on: no stop, only real time while the approval is awaited (DSS_KU's hold at 1x).
    assert status['run']['holdSpeed'] == 1 and s.effective_speed() == 1
    asked = s.run.steps
    s._advance(150)
    assert s.run.steps == asked + 150, 'an open question does not stop the run'
    with pytest.raises(ValueError):
        asyncio.run(s.control('answer', {'id': prompt['id'] + 1, 'choice': 'attack'}))
    asyncio.run(s.control('answer', {'id': prompt['id'], 'choice': 'attack'}))
    assert s.run.attacks == [(3, 7)] and s.status()['run']['prompt'] is None
    assert s.effective_speed() == 30 and s.status()['run']['holdSpeed'] is None, 'answered, the chosen speed comes back'


def test_an_unanswered_approval_lets_the_speed_go_after_ten_minutes(tmp_path):
    now = [1000.0]
    planning = MumtPlanning(MumtMissionRecords(tmp_path / 'workspace', examples=EXAMPLES))
    s = MumtSession(planning, tmp_path / 'runs', run_factory=QuestionRun, clock=lambda: now[0])
    asyncio.run(s.control('load', 'example:Type1_Test_1'))
    asyncio.run(s.control('speed', 10))
    s.playing = True
    s._advance(15 * 20)
    assert s.status()['run']['prompt']['kind'] == 'options' and s.effective_speed() == 1
    now[0] += 601
    assert s.effective_speed() == 10 and s.status()['run']['prompt'] is not None, 'the question stays; the hold lets go'


def test_a_finished_mission_asks_whether_to_go_on_or_fly_it_again(tmp_path):
    s = question_session(tmp_path)
    asyncio.run(s.control('load', 'example:Type1_Test_1'))
    s.playing = True
    s._advance(15 * 20)
    first = s.status()['run']['prompt']
    asyncio.run(s.control('answer', {'id': first['id'], 'choice': 'avoid'}))
    assert s.run.ignored == {7}, '공격 배제 lets the target go'
    s._advance(15 * 40)
    prompt = s.status()['run']['prompt']
    assert prompt['kind'] == 'mission' and prompt['missionID'] == 1 and prompt['index'] == 1 and prompt['count'] == 2
    # A finished mission holds nothing: the aircraft wait at its end, flying, at the chosen speed.
    assert s.status()['run']['holdSpeed'] is None and s.effective_speed() == s.speed
    flying = s.run.steps
    s._advance(30)
    assert s.run.steps == flying + 30
    asyncio.run(s.control('answer', {'id': prompt['id'], 'choice': 'repeat'}))
    assert s.run.repeats == 1 and s.run.mission == 1
    s._advance(15 * 40)
    prompt = s.status()['run']['prompt']
    asyncio.run(s.control('answer', {'id': prompt['id'], 'choice': 'next'}))
    assert s.run.mission == 2 and s.status()['run']['prompt'] is None


def test_left_to_go_on_alone_no_one_is_asked(tmp_path):
    s = question_session(tmp_path)
    asyncio.run(s.control('load', 'example:Type1_Test_1'))
    s.playing = True
    s._advance(15 * 12)
    assert s.status()['run']['prompt'] is None
    s._advance(15 * 5)
    assert s.status()['run']['prompt']['kind'] == 'options'
    asyncio.run(s.control('mode', 'auto'))
    status = s.status()
    assert status['run']['mode'] == 'auto' and status['run']['prompt'] is None and s.run.auto_advance is True
    s._advance(15 * 30)
    assert s.run.attacks == [(3, 7)], 'the stand-in decision orders the attack itself after 20 s of following'
    with pytest.raises(ValueError):
        asyncio.run(s.control('mode', 'sometimes'))


def test_an_aircraft_takes_dss_kus_forced_commands(tmp_path):
    s = question_session(tmp_path)
    asyncio.run(s.control('load', 'example:Type1_Test_1'))
    asyncio.run(s.control('command', {'aircraft': 4, 'kind': 'hold'}))
    asyncio.run(s.control('command', {'aircraft': 4, 'kind': 'resume'}))
    assert s.run.commands == [(4, 'hold'), (4, 'resume')]
    with pytest.raises(ValueError):
        asyncio.run(s.control('command', {'aircraft': 4, 'kind': 'land'}))
    with pytest.raises(ValueError):
        asyncio.run(s.control('command', {'aircraft': 9, 'kind': 'rtb'}))


def test_the_lahs_own_model_is_served_only_when_this_computer_keeps_it(tmp_path):
    from fastapi import FastAPI
    from fastapi.testclient import TestClient
    from communication.web.domains.mumt.run_routes import create_mumt_run_router
    s = session(tmp_path)
    app = FastAPI()
    app.include_router(create_mumt_run_router(s))
    with TestClient(app) as client:
        assert client.get('/api/mumt/run/models').json()['lah'] is None, 'no file, no model: the page draws the library helicopter'
        assert client.get('/api/mumt/run/models/lah.glb').status_code == 404
        folder = tmp_path / 'models' / 'uh60_blackhawk'
        folder.mkdir(parents=True)
        (folder / 'model.glb').write_bytes(b'glTF-test')
        assert client.get('/api/mumt/run/models').json()['lah'] == '/api/mumt/run/models/lah.glb'
        served = client.get('/api/mumt/run/models/lah.glb')
        assert served.status_code == 200 and served.content == b'glTF-test' and served.headers['content-type'] == 'model/gltf-binary'
        # Only kinds are served, never a path.
        assert client.get('/api/mumt/run/models/uh60_blackhawk.glb').status_code == 404
        assert client.get('/api/mumt/run/models/..%2F..%2Fsecret.glb').status_code == 404


def test_the_ground_is_read_once_per_node_and_blended_between_them(tmp_path):
    reads = []

    def sample(lat, lon):
        reads.append((lat, lon))
        return 100.0 + lon * 10.0

    ground = CachedGround(sample)
    first = ground(38.00005, 127.00005)
    assert abs(first - (100.0 + 127.00005 * 10.0)) < 1e-6, 'a plane is reproduced exactly'
    count = len(reads)
    ground(38.00006, 127.00007)
    assert len(reads) == count, 'the same cell reads nothing new'
    assert CachedGround(lambda lat, lon: None)(38.0, 127.0) is None


def test_the_view_of_a_plan_is_plain_points(tmp_path):
    payload = {'flightPaths': [{'pathID': 11, 'aircraftID': 1, 'lahWaypointList': [
        {'coordinate': {'latitude': 38.0, 'longitude': 127.4, 'altitude': 500}}, {'coordinate': {'latitude': 'x'}}]}],
        'pathMissionIndex': {11: {'aircraftID': 1, 'inputMissionID': 3, 'order': 1}}, 'rtbCoordinateList': [{'latitude': 37.9, 'longitude': 127.3}]}
    view = plan_view(payload)
    assert view['routes'] == [{'aircraftID': 1, 'unmanned': False, 'pathID': 11, 'inputMissionID': 3, 'order': 1,
                               'points': [{'latitude': 38.0, 'longitude': 127.4, 'altitude': 500.0}]}]
    assert view['reference']['rtb'] == [{'latitude': 37.9, 'longitude': 127.3, 'altitude': None}]


def test_the_api_reads_freely_and_changes_only_from_the_dashboard(tmp_path):
    from fastapi import FastAPI
    from fastapi.testclient import TestClient
    from communication.web.domains.mumt.run_routes import create_mumt_run_router
    s = session(tmp_path)
    app = FastAPI()
    app.include_router(create_mumt_run_router(s))
    with TestClient(app) as client:
        empty = client.get('/api/mumt/run')
        assert empty.status_code == 200 and empty.json()['run']['state'] == 'empty'
        assert empty.headers['cache-control'] == 'no-store'
        assert client.post('/api/mumt/run/load', json={'value': 'example:Type1_Test_1'},
                           headers={'origin': 'http://elsewhere.example'}).status_code == 403
        assert client.post('/api/mumt/run/launch', json={}).status_code == 404
        loaded = client.post('/api/mumt/run/load', json={'value': 'example:Type1_Test_1'})
        assert loaded.status_code == 200 and loaded.json()['run']['planName'] == 'Type1_Test_1'
        assert client.post('/api/mumt/run/speed', json={'value': 4}).status_code == 400
        assert client.get('/api/mumt/run/plan').json()['routes']
        assert {source['key'] for source in client.get('/api/mumt/run/sources').json()['sources']} >= {'example:Type1_Test_1'}
