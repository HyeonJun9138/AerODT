"""Exercise the airframe-specific propulsors through the dashboard's native bridge."""
import math

import pytest

from communication.python.drone_runtime import DroneRuntime


def test_hexa_lifts_translates_and_yaws_on_six_motors():
    with DroneRuntime("hex_pro") as drone:
        assert drone.observe()["rotors_rpm"] == [0] * 6
        drone.step(0, 0, 1.5, 0, 5)
        hover = drone.step(0, 0, 0, 0, 5)
        assert hover["altitude_m"] > 5 and abs(hover["climb_mps"]) < .1
        assert min(hover["rotors_rpm"]) > 500
        assert hover["flight_regime"] == "hover"
        move = drone.step(3, 2, 0, 12, 3)
        assert move["north_m"] > 3 and move["east_m"] > 2
        assert move["heading_deg"] > 20
        assert max(move["rotors_rpm"]) - min(move["rotors_rpm"]) > 1
        assert drone.step(0, 0, -1.5, 0, 12)["grounded"]


def test_vtol_uses_pusher_and_wing_then_recovers_lift_rotor_hover():
    with DroneRuntime("vtol_pusher") as drone:
        drone.step(0, 0, 2, 0, 7)
        hover = drone.step(0, 0, 0, 0, 5)
        assert hover["altitude_m"] > 9
        hover_rpm = hover["rotors_rpm"]
        assert len(hover_rpm) == 5 and hover_rpm[-1] == 0
        assert hover["wing_lift_n"] == pytest.approx(0, abs=.1)
        drone.set_cruise(True)
        accelerating = drone.step(0, 0, 0, 0, .4)
        assert accelerating["flight_regime"] == "transition_to_cruise"
        assert accelerating["rotors_rpm"][-1] > 500
        cruise = drone.step(0, 0, 0, 0, 18)
        assert cruise["flight_regime"] == "cruise"
        assert cruise["north_mps"] > 10 and abs(cruise["east_mps"]) < 1
        assert cruise["wing_lift_n"] > 0.5 * 4.8 * 9.80665
        assert sum(cruise["rotors_rpm"][:4]) < .8 * sum(hover_rpm[:4])
        assert abs(cruise["altitude_m"] - hover["altitude_m"]) < 3
        drone.set_cruise(False)
        slowing = drone.step(0, 0, 0, 0, .1)
        assert slowing["flight_regime"] == "transition_to_hover"
        recovered = drone.step(0, 0, 0, 0, 20)
        assert recovered["flight_regime"] == "hover" and recovered["rotors_rpm"][-1] < 1
        assert math.hypot(recovered["north_mps"], recovered["east_mps"]) < .25
        assert abs(recovered["climb_mps"]) < .15
        assert recovered["altitude_m"] > 4
        assert drone.step(0, 0, -2, 0, 20)["grounded"]

def test_vtol_cruise_stick_limits_keep_altitude_authority_in_wind():
    with DroneRuntime("vtol_pusher", heading_deg=90, wind_ned_mps=(-3, 4, 0)) as drone:
        drone.step(0, 0, 2, 0, 6)
        hover = drone.step(0, 0, 0, 0, 4)
        drone.set_cruise(True)
        fast = drone.step(0, 16, 0, 0, 20)
        assert abs(fast["altitude_m"] - hover["altitude_m"]) < 2
        assert 16 < fast["east_mps"] < 22 and abs(fast["north_mps"]) < 1
        slow = drone.step(0, -16, 0, 0, 15)
        assert 12 < slow["east_mps"] < fast["east_mps"] - 1
        drone.set_cruise(False)
        recovered = drone.step(0, 0, 0, 0, 14)
        assert math.hypot(recovered["east_mps"], recovered["north_mps"]) < .4
        assert abs(recovered["altitude_m"] - hover["altitude_m"]) < 3


@pytest.mark.parametrize("model", ["camera", "hex_pro", "vtol_pusher"])
def test_cruise_rejects_ground_selection_and_non_vtol_models(model):
    with DroneRuntime(model) as drone:
        with pytest.raises(ValueError):
            drone.set_cruise(True)
        with pytest.raises(ValueError):
            drone.set_cruise("false")
        if model != "vtol_pusher":
            drone.step(0, 0, 1, 0, 3)
            with pytest.raises(ValueError):
                drone.set_cruise(True)
        assert drone.set_cruise(False)["flight_regime"] == "hover"

