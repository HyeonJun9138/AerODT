"""VehicleTwin's flight simulation: the Jamsil site, mission-profile flight tests, their records and controller tuning."""

import csv
import json
import math
from pathlib import Path
import time

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from communication.python.vdt_kfds import available as kfds_available
from models.vdt_configuration import materialize, resolve_setup
from models.vdt_kp2 import PACKAGE, PROFILES, TRANSITION_MODES
from user_application.apps.web_dashboard.domains.uam.vehicle_vdt import vehicle_vdt_router
from solutions.aam.aircraft_analysis.vehicle_twin.controller_tuning import ControllerStore, check_preset, preset_of, tuning_options
from solutions.aam.aircraft_analysis.vehicle_twin.flight_profile import (
    DEFAULT_PLAN, PRESETS, check_plan, conversion_height, leg_lengths, plan_ranges, plan_tuning, profile_scenario)
from solutions.aam.aircraft_analysis.vehicle_twin.flight_record import COLUMNS, FlightRecord, flight_metrics
from solutions.aam.aircraft_analysis.vehicle_twin.flight_tests import expand_cases
from solutions.aam.aircraft_analysis.vehicle_twin.flight_worker import Workshop
from solutions.aam.aircraft_analysis.vehicle_twin.flights import flight_wind, make_flight, twin_catalog
from solutions.aam.aircraft_analysis.vehicle_twin.seoul_site import CEILING_M, FINAL_TURN_ACCEL_MPS2, route_waypoints
from solutions.aam.aircraft_analysis.vehicle_twin.tuning_course import SEGMENTS, course_cost, fly_course
from solutions.aam.aircraft_analysis.vehicle_twin.transition_procedures import procedure_ids, procedure_levels
from solutions.aam.aircraft_analysis.vehicle_twin.wind_field import TurbulentWind, check_wind, wind_inputs

def test_record_tracks_each_nacelle_against_its_own_target_and_each_rotor_inflow():
    columns = {c[0]: c for c in COLUMNS}
    state = {"vdt": dict(tilt_from_vertical_deg=[7., 4.], tilt_target_from_vertical_deg=[9., 5.],
                         tilt_rate_deg_s=[5.5, -3.5],
                         drives=[dict(axial_inflow_mps=v) for v in (-.3, .2, 5., 12.)])}
    for i, side in enumerate(("left", "right")):
        command = columns[f"tilt_{side}_deg"][-2]
        assert command == f"tilt_{side}_cmd_deg"
        assert columns[command][-1](state) == (9., 5.)[i]
        assert columns[f"tilt_{side}_rate_dps"][-1](state) == (5.5, -3.5)[i]
        assert columns[command][-1]({"vdt": {}}) is None
    assert [columns[f"axial_inflow_{i}_mps"][-1](state) for i in range(1, 5)] == [-.3, .2, 5., 12.]
    assert columns["ground_force_1_n"][-1](state) is None
    state["vdt"]["drives"][0].update(ground_force_n=.32, hub_agl_m=.42)
    state["vdt"]["battery"] = dict(discharge_limit_w=2240.)
    assert columns["ground_force_1_n"][-1](state) == .32
    assert columns["hub_agl_1_m"][-1](state) == .42
    assert columns["discharge_limit_w"][-1](state) == 2240.


ROOT = Path(__file__).resolve().parents[2]
API = "/api/v1/uam/vehicle-twin/vdt"


@pytest.fixture(scope="module")
def catalog(tmp_path_factory):
    return twin_catalog(ROOT, tmp_path_factory.mktemp("workspace"))


def test_metric_descriptions_match_saved_measurements_without_the_time_series(catalog):
    definitions = catalog["test"]["record"]["metrics"]
    assert len(definitions) == len({column["id"] for column in definitions}) == 41
    assert all(set(item) == {"id", "name", "name_en", "unit", "group", "decimals"} for item in definitions)
    record = FlightRecord(1600)
    final = {"mission": {"metrics": {"landing_pad_error_m": 0.0, "required_ah": 16.05, "available_ah": 10.}}}
    rows = flight_metrics(record, final)
    assert definitions == [{key: value for key, value in row.items() if key != "value"} for row in rows]
    measured = {item["id"]: item["value"] for item in rows}
    assert measured["pad_error_m"] == 0 and measured["flight_time_s"] is None
    assert measured["energy_kwh"] is None and measured["distance_km"] == 0
    assert (measured["required_ah"], measured["available_ah"]) == (16.05, 10.)
    assert measured["parked_pad_error_m"] is None
    assert next(item["unit"] for item in rows if item["id"] == "energy_kwh") == "kWh"


def test_the_site_starts_on_the_jamsil_deck_among_the_capital_vertiports(catalog):
    site = catalog["site"]
    start = next(item for item in site["vertiports"] if item["role"] == "origin")
    goal = next(item for item in site["vertiports"] if item["role"] == "destination")
    assert (start["name"], goal["name"]) == ("잠실", "용산")
    # The origin is the take-off FATO of the deck OpsSim draws, a few metres from the vertiport's own position.
    assert start["distance_m"] < 60 and site["deck"]["height_m"] == start["platform_height_m"]
    assert start["record"]["layout"]["fatos"] and goal["record"]["layout"]["fatos"]
    assert all("record" not in item for item in site["vertiports"] if item["role"] == "other")
    assert {"여의도", "성수", "강남"} <= {item["name"] for item in site["vertiports"]}
    # No hobby-drone ceiling here: a K-UAM corridor altitude is flown under it.
    assert site["ceiling_m"] == CEILING_M >= 600
    # Along the Han river (2026-12-03): 13.4 km against the 10 km the deck lies away.
    assert 9500 < goal["distance_m"] < 10500 and 13000 < site["route"]["length_m"] < 14000
    assert [scenario["id"] for scenario in catalog["scenarios"]] == ["free"]
    json.dumps(catalog)


