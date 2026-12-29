"""A place's trees (tree_db.py's trees3d.json) as 3D Tiles for the map: the kit's tree shapes (make_trees.py) placed
by EXT_mesh_gpu_instancing, three levels by distance:

    450 m blocks   distant trees (crossed crown clumps, about 30 triangles)
    225 m blocks   far trees (trunk, main limbs, forty clumps)
    112 m blocks   near trees (branches and leaf sprays)

Each tree takes the variant of its kind nearest its own proportion, is turned by its record and scaled to its height
and crown, and stands on the drawn ground's height (ellipsoid metres) under it. The kit's shapes and textures are
shared by every place (`ground_trees/shared`). The trees of a grove or a wood (`forest`) are many and stand close: they
take the next plainer shape at each level (far shapes near, distant shapes far) and one in three of them stands in
the distant blocks. The low planting of open park land (park_fill.py): shrubs are left out of the distant blocks
(and dense scrub takes the far shape near), grass clumps stand only in the near blocks.

    python -I tree_tiles.py <ground DB folder> <kit folder> <out folder (…/ground_trees/<place>)>
"""
import hashlib
import json
import math
import pickle
import shutil
import sys
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
import tree_glb  # noqa: E402

A, F = 6378137.0, 1 / 298.257223563
E2 = F * (2 - F)
LEVELS = [(450.0, 12.0, "distant"), (225.0, 4.0, "far"), (112.5, 0.0, "near")]


def ecef(lon, lat, h):
    lo, la = np.radians(lon), np.radians(lat)
    n = A / np.sqrt(1 - E2 * np.sin(la) ** 2)
    return np.stack([(n + h) * np.cos(la) * np.cos(lo), (n + h) * np.cos(la) * np.sin(lo), (n * (1 - E2) + h) * np.sin(la)], axis=-1)


def enu_frame(lon, lat):
    lo, la = math.radians(lon), math.radians(lat)
    east = np.array([-math.sin(lo), math.cos(lo), 0.0])
    north = np.array([-math.sin(la) * math.cos(lo), -math.sin(la) * math.sin(lo), math.cos(la)])
    up = np.array([math.cos(la) * math.cos(lo), math.cos(la) * math.sin(lo), math.sin(la)])
    return east, north, up


