"""Ground tiles, step 3: the ground of a place drawn as Web Mercator tiles from its ground database (ground_db.py), in
the materials of materials.py. The finest level (z21, about 6 cm a pixel) is drawn; the coarser ones are made from it.
The edge of the place fades into whatever is drawn under it.

What is drawn, from the bottom up: concrete yards; palace courts of compacted decomposed granite; woods, lawns with
mowing stripes, planting beds of mulch and ground cover edged with dressed stone; asphalt car parks; sidewalk pavers
laid along the street (granite 30 x 60 cm by the arterials, 20 cm blocks elsewhere); paths; plazas of granite slabs
(the old part of Gwanghwamun Square with carved circles); palace flags (박석), the dressed stone of the 삼도 and the
월대; water; the carriageway: asphalt aged by street, the oil strip and wheel paths of every lane, sealed cracks,
repairs and trench cuts, a gutter of grime along the kerb; a 30 cm granite kerb wherever the carriageway meets
walking ground; worn paint; drains and manholes; yellow tactile blocks at the ends of crosswalks; cast iron grates
under street trees and the soft shade of every tree. Tree crowns are not painted: the trees are 3D (trees3d.json in
the database folder gives where they stand; without it the database's trees layer).

    python -I render_ground.py <ground_local.pkl> <output folder> [--place ID] [--zoom 21] [--min-zoom 15]
                               [--feather 120] [--workers 8] [--quality 72] [--only x0,y0,x1,y1 (true metres)]
Writes {z}/{x}/{y}.webp and manifest.json.
"""
import argparse
import datetime
import hashlib
import json
import math
import pickle
import sys
import time
from collections import defaultdict
from multiprocessing import Pool
from pathlib import Path

import numpy as np
import shapely
from PIL import Image, ImageChops, ImageDraw, ImageFilter
from shapely import STRtree
from shapely.geometry import LineString, Point, Polygon, box
from shapely.ops import unary_union

sys.path.insert(0, str(Path(__file__).resolve().parent))
import materials as M  # noqa: E402
from webmercator import TILE, Place, inverse, tile_bounds, tiles_covering  # noqa: E402

HERE = Path(__file__).resolve().parent
SS = 2           # masks are drawn at twice the resolution and averaged: smooth edges
MARGIN = 32      # pixels drawn round a tile, for blurs that reach over its edge
G = {}           # what each worker keeps
ARTERIAL = {"motorway", "trunk", "primary", "secondary", "tertiary"}
JUNCTION_ROADS = ARTERIAL | {"busway"}
SHADE_OFFSET = (1.2, 3.6)   # the shade of a tree of 9 m falls this far east and north (a Seoul afternoon sun)


def polygons(geom):
    if geom is None or geom.is_empty:
        return []
    if isinstance(geom, Polygon):
        return [geom]
    return [g for g in getattr(geom, "geoms", []) if isinstance(g, Polygon)]


def group(items, predicate=lambda p: True):
    geoms = [g for g, p in items if predicate(p) and not isinstance(g, Point)]
    props = [p for g, p in items if predicate(p) and not isinstance(g, Point)]
    return {"geoms": geoms, "props": props, "tree": STRtree(geoms) if geoms else None}


def axis(poly):
    """Angle of the long side of a polygon's minimum rectangle, its centre and its short side."""
    rect = poly.minimum_rotated_rectangle
    coords = list(rect.exterior.coords) if hasattr(rect, "exterior") else []
    if len(coords) < 3:
        return 0.0, (poly.centroid.x, poly.centroid.y), 0.0
    (x0, y0), (x1, y1), (x2, y2) = coords[:3]
    a, b = math.hypot(x1 - x0, y1 - y0), math.hypot(x2 - x1, y2 - y1)
    d = (x1 - x0, y1 - y0) if a >= b else (x2 - x1, y2 - y1)
    return math.atan2(d[1], d[0]), (rect.centroid.x, rect.centroid.y), min(a, b)


def place_config(place):
    path = HERE / "places" / f"{place}.json"
    return json.loads(path.read_text(encoding="utf-8")) if path.exists() else {}


def load_trees(db_path, layers, paved_tree, paved, green_tree, green, walk_tree, walks):
    """Trees as (x, y, crown, height, ground): trees3d.json beside the database when there is one, else the database's
    trees layer. The ground under a tree: "grate" in a sidewalk, "pit" (a round bed) in a plaza, None in a bed or a
    lawn or anywhere else."""
    found = []
    path = Path(db_path).parent / "trees3d.json"
    if path.exists():
        data = json.loads(path.read_text(encoding="utf-8"))
        for t in data.get("trees", data) if isinstance(data, dict) else data:
            crown = float(t.get("crown_m", 6))
            found.append((float(t["east_m"]), float(t["north_m"]), crown, float(t.get("height_m", crown * 1.4))))
        source = "trees3d.json"
    else:
        for g, p in layers.get("trees", []):
            crown = float(p.get("crown_m", 6))
            found.append((g.x, g.y, crown, crown * 1.4))
        source = "trees layer"
    out = []
    for x, y, crown, height in found:
        point = Point(x, y)
        in_walk = any(walks[i].contains(point) for i in walk_tree.query(point)) if walk_tree is not None else False
        in_paving = any(paved[i].contains(point) for i in paved_tree.query(point)) if paved_tree is not None else False
        in_green = any(green[i].contains(point) for i in green_tree.query(point)) if green_tree is not None else False
        ground = None if in_green else "grate" if in_walk else "pit" if in_paving else None
        out.append((x, y, crown, height, ground))
    return out, source


