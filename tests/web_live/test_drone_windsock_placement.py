"""The windsock stands where the pilot sees it from the start (data/simulation/drone/*.json).

The ground view looks from the pilot's place at the drone on its pad or runway start. A sock behind
the pilot's shoulder, or right beside the pad, shows nothing the pilot can read the wind from; one
a long way off is a speck. It stands in the first view, well off the pad, and still big enough to
read: inside the middle of the picture (panels cover its sides) and between 45 and 150 m from the
pilot, where a 5.4 m pole fills about two to seven degrees.

It also has to look as if it stands on the ground. From the pilot's eye the grass across the runway
and the river beyond it are one dark band, so a pole in the middle of that grass reads as standing
in the water (the operator, 2026-11-21). It stands just past the runway's far edge instead.
"""
import json
import math
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
M_PER_DEG = 111320
SITES = ("gwangnaru_rotor.json", "gwangnaru_runway.json")


def local(at, origin):
    """North and east, in metres, of a point from the field's origin (the same flat reading the map uses)."""
    return ((at[0] - origin["latitude"]) * M_PER_DEG,
            (at[1] - origin["longitude"]) * M_PER_DEG * math.cos(math.radians(origin["latitude"])))


def bearing(from_point, to_point):
    return math.degrees(math.atan2(to_point[1] - from_point[1], to_point[0] - from_point[0])) % 360


@pytest.mark.parametrize("name", SITES)
def test_the_windsock_is_in_the_first_view_and_far_enough_to_be_off_the_pad(name):
    site = json.loads((ROOT / "data/simulation/drone" / name).read_text(encoding="utf-8"))
    pilot = (site["pilot"]["north_m"], site["pilot"]["east_m"])
    drone = (0.0, 0.0)                                   # the field's origin is where the aircraft starts
    sock = local(site["field"]["windsock"]["at"], site["origin"])
    looking = bearing(pilot, drone)
    off_axis = abs((bearing(pilot, sock) - looking + 180) % 360 - 180)
    assert off_axis <= 15, f"{name}: {off_axis:.0f} degrees off the line of sight, so not in the picture"
    distance = math.hypot(sock[0] - pilot[0], sock[1] - pilot[1])
    assert 45 <= distance <= 150, f"{name}: {distance:.0f} m from the pilot"
    assert math.hypot(*sock) >= 30, f"{name}: too close to the pad and its lights"


@pytest.mark.parametrize("name", SITES)
def test_the_windsock_is_clear_of_the_aircraft_s_line_of_sight(name):
    # Off the line from the pilot to the drone by a few degrees at least, so it never hides the aircraft.
    site = json.loads((ROOT / "data/simulation/drone" / name).read_text(encoding="utf-8"))
    pilot = (site["pilot"]["north_m"], site["pilot"]["east_m"])
    sock = local(site["field"]["windsock"]["at"], site["origin"])
    off_axis = abs((bearing(pilot, sock) - bearing(pilot, (0.0, 0.0)) + 180) % 360 - 180)
    assert off_axis >= 5, f"{name}: only {off_axis:.0f} degrees from the aircraft"


@pytest.mark.parametrize("name", SITES)
def test_the_windsock_stands_on_the_grass_beside_the_runway_and_nowhere_near_the_river(name):
    site = json.loads((ROOT / "data/simulation/drone" / name).read_text(encoding="utf-8"))
    runway = site["field"]["runway"]
    start, end = local(runway["start"], site["origin"]), local(runway["end"], site["origin"])
    length = math.hypot(end[0] - start[0], end[1] - start[1])
    unit = ((end[0] - start[0]) / length, (end[1] - start[1]) / length)
    sock = local(site["field"]["windsock"]["at"], site["origin"])
    along = (sock[0] - start[0]) * unit[0] + (sock[1] - start[1]) * unit[1]
    cross = -(sock[0] - start[0]) * unit[1] + (sock[1] - start[1]) * unit[0]
    assert 5 <= along <= length - 5, f"{name}: {along:.0f} m along a {length:.0f} m runway"
    beyond = abs(cross) - runway["width_m"] / 2
    assert 3 <= beyond <= 8, f"{name}: {beyond:.1f} m past the runway edge (off the runway, and seen against its edge)"
    # On the far side from the pilot, so the runway lies between them and it is seen across it.
    pilot = (site["pilot"]["north_m"], site["pilot"]["east_m"])
    pilot_cross = -(pilot[0] - start[0]) * unit[1] + (pilot[1] - start[1]) * unit[0]
    assert cross * pilot_cross < 0
    for water in site.get("water", []):
        from solutions.aam.flight_simulation.mission.scenarios import contains, distance_to_edge
        assert not contains(water["points"], *sock) and distance_to_edge(water["points"], *sock) >= 15, name
