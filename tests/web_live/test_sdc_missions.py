"""Representative missions of the ISDC cluster: each story played on the twin passes its checks on
measured values, comes out the same when played again, fails the check whose rule is turned
off, and is served once as one document; with the engine pieces the missions stand on. The
위성 시뮬레이션 runs the same stories, the basic flow among them, one step at a time as they are
watched, and its record is the record of the story played at once."""
import asyncio
import json
import re
from pathlib import Path

import httpx
import pytest
from fastapi import FastAPI

from communication.web.domains.satellite.sdc_routes import create_sdc_router
from solutions.satellite.verification.runtime.run import ALERT_MB, SdcRun
from solutions.satellite.mission_simulation import missions
from solutions.satellite.mission_simulation.configuration import ISDC_CLUSTER, default_configuration
from solutions.satellite.orbit_design.analysis import analyse
from server.web_dashboard.sdc_session import SdcSession

ROOT = Path(__file__).resolve().parents[2]
FUNCTIONS_SOURCE = ROOT / 'solutions/satellite/mission_simulation/standin_functions.py'
MISSION_SIMULATION = ROOT / 'solutions/satellite/mission_simulation'
CLUSTER_SOURCE = MISSION_SIMULATION / 'src/cluster_functions.cpp'
MISSION_KEYS = ['id', 'no', 'name', 'kind', 'passed', 'start_s', 'duration_s', 'recovery_s', 'stored_mb', 'sent_mb',
                'checks', 'events', 'digest', 'same_log']
CHECKS = {'n2': ['경보가 일반 데이터보다 먼저 도착', '영상 원본은 궤도에 보관'],
          'a1': ['원본 손실 없음', '우회 전송 30 s 이내 (목표)', '해시 일치'],
          'a3': ['사본 2개 회복', '장애에서 재구성까지 60 s 이내 (목표)', '작업 중단 없음']}


@pytest.fixture(scope='module')
def document():
    return missions.run_missions()


def checks_of(entry):
    return {check['name']: check for check in entry['checks']}


def hops(played, datum):
    """Where a datum went between satellites, in the order the record has it."""
    return [(event['source'], event['target']) for event in played.run.events
            if event.get('data') == datum and event['type'] in ('data.replicated', 'data.forwarded')]


class Watching:
    """Functions that decide nothing and keep every view they were shown."""

    def __init__(self):
        self.views = []

    def decide(self, view):
        self.views.append(view)
        return []


def cluster_run(routes=True, functions=None, targets=()):
    config = default_configuration()
    config['scenario'].update(epoch_utc=missions.EPOCH_UTC, step_s=1, duration_s=600)
    config['constellation'].update(layout='orbits', orbits=[dict(orbit) for orbit in ISDC_CLUSTER])
    config['targets'] = [dict(target) for target in targets]
    return SdcRun(config, 'R', functions=functions or Watching(), routes=routes)


