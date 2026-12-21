"""VertiSim presets and starting conditions (2026-12-16, ADR 20261216_vertiport_route_presets).

The installed map vertiports are offered as whole studies: the deck as the map draws it, half its stands already
holding an aircraft, and the passenger floor fitted under the deck at its size and in its shape. The deck schedule
takes parked aircraft by stand, a hold before departure and a limit on how long an arrival waits in the air.
"""
import json
import math
import tempfile
from pathlib import Path

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from communication.web.domains.uam.vertiport_studio_routes import create_vertiport_studio_router
from data.simulation.vertiport_design_records import VertiportDesignRecords
from digital_twin.model_library import terminal_design, vertiport_design, vertiport_layout
from digital_twin.simulation import terminal_flow, vertiport_capacity
from user_application.uam_mission.vertiport_studio import VertiportStudio, region_of

ROOT = Path(__file__).resolve().parents[3]
INSTALLED = ROOT / "data/workspace/simulation/vertiports.json"


def definitions():
    """A spread of map vertiports: every pattern family the map uses, both design aircraft, a deck on the ground."""
    out = []
    for index, (pattern, gates, fatos, d, height, group) in enumerate((
            ("split", 8, 4, 16.0, 30.0, "수도권"), ("radial", 12, 4, 16.0, 12.0, "수도권"), ("double", 4, 2, 16.0, 20.0, "수도권"),
            ("split", 8, 4, 12.0, 20.0, "울산 실증"), ("radial", 8, 4, 12.0, 50.0, "울산"), ("row", 4, 1, 12.0, 1.0, "시험장"))):
        definition = vertiport_layout.validate_definition({
            "id": f"VP{index + 1:03d}", "name": f"시험 {index + 1}", "group": group, "latitude": 37.5, "longitude": 127.0,
            "heading_deg": 30.0 * index, "pattern": pattern, "gates": gates, "vehicle_d_m": d, "platform_height_m": height,
            "fatos": [{"role": "both"} for _ in range(fatos)]})
        out.append(dict(definition, layout=vertiport_layout.generate_layout(definition)))
    return out


def installed():
    if not INSTALLED.is_file():
        return []
    records = json.loads(INSTALLED.read_text(encoding="utf-8"))["vertiports"]
    return [dict(vertiport_layout.validate_definition(r), layout=vertiport_layout.generate_layout(vertiport_layout.validate_definition(r)))
            for r in records]


def studio(records):
    return VertiportStudio(VertiportDesignRecords(Path(tempfile.mkdtemp()) / "studies.json"), installed=lambda: records)


def test_areas_are_named_as_the_operator_names_them():
    assert [region_of(g) for g in ("수도권", "서울 도심", "울산", "울산 실증", "시험장", "", None)] == \
        ["서울권", "서울권", "울산권", "울산권", "시험장", "미분류", "미분류"]


