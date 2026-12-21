from copy import deepcopy

import pytest

from models import flight_plan, route_network, scheduled_route
from solutions.aam.integrated_operations.mission.ground_control import VertiportGroundControl
from solutions.aam.integrated_operations.mission.integrated_operations_plan import OperationsPlanner
from solutions.aam.integrated_operations.mission.psu_lab import demo_network, simulation_basis


class RouteStudies:
    def __init__(self):
        self.study = {
            "id": "saved",
            "name": "저장된 시험장",
            "network": demo_network(),
            "traffic": {
                "start_minutes": 390,
                "end_minutes": 450,
                "demand_mode": "schedule",
                "schedule": [
                    {"origin": "VP001", "destination": "VP003", "departure_minutes": 390, "count": 2,
                     "passengers": 4},
                ],
            },
        }

    def list(self):
        return [{"id": "saved", "name": self.study["name"]}]

    def get(self, key):
        return self.study if key == "saved" else None

    def existing(self):
        return {"network": self.study["network"]}


class PsuStudies:
    def list(self):
        return [{"id": "cancel", "name": "대기 대신 결항"}]

    def describe(self):
        template, _ = simulation_basis()
        return {"rulebook": {"templates": [template]}}

    def network(self, key):
        return {"network": demo_network()}

    def get(self, key):
        return {"name": "대기 대신 결항", "rulebook": {
            "name": "대기 대신 결항",
            "situations": {"departure_fato": {
                "rules": [{"id": "capacity_cancel", "when": [{"field": "needed_s", "op": ">", "value": 0}],
                           "then": {"action": "cancel"}}],
                "otherwise": {"action": "ground_wait"},
            }},
        }} if key == "cancel" else None


def test_automatic_aircraft_types_agree_between_integrated_plan_and_native_inventory():
    planner = OperationsPlanner(RouteStudies(), PsuStudies(), max_requests=48)
    result = planner.plan({"route_study": "example", "rulebook": "standard",
                           "traffic": {"demand_mode": "capacity", "capacity_pct": 100, "seed": 44}})
    actual = {a["aircraft_id"]: a["asset_id"] for a in result["schedule"]["aircraft"]}
    assert len(set(actual.values())) >= 2
    assert sum(row["aircraft"] for row in result["summary"]["by_aircraft_model"]) == len(actual)
    assert sum(row["flights"] for row in result["summary"]["by_aircraft_model"]) == result["summary"]["planned"]
    for f in result["flights"]:
        if f.get("aircraft_id"):
            assert actual[f["aircraft_id"]] == f["aircraft_asset_id"]
            assert f["ground_mode"] in ("carrier", "taxi")


def test_integrated_capacity_uses_the_selected_rulebook_and_preserves_the_source():
    source = RouteStudies()
    original = deepcopy(source.study)
    planner = OperationsPlanner(source, PsuStudies(), max_requests=48)
    def ask(percent):
        return {"route_study": "example", "rulebook": "standard",
                "traffic": {"demand_mode": "capacity", "capacity_pct": percent, "seed": 44}}
    at_peak = planner.plan(ask(100))
    ref = at_peak["summary"]["capacity"]
    assert 0 < ref["reference_passengers"] == at_peak["summary"]["passengers"]
    assert len(ref["trials"]) >= 2
    preview = planner.demand(ask(65))
    actual = planner.plan(ask(65))
    stats = actual["summary"]["capacity"]
    assert stats == preview["capacity"]
    assert stats["reference_passengers"] == ref["reference_passengers"]
    assert stats["assigned_passengers"] == preview["passengers"] == actual["summary"]["passengers"]
    assert 0 < stats["assigned_passengers"] <= stats["target_passengers"] < ref["reference_passengers"]
    assert sum(r["passengers"] for r in preview["hours"]) == stats["assigned_passengers"]
    assert preview["requested"] == actual["summary"]["planned"] == len(actual["schedule"]["flights"])
    assert all(f["scheduled_passengers"] == f["passengers"] > 0 for f in actual["flights"])
    assert source.study == original
    for value in (0, 101, True, None):
        with pytest.raises(ValueError):
            planner.demand(ask(value))


