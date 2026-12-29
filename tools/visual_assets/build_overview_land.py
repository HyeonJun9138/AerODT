"""Build the map of the land the overview is coloured by (visualization/web/overview_land.js).

From some kilometres up the aerial photographs fall apart: every level and every sheet of them has a season, a veil and
an exposure of its own, and the sea has squares cut out of it. The browser keeps only their fine light and dark there and
takes the colour of the land from this map: how much of a place is wood, town and water, which way it slopes, and one
more thing that tells the parts of each apart (evergreens in a wood, how close a town is built, one field from the next,
how shallow the sea is). What a wood or a field looks like in each season is no business of the map: the colours come
from season_palette.js.

One square picture for each region, finest in its middle and coarser towards its rim, 600 km away, by one simple rule
(`warp` below, the same in the browser), so that one picture serves the whole way from 4 km to 150 km up and as far as
the horizon.

Woods, fields, towns, roads, houses, waters and shores are OpenStreetMap; the lie of the land is the program's own
terrain (FABDEM). Where the extract of the map ends, north of the border, the lie of the land decides alone. Where the
terrain ends too, sea and wood are read from NASA's Blue Marble as the space view has it (build_space_assets.py, public
domain), by what it shows of Korea. No pixel of the map's photographs is in it. Display only, no part of the flight world.

    python tools/visual_assets/build_overview_land.py --pbf <south-korea.osm.pbf> --dem <terrain package>
        --earth data/workspace/space_assets/web/earth/day --cache <scratch.npz>

Reading the extract takes some minutes and needs osmium; with --cache it is done once.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import math
import re
import sys
import time
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parents[2]
DEST = ROOT / "models/visual_assets/environment/overview_land"
# The point the region's plane touches the earth at (GROUND_GRIDS in ground_grids.js) and the middle of its picture.
REGIONS = {
    "capital": {"grid": (127.0, 37.55), "middle": (126.90, 37.53)},
    "ulsan": {"grid": (129.3, 35.55), "middle": (129.27, 35.53)},
}
SIZE = 2048             # pixels on a side
NEAR = 45000.           # metres from the middle at which a pixel covers four times what it does in the middle
REACH = 600000.         # metres from the middle to the rim
FINER = 2               # outlines are painted this many times finer
STEEPEST = .5           # rise in a metre the picture can hold

WOOD, FIELD, PADDY, GLASS, ORCHARD, GRASS, TOWN, INDUSTRY, WATER, FLAT, SAND, ROCK, BUILDING, MARSH, AIRFIELD, PAVED, BARE, SCRUB = range(1, 19)
ROADS = {"motorway": 1, "trunk": 2, "primary": 3, "secondary": 4, "tertiary": 5, "motorway_link": 6, "trunk_link": 6, "primary_link": 6,
         "secondary_link": 6, "residential": 7, "unclassified": 7, "living_street": 7, "service": 8, "pedestrian": 8}
ROAD_WIDTH = {101: 30., 102: 24., 103: 24., 104: 18., 105: 11., 106: 9., 107: 7., 108: 5.}
COAST, RIVER, STREAM, RAIL, RUNWAY, TAXIWAY = 120, 121, 122, 123, 124, 125
SOURCES = [
    {"what": "woods, fields, towns, houses, roads, waters and shores", "input": "https://download.geofabrik.de/asia/south-korea/south-korea-261211.osm.pbf",
     "attribution": "© OpenStreetMap contributors, via Geofabrik", "license": "https://opendatacommons.org/licenses/odbl/1-0/", "copyright": "https://www.openstreetmap.org/copyright"},
    {"what": "the lie of the land", "input": "FABDEM V1-2", "attribution": "FABDEM V1-2 (University of Bristol, Fathom). Produced using Copernicus WorldDEM-30 "
     "© DLR e.V. 2010-2014 and © Airbus Defence and Space GmbH 2014-2018",
     "license": "https://creativecommons.org/licenses/by-nc-sa/4.0/", "page": "https://doi.org/10.5523/bris.s5hqmjcdj8yo2ibzi9b4ew3sn"},
    {"what": "sea and woods beyond the terrain", "input": "Blue Marble: Next Generation, January and July",
     "attribution": "NASA Earth Observatory (Reto Stockli)", "license": "public domain"},
]
KEYS = ("natural", "landuse", "leisure", "building", "waterway", "aeroway", "amenity")


# ---- reading ---------------------------------------------------------------------------------------------------------
def area_kind(t):
    natural, landuse, leisure = t.get("natural"), t.get("landuse"), t.get("leisure")
    if t.get("building") not in (None, "no"):
        return GLASS if t.get("building") == "greenhouse" else BUILDING
    if natural == "water" or t.get("waterway") in ("riverbank", "dock") or landuse in ("reservoir", "basin"):
        return None if t.get("intermittent") == "yes" and t.get("water") != "reservoir" else WATER
    if natural == "wood" or landuse == "forest":
        return WOOD
    if natural == "wetland":
        return FLAT if t.get("wetland") in ("tidalflat", "mud", "saltmarsh") or t.get("tidal") == "yes" else MARSH
    if natural in ("mud", "shoal", "reef"):
        return FLAT
    if natural in ("sand", "beach"):
        return SAND
    if natural in ("bare_rock", "scree", "cliff", "stone") or landuse == "quarry":
        return ROCK
    if natural in ("scrub", "heath"):
        return SCRUB
    if landuse in ("farmland", "farmyard", "allotments", "plant_nursery"):
        return PADDY if "rice" in str(t.get("crop", "")) or t.get("farmland") == "paddy" or t.get("produce") == "rice" else FIELD
    if landuse == "greenhouse_horticulture":
        return GLASS
    if landuse in ("orchard", "vineyard"):
        return ORCHARD
    if landuse in ("meadow", "grass", "village_green", "recreation_ground", "cemetery") or natural == "grassland" or \
            leisure in ("golf_course", "park", "pitch", "garden", "common"):
        return GRASS
    if landuse in ("industrial", "port", "depot"):
        return INDUSTRY
    if landuse in ("residential", "commercial", "retail", "institutional", "education", "religious") or \
            t.get("amenity") in ("university", "school", "hospital"):
        return TOWN
    if landuse in ("construction", "brownfield", "landfill", "greenfield"):
        return BARE
    if t.get("aeroway") == "aerodrome":
        return AIRFIELD
    if t.get("aeroway") in ("apron", "runway", "taxiway") or t.get("amenity") == "parking":
        return PAVED
    return None


def line_kind(t, closed):
    if t.get("highway") in ROADS:
        return 0 if t.get("tunnel") == "yes" else 100 + ROADS[t.get("highway")]
    if t.get("natural") == "coastline":
        return COAST
    if t.get("waterway") in ("river", "canal"):
        return RIVER
    if t.get("waterway") == "stream":
        return STREAM
    if t.get("railway") in ("rail", "light_rail", "subway") and t.get("tunnel") != "yes":
        return RAIL
    if t.get("aeroway") in ("runway", "taxiway") and not closed:
        return RUNWAY if t.get("aeroway") == "runway" else TAXIWAY
    return 0


def read_extract(pbf):
    """Outlines (holes marked) and lines of all that covers the land, as plain arrays."""
    import osmium as osm
    xy, size, kinds, inner, owner, number = [], [], [], [], [], 0

    def keep(points, kind, hole, belongs):
        xy.append(np.asarray(points, np.float64))
        size.append(len(points)); kinds.append(kind); inner.append(hole); owner.append(belongs)
    reader = (osm.FileProcessor(str(pbf)).with_locations().with_areas(osm.filter.KeyFilter(*KEYS))
              .with_filter(osm.filter.EntityFilter(osm.osm.WAY | osm.osm.AREA)).with_filter(osm.filter.KeyFilter(*KEYS, "highway", "railway")))
    for item in reader:
        if item.is_area():
            kind = area_kind(item.tags)
            if kind:
                number += 1
                for ring in item.outer_rings():
                    keep([(p.lon, p.lat) for p in ring], kind, 0, number)
                    for hole in item.inner_rings(ring):
                        keep([(p.lon, p.lat) for p in hole], kind, 1, number)
            continue
        kind = line_kind(item.tags, item.is_closed())
        if not kind:
            continue
        try:
            points = [(n.lon, n.lat) for n in item.nodes]
        except Exception:   # a way with a point outside the extract
            continue
        if len(points) > 1:
            lanes = re.match(r"\d+", item.tags.get("lanes") or "0")
            keep(points, kind, int(item.tags.get("bridge", "no") != "no"), int(lanes.group(0)) if lanes else 0)
    return {"xy": np.concatenate(xy), "size": np.asarray(size, np.int32), "kind": np.asarray(kinds, np.uint8),
            "inner": np.asarray(inner, np.uint8), "owner": np.asarray(owner, np.int32)}


# ---- the plane and the picture ------------------------------------------------------------------------------------------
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
    """The inverse of plane()."""
    lat = origin[1] + np.degrees(np.asarray(north) / 6357000)
    lon = origin[0] + np.degrees(np.asarray(east) / (6378137 * np.cos(np.radians(lat))))
    for _ in range(9):
        x, y = plane(lon, lat, origin)
        lat = lat + np.degrees((north - y) / 6357000)
        lon = lon + np.degrees((east - x) / (6378137 * np.cos(np.radians(lat))))
    return lon, lat


def warp(metres):
    """0..1 across the picture for metres east or north of its middle: finest in the middle, coarser outwards."""
    return .5 + .5 * (metres / (np.abs(metres) + NEAR)) * ((REACH + NEAR) / REACH)


def unwarp(share):
    s = (2 * np.asarray(share) - 1) * REACH / (REACH + NEAR)
    return NEAR * s / (1 - np.abs(s))


class Heights:
    """The program's terrain round a region, at two sizes of cell."""
    def __init__(self, package, bounds, step):
        west, south, east, north = bounds
        self.west, self.north, self.step = west, north, step / 3600
        rows, columns = round((north - south) / self.step) + 1, round((east - west) / self.step) + 1
        self.height, self.known = np.zeros((rows, columns), np.float32), np.zeros((rows, columns), bool)
        for tile in json.loads((package / "manifest.json").read_text(encoding="utf-8"))["tiles"]:
            left, down, right, up = tile["bounds"]
            c0, r0 = round((left - west) / self.step), round((north - up) / self.step)
            n = round(1 / self.step)
            if c0 >= columns or r0 >= rows or c0 + n <= 0 or r0 + n <= 0:
                continue
            raw = np.asarray(np.memmap(package / tile["file"], np.float32, "r", shape=(3601, 3601)))
            raw = np.where(raw < -900, 0, raw)[:3600, :3600]
            if step > 1:
                raw = raw.reshape(n, step, n, step).mean((1, 3))
            a, b, c, d = max(r0, 0), min(r0 + n, rows), max(c0, 0), min(c0 + n, columns)
            self.height[a:b, c:d] = raw[a - r0:b - r0, c - c0:d - c0]
            self.known[a:b, c:d] = True
        self.high = 111132.95 * self.step                       # metres of a cell north
        lat = north - np.arange(rows) * self.step
        self.wide = 111319.49 * np.cos(np.radians(lat)) * self.step    # and east

    def at(self, values, lon, lat, order=1):
        from scipy import ndimage
        return ndimage.map_coordinates(values, [(self.north - lat) / self.step, (lon - self.west) / self.step], order=order, mode="nearest")

    def layers(self):
        from scipy import ndimage
        h = self.height
        gy, gx = np.gradient(h)
        gx /= self.wide[:, None]; gy /= -self.high
        blur = ndimage.gaussian_filter(h, 620 / self.high)
        low = ndimage.minimum_filter(ndimage.gaussian_filter(h, 60 / self.high), max(3, int(1500 / self.high)))
        low = ndimage.gaussian_filter(low, 420 / self.high)
        return {"east": gx, "north": gy, "steep": ndimage.gaussian_filter(np.hypot(gx, gy), 50 / self.high), "ridge": h - blur, "over": h - low, "height": h}


