"""AeroDT's street, square and palace trees: a small kit of 3D trees, made here from rules and grown, not bought.

Each kind (ground_trees kinds: zelkova, broadleaf, ginkgo, pine, small, shrub) comes in three variants of different
proportion. The low planting that fills open park land (2026-12-17) is the shrub, grown like a tree from a short
stem, and the grass, a clump of tall grass blades drawn on three crossed cards in four looks (green, yellow-green,
dry with silver plumes like the 억새 of 하늘공원, reeds with brown heads). A tree is grown by space colonisation inside the crown shape of its kind (a vase for the zelkova, a
narrow leader for the ginkgo, flat pads for the pine), its branches thickened by the pipe model, and clothed in leaf
sprays (cards carrying a drawn spray of the kind's leaves; normals point out of the crown so the crown is lit as a
volume). Two levels: near (branches and sprays) and far (trunk, main limbs, a few large clumps).

The leaf, needle and clump pictures are drawn here; the bark is Poly Haven's CC0 Tree Small 02 bark photograph
(Rico Cilliers), already in the repository.

    python -I make_trees.py <out folder>
writes kit.json (geometry as arrays, for tree_tiles.py), textures/*.png|jpg and a preview.
"""
import json
import math
import pickle
import sys
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFilter
from scipy.spatial import cKDTree

ROOT = Path(__file__).resolve().parents[2]
BARK_SOURCE = ROOT / "data/workspace/visual_assets/urban_photography_import/tree_small_02/textures/tree_small_02_diff_1k.jpg"

# Crown shape, size and growth by kind. Heights and crowns are nominal; each instance is scaled to its record.
KINDS = {
    "zelkova": {"height": 12.0, "aspect": (0.80, 1.00, 1.20), "base": 0.26, "shape": "vase", "trunk": 0.016, "leaf": 1.6,
                "sprig": 0, "cards": 760, "tropism": 0.35, "tint": (0.97, 1.12, 0.90)},
    "broadleaf": {"height": 11.0, "aspect": (0.75, 0.95, 1.15), "base": 0.28, "shape": "round", "trunk": 0.017, "leaf": 1.8,
                  "sprig": 1, "cards": 720, "tropism": 0.15, "tint": (1.03, 1.12, 0.92)},
    "ginkgo": {"height": 12.0, "aspect": (0.42, 0.52, 0.62), "base": 0.18, "shape": "column", "trunk": 0.015, "leaf": 1.35,
               "sprig": 2, "cards": 560, "tropism": 0.55, "tint": (1.10, 1.16, 0.83)},
    "pine": {"height": 9.0, "aspect": (0.70, 0.85, 1.05), "base": 0.42, "shape": "pads", "trunk": 0.022, "leaf": 1.3,
             "sprig": 3, "cards": 760, "tropism": -0.05, "tint": (0.88, 1.01, 0.94)},
    "small": {"height": 5.0, "aspect": (0.85, 1.05, 1.25), "base": 0.30, "shape": "round", "trunk": 0.022, "leaf": 1.15,
              "sprig": 0, "cards": 420, "tropism": 0.25, "tint": (1.06, 1.14, 0.94)},
    "shrub": {"height": 2.0, "aspect": (1.10, 1.40, 1.80), "base": 0.06, "shape": "round", "trunk": 0.030, "leaf": 0.85,
              "sprig": 0, "cards": 200, "tropism": 0.10, "tint": (0.94, 1.08, 0.86)},
    "grass": {"height": 1.4, "aspect": (0.85, 0.85, 0.80, 0.70), "shape": "tuft", "tint": (1.0, 1.0, 1.0)},
    # The canopy of the hills round a place, seen only from afar (hill_canopy.py): a lumpy leafy mound, no trunk.
    "mound": {"height": 9.0, "aspect": (1.35, 1.50, 1.30), "shape": "mound", "look": (1, 1, 1), "tint": (0.86, 0.98, 0.84)},
}


# ---------------------------------------------------------------- pictures

