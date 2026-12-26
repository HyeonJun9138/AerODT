"""A disk that takes nothing more costs rows. It never keeps a day from being put away, replaced or followed by the next."""
import io
import json
import logging
import threading
import time

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from communication.web.domains.uam.export_routes import create_export_router
from data.simulation import operations_records
from data.simulation.proximity_records import ProximityRecords
from server.web_dashboard.exports import EXPORTS, Exports
from solutions.aam.integrated_operations.mission import plan_generation
from solutions.aam.integrated_operations.mission.scenario_session import LinesOf, ScenarioRecorder
from tests.web_live.test_scenario_session import CSV, make, nothing_stays_open  # noqa: F401  a fixture of every test here

FULL = "no space left on device"


@pytest.fixture(params=["the analysis", "the distances"])
def full_disk(request, monkeypatch):
    """`full_disk()`: from now on what is written when a day ends is refused."""
    def refuse(*_args, **_named):
        raise OSError(FULL)

    def begin():
        if request.param == "the analysis":
            monkeypatch.setattr(operations_records, "write_operations", refuse)
        else:
            monkeypatch.setattr(ProximityRecords, "close", refuse)
    return begin


def flown(directory, **loaded):
    session, clock = make(directory)
    session.load(CSV, **loaded)
    session.play()
    clock.tick(65)
    session.tick()
    assert session.engine.events and not session.recorder.finalized
    return session, clock


def close_the_console(session):
    """Whoever closes it hears of the files. It is closed all the same."""
    try:
        session.close_control()
    except OSError as error:
        assert str(error) == FULL and not session.recorder.finalized
    status = session.status()
    assert status["state"] == "finished" and not status["control_open"]


def unfinished(caplog):
    return [row for row in caplog.records if row.levelno == logging.ERROR and "could not be finished" in row.getMessage()]


def test_a_day_is_put_away_although_its_end_cannot_be_written(tmp_path, full_disk, caplog):
    session, _ = flown(tmp_path)
    session.pause()
    folder = session.recorder.directory
    full_disk()
    close_the_console(session)
    session.clear()
    assert session.status()["state"] == "idle" and session.engine is None and session.recorder is None
    assert len(unfinished(caplog)) == 1 and FULL in caplog.text
    for name in ("tracks.jsonl", "events.jsonl", "diagnostics.jsonl"):
        (folder/name).rename(folder/f"{name}.moved")  # nobody holds it open any more
    session.load(CSV)
    assert session.status()["state"] == "ready"


def test_a_day_is_replaced_although_its_end_cannot_be_written(tmp_path, full_disk, caplog):
    session, _ = flown(tmp_path)
    session.pause()
    full_disk()
    close_the_console(session)
    before, prepared = session.engine, session.prepare(CSV, name="다음 계획")
    engine = prepared.engine
    session.publish(prepared)
    assert session.engine is engine is not before and prepared.engine is None
    assert session.status()["name"] == "다음 계획" and not session.recorder.finalized
    assert len(unfinished(caplog)) == 1
    session.play()
    assert session.status()["state"] == "playing"


def test_a_prepared_day_stays_with_its_owner_when_the_day_before_cannot_be_put_away(tmp_path, monkeypatch):
    session, _ = make(tmp_path)
    session.load(CSV)
    prepared = session.prepare(CSV)
    engine = prepared.engine

    def refuse():
        raise RuntimeError("the old day")
    with monkeypatch.context() as broken:
        broken.setattr(session, "_close_recorder", refuse)
        with pytest.raises(RuntimeError, match="the old day"):
            session.publish(prepared)
    assert prepared.engine is engine, "neither lost nor left open"
    session.publish(prepared)
    assert session.engine is engine


def end_of_day(session, clock):
    for aircraft in session.engine.aircraft.values():
        aircraft.next_flight = len(aircraft.flights)
    session.engine.closes_s = session.engine.time_s + .2
    session.play()
    clock.tick(1)
    return session.tick()


def test_the_next_day_begins_although_the_files_of_this_one_cannot_be_written(tmp_path, monkeypatch, full_disk, caplog):
    following = CSV.splitlines()[0] + "\n" + "F4,A2,8,6,VP2,VP1,G1,F1,G3,F2,06:31:00,06:46:00,ready,2026-10-11\n"
    asked = []

    def plan(request, *, fleet_override, **_options):
        asked.append(request["scenario_date"])
        return {"csv": following}
    monkeypatch.setattr(plan_generation, "generate", plan)
    session, clock = make(tmp_path)
    session.load(CSV, daily_request={"fleet": [], "start_minutes": 390})
    first = session.scenario_id
    for name, port, stand in (("A1", "VP1", "G2"), ("A2", "VP2", "G1")):
        session.engine.aircraft[name].vertiport, session.engine.aircraft[name].stand = port, stand
    session.engine._record(session.engine.time_s, "later", next(iter(session.engine.flights.values())))
    full_disk()
    end_of_day(session, clock)
    deadline = time.monotonic() + 10
    while session.status()["next_day_planning"] and time.monotonic() < deadline:
        time.sleep(.01)
    status = session.status()
    assert asked == ["2026-10-11"] and status["next_day_error"] == ""
    assert (status["state"], status["date"]) == ("playing", "2026-10-11") and session.scenario_id != first
    assert FULL in caplog.text


@pytest.fixture
def no_folder(monkeypatch):
    """The disk is full from the start: the files of the day cannot even be opened."""
    def refuse(_recorder):
        raise OSError(FULL)
    monkeypatch.setattr(ScenarioRecorder, "_open", refuse)


