"""Pack the lights of a town that do not stand along its mapped streets, for the night of the UAM globe.

Courts and drives between apartment slabs, paths of parks, car parks, station platforms, aprons, floodlit pitches and the
fronts of shops: places from OpenStreetMap, lights estimated. The same NL01 points as build_street_lights.py writes for the
streets themselves, so that the viewer's worker paints both into one picture. Only this offline step reads OSM (osmium 4.4).
"""
from __future__ import annotations

import argparse
import hashlib
import json
import math
from pathlib import Path

import jamsil_roads
from build_street_lights import REGIONS, SOURCE, Grid, Road, sample_lamps

DEST = Path(__file__).resolve().parents[2] / "models/visual_assets/environment/night_lights"
# Bits 0-1 of a point: how strong a lamp is; 3-5: from amber to white. Bit 7: light of a shop front, which has no mast.
FRONT = 128
WALKS = frozenset(("footway", "path", "cycleway", "pedestrian", "steps"))
SHOPS = frozenset(("restaurant", "cafe", "fast_food", "bar", "pub", "pharmacy", "bank", "cinema", "theatre", "marketplace",
                   "nightclub", "clinic", "fuel", "karaoke_box"))


def tint_of(x, y):
    """One of eight colours for a place, the same wherever it is asked from."""
    return (round(x / 190) * 29 + round(y / 190) * 11) & 7


def in_ring(ring, x, y):
    inside = False
    for (ax, ay), (bx, by) in zip(ring, ring[1:]):
        if (ay > y) != (by > y) and x < (bx - ax) * (y - ay) / (by - ay) + ax:
            inside = not inside
    return inside


def masts(ring, step, code, most=900):
    """Lamps on a level grid turned with the longest side of a yard, half a step inside its edges."""
    a, b = max(zip(ring, ring[1:]), key=lambda e: math.dist(*e))
    length = math.dist(a, b)
    if length < 1:
        return
    ux, uy = (b[0] - a[0]) / length, (b[1] - a[1]) / length
    along = [(x - a[0]) * ux + (y - a[1]) * uy for x, y in ring]
    across = [(y - a[1]) * ux - (x - a[0]) * uy for x, y in ring]
    rows = max(1, round((max(across) - min(across)) / step))
    columns = max(1, round((max(along) - min(along)) / step))
    if rows * columns > most:
        return
    for j in range(rows):
        v = min(across) + (max(across) - min(across)) * (j + .5) / rows
        for i in range(columns):
            u = min(along) + (max(along) - min(along)) * (i + .5) / columns
            x, y = a[0] + u * ux - v * uy, a[1] + u * uy + v * ux
            if in_ring(ring, x, y):
                yield round(x), round(y), code


def area_of(ring):
    return abs(sum(ax * by - bx * ay for (ax, ay), (bx, by) in zip(ring, ring[1:]))) / 2


def lights_of(tags, path):
    """The lamps of one mapped way, as east, north and code."""
    if tags.get("tunnel", "no") != "no" or tags.get("indoor") == "yes" or tags.get("location") == "underground" or tags.get("lit") == "no":
        return
    layer = tags.get("layer", "0")
    if layer.startswith("-"):
        return
    highway, closed = tags.get("highway"), len(path) > 3 and path[0] == path[-1]
    x, y = path[0]
    if closed:
        size = area_of(path)
        if tags.get("aeroway") == "apron" and size > 2500:
            yield from masts(path, 58, 3 | 6 << 3)
            return
        if tags.get("amenity") == "parking" and tags.get("parking") not in ("underground", "multi-storey") and 500 < size < 90000:
            yield from masts(path, 27, 1 | tint_of(x, y) << 3)
            return
        if tags.get("leisure") == "pitch" and 700 < size < 12000 and (tags.get("lit") == "yes" or (round(x) * 7 + round(y) * 13) % 6 == 0):
            yield from masts(path, 38, 3 | 7 << 3)
            return
        if tags.get("landuse") in ("industrial", "railway", "port") and 4000 < size < 1500000:
            yield from masts(path, 74, 1 | tint_of(x, y) << 3)
            return
    if highway == "service" or highway in WALKS and (tags.get("lit") == "yes" or highway == "pedestrian" or tags.get("park")):
        # Lower lamps than a street's, a little farther apart; a walk through a park is whiter than a drive.
        code = 0 | (tint_of(x, y) if highway == "service" else 4 + (tint_of(x, y) & 1)) << 3
        for east, north, _ in sample_lamps(path, Road(0, False, 1, True, False)):
            yield east, north, code
    elif tags.get("railway") == "platform":
        for east, north, _ in sample_lamps(path, Road(2, False, 1, True, False)):
            yield east, north, 1 | 6 << 3


def front_of(tags):
    """How much light a shop sends into its street, or None."""
    if tags.get("shop") not in (None, "no", "vacant") or tags.get("amenity") in SHOPS:
        return 1 if tags.get("amenity") in ("fuel", "cinema", "marketplace") or tags.get("shop") in ("mall", "department_store", "supermarket") else 0
    return None