def leaf_atlas(size=1024, ss=3):
    """Four sprays side by side, 256 by 1024 each: small leaves, large leaves, ginkgo fans, pine needles."""
    W, H = size * ss, size * ss
    img = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    rng = np.random.default_rng(7)
    col = W // 4

    def green(v=0.0, base=(88, 120, 70)):
        k = 1 + v
        return tuple(int(max(0, min(255, c * k + rng.normal(0, 6)))) for c in base) + (255,)

    def leaf(cx, cy, length, width, angle, base, rib=True):
        pts = []
        for i in range(25):
            t = i / 24
            r = width * math.sin(math.pi * t) ** 0.8 * (1 - 0.25 * t)
            pts.append((t * length, r))
        poly = pts + [(x, -y) for x, y in reversed(pts)]
        ca, sa = math.cos(angle), math.sin(angle)
        tp = [(cx + x * ca - y * sa, cy + x * sa + y * ca) for x, y in poly]
        tone = rng.uniform(-0.18, 0.14)
        d.polygon(tp, fill=green(tone, base))
        # a lighter half and the midrib catch light
        half = [(cx + x * ca - y * sa, cy + x * sa + y * ca) for x, y in pts + [(length, 0), (0, 0)]]
        d.polygon(half, fill=green(tone + 0.10, base))
        if rib:
            d.line([(cx, cy), (cx + length * 0.92 * ca, cy + length * 0.92 * sa)], fill=green(tone + 0.28, base), width=max(1, ss))

    def stem(x0, y0, x1, y1, w, c=(92, 80, 52)):
        d.line([(x0, y0), (x1, y1)], fill=c + (255,), width=w)

    # 0: small leaves (zelkova, elm), 1: large leaves (hackberry, oak, plane)
    for c, (llen, lwid, step, base) in enumerate([(70, 22, 34, (86, 116, 66)), (118, 40, 56, (96, 126, 74))]):
        x0 = c * col + col // 2
        for twig in range(3):
            sx = x0 + (twig - 1) * col * 0.22
            top = H * (0.05 + 0.08 * twig)
            bend = rng.uniform(-0.12, 0.12) * col
            n = int((H - top) / (step * ss))
            prev = (sx, H - 4 * ss)
            for i in range(n):
                t = i / n
                y = H - 4 * ss - (H - top) * t
                x = sx + bend * t * t
                stem(prev[0], prev[1], x, y, max(2, int(3 * ss * (1 - 0.6 * t))))
                prev = (x, y)
                side = 1 if i % 2 else -1
                ang = -math.pi / 2 + side * rng.uniform(0.75, 1.15)
                s = 1.0 - 0.35 * t
                leaf(x, y, llen * ss * s, lwid * ss * s, ang, base)
            leaf(prev[0], prev[1], llen * ss * 0.8, lwid * ss * 0.8, -math.pi / 2, base)
    # 2: ginkgo, fans on short spurs
    x0 = 2 * col + col // 2
    for twig in range(2):
        sx = x0 + (twig - 0.5) * col * 0.3
        prev = (sx, H - 4 * ss)
        for i in range(16):
            t = i / 16
            y = H - 4 * ss - H * 0.92 * t
            x = sx + math.sin(t * 3 + twig) * col * 0.05
            stem(prev[0], prev[1], x, y, max(2, int(3 * ss * (1 - 0.5 * t))), (110, 100, 80))
            prev = (x, y)
            for k in range(int(rng.integers(3, 6))):
                a = -math.pi / 2 + rng.uniform(-1.4, 1.4)
                L = rng.uniform(60, 85) * ss
                ex, ey = x + math.cos(a) * L * 0.45, y + math.sin(a) * L * 0.45
                d.line([(x, y), (ex, ey)], fill=(120, 130, 70, 255), width=ss)
                fan = [(ex, ey)]
                for j in range(13):
                    b = a - 0.75 + 1.5 * j / 12
                    rr = L * (0.55 + 0.05 * math.cos(j * 2.1))
                    fan.append((ex + math.cos(b) * rr, ey + math.sin(b) * rr))
                d.polygon(fan, fill=green(rng.uniform(-0.12, 0.16), (122, 140, 70)))
    # 3: pine, needles in pairs round a twig, dense
    x0 = 3 * col + col // 2
    for twig in range(3):
        sx = x0 + (twig - 1) * col * 0.25
        prev = (sx, H - 4 * ss)
        L = H * rng.uniform(0.75, 0.92)
        for i in range(60):
            t = i / 60
            y = H - 4 * ss - L * t
            x = sx + math.sin(t * 2.4 + twig) * col * 0.04
            stem(prev[0], prev[1], x, y, max(2, int(4 * ss * (1 - 0.5 * t))), (120, 84, 54))
            prev = (x, y)
            for k in range(6):
                a = -math.pi / 2 + (1 if k % 2 else -1) * rng.uniform(0.35, 1.25)
                nl = rng.uniform(70, 110) * ss * (1 - 0.3 * t)
                tone = rng.uniform(-0.25, 0.12)
                cc = green(tone, (56, 86, 54))
                d.line([(x, y), (x + math.cos(a) * nl, y + math.sin(a) * nl)], fill=cc, width=max(2, int(1.6 * ss)))
    img = img.resize((size, size), Image.LANCZOS)
    # Alpha to a crisp mask, colour bled outwards so mipmaps keep the leaf colour at the edges.
    a = np.asarray(img).astype(np.float32)
    alpha = a[..., 3]
    rgb = a[..., :3]
    mask = alpha > 8
    filled = rgb.copy()
    from scipy import ndimage
    idx = ndimage.distance_transform_edt(~mask, return_distances=False, return_indices=True)
    filled = rgb[idx[0], idx[1]]
    out = np.dstack([filled, np.where(alpha > 100, 255, alpha * 0.0)]).astype(np.uint8)
    return Image.fromarray(out, "RGBA")


