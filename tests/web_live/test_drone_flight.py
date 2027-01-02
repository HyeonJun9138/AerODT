import json
import math
from pathlib import Path

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from communication.python.drone_conventional_runtime import ConventionalDroneRuntime, load_profiles
from communication.python.drone_runtime import DroneRuntime, load_profiles as load_multirotor_profiles
from server.web_dashboard.domains.drone import drone_router, wind_ned
from solutions.aam.flight_simulation.mission.catalog import read_catalog, read_runway_catalog
from solutions.aam.flight_simulation.mission.conventional_flight import ConventionalFlight
from solutions.aam.flight_simulation.mission.flight import DroneFlight
from solutions.aam.flight_simulation.mission.scenarios import scenario_catalog

ROOT = Path(__file__).resolve().parents[2]
ASSETS = ROOT / "models/visual_assets/aircraft/civilian"


SITE = {
    "range_m": 420,
    "origin": {"latitude": 37.54, "longitude": 127.07, "height_m": 34},
    "landmarks": [{"id": "engineering", "label": "공학관", "north_m": 48, "east_m": 34, "height_m": 13}],
    "buildings": [{"label": "연습관", "footprint": [[18, 18], [35, 18], [35, 35], [18, 35]], "height_m": 19}],
}
PROFILE = {"id": "camera", "speed_mps": 15, "climb_mps": 4, "descent_mps": 3,
           "yaw_rate_deg_s": 105, "endurance_minutes": 27, "clearance_m": .13, "rotor_span_m": .6}


@pytest.mark.parametrize("runway", [False, True])
def test_live_wind_reaches_the_same_aircraft_without_reset(runway):
    if runway:
        cfg = read_runway_catalog(ROOT / "data/simulation/drone/gwangnaru_runway.json", load_profiles(), ASSETS)
        model = cfg["models"][0]
        runtime = ConventionalDroneRuntime(model["id"], heading_deg=cfg["site"]["heading_deg"])
        flight = ConventionalFlight(runtime, cfg["site"], model, cfg["scenarios"][0])
    else:
        runtime = DroneRuntime("camera")
        flight = DroneFlight(runtime, SITE, PROFILE, {"id": "free", "waypoints": []})
    with runtime:
        before = flight.step(.04)
        flight.action("wind", dict(speed_mps=6, from_deg=90))
        current = flight.snapshot()
        assert current["time_s"] == before["time_s"]
        assert current["wind"]["ned_mps"] == pytest.approx((0, -6, 0))
        if runway:
            assert current["airspeed_mps"] == pytest.approx(6, abs=.01)
        for bad in [None, True, {}, dict(speed_mps=16, from_deg=0), dict(speed_mps=3, from_deg=False)]:
            with pytest.raises(ValueError):
                flight.action("wind", bad)
        assert flight.step(.04)["wind"]["speed_mps"] == 6
        flight.action("wind", dict(speed_mps=0, from_deg=225))
        assert flight.step(.04)["wind"]["speed_mps"] == 0


class TestAircraft:
    __test__ = False

    def __init__(self, **state):
        self.state = {"north_m": 0., "east_m": 0., "altitude_m": 0., "heading_deg": 0.,
                      "grounded": True, "time_s": 0., "pitch_deg": 0., "roll_deg": 0.,
                      "north_mps": 0., "east_mps": 0., "climb_mps": 0.,
                      "rotors_rpm": [0.] * 4, "sensors": {}, **state}

    def observe(self):
        return dict(self.state)

    def step(self, north, east, climb, yaw, elapsed):
        self.state["time_s"] += elapsed
        self.state["north_mps"] = north
        self.state["east_mps"] = east
        self.state["climb_mps"] = climb
        self.state["north_m"] += north * elapsed
        self.state["east_m"] += east * elapsed
        self.state["altitude_m"] = max(0, self.state["altitude_m"] + climb * elapsed)
        self.state["grounded"] = self.state["altitude_m"] == 0
        self.state["heading_deg"] = (self.state["heading_deg"] + yaw * elapsed) % 360
        return self.observe()

    def close(self):
        pass


def make_flight(aircraft=None, *, scenario="free", mode="normal"):
    options = {item["id"]: item for item in scenario_catalog(SITE)}
    return DroneFlight(aircraft or TestAircraft(), SITE, PROFILE, options[scenario], mode=mode)


def test_keyboard_is_body_relative_and_sport_has_a_larger_speed_limit():
    aircraft = TestAircraft(altitude_m=18, grounded=False, heading_deg=90)
    flight = make_flight(aircraft, mode="cinema")
    flight.set_input({"forward": 1, "right": 0, "climb": 0, "yaw": 0})
    cinema_speed = flight.step(.04)["east_mps"]
    flight.action("mode", "sport")
    sport = flight.step(.04)
    assert 0 < cinema_speed < sport["east_mps"] == PROFILE["speed_mps"]
    assert abs(sport["north_mps"]) < 1e-9


@pytest.mark.parametrize("family", ["multirotor", "conventional"])
def test_playback_uses_the_same_ground_and_airborne_controls_per_flight(family):
    if family == "multirotor":
        flight = make_flight()
    else:
        cfg = read_runway_catalog(ROOT / "data/simulation/drone/gwangnaru_runway.json", load_profiles(), ASSETS)
        aircraft = TestAircraft(on_runway=True, along_runway_m=0., heading_deg=cfg["site"]["heading_deg"])
        flight = ConventionalFlight(aircraft, cfg["site"], cfg["models"][0], cfg["scenarios"][0])
    other = make_flight()
    for value in (True, "2", 3, 0, 9):
        with pytest.raises(ValueError, match="배속"):
            flight.action("playback_speed", value)
    for speed in (2, 4, 8, 1):
        flight.action("playback_speed", speed)
        assert flight.snapshot()["playback_requested"] == speed
        assert other.snapshot()["playback_requested"] == 1
    flight.action("pause")
    flight.action("playback_speed", 8)
    assert flight.step(.04)["time_s"] == 0.


