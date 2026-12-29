"""What a way through the air has to look like for the whole fleet to fly it on its wing (models/route_criteria.py), and what
follows from it: the way that is picked over a network, and where a climb and a cruise end."""
import math
import re
from pathlib import Path

import pytest

from models import flight_plan as fp
from models import route_criteria as criteria
from models.route_network import network as build_network
from models.vertiport_layout import generate_layout, validate_definition

LATITUDE, LONGITUDE = 37.5, 127.0
NORTH = math.radians(6371000.0)                       # metres in a degree of latitude
EAST = NORTH * math.cos(math.radians(LATITUDE))


def at(east_m, north_m):
    return LATITUDE + north_m / NORTH, LONGITUDE + east_m / EAST


def way(*legs):
    """Places from (length in metres, course in degrees) one after the other."""
    east = north = 0.0
    places = [at(east, north)]
    for length, course in legs:
        east += length * math.sin(math.radians(course))
        north += length * math.cos(math.radians(course))
        places.append(at(east, north))
    return places


def rules(*legs):
    return [(problem["rule"], problem["place"]) for problem in criteria.problems(way(*legs))]


def test_every_turn_is_a_curve_that_both_legs_have_room_for():
    assert rules((3000, 0), (3000, 40)) == []
    assert rules((3000, 0), (3000, 90)) == [], "2 km of each leg, and the 800 m at the pads"
    assert rules((2700, 0), (3000, 90)) == [("departure", 1)] and rules((3000, 0), (2700, 90)) == [("arrival", 2)]
    assert rules((3000, 350), (3000, 80)) == [], "over north it is ninety degrees too"


def test_nothing_turns_back_along_a_curve():
    assert rules((9000, 0), (9000, 118)) == [] and rules((9000, 0), (9000, 125)) == [("turn", 1)]
    found = criteria.problems(way((9000, 90), (9000, 290)))
    assert found[0]["value"] == pytest.approx(160, abs=.1) and found[0]["limit"] == criteria.SHARPEST_TURN_DEG


def test_two_turns_stand_as_far_apart_as_their_curves_reach():
    # 2 km x tan 20 degrees on either side: 1,456 m between two turns of forty degrees, 1,072 m between two of thirty.
    assert criteria.curve_reach_m(40) == pytest.approx(727.94, abs=.01) and criteria.curve_reach_m(30) == pytest.approx(535.90, abs=.01)
    assert criteria.curve_reach_m(90) == pytest.approx(2000) and criteria.curve_reach_m(150) == criteria.curve_reach_m(40), "a turn without a curve"
    assert rules((3000, 0), (1475, 40), (3000, 80)) == []
    assert rules((3000, 0), (1400, 40), (3000, 80)) == [("spacing", 2)]
    assert rules((3000, 0), (1090, 30), (3000, 0)) == []
    short = criteria.problems(way((3000, 0), (1000, 30), (3000, 0)))
    assert [(p["rule"], round(p["value"], -1), round(p["limit"], -1)) for p in short] == [("spacing", 1000, 1070)]


def test_a_place_on_the_straight_does_not_shorten_what_a_curve_needs():
    assert rules((3000, 0), (800, 40), (800, 40), (3000, 80)) == []
    assert rules((3000, 0), (300, 40), (3000, 40)) == [], "nothing turns after it"
    assert rules((3000, 0), (700, 40), (700, 40), (3000, 80)) == [("spacing", 3)]


def test_the_climb_is_over_before_the_first_turn_and_the_last_one_before_the_approach():
    # 800 m of climb and 728 m for the curve.
    assert rules((1550, 0), (3000, 40)) == [] and rules((1500, 0), (3000, 40)) == [("departure", 1)]
    assert rules((3000, 0), (1550, 40)) == [] and rules((3000, 0), (1500, 40)) == [("arrival", 2)]
    assert rules((300, 0), (5000, 0), (300, 0)) == [], "straight from pad to pad the places do not matter"
    assert rules((300, 0), (1250, 0), (3000, 40)) == [], "the climb goes on over a place that is straight ahead"