def test_imported_demand_and_rulebook_produce_an_executable_native_schedule():
    streets = RouteStudies()
    before = deepcopy(streets.study)
    planner = OperationsPlanner(streets, PsuStudies())
    assert {"example", "saved"} <= {entry["id"] for entry in planner.options()["route_studies"]}
    assert {"standard", "cancel"} <= {entry["id"] for entry in planner.options()["rulebooks"]}
    result = planner.plan({"route_study": "saved", "rulebook": "cancel", "traffic": {}})
    assert result["traffic"]["demand_mode"] == "schedule"
    assert result["summary"]["requested"] == 2
    assert result["summary"]["planned"] == 1
    assert any(event["rule"] == "capacity_cancel" and event["action"] == "cancel" for event in result["decisions"])
    assert result["schedule"]["window"]["start_s"] == 390 * 60
    flight, = result["schedule"]["flights"]
    start = route_network.fato_id(flight["origin"], flight["departure_fato"])
    finish = route_network.fato_id(flight["destination"], flight["arrival_fato"])
    assert scheduled_route.resolve(result["scenario_network"], flight["route_path"], start, finish)["distance_m"] > 1000
    assert streets.study == before


def test_explicitly_overriding_a_saved_demand_mode_uses_the_new_window():
    planner = OperationsPlanner(RouteStudies(), PsuStudies())
    plan = planner.plan({"route_study": "saved", "traffic": {
        "demand_mode": "flights", "daily_flights": 2, "start_minutes": 420, "end_minutes": 480,
    }})
    assert plan["summary"]["requested"] == 2
    assert all(420 * 60 <= f["requested_s"] < 480 * 60 for f in plan["flights"])
    assert plan["summary"]["start_s"] == 420 * 60


def test_integrated_reassigns_a_return_after_charging_and_accounts_for_every_passenger():
    from models.uam_energy import charge_step, energy_profile

    traffic = {"start_minutes": 390, "end_minutes": 575, "demand_mode": "schedule", "seats": 4,
               "fleet": [{"id": "solo", "seats": 4, "count": 1, "initial": {"VP001": 1}}],
               "schedule": [
                   {"origin": "VP001", "destination": "VP003", "departure_minutes": 390, "count": 1, "passengers": 4},
                   {"origin": "VP003", "destination": "VP001", "departure_minutes": 425, "count": 1, "passengers": 4},
                   {"origin": "VP001", "destination": "VP003", "departure_minutes": 574, "count": 1, "passengers": 4}]}
    plan = OperationsPlanner(RouteStudies(), PsuStudies()).plan({"route_study": "saved", "traffic": traffic})
    first, second, late = plan["flights"]
    a, b = plan["schedule"]["flights"]
    assert a["aircraft_id"] == b["aircraft_id"] and a["turnaround_s"] <= b["off_block_s"]
    assert second["requested_s"] < second["departure_s"] == b["off_block_s"]
    assert second["arrival_s"] == b["touchdown_s"] and b["turnaround_s"] <= 575 * 60
    profile = energy_profile(4)
    assert 0 < second["charge_window_s"] < b["off_block_s"] - a["in_block_s"]
    soc, _ = charge_step(profile, first["estimated_arrival_soc_pct"], second["charge_window_s"])
    assert second["estimated_departure_soc_pct"] == pytest.approx(soc, abs=.002)
    assert second["estimated_arrival_soc_pct"] >= profile["low_pct"]
    assert b["required_departure_soc_pct"] == second["required_departure_soc_pct"]
    assert profile["low_pct"] < b["required_departure_soc_pct"] <= second["estimated_departure_soc_pct"] + .001
    assert 0 < second["scheduled_passengers"] == b["passengers"] <= second["passengers"]
    assert late["status"] == "unserved" and "종료" in late["reason"]
    assert plan["summary"]["passengers"] == a["passengers"] + b["passengers"]
    assert plan["summary"]["unserved_passengers"] == 12 - a["passengers"] - b["passengers"]


def test_late_request_is_explained_before_dispatch_and_never_appears_in_the_fixed_plan():
    studies = RouteStudies()
    first = studies.study['traffic']['schedule'][0]
    first['count'] = 1
    studies.study['traffic']['schedule'].append(dict(first, origin='VP003', destination='VP001', departure_minutes=449))
    result = OperationsPlanner(studies, PsuStudies()).plan({'route_study': 'saved', 'traffic': {}})
    assert result['summary']['planned'] == 1
    assert result['summary']['requested'] == 2 and result['summary']['unserved'] == 1
    early, late = sorted(result['flights'], key=lambda f: f['requested_s'])
    assert late['status'] == 'unserved' and '주기' in late['reason']
    assert 'aircraft_id' not in late
    assert [f['flight_id'] for f in result['schedule']['flights']] == [early['id']]


