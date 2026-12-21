"""Build the drone simulator's flying places from places.spec.json.

    python project_support/tools/drone_places/build_places.py               # write the records and the index
    python project_support/tools/drone_places/build_places.py --check       # say what each place comes to, write nothing
    python project_support/tools/drone_places/build_places.py --buildings   # fetch the building register again (network)
    python project_support/tools/drone_places/build_places.py --only ddp    # one place

Each place becomes data/simulation/drone/places/<id>.json, a site record of the kind the home field has
(gwangnaru_rotor.json), and data/simulation/drone/places.json lists them in the order the chooser shows them.

What a record takes from where:
- The pad's height and the ground round it: the bare-earth elevation package the map draws
  (data/workspace/terrain/fabdem_v1_2). The flight keeps one level ground at the pad's height; `terrain` is how far
  the real ground stands above or below that on a 30 m grid, so the flight can tell a hillside from open air.
- Buildings: the V-World building register (LT_C_BLDGINFO), each footprint with its surveyed height, else its floors
  at 3.3 m. They are fetched once with --buildings and kept in the record; a build without it keeps what is there.
- Everything else: the spec, in metres north and east of the pad on the WGS 84 ellipsoid.
"""

import argparse
import asyncio
from datetime import date
import json
from math import ceil, cos, hypot, pi, radians, sin, sqrt
from pathlib import Path
import sys

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT))

from data.terrain.local_dem import LocalDem  # noqa: E402

SPEC = Path(__file__).with_name("places.spec.json")
FIELDS = ROOT / "data/simulation/drone"
PLACES = FIELDS / "places"
INDEX = FIELDS / "places.json"
DEM = ROOT / "data/workspace/terrain/fabdem_v1_2/package"
TERRAIN_SPACING_M = 30
# Buildings lower than this are left out: a kiosk or a wall is not what a drone's flight is planned round.
BUILDING_LEAST_M = 4.0
# And further than the first of these from the pad, the ones lower than the second: that far off an aircraft is a
# dot to its pilot and is flown well above the roofs of houses. (Namsan lists 5,485 buildings within its 1.1 km,
# 1,405 of them by this rule; the record a browser is sent goes from 1.2 MB to a third of that.)
BUILDING_FAR_M, BUILDING_FAR_LEAST_M = 300.0, 15.0
# The register's outlines are taken to this many metres; a tower's corner is not worth a centimetre.
BUILDING_TOLERANCE_M = .6
WINDSOCK = {"ahead_of_nose_deg": -35, "distance_m": 22, "pole_m": 5.4}


WGS84_A, WGS84_E2 = 6378137.0, 6.69437999014e-3


def metres_per_degree(latitude):
    """North and east metres of one degree at a latitude on the WGS 84 ellipsoid, as the native flight measures its
    position from its home."""
    normal = 1 - WGS84_E2 * sin(radians(latitude)) ** 2
    return (pi / 180 * WGS84_A * (1 - WGS84_E2) / normal ** 1.5, pi / 180 * WGS84_A * cos(radians(latitude)) / sqrt(normal))


def offset(bearing_deg, distance_m):
    """North and east metres of a point a distance away on a bearing."""
    return distance_m * cos(radians(bearing_deg)), distance_m * sin(radians(bearing_deg))


class Ground:
    """Heights of the bare-earth package: above sea level (what the flight's home takes) and above the ellipsoid
    (what the map draws)."""

    def __init__(self):
        self.dem = LocalDem(DEM)

    def msl(self, latitude, longitude):
        value = self.dem.sample_msl(longitude, latitude)
        if value is None:
            raise ValueError(f"no elevation at {latitude}, {longitude}")
        return value

    def ellipsoid(self, latitude, longitude):
        height, weight = self.dem.sample(longitude, latitude)
        if not weight:
            raise ValueError(f"no elevation at {latitude}, {longitude}")
        return height

    def close(self):
        self.dem.close()


