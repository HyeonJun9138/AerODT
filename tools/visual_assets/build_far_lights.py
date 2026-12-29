"""Pack the lights of the land round a region as they are seen from high above: towns, trunk roads, harbours and airfields.

The street lamps themselves (build_street_lights.py) cover the city alone. From an airliner's height one sees two hundred
kilometres farther: this map holds how much light a square of land sends up, in squares of 80 m round the region, of 360 m
over the provinces beside it and of 1200 m over the country, and once more in squares of 40 m for the land south of the city,
which lies nearest to a camera that looks north over it; all in the same measure as the viewer's worker paints the lamps in, so that one passes into the other. Lights are
estimated from roads and land use of OpenStreetMap; no measured picture of the night is used. Offline only (osmium 4.4).
"""
from __future__ import annotations

import argparse
import hashlib
import json
import math
import struct
import zlib
from array import array
from pathlib import Path

import numpy as np
from build_street_lights import RANKS, REGIONS, SOURCE, Frame, road_type
from PIL import Image, ImageDraw

DEST = Path(__file__).resolve().parents[2] / "models/visual_assets/environment/night_lights"
SIDE, CELL = 1536, 80          # the land round a region
# Name, squares across, metres of one, how far north of the region's middle its own lies, radii of the glow and of the tint.
LEVELS = (("front", 1536, 40, -48200, 18, 10), ("near", SIDE, CELL, 0, 9, 5), ("land", 1024, 360, 0, 4, 5), ("wide", 512, 1200, 0, 3, 5))
COARSE = 8                     # tint and glow are kept this much coarser
SPACING, POWER = np.array((47., 36., 32., 34.)), np.array((.62, .76, .92, 1.))
LAMP_M2 = 2 * math.pi * (.72 * 1.4 ** 2 + .40 * 6.6 ** 2)     # what one lamp of power 1 adds up to (night_road_raster.js)
STEP = 34.                     # metres between two places a road is read at
YARDS = {"industrial": .012, "port": .040, "commercial": .024, "retail": .032, "railway": .010}


def smooth(low, high, x):
    t = np.clip((x - low) / (high - low), 0, 1)
    return t * t * (3 - 2 * t)


def blur(grid, sigma):
    """Three boxes make a bell."""
    radius = max(1, round(sigma * .95))
    for _ in range(3):
        for axis in (0, 1):
            padded = np.pad(grid, [(radius + 1, radius) if a == axis else (0, 0) for a in (0, 1)])
            total = np.cumsum(padded, axis, dtype=np.float64)
            size = grid.shape[axis]
            high, low = np.take(total, range(2 * radius + 1, 2 * radius + 1 + size), axis), np.take(total, range(size), axis)
            grid = (high - low) / (2 * radius + 1)
    return grid


class Plane:
    """The tangent plane of a region's lamps, for many places at once."""
    def __init__(self, lon, lat):
        self.frame = Frame(lon, lat)

    def local(self, lon, lat):
        f, lon, lat = self.frame, np.radians(lon), np.radians(lat)
        sine, cosine = np.sin(lat), np.cos(lat)
        r = 6378137 / np.sqrt(1 - .0066943799901413165 * sine * sine)
        angle = lon - f.longitude
        x = r * cosine * np.sin(angle) - f.base[0]
        y = r * (.9933056200098587 * sine * f.cos - cosine * np.cos(angle) * f.sin) - f.base[1]
        return x, y


def splat(x, y, weight, side, cell):
    """Adds a weight to the four squares round each place, as they lie."""
    u, v = x / cell + side / 2 - .5, y / cell + side / 2 - .5
    i, j = np.floor(u).astype(np.int64), np.floor(v).astype(np.int64)
    out = np.zeros(side * side)
    for di in (0, 1):
        for dj in (0, 1):
            a, b = i + di, j + dj
            keep = (a >= 0) & (a < side) & (b >= 0) & (b < side)
            share = np.abs(1 - di - (u - i)) * np.abs(1 - dj - (v - j)) * weight
            out += np.bincount((b * side + a)[keep], share[keep], side * side)
    return out.reshape(side, side)


