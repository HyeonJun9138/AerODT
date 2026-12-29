"""The route studio: a drawn network in the stored shape, and a day of point traffic over it."""
import json
from pathlib import Path

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from communication.web.domains.uam.route_studio_routes import create_route_studio_router
from data.simulation.study_records import StudyRecords
from models import route_design, vertiport_layout
from engine.simulation import route_traffic
from solutions.aam.integrated_operations.mission.route_studio import RouteStudio

ROOT = Path(__file__).resolve().parents[2]
EXAMPLE = ROOT / "data/simulation/examples/seoul_uam"


def pair(**changes):
    """Two vertiports 0.1 degree of longitude apart, joined each way through an exit and an entry point."""
    network = {
        "name": "둘", "vertiports": [
            {"id": "VP001", "name": "서", "latitude": 37.5, "longitude": 127.0, "stands": 2,
             "fatos": [{"id": "F1", "role": "both"}]},
            {"id": "VP002", "name": "동", "latitude": 37.5, "longitude": 127.1, "stands": 2,
             "fatos": [{"id": "F1", "role": "takeoff"}, {"id": "F2", "role": "landing"}]}],
        "nodes": [{"id": "X1", "latitude": 37.51, "longitude": 127.01, "fix": {"vertiport": "VP001", "role": "exit"}},
                  {"id": "E1", "latitude": 37.49, "longitude": 127.01, "fix": {"vertiport": "VP001", "role": "entry"}},
                  {"id": "X2", "latitude": 37.49, "longitude": 127.09}, {"id": "E2", "latitude": 37.51, "longitude": 127.09}],
        "links": [{"id": "L1", "from": "fato:VP001:F1", "to": "X1"}, {"id": "L2", "from": "E1", "to": "fato:VP001:F1"},
                  {"id": "L3", "from": "fato:VP002:F1", "to": "X2"}, {"id": "L4", "from": "E2", "to": "fato:VP002:F2"},
                  {"id": "L5", "from": "X1", "to": "E2"}, {"id": "L6", "from": "X2", "to": "E1"}]}
    network.update(changes)
    return network


# The four points 1.8 km out and 0.6 km aside: every turn is gentle and far enough from the pads (models/route_criteria.py).
GENTLE = [{"id": "X1", "latitude": 37.505, "longitude": 127.02, "fix": {"vertiport": "VP001", "role": "exit"}},
          {"id": "E1", "latitude": 37.495, "longitude": 127.02, "fix": {"vertiport": "VP001", "role": "entry"}},
          {"id": "X2", "latitude": 37.495, "longitude": 127.08}, {"id": "E2", "latitude": 37.505, "longitude": 127.08}]


def existing():
    vertiports = json.loads((EXAMPLE / "vertiports.json").read_text(encoding="utf-8"))["vertiports"]
    return vertiports, json.loads((EXAMPLE / "routes.json").read_text(encoding="utf-8"))


def test_a_network_keeps_the_stored_shape_and_names_its_mistakes():
    network = route_design.validate(pair())
    assert [link["segment"] for link in network["links"]] == ["C", "G", "C", "G", "F", "F"]
    assert network["links"][0]["width_m"] is None and network["links"][4]["width_m"] == 300.0
    assert network["nodes"][0]["altitude_m"] == 304.8 and network["nodes"][0]["fix"] == {"vertiport": "VP001", "role": "exit"}
    for change, field in (
            ({"links": [{"id": "L1", "from": "fato:VP002:F2", "to": "X2"}]}, "links[0].from"),      # a landing FATO
            ({"links": [{"id": "L1", "from": "E2", "to": "fato:VP002:F1"}]}, "links[0].to"),        # a take-off FATO
            ({"links": [{"id": "L1", "from": "fato:VP001:F1", "to": "fato:VP002:F2"}]}, "links[0]"),
            ({"links": [{"id": "L1", "from": "X1", "to": "E2"}, {"id": "L2", "from": "E2", "to": "X1"}]}, "links[1]"),
            ({"links": [{"id": "L1", "from": "X1", "to": "nowhere"}]}, "links[0].to"),
            ({"nodes": [{"id": "X1", "latitude": 99, "longitude": 127}]}, "nodes[0].latitude")):
        with pytest.raises(ValueError, match=field.replace("[", r"\[").replace("]", r"\]")):
            route_design.validate(pair(**change))