def test_takeoff_pause_return_and_landing_cycle():
    flight = make_flight()
    flight.action("takeoff")
    for _ in range(100):
        state = flight.step(.04)
    assert state["phase"] == "flying"
    assert 2.2 < state["altitude_m"] < 3.0
    flight.action("pause")
    assert flight.step(.04)["time_s"] == state["time_s"]
    flight.action("pause")
    flight.set_input({"forward": 1})
    for _ in range(100):
        state = flight.step(.04)
    assert state["north_m"] > 1
    flight.action("return")
    for _ in range(2200):
        state = flight.step(.04)
        if state["phase"] == "ready":
            break
    assert state["grounded"] and math.hypot(state["north_m"], state["east_m"]) < 2.5


def test_building_contact_ends_movement_and_exposes_hit_name():
    aircraft = TestAircraft(north_m=20, east_m=20, altitude_m=10, grounded=False)
    flight = make_flight(aircraft)
    state = flight.step(.04)
    assert state["phase"] == "collision"
    assert state["obstacle"] == "연습관"
    assert flight.step(.04)["time_s"] == state["time_s"]


def test_photo_mission_needs_the_camera_framed_on_the_subject():
    options = {item["id"]: item for item in scenario_catalog(SITE)}
    photo = options["photo"]
    point, subject = photo["waypoints"][0], photo["subject"]
    aircraft = TestAircraft(north_m=point["north_m"], east_m=point["east_m"],
                            altitude_m=point["altitude_m"], grounded=False, heading_deg=180)
    flight = DroneFlight(aircraft, SITE, PROFILE, photo)
    flight.action("photo")
    assert not flight.snapshot()["mission"]["complete"]
    delta_north = subject["north_m"] - point["north_m"]
    delta_east = subject["east_m"] - point["east_m"]
    aircraft.state["heading_deg"] = math.degrees(math.atan2(delta_east, delta_north)) % 360
    pitch = math.degrees(math.atan2(subject["height_m"] - point["altitude_m"], math.hypot(delta_north, delta_east)))
    flight.action("gimbal", pitch)
    flight.action("photo")
    assert flight.snapshot()["mission"]["complete"]


def test_non_finite_axes_and_unknown_modes_are_rejected():
    flight = make_flight()
    with pytest.raises(ValueError):
        flight.set_input({"forward": float("nan")})
    with pytest.raises(ValueError):
        flight.action("mode", "warp")


def test_photo_acknowledgment_scores_the_frame_before_encoding():
    photo = next(item for item in scenario_catalog(SITE) if item["id"] == "photo")
    point, subject = photo["waypoints"][0], photo["subject"]
    north, east = subject["north_m"] - point["north_m"], subject["east_m"] - point["east_m"]
    direction = math.degrees(math.atan2(east, north)) % 360
    pitch = math.degrees(math.atan2(subject["height_m"] - point["altitude_m"], math.hypot(north, east)))
    aircraft = TestAircraft(**point, grounded=False, heading_deg=direction)
    flight = DroneFlight(aircraft, SITE, PROFILE, photo)
    flight.action("gimbal", pitch)
    frame = flight.snapshot()
    assert frame["mission"]["photo_ready"]
    aircraft.state["heading_deg"] = (direction + 180) % 360
    flight.action("gimbal", -75)
    assert not flight.snapshot()["mission"]["photo_ready"]
    flight.capture(frame)
    assert flight.snapshot()["mission"]["complete"]


def test_catalog_separates_airframe_families_and_preserves_default_config(tmp_path):
    app = FastAPI()
    app.include_router(drone_router(ROOT, tmp_path))
    with TestClient(app) as client:
        default = client.get("/api/v1/drone/config").json()
        fixed_wing = client.get("/api/v1/drone/config?family=conventional").json()
        assert default["family"] == "multirotor"
        assert {item["id"]: len(item["propellers"]) for item in default["models"]} == {
            "compact": 4, "camera": 4, "utility": 4, "hex_pro": 6, "vtol_pusher": 5, "kp2_mini": 4,
        }
        assert {item["id"]: len(item["propellers"]) for item in fixed_wing["models"]} == {
            "kp2_mini": 4, "high_wing": 1, "powered_glider": 1,
        }
        vertical_kp2 = next(model for model in default["models"] if model["id"] == "kp2_mini")
        runway_kp2 = next(model for model in fixed_wing["models"] if model["id"] == "kp2_mini")
        assert vertical_kp2["model_url"] == runway_kp2["model_url"]
        assert vertical_kp2["propellers"] == runway_kp2["propellers"]
        assert vertical_kp2["tilt"] == runway_kp2["tilt"] == {
            "nodes": ["DRONE_TILT_FL", "DRONE_TILT_FR"], "axis": [-1, 0, 0],
        }
        assert vertical_kp2["front_tilt_default_deg"] == 90 and runway_kp2["front_tilt_default_deg"] == 0
        departure = next(scenario for scenario in fixed_wing["scenarios"] if scenario["id"] == "departure")
        first, last = departure["waypoints"]
        paths = departure["departure_paths"]
        assert set(paths) == {"kp2_mini", "high_wing", "powered_glider"}
        assert len({path[1][0] for path in paths.values()}) == 3
        for path in paths.values():
            assert path[0] == [0, 0, 0]
            assert path[-1] == [last["north_m"], last["east_m"], last["altitude_m"]]
            assert 0 < min(math.hypot(north - first["north_m"], east - first["east_m"])
                           for north, east, _ in path) < 22
        assert client.get("/api/v1/drone/config?family=unknown").status_code == 422
        with client.websocket_connect("/api/v1/drone/flight") as socket:
            socket.send_json({"type": "start", "family": "conventional", "model": "hex_pro", "scenario": "free"})
            assert socket.receive_json()["type"] == "error"


@pytest.mark.parametrize("model_id", ["kp2_mini", "high_wing", "powered_glider"])
@pytest.mark.parametrize("wind", [(0., 0., 0.), (2.6, -.9, 0.), (-1.553, 5.796, 0.)],
                         ids=["calm", "light", "crosswind_6mps"])
