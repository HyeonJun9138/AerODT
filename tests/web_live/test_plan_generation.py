"""The multi-flight setup turned into a day of flights, and handed over.

What is fixed here is the join: the request the panel builds is accepted as it
is written, the route between two decks is planned once and reused, the run says
how far along it is while it runs, and the day it produces is a file the twin
can read back and fly. A request that cannot be built is refused by the name of
the field that stopped it rather than by a stack trace.
"""
import threading
import time

import pytest

from models import demand_profile, flight_schedule, schedule_planning
from models.route_network import network as build_network
from models.vertiport_layout import generate_layout, validate_definition
from solutions.aam.integrated_operations.mission import plan_generation


def vertiport(identifier, name, latitude, longitude, gates=3):
    definition = validate_definition({"name": name, "latitude": latitude, "longitude": longitude,
                                      "heading_deg": 0, "gates": gates, "platform_height_m": 20,
                                      "fatos": [{"role": "takeoff"}, {"role": "landing"}]})
    return {**definition, "id": identifier, "layout": generate_layout(definition)}


VERTIPORTS = [vertiport("VP1", "여의도", 37.525, 126.920),
              vertiport("VP2", "봉천", 37.478, 126.941),
              vertiport("VP3", "강남", 37.498, 127.028)]
NODES = [{"id": "WP1", "name": "영등포", "latitude": 37.515, "longitude": 126.925,
          "altitude_m": 304.8, "altitude_reference": "agl"},
         {"id": "WP2", "name": "신림동", "latitude": 37.490, "longitude": 126.933,
          "altitude_m": 304.8, "altitude_reference": "agl"}]
LINKS = [{"id": "L1", "from": "fato:VP1:F1", "to": "WP1", "segment": "C", "width_m": None, "name": "출발"},
         {"id": "L2", "from": "WP1", "to": "WP2", "segment": "F", "width_m": 300.0, "name": "순항"},
         {"id": "L3", "from": "WP2", "to": "fato:VP2:F2", "segment": "G", "width_m": None, "name": "도착"}]
NETWORK = build_network(NODES, LINKS, VERTIPORTS)


def vertiports():
    return list(VERTIPORTS)


def network():
    return NETWORK


def request(**changes):
    """What `demand_setup.buildRequest` sends, cut down to three decks."""
    scope = ["VP1", "VP2", "VP3"]
    share = round(1 / len(scope), 6)
    body = {
        "version": 1, "vertiports": scope,
        "pairs": [{"from": "VP1", "to": "VP2"}, {"from": "VP1", "to": "VP3"},
                  {"from": "VP2", "to": "VP3"}],
        "demand": {"mode": "direct", "daily_trips": 400,
                   "distribution": {"basis": "weight_pct", "vertiports": [
                       {"vertiport": identifier, "departure_share": share, "arrival_share": share}
                       for identifier in scope]}},
        "operating": {"start": "07:00", "end": "10:00", "minutes": 180},
        "seed": {"mode": "fixed", "value": 42},
        "fleet": [{"vertiport": identifier, "gates": 3, "aircraft": 2, "seats": 10,
                   "aircraft_by_class": {"seat2": 0, "seat4": 1, "seat6": 1}}
                  for identifier in scope],
        "scenario_date": "2026-09-11",
    }
    body.update(changes)
    return body


# ---------------------------------------------------------------- the request

def test_mixed_plan_pins_native_models_even_for_idle_and_replanned_aircraft():
    from models import aam_fleet
    from engine.simulation.skid_transport import skid_variant
    from solutions.aam.integrated_operations.mission.scenario_session import _include_idle_aircraft

    raw = request(review_only=True, fleet_policy="aam_mix")
    raw["demand"].update(mode="window", window_trips=400, objective="max_flights")
    validated = plan_generation.validate_request(raw)
    layouts = {p["id"]: p["layout"] for p in VERTIPORTS}
    stands = {port: [g["id"] for g in layout["gates"]] for port, layout in layouts.items()}
    inventory = plan_generation._fleet_rows(validated, stands, layouts)
    chosen = {r["aircraft_id"]: r["asset_id"] for r in inventory}
    assert len(set(chosen.values())) >= 4
    assert inventory == plan_generation._fleet_rows(validated, stands, layouts)
    for override in (None, list(reversed(inventory))):
        answer = plan_generation.generate(validated, vertiports=vertiports, network=network, fleet_override=override)
        view = answer["review"]
        schedule = flight_schedule.read_schedule(answer["csv"], vertiports=VERTIPORTS)
        assert not schedule["problems"]
        assert 0 < len(schedule["aircraft"]) < len(inventory)
        _include_idle_aircraft(schedule, inventory)
        assert {a["aircraft_id"]: a["asset_id"] for a in schedule["aircraft"]} == chosen
        for f, r in zip(schedule["flights"], view["flights"]):
            assert f["asset_id"] == chosen[f["aircraft_id"]] == r["aircraft_asset_id"]
            assert (r["ground_mode"] == "carrier") == skid_variant(f["asset_id"], f["aircraft_id"])
            assert aam_fleet.catalog()[f["asset_id"]]["seats"] == f["seats"]
        mix = view["summary"]["by_aircraft_model"]
        assert sum(m["aircraft"] for m in mix) == len(inventory)
        assert sum(m["flights"] for m in mix) == len(schedule["flights"])
        assert sum(m["passengers"] for m in mix) == view["summary"]["carried_passengers"]
        assert sum(m["carrier_flights"] for m in mix)*2 == view["summary"]["optimization"]["reservations"].get("carrier", 0)
    with pytest.raises(plan_generation.GenerationError, match="편성 방식"):
        plan_generation.validate_request(request(fleet_policy="invalid"))


def test_mixed_plan_does_not_send_a_large_body_to_a_smaller_deck_or_pad():
    from copy import deepcopy
    ports = deepcopy(VERTIPORTS)
    raw = request(review_only=True, fleet_policy="aam_mix")
    raw["demand"].update(mode="window", window_trips=400, objective="max_flights")
    validated = plan_generation.validate_request(raw)
    fleet = [{"aircraft_id": "A1", "vertiport": "VP1", "seats": 4, "stand": "G1", "asset_id": "joby_s4"},
             {"aircraft_id": "A2", "vertiport": "VP1", "seats": 4, "stand": "G2", "asset_id": "x_57"}]
    def run():
        return plan_generation.generate(validated, vertiports=lambda: ports, network=network, fleet_override=fleet)["review"]
    ports[1]["layout"]["dimensions"]["vehicle_d_m"] = 12
    flights = run()["flights"]
    assert flights and {f["aircraft_asset_id"] for f in flights} == {"x_57"}
    ports[1]["layout"]["fatos"][1]["radius_m"] = 6
    assert not run()["flights"]
    ports[0]["layout"]["gates"][0]["radius_m"] = 3
    with pytest.raises(plan_generation.GenerationError, match="주기장 규격"):
        plan_generation.generate(validated, vertiports=lambda: ports, network=network)


