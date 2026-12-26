"""Driving a scheduled day, and handing the twin over to it.

The session owns the clock and nothing else: how scenario time relates to wall
time, what a speed change does to time already flown, and when the day is being
written down. These tests hold it to that, and hold the wire to serving it.
"""
import json
import math
import threading
import time
from pathlib import Path

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from communication.web.domains.uam.scenario_routes import create_scenario_router
from engine.simulation.scenario_engine import ScenarioEngine
from models.route_network import network as build_network
from models.vertiport_layout import generate_layout, validate_definition
from solutions.aam.integrated_operations.mission import scenario_session as session_module
from solutions.aam.integrated_operations.mission.scenario_session import ScenarioRecorder, ScenarioSession, epoch_of


def vertiport(identifier, name, latitude, longitude, **changes):
    definition = validate_definition({"name": name, "latitude": latitude, "longitude": longitude,
                                      "heading_deg": 0, "gates": 4, "platform_height_m": 20,
                                      "fatos": [{"role": "takeoff"}, {"role": "landing"}], **changes})
    return {**definition, "id": identifier, "layout": generate_layout(definition)}


VERTIPORTS = [vertiport("VP1", "여의도", 37.525, 126.920), vertiport("VP2", "봉천", 37.478, 126.941)]
NODES = [{"id": "WP1", "name": "영등포", "latitude": 37.515, "longitude": 126.925, "altitude_m": 304.8,
          "altitude_reference": "agl"}]
LINKS = [{"id": "L1", "from": "fato:VP1:F1", "to": "WP1", "segment": "C", "width_m": None, "name": "출발"},
         {"id": "L2", "from": "WP1", "to": "fato:VP2:F2", "segment": "G", "width_m": None, "name": "도착"}]
NETWORK = build_network(NODES, LINKS, VERTIPORTS)

CSV = ("flight_plan_id,aircraft_id,seat_capacity,passenger_count,origin_vertiport_id,"
       "destination_vertiport_id,departure_stand_id,departure_fato_id,arrival_stand_id,"
       "arrival_fato_id,off_block_time,touchdown_time,flight_status,scenario_date\n"
       "F1,A1,4,2,VP1,VP2,G1,F1,G2,F2,06:31:00,06:45:00,ready,2026-10-10\n"
       "F2,A2,8,6,VP1,VP2,G2,F1,G3,F2,06:31:30,06:46:00,ready,2026-10-10\n"
       "F3,A1,4,3,VP2,VP1,G2,F1,G1,F2,07:20:00,07:35:00,ready,2026-10-10\n")


class Clock:
    """A wall clock the test moves by hand."""

    def __init__(self, start=1000.0):
        self.now = start

    def __call__(self):
        return self.now

    def tick(self, seconds):
        self.now += seconds
        return self.now


def make(directory=None, clock=None):
    clock = clock or Clock()
    session = ScenarioSession(vertiports=lambda: VERTIPORTS, network=lambda: NETWORK,
                              directory=directory, now=clock)
    _made.append(session)
    return session, clock


_made = []


@pytest.fixture(autouse=True)
def nothing_stays_open():
    """A session that a test leaves open keeps the thread of its recorder, which the tests after it would count."""
    yield
    while _made:
        _made.pop().close(release_day=True)


def test_replacing_clearing_and_retiring_a_day_do_not_leave_the_previous_fleet_for_full_gc():
    import gc
    import weakref

    session, _ = make()
    session._manage_process_gc = False  # Shared web workspaces never sweep other active fleets.
    enabled = gc.isenabled()
    gc.disable()
    try:
        session.load(CSV)
        session.passengers()
        old = weakref.ref(session.engine)
        session.load(CSV)
        assert old() is None
        session.passengers()
        old = weakref.ref(session.engine)
        session.clear()
        assert old() is None
        session.load(CSV)
        session.open_control()
        session.passengers()
        old = weakref.ref(session.engine)
        session.close()
        assert old() is session.engine and session.engine is not None
        session.close(release_day=True)
        assert old() is None and session.schedule is None
        assert not session.control_open
    finally:
        if enabled:
            gc.enable()
        session.close()


def test_only_a_stationary_day_without_manual_or_pending_work_can_slow_its_unattended_view():
    session, _ = make()
    try:
        assert not session.stationary_view
        session.load(CSV)
        session.open_control()
        assert session.stationary_view
        session.play()
        assert not session.stationary_view
        session.pause()
        assert session.stationary_view
        session._manual_watch.add("A1")
        assert not session.stationary_view
        session._manual_watch.clear()
        session._manual_poses["A1"] = {}
        assert not session.stationary_view
        session._manual_poses.clear()
        session._rollover_pending = True
        assert not session.stationary_view
    finally:
        session.close()


def test_empty_host_does_not_sweep_other_users_engines(monkeypatch):
    session, _ = make()
    calls = []
    try:
        session._gc_sweep_at = session._gc_full_at = float('-inf')
        for name in ('collect', 'freeze', 'unfreeze'):
            monkeypatch.setattr(session_module.gc, name, lambda name=name: calls.append(name))
        session.advance_view()
        assert not calls
    finally:
        session.close()


def test_review_invalidated_during_preparation_preserves_loaded_day():
    session, _ = make()
    try:
        first = session.load(CSV)
        original = session.engine
        valid = True
        def verify():
            if not valid:
                raise ValueError("항로 변경")
        def edit_at_publish(phase, *_):
            nonlocal valid
            if phase == "publish":
                valid = False
        with pytest.raises(ValueError, match="항로 변경"):
            session.load(CSV, verify_review=verify, on_progress=edit_at_publish)
        assert session.scenario_id == first["scenario_id"] and session.engine is original
    finally:
        session.clear()


def test_stop_close_clear_writes_daily_analysis_only_once(tmp_path, monkeypatch):
    from data.simulation import operations_records
    writes = []
    original = operations_records.write_operations
    def write(directory, source):
        writes.append(source)
        return original(directory, source)
    monkeypatch.setattr(operations_records, 'write_operations', write)
    session, clock = make(tmp_path)
    session.load(CSV)
    session.play()
    clock.tick(65)
    session.tick()
    session.stop()
    session.close_control()
    session.clear()
    assert len(writes) == 1


def test_failed_final_save_is_retried_on_stop(tmp_path, monkeypatch):
    from data.simulation import operations_records
    original = operations_records.write_operations
    session, _ = make(tmp_path)
    session.load(CSV)
    def fail(*args):
        raise OSError('disk unavailable')
    monkeypatch.setattr(operations_records, 'write_operations', fail)
    with pytest.raises(OSError):
        session.stop()
    assert not session.recorder.finalized
    monkeypatch.setattr(operations_records, 'write_operations', original)
    session.stop()
    assert session.recorder.finalized
    session.clear()


def test_oversized_analysis_keeps_raw_daily_logs_and_allows_finish(tmp_path, monkeypatch):
    from data.simulation import operations_records

    session, clock = make(tmp_path)
    session.load(CSV)
    session.play()
    clock.tick(65)
    session.tick()
    session.recorder.write_analysis(session.analysis_input())
    monkeypatch.setattr(operations_records, 'MAX_OPERATIONS_BYTES', 1024)
    session.stop()
    folder = tmp_path / '2026-10-10' / session.scenario_id
    assert session.recorder.finalized
    assert (folder / 'events.jsonl').stat().st_size > 0
    assert (folder / 'tracks.jsonl').stat().st_size > 0
    assert (folder / 'flights.csv').is_file()
    assert json.loads((folder / 'analysis_error.json').read_text(encoding='utf-8'))['status'] == 'size_limit_exceeded'
    assert not (folder / 'operations.json').exists()
    assert (folder / 'operations.checkpoint.json').is_file()


def test_analysis_size_marker_hides_locked_earlier_checkpoint(tmp_path, monkeypatch):
    from data.simulation import operations_records

    session, clock = make(tmp_path)
    session.load(CSV)
    session.play()
    clock.tick(65)
    session.tick()
    session.recorder.write_analysis(session.analysis_input())
    original = Path.replace

    def locked(self, target):
        if 'checkpoint' in Path(target).name:
            raise PermissionError('reader holds this file')
        return original(self, target)

    monkeypatch.setattr(Path, 'replace', locked)
    monkeypatch.setattr(operations_records, 'MAX_OPERATIONS_BYTES', 1024)
    session.stop()
    folder = tmp_path / '2026-10-10' / session.scenario_id
    assert (folder / 'operations.json').is_file()
    store = operations_records.OperationsRecords(tmp_path)
    assert store.list()[0]['legacy'] is True
    assert store.read(session.scenario_id)['meta']['legacy'] is True


def test_analysis_cache_key_ignores_clock_but_changes_after_reset():
    session, clock = make()
    session.load(CSV)
    session.play()
    original = session.analysis_cache_key()
    clock.tick(6)
    session.tick()
    assert session.analysis_cache_key() == original
    session.reset()
    session.play()
    assert session.analysis_cache_key() != original


