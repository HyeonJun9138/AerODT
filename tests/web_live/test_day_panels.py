"""The panels of a playing day: one text for the browser, and nobody waits for them (bindings/played_day.cpp)."""
import json
import threading
import time

import pytest

from solutions.aam.integrated_operations.mission import operations_analysis
from solutions.aam.integrated_operations.mission.scenario_session import ScenarioSession
from test_scenario_session import CSV, make

MORE = {"source": "scenario", "source_label": "Simulation", "read_only": False}


def as_sent(answer):
    return json.dumps(answer, ensure_ascii=False, allow_nan=False, separators=(",", ":"))


@pytest.fixture
def day(tmp_path):
    session, clock = make(tmp_path)
    session.load(CSV)
    session.open_control()
    session.play()
    session.set_speed(10)
    for _ in range(9):
        clock.tick(10)
        session.tick()
    yield session, clock
    session.close()


def test_the_text_of_a_panel_is_the_answer_of_its_method(day):
    session, _ = day
    asked = [("aircraft", "A1", session.aircraft), ("aircraft", "scenario:A2", session.aircraft), ("flight", "F1", session.flight),
             ("track", "A1", session.track), ("vertiport", "VP2", session.vertiport), ("schedule", "VP1", session.vertiport_schedule)]
    for name, identifier, method in asked:
        answer = method(identifier)
        assert answer
        assert session.panel_text(name, identifier) == as_sent(answer)
        assert session.panel_text(name, identifier, MORE) == as_sent(dict(answer, **MORE))
    for name, method in (("passengers", session.passengers), ("vertiports", session.vertiport_summary),
                         ("pilots", session.pilot_operations), ("holds", session.holds)):
        assert session.panel_text(name) == as_sent(method())
    assert session.events_text(1, 3) == as_sent(session.events(1, 3)) == as_sent(session.engine.events[1:][:3])
    assert session.events(2, -1) == list(session.engine.events[2:][:-1])
    for name in ("aircraft", "flight", "track"):
        assert session.panel_text(name, "nobody") is None
    with pytest.raises(ValueError):
        session.panel_text("weather")


def test_without_a_day_there_is_nothing_to_say():
    session = ScenarioSession.bare()
    assert [session.panel_text(name, "VP1") for name in ("passengers", "vertiport", "vertiports", "schedule", "track")] == [None]*5
    assert json.loads(session.panel_text("pilots")) == session.pilot_operations() == {"schema_version": 1, "loaded": False, "aircraft": []}
    assert session.panel_text("holds") == "[]" == session.events_text()
    assert session.analysis_input() is None


def test_who_waits_for_a_panel_holds_up_no_other_thread(day):
    session, _ = day
    asked, answered, told = threading.Event(), threading.Event(), []

    def browser():
        asked.set()
        told.append(session.panel_text("passengers"))
        answered.set()
    with session._lock:
        thread = threading.Thread(target=browser)
        thread.start()
        assert asked.wait(10)
        assert not answered.wait(.1), "the day is somebody else's"
    thread.join(10)  # and this thread could run Python all the while
    assert told and json.loads(told[0])["scenario_id"] == session.scenario_id


def test_an_analysis_is_of_the_moment_it_was_taken(day):
    session, clock = day
    taken = session._take_day()
    expected = operations_analysis.capture(session.engine, session.schedule, session.scenario_id, session.name, session.state)
    clock.tick(30)
    session.tick()
    session.engine._record(session.engine.time_s, "later", next(iter(session.engine.flights.values())))
    session.events()
    assert as_sent(session._analysis_of(taken)) == as_sent(expected)
    assert len(session.analysis_input()["events"]) > len(expected["events"])


def test_an_export_that_was_overtaken_writes_nothing(day):
    session, clock = day
    recorder = session.recorder
    early, analysis = recorder.take(session.engine, session.schedule, final=False), session.analysis_input()
    clock.tick(30)
    session.tick()
    recorder.finish(session.engine, session.schedule, analysis=session.analysis_input())
    files = [(recorder.directory/name).read_bytes() for name in ("flights.csv", "holds.json", "summary.json", "operations.json")]
    recorder.write(early, analysis)
    assert recorder.finalized
    assert files == [(recorder.directory/name).read_bytes() for name in ("flights.csv", "holds.json", "summary.json", "operations.json")]


def test_the_last_analysis_of_a_day_is_not_replaced_by_an_export_that_is_still_written(day):
    session, clock = day
    recorder, begun, go_on = session.recorder, threading.Event(), threading.Event()
    write = recorder._write_files

    def slowly(facts, analysis):
        begun.set()
        assert go_on.wait(20)
        write(facts, analysis)
    recorder._write_files = slowly
    export = threading.Thread(target=session.export, args=("summary.json",))
    export.start()
    assert begun.wait(20)
    reset = threading.Thread(target=session.reset)
    reset.start()
    reset.join(.2)
    assert reset.is_alive(), "the files of the day are closed after the export"
    go_on.set()
    export.join(20), reset.join(20)
    assert not export.is_alive() and not reset.is_alive()
    assert json.loads((recorder.directory/"operations.json").read_text(encoding="utf-8"))["meta"]["state"] == "finished"


def test_a_day_that_flies_on_writes_while_it_is_exported(day):
    session, clock = day
    session.set_speed(1)
    over, problems, written = threading.Event(), [], []

    def reader():
        while not over.is_set():
            try:
                written.append(json.loads(session.export("summary.json"))["track_rows"])
            except Exception as problem:
                problems.append(problem)
                return
    readers = [threading.Thread(target=reader) for _ in range(3)]
    for thread in readers:
        thread.start()
    until = time.monotonic()+60
    ticks = 0
    while ticks < 150 or len(written) < 12 and not problems and time.monotonic() < until:
        clock.tick(2)
        session.tick()
        ticks += 1
    over.set()
    for thread in readers:
        thread.join(30)
    assert not problems and len(written) >= 12
    recorder = session.recorder
    recorder.flush()
    assert recorder.write_errors == 0
    assert len((recorder.directory/"tracks.jsonl").read_text(encoding="utf-8").splitlines()) == recorder.rows
