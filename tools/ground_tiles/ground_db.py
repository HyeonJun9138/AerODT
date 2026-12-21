"""Ground tiles, step 2: the ground database of one place, read from OpenStreetMap by rules
(the design the learned models will later refine: Desktop 2_프로젝트/AerODT_지면인식AI/00_방법론/설계_규약.md).

What the ground of the place is made of, as polygons in true metres east and north of the place's origin, each with
its class, where it came from and how sure that is: carriageways at the width their lanes give, the curb returns at
junctions, traffic islands, sidewalks (mapped, tagged on the road, or the paved frontage of a city block), plazas,
paths, parking, grass, planting, wood, sand, water, building pads; and the road markings a Korean street has: the
double yellow centre line, dashed white lane lines that turn solid before a junction, blue bus-lane lines, zebra
crosswalks where the map has crossings, stop lines on the approach side, straight arrows, wheel tracks, repair patches,
manholes and drains. Written as GeoJSON (WGS84) layers and a pickle of the same in local metres for the renderer.

    python -I ground_db.py <osm json> <output folder> --origin LON LAT --half M [--overrides overrides.json]
"""
import argparse
import json
import math
import pickle
import random
import sys
from collections import defaultdict
from pathlib import Path

import numpy as np
import shapely
from shapely import STRtree
from shapely.geometry import LineString, MultiPolygon, Point, Polygon, box, mapping
from shapely.ops import substring, unary_union

sys.path.insert(0, str(Path(__file__).resolve().parent))
from webmercator import R, Place  # noqa: E402

RULES_VERSION = 1
LANE_W = {"motorway": 3.5, "trunk": 3.3, "primary": 3.3, "secondary": 3.2, "tertiary": 3.1, "unclassified": 2.9,
          "residential": 2.9, "living_street": 2.8, "service": 3.0, "busway": 3.3}
DEFAULT_LANES = {"motorway": (6, 3), "trunk": (4, 3), "primary": (4, 3), "secondary": (4, 2), "tertiary": (2, 2),
                 "unclassified": (2, 1), "residential": (2, 1), "living_street": (1, 1), "service": (1, 1), "busway": (2, 1)}
GUTTER = {"motorway": .5, "trunk": .3, "primary": .3, "secondary": .3, "tertiary": .25}
MARKED = {"motorway", "trunk", "primary", "secondary", "tertiary", "busway"}
ARTERIAL = {"motorway", "trunk", "primary", "secondary", "tertiary"}
# Lane markings stop only where arterials meet: a side street joining one does not cut its lanes.
JUNCTION_ROADS = ARTERIAL | {"busway"}
CURB_RETURN_M = 3.0
FRONTAGE_M = 7.0
DASH, GAP = 3.0, 5.0              # urban lane line: 3 m paint, 5 m gap
LINE_W = .15
SOLID_BEFORE_JUNCTION_M = 25.0
STOP_LINE_W, STOP_BACK_M = .45, 2.0
BAR_W, BAR_GAP = .5, .5           # zebra bars and the gaps between them, across the road


def number(value):
    try:
        return float(str(value).split(";")[0].replace("m", "").strip())
    except (TypeError, ValueError):
        return None


def road_profile(tags):
    hw = tags["highway"]
    base = hw.replace("_link", "")
    link = hw.endswith("_link")
    one = tags.get("oneway")
    oneway = one in ("yes", "1", "true", "-1") or tags.get("junction") in ("roundabout", "circular") or base == "motorway" \
        or (link and one is None)
    lanes = number(tags.get("lanes"))
    lanes = int(lanes) if lanes and lanes > 0 else (1 if link else DEFAULT_LANES[base][1 if oneway else 0])
    lane_w = LANE_W[base]
    width = number(tags.get("width"))
    if base == "service":
        kind = tags.get("service")
        width = width or {"parking_aisle": 6.0, "alley": 3.0, "driveway": 3.5}.get(kind, 4.0)
        lanes = 1 if oneway else 2
        lane_w = width / lanes
    if base == "living_street":
        width = width or 4.0
    gutter = GUTTER.get(base, 0.0)
    paved = lanes * lane_w
    if width is None:
        width = paved + 2 * gutter
    else:
        paved = max(1.0, width - 2 * gutter)
        lane_w = paved / lanes
    forward = number(tags.get("lanes:forward"))
    backward = number(tags.get("lanes:backward"))
    if oneway:
        forward, backward = lanes, 0
    elif forward and backward:
        forward, backward = int(forward), int(backward)
    elif forward:
        forward, backward = int(forward), max(0, lanes - int(forward))
    elif backward:
        backward, forward = int(backward), max(0, lanes - int(backward))
    else:
        backward = lanes // 2
        forward = lanes - backward
    marked = base in MARKED or (base in ("residential", "unclassified") and "lanes" in tags and lanes >= 2)
    return {"class": hw, "base": base, "link": link, "oneway": oneway, "reverse": one == "-1", "lanes": lanes,
            "forward": forward, "backward": backward, "lane_w": lane_w, "paved_w": paved, "width": width,
            "marked": marked, "width_source": "osm:width" if "width" in tags else ("osm:lanes" if "lanes" in tags else "rule")}


