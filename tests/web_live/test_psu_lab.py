"""The PSU lab: a written rulebook answers every clash of a day of point traffic."""
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from solutions.aam.integrated_operations.stakeholders import psu_rulebook
from communication.web.domains.uam.psu_lab_routes import create_psu_lab_router
from data.simulation.study_records import StudyRecords
from engine.contracts.role_seats import PsuTrafficSeat
from engine.simulation import managed_traffic
from engine.simulation.decision_policy import PSU_PARAMETERS
from solutions.aam.integrated_operations.mission.psu_lab import DEMO_ID, PsuLab, demo_network, simulation_basis

TEMPLATES = {item["id"]: item["rulebook"] for item in psu_rulebook.templates()}


def test_simulator_rules_expose_real_gate_sequence_and_owned_settings(tmp_path):
    lab = PsuLab(StudyRecords(tmp_path / 'psu.json', 'PL'),
                 policy=lambda: {'psu': {'landing_staging_wait_s': 45}})
    policy = lab.describe()['simulator_rules']
    groups = {group['id']: group['rules'] for group in policy['groups']}
    assert [rule['id'] for rule in groups['no_stand'][:4]] == [
        'gate_assignment_phase', 'gate_touchdown_queue', 'gate_touchdown_path', 'gate_touchdown_wait']
    assert 'assign_gate_after_touchdown' in groups['no_stand'][0]['settings']
    assert 'landing_staging_wait_s' in next(rule for rule in groups['no_stand']
                                           if rule['id'] == 'gate_stage')['settings']
    assert policy['values']['landing_staging_wait_s'] == 45
    assert set(policy['values']) == {parameter['id'] for parameter in policy['parameters']}
    assert set(policy['values']) == {p['id'] for p in PSU_PARAMETERS if not p.get('source')}


def run(rulebook, **traffic):
    book = psu_rulebook.validate(rulebook)
    return managed_traffic.analyze(demo_network(), traffic, psu_rulebook.RulebookSeat(book), book["order"])


def gap(values):
    ordered = sorted(values)
    return min((b - a for a, b in zip(ordered, ordered[1:])), default=1e9)


def test_existing_policy_values_populate_the_starting_rules_and_traffic():
    configured = {"psu": {"fato_departure_separation_s": 80, "fato_landing_separation_s": 120,
                          "fato_mixed_separation_s": 100, "entry_spacing_s": 140, "approach_headway_s": 85,
                          "entry_per_fato": False, "minimum_hold_s": 35, "maximum_hold_s": 7200,
                          "assign_gate_after_touchdown": False, "allocate_fatos": False}}
    template, source = simulation_basis(configured)
    assert source["effective_entry_s"] == 170
    assert template["traffic"] == {"departure_separation_s": 80, "arrival_separation_s": 120,
                                  "mixed_separation_s": 100, "entry_separation_s": 170, "entry_per_fato": False}
    book = template["rulebook"]
    assert [r["id"] for r in book["situations"]["departure_fato"]["rules"]] == ["wait_for_departure_pad"]
    seat = psu_rulebook.RulebookSeat(book)
    assert seat.decide("arrival_entry", {})["action"] == "ground_wait"
    assert seat.decide("arrival_fato", {"needed_s": 35})["limit"] == 7200
    assert seat.decide("arrival_fato", {"needed_s": 34})["action"] == "ground_wait"
    assert seat.decide("no_stand", {"needed_s": 35})["action"] == "air_hold"
    defaults, _ = simulation_basis()
    assert all(entry["rules"] for entry in defaults["rulebook"]["situations"].values())
    seat = psu_rulebook.RulebookSeat(defaults["rulebook"])
    assert seat.decide("no_stand", {"landing_only_fato": 1, "needed_s": 30})["action"] == "wait_on_fato"
    assert seat.decide("no_stand", {"landing_only_fato": 1, "needed_s": 30.1})["action"] == "air_hold"
    assert seat.decide("no_stand", {"landing_only_fato": 0, "needed_s": 30})["action"] == "air_hold"
    assert [r["id"] for r in simulation_basis({"psu": {"landing_staging_wait_s": 0}})[0]["rulebook"]["situations"]["no_stand"]["rules"]] == [
        "hold_for_stand", "delay_until_stand"]
    assert "entry_separation_s" not in managed_traffic.validate_traffic()