@pytest.mark.parametrize("source", ["spread", "installed"])
def test_every_installed_vertiport_opens_as_a_whole_study(source):
    records = definitions() if source == "spread" else installed()
    if not records:
        pytest.skip("no installed vertiports in this workspace")
    found = studio(records)
    listed = found.presets()
    assert [p["id"] for p in listed] == [r["id"] for r in records]
    for item in listed:
        preset = found.preset(item["id"])
        design, operations, terminal = preset["design"], preset["operations"], preset["terminal"]
        stands = [s["id"] for s in design["stands"]]
        assert not [c for c in preset["checks"] if c["level"] == "error"], item["name"]
        # Arrivals and departures are turned off the pads round a FATO in the middle (원형 배치) where there is room.
        assert not [c for c in preset["checks"] if c["code"] == "flight_path_over_pad"], (item["name"], preset["checks"][:2])
        assert len(stands) == item["stands"] and len(design["fatos"]) == item["fatos"]
        # Half the stands hold an aircraft when the day starts, at least one, all ready (the route study's automatic rule).
        assert [p["stand"] for p in operations["initial_stands"]] == stands[:max(1, math.ceil(len(stands) / 2))]
        assert operations["seats"] == (6 if design["vehicle_d_m"] >= 16 else 4 if design["vehicle_d_m"] >= 12 else 2)
        # The passenger floor is the storey under this deck, at its size, with a gate at every stand and nothing wrong.
        storey = vertiport_design.terminal_storey(design)
        xs, ys = [p[0] for p in storey["outline_m"]], [p[1] for p in storey["outline_m"]]
        assert terminal["floor"]["width_m"] == pytest.approx(max(xs) - min(xs), abs=0.05), item["name"]
        assert terminal["floor"]["depth_m"] == pytest.approx(max(ys) - min(ys), abs=0.05), item["name"]
        gates = {f["stand"] for f in terminal["facilities"] if f["kind"] == "gate"}
        assert gates == set(stands), item["name"]
        assert preset["terminal_checks"] == [], (item["name"], preset["terminal_checks"][:3])
        assert {f["kind"] for f in terminal["facilities"]} >= {"entrance", "exit", "kiosk", "id_check", "security_lane", "gate"}
        lanes = sum(1 for f in terminal["facilities"] if f["kind"] == "security_lane")
        assert lanes >= max(2, math.ceil(len(stands) / 4)) or not storey.get("plan"), item["name"]
        # And the deck runs: the parked aircraft are on it.
        result = vertiport_capacity.analyze(design, {**operations, "hours": 2})
        assert result["summary"]["initial_parked"] == len(operations["initial_stands"]) and result["summary"]["initial_unplaced"] == []


def test_a_preset_is_served_and_an_unknown_one_is_not():
    app = FastAPI()
    app.include_router(create_vertiport_studio_router(studio(definitions())))
    client = TestClient(app)
    listed = client.get("/api/v1/vertiport-studio/presets").json()["presets"]
    assert {p["region"] for p in listed} == {"서울권", "울산권", "시험장"}
    assert set(listed[0]["sketch"]) == {"bounds_m", "d_m", "fatos", "stands", "links"}
    whole = client.get("/api/v1/vertiport-studio/presets/VP004").json()
    assert whole["source"] == {"id": "VP004", "name": "시험 4", "group": "울산 실증", "region": "울산권"}
    assert client.get("/api/v1/vertiport-studio/presets/NOPE").status_code == 404
    # The terminal for any drawn deck is fitted to it unless asked for the small floor of its own.
    design = whole["design"]
    fitted = client.post("/api/v1/vertiport-studio/terminal/template", json={"design": design}).json()
    plain = client.post("/api/v1/vertiport-studio/terminal/template", json={"design": design, "fit": False}).json()
    assert fitted["terminal"]["floor"] == whole["terminal"]["floor"] != plain["terminal"]["floor"]
    # A studio without the map offers nothing rather than failing.
    bare = FastAPI()
    bare.include_router(create_vertiport_studio_router(VertiportStudio(VertiportDesignRecords(Path(tempfile.mkdtemp()) / "s.json"))))
    assert TestClient(bare).get("/api/v1/vertiport-studio/presets").json()["presets"] == []


def deck():
    return vertiport_design.template("row", 4, 1)


def test_parked_aircraft_stand_where_they_are_named_and_leave_when_their_turn_is_done():
    design = deck()
    ops = {"initial_stands": [{"stand": "G3", "ready_s": 0.0}, {"stand": "G1", "ready_s": 900.0}, {"stand": "G9", "ready_s": 0.0}],
           "hours": 2}
    result = vertiport_capacity.analyze(design, ops)
    parked = {f["stand"]: f for f in result["timeline"]["flights"] if f["initial"]}
    assert set(parked) == {"G3", "G1"} and result["summary"]["initial_unplaced"] == ["G9"]
    assert parked["G1"]["ready_s"] == 900.0 and parked["G1"]["taxi_out_s"] >= 900.0
    assert parked["G3"]["taxi_out_s"] < 900.0
    # A study saved before stands could be named keeps its aircraft on the first stands, all ready at one time.
    older = vertiport_capacity.analyze(design, {"initial_aircraft": 2, "initial_ready_s": 300.0, "hours": 2})
    assert sorted(f["stand"] for f in older["timeline"]["flights"] if f["initial"]) == ["G1", "G2"]
    assert all(f["ready_s"] == 300.0 for f in older["timeline"]["flights"] if f["initial"])
    with pytest.raises(ValueError, match="listed twice"):
        vertiport_capacity.validate_operations({"initial_stands": [{"stand": "G1"}, {"stand": "G1"}]})
    with pytest.raises(ValueError, match="ready_s"):
        vertiport_capacity.validate_operations({"initial_stands": [{"stand": "G1", "ready_s": -5}]})


