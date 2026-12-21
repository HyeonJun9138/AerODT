"""Civil aircraft are bound by operating family and package, never by a mesh or seat count."""

from pathlib import Path

import pytest

from communication.python.drone_conventional_runtime import load_profiles as runway_profiles
from communication.python.drone_runtime import load_profiles
from digital_twin import dynamics
from digital_twin.model_library import vehicle_flight_models
from user_application.drone_mission.catalog import read_catalog, read_runway_catalog

ROOT = Path(__file__).resolve().parents[3]
ASSETS = ROOT / "digital_twin/model_library/visual_assets/aircraft/civilian"
FIELDS = ROOT / "data/simulation/drone"


def test_vehicle_twin_dynamics_matrix_only_schedules_routes_offered_for_the_aircraft():
    from project_support.tools.verify_vehicle_twin_dynamics import flight_cases

    jobs = list(flight_cases("python", seed=23))
    assert len(jobs) == len({(job["model"], job["label"]) for job in jobs}) == 97
    assert {job["model"] for job in jobs if job["destination"] == "VP017"} == {"kp2c_v21"}
    assert all(job["wind"]["seed"] == 23 for job in jobs if job["wind"]["kind"] == "turbulence")
    for model in ("kp2a_v04", "kp2c_v21"):
        cases = [job for job in jobs if job["model"] == model]
        assert {job["plan"]["return_method"] for job in cases} == {
            "auto", "pitch", "attitude", "nacelle", "climb", "path", "staged", "short_stop"}
        assert {job["plan"]["departure_procedure"] for job in cases} >= {"T1", "T2", "T3", "T4", "T5"}


def test_route_matrix_crosses_conditions_with_supported_destinations_without_duplicates():
    from project_support.tools.verify_vehicle_twin_dynamics import flight_cases

    jobs = list(flight_cases("python", extra_seeds=(1,), destinations=("VP004", "VP017", "VP017")))
    assert {job["label"] for job in jobs}.isdisjoint({"VP004", "VP017"})
    expected = {("kp2a_v04", "VP004"), ("kp2c_v21", "VP017"), ("kp2c_v21", "VP004")}
    for label, seeds in (("steady_w15", (0,)), ("severe_w9", (0, 1))):
        selected = [(j["model"], j["destination"], j["wind"].get("seed", 0)) for j in jobs if j["label"] == label]
        assert sorted(selected) == sorted((*pair, seed) for pair in expected for seed in seeds)
    assert not list(flight_cases("python", destinations=("not_a_route",)))


def test_matrix_varies_only_turbulence_when_running_more_seeds():
    from project_support.tools.verify_vehicle_twin_dynamics import flight_cases

    jobs = list(flight_cases("vdt_dynamic", seed=4, extra_seeds=(0, 2, 4, 2)))
    assert len(jobs) == 97 + 2 * 3 * 2
    for model in ("kp2a_v04", "kp2c_v21"):
        cases = [j for j in jobs if j["model"] == model]
        assert sum(j["label"] == "default" for j in cases) == 1
        for label in ("severe_w9", "turbulence_w6", "turbulence_e6"):
            assert [j["wind"]["seed"] for j in cases if j["label"] == label] == [4, 0, 2]


def test_handling_matrix_covers_both_flight_rooms_and_all_six_winds():
    from project_support.tools.verify_vehicle_twin_dynamics import handling_cases

    cases = list(handling_cases("vdt_dynamic"))
    assert len({(job["model"], job["label"]) for job in cases}) == len(cases) == 60
    assert {job["powertrain"] for job in cases} == {"vdt_dynamic"}
    assert {job["scenario"] for job in cases} == {"step", "conversion", "seoul_route",
                                                  "seoul_turn_90", "seoul_turn_135"}
    assert {job["wind"].get("profile", "steady") for job in cases} == {"steady", "gust", "veer"}
    for model in ("kp2a_v04", "kp2c_v21"):
        assert sum(job["model"] == model and job["scenario"] == "step" for job in cases) == 6


