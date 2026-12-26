"""Closed-loop civil KP2 acceptance through the same flight hooks as the dashboard."""

import json
import math
import os
from pathlib import Path
import shutil
import subprocess
import sys
import xml.etree.ElementTree as ET

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from communication.python.vdt_control import VdtSimpleFlight
from communication.python.vdt_kfds import available, original_exec
from models.vdt_kp2 import PACKAGE, PROFILES, definition
from engine.runtime.vdt_kp2 import FT, SURFACE, SURFACE_LIMIT, Kp2Runtime, wind_at
from tools.import_vdt_kp2 import import_models
from server.web_dashboard.domains.drone import drone_router
from solutions.aam.flight_simulation.mission.vdt_flight import VdtFlight, vdt_catalog, vdt_start_heading

ROOT = Path(__file__).resolve().parents[2]
CATALOG = vdt_catalog(
    ROOT / "data/simulation/drone/gwangnaru_rotor.json",
    ROOT / "models/visual_assets/aircraft/civilian",
)
KFDS = pytest.param("kfds", marks=pytest.mark.skipif(not available(), reason="optional local KFDS binding"))


def test_powertrain_trim_is_local_to_its_definition_and_keeps_shared_defaults():
    from engine.dynamics.vdt.definition import profile as vdt_profile, settings as vdt_settings
    from models.vdt_kp2 import Kp2Definition

    model = "kp2c_v21"
    base = definition(model).profile
    original = Kp2Definition(model, powertrain="kfds").profile
    assert original["ground_wind_trim"]["low_gain"] == 0 < base["ground_wind_trim"]["low_gain"]
    assert original["ground_wind_trim"]["full_mps"] == base["ground_wind_trim"]["full_mps"]
    low, full = original["ground_wind_trim"]["realign_deg"]
    assert 0 < low < full < 45
    full = original["ground_wind_trim"]["realign_full_mps"]
    assert 0 < original["landing_alignment_wind_mps"] < full < original["ground_wind_trim"]["start_mps"]
    assert "realign_full_mps" not in base["ground_wind_trim"]
    assert original["ground_wind_trim"]["unloaded_gain"] == base["ground_wind_trim"]["unloaded_gain"]
    assert base["veering_approach"]["flare_trim"]["max_tilt_deg"] <= base["strong_wind_landing"]["max_tilt_deg"]
    assert "flare_trim" not in original["veering_approach"]
    assert "flare_trim" not in PROFILES[model]["veering_approach"]
    # The delivered KP-2C has its own lateral load compensation (ADR 20261213).
    # It must inherit the shared defaults without leaking into either other powertrain.
    plant = vdt_profile(model)["ground_wind_trim"]
    overrides = vdt_settings()["profile"][model]["ground_wind_trim"]
    assert plant == {**PROFILES[model]["ground_wind_trim"], **overrides}
    assert plant["preflight"] == base["ground_wind_trim"]["preflight"]
    assert plant["tail_norm"] < 0. < plant["preflight"]["tail_norm"] <= 1.
    assert (original["ground_wind_trim"]["preflight"]["full_mps"]
            <= plant["preflight"]["start_mps"] < plant["preflight"]["full_mps"])
    assert (base["strong_wind_landing"]["min_recovery_height_m"]
            > original["strong_wind_landing"]["min_recovery_height_m"]
            == vdt_profile(model)["strong_wind_landing"]["min_recovery_height_m"])
    assert "crossload" not in base["ground_wind_trim"] and "crossload" not in original["ground_wind_trim"]
    assert "realign_full_mps" not in plant
    lower, upper = plant["crossload"]["friction_share"]
    assert 0 < lower < upper <= 1
    plant["crossload"]["friction_share"][0] = -1
    assert vdt_profile(model)["ground_wind_trim"]["crossload"]["friction_share"][0] == lower
    original["ground_wind_trim"]["full_mps"] = -1
    assert base["ground_wind_trim"]["full_mps"] == PROFILES[model]["ground_wind_trim"]["full_mps"] > 0
    assert definition(model, "kfds").profile["ground_wind_trim"]["full_mps"] > 0
    assert definition(model).profile is base


def test_ground_cushion_scales_with_radius_height_airflow_and_actual_axis():
    from engine.simulation.rotor_ground import thrust_gain

    def gain(height, up=1., wind=0., thrust=30.):
        return thrust_gain(height, .2, up, wind * wind, thrust, 1.225)

    assert gain(.2) == pytest.approx(16 / 15)
    assert gain(.2) >= gain(0.) > gain(.4) > gain(.6) == gain(2.) == 1.
    assert 1. < gain(.2, wind=12.) < gain(.2)
    assert 1. < gain(.2, up=.5) < gain(.2)
    assert gain(.2, up=0.) == gain(.2, up=-1.) == gain(.2, thrust=-3.) == 1.


@pytest.mark.parametrize("engine", ("python", KFDS, "vdt_dynamic"))
def test_ground_force_reaches_the_plant_and_is_removed_after_takeoff(engine):
    from tests.integration.test_vehicle_twin_route_safety import prepare_flight

    flight = prepare_flight("kp2c_v21", powertrain=engine)
    rt = flight.runtime
    try:
        first = rt.step(0., 0., 1.5, 0., .32)["vdt"]["drives"]
        for rotor in first:
            assert 1. < rotor["ground_gain"] <= 16 / 15
            assert 0. < rotor["hub_agl_m"] < 3. * rotor["radius_m"]
            assert rotor["thrust_n"] > rotor["ground_force_n"] > 0.
        if engine != "vdt_dynamic":
            assert rt.fdm["forces/fbz-external-lbs"] < 0.
        lifted = rt.step(0., 0., 1.5, 0., 4.)
        assert lifted["altitude_m"] > 2.
        assert all(r["ground_force_n"] == 0. and r["ground_gain"] == 1. for r in lifted["vdt"]["drives"])
        if engine != "vdt_dynamic":
            assert rt.fdm["forces/fbz-external-lbs"] == 0.
    finally:
        flight.close()


@pytest.mark.parametrize("engine", ("python", KFDS))
def test_drive_display_uses_the_measured_shaft_frame_for_each_rotor(engine):
    runtime = Kp2Runtime("kp2c_v21", VdtSimpleFlight, wind_ned_mps=(2., -1., 0.),
                         original_fdm=original_exec() if engine == "kfds" else None)
    try:
        runtime.step(0., 0., 1.5, 0., 4.)
        runtime.controller.manual_tilt = 7.
        state = runtime.step(0., 0., .2, 5., .5)
        feedback = runtime.feedback()
        left, right = feedback["front_tilts"]
        assert 0 < left <= 7
        p, q, r = feedback["rates"]
        u, _, w = feedback["body_air"]
        for drive, arm, angle in zip(state["vdt"]["drives"], runtime.model.arms, (right, 0., left, 0.)):
            x, y, z = arm
            expected = ((u + q*z - r*y) * math.sin(math.radians(angle))
                        - (w + p*y - q*x) * math.cos(math.radians(angle)))
            assert drive["axial_inflow_mps"] == pytest.approx(expected)
    finally:
        runtime.close()


def test_directional_gust_repeats_without_jumps():
    base = (10.0, 0.0, 0.0)
    for profile in ("steady", "gust", "veer"):
        assert wind_at(base, profile, 0) == base
        assert wind_at(base, profile, 16) == pytest.approx(base)
        assert wind_at((0., 0., 0.), profile, 8) == (0., 0., 0.)
    assert wind_at(base, "gust", 8) == (15., 0., 0.)
    side = 15 / math.sqrt(2)
    for t, sign in [(8, 1), (12, 1), (32, -1), (36, -1)]:
        assert wind_at(base, "veer", t) == pytest.approx((side, sign * side, -2 * sign))
    for t in (4, 8, 12, 16, 28):
        assert wind_at(base, "veer", t - .0001) == pytest.approx(wind_at(base, "veer", t + .0001), abs=1e-7)


@pytest.mark.parametrize("engine", ["python", KFDS])
def test_sport_reversal_retains_height_in_a_veering_crosswind(engine):
    bearing = math.radians(160)
    flight = flight_for("kp2a_v04", "free", engine, (-9 * math.cos(bearing), -9 * math.sin(bearing), 0),
                        wind_profile="veer")
    try:
        flight.action("mode", "sport")
        flight.action("takeoff")
        for _ in range(700):
            if flight.step(.04)["phase"] == "flying":
                break
        for _ in range(125):
            flight.step(.04)
        flight.action("cruise", True)
        for _ in range(2250):
            state = flight.step(.04)
            if min(state["vdt"]["tilt_from_vertical_deg"]) > 88 and abs(state["airspeed_mps"] - 59) < 1.5:
                break
        else:
            pytest.fail("Conversion did not reach nominal airspeed")
        for seconds, right in [(8, 0), (12, .8), (24, -.8), (12, .8), (14, 0)]:
            flight.set_input({"right": right})
            for _ in range(seconds * 25):
                state = flight.step(.04)
                assert state["phase"] == "flying" and not state["grounded"]
                assert state["altitude_m"] > 17 and abs(state["roll_deg"]) < 35
    finally:
        flight.close()


