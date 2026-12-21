"""VehicleTwin's test route over Seoul: the heights kept over the buildings and the braking that ends on the pad.

Until 2026-12-03 the route's heights knew nothing of the city (a low plan flew through the towers round Jamsil
and Yongsan), and the reconversion braked by a constant deceleration the full-size aircraft cannot reach on its
wing, so it stopped 250 m past the Yongsan pad and turned back.
"""

from collections import deque
import json
from math import hypot
from pathlib import Path

import pytest

from solutions.aam.aircraft_analysis.vehicle_twin.route_obstacles import (
    BUILDINGS_FILE, CLEARANCE_M, CLIMB_SLOPE, Building, ObstacleField, RouteHeights, hover_floor, route_field)
from solutions.aam.aircraft_analysis.vehicle_twin.stopping import (
    STOPPING_FILE, StoppingTable, ground_speed_for, ground_stop, stopping_table)

ROOT = Path(__file__).resolve().parents[2]


def square(n, e, half, top, name="tower"):
    return Building(top, name, [(n - half, e - half), (n - half, e + half), (n + half, e + half), (n + half, e - half)])


def test_the_heights_climb_in_time_for_a_tower_and_come_down_no_faster_than_the_plan():
    field = ObstacleField([square(0, 1000, 10, 100.0), square(0, 2600, 10, 40.0, "low")])
    heights = RouteHeights(field, [[0, 0, 0], [0, 3000, 0]], descent_slope=0.07)
    over = heights.safe_at(1000)
    assert over == pytest.approx(100 + CLEARANCE_M)
    # The tower counts from WING_SIDE_M before its near wall (1000 - 10 - 60 = 930 m) to as far past its far one.
    # Climbing at the reserved slope from far enough back to be over it there.
    assert heights.safe_at(500) == pytest.approx(over - CLIMB_SLOPE * 430, abs=1)
    assert heights.safe_at(0) == pytest.approx(over - CLIMB_SLOPE * 930, abs=1)
    # Past it, down at the plan's own slope; then the low building's own floor.
    assert heights.safe_at(1500) == pytest.approx(over - 0.07 * 430, abs=1)
    assert heights.safe_at(2600) == pytest.approx(40 + CLEARANCE_M, abs=1)
    # What a reconversion past 1500 m must keep: the low building only.
    assert heights.remaining_at(1500) == pytest.approx(40 + CLEARANCE_M)
    assert heights.remaining_at(2900) == 0
    tallest = heights.summary()
    assert [item["name"] for item in tallest] == ["tower", "low"] and tallest[0]["along_m"] == pytest.approx(930, abs=10)


def test_a_deck_takes_its_own_building_out_and_a_hover_over_it_descends_freely():
    host = square(0, 0, 15, 35.0, "host")
    beside = square(0, 60, 10, 50.0, "beside")
    field = ObstacleField([host, beside], decks=[(0, 0, 20)])
    assert field.cleared == 1 and [b.name for b in field.buildings] == ["beside"]
    assert field.hit(0, 60, 40).name == "beside" and field.hit(0, 60, 51) is None and field.hit(0, 0, 1) is None
    # Coming in over the building beside the deck, and nothing once over the deck.
    assert hover_floor(field, 0, 120, 0, 0) == pytest.approx(50 + CLEARANCE_M)
    assert hover_floor(field, 0, 15, 0, 0) == 0


def test_the_stopping_table_runs_both_ways_and_counts_the_wind():
    table = StoppingTable([[0, 0, 0], [10, 50, 10], [20, 200, 20], [30, 450, 30]])
    assert table.at(15) == (125.0, 15.0)
    # Above the measured speeds the deceleration measured at the top goes on: (30^2 - 20^2) / (2 * 250) = 1 m/s^2.
    assert table.at(40)[0] == pytest.approx(450 + (1600 - 900) / 2)
    for distance in (30, 125, 449, 700):
        assert ground_stop(table, ground_speed_for(table, distance, 0), 0) == pytest.approx(distance, abs=0.01)
    # A following wind carries the aircraft on for the time it takes to stop; a head wind holds it back.
    assert ground_stop(table, 25, 5) == pytest.approx(table.at(20)[0] + 5 * 20)
    assert ground_stop(table, 25, -5) == pytest.approx(table.at(30)[0] - 5 * 30)


def test_invalid_braking_measurements_cannot_be_inverted():
    for bad in ([10, 0, 2], [0, 1, 2], [10, float("inf"), 2], [10, 1, -2]):
        with pytest.raises(ValueError):
            StoppingTable([[0, 0, 0], bad])


def test_headwind_stop_ends_at_zero_ground_speed_before_reversing():
    # 1 m/s² braking from 20 m/s through the air with 10 m/s on the nose.
    # The aircraft covers 50 m in 10 s, then the ground velocity would change sign.
    table = StoppingTable([[0, 0, 0], [10, 50, 10], [20, 200, 20], [30, 450, 30]])
    assert ground_stop(table, 10., -10.) == pytest.approx(50.)
    assert ground_stop(table, 0., -10.) == 0.
    assert ground_speed_for(table, 50., -10.) == pytest.approx(10.)