class Earth:
    """NASA's Earth of a winter and a summer month, 2.4 km to a pixel, round Korea."""
    WEST, NORTH, STEP, TILE = 112.5, 45., 11.25 / 512, 512

    def __init__(self, folder):
        from PIL import Image
        self.month = {}
        for month in ("01", "07"):
            rows = []
            for y in (4, 5):
                rows.append(np.hstack([np.asarray(Image.open(folder / month / "4" / str(x) / f"{y}.webp").convert("RGB")) for x in (26, 27, 28)]))
            self.month[month] = np.vstack(rows).astype(np.float32) / 255

    def at(self, month, lon, lat, soft=.8):
        from scipy import ndimage
        rows, columns = (self.NORTH - lat) / self.STEP - .5, (lon - self.WEST) / self.STEP - .5
        return np.dstack([ndimage.map_coordinates(ndimage.gaussian_filter(self.month[month][..., k], soft), [rows, columns], order=1, mode="nearest") for k in range(3)])

    def sea(self, lon, lat):
        """The sea is one colour in both months."""
        from scipy import ndimage
        still = np.abs(self.month["01"] - self.month["07"]).max(2)
        blue = (still < .03) & (self.month["07"].max(2) < .13)
        blue = ndimage.gaussian_filter(blue.astype(np.float32), .9)
        rows, columns = (self.NORTH - lat) / self.STEP - .5, (lon - self.WEST) / self.STEP - .5
        return ramp(.35, .65, ndimage.map_coordinates(blue, [rows, columns], order=1, mode="nearest"))