# ---- the document
def test_the_document_has_the_shape_the_screen_reads(document):
    assert list(document) == ['schema_version', 'model', 'epoch_utc', 'satellites', 'missions']
    assert document['schema_version'] == 1 and document['epoch_utc'] == '2027-04-05T02:00:00Z'
    assert isinstance(document['model'], str) and document['model'].startswith('기준 모사')
    assert document['satellites'] == [{'id': 'SAT-A', 'name': '위성 A'}, {'id': 'SAT-B', 'name': '위성 B'},
                                      {'id': 'SAT-C', 'name': '위성 C'}, {'id': 'SAT-D', 'name': '위성 D'}]
    assert [(m['id'], m['no'], m['name'], m['kind']) for m in document['missions']] == [
        ('n2', '정상 2', '긴급 이벤트 우선', 'normal'), ('a1', '비정상 1', '위성 간 링크 단절', 'abnormal'),
        ('a3', '비정상 3', '노드 장애', 'abnormal')]
    for entry in document['missions']:
        assert list(entry) == MISSION_KEYS
        assert [check['name'] for check in entry['checks']] == CHECKS[entry['id']]
        for check in entry['checks']:
            assert list(check) == ['name', 'passed', 'value', 'target'] and isinstance(check['passed'], bool)
            assert isinstance(check['value'], str) and check['value']
        assert entry['passed'] is all(check['passed'] for check in entry['checks'])
        assert isinstance(entry['start_s'], float) and entry['start_s'] >= 0
        assert isinstance(entry['duration_s'], float) and entry['duration_s'] > 0
        assert isinstance(entry['stored_mb'], float) and isinstance(entry['sent_mb'], float) and entry['sent_mb'] > 0
        assert isinstance(entry['events'], int) and entry['events'] > 0
        assert re.fullmatch('[0-9a-f]{64}', entry['digest']) and entry['same_log'] is True
    targets = {check['name']: check['target'] for entry in document['missions'] for check in entry['checks']}
    assert targets['우회 전송 30 s 이내 (목표)'] == '30 s 이내' and targets['장애에서 재구성까지 60 s 이내 (목표)'] == '60 s 이내'
    assert [name for name, target in targets.items() if target] == ['우회 전송 30 s 이내 (목표)', '장애에서 재구성까지 60 s 이내 (목표)']
    recovery = {entry['id']: entry['recovery_s'] for entry in document['missions']}
    assert recovery['n2'] is None and isinstance(recovery['a1'], float) and isinstance(recovery['a3'], float)
    text = json.dumps(document, ensure_ascii=False)
    assert chr(0xB7) not in text, 'lists are written with commas'
    assert json.loads(text) == document
    assert all(entry['passed'] for entry in document['missions'])


# ---- the three stories
def test_n2_the_alert_goes_down_before_the_normal_data_already_waiting(document):
    played = missions.play('n2')
    run = played.run
    alert = next(datum for datum in run.data.values() if datum['source'] is not None)
    image = run.data[alert['source']]
    waiting = [event['data'] for event in run.events if event['type'] == 'data.seeded']
    assert (image['origin'], image['target_id'], image['created_s']) == ('SAT-A', 'TG-JEJU', played.start_s + 1)
    assert (alert['priority'], alert['size_mb'], alert['origin']) == ('urgent', ALERT_MB, 'SAT-A')
    assert hops(played, alert['id']) == [('SAT-A', 'SAT-B'), ('SAT-B', 'SAT-D')]
    landed = [event['data'] for event in run.events if event['type'] == 'data.delivered']
    assert landed[0] == alert['id'] and len(waiting) == 3 and all(landed.index(d) > 0 for d in waiting)
    assert all(event['satellite'] == 'SAT-D' and event['station'] == 'GS-DAEJEON' for event in run.events
               if event['type'] == 'data.delivered')
    # D was already sending the first of them when the alert came: the alert took one step of that
    # downlink, so the first lands one second later than when the alert waits its turn.
    def landing(played_run, datum):
        return next(e['time_s'] for e in played_run.events if e['type'] == 'data.delivered' and e['data'] == datum)
    in_turn = missions.play('n2', priority=False).run
    assert landing(run, waiting[0]) == landing(in_turn, waiting[0]) + 1 > alert['delivered_s']
    assert 'SAT-A' in image['holders'], 'the original stays in orbit'
    entry = document['missions'][0]
    assert checks_of(entry)['경보가 일반 데이터보다 먼저 도착']['value'] == '경보 1번째, 일반 2~4번째'
    assert checks_of(entry)['영상 원본은 궤도에 보관']['value'] == '원본 위성 A 보관'
    assert entry['duration_s'] == alert['delivered_s'] - alert['created_s'] and entry['duration_s'] <= 10
    assert entry['sent_mb'] == round(sum(run.carried_mb.values()), 1) and run.carried_mb['ground'] >= 3 * missions.SCENE_MB