def simplify(points, tolerance):
    """Douglas-Peucker on a closed ring of (north, east); the ring keeps at least three corners."""
    if len(points) <= 4:
        return points

    def gap(point, a, b):
        dn, de = b[0] - a[0], b[1] - a[1]
        span = dn * dn + de * de
        if not span:
            return hypot(point[0] - a[0], point[1] - a[1])
        t = max(0., min(1., ((point[0] - a[0]) * dn + (point[1] - a[1]) * de) / span))
        return hypot(point[0] - a[0] - t * dn, point[1] - a[1] - t * de)

    def reduce(part):
        if len(part) < 3:
            return part
        far, at = -1., 0
        for index in range(1, len(part) - 1):
            distance = gap(part[index], part[0], part[-1])
            if distance > far:
                far, at = distance, index
        if far <= tolerance:
            return [part[0], part[-1]]
        return reduce(part[:at + 1])[:-1] + reduce(part[at:])

    # Cut the ring at its two farthest-apart corners so neither is lost.
    first = max(range(len(points)), key=lambda i: hypot(points[i][0] - points[0][0], points[i][1] - points[0][1]))
    kept = reduce(points[:first + 1])[:-1] + reduce(points[first:] + points[:1])[:-1]
    return kept if len(kept) >= 3 else points


def inside(ring, north, east):
    """Whether a point is inside a ring of (north, east) corners."""
    within = False
    n0, e0 = ring[-1]
    for n1, e1 in ring:
        if (e0 > east) != (e1 > east) and north < (n1 - n0) * (east - e0) / (e1 - e0) + n0:
            within = not within
        n0, e0 = n1, e1
    return within


def fetch_buildings(places):
    """{place id: [{label, height_m, footprint}]} from the V-World register, tallest first."""
    from communication.external.vworld import VWorldClient, cell_of
    from user_application.apps.web_dashboard.credentials import configure_vworld

    env = {}
    configure_vworld(environ=env)
    settings = json.loads((ROOT / "user_application/configs/web_dashboard/platform.json").read_text(encoding="utf-8"))
    client = VWorldClient(env["AERODT_VWORLD_API_KEY"], settings.get("vworld_domain") or "localhost")
    wanted = {}
    for place in places:
        latitude, longitude = place["pad"]
        north_m, east_m = metres_per_degree(latitude)
        reach = place["range_m"] + 60
        cells = set()
        steps = max(1, ceil(reach / 300))
        for i in range(-steps, steps + 1):
            for j in range(-steps, steps + 1):
                cells.add(cell_of(longitude + j * reach / steps / east_m, latitude + i * reach / steps / north_m))
        wanted[place["id"]] = cells

    async def fetch_all():
        gate = asyncio.Semaphore(3)

        async def one(cell):
            async with gate:
                return cell, await client.buildings(*cell)
        try:
            cells = sorted(set().union(*wanted.values()))
            return dict(await asyncio.gather(*(one(cell) for cell in cells)))
        finally:
            await client.aclose()

    fetched = asyncio.run(fetch_all())
    out = {}
    for place in places:
        latitude, longitude = place["pad"]
        north_m, east_m = metres_per_degree(latitude)
        reach = place["range_m"] + 25
        seen, kept, truncated = set(), [], 0
        for cell in sorted(wanted[place["id"]]):
            value = fetched[cell]
            truncated += bool(value.get("truncated"))
            for building in value["buildings"]:
                if building["height_m"] < BUILDING_LEAST_M:
                    continue
                key = building["id"] or json.dumps(building["rings"][0]["outer"][:2])
                if key in seen:
                    continue
                seen.add(key)
                for ring in building["rings"]:
                    local = [((lat - latitude) * north_m, (lon - longitude) * east_m) for lon, lat in ring["outer"][:-1]]
                    if len(local) < 3:
                        continue
                    nearest = min(hypot(n, e) for n, e in local)
                    if nearest > reach or (nearest > BUILDING_FAR_M and building["height_m"] < BUILDING_FAR_LEAST_M):
                        continue
                    height = building["height_m"]
                    # The register gives a tower with no surveyed height its floors at 3.3 m (Lotte World Tower: 406 m
                    # of its 555). A landmark the spec names takes the height the spec gives it.
                    for mark in place["landmarks"]:
                        point = ((mark["at"][0] - latitude) * north_m, (mark["at"][1] - longitude) * east_m)
                        if mark["top_m"] > height and inside(local, *point):
                            height = float(mark["top_m"])
                    local = simplify(local, BUILDING_TOLERANCE_M)
                    kept.append({"label": building["name"] or "건물", "height_m": height,
                                 "footprint": [[round(n, 1), round(e, 1)] for n, e in local]})
        kept.sort(key=lambda item: -item["height_m"])
        out[place["id"]] = {"buildings": kept, "truncated_cells": truncated, "fetched": date.today().isoformat()}
        print(f"{place['id']:20} {len(kept):5} buildings, tallest {kept[0]['height_m'] if kept else 0} m, "
              f"{sum(1 for b in kept if b['height_m'] >= 50)} at 50 m or more, truncated cells {truncated}")
    return out