def crossing_landings(bars, road):
    """Where each crosswalk meets the kerb: a band of yellow warning blocks across its full width 30 cm behind the
    kerb, two blocks deep, and a short guide line leading to it from the sidewalk."""
    warn, guide = [], []
    if not bars:
        return warn, guide
    tree = STRtree(bars)
    for cluster in polygons(unary_union([b.buffer(.3) for b in bars])):
        members = [bars[i] for i in tree.query(cluster, predicate="intersects")]
        if len(members) < 2:
            continue
        across_angle, _, _ = axis(max(members, key=lambda b: b.area))
        across = np.array([math.cos(across_angle), math.sin(across_angle)])
        along = np.array([-across[1], across[0]])
        pts = np.vstack([np.asarray(m.exterior.coords) for m in members])
        c = pts.mean(axis=0)
        s, t = (pts - c) @ along, (pts - c) @ across
        width = t.max() - t.min()
        centre = c + across * (t.max() + t.min()) / 2 + along * (s.max() + s.min()) / 2
        reach = (s.max() - s.min()) / 2 + 12
        line = LineString([tuple(centre - along * reach), tuple(centre + along * reach)])
        inside = line.intersection(road)
        pieces = [g for g in getattr(inside, "geoms", [inside]) if isinstance(g, LineString) and not g.is_empty]
        piece = min(pieces, key=lambda g: g.distance(Point(*centre)), default=None)
        if piece is None or piece.distance(Point(*centre)) > .5:
            continue
        for end in (np.array(piece.coords[0]), np.array(piece.coords[-1])):
            out = (end - centre) / max(np.linalg.norm(end - centre), 1e-6)

            def rect(d0, d1, half):
                a, b = end + out * d0, end + out * d1
                return Polygon([tuple(a - across * half), tuple(b - across * half), tuple(b + across * half), tuple(a + across * half)])
            warn.append((rect(.6, 1.2, width / 2), float(math.atan2(out[1], out[0]))))
            guide.append((rect(1.2, 3.0, .15), float(math.atan2(out[1], out[0]))))
    return warn, guide


def init(db_path, half, feather, place):
    db = pickle.loads(Path(db_path).read_bytes())
    layers = db["layers"]
    config = place_config(place)
    special = config.get("special", {})
    G["config"] = config
    G["place"] = Place(*db["origin"])
    G["half"], G["feather"] = half, feather
    surf = layers.get("surfaces", [])
    road = unary_union([g for g, _ in layers.get("carriageway", [])])
    islands = unary_union([g for g, _ in layers.get("islands", [])]) if layers.get("islands") else Polygon()
    G["road_geom"] = road
    palace = unary_union([g for g, p in surf if p["cls"] == "palace_ground"])
    in_palace = lambda p, g: (not palace.is_empty) and palace.contains(g.representative_point())  # noqa: E731
    surf_pal = [(g, p | {"palace": in_palace(p, g)}) for g, p in surf]
    plaza_like = [g for g, p in surf if p["cls"] in ("plaza", "pedestrian")]
    plaza_union = unary_union(plaza_like) if plaza_like else Polygon()
    G["groups"] = groups = {
        "palace": group(surf, lambda p: p["cls"] == "palace_ground"),
        "wood": group(surf, lambda p: p["cls"] == "wood"),
        "grass": group(surf, lambda p: p["cls"] == "grass"),
        "pitch_grass": group(surf, lambda p: p["cls"] == "pitch_grass"),
        "pitch_hard": group(surf, lambda p: p["cls"] == "pitch_hard"),
        "playground": group(surf, lambda p: p["cls"] == "playground"),
        "masato": group(surf_pal, lambda p: p["cls"] == "sand" and p["palace"]),
        "sand": group(surf_pal, lambda p: p["cls"] == "sand" and not p["palace"]),
        "rock": group(surf, lambda p: p["cls"] == "rock"),
        "construction": group(surf, lambda p: p["cls"] == "construction"),
        "planting": group(surf, lambda p: p["cls"] == "planting"),
        "water_deep": group([(g, p) for g, p in surf if p["cls"] == "water" and not g.intersects(plaza_union)]),
        "water_shallow": group([(g, p) for g, p in surf if p["cls"] == "water" and g.intersects(plaza_union)]),
        "parking": group(surf, lambda p: p["cls"] == "parking"),
        "sidewalk": group(layers.get("sidewalks", [])),
        "path_paved": group(layers.get("paths", []), lambda p: p.get("surface") in ("paving_stones", "sett", "unknown", "concrete", "concrete:plates", "unhewn_cobblestone", "stone", "paved", "stepping_stones", "pebblestone")),
        "path_asphalt": group(layers.get("paths", []), lambda p: p.get("surface") in ("asphalt", "tartan", "rubber", "artificial_turf")),
        "path_dirt": group(layers.get("paths", []), lambda p: p.get("surface") in ("compacted", "gravel", "fine_gravel", "dirt", "ground", "sand", "unpaved", "grass", "wood", "metal")),
        "pedestrian": group(surf_pal, lambda p: p["cls"] == "pedestrian" and not p["palace"] and p.get("id") not in special),
        "palace_flags": group(surf_pal, lambda p: p["cls"] == "pedestrian" and p["palace"] and p.get("id") not in special),
        "samdo": group(surf, lambda p: special.get(p.get("id")) == "samdo"),
        "woldae": group(surf, lambda p: special.get(p.get("id")) == "woldae"),
        "court": group(surf, lambda p: special.get(p.get("id")) == "court"),
        "plaza": group(surf, lambda p: p["cls"] == "plaza"),
        "building": group(layers.get("buildings", [])),
        "island": group([(islands, {})]) if not islands.is_empty else {"geoms": [], "props": [], "tree": None},
        "patch": group(layers.get("wear", []), lambda p: p.get("cls") == "patch"),
        "crosswalk": group(layers.get("crosswalks", [])),
        "white": group(layers.get("markings", []), lambda p: p.get("color") == "white"),
        "yellow": group(layers.get("markings", []), lambda p: p.get("color") == "yellow"),
        "blue": group(layers.get("markings", []), lambda p: p.get("color") == "blue"),
        "drain": group(layers.get("details", []), lambda p: p.get("cls") == "drain"),
    }
    walk = [g for g, _ in layers.get("sidewalks", [])] + [g for g, p in surf if p["cls"] in ("plaza", "pedestrian")] + \
        [g for g, p in layers.get("paths", [])] + polygons(islands)
    G["groups"]["walk"] = group([(g, {}) for g in walk])
    paths_pal = [(g, p | {"palace": in_palace(p, g)}) for g, p in layers.get("paths", [])]
    for name in ("path_paved", "path_asphalt", "path_dirt"):
        keep = [(g, p) for g, p in zip(G["groups"][name]["geoms"], G["groups"][name]["props"])]
        G["groups"][name] = group([(g, p) for g, p in keep if not ((not palace.is_empty) and palace.contains(g.representative_point()))])
    G["groups"]["path_palace"] = group([(g, p) for g, p in paths_pal if p["palace"]])
    for name in ("plaza", "grass", "pitch_grass", "samdo", "woldae"):
        for poly, props in zip(groups[name]["geoms"], groups[name]["props"]):
            props["axis"] = axis(poly)
    square = config.get("square", {})
    G["square_id"] = square.get("id")
    G["square_line"] = square.get("old_section_line")
    G["manholes"] = [g.centroid for g, p in layers.get("details", []) if p.get("cls") == "manhole"]
    G["manhole_tree"] = STRtree(G["manholes"]) if G["manholes"] else None
    # Trees
    walks = [g for g, _ in layers.get("sidewalks", [])] + polygons(islands)
    paved = [g for g, p in surf if p["cls"] in ("plaza", "pedestrian")]
    green = [g for g, p in surf if p["cls"] in ("planting", "grass", "wood", "pitch_grass", "water")]
    trees, source = load_trees(db_path, layers, STRtree(paved) if paved else None, paved, STRtree(green) if green else None, green,
                               STRtree(walks) if walks else None, walks)
    G["trees"], G["trees_source"] = trees, source
    G["tree_tree"] = STRtree([Point(t[0], t[1]) for t in trees]) if trees else None
    # Roads: every straight piece of every road line, for the lanes, the direction of paving and the age of asphalt.
    roads = db["roads"]
    segs, road_of, s0 = [], [], []
    ranges = []
    for i, r in enumerate(roads):
        c = np.asarray(r["line"].coords)
        start = len(segs)
        acc = 0.0
        for k in range(len(c) - 1):
            segs.append((c[k, 0], c[k, 1], c[k + 1, 0], c[k + 1, 1]))
            road_of.append(i)
            s0.append(acc)
            acc += math.hypot(c[k + 1, 0] - c[k, 0], c[k + 1, 1] - c[k, 1])
        ranges.append((start, len(segs)))
    G["segs"] = np.asarray(segs, dtype=np.float64)
    G["seg_road"] = np.asarray(road_of, dtype=np.int64)
    G["seg_s0"] = np.asarray(s0, dtype=np.float64)
    G["road_ranges"] = ranges
    G["road_tree"] = STRtree([r["line"] for r in roads])
    ids = np.asarray([int(r["id"]) % 2_000_000_000 for r in roads], dtype=np.int64)
    age = .15 + .8 * M.hash2(ids, 7, 3)
    G["road_props"] = {
        "half": np.asarray([r["paved_w"] / 2 for r in roads]), "lane_w": np.asarray([r["lane_w"] for r in roads]),
        "lanes": np.asarray([r["lanes"] for r in roads]), "arterial": np.asarray([r["base"] in ARTERIAL for r in roads]),
        "marked": np.asarray([bool(r["marked"]) for r in roads]), "age": age, "id": ids,
        "service": np.asarray([r["base"] in ("service", "living_street") for r in roads]),
    }
    # Junctions: where three or more arms of the main roads meet (as ground_db.py finds them).
    arms, where, widths = defaultdict(int), {}, defaultdict(float)
    for r in roads:
        if r["base"] not in JUNCTION_ROADS or len(r["nodes"]) != len(r["line"].coords):
            continue
        coords = list(r["line"].coords)
        for index, node in enumerate(r["nodes"]):
            arms[node] += 1 if index in (0, len(r["nodes"]) - 1) else 2
            where[node] = coords[index]
    for r in roads:
        for node in r["nodes"]:
            if arms.get(node, 0) >= 3:
                widths[node] = max(widths[node], r["width"])
    G["junctions"] = [(where[nd], widths[nd] / 2 + 2) for nd, k in arms.items() if k >= 3]
    G["junction_tree"] = STRtree([Point(p) for p, _ in G["junctions"]]) if G["junctions"] else None
    warn, guide = crossing_landings([g for g, _ in layers.get("crosswalks", [])], road)
    G["groups"]["warn"] = group([(g, {"angle": a}) for g, a in warn])
    G["groups"]["guide"] = group([(g, {"angle": a}) for g, a in guide])


