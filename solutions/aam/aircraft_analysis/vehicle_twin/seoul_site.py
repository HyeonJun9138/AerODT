"""The VehicleTwin flying site: off the Jamsil vertiport's deck, with Seoul's other vertiports round it.

The KP-2 flights of VehicleTwin borrowed the Gwangnaru drone park until 2026-12-03, and with it the
park's 150 m ceiling for hobby drones. This site starts on the take-off FATO of the Jamsil vertiport
that AAM's OpsSim flies from (the same definition and the same compiled layout) and names the other
vertiports of the capital area. Each test route ends at the landing FATO of its selected vertiport.
"""

from functools import lru_cache
import json
from math import atan2, degrees, hypot

from foundation.native import load
from models.vertiport_layout import generate_layout, validate_definition

from solutions.aam.flight_simulation.mission.vertiport_sites import (
    ENGLISH, GROUND_ELLIPSOID_M, GROUND_ORTHOMETRIC_M, fato_position, metres_per_degree, nearby_ports,
)

# The legs of the route are calculated in C++: src/seoul_site.cpp. Here the site is read and put together.
_native = load("seoul_site")
CEILING_M = _native.CEILING_M
FINAL_TURN_ACCEL_MPS2 = _native.FINAL_TURN_ACCEL_MPS2
# The route's legs for one cruise speed: straights joined by a tangent arc at each bend. Each waypoint is where a leg
# ends (vdt_turn_course.turn_leg flies them).
route_waypoints = _native.route_waypoints

ORIGIN_ID, DESTINATION_ID = "VP002", "VP004"
TEST_DESTINATIONS = {"kp2a_v04": (DESTINATION_ID,), "kp2c_v21": ("VP009", "VP017", DESTINATION_ID)}
# The ways to the other two, between the two FATO centres. They followed the Seoul corridors of September 2026 and are the test
# route's own since the network was drawn anew (ADR 20261229): the buildings along it were fetched and the controllers were
# compared on this way, and an operator may edit the network.
CITY_FIXES = {
    "VP009": (
        dict(id="rn-4d195459", label="지점 3", label_en="Fix 3", latitude=37.52018884983738, longitude=127.06762958704661),
        dict(id="WP009", label="청담대교 중간지점", label_en="Cheongdam Bridge", latitude=37.526451, longitude=127.064361),
        dict(id="rn-2fd2b992", label="지점 2", label_en="Fix 2", latitude=37.53419769011124, longitude=127.0453224553613),
    ),
    "VP017": (
        dict(id="rn-6edb1160", label="잠실7동", label_en="Jamsil 7-dong", latitude=37.50319515124979, longitude=127.07136011648002),
        dict(id="rn-6816fd4c", label="개포3동", label_en="Gaepo 3-dong", latitude=37.499369764533085, longitude=127.08634407293437),
    ),
}
# The route keeps to the Han river (2026-12-03). The straight line it replaced, Jamsil to a fix off Seongsu Bridge
# and then due west, crossed the Samsung-dong towers (198 m) 1.2 km out and the Yongsan towers (132 m) 0.7 km before
# the pad: kept over them, the plan's low transition heights were lost and the KP-2C's battery ran out. These fixes
# follow the lowest way over the V-World buildings, weighted to open water: out along the Tancheon to the river
# (data/workspace/logs/runs/20261203-vt-route-safety/river/find_route.py). The last turns north off the river
# south of Ichon onto a 2 km final over the low riverside blocks (nothing above 32 m within 60 m of it).
RIVER_FIXES = (
    dict(id="WP_TANCHEON", label="탄천", label_en="Tancheon", latitude=37.51997, longitude=127.06765),
    dict(id="WP_HAN_1", label="한강 경유점 1", label_en="Han river fix 1", latitude=37.52844, longitude=127.05475),
    dict(id="WP_HAN_2", label="한강 경유점 2", label_en="Han river fix 2", latitude=37.53547, longitude=127.02851),
    dict(id="WP_HAN_3", label="한강 경유점 3", label_en="Han river fix 3", latitude=37.51421, longitude=126.98847),
    dict(id="WP_FINAL", label="용산 접근", label_en="Yongsan final", latitude=37.51183, longitude=126.96353),
)


