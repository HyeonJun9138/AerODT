"""Pitches, parking, paths, rails, runways and what stands on them round every vertiport and along the ways between
them, as small binary tiles.

What the aerial photograph shows only as a blur is cut from OpenStreetMap into the squares of Web Mercator level 15
(about 970 m): flat shapes for the page to paint into the ground (visualization/web/places_paint.js) and places of
things that stand up (places_parts.js). Heights are the program's own display terrain. Overviews of level 13 hold what
is still seen from far away. Deterministic: the same map gives the same bytes.

Run from the repository root with numpy, osmium and shapely >= 2.1 (the web environment has them):
    python tools/visual_assets/build_places.py data/workspace/datasets/night_roads/<map>.osm.pbf --cache <scratch>/osm.pkl
"""
import argparse
import hashlib
import json
import math
import re
import struct
import zlib
import sys
import time
from collections import Counter, defaultdict
from pathlib import Path

import numpy as np
import shapely as sp
from shapely.geometry import LineString, Point, Polygon, box
from shapely.ops import substring

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(Path(__file__).resolve().parent))
import places_osm  # noqa: E402
import jamsil_roads  # noqa: E402
from build_road_pavement import PAVED_CLASSES, pavement  # noqa: E402

DEST = ROOT / "models/visual_assets/environment/places"
MAGIC = b"PLC1"
ZOOM, WIDE = 15, 13
REACH, HALF = 3000, 1500  # metres round a vertiport, and to each side of a way
# Flat shapes. The page paints them in this order (places_paint.js has the same table).
SHAPE = {name: i + 1 for i, name in enumerate(
    "grass soil sand concrete asphalt paving turf rubber pool path road mark cross rail bays pitch track runway taxi "
    "helipad stand apron furrow edge basin".split())}
# Things that stand up (places_parts.js has the same table).
THING = {name: i + 1 for i, name in enumerate(
    "fence mast goal hoop net backstop lamp bench pergola railmast railwire pylon span chimney tank portcrane "
    "towercrane containers greenhouse deck pier boat pontoon airliner bleacher canopy play gantry sign shelter lights train tower cable hall "
    "stack".split())}
BIG = {THING[k] for k in "pylon span chimney tank portcrane towercrane greenhouse deck pier airliner canopy containers gantry pontoon lights "
                              "tower cable hall".split()}
REGIONS = {"capital": (126.80, 37.54), "ulsan": (129.28, 35.53)}
WHITE, BLACK, GREY, SILVER = (0, 3, 7, 12), (2, 8), (4, 5, 15), (1, 10)


def metres(lat):
    """Metres in one degree of longitude and of latitude on the WGS84 ellipsoid."""
    s = math.sin(math.radians(lat)) ** 2
    w = 1 - 6.69437999014e-3 * s
    return (math.radians(6378137 / math.sqrt(w) * math.cos(math.radians(lat))),
            math.radians(6378137 * (1 - 6.69437999014e-3) / w ** 1.5))


def tile_at(lon, lat, zoom=ZOOM):
    n = 2 ** zoom
    return (int((lon + 180) / 360 * n), int((1 - math.asinh(math.tan(math.radians(lat))) / math.pi) / 2 * n))


def tile_bounds(x, y, zoom=ZOOM):
    n = 2 ** zoom
    lat = [math.degrees(math.atan(math.sinh(math.pi * (1 - 2 * (y + k) / n)))) for k in (0, 1)]
    return x / n * 360 - 180, lat[1], (x + 1) / n * 360 - 180, lat[0]


def chance(*key):
    """An even number in 0..1 that is always the same for the same place."""
    h = 2166136261
    for k in key:
        for b in struct.pack("<i", int(k) & 0x7FFFFFFF):
            h = (h ^ b) * 16777619 & 0xFFFFFFFF
    h ^= h >> 15
    h = h * 0x2C1B3C6D & 0xFFFFFFFF
    h ^= h >> 12
    return (h & 0xFFFFFF) / 0x1000000


class Ground:
    """The height of the display terrain: level 14, 65 by 65, each cell split from south-west to north-east."""

    def __init__(self, program, *, workspace=None):
        sys.path.insert(0, str(program))
        from data.terrain.local_dem import LocalDem
        from visualization.local_terrain import LocalTerrainTiles
        dem = LocalDem((workspace or program / "data/workspace") / "terrain/fabdem_v1_2/package")
        self.tiles = LocalTerrainTiles(dem, shore_path=program / "models/visual_assets/environment/street_lights/han_banks.bin")
        self.version = self.tiles.metadata()["version"]
        self.held = {}

    def grid(self, x, y):
        if (x, y) not in self.held:
            raw = np.frombuffer(self.tiles.tile(14, x, y), "<f4")
            self.held[x, y] = raw[:4225].reshape(65, 65)
        return self.held[x, y]

    def at(self, lon, lat):
        lon, lat = np.atleast_1d(np.asarray(lon, float)), np.atleast_1d(np.asarray(lat, float))
        step = 180 / 2 ** 14
        u, v = (lon + 180) / step, (90 - lat) / step
        x, y = np.floor(u).astype(int), np.floor(v).astype(int)
        out = np.zeros(len(lon))
        for key in set(zip(x.tolist(), y.tolist())):
            pick = np.nonzero((x == key[0]) & (y == key[1]))[0]
            h = self.grid(*key)
            a, b = (u[pick] - key[0]) * 64, (v[pick] - key[1]) * 64
            c, r = np.clip(a.astype(int), 0, 63), np.clip(b.astype(int), 0, 63)
            dx, dy = a - c, 1 - (b - r)
            nw, ne, sw, se = h[r, c], h[r, c + 1], h[r + 1, c], h[r + 1, c + 1]
            out[pick] = np.where(dy < dx, sw + dx * (se - sw) + dy * (ne - se), sw + dx * (ne - nw) + dy * (nw - sw))
        return out


def heading(dx, dy):
    """Counter-clockwise from east, as 1/65536 of a turn."""
    return int(round(math.atan2(dy, dx) / math.tau * 65536)) & 0xFFFF


def clean(polygon):
    if not polygon.is_valid:
        polygon = sp.make_valid(polygon)
    if polygon.geom_type == "Polygon":
        return [polygon]
    return [p for p in sp.get_parts(polygon) if p.geom_type == "Polygon" and p.area > .5]


def frame_of(polygon):
    """Centre, unit axis along the longer side, length and width of the tightest rectangle."""
    ring = np.asarray(sp.minimum_rotated_rectangle(polygon).exterior.coords)[:4]
    a, b = ring[1] - ring[0], ring[2] - ring[1]
    la, lb = np.hypot(*a), np.hypot(*b)
    if la < lb:
        a, la, lb = b, lb, la
    return ring.mean(axis=0), a / max(la, 1e-6), la, lb


def rectangle(centre, axis, length, width):
    side = np.array([-axis[1], axis[0]])
    return Polygon([centre + axis * length / 2 * i + side * width / 2 * j for i, j in ((-1, -1), (1, -1), (1, 1), (-1, 1))])


def number(value, low, high, default=None):
    try:
        v = float(str(value).split(";")[0].replace("m", "").strip())
        return v if low <= v <= high else default
    except (ValueError, TypeError):
        return default


def runs(points, step, start=0.):
    """Places every `step` metres along a line: (x, y, dx, dy, along)."""
    out, along, want = [], 0., start
    for (x, y), (ex, ey) in zip(points[:-1], points[1:]):
        n = math.hypot(ex - x, ey - y)
        if n < 1e-6:
            continue
        dx, dy = (ex - x) / n, (ey - y) / n
        while want <= along + n:
            out.append((x + dx * (want - along), y + dy * (want - along), dx, dy, want))
            want += step
        along += n
    return out


def under(tags):
    if tags.get("tunnel", "no") not in ("no", "false", "0") or tags.get("covered") == "yes" or tags.get("indoor") == "yes":
        return True
    if tags.get("location") in ("underground", "indoor"):
        return True
    return layer(tags) < 0


def layer(tags):
    try:
        return int(tags.get("layer", "0"))
    except ValueError:
        return 0


def bridge(tags):
    return tags.get("bridge", "no") not in ("no", "false", "0")


class Region:
    def __init__(self, name, origin, sites, ways, osm, ground, decks):
        self.name, self.ground = name, ground
        self.lon, self.lat = origin
        self.mx, self.my = metres(self.lat)
        self.sites = {k: self.local([v])[0] for k, v in sites.items()}
        self.decks = [Point(self.sites[k]).buffer(decks.get(k, 95)) for k in self.sites]
        self.deck_area = sp.union_all(self.decks)
        self.along = sp.union_all([LineString(self.local([way[:2], way[2:]])).buffer(HALF) for way in ways])
        self.reach = sp.union_all([Point(p).buffer(REACH + 700) for p in self.sites.values()] + [self.along.buffer(900)])
        self.shapes, self.things, self.cars = [], [], []
        self.count = Counter()
        self.read(osm)

    def local(self, coords):
        return (np.asarray(coords, float) - (self.lon, self.lat)) * (self.mx, self.my)

    def lonlat(self, xy):
        return np.asarray(xy, float) / (self.mx, self.my) + (self.lon, self.lat)

    def read(self, osm):
        sp.prepare(self.reach)
        inside = self.reach.intersects
        self.lines, self.areas, self.points, self.built, outlines = [], [], [], [], []
        for ident, refs, coords, tags in osm["lines"]:
            if abs(coords[0][0] - self.lon) > 1:
                continue
            xy = self.local(coords)
            line = LineString(xy)
            if inside(line):
                self.lines.append((ident, refs, xy, line, tags))
        for ident, polygons, tags in osm["areas"]:
            if abs(polygons[0][0][0][0] - self.lon) > 1:
                continue
            for outer, holes in polygons:
                shape = Polygon(self.local(outer), [self.local(h) for h in holes if len(h) >= 4])
                if not inside(shape):
                    continue
                parts = clean(shape)
                if "building" in tags and tags["building"] != "no" and tags["building"] != "greenhouse" and "man_made" not in tags:
                    outlines += parts
                    self.built += [(ident, tags)] * len(parts)
                    if not any(k in tags for k in ("aeroway", "leisure", "amenity", "railway")):
                        continue
                self.areas += [(ident, p, tags) for p in parts]
        for ident, at, tags in osm["points"]:
            if abs(at[0] - self.lon) > 1:
                continue
            xy = self.local([at])[0]
            if inside(Point(xy)):
                self.points.append((ident, xy, tags))
        self.buildings = np.array(outlines, dtype=object)
        self.building_tree = sp.STRtree(self.buildings) if len(outlines) else None
        self.yards, self.ponds, self.raised = [], [], {}
        self.military = sp.union_all([p for _, p, t in self.areas if t.get("landuse") == "military" or "military" in t]
                                     + [Polygon()])

    # What is kept.
    def shape(self, kind, geometry, *params, style=0):
        self.shapes.append((SHAPE[kind], style, geometry, tuple(params)))
        self.count["shape " + kind] += 1

    def thing(self, kind, x, y, turn=0, a=0., b=0., rise=0., variant=0, up=0.):
        self.things.append((THING[kind], variant, x, y, turn, a, b, rise, up))
        self.count[kind] += 1

    def clear_of_buildings(self, shapes, margin=0.):
        """Which of these shapes stand free of every mapped building."""
        shapes = np.asarray(shapes, dtype=object)
        free = np.ones(len(shapes), bool)
        if self.building_tree is not None and len(shapes):
            pairs = self.building_tree.query(shapes if not margin else sp.buffer(shapes, margin), predicate="intersects")
            free[pairs[0]] = False
        return free


def tidy_fence(region, x, y, ex, ey, height, variant):
    length = math.hypot(ex - x, ey - y)
    pieces = max(1, math.ceil(length / 60))
    for k in range(pieces):
        a, b = k / pieces, (k + 1) / pieces
        region.thing("fence", x + (ex - x) * a, y + (ey - y) * a, heading(ex - x, ey - y), length / pieces, height, None, variant)


def fence_round(region, polygon, height, variant, gate=0):
    ring = np.asarray(polygon.exterior.simplify(.4).coords)
    for i, (p, q) in enumerate(zip(ring[:-1], ring[1:])):
        if np.hypot(*(q - p)) < 1:
            continue
        if gate and i == 0 and np.hypot(*(q - p)) > gate * 3:
            m, u = (p + q) / 2, (q - p) / np.hypot(*(q - p))
            tidy_fence(region, *p, *(m - u * gate / 2), height, variant)
            tidy_fence(region, *(m + u * gate / 2), *q, height, variant)
        else:
            tidy_fence(region, *p, *q, height, variant)


SPORT = {"soccer": 1, "football": 1, "futsal": 2, "foot": 2, "basketball": 3, "tennis": 4, "soft_tennis": 4, "baseball": 5, "softball": 5,
         "volleyball": 6, "foot_volleyball": 6, "jokgu": 6, "sepak_takraw": 6, "badminton": 6, "multi": 7, "gateball": 8, "croquet": 8,
         "skateboard": 9, "roller_skating": 9, "inline_skating": 9, "field_hockey": 10, "archery": 11, "golf": 12}