def polygons(shapes, plane, side, cell, north):
    """Closed ways, each with a value, painted over each other; the brightest counts."""
    board = Image.new("F", (side, side), 0)
    pen = ImageDraw.Draw(board)
    for value, lon, lat in sorted(shapes, key=lambda s: s[0]):
        x, y = plane.local(np.asarray(lon), np.asarray(lat))
        u, v = x / cell + side / 2 - .5, (y - north) / cell + side / 2 - .5
        if u.max() < 0 or v.max() < 0 or u.min() > side or v.min() > side:
            continue
        pen.polygon(list(zip(u.tolist(), v.tolist())), fill=float(value))
    return np.asarray(board, dtype=np.float64)


def read(pbf: Path):
    """Roads as one long string of places with where each begins, and the yards."""
    import osmium as osm
    lon, lat, start, rank, wide, yards, shores = array("d"), array("d"), array("q"), array("b"), array("b"), [], []
    things = (osm.FileProcessor(str(pbf)).with_locations()
              .with_filter(osm.filter.EntityFilter(osm.osm.WAY))
              .with_filter(osm.filter.KeyFilter("highway", "landuse", "aeroway", "natural")))
    for way in things:
        tags = way.tags
        try:
            if tags.get("highway") in RANKS:
                road = road_type(tags)
                if road is None or len(way.nodes) < 2:
                    continue
                start.append(len(lon))
                rank.append(road.rank)
                wide.append(2 if (road.bridge or road.lanes >= 4) and not road.one_way else 1)
                for node in way.nodes:
                    lon.append(node.lon)
                    lat.append(node.lat)
            elif tags.get("natural") == "coastline":
                shores.append([(n.lon, n.lat) for n in way.nodes])
            elif len(way.nodes) > 3 and way.nodes[0].ref == way.nodes[-1].ref:
                value = .16 if tags.get("aeroway") == "apron" else YARDS.get(tags.get("landuse"))
                if value:
                    yards.append((value, [n.lon for n in way.nodes], [n.lat for n in way.nodes]))
        except osm.InvalidLocationError:
            if len(start) > len(rank):
                start.pop()
    start.append(len(lon))
    return (np.frombuffer(lon), np.frombuffer(lat), np.frombuffer(start, np.int64), np.frombuffer(rank, np.int8),
            np.frombuffer(wide, np.int8), yards, shores)


def waters(pbf: Path):
    """Rivers and lakes with their islands, as rings: True for an outer one."""
    import osmium as osm
    found = []
    things = (osm.FileProcessor(str(pbf)).with_areas(osm.filter.TagFilter(("natural", "water"), ("waterway", "riverbank"), ("landuse", "reservoir")))
              .with_filter(osm.filter.EntityFilter(osm.osm.AREA)))
    for area in things:
        try:
            for outer in area.outer_rings():
                ring = [(n.lon, n.lat) for n in outer]
                holes = [[(n.lon, n.lat) for n in inner] for inner in area.inner_rings(outer)]
                xs, ys = [p[0] for p in ring], [p[1] for p in ring]
                if (max(xs) - min(xs)) * (max(ys) - min(ys)) > 4e-6:
                    found.append((ring, holes))
        except osm.InvalidLocationError:
            continue
    return found