def test_unknown_sources_and_empty_manual_schedules_are_visible():
    planner = OperationsPlanner(RouteStudies(), PsuStudies())
    with pytest.raises(ValueError, match="route_study"):
        planner.plan({"route_study": "missing"})
    with pytest.raises(ValueError, match="rulebook"):
        planner.plan({"rulebook": "missing"})
    plan = planner.plan({"route_study": "saved", "traffic": {"schedule": []}})
    assert plan["summary"]["planned"] == 0
    assert plan["schedule"] is None


def test_existing_geography_is_available_without_creating_a_study():
    source = RouteStudies()
    planner = OperationsPlanner(source, PsuStudies())
    rows = planner.options()["route_studies"]
    assert rows[0]["id"] == "existing" and rows[0]["name"] == "기존 시뮬레이션 환경"
    assert planner.plan({"route_study": "existing", "traffic": {"daily_flights": 2}})["summary"]["requested"] == 2
    assert source.study["network"]["name"] != rows[0]["name"]
    source.study["network"] = {"name": "비어 있음"}
    assert "existing" not in {row["id"] for row in planner.options()["route_studies"]}


def test_existing_network_uses_another_connected_pad_before_psu_booking():
    from solutions.aam.integrated_operations.mission.turnaround_planning import PlanningSurvey

    source = RouteStudies()
    network = source.study["network"]
    network["vertiports"][2]["fatos"].append({"id": "F3", "role": "landing"})
    network["links"].append({"id": "alt", "segment": "G", "from": "VP003E", "to": "fato:VP003:F3"})
    before = deepcopy(network)
    request = {"route_study": "existing", "traffic": source.study["traffic"]}
    baseline = OperationsPlanner(source, PsuStudies()).plan(request)
    chosen = baseline["schedule"]["flights"][0]["arrival_fato"]
    pad = next(f for f in baseline["scenario_network"]["fatos"] if f["id"] == "fato:VP003:" + chosen)

    class Obstacle:
        def top_agl(self, lat, lon, radius):
            return 100. if radius == 15 and flight_plan.haversine_m(
                (lat, lon), (pad["latitude"], pad["longitude"])) < 1. else 0.

    planner = OperationsPlanner(source, PsuStudies(), survey_factory=lambda ports:
        PlanningSurvey(ports, lambda lon, lat: 0., Obstacle(), {}))
    planned = planner.plan(request)
    assert planned["summary"]["requested"] == baseline["summary"]["requested"]
    assert planned["schedule"]["flights"][0]["arrival_fato"] != chosen
    assert any("FATO 수직 경로" in warning for warning in planned["warnings"])
    assert network == before


