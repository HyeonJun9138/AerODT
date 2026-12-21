"""What the live session does around the day, and that none of it changes the day.

A heartbeat's cost said where it went (AERODT_HEARTBEAT_TIMING=1); the
collector's long pass kept out of a fast day; one read of the fleet per
heartbeat shared by the track and the wire; a status poll that does not wait
behind the physics; and an analysis capture that holds the day's lock only for
what the tick moves. Each answer is the one the day gave before.
"""
import gc
import json
import threading
import time

import pytest

from solutions.aam.integrated_operations.mission import operations_analysis
from solutions.aam.integrated_operations.mission import scenario_session as session_module
from tests.web_live.test_scenario_session import CSV, client, make


def playing(tmp_path, speed=8):
    session, clock = make(tmp_path)
    session.load(CSV)
    session.open_control()
    session.set_speed(speed)
    session.play()
    return session, clock


# ---- where a heartbeat went (C1) ---------------------------------------------
def test_heartbeat_timing_is_off_unless_asked_for(tmp_path, monkeypatch):
    monkeypatch.delenv("AERODT_HEARTBEAT_TIMING", raising=False)
    callbacks = list(gc.callbacks)
    session, clock = playing(tmp_path)
    try:
        clock.tick(.125)
        session.advance_view()
        assert session.timing is None and session.recorder.timing is None
        assert gc.callbacks == callbacks
    finally:
        session.close()


def test_heartbeat_timing_says_where_each_heartbeat_went_and_starts_again(tmp_path, monkeypatch):
    monkeypatch.setenv("AERODT_HEARTBEAT_TIMING", "1")
    session, clock = playing(tmp_path)
    try:
        start = session.engine.time_s
        # x8: a whole 1.0 s slice per heartbeat; the late one is held to a slice.
        for gap in (.125, .125, .3):
            clock.tick(gap)
            session.advance_view()
        session.status()
        session.recorder._wait()
        taken = session.timing.take()
        rows = taken["rows"]
        for name in ("view.lock_wait", "view.tick", "view.entities", "view.status", "tick.housekeeping",
                     "tick.engine", "tick.record", "record.states", "recorder.writer",
                     "lock.status.wait", "lock.status.hold"):
            assert name in rows, name
            count, total, longest = rows[name]
            assert count >= 1 and total >= 0 and longest >= 0
        assert session.engine.time_s - start == pytest.approx(3.0)
        assert rows["engine.steps"][0] == 15 and "engine.partial_steps" not in rows
        assert rows["engine.simulated"][1] == pytest.approx(3000.0), "its total is simulated ms"
        assert rows["view.tick"][0] == 3
        assert taken["notes"]["time_s"] == round(session.engine.time_s, 1)
        assert "view.tick" not in session.timing.take()["rows"], "each second starts afresh"
    finally:
        session.timing.close()
        session.close()


def test_the_dashboard_writes_one_timing_line_a_second_only_when_asked(tmp_path, monkeypatch):
    from fastapi.testclient import TestClient
    from user_application.apps.web_dashboard.application import create_app

    def heartbeat_lines(workspace, enabled):
        if enabled:
            monkeypatch.setenv("AERODT_HEARTBEAT_TIMING", "1")
        else:
            monkeypatch.delenv("AERODT_HEARTBEAT_TIMING", raising=False)
        app = create_app({"cache_directory": str(workspace), "workspace_directory": str(workspace),
                          "tick_seconds": .05}, sources=[])
        with TestClient(app):
            assert app.state.scenario_session.on_collect is not None, "collector passes go to the run log"
            time.sleep(2.3)
        if app.state.scenario_session.timing is not None:
            app.state.scenario_session.timing.close()
        events = next((workspace / "logs/runs").glob("*/events.jsonl")).read_text(encoding="utf-8")
        return [json.loads(line) for line in events.splitlines() if '"heartbeat_timing"' in line]

    assert heartbeat_lines(tmp_path / "off", False) == []
    lines = heartbeat_lines(tmp_path / "on", True)
    assert lines, "a line a second while asked"
    rows = lines[-1]["data"]["rows"]
    assert {"app.update_once", "app.advance_view_call", "app.commit", "app.risk", "app.publish",
            "view.tick"} <= set(rows)


# ---- the collector's full pass at speed (C2) -----------------------------------
@pytest.fixture
def collector(monkeypatch):
    wall = [1000.0]
    calls = []
    monkeypatch.setattr(session_module.time, "monotonic", lambda: wall[0])
    monkeypatch.setattr(session_module.gc, "collect", lambda *a, **k: calls.append("collect") or 7)
    monkeypatch.setattr(session_module.gc, "freeze", lambda: calls.append("freeze"))
    monkeypatch.setattr(session_module.gc, "unfreeze", lambda: calls.append("unfreeze"))
    return wall, calls