def test_network_dispatch_joins_the_review_and_csv_and_rejects_unknown_objectives():
    raw = request(review_only=True)
    raw['demand'].update(mode='window', window_trips=400, objective='max_flights')
    answer = plan_generation.generate(plan_generation.validate_request(raw), vertiports=vertiports, network=network)
    summary = answer['review']['summary']
    assert summary['ready_flights'] > 0
    assert summary['objective'] == 'max_flights'
    assert summary['optimization']['reservations']['air'] >= 3
    assert len(flight_schedule.read_schedule(answer['csv'], vertiports=VERTIPORTS)['flights']) == summary['ready_flights']
    assert summary['ready_flights'] == max(t['flights'] for t in summary['distribution_trials'])
    raw['demand']['objective'] = 'unknown'
    with pytest.raises(plan_generation.GenerationError) as error:
        plan_generation.validate_request(raw)
    assert error.value.field == 'demand.objective'


@pytest.mark.parametrize("objective", ["max_flights", "passengers"])
def test_powered_return_requires_real_charge_time_and_a_carrier_at_both_ends(objective):
    from copy import deepcopy
    from models.uam_energy import charge_step, energy_profile

    ports = deepcopy(VERTIPORTS)
    ports[1] = vertiport("VP2", "봉천", 37.30, 126.941)  # so far away that a full pack does not last for the way back
    both = build_network(NODES, [*LINKS,
        {"id": "L4", "from": "fato:VP2:F1", "to": "WP2", "segment": "C"},
        {"id": "L5", "from": "WP1", "to": "fato:VP1:F2", "segment": "G"}], ports)
    body = request(review_only=True, fleet=[{"vertiport": "VP1", "aircraft_by_class": {"seat2": 1}}])
    body["demand"].update(mode="window", window_trips=400, objective=objective)

    def generate():
        return plan_generation.generate(plan_generation.validate_request(body),
                                        vertiports=lambda: ports, network=lambda: both)["review"]

    chargers = ports[1]["layout"]["chargers"]
    ports[1]["layout"]["chargers"] = [socket for socket in chargers if socket["gate"] == "G3"]
    plan = generate()
    flights, summary = plan["flights"], plan["summary"]
    counts = summary["optimization"]["reservations"]
    assert len(flights) >= 2 and flights[0]["charge_window_s"] == 0
    assert counts["carrier"] == 2 * len(flights)
    assert counts["charger"] == len(flights) - 1
    assert flights[0]["arrival_stand_id"] == "G3"
    assert flights[-1]["turnaround_complete_s"] <= summary["end_seconds"]
    pack = energy_profile(2)
    for prev, leg in zip(flights, flights[1:]):
        assert prev["arrival_stand_id"] == leg["departure_stand_id"]
        assert prev["turnaround_complete_s"] <= leg["off_block_s"]
        idle = leg["off_block_s"] - prev["in_block_s"]
        assert 0 < leg["charge_window_s"] <= idle - pack["connect_delay_s"] - summary["turnaround_recovery_seconds"]
        soc, _ = charge_step(pack, prev["estimated_arrival_soc_pct"], leg["charge_window_s"])
        assert leg["estimated_departure_soc_pct"] == pytest.approx(soc, abs=.002)
        assert pack["low_pct"] <= leg["estimated_arrival_soc_pct"] < leg["estimated_departure_soc_pct"]

    ports[1]["layout"]["chargers"] = []
    stranded = generate()
    assert len(stranded["flights"]) == 1
    assert not stranded["summary"]["optimization"]["reservations"].get("charger")
    assert any("출발 주기장에 충전기 없음" in row["reasons"] for row in stranded["demand"])


def capacity_request(percent, **changes):
    demand = dict(mode="capacity", capacity_pct=percent, distribution=request()["demand"]["distribution"])
    return request(demand=demand, review_only=True, **changes)


@pytest.mark.parametrize("percent", [None, False, 0, 101, 3.5, "80"])
def test_capacity_percent_is_a_whole_percentage(percent):
    with pytest.raises(plan_generation.GenerationError) as error:
        plan_generation.validate_request(capacity_request(percent))
    assert error.value.field == "demand.capacity_pct"


def test_window_demand_is_not_clipped_twice_and_preserves_network_losses():
    raw = request(review_only=True)
    raw["demand"].update(mode="window", window_trips=413)
    result = plan_generation.generate(plan_generation.validate_request(raw), vertiports=vertiports, network=network)
    s = result["summary"]
    assert s["operating_window_demand_passengers"] == 413
    assert s["out_of_window_demand_passengers"] == 0
    assert s["network_lost_demand_passengers"] + s["carried_passengers"] + s["unserved_passengers"] == 413
    assert sum(row["passengers"] for row in result["review"]["demand"]) == 413


def test_grouped_demand_preserves_direction_totals_and_every_hours_count_across_midnight():
    from collections import Counter
    from random import Random

    rng = Random(168)
    for size in (2, 4, 6, 8):
        rows = [dict(hour=hour % 24, service_hour=hour, passengers=rng.randint(1, 45),
                     **{"from": a, "to": b})
                for hour in range(21, 30) for a in "ABCDE" for b in "ABCDE" if a != b and rng.random() < .8]
        def totals(items):
            legs, hours = Counter(), Counter()
            for r in items:
                legs[r["from"], r["to"]] += r["passengers"]
                hours[r["service_hour"]] += r["passengers"]
            return legs, hours
        grouped = demand_profile.cabin_groups(rows, size)
        assert grouped == demand_profile.cabin_groups(rows[::-1], size)
        assert totals(grouped) == totals(rows)
        assert all(r["passengers"] > 0 and r["service_hour"] % 24 == r["hour"] for r in grouped)


def test_comparing_demand_distributions_keeps_the_better_timetable_and_accounts_for_every_request():
    raw = request(review_only=True)
    raw["demand"].update(mode="window", window_trips=170, od_timing="compare")
    built = plan_generation.generate(plan_generation.validate_request(raw), vertiports=vertiports, network=network)
    summary = built["summary"]
    assert summary["carried_passengers"] == max(row["passengers"] for row in summary["distribution_trials"])
    assert summary["distribution_trials"][0]["method"] == "proportional"
    assert sum(r["passengers"] for r in built["review"]["demand"]) == 170
    assert summary["carried_passengers"] + summary["unserved_passengers"] + summary["network_lost_demand_passengers"] == 170


def test_flight_objective_uses_one_capacity_reference_for_preview_and_csv():
    raw = capacity_request(80)
    raw['demand']['objective'] = 'max_flights'
    cache = {}
    def calculate(body, preview):
        return plan_generation.generate(plan_generation.validate_request(body), vertiports=vertiports,
                                        network=network, capacity_cache=cache, preview=preview)['summary']
    forecast = calculate(raw, True)['capacity']
    assert forecast['reference_flights'] == 1
    assert calculate(raw, False)['carried_passengers'] == forecast['target_passengers']
    previous = cache['values']
    raw['demand'].update(capacity_pct=100)
    result = calculate(raw, False)
    assert cache['values'] is previous
    assert result['ready_flights'] == forecast['reference_flights']
    assert result['carried_passengers'] == forecast['reference_passengers']
    raw['demand']['objective'] = 'passengers'
    calculate(raw, True)
    assert cache['values'] is not previous