def test_routes_leave_by_a_takeoff_fato_and_never_pass_through_another():
    network = route_design.validate(pair())
    out = route_design.paths_from(network, "VP001")["VP002"][0]
    assert out["nodes"] == ["fato:VP001:F1", "X1", "E2", "fato:VP002:F2"]
    back = route_design.paths_from(network, "VP002")["VP001"][0]
    assert back["nodes"] == ["fato:VP002:F1", "X2", "E1", "fato:VP001:F1"]
    assert out["distance_m"] == pytest.approx(sum(leg[3] for leg in out["legs"]))
    assert 8000 < route_design.distance_m({"latitude": 37.5, "longitude": 127.0}, {"latitude": 37.5, "longitude": 127.1}) < 9000
    assert route_design.check(route_design.validate(pair(nodes=GENTLE))) == []
    cut = route_design.validate(pair(links=[link for link in pair()["links"] if link["id"] not in ("L2", "L6")]))
    codes = [item["code"] for item in route_design.check(cut)]
    assert "no_route" in codes and "no_arrival_link" in codes and "loose_waypoint" in codes
    alone = route_design.validate(pair(links=[]))
    assert {"nothing_connected"} <= {item["code"] for item in route_design.check(alone) if item["level"] == "error"}
    with pytest.raises(ValueError, match="network: "):
        route_traffic.analyze(alone)


def test_places_outside_the_criteria_are_named_with_what_they_need():
    # The points of `pair` lie 1.4 km from their pads and turn by 52 degrees: 800 m and 976 m for the curve are needed.
    found = route_design.check(route_design.validate(pair()))
    assert {item["level"] for item in found} == {"warning"}
    assert {(item["code"], *item["ids"], item["message"]) for item in found} == {
        ("criteria_departure", "X1", "서 출항, 첫 선회 X1까지 1.4 km, 필요 1.8 km"),
        ("criteria_departure", "X2", "동 출항, 첫 선회 X2까지 1.4 km, 필요 1.8 km"),
        ("criteria_arrival", "E1", "서 입항, 마지막 선회 E1부터 1.4 km, 필요 1.8 km"),
        ("criteria_arrival", "E2", "동 입항, 마지막 선회 E2부터 1.4 km, 필요 1.8 km")}
    # Nothing turns back along a curve, and two turns stand as far apart as their curves reach.
    back = [{**node, "longitude": node["longitude"] - (.05 if node["id"] == "X1" else 0)} for node in GENTLE]
    assert {"criteria_turn"} == {item["code"] for item in route_design.check(route_design.validate(pair(nodes=back)))}
    # The routes of the example keep to all of it.
    vertiports, routes = existing()
    assert not any(item["code"].startswith("criteria_") for item in route_design.check(route_design.from_existing(vertiports, routes)))
    # Every second place 900 m off its lane: the worst are listed, the others are one more item that marks them all, each once.
    moved = [{**node, "latitude": node["latitude"] + (.008 if i % 2 else 0)} for i, node in enumerate(routes["nodes"])]
    found = route_design.check(route_design.from_existing(vertiports, {**routes, "nodes": moved}))
    criteria = [item for item in found if item["code"].startswith("criteria_")]
    assert len(criteria) == 13 and criteria[-1]["code"] == "criteria_more"
    others = criteria[-1]["ids"]
    assert len(others) == len(set(others)) > 20 and not set(others) & {item["ids"][0] for item in criteria[:-1]}
    assert criteria[-1]["message"] == f"그 밖에 기준 밖 지점 {len(others)}곳"


def test_a_way_that_is_flown_on_the_wing_is_drawn_before_a_shorter_one():
    # From X1 to E2 there is a short way over a corner of 90 degrees and a longer one round it.
    nodes = GENTLE + [{"id": "S", "latitude": 37.52, "longitude": 127.05}, {"id": "R1", "latitude": 37.505, "longitude": 127.05}]
    straight = [link for link in pair()["links"] if link["id"] != "L5"]
    corner = [{"id": "L7", "from": "X1", "to": "S"}, {"id": "L8", "from": "S", "to": "E2"}]
    only = route_design.validate(pair(nodes=nodes, links=straight + corner))
    assert route_design.paths_from(only, "VP001")["VP002"][0]["nodes"][1:-1] == ["X1", "S", "E2"]
    both = route_design.validate(pair(nodes=nodes, links=straight + corner + [{"id": "L9", "from": "X1", "to": "R1"}, {"id": "L10", "from": "R1", "to": "E2"}]))
    assert route_design.paths_from(both, "VP001")["VP002"][0]["nodes"][1:-1] == ["X1", "R1", "E2"]


def test_the_stored_network_opens_as_a_study_and_goes_back_to_the_stored_shapes():
    vertiports, routes = existing()
    network = route_design.from_existing(vertiports, routes)
    assert (len(network["vertiports"]), len(network["nodes"]), len(network["links"])) == (19, 81, 261)
    assert sum(len(v["fatos"]) for v in network["vertiports"]) == 58
    back = route_design.to_existing(network)
    assert len(back["routes"]["links"]) == 261 and "fix" not in back["routes"]["nodes"][0]
    # The definitions are ones the map's own vertiport rules accept.
    for definition in back["vertiports"]:
        assert vertiport_layout.validate_definition(definition)["name"] == definition["name"]


