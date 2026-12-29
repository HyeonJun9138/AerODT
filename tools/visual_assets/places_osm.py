"""What OpenStreetMap holds round the vertiports and along the ways between them, for build_places.py: one pass over
the local extract.

Everything drawable on or standing on the ground (roads, paths, rails, pitches, parking, runways, power lines,
tanks, piers, fields, graves) within reach is kept with its tags; buildings only as outlines, so that nothing is put
inside one. The result is a pickle beside the caller's scratch files and is never committed.
"""
import math
import pickle
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
WAY_KEYS = ("highway", "railway", "waterway", "barrier", "man_made", "leisure", "power", "aeroway", "amenity", "route", "golf", "natural")
AREA_KEYS = ("landuse", "leisure", "natural", "amenity", "highway", "area:highway", "place", "man_made", "water",
             "waterway", "aeroway", "parking", "railway", "power", "bridge", "building", "surface", "tourism", "military", "golf", "wetland",
             "crop", "industrial")
NODE_KEYS = ("highway", "railway", "amenity", "man_made", "power", "aeroway", "leisure", "tourism", "crossing")


CELL = 100  # cells of a hundredth of a degree, about a kilometre


def cells_of(sites, ways, reach_m, half_m):
    """The cells of the grid within reach of a site or of a way (longitude, latitude of both ends)."""
    found = set()

    def disc(lon, lat, radius):
        dy, dx = radius / 110940, radius / (111320 * math.cos(math.radians(lat)))
        for i in range(int((lon - dx) * CELL), int((lon + dx) * CELL) + 1):
            for j in range(int((lat - dy) * CELL), int((lat + dy) * CELL) + 1):
                found.add((i, j))
    for lon, lat in sites.values():
        disc(lon, lat, reach_m)
    for west, south, east, north in ways:
        steps = max(1, math.ceil(math.hypot((east - west) * 88000, (north - south) * 110940) / 700))
        for k in range(steps + 1):
            disc(west + (east - west) * k / steps, south + (north - south) * k / steps, half_m)
    return found


def extract(pbf, cells):
    sys.path.insert(0, str(ROOT / "data/workspace/environment/road_extract"))
    sys.path.insert(0, "C:/AerODT/data/workspace/environment/road_extract")
    import osmium

    def near(lon, lat):
        return (int(lon * CELL), int(lat * CELL)) in cells

    lines, areas, points = [], [], []
    keys = sorted(set(WAY_KEYS) | set(AREA_KEYS) | set(NODE_KEYS))
    # Untagged nodes are nine tenths of the file: they are passed over before Python sees them.
    for obj in (osmium.FileProcessor(str(pbf)).with_locations().with_areas()
                .with_filter(osmium.filter.EmptyTagFilter()).with_filter(osmium.filter.KeyFilter(*keys))):
        tags = obj.tags
        if isinstance(obj, osmium.osm.Node):
            if len(tags) and obj.location.valid() and any(k in tags for k in NODE_KEYS) and near(obj.location.lon, obj.location.lat):
                points.append((obj.id, (obj.location.lon, obj.location.lat), dict(tags)))
        elif isinstance(obj, osmium.osm.Way):
            if not any(k in tags for k in WAY_KEYS):
                continue
            nodes = [(n.ref, n.location.lon, n.location.lat) for n in obj.nodes if n.location.valid()]
            if len(nodes) >= 2 and any(near(x, y) for _, x, y in nodes[::3] + nodes[-1:]):
                lines.append((obj.id, [n[0] for n in nodes], [(n[1], n[2]) for n in nodes], dict(tags)))
        elif isinstance(obj, osmium.osm.Area):
            if not any(k in tags for k in AREA_KEYS):
                continue
            polygons = []
            for outer in obj.outer_rings():
                ring = [(n.lon, n.lat) for n in outer]
                polygons.append((ring, [[(n.lon, n.lat) for n in inner] for inner in obj.inner_rings(outer)]))
            if any(near(x, y) for ring, _ in polygons for x, y in ring[::3]):
                areas.append((obj.orig_id() * 2 + (0 if obj.from_way() else 1), polygons, dict(tags)))
    return {"lines": lines, "areas": areas, "points": points}


def load(pbf, sites, ways, cache, reach_m=3300, half_m=2300):
    cache = Path(cache)
    if cache.is_file():
        return pickle.loads(cache.read_bytes())
    found = extract(pbf, cells_of(sites, ways, reach_m, half_m))
    cache.parent.mkdir(parents=True, exist_ok=True)
    cache.write_bytes(pickle.dumps(found, protocol=5))
    return found
