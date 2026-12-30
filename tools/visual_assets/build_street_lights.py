"""Pack OSM road alignments as sparse, *simulated* street lights for the UAM globe.

Only the optional offline build reads OSM (osmium 4.4). The viewer reads local
points, with no OSM service, Python dependencies, elevation queries or traffic.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import math
import struct
from dataclasses import dataclass
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
DEST = ROOT / "models/visual_assets/environment/street_lights"
REGIONS = {"capital": (126.85, 37.55, 20, 10), "ulsan": (129.26, 35.535, 12, 10)}
CELL = 4096
BRIDGE = 4
SOURCE = "https://download.geofabrik.de/asia/south-korea/"
RANKS = {
    "motorway": 3, "trunk": 3, "primary": 2, "secondary": 2, "tertiary": 1,
    "motorway_link": 2, "trunk_link": 2, "primary_link": 1, "secondary_link": 1, "tertiary_link": 1,
    "residential": 0, "unclassified": 0, "living_street": 0,
}


class Frame:
    """WGS84 tangent plane. Matches Cesium eastNorthUpToFixedFrame at height zero."""
    def __init__(self, lon: float, lat: float):
        self.longitude = math.radians(lon)
        self.cos = math.cos(math.radians(lat))
        self.sin = math.sin(math.radians(lat))
        self.base = self.project(self.longitude, math.radians(lat))

    def project(self, lon, lat):
        sine, cosine = math.sin(lat), math.cos(lat)
        r = 6378137 / math.sqrt(1 - .0066943799901413165 * sine * sine)
        angle = lon - self.longitude
        return (r * cosine * math.sin(angle),
                r * (.9933056200098587 * sine * self.cos - cosine * math.cos(angle) * self.sin))

    def local(self, lon, lat):
        x, y = self.project(math.radians(lon), math.radians(lat))
        return x - self.base[0], y - self.base[1]


@dataclass(frozen=True)
class Road:
    rank: int
    bridge: bool
    lanes: int
    one_way: bool
    lit: bool
    reverse: bool = False


def road_type(tags, *, lighting=True) -> Road | None:
    rank = RANKS.get(tags.get("highway"))
    if (rank is None or tags.get("area") == "yes" or tags.get("access") in ("no", "private")
            or tags.get("tunnel", "no") not in ("no", "false", "0") or tags.get("covered") == "yes"
            or tags.get("location") == "underground" or (lighting and tags.get("lit") == "no")):
        return None
    one = tags.get("oneway") in ("yes", "1", "true", "-1") or tags.get("highway") == "motorway"
    try:
        lanes = max(1, min(10, int(tags.get("lanes", ""))))
    except ValueError:
        lanes = ((1, 1, 2, 3) if one else (1, 2, 4, 5))[rank]
    bridge = tags.get("bridge", "no") not in ("no", "false", "0")
    return Road(rank, bridge, lanes, one, tags.get("lit") == "yes", tags.get("oneway") == "-1")


def sample_lamps(points, road):
    """Follow cumulative arc length. Short segments and repeated nodes add no extra lamps."""
    if road.reverse:
        points = points[::-1]
    segments = []
    total = 0.0
    for (x, y), (xe, ye) in zip(points, points[1:]):
        length = math.hypot(xe - x, ye - y)
        if length > .01:
            segments.append((total, total + length, x, y, (xe - x) / length, (ye - y) / length))
            total += length
    spacing = 26 if road.bridge else (47, 36, 32, 34)[road.rank]
    count = round(total / spacing)
    if not count:
        return
    side = min(16, .7 + road.lanes * 1.62)
    # One arm on divided roads. Both edges on large undivided roads.
    both = (road.bridge or road.lanes >= 4) and not road.one_way
    # Correlate lamp colour within a street. No random seed, time or traversal-order dependence.
    a, b = min(points[0], points[-1])
    tint = (round(a / 280) * 29 + round(b / 280) * 11 + road.rank * 7) & 7
    code = road.rank | (BRIDGE if road.bridge else 0) | (tint << 3) | (64 if road.lit else 0)
    step = total / count
    index = 0
    for i in range(count):
        along = (i + .5) * step
        while index + 1 < len(segments) and along > segments[index][1]:
            index += 1
        start, _, x, y, dx, dy = segments[index]
        x += dx * (along - start)
        y += dy * (along - start)
        yield round(x + dy * side), round(y - dx * side), code
        if both:
            yield round(x - dy * side), round(y + dx * side), code


def _polyline(points):
    """Keep bends to 60 cm. OSM often has a node at every kerb and crossing."""
    stack = [(0, len(points) - 1)]
    while stack:
        first, last = stack.pop()
        x, y = points[first]
        ex, ey = points[last]
        u, v = ex - x, ey - y
        length2 = max(u*u + v*v, 1e-9)
        maximum, split = .6**2, None
        for i in range(first+1, last):
            dx, dy = points[i][0] - x, points[i][1] - y
            t = min(1., max(0., (dx*u + dy*v) / length2))
            error = (dx-t*u)**2 + (dy-t*v)**2
            if error > maximum:
                maximum, split = error, i
        if split is None:
            yield x, y, ex, ey
        else:
            stack.extend(((split, last), (first, split)))


def light_paths(points, road):
    """Compact profiles of wide roadways for simulated light only, never tracks."""
    if len(points) < 2 or road.rank < 2:
        return
    if road.rank < 3 and not road.bridge and road.lanes < (2 if road.one_way else 4):
        return
    yield from road_segments(points, road)


def road_segments(points, road):
    """Shared RL01 travel direction, bend tolerance and maximum segment length."""
    code = road.lanes | (16 if road.bridge else 0) | (32 if road.one_way else 0) | (road.rank << 6)
    path = points[::-1] if road.reverse else points
    at = 0.
    for x, y, ex, ey in _polyline(path):
        length = math.hypot(ex - x, ey - y)
        if length < .1:
            continue
        # A patch needs only the source cells within 128 m of its border.
        count = math.ceil(length / 256)
        u, v = (ex-x) / count, (ey-y) / count
        for i in range(count):
            yield x+i*u, y+i*v, x+(i+1)*u, y+(i+1)*v, at + length*i/count, code
        at += length


class Grid:
    """NL01 on disk, little endian. Header, sorted cell offsets, then packed points."""
    def __init__(self, lon, lat, cols, rows):
        self.lon, self.lat, self.cols, self.rows = lon, lat, cols, rows
        self.frame = Frame(lon, lat)
        self.cells = [set() for _ in range(cols * rows)]
        self.lines = [set() for _ in range(cols * rows)]

    def add(self, east: int, north: int, code: int):
        col, x = divmod(east + self.cols * CELL // 2, CELL)
        row, y = divmod(north + self.rows * CELL // 2, CELL)
        if 0 <= col < self.cols and 0 <= row < self.rows:
            self.cells[row * self.cols + col].add(x | (y << 12) | (code << 24))

    def add_line(self, x, y, ex, ey, at, code):
        col = math.floor((x + ex) / (2 * CELL)) + self.cols // 2
        row = math.floor((y + ey) / (2 * CELL)) + self.rows // 2
        if not (0 <= col < self.cols and 0 <= row < self.rows):
            return
        west, south = (col - self.cols // 2) * CELL, (row - self.rows // 2) * CELL
        line = (round(4*(x-west)), round(4*(y-south)), round(4*(ex-west)), round(4*(ey-south)),
                round(256 * at) % 65536, code)
        if line[:2] != line[2:4]:
            self.lines[row * self.cols + col].add(line)

    def write_lines(self, file):
        offsets = [0]
        for cell in self.lines:
            offsets.append(offsets[-1] + len(cell))
        pack = struct.Struct("<hhhhHH").pack
        with file.open("wb") as stream:
            stream.write(struct.pack("<4sIIIdd", b"RL01", self.cols, self.rows, offsets[-1], self.lon, self.lat))
            stream.write(struct.pack(f"<{len(offsets)}I", *offsets))
            for cell in self.lines:
                for line in sorted(cell):
                    stream.write(pack(*line))
        return dict(count=offsets[-1], sha256=hashlib.sha256(file.read_bytes()).hexdigest())

    def write(self, file):
        offsets = [0]
        for cell in self.cells:
            offsets.append(offsets[-1] + len(cell))
        with file.open("wb") as stream:
            stream.write(struct.pack("<4sIIIdd", b"NL01", self.cols, self.rows, offsets[-1], self.lon, self.lat))
            stream.write(struct.pack(f"<{len(offsets)}I", *offsets))
            for cell in self.cells:
                stream.write(struct.pack(f"<{len(cell)}I", *sorted(cell)))
        return dict(count=offsets[-1], sha256=hashlib.sha256(file.read_bytes()).hexdigest())


def build(pbf: Path, dest: Path):
    import osmium as osm
    import jamsil_roads
    dest.mkdir(parents=True, exist_ok=True)
    with pbf.open("rb") as stream:
        digest = hashlib.file_digest(stream, "sha256").hexdigest()
    grids = {name: Grid(*cfg) for name, cfg in REGIONS.items()}
    gate = jamsil_roads.local(grids["capital"].frame, jamsil_roads.GATE)
    ways = (osm.FileProcessor(str(pbf)).with_locations()
            .with_filter(osm.filter.EntityFilter(osm.osm.WAY))
            .with_filter(osm.filter.TagFilter(*[("highway", v) for v in RANKS])))
    for w in ways:
        if len(w.nodes) < 2 or not w.nodes[0].location.valid():
            continue
        x, y = w.nodes[0].lon, w.nodes[0].lat
        for grid in grids.values():
            # Cheap reject with a wide margin for roads crossing an edge.
            if abs(x - grid.lon) > .8 or abs(y - grid.lat) > .5:
                continue
            road = road_type(w.tags)
            if road is None or any(not pt.location.valid() for pt in w.nodes):
                break
            path = [grid.frame.local(pt.lon, pt.lat) for pt in w.nodes]
            for sample in sample_lamps(path, road):
                # Leave the mouth of the wider stadium entrance clear.
                if w.id == jamsil_roads.OLYMPIC and math.dist(sample[:2], gate) < jamsil_roads.APPROACH_WIDTH/2 + 1:
                    continue
                grid.add(*sample)
            for segment in light_paths(path, road):
                grid.add_line(*segment)
    meta = {
        "attribution": "© OpenStreetMap contributors, via Geofabrik",
        "copyright": "https://www.openstreetmap.org/copyright",
        "license": "https://opendatacommons.org/licenses/odbl/1-0/",
        "input": SOURCE + pbf.name,
        "input_sha256": digest,
        "description": "Street lamps and directional light effects derived from road geometry. All lighting is simulated.",
        "roads": {name: g.write_lines(dest / (name + "_roads.bin")) for name, g in grids.items()},
        "regions": {name: g.write(dest / (name + ".bin")) for name, g in grids.items()},
    }
    (dest / "sources.json").write_text(json.dumps(meta, indent=2, ensure_ascii=False) + "\n", encoding="utf8")
    return meta


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("pbf", type=Path)
    cli.add_argument("--dest", type=Path, default=DEST)
    result = build(**vars(cli.parse_args()))
    print(result["regions"])