def clump_atlas(leaves, size=1024):
    """Far crowns: four 512 by 512 clumps, each many sprays of one kind round a centre, darker underneath."""
    out = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    q = size // 2
    rng = np.random.default_rng(11)
    col = leaves.width // 4
    for k in range(4):
        sprig = leaves.crop((k * col, 0, (k + 1) * col, leaves.height))
        tile = Image.new("RGBA", (q * 2, q * 2), (0, 0, 0, 0))
        for i in range(150):
            r = q * 0.86 * math.sqrt(rng.uniform(0, 1))
            a = rng.uniform(0, 2 * math.pi)
            cx, cy = q + r * math.cos(a), q + r * math.sin(a)
            s = rng.uniform(0.35, 0.55)
            sp = sprig.resize((max(4, int(col * s)), max(8, int(sprig.height * s))), Image.BILINEAR).rotate(rng.uniform(0, 360), expand=True, resample=Image.BILINEAR)
            shade = 0.62 + 0.38 * (1 - (cy - q * 0.2) / (q * 2))
            arr = np.asarray(sp).astype(np.float32)
            arr[..., :3] *= max(0.45, min(1.05, shade + rng.normal(0, 0.05)))
            sp = Image.fromarray(arr.clip(0, 255).astype(np.uint8), "RGBA")
            tile.alpha_composite(sp, (int(cx - sp.width / 2), int(cy - sp.height / 2)))
        tile = tile.resize((q, q), Image.LANCZOS)
        a = np.asarray(tile).astype(np.float32)
        alpha = a[..., 3]
        from scipy import ndimage
        idx = ndimage.distance_transform_edt(~(alpha > 8), return_distances=False, return_indices=True)
        rgb = a[..., :3][idx[0], idx[1]]
        tile = Image.fromarray(np.dstack([rgb, np.where(alpha > 110, 255, 0)]).astype(np.uint8), "RGBA")
        out.paste(tile, ((k % 2) * q, (k // 2) * q))
    return out


def bark_picture():
    """The bark photograph without its smeared top rows, tiled by mirroring."""
    im = Image.open(BARK_SOURCE).convert("RGB")
    w, h = im.size
    return im.crop((0, int(h * 0.30), w, h)).resize((512, 512), Image.LANCZOS)


# ---------------------------------------------------------------- growth

def crown_points(kind, H, D, rng, n):
    k = KINDS[kind]
    R = D / 2
    yb = k["base"] * H
    pts = []
    if k["shape"] == "pads":
        pads = []
        for i in range(int(rng.integers(5, 8))):
            h = rng.uniform(0.55, 0.98) * H
            a = rng.uniform(0, 2 * math.pi)
            off = rng.uniform(0.15, 0.75) * R * (1.1 - (h / H) ** 2)
            pads.append((off * math.cos(a), h, off * math.sin(a), rng.uniform(0.35, 0.55) * R, rng.uniform(0.12, 0.2) * H))
        pads.append((0, H * 0.95, 0, 0.45 * R, 0.12 * H))
        while len(pts) < n:
            px, py, pz, rx, ry = pads[int(rng.integers(len(pads)))]
            v = rng.normal(0, 1, 3)
            v /= np.linalg.norm(v)
            s = rng.uniform(0, 1) ** 0.4
            pts.append((px + v[0] * rx * s, py + v[1] * ry * s * 0.6, pz + v[2] * rx * s))
        return np.array(pts)
    while len(pts) < n:
        t = rng.uniform(0, 1)
        y = yb + t * (H - yb)
        if k["shape"] == "vase":
            r = R * (0.30 + 0.70 * min(1, 1.5 * t) ** 0.7) * math.sqrt(max(0, 1 - t ** 3.5))
        elif k["shape"] == "column":
            r = R * math.sin(math.pi * min(1, t ** 0.85)) ** 0.85 * (1 - 0.35 * t)
        else:
            r = R * math.sqrt(max(0, 1 - ((t - 0.42) / 0.58) ** 2))
        u = rng.uniform(0, 1)
        if u > (rng.uniform(0, 1)) ** 0.35:      # more points near the outside of the crown
            continue
        rr = r * u ** 0.5
        a = rng.uniform(0, 2 * math.pi)
        pts.append((rr * math.cos(a), y, rr * math.sin(a)))
    return np.array(pts)


def grow(kind, H, D, seed):
    k = KINDS[kind]
    rng = np.random.default_rng(seed)
    step = 0.035 * H
    influence, kill = 0.24 * H, 0.075 * H
    attract = crown_points(kind, H, D, rng, 900 if kind not in ("small", "shrub") else 600)
    # The trunk: up to the crown base (a leader to most of the height for the ginkgo), leaning and wandering a little.
    trunk_top = {"column": 0.80, "pads": 0.58}.get(k["shape"], k["base"] + 0.06) * H
    lean = rng.normal(0, 0.04 if kind != "pine" else 0.10, 2) * H
    nodes = [np.zeros(3)]
    parent = [-1]
    y = 0.0
    while y < trunk_top:
        y += step
        t = y / trunk_top
        wob = rng.normal(0, 0.015 * H, 2) if kind == "pine" else rng.normal(0, 0.004 * H, 2)
        p = np.array([lean[0] * t * t + wob[0] * t, y, lean[1] * t * t + wob[1] * t])
        nodes.append(p)
        parent.append(len(nodes) - 2)
    trop = np.array([0, k["tropism"], 0])
    alive = np.ones(len(attract), bool)
    for it in range(260):
        if not alive.any():
            break
        P = np.array(nodes)
        tree = cKDTree(P)
        A = attract[alive]
        dist, near = tree.query(A, distance_upper_bound=influence)
        ok = np.isfinite(dist)
        if not ok.any():
            break
        grow_dir = {}
        for a, j in zip(A[ok], near[ok]):
            v = a - P[j]
            v /= max(np.linalg.norm(v), 1e-6)
            grow_dir.setdefault(int(j), []).append(v)
        added = 0
        for j, vs in grow_dir.items():
            v = np.sum(vs, axis=0)
            v = v / max(np.linalg.norm(v), 1e-6) + trop + rng.normal(0, 0.12, 3)
            v /= max(np.linalg.norm(v), 1e-6)
            q = P[j] + v * step
            if q[1] < k["base"] * H * 0.85 and kind != "pine":
                continue
            nodes.append(q)
            parent.append(j)
            added += 1
        if not added:
            break
        P = np.array(nodes)
        tree = cKDTree(P)
        idx = np.flatnonzero(alive)
        d2, _ = tree.query(attract[idx])
        alive[idx[d2 < kill]] = False
    P = np.array(nodes)
    parent = np.array(parent)
    children = [[] for _ in range(len(P))]
    for i, p in enumerate(parent):
        if p >= 0:
            children[p].append(i)
    # Pipe model radii, trunk set to the kind's thickness.
    r = np.zeros(len(P))
    for i in range(len(P) - 1, -1, -1):
        r[i] = 1.0 if not children[i] else sum(r[c] ** 2.5 for c in children[i]) ** (1 / 2.5)
    r *= (k["trunk"] * H * (1 + 0.15 * rng.normal())) / r[0]
    r = np.maximum(r, 0.006)
    # Smooth the kinks of the growth along each branch.
    for _ in range(2):
        Q = P.copy()
        for i in range(1, len(P)):
            if len(children[i]) == 1 and parent[i] >= 0:
                Q[i] = 0.5 * P[i] + 0.25 * (P[parent[i]] + P[children[i][0]])
        P = Q
    return P, parent, children, r


def chains(P, parent, children, r):
    """Branches as runs of nodes: a run goes on into its thickest child; the others start runs of their own."""
    out = []
    starts = [0]
    while starts:
        s = starts.pop()
        run = [parent[s]] if parent[s] >= 0 else []
        i = s
        while True:
            run.append(i)
            kids = sorted(children[i], key=lambda c: -r[c])
            if not kids:
                break
            starts.extend(kids[1:])
            i = kids[0]
        out.append(run)
    return out


# ---------------------------------------------------------------- meshes

class Mesh:
    def __init__(self):
        self.pos, self.nor, self.uv, self.col, self.idx = [], [], [], [], []

    def add(self, pos, nor, uv, col, idx):
        base = sum(len(p) for p in self.pos)
        self.pos.append(np.asarray(pos, np.float32)); self.nor.append(np.asarray(nor, np.float32))
        self.uv.append(np.asarray(uv, np.float32)); self.col.append(np.asarray(col, np.float32))
        self.idx.append(np.asarray(idx, np.uint32) + base)

    def arrays(self):
        if not self.pos:
            return None
        return {"position": np.vstack(self.pos), "normal": np.vstack(self.nor), "uv": np.vstack(self.uv),
                "color": np.vstack(self.col), "index": np.concatenate(self.idx)}


def tubes(mesh, P, runs, r, min_r, sides_for, bark_colour, every=1):
    for run in runs:
        if len(run) < 2 or r[run[0]] < min_r:
            continue
        # Thin limbs need fewer rings: keep every `every`th node of a run where it is under 6 cm, and its end.
        if every > 1:
            run = [n for j, n in enumerate(run) if r[n] >= 0.06 or j % every == 0 or j == len(run) - 1]
            if len(run) < 2:
                continue
        sides = sides_for(r[run[0]])
        pts = P[run]
        rad = r[run]
        tang = np.gradient(pts, axis=0)
        tang /= np.maximum(np.linalg.norm(tang, axis=1, keepdims=True), 1e-6)
        ref = np.array([1.0, 0, 0]) if abs(tang[0][0]) < .9 else np.array([0, 0, 1.0])
        n0 = np.cross(tang[0], ref); n0 /= np.linalg.norm(n0)
        ring_pos, ring_nor, ring_uv, ring_col = [], [], [], []
        length = 0.0
        normal = n0
        for j in range(len(pts)):
            if j:
                length += float(np.linalg.norm(pts[j] - pts[j - 1]))
                normal = normal - tang[j] * np.dot(normal, tang[j])
                normal /= max(np.linalg.norm(normal), 1e-6)
            bin_ = np.cross(tang[j], normal)
            rep = max(1, round(2 * math.pi * rad[0] / 0.5))
            for s in range(sides + 1):
                a = 2 * math.pi * s / sides
                v = normal * math.cos(a) + bin_ * math.sin(a)
                ring_pos.append(pts[j] + v * rad[j]); ring_nor.append(v)
                ring_uv.append((s / sides * rep, length / 0.5))
                ring_col.append(bark_colour(pts[j][1]))
        idx = []
        for j in range(len(pts) - 1):
            for s in range(sides):
                a = j * (sides + 1) + s
                b = a + sides + 1
                idx += [a, b, a + 1, a + 1, b, b + 1]
        mesh.add(ring_pos, ring_nor, ring_uv, ring_col, idx)


def cards(mesh, centres, size, aspect, centre, R, ytop, ybase, rng, uv_rect, normal_bias=0.7, flat=False):
    u0, v0, u1, v1 = uv_rect
    for c in centres:
        out = c - centre
        out[1] *= 0.6
        o = out / max(np.linalg.norm(out), 1e-6)
        n = o + rng.normal(0, 0.8, 3)
        if flat:
            n = np.array([0, 1.0, 0]) + rng.normal(0, 0.45, 3)
        n /= max(np.linalg.norm(n), 1e-6)
        a = np.cross(n, rng.normal(0, 1, 3)); a /= max(np.linalg.norm(a), 1e-6)
        b = np.cross(n, a)
        L = size * rng.uniform(0.8, 1.2)
        W = L * aspect
        corners = [c - a * L / 2 - b * W / 2, c + a * L / 2 - b * W / 2, c + a * L / 2 + b * W / 2, c - a * L / 2 + b * W / 2]
        uv = [(u0, v1), (u0, v0), (u1, v0), (u1, v1)]
        depth = min(1.0, float(np.linalg.norm((c - centre) * [1, 0.6, 1])) / max(R, 1e-3))
        shade = (0.64 + 0.36 * depth ** 0.8) * (0.84 + 0.16 * min(1, max(0, (c[1] - ybase) / max(ytop - ybase, 1e-3)))) * 1.08
        tone = shade * (1 + rng.normal(0, 0.06))
        colour = [tone, tone * (1 + rng.normal(0, 0.03)), tone * (1 + rng.normal(0, 0.05)), 1.0]
        nv = normal_bias * o + (1 - normal_bias) * n
        if flat:
            nv = 0.5 * o + 0.5 * np.array([0, 1.0, 0])
        nv /= max(np.linalg.norm(nv), 1e-6)
        # both faces, each lit as the outside of the crown (no back-face flip darkening half the sprays)
        mesh.add(corners + corners, [nv] * 8, uv + uv, [colour] * 8, [0, 1, 2, 0, 2, 3, 4, 6, 5, 4, 7, 6])


def build(kind, aspect, seed):
    k = KINDS[kind]
    H = k["height"]
    D = H * aspect
    P, parent, children, r = grow(kind, H, D, seed)
    runs = chains(P, parent, children, r)
    rng = np.random.default_rng(seed + 1)
    if kind == "pine":
        def bark_colour(y):
            t = min(1, max(0, (y - 0.35 * H) / (0.5 * H)))
            return [0.62 + 0.40 * t, 0.50 + 0.12 * t, 0.42 - 0.05 * t, 1]
    elif kind == "ginkgo":
        def bark_colour(y):
            return [0.70, 0.68, 0.64, 1]
    else:
        def bark_colour(y):
            return [0.78, 0.74, 0.68, 1]
    near_wood, far_wood = Mesh(), Mesh()
    tubes(near_wood, P, runs, r, 0.028, lambda rr: 7 if rr > 0.12 else 5 if rr > 0.05 else 3, bark_colour, every=2)
    tubes(far_wood, P, runs, r, 0.12, lambda rr: 4 if rr > 0.15 else 3, bark_colour, every=3)
    # Leaf sprays at the thin ends of the branches.
    twig = np.flatnonzero((r < 0.03) & (P[:, 1] > k["base"] * H * 0.9))
    if not len(twig):
        twig = np.arange(len(P))
    pick = rng.choice(twig, size=k["cards"], replace=len(twig) < k["cards"])
    centres = P[pick] + rng.normal(0, 0.06 * H ** 0.5, (len(pick), 3))
    leafy = P[twig]
    centre = np.array([leafy[:, 0].mean(), leafy[:, 1].mean(), leafy[:, 2].mean()])
    R = float(np.percentile(np.linalg.norm((leafy - centre) * [1, 0.6, 1], axis=1), 90))
    s = k["sprig"]
    near_leaf, far_leaf = Mesh(), Mesh()
    cards(near_leaf, centres, k["leaf"] * (H / 11) ** 0.5, 0.5, centre, R, P[:, 1].max(), k["base"] * H, rng,
          (s / 4 + 0.002, 0.0, (s + 1) / 4 - 0.002, 1.0))
    # Far: about forty clumps where the sprays are thickest, two crossed cards each.
    m = {"small": 24, "shrub": 14}.get(kind, 40)
    cl = centres[rng.choice(len(centres), m, replace=False)]
    for _ in range(8):
        lab = cKDTree(cl).query(centres)[1]
        cl = np.array([centres[lab == i].mean(axis=0) if (lab == i).any() else cl[i] for i in range(m)])
    qx, qy = s % 2, s // 2
    rect = (qx * 0.5 + 0.004, qy * 0.5 + 0.004, qx * 0.5 + 0.496, qy * 0.5 + 0.496)
    clump = 2.4 * (D / 10) ** 0.8 * (40 / m) ** 0.5
    cards(far_leaf, cl, clump, 1.0, centre, R, P[:, 1].max(), k["base"] * H, rng, rect, normal_bias=0.85, flat=kind == "pine")
    cards(far_leaf, cl + rng.normal(0, 0.2, cl.shape), clump * 0.9, 1.0, centre, R, P[:, 1].max(), k["base"] * H, rng, rect, normal_bias=0.85, flat=kind == "pine")
    inner = centre + (centres[rng.choice(len(centres), 18, replace=False)] - centre) * 0.55
    fill = Mesh()
    cards(fill, inner, clump * 0.85, 1.0, centre, R, P[:, 1].max(), k["base"] * H, rng, rect, normal_bias=0.9)
    fill = fill.arrays()
    fill["color"][:, :3] *= 0.80
    ext = np.vstack([near_leaf.arrays()["position"], near_wood.arrays()["position"]])
    nominal = {"height_m": float(ext[:, 1].max()), "crown_m": float(np.percentile(np.hypot(ext[:, 0], ext[:, 2]), 98) * 2)}
    # Distant: the trunk and the crown as three crossed clumps and a lid, about thirty triangles.
    dist_wood, dist_leaf = Mesh(), Mesh()
    tubes(dist_wood, P, runs[:1], r, 0.0, lambda rr: 3, bark_colour, every=4)
    top, bottom = P[:, 1].max(), k["base"] * H
    mid = np.array([centre[0], (top + bottom) / 2 + 0.05 * H, centre[2]])
    half_w, half_h = R * 1.05, (top - bottom) / 2 * 1.05
    shade = [[0.9, 0.9, 0.9, 1.0]] * 4
    for a in (0.0, math.pi / 3, 2 * math.pi / 3):
        e = np.array([math.cos(a), 0, math.sin(a)])
        quad = [mid - e * half_w - [0, half_h, 0], mid + e * half_w - [0, half_h, 0], mid + e * half_w + [0, half_h, 0], mid - e * half_w + [0, half_h, 0]]
        nrm = np.cross(e, [0, 1.0, 0])
        uv = [(rect[0], rect[3]), (rect[2], rect[3]), (rect[2], rect[1]), (rect[0], rect[1])]
        dist_leaf.add(quad + quad, [nrm * 0.4 + [0, 0.6, 0]] * 4 + [-nrm * 0.4 + [0, 0.6, 0]] * 4, uv + uv, shade * 2,
                      [0, 1, 2, 0, 2, 3, 4, 6, 5, 4, 7, 6])
    lid = [mid + [-half_w, half_h * 0.35, -half_w], mid + [half_w, half_h * 0.35, -half_w], mid + [half_w, half_h * 0.35, half_w], mid + [-half_w, half_h * 0.35, half_w]]
    dist_leaf.add(lid, [[0, 1.0, 0]] * 4, [(rect[0], rect[3]), (rect[2], rect[3]), (rect[2], rect[1]), (rect[0], rect[1])], shade, [0, 2, 1, 0, 3, 2])
    return {"near": {"wood": near_wood.arrays(), "leaf": near_leaf.arrays(), "fill": fill}, "far": {"wood": far_wood.arrays(), "leaf": far_leaf.arrays()},
            "distant": {"wood": dist_wood.arrays(), "leaf": dist_leaf.arrays()},
            "nominal": nominal}


def grass_atlas(size=1024, ss=2):
    """Four clumps of tall grass, 512 by 512 each: green, yellow-green, dry with silver plumes, reeds with brown heads.
    Blades rise from the bottom middle and arch outwards; the picture is the clump seen from the side."""
    q = size // 2
    out = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    looks = [((92, 126, 66), (138, 166, 88), None), ((112, 128, 66), (160, 168, 96), None),
             ((132, 124, 84), (176, 166, 120), (222, 214, 196)), ((84, 110, 60), (130, 146, 84), (122, 92, 62))]
    for k, (dark, light, plume) in enumerate(looks):
        rng = np.random.default_rng(30 + k)
        W = q * ss
        img = Image.new("RGBA", (W, W), (0, 0, 0, 0))
        d = ImageDraw.Draw(img)
        for i in range(230):
            lean = float(np.clip(rng.normal(0, 0.36), -0.85, 0.85))
            top = rng.uniform(0.45, 0.97) * W
            x0 = W / 2 + rng.normal(0, 0.06 * W)
            pts = []
            for j in range(13):
                t = j / 12
                bend = lean * t * t * (0.55 + 0.45 * t)
                pts.append((x0 + bend * W * 0.42, W - t * top + (abs(lean) * t ** 3) * top * 0.35))
            mix = rng.uniform(0, 1)
            col = tuple(int(a + (b - a) * mix + rng.normal(0, 7)) for a, b in zip(dark, light)) + (255,)
            width = max(1, int(rng.uniform(2.2, 4.6) * ss))
            d.line(pts, fill=col, width=width, joint="curve")
            if plume and rng.uniform() < (0.30 if k == 2 else 0.14):
                px, py = pts[-1]
                for _ in range(22 if k == 2 else 12):
                    a = -math.pi / 2 + lean * 0.8 + rng.normal(0, 0.30 if k == 2 else 0.18)
                    L = rng.uniform(0.05, 0.11) * W if k == 2 else rng.uniform(0.025, 0.05) * W
                    pc = tuple(int(c + rng.normal(0, 10)) for c in plume) + (255,)
                    d.line([(px, py), (px + math.cos(a) * L, py + math.sin(a) * L)], fill=pc, width=max(1, ss))
        img = img.resize((q, q), Image.LANCZOS)
        a = np.asarray(img).astype(np.float32)
        from scipy import ndimage
        alpha = a[..., 3]
        idx = ndimage.distance_transform_edt(~(alpha > 8), return_distances=False, return_indices=True)
        rgb = a[..., :3][idx[0], idx[1]]
        out.paste(Image.fromarray(np.dstack([rgb, np.where(alpha > 90, 255, 0)]).astype(np.uint8), "RGBA"), ((k % 2) * q, (k // 2) * q))
    return out


def build_grass(look, aspect, seed):
    """A clump of tall grass: three crossed upright cards near, two far, nothing distant. Darker at the foot."""
    rng = np.random.default_rng(seed)
    H = KINDS["grass"]["height"]
    W = H * aspect
    qx, qy = look % 2, look // 2
    u0, v0, u1, v1 = qx * 0.5 + 0.004, qy * 0.5 + 0.004, qx * 0.5 + 0.496, qy * 0.5 + 0.496

    def crossed(count):
        mesh = Mesh()
        start = rng.uniform(0, math.pi)
        for c in range(count):
            a = start + math.pi * c / count
            e = np.array([math.cos(a), 0.0, math.sin(a)])
            n = np.cross(e, [0, 1.0, 0])
            quad = [-e * W / 2, e * W / 2, e * W / 2 + [0, H, 0], -e * W / 2 + [0, H, 0]]
            uv = [(u0, v1), (u1, v1), (u1, v0), (u0, v0)]
            col = [[0.72, 0.72, 0.72, 1]] * 2 + [[1.08, 1.08, 1.08, 1]] * 2
            up = np.array([0, 1.0, 0])
            lit = [(v / np.linalg.norm(v)).tolist() for v in (n * 0.2 + up * 0.8, -n * 0.2 + up * 0.8)]
            mesh.add(quad + quad, [lit[0]] * 4 + [lit[1]] * 4, uv + uv, col + col,
                     [0, 1, 2, 0, 2, 3, 4, 6, 5, 4, 7, 6])
        return mesh.arrays()
    return {"near": {"leaf": crossed(3)}, "far": {"leaf": crossed(2)}, "distant": {}, "nominal": {"height_m": H, "crown_m": W}}


def atlas(textures):
    """Every picture a tree is drawn with, in one 2048 square (tree_glb.py ATLAS), so one material draws a whole tree:
    leaf sprays top left, far clumps top right, grass bottom left, a patch of bark beside it. What is left over is
    clear, in a leaf green so the small copies of the picture do not darken at the edges."""
    size = 2048
    sheet = Image.new("RGBA", (size, size), (72, 100, 62, 0))
    leaves = Image.open(textures / "leaves.png").convert("RGBA").resize((1024, 1024), Image.LANCZOS)
    clumps = Image.open(textures / "clumps.png").convert("RGBA").resize((1024, 1024), Image.LANCZOS)
    grass = Image.open(textures / "grass.png").convert("RGBA").resize((1024, 1024), Image.LANCZOS)
    bark = Image.open(textures / "bark.jpg").convert("RGBA").resize((512, 512), Image.LANCZOS)
    sheet.paste(leaves, (0, 0)); sheet.paste(clumps, (1024, 0)); sheet.paste(grass, (0, 1024)); sheet.paste(bark, (1024, 1024))
    return sheet


def build_mound(variant, aspect, seed):
    """A lump of forest canopy: three jittered rings of eight and a top, about forty triangles, the far clump picture
    of its look laid over it from above (an opaque material: the picture's bled colour fills its gaps)."""
    rng = np.random.default_rng(seed)
    H = KINDS["mound"]["height"]
    R = H * aspect / 2
    look = KINDS["mound"]["look"][variant]
    qx, qy = look % 2, look // 2
    u0, v0, u1, v1 = qx * 0.5 + 0.02, qy * 0.5 + 0.02, qx * 0.5 + 0.48, qy * 0.5 + 0.48
    seg = 8
    rings = [(0.0, 1.0), (0.42 * H, 0.86), (0.78 * H, 0.52)]
    pts = []
    for y, rr in rings:
        for i in range(seg):
            a = 2 * math.pi * (i + rng.uniform(-.2, .2)) / seg
            r = R * rr * rng.uniform(.86, 1.12)
            pts.append((r * math.cos(a), y + rng.uniform(-.06, .06) * H * (y > 0), r * math.sin(a)))
    pts.append((rng.uniform(-.1, .1) * R, H * rng.uniform(.95, 1.05), rng.uniform(-.1, .1) * R))
    P = np.array(pts, np.float32)
    idx = []
    for k in range(2):
        for i in range(seg):
            a, b = k * seg + i, k * seg + (i + 1) % seg
            c, d = a + seg, b + seg
            idx += [a, c, b, b, c, d]
    top = 3 * seg
    for i in range(seg):
        idx += [2 * seg + i, top, 2 * seg + (i + 1) % seg]
    idx = np.array(idx, np.uint32)
    # Normals from the faces, leaning up so the lumps are lit like a canopy.
    N = np.zeros_like(P)
    for t in idx.reshape(-1, 3):
        n = np.cross(P[t[1]] - P[t[0]], P[t[2]] - P[t[0]])
        N[t] += n
    N = N / np.maximum(np.linalg.norm(N, axis=1, keepdims=True), 1e-6)
    if N[top, 1] < 0:
        N = -N
        idx = idx.reshape(-1, 3)[:, [0, 2, 1]].ravel()
    N = N * 0.7 + np.array([0, 0.3, 0], np.float32)
    N /= np.linalg.norm(N, axis=1, keepdims=True)
    UV = np.stack([u0 + (P[:, 0] / (2 * R * 1.15) + .5) * (u1 - u0), v0 + (P[:, 2] / (2 * R * 1.15) + .5) * (v1 - v0)], axis=1)
    shade = 0.58 + 0.42 * (P[:, 1] / H)
    C = np.stack([shade, shade, shade, np.ones_like(shade)], axis=1)
    arrays = {"position": P, "normal": N.astype(np.float32), "uv": UV.astype(np.float32), "color": C.astype(np.float32), "index": idx.astype(np.uint32)}
    return {"near": {"leaf": arrays}, "far": {"leaf": arrays}, "distant": {"leaf": arrays}, "nominal": {"height_m": H, "crown_m": 2 * R}}


def main(out):
    out = Path(out)
    (out / "textures").mkdir(parents=True, exist_ok=True)
    leaves = leaf_atlas()
    leaves.save(out / "textures/leaves.png", optimize=True)
    clump_atlas(leaves).save(out / "textures/clumps.png", optimize=True)
    bark_picture().save(out / "textures/bark.jpg", quality=88)
    grass_atlas().save(out / "textures/grass.png", optimize=True)
    atlas(out / "textures").save(out / "textures/atlas.png", optimize=True)
    write_kit(out)


def write_kit(out):
    """Regenerate the geometry alone when the shared atlas is already installed."""
    kit = {}
    for kind, k in KINDS.items():
        for v, aspect in enumerate(k["aspect"]):
            if kind == "mound":
                t = build_mound(v, aspect, seed=9500 + v)
                kit[f"{kind}_{v}"] = t
                print(kind, v, "nominal", t["nominal"], "triangles", len(t["far"]["leaf"]["index"]) // 3)
                continue
            if kind == "grass":
                t = build_grass(v, aspect, seed=9000 + v)
                kit[f"{kind}_{v}"] = t
                print(kind, v, "nominal", t["nominal"], "triangles", {lod: (len(t[lod]["leaf"]["index"]) // 3 if t[lod] else 0) for lod in ("near", "far", "distant")})
                continue
            t = build(kind, aspect, seed=1000 * (list(KINDS).index(kind) + 1) + v)
            kit[f"{kind}_{v}"] = t
            tri = {lod: sum(len(t[lod][part]["index"]) // 3 for part in ("wood", "leaf", "fill") if t[lod].get(part) is not None) for lod in ("near", "far", "distant")}
            print(kind, v, "nominal", {a: round(b, 1) for a, b in t["nominal"].items()}, "triangles", tri)
    (out / "kit.pkl").write_bytes(pickle.dumps({"kinds": KINDS, "trees": kit}))


if __name__ == "__main__":
    main(sys.argv[1])