def test_capacity_uses_real_routes_and_the_same_fleet_for_preview_and_schedule():
    def build(percent, source=network):
        body = plan_generation.validate_request(capacity_request(percent))
        return plan_generation.generate(body, vertiports=vertiports, network=source)

    high, low = build(100), build(50)
    reference = high["summary"]["capacity"]
    # A single directed path and only one free arrival stand. No second
    # departure can be made even though there are six aircraft and three hours.
    assert reference["reference_flights"] == 1
    assert reference["reference_passengers"] in (4, 6)
    assert reference["reference_passengers"] == high["summary"]["carried_passengers"]
    assert low["summary"]["capacity"]["reference_passengers"] == reference["reference_passengers"]
    assert low["summary"]["carried_passengers"] == reference["reference_passengers"] // 2
    assert low["summary"]["capacity"]["target_passengers"] == low["summary"]["carried_passengers"]
    assert low["csv"] == build(50)["csv"]
    assert sum(r["passenger_count"] for r in low["review"]["flights"]) == low["summary"]["carried_passengers"]
    empty = build(80, lambda: build_network([], [], VERTIPORTS))
    assert empty["summary"]["capacity"]["reference_passengers"] == empty["summary"]["flights"] == 0


def test_the_request_the_panel_builds_is_accepted_as_it_is_written():
    asked = plan_generation.validate_request(request())
    assert asked["daily_trips"] == 400
    assert asked["start_minutes"] == 7 * 60 and asked["end_minutes"] == 10 * 60
    assert asked["seed"] == 42
    assert len(asked["weights"]) == 3 and len(asked["pairs"]) == 3
    assert asked["planning"]["calibration_id"] == "seoul_uam_native_20261229"


def test_review_defaults_to_spread_but_explicit_and_legacy_hour_start_remain_available():
    assert plan_generation.validate_request(request())["demand_release"] == "hour_start"
    assert plan_generation.validate_request(request(review_only=True))["demand_release"] == "spread"
    assert plan_generation.validate_request(request(review_only=True, demand_release="hour_start"))["demand_release"] == "hour_start"
    with pytest.raises(plan_generation.GenerationError) as raised:
        plan_generation.validate_request(request(demand_release="typo"))
    assert raised.value.field == "demand_release"


def test_review_accounts_for_every_passenger_and_describes_actual_paths_and_blocked_directions():
    body = plan_generation.validate_request(request(review_only=True))
    review = plan_generation.generate(body, vertiports=vertiports, network=network)["review"]
    summary = review["summary"]
    assert sum(row["passengers"] for row in review["demand"]) == summary["operating_window_demand_passengers"]
    assert sum(row["carried_passengers"] for row in review["demand"]) == summary["carried_passengers"]
    assert sum(row["unserved_passengers"] for row in review["demand"]) == (
        summary["unserved_passengers"] + summary["network_lost_demand_passengers"])
    assert all(row["carried_passengers"] + row["unserved_passengers"] == row["passengers"] for row in review["demand"])
    assert all(row["reasons"] for row in review["demand"] if row["unserved_passengers"])
    assert all(flight["route_distance_m"] > 0 and "WP1" in flight["route_path"] for flight in review["flights"])
    assert ("VP2", "VP1") in {(row["from"], row["to"]) for row in review["blocked_routes"] if row["reason"]}
    empty = plan_generation.generate(body, vertiports=vertiports, network=lambda: build_network([], [], VERTIPORTS))["review"]
    assert not empty["flights"] and len(empty["blocked_routes"]) == 6
    assert sum(row["network_lost_passengers"] for row in empty["demand"]) == summary["operating_window_demand_passengers"]


def test_planning_parameters_are_validated_and_used_for_phase_floors():
    asked = plan_generation.validate_request(request(planning={
        "fato_headway_s": 75,
        "phase_floor_s": {"gate_out": 205},
    }))
    assert asked["planning"]["fato_headway_s"] == 75
    assert asked["planning"]["phase_floor_s"]["gate_out"] == 205
    timed = schedule_planning.apply_phase_floors(
        {"gate_out_s": 10, "takeoff_s": 20, "climb_s": 50, "cruise_s": 100, "descent_s": 50, "landing_s": 30,
         "gate_in_s": 170, "turnaround_s": 400}, asked["planning"])
    assert timed["gate_out_s"] == 205


def test_invalid_planning_parameters_name_the_planning_field():
    with pytest.raises(plan_generation.GenerationError) as raised:
        plan_generation.validate_request(request(planning={"fato_headway_s": -1}))
    assert raised.value.field == "planning"


@pytest.mark.parametrize("changes, field", [
    ({"vertiports": ["VP1"]}, "vertiports"),
    ({"pairs": []}, "pairs"),
    ({"demand": {"daily_trips": 0, "distribution": {"vertiports": [{"vertiport": "VP1"}]}}},
     "demand.daily_trips"),
    ({"operating": {"start": "0700", "end": "10:00"}}, "operating.start"),
    ({"operating": {"start": "07:00", "end": "07:00"}}, "operating.end"),
    ({"seed": {"mode": "fixed", "value": 0}}, "seed.value"),
    ({"fleet": []}, "fleet"),
])
def test_a_request_that_cannot_be_built_names_the_field_that_stopped_it(changes, field):
    with pytest.raises(plan_generation.GenerationError) as raised:
        plan_generation.validate_request(request(**changes))
    assert raised.value.field == field
    assert str(raised.value)


def test_a_drawn_seed_is_reported_so_the_run_can_be_repeated():
    asked = plan_generation.validate_request(request(seed={"mode": "random", "value": None}))
    assert isinstance(asked["seed"], int) and asked["seed"] >= 1


def test_the_decks_hold_the_aircraft_they_have_stands_for():
    stands = {"VP1": ["G1", "G2"], "VP2": ["G1"]}
    rows = plan_generation._fleet_rows(
        {"fleet": [{"vertiport": "VP1", "aircraft_by_class": {"seat2": 1, "seat4": 1, "seat6": 1}},
                   {"vertiport": "VP2", "aircraft_by_class": {"seat4": 2}}]}, stands)
    assert [row["vertiport"] for row in rows] == ["VP1", "VP1", "VP2"], "a third aircraft has no stand"
    assert [row["seats"] for row in rows] == [2, 4, 4], "the smallest cabins take the first stands"
    assert [row["stand"] for row in rows] == ["G1", "G2", "G1"]
    assert len({row["aircraft_id"] for row in rows}) == 3
    # An eight-seat count from a page older than 2026-12-14 names no cabin and places nothing.
    assert plan_generation._fleet_rows({"fleet": [{"vertiport": "VP1", "aircraft_by_class": {"seat8": 2}}]},
                                       stands) == []


# ---------------------------------------------------------------- the run

