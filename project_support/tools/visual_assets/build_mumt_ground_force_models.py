"""Build the MUM-T MissionSim ground targets and register them in the visual-asset library.

The LAH helicopter MissionSim (DSS_KU's SIM, digital_twin/contracts/mumt.py TARGET_TYPES) has six
kinds of ground target. These are game-style display models for them, made here part by part from
the shared hard-surface kit (ground_kit.py); no third-party 3D model, drawing or texture is copied,
so AeroDT owns the result. They are generic, fictional look-alikes of the kinds of equipment, built
to plausible overall sizes for each kind, not replicas or surveys of any real vehicle, and carry no
real unit markings (stencilled numbers only). No person is modelled.

    tank_like            전차 (type 1)       a tracked battle tank with a low cast-dome turret
    apc_like             장갑차 (type 2)     an 8x8 wheeled armoured carrier with a small gun turret
    mrl_truck_like       방사포 (type 3)     a 6x6 truck with a 30-tube rocket pack
    howitzer_like        곡사포 (type 4)     a tracked self-propelled howitzer
    aa_gun_like          고정고사포 (type 5) a quad anti-aircraft machine gun in a sandbagged emplacement
    infantry_squad_like  경계초소 (type 6)   an unmanned guard post: a timber watchtower, a sandbagged hut
                                            under a net, a barrier and a radio mast (the id is the one the
                                            map draws type 6 with)

Axes are glTF's: +X the front, +Y up, +Z starboard (right), metres. The origin is on the
ground (y = 0) at the centre of the footprint. A dirt skirt under each vehicle (and the berm
under the emplacement) runs about 1.5 m below the ground so a model set on a slope does not float.

Parts the map moves are glTF nodes of their own, authored in their rest pose, with the pivot as
the node origin; each node's extras.aerodt_ground_part and the asset's ground_parts describe it
(the shared MUM-T ground-model contract): a turret or mount that trains ('train', about +Y), a
gun, barrel or launcher that elevates ('elevate', about +Z; a positive angle raises the +X end;
rest_deg is the authored pose, max_deg the raised pose).

Surfaces are bevelled solids, turned parts, lugged wheels and tracks of separate links from
ground_kit.py, painted with its seamless weathered materials (texture coordinates in metres);
vertex colours carry ambient occlusion baked at the rest pose and dust low down. Running the tool
again writes the same bytes.

Validation is read, never invented: a Khronos validator report in
data/workspace/visual_assets/gltf/<id>.json and a browser receipt with the thumbnail it rendered
in data/workspace/visual_assets/browser/<id>.json|.jpg (check_mumt_ground_force_models.cjs
writes both) count only when their sha256 is that of the model built.

    python project_support/tools/visual_assets/build_mumt_ground_force_models.py --out DIR  # only write GLBs
    node   project_support/tools/visual_assets/check_mumt_ground_force_models.cjs DIR       # validate, render
    python project_support/tools/visual_assets/build_mumt_ground_force_models.py            # build and register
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
import ground_kit as K  # noqa: E402
from aircraft_surfaces import Gltf, Surface, unit  # noqa: E402
from ground_kit import (KitMesh, Parts, block, cylinder, fillet_path, quad, rbox, revolve, rloft, rslab,  # noqa: E402
                        rz, tube)

TOOL = 'project_support/tools/visual_assets/build_mumt_ground_force_models.py'
CATEGORY = 'ground/military'
DEG = math.pi / 180
NO_SHADE = frozenset({'shadow', 'decal'})     # flat stickers: no baked shading, not occluders


# ---- outlines and the below-ground skirt ------------------------------------------------------

def rect(w, y0, y1):
    return [(-w, y0), (w, y0), (w, y1), (-w, y1)]


def chamfer(w, y0, y1, c):
    return [(-w, y0), (w, y0), (w, y1 - c), (w - c, y1), (-w + c, y1), (-w, y1 - c)]


def hexagon(wb, yb, wm, ym, wt, yt):
    return [(-wb, yb), (wb, yb), (wm, ym), (wt, yt), (-wt, yt), (-wm, ym)]


def poly(P, out):
    """A flat convex polygon (points in order) whose normal points along `out`."""
    P = np.asarray(P, float)
    n = np.zeros(3)
    for a, b in zip(P, np.roll(P, -1, axis=0)):
        n += np.array([(a[1] - b[1]) * (a[2] + b[2]), (a[2] - b[2]) * (a[0] + b[0]), (a[0] - b[0]) * (a[1] + b[1])])
    if np.linalg.norm(n) < 1e-10:
        return None
    n = unit(n)
    if np.dot(n, out) < 0:
        n = -n
    I = [[0, k, k + 1] for k in range(1, len(P) - 1)]
    return Surface(P, np.broadcast_to(n, P.shape).copy(), np.zeros((len(P), 2)), I)


def loft_solid(rings, caps=(True, True)):
    """A convex solid through rings of points (each the same count, in the same order), with flat
    faces."""
    rings = [np.asarray(r, float) for r in rings]
    centre = np.concatenate(rings).mean(axis=0)
    out, m = [], len(rings[0])
    for a, b in zip(rings[:-1], rings[1:]):
        for j in range(m):
            pts = []
            for p in (a[j], a[(j + 1) % m], b[(j + 1) % m], b[j]):
                if not pts or np.linalg.norm(p - pts[-1]) > 1e-9:
                    pts.append(p)
            if len(pts) > 3 and np.linalg.norm(pts[-1] - pts[0]) < 1e-9:
                pts.pop()
            if len(pts) < 3:
                continue
            pts = np.array(pts)
            out.append(poly(pts, pts.mean(axis=0) - centre))
    if caps[0]:
        out.append(poly(rings[0], rings[0].mean(axis=0) - rings[1].mean(axis=0)))
    if caps[1]:
        out.append(poly(rings[-1], rings[-1].mean(axis=0) - rings[-2].mean(axis=0)))
    return [s for s in out if s is not None]


def skirt(x0, x1, z0, z1, *, margin=0.1, flare=0.35, depth=1.5, top=-0.02):
    """A dirt skirt under a vehicle, flaring out a little below the ground, so a model on a slope
    is seated in the ground rather than floating over it. It goes in the model's own
    `ground_skirt` node: a map that does not depth-test models against the terrain (Cesium then
    clears the globe's depth first) can hide that node."""
    a = [(x0 - margin, top, z0 - margin), (x1 + margin, top, z0 - margin), (x1 + margin, top, z1 + margin),
         (x0 - margin, top, z1 + margin)]
    f = margin + flare
    b = [(x0 - f, top - depth, z0 - f), (x1 + f, top - depth, z0 - f), (x1 + f, top - depth, z1 + f),
         (x0 - f, top - depth, z1 + f)]
    return KitMesh().put(Parts().add('skirt', K.planar(loft_solid([b, a]))))


# ---- fittings ---------------------------------------------------------------------------------

def ground_blob(centre, length, width, yaw=0.0, *, y=0.015, grow=1.3, n=28):
    """The kit's soft dark patch on the ground under a model (its 'shadow' image), cut as an
    ellipse: seen from low down, where the image's soft edge is blurred away, it stays round
    instead of showing as a sharp rectangle."""
    c = np.asarray(centre, float)
    th = np.linspace(0, 2 * math.pi, n, endpoint=False)
    a, b = length * grow / 2, width * grow / 2
    rim = np.stack([a * np.cos(th), np.full(n, y), b * np.sin(th)], 1) @ K.ry(yaw).T + c
    P = np.vstack([c + (0.0, y, 0.0), rim])
    UV = np.vstack([[0.5, 0.5], np.stack([0.5 + 0.5 * np.cos(th), 0.5 + 0.5 * np.sin(th)], 1)])
    I = [[0, 1 + k, 1 + (k + 1) % n] for k in range(n)]
    return Parts().add('shadow', Surface(P, np.tile([0.0, 1.0, 0.0], (n + 1, 1)), UV, I))


def face_disc(centre, normal, r, *, seg=16, material='bore'):
    """A flat round face: a lens, or the mouth of a tube seen end on."""
    return Parts().add(material, revolve([(0.0, r), (0.0, 0.0)], origin=centre, axis=normal, seg=seg, orient=False))


def bore(muzzle, direction, r, *, depth=0.3, seg=16):
    """The dark inside of a muzzle or a tube mouth."""
    return Parts().add('bore', revolve([(0.0, r), (-depth, r), (-depth, 0.0)], origin=muzzle, axis=direction,
                                       seg=seg, hard=[1], orient=False))


def turned(stations, origin, direction, *, seg=24, material='paint', mouth=None):
    """A turned part (a barrel, a cap) through stations (a, r) along `direction` from `origin`,
    closed at its start; its end is a ring round a dark mouth of radius `mouth`, or closed."""
    d = unit(np.asarray(direction, float))
    prof = [(stations[0][0], 0.0)] + [tuple(s) for s in stations] + [(stations[-1][0], mouth or 0.0)]
    P = Parts().add(material, revolve(prof, origin=origin, axis=d, seg=seg, smooth_deg=40.0, orient=False))
    if mouth:
        span = stations[-1][0] - stations[0][0]
        P.merge(bore(np.asarray(origin, float) + d * stations[-1][0], d, mouth, depth=min(0.35, 0.6 * span), seg=seg))
    return P


def dome(profile, split, origin, *, hard=(1,), seg=48, material='paint'):
    """A part turned about +Y through `profile` (as revolve): the band up to point `split` keeps
    the turned texture coordinates, the cap above it takes them from above, so the paint does not
    pinch into a star at the crown. Split where the profile runs straight or folds."""
    band = revolve(profile[:split + 1], origin=origin, axis=(0, 1, 0), up=(1, 0, 0), seg=seg, hard=list(hard),
                   orient=False)
    cap = revolve(profile[split:], origin=origin, axis=(0, 1, 0), up=(1, 0, 0), seg=seg, hard=[], orient=False)
    return Parts().add(material, band, [Surface(s.P, s.N, K.planar_uv(s.P, 1), s.I, s.C) for s in cap])


def round_hatch(centre, r, *, up=(0.0, 1.0, 0.0), hinge=(1.0, 0.0, 0.0), material='paint'):
    """A round hatch lid on a short collar, its hinge on the side away from `hinge`."""
    c = np.asarray(centre, float)
    u = unit(np.asarray(up, float))
    h = unit(np.asarray(hinge, float))
    s = unit(np.cross(u, h))
    P = Parts().add(material, revolve([(-0.04, 0.0), (-0.04, r * 1.06), (0.0, r * 1.06), (0.0, r), (0.03, r * 0.98),
                                       (0.045, r * 0.82), (0.052, 0.0)], origin=c, axis=u, seg=28,
                                      hard=[1, 2, 3, 4], orient=False))
    P.merge(K.hinge(c - h * r * 0.92 + u * 0.035, s, 0.18, 0.022, material=material))
    P.merge(K.handle(c + h * r * 0.4 + u * 0.05 - s * 0.07, c + h * r * 0.4 + u * 0.05 + s * 0.07, u, stand=0.03,
                     r=0.009))
    return P


def periscope(centre, facing, *, w=0.16, h=0.09, d=0.1, material='paint'):
    """A vision block: an armoured box with its glass toward `facing` under a little hood."""
    c = np.asarray(centre, float)
    f = unit(np.asarray(facing, float))
    R = K.frame(f)
    s, u = R[:, 2], R[:, 1]
    P = Parts().add(material, block(c, (d, h, w), 0.01, R=R))
    o = c + f * (d / 2 + 0.002)
    P.add('glass', quad([o - s * w * 0.38 - u * h * 0.28, o + s * w * 0.38 - u * h * 0.28,
                         o + s * w * 0.38 + u * h * 0.28, o - s * w * 0.38 + u * h * 0.28], f))
    P.add(material, block(c + u * (h / 2 + 0.011) + f * 0.015, (d + 0.05, 0.022, w + 0.03), 0.006, R=R))
    return P


def smoke_cluster(base, outward, *, n=4, r=0.038, length=0.22, tilt=0.45, material='paint'):
    """Smoke-grenade cups on a bracket, pointing out and up."""
    b = np.asarray(base, float)
    o = unit(np.asarray(outward, float))
    d = unit(o * math.cos(tilt) + np.array([0.0, math.sin(tilt), 0.0]))
    R = K.frame(d)
    s, u = R[:, 2], R[:, 1]
    P = Parts().add(material, block(b, (0.04, 4.8 * r, 4.8 * r), 0.006, R=R))
    for k in range(n):
        p0 = b + s * ((k % 2) - 0.5) * 2.2 * r + u * ((k // 2) - 0.5) * 2.2 * r
        P.add(material, cylinder(p0, p0 + d * length, r, seg=12, bevel=0.006))
        P.merge(face_disc(p0 + d * (length + 0.001), d, r * 0.78, seg=12))
    return P


def louvres(x0, x1, z0, z1, y, n, *, angle=0.3, material='paint'):
    """A grille in a deck at height y: slats leaning `angle` in a frame over a dark recess."""
    P = Parts().add('black', rbox((x0, y - 0.03, z0), (x1, y + 0.004, z1)))
    for a, b in (((x0 - 0.04, z0 - 0.04), (x0, z1 + 0.04)), ((x1, z0 - 0.04), (x1 + 0.04, z1 + 0.04)),
                 ((x0, z0 - 0.04), (x1, z0)), ((x0, z1), (x1, z1 + 0.04))):
        P.add(material, rbox((a[0], y - 0.01, a[1]), (b[0], y + 0.03, b[1]), 0.008))
    for k in range(n):
        x = x0 + (k + 0.5) * (x1 - x0) / n
        P.add(material, block((x, y + 0.018, (z0 + z1) / 2), (0.045, 0.03, z1 - z0 - 0.02), 0.006, R=rz(angle)))
    return P


def stowage_box(lo, hi, *, face=None, material='paint', r=0.025, latches=2):
    """A bolted-on box; on the side toward `face` (+-x or +-z) its lid line and latches."""
    lo, hi = np.asarray(lo, float), np.asarray(hi, float)
    P = Parts().add(material, rbox(lo, hi, r, seg=2))
    if face is not None:
        f = np.asarray(face, float)
        k = int(np.argmax(np.abs(f)))
        along = 2 if k == 0 else 0
        pa, pb = np.zeros(3), np.zeros(3)
        pa[k] = pb[k] = hi[k] if f[k] > 0 else lo[k]
        pa[1] = pb[1] = hi[1] - 0.055
        pa[along], pb[along] = lo[along] + r + 0.02, hi[along] - r - 0.02
        P.merge(K.stripe([pa, pb], f, 0.01))
        for j in range(latches):
            q = pa + (pb - pa) * (j + 1) / (latches + 1) + f * 0.01 - np.array([0.0, 0.035, 0.0])
            P.add('steel', block(q, (0.05, 0.06, 0.05), 0.008))
    return P


def tow_cable(a, b, *, r=0.015):
    """A wire rope with an eye at each end."""
    a, b = np.asarray(a, float), np.asarray(b, float)
    d = unit(b - a)
    P = Parts().add('steel', tube([a, b], r, sides=6))
    for e, s in ((a, -1.0), (b, 1.0)):
        c = e + d * s * 0.06
        ring = [c + d * 0.06 * math.cos(t) + np.array([0.0, 0.045 * math.sin(t), 0.0])
                for t in np.linspace(0, 2 * math.pi, 13)[:-1]]
        P.add('steel', tube(ring, 0.012, sides=6, closed=True))
    return P


def ring_tube(centre, radius, axis=(0.0, 1.0, 0.0), *, r=0.015, n=28, material='steel'):
    """A closed hoop of round bar (a hand wheel, a gun ring, a strap)."""
    c = np.asarray(centre, float)
    R = K.frame(axis)
    e1, e2 = R[:, 1], R[:, 2]
    pts = [c + radius * (math.cos(t) * e1 + math.sin(t) * e2) for t in np.linspace(0, 2 * math.pi, n + 1)[:-1]]
    return Parts().add(material, tube(pts, r, sides=6, closed=True))


def heavy_mg(origin, direction=(1.0, 0.0, 0.0), *, length=1.5, box=True, grips=True, box_material='paint_olive'):
    """A generic heavy machine gun: receiver and feed cover, a finned barrel with a muzzle brake,
    an ammunition box on its left, sights."""
    o = np.asarray(origin, float)
    R = K.frame(direction)

    def W(x, y=0.0, z=0.0):
        return o + R @ np.array([x, y, z])
    P = Parts()
    P.add('gunmetal', block(W(0.0), (0.55, 0.12, 0.1), 0.012, R=R))
    P.add('gunmetal', block(W(0.03, 0.072), (0.4, 0.03, 0.09), 0.008, R=R))
    P.add('gunmetal', block(W(-0.31), (0.08, 0.1, 0.09), 0.01, R=R))
    if grips:
        for s in (-1.0, 1.0):
            P.add('gunmetal', cylinder(W(-0.35, -0.01, s * 0.045), W(-0.45, -0.04, s * 0.06), 0.014, seg=6))
    P.add('gunmetal', cylinder(W(0.27), W(length * 0.78), 0.021, seg=10))
    for k in range(7):
        x = 0.3 + k * 0.035
        P.add('gunmetal', cylinder(W(x), W(x + 0.012), 0.038, seg=10))
    P.merge(turned([(0.0, 0.03), (0.09, 0.03), (0.1, 0.026)], W(length * 0.78), R[:, 0], seg=10, material='gunmetal',
                   mouth=0.012))
    P.add('gunmetal', block(W(0.22, 0.09), (0.02, 0.07, 0.012), 0.004, R=R))
    P.add('gunmetal', block(W(length * 0.74, 0.04), (0.015, 0.05, 0.01), 0.003, R=R))
    if box:
        P.add(box_material, block(W(0.02, -0.03, -0.13), (0.28, 0.18, 0.12), 0.012, R=R))
        P.add('gunmetal', block(W(0.02, 0.02, -0.07), (0.1, 0.02, 0.04), 0.004, R=R))
    return P


def ammo_box(centre, yaw, *, size=(0.42, 0.22, 0.3), material='paint_olive'):
    """A lidded box standing on the ground (centre at its foot)."""
    c = np.asarray(centre, float)
    R = K.ry(yaw)
    sx, sy, sz = size
    P = Parts().add(material, block(c + (0.0, sy / 2, 0.0), size, 0.015, R=R))
    P.add(material, block(c + (0.0, sy + 0.004, 0.0), (sx + 0.012, 0.016, sz + 0.012), 0.005, R=R))
    for s in (-1.0, 1.0):
        P.add('steel', block(c + R @ np.array([s * (sx / 2 + 0.008), sy * 0.7, 0.0]), (0.016, 0.03, 0.1), 0.004, R=R))
    P.add('steel', block(c + R @ np.array([0.0, sy * 0.85, sz / 2 + 0.008]), (0.06, 0.05, 0.016), 0.004, R=R))
    return P


class Part:
    """A part the map moves: a node of its own whose origin is the pivot (authored at rest)."""

    def __init__(self, name, role, pivot, *, group, parent=None, rest_deg=None, max_deg=None, when='engaging'):
        self.name, self.role, self.group, self.parent = name, role, group, parent
        self.pivot = np.asarray(pivot, float)
        self.rest_deg, self.max_deg, self.when = rest_deg, max_deg, when
        self.mesh = KitMesh()
        self.axis = [0.0, 1.0, 0.0] if role == 'train' else [0.0, 0.0, 1.0]

    def record(self):
        r = {'node': self.name, 'role': self.role, 'parent': self.parent.name if self.parent else None,
             'group': self.group, 'at': [round(float(x), 4) for x in self.pivot], 'axis': self.axis, 'when': self.when}
        if self.role == 'train':
            r['rest_deg'] = 0.0
        if self.rest_deg is not None:
            r['rest_deg'] = float(self.rest_deg)
        if self.max_deg is not None:
            r['max_deg'] = float(self.max_deg)
        return r


def at_rest(part: Part, parts: Parts):
    """Parts built level, turned up to the part's rest elevation about its pivot."""
    return parts.about(rz((part.rest_deg or 0.0) * DEG), part.pivot)


# ---- materials --------------------------------------------------------------------------------

def gunmetal_tile():
    t = K.Tile(512, (0.1, 0.1, 0.105), rough=0.42, metal=0.75, seed=62, metres=0.8)
    t.color *= (1 + 0.08 * t.field(0.2, octaves=3))[..., None]
    for ang in (0.4, 1.9):
        sc = t.field(0.15, aspect=9, angle=ang)
        t.layer(np.exp(-(sc / 0.04) ** 2) * 0.35, (0.36, 0.36, 0.35), rough=0.3, metal=0.9)
    t.layer(np.clip(0.12 + 0.1 * t.field(0.3, octaves=2), 0, 1), (0.42, 0.39, 0.33), rough=0.85, metal=0.0)
    t.height += 0.2 * t.field(0.006)
    return t.images()


def materials():
    """The kit's materials and the few these models add."""
    m = K.materials()

    def textured(name, tile, make):
        m[name] = dict(color=(1.0, 1.0, 1.0), metallic=1.0, roughness=1.0, textures=K._cached(name, make))
        K.TILE[name] = tile
    textured('olive_dusty', 4.0, lambda: K.paint_tile(61, 'olive', dust=0.3))
    textured('gunmetal', 0.8, gunmetal_tile)
    m['bore'] = dict(color=(0.02, 0.02, 0.02), roughness=0.6, metallic=0.3)
    m['ir_lens'] = dict(color=(0.08, 0.02, 0.02), roughness=0.06, metallic=0.5)
    m['stripe_red'] = dict(color=(0.6, 0.1, 0.08), roughness=0.55)
    m['stripe_white'] = dict(color=(0.8, 0.8, 0.76), roughness=0.55)
    m['skirt'] = dict(color=(0.36, 0.3, 0.22), roughness=1.0)       # below the ground: no image needed
    return m


def model(name, P, parts=(), skirt_mesh=None, **extra):
    return dict(name=name, body=KitMesh().put(P), skirt=skirt_mesh, parts=list(parts), materials=materials(), **extra)


# ---- 1. battle tank ---------------------------------------------------------------------------

TANK = dict(hull=6.6, width=3.3, with_gun=9.5, height=2.4)
DOME = ((0.0, 1.17), (0.08, 1.19), (0.2, 1.17), (0.32, 1.12), (0.45, 1.02), (0.56, 0.88), (0.64, 0.72),
        (0.70, 0.52), (0.74, 0.30), (0.76, 0.0))


def dome_h(r):
    """Height of the turret dome above its ring where its radius is r."""
    hs = [p[0] for p in DOME[1:]]
    rs = [p[1] for p in DOME[1:]]
    return float(np.interp(-r, [-x for x in rs], hs))


def tank_like():
    P = Parts()
    deck = 1.55
    wheels = [(x, 0.42, 0.34) for x in (2.15, 1.3, 0.45, -0.4, -1.25, -2.1)]
    rollers = [(x, 0.82, 0.09) for x in (1.725, 0.025, -1.675)]
    for side in (-1, 1):
        P.merge(K.running_gear(z=side * 1.36, width=0.58, drive=(-2.95, 0.6, 0.30), idler=(2.95, 0.6, 0.28),
                               wheels=wheels, rollers=rollers, pitch=0.14, thick=0.05, horn=0.08, sag=0.04, seg=24,
                               disc='paint'))
    # Hull: the lower hull between the tracks, a deck over them and the glacis wedge ahead.
    P.add('paint', rloft([(-3.25, rect(1.05, 0.62, 1.0)), (-3.1, rect(1.05, 0.43, 1.0)), (2.95, rect(1.05, 0.43, 1.0)),
                          (3.18, rect(1.05, 0.69, 1.0)), (3.3, rect(1.05, 0.82, 0.95))], 0.03, crease=(1, 2, 3)))
    P.add('paint', rbox((-3.27, 1.0, -1.42), (2.35, deck, 1.42), 0.035, seg=2, step=0.35))
    P.add('paint', rslab([(2.3, 1.0), (3.22, 1.0), (2.3, deck)], -1.42, 1.42, 0.035, seg=2, step=0.35))
    gl = math.atan2(deck - 1.0, 3.22 - 2.3)
    gn = np.array([math.sin(gl), math.cos(gl), 0.0])
    gt = np.array([-math.cos(gl), math.sin(gl), 0.0])
    glen = math.hypot(3.22 - 2.3, deck - 1.0)

    def glacis(f, z, lift=0.0):
        return np.array([3.22, 1.0, z]) + gt * f * glen + gn * lift
    # Glacis: a splash board with wings, two spare links, tow hooks at the nose.
    P.add('paint', block(glacis(0.45, 0.0, 0.075), (0.03, 0.15, 1.3), 0.008, R=rz(-gl)))
    for s in (-1, 1):
        P.add('paint', block(glacis(0.38, s * 0.95, 0.07), (0.03, 0.13, 0.62), 0.008, R=K.ry(s * 0.45) @ rz(-gl)))
        P.add('track', block(glacis(0.16, s * 0.55, 0.02), (0.15, 0.03, 0.55), 0.006, R=rz(-gl)))
        P.add('track', block(glacis(0.16, s * 0.55, 0.045), (0.035, 0.02, 0.5), 0.004, R=rz(-gl)))
        P.add('steel', block((3.33, 0.74, s * 0.75), (0.12, 0.1, 0.14), 0.015))
        P.add('steel', tube(fillet_path([(3.38, 0.72, s * 0.75 - 0.05), (3.48, 0.72, s * 0.75 - 0.05),
                                         (3.48, 0.72, s * 0.75 + 0.05), (3.38, 0.72, s * 0.75 + 0.05)], 0.03, 3),
                            0.018, sides=6))
    # Driver's hatch and vision blocks on the deck front left; the engine deck grille at the rear.
    P.merge(round_hatch((1.95, deck, -0.62), 0.25))
    for z in (-0.78, -0.5):
        P.merge(periscope((2.22, deck + 0.045, z), (1, 0, 0)))
    P.merge(louvres(-3.0, -1.4, -0.95, 0.95, deck, 9))
    for x0, x1 in ((-1.25, -0.75),):
        P.merge(K.stripe([(x0, deck, -1.0), (x1, deck, -1.0), (x1, deck, 1.0), (x0, deck, 1.0), (x0, deck, -1.0)],
                         (0, 1, 0), 0.012))
    for z in (-0.7, 0.75):
        P.add('steel', cylinder((-1.0, deck, z), (-1.0, deck + 0.05, z), 0.09, seg=14, bevel=0.01))
    # Track guards with their brackets and flaps; box tanks on the right, stowage on the left.
    for side in (-1, 1):
        z0, z1 = sorted((side * 1.42, side * 1.69))
        P.add('paint', rslab([(-3.32, 0.995), (2.95, 0.995), (3.35, 0.86), (3.35, 0.89), (2.96, 1.03), (-3.32, 1.03)],
                             z0, z1, 0.008, step=0.5))
        for x in (-2.7, -1.6, -0.5, 0.6, 1.7, 2.6):
            P.add('paint', block((x, 0.965, side * 1.45), (0.05, 0.06, 0.05), 0.006))
        P.add('tyre', block((-3.335, 0.81, side * 1.555), (0.02, 0.36, 0.25), 0.005))
        zz = side * 1.555
        f = (0.0, 0.0, float(side))
        if side > 0:
            for x0, x1 in ((-2.2, -1.25), (-1.15, -0.2), (-0.1, 0.85)):
                P.add('paint', rbox((x0, 1.03, zz - 0.12), (x1, 1.45, zz + 0.12), 0.035, seg=2))
                P.add('steel', cylinder(((x0 + x1) / 2 + 0.25, 1.45, zz), ((x0 + x1) / 2 + 0.25, 1.5, zz), 0.045, seg=10,
                                        bevel=0.008))
                for xs in (x0 + 0.12, x1 - 0.12):
                    P.add('steel', rbox((xs - 0.02, 1.03, zz - 0.128), (xs + 0.02, 1.455, zz + 0.128), 0.006))
            P.add('steel', tube([(-2.15, 1.1, zz + 0.13), (0.8, 1.1, zz + 0.13)], 0.012, sides=6))
            P.merge(stowage_box((1.05, 1.03, zz - 0.12), (1.95, 1.37, zz + 0.12), face=f))
        else:
            P.merge(stowage_box((-2.2, 1.03, zz - 0.12), (-1.2, 1.37, zz + 0.12), face=f))
            P.merge(stowage_box((-0.6, 1.03, zz - 0.12), (0.1, 1.31, zz + 0.12), face=f))
            for k in range(3):
                P.add('track', block((1.1 + k * 0.17, 1.12, zz), (0.15, 0.18, 0.24), 0.01))
            P.add('gunmetal', rbox((-2.95, 1.03, zz - 0.12), (-2.55, 1.22, zz + 0.12), 0.02))
            for k in range(4):
                P.add('black', block((-2.75, 1.07 + k * 0.04, zz + side * 0.121), (0.34, 0.02, 0.004)))
        P.merge(tow_cable((-2.6, 1.49, side * 1.428), (1.9, 1.49, side * 1.428)))
        P.add('steel', cylinder((2.75, 1.03, zz), (2.75, 1.1, zz), 0.025, seg=8))
        P.merge(K.lamp((2.8, 1.18, zz), (1, 0, 0), 0.085, guard=True))
        P.merge(K.lamp((2.9, 1.07, side * 1.64), (1, 0, 0), 0.03, depth=0.05, lens='lamp_amber'))
        P.add('lamp_red', block((-3.28, 1.32, side * 1.25), (0.02, 0.07, 0.12), 0.008))
    # Rear: a stowage box across the hull, a tow pintle.
    P.merge(stowage_box((-3.62, 1.08, -0.95), (-3.27, 1.42, 0.95), face=(-1, 0, 0), latches=3))
    P.add('steel', tube(fillet_path([(-3.27, 0.78, -0.07), (-3.45, 0.78, -0.07), (-3.45, 0.78, 0.07), (-3.27, 0.78, 0.07)],
                                    0.05, 3), 0.025, sides=6))
    P.merge(ground_blob((0.0, 0.0, 0.0), 6.9, 3.5))

    # Turret: a low cast dome on its ring, trains about +Y.
    pivot = np.array([0.35, deck, 0.0])
    turret = Part('turret', 'train', pivot, group='turret')
    T = Parts()
    shell = [(0.0, 0.0)] + list(DOME[:5]) + [(0.505, 0.95)] + list(DOME[5:])
    T.merge(dome(shell, 6, pivot, seg=64))
    T.add('paint', cylinder(pivot + (0, -0.07, 0), pivot + (0, 0.012, 0), 1.08, seg=64, caps=(False, False)))
    # Commander's cupola with vision blocks on the left.
    cc = np.array([0.15, deck + dome_h(math.hypot(0.2, 0.45)) - 0.03, -0.45])
    T.merge(dome([(0.0, 0.0), (0.0, 0.34), (0.15, 0.33), (0.15, 0.315), (0.18, 0.3), (0.22, 0.2), (0.235, 0.0)], 4, cc,
                 hard=(1, 2, 3), seg=28))
    for k in range(5):
        a = (-70 + k * 35) * DEG
        d = np.array([math.cos(a), 0.0, math.sin(a)])
        T.merge(periscope(cc + d * 0.33 + np.array([0.0, 0.08, 0.0]), d, w=0.11, h=0.06, d=0.05))
    T.merge(K.hinge(cc + (-0.3, 0.2, 0.0), (0, 0, 1), 0.2, 0.022))
    # A hatch on the right with a ring mount and a heavy machine gun on a post.
    lc = np.array([0.1, deck + dome_h(math.hypot(0.25, 0.47)) - 0.03, 0.47])
    T.merge(round_hatch(lc, 0.28, hinge=(-1, 0, 0)))
    T.merge(ring_tube(lc + (0.0, 0.12, 0.0), 0.36, r=0.018))
    for t in (0.6, 2.7, 4.6):
        p = lc + np.array([0.36 * math.cos(t), 0.0, 0.36 * math.sin(t)])
        T.add('steel', cylinder(p, p + (0, 0.12, 0), 0.015, seg=6))
    post = lc + np.array([-0.3, 0.12, 0.15])
    T.add('gunmetal', cylinder(post, post + (0, 0.3, 0), 0.028, seg=8, bevel=0.005))
    T.merge(heavy_mg(post + (0.05, 0.36, 0.0), (1.0, 0.0, 0.0), length=1.35, box_material='paint'))
    # Bustle box with the turret number, hand rails, aerial, sight hood, smoke dischargers.
    T.merge(stowage_box((-1.1, deck + 0.06, -0.62), (-0.55, deck + 0.44, 0.62), face=(-1, 0, 0), latches=2))
    for s in (-1, 1):
        T.merge(K.stencil('214', (-0.84, deck + 0.27, s * 0.625), (0, 0, s), height=0.2))
        pts = [pivot + np.array([math.cos(a) * 1.2, 0.22, math.sin(a) * 1.2]) for a in np.linspace(s * 70 * DEG, s * 120 * DEG, 5)]
        T.add('steel', tube(pts, 0.014, sides=6))
        for p in (pts[0], pts[-1]):
            T.add('steel', cylinder(p, p - (unit(p - pivot - (0, 0.22, 0)) * 0.08), 0.012, seg=6))
        a = s * 52 * DEG
        T.merge(smoke_cluster(pivot + np.array([math.cos(a) * 1.08, 0.3, math.sin(a) * 1.08]),
                              (math.cos(a), 0.0, math.sin(a))))
    ab = pivot + np.array([-0.55, dome_h(math.hypot(0.55, 0.62)), -0.62])
    T.add('steel', cylinder(ab, ab + (0, 0.1, 0), 0.05, seg=10, bevel=0.008))
    T.add('antenna', tube([ab + (0, 0.1, 0), ab + (-0.15, 2.1, 0.05)], 0.005, sides=5))
    sp = pivot + np.array([0.62, dome_h(math.hypot(0.62, 0.42)) + 0.06, -0.42])
    T.merge(periscope(sp, (1, 0, 0), w=0.2, h=0.16, d=0.32))
    turret.mesh.put(T)

    # Gun: a cast mantlet and a smoothbore barrel with sleeve bands and a bore evacuator; elevates
    # about +Z. A searchlight rides on its right.
    trunnion = np.array([1.40, 1.95, 0.0])
    gun = Part('gun', 'elevate', trunnion, group='turret', parent=turret, rest_deg=0.0, max_deg=12.0)
    G = Parts()
    G.add('paint', K.superquadric((1.36, 1.95, 0.0), (0.2, 0.27, 0.42), e_side=0.6, e_top=0.7, nu=20, nv=10))
    tip = TANK['hull'] / 2 + TANK['with_gun'] - TANK['hull']          # the muzzle, ahead of the hull front
    st = [(1.45, 0.2), (1.62, 0.17), (1.75, 0.13), (1.78, 0.118), (3.15, 0.112), (3.25, 0.15), (3.4, 0.158),
          (3.95, 0.158), (4.1, 0.15), (4.2, 0.104), (tip - 0.25, 0.093), (tip - 0.2, 0.1), (tip, 0.1)]
    G.merge(turned([(x - trunnion[0], r) for x, r in st], trunnion, (1, 0, 0), seg=28, mouth=0.06))
    for x, r in ((2.3, 0.116), (2.75, 0.114), (4.65, 0.1), (5.15, 0.097), (5.6, 0.095)):
        G.add('paint', cylinder((x, 1.95, 0.0), (x + 0.045, 1.95, 0.0), r + 0.012, seg=28, bevel=0.004))
    G.add('gunmetal', cylinder((1.5, 2.0, 0.24), (1.6, 2.0, 0.24), 0.03, seg=10))
    G.merge(face_disc((1.601, 2.0, 0.24), (1, 0, 0), 0.016, seg=10))
    sl = np.array([1.30, 2.16, 0.58])
    G.add('steel', block(sl + (0.0, -0.15, 0.0), (0.08, 0.14, 0.06), 0.01))
    G.merge(K.lamp(sl + (0.15, 0.0, 0.0), (1, 0, 0), 0.16, depth=0.3, body='paint', guard=True))
    G.add('steel', tube([sl + (0.0, -0.1, -0.05), (1.52, 2.07, 0.3)], 0.012, sides=6))
    gun.mesh.put(G)
    return model('tank_like', P, [turret, gun], skirt(-3.3, 3.3, -1.69, 1.69))


# ---- 2. wheeled armoured carrier --------------------------------------------------------------

def apc_like():
    P = Parts()
    mid = hexagon(0.95, 0.47, 1.42, 1.24, 1.12, 2.0)
    P.add('paint', rloft([(-3.78, hexagon(0.85, 0.78, 1.35, 1.20, 1.06, 1.86)), (-3.25, mid)]
                         + [(x, mid) for x in (-2.35, -1.45, -0.55, 0.35, 1.25)]
                         + [(2.35, mid), (3.35, hexagon(0.92, 0.52, 1.36, 1.18, 1.0, 1.42)),
                            (3.82, hexagon(0.70, 0.88, 0.95, 1.05, 0.80, 1.12))], 0.035, seg=2, crease=(1, 7, 8)))
    for x in (2.35, 1.0, -0.6, -1.95):
        for side in (-1, 1):
            w = K.wheel(0.53, 0.36, rim=0.55, seg=28, lugs=18)
            P.merge(w.moved(None if side > 0 else K.MIRROR_Z, (x, 0.53, side * 1.18)))
            P.add('gunmetal', block((x, 0.53, side * 0.97), (0.24, 0.22, 0.08), 0.02))
    # Glacis: two windscreens with their armoured shutters raised, a folded trim vane on the nose.
    gl = math.atan2(2.0 - 1.42, 3.35 - 2.35)
    gn = np.array([math.sin(gl), math.cos(gl), 0.0])
    gt = np.array([math.cos(gl), -math.sin(gl), 0.0])
    zv = np.array([0.0, 0.0, 1.0])
    for z in (-0.45, 0.45):
        c = np.array([2.62, 2.0 - 0.27 * math.tan(gl), z]) + gn * 0.006
        P.add('glass', quad([c - gt * 0.15 - zv * 0.27, c + gt * 0.15 - zv * 0.27, c + gt * 0.15 + zv * 0.27,
                             c - gt * 0.15 + zv * 0.27], gn))
        P.merge(K.stripe([c - gt * 0.16 - zv * 0.28, c + gt * 0.16 - zv * 0.28, c + gt * 0.16 + zv * 0.28,
                          c - gt * 0.16 + zv * 0.28, c - gt * 0.16 - zv * 0.28], gn, 0.03, lift=0.002))
        h0 = c - gt * 0.17 + gn * 0.02
        P.add('paint', block(h0 + (-0.04, 0.17, 0.0), (0.035, 0.34, 0.64), 0.01, R=rz(0.35)))
        P.merge(K.hinge(h0, (0, 0, 1), 0.5, 0.02))
    nl = math.atan2(1.42 - 1.12, 3.82 - 3.35)
    P.add('paint', block((3.6, 1.3, 0.0), (0.55, 0.035, 1.85), 0.01, R=rz(-nl)))
    for z in (-0.6, 0.0, 0.6):
        P.add('paint', block((3.59, 1.325, z), (0.5, 0.03, 0.03), 0.006, R=rz(-nl)))
    for side in (-1, 1):
        P.merge(K.lamp((3.62, 1.33, side * 0.98), (1, 0, 0), 0.075, guard=True))
        P.add('steel', block((3.83, 0.82, side * 0.55), (0.1, 0.08, 0.12), 0.012))
    # Sides: vision blocks and firing ports, a door between the middle axles, tools, exhaust,
    # aerials and the hull number.
    up_side = math.atan2(1.42 - 1.12, 2.0 - 1.24)

    def side_z(y):
        return 1.42 - (y - 1.24) * math.tan(up_side)
    for side in (-1, 1):
        n3 = np.array([0.0, math.sin(up_side), side * math.cos(up_side)])
        Rs = K.rx(-side * up_side)
        for x in (1.75, 0.95, -0.95, -1.75):
            P.add('glass', block((x, 1.76, side * (side_z(1.76) + 0.004)), (0.16, 0.06, 0.012), 0.004, R=Rs))
            P.add('paint', block((x, 1.82, side * (side_z(1.82) + 0.02)), (0.22, 0.03, 0.05), 0.006, R=Rs))
            P.add('steel', cylinder((x, 1.55, side * side_z(1.55)), (x, 1.55, side * (side_z(1.55) + 0.03)), 0.045, seg=12,
                                    bevel=0.008))
        door = [(-0.12, 1.3), (0.52, 1.3), (0.52, 1.95), (-0.12, 1.95), (-0.12, 1.3)]
        P.merge(K.stripe([(x, y, side * side_z(y)) for x, y in door], n3, 0.012))
        P.merge(K.handle((0.36, 1.58, side * side_z(1.58)), (0.36, 1.7, side * side_z(1.7)), n3, stand=0.03, r=0.01))
        for y in (1.42, 1.83):
            P.merge(K.hinge((-0.14, y, side * (side_z(y) + 0.015)), (0, 1, 0), 0.1, 0.016))
        P.add('wood', tube([(-2.9, 1.42, side * (side_z(1.42) + 0.03)), (-1.75, 1.42, side * (side_z(1.42) + 0.03))], 0.02,
                           sides=6))
        P.add('steel', block((-1.62, 1.42, side * (side_z(1.42) + 0.03)), (0.24, 0.16, 0.015), 0.006, R=Rs))
        P.add('steel', tube([(-2.8, 1.62, side * (side_z(1.62) + 0.03)), (-1.9, 1.62, side * (side_z(1.62) + 0.03))], 0.014,
                            sides=6))
        P.add('gunmetal', block((-2.75, 1.5, side * (side_z(1.5) + 0.01)), (0.6, 0.18, 0.04), 0.01, R=Rs))
        for k in range(4):
            P.add('black', block((-2.75, 1.44 + k * 0.04, side * (side_z(1.44 + k * 0.04) + 0.032)), (0.52, 0.016, 0.004),
                                 R=Rs))
        ab = np.array([-3.2, 2.0, side * 0.9])
        P.add('steel', cylinder(ab, ab + (0, 0.1, 0), 0.04, seg=8, bevel=0.006))
        P.add('antenna', tube([ab + (0, 0.1, 0), ab + (-0.1, 1.9, 0)], 0.005, sides=5))
        P.merge(K.stencil('412', (-1.35, 1.62, side * (side_z(1.62) + 0.003)), n3, height=0.22))
    # Roof: troop hatches, the front hatches with vision blocks, the engine grille; the rear
    # water-jet door, lamps and a pintle.
    for x, z in ((-0.4, -0.5), (-0.4, 0.5), (0.4, -0.5), (0.4, 0.5)):
        P.add('paint', rbox((x - 0.27, 2.0, z - 0.21), (x + 0.27, 2.035, z + 0.21), 0.012))
        P.merge(K.hinge((x, 2.03, z - np.sign(z) * 0.22), (1, 0, 0), 0.3, 0.016))
        P.merge(K.handle((x - 0.08, 2.035, z + np.sign(z) * 0.1), (x + 0.08, 2.035, z + np.sign(z) * 0.1), (0, 1, 0),
                         stand=0.03, r=0.009))
    for z in (-0.45, 0.45):
        P.merge(round_hatch((2.05, 2.0, z), 0.25, hinge=(1, 0, 0)))
        P.merge(periscope((2.33, 2.04, z + 0.22 * np.sign(z)), (1, 0, 0), w=0.14))
    P.merge(louvres(-3.15, -2.0, -0.8, 0.8, 2.0, 7))
    P.add('gunmetal', cylinder((-3.7, 1.3, 0.0), (-3.82, 1.3, 0.0), 0.19, seg=20, bevel=0.012))
    P.merge(face_disc((-3.821, 1.3, 0.0), (-1, 0, 0), 0.14, seg=20))
    for side in (-1, 1):
        P.add('lamp_red', block((-3.785, 1.62, side * 0.75), (0.02, 0.07, 0.12), 0.008))
    P.add('steel', tube(fillet_path([(-3.74, 0.88, -0.07), (-3.9, 0.88, -0.07), (-3.9, 0.88, 0.07), (-3.74, 0.88, 0.07)],
                                    0.05, 3), 0.025, sides=6))
    P.merge(ground_blob((0.0, 0.0, 0.0), 7.7, 2.9))

    # Turret: a low cone on the roof with a sight, a hatch and smoke dischargers.
    pivot = np.array([1.15, 2.0, 0.0])
    turret = Part('turret', 'train', pivot, group='turret')
    T = Parts()
    T.merge(dome([(0.0, 0.0), (0.0, 0.66), (0.06, 0.66), (0.32, 0.58), (0.42, 0.5), (0.45, 0.0)], 4, pivot, hard=(1, 2),
                 seg=40))
    T.add('paint', cylinder(pivot + (0, -0.03, 0), pivot + (0, 0.02, 0), 0.7, seg=40, bevel=0.008))
    T.merge(periscope(pivot + (0.1, 0.5, 0.2), (1, 0, 0), w=0.14, h=0.12, d=0.24))
    T.merge(round_hatch(pivot + (-0.15, 0.45, -0.22), 0.19, hinge=(-1, 0, 0)))
    for s in (-1, 1):
        a = (180 - s * 40) * DEG
        T.merge(smoke_cluster(pivot + np.array([math.cos(a) * 0.55, 0.26, math.sin(a) * 0.55]),
                              (math.cos(a), 0.0, math.sin(a)), n=3, r=0.035, length=0.2, tilt=0.7))
    turret.mesh.put(T)
    trunnion = np.array([1.58, 2.22, 0.0])
    gun = Part('gun', 'elevate', trunnion, group='turret', parent=turret, rest_deg=0.0, max_deg=45.0)
    G = Parts()
    G.add('paint', block(trunnion + (0.06, 0.0, 0.0), (0.24, 0.28, 0.44), 0.03, seg=2))
    G.merge(heavy_mg(trunnion + (0.36, 0.0, -0.04), (1, 0, 0), length=2.1, box=False, grips=False))
    G.add('gunmetal', cylinder(trunnion + (0.17, -0.02, 0.12), trunnion + (0.85, -0.02, 0.12), 0.018, seg=8))
    G.merge(face_disc(trunnion + (0.851, -0.02, 0.12), (1, 0, 0), 0.009, seg=8))
    gun.mesh.put(G)
    return model('apc_like', P, [turret, gun], skirt(-3.8, 3.8, -1.38, 1.38))


# ---- 3. 6x6 rocket-launcher truck -------------------------------------------------------------

def mrl_truck_like():
    P, info = K.truck(axles=(2.35, -1.05, -2.45), R=0.6, W=0.38, track=1.0, cab='bonnet', rear=-3.45, spare=False,
                      number='138', paint='paint_olive', lower='olive_dusty')
    ft = info['frame_top']
    # The launcher platform on the frame, its turntable, rear stabiliser jacks.
    P.add('paint_olive', rbox((-3.45, ft, -1.22), (0.32, 1.29, 1.22), 0.02, seg=2, step=0.5))
    P.add('paint_olive', revolve([(0.0, 0.0), (0.0, 0.86), (0.035, 0.86), (0.05, 0.8), (0.05, 0.0)],
                                 origin=(-1.3, 1.25, 0.0), axis=(0, 1, 0), seg=40, hard=[1, 2, 3], orient=False))
    for k in range(16):
        a = k * 2 * math.pi / 16
        P.add('steel', cylinder((-1.3 + 0.82 * math.cos(a), 1.3, 0.82 * math.sin(a)),
                                (-1.3 + 0.82 * math.cos(a), 1.315, 0.82 * math.sin(a)), 0.018, seg=6))
    for side in (-1, 1):
        j = np.array([-3.33, 0.0, side * 0.95])
        P.add('olive_dusty', cylinder(j + (0, 0.55, 0), j + (0, 1.2, 0), 0.075, seg=12, bevel=0.01))
        P.add('chrome', cylinder(j + (0, 0.08, 0), j + (0, 0.56, 0), 0.045, seg=12))
        P.add('olive_dusty', cylinder(j, j + (0, 0.06, 0), 0.2, seg=16, bevel=0.012))
        P.add('steel', block((-3.42, 1.05, side * 0.95), (0.12, 0.3, 0.2), 0.012))
        P.merge(K.handle((-2.8, 1.29, side * 1.22), (-0.5, 1.29, side * 1.22), (0, 0, side), stand=0.04, r=0.014))
    for k, y in enumerate((0.55, 0.85)):
        P.add('steel', rbox((-3.62, y - 0.02, -0.35), (-3.46, y + 0.02, 0.35), 0.006))
    P.add('cable', tube(fillet_path([(0.45, 1.6, -0.6), (0.25, 1.32, -0.6), (-0.4, 1.31, -0.4), (-0.8, 1.32, -0.3)], 0.15),
                        0.018, sides=6))
    P.merge(ground_blob((0.0, 0.0, 0.0), 7.4, 2.6))

    # Launcher: the cradle trains on the turntable, the rocket pack elevates on its trunnions.
    pivot = np.array([-1.3, 1.3, 0.0])
    pack = Part('launcher_pack', 'train', pivot, group='launcher')
    L = Parts()
    L.add('paint_olive', revolve([(0.0, 0.0), (0.0, 0.78), (0.1, 0.76), (0.1, 0.0)], origin=pivot, axis=(0, 1, 0),
                                 seg=40, hard=[1, 2], orient=False))
    trunnion = np.array([-2.0, 2.05, 0.0])
    for side in (-1, 1):
        z0, z1 = sorted((side * 0.62, side * 0.74))
        L.add('paint_olive', rslab([(-2.45, 1.4), (-0.35, 1.4), (-0.35, 1.5), (-1.7, 2.15), (-2.3, 2.15), (-2.45, 1.55)],
                                   z0, z1, 0.012))
        L.add('steel', cylinder(trunnion + (0, 0, side * 0.6), trunnion + (0, 0, side * 0.8), 0.09, seg=14, bevel=0.012))
    L.add('paint_olive', rbox((-2.45, 1.4, -0.62), (-0.35, 1.48, 0.62), 0.015))
    arc = [(-2.0 + 0.5 * math.cos(a), 2.05 + 0.5 * math.sin(a)) for a in np.linspace(-1.35, -0.6, 8)]
    arc += [(-2.0 + 0.4 * math.cos(a), 2.05 + 0.4 * math.sin(a)) for a in np.linspace(-0.6, -1.35, 8)]
    L.add('steel', rslab(arc, -0.82, -0.76, 0.006, smooth_deg=25.0))
    for a in np.linspace(-1.32, -0.63, 12):
        L.add('steel', block((-2.0 + 0.51 * math.cos(a), 2.05 + 0.51 * math.sin(a), -0.79), (0.02, 0.025, 0.05), 0.003,
                             R=rz(a)))
    L.add('paint_olive', block((-0.6, 1.62, -0.95), (0.32, 0.06, 0.3), 0.012))
    L.add('paint_olive', block((-0.76, 1.85, -0.95), (0.05, 0.4, 0.3), 0.012, R=rz(-0.12)))
    L.add('steel', cylinder((-0.6, 1.4, -0.95), (-0.6, 1.6, -0.95), 0.03, seg=8))
    L.merge(periscope((-0.45, 2.0, -0.8), (1, 0, 0), w=0.1, h=0.12, d=0.18, material='paint_olive'))
    L.merge(ring_tube((-0.75, 1.62, -0.66), 0.11, (0, 0, 1), r=0.012))
    L.merge(ring_tube((-0.55, 1.5, -0.66), 0.09, (1, 0, 0), r=0.012))
    pack.mesh.put(L)

    tubes = Part('launcher_tubes', 'elevate', trunnion, group='launcher', parent=pack, rest_deg=0.0, max_deg=50.0)
    U = Parts()
    x0, x1 = -2.55, 0.45
    for y in (2.16, 2.32, 2.48):
        for k in range(10):
            z = -0.6525 + k * 0.145
            a, b = np.array([x0, y, z]), np.array([x1, y, z])
            U.add('paint_olive', cylinder(a, b, 0.07, seg=12, caps=(False, False)))
            for e, d in ((a, -1.0), (b, 1.0)):
                U.add('paint_olive', cylinder(e - (d * 0.05, 0, 0), e, 0.074, seg=12, bevel=0.004))
                U.merge(bore(e + (d * 0.001, 0, 0), (d, 0, 0), 0.056, depth=0.12, seg=12))
    for x in (-2.35, -1.05, 0.25):
        U.add('paint_olive', rbox((x - 0.05, 2.06, -0.76), (x + 0.05, 2.09, 0.76), 0.008))
        U.add('paint_olive', rbox((x - 0.05, 2.55, -0.76), (x + 0.05, 2.58, 0.76), 0.008))
        for side in (-1, 1):
            z0, z1 = sorted((side * 0.73, side * 0.76))
            U.add('paint_olive', rbox((x - 0.05, 2.06, z0), (x + 0.05, 2.58, z1), 0.008))
    U.add('paint_olive', rbox((-2.5, 1.98, -0.3), (0.3, 2.06, 0.3), 0.012))
    U.add('steel', cylinder(trunnion + (0, 0, -0.62), trunnion + (0, 0, 0.62), 0.06, seg=12))
    U.add('paint_olive', block(trunnion, (0.25, 0.14, 0.6), 0.02))
    tubes.mesh.put(U)
    return model('mrl_truck_like', P, [pack, tubes], skirt(-3.45, 3.62, -1.24, 1.24))


# ---- 4. tracked self-propelled howitzer -------------------------------------------------------

def howitzer_like():
    P = Parts()
    deck = 1.85
    road = [(x, 0.41, 0.33) for x in (2.55, 1.6, 0.65, -0.3, -1.25, -2.2)]
    rollers = [(x, 0.97, 0.11) for x in (2.15, 0.9, -0.35, -1.6)]
    for side in (-1, 1):
        P.merge(K.running_gear(z=side * 1.385, width=0.48, drive=(3.42, 0.78, 0.29), idler=(-3.32, 0.64, 0.29),
                               wheels=road, rollers=rollers, pitch=0.14, thick=0.045, horn=0.07, sag=0.03, seg=22,
                               disc='paint'))
    P.add('paint', rloft([(-3.88, rect(1.14, 0.6, 1.15)), (-3.7, rect(1.14, 0.45, 1.15)), (3.4, rect(1.14, 0.45, 1.15)),
                          (3.88, rect(1.14, 0.78, 1.15))], 0.03, crease=(1, 2)))
    P.add('paint', rbox((-3.88, 1.15, -1.62), (2.8, deck, 1.62), 0.035, seg=2, step=0.35))
    P.add('paint', rslab([(2.75, 1.15), (3.88, 1.15), (3.88, 1.3), (2.75, deck)], -1.62, 1.62, 0.035, seg=2, step=0.35))
    sl = math.atan2(deck - 1.3, 3.88 - 2.75)
    gn = np.array([math.sin(sl), math.cos(sl), 0.0])

    def glacis(x, z, lift=0.0):
        return np.array([x, deck - (x - 2.75) * math.tan(sl), z]) + gn * lift
    # Driver's hatch and vision blocks on the left of the glacis, engine grilles on the right.
    P.add('paint', block(glacis(3.05, -0.85, 0.02), (0.6, 0.04, 0.55), 0.012, R=rz(-sl)))
    P.merge(K.hinge(glacis(2.77, -0.85, 0.04), (0, 0, 1), 0.4, 0.018))
    for z in (-1.0, -0.7):
        P.merge(periscope((2.72, deck + 0.04, z), (1, 0, 0)))
    for k in range(6):
        P.add('gunmetal', block(glacis(3.0 + k * 0.13, 0.65, 0.02), (0.06, 0.03, 0.85), 0.006, R=rz(-sl)))
    P.add('black', block(glacis(3.32, 0.65, 0.0), (0.85, 0.01, 0.9), 0.0, R=rz(-sl)))
    # Travel lock for the barrel on the glacis.
    for z in (-0.32, 0.32):
        P.add('paint', cylinder(glacis(3.25, z), (3.5, 2.43, z * 0.15), 0.045, seg=10, bevel=0.006))
    P.add('paint', block((3.5, 2.45, 0.0), (0.14, 0.08, 0.34), 0.012))
    P.add('paint', revolve([(-0.17, 0.13), (0.17, 0.13)], origin=(3.5, 2.6, 0.0), axis=(0, 0, 1), up=(0, -1, 0), seg=10,
                           arc=(-70, 70), hard=[], orient=False))
    for side in (-1, 1):
        zz = side * 1.62
        f = (0.0, 0.0, float(side))
        P.merge(K.lamp((3.6, 1.95, side * 1.2), (1, 0, 0), 0.08, guard=True))
        P.add('steel', cylinder((3.6, 1.82, side * 1.2), (3.6, 1.9, side * 1.2), 0.025, seg=8))
        P.merge(tow_cable((-3.0, 1.6, side * 1.628), (2.4, 1.6, side * 1.628)))
        for x in (-2.6, -1.9, -1.2):
            P.add('track', block((x, 1.45, zz + side * 0.02), (0.16, 0.35, 0.03), 0.008))
        P.merge(stowage_box((0.25, 1.28, zz - 0.02 if side < 0 else zz - 0.04), (1.55, 1.72, zz + 0.04 if side > 0 else
                                                                                   zz + 0.02), face=f))
        P.add('steel', block((-3.95, 0.85, side * 0.7), (0.1, 0.12, 0.14), 0.012))
        P.add('lamp_red', block((-3.885, 1.62, side * 1.35), (0.02, 0.07, 0.12), 0.008))
    P.merge(stowage_box((-4.12, 1.2, -1.1), (-3.88, 1.55, 1.1), face=(-1, 0, 0), latches=3))
    P.merge(ground_blob((0.0, 0.0, 0.0), 8.0, 3.4))

    # Turret: a large welded box at the rear, trains about +Y.
    pivot = np.array([-1.0, deck, 0.0])
    turret = Part('turret', 'train', pivot, group='turret')
    T = Parts()
    wide = chamfer(1.3, deck, 3.0, 0.15)
    T.add('paint', rloft([(-2.6, chamfer(1.2, deck, 2.95, 0.12)), (-2.4, wide), (-1.5, wide), (-0.6, wide), (0.2, wide),
                          (0.62, chamfer(0.95, deck, 2.72, 0.12))], 0.03, seg=2, crease=(1, 4)))
    T.add('paint', cylinder(pivot + (0, -0.06, 0), pivot + (0, 0.02, 0), 1.15, seg=48, bevel=0.01))
    cc = np.array([-1.6, 3.0, -0.75])
    T.merge(dome([(0.0, 0.0), (0.0, 0.36), (0.15, 0.34), (0.15, 0.32), (0.18, 0.3), (0.21, 0.18), (0.22, 0.0)], 4, cc,
                 hard=(1, 2, 3), seg=28))
    for k in range(6):
        a = (-80 + k * 32) * DEG
        d = np.array([math.cos(a), 0.0, math.sin(a)])
        T.merge(periscope(cc + d * 0.35 + np.array([0.0, 0.08, 0.0]), d, w=0.1, h=0.06, d=0.05))
    T.merge(K.hinge(cc + (-0.32, 0.18, 0.0), (0, 0, 1), 0.2, 0.022))
    post = cc + np.array([0.25, 0.15, 0.12])
    T.add('gunmetal', cylinder(post, post + (0, 0.2, 0), 0.025, seg=8))
    T.merge(heavy_mg(post + (0.05, 0.25, 0.0), (1, 0, 0), length=1.2, box_material='paint'))
    T.merge(round_hatch((-0.6, 3.0, 0.6), 0.3))
    for p in ((-2.0, 3.0, 0.4), (-0.2, 3.0, -0.2)):
        p = np.asarray(p, float)
        T.add('paint', cylinder(p, p + (0, 0.08, 0), 0.08, seg=12))
        T.add('paint', revolve([(0.0, 0.0), (0.0, 0.17), (0.04, 0.15), (0.07, 0.0)], origin=p + (0, 0.08, 0), axis=(0, 1, 0),
                               seg=16, hard=[1], orient=False))
    T.merge(periscope((0.0, 3.1, -0.75), (1, 0, 0), w=0.24, h=0.2, d=0.35))
    door = [(-2.605, 2.0, -0.05), (-2.605, 2.0, 0.75), (-2.605, 2.84, 0.75), (-2.605, 2.84, -0.05), (-2.605, 2.0, -0.05)]
    T.merge(K.stripe(door, (-1, 0, 0), 0.014))
    T.merge(K.handle((-2.6, 2.4, 0.55), (-2.6, 2.55, 0.55), (-1, 0, 0), stand=0.03, r=0.01))
    for y in (2.15, 2.7):
        T.merge(K.hinge((-2.62, y, -0.07), (0, 1, 0), 0.12, 0.018))
    for side in (-1, 1):
        f = (0.0, 0.0, float(side))
        T.merge(stowage_box((-2.2, 2.2, side * 1.3 - 0.06 if side > 0 else side * 1.3 - 0.06),
                            (-0.6, 2.7, side * 1.3 + 0.06 if side > 0 else side * 1.3 + 0.06), face=f))
        T.add('steel', tube([(-2.2, 2.82, side * 1.34), (-0.6, 2.82, side * 1.34)], 0.014, sides=6))
        T.merge(K.stencil('304', (-1.4, 2.42, side * 1.37), (0, 0, side), height=0.24))
        T.merge(smoke_cluster((0.35, 2.6, side * 1.12), (0.4, 0.0, side * 0.9)))
    ab = np.array([-2.3, 3.0, -1.0])
    T.add('steel', cylinder(ab, ab + (0, 0.1, 0), 0.04, seg=8, bevel=0.006))
    T.add('antenna', tube([ab + (0, 0.1, 0), ab + (-0.1, 2.2, 0)], 0.005, sides=5))
    turret.mesh.put(T)

    # Barrel: cradle and recoil cylinders, a bore evacuator and a two-baffle muzzle brake; rests
    # at 3 degrees on the travel lock and elevates about +Z.
    trunnion = np.array([0.3, 2.45, 0.0])
    barrel = Part('barrel', 'elevate', trunnion, group='turret', parent=turret, rest_deg=3.0, max_deg=45.0)
    B = Parts()
    B.add('paint', block(trunnion + (0.42, 0.0, 0.0), (0.36, 0.72, 0.8), 0.04, seg=2))
    for z in (-0.18, 0.18):
        B.add('paint', cylinder(trunnion + (0.55, 0.25, z), trunnion + (1.6, 0.25, z), 0.07, seg=14, bevel=0.012))
        B.add('chrome', cylinder(trunnion + (1.6, 0.25, z), trunnion + (1.75, 0.25, z), 0.035, seg=10))
    B.add('paint', block(trunnion + (1.0, 0.13, 0.0), (1.1, 0.12, 0.3), 0.02))
    st = [(0.6, 0.17), (0.62, 0.145), (1.8, 0.115), (2.55, 0.11), (2.65, 0.165), (3.3, 0.165), (3.4, 0.108), (4.85, 0.098)]
    B.merge(turned(st, trunnion, (1, 0, 0), seg=28))
    mb = trunnion + np.array([4.85, 0.0, 0.0])
    B.add('paint', cylinder(mb, mb + (0.6, 0, 0), 0.13, seg=24, bevel=0.01))
    for dx in (0.12, 0.42):
        B.add('paint', block(mb + (dx + 0.07, 0.0, 0.0), (0.14, 0.3, 0.44), 0.015))
        B.add('bore', block(mb + (dx + 0.07, 0.0, 0.0), (0.1, 0.2, 0.448)))
    B.add('paint', revolve([(0.0, 0.13), (0.0, 0.077)], origin=mb + (0.6, 0, 0), axis=(1, 0, 0), seg=24, orient=False))
    B.merge(bore(mb + (0.6, 0, 0), (1, 0, 0), 0.077, depth=0.3, seg=20))
    barrel.mesh.put(at_rest(barrel, B))
    return model('howitzer_like', P, [turret, barrel], skirt(-3.9, 3.9, -1.66, 1.66))


# ---- 5. quad anti-aircraft gun in a sandbag emplacement ----------------------------------------

def aa_gun_like():
    rng = np.random.default_rng(501)
    P = Parts()
    P.merge(K.sandbag_ring((0.0, 0.0, 0.0), 2.6, 4, rng, gap_deg=(160, 200)))
    P.merge(K.sandbag_ring((0.0, 0.0, 0.0), 2.95, 3, rng, gap_deg=(163, 197)))
    rs = np.array([0.0, 0.35, 0.7, 1.05, 1.4, 1.75, 2.05, 2.3, 2.5])
    th = np.linspace(0, 2 * math.pi, 49)
    floor = np.stack([rs[:, None] * np.cos(th)[None], np.full((len(rs), len(th)), 0.004),
                      -rs[:, None] * np.sin(th)[None]], -1)
    P.add('soil', K.sheet(floor, np.broadcast_to((0.0, 1.0, 0.0), floor.shape), floor[..., [0, 2]]))
    ang = np.linspace(0, 2 * math.pi, 48, endpoint=False)

    def ring(r, y):
        return [(math.cos(a) * r, y, math.sin(a) * r) for a in ang]
    sk = KitMesh()
    sk.add('skirt', K.planar(loft_solid([ring(3.75, -1.5), ring(3.3, -0.02)], caps=(True, False))))
    sk.add('skirt', K.planar([poly(np.array(ring(3.3, -0.02)), (0, 1, 0))]))
    # Ammunition boxes stacked by the wall, a long barrel chest, a can.
    for x, z, yaw, h in ((-1.6, 1.1, 0.3, 0), (-1.6, 1.1, 0.3, 1), (-1.85, 0.55, 0.5, 0), (-1.1, -1.65, 1.2, 0),
                         (-0.75, -1.85, 1.3, 0), (1.5, -1.3, 0.9, 0)):
        P.merge(ammo_box((x, h * 0.236, z), yaw))
    P.merge(ammo_box((0.6, 0.0, 1.85), -0.35, size=(1.9, 0.2, 0.25)))
    P.merge(K.jerrycan((1.6, 0.0, 1.1), 0.4))
    # Carriage on four wheels, jacked level, with its folded tow bar.
    P.add('paint_olive', rbox((-1.15, 0.42, -0.35), (1.15, 0.6, 0.35), 0.02, seg=2))
    for x in (-0.85, 0.85):
        P.add('paint_olive', rbox((x - 0.08, 0.42, -0.9), (x + 0.08, 0.55, 0.9), 0.012))
        for side in (-1, 1):
            w = K.wheel(0.38, 0.2, rim=0.5, seg=22, lugs=14, nuts=6, disc='olive_dusty')
            P.merge(w.moved(None if side > 0 else K.MIRROR_Z, (x, 0.38, side * 1.0)))
    for x, z in ((-1.3, -0.6), (-1.3, 0.6), (1.3, -0.6), (1.3, 0.6)):
        P.add('paint_olive', rbox((min(x, x * 0.85), 0.47, z - 0.05), (max(x, x * 0.85), 0.55, z + 0.05), 0.01))
        P.add('steel', cylinder((x, 0.05, z), (x, 0.52, z), 0.035, seg=8))
        P.add('olive_dusty', cylinder((x, 0.0, z), (x, 0.04, z), 0.14, seg=14, bevel=0.01))
        P.add('steel', tube([(x, 0.55, z), (x, 0.6, z), (x + 0.12, 0.6, z)], 0.012, sides=5))
    P.add('paint_olive', revolve([(0.0, 0.0), (0.0, 0.5), (0.1, 0.48), (0.1, 0.0)], origin=(0.0, 0.6, 0.0), axis=(0, 1, 0),
                                 seg=36, hard=[1, 2], orient=False))
    P.add('olive_dusty', tube(fillet_path([(1.15, 0.5, -0.3), (1.9, 0.36, 0.0), (1.15, 0.5, 0.3)], 0.15, 3), 0.035, sides=8))
    P.merge(ring_tube((1.98, 0.36, 0.0), 0.07, (0, 1, 0), r=0.016))
    P.merge(ground_blob((0.0, 0.0, 0.0), 2.8, 2.4))

    pivot = np.array([0.0, 0.7, 0.0])
    mount = Part('mount', 'train', pivot, group='mount')
    M = Parts()
    M.add('paint_olive', revolve([(0.0, 0.0), (0.0, 0.48), (0.08, 0.47), (0.08, 0.0)], origin=pivot, axis=(0, 1, 0),
                                 seg=36, hard=[1, 2], orient=False))
    trunnion = np.array([0.05, 1.38, 0.0])
    for side in (-1, 1):
        z0, z1 = sorted((side * 0.18, side * 0.24))
        M.add('paint_olive', rslab([(-0.35, 0.78), (0.45, 0.78), (0.45, 0.9), (0.25, 1.48), (-0.15, 1.48), (-0.35, 0.95)],
                                   z0, z1, 0.01))
        M.add('steel', cylinder(trunnion + (0, 0, side * 0.17), trunnion + (0, 0, side * 0.28), 0.06, seg=12, bevel=0.01))
        hw = np.array([-0.45, 1.05, side * 0.32])
        M.merge(ring_tube(hw, 0.12, (0, 0, 1), r=0.013))
        M.add('steel', tube([hw + (0.0, 0.12, 0.0), hw + (0.0, -0.12, 0.0)], 0.009, sides=5))
        M.add('steel', cylinder(hw, hw - (0, 0, side * 0.1), 0.016, seg=6))
        M.add('steel', block((-0.25, 0.85, side * 0.12), (0.2, 0.02, 0.1), 0.004))
    M.add('paint_olive', block((-0.62, 0.95, 0.0), (0.32, 0.05, 0.3), 0.012))
    M.add('paint_olive', block((-0.8, 1.2, 0.0), (0.05, 0.42, 0.3), 0.012, R=rz(-0.15)))
    M.add('steel', cylinder((-0.62, 0.78, 0.0), (-0.62, 0.93, 0.0), 0.04, seg=8))
    M.add('steel', cylinder((-0.25, 1.4, 0.0), (-0.25, 1.62, 0.0), 0.02, seg=6))
    M.merge(ring_tube((-0.25, 1.7, 0.0), 0.09, (1, 0, 0), r=0.006))
    M.add('steel', block((-0.25, 1.62, 0.0), (0.06, 0.04, 0.05), 0.006))
    mount.mesh.put(M)

    guns = Part('guns', 'elevate', trunnion, group='mount', parent=mount, rest_deg=10.0, max_deg=80.0)
    Gn = Parts()
    for side in (-1, 1):
        for up, fwd in ((0.11, 0.0), (-0.11, 0.12)):
            o = trunnion + np.array([fwd, up, side * 0.42])
            Gn.add('gunmetal', rbox(o + (-0.6, -0.075, -0.06), o + (0.35, 0.075, 0.06), 0.01))
            Gn.add('gunmetal', rbox(o + (-0.4, 0.075, -0.04), o + (0.2, 0.11, 0.04), 0.008))
            Gn.add('gunmetal', block(o + (0.0, -0.11, 0.0), (0.12, 0.08, 0.05), 0.008))
            Gn.add('gunmetal', cylinder(o + (0.35, 0, 0), o + (0.95, 0, 0), 0.042, seg=14, bevel=0.006))
            for k in range(6):
                Gn.add('bore', block(o + (0.42 + k * 0.09, 0.0, side * 0.043), (0.045, 0.024, 0.006)))
            Gn.add('gunmetal', cylinder(o + (0.95, 0, 0), o + (1.6, 0, 0), 0.026, seg=12))
            Gn.merge(turned([(0.0, 0.03), (0.14, 0.04)], o + (1.6, 0, 0), (1, 0, 0), seg=12, material='gunmetal',
                            mouth=0.016))
            Gn.add('paint_olive', rbox(o + (-0.36, -0.17, side * 0.1 - 0.07), o + (0.06, 0.07, side * 0.1 + 0.07), 0.012))
            Gn.add('steel', block(o + (-0.15, 0.08, side * 0.06), (0.12, 0.03, 0.08), 0.006))
        Gn.add('paint_olive', block(trunnion + (0.0, 0.0, side * 0.3), (0.5, 0.36, 0.06), 0.01))
    Gn.add('paint_olive', block(trunnion + (0.0, -0.18, 0.0), (0.45, 0.05, 0.62), 0.01))
    guns.mesh.put(at_rest(guns, Gn))
    return model('aa_gun_like', P, [mount, guns], sk)


# ---- 6. guard post (no one in it) ---------------------------------------------------------------

def infantry_squad_like():
    """Type 6, the guard post: a timber watchtower with a sandbagged platform and a searchlight,
    a sandbagged hut under a camouflage net, a boom barrier with concrete blocks at the road and a
    guyed radio mast, on a patch of trampled ground. The asset id is the one the map draws type 6
    with; nobody is modelled."""
    rng = np.random.default_rng(601)
    P = Parts()
    pad = [(-3.0, -2.6), (2.2, -2.9), (3.6, -1.2), (3.4, 2.5), (-1.0, 2.9), (-3.2, 1.6)]
    P.add('soil', K.rslab_plan(pad, -0.02, 0.012, 0.008))
    # Watchtower: four posts on footings, braced, a planked platform with a sandbag parapet and a
    # rail, a corrugated roof, a ladder and a searchlight.
    tc = np.array([-1.5, 0.0, -1.0])
    top = 2.4
    corners = [(dx, dz) for dx in (-0.9, 0.9) for dz in (-0.9, 0.9)]
    for dx, dz in corners:
        b = tc + (dx, 0.0, dz)
        P.add('wood', rbox(b + (-0.08, 0.0, -0.08), b + (0.08, top + 1.15, 0.08), 0.01, step=0.6))
        P.add('concrete', rbox(b + (-0.18, -0.05, -0.18), b + (0.18, 0.12, 0.18), 0.02))
    for (ax, az), (bx, bz) in (((-0.9, -0.9), (0.9, -0.9)), ((-0.9, 0.9), (0.9, 0.9)), ((-0.9, -0.9), (-0.9, 0.9)),
                               ((0.9, -0.9), (0.9, 0.9))):
        for y0, y1 in ((0.3, 2.2), (2.2, 0.3)):
            p, q = tc + (ax, y0, az), tc + (bx, y1, bz)
            P.add('wood', block((p + q) / 2, (float(np.linalg.norm(q - p)), 0.08, 0.06), 0.008, R=K.frame(q - p)))
        P.add('wood', block(tc + ((ax + bx) / 2, 1.25, (az + bz) / 2), (abs(bx - ax) + 0.12, 0.1, abs(bz - az) + 0.12), 0.01))
    for z in (-0.6, 0.0, 0.6):
        P.add('wood', rbox(tc + (-1.0, top - 0.22, z - 0.06), tc + (1.0, top - 0.12, z + 0.06), 0.01))
    P.add('wood', rbox(tc + (-1.05, top - 0.12, -1.05), tc + (1.05, top, 1.05), 0.015, step=0.4))
    for k in range(9):
        z = -1.05 + (k + 1) * 0.21
        P.merge(K.stripe([tc + (-1.04, top, z), tc + (1.04, top, z)], (0, 1, 0), 0.008))
    para = [tc + (0.82, 0, 0.3), tc + (0.82, 0, 0.84), tc + (-0.84, 0, 0.84), tc + (-0.84, 0, -0.84),
            tc + (0.82, 0, -0.84), tc + (0.82, 0, -0.3)]
    P.merge(K.sandbag_wall([(p[0], p[2]) for p in para], 3, rng, base_y=top))
    for (ax, az), (bx, bz) in (((-0.9, -0.9), (0.9, -0.9)), ((-0.9, 0.9), (0.9, 0.9)), ((-0.9, -0.9), (-0.9, 0.9))):
        P.add('wood', rbox(tc + (min(ax, bx) - 0.05, top + 0.88, min(az, bz) - 0.05),
                           tc + (max(ax, bx) + 0.05, top + 0.96, max(az, bz) + 0.05), 0.01))
    P.add('steel', block(tc + (0.0, top + 1.2, 0.0), (2.5, 0.04, 2.5), 0.01, R=rz(0.07)))
    for k in range(13):
        z = -1.2 + k * 0.2
        P.add('steel', block(tc + (0.0, top + 1.225, z), (2.5, 0.02, 0.03), 0.006, R=rz(0.07)))
    for s in (-1, 1):
        P.add('wood', tube([tc + (1.85, 0.0, s * 0.25), tc + (1.0, top, s * 0.25)], 0.035, sides=6))
    for k in range(1, 8):
        f = k / 8
        a = tc + np.array([1.85 - 0.85 * f, top * f, 0.0])
        P.add('wood', block(a, (0.05, 0.04, 0.56), 0.008))
    light = tc + np.array([0.82, top + 0.62, -0.7])
    P.add('steel', cylinder(light + (0, -0.18, 0), light + (0, -0.02, 0), 0.03, seg=8))
    P.add('steel', tube(fillet_path([light + (0, -0.05, -0.2), light + (0, -0.12, -0.2), light + (0, -0.12, 0.2),
                                     light + (0, -0.05, 0.2)], 0.05, 3), 0.014, sides=6))
    P.merge(K.lamp(light + (0.05, 0.06, 0.0), (1.0, -0.12, -0.3), 0.18, depth=0.32, body='paint_olive', guard=True))
    P.merge(ground_blob(tc, 2.3, 2.3))
    # Sandbagged hut: low walls round a timber frame, a plank roof with bags on it, a gap under the
    # roof to look out of.
    hc = np.array([1.3, 0.0, 0.8])
    walls = [hc + (-1.5, 0, 0.45), hc + (-1.5, 0, 1.3), hc + (1.5, 0, 1.3), hc + (1.5, 0, -1.3), hc + (-1.5, 0, -1.3),
             hc + (-1.5, 0, -0.45)]
    P.merge(K.sandbag_wall([(p[0], p[2]) for p in walls], 6, rng))
    for dx, dz in ((-1.3, -1.1), (-1.3, 1.1), (1.3, -1.1), (1.3, 1.1), (-1.3, -0.45), (-1.3, 0.45)):
        P.add('wood', rbox(hc + (dx - 0.06, 0.0, dz - 0.06), hc + (dx + 0.06, 1.15, dz + 0.06), 0.008))
    for dz in (-1.15, 0.0, 1.15):
        P.add('wood', rbox(hc + (-1.75, 1.03, dz - 0.07), hc + (1.75, 1.15, dz + 0.07), 0.01))
    P.add('wood', rbox(hc + (-1.75, 1.15, -1.5), hc + (1.75, 1.21, 1.5), 0.012, step=0.5))
    for row, dz in enumerate((-0.9, 0.0, 0.9)):
        P.merge(K.sandbag_wall([(hc[0] - 1.3, hc[2] + dz), (hc[0] + 1.3, hc[2] + dz)], 1, rng, base_y=1.21))
    P.merge(ground_blob(hc, 3.4, 3.0))
    # Road barrier: a post with a counterweighted boom across the track, a rest at its far end and
    # concrete blocks either side.
    bp = np.array([3.2, 0.0, -1.75])
    P.add('paint_olive', rbox(bp + (-0.1, 0.0, -0.1), bp + (0.1, 1.0, 0.1), 0.015))
    P.add('concrete', rbox(bp + (-0.3, -0.05, -0.3), bp + (0.3, 0.1, 0.3), 0.02))
    P.add('paint_olive', block(bp + (0.0, 1.05, 0.0), (0.22, 0.18, 0.2), 0.02))
    P.add('concrete', block(bp + (0.0, 1.05, -0.55), (0.2, 0.26, 0.3), 0.02))
    for k in range(9):
        z0 = bp[2] - 0.4 + k * 0.42
        P.add('stripe_red' if k % 2 else 'stripe_white', cylinder((bp[0], 1.05, z0), (bp[0], 1.05, z0 + 0.42), 0.05, seg=12,
                                                                  caps=(k == 0, k == 8)))
    rest = np.array([bp[0], 0.0, bp[2] + 3.55])
    P.add('wood', cylinder(rest, rest + (0, 0.95, 0), 0.06, seg=8))
    for s in (-1, 1):
        P.add('wood', tube([rest + (0, 0.9, 0), rest + (s * 0.1, 1.08, 0)], 0.03, sides=6))
    for z in (-2.45, 2.65):
        jersey = [(-0.3, 0.0), (0.3, 0.0), (0.25, 0.08), (0.1, 0.25), (0.08, 0.8), (-0.08, 0.8), (-0.1, 0.25), (-0.25, 0.08)]
        P.add('concrete', rslab(jersey, -1.0, 1.0, 0.012, R=K.ry(math.pi / 2), t=(2.7, 0.0, z)))
    P.add('paint_olive', block((3.75, 1.3, -1.75), (0.03, 0.5, 0.7), 0.01))
    P.add('wood', cylinder((3.75, 0.0, -1.75), (3.75, 1.05, -1.75), 0.04, seg=8))
    # Radio mast: telescoped tubes with guy wires, aerials on top; the cable to the hut.
    mc = np.array([-2.6, 0.0, 1.7])
    P.add('steel', block(mc + (0.0, 0.03, 0.0), (0.4, 0.06, 0.4), 0.01))
    for (y0, y1, r) in ((0.06, 2.0, 0.07), (2.0, 3.7, 0.055), (3.7, 5.2, 0.04)):
        P.add('paint_olive', cylinder(mc + (0, y0, 0), mc + (0, y1, 0), r, seg=12))
        P.add('steel', cylinder(mc + (0, y1 - 0.05, 0), mc + (0, y1 + 0.02, 0), r + 0.015, seg=12, bevel=0.005))
    P.add('antenna', tube([mc + (0, 5.2, 0), mc + (0, 6.4, 0)], 0.008, sides=5))
    for s in (-1, 1):
        P.add('antenna', tube([mc + (0, 5.05, 0), mc + (s * 0.5, 5.05, 0)], 0.008, sides=5))
        P.add('antenna', tube([mc + (0, 4.85, 0), mc + (0, 4.85, s * 0.45)], 0.008, sides=5))
    for a in (0.3, 2.4, 4.5):
        foot = mc + np.array([2.2 * math.cos(a), 0.0, 2.2 * math.sin(a)])
        P.add('cable', tube([mc + (0, 3.6, 0), foot + (0, 0.1, 0)], 0.005, sides=4))
        P.add('steel', cylinder(foot, foot + (0, 0.14, 0), 0.02, seg=6))
    P.add('cable', tube(fillet_path([mc + (0.15, 0.1, 0.0), mc + (0.6, 0.02, -0.2), hc + (-1.6, 0.02, 0.8),
                                     hc + (-1.5, 0.4, 0.8)], 0.3), 0.012, sides=5))
    # Stores under a camouflage net on two poles; cans by the hut door.
    P.merge(K.camo_net((1.1, 0.0, -2.2), (3.2, 2.2), 1.7, poles=((-0.22, 0.0), (0.22, 0.0)), rng=rng))
    P.merge(K.crate((0.35, 0.0, -2.35), (0.9, 0.5, 0.6), 0.2))
    P.merge(K.crate((1.3, 0.0, -2.25), (0.7, 0.4, 0.5), -0.3))
    P.merge(K.crate((1.3, 0.4, -2.25), (0.6, 0.3, 0.45), -0.1))
    P.merge(K.drum((2.1, 0.0, -2.0)))
    P.merge(ammo_box((0.0, 0.0, -1.75), 0.4))
    for k in range(3):
        P.merge(K.jerrycan((-0.45 + k * 0.2, 0.0, 1.7), 0.1))
    P.merge(K.drum((-0.6, 0.0, 2.3)))
    return model('infantry_squad_like', P, (), None, ao=dict(texel=0.03, reach=1.2))


# ---- writing ----------------------------------------------------------------------------------

def _points(meshes):
    """Every vertex but the ground-shadow patches, which only darken the ground round a model."""
    return np.concatenate([s.P for m in meshes for name, parts in m.by_material.items() if name != 'shadow'
                           for s in parts])


def _extent(meshes):
    P = _points(meshes)
    return P.min(axis=0), P.max(axis=0)


def build_glb(asset_id):
    model = BUILDS[asset_id]()
    body, parts, materials, sk = model['body'], model['parts'], model['materials'], model.get('skirt')
    every = [body] + ([sk] if sk is not None else []) + [p.mesh for p in parts]
    # Shading baked at the rest pose (before the parts move into their own frames) and dust low down.
    shade = [s for mesh in [body] + [p.mesh for p in parts] for name, ss in mesh.by_material.items()
             if name not in NO_SHADE for s in ss]
    K.bake_ao(shade, **model.get('ao', {}))
    K.grime(shade, height=0.8, amount=0.35)
    lo, hi = _extent(every)
    # The ground models stand on y = 0: what is above the ground is what a person sees.
    P = _points(every)
    P = P[P[:, 1] >= -0.01]
    vlo, vhi = P.min(axis=0), P.max(axis=0)
    for p in parts:
        for ps in p.mesh.by_material.values():
            for s in ps:
                s.P = s.P - p.pivot
    g = Gltf(f'AeroDT {Path(TOOL).name}')
    root = g.root(asset_id)
    g.mesh(asset_id, body, materials, parent=root)
    if sk is not None:
        g.mesh(SKIRT_NODE, sk, materials, parent=root,
               extras={'aerodt_ground_skirt': {'note': 'below the ground (y < 0); hide it where models are not '
                                                       'depth-tested against the terrain'}})
    index = {}
    for p in parts:
        parent = index[p.parent.name] if p.parent else root
        t = p.pivot - (p.parent.pivot if p.parent else 0.0)
        index[p.name] = g.mesh(p.name, p.mesh, materials, translation=t, parent=parent,
                               extras={'aerodt_ground_part': p.record()})
    K.finish(g, materials)
    raw = g.bytes()
    triangles = sum(len(I) for mesh in every for *_, I in mesh.primitives())
    size = hi - lo
    seen = vhi - vlo
    return raw, {'triangles': int(triangles),
                 'extent': {'x': round(float(size[0]), 4), 'y': round(float(size[1]), 4), 'z': round(float(size[2]), 4)},
                 'visible_extent': {'x': round(float(seen[0]), 4), 'y': round(float(seen[1]), 4),
                                    'z': round(float(seen[2]), 4)},
                 'bounds': {'min': [round(float(v), 4) for v in lo], 'max': [round(float(v), 4) for v in hi]},
                 'materials': len(g.doc['materials']), 'images': len(g.doc.get('images', [])),
                 'ground_parts': [p.record() for p in parts], 'skirt': sk is not None}


SKIRT_NODE = 'ground_skirt'

BUILDS = {'tank_like': tank_like, 'apc_like': apc_like, 'mrl_truck_like': mrl_truck_like,
          'howitzer_like': howitzer_like, 'aa_gun_like': aa_gun_like, 'infantry_squad_like': infantry_squad_like}
ORDER = tuple(BUILDS)

SPECS = {
    'tank_like': dict(
        title='전차 (주력전차형)', target_type=1, nominal={'length_m': 6.6, 'length_with_gun_m': 9.5, 'width_m': 3.3,
                                                     'height_m': 2.4},
        note=('A tracked battle tank: a 6.6 m hull (9.5 m with the gun) on six road wheels a side with three return '
              'rollers, a front idler and a rear sprocket, tracks of separate links with grousers and guide horns; '
              'track guards on brackets carrying box tanks and stowage boxes, a splash board and spare links on the '
              'glacis, a louvred engine deck, tow cables and guarded lamps, a stowage box across the rear; a low '
              'cast-dome turret with a cupola of vision blocks, a hatch ring with a heavy machine gun on a post, '
              'smoke dischargers, hand rails, an aerial and a bustle box with the turret number; a gun with a cast '
              'mantlet, sleeve bands and a bore evacuator, a searchlight beside it. Three-tone camouflage, weathered '
              'and dusty, with baked shading. A generic, fictional look-alike; stencilled numbers only.')),
    'apc_like': dict(
        title='장갑차 (8륜 장갑차형)', target_type=2, nominal={'length_m': 7.6, 'width_m': 2.9, 'height_m': 2.47},
        note=('An 8x8 wheeled armoured carrier: a boat-shaped hull of sloped plates over four axles in two pairs, '
              'lugged tyres on bolted wheels, two windscreens with their armoured shutters raised, a folded trim vane, '
              'guarded lamps, vision blocks and firing ports, side doors between the middle axles, tools, exhaust '
              'louvres and aerials, roof hatches, an engine grille and a water-jet door; a small conical turret with a '
              'heavy machine gun, a coaxial gun, a sight and smoke dischargers. Three-tone camouflage, weathered and '
              'dusty. A generic, fictional look-alike; stencilled numbers only.')),
    'mrl_truck_like': dict(
        title='방사포 (6륜 차량 다연장로켓)', target_type=3, nominal={'length_m': 7.35, 'width_m': 2.48, 'height_m': 2.85},
        note=('A 6x6 truck carrying a 30-tube rocket pack in three rows of ten: a bonneted cab with a two-pane '
              'windscreen, wings with guarded lamps, mirrors and a roof hatch, the exhaust stack behind the cab; a '
              'launcher platform with a turntable, the cradle with its geared elevating sector, the layer\'s seat, '
              'sight and hand wheels training on it, the banded pack elevating on its trunnions; stabiliser jacks at '
              'the rear. Olive drab, weathered and dusty. A generic, fictional look-alike; stencilled numbers only.')),
    'howitzer_like': dict(
        title='곡사포 (궤도형 자주곡사포)', target_type=4, nominal={'length_m': 7.8, 'length_with_gun_m': 9.6,
                                                            'width_m': 3.25, 'height_m': 3.15},
        note=('A tracked self-propelled howitzer: a front-engined hull on six road wheels with four return rollers and '
              'tracks of separate links, a driver\'s hatch and engine grilles on the glacis, a travel lock, tow cables, '
              'spare links and side stowage; a large welded turret at the rear with a cupola and machine gun, vents, '
              'side boxes with the turret number, smoke dischargers and a rear ammunition door; the barrel with its '
              'cradle, recoil cylinders, a bore evacuator and a two-baffle muzzle brake, resting on the travel lock. '
              'Three-tone camouflage, weathered and dusty. A generic, fictional look-alike; stencilled numbers only.')),
    'aa_gun_like': dict(
        title='고정고사포 (4연장 고사기관총 진지)', target_type=5, nominal={'emplacement_diameter_m': 6.7,
                                                                 'gun_length_m': 2.6, 'height_m': 2.4},
        note=('A quad anti-aircraft machine gun on a four-wheeled carriage jacked level in a circular emplacement of '
              'sandbags two bags thick with an entrance at the rear, on trampled ground: the mount with its seat, hand '
              'wheels and ring sight trains; the four guns in two stacked pairs with slotted barrel jackets, flash '
              'hiders and side ammunition boxes elevate. Ammunition boxes, a long chest and a can inside. A generic, '
              'fictional look-alike.')),
    'infantry_squad_like': dict(
        title='경계초소 (감시탑 초소)', target_type=6, nominal={'footprint_m': 6.8, 'tower_height_m': 3.65,
                                                        'mast_height_m': 6.4},
        note=('An unmanned guard post (경계초소; the map draws target type 6 with this asset id, and nobody is '
              'modelled): a timber watchtower on four braced posts with a planked platform, a sandbag parapet, a rail, '
              'a corrugated roof, a ladder and a searchlight; a sandbagged hut with a timber frame and a plank roof '
              'weighted with bags; stores under a camouflage net on two poles; a counterweighted boom barrier across '
              'the track with concrete blocks either side and a sign; a guyed radio mast with its cable to the hut; '
              'cans and a drum by the hut door, on trampled ground. Generic and fictional.')),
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


def metadata(asset_id, figures):
    spec = SPECS[asset_id]
    seen = figures['visible_extent']
    names = {1: '전차', 2: '장갑차', 3: '방사포', 4: '곡사포', 5: '고정고사포', 6: '경계초소'}
    return {
        'title': spec['title'],
        'source': {'provider': 'aerodt', 'url': '', 'original_file': None,
                   'note': f'Procedural model generated by {TOOL}'},
        'rights': {'label': 'AeroDT own work', 'credit': 'AeroDT procedural model', 'url': '',
                   'public_export': True,
                   'note': 'Generated in this repository; no third-party geometry, drawing or texture.'},
        'representation': 'mission_visualization',
        'aliases': [],
        'mumt': {'domain': 'MissionSim', 'target_type': spec['target_type'], 'target_name': names[spec['target_type']]},
        'display': {'reference_extent_m': round(max(seen['x'], seen['z']), 3), 'forward_axis': '+X', 'up_axis': '+Y',
                    'right_axis': '+Z (starboard)', 'origin': 'ground centre',
                    'origin_detail': ('on the ground (y = 0) at the centre of the footprint; the dirt skirt or berm '
                                      'below it runs about 1.5 m into the ground'),
                    'ground_skirt_node': SKIRT_NODE if figures['skirt'] else None,
                    'ground_skirt_note': ('Everything below y = 0 is in this node. Cesium clears the globe depth before '
                                          'drawing models when globe.depthTestAgainstTerrain is false, so there the '
                                          'skirt would be drawn over the terrain: hide the node in that case.'
                                          if figures['skirt'] else None),
                    'scale_basis': 'metres, plausible overall dimensions for the kind of equipment (generic display model)',
                    'nominal_dimensions': spec['nominal'],
                    'extent': {'length_x': seen['x'], 'height_y': seen['y'], 'span_z': seen['z']},
                    'extent_with_skirt': {'length_x': figures['extent']['x'], 'height_y': figures['extent']['y'],
                                          'span_z': figures['extent']['z']},
                    'note': spec['note']},
        # Which nodes the map moves and how (the MUM-T ground-model contract).
        'ground_parts': {'note': ('Each part is a glTF node whose origin is its pivot, authored at its rest pose. '
                                  "'train' turns about `axis` (+Y; 0 = facing the model's +X) toward what the target "
                                  "engages; 'elevate' turns about `axis` (+Z; a positive angle raises the +X end) from "
                                  '`rest_deg` (as authored) to `max_deg` when engaging. `at` is the pivot in model '
                                  'space (glTF axes); the map applies rotation(axis, angle - rest_deg) on the authored '
                                  'matrix.'),
                         'parts': figures['ground_parts']},
        'conversion': {'operation': 'procedural_build', 'tool': TOOL,
                       'note': 'Written by the tool from its constants; running it again writes the same bytes. '
                               'Bevelled solids, turned parts, lugged wheels and tracks of separate links from '
                               'ground_kit.py; PBR metallic-roughness materials with tiling base colour, normal and '
                               'occlusion-roughness-metallic images painted by the kit, and vertex colours carrying '
                               'ambient occlusion baked at the rest pose and dust low down.'},
    }


def register(asset_id, raw, figures):
    from asset_library import LIBRARY, add_asset, write_json
    digest = hashlib.sha256(raw).hexdigest()
    found = evidence(asset_id, digest)
    folder = LIBRARY / CATEGORY / asset_id
    model = folder / 'model.glb'
    if model.is_file() and model.read_bytes() != raw:
        model.unlink()           # this tool owns the asset: a new build replaces the old bytes
    add_asset(LIBRARY, asset_id, CATEGORY, raw, metadata(asset_id, figures), found.get('thumbnail'))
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
        raw, figures = build_glb(asset_id)
        built[asset_id] = (raw, figures)
        summary = {k: v for k, v in figures.items() if k != 'ground_parts'}
        print(json.dumps({'asset_id': asset_id, 'bytes': len(raw), 'sha256': hashlib.sha256(raw).hexdigest(), **summary}))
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
