"""The trees of a place as AeroDT stands them up in 3D: one record a tree with where it stands, its kind, crown and
height, and the height of the drawn ground under it. Sources, by trust:

    vworld3d  the provider's own tree models in the square (building_fit.py): position, crown and height measured
    osm       trees mapped in OpenStreetMap
    photo     crowns found in the aerial photograph (detect_canopy.py)

A tree the provider models is not taken twice from the map or the photograph. The kind comes from where the tree
stands (the ginkgo rows of Sejong-daero; along any other street one kind the whole road, as Seoul plants them) and
from the colour of its crown in the photograph (pines are the darkest quarter of the place's crowns that are also
bluer than most). A height that was not measured comes from the crown by the kind's own proportion. Nothing stands
within PAD_CLEAR_M of the take-off pad (the place's origin). Trees of a grove or a wood (`forest`, detect_canopy.py
--parks) keep that mark for the tiles.

    python -I tree_db.py <ground DB folder> <photo mosaic png>
"""
import hashlib
import json
import math
import pickle
import sys
from pathlib import Path

import numpy as np
from PIL import Image
from shapely.geometry import Point
from shapely.strtree import STRtree

sys.path.insert(0, str(Path(__file__).resolve().parent))
from webmercator import Place  # noqa: E402
import building_fit  # noqa: E402
from data.terrain.local_dem import LocalDem  # noqa: E402

# Height from crown diameter D (metres): a + b * D, kept within the kind's range.
KINDS = {
    "zelkova": {"a": 3.0, "b": 1.1, "range": (5, 20)},     # 느티나무: vase crown, the square and the streets
    "broadleaf": {"a": 2.5, "b": 1.0, "range": (4, 18)},   # 팽나무, 느릅나무, 참나무, 버즘나무: round crown
    "ginkgo": {"a": 2.0, "b": 1.8, "range": (6, 18)},      # 은행나무: narrow, upright
    "pine": {"a": 2.5, "b": 0.9, "range": (4, 14)},        # 소나무: dark, open, umbrella crown
    "small": {"a": 1.5, "b": 0.8, "range": (3, 7)},        # 산딸나무, 배롱나무, 산수유: small flowering trees
    "shrub": {"a": 0.4, "b": 0.6, "range": (1, 3)},        # 관목 (park_fill.py)
    "grass": {"a": 0.3, "b": 1.0, "range": (0.8, 2)},      # 억새, 갈대, 키 큰 풀 (park_fill.py)
}


def unit(seed, salt):
    return int(hashlib.sha1(f"{seed}:{salt}".encode()).hexdigest()[:8], 16) / 0xFFFFFFFF