def test_the_route_joins_its_legs_by_an_arc_the_cruise_speed_can_fly(catalog):
    site = catalog["site"]
    fixes = ["WP_TANCHEON", "WP_HAN_1", "WP_HAN_2", "WP_HAN_3", "WP_FINAL"]
    for speed, approach in ((20, 20), (59, 46.2), (71, 46.2)):
        points = route_waypoints(site, 300, speed, final_speed_mps=approach)
        assert [point["id"] for point in points] == [i + j for i in fixes for j in ("_IN", "")] + ["VP004"]
        for index in range(1, len(points) - 1, 2):
            arc = points[index]["arc"]
            last = index == len(points) - 2
            assert arc["radius_m"] <= (approach ** 2 / FINAL_TURN_ACCEL_MPS2 if last else speed ** 2 / 2.4) + 1e-6
            # The arc leaves along the next leg: its end, its centre and the next point make a right angle at the end.
            end, ahead = points[index], points[index + 1]
            radial = (end["north_m"] - arc["north_m"], end["east_m"] - arc["east_m"])
            along = (ahead["north_m"] - end["north_m"], ahead["east_m"] - end["east_m"])
            assert abs(radial[0] * along[0] + radial[1] * along[1]) < 1e-3 * arc["radius_m"] * math.hypot(*along)
        # The final turns north off the river onto a straight into the pad, long enough to brake from the approach speed.
        final, pad = points[-2], points[-1]
        assert abs(math.degrees(math.atan2(pad["east_m"] - final["east_m"], pad["north_m"] - final["north_m"])) + 10) < 3
        assert math.hypot(pad["north_m"] - final["north_m"], pad["east_m"] - final["east_m"]) > 1200
        assert sum(leg_lengths(points)) == pytest.approx(site["route"]["length_m"], rel=.04)


def test_plan_inputs_and_procedures_match_the_setup():
    profile = PROFILES["kp2a_v04"]
    plan = check_plan(profile, TRANSITION_MODES)
    assert plan == dict(DEFAULT_PLAN, cruise_speed_mps=59)
    for preset in PRESETS.values():
        check_plan(profile, TRANSITION_MODES, preset["plan"])
    for bad in (dict(cruise_speed_mps=200), dict(height_shape="loop"), dict(method="climb"), dict(extra=1),
                dict(transition_altitude_m=30, height_shape="dip", height_change_m=30)):
        with pytest.raises(ValueError):
            check_plan(profile, TRANSITION_MODES, bad)
    # The height through the conversion, at its start, middle and end.
    heights = lambda shape: [conversion_height(dict(plan, height_shape=shape, height_change_m=10), p) for p in (0, .5, 1)]
    assert heights("hold") == [50, 50, 50] and heights("climb") == [50, 55, 60] and heights("descend") == [50, 45, 40]
    assert heights("bump") == pytest.approx([50, 60, 50]) and heights("dip") == pytest.approx([50, 40, 50])
    # A pace changes the controller's own values and nothing else; the small aircraft keeps its acceleration.
    assert plan_tuning("kp2a_v04", profile, plan) == {}
    fast = plan_tuning("kp2a_v04", profile, dict(plan, pace="fast", cruise_speed_mps=65))
    assert fast["profile"]["cruise_mps"] == 65 and fast["profile"]["acceleration_limit_mps2"] > profile["acceleration_limit_mps2"]
    check_preset("kp2a_v04", fast)
    slow = plan_tuning("kp2c_v21", PROFILES["kp2c_v21"], dict(plan, pace="slow"))
    assert "acceleration_limit_mps2" not in slow.get("profile", {}) and slow["gains"]["tilt_rate_deg_s"] < PROFILES["kp2c_v21"]["tilt_rate_deg_s"]


@pytest.mark.parametrize("pace", ["slow", "fast"])
def test_conversion_pace_keeps_the_selected_hover_and_braking_limits(pace):
    base = PROFILES["kp2a_v04"]
    plan = dict(DEFAULT_PLAN, pace=pace, cruise_speed_mps=base["cruise_mps"])
    selected = dict(acceleration_limit_mps2=1.4)
    limits = plan_tuning("kp2a_v04", base, plan, {"profile": selected})["profile"]
    assert limits["acceleration_limit_mps2"] != 1.4
    assert limits["hover_acceleration_limit_mps2"] == limits["deceleration_limit_mps2"] == 1.4
    selected.update(hover_acceleration_limit_mps2=1.1, deceleration_limit_mps2=1.5)
    limits = plan_tuning("kp2a_v04", base, plan, {"profile": selected})["profile"]
    assert limits["hover_acceleration_limit_mps2"] == 1.1 and limits["deceleration_limit_mps2"] == 1.5


