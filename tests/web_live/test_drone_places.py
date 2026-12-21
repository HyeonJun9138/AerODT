"""The places a drone flight may start from: the listed records, what a chooser is told of them, the catalog and
flight of a chosen place, and what a place's uneven ground and listed buildings mean to the flight."""
import json
import math
from pathlib import Path

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from communication.python.drone_runtime import load_profiles
from user_application.apps.web_dashboard.domains.drone import drone_router
from solutions.aam.flight_simulation.mission.catalog import MODES, read_catalog
from solutions.aam.flight_simulation.mission.flight import GROUND_RIDE_M, RETURN_MARGIN_M, DroneFlight
from solutions.aam.flight_simulation.mission.places import FlightSurroundings, place_file, place_overrides, place_summaries, read_index
from solutions.aam.flight_simulation.mission.scenarios import scenario_catalog

ROOT = Path(__file__).resolve().parents[2]
FIELDS = ROOT / "data/simulation/drone"
ASSETS = ROOT / "models/visual_assets/aircraft/civilian"
DEFAULT, LISTED = read_index(FIELDS)
PLACES = [identifier for identifier in LISTED if identifier != DEFAULT]
PROFILE = {"id": "camera", "speed_mps": 15, "climb_mps": 4, "descent_mps": 3,
           "yaw_rate_deg_s": 105, "endurance_minutes": 27, "clearance_m": .13, "rotor_span_m": .6}


def record(identifier):
    return json.loads(place_file(FIELDS, identifier).read_text(encoding="utf-8"))


class Aircraft:
    """Goes where it is commanded, on a level ground at height 0 (the native flight's own ground)."""

    def __init__(self, **state):
        self.state = {"north_m": 0., "east_m": 0., "altitude_m": 0., "heading_deg": 0., "grounded": True, "time_s": 0.,
                      "pitch_deg": 0., "roll_deg": 0., "north_mps": 0., "east_mps": 0., "climb_mps": 0.,
                      "rotors_rpm": [0.] * 4, "sensors": {}, **state}

    def observe(self):
        return dict(self.state)

    def step(self, north, east, climb, yaw, elapsed):
        state = self.state
        state["time_s"] += elapsed
        state.update(north_mps=north, east_mps=east, climb_mps=climb)
        state["north_m"] += north * elapsed
        state["east_m"] += east * elapsed
        state["altitude_m"] = max(0, state["altitude_m"] + climb * elapsed)
        state["grounded"] = state["altitude_m"] == 0
        state["heading_deg"] = (state["heading_deg"] + yaw * elapsed) % 360
        return self.observe()

    def close(self):
        pass


def flight_at(site, **state):
    scenario = next(item for item in scenario_catalog(site) if item["id"] == "free")
    return DroneFlight(Aircraft(**state), site, PROFILE, scenario)


# A level field 600 m across with a ridge 40 m high to the north (from 90 m out) and a hollow 20 m deep to the south.
def hill_site(**more):
    half, spacing = 10, 30
    rows = [[40. if i >= 3 else -20. if i <= -3 else 0. for _ in range(2 * half + 1)] for i in range(-half, half + 1)]
    return {"range_m": 280, "ceiling_m": 200, "origin": {"latitude": 37.5, "longitude": 127., "height_m": 30},
            "return_altitude_m": 30, "terrain": {"spacing_m": spacing, "half_cells": half, "rise_m": rows},
            "buildings": [], "landmarks": [], **more}


# ---------------------------------------------------------------- the list

