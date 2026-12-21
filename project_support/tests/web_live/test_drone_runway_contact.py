"""What the runway aircraft meet: the runway under an assisted take-off, the ground when coming
down is more than a landing, a building a site lists and the windsock pole beside the runway, the river.
And what the flight is called while the aircraft is only light on its wheels."""
import json
import math
from pathlib import Path

import pytest

from communication.python.drone_conventional_runtime import ConventionalDroneRuntime, load_profiles
from user_application.drone_mission.catalog import read_runway_catalog
from user_application.drone_mission.conventional_flight import (
    HARD_LANDING_SINK_MPS, LIFTED_HEIGHT_M, NOSE_STRIKE_PITCH_DEG, WING_STRIKE_ROLL_DEG, ConventionalFlight)

ROOT = Path(__file__).resolve().parents[3]
ASSETS = ROOT / "digital_twin/model_library/visual_assets/aircraft/civilian"
CONFIG = read_runway_catalog(ROOT / "data/simulation/drone/gwangnaru_runway.json", load_profiles(), ASSETS)
SITE = CONFIG["site"]
FREE = next(item for item in CONFIG["scenarios"] if item["id"] == "free")
DEPARTURE = next(item for item in CONFIG["scenarios"] if item["id"] == "departure")
STEP = .04


def profile_of(model_id):
    return next(model for model in CONFIG["models"] if model["id"] == model_id)


def real(model_id, wind=(0., 0., 0.)):
    return ConventionalDroneRuntime(model_id, heading_deg=SITE["heading_deg"], wind_ned_mps=wind,
                                    runway_length_m=SITE["runway"]["length_m"], runway_width_m=SITE["runway"]["width_m"])


class Scripted:
    """A runtime that is wherever the test says: each step moves to the next given state."""
    BASE = {"time_s": 0., "north_m": 0., "east_m": 0., "altitude_m": 0., "north_mps": 0., "east_mps": 0., "climb_mps": 0.,
            "heading_deg": SITE["heading_deg"], "pitch_deg": 0., "roll_deg": 0., "prop_rpm": 0., "throttle": 0., "airspeed_mps": 0.,
            "ground_speed_mps": 0., "along_runway_m": 0., "cross_runway_m": 0., "battery_pct": 100., "alpha_deg": 0.,
            "rotors_rpm": [0.], "grounded": True, "on_runway": True, "stalled": False, "flight_phase": "parked", "sensors": {}}

    def __init__(self, *states):
        self.states = [dict(self.BASE, **state) for state in states]
        self.index = 0

    def observe(self):
        return dict(self.states[self.index])

    def step(self, *_):
        self.index = min(self.index + 1, len(self.states) - 1)
        return self.observe()

    def close(self):
        pass


def scripted(*states, model_id="high_wing", site=SITE):
    return ConventionalFlight(Scripted(*states), site, profile_of(model_id), FREE)


AIR = {"grounded": False, "flight_phase": "airborne", "ground_speed_mps": 14., "airspeed_mps": 14.}
DOWN = {"grounded": True, "flight_phase": "landing_roll", "ground_speed_mps": 13., "altitude_m": 0.}


@pytest.mark.parametrize("model_id", ["kp2_mini", "high_wing", "powered_glider"])
def test_an_assisted_take_off_keeps_to_the_runway_even_across_a_strong_wind(model_id):
    # Nine metres a second straight across, the strongest the studio offers.
    across = math.radians(SITE["heading_deg"] + 90)
    wind = (-9 * math.cos(across), -9 * math.sin(across), 0.)
    with real(model_id, wind) as runtime:
        flight = ConventionalFlight(runtime, SITE, profile_of(model_id), DEPARTURE)
        flight.action("takeoff")
        for _ in range(400):
            state = flight.step(STEP)
            if not state["grounded"]:
                break
            assert state["on_runway"] and abs(state["cross_runway_m"]) < SITE["runway"]["width_m"] / 2 - 3
        assert not state["grounded"] and state["along_runway_m"] < SITE["runway"]["length_m"] / 2
        assert state["phase"] != "collision"


def test_coming_down_hard_nose_first_or_on_a_wing_is_a_crash_and_a_landing_is_not():
    hard = scripted({**AIR, "altitude_m": .2, "climb_mps": -(HARD_LANDING_SINK_MPS + .5)}, DOWN)
    state = hard.step(STEP)
    assert state["phase"] == "collision" and state["obstacle"].startswith("지면, 하강률 3.5")
    assert hard.step(STEP)["phase"] == "collision", "nothing moves after a crash"
    wing = scripted({**AIR, "altitude_m": .2, "climb_mps": -1., "roll_deg": WING_STRIKE_ROLL_DEG + 3}, DOWN).step(STEP)
    assert wing["phase"] == "collision" and wing["obstacle"] == "지면, 날개 접지"
    nose = scripted({**AIR, "altitude_m": .2, "climb_mps": -1., "pitch_deg": NOSE_STRIKE_PITCH_DEG - 2}, DOWN).step(STEP)
    assert nose["phase"] == "collision" and nose["obstacle"] == "지면, 기수 접지"
    for landing in ({"climb_mps": -1.2}, {"climb_mps": -2.6, "roll_deg": 8.}, {"climb_mps": -.4, "pitch_deg": 6., "roll_deg": -12.}):
        flight = scripted({**AIR, "altitude_m": 4.}, {**AIR, "altitude_m": .3, **landing}, DOWN)
        assert flight.step(STEP)["phase"] == "flying"
        gentle = flight.step(STEP)
        assert gentle["phase"] == "landing_roll" and gentle["obstacle"] is None, landing


