"""Low planting for the open land of a place's parks (2026-12-17, the user: parks and scrub left empty look like a
wasteland; they need not be true to life, only not bare). Added to trees3d.json after tree_db.py, as records with
`source` "fill", so tree_tiles.py stands them with the trees.

Where: the ground DB's grass, planting and wood (OSM park, grass, meadow, grassland, wood, scrub), less roads,
paths, buildings, water, pitches, playgrounds, plazas, parking, the crowns already standing and what the photograph
shows as paved or bare (bright). What, by the photograph (z18, the same measures as detect_canopy.py --parks):

    lawn    smooth mown grass, and any grass of a small park (under 2 ha): islands every 26 m or so, a small tree or a broadleaf with three to six shrubs (a lawn
            joined to a square or a pedestrian area is left open)
    scrub   dark green without crowns, and woods where no crown was found: shrubs every 3.6 m, a small tree in ten
    meadow  the rest (tall or dry grass): clumps of tall grass in patches (about one every 2.3 m on average, thick
            in some places and thin in others, so no rows show) in the look of the photograph (green, yellow-green,
            dry with silver plumes, reeds by the water) and a few shrub islands

Nothing within --pad-clear (30 m) of the take-off pad.

    python -I park_fill.py <ground DB folder> <photo mosaic png> [--pad-clear 30]
"""
import argparse
import hashlib
import json
import math
import pickle
import sys
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw
from scipy import ndimage
from shapely.geometry import LineString, MultiLineString, Polygon

sys.path.insert(0, str(Path(__file__).resolve().parent))
from webmercator import Place  # noqa: E402
import building_fit  # noqa: E402
import detect_canopy  # noqa: E402
from data.terrain.local_dem import LocalDem  # noqa: E402

GREEN = ("grass", "planting", "wood")
SMALL_PARK_M2 = 20000.0
NOT_HERE = ("water", "pitch_grass", "pitch_hard", "playground", "plaza", "pedestrian", "parking", "sand", "construction", "rock")


def unit(seed, salt):
    return int(hashlib.sha1(f"{seed}:{salt}".encode()).hexdigest()[:8], 16) / 0xFFFFFFFF