def test_custom_numeric_profiles_survive_expansion_and_reach_the_speed_controller(catalog):
    for model, speed in (("kp2a_v04", 57.25), ("kp2c_v21", 21.25)):
        profile = PROFILES[model]
        limits = plan_ranges(profile)
        assert catalog["test"]["plan"]["numeric_ranges"][model] == limits
        custom = dict(transition_altitude_m=47.5, cruise_altitude_m=187.25, cruise_speed_mps=speed,
                      arrival_altitude_m=34.5, height_shape="climb", height_change_m=12.75, hover_s=4.5)
        plan = check_plan(profile, TRANSITION_MODES, custom)
        cases = expand_cases(model, plan, check_wind(), {"cruise_speed_mps": [speed, speed + .5]}, 1)
        assert [case["plan"]["cruise_speed_mps"] for case in cases] == [speed, speed + .5]
        assert all(cases[0]["plan"][key] == value for key, value in custom.items())
        assert plan_tuning(model, profile, plan)["profile"]["cruise_mps"] == speed
        nominal = check_plan(profile, TRANSITION_MODES)
        assert plan_tuning(model, profile, nominal, {"profile":{"cruise_mps":speed}})["profile"]["cruise_mps"] == nominal["cruise_speed_mps"]
        for raw in ({"cruise_altitude_m":float("nan")}, {"hover_s":float("inf")}, {"hover_s":True},
                    {"transition_altitude_m":"47"}, {"cruise_speed_mps":limits["cruise_speed_mps"][0] - .1},
                    {"departure_procedure":"T2", "cruise_altitude_m":695, "height_change_m":10},
                    {"arrival_procedure":"T3", "cruise_altitude_m":20, "height_change_m":10}):
            with pytest.raises(ValueError):
                check_plan(profile, TRANSITION_MODES, raw)
        with pytest.raises(ValueError):
            expand_cases(model, plan, check_wind(), {"hover_s":[4,4.0]}, 1)


def test_cases_are_every_combination_times_the_repeats_with_a_seed_each():
    plan, wind = check_plan(PROFILES["kp2a_v04"], TRANSITION_MODES), check_wind(dict(kind="turbulence", speed_mps=6, seed=40))
    cases = expand_cases("kp2a_v04", plan, wind, {"height_shape": ["hold", "bump"], "wind.speed_mps": [0, 9]}, 3)
    assert len(cases) == 12 and [case["index"] for case in cases] == list(range(12))
    assert cases[0]["label"] == "고도 유지, 풍속 0 m/s, 1회차" and cases[11]["label"] == "상승 후 복귀, 풍속 9 m/s, 3회차"
    assert [case["wind"]["seed"] for case in cases[:3]] == [40, 41, 42]
    assert cases[9]["plan"]["height_shape"] == "bump" and cases[9]["wind"]["speed_mps"] == 9
    assert expand_cases("kp2a_v04", plan, wind, {}, 1)[0]["label"] == "기준 조건"
    for vary, repeats in (({"height_shape": ["hold"] * 2}, 1), ({"nonsense": [1]}, 1), ({}, 0), ({"cruise_speed_mps": [53, 59, 65, 71], "hover_s": [3, 6, 10, 20], "pace": ["slow", "normal", "fast"]}, 30)):
        with pytest.raises(ValueError):
            expand_cases("kp2a_v04", plan, wind, vary, repeats)


def test_procedures_use_the_selected_aircraft_altitude_and_reverse_independently(catalog):
    options = catalog["test"]["plan"]
    assert options["cruise_altitude_by_model_m"] == {"kp2a_v04": 300, "kp2c_v21": 150}
    for model, h in options["cruise_altitude_by_model_m"].items():
        plan = check_plan(PROFILES[model], TRANSITION_MODES, {"departure_procedure": "T2"})
        assert plan["cruise_altitude_m"] == h and procedure_ids(plan) == ("T2", "T2")
        expected = [(h, h, h), (h, h, h + 30), (h, h, h - 30), (50, h - 30, h), (50, 50, 50)]
        assert [procedure_levels(p, 50, h, 30) for p in PRESETS] == expected
        cases = expand_cases(model, plan, check_wind(), {"departure_procedure": ["T2", "T4"], "arrival_procedure": ["mirror", "T5"]}, 1)
        assert [procedure_ids(case["plan"]) for case in cases] == [("T2", "T2"), ("T2", "T5"), ("T4", "T4"), ("T4", "T5")]
        assert all(case["plan"]["cruise_altitude_m"] == h for case in cases)
    assert procedure_ids({"transition_altitude_m": 100}) == ("custom", "custom")
    for invalid in ({"departure_procedure": "T6"}, {"arrival_procedure": "T0"},
                    {"departure_procedure": "T4", "transition_altitude_m": 150}, {"arrival_procedure": "T5", "arrival_altitude_m": 100, "cruise_altitude_m": 100}):
        with pytest.raises(ValueError):
            check_plan(PROFILES["kp2c_v21"], TRANSITION_MODES, invalid)