def test_a_real_dive_into_the_ground_ends_the_flight_and_a_glide_onto_it_does_not():
    with real("high_wing") as runtime:
        flight = ConventionalFlight(runtime, SITE, profile_of("high_wing"), DEPARTURE)
        flight.action("takeoff")
        for _ in range(600):
            state = flight.step(STEP)
            if state["altitude_m"] > 25:
                break
        flight.set_input({"forward": 1, "right": 0, "climb": -1, "yaw": 0})
        for _ in range(600):
            state = flight.step(STEP)
            if state["grounded"]:
                break
        assert state["phase"] == "collision" and state["obstacle"].startswith("지면")
        frozen = flight.step(STEP)
        assert frozen["time_s"] == state["time_s"] and frozen["north_m"] == state["north_m"]
    # Straight ahead from the runway (the free flight; the departure turns out over the river).
    with real("high_wing") as runtime:
        flight = ConventionalFlight(runtime, SITE, profile_of("high_wing"), FREE)
        flight.action("takeoff")
        for _ in range(500):
            state = flight.step(STEP)
            if state["altitude_m"] > 12:
                break
        flight.set_input({"forward": -1, "right": 0, "climb": 0, "yaw": 0})
        phases = []
        for _ in range(1500):
            state = flight.step(STEP)
            phases.append(state["phase"])
            if state["grounded"] and state["ground_speed_mps"] < .2:
                break
        assert state["phase"] == "ready" and state["obstacle"] is None
        assert "landing_roll" in phases and "collision" not in phases


def test_light_on_its_wheels_is_not_flying_and_not_landing():
    """Full power with the nose held down: the runtime reports the aircraft airborne and landing in
    turn several times a second. The flight is still a ground roll, and no touchdown is a crash."""
    with real("high_wing") as runtime:
        flight = ConventionalFlight(runtime, SITE, profile_of("high_wing"), FREE)
        flight.set_input({"forward": 1, "right": 0, "climb": -.3, "yaw": 0})
        seen, hops = set(), 0
        previous = flight.snapshot()
        for _ in range(230):
            state = flight.step(STEP)
            assert state["altitude_m"] <= LIFTED_HEIGHT_M
            seen.add(state["phase"])
            hops += previous["grounded"] != state["grounded"]
            previous = state
        assert hops >= 4, "the runtime does hop here; this is the case being guarded"
        assert seen <= {"ready", "takeoff_roll"}, seen


def test_a_listed_building_and_the_windsock_pole_stop_an_aircraft_that_reaches_them():
    # The field stands nothing of its own (below): a hut is put on a copy of it, 55 m east of the runway's start.
    hut = {"label": "시험 건물", "height_m": 2.9,
           "footprint": [[78.84, 54.37], [77.75, 58.67], [73.54, 57.57], [74.64, 53.17]]}
    site = {**SITE, "buildings": [hut]}
    centre = [sum(p[i] for p in hut["footprint"]) / 4 for i in (0, 1)]
    edge = min(hut["footprint"], key=lambda p: p[1])
    # Rolling into it on the ground.
    rolled = scripted({"north_m": centre[0], "east_m": centre[1] - 20, "ground_speed_mps": 6., "flight_phase": "ground_roll", "on_runway": False},
                      {"north_m": centre[0], "east_m": centre[1], "ground_speed_mps": 6., "flight_phase": "ground_roll", "on_runway": False},
                      site=site).step(STEP)
    assert rolled["phase"] == "collision" and rolled["obstacle"] == hut["label"]
    # A wing tip is enough: the fuselage half a span clear of the wall is not clear.
    reach = profile_of("high_wing")["wingspan_m"] / 2
    clipped = scripted({**AIR, "altitude_m": 1.5, "north_m": edge[0], "east_m": edge[1] - reach + .2},
                       {**AIR, "altitude_m": 1.5, "north_m": edge[0] + 1, "east_m": edge[1] - reach + .2}, site=site).step(STEP)
    assert clipped["phase"] == "collision"
    # Over the roof, or well to one side, is free.
    over = scripted({**AIR, "altitude_m": hut["height_m"] + 1.5, "north_m": centre[0], "east_m": centre[1]},
                    {**AIR, "altitude_m": hut["height_m"] + 1.5, "north_m": centre[0] + 1, "east_m": centre[1]}, site=site).step(STEP)
    assert over["phase"] == "flying" and over["obstacle"] is None
    # Where the hut stood on the copy, the field itself is free: nothing is there to hit.
    free = scripted({**AIR, "altitude_m": 1.5, "north_m": centre[0], "east_m": centre[1]},
                    {**AIR, "altitude_m": 1.5, "north_m": centre[0] + 1, "east_m": centre[1]}).step(STEP)
    assert free["phase"] == "flying" and free["obstacle"] is None
    # The windsock: its pole, as high as it stands.
    flight = scripted({**AIR, "altitude_m": 3.})
    pole = flight.poles[0]
    assert pole["height_m"] == SITE["field"]["windsock"]["pole_m"]
    for altitude, expected in ((3., "collision"), (pole["height_m"] + 1., "flying")):
        state = scripted({**AIR, "altitude_m": altitude, "north_m": pole["north_m"] - 5, "east_m": pole["east_m"]},
                         {**AIR, "altitude_m": altitude, "north_m": pole["north_m"], "east_m": pole["east_m"] + .4}).step(STEP)
        assert state["phase"] == expected, altitude
    assert scripted({**AIR, "altitude_m": 3., "north_m": pole["north_m"], "east_m": pole["east_m"] + 6},
                    {**AIR, "altitude_m": 3., "north_m": pole["north_m"] + 1, "east_m": pole["east_m"] + 6}).step(STEP)["phase"] == "flying"


