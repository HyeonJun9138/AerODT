"""Tree crowns read from the photograph, where the map has none (street trees, the trees of a plaza or a palace):
the photograph's colour balanced on the carriageway (which is grey), an excess-green index, texture to tell a crown
from a lawn, and clean-up of the shapes. Each crown becomes a polygon of the `canopy` layer and its trees points of
the `trees` layer, marked as coming from the photograph. Rooftop gardens (inside building footprints) are left out.

    python -I detect_canopy.py <ground_local.pkl> <mosaic png> [--out ground_local.pkl] [--check prefix] [--parks]

--parks (the parks and the river banks, 2026-12-17): crowns over lawns and woods are kept too, told from the lawn by
being green and darker than the lawn of the same photograph, and a crown too wide to be one tree (a grove, a wood)
is filled with trees on a jittered grid, marked `forest`.
"""
import argparse
import json
import pickle
import sys
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw
from rasterio import features
from rasterio.transform import Affine
from scipy import ndimage
from shapely.geometry import Point, Polygon, shape
from shapely.ops import unary_union
from skimage.feature import peak_local_max

sys.path.insert(0, str(Path(__file__).resolve().parent))
from webmercator import Place  # noqa: E402


# The spread of brightness over 5 m below which a wide green patch is taken for grass (see --parks).
SMOOTH_LAWN = 4.2
# The spread over 8 m of the photograph blurred to 1.5 m below which green has no crowns in it (see --parks).
CROWNLESS = 2.0