def pitches(region):
    rows = []
    for ident, polygon, tags in region.areas:
        if tags.get("leisure") not in ("pitch", "ice_rink") or under(tags) or tags.get("building", "no") != "no":
            continue
        if polygon.area < 60 or polygon.area > 30000 or not region.clear_of_buildings([polygon.buffer(-2)])[0]:
            continue
        centre, axis, length, width = frame_of(polygon)
        fill = polygon.area / max(1., length * width)
        sport = SPORT.get(tags.get("sport", "").split(";")[0], 0)
        if not sport:
            sport = 1 if polygon.area > 1800 and fill > .82 else 3 if 250 < polygon.area < 700 and fill > .9 else 7
        surface = tags.get("surface", "")
        rows.append((ident, polygon, centre, axis, length, width, fill, sport, surface, tags))
    # Neighbouring tennis courts share one high fence.
    courts = [r[1] for r in rows if r[7] in (3, 4) and r[6] > .85]
    if courts:
        for block in sp.get_parts(sp.union_all([c.buffer(2.6, join_style="mitre") for c in courts]).buffer(1).buffer(-1)):
            c, a, n, w = frame_of(block)
            if block.area > .72 * n * w and region.clear_of_buildings([block])[0]:
                fence_round(region, rectangle(c, a, n, w), 3.6, 0, gate=3)
                for i, j in ((-1, -1), (1, -1), (1, 1), (-1, 1)):
                    p = c + a * (n / 2 - .5) * i + np.array([-a[1], a[0]]) * (w / 2 - .5) * j
                    region.thing("mast", *p, heading(*(c - p)), 9., 0, 0, 1)
    for ident, polygon, centre, axis, length, width, fill, sport, surface, tags in rows:
        turn = heading(*axis)
        side = np.array([-axis[1], axis[0]])
        look = int(chance(ident, 5) * 8)
        hard = surface in ("asphalt", "concrete", "acrylic", "tartan", "paved", "rubber", "hard", "plastic")
        bare = surface in ("dirt", "earth", "sand", "clay", "ground", "compacted", "gravel", "fine_gravel")
        lawn = surface in ("grass",)
        if sport == 5:
            baseball(region, ident, polygon, lawn or not bare, look)
            continue
        ground = 3 if bare else 2 if lawn else 1 if hard else 0
        if fill < .8 or sport in (0, 8, 9, 11, 12):
            kind = {3: "sand", 2: "grass", 1: "asphalt"}.get(ground, "turf" if sport not in (8, 9) else "sand" if sport == 8 else "concrete")
            region.shape(kind, polygon, heading(*axis), style=look)
            continue
        region.shape("pitch", None, *centre, turn, length, width, sport + 16 * ground, style=look)
        if sport in (1, 10) and length > 38:
            size = 0 if length > 75 else 1
            for s in (-1, 1):
                p = centre + axis * s * (length / 2 - (1.5 if length > 60 else .8))
                region.thing("goal", *p, heading(*(axis * -s)), 7.32 if size == 0 else 5. if length > 55 else 3., 2.44 if size == 0 else 2., 0, size)
                # Nets behind the goals keep the ball out of the river and the road.
                if length > 55 and chance(ident, 11) < .7:
                    q = centre + axis * s * (length / 2 + 4)
                    half = min(width / 2, 24)
                    ends = [q - side * half, q + side * half]
                    if region.clear_of_buildings([LineString(ends).buffer(1)])[0]:
                        tidy_fence(region, *ends[0], *ends[1], 6., 1)
            if length > 70 and tags.get("lit") != "no":
                for i in (-1, 1):
                    for j in (-.62, 0, .62) if length > 95 else (-.5, .5):
                        p = centre + side * i * (width / 2 + 5) + axis * j * length / 2
                        if region.clear_of_buildings([Point(p).buffer(1)])[0]:
                            region.thing("mast", *p, heading(*(side * -i)), 18., 0, 0, 0)
        elif sport in (2, 3, 7) and length > 12:
            for s in (-1, 1):
                p = centre + axis * s * (length / 2 - .9)
                region.thing("hoop" if sport != 2 else "goal", *p, heading(*(axis * -s)), 3. if sport == 2 else 3.05, 2., 0, 1)
        elif sport in (4, 6):
            across = max(1, round(width / (17 if sport == 4 else 14))) if width > length * .75 or width > 24 else 1
            region.thing("net", *centre, heading(*side), min(width - 1.5, 12.8 * across), 1.0 if sport == 4 else 1.2, 0, 0)


def baseball(region, ident, polygon, lawn, look):
    """Home plate sits in the corner that the two long sides make."""
    ring = np.asarray(polygon.exterior.simplify(4).coords)[:-1]
    n, best = len(ring), None
    middle = np.array(polygon.centroid.coords[0])
    reach = math.sqrt(polygon.area)
    for i in range(n):
        a, b = ring[i - 1] - ring[i], ring[(i + 1) % n] - ring[i]
        la, lb = np.hypot(*a), np.hypot(*b)
        if min(la, lb) < reach * .35:
            continue
        angle = math.degrees(math.acos(np.clip(a @ b / la / lb, -1, 1)))
        score = -abs(angle - 92) + 14 * min(la, lb) / reach
        if best is None or score > best[0]:
            best = (score, ring[i], a / la + b / lb)
    if best is None or best[0] < -28:
        c, axis, length, width = frame_of(polygon)
        corner = c - axis * length / 2 + np.array([-axis[1], axis[0]]) * width * .5
        best = (0, corner, c - corner)
    ahead = best[2] / max(1e-6, np.hypot(*best[2]))
    size = min(27.4, reach * .29)
    home = best[1] + ahead * max(3., size * .28)
    region.shape("pitch", polygon, *home, heading(*ahead), size, reach, 5 + 16 * (2 if lawn else 3), style=look)
    region.thing("backstop", *(home - ahead * size * .3), heading(*ahead), size * .75, 7.)
    side = np.array([-ahead[1], ahead[0]])
    for s in (-1, 1):
        p = home + ahead * size * .55 + side * s * size * 1.05
        if region.clear_of_buildings([Point(p).buffer(4)])[0]:
            region.thing("shelter", *p, heading(*(side * -s)), 8., 2.4, 0, 1)
    for s, f in ((-1, .4), (1, .4), (-1, 1.7), (1, 1.7)):
        p = home + ahead * size * f + side * s * size * (1.3 if f < 1 else 1.75)
        region.thing("mast", *p, heading(*(home + ahead * size * .8 - p)), 18., 0, 0, 0)


def tracks(region):
    for ident, refs, xy, line, tags in region.lines:
        if tags.get("leisure") != "track" or under(tags) or tags.get("area") == "yes":
            continue
        lanes = number(tags.get("lanes"), 1, 10, 6 if line.length > 250 else 4 if line.length > 120 else 2)
        if tags.get("sport", "") in ("cycling", "motor", "bmx", "horse_racing", "karting", "model_aerodrome"):
            continue
        region.shape("track", line, lanes * 1.22, lanes, style=int(chance(ident, 3) * 8) + (8 if tags.get("surface") in ("dirt", "earth", "sand", "ground") else 0))


PATH = {"cycleway": (3.4, 1), "footway": (2.2, 2), "path": (1.6, 3), "pedestrian": (6., 2), "steps": (2.6, 4), "track": (2.8, 5), "bridleway": (2., 3)}


def paths(region):
    decided = Counter()
    for ident, refs, xy, line, tags in region.lines:
        kind = tags.get("highway")
        if kind not in PATH or under(tags) or tags.get("area") == "yes" or tags.get("footway") in ("crossing", "link", "access_aisle"):
            continue
        if bridge(tags) or layer(tags) > 0:
            continue
        # The capital's kerbs and pavements beside the carriageway are models of their own.
        if tags.get("footway") == "sidewalk" and region.name == "capital":
            continue
        width, look = PATH[kind]
        surface = tags.get("surface", "")
        if kind in ("path", "footway") and tags.get("bicycle") in ("designated", "yes") and tags.get("segregated") is not None:
            width, look = 4.2, 1
        if surface in ("wood", "metal"):
            look = 6
        elif surface in ("dirt", "earth", "ground", "gravel", "fine_gravel", "compacted", "unpaved", "sand", "grass"):
            look = 3
        elif surface in ("asphalt", "concrete") and look in (2, 3, 5):
            look = 1 if kind == "cycleway" else 7
        width = number(tags.get("width"), .8, 20, width)
        region.shape("path", line, width, style=look)
        decided[look] += 1
    for ident, polygon, tags in region.areas:
        kind = tags.get("highway") or tags.get("area:highway")
        if (kind in ("pedestrian", "footway") or tags.get("place") == "square") and not under(tags) and polygon.area > 30:
            if bridge(tags) or layer(tags) > 0 or polygon.area > 60000:
                continue
            surface = tags.get("surface", "")
            region.shape("paving" if surface not in ("asphalt", "concrete") else "concrete", polygon, heading(*frame_of(polygon)[1]),
                         style=int(chance(ident, 9) * 6))


def paint_mix(ident, k):
    r = chance(ident, k, 71)
    shade = WHITE if r < .37 else BLACK if r < .57 else GREY if r < .80 else SILVER if r < .90 else (6, 14) if r < .955 else (11,) if r < .98 else (13, 9)
    colour = shade[int(chance(ident, k, 72) * len(shade))]
    s = chance(ident, k, 73)
    body = 0 if s < .56 else 1 if s < .90 else 2
    return colour | body << 4


