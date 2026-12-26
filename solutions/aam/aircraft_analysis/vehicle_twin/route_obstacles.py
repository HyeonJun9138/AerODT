"""The buildings under the VehicleTwin test route, and the heights a flight keeps above them.

Calculated in C++: include/aerodt/solutions/aam/aircraft_analysis/route_obstacles.hpp says what a flight keeps and why.
Here only the building files are read (tools/fetch_vehicle_twin_buildings.py writes them).
"""

from functools import lru_cache
import json
from pathlib import Path

from foundation.native import load

_native = load("route_obstacles")
CORRIDOR_M, CLEARANCE_M = _native.CORRIDOR_M, _native.CLEARANCE_M
WING_SIDE_M, HOVER_SIDE_M = _native.WING_SIDE_M, _native.HOVER_SIDE_M
CLIMB_SLOPE, CONVERSION_CLIMB_MPS = _native.CLIMB_SLOPE, _native.CONVERSION_CLIMB_MPS
STEP_M, DECK_MARGIN_M, GRID_M = _native.STEP_M, _native.DECK_MARGIN_M, _native.GRID_M
climb_slope = _native.climb_slope
segment_distance = _native.segment_distance
route_polyline = _native.route_polyline
Building = _native.Building
ObstacleField = _native.ObstacleField
RouteHeights = _native.RouteHeights
hover_floor = _native.hover_floor

ROOT = Path(__file__).resolve().parents[4]
BUILDINGS_FILE = ROOT / "data/simulation/vehicle_twin/seoul_route_buildings.json"
BUILDING_FILES = {"VP004": BUILDINGS_FILE, "VP009": BUILDINGS_FILE.with_name("seongsu_route_buildings.json"),
                  "VP017": BUILDINGS_FILE.with_name("suseo_route_buildings.json")}


def deck_discs(site):
    """(north, east, radius) of the decks the route uses, as the display draws them (site_vertiports.js deckDisc)."""
    discs = []
    for item in site.get("vertiports", []):
        platform = ((item.get("record") or {}).get("layout") or {}).get("platform")
        if item.get("role") in ("origin", "destination") and platform:
            discs.append(_native.deck_disc(item["north_m"], item["east_m"], platform))
    return discs


@lru_cache(maxsize=3)
def _read(path):
    """The buildings a file keeps, or None when there is no such file or nothing in it."""
    try:
        document = json.loads(Path(path).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    return _native.RouteBuildings(document) if document else None


def route_field(site, path=None):
    """The buildings of the shipped file for this site, or an empty field (with `source.missing`) when there is none."""
    if path is None:
        path = BUILDING_FILES.get(site["route"]["destination"])
    decks = deck_discs(site)
    kept = _read(str(path)) if path else None
    if not kept:
        return ObstacleField([], decks, dict(missing=True))
    from .seoul_site import metres_per_degree
    origin = site["origin"]
    return _native.route_field(kept, origin["latitude"], origin["longitude"], metres_per_degree(origin["latitude"]),
                               route_polyline(site), decks)
