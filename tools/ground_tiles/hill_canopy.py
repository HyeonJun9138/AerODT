"""The wooded hills round a drone place, covered thick with cheap canopy mounds (2026-12-17, the user: cover the
mountains like the parks, bushy and dense, without load; nobody sees them up close). Writes hills3d.json into the
place's ground DB; tree_tiles.py stands the mounds in their own coarse blocks.

Where: OpenStreetMap's woods (forest_extract.py) in a ring from the place's own tree square out to --radius (5 km),
less what the photograph shows as bright (rock, roofs) or water. The z15 photograph of the region is a mixed season
(the northern mountains are bare), so it does not choose the woods, only takes out what is plainly not wood.

    python -I hill_canopy.py <ground DB folder> <woods geojson> <region photo png> [--radius 5000] [--spacing 11]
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

sys.path.insert(0, str(Path(__file__).resolve().parent))
from webmercator import Place  # noqa: E402
import building_fit  # noqa: E402
from data.terrain.local_dem import LocalDem  # noqa: E402

CELL = 5.0      # metres a cell of the working grid


def unit(seed, salt):
    return int(hashlib.sha1(f"{seed}:{salt}".encode()).hexdigest()[:8], 16) / 0xFFFFFFFF


def main():
    cli = argparse.ArgumentParser()
    cli.add_argument("db", type=Path)
    cli.add_argument("woods", type=Path)
    cli.add_argument("photo", type=Path)
    cli.add_argument("--radius", type=float, default=5000.0)
    cli.add_argument("--spacing", type=float, default=11.0)
    args = cli.parse_args()
    db = pickle.loads((args.db / "ground_local.pkl").read_bytes())
    lon0, lat0 = db["origin"]
    half = float(db["half"])
    place = Place(lon0, lat0)
    kx = 111320 * math.cos(math.radians(lat0)); ky = 110574
    R = args.radius
    n = int(round(2 * R / CELL))

    def px(lon, lat):
        return ((np.asarray(lon) - lon0) * kx + R) / CELL, (R - (np.asarray(lat) - lat0) * ky) / CELL

    image = Image.new("L", (n, n), 0)
    ink = ImageDraw.Draw(image)
    woods = json.loads(args.woods.read_text(encoding="utf-8"))["features"]
    for f in woods:
        for poly in f["geometry"]["coordinates"]:
            ring = np.asarray(poly[0])
            x, y = px(ring[:, 0], ring[:, 1])
            if x.max() < 0 or y.max() < 0 or x.min() > n or y.min() > n:
                continue
            ink.polygon(list(zip(x.tolist(), y.tolist())), fill=255)
            for hole in poly[1:]:
                h = np.asarray(hole)
                hx, hy = px(h[:, 0], h[:, 1])
                ink.polygon(list(zip(hx.tolist(), hy.tolist())), fill=0)
    wood = np.asarray(image) > 0

    meta = json.loads(args.photo.with_suffix(".json").read_text(encoding="utf-8"))
    bx0, by0, bx1, by1 = meta["mercator_bounds"]
    Image.MAX_IMAGE_PIXELS = None
    photo = np.asarray(Image.open(args.photo).convert("RGB"), dtype=np.float32)
    H, W = photo.shape[:2]
    ee = (np.arange(n) + .5) * CELL - R
    E, N = np.meshgrid(ee, -ee)
    mx = place.x + E / place.scale; my = place.y + N / place.scale
    pxs = np.clip(((mx - bx0) / (bx1 - bx0) * W).astype(int), 0, W - 1)
    pys = np.clip(((by1 - my) / (by1 - by0) * H).astype(int), 0, H - 1)
    rgb = photo[pys, pxs]
    del photo
    lum = rgb @ np.array([.299, .587, .114], np.float32)
    blue = rgb[..., 2] > rgb[..., 1] * 1.05
    bright = ndimage.binary_dilation(lum > 150, iterations=1)
    water = (lum < 45) & blue
    keep = wood & ~bright & ~water
    keep &= (np.abs(E) > half) | (np.abs(N) > half)          # the place's own trees stand inside its square
    keep &= np.hypot(E, N) <= R

    rng = np.random.default_rng(int(hashlib.sha1(args.db.name.encode()).hexdigest()[:8], 16) + 7)
    s = args.spacing
    g = np.arange(-R + s / 2, R, s)
    ge, gn = np.meshgrid(g, g)
    ge = ge + rng.uniform(-.5, .5, ge.shape) * s
    gn = gn + rng.uniform(-.5, .5, gn.shape) * s
    col = np.clip(((ge + R) / CELL).astype(int), 0, n - 1); row = np.clip(((R - gn) / CELL).astype(int), 0, n - 1)
    sel = keep[row, col]
    ge, gn = ge[sel], gn[sel]
    records = []
    for e, nn in zip(ge, gn):
        rid = f"hill:{int(e)}_{int(nn)}"
        crown = rng.uniform(11.0, 16.0)
        records.append({"east_m": round(float(e), 1), "north_m": round(float(nn), 1), "crown_m": round(float(crown), 1),
                        "height_m": round(float(rng.uniform(7.0, 11.0)), 1), "kind": "mound", "source": "hill", "id": rid,
                        "variant": 2 if unit(rid, "pine") < .3 else int(unit(rid, "look") * 2), "yaw_deg": round(unit(rid, "yaw") * 360, 1)})
    dem = LocalDem(building_fit.ROOT / "data/workspace/terrain/fabdem_v1_2/package")
    lon = lon0 + np.array([t["east_m"] for t in records]) / kx
    lat = lat0 + np.array([t["north_m"] for t in records]) / ky
    ground = building_fit.rendered_ground(dem, lon, lat) if records else []
    for t, h, a, b in zip(records, ground, lon, lat):
        t["ground_h"] = round(float(h), 2); t["lon"] = round(float(a), 7); t["lat"] = round(float(b), 7)
    out = {"schema_version": 1, "origin": [lon0, lat0], "radius_m": R, "inner_half_m": half, "spacing_m": s,
           "wood_m2": int(keep.sum() * CELL * CELL), "mounds": records}
    (args.db / "hills3d.json").write_text(json.dumps(out, ensure_ascii=False), encoding="utf-8")
    print(json.dumps({"mounds": len(records), "wood_km2": round(out["wood_m2"] / 1e6, 2)}))


if __name__ == "__main__":
    main()