def test_a_fast_day_puts_the_full_pass_off_until_it_pauses(tmp_path, collector):
    wall, calls = collector
    passes = []
    session, clock = playing(tmp_path)
    session.on_collect = passes.append
    try:
        calls.clear()
        wall[0] += session_module.GC_FULL_S
        clock.tick(.125)
        session.tick()
        assert calls == ["collect", "freeze"], "due, but at x8 only the sweep runs"
        assert passes[-1]["pass"] == "sweep" and passes[-1]["ms"] >= 0
        calls.clear()
        wall[0] += session_module.GC_SWEEP_S
        clock.tick(.125)
        session.tick()
        assert calls == ["collect", "freeze"], "still only the half-minute sweep"
        session.pause()
        calls.clear()
        session.tick()
        assert calls == ["unfreeze", "collect", "freeze"], "the paused day runs the pass it put off"
        assert passes[-1] == {**passes[-1], "pass": "full", "reason": "deferred", "state": "paused",
                              "unreachable": 7}
        calls.clear()
        session.tick()
        assert calls == [], "and not again until it is due"
    finally:
        session.close()


def test_a_fast_day_still_runs_the_full_pass_after_an_hour(tmp_path, collector):
    wall, calls = collector
    passes = []
    session, clock = playing(tmp_path)
    session.on_collect = passes.append
    try:
        wall[0] += session_module.GC_FULL_DEFER_LIMIT_S - 1
        clock.tick(.125)
        session.tick()
        assert passes[-1]["pass"] == "sweep", "due for most of an hour and still put off"
        wall[0] += 1
        calls.clear()
        clock.tick(.125)
        session.tick()
        assert calls == ["unfreeze", "collect", "freeze"]
        assert passes[-1]["pass"] == "full" and passes[-1]["reason"] == "limit" and passes[-1]["state"] == "playing"
    finally:
        session.close()


def test_a_day_below_x4_keeps_the_quarter_hour_pass(tmp_path, collector):
    wall, calls = collector
    passes = []
    session, clock = playing(tmp_path, speed=2)
    session.on_collect = passes.append
    try:
        calls.clear()
        wall[0] += session_module.GC_FULL_S
        clock.tick(.5)
        session.tick()
        assert calls == ["unfreeze", "collect", "freeze"] and passes[-1]["reason"] == "due"
    finally:
        session.close()


# ---- one read of the fleet per heartbeat (C3) ----------------------------------
def test_one_read_of_the_fleet_serves_the_track_and_the_wire(tmp_path):
    session, clock = playing(tmp_path)
    try:
        reads, written = [], []
        original = session.engine.states
        session.engine.states = lambda: reads.append(1) or original()
        track = session.recorder.track
        session.recorder.track = lambda moment, states: written.append(states) or track(moment, states)
        clock.tick(.125)
        epoch, entities, rate = session.advance_view()
        assert len(reads) == 1 and len(written) == 1, "a recorded heartbeat reads the fleet once"
        assert entities == session.entities(), "the wire is what a fresh read gives"
        assert entities == session._entities_from(written[0], epoch)
        assert session._view_states is None, "nothing of this heartbeat is left for another"
        reads.clear()
        clock.tick(.01)  # .08 s of day: not yet a track row
        session.advance_view()
        assert len(reads) == 1
    finally:
        session.close()


def test_a_heartbeat_without_its_own_track_reads_the_fleet_afresh(tmp_path):
    session, clock = playing(tmp_path)
    try:
        clock.tick(.125)
        session.advance_view()
        session.pause()
        session._view_states = [{"left": "over"}]  # whatever an earlier tick left behind
        epoch, entities, rate = session.advance_view()
        assert rate == 0.0 and entities == session.entities()
    finally:
        session.close()


# ---- the status a poll reads without the lock (C4) -------------------------------
def test_a_status_poll_does_not_wait_behind_a_heartbeat(tmp_path):
    session, clock = playing(tmp_path)
    try:
        clock.tick(.125)
        session.advance_view()
        expected = session.status()
        held, release = threading.Event(), threading.Event()

        def heartbeat():
            with session._lock:
                held.set()
                release.wait(5)
        worker = threading.Thread(target=heartbeat)
        worker.start()
        assert held.wait(5)
        try:
            began = time.perf_counter()
            answer = session.status_now()
            assert time.perf_counter() - began < .5
        finally:
            release.set()
            worker.join()
        assert answer == expected and list(answer) == list(expected)
        answer["recording"]["rows"] = -1
        assert session.status_now() == expected, "every poll gets its own copy"
    finally:
        session.close()


def test_every_tick_that_moves_the_day_refreshes_the_status(tmp_path):
    session, clock = playing(tmp_path)
    try:
        for gap in (.125, .2, .05):
            clock.tick(gap)
            session.advance_view()
            assert session.status_now() == session.status()
        clock.tick(.125)
        session.tick()  # whoever ticks, the poll sees the day as the tick left it
        assert session.status_now()["time_s"] == session.status()["time_s"]
    finally:
        session.close()