def test_runway_departure_rolls_before_liftoff_and_turns_to_the_river(model_id, wind):
    config = read_runway_catalog(ROOT / "data/simulation/drone/gwangnaru_runway.json", load_profiles(), ASSETS)
    site, mission = config["site"], config["scenarios"][0]
    profile = next(model for model in config["models"] if model["id"] == model_id)
    with ConventionalDroneRuntime(model_id, heading_deg=site["heading_deg"], wind_ned_mps=wind) as runtime:
        flight = ConventionalFlight(runtime, site, profile, mission)
        assert flight.snapshot()["grounded"]
        flight.action("takeoff")
        for _ in range(250):
            state = flight.step(.04)
            if not state["grounded"]:
                break
            assert state["on_runway"] and abs(state["cross_runway_m"]) < 2
        assert not state["grounded"] and 8 < state["along_runway_m"] < 55
        if model_id == "kp2_mini":
            assert state["front_tilt_deg"] == 0
            assert state["rotors_rpm"][0] > 1000 and state["rotors_rpm"][2:] == [0., 0.]
        for _ in range(600):
            state = flight.step(.04)
            if state["mission"]["complete"]:
                break
        assert state["mission"]["complete"] and not state["departure_assist"]
        assert state["east_m"] < -45 and state["altitude_m"] > 10 and state["heading_deg"] > 230


def test_runway_kp2c_panels_follow_the_flight_models_surfaces():
    from solutions.aam.flight_simulation.mission.catalog import kp2c_runway_panels

    def loads(aileron=0., elevator=0., rudder=0.):
        return dict(aileron_deg=aileron, elevator_deg=elevator, rudder_deg=rudder)

    # Left aileron, right aileron, left ruddervator, right ruddervator: positive with the trailing edge down.
    assert kp2c_runway_panels(loads(aileron=5)) == [5, -5, 0, 0]          # rolling right
    assert kp2c_runway_panels(loads(elevator=4)) == [0, 0, -4, -4]        # nose up
    assert kp2c_runway_panels(loads(rudder=3)) == [0, 0, -3, 3]           # nose right
    assert kp2c_runway_panels(loads(-22, 25, 24)) == [-20, 20, -23, -1]   # held at the as-built stops

    config = read_runway_catalog(ROOT / "data/simulation/drone/gwangnaru_runway.json", load_profiles(), ASSETS)
    site = config["site"]
    free = next(scenario for scenario in config["scenarios"] if scenario["id"] == "free")
    models = {model["id"]: model for model in config["models"]}
    # Only the KP2C is drawn with separate panels.
    with ConventionalDroneRuntime("high_wing", heading_deg=site["heading_deg"]) as runtime:
        assert "surface_deg" not in ConventionalFlight(runtime, site, models["high_wing"], free).step(.04)
    with ConventionalDroneRuntime("kp2_mini", heading_deg=site["heading_deg"]) as runtime:
        flight = ConventionalFlight(runtime, site, models["kp2_mini"], free)
        assert flight.snapshot()["surface_deg"] == pytest.approx([0, 0, 0, 0], abs=.5)
        flight.action("takeoff")
        for _ in range(400):
            state = flight.step(.04)
            if not state["departure_assist"]:
                break
        # Free flight hands the aircraft back once it is clear of the ground.
        assert state["altitude_m"] >= 8 and not state["departure_assist"]
        flight.set_input({"right": 1})
        for _ in range(5):
            state = flight.step(.04)
        left, right, tail_left, tail_right = state["surface_deg"]
        assert left > 3 and right == -left
        assert state["surface_deg"] == kp2c_runway_panels(state["runway_loads"])
        flight.set_input({"climb": 1})
        for _ in range(5):
            state = flight.step(.04)
        assert max(state["surface_deg"][2:]) < -3
        assert state["runway_loads"]["elevator_deg"] > 3


@pytest.mark.parametrize("model_id", ["kp2_mini", "high_wing", "powered_glider"])
def test_runway_headwind_does_not_push_the_parked_aircraft_off_the_start(model_id):
    config = read_runway_catalog(ROOT / "data/simulation/drone/gwangnaru_runway.json", load_profiles(), ASSETS)
    site = config["site"]
    profile = next(model for model in config["models"] if model["id"] == model_id)
    with ConventionalDroneRuntime(model_id, heading_deg=site["heading_deg"], wind_ned_mps=(-9., 0., 0.)) as runtime:
        flight = ConventionalFlight(runtime, site, profile, config["scenarios"][0])
        flight.action("takeoff")
        for _ in range(180):
            state = flight.step(.04)
            assert state["departure_assist"]
            assert state["along_runway_m"] >= -1e-3
            if not state["grounded"]:
                break
        assert not state["grounded"] and state["ground_speed_mps"] > .35 * profile["rotation_speed_mps"]


@pytest.mark.parametrize("wind", [(-9., 0., 0.), (0., 9., 0.), (-6.364, 6.364, 0.)],
                         ids=["north", "west", "northwest"])
def test_glider_follows_its_departure_track_when_large_crab_angles_are_required(wind):
    config = read_runway_catalog(ROOT / "data/simulation/drone/gwangnaru_runway.json", load_profiles(), ASSETS)
    site = config["site"]
    profile = next(model for model in config["models"] if model["id"] == "powered_glider")
    with ConventionalDroneRuntime(profile["id"], heading_deg=site["heading_deg"], wind_ned_mps=wind) as runtime:
        flight = ConventionalFlight(runtime, site, profile, config["scenarios"][0])
        flight.action("takeoff")
        for _ in range(1200):
            state = flight.step(.04)
            assert not state["stalled"]
            if state["mission"]["complete"]:
                break
        assert state["mission"]["complete"] and state["east_m"] < -45


def test_glider_rounds_the_river_corner_without_banking_back_and_forth():
    config = read_runway_catalog(ROOT / "data/simulation/drone/gwangnaru_runway.json", load_profiles(), ASSETS)
    site, mission = config["site"], config["scenarios"][0]
    profile = next(model for model in config["models"] if model["id"] == "powered_glider")
    wind = wind_ned({"speed_mps": 6, "from_deg": 315})
    with ConventionalDroneRuntime(profile["id"], heading_deg=site["heading_deg"], wind_ned_mps=wind) as runtime:
        flight = ConventionalFlight(runtime, site, profile, mission)
        flight.action("takeoff")
        turn_banks = []
        for _ in range(1000):
            state = flight.step(.04)
            if state["mission"]["index"] == 1:
                turn_banks.append(state["roll_deg"])
            if state["mission"]["complete"]:
                break
        assert state["mission"]["complete"]
        assert min(turn_banks) < -6
        assert max(turn_banks) < 5


