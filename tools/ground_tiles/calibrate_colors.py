"""Real colours of each ground class, read from the photograph where the ground database says that class lies
(polygons shrunk by a metre so no edge is read), for the materials the ground tiles are drawn with. Shadowed pixels
are left out: of each class only the brighter 70 % is used (what a surface looks like in the sun).

    python -I calibrate_colors.py <ground_local.pkl> <mosaic png> <output json>
"""
import json
import pickle
import sys
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw
from shapely.geometry import Polygon

sys.path.insert(0, str(Path(__file__).resolve().parent))
from webmercator import Place  # noqa: E402

GROUPS = {"carriageway": ("carriageway", None), "sidewalk": ("sidewalks", None), "plaza": ("surfaces", ("plaza",)),
          "pedestrian": ("surfaces", ("pedestrian",)), "grass": ("surfaces", ("grass",)), "planting": ("surfaces", ("planting",)),
          "parking": ("surfaces", ("parking",)), "water": ("surfaces", ("water",)), "sand": ("surfaces", ("sand",)),
          "wood": ("surfaces", ("wood",)), "palace_ground": ("surfaces", ("palace_ground",)), "path": ("paths", None)}


def main(db_path, mosaic_path, out_path):
    db = pickle.loads(Path(db_path).read_bytes())
    place = Place(*db["origin"])
    meta = json.loads(Path(mosaic_path).with_suffix(".json").read_text(encoding="utf-8"))
    west, south, east, north = meta["mercator_bounds"]
    image = np.asarray(Image.open(mosaic_path).convert("RGBA"), dtype=np.float32)
    height, width = image.shape[:2]
    view = Polygon([place.local(west, south), place.local(east, south), place.local(east, north), place.local(west, north)])
    blocked = Image.new("L", (width, height), 0)

    def px(coords):
        out = []
        for e, n in coords:
            x, y = place.from_local(e, n)
            out.append(((x - west) / (east - west) * width, (north - y) / (north - south) * height))
        return out
    ink = ImageDraw.Draw(blocked)
    # Leave out what lies near buildings (leaning roofs and their shadows) and every marking.
    for geom, _ in db["layers"].get("buildings", []):
        for poly in getattr(geom.buffer(4), "geoms", [geom.buffer(4)]):
            if poly.intersects(view):
                ink.polygon(px(poly.exterior.coords), fill=255)
    for layer in ("markings", "crosswalks", "wear", "details"):
        for geom, _ in db["layers"].get(layer, []):
            for poly in getattr(geom.buffer(.3), "geoms", [geom.buffer(.3)]):
                if poly.intersects(view):
                    ink.polygon(px(poly.exterior.coords), fill=255)
    blocked = np.asarray(blocked) > 0
    result = {}
    for name, (layer, classes) in GROUPS.items():
        mask_img = Image.new("L", (width, height), 0)
        draw = ImageDraw.Draw(mask_img)
        for geom, props in db["layers"].get(layer, []):
            if classes and props.get("cls") not in classes:
                continue
            shrunk = geom.buffer(-1.0)
            for poly in getattr(shrunk, "geoms", [shrunk]):
                if not isinstance(poly, Polygon) or poly.is_empty or not poly.intersects(view):
                    continue
                draw.polygon(px(poly.exterior.coords), fill=255)
                for ring in poly.interiors:
                    draw.polygon(px(ring.coords), fill=0)
        mask = (np.asarray(mask_img) > 0) & ~blocked & (image[..., 3] > 0)
        pixels = image[..., :3][mask]
        if len(pixels) < 500:
            result[name] = {"pixels": int(len(pixels))}
            continue
        lum = pixels @ np.array([.299, .587, .114])
        sunlit = pixels[lum >= np.percentile(lum, 30)]
        median = np.median(sunlit, axis=0)
        spread = np.median(np.abs(sunlit - median), axis=0)
        result[name] = {"pixels": int(len(pixels)), "sunlit_median": [round(float(v), 1) for v in median],
                        "all_median": [round(float(v), 1) for v in np.median(pixels, axis=0)],
                        "mad": [round(float(v), 1) for v in spread],
                        "p10": [round(float(v), 1) for v in np.percentile(sunlit, 10, axis=0)],
                        "p90": [round(float(v), 1) for v in np.percentile(sunlit, 90, axis=0)]}
    Path(out_path).write_text(json.dumps({"source": str(mosaic_path), "classes": result}, indent=1), encoding="utf-8")
    for name, value in result.items():
        print(f"{name:14s}", value)


if __name__ == "__main__":
    main(*sys.argv[1:4])
