"""Build the FighterSim air-defence sites (the red side's display models) and register them.

Made here part by part from generic shapes; no third-party 3D model, drawing or texture is
copied, so AeroDT owns the result. They are fictional display models for the game-like MUM-T
demo: no real system is reproduced, and they carry no real unit markings or performance.

    sam_site_a_like     방공기지 A형: a fictional short-range battery. A radar trailer with a
                        wide reflector and a small dish on its turning head in the middle of a
                        cleared pad, four twin-rail launchers on jacked cruciform bases on the
                        diagonals in horseshoe earth banks, cables, a generator truck, a
                        control van and two cargo trucks.
    sam_site_b_like     장거리 방공기지 B형: a fictional long-range site. A dish radar on a
                        concrete base, six long single-rail launchers on a hexagon each with an
                        earth bank behind it, a ring road with spurs, control vans, a generator
                        truck and a transloader.
    sam_battery_c_like  이동식 방공포대 C형: a radar truck with a flat panel antenna, two
                        launcher trucks with three box canisters each on a rear-hinged
                        erector, support vehicles under camouflage nets.
    manpads_team_like   휴대용 방공조: an unmanned portable launcher position: the launch tube
                        on a tripod rest in a sandbagged scrape, a spare tube in its open case,
                        ammunition boxes, a radio set and a net shelter. No figures.

They are drawn as game-style display models with the shared hard-surface kit (ground_kit.py):
bevelled solids, lugged tyres on bolted rims, weathered paint, glass and lamps, stencilled
vehicle numbers, soft ground shadows and ambient occlusion baked into vertex colours. Equipment
that appears more than once (launchers and their rounds, truck chassis) is one mesh drawn by
several nodes, so a site stays small to load; the sites' trucks use a leaner wheel than the
kit's close-up one.

Axes are glTF's: +X front (the site's main facing), +Y up, +Z starboard, metres. The origin is
on the GROUND at the centre of the footprint (y = 0 is the ground the model stands on);
foundations, berms and pads run about 1.5 m below it so a site on a slope does not float.

Parts the map moves (a radar head sweeping, launchers training and elevating, a launcher's
erector, rounds shown while loaded) are nodes of their own, authored at their rest pose,
with the record the map reads in the node's extras (`aerodt_ground_part`) and in the asset's
`ground_parts` (see the MUM-T contract in the module docstring of the map layer).

Validation is read, never invented, exactly as build_mumt_uav_models.py does it: a Khronos
validator report and a browser receipt (check_mumt_threat_models.cjs writes both) count only
when their sha256 is that of the model built.

    python project_support/tools/visual_assets/build_mumt_threat_models.py --out DIR  # only write GLBs
    node   project_support/tools/visual_assets/check_mumt_threat_models.cjs DIR       # validate, render
    python project_support/tools/visual_assets/build_mumt_threat_models.py            # build and register
"""
from __future__ import annotations

import argparse
import hashlib
import json
import math
import sys
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
from aircraft_surfaces import Gltf, fan, grid, unit  # noqa: E402
import ground_kit as K  # noqa: E402

TOOL = 'project_support/tools/visual_assets/build_mumt_threat_models.py'
CATEGORY = 'ground/military'
DEG = math.pi / 180
SKIRT = -1.5       # how far foundations and berms run below the ground
NO_SHADE = ('shadow', 'decal', 'net')
DIRTY = ('paint', 'paint_olive', 'paint_dusty', 'canvas', 'steel', 'tyre')


# ---- rotations ------------------------------------------------------------------------------

def Ry(deg):
    """About +Y: a positive angle turns +X toward -Z."""
    c, s = math.cos(deg * DEG), math.sin(deg * DEG)
    return np.array([[c, 0, s], [0, 1, 0], [-s, 0, c]])


def Rz(deg):
    """About +Z: a positive angle raises the +X end."""
    c, s = math.cos(deg * DEG), math.sin(deg * DEG)
    return np.array([[c, -s, 0], [s, c, 0], [0, 0, 1]])


def Rx(deg):
    c, s = math.cos(deg * DEG), math.sin(deg * DEG)
    return np.array([[1, 0, 0], [0, c, -s], [0, s, c]])


def r3(v):
    return [round(float(x), 4) for x in v]


def yaw_quaternion(deg):
    h = deg * DEG / 2
    return [0.0, math.sin(h), 0.0, math.cos(h)]


def points(parts):
    return np.concatenate([s.P for s in parts.surfaces()]) if parts.surfaces() else np.zeros((0, 3))


# ---- what a build returns -------------------------------------------------------------------

class Part:
    """A node the map moves: `local` is its geometry about its pivot (the node's origin), authored
    at the rest pose; parts with the same `share` are one mesh drawn by several nodes."""

    def __init__(self, node, role, pivot, *, parent=None, group=None, share=None, local=None, **fields):
        self.node, self.role, self.parent, self.group = node, role, parent, group
        self.pivot = np.asarray(pivot, float)
        self.share = share
        self.local = local if local is not None else K.Parts()
        self.fields = fields

    def record(self):
        rec = {'node': self.node, 'role': self.role, 'parent': self.parent, 'group': self.group, 'at': r3(self.pivot)}
        for k, v in self.fields.items():
            rec[k] = r3(v) if isinstance(v, (list, tuple, np.ndarray)) else v
        return rec


class Site:
    """The ground works and loose props (one mesh, model space), equipment drawn as instances of
    shared meshes (`put`), and the parts the map moves."""

    def __init__(self, name):
        self.name = name
        self.ground = K.Parts()
        self.kinds = {}
        self.places = []
        self.parts = []

    def put(self, key, parts, at=(0.0, 0.0, 0.0), yaw=0.0):
        self.kinds.setdefault(key, parts)
        self.places.append((key, np.asarray(at, float), float(yaw)))

    def decal(self, parts, at=(0.0, 0.0, 0.0), yaw=0.0):
        """Per-vehicle markings, which shared meshes cannot carry, laid on in model space."""
        self.ground.merge(parts.moved(Ry(yaw), at))


_MADE = {}


def made(key, make):
    """Each piece of equipment is made, and shaded, once per run, whichever site asks first."""
    if key not in _MADE:
        _MADE[key] = make()
    return _MADE[key]


def shade(*groups, against=(), texel=0.03, grime=0.45, reach=1.6):
    """Dirt thrown up low on painted parts, then ambient occlusion baked over the groups
    together (with `against` hiding sky from them but left as it is)."""
    targets = [s for P in groups for k, v in P.items() if k not in NO_SHADE for s in v]
    others = [s for P in (against if isinstance(against, (list, tuple)) else [against])
              for k, v in P.items() if k not in NO_SHADE for s in v]
    if grime:
        K.grime([s for P in groups for k, v in P.items() if k in DIRTY for s in v], height=0.9, amount=grime)
    K.bake_ao(targets, targets + others if others else None, texel=texel, ground=0.0, reach=reach)


# ---- materials ------------------------------------------------------------------------------

def missile_tile(seed, size=256, metres=2.0):
    """The off-white finish of a round: faint mottling, rain marks and dust."""
    t = K.Tile(size, (0.73, 0.74, 0.71), rough=0.5, seed=seed, metres=metres)
    t.color *= (1 + 0.025 * t.field(0.4, octaves=3))[..., None]
    t.layer(K.smoothstep(1.0, 2.2, t.field(0.03, aspect=10, octaves=2)) * 0.25, (0.5, 0.49, 0.44), rough=0.6)
    t.layer(np.clip(0.06 + 0.06 * t.field(0.5, octaves=2), 0, 1), (0.6, 0.57, 0.5), rough=0.7)
    t.height += 0.05 * t.field(0.006)
    return t.images()