def test_departure_assist_hands_back_control_after_a_missed_gate():
    config = read_runway_catalog(ROOT / "data/simulation/drone/gwangnaru_runway.json", load_profiles(), ASSETS)
    site, mission = config["site"], config["scenarios"][0]
    profile = next(model for model in config["models"] if model["id"] == "kp2_mini")
    with ConventionalDroneRuntime(profile["id"], heading_deg=site["heading_deg"]) as runtime:
        flight = ConventionalFlight(runtime, site, profile, mission)
        flight.set_input({"forward": 1})
        for _ in range(44):
            flight.step(.04)
        flight.clear_input()
        for _ in range(750):
            state = flight.step(.04)
            if state["along_runway_m"] >= 100:
                break
        assert state["grounded"] and 100 <= state["along_runway_m"] < 110
        flight.action("takeoff")
        for _ in range(900):
            state = flight.step(.04)
            if not state["departure_assist"]:
                break
        assert state["phase"] == "flying" and not state["departure_assist"]
        assert state["mission"]["index"] == 0 and not state["mission"]["complete"]
        assert state["departure_assist_end_reason"] == "missed_gate"


@pytest.mark.parametrize("model_id", ["vtol_pusher", "kp2_mini"])
def test_campus_vtol_can_transition_after_takeoff_and_return_to_hover_without_contact(model_id):
    config = read_catalog(ROOT / "data/simulation/drone/konkuk_campus.json", load_multirotor_profiles(), ASSETS)
    profile = next(model for model in config["models"] if model["id"] == model_id)
    with DroneRuntime(profile["id"], heading_deg=profile["heading_deg"]) as runtime:
        flight = DroneFlight(runtime, config["site"], profile, config["scenarios"][0])
        flight.action("takeoff")
        for _ in range(300):
            state = flight.step(.04)
            if state["phase"] == "flying":
                break
        assert state["altitude_m"] >= 4.
        if model_id == "kp2_mini":
            assert state["front_tilt_deg"] == pytest.approx(90.) and all(state["rotors_rpm"])
        flight.action("cruise", True)
        for _ in range(360):
            state = flight.step(.04)
            assert state["obstacle"] is None
            if state["flight_regime"] == "cruise":
                break
        assert state["flight_regime"] == "cruise"
        if model_id == "kp2_mini":
            assert state["front_tilt_deg"] < 5 and state["rotors_rpm"][0] > 1_000
        else:
            assert state["rotors_rpm"][4] > 1_000
        flight.action("cruise", False)
        for _ in range(430):
            state = flight.step(.04)
            assert state["obstacle"] is None
            if state["flight_regime"] == "hover":
                break
        assert state["flight_regime"] == "hover" and not state["cruise_requested"]
        if model_id == "kp2_mini":
            assert state["front_tilt_deg"] > 89


@pytest.mark.parametrize("model_id", ["vtol_pusher", "kp2_mini"])
def test_vtol_side_key_banks_the_aircraft_instead_of_strafing_in_cruise(model_id):
    config = read_catalog(ROOT / "data/simulation/drone/gwangnaru_rotor.json", load_multirotor_profiles(), ASSETS)
    profile = next(model for model in config["models"] if model["id"] == model_id)
    with DroneRuntime(model_id, heading_deg=profile["heading_deg"]) as runtime:
        flight = DroneFlight(runtime, config["site"], profile, config["scenarios"][0])
        flight.action("takeoff")
        for _ in range(200):
            cruise = flight.step(.04)
        flight.action("cruise", True)
        for _ in range(450):
            cruise = flight.step(.04)
            if cruise["flight_regime"] == "cruise":
                break
        assert cruise["flight_regime"] == "cruise"
        flight.set_input({"right": 1})
        for _ in range(125):
            turned = flight.step(.04)
        assert math.remainder(turned["heading_deg"] - cruise["heading_deg"], 360) > 22
        assert turned["roll_deg"] > 5


def test_field_kp2c_panels_follow_the_flight_models_surfaces():
    from solutions.aam.flight_simulation.mission.catalog import kp2c_field_panels

    # Left aileron, right aileron, left ruddervator, right ruddervator: positive with the trailing edge down.
    # The flight model's surfaces are positive with the trailing edge up; both ruddervators follow its one tail surface.
    assert kp2c_field_panels({"WingL": -7., "WingR": -6., "Elevator": 5.}, 16., 8.) == [7, 6, -5, -5]
    assert kp2c_field_panels({"WingL": -32., "WingR": 32., "Elevator": -32.}, 8., 8.) == [20, -20, 23, 23]   # as-built stops
    # Below the speed at which the wing takes over, a panel is drawn by the dynamic pressure it has.
    assert kp2c_field_panels({"WingL": -32., "WingR": -32., "Elevator": -32.}, 4., 8.) == [8, 8, 8, 8]
    assert kp2c_field_panels({"WingL": -32., "WingR": -32., "Elevator": 32.}, 0., 8.) == [0, 0, 0, 0]

    config = read_catalog(ROOT / "data/simulation/drone/gwangnaru_rotor.json", load_multirotor_profiles(), ASSETS)
    models = {model["id"]: model for model in config["models"]}
    # Only the KP2C is drawn with separate panels.
    with DroneRuntime("vtol_pusher", heading_deg=models["vtol_pusher"]["heading_deg"]) as runtime:
        assert "surface_deg" not in DroneFlight(runtime, config["site"], models["vtol_pusher"], config["scenarios"][0]).step(.04)
    profile = models["kp2_mini"]
    # The package's attached-flow speed (model.json `front-tilt-control`).
    assert profile["wing_speed_mps"] == 8

    def drawn(state, wind=(0., 0., 0.)):
        airspeed = math.hypot(state["north_mps"] - wind[0], state["east_mps"] - wind[1], state["climb_mps"] + wind[2])
        return kp2c_field_panels(state["surfaces_deg"], airspeed, profile["wing_speed_mps"])

    with DroneRuntime("kp2_mini", heading_deg=profile["heading_deg"]) as runtime:
        flight = DroneFlight(runtime, config["site"], profile, config["scenarios"][0])
        assert flight.snapshot()["surface_deg"] == [0, 0, 0, 0]
        flight.action("takeoff")
        for _ in range(200):
            state = flight.step(.04)
        flight.action("cruise", True)
        for _ in range(450):
            state = flight.step(.04)
            assert state["surface_deg"] == drawn(state)
        assert state["flight_regime"] == "cruise"
        level = state["surface_deg"]
        # Cruise is flown above that speed: the panels are the flight model's surfaces, the ruddervators holding
        # the nose up with their trailing edges up.
        assert level == [-state["surfaces_deg"][key] for key in ("WingL", "WingR", "Elevator", "Elevator")]
        assert level[2] == level[3] and -12 < level[2] < -2
        flight.set_input({"right": 1})
        for _ in range(125):
            state = flight.step(.04)
        # A turn loads the wing: both ailerons go down to add lift.
        assert state["roll_deg"] > 5
        assert state["surface_deg"][0] > level[0] + 3 and state["surface_deg"][1] > level[1] + 3
    # In a wind the model throws its surfaces to their stops from the pad on, and moving off in a hover too, where
    # they carry almost nothing: the panels stay near neutral until the air is fast enough to load them.
    wind = (0., 3., 0.)
    with DroneRuntime("kp2_mini", heading_deg=profile["heading_deg"], wind_ned_mps=wind) as runtime:
        flight = DroneFlight(runtime, config["site"], profile, config["scenarios"][0])
        flight.action("takeoff")
        slow_and_thrown = 0
        for step in range(300):
            if step == 200:
                flight.set_input({"forward": 1})
            state = flight.step(.04)
            assert state["flight_regime"] == "hover" and state["surface_deg"] == drawn(state, wind)
            airspeed = math.hypot(state["north_mps"] - wind[0], state["east_mps"] - wind[1], state["climb_mps"])
            if airspeed < 4 and max(abs(angle) for angle in state["surfaces_deg"].values()) > 20:
                slow_and_thrown += 1
                assert max(abs(angle) for angle in state["surface_deg"]) <= 8
        assert slow_and_thrown > 50