def test_a_sharp_corner_becomes_a_curve_of_thirty_degrees_at_a_place():
    before, corner, after = way((4000, 0), (4000, 90))
    curve = criteria.curve_around(before, corner, after)
    assert len(curve) == 3
    # The circle of 2 km touches both legs 2 km from the corner, the first place stands 2 km x tan 15 degrees further on.
    assert math.dist((curve[0][0] * NORTH, curve[0][1] * EAST), (corner[0] * NORTH, corner[1] * EAST)) == pytest.approx(2000 - 535.9, rel=2e-3)
    assert criteria.problems([before, *curve, after]) == []
    turned = criteria.curve_around(*way((4000, 0), (4000, 300)))
    assert len(turned) == 2 and turned[1][1] < LONGITUDE, "to the left as well"


def test_the_way_along_a_curve_is_shorter():
    # Over the corner of 90 degrees 2 x 2,000 m, along the three places 6 x 2,000 m x tan 15 degrees.
    assert criteria.curve_saves_m(90) == pytest.approx(4000 - 6 * 535.898, abs=.01)
    assert criteria.curve_saves_m(40) == 0 and criteria.curve_saves_m(130) == 0


def test_a_way_gets_all_of_its_curves():
    places = way((4000, 0), (5000, 90), (5000, 60), (5000, 340), (5000, 340))
    curves = criteria.curves_along(places)
    assert [len(curve) for curve in curves] == [0, 3, 0, 3, 0, 0], "thirty degrees are rounded off as they are"
    assert curves[1] == criteria.curve_around(*places[:3])
    assert [len(curve) for curve in criteria.curves_along(places[::-1])] == [0, 0, 3, 0, 3, 0], "the same from the other end"
    # Two corners of 90 degrees 3 km apart: neither has room beside the other.
    assert criteria.curves_along(way((4000, 0), (3000, 90), (4000, 0))) == [[], [], [], []]
    assert criteria.curves_along(way((4000, 0))) == [[], []] and criteria.curves_along([]) == []


def test_the_timetable_is_told_what_every_turn_of_a_way_costs():
    # Ninety degrees with a curve, thirty as they are, and ninety beside the landing pad where the curve has no room.
    turns = criteria.turns_along(way((4000, 0), (5000, 90), (5000, 60), (1900, 330)))
    assert [degrees for degrees, _saved, _corner in turns] == pytest.approx([0, 90, 30, 90, 0], abs=.05)
    assert [saved for _degrees, saved, _corner in turns] == pytest.approx([0, criteria.curve_saves_m(90), 0, 0, 0], abs=2)
    assert [corner for _degrees, _saved, corner in turns] == [False, False, False, True, False]
    assert criteria.turns_along([]) == [] and [tuple(turn) for turn in criteria.turns_along(way((4000, 0)))] == [(0, 0, False)]*2


def test_there_is_no_curve_without_room_or_without_need():
    assert criteria.curve_around(*way((1900, 0), (4000, 90))) == [], "2 km are taken of each leg"
    assert criteria.curve_around(*way((4000, 0), (4000, 90)), reach_after_m=2100) == [], "the next curve needs its share"
    assert criteria.curve_around(*way((4000, 0), (4000, 35))) == []
    assert criteria.curve_around(*way((9000, 0), (9000, 175))) == [], "a way back is no curve"


# ------------------------------------------------------------------------------------------------- over a network

def vertiport(identifier, place):
    definition = validate_definition({"name": identifier, "latitude": place[0], "longitude": place[1], "heading_deg": 0, "gates": 2,
                                      "platform_height_m": 20, "fatos": [{"role": "takeoff"}, {"role": "landing"}]})
    return {**definition, "id": identifier, "layout": generate_layout(definition)}


def network_of(places, corridors, last=(0, 14000)):
    """From A at the origin to B: `places` are {name: (east, north) in metres}, `corridors` pairs of names from A to B."""
    ports = [vertiport("A", at(0, 0)), vertiport("B", at(*last))]
    nodes = [{"id": name, "name": name, "latitude": at(*place)[0], "longitude": at(*place)[1], "altitude_m": 304.8, "altitude_reference": "agl"}
             for name, place in places.items()]
    links = [{"id": f"L{k}", "name": f"L{k}", "from": {"A": "fato:A:F1"}.get(a, a), "to": {"B": "fato:B:F2"}.get(b, b),
              "segment": "C" if a == "A" else "G" if b == "B" else "F", "width_m": 300.0} for k, (a, b) in enumerate(corridors)]
    return ports, build_network(nodes, links, ports)