def seas(shores, plane):
    """The sea inside the square, from the coast lines: it lies to their right."""
    from shapely import STRtree
    from shapely.geometry import LineString, Point, box
    from shapely.ops import linemerge, polygonize, unary_union
    half = SIDE * CELL / 2
    edge, lines, seen = box(-half, -half, half, half), [], []
    for shore in shores:
        x, y = plane.local(np.array([p[0] for p in shore]), np.array([p[1] for p in shore]))
        if x.max() < -half or x.min() > half or y.max() < -half or y.min() > half or len(shore) < 2:
            continue
        path = np.stack((x, y), 1)
        lines.append(LineString(path))
        a, b = path[:-1], path[1:]
        middle, way = (a + b) / 2, (b - a) / np.maximum(np.hypot(*(b - a).T), 1e-6)[:, None]
        seen.append(np.stack((middle[:, 0] + way[:, 1] * 3, middle[:, 1] - way[:, 0] * 3), 1))
    if not lines:
        return []
    parts = list(polygonize(unary_union([linemerge(lines), edge.boundary])))
    tree, votes = STRtree(parts), np.zeros(len(parts))
    for x, y in np.concatenate(seen)[::7]:
        for i in tree.query(Point(x, y), predicate="within"):
            votes[i] += 1
    return [parts[i] for i in np.flatnonzero(votes > 0)]


def water_mask(found, shores, plane):
    board = Image.new("L", (SIDE, SIDE), 0)
    pen = ImageDraw.Draw(board)

    def paint(xs, ys, value):
        u, v = np.asarray(xs) / CELL + SIDE / 2 - .5, np.asarray(ys) / CELL + SIDE / 2 - .5
        if u.max() >= 0 and v.max() >= 0 and u.min() <= SIDE and v.min() <= SIDE:
            pen.polygon(list(zip(u.tolist(), v.tolist())), fill=value)
    for sea in seas(shores, plane):
        paint(*sea.exterior.coords.xy, 1)
        for island in sea.interiors:
            paint(*island.coords.xy, 0)
    for ring, holes in found:
        paint(*plane.local(np.array([p[0] for p in ring]), np.array([p[1] for p in ring])), 1)
        for hole in holes:
            paint(*plane.local(np.array([p[0] for p in hole]), np.array([p[1] for p in hole])), 0)
    return np.asarray(board, dtype=np.float64)


def places(roads):
    """Every road read at even steps: where, how much light a lamp row sends up there, and how white it is."""
    lon, lat, start, rank, wide = roads[:5]
    first = np.arange(len(lon) - 1)
    keep = np.ones(len(lon) - 1, bool)
    keep[start[1:-1] - 1] = False
    first = first[keep]
    way = np.repeat(np.arange(len(rank)), np.diff(start) - 1)
    dx = (lon[first + 1] - lon[first]) * 111320 * np.cos(np.radians(lat[first]))
    dy = (lat[first + 1] - lat[first]) * 110940
    length = np.hypot(dx, dy)
    count = np.maximum(1, np.ceil(length / STEP)).astype(np.int64)
    part = np.repeat(np.arange(len(first)), count)
    along = (np.arange(count.sum()) - np.repeat(np.cumsum(count) - count, count) + .5) / count[part]
    x = lon[first[part]] + (lon[first[part] + 1] - lon[first[part]]) * along
    y = lat[first[part]] + (lat[first[part] + 1] - lat[first[part]]) * along
    metres, kind, both = (length / count)[part], rank[way[part]].astype(np.int64), wide[way[part]]
    # How built up a place is: kilometres of street in a square kilometre round it. Few lamps burn along a country road.
    west, south, step = lon.min(), lat.min(), .005
    columns, rows = int((lon.max() - west) / step) + 2, int((lat.max() - south) / step) + 2
    cell = ((y - south) / step).astype(np.int64) * columns + ((x - west) / step).astype(np.int64)
    street = np.bincount(cell[kind < 3], metres[kind < 3], columns * rows).reshape(rows, columns)
    density = blur(street, 1.1).ravel()[cell] / 1000 / (.5566 * .4445)
    town = smooth(4.5, 13., density)
    burns = np.choose(np.minimum(kind, 3), [.012 + .988 * town, .04 + .96 * town, .14 + .86 * town, .34 + .66 * town])
    energy = metres / SPACING[kind] * POWER[kind] * both * burns * LAMP_M2
    # Sodium still burns along the trunk roads and in every fourth quarter; the rest of the towns is white by now.
    quarter = (np.floor(x * 260).astype(np.int64) * 29 + np.floor(y * 320).astype(np.int64) * 11 + kind * 7) & 7
    white = np.where(quarter < 2, .12 + .14 * quarter, .50 + .066 * quarter) - .22 * (kind == 3) * (1 - .6 * town)
    return x, y, energy, np.clip(white, .05, .97)