# ---- painting -----------------------------------------------------------------------------------------------------------
class Canvas:
    def __init__(self, region, found):
        self.origin, middle = REGIONS[region]["grid"], REGIONS[region]["middle"]
        self.middle = [float(v) for v in plane(middle[0], middle[1], self.origin)]
        self.side = SIZE * FINER
        x, y = plane(found["xy"][:, 0], found["xy"][:, 1], self.origin)
        self.u = warp(x - self.middle[0]) * self.side
        self.v = (1 - warp(y - self.middle[1])) * self.side     # north on top
        self.size, self.kind, self.inner, self.owner = found["size"], found["kind"], found["inner"], found["owner"]
        self.first = np.concatenate([[0], np.cumsum(self.size)[:-1]])
        seen = np.minimum.reduceat(self.u, self.first) < self.side
        seen &= np.maximum.reduceat(self.u, self.first) > 0
        seen &= np.minimum.reduceat(self.v, self.first) < self.side
        seen &= np.maximum.reduceat(self.v, self.first) > 0
        self.seen = seen
        # Area of each ring in pixels of the canvas.
        u, v = self.u, self.v
        last = self.first + self.size - 1
        step = np.zeros(len(u))
        step[:-1] = u[:-1] * v[1:] - u[1:] * v[:-1]
        step[last] = 0
        self.area = np.abs(np.add.reduceat(step, self.first)) / 2
        # What a pixel of the canvas covers, in metres, across and down.
        edge = unwarp(np.arange(self.side + 1) / self.side)
        self.wide = np.diff(edge)
        self.high = self.wide[::-1]

    def points(self, k):
        a = self.first[k]
        return list(zip(self.u[a:a + self.size[k]].tolist(), self.v[a:a + self.size[k]].tolist()))

    def outlines(self, wanted, least=.6, into=None, value=1):
        """Outlines of these kinds, filled, a hole left open. The larger ones first."""
        from PIL import Image, ImageDraw
        image = into or Image.new("L", (self.side, self.side))
        draw = ImageDraw.Draw(image)
        pick = np.flatnonzero(self.seen & np.isin(self.kind, wanted) & (self.area > least))
        pick = pick[np.argsort(-self.area[pick], kind="stable")]
        for k in pick:
            draw.polygon(self.points(k), fill=0 if self.inner[k] else value)
        return image

    def lines(self, wanted, width=1):
        from PIL import Image, ImageDraw
        image = Image.new("L", (self.side, self.side))
        draw = ImageDraw.Draw(image)
        for k in np.flatnonzero(self.seen & np.isin(self.kind, wanted)):
            draw.line(self.points(k), fill=1, width=width)
        return np.asarray(image) > 0

    def share_of_houses(self):
        """What part of each pixel the houses cover: they are far smaller than one."""
        k = np.flatnonzero(self.seen & (self.kind == BUILDING) & (self.inner == 0))
        u = np.add.reduceat(self.u, self.first)[k] / self.size[k]
        v = np.add.reduceat(self.v, self.first)[k] / self.size[k]
        ok = (u >= 0) & (v >= 0) & (u < self.side) & (v < self.side)
        cell = v[ok].astype(int) * self.side + u[ok].astype(int)
        return np.bincount(cell, self.area[k][ok], self.side ** 2).reshape(self.side, self.side).astype(np.float32)

    def share_of_roads(self, wanted):
        k = np.flatnonzero(self.seen & np.isin(self.kind, wanted))
        which = np.repeat(k, self.size[k] - 1)
        start = np.concatenate([np.arange(self.first[i], self.first[i] + self.size[i] - 1) for i in k]) if len(k) else np.zeros(0, int)
        u0, v0, u1, v1 = self.u[start], self.v[start], self.u[start + 1], self.v[start + 1]
        run = np.hypot(u1 - u0, v1 - v0)
        n = np.maximum(1, np.ceil(run * 1.5).astype(int))
        again = np.repeat(np.arange(len(start)), n)
        t = (np.arange(len(again)) - np.repeat(np.concatenate([[0], np.cumsum(n)[:-1]]), n) + .5) / n[again]
        u, v = u0[again] + t * (u1 - u0)[again], v0[again] + t * (v1 - v0)[again]
        ok = (u >= 0) & (v >= 0) & (u < self.side) & (v < self.side)
        c, r = u[ok].astype(int), v[ok].astype(int)
        wide = np.zeros(256)
        for name, metres in ROAD_WIDTH.items():
            wide[name] = metres
        metres = wide[self.kind[which]][again][ok]
        size = np.sqrt(self.wide[c] * self.high[r])
        weight = (run / n)[again][ok] * metres / size       # length in pixels times width in pixels
        return np.bincount(r * self.side + c, weight, self.side ** 2).reshape(self.side, self.side).astype(np.float32)