def test_loading_a_day_answers_what_it_contains_and_where_it_starts():
    session, _ = make()
    assert session.description() == {"schema_version": 1, "state": "idle", "loaded": False,
                                     "speeds": list(session_module.SPEEDS)}
    described = session.load(CSV, name="FPL.csv")
    assert described["state"] == "ready" and described["loaded"] is True
    assert described["name"] == "FPL.csv"
    assert described["schedule"]["flights"] == 3 and described["schedule"]["aircraft"] == 2
    assert described["speeds"] == [1, 2, 4, 6, 8, 10]
    placements = described["initial_state"]["placements"]
    assert {item["aircraft_id"] for item in placements} == {"A1", "A2"}
    assert described["initial_state"]["opens"] == "06:30:00" or \
           described["initial_state"]["opens"] == "06:31:00"
    # The display draws each cabin's own asset at the size the visual library
    # gives it; the schedule names the asset and decides nothing about its size.
    assert described["schedule"]["visual_policy"] == "single_flight_asset"


def test_generated_day_retains_fleet_members_with_no_scheduled_flight():
    session, _ = make()
    session.load(CSV, daily_request={"fleet": [
        {"vertiport": "VP2", "aircraft_by_class": {"seat4": 1}}]})
    idle = session.engine.aircraft["UAM0001"]
    assert (idle.vertiport, idle.stand, idle.seats) == ("VP2", "G1", 4)
    assert idle.finished
    assert session.status()["daily_repeat"] is True


def test_day_paused_by_flight_failure_reports_the_aircraft_route_and_safe_cause_until_reset():
    session, _ = make()
    session.load(CSV)
    assert "pilot_failure" not in session.status()
    engine = session.engine
    aircraft = engine.aircraft["A1"]
    flight = engine.flights["F1"]
    aircraft.failed = True
    assert engine.summary()["pilot_failures"] == 1
    assert "pilot_failure" not in session.status()
    engine._record(23827.6, "pilot_failed", flight, reason="물리 비행이 계획 고도 범위 아래로 이탈했습니다")
    engine._record(23827.7, "route_event", flight)
    assert session.status()["pilot_failure"] == {
        "aircraft_id": "A1", "flight_id": "F1", "time_s": 23827.6,
        "origin": "VP1", "destination": "VP2", "cause": "below_altitude",
    }
    flight.update(origin_name="여의도", destination_name="봉천")
    engine.flights = engine.flights  # the engine reads the table again
    engine._record(23828, "pilot_failed", flight, reason="조종사가 제한 시간 내 경유점을 획득하지 못했습니다")
    failure = session.status()["pilot_failure"]
    assert (failure["origin"], failure["destination"], failure["cause"]) == ("여의도", "봉천", "waypoint_timeout")
    engine._record(23830, "pilot_failed", flight, reason="diagnostic containing a local file path")
    assert session.status()["pilot_failure"]["cause"] == "flight_error"
    assert "local file" not in str(session.status())
    session.reset()
    assert "pilot_failure" not in session.status()


def test_status_counts_only_charge_connections_still_holding_up_day_close():
    session, _ = make()
    session.load(CSV)
    assert session.status()["charging_aircraft"] == 0
    first, second = session.engine.aircraft.values()
    first.energy.charge_state, second.energy.charge_state = "connecting", "charging"
    assert session.status()["charging_aircraft"] == 2
    first.energy.charge_state = "complete"
    assert session.status()["charging_aircraft"] == 1
    second.energy.charge_state = "disconnected"
    assert session.status()["charging_aircraft"] == 0


def test_planned_closing_time_does_not_freeze_unfinished_aircraft():
    session, clock = make()
    session.load(CSV)
    session.engine.closes_s = session.engine.time_s + 1
    session.play()
    clock.tick(2)
    session.tick()
    assert session.status()["state"] == "playing"
    for aircraft in session.engine.aircraft.values():
        aircraft.flight = None
        aircraft.next_flight = len(aircraft.flights)
    clock.tick(1)
    session.tick()
    assert session.status()["state"] == "finished"


def test_next_day_replans_from_actual_stands_and_soc_without_losing_idle_aircraft(monkeypatch, tmp_path):
    from solutions.aam.integrated_operations.mission import plan_generation
    from data.simulation import operations_records

    session, clock = make(tmp_path)
    monkeypatch.setattr(operations_records, 'MAX_OPERATIONS_BYTES', 1024)
    session.load(CSV, daily_request={"fleet": [], "start_minutes": 390})
    first_id = session.scenario_id
    session.engine.aircraft["A1"].vertiport = "VP2"
    session.engine.aircraft["A1"].stand = "G2"
    session.engine.aircraft["A1"].battery_pct = 37
    session.engine.aircraft["A2"].vertiport = "VP1"
    session.engine.aircraft["A2"].stand = "G1"
    session.engine.aircraft["A2"].battery_pct = 83
    for aircraft in session.engine.aircraft.values():
        aircraft.next_flight = len(aircraft.flights)
    next_csv = CSV.splitlines()[0] + "\n" + (
        "F4,A2,8,6,VP1,VP2,G1,F1,G3,F2,06:31:00,06:46:00,ready,2026-10-11\n")
    started, release = threading.Event(), threading.Event()

    def next_plan(request, *, fleet_override, **_kwargs):
        assert request["scenario_date"] == "2026-10-11"
        assert {(item["aircraft_id"], item["vertiport"], item["stand"], item["soc_pct"])
                for item in fleet_override} == {("A1", "VP2", "G2", 37), ("A2", "VP1", "G1", 83)}
        started.set()
        assert release.wait(3)
        return {"csv": next_csv}

    monkeypatch.setattr(plan_generation, "generate", next_plan)
    session.engine.closes_s = session.engine.time_s + .2
    session.play()
    clock.tick(1)
    session.tick()
    assert started.wait(2)
    assert session.status()["next_day_planning"] is True
    release.set()
    deadline = time.monotonic() + 3
    while session.status()["next_day_planning"] and time.monotonic() < deadline:
        time.sleep(.01)
    status = session.status()
    assert status["state"] == "playing" and status["date"] == "2026-10-11"
    assert status["next_day_error"] == ""
    assert set(session.engine.aircraft) == {"A1", "A2"}
    assert (session.engine.aircraft["A1"].vertiport, session.engine.aircraft["A1"].stand,
            session.engine.aircraft["A1"].battery_pct) == ("VP2", "G2", 37)
    assert (session.engine.aircraft["A2"].vertiport, session.engine.aircraft["A2"].stand,
            session.engine.aircraft["A2"].battery_pct) == ("VP1", "G1", 83)
    assert session.engine.aircraft["A1"].finished
    session.stop()
    first = tmp_path / "2026-10-10" / first_id
    second = tmp_path / "2026-10-11" / session.scenario_id
    assert (first / "recording.json").is_file()
    assert (first / "analysis_error.json").is_file()
    assert (second / "recording.json").is_file()
    lineage = json.loads((second / "recording.json").read_text(encoding="utf-8"))
    assert lineage["series_id"] == first_id
    assert lineage["day_index"] == 2
    assert lineage["previous_scenario_id"] == first_id


def test_stopping_during_next_day_planning_cannot_replace_the_stopped_day(monkeypatch):
    from solutions.aam.integrated_operations.mission import plan_generation

    session, _ = make()
    session.load(CSV, daily_request={"fleet": [], "start_minutes": 390})
    original = session.engine
    started, release = threading.Event(), threading.Event()

    def next_plan(*_args, **_kwargs):
        started.set()
        assert release.wait(3)
        return {"csv": CSV.replace("2026-10-10", "2026-10-11")}

    monkeypatch.setattr(plan_generation, "generate", next_plan)
    with session._lock:
        session._start_next_day()
    assert started.wait(2)
    session.stop()
    release.set()
    deadline = time.monotonic() + 3
    while any(thread.name == "next-day-planning" and thread.is_alive()
              for thread in threading.enumerate()) and time.monotonic() < deadline:
        time.sleep(.01)
    assert session.status()["state"] == "finished"
    assert session.engine is original
    assert session.status()["date"] == "2026-10-10"


def test_the_twin_is_not_handed_over_until_the_console_is_opened():
    session, _ = make()
    session.load(CSV)
    assert session.entities() == () and session.epoch_time() is None
    session.open_control()
    # Opening moves the twin to the scheduled morning, with the fleet on stands.
    assert session.epoch_time() == epoch_of("2026-10-10", session.engine.time_s)
    entities = session.entities()
    assert len(entities) == 2
    assert {entity.kind for entity in entities} == {"uam"}
    assert {entity.source for entity in entities} == {"scenario"}
    assert {entity.provenance for entity in entities} == {"simulation"}
    assert all(entity.entity_id.startswith("scenario:") for entity in entities)
    # Two cabins, two airframes, so the map can tell them apart.
    assert len({entity.visual_asset_id for entity in entities}) == 2
    # Closing gives the twin back to the live clock without losing the day.
    session.close_control()
    assert session.entities() == () and session.epoch_time() is None
    assert session.status()["loaded"] is True