def main(db_folder, kit_folder, out, *, levels=LEVELS):
    db_folder, kit_folder, out = Path(db_folder), Path(kit_folder), Path(out)
    trees = json.loads((db_folder / "trees3d.json").read_text(encoding="utf-8"))
    kit = pickle.loads((kit_folder / "kit.pkl").read_bytes())
    kinds, shapes = kit["kinds"], kit["trees"]
    lon0, lat0 = trees["origin"]
    records = trees["trees"]
    for t in records:
        t["thin"] = int(hashlib.sha1(str(t["id"]).encode()).hexdigest()[:6], 16) / 0xFFFFFF

    def scale_for(t, name):
        """A tree's size as a scale of the shape it is drawn with (any variant of its kind)."""
        nom = shapes[name]["nominal"]
        sy = t["height_m"] / nom["height_m"]
        if t["kind"] == "grass":
            sxz = t["crown_m"] / nom["crown_m"]
        else:
            sxz = min(max(t["crown_m"] / nom["crown_m"], 0.7 * sy), 1.45 * sy)
        return (sxz, sy, sxz)
    if out.exists():
        shutil.rmtree(out)
    out.mkdir(parents=True)
    shared = out.parent / "shared"
    (shared / "textures").mkdir(parents=True, exist_ok=True)
    # One picture (make_trees.py atlas) and one piece a shape: a tree shape in a tile is one draw.
    f = kit_folder / "textures" / "atlas.png"
    if not (shared / "textures" / f.name).exists() or (shared / "textures" / f.name).read_bytes() != f.read_bytes():
        shutil.copy(f, shared / "textures" / f.name)
    kit_bytes, catalogue = tree_glb.kit_binary_merged(shapes, kinds)
    kit_name = "kit_" + hashlib.sha1(kit_bytes).hexdigest()[:10] + ".bin"
    if not (shared / kit_name).exists():
        (shared / kit_name).write_bytes(kit_bytes)
    kx = 111320 * math.cos(math.radians(lat0)); ky = 110574
    E = np.array([t["east_m"] for t in records]); N = np.array([t["north_m"] for t in records])
    half = max(np.abs(E).max(), np.abs(N).max()) + 20
    total = {"tiles": 0, "bytes": 0}

    def write_tile(level, members, cx, cy, size, extent):
        lod = levels[level][2]
        clon, clat = lon0 + cx / kx, lat0 + cy / ky
        east, north, up = enu_frame(clon, clat)
        origin = ecef(clon, clat, 0.0)
        nodes = []
        by_shape = {}
        key = f"{lod}_{int(round(cx))}_{int(round(cy))}"
        # A draw a shape (2026-12-17: a frame is counted in draws, and the trees were 250 to 330 of the flight room's
        # 350 to 440): in one tile every tree of a kind is the same variant, a different one from tile to tile near
        # by and the first further off, and the grass keeps its two commonest looks.
        looks = {}
        for t in members:
            if t["kind"] == "grass":
                looks[int(t.get("variant", 0)) % len(kinds["grass"]["aspect"])] = looks.get(int(t.get("variant", 0)) % len(kinds["grass"]["aspect"]), 0) + 1
        kept = sorted(looks, key=lambda k: -looks[k])[:2]
        for t in members:
            kind = t["kind"]
            # Near is the finest level; a forest tree there takes the far shape, far takes distant. Grass has no
            # distant shape and keeps its far one.
            tree_lod = {"near": "far", "far": "distant", "distant": "distant"}[lod] if t.get("forest") else lod
            if kind == "grass":
                tree_lod = lod if lod != "distant" else "far"
                look = int(t.get("variant", 0)) % len(kinds["grass"]["aspect"])
                shape = f"grass_{look if look in kept else kept[0]}"
            else:
                # Further off than near, and anywhere in a grove or a wood, nobody tells a zelkova, a round broadleaf
                # and a small flowering tree apart: they share the round broadleaf's shape, each at its own size.
                # The ginkgo's column and the pine keep theirs.
                if kind in ("zelkova", "small") and (t.get("forest") or tree_lod != "near"):
                    kind = "broadleaf"
                count = len(kinds[kind]["aspect"])
                pick = int(hashlib.sha1(f"{key}:{kind}".encode()).hexdigest()[:4], 16) % count if tree_lod == "near" else 0
                shape = f"{kind}_{pick}"
            by_shape.setdefault((shape, tree_lod), []).append(t)
        for (shape, tree_lod), group in sorted(by_shape.items()):
            p = ecef(np.array([t["lon"] for t in group]), np.array([t["lat"] for t in group]), np.array([t["ground_h"] - 0.15 for t in group]))
            d = p - origin
            T = np.stack([d @ east, d @ up, -(d @ north)], axis=1)
            yaw = np.radians([t["yaw_deg"] for t in group])
            R = np.stack([np.zeros_like(yaw), np.sin(yaw / 2), np.zeros_like(yaw), np.cos(yaw / 2)], axis=1)
            S = np.array([scale_for(t, shape) for t in group])
            nodes.append({"name": shape, "lod": tree_lod, "material": "tree", "instances": (T, R, S)})
        name = key + ".glb"
        if nodes:
            total["bytes"] += tree_glb.tile_glb_merged(nodes, catalogue, "../shared/" + kit_name, len(kit_bytes), "../shared/textures/", out / name)
            total["tiles"] += 1
            total["draws"] = total.get("draws", 0) + len(nodes)
        m = 6378137.0
        # The volume holds every tree of the block, shown here or only in its children.
        hs = [t["ground_h"] for t in extent]
        top = max(t["ground_h"] + t["height_m"] + 1 for t in extent)
        reach = max(t["crown_m"] for t in extent) / 2 + 1
        west = min(t["lon"] for t in extent) - reach / kx; eastl = max(t["lon"] for t in extent) + reach / kx
        south = min(t["lat"] for t in extent) - reach / ky; northl = max(t["lat"] for t in extent) + reach / ky
        frame = np.eye(4)
        frame[:3, 0], frame[:3, 1], frame[:3, 2], frame[:3, 3] = east, north, up, origin
        tile = {"boundingVolume": {"region": [math.radians(west), math.radians(south), math.radians(eastl), math.radians(northl), min(hs) - 1, top]},
                "geometricError": levels[level][1], "refine": "REPLACE", "frame": frame}
        if nodes:
            tile["content"] = {"uri": name}
        return tile

    def shown_at(t, level):
        # One forest tree in three in the distant blocks; no shrub there; grass only near.
        if t["kind"] == "grass":
            return level == 2
        if t["kind"] == "shrub" and level == 0:
            return False
        return level > 0 or not t.get("forest") or t["thin"] < 1 / 3

    def block(level, members, cx, cy, size, parent=None):
        if not members:
            return None
        tile = write_tile(level, [t for t in members if shown_at(t, level)], cx, cy, size, members)
        # A tile's transform is relative to its parent's (3D Tiles): the parent's frame is taken out of the child's.
        frame = tile.pop("frame")
        tile["transform"] = (frame if parent is None else np.linalg.inv(parent) @ frame).T.ravel().tolist()
        if level + 1 < len(levels):
            child_size = levels[level + 1][0]
            kids = []
            for dx in (-0.5, 0.5):
                for dy in (-0.5, 0.5):
                    ccx, ccy = cx + dx * child_size, cy + dy * child_size
                    sub = [t for t in members if ccx - child_size / 2 <= t["east_m"] < ccx + child_size / 2 and ccy - child_size / 2 <= t["north_m"] < ccy + child_size / 2]
                    k = block(level + 1, sub, ccx, ccy, child_size, frame)
                    if k:
                        kids.append(k)
            tile["children"] = kids
        return tile

    size0 = levels[0][0]
    n0 = int(math.ceil(2 * half / size0))
    start = -n0 * size0 / 2
    roots = []
    for i in range(n0):
        for j in range(n0):
            cx, cy = start + (i + .5) * size0, start + (j + .5) * size0
            members = [t for t in records if cx - size0 / 2 <= t["east_m"] < cx + size0 / 2 and cy - size0 / 2 <= t["north_m"] < cy + size0 / 2]
            b = block(0, members, cx, cy, size0)
            if b:
                roots.append(b)
    # The hills round the place (hill_canopy.py): canopy mounds in blocks of their own. 2 km blocks show one mound in
    # nine, three times as wide (far away a wood is a texture of lumps); 1 km blocks one in three, 1.7 times as wide;
    # 500 m blocks all of them. Nothing finer: nobody comes close.
    hills_path = db_folder / "hills3d.json"
    hills = json.loads(hills_path.read_text(encoding="utf-8"))["mounds"] if hills_path.exists() else []
    HILL_LEVELS = [(2000.0, 24.0, 1 / 9, 3.0, 1.15, 3.5), (1000.0, 8.0, 1 / 3, 1.73, 1.05, 3.0), (500.0, 0.0, 1.0, 1.0, 1.0, 2.5)]
    for t in hills:
        t["thin"] = int(hashlib.sha1(str(t["id"]).encode()).hexdigest()[:6], 16) / 0xFFFFFF
    total["mounds"] = len(hills)

    def hill_block(level, members, cx, cy, parent=None):
        if not members:
            return None
        size, ge_, keep, widen, lift, sink = HILL_LEVELS[level]
        shown = [t for t in members if t["thin"] < keep]
        clon, clat = lon0 + cx / kx, lat0 + cy / ky
        east, north, up = enu_frame(clon, clat)
        origin = ecef(clon, clat, 0.0)
        name = f"hill{level}_{int(round(cx))}_{int(round(cy))}.glb"
        nodes = []
        # One draw a block: every mound of a block is the same lump, a different one from block to block.
        by_shape = {f"mound_{int(hashlib.sha1(name.encode()).hexdigest()[:4], 16) % len(kinds['mound']['aspect'])}": shown} if shown else {}
        for shape, group in sorted(by_shape.items()):
            nom = shapes[shape]["nominal"]
            p = ecef(np.array([t["lon"] for t in group]), np.array([t["lat"] for t in group]), np.array([t["ground_h"] - sink for t in group]))
            d = p - origin
            T = np.stack([d @ east, d @ up, -(d @ north)], axis=1)
            yaw = np.radians([t["yaw_deg"] for t in group])
            R = np.stack([np.zeros_like(yaw), np.sin(yaw / 2), np.zeros_like(yaw), np.cos(yaw / 2)], axis=1)
            S = np.array([(t["crown_m"] / nom["crown_m"] * widen, (t["height_m"] + sink) / nom["height_m"] * lift, t["crown_m"] / nom["crown_m"] * widen) for t in group])
            nodes.append({"name": shape, "lod": "far", "material": "mound", "instances": (T, R, S)})
        tile = {}
        if nodes:
            total["bytes"] += tree_glb.tile_glb_merged(nodes, catalogue, "../shared/" + kit_name, len(kit_bytes), "../shared/textures/", out / name)
            total["tiles"] += 1
            total["draws"] = total.get("draws", 0) + len(nodes)
            tile["content"] = {"uri": name}
        reach = max(t["crown_m"] for t in members) * widen / 2 + 2
        west = min(t["lon"] for t in members) - reach / kx; eastl = max(t["lon"] for t in members) + reach / kx
        south = min(t["lat"] for t in members) - reach / ky; northl = max(t["lat"] for t in members) + reach / ky
        tile.update({"boundingVolume": {"region": [math.radians(west), math.radians(south), math.radians(eastl), math.radians(northl),
                                                   min(t["ground_h"] for t in members) - 5, max(t["ground_h"] + t["height_m"] for t in members) * 1.0 + 6]},
                     "geometricError": ge_, "refine": "REPLACE"})
        frame = np.eye(4)
        frame[:3, 0], frame[:3, 1], frame[:3, 2], frame[:3, 3] = east, north, up, origin
        tile["transform"] = (frame if parent is None else np.linalg.inv(parent) @ frame).T.ravel().tolist()
        if level + 1 < len(HILL_LEVELS):
            child = HILL_LEVELS[level + 1][0]
            kids = []
            for dx in (-0.5, 0.5):
                for dy in (-0.5, 0.5):
                    ccx, ccy = cx + dx * child, cy + dy * child
                    sub = [t for t in members if ccx - child / 2 <= t["east_m"] < ccx + child / 2 and ccy - child / 2 <= t["north_m"] < ccy + child / 2]
                    k = hill_block(level + 1, sub, ccx, ccy, frame)
                    if k:
                        kids.append(k)
            tile["children"] = kids
        return tile

    if hills:
        hsize = HILL_LEVELS[0][0]
        hr = max(max(abs(t["east_m"]), abs(t["north_m"])) for t in hills) + 20
        hn = int(math.ceil(2 * hr / hsize))
        hstart = -hn * hsize / 2
        for i in range(hn):
            for j in range(hn):
                cx, cy = hstart + (i + .5) * hsize, hstart + (j + .5) * hsize
                members = [t for t in hills if cx - hsize / 2 <= t["east_m"] < cx + hsize / 2 and cy - hsize / 2 <= t["north_m"] < cy + hsize / 2]
                b = hill_block(0, members, cx, cy)
                if b:
                    roots.append(b)
    regions = np.array([r["boundingVolume"]["region"] for r in roots])
    root_region = [regions[:, 0].min(), regions[:, 1].min(), regions[:, 2].max(), regions[:, 3].max(), regions[:, 4].min(), regions[:, 5].max()]
    tileset = {"asset": {"version": "1.1", "generator": "AeroDT ground_tiles/tree_tiles"}, "geometricError": 120,
               "root": {"boundingVolume": {"region": root_region}, "geometricError": 60, "refine": "ADD", "children": roots}}
    (out / "tileset.json").write_text(json.dumps(tileset), encoding="utf-8")
    # The version follows every byte the map reads: the tileset, each tile (where it finds the kit) and the kit.
    digest = hashlib.sha1((out / "tileset.json").read_bytes() + kit_bytes)
    for tile in sorted(out.glob("*.glb")):
        digest.update(tile.read_bytes())
    version = digest.hexdigest()[:12]
    meta = {"schema_version": 1, "version": version, "trees": len(records), "forest_trees": sum(1 for t in records if t.get("forest")),
            "hill_mounds": total.get("mounds", 0), "draws": total.get("draws", 0),
            "tiles": total["tiles"], "bytes": total["bytes"], "kit": "shared/" + kit_name, "kit_bytes": len(kit_bytes),
            "kinds": {k: sum(1 for t in records if t["kind"] == k) for k in kinds},
            "credit": trees.get("credit", "AeroDT 나무 (OSM, 항공사진, 브이월드 3D), 껍질 Poly Haven CC0")}
    (out / "trees.json").write_text(json.dumps(meta, ensure_ascii=False, indent=1), encoding="utf-8")
    index_path = out.parent / "index.json"
    index = json.loads(index_path.read_text(encoding="utf-8")) if index_path.exists() else {"schema_version": 1, "places": {}}
    index["places"][out.name] = {"version": version, "center": [lon0, lat0]}
    index_path.write_text(json.dumps(index, ensure_ascii=False, indent=1), encoding="utf-8")
    print(json.dumps(meta, ensure_ascii=False))


if __name__ == "__main__":
    main(*sys.argv[1:4])