@pytest.mark.parametrize("wind_speed,wind_from", [(6., 90), (6., 225), (6., 270), (9., 90)],
                         ids=["tailwind", "quartering_headwind", "headwind", "strong_tailwind"])
def test_kp2_mini_sustains_cruise_after_low_altitude_conversion_in_wind(wind_speed, wind_from):
    config = read_catalog(ROOT / "data/simulation/drone/gwangnaru_rotor.json", load_multirotor_profiles(), ASSETS)
    profile = next(model for model in config["models"] if model["id"] == "kp2_mini")
    wind = wind_ned({"speed_mps": wind_speed, "from_deg": wind_from})
    with DroneRuntime(profile["id"], heading_deg=profile["heading_deg"], wind_ned_mps=wind) as runtime:
        flight = DroneFlight(runtime, config["site"], profile, config["scenarios"][0])
        flight.action("takeoff")
        for _ in range(125):
            hover = flight.step(.04)
        assert hover["phase"] == "flying" and 4 < hover["altitude_m"] < 7
        flight.action("cruise", True)
        for _ in range(550):
            state = flight.step(.04)
            assert state["obstacle"] is None
        assert state["flight_regime"] == "cruise" and state["front_tilt_deg"] < 5

        for _ in range(250):
            state = flight.step(.04)
            assert state["flight_regime"] == "cruise" and state["front_tilt_deg"] < 5
        assert abs(state["altitude_m"] - hover["altitude_m"]) < 1.8
        airspeed = math.hypot(state["north_mps"] - wind[0], state["east_mps"] - wind[1])
        assert 15 < airspeed < 19
        ground_course = math.degrees(math.atan2(state["east_mps"], state["north_mps"]))
        assert abs(math.remainder(ground_course - hover["heading_deg"], 360)) < 3


@pytest.mark.parametrize("model_id", ["kp2_mini", "vtol_pusher"])
@pytest.mark.parametrize("wind", [(0., -6., 0.), (6.364, -6.364, 0.)], ids=["tailwind", "strong_quartering"])
def test_vtol_brakes_before_descending_to_a_stable_touchdown(model_id, wind):
    config = read_catalog(ROOT / "data/simulation/drone/gwangnaru_rotor.json", load_multirotor_profiles(), ASSETS)
    profile = next(model for model in config["models"] if model["id"] == model_id)
    with DroneRuntime(model_id, heading_deg=profile["heading_deg"], wind_ned_mps=wind) as runtime:
        flight = DroneFlight(runtime, config["site"], profile, config["scenarios"][0])
        flight.action("takeoff")
        for _ in range(125):
            flight.step(.04)
        flight.action("cruise", True)
        for _ in range(625):
            cruise = flight.step(.04)
        flight.action("land")

        for _ in range(950):
            state = flight.step(.04)
            ground_speed = math.hypot(state["north_mps"], state["east_mps"])
            if state["altitude_m"] < cruise["altitude_m"] - .8:
                assert ground_speed < .65
            if state["grounded"]:
                break
        assert state["grounded"] and state["phase"] == "ready"
        assert max(abs(state["roll_deg"]), abs(state["pitch_deg"])) < 5


AAM_PRACTICE = {"projectairsim_airtaxi": 4, "joby_s4": 6, "amvlab_evtol": 8}
# Practice aircraft on a Python plant (no native executable): KP-2A on the VDT plant of its single-flight
# dynamics (ADR 20261214_kp2a_dynamics_tiers), the VoloCity on the multirotor plant.
PYTHON_PRACTICE = {"kp2a": 4, "volocity": 18}


