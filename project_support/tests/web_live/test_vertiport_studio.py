"""The vertiport studio: a hand-drawn deck, its checks, and the schedule a full deck works to."""
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from communication.web.domains.uam.vertiport_studio_routes import create_vertiport_studio_router
from data.simulation.vertiport_design_records import VertiportDesignRecords
from digital_twin.model_library import vertiport_design
from digital_twin.model_library import vertiport_layout
from digital_twin.simulation import vertiport_capacity
from user_application.uam_mission.vertiport_studio import VertiportStudio


def tiny(**changes):
    """One FATO and two stands on a T: F1 - J1, J1 - G1, J1 - G2."""
    design = {"name": "T", "vehicle_d_m": 12.0,
              "fatos": [{"id": "F1", "x": 0, "y": 40, "role": "both", "approach_deg": 0, "departure_deg": 0}],
              "stands": [{"id": "G1", "x": -20, "y": 0}, {"id": "G2", "x": 20, "y": 0}],
              "nodes": [{"id": "J1", "x": 0, "y": 0}],
              "links": [{"id": "E1", "from": "F1", "to": "J1"}, {"id": "E2", "from": "J1", "to": "G1"},
                        {"id": "E3", "from": "J1", "to": "G2"}]}
    design.update(changes)
    return design


def overlaps(intervals):
    ordered = sorted(intervals)
    return any(second[0] < first[1] - 1e-6 for first, second in zip(ordered, ordered[1:]))


def test_override_survives_placement_and_studio_round_trip():
    definition = vertiport_layout.validate_definition(dict(name="KADA", latitude=37., longitude=127.,
                                                          gates=6, carrier_count=1))
    placement = vertiport_layout.generate_layout(definition)
    design = vertiport_design.from_layout(placement)
    assert design["carrier_count"] == vertiport_design.layout(design)["carrier_count"] == 1
    assert "carrier_count" not in vertiport_design.validate(tiny())
    with pytest.raises(ValueError, match="carrier_count"):
        vertiport_design.validate(tiny(carrier_count=3))


def test_a_design_is_normalised_and_its_mistakes_are_named():
    design = vertiport_design.validate(tiny())
    assert design["schema_version"] == 1 and design["style"] == "ground" and design["deck_height_m"] == 1.0
    assert design["stands"][0]["charger"] is True and design["links"][0]["direction"] == "both"
    for change, field in (({"fatos": [{"id": "F1", "x": 0, "y": 0, "role": "hover"}]}, "fatos[0].role"),
                          ({"links": [{"id": "E1", "from": "F1", "to": "Z9"}]}, "links[0]"),
                          ({"links": [{"id": "E1", "from": "F1", "to": "J1"}, {"id": "E2", "from": "J1", "to": "F1"}]}, "links[1]"),
                          ({"stands": [{"id": "F1", "x": 0, "y": 0}]}, "stands[0].id"),
                          ({"vehicle_d_m": 99}, "vehicle_d_m"), ({"style": "floating"}, "style")):
        with pytest.raises(ValueError, match=field.replace("[", r"\[").replace("]", r"\]")):
            vertiport_design.validate(tiny(**change))


def test_taxi_paths_follow_the_links_and_respect_one_way():
    design = vertiport_design.validate(tiny())
    path = vertiport_design.taxi_path(design, "F1", "G2")
    assert [leg[0] for leg in path] == ["E1", "E3"] and sum(leg[3] for leg in path) == pytest.approx(60.0)
    # Another stand is never a shortcut: G1 to G2 goes through the junction, not through a pad.
    assert [leg[0] for leg in vertiport_design.taxi_path(design, "G1", "G2")] == ["E2", "E3"]
    one_way = vertiport_design.validate(tiny(links=[{"id": "E1", "from": "F1", "to": "J1", "direction": "forward"},
                                                    {"id": "E2", "from": "J1", "to": "G1"},
                                                    {"id": "E3", "from": "J1", "to": "G2"}]))
    assert vertiport_design.taxi_path(one_way, "G1", "F1") is None
    codes = {item["code"] for item in vertiport_design.check(one_way)}
    assert {"no_taxi_out", "deck_not_connected"} <= codes
    with pytest.raises(ValueError, match="design: "):
        vertiport_capacity.analyze(one_way)