def test_mixed_fato_gap_is_counted_between_operation_starts_in_both_directions():
    preset, _ = simulation_basis()
    pad = managed_traffic._Fato(managed_traffic.validate_traffic(preset["traffic"]))
    pad.add(100, "departure", "d1")
    assert pad.earliest(30, "arrival") == (175, "d1")
    assert pad.earliest(120, "departure") == (160, "d1")
    pad.add(175, "arrival", "a1")
    assert pad.earliest(220, "departure") == (250, "a1")
    assert pad.earliest(220, "arrival") == (265, "a1")


def test_existing_policy_meter_delays_departures_and_keeps_touchdown_spacing():
    template, _ = simulation_basis()
    result = run(template["rulebook"], **template["traffic"])
    assert result["totals"]["completed"] == 600
    metered = [event for event in result["events"] if event["situation"] == "arrival_entry"]
    assert metered and all(event["context"]["airborne"] is False and event["ground_s"] > 0 for event in metered)
    arrivals = {}
    for flight in result["replay"]["flights"]:
        arrivals.setdefault(flight["nodes"][-1], []).append(flight["touchdown_s"])
    assert all(gap(times) >= template["traffic"]["entry_separation_s"] - .11 for times in arrivals.values())


def test_staging_reserves_the_pad_until_the_stand_opens_and_skips_conflicting_reservation():
    preset, _ = simulation_basis()
    t = managed_traffic.validate_traffic({**preset["traffic"], "arrival_separation_s": 24, "entry_separation_s": 0})
    seat = psu_rulebook.RulebookSeat(preset["rulebook"])
    request = {"id": "demo", "origin": "VP001", "destination": "VP002", "requested_s": 600, "passengers": 3}

    def fixture():
        day = managed_traffic._Day(demo_network(), t, seat)
        path = day.options[("VP001", "VP002")][0]
        pad = day.pads[path["nodes"][-1]]
        landing = 600 + t["takeoff_s"] + sum(leg[3] / day.speeds[leg[4]] for leg in path["legs"])
        for stand in day.stands["VP002"]:
            stand.add(0, landing + t["landing_s"] + 20, "previous")
        return day, pad, landing

    day, pad, landing = fixture()
    day.plan_flight(request)
    flight = day.flights[0]
    assert flight["fato_wait_s"] == 20
    assert flight["pad_release_s"] - flight["touchdown_s"] == pytest.approx(20)
    assert pad.earliest(landing + t["landing_s"], "arrival")[0] == pytest.approx(flight["pad_release_s"], abs=.06)
    assert any(event["rule"] == "stage_on_landing_pad" and event["fato_wait_s"] == 20 for event in day.events)

    day, pad, landing = fixture()
    pad.add(landing + 30, "arrival", "incoming")
    day.plan_flight(request)
    assert day.flights[0]["fato_wait_s"] == 0
    assert any("stage_on_landing_pad" in event["refused"] for event in day.events)


def test_a_rulebook_is_normalised_and_its_mistakes_are_named():
    book = psu_rulebook.validate({"name": "빈 규칙집"})
    assert set(book["situations"]) == set(psu_rulebook.SITUATIONS)
    assert book["situations"]["arrival_fato"] == {"rules": [], "otherwise": {"action": "air_hold"}}
    assert book["order"] == {"key": "request", "window_s": 120.0}
    rule = lambda **then: {"situations": {"late": {"rules": [{"when": [{"field": "delay_s", "op": ">=", "value": 900}], "then": then}]}}}
    for raw, field in ((rule(action="divert"), "situations.late.rules[0].then.action"),
                       ({"situations": {"crossing": {"otherwise": {"action": "carry_on"}}}}, "situations.crossing.otherwise.action"),
                       ({"situations": {"crossing": {"rules": [{"when": [], "then": {"action": "air_hold"}}]}}}, "when"),
                       ({"situations": {"crossing": {"rules": [{"when": [{"field": "mood", "op": ">=", "value": 1}],
                                                                "then": {"action": "air_hold"}}]}}}, "field"),
                       ({"order": {"key": "biggest"}}, "order.key")):
        with pytest.raises(ValueError, match=field.replace("[", r"\[").replace("]", r"\]")):
            psu_rulebook.validate(raw)
    assert all(psu_rulebook.validate(item["rulebook"]) == item["rulebook"] for item in psu_rulebook.templates())


def test_the_seat_walks_the_rules_in_order_and_skips_what_was_refused():
    seat = psu_rulebook.RulebookSeat(TEMPLATES["airborne"])
    assert isinstance(seat, PsuTrafficSeat)
    short, long = {"needed_s": 20, "reserve_s": 2000}, {"needed_s": 200, "reserve_s": 2000}
    assert seat.decide("crossing", short) == {"rule": "slow", "action": "slow_down", "limit": 15.0}
    assert seat.decide("crossing", short, ("slow",)) == {"rule": "hold", "action": "air_hold", "limit": 300.0}
    assert seat.decide("crossing", long) == {"rule": "otherwise", "action": "ground_wait"}
    assert seat.decide("crossing", long, ("otherwise",)) is None
    assert seat.decide("crossing", {}) == {"rule": "otherwise", "action": "ground_wait"}, "a figure not given matches no rule"


