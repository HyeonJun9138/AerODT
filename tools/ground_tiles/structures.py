"""Structures a place has that the provider's 3D buildings are too old to show (2026-12-17, 광화문광장 first), modelled
here from a small spec (places/<place>_structures.json) and written as one 3D Tiles tile the map stands up beside
the trees (ground_trees.js loadGroundStructures).

Spec items (positions in metres east and north of the place's origin, or [lon, lat] with "lonlat": true):
    {"kind": "building", "name", "footprint": [[e, n], ...], "height_m", "floor_m", "facade": "glass|stone|concrete|granite",
     "roof": "flat", "tint": [r, g, b], "base_m": optional height above the drawn ground}
    {"kind": "pillars", "name", "from": [e, n], "to": [e, n], "count", "height_m", "size_m": [w, d], "facade", "tint"}
    {"kind": "box", ...same as building...}            a pavilion, a canopy or a lift house
    {"kind": "slab", "name", "footprint", "thickness_m", "base_m", "facade"}   a roof on posts, a deck
Each stands on the drawn bare-earth ground (the lowest ground under its footprint, 0.2 m into it).

    python -I structures.py <place spec json> <ground DB folder> <out folder (…/ground_structures/<place>)>
"""
import hashlib
import json
import math
import shutil
import sys
from pathlib import Path

import numpy as np
import shapely
from PIL import Image, ImageDraw, ImageFilter
from shapely.geometry import Polygon

sys.path.insert(0, str(Path(__file__).resolve().parent))
import building_fit  # noqa: E402
import tree_glb  # noqa: E402
from data.terrain.local_dem import LocalDem  # noqa: E402

FACADES = {   # picture, metres one picture covers across and up
    "glass": ("facade_glass.png", 6.0, 8.0),
    "stone": ("facade_stone.png", 6.0, 8.0),
    "concrete": ("facade_concrete.png", 6.0, 8.0),
    "granite": ("granite.png", 2.0, 2.0),
    "roof": ("roof.png", 8.0, 8.0),
}