def read_vertiports(files, destination=DESTINATION_ID):
    """The first of `files` that holds both ends of the test route, compiled as OpsSim compiles them."""
    for path in files:
        try:
            records = json.loads(path.read_text(encoding="utf-8"))["vertiports"]
            found = {r.get("id"): r for r in records}
            if ORIGIN_ID in found and destination in found:
                definitions = [validate_definition(r) for r in records]
                return [dict(d, layout=generate_layout(d)) if d["id"] in (ORIGIN_ID, destination) else d
                        for d in definitions]
        except (OSError, ValueError, KeyError, TypeError):
            continue
    raise RuntimeError(f"잠실 출발 또는 도착 버티포트({destination}) 정의를 찾을 수 없습니다.")


def _route_fixes(destination):
    if destination == DESTINATION_ID:
        return RIVER_FIXES
    if destination not in CITY_FIXES:
        raise ValueError("등록된 시험 목적지를 선택하세요.")
    return CITY_FIXES[destination]


def seoul_site(files, destination=DESTINATION_ID):
    """The site the flight display and the flight itself read: origin, deck, vertiports and the test route."""
    files = tuple(files)
    fixes = _route_fixes(destination)
    records = read_vertiports(files, destination)
    by_id = {r["id"]: r for r in records}
    start, goal = by_id[ORIGIN_ID], by_id[destination]
    latitude, longitude, pad = fato_position(start, "takeoff")
    north_m, east_m = metres_per_degree(latitude)
    local = lambda lat, lon: ((lat - latitude) * north_m, (lon - longitude) * east_m)
    goal_lat, goal_lon, goal_pad = fato_position(goal, "landing")
    vertiports = nearby_ports(records, start, local, goal)
    goal_north, goal_east = local(goal_lat, goal_lon)
    corners = [dict(id=fix["id"], label=fix["label"], label_en=fix["label_en"],
                    **dict(zip(("north_m", "east_m"), local(fix["latitude"], fix["longitude"])))) for fix in fixes]
    corners.append(dict(id=destination, label=goal["name"] + " 버티포트", label_en=ENGLISH.get(goal["name"], goal["name"]) + " Vertiport",
                        north_m=goal_north, east_m=goal_east))
    # The observer stands on the deck beside the pad, toward the middle of the deck.
    centre_north, centre_east = local(start["latitude"], start["longitude"])
    away = hypot(centre_north, centre_east) or 1.0
    reach = 2.2 * pad["radius_m"]
    return dict(
        id="seoul_vertiports", ground="terrain",
        name=start["name"] + " 버티포트", name_en=ENGLISH[start["name"]] + " Vertiport",
        origin=dict(latitude=latitude, longitude=longitude, height_m=GROUND_ELLIPSOID_M,
                    orthometric_height_m=GROUND_ORTHOMETRIC_M),
        deck=dict(vertiport=ORIGIN_ID, destination=destination, height_m=start["platform_height_m"],
                  destination_height_m=goal["platform_height_m"]),
        range_m=30000, ceiling_m=CEILING_M, pad_radius_m=pad["tlof_radius_m"],
        heading_deg=degrees(atan2(corners[0]["east_m"], corners[0]["north_m"])) % 360,
        pilot=dict(north_m=centre_north / away * reach, east_m=centre_east / away * reach, height_m=1.6),
        wind=dict(from_deg=270), photo_buildings_m=1600, photo_buildings_follow_m=4000,
        buildings=[], landmarks=[], paths=[], water=[], lawns=[], paved=[], trees=[], field={},
        attribution=[dict(label="AeroDT 버티포트 설계 (VertiSim)", url="")],
        vertiports=vertiports,
        route=dict(origin=ORIGIN_ID, destination=destination, corners=corners,
                   length_m=sum(hypot(b["north_m"] - a["north_m"], b["east_m"] - a["east_m"])
                                for a, b in zip([dict(north_m=0.0, east_m=0.0)] + corners, corners))),
    )


@lru_cache(maxsize=12)
def cached_site(files, destination=DESTINATION_ID):
    return seoul_site(files, destination)