def test_a_day_is_built_and_reads_back_as_the_day_the_twin_will_fly():
    seen = []
    built = plan_generation.generate(plan_generation.validate_request(request()),
                                     vertiports=vertiports, network=network,
                                     on_progress=lambda percent, phase, message: seen.append((percent, phase)))
    summary = built["summary"]
    assert summary["flights"] > 0, "three decks, six aircraft and 400 trips is a day"
    expected = demand_profile.window_demand(400, 7 * 60, 10 * 60)
    assert summary["full_day_demand_passengers"] == 400
    assert summary["operating_window_demand_passengers"] == expected
    assert summary["demand_passengers"] == summary["network_schedulable_demand_passengers"]
    assert summary["demand_passengers"] < expected, "unreachable OD demand is not fully manufactured elsewhere"
    assert (summary["direct_connected_demand_passengers"]
            + summary["redistributed_demand_passengers"]
            + summary["network_lost_demand_passengers"] == expected)
    assert summary["disconnected_od_demand_passengers"] == (
        summary["redistributed_demand_passengers"] + summary["network_lost_demand_passengers"])
    assert summary["od_redistribution_rate"] == pytest.approx(.85)
    assert summary["out_of_window_demand_passengers"] == 400 - expected
    assert summary["carried_passengers"] + summary["unserved_passengers"] <= expected + summary["flights"]
    assert summary["routed_pairs"] + summary["blocked_pairs"] == 6, "both directions of three pairs"
    assert summary["direct_pairs"] == 0, "missing routes must not become invented corridors"
    assert summary["blocked_pairs"] == 5, "this fixture has only one departure/arrival pair"
    assert summary["planning_parameters"]["calibration_id"] == "seoul_uam_native_20261229"
    assert summary["turnaround_recovery_seconds"] == 120
    assert "capacity_delayed_flights" in summary and "rotation_flights_mean" in summary
    read = flight_schedule.read_schedule(built["csv"].encode("utf-8"), vertiports=VERTIPORTS,
                                         name="생성된 비행계획")
    assert len(read["flights"]) == summary["flights"]
    assert {flight["origin"] for flight in read["flights"]} <= {"VP1", "VP2", "VP3"}
    assert all(flight["seats"] in (4, 6) for flight in read["flights"])
    assert all(flight["off_block_s"] >= 7 * 3600 for flight in read["flights"])
    assert all(flight["route_path"] == ["fato:VP1:F1", "WP1", "WP2", "fato:VP2:F2"]
               for flight in read["flights"]), "the generated CSV carries every planned waypoint"


def test_no_connected_pairs_fails_before_dispatch_or_applying_a_day():
    empty = build_network(NODES, [], VERTIPORTS)
    with pytest.raises(plan_generation.GenerationError, match="직항으로 대체하지 않습니다") as raised:
        plan_generation.generate(plan_generation.validate_request(request()),
                                 vertiports=vertiports, network=lambda: empty)
    assert raised.value.field == "pairs"


def test_reverse_cruise_is_scheduled_and_keeps_its_traversal_in_the_csv():
    from engine.simulation.scenario_engine import ScenarioEngine
    reverse_links = [*LINKS,
        {"id": "L4", "from": "fato:VP2:F1", "to": "WP2", "segment": "C"},
        {"id": "L5", "from": "WP1", "to": "fato:VP1:F2", "segment": "G"}]
    net = build_network(NODES, reverse_links, VERTIPORTS)
    built = plan_generation.generate(plan_generation.validate_request(request()),
                                     vertiports=vertiports, network=lambda: net)
    read = flight_schedule.read_schedule(built["csv"], vertiports=VERTIPORTS)
    reverse = [f for f in read["flights"] if f["origin"] == "VP2"]
    assert reverse
    expected = ["fato:VP2:F1", "WP2", "WP1", "fato:VP1:F2"]
    assert all(f["route_path"] == expected for f in reverse)
    engine = ScenarioEngine(read, vertiports=VERTIPORTS, network=net)
    route = engine.route(reverse[0])
    carried = []
    for phase in route.phases:
        for waypoint in phase.detail.get("supplied_waypoints", ()):
            if not carried or carried[-1] != waypoint:
                carried.append(waypoint)
    assert carried == expected
    assert not route.direct


def test_the_run_says_how_far_along_it_is_and_ends_at_a_hundred():
    seen = []
    plan_generation.generate(plan_generation.validate_request(request()),
                             vertiports=vertiports, network=network,
                             on_progress=lambda percent, phase, message: seen.append((percent, phase, message)))
    percents = [percent for percent, _, _ in seen]
    assert percents == sorted(percents), "a bar that goes backwards is worse than no bar"
    assert percents[-1] == 100
    assert [phase for _, phase, _ in seen][:1] == ["demand"]
    assert {phase for _, phase, _ in seen} == {"demand", "routes", "dispatch", "file"}
    assert all(message.strip() for _, _, message in seen), "every step says what it is doing"
    assert any("항로" in message for _, _, message in seen)
    assert any("/" in message for _, phase, message in seen if phase == "dispatch")


def test_the_same_seed_builds_the_same_day():
    first = plan_generation.generate(plan_generation.validate_request(request()),
                                     vertiports=vertiports, network=network)
    again = plan_generation.generate(plan_generation.validate_request(request()),
                                     vertiports=vertiports, network=network)
    assert first["csv"] == again["csv"]


def test_initially_low_tail_can_charge_before_first_sortie_only_on_a_powered_stand():
    from copy import deepcopy
    from models.uam_energy import charge_step, energy_profile

    asked = plan_generation.validate_request(request(review_only=True))
    ports = deepcopy(VERTIPORTS)
    fleet = [dict(aircraft_id="A", vertiport="VP1", stand="G1", seats=4, soc_pct=5.)]

    def build():
        return plan_generation.generate(asked, vertiports=lambda: ports, network=network, fleet_override=fleet)

    built = build()
    leg, = built["review"]["flights"]
    p = energy_profile(4)
    assert leg["charge_window_s"] == (leg["off_block_s"] - asked["start_minutes"] * 60
        - p["connect_delay_s"] - asked["planning"]["turnaround_recovery_s"])
    charged = charge_step(p, 5., leg["charge_window_s"])[0]
    flight, = flight_schedule.read_schedule(built["csv"], vertiports=ports)["flights"]
    assert flight["required_departure_soc_pct"] == leg["required_departure_soc_pct"]
    assert 5. < flight["required_departure_soc_pct"] <= charged <= 95.
    assert leg["estimated_departure_soc_pct"] == pytest.approx(charged, abs=.001)
    ports[0]["layout"]["chargers"] = []
    assert not build()["review"]["flights"]


