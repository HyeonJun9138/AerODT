"""Exercise runway wheel and wing dynamics through the public native ABI."""
import math

import pytest

from communication.python.drone_conventional_runtime import ConventionalDroneRuntime, load_profiles


@pytest.mark.parametrize("model", ["kp2_mini", "high_wing", "powered_glider"])
def test_wheel_roll_rotation_and_glide_landing(model):
    profile = load_profiles()[model]
    with ConventionalDroneRuntime(model, heading_deg=196.4, home=(37.548, 127.119, 15)) as plane:
        parked = plane.step(0, 1, 0, 1, 2)
        assert parked["grounded"] and parked["along_runway_m"] == pytest.approx(0, abs=.01)
        assert parked["sensors"]["gps"]["altitude_m"] == pytest.approx(15 + profile["body_clearance_m"])
        state = parked
        for _ in range(500):
            state = plane.step(1, 0, 0, 0, .04)
            assert state["grounded"]
            if state["airspeed_mps"] >= profile["rotation_speed_mps"]:
                break
        assert state["airspeed_mps"] >= profile["rotation_speed_mps"]
        assert 3 < state["along_runway_m"] < 100 and abs(state["cross_runway_m"]) < .1
        assert state["flight_phase"] == "ground_roll"
        climb = plane.step(1, .65, 0, 0, 3)
        assert climb["flight_phase"] == "airborne" and climb["altitude_m"] > 1
        assert climb["prop_rpm"] > 1000 and climb["north_m"] < 0
        loads = climb["runway_loads"]
        assert loads["thrust_n"] > 0 and abs(loads["elevator_deg"]) > .01
        assert all(loads[key] == 0 for key in ("normal_n", "longitudinal_n", "lateral_n", "grip_n"))
        assert abs(climb["heading_deg"] - 196.4) < .1
        for _ in range(1000):
            state = plane.step(0, -.12, 0, 0, .04)
            if state["grounded"]:
                break
        assert state["flight_phase"] == "landing_roll"
        assert state["ground_speed_mps"] > 1 and state["altitude_m"] == 0
        parked = plane.step(0, 0, 0, 0, 30)
        assert parked["ground_speed_mps"] < .1


@pytest.mark.parametrize("model", ["kp2_mini", "high_wing", "powered_glider"])
def test_braking_and_turning_use_the_same_tire_friction_limit(model):
    rotation = load_profiles()[model]["rotation_speed_mps"]
    with ConventionalDroneRuntime(model, wind_ned_mps=(0., 3., 0.)) as plane:
        state = plane.observe()
        assert state["runway_loads"]["normal_n"] == pytest.approx(load_profiles()[model]["mass_kg"] * 9.80665)
        for _ in range(300):
            state = plane.step(1., 0., 0., 0., .04)
            if state["airspeed_mps"] >= rotation:
                break
        saturated = False
        for _ in range(250):
            state = plane.step(0., 0., 0., 1., .008)
            loads = state["runway_loads"]
            x, y = loads["longitudinal_n"], loads["lateral_n"]
            force = math.hypot(x, y)
            assert force <= loads["grip_n"] + 1e-10
            assert 0 <= loads["grip_n"] <= .88 * loads["normal_n"] + 1e-10
            assert abs(loads["rudder_deg"]) <= 24.00001 and abs(loads["aileron_deg"]) <= 22.00001
            if x < -.01 and abs(y) > .1 and force == pytest.approx(loads["grip_n"]):
                saturated = True
        assert saturated
        assert plane.observe()["runway_loads"] == state["runway_loads"]


def test_wind_and_steering_use_runway_coordinates():
    with ConventionalDroneRuntime("high_wing", heading_deg=90, wind_ned_mps=(0, -2, 0),
                                  runway_length_m=8, runway_width_m=4) as plane:
        assert plane.observe()["airspeed_mps"] == pytest.approx(2)
        state = plane.step(.75, 0, 0, .35, 3)
        assert state["heading_deg"] > 95 and state["cross_runway_m"] > .1
        assert not state["on_runway"]
        assert state["grounded"] and state["east_m"] > 5
        assert state["sensors"]["imu"]["sequence"] > state["sensors"]["gps"]["sequence"]
        assert all(math.isfinite(state[key]) for key in ("pitch_deg", "roll_deg", "battery_pct"))