class Frame:
    """One tile and its margin: true metres of every pixel, and drawing in that frame."""

    def __init__(self, z, x, y):
        place = G["place"]
        w, s, e, n = tile_bounds(z, x, y)
        self.mpp_merc = (e - w) / TILE
        self.size = TILE + 2 * MARGIN
        self.mpp = self.mpp_merc * place.scale
        self.w0, self.n0 = place.local(w - MARGIN * self.mpp_merc, n + MARGIN * self.mpp_merc)
        span = self.size * self.mpp
        self.box = (self.w0, self.n0 - span, self.w0 + span, self.n0)
        centers = (np.arange(self.size) + .5) * self.mpp
        self.e = self.w0 + centers[None, :].repeat(self.size, 0)
        self.n = self.n0 - centers[:, None].repeat(self.size, 1)

    def px(self, coords):
        k = SS / self.mpp
        return [((x - self.w0) * k, (self.n0 - y) * k) for x, y in coords]

    def mask(self, geoms, outline=0.0):
        """Coverage 0..1 of these polygons on the frame (or of a band `outline` metres wide inside their edges)."""
        big = self.size * SS
        image = Image.new("L", (big, big), 0)
        ink = ImageDraw.Draw(image)
        drew = False
        for geom in geoms:
            clipped = shapely.clip_by_rect(geom, *self.box)
            for poly in polygons(clipped):
                if poly.area <= 0:
                    continue
                drew = True
                if outline:
                    width = max(1, int(round(outline * SS / self.mpp)))
                    for ring in [poly.exterior, *poly.interiors]:
                        ink.line(self.px(ring.coords), fill=255, width=width, joint="curve")
                    continue
                if not poly.interiors:
                    ink.polygon(self.px(poly.exterior.coords), fill=255)
                    continue
                part = Image.new("L", (big, big), 0)
                draw = ImageDraw.Draw(part)
                draw.polygon(self.px(poly.exterior.coords), fill=255)
                for ring in poly.interiors:
                    draw.polygon(self.px(ring.coords), fill=0)
                image = ImageChops.lighter(image, part)
                ink = ImageDraw.Draw(image)
        if not drew:
            return None
        return np.asarray(image.resize((self.size, self.size), Image.BOX), dtype=np.float64) / 255.0

    def query(self, name, grow=0.0):
        entry = G["groups"][name]
        if entry["tree"] is None:
            return [], []
        hits = entry["tree"].query(box(*self.box).buffer(grow) if grow else box(*self.box))
        return [entry["geoms"][i] for i in hits], [entry["props"][i] for i in hits]


