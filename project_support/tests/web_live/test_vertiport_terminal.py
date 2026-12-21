"""The vertiport's passenger terminal in the studio: the floor laid out as a tycoon game builds it, and the day's
passengers run through it against the deck's own aircraft schedule (2026-11-23, user: "타이쿤처럼 실내도 테스트해 볼
수 있게, 연구처럼 — 도착, 부가시설, 식사, 체크인 — 좀 더 고도화해서")."""
import math
import tempfile
from pathlib import Path

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from communication.web.domains.uam.vertiport_studio_routes import create_vertiport_studio_router
from data.simulation.vertiport_design_records import VertiportDesignRecords
from digital_twin.model_library import terminal_design, vertiport_design
from digital_twin.simulation import terminal_flow, vertiport_capacity
from user_application.uam_mission.vertiport_studio import VertiportStudio


def day(hours=3, **operations):
    design = vertiport_design.template()
    deck = vertiport_capacity.analyze(design, {"hours": hours, **operations})
    return design, deck, vertiport_capacity.validate_operations({"hours": hours, **operations})


def run(terminal, hours=3, replications=3, seed=1):
    design, deck, ops = day(hours)
    return terminal_flow.simulate(terminal, deck["timeline"]["flights"], ops, replications=replications, seed=seed,
                                  window=(0.0, deck["timeline"]["window_s"]))


@pytest.fixture(scope="module")
def template():
    return terminal_design.template(["G1", "G2", "G3", "G4"])


def test_the_template_is_a_whole_terminal_with_the_studys_defaults(template):
    kinds = {item["kind"] for item in template["facilities"]}
    assert {"entrance", "exit", "kiosk", "id_check", "security_lane", "cafe_counter", "table_set", "shop", "restroom",
            "lounge_seats", "gate"} <= kinds
    assert sorted(item["stand"] for item in template["facilities"] if item["kind"] == "gate") == ["G1", "G2", "G3", "G4"]
    assert terminal_design.check(template, ["G1", "G2", "G3", "G4"]) == []
    p = template["passengers"]
    assert p["kiosk_share"] == 0.10 and p["arrive_before_min"] == [30.0, 15.0] and p["fnb_min"] == [15.0, 15.0]
    services = {item["kind"]: item["service_s"][0] for item in template["facilities"] if "service_s" in item}
    assert services["id_check"] == 23.8 and services["security_lane"] == 9.8, "the study's ID check and security times"
    assert template["congestion"]["weights"] == [0.1, 0.5, 0.4] and template["congestion"]["very_congested"] == 0.7


def test_a_terminal_names_what_is_wrong_with_it(template):
    with pytest.raises(ValueError, match=r"facilities\[0\]\.kind"):
        terminal_design.validate({"facilities": [{"id": "X", "kind": "rocket", "x": 0, "y": 0}]})
    with pytest.raises(ValueError, match="stand"):
        terminal_design.validate({"facilities": [{"id": "G", "kind": "gate", "x": 0, "y": 0, "stand": "G9"}]}, ["G1"])
    bare = terminal_design.validate({"facilities": [{"id": "K1", "kind": "kiosk", "x": 0, "y": 0}]})
    codes = {check["message"] for check in terminal_design.check(bare)}
    assert any("출입구" in m for m in codes) and any("보안 검색" in m for m in codes)
    stacked = dict(template, facilities=template["facilities"] + [dict(template["facilities"][2], id="K99")])
    assert any(check["code"] == "overlap" for check in terminal_design.check(stacked))


def test_a_facility_turns_about_its_middle_and_serves_from_its_front():
    item = {"id": "K", "kind": "kiosk", "x": 10.0, "y": 5.0, "heading_deg": 90.0}
    sx, sy = terminal_design.service_point(item)
    assert sx == pytest.approx(10.6) and sy == pytest.approx(5.0), "facing east, served from the east"
    q0, q1 = terminal_design.queue_slot(item, 0), terminal_design.queue_slot(item, 1)
    assert q1[0] > q0[0] > sx, "and the queue grows away from it"


def test_every_passenger_of_every_flight_comes_through_and_the_run_repeats_by_seed(template):
    first, again = run(template, seed=3), run(template, seed=3)
    assert first["summary"] == again["summary"], "the same draws give the same day"
    s = first["summary"]
    assert s["passengers"]["mean"] == pytest.approx(s["departing"]["mean"] + s["arriving"]["mean"], abs=0.01)
    served = {f["kind"]: 0 for f in first["facilities"]}
    for f in first["facilities"]:
        served[f["kind"]] += f["served"]
    assert served["id_check"] == pytest.approx(s["departing"]["mean"], abs=0.1), "every departing passenger shows an ID"
    assert served["security_lane"] == pytest.approx(s["departing"]["mean"], abs=0.1)
    assert served["gate"] == pytest.approx(s["departing"]["mean"], abs=0.1), "and boards at a gate"
    assert all(f["mean_wait_s"] >= 0 for f in first["facilities"])
    tracks = first["replay"]["passengers"]
    assert tracks and all(len(p["track"]) % 5 == 0 and p["track"][-2] == terminal_flow.STATES["gone"] for p in tracks)
    assert all(all(p["track"][k] <= p["track"][k + 5] + 1e-6 for k in range(0, len(p["track"]) - 5, 5)) for p in tracks[:200]), \
        "a track runs forward in time"