@pytest.mark.parametrize("model", ["kp2_mini", "high_wing", "powered_glider"])
def test_stationary_landing_gear_holds_heading_against_a_crosswind(model):
    with ConventionalDroneRuntime(model, heading_deg=16.34, wind_ned_mps=(0., 6., 0.)) as plane:
        parked = plane.step(0, 0, 0, 0, 6)
        assert parked["grounded"] and parked["on_runway"]
        assert abs(math.remainder(parked["heading_deg"] - 16.34, 360)) < 1
        assert parked["ground_speed_mps"] < .05
        accelerating = plane.step(1, 0, 0, 0, 2)
        assert accelerating["along_runway_m"] > 3 and accelerating["on_runway"]


@pytest.mark.parametrize("east_wind", [3., -3.])
def test_kp2_manual_crosswind_roll_and_airborne_drift(east_wind):
    heading = 16.34
    rotation_speed = load_profiles()["kp2_mini"]["rotation_speed_mps"]
    with ConventionalDroneRuntime("kp2_mini", heading_deg=heading, wind_ned_mps=(0., east_wind, 0.)) as plane:
        state = plane.step(0, 0, 0, 0, 4.6)
        rotating = False
        for tick in range(500):
            rotating |= state["airspeed_mps"] >= rotation_speed
            state = plane.step(min(1., tick * .04 * .4), float(rotating), 0, 0, .04)
            if not state["grounded"]:
                break
            if state["ground_speed_mps"] > 1.:
                track = math.degrees(math.atan2(state["east_mps"], state["north_mps"]))
                assert abs(math.remainder(track - state["heading_deg"], 360)) < 1
                assert abs(math.remainder(state["heading_deg"] - heading, 360)) < 1
                assert abs(state["cross_runway_m"]) < .15
        assert rotating and not state["grounded"] and state["on_runway"]

        plane.step(1, .4, 0, 0, 3)
        state = plane.step(.7, 0, 0, 0, 15)
        track = math.degrees(math.atan2(state["east_mps"], state["north_mps"]))
        air_course = math.degrees(math.atan2(state["east_mps"] - east_wind, state["north_mps"]))
        assert state["altitude_m"] > 2
        assert abs(math.remainder(air_course - state["heading_deg"], 360)) < 1
        assert math.copysign(1., east_wind) * math.remainder(track - state["heading_deg"], 360) > 4


@pytest.mark.parametrize("pedal", [-.4, .4])
def test_kp2_pilot_can_steer_away_from_the_runway_heading(pedal):
    with ConventionalDroneRuntime("kp2_mini", heading_deg=359, wind_ned_mps=(0., 3., 0.)) as plane:
        plane.step(.55, 0, 0, 0, 2)
        state = plane.step(.55, 0, 0, pedal, 1)
        turn = math.remainder(state["heading_deg"] - 359, 360)
        assert state["grounded"] and math.copysign(1., pedal) * turn > 5
        assert state["cross_runway_m"] * pedal > 0


def test_kp2_light_wheels_allow_drift_during_a_delayed_rotation():
    with ConventionalDroneRuntime("kp2_mini", heading_deg=16.34, wind_ned_mps=(0., 3., 0.)) as plane:
        plane.step(0, 0, 0, 0, 4.6)
        for tick in range(205):
            state = plane.step(min(1., tick * .04 * .4), 0, 0, 0, .04)
        track = math.degrees(math.atan2(state["east_mps"], state["north_mps"]))
        assert state["grounded"] and state["on_runway"] and state["ground_speed_mps"] > 17
        assert 1 < math.remainder(track - state["heading_deg"], 360) < 6
        assert 0 < state["cross_runway_m"] < 4


