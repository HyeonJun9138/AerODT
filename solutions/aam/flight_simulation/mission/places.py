"""The places a drone flight may start from: the home field and well-known places in Seoul.

`data/simulation/drone/places.json` lists them in the order a chooser shows them; each names a site record of the
kind the home field has (tools/drone_places/build_places.py writes the others). A place is asked
for by its id; an id that is not listed is refused, so a request can never name a file.
"""

import json

from foundation.native import load
from models import gwanghwamun, peace_gate, sebitseom

_native = load('places')
# Optional local map data around a simulator field. No network lookups. Calculated in C++: src/flight_surroundings.cpp.
FlightSurroundings = _native.FlightSurroundings
SHAPES = {shape.NAME: shape for shape in (peace_gate, gwanghwamun, *sebitseom.ISLANDS)}

INDEX = "places.json"
# What a chooser shows of a place, without the record's ground, buildings and missions.
SUMMARY = ("name", "name_en", "short", "short_en", "area", "area_en", "highlight", "highlight_en")


def building_shapes(site):
    """Bind a detailed obstacle to its register entry, independent of the register's sort order."""
    return {id(site["buildings"][index]): SHAPES[name] for index, name in _native.landmarks(site)}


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