def test_crosswind_braking_projects_the_same_measured_stop_onto_the_track():
    from solutions.aam.aircraft_analysis.vehicle_twin.stopping import crosswind_reserve

    table = StoppingTable([[0, 0, 0], [5, 12.5, 5], [10, 50, 10], [15, 112.5, 15], [20, 200, 20]])
    # With 12 m/s along the track and 9 across, a 15 m/s entry has 80%
    # of its distance along the track. Keep the time term in ground units.
    for tailwind in (-4., 0., 4.):
        speed = 12. + tailwind
        reserve = crosswind_reserve(table, speed, tailwind, 9.)
        projected = .8 * ground_stop(table, speed / .8, tailwind / .8)
        assert ground_stop(table, speed, tailwind) + reserve == pytest.approx(projected)
        assert crosswind_reserve(table, speed, tailwind, 0.) == 0.
    assert crosswind_reserve(table, 0., -5., 9.) == 0.
    assert crosswind_reserve(table, 4., 4., 9.) == 0.


def test_all_installed_stops_are_invertible_without_repeated_search():
    from models.vdt_kp2 import PROFILES, TRANSITION_MODES

    for model in PROFILES:
        for mode in TRANSITION_MODES:
            for engine in ("python", "kfds", "vdt_dynamic"):
                table = stopping_table(model, mode, engine=engine)
                for speed in (0., .2, 4., 11.3, 22.7, 41.5, 59.9, 77.2):
                    distance = table.at(speed)[0]
                    assert ground_speed_for(table, distance, 0.) == pytest.approx(speed, abs=1e-8)
                    assert ground_speed_for(table, distance, 0., highest=16.) == pytest.approx(min(16., speed))


def test_braking_measurements_follow_the_bound_drive_and_preserve_earlier_tables(tmp_path):
    path = tmp_path / "stops.json"
    names = {"kp2": 25., "kp2@kfds": 30., "kp2@vdt_dynamic": 32., "older": 40.}
    models = {key: {"auto": {"rows": [[0., 0., 0.], [10., stop, 6.]]}} for key, stop in names.items()}
    path.write_text(json.dumps({"models": models}), encoding="utf-8")
    for engine, expected in [(None, 25.), ("python", 25.), ("kfds", 30.), ("vdt_dynamic", 32.)]:
        assert stopping_table("kp2", "auto", path, engine).at(10.) == (expected, 6.)
        assert stopping_table("older", "auto", path, engine).at(10.) == (40., 6.)


def test_calibration_connects_the_detected_kfds_binding_to_the_requested_plant(monkeypatch):
    from communication.python import vdt_kfds
    from tools import calibrate_vehicle_twin_braking as calibration
    from solutions.aam.aircraft_analysis.vehicle_twin import flights

    class Opened(Exception):
        pass

    def intercept(site, model, package, **kw):
        assert kw["powertrain"] == "kfds"
        assert kw["kfds_available"] is True
        raise Opened

    monkeypatch.setattr(vdt_kfds, "available", lambda: True)
    monkeypatch.setattr(flights, "make_flight", intercept)
    with pytest.raises(Opened):
        calibration.fly("kp2c_v21", "auto", "kfds")


def test_the_shipped_tables_cover_both_aircraft_in_every_return_method():
    from models.vdt_kp2 import PROFILES, TRANSITION_MODES

    document = json.loads(STOPPING_FILE.read_text(encoding="utf-8"))
    for model, profile in PROFILES.items():
        assert set(document["models"][model]) == set(TRANSITION_MODES)
        for drive in ("kfds", "vdt_dynamic"):
            tables = document["models"][f"{model}@{drive}"]
            assert set(tables) == set(TRANSITION_MODES)
            assert tables["auto"]["stop_m"] != document["models"][model]["auto"]["stop_m"]
        for mode in TRANSITION_MODES:
            table = stopping_table(model, mode)
            # Measured from the fastest cruise offered (1.2 x), rising with speed.
            assert table.rows[-1][0] >= 1.1 * profile["cruise_mps"]
            assert all(a[1] < b[1] and a[2] <= b[2] for a, b in zip(table.rows, table.rows[1:]))
    # The full-size aircraft needs kilometres from its cruise speed: its wing still lifts with the rotors upright.
    assert 2000 < stopping_table("kp2a_v04", "auto").at(59)[0] < 3000