def test_reject_invalid_commands_and_release_native_handle():
    with ConventionalDroneRuntime("high_wing") as plane:
        initial = plane.observe()
        for args in ((1, 0, 0, 0, float("nan")), (-.1, 0, 0, 0, 1)):
            with pytest.raises(ValueError):
                plane.step(*args)
        assert plane.observe() == initial
    with pytest.raises(RuntimeError):
        plane.observe()


@pytest.mark.parametrize("model", ["kp2_mini", "high_wing", "powered_glider"])
def test_bank_changes_track_and_unpowered_stall_loses_lift(model):
    profile = load_profiles()[model]
    with ConventionalDroneRuntime(model, heading_deg=16.4) as plane:
        state = plane.observe()
        for _ in range(150):
            state = plane.step(1, 0, 0, 0, .04)
            if state["airspeed_mps"] >= profile["rotation_speed_mps"]:
                break
        plane.step(1, .55, 0, 0, 3)
        turn = plane.step(1, .22, -.4, 0, 5)
        assert turn["altitude_m"] > 8 and 290 < turn["heading_deg"] < 340
        assert -20 < turn["roll_deg"] < -14
        assert len(turn["rotors_rpm"]) == profile["prop_count"]
        assert turn["prop_rpm"] > 1000 and turn["battery_pct"] < 100
        for _ in range(150):
            stall = plane.step(0, 1, 0, 0, .04)
            if stall["stalled"]:
                break
        assert stall["stalled"] and stall["alpha_deg"] >= profile["stall_alpha_deg"]
        assert stall["airspeed_mps"] < profile["rotation_speed_mps"]
        sink = plane.step(0, 1, 0, 0, 1)
        assert sink["climb_mps"] < -.6 and not sink["grounded"]


def test_fixed_step_and_fractional_elapsed_are_independent_of_command_batching():
    with ConventionalDroneRuntime("kp2_mini") as batched, ConventionalDroneRuntime("kp2_mini") as split:
        expected = batched.step(.7, 0, 0, -.15, 1)
        for _ in range(25):
            split.step(.7, 0, 0, -.15, .017)
            actual = split.step(.7, 0, 0, -.15, .023)
        assert actual == expected


def test_kp2_runway_reports_forward_tilt_and_both_idle_aft_rotors():
    with ConventionalDroneRuntime("kp2_mini") as plane:
        parked = plane.observe()
        assert parked["rotors_rpm"] == [0.0, 0.0, 0.0, 0.0]
        for throttle, pitch, elapsed in ((1, 0, 2), (1, .6, 4), (0, 0, .2)):
            state = plane.step(throttle, pitch, 0, 0, elapsed)
            assert state["prop_rpm"] > 100
            assert state["rotors_rpm"] == [state["prop_rpm"], state["prop_rpm"], 0.0, 0.0]
            assert state["front_tilt_deg"] == 0.0
        assert not state["grounded"]
    for model in ("high_wing", "powered_glider"):
        with ConventionalDroneRuntime(model) as plane:
            state = plane.step(1, 0, 0, 0, .3)
            assert state["rotors_rpm"] == [state["prop_rpm"]]
            assert "front_tilt_deg" not in state


@pytest.mark.parametrize("model", ["kp2_mini", "high_wing", "powered_glider"])
def test_neutral_power_off_trims_above_stall_and_glides(model):
    profile = load_profiles()[model]
    with ConventionalDroneRuntime(model) as plane:
        while plane.observe()["airspeed_mps"] < profile["rotation_speed_mps"]:
            assert plane.step(1, 0, 0, 0, .04)["time_s"] < 10
        plane.step(1, .65, 0, 0, 2)
        plane.step(1, .32, 0, 0, 8)

        glide = plane.step(0, 0, 0, 0, 12)
        assert not glide["grounded"] and not glide["stalled"]
        assert glide["prop_rpm"] < 1
        assert .95 * profile["approach_speed_mps"] <= glide["airspeed_mps"] <= profile["cruise_speed_mps"]
        assert -2 < glide["climb_mps"] < -.35
        glide_ratio = glide["ground_speed_mps"] / -glide["climb_mps"]
        assert glide_ratio > {"kp2_mini": 7, "high_wing": 9, "powered_glider": 13}[model]