def test_the_home_field_is_listed_first_and_every_listed_place_is_its_own_record():
    assert DEFAULT == "gwangnaru_rotor" and next(iter(LISTED)) == DEFAULT
    assert len(PLACES) == 10
    for identifier in LISTED:
        site = record(identifier)
        assert site["id"] == identifier and site["ground"] == "terrain"
    told = place_summaries(FIELDS)
    assert [item["id"] for item in told] == list(LISTED)
    assert [item["home"] for item in told] == [True] + [False] * len(PLACES)
    for item in told:
        for key in ("name", "name_en", "short", "short_en", "area", "area_en", "highlight", "highlight_en"):
            assert isinstance(item[key], str) and item[key].strip(), (item["id"], key)
        # Shown on a small card and in a line of the screen: no middle dot, and a short name that fits.
        assert "·" not in "".join(str(value) for value in item.values())
        assert len(item["short"]) <= 6 and len(item["short_en"]) <= 12
        assert 37.4 < item["latitude"] < 37.7 and 126.7 < item["longitude"] < 127.3, "in Seoul"


@pytest.mark.parametrize("asked", ["nowhere", "../gwangnaru_runway", "places/ddp.json", "", 3, ["ddp"], {"id": "ddp"}])
def test_a_place_is_asked_for_by_a_listed_name_and_nothing_else(asked):
    with pytest.raises(ValueError):
        place_file(FIELDS, asked)


def test_no_place_asked_for_is_the_home_field():
    assert place_file(FIELDS).name == "gwangnaru_rotor.json" == place_file(FIELDS, None).name


# ---------------------------------------------------------------- the records

@pytest.mark.parametrize("identifier", PLACES)
def test_a_place_stands_on_the_ground_the_map_draws_and_faces_what_it_is_known_for(identifier):
    site = record(identifier)
    origin = site["origin"]
    # The geoid over Seoul is 22.6 to 23.3 m: the two heights are the same ground.
    assert 22.4 < origin["height_m"] - origin["orthometric_height_m"] < 23.5
    grid = site["terrain"]
    half = grid["half_cells"]
    assert len(grid["rise_m"]) == 2 * half + 1 and all(len(row) == 2 * half + 1 for row in grid["rise_m"])
    assert grid["rise_m"][half][half] == 0, "the pad is the level the rest is measured from"
    assert half * grid["spacing_m"] >= site["range_m"] + 30, "the ground is known as far as a flight may go"
    # No ground about the pad stands higher than a flight rides over (a hillside place may fall away from its pad,
    # never rise over it): an aircraft that has just lifted off is not inside a slope.
    near = [grid["rise_m"][half + i][half + j] for i in (-1, 0, 1) for j in (-1, 0, 1)]
    assert max(near) <= GROUND_RIDE_M, near
    # The pilot stands behind the aircraft, which faces the first landmark's side of the place.
    pilot = site["pilot"]
    back = math.radians(site["heading_deg"] + 180)
    assert math.hypot(pilot["north_m"] - 8 * math.cos(back), pilot["east_m"] - 8 * math.sin(back)) < .05
    assert site["field"]["pads"][0]["at"] == [origin["latitude"], origin["longitude"]]
    assert "shelters" not in site["field"] and "runway" not in site["field"]
    assert site["ground_photo"] == "vworld"
    # No further than the photo buildings are kept round the pad, so a flight never runs out of city.
    assert 300 <= site["range_m"] <= site["photo_buildings_m"] - 150 and 150 <= site["ceiling_m"] <= 600