def test_the_shipped_buildings_cover_the_river_route_and_leave_its_low_plans_alone():
    from solutions.aam.aircraft_analysis.vehicle_twin.flights import twin_catalog

    catalog = twin_catalog(ROOT, ROOT / "data/workspace")
    field = route_field(catalog["site"])
    assert len(field) > 2000 and field.source["covered"] and not field.source.get("missing")
    # The host buildings of both decks are the vertiports', not obstacles.
    assert field.cleared >= 1
    document = json.loads(BUILDINGS_FILE.read_text(encoding="utf-8"))
    assert document["truncated_cells"] == [] and document["source"].startswith("V-World")
    # Along the river nothing under the course asks more than the lowest transition height offered (30 m); the
    # straight route it replaced raised it to 171 m over the Samsung-dong towers.
    buildings = catalog["test"]["route"]["buildings"]
    assert max(buildings["transition_min_m"].values()) <= 30 and buildings["tallest"][0]["height_m"] < 60


def test_turbulence_near_the_pad_preserves_the_reference_and_has_no_flow_through_ground():
    from solutions.aam.aircraft_analysis.vehicle_twin.wind_field import TurbulentWind

    field = TurbulentWind((0., 9., 0.), "severe", seed=7)
    raw = field(73.)
    assert field.at_height(73., 10.) == field.at_height(73., 80.) == raw
    assert field.at_height(73., 0.) == (0., 0., 0.)
    near = field.at_height(73., .5)
    assert 0. < near[2] / raw[2] < near[1] / raw[1] < 1.
    assert near[0] / raw[0] == pytest.approx(near[1] / raw[1])
    assert field(73.) == raw
    # The regression harness can also impose the original, height-independent forcing.
    field.uniform = True
    assert field.at_height(73., .1) == raw


@pytest.mark.parametrize("drive", ["python", "kfds"])
def test_wind_range_screen_stops_before_spool_but_allows_the_shorter_route(drive):
    from communication.python.vdt_kfds import available
    if drive == "kfds" and not available():
        pytest.skip("optional local KFDS binding")
    for destination, speed, blocked in (("VP004", 15, True), ("VP004", 6, True),
                                        ("VP004", 0, False), ("VP009", 15, False)):
        flight = prepare_flight("kp2c_v21", wind=dict(speed_mps=speed, from_deg=270),
                                destination=destination, powertrain=drive)
        try:
            flight.step(.04)
            flight.action("takeoff")
            state = flight.step(.04)
            mission = state["mission"]
            assert mission["test_phase"] == ("failed" if blocked else "depart_wait")
            assert (mission["failure_reason"] == "insufficient_range") is blocked
            if blocked:
                assert state["grounded"] and not flight.armed_test
                assert mission["metrics"]["required_ah"] > mission["metrics"]["available_ah"]
                assert not any(m["duty"] for m in state["vdt"]["drives"])
        finally:
            flight.close()


@pytest.mark.parametrize("kind, speed", [("veer", 15.), ("turbulence", 9.)])
def test_route_energy_guard_also_applies_to_the_mean_of_variable_winds(kind, speed):
    wind = dict(speed_mps=speed, from_deg=270, kind=kind, intensity="severe", seed=7)
    flight = prepare_flight("kp2c_v21", destination="VP004", wind=wind)
    try:
        flight.step(.04)
        flight.action("takeoff")
        assert flight.step(.04)["mission"]["failure_reason"] == "insufficient_range"
    finally:
        flight.close()


def test_landing_reserve_uses_pack_headroom_not_just_charge():
    from models.vdt_kp2 import definition
    from engine.simulation.vdt_electric import Battery
    pack = Battery(definition("kp2c_v21").battery)
    for soc in (.6, .4, .25):
        pack.soc = soc
        pack.advance(0., 0., 20.)
        ceiling = pack.discharge_limit_w(.01)
        current = pack.discharge_budget(.01)
        pack.advance(current, 0., 20.)
        assert pack.power_w == pytest.approx(ceiling)
        assert pack.cell_v >= pack.cutoff + .01 - 1e-9
    pack.enabled = False
    assert pack.discharge_limit_w(.01) == 0.


def prepare_flight(model_id, plan=None, wind=None, destination=None, powertrain="python"):
    from communication.python.vdt_kfds import available
    from models.vdt_kp2 import PACKAGE, PROFILES, TRANSITION_MODES
    from solutions.aam.aircraft_analysis.vehicle_twin.flight_profile import check_plan
    from solutions.aam.aircraft_analysis.vehicle_twin.flights import make_flight, twin_catalog, vertiport_files
    from solutions.aam.aircraft_analysis.vehicle_twin.seoul_site import cached_site
    from solutions.aam.aircraft_analysis.vehicle_twin.wind_field import check_wind

    catalog = twin_catalog(ROOT, ROOT / "data/workspace")
    model = next(item for item in catalog["models"] if item["id"] == model_id)
    site = cached_site(vertiport_files(ROOT, ROOT / "data/workspace"), destination) if destination else catalog["site"]
    return make_flight(site, model, PACKAGE, wind=check_wind(wind), powertrain=powertrain,
                       kfds_available=powertrain == "kfds" and available(),
                       plan=check_plan(PROFILES[model_id], TRANSITION_MODES, plan))


