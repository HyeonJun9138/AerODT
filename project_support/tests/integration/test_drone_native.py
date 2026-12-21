"""Fly the civil profiles through the same native bridge used by the dashboard."""
import math
import os

import pytest

from communication.python import drone_conventional_runtime, drone_runtime
from communication.python.drone_runtime import DroneRuntime


@pytest.mark.parametrize("bridge, example, override", [
    (drone_runtime, "drone_kp2_airframes", "AERODT_DRONE_LIBRARY"),
    (drone_conventional_runtime, "drone_kp2_runway", "AERODT_DRONE_CONVENTIONAL_LIBRARY"),
])
def test_standard_release_takes_precedence_over_an_old_example_build(tmp_path, monkeypatch, bridge, example, override):
    monkeypatch.setattr(bridge, "_ROOT", tmp_path)
    monkeypatch.delenv(override, raising=False)
    build = tmp_path / "project_support/build"
    old = build / example / "bin" / bridge._library_path().name
    old.parent.mkdir(parents=True)
    old.touch()
    assert bridge._library_path() == old

    preset = "windows-release" if os.name == "nt" else "linux-release"
    release = build / "aerodt" / preset / "bin" / old.name
    release.parent.mkdir(parents=True)
    release.touch()
    assert bridge._library_path() == release
    monkeypatch.setenv(override, str(old))
    assert bridge._library_path() == old


@pytest.mark.parametrize("model", ["compact", "camera", "utility"])
def test_climb_hover_translate_and_land(model):
    with DroneRuntime(model, heading_deg=30) as vehicle:
        initial = vehicle.observe()
        assert initial["grounded"] and initial["altitude_m"] == 0
        assert initial["heading_deg"] == pytest.approx(30)
        assert all(sample is None for sample in initial["sensors"].values())
        idle = vehicle.step(0, 0, 0, 0, .6)
        assert idle["grounded"] and idle["altitude_m"] == 0
        climbed = vehicle.step(0, 0, 1, 0, 4)
        assert climbed["altitude_m"] > 2.5
        hover = vehicle.step(0, 0, 0, 0, 4)
        settled = vehicle.step(0, 0, 0, 0, 4)
        assert abs(settled["altitude_m"] - hover["altitude_m"]) < .12
        assert abs(settled["climb_mps"]) < .05
        assert math.hypot(settled["north_m"], settled["east_m"]) < .1
        assert len(settled["rotors_rpm"]) == 4 and min(settled["rotors_rpm"]) > 500
        moved = vehicle.step(2, 0, 0, 0, 4)
        assert moved["north_m"] > 4 and abs(moved["east_m"]) < .8
        stopped = vehicle.step(0, 0, 0, 0, 5)
        assert math.hypot(stopped["north_mps"], stopped["east_mps"]) < .15
        turned = vehicle.step(0, 0, 0, 20, 2)
        assert 48 < turned["heading_deg"] < 80
        landed = vehicle.step(0, 0, -1, 0, 10)
        assert landed["grounded"] and landed["altitude_m"] == 0
        parked = vehicle.step(0, 0, 0, 0, 4)
        assert parked["grounded"] and max(parked["rotors_rpm"]) < 1


def test_native_sensors_have_independent_simulation_timestamps_and_geo_origin():
    with DroneRuntime("camera", home=(35, 129, 12)) as vehicle:
        first = vehicle.step(0, 0, 0, 0, .02)
        assert first["sensors"]["imu"]["sequence"] == 6
        assert first["sensors"]["gps"] is None
        current = vehicle.step(0, 0, 0, 0, .1)
        imu, gps = current["sensors"]["imu"], current["sensors"]["gps"]
        assert imu["time_s"] == pytest.approx(.12)
        assert gps["time_s"] == pytest.approx(.102)
        assert gps["sequence"] == 1 and gps["has_3d_fix"]
        assert gps["latitude_deg"] == pytest.approx(35)
        assert gps["longitude_deg"] == pytest.approx(129)
        assert 12.05 < gps["altitude_m"] < 12.2
        assert imu["specific_force_mps2"][2] == pytest.approx(-9.80665, abs=.01)
        assert vehicle.observe() == current