def test_flight_matrix_does_not_accept_a_completed_flight_outside_the_limits():
    from project_support.tools.verify_vehicle_twin_dynamics import verdict, violations

    metrics = dict(building_clearance_m=30., pad_overshoot_m=4.99, landing_pad_error_m=.99, parked_pad_error_m=.99)
    assert not violations(metrics, parked_s=10., minimum_v=20.)
    assert verdict(dict(outcome="passed", violations=[])) == "passed"
    assert verdict(dict(outcome="passed", violations=["building_clearance_m"])) == "failed"
    assert verdict(dict(outcome="failed", violations=[])) == "failed"
    assert verdict(dict(outcome="error", violations=["execution"])) == "error"
    for key, value in (("building_clearance_m", 29.999), ("pad_overshoot_m", 5.),
                       ("landing_pad_error_m", 1.), ("parked_pad_error_m", float("nan"))):
        assert key in violations(dict(metrics, **{key: value}), parked_s=10., minimum_v=20.)
    assert set(violations(metrics, parked_s=9., minimum_v=0.)) == {"parked_s", "minimum_v"}
    assert violations({}, parked_s=10., minimum_v=20.)


def test_matrix_rejects_nonfinite_voltage_even_if_the_next_sample_recovers():
    from project_support.tools.verify_vehicle_twin_dynamics import sample_voltage

    for value in (float("nan"), float("inf"), -float("inf")):
        with pytest.raises(ValueError, match="voltage"):
            sample_voltage(32., value)
    assert sample_voltage(32., None) == 0.
    assert sample_voltage(32., 33.) == 32.


def test_matrix_checks_attitude_throughout_flight_including_an_excursion_before_landing():
    from project_support.tools.verify_vehicle_twin_dynamics import sample_motion, violations

    peaks = {}
    for roll, pitch, rate in ((-90.001, -15., -721.), (0., 0., 0.)):
        sample_motion(peaks, dict(roll_deg=roll, pitch_deg=pitch, vdt=dict(rates_deg_s=(5., -8., rate))))
    assert peaks == dict(roll_deg=90.001, pitch_deg=15., p_dps=5., q_dps=8., r_dps=721.)
    assert violations({}, parked_s=0., minimum_v=20., route=False, pad=False, peaks=peaks) == ["roll_deg"]
    with pytest.raises(ValueError, match="r_dps"):
        sample_motion(peaks, dict(roll_deg=0., pitch_deg=0., vdt=dict(rates_deg_s=(0., 0., float("nan")))))


def test_matrix_flags_an_early_lift_off_even_if_the_aircraft_settles_before_departure():
    from project_support.tools.verify_vehicle_twin_dynamics import sample_motion, violations

    peaks = {}
    for phase, altitude in (("depart_wait", .08), ("depart_wait", 4.5), ("depart_wait", .0), ("climb", 45.)):
        sample_motion(peaks, dict(roll_deg=0., pitch_deg=0., vdt=dict(rates_deg_s=(0., 0., 0.)),
                                  altitude_m=altitude, mission=dict(test_phase=phase)))
    assert peaks["preflight_rise_m"] == 4.5
    assert violations({}, parked_s=0., minimum_v=22., route=False, pad=False, peaks=peaks) == ["preflight_rise_m"]


def test_matrix_tracks_both_hinges_and_rejects_a_jump_behind_a_plausible_average():
    from project_support.tools.verify_vehicle_twin_dynamics import sample_actuators, violations

    peaks = dict(roll_deg=0., pitch_deg=0.)
    prior = None

    def sample(t, angles, rates, surfaces=(0., 0., 0.)):
        nonlocal prior
        state = dict(time_s=t, vdt=dict(
            tilt_from_vertical_deg=angles, tilt_rate_deg_s=rates, tilt_target_from_vertical_deg=(30., 50.),
            surface_limit_deg=(20., 20., 20.), surface_deg=surfaces, surface_cmd_deg=(0., 0., 0.)))
        prior = sample_actuators(peaks, state, prior, rate_limit=12., acceleration=120., surface_rate=230.)

    def issues():
        return set(violations({}, parked_s=0., minimum_v=22., route=False, pad=False, peaks=peaks))

    sample(.04, (40., 40.), (0., 0.))
    sample(.08, (39.88, 40.12), (-4.8, 4.8), (9.2, 0., -9.2))
    assert not issues()
    assert peaks["tilt_split_deg"] == pytest.approx(.24)
    assert peaks["tilt_accel_deg_s2"] == pytest.approx(120.)
    sample(.12, (38., 42.), (-4.8, 4.8))
    assert issues() == {"tilt_motion"}
    sample(.16, (-.1, 90.1), (0., 13.), (0., 20.1, 0.))
    sample(.20, (40., 40.), (0., 0.))
    assert issues() == {"tilt_motion", "tilt_travel", "tilt_speed", "tilt_acceleration",
                        "surface_travel", "surface_speed"}
    with pytest.raises(ValueError, match="actuator"):
        sample(.24, (40., float("nan")), (0., 0.))
    with pytest.raises(ValueError, match="actuator"):
        sample(.24, (40.,), (0., 0.))