@pytest.mark.parametrize("powertrain", ["python", "kfds", "vdt_dynamic"])
def test_departure_wait_keeps_kp2c_on_its_gear_during_the_first_veering_gust(powertrain):
    from communication.python.vdt_kfds import available
    if powertrain == "kfds" and not available():
        pytest.skip("optional local KFDS binding")
    # Test the actual six-second departure hold on a route with enough pack reserve.
    flight = prepare_flight("kp2c_v21", powertrain=powertrain, destination="VP009",
                            wind=dict(speed_mps=15., from_deg=270., kind="veer"))
    try:
        origin = flight.step(.04)
        flight.action("takeoff")
        peak = drift = rpm = 0.
        for _ in range(1000):
            s = flight.step(.04)
            if flight.test_phase != "depart_wait":
                break
            peak = max(peak, s["altitude_m"] - origin["altitude_m"])
            drift = max(drift, hypot(s["north_m"], s["east_m"]))
            rpm = max(rpm, *s["rotors_rpm"])
        assert flight.test_phase == "climb" and s["time_s"] >= 6.
        # The struts can extend and the nose gear can rock. The wing must
        # not launch an unpowered flight before the climb command.
        assert peak < .2 and drift < 1. and rpm == 0., (peak, drift, rpm)
        assert s["grounded"]
    finally:
        flight.close()


def test_turbulent_approach_plans_for_crosswind_spread_before_the_rotors_turn_up():
    # In a severe westerly the large aircraft passed this roof at 35 m/s
    # while braking. The approach floor must be raised before the final bend.
    flight = prepare_flight("kp2a_v04", wind=dict(speed_mps=9, from_deg=270, kind="turbulence",
                                                 intensity="severe", seed=11))
    try:
        roof = flight.field.highest(1163.44, -9851.95, 25.)
        assert roof is not None and roof.top > 60
        assert flight.heights.remaining_at(flight.heights.length - 1250.) >= roof.top + CLEARANCE_M
    finally:
        flight.close()


def test_recovery_checks_the_path_between_samples_until_ground_speed_is_low():
    flight = prepare_flight("kp2a_v04")
    try:
        flight.field = ObstacleField([square(60., 48., 4., 95.)])
        flight.test_phase = "recover"
        state = dict(time_s=10., north_m=0., east_m=0., north_mps=40., east_mps=0.)
        assert flight.local_floor(state) >= 95. + CLEARANCE_M
        # The same site beside a station-keeping aircraft does not require
        # climbing to the top of the tower.
        assert flight.local_floor(dict(state, north_m=60., north_mps=0., time_s=11.)) == 0.
    finally:
        flight.close()


@pytest.mark.parametrize("intensity,seed,margin", [("moderate", 6, 0.), ("severe", 6, 13.), ("severe", 31, 13.)])
def test_light_aircraft_reserves_downflow_height_before_sampling_a_gust(intensity, seed, margin):
    # At 9 m/s severe, the field's vertical RMS is 1.85 m/s. Eight seconds
    # at the excess over 3 m/s calls for 13 m. Never look ahead in the seed.
    wind = dict(speed_mps=9, from_deg=270, kind="turbulence", intensity=intensity, seed=seed)
    flight = prepare_flight("kp2c_v21", wind=wind, powertrain="python")
    try:
        flight.step(.04)
        flight.action("takeoff")
        assert flight.downflow_margin_m == pytest.approx(margin)
    finally:
        flight.close()


def test_turbulent_rollout_and_heading_trim_are_local_to_the_arriving_aircraft():
    from solutions.aam.flight_simulation.mission.vdt_seoul_route import flare_yaw_rate

    wind = dict(speed_mps=9, from_deg=270, kind="turbulence", intensity="severe", seed=3)
    gust = prepare_flight("kp2c_v21", wind=wind)
    calm = prepare_flight("kp2c_v21")
    try:
        trim = gust.turbulence_flare
        assert trim and not calm.turbulence_flare
        assist = gust.runtime.controller.rollout_trim["crossload"]
        # The source tires have only half their static grip once sliding.
        # Establish steering before the measured side demand reaches that point.
        low, high = assist["friction_share"]
        assert 0. < low < high < .5 and assist["lateral_only"]
        assert "crossload" not in calm.runtime.controller.rollout_trim
        assert "crossload" not in gust.runtime.model.profile["ground_wind_trim"]
        gust._rollout_wind(3., 1.6)
        assert gust.runtime.controller.rollout_trim["crossload"] == assist
        gust._rollout_wind(.7, -1.6)
        assert gust.runtime.controller.rollout_trim["crossload"]["heading_gain"] < assist["heading_gain"]
        gust._rollout_wind(.4, .1)
        assert gust.runtime.controller.rollout_trim["crossload"]["heading_gain"] < assist["heading_gain"]
        gust._reset_rollout()
        assert gust.runtime.controller.rollout_trim["crossload"] == assist
        # Heading errors cross north by the short arc. Keep the incoming yaw
        # command through a lull and when already facing the wind.
        assert flare_yaw_rate(2., 6., 30., 0., trim) == 2.
        assert flare_yaw_rate(2., 15., 3., 357., trim) == 2.
        assert flare_yaw_rate(2., 15., 28., 357., trim) == 20.
        assert flare_yaw_rate(2., 15., 330., 1., trim) == -20.
        assert 2. < flare_yaw_rate(2., 11., 18., 0., trim) < 20.
    finally:
        gust.close()
        calm.close()