@pytest.mark.parametrize("engine", ["python", KFDS])
@pytest.mark.parametrize("model_id", PROFILES)
@pytest.mark.parametrize("wind_profile", ["gust", "veer"])
def test_extreme_gust_landing_attitude_and_measured_wind(model_id, engine, wind_profile):
    source = math.radians(160)
    base = (-15 * math.cos(source), -15 * math.sin(source), 0.)
    f = flight_for(model_id, "conversion", engine, base, wind_profile=wind_profile)
    horizontal_speeds, updrafts = [], []
    phases = set()
    try:
        for _ in range(5):
            assert f.step(.2)["time_s"] == 0
        f.action("takeoff")
        for tick in range(6500):
            s = f.step(.04)
            v, c = s["vdt"], s["vdt"]["control"]
            phase = s["mission"]["test_phase"]
            phases.add(phase)
            wind = v["wind"]
            assert wind["ned_mps"] == pytest.approx(wind_at(base, wind_profile, s["time_s"] - .02), abs=1e-8)
            assert wind["ned_mps"] == pytest.approx([f.runtime.fdm[f"atmosphere/total-wind-{axis}-fps"] * FT
                                                    for axis in ("north", "east", "down")])
            if tick % 5 == 0:
                horizontal_speeds.append(wind["speed_mps"])
                updrafts.append(wind["up_mps"])
                if "surface_cmd_norm" in c:
                    assert v["surface_cmd_deg"] == pytest.approx([a * b for a,b in zip(c["surface_cmd_norm"], SURFACE_LIMIT)])
                assert v["surface_deg"] == pytest.approx(v["surface_cmd_deg"])
                if s["altitude_m"] > 1:
                    assert abs(s["roll_deg"]) < 37 and abs(s["pitch_deg"]) < 30
                if phase == "cruise":
                    assert abs(math.remainder(s["heading_deg"] - c["heading_ref_deg"], 360)) < 15
            if phase in ("complete", "failed"):
                break
        assert max(horizontal_speeds) == pytest.approx(22.5)
        vertical_limit = 3 if wind_profile == "veer" else 0
        assert (min(updrafts), max(updrafts)) == pytest.approx((-vertical_limit, vertical_limit))
        assert {"climb","hover","conversion","cruise","recover","land","complete"} == phases
        assert s["phase"] == "ready" and s["grounded"]
        assert f.step(.04)["time_s"] > s["time_s"]
    finally:
        f.close()


@pytest.mark.parametrize("engine", ["python", KFDS])
@pytest.mark.parametrize("model_id", PROFILES)
def test_independent_surface_channels_stops_and_aerodynamic_moments(model_id, engine):
    flight = flight_for(model_id, "free", engine)
    f = flight.runtime.fdm

    def pulse(values):
        for name in SURFACE:
            f[f"fcs/{name}-cmd-norm"] = 0
        f["ic/h-agl-ft"], f["ic/vc-kts"] = 400., flight.profile["speed_mps"] / .514444
        f["ic/gamma-deg"], f["ic/alpha-deg"], f["ic/beta-deg"] = 0., 2., 0.
        assert f.run_ic()
        for name, value in zip(SURFACE, values):
            f[f"fcs/{name}-cmd-norm"] = value
        assert f.run()
        v = flight.runtime.observe()["vdt"]
        expected = [limit * max(-1, min(1, cmd)) for limit, cmd in zip(SURFACE_LIMIT, values)]
        assert tuple(v["surface_limit_deg"]) == SURFACE_LIMIT
        assert v["surface_cmd_deg"] == pytest.approx(expected)
        assert v["surface_deg"] == pytest.approx(expected)
        return v["aero"]["moment_body_nm"]

    try:
        neutral = pulse([0, 0, 0])
        for index in range(3):
            for command in (-1.25, -.45, .45, 1.25):
                values = [0., 0., 0.]
                values[index] = command
                roll, pitch, yaw = (m - n for m, n in zip(pulse(values), neutral))
                if index == 0:
                    assert roll * command < 0
                else:
                    assert pitch * command < 0
                    assert yaw * command * (-1 if index == 1 else 1) > 0
        assert pulse([0, 0, 0]) == pytest.approx(neutral, abs=1e-4)
    finally:
        flight.close()


def flight_for(model_id, scenario, engine="python", wind=(0.0, 0.0, 0.0), aero_setup="flight_trim", wind_profile="steady"):
    model = next(m for m in CATALOG["models"] if m["id"] == model_id)
    mission = next(m for m in CATALOG["scenarios"] if m["id"] == scenario)
    origin = CATALOG["site"]["origin"]
    in_seoul = mission.get("procedure", scenario) == "seoul_route"
    home = (origin["latitude"], origin["longitude"], origin["orthometric_height_m"]) if in_seoul else (37.5, 127.12, 25.)
    runtime = Kp2Runtime(
        model_id,
        VdtSimpleFlight,
        heading_deg=vdt_start_heading(model, mission, wind),
        home=home,
        wind_ned_mps=wind,
        wind_profile=wind_profile,
        original_fdm=original_exec() if engine == "kfds" else None,
        aero_setup=aero_setup,
    )
    return VdtFlight(runtime, CATALOG["site"], model, mission)


def put(flight, north_m, east_m, height_m, north_mps=0., **attitude):
    """Somewhere else at once, upright and at rest if nothing else is said: the plant is set to it."""
    fdm, now = flight.runtime.fdm, flight.runtime.observe()
    latitude, longitude = fdm["position/lat-geod-deg"], fdm["position/long-gc-deg"]
    north_m, east_m = north_m - now["north_m"], east_m - now["east_m"]
    curve = 1 - .00669438 * math.sin(math.radians(latitude)) ** 2
    fdm["ic/lat-geod-deg"] = latitude + north_m / (111319.49 * (1 - .00669438) / curve ** 1.5)
    fdm["ic/long-gc-deg"] = longitude + east_m / (111319.49 * math.cos(math.radians(latitude)) / curve ** .5)
    fdm["ic/h-agl-ft"] = (height_m + 1.5) / .3048
    fdm["ic/phi-deg"], fdm["ic/theta-deg"] = attitude.get("roll_deg", 0.), attitude.get("pitch_deg", 0.)
    fdm["ic/psi-true-deg"] = math.degrees(flight.runtime.controller.heading) % 360
    for axis in ("u", "v", "w"):
        fdm[f"ic/{axis}-fps"] = 0.
    fdm["ic/vn-fps"] = north_mps / .3048
    fdm.run_ic()


@pytest.mark.parametrize("attitude", [dict(roll_deg=-100.), dict(roll_deg=179.)])
def test_inverted_attitude_ends_the_automatic_procedure_before_touchdown(attitude):
    flight = flight_for("kp2c_v21", "conversion")
    try:
        flight.action("takeoff")
        assert not flight.step(2.)["grounded"]
        put(flight, 0., 0., 30., **attitude)
        state = flight.step(.04)
        assert state["mission"]["test_phase"] == "failed" and not state["mission"]["complete"]
        assert state["mission"]["failure_reason"] == "attitude_limit"
    finally:
        flight.close()


def test_an_empty_battery_cannot_pass_a_scripted_flight():
    flight = flight_for("kp2c_v21", "conversion")
    try:
        flight.action("takeoff")
        assert not flight.step(2.)["grounded"]
        flight.runtime.battery.soc = 0.
        state = flight.step(.04)
        assert state["mission"]["test_phase"] == "failed"
        assert state["mission"]["failure_reason"] == "low_battery"
        assert state["phase"] == "landing"
    finally:
        flight.close()


@pytest.mark.parametrize("engine", ["python", KFDS])
@pytest.mark.parametrize("model_id", PROFILES)
def test_seoul_departure_route_arrival_and_parked_rates(model_id, engine):
    source = math.radians(160)
    flight = flight_for(model_id, "seoul_route", engine, (-6 * math.cos(source), -6 * math.sin(source), 0.))
    steps, stages, indices = {}, [], []
    last_fix, pad = flight.scenario["waypoints"][-2:]
    dn, de = pad["north_m"] - last_fix["north_m"], pad["east_m"] - last_fix["east_m"]
    final_leg_length = math.hypot(dn, de)
    try:
        assert flight.step(.04)["time_s"] == 0
        flight.action("takeoff")
        for _ in range(15500):
            s = flight.step(.04)
            phase, index = s["mission"]["test_phase"], s["mission"]["index"]
            if not stages or phase != stages[-1]:
                stages.append(phase)
                steps[phase] = s["time_s"]
            if not indices or index != indices[-1]:
                indices.append(index)
            rates = s["vdt"]["rates_deg_s"]
            assert all(map(math.isfinite, rates))
            if phase == "depart_wait":
                assert s["grounded"] and not any(d["target_thrust_n"] for d in s["vdt"]["drives"])
            if phase == "route_cruise":
                assert 66 < s["altitude_m"] < 80 and abs(s["roll_deg"]) < 22
            if phase in ("recover", "pad_approach", "arrival_hover", "land"):
                past_pad = ((s["north_m"] - pad["north_m"]) * dn + (s["east_m"] - pad["east_m"]) * de) / final_leg_length
                assert past_pad < flight.site["pad_radius_m"]
            if phase == "pad_approach":
                assert abs(rates[1]) < 10.0
            if phase in ("failed", "complete"):
                break
        assert stages == ["depart_wait", "climb", "depart_hover", "conversion", "route_cruise", "recover", "pad_approach",
                          "arrival_hover", "land", "arrive_wait", "complete"], (stages, s["mission"])
        assert indices == [0, 1, 2, 3]
        assert steps["climb"] - steps["depart_wait"] >= 5.95
        assert steps["land"] - steps["arrival_hover"] >= 7.95
        assert steps["complete"] - steps["arrive_wait"] >= 9.95
        assert s["phase"] == "ready" and s["grounded"] and s["mission"]["metrics"]["parked_pad_error_m"] < 1
        assert max(map(abs, rates)) < 1 and not any(d["target_thrust_n"] for d in s["vdt"]["drives"])
        gps = s["sensors"]["gps"]
        assert (gps["latitude_deg"], gps["longitude_deg"]) == pytest.approx((37.512246, 127.07181), abs=.000025, rel=0)
        with pytest.raises(ValueError, match="출발 패드"):
            flight.action("takeoff")
    finally:
        flight.close()