@pytest.mark.parametrize("identifier", PLACES)
def test_every_mission_of_a_place_can_be_flown_inside_it(identifier):
    site = record(identifier)
    free, photo, course, precision = scenario_catalog(site)
    assert [item["id"] for item in (free, photo, course, precision)] == ["free", "photo", "course", "precision"]
    assert site["name"] in course["name"] and "캠퍼스" not in free["description"] + photo["name"] + course["name"]
    reach = site["range_m"] - 32          # past here the flight holds the aircraft back
    flight = flight_at(site)
    point, subject = photo["waypoints"][0], photo["subject"]
    assert math.hypot(point["north_m"], point["east_m"]) < reach and point["altitude_m"] < site["ceiling_m"]
    # From the camera point the subject is within what the gimbal reaches (-90 to 20 degrees, 17 either way).
    away = math.hypot(subject["north_m"] - point["north_m"], subject["east_m"] - point["east_m"])
    pitch = math.degrees(math.atan2(subject["height_m"] - point["altitude_m"], away))
    assert away > 30 and -90 - 17 < pitch < 20 + 17, pitch
    for gate in [point, *course["waypoints"]]:
        assert math.hypot(gate["north_m"], gate["east_m"]) < reach
        ground = flight._ground_rise(gate["north_m"], gate["east_m"])
        assert gate["altitude_m"] > ground + 8, (gate, ground)
        assert flight._obstacle_at(gate["north_m"], gate["east_m"], gate["altitude_m"]) is None, gate
    assert len(course["waypoints"]) == 4
    # The straight legs between the gates clear the ground and the listed buildings.
    legs = [{"north_m": 0, "east_m": 0, "altitude_m": course["waypoints"][0]["altitude_m"]}, *course["waypoints"]]
    for a, b in zip(legs, legs[1:]):
        for k in range(1, 20):
            t = k / 20
            north, east = a["north_m"] + (b["north_m"] - a["north_m"]) * t, a["east_m"] + (b["east_m"] - a["east_m"]) * t
            height = a["altitude_m"] + (b["altitude_m"] - a["altitude_m"]) * t
            assert height > flight._ground_rise(north, east) + 4, (identifier, a, b)
            assert flight._obstacle_at(north, east, height) is None, (identifier, a, b)


def test_a_place_gives_every_rotor_aircraft_its_heading_and_its_own_missions():
    base = read_catalog(place_file(FIELDS), load_profiles(), ASSETS)
    for identifier in PLACES:
        values = read_catalog(place_file(FIELDS, identifier), load_profiles(), ASSETS)
        site = values["site"]
        assert [model["id"] for model in values["models"]] == [model["id"] for model in base["models"]]
        assert {model["heading_deg"] for model in values["models"]} == {site["heading_deg"]}
        assert values["scenarios"][1]["name"].endswith("사진 촬영")


# ---------------------------------------------------------------- the catalog and a flight, over the routes

def test_the_catalog_of_a_place_is_asked_for_by_name_and_the_default_is_unchanged(tmp_path):
    app = FastAPI()
    app.include_router(drone_router(ROOT, tmp_path))
    with TestClient(app) as client:
        home = client.get("/api/v1/drone/config").json()
        assert home["site"]["id"] == DEFAULT and home["site"]["name"] == "광나루 한강드론장"
        assert [item["id"] for item in home["sites"]] == list(LISTED)
        there = client.get("/api/v1/drone/config?site=namsan_baekbeom").json()
        assert there["site"]["id"] == "namsan_baekbeom" and there["site"]["range_m"] == 1100
        assert there["sites"] == home["sites"] and there["models"][0]["id"] == home["models"][0]["id"]
        practice = client.get("/api/v1/drone/config?include_aam=true&site=ddp").json()
        assert practice["site"]["id"] == "ddp" and any(model.get("aam_practice") for model in practice["models"])
        assert client.get("/api/v1/drone/config?site=" + DEFAULT).json()["site"] == home["site"]
        assert client.get("/api/v1/drone/config?site=nowhere").status_code == 404
        assert client.get("/api/v1/drone/config?site=..%2Fgwangnaru_runway").status_code == 422
        # The runway aircraft keep the field with the runway whatever place is named.
        runway = client.get("/api/v1/drone/config?family=conventional&site=ddp").json()
        assert runway["site"]["id"] == "gwangnaru_runway" and "sites" not in runway