def test_turbulent_rollout_unloads_the_rotors_only_as_the_gear_needs_grip():
    from engine.simulation.control.simple_flight.vdt_controller import (
        GROUND_IDLE_SHARE, GROUND_IDLE_S, GROUND_LOWER_S,
    )

    wind = dict(speed_mps=9, from_deg=270, kind="turbulence", intensity="severe", seed=1)
    flight = prepare_flight("kp2c_v21", wind=wind, powertrain="python")
    try:
        c = flight.runtime.controller
        weight = c.model.mass * 9.80665
        idle = weight * GROUND_IDLE_SHARE
        calm = dict(angles=(0., 0., 0.), velocity=(0., 0., 0.), aero_force=(0., 0., 0.))
        gust = dict(calm, aero_force=(0., c.model.gear_friction * weight, 0.))
        assert sum(c._ground_thrusts(.02, gust)) == 0.
        c.targets = [weight / 4] * 4
        first = sum(c._ground_thrusts(.02, calm))
        halfway = sum(c._ground_thrusts(GROUND_LOWER_S * .5, gust))
        low = sum(c._ground_thrusts(GROUND_LOWER_S * .5, calm))
        assert first > halfway > low > 0.
        assert low < idle
        assert sum(c._ground_thrusts(.02, calm)) == pytest.approx(low)
        assert sum(c._ground_thrusts(GROUND_IDLE_S, calm)) == 0.
        c.ground_spool = None
        c._ground_thrusts(.02, calm)
        assert sum(c._ground_thrusts(GROUND_LOWER_S, calm)) == pytest.approx(idle)
    finally:
        flight.close()


def test_rollout_does_not_reverse_the_ruddervators_across_the_alignment_threshold():
    from communication.python.vdt_kfds import available

    if not available():
        pytest.skip("optional local KFDS binding")
    wind = dict(speed_mps=9, from_deg=270, kind="turbulence", intensity="severe", seed=5)
    flight = prepare_flight("kp2c_v21", powertrain="kfds", wind=wind)
    try:
        control, model = flight.runtime.controller, flight.runtime.model
        assert flight.turbulence_flare["local_wind_trim"]
        assert not model.profile["ground_wind_trim"].get("local_wind_trim")
        control.targets = [model.mass * 9.80665 / 4] * 4
        state = dict(flight.runtime.feedback(), qbar=15., surfaces=(0., 0., 0.),
                     angles=(0., 0., 0.), rates=(0., 0., 0.), grounded=True,
                     aero_moment=(0., 0., .9), aero_force=(-1., 4., -8.))

        def tail(speed):
            state["wind"] = (-.8 * speed, .6 * speed, 0.)
            control.update(state, (0., 0., 0., 0.), .02)
            _, left, right = control.surfaces
            return (left - right) / 2

        threshold = model.profile["landing_alignment_wind_mps"]
        low, high = tail(threshold - .001), tail(threshold + .001)
        assert abs(low - high) < .001
        assert low < tail(threshold + 1.) < tail(threshold + 2.)
    finally:
        flight.close()


def test_approach_gust_filter_uses_only_wind_along_the_last_leg_and_simulation_time():
    from solutions.aam.aircraft_analysis.vehicle_twin.flight_profile import sustained_tailwind

    wind = (4., -3., 2.)
    base = (1., 5., 0.)
    # An eastbound leg has a headwind increment. A northbound one loses
    # 3 m/s of headwind. Crossflow and vertical wind do not increase the reserve.
    first = sustained_tailwind(0., wind, base, 1., 0., .04, 8.)
    assert 0 < first < .1
    assert sustained_tailwind(0., wind, base, 0., 1., .04, 8.) < 0.
    assert sustained_tailwind(0., (1., -3., 9.), base, 1., 0., .04, 8.) == 0.
    value = 0.
    for _ in range(8):
        value = sustained_tailwind(value, wind, base, 1., 0., .04, 8.)
    assert value == pytest.approx(sustained_tailwind(0., wind, base, 1., 0., .32, 8.))
    assert sustained_tailwind(value, base, base, 1., 0., 0., 8.) == value


