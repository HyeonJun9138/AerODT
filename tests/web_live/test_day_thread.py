"""The day that flies itself (played_day_thread.cpp): what the screen gets of it, how it ends, and that nothing stands still."""
import faulthandler
import json
import random
import sys
import threading
import time

import pytest

from solutions.aam.integrated_operations.mission.scenario_session import ScenarioSession
from tests.web_live.test_scenario_session import CSV, NETWORK, VERTIPORTS

BEAT_S = .02


@pytest.fixture(autouse=True)
def nobody_waits_for_ever(monkeypatch):
    """Two threads that wait for each other would hang the run: then every stack is written and the process ends."""
    monkeypatch.setenv('AERODT_DAY_THREAD', '1')
    faulthandler.dump_traceback_later(180, exit=True, file=sys.__stderr__)
    yield
    faulthandler.cancel_dump_traceback_later()


def make(directory=None, **options):
    options.setdefault('manage_process_gc', False)
    return ScenarioSession(vertiports=lambda: VERTIPORTS, network=lambda: NETWORK, directory=directory, **options)


def wait_for(what, seconds=10.):
    until = time.perf_counter() + seconds
    while not what():
        assert time.perf_counter() < until, 'it never came'
        time.sleep(.005)


def threads_of_the_day():
    return [thread for thread in threading.enumerate() if thread.name == 'played-day']


def test_it_flies_by_the_clock_on_the_wall_unless_the_setting_says_no(monkeypatch):
    own = ScenarioSession(vertiports=lambda: VERTIPORTS, network=lambda: NETWORK, now=lambda: 1000.)
    assert own.start_flying(BEAT_S) is False and not own.flying
    monkeypatch.setenv('AERODT_DAY_THREAD', '0')
    session = make()
    assert session.start_flying(BEAT_S) is False and not session.flying
    session.stop_flying()
    monkeypatch.delenv('AERODT_DAY_THREAD')
    assert session.start_flying(BEAT_S) and session.flying
    session.close(release_day=True)
    assert not session.flying


def test_whoever_brings_a_clock_of_his_own_flies_the_day_from_then_on():
    session = make()
    try:
        session.start_flying(BEAT_S)
        session.load(CSV); session.open_control(); session.play()
        with session._lock:
            with pytest.raises(RuntimeError):
                session._now = lambda: 1000.
            assert session._now is time.time and session.flying, 'refused as a whole'
        now = [time.time()]
        session._now = lambda: now[0]
        assert not session.flying and not threads_of_the_day()
        session.play()
        began = session.engine.time_s
        now[0] += .3
        epoch, entities, rate = session.advance_view()
        assert session.engine.time_s > began and entities and rate == session.speed
    finally:
        session.close(release_day=True)


def test_a_pass_of_the_collector_that_was_put_off_runs_at_the_next_pause():
    session = make(manage_process_gc=True)
    passes = []
    session.on_collect = lambda record: passes.append((record['pass'], record['reason']))
    try:
        session.start_flying(BEAT_S)
        session.load(CSV); session.open_control(); session.play(); session.set_speed(8)
        assert not session.collection_due
        session._gc_full_at -= 1000.
        session._gc_sweep_at -= 1000.
        assert session.collection_due
        session.collect_garbage()
        assert passes == [('sweep', None)] and not session.collection_due
        session.pause()
        assert session.collection_due
        with session._lock:  # nobody waits for the day to do it
            thread = threading.Thread(target=session.collect_garbage)
            thread.start(); thread.join(20)
            assert not thread.is_alive()
        assert passes[1:] == [('full', 'deferred')] and not session.collection_due
    finally:
        session.close(release_day=True)