def halve(values):
    return values.reshape(SIZE, FINER, SIZE, FINER).mean((1, 3)).astype(np.float32)


def ramp(low, high, x):
    t = np.clip((x - low) / (high - low), 0, 1)
    return t * t * (3 - 2 * t)


class Pattern:
    """Uneven ground: smooth random fields and random cells, fixed to the plane in metres."""
    def __init__(self, x, y, seed=11):
        self.x, self.y, self.rng = x, y, np.random.default_rng(seed)

    def field(self, metres, turn=.6):
        from scipy import ndimage
        grid, bend = self.rng.standard_normal((256, 256)).astype(np.float32), self.rng.standard_normal((2, 64, 64)).astype(np.float32)
        c, s = math.cos(turn), math.sin(turn)
        u, v = (c * self.x - s * self.y) / metres, (s * self.x + c * self.y) / metres
        # Bent, or the lattice it is drawn on shows as stripes.
        push = [ndimage.map_coordinates(b, [(v / 2.7) % 64, (u / 2.7) % 64], order=3, mode="grid-wrap") for b in bend]
        u, v = u + 1.1 * push[0], v + 1.1 * push[1]
        return ndimage.map_coordinates(grid, [v % 256, u % 256], order=3, mode="grid-wrap")

    def cells(self, wide, high, turn):
        """One value for each plot of a ploughed land."""
        c, s = np.cos(turn), np.sin(turn)
        u, v = (c * self.x - s * self.y) / wide, (s * self.x + c * self.y) / high
        a, b = np.floor(u).astype(np.int64), np.floor(v).astype(np.int64)
        h = (a * 73856093) ^ (b * 19349663)
        h = (h ^ (h >> 13)) * 1274126177 & 0xFFFFFFFF
        return ((h >> 8) & 0xFFFF).astype(np.float32) / 65535 * 2 - 1