def test_aam_practice_is_an_explicit_choice_and_does_not_change_existing_camera_or_runway_configs(tmp_path):
    app = FastAPI()
    app.include_router(drone_router(ROOT, tmp_path))
    with TestClient(app) as client:
        base = client.get("/api/v1/drone/config").json()
        enhanced = client.get("/api/v1/drone/config?include_aam=true").json()
        assert enhanced["models"][:len(base["models"])] == base["models"]
        models = {m["id"]: m for m in enhanced["models"] if m.get("aam_practice")}
        assert {k: len(m["propellers"]) for k, m in models.items()} == {**AAM_PRACTICE, **PYTHON_PRACTICE}
        models = {k: m for k, m in models.items() if k in AAM_PRACTICE or k == "kp2a"}
        wheels, skid = models["kp2a"]["exteriors"]
        assert (wheels["name"], skid["name"]) == ("KP2A", "KP2A-SKID")
        assert wheels["model_url"] == models["kp2a"]["model_url"]
        assert "/kp2a_skid/" in skid["model_url"] and "/kp2a_skid/" in skid["preview_url"]
        assert "id" not in skid
        for ident, data in models.items():
            assert data["dynamics"]["rotor_count"] == len(data["aam_rotors"]["nodes"])
            assert data["mass_kg"] >= 1600 and data["span_m"] > 8.
            # AAM exteriors face +X, the entity visualizer loads them with Cesium's +Z forward.
            assert data["model_yaw_offset_deg"] == -90
            for url in [data["model_url"], data["preview_url"]]:
                assert url.startswith(f"/visual-assets/aircraft/civilian/{ident}/")
                assert (ASSETS / ident / url.split("?")[0].rsplit("/", 1)[-1]).is_file()
        assert client.get("/api/v1/drone/config").json() == base
        runway = client.get("/api/v1/drone/config?family=conventional&include_aam=true").json()
        assert not any(m.get("aam_practice") for m in runway["models"])


@pytest.mark.parametrize("ident,rotors", AAM_PRACTICE.items())
def test_aam_practice_native_aircraft_lift_move_pause_land_and_relaunch(ident, rotors):
    from engine.dynamics import resolve_flight
    from solutions.aam.flight_simulation.mission.aam_practice import AamPractice, practice_models

    model = next(m for m in practice_models(ROOT) if m["id"] == ident)
    selection = resolve_flight("aam", ident)
    assert model["dynamics"] == selection.reference()
    assert model["mass_kg"] == selection.package.mass_kg
    runtime = AamPractice(ident, heading_deg=0., root=ROOT)
    flight = DroneFlight(runtime, {"range_m": 500}, model, {"id": "free", "waypoints": []})

    def advance(seconds):
        for _ in range(round(seconds * 25)):
            record = flight.step(.04)
        return record
    try:
        assert advance(.2)["grounded"]
        flight.action("takeoff")
        hover = advance(10)
        assert not hover["grounded"] and hover["phase"] == "flying"
        assert hover["altitude_m"] > 2.0 and abs(hover["climb_mps"]) < .25
        assert len(hover["rotors_rpm"]) == rotors and min(hover["rotors_rpm"]) > 250
        assert hover["time_s"] == pytest.approx(10.2)
        flight.action("pause")
        assert advance(.4)["time_s"] == hover["time_s"]
        flight.action("pause")
        flight.set_input({"forward": .65, "right": .55, "yaw": .3})
        moved = advance(4)
        assert moved["north_m"] > .6 and moved["east_m"] > .6 and moved["heading_deg"] > 1.
        observation = moved["actuator_observation"]
        selection.check_observation(observation)
        assert observation["physics_time_s"] == pytest.approx(moved["time_s"] + selection.step_s)
        assert [part["speed_radps"] * 30 / math.pi for part in observation["rotors"].values()] == pytest.approx(
            moved["rotors_rpm"])
        assert max(moved["rotors_rpm"]) - min(moved["rotors_rpm"]) > .1
        for axis in observation["tilts"].values():
            assert axis["actual_rad"] == observation["rotors"][axis["rotor_id"]]["tilt_actual_rad"]
        flight.clear_input()
        rest = advance(16)
        assert math.hypot(rest["north_mps"], rest["east_mps"]) < .30
        if ident in ("projectairsim_airtaxi", "joby_s4", "amvlab_evtol"):  # on their wing by hand: test_air_taxi_cruise.py
            assert model["cruise_supported"] and model["hand_cruise"]["lowest_m"] == 30
        else:
            assert "hand_cruise" not in model
            with pytest.raises(ValueError):
                flight.action("cruise", True)
        flight.action("land")
        landed = advance(28)
        assert landed["grounded"] and landed["phase"] == "ready"
        assert max(landed["rotors_rpm"]) < 1.e-6
        flight.action("takeoff")
        assert advance(6)["altitude_m"] > 1.
    finally:
        flight.close()


def test_aam_practice_flies_kp2a_on_its_vdt_single_flight_plant():
    """KP-2A practice flies the VDT airframe VehicleTwin flies, at its mass and span, nacelles upright."""
    from engine.dynamics import resolve_flight
    from solutions.aam.flight_simulation.mission.aam_practice import AamPractice, practice_models

    model = next(m for m in practice_models(ROOT) if m["id"] == "kp2a")
    selection = resolve_flight("aam", "kp2a", use="single")
    assert model["dynamics"] == selection.reference() and selection.engine == "vdt_jsbsim"
    assert model["mass_kg"] == 2192.76 and model["span_m"] == 10.0
    runtime = AamPractice("kp2a", heading_deg=0., root=ROOT)
    flight = DroneFlight(runtime, {"range_m": 500}, model, {"id": "free", "waypoints": []})

    def advance(seconds):
        for _ in range(round(seconds * 25)):
            record = flight.step(.04)
        return record
    try:
        assert advance(.2)["grounded"]
        flight.action("takeoff")
        hover = advance(12)
        assert not hover["grounded"] and hover["altitude_m"] > 2.0 and abs(hover["climb_mps"]) < .3
        assert len(hover["rotors_rpm"]) == 4 and min(hover["rotors_rpm"]) > 250
        flight.set_input({"forward": .65, "right": .55, "yaw": .3})
        moved = advance(4)
        assert moved["north_m"] > .6 and moved["east_m"] > .6
        observation = moved["actuator_observation"]
        assert observation["package_id"] == "vdt_kp2" and observation["mass_kg"] == 2192.76
        assert all(abs(axis["actual_rad"]) < .02 for axis in observation["tilts"].values())
        flight.clear_input()
        flight.action("land")
        landed = advance(40)
        assert landed["grounded"]
    finally:
        flight.close()