@pytest.mark.skipif(not available(), reason="optional local KFDS binding")
@pytest.mark.parametrize("model_id", PROFILES)
def test_original_inverter_readouts_serialize_for_the_dashboard(model_id):
    flight = flight_for(model_id, "seoul_route", "kfds")
    try:
        state = flight.snapshot()
        json.dumps(state, allow_nan=False)
        for drive, telemetry in zip(flight.runtime.drives, state["vdt"]["drives"]):
            for signal in ("voltage-loss", "voltage-input", "PWM"):
                assert (drive.inverter + signal in flight.runtime.catalog) == (model_id == "kp2c_v21")
            if model_id == "kp2a_v04":
                assert telemetry["inverter_drop_v"] is None
            else:
                assert math.isfinite(telemetry["inverter_drop_v"])
    finally:
        flight.close()


@pytest.mark.parametrize("engine", ["python", KFDS])
@pytest.mark.parametrize("model,scenario", [("kp2c_v21", "seoul_turn_90"), ("kp2a_v04", "seoul_turn_135")])
def test_seoul_turn_geometry_is_flown_between_the_gates(model, scenario, engine):
    bearing = math.radians(160)
    flight = flight_for(model, scenario, engine, (-6 * math.cos(bearing), -6 * math.sin(bearing), 0.))
    points = flight.scenario["waypoints"]
    arcs = {i: p["arc"] for i, p in enumerate(points) if "arc" in p}
    tracks, radial = {}, {i: [] for i in arcs}
    active = None
    try:
        assert len(flight.scenario["ground_track"]) > 60 and points[-1]["id"] == "VP002"
        flight.action("takeoff")
        for _ in range(22000):
            state = flight.step(.04)
            phase, index = state["mission"]["test_phase"], state["mission"]["index"]
            course = math.degrees(math.atan2(state["east_mps"], state["north_mps"]))
            if active is not None:
                tracks[active] += math.remainder(course - previous_course, 360)
            active = index if phase == "route_cruise" and index in arcs else None
            if active is not None:
                arc = arcs[active]
                tracks.setdefault(active, 0.)
                radius = math.hypot(state["north_m"] - arc["north_m"], state["east_m"] - arc["east_m"])
                radial[active].append(abs(radius - arc["radius_m"]))
                assert state["flight_regime"] == "cruise" and not state["grounded"]
                assert abs(state["altitude_m"] - 72) < 3
                if model == "kp2a_v04":
                    assert max(map(abs, state["vdt"]["surface_deg"][1:])) < 22.9
            previous_course = course
            if phase in ("failed", "complete"):
                break
        assert phase == "complete" and state["grounded"] and state["mission"]["metrics"]["parked_pad_error_m"] < 1
        assert set(tracks) == set(arcs)
        for i, arc in arcs.items():
            assert abs(tracks[i] - arc["sweep_deg"]) <= 10
            errors = sorted(radial[i])
            assert errors[math.ceil(.95 * len(errors)) - 1] <= .1 * arc["radius_m"]
    finally:
        flight.close()


@pytest.mark.parametrize("engine", ["python", KFDS])
@pytest.mark.parametrize("wind_speed,wind_from,scenario", [
    (3., 160., "seoul_turn_90"), (6., 160., "seoul_turn_135"), (6., 180., "seoul_turn_90"),
    (6., 180., "seoul_turn_135"),
])
def test_mini_turns_take_off_and_remain_on_the_pad_in_veering_wind(engine, wind_speed, wind_from, scenario):
    angle = math.radians(wind_from)
    wind = (-wind_speed * math.cos(angle), -wind_speed * math.sin(angle), 0.)
    flight = flight_for("kp2c_v21", scenario, engine, wind, wind_profile="veer")
    pad = flight.scenario["waypoints"][-1]
    stages = []
    first_contact = None
    previous = flight.snapshot()
    try:
        flight.action("takeoff")
        for _ in range(22500):
            state = flight.step(.04)
            phase = state["mission"]["test_phase"]
            if not stages or stages[-1] != phase:
                stages.append(phase)
            if engine == "python":
                assert state["vdt"]["battery"]["enabled"]
            if phase in ("land", "arrive_wait") and state["grounded"] and not previous["grounded"] and first_contact is None:
                first_contact = math.hypot(state["north_m"] - pad["north_m"], state["east_m"] - pad["east_m"])
                # Use the last airborne velocity, before the gear arrests the descent.
                assert abs(previous["climb_mps"]) < .5
            if phase in ("complete", "failed"):
                break
            previous = state
        assert stages == ["depart_wait", "climb", "depart_hover", "conversion", "route_cruise", "recover",
                          "pad_approach", "arrival_hover", "land", "arrive_wait", "complete"]
        assert first_contact is not None and first_contact < 1.
        assert state["mission"]["metrics"]["parked_pad_error_m"] < 1.
        for _ in range(1200):
            state = flight.step(.04)
            assert state["grounded"]
            assert math.hypot(state["north_m"] - pad["north_m"], state["east_m"] - pad["east_m"]) < 1.
            assert not any(drive["target_thrust_n"] for drive in state["vdt"]["drives"])
    finally:
        flight.close()


@pytest.mark.parametrize("scenario", ["seoul_turn_90", "seoul_turn_135"])
def test_turn_course_builds_airspeed_upwind_before_a_tailwind_leg(scenario):
    wind = (-9. * math.cos(math.radians(270.)), 9., 0.)
    flight = flight_for("kp2c_v21", scenario, wind=wind, wind_profile="gust")
    try:
        flight.action("takeoff")
        held = []
        for _ in range(23000):
            state = flight.step(.04)
            phase = state["mission"]["test_phase"]
            if phase == "depart_hover":
                held.append(state["heading_deg"])
            if phase in ("complete", "failed"):
                break
        assert len(held) >= 149 and max(abs(angle - 270.) for angle in held[-148:]) < 3.
        assert phase == "complete" and state["grounded"]
        assert flight.metrics["parked_pad_error_m"] < 1.
        assert state["battery_pct"] > 10.
    finally:
        flight.close()


def test_seoul_standby_pause_and_cancel_release_the_script():
    flight = flight_for("kp2c_v21", "seoul_route")
    try:
        flight.action("takeoff")
        t = flight.step(.04)["time_s"]
        flight.action("pause")
        assert flight.step(.2)["time_s"] == t
        flight.action("pause")
        flight.action("land")
        s = flight.step(.04)
        assert s["phase"] == "ready" and s["mission"]["test_phase"] == "manual" and not s["mission"]["complete"]
    finally:
        flight.close()


@pytest.mark.parametrize("model_id", PROFILES)
@pytest.mark.parametrize("engine", ["python", KFDS])
@pytest.mark.parametrize("wind", [(0.0, 0.0, 0.0), (0.0, 3.0, 0.0)], ids=["calm", "wind"])
@pytest.mark.parametrize("scenario", ["conversion", "step"])
def test_complete_flight(model_id, engine, wind, scenario):
    flight = flight_for(model_id, scenario, engine, wind)
    try:
        initial = flight.snapshot()
        assert initial["sensors"]["gps"]["latitude_deg"] == pytest.approx(37.5, abs=0.00001)
        assert initial["sensors"]["gps"]["geocentric_latitude_deg"] < 37.4
        assert initial["vdt"]["powertrain"] == engine
        assert initial["airspeed_mps"] == pytest.approx(math.hypot(*wind), abs=0.12)
        flight.action("watch", ["aero/alpha-deg", "gear/wow"])
        flight.action("takeoff")
        stages = []
        for frame in range(5500):
            state = flight.step(0.04)
            stage = state["mission"]["test_phase"]
            if not stages or stage != stages[-1]:
                stages.append(stage)
            if frame % 75 == 0:
                json.dumps(state, allow_nan=False)
                assert state["vdt"]["raw"]["aero/alpha-deg"] == state["vdt"]["aero"]["alpha_deg"]
                assert -35 < state["pitch_deg"] < 35 and abs(state["roll_deg"]) < 30
                if stage in ("conversion", "cruise", "step"):
                    assert state["altitude_m"] > flight.profile["takeoff_height_m"] * 0.65
            if stage in ("complete", "failed"):
                break
        middle = ["conversion", "cruise"] if scenario == "conversion" else ["step"]
        assert stages == ["climb", "hover", *middle, "recover", "land", "complete"], (
            model_id,
            engine,
            wind,
            stages,
            state["time_s"],
        )
        assert state["grounded"] and state["phase"] == "ready" and state["mission"]["complete"]
        assert state["altitude_m"] < 0.12 and abs(state["climb_mps"]) < 0.25
        assert 10 < state["battery_pct"] < initial["battery_pct"] and state["vdt"]["battery"]["energy_wh"] > 0
        metrics = state["mission"]["metrics"]
        if scenario == "conversion":
            assert metrics["cruise_airspeed_mps"] == pytest.approx(flight.profile["speed_mps"], rel=0.05)
            assert metrics["cruise_tilt_deg"] < 3 and 0.60 < metrics["wing_load_fraction"] < 1.3
        else:
            assert 0.2 < metrics["rise_90_s"] < 2.4 and 0.9 < metrics["peak_climb_mps"] < 1.3
            assert metrics["integrated_abs_error_m"] < 2
    finally:
        flight.close()