def parking(region, roads):
    """Bays in rows along the aisles that are mapped, or along the longer side of the lot, and the cars in them."""
    lots = [(i, p, t) for i, p, t in region.areas if t.get("amenity") == "parking" and p.area > 130
            and t.get("parking") in (None, "surface", "street_side", "lane") and not under(t) and t.get("building", "no") == "no"]
    lots = [r for r in lots if r[1].area < 140000]
    aisles = [(ident, line) for ident, refs, xy, line, t in region.lines
              if t.get("highway") == "service" and t.get("service") == "parking_aisle" and not under(t) and not bridge(t) and layer(t) == 0]
    lanes = [line.buffer(2.9, cap_style="flat") for _, line in aisles]
    lane_tree = sp.STRtree(lanes) if lanes else None
    lot_tree = sp.STRtree([p for _, p, _ in lots]) if lots else None
    placed, rows = [], []

    def row(ident, start, along, away, count, length, wide, deep, fill, area):
        """A row of `count` bays from `start`; `along` runs beside the aisle and `away` from it."""
        k = np.arange(count)
        a = start + np.outer(k * wide, along)
        quads = np.stack([a, a + along * wide, a + along * wide + away * deep, a + away * deep], axis=1)
        cells = sp.buffer(sp.polygons(quads), -.12)
        free = region.clear_of_buildings(cells, .4)
        if area is not None:
            free &= sp.contains(area, cells)
        if lane_tree is not None:
            free[lane_tree.query(cells, predicate="intersects")[0]] = False
        if roads is not None:
            free[roads.query(cells, predicate="intersects")[0]] = False
        free &= ~sp.intersects(region.deck_area, cells)
        rows.append((ident, a, along, away, wide, deep, free, cells, fill))

    for ident, line in aisles:
        host = lot_tree.query(line, predicate="intersects") if lot_tree is not None else []
        area = None
        if len(host):
            area = max((lots[i][1] for i in host), key=lambda p: p.intersection(line).length)
            area = area.buffer(1.5) if area.intersection(line).length > line.length * .5 else None
        pts = np.asarray(line.simplify(.4).coords)
        for j, (p, q) in enumerate(zip(pts[:-1], pts[1:])):
            n = np.hypot(*(q - p))
            if n < 7:
                continue
            u = (q - p) / n
            for s in (-1, 1):
                v = np.array([-u[1], u[0]]) * s
                count = int((n - 1.2) // 2.5)
                row(ident * 64 + j * 2 + (s > 0), p + u * (n - count * 2.5) / 2 + v * 3., u, v, count, n, 2.5, 5., .84, area)
    served = set()
    if lot_tree is not None and aisles:
        for i, (_, p, _) in enumerate(lots):
            hit = [aisles[k][1].intersection(p).length for k in lane_tree.query(p)]
            if sum(hit) > p.area / 34:
                served.add(i)
    for i, (ident, polygon, tags) in enumerate(lots):
        region.shape("asphalt", polygon, style=int(chance(ident, 2) * 4))
        if i in served:
            continue
        big = tags.get("hgv") in ("designated", "yes", "only") or tags.get("bus") in ("designated", "yes") or "버스" in tags.get("name", "")
        wide, deep, lane = (3.4, 12., 12.) if big else (2.5, 5., 6.2)
        centre, u, length, width = frame_of(polygon)
        v = np.array([-u[1], u[0]])
        inner = polygon.buffer(-.25)
        y, k = -width / 2 + .5, 0
        while y + deep <= width / 2 - .3:
            count = int((length - 1.) // wide)
            if count > 0:
                start = centre - u * count * wide / 2
                # Rows face the aisle between them, two and two.
                if k % 2 == 0:
                    row(ident * 64 + k, start + v * (y + deep), u, -v, count, length, wide, deep, .85, inner)
                    y += deep + lane
                else:
                    row(ident * 64 + k, start + v * y, u, v, count, length, wide, deep, .85, inner)
                    y += deep
            k += 1
    # First come, first served where two aisles want the same ground.
    if not rows:
        return
    cells = np.concatenate([r[7] for r in rows])
    free = np.concatenate([r[6] for r in rows])
    tree = sp.STRtree(cells)
    a, b = tree.query(cells, predicate="intersects")
    order = np.argsort(np.minimum(a, b) * 1. * len(cells) + np.maximum(a, b))
    for i, j in zip(a[order], b[order]):
        if i < j and free[i] and free[j]:
            free[j] = False
    at = 0
    for ident, a, u, v, wide, deep, _, own, fill in rows:
        keep = free[at:at + len(own)]
        at += len(own)
        k = 0
        while k < len(own):
            if not keep[k]:
                k += 1
                continue
            n = 1
            while k + n < len(own) and keep[k + n]:
                n += 1
            if n >= 2:
                side = 1 if u[0] * v[1] - u[1] * v[0] > 0 else -1
                region.shape("bays", None, *a[k], heading(*u), n, wide, deep * side)
                for m in range(k, k + n):
                    if chance(ident, m, 1) > fill:
                        continue
                    seed = chance(ident, m, 2)
                    c = a[m] + u * (wide / 2 + (chance(ident, m, 3) - .5) * .28) + v * (deep / 2 + .1 + (chance(ident, m, 4) - .5) * .5)
                    turn = math.atan2(v[1], v[0]) + (math.pi if seed < .62 else 0) + (chance(ident, m, 5) - .5) * .05
                    look = 48 | (0, 3, 10, 6, 4, 13)[int(chance(ident, m, 6) * 6)] if deep > 9 else paint_mix(ident, m)
                    region.cars.append((c[0], c[1], turn, look))
            k += n


def stadium_approaches(region, ground_roads):
    """Fit the roadside furnishings in the same local frame as the added streets."""
    def local(points):
        return region.local([jamsil_roads.lonlat(p) for p in points])
    # The rows of bays stop at the raised kerb or the gate building.
    ground_roads.extend(LineString(local(street.path)).buffer(street.width / 2 + 1.65)
                        for street in jamsil_roads.STREETS)
    ground_roads.append(Polygon(local(jamsil_roads.GATE_HOUSE)).buffer(.8))
    # These new paths are absent from the photograph (style 8). Leave
    # their full width open in the grass which is drawn after footpaths.
    paths = [LineString(local(points)) for points in jamsil_roads.WALKS]
    width = 2.6
    paving = sp.union_all(paths).buffer(width/2, quad_segs=3)
    region.shape("concrete", Polygon(local(jamsil_roads.APRON)), style=2)
    for ring in jamsil_roads.VERGES:
        region.shape("soil", Polygon(local(ring)).difference(paving), style=2)
    for path in paths:
        region.shape("path", path, width, style=8)
    for centre, direction, half in jamsil_roads.lamps():
        start, end = local((centre, tuple(a+b for a, b in zip(centre, direction))))
        dx, dy = (end-start)/np.linalg.norm(end-start)
        for side in (-1, 1):
            foot = start + np.array([-dy, dx])*side*(half+jamsil_roads.POLE_SETBACK)
            region.thing("lamp", *foot, heading(dy*side, -dx*side), 8.3, jamsil_roads.ARM, 0, 1)
    for y in (53., 141., 202.):
        foot, = local(((-140.3-.136*y, y),))
        region.thing("bench", *foot, heading(-1., -.136), 1.7, .5)
    # Break up the forecourt with three small beds. The seats face the
    # arrivals hall, leaving the walking route behind the passenger lane.
    for x, y in jamsil_roads.BEDS:
        a, b = local(((x+.8, y-4.), (x-.8, y+4.)))
        region.shape("soil", LineString((a, b)).buffer(2.9, quad_segs=4), style=2)
        for side in (-1., 1.):
            seat, lamp = local(((x-3.6-.55*side, y-.72+2.75*side), jamsil_roads.plaza_lamp(x, y, side)))
            region.thing("bench", *seat, heading(-1., -.2), 1.9, .5)
            region.thing("lamp", *lamp, 0, 4.4, .5)


def seoul_bridge_island(region):
    """Follow the split carriageways to the present at-grade junction.
    The older photograph has the disused deck's lane paint in the median.
    """
    # Metres along the bridge centreline and to its left, as in road_decks.js.
    line = np.array([-186., -147.])
    line /= np.linalg.norm(line)
    def pave(stations, inset=None):
        points = np.array(stations) @ np.array([line, (-line[1], line[0])]) + (-410.5, -470.5)
        island = Polygon(region.local(points/(88409., 110991.) + (126.920426, 37.52479)))
        region.shape("concrete", island, style=2)
        if inset:
            region.shape("soil", island.buffer(-inset), style=2)

    pave([(164, -14), (213, -21), (286, -24), (305, -24), (351, -17.5),
          (362, -15), (369, -8), (371, -3), (368, 1.5), (362, 6),
          (343, 13), (287, 19), (247, 23.8), (165, 12)], 2.4)
    # At the park end the old stripes run across all three refuges.
    # Keep the path through the median open between the current crossings.
    pave([(-158, -4.4), (-177.7, -4.9), (-177.2, 3.8), (-158, 4.65)], 1.2)
    pave([(-193, -4.6), (-222.7, -6.9), (-222.7, -1.1), (-193, 1.3)])
    pave([(-194.2, -17.4), (-196.4, -28.4), (-204., -21.), (-206., -18.)])
    pave([(-217.5, -18.1), (-236., -19.4), (-233., -27.), (-217.5, -23.7)])
    pave([(-211.7, 14.5), (-228, 14.4), (-228, 22.4), (-217, 19.7), (-212, 16.7)])


def road_network(region):
    """Carriageways of Ulsan, with their marks broken at the junctions and the crossings that are mapped."""
    roads, arms = [], defaultdict(list)
    for ident, refs, xy, line, tags in region.lines:
        if tags.get("highway") not in PAVED_CLASSES or tags.get("area") == "yes":
            continue
        profile = pavement(tags)
        if not profile or len(xy) < 2:
            continue
        road, quarter = profile
        width = quarter / 4
        plain = tags.get("highway") in ("service", "living_street", "residential", "unclassified")
        k = len(roads)
        roads.append((ident, refs, xy, line, tags, road, width, plain))
        for i, ref in enumerate(refs):
            arms[ref].append((k, i))
    return roads, arms


def road_shapes(region, roads, arms):
    crossings = {ident: tags for ident, _, tags in region.points if tags.get("highway") == "crossing" or tags.get("crossing")}
    signals = {ident for ident, _, tags in region.points if tags.get("highway") == "traffic_signals"}
    for k, (ident, refs, xy, line, tags, road, width, plain) in enumerate(roads):
        on_deck = ident in region.raised
        walk = 0
        if not plain and not road.bridge and tags["highway"].split("_")[0] in ("primary", "secondary", "tertiary"):
            walk = 3 if not road.one_way else 1
        if not on_deck:
            region.shape("road", line, width, road.lanes, road.rank, 2.6 if walk else 0,
                         style=(1 if road.one_way else 0) | (2 if road.bridge else 0) | (4 if walk == 1 else 0) | (8 if plain else 0)
                         | (16 if tags["highway"] == "service" else 0) | (32 if tags["highway"].startswith("motorway") else 0))
        if width < 5.6 or tags["highway"] == "service":
            continue
        # Where the marks stop: at the mouth of every road of like importance.
        along = np.r_[0, np.cumsum(np.hypot(*np.diff(xy, axis=0).T))]
        cuts = []
        for i, ref in enumerate(refs):
            others = [roads[j] for j, _ in arms[ref] if j != k]
            wide = [o[6] for o in others if not (o[7] and road.rank > 0) and o[5].rank >= road.rank - 1
                    and not (i in (0, len(refs) - 1) and len(arms[ref]) == 2)]
            if wide:
                cuts.append((along[i] - max(wide) / 2 - 2.5, along[i] + max(wide) / 2 + 2.5))
            if ref in crossings and not road.bridge:
                before = max(0, i - 1)
                d = xy[min(i + 1, len(xy) - 1)] - xy[before]
                n = np.hypot(*d)
                if n > .5 and road.rank > 0 and not on_deck:
                    region.shape("cross", None, *xy[i], heading(*(d / n)), width, 4.4 if width > 9 else 3.6, 1 if road.one_way else 0,
                                 style=1 if ref in signals or tags.get("lanes") else 0)
                    cuts.append((along[i] - 5.2, along[i] + 5.2))
        start, pieces = 0., []
        for a, b in sorted(cuts):
            if a - start > 7:
                pieces.append((start, a))
            start = max(start, b)
        if along[-1] - start > 7:
            pieces.append((start, along[-1]))
        for a, b in pieces if not on_deck else ():
            region.shape("mark", substring(line, a, b), width, road.lanes, road.rank, a % 20,
                         style=(1 if road.one_way else 0) | (32 if tags["highway"].startswith(("motorway", "trunk")) else 0))
        # Lamps along the larger streets, a sign gantry now and then over the expressways.
        if road.rank > 0 and not under(tags):
            both = road.lanes >= 4 and not road.one_way
            step = 38 if road.rank > 1 else 34
            for n, (x, y, dx, dy, s) in enumerate(runs(xy, step, step * chance(ident, 4))):
                for side in ((1, -1) if both else (-1,) if road.one_way or n % 2 else (1,)):
                    p = np.array([x - dy * side * (width / 2 + .7), y + dx * side * (width / 2 + .7)])
                    region.thing("lamp", *p, heading(dy * side, -dx * side), 9.5 if road.rank > 1 else 8., min(3., width / 4), 0, 1, height_on(region, ident, s))
        if road.rank == 3 and road.one_way and width > 9 and line.length > 420:
            for x, y, dx, dy, s in runs(xy, 1400, 300):
                region.thing("gantry", x, y, heading(dx, dy), width + 3, 7.2, up=height_on(region, ident, s))


FOOTWAYS = ("footway", "path", "cycleway", "pedestrian", "steps", "track")


STEEPEST = {2: .055, 3: .02}  # of a road and of a railway on its way up to a bridge
SHIPPING = 560.  # metres of open water in one stretch: large ships pass, and only a hung deck goes over


def taut(level, least, fixed, pairs):
    """The height of a string drawn over obstacles along the edges of a net and held at the fixed points: straight ramps,
    level where something high enough has to be passed. That is how the deck of a long viaduct runs."""
    i, j = np.array(pairs).T
    size = len(level)
    count = np.maximum(1, np.bincount(i, minlength=size) + np.bincount(j, minlength=size))
    h = np.maximum(level, least)
    for _ in range(40000):
        new = np.where(fixed, level, np.maximum(least, (np.bincount(i, h[j], size) + np.bincount(j, h[i], size)) / count))
        moved, h = np.abs(new - h).max(), new
        if moved < 1e-4:
            break
    for _ in range(6):  # no kink where a ramp begins
        h = np.where(fixed, level, (h + (np.bincount(i, h[j], size) + np.bincount(j, h[i], size)) / count) / 2)
    return h


def open_water(region, where=None):
    """The water the browser draws (water_field.js reads the same file): the sea and the harbours are no areas in the map.
    All of it as polygons, or what lies in `where`."""
    file = ROOT / f"models/visual_assets/environment/water/water_{region.name}.bin"
    if not file.is_file():
        return []
    raw = file.read_bytes()
    _, _, _, lon, lat, _, west, south, _, _, count = struct.unpack_from("<4sHHddfffffI", raw)
    data, k, at, rings = zlib.decompress(raw[64:]), 0, [0, 0], []

    def step():
        nonlocal k
        value = shift = 0
        while True:
            byte = data[k]
            k += 1
            value |= (byte & 127) << shift
            shift += 7
            if byte < 128:
                return value >> 1 ^ -(value & 1)
    for _ in range(count):
        ring = []
        for _ in range(step()):
            at = [at[0] + step(), at[1] + step()]
            ring.append(at)
        rings.append(np.array(ring) / 2 + (west, south))
    # From that plane to longitude and latitude: a metre is good enough here, forty kilometres out.
    mx, my = metres(lat)

    def place(xy):
        north = lat + (xy[:, 1] - xy[:, 0] ** 2 * math.tan(math.radians(lat)) / 2 / 6371000) / my
        east = lon + xy[:, 0] / (mx * np.cos(np.radians(north)) / math.cos(math.radians(lat)))
        return region.local(np.column_stack([east, north]))
    if where is not None:
        # Shores and islands by even and odd: a ring inside a ring is land again.
        found = Polygon()
        for ring in rings:
            piece = sp.make_valid(Polygon(place(ring)))
            if piece.intersects(where):
                found = found.symmetric_difference(piece.intersection(where))
        return clean(found)
    area = sp.build_area(sp.multilinestrings([sp.linearrings(place(r)) for r in rings]))
    return [p for p in sp.get_parts(area) if p.area > 4e4]


def viaducts(region, spans, wet):
    """Long bridges, joined of the pieces they are mapped as: each piece for itself would lie on the ground or the water.
    `spans` are (ident, line, look, width, two_way, refs, tags). Returns which of them stand now."""
    group, at_node = list(range(len(spans))), {}

    def root(k):
        while group[k] != k:
            group[k] = k = group[group[k]]
        return k
    for k, s in enumerate(spans):
        for ref in (s[5][0], s[5][-1]):
            group[root(k)] = root(at_node.setdefault(ref, k))
    parts = defaultdict(list)
    for k in range(len(spans)):
        parts[root(k)].append(k)
    own = {s[0] for s in spans}
    outside = {ref for ident, refs, _, _, t in region.lines if ident not in own and ("highway" in t or "railway" in t) for ref in refs}
    water = sp.STRtree(wet) if wet else None
    others = sp.STRtree([s[1] for s in spans]) if spans else None
    done, hung = {}, []
    for members in parts.values():
        lines = [spans[k][1] for k in members]
        if max(l.length for l in lines) < 60 or sum(l.length for l in lines) < 170 or any(region.military.intersects(l) for l in lines):
            continue
        spots, nodes, pairs, pieces = [], {}, [], []
        for k in members:
            ident, line, look, width, two_way, refs, tags = spans[k]
            n = max(1, round(line.length / 40))
            row = []
            for m in range(n + 1):
                key = refs[0] if m == 0 else refs[-1] if m == n else (ident, m)
                if key not in nodes:
                    nodes[key] = len(spots)
                    spots.append(line.interpolate(m / n, normalized=True).coords[0])
                row.append(nodes[key])
            pairs += zip(row[:-1], row[1:])
            pieces.append((k, row))
        spots = np.array(spots)
        lonlat = region.lonlat(spots)
        ground = region.ground.at(lonlat[:, 0], lonlat[:, 1])
        met = np.bincount(np.array(pairs).ravel(), minlength=len(spots))
        ends = np.zeros(len(spots), bool)
        for key, m in nodes.items():
            ends[m] = not isinstance(key, tuple) and (key in outside or met[m] < 2)
        if not ends.any():
            continue
        # How far it is to the nearest end, along the deck: so high can a ramp have climbed.
        steps = np.hypot(*(spots[[a for a, _ in pairs]] - spots[[b for _, b in pairs]]).T)
        away = np.where(ends, 0., 1e9)
        for _ in range(len(spots)):
            before = away.copy()
            for (a, b), step in zip(pairs, steps):
                away[a], away[b] = min(away[a], away[b] + step), min(away[b], away[a] + step)
            if (before == away).all():
                break
        need = np.full(len(spots), 5.8)
        for k, row in pieces:
            ident, line, look, width, two_way, refs, tags = spans[k]
            if layer(tags) > 1:
                for m in row:
                    near = others.query(Point(spots[m]), predicate="dwithin", distance=24)
                    if any(layer(spans[q][6]) < layer(tags) for q in near):
                        need[m] = max(need[m], 5.8 * min(3, layer(tags)))
            for q in water.query(line, predicate="intersects") if water is not None else ():
                over = line.intersection(wet[q])
                run = max((g for g in sp.get_parts(over)), key=lambda g: g.length)
                over_ships = run.length > SHIPPING and look == 2
                need[row] = np.maximum(need[row], np.where(sp.distance(wet[q], sp.points(spots[row])) < 25,
                                                           55 if over_ships else 9 if run.length > 250 else 6, 0))
                if over_ships:
                    hung.append((ident, line, *sorted(line.project(Point(run.coords[m])) for m in (0, -1)), width))
        climb = min(STEEPEST[spans[k][2]] for k in members)
        least = ground + .25 + np.minimum(need, np.maximum(0, away - 12) * climb)
        level = taut(ground + .25, np.where(ends, ground + .25, least), ends, pairs)
        up = np.maximum(level - ground, .25)
        if up.max() < 2.4:
            continue
        stood = set()
        for k, row in pieces:
            ident, line, look, width, two_way, refs, tags = spans[k]
            done[ident] = (line, np.linspace(0, line.length, len(row)), up[row])
            for a, b in zip(row[:-1], row[1:]):
                d = spots[b] - spots[a]
                if region.deck_area.intersects(LineString([spots[a], spots[b]])):
                    continue
                more = 4 * two_way
                if look == 3:  # no wall towards a track beside it
                    aside = np.array([-d[1], d[0]]) / max(1e-6, np.hypot(*d)) * 4.3
                    for bit, way in ((4, aside), (8, -aside)):
                        beside = others.query(Point((spots[a] + spots[b]) / 2 + way), predicate="dwithin", distance=1.5)
                        more |= bit if any(q != k and spans[q][2] == 3 for q in beside) else 0
                region.thing("deck", *spots[a], heading(*d), float(np.hypot(*d)), width, (0, float(up[a]), float(up[b])), look + more, float(up[a]))
                if a not in stood and up[a] > 1.9 and need[a] < 50:
                    stood.add(a)
                    region.thing("pier", *spots[a], heading(*d), float(up[a]) + .6, max(1.4, width * (.72 if up[a] < 14 else .5)), 0, 1, float(up[a]) - 1.4)
    suspended(region, hung, done)
    return done


def suspended(region, hung, done):
    """Towers and cables of a bridge that ships pass under. Both carriageways hang between the same towers."""
    taken = set()
    for ident, line, a, b, width in hung:
        if ident in taken or ident not in done:
            continue
        taken.add(ident)
        middle, side = line.interpolate((a + b) / 2), None
        for other, beside, c, d, wide in hung:
            if other not in taken and beside.distance(middle) < 45:
                side = beside
                taken.add(other)
                break

        def on(s):
            p = np.asarray(line.interpolate(s).coords[0])
            if side is not None:
                p = (p + np.asarray(side.interpolate(side.project(Point(p))).coords[0])) / 2
            return p
        a, b = max(60., a - 45), min(line.length - 60, b + 45)
        gap = 0 if side is None else line.interpolate((a + b) / 2).distance(side)
        across, up = gap + width + 3, done[ident]
        high = lambda s: float(np.interp(s, up[1], up[2]))
        foot = [on(a), on(b)]
        z = [float(region.ground.at(*region.lonlat([p])[0][:, None])[0]) for p in foot]
        d = foot[1] - foot[0]
        span = float(np.hypot(*d))
        rise = span / 9.5 + 4
        top = [high(a) + rise, high(b) + rise]
        for p, t in zip(foot, top):
            region.thing("tower", *p, heading(*d), t, across)
        region.thing("cable", *foot[0], heading(*d), span, across, (0, top[0], top[1]), 0, top[0])
        for p, t, s, way in ((foot[0], top[0], a, -1), (foot[1], top[1], b, 1)):
            end = min(max(s + way * span * .3, 10), line.length - 10)
            q = on(end)
            back = q - p
            if np.hypot(*back) > 60:
                region.thing("cable", *p, heading(*back), float(np.hypot(*back)), across, (0, t, high(end) + 1), 1, t)
        print("  hung", ident, round(span), "m between the towers", [round(v) for v in top], region.lonlat([foot[0]])[0].round(4).tolist())


def waters(region):
    wet = [p for _, p, t in region.areas if t.get("natural") == "water" and t.get("water") not in ("fountain", "wastewater", "basin")]
    return wet + [line.buffer(4) for _, _, _, line, t in region.lines if t.get("waterway") in ("river", "stream", "canal") and not under(t)]


def raise_long(region, roads):
    """The long bridges of Ulsan's roads and railways. The capital's stand in the provider's city model already."""
    long = [(ident, line, 2, width + (4.4 if road.rank > 0 else 1.2), 0 if road.one_way else 1, refs, tags)
            for ident, refs, _, line, tags, road, width, _ in roads if bridge(tags) and not under(tags)]
    long += [(ident, line, 3, 4.4, 0, refs, tags) for ident, refs, _, line, tags in region.lines
             if tags.get("railway") == "rail" and bridge(tags) and not under(tags)]
    region.raised = viaducts(region, long, waters(region) + open_water(region))


def height_on(region, ident, along):
    """How high a way runs over the ground at that many metres along it."""
    way = region.raised.get(ident)
    return 0. if way is None else float(np.interp(along, way[1], way[2]))


def bridges(region, roads):
    """Decks on piers where the photograph has a bridge flat on the water: foot bridges everywhere, in Ulsan those of roads
    that are too short for raise_long() too."""
    wet = waters(region)
    if not wet:
        return
    water = sp.STRtree(wet)
    decked = [line for _, _, _, line, t in region.lines if bridge(t) and (t.get("highway") in PAVED_CLASSES or "railway" in t)]
    beside = sp.STRtree(decked) if decked else None
    spans = []
    for ident, _, _, line, tags in region.lines:
        if tags.get("highway") in FOOTWAYS and bridge(tags) and not under(tags) and 9 < line.length < 420:
            middle = line.interpolate(.5, normalized=True)
            if beside is None or not beside.query(middle.buffer(14), predicate="intersects").size:
                spans.append((ident, line, 1 if line.length < 90 and chance(ident, 3) < .4 else 0, number(tags.get("width"), 1.6, 8, 3.2), 0))
    if region.name == "ulsan":
        spans += [(ident, line, 2, width + (4.4 if road.rank > 0 else 1.2), 0 if road.one_way else 1)
                  for ident, _, _, line, tags, road, width, _ in roads
                  if ident not in region.raised and bridge(tags) and not under(tags) and 9 < line.length < 1500]
    for ident, line, look, width, two_way in spans:
        if not water.query(line, predicate="intersects").size or region.deck_area.intersects(line.buffer(width)) or region.military.intersects(line):
            continue
        length, step = line.length, 40 if look == 2 else 16
        n = max(1, math.ceil(length / step))
        at = np.array([line.interpolate(length * k / n).coords[0] for k in range(n + 1)])
        lonlat = region.lonlat(at)
        ground = region.ground.at(lonlat[:, 0], lonlat[:, 1])
        t = np.linspace(0, 1, n + 1)
        level = ground[0] + (ground[-1] - ground[0]) * t + .25
        arch = 4 * t * (1 - t)
        # Clear of what is below, and a little higher in the middle.
        lift = max(min(1.4, .012 * length) if look < 2 else min(1.1, .004 * length),
                   float(np.max(np.where(arch > .3, (ground + (3.2 if look == 2 else 1.5) - level) / np.maximum(arch, .3), 0))))
        if lift > 9:
            continue
        level = level + arch * lift
        up = level - ground
        for k in range(n):
            d = at[k + 1] - at[k]
            region.thing("deck", *at[k], heading(*d), float(np.hypot(*d)), width, (0, float(up[k]), float(up[k + 1])), look + 4 * two_way, float(up[k]))
            if k and up[k] > 1.6:
                region.thing("pier", *at[k], heading(*d), float(up[k]) + .6, max(1.2, width * .72), 0, 1 if look == 2 else 0, float(up[k]) - (1.4 if look == 2 else .5))


def rails(region):
    masts, tracks = [], []
    for ident, refs, xy, line, tags in region.lines:
        kind = tags.get("railway")
        if kind not in ("rail", "subway", "light_rail", "narrow_gauge") or under(tags):
            continue
        up = bridge(tags) or (layer(tags) > 0 and tags.get("embankment") != "yes")
        if up and ident not in region.raised:
            # The provider has the capital's viaducts as models; the ground below them is not a railway.
            continue
        yard = tags.get("service") in ("yard", "siding", "spur")
        if not up:
            region.shape("rail", line, 3.4 if yard else 4.4, style=1 if yard else 0)
            tracks.append((ident, line, tags, yard))
        wired = tags.get("electrified") in ("contact_line", "yes") or (kind == "rail" and tags.get("electrified") is None and not yard)
        if wired:
            masts.append((ident, xy, line))
    # One mast serves the tracks beside it: keep a mast only where no other stands within 9 m across.
    taken = defaultdict(list)
    tree = sp.STRtree([m[2] for m in masts]) if masts else None
    for ident, xy, line in masts:
        spots, off = runs(xy, 50, 25), 2.1 if ident in region.raised else 3.
        for n, (x, y, dx, dy, s) in enumerate(spots):
            for side in (1, -1):
                p = np.array([x - dy * off * side, y + dx * off * side])
                cell = (int(p[0] // 12), int(p[1] // 12))
                if tree.query(Point(p).buffer(1.7), predicate="intersects").size:
                    continue
                if any(np.hypot(*(p - q)) < 26 for i in range(-3, 4) for j in range(-3, 4) for q in taken[cell[0] + i, cell[1] + j]):
                    continue
                if region.clear_of_buildings([Point(p).buffer(.6)])[0]:
                    taken[cell].append(p)
                    region.thing("railmast", *p, heading(dy * side, -dx * side), 7.6, off, up=height_on(region, ident, s))
                break
        for (x, y, dx, dy, s), (ex, ey, *_) in zip(spots[:-1], spots[1:]):
            if ident in region.raised:
                a, b = height_on(region, ident, s), height_on(region, ident, s + 50)
                region.thing("railwire", x, y, heading(ex - x, ey - y), math.hypot(ex - x, ey - y), 5.2, (0, a, b), 0, a)
            else:
                region.thing("railwire", x, y, heading(ex - x, ey - y), math.hypot(ex - x, ey - y), 5.2, None)
    for ident, polygon, tags in region.areas:
        if tags.get("railway") == "platform" and not under(tags) and layer(tags) == 0 and polygon.area > 60:
            c, a, n, w = frame_of(polygon)
            region.shape("concrete", polygon, style=1)
            if n > 40 and w < 16:
                region.thing("canopy", *c, heading(*a), n * .82, max(3.2, w * .9), 0, 0)
    trains(region, tracks)


# The colour a line's trains wear (LIVERY in places_parts.js has them in this order), by what its tracks are called.
LINE_NAMES = ("경인|경부|1호선", "2호선", "3호선|일산선", "4호선|과천선|안산선", "5호선", "6호선", "7호선", "8호선|별내선", "9호선", "경의|중앙|경원|경춘",
              "분당|수인", "신분당", "인천 *1호선|인천 도시철도 1호선|공항", "인천 *2호선|인천 도시철도 2호선")
METRO, METRO_CAB, EXPRESS, EXPRESS_CAB, TANKER, HOPPER, FLAT, ENGINE = range(8)


class Rakes:
    """Trains standing on tracks, car by car, never two in the same place and never inside a building."""

    def __init__(self, region):
        self.region, self.held = region, defaultdict(list)

    def car(self, line, at, length, width):
        """Middle, heading and outline of a car whose bogies stand on the line."""
        a, b = (np.asarray(line.interpolate(at + s * length * .36).coords[0]) for s in (-1, 1))
        d = (b - a) / max(1e-6, np.hypot(*(b - a)))
        return (a + b) / 2, d, rectangle((a + b) / 2, d, length, width)

    def free(self, middle, outline):
        i, j = int(middle[0] // 25), int(middle[1] // 25)
        return not any(outline.intersects(o) for x in (-1, 0, 1) for y in (-1, 0, 1) for o in self.held[i + x, j + y])

    def put(self, line, start, cars, colour):
        """`cars` from `start` metres along the line: (kind, length, faces back)."""
        region, at = self.region, start
        for kind, length, back in cars:
            middle, way, outline = self.car(line, at + length / 2, length, 3.3)
            at += length + .7
            if not self.free(middle, outline) or region.deck_area.intersects(outline) or not region.clear_of_buildings([outline])[0]:
                continue
            self.held[int(middle[0] // 25), int(middle[1] // 25)].append(outline)
            region.thing("train", *middle, heading(*(-way if back else way)), length, 2.95 if kind in (EXPRESS, EXPRESS_CAB) else 3.12, 0,
                         kind | colour << 4, .35)


def rake_of(kind, count, ident):
    """The cars of a train, first to last."""
    if kind == "metro":
        return [(METRO_CAB, 20., True)] + [(METRO, 19.5, False)] * (count - 2) + [(METRO_CAB, 20., False)]
    if kind == "express":
        return [(EXPRESS_CAB, 22.5, True)] + [(EXPRESS, 18.7, False)] * (count - 2) + [(EXPRESS_CAB, 22.5, False)]
    wagon, long = ((TANKER, 14.5), (HOPPER, 13.8), (FLAT, 13.9), (FLAT, 13.9))[int(chance(ident, 31) * 4)]
    return ([(ENGINE, 19.5, True)] if chance(ident, 32) < .5 else []) + [(wagon, long, False)] * (count - 1)


def trains(region, tracks):
    """In yards and sidings, and here and there at a platform. Out on the line none stands."""
    rakes = Rakes(region)
    named = [(line, tags) for _, line, tags, _ in tracks if tags.get("name") or tags.get("ref")]
    names = sp.STRtree([n[0] for n in named]) if named else None

    def look(line, tags):
        words = " ".join(tags.get(k, "") for k in ("name", "ref", "network", "operator"))
        if not any(re.search(pattern, words) for pattern in LINE_NAMES) and names is not None:
            near = names.query_nearest(line, max_distance=900)
            words += " " + " ".join(named[k][1].get("name", "") for k in near[:3])
        colour = next((k for k, pattern in enumerate(LINE_NAMES) if re.search(pattern, words)), None)
        # A yard without a name keeps to one kind of train.
        middle = line.centroid
        cell = (int(middle.x // 1500), int(middle.y // 1500))
        if colour is None:
            colour = int(chance(*cell, 41) * 10)
        if tags.get("railway") in ("subway", "light_rail"):
            return "metro", colour
        if re.search("고속|KTX|SRT", words):
            return "express", 14
        if re.search("화물|컨테이너|항만|부두|석탄|양회|시멘트|산업|공단|인입|전용", words) or tags.get("usage") == "industrial":
            return "goods", (15, 14, 0)[int(chance(*cell, 42) * 3)]
        r = chance(*cell, 43)
        return ("metro", colour) if r < .5 else ("goods", (15, 14, 0)[int(chance(*cell, 42) * 3)]) if r < .85 else ("express", 14)
    for ident, line, tags, yard in tracks:
        if not yard or tags.get("service") not in ("yard", "siding") or line.length < 62 or chance(ident, 21) > .56:
            continue
        kind, colour = look(line, tags)
        long = {"metro": 20.2, "express": 19.6, "goods": 14.8}[kind]
        most = int((line.length - 24) / long)
        count = min(most, {"metro": (4, 6, 8, 10, 10), "express": (8, 10, 10, 18, 20), "goods": (5, 9, 12, 16, 22)}[kind][int(chance(ident, 22) * 5)])
        if count < (4 if kind != "goods" else 2):
            continue
        cars = rake_of(kind, count, ident)
        spare = line.length - sum(c[1] + .7 for c in cars)
        rakes.put(line, max(6., spare * (.15 + .7 * chance(ident, 23))), cars, colour)
    main = [(ident, line, tags) for ident, line, tags, yard in tracks if not yard]
    if not main:
        return
    tree = sp.STRtree([m[1] for m in main])
    for ident, polygon, tags in region.areas:
        if tags.get("railway") != "platform" or under(tags) or layer(tags) != 0 or polygon.area < 200:
            continue
        centre, axis, long, wide = frame_of(polygon)
        if long < 60:
            continue
        for k in sorted(tree.query(polygon, predicate="dwithin", distance=3.2)):
            if chance(ident, int(k), 24) > .34:
                continue
            _, line, own = main[k]
            kind, colour = look(line, own)
            cars = rake_of("metro" if kind == "goods" else kind, max(4, min(20 if kind == "express" else 10, int(long / 19.8))), ident)
            whole = sum(c[1] + .7 for c in cars)
            start = line.project(Point(centre)) - whole / 2
            if start > 0 and start + whole < line.length:
                rakes.put(line, start, cars, colour)


# The aerial photograph is painted over at the two big airports, beyond what the map calls the airport too. Traced from it:
# all that nothing else covers in there is grass. Elsewhere (Ulsan) the photograph shows the airport itself.
PAINTED_OVER = (
    # Incheon
    (
        (126.39153, 37.47799), (126.39187, 37.47915), (126.39316, 37.48031), (126.39530, 37.48167), (126.39959, 37.48378),
        (126.40388, 37.48596), (126.40818, 37.48821), (126.41247, 37.49052), (126.41461, 37.49189), (126.41693, 37.49270),
        (126.41865, 37.49298), (126.41976, 37.49379), (126.42148, 37.49468), (126.42534, 37.49515), (126.42963, 37.49549),
        (126.43393, 37.49584), (126.43822, 37.49618), (126.44122, 37.49631), (126.44277, 37.49590), (126.44680, 37.49441),
        (126.45023, 37.49311), (126.45238, 37.49243), (126.45452, 37.49277), (126.45538, 37.49257), (126.45667, 37.49175),
        (126.45813, 37.49032), (126.46053, 37.48732), (126.46397, 37.48358), (126.46611, 37.48119), (126.46826, 37.47867),
        (126.47083, 37.47574), (126.47298, 37.47336), (126.47512, 37.47077), (126.47770, 37.46811), (126.47985, 37.46566),
        (126.48182, 37.46348), (126.48216, 37.46280), (126.48113, 37.46137), (126.48070, 37.46008), (126.47873, 37.45871),
        (126.47856, 37.45824), (126.48027, 37.45667), (126.47770, 37.45571), (126.47598, 37.45490), (126.47255, 37.45319),
        (126.47169, 37.45333), (126.46894, 37.45183), (126.47195, 37.44863), (126.46766, 37.44631), (126.46491, 37.44945),
        (126.46105, 37.44747), (126.45796, 37.44829), (126.45538, 37.44897), (126.45452, 37.44938), (126.45238, 37.44904),
        (126.45066, 37.44815), (126.44980, 37.44679), (126.44963, 37.44543), (126.44946, 37.44120), (126.44852, 37.44066),
        (126.44646, 37.43882), (126.44929, 37.43554), (126.44852, 37.43507), (126.44680, 37.43384), (126.44508, 37.43309),
        (126.44294, 37.43275), (126.44122, 37.43316), (126.43993, 37.43398), (126.43882, 37.43520), (126.43650, 37.43793),
        (126.43435, 37.44052), (126.43221, 37.44304), (126.43006, 37.44543), (126.42749, 37.44815), (126.42448, 37.45101),
        (126.42105, 37.45333), (126.41933, 37.45497), (126.41719, 37.45701), (126.41418, 37.45905), (126.41161, 37.46123),
        (126.40946, 37.46246), (126.40732, 37.46287), (126.40388, 37.46362), (126.40217, 37.46416), (126.40114, 37.46505),
        (126.39959, 37.46689), (126.39788, 37.46845), (126.39616, 37.46961), (126.39487, 37.47132), (126.39316, 37.47370),
        (126.39187, 37.47574), (126.39153, 37.47677),
    ),
    # Gimpo, the corner outside the mapped airport
    (
        (126.78085, 37.56145), (126.78643, 37.55737), (126.78514, 37.55601), (126.78386, 37.55655), (126.78240, 37.55778),
        (126.78145, 37.55921),
    ),
)


# Both airports as a whole, for whoever reads the photograph there: nothing in it is a tree or a house.
AIRFIELDS = (PAINTED_OVER[0], (
    (126.7768, 37.5754), (126.7703, 37.5703), (126.7815, 37.5601), (126.7858, 37.5562), (126.7878, 37.5521),
    (126.7898, 37.5524), (126.7949, 37.5479), (126.8001, 37.5452), (126.8032, 37.5427), (126.8092, 37.5430),
    (126.8123, 37.5446), (126.8162, 37.5491), (126.8052, 37.5573), (126.7963, 37.5614), (126.8005, 37.5652),
    (126.8037, 37.5687), (126.8033, 37.5710), (126.8013, 37.5730), (126.7920, 37.5658), (126.7893, 37.5657)))


def airports(region):
    fields = [(i, p, t) for i, p, t in region.areas if t.get("aeroway") == "aerodrome" and t.get("military") is None
              and "공군" not in t.get("name", "") and p.area > 2e5]
    if not fields:
        return
    traced = [Polygon(region.local(ring)).buffer(0) for ring in PAINTED_OVER]
    tinted = [p for _, p, _ in fields if not any(p.intersects(t) for t in traced)]
    fields = [p for _, p, _ in fields if any(p.intersects(t) for t in traced)]
    if fields:
        lawn = sp.union_all(fields)
        covered = sp.union_all([lawn, *traced]).difference(region.military)
        rough = covered.difference(lawn)
        axis = max((line for _, _, _, line, tags in region.lines if tags.get("aeroway") == "runway"), key=lambda line: line.length)
        turn = heading(*np.subtract(axis.coords[-1], axis.coords[0]))
        for p in clean(rough):
            region.shape("grass", p, turn, style=2)
        for p in clean(lawn.difference(region.military)):
            region.shape("grass", p, turn, style=1)
        houses = [p for _, p, tags in region.areas if p.intersects(covered) and tags.get("aeroway") in ("terminal", "hangar")]
        if region.building_tree is not None:
            houses += [p for p in region.buildings[region.building_tree.query(covered, predicate="intersects")] if p.area > 60]
        for p in clean(sp.union_all(houses).buffer(11, join_style="mitre").buffer(-4, join_style="mitre").intersection(covered)) if houses else ():
            region.shape("concrete", p, style=2)
    else:
        covered = Polygon()
    for field in tinted:
        # Shown, but washed in sea green: only its pavements are laid anew, with the mown ground beside them.
        hard = [p for _, p, tags in region.areas if tags.get("aeroway") == "apron" and p.intersects(field)]
        hard += [line.buffer(30 if tags["aeroway"] == "runway" else 12) for _, _, _, line, tags in region.lines
                 if tags.get("aeroway") in ("runway", "taxiway", "taxilane") and line.intersects(field)]
        houses = [p.buffer(12) for _, p, tags in region.areas if tags.get("aeroway") in ("terminal", "hangar") and p.intersects(field)]
        axis = max((line for _, _, _, line, tags in region.lines if tags.get("aeroway") == "runway" and line.intersects(field)), key=lambda line: line.length)
        verge = sp.union_all(hard).buffer(70).buffer(-34).difference(sp.union_all(houses)).intersection(field.buffer(-6)).difference(region.military)
        for p in clean(verge):
            region.shape("grass", p, heading(*np.subtract(axis.coords[-1], axis.coords[0])), style=3)
        covered = covered.union(field)
    # Where an aircraft can stand. Some stands of the map lie beyond the aprons it draws: on grass they would look lost.
    floor = sp.union_all([p for _, p, tags in region.areas if tags.get("aeroway") in ("apron", "taxiway", "taxilane")
                          and covered.intersects(p) and region.military.disjoint(p)] or [Polygon()])
    around = floor.buffer(6)
    aprons = sp.union_all([p for _, p, tags in region.areas if tags.get("aeroway") == "apron" and covered.intersects(p)] or [Polygon()])
    sp.prepare(aprons)
    for ident, polygon, tags in region.areas:
        kind = tags.get("aeroway")
        if not kind or not covered.intersects(polygon):
            continue
        if kind in ("apron",) and region.military.disjoint(polygon):
            region.shape("apron", polygon, heading(*frame_of(polygon)[1]))
        elif kind in ("taxiway", "taxilane") and region.military.disjoint(polygon):
            region.shape("asphalt", polygon, style=2)
        elif kind == "helipad" and region.deck_area.disjoint(polygon):
            c, a, n, w = frame_of(polygon)
            region.shape("helipad", None, *c, heading(*a), min(n, w), 0, 0)
    for ident, refs, xy, line, tags in region.lines:
        kind = tags.get("aeroway")
        if not kind or tags.get("area") == "yes" or not region.military.disjoint(line):
            continue
        if kind != "parking_position" and not covered.intersects(line):
            continue
        if kind == "runway" and tags.get("runway", "") not in ("displaced_threshold", "blast_pad") and line.length > 600:
            d = xy[-1] - xy[0]
            n = np.hypot(*d)
            low, _, high = tags.get("ref", "").partition("/")
            code = []
            for ref in (low, high):
                digits = "".join(ch for ch in ref if ch.isdigit())
                code.append(int(digits or 0) + 64 * (1 + "LCR".index(ref[-1]) if ref and ref[-1] in "LCR" else 0))
            width = number(tags.get("width"), 25, 80, 60 if n > 3400 else 45)
            region.shape("runway", LineString([xy[0], xy[-1]]), width, code[0], code[1])
            runway_lights(region, xy[0], xy[-1], width)
        elif kind in ("taxiway", "taxilane"):
            if kind == "taxiway":
                # Down the middle of a taxiway, one by one, since it bends. Across the aprons only paint leads the way.
                for spot in (line.interpolate(k) for k in np.arange(20, line.length, 45)):
                    if aprons.disjoint(spot):
                        region.thing("lights", spot.x, spot.y, 0, 40, 40, 0, 2, .2)
            region.shape("taxi", line, number(tags.get("width"), 7, 60, 23 if kind == "taxiway" else 15), style=1 if kind == "taxilane" else 0)
        elif kind == "parking_position" and around.intersection(line).length > .6 * line.length:
            region.shape("stand", line, .3)
    parked_airliners(region, covered, floor)


def runway_lights(region, start, end, width):
    """White along both edges and the middle, green across the ends, in rows of a few hundred metres."""
    along = (end - start) / np.hypot(*(end - start))
    left = np.array([-along[1], along[0]])

    def row(a, b, gap, variant):
        n, way = np.hypot(*(b - a)), (b - a) / np.hypot(*(b - a))
        step = gap * max(1, int(240 // gap))
        for k in np.arange(0, n - gap * .5, step):
            region.thing("lights", *(a + way * k), heading(*way), min(step, n - k), gap, None, variant, .3)
    for side in (-1, 1):
        row(start + left * side * (width / 2 + 1.5), end + left * side * (width / 2 + 1.5), 60, 0)
    row(start + along * 15, end, 30, 0)
    for end_ in (start - along * 2, end + along * 2):
        row(end_ - left * width / 2, end_ + left * width / 2, 3, 2)


def parked_airliners(region, covered, floor):
    """An aircraft on most stands. The map gives stands as lines or as points, and leaves some aprons without any."""
    taxi = [line for _, _, _, line, tags in region.lines if tags.get("aeroway") in ("taxiway", "taxilane")]
    if not taxi:
        return
    tree, planes = sp.STRtree(taxi), []

    def park(x, y, dx, dy, size, key, share):
        spot = Point(x, y)
        if chance(key, 8) >= share or any(math.hypot(x - a, y - b) < (39 if size + other == 0 else 60) for a, b, other in planes):
            return
        if not region.clear_of_buildings([spot.buffer(15)])[0] or region.deck_area.distance(spot) < 30 or not floor.contains(spot.buffer(11)):
            return
        planes.append((x, y, size))
        region.thing("airliner", x, y, heading(dx, dy), 0, 0, 0, size)

    def way_off(point):
        return taxi[tree.nearest(Point(point))].distance(Point(point))

    for ident, _, xy, line, tags in region.lines:
        if tags.get("aeroway") == "parking_position" and len(xy) > 1 and line.length > 12:
            # The end that touches a taxiway is where the aircraft came in.
            way = xy if way_off(xy[-1]) >= way_off(xy[0]) else xy[::-1]
            d = (way[-1] - way[-2]) / max(1e-6, np.hypot(*(way[-1] - way[-2])))
            size = 0 if chance(ident, 9) < .62 else 1
            park(*(way[-1] - d * (19 if size == 0 else 32)), *d, size, ident, .74)
    marked = []
    for ident, at, tags in region.points:
        if tags.get("aeroway") != "parking_position":
            continue
        marked.append(Point(at))
        line = taxi[tree.nearest(Point(at))]
        ends = np.asarray(line.coords)
        tail, tip = (ends[-2], ends[-1]) if np.hypot(*(ends[-1] - at)) < np.hypot(*(ends[0] - at)) else (ends[1], ends[0])
        near = np.asarray(line.interpolate(line.project(Point(at))).coords[0])
        d = tip - tail if np.hypot(*(tip - at)) < 24 else np.asarray(at) - near
        if np.hypot(*d) < .5:
            d = tip - tail
        park(*(at - d / max(1e-6, np.hypot(*d)) * 12), *d, 0, ident, .74)
    for ident, polygon, tags in region.areas:
        if tags.get("aeroway") != "apron" or not covered.intersects(polygon) or any(polygon.contains(p) for p in marked):
            continue
        for k in sorted(tree.query(polygon, predicate="intersects")):
            line = taxi[k]
            xy = np.asarray(line.coords)
            d = xy[-1] - xy[0]
            if 55 < line.length < 170 and np.hypot(*d) > .8 * line.length and polygon.contains(line.centroid.buffer(18)):
                park(*np.asarray(line.interpolate(.5, normalized=True).coords[0]), *d, 0, int(abs(xy[0][0]) * 8), .62)


def power(region):
    towers = {ident for ident, _, tags in region.points if tags.get("power") == "tower"}
    tall = {}
    for ident, refs, xy, line, tags in region.lines:
        if tags.get("power") != "line" or under(tags):
            continue
        volts = number(tags.get("voltage"), 1000, 1e6, 154000)
        height = 62. if volts > 300000 else 42. if volts > 100000 else 28.
        spots = [i for i, ref in enumerate(refs) if ref in towers or i in (0, len(refs) - 1)]
        for a, i in enumerate(spots):
            before, after = xy[spots[max(0, a - 1)]], xy[spots[min(len(spots) - 1, a + 1)]]
            d = after - before
            h = height * (.86 + .3 * chance(refs[i], 1))
            if refs[i] not in tall:
                tall[refs[i]] = h
                if region.deck_area.distance(Point(xy[i])) > 430:
                    region.thing("pylon", *xy[i], heading(*d), h, h * .27)
        for i, j in zip(spots[:-1], spots[1:]):
            d = xy[j] - xy[i]
            n = np.hypot(*d)
            # Nobody would fly from beside a line: round a vertiport it has gone underground.
            if 30 < n < 1100 and region.deck_area.distance(LineString([xy[i], xy[j]])) > 450:
                region.thing("span", *xy[i], heading(*d), n, tall[refs[i]], ("pylon", tall[refs[i]], tall[refs[j]]), 0)


def switchyards(region):
    """Substations under the open sky: gantries, switches and transformers for as many bays as there is room for."""
    for ident, polygon, tags in region.areas:
        if tags.get("power") != "substation" or "building" in tags or tags.get("location") in ("indoor", "underground") or not 1500 < polygon.area < 4e5:
            continue
        centre, axis, long, wide = frame_of(polygon)
        turn, inner = np.array([axis, (-axis[1], axis[0])]), polygon.buffer(-5).difference(region.deck_area.buffer(40))
        length, depth = (46., 34.) if number(tags.get("voltage"), 1000, 1e6, 154000) > 200000 else (30., 24.)
        bays = []
        for i in range(-int(long // length) - 1, int(long // length) + 2):
            for j in range(-int(wide // depth) - 1, int(wide // depth) + 2):
                at = centre + np.array([i * (length + 3), j * (depth + 5)]) @ turn
                if inner.contains(rectangle(at, axis, length, depth)):
                    bays.append((at, rectangle(at, axis, length + 2, depth + 2)))
        for (at, _), free in zip(bays, region.clear_of_buildings([b[1] for b in bays])):
            if free:
                region.thing("stack", *at, heading(*axis), length, depth, 0, 4)


def yards(region):
    """Works whose photograph the map service has painted over: their ground becomes plain concrete (places_photo.js)."""
    for rim, *holes in json.loads(Path(__file__).with_name("places_masked.json").read_text(encoding="utf8"))["areas"]:
        if abs(rim[0][0] - region.lon) < 1:
            polygon = Polygon(region.local(rim), [region.local(hole) for hole in holes]).buffer(0)
            region.yards += [p for p in clean(polygon.difference(region.military)) if not p.is_empty]
    if not region.yards:
        return
    # What was painted over goes on across the water's edge: the quay reaches the water, and off it the sea is the sea.
    round_them = sp.union_all([p.buffer(290, quad_segs=2) for p in region.yards])
    region.ponds = open_water(region, round_them)
    wet = sp.union_all([p for p in region.ponds if p.area > 3e4])
    outlined, region.yards = region.yards, []
    for p in outlined:
        off = p.buffer(280, quad_segs=2).intersection(wet).difference(region.military)
        if not off.is_empty:
            hem = p.buffer(34).intersection(off.buffer(34)).difference(region.military)
            p = p.union(hem).difference(wet).buffer(1).buffer(-1)
        region.yards += [part for part in clean(p) if part.area > 3e3]
    # Two works of one harbour share its water.
    for off in clean(sp.union_all([p.buffer(280, quad_segs=2) for p in region.yards]).intersection(wet).difference(region.military).simplify(1.5)):
        region.shape("basin", off)
    for p in region.yards:
        region.shape("concrete", p, style=3)


WORKS = (("power", "변전소|substation"), ("ships", "조선|중공업|미포|ship ?yard"), ("cars", "자동차|모터|모비스"), ("goods", "부두|항만|컨테이너|물류|보세|내항|북항|harbour|port"),
         ("process", "정유|화학|에너지|석유|오일|케미|가스|유화|S-OIL|제철|제강"))


def slabs(polygon):
    """A building's outline as rectangles along its longest side: the outline cut where it changes."""
    centre, axis, long, wide = frame_of(polygon)
    if polygon.area > .86 * long * wide:
        return [(centre, axis, long, wide)]
    turn = np.array([axis, (-axis[1], axis[0])])
    xy = (np.asarray(polygon.exterior.coords) - centre) @ turn.T
    flat, cuts = Polygon(xy).buffer(0), [xy[:, 0].min()]
    for x in np.sort(xy[:, 0]):
        if x - cuts[-1] > 3:
            cuts.append(x)
    found = []
    for a, b in zip(cuts[:-1], cuts[1:]):
        across = flat.intersection(LineString([((a + b) / 2, -9e3), ((a + b) / 2, 9e3)]))
        for piece in sp.get_parts(across) if not across.is_empty else ():
            low, high = piece.bounds[1], piece.bounds[3]
            if high - low < 3:
                continue
            if found and found[-1][1] == a and abs(found[-1][2] - low) < 2.5 and abs(found[-1][3] - high) < 2.5:
                found[-1][1] = b
            else:
                found.append([a, b, low, high])
    return [(np.array([(a + b) / 2, (c + d) / 2]) @ turn + centre, axis, b - a, d - c) for a, b, c, d in found]


def lot(region, at, axis, turn, long, wide, key):
    """Cars in rows on a piece of asphalt."""
    region.shape("asphalt", rectangle(at, axis, long + 4, wide + 4), style=2)
    stall, deep, rows = 2.5, 5., (0, 1, 3, 4) if wide > 26 else (0, 2)
    n = int(long // stall)
    for row in rows:
        up = (row + (.5 if row in (1, 4) else 0)) * 5.6 - wide / 2 + (1.2 if row > 1 else 0)
        if up + deep > wide / 2 + .5:
            continue
        corner = at + np.array([-n * stall / 2, up]) @ turn
        region.shape("bays", None, *corner, heading(*axis), n, stall, deep)
        for k in range(n):
            if chance(*key, row, k, 61) < .72:
                q = corner + np.array([(k + .5) * stall, deep / 2 + (chance(*key, row, k, 62) - .5) * .6]) @ turn
                region.cars.append((q[0], q[1], heading(*turn[1]) + (math.pi if chance(*key, row, k, 63) < .5 else 0), paint_mix(key[0] * 977 + key[1], row * 64 + k)))


def works(region):
    """The painted-over works again: the halls the map has there, and in their yards the kind of things such a yard is full
    of. What lies where is not known and not claimed; only streets, tracks and halls keep it to where it could be."""
    if not region.yards:
        return
    named = [(p, " ".join(str(t.get(k, "")) for k in ("name", "name:en", "operator", "industrial")), p.area) for _, p, t in region.areas
             if any(k in t for k in ("landuse", "man_made", "harbour", "power")) and ("name" in t or "operator" in t or "industrial" in t)]
    names = sp.STRtree([n[0] for n in named]) if named else None
    lines = [(line, t) for _, _, _, line, t in region.lines if ("highway" in t or "railway" in t) and not under(t)]
    open_ways = [line.buffer(9) for line, _ in lines]
    ways = sp.STRtree(open_ways)
    tanks = [p for _, p, t in region.areas if t.get("man_made") in ("storage_tank", "gasometer", "silo")]
    solid = tanks + [p for _, p, t in region.areas if t.get("natural") == "water" or t.get("leisure") in ("pitch", "park", "garden")
                     or t.get("landuse") in ("forest", "grass")]
    solid = sp.STRtree(solid) if solid else None
    for yard in region.yards:
        halls = []
        if region.building_tree is not None:
            for k in region.building_tree.query(yard, predicate="intersects"):
                outline, (ident, tags) = region.buildings[k], region.built[k]
                if outline.area < 60 or not yard.contains(outline.centroid):
                    continue
                size = math.sqrt(outline.area)
                height = number(tags.get("height"), 3, 90) or number(tags.get("building:levels"), 1, 30, 0) * 4.2
                height = height or min(34., 5.5 + size * .13 + 3 * chance(ident, 51))
                for middle, axis, long, wide in slabs(outline):
                    region.thing("hall", *middle, heading(*axis), long, wide, height, 1 if size > 170 else 0)
                halls.append(outline)
        if yard.area < 9e4 and not halls:
            continue
        own = [p for p in tanks if yard.contains(p.centroid)]
        crossing = [open_ways[k] for k in ways.query(yard, predicate="intersects")]
        # Tanks stand in basins of concrete with a low wall, several to a basin.
        beds = sp.union_all([p.envelope.buffer(6, join_style="mitre") for p in own]).buffer(4, join_style="mitre").buffer(-4, join_style="mitre") if own else Polygon()
        beds = beds.intersection(yard).difference(sp.union_all(crossing + [h.buffer(3) for h in halls]))
        for bed in clean(beds):
            if bed.area > 160:
                region.shape("concrete", bed.simplify(1), style=2)
                fence_round(region, bed.simplify(3), 1.2, 3)
        wet = sp.union_all([p.buffer(5) for p in region.ponds if p.intersects(yard)])
        kept = sp.union_all([h.buffer(12) for h in halls] + crossing + [beds.buffer(6), wet])
        inner = yard.buffer(-14).difference(kept).difference(region.deck_area.buffer(60))
        if inner.is_empty:
            continue
        # The grid of a yard lies along its largest hall, or along its own longest side.
        middle, axis, long, wide = frame_of(max(halls, key=lambda h: h.area) if halls else yard)
        turn = np.array([axis, (-axis[1], axis[0])])
        reach = max(math.dist(yard.bounds[:2], yard.bounds[2:]) / 2 + 80, 100)
        heart = np.asarray(yard.envelope.centroid.coords[0])
        step = (74., 46.)
        sp.prepare(inner)
        # Where the map has few ways of a works, lanes between its lots: two lots wide, three deep.
        if sum(line.intersection(yard).length for line, t in lines if line.intersects(yard)) < yard.area * .008:
            free = yard.buffer(-9).difference(sp.union_all([h.buffer(6) for h in halls] + [beds.buffer(3), wet])).difference(region.deck_area.buffer(60))
            for side, gap in ((0, step[0] * 2), (1, step[1] * 3)):
                for i in range(int(-reach // gap), int(reach // gap) + 1):
                    ends = np.array([[i * gap, -reach], [i * gap, reach]])
                    lane = LineString(heart + (ends if side == 0 else ends[:, ::-1]) @ turn).intersection(free)
                    for piece in sp.get_parts(lane) if not lane.is_empty else ():
                        if piece.length > 70:
                            region.shape("asphalt", piece.buffer(4.2, cap_style="flat"), style=2)
        for i in range(int(-reach // step[0]), int(reach // step[0]) + 1):
            for j in range(int(-reach // step[1]), int(reach // step[1]) + 1):
                at = heart + np.array([(i + .5) * step[0], (j + .5) * step[1]]) @ turn
                key = (int(at[0] // 8), int(at[1] // 8))
                if not inner.contains(Point(at)):
                    continue
                if (i + j) % 2 == 0 and inner.contains(Point(at + np.array([step[0] / 2 - 6, step[1] / 2 - 6]) @ turn)):
                    region.thing("mast", *(at + np.array([step[0] / 2 - 6, step[1] / 2 - 6]) @ turn), 0, 24. + 8 * chance(*key, 52))
                cell = rectangle(at, axis, step[0] - 14, step[1] - 12)
                if not inner.contains(cell) or solid is not None and solid.query(cell, predicate="intersects").size:
                    cell = rectangle(at, axis, 30, 16)
                    if not inner.contains(cell) or solid is not None and solid.query(cell, predicate="intersects").size:
                        continue
                    long, wide = 28., 13.
                else:
                    long, wide = step[0] - 16, step[1] - 16
                about = sorted((named[k][2], named[k][1]) for k in names.query(Point(at), predicate="intersects")) if names is not None else []
                kind = next((k for _, words in about for k, pattern in WORKS if re.search(pattern, words, re.I)),
                            "goods" if region.name == "capital" else "process" if own else "plain")
                if kind == "power":
                    continue
                # Things of a kind lie together: a coarse pattern says how full this corner is, a fine one what is in it.
                full = .55 * chance(key[0] // 28, key[1] // 28, 53) + .45 * chance(*key, 54)
                what, way = chance(*key, 55), heading(*axis)
                if full < {"ships": .34, "cars": .36, "goods": .34, "process": .36, "plain": .42}[kind]:
                    # What is left over: rough grass, a place for the cars of those who work there, or nothing but the floor.
                    if long > 40 and what < .30:
                        region.shape("soil", cell, style=2)
                    elif long > 40 and what < .52:
                        lot(region, at, axis, turn, long, wide, key)
                    elif long > 40 and what < .74:
                        region.shape("concrete", cell, style=2)
                    continue
                if kind == "goods":
                    region.shape("asphalt", rectangle(at, axis, long + 8, wide + 7), style=2)
                    region.thing("containers", *at, way, min(long, 50.4), int(wide / 2.6 * .5), 0, 1) if what < .72 else \
                        region.thing("stack", *at, way, long * .8, wide * .6, 0, 0)
                elif kind == "ships":
                    region.thing("stack", *at, way, long, wide * (.95 if what < .55 else .75), 0, 2 if what < .55 else 0 if what < .86 else 1)
                elif kind == "process":
                    region.shape("concrete", rectangle(at, axis, long + 6, wide + 6), style=2)
                    region.thing("stack", *at, way, long, wide, 0, 3) if what < .74 else region.thing("stack", *at, way, long * .6, wide * .6, 0, 1)
                elif kind == "plain":
                    region.thing("stack", *at, way, long * .9, wide * .8, 0, 0 if what < .6 else 1)
                elif long > 40:
                    region.shape("asphalt", rectangle(at, axis, long + 8, wide + 7), style=2)
                    for row in range(int(wide // 5.6)):
                        if row % 3 == 2:
                            continue
                        body = 16 if chance(*key, row, 56) < .45 else 0
                        for n in range(int(long // 2.7)):
                            if chance(*key, row, n, 57) < .93:
                                q = at + np.array([(n + .5) * 2.7 - long / 2, (row + .5) * 5.6 - wide / 2]) @ turn
                                region.cars.append((q[0], q[1], heading(*turn[1]), paint_mix(key[0] * 977 + key[1], row * 5 + n // 6) & 15 | body))
        region.count["yard"] += 1


def industry(region):
    seen = []

    def round_thing(kind, x, y, tags, d, h, variant=0):
        if any(abs(x - a) < 3 and abs(y - b) < 3 for a, b in seen):
            return
        seen.append((x, y))
        region.thing(kind, x, y, 0, h, d, 0, variant)
    for ident, polygon, tags in region.areas:
        kind = tags.get("man_made")
        c = polygon.centroid
        d = 2 * math.sqrt(polygon.area / math.pi)
        if kind in ("storage_tank", "silo", "gasometer", "water_tower") and 3 < d < 110:
            h = number(tags.get("height"), 2, 60, min(20, max(7, d * .45)) if kind != "silo" else max(12, d * 2.2))
            round_thing("tank", c.x, c.y, tags, d, h, int(chance(ident, 1) * 4))
        elif kind == "chimney" and d < 30:
            round_thing("chimney", c.x, c.y, tags, max(2.4, d), number(tags.get("height"), 10, 260, 70), int(chance(ident, 1) * 3))
    for ident, (x, y), tags in region.points:
        kind = tags.get("man_made")
        if kind == "chimney":
            h = number(tags.get("height"), 10, 260, 55 + 45 * chance(ident, 2))
            round_thing("chimney", x, y, tags, max(2.4, h * .055), h, int(chance(ident, 1) * 3))
        elif kind in ("storage_tank", "silo"):
            round_thing("tank", x, y, tags, 12, 11, int(chance(ident, 1) * 4))
        elif kind == "crane" and tags.get("crane:type", "") not in ("floor-mounted_crane", "travel_lift"):
            region.thing("portcrane", x, y, 0, 58 if "gantry" in tags.get("crane:type", "") or "portal" in tags.get("crane:type", "") else 44, 0)
    airfields = sp.union_all([Polygon(region.local(ring)).buffer(0) for ring in AIRFIELDS])
    for ident, polygon, tags in region.areas:
        if tags.get("landuse") == "construction" and 2500 < polygon.area < 400000:
            inner = polygon.buffer(-1.5)
            for p in clean(inner):
                if region.deck_area.disjoint(p):
                    fence_round(region, p.simplify(2), 4.2, 2)
            # No crane may stand beside a runway.
            cranes = min(5, int(polygon.area // 9000)) if airfields.disjoint(polygon) else 0
            for k in range(cranes):
                for attempt in range(6):
                    west, south, east, north = polygon.bounds
                    p = Point(west + (east - west) * chance(ident, k, attempt, 1), south + (north - south) * chance(ident, k, attempt, 2))
                    if inner.buffer(-9).contains(p) and region.clear_of_buildings([p.buffer(5)])[0] and region.deck_area.distance(p) > 260:
                        region.thing("towercrane", p.x, p.y, int(chance(ident, k, 3) * 65535), 48 + 34 * chance(ident, k, 4), 50.)
                        break
        elif tags.get("building") == "greenhouse" and 40 < polygon.area < 40000:
            glass_house(region, polygon)
        elif tags.get("landuse") == "greenhouse_horticulture" and 200 < polygon.area < 200000:
            if not any(t.get("building") == "greenhouse" and polygon.contains(p.centroid) for _, p, t in region.greenhouses(polygon)):
                centre, u, length, width = frame_of(polygon)
                v = np.array([-u[1], u[0]])
                inner = polygon.buffer(-1)
                for k in range(int(width // 8.2)):
                    row = LineString([centre - u * length + v * (-width / 2 + 4.6 + k * 8.2), centre + u * length + v * (-width / 2 + 4.6 + k * 8.2)])
                    for piece in sp.get_parts(row.intersection(inner)):
                        n = piece.length
                        if n > 14:
                            many = max(1, round(n / 90))
                            for m in range(many):
                                c = piece.interpolate((m + .5) / many, normalized=True)
                                region.thing("greenhouse", c.x, c.y, heading(*u), n / many - 2.5, 6.6)


def glass_house(region, polygon):
    centre, u, length, width = frame_of(polygon)
    v = np.array([-u[1], u[0]])
    bays = max(1, round(width / 7.5))
    for k in range(bays):
        c = centre + v * ((k + .5) / bays - .5) * width
        region.thing("greenhouse", *c, heading(*u), length, width / bays * .97)


def leisure(region):
    for ident, polygon, tags in region.areas:
        kind = tags.get("leisure")
        if under(tags) or not region.deck_area.disjoint(polygon):
            continue
        if kind == "playground" and 40 < polygon.area < 6000:
            region.shape("rubber", polygon, heading(*frame_of(polygon)[1]), style=int(chance(ident, 1) * 6))
            c = polygon.representative_point()
            region.thing("play", c.x, c.y, int(chance(ident, 2) * 65535), 0, 0, 0, int(chance(ident, 3) * 3))
        elif kind == "swimming_pool" and polygon.area > 60 and tags.get("location") != "indoor" and "building" not in tags:
            c, a, n, w = frame_of(polygon)
            region.shape("pool", polygon, heading(*a), style=1 if n > 22 else 0)
        elif kind == "track" and polygon.area > 200 and tags.get("sport", "running") in ("running", "athletics", "") :
            rings = list(polygon.interiors)
            if rings and polygon.area < 14000:
                inner = Polygon(max(rings, key=lambda r: Polygon(r).area))
                width = polygon.area / max(1., (polygon.exterior.length + inner.exterior.length) / 2)
                if 1.5 < width < 16:
                    line = LineString(inner.buffer(width / 2, quad_segs=12).exterior.coords)
                    region.shape("track", line, width, max(1, round(width / 1.22)), style=int(chance(ident, 3) * 8))
        elif kind == "golf_course" or tags.get("golf") == "driving_range":
            if polygon.area < 60000 and (tags.get("golf") == "driving_range" or "연습장" in tags.get("name", "")):
                region.shape("turf", polygon, heading(*frame_of(polygon)[1]), style=2)
                fence_round(region, polygon, 26., 1)


def small_things(region):
    """Benches and lamps along the paths of parks and river banks."""
    parks = [p for _, p, t in region.areas if t.get("leisure") in ("park", "garden") and p.area > 1500]
    if not parks:
        return
    tree = sp.STRtree(parks)
    for ident, refs, xy, line, tags in region.lines:
        if tags.get("highway") not in ("footway", "cycleway", "path", "pedestrian") or under(tags) or bridge(tags) or tags.get("footway") in ("sidewalk", "crossing"):
            continue
        if not tree.query(line, predicate="intersects").size:
            continue
        width = number(tags.get("width"), .8, 20, PATH[tags["highway"]][0])
        for n, (x, y, dx, dy, s) in enumerate(runs(xy, 27, 27 * chance(ident, 1))):
            side = 1 if n % 2 else -1
            p = np.array([x - dy * side * (width / 2 + .6), y + dx * side * (width / 2 + .6)])
            if not region.clear_of_buildings([Point(p).buffer(1)])[0] or not region.deck_area.disjoint(Point(p)):
                continue
            region.thing("lamp", *p, heading(dy * side, -dx * side), 4.4, .5, 0, 0)
            if n % 3 == 1:
                q = p + np.array([dx, dy]) * 4
                region.thing("bench", *q, heading(dy * side, -dx * side), 1.7, .5, 0, n % 2)


def water_things(region):
    for ident, refs, xy, line, tags in region.lines:
        if tags.get("man_made") == "pier" and tags.get("area") != "yes" and not under(tags) and line.length > 6:
            width = number(tags.get("width"), 1, 30, 3.)
            for p, q in zip(xy[:-1], xy[1:]):
                n = np.hypot(*(q - p))
                if n > 2:
                    region.thing("pontoon", *((p + q) / 2), heading(*(q - p)), n, width)
            for n, (x, y, dx, dy, s) in enumerate(runs(xy, 13, 7)):
                if chance(ident, n) < .5:
                    side = 1 if chance(ident, n, 2) < .5 else -1
                    region.thing("boat", x - dy * side * (width / 2 + 2.2), y + dx * side * (width / 2 + 2.2), heading(dx, dy), 9., 3., 0, 0)
    for ident, polygon, tags in region.areas:
        if tags.get("man_made") == "pier" and polygon.area > 25 and not under(tags):
            c, a, n, w = frame_of(polygon)
            if polygon.area > .6 * n * w:
                region.thing("pontoon", *c, heading(*a), n, w, 0, 1 if polygon.area > 500 else 0)


def _greenhouses(self, polygon):
    if not hasattr(self, "_glass"):
        self._glass = [(i, p, t) for i, p, t in self.areas if t.get("building") == "greenhouse"]
        self._glass_tree = sp.STRtree([g[1] for g in self._glass]) if self._glass else None
    return [self._glass[k] for k in self._glass_tree.query(polygon)] if self._glass_tree is not None else []


Region.greenhouses = _greenhouses


# Writing.
def parts_of(geometry):
    """Rings or lines of a geometry, each an array of points."""
    if geometry is None:
        return []
    if geometry.geom_type == "Polygon":
        return [np.asarray(geometry.exterior.coords)[:-1]] + [np.asarray(r.coords)[:-1] for r in geometry.interiors]
    if geometry.geom_type == "LineString":
        return [np.asarray(geometry.coords)]
    out = []
    for g in sp.get_parts(geometry):
        out += parts_of(g)
    return out


LINES = {SHAPE[k] for k in "path road mark rail track taxi stand".split()}
# From far above the photograph shows more than any map: only the airports it hides are wanted there.
FAR = {SHAPE[k] for k in "grass concrete asphalt soil apron runway taxi basin".split()}
WHOLE = {SHAPE["runway"]}  # never cut at a tile edge, so in quarter metres everywhere


# What a new town that is being built has swept away, though the map still has it.
SWEPT = ({SHAPE[k] for k in "grass turf rubber pool path paving asphalt mark cross bays pitch track court".split() if k in SHAPE},
         {THING[k] for k in "fence mast goal hoop net backstop lamp bench pergola bleacher canopy play gantry sign shelter".split()})


def keep_off(region):
    """Nothing at all is drawn on military ground and at the seat of the president. And where a whole new town is being built the map still has the pitches and
    the car parks of what stood there before, some of it closed ground as well."""
    towns = sp.union_all([p for _, p, t in region.areas if t.get("landuse") == "construction" and p.area > 4e5] + [Polygon()])
    before = len(region.shapes), len(region.things), len(region.cars)
    seat = sp.union_all([p for _, p, t in region.areas if t.get("government") == "yes" and t.get("landuse") == "civic_admin"] + [Polygon()])
    region.closed = region.military.union(seat).buffer(20).simplify(6)
    for ground, shapes, things in ((region.closed, None, None), (towns, *SWEPT)):
        if ground.is_empty:
            continue
        sp.prepare(ground)
        kept = []
        for kind, style, geometry, params in region.shapes:
            if shapes is None or kind in shapes:
                if geometry is None:
                    if ground.intersects(Point(params[0], params[1])):
                        continue
                elif ground.intersects(geometry):
                    geometry = geometry.difference(ground)
                    if geometry.is_empty:
                        continue
            kept.append((kind, style, geometry, params))
        region.shapes = kept
        region.things = [t for t in region.things if things is not None and t[0] not in things or not ground.intersects(Point(t[2], t[3]))]
        region.cars = [c for c in region.cars if not ground.intersects(Point(c[0], c[1]))]
    print(region.name, "kept off:", *(a - len(b) for a, b in zip(before, (region.shapes, region.things, region.cars))), "shapes, things, cars")


def bare(region):
    """Where the national register's houses are not to be raised. It goes on naming those that stood on a building site in the
    middle of the city (a whole new town is left out, for its villages stand until their turn comes), and the halls of a
    palace, a royal tomb or a great temple are no plain boxes."""
    return sp.union_all([p.simplify(6) for _, p, t in region.areas if p.area > 5000 and (
        t.get("landuse") in ("construction", "brownfield") and p.area < 4e5
        or "heritage" in t or t.get("historic") in ("castle", "palace", "yes", "ruins", "archaeological_site", "tomb")
        or t.get("amenity") == "place_of_worship" and "building" not in t)] + [Polygon()])


def write(region, dest, index, masks):
    lonlat = region.lonlat
    things, cars = region.things, region.cars
    # Heights: at the foot, and at the other end of what spans a distance.
    foot = lonlat([(t[2], t[3]) for t in things]) if things else np.zeros((0, 2))
    base = region.ground.at(foot[:, 0], foot[:, 1]) if len(things) else np.zeros(0)
    ends = [(t[2] + math.cos(t[4] / 65536 * math.tau) * t[5], t[3] + math.sin(t[4] / 65536 * math.tau) * t[5]) for t in things]
    far = lonlat(ends) if things else np.zeros((0, 2))
    other = region.ground.at(far[:, 0], far[:, 1]) if len(things) else np.zeros(0)
    car_at = lonlat([(c[0], c[1]) for c in cars]) if cars else np.zeros((0, 2))
    car_z = region.ground.at(car_at[:, 0], car_at[:, 1]) if len(cars) else np.zeros(0)
    wanted = defaultdict(set)
    for lon, lat in region.sites_lonlat:
        x, y = tile_at(lon, lat)
        for i in range(-5, 6):
            for j in range(-5, 6):
                w, s, e, n = tile_bounds(x + i, y + j)
                mx, my = metres((s + n) / 2)
                if math.hypot(((w + e) / 2 - lon) * mx, ((s + n) / 2 - lat) * my) < REACH + 250:
                    wanted[ZOOM].add((x + i, y + j))
    # Airfields and yards whole, however far they reach from the vertiports, and the ground under the ways.
    fields = [p for _, p, tags in region.areas if tags.get("aeroway") == "aerodrome" and tags.get("military") is None and p.area > 2e5
              and "공군" not in tags.get("name", "")]
    sp.prepare(region.along)
    for polygon in fields + region.yards + [region.along]:
        w, s, e, n = polygon.bounds
        (w, s), (e, n) = lonlat([(w, s), (e, n)])
        a, b = tile_at(w, n), tile_at(e, s)
        for x in range(a[0], b[0] + 1):
            for y in range(a[1], b[1] + 1):
                tb = tile_bounds(x, y)
                if polygon.intersects(box(*region.local([(tb[0], tb[1])])[0], *region.local([(tb[2], tb[3])])[0])):
                    wanted[ZOOM].add((x, y))
    wanted[WIDE] = {(x >> 2, y >> 2) for x, y in wanted[ZOOM]}
    grounds, geometries = [], []
    for kind, style, geometry, params in region.shapes:
        if geometry is None:
            reach = max(abs(params[3]) * (abs(params[4]) if kind == SHAPE["bays"] else 1), abs(params[4]), 4) * .8
            geometry = Point(params[0], params[1]).buffer(reach, quad_segs=2)
        grounds.append(geometry)
    grounds = np.array(grounds, dtype=object)
    if len(grounds):
        reach = np.array([8. if s[0] in LINES else 1. for s in region.shapes])
        west, south, east, north = sp.bounds(grounds).T
        geometries = sp.box(west - reach, south - reach, east + reach, north + reach)
    tree, ground_tree = (sp.STRtree(geometries), sp.STRtree(grounds)) if len(grounds) else (None, None)
    for zoom in (ZOOM, WIDE):
        unit = 1 / 16 if zoom == ZOOM else 1 / 4
        for x, y in sorted(wanted[zoom]):
            w, s, e, n = tile_bounds(x, y, zoom)
            lon, lat = (w + e) / 2, (s + n) / 2
            mx, my = metres(lat)
            low, high = region.local([(w, s)])[0], region.local([(e, n)])[0]
            frame = box(*low, *high)
            wide = frame.buffer(60, join_style="mitre")

            def to_tile(points):
                return (lonlat(points) - (lon, lat)) * (mx, my)
            shapes = []
            for k in sorted(tree.query(frame)) if tree is not None else ():
                kind, style, geometry, params = region.shapes[k]
                if zoom == WIDE:
                    if kind not in FAR:
                        continue
                    if kind in (SHAPE["concrete"], SHAPE["asphalt"], SHAPE["soil"]) and style not in (2, 3):
                        continue
                    if geometry is not None and geometry.geom_type == "Polygon" and geometry.area < 900:
                        continue
                params = list(params)
                if geometry is None or (kind == SHAPE["pitch"]):
                    params[0], params[1] = to_tile([params[:2]])[0]
                if geometry is not None:
                    if kind in LINES:
                        pieces = geometry if geometry.length < 700 and zoom == ZOOM else geometry.intersection(wide)
                        if zoom == WIDE:
                            pieces = pieces.simplify(1.2)
                    elif kind in WHOLE:
                        pieces = geometry
                    else:
                        pieces = geometry if zoom == ZOOM and max(np.ptp(np.array(geometry.bounds).reshape(2, 2), axis=0)) < 900 else geometry.intersection(wide)
                        pieces = pieces.simplify(.08 if zoom == ZOOM else 1.)
                    if pieces.is_empty:
                        continue
                    if kind in LINES or kind in WHOLE:
                        for piece in (sp.get_parts(pieces) if pieces.geom_type != "LineString" else [pieces]):
                            if piece.geom_type == "LineString" and piece.length > .5:
                                shapes.append((kind, style, params, [to_tile(np.asarray(piece.coords))]))
                    else:
                        for piece in clean(pieces) if not pieces.is_empty else ():
                            shapes.append((kind, style, params, [to_tile(r) for r in parts_of(piece)]))
                else:
                    shapes.append((kind, style, params, []))
            pick = [i for i in range(len(things)) if (things[i][0] in BIG) == (zoom == WIDE)] if not hasattr(region, "_pick") else region._pick[zoom]
            if not hasattr(region, "_pick"):
                region._pick = {z: np.array([i for i in range(len(things)) if (things[i][0] in BIG) == (z == WIDE)], int) for z in (ZOOM, WIDE)}
                pick = region._pick[zoom]
            inside = pick[(foot[pick, 0] >= w) & (foot[pick, 0] < e) & (foot[pick, 1] >= s) & (foot[pick, 1] < n)] if len(pick) else pick
            parked = np.nonzero((car_at[:, 0] >= w) & (car_at[:, 0] < e) & (car_at[:, 1] >= s) & (car_at[:, 1] < n))[0] if zoom == ZOOM and len(cars) else []
            if not shapes and not len(inside) and not len(parked):
                continue
            level = float(np.floor(min([base[i] for i in inside] + [car_z[i] for i in parked] + ([region.ground.at([lon], [lat])[0]]))))
            body = bytearray(struct.pack("<4sBBHddffIII", MAGIC, zoom, 0, 0, lon, lat, unit, level, len(shapes), len(parked), len(inside)))

            def small(v, per=unit):
                v = int(round(v / per))
                return max(-32768, min(32767, v))
            for kind, style, params, rings in shapes:
                per = 1 / 4 if kind in WHOLE else unit
                p = list(params) + [0] * (6 - len(params))
                if kind in (SHAPE["pitch"], SHAPE["helipad"], SHAPE["bays"], SHAPE["cross"]):
                    values = [small(p[0]), small(p[1]), ((p[2] + 32768) & 0xFFFF) - 32768]
                    values += ([small(p[3]), small(p[4]), int(p[5])] if kind != SHAPE["bays"] else [int(p[3]), small(p[4], 1 / 256), small(p[5], 1 / 256)])
                elif kind == SHAPE["runway"]:
                    values = [small(p[0], 1 / 64), int(p[1]), int(p[2]), 0, 0, 0]
                elif kind in LINES:
                    values = [small(p[0], 1 / 64), int(p[1]), int(p[2]), small(p[3], 1 / 64), 0, 0]
                else:
                    values = [((int(p[0]) + 32768) & 0xFFFF) - 32768, 0, 0, 0, 0, 0]
                body += struct.pack("<BBBB6h", kind, style & 255, len(rings), 0, *values)
                for ring in rings:
                    body += struct.pack("<H", len(ring))
                    body += np.clip(np.round(ring / per), -32768, 32767).astype("<i2").tobytes()
            if len(parked):
                at = to_tile([(cars[i][0], cars[i][1]) for i in parked])
                for (cx, cy), i in zip(at, parked):
                    body += struct.pack("<hhhBB", small(cx, 1 / 32), small(cy, 1 / 32), small(car_z[i] - level, 1 / 32),
                                        int(round(cars[i][2] / math.tau * 256)) & 255, cars[i][3])
            if len(inside):
                at = to_tile([(things[i][2], things[i][3]) for i in inside])
                for (tx, ty), i in zip(at, inside):
                    kind, variant, _, _, turn, a, b, rise, up = things[i]
                    dz = 0.
                    if rise is None:
                        dz = other[i] - base[i]
                    elif isinstance(rise, tuple):
                        dz = other[i] + rise[2] - base[i] - rise[1]
                    elif rise:
                        dz = rise
                    body += struct.pack("<BBhhhHHHh", kind, variant, small(tx), small(ty), small(base[i] - level + up, 1 / 16), turn & 0xFFFF,
                                        min(65535, int(round(a * 32))), min(65535, int(round(b * 32))), small(dz, 1 / 16))
            name = f"{x}_{y}" if zoom == ZOOM else f"w{x}_{y}"
            (dest / (name + ".bin")).write_bytes(body)
            index[name] = len(body)
            if zoom == WIDE and shapes:
                region.far.append(name)
            if zoom == ZOOM and tree is not None:
                # Which sixteenths of the square have anything to paint, counted from its north-west corner.
                (x0, y0), (x1, y1) = low, high
                cells = [box(x0 + (x1 - x0) * i / 4, y1 - (y1 - y0) * (j + 1) / 4, x0 + (x1 - x0) * (i + 1) / 4, y1 - (y1 - y0) * j / 4)
                         for j in range(4) for i in range(4)]
                hit = set(ground_tree.query(cells, predicate="dwithin", distance=6.)[0].tolist())
                masks[name] = format(sum(1 << k for k in hit), "x")


def build(pbf, dest, cache, program, sites, ways, decks, only=None):
    osm = places_osm.load(pbf, sites, ways, cache)
    began, ground = time.perf_counter(), Ground(program)
    dest.mkdir(parents=True, exist_ok=True)
    index, masks, counts, far, outlines = {}, {}, {}, [], {"closed": [], "bare": []}
    for name, origin in REGIONS.items():
        if only and name != only:
            continue
        own = {k: v for k, v in sites.items() if abs(v[0] - origin[0]) < 1}
        region = Region(name, origin, own, [w for w in ways if abs(w[0] - origin[0]) < 1], osm, ground, decks)
        region.sites_lonlat = list(own.values())
        roads, arms = road_network(region)
        ground_roads = [r[3].buffer(r[6] / 2 + .2, cap_style="flat") for r in roads if r[4].get("service") != "parking_aisle"]
        if name == "capital":
            stadium_approaches(region, ground_roads)
            seoul_bridge_island(region)
        road_tree = sp.STRtree(ground_roads) if ground_roads else None
        mark = lambda step: print(name, step, round(time.perf_counter() - began), "s", flush=True)
        airports(region)
        mark("airports")
        paths(region)
        parking(region, road_tree)
        mark("parking")
        if name == "ulsan":
            raise_long(region, roads)
            road_shapes(region, roads, arms)
        rails(region)
        mark("rails")
        pitches(region)
        tracks(region)
        leisure(region)
        small_things(region)
        mark("leisure")
        power(region)
        switchyards(region)
        yards(region)
        works(region)
        industry(region)
        water_things(region)
        bridges(region, roads)
        mark("industry")
        region.things = [t for t in region.things if region.deck_area.distance(Point(t[2], t[3])) > 0]
        keep_off(region)
        region.far = far
        write(region, dest, index, masks)
        for kind, land in (("closed", region.closed), ("bare", bare(region))):
            outlines[kind] += [[[round(float(x), 5), round(float(y), 5)] for x, y in region.lonlat(list(p.exterior.coords)[:-1])]
                               for p in clean(land) if p.area > 4000]
        mark("written")
        counts[name] = dict(region.count, cars=len(region.cars))
        print(name, json.dumps(counts[name]))
    with open(pbf, "rb") as stream:
        digest = hashlib.file_digest(stream, "sha256").hexdigest()
    # The other region's tiles stay as they are when only one is built.
    held = json.loads((dest / "index.json").read_text(encoding="utf8")) if only else {}
    there = json.loads((dest / "places_sources.json").read_text(encoding="utf8"))["counts"] if only else {}

    def elsewhere(name):
        x, _, y = name.lstrip("w").partition("_")
        west = tile_bounds(int(x), int(y), WIDE if name[0] == "w" else ZOOM)[0]
        return abs(west - REGIONS[only][0]) > 1

    index |= {k: v for k, v in held.get("tiles", {}).items() if elsewhere(k)}
    masks |= {k: v for k, v in held.get("masks", {}).items() if elsewhere(k)}
    counts |= {k: v for k, v in there.items() if k != only}
    far += [k for k in held.get("far", []) if elsewhere(k)]
    index, masks = dict(sorted(index.items())), dict(sorted(masks.items()))
    for old in dest.glob("*.bin"):
        if old.stem not in index:
            old.unlink()
    meta = {"version": 1, "zoom": ZOOM, "wide": WIDE, "tiles": index, "masks": masks, "far": sorted(far),
            "covered": [[list(p) for p in ring] for ring in AIRFIELDS]}
    (dest / "index.json").write_text(json.dumps(meta, separators=(",", ":")) + "\n", encoding="utf8", newline="\n")
    # Whoever takes colours from the photograph in the page has to know where it is painted over, and whoever raises houses
    # where nothing may be shown and where none stands (city_infill_worker.js).
    veiled = [Polygon(rim).simplify(.00012).exterior.coords[:-1] for rim, *_ in
              json.loads(Path(__file__).with_name("places_masked.json").read_text(encoding="utf8"))["areas"]]
    veiled = [[[round(x, 5), round(y, 5)] for x, y in ring] for ring in veiled]
    if only and (dest / "hidden.json").is_file():
        before = json.loads((dest / "hidden.json").read_text(encoding="utf8"))
        for kind, rings in outlines.items():
            rings += [ring for ring in before.get(kind, []) if abs(ring[0][0] - REGIONS[only][0]) > 1]
    told = {"veiled": veiled} | {kind: sorted(rings) for kind, rings in outlines.items()}
    (dest / "hidden.json").write_text(json.dumps(told, separators=(",", ":")) + "\n", encoding="utf8", newline="\n")
    source = {"attribution": "© OpenStreetMap contributors, via Geofabrik", "copyright": "https://www.openstreetmap.org/copyright",
              "license": "https://opendatacommons.org/licenses/odbl/1-0/", "input": Path(pbf).name, "input_sha256": digest,
              "terrain": ground.version,
              "description": "Mapped pitches, parking, paths, rails, runways and structures. Bays, cars, masts, fences, heights of structures and lane marks are estimated.",
              "counts": counts}
    (dest / "places_sources.json").write_text(json.dumps(source, ensure_ascii=False, indent=2) + "\n", encoding="utf8", newline="\n")
    print(len(index), "tiles", sum(index.values()), "bytes, largest", max(index.values()))


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("pbf", type=Path)
    cli.add_argument("--sites", type=Path, default=Path(__file__).with_name("places_sites.json"))
    cli.add_argument("--ways", type=Path, default=Path(__file__).with_name("places_ways.json"),
                     help="lines between the vertiports: longitude and latitude of both ends")
    cli.add_argument("--dest", type=Path, default=DEST)
    cli.add_argument("--cache", type=Path, required=True)
    cli.add_argument("--only", choices=sorted(REGIONS), help="build one region again and keep the other's tiles")
    cli.add_argument("--program", type=Path, default=ROOT, help="copy of the program with its terrain and calculations")
    args = cli.parse_args()
    listed = json.loads(args.sites.read_text(encoding="utf8"))
    build(args.pbf, args.dest, args.cache, args.program, {k: tuple(v["at"]) for k, v in listed.items()},
          json.loads(args.ways.read_text(encoding="utf8")), {k: v["reach_m"] for k, v in listed.items()}, args.only)