def code(values, top=1.):
    return np.clip(np.rint(255 * np.sqrt(np.clip(values / top, 0, 1))), 0, 255).astype(np.uint8)


def coarser(grid, by):
    side = grid.shape[0] // by
    return grid[:side * by, :side * by].reshape(side, by, side, by).mean((1, 3))


def region_map(plane, lights, yards, found, shores):
    lon, lat, energy, white = lights
    x, y = plane.local(lon, lat)
    planes, chance = [], np.random.default_rng(7)
    for name, side, cell, north, glow, tint in LEVELS:
        half = side * cell / 2 + cell
        inside = (np.abs(x) < half) & (np.abs(y - north) < half)
        u, v, power = x[inside], y[inside] - north, energy[inside]
        whole = splat(u, v, power, side, cell) / cell ** 2
        cool = splat(u, v, power * white[inside], side, cell) / cell ** 2
        if cell <= CELL:
            # A yard is lit from masts here and there, not evenly.
            yard = polygons(yards, plane, side, cell, north) * (.25 + 2.25 * chance.random((side, side)) ** 2)
            whole, cool = whole + yard, cool + yard * .74
        # The tint of a dark square is that of the towns round it.
        soft, soft_cool = blur(whole, tint) + 1e-7, blur(cool, tint) + 5e-8
        planes += [code(whole), np.clip(np.rint(255 * coarser(soft_cool, COARSE) / coarser(soft, COARSE)), 0, 255).astype(np.uint8),
                   code(coarser(blur(whole, glow), COARSE))]
        if name == "near":
            # What the lamps of banks and bridges leave on the water beside them.
            planes.append(code(water_mask(found, shores, plane) * (.62 * blur(whole, 1.3) + .38 * blur(whole, 5))))
    return planes


def write(file, planes, lon, lat):
    """Light, tint and glow of each level, and after those of `near` the light on its water."""
    body = zlib.compress(b"".join(plane.tobytes() for plane in planes), 9)
    levels = b"".join(struct.pack("<IIi", side, cell, north) for _, side, cell, north, *_ in LEVELS)
    file.write_bytes(struct.pack("<4sIdd", b"FL01", COARSE, lon, lat) + levels + body)
    return dict(bytes=file.stat().st_size, sha256=hashlib.sha256(file.read_bytes()).hexdigest())


def build(pbf: Path, dest: Path = DEST, preview: Path | None = None):
    roads = read(pbf)
    lights, found = places(roads), waters(pbf)
    made = {}
    for name, (lon, lat, *_rest) in REGIONS.items():
        planes = region_map(Plane(lon, lat), lights, roads[5], found, roads[6])
        made[name] = write(dest / f"far_{name}.bin", planes, lon, lat)
        if preview:
            for k, plane in enumerate(planes):
                Image.fromarray(np.minimum(255, plane[::-1] * 2.2).astype(np.uint8)).save(preview / f"{name}_{k}.png")
    with pbf.open("rb") as stream:
        digest = hashlib.file_digest(stream, "sha256").hexdigest()
    meta = {
        "attribution": "© OpenStreetMap contributors, via Geofabrik",
        "copyright": "https://www.openstreetmap.org/copyright",
        "license": "https://opendatacommons.org/licenses/odbl/1-0/",
        "input": SOURCE + pbf.name, "input_sha256": digest,
        "description": "Light a square of land sends up, estimated from mapped roads, yards and aprons. All lighting is simulated.",
        "regions": made,
    }
    (dest / "far_sources.json").write_text(json.dumps(meta, indent=2, ensure_ascii=False) + "\n", encoding="utf8", newline="\n")
    return made


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("pbf", type=Path)
    cli.add_argument("--dest", type=Path, default=DEST)
    cli.add_argument("--preview", type=Path)
    print(build(**vars(cli.parse_args())))