def test_models_have_distinct_measured_rotor_speeds_and_step_is_bounded():
    rpm = []
    for model in ("compact", "camera", "utility"):
        with DroneRuntime(model) as vehicle:
            with pytest.raises(ValueError):
                vehicle.step(0, 0, 0, 0, float("nan"))
            vehicle.step(0, 0, 1, 0, 2)
            rpm.append(vehicle.step(0, 0, 0, 0, 4)["rotors_rpm"][0])
        with pytest.raises(RuntimeError):
            vehicle.observe()
    assert rpm[0] > rpm[1] > rpm[2] > 500


def test_modeled_instruments_are_sampled_and_respond_to_height_and_heading():
    with DroneRuntime("camera", heading_deg=90, home=(35, 129, 4)) as vehicle:
        ground = vehicle.step(0, 0, 0, 0, .12)["sensors"]
        baro, mag, beam = (ground[k] for k in ("barometer", "magnetometer", "rangefinder"))
        assert (baro["sequence"], mag["sequence"], beam["sequence"]) == (3, 6, 2)
        assert baro["time_s"] == pytest.approx(.120)
        assert beam["time_s"] == pytest.approx(.102)
        assert beam["valid"] and beam["distance_m"] == pytest.approx(.096, abs=.001)
        assert baro["altitude_m"] == pytest.approx(4.096, abs=.001)
        assert 100_000 < baro["pressure_pa"] < 102_000
        assert mag["heading_deg"] == pytest.approx(90, abs=.01)
        assert mag["field_body_ut"][1] < -15
        sensors = vehicle.step(0, 0, 1.5, 10, 4)["sensors"]
        assert sensors["barometer"]["pressure_pa"] < baro["pressure_pa"] - 45
        assert sensors["rangefinder"]["distance_m"] > 4
        assert sensors["magnetometer"]["heading_deg"] > 110


def test_profiles_have_distinct_flight_response_to_the_same_input():
    speeds = []
    for model in ("compact", "camera", "utility"):
        with DroneRuntime(model) as vehicle:
            vehicle.step(0, 0, 1, 0, 3)
            speeds.append(vehicle.step(3, 0, 0, 0, 1)["north_mps"])
    assert speeds[0] > speeds[1] + .12
    assert speeds[1] > speeds[2] + .12


@pytest.mark.parametrize("model", ["compact", "camera", "utility"])
def test_windy_return_to_launch_at_interactive_step_rate(model):
    with DroneRuntime(model, wind_ned_mps=(3, -2, 0)) as vehicle:
        vehicle.step(0, 0, 1.2, 0, 6)
        travelled = vehicle.step(4, 2, 0, 0, 8)
        assert travelled["north_m"] > 20 and travelled["east_m"] > 10
        current = travelled
        for _ in range(400):
            north, east = (max(-4, min(4, -.7 * current[key])) for key in ("north_m", "east_m"))
            current = vehicle.step(north, east, 0, 0, .05)
        assert math.hypot(current["north_m"], current["east_m"]) < .1
        assert vehicle.step(0, 0, -1, 0, 12)["grounded"]


def test_beam_no_return_above_instrument_range():
    with DroneRuntime("utility") as vehicle:
        assert "nacelles" not in vehicle.observe()
        beam = vehicle.step(0, 0, 3, 0, 20)["sensors"]["rangefinder"]
        assert not beam["valid"] and beam["distance_m"] is None