def test_playback_ticks_keep_partial_time_across_speed_and_pause_until_reset():
    session, clock = make()
    try:
        session.load(CSV)
        session.open_control()
        opened = session.engine.time_s
        session.play()
        clock.tick(.11)
        assert not session.tick()
        assert session.engine.time_s == opened
        session.set_speed(2)
        clock.tick(.03)
        session.pause()
        clock.tick(20)
        session.play()
        clock.tick(.015)
        session.tick()
        assert session.engine.time_s == opened + .2
        clock.tick(.09)
        session.tick()
        session.reset()
        session.play()
        clock.tick(.04)
        session.tick()
        assert session.engine.time_s == opened
    finally:
        session.clear()


def test_the_day_advances_with_the_wall_clock_times_the_speed():
    session, clock = make()
    session.load(CSV)
    session.open_control()
    opened = session.engine.time_s
    session.play()
    clock.tick(10)
    session.tick()
    assert session.engine.time_s == pytest.approx(opened + 10, abs=1)
    session.set_speed(6)
    clock.tick(10)
    session.tick()
    assert session.engine.time_s == pytest.approx(opened + 70, abs=2), "sixty seconds of day in ten of ours"
    # Pausing stops the clock, and time passing while paused is not owed.
    session.pause()
    paused = session.engine.time_s
    clock.tick(600)
    session.tick()
    assert session.engine.time_s == paused
    session.play()
    clock.tick(5)
    session.tick()
    assert session.engine.time_s == pytest.approx(paused + 30, abs=2)


def test_a_speed_change_does_not_re_fly_the_time_already_flown():
    """The anchor moves with the speed. Without that, changing to ten times
    would multiply everything since the last anchor and the day would jump."""
    session, clock = make()
    session.load(CSV)
    session.open_control()
    session.play()
    clock.tick(20)
    session.tick()
    before = session.engine.time_s
    session.set_speed(10)
    assert session.engine.time_s == pytest.approx(before, abs=1), "changing speed is not a jump"
    clock.tick(1)
    session.tick()
    assert session.engine.time_s == pytest.approx(before + 10, abs=1)


def test_a_long_gap_is_walked_rather_than_sprinted():
    """A tab left in the background stops being ticked. Flying the gap in one
    step would resolve every hold in it at once, so it is walked and the anchor
    comes with it."""
    session, clock = make()
    session.load(CSV)
    session.open_control()
    session.play()
    clock.tick(3600)
    session.tick()
    covered = session.engine.time_s - session.engine.opens_s
    assert covered <= session_module.MAX_ADVANCE_S + 1
    # And it does not then sprint to catch up on the next tick.
    clock.tick(1)
    session.tick()
    assert session.engine.time_s - session.engine.opens_s <= session_module.MAX_ADVANCE_S + 3


@pytest.mark.parametrize('speed,expected', [(4, .6), (6, .8)])
def test_overloaded_view_slice_uses_whole_logical_steps(speed, expected):
    session, clock = make()
    session.load(CSV)
    session.open_control()
    session.set_speed(speed)
    session.play()
    start = session.engine.time_s
    steps = []
    session.engine._step = lambda now, seconds: steps.append(seconds)
    clock.tick(5)
    session.advance_view()
    assert session.engine.time_s - start == pytest.approx(expected, abs=1e-8)
    assert len(steps) == round(expected / .2)
    assert all(step == pytest.approx(.2, abs=1e-8) for step in steps)


def test_view_clock_recovers_an_occasional_late_heartbeat_without_a_longer_locked_slice():
    session, clock = make()
    session.load(CSV)
    session.open_control()
    session.set_speed(8)
    session.play()
    start = session.engine.time_s
    advances = []
    for wall_gap in [.18, .08, .08, .08, .08] * 4:
        previous = session.engine.time_s
        clock.tick(wall_gap)
        session.advance_view()
        advances.append(session.engine.time_s - previous)
    assert max(advances) <= 1.000001
    assert session.engine.time_s - start == pytest.approx(16)


def test_view_clock_drops_the_backlog_after_a_suspension_and_returns_to_its_selected_rate():
    session, clock = make()
    session.load(CSV)
    session.open_control()
    session.set_speed(8)
    session.play()
    start = session.engine.time_s
    clock.tick(30)
    session.advance_view()
    assert session.engine.time_s - start == pytest.approx(1)
    clock.tick(.1)
    session.advance_view()
    assert session.engine.time_s - start == pytest.approx(1.8)


def test_resetting_puts_the_day_and_the_sequence_back():
    session, clock = make()
    session.load(CSV)
    session.open_control()
    session.play()
    session.set_speed(10)
    clock.tick(60)
    session.tick()
    assert session.status()["flights_started"] >= 1
    session.reset()
    status = session.status()
    assert status["state"] == "ready" and status["speed"] == 1
    assert status["clock"] == "06:31:00" or status["time_s"] == session.engine.opens_s
    assert status["flights_started"] == 0 and status["psu"]["requests"] == 0
    # And the clock does not resume from where it was when play is pressed again.
    session.play()
    clock.tick(1)
    session.tick()
    assert session.engine.time_s - session.engine.opens_s < 5


def test_stopping_writes_what_the_day_produced(tmp_path):
    session, clock = make(directory=tmp_path)
    session.load(CSV)
    session.open_control()
    session.play()
    session.set_speed(10)
    for _ in range(30):
        clock.tick(10)
        session.tick()
    session.stop()
    assert session.status()["state"] == "finished"
    written = {item["name"] for item in session.recording()["files"]}
    assert written == {"recording.json", "tracks.jsonl", "events.jsonl", "diagnostics.jsonl",
                       "flights.csv", "holds.json", "summary.json"}
    folder = tmp_path / "2026-10-10" / session.scenario_id
    # A track row per flying aircraft per second, and nothing for the ones parked.
    rows = [json.loads(line) for line in (folder / "tracks.jsonl").read_text(encoding="utf-8").splitlines()]
    assert rows and all(row["flight_id"] for row in rows)
    assert {"t", "aircraft_id", "flight_id", "phase", "lat", "lon", "alt"} <= set(rows[0])
    # One row per flight, planned against actual, whether it flew or not.
    # Read as bytes: a spreadsheet sees exactly these rows, and a file whose
    # line endings were translated twice would show every other row blank.
    raw = (folder / "flights.csv").read_bytes().decode("utf-8-sig")
    doubled = bytes([13, 13, 10])
    assert doubled not in (folder / "flights.csv").read_bytes(), "one row per row"
    flights = raw.splitlines()
    assert flights[0].startswith("flight_plan_id,aircraft_id,seats")
    assert len(flights) == 4, "a header and the three flights"
    assert "hold_seconds" in flights[0] and "landing_sequence" in flights[0]
    summary = json.loads((folder / "summary.json").read_text(encoding="utf-8"))
    assert summary["schedule"]["flights"] == 3 and summary["result"]["flights_started"] >= 1
    assert summary["virtual_date"] == "2026-10-10"
    assert summary["series_id"] == session.scenario_id
    holds = json.loads((folder / "holds.json").read_text(encoding="utf-8"))
    assert "statistics" in holds and isinstance(holds["holds"], list)
    operations = [json.loads(line) for line in
                  (folder / 'events.jsonl').read_text(encoding='utf-8').splitlines()]
    diagnostics = [json.loads(line) for line in
                   (folder / 'diagnostics.jsonl').read_text(encoding='utf-8').splitlines()]
    assert any(item['kind'] == 'ground_route_proposals' for item in operations)
    assert any(item['kind'] == 'route_proposals' and
               item['component'] == 'vertiport_ground_control' for item in diagnostics)
    assert all('component' not in item for item in operations)


@pytest.fixture
def refuse_lines():
    """`refuse(path)`: from now on nothing more can be written to that file, like on a full disk; answers how to end it."""
    msvcrt = pytest.importorskip("msvcrt")
    held = []

    def refuse(path):
        file = open(path, "rb")
        held.append(file)
        file.seek(0, 2)
        msvcrt.locking(file.fileno(), msvcrt.LK_NBLCK, 1 << 30)

        def end():
            msvcrt.locking(file.fileno(), msvcrt.LK_UNLCK, 1 << 30)
            held.remove(file)
            file.close()
        return end
    yield refuse
    for file in held:
        file.close()