def test_a1_a_cut_link_is_gone_round_by_c_within_seconds_and_the_hash_still_matches(document):
    played = missions.play('a1')
    run = played.run
    datum = next(iter(run.data))
    cut = next(event for event in run.events if event['type'] == 'fault.injected')
    aborted = next(event for event in run.events if event['type'] == 'transfer.aborted')
    assert (cut['kind'], cut['target'], cut['duration_s']) == ('link', 'SAT-A|SAT-B', 300.0)
    assert (aborted['source'], aborted['target'], aborted['data']) == ('SAT-A', 'SAT-B', datum)
    assert aborted['time_s'] == cut['time_s'] + 1, 'told in the next step, not after the timeout'
    assert hops(played, datum) == [('SAT-A', 'SAT-C'), ('SAT-C', 'SAT-D')]
    arrival = next(event['time_s'] for event in run.events if event.get('target') == 'SAT-D')
    landed = next(event for event in run.events if event['type'] == 'data.delivered')
    assert landed['hash_match'] is True and landed['satellite'] == 'SAT-D'
    assert run.data[datum]['holders'] == ['SAT-A'], 'A kept the original all the way'
    entry = document['missions'][1]
    assert entry['recovery_s'] == arrival - cut['time_s'] <= 30
    assert entry['duration_s'] == landed['time_s'] - cut['time_s']
    assert checks_of(entry)['우회 전송 30 s 이내 (목표)']['value'] == f'{entry["recovery_s"]:g} s'
    assert checks_of(entry)['해시 일치']['value'] == f'sha256 {run.data[datum]["hash"][:8]} 일치'
    # The way round is the run's: over the links that are up, B reached by the long way.
    view = run.view('SAT-A')
    assert view['routes']['SAT-D'] == ['SAT-A', 'SAT-C', 'SAT-D'] and view['routes']['SAT-B'] == ['SAT-A', 'SAT-C', 'SAT-D', 'SAT-B']


def test_a3_the_copy_lost_with_b_is_made_again_on_d_and_b_is_left_out(document):
    played = missions.play('a3')
    run = played.run
    original = next(iter(run.data))
    failed = next(event for event in run.events if event['type'] == 'fault.injected')
    restart = next(event for event in run.events if event['type'] == 'node.restart')
    assert (failed['kind'], failed['target']) == ('node', 'SAT-B')
    assert (restart['satellite'], restart['recovered'], restart['time_s']) == ('SAT-B', False, failed['time_s'] + 10)
    assert 'SAT-B' in run.dead(), 'the restart did not bring it back'
    assert hops(played, original) == [('SAT-C', 'SAT-D')], 'from the nearest holder'
    living = [holder for holder in run.data[original]['holders'] if holder not in run.dead()]
    assert sorted(living) == ['SAT-A', 'SAT-C', 'SAT-D']
    for view in (run.view(satellite) for satellite in ('SAT-A', 'SAT-C', 'SAT-D')):
        assert all('SAT-B' not in path for path in view['routes'].values()), 'neither reached nor passed through'
    assert not [event for event in run.events if 'SAT-B' in (event.get('source'), event.get('target'), event.get('satellite'))
                and event['type'] not in ('fault.injected', 'node.restart')], 'nothing sent to it or from it'
    entry = document['missions'][2]
    copied = next(event['time_s'] for event in run.events if event['type'] == 'data.replicated' and event['data'] == original)
    assert entry['recovery_s'] == copied - failed['time_s'] <= 60
    assert checks_of(entry)['사본 2개 회복']['value'] == '사본 2개, 위성 C, 위성 D'
    assert checks_of(entry)['작업 중단 없음']['value'].startswith('손실 0건, ')
    after = [event for event in run.events if event['time_s'] > failed['time_s'] and event['type'] in ('data.analysed', 'data.delivered')]
    assert {event['type'] for event in after} == {'data.analysed', 'data.delivered'}, 'imaged, analysed and sent down after it'


def test_a_mission_played_again_gives_the_same_record(document):
    for entry in document['missions']:
        again = missions.play(entry['id'])
        assert again.digest() == entry['digest'] and again.run.event_total == entry['events']
    assert missions.run_missions() == document