def excluded_road(tags):
    if tags.get("tunnel") in ("yes", "building_passage", "culvert", "covered") or tags.get("covered") == "yes":
        return True
    layer = number(tags.get("layer")) or 0
    if layer < 0 or (tags.get("bridge") == "yes" and layer >= 2):
        return True
    return tags.get("area") == "yes" or tags.get("highway") in ("construction", "proposed")


def polygons(geom):
    if geom is None or geom.is_empty:
        return []
    if isinstance(geom, Polygon):
        return [geom]
    if isinstance(geom, MultiPolygon):
        return list(geom.geoms)
    return [g for g in getattr(geom, "geoms", []) if isinstance(g, Polygon)]


class Builder:
    def __init__(self, osm, origin, half, seed=20261217):
        self.place = Place(*origin)
        self.half = half
        self.extent = box(-half, -half, half, half)
        self.work = self.extent.buffer(120, join_style=2)
        self.random = random.Random(seed)
        self.osm = osm
        self.features = defaultdict(list)   # layer -> [(geometry in local metres, properties)]
        self.stats = defaultdict(int)

    # ------------------------------------------------------------------ helpers
    def local(self, lon, lat):
        return self.place.local(*self.place.mercator(lon, lat))

    def line(self, coords):
        return LineString([self.local(*c) for c in coords])

    def area(self, polygon):
        rings = [[self.local(*c) for c in ring] for ring in polygon]
        if len(rings[0]) < 4:
            return None
        shape = Polygon(rings[0], [r for r in rings[1:] if len(r) >= 4])
        return shape if shape.is_valid else shape.buffer(0)

    def add(self, layer, geom, **props):
        for part in polygons(geom.intersection(self.work)) if not isinstance(geom, Point) else [geom]:
            if isinstance(part, Polygon) and part.area < .05:
                continue
            self.features[layer].append((part, props))
            self.stats[layer] += 1

    # ------------------------------------------------------------------ build
    def build(self):
        self.read_roads()
        self.read_areas()
        self.read_paths()
        self.junctions()
        self.carriageway()
        self.sidewalks()
        self.crosswalks()
        self.markings()
        self.details()
        self.trees()
        return self

    def read_roads(self):
        self.roads = []
        for way in self.osm["lines"]:
            tags = way["tags"]
            hw = tags.get("highway")
            if hw is None or hw.replace("_link", "") not in LANE_W or excluded_road(tags):
                continue
            geom = self.line(way["coords"])
            if not geom.intersects(self.work):
                continue
            profile = road_profile(tags)
            if profile["reverse"]:
                geom = LineString(list(geom.coords)[::-1])
            self.roads.append({"id": way["id"], "nodes": way["nodes"] if not profile["reverse"] else way["nodes"][::-1],
                               "line": geom, "tags": tags, **profile})
        self.stats["roads"] = len(self.roads)

    def read_areas(self):
        self.areas = defaultdict(list)
        for item in self.osm["areas"]:
            t = item["tags"]
            shapes = [self.area(p) for p in item["polygons"]]
            shape = unary_union([s for s in shapes if s is not None and not s.is_empty])
            if shape.is_empty or not shape.intersects(self.work):
                continue
            ident = f"osm:{'way' if item['from_way'] else 'relation'}/{item['id']}"
            kind = None
            if "building" in t and t.get("building") not in ("no",):
                kind = "building"
            elif t.get("area:highway") == "traffic_island":
                kind = "island"
            elif t.get("highway") in ("pedestrian", "footway") or t.get("place") == "square" or t.get("area:highway") in ("footway", "pedestrian"):
                kind = "plaza" if (t.get("place") == "square" or "광장" in t.get("name", "")) else "pedestrian"
            elif t.get("amenity") == "parking" and t.get("parking") in (None, "surface") and t.get("location") != "underground":
                kind = "parking"
            elif t.get("amenity") == "parking_space":
                kind = "parking_space"
            elif t.get("natural") == "water" or "water" in t or t.get("waterway") == "riverbank" or t.get("amenity") == "fountain":
                kind = "water"
            elif t.get("leisure") == "pitch":
                kind = "pitch_grass" if t.get("surface") in (None, "grass", "artificial_turf") else "pitch_hard"
            elif t.get("leisure") == "playground":
                kind = "playground"
            elif t.get("leisure") == "garden" or t.get("landuse") == "flowerbed":
                kind = "planting"
            elif t.get("landuse") in ("grass", "meadow", "village_green") or t.get("natural") in ("grassland",) or t.get("leisure") == "park":
                kind = "grass"
            elif t.get("natural") in ("wood", "scrub") or t.get("landuse") == "forest":
                kind = "wood"
            elif t.get("natural") == "sand" or t.get("surface") in ("sand", "dirt", "compacted", "gravel", "fine_gravel"):
                kind = "sand"
            elif t.get("natural") in ("bare_rock", "rock"):
                kind = "rock"
            elif t.get("landuse") == "construction":
                kind = "construction"
            elif t.get("historic") in ("castle", "palace") or t.get("historic") == "archaeological_site":
                kind = "palace_ground"
            if kind:
                self.areas[kind].append((shape, {"id": ident, "source": "osm", "osm_tags": {k: v for k, v in t.items() if not k.startswith("name:")}}))
        for kind, items in self.areas.items():
            self.stats["area_" + kind] = len(items)

    def read_paths(self):
        self.paths = []
        self.sidewalk_lines = []
        self.crossings = []
        for way in self.osm["lines"]:
            t = way["tags"]
            hw = t.get("highway")
            if hw not in ("footway", "path", "pedestrian", "cycleway", "steps", "corridor", "bridleway", "track"):
                continue
            if t.get("tunnel") in ("yes",) or (number(t.get("layer")) or 0) < 0 or t.get("indoor") == "yes" or hw == "corridor":
                continue
            geom = self.line(way["coords"])
            if not geom.intersects(self.work):
                continue
            if t.get("footway") == "crossing" or t.get("crossing") or t.get("cycleway") == "crossing":
                self.crossings.append({"id": way["id"], "line": geom, "tags": t})
            elif t.get("footway") == "sidewalk":
                self.sidewalk_lines.append({"id": way["id"], "line": geom, "tags": t})
            else:
                self.paths.append({"id": way["id"], "line": geom, "tags": t, "kind": hw})

    def junctions(self):
        """Nodes where three or more road arms meet, and the area of the junction around them."""
        arms = defaultdict(int)
        where = {}
        for road in self.roads:
            if road["base"] not in JUNCTION_ROADS:
                continue
            nodes, coords = road["nodes"], list(road["line"].coords)
            if len(nodes) != len(coords):
                continue
            for index, node in enumerate(nodes):
                arms[node] += 1 if index in (0, len(nodes) - 1) else 2
                where[node] = coords[index]
        widths = defaultdict(float)
        for road in self.roads:
            for node in road["nodes"]:
                if arms.get(node, 0) >= 3:
                    widths[node] = max(widths[node], road["width"])
        self.junction_points = [(where[n], widths[n]) for n, count in arms.items() if count >= 3]
        zones = [Point(p).buffer(w / 2 + 2.0) for p, w in self.junction_points]
        # A large junction has several nodes (each carriageway of a divided road crosses the other road on its own):
        # the junction is the hull of the circles round the nodes of one cluster, so no lane line runs through its box.
        merged = unary_union(zones) if zones else Polygon()
        self.junction_zone = unary_union([part.convex_hull for part in polygons(merged)]) if zones else Polygon()
        self.junction_tree = STRtree([Point(p) for p, _ in self.junction_points]) if self.junction_points else None
        self.stats["junctions"] = len(self.junction_points)

    def nearest_junction(self, point, within=60.0):
        if self.junction_tree is None:
            return None
        index = self.junction_tree.query_nearest(point, max_distance=within)
        return None if len(index) == 0 else self.junction_tree.geometries[index[0]]

    def carriageway(self):
        pieces = [r["line"].buffer(r["width"] / 2, cap_style="round", join_style="round", quad_segs=6) for r in self.roads]
        union = unary_union(pieces)
        # Curb returns: what a 3 m rolling disc cannot reach inside the corners of the union is road too.
        self.road = union.buffer(CURB_RETURN_M, quad_segs=6).buffer(-CURB_RETURN_M, quad_segs=6)
        islands = unary_union([s for s, _ in self.areas.get("island", [])]) if self.areas.get("island") else Polygon()
        self.road = self.road.difference(islands)
        for part in polygons(self.road):
            self.add("carriageway", part, cls="carriageway", source="osm+rule", confidence=.7, rules=RULES_VERSION)
        for shape, props in self.areas.get("island", []):
            self.add("islands", shape, cls="island", **props, confidence=.9)

    def sidewalks(self):
        occupied = [self.road]
        bands = []
        for item in self.sidewalk_lines:
            width = number(item["tags"].get("width")) or 3.0
            bands.append((item["line"].buffer(width / 2, cap_style="flat", join_style="round"), {"id": f"osm:way/{item['id']}", "source": "osm", "width_m": width}))
        for road in self.roads:
            t = road["tags"]
            side = t.get("sidewalk") or t.get("sidewalk:both")
            left = t.get("sidewalk:left") or (side if side in ("both", "left", "yes") else None)
            right = t.get("sidewalk:right") or (side if side in ("both", "right", "yes") else None)
            width = 3.5 if road["base"] in ARTERIAL else 2.5
            for flag, sign in ((left, 1), (right, -1)):
                if flag in ("both", "left", "right", "yes"):
                    edge = road["line"].offset_curve(sign * road["width"] / 2)
                    if not edge.is_empty:
                        band = edge.buffer(sign * width, single_sided=True)
                        bands.append((band, {"id": f"rule:sidewalk/{road['id']}/{'left' if sign > 0 else 'right'}", "source": "rule", "width_m": width}))
        mapped = unary_union([b for b, _ in bands]) if bands else Polygon()
        blocking = unary_union([s for k in ("building", "water", "plaza", "pedestrian") for s, _ in self.areas.get(k, [])])
        for band, props in bands:
            self.add("sidewalks", band.difference(self.road).difference(blocking), cls="sidewalk", confidence=.75, **props)
        # The paved frontage of a city block: what lies within a few metres of the carriageway and is nothing else.
        others = unary_union([s for k in ("building", "water", "plaza", "pedestrian", "grass", "planting", "wood", "parking",
                                          "pitch_grass", "pitch_hard", "playground") for s, _ in self.areas.get(k, [])])
        frontage = self.road.buffer(FRONTAGE_M, quad_segs=4).difference(self.road).difference(others).difference(mapped)
        self.add("sidewalks", frontage, cls="sidewalk", id="rule:frontage", source="rule", confidence=.5, width_m=FRONTAGE_M)

    def crosswalks(self):
        self.crosswalk_bands = []
        road_tree = STRtree([r["line"] for r in self.roads])
        count = 0
        items = [(c["line"], c["tags"], f"osm:way/{c['id']}") for c in self.crossings]
        mapped_lines = unary_union([c["line"] for c in self.crossings]) if self.crossings else None
        for point in self.osm["points"]:
            t = point["tags"]
            if t.get("highway") != "crossing" or t.get("crossing") in ("unmarked", "no"):
                continue
            at = Point(self.local(*point["at"]))
            if not at.within(self.work) or (mapped_lines is not None and mapped_lines.distance(at) < 4):
                continue
            hits = road_tree.query_nearest(at, max_distance=1.5)
            if len(hits) == 0:
                continue
            road = self.roads[hits[0]]
            d = self.direction(road["line"], at)
            normal = (-d[1], d[0])
            half = road["width"] / 2 + 1
            items.append((LineString([(at.x - normal[0] * half, at.y - normal[1] * half), (at.x + normal[0] * half, at.y + normal[1] * half)]),
                          t, f"osm:node/{point['id']}"))
        for line, tags, ident in items:
            inside = line.intersection(self.road)
            for piece in [g for g in getattr(inside, "geoms", [inside]) if isinstance(g, LineString)]:
                if piece.length < 2.5:
                    continue
                hits = road_tree.query(piece, predicate="intersects")
                crossed = [self.roads[i] for i in hits]
                if not crossed:
                    continue
                wide = max(crossed, key=lambda r: r["width"])
                band_w = number(tags.get("crossing:width")) or (6.0 if wide["base"] in ("primary", "trunk", "secondary") else 4.5 if wide["base"] == "tertiary" else 4.0)
                (x0, y0), (x1, y1) = piece.coords[0], piece.coords[-1]
                length = math.hypot(x1 - x0, y1 - y0)
                u = ((x1 - x0) / length, (y1 - y0) / length)
                v = (-u[1], u[0])
                bars = []
                s = .6
                while s + BAR_W <= length - .6:
                    cx, cy = x0 + u[0] * (s + BAR_W / 2), y0 + u[1] * (s + BAR_W / 2)
                    hx, hy = u[0] * BAR_W / 2, u[1] * BAR_W / 2
                    wx, wy = v[0] * band_w / 2, v[1] * band_w / 2
                    bars.append(Polygon([(cx - hx - wx, cy - hy - wy), (cx + hx - wx, cy + hy - wy), (cx + hx + wx, cy + hy + wy), (cx - hx + wx, cy - hy + wy)]))
                    s += BAR_W + BAR_GAP
                if not bars:
                    continue
                zebra = unary_union(bars).intersection(self.road)
                self.add("crosswalks", zebra, cls="crosswalk", id=ident, source="osm+rule", confidence=.8, band_width_m=band_w)
                band = piece.buffer(band_w / 2, cap_style="flat")
                self.crosswalk_bands.append((band, piece, crossed, band_w))
                count += 1
        self.crosswalk_zone = unary_union([b.buffer(.8) for b, *_ in self.crosswalk_bands]) if self.crosswalk_bands else Polygon()
        self.stats["crosswalk_pieces"] = count

    @staticmethod
    def direction(line, point):
        s = line.project(point)
        a = line.interpolate(max(0.0, s - 2))
        b = line.interpolate(min(line.length, s + 2))
        dx, dy = b.x - a.x, b.y - a.y
        n = math.hypot(dx, dy) or 1.0
        return dx / n, dy / n

    def strip(self, line, offset, width):
        """A painted strip along a road at a lateral offset (+ is left of the way's direction)."""
        shifted = line.offset_curve(offset, quad_segs=4, join_style="round") if abs(offset) > 1e-3 else line
        return shifted

    def dashes(self, line, phase=0.0):
        parts = []
        s = phase % (DASH + GAP)
        while s < line.length:
            e = min(line.length, s + DASH)
            if e - s > .5:
                parts.append(substring(line, s, e))
            s += DASH + GAP
        return parts

    def markings(self):
        no_paint = unary_union([self.junction_zone, self.crosswalk_zone])
        near_junction = self.junction_zone.buffer(SOLID_BEFORE_JUNCTION_M)
        stop_lines = []
        for band, piece, crossed, band_w in self.crosswalk_bands:
            for road in crossed:
                if not road["marked"] and road["base"] not in ("residential", "unclassified"):
                    continue
                hit = road["line"].intersection(piece)
                if hit.is_empty:
                    continue
                p = hit if isinstance(hit, Point) else hit.centroid if not hasattr(hit, "geoms") else list(hit.geoms)[0]
                d = self.direction(road["line"], p)
                n = (-d[1], d[0])
                half = road["paved_w"] / 2
                center = half - road["backward"] * road["lane_w"] if not road["oneway"] else None
                spans = []
                back = band_w / 2 + STOP_BACK_M
                if road["oneway"]:
                    spans.append((-1, -half, half))
                else:
                    spans.append((-1, -half, center))
                    spans.append((1, center, half))
                for sign, a, b in spans:
                    cx, cy = p.x + sign * d[0] * back, p.y + sign * d[1] * back
                    if a >= b:
                        continue
                    junction = self.nearest_junction(Point(cx, cy))
                    if junction is not None and junction.distance(Point(cx, cy)) < junction.distance(p):
                        continue
                    quad = Polygon([(cx + n[0] * a - d[0] * STOP_LINE_W / 2, cy + n[1] * a - d[1] * STOP_LINE_W / 2),
                                    (cx + n[0] * b - d[0] * STOP_LINE_W / 2, cy + n[1] * b - d[1] * STOP_LINE_W / 2),
                                    (cx + n[0] * b + d[0] * STOP_LINE_W / 2, cy + n[1] * b + d[1] * STOP_LINE_W / 2),
                                    (cx + n[0] * a + d[0] * STOP_LINE_W / 2, cy + n[1] * a + d[1] * STOP_LINE_W / 2)])
                    stop_lines.append((quad, road, sign, (cx, cy), d, a, b))
                    self.add("markings", quad.intersection(self.road), cls="stop_line", color="white", source="rule", confidence=.6,
                             road=f"osm:way/{road['id']}")
        self.stop_points = stop_lines
        for road in self.roads:
            if not road["marked"]:
                continue
            line = road["line"]
            half = road["paved_w"] / 2
            lw = road["lane_w"]
            ident = f"osm:way/{road['id']}"
            painted = []
            if road["base"] == "busway":
                for side in (1, -1):
                    painted.append(("bus_blue", self.strip(line, side * (half - .2), LINE_W), "solid"))
                if not road["oneway"]:
                    for off in (.125, -.125):
                        painted.append(("center_yellow", self.strip(line, off, LINE_W), "solid"))
            elif road["oneway"]:
                if road["base"] in ARTERIAL and not road["link"]:
                    painted.append(("center_yellow", self.strip(line, half - .25, LINE_W), "solid"))
                for k in range(1, road["lanes"]):
                    painted.append(("lane_white", self.strip(line, half - k * lw, LINE_W), "dashed"))
            else:
                center = half - road["backward"] * lw
                for off in (center + .125, center - .125):
                    painted.append(("center_yellow", self.strip(line, off, LINE_W), "solid"))
                for k in range(1, road["forward"]):
                    painted.append(("lane_white", self.strip(line, -half + k * lw, LINE_W), "dashed"))
                for k in range(1, road["backward"]):
                    painted.append(("lane_white", self.strip(line, half - k * lw, LINE_W), "dashed"))
            for kind, strip, style in painted:
                if strip.is_empty:
                    continue
                color = {"center_yellow": "yellow", "bus_blue": "blue", "lane_white": "white"}[kind]
                if style == "solid":
                    paint = strip.buffer(LINE_W / 2, cap_style="flat").difference(no_paint)
                    self.add("markings", paint.intersection(self.road), cls=kind, color=color, source="rule", confidence=.6, road=ident)
                else:
                    solid = strip.intersection(near_junction)
                    dashed = strip.difference(near_junction)
                    for part in [g for g in getattr(dashed, "geoms", [dashed]) if isinstance(g, LineString) and not g.is_empty]:
                        phase = strip.project(Point(part.coords[0]))
                        for dash in self.dashes(part, -phase):
                            self.add("markings", dash.buffer(LINE_W / 2, cap_style="flat").difference(no_paint).intersection(self.road),
                                     cls=kind, color=color, style="dashed", source="rule", confidence=.5, road=ident)
                    if not solid.is_empty:
                        self.add("markings", solid.buffer(LINE_W / 2, cap_style="flat").difference(no_paint).intersection(self.road),
                                 cls=kind, color=color, style="solid_before_junction", source="rule", confidence=.5, road=ident)
            # Wheel tracks: two darker bands in every lane, where the tyres run.
            if road["base"] != "busway":
                centers = [half - (k + .5) * lw for k in range(road["lanes"])]
                for c in centers:
                    for off in (c + .85, c - .85):
                        track = self.strip(line, off, .7)
                        if not track.is_empty:
                            self.add("wear", track.buffer(.35, cap_style="flat").difference(self.junction_zone).intersection(self.road),
                                     cls="wheel_track", source="rule", confidence=.3, road=ident)
        # Straight arrows in each approach lane, twelve metres behind the stop line.
        for quad, road, sign, (cx, cy), d, a, b in self.stop_points:
            if road["base"] not in ARTERIAL:
                continue
            lw = road["lane_w"]
            n = (-d[1], d[0])
            travel = (-sign * d[0], -sign * d[1])
            k = 0
            while a + (k + .5) * lw < b:
                off = a + (k + .5) * lw
                tip = (cx - travel[0] * 6 + n[0] * off, cy - travel[1] * 6 + n[1] * off)
                arrow = self.arrow(tip, travel)
                self.add("markings", arrow.intersection(self.road).difference(self.junction_zone), cls="arrow", color="white", source="rule",
                         confidence=.3, road=f"osm:way/{road['id']}")
                k += 1

    @staticmethod
    def arrow(tip, travel):
        """A straight-ahead arrow 5 m long whose head ends at `tip`."""
        ux, uy = travel
        vx, vy = -uy, ux
        head, shaft, hw, sw = 1.6, 3.4, .45, .15
        x, y = tip
        base = (x - ux * head, y - uy * head)
        tail = (x - ux * (head + shaft), y - uy * (head + shaft))
        return Polygon([(x, y), (base[0] + vx * hw, base[1] + vy * hw), (base[0] + vx * sw, base[1] + vy * sw),
                        (tail[0] + vx * sw, tail[1] + vy * sw), (tail[0] - vx * sw, tail[1] - vy * sw),
                        (base[0] - vx * sw, base[1] - vy * sw), (base[0] - vx * hw, base[1] - vy * hw)])

    def details(self):
        """Areas by class, paths, and the small things of a street: repair patches, manholes, drains."""
        for kind in ("building", "plaza", "pedestrian", "parking", "water", "grass", "planting", "wood", "sand", "rock",
                     "construction", "palace_ground", "pitch_grass", "pitch_hard", "playground"):
            for shape, props in self.areas.get(kind, []):
                layer = "buildings" if kind == "building" else "surfaces"
                geom = shape if kind in ("building", "water") else shape.difference(self.road) if kind not in ("palace_ground",) else shape
                self.add(layer, geom, cls=kind, confidence=.85, **props)
        for shape, props in self.areas.get("parking_space", []):
            self.add("markings", shape.exterior.buffer(.06).intersection(self.work), cls="parking_line", color="white", source="osm", confidence=.7)
        for path in self.paths:
            t = path["tags"]
            width = number(t.get("width")) or {"cycleway": 1.8, "steps": 2.5, "pedestrian": 4.0, "track": 3.0}.get(path["kind"], 2.0)
            surface = t.get("surface") or ("paving_stones" if path["kind"] in ("pedestrian", "steps") else "unknown")
            self.add("paths", path["line"].buffer(width / 2, cap_style="flat").difference(self.road), cls="path", kind=path["kind"],
                     surface=surface, id=f"osm:way/{path['id']}", source="osm", confidence=.6, width_m=width)
        rnd = self.random
        for road in self.roads:
            if road["base"] in ("service",):
                continue
            line, lw, half = road["line"], road["lane_w"], road["paved_w"] / 2
            s = rnd.uniform(5, 30)
            while s < line.length:
                k = rnd.randrange(road["lanes"])
                off = half - (k + .5) * lw + rnd.uniform(-.5, .5)
                p = line.interpolate(s)
                d = self.direction(line, p)
                n = (-d[1], d[0])
                c = (p.x + n[0] * off, p.y + n[1] * off)
                kind = rnd.random()
                if kind < .45:
                    length, width = rnd.uniform(2, 7), rnd.uniform(1.2, 2.8)
                    q = Polygon([(c[0] + d[0] * sx * length / 2 + n[0] * sy * width / 2, c[1] + d[1] * sx * length / 2 + n[1] * sy * width / 2)
                                 for sx, sy in ((-1, -1), (1, -1), (1, 1), (-1, 1))])
                    self.add("wear", q.intersection(self.road).difference(self.crosswalk_zone), cls="patch", tone=round(rnd.uniform(-1, 1), 2),
                             source="rule", confidence=.1)
                elif kind < .8:
                    self.add("details", Point(c).buffer(.32, quad_segs=6), cls="manhole", source="rule", confidence=.1)
                else:
                    edge = (p.x + n[0] * (half - .3) * (1 if rnd.random() < .5 else -1), p.y + n[1] * (half - .3) * (1 if rnd.random() < .5 else -1))
                    q = Polygon([(edge[0] + d[0] * sx * .45 + n[0] * sy * .2, edge[1] + d[1] * sx * .45 + n[1] * sy * .2)
                                 for sx, sy in ((-1, -1), (1, -1), (1, 1), (-1, 1))])
                    self.add("details", q, cls="drain", source="rule", confidence=.1)
                s += rnd.uniform(18, 40)

    def trees(self):
        paved = unary_union([g for layer in ("sidewalks",) for g, _ in self.features.get(layer, [])] +
                            [s for k in ("plaza", "pedestrian") for s, _ in self.areas.get(k, [])])
        tree_index = STRtree([self.road]) if not self.road.is_empty else None
        for point in self.osm["points"]:
            t = point["tags"]
            if t.get("natural") != "tree":
                continue
            p = Point(self.local(*point["at"]))
            if not p.within(self.work):
                continue
            crown = number(t.get("diameter_crown")) or 6.0
            on_paving = paved.contains(p)
            self.add("trees", p, cls="tree", id=f"osm:node/{point['id']}", crown_m=crown, pit=on_paving, source="osm", confidence=.8)
        self.stats["trees"] = len(self.features["trees"])

    # ------------------------------------------------------------------ output
    def write(self, out):
        out.mkdir(parents=True, exist_ok=True)
        for layer, items in self.features.items():
            features = []
            for geom, props in items:
                features.append({"type": "Feature", "properties": {k: v for k, v in props.items() if k != "osm_tags"} | (
                    {"osm_tags": props["osm_tags"]} if "osm_tags" in props else {}), "geometry": mapping(self.to_wgs84(geom))})
            (out / f"{layer}.geojson").write_text(json.dumps({"type": "FeatureCollection", "features": features}, ensure_ascii=False),
                                                  encoding="utf-8")
        road_lines = [{"type": "Feature", "properties": {"id": f"osm:way/{r['id']}", "name": r["tags"].get("name"), "class": r["class"],
                                                         "oneway": r["oneway"], "lanes_osm": number(r["tags"].get("lanes")),
                                                         "lanes_used": r["lanes"], "forward": r["forward"], "backward": r["backward"],
                                                         "width_rule_m": round(r["width"], 2), "width_source": r["width_source"],
                                                         "lanes_ai": None, "width_ai_m": None, "source": "osm", "checked": False},
                       "geometry": mapping(self.to_wgs84(r["line"]))} for r in self.roads]
        (out / "road_segments.geojson").write_text(json.dumps({"type": "FeatureCollection", "features": road_lines}, ensure_ascii=False),
                                                   encoding="utf-8")
        with open(out / "ground_local.pkl", "wb") as handle:
            pickle.dump({"origin": [self.place.lon, self.place.lat], "half": self.half, "rules": RULES_VERSION,
                         "layers": {k: [(g, {kk: vv for kk, vv in p.items() if kk != "osm_tags"}) for g, p in v] for k, v in self.features.items()},
                         "roads": [{k: v for k, v in r.items() if k not in ("tags",)} | {"name": r["tags"].get("name")} for r in self.roads]}, handle)
        summary = {"origin": [self.place.lon, self.place.lat], "half_m": self.half, "rules_version": RULES_VERSION,
                   "counts": dict(sorted(self.stats.items())), "layers": {k: len(v) for k, v in self.features.items()}}
        (out / "db.json").write_text(json.dumps(summary, ensure_ascii=False, indent=1), encoding="utf-8")
        return summary

    def to_wgs84(self, geom):
        place = self.place

        def convert(coords):
            mx = place.x + coords[:, 0] / place.scale
            my = place.y + coords[:, 1] / place.scale
            return np.column_stack([np.degrees(mx / R), np.degrees(2 * np.arctan(np.exp(my / R)) - np.pi / 2)])
        return shapely.transform(geom, convert)


def main():
    cli = argparse.ArgumentParser()
    cli.add_argument("osm", type=Path)
    cli.add_argument("out", type=Path)
    cli.add_argument("--origin", nargs=2, type=float, required=True)
    cli.add_argument("--half", type=float, default=900)
    args = cli.parse_args()
    osm = json.loads(args.osm.read_text(encoding="utf-8"))
    builder = Builder(osm, tuple(args.origin), args.half).build()
    summary = builder.write(args.out)
    print(json.dumps(summary, ensure_ascii=False, indent=1))


if __name__ == "__main__":
    main()