def test_a_full_disk_does_not_stop_the_day_and_the_recording_says_so(tmp_path, caplog, refuse_lines):
    session, clock = make(directory=tmp_path)
    session.load(CSV)
    session.open_control()
    session.play()
    session.set_speed(10)

    def fly(seconds):
        for _ in range(seconds):
            clock.tick(1)
            session.tick()
        session.recorder._wait()

    fly(20)
    assert session.status()["recording"]["write_errors"] == 0
    folder = session.recorder.directory
    before = len((folder / "tracks.jsonl").read_text(encoding="utf-8").splitlines())
    room_again = [refuse_lines(folder / name) for name in ("tracks.jsonl", "events.jsonl")]
    started, errors = session.engine.time_s, session.recorder.write_errors
    fly(30)
    assert session.status()["state"] == "playing" and session.engine.time_s == started + 300
    refused = session.recorder.write_errors
    assert errors == 0 < refused
    assert session.status()["recording"]["write_errors"] == refused == session.status_now()["recording"]["write_errors"]
    assert [row.message for row in caplog.records if "write failed" in row.message] == ["scenario recorder write failed"]
    for end in room_again:
        end()
    fly(5)
    session.stop()
    assert session.recording()["write_errors"] == refused
    assert json.loads((folder / "summary.json").read_text(encoding="utf-8"))["write_errors"] == refused
    rows = [json.loads(line) for line in (folder / "tracks.jsonl").read_text(encoding="utf-8").splitlines()]
    assert len(rows) == session.recording()["rows"] > before, "what was refused waited for room"
    assert [row["t"] for row in rows] == sorted(row["t"] for row in rows)


def test_export_during_play_is_checkpoint_and_later_tracks_remain(tmp_path):
    session, clock = make(tmp_path)
    session.load(CSV)
    session.play()
    clock.tick(65)
    session.tick()
    first = b''.join(session.export('tracks.jsonl')).decode('utf-8')
    assert first and not session.recorder.finalized
    clock.tick(10)
    session.tick()
    session.stop()
    final = (tmp_path / '2026-10-10' / session.scenario_id / 'tracks.jsonl').read_text(encoding='utf-8')
    assert len(final.splitlines()) > len(first.splitlines())
    assert session.recorder.finalized


def test_reopening_recorder_preserves_previously_written_jsonl(tmp_path):
    recorder = ScenarioRecorder(tmp_path, 'run', virtual_date='2026-10-10')
    recorder.event({'kind': 'first', 'flight_id': 'F1'})
    recorder.close()
    recorder.event({'kind': 'second', 'flight_id': 'F1'})
    recorder.close()
    path = tmp_path / '2026-10-10' / 'run' / 'events.jsonl'
    assert [json.loads(line)['kind'] for line in path.read_text(encoding='utf-8').splitlines()] == [
        'first', 'second']


def test_auxiliary_proximity_failure_does_not_erase_raw_records(tmp_path, monkeypatch):
    recorder = ScenarioRecorder(tmp_path, 'run', virtual_date='2026-10-10')
    recorder._open()

    def fail(*_args):
        raise RuntimeError('proximity unavailable')

    monkeypatch.setattr(recorder._proximity, 'observe', fail)
    monkeypatch.setattr(recorder._proximity, 'event', fail)
    recorder.track(1, [{'aircraft_id': 'A1', 'flight_id': 'F1', 'phase': 'cruise',
                        'latitude_deg': 37.5, 'longitude_deg': 126.9, 'altitude_m': 300,
                        'heading_deg': 90, 'speed_mps': 50, 'holding': False}])
    recorder.event({'kind': 'off_block', 'flight_id': 'F1'})
    recorder.close()
    folder = tmp_path / '2026-10-10' / 'run'
    assert len((folder / 'tracks.jsonl').read_text(encoding='utf-8').splitlines()) == 1
    assert len((folder / 'events.jsonl').read_text(encoding='utf-8').splitlines()) == 1
    assert recorder.manifest()['write_errors'] == 2


def test_a_deck_says_who_is_on_it_who_is_coming_and_who_is_waiting():
    session, clock = make()
    session.load(CSV)
    session.open_control()
    session.play()
    session.set_speed(10)
    for _ in range(12):
        clock.tick(10)
        session.tick()
    deck = session.vertiport("VP2")
    assert deck["vertiport_id"] == "VP2"
    assert set(deck) >= {"standing", "inbound", "outbound", "holding", "pads", "stands", "clock"}
    assert isinstance(deck["pads"], dict)
    arriving = deck["inbound"] + deck["holding"]
    assert all(item["destination"] == "VP2" for item in arriving)
    assert session.vertiport("VP9") is not None, "an unknown deck answers an empty one, not an error"


def test_arrival_movement_waits_for_the_assigned_gate_before_showing_a_taxi_destination():
    from engine.simulation.psu_sequencing import Clearance
    session, _ = make()
    try:
        session.load(CSV)
        engine = session.engine
        aircraft = engine.aircraft["A1"]
        aircraft.flight = engine.flights["F1"]
        aircraft.phase, aircraft.route = "gate_in", engine.route(aircraft.flight)
        aircraft.clearance = Clearance(flight_id="F1", kind="arrival", vertiport="VP2", fato="F2", gate_reason="접지 후 GATE 배정")
        movement = session._movement(aircraft, "VP2")
        assert movement["from"] == "F2" and movement["to"] is None
        assert movement["gate_assignment"]["planned_stand"] == "G2"
        aircraft.clearance.stand = "G3"
        assert session._movement(aircraft, "VP2")["to"] == "G3"
        assert session._movement(aircraft, "VP1") is None
    finally:
        session.close()


def test_a_deck_carries_its_own_board_so_the_terminal_needs_no_second_request():
    # The board rides on the deck answer the page already asks for. A route
    # of its own would answer the same thing a moment later, which is how
    # two screens come to disagree about when a flight is leaving.
    session, clock = make()
    session.load(CSV)
    session.open_control()
    session.play()
    session.set_speed(10)
    for _ in range(12):
        clock.tick(10)
        session.tick()
    board = session.vertiport("VP2")["board"]
    assert board["vertiport_id"] == "VP2"
    assert board["clock"] == session.vertiport("VP2")["clock"]
    assert all(row["counterpart"] != "VP2" for row in board["departures"] + board["arrivals"])
    # Every row is one this deck actually has, and the waiting counts are
    # taken from those same rows rather than from a second reading.
    for row in board["departures"]:
        assert row["status_text"] and row["time"]
    from models import terminal_board
    assert board["waiting"] == terminal_board.waiting_by_gate(board["departures"])
    assert session.vertiport("VP9")["board"]["departures"] == []


def test_an_aircraft_answers_what_it_is_doing_and_what_it_has_left():
    session, clock = make()
    session.load(CSV)
    session.open_control()
    session.play()
    session.set_speed(10)
    for _ in range(6):
        clock.tick(10)
        session.tick()
    detail = session.aircraft("A1")
    assert detail["state"]["aircraft_id"] == "A1"
    assert detail["completed"] + detail["remaining"] >= 1
    # The wire's own id works too, so a click on the map can ask directly.
    assert session.aircraft("scenario:A1")["state"]["aircraft_id"] == "A1"
    assert session.aircraft("nobody") is None


def test_an_aircraft_carries_its_own_track_and_the_deck_carries_its_passengers():
    session, clock = make()
    session.load(CSV)
    session.open_control()
    session.play()
    session.set_speed(4)
    # A walk takes about half a minute, so the day is sampled finely enough to
    # catch one: at four times speed this is eight seconds of the day a step.
    walked = None
    for _ in range(220):
        clock.tick(2)
        session.tick()
        people = session.passengers()
        # A skid flight's first observation may still be in the lounge while the carrier approaches.
        for party in people["aircraft"]:
            if party["phase"] in ("boarding", "alighting") and walked is None:
                walked = party
    # The track is the flight's, and it is asked for by the id on the map.
    track = session.track("scenario:A1")
    assert track["aircraft_id"] == "A1" and track["points"]
    assert set(track["surface_references"]) == {"origin", "destination"}
    assert {item["vertiport_id"] for item in track["surface_references"].values()} == {"VP1", "VP2"}
    assert all(isinstance(item["altitude_m"], float)
               for item in track["surface_references"].values())
    for longitude, latitude, altitude, moment in track["points"]:
        assert 126.0 < longitude < 128.0 and 37.0 < latitude < 38.0 and altitude >= 0
        assert moment <= track["time_s"]
    assert session.track("nobody") is None

    # Somebody was walking to or from an aircraft, with a path to walk along.
    assert walked is not None, "the day loads and unloads people"
    first = walked
    assert first["phase"] in ("boarding", "alighting")
    assert first["count"] >= 1 and first["walk"]["count"] == first["count"]
    assert len(first["walk"]["path"]) >= 2
    assert len(first["walk"]["release_s"]) == first["count"]
    assert first["walk"]["alighting"] is (first["phase"] == "alighting")
    assert first["vertiport"] in ("VP1", "VP2")


# ---- the wire --------------------------------------------------------------
def client(tmp_path=None):
    session, clock = make(directory=tmp_path)
    app = FastAPI()
    app.include_router(create_scenario_router(session))
    return TestClient(app), session, clock


def test_active_day_rejects_replacement_without_changing_its_engine():
    session, _ = make()
    first = session.load(CSV)
    engine = session.engine
    session.open_control()
    with pytest.raises(PermissionError, match="운항 중"):
        session.load(CSV)
    assert session.engine is engine
    assert session.scenario_id == first["scenario_id"]
    session.play()
    session.pause()
    with pytest.raises(PermissionError, match="운항 중"):
        session.load(CSV)
    assert session.engine is engine
    session.close_control()
    replaced = session.load(CSV)
    assert replaced["state"] == "ready"
    assert session.engine is not engine