def test_turning_off_the_rule_a_story_stands_on_fails_its_check():
    n2 = missions.run_mission('n2', priority=False)
    assert not n2['passed'] and [check['passed'] for check in n2['checks']] == [False, True]
    assert checks_of(n2)['경보가 일반 데이터보다 먼저 도착']['value'] == '경보 4번째, 일반 1~3번째'
    a1 = missions.run_mission('a1', reroute=False)
    assert not a1['passed'] and checks_of(a1)['원본 손실 없음']['passed']
    assert checks_of(a1)['우회 전송 30 s 이내 (목표)'] == {'name': '우회 전송 30 s 이내 (목표)', 'passed': False, 'value': '미도착',
                                                     'target': '30 s 이내'}
    assert a1['recovery_s'] is None and a1['duration_s'] is None, 'unknown, not zero'
    a3 = missions.run_mission('a3', rereplicate=False)
    assert [check['passed'] for check in a3['checks']] == [False, False, True] and a3['recovery_s'] is None
    assert checks_of(a3)['사본 2개 회복']['value'] == '사본 1개, 위성 C'
    assert all(entry['same_log'] for entry in (n2, a1, a3))
    with pytest.raises(ValueError):
        missions.play('a9')


# ---- what the engine gives the missions
def test_urgent_data_go_first_and_a_faulted_link_is_given_up_at_once():
    watching = Watching()
    run = cluster_run(functions=watching)
    first, second = (run.seed(['SAT-A'], 100.0) for _ in range(2))
    urgent = run.seed(['SAT-A'], ALERT_MB, priority='urgent')
    asked = run.apply('SAT-A', [{'command': 'send', 'data_id': d, 'to': 'SAT-B'} for d in (first, second, urgent)], 'sim')
    assert asked == {'accepted': [0, 1, 2], 'rejected': []}
    run.step()
    assert run.holdings['SAT-B'] == [urgent], 'asked last, carried first'
    assert run.carried_mb == {'isl': ALERT_MB, 'ground': 0.0}
    run.step()
    assert run.transfers[0]['data_id'] == first and run.transfers[0]['active']
    run.inject_fault('link', 'SAT-A|SAT-B', 120)
    run.step()
    aborted = [event for event in run.events if event['type'] == 'transfer.aborted']
    assert [(event['data'], event['time_s']) for event in aborted] == [(first, 3.0), (second, 3.0)]
    last = next(view for view in reversed(watching.views) if view['satellite']['id'] == 'SAT-A')
    told = [event for event in last['events'] if event['type'] == 'transfer.aborted']
    assert last['seq'] == 3 and [event['data_id'] for event in told] == [first, second]
    assert run.holdings['SAT-A'] == [first, second] and run.transfers == [], 'the sender still holds what it sent'


def test_routes_go_round_what_is_down_and_a_failed_satellite_is_left_out():
    run = cluster_run()
    run.step()
    routes = run.view('SAT-A')['routes']
    assert routes['SAT-B'] == ['SAT-A', 'SAT-B'] and len(routes['SAT-D']) == 3
    assert routes['GS-DAEJEON'] == ['SAT-A', 'GS-DAEJEON'], 'A sees 대전 itself at this epoch'
    run.inject_fault('node', 'SAT-C', 120)
    run.step()
    for satellite in ('SAT-A', 'SAT-B', 'SAT-D'):
        assert all('SAT-C' not in path for path in run.view(satellite)['routes'].values())
    assert run.view('SAT-A')['routes']['SAT-D'] == ['SAT-A', 'SAT-B', 'SAT-D']
    assert 'routes' not in cluster_run(routes=False).view('SAT-A'), 'only when the functions want them'
    with pytest.raises(ValueError):
        run.restart('SAT-A', False)
    assert run.restart('SAT-C', False) is False and 'SAT-C' in run.dead()
    assert run.restart('SAT-C', True) is True and 'SAT-C' not in run.dead() and run.counts['fault.cleared'] == 1
    run.step()
    assert run.view('SAT-A')['routes']['SAT-C'] == ['SAT-A', 'SAT-C']


