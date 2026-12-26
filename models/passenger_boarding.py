"""Deterministic boarding schedule on the selected stand, not crowd physics. Calculated in C++: src/passenger_boarding.cpp.

The files of the aircraft are read here, everything else is a name of the calculation.
"""
from functools import lru_cache
import json
from pathlib import Path

from foundation.native import load

_native = load('passenger_boarding')


@lru_cache(maxsize=32)
def cabin_profile(asset_id):
    if not asset_id or not all(c.isalnum() or c == "_" for c in asset_id):
        return {}
    path = Path(__file__).parent / "visual_assets/aircraft/civilian" / asset_id / "asset.json"
    if not path.is_file():
        return {}
    return json.loads(path.read_text(encoding="utf-8")).get("cockpit", {})


def door_spec(asset_id):
    profile = cabin_profile(asset_id)
    return profile.get("ground_door") or ({"walk_visible": False} if profile else {})


def parked_rings(layout, asset_id, longitude, latitude, heading_deg, margin=_native.AIRCRAFT_MARGIN_M):
    """A standing aircraft's footprint pieces in the deck's axes (asset.json ground_door.ground_footprint), grown."""
    return _native.parked_rings(layout, door_spec(asset_id), longitude, latitude, heading_deg or 0.0, margin)


WALK_MPS, SPACING_S, ENTER_S = _native.WALK_MPS, _native.SPACING_S, _native.ENTER_S
GATHER_S, GATHER_GAP_S = _native.GATHER_S, _native.GATHER_GAP_S
LIFT_LOAD, LIFT_CLOSE_S = _native.LIFT_LOAD, _native.LIFT_CLOSE_S
AIRCRAFT_MARGIN_M, STAND_CLEAR_M, CREW_CLEAR_M = _native.AIRCRAFT_MARGIN_M, _native.STAND_CLEAR_M, _native.CREW_CLEAR_M
CREW_MPS, CREW_ROLES = _native.CREW_MPS, _native.CREW_ROLES
STAIR_WAIT_BACK_M, STAIR_OPEN_S, STAIR_UNFOLD_S = _native.STAIR_WAIT_BACK_M, _native.STAIR_OPEN_S, _native.STAIR_UNFOLD_S

prepare, gathering, onboard = _native.prepare, _native.gathering, _native.onboard
deck_axes, deck_obstacles, rotate = _native.deck_axes, _native.deck_obstacles, _native.rotate
crosses, crosses_ring, blocked, aircraft_rings = _native.crosses, _native.crosses_ring, _native.blocked, _native.aircraft_rings
route, crew_walk, crew_way = _native.route, _native.crew_walk, _native.crew_way
crew_station, clear_of = _native.crew_station, _native.clear_of
_short_deck_walk, _whole_deck_walk = _native._short_deck_walk, _native._whole_deck_walk
_inside_ring, _point_along = _native._inside_ring, _native._point_along