@pytest.mark.skipif(not available(), reason="optional local KFDS binding")
def test_first_visitor_can_choose_kfds_before_a_parallel_python_flight():
    # A clean interpreter is essential. Other scenarios may already have imported stock JSBSim.
    code = """
from communication.python.vdt_kfds import original_exec
from communication.python.vdt_control import VdtSimpleFlight
from engine.runtime.vdt_kp2 import Kp2Runtime
original = Kp2Runtime('kp2a_v04', VdtSimpleFlight, original_fdm=original_exec())
stock = Kp2Runtime('kp2c_v21', VdtSimpleFlight)
try:
    assert type(original.fdm) is not type(stock.fdm)
    assert 'propulsion/battery/soc' in original.catalog and 'propulsion/battery/soc' not in stock.catalog
    assert original.step(0, 0, 1, 0, .04)['time_s'] == .04
    assert stock.step(0, 0, 1, 0, .04)['time_s'] == .04
finally:
    original.close()
    stock.close()
"""
    subprocess.run([sys.executable, "-c", code], cwd=ROOT, check=True)


@pytest.mark.parametrize("model_id", PROFILES)
@pytest.mark.parametrize("engine", ["python", KFDS])
def test_change_manual_mode_in_crosswind_cruise(model_id, engine):
    flight = flight_for(model_id, "free", engine, wind=(0.0, 3.0, 0.0))
    speed = flight.profile["speed_mps"]
    try:
        state = enter_manual_cruise(flight, "normal")
        before = state["heading_deg"]
        for mode in ("cinema", "sport"):
            flight.action("mode", mode)
            flight.set_input({"forward": 1.0, "right": 1.0})
            for _ in range(100):
                state = flight.step(0.04)
                assert state["phase"] == "flying" and state["altitude_m"] > 5
                assert abs(state["roll_deg"]) < 42
            control = state["vdt"]["control"]
            assert state["mode"] == mode
            # The heading advances between the 40 ms pilot input and the 20 ms control update.
            expected_speed = speed + flight.profile["handling"][mode]["speed_up_mps"]
            assert control["speed_ref_mps"] == pytest.approx(expected_speed, abs=0.01)
        assert (state["heading_deg"] - before + 180) % 360 - 180 > 5
        assert state["roll_deg"] > 8
        flight.action("mode", "normal")
        flight.clear_input()
        for _ in range(350):
            state = flight.step(0.04)
        assert state["flight_regime"] == "cruise" and state["phase"] == "flying"
        assert abs(state["roll_deg"]) < 6 and abs(state["climb_mps"]) < 0.65
        assert state["airspeed_mps"] == pytest.approx(speed, rel=0.075)
    finally:
        flight.close()


@pytest.mark.parametrize("model_id", PROFILES)
@pytest.mark.parametrize("engine", ["python", KFDS])
@pytest.mark.parametrize("direction", [-1, 1], ids=["west-wind-left-turn", "east-wind-right-turn"])
def test_lateral_stability_through_conversion_and_turn_release(model_id, engine, direction):
    flight = flight_for(model_id, "free", engine, wind=(0.0, direction * 3.0, 0.0))
    try:
        flight.action("takeoff")
        for _ in range(650):
            state = flight.step(0.04)
            if state["phase"] == "flying":
                break
        assert state["phase"] == "flying"
        # Reproduce the pilot accelerating in hover, releasing W, then pressing T.
        flight.set_input({"forward": 1.0})
        for _ in range(215 if model_id == "kp2a_v04" else 65):
            flight.step(0.04)
        flight.clear_input()
        for _ in range(12):
            flight.step(0.04)
        flight.action("cruise", True)
        transition_bank = []
        for frame in range(1, 1526):
            state = flight.step(0.04)
            assert state["phase"] == "flying" and state["altitude_m"] > 5
            if 75 <= frame <= 450:  # 3–18 s after the conversion request
                transition_bank.append(state["roll_deg"])
                assert abs(state["vdt"]["rates_deg_s"][2]) < 4.0
        assert max(transition_bank) - min(transition_bank) < 2.5
        assert state["flight_regime"] == "cruise" and min(state["vdt"]["tilt_from_vertical_deg"]) > 87

        start_heading = state["heading_deg"]
        flight.set_input({"right": 0.75 * direction})
        for _ in range(100):
            flight.step(0.04)
        flight.clear_input()
        settled_bank, settled_slip = [], []
        for frame in range(1, 501):
            state = flight.step(0.04)
            if frame >= 250:  # Observe a full ten seconds after the initial recovery.
                settled_bank.append(state["roll_deg"])
                settled_slip.append(state["vdt"]["aero"]["beta_deg"])
                assert abs(state["vdt"]["rates_deg_s"][2]) < 2.2
        assert max(settled_bank) - min(settled_bank) < 0.9
        assert max(settled_slip) - min(settled_slip) < 1.3
        heading_change = (state["heading_deg"] - start_heading + 180) % 360 - 180
        assert 5 < direction * heading_change < 50
        assert state["flight_regime"] == "cruise" and state["phase"] == "flying"
        assert state["airspeed_mps"] == pytest.approx(flight.profile["speed_mps"], rel=0.075)
    finally:
        flight.close()


def test_tuning_manual_tilt_pause_and_session_isolation():
    flight = flight_for("kp2c_v21", "free")
    second = flight_for("kp2c_v21", "free")
    try:
        flight.action("tune", {"damping": 1.1})
        with pytest.raises(ValueError):
            flight.action("tune", {"damping": 1.15, "vertical_gain": float("nan")})
        assert flight.runtime.controller.gains["damping"] == 1.1
        assert second.runtime.controller.gains["damping"] == second.instruments()["defaults"]["damping"]
        with pytest.raises(ValueError):
            flight.action("watch", ["fcs/throttle-cmd-norm[0]", "absent_signal"])
        assert flight.runtime.raw_keys == ()
        with pytest.raises(ValueError):
            flight.action("tilt", 15.0)
        flight.action("takeoff")
        for _ in range(240):
            s = flight.step(0.04)
        assert s["phase"] == "flying"
        flight.action("pause")
        assert flight.step(0.04)["time_s"] == s["time_s"]
        with pytest.raises(ValueError):
            flight.action("tilt", 10)
        flight.action("pause")
        flight.action("tilt", 15)
        flight.set_input({"forward": 0.35, "yaw": 0.1})
        for _ in range(60):
            s = flight.step(0.04)
        assert s["vdt"]["tilt_from_vertical_deg"] == pytest.approx([15, 15], abs=0.3)
        assert math.hypot(s["north_mps"], s["east_mps"]) > 0.3
        flight.action("tilt", None)
        flight.clear_input()
        before = second.snapshot()
        assert before["time_s"] == 0 and before["grounded"] and max(before["rotors_rpm"]) == 0
        flight.action("land")
        for _ in range(750):
            s = flight.step(0.04)
            if s["grounded"]:
                break
        assert s["grounded"] and s["vdt"]["control"]["manual_tilt_deg"] is None
    finally:
        flight.close()
        second.close()


def test_original_moment_profile_and_failure_are_observable():
    flight = flight_for("kp2a_v04", "conversion", aero_setup="source")
    try:
        m = definition("kp2a_v04")
        assert m.tables["Cm"](0, 0) == pytest.approx(-0.855, abs=0.01)
        assert m.tables["CL"](0, 0) == pytest.approx(0.408, abs=0.01)
        assert flight.snapshot()["vdt"]["reference_shift_chords"] == 0
        flight.action("takeoff")
        for _ in range(6000):
            state = flight.step(0.04)
            if state["mission"]["test_phase"] in ("failed", "complete"):
                break
        assert state["mission"]["test_phase"] == "failed" and not state["mission"]["complete"]
        assert state["mission"]["failure_reason"] in {"unexpected_ground", "phase_timeout", "collision"}
    finally:
        flight.close()


def test_web_entry_telemetry_and_invalid_selection(tmp_path):
    app = FastAPI()
    app.include_router(drone_router(ROOT, tmp_path))
    with TestClient(app) as client:
        config = client.get("/api/v1/drone/config?family=vdt").json()
        assert [m["id"] for m in config["models"]] == list(PROFILES)
        assert config["kfds_available"] == available()
        start = dict(type="start", family="vdt", model="kp2c_v21", scenario="free")
        with client.websocket_connect("/api/v1/drone/flight") as ws:
            ws.send_json(dict(start, powertrain="missing"))
            assert ws.receive_json()["type"] == "error"
        with client.websocket_connect("/api/v1/drone/flight") as ws:
            ws.send_json(start)
            ready = ws.receive_json()
            assert ready["type"] == "ready" and ready["state"]["vdt"]["powertrain"] == "python"
            assert ready["instruments"]["physics_step_s"] == 0.004
            assert "aero/alpha-deg" in ready["instruments"]["properties"]
            ws.send_json(dict(type="action", action="watch", value=["invalid"]))
            for _ in range(12):
                if (packet := ws.receive_json())["type"] == "notice":
                    break
            assert packet["type"] == "notice"
            ws.send_json(dict(type="action", action="watch", value=["gear/wow"]))
            for _ in range(12):
                packet = ws.receive_json()
                if packet.get("state", {}).get("vdt", {}).get("raw"):
                    break
            assert packet["state"]["vdt"]["raw"] == {"gear/wow": 1.0}
    manifests = list(tmp_path.glob("logs/runs/*/manifest.json"))
    assert sorted(json.loads(p.read_text(encoding="utf-8"))["status"] for p in manifests) == [
        "completed",
        "failed",
    ]