def road_field(f):
    """For every pixel: the nearest piece of road line, the distance along that road, the offset to its left, the
    direction of the street, and how near a junction it is."""
    size = f.size
    near = G["road_tree"].query(box(*f.box).buffer(40))
    out = {"angle": np.zeros((size, size)), "road": np.full((size, size), -1), "s": np.zeros((size, size)),
           "arterial_m": np.full((size, size), 99.0),
           "lat": np.full((size, size), 99.0), "dist": np.full((size, size), 99.0), "junction": np.zeros((size, size))}
    if len(near) == 0:
        return out
    index = np.concatenate([np.arange(*G["road_ranges"][i]) for i in near])
    segs = G["segs"][index]
    step = 3
    e, n = f.e[::step, ::step], f.n[::step, ::step]
    px, py = e.reshape(-1, 1), n.reshape(-1, 1)
    x0, y0, x1, y1 = segs[:, 0], segs[:, 1], segs[:, 2], segs[:, 3]
    dx, dy = x1 - x0, y1 - y0
    length2 = np.maximum(dx * dx + dy * dy, 1e-9)
    t = np.clip(((px - x0) * dx + (py - y0) * dy) / length2, 0, 1)
    # Distance to the edge of each street, not its centre line: inside a wide street a side road joining it is not
    # nearer, so the side road's paving and lanes stop at the main road's edge.
    half = G["road_props"]["half"][G["seg_road"][index]]
    dist = np.sqrt((px - (x0 + t * dx)) ** 2 + (py - (y0 + t * dy)) ** 2) - half
    # The three nearest pieces on a coarse grid, then the nearest of those at every pixel: exact boundaries between
    # streets without drawing every piece at every pixel.
    top = min(3, len(index))
    best = np.argpartition(dist, top - 1, axis=1)[:, :top] if len(index) > top else np.tile(np.arange(len(index)), (len(px), 1))
    best = best.reshape(e.shape + (top,))
    best = np.repeat(np.repeat(best, step, axis=0), step, axis=1)[:size, :size]
    cand = index[best]
    cx0, cy0, cx1, cy1 = (G["segs"][cand, j] for j in range(4))
    cdx, cdy = cx1 - cx0, cy1 - cy0
    cl2 = np.maximum(cdx * cdx + cdy * cdy, 1e-9)
    ee, nn = f.e[..., None], f.n[..., None]
    ct = np.clip(((ee - cx0) * cdx + (nn - cy0) * cdy) / cl2, 0, 1)
    cd = np.sqrt((ee - (cx0 + ct * cdx)) ** 2 + (nn - (cy0 + ct * cdy)) ** 2) - G["road_props"]["half"][G["seg_road"][cand]]
    pick = np.argmin(cd, axis=2)
    k = np.take_along_axis(cand, pick[..., None], axis=2)[..., 0]
    sx0, sy0, sx1, sy1 = (G["segs"][k, j] for j in range(4))
    dx, dy = sx1 - sx0, sy1 - sy0
    length = np.maximum(np.hypot(dx, dy), 1e-6)
    ux, uy = dx / length, dy / length
    rx, ry = f.e - sx0, f.n - sy0
    along = rx * ux + ry * uy
    lat = -rx * uy + ry * ux
    tt = np.clip(along, 0, length)
    # How far the edge of the nearest arterial is (for the paving of sidewalks: granite slabs along the arterials
    # wrap round the corner and give way to blocks some metres into a side street).
    art = G["road_props"]["arterial"][G["seg_road"][index]]
    coarse = np.where(art[None, :], dist, 99.0).min(axis=1).reshape(e.shape)
    image = Image.fromarray(coarse.astype(np.float32), "F").resize((size, size), Image.BILINEAR)
    out["arterial_m"] = np.asarray(image, dtype=np.float64)
    out["angle"] = np.arctan2(dy, dx)
    out["road"] = G["seg_road"][k]
    out["s"] = G["seg_s0"][k] + along
    out["lat"] = lat
    out["dist"] = np.hypot(rx - tt * ux, ry - tt * uy)
    out["junction_age"] = np.zeros((size, size))
    if G["junction_tree"] is not None:
        junction = np.zeros((size, size))
        jage = np.zeros((size, size))
        for i in G["junction_tree"].query(box(*f.box).buffer(30)):
            (jx, jy), radius = G["junctions"][i]
            d = np.hypot(f.e - jx, f.n - jy)
            w = M.smoothstep(radius + 14, radius, d)
            jage = np.where(w > junction, .25 + .6 * M.hash2(int(jx * 10), int(jy * 10), 5), jage)
            junction = np.maximum(junction, w)
        out["junction"] = junction
        out["junction_age"] = jage
    return out


class Painter:
    """The canvas of one frame, and laying a material over it where a coverage says, computing the material only
    where it shows."""

    def __init__(self, f, canvas):
        self.f, self.canvas = f, canvas
        self.track = None   # a coverage that what is laid over it takes away (what still shows of a layer)

    def over(self, cover, fn, alpha=None):
        if cover is None:
            return
        a = cover if alpha is None else cover * alpha
        if self.track is not None:
            self.track *= 1 - a
        ix = np.nonzero(a > .003)
        if ix[0].size == 0:
            return
        color = fn(ix)
        w = a[ix][:, None]
        self.canvas[ix] = self.canvas[ix] * (1 - w) + color * w

    def scale(self, cover, factor):
        """Brightness times `factor` (a field or a number) where `cover` is."""
        if cover is None:
            return
        self.canvas *= (1 + (np.asarray(factor) - 1) * cover)[..., None]


def blur(cover, sigma_px):
    image = Image.fromarray((np.clip(cover, 0, 1) * 255).astype(np.uint8))
    return np.asarray(image.filter(ImageFilter.GaussianBlur(max(.5, sigma_px))), dtype=np.float64) / 255