def test_a_flight_starts_at_the_place_it_names_and_an_unknown_place_is_refused(tmp_path):
    app = FastAPI()
    app.include_router(drone_router(ROOT, tmp_path))
    with TestClient(app) as client:
        with client.websocket_connect("/api/v1/drone/flight") as socket:
            socket.send_json({"type": "start", "family": "multirotor", "model": "camera", "scenario": "course",
                              "site": "yeouido_hangang"})
            ready = socket.receive_json()
            assert ready["type"] == "ready", ready
            state = socket.receive_json()["state"]
            assert state["phase"] == "ready" and state["heading_deg"] == pytest.approx(225, abs=.5)
        for site in ("nowhere", 7):
            with client.websocket_connect("/api/v1/drone/flight") as socket:
                socket.send_json({"type": "start", "family": "multirotor", "model": "camera", "scenario": "free", "site": site})
                answer = socket.receive_json()
                assert answer["type"] == "error" and "장소" in answer["message"]
        # The flight's own record names the place it flew from.
        records = [path.read_text(encoding="utf-8") for path in tmp_path.rglob("manifest.json")]
        assert any('"yeouido_hangang"' in text for text in records), len(records)


def test_the_home_field_gets_its_far_city_in_the_drone_room_alone(tmp_path):
    # The list lays it over the record for this room: the record itself is also what the VDT site is made from.
    assert place_overrides(FIELDS) == {"far_buildings_m": 9000} == place_overrides(FIELDS, DEFAULT)
    assert all(place_overrides(FIELDS, identifier) == {} for identifier in PLACES)
    with pytest.raises(ValueError):
        place_overrides(FIELDS, "nowhere")
    assert "far_buildings_m" not in record(DEFAULT) and "ground_photo" not in record(DEFAULT)
    app = FastAPI()
    app.include_router(drone_router(ROOT, tmp_path))
    with TestClient(app) as client:
        home = client.get("/api/v1/drone/config").json()["site"]
        assert home["far_buildings_m"] == 9000 and "ground_photo" not in home, "its own ground photograph stays"
        assert home["photo_buildings_m"] == 1600 and home["range_m"] == 220
        for family in ("conventional", "vdt"):
            other = client.get("/api/v1/drone/config?family=" + family).json()["site"]
            assert "far_buildings_m" not in other, family
        there = client.get("/api/v1/drone/config?site=haneul_park").json()["site"]
        assert there["far_buildings_m"] == 9000 and there["ground_photo"] == "vworld"


# ---------------------------------------------------------------- uneven ground

def test_the_ground_between_the_grids_corners_is_taken_in_proportion_and_is_level_beyond_it():
    flight = flight_at(hill_site())
    assert flight._ground_rise(0, 0) == 0 and flight._ground_rise(60, 40) == 0
    assert flight._ground_rise(90, 0) == 40 and flight._ground_rise(75, 200) == pytest.approx(20)
    assert flight._ground_rise(-90, -17) == -20 and flight._ground_rise(-75, 0) == pytest.approx(-10)
    assert flight._ground_rise(301, 0) == 0 == flight._ground_rise(0, -400), "nothing is known past the grid"
    assert flight_at({**hill_site(), "terrain": None})._ground_rise(90, 0) == 0


@pytest.mark.parametrize("distance", [215., 220., 240., 2500.])
def test_free_flight_keeps_outbound_control_across_the_field_and_can_turn_back(distance):
    flight = flight_at(record(DEFAULT), north_m=distance, altitude_m=40., grounded=False)
    flight.set_input({"forward": 1., "climb": 1.})
    sample = flight.step(.04)
    flight_at_speed = flight.profile["speed_mps"] * MODES[flight.mode]["horizontal"]
    assert sample["north_mps"] == pytest.approx(flight_at_speed)
    assert sample["altitude_m"] > 40. and sample["phase"] == "flying"
    flight.set_input({"forward": -1.})
    assert flight.step(.04)["north_mps"] == pytest.approx(-flight_at_speed)
    flight.action("return")
    assert flight.phase == "return_climb"


