"""Offline speed benchmark contracts; these tests never open the live server."""
import json
import os
import subprocess
import sys

import pytest

from project_support.tools import simulation_speed_benchmark as bench


def test_benchmark_loads_each_selected_package_once_without_a_fleet_wide_default():
    from types import SimpleNamespace

    opened = []

    def choose(model):
        opened.append(model)
        return SimpleNamespace(abi=7, lib=SimpleNamespace(_name=model + ".dll"))

    libraries = SimpleNamespace(for_model=choose)
    flights = [{"asset_id": asset} for asset in ("kp2a", "joby_s4", "kp2a")]
    details = bench.load_models(libraries, flights)
    assert sorted(opened) == ["joby_tilt6", "kp2a_tilt"]
    assert details["native_abi"] == 7 and details["native_library"] is None
    assert set(details["native_libraries"]) == set(opened)
    assert details["native_libraries"]["joby_tilt6"]["path"] == "joby_tilt6.dll"
    assert details["native_libraries"]["joby_tilt6"]["tilt_count"] == 6
    assert bench.load_models(libraries, flights[:1])["native_library"] == "kp2a_tilt.dll"


def test_snapshot_digest_is_order_stable_and_detects_changed_state():
    first = [{"aircraft_id": "B", "latitude_deg": 37.1},
             {"aircraft_id": "A", "latitude_deg": 37.2}]
    reversed_states = list(reversed(first))
    assert bench.snapshot_digest(first) == bench.snapshot_digest(reversed_states)
    changed = [{"aircraft_id": "B", "latitude_deg": 37.3}, first[1]]
    assert bench.snapshot_digest(first) != bench.snapshot_digest(changed)


def test_run_window_separates_warmup_and_measurement_and_caps_slices():
    advanced = []
    now = [0.0]

    def advance(seconds):
        advanced.append(seconds)
        now[0] += 0.02

    result = bench.run_window(advance, requested_speed=10, warmup_sim_s=1.0,
                              measure_sim_s=2.0, max_wall_s=1.0,
                              monotonic=lambda: now[0])
    assert result["warmup"]["sim_s"] == pytest.approx(1.0)
    assert result["measured"]["sim_s"] == pytest.approx(2.0)
    assert all(0 < step <= 1.2 + 1e-9 for step in advanced)
    assert result["measured"]["wall_s"] > 0
    assert result["measured"]["capacity_x"] > 0


def test_paced_window_waits_for_requested_rate_without_claiming_capacity():
    now = [0.0]
    advanced = []

    def advance(seconds):
        advanced.append(seconds)
        now[0] += 0.01

    def sleep(seconds):
        now[0] += seconds

    result = bench.run_window(advance, requested_speed=2, warmup_sim_s=0,
                              measure_sim_s=1, max_wall_s=2,
                              monotonic=lambda: now[0], sleep=sleep, paced=True)
    measured = result["measured"]
    assert measured["sim_s"] == pytest.approx(1)
    assert measured["effective_x"] <= 2.01
    assert measured["target_attainment"] <= 1.01
    assert sum(advanced) == pytest.approx(1)


def test_run_bounded_terminates_sleeping_child():
    result = bench.run_bounded([sys.executable, "-c", "import time; time.sleep(5)"], timeout_s=0.1)
    assert result["status"] == "timeout"
    assert result["elapsed_wall_s"] < 2


def test_source_manifest_rejects_missing_or_wrong_fleet(tmp_path):
    csv = tmp_path / "day.csv"
    csv.write_text("flight_plan_id,aircraft_id\nF1,A1\nF2,A2\n", encoding="utf-8")
    manifest = bench.source_manifest(csv)
    assert manifest["flights"] == 2 and manifest["aircraft"] == 2
    assert len(manifest["sha256"]) == 64
    with pytest.raises(ValueError, match="기체"):
        bench.require_fleet(manifest, 115)