def render(z, x, y):
    f = Frame(z, x, y)
    e, n, px = f.e, f.n, f.mpp
    R = road_field(f)
    angle = R["angle"]
    paint = Painter(f, M.concrete(e, n, px))

    def lay(name, fn, grow=0.0):
        geoms, props = f.query(name, grow)
        if not geoms:
            return None
        cover = f.mask(geoms)
        paint.over(cover, fn)
        return cover

    def each(name, fn):
        geoms, props = f.query(name)
        for geom, prop in zip(geoms, props):
            cover = f.mask([geom])
            paint.over(cover, lambda ix, prop=prop, geom=geom: fn(ix, prop, geom))

    # Ground and green
    lay("palace", lambda ix: M.masato(e[ix], n[ix], px))
    lay("wood", lambda ix: M.understory(e[ix], n[ix], px))
    each("grass", lambda ix, p, g: M.lawn(e[ix], n[ix], p["axis"][0], px, stripe=.6 if g.area > 400 else .0))
    each("pitch_grass", lambda ix, p, g: M.lawn(e[ix], n[ix], p["axis"][0], px, base="pitch_grass", stripe=1.4))
    lay("pitch_hard", lambda ix: M.ground(e[ix], n[ix], "pitch_hard", px, cell=6, amount=.04, seed=23))
    lay("playground", lambda ix: M.ground(e[ix], n[ix], "playground", px, cell=2, amount=.05, seed=24))
    lay("masato", lambda ix: M.masato(e[ix], n[ix], px))
    lay("sand", lambda ix: M.sand(e[ix], n[ix], px))
    lay("rock", lambda ix: M.ground(e[ix], n[ix], "rock", px, cell=1.2, amount=.12, grain_amount=.08, seed=26))
    lay("construction", lambda ix: M.ground(e[ix], n[ix], "construction", px, cell=3, amount=.10, grain_amount=.08, seed=27))
    beds = lay("planting", lambda ix: M.mulch_bed(e[ix], n[ix], px))
    if beds is not None:
        paint.track = beds.copy()
    lay("parking", lambda ix: M.asphalt(e[ix], n[ix], .85, px, seed=4))
    # Paving
    near_arterial = R["arterial_m"] < 12

    def sidewalk(ix):
        out = np.empty(ix[0].shape + (3,))
        a = near_arterial[ix]
        ia, ib = tuple(i[a] for i in ix), tuple(i[~a] for i in ix)
        if a.any():
            out[a] = M.pavers(e[ia], n[ia], angle[ia], .6, .3, .5, "sidewalk", .045, px, 33)
        if (~a).any():
            out[~a] = M.pavers(e[ib], n[ib], angle[ib], .2, .2, 0, "block", .06, px, 34, joint=.008)
        return out
    lay("sidewalk", sidewalk)
    lay("path_paved", lambda ix: M.pavers(e[ix], n[ix], angle[ix], .3, .3, 0, "path", .05, px, 35))
    lay("path_asphalt", lambda ix: M.asphalt(e[ix], n[ix], .8, px, seed=5))
    lay("path_dirt", lambda ix: M.masato(e[ix], n[ix], px, seed=7))
    lay("path_palace", lambda ix: M.masato(e[ix], n[ix], px))
    lay("court", lambda ix: M.masato(e[ix], n[ix], px, base="woldae", seed=13))
    lay("pedestrian", lambda ix: M.granite_slabs(e[ix], n[ix], angle[ix], .3, "pedestrian", px, seed=36, bond=.5, size_v=.3))
    lay("palace_flags", lambda ix: M.palace_flags(e[ix], n[ix], px))
    each("samdo", lambda ix, p, g: samdo(e[ix], n[ix], p["axis"], px))
    each("woldae", lambda ix, p, g: woldae(e[ix], n[ix], p["axis"], px))
    for geom, props in zip(*f.query("plaza")):
        cover = f.mask([geom])
        a = props["axis"][0]
        if props.get("id") == G["square_id"]:
            carve = old_section(e, n)
            paint.over(cover, lambda ix: M.granite_slabs(e[ix], n[ix], a, .9, "plaza", px, seed=31, carve=carve[ix]))
        else:
            paint.over(cover, lambda ix: M.granite_slabs(e[ix], n[ix], a, .6, "plaza", px, seed=32))
    # Shallow water lies on the plaza's stone; deep water is the palace's ponds.
    for geom, props in zip(*f.query("water_shallow")):
        cover = f.mask([geom])
        a = axis(geom)[0]
        paint.over(cover, lambda ix: M.shallow_water(M.granite_slabs(e[ix], n[ix], a, .9, "plaza", px, seed=37)))
    lay("water_deep", lambda ix: M.water(e[ix], n[ix], px))
    built = lay("building", lambda ix: M.ground(e[ix], n[ix], "building", px, cell=6, amount=.03, grain_amount=.03, seed=37))
    # Planting beds edged with long dressed stones 25 cm wide where what still shows of them meets paving.
    if paint.track is not None:
        shows, paint.track = paint.track, None
        walk_near = f.mask(f.query("walk", 2)[0])
        if walk_near is not None and shows.max() > .5:
            k = 2 * int(round(.25 / px)) + 1
            inner = np.asarray(Image.fromarray((shows * 255).astype(np.uint8)).filter(ImageFilter.MinFilter(k)), dtype=np.float64) / 255
            edge = np.clip(shows - inner, 0, 1) * np.clip(blur(walk_near, .6 / px) * 3, 0, 1)
            paint.over(edge, lambda ix: M.kerb(e[ix], n[ix], angle[ix], px, seed=44))
    # The carriageway
    road_cover, kerb_band, gutter = road_masks(f)
    if road_cover is not None:
        paint.over(road_cover, lambda ix: carriageway(ix, f, R))
        patches(f, paint, R)
        lay("island", lambda ix: M.pavers(e[ix], n[ix], angle[ix], .6, .3, .5, "sidewalk", .045, px, 38))
        if gutter is not None:
            paint.over(gutter, lambda ix: M.mix(paint.canvas[ix], M.tint(M.rgb("gutter"), 1 + .1 * M.signed(M.fbm(e[ix], n[ix], .6, 2, 39))), .45))
        if kerb_band is not None:
            paint.over(kerb_band, lambda ix: M.kerb(e[ix], n[ix], angle[ix], px))
        road_paint(f, paint, R)
        lay("drain", lambda ix: drain(e[ix], n[ix], angle[ix], px))
        manholes(f, paint)
    # Tactile blocks at the ends of crosswalks, on walking ground only.
    for name, guide in (("warn", False), ("guide", True)):
        geoms, props = f.query(name)
        if geoms:
            walk = f.mask(f.query("walk", 1)[0])
            if walk is not None:
                for geom, prop in zip(geoms, props):
                    cover = f.mask([geom])
                    if cover is not None:
                        paint.over(cover * walk, lambda ix, a=prop["angle"]: M.tactile(e[ix], n[ix], a, px, guide=guide))
    trees(f, paint, angle)
    # The foot of buildings in their own shade (what the sky cannot reach), outside the footprint.
    canvas = paint.canvas
    if built is not None:
        blurred = blur(built, 1.2 / px)
        canvas *= (1 - .20 * blurred * (1 - built))[..., None]
    # The edge of the place fades out.
    edge = G["half"] - np.maximum(np.abs(e), np.abs(n))
    t = np.clip(edge / G["feather"], 0, 1)
    alpha = t * t * (3 - 2 * t)
    rgba = np.dstack([np.clip(canvas, 0, 255), alpha * 255])[MARGIN:-MARGIN, MARGIN:-MARGIN]
    return z, x, y, np.round(rgba).astype(np.uint8)


