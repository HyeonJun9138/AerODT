"""The lock of a played day (day_lock.hpp) as Python takes it, and that nothing on the event loop waits for it."""
import json
import threading
import time

import pytest

from solutions.aam.integrated_operations.mission.scenario_session import ScenarioSession
from tests.web_live.test_scenario_engine import VERTIPORTS
from tests.web_live.test_scenario_session import CSV, NETWORK, make


def held(session, begun, end):
    """A thread that has the day until `end` is set."""
    def hold():
        with session._lock:
            begun.set()
            end.wait(20)
    thread = threading.Thread(target=hold)
    thread.start()
    assert begun.wait(5)
    return thread


def test_the_lock_is_taken_twice_by_its_thread_and_given_back_as_often():
    session = ScenarioSession.bare()
    with session._lock:
        with session._lock:
            assert session._lock._is_owned()
        assert session._lock._is_owned()
        taken = []
        other = threading.Thread(target=lambda: taken.append(session._lock.acquire(blocking=False)))
        other.start(); other.join()
        assert taken == [False]
    assert not session._lock._is_owned()
    assert session._lock.acquire(blocking=False)
    session._lock.release()


def test_whoever_does_not_have_the_day_cannot_give_it_back():
    session = ScenarioSession.bare()
    with pytest.raises(RuntimeError):
        session._lock.release()
    begun, end = threading.Event(), threading.Event()
    thread = held(session, begun, end)
    try:
        with pytest.raises(RuntimeError):
            session._lock.release()
    finally:
        end.set(); thread.join()
    with session._lock:
        pass


def test_first_come_first_served():
    session = ScenarioSession.bare()
    begun, end = threading.Event(), threading.Event()
    holder = held(session, begun, end)
    order, threads = [], []
    for number in range(8):
        def take(number=number):
            with session._lock:
                order.append(number)
        threads.append(threading.Thread(target=take))
        threads[-1].start()
        time.sleep(.02)  # it stands in line now
    end.set()
    for thread in (holder, *threads):
        thread.join(5)
    assert order == list(range(8))


def test_who_waits_for_the_day_lets_other_python_threads_run():
    session = ScenarioSession.bare()
    begun, end = threading.Event(), threading.Event()
    holder = held(session, begun, end)
    # Every way into the day: the lock itself, a command, a property and a method of the C++ class.
    ways = [session._lock.acquire, session.status, lambda: setattr(session, 'speed', 2), session._begin, session.advance_view]
    threads = [threading.Thread(target=way) for way in ways[1:]]
    for thread in threads:
        thread.start()
    before, count = time.perf_counter(), 0
    while time.perf_counter() - before < .2:
        count += 1
        time.sleep(.001)
    assert count > 20 and all(thread.is_alive() for thread in threads)
    assert session.state == 'idle' and session.speed == 1, 'what is read without the lock is there'
    end.set()
    for thread in (holder, *threads):
        thread.join(5)
        assert not thread.is_alive()


def test_a_method_replaced_on_the_session_is_the_one_the_day_calls():
    session, clock = make()
    try:
        session.load(CSV); session.open_control(); session.play()
        clock.tick(1)
        slices = []
        original = session.tick
        session.tick = lambda limit=None: (slices.append(limit), original(limit))[1]
        session.advance_view()
        assert len(slices) == 1 and slices[0] > 0
        del session.tick
        clock.tick(1)
        session.advance_view()
        assert len(slices) == 1

        pumped = []
        session._pump_manual = lambda: pumped.append(True)
        clock.tick(1); session.tick()
        assert pumped == [True]
    finally:
        session.close()


@pytest.mark.parametrize('whose', ['object', 'class'])
def test_who_listens_to_the_tracks_with_his_own_function_gets_the_rows_of_the_engine(tmp_path, monkeypatch, whose):
    from solutions.aam.integrated_operations.mission.scenario_session import ScenarioRecorder
    told = []
    if whose == 'class':
        monkeypatch.setattr(ScenarioRecorder, 'track', lambda self, moment, states: told.append((moment, states)))
    session, clock = make(tmp_path)
    try:
        session.load(CSV)
        if whose == 'object':
            session.recorder.track = lambda moment, states: told.append((moment, states))
        session.play(); clock.tick(1); session.tick()
        assert told and told[-1][0] == session.engine.time_s
        assert [row['aircraft_id'] for row in told[-1][1]] == [row['aircraft_id'] for row in session.engine.states()]
    finally:
        session.close()


def test_a_step_that_puts_another_day_on_ends_the_tick():
    session, clock = make()
    try:
        session.load(CSV); session.play()
        clock.tick(1)
        other = type(session.engine)(session.schedule, vertiports=VERTIPORTS, network=NETWORK)

        advance = session.engine.advance_playback

        def replace_day(to_s):
            left = advance(to_s)
            session.engine = other
            return left
        session.engine.advance_playback = replace_day
        assert session.tick() is True
        assert session.engine is other and other.time_s == other.opens_s, 'nothing was flown or recorded of the new day'
    finally:
        session.close()


def test_what_the_event_loop_answers_does_not_wait_for_the_day(tmp_path):
    from fastapi.testclient import TestClient
    from server.web_dashboard.application import create_app
    folder = tmp_path / 'simulation'
    folder.mkdir()
    (folder / 'vertiports.json').write_text(json.dumps({'schema_version': 1, 'vertiports': VERTIPORTS}), encoding='utf-8')
    app = create_app({'workspace_directory': str(tmp_path), 'cache_directory': str(tmp_path),
                      'tick_seconds': .1, 'stream_seconds': .1}, sources=[])
    with TestClient(app) as client:
        session = app.state.scenario_session
        session.load(CSV); session.open_control()
        client.get('/api/live/snapshot')
        port = VERTIPORTS[0]['id']
        requests = [('GET', '/api/live/uam', None), ('GET', '/api/simulation/vertiports/edit-state', None),
                    ('POST', '/api/simulation/vertiports', {}), ('PUT', f'/api/simulation/vertiports/{port}', {}),
                    ('DELETE', f'/api/simulation/vertiports/{port}', None), ('GET', '/api/library/exports/vertiports', None)]
        begun, end = threading.Event(), threading.Event()
        holder = held(session, begun, end)
        asked = [threading.Thread(target=client.request, args=(method, path), kwargs={'json': body}, daemon=True)
                 for method, path, body in requests]
        try:
            for thread in asked:
                thread.start()
            # Whatever those wait for, the loop goes on answering everybody else.
            waits, until = [], time.perf_counter() + 1.
            while time.perf_counter() < until:
                before = time.perf_counter()
                assert client.get('/api/live/snapshot').status_code == 200
                waits.append(time.perf_counter() - before)
                time.sleep(.01)
        finally:
            end.set(); holder.join()
        for thread in asked:
            thread.join(10)
            assert not thread.is_alive()
        # The day was held for a second. On a computer that is very busy a single answer may take longer than usual.
        assert sorted(waits)[len(waits) // 2] < .1 and max(waits) < .5, f'the event loop stood still for {max(waits) * 1000:.0f} ms'