@pytest.mark.parametrize("template", list(TEMPLATES))
def test_whatever_the_rules_no_spacing_is_broken(template):
    result = run(TEMPLATES[template], daily_flights=900, altitude_levels=2)
    traffic, flights = result["traffic"], [f for f in result["replay"]["flights"] if f["status"] in ("completed", "diverted")]
    assert len(flights) > 300
    lifts, landings, lanes = {}, {}, {}
    for f in flights:
        assert f["arrive"] == sorted(f["arrive"]) and all(b >= a - 0.05 for a, b in zip(f["arrive"], f["leave"]))
        assert f["lift_off_s"] >= f["requested_s"] - 0.05
        assert f["hold_s"] == pytest.approx(sum(b - a for a, b in zip(f["arrive"][1:], f["leave"][1:])), abs=0.6)
        lifts.setdefault(f["nodes"][0], []).append(f["lift_off_s"])
        landings.setdefault(f["nodes"][-1], []).append(f["leave"][-1])
        for index in range(1, len(f["nodes"]) - 2):      # the cruise links, by direction and level
            lanes.setdefault((f["nodes"][index], f["nodes"][index + 1], f["level"]), []).append(f["leave"][index])
    assert all(gap(values) >= traffic["departure_separation_s"] - 0.2 for values in lifts.values())
    assert all(gap(values) >= traffic["arrival_separation_s"] - 0.2 for values in landings.values())
    assert all(gap(values) >= traffic["link_separation_m"] / traffic["cruise_mps"] - 0.2 for values in lanes.values())
    # Two flights crossing at X on the same level are never closer than the crossing spacing.
    passes = {}
    for f in flights:
        if "X" in f["nodes"]:
            at = f["nodes"].index("X")
            passes.setdefault(f["level"], []).append((f["arrive"][at], f["nodes"][at - 1], f["nodes"][at + 1]))
    for level in passes.values():
        level.sort()
        for (t1, a1, b1), (t2, a2, b2) in zip(level, level[1:]):
            if (a1, b1) != (a2, b2) and (a1, b1) != (b2, a2):
                assert t2 - t1 >= traffic["crossing_separation_s"] - 0.2


def test_the_rules_decide_where_the_waiting_goes_and_the_day_is_repeatable():
    ground, air = run(TEMPLATES["ground_first"]), run(TEMPLATES["airborne"])
    assert ground == run(TEMPLATES["ground_first"])
    assert ground["totals"]["air_hold_min"] == 0 and ground["totals"]["slow_min"] == 0 and ground["totals"]["ground_wait_min"] > 0
    assert air["totals"]["air_hold_min"] > 0 and air["totals"]["slow_min"] > 0
    assert air["totals"]["ground_wait_min"] < ground["totals"]["ground_wait_min"]
    assert {e["action"] for e in ground["events"]} == {"ground_wait"}
    by = {s["id"]: s for s in air["situations"]}
    assert by["crossing"]["actions"].get("air_hold", 0) > 0 and by["crossing"]["rules"].get("slow", 0) > 0
    assert sum(s["count"] for s in air["situations"]) == air["totals"]["events"] == len(air["events"])
    event = next(e for e in air["events"] if e["action"] == "air_hold")
    assert event["hold_s"] == event["needed_s"] > 0 and event["other"] and event["place"]["kind"] in ("fato", "node", "link", "vertiport")
    assert {"needed_s", "delay_s", "reserve_s", "passengers", "alternatives"} <= set(event["context"])