def test_survey_prices_vertical_clearance_and_rejects_obstructed_pads_before_dispatch():
    from solutions.aam.integrated_operations.mission.turnaround_planning import PlanningSurvey

    class Roof:
        def __init__(self, pad, lane):
            self.pad, self.lane = pad, lane

        def top_agl(self, lat, lon, radius):
            return self.pad if radius <= 15 else self.lane

    def timings(pad, lane):
        survey = PlanningSurvey(VERTIPORTS, lambda lon, lat: 0., Roof(pad, lane), {})
        return plan_generation.build_timings(request()["pairs"], VERTIPORTS, NETWORK, None, survey=survey)

    pair = "VP1", "VP2"
    clear, _, _ = timings(0, 0)
    raised, _, _ = timings(0, 200)
    assert raised[pair]["takeoff_s"] >= 125 > clear[pair]["takeoff_s"]
    assert raised[pair]["landing_s"] > clear[pair]["landing_s"]
    paths, _, blocked = timings(120, 0)
    assert pair not in paths and "FATO 수직 경로" in blocked[pair]


def test_next_day_dispatch_uses_actual_fleet_identity_location_and_energy():
    asked = plan_generation.validate_request(request())
    stands = {item["id"]: [gate["id"] for gate in item["layout"]["gates"]]
              for item in VERTIPORTS}
    fleet = plan_generation._fleet_rows(asked, stands)
    # Swap equal-size aircraft between real stands; one has too little energy.
    first = next(item for item in fleet if item["aircraft_id"] == "UAM0001")
    third = next(item for item in fleet if item["aircraft_id"] == "UAM0003")
    first["vertiport"], first["stand"] = "VP2", "G1"
    third["vertiport"], third["stand"] = "VP1", "G1"
    third["soc_pct"] = 0.0
    built = plan_generation.generate(asked, vertiports=vertiports, network=network,
                                     fleet_override=fleet)
    flown = flight_schedule.read_schedule(built["csv"], vertiports=VERTIPORTS)
    assert all(flight["aircraft_id"] != "UAM0003" for flight in flown["flights"])
    assert all(flight["aircraft_id"] != "UAM0001" or flight["origin"] == "VP2"
               for flight in flown["flights"])
    assert any(flight["aircraft_id"] == "UAM0002" for flight in flown["flights"])


def test_generated_day_replans_a_second_day_with_the_real_dispatcher():
    from solutions.aam.integrated_operations.mission.scenario_session import ScenarioSession

    reverse_links = [*LINKS,
        {"id": "L4", "from": "fato:VP2:F1", "to": "WP2", "segment": "C"},
        {"id": "L5", "from": "WP1", "to": "fato:VP1:F2", "segment": "G"}]
    both = build_network(NODES, reverse_links, VERTIPORTS)
    asked = plan_generation.validate_request(request())
    first = plan_generation.generate(asked, vertiports=vertiports, network=lambda: both)
    wall = [1000.0]
    session = ScenarioSession(vertiports=vertiports, network=lambda: both, now=lambda: wall[0])
    session.load(first["csv"], daily_request=asked)
    original = {}
    for aircraft in session.engine.aircraft.values():
        if aircraft.flights:
            last = session.engine.flights[aircraft.flights[-1]]
            aircraft.vertiport, aircraft.stand = last["destination"], last["arrival_stand"]
        aircraft.next_flight = len(aircraft.flights)
        aircraft.battery_pct = 90
        original[aircraft.aircraft_id] = (aircraft.vertiport, aircraft.stand, aircraft.battery_pct)
    session.engine.closes_s = session.engine.time_s + .2
    session.play()
    wall[0] += 1
    session.tick()
    deadline = time.monotonic() + 5
    while session.status()["next_day_planning"] and time.monotonic() < deadline:
        time.sleep(.01)
    status = session.status()
    assert status["state"] == "playing" and status["next_day_error"] == ""
    assert status["date"] == "2026-09-12"
    assert set(session.engine.aircraft) == set(original)
    assert {identifier: (aircraft.vertiport, aircraft.stand, aircraft.battery_pct)
            for identifier, aircraft in session.engine.aircraft.items()} == original
    assert session.schedule["flights"]
    session.stop()


def test_a_deck_the_twin_does_not_have_is_refused_by_name():
    asked = plan_generation.validate_request(request(vertiports=["VP8", "VP9"],
                                                     pairs=[{"from": "VP8", "to": "VP9"}]))
    with pytest.raises(plan_generation.GenerationError) as raised:
        plan_generation.generate(asked, vertiports=vertiports, network=network)
    assert raised.value.field == "vertiports"


# ---------------------------------------------------------------- the job

def test_initialization_reports_actual_aircraft_instead_of_a_stationary_bar():
    seen = []
    def apply(text, summary, *, on_progress):
        for done in (1, 4, 8):
            on_progress("initialize", done, 8)
            seen.append(generator.status())
        return {"ready": True}
    generator = plan_generation.PlanGenerator(vertiports=vertiports, network=network, apply=apply)
    generator.start(request())
    assert finished(generator)["state"] == "done"
    assert [row["count"] for row in seen] == [{"done": i, "total": 8} for i in (1, 4, 8)]
    assert 70 < seen[0]["percent"] < seen[1]["percent"] < seen[2]["percent"] < 100


def test_apply_preparation_never_reports_completion_and_measures_current_stage():
    entered, release = threading.Event(), threading.Event()
    now = [10.0]
    def apply(text, summary, *, on_progress):
        on_progress('forecast', 3, 10)
        entered.set()
        release.wait(5)
        return {'ready': True}
    generator = plan_generation.PlanGenerator(vertiports=vertiports, network=network,
        apply=apply, clock=lambda:now[0])
    generator.start(request())
    try:
        assert entered.wait(5)
        now[0] = 17.0
        state = generator.status()
        assert state['state']=='running' and state['percent'] < 100
        assert state['phase']=='forecast' and '3/10' in state['message']
        assert state['phase_elapsed_s']==7
    finally:release.set()
    state=finished(generator)
    assert state['percent']==100 and state['applied']['ready']
    assert state['phase_seconds']['forecast']==7
    now[0]=40
    assert generator.status()['elapsed_s']==state['elapsed_s']

def finished(generator, timeout=60.0):
    limit = time.monotonic() + timeout
    while time.monotonic() < limit:
        state = generator.status()
        if state["state"] in ("done", "error"):
            return state
        time.sleep(0.02)
    raise AssertionError(f"the run never finished: {generator.status()}")


def test_capacity_only_job_reuses_trials_without_publishing_or_overwriting_a_review(monkeypatch):
    runs = []  # every complete run of a day, by the name it is announced with
    original = plan_generation.generate
    def called(*args, on_progress=None, **kwargs):
        def heard(percent, phase, message):
            name = message.split(", ")[0]
            if phase == "dispatch" and ", " in message and name not in runs:
                runs.append(name)
            on_progress(percent, phase, message)
        return original(*args, on_progress=heard, **kwargs)
    monkeypatch.setattr(plan_generation, "generate", called)
    gen = plan_generation.PlanGenerator(vertiports=vertiports, network=network,
        apply=lambda *args: pytest.fail("a capacity probe must not publish"))
    gen.start(request(review_only=True))
    old = finished(gen)["review_id"]
    file = gen.csv()
    gen.start(capacity_request(80, capacity_only=True))
    estimate = finished(gen)
    assert estimate["operation"] == "capacity" and not estimate["review_id"]
    assert estimate["summary"]["capacity"]["reference_passengers"] > 0
    assert gen.csv() == file == gen.csv(old)
    assert gen.review(old) is not None
    runs.clear()
    gen.start(capacity_request(60))
    selected = finished(gen)
    assert selected["summary"]["capacity"]["percent"] == 60
    assert runs == ["목표 인원 배정"]
    runs.clear()
    gen.start(capacity_request(60, seed={"mode":"fixed", "value":43}, capacity_only=True))
    assert finished(gen)["state"] == "done"
    assert runs == ["수송력 시험 1차", "수송력 시험 2차"]
    with pytest.raises(plan_generation.GenerationError):
        gen.start(request(capacity_only=True))