def old_section(e, n):
    """1 where the square is its old part (2009 to 2020, the slabs with carved circles), east of the line set for the
    place; 0 in the new west part."""
    line = G["square_line"]
    if not line:
        return np.ones_like(e)
    (ax, ay), (bx, by) = line
    side = (bx - ax) * (n - ay) - (by - ay) * (e - ax)
    return (side < 0).astype(np.float64)


def samdo(e, n, ax, px):
    """The 삼도 of a palace court: dressed granite, the raised middle way (어도) between two lines of long kerb stones."""
    angle, (cx, cy), width = ax
    u, v = M.rotate(e - cx, n - cy, angle)
    color = M.ashlar(e, n, angle, "palace_stone", px)
    for side in (-1, 1):
        d = v - side * width / 6
        cover = M.line_cover(d, .16, px)
        stone = M.kerb(e, n, angle, px, seed=47)
        color = M.mix(color, stone, cover)
        # the raised middle way throws a thin shade on the east
        color = color * (1 - .12 * M.line_cover(d - side * .22, .05, px))[..., None]
    return color


def woldae(e, n, ax, px):
    """The 월대 before Gwanghwamun: a compacted light court, the 7 m middle way between two lines of kerb stones, a
    stone balustrade round it."""
    angle, (cx, cy), width = ax
    u, v = M.rotate(e - cx, n - cy, angle)
    color = M.masato(e, n, px, base="woldae", seed=13)
    for side in (-1, 1):
        cover = M.line_cover(v - side * 3.5, .17, px)
        color = M.mix(color, M.kerb(e, n, angle, px, seed=48), cover)
    rim = np.clip((np.abs(v) - (width / 2 - .45)) / px + .5, 0, 1)
    rail = M.kerb(e, n, angle, px, seed=49)
    posts = M.line_cover(((u + 100) % 2.2) - 1.1, .13, px) * rim
    color = M.mix(color, rail, rim)
    return color * (1 - .35 * posts)[..., None]


def road_masks(f):
    """Coverage of the carriageway, the kerb band 30 cm wide outside it wherever walking ground meets it, and the
    gutter 35 cm wide inside it along that kerb."""
    clip = shapely.clip_by_rect(G["road_geom"], *box(*f.box).buffer(3).bounds)
    if clip.is_empty:
        return None, None, None
    road = f.mask([clip])
    if road is None:
        return None, None, None
    outer = f.mask([clip.buffer(.3, quad_segs=4)])
    inner = f.mask([clip.buffer(-.35, quad_segs=4)]) if not clip.buffer(-.35).is_empty else np.zeros_like(road)
    if inner is None:
        inner = np.zeros_like(road)
    walk = f.mask(f.query("walk", 1)[0])
    if walk is None:
        return road, None, None
    walk_wide = np.clip(blur(walk, .25 / f.mpp) * 2, 0, 1)
    kerb_band = np.clip(outer - road, 0, 1) * walk_wide
    near_kerb = np.clip(blur(kerb_band, .4 / f.mpp) * 4, 0, 1)
    gutter = np.clip(road - inner, 0, 1) * near_kerb
    return road, kerb_band, gutter


def carriageway(ix, f, R):
    """Asphalt of the carriageway: aged street by street, the lanes' wear, sealed cracks."""
    e, n, px = f.e[ix], f.n[ix], f.mpp
    props = G["road_props"]
    road = R["road"][ix]
    ok = road >= 0
    r = np.maximum(road, 0)
    age = np.where(ok, props["age"][r], .5)
    junction = R["junction"][ix]
    # a junction is paved as one piece: its own age, joined to the streets near its mouth
    age = M.mix(age[:, None], R["junction_age"][ix][:, None], M.smoothstep(.42, .58, junction))[:, 0]
    color = M.asphalt(e, n, age, px)
    half, lw, lanes = props["half"][r], props["lane_w"][r], props["lanes"][r]
    lat, s = R["lat"][ix], R["s"][ix]
    pos = (half - lat) / lw
    lane = np.floor(pos)
    frac = pos - lane
    in_lane = ok & (lane >= 0) & (lane < lanes) & ~props["service"][r]
    se, sn = s, lane * 17.0 + props["id"][r] % 97
    wear = M.lane_wear(frac, se, sn, 93)
    wear = np.where(in_lane, 1 + (wear - 1) * (1 - junction), 1.0)
    color = color * wear[..., None]
    # Transverse cracks every few metres on some stretches, more on old roads; most of them sealed.
    rid = props["id"][r]
    k = np.floor(s / 9.0)
    chance = .10 + .35 * age
    there = ok & (M.hash2(rid, k, 61) < chance) & (junction < .6)
    s_k = (k + .15 + .7 * M.hash2(rid, k, 62)) * 9.0
    wiggle = .35 * M.signed(M.value_noise(lat, k, 1.3, 63)) + .08 * M.signed(M.value_noise(lat, k, .3, 64))
    a = -half + M.hash2(rid, k, 65) * half
    b = half - M.hash2(rid, k, 66) * half * .8
    span = (lat > a) & (lat < b)
    sealed = M.hash2(rid, k, 67) < .7
    d = s - s_k - wiggle
    cover = np.where(sealed, M.line_cover(d, .028, px), M.line_cover(d, .006, px) * .7) * (there & span)
    # Longitudinal cracks along the joints between paving passes (the lane lines), on some stretches.
    kb = np.clip(np.round(pos), 1, np.maximum(lanes - 1, 1))
    segment = np.floor(s / 28.0)
    there2 = ok & (lanes > 1) & (M.hash2(rid * 7 + kb, segment, 68) < .04 + .16 * age) & (junction < .5)
    piece = (s / 28.0 - segment)
    there2 = there2 & (piece > .15 + .3 * M.hash2(rid * 7 + kb, segment, 77)) & (piece < .55 + .4 * M.hash2(rid * 7 + kb, segment, 78))
    wig2 = .07 * M.signed(M.value_noise(s, kb, 2.0, 69)) + .03 * M.signed(M.value_noise(s, kb, .5, 70))
    d2 = (pos - kb) * lw + .18 + wig2
    cover2 = M.line_cover(d2, .025, px) * there2
    cover = np.maximum(cover, cover2)
    sealant = M.tint(M.rgb("sealant"), 1 + .1 * M.signed(M.cell_random(e, n, px, 71)))
    color = M.mix(color, sealant, cover * .85)
    # Trench cuts: a strip of newer asphalt across part of the road every hundred metres or so, edges sealed.
    k3 = np.floor(s / 45.0)
    there3 = ok & (M.hash2(rid, k3, 72) < .22) & (junction < .3)
    s3 = (k3 + .2 + .6 * M.hash2(rid, k3, 73)) * 45.0
    w3 = .45 + .35 * M.hash2(rid, k3, 74)
    a3 = -half + M.hash2(rid, k3, 75) * half
    b3 = np.where(M.hash2(rid, k3, 76) < .5, half, a3 + half)
    inside3 = there3 & (np.abs(s - s3) < w3) & (lat > a3) & (lat < b3)
    if inside3.any():
        fresh = M.asphalt(e, n, np.full(e.shape, .05), px, seed=9)
        color = np.where(inside3[..., None], fresh, color)
        edge3 = np.maximum(M.line_cover(np.abs(s - s3) - w3, .02, px) * ((lat > a3) & (lat < b3)),
                           np.maximum(M.line_cover(lat - a3, .02, px), M.line_cover(lat - b3, .02, px)) * (np.abs(s - s3) < w3)) * there3
        color = M.mix(color, sealant, edge3 * .8)
    return color