def test_mini_reports_both_measured_hinges_during_a_reversal():
    with DroneRuntime("kp2_mini") as vehicle:
        def check(state):
            observed = state["nacelles"]
            angles, rates = observed["tilt_from_vertical_deg"], observed["tilt_rate_deg_s"]
            targets = observed["tilt_target_from_vertical_deg"]
            assert len(angles) == len(targets) == len(rates) == 2
            assert all(0 <= value <= 90 + 1e-10 for value in angles + targets)
            assert state["front_tilt_deg"] == pytest.approx(90. - sum(angles) / 2)
            return angles, rates, targets

        assert check(vehicle.observe()) == ([0., 0.], [0., 0.], [0., 0.])
        old, prior, _ = check(vehicle.step(0, 0, 2, 0, 6.))
        vehicle.set_cruise(True)
        speeds = []
        dt = .006
        for i in range(2100):
            if i == 1100:
                vehicle.set_cruise(False)
            angles, rates, targets = check(vehicle.step(0, 0, 0, 0, dt))
            for last, angle, previous, rate in zip(old, angles, prior, rates):
                assert rate == pytest.approx((angle - last) / dt, abs=1.e-8)
                assert abs(rate) <= 28. + 1.e-8
                assert abs(rate - previous) <= 200. * dt + 1.e-8
            speeds.append((rates, max(abs(t - a) for t, a in zip(targets, angles))))
            old, prior = angles, rates
        for axis in range(2):
            assert max(r[axis] for r, _ in speeds) > 1.
            assert min(r[axis] for r, _ in speeds) < -1.
        assert max(lag for _, lag in speeds) > .25


def test_winged_vtols_report_their_control_surfaces_by_package_link():
    with DroneRuntime("camera") as quad:
        assert "surfaces_deg" not in quad.step(0, 0, 2, 0, 1.)
    with DroneRuntime("vtol_pusher") as pusher:
        assert list(pusher.observe()["surfaces_deg"]) == ["MainWing"]
    with DroneRuntime("kp2_mini") as vehicle:
        assert vehicle.observe()["surfaces_deg"] == {"WingL": 0., "WingR": 0., "Elevator": 0.}
        vehicle.step(0, 0, 3, 0, 6.)
        vehicle.set_cruise(True)
        travel = math.degrees(.56) + 1e-9   # model.json `rotation-rate` of the three surfaces
        for _ in range(500):
            state = vehicle.step(0, 0, 0, 0, .04)
            assert all(abs(angle) <= travel for angle in state["surfaces_deg"].values())
        assert state["flight_regime"] == "cruise"
        level = state["surfaces_deg"]
        # Positive takes lift off a surface (trailing edge up): the tail surface holds the nose up in cruise.
        assert 2 < level["Elevator"] < 12 and abs(level["WingL"]) < 3 and abs(level["WingR"]) < 3
        for _ in range(150):
            state = vehicle.step(0, 0, 0, 14., .04)
        # A turn loads the wing: both wing surfaces add lift.
        turning = state["surfaces_deg"]
        assert state["roll_deg"] > 10
        assert turning["WingL"] < level["WingL"] - 3 and turning["WingR"] < level["WingR"] - 3


def test_a_library_without_the_surface_report_still_flies(monkeypatch):
    released = drone_runtime._library(drone_runtime._library_path())

    class Older:
        def __getattr__(self, name):
            if name == "aerodt_drone_surfaces_v5":
                raise AttributeError(name)
            return getattr(released, name)

    monkeypatch.setattr(drone_runtime, "_library", lambda path: Older())
    with DroneRuntime("kp2_mini") as vehicle:
        state = vehicle.step(0, 0, 2, 0, 2.)
        assert "surfaces_deg" not in state and state["altitude_m"] > 1 and "nacelles" in state


@pytest.mark.parametrize("model", ["compact", "camera", "utility", "hex_pro", "vtol_pusher", "kp2_mini"])
def test_centered_horizontal_stick_holds_takeoff_position_and_brakes_to_a_hover(model):
    with DroneRuntime(model, wind_ned_mps=(3, -2, 0)) as vehicle:
        vehicle.step(0, 0, 1.8, 0, 7)
        hover = vehicle.step(0, 0, 0, 0, 5)
        assert math.hypot(hover["north_m"], hover["east_m"]) < .22

        travel = vehicle.step(5, 3, 0, 0, 5)
        assert math.hypot(travel["north_mps"], travel["east_mps"]) > 4
        braking = [vehicle.step(0, 0, 0, 0, .05) for _ in range(200)]
        assert min((5*s["north_mps"] + 3*s["east_mps"]) / math.hypot(5, 3) for s in braking) > -.12
        settled, later = braking[119], braking[-1]
        assert math.hypot(later["north_m"] - settled["north_m"], later["east_m"] - settled["east_m"]) < .06
        assert abs(later["altitude_m"] - hover["altitude_m"]) < .18