@pytest.mark.parametrize('ending', ['pass', 'sys.exit(0)', 'session.stop_flying()'])
def test_a_process_ends_while_its_day_flies(ending):
    import subprocess
    from pathlib import Path
    root = Path(__file__).resolve().parents[2]
    story = f"""
import sys, threading, time
sys.path[:0] = [{str(root)!r}, {str(root / 'platform')!r}]
from tests.web_live.test_day_thread import make, CSV
sessions = [make(), make()]
for session in sessions:
    session.start_flying(.005)
    session.load(CSV); session.open_control(); session.play()
def ask():
    while True:
        session.status(); session.set_speed(4)
threading.Thread(target=ask, daemon=True).start()
time.sleep(.2)
print('the end', flush=True)
{ending}
"""
    done = subprocess.run([sys.executable, '-W', 'ignore', '-c', story], capture_output=True, text=True, timeout=150)
    assert done.returncode == 0 and 'the end' in done.stdout and not done.stderr, done.stderr


def test_a_process_ends_although_a_thread_that_is_gone_had_the_day():
    import subprocess
    from pathlib import Path
    root = Path(__file__).resolve().parents[2]
    story = f"""
import sys, threading, time
sys.path[:0] = [{str(root)!r}, {str(root / 'platform')!r}]
from tests.web_live.test_day_thread import make, CSV
session = make()
session.load(CSV); session.open_control(); session.play(); session.tick()
held = threading.Event()
def hold():
    with session._lock:
        held.set(); time.sleep(1000)
threading.Thread(target=hold, daemon=True).start()
held.wait()
print('the end', flush=True)
"""
    done = subprocess.run([sys.executable, '-W', 'ignore', '-c', story], capture_output=True, text=True, timeout=150)
    assert done.returncode == 0 and 'the end' in done.stdout and not done.stderr, done.stderr


def test_the_screen_gets_every_frame_in_its_order_and_forgets_a_closed_day_at_once():
    session = make()
    try:
        assert session.start_flying(BEAT_S) and session.flying
        wait_for(lambda: len(threads_of_the_day()) == 1)
        view = session.newest_view()
        assert view.epoch is None and view.entities is None and view.passed == []
        session.load(CSV)
        session.open_control()
        wait_for(lambda: session.look_at_view().epoch is not None)
        fleet = len(session.engine.aircraft)  # before it flies: then only with its lock
        session.play()
        epochs = []
        until = time.perf_counter() + 30.
        while len(set(epochs)) < 5 and time.perf_counter() < until:
            view = session.newest_view()
            epochs += [epoch for epoch, _ in view.passed]
            if view.passed:
                assert view.passed[-1][0] == view.epoch and len(view.entities) == fleet
            time.sleep(.03)
        assert epochs == sorted(epochs) and len(set(epochs)) >= 5
        assert view.rate == session.speed and not view.problem
        session.close_control()
        view = session.newest_view()
        assert view.epoch is None and view.entities is None and view.passed == [] and view.rate == 0.
    finally:
        session.close(release_day=True)
    assert not session.flying and not threads_of_the_day()


def test_a_step_that_throws_pauses_the_day_and_keeps_its_last_frame():
    session = make()
    try:
        session.start_flying(BEAT_S)
        session.load(CSV); session.open_control(); session.play()
        wait_for(lambda: session.look_at_view().rate)
        version = session._status_version

        def broken(to_s):
            raise LookupError('the step is broken')
        session.engine.advance_playback = broken
        wait_for(lambda: session.look_at_view().problem == 'LookupError')
        view = session.newest_view()
        assert session.state == 'paused' and session._status_version > version
        assert view.epoch is not None and view.entities is not None and view.rate == 0.
        assert sum('the step is broken' in note for note in view.notes) == 1
        time.sleep(1.2)
        view = session.newest_view()
        assert view.problem == 'LookupError' and view.notes == [], 'said once, and it stays until the day goes on'
        assert session.status()['state'] == 'paused'
        del session.engine.advance_playback
        session.play()
        wait_for(lambda: not session.look_at_view().problem)
        assert session.state == 'playing'
    finally:
        session.close(release_day=True)