def test_a_change_under_way_is_answered_by_the_locked_status(tmp_path):
    session, clock = playing(tmp_path)
    try:
        clock.tick(.125)
        session.advance_view()
        assert session.status_now() is not None
        session.release_manual()  # a change not answered with a status
        assert session.status_now() is None, "the caller falls back to status()"
        session.status()
        assert session.status_now() is not None
        session._status_version += 1  # a change begun, as pause/stop/set_speed do on entry,
        clock.tick(.125)
        session.tick()  # that ticks on its way (a rehearsal day does)
        assert session.status_now() is None, "a tick inside a change does not answer for it"
        session.status()
        session.pause()
        assert session.status_now()["state"] == "paused"
        session.custody.clear()
        assert session.status_now()["twin_holder"] is None, "who holds the twin is read now"
        session.custody.take("day")
    finally:
        session.close()


def test_a_nested_change_never_hands_out_its_half_way_status(tmp_path):
    # close_control stops the day (stop() answers with its own status) and then
    # goes on: the engine closes, the console shuts, custody is cleared. A poll
    # in between must not be handed stop()'s answer (console still open, nobody
    # holding the twin), a state that never existed; it waits for the lock.
    session, clock = playing(tmp_path)
    try:
        clock.tick(.125)
        session.advance_view()
        seen = []
        engine_close = session.engine.close
        def close_engine():
            seen.append(session.status_now())
            return engine_close()
        session.engine.close = close_engine
        session.close_control()
        assert seen == [None], "after the nested stop() the poll falls back to status()"
        assert session.status_now()["control_open"] is False
        # open_control on a finished day resets it (reset() answers too) and
        # then takes custody and opens the console.
        session.load(CSV)
        session.open_control()
        session.play()
        session.state = session_module.FINISHED
        session.status()
        take = session.custody.take
        def taking(holder):
            seen.append(session.status_now())
            return take(holder)
        session.custody.take = taking
        session.close_control()
        session.status()
        seen.clear()
        session.state = session_module.FINISHED
        session.open_control()
        assert seen == [None], "after the nested reset() the poll falls back to status()"
        assert session.status_now()["control_open"] is True
    finally:
        session.close()


def test_closing_the_session_lets_go_of_the_collector_and_its_record_is_bounded(tmp_path, monkeypatch):
    monkeypatch.setenv("AERODT_HEARTBEAT_TIMING", "1")
    session, clock = playing(tmp_path)
    timing = session.timing
    assert timing._collector in gc.callbacks
    for generation in range(6000):  # passes nobody takes (a tool, a test)
        timing._collector("start", {"generation": generation % 3})
        timing._collector("stop", {"generation": generation % 3})
    assert len(timing._collections) == timing._collections.maxlen == 4096
    taken = timing.take()
    assert sum(count for name, (count, _, _) in taken["rows"].items() if name.startswith("gc.")) == 4096
    assert len(timing._collections) == 0 and timing._collections.maxlen == 4096
    session.close()
    assert timing._collector not in gc.callbacks


def test_the_status_route_answers_what_status_answers(tmp_path):
    api, session, clock = client(tmp_path)
    try:
        api.post("/api/simulation/scenario", content=CSV.encode("utf-8"), headers={"content-type": "text/csv"})
        api.post("/api/simulation/scenario/control", json={"action": "play", "speed": 8})
        clock.tick(.125)
        session.advance_view()
        assert api.get("/api/simulation/scenario/status").content == json.dumps(
            session.status(), ensure_ascii=False, allow_nan=False, separators=(",", ":")).encode("utf-8")
    finally:
        session.close()


# ---- the analysis capture's hold of the lock (step 6) ----------------------------
def test_the_analysis_capture_copies_the_history_after_letting_go_of_the_lock(tmp_path, monkeypatch):
    session, clock = playing(tmp_path)
    try:
        for _ in range(150):  # two and a half minutes of the day: departures under way
            clock.tick(.125)
            session.advance_view()
        history = session._operations_history.observe(session.engine.events)
        assert history, "the day has events to copy"
        expected = operations_analysis.capture(session.engine, session.schedule, session.scenario_id,
                                               session.name, session.state, history)
        held, original = [], operations_analysis._own_event

        def copy_event(event):
            held.append(session._lock._is_owned())
            if len(held) == 1:
                # A heartbeat that adds to the history meanwhile changes nothing here.
                history.append({"kind": "later", "flight_id": None})
            return original(event)
        monkeypatch.setattr(operations_analysis, "_own_event", copy_event)
        got = session.analysis_input()
        assert held and not any(held), "the copies are made without the day's lock"
        assert repr(got) == repr(expected) and list(got) == list(expected)
        assert got["events"] is not expected["events"] and got["events"][0] is not history[0]
    finally:
        session.close()
