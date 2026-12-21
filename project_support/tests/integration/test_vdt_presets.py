"""KP2 tuning presets: package entries, the dashboard's change rule and an automatic flight with each."""

import copy
import json
import math

import pytest

from digital_twin.model_library.vdt_kp2 import PROFILES
from digital_twin.simulation.control.simple_flight.vdt_controller import LIMITS
from project_support.tests.integration.test_vdt_kp2 import KFDS, flight_for

NAMES = ("precision", "comfort", "agile", "gust", "high_speed", "eco")
PRESETS = [(model, name) for model, profile in PROFILES.items() for name in profile["tuning_presets"]]


def fly_until(flight, condition, seconds):
    for _ in range(int(seconds / 0.04)):
        state = flight.step(0.04)
        if condition(state):
            return state
    pytest.fail(f"condition not reached in {seconds} s")


def settled_cruise(flight):
    return lambda s: (s["front_tilt_deg"] < 0.5 and abs(s["airspeed_mps"] - flight.cruise_mps()) < 1.0
                      and abs(s["climb_mps"]) < 0.3 and abs(s["roll_deg"]) < 2)


def sections(controller):
    return dict(limits=controller.limits, profile=controller.tuning, handling=controller.handling_tuning,
                gains=controller.gains)


def expected_sections(controller, preset):
    return dict(limits={**LIMITS, **preset.get("limits", {})}, profile=preset.get("profile", {}),
                handling=preset.get("handling", {}), gains={**controller.defaults, **preset.get("gains", {})})


def test_package_presets_are_labelled_finite_and_valid():
    assert tuple(PROFILES["kp2a_v04"]["tuning_presets"]) == NAMES
    # The subscale aircraft's best range lies on its wing-borne floor: it has no eco preset.
    assert tuple(PROFILES["kp2c_v21"]["tuning_presets"]) == NAMES[:-1]
    for model, profile in PROFILES.items():
        for name, preset in profile["tuning_presets"].items():
            assert all(preset[k] for k in ("name", "name_en", "summary", "summary_en")), (model, name)
            assert set(preset) <= {"name", "name_en", "summary", "summary_en", "limits", "profile", "handling", "gains"}
            # Browser JSON has no Infinity, so every package value is a finite number.
            json.dumps(preset, allow_nan=False)


@pytest.mark.parametrize("model,name", PRESETS)
def test_preset_applies_on_the_ground_and_standard_restores_the_profile(model, name):
    flight = flight_for(model, "free")
    try:
        controller, presets = flight.runtime.controller, PROFILES[model]["tuning_presets"]
        assert flight.instruments()["presets"] == [
            dict(id=k, **{f: p[f] for f in ("name", "name_en", "summary", "summary_en")}) for k, p in presets.items()]
        flight.action("preset", name)
        assert controller.preset == name and flight.step(0.04)["vdt"]["control"]["preset"] == name
        # Every section reaches the controller, so the return to standard below changes something.
        preset = presets[name]
        assert sections(controller) == expected_sections(controller, preset)
        values = {**PROFILES[model], **preset.get("profile", {})}
        assert flight.cruise_mps() == values["cruise_mps"]
        assert flight.braking_mps2() == values.get("deceleration_limit_mps2", values.get("acceleration_limit_mps2"))
        flight.action("preset", "standard")
        assert controller.preset is None and controller.limits == LIMITS and not controller.tuning
        assert controller.gains == controller.defaults and not controller.handling_tuning
    finally:
        flight.close()


@pytest.mark.parametrize("model", PROFILES)
def test_a_preset_replaces_the_one_before_it(model):
    flight = flight_for(model, "free")
    try:
        controller, presets = flight.runtime.controller, PROFILES[model]["tuning_presets"]
        for first in presets:
            for second in presets:
                if first != second:
                    flight.action("preset", first)
                    flight.action("preset", second)
                    assert sections(controller) == expected_sections(controller, presets[second]), (first, second)
    finally:
        flight.close()


def test_every_apply_restarts_the_reference_shaping():
    flight = flight_for("kp2c_v21", "free")
    try:
        c = flight.runtime.controller
        for name in ("comfort", None):
            c.along_ref = c.pitch_ref_state = c.bank_ref_state = 0.3
            c.accel_measured, c.last_along_speed, c.turn_speed_cap, c.turn_speed_armed = 1.0, 20.0, 15.0, True
            c.apply_tuning(name, PROFILES["kp2c_v21"]["tuning_presets"].get(name))
            assert (c.along_ref, c.pitch_ref_state, c.bank_ref_state, c.last_along_speed, c.turn_speed_cap) == (None,) * 5
            assert c.accel_measured == 0.0 and c.turn_speed_armed is False
    finally:
        flight.close()