def main():
    cli = argparse.ArgumentParser()
    cli.add_argument("db", type=Path)
    cli.add_argument("mosaic", type=Path)
    cli.add_argument("--pad-clear", type=float, default=30.0)
    args = cli.parse_args()
    db = pickle.loads((args.db / "ground_local.pkl").read_bytes())
    lon0, lat0 = db["origin"]
    half = float(db["half"])
    place = Place(lon0, lat0)
    layers = db["layers"]
    n = int(round(2 * half))

    def raster(geoms, grow=0.0):
        image = Image.new("L", (n, n), 0)
        ink = ImageDraw.Draw(image)
        for geom in geoms:
            if isinstance(geom, (LineString, MultiLineString)):
                geom = geom.buffer(max(grow, 1.0))
            elif grow:
                geom = geom.buffer(grow)
            for poly in getattr(geom, "geoms", [geom]):
                if isinstance(poly, Polygon) and not poly.is_empty:
                    ink.polygon([(e + half, half - nn) for e, nn in poly.exterior.coords], fill=255)
                    for ring in poly.interiors:
                        ink.polygon([(e + half, half - nn) for e, nn in ring.coords], fill=0)
        return np.asarray(image) > 0

    surfaces = layers.get("surfaces", [])
    green = raster([g for g, p in surfaces if p.get("cls") in GREEN])
    wood = raster([g for g, p in surfaces if p.get("cls") == "wood"])
    water = raster([g for g, p in surfaces if p.get("cls") == "water"])
    blocked = raster([g for g, p in surfaces if p.get("cls") in NOT_HERE])
    blocked |= raster([g for g, _ in layers.get("carriageway", [])], 0.5)
    blocked |= raster([g for g, _ in layers.get("sidewalks", [])])
    blocked |= raster([g for g, _ in layers.get("crosswalks", [])])
    blocked |= raster([g for g, _ in layers.get("buildings", [])], 2.0)
    blocked |= raster([g for g, _ in layers.get("paths", [])], 0.8)
    blocked |= raster([g for g, _ in layers.get("canopy", [])], 1.0)
    # Places changed since the photograph (clear_zones.json, e.g. 감사의 정원 at 광화문광장) are left to their models.
    zones = args.db / "clear_zones.json"
    for z in (json.loads(zones.read_text(encoding="utf-8")) if zones.exists() else []):
        x0, y0, x1, y1 = z["box"]
        blocked[max(0, int(half - y1)):max(0, int(half - y0)) + 1, max(0, int(x0 + half)):max(0, int(x1 + half)) + 1] = True

    # The photograph on the same 1 m grid.
    meta = json.loads(args.mosaic.with_suffix(".json").read_text(encoding="utf-8"))
    bx0, by0, bx1, by1 = meta["mercator_bounds"]
    picture = Image.open(args.mosaic).convert("RGB")
    # The texture measures were set on z18 (about 0.47 m a pixel); a finer photograph (광화문, z19) is brought to it,
    # or its grain makes every lawn look rough.
    step = max(1, int(round(0.47 / ((bx1 - bx0) / picture.width * place.scale))))
    if step > 1:
        picture = picture.reduce(step)
    photo = np.asarray(picture, dtype=np.float32)
    H, W = photo.shape[:2]
    mpp = (bx1 - bx0) / W * place.scale
    gains = np.array(db.get("canopy", {}).get("gains", [1, 1, 1]), np.float32)
    balanced = np.clip(photo * gains, 0, 255)
    lum_full = balanced @ np.array([.299, .587, .114], np.float32)
    k = max(3, int(round(5.0 / mpp)) | 1)
    m5 = ndimage.uniform_filter(lum_full, k)
    spread = np.sqrt(np.maximum(ndimage.uniform_filter(lum_full * lum_full, k) - m5 * m5, 0))
    smooth_full = ndimage.uniform_filter(spread, max(3, int(round(12.0 / mpp)) | 1))
    ee = np.arange(n) - half + .5
    E, N = np.meshgrid(ee, -ee)
    mx = place.x + E / place.scale; my = place.y + N / place.scale
    px = np.clip(((mx - bx0) / (bx1 - bx0) * W).astype(int), 0, W - 1)
    py = np.clip(((by1 - my) / (by1 - by0) * H).astype(int), 0, H - 1)
    rgb = balanced[py, px]
    lum = lum_full[py, px]
    smooth = smooth_full[py, px]
    r, g, b = rgb[..., 0], rgb[..., 1], rgb[..., 2]
    exg = 2 * g - r - b
    sat = (rgb.max(axis=-1) - rgb.min(axis=-1)) / np.maximum(rgb.max(axis=-1), 1)
    bare = (lum > 150) | ((sat < 0.08) & (lum > 95))
    del photo, balanced, lum_full, m5, spread, smooth_full

    open_land = green & ~blocked & ~bare & ~water
    open_land &= np.hypot(E, N) >= args.pad_clear
    room = ndimage.distance_transform_edt(open_land)          # metres to the nearest cell that is not open land
    limit = float(db.get("canopy", {}).get("crown_lum_limit", 85.0))
    # A small park's grass in town (under 2 ha: 세종로공원 at 광화문, flower beds) is a lawn whatever its texture; tall grass
    # belongs to the wide grassland of the big parks and the river banks.
    small_green = raster([g for g, p in surfaces if p.get("cls") in ("grass", "planting") and g.area < SMALL_PARK_M2])
    lawn = open_land & ((smooth < detect_canopy.SMOOTH_LAWN) | small_green) & ~wood
    scrub = open_land & ~lawn & (wood | ((exg > 14) & (lum < limit)))
    meadow = open_land & ~lawn & ~scrub
    near_water = ndimage.distance_transform_edt(~water) <= 15

    rng = np.random.default_rng(int(hashlib.sha1(args.db.name.encode()).hexdigest()[:8], 16))
    records = []

    def cells(spacing, mask, jitter=.4):
        g = np.arange(-half + spacing / 2, half, spacing)
        ge, gn = np.meshgrid(g, g)
        ge = ge + rng.uniform(-jitter, jitter, ge.shape) * spacing
        gn = gn + rng.uniform(-jitter, jitter, gn.shape) * spacing
        col = np.clip((ge + half).astype(int), 0, n - 1); row = np.clip((half - gn).astype(int), 0, n - 1)
        keep = mask[row, col]
        return ge[keep], gn[keep], row[keep], col[keep]

    def add(e, nn, kind, height, crown, cls, variant=None, forest=False):
        rid = f"fill:{cls}/{int(e * 10)}_{int(nn * 10)}_{kind}"
        rec = {"east_m": round(float(e), 2), "north_m": round(float(nn), 2), "crown_m": round(float(crown), 2), "height_m": round(float(height), 2),
               "kind": kind, "source": "fill", "fill": cls, "id": rid, "confidence": .2, "height_source": "fill",
               "variant": int(variant if variant is not None else unit(rid, "variant") * 3), "yaw_deg": round(unit(rid, "yaw") * 360, 1)}
        if forest:
            rec["forest"] = True
        records.append(rec)

    def islands(spacing, mask, shrubs, tree_chance):
        taken = np.zeros_like(mask)
        for e, nn, row, col in zip(*cells(spacing, mask & (room >= 3.0))):
            if rng.uniform() < tree_chance:
                kind = "small" if rng.uniform() < .65 else "broadleaf"
                crown = rng.uniform(3.5, 5.5) if kind == "small" else rng.uniform(5.0, 7.5)
                height = crown * (1.05 if kind == "small" else 1.25) * rng.uniform(.9, 1.15)
                add(e, nn, kind, height, crown, "island")
            for _ in range(int(rng.integers(*shrubs))):
                a = rng.uniform(0, 2 * math.pi); d = rng.uniform(2.0, 5.5)
                se, sn = e + d * math.cos(a), nn + d * math.sin(a)
                sc, sr = int(se + half), int(half - sn)
                if 0 <= sr < n and 0 <= sc < n and mask[sr, sc] and room[sr, sc] >= 1.2:
                    crown = rng.uniform(1.8, 3.4)
                    # The light shape near too: an island shrub is seen from the air, many at once.
                    add(se, sn, "shrub", crown * rng.uniform(.6, .85), crown, "island", forest=True)
            taken[max(0, row - 7):row + 8, max(0, col - 7):col + 8] = True
        return taken

    # A lawn joined to a square or a pedestrian area (육조마당 at 광화문) is kept open; park lawns get islands.
    squares = ndimage.binary_dilation(raster([g for g, p in surfaces if p.get("cls") in ("plaza", "pedestrian")]), iterations=3)
    parts, count = ndimage.label(lawn)
    open_lawns = np.unique(parts[squares & (parts > 0)])
    park_lawn = lawn & ~np.isin(parts, open_lawns[open_lawns > 0])
    islands(26.0, park_lawn, (3, 7), .6)
    meadow_islands = islands(22.0, meadow, (2, 5), .15)
    for e, nn, row, col in zip(*cells(3.6, scrub & (room >= 1.2), jitter=.5)):
        if rng.uniform() < .1 and room[row, col] >= 2.5:
            crown = rng.uniform(3.5, 5.0)
            add(e, nn, "small", crown * rng.uniform(1.0, 1.2), crown, "scrub")
        else:
            crown = rng.uniform(2.2, 3.8)
            add(e, nn, "shrub", crown * rng.uniform(.6, .8), crown, "scrub", forest=True)
    # Patches: a smooth random field about 8 m across thickens and thins the clumps and makes them taller where thick.
    field = ndimage.gaussian_filter(rng.normal(0, 1, (n, n)).astype(np.float32), 6.0)
    field /= max(float(field.std()), 1e-6)
    for e, nn, row, col in zip(*cells(1.6, meadow & ~meadow_islands & (room >= .6), jitter=.5)):
        z = float(field[row, col])
        if rng.uniform() > min(.95, max(.02, .5 + .5 * z)):
            continue
        if near_water[row, col]:
            look = 3
        elif exg[row, col] < 12 or r[row, col] > g[row, col] * .97:
            look = 2
        elif exg[row, col] > 28 and lum[row, col] < 110:
            look = 0
        else:
            look = 1
        height = rng.uniform(1.0, 1.6) * (1.25 if look >= 2 else 1.0) * (0.85 + 0.15 * min(1.5, max(-1.0, z)))
        add(e, nn, "grass", height, height * rng.uniform(.7, .95), "meadow", variant=look)

    dem = LocalDem(building_fit.ROOT / "data/workspace/terrain/fabdem_v1_2/package")
    kx = 111320 * math.cos(math.radians(lat0)); ky = 110574
    lon = np.array([lon0 + t["east_m"] / kx for t in records]); lat = np.array([lat0 + t["north_m"] / ky for t in records])
    ground = building_fit.rendered_ground(dem, lon, lat) if records else []
    for t, h, a, bb in zip(records, ground, lon, lat):
        t["ground_h"] = round(float(h), 2); t["lon"] = round(float(a), 7); t["lat"] = round(float(bb), 7)

    path = args.db / "trees3d.json"
    trees = json.loads(path.read_text(encoding="utf-8"))
    kept = [t for t in trees["trees"] if t.get("source") != "fill"]
    trees["trees"] = kept + records
    trees["kinds"] = {kk: sum(1 for t in trees["trees"] if t["kind"] == kk) for kk in sorted({t["kind"] for t in trees["trees"]})}
    trees["sources"] = {s: sum(1 for t in trees["trees"] if t["source"] == s) for s in sorted({str(t["source"]) for t in trees["trees"]})}
    area = {c: int(m.sum()) for c, m in (("lawn", lawn), ("scrub", scrub), ("meadow", meadow))}
    trees["fill"] = {"area_m2": area, "pad_clear_m": args.pad_clear,
                     "added": {c: sum(1 for t in records if t["fill"] == c) for c in ("island", "scrub", "meadow")}}
    path.write_text(json.dumps(trees, ensure_ascii=False), encoding="utf-8")
    print(json.dumps({"trees": len(kept), "fill": len(records), **trees["fill"]}, ensure_ascii=False))


if __name__ == "__main__":
    main()