@pytest.fixture
def sample_day(tmp_path):
    from digital_twin.model_library.vertiport_layout import validate_definition

    ports = []
    for identifier, name, latitude, longitude in (("V1", "출발", 37.525, 126.920),
                                                   ("V2", "도착", 37.478, 126.941)):
        definition = validate_definition({"name": name, "latitude": latitude,
                                          "longitude": longitude, "heading_deg": 0,
                                          "gates": 4, "platform_height_m": 20,
                                          "fatos": [{"role": "takeoff"}, {"role": "landing"}]})
        ports.append(dict(definition, id=identifier))
    port_file = tmp_path / "vertiports.json"
    port_file.write_text(json.dumps({"vertiports": ports}), encoding="utf-8")

    nodes = [{"id": "W1", "name": "중간", "latitude": 37.5, "longitude": 126.93,
              "altitude_m": 304.8, "altitude_reference": "agl"}]
    links = [{"id": "L1", "from": "fato:V1:F1", "to": "W1", "segment": "C",
              "width_m": None, "name": "출발"},
             {"id": "L2", "from": "W1", "to": "fato:V2:F2", "segment": "G",
              "width_m": None, "name": "도착"}]
    route_file = tmp_path / "routes.json"
    route_file.write_text(json.dumps({"nodes": nodes, "links": links}), encoding="utf-8")

    schedule_file = tmp_path / "day.csv"
    schedule_file.write_text(
        "flight_plan_id,aircraft_id,seat_capacity,passenger_count,origin_vertiport_id,"
        "destination_vertiport_id,departure_stand_id,departure_fato_id,arrival_stand_id,"
        "arrival_fato_id,off_block_time,touchdown_time,flight_status,scenario_date\n"
        "F1,A1,4,2,V1,V2,G1,F1,G2,F2,06:30:00,07:00:00,ready,2026-10-10\n",
        encoding="utf-8")

    return bench.load_operating_context(schedule_file, port_file, route_file)


def test_operating_context_reads_supplied_files_without_rescaling(sample_day):
    context = sample_day
    assert [port["id"] for port in context["ports"]] == ["V1", "V2"]
    assert [node["id"] for node in context["network"]["nodes"]] == ["W1"]
    assert [link["id"] for link in context["network"]["links"]] == ["L1", "L2"]
    assert [aircraft["aircraft_id"] for aircraft in context["schedule"]["aircraft"]] == ["A1"]
    assert context["schedule"]["flights"][0]["off_block_s"] == 6 * 3600 + 30 * 60
    assert context["schedule"]["problem_count"] == 0


def test_integrated_benchmark_records_each_second_and_preserves_native_time_at_speed(sample_day, tmp_path, monkeypatch):
    from communication.python.native_model_artifacts import artifact_path
    from digital_twin.model_library import vehicle_flight_models
    from digital_twin.simulation.scenario_engine import ScenarioEngine
    from types import SimpleNamespace

    try:
        artifact_path("pilot", vehicle_flight_models.for_aircraft("projectairsim_airtaxi").native_variant)
    except ValueError as error:
        pytest.skip(str(error))
    advance = ScenarioEngine.advance_playback

    def short_history(engine, to_s):
        # Simulate a long day's inspection buffer dropping already observed
        # events while the recorder is still open. Keep the last as an anchor.
        del engine.events[:-1]
        return advance(engine, to_s)

    results = []
    for speed in (1, 8):
        if speed == 8:
            monkeypatch.setattr(ScenarioEngine, 'advance_playback', short_history)
        args = SimpleNamespace(workers=1, speed=speed, pace="unpaced", no_record=False,
                               warmup_sim_s=1.13, measure_sim_s=5., timeout_wall_s=30.)
        case = bench._integrated_case(sample_day, args, tmp_path / str(speed))
        assert case["physics_failures"] == 0
        assert case["warmup_end_time_s"] == case["summary"]["opens_s"] + 1.
        assert case["summary"]["time_s"] == case["summary"]["opens_s"] + 6.
        assert case["recording"]["rows"] == 6
        assert case["events"] == case["recording"]["events"] > 1
        results.append((case["warmup_state_sha256"], case["state_sha256"], case["event_sha256"]))
    assert results[0] == results[1]


def test_operating_day_worker_policy_is_available_for_recorded_integrated_windows(tmp_path):
    common = ["--workers", "24", "--speed", "8", "--operating-day-pool", "--output", str(tmp_path / "x.json")]
    assert bench.parse_args(["--mode", "integrated", "--aircraft", "115", *common]).operating_day_pool
    with pytest.raises(SystemExit):
        bench.parse_args(["--mode", "native", "--aircraft", "100", *common])


def test_cli_rejects_non_operational_integrated_fleet_size(tmp_path):
    with pytest.raises(SystemExit):
        bench.parse_args(["--mode", "integrated", "--aircraft", "200",
                          "--workers", "4", "--speed", "2", "--output", str(tmp_path / "x.json")])


def test_results_are_written_once_without_overwriting(tmp_path):
    output = tmp_path / "case.json"
    bench.write_result(output, {"status": "ok", "state_sha256": "abc"})
    assert json.loads(output.read_text(encoding="utf-8"))["state_sha256"] == "abc"
    with pytest.raises(FileExistsError):
        bench.write_result(output, {"status": "overwrite"})


