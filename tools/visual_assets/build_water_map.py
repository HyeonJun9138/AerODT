"""Build the map of open water the browser draws moving water on (water_field.js).

One file for each region with 3D city: every shoreline as closed rings, and a coarse grid that tells
where the water runs, how fast, and how high it stands in the terrain the browser draws. Shorelines,
centre lines, weirs and bridges are OpenStreetMap; the height is sampled from the same terrain tiles
the map is drawn with, so a pixel of the water can be told from a deck or a bank above it. Display only.

    python tools/visual_assets/build_water_map.py <extract.osm.pbf> <terrain package>

The browser never sees this program: it reads `water_capital.bin` and `water_ulsan.bin`.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import math
import struct
import sys
import zlib
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parents[2]
STREET = ROOT / "models/visual_assets/environment/street_lights"
DEST = ROOT / "models/visual_assets/environment/water"
# The box a map covers (west, south, east, north) and the point its plane touches the earth at.
REGIONS = {
    "capital": ((126.31, 37.30, 127.39, 37.80), (126.85, 37.55)),
    "ulsan": ((128.91, 35.29, 129.61, 35.78), (129.26, 35.55)),
}
MARGIN = .02            # degrees read round the box, so that no shore is made of the cut
UNIT = .5               # metres in one step of a ring's coordinates
CELL = 128.             # metres in one cell of the grid
FINE = 25.              # metres in one cell the flow is worked out on
LEVEL_BASE, LEVEL_STEP = 10., .5    # height of level code 0 and of one step, metres above the ellipsoid
SIMPLIFY = 1.5          # metres a shoreline may move
SMALLEST_LAKE, SMALLEST_STREAM = 2400., 1200.  # square metres
STREAMS = {"river", "stream", "canal", "tidal_channel"}
RUNNING = {"river", "stream", "canal", "stream_pool", "tidal_channel", "lock", "oxbow", "rapids"}
GATED = {"canal", "lock"}       # stands between its gates
NOT_OPEN = {"wastewater", "fountain", "wastewater_plant", "swimming_pool", "reflecting_pool", "salt_pool"}
# Lanes of one line of a road that names none, and tracks. A bridge for walkers is too narrow to be seen from the air.
LANES = {"motorway": 2, "trunk": 2, "primary": 2, "secondary": 2, "tertiary": 2, "motorway_link": 1, "trunk_link": 1,
         "primary_link": 1, "secondary_link": 1, "tertiary_link": 1, "residential": 2, "unclassified": 2}
RAILS = {"rail", "subway", "light_rail"}
SHIPPING = 560.         # metres of open water in one stretch that a road crosses high up only
# Where the city model stands bridges of its own over the water: longitude, latitude and reach in metres of each of
# its bridge sets. Anywhere else a bridge is in the photograph alone, and the water has to leave it out.
MODELLED_BRIDGES = (
    (126.695, 37.424, 6400), (126.696, 37.626, 4500), (126.788, 37.436, 2700), (126.795, 37.562, 8400),
    (126.834, 37.565, 5900), (126.855, 37.527, 3700), (126.863, 37.498, 3600), (126.886, 37.466, 3900),
    (126.902, 37.561, 4800), (126.912, 37.613, 4700), (126.915, 37.519, 5000), (126.927, 37.477, 3100),
    (126.932, 37.578, 3400), (126.943, 37.501, 4200), (126.946, 37.362, 2800), (126.954, 37.388, 2800),
    (126.974, 37.362, 5100), (126.981, 37.526, 3900), (126.995, 37.564, 2700), (126.999, 37.570, 1800),
    (127.000, 37.436, 2900), (127.016, 37.284, 8700), (127.023, 37.641, 3400), (127.030, 37.489, 5900),
    (127.032, 37.601, 3800), (127.035, 37.661, 3900), (127.043, 37.549, 3600), (127.044, 37.816, 6900),
    (127.049, 37.742, 2800), (127.052, 37.582, 3500), (127.061, 37.161, 3800), (127.069, 37.502, 6700),
    (127.069, 37.652, 4400), (127.090, 37.545, 3200), (127.092, 37.597, 3300), (127.097, 37.187, 5400),
    (127.107, 37.506, 5600), (127.121, 37.272, 5400), (127.121, 37.410, 7600), (127.145, 37.562, 3800),
    (127.148, 37.600, 2800), (127.211, 37.694, 11100), (127.213, 37.537, 3000), (127.220, 37.391, 1700),
    (127.224, 37.876, 12500), (127.318, 37.368, 4500), (127.442, 37.284, 1700),
)


def plane(lon, lat, origin):
    """East and north on the plane that touches the WGS84 ellipsoid at `origin` (siteFrame in skyline_mesh.js)."""
    e2 = .0066943799901413165
    p, ref = np.radians(lat), math.radians(origin[1])
    a = np.radians(np.asarray(lon) - origin[0])
    c, s = np.cos(p), np.sin(p)
    ns = 6378137 / np.sqrt(1 - e2 * s * s)
    n0 = 6378137 / math.sqrt(1 - e2 * math.sin(ref) ** 2)
    east = ns * c * np.sin(a)
    north = (ns * (1 - e2) * s - n0 * (1 - e2) * math.sin(ref)) * math.cos(ref)
    return east, north - (ns * c * np.cos(a) - n0 * math.cos(ref)) * math.sin(ref)


def degrees(east, north, origin):
    """The inverse of plane(), good to a centimetre over a region."""
    lon = origin[0] + np.degrees(np.asarray(east) / (6378137 * math.cos(math.radians(origin[1]))))
    lat = origin[1] + np.degrees(np.asarray(north) / 6357000)
    for _ in range(6):
        x, y = plane(lon, lat, origin)
        lon = lon + np.degrees((east - x) / (6378137 * np.cos(np.radians(lat))))
        lat = lat + np.degrees((north - y) / 6357000)
    return lon, lat


def read_extract(pbf):
    """Water areas, streams, coast and weirs of the regions, in degrees."""
    import osmium as osm
    from shapely import from_wkb
    factory, found = osm.geom.WKBFactory(), {name: {"areas": [], "ways": []} for name in REGIONS}

    def region(bounds):
        for name, ((west, south, east, north), _) in REGIONS.items():
            if bounds[0] < east + MARGIN and bounds[2] > west - MARGIN and bounds[1] < north + MARGIN and bounds[3] > south - MARGIN:
                return name
        return None
    keys = ("natural", "waterway", "landuse")
    reader = (osm.FileProcessor(str(pbf)).with_locations().with_areas(osm.filter.KeyFilter(*keys))
              .with_filter(osm.filter.EntityFilter(osm.osm.WAY | osm.osm.AREA)).with_filter(osm.filter.KeyFilter(*keys, "bridge")))
    for item in reader:
        tags = item.tags
        water = tags.get("natural") == "water" or tags.get("waterway") in ("riverbank", "dock") or tags.get("landuse") == "reservoir"
        line = tags.get("waterway") in STREAMS | {"weir", "dam"} or tags.get("natural") == "coastline" or deck_half(tags)
        if item.is_area() and not water or not item.is_area() and not line:
            continue
        try:
            shape = from_wkb(factory.create_multipolygon(item) if item.is_area() else factory.create_linestring(item))
        except Exception:   # an area whose ring does not close in the extract
            continue
        name = region(shape.bounds)
        if name:
            found[name]["areas" if item.is_area() else "ways"].append((item.orig_id() if item.is_area() else item.id, dict(tags), shape))
    return found


def deck_half(tags):
    """Half of what the deck of a bridge covers, in metres; 0 for what is no bridge for cars or trains."""
    if tags.get("bridge", "no") == "no":
        return 0.
    if tags.get("railway") in RAILS:
        return 3.5
    if tags.get("highway") not in LANES:
        return 0.
    try:
        lanes = int(tags.get("lanes", ""))
    except ValueError:
        lanes = LANES[tags.get("highway")]
    return min(lanes, 10) * 1.7 + 2.5


def decks_over(bridges, pieces, origin):
    """The parts of `bridges` (half width, line) that cross the water where the city model has none of its own.
    Where ships pass under a road in Ulsan it hangs far above the water (build_places.py makes it) and leaves nothing out."""
    from shapely import STRtree, box as rectangle
    lon, lat, reach = np.array(MODELLED_BRIDGES).T
    x, y = plane(lon, lat, origin)
    tree, found = STRtree(pieces), []
    for half, line in bridges:
        middle = line.centroid
        if (np.hypot(x - middle.x, y - middle.y) < reach).any():
            continue
        for k in tree.query(line, predicate="intersects"):
            a, b, c, d = line.bounds
            near = pieces[k].intersection(rectangle(a - 60, b - 60, c + 60, d + 60)).buffer(16)
            part = line.intersection(near).simplify(1.)
            found += [(half, p) for p in getattr(part, "geoms", [part]) if p.geom_type == "LineString" and p.length > 40
                      and not (origin[1] < 36 and half > 3.5 and p.length > SHIPPING)]
    return found


def to_plane(shape, origin):
    from shapely import transform
    return transform(shape, lambda xy: np.column_stack(plane(xy[:, 0], xy[:, 1], origin)))


def sea_of(coast, box):
    """The sea inside a box: the pieces the coast cuts it into that lie on the right of the coast."""
    from shapely import LineString, Point, STRtree, box as rectangle, union_all
    from shapely.ops import linemerge, polygonize
    frame = rectangle(*box)
    lines = [way.intersection(frame) for way in coast]
    lines = [line for line in lines if not line.is_empty]
    if not lines:
        return []
    noded = union_all(lines + [frame.exterior])
    steps = [(a, b) for way in coast for a, b in zip(way.coords, way.coords[1:]) if a != b]
    tree = STRtree([LineString(step) for step in steps])
    sea = []
    for piece in polygonize(noded):
        votes = 0
        ring = np.asarray(piece.exterior.coords)
        for a, b in zip(ring[:-1:max(1, len(ring) // 400)], ring[1::max(1, len(ring) // 400)]):
            middle = (a + b) / 2
            index = tree.nearest(Point(middle))
            p, q = map(np.asarray, steps[index])
            if LineString([p, q]).distance(Point(middle)) > .05:
                continue    # this side of the piece is the box
            inward = np.array([-(b - a)[1], (b - a)[0]]) * (1 if piece.exterior.is_ccw else -1)
            along = q - p
            votes += 1 if along[0] * inward[1] - along[1] * inward[0] < 0 else -1
        if votes > 0:
            sea.append(piece)
    return sea


def rasterise(polygons, west, south, columns, rows, step):
    """Cells whose centre lies in water, by even and odd crossings of each row."""
    edges = np.zeros((rows, columns + 1), dtype=np.uint8)
    y = south + (np.arange(rows) + .5) * step
    for polygon in polygons:
        for ring in [polygon.exterior, *polygon.interiors]:
            xy = np.asarray(ring.coords)
            for (x0, y0), (x1, y1) in zip(xy, xy[1:]):
                if y0 == y1:
                    continue
                first, last = np.searchsorted(y, sorted((y0, y1)))
                if first == last:
                    continue
                cross = x0 + (y[first:last] - y0) * (x1 - x0) / (y1 - y0)
                cell = np.clip(np.ceil((cross - west) / step - .5), 0, columns).astype(int)
                np.bitwise_xor.at(edges, (np.arange(first, last), cell), 1)
    return np.bitwise_xor.accumulate(edges, axis=1)[:, :columns].astype(bool)


def currents(wet, lines, west, south, step):
    """Which way the water runs in each wet cell. Centre lines are drawn downstream and tell it along
    themselves only. The rest settles like a potential that no bank lets through and that falls along
    every line as evenly as all of them together allow, so the water keeps to its banks, parts at an
    island and meets again behind it, a narrow place runs faster, and no arm runs back up the other."""
    from scipy.sparse import coo_matrix
    from scipy.sparse.linalg import splu
    from scipy import ndimage
    rows, columns = wet.shape
    heading, firm = np.zeros((2, rows, columns)), np.zeros(wet.shape)
    for tags, line in lines:
        xy = np.asarray(line.coords)[:, :2]
        length = np.hypot(*np.diff(xy, axis=0).T)
        # A brook that crosses a broad river to its middle does not turn the river.
        weight = 60. if tags.get("waterway") in ("river", "canal") else 5.
        for a, b, run in zip(xy, xy[1:], length):
            if run < .01:
                continue
            n = max(1, int(run / (step * .4)))
            t = (np.arange(n) + .5) / n
            c = np.floor((a[0] + t * (b[0] - a[0]) - west) / step).astype(int)
            r = np.floor((a[1] + t * (b[1] - a[1]) - south) / step).astype(int)
            ok = (c >= 0) & (c < columns) & (r >= 0) & (r < rows)
            for axis in (0, 1):
                np.add.at(heading[axis], (r[ok], c[ok]), (b - a)[axis] / run * weight)
            np.maximum.at(firm, (r[ok], c[ok]), weight)
    away, (near_row, near_column) = ndimage.distance_transform_edt(firm == 0, return_indices=True)
    line = heading[:, near_row, near_column]
    line /= np.maximum(1.e-6, np.hypot(*line))
    hold = np.where(away < 1.6, firm[near_row, near_column], 0)
    label, _ = ndimage.label(wet)
    fed = np.isin(label, np.unique(label[(firm > 0) & wet])) & wet      # water a centre line runs through
    index = np.full(wet.shape, -1)
    index[fed] = np.arange(fed.sum())
    total = int(fed.sum())
    row, col, value = [np.arange(total)], [np.arange(total)], []
    diagonal, right = np.full(total, 1.e-7), np.zeros(total)
    sides = {0: (0, 1), 1: (1, 0)}          # the neighbour to the east, the neighbour to the north
    for axis, (dr, dc) in sides.items():
        here, there = (slice(None, rows - dr), slice(None, columns - dc)), (slice(dr, None), slice(dc, None))
        both = fed[here] & fed[there]
        a, b = index[here][both], index[there][both]
        ka, kb = hold[here][both], hold[there][both]
        k = (ka + kb) / 2
        wish = (ka * line[axis][here][both] + kb * line[axis][there][both]) / 2 * step      # k times the fall
        for at, sign in ((a, 1.), (b, -1.)):
            np.add.at(diagonal, at, 1 + k)
            np.add.at(right, at, sign * wish)
        row += [a, b]
        col += [b, a]
        value += [-(1 + k)] * 2
    matrix = coo_matrix((np.concatenate([diagonal, *value]), (np.concatenate(row), np.concatenate(col))), shape=(total, total)).tocsc()
    settled = np.zeros(wet.shape)
    settled[fed] = splu(matrix).solve(right)
    flow = np.zeros((2, rows, columns))
    for axis, (dr, dc) in sides.items():
        here, there = (slice(None, rows - dr), slice(None, columns - dc)), (slice(dr, None), slice(dc, None))
        both = fed[here] & fed[there]
        fall = np.where(both, settled[here] - settled[there], 0) / step
        sum_, count = np.zeros(wet.shape), np.zeros(wet.shape)
        for side in (here, there):
            sum_[side] += fall
            count[side] += both
        flow[axis] = sum_ / np.maximum(count, 1)
    # In a channel a few cells wide the grid cannot turn with the bank: take the centre line itself.
    half = ndimage.distance_transform_edt(wet) * step
    broad = ndimage.maximum_filter(np.where(fed, half, 0), size=5)
    narrow = np.clip((75. - broad) / 30., 0, 1) * (away * step < 90)
    flow = flow * (1 - narrow) + line * narrow
    flow[:, ~fed] = 0
    speed = np.hypot(*flow)
    flow *= np.where(speed > 0, np.minimum(speed, 1.6) / np.maximum(speed, 1.e-6), 0)
    print("  current in", total, "cells, speed", np.round(np.percentile(speed[fed], [5, 25, 50, 75, 95]), 2))
    return flow, fed


class Terrain:
    """Heights of the finest tiles the map is drawn with."""
    def __init__(self, package, program):
        sys.path.insert(0, str(program))
        from data.terrain.local_dem import LocalDem
        from visualization.local_terrain import LocalTerrainTiles
        self.tiles = LocalTerrainTiles(LocalDem(str(package)), shore_path=str(STREET / "han_banks.bin"))
        self.level, self.kept = 14, {}

    def heights(self, lon, lat):
        n = 2 ** self.level
        x, y = (np.asarray(lon) + 180) / 180 * n, (90 - np.asarray(lat)) / 180 * n
        out = np.zeros(len(x))
        tile = np.floor(x).astype(np.int64) * 2 * n + np.floor(y).astype(np.int64)
        order = np.argsort(tile, kind="stable")
        cuts = np.flatnonzero(np.diff(tile[order])) + 1
        for group in np.split(order, cuts):
            i, j = int(x[group[0]]), int(y[group[0]])
            raw = np.frombuffer(self.tiles.tile(self.level, i, j), np.float32)[:65 * 65].reshape(65, 65)
            u, v = (x[group] - i) * 64, (y[group] - j) * 64
            a, b = np.minimum(u.astype(int), 63), np.minimum(v.astype(int), 63)
            fu, fv = u - a, v - b
            out[group] = ((raw[b, a] * (1 - fu) + raw[b, a + 1] * fu) * (1 - fv)
                          + (raw[b + 1, a] * (1 - fu) + raw[b + 1, a + 1] * fu) * fv)
        return out


def varint(out, value):
    value = (value << 1) ^ (value >> 63)        # zigzag: small steps either way are one byte
    while value > 127:
        out.append(value & 127 | 128)
        value >>= 7
    out.append(value)


def pack_rings(polygons, west, south):
    out, count, points = bytearray(), 0, 0
    at = (0, 0)
    for polygon in polygons:
        for ring in [polygon.exterior, *polygon.interiors]:
            xy = np.rint((np.asarray(ring.coords)[:-1] - (west, south)) / UNIT).astype(int)
            keep = np.any(xy != np.roll(xy, 1, axis=0), axis=1)
            xy = xy[keep]
            if len(xy) < 3:
                continue
            varint(out, len(xy))
            for x, y in xy.tolist():
                varint(out, x - at[0])
                varint(out, y - at[1])
                at = (x, y)
            count += 1
            points += len(xy)
    return bytes(out), count, points


def pack_grid(planes, valid):
    """One bit for each cell with water, then every plane as differences to the cell on its left. A dry
    cell repeats the last wet one of its row, so that a shore costs one difference and not two."""
    out = np.packbits(valid).tobytes()
    columns = np.where(valid, np.arange(valid.shape[1]), 0)
    np.maximum.accumulate(columns, axis=1, out=columns)
    for values in planes:
        filled = np.take_along_axis(values, columns, axis=1)
        out += np.diff(filled, axis=1, prepend=0).astype(np.int16).astype(np.uint8).tobytes()
    return out


def build_region(name, found, terrain, picture=None):
    from scipy import ndimage
    from shapely import union_all, make_valid, box as rectangle
    box, origin = REGIONS[name]
    corners = [plane(np.array([x]), np.array([y]), origin) for x in (box[0], box[2], origin[0]) for y in (box[1], box[3])]
    xs, ys = [c[0][0] for c in corners], [c[1][0] for c in corners]
    west, south = CELL * math.floor(min(xs) / CELL), CELL * math.floor(min(ys) / CELL)
    columns, rows = math.ceil((max(xs) - west) / CELL), math.ceil((max(ys) - south) / CELL)
    frame = rectangle(west, south, west + columns * CELL, south + rows * CELL)
    wide = (west - 1500, south - 1500, west + columns * CELL + 1500, south + rows * CELL + 1500)
    bodies, running = [], []
    for ident, tags, shape in found["areas"]:
        kind = tags.get("water", "")
        if kind in NOT_OPEN or tags.get("intermittent") == "yes" or tags.get("covered") == "yes" or tags.get("tunnel") not in (None, "no"):
            continue
        shape = make_valid(to_plane(shape, origin))
        moves = kind in RUNNING or tags.get("waterway") == "riverbank"
        if shape.area < (SMALLEST_STREAM if moves else SMALLEST_LAKE):
            continue
        bodies.append(shape)
        if moves and kind not in GATED:
            running.append(shape)
    lines, coast, weirs, bridges = [], [], [], []
    for ident, tags, shape in found["ways"]:
        shape = to_plane(shape, origin)
        if deck_half(tags):
            bridges.append((deck_half(tags), shape))
        elif tags.get("natural") == "coastline":
            coast.append(shape)
        elif tags.get("waterway") in ("weir", "dam"):
            weirs.append((ident, tags, shape))
        elif tags.get("tunnel") in (None, "no"):
            lines.append((tags, shape))
    sea = sea_of(coast, wide)
    print(name, "bodies", len(bodies), "running", len(running), "sea pieces", len(sea),
          "sea km2", round(sum(p.area for p in sea) / 1e6), "lines", len(lines), "weirs", len(weirs))
    water = union_all(bodies + sea).simplify(SIMPLIFY).buffer(0).intersection(rectangle(*wide))
    pieces = [p for p in getattr(water, "geoms", [water]) if p.geom_type == "Polygon" and p.area >= SMALLEST_STREAM]
    # An island smaller than a boat is a stain on the water, not a shore.
    from shapely import Polygon
    pieces = [Polygon(p.exterior, [h for h in p.interiors if Polygon(h).area > 60]) for p in pieces if p.intersects(frame)]
    # A lake up in the hills stands higher than a code can say, and nothing is flown over it.
    middle = [p.representative_point() for p in pieces]
    lon, lat = degrees(np.array([p.x for p in middle]), np.array([p.y for p in middle]), origin)
    high = terrain.heights(lon, lat) > LEVEL_BASE + LEVEL_STEP * 250
    pieces = [p for p, h in zip(pieces, high) if not h]
    ratio = CELL / FINE
    fine_columns, fine_rows = math.ceil(columns * ratio), math.ceil(rows * ratio)
    wet = rasterise(pieces, west, south, fine_columns, fine_rows, FINE)
    # The current stops where the sea begins: a river is let run a little way out into it.
    moving = rasterise([p for s in running for p in getattr(s, "geoms", [s]) if p.geom_type == "Polygon"],
                       west, south, fine_columns, fine_rows, FINE) & wet
    flow, fed = currents(moving, lines, west, south, FINE)
    # Every narrow stream has a cell or two whose centre is dry: mark what a centre line crosses as well.
    lon, lat = degrees(west + (np.arange(fine_columns) + .5) * FINE, np.zeros(fine_columns), origin)[0], None
    r, c = np.nonzero(ndimage.binary_dilation(wet))
    lon, lat = degrees(west + (c + .5) * FINE, south + (r + .5) * FINE, origin)
    height = np.full(wet.shape, np.nan)
    height[r, c] = terrain.heights(lon, lat)
    # The grid the browser reads: means of what lies in each cell and just round it.
    centre = lambda n: (np.arange(n) + .5) * CELL / FINE - .5

    def pool(values, weight):
        """Weighted mean of a fine picture round each centre of the grid."""
        sigma = CELL / FINE * .42
        total = ndimage.gaussian_filter(np.where(weight > 0, np.nan_to_num(values) * weight, 0), sigma, truncate=2.2)
        share = ndimage.gaussian_filter(weight, sigma, truncate=2.2)
        at = np.meshgrid(centre(rows), centre(columns), indexing="ij")
        a = ndimage.map_coordinates(total, at, order=1, mode="nearest")
        b = ndimage.map_coordinates(share, at, order=1, mode="nearest")
        return a / np.maximum(b, 1.e-9), b
    level, wetness = pool(height, wet.astype(float))
    valid = wetness > 2.e-3
    # A river's level does not step from cell to cell: what does is the terrain's own noise.
    share = ndimage.gaussian_filter(np.where(valid, wetness, 0), 1.2)
    level = ndimage.gaussian_filter(np.where(valid, level * wetness, 0), 1.2) / np.maximum(share, 1.e-9)
    east, told = pool(flow[0], fed.astype(float))
    north, _ = pool(flow[1], fed.astype(float))
    east, north = np.where(told > 1.e-3, east, 0), np.where(told > 1.e-3, north, 0)
    code = lambda v: np.clip(np.rint(v * 40), -63, 63).astype(int)
    planes = [np.clip(np.rint((level - LEVEL_BASE) / LEVEL_STEP), 0, 255).astype(int), code(east), code(north)]
    rings, ring_count, points = pack_rings(pieces, west, south)
    grid = pack_grid(planes, valid)
    falls = bytearray()

    def pack_line(shape):
        xy = np.rint((np.asarray(shape.coords) - (west, south)) / UNIT).astype(int).tolist()
        varint(falls, len(xy))
        at = (0, 0)
        for x, y in xy:
            varint(falls, x - at[0])
            varint(falls, y - at[1])
            at = (x, y)
    kept = 0
    inside = union_all(running)
    for ident, tags, shape in weirs:
        if shape.length < 18 or not shape.intersects(inside) or shape.is_closed and tags.get("waterway") == "dam":
            continue
        pack_line(shape.simplify(3))
        kept += 1
    decks = decks_over(bridges, pieces, origin)
    for half, shape in decks:
        varint(falls, round(half / UNIT))
        pack_line(shape)
    packed = zlib.compress(rings + grid + bytes(falls), 9)
    header = struct.pack("<4sHHddfffffIIIII", b"WTR1", columns, rows, *origin, CELL, west, south, LEVEL_BASE, LEVEL_STEP,
                         ring_count, len(rings), kept | len(decks) << 16, len(falls), len(packed))
    raw = header + packed
    print(name, "grid", columns, rows, "with water", int(valid.sum()), "rings", ring_count, "points", points,
          "bytes: rings", len(rings), "grid", len(grid), "weirs", kept, "decks", len(decks), len(falls), "packed", len(raw))
    if picture:
        from PIL import Image
        shade = np.zeros((fine_rows, fine_columns, 3), np.uint8)
        shade[wet] = (40, 60, 90)
        shade[fed] = np.stack([128 + 90 * np.clip(flow[0][fed], -1, 1), 128 + 90 * np.clip(flow[1][fed], -1, 1), np.full(fed.sum(), 90)], 1)
        Image.fromarray(shade[::-1]).save(picture)
        np.savez_compressed(str(picture) + ".npz", level=level, valid=valid, east=east, north=north)
    return raw


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("pbf", type=Path)
    parser.add_argument("terrain", type=Path, help="the bare-earth terrain package the server draws")
    parser.add_argument("--program", type=Path, default=ROOT, help="a copy of the program whose C++ modules are built")
    parser.add_argument("--keep", type=Path, help="pickle the extract here, or read it back")
    parser.add_argument("--pictures", type=Path, help="a folder for pictures of the result")
    args = parser.parse_args()
    source = json.loads((STREET / "sources.json").read_text(encoding="utf8"))
    with args.pbf.open("rb") as file:
        digest = hashlib.file_digest(file, "sha256").hexdigest()
    if digest != source["input_sha256"]:
        raise ValueError("The streets and the water must come from the same extract")
    import pickle
    if args.keep and args.keep.exists():
        found = pickle.loads(args.keep.read_bytes())
    else:
        found = read_extract(args.pbf)
        if args.keep:
            args.keep.write_bytes(pickle.dumps(found))
    terrain = Terrain(args.terrain, args.program)
    DEST.mkdir(parents=True, exist_ok=True)
    info = {k: source[k] for k in ("input", "input_sha256", "attribution", "license", "copyright")}
    info["files"] = {}
    for name in REGIONS:
        raw = build_region(name, found[name], terrain, args.pictures and args.pictures / f"{name}.png")
        (DEST / f"water_{name}.bin").write_bytes(raw)
        info["files"][f"water_{name}.bin"] = {"bytes": len(raw), "sha256": hashlib.sha256(raw).hexdigest(),
                                              "box": REGIONS[name][0], "plane": REGIONS[name][1]}
    (DEST / "sources.json").write_text(json.dumps(info, ensure_ascii=False, indent=2) + "\n", encoding="utf8", newline="\n")


if __name__ == "__main__":
    main()