def facade_pictures(folder):
    rng = np.random.default_rng(3)
    folder.mkdir(parents=True, exist_ok=True)
    S = 512

    def noise(img, amount):
        a = np.asarray(img).astype(np.float32)
        a += rng.normal(0, amount, a.shape[:2])[..., None]
        return Image.fromarray(a.clip(0, 255).astype(np.uint8))

    # glass curtain wall: 4 bays x 2 floors, blue grey panes, light mullions, spandrels at each floor
    g = Image.new("RGB", (S, S), (70, 92, 110)); d = ImageDraw.Draw(g)
    for f in range(2):
        y0 = f * S // 2
        d.rectangle((0, y0, S, y0 + 30), fill=(120, 128, 134))
        for b in range(4):
            x0 = b * S // 4
            tone = int(rng.uniform(-14, 14))
            d.rectangle((x0 + 4, y0 + 34, x0 + S // 4 - 4, y0 + S // 2 - 2), fill=(78 + tone, 102 + tone, 122 + tone))
            d.rectangle((x0 + 6, y0 + 36, x0 + S // 4 - 6, y0 + 120), fill=(120 + tone, 146 + tone, 166 + tone))
            d.line((x0, y0, x0, y0 + S // 2), fill=(170, 176, 180), width=6)
    noise(g.filter(ImageFilter.GaussianBlur(0.6)), 3).save(folder / "facade_glass.png")
    # stone with punched windows
    s = Image.new("RGB", (S, S), (196, 188, 172)); d = ImageDraw.Draw(s)
    for f in range(2):
        for b in range(4):
            x0, y0 = b * S // 4 + 22, f * S // 2 + 70
            d.rectangle((x0, y0, x0 + S // 4 - 44, y0 + 150), fill=(58, 70, 80))
            d.rectangle((x0 + 4, y0 + 4, x0 + S // 4 - 48, y0 + 60), fill=(96, 112, 124))
            d.line((x0 + (S // 4 - 44) // 2, y0, x0 + (S // 4 - 44) // 2, y0 + 150), fill=(150, 146, 138), width=5)
        d.line((0, f * S // 2 + 2, S, f * S // 2 + 2), fill=(170, 162, 148), width=4)
    noise(s, 6).save(folder / "facade_stone.png")
    # concrete with ribbon windows
    c = Image.new("RGB", (S, S), (176, 176, 170)); d = ImageDraw.Draw(c)
    for f in range(2):
        y0 = f * S // 2 + 80
        d.rectangle((0, y0, S, y0 + 120), fill=(64, 78, 88))
        for b in range(8):
            d.line((b * S // 8, y0, b * S // 8, y0 + 120), fill=(140, 140, 136), width=4)
    noise(c, 7).save(folder / "facade_concrete.png")
    # granite: speckled light grey
    a = rng.normal(176, 10, (S, S, 1)) + rng.normal(0, 4, (S, S, 3))
    for _ in range(4000):
        x, y = rng.integers(0, S, 2)
        a[max(0, y - 1):y + 2, max(0, x - 1):x + 2] *= rng.uniform(0.55, 1.2)
    Image.fromarray(a.clip(0, 255).astype(np.uint8)).filter(ImageFilter.GaussianBlur(0.5)).save(folder / "granite.png")
    r = Image.new("RGB", (S, S), (128, 128, 124))
    noise(r, 9).filter(ImageFilter.GaussianBlur(0.8)).save(folder / "roof.png")


class Builder:
    def __init__(self):
        self.parts = {}

    def add(self, material, pos, nor, uv, idx, colour=(1, 1, 1, 1)):
        m = self.parts.setdefault(material, {"position": [], "normal": [], "uv": [], "color": [], "index": [], "n": 0})
        n0 = m["n"]
        m["position"] += [list(map(float, p)) for p in pos]; m["normal"] += [list(map(float, v)) for v in nor]
        m["uv"] += [list(map(float, t)) for t in uv]; m["color"] += [list(colour)] * len(pos)
        m["index"] += [i + n0 for i in idx]; m["n"] += len(pos)

    def paving(self, poly, z0, z1, it):
        """Rectangular stone courses with two border bands, all sharing edges on one cap."""
        x0, y0, x1, y1 = poly.bounds
        if not poly.equals(poly.envelope):
            raise ValueError("Paving requires an axis-aligned rectangle")
        spec = it["paving"]
        stone = it["facade"]
        tint = np.array(it["tint"])
        self.prism(poly, z0, z1, stone, tint, cap=False)
        _, width, height = FACADES[stone]

        def edges(a, b, pitch):
            band = spec["border_m"]
            lo, hi = a + band, b - band
            return [a, a + band * .7, *np.linspace(lo, hi, max(1, round((hi - lo) / pitch)) + 1), b - band * .7, b]

        xs = edges(x0, x1, spec["course_m"] * 1.5)
        ys = edges(y0, y1, spec["course_m"])
        for j, (south, north) in enumerate(zip(ys, ys[1:])):
            for i, (west, east) in enumerate(zip(xs, xs[1:])):
                ring = min(i, j, len(xs) - i - 2, len(ys) - j - 2)
                tone = (.70, 1.04)[ring] if ring < 2 else .94 + ((i * 3 + j * 7 + i * j) % 9) * .012
                corners = [(west, south), (east, south), (east, north), (west, north)]
                self.add(stone, [(x, z1, -y) for x, y in corners], [(0, 1, 0)] * 4,
                         [(x / width, y / height) for x, y in corners], [0, 1, 2, 0, 2, 3], (*tint * tone, 1))

    def prism(self, poly, z0, z1, facade, tint=(1, 1, 1), cap="roof", bottom=False):
        """Walls of a polygon from z0 to z1 (glTF y up: x east, y up, z south) and its top."""
        _, across, up = FACADES[facade]
        colour = (*tint, 1)
        ring = list(poly.exterior.coords)
        if not Polygon(ring).exterior.is_ccw:
            ring = ring[::-1]
        run = 0.0
        for (x0, y0), (x1, y1) in zip(ring[:-1], ring[1:]):
            L = math.hypot(x1 - x0, y1 - y0)
            if L < 1e-3:
                continue
            nx, ny = (y1 - y0) / L, -(x1 - x0) / L        # outward for a counter-clockwise ring
            P = [(x0, z0, -y0), (x1, z0, -y1), (x1, z1, -y1), (x0, z1, -y0)]
            uv = [(run / across, z0 / up), ((run + L) / across, z0 / up), ((run + L) / across, z1 / up), (run / across, z1 / up)]
            self.add(facade, P, [(nx, 0, -ny)] * 4, uv, [0, 1, 2, 0, 2, 3], colour)
            run += L
        if cap is False:
            return
        tris = shapely.constrained_delaunay_triangles(poly)
        top_mat = cap or facade
        _, ta, tu = FACADES[top_mat]
        for tri in tris.geoms:
            pts = list(tri.exterior.coords)[:3]
            if Polygon(pts).exterior.is_ccw is False:
                pts = pts[::-1]
            self.add(top_mat, [(x, z1, -y) for x, y in pts], [(0, 1, 0)] * 3, [(x / ta, y / tu) for x, y in pts], [0, 1, 2], colour)
            if bottom:
                self.add(top_mat, [(x, z0, -y) for x, y in pts[::-1]], [(0, -1, 0)] * 3, [(x / ta, y / tu) for x, y in pts[::-1]], [0, 1, 2], colour)

    def rib(self, at, facing, thickness, profile, ground, facade, tint):
        """A side profile [(x along `facing`, z up)] extruded `thickness` across, centred on `at`."""
        f = facing / np.linalg.norm(facing)
        side = np.array([-f[1], f[0]])
        colour = (*tint, 1)
        _, across, up = FACADES[facade]
        prof = Polygon(profile).buffer(0)
        ring = list(prof.exterior.coords)
        if not prof.exterior.is_ccw:
            ring = ring[::-1]

        def world(x, z, s):
            e, n = at + f * x + side * s
            return (e, ground + z, -n)
        half = thickness / 2
        # the two faces
        for tri in shapely.constrained_delaunay_triangles(prof).geoms:
            pts = list(tri.exterior.coords)[:3]
            if not Polygon(pts).exterior.is_ccw:
                pts = pts[::-1]
            # counter-clockwise in (along, up) faces -side; the +side face takes the reversed order
            for s, order, sign in ((half, pts[::-1], 1), (-half, pts, -1)):
                normal = (side[0] * sign, 0, -side[1] * sign)
                self.add(facade, [world(x, z, s) for x, z in order], [normal] * 3, [(x / across, z / up) for x, z in order], [0, 1, 2], colour)
        # round the edge
        run = 0.0
        for (x0, z0), (x1, z1) in zip(ring[:-1], ring[1:]):
            L = math.hypot(x1 - x0, z1 - z0)
            if L < 1e-4:
                continue
            nx, nz = (z1 - z0) / L, -(x1 - x0) / L
            normal = (f[0] * nx, nz, -f[1] * nx)
            P = [world(x0, z0, -half), world(x1, z1, -half), world(x1, z1, half), world(x0, z0, half)]
            uv = [(run / across, -half / up), ((run + L) / across, -half / up), ((run + L) / across, half / up), (run / across, half / up)]
            self.add(facade, P, [normal] * 4, uv, [0, 2, 1, 0, 3, 2], colour)
            run += L

    def arrays(self):
        out = {}
        for name, m in self.parts.items():
            out[name] = {"position": np.array(m["position"], np.float32), "normal": np.array(m["normal"], np.float32),
                         "uv": np.array(m["uv"], np.float32), "color": np.array(m["color"], np.float32),
                         "index": np.array(m["index"], np.uint32)}
        return out


def main(spec_path, db_folder, out):
    spec = json.loads(Path(spec_path).read_text(encoding="utf-8"))
    out = Path(out)
    lon0, lat0 = spec["origin"]
    kx = 111320 * math.cos(math.radians(lat0)); ky = 110574
    dem = LocalDem(building_fit.ROOT / "data/workspace/terrain/fabdem_v1_2/package")

    def local(p, lonlat):
        return ((p[0] - lon0) * kx, (p[1] - lat0) * ky) if lonlat else (p[0], p[1])

    items = []
    for item in spec["items"]:
        ll = item.get("lonlat", False)
        if item["kind"] == "ribs":
            a, b = np.array(local(item["from"], ll)), np.array(local(item["to"], ll))
            for i in range(item["count"]):
                c = a + (b - a) * (i / max(item["count"] - 1, 1))
                items.append({**item, "kind": "rib", "at": [float(c[0]), float(c[1])], "name": f"{item['name']} {i + 1}"})
            continue
        if item["kind"] == "pillars":
            a, b = np.array(local(item["from"], ll)), np.array(local(item["to"], ll))
            w, dpt = item["size_m"]
            axis = (b - a) / max(np.linalg.norm(b - a), 1e-6); side = np.array([-axis[1], axis[0]])
            for i in range(item["count"]):
                c = a + (b - a) * (i / max(item["count"] - 1, 1))
                corners = [c - axis * dpt / 2 - side * w / 2, c + axis * dpt / 2 - side * w / 2, c + axis * dpt / 2 + side * w / 2, c - axis * dpt / 2 + side * w / 2]
                items.append({**item, "kind": "box", "footprint": [list(map(float, p)) for p in corners], "lonlat": False,
                              "cap": item.get("cap", item["facade"]), "name": f"{item['name']} {i + 1}"})
        else:
            items.append({**item, "footprint": [list(local(p, ll)) for p in item["footprint"]], "lonlat": False})
    # Everything stands on the lowest drawn ground under it; heights in the tile are ellipsoid metres from the origin's
    # ellipsoid point (the tile's frame), so the ground values go straight in.
    builder = Builder()
    slab_tops = {}
    for it in items:
        if it["kind"] == "rib":
            if "on_slab" in it:
                g = slab_tops[it["on_slab"]] - .03
            else:
                g = float(building_fit.rendered_ground(dem, np.array([lon0 + it["at"][0] / kx]), np.array([lat0 + it["at"][1] / ky]))[0]) - 0.2
            it["ground_h"] = round(g, 2)
            builder.rib(np.array(it["at"]), np.array(it["facing"], float), it["thickness_m"], it["profile"], g, it.get("facade", "granite"),
                        tuple(it.get("tint", (1, 1, 1))))
            it["footprint"] = [[it["at"][0] + dx * it["facing"][0] - dy * it["facing"][1], it["at"][1] + dx * it["facing"][1] + dy * it["facing"][0]]
                               for dx, dy in ((0, -1), (8, -1), (8, 1), (0, 1))]
            continue
        poly = Polygon(it["footprint"]).buffer(0)
        xs, ys = poly.exterior.coords.xy
        lons = lon0 + np.array(xs) / kx; lats = lat0 + np.array(ys) / ky
        g = float(np.min(building_fit.rendered_ground(dem, lons, lats))) - 0.2
        it["ground_h"] = round(g, 2)
        z0 = g + it.get("base_m", 0.0)
        if it.get("paving"):
            # Terrain peaks inside the footprint can be higher than all four corners.
            x0, y0, x1, y1 = poly.bounds
            grid_x, grid_y = np.meshgrid(np.linspace(x0, x1, math.ceil(x1 - x0) + 1),
                                         np.linspace(y0, y1, math.ceil(y1 - y0) + 1))
            heights = building_fit.rendered_ground(dem, lon0 + grid_x.ravel() / kx, lat0 + grid_y.ravel() / ky)
            z1 = float(heights.max()) + it["paving"]["clearance_m"]
            z0 = min(float(heights.min()) - .2, z1 - it["thickness_m"])
            slab_tops[it["name"]] = z1
            it.update(ground_h=round(z0, 2), thickness_m=z1 - z0, top_m=round(z1, 3))
            builder.paving(poly, z0, z1, it)
        elif it["kind"] == "slab":
            builder.prism(poly, z0, z0 + it.get("thickness_m", 0.3), it.get("facade", "concrete"), tuple(it.get("tint", (1, 1, 1))), cap=it.get("cap", "concrete"), bottom=True)
        else:
            builder.prism(poly, z0, z0 + it["height_m"], it.get("facade", "concrete"), tuple(it.get("tint", (1, 1, 1))), cap=it.get("cap", "roof"))
    if out.exists():
        shutil.rmtree(out)
    facade_pictures(out / "textures")
    for name, (picture, _, _) in FACADES.items():
        # Pale stone in shade keeps some of its light (the map's sky light alone left it navy, 2026-12-17).
        tree_glb.MATERIALS[name] = {"image": picture, "mask": False, "roughness": 0.35 if name == "glass" else 0.85, "wrap": 10497,
                                    **({"emissive": [0.22, 0.22, 0.22]} if name == "granite" else {})}
    arrays = builder.arrays()
    nodes = [{"name": "structures", "parts": [(arrays[m], m, (1, 1, 1)) for m in arrays]}]
    tree_glb.glb(nodes, "textures/", out / "structures.glb")
    # The tile's frame: east, north, up at the origin's ellipsoid point (glTF y up is turned to z up by the map).
    import tree_tiles
    east, north, up = tree_tiles.enu_frame(lon0, lat0)
    origin = tree_tiles.ecef(lon0, lat0, 0.0)
    frame = np.eye(4); frame[:3, 0], frame[:3, 1], frame[:3, 2], frame[:3, 3] = east, north, up, origin
    allx = np.concatenate([np.array(Polygon(i["footprint"]).exterior.coords)[:, 0] for i in items])
    ally = np.concatenate([np.array(Polygon(i["footprint"]).exterior.coords)[:, 1] for i in items])
    top = max(i["ground_h"] + i.get("base_m", 0) + i.get("height_m", i.get("thickness_m", 1)) for i in items) + 1
    region = [math.radians(lon0 + allx.min() / kx - 1e-5), math.radians(lat0 + ally.min() / ky - 1e-5),
              math.radians(lon0 + allx.max() / kx + 1e-5), math.radians(lat0 + ally.max() / ky + 1e-5),
              min(i["ground_h"] for i in items) - 1, top]
    tileset = {"asset": {"version": "1.1", "generator": "AeroDT ground_tiles/structures"}, "geometricError": 200,
               "root": {"boundingVolume": {"region": region}, "geometricError": 0, "refine": "ADD",
                        "transform": frame.T.ravel().tolist(), "content": {"uri": "structures.glb"}}}
    (out / "tileset.json").write_text(json.dumps(tileset), encoding="utf-8")
    version = hashlib.sha1((out / "structures.glb").read_bytes()).hexdigest()[:12]
    meta = {"schema_version": 1, "version": version, "items": [{k: v for k, v in i.items() if k in ("name", "kind", "height_m", "ground_h", "top_m", "source")} for i in items],
            "credit": spec.get("credit", "AeroDT")}
    (out / "structures.json").write_text(json.dumps(meta, ensure_ascii=False, indent=1), encoding="utf-8")
    index_path = out.parent / "index.json"
    index = json.loads(index_path.read_text(encoding="utf-8")) if index_path.exists() else {"schema_version": 1, "places": {}}
    index["places"][out.name] = {"version": version, "center": [lon0, lat0]}
    index_path.write_text(json.dumps(index, ensure_ascii=False, indent=1), encoding="utf-8")
    print(json.dumps({"version": version, "items": len(items)}, ensure_ascii=False))


if __name__ == "__main__":
    main(*sys.argv[1:4])