@pytest.mark.parametrize("mission", ["course", "photo", "precision"])
def test_scored_exercises_still_hold_the_outbound_axis_only(mission):
    site = record(DEFAULT)
    exercise = next(item for item in scenario_catalog(site) if item["id"] == mission)
    flight = DroneFlight(Aircraft(north_m=site["range_m"], altitude_m=15., grounded=False), site, PROFILE, exercise)
    flight.set_input({"forward": 1., "right": 1., "climb": 1.})
    sample = flight.step(.04)
    assert sample["north_mps"] == pytest.approx(0.)
    assert sample["east_mps"] > 0. and sample["altitude_m"] > 15.
    flight.set_input({"forward": -1.})
    assert flight.step(.04)["north_mps"] < 0.


def test_outer_terrain_and_return_roofs_use_their_own_units_and_do_not_create_box_collisions():
    site = record(DEFAULT)
    origin = site["origin"]
    samples = []

    def land(lon, lat):
        samples.append((lon, lat))
        return origin["orthometric_height_m"] + 20.

    def roof(lat, lon, radius):
        assert lat > origin["latitude"] and lon == pytest.approx(origin["longitude"])
        assert radius > 6.
        return 41. if (lat - origin["latitude"]) * 111000 > 270 else None

    area = FlightSurroundings(site, elevation_msl=land, roof_agl=roof)
    assert area.rise(220., 0.) is None and not samples
    assert area.rise(235., 0.) == pytest.approx(10.)
    assert area.rise(280., 95.) == pytest.approx(20.)
    assert samples[-1] == pytest.approx((origin["longitude"] + 95. / 88370, origin["latitude"] + 280. / 110980))
    state = dict(north_m=350., altitude_m=30., grounded=False)
    scenario = {"id": "free", "waypoints": []}
    flight = DroneFlight(Aircraft(**state), site, PROFILE, scenario, surroundings=area)
    over = flight.step(.04)
    assert over["phase"] == "flying" and over["terrain_rise_m"] == 20.
    flight.action("return")
    assert flight.return_altitude_m == pytest.approx(61. + RETURN_MARGIN_M)
    for _ in range(4000):
        sample = flight.step(.04)
        if sample["grounded"]:
            break
    assert sample["grounded"] and sample["distance_m"] < 1. and not sample["obstacle"]
    low = DroneFlight(Aircraft(**{**state, "altitude_m": 9.}), site, PROFILE, scenario, surroundings=area)
    assert low.step(.04)["obstacle"] == "지면"


def test_free_flight_keeps_site_ceilings_low_battery_landing_and_a_failed_return_does_not_change_controls():
    site = record(DEFAULT)
    area = FlightSurroundings(site, elevation_msl=lambda *_: None, roof_agl=lambda *_: 180.)
    aircraft = Aircraft(north_m=500., altitude_m=site["ceiling_m"], grounded=False)
    flight = DroneFlight(aircraft, site, PROFILE, {"id": "free"}, surroundings=area)
    flight.set_input({"forward": 1., "climb": 1.})
    with pytest.raises(ValueError, match="복귀"):
        flight.action("return")
    sample = flight.step(.04)
    assert sample["altitude_m"] == site["ceiling_m"] and sample["north_mps"] > 0
    assert sample["terrain_rise_m"] is None
    assert sample["phase"] == "flying" and not sample["obstacle"]
    flight.battery_pct = 4.
    assert flight.step(.04)["phase"] == "landing"


def test_a_fixed_research_field_with_a_free_scenario_keeps_its_limit():
    site = record(DEFAULT)
    flight = DroneFlight(Aircraft(north_m=220., altitude_m=10., grounded=False),
                         site, PROFILE, {"id": "free"}, fixed_area=True)
    flight.set_input({"forward": 1.})
    assert flight.step(.04)["north_mps"] == pytest.approx(0.)