def test_existing_regions_keep_authored_links_and_plan_flights_in_both_directions():
    source = RouteStudies()
    network = source.study["network"]
    sites = {"seoul": {"VP001", "VP003"}, "ulsan": {"VP002", "VP004"}}
    for port, group in zip(network["vertiports"], ("수도권", "울산", "서울 실증", "울산 실증")):
        port["definition"] = {**port, "group": group, "gates": port["stands"]}
    network["nodes"][0]["altitude_m"] = 396.24
    network["nodes"].append({**network["nodes"][0], "id": "X2", "altitude_m": 350.52})
    for link in network["links"]:
        if link["id"][:5] in sites["ulsan"]:
            for key in ("from", "to"):
                if link[key] == "X":
                    link[key] = "X2"
    network["nodes"].append({**network["nodes"][0], "id": "seoul_alt", "altitude_m": 450})
    network["links"] += [
        {"id": "alt_depart", "from": "VP001X", "to": "seoul_alt"},
        {"id": "alt_join", "from": "seoul_alt", "to": "X"},
    ]
    before = deepcopy(network)
    planner = OperationsPlanner(source, PsuStudies())
    options = planner.options()["route_studies"][0]
    assert [{k: v for k, v in row.items() if k != "ports"} for row in options["regions"]] == [
        {"id": "seoul", "name": "서울", "vertiports": 2, "links": 10},
        {"id": "ulsan", "name": "울산", "vertiports": 2, "links": 8},
    ]
    assert {port["id"] for port in options["ports"]} == set.union(*sites.values())
    for row in options["regions"]:
        assert {port["id"] for port in row["ports"]} == sites[row["id"]]
        assert all(port["name"] and port["group"] and port["weight"] == 1 for port in row["ports"])
    for region, port_ids in sites.items():
        origin, destination = sorted(port_ids)
        environment = planner.environment({"route_study": "existing", "region": region, "rulebook": "missing"})
        plan = planner.plan({"route_study": "existing", "region": region, "traffic": {
            "demand_mode": "schedule", "schedule": [
                {"origin": origin, "destination": destination, "departure_minutes": 390, "count": 1},
                {"origin": destination, "destination": origin, "departure_minutes": 390, "count": 1},
            ],
        }})
        assert plan["region"] == region and plan["region_name"] in ("서울", "울산")
        assert {port["id"] for port in plan["network"]["vertiports"]} == port_ids
        assert {port["id"] for port in plan["scenario_vertiports"]} == port_ids
        assert environment == {"route_study": "existing", "region": region, "region_name": plan["region_name"],
                               "network": plan["network"], "scene": {"network": plan["scenario_network"],
                                                                      "vertiports": plan["scenario_vertiports"]}}
        assert {(flight["origin"], flight["destination"]) for flight in plan["schedule"]["flights"]} == {
            (origin, destination), (destination, origin),
        }
        expected_links = {link["id"] for link in network["links"] if link["id"][:5] in port_ids}
        if region == "seoul":
            expected_links.update(("alt_depart", "alt_join"))
        assert {link["id"] for link in plan["network"]["links"]} == expected_links
        authored = {node["id"]: node["altitude_m"] for node in plan["scenario_network"]["nodes"]}
        assert authored.get("X") == (396.24 if region == "seoul" else None)
        assert authored.get("X2") == (350.52 if region == "ulsan" else None)
        assert authored.get("seoul_alt") == (450 if region == "seoul" else None)
    full = planner.plan({"route_study": "existing", "region": "", "traffic": {"daily_flights": 1}})
    assert full["region"] == "" and len(full["network"]["vertiports"]) == 4
    assert source.study["network"] == before


def test_unavailable_regions_cannot_silently_plan_the_full_or_other_network():
    planner = OperationsPlanner(RouteStudies(), PsuStudies())
    assert planner.options()["route_studies"][0]["regions"] == []
    for study, region in (("example", "ulsan"), ("existing", "seoul"), ("existing", "unknown")):
        with pytest.raises(ValueError, match="region"):
            planner.plan({"route_study": study, "region": region})
        with pytest.raises(ValueError, match="region"):
            planner.environment({"route_study": study, "region": region})


def test_demand_preview_uses_the_same_requests_and_weights_as_planning():
    source = RouteStudies()
    network = source.study["network"]
    network["links"] = [link for link in network["links"] if link["id"] != "VP002g"]
    source.study["traffic"]["weights"] = {"VP001": 2.5}
    source.study["traffic"]["schedule"].append(
        {"origin": "VP001", "destination": "VP002", "departure_minutes": 420, "count": 1, "passengers": 3}
    )
    before = deepcopy(source.study)
    planner = OperationsPlanner(source, PsuStudies())
    options = {row["id"]: row for row in planner.options()["route_studies"]}
    assert options["saved"]["ports"][0] == {"id": "VP001", "name": "북", "weight": 2.5}
    assert len(options["example"]["ports"]) == 4
    request = {"route_study": "saved", "traffic": {}}
    preview = planner.demand(request)
    assert preview["requested"] == 3 and preview["reachable"] == 2 and preview["unreachable"] == 1
    assert preview["passengers"] == 7
    assert preview["hours"] == [
        {"start_s": 23400, "end_s": 25200, "requested": 2, "reachable": 2, "unreachable": 0, "passengers": 4},
        {"start_s": 25200, "end_s": 27000, "requested": 1, "reachable": 0, "unreachable": 1, "passengers": 3},
    ]
    assert preview["pairs"] == [
        {"origin": "VP001", "destination": "VP002", "requested": 1, "passengers": 3, "reachable": 0},
        {"origin": "VP001", "destination": "VP003", "requested": 2, "passengers": 4, "reachable": 2},
    ]
    assert preview == planner.demand(request)
    plan = planner.plan(request)
    assert preview["requested"] == plan["summary"]["requested"]
    assert preview["passengers"] == sum(flight["passengers"] for flight in plan["flights"])
    assert source.study == before