def test_the_runway_itself_and_its_start_are_clear_of_everything_that_stops_an_aircraft():
    heading = math.radians(SITE["heading_deg"])
    flight = scripted({})
    half = SITE["runway"]["width_m"] / 2
    for along in range(0, SITE["runway"]["length_m"] + 1, 5):
        for cross in (-half, 0., half):
            north = along * math.cos(heading) - cross * math.sin(heading)
            east = along * math.sin(heading) + cross * math.cos(heading)
            here = dict(Scripted.BASE, north_m=north, east_m=east)
            assert flight._standing_in_the_way(here, here) is None, (along, cross)


def test_the_river_is_still_the_river():
    water = SITE["water"][0]["points"]
    north = sum(p[0] for p in water) / len(water)
    east = sum(p[1] for p in water) / len(water)
    wet = scripted({**AIR, "altitude_m": .2, "climb_mps": -1., "north_m": north, "east_m": east},
                   {**DOWN, "north_m": north, "east_m": east}).step(STEP)
    assert wet["phase"] == "collision" and wet["obstacle"] == "한강 수면"


def test_the_field_stands_nothing_that_is_drawn_or_can_be_hit():
    # The pilots' shelters were a slab on four thin posts each: beside a full-size aircraft they read as a bare
    # frame (2026-12-16 user report). They are neither drawn (field.shelters) nor solid (buildings) at either pad.
    for name in ("gwangnaru_runway.json", "gwangnaru_rotor.json"):
        site = json.loads((ROOT / "data/simulation/drone" / name).read_text(encoding="utf-8"))
        assert site["buildings"] == [], name
        assert "shelters" not in site["field"], name
    field = (ROOT / "digital_twin/visualization/web/drone_field.js").read_text(encoding="utf-8")
    assert "field.shelters" not in field and "cylinder" not in field


@pytest.mark.parametrize(("changes", "battery", "reason"), [
    ({"on_runway": False}, 100., "off_runway"),
    ({"heading_deg": SITE["heading_deg"] + 15.01}, 100., "heading"),
    ({"heading_deg": SITE["heading_deg"] - 15.01}, 100., "heading"),
    ({"along_runway_m": SITE["runway"]["length_m"] - 44.99}, 100., "short_runway"),
    ({"along_runway_m": SITE["runway"]["length_m"] - 45., "heading_deg": SITE["heading_deg"] - 15.}, 8., None),
    ({}, 7.999, "battery"),
    ({}, 100., None),
])
def test_assist_availability_shown_is_the_action_decision(changes, battery, reason):
    flight = scripted(changes)
    flight.battery_pct = battery
    assert flight.snapshot()["departure_assist_block"] == reason
    if reason:
        with pytest.raises(ValueError):
            flight.action("takeoff")
        assert not flight.departure_assist
    else:
        flight.action("takeoff")
        assert flight.snapshot()["departure_assist"]
        assert flight.snapshot()["departure_assist_block"] is None
        flight.action("cancel_assist")


def test_assist_availability_rechecks_the_latest_runway_position_on_step():
    flight = scripted({}, {"along_runway_m": 131.}, {"along_runway_m": 36.})
    assert flight.snapshot()["departure_assist_block"] is None
    assert flight.step(STEP)["departure_assist_block"] == "short_runway"
    assert flight.step(STEP)["departure_assist_block"] is None