def test_flying_into_a_hillside_ends_the_flight_and_flying_over_it_does_not():
    low = flight_at(hill_site(), altitude_m=12., grounded=False)
    low.phase = "flying"
    low.set_input({"forward": 1})
    for _ in range(400):
        state = low.step(.04)
        if state["phase"] == "collision":
            break
    assert state["phase"] == "collision" and state["obstacle"] == "지면"
    # Where it stopped, the ground stood more than the ridden depth above the aircraft.
    assert low._ground_rise(state["north_m"], state["east_m"]) - state["altitude_m"] > GROUND_RIDE_M
    assert 60 < state["north_m"] < 90
    over = flight_at(hill_site(), altitude_m=48., grounded=False)
    over.phase = "flying"
    over.set_input({"forward": 1})
    for _ in range(400):
        state = over.step(.04)
    assert state["phase"] == "flying" and state["north_m"] > 100 and state["obstacle"] is None


def test_ground_a_little_above_the_pads_level_is_flown_over_and_landed_on():
    site = hill_site()
    site["terrain"]["rise_m"] = [[min(value, 4.) for value in row] for row in site["terrain"]["rise_m"]]
    flight = flight_at(site, altitude_m=2., grounded=False)
    flight.phase = "flying"
    flight.set_input({"forward": 1})
    for _ in range(300):
        state = flight.step(.04)
    assert state["phase"] == "flying" and state["north_m"] > 100
    flight.clear_input()
    flight.action("land")
    for _ in range(300):
        state = flight.step(.04)
    assert state["phase"] == "ready" and state["grounded"]


def test_a_pilot_cannot_sink_into_a_hill_and_a_landing_on_it_is_refused():
    flight = flight_at(hill_site(), north_m=150., altitude_m=60., grounded=False)
    flight.phase = "flying"
    flight.set_input({"climb": -1})
    for _ in range(1500):
        state = flight.step(.04)
    assert state["phase"] == "flying"
    # The hill is 40 m: the flight stops within the ridden depth under its top, never a metre further.
    assert 40 - GROUND_RIDE_M - 1 < state["altitude_m"] <= 40 - GROUND_RIDE_M + .1
    with pytest.raises(ValueError, match="착륙할 수 없습니다"):
        flight.action("land")
    assert flight.phase == "flying"
    # Over the level part, and over the hollow, a landing is a landing.
    for north in (0., -150.):
        other = flight_at(hill_site(), north_m=north, altitude_m=6., grounded=False)
        other.phase = "flying"
        other.action("land")
        for _ in range(400):
            state = other.step(.04)
        assert state["phase"] == "ready"


def test_a_return_climbs_over_the_ground_and_the_buildings_on_its_way_home():
    tower = {"label": "탑", "height_m": 120., "footprint": [[-140, -10], [-140, 10], [-120, 10], [-120, -10]]}
    aside = {"label": "옆 건물", "height_m": 150., "footprint": [[-140, 60], [-140, 80], [-120, 80], [-120, 60]]}
    site = hill_site(buildings=[tower, aside])
    # From beyond the ridge: the ridge (40 m) is on the way.
    flight = flight_at(site, north_m=200., altitude_m=60., grounded=False)
    flight.phase = "flying"
    assert flight._clear_way_home(flight.runtime.observe()) == 40 + RETURN_MARGIN_M
    # From the south, behind the tower: the tower stands in the hollow (its foot 20 m under the pad's level).
    flight = flight_at(site, north_m=-220., altitude_m=20., grounded=False)
    flight.phase = "flying"
    assert flight.roof_tops[id(tower)] == 100
    flight.action("return")
    assert flight.return_altitude_m == 100 + RETURN_MARGIN_M, "over the tower on the line, not the taller one beside it"
    for _ in range(4000):
        state = flight.step(.04)
        assert state["phase"] != "collision", state
        if state["phase"] == "ready":
            break
    assert state["phase"] == "ready" and math.hypot(state["north_m"], state["east_m"]) < 1
    # Nothing in the way: the site's own return height.
    flight = flight_at(site, east_m=200., altitude_m=12., grounded=False)
    flight.phase = "flying"
    flight.action("return")
    assert flight.return_altitude_m == site["return_altitude_m"]