def enter_manual_cruise(flight, mode):
    flight.action("mode", mode)
    flight.action("takeoff")
    for _ in range(1500):
        state = flight.step(0.04)
        if state["phase"] == "flying":
            break
    assert state["phase"] == "flying"
    flight.action("cruise", True)
    level_frames = 0
    for _ in range(4500):
        state = flight.step(0.04)
        assert not state["grounded"]
        level = state["flight_regime"] == "cruise" and abs(state["airspeed_mps"] - flight.profile["speed_mps"]) < 2
        level_frames = level_frames + 1 if level else 0
        if level_frames == 120:
            return state
    pytest.fail("Failed to settle at cruise speed")


@pytest.mark.parametrize("model_id", PROFILES)
@pytest.mark.parametrize("profile", ["nacelle", "pitch", "attitude", "climb", "path", "staged", "short_stop"])
def test_selected_transition_profiles_fly_both_ways(model_id, profile):
    flight = flight_for(model_id, "free")
    try:
        departure = profile if profile != "short_stop" else "nacelle"
        flight.action("transition_mode", dict(direction="forward", mode=departure))
        flight.action("transition_mode", dict(direction="reverse", mode=profile))
        flight.action("takeoff")
        for _ in range(2200):
            takeoff = flight.step(.04)
            if takeoff["phase"] == "flying":
                break
        else:
            pytest.fail("Takeoff did not reach the hover")
        flight.action("cruise", True)
        hold_seconds = 0.
        steady = 0
        for i in range(3500):
            state = flight.step(.04)
            transition = state["vdt"]["control"]["transition"]
            assert state["phase"] == "flying" and not state["grounded"]
            if i == 10:
                assert transition["active"] == departure and transition["direction"] == "forward"
                if departure == "pitch":
                    assert transition["stage"] == "pitch_lead" and max(state["vdt"]["tilt_from_vertical_deg"]) < .1
                if departure == "nacelle":
                    assert min(state["vdt"]["tilt_from_vertical_deg"]) > 1.
            hold_seconds += .04 * (transition["stage"] == "hold")
            level = (state["flight_regime"] == "cruise" and state["airspeed_mps"] >= .95 * flight.cruise_mps()
                     and abs(state["climb_mps"]) < .5 and transition["active"] is None)
            steady = steady + 1 if level else 0
            if steady == 55:
                break
        else:
            pytest.fail(f"{departure} did not settle in cruise")
        entry = state["altitude_m"]
        if departure in ("climb", "path"):
            assert entry > takeoff["altitude_m"] + 2.
        if departure == "staged":
            assert hold_seconds >= 3.9
        flight.action("cruise", False)
        hold_seconds = 0.
        for i in range(3800):
            state = flight.step(.04)
            transition = state["vdt"]["control"]["transition"]
            assert state["phase"] == "flying" and not state["grounded"]
            if i == 5:
                assert transition["active"] == profile and transition["direction"] == "reverse"
                flight.action("transition_mode", dict(direction="reverse", mode="auto"))
            if i == 6:
                assert transition["reverse"] == "auto" and transition["active"] == profile
            if profile != "path":
                assert state["altitude_m"] > entry - 2.
            hold_seconds += .04 * (transition["stage"] == "hold")
            if (state["flight_regime"] == "hover" and transition["active"] is None
                    and math.hypot(state["north_mps"], state["east_mps"]) < .65):
                break
        else:
            pytest.fail(f"{profile} did not reach a stopped hover")
        if profile == "path":
            assert state["altitude_m"] < entry - 2.
        elif profile == "climb":
            assert state["altitude_m"] > entry + 2.
        elif profile == "staged":
            assert hold_seconds >= 3.9
        else:
            assert abs(state["altitude_m"] - entry) < 2.
    finally:
        flight.close()


@pytest.mark.parametrize("model,mode", [("kp2a_v04", "auto"), ("kp2c_v21", "nacelle")])
def test_conversion_attitude_and_surface_handover_in_veering_wind(model, mode):
    flight = flight_for(model, "free", wind=(0., 6., 0.), wind_profile="veer")
    try:
        flight.action("mode", "normal")
        flight.action("transition_mode", {"direction": "forward", "mode": mode})
        flight.action("takeoff")
        for _ in range(1500):
            start = flight.step(.04)
            if start["phase"] == "flying":
                break
        assert start["phase"] == "flying"
        flight.action("cruise", True)
        previous = start
        peak = [0., 0., 0.]
        separation = 0.
        for _ in range(3000):
            state = flight.step(.04)
            vdt, last = state["vdt"], previous["vdt"]
            left, right = vdt["tilt_from_vertical_deg"]
            assert 0. <= min(left, right) <= max(left, right) <= 90.
            separation = max(separation, abs(left - right))
            peak = [max(old, abs(rate)) for old, rate in zip(peak, vdt["rates_deg_s"])]
            hinge_steps = [abs(a - b) for a, b in zip((left, right), last["tilt_from_vertical_deg"])]
            assert max(hinge_steps) <= .04 * PROFILES[model]["tilt_rate_deg_s"] + 1e-5
            assert state["altitude_m"] > start["altitude_m"] - 2.
            previous = state
            if min(left, right) > 89.8 and state["airspeed_mps"] > .95 * flight.cruise_mps():
                break
        else:
            pytest.fail("Did not reach cruise")
        if model == "kp2a_v04":
            assert peak[1] < 7.
        else:
            assert peak[0] < 23. and peak[2] < 25.
            assert 2. < separation <= 18.01
        flight.action("cruise", False)
        previous = state
        for _ in range(3500):
            state = flight.step(.04)
            if state["front_tilt_deg"] < 89. or math.hypot(state["north_mps"], state["east_mps"]) > 7.:
                positions = zip(state["vdt"]["surface_deg"], previous["vdt"]["surface_deg"])
                assert max(abs(a - b) for a, b in positions) <= 3.01
            previous = state
            if min(state["vdt"]["tilt_from_vertical_deg"]) < .1 and math.hypot(state["north_mps"], state["east_mps"]) < .5:
                break
        else:
            pytest.fail("Did not recover hover")
        assert max(state["vdt"]["tilt_from_vertical_deg"]) < .1
        assert state["phase"] == "flying"
    finally:
        flight.close()


def test_arrival_hover_recaptures_clearance_after_a_downdraft():
    flight = flight_for("kp2c_v21", "seoul_turn_135", wind=(0., 6., 0.), wind_profile="veer")
    try:
        pad = flight.scenario["waypoints"][-1]
        flight.action("transition_mode", dict(direction="reverse", mode="climb"))
        flight.step(.04)
        put(flight, pad["north_m"], pad["east_m"], 6.5)
        flight._continue_at("arrival_hover", len(flight.scenario["waypoints"]) - 1)
        heights = [flight.step(.04)["altitude_m"] for _ in range(75)]
        assert flight.test_phase == "arrival_hover"
        assert 5. < min(heights) and max(heights) < 8.
    finally:
        flight.close()


def test_descending_approach_keeps_its_height_reference_across_reconversion():
    flight = flight_for("kp2c_v21", "seoul_turn_135", wind=(0., 6., 0.), wind_profile="veer")
    try:
        pad = flight.scenario["waypoints"][-1]
        flight.action("transition_mode", dict(direction="reverse", mode="path"))
        flight.action("takeoff")
        flight.step(.04)
        put(flight, pad["north_m"] + 74., pad["east_m"], 21.7, north_mps=-10.)
        flight._continue_at("route_cruise", len(flight.scenario["waypoints"]) - 1)
        flight.step(.04)
        assert flight.test_phase == "recover"
        at_handover = flight.transition.route_height
        assert at_handover == pytest.approx(16.8 + .065 * 74., abs=.1)
        flight.step(.04)
        assert flight.transition.route_height == pytest.approx(at_handover, abs=.1)
    finally:
        flight.close()


