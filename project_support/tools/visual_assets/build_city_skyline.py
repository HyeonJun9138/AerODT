"""Offline OSM footprints for the distant daytime and nocturnal silhouettes, independent of the flight world."""
from __future__ import annotations

import argparse
import hashlib
import json
import math
from pathlib import Path
import re
import struct

ROOT = Path(__file__).resolve().parents[3]
DEST = ROOT / "digital_twin/model_library/visual_assets/environment/street_lights"
BOUNDS = {"capital": (126.75, 37.395, 127.21, 37.67), "ulsan": (129.15, 35.41, 129.46, 35.674)}
# OSM way IDs. Negative IDs denote nodes. Two fragmented structures use
# the axis of the central mast / tower, not the outlines of their malls.
STYLES = {874639189: "parc1", 874639190: "parc2", 621752528: "ifc",
          64989671: "gold", 74056379: "trade", 64988494: "palace"}
EXCLUDE = {"no", "demolished", "construction", "proposed", "disused", "roof", "ruins", "bridge", "greenhouse"}


def number(value):
    match = re.fullmatch(r"(\d+(?:\.\d+)?)\s*m?", str(value or "").strip())
    return float(match.group(1)) if match else 0


def tower_height(tags, minimum=96):
    building = tags.get("building")
    if not building or building in EXCLUDE or tags.get("building:part") or tags.get("location") == "underground":
        return None
    reported = tags.get("height") or tags.get("building:height")
    if reported:
        height, estimated = number(reported), 0
    else:
        floors = number(tags.get("building:levels"))
        height, estimated = floors * (3.6 if building in {"office", "commercial"} else 3), 1
    if minimum <= height <= 590:
        return round(height, 1), estimated


def outline(coords):
    """Smallest enclosing rectangle in metres. Do not box a whole estate."""
    if len(coords) < 4 or coords[0] != coords[-1]:
        return None
    cx, cy = coords[0]
    scale = 111319.49 * math.cos(math.radians(cy))
    points = [((x-cx)*scale, (y-cy)*111000) for x, y in coords]
    area = .5 * abs(sum(x*v - y*u for (x, y), (u, v) in zip(points, points[1:])))
    if not 100 <= area <= 10500:
        return None
    fits = []
    for (x, y), (u, v) in zip(points, points[1:]):
        length = math.hypot(u-x, v-y)
        if length < .05:
            continue
        c, s = (u-x)/length, (v-y)/length
        a, b = zip(*((i*c + j*s, j*c - i*s) for i, j in points))
        m, n = (max(a)+min(a))*.5, (max(b)+min(b))*.5
        width, depth = max(a)-min(a), max(b)-min(b)
        bearing = math.degrees(math.atan2(s, c))
        if width < depth:
            width, depth, bearing = depth, width, bearing + 90
        fits.append((round(width*depth, 4), (bearing+90) % 180 - 90, width, depth, m*c-n*s, m*s+n*c))
    if not fits:
        return None
    rectangle, angle, width, depth, east, north = min(fits)
    if width > 135 or depth < 6 or area < rectangle * .26:
        return None
    return (round(cx+east/scale, 6), round(cy+north/111000, 6), round(width, 1), round(depth, 1), round(angle, 1))


def sites(pbf, minimum=96):
    import osmium as osm

    nodes = (osm.FileProcessor(str(pbf)).with_locations()
             .with_filter(osm.filter.EntityFilter(osm.osm.WAY | osm.osm.NODE))
             .with_filter(osm.filter.KeyFilter("height", "building:height", "building:levels")))
    for item in nodes:
        ident = -item.id if item.is_node() else item.id
        if ident == -12520558001:
            yield "capital", [ident, round(item.lon, 6), round(item.lat, 6), 555, 86, 86, -21, "lotte", 0]
            continue
        if ident < 0 or len(item.nodes) < 4:
            continue
        ll = item.nodes[0].location
        if not ll.valid():
            continue
        region = next((name for name, (w, s, e, n) in BOUNDS.items() if w <= ll.lon <= e and s <= ll.lat <= n), None)
        if not region:
            continue
        if ident == 370286010:
            xs, ys = zip(*((v.lon, v.lat) for v in item.nodes))
            yield region, [ident, round((min(xs)+max(xs))/2, 6), round((min(ys)+max(ys))/2, 6),
                           236.7, 6, 6, 0, "namsan", 0]
            continue
        result = tower_height(item.tags, minimum)
        if not result or not all(v.location.valid() for v in item.nodes):
            continue
        footprint = outline([(v.lon, v.lat) for v in item.nodes])
        if not footprint:
            continue
        x, y, width, depth, angle = footprint
        height, estimated = result
        kind = STYLES.get(ident, "home" if item.tags.get("building") in {"apartments", "residential"} else "office")
        if kind == "ifc":
            height = 284  # IFC Seoul, building overview
        yield region, [ident, x, y, height, width, depth, angle, kind, estimated]