def terrain_grid(ground, latitude, longitude, reach_m):
    """How far the ground stands above the pad's level, on a square grid centred on the pad: rows south to north,
    each west to east, in metres to one decimal."""
    north_m, east_m = metres_per_degree(latitude)
    half = ceil(reach_m / TERRAIN_SPACING_M)
    pad = ground.msl(latitude, longitude)
    rows = []
    for i in range(-half, half + 1):
        row = []
        for j in range(-half, half + 1):
            height = ground.msl(latitude + i * TERRAIN_SPACING_M / north_m, longitude + j * TERRAIN_SPACING_M / east_m)
            row.append(round(height - pad, 1))
        rows.append(row)
    return {"spacing_m": TERRAIN_SPACING_M, "half_cells": half, "rise_m": rows}


def build(place, defaults, ground, kept_buildings):
    latitude, longitude = place["pad"]
    north_m, east_m = metres_per_degree(latitude)
    to_local = lambda at: ((at[0] - latitude) * north_m, (at[1] - longitude) * east_m)
    to_degrees = lambda north, east: [round(latitude + north / north_m, 7), round(longitude + east / east_m, 7)]
    msl = ground.msl(latitude, longitude)
    heading = place["heading_deg"]
    behind = offset(heading + 180, place.get("pilot_behind_m", defaults["pilot_behind_m"]))
    landmarks, field_marks = [], []
    by_id = {}
    for mark in place["landmarks"]:
        north, east = to_local(mark["at"])
        rise = ground.msl(*mark["at"]) - msl
        by_id[mark["id"]] = (north, east, rise, mark)
        # A name floats just above what it names; a tower's from its top, where every side can see it.
        field_marks.append({"id": mark["id"], "label": mark["label"], "label_en": mark["label_en"],
                            "at": [mark["at"][0], mark["at"][1]], "height_m": mark["top_m"] + 4})
        landmarks.append({"id": mark["id"], "label": mark["label"], "label_en": mark["label_en"],
                          "north_m": round(north, 1), "east_m": round(east, 1), "height_m": round(rise + mark["top_m"], 1)})
    photo = place["photo"]
    subject_n, subject_e, subject_rise, subject = by_id[photo["subject"]]
    bearing, distance, altitude = photo["from"]
    view_n, view_e = offset(bearing, distance)
    gates = [dict(zip(("north_m", "east_m"), (round(v, 1) for v in offset(b, d))), altitude_m=a) for b, d, a in place["course"]]
    sock_n, sock_e = offset(heading + WINDSOCK["ahead_of_nose_deg"], WINDSOCK["distance_m"])
    # A landmark the register does not list (Parc1's tower, N Seoul Tower) is stood up as a plain column where the
    # spec says how wide it is, so a flight cannot pass through what the picture shows standing there.
    solid = [building for building in kept_buildings.get("buildings", []) if building.get("source") != "landmark"]
    for mark in place["landmarks"]:
        north, east = to_local(mark["at"])
        if ("solid_m" not in mark or hypot(north, east) > place["range_m"] + 25
                or any(inside(building["footprint"], north, east) for building in solid)):
            continue
        ring = [[round(north + mark["solid_m"] * cos(radians(turn)), 1), round(east + mark["solid_m"] * sin(radians(turn)), 1)]
                for turn in range(0, 360, 45)]
        solid.append({"label": mark["label"], "height_m": float(mark["top_m"]), "footprint": ring, "source": "landmark"})
    solid.sort(key=lambda building: -building["height_m"])
    record = {
        "id": place["id"], "ground": "terrain",
        "name": place["name"], "name_en": place["name_en"],
        # The name a small card has room for.
        "short": place["short"], "short_en": place["short_en"],
        "area": place["area"], "area_en": place["area_en"],
        "highlight": place["highlight"], "highlight_en": place["highlight_en"],
        "origin": {"latitude": latitude, "longitude": longitude,
                   "height_m": round(ground.ellipsoid(latitude, longitude), 2), "orthometric_height_m": round(msl, 2),
                   "datum": "WGS 84 ellipsoid; the map re-anchors the field on the terrain it draws"},
        "range_m": place["range_m"], "ceiling_m": place["ceiling_m"], "heading_deg": heading,
        "pad_radius_m": defaults["pad_radius_m"],
        "pilot": {"north_m": round(behind[0], 2), "east_m": round(behind[1], 2), "height_m": defaults["pilot_height_m"]},
        "wind": {"from_deg": place.get("wind_from_deg", defaults["wind_from_deg"])},
        "photo_buildings_m": place.get("photo_buildings_m", defaults["photo_buildings_m"]),
        # Past the photo buildings the city is kept as plain blocks this far out (drone_buildings.js).
        "far_buildings_m": place.get("far_buildings_m", defaults["far_buildings_m"]),
        # The ground photograph: the national aerial survey the photo buildings were made from (drone_sky.js).
        "ground_photo": place.get("ground_photo", defaults["ground_photo"]),
        "return_altitude_m": place.get("return_altitude_m", defaults["return_altitude_m"]),
        # A place flown far from its pad keeps the photo buildings round the aircraft too (drone_buildings.js).
        **({"photo_buildings_follow_m": place["photo_buildings_follow_m"]} if "photo_buildings_follow_m" in place else {}),
        "missions": {
            "photo": {
                "label": subject["label"], "label_en": subject["label_en"],
                "name": subject["label"] + " 사진 촬영", "name_en": subject["label_en"] + " photo",
                "description": "촬영 지점으로 이동, 짐벌 조절 후 " + subject["label"] + " 촬영",
                "description_en": "Fly to the camera point, set the gimbal and frame " + subject["label_en"] + ".",
                "waypoint": {"north_m": round(view_n, 1), "east_m": round(view_e, 1), "altitude_m": altitude},
                "subject": {"north_m": round(subject_n, 1), "east_m": round(subject_e, 1),
                            "height_m": round(subject_rise + photo["aim_m"], 1)},
            },
            "course": gates,
            "course_name": place["name"] + " 경유점 순회", "course_name_en": place["name_en"] + " circuit",
            "free_description": place["free"][0], "free_description_en": place["free"][1],
        },
        "field": {
            "pads": [{"at": [latitude, longitude], "radius_m": defaults["pad_radius_m"]}],
            "windsock": {"at": to_degrees(sock_n, sock_e), "pole_m": WINDSOCK["pole_m"]},
            "landmarks": field_marks,
        },
        "attribution": place.get("attribution", defaults["attribution"]),
        "notes": {
            "pad": "Placed on open level ground in the photograph the map draws; heights from the bare-earth elevation "
                   "package (FABDEM v1-2), the geoid between them EGM96.",
            "terrain": "rise_m is the ground's height above the pad's level on a grid of spacing_m centred on the pad, "
                       "rows south to north, each west to east. The flight keeps a level ground at the pad's height and "
                       "treats ground standing above it as something to hit.",
            "buildings": "V-World building register (LT_C_BLDGINFO): footprints in metres north and east of the pad, "
                         "surveyed height or floors at 3.3 m, fetched " + kept_buildings.get("fetched", "never") + ". "
                         "A landmark it does not list is a plain column (source: landmark).",
        },
        "terrain": terrain_grid(ground, latitude, longitude, place["range_m"] + 60),
        "buildings": solid,
        "landmarks": landmarks,
        "paths": [], "water": [], "lawns": [], "paved": [], "trees": [],
    }
    return record