@pytest.mark.parametrize("aside_m, chosen", [(3000, ["round 1", "round 2"]), (16000, ["corner 1", "corner 2"])])
def test_the_way_that_can_be_flown_on_the_wing_is_picked_before_a_shorter_one(aside_m, chosen):
    # Over the two corners it is shorter, but they are 1 km apart and turn by 90 degrees; round them it is longer and gentle.
    half = aside_m / 2
    ports, network = network_of({"in": (0, 3000), "corner 1": (0, 6500), "corner 2": (1000, 6500), "round 1": (-half, 6000), "round 2": (-half, 8000),
                                 "out": (0, 11000)},
                                [("A", "in"), ("in", "corner 1"), ("corner 1", "corner 2"), ("corner 2", "out"), ("in", "round 1"), ("round 1", "round 2"),
                                 ("round 2", "out"), ("out", "B")])
    found = fp.air_path(network, "fato:A:F1", "fato:B:F2")
    places = [node for node in found["nodes"] if not node.startswith("fato:")]
    assert places == ["in", *chosen, "out"]


def test_a_sharp_corner_of_the_cruise_is_flown_along_its_curve():
    ports, network = network_of({"first": (0, 3000), "corner": (0, 9000), "last": (6000, 9000)}, [("A", "first"), ("first", "corner"), ("corner", "last"), ("last", "B")],
                                last=(10000, 9000))
    plan = fp.build_plan(fp.validate_request({"from_vertiport": "A", "to_vertiport": "B"}, fp.plan_options(ports, network)), ports, network)
    cruise = next(leg for leg in plan["legs"] if leg["stage"] == "cruise")
    assert cruise["waypoints"] == ["first", "corner", "last"], "it is named as it was"
    places = [(point[1], point[0]) for point in cruise["path"]]
    curve = criteria.curve_around((ports[0]["latitude"], LONGITUDE), at(0, 9000), at(6000, 9000))
    assert len(places) == 7 and len(curve) == 3
    for flown, drawn in zip(places[2:5], curve):
        assert flown == pytest.approx(drawn, abs=2e-6)
    assert {point[2] for point in cruise["path"]} == {304.8} and {point[3] for point in cruise["path"]} == {"agl"}
    whole = sum(math.dist((a[0] * NORTH, a[1] * EAST), (b[0] * NORTH, b[1] * EAST)) for a, b in zip(places, places[1:]))
    assert cruise["distance_m"] == pytest.approx(whole, rel=2e-3)


def flown_legs(ports, network):
    plan = fp.build_plan(fp.validate_request({"from_vertiport": "A", "to_vertiport": "B"}, fp.plan_options(ports, network)), ports, network)
    return {leg["stage"]: leg for leg in plan["legs"] if leg["stage"] in ("climb", "cruise", "descent")}


def test_a_corner_beside_a_pad_is_flown_slowly():
    # The curve would begin on the climb. Until the next pad nobody gets onto its wing and off it again in time: the climb goes on to
    # the corner, and the descent begins at one.
    ports, network = network_of({"corner": (0, 2000), "last": (6000, 2000)}, [("A", "corner"), ("corner", "last"), ("last", "B")], last=(10000, 2000))
    flown = flown_legs(ports, network)
    assert flown["climb"]["waypoints"] == ["fato:A:F1", "corner"] and flown["climb"]["distance_m"] == pytest.approx(2000, abs=40)
    assert flown["cruise"]["waypoints"] == ["corner", "last"] and len(flown["cruise"]["path"]) == 3
    assert flown["descent"]["distance_m"] == 800.0, "nothing turns at the other end"
    ports, network = network_of({"first": (4000, 0), "corner": (10000, 0)}, [("A", "first"), ("first", "corner"), ("corner", "B")], last=(10000, 2000))
    flown = flown_legs(ports, network)
    assert flown["climb"]["distance_m"] == 800.0
    assert flown["cruise"]["waypoints"] == ["first", "corner"] and len(flown["cruise"]["path"]) == 3
    assert flown["descent"]["waypoints"] == ["corner", "fato:B:F2"] and flown["descent"]["distance_m"] == pytest.approx(2000, abs=40)