def test_aam_practice_flies_the_volocity_on_its_python_plant():
    """No native executable: the field flies the VoloCity on the Python multirotor plant at its own stick limits
    (a multicopter that cruises at 90 km/h), each of its eighteen rotors drawn at its own reading."""
    from engine.dynamics import resolve_flight
    from solutions.aam.flight_simulation.mission.aam_practice import AamPractice, practice_models

    model = next(m for m in practice_models(ROOT) if m["id"] == "volocity")
    selection = resolve_flight("aam", "volocity", use="single")
    assert (selection.engine, selection.controller, selection.rotor_count) == ("multirotor_python", "aerodt_multirotor", 18)
    assert model["dynamics"] == selection.reference() and model["mass_kg"] == 900.0
    # The field's propeller rig turns rotor k at rotors_rpm[k]: the package's order is the exterior's.
    assert "aam_rotors" not in model
    assert [p["node"] for p in model["propellers"]] == [f"AeroDT_Rotor_{k:02d}" for k in range(1, 19)]
    assert model["speed_mps"] == 25.0 and model["rotor_span_m"] == 11.3
    runtime = AamPractice("volocity", heading_deg=0., root=ROOT)
    flight = DroneFlight(runtime, {"range_m": 3000}, model, {"id": "free", "waypoints": []}, mode="sport")

    def advance(seconds):
        for _ in range(round(seconds * 25)):
            record = flight.step(.04)
            json.dumps(record, allow_nan=False)  # what the flight socket sends, every frame
        return record
    try:
        assert advance(.2)["grounded"]
        flight.action("takeoff")
        hover = advance(10)
        assert hover["phase"] == "flying" and hover["altitude_m"] > model["takeoff_height_m"] - .5
        assert len(hover["rotors_rpm"]) == 18 and min(hover["rotors_rpm"]) > 600
        flight.set_input({"forward": 1.})
        cruise = advance(30)
        assert cruise["north_mps"] == pytest.approx(25., abs=.3) and abs(cruise["climb_mps"]) < .2
        assert max(cruise["rotors_rpm"]) - min(cruise["rotors_rpm"]) > .1
        flight.set_input({"forward": 1., "yaw": 1.})
        turned = advance(8)
        assert 40. < turned["heading_deg"] < 140. and math.hypot(turned["north_mps"], turned["east_mps"]) > 20.
        flight.clear_input()
        rest = advance(25)
        assert math.hypot(rest["north_mps"], rest["east_mps"]) < .3
        flight.action("land")
        landed = advance(40)
        assert landed["grounded"] and landed["phase"] == "ready" and landed["battery_pct"] < 100.
        assert max(landed["multirotor"]["rotors"]["target_rpm"]) == 0.
    finally:
        flight.close()


def test_the_volocity_practice_flies_in_the_fields_wind_and_its_gusts(tmp_path):
    """VoloCity takes the field wind before departure and in flight."""
    from solutions.aam.flight_simulation.mission.aam_practice import AamPractice, practice_models

    model = next(m for m in practice_models(ROOT) if m["id"] == "volocity")
    assert model["wind_profiles"] == ["steady", "gust", "veer", "natural"] and model["energy_estimated"] is False
    assert model["practice_note"] and "·" not in model["practice_note"] + model["purpose"]
    runtime = AamPractice("volocity", heading_deg=0., root=ROOT, wind_ned_mps=wind_ned({"speed_mps": 9, "from_deg": 270}),
                          wind_profile="gust")
    flight = DroneFlight(runtime, {"range_m": 3000}, model, {"id": "free", "waypoints": []}, mode="sport")

    def advance(seconds):
        for _ in range(round(seconds * 25)):
            record = flight.step(.04)
            json.dumps(record, allow_nan=False)
        return record
    try:
        start = flight.snapshot()
        assert start["live_wind"] and start["wind"]["kind"] == "gust" and start["wind"]["speed_mps"] == pytest.approx(9.)
        flight.action("takeoff")
        hover = advance(30)  # through one gust to 13.5 m/s and back
        assert hover["phase"] == "flying" and math.hypot(hover["north_m"], hover["east_m"]) < 2.
        assert max(abs(hover["roll_deg"]), abs(hover["pitch_deg"])) < 10.
        flight.set_input({"forward": 1.})
        fast = advance(25)
        assert math.hypot(fast["north_mps"], fast["east_mps"]) > 20.
        flight.clear_input()
        flight.action("wind", {"speed_mps": 6, "from_deg": 90, "profile": "veer"})
        assert runtime.wind_profile == "veer" and flight.snapshot()["wind_target"]["from_deg"] == pytest.approx(90.)
        assert flight.snapshot()["wind"]["from_deg"] == pytest.approx(270.)
        with pytest.raises(ValueError):
            flight.action("wind", {"speed_mps": 6, "from_deg": 90, "profile": "turbulence"})
        advance(20)
        flight.action("land")
        landed = advance(60)
        assert landed["grounded"] and landed["phase"] == "ready"
    finally:
        flight.close()
    # Started from the field with the wind the studio sends; an unknown gust kind is refused.
    app = FastAPI()
    app.include_router(drone_router(ROOT, tmp_path))
    with TestClient(app) as client:
        start = {"type": "start", "model": "volocity", "scenario": "free", "mode": "sport"}
        with client.websocket_connect("/api/v1/drone/flight") as socket:
            socket.send_json({**start, "wind": {"speed_mps": 9, "from_deg": 270, "profile": "gust"}})
            opened = socket.receive_json()
            assert opened["type"] == "ready" and opened["state"]["live_wind"]
            assert opened["state"]["wind"]["kind"] == "gust" and opened["state"]["wind"]["speed_mps"] == pytest.approx(9.)
        with client.websocket_connect("/api/v1/drone/flight") as socket:
            socket.send_json({**start, "wind": {"speed_mps": 9, "from_deg": 270, "profile": "turbulence"}})
            assert socket.receive_json()["type"] == "error"


def test_aam_practice_omits_missing_executables_and_rejects_unregistered_identifiers(monkeypatch, tmp_path):
    from solutions.aam.flight_simulation.mission.aam_practice import AamPractice, practice_models

    monkeypatch.setenv("AERODT_NATIVE_MODEL_DIRECTORY", str(tmp_path))
    assert [model["id"] for model in practice_models(ROOT)] == list(PYTHON_PRACTICE)
    with pytest.raises(ValueError):
        AamPractice("camera", heading_deg=0, root=ROOT)
    with pytest.raises(ValueError):
        AamPractice("nasa_qsmr", heading_deg=0, root=ROOT)