def test_checks_point_at_overlaps_and_flight_paths_over_pads():
    design = vertiport_design.validate(tiny(stands=[{"id": "G1", "x": 0, "y": 30}, {"id": "G2", "x": 20, "y": 0}],
                                            fatos=[{"id": "F1", "x": 0, "y": 40, "role": "both",
                                                    "approach_deg": 180, "departure_deg": 0}]))
    found = {(item["code"], tuple(item["ids"])) for item in vertiport_design.check(design)}
    assert ("pads_overlap", ("F1", "G1")) in found
    assert ("flight_path_over_pad", ("F1", "G1")) in found          # arrivals come in over G1
    assert not any(code == "flight_path_over_pad" and ids == ("F1", "G2") for code, ids in found)


@pytest.mark.parametrize("pattern,stands,fatos", [("row", 4, 1), ("double", 8, 2), ("radial", 6, 1), ("court", 12, 3)])
def test_every_pattern_becomes_a_connected_design(pattern, stands, fatos):
    design = vertiport_design.template(pattern, stands, fatos)
    assert len(design["stands"]) == stands and len(design["fatos"]) == fatos
    assert not [item for item in vertiport_design.check(design) if item["level"] == "error"]
    box = vertiport_design.bounds(design)
    assert box[0] < min(s["x"] for s in design["stands"]) and box[3] > max(f["y"] for f in design["fatos"])


@pytest.mark.parametrize("rule", list(vertiport_capacity.GROUND_RULES))
@pytest.mark.parametrize("priority", list(vertiport_capacity.PRIORITIES))
@pytest.mark.parametrize("fato_rule", list(vertiport_capacity.FATO_RULES))
def test_no_resource_is_ever_held_twice(rule, priority, fato_rule):
    result = vertiport_capacity.analyze(vertiport_design.template("double", 6, 2),
                                        {"hours": 2, "ground_rule": rule, "fato_rule": fato_rule,
                                         "priority": priority, "initial_aircraft": 2})
    flights, ops = result["timeline"]["flights"], result["operations"]
    assert len(flights) > 10
    fato_use, stand_use, link_use = {}, {}, {}
    design = result["design"]
    lengths = {link["id"]: vertiport_design.link_length(design, link) for link in design["links"]}
    by_pair = {frozenset((link["from"], link["to"])): link["id"] for link in design["links"]}
    for flight in flights:
        if flight["landing_s"] is not None:
            fato_use.setdefault(flight["arrival_fato"], []).append((flight["landing_s"], flight["arrival_fato_clear_s"]))
            assert flight["taxi_in_s"] >= flight["landing_s"] + ops["landing_s"] - 0.02
        if flight.get("takeoff_s") is not None:
            fato_use.setdefault(flight["departure_fato"], []).append(
                (flight["departure_fato_reserved_s"], flight["departure_fato_clear_s"]))
            assert flight["taxi_out_s"] >= flight["ready_s"] - 0.02
        if flight["stand"] is not None:
            start = 0 if flight["initial"] else flight["landing_s"]
            stand_use.setdefault(flight["stand"], []).append((start, flight.get("stand_release_s", 7200)))
        for start_key, nodes_key in (("taxi_in_s", "taxi_in_nodes"), ("taxi_out_s", "taxi_out_nodes")):
            if flight.get(nodes_key) and flight.get(start_key) is not None:
                at = flight[start_key]
                for first, second in zip(flight[nodes_key], flight[nodes_key][1:]):
                    link = by_pair[frozenset((first, second))]
                    duration = lengths[link] / ops["taxi_speed_mps"]
                    link_use.setdefault(link, []).append((at, at + duration))
                    at += duration
    assert not any(overlaps(use) for use in fato_use.values())
    if fato_rule == "one_at_a_time":
        assert not overlaps([interval for intervals in fato_use.values() for interval in intervals])
    assert not any(overlaps(use) for use in stand_use.values())
    if rule == "one_per_link":
        assert not any(overlaps([(a + 0.02, b - 0.02) for a, b in use]) for use in link_use.values())
    if rule == "one_at_a_time":
        every = [(a + 0.02, b - 0.02) for use in link_use.values() for a, b in use]
        merged = {}
        for flight in flights:
            for start_key, nodes_key in (("taxi_in_s", "taxi_in_nodes"), ("taxi_out_s", "taxi_out_nodes")):
                if flight.get(nodes_key) and flight.get(start_key) is not None:
                    total = sum(lengths[by_pair[frozenset(pair)]] for pair in zip(flight[nodes_key], flight[nodes_key][1:]))
                    merged[(flight["aircraft"], start_key)] = (flight[start_key] + 0.02, flight[start_key] + total / ops["taxi_speed_mps"] - 0.02)
        assert every and not overlaps(list(merged.values()))