@pytest.mark.parametrize("course, places", [(40, 1), (60, 2), (150, 1)])
def test_climb_and_cruise_keep_their_ends_where_there_is_room(course, places):
    # 40 degrees are a turn like any other, for 60 there is a curve, and the corner of 150 is far enough from both pads.
    east, north = 6000*math.sin(math.radians(course)), 3000+6000*math.cos(math.radians(course))
    ports, network = network_of({"first": (0, 3000)}, [("A", "first"), ("first", "B")], last=(east, north))
    flown = flown_legs(ports, network)
    assert flown["climb"]["distance_m"] == 800.0 and flown["descent"]["distance_m"] == 800.0
    assert len(flown["cruise"]["path"]) == places+2


def test_a_climb_and_a_descent_of_several_links_end_at_the_corner_beside_the_pad():
    ports, network = network_of({"corner": (0, 1500), "up": (3000, 1500), "down": (9000, 1500), "last corner": (12000, 1500)},
                                [("A", "corner"), ("corner", "up"), ("up", "down"), ("down", "last corner"), ("last corner", "B")], last=(12000, 0))
    for link in network["links"]:
        link["segment"] = {"L1": "C", "L3": "G"}.get(link["id"], link["segment"])
    flown = flown_legs(ports, network)
    assert flown["climb"]["waypoints"] == ["fato:A:F1", "corner"] and flown["descent"]["waypoints"] == ["last corner", "fato:B:F2"]
    assert flown["cruise"]["waypoints"] == ["corner", "up", "down", "last corner"]


def test_a_curve_that_would_begin_on_the_climb_is_none():
    # 2,000 m are taken of a leg for 90 degrees, and 800 m of it are climbed.
    for first_m, corner in ((2700, True), (2900, False)):
        assert [turn[2] for turn in criteria.turns_along(way((first_m, 0), (6000, 90)))] == [False, corner, False]


def test_climb_and_cruise_end_eight_hundred_metres_from_the_pads():
    ports, network = network_of({"first": (0, 3000), "last": (0, 11000)}, [("A", "first"), ("first", "last"), ("last", "B")])
    flown = flown_legs(ports, network)
    assert flown["climb"]["distance_m"] == 800.0 and flown["descent"]["distance_m"] == 800.0
    assert flown["climb"]["path"][-1] == flown["cruise"]["path"][0] and flown["cruise"]["path"][-1] == flown["descent"]["path"][0]
    assert flown["climb"]["path"][-1][2] == 304.8, "the climb is over at the height of the cruise"
    assert flown["climb"]["waypoints"] == ["fato:A:F1", "first"] and flown["cruise"]["waypoints"] == ["first", "last"]
    assert flown["descent"]["waypoints"] == ["last", "fato:B:F2"]
    whole = math.dist((ports[0]["latitude"] * NORTH, 0), (ports[1]["latitude"] * NORTH, 0))
    assert sum(leg["distance_m"] for leg in flown.values()) == pytest.approx(whole, abs=60), "nothing of the way is lost"


def test_a_first_leg_too_short_to_be_cut_stays_the_climb():
    ports, network = network_of({"first": (0, 900), "last": (0, 13100)}, [("A", "first"), ("first", "last"), ("last", "B")])
    assert flown_legs(ports, network)["climb"]["distance_m"] == pytest.approx(900, abs=40)


def test_the_maps_draw_the_curves_that_are_flown():
    # A browser can not read the numbers from here: visualization/web/route_curves.js has them once more.
    source = (Path(__file__).resolve().parents[2] / "visualization/web/route_curves.js").read_text(encoding="utf-8")
    drawn = {name: float(value) for name, value in re.findall(r"^export const ([A-Z_]+) = ([\d.]+);", source, re.MULTILINE)}
    names = ("CLIMB_END_M", "CORNER_DEG", "CRUISE_END_M", "SHARPEST_TURN_DEG", "SHORTEST_REST_M", "TURN_RADIUS_M")
    assert drawn == {name: getattr(criteria, name) for name in names}