def test_advance_pilot_batch_uses_all_pilots_and_native_resolution():
    calls = []
    times = {}

    class Answer:
        def __init__(self, aircraft_id):
            self.aircraft_id = aircraft_id

        def result(self):
            return {"latitude_deg": 37.0, "aircraft_id": self.aircraft_id,
                    "physics_time_s": times[self.aircraft_id], "done": False}

    class Pilots:
        workers = 4

        def submit_many(self, requests):
            calls.extend(requests)
            for aircraft_id, seconds, _ in requests:
                times[aircraft_id] = times.get(aircraft_id, 0) + seconds
            return [Answer(request[0]) for request in requests]

    states = bench.advance_pilot_batch(Pilots(), [f"A{i}" for i in range(10)], 0.6)
    assert len(states) == 10
    assert len(calls) == 30
    assert {aircraft for aircraft, _, _ in calls} == {f"A{i}" for i in range(10)}
    assert all(seconds == pytest.approx(.2) for _, seconds, _ in calls)


def test_completed_window_with_physics_failure_is_not_reported_as_success():
    assert bench.result_status({"windows": {"measured": {"complete": True}},
                                "physics_failures": 1}) == "physics_failure"
    assert bench.result_status({"windows": {"measured": {"complete": False}},
                                "physics_failures": 0}) == "wall_limit"


def test_phase_callback_can_capture_actual_warmup_fleet_state():
    elapsed = [0.0]
    phases = []
    bench.run_window(lambda step: elapsed.__setitem__(0, elapsed[0] + .01),
                     requested_speed=1, warmup_sim_s=.4, measure_sim_s=.4,
                     max_wall_s=1, monotonic=lambda: elapsed[0],
                     on_phase_end=lambda name: phases.append(name))
    assert phases == ["warmup", "measured"]


def test_native_failure_names_the_aircraft_instead_of_disappearing():
    class Answer:
        def result(self):
            raise RuntimeError("integrator failed")

    class Pilots:
        workers = 1

        def submit_many(self, requests):
            return [Answer() for _ in requests]

    with pytest.raises(RuntimeError, match="A17.*integrator failed"):
        bench.advance_pilot_batch(Pilots(), ["A17"], .2)


@pytest.mark.parametrize("physics_time,done", [(0.0, False), (.2, True)])
def test_native_window_rejects_stalled_or_completed_pilot(physics_time, done):
    class Answer:
        def result(self):
            return {"physics_time_s": physics_time, "done": done, "phase_index": 6}

    class Pilots:
        workers = 1

        def submit_many(self, requests):
            return [Answer() for _ in requests]

    with pytest.raises(RuntimeError, match="A17"):
        bench.advance_pilot_batch(Pilots(), ["A17"], .2)


@pytest.mark.skipif(os.name != "nt", reason="Windows process priority")
def test_benchmark_child_can_lower_its_own_priority():
    child = subprocess.run([sys.executable, "-c",
                            "from project_support.tools.simulation_speed_benchmark import _lower_priority; print(_lower_priority())"],
                           text=True, capture_output=True, check=True)
    assert child.stdout.strip() == "True"


def test_native_progress_reports_each_pilot_phase_altitude_and_physics_time():
    states = [{"aircraft_id": "A1", "phase_index": 2, "altitude_m": 83.5,
               "physics_time_s": 60, "done": False},
              {"aircraft_id": "A2", "phase_index": 3, "altitude_m": 143.0,
               "physics_time_s": 60, "done": False}]
    progress = bench.native_progress(states)
    assert progress["phase_counts"] == {"2": 1, "3": 1}
    assert progress["pilot_states"]["A2"] == {"phase_index": 3, "altitude_m": 143.0,
                                               "physics_time_s": 60.0, "done": False}


def test_native_quarter_second_requests_allow_four_millisecond_remainder():
    class Answer:
        def __init__(self, pilot):
            self.pilot = pilot

        def result(self):
            return {"physics_time_s": int((self.pilot.requested + 1e-9) / .004) * .004,
                    "done": False, "phase_index": 2}

    class Pilots:
        workers = 1
        requested = 0.0

        def submit_many(self, requests):
            self.requested += requests[0][1]
            return [Answer(self)]

    pilots = Pilots()
    previous = None
    for index in range(4):
        previous = bench.advance_pilot_batch(pilots, ["A1"], .25, previous,
                                             requested_start_s=index * .25)
    assert previous[0]["physics_time_s"] == pytest.approx(1.0)


def test_native_substep_stall_is_rejected_once_lag_reaches_four_milliseconds():
    class Answer:
        def result(self):
            return {"physics_time_s": 0.0, "done": False, "phase_index": 2}

    class Pilots:
        workers = 1

        def submit_many(self, requests):
            return [Answer()]

    pilots = Pilots()
    previous = None
    for index in range(3):
        previous = bench.advance_pilot_batch(pilots, ["A1"], .001, previous,
                                             requested_start_s=index * .001)
    with pytest.raises(RuntimeError, match="A1.*stalled"):
        bench.advance_pilot_batch(pilots, ["A1"], .001, previous,
                                  requested_start_s=.003)