@pytest.mark.parametrize("model", ["kp2a_v04", "kp2c_v21"])
def test_braking_reserves_travel_for_a_slower_tilt_without_shortening_the_calibrated_stop(model):
    def distance(pace):
        flight = prepare_flight(model, dict(pace=pace))
        try:
            return flight.braking_distance(20., "auto")
        finally:
            flight.close()

    normal = distance("normal")
    assert distance("slow") > normal
    assert distance("fast") >= normal


def test_crosswind_that_keeps_the_wing_loaded_reserves_time_to_slow_down():
    from solutions.aam.aircraft_analysis.vehicle_twin.stopping import ENTRY_S

    flight = prepare_flight("kp2c_v21", powertrain="vdt_dynamic",
                            wind=dict(speed_mps=15, from_deg=270), destination="VP004")
    try:
        speed = 13.
        crosswind = flight.final_crosswind_mps
        excess = crosswind - flight.runup_speed
        assert excess > 0.
        reserved = flight.braking_distance(speed, "auto")
        # Subtract the existing drift allowance to isolate the wing response.
        flight.final_crosswind_mps = flight.runup_speed
        nominal = flight.braking_distance(speed, "auto")
        assert reserved > nominal + ENTRY_S * excess
        # When the gust reserve already covers that wind, avoid counting it twice.
        flight.approach_gust_mps = excess
        sheltered = flight.braking_distance(speed, "auto")
        flight.final_crosswind_mps = crosswind
        assert flight.braking_distance(speed, "auto") == pytest.approx(sheltered)
        flight.brake_from_m = 123.
        assert flight.braking_distance(speed, "auto") == 123.
    finally:
        flight.close()


def fly(model_id, plan=None, wind=None, destination=None, powertrain="python"):
    from solutions.aam.aircraft_analysis.vehicle_twin.flight_record import FlightRecord

    flight = prepare_flight(model_id, plan, wind, destination, powertrain)
    record = FlightRecord(flight.profile["mass_kg"])
    try:
        flight.step(.04)
        flight.action("takeoff")
        for _ in range(40000):
            state = flight.step(.04)
            record.sample(state)
            if state["mission"]["test_phase"] in ("complete", "failed"):
                break
        return flight, state, record.result(state)
    finally:
        flight.close()


@pytest.mark.parametrize("powertrain", ["python", "kfds"])
@pytest.mark.parametrize("wind", [
    dict(speed_mps=15, from_deg=270, kind="steady"),
    dict(speed_mps=15, from_deg=270, kind="veer"),
    dict(speed_mps=6, from_deg=180, kind="veer"),
    dict(speed_mps=6, from_deg=90, kind="turbulence", intensity="moderate", seed=0),
    dict(speed_mps=9, from_deg=270, kind="turbulence", intensity="severe", seed=0),
])
def test_kp2c_reaches_seongsu_and_holds_on_its_unbraked_gear(wind, powertrain):
    from communication.python.vdt_kfds import available
    if powertrain == "kfds" and not available():
        pytest.skip("optional local KFDS binding")
    flight, state, record = fly("kp2c_v21", wind=wind, destination="VP009", powertrain=powertrain)
    assert state["vdt"]["powertrain"] == powertrain
    assert record["outcome"] == "passed" and state["grounded"], (record.get("failure"), record.get("failed_stage"))
    assert state["vdt"]["battery"]["voltage_v"] > 0 and state["vdt"]["battery"]["enabled"]
    figures = {metric["id"]: metric["value"] for metric in record["metrics"]}
    assert figures["building_clearance_m"] >= CLEARANCE_M
    assert figures["pad_overshoot_m"] < 5 and figures["pad_error_m"] < 1
    assert state["mission"]["metrics"]["parked_pad_error_m"] < 1
    parked = next(stage for stage in record["stages"] if stage["id"] == "arrive_wait")
    assert parked["end_s"] - parked["start_s"] >= 9.99
    if wind.get("intensity") == "severe":
        assert flight.downflow_margin_m > 0.
    else:
        assert flight.downflow_margin_m == pytest.approx(0., abs=1e-12)


@pytest.mark.parametrize("model,plan,wind", [
    ("kp2a_v04", {}, dict(speed_mps=9, from_deg=90)),
    ("kp2a_v04", dict(transition_altitude_m=30), None),
    ("kp2c_v21", dict(transition_altitude_m=30), None),
])
def test_measured_clearance_includes_low_conversion_and_drift_during_final_braking(model, plan, wind):
    flight, state, result = fly(model, plan, wind)
    assert result["outcome"] == "passed" and state["grounded"]
    assert flight.metrics["building_clearance_m"] >= CLEARANCE_M
    assert flight.metrics["pad_overshoot_m"] < 5
    assert flight.metrics["parked_pad_error_m"] < 1