def test_plan_build_is_discarded_if_another_client_starts_the_day_before_publish(monkeypatch):
    session, _ = make()
    first = session.load(CSV)
    old_engine = session.engine
    original_engine = session_module.ScenarioEngine
    created = []

    class TrackedEngine(original_engine):
        def __init__(self, *args, **kwargs):
            super().__init__(*args, **kwargs)
            self.released = False
            created.append(self)

        def close(self):
            self.released = True
            super().close()

    monkeypatch.setattr(session_module, "ScenarioEngine", TrackedEngine)

    def progress(phase, *_):
        if phase == "publish":
            session.open_control()
            session.play()

    with pytest.raises(PermissionError, match="운항 중"):
        session.load(CSV, on_progress=progress)
    assert len(created) == 1 and created[0].released
    assert session.engine is old_engine
    assert session.scenario_id == first["scenario_id"]
    assert session.state == "playing"


def test_scenario_wire_returns_conflict_for_active_direct_and_example_loads():
    session, _ = make()
    app = FastAPI()
    app.include_router(create_scenario_router(session, load_example=lambda: session.load(CSV)))
    api = TestClient(app)
    first = api.post("/api/simulation/scenario/example")
    assert first.status_code == 201
    scenario_id = first.json()["scenario_id"]
    assert api.post("/api/simulation/scenario/control", json={"action": "open_control"}).status_code == 200
    for path, body in (("/api/simulation/scenario/example", {}),
                       ("/api/simulation/scenario", {"content": CSV.encode("utf-8")})):
        answer = api.post(path, **body)
        assert answer.status_code == 409
        assert answer.json()["error"] == "simulation_running"
        assert answer.headers["cache-control"] == "no-store"
        assert api.get("/api/simulation/scenario/status").json()["scenario_id"] == scenario_id
    api.post("/api/simulation/scenario/control", json={"action": "close_control"})
    assert api.post("/api/simulation/scenario", content=CSV.encode("utf-8")).status_code == 201


def test_the_wire_loads_drives_and_reports_the_day(tmp_path):
    api, session, clock = client(tmp_path)
    assert api.get("/api/simulation/scenario").json()["loaded"] is False
    assert api.get("/api/simulation/scenario/flights/F1").status_code == 404

    loaded = api.post("/api/simulation/scenario", content=CSV.encode("utf-8"),
                      headers={"content-type": "text/csv", "x-aerodt-filename": "FPL.csv"})
    assert loaded.status_code == 201 and loaded.json()["schedule"]["flights"] == 3

    opened = api.post("/api/simulation/scenario/control", json={"action": "open_control"}).json()
    assert opened["control_open"] is True and opened["state"] == "ready"
    played = api.post("/api/simulation/scenario/control", json={"action": "play", "speed": 4}).json()
    assert played["state"] == "playing" and played["speed"] == 4
    clock.tick(30)
    before = session.engine.time_s
    status = api.get("/api/simulation/scenario/status").json()
    assert status["time_s"] == before, "status polling must not run physics"
    session.tick()  # The application heartbeat is the sole tick driver.
    status = api.get("/api/simulation/scenario/status").json()
    assert status["time_s"] > session.engine.opens_s
    assert {"clock", "airborne", "parked", "holding", "flights_completed", "psu"} <= set(status)

    detail = api.get("/api/simulation/scenario/flights/F1")
    assert detail.status_code == 200 and detail.json()["flight"]["flight_id"] == "F1"
    assert api.get("/api/simulation/scenario/aircraft/A1").json()["state"]["aircraft_id"] == "A1"
    assert api.get("/api/simulation/scenario/vertiports/VP1").json()["vertiport_id"] == "VP1"
    day = session.vertiport_schedule("VP1")
    assert {row["flight_id"] for row in day["movements"]} == {"F1", "F2", "F3"}
    assert day["date"] == "2026-10-10"
    # Every deck in one answer. The PSU watches all of them at once and the
    # vertiport operators watch one each; asking for them one at a time would be
    # a request per deck for a single screen, and the two parties could end up
    # reading the network a poll apart.
    summary = api.get("/api/simulation/scenario/vertiports").json()
    assert summary["clock"] == api.get("/api/simulation/scenario/status").json()["clock"]
    listed = {row["vertiport_id"]: row for row in summary["vertiports"]}
    assert listed, "a day being flown is using at least one deck"
    assert set(next(iter(listed.values()))) == {"vertiport_id", "standing", "moving", "inbound",
                                                "outbound", "holding", "stands_taken", "pads_busy"}
    for row in listed.values():
        # The same deck, read the other way, has to agree with this line.
        deck = api.get(f"/api/simulation/scenario/vertiports/{row['vertiport_id']}").json()
        assert row["standing"] == len(deck["standing"])
        assert row["inbound"] == len(deck["inbound"])
        assert row["holding"] == len(deck["holding"])
        # Taxi-out remains actual stand occupancy until the airframe clears it.
        assert row["stands_taken"] == sorted(deck["stands"])
        assert len(row["pads_busy"]) == len(set(row["pads_busy"])), "each pad named once"
    assert isinstance(api.get("/api/simulation/scenario/events").json()["events"], list)
    assert isinstance(api.get("/api/simulation/scenario/holds").json()["holds"], list)

    stopped = api.post("/api/simulation/scenario/control", json={"action": "stop"}).json()
    assert stopped["state"] == "finished"
    assert api.get("/api/simulation/scenario/recording").json()["files"]
    assert api.delete("/api/simulation/scenario").json()["loaded"] is False


def test_the_wire_refuses_what_it_cannot_stand_behind():
    api, session, _ = client()
    assert api.post("/api/simulation/scenario", content=b"").status_code == 422
    assert api.post("/api/simulation/scenario", content=b"a,b\n1,2\n").status_code == 422
    # Driving a day nobody has loaded says so rather than starting one.
    refused = api.post("/api/simulation/scenario/control", json={"action": "play"})
    assert refused.status_code == 422 and "비행계획" in refused.json()["message"]
    api.post("/api/simulation/scenario", content=CSV.encode("utf-8"))
    for bad in ({"action": "fly"}, {"speed": 3}, {"speed": "fast"}):
        answer = api.post("/api/simulation/scenario/control", json=bad)
        assert answer.status_code == 422, bad
    assert api.post("/api/simulation/scenario/control", content=b"not json").status_code == 422


def test_a_day_without_a_date_is_still_flown_against_a_real_clock():
    """The date anchors the sky. Without one the day runs against today, which
    only means the satellites over it are today's."""
    assert epoch_of("2026-10-10", 0) == epoch_of("2026-10-10", 0)
    assert epoch_of("2026-10-10", 60) - epoch_of("2026-10-10", 0) == 60
    assert epoch_of("", 0) == epoch_of(None, 0)
    assert epoch_of("not-a-date", 3600) - epoch_of("not-a-date", 0) == 3600


def test_a_climbing_aircraft_carries_its_climb_so_a_prediction_can_see_it():
    """The velocity handed to the twin used to be purely horizontal.

    That made every prediction level by construction: an aircraft climbing out
    or coming down was drawn flying straight on at the height it happened to be
    at, and the whole of its speed was spent on the ground track, so it was also
    drawn running ahead of itself.
    """
    import math
    session, _ = make()
    session.load(CSV)
    state = session.engine.states()[0]

    def velocity_of(latitude, longitude, heading, speed, climb):
        return session._entity({**state, "latitude_deg": latitude, "longitude_deg": longitude, "heading_deg": heading, "speed_mps": speed,
                                "climb_mps": climb, "velocity_ned_mps": None}, 100).velocity_ecef_mps
    latitude, longitude = 37.5, 127.0
    up = (math.cos(math.radians(latitude)) * math.cos(math.radians(longitude)),
          math.cos(math.radians(latitude)) * math.sin(math.radians(longitude)),
          math.sin(math.radians(latitude)))

    def parts(velocity):
        vertical = sum(u * v for u, v in zip(up, velocity))
        total = math.sqrt(sum(v * v for v in velocity))
        return vertical, math.sqrt(max(0.0, total * total - vertical * vertical)), total

    level = parts(velocity_of(latitude, longitude, 90.0, 45.0, 0.0))
    assert level[0] == pytest.approx(0.0, abs=1e-9), "level flight has no vertical part"
    assert level[1] == pytest.approx(45.0, abs=1e-9)

    climbing = parts(velocity_of(latitude, longitude, 90.0, 45.0, 5.0))
    assert climbing[0] == pytest.approx(5.0, abs=1e-9), "a climb is in the velocity"
    assert climbing[2] == pytest.approx(45.0, abs=1e-9), "and comes out of the same speed"
    assert climbing[1] == pytest.approx(math.sqrt(45.0 ** 2 - 25.0), abs=1e-9),         "so the ground track is the rest of it, not all of it"

    descending = parts(velocity_of(latitude, longitude, 90.0, 45.0, -4.0))
    assert descending[0] == pytest.approx(-4.0, abs=1e-9)

    # Straight up, and standing still.
    hover = parts(velocity_of(latitude, longitude, 90.0, 3.0, 3.0))
    assert hover[0] == pytest.approx(3.0, abs=1e-9) and hover[1] == pytest.approx(0.0, abs=1e-6)
    assert velocity_of(latitude, longitude, 90.0, 0.0, 0.0) is None, "a parked aircraft is not moving"
    assert velocity_of(latitude, longitude, None, 45.0, 5.0) is None, "and one with no track has no vector"


