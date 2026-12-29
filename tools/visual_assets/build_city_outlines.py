"""Buildings the national register does not have, from OpenStreetMap, for the fill-in quarters of the map.

The map raises the quarters without a photo city from the national building register (visualization/web/city_infill.js).
The copy of the register behind it is some years old: round the Ulsan vertiports whole estates of flats built since, and
many halls, were missing, and the aerial photograph showed their roofs lying on the ground. This writes the outlines
OpenStreetMap has of flats, tall buildings and large ones into one small file, with their storeys; the worker of the
fill-in takes from it only what the register lacks or has as a single storey (city_infill_worker.js).

Flats without a number of storeys take the middle of their estate, or what their shape says: slabs fifteen, point towers
twenty-two, small old ones five. Display only, no part of the flight world.

    python tools/visual_assets/build_city_outlines.py --pbf <south-korea.osm.pbf> [--cache <scratch file>]
"""
from __future__ import annotations

import argparse
import hashlib
import json
import math
from pathlib import Path
import pickle
import re
import struct
import sys

ROOT = Path(__file__).resolve().parents[2]
DEST = ROOT / "models/visual_assets/environment/city_outlines"
REGIONS = {"ulsan": (129.05, 35.36, 129.48, 35.68)}
MAGIC, CELL, GRAIN = 0x434F4C31, 100, 16384   # cells of a hundredth of a degree; corners in 16384ths of one
EXCLUDE = {"no", "demolished", "construction", "proposed", "disused", "roof", "ruins", "bridge", "greenhouse", "storage_tank",
           "watchtower", "silo", "tent", "collapsed"}
HOMES = {"apartments", "residential", "dormitory", "terrace", "house", "detached"}
HALLS = {"industrial", "warehouse", "hangar", "factory", "manufacture", "farm_auxiliary", "shed"}
KINDS = {"other": 0, "homes": 1, "hall": 2}


def number(value):
    match = re.match(r"\s*(\d+(?:\.\d+)?)", str(value or ""))
    return float(match.group(1)) if match else 0.0


def extract(pbf, bounds):
    sys.path.insert(0, "C:/AerODT/data/workspace/environment/road_extract")
    import osmium

    west, south, east, north = bounds
    rows = []
    for obj in osmium.FileProcessor(str(pbf)).with_areas(osmium.filter.KeyFilter("building")).with_filter(osmium.filter.KeyFilter("building")):
        if not obj.is_area():
            continue
        for outer in obj.outer_rings():
            ring = [(p.lon, p.lat) for p in outer]
            if ring and west <= ring[0][0] <= east and south <= ring[0][1] <= north:
                rows.append((obj.orig_id(), dict(obj.tags), ring))
    return rows


def simplify(ring, tolerance=.4):
    """Corners in metres without those that say nothing. None for what is no outline."""
    lon0, lat0 = ring[0]
    kx, ky = 111320 * math.cos(math.radians(lat0)), 110950
    points = [((x - lon0) * kx, (y - lat0) * ky) for x, y in ring]
    if len(points) > 1 and math.dist(points[0], points[-1]) < .05:
        points.pop()
    while len(points) > 3:
        worst, at = tolerance, -1
        for i, b in enumerate(points):
            a, c = points[i - 1], points[(i + 1) % len(points)]
            length = math.dist(a, c) or 1
            off = abs((c[0] - a[0]) * (b[1] - a[1]) - (c[1] - a[1]) * (b[0] - a[0])) / length
            if off < worst:
                worst, at = off, i
        if at < 0:
            break
        points.pop(at)
    if len(points) < 3 or len(points) > 120:
        return None
    area = .5 * sum(a[0] * b[1] - b[0] * a[1] for a, b in zip(points, points[1:] + points[:1]))
    if area < 0:
        points.reverse()
    axis = max(zip(points, points[1:] + points[:1]), key=lambda p: math.dist(*p))
    length = math.dist(*axis) or 1
    c, s = (axis[1][0] - axis[0][0]) / length, (axis[1][1] - axis[0][1]) / length
    u, v = [x * c + y * s for x, y in points], [y * c - x * s for x, y in points]
    sides = sorted((max(u) - min(u), max(v) - min(v)), reverse=True)
    return [(lon0 + x / kx, lat0 + y / ky) for x, y in points], abs(area), sides