def test_kp2a_departs_into_a_strong_crosswind_and_joins_the_first_leg_on_the_rotors():
    flight, state, record = fly("kp2a_v04", wind=dict(speed_mps=15, from_deg=270))
    assert record["outcome"] == "passed" and state["grounded"]
    columns = record["columns"]
    phases = {item["id"]: item["start_s"] for item in record["stages"]}
    hover = [row for row in record["rows"] if phases["depart_hover"] <= row[0] < phases["conversion"]]
    assert phases["conversion"] - phases["depart_hover"] >= flight.plan["hover_s"]
    assert all(abs(row[columns.index("heading_deg")] - 270) < 3 and
               row[columns.index("groundspeed_mps")] < .5 and abs(row[columns.index("altitude_m")] - 50) < .55
               for row in hover)
    tilted = next(row for row in record["rows"] if row[columns.index("tilt_left_deg")] > .5)
    # Gain speed and point towards the first leg *before* committing the nacelles.
    assert tilted[columns.index("groundspeed_mps")] > 12 and 305 < tilted[columns.index("heading_deg")] < 330
    assert tilted[columns.index("north_m")] > 100 and tilted[columns.index("east_m")] < -30
    figures = {m["id"]: m["value"] for m in record["metrics"]}
    assert figures["building_clearance_m"] >= CLEARANCE_M and figures["pad_error_m"] < 1
    assert figures["pad_overshoot_m"] < 5 and state["mission"]["metrics"]["parked_pad_error_m"] < 1


def test_turbulent_departure_tracks_the_filtered_wind_for_the_full_hover():
    # A slowly moving heading reference used to miss every six-second
    # window in this gust sequence, even with the aircraft level.
    wind = dict(speed_mps=9., from_deg=270., kind="turbulence", intensity="severe", seed=7)
    flight = prepare_flight("kp2c_v21", wind=wind, destination="VP009")
    try:
        flight.step(.04)
        flight.action("takeoff")
        samples = deque(maxlen=round(flight.plan["hover_s"] / .04))
        for _ in range(5500):
            s = flight.step(.04)
            if flight.test_phase == "depart_hover":
                samples.append(s)
            if flight.test_phase in ("conversion", "failed"):
                break
        assert flight.test_phase == "conversion" and flight.wind_departure
        window = [state for state in samples if state["time_s"] >= s["time_s"] - flight.plan["hover_s"] + 1.e-6]
        assert len(window) >= round(flight.plan["hover_s"] / .04) - 1
        assert all(abs(row["altitude_m"] - flight.start_height) < .55 and abs(row["climb_mps"]) < .3 and
                   hypot(row["north_mps"], row["east_mps"]) < .5 for row in window)
    finally:
        flight.close()


def test_steady_crosswind_handover_requires_level_flight_and_measured_airflow():
    flight = prepare_flight("kp2c_v21", wind=dict(speed_mps=15, from_deg=270), destination="VP017")
    try:
        s = dict(flight.step(.04), north_m=-10., east_m=1., altitude_m=50., climb_mps=0.,
                 north_mps=-4., east_mps=0., heading_deg=255., roll_deg=-5.)
        flight.route_velocity = (s["time_s"], s["north_mps"], s["east_mps"])
        flight.hover_departure_heading(s)
        assert flight.wind_departure
        # Ground speed is low on this southbound departure. The aircraft
        # already faces a 15.5 m/s flow, sufficient for the scheduled tilt.
        for change in (dict(north_mps=-1.), dict(roll_deg=14.), dict(heading_deg=230.),
                       dict(altitude_m=48.), dict(climb_mps=.5)):
            assert flight.runup_command(dict(s, **change), 223., 4., 50.) is not None
        assert flight.runup_command(s, 223., 4., 50., diagonal=True) is not None
        assert flight.runup_command(s, 223., 4., 50.) is None
    finally:
        flight.close()


def test_following_wind_on_the_last_bend_preserves_wing_speed_before_braking():
    flight = prepare_flight("kp2c_v21", wind=dict(speed_mps=15, from_deg=270), destination="VP017")
    try:
        assert flight.tailwind() > 14.
        assert flight.runtime.controller.cfg("full_tilt_mps") <= flight.nominal_approach_mps <= flight.cruise_mps()
        assert flight.approach_speed_mps == flight.nominal_approach_mps
    finally:
        flight.close()


def test_cruise_delay_uses_ground_speed_and_preserves_the_limit_for_an_unflyable_leg():
    from solutions.aam.aircraft_analysis.vehicle_twin.flight_profile import cruise_wind_delay, leg_lengths

    outbound = [dict(north_m=0., east_m=300.)]
    lengths = leg_lengths(outbound)
    assert cruise_wind_delay(outbound, lengths, 10., 0., 0.) == 0.
    assert cruise_wind_delay(outbound, lengths, 10., 0., 5.) == 0.
    assert cruise_wind_delay(outbound, lengths, 10., 0., -5.) == pytest.approx(30.)
    assert cruise_wind_delay(outbound, lengths, 10., 6., 0.) == pytest.approx(7.5)
    assert cruise_wind_delay(outbound, lengths, 10., 11., 0.) == 0.
    assert cruise_wind_delay(outbound, lengths, 10., 0., -10.) == 0.
    both = outbound + [dict(north_m=0., east_m=0.)]
    assert cruise_wind_delay(both, leg_lengths(both), 10., 0., -5.) == pytest.approx(20.)


