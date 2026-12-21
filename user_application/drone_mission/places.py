"""The places a drone flight may start from: the home field and well-known places in Seoul.

`data/simulation/drone/places.json` lists them in the order a chooser shows them; each names a site record of the
kind the home field has (project_support/tools/drone_places/build_places.py writes the others). A place is asked
for by its id; an id that is not listed is refused, so a request can never name a file.
"""

import json
from math import cos, hypot, isfinite, radians, sin, sqrt

from digital_twin.model_library import gwanghwamun, peace_gate, sebitseom
from foundation.geodesy import A, E2

from .scenarios import contains

INDEX = "places.json"
# What a chooser shows of a place, without the record's ground, buildings and missions.
SUMMARY = ("name", "name_en", "short", "short_en", "area", "area_en", "highlight", "highlight_en")


def building_shapes(site):
    """Bind a detailed obstacle to its register entry, independent of the register's sort order."""
    shapes = {"olympic_park": (peace_gate,), "gwanghwamun_square": (gwanghwamun,),
              "banpo_hangang": sebitseom.ISLANDS}
    linked = {}
    for shape in shapes.get(site.get("id"), ()):
        for roof in site.get("buildings", ()):
            if contains(roof["footprint"], shape.NORTH, shape.EAST):
                linked[id(roof)] = shape
                break
    return linked


class FlightSurroundings:
    """Optional local map data around a simulator field. No network lookups."""

    def __init__(self, site, *, elevation_msl=None, roof_agl=None):
        self.elevation_msl, self.roof_agl = elevation_msl, roof_agl
        self.radius = site["range_m"]
        self.gridded = bool(site.get("terrain"))
        origin = site["origin"]
        self.altitude = origin["orthometric_height_m"]
        self.lat, self.lon = origin["latitude"], origin["longitude"]
        # Same WGS84 local north/east metres as the field's 30 m survey.
        latitude = radians(self.lat)
        normal = 1 - E2 * sin(latitude) ** 2
        self.north_scale = normal ** 1.5 / (radians(A) * (1 - E2))
        self.east_scale = sqrt(normal) / (radians(A) * cos(latitude))

    def rise(self, north, east):
        if self.elevation_msl is None:
            return None
        outside = hypot(north, east) - self.radius
        if outside <= 0:
            return None
        height = self.elevation_msl(self.lon + east * self.east_scale, self.lat + north * self.north_scale)
        if height is None or not isfinite(height):
            return None
        rise = height - self.altitude
        # The original home field has a level pad without a survey grid.
        # Join that plane to the regional ground over one survey interval.
        if not self.gridded and outside < 30.:
            t = outside / 30.
            rise *= t * t * (3. - 2. * t)
        return rise

    def roof(self, north, east, reach):
        if self.roof_agl is None or hypot(north, east) <= self.radius:
            return 0.
        height = self.roof_agl(self.lat + north * self.north_scale, self.lon + east * self.east_scale, reach)
        return height if height is not None and isfinite(height) and height > 0. else 0.


def read_index(fields):
    """(default id, {id: listed entry}) in the listed order."""
    index = json.loads((fields / INDEX).read_text(encoding="utf-8"))
    entries = {entry["id"]: entry for entry in index["places"]}
    if index["default"] not in entries or len(entries) != len(index["places"]):
        raise ValueError("비행 장소 목록을 확인하세요.")
    return index["default"], entries


def place_file(fields, place=None):
    """The site record of a place (the home field when none is asked for). An unknown place is a ValueError."""
    default, entries = read_index(fields)
    entry = entries.get(default if place is None else place) if isinstance(place, (str, type(None))) else None
    if entry is None:
        raise ValueError("비행 장소를 다시 선택하세요.")
    return fields / entry["file"]


def place_overrides(fields, place=None):
    """Keys the list lays over a place's record for the drone flight room alone (`site` of its entry). The home
    field's record is also what the VDT site is made from, and that keeps the picture it has."""
    default, entries = read_index(fields)
    entry = entries.get(default if place is None else place) if isinstance(place, (str, type(None))) else None
    if entry is None:
        raise ValueError("비행 장소를 다시 선택하세요.")
    return dict(entry.get("site", {}))


def place_summaries(fields):
    """One line a place for a chooser: its id, names, district, what it is known for and where it is."""
    default, entries = read_index(fields)
    out = []
    for identifier, entry in entries.items():
        site = json.loads((fields / entry["file"]).read_text(encoding="utf-8"))
        if site["id"] != identifier:
            raise ValueError(f"비행 장소 기록의 이름이 목록과 다릅니다. {identifier}")
        # The list may say what the record does not (the home field's record is older than the list).
        told = {key: entry.get(key, site.get(key)) for key in SUMMARY}
        out.append({"id": identifier, **{key: value for key, value in told.items() if value},
                    "latitude": site["origin"]["latitude"], "longitude": site["origin"]["longitude"],
                    "range_m": site["range_m"], "ceiling_m": site.get("ceiling_m", 100),
                    "home": identifier == default})
    return out