def test_a_malformed_preset_is_refused_whole():
    flight = flight_for("kp2c_v21", "free")
    try:
        controller = flight.runtime.controller
        before = copy.deepcopy(sections(controller))
        for preset in ({"handlings": {"sport": {"speed_up_mps": 5}}}, {"limits": [1]}, ["limits"], {"limits": []},
                       {"gains": 0}, {"handling": False}, {"profile": ""}):
            with pytest.raises(ValueError, match="튜닝 프리셋 형식을 확인하세요"):
                controller.apply_tuning("x", preset)
        # A valid section ahead of a bad one is not applied either.
        for preset in ({"profile": {"cruise_mps": 10 ** 400}}, {"limits": {"bank_limit_rad": float("nan")}},
                       {"limits": {"bank_limit_rad": 0.6}, "gains": {"attitude_radps": True}}):
            with pytest.raises(ValueError):
                controller.apply_tuning("x", preset)
        assert controller.preset is None and sections(controller) == before
    finally:
        flight.close()


MALFORMED = [
    ({"gains": {"damping": True}}, "프리셋 이득을 확인하세요: damping"),
    ({"limits": {"bank_limit_rad": True}}, "튜닝 한계값을 확인하세요: bank_limit_rad"),
    ({"handling": {"turbo": {"speed_up_mps": 1}}}, "조종 모드를 확인하세요: turbo"),
    ({"handling": {"sport": {"boost_mps": 1}}}, "조종 한계를 확인하세요: sport.boost_mps"),
    ({"handling": {"normal": {"return_deceleration_mps2": 0}}}, "조종 한계를 확인하세요: normal.return_deceleration_mps2"),
    ({"profile": {"mass_kg": 3}}, "튜닝 기체값을 확인하세요: mass_kg"),
    ({"profile": {"cruise_mps": -1}}, "튜닝 기체값을 확인하세요: cruise_mps"),
    ({"limits": {"wing_vertical_weight": 9}}, "튜닝 한계값을 확인하세요: wing_vertical_weight"),
    ({"gains": {"damping": 5}}, "프리셋 이득을 확인하세요: damping"),
    ({"limits": {"bank_limit_rad": 20}}, "튜닝 한계값을 확인하세요: bank_limit_rad"),
    ({"profile": {"full_tilt_mps": 2}}, "완전 틸트 속도는"),
    ({"profile": {"braking_blend_start_mps": 10, "braking_blend_full_mps": 5}}, "제동 피치 전환 속도는"),
]


@pytest.mark.parametrize("preset,message", MALFORMED, ids=[m.split(":")[-1].strip() for _, m in MALFORMED])
def test_each_value_rule_refuses_its_own_case(preset, message):
    flight = flight_for("kp2c_v21", "free")
    try:
        with pytest.raises(ValueError, match=message):
            flight.runtime.controller.apply_tuning("x", preset)
        assert flight.runtime.controller.preset is None
    finally:
        flight.close()


@pytest.mark.parametrize("scenario", ["conversion", "free"])
def test_the_state_reports_a_preset_chosen_while_the_plant_waits(scenario):
    # An automatic test holds its plant on the pad until takeoff, and a pause holds it anywhere.
    flight = flight_for("kp2c_v21", scenario)
    try:
        flight.step(0.04)
        if scenario == "free":
            flight.action("pause")
        flight.action("preset", "agile")
        control = flight.step(0.04)["vdt"]["control"]
        assert control["preset"] == "agile" and control["gains"] == flight.runtime.controller.gains
        assert control["gains"] != flight.runtime.controller.defaults
    finally:
        flight.close()