def reflector_tile(seed, size=256, metres=2.0):
    """An antenna reflector: light grey-green paint over a fine panel grid, weathered."""
    t = K.Tile(size, (0.52, 0.55, 0.48), rough=0.55, metal=0.25, seed=seed, metres=metres)
    t.color *= (1 + 0.04 * t.field(0.5, octaves=3))[..., None]
    grid_lines = np.maximum(t.lines(size // 16, 'x', 0.7), t.lines(size // 16, 'y', 0.7))
    t.layer(grid_lines * 0.35, (0.38, 0.4, 0.35), height=-0.5)
    t.layer(K.smoothstep(1.0, 2.2, t.field(0.03, aspect=10, octaves=2)) * 0.3, (0.32, 0.33, 0.29), rough=0.65)
    t.layer(np.clip(0.08 + 0.08 * t.field(0.4, octaves=2), 0, 1), (0.55, 0.52, 0.44), rough=0.8, metal=0.0)
    return t.images()


def array_tile(seed, size=512, cols=28, rows=21):
    """The face of a flat panel antenna (the whole image covers the panel): a lattice of
    elements under a weathered skin, a darker border."""
    t = K.Tile(size, (0.25, 0.28, 0.21), rough=0.62, seed=seed, metres=1.0)
    yy, xx = np.mgrid[0:size, 0:size] + 0.5
    fx, fy = (xx / size * cols) % 1.0, (yy / size * rows) % 1.0
    cell = K.smoothstep(0.42, 0.34, np.maximum(np.abs(fx - 0.5), np.abs(fy - 0.5)))
    t.layer(cell * 0.7, (0.31, 0.34, 0.27), height=0.5)
    t.layer((1 - cell) * 0.5, (0.18, 0.2, 0.15), height=-0.3)
    edge = np.minimum(np.minimum(xx, size - xx), np.minimum(yy, size - yy))
    t.layer(K.smoothstep(14, 8, edge), (0.2, 0.22, 0.17), rough=0.7)
    t.layer(K.smoothstep(1.0, 2.2, t.field(0.03, aspect=12, octaves=2)) * 0.3, (0.16, 0.17, 0.13))
    t.layer(np.clip(0.06 + 0.06 * t.field(0.3, octaves=2), 0, 1), (0.45, 0.43, 0.36), rough=0.8)
    return t.images(normal_strength=0.7)


_MATS = {}


def materials():
    """The kit's materials at the sizes a site needs (512-pixel paint, 256 for small parts), and
    this tool's own: rounds, reflectors, the panel antenna's face."""
    if _MATS:
        return _MATS

    def textured(name, tile, images, **extra):
        K.TILE[name] = tile
        _MATS[name] = dict(color=(1.0, 1.0, 1.0), metallic=1.0, roughness=1.0, textures=images, **extra)

    def plain(name, colour, rough=0.6, metal=0.0, **extra):
        _MATS[name] = dict(color=colour, roughness=rough, metallic=metal, **extra)

    textured('paint', 4.0, K.paint_tile(21, 'woodland', size=512))
    textured('paint_olive', 4.0, K.paint_tile(22, 'olive', size=512))
    textured('paint_dusty', 4.0, K.paint_tile(23, 'woodland', dust=0.3, size=512))
    textured('steel', 1.5, K.steel_tile(24, size=256))
    textured('tyre', 1.2, K.tyre_tile(26, size=256))
    textured('canvas', 2.0, K.canvas_tile(27, size=256))
    textured('concrete', 4.0, K.concrete_tile(28, size=512))
    textured('soil', 8.0, K.ground_tile(29, grass=0.0, size=512))
    textured('grass', 8.0, K.ground_tile(30, grass=0.65, size=512))
    textured('sandbag', 1.2, K.sandbag_tile(31, size=256))
    textured('wood', 1.2, K.wood_tile(32, size=256))
    textured('missile', 2.0, missile_tile(35))
    textured('dish', 2.0, reflector_tile(36), double=True)
    textured('array', 1.0, array_tile(37))
    _MATS['net'] = dict(color=(1.0, 1.0, 1.0), roughness=0.95, metallic=0.0, double=True, mask=0.5,
                        textures={'base': K.net_tile(34)})
    K.TILE['net'] = 2.0
    _MATS['decal'] = dict(color=(1.0, 1.0, 1.0), roughness=0.8, metallic=0.0, mask=0.5,
                          textures={'base': K._stencil_atlas()})
    _MATS['shadow'] = dict(color=(1.0, 1.0, 1.0), roughness=1.0, metallic=0.0, blend=True,
                           textures={'base': K._shadow_image()})
    plain('glass', (0.05, 0.065, 0.075), 0.06)
    plain('lamp', (0.86, 0.86, 0.82), 0.08)
    plain('lamp_red', (0.55, 0.04, 0.03), 0.15)
    plain('lamp_amber', (0.85, 0.45, 0.05), 0.15)
    plain('black', (0.03, 0.03, 0.03), 0.75)
    plain('chrome', (0.78, 0.78, 0.76), 0.18, 0.9)
    plain('antenna', (0.16, 0.16, 0.15), 0.45, 0.5)
    plain('cable', (0.04, 0.04, 0.04), 0.55)
    plain('band', (0.62, 0.5, 0.18), 0.5)
    return _MATS


# ---- ground works -------------------------------------------------------------------------

def pad(R, seed, material='soil', y=0.05, seg=56, wobble=0.12, centre=(0, 0)):
    """A cleared, levelled pad with a ragged edge and a skirt down into the ground."""
    rng = np.random.default_rng(seed)
    th = np.linspace(0, 2 * math.pi, seg, endpoint=False)
    k = np.arange(1, 6)
    amp = rng.normal(0, 1, 5) * wobble / k
    ph = rng.random(5) * 2 * math.pi
    rr = R * (1 + np.sum(amp[:, None] * np.cos(k[:, None] * th[None] + ph[:, None]), 0))
    cx, cz = centre
    ring = np.stack([cx + rr * np.cos(th), np.full(seg, y), cz + rr * np.sin(th)], 1)
    out = K.Parts().add(material, fan(ring, (0, 1, 0), ring[:, [0, 2]], centre=np.array([cx, y, cz])))
    low = ring.copy()
    low[:, 1] = SKIRT
    low[:, [0, 2]] = np.array([cx, cz]) + (ring[:, [0, 2]] - np.array([cx, cz])) * (1 + 2.0 / R)
    run = np.r_[0.0, np.cumsum(np.linalg.norm(np.diff(np.vstack([ring, ring[:1]])[:, [0, 2]], axis=0), axis=1))]
    UV = np.stack(np.meshgrid([0.0, 2.6], run, indexing='ij'), -1)
    out.add(material, grid(np.array([ring, low]), UV, wrap=True, outward=lambda P_: P_ - np.array([cx, 5.0, cz])))
    return out


def pad_rect(cx, cz, L, W, seed):
    """A worn earth hardstand under a vehicle."""
    rng = np.random.default_rng(seed)
    n = 20
    th = np.linspace(0, 2 * math.pi, n, endpoint=False)
    rr = 1 / np.maximum(np.abs(np.cos(th)) / (L / 2), np.abs(np.sin(th)) / (W / 2)) * (1 + rng.normal(0, 0.03, n))
    ring = np.stack([cx + rr * np.cos(th), np.full(n, 0.04), cz + rr * np.sin(th)], 1)
    out = K.Parts().add('soil', fan(ring, (0, 1, 0), ring[:, [0, 2]], centre=np.array([cx, 0.04, cz])))
    low = ring.copy()
    low[:, 1] = SKIRT
    low[:, [0, 2]] = np.array([cx, cz]) + (ring[:, [0, 2]] - np.array([cx, cz])) * 1.2
    run = np.r_[0.0, np.cumsum(np.linalg.norm(np.diff(np.vstack([ring, ring[:1]])[:, [0, 2]], axis=0), axis=1))]
    UV = np.stack(np.meshgrid([0.0, 2.0], run, indexing='ij'), -1)
    out.add('soil', grid(np.array([ring, low]), UV, wrap=True, outward=lambda P_: P_ - np.array([cx, 5.0, cz])))
    return out


def band(points_xz, width, y=0.07, material='soil'):
    """A flat strip along a polyline (a road or track) with a short skirt."""
    pts = np.asarray(points_xz, float)
    d = np.gradient(pts, axis=0)
    n = unit(np.stack([-d[:, 1], d[:, 0]], 1))
    L = np.r_[0, np.cumsum(np.linalg.norm(np.diff(pts, axis=0), axis=1))]
    offs = np.array([-width / 2 - 1.2, -width / 2, width / 2, width / 2 + 1.2])
    rows = []
    for off, yy in zip(offs, (SKIRT, y, y, SKIRT)):
        q = pts + n * off
        rows.append(np.stack([q[:, 0], np.full(len(q), yy), q[:, 1]], 1))
    UV = np.stack(np.meshgrid(L, offs, indexing='ij'), -1)
    return K.Parts().add(material, grid(np.stack(rows, 1), UV, outward=(0, 1, 0)))


def berm(centre, r_in, r_out, height, a_mid, arc, seed, n_a=36, n_p=11):
    """A horseshoe revetment: a grassed earth bank round `centre`, open on the side away from
    `a_mid` (degrees, measured from +X toward +Z) where its ends ramp down."""
    rng = np.random.default_rng(seed)
    cx, cz = centre
    ang = np.radians(a_mid + np.linspace(-arc / 2, arc / 2, n_a))
    t = np.linspace(0, 1, n_p)
    w = r_out - r_in
    taper_n = max(3, n_a // 6)
    taper = np.ones(n_a)
    ramp = np.linspace(0.0, 1.0, taper_n) ** 0.7
    taper[:taper_n] = ramp
    taper[-taper_n:] = ramp[::-1]
    lump = 1 + 0.07 * np.sin(np.arange(n_a) * 1.7 + rng.random() * 6) + 0.04 * rng.normal(0, 1, n_a)
    P = np.empty((n_a, n_p + 2, 3))
    for i, a in enumerate(ang):
        ca, sa = math.cos(a), math.sin(a)
        h = height * taper[i] * lump[i]
        rmid = r_in + w * 0.45
        half = w / 2 * (0.55 + 0.45 * taper[i])
        rows = [(r_in - 0.6, SKIRT)]
        for tt in t:
            rows.append((rmid + (tt * 2 - 1) * half, h * math.sin(math.pi * tt) ** 0.85 + 0.03))
        rows.append((r_in + w + 0.6, SKIRT))
        for j, (r, y) in enumerate(rows):
            P[i, j] = (cx + r * ca, y, cz + r * sa)
    return K.Parts().add('grass', grid(P, P[..., [0, 2]], outward=(0, 1, 0)))


def cable(a, b, seed, y=0.06, n=9, r=0.025):
    """A cable lying on the ground from a to b, a little slack."""
    rng = np.random.default_rng(seed)
    a, b = np.asarray(a, float), np.asarray(b, float)
    t = np.linspace(0, 1, n)
    side = unit(np.cross(b - a, (0, 1, 0)))
    wig = np.sin(t * math.pi * (1 + rng.integers(1, 3))) * rng.uniform(0.3, 1.2)
    pts = a[None] + (b - a)[None] * t[:, None] + side[None] * wig[:, None]
    pts[:, 1] = y
    return K.Parts().add('cable', K.tube(pts, r, sides=5))


def drape_net(centre, size, top, *, foot, yaw=0.0, seed=0, step=0.35):
    """A camouflage net thrown over a vehicle: level at `top` over its footprint `foot`
    (length, width), sloping to the ground at the net's edges, propped at the footprint's
    corners by poles with spreaders."""
    rng = np.random.default_rng(seed)
    lx, lz = size
    fx, fz = foot
    nx, nz = max(8, int(round(lx / step))), max(8, int(round(lz / step)))
    X, Z = np.meshgrid(np.linspace(-lx / 2, lx / 2, nx + 1), np.linspace(-lz / 2, lz / 2, nz + 1), indexing='ij')
    beyond = np.hypot(np.maximum(np.abs(X) - fx / 2, 0.0), np.maximum(np.abs(Z) - fz / 2, 0.0))
    span = max(0.5, min((lx - fx) / 2, (lz - fz) / 2))
    H = top * np.clip(1.0 - beyond / span, 0.0, 1.0) ** 0.8
    H = H + rng.normal(0.0, 0.05, H.shape) * (H > 0.4)
    H[0, :] = H[-1, :] = H[:, 0] = H[:, -1] = 0.03
    H = np.maximum(H, 0.03)
    P = np.stack([X, H, Z], -1)
    N = unit(np.cross(np.gradient(P, axis=1), np.gradient(P, axis=0)))
    N[N[..., 1] < 0] *= -1
    du = np.r_['0,2', np.zeros((1, P.shape[1])), np.linalg.norm(np.diff(P, axis=0), axis=-1)].cumsum(0)
    dv = np.r_['1,2', np.zeros((P.shape[0], 1)), np.linalg.norm(np.diff(P, axis=1), axis=-1)].cumsum(1)
    R = Ry(yaw)
    c = np.asarray(centre, float)
    out = K.Parts().add('net', K.sheet(P @ R.T + c, N @ R.T, np.stack([du, dv], -1)))
    for sx in (-1, 1):
        for sz in (-1, 1):
            px, pz = sx * (fx / 2 + 0.3), sz * (fz / 2 + 0.3)
            i = int(round((px + lx / 2) / lx * nx))
            j = int(round((pz + lz / 2) / lz * nz))
            h = float(H[i, j]) - 0.04
            base = c + R @ np.array([px, 0.0, pz])
            out.add('wood', K.cylinder(base, base + (0.0, h, 0.0), 0.03, seg=6))
            out.add('wood', K.cylinder(base + (0.0, h - 0.03, 0.0), base + (0.0, h + 0.01, 0.0), 0.14, seg=8))
    return out


# ---- wheels and vehicles --------------------------------------------------------------------

def lean_wheel(R, W, *, rim=0.55, seg=16, lugs=14, nuts=6, tyre='tyre', disc='paint_dusty', metal='steel',
               valve=False):
    """The kit's lugged wheel drawn with fewer facets, lugs and nuts: a site carries a dozen
    trucks. Same frame as K.wheel (turning about +Z, outer face toward +Z)."""
    P = K.Parts()
    rr = rim * R
    A = W / 2
    rc, B = (R + rr) / 2, (R - rr) / 2
    ts = np.linspace(math.radians(245), math.radians(-65), 15)
    ca, sa = np.cos(ts), np.sin(ts)
    a = A * np.sign(ca) * np.abs(ca) ** 0.4
    rad = rc + B * np.sign(sa) * np.abs(sa) ** 0.4
    P.add(tyre, K.revolve(np.stack([a, rad], 1), axis=(0, 0, 1), seg=seg, hard=[], orient=False))
    circ = K.TAU * R / lugs
    H = 0.06 * R
    lug = K.rbox((-0.25 * circ, -H / 2, -0.18 * W), (0.25 * circ, H / 2, 0.18 * W), 0.0)
    for row, side in enumerate((-1.0, 1.0)):
        yaw = K.ry(side * 0.4)
        for k in range(lugs):
            th = K.TAU * (k + 0.5 * row) / lugs
            radial = np.array([math.cos(th), math.sin(th), 0.0])
            tang = np.array([-math.sin(th), math.cos(th), 0.0])
            Rm = np.stack([tang, radial, [0.0, 0.0, 1.0]], 1) @ yaw
            P.add(tyre, K.moved(lug, Rm, radial * (R + 0.18 * H) + np.array([0.0, 0.0, side * 0.21 * W])))
    w = W
    face = [(0.37 * w, 1.02 * rr), (0.42 * w, 0.99 * rr), (0.41 * w, 0.92 * rr), (0.30 * w, 0.86 * rr),
            (0.27 * w, 0.66 * rr), (0.29 * w, 0.50 * rr), (0.31 * w, 0.40 * rr), (0.46 * w, 0.37 * rr),
            (0.52 * w, 0.30 * rr), (0.53 * w, 0.12 * rr), (0.53 * w, 0.0)]
    P.add(disc, K.revolve(face, axis=(0, 0, 1), seg=seg, hard=[1, 2, 3, 6, 7], orient=False))
    P.add(disc, K.revolve([(-0.41 * w, 0.0), (-0.41 * w, 0.93 * rr), (0.41 * w, 0.93 * rr)], axis=(0, 0, 1),
                          seg=seg, hard=[1], orient=False))
    rn, hn = 0.05 * rr, 0.045 * rr
    for k in range(nuts):
        th = K.TAU * k / nuts
        c = np.array([0.58 * rr * math.cos(th), 0.58 * rr * math.sin(th), 0.27 * w])
        P.add(metal, K.revolve([(0.0, 0.0), (0.0, rn), (hn, rn), (hn, 0.0)], origin=c, axis=(0, 0, 1), seg=6,
                               hard=[1, 2], orient=False))
    P.add(metal, K.revolve([(0.0, 0.0), (0.0, 0.2 * rr), (0.035 * w + 0.01, 0.16 * rr), (0.05 * w + 0.01, 0.0)],
                           origin=(0, 0, 0.53 * w), axis=(0, 0, 1), seg=10, hard=[1], orient=False))
    return P


class lean_wheels:
    """While the kit makes a truck for a site, its wheel is the lean one."""

    def __enter__(self):
        self.kit_wheel = K.wheel
        K.wheel = lean_wheel
        return self

    def __exit__(self, *exc):
        K.wheel = self.kit_wheel
        return False


def wheel_at(R, W, at, side, **kw):
    """A lean wheel standing at `at` with its outer face toward +Z (side +1) or -Z (side -1)."""
    return lean_wheel(R, W, **kw).moved(None if side > 0 else K.MIRROR_Z, at)


def jack(x, z, y_top, *, reach_from=None, material='paint_dusty'):
    """A screw jack let down to the ground at (x, z), its housing hung from y_top, an arm back to
    the frame at z = reach_from if given."""
    P = K.Parts()
    if reach_from is not None:
        z0, z1 = sorted((reach_from, z))
        P.add(material, K.rbox((x - 0.07, y_top - 0.12, z0), (x + 0.07, y_top, z1), 0.012))
    P.add(material, K.cylinder((x, y_top, z), (x, 0.36, z), 0.07, seg=10, bevel=0.01))
    P.add('steel', K.cylinder((x, 0.38, z), (x, 0.06, z), 0.04, seg=8))
    P.add('steel', K.revolve([(0.0, 0.0), (0.0, 0.2), (0.04, 0.18), (0.06, 0.0)], origin=(x, 0.0, z), axis=(0, 1, 0),
                             seg=12, hard=[1, 2], orient=False))
    return P


def numbers(text, *, cab='bonnet', xf=2.55, shelter=None):
    """Stencilled numbers where the kit truck puts them (both cab doors; and both sides of a
    shelter body (x0, y1, half) if given), in the vehicle's frame. Shared truck meshes carry
    none: each vehicle's own go on as decals."""
    P = K.Parts()
    yb = 2 * 0.56 * 0.93 + 0.07
    cab_back = xf - 1.82 if cab == 'bonnet' else xf - 0.95
    x = cab_back + (0.75 if cab == 'bonnet' else 0.95)
    for s in (-1.0, 1.0):
        P.merge(K.stencil(text, (x, yb + 0.42, s * (1.13 + 0.006)), (0, 0, s), height=0.2))
        if shelter:
            x0, y1, half = shelter
            P.merge(K.stencil(text, (x0 + 0.6, y1 - 0.4, s * (half + 0.015)), (0, 0, s), height=0.24))
    return P


def chassis_bonnet():
    """The six-wheeled bonneted truck the vans, generators and cargo trucks are built on."""
    def make():
        with lean_wheels():
            P, info = K.truck(seg=16)
        P.merge(K.ground_shadow((-0.3, 0, 0), 8.2, 2.7, y=0.06))
        shade(P)
        return P, info
    return made('chassis_bonnet', make)


def chassis_cab6():
    """The six-wheeled forward-control truck under site C's radar and launchers."""
    def make():
        with lean_wheels():
            P, info = K.truck(cab='cabover', axles=(3.8, -2.2, -3.6), rear=-5.1, spare=False, seg=16)
        P.merge(K.ground_shadow((-0.2, 0, 0), 10.2, 2.7, y=0.06))
        shade(P)
        return P, info
    return made('chassis_cab6', make)


def body_van():
    """A shelter body with its door, step, air conditioner and a whip antenna."""
    def make():
        chassis, info = chassis_bonnet()
        x0, x1, y = info['body_x0'] + 0.05, info['body_x1'], info['deck_y']
        P = K.shelter(x0, x1, y, y + 2.15, 1.18)
        xa = x1 - 0.6
        P.add('paint', K.cylinder((xa, y + 2.15, 0.95), (xa, y + 2.28, 0.95), 0.06, seg=10, bevel=0.01))
        P.add('antenna', K.tube([(xa, y + 2.28, 0.95), (xa - 0.04, y + 5.0, 0.96)], 0.008, sides=5))
        shade(P, against=chassis)
        return P
    return made('body_van', make)


def body_generator():
    """An enclosed power unit: louvred side doors, a radiator grille at the back, a silencer and
    stack on the roof, a cable reel."""
    def make():
        chassis, info = chassis_bonnet()
        x0, x1, y = info['body_x0'] + 0.08, info['body_x1'], info['deck_y']
        top = y + 1.75
        P = K.Parts()
        P.add('paint_dusty', K.rbox((x0 + 0.05, y, -1.0), (x1 - 0.05, y + 0.1, 1.0), 0.01))
        P.add('paint', K.rbox((x0, y + 0.1, -1.12), (x1, top, 1.12), 0.05, seg=2, step=0.6))
        for s in (-1.0, 1.0):
            z = s * 1.12
            for k in range(3):
                xc = x0 + (x1 - x0) * (k + 0.5) / 3
                P.add('black', K.block((xc, y + 0.98, z + s * 0.004), (0.72, 0.86, 0.012)))
                for j in range(8):
                    P.add('paint', K.block((xc, y + 0.6 + j * 0.105, z + s * 0.016), (0.72, 0.012, 0.04), 0.004,
                                           R=Rx(s * 35.0)))
                frame = [(xc - 0.42, y + 0.45, z), (xc + 0.42, y + 0.45, z), (xc + 0.42, y + 1.5, z),
                         (xc - 0.42, y + 1.5, z), (xc - 0.42, y + 0.45, z)]
                P.merge(K.stripe(frame, (0, 0, s), 0.012))
                P.merge(K.handle((xc + 0.3, y + 0.92, z), (xc + 0.3, y + 1.08, z), (0, 0, s), stand=0.03, r=0.009))
        P.add('black', K.block((x0 - 0.004, y + 1.0, 0.0), (0.012, 1.0, 1.5)))
        for j in range(9):
            P.add('paint', K.block((x0 - 0.014, y + 0.57 + j * 0.105, 0.0), (0.03, 0.012, 1.5), 0.004, R=Rz(-30.0)))
        xs = x1 - 0.55
        P.add('steel', K.cylinder((x0 + 0.6, top + 0.2, 0.55), (xs - 0.15, top + 0.2, 0.55), 0.15, seg=14, bevel=0.03))
        for x in (x0 + 0.8, xs - 0.4):
            P.add('steel', K.rbox((x - 0.04, top, 0.42), (x + 0.04, top + 0.1, 0.68), 0.008))
        P.add('steel', K.tube(K.fillet_path([(xs - 0.15, top + 0.2, 0.55), (xs, top + 0.2, 0.55), (xs, top + 0.8, 0.55)],
                                            0.1, 3), 0.06, sides=10))
        P.add('black', K.cylinder((xs + 0.02, top + 0.8, 0.55), (xs + 0.1, top + 0.86, 0.55), 0.075, seg=10))
        for x in (x0 + 0.15, x1 - 0.15):
            for z in (-0.95, 0.95):
                P.add('steel', K.tube(K.fillet_path([(x - 0.06, top, z), (x - 0.06, top + 0.07, z), (x + 0.06, top + 0.07, z),
                                                     (x + 0.06, top, z)], 0.03, 2), 0.012, sides=5))
        reel = (x0 - 0.22, y + 1.15, 0.6)
        P.add('steel', K.revolve([(-0.2, 0.0), (-0.2, 0.32), (-0.17, 0.32), (-0.17, 0.16), (0.17, 0.16), (0.17, 0.32),
                                  (0.2, 0.32), (0.2, 0.0)], origin=reel, axis=(0, 0, 1), seg=18, hard=[1, 2, 3, 4, 5, 6],
                                 orient=False))
        P.add('cable', K.revolve([(-0.16, 0.17), (-0.16, 0.27), (0.16, 0.27), (0.16, 0.17)], origin=reel, axis=(0, 0, 1),
                                 seg=18, hard=[1, 2], orient=False))
        P.add('paint', K.rbox((x0 - 0.06, y + 0.8, 0.38), (x0, y + 1.5, 0.82), 0.01))
        P.add('cable', K.tube(K.fillet_path([(reel[0], reel[1] - 0.25, 0.6), (x0 - 0.3, 0.4, 0.75), (x0 - 0.6, 0.05, 1.1),
                                             (x0 - 1.6, 0.05, 1.6)], 0.15, 3), 0.02, sides=5))
        shade(P, against=chassis)
        return P
    return made('body_generator', make)


def body_cargo():
    """A dropside cargo bed under a canvas tilt on hoops."""
    def make():
        chassis, info = chassis_bonnet()
        x0, x1, y = info['body_x0'] + 0.05, info['body_x1'], info['deck_y']
        hw = 1.18
        P = K.Parts()
        P.add('paint', K.rbox((x0, y, -hw), (x1, y + 0.12, hw), 0.02, step=0.8))
        yb = y + 0.12
        for s in (-1.0, 1.0):
            P.add('paint', K.rbox((x0, yb, s * hw - 0.035), (x1, yb + 0.55, s * hw + 0.035), 0.012, step=0.8))
            for x in np.linspace(x0 + 0.12, x1 - 0.12, 5):
                P.add('paint', K.rbox((x - 0.045, yb - 0.1, s * hw - 0.04), (x + 0.045, yb + 0.56, s * hw + s * 0.06), 0.01))
            for h in (0.18, 0.37):
                P.merge(K.stripe([(x0 + 0.04, yb + h, s * (hw + 0.036)), (x1 - 0.04, yb + h, s * (hw + 0.036))], (0, 0, s),
                                 0.008))
            for x in np.linspace(x0 + 0.5, x1 - 0.5, 4):
                P.merge(K.hinge((x, yb - 0.02, s * (hw + 0.045)), (1, 0, 0), 0.12, 0.016, material='paint'))
        P.add('paint', K.rbox((x1 - 0.07, yb, -hw), (x1, yb + 0.85, hw), 0.012))
        P.add('paint', K.rbox((x0, yb, -hw), (x0 + 0.07, yb + 0.55, hw), 0.012))
        for z in (-0.6, 0.6):
            P.merge(K.hinge((x0 + 0.02, yb, z), (0, 0, 1), 0.16, 0.018, material='paint'))
        arch = [(-hw - 0.012, yb + 0.25)]
        for t in np.linspace(math.pi, 0.0, 15):
            arch.append((hw * 1.01 * math.cos(t), yb + 0.52 + 0.82 * math.sin(t) ** 0.55))
        arch.append((hw + 0.012, yb + 0.25))
        P.add('canvas', K.rloft([(x0 - 0.03, arch), (x1 + 0.02, arch)], 0.03, seg=1, smooth_deg=25.0))
        for x in np.linspace(x0 + 0.4, x1 - 0.3, 4):
            hoop = [(x, yb + 0.52 + 0.83 * math.sin(t) ** 0.55 + 0.012 * math.sin(t), hw * 1.02 * math.cos(t))
                    for t in np.linspace(math.pi, 0.0, 15)]
            P.add('canvas', K.tube(hoop, 0.018, sides=6))
        for s in (-1.0, 1.0):
            P.merge(K.stripe([(x0, yb + 0.5, s * (hw + 0.02)), (x1, yb + 0.5, s * (hw + 0.02))], (0, 0, s), 0.02,
                             material='cable'))
        shade(P, against=chassis)
        return P
    return made('body_cargo', make)


def van_at(site, at, yaw, number):
    chassis, info = chassis_bonnet()
    site.put('chassis_bonnet', chassis, at, yaw)
    site.put('body_van', body_van(), at, yaw)
    site.decal(numbers(number, shelter=(info['body_x0'] + 0.05, info['deck_y'] + 2.15, 1.18)), at, yaw)


def generator_at(site, at, yaw, number):
    chassis, _ = chassis_bonnet()
    site.put('chassis_bonnet', chassis, at, yaw)
    site.put('body_generator', body_generator(), at, yaw)
    site.decal(numbers(number), at, yaw)


def cargo_at(site, at, yaw, number):
    chassis, _ = chassis_bonnet()
    site.put('chassis_bonnet', chassis, at, yaw)
    site.put('body_cargo', body_cargo(), at, yaw)
    site.decal(numbers(number), at, yaw)


# ---- reflectors -----------------------------------------------------------------------------

def trough(length, h, depth, *, n=13, ribs=5):
    """A parabolic-cylinder reflector in its own frame: the vertex line on the Z axis, the
    concave side toward +X, `h` up and down from the axis, `depth` deep at the rims; end plates,
    back ribs and a spine behind it, the feed bar on the focal line held by four stays."""
    P = K.Parts()
    t = np.linspace(-1.0, 1.0, n)
    y, x = h * t, depth * t * t
    zs = np.array([-length / 2, length / 2])
    G = np.empty((2, n, 3))
    G[..., 0], G[..., 1], G[..., 2] = x[None], y[None], zs[:, None]
    N = np.zeros_like(G)
    N[..., 0] = 1.0
    N[..., 1] = (-2 * depth * y / (h * h))[None]
    arc = np.r_[0.0, np.cumsum(np.hypot(np.diff(x), np.diff(y)))]
    UV = np.stack(np.broadcast_arrays(zs[:, None], arc[None, :]), -1)
    P.add('dish', K.sheet(G, N, UV))
    profile = list(zip(x, y))
    for z in (-length / 2, length / 2):
        P.add('paint_olive', K.rslab(profile, z - 0.015, z + 0.015, 0.005, smooth_deg=25.0))
    back = [(-0.16, -h * 0.8), (-0.16, h * 0.8)]
    rib = [(xi - 0.004, yi) for xi, yi in zip(x[::-1], y[::-1])] + back
    for z in np.linspace(-length / 2 + 0.35, length / 2 - 0.35, ribs):
        P.add('paint_olive', K.rslab(rib, z - 0.012, z + 0.012, 0.004, smooth_deg=25.0))
    P.add('paint_olive', K.rbox((-0.32, -0.1, -length / 2 + 0.2), (-0.16, 0.1, length / 2 - 0.2), 0.02))
    f = h * h / (4 * depth)
    P.add('paint_olive', K.rbox((f - 0.05, -0.045, -length / 2 + 0.25), (f + 0.05, 0.045, length / 2 - 0.25), 0.012))
    for z in (-length / 2 + 0.45, length / 2 - 0.45):
        for sy in (-1.0, 1.0):
            P.add('steel', K.tube([(depth - 0.02, sy * h * 0.97, z), (f, sy * 0.04, z)], 0.016, sides=6))
    return P


def dish(D, depth, *, seg=32, rings=8, ribs=8):
    """A parabolic dish in its own frame: the vertex at the origin, opening toward +X; a rolled
    rim, radial ribs and a hub behind it, the feed horn at the focus on four struts."""
    P = K.Parts()
    R = D / 2
    rr = R * np.linspace(0.0, 1.0, rings + 1) ** 0.85
    P.add('dish', K.revolve([(depth * (r / R) ** 2, r) for r in rr[::-1]], axis=(1, 0, 0), seg=seg, hard=[],
                            orient=False))
    P.add('dish', K.revolve([(depth - 0.02 * D, R), (depth + 0.008 * D, R + 0.012 * D), (depth + 0.018 * D, R + 0.004 * D)],
                            axis=(1, 0, 0), seg=seg, hard=[], orient=False))
    rib_r = np.linspace(0.12 * R, R, 7)
    outline = [(depth * (r / R) ** 2 - 0.004, r) for r in rib_r] + \
              [(depth * (r / R) ** 2 - (0.03 * D + 0.07 * D * (1 - r / R)), r) for r in rib_r[::-1]]
    for k in range(ribs):
        th = 2 * math.pi * (k + 0.5) / ribs
        e = np.array([0.0, math.cos(th), math.sin(th)])
        M = np.stack([np.array([1.0, 0, 0]), e, np.cross([1.0, 0, 0], e)], 1)
        P.add('paint_olive', K.moved(K.rslab(outline, -0.006 * D, 0.006 * D, 0.003), M))
    P.add('paint_olive', K.cylinder((-0.1 * D, 0, 0), (0.01, 0, 0), 0.1 * D, seg=16, bevel=0.01))
    f = R * R / (4 * depth)
    horn = [(f - 0.08 * D, 0.0), (f - 0.08 * D, 0.05 * D), (f - 0.03 * D, 0.02 * D), (f + 0.04 * D, 0.02 * D),
            (f + 0.04 * D, 0.0)]
    P.add('paint_olive', K.revolve(horn, axis=(1, 0, 0), seg=14, hard=[1, 2, 3], orient=False))
    for k in range(4):
        th = 2 * math.pi * (k + 0.5) / 4
        e = np.array([0.0, math.cos(th), math.sin(th)])
        P.add('steel', K.tube([np.array([depth, 0, 0]) + e * R * 0.97, np.array([f, 0, 0]) + e * 0.02 * D],
                              0.006 * D + 0.008, sides=6))
    return P


# ---- rounds (the munition models fly; these ride the launchers) --------------------------------

def ogive(x0, x1, R, n=9):
    """A tangent ogive from radius R at x0 to a point at x1, as profile points (x, r)."""
    Ln = x1 - x0
    rho = (R * R + Ln * Ln) / (2 * R)
    s = np.linspace(0.0, Ln, n)
    r = np.sqrt(np.maximum(rho * rho - s * s, 0.0)) + R - rho
    pts = [(x0 + si, max(float(ri), 0.0)) for si, ri in zip(s, r)]
    pts[-1] = (x1, 0.0)
    return pts


def fin(le, root, span, sweep, tip, t, r0, roll):
    """A flat fin on a round body of radius r0 along +X: root leading edge at x = le, its chord
    running aft, `span` out from the body at roll angle `roll` (deg, 0 = +Y), the tip's leading
    edge `sweep` aft of the root's; `t` thick with rounded edges."""
    outline = [(le, 0.0), (le - sweep, span), (le - sweep - tip, span), (le - root, 0.0)]
    s = K.rslab(outline, -t / 2, t / 2, min(0.3 * t, 0.008), smooth_deg=5.0)
    return K.moved(K.moved(s, None, (0.0, r0 - 0.012, 0.0)), Rx(roll))


def nozzle(x, r):
    """A nozzle bell at the tail (x), mouth radius r."""
    return K.revolve([(x, 0.6 * r), (x - 0.8 * r, 0.85 * r), (x - r, r), (x - r, 1.08 * r), (x + 0.1 * r, 1.12 * r)],
                     axis=(1, 0, 0), seg=18, hard=[2, 3], orient=False)


A_L = 6.1
B_L = 10.6


def round_a():
    """Site A's round along +X, its middle at the origin (6.1 m): a slim body with an ogive nose,
    four long wings and four tail fins (both crossed), a cable fairing on top, a coloured band
    behind the nose, a nozzle, and two shoes that ride the rail."""
    L, r = A_L, 0.21
    x0, xn = -L / 2, L / 2 - 1.25
    P = K.Parts()
    prof = [(x0, 0.0), (x0, 0.17), (x0 + 0.08, r), (xn, r)] + ogive(xn, L / 2, r, 10)[1:]
    P.add('missile', K.revolve(prof, axis=(1, 0, 0), seg=24, hard=[1, 2], orient=False))
    P.add('steel', nozzle(x0 + 0.02, 0.13))
    P.add('band', K.revolve([(xn - 0.35, r + 0.002), (xn - 0.2, r + 0.002)], axis=(1, 0, 0), seg=24, hard=[], orient=False))
    for roll in (45.0, 135.0, 225.0, 315.0):
        P.add('missile', fin(0.6, 1.4, 0.38, 0.9, 0.4, 0.022, r, roll))
        P.add('missile', fin(-2.25, 0.7, 0.42, 0.42, 0.32, 0.025, r, roll))
    P.add('missile', K.rbox((-2.0, r - 0.01, -0.035), (1.4, r + 0.04, 0.035), 0.012))
    for x in (-1.5, 0.9):
        P.add('steel', K.rbox((x - 0.12, -r - 0.075, -0.04), (x + 0.12, -r + 0.01, 0.04), 0.008))
    return P


def round_b(detail=1.0):
    """Site B's round along +X, its middle at the origin (10.6 m): a long body, slimmer ahead of a
    joint ring, an ogive nose, four long low wings and four tail fins (both crossed), two cable
    fairings, a coloured band, a nozzle, and with full detail two shoes that ride the rail."""
    L, r = B_L, 0.43
    x0, xn = -L / 2, L / 2 - 2.6
    seg = 28 if detail >= 1 else 18
    prof = [(x0, 0.0), (x0, 0.34), (x0 + 0.15, 0.405), (x0 + 0.3, r), (-0.5, r), (-0.3, 0.4), (xn, 0.4)] + \
        ogive(xn, L / 2, 0.4, 11 if detail >= 1 else 8)[1:]
    P = K.Parts()
    P.add('missile', K.revolve(prof, axis=(1, 0, 0), seg=seg, hard=[1], orient=False))
    P.add('steel', K.revolve([(-0.56, r + 0.003), (-0.46, r + 0.003)], axis=(1, 0, 0), seg=seg, hard=[], orient=False))
    P.add('steel', nozzle(x0 + 0.02, 0.27))
    P.add('band', K.revolve([(xn - 0.3, 0.402), (xn - 0.1, 0.402)], axis=(1, 0, 0), seg=seg, hard=[], orient=False))
    for roll in (45.0, 135.0, 225.0, 315.0):
        P.add('missile', fin(1.2, 3.8, 0.9, 2.9, 0.8, 0.04, 0.4, roll))
        P.add('missile', fin(-4.2, 0.8, 0.55, 0.45, 0.4, 0.035, r, roll))
    for z in (-0.12, 0.12):
        P.add('missile', K.rbox((-4.5, r - 0.02, z - 0.045), (-0.6, r + 0.05, z + 0.045), 0.015))
    if detail >= 1:
        for x in (-3.0, 1.5):
            P.add('steel', K.rbox((x - 0.18, -0.65, -0.07), (x + 0.18, -0.38, 0.07), 0.012))
    return P


# ---- site A: fire-control radar trailer and twin-rail launchers -----------------------------

A_REST, A_MAX = 15.0, 55.0


def radar_a():
    """Site A's radar in its frame (origin on the ground at its centre): a cabin on a two-bogie
    trailer with jacks let down (static), and the head that sweeps on its roof - a wide
    parabolic-cylinder reflector and a small dish on a mast. Returns (static, pivot, head)."""
    def make():
        st, hd = K.Parts(), K.Parts()
        fr = 'paint_dusty'
        for s in (-1.0, 1.0):
            st.add(fr, K.rbox((-3.6, 0.8, s * 0.5 - 0.05), (3.45, 1.05, s * 0.5 + 0.05), 0.012, step=0.8))
        for x in np.linspace(-3.4, 3.3, 6):
            st.add(fr, K.rbox((x - 0.04, 0.84, -0.5), (x + 0.04, 1.02, 0.5), 0.01))
        for x in (-2.3, -1.2, 1.9, 2.8):
            for s in (-1.0, 1.0):
                st.merge(wheel_at(0.5, 0.32, (x, 0.5, s * 1.03), s))
            st.add(fr, K.cylinder((x, 0.5, -0.82), (x, 0.5, 0.82), 0.055, seg=10))
        for xa, xb in ((-2.3, -1.2), (1.9, 2.8)):
            xm = (xa + xb) / 2
            for s in (-1.0, 1.0):
                st.add('steel', K.rbox((xm - 0.75, 0.6, s * 0.5 - 0.045), (xm + 0.75, 0.68, s * 0.5 + 0.045), 0.008))
                st.add('steel', K.rbox((xm - 0.06, 0.66, s * 0.5 - 0.05), (xm + 0.06, 0.82, s * 0.5 + 0.05), 0.008))
                z0, z1 = sorted((s * 0.8, s * 1.27))
                st.add(fr, K.rbox((xa - 0.6, 1.01, z0), (xb + 0.6, 1.045, z1), 0.008, step=0.6))
        bar = K.fillet_path([(3.4, 0.88, -0.45), (5.1, 0.72, 0.0), (3.4, 0.88, 0.45)], 0.25, 4)
        st.add(fr, K.tube(bar, 0.045, sides=8))
        st.add('steel', K.tube(K.fillet_path([(5.05, 0.72, -0.07), (5.25, 0.72, -0.07), (5.25, 0.72, 0.07),
                                              (5.05, 0.72, 0.07)], 0.05, 3), 0.02, sides=6))
        st.add('steel', K.cylinder((4.5, 0.05, 0.0), (4.5, 0.76, 0.0), 0.035, seg=8))
        st.add('steel', K.revolve([(0.0, 0.0), (0.0, 0.14), (0.04, 0.12), (0.05, 0.0)], origin=(4.5, 0.0, 0.0),
                                  axis=(0, 1, 0), seg=12, hard=[1, 2], orient=False))
        for x in (-3.3, 3.2):
            for s in (-1.0, 1.0):
                st.merge(jack(x, s * 1.15, 0.98, reach_from=s * 0.5))
        st.merge(K.shelter(-3.4, 3.2, 1.05, 3.45, 1.25, door='rear', ladder=True, conditioner=True))
        rail_y = 4.25
        for x in (-3.25, -1.05, 1.15, 3.05):
            for z in (-1.18, 1.18):
                st.add('steel', K.cylinder((x, 3.45, z), (x, rail_y, z), 0.02, seg=6))
        for y in (3.85, rail_y):
            for z in (-1.18, 1.18):
                st.add('steel', K.tube([(-3.25, y, z), (3.05, y, z)], 0.02, sides=6))
            st.add('steel', K.tube([(3.05, y, -1.18), (3.05, y, 1.18)], 0.02, sides=6))
        for z in (0.62, 1.0):
            st.add('steel', K.tube([(-3.55, 0.25, z), (-3.55, rail_y + 0.1, z)], 0.022, sides=6))
            for y in (1.4, 3.2):
                st.add('steel', K.tube([(-3.55, y, z), (-3.41, y, z)], 0.015, sides=5))
        for y in np.arange(0.5, 4.2, 0.3):
            st.add('steel', K.tube([(-3.55, y, 0.62), (-3.55, y, 1.0)], 0.016, sides=5))
        prof, hard = K.fillet([(3.45, 0.0), (3.45, 0.92), (3.53, 0.92), (3.58, 0.8), (3.88, 0.76), (3.88, 0.0)],
                              [0, 0.015, 0.015, 0.015, 0.015, 0])
        st.add('paint_olive', K.revolve(prof, axis=(0, 1, 0), seg=28, hard=hard, orient=False))
        for k in range(12):
            a = 2 * math.pi * k / 12
            st.add('steel', K.cylinder((0.86 * math.cos(a), 3.53, 0.86 * math.sin(a)),
                                       (0.86 * math.cos(a), 3.57, 0.86 * math.sin(a)), 0.03, seg=6))
        st.add('cable', K.tube(K.fillet_path([(-1.0, 2.0, -1.27), (-1.0, 0.7, -1.3), (-1.2, 0.06, -1.7),
                                              (-3.0, 0.06, -2.6)], 0.25, 3), 0.025, sides=6))
        H = np.array([0.0, 3.88, 0.0])
        prof, hard = K.fillet([(0.0, 0.0), (0.0, 0.72), (0.22, 0.72), (0.22, 0.0)], [0, 0.02, 0.02, 0])
        hd.add('paint_olive', K.revolve(prof, origin=H, axis=(0, 1, 0), seg=28, hard=hard, orient=False))
        hd.add('paint_olive', K.rbox(H + (-0.85, 0.22, -0.78), H + (0.55, 1.42, 0.78), 0.05, seg=2, step=0.5))
        n3 = np.array([-1.0, 0.0, 0.0])
        door = [H + (-0.854, 0.35, -0.4), H + (-0.854, 0.35, 0.4), H + (-0.854, 1.3, 0.4), H + (-0.854, 1.3, -0.4),
                H + (-0.854, 0.35, -0.4)]
        hd.merge(K.stripe(door, n3, 0.012))
        hd.merge(K.handle(H + (-0.854, 0.8, 0.25), H + (-0.854, 0.95, 0.25), n3, stand=0.03, r=0.01))
        for s in (-1.0, 1.0):
            z = s * 0.782
            hd.add('black', K.block(H + (-0.15, 0.85, z), (0.6, 0.45, 0.012)))
            for j in range(5):
                hd.add('paint_olive', K.block(H + (-0.15, 0.68 + j * 0.085, z + s * 0.012), (0.6, 0.01, 0.035), 0.003,
                                              R=Rx(s * 35.0)))
        c1 = H + (1.05, 1.5, 0.0)
        hd.merge(trough(4.2, 0.62, 0.42).moved(Rz(12.0), c1))
        for z in (-1.0, 1.0):
            hd.add('paint_olive', K.tube([H + (0.55, 1.15, z * 0.7), c1 + Rz(12.0) @ np.array([-0.28, -0.05, z])], 0.055,
                                         sides=8))
            hd.add('paint_olive', K.tube([H + (0.55, 0.45, z * 0.6), c1 + Rz(12.0) @ np.array([-0.28, -0.3, z * 1.3])],
                                         0.035, sides=8))
        hd.add('paint_olive', K.cylinder(H + (-0.4, 1.42, 0.0), H + (-0.4, 2.3, 0.0), 0.06, seg=10, bevel=0.01))
        v = H + (-0.3, 2.42, 0.0)
        hd.merge(dish(1.0, 0.2, seg=20, rings=5, ribs=6).moved(K.frame(unit(np.array([1.0, 0.18, 0.0]))), v))
        hd.add('paint_olive', K.block(v + (-0.16, 0.0, 0.0), (0.18, 0.26, 0.22), 0.02))
        hd.add('paint_olive', K.cylinder(H + (-0.7, 1.42, 0.62), H + (-0.7, 1.52, 0.62), 0.04, seg=8))
        hd.add('antenna', K.tube([H + (-0.7, 1.52, 0.62), H + (-0.72, 2.9, 0.63)], 0.007, sides=5))
        shade(st, hd)
        return st, H, hd.moved(None, -H)
    return made('radar_a', make)


def launcher_a():
    """The twin-rail launcher in its own frame (origin on the ground at its centre): the jacked
    cruciform base (static), and at their rest pose the turntable with its operator cab, the
    rails and the two rounds, shaded together. Pivots and noses as site A has always had them."""
    def make():
        base, turn, rails = K.Parts(), K.Parts(), K.Parts()
        ol = 'paint_olive'
        beam = [(-2.5, 0.3), (2.5, 0.3), (2.5, 0.55), (0.9, 0.85), (-0.9, 0.85), (-2.5, 0.55)]
        for yaw in (0.0, 90.0):
            base.add(ol, K.moved(K.rslab(beam, -0.2, 0.2, 0.03), Ry(yaw)))
        for x, z in ((2.3, 0.0), (-2.3, 0.0), (0.0, 2.3), (0.0, -2.3)):
            base.add(ol, K.cylinder((x, 0.62, z), (x, 0.28, z), 0.11, seg=12, bevel=0.012))
            base.add('steel', K.cylinder((x, 0.3, z), (x, 0.06, z), 0.055, seg=10))
            base.add('steel', K.revolve([(0.0, 0.0), (0.0, 0.3), (0.05, 0.28), (0.07, 0.08), (0.07, 0.0)], origin=(x, 0, z),
                                        axis=(0, 1, 0), seg=16, hard=[1, 2, 3], orient=False))
            base.add('steel', K.tube(K.fillet_path([(x, 0.62, z), (x, 0.72, z), (x + 0.14, 0.72, z)], 0.04, 2), 0.012,
                                     sides=5))
        prof, hard = K.fillet([(0.6, 0.0), (0.6, 1.05), (0.68, 1.05), (0.7, 0.9), (1.02, 0.84), (1.06, 0.95), (1.1, 0.95),
                               (1.1, 0.0)], [0, 0.01, 0.01, 0.01, 0.01, 0.01, 0.01, 0])
        base.add(ol, K.revolve(prof, axis=(0, 1, 0), seg=28, hard=hard, orient=False))
        for k in range(12):
            a = 2 * math.pi * (k + 0.5) / 12
            base.add('steel', K.cylinder((0.97 * math.cos(a), 0.68, 0.97 * math.sin(a)),
                                         (0.97 * math.cos(a), 0.72, 0.97 * math.sin(a)), 0.028, seg=6))
        base.add(ol, K.rbox((1.0, 0.85, -0.18), (1.45, 1.15, 0.18), 0.02))
        base.add('cable', K.tube(K.fillet_path([(1.45, 1.0, 0.0), (1.7, 0.9, 0.0), (1.9, 0.06, 0.1), (3.2, 0.06, 0.6)],
                                               0.15, 3), 0.025, sides=6))
        base.merge(K.ground_shadow((0, 0, 0), 5.4, 5.4, y=0.07))
        T = np.array([0.0, 1.1, 0.0])
        prof, hard = K.fillet([(1.1, 0.0), (1.1, 1.0), (1.35, 1.0), (1.35, 0.0)], [0, 0.03, 0.03, 0])
        turn.add(ol, K.revolve(prof, axis=(0, 1, 0), seg=28, hard=hard, orient=False))
        turn.add(ol, K.rbox((-1.6, 1.35, -1.1), (1.3, 1.47, 1.1), 0.025, step=0.6))
        turn.add('steel', K.rbox((-1.5, 1.47, -1.0), (-0.9, 1.48, 1.0), 0.003))
        for z in (-0.95, 0.95):
            turn.add(ol, K.rslab([(-0.8, 1.47), (0.45, 1.47), (0.05, 2.3), (-0.45, 2.3)], z - 0.05, z + 0.05, 0.02))
            turn.add(ol, K.rbox((-0.62, 1.47, z - 0.09), (0.3, 1.6, z + 0.09), 0.015))
            zz = (z - 0.08, z + 0.08) if z < 0 else (z - 0.08, z + 0.08)
            turn.add(ol, K.cylinder((-0.2, 2.25, zz[0]), (-0.2, 2.25, zz[1]), 0.17, seg=16, bevel=0.02))
            turn.add('steel', K.cylinder((-0.2, 2.25, z + np.sign(z) * 0.08), (-0.2, 2.25, z + np.sign(z) * 0.11), 0.09,
                                         seg=12, bevel=0.01))
        turn.add(ol, K.rbox((-1.55, 1.47, -0.62), (-0.85, 2.15, 0.62), 0.05, seg=2))
        turn.add('glass', K.quad([(-1.554, 1.75, 0.45), (-1.554, 1.75, -0.45), (-1.554, 2.05, -0.45), (-1.554, 2.05, 0.45)],
                                 (-1, 0, 0)))
        for s in (-1.0, 1.0):
            z = s * 0.624
            turn.add('glass', K.quad([(-1.45, 1.75, z), (-0.95, 1.75, z), (-0.95, 2.05, z), (-1.45, 2.05, z)], (0, 0, s)))
        turn.add(ol, K.rbox((-1.4, 2.15, -0.3), (-1.0, 2.2, 0.3), 0.015))
        for z in (-0.5, 0.5):
            turn.add(ol, K.cylinder((0.35, 1.5, z), (0.62, 1.98, z), 0.075, seg=12, bevel=0.01))
            turn.add('chrome', K.cylinder((0.6, 1.95, z), (0.78, 2.28, z), 0.04, seg=10))
        for s in (-1.0, 1.0):
            z = s * 1.06
            rail = [(-1.5, 1.47, z), (-1.5, 2.0, z), (1.2, 2.0, z), (1.2, 1.47, z)]
            turn.add('steel', K.tube(K.fillet_path(rail, 0.08, 3), 0.018, sides=6))
        for k in range(3):
            turn.add('steel', K.rbox((-1.85, 0.5 + 0.3 * k, -0.25), (-1.6, 0.53 + 0.3 * k, 0.25), 0.006))
        for z in (-0.27, 0.27):
            turn.add('steel', K.tube([(-1.6, 1.36, z), (-1.85, 0.45, z)], 0.016, sides=5))
        RA = T + (-0.2, 1.15, 0.0)
        rl = K.Parts()
        for z in (-0.55, 0.55):
            rl.add(ol, K.rbox((-2.6, 0.05, z - 0.09), (3.4, 0.3, z + 0.09), 0.02, step=0.7))
            rl.add('steel', K.rbox((-2.5, 0.3, z - 0.035), (3.3, 0.345, z + 0.035), 0.008))
            for x in np.linspace(-2.3, 3.1, 7):
                rl.add(ol, K.rbox((x - 0.025, 0.06, z - 0.105), (x + 0.025, 0.29, z + 0.105), 0.006))
            rl.add(ol, K.rbox((-2.62, 0.3, z - 0.07), (-2.4, 0.42, z + 0.07), 0.015))
            rl.add('black', K.rbox((1.95, 0.22, z + 0.09), (2.15, 0.3, z + 0.12)))
        for x in (-1.2, 1.25, 2.8):
            rl.add(ol, K.rbox((x - 0.08, 0.0, -0.55), (x + 0.08, 0.14, 0.55), 0.015))
        rl.add(ol, K.cylinder((0.0, 0.0, -0.98), (0.0, 0.0, 0.98), 0.14, seg=14, bevel=0.015))
        R = Rz(A_REST)
        rails = rl.moved(R, RA)
        m = round_a()
        rounds = []
        for tag, z in (('a', -0.55), ('b', 0.55)):
            cl = np.array([0.35, 0.63, z])
            c = RA + R @ cl
            rounds.append((tag, c, RA + R @ (cl + (A_L / 2, 0, 0)), m.moved(R, c)))
        shade(base, turn, rails, *[r[3] for r in rounds])
        return dict(base=base, turn=(T, turn.moved(None, -T)), rails=(RA, rails.moved(None, -RA)),
                    rounds=[(tag, c, tip, rnd.moved(None, -c)) for tag, c, tip, rnd in rounds])
    return made('launcher_a', make)


def sam_site_a_like():
    site = Site('sam_site_a_like')
    g = site.ground
    g.merge(pad(21, 301))
    base, H, head = radar_a()
    site.put('radar_a', base)
    site.parts.append(Part('radar_head', 'scan', H, local=head, axis=[0, 1, 0], sweep_deg=120.0, period_s=8.0,
                           when='radar'))
    L = launcher_a()
    T, turn = L['turn']
    RA, rails = L['rails']
    for k, b in enumerate((45, 135, 225, 315), start=1):
        u = np.array([math.cos(b * DEG), 0, math.sin(b * DEG)])
        at = 55 * u
        site.put('launcher_a_base', L['base'], at)
        site.parts.append(Part(f'launcher_{k}', 'train', at + T, group=f'launcher_{k}', share='launcher_a_turn',
                               local=turn, axis=[0, 1, 0], when='engaging'))
        site.parts.append(Part(f'launcher_{k}_rails', 'elevate', at + RA, parent=f'launcher_{k}', group=f'launcher_{k}',
                               share='launcher_a_rails', local=rails, axis=[0, 0, 1], rest_deg=A_REST, max_deg=A_MAX,
                               when='engaging'))
        for j, (tag, c, tip, rnd) in enumerate(L['rounds']):
            site.parts.append(Part(f'launcher_{k}_round_{tag}', 'round', at + c, parent=f'launcher_{k}_rails',
                                   group=f'launcher_{k}', share=f'launcher_a_round_{tag}', local=rnd,
                                   order=(k - 1) + 4 * j, tip=at + tip, munition='sam_missile_a_like'))
        g.merge(berm((at[0], at[2]), 6.2, 11.5, 2.3, b, 285, 310 + k))
        g.merge(pad(7.0, 305 + k, centre=(at[0], at[2]), seg=28, wobble=0.06))
        g.merge(band([(u[0] * r, u[2] * r) for r in (19.0, 34.0, 49.5)], 3.6, y=0.08))
        g.merge(cable((0.0, 0, 0.8 if k % 2 else -0.8), at * 0.93, 320 + k))
    generator_at(site, (-6.0, 0, 13.0), -90.0, '218')
    van_at(site, (4.0, 0, 13.5), -90.0, '217')
    g.merge(cable((-6.0, 0, 9.4), (0, 0, 1.4), 333))
    g.merge(cable((4.0, 0, 9.6), (0.8, 0, 1.4), 334))
    g.merge(pad(9.0, 302, centre=(-26.5, -4.0), seg=28, wobble=0.1))
    for (x, z, h), number in zip(((-24, -8, 20), (-29, 1, 35)), ('221', '224')):
        cargo_at(site, (x, 0, z), h, number)
    rng = np.random.default_rng(336)
    for i in range(4):
        g.merge(K.jerrycan((-10.4 + 0.2 * i, 0.05, 14.6), 0.0))
    g.merge(K.drum((-10.2, 0.05, 15.6)))
    g.merge(K.drum((-9.5, 0.05, 16.0), lying=True, yaw=0.3))
    g.merge(K.crate((7.2, 0.05, 16.0), (0.9, 0.5, 0.6), 0.25))
    g.merge(K.sandbag_wall([(-4.0, 2.8), (-4.0, 6.0)], 3, rng))
    return site


# ---- site B: tracking radar and long single-rail launchers -----------------------------------

B_REST, B_MAX = 10.0, 40.0


def radar_b():
    """Site B's radar in its frame: a concrete base with steps and the turntable mount (static),
    and the head that sweeps on it - a cabin with a large dish on yoke arms at its front and a
    smaller dish on the roof. Returns (static, pivot, head)."""
    def make():
        st, hd = K.Parts(), K.Parts()
        st.add('concrete', K.rbox((-4.5, SKIRT, -4.5), (4.5, 0.8, 4.5), 0.04, step=1.0))
        for k, h in enumerate((0.27, 0.54)):
            st.add('concrete', K.rbox((-5.4 + 0.3 * k, SKIRT, -0.6), (-4.5, h, 0.6), 0.02))
        for s in (-1.0, 1.0):
            st.add('steel', K.tube(K.fillet_path([(-5.4, 0.0, s * 0.65), (-5.4, 0.9, s * 0.65), (-4.6, 1.7, s * 0.65),
                                                  (-4.3, 1.7, s * 0.65), (-4.3, 0.8, s * 0.65)], 0.1, 3), 0.02, sides=6))
        for x in np.linspace(-3.5, 3.5, 3):
            st.add('concrete', K.rbox((x - 0.4, SKIRT, 4.5), (x + 0.4, 0.95, 5.6), 0.03))
        prof, hard = K.fillet([(0.8, 0.0), (0.8, 2.05), (0.9, 2.05), (0.95, 1.85), (1.6, 1.8), (1.6, 0.0)],
                              [0, 0.02, 0.02, 0.02, 0.02, 0])
        st.add('paint_olive', K.revolve(prof, axis=(0, 1, 0), seg=32, hard=hard, orient=False))
        for k in range(16):
            a = 2 * math.pi * (k + 0.5) / 16
            st.add('steel', K.cylinder((1.97 * math.cos(a), 0.9, 1.97 * math.sin(a)),
                                       (1.97 * math.cos(a), 0.95, 1.97 * math.sin(a)), 0.035, seg=6))
        H = np.array([0.0, 1.6, 0.0])
        prof, hard = K.fillet([(0.0, 0.0), (0.0, 1.9), (0.3, 1.9), (0.3, 0.0)], [0, 0.03, 0.03, 0])
        hd.add('paint_olive', K.revolve(prof, origin=H, axis=(0, 1, 0), seg=32, hard=hard, orient=False))
        hd.add('paint', K.rbox(H + (-3.0, 0.3, -1.9), H + (1.6, 3.9, 1.9), 0.06, seg=2, step=0.6))
        hd.add('paint', K.rbox(H + (-3.06, 3.9, -1.96), H + (1.66, 4.0, 1.96), 0.02))
        n3 = np.array([-1.0, 0.0, 0.0])
        door = [H + (-3.004, 0.5, -0.5), H + (-3.004, 0.5, 0.45), H + (-3.004, 2.6, 0.45), H + (-3.004, 2.6, -0.5),
                H + (-3.004, 0.5, -0.5)]
        hd.merge(K.stripe(door, n3, 0.014))
        hd.merge(K.handle(H + (-3.004, 1.5, 0.3), H + (-3.004, 1.75, 0.3), n3, stand=0.04, r=0.012))
        for y in (0.9, 2.2):
            hd.merge(K.hinge(H + (-3.02, y, -0.52), (0, 1, 0), 0.16, 0.02, material='paint'))
        for s in (-1.0, 1.0):
            z = s * 1.902
            for xc in (-2.0, -0.4):
                hd.add('black', K.block(H + (xc, 2.6, z), (0.8, 0.5, 0.012)))
                for j in range(6):
                    hd.add('paint', K.block(H + (xc, 2.4 + j * 0.08, z + s * 0.012), (0.8, 0.01, 0.035), 0.003,
                                            R=Rx(s * 35.0)))
            hd.add('glass', K.quad([H + (0.4, 1.9, z), H + (1.1, 1.9, z), H + (1.1, 2.3, z), H + (0.4, 2.3, z)], (0, 0, s)))
        rail_y = 4.9
        for x in (-2.9, -0.7, 1.5):
            for z in (-1.85, 1.85):
                hd.add('steel', K.cylinder(H + (x, 4.0, z), H + (x, rail_y, z), 0.022, seg=6))
        for y in (4.45, rail_y):
            for z in (-1.85, 1.85):
                hd.add('steel', K.tube([H + (-2.9, y, z), H + (1.5, y, z)], 0.022, sides=6))
            hd.add('steel', K.tube([H + (-2.9, y, -1.85), H + (-2.9, y, 1.85)], 0.022, sides=6))
        for z in (1.0, 1.45):
            hd.add('steel', K.tube([H + (-3.15, 0.3, z), H + (-3.15, rail_y, z)], 0.025, sides=6))
        for y in np.arange(0.6, 4.6, 0.3):
            hd.add('steel', K.tube([H + (-3.15, y, 1.0), H + (-3.15, y, 1.45)], 0.018, sides=5))
        ax = Rz(8.0) @ np.array([1.0, 0.0, 0.0])
        vertex = H + np.array([2.4, 3.6, 0.0])
        hd.merge(dish(6.4, 1.05, seg=40, rings=9, ribs=10).moved(Rz(8.0), vertex))
        for z in (-1.3, 1.3):
            hd.add('paint_olive', K.tube([H + (1.6, 1.5, z), vertex - ax * 0.55 + np.array([0.0, -1.2, z * 0.5])], 0.12,
                                         sides=10))
            hd.add('paint_olive', K.tube([H + (1.6, 3.6, z), vertex - ax * 0.55 + np.array([0.0, 1.0, z * 0.5])], 0.1,
                                         sides=10))
        v2 = H + np.array([0.6, 5.1, 1.2])
        hd.merge(dish(2.3, 0.4, seg=24, rings=6, ribs=6).moved(Rz(5.0), v2))
        hd.add('paint_olive', K.tube([H + (0.4, 4.0, 1.2), v2 - np.array([0.25, 0.0, 0.0])], 0.12, sides=10))
        shade(st, hd)
        return st, H, hd.moved(None, -H)
    return made('radar_b', make)


def launcher_b():
    """The long single-rail launcher in its own frame: a concrete pad with a jacked platform and
    pedestal (static), and at their rest pose the turntable with its cab and side frames, the
    box-girder rail and the round, shaded together."""
    def make():
        base, turn = K.Parts(), K.Parts()
        ol = 'paint_olive'
        base.add('concrete', K.rbox((-4.0, SKIRT, -4.0), (4.0, 0.25, 4.0), 0.04, step=1.0))
        base.add(ol, K.rbox((-3.2, 0.25, -3.2), (3.2, 0.8, 3.2), 0.05, seg=2, step=0.8))
        for x, z in ((3.45, 3.45), (-3.45, 3.45), (3.45, -3.45), (-3.45, -3.45)):
            base.add(ol, K.rbox((min(x, np.sign(x) * 3.1), 0.55, min(z, np.sign(z) * 3.1) - 0.08 * (z < 0)),
                                (max(x, np.sign(x) * 3.1), 0.7, max(z, np.sign(z) * 3.1) + 0.08 * (z > 0)), 0.01))
            base.add(ol, K.cylinder((x, 0.7, z), (x, 0.35, z), 0.09, seg=10, bevel=0.01))
            base.add('steel', K.revolve([(0.0, 0.0), (0.0, 0.28), (0.05, 0.25), (0.25, 0.0)], origin=(x, 0.25, z),
                                        axis=(0, 1, 0), seg=14, hard=[1, 2], orient=False))
        prof, hard = K.fillet([(0.8, 0.0), (0.8, 1.6), (0.9, 1.6), (0.95, 1.45), (1.7, 1.28), (1.7, 0.0)],
                              [0, 0.02, 0.02, 0.02, 0.02, 0])
        base.add(ol, K.revolve(prof, axis=(0, 1, 0), seg=32, hard=hard, orient=False))
        for k in range(14):
            a = 2 * math.pi * (k + 0.5) / 14
            base.add('steel', K.cylinder((1.52 * math.cos(a), 0.9, 1.52 * math.sin(a)),
                                         (1.52 * math.cos(a), 0.95, 1.52 * math.sin(a)), 0.03, seg=6))
        T = np.array([0.0, 1.7, 0.0])
        prof, hard = K.fillet([(1.7, 0.0), (1.7, 1.6), (2.0, 1.6), (2.0, 0.0)], [0, 0.03, 0.03, 0])
        turn.add(ol, K.revolve(prof, axis=(0, 1, 0), seg=32, hard=hard, orient=False))
        turn.add(ol, K.rbox((-2.6, 2.0, -1.6), (2.0, 2.18, 1.6), 0.03, step=0.7))
        for z in (-1.3, 1.3):
            turn.add(ol, K.rslab([(-2.1, 2.18), (0.2, 2.18), (-1.2, 3.45), (-1.8, 3.45)], z - 0.09, z + 0.09, 0.02))
            turn.add(ol, K.cylinder((-1.5, 3.3, z - 0.15), (-1.5, 3.3, z + 0.15), 0.24, seg=16, bevel=0.02))
            turn.add('steel', K.cylinder((-1.5, 3.3, z + np.sign(z) * 0.15), (-1.5, 3.3, z + np.sign(z) * 0.19), 0.13,
                                         seg=12, bevel=0.01))
        turn.add(ol, K.rbox((-2.55, 2.18, -1.5), (-1.9, 3.0, -0.62), 0.04, seg=2))
        turn.add('glass', K.quad([(-2.554, 2.55, -0.7), (-2.554, 2.55, -1.42), (-2.554, 2.85, -1.42), (-2.554, 2.85, -0.7)],
                                 (-1, 0, 0)))
        turn.add('glass', K.quad([(-2.45, 2.55, -1.504), (-2.0, 2.55, -1.504), (-2.0, 2.85, -1.504), (-2.45, 2.85, -1.504)],
                                 (0, 0, -1)))
        turn.add(ol, K.cylinder((0.5, 2.18, 0.0), (0.08, 2.98, 0.0), 0.12, seg=14, bevel=0.015))
        turn.add('chrome', K.cylinder((0.12, 2.92, 0.0), (-0.1, 3.3, 0.0), 0.06, seg=10))
        for x in np.linspace(-2.4, 1.8, 5):
            turn.add('steel', K.cylinder((x, 2.18, 1.55), (x, 3.1, 1.55), 0.02, seg=6))
        for y in (2.65, 3.1):
            turn.add('steel', K.tube([(-2.4, y, 1.55), (1.8, y, 1.55)], 0.02, sides=6))
        for k in range(3):
            turn.add('steel', K.rbox((-2.95, 0.8 + 0.4 * k, 0.6), (-2.6, 0.83 + 0.4 * k, 1.1), 0.006))
        RA = T + (-1.5, 1.6, 0.0)
        rl = K.Parts()
        rl.add(ol, K.rslab([(-2.2, 0.15), (8.4, 0.3), (8.4, 0.75), (-2.2, 0.75)], -0.32, 0.32, 0.03, step=1.0))
        rl.add('steel', K.rbox((-2.0, 0.75, -0.12), (8.2, 0.82, 0.12), 0.01))
        for x in np.linspace(-1.6, 7.6, 7):
            rl.add(ol, K.rbox((x - 0.08, 0.12 + 0.0142 * (x + 2.2), -0.38), (x + 0.08, 0.72, 0.38), 0.015))
        rl.add(ol, K.rbox((-2.32, 0.12, -0.36), (-2.16, 0.78, 0.36), 0.015))
        rl.add(ol, K.cylinder((0.0, 0.0, -1.25), (0.0, 0.0, 1.25), 0.2, seg=16, bevel=0.02))
        R = Rz(B_REST)
        rail = rl.moved(R, RA)
        cl = np.array([3.0, 0.82 + 0.43 + 0.22, 0.0])
        c = RA + R @ cl
        tip = RA + R @ (cl + (B_L / 2, 0, 0))
        rnd = round_b().moved(R, c)
        shade(base, turn, rail, rnd)
        return dict(base=base, turn=(T, turn.moved(None, -T)), rail=(RA, rail.moved(None, -RA)),
                    round=(c, tip, rnd.moved(None, -c)))
    return made('launcher_b', make)


def loader():
    """A transloader: a forward-control tractor with a skeletal semitrailer carrying a spare
    round strapped in two cradles."""
    def make():
        P = K.Parts()
        with lean_wheels():
            tr, info = K.truck(cab='cabover', axles=(2.0, -1.0), rear=-1.9, spare=False, seg=16)
        P.merge(tr.moved(None, (5.0, 0.0, 0.0)))
        ft = info['frame_top']
        P.add('steel', K.cylinder((4.0, ft, 0.0), (4.0, ft + 0.1, 0.0), 0.6, seg=20, bevel=0.02))
        fr = 'paint_dusty'
        for s in (-1.0, 1.0):
            P.add(fr, K.rslab([(-7.6, 0.9), (2.4, 0.9), (2.9, 1.2), (4.6, 1.2), (4.6, 1.45), (2.7, 1.45), (2.2, 1.25),
                               (-7.6, 1.25)], s * 0.5 - 0.06, s * 0.5 + 0.06, 0.015))
        for x in np.linspace(-7.4, 2.0, 7):
            P.add(fr, K.rbox((x - 0.05, 0.95, -0.5), (x + 0.05, 1.2, 0.5), 0.01))
        for x in (-6.4, -5.2):
            for s in (-1.0, 1.0):
                P.merge(wheel_at(0.54, 0.36, (x, 0.54, s * 1.03), s))
            P.add(fr, K.cylinder((x, 0.54, -0.85), (x, 0.54, 0.85), 0.06, seg=10))
        for s in (-1.0, 1.0):
            z0, z1 = sorted((s * 0.8, s * 1.3))
            P.add(fr, K.rbox((-7.05, 1.12, z0), (-4.55, 1.15, z1), 0.008, step=0.6))
            P.add('steel', K.rbox((-6.4, 0.66, s * 0.5 - 0.045), (-5.2, 0.74, s * 0.5 + 0.045), 0.008))
            P.add(fr, K.rbox((1.85, 0.3, s * 0.5 - 0.06), (2.0, 1.0, s * 0.5 + 0.06), 0.01))
            P.add('steel', K.rbox((1.8, 0.0, s * 0.5 - 0.15), (2.05, 0.04, s * 0.5 + 0.15), 0.008))
            P.add('lamp_red', K.block((-7.64, 1.05, s * 0.9), (0.03, 0.09, 0.16), 0.01))
        P.add(fr, K.rbox((-7.7, 0.85, -1.1), (-7.6, 1.05, 1.1), 0.015))
        for x in (-5.2, 0.3):
            outline = [(-0.62, 1.25), (0.62, 1.25), (0.62, 1.98)]
            outline += [(0.452 * math.cos(a), 2.23 + 0.452 * math.sin(a)) for a in np.radians(np.linspace(325, 215, 9))]
            outline += [(-0.62, 1.98)]
            P.add('paint_olive', K.moved(K.rslab(outline, x - 0.12, x + 0.12, 0.015, smooth_deg=25.0), Ry(90.0)))
            strap = [(x, 2.23 + 0.452 * math.sin(a), 0.452 * math.cos(a)) for a in np.radians(np.linspace(-35, 215, 16))]
            P.add('cable', K.tube(strap, 0.012, sides=5))
        P.merge(round_b(detail=0.0).moved(None, (-1.6, 2.23, 0.0)))
        P.merge(K.ground_shadow((-1.0, 0, 0), 13.0, 2.8, y=0.06))
        shade(P)
        return P
    return made('loader', make)


def sam_site_b_like():
    site = Site('sam_site_b_like')
    g = site.ground
    g.merge(pad(26, 501))
    ring = [(70 * math.cos(a), 70 * math.sin(a)) for a in np.linspace(0, 2 * math.pi, 73)]
    g.merge(band(ring, 6.0, y=0.07))
    for b in (90.0, 270.0):
        g.merge(band([(r * math.cos(b * DEG), r * math.sin(b * DEG)) for r in (24.0, 47.0, 67.5)], 5.0, y=0.085))
    base, H, head = radar_b()
    site.put('radar_b', base)
    site.parts.append(Part('radar_head', 'scan', H, local=head, axis=[0, 1, 0], sweep_deg=90.0, period_s=10.0,
                           when='radar'))
    L = launcher_b()
    T, turn = L['turn']
    RA, rail = L['rail']
    c, tip, rnd = L['round']
    for k in range(1, 7):
        b = 30 + 60 * (k - 1)
        at = 92 * np.array([math.cos(b * DEG), 0, math.sin(b * DEG)])
        site.put('launcher_b_base', L['base'], at)
        site.parts.append(Part(f'launcher_{k}', 'train', at + T, group=f'launcher_{k}', share='launcher_b_turn',
                               local=turn, axis=[0, 1, 0], when='engaging'))
        site.parts.append(Part(f'launcher_{k}_rail', 'elevate', at + RA, parent=f'launcher_{k}', group=f'launcher_{k}',
                               share='launcher_b_rail', local=rail, axis=[0, 0, 1], rest_deg=B_REST, max_deg=B_MAX,
                               when='engaging'))
        site.parts.append(Part(f'launcher_{k}_round', 'round', at + c, parent=f'launcher_{k}_rail', group=f'launcher_{k}',
                               share='launcher_b_round', local=rnd, order=k - 1, tip=at + tip,
                               munition='sam_missile_b_like'))
        g.merge(pad(10.5, 505 + k, centre=(at[0], at[2]), seg=28, wobble=0.06))
        g.merge(berm((at[0] + 4.0 * math.cos(b * DEG), at[2] + 4.0 * math.sin(b * DEG)), 12.0, 18.5, 3.2, b, 200,
                     510 + k))
        g.merge(band([(r * math.cos(b * DEG), r * math.sin(b * DEG)) for r in (70.0, 76.0, 82.5)], 5.0, y=0.085))
        g.merge(cable((0, 0, 0), at * 0.9, 520 + k))
    for (x, z), number in zip(((-16, -14), (-16, -5)), ('301', '302')):
        van_at(site, (x, 0, z), 0.0, number)
    generator_at(site, (-16, 0, 6), 0.0, '305')
    g.merge(cable((-12.5, 0, 6.0), (-2.0, 0, 1.0), 535))
    a = 2 * DEG
    site.put('loader', loader(), (70 * math.cos(a), 0, 70 * math.sin(a)), -90.0)
    return site


# ---- site C: radar truck and box-canister launcher trucks -----------------------------------

C_ERECT = 88.0


def radar_c():
    """Site C's radar vehicle body in the truck's frame (bed, shelter, mast, jacks, turntable
    mount; static) and its head - a tilted flat panel antenna on a turning equipment box.
    Returns (static, pivot, head)."""
    def make():
        chassis, info = chassis_cab6()
        ft = info['frame_top']
        st, hd = K.Parts(), K.Parts()
        ol = 'paint_olive'
        st.add(ol, K.rbox((-4.7, ft - 0.04, -1.2), (2.45, 1.3, 1.2), 0.03, step=0.8))
        st.merge(K.shelter(0.35, 2.45, 1.3, 3.0, 1.18, door='rear', ladder=False, conditioner=False))
        for r0, y0, y1 in ((0.075, 3.0, 4.6), (0.06, 4.5, 5.8), (0.048, 5.7, 6.8), (0.036, 6.7, 7.5)):
            st.add('paint_olive', K.cylinder((1.0, y0, 0.9), (1.0, y1, 0.9), r0, seg=10, bevel=0.006))
        st.add('paint_olive', K.rbox((0.85, 7.5, 0.75), (1.15, 7.62, 1.05), 0.01))
        st.add('antenna', K.tube([(1.0, 7.62, 0.9), (1.0, 8.6, 0.9)], 0.006, sides=5))
        for x in (-4.2, 0.6):
            for s in (-1.0, 1.0):
                st.merge(jack(x, s * 1.42, 1.15, reach_from=s * 1.1))
        prof, hard = K.fillet([(1.3, 0.0), (1.3, 1.15), (1.38, 1.15), (1.42, 1.02), (1.65, 1.0), (1.65, 0.0)],
                              [0, 0.015, 0.015, 0.015, 0.015, 0])
        st.add(ol, K.revolve(prof, origin=(-2.2, 0.0, 0.0), axis=(0, 1, 0), seg=28, hard=hard, orient=False))
        H = np.array([-2.2, 1.65, 0.0])
        prof, hard = K.fillet([(0.0, 0.0), (0.0, 0.95), (0.3, 0.95), (0.3, 0.0)], [0, 0.02, 0.02, 0])
        hd.add(ol, K.revolve(prof, origin=H, axis=(0, 1, 0), seg=28, hard=hard, orient=False))
        hd.add(ol, K.rbox(H + (-0.9, 0.3, -0.9), H + (0.6, 1.3, 0.9), 0.04, seg=2, step=0.5))
        for s in (-1.0, 1.0):
            z = s * 0.902
            hd.add('black', K.block(H + (-0.2, 0.8, z), (0.7, 0.4, 0.012)))
            for j in range(4):
                hd.add(ol, K.block(H + (-0.2, 0.65 + j * 0.1, z + s * 0.012), (0.7, 0.01, 0.035), 0.003, R=Rx(s * 35.0)))
        tilt = Rz(20.0)
        c = H + np.array([0.5, 2.95, 0.0])
        W, Hh, T = 4.2, 3.2, 0.32
        pn = K.Parts()
        pn.add(ol, K.rbox((-T, -Hh / 2, -W / 2), (0.0, Hh / 2, W / 2), 0.03, step=0.8))
        pn.add('array', K.quad([(0.004, -Hh / 2 + 0.08, W / 2 - 0.08), (0.004, -Hh / 2 + 0.08, -W / 2 + 0.08),
                                (0.004, Hh / 2 - 0.08, -W / 2 + 0.08), (0.004, Hh / 2 - 0.08, W / 2 - 0.08)], (1, 0, 0),
                               uv=[(0, 1), (1, 1), (1, 0), (0, 0)]))
        for y in (-Hh / 2, Hh / 2):
            pn.add(ol, K.rbox((-T - 0.02, y - 0.06, -W / 2 - 0.04), (0.05, y + 0.06, W / 2 + 0.04), 0.015))
        for z in (-W / 2, W / 2):
            pn.add(ol, K.rbox((-T - 0.02, -Hh / 2 - 0.06, z - 0.06), (0.05, Hh / 2 + 0.06, z + 0.06), 0.015))
        for z in np.linspace(-1.4, 1.4, 4):
            pn.add(ol, K.rbox((-T - 0.12, -Hh / 2 + 0.1, z - 0.04), (-T, Hh / 2 - 0.1, z + 0.04), 0.01))
        pn.add(ol, K.rbox((-T - 0.6, -0.6, -0.5), (-T, 0.6, 0.5), 0.03))
        pn.add(ol, K.rbox((-0.1, Hh / 2 + 0.06, -1.6), (0.06, Hh / 2 + 0.26, 1.6), 0.02))
        pn.add('black', K.rbox((0.06, Hh / 2 + 0.09, -1.5), (0.065, Hh / 2 + 0.23, 1.5)))
        hd.merge(pn.moved(tilt, c))
        for z in (-0.7, 0.7):
            hd.add(ol, K.tube([H + (-0.5, 1.3, z), c + tilt @ np.array([-T - 0.3, -1.2, z])], 0.09, sides=10))
            hd.add(ol, K.tube([H + (0.4, 1.3, z), c + tilt @ np.array([-T - 0.3, -0.2, z])], 0.08, sides=10))
        shade(st, hd, against=chassis)
        return st, H, hd.moved(None, -H)
    return made('radar_c', make)


def tel_c():
    """Site C's launcher body in the truck's frame (bed, hinge brackets, jacks; static), its
    erector with three box canisters at rest (pivot at the rear), and the canisters' front
    covers, which are the rounds. Returns (static, pivot, erector, [(cover pivot, cover)])."""
    def make():
        chassis, info = chassis_cab6()
        ft = info['frame_top']
        st, er = K.Parts(), K.Parts()
        ol = 'paint_olive'
        st.add(ol, K.rbox((-5.05, ft - 0.04, -1.2), (2.42, 1.25, 1.2), 0.03, step=0.8))
        st.add(ol, K.rbox((2.47, 1.25, -1.15), (2.72, 1.95, 0.85), 0.02))
        st.merge(K.handle((2.725, 1.5, -0.6), (2.725, 1.5, -0.2), (1, 0, 0), stand=0.03, r=0.01))
        for s in (-1.0, 1.0):
            st.add(ol, K.rslab([(-5.05, 1.25), (-4.3, 1.25), (-4.55, 1.95), (-4.95, 1.95)], s * 1.05 - 0.04, s * 1.05 + 0.04,
                               0.012))
        for x in (-4.6, 2.2):
            for s in (-1.0, 1.0):
                st.merge(jack(x, s * 1.42, 1.15, reach_from=s * 1.1))
        st.add(ol, K.rbox((-2.75, 1.25, -0.2), (-2.45, 1.4, 0.2), 0.015))
        P0 = np.array([-4.75, 1.75, 0.0])
        er.add(ol, K.cylinder(P0 + (0, 0, -0.98), P0 + (0, 0, 0.98), 0.15, seg=14, bevel=0.015))
        for z in (-0.55, 0.55):
            er.add(ol, K.rbox(P0 + (-0.1, -0.35, z - 0.12), P0 + (7.0, -0.08, z + 0.12), 0.02, step=1.0))
        for x in (0.6, 3.5, 6.4):
            er.add(ol, K.rbox(P0 + (x - 0.12, -0.35, -1.12), P0 + (x + 0.12, -0.05, 1.12), 0.02))
        covers = []
        for j, z in enumerate((-0.74, 0.0, 0.74)):
            c0 = P0 + np.array([0.0, 0.33, z])
            body = [(-0.22, 0.0), (-0.22, 0.24), (-0.18, 0.31), (-0.1, 0.34), (6.95, 0.34), (6.95, 0.26), (6.88, 0.26),
                    (6.88, 0.0)]
            er.add(ol, K.revolve(body, origin=c0, axis=(1, 0, 0), seg=24, hard=[1, 4, 5, 6], orient=False))
            er.add('black', K.revolve([(6.886, 0.255), (6.886, 0.0)], origin=c0, axis=(1, 0, 0), seg=24, hard=[],
                                      orient=False))
            er.add('black', K.revolve([(-0.224, 0.0), (-0.224, 0.2)], origin=c0, axis=(1, 0, 0), seg=18, hard=[],
                                      orient=False))
            for x in np.linspace(0.45, 6.4, 6):
                er.add('steel', K.revolve([(x - 0.04, 0.343), (x - 0.03, 0.356), (x + 0.03, 0.356), (x + 0.04, 0.343)],
                                          origin=c0, axis=(1, 0, 0), seg=24, hard=[], orient=False))
            er.add('steel', K.tube([c0 + (-0.05, 0.355, 0.0), c0 + (6.7, 0.355, 0.0)], 0.022, sides=6))
            if z:
                er.merge(K.stencil(str(j + 1), c0 + (5.6, 0.0, np.sign(z) * 0.342), (0, 0, np.sign(z)), height=0.2))
            cover_at = c0 + np.array([6.95, 0.0, 0.0])
            cover = K.Parts().add(ol, K.revolve([(0.0, 0.352), (0.06, 0.352), (0.16, 0.28), (0.22, 0.0)], origin=cover_at,
                                                axis=(1, 0, 0), seg=24, hard=[1], orient=False))
            covers.append((cover_at, cover))
        er.add(ol, K.cylinder((-2.6, 1.32, 0.0), P0 + (2.3, -0.3, 0.0), 0.11, seg=12, bevel=0.012))
        er.add('chrome', K.cylinder(P0 + (2.0, -0.25, 0.0), P0 + (2.35, -0.3, 0.0), 0.06, seg=10))
        shade(st, er, *[cv for _, cv in covers], against=chassis)
        return st, P0, er.moved(None, -P0), [(at, cv.moved(None, -at)) for at, cv in covers]
    return made('tel_c', make)


def sam_battery_c_like():
    site = Site('sam_battery_c_like')
    g = site.ground
    X = 18.0
    for (x, z, L, Wd, sd) in ((X, 0, 15, 7, 701), (X - 2, -48, 15, 7, 702), (X - 2, 48, 15, 7, 703),
                              (X - 36, -20, 13, 9, 704), (X - 38, 20, 13, 9, 705)):
        g.merge(pad_rect(x, z, L, Wd, sd))
    g.merge(band([(X - 50, 0), (X - 30, 0), (X - 8, 0)], 4.5, y=0.065))
    g.merge(band([(X - 14, -48), (X - 14, 48)], 4.0, y=0.06))
    chassis, _ = chassis_cab6()
    st, H, head = radar_c()
    at = np.array([X, 0.0, 0.0])
    site.put('chassis_cab6', chassis, at)
    site.put('radar_c', st, at)
    site.decal(numbers('411', cab='cabover', xf=3.8), at)
    site.parts.append(Part('radar_head', 'scan', at + H, local=head, axis=[0, 1, 0], sweep_deg=120.0, period_s=6.0,
                           when='radar'))
    st, P0, erector, covers = tel_c()
    for k, z in ((1, -48.0), (2, 48.0)):
        at = np.array([X - 2, 0.0, z])
        site.put('chassis_cab6', chassis, at)
        site.put('tel_c', st, at)
        site.decal(numbers(f'41{k + 3}', cab='cabover', xf=3.8), at)
        site.parts.append(Part(f'tel_{k}_erector', 'erect', at + P0, group=f'tel_{k}', share='tel_c_erector',
                               local=erector, axis=[0, 0, 1], rest_deg=0.0, max_deg=C_ERECT, when='engaging'))
        for j, (cover_at, cover) in enumerate(covers):
            site.parts.append(Part(f'tel_{k}_round_{j + 1}', 'round', at + cover_at, parent=f'tel_{k}_erector',
                                   group=f'tel_{k}', share=f'tel_c_cover_{j + 1}', local=cover, order=(k - 1) + 2 * j,
                                   tip=at + cover_at, munition='sam_missile_c_like'))
        g.merge(cable((X - 3.0, 0, z * 0.08), (X - 6.0, 0, z * 0.95), 710 + k))
    cargo_at(site, (X - 36, 0, -20), 0.0, '418')
    g.merge(drape_net((X - 36.3, 0, -20), (10.2, 5.8), 2.75, foot=(8.0, 2.7), seed=730))
    van_at(site, (X - 38, 0, 20), 0.0, '416')
    g.merge(drape_net((X - 38.3, 0, 20), (10.2, 5.8), 3.45, foot=(8.0, 2.7), seed=731))
    generator_at(site, (X - 22, 0, -4), 0.0, '417')
    g.merge(drape_net((X - 22.3, 0, -4), (10.0, 5.6), 3.05, foot=(8.0, 2.7), seed=742))
    g.merge(cable((X - 18.5, 0, -4.0), (X - 4.0, 0, -0.5), 743))
    return site


# ---- the portable launcher position (no figures) ---------------------------------------------

TUBE_L = 1.68


def launch_tube():
    """The portable launch tube along +X, its middle at the origin: end covers, a sight on the
    left, a grip and battery unit underneath, a carrying strap."""
    P = K.Parts()
    L, r = TUBE_L, 0.05
    x0 = -L / 2
    prof, hard = K.fillet([(x0, 0.0), (x0, 1.3 * r), (x0 + 0.1, 1.3 * r), (x0 + 0.13, r), (L / 2 - 0.12, r),
                           (L / 2 - 0.09, 1.32 * r), (L / 2, 1.32 * r), (L / 2, 0.0)],
                          [0, 0.006, 0.006, 0.006, 0.006, 0.006, 0.006, 0])
    P.add('paint_olive', K.revolve(prof, axis=(1, 0, 0), seg=16, hard=hard, orient=False))
    P.add('black', K.revolve([(L / 2 + 0.004, 1.25 * r), (L / 2 + 0.004, 0.0)], axis=(1, 0, 0), seg=16, hard=[],
                             orient=False))
    P.add('black', K.revolve([(x0 - 0.004, 0.0), (x0 - 0.004, 1.25 * r)], axis=(1, 0, 0), seg=16, hard=[], orient=False))
    for x in (-0.55, 0.3):
        P.add('steel', K.revolve([(x - 0.012, r), (x - 0.008, r + 0.006), (x + 0.008, r + 0.006), (x + 0.012, r)],
                                 axis=(1, 0, 0), seg=16, hard=[], orient=False))
    P.add('paint_olive', K.block((0.12, 0.055, -0.075), (0.2, 0.07, 0.05), 0.01))
    P.add('glass', K.quad([(0.019, 0.03, -0.09), (0.019, 0.03, -0.06), (0.019, 0.08, -0.06), (0.019, 0.08, -0.09)],
                          (-1, 0, 0)))
    P.add('paint_olive', K.block((0.05, -0.12, 0.0), (0.06, 0.16, 0.04), 0.012, R=Rz(-15.0)))
    P.add('steel', K.tube(K.fillet_path([(0.1, -0.05, 0.0), (0.12, -0.11, 0.0), (0.2, -0.11, 0.0), (0.2, -0.05, 0.0)],
                                        0.02, 2), 0.006, sides=5))
    P.add('steel', K.cylinder((0.26, -0.075, -0.05), (0.26, -0.075, 0.05), 0.03, seg=10, bevel=0.005))
    strap = [(-0.55, 0.0, 0.055), (-0.3, -0.04, 0.09), (0.05, -0.05, 0.095), (0.3, 0.0, 0.055)]
    P.add('cable', K.tube(strap, 0.006, sides=4))
    return P


def manpads_team_like():
    site = Site('manpads_team_like')
    rng = np.random.default_rng(801)
    g = site.ground
    g.merge(pad(2.7, 802, y=0.03, seg=32, wobble=0.08))
    g.merge(K.sandbag_ring((0, 0, 0), 2.1, 3, rng, gap_deg=(150, 210)))
    # The tripod rest (static) and its turning head, in the place the launcher has always stood.
    m_at = np.array([0.3, 0.0, 0.25])
    up = 22.0
    d = Rz(up) @ np.array([1.0, 0, 0])
    tube_c = np.array([0.06, 0.97, 0.19]) + (0, 0.1, 0.03) + d * 0.38
    tri, hd = K.Parts(), K.Parts()
    top = m_at + (0.0, 0.98, 0.0)
    tri.add('steel', K.cylinder(m_at + (0.0, 0.5, 0.0), top, 0.035, seg=10, bevel=0.005))
    tri.add('paint_olive', K.cylinder(m_at + (0.0, 0.48, 0.0), m_at + (0.0, 0.62, 0.0), 0.06, seg=12, bevel=0.01))
    for a in (30.0, 150.0, 270.0):
        foot = m_at + Ry(a) @ np.array([0.62, 0.0, 0.0])
        tri.add('paint_olive', K.tube([m_at + (0.0, 0.55, 0.0), foot + (0.0, 0.03, 0.0)], 0.02, sides=8))
        tri.add('steel', K.revolve([(0.0, 0.0), (0.0, 0.06), (0.02, 0.05), (0.03, 0.0)], origin=foot, axis=(0, 1, 0),
                                   seg=10, hard=[1, 2], orient=False))
    hd.add('paint_olive', K.cylinder(top - (0.0, 0.02, 0.0), top + (0.0, 0.06, 0.0), 0.055, seg=12, bevel=0.01))
    cradle = m_at + tube_c + d * (-0.2)
    arm_end = cradle - (0.0, 0.08, 0.0)
    hd.add('paint_olive', K.tube([top + (0.0, 0.04, 0.0), arm_end], 0.022, sides=8))
    hd.add('paint_olive', K.block(arm_end + (0.0, 0.0, 0.0), (0.12, 0.03, 0.15), 0.008, R=Rz(up)))
    for s in (-1.0, 1.0):
        hd.add('paint_olive', K.block(cradle + Rz(up) @ np.array([0.0, -0.02, s * 0.068]), (0.1, 0.09, 0.015), 0.004,
                                      R=Rz(up)))
    hd.add('steel', K.tube(K.fillet_path([top + (0.03, 0.02, 0.0), top + (-0.12, 0.0, 0.05), top + (-0.22, -0.05, 0.05)],
                                         0.03, 2), 0.01, sides=5))
    tube = launch_tube().moved(Rz(up), m_at + tube_c)
    spare_c = np.array([-0.6, 0.12, -1.25])
    spare = launch_tube().moved(Ry(-20.0), spare_c)
    case = K.Parts()
    ol = 'paint_olive'
    case.add(ol, K.rbox((-0.93, 0.0, -0.11), (0.93, 0.06, 0.11), 0.01))
    for s in (-1.0, 1.0):
        case.add(ol, K.rbox((-0.93, 0.0, s * 0.11 - 0.012), (0.93, 0.15, s * 0.11 + 0.012), 0.006))
        case.add(ol, K.rbox((s * 0.93 - 0.012, 0.0, -0.11), (s * 0.93 + 0.012, 0.15, 0.11), 0.006))
        case.add('black', K.rbox((s * 0.5 - 0.05, 0.06, -0.09), (s * 0.5 + 0.05, 0.072, 0.09), 0.004))
    case.add(ol, K.rbox((-0.93, 0.0, -0.42), (0.93, 0.025, -0.2), 0.006))
    case = case.moved(Ry(-20.0), (spare_c[0], 0.0, spare_c[2]))
    props = K.Parts()
    for k, (x, z, y) in enumerate(((-1.15, 0.85, 0.0), (-1.15, 0.85, 0.24), (-0.65, 1.05, 0.0))):
        props.add(ol, K.rbox((x - 0.22, y, z - 0.15), (x + 0.22, y + 0.24, z + 0.15), 0.015))
        props.merge(K.handle((x - 0.08, y + 0.24, z), (x + 0.08, y + 0.24, z), (0, 1, 0), stand=0.03, r=0.008))
        props.merge(K.stencil(str(k + 7), (x, y + 0.12, z + 0.152), (0, 0, 1), height=0.1))
    radio = np.array([-1.25, 0.0, 0.15])
    props.add(ol, K.rbox(radio + (-0.16, 0.0, -0.09), radio + (0.16, 0.42, 0.09), 0.02))
    props.add('black', K.rbox(radio + (-0.13, 0.3, 0.09), radio + (0.13, 0.4, 0.095)))
    for k in range(3):
        props.add('black', K.cylinder(radio + (-0.08 + 0.08 * k, 0.33, 0.095), radio + (-0.08 + 0.08 * k, 0.33, 0.12),
                                      0.015, seg=8))
    props.add('paint_olive', K.cylinder(radio + (0.1, 0.42, -0.04), radio + (0.1, 0.48, -0.04), 0.02, seg=8))
    props.add('antenna', K.tube([radio + (0.1, 0.48, -0.04), radio + (0.12, 1.75, -0.05)], 0.006, sides=5))
    props.add('black', K.rbox(radio + (0.22, 0.0, 0.0), radio + (0.42, 0.06, 0.07), 0.015))
    props.add('cable', K.tube(K.fillet_path([radio + (0.13, 0.25, 0.09), radio + (0.2, 0.05, 0.12), radio + (0.3, 0.06, 0.05)],
                                            0.04, 3), 0.006, sides=4))
    shade(tri, hd, tube, spare, case, props)
    g.merge(tri, case, props)
    g.merge(K.jerrycan((-3.2, 0.03, 1.4), 0.4))
    for k in range(3):
        g.merge(K.crate((-3.8 + 0.05 * k, 0.03 + 0.5 * (k == 2), -0.4 + 0.65 * (k == 1)), (0.9, 0.5, 0.6), 0.1 * k))
    g.merge(drape_net((-3.6, 0, -0.1), (3.6, 3.2), 1.35, foot=(1.4, 1.4), seed=811))
    site.parts.append(Part('launcher_mount', 'train', m_at, group='mount', local=hd.moved(None, -m_at), axis=[0, 1, 0],
                           when='engaging'))
    c = m_at + tube_c
    site.parts.append(Part('mount_round', 'round', c, parent='launcher_mount', group='mount', local=tube.moved(None, -c),
                           order=0, tip=c + d * (TUBE_L / 2), munition='manpads_missile_like'))
    site.parts.append(Part('spare_round', 'round', spare_c, group='mount', local=spare.moved(None, -spare_c), order=1,
                           tip=spare_c + Ry(-20) @ np.array([TUBE_L / 2, 0, 0]), munition='manpads_missile_like'))
    return site


# ---- writing ---------------------------------------------------------------------------------

BUILDS = {'sam_site_a_like': sam_site_a_like, 'sam_site_b_like': sam_site_b_like, 'sam_battery_c_like': sam_battery_c_like,
          'manpads_team_like': manpads_team_like}
ORDER = tuple(BUILDS)


def build_glb(build):
    site = build()
    mats = materials()
    g = Gltf(f'AeroDT {Path(TOOL).name}')
    root = g.root(site.name)

    def write(name, parts, *, translation=None, parent=root, extras=None):
        mesh = K.KitMesh()
        parts.into(mesh)
        idx = g.mesh(name, mesh, mats, translation=translation, parent=parent, extras=extras)
        return idx, sum(len(I) for *_, I in mesh.primitives())

    def attach(name, mesh_index, translation, *, rotation=None, parent=root, extras=None):
        node = {'name': name, 'mesh': mesh_index, 'translation': [float(v) for v in translation]}
        if rotation is not None:
            node['rotation'] = rotation
        if extras:
            node['extras'] = extras
        g.doc['nodes'].append(node)
        index = len(g.doc['nodes']) - 1
        g.doc['nodes'][parent].setdefault('children', []).append(index)
        return index

    total, stored = 0, 0
    _, n = write(site.name, site.ground)
    total, stored = total + n, stored + n
    pts = [points(site.ground)]
    meshes, seen = {}, {}
    for key, at, yaw in site.places:
        seen[key] = seen.get(key, 0) + 1
        name = f'{key}_{seen[key]}'
        rot = yaw_quaternion(yaw) if yaw else None
        if key in meshes:
            attach(name, meshes[key][0], at, rotation=rot)
        else:
            idx, n = write(name, site.kinds[key], translation=at)
            if rot:
                g.doc['nodes'][idx]['rotation'] = rot
            meshes[key] = (g.doc['nodes'][idx]['mesh'], n)
            stored += n
        total += meshes[key][1]
        pts.append(points(site.kinds[key]) @ Ry(yaw).T + at)
    nodes, pivots = {}, {}
    for part in site.parts:
        parent = nodes[part.parent] if part.parent else root
        base = pivots[part.parent] if part.parent else np.zeros(3)
        extras = {'aerodt_ground_part': part.record()}
        key = part.share or part.node
        if key in meshes:
            idx = attach(part.node, meshes[key][0], part.pivot - base, parent=parent, extras=extras)
        else:
            idx, n = write(part.node, part.local, translation=part.pivot - base, parent=parent, extras=extras)
            meshes[key] = (g.doc['nodes'][idx]['mesh'], n)
            stored += n
        total += meshes[key][1]
        nodes[part.node], pivots[part.node] = idx, part.pivot
        pts.append(points(part.local) + part.pivot)
    K.finish(g, mats)
    raw = g.bytes()
    P = np.concatenate(pts)
    lo, hi = P.min(axis=0), P.max(axis=0)
    size = hi - lo
    return raw, {'triangles': int(total), 'stored_triangles': int(stored),
                 'extent': {'x': round(float(size[0]), 3), 'y': round(float(hi[1]), 3), 'z': round(float(size[2]), 3)},
                 'bounds': {'min': r3(lo), 'max': r3(hi)},
                 'materials': len(g.doc['materials']), 'images': len(g.doc.get('images', [])),
                 'ground_parts': [p.record() for p in site.parts]}


SPECS = {
    'sam_site_a_like': dict(
        title='방공기지 A형',
        note=('A fictional short-range air-defence battery for the game-like demo: a radar trailer in the middle of a cleared '
              'pad (an equipment cabin with door, folding step, roof rails and ladder on a two-bogie trailer with its jacks '
              'let down; on the turning head a wide parabolic-cylinder reflector with its feed bar and a small dish on a '
              'mast), four twin-rail launchers on jacked cruciform bases on the diagonals 55 m out, each in a horseshoe '
              'earth bank open toward the radar, with a turntable, an operator cab and two rails carrying a generic round '
              'each (a slim body with crossed wings and tail fins); ground cables and tracks, a generator truck, a control '
              'van and two cargo trucks under canvas. Generic shapes; no real system or unit.')),
    'sam_site_b_like': dict(
        title='장거리 방공기지 B형',
        note=('A fictional long-range air-defence site for the game-like demo: a tracking radar (a cabin on a turntable with a '
              'large dish on yoke arms at its front and a smaller dish on the roof, ladder and rails) on a concrete base, '
              'six long single-rail launchers on a 92 m hexagon, each on a jacked platform on a concrete pad with an earth '
              'bank behind it, a turntable with a cab and a box-girder rail carrying a long generic round (crossed long '
              'wings and tail fins); a ring road with spurs, two control vans, a generator truck and a transloader '
              'with a spare round. Generic shapes; no real site.')),
    'sam_battery_c_like': dict(
        title='이동식 방공포대 C형',
        note=('A fictional mobile air-defence battery for the game-like demo: a six-wheeled radar truck with an equipment '
              'shelter, a telescopic mast and a tilted flat panel antenna on a turntable, two six-wheeled launcher trucks '
              '48 m to either side, each with three box canisters on an erector hinged at the rear (stowed as authored, '
              'raised to fire; the canisters\' front covers are the rounds), jacks let down, earth hardstands and tracks, '
              'and a cargo truck, a van and a generator truck under camouflage nets. Generic shapes; no real unit.')),
    'manpads_team_like': dict(
        title='휴대용 방공조',
        note=('An unmanned portable air-defence position for the game-like demo: a sandbagged scrape open at the back with '
              'the launch tube resting on a tripod mount that turns, a spare tube in its open case, ammunition boxes, a '
              'radio set with its antenna, and a net shelter over stores behind the position. No figures; generic '
              'shapes; no unit markings.')),
}


EVIDENCE = Path(__file__).resolve().parents[3] / 'data/workspace/visual_assets'


def evidence(asset_id, digest):
    """Validation recorded for exactly these bytes, or nothing."""
    found = {}
    report = EVIDENCE / 'gltf' / f'{asset_id}.json'
    if report.is_file():
        record = json.loads(report.read_text(encoding='utf-8'))
        if record.get('sha256') == digest:
            found['gltf'] = record
    receipt = EVIDENCE / 'browser' / f'{asset_id}.json'
    if receipt.is_file():
        record = json.loads(receipt.read_text(encoding='utf-8'))
        if record.get('sha256') == digest:
            found['browser'] = record
            image = receipt.with_suffix('.jpg')
            if record.get('status') == 'passed' and image.is_file():
                found['thumbnail'] = image.read_bytes()
    return found


PARTS_NOTE = ('Nodes the map moves, each authored at its rest pose with its origin at the pivot (`at`, model space, '
              'glTF axes). The map applies rotation(axis, angle - rest_deg) on top of the authored matrix. spin/scan: '
              'a radar head turning or sweeping while its radar is on; train: yaw toward the engaged target (0 = +X); '
              'elevate/erect: pitch about +Z, positive raising the +X end, from rest_deg to max_deg while engaging; '
              'round: shown while loaded (rounds with order < missiles remaining), `tip` the nose at rest, '
              '`munition` the asset that flies when it is fired.')


def metadata(spec, figures):
    extent = figures['extent']
    return {
        'title': spec['title'],
        'source': {'provider': 'aerodt', 'url': '', 'original_file': None,
                   'note': f'Procedural model generated by {TOOL}'},
        'rights': {'label': 'AeroDT own work', 'credit': 'AeroDT procedural model', 'url': '',
                   'public_export': True,
                   'note': 'Generated in this repository from public general arrangements; no third-party geometry or texture.'},
        'representation': 'mission_visualization',
        'aliases': [],
        'display': {'reference_extent_m': round(max(extent['x'], extent['z']), 2), 'forward_axis': '+X', 'up_axis': '+Y',
                    'right_axis': '+Z (starboard)', 'origin': 'ground centre',
                    'origin_detail': 'y = 0 is the ground surface at the centre of the footprint; foundations and berms '
                                     'run 1.5 m below it',
                    'scale_basis': 'metres, generic display proportions',
                    'extent': {'length_x': extent['x'], 'height_y': extent['y'], 'width_z': extent['z']},
                    'bounds': figures['bounds'],
                    'note': spec['note']},
        'ground_parts': {'note': PARTS_NOTE, 'parts': figures['ground_parts']},
        'conversion': {'operation': 'procedural_build', 'tool': TOOL,
                       'note': 'Written by the tool from its constants; running it again writes the same bytes. Game-style '
                               'display models from the shared hard-surface kit (ground_kit.py): bevelled solids, PBR '
                               'metallic-roughness materials with tiling base colour, normal and occlusion-roughness-metallic '
                               'images painted by the tools, ambient occlusion and low-down dirt as vertex colours; equipment '
                               'that repeats is one mesh drawn by several nodes.'},
    }


def register(asset_id, raw, figures):
    from asset_library import LIBRARY, add_asset, write_json
    digest = hashlib.sha256(raw).hexdigest()
    found = evidence(asset_id, digest)
    folder = LIBRARY / CATEGORY / asset_id
    model = folder / 'model.glb'
    if model.is_file() and model.read_bytes() != raw:
        model.unlink()           # this tool owns the asset: a new build replaces the old bytes
    add_asset(LIBRARY, asset_id, CATEGORY, raw, metadata(SPECS[asset_id], figures), found.get('thumbnail'))
    path = folder / 'asset.json'
    meta = json.loads(path.read_text(encoding='utf-8'))
    meta['geometry']['triangles'] = figures['triangles']
    meta['validation'] = {'container': 'passed', 'gltf_validator': 'not_run', 'browser': 'not_run'}
    if 'gltf' in found:
        issues = found['gltf']['issues']
        meta['validation'].update({'gltf_validator': 'passed' if issues['numErrors'] == 0 else 'failed',
                                   'gltf_validator_version': found['gltf']['validator'],
                                   'gltf_errors': issues['numErrors'], 'gltf_warnings': issues['numWarnings']})
    if 'browser' in found:
        proof = found['browser']
        meta['validation'].update({'browser': proof['status'], 'browser_scope': proof.get('scope', 'failed'),
                                   'browser_sha256': digest})
        if proof['status'] == 'passed':
            meta['display']['browser_measured_extent'] = round(proof['native_extent'], 4)
            meta['geometry']['rendered_triangles'] = proof['triangles']
    write_json(path, meta)
    return meta


def place(items, item, key):
    """Insert before the first item that sorts after it; every other item keeps its place."""
    items.insert(next((k for k, x in enumerate(items) if key(x) > key(item)), len(items)), item)


def catalogue_rows(ids):
    """Only these assets' rows change in catalog.json and web_catalog.json: other assets'
    metadata may hold someone else's unfinished work, so the files are not re-derived whole."""
    from asset_library import LIBRARY, eligible_for_web, write_json
    path = LIBRARY / 'catalog.json'
    catalog = json.loads(path.read_text(encoding='utf-8'))
    have = {row['asset_id'] for row in catalog['assets']}
    for asset_id in ids:
        if asset_id not in have:
            place(catalog['assets'], {'asset_id': asset_id, 'metadata': f'{CATEGORY}/{asset_id}/asset.json'},
                  lambda x: x['asset_id'])
    write_json(path, catalog)
    path = LIBRARY / 'web_catalog.json'
    web = json.loads(path.read_text(encoding='utf-8'))
    web['assets'] = [row for row in web['assets'] if row['asset_id'] not in ids]
    web['excluded'] = [x for x in web['excluded'] if x not in ids]
    for asset_id in ids:
        meta = json.loads((LIBRARY / CATEGORY / asset_id / 'asset.json').read_text(encoding='utf-8'))
        if eligible_for_web(meta):
            base = f'{CATEGORY}/{asset_id}'
            place(web['assets'], {'asset_id': asset_id, 'title': meta['title'], 'category': meta['category'],
                                  'metadata': f'{base}/asset.json', 'model': f'{base}/model.glb',
                                  'thumbnail': f'{base}/thumbnail.jpg', 'attribution': f'{base}/attribution.txt',
                                  'sha256': meta['model']['sha256']}, lambda x: x['metadata'])
        else:
            place(web['excluded'], asset_id, lambda x: x)
    write_json(path, web)
    return [row['asset_id'] for row in web['assets'] if row['asset_id'] in ids]


def main():
    parser = argparse.ArgumentParser(description=__doc__.split('\n\n')[0])
    parser.add_argument('--out', type=Path, help='only write <id>.glb files here; register nothing')
    parser.add_argument('--only', default=','.join(ORDER))
    args = parser.parse_args()
    ids = [x for x in args.only.split(',') if x]
    built = {}
    for asset_id in ids:
        raw, figures = build_glb(BUILDS[asset_id])
        built[asset_id] = (raw, figures)
        summary = {k: v for k, v in figures.items() if k != 'ground_parts'}
        print(json.dumps({'asset_id': asset_id, 'bytes': len(raw), 'sha256': hashlib.sha256(raw).hexdigest(),
                          'parts': len(figures['ground_parts']), **summary}))
    if args.out:
        args.out.mkdir(parents=True, exist_ok=True)
        for asset_id, (raw, _) in built.items():
            (args.out / f'{asset_id}.glb').write_bytes(raw)
        return
    for asset_id, (raw, figures) in built.items():
        meta = register(asset_id, raw, figures)
        print(json.dumps({'registered': asset_id,
                          'validation': {k: meta['validation'][k] for k in ('gltf_validator', 'browser')},
                          'thumbnail': bool(meta.get('thumbnail'))}))
    print(json.dumps({'web_catalog': catalogue_rows(ids)}))
    from asset_library import LIBRARY, validate_library
    report = validate_library(LIBRARY)
    mine = [e for e in report['errors'] if e.split(':')[0] in ids]
    print(json.dumps({'assets': report['assets'], 'errors_here': mine,
                      'errors_elsewhere': len(report['errors']) - len(mine)}))
    if mine:
        raise SystemExit(1)


if __name__ == '__main__':
    main()