def test_an_aircraft_gets_its_climb_from_the_height_it_actually_gained():
    """Whether a pilot flew it or the engine walked it along a phase."""
    from engine.simulation.scenario_engine import Aircraft
    aircraft = Aircraft({"aircraft_id": "UAM0062", "seats": 4, "type_id": "t",
                         "home": "VP001", "stand": "G1", "flights": []})
    assert aircraft.climb_mps == 0.0

    # Placed once: nothing to compare against yet, so no rate is claimed.
    aircraft.place(37.5, 127.0, 500.0, 90.0, 2.0)
    assert aircraft.climb_mps == 0.0
    # Twenty metres higher two seconds later is ten metres a second.
    aircraft.place(37.5, 127.001, 520.0, 90.0, 2.0)
    assert aircraft.climb_mps == pytest.approx(10.0)
    aircraft.place(37.5, 127.002, 512.0, 90.0, 2.0)
    assert aircraft.climb_mps == pytest.approx(-4.0), "and coming down is negative"
    # A placement that is not motion -- a reset, a stand -- leaves it alone.
    aircraft.place(37.5, 127.0, 20.0, 90.0)
    assert aircraft.climb_mps == pytest.approx(-4.0)


def test_native_velocity_is_not_rotated_to_attitude_yaw_or_counted_twice():
    import math
    session, _ = make()
    session.load(CSV)
    state = session.engine.states()[0]
    state.update(heading_deg=90, speed_mps=13, velocity_ned_mps=(12, 0, -5), climb_mps=5)
    e = session._entity(state, 100)
    lat, lon = math.radians(e.latitude_deg), math.radians(e.longitude_deg)
    north = (-math.sin(lat)*math.cos(lon), -math.sin(lat)*math.sin(lon), math.cos(lat))
    east = (-math.sin(lon), math.cos(lon), 0)
    up = (math.cos(lat)*math.cos(lon), math.cos(lat)*math.sin(lon), math.sin(lat))
    assert sum(a*b for a, b in zip(north, e.velocity_ecef_mps)) == pytest.approx(12)
    assert sum(a*b for a, b in zip(east, e.velocity_ecef_mps)) == pytest.approx(0, abs=1e-8)
    assert sum(a*b for a, b in zip(up, e.velocity_ecef_mps)) == pytest.approx(5)
    assert e.heading_deg == 90, "attitude remains authoritative and independent"
    state["velocity_ned_mps"] = (0, 0, 0)
    assert session._entity(state, 100).velocity_ecef_mps == (0, 0, 0), "a measured stop is not missing velocity"


def test_prediction_input_reads_a_consistent_copy_without_advancing_the_day():
    session, _ = make()
    session.load(CSV)
    session.open_control()
    before = session.engine.time_s
    state, intent = session.prediction_input("scenario:A1")
    assert intent.entity_id == state.entity_id and intent.state_time == state.state_time
    assert intent.phase == state.flight_phase == "parked"
    assert intent.waypoints == ()
    assert session.engine.time_s == before
    assert session.prediction_input("scenario:missing") is None


def test_learned_history_uses_actual_flight_elapsed_and_resets_without_advancing():
    session, clock = make()
    session.load(CSV)
    session.play()
    for _ in range(800):
        clock.tick(.5)
        session.advance_view()
        captured = session.learned_prediction_input('scenario:A1')
        if captured and captured['windows']['uam_route_mlp_mid']['status'] == 'ready':
            break
    assert captured['windows']['uam_route_mlp_mid']['status'] == 'ready'
    before = session.engine.time_s
    row = captured['windows']['uam_route_mlp_mid']['rows'][-1]
    departure = next(e['time_s'] for e in session.engine.events if e['kind']=='off_block' and e['flight_id']=='F1')
    assert row[0] == pytest.approx(before-departure)
    again = session.learned_prediction_input('scenario:A1')
    assert session.engine.time_s == before and again['windows']==captured['windows']
    assert session.prediction_context_matches(captured)
    session.reset()
    assert not session.prediction_context_matches(captured)
    reset = session.learned_prediction_input('scenario:A1')
    assert reset['context'] != captured['context']
    assert reset['windows']['uam_route_mlp_short']['status']=='warming_up'

def test_lounge_projection_keeps_elapsed_time_live_and_rechecks_the_stand(monkeypatch):
    from copy import deepcopy
    session, _ = make()
    try:
        session.load(CSV)
        engine = session.engine
        given = [deepcopy(engine._layout("VP1"))]
        monkeypatch.setattr(engine, "_layout", lambda _: given[-1])

        def party(until):
            now = engine.flights["F1"]["off_block_s"] - until
            return next(p for p in session._gathering(now) if p["aircraft_id"] == "A1")
        with pytest.raises(StopIteration):
            party(601)
        assert party(600)["elapsed_s"] == -600
        a, b = party(10), party(7)
        assert a["walk"] == b["walk"] and a["elapsed_s"] != b["elapsed_s"]
        moved = deepcopy(given[-1])  # a deck that was edited is another layout
        moved["frame"]["longitude"] += .001
        given.append(moved)
        assert party(6)["walk"]["lounge"] != a["walk"]["lounge"]
        engine.flights["F1"]["passengers"] = 1
        engine.flights = engine.flights  # a row written inside is read again
        assert party(5)["walk"]["count"] == 1
    finally:
        session.close()


def test_the_crew_walk_round_the_footprints_as_they_are_parked_now():
    from solutions.aam.integrated_operations.mission.ground_crew import GroundCrew
    session, _ = make()
    try:
        session.load(CSV)
        engine = session.engine
        layout, crew = engine._layout("VP1"), GroundCrew()
        standing = lambda: crew._standing_aircraft(engine, "VP1", layout)
        first, key = standing()
        assert first and standing() == (first, key)
        engine.aircraft["A1"].longitude += 1e-8
        moved, _ = standing()
        changed = [ring for ring in first if ring not in moved]
        assert changed and len(moved) == len(first), "even less than a centimetre on the stand"
        engine.aircraft["A1"].speed_mps = 1.
        left, names = standing()
        assert left == tuple(ring for ring in first if ring in moved)
        assert len(names) == len(key) - 1
    finally:
        session.close()


def test_passenger_response_has_snapshot_time_for_shared_display_clock():
    session, _ = make()
    session.load(CSV)
    session.open_control()
    before = session.engine.time_s
    answer = session.passengers()
    assert answer['state_time'] == session.epoch_time()
    assert answer['scenario_id'] == session.scenario_id
    assert session.engine.time_s == before


def test_loading_reports_forecast_preparation_before_publication(monkeypatch):
    from engine.simulation.scenario_engine import ScenarioEngine
    events = []
    calls = []
    class Forecasts:
        def estimate_to_entry(self, route, heading):
            calls.append(heading)
            if len(calls) == 1:
                raise ValueError('forecast unavailable: preserve fallback')
    # Exercise real warmup routes without a native library or moving live pilots.
    original = ScenarioEngine._warm_entry_estimates
    def warm(engine, on_prepare=None):
        pilots = engine.pilots
        before = engine.time_s
        engine.pilots = Forecasts()
        try:
            original(engine, on_prepare)
            assert engine.time_s == before
        finally:
            engine.pilots = pilots
    monkeypatch.setattr(ScenarioEngine, '_warm_entry_estimates', warm)
    session, _ = make()
    session.load(CSV, on_progress=lambda *event: events.append(event))
    assert events[0][0] == 'initialize'
    assert [e for e in events if e[0] == 'forecast'] == [
        ('forecast', 0, 2), ('forecast', 1, 2), ('forecast', 2, 2)]
    assert len(calls) == 2
    assert events[-1][0] == 'publish'
    assert session.description()['state'] == 'ready'


# ---------------------------------------------------------------- the ground crew and the battery on the wire


def test_the_wire_entity_carries_the_battery_the_energy_model_has():
    session, clock = make()
    session.load(CSV)
    session.open_control()
    uam = [e for e in session.entities() if e.kind == "uam"]
    assert uam, "the day's aircraft are on the wire once the console is open"
    for entity in uam:
        assert entity.battery_pct is not None and 0 <= entity.battery_pct <= 100
        assert entity.charge_state in ("disconnected", "connecting", "charging", "complete", "unavailable")


def _crew_day(steps=900, until=None):
    """Play the test day at 4x and hand every passengers answer, with the aircraft as they were, to `until`."""
    session, clock = make()
    session.load(CSV)
    session.open_control()
    session.play()
    session.set_speed(4)
    for _ in range(steps):
        clock.tick(2)
        session.tick()
        if until(session, session.passengers()):
            break
    return session


