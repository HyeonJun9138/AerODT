"""How far each V-World photo building of a place has to come down to stand on the ground the drone simulator draws,
and where the provider's own tree models stand so that AeroDT's trees can take their place.

The map lifts every photo building by one figure (the geoid at the place plus 3 m, building_streaming.js
vworldBuildingLift). The ground under a building is the bare-earth model (FABDEM), which disagrees with the
provider's own ground by a metre or two either way: round Gwanghwamun the buildings stood a median 1.9 m in the air
(2026-12-17). This writes one picture over the place, read by the buildings' shader:

    red    the shift of the building standing there, (shift + 10.75) / 0.05, shift in metres (down is negative)
    green  255 where the provider's tree crowns stand (they are not drawn; AeroDT's 3D trees stand there)
    blue   the drawn ground's height, (height - 30) / 0.2, ellipsoid metres (for the tree test)

Rows run from north to south, columns from west to east, `px_m` metres a pixel round the place's origin.

    python -I building_fit.py <saved tiles folder> <ground DB folder> <out folder> [--half 1000] [--px 1]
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

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT))
sys.path.insert(0, str(Path(__file__).resolve().parent))
from data.terrain.local_dem import LocalDem  # noqa: E402
import vworld_tiles  # noqa: E402

SHIFT_OFFSET, SHIFT_STEP = 10.75, 0.05
GROUND_BASE, GROUND_STEP = 30.0, 0.2
BARE_EARTH_BASE_OFFSET = 3
LANDMARK_PREFIX = "1000000"      # the provider's landscape models (trees, planters) of the square
TREE_ABOVE_M = 2.2               # what stands this far above a landscape model's base is a tree crown


def rendered_ground(dem, lon, lat):
    """The terrain the map draws: the 65-by-65 height tiles of level 14 (local_terrain.py), between their samples."""
    level, size = 14, 65
    step = 180 / 2 ** level
    span = step / (size - 1)
    x = np.floor((lon + 180) / step); y = np.floor((90 - lat) / step)
    west = -180 + x * step; north = 90 - y * step
    fx = (lon - west) / span; fy = (north - lat) / span
    c = np.floor(fx); r = np.floor(fy)
    tx, ty = fx - c, fy - r
    corners = []
    for dc, dr in ((0, 0), (1, 0), (0, 1), (1, 1)):
        h, _ = dem.sample_many(west + (c + dc) * span, north - (r + dr) * span)
        corners.append(np.asarray(h, float))
    a, b, cc, d = corners
    return a * (1 - tx) * (1 - ty) + b * tx * (1 - ty) + cc * (1 - tx) * ty + d * tx * ty


def main():
    # Only offline tile fitting needs SciPy. The viewer bundle uses rendered_ground.
    from scipy import ndimage
    ap = argparse.ArgumentParser()
    ap.add_argument("tiles"); ap.add_argument("db"); ap.add_argument("out")
    ap.add_argument("--half", type=float, default=1000.0); ap.add_argument("--px", type=float, default=1.0)
    # Only hide the provider's tree models; every building stays where the map puts it (2026-12-17: the drone field
    # keeps the V-World photograph and buildings, AeroDT's trees stand among them).
    ap.add_argument("--trees-only", action="store_true")
    args = ap.parse_args()
    db = pickle.loads((Path(args.db) / "ground_local.pkl").read_bytes())
    lon0, lat0 = db["origin"]
    kx = 111320 * math.cos(math.radians(lat0)); ky = 110574
    half, px = args.half, args.px
    n = int(round(2 * half / px))

    def local(lon, lat):
        return (np.asarray(lon) - lon0) * kx, (np.asarray(lat) - lat0) * ky

    rows = vworld_tiles.main(args.tiles, None, keep=None)
    landmarks = {r["name"] for r in rows if str(r["name"]).startswith(LANDMARK_PREFIX)}
    rows = vworld_tiles.main(args.tiles, None, keep=landmarks) if landmarks else rows
    best = {}
    for r in rows:
        e, nn = local(r["lon"], r["lat"])
        if abs(e) > half + 200 or abs(nn) > half + 200:
            continue
        k = r["name"]
        if k not in best or (r["lod"], r["vertices"]) > (best[k]["lod"], best[k]["vertices"]):
            best[k] = r
    feats = list(best.values())
    dem = LocalDem(ROOT / "data/workspace/terrain/fabdem_v1_2/package")
    geoid0 = dem._sample(dem.manifest["geoid"], lon0, lat0)
    lift = round(geoid0 + BARE_EARTH_BASE_OFFSET, 1)
    blon = np.array([f["base_lon"] for f in feats]); blat = np.array([f["base_lat"] for f in feats])
    ground = rendered_ground(dem, blon, blat)
    shift = ground - (np.array([f["base"] for f in feats]) + lift)
    # Only what floats comes down. A building already in the ground (an exhibit sunk below the square, a base under
    # a slope) is left where it is.
    shift = np.clip(np.minimum(shift, 0.0), -SHIFT_OFFSET, 0.0)

    def pix(e, nn):
        return ((np.asarray(e) + half) / px, (half - np.asarray(nn)) / px)

    order = np.argsort([-(f["east"] - f["west"]) * (f["north"] - f["south"]) for f in feats])
    value = np.zeros((n, n), np.float32)
    covered = np.zeros((n, n), bool)
    for i in order:
        f = feats[i]
        if len(f["hull"]) < 3:
            continue
        hull = np.array(f["hull"])
        x, y = pix(*local(hull[:, 0], hull[:, 1]))
        im = Image.new("L", (n, n), 0)
        ImageDraw.Draw(im).polygon(list(zip(x.tolist(), y.tolist())), fill=255)
        m = np.asarray(im) > 0
        value[m] = shift[i]; covered |= m
    # Walls a little outside a hull (float precision on the GPU is about half a metre) take the nearest building's
    # value; a light blur keeps two neighbours with different shifts from tearing a wall between them.
    idx = ndimage.distance_transform_edt(~covered, return_distances=False, return_indices=True)
    value = value[idx[0], idx[1]]
    value = ndimage.gaussian_filter(value, 1.0 / px)

    # The provider's tree crowns in its landscape models: clusters of what stands above the model's base.
    trees = []
    erase = np.zeros((n, n), bool)
    erase_base = np.full((n, n), np.nan, np.float32)
    for f in feats:
        if f["name"] not in landmarks or "points" not in f:
            continue
        p = np.array(f["points"])
        top = p[p[:, 2] > f["base"] + TREE_ABOVE_M]
        if not len(top):
            continue
        e, nn = local(top[:, 0], top[:, 1])
        cell = .5
        gx = np.floor((e - e.min()) / cell).astype(int) + 2; gy = np.floor((nn - nn.min()) / cell).astype(int) + 2
        hmap = np.zeros((gx.max() + 3, gy.max() + 3), np.float32)
        np.maximum.at(hmap, (gx, gy), (top[:, 2] - f["base"]).astype(np.float32))
        hmap = ndimage.grey_closing(hmap, size=3)
        # Every crown cell (a lamp head is too small to count), a metre wider: hidden whether or not a peak was found.
        lab_all, n_all = ndimage.label(hmap > TREE_ABOVE_M)
        sizes = ndimage.sum(np.ones_like(hmap), lab_all, index=np.arange(1, n_all + 1)) * cell * cell
        crown_cells = np.isin(lab_all, np.flatnonzero(sizes >= 2.0) + 1)
        crown_cells = ndimage.binary_dilation(crown_cells, iterations=int(1.0 / cell))
        ci_, cj_ = np.nonzero(crown_cells)
        ce_ = e.min() + (ci_ - 2 + .5) * cell; cn_ = nn.min() + (cj_ - 2 + .5) * cell
        hx, hy = pix(ce_, cn_)
        keep_ = (hx >= 0) & (hy >= 0) & (hx < n) & (hy < n)
        erase[hy[keep_].astype(int), hx[keep_].astype(int)] = True
        erase_base[hy[keep_].astype(int), hx[keep_].astype(int)] = f["base"] + lift
        smooth = ndimage.gaussian_filter(hmap, 1.2)
        # One tree a crown top: the highest point within 1.6 m, at least 2.6 m apart.
        peaks = (smooth == ndimage.maximum_filter(smooth, size=7)) & (hmap > TREE_ABOVE_M + .5)
        markers, count = ndimage.label(peaks)
        from skimage.segmentation import watershed
        crowns = watershed(-smooth, markers, mask=hmap > TREE_ABOVE_M)
        for k in range(1, count + 1):
            region = crowns == k
            area = region.sum() * cell * cell
            if area < 2.0:
                continue
            ci, cj = np.argwhere(region).mean(axis=0)
            ce = e.min() + (ci - 2 + .5) * cell; cn = nn.min() + (cj - 2 + .5) * cell
            radius = math.sqrt(area / math.pi)
            height = float(hmap[region].max())
            trees.append({"east_m": round(float(ce), 2), "north_m": round(float(cn), 2), "crown_m": round(2 * radius, 2),
                          "height_m": round(height, 2), "source": "vworld3d", "model": f["name"],
                          "base_h": round(float(f["base"] + lift), 2)})
    # Only trees inside the picture can be hidden and replaced (a neighbouring place's square, 800 m off at 서울광장,
    # keeps its own).
    trees = [t for t in trees if abs(t["east_m"]) <= half and abs(t["north_m"]) <= half]
    # The crowns' ground disks (crown plus a metre) are where the shader hides the provider's trees.
    yy, xx = np.mgrid[0:n, 0:n]
    for t in trees:
        cx, cy = pix(t["east_m"], t["north_m"])
        r = (t["crown_m"] / 2 + 1.0) / px
        x0, x1 = int(max(0, cx - r - 1)), int(min(n, cx + r + 2)); y0, y1 = int(max(0, cy - r - 1)), int(min(n, cy + r + 2))
        sub = (xx[y0:y1, x0:x1] + .5 - cx) ** 2 + (yy[y0:y1, x0:x1] + .5 - cy) ** 2 <= r * r
        erase[y0:y1, x0:x1] |= sub
        patch = erase_base[y0:y1, x0:x1]
        patch[sub & np.isnan(patch)] = t["base_h"]

    # The drawn ground, every 8 pixels, then smoothly filled in.
    step = 8
    gy_, gx_ = np.mgrid[0:n:step, 0:n:step]
    e = gx_ * px - half + px / 2; nn = half - gy_ * px - px / 2
    glon = lon0 + e / kx; glat = lat0 + nn / ky
    gh = rendered_ground(dem, glon.ravel(), glat.ravel()).reshape(glon.shape)
    gh = ndimage.zoom(gh, (n / gh.shape[0], n / gh.shape[1]), order=1)[:n, :n]

    # Places changed since the provider's models (the ground DB's clear_zones.json): every model there is hidden.
    zones_path = Path(args.db) / "clear_zones.json"
    for z in (json.loads(zones_path.read_text(encoding="utf-8")) if zones_path.exists() else []):
        x0, y1 = pix(z["box"][0], z["box"][1]); x1, y0 = pix(z["box"][2], z["box"][3])
        erase[int(max(0, y0)):int(min(n, y1)) + 1, int(max(0, x0)):int(min(n, x1)) + 1] = True
        erase_base[int(max(0, y0)):int(min(n, y1)) + 1, int(max(0, x0)):int(min(n, x1)) + 1] = GROUND_BASE - 10
    if args.trees_only:
        # Buildings stay; the tree test is made against the provider model's own base as the map draws it.
        value = np.zeros_like(value)
        gh = np.where(erase & np.isfinite(erase_base), erase_base, gh)
    red = np.clip(np.round((value + SHIFT_OFFSET) / SHIFT_STEP), 0, 255).astype(np.uint8)
    green = (erase * 255).astype(np.uint8)
    blue = np.clip(np.round((gh - GROUND_BASE) / GROUND_STEP), 0, 255).astype(np.uint8)
    rgb = np.dstack([red, green, blue])
    out = Path(args.out); out.mkdir(parents=True, exist_ok=True)
    Image.fromarray(rgb, "RGB").save(out / "fit.png", optimize=True)
    version = hashlib.sha1(rgb.tobytes()).hexdigest()[:12]
    meta = {"schema_version": 1, "origin": [lon0, lat0], "half_m": half, "px_m": px, "size": n, "image": "fit.png",
            "version": version, "lift_m": lift, "shift": {"offset": SHIFT_OFFSET, "step": SHIFT_STEP},
            "ground": {"base": GROUND_BASE, "step": GROUND_STEP}, "tree_above_m": 1.2, "shift_buildings": not args.trees_only,
            "buildings": len(feats), "lowered": int((shift < -.3).sum()),
            "shift_m": {"p5": round(float(np.percentile(shift, 5)), 2), "median": round(float(np.median(shift)), 2)},
            "provider_trees": len(trees),
            "credit": "V-World 3D buildings (국토교통부), FABDEM"}
    (out / "fit.json").write_text(json.dumps(meta, ensure_ascii=False, indent=1), encoding="utf-8")
    index_path = out.parent / "index.json"
    index = json.loads(index_path.read_text(encoding="utf-8")) if index_path.exists() else {"schema_version": 1, "places": {}}
    index["places"][out.name] = {"version": version}
    index_path.write_text(json.dumps(index, ensure_ascii=False, indent=1), encoding="utf-8")
    (Path(args.db) / "vworld_trees.json").write_text(json.dumps(trees, ensure_ascii=False, indent=1), encoding="utf-8")
    print(json.dumps({k: meta[k] for k in ("buildings", "lowered", "shift_m", "provider_trees", "lift_m", "version")}))


if __name__ == "__main__":
    main()