def test_a_full_deck_is_limited_by_its_scarcer_resource_and_is_repeatable():
    design = vertiport_design.template("row", 4, 1)
    first, second = vertiport_capacity.analyze(design), vertiport_capacity.analyze(design)
    assert first == second
    summary, limits = first["summary"], first["limits"]
    assert summary["saturated"] and limits["limiting"] == "stand"
    assert summary["turnarounds_per_hour"] <= limits["turnarounds_per_hour"]["stand"] + 0.5
    assert summary["turnarounds_per_hour"] == pytest.approx(limits["turnarounds_per_hour"]["stand"], rel=0.08)
    assert sum(row["movements"] for row in first["hourly"]) == summary["movements"]
    assert summary["departures"] <= summary["arrivals"]
    # A quick turnaround moves the limit to the single FATO.
    quick = vertiport_capacity.analyze(design, {"turnaround": [{"label": "교대", "seconds": 60}], "ground_rule": "free"})
    assert quick["limits"]["limiting"] == "fato"
    assert quick["summary"]["turnarounds_per_hour"] <= quick["limits"]["turnarounds_per_hour"]["fato"] + 0.5
    assert quick["summary"]["turnarounds_per_hour"] > summary["turnarounds_per_hour"]


def test_the_taxi_rule_is_named_when_it_is_what_holds_the_deck_back():
    design = vertiport_design.template("court", 12, 3)
    held = vertiport_capacity.analyze(design, {"hours": 6, "ground_rule": "one_at_a_time"})
    limits = held["limits"]
    assert limits["limiting"] == "ground" and limits["limiting_label"] == "지상 이동"
    assert limits["turnarounds_per_hour"]["free_ground"] > held["summary"]["turnarounds_per_hour"] * 1.03
    free = vertiport_capacity.analyze(design, {"hours": 6, "ground_rule": "free"})
    assert "free_ground" not in free["limits"]["turnarounds_per_hour"] and free["limits"]["limiting"] == "stand"


def test_tighter_ground_rules_never_raise_throughput_and_more_stands_never_lower_it():
    design = vertiport_design.template("court", 12, 3)
    rate = {rule: vertiport_capacity.analyze(design, {"hours": 6, "ground_rule": rule})["summary"]["movements_per_hour"]
            for rule in ("free", "one_per_link", "one_at_a_time")}
    assert rate["free"] >= rate["one_per_link"] >= rate["one_at_a_time"] > 0
    small = vertiport_capacity.analyze(vertiport_design.template("row", 2, 1), {"hours": 6})["summary"]
    large = vertiport_capacity.analyze(vertiport_design.template("row", 6, 1), {"hours": 6})["summary"]
    assert large["turnarounds_per_hour"] >= small["turnarounds_per_hour"]


def test_a_set_demand_is_met_and_holds_are_reported():
    design = vertiport_design.template("row", 4, 1)
    result = vertiport_capacity.analyze(design, {"hours": 4, "demand_per_hour": 6})
    summary = result["summary"]
    assert not summary["saturated"] and summary["arrivals"] == 24 and summary["max_arrival_hold_s"] == 0.0
    assert result["limits"]["limiting"] == "demand"
    crowded = vertiport_capacity.analyze(design, {"hours": 4, "demand_per_hour": 40})["summary"]
    assert crowded["arrivals"] < 160 and crowded["max_arrival_hold_s"] > 600


def test_a_stand_without_a_charger_is_left_out_when_the_procedure_charges():
    design = vertiport_design.template("row", 4, 1)
    design["stands"][0]["charger"] = False
    result = vertiport_capacity.analyze(design, {"hours": 3})
    assert result["summary"]["stands_without_charger"] == [design["stands"][0]["id"]]
    assert result["summary"]["stands_in_use"] == 3
    assert next(row for row in result["resources"]["stands"] if not row["used"])["turns"] == 0
    no_charge = vertiport_capacity.analyze(design, {"hours": 3, "turnaround": [{"label": "교대", "seconds": 300}]})
    assert no_charge["summary"]["stands_in_use"] == 4