def main(folder, mosaic_path):
    folder = Path(folder)
    db = pickle.loads((folder / "ground_local.pkl").read_bytes())
    lon0, lat0 = db["origin"]
    place = Place(lon0, lat0)
    layers = db["layers"]
    provider = json.loads((folder / "vworld_trees.json").read_text(encoding="utf-8")) if (folder / "vworld_trees.json").exists() else []
    records = [dict(t, id=f"vworld3d:{i}", confidence=0.9) for i, t in enumerate(provider)]
    # Places that have changed since the photograph and the provider's models (clear_zones.json): no tree there.
    zones = json.loads((folder / "clear_zones.json").read_text(encoding="utf-8")) if (folder / "clear_zones.json").exists() else []

    def cleared(e, n):
        return any(z["box"][0] <= e <= z["box"][2] and z["box"][1] <= n <= z["box"][3] for z in zones)
    records = [t for t in records if not cleared(t["east_m"], t["north_m"])]
    pad_clear = PAD_CLEAR_M if PAD_CLEAR else 0.0
    taken = STRtree([Point(t["east_m"], t["north_m"]) for t in records]) if records else None
    for geom, props in layers["trees"]:
        if (taken is not None and len(taken.query(geom.buffer(3.0)))) or cleared(geom.x, geom.y) or math.hypot(geom.x, geom.y) < pad_clear:
            continue
        records.append({"east_m": round(geom.x, 2), "north_m": round(geom.y, 2), "crown_m": float(props.get("crown_m", 5.0)),
                        "height_m": None, "source": props.get("source"), "id": props.get("id"), "confidence": props.get("confidence", .5),
                        **({"forest": True} if props.get("forest") else {})})

    # Crown colour in the photograph, balanced on the carriageway grey as the canopy finder does.
    mosaic = np.asarray(Image.open(mosaic_path).convert("RGB")).astype(np.float32)
    meta = json.loads(Path(mosaic_path).with_suffix(".json").read_text())
    bx0, by0, bx1, by1 = meta["mercator_bounds"]
    gains = np.array(db.get("canopy", {}).get("gains", [1, 1, 1]), np.float32)
    rows_px, cols_px = mosaic.shape[:2]
    for t in records:
        mx = place.x + t["east_m"] / place.scale; my = place.y + t["north_m"] / place.scale
        cx = (mx - bx0) / (bx1 - bx0) * cols_px; cy = (by1 - my) / (by1 - by0) * rows_px
        r = max(2, 0.35 * t["crown_m"] * place.scale / ((bx1 - bx0) / cols_px))
        x0, x1, y0, y1 = int(cx - r), int(cx + r + 1), int(cy - r), int(cy + r + 1)
        if x0 < 0 or y0 < 0 or x1 >= cols_px or y1 >= rows_px:
            t["colour"] = None
            continue
        patch = mosaic[y0:y1, x0:x1].reshape(-1, 3) * gains
        t["colour"] = [round(float(v), 1) for v in patch.mean(axis=0)]

    # Pines: the darkest quarter of this place's crowns that are also bluer than most (round Gwanghwamun the figures
    # were brightness 60 and blue over green 0.83, 2026-12-17 survey).
    colours = np.array([t["colour"] for t in records if t.get("colour")])
    if len(colours) >= 50:
        pine_lum = float(np.percentile(colours.mean(axis=1), 25))
        pine_bg = float(np.percentile(colours[:, 2] / np.maximum(colours[:, 1], 1), 62))
    else:
        pine_lum, pine_bg = PINE_LUM, PINE_BG
    roads = db["roads"]
    road_tree = STRtree([r["line"] for r in roads])
    sidewalks = STRtree([g for g, _ in layers["sidewalks"]])
    for t in records:
        p = Point(t["east_m"], t["north_m"])
        near = [roads[i] for i in road_tree.query(p.buffer(14.0))]
        name = min(near, key=lambda r: r["line"].distance(p))["name"] if near else None
        on_walk = len(sidewalks.query(p, predicate="intersects")) > 0
        seed = t["id"]
        c = t.get("colour")
        lum = sum(c) / 3 if c else None
        bg = c[2] / max(c[1], 1) if c else None
        if t["source"] == "vworld3d":
            kind = "zelkova" if unit(seed, "kind") < .55 else "broadleaf"
        elif on_walk and name and any(road in name for road in STREET_KINDS):
            kind = next(k for road, k in STREET_KINDS.items() if road in name)
        elif on_walk and name:
            # One kind a road: Seoul's street trees are mostly ginkgo, then plane (round broadleaf) and zelkova.
            u = unit(name, "street")
            kind = "ginkgo" if u < .4 else "broadleaf" if u < .7 else "zelkova"
        elif c and lum < pine_lum and bg > pine_bg:
            kind = "pine"
        elif t["crown_m"] < 3.6:
            kind = "small"
        else:
            kind = "broadleaf" if unit(seed, "kind") < .65 else "zelkova"
        t["kind"] = kind
        t["street"] = name if on_walk else None
        if not t.get("height_m"):
            k = KINDS[kind]
            h = k["a"] + k["b"] * t["crown_m"] * (0.9 + 0.2 * unit(seed, "h"))
            t["height_m"] = round(float(min(max(h, k["range"][0]), k["range"][1])), 2)
            t["height_source"] = "estimate"
        else:
            t["height_source"] = "vworld3d"
        t["variant"] = int(unit(seed, "variant") * 3)
        t["yaw_deg"] = round(unit(seed, "yaw") * 360, 1)

    dem = LocalDem(building_fit.ROOT / "data/workspace/terrain/fabdem_v1_2/package")
    kx = 111320 * math.cos(math.radians(lat0)); ky = 110574
    lon = np.array([lon0 + t["east_m"] / kx for t in records]); lat = np.array([lat0 + t["north_m"] / ky for t in records])
    ground = building_fit.rendered_ground(dem, lon, lat)
    for t, g, a, b in zip(records, ground, lon, lat):
        # A tree of the provider's square model stands on that model's own ground, as the map draws it.
        t["ground_h"] = round(float(t["base_h"] if t.get("base_h") is not None else g), 2)
        t["lon"] = round(float(a), 7); t["lat"] = round(float(b), 7)
    out = {"schema_version": 1, "origin": [lon0, lat0], "trees": records, "pine_colour": [round(pine_lum, 1), round(pine_bg, 3)],
           "kinds": {k: sum(1 for t in records if t["kind"] == k) for k in KINDS},
           "sources": {s: sum(1 for t in records if t["source"] == s) for s in ("vworld3d", "osm", "photo")}}
    (folder / "trees3d.json").write_text(json.dumps(out, ensure_ascii=False), encoding="utf-8")
    features = [{"type": "Feature", "geometry": {"type": "Point", "coordinates": [t["lon"], t["lat"]]},
                 "properties": {k: v for k, v in t.items() if k not in ("lon", "lat", "colour")}} for t in records]
    (folder / "trees3d.geojson").write_text(json.dumps({"type": "FeatureCollection", "features": features}, ensure_ascii=False), encoding="utf-8")
    print(json.dumps({"trees": len(records), "kinds": out["kinds"], "sources": out["sources"]}, ensure_ascii=False))
    return records


# Pines when a place has too few crowns to measure: the Gwanghwamun figures (summer photograph, 2026-12-17 survey:
# brightness quartiles 59, 66, 74; blue over green quartiles 0.78, 0.81, 0.85).
PINE_LUM, PINE_BG = 60.0, 0.83
# Streets planted with one kind whatever the rule says.
STREET_KINDS = {"세종대로": "ginkgo"}
# Room round the take-off pad: the pilot stands 8 m behind it and the drone climbs straight up.
PAD_CLEAR_M = 20.0
PAD_CLEAR = "--keep-pad" not in sys.argv

if __name__ == "__main__":
    if len(sys.argv) > 3 and sys.argv[3] == "--survey":
        recs = main(sys.argv[1], sys.argv[2])
        c = np.array([t["colour"] for t in recs if t.get("colour")])
        lum = c.mean(axis=1); bg = c[:, 2] / c[:, 1]; gr = c[:, 1] / c[:, 0]
        print("lum p10 25 50 75 90", np.percentile(lum, [10, 25, 50, 75, 90]).round(1))
        print("b/g p10 25 50 75 90", np.percentile(bg, [10, 25, 50, 75, 90]).round(3))
        print("g/r p10 25 50 75 90", np.percentile(gr, [10, 25, 50, 75, 90]).round(3))
    else:
        main(sys.argv[1], sys.argv[2])