def test_the_job_runs_on_its_own_and_hands_the_finished_day_over():
    applied = []
    def apply(text, summary, *, request):
        applied.append((text, summary, request))
        return {"flights": summary["flights"]}
    generator = plan_generation.PlanGenerator(
        vertiports=vertiports, network=network,
        apply=apply)
    started = generator.start(request())
    assert started["state"] in ("running", "done"), "a small connected network may finish before start returns"
    state = finished(generator)
    assert state["state"] == "done", state.get("error")
    assert state["percent"] == 100
    assert state["applied"]["flights"] == state["summary"]["flights"]
    assert len(applied) == 1 and applied[0][0].startswith("scenario_id,")
    assert applied[0][2]["seed"] == 42
    assert generator.csv() == applied[0][0]


def test_a_second_run_while_one_is_going_is_refused_rather_than_racing_it():
    gate = threading.Event()
    generator = plan_generation.PlanGenerator(
        vertiports=vertiports, network=network, apply=lambda text, summary: gate.wait(5) or None)
    generator.start(request())
    for _ in range(200):
        if generator.running:
            break
        time.sleep(0.01)
    with pytest.raises(plan_generation.GenerationError) as raised:
        generator.start(request())
    assert raised.value.field == "state"
    gate.set()
    finished(generator)


def test_a_run_that_fails_says_so_rather_than_staying_at_ninety_nine():
    def explode(_text, _summary):
        raise RuntimeError("계획을 실을 수 없습니다")
    generator = plan_generation.PlanGenerator(vertiports=vertiports, network=network, apply=explode)
    generator.start(request())
    state = finished(generator)
    assert state["state"] == "error"
    assert "계획을 실을 수 없습니다" in state["error"]
    assert state["summary"], "what was built is still reported, so the failure can be read"


def test_zero_flights_reports_the_capacity_reason_without_applying_an_empty_day():
    applied = []
    generator = plan_generation.PlanGenerator(vertiports=vertiports, network=network,
        apply=lambda *args: applied.append(args))
    body = request()
    # Only VP1 -> VP2 is connected. Fill VP2 and give it no return corridor.
    for row in body["fleet"]:
        row["aircraft_by_class"] = {"seat4": 3}
    generator.start(body)
    state = finished(generator)
    assert state["state"] == "error"
    assert state["summary"]["flights"] == 0
    assert state["field"] == "fleet"
    assert "주기장" in state["error"]
    assert "읽을 수 있는 비행" not in state["error"]
    assert applied == []
    assert state["applied"] is None
    assert all(stage["state"] == "pending" for stage in state["stages"]
               if stage["id"] in ("initialize", "forecast", "publish"))


def test_zero_capacity_does_not_mask_full_initial_stands_as_zero_demand():
    generator = plan_generation.PlanGenerator(vertiports=vertiports, network=network,
        apply=lambda *args: pytest.fail("an empty plan must not be published"))
    body = capacity_request(80)
    for row in body["fleet"]:
        row["aircraft_by_class"] = {"seat4": 3}
    generator.start(body)
    review = finished(generator)
    assert review["state"] == "done"
    assert review["summary"]["capacity"]["reference_passengers"] == 0
    assert "도착용 1곳 확보" in generator.review(review["review_id"])["summary"]["empty_reason"]
    generator.start(dict(body, review_only=False))
    state = finished(generator)
    assert state["state"] == "error"
    assert state["summary"]["arrival_gate_rejections"] > 0
    assert state["field"] == "fleet"
    assert "도착용 1곳 확보" in state["error"]
    assert "수요가 없습니다" not in state["error"]


# ---------------------------------------------------------------- the wire

def client():
    from fastapi import FastAPI
    from fastapi.testclient import TestClient
    from communication.web.domains.uam.plan_generation_routes import create_plan_generation_router
    generator = plan_generation.PlanGenerator(vertiports=vertiports, network=network)
    app = FastAPI()
    app.include_router(create_plan_generation_router(generator))
    return TestClient(app), generator


def test_the_wire_starts_a_run_reports_it_and_hands_the_file_over():
    http, generator = client()
    initial = http.get("/api/simulation/plans/multi/status").json()
    assert initial["state"] == "idle" and initial["review_supported"] is True
    assert http.get("/api/simulation/plans/multi/file").status_code == 404
    started = http.post("/api/simulation/plans/multi", json=request())
    assert started.status_code == 202
    assert started.json()["state"] in ("running", "done")
    state = finished(generator)
    assert state["state"] == "done", state.get("error")
    reported = http.get("/api/simulation/plans/multi/status").json()
    assert reported["percent"] == 100 and reported["summary"]["flights"] == state["summary"]["flights"]
    assert http.get("/api/simulation/plans/multi/status").headers["cache-control"] == "no-store"
    file = http.get("/api/simulation/plans/multi/file")
    assert file.status_code == 200
    assert file.text.startswith("scenario_id,")
    assert "attachment" in file.headers["content-disposition"]


def test_the_wire_refuses_a_bad_request_by_field_and_a_second_run_as_busy():
    http, generator = client()
    answer = http.post("/api/simulation/plans/multi", json=request(pairs=[]))
    assert answer.status_code == 422
    assert answer.json()["field"] == "pairs"
    http.post("/api/simulation/plans/multi", json=request())
    busy = http.post("/api/simulation/plans/multi", json=request())
    assert busy.status_code in (202, 409)
    if busy.status_code == 409:
        assert busy.json()["error"] == "busy"
    finished(generator)