def main():
    cli = argparse.ArgumentParser()
    cli.add_argument("db", type=Path)
    cli.add_argument("mosaic", type=Path)
    cli.add_argument("--out", type=Path)
    cli.add_argument("--check", type=Path)
    cli.add_argument("--parks", action="store_true")
    cli.add_argument("--spacing", type=float, default=7.0, help="metres between the trees of a grove or a wood (--parks)")
    args = cli.parse_args()
    db = pickle.loads(args.db.read_bytes())
    place = Place(*db["origin"])
    meta = json.loads(args.mosaic.with_suffix(".json").read_text(encoding="utf-8"))
    west, south, east, north = meta["mercator_bounds"]
    photo = np.asarray(Image.open(args.mosaic).convert("RGB"), dtype=np.float32)
    height, width = photo.shape[:2]
    mpp_merc = (east - west) / width
    mpp = mpp_merc * place.scale

    def px(coords):
        out = []
        for e, n in coords:
            x, y = place.from_local(e, n)
            out.append(((x - west) / mpp_merc, (north - y) / mpp_merc))
        return out

    def raster(geoms, grow=0.0):
        image = Image.new("L", (width, height), 0)
        ink = ImageDraw.Draw(image)
        for geom in geoms:
            g = geom.buffer(grow) if grow else geom
            for poly in getattr(g, "geoms", [g]):
                if isinstance(poly, Polygon) and not poly.is_empty:
                    ink.polygon(px(poly.exterior.coords), fill=255)
                    for ring in poly.interiors:
                        ink.polygon(px(ring.coords), fill=0)
        return np.asarray(image) > 0

    layers = db["layers"]
    road = raster([g for g, _ in layers.get("carriageway", [])])
    buildings = raster([g for g, _ in layers.get("buildings", [])])
    lawns = raster([g for g, p in layers.get("surfaces", []) if p.get("cls") in ("grass", "planting", "pitch_grass", "wood")])
    water = raster([g for g, p in layers.get("surfaces", []) if p.get("cls") == "water"])
    # Balance the colour on the carriageway's grey.
    sample = photo[road]
    gray = np.median(sample, axis=0)
    gains = gray.mean() / gray
    balanced = np.clip(photo * gains, 0, 255)
    r, g, b = balanced[..., 0], balanced[..., 1], balanced[..., 2]
    exg = 2 * g - r - b
    lum = .299 * r + .587 * g + .114 * b
    # Crowns are rough: local spread of brightness over about a metre.
    mean = ndimage.uniform_filter(lum, 5)
    rough = np.sqrt(np.maximum(ndimage.uniform_filter(lum * lum, 5) - mean * mean, 0))
    # Leaves against painted green roofs (measured 2026-12-17 on this photograph: blue over green 0.86 for the mapped
    # trees, 0.94 for green pixels on roofs; roofs also brighter). Texture does not tell them apart at this scale.
    blue_green = b / np.maximum(g, 1)
    crown = (exg > 14) & (lum > 28) & (lum < 95) & (blue_green < .90) & ~water
    crown &= ~raster([g for g, _ in layers.get("buildings", [])], grow=3.0)
    if args.parks:
        # Over lawns and woods a crown is green and darker than the grass round it (its own shadows): measured at
        # Banpo (2026-12-17, z18) crowns had brightness 69 to 80, the lawns 110 to 130. The lawn's figure is taken
        # over all of it, trees included, so the threshold is kept between 80 and 95.
        open_lawn = lawns & ~water
        if open_lawn.sum() > 1000:
            lawn_lum = float(np.percentile(lum[open_lawn], 60))
            lawn_rough = float(np.percentile(rough[open_lawn], 50))
        else:
            lawn_lum, lawn_rough = 107.0, 6.0
        limit = min(max(lawn_lum - 12, 80.0), 95.0)
        over_green = (exg > 14) & (lum > 25) & (lum < limit) & (blue_green < .92) & ~water
        over_green &= ~raster([g for g, _ in layers.get("buildings", [])], grow=3.0)
        crown = (crown & ~lawns) | (over_green & lawns) | (over_green & ~road)
        db_lawn = {"lawn_lum": round(lawn_lum, 1), "lawn_rough": round(lawn_rough, 2), "crown_lum_limit": round(limit, 1)}
    else:
        # Lawns and planting are drawn as such; a crown over them cannot be told from them by colour.
        crown &= ~lawns
        db_lawn = {}
    open_r = max(1, int(round(.5 / mpp)))
    close_r = max(1, int(round(1.0 / mpp)))
    crown = ndimage.binary_opening(crown, structure=np.ones((2 * open_r + 1,) * 2))
    crown = ndimage.binary_closing(crown, structure=np.ones((2 * close_r + 1,) * 2))
    # Only small holes are gaps in a crown. A meadow or a lawn ringed by woods (하늘공원's top, 2026-12-17) is not.
    holes, n_holes = ndimage.label(ndimage.binary_fill_holes(crown) & ~crown)
    if n_holes:
        hole_area = ndimage.sum(np.ones_like(crown), holes, range(1, n_holes + 1)) * mpp * mpp
        crown |= np.isin(holes, np.nonzero(hole_area <= 40.0)[0] + 1)
    labels, count = ndimage.label(crown)
    sizes = ndimage.sum(crown, labels, range(1, count + 1)) * mpp * mpp
    keep = np.isin(labels, np.nonzero(sizes >= 6.0)[0] + 1)
    smooth_dropped = 0.0
    if args.parks:
        # Green as smooth as mown grass is a lawn, not a wood: measured 2026-12-17 (z18), the drone field at 광나루
        # had a spread of brightness over 5 m of 3.3, woods 4.7 to 7.5. The spread is averaged over about 12 m so a
        # wood's own quiet spots stay, and a lawn joined to a wood is cut from it.
        k = max(3, int(round(5.0 / mpp)) | 1)
        m5 = ndimage.uniform_filter(lum, k)
        spread = np.sqrt(np.maximum(ndimage.uniform_filter(lum * lum, k) - m5 * m5, 0))
        # Tall grass (the silver grass of 하늘공원's top) is grainy but has no crowns: blurred to 1.5 m, its spread
        # over 8 m is 1.6 to 1.7 against 2.2 to 3.8 for woods.
        blurred = ndimage.gaussian_filter(lum, 1.5 / mpp)
        k8 = max(3, int(round(8.0 / mpp)) | 1)
        b8 = ndimage.uniform_filter(blurred, k8)
        crowns_scale = np.sqrt(np.maximum(ndimage.uniform_filter(blurred * blurred, k8) - b8 * b8, 0))
        k12 = max(3, int(round(12.0 / mpp)) | 1)
        grassy = (ndimage.uniform_filter(spread, k12) < SMOOTH_LAWN) | (ndimage.uniform_filter(crowns_scale, k12) < CROWNLESS)
        smooth_dropped = float((keep & grassy).sum() * mpp * mpp)
        keep &= ~grassy
        labels, count = ndimage.label(keep)
        sizes = ndimage.sum(keep, labels, range(1, count + 1)) * mpp * mpp
        keep = np.isin(labels, np.nonzero(sizes >= 6.0)[0] + 1)
    crown = keep
    # Polygons in local metres.
    transform = Affine(mpp_merc, 0, west, 0, -mpp_merc, north)
    polys = []
    for geom, value in features.shapes(crown.astype(np.uint8), mask=crown, transform=transform):
        if value != 1:
            continue
        poly = shape(geom)
        local = Polygon([place.local(x, y) for x, y in poly.exterior.coords],
                        [[place.local(x, y) for x, y in ring.coords] for ring in poly.interiors])
        local = local.buffer(0).simplify(.25)
        if local.area >= 6.0:
            polys.append(local)
    canopy = unary_union(polys)
    # Trees: the peaks of the distance from a crown's edge, at least three metres apart.
    distance = ndimage.distance_transform_edt(crown) * mpp
    peaks = peak_local_max(distance, min_distance=max(2, int(round(3.0 / mpp))), threshold_abs=1.2, labels=labels * crown)
    paved = unary_union([g for g, _ in layers.get("sidewalks", [])] + [g for g, p in layers.get("surfaces", []) if p.get("cls") in ("plaza", "pedestrian")])
    trees = []
    # A grove or a wood: one crown too wide for one tree (more than 6 m from its edge somewhere, or bigger than
    # 600 m2). Its trees stand on a jittered grid instead of at the peaks of the distance from its edge.
    if args.parks and count:
        widest = ndimage.maximum(distance, labels, range(1, count + 1)) * 1.0
        grove_ids = np.nonzero((widest > 6.0) | (sizes >= 600.0))[0] + 1
        grove = np.isin(labels, grove_ids) & crown
    else:
        grove = np.zeros_like(crown)
    for row, col in peaks:
        if grove[row, col]:
            continue
        x, y = west + (col + .5) * mpp_merc, north - (row + .5) * mpp_merc
        e, n = place.local(x, y)
        radius = float(distance[row, col])
        p = Point(e, n)
        trees.append((p, {"cls": "tree", "id": f"photo:tree/{int(e * 10)}_{int(n * 10)}", "crown_m": round(min(12.0, max(3.0, 2 * radius)), 1),
                          "pit": bool(paved.contains(p)), "source": "photo", "method": "exg+texture", "confidence": .6}))
    if grove.any():
        rng = np.random.default_rng(17)
        step = args.spacing / mpp
        ys = np.arange(step / 2, height, step); xs = np.arange(step / 2, width, step)
        gy, gx = np.meshgrid(ys, xs, indexing="ij")
        gy = gy + rng.uniform(-.35, .35, gy.shape) * step; gx = gx + rng.uniform(-.35, .35, gx.shape) * step
        gy = np.clip(np.round(gy).astype(int), 0, height - 1); gx = np.clip(np.round(gx).astype(int), 0, width - 1)
        inside = grove[gy, gx] & (distance[gy, gx] >= 1.0)
        for row, col in zip(gy[inside], gx[inside]):
            x, y = west + (col + .5) * mpp_merc, north - (row + .5) * mpp_merc
            e, n = place.local(x, y)
            crown_m = round(float(args.spacing * rng.uniform(.85, 1.25)), 1)
            trees.append((Point(e, n), {"cls": "tree", "id": f"photo:grove/{int(e * 10)}_{int(n * 10)}", "crown_m": crown_m, "pit": False,
                                        "forest": True, "source": "photo", "method": "grove grid", "confidence": .4}))
    layers["canopy"] = [(poly, {"cls": "canopy", "source": "photo", "method": "exg+colour", "confidence": .6}) for poly in getattr(canopy, "geoms", [canopy])
                        if isinstance(poly, Polygon) and not poly.is_empty]
    mapped = [(g, p) for g, p in layers.get("trees", []) if p.get("source") == "osm"]
    # A mapped tree the photograph did not show a crown for (under a lawn's colour, or newer than the photograph) gets
    # a round crown of its own size.
    for point, props in mapped:
        if canopy.is_empty or canopy.distance(point) > 1.5:
            r = props.get("crown_m", 6.0) / 2
            layers["canopy"].append((point.buffer(r, quad_segs=8), {"cls": "canopy", "source": "osm", "method": "crown_m circle",
                                                                     "confidence": .5}))
    tree_points = unary_union([g for g, _ in mapped]) if mapped else None
    added = [(p, props) for p, props in trees if tree_points is None or tree_points.distance(p) > 2.5]
    layers["trees"] = mapped + added
    db["canopy"] = {"gains": [round(float(v), 3) for v in gains], "crown_area_m2": round(float(canopy.area)), "photo_trees": len(added),
                    "grove_trees": sum(1 for _, p in added if p.get("forest")), "source": str(args.mosaic.name), "parks": args.parks,
                    "smooth_lawn_m2": round(smooth_dropped), **db_lawn}
    out = args.out or args.db
    out.write_bytes(pickle.dumps(db))
    print(json.dumps(db["canopy"]), "canopy polygons", len(layers["canopy"]), "trees", len(layers["trees"]))
    if args.check:
        view = photo.copy().astype(np.uint8)
        overlay = view.copy()
        overlay[crown] = (40, 220, 60)
        Image.fromarray((view * .55 + overlay * .45).astype(np.uint8)).save(str(args.check) + "_canopy.jpg", quality=88)


if __name__ == "__main__":
    main()