def choose(rows):
    chosen, open_ = [], []
    for osm, tags, ring in rows:
        kind = tags.get("building")
        if kind in EXCLUDE or tags.get("building:part") or tags.get("location") == "underground":
            continue
        shape = simplify(ring)
        if not shape:
            continue
        points, area, (length, depth) = shape
        storeys, height = number(tags.get("building:levels")), number(tags.get("height") or tags.get("building:height"))
        homes, hall = kind in HOMES, kind in HALLS
        if not storeys and height:
            storeys = max(1, round(height / 3))
        flats = kind in {"apartments", "residential", "dormitory"}
        if area < 45 or not (flats or storeys >= 4 or area >= 260):
            continue
        row = {"points": points, "area": area, "length": length, "depth": depth, "storeys": min(80, int(round(storeys))),
               "kind": KINDS["homes" if homes else "hall" if hall else "other"], "middle": (sum(p[0] for p in points) / len(points), sum(p[1] for p in points) / len(points))}
        chosen.append(row)
        if flats and not storeys:
            open_.append(row)
    known = [r for r in chosen if r["kind"] == 1 and r["storeys"] >= 5]
    for row in open_:
        x, y = row["middle"]
        kx = 111320 * math.cos(math.radians(y))
        near = sorted(r["storeys"] for r in known if math.hypot((r["middle"][0] - x) * kx, (r["middle"][1] - y) * 110950) < 220 and .5 < r["area"] / row["area"] < 2)
        if near:
            row["storeys"] = near[len(near) // 2]
        elif row["area"] < 230:
            row["storeys"] = 5 if row["area"] > 110 else 3
        elif row["length"] > 2.1 * row["depth"]:
            row["storeys"] = 15 if row["length"] > 34 else 5
        else:
            row["storeys"] = 22
    return chosen, len(open_)


def pack(rows):
    """Magic, cells; for each cell its column, row, first byte and number of buildings; for each building the number of its
    corners, its storeys (0: not known), its kind, a spare byte and the corners from the south-west corner of the cell."""
    cells = {}
    for row in rows:
        x, y = row["middle"]
        cells.setdefault((math.floor(x * CELL), math.floor(y * CELL)), []).append(row)
    body, index, start = bytearray(), bytearray(), 8 + 12 * len(cells)
    for (column, line), list_ in sorted(cells.items()):
        index += struct.pack("<HHIHH", column, line, start + len(body), len(list_), 0)
        for row in sorted(list_, key=lambda r: -r["area"]):
            body += struct.pack("<BBBB", len(row["points"]), row["storeys"], row["kind"], 0)
            for lon, lat in row["points"]:
                body += struct.pack("<hh", *(max(-32768, min(32767, round((v * CELL - c) * GRAIN))) for v, c in ((lon, column), (lat, line))))
    return struct.pack("<II", MAGIC, len(cells)) + bytes(index) + bytes(body), len(cells)


def main():
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--pbf", type=Path, required=True)
    parser.add_argument("--cache", type=Path, help="pickled rows of a former run, kept outside the project")
    args = parser.parse_args()
    DEST.mkdir(parents=True, exist_ok=True)
    note = {"input": "https://download.geofabrik.de/asia/south-korea/" + args.pbf.name, "attribution": "© OpenStreetMap contributors, via Geofabrik",
            "copyright": "https://www.openstreetmap.org/copyright", "license": "https://opendatacommons.org/licenses/odbl/1-0/", "regions": {}}
    for region, bounds in REGIONS.items():
        cache = args.cache and args.cache.with_suffix(f".{region}.pkl")
        if cache and cache.is_file():
            rows = pickle.loads(cache.read_bytes())
        else:
            rows = extract(args.pbf, bounds)
            if cache:
                cache.write_bytes(pickle.dumps(rows))
        chosen, guessed = choose(rows)
        data, cells = pack(chosen)
        (DEST / f"{region}.bin").write_bytes(data)
        note["regions"][region] = {"bounds": bounds, "buildings": len(chosen), "cells": cells, "storeys_from_shape": guessed, "bytes": len(data),
                                   "sha256": hashlib.sha256(data).hexdigest()}
        print(region, note["regions"][region])
    (DEST / "sources.json").write_text(json.dumps(note, ensure_ascii=False, indent=2) + "\n", encoding="utf-8", newline="\n")


if __name__ == "__main__":
    main()