def test_apply_uses_the_reviewed_csv_after_another_draft_and_only_applies_once():
    from fastapi import FastAPI
    from fastapi.testclient import TestClient
    from communication.web.domains.uam.plan_generation_routes import create_plan_generation_router

    entered, release = threading.Event(), threading.Event()
    applied = []
    def apply(text, summary, *, request):
        applied.append((text, request["seed"]))
        entered.set()
        assert release.wait(5)
        return {"scenario_id": "reviewed-day"}

    generator = plan_generation.PlanGenerator(vertiports=vertiports, network=network, apply=apply)
    app = FastAPI()
    app.include_router(create_plan_generation_router(generator))
    http = TestClient(app)
    base = "/api/simulation/plans/multi"

    def draft(seed):
        start = http.post(base, json=request(review_only=True, seed={"mode":"fixed", "value":seed})).json()
        state = finished(generator)
        assert state["state"] == "done", state
        assert http.get(base + "/status", params={"job_id":start["job_id"]}).json()["review_id"] == state["review_id"]
        assert {row["id"] for row in state["stages"]} == {"demand","routes","dispatch","file"}
        return state["review_id"]

    first = draft(11)
    second = draft(22)
    assert first != second and applied == []
    first_url = base + "/review/" + first
    assert http.get(first_url).json()["summary"]["seed"] == 11
    assert http.get(base + "/status", params={"job_id":first}).json()["review_id"] == first
    assert http.get(base + "/review/" + second).json()["summary"]["seed"] == 22
    first_file = http.get(first_url + "/file").text
    started = http.post(first_url + "/apply")
    try:
        assert started.status_code == 202 and entered.wait(5)
        assert started.json()["job_id"] == http.post(first_url + "/apply").json()["job_id"]
        assert http.post(base + "/review/" + second + "/apply").status_code == 409
    finally:
        release.set()
    done = finished(generator)
    assert done["applied"] == {"scenario_id":"reviewed-day"}
    assert http.post(first_url + "/apply").json()["job_id"] == done["job_id"]
    assert applied == [(first_file, 11)]
    assert http.post(base + "/review/expired/apply").status_code == 404
    assert http.get(base + "/status?job_id=expired").status_code == 404


def test_review_rejects_changed_infrastructure_and_keeps_zero_flight_evidence():
    applied = []
    revision = [0]
    generator = plan_generation.PlanGenerator(vertiports=vertiports, network=network,
        apply=lambda *args: applied.append(args), basis=lambda:revision[0])
    generator.start(request(review_only=True))
    first = finished(generator)["review_id"]
    revision[0] += 1
    generator.apply_review(first)
    state = finished(generator)
    assert state["state"] == "error" and state["field"] == "environment"
    assert generator.review(first)["summary"]["flights"] > 0
    full = request(review_only=True)
    for row in full["fleet"]:
        row["aircraft_by_class"] = {"seat4":3}
    generator.start(full)
    state = finished(generator)
    assert state["state"] == "done" and state["summary"]["flights"] == 0
    assert generator.review(state["review_id"])["summary"]["arrival_gate_rejections"] > 0
    with pytest.raises(plan_generation.GenerationError, match="항공편"):
        generator.apply_review(state["review_id"])
    assert applied == []


def test_preparation_type_error_is_not_retried_and_error_timing_freezes():
    now, calls = [1.0], []
    def apply(text, summary, *, on_progress):
        calls.append(text)
        on_progress('forecast', 0, 1)
        now[0] = 4.0
        raise TypeError('preparation failed')
    generator = plan_generation.PlanGenerator(vertiports=vertiports, network=network,
        apply=apply, clock=lambda: now[0])
    generator.start(request())
    state = finished(generator)
    assert state['state'] == 'error' and state['percent'] < 100
    assert len(calls) == 1 and state['phase_seconds']['forecast'] == 3
    now[0] = 20.0
    assert generator.status()['elapsed_s'] == 3
    state['phase_seconds']['forecast'] = 99
    assert generator.status()['phase_seconds']['forecast'] == 3


def test_a_deck_of_shared_pads_wired_one_way_each_still_receives_flights():
    """Two 'both' pads, the network leaving from F1 and arriving at F2: the day
    generator must route into the deck by F2 instead of asking for F1 and
    reporting the deck as not joined - which made such a deck departures-only."""
    definition = validate_definition({"name": "천호", "latitude": 37.540, "longitude": 127.120, "heading_deg": 0,
                                      "gates": 3, "platform_height_m": 20,
                                      "fatos": [{"role": "both"}, {"role": "both"}]})
    shared = {**definition, "id": "VP4", "layout": generate_layout(definition)}
    ports = [*VERTIPORTS, shared]
    links = [*LINKS,
             {"id": "L4", "from": "WP2", "to": "fato:VP4:F2", "segment": "G", "width_m": None, "name": "천호 도착"},
             {"id": "L5", "from": "fato:VP4:F1", "to": "WP2", "segment": "C", "width_m": None, "name": "천호 출발"},
             {"id": "L6", "from": "WP1", "to": "fato:VP1:F2", "segment": "G", "width_m": None, "name": "여의도 도착"}]
    net = build_network(NODES, links, ports)
    timings, notes, blocked = plan_generation.build_timings([{"from": "VP1", "to": "VP4"}], ports, net, None)
    assert not blocked, notes
    assert timings[("VP1", "VP4")]["to_fato"] == "F2"
    assert timings[("VP4", "VP1")]["from_fato"] == "F1"


def test_status_lists_every_stage_with_its_state_time_and_count():
    """The whole process, not one bar: what is done, what runs, how long."""
    from solutions.aam.integrated_operations.mission.plan_generation import PlanGenerator, STAGES
    clock = [100.0]
    generator = PlanGenerator(vertiports=lambda: [], network=lambda: {}, clock=lambda: clock[0])
    generator._state = {"state": "running", "percent": 0, "phase": "demand", "message": "", "summary": None,
                        "error": "", "field": "", "applied": None, "started_at": 100.0}
    generator._phase_started = 100.0
    generator._phase_seconds = {}
    clock[0] = 102.0
    generator._set_progress(10, "routes", "항로를 계산하는 중입니다 · 24/306")
    clock[0] = 105.0
    stages = generator.status()["stages"]
    assert [s["id"] for s in stages] == [name for name, _ in STAGES]
    by_id = {s["id"]: s for s in stages}
    assert by_id["demand"]["state"] == "done" and by_id["demand"]["seconds"] == 2.0
    assert by_id["routes"]["state"] == "running" and by_id["routes"]["seconds"] == 3.0
    assert by_id["routes"]["count"] == {"done": 24, "total": 306}, 'the numbers in the sentence, as numbers'
    assert by_id["dispatch"]["state"] == "pending" and by_id["dispatch"]["seconds"] is None
    assert by_id["publish"]["state"] == "pending"
    assert by_id["initialize"]["label"] == "첫 비행 경로 확인"
    assert by_id["forecast"]["label"] == "도착 시각 예측"
    # A new stage forgets the old count until it says one of its own.
    generator._preparation("initialize", 0, 1)
    assert "count" not in generator.status()
    generator._preparation("initialize", 2, 132)
    assert generator.status()["count"] == {"done": 2, "total": 132}
    generator._set_progress(80, "forecast", "기체 예측 준비를 처리하는 중입니다")
    assert "count" not in {s["id"]: s for s in generator.status()["stages"]}["forecast"]
    generator._set_progress(85, "forecast", "기체 예측 준비를 처리하는 중입니다 · 31/100대")
    assert {s["id"]: s for s in generator.status()["stages"]}["forecast"]["count"] == {"done": 31, "total": 100}
    # Finished: every stage is done, including the ones that took no time.
    generator._state.update(state="done", finished_at=clock[0], phase="done", percent=100)
    assert all(s["state"] == "done" for s in generator.status()["stages"])
    # Failed: the stage it failed in says so, the rest wait.
    generator._state.update(state="error", phase="forecast")
    states = {s["id"]: s["state"] for s in generator.status()["stages"]}
    assert states["forecast"] == "error" and states["publish"] == "pending" and states["routes"] == "done"