def test_an_aircraft_that_cannot_be_written_does_not_pause_the_day():
    session = make()
    try:
        session.start_flying(BEAT_S)
        session.set_listening(True)
        session.load(CSV); session.open_control()
        states = session.engine.states
        session.engine.states = lambda: [dict(row, pitch_deg=float('nan')) for row in states()]
        session.play()
        wait_for(lambda: len(session.look_at_view().passed) > 3)
        assert session.state == 'playing' and not session.look_at_view().problem
    finally:
        session.close(release_day=True)


def test_the_pace_hears_what_a_heartbeat_costs():
    session = make()
    try:
        session.start_flying(BEAT_S)
        session.load(CSV); session.open_control(); session.play()
        # Told by the thread itself: nobody calls note_heartbeat, and what somebody says is not heard.
        session.note_heartbeat(5.)
        wait_for(lambda: (session._numbers() or {}).get('capacity_x') is not None, 30.)
        assert session._numbers()['capacity_x'] > 1 and session.speed == session.requested_speed
    finally:
        session.close(release_day=True)


def test_poses_and_advice_go_on_while_nobody_calls_the_day():
    session = make()
    try:
        session.start_flying(BEAT_S)
        session.load(CSV); session.open_control()
        pumped = []
        original = session._pump_manual
        session._pump_manual = lambda: (pumped.append(True), original())[1]
        time.sleep(.2)
        assert pumped == [], 'nobody flies by hand: Python is not asked'
        assert session.place_manual('A1', latitude=37.5, longitude=127., altitude=100.)
        wait_for(lambda: not session._manual_poses)
        assert len(pumped) == 1
        session._manual_watch.add('A1')
        session._advice_now = lambda aircraft_id: {'told': time.time()}
        session.manual_work()
        wait_for(lambda: session.manual_advice('A1') is not None)
        first = session.manual_advice('A1')['told']
        wait_for(lambda: session.manual_advice('A1')['told'] > first + .9)
    finally:
        session.close(release_day=True)


def test_it_rings_after_every_heartbeat_of_a_day_that_shows():
    import socket
    session = make()
    ear, hammer = socket.socketpair()
    ear.settimeout(5); hammer.setblocking(False)
    try:
        session.set_bell(hammer.fileno())
        session.start_flying(BEAT_S)
        session.load(CSV)
        ear.setblocking(False)
        time.sleep(.1)
        try:
            ear.recv(4096)  # the day that was put on
        except BlockingIOError:
            pass
        ear.settimeout(5)
        session.open_control(); session.play()
        for _ in range(5):
            assert ear.recv(1)
        session.set_bell(None)
        ear.setblocking(False)
        try:
            while ear.recv(4096):
                pass
        except BlockingIOError:
            pass
        time.sleep(.1)
        with pytest.raises(BlockingIOError):
            ear.recv(1)
    finally:
        session.close(release_day=True)
        ear.close(); hammer.close()


def test_whoever_has_the_day_cannot_wait_for_its_end():
    session = make()
    try:
        session.start_flying(BEAT_S)
        with session._lock:
            with pytest.raises(RuntimeError):
                session.stop_flying()
        ends = [threading.Thread(target=session.stop_flying) for _ in range(4)]
        for thread in ends:
            thread.start()
        for thread in ends:
            thread.join(10)
            assert not thread.is_alive()
        assert not session.flying
    finally:
        session.close(release_day=True)