def test_a_tower_that_stands_under_a_hilltop_pad_is_no_obstacle_at_the_pads_level():
    valley = {"label": "골짜기 건물", "height_m": 15., "footprint": [[-140, -10], [-140, 10], [-120, 10], [-120, -10]]}
    flight = flight_at(hill_site(buildings=[valley]), north_m=-130., altitude_m=3., grounded=False)
    assert flight.roof_tops[id(valley)] == -5
    assert flight._obstacle_at(-130, 0, 3.) is None
    # On level ground the same building is in the way at that height.
    flat = {**hill_site(buildings=[valley]), "terrain": None}
    assert flight_at(flat)._obstacle_at(-130, 0, 3.) == "골짜기 건물"


def test_many_listed_buildings_are_found_through_the_grid_as_they_are_one_by_one():
    blocks = [{"label": f"동 {k}", "height_m": 20. + k % 7 * 9,
               "footprint": [[n, e], [n, e + 22], [n + 31, e + 22], [n + 31, e]]}
              for k, (n, e) in enumerate((n, e) for n in range(-260, 240, 55) for e in range(-250, 250, 45))]
    assert len(blocks) > 48
    gridded = flight_at({**hill_site(buildings=blocks), "terrain": None})
    plain = flight_at({**hill_site(buildings=blocks[:40]), "terrain": None})
    assert gridded.building_cells is not None and plain.building_cells is None
    listed = flight_at({**hill_site(buildings=blocks), "terrain": None})
    listed.building_cells = None
    for north in range(-270, 270, 13):
        for east in range(-260, 260, 11):
            for altitude in (5., 33., 70.):
                assert gridded._obstacle_at(north, east, altitude) == listed._obstacle_at(north, east, altitude)
    # And a flight through one of them ends on it either way.
    for flight in (gridded, listed):
        flight.runtime.state.update(north_m=-262., east_m=-240., altitude_m=10., grounded=False)
        flight.phase = "flying"
        state = flight.step(.04)
        flight.runtime.state["north_m"] = -250.
        state = flight.step(.04)
        assert state["phase"] == "collision" and state["obstacle"] == "동 0"


def peace_gate_point(x, y):
    # From the registered plan in Olympic Park, independent of the model's own transform.
    angle = math.radians(20)
    return {"north_m": -37.5 - x * math.cos(angle) + y * math.sin(angle),
            "east_m": -90.7 + x * math.sin(angle) + y * math.cos(angle)}


@pytest.mark.parametrize("x,y,z,hit", [
    (0, 0, .6, True), (0, 0, 6, False),   # flame plinth
    (6, 0, 6, False), (6, 0, 11, True),   # side opening
    (-6, 17, 7, True), (6, -17, 7, True),
    (0, 10, 16, True), (0, -10, 11, False), (0, 0, 17, False),
    (-15, 0, 17, True), (-15, 0, 20, False),
    (27, 0, 17, False), (27, 17, 17, False), (27, 17, 22, True), (27, 17, 25, False),
    (4.0, 14, 6, True), (3.7, 14, 6, False),  # rotor clearance
])
def test_peace_gate_contacts_agree_with_the_forecast(x, y, z, hit):
    p = peace_gate_point(x, y)
    flight = flight_at(record("olympic_park"), **p, altitude_m=z, grounded=False)
    label = "세계평화의 문" if hit else None
    assert flight._obstacle_at(p["north_m"], p["east_m"], z) == label
    state = flight.step(.04)
    assert state["obstacle"] == label
    assert flight.phase == ("collision" if hit else "flying")


def test_fly_through_peace_gate_and_climb_home_only_clear_of_its_roof():
    site = record("olympic_park")
    flight = flight_at(site, **peace_gate_point(0, 24), heading_deg=250, altitude_m=7, grounded=False)
    flight.set_input({"forward": 1})
    for _ in range(135):
        assert flight.step(.04)["obstacle"] is None
    assert flight.runtime.observe()["east_m"] < -110
    flight.action("return")
    assert flight.phase == "return_climb"
    under = flight_at(site, **peace_gate_point(-15, 0), altitude_m=7, grounded=False)
    with pytest.raises(ValueError, match="세계평화의 문"):
        under.action("return")
    assert under.phase == "flying"