def test_presets_change_only_in_settled_manual_flight():
    flight = flight_for("kp2c_v21", "free")
    try:
        with pytest.raises(ValueError, match="튜닝 프리셋을 확인하세요"):
            flight.action("preset", "unknown")
        flight.action("takeoff")
        fly_until(flight, lambda s: s["phase"] == "flying", 40)
        flight.set_input({"climb": 1.0})
        fly_until(flight, lambda s: s["climb_mps"] > 1.2, 10)
        flight.clear_input()
        state = flight.step(0.04)
        # Sticks centred, level and stopped in the hover: only the climb rate refuses.
        assert state["climb_mps"] > 1.0 and abs(state["roll_deg"]) < 5 and state["front_tilt_deg"] >= 89.5
        assert math.hypot(state["north_mps"], state["east_mps"]) <= 1.0
        with pytest.raises(ValueError, match="조종간을 놓고"):
            flight.action("preset", "agile")
        flight.set_input({"forward": 0.6})
        fly_until(flight, lambda s: math.hypot(s["north_mps"], s["east_mps"]) > 2.0, 10)
        with pytest.raises(ValueError, match="조종간을 놓고"):
            flight.action("preset", "agile")
        flight.clear_input()
        state = flight.step(0.04)
        assert math.hypot(state["north_mps"], state["east_mps"]) > 1.0
        with pytest.raises(ValueError, match="정지비행에서는 멈춘 뒤"):
            flight.action("preset", "agile")
        fly_until(flight, lambda s: abs(s["north_mps"]) + abs(s["east_mps"]) < 0.5 and abs(s["climb_mps"]) < 0.3, 30)
        flight.action("pause")
        with pytest.raises(ValueError, match="지상이나 수동 비행 중에"):
            flight.action("preset", "agile")
        flight.action("pause")
        flight.action("preset", "agile")
        flight.action("cruise", True)
        fly_until(flight, lambda s: 5 < s["front_tilt_deg"] < 85 and abs(s["climb_mps"]) < 1 and abs(s["roll_deg"]) < 5, 30)
        with pytest.raises(ValueError, match="틸트가 끝까지"):
            flight.action("preset", None)
        fly_until(flight, settled_cruise(flight), 90)
        # Wing-borne at a speed both tunings hold: the change is allowed either way.
        flight.action("preset", None)
        assert flight.runtime.controller.preset is None
        flight.action("preset", "agile")
        flight.set_input({"right": 1.0})
        fly_until(flight, lambda s: abs(s["roll_deg"]) > 15, 20)
        flight.clear_input()
        with pytest.raises(ValueError, match="조종간을 놓고"):
            flight.action("preset", None)
        assert flight.runtime.controller.preset == "agile"
        flight.action("land")
        fly_until(flight, lambda s: s["phase"] == "landing", 5)
        with pytest.raises(ValueError, match="지상이나 수동 비행 중에"):
            flight.action("preset", None)
    finally:
        flight.close()


def test_a_wing_borne_change_needs_the_new_presets_speed_window(monkeypatch):
    # The rule is judged on a held wing-borne state: the window edges come from the package, so a change of the
    # conversion does not move the case out of a few frames of real flight.
    flight = flight_for("kp2c_v21", "free")
    try:
        profile = flight.runtime.model.profile
        preset = profile["tuning_presets"]["agile"]
        values = {**profile, **preset.get("profile", {})}
        handling = {**profile["handling"]["normal"], **preset.get("handling", {}).get("normal", {})}
        lowest, highest = 1.1 * values["full_tilt_mps"], values["cruise_mps"] + handling["speed_up_mps"] + 2
        held = flight.runtime.observe()
        held.update(grounded=False, front_tilt_deg=0.0, roll_deg=0.0, climb_mps=0.0)

        def allowed(airspeed, reference):
            state = copy.deepcopy(held)
            state["airspeed_mps"], state["vdt"]["control"]["speed_ref_mps"] = airspeed, reference
            monkeypatch.setattr(flight.runtime, "observe", lambda: state)
            return flight._preset_refusal(preset) is None

        monkeypatch.setattr(flight, "phase", "flying")
        assert flight.mode == "normal"
        assert not allowed(lowest - 0.3, lowest - 0.3) and allowed(lowest + 0.3, lowest + 0.3)
        assert allowed(highest - 0.3, highest - 0.3) and not allowed(highest + 0.3, highest + 0.3)
        assert not allowed(lowest + 1.0, lowest + 4.5), "more than 3 m/s from the speed reference"
        # A malformed package entry is refused for its format before the wing-borne window reads it.
        monkeypatch.setitem(profile["tuning_presets"], "broken", {"name": "x", "profile": [], "handling": None})
        allowed(lowest + 1.0, lowest + 1.0)
        with pytest.raises(ValueError, match="튜닝 프리셋 형식을 확인하세요"):
            flight.action("preset", "broken")
    finally:
        monkeypatch.undo()
        flight.close()


def test_a_fast_preset_returns_to_standard_only_within_its_speed_range():
    flight = flight_for("kp2a_v04", "free")
    try:
        flight.action("preset", "high_speed")
        flight.action("takeoff")
        fly_until(flight, lambda s: s["phase"] == "flying", 80)
        flight.action("cruise", True)
        fly_until(flight, settled_cruise(flight), 240)
        # 80 m/s is above the standard tuning's cruise range: it would back-transition from there.
        with pytest.raises(ValueError, match="순항 속도가 안정되고"):
            flight.action("preset", None)
        assert flight.runtime.controller.preset == "high_speed"
    finally:
        flight.close()