def test_catalog_copies_real_paths_qualifies_ids_and_reopens_the_original_deck(tmp_path):
    from data.simulation.route_catalog_records import RouteCatalogRecords

    ports, routes = existing()
    first, second = ports[0]["id"], ports[1]["id"]
    original = json.dumps([ports, routes], sort_keys=True)
    app = FastAPI()
    api = RouteStudio(StudyRecords(tmp_path / "studies.json", "RD"), lambda: (ports, routes),
                      RouteCatalogRecords(EXAMPLE.parent, tmp_path))
    app.include_router(create_route_studio_router(api))
    client, base = TestClient(app), "/api/v1/route-studio"
    catalog = client.get(base + "/catalog").json()
    assert len(catalog["facilities"]) == 19
    assert {p["group"] for p in catalog["facilities"]} == {"수도권", "울산"}
    assert len(client.get(base + "/catalog", params={"source":"example/seoul_uam"}).json()["facilities"]) == 19
    def bring(ids, network=None):
        reply = client.post(base + "/catalog/import", json={"source":"active","ids":ids,"network":network})
        assert reply.status_code == 200, reply.text
        return reply.json()["network"]
    one = bring([first], pair())
    prov = lambda n: {v["source"]["id"]: v for v in n["vertiports"] if "source" in v}
    assert one["vertiports"][0]["name"] == "서" and prov(one)[first]["id"] != first
    both = bring([second], one)
    copies = prov(both)
    path = route_design.paths_from(both, copies[first]["id"])[copies[second]["id"]][0]
    original_network = route_design.from_existing(ports, routes)
    for item, record in zip(original_network["vertiports"], ports):
        item["deck"] = vertiport_layout.generate_layout(vertiport_layout.validate_definition(record))
    original_path = route_design.paths_from(original_network, first)[second][0]
    source_links = {l["id"]: l["source"]["id"] for l in both["links"] if "source" in l}
    assert [source_links[leg[0]] for leg in path["legs"]] == [leg[0] for leg in original_path["legs"]]
    assert bring([first, second], both) == both
    assert copies[first]["deck"]["edges"] and copies[first]["deck_kind"] == "generated"
    assert client.post(base + "/footprint", json={"source":"active","id":first}).json()["deck"] == copies[first]["deck"]
    created = client.post(base + "/studies", json={"network":both}).json()["study"]
    reopened = client.get(base + "/studies/" + created["id"]).json()["study"]["network"]
    assert reopened == both
    assert json.dumps([ports, routes], sort_keys=True) == original
    assert client.post(base + "/catalog/import", json={"source":"active","ids":["absent"]}).status_code == 422
    assert client.post(base + "/catalog/import", json={"source":"../private","ids":[first]}).status_code == 422


def test_retained_catalog_uses_the_frozen_facility_geometry(tmp_path):
    from data.simulation.route_catalog_records import RouteCatalogRecords

    ports, routes = existing()
    p = ports[0]
    frozen = vertiport_layout.generate_layout(vertiport_layout.validate_definition(p))
    frozen["gates"][0]["center_m"] = [7.25, -13.75]
    frozen["edges"][0]["direction"] = "forward"
    folder = tmp_path / "documents/regional_report/inputs"
    folder.mkdir(parents=True)
    (folder / "design_figure_snapshot.json").write_text(json.dumps({"ports":[{**p,"layout":frozen}]}))
    (folder / "routes.json").write_text(json.dumps(routes))
    api = RouteStudio(None, catalog_records=RouteCatalogRecords(EXAMPLE.parent, tmp_path))
    body = {"source":"snapshot/regional_report","ids":[p["id"]]}
    copy = api.import_facilities(body)["network"]["vertiports"][0]
    assert copy["deck_kind"] == "saved" and copy["deck"]["gates"][0]["center_m"] == [7.25,-13.75]
    edge = copy["deck"]["edges"][0]
    assert {k:edge[k] for k in ("id","from","to","direction","points_m","length_m")} == {
        k:frozen["edges"][0][k] for k in ("id","from","to","direction","points_m","length_m")}
    nodes = {n["id"]:n for n in copy["deck"]["nodes"]}
    assert nodes[edge["from"]]["kind"] == "gate" and nodes[edge["to"]]["kind"] == "junction"


def test_old_polylines_join_at_ends_and_do_not_invent_a_junction_at_a_crossing():
    deck = {"platform":{"corners_m":[[-3,-3],[-3,3],[3,3],[3,-3]]},
            "fatos":[{"id":"F1","center_m":[2,1],"radius_m":1}],
            "gates":[{"id":"G1","center_m":[-2,0],"radius_m":1}],
            "edges":[{"points_m":[[-2,0],[2,0]],"width_m":1},
                     {"points_m":[[2,0],[2,1]],"width_m":1},
                     {"points_m":[[0,-2],[0,2]],"width_m":1}]}
    graph = route_design.deck_outline(deck)
    a,b,c = graph["edges"]
    assert a["from"] == "G1" and a["to"] == b["from"] and b["to"] == "F1"
    assert a["length_m"] == 4 and c["direction"] == "both"
    assert set((a["from"],a["to"],b["to"])).isdisjoint({c["from"],c["to"]})
    assert graph == route_design.deck_outline(graph)