def test_requested_allocator_is_never_silently_replaced(monkeypatch, tmp_path):
    from communication.python import vdt_control

    monkeypatch.setenv("AERODT_VDT_CONTROL_LIBRARY", str(tmp_path / "missing_allocator.dll"))
    vdt_control._library.cache_clear()
    try:
        with pytest.raises(OSError, match="missing_allocator"):
            vdt_control._library()
    finally:
        vdt_control._library.cache_clear()


def test_vdt_executor_uses_the_catalogue_but_never_changes_a_default_in_place():
    # A browser that labels a configuration must not change the next flight.
    binding = dynamics.binding("vdt.kp2a")
    before = dict(binding)
    try:
        binding["model"] = "edited"
        assert dynamics.binding("vdt.kp2a") == before
    finally:
        binding.update(before)


def test_each_drone_choice_reports_its_actual_drive_layout_and_physics_clock():
    rotor = read_catalog(FIELDS / "gwangnaru_rotor.json", load_profiles(), ASSETS)
    runway = read_runway_catalog(FIELDS / "gwangnaru_runway.json", runway_profiles(), ASSETS)
    assert len(rotor["models"]) == 6 and len(runway["models"]) == 3
    for catalog in (rotor, runway):
        for aircraft in catalog["models"]:
            layout = aircraft.get("dynamics", {})
            assert layout.get("engine") == "native_rigid_body", aircraft["id"]
            assert layout["rotor_count"] == len(aircraft["propellers"])
            vertical = catalog["family"] == "multirotor"
            tilting = vertical and aircraft["id"] == "kp2_mini"
            assert layout["tilt_count"] == (2 if tilting else 0)
            assert layout["step_s"] == pytest.approx(.006 if tilting else .003 if vertical else .002)
            assert layout["controller"] == ("simple_flight" if vertical else "runway_controls")
            assert layout["powered_rotor_count"] == (2 if not vertical and aircraft["id"] == "kp2_mini"
                                                     else layout["rotor_count"])
    with pytest.raises(ValueError):
        dynamics.resolve_flight("conventional", "hex_pro")


def test_drone_native_model_identification_checks_all_nine_variants_before_the_first_tick():
    from communication.python.drone_conventional_runtime import ConventionalDroneRuntime
    from communication.python.drone_runtime import DroneRuntime

    for family, profiles, runtime in (("multirotor", load_profiles(), DroneRuntime),
                                     ("conventional", runway_profiles(), ConventionalDroneRuntime)):
        for name, profile in profiles.items():
            binding = dynamics.resolve_flight(family, name)
            with runtime(name) as machine:
                actual = machine.model_info()
                assert machine.observe()["time_s"] == 0.
            assert actual["mass_kg"] == profile["mass_kg"]
            binding.check_native(actual)
            for key, wrong in (("mass_kg", .123), ("model", "unknown"), ("airframe", "other"),
                               ("step_ns", 1), ("tilt_count", 1), ("powered_rotor_count", 0)):
                with pytest.raises(ValueError, match="flight_model"):
                    binding.check_native({**actual, key: wrong})


@pytest.mark.parametrize("family", ["multirotor", "conventional"])
def test_drone_crosswind_takeoffs_at_eight_times_speed_preserve_every_control_step(family):
    import asyncio
    from types import SimpleNamespace

    from communication.python.drone_conventional_runtime import ConventionalDroneRuntime
    from communication.python.drone_runtime import DroneRuntime
    from communication.web.flight_session import PERIOD_S, _accelerated_state
    from user_application.drone_mission.conventional_flight import ConventionalFlight
    from user_application.drone_mission.flight import DroneFlight

    if family == "multirotor":
        catalog = read_catalog(FIELDS / "gwangnaru_rotor.json", load_profiles(), ASSETS)
        runtime, flight = DroneRuntime, DroneFlight
    else:
        catalog = read_runway_catalog(FIELDS / "gwangnaru_runway.json", runway_profiles(), ASSETS)
        runtime, flight = ConventionalDroneRuntime, ConventionalFlight

    async def compare(profile):
        site, mission = catalog["site"], catalog["scenarios"][0]
        heading = profile["heading_deg"] if family == "multirotor" else site["heading_deg"]
        options = dict(heading_deg=heading, wind_ned_mps=(-1.553, 5.796, 0.))
        with runtime(profile["id"], **options) as single, runtime(profile["id"], **options) as fast:
            normal, accelerated = (flight(rt, site, profile, mission) for rt in (single, fast))
            accelerated.action("playback_speed", 8)
            normal.action("takeoff")
            accelerated.action("takeoff")
            steps = 0

            def check_step(dt):
                nonlocal steps
                expected, actual = normal.step(PERIOD_S), accelerated.step(dt)
                assert actual == {**expected, "playback_requested": 8}, (profile["id"], steps)
                steps += 1
                return actual

            observed = SimpleNamespace(step=check_step)
            state = accelerated.snapshot()
            while steps < 250:
                before = steps
                state = await _accelerated_state(observed, state, 8)
                assert 1 <= steps - before <= 8
            assert not state["grounded"] and state["altitude_m"] > 0, profile["id"]

    for profile in catalog["models"]:
        asyncio.run(compare(profile))


