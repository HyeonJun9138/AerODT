"""Physically based surface finish for the KP2A-SKID exterior: paint, metal, rubber, glass, rivets, seams and occlusion.

Everything is generated here (no external images), seeded, so a rebuild is byte-identical:

- automotive paint: base coat with metallic flakes (a tiling flake normal map), a glossy clear coat with a faint
  orange-peel normal map, per-colour metalness and roughness (pearl white, slate, teal cheat line);
- brushed satin aluminium for the skids (streak normal and roughness along each tube, from its own UVs),
  textured rubber for wear strips and saddles, carbon twill relief on the blades, a smoother canopy;
- rivet rows and panel seams on the slate lower fuselage, as the report's renders show them;
- ambient occlusion baked per vertex (COLOR_0) by ray casting against the whole exterior, after subdividing the
  large painted facets so the gradients are smooth.

Textures use KHR_texture_transform to repeat at real-world sizes; the clear coat uses KHR_materials_clearcoat.
"""
from __future__ import annotations

import io
import math

import numpy as np
from PIL import Image

from kp2a_scale import METRES_PER_UNIT
from split_rotor_nodes import add_accessor, read_accessor

VERSION = "kp2a_surface_finish_20261125"
DISPLAY = METRES_PER_UNIT          # display metres per file unit (10.0 m / 7.3519 since 2026-12-14; was 13.2 m)
RNG_SEED = 20261125


# ---- tileable procedural maps --------------------------------------------------------------------------------
def _blur_wrap(field, sigma_x, sigma_y=None):
    """Gaussian blur with wrap-around (tileable), by FFT."""
    sigma_y = sigma_x if sigma_y is None else sigma_y
    h, w = field.shape
    fy, fx = np.fft.fftfreq(h)[:, None], np.fft.fftfreq(w)[None, :]
    kernel = np.exp(-2 * (np.pi ** 2) * ((fx * sigma_x) ** 2 + (fy * sigma_y) ** 2))
    return np.real(np.fft.ifft2(np.fft.fft2(field) * kernel))


def _normal_png(height_or_slopes, strength=1.0):
    if isinstance(height_or_slopes, tuple):
        dx, dy = height_or_slopes
    else:
        h = height_or_slopes
        dx = (np.roll(h, -1, 1) - np.roll(h, 1, 1)) / 2
        dy = (np.roll(h, -1, 0) - np.roll(h, 1, 0)) / 2
    n = np.dstack((-dx * strength, -dy * strength, np.ones_like(dx)))
    n /= np.linalg.norm(n, axis=2, keepdims=True)
    return _png(np.clip((n * .5 + .5) * 255 + .5, 0, 255).astype(np.uint8))


def _png(array):
    buffer = io.BytesIO()
    Image.fromarray(array).save(buffer, format="PNG", optimize=True)
    return buffer.getvalue()