def test_native_plan_limits_reject_oversize_requests_instead_of_truncating():
    planner = OperationsPlanner(RouteStudies(), PsuStudies(), max_requests=1, max_aircraft=160)
    assert planner.options()["limits"]["daily_flights"] == 1
    with pytest.raises(ValueError, match="1편"):
        planner.plan({"route_study": "saved"})
    with pytest.raises(ValueError, match="1편"):
        planner.plan({"traffic": {"daily_flights": 2}})


def test_saved_one_way_deck_reaches_native_route_and_ground_authority():
    source = RouteStudies()
    port = source.study["network"]["vertiports"][0]
    port["deck"] = {
        "platform": {"corners_m": [[-30, -30], [30, -30], [30, 30], [-30, 30]]},
        "gates": [{"id": "G1", "center_m": [0, 0], "radius_m": 5}],
        "fatos": [{"id": key, "center_m": xy, "radius_m": 10} for key, xy in (
            ("F1", [0, 20]), ("F2", [20, 0]),
        )],
        "nodes": [],
        "edges": [
            {"id": "exit", "from": "G1", "to": "F1", "points_m": [[0, 0], [0, 20]],
             "direction": "forward", "width_m": 8},
            {"id": "arrive", "from": "F2", "to": "G1", "points_m": [[20, 0], [0, 0]],
             "direction": "forward", "width_m": 8},
        ],
    }
    plan = OperationsPlanner(source, PsuStudies()).plan({"route_study": "saved"})
    layout = plan["scenario_vertiports"][0]["layout"]
    assert flight_plan.taxi_path(layout, "G1", "F1")["nodes"] == ["G1", "F1"]
    assert flight_plan.taxi_path(layout, "F1", "G1") is None
    ground = VertiportGroundControl()
    ground.configure_vertiport(port["id"], layout)
    assert ground.propose_routes(port["id"], "F2", "G1")[0].node_ids == ("F2", "G1")
    assert ground.propose_routes(port["id"], "G1", "F2") == ()


def test_psu_altitude_decision_is_carried_into_physical_waypoint_heights():
    source = RouteStudies()
    source.study["traffic"]["schedule"] = [
        {"origin": "VP001", "destination": "VP003", "departure_minutes": 390, "count": 1},
        {"origin": "VP002", "destination": "VP004", "departure_minutes": 390, "count": 1},
    ]

    class SeparationRules(PsuStudies):
        def get(self, key):
            return {"traffic": {"crossing_separation_s": 90}, "rulebook": {
                "name": "층으로 분리",
                "situations": {
                    "crossing": {"otherwise": {"action": "change_level"}},
                    "arrival_fato": {"otherwise": {"action": "ground_wait"}},
                    "no_stand": {"otherwise": {"action": "ground_wait"}},
                },
            }}

    plan = OperationsPlanner(source, SeparationRules()).plan({
        "route_study": "saved", "rulebook": "levels",
        "traffic": {"altitude_layers": 2, "layer_spacing_m": 115},
    })
    assert plan["summary"]["planned"] == 2
    assert any(event["action"] == "change_level" for event in plan["decisions"])
    upper, = [f for f in plan["schedule"]["flights"] if any("ops:layer:" in node for node in f["route_path"])]
    native_nodes = {n["id"]: n for n in plan["scenario_network"]["nodes"]}
    for node_id in upper["route_path"][1:-1]:
        prefix, name = node_id.rsplit(":", 1)
        assert prefix == "ops:layer:1"
        assert native_nodes[node_id]["altitude_m"] == native_nodes[name]["altitude_m"] + 115


def test_airborne_instruction_uses_declared_fallback_in_native_preparation():
    source = RouteStudies()
    for port in source.study["network"]["vertiports"]:
        port["stands"] = 4

    class ArrivalRules(PsuStudies):
        def get(self, key):
            return {"rulebook": {
                "name": "공중 대기 이후 지상 대기",
                "situations": {"arrival_fato": {
                    "rules": [{"id": "airborne", "when": [{"field": "needed_s", "op": ">", "value": 0}],
                               "then": {"action": "air_hold"}}],
                    "otherwise": {"action": "ground_wait"},
                }},
            }}

    plan = OperationsPlanner(source, ArrivalRules()).plan({"route_study": "saved", "rulebook": "arrival"})
    assert plan["summary"]["planned"] == 2
    assert any("지점별 공중 대기" in note for note in plan["warnings"])
    assert any(event["situation"] == "arrival_fato" and event["action"] == "ground_wait"
               for event in plan["decisions"])
    assert all(event["action"] != "air_hold" for event in plan["decisions"])