def test_gwanghwamun_has_three_open_passages_and_the_wall_still_blocks_flight():
    site = record("gwanghwamun_square")
    flight = flight_at(site)
    z = flight._ground_rise(282.3, 12.)
    for east in [3.7, 12., 20.3]:
        for north in (276.5, 282.3, 288.4):
            assert flight._obstacle_at(north, east, z+2.3) is None
        assert flight._obstacle_at(282.3, east, z+6.) == "광화문"
    assert flight._obstacle_at(282.3, 7., z+2.) == "광화문"
    assert flight._obstacle_at(282.3, 12., z+18.) == "광화문"
    assert flight._obstacle_at(282.3, 26., z+12.) is None
    assert flight._obstacle_at(282.3, 22., z+18.) is None


def test_sebitseom_pontoon_extends_past_the_old_roof_bounds():
    flight = flight_at(record("banpo_hangang"))
    z = flight._ground_rise(303.8, 7.4)
    assert flight._obstacle_at(326., 10.5, z+1.) == "솔빛"
    assert flight._obstacle_at(326., 10.5, z+6.) is None


@pytest.mark.parametrize("n,e,name,height", [
    (213.1,13.6,"가빛",27.), (293.9,105.7,"채빛",21.), (303.8,7.4,"솔빛",13.),
])
def test_sebitseom_uses_each_floating_buildings_own_height(n, e, name, height):
    flight = flight_at(record("banpo_hangang"))
    z = flight._ground_rise(n, e)
    assert flight._obstacle_at(n, e, z+height-1) == name
    assert flight._obstacle_at(n, e, z+height+1) is None


def test_the_home_field_returns_as_low_as_it_did_with_its_shelters():
    site = record(DEFAULT)
    flight = flight_at(site)
    # 2.9 m shelters and 7 m over them, kept as the field's own figure now that they are gone.
    assert site["buildings"] == [] and flight.roof_clearance_m == 9.9 and flight.ceiling_m == 150
    assert flight.terrain is None and flight._clear_way_home({"north_m": 100., "east_m": 0.}) == 0


def test_vertiport_only_accepts_vertical_free_flight_and_starts_at_the_correct_position(tmp_path):
    app = FastAPI()
    app.include_router(drone_router(ROOT, tmp_path, flights_only=True))
    with TestClient(app) as client:
        url = "/api/v1/drone/config"
        ports = client.get(url).json()["vertiport_sites"]
        assert any(p["vertiport"] == "VP002" and p["area"] == "수도권" for p in ports)
        assert "vertiport_sites" not in client.get(url + "?family=conventional").json()
        assert client.get(url + "?site=vertiport_missing").status_code == 404
        assert client.get(url + "?site=vertiport_vp002&family=conventional").status_code == 422
        config = client.get(url + "?site=vertiport_vp002&include_aam=true").json()
        site = config["site"]
        assert site["deck"]["vertiport"] == "VP002" and [s["id"] for s in config["scenarios"]] == ["free"]
        for model, family in (("camera", "multirotor"), ("kp2a", "multirotor"), ("high_wing", "conventional")):
            with client.websocket_connect("/api/v1/drone/flight") as socket:
                socket.send_json(dict(type="start", family=family, model=model, scenario="free", site=site["id"],
                                      ground_service={"exterior": "skid"}))
                answer = socket.receive_json()
                if family == "conventional":
                    assert answer["type"] == "error" and "버티포트" in answer["message"]
                    continue
                assert answer["type"] == "ready", answer
                state = answer["state"]
                if model == "camera":
                    assert "ground_service" not in state and state["distance_m"] < .1
                else:
                    assert state["ground_service"]["gate"] == site["manual_gate"]["gate"]
                    assert state["ground_service"]["carrier"]["phase"] == "parked"
                    assert answer["instruments"]["gate_carriers"]