def test_a_stand_with_no_outbound_route_is_not_assigned_an_arrival():
    design = tiny()
    design["links"][1]["direction"] = "forward"  # The closest stand is a one-way dead end.
    result = vertiport_capacity.analyze(design, {"hours": 1})
    assert all(f["stand"] == "G2" for f in result["timeline"]["flights"] if f["landing_s"] is not None)
    assert result["summary"]["stands_in_use"] == 1
    assert result["summary"]["departures"] > 0


def test_capacity_bounds_include_stand_reservation_and_lone_fato_dispatch():
    design = tiny(stands=[{"id": "G1", "x": 0, "y": -60}], nodes=[],
                  links=[{"id": "E1", "from": "F1", "to": "G1"}])
    result = vertiport_capacity.analyze(design, {"hours": 1, "landing_s": 10, "takeoff_s": 10,
                                                 "taxi_speed_mps": 2, "stand_buffer_s": 0, "fato_buffer_s": 0,
                                                 "turnaround": [{"label": "교대", "seconds": 0}]})
    # The 100 m taxi takes 50 s. The 12 m aircraft clears its origin in 6 s.
    bounds = result["limits"]["turnarounds_per_hour"]
    assert bounds["stand"] == pytest.approx(3600 / (10 + 50 + 6), abs=0.01)
    assert bounds["fato"] == pytest.approx(3600 / (10 + 6 + 50 + 10), abs=0.01)


def test_replay_carries_the_reserved_pad_and_stand_intervals_including_buffers():
    result = vertiport_capacity.analyze(tiny(), {"hours": 1, "initial_aircraft": 1})
    ops = result["operations"]
    flights = result["timeline"]["flights"]
    for flight in flights:
        if flight.get("taxi_out_s") is not None:
            assert flight["departure_fato_reserved_s"] == flight["taxi_out_s"]
            assert flight["departure_fato_clear_s"] == pytest.approx(flight["airborne_s"] + ops["fato_buffer_s"], abs=.01)
            assert flight["stand_release_s"] == pytest.approx(flight["taxi_out_s"] + ops["stand_buffer_s"], abs=.01)
        if flight["landing_s"] is not None:
            assert flight["arrival_fato_clear_s"] == pytest.approx(flight["taxi_in_s"] + 8 + ops["fato_buffer_s"], abs=.01)


def test_charges_follow_the_counts():
    result = vertiport_capacity.analyze(vertiport_design.template("row", 4, 1), {"hours": 4, "demand_per_hour": 6},
                                        {"landing_fee": 1000, "parking_fee_per_min": 0, "charging_price_per_kwh": 0,
                                         "passenger_fee": 100})
    charges, summary = result["charges"], result["summary"]
    items = {item["id"]: item for item in charges["items"]}
    assert items["landing"]["amount"] == summary["arrivals"] * 1000
    assert items["passenger"]["amount"] == round(summary["passengers"] * 100)
    assert charges["total"] == items["landing"]["amount"] + items["passenger"]["amount"]
    assert charges["per_turnaround"] == round(charges["total"] / summary["departures"])
    with pytest.raises(ValueError, match="fees.landing_fee"):
        vertiport_capacity.validate_fees({"landing_fee": -1})
    with pytest.raises(ValueError, match="priority"):
        vertiport_capacity.validate_operations({"priority": "biggest_first"})