def distinct(rows):
    # An outline and its central part can both have a height in OSM.
    # Priority is given to the named landmark, then reported height.
    unique = []
    cells = {}
    for row in sorted(rows, key=lambda r: (r[7] in {"home", "office"}, r[8], -r[3], r[0])):
        x, y = row[1]*88400, row[2]*111000
        i, j = math.floor(x/64), math.floor(y/64)
        close = (p for u in range(i-1, i+2) for v in range(j-1, j+2) for p in cells.get((u, v), ()))
        if any(math.hypot(x-a, y-b) < radius for a, b, radius in close):
            continue
        unique.append(row)
        radius = 50 if row[7] in {"namsan", "lotte"} else min(19, row[5]*.5)
        cells.setdefault((i, j), []).append((x, y, radius))
    return unique


def district_rows(rows, bounds):
    """One representative per 80 m cell. Retain the area's strongest vertical profile."""
    west, south, east, north = bounds
    cells = {}
    for row in rows:
        ident, x, y, height, width, depth, yaw, kind, estimated = row
        if not (18 <= height < 96 and west <= x <= east and south <= y <= north):
            continue
        cell = (int((x-west)*1100), int((y-south)*1387.5))
        score = (height * math.sqrt(width * depth), -estimated, -ident)
        if cell not in cells or score > cells[cell][0]:
            cells[cell] = score, row
    return [cells[key][1] for key in sorted(cells)]


def pack_districts(rows, bounds):
    west, south, east, north = bounds
    if not 0 < len(rows) <= 32000:
        raise ValueError("Check district budget")
    blob = bytearray(struct.pack("<4sI", b"DC01", len(rows)))
    for _, x, y, height, width, depth, yaw, kind, _ in rows:
        dx = round((x-west)*65535/(east-west))
        dy = round((y-south)*65535/(north-south))
        code = min(95, round(height)) | (128 if kind == "home" else 0)
        blob.extend(struct.pack("<HHBBBB", dx, dy, code, round(width), round(depth), round(yaw+90)))
    return blob


def build(pbf, dest):
    src = json.loads((dest / "sources.json").read_text("utf-8"))
    info = {key: src[key] for key in ("input", "input_sha256", "attribution", "copyright", "license")}
    with pbf.open("rb") as stream:
        if hashlib.file_digest(stream, "sha256").hexdigest() != info["input_sha256"]:
            raise ValueError("Use the matching street-light OSM extract and review the landmark IDs before updating it.")
    info["fields"] = ["osm_id", "longitude", "latitude", "height_m", "width_m", "depth_m",
                      "angle_from_east_deg", "style", "estimated_height"]
    info["regions"] = {}
    regions = {key: [] for key in BOUNDS}
    info["districts"] = {}
    for region, row in sites(pbf, minimum=18):
        regions[region].append(row)
    for key, rows in regions.items():
        data = distinct([r for r in rows if r[3] >= 96])
        blocks = district_rows(distinct(rows), BOUNDS[key])
        payload = pack_districts(blocks, BOUNDS[key])
        (dest / (key + "_blocks.bin")).write_bytes(payload)
        info["districts"][key] = dict(count=len(blocks), bounds=BOUNDS[key], estimated=sum(r[8] for r in blocks),
                                      sha256=hashlib.sha256(payload).hexdigest())
        if not 0 < len(data) < 1800:
            raise ValueError(f"Check area {key} and mesh size.")
        if key == "capital" and not ({"lotte", "namsan"} | set(STYLES.values())) <= {r[7] for r in data}:
            raise ValueError("Landmark inventory changed")
        packed = json.dumps(dict(schema=1, region=key, sites=data), separators=(",", ":"), allow_nan=False).encode()
        (dest / (key + "_skyline.json")).write_bytes(packed)
        info["regions"][key] = dict(count=len(data), estimated=sum(r[8] for r in data),
                                    sha256=hashlib.sha256(packed).hexdigest())
        print(key, len(packed), info["regions"][key])
    (dest / "skyline_sources.json").write_text(json.dumps(info, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("pbf", type=Path)
    build(parser.parse_args().pbf, DEST)