def test_pad_endpoints_use_canonical_deck_coordinates_and_allow_each_arrival_pad():
    network = route_design.validate(pair())
    port = network["vertiports"][1]
    port["fatos"].append({"id":"F3","role":"landing"})
    network["links"].append({**network["links"][3], "id":"L7","to":"fato:VP002:F3"})
    centre = route_design.endpoints(network)["fato:VP002:F2"]
    assert centre["latitude"] == port["latitude"] and centre["longitude"] == port["longitude"]
    port["deck"] = {"fatos":[{"id":"F2","center_m":[111.32,222.64]}, {"id":"F3","center_m":[50,-60]}]}
    points = route_design.endpoints(network)
    assert points["fato:VP002:F2"]["latitude"] == pytest.approx(port["latitude"] + .002)
    assert points["fato:VP002:F2"]["longitude"] != port["longitude"]
    all_pads = route_design.paths_from(network,"VP001",all_arrival_fatos=True)["VP002"]
    assert {path["nodes"][-1] for path in all_pads} == {"fato:VP002:F2","fato:VP002:F3"}
    assert all_pads[0] == route_design.paths_from(network,"VP001")["VP002"][0]


def test_a_day_adds_up_and_no_spacing_is_broken():
    result = route_traffic.analyze(pair(), {"daily_flights": 240})
    totals, traffic = result["totals"], result["traffic"]
    assert totals["planned"] == 240 and totals["completed"] + totals["unresolved"] == 240
    assert sum(row["requested"] for row in result["hourly"]) == 240
    assert sum(row["departures"] for row in result["hourly"]) == totals["completed"]
    flights = result["replay"]["flights"]
    lifts, landings, lanes = {}, {}, {}
    for flight in flights:
        assert flight["times"] == sorted(flight["times"]) and len(flight["times"]) == len(flight["nodes"])
        lifts.setdefault(flight["nodes"][0], []).append(flight["lift_off_s"])
        landings.setdefault(flight["nodes"][-1], []).append(flight["touchdown_s"])
        for index in range(1, len(flight["nodes"]) - 1):
            lanes.setdefault((flight["nodes"][index], flight["nodes"][index + 1]), []).append(flight["times"][index])
    gap = lambda values: min((b - a for a, b in zip(sorted(values), sorted(values)[1:])), default=1e9)
    assert all(gap(values) >= traffic["departure_separation_s"] - 0.2 for values in lifts.values())
    assert all(gap(values) >= traffic["arrival_separation_s"] - 0.2 for values in landings.values())
    # In trail on the cruise link: 1500 m at cruise speed.
    cruise = [values for (origin, target), values in lanes.items() if not target.startswith("fato:")]
    assert cruise and all(gap(values) >= traffic["link_separation_m"] / traffic["cruise_mps"] - 0.2 for values in cruise)
    assert result == route_traffic.analyze(pair(), {"daily_flights": 240}), "the same input gives the same day"
    assert route_traffic.analyze(pair(), {"daily_flights": 240, "seed": 2})["replay"] != result["replay"]


def test_too_much_demand_shows_as_holds_or_as_ground_delay_never_as_lost_spacing():
    busy = {"daily_flights": 1500, "arrival_separation_s": 120}
    network = pair()
    for vp in network["vertiports"]:
        vp["stands"] = 20  # Sufficient tails to saturate the arrival pad.
    hold = route_traffic.analyze(network, {**busy, "arrival_management": "hold"})["totals"]
    ground = route_traffic.analyze(network, {**busy, "arrival_management": "ground_delay"})["totals"]
    assert hold["held_flights"] > 0 and hold["hold"]["max_s"] <= 1800.0 + 0.2 and hold["unresolved"] > 0
    assert ground["held_flights"] == 0 and ground["unresolved"] > 0
    assert sum(ground["unresolved_reasons"].values()) == ground["unresolved"]
    assert ground["departure_delay"]["mean_s"] > hold["departure_delay"]["mean_s"]
    light = route_traffic.analyze(pair(), {"daily_flights": 60})["totals"]
    assert light["on_time_pct"] > hold["on_time_pct"] and light["congestion_pct"] < hold["congestion_pct"]