def test_kp2_mini_compiles_both_physical_hinge_limits(tmp_path):
    from digital_twin.model_library.compiler.compile_uam_package import compile_package, load_jsonc

    model = vehicle_flight_models.PACKAGES / "multirotor/kp2_mini"
    hinges = [a["tilt-settings"] for a in load_jsonc(model / "model.json")["actuators"] if a["type"] == "tilt"]
    assert len(hinges) == 2
    assert all(h.get("maximum-acceleration-radps2", 0) > 0 for h in hinges)
    generated = tmp_path / "kp2_mini.hpp"
    compile_package(model, generated)
    assert generated.read_text(encoding="utf-8").count(".maximum_acceleration_radps2 =") == 2


@pytest.mark.parametrize("ticks", [2, 5, 20])
def test_twin_nacelles_keep_separate_speeds_and_brake_at_each_physics_tick(ticks):
    from digital_twin.simulation.control.simple_flight.vdt_transition import NacellePair

    dt = .02 / ticks
    pair, other = NacellePair(80., ticks), NacellePair(80., ticks)
    previous = rates = (0., 0.)
    for command, cycles in (((20., 0.), 12), ((0., 20.), 1), ((0., 20.), 150),
                            ((90., 90.), 600), ((0., 0.), 600)):
        for _ in range(cycles):
            endpoint = pair.plan(previous, command, 10., .02)
            for k in range(ticks):
                actual = pair.angles[k]
                now = tuple((a - b) / dt for a, b in zip(actual, previous))
                assert pair.rates[k] == pytest.approx(now, abs=1e-8)
                for angle, before, after in zip(actual, rates, now):
                    assert 0. <= angle <= 90.
                    assert abs(after) <= 10. + 1e-8
                    assert abs(after - before) <= 80. * dt + 1e-8
                previous, rates = actual, now
            assert previous == endpoint
        if cycles == 1:
            assert rates[0] > 0 and rates[1] > 0
        elif cycles == 12:
            assert previous[0] > 0 and previous[1] == 0
        else:
            assert previous == pytest.approx(command, abs=1e-9)
    assert other.angles == [(0., 0.)] * ticks


@pytest.mark.parametrize("dt", [0., float("nan"), .003, .03])
def test_vdt_refuses_an_inexact_controller_clock(dt):
    from digital_twin.dynamics.vdt.runtime import VdtRuntime
    with pytest.raises(ValueError, match="주기"):
        VdtRuntime("kp2c_v21", None, dt=dt)


def test_aam_uses_its_package_for_legacy_pins_and_identifies_concept_substitutes():
    from project_support.tests.web_live.test_flight_plan import options

    aircraft = options()["visual_models"]
    # X-57 now names the 1,600 kg front-tilt model it shares with NASA Lift+Cruise; KP-2A has its own extract.
    direct = {"kp2a", "x_57", "projectairsim_airtaxi", "joby_s4", "amvlab_evtol"}
    for visual in aircraft:
        source = visual.get("dynamics_asset_id")
        assert source in direct
        assert (source == visual["id"]) == (visual["id"] in direct)
        assert vehicle_flight_models.for_aircraft(source).reference() == visual["flight_model"]
    old = vehicle_flight_models.model("quad_tilt1600").reference()
    selection = dynamics.resolve_flight("aam", "joby_s4", pinned=old)
    assert selection.model == "quad_tilt1600" and selection.tilt_count == 4
    with pytest.raises(ValueError, match="flight_model"):
        dynamics.resolve_flight("aam", "joby_s4", pinned=dict(old, mass_kg=9))