def patches(f, paint, R):
    """Repairs from the database: a saw-cut rectangle of asphalt of another age, its edges sealed."""
    geoms, props = f.query("patch")
    e, n, px = f.e, f.n, f.mpp
    for geom, prop in zip(geoms, props):
        cover = f.mask([geom])
        if cover is None:
            continue
        tone = prop.get("tone", 0)
        age = float(np.clip(.45 + .5 * tone, .02, .98))
        paint.over(cover, lambda ix: M.asphalt(e[ix], n[ix], age, px, seed=11))
        outline = f.mask([geom], outline=.05)
        if outline is not None:
            paint.over(outline * cover, lambda ix: M.tint(M.rgb("sealant"), np.ones(ix[0].shape)), alpha=.8)


def road_paint(f, paint, R):
    """Crosswalks, lines, arrows: worn where the wheels run and near junctions, the aggregate breaking it."""
    e, n, px = f.e, f.n, f.mpp
    props = G["road_props"]
    r = np.maximum(R["road"], 0)
    pos = (props["half"][r] - R["lat"]) / props["lane_w"][r]
    frac = pos - np.floor(pos)
    wheels = np.exp(-((frac - .23) / .09) ** 2) + np.exp(-((frac - .77) / .09) ** 2)
    base_wear = .12 + .30 * M.fbm(e, n, 6, 2, 85)
    for seed, (name, color) in enumerate((("crosswalk", "white"), ("white", "white"), ("yellow", "yellow"), ("blue", "blue"))):
        geoms, _ = f.query(name)
        if not geoms:
            continue
        cover = f.mask(geoms)
        if cover is None:
            continue
        wear = base_wear + .25 * R["junction"] + (.35 if name == "crosswalk" else .15) * wheels
        if name == "crosswalk":
            wear = wear + .1
        holder = {}

        def fn(ix, color=color):
            c, a = M.paint(e[ix], n[ix], color, np.clip(wear[ix], 0, 1), px, seed=10 * seed)
            holder["a"] = a
            return c
        ix = np.nonzero(cover > .003)
        if ix[0].size == 0:
            continue
        c = fn(ix)
        w = (cover[ix] * holder["a"])[:, None]
        paint.canvas[ix] = paint.canvas[ix] * (1 - w) + c * w


def drain(e, n, angle, px):
    u, v = M.rotate(e, n, angle)
    slots = .75 + .25 * np.sin(u / .05 * np.pi)
    return M.tint(M.rgb("iron"), slots * (1 + .06 * M.signed(M.cell_random(e, n, px, 92))))


def manholes(f, paint):
    if G["manhole_tree"] is None:
        return
    e, n, px = f.e, f.n, f.mpp
    for i in G["manhole_tree"].query(box(*f.box).buffer(1)):
        c = G["manholes"][i]
        x0, x1 = int(max(0, (c.x - .5 - f.w0) / px)), int(min(f.size, (c.x + .5 - f.w0) / px + 1))
        y0, y1 = int(max(0, (f.n0 - c.y - .5) / px)), int(min(f.size, (f.n0 - c.y + .5) / px + 1))
        if x0 >= x1 or y0 >= y1:
            continue
        sl = (slice(y0, y1), slice(x0, x1))
        d = np.hypot(e[sl] - c.x, n[sl] - c.y)
        color, disc = M.manhole(d, px, M.cell_random(e[sl], n[sl], px, 93 + i % 7))
        a = disc[..., None]
        paint.canvas[sl] = paint.canvas[sl] * (1 - a) + color * a


def trees(f, paint, angle):
    """Under every tree: its soft shade to the north-north-east and, in paving, a cast iron grate. No crowns."""
    if G["tree_tree"] is None:
        return
    e, n, px = f.e, f.n, f.mpp
    shade = np.zeros((f.size, f.size))
    for i in G["tree_tree"].query(box(*f.box).buffer(14)):
        tx, ty, crown, height, grate = G["trees"][i]
        k = float(np.clip(height / 9.0, .6, 1.7))
        sx, sy = tx + SHADE_OFFSET[0] * k, ty + SHADE_OFFSET[1] * k
        radius = crown / 2 * .9
        reach = radius * 1.8 + 1
        x0, x1 = int(max(0, (sx - reach - f.w0) / px)), int(min(f.size, (sx + reach - f.w0) / px + 1))
        y0, y1 = int(max(0, (f.n0 - sy - reach) / px)), int(min(f.size, (f.n0 - sy + reach) / px + 1))
        if x0 < x1 and y0 < y1:
            sl = (slice(y0, y1), slice(x0, x1))
            d = np.hypot(e[sl] - sx, n[sl] - sy)
            # leaves let light through: the shade is dappled, darker in the middle, soft at its edge
            dapple = .75 + .25 * M.fbm(e[sl], n[sl], .7, 2, 97 + i % 11)
            s = M.smoothstep(radius * 1.25, radius * .45, d) * dapple
            shade[sl] = np.maximum(shade[sl], s)
        if grate == "pit":
            radius = float(np.clip(crown * .16, .6, 1.1))
            x0, x1 = int(max(0, (tx - radius - .3 - f.w0) / px)), int(min(f.size, (tx + radius + .3 - f.w0) / px + 1))
            y0, y1 = int(max(0, (f.n0 - ty - radius - .3) / px)), int(min(f.size, (f.n0 - ty + radius + .3) / px + 1))
            if x0 < x1 and y0 < y1:
                sl = (slice(y0, y1), slice(x0, x1))
                d = np.hypot(e[sl] - tx, n[sl] - ty)
                color, cover = M.tree_pit(d, radius, px, e[sl], n[sl])
                w = cover[..., None]
                paint.canvas[sl] = paint.canvas[sl] * (1 - w) + color * w
        elif grate == "grate":
            half = .7
            x0, x1 = int(max(0, (tx - 1 - f.w0) / px)), int(min(f.size, (tx + 1 - f.w0) / px + 1))
            y0, y1 = int(max(0, (f.n0 - ty - 1) / px)), int(min(f.size, (f.n0 - ty + 1) / px + 1))
            if x0 < x1 and y0 < y1:
                sl = (slice(y0, y1), slice(x0, x1))
                cy, cx = int(np.clip((f.n0 - ty) / px, 0, f.size - 1)), int(np.clip((tx - f.w0) / px, 0, f.size - 1))
                a = angle[cy, cx]
                u, v = M.rotate(e[sl] - tx, n[sl] - ty, a)
                color, cover = M.tree_grate(u, v, half, px, seed=i % 13)
                w = cover[..., None]
                paint.canvas[sl] = paint.canvas[sl] * (1 - w) + color * w
    paint.canvas *= (1 - .22 * shade)[..., None]


