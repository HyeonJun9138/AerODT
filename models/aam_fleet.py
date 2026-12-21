"""Deterministic AAM assignments for a finite inventory of passenger cabins.

A visual is eligible only with its own authored cabin, true display dimension
and a flight model binding. Never substitute a bigger aircraft at a small deck.
"""
from collections import Counter, defaultdict
from functools import lru_cache
import json
import math
from pathlib import Path

from . import flight_plan, vehicle_flight_models


@lru_cache(maxsize=1)
def catalog():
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


def fits(layout, asset_id, stand=None, fato=None):
    """Use the layout's design D and the *selected* markings, not a port average."""
    if not asset_id:
        return True  # legacy schedule with no declared model
    dims = layout.get("dimensions") or {}
    size = catalog()[asset_id]["extent_m"]
    if size > float(dims.get("vehicle_d_m") or layout.get("vehicle_d_m") or math.inf):
        return False
    # Ratios follow vertiport_layout. Allow for rounded drawing coordinates.
    for group, selected, field, scale in (("gates", stand, "radius_m", .6),
                                          ("fatos", fato, "radius_m", .75),
                                          ("fatos", fato, "tlof_radius_m", .415)):
        if not selected or not layout.get(group):
            continue
        pad = next((g for g in layout[group] if g["id"] == selected), None)
        if not pad or float(pad.get(field, math.inf)) + .005 < scale * size:
            return False
    return True


def assign(rows, layouts, links):
    """One model for the entire rotation, before any search or capacity probe.

    Prefer types able to reach other decks. Cover the compatible models first,
    then weight the reference fleet more heavily than research variants.
    """
    connected = defaultdict(set)
    for origin, destination in links:
        connected[origin].add(destination)
    models = catalog()
    counts = Counter()
    result = {}
    for row in rows:
        origin, seats = row["vertiport"], row["seats"]
        options = [key for key, spec in models.items() if spec["seats"] == seats
                   and fits(layouts[origin], key, row["stand"])]
        if not options:
            continue  # A requested placement and an automatic estimate have different error policies.
        reachable = [key for key in options if any(fits(layouts[port], key)
                     for port in connected[origin] if port in layouts)]
        options = reachable or options
        weights = {"kp2a": 2, "joby_s4": 2, "amvlab_evtol": max(1, len(options) - 1)}
        chosen = min(options, key=lambda key: (counts[key] / weights.get(key, 1),
                                                -weights.get(key, 1), key))
        result[row["aircraft_id"]] = chosen
        counts[chosen] += 1
    return result


def breakdown(inventory, flights, *, reservations=True):
    """Allocated tails, including idle tails, versus flights and people served."""
    groups = {}
    for asset in inventory.values():
        if asset not in groups:
            groups[asset] = dict(catalog()[asset], aircraft=0, used_aircraft=0,
                                 flights=0, passengers=0)
            if reservations:
                groups[asset]["carrier_flights"] = 0
        groups[asset]["aircraft"] += 1
    used = set()
    for flight in flights:
        identifier = flight["aircraft_id"]
        group = groups[inventory[identifier]]
        group["flights"] += 1
        group["passengers"] += flight["passenger_count"] if "passenger_count" in flight else flight["passengers"]
        if reservations:
            group["carrier_flights"] += int(flight["ground_mode"] == "carrier")
        if identifier not in used:
            group["used_aircraft"] += 1
            used.add(identifier)
    return sorted(groups.values(), key=lambda row: (row["seats"], -row["flights"], row["name"]))