def test_data_are_seeded_as_a_situation_says_and_an_alert_is_raised_by_a_verdict():
    run = cluster_run(targets=[missions.JEJU])
    for holders, size, more in ((['SAT-X'], 10, {}), ([], 10, {}), (['SAT-A', 'SAT-A'], 10, {}), (['SAT-A'], 0, {}),
                                (['SAT-A'], True, {}), (['SAT-A'], 10, {'priority': 'high'}), (['SAT-A'], 1e6, {}),
                                (['SAT-A'], 10, {'origin': 'SAT-Z'})):
        with pytest.raises(ValueError):
            run.seed(holders, size, **more)
    archived = run.seed(['SAT-A', 'SAT-C'], 150.0, delivered=True)
    assert run.datum_state(run.data[archived]) == 'delivered' and run.data[archived]['holders'] == ['SAT-A', 'SAT-C']
    run.step(frozenset(run.order))   # nobody decides: the scene of 제주 stays as it was taken
    scene = next(d for d in run.holdings['SAT-A'] if run.data[d]['target_id'] == 'TG-JEJU' and run.data[d]['scene'])
    refused = run.apply('SAT-A', [{'command': 'analyse', 'data_id': scene, 'keep': True, 'alert': 'loud'}], 'sw')
    assert refused['rejected'][0]['reason'] == 'invalid_verdict' and run.data[scene]['analysed_s'] is None
    run.apply('SAT-A', [{'command': 'analyse', 'data_id': scene, 'keep': True, 'alert': 'urgent'}], 'sw')
    alert = run.data[run.holdings['SAT-A'][-1]]
    assert (alert['source'], alert['priority'], alert['size_mb'], run.datum_state(alert)) \
        == (scene, 'urgent', ALERT_MB, 'kept')
    assert re.fullmatch('[0-9a-f]{64}', alert['hash']) and alert['hash'] != run.data[scene]['hash']
    assert [item['priority'] for item in run.view('SAT-A')['data']] == ['normal', 'normal', 'urgent']


def test_the_default_run_shows_its_functions_what_it_did_before():
    run = SdcRun(default_configuration(), 'R')
    while not run.counts['delivered']:
        run.step()
    holder = next(s for s in run.order if run.holdings[s])
    view = run.view(holder)
    assert 'routes' not in view and all(item['priority'] == 'normal' for item in view['data'])
    assert all(event['hash_match'] is True for event in run.events if event['type'] == 'data.delivered')


def test_the_cluster_rules_need_nothing_but_the_view():
    header = MISSION_SIMULATION / 'include/aerodt/solutions/satellite/mission_simulation/cluster_functions.hpp'
    included = {path: re.findall('#include ["<](.+)[">]', path.read_text(encoding='utf-8')) for path in (CLUSTER_SOURCE, header)}
    own = {path: [name for name in names if '/' in name] for path, names in included.items()}
    assert own[CLUSTER_SOURCE] == ['aerodt/solutions/satellite/mission_simulation/cluster_functions.hpp']
    assert own[header] == ['aerodt/engine/contracts/sdc.hpp'], 'the seat they fill, and no library at all'


# ---- the API
def test_the_missions_are_open_to_read_played_once_and_kept(document):
    async def run():
        calls = []

        def counted():
            calls.append(1)
            return missions.run_missions()
        session = SdcSession()
        app = FastAPI()
        app.include_router(create_sdc_router(session, analyse, FUNCTIONS_SOURCE, missions=counted))
        bare = FastAPI()
        bare.include_router(create_sdc_router(session, analyse, FUNCTIONS_SOURCE))

        def client(application):
            return httpx.AsyncClient(transport=httpx.ASGITransport(app=application, client=('192.168.0.50', 1234)),
                                     base_url='http://test')
        try:
            async with client(app) as remote:
                answers = await asyncio.gather(*(remote.get('/api/sdc/missions') for _ in range(3)))
                assert all(answer.status_code == 200 for answer in answers)
                assert all(answer.headers['cache-control'] == 'no-store' for answer in answers)
                assert all(answer.json() == document for answer in answers)
                assert (await remote.get('/api/sdc/missions', headers={'origin': 'http://elsewhere'})).json() == document
                assert len(calls) == 1, 'played once, then kept'
                assert (await remote.get('/api/sdc')).json()['run']['sequence'] == 0, 'the session run is not touched'
            async with client(bare) as remote:
                assert (await remote.get('/api/sdc/missions')).status_code == 404
        finally:
            await session.close()
    asyncio.run(run())