def compose(region, found, package, earth):
    from scipy import ndimage
    begun = time.time()
    say = lambda *w: print(region, round(time.time() - begun), "s:", *w, flush=True)
    canvas = Canvas(region, found)
    say("rings in the picture", int(canvas.seen.sum()))
    axis = unwarp((np.arange(SIZE) + .5) / SIZE)
    x, y = np.meshgrid(axis + canvas.middle[0], axis[::-1] + canvas.middle[1])
    lon, lat = degrees(x, y, canvas.origin)
    texel = np.gradient(axis)
    texel = np.sqrt(np.outer(texel[::-1], texel)).astype(np.float32)

    # The lie of the land, from fine cells near the middle and coarse ones beyond.
    middle = REGIONS[region]["middle"]
    fine = Heights(package, (math.floor((middle[0] - .8) * 10) / 10, math.floor((middle[1] - .65) * 10) / 10, math.ceil((middle[0] + .8) * 10) / 10, math.ceil((middle[1] + .65) * 10) / 10), 1)
    wide = Heights(package, (124, 33, 132, 39), 10)
    a, b = fine.layers(), wide.layers()
    rows, columns = (fine.north - lat) / fine.step, (lon - fine.west) / fine.step
    edge = np.minimum(np.minimum(rows, fine.height.shape[0] - rows), np.minimum(columns, fine.height.shape[1] - columns)) * fine.high
    near = ramp(400, 4000, edge) * (1 - ramp(110, 230, texel))
    lie = {name: (near * fine.at(a[name], lon, lat) + (1 - near) * wide.at(b[name], lon, lat)).astype(np.float32) for name in a}
    inside = (lon > 124) & (lon < 132) & (lat > 33) & (lat < 39)
    known = (wide.at(wide.known.astype(np.float32), lon, lat) > .5) & inside
    # A tile of the terrain that is not there is open sea where the Earth has sea.
    earth = Earth(earth)
    far_sea = earth.sea(lon, lat)
    end = ndimage.distance_transform_edt(np.pad(known, 1, mode="edge"))[1:-1, 1:-1]     # how far from the end of the terrain
    inland = ramp(0, 42, end)
    for name in lie:
        lie[name] *= inland
    del a, b, fine
    say("land lies")

    house, lane, main = canvas.share_of_houses(), canvas.share_of_roads([105, 106, 107, 108]), canvas.share_of_roads([101, 102, 103, 104])
    say("houses", round(float(house.mean()), 4), "lanes", round(float(lane.mean()), 4), "roads", round(float(main.mean()), 4))
    mask = lambda kinds, **more: halve(np.asarray(canvas.outlines(kinds, **more), np.float32))
    wood, town = mask([WOOD]), mask([TOWN, INDUSTRY, PAVED])
    works, open_ = mask([INDUSTRY]), mask([FIELD, PADDY, ORCHARD, GRASS, GLASS, MARSH, AIRFIELD, BARE, SCRUB])
    glass, rock, sand, bare, green = mask([GLASS]), mask([ROCK]), mask([SAND]), mask([BARE]), mask([GRASS, SCRUB, MARSH, AIRFIELD])
    water = np.asarray(canvas.outlines([WATER], least=.25), np.uint8) > 0
    flat = np.asarray(canvas.outlines([FLAT]), np.uint8) > 0
    say("painted")

    # Where the extract knows anything at all: north of the border it is empty.
    told = ndimage.gaussian_filter(halve(np.minimum(lane + main + house, 1)) + .02 * (wood + open_), 14)
    south = ramp(.0006, .004, told)

    # The sea: what the terrain holds at nought and the coast does not enclose. Without a coast the terrain decides.
    coast = canvas.lines([COAST], width=2)
    fine_known = np.repeat(np.repeat(known, FINER, 0), FINER, 1)
    fine_far = np.repeat(np.repeat(far_sea > .5, FINER, 0), FINER, 1)
    fine_height = np.repeat(np.repeat(lie["height"], FINER, 0), FINER, 1)
    nought = np.where(fine_known, np.abs(fine_height) < .06, fine_far)
    parts, count = ndimage.label(~coast)
    total = np.bincount(parts.ravel(), minlength=count + 1)
    level = np.bincount(parts.ravel(), nought.ravel().astype(np.float32), minlength=count + 1) / np.maximum(total, 1)
    sea = ((level > .5) & (total > 30))[parts]
    sea[coast] = ndimage.maximum_filter(sea, 3)[coast] & nought[coast]
    # The one great piece reaches round the end of the coast into the land behind it.
    great = total[parts] > .05 * total.sum()
    sea = np.where(great, nought, sea)
    sea &= ~(np.repeat(np.repeat((lie["height"] > 14) & known, FINER, 0), FINER, 1))
    deep = halve(sea.astype(np.float32))
    away = ndimage.gaussian_filter((~known).astype(np.float32), 2) > .02
    # Beside a missing tile the terrain falls to nought along a line, and that is no water.
    deep = np.where(away & (~known | (far_sea < .5)), far_sea, deep)
    lakes = halve((water & ~sea).astype(np.float32))
    share_water = np.clip(deep + lakes, 0, 1)
    say("sea", round(float(deep.mean()), 3), "lakes", round(float(lakes.mean()), 4))

    # A town is where houses or lanes stand close, or where the map says so and some do.
    small = lambda v, s: ndimage.gaussian_filter(halve(v), s)
    built, lanes = small(house, 1.6), small(lane, 1.8)
    # Where every house is on the map, lanes between fields make no town.
    close = 1 - np.exp(-(5.4 * built + 5.0 * lanes * (.45 + .55 * np.minimum(built / .06, 1)) + 1.4 * small(main, 1.2)))
    town = np.maximum(ramp(.16, .62, close), town * ramp(.02, .22, close + .10) * .95)
    town = np.maximum(town, works * .9)
    # A hillside is wooded unless something else is known of it; a map that names the wood is right about it.
    slope = np.hypot(lie["east"], lie["north"])
    hilly = np.maximum(ramp(.10, .24, .5 * (slope + lie["steep"])), ramp(24, 75, lie["over"]) * ramp(.05, .14, lie["steep"]))
    wild = np.maximum(wood, hilly * (1 - .92 * open_))
    # Up north nothing is told but the lie of the land: hills are wood, and valleys are fields.
    north = np.maximum(ramp(.045, .13, .5 * (slope + lie["steep"])), ramp(20, 60, lie["over"]) * ramp(.03, .09, lie["steep"]))
    wild = wild * south + north * .90 * (1 - south)
    # Beyond the terrain: what the Earth shows of Korea's woods and fields tells them there.
    seen = np.dstack([earth.at("07", lon, lat), earth.at("01", lon, lat), np.ones_like(lon)[..., None]]).reshape(-1, 7)
    lesson = (known & (south > .9) & (deep < .02) & (texel > 500)).ravel()
    weights, *_ = np.linalg.lstsq(seen[lesson], np.clip(ndimage.gaussian_filter(wild, 1.5), 0, 1).ravel()[lesson], rcond=None)
    guess = (seen @ weights).reshape(wild.shape)
    say("woods told by the Earth", int(lesson.sum()), "places, error", round(float(np.std(guess.ravel()[lesson] - wild.ravel()[lesson])), 3))
    # It shows them blurred, and the terrain ends along a straight line: there they part as woods and fields do here, and
    # what is known goes over into what is guessed along a torn edge.
    rough = Pattern(x, y, 23)
    torn = .50 * rough.field(2400, .4) + .42 * rough.field(6500, 1.2) + .30 * rough.field(1000, .9) * (1 - ramp(.35, 1.1, texel / 1000))
    # Even between nought and one, so that as much is wood as the Earth shows of it.
    chance = .5 * (1 + np.sign(torn) * np.sqrt(1 - np.exp(-2 / np.pi * (torn / torn.std()) ** 2)))
    guess = ramp(-.14, .14, guess - chance)
    sure = inland * ramp(10, 120, end + 36 * torn)
    wild = wild * sure + guess * (1 - sure)
    wild *= 1 - ramp(.25, .70, town) * (1 - .55 * wood)
    town *= 1 - .92 * wild
    # The great roads: pale lines through woods and fields and over the water, dark ones through a town.
    main = halve(main)
    lines = np.clip(1.25 * main, 0, 1)
    share_water = share_water * (1 - .60 * lines)
    wild *= 1 - .80 * lines
    town = np.maximum(town, .80 * lines)
    land = 1 - share_water
    say("town", round(float((town * land).mean()), 3), "wood", round(float((wild * land).mean()), 3))

    # The one thing more. In a wood: evergreens, on ridges, on sunny sides and in stands. In a town: how close it is built.
    pattern = Pattern(x, y)
    kept = lambda metres: 1 - ramp(.35, 1.1, texel / metres)      # no pattern finer than a pixel
    stands = .62 * pattern.field(420, .5) * kept(420) + .55 * pattern.field(1500, 1.1) * kept(1500) + .60 * pattern.field(6000, .2)
    pines = .36 + .15 * stands + .10 * np.clip(lie["ridge"] / 60, -1, 1) - .30 * np.clip(lie["north"], -.4, .4) - .10 * ramp(350, 900, lie["height"])
    pines = np.clip(pines, .03, .92)
    bearing = .35 * pattern.field(9000, .3)
    plots = .55 * pattern.cells(260, 420, bearing) * kept(330) + .45 * pattern.cells(900, 1300, bearing) * kept(1000) + .35 * pattern.field(3500, .9)
    fields = np.clip(.52 + .16 * plots + .34 * glass + .10 * sand - .16 * green - .06 * np.clip(-lie["ridge"] / 20, 0, 1), .05, 1)
    thick = np.clip(.30 + .48 * ramp(.30, 1.0, close) + .22 * works + .25 * rock - .42 * lines * ramp(.35, .75, close), 0, 1)
    # In water: how shallow. Flats fall dry with the tide; the Yellow Sea is brown far out, the East Sea is deep at the shore.
    run = ndimage.distance_transform_edt(sea) * np.sqrt(np.outer(canvas.high, canvas.wide))
    run = halve(run.astype(np.float32))
    west = 1 - ramp(127.2, 128.4, lon)
    shoal = halve((flat & sea).astype(np.float32))
    shoal = ndimage.gaussian_filter(shoal, 1.2)
    silt = west * (.20 * np.exp(-run / 9000) + .05 * np.exp(-run / 30000)) + .10 * np.exp(-run / 900)
    shallow = np.clip(np.maximum(silt * (1 + .10 * pattern.field(14000, .4)), .95 * shoal), 0, 1)
    shallow = np.where(deep > lakes, shallow, .20)
    parts4 = np.stack([wild * land, np.maximum(land - town * land - wild * land, 0), town * land, share_water])
    parts4 /= np.maximum(parts4.sum(0), 1e-6)
    # Bare rock on the peaks is as pale as a town.
    move = np.clip(rock * .75, 0, 1) * parts4[0]
    parts4[0] -= move; parts4[2] += move
    mark = parts4[0] * pines + parts4[1] * fields + parts4[2] * thick + parts4[3] * shallow
    say("composed")
    return {"wood": parts4[0], "field": parts4[1], "town": parts4[2], "water": parts4[3], "mark": mark, "east": lie["east"], "north": lie["north"],
            "known": known.astype(np.float32), "texel": texel, "ridge": lie["ridge"], "height": lie["height"], "middle": canvas.middle, "south": south}