def test_climbing_conversion_and_independent_rotor_descent_reach_the_pad(catalog):
    flight, state, record = fly(catalog, "kp2a_v04", dict(departure_procedure="T2", arrival_procedure="T4", height_change_m=30))
    assert record["outcome"] == "passed" and state["grounded"]
    stages = {part["id"]: part for part in record["stages"]}
    def samples(stage, column):
        part = stages[stage]
        return [row[record["columns"].index(column)] for row in record["rows"] if part["start_s"] <= row[0] < part["end_s"]]
    assert samples("depart_hover", "altitude_m")[-1] == pytest.approx(300, abs=1)
    assert samples("conversion", "altitude_m")[-1] == pytest.approx(330, abs=2)
    wing = samples("route_cruise", "altitude_m")
    assert wing[len(wing) // 2] == pytest.approx(300, abs=2)
    assert samples("recover", "altitude_m")[-1] == pytest.approx(270, abs=2)
    rotor = samples("rotor_descent", "altitude_m")
    assert rotor[0] - rotor[-1] > 230 and max(samples("rotor_descent", "tilt_left_deg")) < 1.
    track = samples("rotor_descent", "track_m")
    assert track[-1] - track[0] > 200
    line = flight.scenario["ground_track"]
    assert max(p[2] for p in line) == pytest.approx(330, abs=.1) and line[-1][2] < 1.


def test_reverse_t3_flies_one_fixed_wing_descent_before_the_climbing_reconversion(catalog):
    _, _, record = fly(catalog, "kp2a_v04", dict(departure_procedure="T1", arrival_procedure="T3", height_change_m=30))
    assert record["outcome"] == "passed"
    cruise = next(stage for stage in record["stages"] if stage["id"] == "route_cruise")
    col = record["columns"].index("altitude_m")
    height = [row[col] for row in record["rows"] if cruise["start_s"] <= row[0] < cruise["end_s"]]
    # Recomputing the descent distance at each speed used to command 300 -> 270 -> 300 -> 270 m.
    assert height[0] == pytest.approx(300, abs=1) and height[-1] == pytest.approx(270, abs=1)
    assert sum((before < 285) != (after < 285) for before, after in zip(height, height[1:])) == 1


def test_turbulence_repeats_with_its_seed_and_follows_the_mean_wind():
    base, name, field = wind_inputs(check_wind(dict(speed_mps=8, from_deg=270, kind="turbulence", intensity="moderate", seed=7)))
    assert name == "turbulence" and base == pytest.approx((0, 8, 0), abs=1e-9)
    again = TurbulentWind(base, "moderate", 7)
    other = TurbulentWind(base, "moderate", 8)
    assert field(5) == base, "the aircraft waits on the pad in the mean wind"
    samples = [field(t) for t in range(30, 630)]
    assert samples == [again(t) for t in range(30, 630)] and samples != [other(t) for t in range(30, 630)]
    along = [east - 8 for _, east, _ in samples]
    rms = math.sqrt(sum(v * v for v in along) / len(along))
    assert 1.2 < rms < 3.2 and abs(sum(along) / len(along)) < 1.0, "about a fifth of the mean wind, about the mean"
    assert wind_inputs(check_wind(dict(speed_mps=6, kind="gust")))[1:] == ("gust", None)
    assert flight_wind(dict(speed_mps=3, from_deg=270, profile="veer"))["kind"] == "veer"
    with pytest.raises(ValueError):
        check_wind(dict(speed_mps=40))


def fly(catalog, model_id, plan=None, wind=None, controller=None, *, aero_setup="flight_trim", powertrain="python",
        package=PACKAGE, receipt=None):
    model = next(item for item in catalog["models"] if item["id"] == model_id)
    plan = check_plan(PROFILES[model_id], TRANSITION_MODES, plan)
    flight = make_flight(catalog["site"], model, package, wind=check_wind(wind), plan=plan, controller=controller, receipt=receipt,
                         aero_setup=aero_setup, powertrain=powertrain,
                         kfds_available=powertrain == "kfds" and kfds_available())
    record = FlightRecord(flight.profile["mass_kg"])
    try:
        flight.step(.04)
        flight.action("takeoff")
        for _ in range(30000):
            state = flight.step(.04)
            record.sample(state)
            if state["mission"]["test_phase"] in ("complete", "failed"):
                break
        return flight, state, record.result(state)
    finally:
        flight.close()


def test_a_profile_flight_goes_from_jamsil_to_yongsan_and_keeps_its_record(catalog):
    flight, state, result = fly(catalog, "kp2a_v04", dict(transition_altitude_m=100, cruise_altitude_m=150, height_shape="climb", height_change_m=30))
    assert result["outcome"] == "passed" and result["failure"] is None
    assert [stage["id"] for stage in result["stages"]] == [
        "depart_wait", "climb", "depart_hover", "conversion", "route_cruise", "recover", "pad_approach", "arrival_hover",
        "land", "arrive_wait", "complete"]
    assert state["grounded"] and state["mission"]["metrics"]["parked_pad_error_m"] < 1
    goal = next(item for item in catalog["site"]["vertiports"] if item["role"] == "destination")
    assert math.hypot(state["north_m"] - goal["north_m"], state["east_m"] - goal["east_m"]) < 80, "on the Yongsan deck"
    assert result["columns"] == [column[0] for column in COLUMNS] and all(len(row) == len(COLUMNS) for row in result["rows"])
    figures = {item["id"]: item["value"] for item in result["metrics"]}
    # The conversion climbed its 30 m while following the height asked of it; the cruise was flown above it.
    assert 25 < figures["conversion_height_change_m"] < 35 and figures["conversion_height_error_m"] < 8
    assert 140 < figures["cruise_altitude_max_m"] < 160 and figures["cruise_height_error_m"] < 8
    # The cruise includes the slowing to the approach speed (46 m/s) before the last bend.
    assert 50 < figures["cruise_speed_mps"] < 63 and figures["pad_error_m"] < 1 and 5 < figures["soc_used_pct"] < 60
    assert figures["flight_time_s"] > 250 and 12.5 < figures["distance_km"] < 15


def test_a_kp2a_with_the_kp2c_bank_completes_the_climbing_conversion_and_lands(tmp_path, catalog):
    aircraft = "kp2a_v04"
    setup = resolve_setup(aircraft, dict(version=1, model=aircraft, aero="kp2c_v21"))
    package = materialize(setup, tmp_path / "package")
    west = dict(from_deg=270, speed_mps=6, kind="turbulence", intensity="light", seed=0)
    # Replay the saved 17:38 flight with its original numerical profile.
    plan = dict(transition_altitude_m=100, cruise_altitude_m=150, height_shape="climb", height_change_m=30)
    flight, state, result = fly(catalog, aircraft, plan, west, package=package, receipt=setup[2])
    assert flight.runtime.reference_shift == 0 and flight.runtime.model.mass == pytest.approx(2192.76)
    assert result["outcome"] == "passed" and state["grounded"]
    metrics = {item["id"]: item["value"] for item in result["metrics"]}
    assert metrics["conversion_time_s"] < 150 and metrics["building_clearance_m"] > 25 and metrics["pad_error_m"] < 1


@pytest.mark.skipif(not kfds_available(), reason="optional local KFDS binding")
def test_batch_worker_uses_the_selected_native_engine_and_aerodb(tmp_path):
    aircraft = "kp2a_v04"
    recipe = resolve_setup(aircraft, dict(version=1, model=aircraft, aero="kp2c_v21"))
    package = materialize(recipe, tmp_path / "package")
    job = dict(root=str(ROOT), workspace=str(tmp_path), model=aircraft, package=str(package), receipt=recipe[2],
               wind=check_wind(), powertrain="kfds")
    flight = Workshop().flight(job, None)
    try:
        assert flight.step(.04)["vdt"]["powertrain"] == "kfds"
        assert flight.runtime.reference_shift == 0
    finally:
        flight.close()


def test_kp2c_range_profile_keeps_landing_power_in_a_turbulent_westerly(catalog):
    preset = catalog["test"]["plan"]["model_presets"]["kp2c_v21"][0]["plan"]
    assert preset["cruise_altitude_m"] == 150 and preset["cruise_speed_mps"] == 20
    west = dict(from_deg=270, speed_mps=6, kind="turbulence", intensity="light", seed=1)
    _, state, result = fly(catalog, "kp2c_v21", preset, west)
    assert result["outcome"] == "passed" and state["grounded"]
    metrics = {item["id"]: item["value"] for item in result["metrics"]}
    assert metrics["building_clearance_m"] > 25 and metrics["pad_error_m"] < 1
    assert state["vdt"]["battery"]["soc_pct"] > 20


def test_the_ceiling_of_the_site_lets_a_corridor_altitude_be_flown(catalog):
    _, state, result = fly(catalog, "kp2a_v04", dict(transition_altitude_m=300, cruise_altitude_m=300))
    figures = {item["id"]: item["value"] for item in result["metrics"]}
    assert result["outcome"] == "passed" and 295 < figures["cruise_altitude_max_m"] < 310


@pytest.mark.parametrize(("seed", "engine"), [
    (0, "python"), (17, "python"),
    pytest.param(0, "kfds", marks=pytest.mark.skipif(not kfds_available(), reason="optional local KFDS binding")),
])
def test_kp2c_steadies_on_the_wing_in_turbulence_and_flies_the_route(catalog, seed, engine):
    wind = dict(speed_mps=3, from_deg=270, kind="turbulence", intensity="moderate", seed=seed)
    _, state, record = fly(catalog, "kp2c_v21", wind=wind, aero_setup="source", powertrain=engine)
    columns = record["columns"]
    cruise = next(stage["start_s"] for stage in record["stages"] if stage["id"] == "route_cruise")
    # The first three seconds cover the level-to-climb handover. The following window is on the
    # first straight, before the first commanded bank. All rates come from the rigid body.
    for start, end, bounds, peak in [(0, 3, (12, 17, 12), True), (8, 28, (1.3, 2.0, 1.4), False)]:
        samples = [row for row in record["rows"] if cruise + start <= row[0] <= cruise + end]
        assert len(samples) >= (end - start) * 4
        for name, bound in zip(("p_dps", "q_dps", "r_dps"), bounds):
            rates = [row[columns.index(name)] for row in samples]
            measured = max(map(abs, rates)) if peak else math.sqrt(sum(r*r for r in rates) / len(rates))
            assert measured < bound, (name, measured, seed)
    figures = {item["id"]: item["value"] for item in record["metrics"]}
    assert figures["cruise_speed_error_mps"] < 1 and figures["cruise_height_error_m"] < 3
    assert state["grounded"] and record["outcome"] == "passed" and figures["pad_error_m"] < 1


@pytest.mark.parametrize("plan, engine", [(None, "python"), ("route", "python"), (None, "vdt_dynamic")])
def test_live_wind_in_manual_and_screen_tests(catalog, plan, engine):
    model = next(item for item in catalog["models"] if item["id"] == "kp2c_v21")
    route = check_plan(PROFILES[model["id"]], TRANSITION_MODES, None) if plan else None
    flight = make_flight(catalog["site"], model, PACKAGE, wind=check_wind(), plan=route, powertrain=engine)
    try:
        flight.step(.04)
        flight.action("takeoff")
        before = flight.step(.04)
        flight.action("wind", dict(speed_mps=6, from_deg=90, profile="veer"))
        assert flight.snapshot()["time_s"] == before["time_s"]
        state = flight.step(.04)
        assert state["vdt"]["wind"]["ned_mps"] == pytest.approx((0, -6, 0))
        assert state["vdt"]["wind"]["profile"] == "veer"
        with pytest.raises(ValueError):
            flight.action("wind", dict(speed_mps=21, from_deg=45))
        assert flight.snapshot()["wind_target"]["speed_mps"] == 6
        flight.action("wind", dict(speed_mps=8, from_deg=90, profile="turbulence", intensity="severe", seed=17))
        assert flight.step(.04)["vdt"]["wind"]["profile"] == "turbulence"
        flight.action("wind", dict(speed_mps=0, from_deg=0, profile="steady"))
        assert flight.step(.04)["vdt"]["wind"]["speed_mps"] == pytest.approx(0)
        assert flight.runtime.wind_field is None and flight.runtime.local_field is None
    finally:
        flight.close()


def test_the_tuning_course_measures_every_chosen_part_and_a_candidate_against_the_untuned(catalog):
    model = next(item for item in catalog["models"] if item["id"] == "kp2c_v21")

    def course(preset=None, segments=tuple(SEGMENTS)):
        flight = make_flight(catalog["site"], model, PACKAGE, wind=check_wind())
        try:
            return fly_course(flight, segments, preset)
        finally:
            flight.close()

    untuned = course()
    assert untuned["failed"] is None
    assert {key.split("_")[0] for key in untuned["metrics"]} == set(SEGMENTS)
    assert course_cost(untuned["metrics"], untuned["metrics"]) == pytest.approx(1.0)
    hover_only = course(segments=("hover",))
    assert all(key.startswith("hover_") for key in hover_only["metrics"])
    # A candidate with every value moved is a tuning the control law accepts, and it is scored against the untuned one.
    candidate = preset_of("kp2c_v21", dict(attitude_radps=1.2, yaw_radps=.9, damping=1.1, velocity_gain=1.1, vertical_gain=1.2,
                                           altitude_hold_gain_per_s=1.3, position_hold_gain_per_s=.8))
    check_preset("kp2c_v21", candidate)
    scored = course(candidate)
    assert scored["failed"] is None and 0.3 < course_cost(scored["metrics"], untuned["metrics"]) < 5
    assert course_cost({}, untuned["metrics"]) == 50.0


def test_a_controller_is_kept_downloaded_and_brought_back(tmp_path):
    store = ControllerStore(tmp_path)
    preset = preset_of("kp2a_v04", dict(attitude_radps=.9, yaw_radps=1, damping=1.2, velocity_gain=1.3, vertical_gain=1.2,
                                        altitude_hold_gain_per_s=1.1, position_hold_gain_per_s=1.2))
    record = store.import_file(dict(schema="aerodt.vdt_controller.v1", model="kp2a_v04", name="질량 증가 구성", setup_revision="a" * 64,
                                    aero_name="KP-2A", preset=preset))
    assert store.get(record["id"])["preset"]["gains"]["damping"] == pytest.approx(PROFILES["kp2a_v04"]["damping"] * 1.2)
    listed = store.list("kp2a_v04", "a" * 64)
    assert [item["matches"] for item in listed] == [True] and store.list("kp2a_v04", "b" * 64)[0]["matches"] is False
    assert store.list("kp2c_v21") == []
    assert store.rename(record["id"], "새 이름")["name"] == "새 이름"
    for bad in (dict(record, schema="other"), dict(record, preset=dict(gains=dict(damping=99))), dict(record, model="kp9")):
        with pytest.raises(ValueError):
            store.import_file(bad)
    store.delete(record["id"])
    assert store.get(record["id"]) is None
    options = tuning_options()
    assert [item["id"] for item in options["segments"]] == list(SEGMENTS) and options["default"]["effort"] == "standard"


def test_a_test_is_flown_for_its_data_and_read_back_through_the_api(tmp_path):
    app = FastAPI()
    app.include_router(vehicle_vdt_router(ROOT, tmp_path))
    with TestClient(app) as client:
        config = client.get(API + "/config").json()
        assert config["site"]["name"] == "잠실 버티포트" and config["test"]["plan"]["presets"][0]["id"] == "T1"
        assert client.post(API + "/tests", json=dict(model="kp2c_v21", plan=dict(cruise_speed_mps=99))).status_code == 422
        made = client.post(API + "/tests", json=dict(
            model="kp2a_v04", name="천이 고도 비교", plan=dict(cruise_altitude_m=100), vary={"transition_altitude_m": [50, 100]}))
        assert made.status_code == 201
        test = made.json()
        assert test["status"] == "running" and [case["label"] for case in test["cases"]] == ["천이 고도 50 m", "천이 고도 100 m"]
        deadline = time.monotonic() + 240
        while test["status"] == "running" and time.monotonic() < deadline:
            progress = test["progress"]
            assert 0 <= progress["share"] <= 1 and progress["total"] == 2
            assert progress["running"] + progress["queued"] + progress["done"] == 2
            time.sleep(1)
            test = client.get(f"{API}/tests/{test['id']}").json()
        assert test["status"] == "done" and [case["outcome"] for case in test["cases"]] == ["passed", "passed"]
        assert all(case["metrics"]["conversion_time_s"] > 20 for case in test["cases"])
        windows = [case["execution"] for case in test["cases"]]
        assert all(w["started_ms"] < w["finished_ms"] for w in windows)
        if config["test"]["execution"]["workers"] >= 2:
            assert windows[0]["worker_pid"] != windows[1]["worker_pid"]
            assert max(w["started_ms"] for w in windows) < min(w["finished_ms"] for w in windows)
        record = client.get(f"{API}/tests/{test['id']}/cases/1").json()
        assert record["execution"] == windows[1]
        assert record["plan"]["transition_altitude_m"] == 100 and record["rows"][-1][0] > 250
        csv = client.get(f"{API}/tests/{test['id']}/cases/0/csv")
        assert csv.headers["content-type"].startswith("text/csv") and csv.text.startswith("stage,time_s [s],altitude_m [m]")
        summary = client.get(f"{API}/tests/{test['id']}/summary.csv").text.splitlines()
        assert summary[0].startswith("case,label,transition_altitude_m,repeat,wind_seed,outcome") and len(summary) == 3
        assert [item["name"] for item in client.get(API + "/tests").json()["tests"]] == ["천이 고도 비교"]
        assert client.get(f"{API}/tests/T00000000-000000-0000").status_code == 404
        assert client.delete(f"{API}/tests/{test['id']}").status_code == 204
        assert client.get(API + "/tests").json()["tests"] == []
        assert client.get(API + "/controllers?model=kp2a_v04").json()["controllers"] == []


def test_live_wind_is_saved_on_the_flown_case_only(tmp_path):
    app = FastAPI()
    app.include_router(vehicle_vdt_router(ROOT, tmp_path))
    with TestClient(app) as client:
        test = client.post(API + "/tests", json=dict(model="kp2c_v21", mode="visual", repeats=2,
                                                      wind=dict(speed_mps=3, from_deg=270))).json()
        path = f"{API}/tests/{test['id']}"
        with client.websocket_connect(API + "/flight") as socket:
            socket.send_json(dict(type="start", family="vdt", test=dict(id=test["id"], case=0)))
            assert socket.receive_json()["state"]["live_wind"]
            socket.send_json(dict(type="action", action="takeoff"))
            for _ in range(5):
                assert socket.receive_json()["type"] == "state"
            socket.send_json(dict(type="action", action="wind", value=dict(speed_mps=6, from_deg=135, profile="gust")))
            for _ in range(30):
                packet = socket.receive_json()
                assert packet["type"] == "state"
                if packet["state"]["vdt"]["wind"]["profile"] == "gust":
                    break
            assert packet["state"]["wind_target"]["speed_mps"] == 6
        # The physics thread owns the record. Closing the WebSocket may
        # return to the browser before the thread has finished writing it.
        deadline = time.monotonic() + 3
        first, other = client.get(path).json()["cases"]
        while first["status"] == "pending" and time.monotonic() < deadline:
            time.sleep(.02)
            first, other = client.get(path).json()["cases"]
        assert first["status"] == "done" and other["status"] == "pending"
        record = client.get(path + "/cases/0").json()
        assert first["wind"]["speed_mps"] == other["wind"]["speed_mps"] == 3
        assert first["wind_change_count"] == 1 and not other.get("wind_change_count")
        event, = record["wind_changes"]
        assert 0 < event["time_s"] <= packet["state"]["time_s"]
        assert event["from_deg"] == 135 and event["kind"] == "gust"
        assert record["rows"][-1][record["columns"].index("wind_speed_mps")] == pytest.approx(6)


def test_a_test_for_the_screen_is_flown_on_the_connection_and_keeps_the_same_record(tmp_path):
    app = FastAPI()
    app.include_router(vehicle_vdt_router(ROOT, tmp_path))
    with TestClient(app) as client:
        test = client.post(API + "/tests", json=dict(model="kp2c_v21", mode="visual", plan=dict(cruise_altitude_m=100))).json()
        assert test["status"] == "pending" and test["cases"][0]["status"] == "pending"
        assert test["route"]["destination"] == test["site"]["deck"]["destination"] == "VP009"
        assert "청담대교 중간지점" in test["route"]["via"]
        with client.websocket_connect(API + "/flight") as socket:
            socket.send_json(dict(type="start", family="vdt", test=dict(id=test["id"], case=0)))
            ready = socket.receive_json()
            assert ready["type"] == "ready" and ready["instruments"]["scenario"]["procedure"] == "seoul_route"
            assert ready["instruments"]["scenario"]["waypoints"][-1]["id"] == "VP009"
            assert ready["instruments"]["plan"]["cruise_altitude_m"] == 100
            socket.send_json(dict(type="action", action="playback_speed", value=8))
            socket.send_json(dict(type="action", action="takeoff"))
            stage = None
            for _ in range(60000):
                packet = socket.receive_json()
                assert packet["type"] != "error", packet
                stage = packet.get("state", {}).get("mission", {}).get("test_phase", stage)
                if stage in ("complete", "failed"):
                    break
            assert stage == "complete"
        stored = client.get(f"{API}/tests/{test['id']}").json()
        assert stored["status"] == "done" and stored["cases"][0]["outcome"] == "passed"
        record = client.get(f"{API}/tests/{test['id']}/cases/0").json()
        assert record["outcome"] == "passed" and record["run_id"] and record["stages"][-1]["id"] == "complete"
        assert record["destination"] == "VP009" and stored["cases"][0]["metrics"]["pad_error_m"] < 1


def test_route_selection_keeps_the_registered_pad_and_previous_kp2c_tests(tmp_path):
    app = FastAPI()
    app.include_router(vehicle_vdt_router(ROOT, tmp_path))
    with TestClient(app) as client:
        config = client.get(API + "/config").json()
        routes = config["test"]["routes"]
        assert {m["id"]: m["test_destinations"][0] for m in config["models"]} == {"kp2a_v04": "VP004", "kp2c_v21": "VP009"}
        for dest, length in [("VP009", 4205), ("VP017", 3637)]:
            assert routes[dest]["length_m"] == pytest.approx(length, abs=5)
            assert routes[dest]["buildings"]["covered"] and routes[dest]["buildings"]["count"] > 0
        body = dict(model="kp2c_v21", mode="visual")
        assert client.post(API + "/tests", json=dict(body, destination="VP001")).status_code == 422
        assert client.post(API + "/tests", json=dict(body, model="kp2a_v04", destination="VP017")).status_code == 422
        test = client.post(API + "/tests", json=dict(body, destination="VP017")).json()
        site, route = test["site"], test["route"]
        assert route["destination_name"] == "수서" and route["via"] == ["잠실7동", "개포3동"]
        pad = site["route"]["corners"][-1]
        assert pad["id"] == site["deck"]["destination"] == "VP017"
        assert route["line"][-1] == [round(pad["north_m"], 1), round(pad["east_m"], 1)]
        assert [p["id"] for p in site["vertiports"] if p["role"] == "destination"] == ["VP017"]
        with client.websocket_connect(API + "/flight") as socket:
            socket.send_json(dict(type="start", test=dict(id=test["id"], case=0)))
            assert socket.receive_json()["instruments"]["scenario"]["waypoints"][-1]["id"] == "VP017"
        # A stored KP-2C test from before route selection must still open its original Yongsan approach.
        folder = tmp_path / "vehicle_twin/tests" / test["id"]
        path = folder / "test.json"
        old = json.loads(path.read_text(encoding="utf-8"))
        old.pop("route")
        path.write_text(json.dumps(old), encoding="utf-8")
        (folder / "site.json").unlink()
        with client.websocket_connect(API + "/flight") as socket:
            socket.send_json(dict(type="start", test=dict(id=test["id"], case=0)))
            assert socket.receive_json()["instruments"]["scenario"]["waypoints"][-1]["id"] == "VP004"


def test_independent_condition_rows_have_their_own_sweeps_repeats_and_csv(tmp_path):
    app = FastAPI()
    app.include_router(vehicle_vdt_router(ROOT, tmp_path))
    with TestClient(app) as client:
        limits = client.get(API + "/config").json()["test"]["execution"]
        assert 1 <= limits["workers"] <= 10 and limits["max_cases"] == 240 and limits["max_repeats"] == 30
        rows = [dict(name="무풍", plan=dict(cruise_altitude_m=100), wind=dict(seed=10), repeats=2),
                dict(name="서풍", plan=dict(cruise_altitude_m=150), vary={"wind.speed_mps": [3, 6]})]
        body = dict(model="kp2a_v04", mode="visual")
        full = dict(repeats=30, vary={"hover_s": [3, 6, 10, 20]})
        for bad in ([], [None], [*rows, {"repeats": 0}], [full, full, rows[0]]):
            assert client.post(API + "/tests", json={**body, "conditions": bad}).status_code == 422
        assert client.get(API + "/tests").json()["tests"] == []
        made = client.post(API + "/tests", json={**body, "conditions": rows})
        assert made.status_code == 201
        test = made.json()
        cases = test["cases"]
        assert [(c["index"], c["condition_index"], c["repeat"], c["wind"]["seed"]) for c in cases] == [
            (0, 0, 0, 10), (1, 0, 1, 11), (2, 1, 0, 0), (3, 1, 0, 0)]
        assert [c["label"] for c in cases] == ["무풍, 1회차", "무풍, 2회차", "서풍, 풍속 3 m/s", "서풍, 풍속 6 m/s"]
        summary = list(csv.DictReader(client.get(f"{API}/tests/{test['id']}/summary.csv").text.splitlines()))
        assert [(r["condition_name"], float(r["wind.speed_mps"]), int(r["cruise_altitude_m"])) for r in summary] == [
            ("무풍", 0, 100), ("무풍", 0, 100), ("서풍", 3, 150), ("서풍", 6, 150)]


@pytest.mark.parametrize(("stages", "end", "reason", "expected"), [
    (["depart_wait"], "depart_wait", None, "depart_wait"),
    (["climb", "depart_hover"], "depart_hover", None, "depart_hover"),
    (["climb", "depart_hover"], "failed", "diverged", "depart_hover"),
    (["depart_hover", "conversion", "failed"], "failed", "phase_timeout", "conversion"),
    (["land", "arrive_wait", "complete"], "complete", None, None),
])
def test_failure_names_the_last_flown_stage(stages, end, reason, expected):
    record = FlightRecord(1000.)
    record.stages = [dict(id=stage, start_s=i, end_s=i+1) for i, stage in enumerate(stages)]
    result = record.result(dict(mission=dict(test_phase=end, failure_reason=reason, metrics={})))
    assert result["failed_stage"] == expected


def test_stored_interrupted_stage_is_correct_in_results_and_csv(tmp_path):
    app = FastAPI()
    app.include_router(vehicle_vdt_router(ROOT, tmp_path))
    with TestClient(app) as client:
        test = client.post(API + "/tests", json=dict(model="kp2a_v04", mode="visual")).json()
        folder = tmp_path / "vehicle_twin" / "tests" / test["id"]
        test.update(status="done")
        test["cases"][0].update(status="done", outcome="failed", failure="stopped", failed_stage="climb")
        (folder / "test.json").write_text(json.dumps(test), encoding="utf-8")
        (folder / "case_0000.json").write_text(json.dumps(dict(failure="stopped", failed_stage="climb",
             stages=[dict(id="climb"), dict(id="depart_hover")])), encoding="utf-8")
        url = f"{API}/tests/{test['id']}"
        assert client.get(url).json()["cases"][0]["failed_stage"] == "depart_hover"
        assert client.get(url + "/cases/0").json()["failed_stage"] == "depart_hover"
        assert next(csv.DictReader(client.get(url + "/summary.csv").text.splitlines()))["failed_stage"] == "depart_hover"