def test_kp2_mini_front_tilts_transition_and_recover_to_vertical_landing():
    with DroneRuntime("kp2_mini") as drone:
        assert drone.observe()["front_tilt_deg"] == pytest.approx(90)
        assert drone.step(0, 0, 0, 0, .2)["grounded"]
        drone.step(0, 0, 2, 0, 7)
        hover = drone.step(0, 0, 0, 0, 5)
        assert hover["altitude_m"] > 8 and min(hover["rotors_rpm"]) > 800
        assert hover["front_tilt_deg"] == pytest.approx(90, abs=.3)
        drone.set_cruise(True)
        mid = drone.step(0, 0, 0, 0, 5)
        assert mid["flight_regime"] == "transition_to_cruise"
        assert 5 < mid["front_tilt_deg"] < 89
        cruise = drone.step(0, 0, 0, 0, 24)
        assert cruise["flight_regime"] == "cruise" and cruise["front_tilt_deg"] < 5
        assert cruise["north_mps"] > 13
        assert cruise["wing_lift_n"] > 0.7 * 3.9 * 9.80665
        assert max(cruise["rotors_rpm"][2:]) < .6 * max(hover["rotors_rpm"][2:])
        assert abs(cruise["altitude_m"] - hover["altitude_m"]) < 3
        drone.set_cruise(False)
        slowing = drone.step(0, 0, 0, 0, .15)
        assert slowing["flight_regime"] == "transition_to_hover"
        recovered = drone.step(0, 0, 0, 0, 28)
        assert recovered["front_tilt_deg"] > 89.5 and recovered["flight_regime"] == "hover"
        assert math.hypot(recovered["north_mps"], recovered["east_mps"]) < .35
        assert min(recovered["rotors_rpm"]) > 800
        assert drone.step(0, 0, -2, 0, 18)["grounded"]


def test_kp2_mini_centering_yaw_after_cruise_turn_holds_heading_in_hover():
    with DroneRuntime("kp2_mini", heading_deg=40, wind_ned_mps=(3, -2, 0)) as drone:
        drone.step(0, 0, 2, 0, 7)
        drone.set_cruise(True)
        assert drone.step(0, 0, 0, 0, 18)["flight_regime"] == "cruise"
        turn = drone.step(0, 0, 0, 8, 5)
        assert 58 < turn["heading_deg"] < 90
        drone.set_cruise(False)
        settled = drone.step(0, 0, 0, 0, 18)
        held = drone.step(0, 0, 0, 0, 7)
        assert settled["front_tilt_deg"] > 89.5 and abs(held["climb_mps"]) < .1
        assert abs(math.remainder(held["heading_deg"] - settled["heading_deg"], 360)) < 1


def test_kp2_mini_full_cruise_turn_respects_available_lateral_acceleration():
    with DroneRuntime("kp2_mini") as drone:
        drone.step(0, 0, 2, 0, 6)
        drone.set_cruise(True)
        cruise = drone.step(0, 0, 0, 0, 16)
        turned = drone.step(0, 0, 0, 65, 12)
        assert turned["flight_regime"] == "cruise" and turned["front_tilt_deg"] < 5
        assert 95 < turned["heading_deg"] < 155
        assert math.hypot(turned["north_mps"], turned["east_mps"]) > 14
        assert abs(turned["altitude_m"] - cruise["altitude_m"]) < 1.5


@pytest.mark.parametrize("model", ["vtol_pusher", "kp2_mini"])
def test_wing_supported_turn_keeps_forward_airspeed_and_stays_coordinated(model):
    wn, we = 2.6, -.9
    with DroneRuntime(model, wind_ned_mps=(wn, we, 0)) as drone:
        drone.step(0, 0, 2, 0, 7)
        drone.set_cruise(True)
        cruise = drone.step(0, 0, 0, 0, 22)
        assert cruise["flight_regime"] == "cruise"
        turn = [drone.step(0, 0, 0, 40, .05) for _ in range(160)]
        headings = [math.degrees(math.atan2(s["east_mps"] - we, s["north_mps"] - wn)) for s in turn]
        slip = [abs(math.remainder(course - s["heading_deg"], 360)) for course, s in zip(headings, turn)]
        assert max(slip) < 14
        assert min(math.hypot(s["north_mps"] - wn, s["east_mps"] - we) for s in turn) > 11
        assert 35 < math.remainder(turn[-1]["heading_deg"] - cruise["heading_deg"], 360) < 105
        assert 5 < max(s["roll_deg"] for s in turn) < 35
        assert abs(turn[-1]["altitude_m"] - cruise["altitude_m"]) < 2