@pytest.mark.parametrize("fault", ["no_hash", "bad_scale", "bad_axis", "bad_extent", "bad_name"])
def test_corrupt_optional_visual_is_skipped_without_losing_other_practice_aircraft(monkeypatch, fault):
    import json
    from solutions.aam.flight_simulation.mission.aam_practice import practice_models

    read = Path.read_text

    def metadata(path, *args, **kwargs):
        raw = read(path, *args, **kwargs)
        if path.name != "asset.json" or path.parent.name != "joby_s4":
            return raw
        data = json.loads(raw)
        visual = data["flight_visual"]
        if fault == "no_hash":
            del visual["sha256"]
        elif fault == "bad_scale":
            visual["measured_extent_m"] = -2
        elif fault == "bad_extent":
            visual["display_extent_m"] = "nan"
        elif fault == "bad_name":
            visual["rotors"]["nodes"][0]["name"] = ""
        else:
            visual["rotors"]["nodes"][0]["axis"] = "invalid"
        return json.dumps(data)

    monkeypatch.setattr(Path, "read_text", metadata)
    assert [model["id"] for model in practice_models(ROOT)] == [
        "projectairsim_airtaxi", "kp2a", "amvlab_evtol", "volocity"]


@pytest.mark.parametrize("model_id", ["kp2a", "projectairsim_airtaxi", "joby_s4", "amvlab_evtol", "volocity"])
def test_practice_wind_changes_physics_and_reports_gust_separately(model_id):
    from solutions.aam.flight_simulation.mission.aam_practice import AamPractice, practice_models
    model = next(m for m in practice_models(ROOT) if m["id"] == model_id)
    assert model["wind_profiles"] == ["steady", "gust", "veer", "natural"]

    def fly(speed):
        aircraft = AamPractice(model_id, heading_deg=0., root=ROOT)
        flight = DroneFlight(aircraft, {"range_m": 3000}, model, {"id": "free", "waypoints": []})
        try:
            flight.action("takeoff")
            for _ in range(250):
                before = flight.step(.04)
            assert before["live_wind"] and not before["grounded"]
            flight.action("wind", {"speed_mps": speed, "from_deg": 270, "profile": "gust"})
            assert flight.snapshot()["time_s"] == before["time_s"]
            for _ in range(225):
                peak = flight.step(.04)
            assert peak["wind_target"]["speed_mps"] == pytest.approx(speed)
            assert peak["wind"]["ned_mps"] == pytest.approx((0., 1.5 * speed, 0.), abs=1e-6)
            flight.action("wind", {"speed_mps": 0, "from_deg": 90, "profile": "steady"})
            assert flight.snapshot()["wind_target"]["speed_mps"] == 0
            fade = [flight.step(.04)["wind"]["speed_mps"] for _ in range(130)]
            assert fade[0] == pytest.approx(1.5 * speed, abs=.01)
            assert fade[62] == pytest.approx(.75 * speed, abs=.12)
            assert fade[-1] == 0
            assert all(0 <= a - b < .08 for a, b in zip(fade, fade[1:]))
            if speed:
                flight.action("wind", {"speed_mps": speed, "from_deg": 315, "profile": "natural"})
                for _ in range(45):
                    north, east, down = flight.step(.04)["wind"]["ned_mps"]
                assert north < 0 < east and down != 0.
                flight.action("wind", {"speed_mps": speed, "from_deg": 135, "profile": "steady"})
                assert math.dist(flight.step(.04)["wind"]["ned_mps"], (north, east, down)) < .03
                for _ in range(130):
                    reversed_wind = flight.step(.04)["wind"]["ned_mps"]
                assert reversed_wind[0] > 0 > reversed_wind[1]
            return peak
        finally:
            flight.close()

    still, windy = fly(0), fly(4)
    assert abs(windy["east_m"] - still["east_m"]) + abs(windy["roll_deg"] - still["roll_deg"]) > .001


def test_aam_practice_on_the_field_uses_the_requested_model_and_blocks_mixed_research_or_bad_wind(tmp_path):
    app = FastAPI()
    app.include_router(drone_router(ROOT, tmp_path))
    start = {"type": "start", "model": "joby_s4", "scenario": "free"}
    with TestClient(app) as client:
        for wrong in ({"urban_trial": "manual"}, {"wind": {"speed_mps": 16}}, {"family": "conventional"}):
            with client.websocket_connect("/api/v1/drone/flight") as socket:
                socket.send_json({**start, **wrong})
                assert socket.receive_json()["type"] == "error"
        with client.websocket_connect("/api/v1/drone/flight") as socket:
            socket.send_json({**start, "wind": {"speed_mps": 3, "from_deg": 90, "profile": "steady"}})
            opened = socket.receive_json()
            assert opened["type"] == "ready" and opened["state"]["grounded"]
            assert opened["state"]["live_wind"] and opened["state"]["wind"]["speed_mps"] == pytest.approx(3.)
            assert len(opened["state"]["rotors_rpm"]) == 6
            socket.send_json({"type": "action", "action": "takeoff"})
            for _ in range(15):
                frame = socket.receive_json()["state"]
                if frame["phase"] == "takeoff":
                    break
            assert frame["phase"] == "takeoff"
            assert frame["time_s"] > 0


def test_practice_uses_the_rendered_aircraft_on_the_shelf_and_can_fall_back_to_the_catalog(monkeypatch):
    from solutions.aam.flight_simulation.mission.aam_practice import AIRCRAFT, practice_models

    models = list(practice_models(ROOT))
    assert {model["id"] for model in models} == set(AIRCRAFT)
    for model in models:
        name = model["id"]
        assert model["preview_url"] == f"/visual-assets/aircraft/civilian/{name}/practice.webp"
        image = ROOT / "models/visual_assets/aircraft/civilian" / name / "practice.webp"
        data = image.read_bytes()
        assert data[:4] == b"RIFF" and data[8:12] == b"WEBP"
        assert len(data) < 100_000

    is_file = Path.is_file
    monkeypatch.setattr(Path, "is_file", lambda file: file.name != "practice.webp" and is_file(file))
    fallback = list(practice_models(ROOT))
    assert [model["id"] for model in fallback] == [model["id"] for model in models]
    assert all(model["preview_url"].endswith(".jpg") for model in fallback)