@pytest.mark.parametrize('count', [2, 16])
def test_sessions_beside_each_other_open_play_and_close_at_random_moments(count):
    failures = []

    def live(seed):
        dice = random.Random(seed)
        try:
            for _ in range(2):
                session = make()
                session.start_flying(BEAT_S)
                session.load(CSV)
                time.sleep(dice.uniform(0, .05))
                session.open_control(); session.play(); session.set_speed(dice.choice((1, 4, 8)))
                time.sleep(dice.uniform(0, .3))
                if dice.random() < .5:
                    session.close_control()
                session.close(release_day=dice.random() < .5)
        except Exception as error:  # noqa: BLE001 - shown by the test
            failures.append(repr(error))
    threads = [threading.Thread(target=live, args=(number,)) for number in range(count)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join(120)
        assert not thread.is_alive()
    assert failures == [] and not threads_of_the_day()


def test_commands_and_panels_from_eight_threads_beside_busy_ones(tmp_path):
    session = make(tmp_path)
    end, failures, longest = time.perf_counter() + 10., [], {}
    try:
        session.start_flying(BEAT_S)
        session.load(CSV); session.open_control(); session.play()
        original = session.tick
        session.tick = lambda limit=None: original(limit)  # through Python, as a test replaces it
        asked = {'status': session.status, 'status_now': session.status_now, 'passengers': session.passengers,
                 'pause': session.pause, 'play': session.play, 'speed': lambda: session.set_speed(random.choice((1, 4, 8))),
                 'events': session.events, 'input': lambda: session.learned_prediction_input('uam:A1'),
                 'view': session.newest_view, 'numbers': session._numbers, 'analysis': session.analysis_input}

        def work(seed):
            dice = random.Random(seed)
            while time.perf_counter() < end and not failures:
                name = dice.choice(list(asked))
                began = time.perf_counter()
                try:
                    if name in ('status_now', 'view', 'numbers'):  # these never have the day
                        asked[name]()
                        assert time.perf_counter() - began < 1., 'it waited for the day'
                        continue
                    with session._lock:
                        began = time.perf_counter()
                        asked[name]()
                except Exception as error:  # noqa: BLE001 - shown by the test
                    failures.append(f'{name}: {error!r}')
                longest[name] = max(longest.get(name, 0.), time.perf_counter() - began)

        def busy():
            while time.perf_counter() < end:
                sum(range(1000))
        threads = [threading.Thread(target=work, args=(number,)) for number in range(8)] + [
            threading.Thread(target=busy) for _ in range(3)]
        for thread in threads:
            thread.start()
        for thread in threads:
            thread.join(60)
            assert not thread.is_alive()
        print('longest that somebody had the day, in ms:', {name: round(seconds * 1000) for name, seconds in sorted(longest.items())})
        assert failures == [] and session.look_at_view().problem == ''
    finally:
        session.close(release_day=True)


def test_the_dashboard_shows_a_day_that_flies_itself(tmp_path):
    from fastapi.testclient import TestClient
    from server.web_dashboard.application import create_app
    folder = tmp_path / 'simulation'
    folder.mkdir()
    (folder / 'vertiports.json').write_text(json.dumps({'schema_version': 1, 'vertiports': VERTIPORTS}), encoding='utf-8')
    app = create_app({'workspace_directory': str(tmp_path), 'cache_directory': str(tmp_path),
                      'tick_seconds': .05, 'stream_seconds': .05}, sources=[])
    with TestClient(app) as client:
        session = app.state.scenario_session
        assert session.flying

        def snapshot():
            return client.get('/api/live/snapshot').json()

        def problems():
            return [source['message'] for source in snapshot()['sources'] if '비행계획 재생 오류' in (source.get('message') or '')]
        session.load(CSV); session.open_control(); session.play()
        wait_for(lambda: any(entity['source'] == 'scenario' for entity in snapshot()['entities']))
        first = snapshot()['state_time']
        wait_for(lambda: snapshot()['state_time'] > first + .3)

        def broken(to_s):
            raise LookupError('the step is broken')
        session.engine.advance_playback = broken
        wait_for(problems)
        assert problems() == ['비행계획 재생 오류 (LookupError)'] and session.state == 'paused'
        assert any(entity['source'] == 'scenario' for entity in snapshot()['entities']), 'the last frame stays on the map'
        del session.engine.advance_playback
        session.play()
        wait_for(lambda: not problems())
        assert client.post('/api/simulation/scenario/control', json={'action': 'close_control'}).status_code == 200
        wait_for(lambda: all(entity['source'] != 'scenario' for entity in snapshot()['entities']))
    assert not threads_of_the_day() and not session.flying


@pytest.mark.parametrize('later', [False, True], ids=['day of today', 'day still to come'])
def test_a_satellite_page_beside_a_flown_day_keeps_the_sky_of_now(tmp_path, later):
    from fastapi.testclient import TestClient
    from server.web_dashboard.fixture_source import SatelliteFixture
    from server.web_dashboard.application import SourceBinding, create_app
    folder = tmp_path / 'simulation'
    folder.mkdir()
    (folder / 'vertiports.json').write_text(json.dumps({'schema_version': 1, 'vertiports': VERTIPORTS}), encoding='utf-8')
    (tmp_path / 'settings').mkdir()
    (tmp_path / 'settings/sources.json').write_text(json.dumps({'schema_version': 1, 'sources': {'satellite': {'follow_view': False}}}), encoding='utf-8')
    fixture = SatelliteFixture(count=40)
    app = create_app({'workspace_directory': str(tmp_path), 'cache_directory': str(tmp_path), 'tick_seconds': .05, 'stream_seconds': .05},
                     sources=[SourceBinding('fixture_satellites', 'celestrak_gp', fixture.fetch, 7200, provenance='fixture')])
    with TestClient(app) as client:
        session = app.state.scenario_session
        session.load(CSV.replace('2026-10-10', '2090-10-10') if later else CSV)
        session.open_control(); session.play()

        def snapshot(scope=''):
            return client.get('/api/live/snapshot' + scope).json()
        wait_for(lambda: any(entity['source'] == 'scenario' for entity in snapshot()['entities']))
        assert snapshot('?scope=satellite')['entities'] == [], 'nobody watches the sky: it is not worked out'
        with client.websocket_connect('/ws/live?scope=satellite') as page:
            frames = [page.receive_json()]
            while not frames[-1]['entities'] and len(frames) < 20:
                frames.append(page.receive_json())
            shown = frames[-1]
            assert {entity['kind'] for entity in shown['entities']} == {'satellite'} and shown['detail']['satellite']['total'] == 40
            assert abs(shown['state_time'] - time.time()) < 5 and 'clock_rate' not in shown, 'real time beside the clock of the day'
            assert all(frame['epoch'] == shown['epoch'] and frame['state_time'] <= shown['state_time'] for frame in frames), \
                'a page keeps the latest time it was told: an answer with the clock of a later day would shut the sky out'
            # The wire and the sky are both renewed once a second, not in step: one instant can come twice, never an earlier one.
            times = [shown['state_time']]
            while times[-1] == times[0] and len(times) < 10:
                later = page.receive_json()
                assert later['epoch'] == shown['epoch'] and later['state_time'] >= times[-1]
                times.append(later['state_time'])
            assert times[-1] > times[0]
            path = client.get('/api/live/trajectory/' + shown['entities'][0]['entity_id'])
            assert path.status_code == 200 and path.json()['entity_id'] == shown['entities'][0]['entity_id']
            day = snapshot('?scope=uam')
            assert day['entities'] and all(entity['kind'] != 'satellite' for entity in snapshot()['entities']), 'the day is as it was'
            assert abs(day['state_time'] - session.epoch_time()) < 5
            assert session.state == 'playing'
        wait_for(lambda: snapshot('?scope=satellite')['entities'] == [])
        assert client.post('/api/simulation/scenario/control', json={'action': 'close_control'}).status_code == 200
        with client.websocket_connect('/ws/live?scope=satellite') as page:
            for _ in range(20):
                shown = page.receive_json()
                if shown['entities']:
                    break
            assert len(shown['entities']) == 40