@pytest.mark.parametrize("junction", [False, True], ids=["drawn-crossing", "shared-node"])
@pytest.mark.parametrize("rule", ["one_per_link", "free"])
def test_independent_departures_cannot_cross_at_the_same_time(junction, rule):
    # Two equally long paths cross at their midpoint, without sharing a taxi link.
    design = tiny(fatos=[{"id": "F1", "x": 50, "y": 0}, {"id": "F2", "x": 0, "y": 50}],
                  stands=[{"id": "G1", "x": -50, "y": 0}, {"id": "G2", "x": 0, "y": -50}],
                  nodes=[{"id": "J", "x": 0, "y": 0}] if junction else [])
    ends = [("G1", "J"), ("G2", "J"), ("J", "F1"), ("J", "F2")] if junction else [("G1", "F1"), ("G2", "F2")]
    design["links"] = [{"id": f"E{i}", "from": a, "to": b} for i, (a, b) in enumerate(ends)]
    result = vertiport_capacity.analyze(design, {"hours": 1, "ground_rule": rule, "initial_aircraft": 2,
                                                 "priority": "departure_first", "taxi_speed_mps": 2, "demand_per_hour": 1})
    a, b = [f for f in result["timeline"]["flights"] if f["initial"]]
    # Each reaches (0,0) 25 s after starting. A 12 m aircraft takes 6 s to clear it.
    assert abs(a["taxi_out_s"] - b["taxi_out_s"]) >= 6
    assert result["operations"]["ground_rule"] == "one_per_link"


def test_disjoint_lanes_can_still_move_simultaneously():
    design = tiny(fatos=[{"id": "F1", "x": 100, "y": 0}, {"id": "F2", "x": 100, "y": 60}],
                  stands=[{"id": "G1", "x": 0, "y": 0}, {"id": "G2", "x": 0, "y": 60}], nodes=[],
                  links=[{"id": "E1", "from": "G1", "to": "F1"}, {"id": "E2", "from": "G2", "to": "F2"}])
    result = vertiport_capacity.analyze(design, {"hours": 1, "initial_aircraft": 2, "demand_per_hour": 1})
    assert [f["taxi_out_s"] for f in result["timeline"]["flights"] if f["initial"]] == [0, 0]


@pytest.mark.parametrize("priority", list(vertiport_capacity.PRIORITIES))
def test_full_stand_releases_and_departure_clears_lone_shared_fato_before_landing(priority):
    design = tiny(stands=[{"id": "G1", "x": 0, "y": -150}], nodes=[],
                  links=[{"id": "E1", "from": "F1", "to": "G1"}])
    result = vertiport_capacity.analyze(design, {"priority": priority, "initial_aircraft": 1, "hours": 2,
                                                 "stand_buffer_s": 0, "initial_ready_s": 300})
    flights = [f for f in result["timeline"]["flights"] if f["at_stand_s"] is not None]
    assert len(flights) >= 3
    for leaving, entering in zip(flights, flights[1:]):
        assert entering["landing_s"] >= leaving["airborne_s"] + result["operations"]["fato_buffer_s"] - 0.01


def test_arrival_needs_a_released_stand_even_when_it_has_its_own_fato():
    design = tiny(fatos=[{"id": "F1", "x": 120, "y": 0, "role": "landing"},
                         {"id": "F2", "x": -120, "y": 0, "role": "takeoff"}],
                  stands=[{"id": "G1", "x": 0, "y": 0}], nodes=[],
                  links=[{"id": "IN", "from": "F1", "to": "G1"}, {"id": "OUT", "from": "G1", "to": "F2"}])
    result = vertiport_capacity.analyze(design, {"initial_aircraft": 1, "hours": 1, "initial_ready_s": 600,
                                                 "stand_buffer_s": 90})
    initial, first = result["timeline"]["flights"][:2]
    assert first["landing_s"] >= initial["taxi_out_s"] + 90


def test_fixed_requests_queue_without_movements_or_charges_when_deck_stays_full():
    result = vertiport_capacity.analyze(tiny(), {"hours": 1, "initial_aircraft": 2, "initial_ready_s": 7200,
                                                 "demand_per_hour": 6})
    timeline = result["timeline"]
    assert timeline["window_s"] == 3600
    waiting = [f for f in timeline["flights"] if not f["initial"]]
    assert [f["requested_s"] for f in waiting] == [0, 600, 1200, 1800, 2400, 3000]
    assert len({f["aircraft"] for f in timeline["flights"]}) == 8
    assert all(f["landing_s"] is None and f["at_stand_s"] is None and "arrival_fato" in f for f in waiting)
    assert result["summary"]["movements"] == result["charges"]["total"] == 0