# ---- 위성 시뮬레이션: the stories watched one step at a time
def test_n1_the_scene_is_analysed_sent_down_by_d_and_kept_as_two_copies():
    played = missions.play('n1')
    run = played.run
    image = next(iter(run.data.values()))
    assert (image['origin'], image['target_id'], image['created_s'], image['priority']) == ('SAT-A', 'TG-JEJU', 1.0, 'normal')
    assert [event['type'] for event in run.events][:5] == ['data.captured', 'data.analysed', 'data.replicated', 'data.forwarded',
                                                           'data.delivered']
    landed = next(event for event in run.events if event['type'] == 'data.delivered')
    assert (landed['satellite'], landed['station'], landed['hash_match']) == ('SAT-D', 'GS-DAEJEON', True)
    entry = played.entry()
    assert [(check['name'], check['passed']) for check in entry['checks']] == [
        ('결과가 지상국에 도착', True), ('사본 2개 이상 유지', True), ('해시 일치', True)]
    checks = checks_of(entry)
    assert checks['결과가 지상국에 도착']['value'] == '대전 수신'
    assert checks['사본 2개 이상 유지']['value'].startswith('사본 3개, ') and '위성 A' not in checks['사본 2개 이상 유지']['value']
    assert checks['해시 일치']['value'] == f'sha256 {image["hash"][:8]} 일치'
    assert entry['duration_s'] == landed['time_s'] - image['created_s'] and entry['recovery_s'] is None
    living = [holder for holder in image['holders'] if holder != 'SAT-A']
    assert played.told_s == run.time_s and len(living) >= 2, 'told once it is down and kept in two copies'
    assert missions.play('n1').digest() == played.digest()
    assert [choice['id'] for choice in missions.choices()] == ['n1', 'n2', 'a1', 'a3']
    assert [(c['no'], c['name'], c['kind']) for c in missions.choices()][0] == ('정상 1', '기본 흐름', 'normal')
    assert list(missions.MISSIONS) == ['n2', 'a1', 'a3'], '결과 분석 judges the three representative missions'


def test_a_plan_brings_its_faults_at_their_times_and_a_check_waits_until_the_story_is_over():
    cut = missions.begin('a1')
    assert [(item['at_s'], item['kind'], item['target'], item['done_s']) for item in cut.plan] == [(3.0, 'link', 'SAT-A|SAT-B', None)]
    while cut.run.time_s < 2:
        cut.run.step()
        cut.advance()
    live = cut.live()
    assert live['plan'][0]['done'] is False and not cut.run.faults
    assert [check['status'] for check in live['checks']] == ['pass', 'waiting', 'waiting'] and live['state'] == 'running'
    cut.run.step()
    cut.advance()
    assert cut.live()['plan'][0]['done'] is True and cut.run.faults[0]['target'] == 'SAT-A|SAT-B'
    failed = missions.begin('a3')
    assert [(item['at_s'], item['kind'], item['done_s']) for item in failed.plan] == [(0.0, 'node', 0.0), (10.0, 'restart', None)]
    assert 'SAT-B' in failed.run.dead(), 'B is down from the start'
    # Without the rule a story stands on, it is not told by its horizon: then what has not come true has failed.
    stuck = missions.begin('a3', rereplicate=False)
    while not stuck.finished:
        stuck.run.step()
        stuck.advance()
    live = stuck.live()
    assert stuck.over() and not stuck.done and live['state'] == 'failed'
    assert [check['status'] for check in live['checks']] == ['fail', 'fail', 'pass']