@pytest.mark.parametrize("engine", ["python", KFDS])
@pytest.mark.parametrize("model_id", PROFILES)
def test_manual_cruise_pedals_and_roll_stick_have_independent_surface_authority(model_id, engine):
    flight = flight_for(model_id, "free", engine)
    try:
        enter_manual_cruise(flight, "normal")
        for pedal, stick in ((-1, 0), (1, 0), (0, -1), (0, 1), (-1, 1), (1, -1)):
            flight.set_input({"yaw": pedal, "right": stick})
            frames = [flight.step(.04) for _ in range(100)]
            control = frames[-1]["vdt"]["control"]
            surfaces = [s["vdt"]["surface_deg"] for s in frames]
            for s in frames:
                front_r, aft_l, front_l, aft_r = s["vdt"]["control"]["rotor_fraction"]
                assert (front_r, aft_l) == pytest.approx((front_l, aft_r), abs=1e-9)
            if pedal:
                assert -pedal * control["sideslip_ref_deg"] > 1
                assert max(pedal * (right - left) / 2 for _, left, right in surfaces) > 1
                assert -pedal * frames[-1]["vdt"]["aero"]["beta_deg"] > 1
            else:
                assert control["sideslip_ref_deg"] == 0
            if stick:
                assert stick * control["roll_ref_deg"] > 10
                assert stick * frames[-1]["roll_deg"] > 10
                assert max(-stick * ail for ail, _, _ in surfaces) > 1
            else:
                assert all(abs(s["vdt"]["control"]["roll_ref_deg"]) < .01 for s in frames)
                assert max(abs(s["roll_deg"]) for s in frames) < 1
                assert max(pedal * s["vdt"]["rates_deg_s"][2] for s in frames) > 1
            assert all(s["flight_regime"] == "cruise" and not s["grounded"] for s in frames)
            assert all(abs(a) <= 20 and max(abs(l), abs(r)) <= 23 for a, l, r in surfaces)
            if pedal and stick:
                # Release just the roll stick on one pass and just the pedal on the other.
                flight.set_input({"yaw": pedal} if stick > 0 else {"right": stick})
                for _ in range(75):
                    released = flight.step(.04)["vdt"]["control"]
                if stick > 0:
                    assert abs(released["roll_ref_deg"]) < .01 and -pedal * released["sideslip_ref_deg"] > 1
                else:
                    assert stick * released["roll_ref_deg"] > 10 and released["sideslip_ref_deg"] == 0
            flight.clear_input()
            for _ in range(375):
                level = flight.step(.04)
            assert level["vdt"]["control"]["sideslip_ref_deg"] == 0
            assert abs(level["vdt"]["control"]["roll_ref_deg"]) < .01
            assert abs(level["roll_deg"]) < 1
            assert max(abs(r) for r in level["vdt"]["rates_deg_s"]) < 1
        flight.set_input({"yaw": 1})
        flight.action("mode", "sport")
        assert flight.step(.04)["vdt"]["control"]["sideslip_ref_deg"] < -6
        flight.action("cruise", False)
        assert flight.step(.04)["vdt"]["control"]["sideslip_ref_deg"] is None
    finally:
        flight.close()


@pytest.mark.parametrize("model_id", PROFILES)
@pytest.mark.parametrize("engine", ["python", KFDS])
def test_rear_drives_coast_in_fixed_wing_and_restart_on_return(model_id, engine):
    flight = flight_for(model_id, "free", engine)
    try:
        state = enter_manual_cruise(flight, "normal")
        rear_at_cut = [state["vdt"]["drives"][i]["rpm"] for i in (1, 3)]
        for _ in range(150):
            state = flight.step(.04)
            drives = state["vdt"]["drives"]
            assert min(state["vdt"]["tilt_from_vertical_deg"]) > 89.99
            assert all(drives[i]["electrical_w"] > 0 for i in (0, 2))
            for i in (1, 3):
                assert drives[i]["target_rpm"] == drives[i]["duty"] == 0
                assert abs(drives[i]["electrical_w"]) < 1e-7 and abs(drives[i]["shaft_w"]) < 1e-7
            assert state["rotors_rpm"][2:] == [drives[1]["rpm"], drives[3]["rpm"]]
        assert all(0 < end < start for end, start in zip(state["rotors_rpm"][2:], rear_at_cut))

        flight.action("cruise", False)
        for _ in range(50):  # The source keeps MC throttle at zero for the first two simulation seconds.
            state = flight.step(.04)
            assert all(state["vdt"]["drives"][i]["duty"] == 0 for i in (1, 3))
        rear_restarted = False
        for tick in range(1, 26):
            state = flight.step(.04)
            rear = [state["vdt"]["drives"][i] for i in (1, 3)]
            assert all(d["duty"] <= tick * .04 + 1e-6 for d in rear)
            rear_restarted |= all(d["duty"] > 0 for d in rear)
        assert rear_restarted
    finally:
        flight.close()


@pytest.mark.parametrize("model_id", PROFILES)
@pytest.mark.parametrize("engine", ["python", KFDS])
def test_level_cruise_to_manual_hover_holds_height_through_braking(model_id, engine):
    flight = flight_for(model_id, "free", engine, wind=(0., 6., 0.))
    try:
        cruise = enter_manual_cruise(flight, "normal")
        flight.action("cruise", False)
        stable_ticks = 0
        for _ in range(2100):
            state = flight.step(0.04)
            assert state["phase"] == "flying" and not state["grounded"]
            assert abs(state["altitude_m"] - cruise["altitude_m"]) < 2
            speed = math.hypot(state["north_mps"], state["east_mps"])
            upright = max(state["vdt"]["tilt_from_vertical_deg"]) < .1
            stable = upright and speed < .6 and abs(state["climb_mps"]) < .3
            stable_ticks = stable_ticks + 1 if stable else 0
            if stable_ticks >= 125 and state["flight_regime"] == "hover" and speed < .35:
                break
        else:
            pytest.fail("Reverse conversion did not reach a stationary hover")
        # Include the five-second settle window. Sharing the 1.25 m/s² hover acceleration
        # cap through the full-size aircraft's return used to take over a minute.
        assert state["time_s"] - cruise["time_s"] < (55. if model_id == "kp2a_v04" else 26.)
    finally:
        flight.close()


@pytest.mark.parametrize("model_id", PROFILES)
@pytest.mark.parametrize("engine", ["python", KFDS])
def test_new_pilot_input_recovers_manual_hover_during_landing(model_id, engine):
    flight = flight_for(model_id, "free", engine, wind=(0.0, 6.0, 0.0))
    try:
        cruise = enter_manual_cruise(flight, "normal")
        flight.set_input({"forward": 1})
        flight.action("land")
        # Repeated packets from a key held before the landing request must not cancel it.
        for _ in range(4):
            flight.set_input({"forward": 1})
            assert flight.step(0.04)["phase"] == "landing"
        flight.set_input({})
        for _ in range(1800):
            state = flight.step(0.04)
            assert state["phase"] == "landing" and not state["grounded"]
            assert abs(state["altitude_m"] - cruise["altitude_m"]) < 2
            if state["climb_mps"] < -0.8 and state["vdt"]["control"]["climb_ref_mps"] < -1:
                break
        else:
            pytest.fail("Automatic landing never established a descent")
        height = state["altitude_m"]
        flight.set_input({"climb": 1})
        state = flight.step(0.04)
        assert state["phase"] == "flying" and not state["cruise_requested"]
        for _ in range(100):
            state = flight.step(0.04)
        assert state["climb_mps"] > 1 and state["altitude_m"] > height + 1
        flight.set_input({})
        for _ in range(180):
            state = flight.step(0.04)
        assert state["phase"] == "flying" and state["flight_regime"] == "hover"
        assert abs(state["climb_mps"]) < 0.15
        flight.action("land")
        for _ in range(1800):
            state = flight.step(0.04)
            if state["altitude_m"] <= 2:
                break
        assert 1.8 < state["altitude_m"] <= 2 and state["phase"] == "landing"
        flight.action("cancel_assist")
        for _ in range(150):
            state = flight.step(0.04)
            assert state["phase"] == "flying" and state["altitude_m"] > 1
        assert abs(state["climb_mps"]) < 0.15
        flight.action("land")
        flight.battery_pct = 4
        flight.set_input({"right": 1})
        assert flight.phase == "landing"
    finally:
        flight.close()


@pytest.mark.parametrize("model_id", PROFILES)
@pytest.mark.parametrize("engine", ["python", KFDS])
def test_survey_turn_reversals_hold_level_cruise(model_id, engine):
    # Approximately 4 m/s perpendicular to the departure heading of 250 degrees.
    flight = flight_for(model_id, "free", engine, wind=(3.76, -1.37, 0.0))
    try:
        state = enter_manual_cruise(flight, "sport")
        altitude = state["altitude_m"]
        speed = flight.profile["speed_mps"]
        initial_heading = previous_heading = state["heading_deg"]
        sweeps = []
        for steering, frames in ((0.8, 300), (-0.8, 600), (0.8, 300), (0.0, 350)):
            flight.set_input({"right": steering})
            sweep = 0.0
            for _ in range(frames):
                state = flight.step(0.04)
                assert state["flight_regime"] == "cruise" and not state["grounded"]
                assert abs(state["altitude_m"] - altitude) < 2.0
                assert abs(state["airspeed_mps"] - speed) < 0.065 * speed
                assert abs(state["vdt"]["rates_deg_s"][0]) < 30.0
                assert abs(state["vdt"]["aero"]["beta_deg"]) < 3.5
                sweep += math.remainder(state["heading_deg"] - previous_heading, 360)
                previous_heading = state["heading_deg"]
            sweeps.append(sweep)
        minimum_sweep = 35 if model_id == "kp2a_v04" else 80
        assert sweeps[0] > minimum_sweep and sweeps[2] > minimum_sweep
        assert sweeps[1] < -2 * minimum_sweep
        assert abs(math.remainder(state["heading_deg"] - initial_heading, 360)) < 3
        assert abs(state["roll_deg"]) < 1 and abs(state["climb_mps"]) < 0.3
    finally:
        flight.close()