def make_maps():
    rng = np.random.default_rng(RNG_SEED)
    maps = {}
    # metallic flakes: 2-4 px platelets, each tilted at random (std ~12 degrees)
    size = 512
    cells = rng.normal(0, .21, (size // 2, size // 2, 2))
    tilt = np.repeat(np.repeat(cells, 2, 0), 2, 1)
    jitter = rng.random((size, size)) < .35
    tilt[jitter] = rng.normal(0, .21, (jitter.sum(), 2))
    maps["flake_normal"] = _normal_png((tilt[..., 0], tilt[..., 1]))
    # orange peel of the clear coat: soft, low undulation
    peel = _blur_wrap(rng.normal(0, 1, (512, 512)), 9)
    maps["peel_normal"] = _normal_png(peel / np.abs(peel).max(), strength=1.2)
    # brushed aluminium: streaks along u (the tube's length)
    streak = _blur_wrap(rng.normal(0, 1, (256, 1024)), 60, .6)
    streak /= np.abs(streak).max()
    maps["brushed_normal"] = _normal_png(streak * .9, strength=1.0)
    rough = (.30 + .10 * (streak * .5 + .5) + .03 * rng.random(streak.shape)) * 255
    mr = np.dstack((np.zeros_like(rough), rough, np.full_like(rough, 255)))     # G roughness, B metalness
    maps["brushed_mr"] = _png(np.clip(mr, 0, 255).astype(np.uint8))
    # carbon 2x2 twill relief (tows over two, under two)
    y, x = np.mgrid[:256, :256]
    tow = 16
    phase = ((x // tow) + (y // tow)) % 4 < 2
    across = np.where(phase, np.sin(np.pi * (y % tow) / tow), np.sin(np.pi * (x % tow) / tow))
    maps["twill_normal"] = _normal_png(across * 1.5, strength=1.0)
    # rubber: fine stipple
    stipple = _blur_wrap(rng.normal(0, 1, (256, 256)), 1.2)
    maps["rubber_normal"] = _normal_png(stipple / np.abs(stipple).max(), strength=1.5)
    return maps


def _texture(doc, binary, png, name):
    binary.extend(b"\0" * (-len(binary) % 4))
    offset = len(binary)
    binary.extend(png)
    doc["bufferViews"].append({"buffer": 0, "byteOffset": offset, "byteLength": len(png)})
    doc.setdefault("images", []).append({"name": name, "mimeType": "image/png", "bufferView": len(doc["bufferViews"]) - 1})
    doc.setdefault("samplers", []).append({"magFilter": 9729, "minFilter": 9987, "wrapS": 10497, "wrapT": 10497})
    doc.setdefault("textures", []).append({"name": name, "sampler": len(doc["samplers"]) - 1, "source": len(doc["images"]) - 1})
    return len(doc["textures"]) - 1


def _info(texture, repeat, **extra):
    return dict({"index": texture, "extensions": {"KHR_texture_transform": {"scale": [repeat, repeat]}}}, **extra)


# ---- materials -----------------------------------------------------------------------------------------------
# (base colour linear, metallic, roughness, flake strength, clear-coat roughness)
PAINTS = {
    "MI_CarPaint_White": ((.80, .815, .825, 1), .10, .30, .30, .035),
    "MI_CarPaint_Blue": ((.80, .815, .825, 1), .10, .30, .30, .035),       # the livery's white, see the builder
    "KP2A_SKID_pearl_trim": ((.80, .815, .825, 1), .06, .26, .22, .03),
    "KP2A_SKID_lower_slate": ((.030, .050, .064, 1), .38, .36, .70, .04),
    "KP2A_SKID_cheat_line_teal": ((.012, .27, .30, 1), .30, .30, .45, .035),
}
# The KP-2A keeps its own colours (None: the material's base colour stays); only the paint system changes.
KP2A_PAINTS = {
    "MI_CarPaint_White": (None, .10, .30, .30, .035),
    "KP2A_pearl_paint": (None, .10, .30, .30, .035),
    "MI_CarPaint_Blue": (None, .30, .30, .60, .035),       # deep metallic blue: denser, brighter flakes
    "MI_CarPaint_Silver": (None, .35, .36, .70, .04),      # nacelle cowls (the original metalness)
}
FLAKE_PERIOD_M = .035               # one flake tile per 35 mm of skin
PEEL_PERIOD_M = .45


def _paint_uv_density(doc, binary, worlds, material_index):
    """UV units per display metre on this material's surfaces (median edge ratio)."""
    ratios = []
    for i, node in enumerate(doc["nodes"]):
        if "mesh" not in node or i not in worlds:
            continue
        for p in doc["meshes"][node["mesh"]]["primitives"]:
            if p.get("material") != material_index or "TEXCOORD_0" not in p["attributes"]:
                continue
            P = np.asarray(read_accessor(doc, binary, p["attributes"]["POSITION"]), float)
            P = (np.c_[P, np.ones(len(P))] @ worlds[i].T)[:, :3]
            T = np.asarray(read_accessor(doc, binary, p["attributes"]["TEXCOORD_0"]), float)
            I = np.asarray(read_accessor(doc, binary, p["indices"]), int).reshape(-1, 3)
            e = np.r_[I[:, [0, 1]], I[:, [1, 2]], I[:, [2, 0]]]
            dl = np.linalg.norm(P[e[:, 0]] - P[e[:, 1]], axis=1) * DISPLAY
            du = np.linalg.norm(T[e[:, 0]] - T[e[:, 1]], axis=1)
            ok = (dl > 1e-3) & (du > 1e-6)
            ratios += list(du[ok] / dl[ok])
    return float(np.median(ratios)) if ratios else None


def finish_materials(doc, binary, worlds, textures, paints=PAINTS):
    names = {m.get("name"): i for i, m in enumerate(doc["materials"])}
    used = set(doc.setdefault("extensionsUsed", []))
    for ext in ("KHR_materials_clearcoat", "KHR_texture_transform"):
        if ext not in used:
            doc["extensionsUsed"].append(ext)
    record = {}
    for name, (colour, metallic, rough, flake, coat_rough) in paints.items():
        if name not in names:
            continue
        i = names[name]
        mat = doc["materials"][i]
        if colour is None:
            colour = tuple(mat.get("pbrMetallicRoughness", {}).get("baseColorFactor", (1, 1, 1, 1)))
        density = _paint_uv_density(doc, binary, worlds, i) or 1.0
        flake_repeat = round(density and 1 / (density * FLAKE_PERIOD_M), 3)
        peel_repeat = round(1 / (density * PEEL_PERIOD_M), 3)
        mat["pbrMetallicRoughness"] = {"baseColorFactor": list(colour), "metallicFactor": metallic, "roughnessFactor": rough}
        mat["normalTexture"] = _info(textures["flake_normal"], flake_repeat, scale=flake)
        mat["extensions"] = {"KHR_materials_clearcoat": {
            "clearcoatFactor": 1.0, "clearcoatRoughnessFactor": coat_rough,
            "clearcoatNormalTexture": _info(textures["peel_normal"], peel_repeat, scale=.04)}}
        record[name] = {"base": list(colour), "metallic": metallic, "roughness": rough, "flake_normal_scale": flake,
                        "clearcoat_roughness": coat_rough, "flake_tile_m": FLAKE_PERIOD_M, "uv_per_m": round(density, 4)}
    glass = names.get("MI_Glass_Windshield_Tinted")
    if glass is not None:
        mat = doc["materials"][glass]
        mat["pbrMetallicRoughness"].update(roughnessFactor=.04, metallicFactor=0)
        mat["extensions"] = {"KHR_materials_clearcoat": {"clearcoatFactor": 1.0, "clearcoatRoughnessFactor": .015}}
        record["MI_Glass_Windshield_Tinted"] = {"roughness": .04, "clearcoat_roughness": .015}
    carbon = names.get("KP2A_satin_carbon_blade")
    if carbon is not None:
        mat = doc["materials"][carbon]
        mat["normalTexture"] = _info(textures["twill_normal"], 60.0, scale=.6)
        mat["extensions"] = {"KHR_materials_clearcoat": {"clearcoatFactor": 1.0, "clearcoatRoughnessFactor": .08}}
        record["KP2A_satin_carbon_blade"] = {"twill_normal": True, "clearcoat_roughness": .08}
    for name, colour, rough, metallic in (("KP2A_brushed_steel", (.56, .58, .60, 1), .26, .9),
                                          ("BasicShapeMaterial", (.16, .18, .20, 1), .42, .7)):
        if name in names:
            doc["materials"][names[name]]["pbrMetallicRoughness"].update(baseColorFactor=list(colour), roughnessFactor=rough,
                                                                         metallicFactor=metallic)
    return record


def skid_materials(doc, textures):
    """Brushed satin aluminium for the skids and legs, textured rubber for strips and saddles."""
    names = {m.get("name"): i for i, m in enumerate(doc["materials"])}
    metal = doc["materials"][names["KP2A_SKID_skid_satin_metal"]]
    metal["pbrMetallicRoughness"] = {"baseColorFactor": [.66, .68, .70, 1], "metallicFactor": 1.0, "roughnessFactor": 1.0,
                                     "metallicRoughnessTexture": {"index": textures["brushed_mr"]}}
    metal["normalTexture"] = {"index": textures["brushed_normal"], "scale": .5}
    metal.pop("extensions", None)
    rubber = doc["materials"][names["KP2A_SKID_rubber"]]
    rubber["pbrMetallicRoughness"] = {"baseColorFactor": [.020, .021, .023, 1], "metallicFactor": 0.0, "roughnessFactor": .82}
    rubber["normalTexture"] = {"index": textures["rubber_normal"], "scale": .7}


# ---- tubes with UVs and tangents (skids, legs, strips) ---------------------------------------------------------
def uv_tube(points, radius, segments=24, metres_per_u=.30):
    """A swept tube with closed ends: positions, normals, uvs (u along the length), tangents (along u), faces."""
    pts = [np.asarray(p, float) for p in points]
    length = np.concatenate(([0], np.cumsum([np.linalg.norm(b - a) for a, b in zip(pts, pts[1:])])))
    rings, last = [], None
    pos, nrm, uv, tan = [], [], [], []
    for i, p in enumerate(pts):
        t = pts[min(i + 1, len(pts) - 1)] - pts[max(i - 1, 0)]
        t /= np.linalg.norm(t)
        if last is None:
            trial = np.array([0., 1., 0.]) if abs(t[1]) < .9 else np.array([1., 0., 0.])
            last = np.cross(t, trial); last /= np.linalg.norm(last)
        u = last - t * (last @ t); u /= np.linalg.norm(u); v = np.cross(t, u); last = u
        for k in range(segments + 1):
            a = 2 * math.pi * k / segments
            d = math.cos(a) * u + math.sin(a) * v
            pos.append(p + radius * d); nrm.append(d)
            uv.append((length[i] * DISPLAY / metres_per_u, k / segments)); tan.append((*t, 1.0))
    n = segments + 1
    faces = [(r * n + k, (r + 1) * n + k, (r + 1) * n + k + 1) for r in range(len(pts) - 1) for k in range(segments)]
    faces += [(r * n + k, (r + 1) * n + k + 1, r * n + k + 1) for r in range(len(pts) - 1) for k in range(segments)]
    for end, sign in ((0, -1), (len(pts) - 1, 1)):            # caps
        t = pts[min(end + 1, len(pts) - 1)] - pts[max(end - 1, 0)]
        t = sign * t / np.linalg.norm(t)
        centre = len(pos)
        pos.append(pts[end]); nrm.append(t); uv.append((uv[end * n][0], .5)); tan.append((1., 0., 0., 1.))
        ring = [end * n + k for k in range(segments)]
        for k in range(segments):
            a, b = ring[k], ring[(k + 1) % segments]
            faces.append((centre, b, a) if sign > 0 else (centre, a, b))
    pos, nrm, uv, tan, faces = map(np.asarray, (pos, nrm, uv, tan, faces))
    tri = pos[faces]
    fn = np.cross(tri[:, 1] - tri[:, 0], tri[:, 2] - tri[:, 0])
    flip = np.einsum("ij,ij->i", fn, nrm[faces].mean(axis=1)) < 0
    faces[flip] = faces[flip][:, ::-1]
    return pos, nrm, uv, tan, faces


def write_primitive(doc, binary, name, material, parts, parent, to_local):
    """Merge [(pos, nrm, uv, tan, faces)] in world coordinates into one primitive under `parent`."""
    P, N, U, T, F, off = [], [], [], [], [], 0
    for pos, nrm, uv, tan, faces in parts:
        P.append(pos); N.append(nrm); U.append(uv); T.append(tan); F.append(faces + off); off += len(pos)
    P, N, U, T, F = map(np.vstack, (P, N, U, T, F))
    lp = (np.c_[P, np.ones(len(P))] @ to_local.T)[:, :3]
    rot = to_local[:3, :3]
    ln = N @ np.linalg.inv(rot); ln /= np.linalg.norm(ln, axis=1, keepdims=True)
    lt = T[:, :3] @ rot.T; lt /= np.maximum(np.linalg.norm(lt, axis=1, keepdims=True), 1e-12)
    prim = {"attributes": {
        "POSITION": add_accessor(doc, binary, lp.tolist(), kind="VEC3", component=5126, target=34962),
        "NORMAL": add_accessor(doc, binary, ln.tolist(), kind="VEC3", component=5126, target=34962),
        "TEXCOORD_0": add_accessor(doc, binary, U.tolist(), kind="VEC2", component=5126, target=34962),
        "TANGENT": add_accessor(doc, binary, np.c_[lt, T[:, 3:]].tolist(), kind="VEC4", component=5126, target=34962)},
        "indices": add_accessor(doc, binary, [(int(i),) for i in F.reshape(-1)], kind="SCALAR", component=5125, target=34963),
        "material": material, "mode": 4}
    doc["meshes"].append({"name": name, "primitives": [prim]})
    doc["nodes"].append({"name": name, "mesh": len(doc["meshes"]) - 1})
    doc["nodes"][parent].setdefault("children", []).append(len(doc["nodes"]) - 1)


# ---- rivets and seams on the slate ---------------------------------------------------------------------------
def _scene(triangles):
    import open3d as o3d
    verts = triangles.reshape(-1, 3).astype(np.float32)
    faces = np.arange(len(verts), dtype=np.uint32).reshape(-1, 3)
    scene = o3d.t.geometry.RaycastingScene()
    scene.add_triangles(o3d.core.Tensor(verts), o3d.core.Tensor(faces))
    return scene


def _cast(scene, origins, directions):
    import open3d as o3d
    rays = np.hstack((origins, directions)).astype(np.float32)
    hit = scene.cast_rays(o3d.core.Tensor(rays))
    return hit["t_hit"].numpy(), hit["primitive_normals"].numpy()


def add_rivets(doc, binary, body_triangles, boundary, datum, to_local, materials):
    """Rows of flush rivet heads and the panel seams between them, on both sides of the slate lower fuselage."""
    from kp2a_detail_geometry import MeshBatch
    scene = _scene(body_triangles)
    rivets, seams = MeshBatch(), MeshBatch()
    a, b = boundary
    count = 0
    lines = []
    for x0, x1 in ((-.45, 2.28),):
        xs = np.arange(x0, x1, .022)
        lines.append([(x, a + b * x - .028) for x in xs])                       # under the cheat line
        lines.append([(x, .645) for x in xs])                                   # lower longeron
    for frame in np.arange(-.30, 2.05, .30):
        ys = np.arange(.585, a + b * frame - .035, .022)
        lines.append([(frame, y) for y in ys])                                  # frames
    for side in (-1.0, 1.0):
        for line in lines:
            pts = []
            for x, y in line:
                origin = np.array([[x, y, side * 1.0]])
                t, n = _cast(scene, origin, np.array([[0, 0, -side]]))
                if not np.isfinite(t[0]) or t[0] > .9:
                    continue
                p = origin[0] + np.array([0, 0, -side]) * t[0]
                n = n[0] if n[0] @ np.array([0, 0, side]) > 0 else -n[0]
                if abs(n[2]) < .25:
                    continue
                pts.append((p, n))
            for p, n in pts:                                                    # 4.5 mm heads, .4 mm proud
                rivets.cylinder(p - n * .0004, p + n * .00022, .00125, segments=8)
                count += 1
            for (p, n), (q, m) in zip(pts, pts[1:]):                            # seam: a dark hairline beside the row
                if np.linalg.norm(q - p) > .04:
                    continue
                side_dir = np.cross(q - p, n); side_dir /= np.linalg.norm(side_dir)
                o = side_dir * .0045
                w = side_dir * .00035
                lift = n * .00012
                seams.quad(p + o + w + lift, q + o + w + lift, q + o - w + lift, p + o - w + lift, normals=[n, m, m, n])
    rivets.write(doc, binary, "KP2A_SKID_rivet_rows", materials["rivet"], parent=datum, world_to_local=to_local)
    seams.write(doc, binary, "KP2A_SKID_panel_seams", materials["seam"], parent=datum, world_to_local=to_local)
    return {"rivets": count, "rows": len(lines) * 2, "pitch_m": round(.022 * DISPLAY, 3)}


# ---- adaptive subdivision and ambient occlusion -------------------------------------------------------------
class _Hemisphere:
    """Cosine-weighted ray fan and the occlusion it measures against the exterior."""

    def __init__(self, triangles, rays, reach, strength, floor):
        self.scene = _scene(triangles)
        rng = np.random.default_rng(RNG_SEED + 1)
        u1, u2 = rng.random(rays), rng.random(rays)
        self.local = np.column_stack((np.sqrt(u1) * np.cos(2 * np.pi * u2), np.sqrt(u1) * np.sin(2 * np.pi * u2),
                                      np.sqrt(1 - u1)))
        self.rays, self.reach, self.strength, self.floor = rays, reach, strength, floor

    def __call__(self, points, normals):
        if not len(points):
            return np.zeros(0)
        helper = np.where(np.abs(normals[:, 1:2]) < .9, [[0., 1., 0.]], [[1., 0., 0.]])
        tx = np.cross(helper, normals); tx /= np.linalg.norm(tx, axis=1, keepdims=True)
        ty = np.cross(normals, tx)
        L = self.local
        dirs = (L[None, :, 0:1] * tx[:, None, :] + L[None, :, 1:2] * ty[:, None, :] + L[None, :, 2:3] * normals[:, None, :])
        origins = np.repeat(points + normals * .0015, self.rays, axis=0)
        t, _ = _cast(self.scene, origins, dirs.reshape(-1, 3))
        t = t.reshape(-1, self.rays)
        blocked = np.where(np.isfinite(t) & (t < self.reach), 1 - t / self.reach, 0).mean(axis=1)
        return np.clip(1 - self.strength * blocked * 1.6, self.floor, 1)


def _refine(attrs, world, normals_world, faces, ao, measure, threshold_edge, threshold_ao, budget):
    """Conforming red-green refinement where occlusion changes across a triangle (edges marked once, shared).

    Edges of triangles whose corner occlusion differs by more than `threshold_ao` and that are longer than
    `threshold_edge` are split at their midpoints; every triangle is then split by how many of its edges are marked
    (1 -> 2, 2 -> 3, 3 -> 4), so neighbours stay conforming (no T-junctions)."""
    attrs = {k: list(v) for k, v in attrs.items()}
    world, normals_world, ao = list(world), list(normals_world), list(ao)
    faces = [tuple(f) for f in faces]
    for _ in range(7):
        W, A = np.asarray(world), np.asarray(ao)
        F = np.asarray(faces)
        spread = A[F].max(axis=1) - A[F].min(axis=1)
        marked = set()
        for f, sp in zip(faces, spread):
            if sp <= threshold_ao:
                continue
            for a, b in ((f[0], f[1]), (f[1], f[2]), (f[2], f[0])):
                if np.linalg.norm(W[a] - W[b]) > threshold_edge:
                    marked.add((min(a, b), max(a, b)))
        if not marked or len(faces) > budget:
            break
        mids, new_pts, new_nrm = {}, [], []
        for a, b in sorted(marked):
            mids[(a, b)] = len(world) + len(new_pts)
            new_pts.append((W[a] + W[b]) / 2)
            n = np.asarray(normals_world[a]) + np.asarray(normals_world[b])
            new_nrm.append(n / max(np.linalg.norm(n), 1e-12))
            for k in attrs:
                value = (np.asarray(attrs[k][a], float) + np.asarray(attrs[k][b], float)) / 2
                if k == "NORMAL":
                    value = value / max(np.linalg.norm(value), 1e-12)
                attrs[k].append(value)
        world += new_pts; normals_world += new_nrm
        ao += list(measure(np.asarray(new_pts), np.asarray(new_nrm)))
        out = []
        for f in faces:
            edges = [(f[i], f[(i + 1) % 3]) for i in range(3)]
            m = [mids.get((min(a, b), max(a, b))) for a, b in edges]
            count = sum(x is not None for x in m)
            if count == 0:
                out.append(f); continue
            if count == 3:
                a, b, c = f; ab, bc, ca = m
                out += [(a, ab, ca), (ab, b, bc), (ca, bc, c), (ab, bc, ca)]
                continue
            # rotate so the pattern is canonical: one mark on edge 0, or two marks on edges 0 and 1
            for r in range(3):
                rf = f[r:] + f[:r]; rm = m[r:] + m[:r]
                if (count == 1 and rm[0] is not None) or (count == 2 and rm[2] is None):
                    break
            a, b, c = rf
            if count == 1:
                out += [(a, rm[0], c), (rm[0], b, c)]
            else:
                out += [(rm[0], b, rm[1]), (a, rm[0], rm[1]), (a, rm[1], c)]
        faces = out
    return {k: np.asarray(v) for k, v in attrs.items()}, np.asarray(faces), np.asarray(ao)


def _smooth_on_mesh(values, faces, world, passes=3):
    """Average each vertex with its neighbours (welded by position, so split seams agree): removes ray noise."""
    key = np.round(world / 1e-5).astype(np.int64)
    _, weld = np.unique(key, axis=0, return_inverse=True)
    weld = weld.reshape(-1)
    count = weld.max() + 1
    edges = np.r_[faces[:, [0, 1]], faces[:, [1, 2]], faces[:, [2, 0]]]
    a, b = weld[edges[:, 0]], weld[edges[:, 1]]
    v = np.bincount(weld, weights=values, minlength=count) / np.maximum(np.bincount(weld, minlength=count), 1)
    for _ in range(passes):
        total = v.copy(); n = np.ones(count)
        np.add.at(total, a, v[b]); np.add.at(n, a, 1)
        np.add.at(total, b, v[a]); np.add.at(n, b, 1)
        v = total / n
    return v[weld]


def bake_occlusion(doc, binary, worlds, occluder_triangles, paint_materials, rays=128, reach=.45, strength=.85,
                   floor=.40, threshold_edge=.016, threshold_ao=.07):
    """Bake per-vertex ambient occlusion into COLOR_0 for every primitive of the given materials, refining the mesh
    only where the occlusion changes (crevices, joints, under the wing and booms, around the skids)."""
    measure = _Hemisphere(occluder_triangles, rays, reach, strength, floor)
    baked, before, after = 0, 0, 0
    for index, node in enumerate(doc["nodes"]):
        if "mesh" not in node or index not in worlds:
            continue
        for primitive in doc["meshes"][node["mesh"]]["primitives"]:
            if primitive.get("material") not in paint_materials:
                continue
            attrs = {k: np.asarray(read_accessor(doc, binary, v), float) for k, v in primitive["attributes"].items()
                     if k != "COLOR_0"}
            faces = np.asarray(read_accessor(doc, binary, primitive["indices"]), int).reshape(-1, 3)
            world = (np.c_[attrs["POSITION"], np.ones(len(attrs["POSITION"]))] @ worlds[index].T)[:, :3]
            nw = attrs["NORMAL"] @ np.linalg.inv(worlds[index][:3, :3])
            nw /= np.maximum(np.linalg.norm(nw, axis=1, keepdims=True), 1e-12)
            ao = measure(world, nw)
            budget = 6 * len(faces) + 6000
            before += len(faces)
            attrs, faces, ao = _refine(attrs, world, nw, faces, ao, measure, threshold_edge, threshold_ao, budget)
            after += len(faces)
            world_now = (np.c_[attrs["POSITION"], np.ones(len(attrs["POSITION"]))] @ worlds[index].T)[:, :3]
            ao = _smooth_on_mesh(ao, faces, world_now)
            colour = np.column_stack((ao, ao, ao, np.ones(len(ao))))
            for key in list(primitive["attributes"]):
                if key == "COLOR_0":
                    continue
                kind = doc["accessors"][primitive["attributes"][key]]["type"]
                values = np.asarray(attrs[key], float).reshape(len(ao), -1)
                if key == "TANGENT":
                    values = np.c_[values[:, :3] / np.maximum(np.linalg.norm(values[:, :3], axis=1, keepdims=True), 1e-12),
                                   np.where(values[:, 3:4] < 0, -1., 1.)]
                primitive["attributes"][key] = add_accessor(doc, binary, values.tolist(), kind=kind, component=5126,
                                                            target=34962)
            primitive["attributes"]["COLOR_0"] = add_accessor(doc, binary, colour.tolist(), kind="VEC4", component=5126,
                                                              target=34962)
            primitive["indices"] = add_accessor(doc, binary, [(int(i),) for i in faces.reshape(-1)], kind="SCALAR",
                                                component=5125, target=34963)
            baked += 1
    return {"primitives": baked, "triangles_before": before, "triangles_after": after, "rays_per_vertex": rays,
            "reach_m": round(reach * DISPLAY, 2), "refine_edge_m": round(threshold_edge * DISPLAY, 3),
            "refine_when_occlusion_differs_by": threshold_ao, "strength": strength, "floor": floor}


# ---- shared steps and the KP-2A's own finish -----------------------------------------------------------------
def world_matrices(doc):
    from build_ground_doors import matrix as node_matrix
    worlds = {}

    def visit(index, parent):
        worlds[index] = parent @ node_matrix(doc["nodes"][index])
        for child in doc["nodes"][index].get("children", []):
            visit(child, worlds[index])
    for root in doc["scenes"][doc.get("scene", 0)]["nodes"]:
        visit(root, np.eye(4))
    return worlds


def planar_uvs(doc, binary, worlds, materials, per_unit=.43):
    """Give painted surfaces without texture coordinates a planar map, for the flake normals."""
    for index, node in enumerate(doc["nodes"]):
        if "mesh" not in node or index not in worlds:
            continue
        for primitive in doc["meshes"][node["mesh"]]["primitives"]:
            if primitive.get("material") in materials and "TEXCOORD_0" not in primitive["attributes"]:
                q = np.asarray(read_accessor(doc, binary, primitive["attributes"]["POSITION"]), float)
                w = (np.c_[q, np.ones(len(q))] @ worlds[index].T)[:, :3]
                # x along, and across the way the part mostly faces: a slanted projection draws the flakes into streaks
                facing = np.abs(np.asarray(read_accessor(doc, binary, primitive["attributes"]["NORMAL"]), float)
                                @ np.linalg.inv(worlds[index][:3, :3])).mean(axis=0)
                uv = np.column_stack((w[:, 0], w[:, 2] if facing[1] >= facing[2] else w[:, 1])) * per_unit
                primitive["attributes"]["TEXCOORD_0"] = add_accessor(doc, binary, uv.tolist(), kind="VEC2",
                                                                     component=5126, target=34962)


def occluder_triangles(doc, binary, worlds):
    """Every opaque triangle of the model in world coordinates (what blocks ambient light)."""
    occluders = []
    for index, node in enumerate(doc["nodes"]):
        if "mesh" not in node or index not in worlds:
            continue
        for primitive in doc["meshes"][node["mesh"]]["primitives"]:
            material = doc["materials"][primitive["material"]]
            if material.get("alphaMode") == "BLEND" or "indices" not in primitive:
                continue
            q = np.asarray(read_accessor(doc, binary, primitive["attributes"]["POSITION"]), float)
            q = (np.c_[q, np.ones(len(q))] @ worlds[index].T)[:, :3]
            occluders.append(q[np.asarray(read_accessor(doc, binary, primitive["indices"]), int).reshape(-1, 3)])
    return np.concatenate(occluders)


def finish_kp2a_exterior(doc, binary):
    """The KP-2A's exterior finish, the last step before batching (build_kp2a_cockpit.py): the same paint system,
    glass, carbon, steel and baked occlusion as KP2A-SKID, on the KP-2A's own colours (white, blue panels, silver
    cowls). No rivets: the KP-2A has no slate lower fuselage for them."""
    worlds = world_matrices(doc)
    maps = make_maps()
    textures = {name: _texture(doc, binary, maps[name], f"KP2A_{name}")
                for name in ("flake_normal", "peel_normal", "twill_normal")}
    names = {m.get("name"): i for i, m in enumerate(doc["materials"])}
    painted = {names[n] for n in KP2A_PAINTS if n in names}
    planar_uvs(doc, binary, worlds, painted)                     # before the flake scale is measured from the UVs
    record = {"version": VERSION, "materials": finish_materials(doc, binary, worlds, textures, KP2A_PAINTS)}
    # refined a little less finely than KP2A-SKID: the wheeled gear leaves less room in the distant model's budget
    record["occlusion"] = bake_occlusion(doc, binary, worlds, occluder_triangles(doc, binary, worlds), painted,
                                         threshold_edge=.032, threshold_ao=.09)
    return record