def test_a_scenario_watched_step_by_step_gives_the_record_of_the_story_played_at_once(document):
    digests = {entry['id']: entry['digest'] for entry in document['missions']}

    async def run():
        session = SdcSession()
        try:
            for scenario in ('n1', 'n2', 'a1', 'a3'):
                status = await session.choose(scenario)
                assert (status['run']['state'], status['run']['speed'], status['scenario_run']['id']) == ('ready', 1, scenario)
                assert status['run']['scenario']['id'] == f'ISDC-{scenario.upper()}'
                assert [satellite['id'] for satellite in status['satellites']] == ['SAT-A', 'SAT-B', 'SAT-C', 'SAT-D']
                for _ in range(200):
                    status = await session.control('step', 1)
                    if status['run']['state'] == 'finished':
                        break
                story = status['scenario_run']
                assert story['state'] == 'passed' and status['run']['sim_time_s'] == story['told_s'], 'the run ends where its story is told'
                assert all(item['done'] for item in story['plan'])
                assert session.mission.digest() == missions.play(scenario).digest()
                if scenario in digests:
                    assert session.mission.digest() == digests[scenario], '결과 분석 shows the run watched here'
                assert status['notes'][-1]['message'].endswith('완주')
                with pytest.raises(ValueError):
                    await session.control('start')
        finally:
            await session.close()
    asyncio.run(run())


def test_choosing_starts_over_a_reset_keeps_the_scenario_and_free_run_is_the_configuration_applied():
    async def run():
        session = SdcSession()
        try:
            free = session.status()
            assert free['scenario_run'] is None and [c['id'] for c in free['scenarios']] == ['n1', 'n2', 'a1', 'a3']
            await session.control('step', 5)
            chosen = await session.choose('a1')
            assert chosen['run']['sequence'] == 0 and chosen['run']['id'] != free['run']['id']
            assert session.configuration() == default_configuration(), '궤도 설계 reads 자유 운용, untouched'
            await session.control('step', 4)
            again = await session.control('reset')
            assert again['scenario_run']['id'] == 'a1' and again['run']['sequence'] == 0 and again['run']['id'] != chosen['run']['id']
            assert again['scenario_run']['plan'][0]['done'] is False, 'its plan starts over with it'
            record = session.record()
            assert record['configuration']['scenario']['id'] == 'ISDC-A1' and record['scenario_run']['id'] == 'a1'
            back = await session.choose(None)
            assert back['scenario_run'] is None and back['run']['speed'] == 60 and back['run']['scenario']['id'] == 'SDC-BASELINE'
            assert session.record()['scenario_run'] is None and session.record()['configuration'] == session.configuration()
            await session.choose('n2')
            config = default_configuration()
            config['constellation'].update(planes=1, per_plane=3)
            applied = await session.configure(config)
            assert applied['scenario_run'] is None and len(applied['satellites']) == 3 and applied['run']['speed'] == 60, \
                '궤도 설계 applied is 자유 운용'
            with pytest.raises(ValueError):
                await session.choose('a9')
        finally:
            await session.close()
    asyncio.run(run())


def test_the_scenario_is_chosen_from_this_page_only_and_an_unknown_one_is_refused():
    async def run():
        session = SdcSession()
        app = FastAPI()
        app.include_router(create_sdc_router(session, analyse, FUNCTIONS_SOURCE))
        try:
            async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app, client=('192.168.0.50', 1234)),
                                         base_url='http://test') as remote:
                foreign = await remote.put('/api/sdc/scenario', json={'id': 'n2'}, headers={'origin': 'http://elsewhere'})
                assert foreign.status_code == 403 and session.mission is None
                for body in ({'id': 'a9'}, {'id': 7}):
                    refused = await remote.put('/api/sdc/scenario', json=body)
                    assert refused.status_code == 400 and refused.json()['error']
                chosen = await remote.put('/api/sdc/scenario', json={'id': 'n2'})
                assert chosen.status_code == 200 and chosen.headers['cache-control'] == 'no-store'
                assert chosen.json()['scenario_run']['id'] == 'n2' and (await remote.get('/api/sdc')).json()['scenario_run']['no'] == '정상 2'
                free = await remote.put('/api/sdc/scenario', json={'id': None})
                assert free.status_code == 200 and free.json()['scenario_run'] is None
        finally:
            await session.close()
    asyncio.run(run())