def test_cancelling_diverting_and_levels_show_up_in_the_totals():
    late = {"situations": {"late": {"rules": [{"id": "drop", "when": [{"field": "delay_s", "op": ">=", "value": 600}],
                                               "then": {"action": "cancel"}}]}}}
    crowded = run({**TEMPLATES["ground_first"], **late, "name": "결항"}, daily_flights=1400)
    assert crowded["totals"]["cancelled"] > 0
    assert crowded["totals"]["completed"] + crowded["totals"]["cancelled"] + crowded["totals"]["unresolved"] == 1400
    assert all(f["status"] != "completed" or f["ground_delay_s"] + f["hold_s"] + f["slow_s"] < 600 + 600 for f in crowded["replay"]["flights"])
    diverting = run({"name": "회항", "situations": {"no_stand": {"rules": [
        {"id": "go", "when": [{"field": "needed_s", "op": ">=", "value": 300}], "then": {"action": "divert"}}],
        "otherwise": {"action": "ground_wait"}}}}, daily_flights=1100)
    assert diverting["totals"]["diverted"] > 0
    assert all(f["diverted_to"] != f["destination"] for f in diverting["replay"]["flights"] if f["status"] == "diverted")
    level_rule = {"situations": {"crossing": {"rules": [{"id": "up", "when": [{"field": "needed_s", "op": ">=", "value": 0}],
                                                         "then": {"action": "change_level"}}], "otherwise": {"action": "ground_wait"}}}}
    one, two = run({"name": "층", **level_rule}, daily_flights=900), run({"name": "층", **level_rule}, daily_flights=900, altitude_levels=2)
    assert {f["level"] for f in one["replay"]["flights"] if "level" in f} == {0}
    assert {f["level"] for f in two["replay"]["flights"] if "level" in f} == {0, 1}
    crossing = lambda result: next(s for s in result["situations"] if s["id"] == "crossing")
    assert crossing(two)["ground_min"] < crossing(one)["ground_min"], "a second level takes crossing traffic off the ground wait"
    assert crossing(one)["refusals"] > 0, "with one level the rule cannot be carried out and the next answers"


def test_an_impossible_answer_leaves_the_flight_unresolved_not_unsafe():
    class Stubborn:
        def decide(self, situation, context, refused=()):
            return None if refused else {"rule": "only", "action": "air_hold", "limit": 20.0}

    result = managed_traffic.analyze(demo_network(), {"daily_flights": 900}, Stubborn())
    assert result["totals"]["unresolved"] > 0
    assert all("lift_off_s" not in f for f in result["replay"]["flights"] if f["status"] == "unresolved")
    assert any(e["action"] == "unresolved" and e["refused"] == ["only"] for e in result["events"])
    with pytest.raises(ValueError, match="daily_flights"):
        managed_traffic.validate_traffic({"daily_flights": 0})


def test_the_wire_describes_runs_and_keeps_studies(tmp_path):
    app = FastAPI()
    extra = lambda: iter([("mine", "내 항로망", demo_network)])
    app.include_router(create_psu_lab_router(PsuLab(StudyRecords(tmp_path / "studies.json", "PL"), extra)))
    client = TestClient(app)
    options = client.get("/api/v1/psu-lab/options").json()
    assert [s["id"] for s in options["rulebook"]["situations"]] == list(psu_rulebook.SITUATIONS)
    assert [n["id"] for n in options["networks"]] == [DEMO_ID, "mine"]
    assert [t["id"] for t in options["rulebook"]["templates"]] == ["simulation_psu", *TEMPLATES]
    assert options["traffic"]["entry_separation_s"] == options["simulation_policy"]["effective_entry_s"] == 150
    assert options["traffic"]["daily_flights"] == 600
    network = client.get(f"/api/v1/psu-lab/networks/{DEMO_ID}").json()
    assert len(network["network"]["vertiports"]) == 4 and network["checks"] == []
    assert client.get("/api/v1/psu-lab/networks/nowhere").status_code == 422
    result = client.post("/api/v1/psu-lab/analyze", json={"rulebook": TEMPLATES["airborne"], "network": "mine",
                                                         "traffic": {"daily_flights": 300}}).json()
    assert result["totals"]["planned"] == 300 and result["rulebook"]["name"] == "공중 흡수" and result["network_id"] == "mine"
    bad = client.post("/api/v1/psu-lab/analyze", json={"rulebook": {"situations": {"late": {"otherwise": {"action": "divert"}}}}})
    assert bad.status_code == 422 and bad.json()["field"] == "situations.late.otherwise.action"
    created = client.post("/api/v1/psu-lab/studies", json={"rulebook": TEMPLATES["flow"], "traffic": {"daily_flights": 800}})
    assert created.status_code == 201 and created.json()["study"]["id"] == "PL001"
    assert client.get("/api/v1/psu-lab/studies").json()["studies"][0]["name"] == "흐름 우선"
    read = client.get("/api/v1/psu-lab/studies/PL001").json()["study"]
    assert read["traffic"]["daily_flights"] == 800 and read["rulebook"]["order"]["key"] == "passengers"
    assert client.get("/api/v1/psu-lab/studies/PL404").status_code == 404
    assert client.delete("/api/v1/psu-lab/studies/PL001").json()["deleted"] == "PL001"