@pytest.mark.parametrize("command", ["pause", "stop", "close_control"])
def test_a_day_without_files_obeys(tmp_path, no_folder, command):
    session, clock = make(tmp_path)
    session.load(CSV)
    session.open_control()
    session.play()
    clock.tick(65)
    with pytest.raises(OSError, match=FULL):
        getattr(session, command)()
    assert session.status()["state"] == ("paused" if command == "pause" else "finished")
    if command != "close_control":
        with pytest.raises(OSError, match=FULL):
            session.close_control()
    assert session.status()["state"] == "finished" and not session.status()["control_open"]
    session.load(CSV)
    assert session.status()["state"] == "ready"


def test_a_day_without_files_ends_and_is_followed(tmp_path, monkeypatch, no_folder, caplog):
    begun = []
    session, clock = make(tmp_path)
    session.load(CSV, daily_request={"fleet": [], "start_minutes": 390})
    monkeypatch.setattr(session, "_start_next_day", lambda: begun.append(session.engine.time_s))
    end_of_day(session, clock)
    assert len(begun) == 1 and FULL in caplog.text


def test_without_a_next_day_the_error_is_told_and_stopping_writes_the_files(tmp_path, monkeypatch):
    session, clock = make(tmp_path)
    session.load(CSV)

    def refuse(*_args):
        raise OSError(FULL)
    with monkeypatch.context() as full:
        full.setattr(operations_records, "write_operations", refuse)
        with pytest.raises(OSError, match=FULL):
            end_of_day(session, clock)
    assert session.status()["state"] == "finished" and not session.recorder.finalized
    session.stop()
    assert session.recorder.finalized


def test_a_file_that_could_not_be_written_leaves_the_one_of_before(tmp_path, monkeypatch):
    recorder = ScenarioRecorder(tmp_path, "run")
    recorder.directory.mkdir()
    recorder._put("holds.json", "{\n}")
    assert recorder.read("holds.json") == "{\n}"
    with monkeypatch.context() as full:
        def open_full(path, *args, **named):
            return Half(io.open(path, *args, **named))
        full.setattr("builtins.open", open_full)
        with pytest.raises(OSError, match=FULL):
            recorder._put("holds.json", "[1, 2, 3]")
    assert [path.name for path in recorder.directory.iterdir()] == ["holds.json"]
    assert recorder.read("holds.json") == "{\n}"


def test_a_file_that_somebody_keeps_open_is_written_as_ever(tmp_path):
    recorder = ScenarioRecorder(tmp_path, "run")
    recorder.directory.mkdir()
    recorder._put("holds.json", "old")
    with open(recorder.directory/"holds.json", encoding="utf-8"):
        recorder._put("holds.json", "new")
    assert recorder.read("holds.json") == "new"
    assert [path.name for path in recorder.directory.iterdir()] == ["holds.json"]


class Half:
    """A file on a disk that is full after three characters."""

    def __init__(self, file):
        self.file = file

    def write(self, text):
        self.file.write(text[:3])
        raise OSError(FULL)

    def __enter__(self):
        return self

    def __exit__(self, *_error):
        self.file.close()


def test_a_file_that_somebody_reads_for_a_moment_is_written_all_the_same(tmp_path):
    recorder = ScenarioRecorder(tmp_path, "run")
    recorder.directory.mkdir()
    recorder._put("holds.json", "old")
    reader = open(recorder.directory/"holds.json", encoding="utf-8")
    threading.Timer(.06, reader.close).start()
    recorder._put("holds.json", "new")
    assert recorder.read("holds.json") == "new"


def test_a_letter_cut_in_half_does_not_end_the_download(tmp_path):
    path = tmp_path/"tracks.jsonl"
    path.write_bytes("잠".encode()[:2] + b"\r\n{}\r\n")
    assert b"".join(LinesOf(path)) == "잠".encode()[:2] + b"\n{}\n"


@pytest.mark.parametrize("piece", [1, 2, 3, 7, 1 << 20])
@pytest.mark.parametrize("content", [
    b"", b"no end", b"a\r\nb", b"a\r\nb\r\n", b"a\nb\n", '{"name":"잠실 1편"}\r\n{"name":"용산"}\r\n{"na'.encode(), b"\r\n\r\n", b"x\r\ny\nz"])
def test_the_lines_of_a_file_are_the_text_that_was_read_before(tmp_path, monkeypatch, piece, content):
    monkeypatch.setattr(LinesOf, "PIECE", piece)
    path = tmp_path/"tracks.jsonl"
    path.write_bytes(content)
    text = path.read_text(encoding="utf-8")
    lines = LinesOf(path)
    with open(path, "ab") as file:
        file.write(b"later\r\n")  # the day flies on
    got = b"".join(lines)
    assert got == text[:text.rfind("\n") + 1].encode("utf-8") and lines.bytes == len(got)


def test_a_download_is_the_recorded_file(tmp_path):
    session, _ = flown(tmp_path)
    app = FastAPI()
    app.include_router(create_export_router(Exports(vertiports=list, routes=dict, route_options=dict, vertiport_options=dict, scenario=session)))
    with TestClient(app) as client:
        for entry in EXPORTS:
            if entry.get("file"):
                answer = client.get(f"/api/library/exports/{entry['id']}")
                path = session.recorder.directory/entry["file"]
                text = path.read_text(encoding="utf-8-sig" if path.suffix == ".csv" else "utf-8")
                assert answer.status_code == 200 and answer.content == text.encode("utf-8") and answer.content
                assert int(answer.headers["content-length"]) == len(answer.content)
    session.pause()
    assert not list(session.recorder.directory.glob("*.pending"))
    assert json.loads((session.recorder.directory/"summary.json").read_text(encoding="utf-8"))["write_errors"] == 0