def test_a_hold_for_departure_keeps_every_aircraft_at_its_stand_that_much_longer():
    design = deck()
    base = vertiport_capacity.analyze(design, {"hours": 3})
    held = vertiport_capacity.analyze(design, {"hours": 3, "departure_hold_s": 300.0})
    turn = sum(step["seconds"] for step in held["operations"]["turnaround"])
    for flight in held["timeline"]["flights"]:
        if flight.get("taxi_out_s") is not None and not flight["initial"]:
            assert flight["ready_s"] == pytest.approx(flight["at_stand_s"] + turn + 300.0, abs=0.02)
            assert flight["taxi_out_s"] >= flight["ready_s"] - 1e-6
    assert held["summary"]["turnarounds_per_hour"] < base["summary"]["turnarounds_per_hour"]
    assert held["limits"]["turnarounds_per_hour"]["stand"] < base["limits"]["turnarounds_per_hour"]["stand"]
    # The passengers board before the hold, not during it.
    terminal = terminal_design.template(["G1", "G2", "G3", "G4"])
    flow = terminal_flow.simulate(terminal, held["timeline"]["flights"], held["operations"], replications=1, seed=3,
                                  window=(0.0, held["timeline"]["window_s"]))
    assert flow["summary"]["passengers"]["mean"] > 0


def test_an_arrival_that_would_wait_too_long_in_the_air_goes_elsewhere():
    design = deck()
    unlimited = vertiport_capacity.analyze(design, {"hours": 3, "demand_per_hour": 40})
    limited = vertiport_capacity.analyze(design, {"hours": 3, "demand_per_hour": 40, "max_hold_s": 300})
    assert unlimited["summary"]["diverted"] == 0 and unlimited["summary"]["max_arrival_hold_s"] > 1800
    assert limited["summary"]["diverted"] > 0
    assert limited["summary"]["max_arrival_hold_s"] <= 300 + 0.01
    gone = [f for f in limited["timeline"]["flights"] if f.get("diverted_s") is not None]
    assert len(gone) == limited["summary"]["diverted"]
    assert all(f["diverted_s"] == pytest.approx(f["requested_s"] + 300, abs=0.02) and f["landing_s"] is None for f in gone)
    # Without a set demand nobody waits in the air, so the limit changes nothing.
    full = vertiport_capacity.analyze(design, {"hours": 3, "max_hold_s": 0})
    assert full["summary"]["diverted"] == 0 and full["summary"]["arrivals"] == vertiport_capacity.analyze(design, {"hours": 3})["summary"]["arrivals"]
    with pytest.raises(ValueError, match="max_hold_s"):
        vertiport_capacity.validate_operations({"max_hold_s": -1})


def test_a_large_floor_is_walked_on_a_coarser_grid_with_nothing_on_it_left_walkable():
    small = terminal_design.template(["G1", "G2"])
    assert terminal_flow.Floor(small).g == terminal_flow.GRID_M
    big = {**small, "floor": {"width_m": 182.0, "depth_m": 128.0},
           "facilities": [{"id": "K1", "kind": "kiosk", "x": 10.3, "y": 7.6, "heading_deg": 0.0}]}
    floor = terminal_flow.Floor(terminal_design.validate(big, ["G1"]))
    assert floor.g == terminal_flow.GRID_COARSE_M
    i, j = floor.col(10.3), floor.row(7.6)
    assert floor.blocked[j * floor.nx + i] == 1, "a kiosk smaller than a cell still closes its cell"