def test_replay_includes_requests_and_movements_across_the_whole_operating_window():
    result = vertiport_capacity.analyze(tiny(), {"hours": 3, "initial_aircraft": 2, "initial_ready_s": 7200,
                                                 "demand_per_hour": 6})
    timeline = result["timeline"]
    waiting = [f for f in timeline["flights"] if not f["initial"]]
    assert timeline["window_s"] == 10800
    assert [f["requested_s"] for f in waiting] == list(range(0, 10800, 600))
    assert any(f["landing_s"] is not None and f["landing_s"] >= 7200 for f in waiting)
    assert sum(f["landing_s"] is not None for f in waiting) == result["summary"]["arrivals"]


def test_maximum_day_keeps_late_unserved_requests_without_counting_them_as_movements():
    result = vertiport_capacity.analyze(tiny(), {"hours": 24, "demand_per_hour": 600})
    timeline = result["timeline"]
    assert timeline["window_s"] == 86400 and len(timeline["flights"]) == 14400
    last = timeline["flights"][-1]
    assert last["requested_s"] == 86394 and last["landing_s"] is None
    assert sum(f.get("takeoff_s") is not None for f in timeline["flights"]) == result["summary"]["departures"]


def test_saturated_demand_shows_one_outstanding_arrival_when_the_deck_stays_full():
    result = vertiport_capacity.analyze(tiny(), {"hours": 1, "initial_aircraft": 2, "initial_ready_s": 7200})
    waiting = [f for f in result["timeline"]["flights"] if not f["initial"]]
    assert len(waiting) == 1 and waiting[0]["requested_s"] == 0 and waiting[0]["landing_s"] is None


def test_the_wire_checks_templates_analyses_and_keeps_studies(tmp_path):
    app = FastAPI()
    app.include_router(create_vertiport_studio_router(VertiportStudio(VertiportDesignRecords(tmp_path / "studies.json"))))
    client = TestClient(app)
    options = client.get("/api/v1/vertiport-studio/options").json()
    assert options["operations"]["priority"] == "arrival_first" and len(options["design"]["patterns"]) == 7
    drawn = client.post("/api/v1/vertiport-studio/template", json={"pattern": "double", "stands": 6, "fatos": 2}).json()
    assert len(drawn["design"]["stands"]) == 6 and drawn["dimensions"]["fato_radius_m"] == 9.0 and len(drawn["bounds_m"]) == 4
    refused = client.post("/api/v1/vertiport-studio/template", json={"pattern": "spiral"})
    assert refused.status_code == 422 and refused.json()["field"] == "pattern"
    checked = client.post("/api/v1/vertiport-studio/check", json={"design": tiny()}).json()
    assert checked["checks"] == [] or all(item["level"] == "warning" for item in checked["checks"])
    result = client.post("/api/v1/vertiport-studio/analyze",
                         json={"design": drawn["design"], "operations": {"hours": 2}}).json()
    assert result["summary"]["movements"] > 0 and result["schema_version"] == 1
    bad = client.post("/api/v1/vertiport-studio/analyze", json={"design": tiny(links=[])})
    assert bad.status_code == 422 and bad.json()["field"] == "design"
    created = client.post("/api/v1/vertiport-studio/studies", json={"design": drawn["design"]})
    assert created.status_code == 201
    study = created.json()["study"]
    assert study["id"] == "VD001" and study["operations"]["hours"] == 16.0
    listed = client.get("/api/v1/vertiport-studio/studies").json()["studies"]
    assert listed == [{"id": "VD001", "name": "새 버티포트", "updated_at": study["updated_at"], "fatos": 2, "stands": 6}]
    renamed = dict(drawn["design"], name="잠실 옥상")
    assert client.put("/api/v1/vertiport-studio/studies/VD001", json={"design": renamed}).json()["study"]["name"] == "잠실 옥상"
    read = client.get("/api/v1/vertiport-studio/studies/VD001").json()["study"]
    assert read["design"]["name"] == "잠실 옥상" and "checks" in read and "dimensions" in read
    assert client.get("/api/v1/vertiport-studio/studies/VD404").status_code == 404
    assert client.delete("/api/v1/vertiport-studio/studies/VD001").json() == {"schema_version": 1, "deleted": "VD001"}
    assert client.delete("/api/v1/vertiport-studio/studies/VD001").status_code == 404
    # A deleted number is not handed out again.
    assert client.post("/api/v1/vertiport-studio/studies", json={"design": drawn["design"]}).json()["study"]["id"] == "VD002"