def dumps(value, indent=0):
    """JSON a person can read: a list of numbers, or anything short, on one line."""
    flat = json.dumps(value, ensure_ascii=False, separators=(", ", ": "))
    scalars = isinstance(value, list) and all(not isinstance(item, (dict, list)) for item in value)
    if not isinstance(value, (dict, list)) or scalars or len(flat) + indent <= 118:
        return flat
    pad, inner = " " * indent, " " * (indent + 2)
    if isinstance(value, dict):
        body = [f'{inner}{json.dumps(key, ensure_ascii=False)}: {dumps(item, indent + 2)}' for key, item in value.items()]
        return "{\n" + ",\n".join(body) + "\n" + pad + "}"
    return "[\n" + ",\n".join(inner + dumps(item, indent + 2) for item in value) + "\n" + pad + "]"


def write(path, value, check):
    text = dumps(value) + "\n"
    if path.exists() and path.read_text(encoding="utf-8") == text:
        return "unchanged"
    if not check:
        path.parent.mkdir(parents=True, exist_ok=True)
        with open(path, "w", encoding="utf-8", newline="\n") as stream:
            stream.write(text)
    return "would write" if check else "written"


def main():
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--check", action="store_true", help="write nothing")
    parser.add_argument("--buildings", action="store_true", help="fetch the building register again (network)")
    parser.add_argument("--only", nargs="*", default=[], help="place ids")
    args = parser.parse_args()
    spec = json.loads(SPEC.read_text(encoding="utf-8"))
    places = [place for place in spec["places"] if not args.only or place["id"] in args.only]
    fetched = fetch_buildings(places) if args.buildings else {}
    ground = Ground()
    try:
        for place in places:
            path = PLACES / (place["id"] + ".json")
            kept = fetched.get(place["id"])
            if kept is None and path.exists():
                old = json.loads(path.read_text(encoding="utf-8"))
                stamp = old.get("notes", {}).get("buildings", "")
                kept = {"buildings": old.get("buildings", []),
                        "fetched": stamp.rsplit("fetched ", 1)[-1].split(".")[0] if "fetched " in stamp else "never"}
            record = build(place, spec["defaults"], ground, kept or {})
            grid = record["terrain"]["rise_m"]
            highest = max(max(row) for row in grid)
            print(f"{place['id']:20} pad {record['origin']['orthometric_height_m']:7.2f} m, ground to {highest:+6.1f} m, "
                  f"{len(record['buildings']):5} buildings, {write(path, record, args.check)}")
    finally:
        ground.close()
    if not args.only:
        home = spec["home"]
        index = {"schema_version": 1, "default": home["id"],
                 "places": [home, *({"id": place["id"], "file": "places/" + place["id"] + ".json"} for place in spec["places"])]}
        print("index", write(INDEX, index, args.check))


if __name__ == "__main__":
    main()