def test_a_wing_borne_change_inside_the_new_cruise_range_is_allowed():
    flight = flight_for("kp2a_v04", "free")
    try:
        flight.action("takeoff")
        fly_until(flight, lambda s: s["phase"] == "flying", 80)
        flight.action("cruise", True)
        fly_until(flight, settled_cruise(flight), 240)
        # 59 m/s lies inside eco's range (1.1 x 42 to 55 + 5 + 2 m/s); eco then settles at its own 55 m/s.
        flight.action("preset", "eco")
        fly_until(flight, settled_cruise(flight), 120)
        assert flight.cruise_mps() == 55
        flight.action("preset", None)
        assert flight.runtime.controller.preset is None
    finally:
        flight.close()


def test_an_automatic_test_keeps_its_preset():
    flight = flight_for("kp2c_v21", "conversion")
    try:
        flight.action("preset", "comfort")
        flight.action("takeoff")
        with pytest.raises(ValueError, match="자동 시험 중에는"):
            flight.action("preset", None)
        assert flight.runtime.controller.preset == "comfort"
    finally:
        flight.close()


def scripted_trace(preset):
    """Take-off climb, a hover translation and the start of a manual conversion, with one preset."""
    flight = flight_for("kp2c_v21", "free")
    trace = []
    try:
        if preset:
            flight.apply_tuning("probe", preset)
        flight.action("takeoff")
        for i in range(400):
            state = flight.step(0.04)
            trace.append((round(state["altitude_m"], 6), round(state["north_mps"], 6), round(state["east_mps"], 6),
                          round(state["front_tilt_deg"], 6)))
            if state["phase"] == "flying" and not flight.controls.forward and i < 250:
                flight.set_input({"forward": 0.6})
            if i == 250:
                flight.clear_input()
                flight.action("cruise", True)
    finally:
        flight.close()
    return trace


@pytest.mark.parametrize("section,values", [
    ("limits", {"climb_accel_mps2": 1.0}),
    ("gains", {"vertical_gain": 0.8}),
    ("profile", {"hover_acceleration_limit_mps2": 0.5}),
    ("handling", {"normal": {"tilt_rate_factor": 0.5}}),
])
def test_each_section_of_a_preset_changes_the_flight(section, values):
    assert scripted_trace({section: values}) != scripted_trace(None)


def test_agile_banks_past_the_standard_limit_in_a_sport_turn():
    flight = flight_for("kp2c_v21", "free")
    try:
        flight.action("mode", "sport")
        flight.action("preset", "agile")
        flight.action("takeoff")
        fly_until(flight, lambda s: s["phase"] == "flying", 40)
        flight.action("cruise", True)
        fly_until(flight, settled_cruise(flight), 90)
        flight.set_input({"right": 1.0})
        peak = max(abs(flight.step(0.04)["roll_deg"]) for _ in range(200))
        # The standard bank limit is 0.48 rad (27.5 deg); agile's is 0.74 rad (42.4 deg).
        assert peak > 33, peak
    finally:
        flight.close()


@pytest.mark.parametrize("engine", ["python", KFDS])
@pytest.mark.parametrize("model,name", PRESETS)
def test_conversion_test_completes_with_each_preset(model, name, engine):
    flight = flight_for(model, "conversion", engine)
    try:
        preset = PROFILES[model]["tuning_presets"][name]
        flight.action("preset", name)
        flight.action("takeoff")
        controller = flight.runtime.controller
        gains = {**controller.defaults, **preset.get("gains", {})}
        stages = []
        for _ in range(9000):
            state = flight.step(0.04)
            stage = state["mission"]["test_phase"]
            # The preset is flown through every stage, so the cruise check below measures the preset's speed.
            assert state["vdt"]["control"]["preset"] == name and state["vdt"]["control"]["gains"] == gains, (stage, state["time_s"])
            if not stages or stage != stages[-1]:
                stages.append(stage)
            if stage in ("complete", "failed"):
                break
        assert stages == ["climb", "hover", "conversion", "cruise", "recover", "land", "complete"], (stages, state["time_s"])
        assert sections(controller) == expected_sections(controller, preset)
        cruise = preset.get("profile", {}).get("cruise_mps", PROFILES[model]["cruise_mps"])
        assert state["mission"]["metrics"]["cruise_airspeed_mps"] == pytest.approx(cruise, rel=0.05)
    finally:
        flight.close()