@pytest.mark.parametrize("model_id", PROFILES)
@pytest.mark.parametrize("engine", ["python", KFDS])
def test_inspection_returns_to_pad_in_strong_crosswind(model_id, engine):
    flight = flight_for(model_id, "free", engine, wind=(9.0, 0.0, 0.0))
    try:
        flight.action("mode", "cinema")
        flight.action("takeoff")
        for _ in range(700):
            if flight.step(0.04)["phase"] == "flying":
                break
        else:
            pytest.fail("No manual handover")
        for axes, frames in (({"forward": 0.24, "climb": 0.3}, 175), ({}, 250),
                             ({"yaw": 0.55}, 75), ({"right": -0.22}, 125), ({}, 250)):
            flight.set_input(axes)
            for _ in range(frames):
                state = flight.step(0.04)
                assert state["phase"] == "flying"
        assert state["distance_m"] > 5
        flight.action("return")
        approach_heading = None
        for _ in range(2500):
            state = flight.step(0.04)
            if state["phase"] == "return_descend" and 0.3 < state["altitude_m"] < 1.0:
                approach_heading = state["heading_deg"]
            if state["grounded"]:
                break
        assert approach_heading is not None and abs(math.remainder(approach_heading - 180, 360)) < 12
        assert state["phase"] == "ready" and state["grounded"]
        for frame in range(50):
            state = flight.step(0.04)
            if frame >= 25:
                assert state["grounded"] and math.hypot(state["north_mps"], state["east_mps"]) < 0.4
        assert state["distance_m"] < 0.5
    finally:
        flight.close()


@pytest.mark.parametrize("model_id", PROFILES)
@pytest.mark.parametrize("engine", ["python", KFDS])
def test_go_around_from_partial_hover_conversion(model_id, engine):
    flight = flight_for(model_id, "free", engine, wind=(3.76, -1.37, 0.0))
    try:
        cruise = enter_manual_cruise(flight, "normal")
        flight.set_input({"climb": -0.55, "forward": -0.6})
        minimum_climb_rate = 0.0
        for _ in range(200):
            state = flight.step(0.04)
            minimum_climb_rate = min(minimum_climb_rate, state["climb_mps"])
        # The approach slows as it nears the field's 4 m braking altitude.
        assert minimum_climb_rate < -0.5 and state["altitude_m"] < cruise["altitude_m"] - 3
        flight.clear_input()
        flight.action("cruise", False)
        for _ in range(200):
            state = flight.step(0.04)
            assert state["altitude_m"] > 4 and abs(state["vdt"]["rates_deg_s"][0]) < 18
            if max(state["vdt"]["tilt_from_vertical_deg"]) <= 50:
                break
        assert 48 < min(state["vdt"]["tilt_from_vertical_deg"]) <= 50
        height = state["altitude_m"]
        heading = state["heading_deg"]
        flight.action("cruise", True)
        flight.set_input({"climb": 0.85, "right": 0.55})
        for _ in range(175):
            state = flight.step(0.04)
            assert state["altitude_m"] > 4 and state["phase"] == "flying"
        assert state["altitude_m"] > height + 4
        assert math.remainder(state["heading_deg"] - heading, 360) > 10
        flight.clear_input()
        for _ in range(1800):
            state = flight.step(0.04)
            assert state["altitude_m"] > 4 and state["phase"] == "flying"
            if (min(state["vdt"]["tilt_from_vertical_deg"]) > 88
                    and abs(state["airspeed_mps"] - flight.profile["speed_mps"]) < 1.5
                    and abs(state["climb_mps"]) < 0.4):
                break
        else:
            pytest.fail("Go-around did not regain level cruise")
        flight.action("land")
        for _ in range(3300):
            state = flight.step(0.04)
            if state["grounded"]:
                break
        assert state["grounded"] and state["phase"] == "ready"
        for _ in range(35):
            state = flight.step(0.04)
        assert state["grounded"] and abs(state["climb_mps"]) < 0.25
    finally:
        flight.close()


@pytest.mark.parametrize("model_id", PROFILES)
@pytest.mark.parametrize("engine", ["python", KFDS])
@pytest.mark.parametrize("mode,min_pitch", [("normal", 8.0), ("sport", 13.0)])
def test_manual_cruise_pull_up_and_level_off(model_id, engine, mode, min_pitch):
    flight = flight_for(model_id, "free", engine)
    try:
        state = enter_manual_cruise(flight, mode)
        speed = flight.profile["speed_mps"]
        initial_height = state["altitude_m"]
        flight.set_input({"climb": 1})
        for _ in range(125):
            state = flight.step(0.04)
            assert state["front_tilt_deg"] < 3 and state["airspeed_mps"] > 0.8 * speed
        control = state["vdt"]["control"]
        assert min_pitch < control["pitch_ref_deg"] < 23
        assert min_pitch < state["pitch_deg"] < 24
        assert state["climb_mps"] > 0.1 * speed

        flight.clear_input()
        for frame in range(325):
            state = flight.step(0.04)
            assert state["front_tilt_deg"] < 3 and state["altitude_m"] > initial_height
            if model_id == "kp2a_v04" and mode == "sport" and frame >= 125:
                assert state["pitch_deg"] < 7, "Secondary pitch-up during level-off"
        assert abs(state["climb_mps"]) < 0.4 and abs(state["pitch_deg"]) < 5
        assert abs(state["vdt"]["control"]["climb_ref_mps"]) < 0.5
    finally:
        flight.close()


@pytest.mark.skipif(not available(), reason="optional local KFDS binding")
def test_full_scale_sport_sustained_descent_levels_off_before_the_ground():
    flight = flight_for("kp2a_v04", "free", "kfds")
    try:
        enter_manual_cruise(flight, "sport")
        flight.set_input({"climb": 1})
        for _ in range(1100):
            state = flight.step(0.04)
        assert state["altitude_m"] == pytest.approx(flight.ceiling_m, abs=0.5)
        flight.clear_input()
        for _ in range(200):
            flight.step(0.04)
        flight.set_input({"climb": -1})
        fastest_descent = 0.0
        for _ in range(1475):
            state = flight.step(0.04)
            fastest_descent = min(fastest_descent, state["climb_mps"])
            assert state["flight_regime"] == "cruise" and not state["grounded"]
            assert state["altitude_m"] > 3
        assert fastest_descent < -8
        assert state["altitude_m"] == pytest.approx(4.0, abs=0.5)
        assert abs(state["climb_mps"]) < 0.3
    finally:
        flight.close()


@pytest.mark.parametrize("model_id", PROFILES)
def test_original_source_vs_packaged_raw_dynamics(model_id, tmp_path):
    """Compare separate runs of the operator's binding, including the source numeric tables."""
    source_path = os.environ.get("AERODT_VDT_SOURCE")
    if not source_path or not available():
        pytest.skip("set AERODT_VDT_SOURCE to kfds_xml to compare the local reference")
    source = Path(source_path)
    import_models(source, tmp_path / "reimport")
    for path in (tmp_path / "reimport").rglob("*"):
        if path.is_file():
            packaged = (PACKAGE / path.relative_to(tmp_path / "reimport")).read_bytes()
            assert path.read_bytes() == packaged.replace(b"\r\n", b"\n")  # a checkout may have the line ends of Windows
    # The original model's external file/socket declarations are unnecessary for this comparison.
    baseline = tmp_path / "baseline"
    for name in ("engine", "systems"):
        shutil.copytree(source / name, baseline / name)
    rel = Path("aircraft") / model_id / (model_id + ".xml")
    tree = ET.parse(source / rel)
    for tag in ("input", "output"):
        for child in tree.findall(tag):
            tree.getroot().remove(child)
    (baseline / rel).parent.mkdir(parents=True)
    tree.write(baseline / rel, encoding="utf-8")

    def trace(root):
        f = original_exec()(str(root))
        f.set_debug_level(0)
        f.set_dt(0.001)
        f["vdt/reference-shift-chords"] = 0
        assert f.load_model(model_id)
        f["ic/lat-geod-deg"] = 37.5
        f["ic/h-agl-ft"] = 2500
        f["ic/u-fps"] = 15
        assert f.run_ic()
        result = []
        for i in range(1800):
            for j in range(4):
                f[f"fcs/throttle-cmd-norm[{j}]"] = 0.62 + 0.02 * j
            f["fcs/tilt-left-cmd-rad"] = 1.2
            f["fcs/tilt-right-cmd-rad"] = 1.24
            f["fcs/aileron-cmd-norm"] = 0.03
            f["fcs/left-ruddervator-cmd-norm"] = 0.05
            f["fcs/right-ruddervator-cmd-norm"] = -0.02
            assert f.run()
            if i % 200 == 199:
                result.extend(
                    f[k]
                    for k in (
                        "position/h-sl-ft",
                        "attitude/phi-rad",
                        "attitude/theta-rad",
                        "velocities/u-fps",
                        "aero/force/LIFT",
                        "moments/m-aero-lbsft",
                        "propulsion/engine/thrust-lbs",
                        "propulsion/engine[2]/propeller-rpm",
                        "propulsion/battery/current",
                        "propulsion/battery/soc",
                    )
                )
        return result

    assert trace(PACKAGE) == pytest.approx(trace(baseline), rel=1e-10, abs=1e-8)


