"""Build the Han river shoreline for close UAM water shading from the existing OSM extract."""
from __future__ import annotations

import argparse
import hashlib
import json
import math
from pathlib import Path
import struct
import zlib

import numpy as np

ROOT = Path(__file__).resolve().parents[2]
DEST = ROOT / "models/visual_assets/environment/street_lights"
LON, LAT, WIDTH, HEIGHT, METRES = 127., 37.56, 3072, 1280, 12.5
RELATIONS = {152336, 3769500}
DISPLAY_RELATIONS = RELATIONS | {9035438}  # Tancheon Stream, presentation only
METRES_PER_CODE = .5
RANGE_M = 128 * METRES_PER_CODE


def ground(lon, lat):
    """WGS84 tangent plane shared with han_banks.js, south to north."""
    e2 = .0066943799901413165
    p, ref, a = map(math.radians, (lat, LAT, lon-LON))
    c, s = math.cos(p), math.sin(p)
    ns = 6378137/math.sqrt(1-e2*s*s)
    n0 = 6378137/math.sqrt(1-e2*math.sin(ref)**2)
    east = ns*c*math.sin(a)
    north = (ns*(1-e2)*s-n0*(1-e2)*math.sin(ref))*math.cos(ref)
    north -= (ns*c*math.cos(a)-n0*math.cos(ref))*math.sin(ref)
    return east, north


def boundaries(pbf, relations=RELATIONS):
    import osmium as osm
    from shapely import from_wkb, union_all
    factory = osm.geom.WKBFactory()
    water = {}
    areas = (osm.FileProcessor(str(pbf)).with_areas(osm.filter.IdFilter(sorted(relations)))
             .with_filter(osm.filter.EntityFilter(osm.osm.AREA))
             .with_filter(osm.filter.KeyFilter('water', 'natural')))
    for area in areas:
        if area.from_way() or area.orig_id() not in relations:
            continue
        if area.tags.get("natural") != "water" or area.tags.get("water") != "river":
            raise ValueError("Han river tagging changed")
        water[area.orig_id()] = from_wkb(factory.create_multipolygon(area))
    if water.keys() != relations:
        raise ValueError("Han river boundaries unavailable")
    river = union_all(list(water.values()))
    if not river.is_valid:
        raise ValueError("Invalid Han multipolygon")
    polygons = river.geoms if river.geom_type == "MultiPolygon" else [river]
    return [[[ground(x, y) for x, y in ring.coords] for ring in [poly.exterior, *poly.interiors]]
            for poly in polygons]


def shore_field(polygons, columns, rows, step):
    """Exact point-to-segment distance in a 64 m band, with even/odd island cutouts."""
    x = (np.arange(columns)+.5-columns/2)*step
    y = (np.arange(rows)+.5-rows/2)*step
    best = np.full((rows, columns), RANGE_M**2)
    wet = np.zeros(best.shape, dtype=bool)
    for polygon in polygons:
        edges = np.zeros(best.shape, dtype=bool)
        for ring in polygon:
            for (x0, y0), (x1, y1) in zip(ring, ring[1:]):
                dx, dy = x1-x0, y1-y0
                ll = dx*dx+dy*dy
                if ll < 1.e-12:
                    continue
                low, high = min(y0, y1), max(y0, y1)
                start, end = np.searchsorted(y, (low, high))
                if start < end:
                    crossing = x0+(y[start:end]-y0)*dx/dy
                    col = np.searchsorted(x, crossing)
                    valid = col < columns
                    edges[np.arange(start, end)[valid], col[valid]] ^= True
                left, right = np.searchsorted(x, [min(x0, x1)-RANGE_M, max(x0, x1)+RANGE_M])
                bottom, top = np.searchsorted(y, [low-RANGE_M, high+RANGE_M])
                if left >= right or bottom >= top:
                    continue
                u, v = x[None, left:right]-x0, y[bottom:top, None]-y0
                t = np.clip((dx*u+dy*v)/ll, 0, 1)
                patch = best[bottom:top, left:right]
                np.minimum(patch, (u-t*dx)**2+(v-t*dy)**2, out=patch)
        # Accumulate in uint8. A row may contain several disjoint islands.
        wet |= np.cumsum(edges, axis=1, dtype=np.uint8) & 1 != 0
    distance = np.sqrt(best)
    distance[~wet] *= -1
    return np.clip(np.rint(128+distance/METRES_PER_CODE), 0, 255).astype(np.uint8)


def encode(pixels):
    """Little-endian 14 bit lengths. 00 literal, 01 land, 10 deep water."""
    flat = pixels.reshape(-1)
    kind = np.where(flat == 0, 1, np.where(flat == 255, 2, 0)).astype(np.uint8)
    ends = np.r_[np.flatnonzero(kind[:-1] != kind[1:])+1, len(flat)]
    out = bytearray()
    first = 0
    for last in ends:
        tag = int(kind[first])
        while first < last:
            n = min(int(last)-first, 16383)
            out += struct.pack("<H", (tag << 14) | n)
            if not tag:
                out += flat[first:first+n].tobytes()
            first += n
    return bytes(out)


def build(pbf, destination, *, display=False):
    source = json.loads((destination / "sources.json").read_text(encoding="utf8"))
    with pbf.open("rb") as file:
        digest = hashlib.file_digest(file, "sha256").hexdigest()
    if digest != source["input_sha256"]:
        raise ValueError("The street and river extracts must have the same reference date")
    relations = DISPLAY_RELATIONS if display else RELATIONS
    polygons = boundaries(pbf, relations)
    field = shore_field(polygons, WIDTH, HEIGHT, METRES)
    packed = encode(field)
    header = struct.pack("<4sHHfddI", b"HBR1", WIDTH, HEIGHT, METRES, LON, LAT, zlib.crc32(packed))
    raw = header + packed
    info = {k: source[k] for k in ("input", "input_sha256", "attribution", "license", "copyright")}
    info.update(relations=sorted(relations), centre_deg=[LON, LAT], metres_per_pixel=METRES, metres_per_code=METRES_PER_CODE,
                columns=WIDTH, rows=HEIGHT, islands=sum(len(poly)-1 for poly in polygons),
                sha256=hashlib.sha256(raw).hexdigest())
    name = "seoul" if display else "han"
    (destination / f"{name}_banks.bin").write_bytes(raw)
    (destination / f"{name}_sources.json").write_text(json.dumps(info, ensure_ascii=False, indent=2)+"\n", encoding="utf8")
    print("bytes", len(raw), "pixels", field.size, "wet", int((field > 128).sum()), info["sha256"])


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("pbf", type=Path)
    parser.add_argument("--display", action="store_true", help="Build the display-only shoreline including Tancheon.")
    args = parser.parse_args()
    build(args.pbf, DEST, display=args.display)
