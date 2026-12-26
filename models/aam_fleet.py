"""Deterministic AAM assignments for a finite inventory of passenger cabins.

Calculated in C++: include/aerodt/models/aam_fleet.hpp. Which airframes there are is read here, from the files of the
visual models.
"""
from functools import lru_cache
import json
import math
from pathlib import Path

from foundation.native import load

from . import flight_plan, vehicle_flight_models

_native = load("aam_fleet")


@lru_cache(maxsize=1)
def catalog():
    """A visual is eligible only with its own authored cabin, true display dimension and a flight model binding."""
    entries = {}
    root = Path(__file__).with_name("visual_assets") / "aircraft" / "civilian"
    for visual in flight_plan.VISUAL_MODELS:
        key = visual["id"]
        path = root / key / "asset.json"
        if not path.is_file():
            continue
        asset = json.loads(path.read_text(encoding="utf-8"))
        seats = (asset.get("cockpit") or {}).get("passenger_seats")
        span = ((asset.get("flight_visual") or {}).get("display_extent_m")
                or (asset.get("display") or {}).get("reference_extent_m"))
        if seats not in (2, 4, 6) or not span or not 0 < span < math.inf:
            continue
        model = vehicle_flight_models.for_aircraft(key)
        entries[key] = dict(asset_id=key, seats=seats, extent_m=span, flight_model=model.id,
                            name="AMVLab eVTOL" if key == "amvlab_evtol" else visual["name"])
    return entries


@lru_cache(maxsize=1)
def fleet_catalog():
    """The same airframes as the calculations hold them."""
    return _native.FleetCatalog(catalog().values())


def fits(layout, asset_id, stand=None, fato=None):
    """Whether the airframe may use the deck, and the stand and the pad that are named."""
    return _native.fits(fleet_catalog, layout, asset_id, stand, fato)


def assign(rows, layouts, links):
    """One model for the entire rotation of every tail, by its id. A tail that no model fits is left out."""
    return _native.assign(fleet_catalog(), rows, layouts, links)


def breakdown(inventory, flights, *, reservations=True):
    """Allocated tails, including idle tails, versus flights and people served."""
    return _native.breakdown(fleet_catalog(), inventory, flights, reservations)