def write(region, layer, folder):
    from PIL import Image
    byte = lambda v: np.rint(np.clip(v, 0, 1) * 255).astype(np.uint8)
    cover = np.dstack([byte(layer["wood"]), byte(layer["town"]), byte(layer["water"])])
    lie = np.dstack([byte(.5 + .5 * layer["east"] / STEEPEST), byte(.5 + .5 * layer["north"] / STEEPEST), byte(layer["mark"])])
    out = {}
    for name, pixels in (("cover", cover), ("lie", lie)):
        path = folder / f"{region}_{name}.webp"
        Image.fromarray(pixels).save(path, quality=88, method=6, exact=True)
        out[path.name] = {"bytes": path.stat().st_size, "sha256": hashlib.sha256(path.read_bytes()).hexdigest()}
    return out


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--pbf", type=Path, required=True)
    parser.add_argument("--dem", type=Path, required=True)
    parser.add_argument("--earth", type=Path, required=True)
    parser.add_argument("--cache", type=Path)
    parser.add_argument("--region", choices=REGIONS, action="append")
    parser.add_argument("--dest", type=Path, default=DEST)
    parser.add_argument("--layers", type=Path, help="also keep the layers here, for looking at them")
    given = parser.parse_args()
    if given.cache and given.cache.exists():
        found = dict(np.load(given.cache))
    else:
        found = read_extract(given.pbf)
        if given.cache:
            np.savez(given.cache, **found)
    given.dest.mkdir(parents=True, exist_ok=True)
    files = {}
    for region in given.region or REGIONS:
        layer = compose(region, found, given.dem, given.earth)
        if given.layers:
            np.savez(given.layers / f"{region}.npz", **layer)
        files.update(write(region, layer, given.dest))
        print(region, {k: v["bytes"] for k, v in files.items() if k.startswith(region)}, "middle", [round(v, 1) for v in layer["middle"]])
    note = given.dest / "sources.json"
    before = json.loads(note.read_text(encoding="utf-8"))["files"] if note.exists() else {}
    words = {"tool": "tools/visual_assets/build_overview_land.py", "sources": SOURCES, "files": {**before, **files}}
    note.write_text(json.dumps(words, ensure_ascii=False, indent=2) + "\n", encoding="utf-8", newline="\n")


if __name__ == "__main__":
    main()