@pytest.mark.parametrize("identifier,delivery", [("kp2a_v04", "kp2a_v05"), ("kp2c_v21", "kp2b_v23")])
def test_kp2_executors_and_physics_steps_are_unambiguous(identifier, delivery):
    for drive, expected, db, dt in (
        ("python", "vdt_jsbsim", identifier, .004), ("kfds", "vdt_jsbsim", identifier, .001),
        ("vdt_dynamic", "vdt_python", delivery, .01),
    ):
        bound = dynamics.resolve_flight("vdt", identifier, powertrain=drive)
        assert (bound.engine, bound.controller, bound.model) == (expected, "aerodt_vdt", db)
        assert bound.step_s == pytest.approx(dt)
        assert bound.tilt_count == 2 and bound.rotor_count == 4
    with pytest.raises(ValueError):
        dynamics.resolve_flight("vdt", identifier, powertrain="unknown")
    with pytest.raises(ValueError):
        dynamics.resolve_flight("aam", identifier)


@pytest.mark.parametrize("drive", ["python", "kfds", "vdt_dynamic"])
@pytest.mark.parametrize("identifier", ["kp2a_v04", "kp2c_v21"])
def test_nacelle_readback_follows_each_plant_tick_through_reversal(identifier, drive):
    from communication.python.vdt_kfds import available
    from digital_twin.model_library.vdt_kp2 import PACKAGE
    from user_application.drone_mission.vdt_flight import open_kp2

    if drive == "kfds" and not available():
        pytest.skip("optional local KFDS binding")
    runtime, _ = open_kp2(
        identifier, PACKAGE, origin=dict(latitude=37., longitude=127., orthometric_height_m=0.),
        heading_for=lambda _: 0., powertrain=drive, aero_setup="flight_trim", kfds_available=available(),
        receipt=None, wind_ned_mps=(0., 0., 0.), wind_profile="steady",
    )
    try:
        previous = runtime.step(0., 0., 2., 0., 4.)["vdt"]["tilt_from_vertical_deg"]
        for target, seconds in ((9., .24), (0., .8)):
            runtime.controller.manual_tilt = target
            for k in range(round(seconds / runtime.dt)):
                vdt = runtime.step(0., 0., 1., 0., runtime.dt)["vdt"]
                actual = vdt["tilt_from_vertical_deg"]
                speed = [(a - b) / runtime.dt for a, b in zip(actual, previous)]
                assert vdt["tilt_rate_deg_s"] == pytest.approx(speed, abs=1.e-8)
                if target == 0. and k == 0:
                    assert min(speed) > 0.  # Both shafts still moving ahead as braking begins.
                previous = actual
        assert previous == pytest.approx((0., 0.), abs=1.e-8)
    finally:
        runtime.close()


def test_vdt_both_flight_rooms_open_the_same_plant_and_keep_controls_independent(tmp_path):
    from user_application.apps.web_dashboard.domains.uam.kp2_flight import VehicleVdtFlights
    from user_application.vehicle_twin.flights import TwinFlights

    request = dict(model="kp2c_v21", family="vdt", scenario="free", powertrain="vdt_dynamic")
    rooms = [VehicleVdtFlights(ROOT, tmp_path), TwinFlights(ROOT, tmp_path)]
    flights = []
    try:
        for room in rooms:
            aircraft = next(a for a in room.catalog["models"] if a["id"] == request["model"])
            for drive in ("python", "kfds", "vdt_dynamic"):
                choice = dynamics.resolve_flight("vdt", request["model"], powertrain=drive)
                assert aircraft["dynamics_options"][drive] == choice.reference()
            flights.append(room.open(request))
        for flight in flights:
            state = flight.snapshot()
            expected = state.get("vdt", {}).get("dynamics", {})
            assert expected.get("model") == "kp2b_v23"
            assert expected["engine"] == "vdt_python"
            assert expected["step_s"] == flight.runtime.dt
        flights[0].action("takeoff")
        flights[0].step(.04)
        assert flights[0].runtime.tick == 4 and flights[1].runtime.tick == 0
    finally:
        for flight in flights:
            flight.close()
    for room in rooms:
        with pytest.raises(ValueError, match="공력"):
            room.open(dict(request, aero_setup="unknown"))