# ---- the design as the map draws a vertiport (2026-11-23: "the 3D is flat; make it like our real vertiports") --

def _rect_hits_circle(corners, centre, radius):
    return vertiport_design._ring_reaches([tuple(c) for c in corners], tuple(centre), tuple(centre), radius)


@pytest.mark.parametrize("height", [1.0, 12.0, 40.0])
def test_a_design_becomes_the_layout_the_map_draws_with_its_service_and_edge(height):
    design = dict(vertiport_design.template(stands=4, fatos=1), deck_height_m=height)
    built = vertiport_design.layout(design)
    assert built["schema_version"] == 3 and built["frame"]["heading_deg"] == 0.0
    # in the design's own frame: what the studio draws lies exactly where the layout puts it
    assert [g["center_m"] for g in built["gates"]] == [[s["x"], s["y"]] for s in design["stands"]]
    assert [f["center_m"] for f in built["fatos"]] == [[f["x"], f["y"]] for f in design["fatos"]]
    assert {e["id"] for e in built["edges"]} == {link["id"] for link in design["links"]}
    # a cabinet and a lounge at every stand, none of them on a pad, and all on the deck
    assert len(built["chargers"]) == 4 and len(built["boarding_points"]) == 4
    dims = built["dimensions"]
    pads = [(f["center_m"], dims["fato_radius_m"] + dims["safety_margin_m"]) for f in built["fatos"]]
    pads += [(g["center_m"], dims["gate_radius_m"]) for g in built["gates"]]
    low, high = built["bounds_m"]["min"], built["bounds_m"]["max"]
    for point in built["boarding_points"]:
        lounge = point["lounge"]
        assert not any(_rect_hits_circle(lounge["corners_m"], centre, r) for centre, r in pads)
        assert all(low[0] <= x <= high[0] and low[1] <= y <= high[1] for x, y in lounge["corners_m"])
    drawn = vertiport_design.bounds(design)
    assert low[0] <= drawn[0] and low[1] <= drawn[1] and high[0] >= drawn[2] and high[1] >= drawn[3]
    assert built["barrier"]["runs_m"] and built["lighting"]["beacon"]["center_m"] == built["name_area"]["center_m"]
    assert ("terminal" in built) == (height >= 5.2), "a storey under the deck only where there is room for one"


def test_a_stand_without_a_charger_keeps_its_lounge_but_has_no_cabinet():
    design = tiny(stands=[{"id": "G1", "x": -20, "y": 0, "charger": False}, {"id": "G2", "x": 20, "y": 0}])
    built = vertiport_design.layout(design)
    assert [c["gate"] for c in built["chargers"]] == ["G2"]
    assert {p["gate"]: p["charger"] for p in built["boarding_points"]}["G1"] is None


def test_a_lounge_with_no_room_is_left_as_the_small_shelter():
    """Two stands so close that their lounges would stand on each other's stand: neither gets one."""
    crowded = tiny(stands=[{"id": "G1", "x": -4, "y": 0}, {"id": "G2", "x": 4, "y": 0}],
                   nodes=[{"id": "J1", "x": 0, "y": 20}])
    built = vertiport_design.layout(crowded)
    dims = built["dimensions"]
    assert any("lounge" not in point for point in built["boarding_points"])
    for point in built["boarding_points"]:
        if "lounge" in point:
            assert not any(_rect_hits_circle(point["lounge"]["corners_m"], g["center_m"], dims["gate_radius_m"])
                           for g in built["gates"])
    roomy = vertiport_design.layout(tiny())
    assert all("lounge" in point for point in roomy["boarding_points"])


def test_the_wire_gives_the_layout_and_refuses_a_bad_design(tmp_path):
    app = FastAPI()
    app.include_router(create_vertiport_studio_router(VertiportStudio(VertiportDesignRecords(tmp_path / "studies.json"))))
    client = TestClient(app)
    answer = client.post("/api/v1/vertiport-studio/layout", json={"design": tiny()})
    assert answer.status_code == 200 and answer.json()["schema_version"] == 1
    assert answer.json()["layout"]["gates"][0]["center_m"] == [-20.0, 0.0]
    refused = client.post("/api/v1/vertiport-studio/layout", json={"design": tiny(style="tower")})
    assert refused.status_code == 422 and refused.json()["field"] == "style"