@pytest.mark.parametrize("model_id", PROFILES)
@pytest.mark.parametrize("engine", ["python", KFDS])
def test_sport_max_tilt_reversal_cruise_and_hover(model_id, engine):
    flight = flight_for(model_id, "free", engine, (0.0, 3.0, 0.0))
    try:
        flight.action("mode", "sport")
        base_rate = flight.instruments()["defaults"]["tilt_rate_deg_s"]
        flight.action("tune", {"tilt_rate_deg_s": base_rate * 2})
        rate_bound = base_rate * 2 * flight.profile["handling"]["sport"]["tilt_rate_factor"]
        flight.action("takeoff")
        for _ in range(800):
            state = flight.step(0.08)
            if state["phase"] == "flying":
                break
        assert state["phase"] == "flying"
        start_height = state["altitude_m"]
        previous = state["vdt"]["tilt_from_vertical_deg"][0]
        # Reverse part way through the first conversion, then exercise both
        # physical stops under the same sustained cross-field wind.
        for command, stop_at in ((90, 35), (0, 0), (90, 90), (0, 0)):
            flight.action("tilt", command)
            assert flight.cruise_requested == (command == 90)
            limited = False
            for _ in range(1600):
                state = flight.step(0.08)
                left, right = state["vdt"]["tilt_from_vertical_deg"]
                control = state["vdt"]["control"]
                assert control["manual_tilt_deg"] == command
                limited |= control["tilt_limit"] != "none"
                assert left == pytest.approx(right, abs=1e-4)
                assert abs(left - previous) <= rate_bound * 0.08 + 1e-4
                previous = left
                assert state["phase"] == "flying" and state["altitude_m"] > start_height * 0.65
                if stop_at == 35 and left >= 35:
                    break
                if stop_at == 90 and left >= 89.8 and state["airspeed_mps"] >= flight.profile["speed_mps"] * 0.92:
                    break
                if stop_at == 0 and left < 0.2 and math.hypot(state["north_mps"], state["east_mps"]) < 1.0:
                    break
            else:
                pytest.fail(f"requested {command}, hinge {left:.1f}, speed {state['airspeed_mps']:.1f}")
            if command == 90:
                assert limited
        flight.action("tilt", None)
        assert flight.step(0.08)["vdt"]["control"]["manual_tilt_deg"] is None
    finally:
        flight.close()


def test_kp2a_is_drawn_with_the_current_flight_visual_and_the_buildings_follow_it():
    """VDT drew the September rig (six seats, its cabin floor through the belly) until 2026-11-29, and the
    field's photo buildings stopped 1.6 km from the pad of a flight that goes 5.7 km."""
    folder = ROOT / "models/visual_assets/aircraft/civilian/kp2a"
    visual = json.loads((folder / "asset.json").read_text(encoding="utf-8"))["flight_visual"]
    model = next(m for m in CATALOG["models"] if m["id"] == "kp2a_v04")
    for exterior in model["exteriors"]:
        asset_id = {"wheels": "kp2a", "skid": "kp2a_skid"}[exterior["exterior"]]
        assert exterior["preview_url"] == f"/visual-assets/aircraft/civilian/{asset_id}/practice.webp"
        assert (folder.parent / asset_id / "practice.webp").is_file()
    path, _, version = model["model_url"].partition("?v=")
    assert path == "/visual-assets/aircraft/civilian/kp2a/" + visual["path"]
    assert version and visual["sha256"].startswith(version)
    # every part VDT moves is a node of that file
    body = (folder / visual["path"]).read_bytes()
    names = {node.get("name") for node in json.loads(body[20:20 + int.from_bytes(body[12:16], "little")])["nodes"]}
    moved = {p["node"] for p in model["propellers"]} | set(model["tilt"]["nodes"]) | {s["node"] for s in model["control_surfaces"]}
    assert len(moved) == 4 + len(model["tilt"]["nodes"]) + 4 and moved <= names
    site = CATALOG["site"]
    assert site["photo_buildings_follow_m"] > site["photo_buildings_m"]
    far = max(math.hypot(w["north_m"], w["east_m"]) for w in site["missions"]["vdt_seoul"]["waypoints"])
    assert far > site["photo_buildings_m"]


@pytest.mark.parametrize("model_id", PROFILES)
def test_conversion_does_not_swing_the_diagonal_rotor_pairs(model_id):
    """Until 2026-11-30 the rotors hunted through the start of every conversion in still air.

    The four rotors turn the aircraft with the diagonal pairs against each other: by their torque in the hover,
    and the other way by the thrust of the tilted front pair. At one nacelle angle the two cancel (about 14 deg on
    KP-2A, where the schedule holds the nacelles until the transition speed), and the solver there drove the pairs to
    their limits for a yaw moment they could not make: KP-2A swapped them ten times in eleven seconds by up to 24 %
    of rotor speed, KP-2C by up to 70 %, with its heading 3.8 deg off."""
    flight = flight_for(model_id, "free")
    try:
        flight.action("mode", "normal")
        flight.action("takeoff")
        for _ in range(1500):
            state = flight.step(.04)
            if state["phase"] == "flying":
                break
        assert state["phase"] == "flying"
        for _ in range(100):
            # In the hover the rotors turn the aircraft as before.
            assert flight.step(.04)["vdt"]["control"]["rotor_yaw_share"] == 1
        flight.action("cruise", True)
        swings, shares = [], []
        for _ in range(750):
            state = flight.step(.04)
            control = state["vdt"]["control"]
            # reported order: front left, front right, rear left, rear right
            front_l, front_r, rear_l, rear_r = state["rotors_rpm"]
            swings.append(2 * (front_l + rear_r - front_r - rear_l) / sum(state["rotors_rpm"]))
            shares.append(control["rotor_yaw_share"])
            assert abs(math.remainder(state["heading_deg"] - control["heading_ref_deg"], 360)) < .2
            assert abs(state["vdt"]["rates_deg_s"][2]) < 1
            assert not state["grounded"]
        assert max(map(abs, swings)) < .05
        # The rotors were not asked to turn the aircraft where they cannot, and are again once they can.
        assert min(shares) < .05 and shares[-1] == 1
        # the conversion goes on as it did: thirty seconds in, well past the transition speed
        assert state["airspeed_mps"] > .6 * flight.profile["speed_mps"]
    finally:
        flight.close()


def test_a_held_pedal_still_turns_the_hover_with_the_nacelles_trimmed_forward():
    """The split of the rotor pairs is damped against hunting on small demands, not withheld: two degrees from
    the angle where it makes no yaw, a held pedal still gets what little there is (16 deg in 4 s, 23 before the
    damping; nothing at the angle itself, before or after)."""
    flight = flight_for("kp2a_v04", "free")
    try:
        flight.action("mode", "normal")
        flight.action("takeoff")
        for _ in range(1500):
            state = flight.step(.04)
            if state["phase"] == "flying":
                break
        assert state["phase"] == "flying"
        flight.action("tilt", 12)
        for _ in range(150):
            state = flight.step(.04)
        start = state["heading_deg"]
        assert state["vdt"]["control"]["rotor_yaw_share"] < .1
        flight.set_input({"yaw": 1})
        for _ in range(100):
            state = flight.step(.04)
        assert math.remainder(state["heading_deg"] - start, 360) > 10
        assert state["altitude_m"] > 23 and abs(state["roll_deg"]) < 8
    finally:
        flight.close()


@pytest.mark.parametrize("model_id", PROFILES)
def test_return_to_the_hover_keeps_each_rotor_pair_together(model_id):
    """Until 2026-11-30 the rotors came back one at a time in still air.

    With the wing carrying the weight the rotors idle near zero thrust. The surfaces were asked for a side force
    they make a few newtons of, and of the many answers that make the same forces and moments the solver gave
    lopsided ones: KP-2A spun single rotors up to 800 rpm in turn for fifteen seconds (heading 1 deg off, 3.5 deg
    of roll), KP-2C rocked its pairs by 90 % of rotor speed with its heading 2.2 deg off at 10 deg/s."""
    hover_rpm = next(m for m in CATALOG["models"] if m["id"] == model_id)["hover_rpm"]
    flight = flight_for(model_id, "free")
    try:
        enter_manual_cruise(flight, "normal")
        flight.action("cruise", False)
        apart = 0.0
        for _ in range(3000):
            state = flight.step(.04)
            control = state["vdt"]["control"]
            front_l, front_r, rear_l, rear_r = state["rotors_rpm"]
            apart = max(apart, abs(front_l - front_r) / hover_rpm, abs(rear_l - rear_r) / hover_rpm)
            assert abs(math.remainder(state["heading_deg"] - control["heading_ref_deg"], 360)) < .3
            assert abs(state["roll_deg"]) < 1 and abs(state["vdt"]["rates_deg_s"][2]) < 1.5
            assert not state["grounded"]
            if state["flight_regime"] == "hover" and math.hypot(state["north_mps"], state["east_mps"]) < .5:
                break
        else:
            pytest.fail("Did not come back to the hover")
        assert apart < .08
    finally:
        flight.close()


def test_a_flight_closed_while_it_steps_ends_with_a_refusal():
    """Only the end of a flight may come from elsewhere: here from the air it flies in, as from another thread."""
    def air(seconds):
        if seconds > .1:
            runtime.close()
        return 0., 0., 0.

    runtime = Kp2Runtime("kp2c_v21", VdtSimpleFlight, wind_field=air)
    runtime.step(0., 0., 1., 0., .1)
    with pytest.raises(RuntimeError):
        runtime.step(0., 0., 1., 0., .2)
    with pytest.raises(RuntimeError):
        runtime.observe()