def save(out, z, x, y, rgba, quality):
    path = out / str(z) / str(x) / f"{y}.webp"
    path.parent.mkdir(parents=True, exist_ok=True)
    if rgba[..., 3].min() == 255:
        Image.fromarray(rgba[..., :3], "RGB").save(path, "WEBP", quality=quality, method=5)
    else:
        Image.fromarray(rgba, "RGBA").save(path, "WEBP", quality=quality, method=5)


def work(task):
    z, x, y, out, quality = task
    z, x, y, rgba = render(z, x, y)
    # Every tile inside the place's rectangle is written, a clear one too: the map asks for all of them.
    save(Path(out), z, x, y, rgba, quality)
    return z, x, y, True


def pyramid(out, place, half, top, bottom, quality):
    west, south = place.from_local(-half, -half)
    east, north = place.from_local(half, half)
    for z in range(top - 1, bottom - 1, -1):
        columns, rows = tiles_covering(z, west, south, east, north)
        for x in columns:
            for y in rows:
                tile = Image.new("RGBA", (2 * TILE, 2 * TILE), (0, 0, 0, 0))
                for dx in (0, 1):
                    for dy in (0, 1):
                        child = out / str(z + 1) / str(2 * x + dx) / f"{2 * y + dy}.webp"
                        if child.exists():
                            tile.paste(Image.open(child).convert("RGBA"), (dx * TILE, dy * TILE))
                small = tile.resize((TILE, TILE), Image.BOX)
                arr = np.asarray(small)
                path = out / str(z) / str(x) / f"{y}.webp"
                path.parent.mkdir(parents=True, exist_ok=True)
                if arr[..., 3].min() == 255:
                    small.convert("RGB").save(path, "WEBP", quality=quality, method=5)
                else:
                    small.save(path, "WEBP", quality=quality, method=5)
        print("level", z, "done", flush=True)


def main():
    cli = argparse.ArgumentParser()
    cli.add_argument("db", type=Path)
    cli.add_argument("out", type=Path)
    cli.add_argument("--place", default="place")
    cli.add_argument("--zoom", type=int, default=21)
    cli.add_argument("--min-zoom", type=int, default=15)
    cli.add_argument("--feather", type=float, default=120)
    cli.add_argument("--workers", type=int, default=8)
    cli.add_argument("--quality", type=int, default=72, help="webp quality of the finest level (coarser ones 84)")
    cli.add_argument("--only", help="x0,y0,x1,y1 in true metres from the origin: draw only these finest tiles (no pyramid)")
    args = cli.parse_args()
    started = time.time()
    db = pickle.loads(args.db.read_bytes())
    trees_file = args.db.parent / "trees3d.json"
    trees_bytes = trees_file.read_bytes() if trees_file.exists() else b""
    place = Place(*db["origin"])
    half = db["half"]
    if args.only:
        x0, y0, x1, y1 = map(float, args.only.split(","))
        (west, south), (east, north) = place.from_local(x0, y0), place.from_local(x1, y1)
    else:
        (west, south), (east, north) = place.from_local(-half, -half), place.from_local(half, half)
    columns, rows = tiles_covering(args.zoom, west, south, east, north)
    tasks = [(args.zoom, x, y, str(args.out), args.quality) for x in columns for y in rows]
    print(len(tasks), "tiles at level", args.zoom, flush=True)
    done = 0
    with Pool(args.workers, initializer=init, initargs=(str(args.db), half, args.feather, args.place)) as pool:
        for _ in pool.imap_unordered(work, tasks, chunksize=4):
            done += 1
            if done % 500 == 0:
                print(done, "of", len(tasks), f"{time.time() - started:.0f} s", flush=True)
    print("finest level", f"{time.time() - started:.0f} s", flush=True)
    if args.only:
        return
    pyramid(args.out, place, half, args.zoom, args.min_zoom, 84)
    (lon0, lat0), (lon1, lat1) = inverse(*place.from_local(-half, -half)), inverse(*place.from_local(half, half))
    # The version names what the tiles were drawn from and with: the database, trees, this drawing and the materials.
    stamp = hashlib.sha256(args.db.read_bytes() + (HERE / "render_ground.py").read_bytes() + (HERE / "materials.py").read_bytes()
                           + ((HERE / "places" / f"{args.place}.json").read_bytes() if (HERE / "places" / f"{args.place}.json").exists() else b"")
                           + trees_bytes).hexdigest()[:12]
    manifest = {"schema_version": 1, "place": args.place, "version": f"{datetime.date.today():%Y%m%d}-{stamp}",
                "bounds": {"west": lon0, "south": lat0, "east": lon1, "north": lat1}, "minimum_level": args.min_zoom,
                "maximum_level": args.zoom, "format": "webp", "feather_m": args.feather,
                "credit": "지면 DB: OpenStreetMap 기여자, AeroDT", "rules_version": db.get("rules")}
    (args.out / "manifest.json").write_text(json.dumps(manifest, ensure_ascii=False, indent=1), encoding="utf-8")
    # The index the map reads first, so a place without a ground of its own costs it no failed request.
    index_path = args.out.parent / "index.json"
    index = json.loads(index_path.read_text(encoding="utf-8")) if index_path.exists() else {"schema_version": 1, "places": {}}
    index["places"][args.place] = {"version": manifest["version"], "bounds": manifest["bounds"]}
    index_path.write_text(json.dumps(index, ensure_ascii=False, indent=1), encoding="utf-8")
    print(json.dumps(manifest, ensure_ascii=False))
    print("total", f"{time.time() - started:.0f} s", flush=True)


if __name__ == "__main__":
    main()