def _segment_at(row, now):
    return next((s for s in row["segments"] if s["t0"] <= now and (s["t1"] is None or now < s["t1"])), None)


def _local(layout, point):
    from models import passenger_boarding as boarding
    return boarding.deck_axes(layout)[2](point)


def test_each_stand_has_its_three_crew_waiting_in_its_lounge_whatever_is_happening():
    """Nobody appears from nowhere (2026-11-25): every stand's stair hand, marshaller and charging hand have a place
    inside its lounge (`crew_stations`, sent with every answer); the display stands anybody without a job there, facing
    the stand. Rows come only for those with something to do, and say who they are by stand, not by aircraft."""
    from models import passenger_boarding as boarding
    owners = set()

    def until(session, answer):
        assert answer["crew_schema"] == 2 and answer["crew_asset_id"]
        owners.update(row["owner"] for row in answer["crew"])
        return answer["time_s"] > 6.6 * 3600
    session = _crew_day(until=until)
    answer = session.passengers()
    stations = answer["crew_stations"]
    stands = {(v["id"], p["gate"]) for v in VERTIPORTS for p in v["layout"]["boarding_points"] if p.get("lounge")}
    assert {(deck, stand) for deck, s in stations.items() for stand in s["stands"]} == stands
    assert {owner.split(":")[0] for owner in owners} <= set(boarding.CREW_ROLES) and owners
    for deck, station in stations.items():
        layout = next(v["layout"] for v in VERTIPORTS if v["id"] == deck)
        local = boarding.deck_axes(layout)[0]
        for stand, (lon, lat, dlon, dlat, bearing) in station["stands"].items():
            lounge = next(p for p in layout["boarding_points"] if p["gate"] == stand)["lounge"]
            corners = [local(c) for c in lounge["corners_m"]]
            for k, role in enumerate(boarding.CREW_ROLES):
                spot = _local(layout, (lon + k * dlon, lat + k * dlat))
                assert math.dist(spot, boarding.crew_station(layout, stand, role)["spot"]) < 0.05
                assert _inside_convex(spot, corners), "inside the room"
            assert bearing == lounge["crew_m"]["bearing_deg"]
    for row in answer["crew"]:
        assert row["segments"] and row["owner"] == f"{row['role']}:{row['vertiport']}:{row['stand']}"


def _inside_convex(point, ring):
    signs = [(b[0] - a[0]) * (point[1] - a[1]) - (b[1] - a[1]) * (point[0] - a[0]) for a, b in zip(ring, ring[1:] + ring[:1])]
    return all(s > 0 for s in signs) or all(s < 0 for s in signs)


def test_the_crew_walk_out_round_the_aircraft_do_their_job_and_walk_back_in():
    """The charging hand: out of the lounge to the cabinet, the cable to the port, plugs in from beside the aircraft (not
    from inside it) and back in; charged, out again, unplugs, the cable back to the cabinet, and in. The marshaller: out to
    the post as the taxi begins, there until it is over, back in. The stair hand of an arriving aircraft: out as it taxis
    in, waiting a few metres short of the stair; then to the stair, there while people get off, and back in. No walk
    passes through an aircraft standing on the deck (2026-11-25: "충전 요원 -> 비행기 뚫고 들어감")."""
    from models import passenger_boarding as boarding
    orders, charger_seen, stair_wait, problems = {}, {}, None, []

    def until(session, answer):
        nonlocal stair_wait
        now = answer["time_s"]
        engine = session.engine
        for row in answer["crew"]:
            current = _segment_at(row, now)
            action = current["action"] if current else "standby"
            order = orders.setdefault(row["owner"], [])
            if not order or order[-1] != action:
                order.append(action)
            if row["role"] == "charger":
                for s in row["segments"]:
                    # A second stand can start charging before the first hand returns.
                    charger_seen.setdefault(row["owner"], {}).setdefault(s["action"], (row, s))
            if row["role"] == "stair" and action == "ready":
                stair_wait = stair_wait or (row, current)
            # nothing walked or stood through an aircraft standing on this deck
            layout = engine._layout(row["vertiport"])
            rings = [ring for other in engine.aircraft.values()
                     if other.phase in ("parked", "gate_out") and not other.airborne and other.speed_mps <= 0.05
                     and row["vertiport"] in (other.vertiport, (other.flight or {}).get("origin") if other.phase == "gate_out" else None)
                     for ring in boarding.parked_rings(layout, other.asset_id, other.longitude, other.latitude, other.heading or 0, margin=0.0)]
            if current and rings:
                for a, b in zip(current["path"], current["path"][1:] or current["path"]):
                    for k in range(11):
                        p = _local(layout, (a[0] + (b[0] - a[0]) * k / 10, a[1] + (b[1] - a[1]) * k / 10))
                        if any(boarding._inside_ring(p, ring) for ring in rings):
                            problems.append((row["owner"], action))
                            break
        done = [o for k, o in orders.items() if k.startswith("charger") and "home" in o]
        return done and stair_wait and any("home" in o and "signal" in o for k, o in orders.items() if k.startswith("marshaller"))
    _crew_day(steps=1200, until=until)
    assert not problems, f"walked into an aircraft: {problems[:5]}"
    owner = next(k for k, o in orders.items() if k.startswith("charger") and "home" in o)
    charging = orders[owner]
    charger_seen = charger_seen[owner]
    expected = ["out", "walk", "plug", "back", "return", "unplug", "stow", "home"]
    # in that order (an eight-second step can step over the shorter ones), from the lounge and back to it
    assert [a for a in charging if a in expected] == [a for a in expected if a in charging] and charging[-1] in ("home", "standby")
    row, walk = charger_seen["walk"]
    assert walk["cable"] and charger_seen["stow"][1]["cable"] and not charger_seen["out"][1]["cable"]
    assert walk["path"][0] == charger_seen["out"][1]["path"][-1], "the cable is taken from where they reached the cabinet"
    plug = charger_seen["plug"][1]
    assert plug["path"][0] == walk["path"][-1] and plug["t1"] - plug["t0"] == pytest.approx(6.0)
    assert charger_seen["out"][1]["path"][0] == row["spot"] and charger_seen["home"][1]["path"][-1] == row["spot"]
    marshal = next(o for k, o in orders.items() if k.startswith("marshaller") and "home" in o)
    assert marshal.index("out") < marshal.index("home") and ("signal" in marshal or "idle" in marshal)
    row, ready = stair_wait
    assert ready["t1"] is None, "waiting until the aircraft has stopped"
    # The walk can be shorter than the eight seconds between observations.
    # Check the actual timeline of this crew member, including the handoff.
    walk = next(s for s in row["segments"] if s["action"] == "out")
    assert walk["t0"] < walk["t1"] == ready["t0"]


def test_ground_crew_and_walk_share_stair_times_without_a_second_path():
    def check(session, answer):
        for row in answer["aircraft"]:
            if row["phase"] != "boarding":
                continue
            source = session.engine.aircraft[row["aircraft_id"]].route.boarding.get("crew")
            if not source:
                continue
            assert row["walk"]["crew"] == {k: source[k] for k in ("at_post_s", "hold_s") if k in source}
            return True
        return False
    session = _crew_day(until=check)
    try:
        assert check(session, session.passengers())
    finally:
        session.close()


def test_the_next_party_comes_up_before_boarding():
    """A parked aircraft's next passengers come up in the lounge's lift and queue about ten minutes before the flight."""
    from models.passenger_boarding import GATHER_S
    found = {}

    def until(session, answer):
        for walk in answer["aircraft"]:
            if walk["phase"] == "gathering":
                found.setdefault("walk", walk)
        return "walk" in found
    _crew_day(until=until)
    gathering = found["walk"]
    walk = gathering["walk"]
    assert walk["gathering"] is True and -GATHER_S <= gathering["elapsed_s"] <= -0.5 and gathering["on_board"] == 0
    assert len(walk["lounge"]["gather"]) == gathering["count"] == len(walk["lounge"]["queue"])


@pytest.mark.parametrize('already_recorded', [0, 49990, 50000])
def test_diagnostic_recording_only_visits_unwritten_history(tmp_path, already_recorded):
    diagnostics = [{'diagnostic_sequence': n, 'payload': {'candidate': n % 7}} for n in range(1, 50001)]
    written = []
    recorder = ScenarioRecorder(tmp_path, 'diagnostics')
    recorder.diagnostic = lambda item: written.append(dict(item))
    session = ScenarioSession.bare(engine=ScenarioEngine.bare(time_s=123.0, diagnostics=diagnostics), recorder=recorder,
                                   _last_record=123.0, _recorded_diagnostic_sequence=already_recorded)

    session._record()

    assert written == [{'diagnostic_sequence': n, 'payload': {'candidate': n % 7}}
                       for n in range(already_recorded + 1, 50001)]
    assert session._recorded_diagnostic_sequence == 50000
    assert session.engine.time_s == 123.0
    session._record()
    assert len(written) == 50000 - already_recorded
    recorder.close()