def test_demand_follows_the_weights_and_the_hours():
    network, traffic = route_design.validate(pair()), route_traffic.validate_traffic({"daily_flights": 400, "weights": {"VP001": 3}})
    routes = {v["id"]: route_design.paths_from(network, v["id"]) for v in network["vertiports"]}
    requests = route_traffic.demand(network, traffic, routes)
    assert len(requests) == 400 and requests == sorted(requests, key=lambda r: r["requested_s"])
    assert all(traffic["start_minutes"] * 60 <= r["requested_s"] <= traffic["end_minutes"] * 60 for r in requests)
    by_hour = {}
    for request in requests:
        by_hour[int(request["requested_s"] // 3600)] = by_hour.get(int(request["requested_s"] // 3600), 0) + 1
    assert by_hour[8] > by_hour[6] and len(by_hour) == 16, "every hour of the window gets flights, the half hour fewer"
    with pytest.raises(ValueError, match="end_minutes"):
        route_traffic.validate_traffic({"start_minutes": 600, "end_minutes": 610})
    with pytest.raises(ValueError, match="arrival_management"):
        route_traffic.validate_traffic({"arrival_management": "divert"})


def test_the_stored_seoul_network_runs_a_day_quickly_and_reports_every_part():
    result = route_traffic.analyze(route_design.from_existing(*existing()), {"daily_flights": 1825})
    totals = result["totals"]
    assert totals["completed"] + totals["unresolved"] == 1825 and totals["peak_airborne"] > 5
    assert len(result["vertiports"]) == 19 and sum(v["departures"] for v in result["vertiports"]) == totals["completed"]
    assert len(result["links"]) == 261 and max(link["flights"] for link in result["links"]) > 50
    assert all(0 <= link["peak_utilization"] <= 1 for link in result["links"])
    assert sum(row["count"] for row in result["delay_bins"]) == totals["completed"]
    assert result["pairs"][0]["flights"] >= result["pairs"][-1]["flights"] and result["connected_pairs"] == 306
    busiest = max(result["hourly"], key=lambda row: row["departures"])
    assert 7 <= busiest["hour"] <= 19 and result["hourly"][0]["requested"] > 0


def test_the_wire_checks_analyses_copies_the_stored_network_and_keeps_studies(tmp_path):
    app = FastAPI()
    app.include_router(create_route_studio_router(RouteStudio(StudyRecords(tmp_path / "studies.json", "RD"), existing=existing)))
    client = TestClient(app)
    options = client.get("/api/v1/route-studio/options").json()
    assert options["traffic"]["daily_flights"] == 600 and len(options["hourly_departure_pct"]) == 24
    assert [item["id"] for item in options["arrival_management"]] == ["hold", "ground_delay"]
    copied = client.get("/api/v1/route-studio/existing").json()
    assert len(copied["network"]["vertiports"]) == 19 and isinstance(copied["checks"], list)
    checked = client.post("/api/v1/route-studio/check", json={"network": pair(nodes=GENTLE)}).json()
    assert checked["checks"] == [] and checked["network"]["links"][0]["segment"] == "C"
    result = client.post("/api/v1/route-studio/analyze", json={"network": pair(), "traffic": {"daily_flights": 100}}).json()
    assert result["totals"]["planned"] == 100 and result["schema_version"] == 1
    bad = client.post("/api/v1/route-studio/analyze", json={"network": pair(links=[])})
    assert bad.status_code == 422 and bad.json()["field"] == "network"
    exported = client.post("/api/v1/route-studio/export", json={"network": pair()}).json()
    assert len(exported["vertiports"]) == 2 and exported["routes"]["schema_version"] == 1
    crowded = pair()
    crowded["vertiports"][1]["stands"] = 20
    assert client.post("/api/v1/route-studio/export", json={"network": crowded}).json()["vertiports"][1]["gates"] == 20
    crowded["vertiports"][1]["stands"] = 21
    refused = client.post("/api/v1/route-studio/export", json={"network": crowded})
    drawing = client.post("/api/v1/route-studio/footprint", json={"facility": crowded["vertiports"][1]})
    assert refused.status_code == 422 and refused.json() == drawing.json(), "refused as the drawing refuses it"
    assert refused.json()["message"].endswith("자동 배치는 주기장 20개까지 지원합니다")
    checked_as_drawn = client.post("/api/v1/route-studio/check", json={"network": pair()}).json()["checks"]
    created = client.post("/api/v1/route-studio/studies", json={"network": pair(), "traffic": {"daily_flights": 300}})
    assert created.status_code == 201 and created.json()["study"]["id"] == "RD001"
    assert client.get("/api/v1/route-studio/studies").json()["studies"][0]["vertiports"] == 2
    read = client.get("/api/v1/route-studio/studies/RD001").json()["study"]
    assert read["traffic"]["daily_flights"] == 300 and read["checks"] == checked_as_drawn
    assert client.put("/api/v1/route-studio/studies/RD001", json={"network": pair(name="새 이름")}).json()["study"]["name"] == "새 이름"
    assert client.get("/api/v1/route-studio/studies/RD404").status_code == 404
    assert client.delete("/api/v1/route-studio/studies/RD001").json()["deleted"] == "RD001"
    without = TestClient(FastAPI())
    app2 = FastAPI()
    app2.include_router(create_route_studio_router(RouteStudio(StudyRecords(tmp_path / "other.json", "RD"))))
    assert TestClient(app2).get("/api/v1/route-studio/existing").status_code == 422 and without is not None


def scenario(rows, fleet, **options):
    return {
        "demand_mode": "schedule",
        "schedule": rows,
        "fleet": fleet,
        "start_minutes": 0,
        "end_minutes": 120,
        "turnaround_s": 120,
        **options,
    }


def leg(start, end, minute, **changes):
    return {"origin": start, "destination": end, "departure_minutes": minute, "count": 1, **changes}


def aircraft(count=1, **changes):
    return {
        "id": "taxi",
        "name": "Taxi",
        "count": count,
        "seats": 4,
        "cruise_mps": 60,
        "initial": {"VP001": count},
        **changes,
    }


def test_one_aircraft_moves_between_real_stands_and_waits_for_its_turnaround():
    a, b = "VP001", "VP002"
    r = route_traffic.analyze(pair(), scenario([leg(a, b, 1, passengers=6), leg(b, a, 2), leg(b, a, 3)], [aircraft()]))
    outward, back = r["replay"]["flights"]
    assert outward["aircraft_id"] == back["aircraft_id"] == r["fleet"][0]["id"]
    assert outward["destination_stand"] == back["origin_stand"]
    assert back["lift_off_s"] >= outward["touchdown_s"] + 120 - 0.1
    assert r["totals"]["planned"] == 3 and r["totals"]["completed"] == 2
    assert r["totals"]["unresolved_reasons"]["no_aircraft"] == 1
    assert outward["passengers"] == 4
    assert r["totals"]["unmet_passengers"] == r["totals"]["planned_passengers"] - r["totals"]["transported_passengers"]
    assert r["totals"]["unmet_passenger_reasons"] == {"seat_capacity": 2, "no_aircraft": 3}


def test_full_stands_allow_a_reciprocal_exchange_but_block_an_isolated_arrival():
    n = pair()
    for vp in n["vertiports"]:
        vp["stands"] = 1
    a, b = "VP001", "VP002"
    fl = [aircraft(2, initial={a: 1, b: 1})]
    one = route_traffic.analyze(n, scenario([leg(a, b, 1)], fl))
    assert one["totals"]["unresolved_reasons"] == {"destination_full": 1}
    both = route_traffic.analyze(n, scenario([leg(a, b, 1), leg(b, a, 1)], fl))
    assert both["totals"]["completed"] == 2
    x, y = both["replay"]["flights"]
    assert max(x["lift_off_s"], y["lift_off_s"]) <= min(x["touchdown_s"], y["touchdown_s"])
    assert x["destination_stand"] == y["origin_stand"] and y["destination_stand"] == x["origin_stand"]


def test_fleet_limits_explicit_schedule_and_passenger_profile():
    a, b = "VP001", "VP002"
    with pytest.raises(ValueError, match="fleet"):
        route_traffic.analyze(pair(), scenario([leg(a, b, 1)], [aircraft(3)]))
    with pytest.raises(ValueError, match="schedule"):
        route_traffic.analyze(pair(), scenario([leg(a, "missing", 1)], [aircraft()]))
    with pytest.raises(ValueError, match="schedule"):
        route_traffic.validate_traffic(scenario([leg(a, b, 120)], [aircraft()]))
    r = route_traffic.analyze(
        pair(),
        {
            "demand_mode": "passengers",
            "daily_passengers": 55,
            "hourly_weights": [1 if i == 8 else 0 for i in range(24)],
        },
    )
    assert r["totals"]["planned_passengers"] == 55
    assert sum(row["requested"] for row in r["hourly"] if row["hour"] != 8) == 0
    assert r["totals"]["planned"] < 55 and r["totals"]["fleet_size"] <= 4


def shared_corridor():
    n = pair()
    n["nodes"] = [
        {"id": "W", "latitude": 37.5, "longitude": 127.01},
        {"id": "E", "latitude": 37.5, "longitude": 127.09},
    ]
    links = [("fato:VP001:F1", "W"), ("W", "fato:VP001:F1"), ("fato:VP002:F1", "E"), ("E", "fato:VP002:F2"), ("W", "E")]
    n["links"] = [{"id": f"L{i}", "from": a, "to": b} for i, (a, b) in enumerate(links)]
    return n


def test_opposing_corridor_is_exclusive_and_a_second_altitude_can_carry_the_reverse_flight():
    a, b = "VP001", "VP002"
    fleet = [aircraft(2, initial={a: 1, b: 1})]
    plans = [leg(a, b, 1), leg(b, a, 1)]

    def run(layers):
        return route_traffic.analyze(shared_corridor(), scenario(plans, fleet, altitude_layers=layers))["replay"][
            "flights"
        ]

    x, y = run(1)
    assert max(x["times"][1], y["times"][1]) >= min(x["times"][2], y["times"][2])
    x, y = run(2)
    assert max(x["times"][1], y["times"][1]) < min(x["times"][2], y["times"][2])
    assert abs(x["altitudes_m"][1] - y["altitudes_m"][1]) == pytest.approx(120)


def test_fast_follower_cannot_overtake_a_slow_aircraft_on_the_same_layer():
    a, b = "VP001", "VP002"
    fleet = [aircraft(id="slow", seats=6, cruise_mps=30), aircraft(id="fast", seats=2, cruise_mps=100)]
    opts = scenario(
        [leg(a, b, 1, passengers=6), leg(a, b, 1, passengers=2)],
        fleet,
        departure_separation_s=5,
        arrival_separation_s=5,
    )
    x, y = route_traffic.analyze(shared_corridor(), opts)["replay"]["flights"]
    assert (x["type_id"], y["type_id"]) == ("slow", "fast")
    for i in (1, 2):
        assert y["times"][i] >= x["times"][i] + 1500 / 30 - 0.01


def test_twenty_thousand_requests_with_no_fleet_keep_their_passengers_and_reason():
    r = route_traffic.analyze(pair(), scenario([leg("VP001", "VP002", 1, count=20000, passengers=600000)], []))
    assert r["totals"]["unresolved_reasons"] == {"no_aircraft": 20000}
    assert r["totals"]["unmet_passengers"] == 600000
    assert len(r["unresolved_requests"]) == 20000 and not r["replay"]["flights"]
    with pytest.raises(ValueError, match="schedule"):
        route_traffic.analyze(pair(), scenario([leg("VP001", "VP002", 1, count=20000), leg("VP002", "VP001", 2)], []))


def test_an_arrival_holds_its_fix_until_it_enters_the_final_link():
    n = shared_corridor()
    for vp in n["vertiports"]:
        vp["stands"] = 4
    r = route_traffic.analyze(
        n,
        scenario(
            [leg("VP001", "VP002", 1, count=3)],
            [aircraft(3)],
            departure_separation_s=5,
            arrival_separation_s=600,
            link_separation_m=50,
        ),
    )
    fs = r["replay"]["flights"]
    assert len(fs) == 3 and fs[1]["hold_s"] > 100
    for earlier, later in zip(fs, fs[1:]):
        assert earlier["times"][-2] + earlier["hold_s"] <= later["times"][-2] + 1e-6


def crossing_network(second_height=300, reference="agl"):
    coords = [("A", 0, -0.1), ("B", 0, 0.1), ("C", -0.1, 0), ("D", 0.1, 0)]
    n = {
        "name": "crossing",
        "vertiports": [
            {
                "id": vp,
                "name": vp,
                "latitude": lat,
                "longitude": lon,
                "stands": 2,
                "fatos": [{"id": "F1", "role": "both"}],
            }
            for vp, lat, lon in coords
        ],
        "nodes": [],
        "links": [],
    }
    for vp, lat, lon in coords:
        n["nodes"].append(
            {
                "id": "N" + vp,
                "latitude": lat * 0.9,
                "longitude": lon * 0.9,
                "altitude_m": 300 if vp in ("A", "B") else second_height,
                "altitude_reference": "agl" if vp in ("A", "B") else reference,
            }
        )
        n["links"].append(
            {
                "id": "T" + vp,
                "from": "fato:" + vp + ":F1" if vp in ("A", "C") else "N" + vp,
                "to": "N" + vp if vp in ("A", "C") else "fato:" + vp + ":F1",
            }
        )
    n["links"] += [{"id": "EW", "from": "NA", "to": "NB"}, {"id": "NS", "from": "NC", "to": "ND"}]
    return n


def test_crossing_uses_actual_altitude_and_a_common_vertical_reference():
    opts = scenario([leg("A", "B", 1), leg("C", "D", 1)], [aircraft(2, initial={"A": 1, "C": 1})])

    def difference(network, layers):
        a, b = route_traffic.analyze(network, dict(opts, altitude_layers=layers))["replay"]["flights"]
        return abs(sum(a["times"][1:3]) / 2 - sum(b["times"][1:3]) / 2)

    assert difference(crossing_network(), 1) >= 1500 / 60 - 0.01
    assert difference(crossing_network(), 2) < 1
    assert difference(crossing_network(550), 1) < 1
    assert difference(crossing_network(550, "msl"), 2) >= 1500 / 60 - 0.01


def test_three_fully_parked_ports_can_release_their_stands_in_a_cycle():
    n = {"name": "cycle", "vertiports": [], "nodes": [], "links": []}
    for vp, lat, lon in [("A", 0, 0), ("B", 0, 0.12), ("C", 0.12, 0)]:
        n["vertiports"].append(
            {
                "id": vp,
                "name": vp,
                "latitude": lat,
                "longitude": lon,
                "stands": 1,
                "fatos": [{"id": "F1", "role": "both"}],
            }
        )
        n["nodes"].append({"id": "N" + vp, "latitude": lat + 0.005, "longitude": lon + 0.005})
        pad = f"fato:{vp}:F1"
        n["links"] += [{"id": "out" + vp, "from": pad, "to": "N" + vp}, {"id": "in" + vp, "from": "N" + vp, "to": pad}]
    edges = [("A", "B"), ("B", "C"), ("C", "A")]
    n["links"] += [{"id": a + b, "from": "N" + a, "to": "N" + b} for a, b in edges]
    result = route_traffic.analyze(
        n, scenario([leg(a, b, 1) for a, b in edges], [aircraft(3, initial={"A": 1, "B": 1, "C": 1})])
    )
    assert result["totals"]["completed"] == 3
    flights = result["replay"]["flights"]
    for f in flights:
        leaving = next(g for g in flights if g["origin_stand"] == f["destination_stand"])
        assert f["touchdown_s"] >= leaving["lift_off_s"]


def test_saved_deck_taxi_follows_authored_links_and_the_return_waits_at_the_stand():
    import math

    n = pair()
    for port in n["vertiports"]:
        definition = vertiport_layout.validate_definition(
            {
                "name": port["name"],
                "latitude": port["latitude"],
                "longitude": port["longitude"],
                "gates": 2,
                "fatos": port["fatos"],
            }
        )
        port["deck"] = vertiport_layout.generate_layout(definition)
        port["deck_kind"] = "saved"
    r = route_traffic.analyze(n, scenario([leg("VP001", "VP002", 1), leg("VP002", "VP001", 2)], [aircraft()]))
    out, back = r["replay"]["flights"]
    for f in (out, back):
        for prefix, start, end in (("taxi_out", "taxi_out_s", "lift_off_s"), ("taxi_in", "taxi_in_s", "at_stand_s")):
            points = f[prefix + "_points_m"]
            distance = sum(math.dist(a, b) for a, b in zip(points, points[1:]))
            assert len(points) > 2 and f[end] - f[start] == pytest.approx(distance / 1.5)
        assert f["taxi_in_s"] == f["touchdown_s"]
    assert back["taxi_out_s"] >= out["at_stand_s"] + 120 - 1e-6
    assert all(v["surface_model"] == "saved" for v in r["vertiports"])


@pytest.mark.parametrize("shape", ["single_lane", "junction", "drawn_crossing"])
def test_opposite_ground_movements_reserve_authored_lane_node_and_crossing(shape):
    from engine.simulation.route_airspace import Airspace
    from engine.simulation.route_surface import Surface

    xy = {"F1": [50, 0], "G1": [-50, 0], "F2": [0, 50], "G2": [0, -50], "J": [0, 0]}
    ends = [("G1", "J"), ("J", "F1"), ("G2", "J"), ("J", "F2")] if shape == "junction" else [("G1", "F1"), ("G2", "F2")]
    edges = [
        {"id": f"E{i}", "from": a, "to": b, "direction": "both", "points_m": [xy[a], xy[b]]}
        for i, (a, b) in enumerate(ends)
    ]
    pad = lambda name: {"id": name, "radius_m": 6}
    deck = {
        "fatos": [pad("F1"), pad("F2")],
        "gates": [pad("G1"), pad("G2")],
        "edges": edges,
        "nodes": [{"id": k} for k in xy],
    }
    surface = Surface({"id": "VP", "fatos": deck["fatos"], "deck": deck, "deck_kind": "saved"}, 2)
    first = surface.path("G1", "F1")
    second = surface.path("F1", "G1") if shape == "single_lane" else surface.path("F2", "G2")
    for cal, offset, duration, direction, gap, _ in first["claims"]:
        cal.add(offset, duration, direction, gap)
    available = Airspace.settle(0, second["claims"], set())
    assert available >= (50 if shape == "single_lane" else 6)


def test_saved_one_way_dead_end_cannot_generate_a_phantom_taxi_route():
    n = pair()
    vp = n["vertiports"][0]
    vp["deck"] = vertiport_layout.generate_layout(
        vertiport_layout.validate_definition(
            {
                "name": vp["name"],
                "latitude": vp["latitude"],
                "longitude": vp["longitude"],
                "gates": 2,
                "fatos": vp["fatos"],
            }
        )
    )
    for edge in vp["deck"]["edges"]:
        if edge["from"].startswith("G"):
            edge["from"], edge["to"] = edge["to"], edge["from"]
            edge["points_m"].reverse()
            edge["direction"] = "forward"
    r = route_traffic.analyze(n, scenario([leg("VP001", "VP002", 1)], [aircraft()]))
    assert r["totals"]["unresolved_reasons"] == {"no_taxi_path": 1}