def build(pbf: Path, dest: Path = DEST):
    import osmium as osm
    from shapely import STRtree
    from shapely.geometry import LineString, Point, Polygon

    grids = {name: Grid(*cfg) for name, cfg in REGIONS.items()}

    def grid_at(lon, lat):
        for name, grid in grids.items():
            if abs(lon - grid.lon) < .58 and abs(lat - grid.lat) < .3:
                return name, grid
        return None, None

    parks, fields, waiting = {name: [] for name in grids}, {name: [] for name in grids}, []
    things = (osm.FileProcessor(str(pbf)).with_locations()
              .with_filter(osm.filter.EntityFilter(osm.osm.NODE | osm.osm.WAY))
              .with_filter(osm.filter.KeyFilter("highway", "amenity", "leisure", "aeroway", "railway", "shop", "landuse")))
    for thing in things:
        tags = thing.tags
        if thing.is_node():
            power = front_of(tags)
            if power is None or not thing.location.valid():
                continue
            _, grid = grid_at(thing.lon, thing.lat)
            if grid:
                x, y = grid.frame.local(thing.lon, thing.lat)
                grid.add(round(x), round(y), power | (round(x) * 5 + round(y) * 3 & 7) << 3 | FRONT)
            continue
        if len(thing.nodes) < 2 or not thing.nodes[0].location.valid():
            continue
        name, grid = grid_at(thing.nodes[0].lon, thing.nodes[0].lat)
        if grid is None or any(not n.location.valid() for n in thing.nodes):
            continue
        path = [grid.frame.local(n.lon, n.lat) for n in thing.nodes]
        said = {k: tags[k] for k in ("highway", "amenity", "leisure", "aeroway", "railway", "landuse", "tunnel", "indoor", "location",
                                     "lit", "layer", "parking") if k in tags}
        if tags.get("aeroway") in ("runway", "taxiway"):
            fields[name].append(LineString(path).buffer(260 if tags["aeroway"] == "runway" else 45))
        if tags.get("leisure") in ("park", "garden") or tags.get("landuse") == "recreation_ground":
            if len(path) > 3 and path[0] == path[-1]:
                parks[name].append(Polygon(path))
            continue
        power = front_of(tags)
        if power is not None and path[0] == path[-1]:
            x, y = (sum(p[i] for p in path[1:]) / (len(path) - 1) for i in (0, 1))
            grid.add(round(x), round(y), power | (round(x) * 5 + round(y) * 3 & 7) << 3 | FRONT)
        if tags.get("highway") == "service" and thing.id in jamsil_roads.RELIT:
            continue
        waiting.append((name, said, path))
    trees = {name: STRtree(shapes) for name, shapes in parks.items()}
    clear = {name: STRtree(shapes) for name, shapes in fields.items()}
    for name, tags, path in waiting:
        if tags.get("highway") in WALKS:
            shapes, middle = parks[name], Point(path[len(path) // 2])
            if any(shapes[i].contains(middle) for i in trees[name].query(middle)):
                tags["park"] = "yes"
        for lamp in lights_of(tags, path):
            # The drives of an airfield have no lamps: they would be taken for those of the runway.
            if tags.get("highway") == "service" and len(clear[name].query(Point(lamp[:2]), predicate="within")):
                continue
            grids[name].add(*lamp)
    # The stadium drives are absent from the extract. Their poles are
    # already in places, so only add the light falling on the ground here.
    grid = grids["capital"]
    for centre in jamsil_roads.SERVICE_LAMPS:
        x, y = jamsil_roads.local(grid.frame, centre)
        grid.add(round(x), round(y), 4 << 3)
    for centre, rank in jamsil_roads.lamp_pools():
        x, y = jamsil_roads.local(grid.frame, centre)
        grid.add(round(x), round(y), rank | (4 << 3))
    dest.mkdir(parents=True, exist_ok=True)
    with pbf.open("rb") as stream:
        digest = hashlib.file_digest(stream, "sha256").hexdigest()
    meta = {
        "attribution": "© OpenStreetMap contributors, via Geofabrik",
        "copyright": "https://www.openstreetmap.org/copyright",
        "license": "https://opendatacommons.org/licenses/odbl/1-0/",
        "input": SOURCE + pbf.name, "input_sha256": digest,
        "description": "Lights of mapped courts, park paths, car parks, platforms, aprons, pitches and shop fronts, plus the modelled Jamsil approaches. All lighting is simulated.",
        "regions": {name: g.write(dest / (name + ".bin")) for name, g in grids.items()},
    }
    (dest / "sources.json").write_text(json.dumps(meta, indent=2, ensure_ascii=False) + "\n", encoding="utf8", newline="\n")
    return meta


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("pbf", type=Path)
    cli.add_argument("--dest", type=Path, default=DEST)
    print(build(**vars(cli.parse_args()))["regions"])