def test_diagnostic_recording_preserves_order_after_prefix_trim_and_sequence_gaps(tmp_path):
    written = []
    recorder = ScenarioRecorder(tmp_path, 'diagnostics')
    recorder.diagnostic = lambda item: written.append(dict(item))
    session = ScenarioSession.bare(engine=ScenarioEngine.bare(time_s=123.0, diagnostics=[
        {'diagnostic_sequence': n, 'payload': f'diagnostic-{n}'}
        for n in (40001, 50000, 50004, 50107)]), recorder=recorder, _last_record=123.0, _recorded_diagnostic_sequence=50000)

    session._record()
    session.engine.diagnostics[:] = [
        {'diagnostic_sequence': 70000, 'payload': 'all previous entries trimmed'}]
    session._record()

    assert written == [
        {'diagnostic_sequence': 50004, 'payload': 'diagnostic-50004'},
        {'diagnostic_sequence': 50107, 'payload': 'diagnostic-50107'},
        {'diagnostic_sequence': 70000, 'payload': 'all previous entries trimmed'}]
    assert session._recorded_diagnostic_sequence == 70000
    recorder.close()


def test_diagnostic_cursor_starts_over_when_scenario_is_reset(tmp_path):
    session, _ = make(tmp_path)
    session.load(CSV)
    session.engine._diagnostic(session.engine.time_s, 'test', 'before_reset', value=1)
    session._record()
    previous_recorder = session.recorder
    previous_recorder._wait()
    before = (previous_recorder.directory / 'diagnostics.jsonl').read_text(encoding='utf-8')

    session.reset()
    assert session.recorder is not previous_recorder
    assert session._recorded_diagnostic_sequence == 0
    session.engine._diagnostic(session.engine.time_s, 'test', 'after_reset', value=2)
    session._record()
    session.recorder._wait()
    after = (session.recorder.directory / 'diagnostics.jsonl').read_text(encoding='utf-8')
    assert [json.loads(line)['kind'] for line in before.splitlines()] == ['before_reset']
    assert [json.loads(line)['kind'] for line in after.splitlines()] == ['after_reset']
    assert json.loads(before)['diagnostic_sequence'] == json.loads(after)['diagnostic_sequence'] == 1
    session.recorder.close()


def test_a_day_is_built_apart_from_the_decks_and_put_on_them_at_once():
    session, _ = make()
    prepared = None
    try:
        first = session.load(CSV)
        original = session.engine
        phases = []
        prepared = session.prepare(CSV, name="검토한 시간표", on_progress=lambda phase, *_: phases.append(phase))
        # Building touched nothing: the day on the decks is the one loaded before.
        assert session.engine is original and session.scenario_id == first["scenario_id"]
        assert prepared.engine is not None and "publish" not in phases
        # A refusal keeps the built day for another try.
        session.open_control()
        with pytest.raises(PermissionError):
            session.publish(prepared)
        assert prepared.engine is not None and session.engine is original
        session.close_control()
        built = prepared.engine
        answer = session.publish(prepared)
        assert session.engine is built and prepared.engine is None
        assert answer["scenario_id"] == session.scenario_id != first["scenario_id"]
        assert session.name == "검토한 시간표" and session.state == "ready"
        with pytest.raises(ValueError, match="이미"):
            session.publish(prepared)
        prepared.close()   # nothing left to close, and the published day is untouched
        assert session.engine is built
    finally:
        if prepared is not None:
            prepared.close()
        session.clear()

def test_console_adoption_is_explicit_and_does_not_stop_replay_or_reset_the_day(tmp_path):
    api, day, clock = client(tmp_path)
    path = "/api/simulation/scenario"
    assert api.post(path, content=CSV.encode()).status_code == 201
    def command(tab, action, **kw):
        return api.post(path+"/control", headers={"X-AeroDT-Console": tab}, json={"action": action, **kw})

    opened = command("one", "open_control").json()
    key = opened["scenario_id"]
    assert command("one", "play").json()["state"] == "playing"
    assert command("two", "open_control").status_code == 409
    assert command("two", "close_control", speed=4).status_code == 409
    assert api.delete(path).status_code == 409
    assert api.post(path+"/control", json={"action":"stop"}).status_code == 409
    assert day.speed != 4 and day.control_open
    assert command("one", "release_control").status_code == 200
    assert day.control_open and day.state == "playing"
    assert command("two", "open_control").json()["scenario_id"] == key
    assert command("one", "release_control").status_code == 409
    assert command("one", "pause").status_code == 409
    clock.tick(21)
    assert command("two", "renew_control").status_code == 200
    clock.tick(15)
    assert command("one", "open_control").status_code == 409
    # Lost tab, no unload event. Reading state may not take ownership.
    clock.tick(31)
    assert api.get(path+"/status").json()["state"] == "playing"
    assert command("one", "close_control").status_code == 409
    assert command("one", "open_control").json()["scenario_id"] == key
    assert command("two", "stop").status_code == 409
    assert command("one", "close_control",scenario_id="old").status_code == 409
    assert command("one", "close_control",scenario_id=key).json()["control_open"] is False
    assert api.delete(path, headers={"X-AeroDT-Console":"one","X-AeroDT-Scenario":"wrong"}).status_code == 409
    assert api.delete(path, headers={"X-AeroDT-Console":"one","X-AeroDT-Scenario":key}).json()["loaded"] is False
    assert api.post(path, content=CSV.encode()).status_code == 201
    assert api.delete(path, headers={"X-AeroDT-Console":"one","X-AeroDT-Scenario":key}).status_code == 409
    assert day.engine is not None


def test_invalid_control_command_is_atomic_and_does_not_change_speed():
    api, day, _ = client()
    api.post("/api/simulation/scenario", content=CSV.encode())
    speed=day.speed
    assert api.post("/api/simulation/scenario/control", json={"action":"invalid","speed":4}).status_code==422
    assert day.speed==speed


def test_console_reload_can_exchange_its_previous_id_exactly_once():
    api, day, _ = client()
    path = "/api/simulation/scenario/control"
    day.load(CSV)
    def adopt(tab, previous=None, expected=None):
        headers={"X-AeroDT-Console":tab}
        if previous: headers["X-AeroDT-Previous-Console"]=previous
        return api.post(path,headers=headers,json={"action":"open_control","scenario_id":expected})
    assert adopt('old').status_code==200
    key=day.scenario_id
    assert adopt('copy','old').status_code==409
    assert adopt('fresh','old',key).status_code==200
    assert adopt('copy','old',key).status_code==409
    assert api.post(path,headers={'X-AeroDT-Console':'old'},json={'action':'release_control'}).status_code==409
    assert api.post(path,headers={'X-AeroDT-Console':'fresh'},json={'action':'renew_control'}).status_code==200

def test_only_the_operating_console_can_bind_departure_weather_until_reset(tmp_path):
    from solutions.aam.integrated_operations.mission.scenario_pilots import ScenarioPilots
    from types import SimpleNamespace
    weather = dict(version=1, temperature_c=-3, pressure_hpa=1010, wind_north_mps=1,
                   wind_east_mps=2, rain_mm_h=0, snow_water_mm_h=2)
    session = ScenarioSession(vertiports=lambda: VERTIPORTS, network=lambda: NETWORK,
                              pilots_factory=lambda: ScenarioPilots(SimpleNamespace(create_weather_v1=True)),
                              directory=tmp_path, now=Clock())
    try:
        session.load(CSV)
        session.console_command('a', 'open_control')
        with pytest.raises(PermissionError):
            session.console_command('b', 'play', flight_weather=weather)
        with pytest.raises(ValueError, match="flight_weather"):
            session.console_command('a', 'play', flight_weather={**weather, 'wind_east_mps': 16})
        assert session.state == 'ready'
        status = session.console_command('a', 'play', flight_weather=weather)
        assert status['flight_weather'] == weather == session.description()['flight_weather']
        status['flight_weather']['rain_mm_h'] = 99
        assert session.status()['flight_weather'] == weather
        session.pause()
        with pytest.raises(ValueError, match="flight_weather"):
            session.console_command('a', 'play', flight_weather={**weather, 'temperature_c': 20})
        assert session.state == 'paused'
        assert session.console_command('a', 'play')['flight_weather'] == weather
        assert session.engine.pilots.flight_weather == weather
        session.pause()
        session.reset()
        assert session.engine.pilots.flight_weather is None
        assert 'flight_weather' not in session.status()
    finally:
        session.close()


def test_kinematic_session_cannot_claim_to_have_flown_in_weather():
    session, _ = make()
    try:
        session.load(CSV)
        with pytest.raises(ValueError, match="flight_weather"):
            session.console_command(None, "play", flight_weather=dict(version=1, temperature_c=-3,
                pressure_hpa=1010, wind_north_mps=1, wind_east_mps=2, rain_mm_h=0, snow_water_mm_h=2))
        assert session.state == "ready"
    finally:
        session.close()