class ReadyDay:
    """What a session's `prepare` hands back, as far as the generator sees it."""

    def __init__(self, text):
        self.text, self.closed = text, False

    def close(self):
        self.closed = True


def ready_generator(**hooks):
    built, published, loaded = [], [], []
    def prepare(text, summary, *, on_progress=None, request=None, verify_review=None):
        on_progress("initialize", 0, 1)
        on_progress("forecast", 1, 2)
        day = ReadyDay(text)
        built.append(day)
        return day
    def publish(day, *, verify_review=None):
        if verify_review:
            verify_review()
        published.append(day)
        return {"scenario_id": f"ready-{len(published)}"}
    def apply(text, summary, *, request=None):
        loaded.append(text)
        return {"scenario_id": "loaded"}
    generator = plan_generation.PlanGenerator(vertiports=vertiports, network=network,
        **{"apply": apply, "prepare": prepare, "publish": publish, **hooks})
    return generator, built, published, loaded


def test_a_review_ends_with_the_day_built_and_applying_it_answers_in_the_same_request():
    generator, built, published, loaded = ready_generator()
    generator.start(request(review_only=True))
    state = finished(generator)
    assert state["state"] == "done" and state["prepared"] is True
    assert [stage["id"] for stage in state["stages"]] == ["demand", "routes", "dispatch", "file", "initialize", "forecast"]
    assert all(stage["state"] == "done" for stage in state["stages"])
    review_id = state["review_id"]
    assert generator.review(review_id)["prepared"] is True and len(built) == 1 and not published
    # No job to poll: the answer to the request is the applied day.
    applied = generator.apply_review(review_id)
    assert applied["state"] == "done" and applied["applied"] == {"scenario_id": "ready-1"}
    assert [stage["id"] for stage in applied["stages"]] == ["publish"]
    assert published == built and loaded == [] and not built[0].closed
    assert generator.review(review_id)["prepared"] is False
    assert generator.apply_review(review_id)["job_id"] == applied["job_id"] and len(published) == 1


def test_only_the_newest_review_is_held_ready_and_an_older_one_is_built_when_applied():
    generator, built, published, loaded = ready_generator()
    ids = []
    for seed in (11, 22):
        generator.start(request(review_only=True, seed={"mode": "fixed", "value": seed}))
        ids.append(finished(generator)["review_id"])
    assert [day.closed for day in built] == [True, False]
    assert generator.review(ids[0])["prepared"] is False and generator.review(ids[1])["prepared"] is True
    generator.apply_review(ids[0])
    state = finished(generator)
    assert state["applied"] == {"scenario_id": "loaded"} and len(loaded) == 1 and not published
    assert [stage["id"] for stage in state["stages"]] == ["initialize", "forecast", "publish"]


def test_a_refused_ready_day_is_kept_and_a_stale_one_is_built_again():
    refuse = [True]
    def publish(day, *, verify_review=None):
        if refuse[0]:
            raise PermissionError("공유 시뮬레이션이 운항 중입니다")
        raise plan_generation.PreparationStale("운항 판단 기준이 바뀌었습니다")
    generator, built, _published, loaded = ready_generator(publish=publish)
    generator.start(request(review_only=True))
    review_id = finished(generator)["review_id"]
    state = generator.apply_review(review_id)
    assert state["state"] == "error" and "운항 중" in state["error"]
    assert generator.review(review_id)["prepared"] is True and not built[0].closed and loaded == []
    refuse[0] = False
    generator.apply_review(review_id)
    state = finished(generator)
    assert state["state"] == "done" and state["applied"] == {"scenario_id": "loaded"}
    assert built[0].closed and len(loaded) == 1


def test_a_day_that_cannot_be_built_beside_the_shared_one_leaves_the_review_standing():
    def prepare(text, summary, **_):
        raise PermissionError("공유 시뮬레이션이 운항 중입니다")
    generator, _built, published, loaded = ready_generator(prepare=prepare)
    generator.start(request(review_only=True))
    state = finished(generator)
    assert state["state"] == "done" and state["prepared"] is False
    assert [stage["id"] for stage in state["stages"]] == ["demand", "routes", "dispatch", "file"]
    generator.apply_review(state["review_id"])
    assert finished(generator)["applied"] == {"scenario_id": "loaded"} and not published and len(loaded) == 1


def test_repeating_an_unapplied_review_moves_only_the_matching_ready_day(monkeypatch):
    revision = [1, 3, {"taxi": 1.5}]
    generator, built, published, loaded = ready_generator(basis=lambda: tuple(revision))
    generate, calls = plan_generation.generate, []

    def count(*args, **kwargs):
        calls.append(1)
        return generate(*args, **kwargs)
    monkeypatch.setattr(plan_generation, "generate", count)

    def review(**changes):
        generator.start(request(review_only=True, **changes))
        done = finished(generator)
        assert done["state"] == "done" and done["prepared"]
        return done["review_id"]

    first = review()
    repeat = review()
    assert first != repeat and len(calls) == len(built) == 1
    assert not built[0].closed and not published
    assert generator.review(first)["prepared"] is False
    assert generator.review(repeat)["prepared"] is True
    assert generator.csv(first) == generator.csv(repeat)
    for review_id in (first, repeat):
        assert generator.review(review_id)["flights"]
    assert generator.apply_review(repeat)["state"] == "done"
    assert published == built and not loaded
    # Never lend a live day, or retain a prepared one across changes in basis.
    current = review()
    assert len(built) == 2
    revision[2]["taxi"] = 1.6
    changed = review()
    assert len(built) == 3 and built[1].closed
    assert generator.review(current)["prepared"] is False
    revision[1] += 1
    review()
    assert len(built) == 4 and built[2].closed
    review(seed={"mode": "fixed", "value": 89})
    assert len(built) == 5 and built[3].closed
    assert generator.review(changed)["prepared"] is False
    assert len(calls) == 5


def test_a_repeated_request_without_an_infrastructure_revision_always_runs_again():
    generator, built, published, _loaded = ready_generator()
    for _ in range(2):
        generator.start(request(review_only=True))
        assert finished(generator)["prepared"]
    assert len(built) == 2 and built[0].closed and not built[1].closed
    assert not published


def test_a_changed_basis_cannot_reassign_a_ready_day():
    values = iter([1, 1, 1, 2])
    generator, built, published, _loaded = ready_generator(basis=lambda: next(values))
    generator.start(request(review_only=True))
    first = finished(generator)["review_id"]
    generator.start(request(review_only=True))
    failed = finished(generator)
    assert failed["state"] == "error" and failed["field"] == "environment"
    assert generator.review(first)["prepared"] and not built[0].closed and not published