def test_upwind_cruise_clock_allows_time_to_cover_the_westbound_track():
    flight = prepare_flight("kp2c_v21", wind=dict(speed_mps=15, from_deg=270), destination="VP004")
    try:
        # Even a direct line at maximum westward ground speed cannot cover
        # the required displacement before the old still-air timeout.
        west_m = -flight.scenario["waypoints"][-1]["east_m"]
        assert flight.cruise_timeout_s > west_m / (flight.cruise_mps() - 15.)
    finally:
        flight.close()


def test_automatic_reconversion_keeps_the_high_entry_until_the_nacelles_are_upright():
    # A headwind on the last leg leaves only about 66 m of braking room
    # after a high obstacle. The next height is the destination hover.
    _, state, record = fly("kp2c_v21", wind=dict(speed_mps=15, from_deg=270), destination="VP009")
    assert record["outcome"] == "passed" and state["grounded"], record["failure"]
    figures = {m["id"]: m["value"] for m in record["metrics"]}
    assert figures["building_clearance_m"] >= CLEARANCE_M and figures["pad_overshoot_m"] < 5.
    assert figures["reconversion_height_error_m"] < 5.
    assert abs(figures["reconversion_height_change_m"]) < 5.
    stages = {stage["id"]: stage for stage in record["stages"]}
    altitude = record["columns"].index("altitude_m")
    reference = record["columns"].index("altitude_ref_m")
    approach = [row for row in record["rows"]
                if stages["pad_approach"]["start_s"] <= row[0] < stages["arrival_hover"]["start_s"]]
    assert approach[0][altitude] > 150. and approach[-1][altitude] == pytest.approx(30., abs=1.)
    assert all(abs(row[reference] - row[altitude]) < 6. for row in approach if row[reference] is not None)
    assert state["mission"]["metrics"]["parked_pad_error_m"] < 1.


def test_kp2a_brakes_before_the_pad_and_parks_in_a_veering_west_wind():
    flight, state, record = fly("kp2a_v04", wind=dict(speed_mps=15, from_deg=270, kind="veer"))
    assert record["outcome"] == "passed" and state["grounded"]
    assert flight.wind_departure and flight.approach_gust_mps > 0
    figures = {metric["id"]: metric["value"] for metric in record["metrics"]}
    assert figures["building_clearance_m"] >= CLEARANCE_M
    assert figures["pad_overshoot_m"] < 5 and figures["pad_error_m"] < 1
    parked = next(stage for stage in record["stages"] if stage["id"] == "arrive_wait")
    assert parked["end_s"] - parked["start_s"] >= 9.99
    assert state["mission"]["metrics"]["parked_pad_error_m"] < 1


@pytest.mark.parametrize("model,plan,wind", [
    ("kp2a_v04", None, None), ("kp2a_v04", dict(return_method="attitude"), None),
    ("kp2a_v04", dict(pace="slow"), None), ("kp2a_v04", dict(return_method="short_stop"), None),
    ("kp2a_v04", None, dict(speed_mps=6, from_deg=90)), ("kp2c_v21", None, None)])
def test_both_aircraft_keep_over_the_buildings_and_stop_on_the_pad(model, plan, wind):
    flight, state, result = fly(model, plan, wind)
    figures = {item["id"]: item["value"] for item in result["metrics"]}
    assert result["outcome"] == "passed", result["failure"]
    # The plan's 50 m transition is kept; nothing is entered on the way and every building is cleared by 25 m.
    assert flight.start_height == 50 and not flight.scenario["obstacles"]["raised"]
    assert figures["building_clearance_m"] > 25
    # Until 2026-12-03 the full-size aircraft's reconversion ran 250 m past the pad and came back to it.
    assert figures["pad_overshoot_m"] < 5 and figures["pad_error_m"] < 1
    # The full-size aircraft slowed to its approach speed before the last bend and braked from it.
    if model == "kp2a_v04":
        entry = next(row for row in result["rows"] if row[1] is not None and row[0] >= next(
            stage["start_s"] for stage in result["stages"] if stage["id"] == "recover"))
        assert entry[result["columns"].index("groundspeed_mps")] < 50
    # The drawn course is over the buildings too.
    heights = flight.heights
    for n, e, z in flight.scenario["ground_track"][2:-2]:
        assert z >= heights.safe_at(heights.project(n, e)) - 1