def test_a_second_id_desk_shortens_the_id_queue_as_in_the_study(template):
    busy = dict(template, passengers={**template["passengers"], "arrive_before_min": [12.0, 3.0]})
    one = run(busy, hours=3, replications=4)
    two = run(dict(busy, facilities=[dict(f, servers=2) if f["kind"] == "id_check" else f for f in busy["facilities"]]),
              hours=3, replications=4)
    wait = lambda result: next(a["mean_wait_s"] for a in result["areas"] if a["id"] == "id_check")
    assert wait(two) < wait(one)


def test_congestion_is_the_studys_weighted_sum_and_lateness_is_reported(template):
    result = run(template)
    weights = template["congestion"]["weights"]
    s = result["series"]["lounge"]
    a, b, c = max(s["occupants"]) or 1, max(s["wait_s"]) or 1, max(s["occupancy"]) or 1
    k = max(range(len(s["congestion"])), key=lambda i: s["congestion"][i])
    expected = weights[0] * s["occupants"][k] / a + weights[1] * s["wait_s"][k] / b + weights[2] * s["occupancy"][k] / c
    assert s["congestion"][k] == pytest.approx(expected, abs=2e-3)
    # passengers that turn up late make their flight late
    late = dict(template, passengers={**template["passengers"], "arrive_before_min": [-6.0 + 6.0, 0.0], "boarding_call_min": 1.0,
                                      "fnb_share": 1.0, "fnb_min": [60.0, 0.0]})
    slow = dict(late, facilities=[dict(f, service_s=[300.0, 0.0]) if f["kind"] == "security_lane" else f for f in late["facilities"]])
    lagging = run(slow, hours=2, replications=1)
    assert lagging["summary"]["late_flights"]["mean"] > 0
    assert any(f["late_s"] > 0 for f in lagging["flights"])


def test_the_wire_runs_the_terminal_and_a_study_keeps_it():
    app = FastAPI()
    folder = Path(tempfile.mkdtemp())
    app.include_router(create_vertiport_studio_router(VertiportStudio(VertiportDesignRecords(folder / "studies.json"))))
    client = TestClient(app)
    described = client.get("/api/v1/vertiport-studio/options").json()["terminal"]
    assert {k["id"] for k in described["kinds"]} == set(terminal_design.KINDS)
    design = client.post("/api/v1/vertiport-studio/template", json={}).json()["design"]
    built = client.post("/api/v1/vertiport-studio/terminal/template", json={"design": design}).json()
    assert built["checks"] == [] and built["schema_version"] == 1
    checked = client.post("/api/v1/vertiport-studio/terminal/check", json={"design": design, "terminal": built["terminal"]}).json()
    assert checked["checks"] == []
    result = client.post("/api/v1/vertiport-studio/terminal/analyze",
                         json={"design": design, "operations": {"hours": 2}, "terminal": built["terminal"], "replications": 2}).json()
    assert result["summary"]["replications"] == 2 and result["deck"]["window_s"] == 7200
    assert client.post("/api/v1/vertiport-studio/terminal/analyze",
                       json={"design": design, "terminal": built["terminal"], "replications": 0}).status_code == 422
    study = client.post("/api/v1/vertiport-studio/studies", json={"design": design, "terminal": built["terminal"]}).json()["study"]
    again = client.get(f"/api/v1/vertiport-studio/studies/{study['id']}").json()["study"]
    assert again["terminal"]["facilities"] == built["terminal"]["facilities"]
    plain = client.post("/api/v1/vertiport-studio/studies", json={"design": design}).json()["study"]
    assert "terminal" not in plain, "a study without a terminal stays as it was"


def test_the_floor_that_is_simulated_is_the_floor_that_is_drawn():
    """Every kind's size and anchor points are the facility model's own (terminal_furniture/manifest.json)."""
    import json
    manifest = json.loads((Path(__file__).resolve().parents[3] / "digital_twin/model_library/visual_assets/procedural/terminal_furniture/manifest.json")
                          .read_bytes())["kinds"]
    assert set(manifest) == set(terminal_design.KINDS)
    for kind, spec in terminal_design.KINDS.items():
        model = manifest[kind]
        assert list(spec["size"]) == pytest.approx(model["footprint_m"], abs=0.01), kind
        assert spec["height"] == pytest.approx(model["height_m"], abs=0.01), kind
        if spec["role"] in ("server", "dwell", "gate"):
            assert list(spec["service"]) == pytest.approx(model["service_m"], abs=0.01), kind
            assert list(spec["queue"]) == pytest.approx(model["queue_dir"], abs=1e-6), kind
        if "staff" in spec:
            assert list(spec["staff"]) == pytest.approx(model["staff_m"], abs=0.01), kind
        if "seats_m" in spec:
            flat = lambda rows: [value for row in rows for value in row]
            assert flat(spec["seats_m"]) == pytest.approx(flat(model["seats_m"]), abs=0.01), kind
