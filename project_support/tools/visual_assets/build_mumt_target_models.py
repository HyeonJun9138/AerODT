"""Build the MUM-T FighterSim ground targets and jammers and register them in the visual-asset library.

Game-style display models of generic, fictional equipment, made here part by part with the shared
hard-surface kit (ground_kit.py): bevelled solids, lugged tyres on bolted rims, tracks of separate
links, weathered seamless paint, baked ambient occlusion and soft ground shadows. No third-party
3D model, drawing or texture is copied, so AeroDT owns the result. Sizes are plausible overall
dimensions for a display model, not a survey of any real vehicle, and nothing here encodes weapon
performance or a real deployment.

    tel_ballistic_like    이동식 탄도미사일 발사대  an 8x8 heavy launcher truck with split cabs either
                          side of the nose, a finned missile lying on an erector that raises it at the rear
    lra_gun_like          장사정포 갱도 진지 (자주포)  a tunnel portal in an earth and rock hill, a tracked
                          self-propelled gun half out of it
    lra_mrl_like          장사정포 갱도 진지 (방사포)  the same portal with a rocket-launcher truck
    command_post_like     지휘소                   a semi-buried bunker, two command trucks with shelters and
                          masts, tents and a generator under camouflage nets, a guyed lattice mast
    gnss_jammer_like      GNSS 재머                a 6x6 truck with a shelter, a telescopic mast and a ring of
                          antennas in radomes, a generator trailer
    datalink_jammer_like  데이터링크 재머          a 6x6 truck with a shelter and a turning antenna array

Axes are glTF's with the front on +X: +Y up, +Z to the right (starboard), metres. The origin is
on the ground (y = 0 is the ground surface) at the centre of the footprint; the two tunnel
positions put it at the portal mouth instead. Foundations, berms and the hill run on below the
ground so a model on a slope does not float.

Parts the map moves are glTF nodes of their own whose origin is the pivot, authored at their
rest pose; each carries `extras.aerodt_ground_part` and asset.json the same records under
`ground_parts` (the MUM-T map's contract: spin, scan, train, elevate, erect, round).

Materials are the kit's (ground_kit.materials(): seamless base colour, normal and
occlusion-roughness-metallic images, texture coordinates in metres) plus rock, foliage and bark
drawn here the same way. Ambient occlusion is baked into vertex colours per vehicle or group at
the rest pose, and the inside of the tunnels is shaded darker with depth. Running the tool again
writes the same bytes.

Validation is read, never invented: a Khronos validator report in
data/workspace/visual_assets/gltf/<id>.json and a browser receipt with the thumbnail it
rendered in data/workspace/visual_assets/browser/<id>.json|.jpg (check_mumt_target_models.cjs
writes both) count only when their sha256 is that of the model built.

    python project_support/tools/visual_assets/build_mumt_target_models.py --out DIR  # only write GLBs
    node   project_support/tools/visual_assets/check_mumt_target_models.cjs DIR       # validate, render
    python project_support/tools/visual_assets/build_mumt_target_models.py            # build and register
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
from aircraft_surfaces import Gltf, tangents, unit  # noqa: E402
from ground_kit import DEG, MIRROR_Z, TAU, Parts, rx, ry, rz  # noqa: E402

TOOL = 'project_support/tools/visual_assets/build_mumt_target_models.py'
CATEGORY = 'ground/military'
# Not shaded by the baked occlusion: decals and the soft ground patches lie on other faces, nets
# are cut-outs, lamps glow.
NO_SHADE = {'shadow', 'decal', 'net', 'tunnel_lamp'}


class Mesh(K.KitMesh):
    """A KitMesh that leaves out a material whose every triangle was dropped as empty."""

    def primitives(self):
        for item in super().primitives():
            if len(item[-1]):
                yield item


class Glb(Gltf):
    """The shared glTF writer, with the baked shading stored as one byte a channel (COLOR_0 as
    normalised unsigned bytes) instead of three floats: a third of the size, the same look."""

    def mesh(self, name, mesh, materials, translation=None, parent=0, extras=None):
        prims = []
        for mat_name, P, N, UV, C, I in mesh.primitives():
            spec = materials[mat_name]
            attrs = {'POSITION': self._accessor(P.astype(np.float32), 'VEC3', 5126, 34962, bounds=True),
                     'NORMAL': self._accessor(N.astype(np.float32), 'VEC3', 5126, 34962)}
            textured = bool(spec.get('textures'))
            if textured:
                attrs['TEXCOORD_0'] = self._accessor(UV.astype(np.float32), 'VEC2', 5126, 34962)
            if textured and 'normal' in spec['textures']:
                attrs['TANGENT'] = self._accessor(tangents(P, N, UV, I).astype(np.float32), 'VEC4', 5126, 34962)
            if C is not None:
                c8 = np.round(np.clip(np.column_stack([C, np.ones(len(C))]), 0, 1) * 255).astype(np.uint8)
                attrs['COLOR_0'] = self._accessor(c8, 'VEC4', 5121, 34962)
                self.doc['accessors'][attrs['COLOR_0']]['normalized'] = True
            big = len(P) > 65535
            idx = I.astype(np.uint32 if big else np.uint16).ravel()
            prims.append({'attributes': attrs,
                          'indices': self._accessor(idx, 'SCALAR', 5125 if big else 5123, 34963),
                          'material': self.material(mat_name, spec), 'mode': 4})
        self.doc['meshes'].append({'name': name, 'primitives': prims})
        node = {'name': name, 'mesh': len(self.doc['meshes']) - 1}
        if translation is not None:
            node['translation'] = [float(x) for x in translation]
        if extras:
            node['extras'] = extras
        self.doc['nodes'].append(node)
        index = len(self.doc['nodes']) - 1
        if index != parent:
            self.doc['nodes'][parent].setdefault('children', []).append(index)
        return index


class Part:
    """A node the map moves: its mesh is built where it sits; build_glb moves it into the
    node's own frame about `pivot` (model space)."""

    def __init__(self, node, role, pivot, *, parent=None, group=None, **fields):
        self.node, self.role, self.parent, self.group = node, role, parent, group
        self.pivot = np.asarray(pivot, float)
        self.fields = fields
        self.mesh = Mesh()

    def record(self):
        r = lambda v: [round(float(x), 4) for x in v]
        out = {'node': self.node, 'role': self.role, 'parent': self.parent, 'group': self.group, 'at': r(self.pivot)}
        for key, value in self.fields.items():
            out[key] = r(value) if isinstance(value, (list, tuple, np.ndarray)) else value
        return out


# ---- materials -------------------------------------------------------------------------------

def rock_tile(seed):
    t = K.Tile(512, (0.47, 0.45, 0.41), rough=0.9, seed=seed, metres=3.0)
    t.color *= (1 + 0.1 * t.field(0.6, octaves=4))[..., None]
    t.layer(K.smoothstep(0.2, 1.4, t.field(0.3, octaves=3)) * 0.5, (0.36, 0.34, 0.30))
    crack = np.exp(-(t.field(0.25, aspect=3.0, angle=0.4, octaves=2) / 0.03) ** 2)
    t.layer(crack * 0.75, (0.2, 0.19, 0.17), height=-1.5)
    t.layer(K.smoothstep(1.0, 1.8, t.field(0.15, octaves=3)) * 0.55, (0.52, 0.52, 0.36))
    t.layer(K.smoothstep(1.2, 2.0, t.field(0.4, octaves=2)) * 0.4, (0.26, 0.29, 0.17), rough=0.95)
    t.height += 1.2 * t.field(0.08, octaves=3)
    return t.images()


def foliage_tile(seed):
    t = K.Tile(512, (0.14, 0.2, 0.095), rough=0.86, seed=seed, metres=1.5)
    needles = t.field(0.012, aspect=3.0, angle=0.7, octaves=2)
    t.color *= (1 + 0.28 * needles)[..., None]
    t.layer(K.smoothstep(0.4, 1.6, t.field(0.2, octaves=3)) * 0.45, (0.22, 0.29, 0.12))
    t.layer(K.smoothstep(0.6, 1.8, -t.field(0.15, octaves=2)) * 0.5, (0.06, 0.09, 0.05))
    t.height += 1.4 * needles + 0.8 * t.field(0.08, octaves=2)
    return t.images()


def bark_tile(seed):
    t = K.Tile(256, (0.27, 0.21, 0.16), rough=0.93, seed=seed, metres=1.0)
    grain = t.field(0.03, aspect=7.0, octaves=2)
    t.color *= (1 + 0.25 * grain)[..., None]
    t.layer(K.smoothstep(1.0, 1.9, t.field(0.2, octaves=2)) * 0.4, (0.42, 0.41, 0.33))
    t.height += 1.6 * grain
    return t.images()


_OWN: dict = {}


def materials():
    """The kit's materials and the few drawn here (rock, foliage, bark, the dark of a tunnel and
    its lamps)."""
    mats = K.materials()
    if not _OWN:
        _OWN['rock'] = dict(color=(1.0, 1.0, 1.0), metallic=1.0, roughness=1.0, textures=rock_tile(41))
        _OWN['foliage'] = dict(color=(1.0, 1.0, 1.0), metallic=1.0, roughness=1.0, textures=foliage_tile(42))
        _OWN['bark'] = dict(color=(1.0, 1.0, 1.0), metallic=1.0, roughness=1.0, textures=bark_tile(43))
        _OWN['void'] = {'color': (0.012, 0.012, 0.012), 'roughness': 1.0}
        _OWN['tunnel_lamp'] = {'color': (0.9, 0.86, 0.72), 'roughness': 0.3, 'emissive': (0.92, 0.76, 0.46)}
    K.TILE.update({'rock': 3.0, 'foliage': 1.5, 'bark': 1.0})
    mats.update(_OWN)
    return mats


# ---- shading and small shapes ----------------------------------------------------------------

def surfaces_of(*groups):
    out = []
    for g in groups:
        if isinstance(g, Part):
            g = g.mesh
        items = g.by_material.items() if isinstance(g, K.KitMesh) else g.items()
        out += [s for name, v in items if name not in NO_SHADE for s in v]
    return out


def shade(*groups, texel=0.03, ground=0.0, grime=0.9, **kw):
    """Bake ambient occlusion over these groups together, then the mud thrown up near the ground."""
    S = surfaces_of(*groups)
    K.bake_ao(S, texel=texel, ground=ground, **kw)
    if grime:
        K.grime(S, ground=ground, height=grime, amount=0.45)


def tint(surfaces, f):
    """Multiply vertex colours by f(P) (n x 1 or n x 3)."""
    for s in K.flat(surfaces):
        C = np.ones((len(s.P), 3)) if s.C is None else s.C
        s.C = C * f(s.P)


def slab_zy(outline, x0, x1, r=0.0, **kw):
    """A solid with the front outline (z, y) running from x = x0 to x = x1 (faces, walls, plates
    seen from the front)."""
    return K.rslab([(-z, y) for z, y in outline], x0, x1, r, R=ry(math.pi / 2), **kw)


def terrain(xs, zs, h, rng, *, tone=0.14):
    """A height field over xs by zs (texture in metres), its colour varied in broad patches."""
    X, Z = np.meshgrid(np.asarray(xs, float), np.asarray(zs, float), indexing='ij')
    P = np.stack([X, h(X, Z), Z], -1)
    N = unit(np.cross(np.gradient(P, axis=1), np.gradient(P, axis=0)))
    N[N[..., 1] < 0] *= -1
    ph = rng.uniform(0, TAU, 3)
    wave = (np.sin(X * 0.21 + ph[0]) * np.sin(Z * 0.17 + ph[1]) + 0.6 * np.sin(X * 0.53 - Z * 0.41 + ph[2])) / 1.6
    C = np.repeat((1.0 - tone * (0.5 + 0.5 * wave))[..., None], 3, -1)
    return K.sheet(P, N, np.stack([X, Z], -1), C)


def stone(centre, size, rng):
    R = ry(rng.uniform(0, TAU)) @ rz(rng.uniform(-0.25, 0.25))
    radii = np.asarray(size, float) * rng.uniform(0.8, 1.2, 3)
    return K.superquadric(centre, radii, e_side=rng.uniform(0.75, 1.0), e_top=rng.uniform(0.7, 0.95), nu=14, nv=8,
                          R=R, jitter=0.18, rng=rng)


def bush(centre, size, rng):
    P = Parts()
    c = np.asarray(centre, float)
    for _ in range(3):
        o = (rng.random(3) - 0.5) * size * np.array([0.9, 0.2, 0.9])
        r = size * rng.uniform(0.35, 0.55, 3) * np.array([1.0, 0.72, 1.0])
        P.add('foliage', K.superquadric(c + o + (0.0, r[1] * 0.55, 0.0), r, e_side=0.9, e_top=0.85, nu=10, nv=6,
                                        jitter=0.3, rng=rng))
    return P


def conifer(base, height, rng):
    """A pine: a tapering trunk and five ragged tiers of needles."""
    P = Parts()
    b = np.asarray(base, float)
    P.add('bark', K.cylinder(b - (0, 0.4, 0), b + (0, height * 0.86, 0), 0.018 * height, r1=0.006 * height, seg=8))
    for k in range(5):
        y0 = height * (0.16 + 0.155 * k)
        r = height * (0.29 - 0.048 * k) * rng.uniform(0.9, 1.1)
        h = height * 0.3
        tier = K.revolve([(0.0, 0.0), (-0.06 * h, r), (0.05 * h, 0.82 * r), (h, 0.0)], origin=b + (0, y0, 0),
                         axis=(0, 1, 0), seg=14, hard=[1])
        ph, lobes = rng.uniform(0, TAU), 7
        for s in tier:
            d = s.P[:, [0, 2]] - b[[0, 2]]
            rr = np.linalg.norm(d, axis=1)
            k_ = 1 + 0.16 * np.sin(lobes * np.arctan2(d[:, 1], d[:, 0]) + ph) * (rr / max(rr.max(), 1e-9)) ** 2
            s.P[:, 0] = b[0] + d[:, 0] * k_
            s.P[:, 2] = b[2] + d[:, 1] * k_
        P.add('foliage', tier)
    return P


def guy(top, foot, *, r=0.006):
    """A guy wire from `top` to a stake at `foot` with a turnbuckle near the ground."""
    t, f = np.asarray(top, float), np.asarray(foot, float)
    d = unit(t - f)
    P = Parts()
    P.add('cable', K.cylinder(f + d * 0.6, t, r, seg=4, caps=(False, False)))
    P.add('steel', K.cylinder(f + d * 0.25, f + d * 0.6, 0.014, seg=6))
    P.add('cable', K.cylinder(f + (0, 0.12, 0), f + d * 0.25, r, seg=4, caps=(False, False)))
    P.add('steel', K.cylinder(f - (0, 0.3, 0), f + (0, 0.14, 0), 0.02, seg=6))
    return P


def jack(x, z, *, top=0.98, lowered=True):
    """A stabiliser jack on an outrigger from the frame, its foot on the ground (or folded up)."""
    s = 1.0 if z > 0 else -1.0
    P = Parts()
    z0, z1 = sorted((s * 0.45, z + s * 0.08))
    P.add('paint_dusty', K.rbox((x - 0.07, top - 0.12, z0), (x + 0.07, top, z1), 0.012))
    foot = 0.0 if lowered else 0.45
    P.add('paint', K.cylinder((x, foot + 0.32, z), (x, top + 0.04, z), 0.075, seg=12, bevel=0.01))
    P.add('chrome', K.cylinder((x, foot + 0.05, z), (x, foot + 0.34, z), 0.045, seg=10))
    P.add('paint_dusty', K.cylinder((x, foot, z), (x, foot + 0.06, z), 0.2, seg=16, bevel=0.012))
    return P


def telescopic_mast(base, height, *, r0=0.12, sections=5):
    """Stacked tubes from `base` upward, collared at each joint; returns (parts, top)."""
    P = Parts()
    b = np.asarray(base, float)
    step = height / sections
    P.add('paint', K.rbox((b[0] - 0.24, b[1], b[2] - 0.24), (b[0] + 0.24, b[1] + 0.16, b[2] + 0.24), 0.02))
    for k in range(sections):
        r = r0 * (1 - 0.14 * k)
        y0 = b[1] + k * step - (0.18 if k else -0.16)
        y1 = b[1] + (k + 1) * step
        P.add('steel' if k else 'paint', K.cylinder((b[0], y0, b[2]), (b[0], y1, b[2]), r, seg=14))
        P.add('paint', K.cylinder((b[0], y1 - 0.09, b[2]), (b[0], y1, b[2]), r * 1.22, seg=14, bevel=0.012))
        P.add('steel', K.block((b[0] + r * 1.3, y1 - 0.05, b[2]), (0.05, 0.03, 0.03), 0.006))
    return P, b + np.array([0.0, height, 0.0])


def lpda(centre, length, width, *, direction=(1.0, 0.0, 0.0), elements=12, vertical=False, material='antenna'):
    """A log-periodic array: twin booms, dipoles shortening toward the front, a feed cable."""
    c = np.asarray(centre, float)
    d = unit(np.asarray(direction, float))
    side = np.array([0.0, 1.0, 0.0]) if vertical else unit(np.cross(np.array([0.0, 1.0, 0.0]), d))
    up = unit(np.cross(d, side))
    P = Parts()
    Rb = np.stack([d, up, np.cross(d, up)], 1)
    for s in (-0.035, 0.035):
        P.add(material, K.block(c + up * s, (length, 0.04, 0.04), 0.008, R=Rb))
    for k in range(elements):
        f = k / (elements - 1)
        p = c - d * length / 2 + d * length * (f ** 0.85)
        half = width / 2 * (1 - 0.72 * f)
        P.add(material, K.cylinder(p + up * 0.035, p + up * 0.035 + side * half, 0.009, seg=6))
        P.add(material, K.cylinder(p - up * 0.035, p - up * 0.035 - side * half, 0.009, seg=6))
    P.add('black', K.block(c + d * (length / 2 + 0.04), (0.08, 0.1, 0.1), 0.01, R=Rb))
    return P


def dish(centre, direction, r, depth):
    """A dish opening toward `direction`: a pale face, a dark back, a feed on three struts."""
    c = np.asarray(centre, float)
    d = unit(np.asarray(direction, float))
    t = np.linspace(0.0, 1.0, 9)
    prof = [(depth * x * x - depth, r * x) for x in t]
    P = Parts()
    P.add('antenna', K.revolve(prof, origin=c, axis=d, seg=24, hard=[], orient=False))
    P.add('radome', K.revolve([(a + 0.008, b) for a, b in prof[::-1]], origin=c, axis=d, seg=24, hard=[], orient=False))
    P.add('antenna', K.revolve([(0.0, r - 0.01), (0.012, r), (0.03, r), (0.03, r - 0.03)], origin=c, axis=d, seg=24,
                               hard=[2], orient=False))
    focus = c + d * (r * r / (4 * depth) - depth)
    e1 = unit(np.cross(d, [0.0, 1.0, 0.0] if abs(d[1]) < 0.9 else [1.0, 0.0, 0.0]))
    e2 = np.cross(d, e1)
    for a in (0.0, TAU / 3, 2 * TAU / 3):
        rim = c + r * 0.95 * (math.cos(a) * e1 + math.sin(a) * e2)
        P.add('antenna', K.cylinder(rim, focus, 0.01, seg=5))
    P.add('antenna', K.cylinder(focus - d * 0.06, focus + d * 0.04, 0.045, seg=10, bevel=0.01))
    P.add('steel', K.cylinder(c - d * depth, c - d * (depth + 0.3), 0.03, seg=8))
    return P


# ---- the 8x8 launcher truck ------------------------------------------------------------------

TEL = dict(R=0.78, W=0.58, track=1.13, axles=(4.1, 2.1, -1.5, -3.5))
MISSILE = dict(length=11.25, r=0.44, nose=2.7, centre_y=2.62, tail_x=-4.9)


def fender(x, R, z0, z1, *, inner=0.07, outer=0.12, a0=0.2, a1=2.94, material='paint'):
    """An arched mudguard over the wheel at (x, R), across z0..z1."""
    arc_in = [(x + (R + inner) * math.cos(a), R + (R + inner) * math.sin(a)) for a in np.linspace(a0, a1, 14)]
    arc_out = [(x + (R + outer) * math.cos(a), R + (R + outer) * math.sin(a)) for a in np.linspace(a1, a0, 14)]
    return Parts().add(material, K.rslab(arc_in + arc_out, z0, z1, 0.015, smooth_deg=25))


def tel_body():
    P = Parts()
    R, W, tz = TEL['R'], TEL['W'], TEL['track']
    for x in TEL['axles']:
        for s in (-1.0, 1.0):
            P.merge(K.wheel(R, W, rim=0.52, lugs=20, seg=30).moved(None if s > 0 else MIRROR_Z, (x, R, s * tz)))
            z0, z1 = sorted((s * (tz - W / 2 - 0.07), s * (tz + W / 2 + 0.05)))
            P.merge(fender(x, R, z0, z1))
        P.add('paint_dusty', K.cylinder((x, R, -tz + 0.3), (x, R, tz - 0.3), 0.1, seg=12))
    # frame, deck and its edge, lockers, fuel tanks
    P.add('paint_dusty', K.rbox((-6.0, 0.72, -0.72), (5.0, 1.6, 0.72), 0.04, step=0.8))
    P.add('paint', K.rbox((-6.0, 1.6, -1.5), (3.3, 1.72, 1.5), 0.025, step=0.6))
    for s in (-1.0, 1.0):
        z0, z1 = sorted((s * 1.44, s * 1.52))
        P.add('paint', K.rbox((-6.02, 1.48, z0), (3.3, 1.74, z1), 0.015, step=0.8))
        n3 = (0.0, 0.0, s)
        for x0, x1 in ((-0.62, 1.22), (-5.35, -4.35)):
            z0, z1 = sorted((s * 0.84, s * 1.3))
            P.add('paint', K.rbox((x0, 1.72, z0), (x1, 2.12, z1), 0.03, seg=2, step=0.4))
            zo = s * 1.3
            P.merge(K.stripe([(x0 + 0.07, 1.79, zo), (x1 - 0.07, 1.79, zo), (x1 - 0.07, 2.05, zo), (x0 + 0.07, 2.05, zo),
                              (x0 + 0.07, 1.79, zo)], n3, 0.01))
            xm = 0.5 * (x0 + x1)
            P.merge(K.handle((xm - 0.12, 1.92, zo), (xm + 0.12, 1.92, zo), n3, stand=0.03, r=0.01))
            for xh in (x0 + 0.25, x1 - 0.25):
                P.merge(K.hinge((xh, 2.12, zo), (1, 0, 0), 0.14, 0.014))
        P.add('paint_olive', K.cylinder((-0.55, 1.3, s * 1.18), (1.15, 1.3, s * 1.18), 0.22, seg=18, bevel=0.03))
        for x in (-0.3, 0.9):
            ring = [(x, 1.3 + 0.235 * math.cos(a), s * 1.18 + 0.235 * math.sin(a)) for a in np.linspace(0, TAU, 25)]
            P.add('steel', K.tube(ring, 0.012, sides=5, closed=True))
        P.add('steel', K.cylinder((0.95, 1.52, s * 1.18), (0.95, 1.56, s * 1.18), 0.06, seg=10))
    # the two cabs either side of the nose, the engine bay and grille between them
    cab = [(3.3, 1.72), (5.95, 1.72), (6.12, 2.05), (5.88, 2.86), (5.72, 2.95), (3.42, 2.95), (3.3, 2.85)]
    a3, b3 = np.array([6.12, 2.05, 0.0]), np.array([5.88, 2.86, 0.0])
    tvec = unit(b3 - a3)
    nvec = unit(np.array([tvec[1], -tvec[0], 0.0]))
    L = float(np.linalg.norm(b3 - a3))

    def slope_x(y):
        return 6.12 - 0.24 * (y - 2.05) / 0.81
    for s in (-1.0, 1.0):
        za, zb = sorted((s * 0.56, s * 1.5))
        P.add('paint', K.rslab(cab, za, zb, 0.06, seg=2, step=0.35))
        c0, c1 = a3 + tvec * 0.08 + nvec * 0.004, a3 + tvec * (L - 0.07) + nvec * 0.004
        P.add('glass', K.quad([c0 + (0, 0, za + 0.08), c0 + (0, 0, zb - 0.08), c1 + (0, 0, zb - 0.08), c1 + (0, 0, za + 0.08)],
                              nvec))
        zm = 0.5 * (za + zb)
        P.add('black', K.tube([c0 + (0, 0, zm - 0.2) + nvec * 0.01, c1 + (0, 0, zm - 0.05) + nvec * 0.01], 0.008, sides=5))
        zo = s * 1.504
        n3 = np.array([0.0, 0.0, s])
        P.add('glass', K.quad([(4.62, 2.2, zo), (slope_x(2.2) - 0.12, 2.2, zo), (slope_x(2.75) - 0.12, 2.75, zo),
                               (4.62, 2.75, zo)], n3))
        P.add('glass', K.quad([(3.55, 2.25, zo), (4.4, 2.25, zo), (4.4, 2.75, zo), (3.55, 2.75, zo)], n3))
        zi = s * 0.556
        P.add('glass', K.quad([(4.9, 2.25, zi), (5.7, 2.25, zi), (5.7, 2.72, zi), (4.9, 2.72, zi)], -n3))
        P.add('glass', K.quad([(3.296, 2.32, za + 0.16), (3.296, 2.32, zb - 0.16), (3.296, 2.72, zb - 0.16),
                               (3.296, 2.72, za + 0.16)], (-1, 0, 0)))
        door = [(4.5, 1.8, zo), (5.85, 1.8, zo), (5.85, 2.1, zo), (slope_x(2.86) - 0.07, 2.86, zo), (4.5, 2.86, zo),
                (4.5, 1.8, zo)]
        P.merge(K.stripe(door, n3, 0.01))
        P.merge(K.handle((4.62, 2.06, zo), (4.78, 2.06, zo), n3, stand=0.03, r=0.01))
        for y in (1.98, 2.62):
            P.merge(K.hinge((5.83, y, zo + s * 0.012), (0, 1, 0), 0.1, 0.014))
        P.merge(K.stencil('305', (5.18, 1.98, zo + s * 0.002), n3, height=0.2))
        # mirror on an arm, steps and a grab handle, the lower front with its lamps
        arm0 = np.array([5.92, 2.5, s * 1.46])
        arm1 = arm0 + (0.1, -0.06, s * 0.34)
        P.add('steel', K.tube(K.fillet_path([arm0, arm0 + (0.0, 0.0, s * 0.16), arm1], 0.05), 0.013, sides=6))
        P.add('black', K.block(arm1, (0.05, 0.3, 0.2), 0.02))
        P.add('glass', K.quad([arm1 + (-0.027, -0.13, -0.08), arm1 + (-0.027, -0.13, 0.08), arm1 + (-0.027, 0.13, 0.08),
                               arm1 + (-0.027, 0.13, -0.08)], (-1, 0, 0)))
        z0, z1 = sorted((s * 0.56, s * 1.5))
        P.add('paint', K.rbox((5.02, 0.95, z0), (6.1, 1.72, z1), 0.04, seg=2, step=0.4))
        for y in (1.18, 1.46):
            zz = sorted((s * 1.42, s * 1.6))
            P.add('steel', K.rbox((5.12, y - 0.02, zz[0]), (5.5, y + 0.02, zz[1]), 0.006))
        P.merge(K.handle((4.42, 1.95, zo), (4.42, 2.7, zo), n3, stand=0.05, r=0.013))
        P.merge(K.lamp((6.11, 1.45, s * 1.18), (1, 0, 0), 0.1, guard=True))
        P.merge(K.lamp((6.11, 1.45, s * 0.84), (1, 0, 0), 0.07))
        P.merge(K.lamp((6.11, 1.18, s * 1.38), (1, 0, 0), 0.035, depth=0.05, lens='lamp_amber'))
        # roof hatch, a whip, the exhaust stack behind the cab
        P.add('paint', K.rbox((3.85, 2.94, 0.5 * (za + zb) - 0.3), (4.55, 3.0, 0.5 * (za + zb) + 0.3), 0.02, seg=2))
        P.add('paint', K.cylinder((3.6, 2.95, s * 1.3), (3.6, 3.04, s * 1.3), 0.05, seg=10))
        P.add('antenna', K.tube([(3.6, 3.04, s * 1.3), (3.45, 5.6, s * 1.32)], 0.006, sides=5))
        z = s * 1.32
        P.add('steel', K.cylinder((3.18, 1.72, z), (3.18, 3.2, z), 0.07, seg=12, caps=(True, False)))
        P.add('paint', K.cylinder((3.18, 2.05, z), (3.18, 2.95, z), 0.1, seg=12, bevel=0.012))
        P.add('steel', K.cylinder((3.2, 3.2, z), (3.3, 3.25, z), 0.075, seg=12))
    P.add('paint', K.rbox((3.3, 0.95, -0.56), (6.0, 2.1, 0.56), 0.04, seg=2, step=0.4))
    P.add('black', K.rbox((3.6, 2.1, -0.42), (5.6, 2.115, 0.42)))
    for x in np.linspace(3.68, 5.52, 12):
        P.add('paint', K.rbox((x - 0.035, 2.1, -0.42), (x + 0.035, 2.14, 0.42), 0.01))
    P.add('black', K.rbox((6.0, 1.05, -0.45), (6.015, 1.9, 0.45)))
    for z in np.linspace(-0.4, 0.4, 9):
        P.add('paint', K.rbox((5.99, 1.08, z - 0.016), (6.04, 1.87, z + 0.016), 0.008))
    P.add('paint', K.rbox((6.05, 0.8, -1.5), (6.3, 1.12, 1.5), 0.04, seg=2))
    for s in (-1.0, 1.0):
        hook = K.fillet_path([(6.26, 0.92, s * 0.62 - 0.06), (6.44, 0.92, s * 0.62 - 0.06), (6.44, 0.92, s * 0.62 + 0.06),
                              (6.26, 0.92, s * 0.62 + 0.06)], 0.05, 3)
        P.add('steel', K.tube(hook, 0.024, sides=7))
    # the rear: launch table folded up, the erector's axle in its bearings, jacks, lamps
    P.add('paint', K.cylinder((-6.32, 1.42, 0.0), (-6.2, 1.42, 0.0), 0.72, seg=30, bevel=0.02))
    P.add('steel', K.cylinder((-6.4, 1.42, 0.0), (-6.32, 1.42, 0.0), 0.2, seg=16, bevel=0.015))
    for a in np.arange(6) * TAU / 6:
        P.add('paint', K.block((-6.36, 1.42 + 0.45 * math.cos(a), 0.45 * math.sin(a)), (0.08, 0.5, 0.05), 0.01,
                               R=rx(-a)))
    for s in (-1.0, 1.0):
        P.add('paint_dusty', K.rbox((-6.24, 1.0, s * 0.5 - 0.06), (-5.95, 1.62, s * 0.5 + 0.06), 0.015))
        P.add('paint', K.rbox((-6.0, 1.72, s * 0.72 - 0.09), (-5.6, 2.24, s * 0.72 + 0.09), 0.025, seg=2))
        P.merge(jack(-5.72, s * 1.3, top=1.5, lowered=False))
        P.merge(K.lamp((-6.03, 1.35, s * 1.3), (-1, 0, 0), 0.05, depth=0.05, lens='lamp_red'))
        P.merge(K.lamp((-6.03, 1.35, s * 1.12), (-1, 0, 0), 0.035, depth=0.05, lens='lamp_amber'))
    P.add('steel', K.cylinder((-5.8, 2.1, -0.82), (-5.8, 2.1, 0.82), 0.1, seg=16, bevel=0.012))
    P.merge(K.ground_shadow((-0.1, 0.0, 0.0), 13.0, 3.1))
    return P


def tel_erector():
    pivot = np.array([-5.8, 2.1, 0.0])
    part = Part('erector', 'erect', pivot, group='tel', axis=[0.0, 0.0, 1.0], rest_deg=0.0, max_deg=88.0, when='halted')
    E = Parts()
    cy, r = MISSILE['centre_y'], MISSILE['r']
    for s in (-1.0, 1.0):
        z0, z1 = sorted((s * 0.24, s * 0.42))
        E.add('paint', K.rbox((-5.9, 1.95, z0), (3.2, 2.18, z1), 0.02, step=0.8))
        E.add('paint', K.cylinder((-5.8, 2.1, s * 0.24), (-5.8, 2.1, s * 0.52), 0.17, seg=16, bevel=0.015))
        E.add('black', K.tube([(-5.5, 2.2, s * 0.36), (2.9, 2.2, s * 0.36)], 0.02, sides=6))
    for x in (-5.6, -3.6, -1.0, 1.4, 3.05):
        E.add('paint', K.rbox((x - 0.08, 1.98, -0.42), (x + 0.08, 2.14, 0.42), 0.012))
    for x in (-3.6, -1.0, 1.4):
        ring = [(x - 0.09, r + 0.012), (x - 0.09, r + 0.13), (x + 0.09, r + 0.13), (x + 0.09, r + 0.012), (x - 0.09, r + 0.012)]
        E.add('paint', K.revolve(ring, origin=(0.0, cy, 0.0), axis=(1, 0, 0), seg=14, arc=(100, 260), hard=[1, 2, 3],
                                 orient=False))
        band = [(x - 0.035, r + 0.002), (x - 0.035, r + 0.012), (x + 0.035, r + 0.012), (x + 0.035, r + 0.002),
                (x - 0.035, r + 0.002)]
        E.add('black', K.revolve(band, origin=(0.0, cy, 0.0), axis=(1, 0, 0), seg=20, arc=(-82, 82), hard=[1, 2, 3],
                                 orient=False))
        for s in (-1.0, 1.0):
            E.add('steel', K.block((x, cy - 0.04, s * (r + 0.05)), (0.1, 0.1, 0.06), 0.01))
    E.add('paint', K.cylinder((-1.6, 1.86, 0.0), (1.9, 1.98, 0.0), 0.12, seg=14, bevel=0.015))
    E.add('chrome', K.cylinder((1.9, 1.98, 0.0), (2.7, 2.02, 0.0), 0.065, seg=12))
    E.add('paint', K.cylinder((2.7, 2.02, -0.12), (2.7, 2.02, 0.12), 0.08, seg=12))
    E.into(part.mesh)
    return part


def tel_missile():
    L, r, nose = MISSILE['length'], MISSILE['r'], MISSILE['nose']
    cy, tail = MISSILE['centre_y'], MISSILE['tail_x']
    part = Part('round', 'round', (tail + L / 2, cy, 0.0), parent='erector', group='tel', order=0,
                tip=[tail + L, cy, 0.0], munition=None)
    M = Parts()
    o = np.array([tail, cy, 0.0])
    t = np.linspace(0, 1, 14)[1:-1]
    ogive = [(L - nose + nose * x, r * math.sqrt(max(0.0, 1 - x ** 1.9))) for x in t]
    prof = [(0.0, 0.0), (0.0, 0.36), (0.05, 0.42), (0.12, r)] + [(x, r) for x in np.linspace(0.6, L - nose - 0.02, 5)]
    prof += ogive + [(L, 0.0)]
    M.add('paint_olive', K.revolve(prof, origin=o, axis=(1, 0, 0), seg=32, hard=[1]))
    for x in (1.0, 4.55, 7.35):
        M.add('steel', K.revolve([(x, r - 0.002), (x + 0.006, r + 0.01), (x + 0.034, r + 0.01), (x + 0.04, r - 0.002)],
                                 origin=o, axis=(1, 0, 0), seg=32, hard=[], orient=False))
    M.add('paint_olive', K.rbox((tail + 1.3, cy + r - 0.012, -0.05), (tail + L - nose - 0.3, cy + r + 0.035, 0.05), 0.012))
    fin = [(0.06, r - 0.03), (1.2, r - 0.03), (1.0, r + 0.52), (0.48, r + 0.52)]
    for k in range(4):
        a = (45 + 90 * k) * DEG
        M.add('paint_olive', K.rslab(fin, -0.022, 0.022, 0.008, R=rx(a), t=o))
        M.add('steel', K.rbox((-0.24, 0.12, -0.012), (0.0, 0.3, 0.012), 0.004, R=rx(a), t=o))
    M.add('steel', K.cylinder(o + (-0.16, 0, 0), o + (0.01, 0, 0), 0.27, r1=0.31, seg=24, bevel=0.01))
    M.add('void', K.cylinder(o + (-0.166, 0, 0), o + (-0.16, 0, 0), 0.22, seg=24))
    M.into(part.mesh)
    return part


def tel_ballistic_like():
    M = Mesh()
    body = tel_body()
    erector, missile = tel_erector(), tel_missile()
    shade(body, erector, missile)
    body.into(M)
    return 'tel_ballistic_like', [M], [erector, missile]


# ---- the tunnel positions --------------------------------------------------------------------

PORTAL = dict(width=5.6, spring=3.2, wall=0.8, depth=24.0)


def mound_height(x, z):
    """The hill over the tunnel: rises behind the portal face, runs out below the ground."""
    a = 17.5 * np.exp(-((x + 18.0) / 22.0) ** 2)
    b = np.exp(-(z / 15.0) ** 4)
    undulate = 0.55 * np.sin(x * 0.31 + 1.3) * np.sin(z * 0.27 + 0.4) + 0.35 * np.sin(x * 0.73 - z * 0.51)
    h = a * b - 1.5
    return np.maximum(h + undulate * np.clip((h + 1.5) / 4.0, 0, 1), -1.6)


def arch_outline(w, spring, n=16):
    """The opening, walked from the right foot over the arch to the left foot (z, y)."""
    r = w / 2
    return [(r, spring)] + [(r * math.cos(t), spring + r * math.sin(t)) for t in np.linspace(0, math.pi, n)[1:-1]] + \
        [(-r, spring)]


def depth_shade(P):
    """Daylight falling off into the tunnel (the map draws no shadows, so the dark is painted on)."""
    return np.repeat(np.clip(0.06 + 0.94 * np.exp(np.minimum(P[:, 0:1], 0.0) / 3.2), 0.05, 1.0), 3, axis=1)


def inside(profile, stations):
    """The inside of a passage: the (z, y) profile run along x through `stations`, facing in."""
    pr = np.asarray(profile, float)
    xs = np.asarray(stations, float)
    d = np.gradient(pr, axis=0)
    n2 = unit(np.stack([-d[:, 1], d[:, 0]], 1))
    X = np.broadcast_to(xs[:, None], (len(xs), len(pr)))
    P = np.stack([X, np.broadcast_to(pr[:, 1], X.shape), np.broadcast_to(pr[:, 0], X.shape)], -1)
    N = np.stack([np.zeros(X.shape), np.broadcast_to(n2[:, 1], X.shape), np.broadcast_to(n2[:, 0], X.shape)], -1)
    arc = np.r_[0.0, np.cumsum(np.linalg.norm(np.diff(pr, axis=0), axis=1))]
    UV = np.stack(np.broadcast_arrays(X, arc[None, :]), -1)
    s = K.sheet(P, N, UV)
    s.C = depth_shade(s.P)
    return s


def portal(rng):
    """A hardened tunnel mouth facing +X with its face at x = 0: the hill, the concrete face with
    its arch and coping, the lining running in with ribs and lamps, steel blast doors folded back,
    an apron with flared blast walls, rocks, scrub and pines. Returns (static, apron-side
    structures for shading)."""
    w, spring, t = PORTAL['width'], PORTAL['spring'], PORTAL['wall']
    top = spring + w / 2
    hill, built, dark = Parts(), Parts(), Parts()
    xs = np.r_[np.linspace(-64.0, -12.5, 30), np.linspace(-12.0, -t - 0.05, 16)]
    zs = np.linspace(-42.0, 42.0, 57)
    hill.add('grass', terrain(xs, zs, mound_height, rng))
    # the face: its top follows the hill, the arch is cut from its foot; coping and an arch ring
    zf = np.linspace(-19.0, 19.0, 39)
    yf = np.maximum(mound_height(np.full_like(zf, -t), zf), np.where(np.abs(zf) < w / 2 + 1.6, top + 1.1, 0.0))
    yf = np.maximum(yf, 0.4)
    yf[0] = yf[-1] = 0.4
    face = [(z, y) for z, y in zip(zf, yf)][::-1]
    face += [(-19.0, -1.2), (-w / 2, -1.2)] + arch_outline(w, spring)[::-1] + [(w / 2, -1.2), (19.0, -1.2)]
    built.add('concrete', slab_zy(face, -t, 0.0, 0.04))
    band = [(z, y + 0.12) for z, y in zip(zf, yf)] + [(z, y - 0.25) for z, y in zip(zf[::-1], yf[::-1])]
    built.add('concrete', slab_zy(band, -t - 0.1, 0.18, 0.03))
    ring_out = [(z * 1.12, spring + (y - spring) * 1.12) for z, y in arch_outline(w, spring)]
    ring = [(w / 2 + 0.34, -0.1)] + ring_out + [(-w / 2 - 0.34, -0.1), (-w / 2, -0.1)] + \
        arch_outline(w, spring)[::-1] + [(w / 2, -0.1)]
    built.add('concrete', slab_zy(ring, 0.0, 0.16, 0.03))
    for s in (-1.0, 1.0):
        built.add('steel', K.block((0.1, 1.2, s * (w / 2 + 0.6)), (0.12, 0.6, 0.4), 0.01))
        built.add('black', K.block((0.17, 1.2, s * (w / 2 + 0.6)), (0.01, 0.5, 0.3)))
    # the lining, its floor, ribs, a cable tray and lamps; the far end is dark
    lining = [(w / 2, 0.02)] + arch_outline(w, spring) + [(-w / 2, 0.02)]
    stations = [0.0, -0.5, -1.0, -1.6, -2.4, -3.4, -4.6, -6.0, -8.0, -10.5, -13.5, -17.0, -21.0, -PORTAL['depth']]
    dark.add('concrete', inside(lining, stations))
    X, Z = np.meshgrid(np.array(stations), np.linspace(-w / 2, w / 2, 4), indexing='ij')
    floor = K.sheet(np.stack([X, np.full(X.shape, 0.02), Z], -1), np.broadcast_to((0.0, 1.0, 0.0), X.shape + (3,)),
                    np.stack([X, Z], -1))
    floor.C = depth_shade(floor.P)
    dark.add('concrete', floor)
    dark.add('void', K.quad([(-PORTAL['depth'], 0.0, w / 2), (-PORTAL['depth'], 0.0, -w / 2),
                             (-PORTAL['depth'], top + 0.1, -w / 2), (-PORTAL['depth'], top + 0.1, w / 2)], (1, 0, 0)))
    rib = [(z * 0.975, spring + (y - spring) * 0.975) for z, y in arch_outline(w, spring, 20)]
    rib = [(rib[0][0], 0.02)] + rib + [(rib[-1][0], 0.02)]
    for x in (-1.6, -4.6, -7.6, -10.6, -13.6, -16.6):
        r3 = [(x, y, z) for z, y in rib]
        dark.add('steel', K.tube(r3, 0.05, sides=6))
    for s in (-1.0, 1.0):
        dark.add('steel', K.rbox((-PORTAL['depth'] + 0.3, 2.15, s * (w / 2 - 0.16)), (-0.3, 2.2, s * (w / 2 - 0.02)), 0.005))
        dark.add('cable', K.tube([(-PORTAL['depth'] + 0.3, 2.23, s * (w / 2 - 0.08)), (-0.3, 2.23, s * (w / 2 - 0.08))],
                                 0.02, sides=5))
    for x in (-3.0, -9.0, -15.0, -21.0):
        for s in (-1.0, 1.0):
            built.add('tunnel_lamp', K.block((x, 2.75, s * (w / 2 - 0.05)), (0.3, 0.08, 0.06), 0.01))
    # blast doors folded back against the walls, a rail across the floor
    for s in (-1.0, 1.0):
        z = s * (w / 2 - 0.12)
        dark.add('paint_olive', K.rbox((-3.4, 0.04, z - 0.09), (-0.9, spring + 0.4, z + 0.09), 0.03, seg=2, step=0.6))
        for y in (0.6, 1.4, 2.2, 3.0):
            dark.add('paint_olive', K.rbox((-3.35, y - 0.05, z - s * 0.09 - s * 0.05), (-0.95, y + 0.05, z - s * 0.09), 0.01))
        for y in (0.5, 1.8, 3.1):
            dark.add('steel', K.cylinder((-0.86, y - 0.2, z), (-0.86, y + 0.2, z), 0.07, seg=12, bevel=0.01))
    dark.add('steel', K.rbox((-0.6, 0.0, -w / 2), (-0.48, 0.035, w / 2), 0.005))
    for k in K.flat(dark.surfaces()):
        if k.C is None:
            k.C = depth_shade(k.P)
    # apron with joints and a drain, flared blast walls, earth banked behind them
    built.add('concrete', K.rbox((0.0, -0.6, -w / 2 - 1.4), (12.0, 0.02, w / 2 + 1.4), 0.03, step=1.0))
    for x in (3.0, 6.0, 9.0):
        built.merge(K.stripe([(x, 0.02, -w / 2 - 1.35), (x, 0.02, w / 2 + 1.35)], (0, 1, 0), 0.014))
    built.merge(K.stripe([(0.3, 0.02, 0.0), (11.9, 0.02, 0.0)], (0, 1, 0), 0.014))
    built.add('black', K.rbox((0.3, -0.05, -w / 2 + 0.05), (0.6, 0.021, w / 2 - 0.05)))
    for z in np.linspace(-w / 2 + 0.15, w / 2 - 0.15, 18):
        built.add('steel', K.rbox((0.3, 0.0, z - 0.012), (0.6, 0.024, z + 0.012), 0.003))
    for s in (-1.0, 1.0):
        foot = [(0.6, s * (w / 2 + 1.5)), (7.0, s * (w / 2 + 3.6)), (7.0, s * (w / 2 + 4.4)), (0.6, s * (w / 2 + 2.3))]
        built.add('concrete', K.rslab_plan(foot, -1.0, 2.6, 0.04))
        hill.add('grass', bank(s, w, rng))
    # vents on the hill, rocks broken out round the face, scrub and pines
    for z in (-3.5, 3.5):
        x = -14.0
        y = float(mound_height(np.array(x), np.array(z)))
        built.add('concrete', K.cylinder((x, y - 0.6, z), (x, y + 1.4, z), 0.36, seg=18, bevel=0.03))
        built.add('paint_olive', K.revolve([(0.0, 0.0), (0.0, 0.55), (0.12, 0.5), (0.2, 0.0)], origin=(x, y + 1.55, z),
                                           axis=(0, 1, 0), seg=18, hard=[1]))
        built.add('steel', K.cylinder((x, y + 1.4, z), (x, y + 1.56, z), 0.12, seg=10))
    for _ in range(16):
        x, z = rng.uniform(-40, -3), rng.uniform(-22, 22)
        y = float(mound_height(np.array(x), np.array(z)))
        if y < 0.2:
            continue
        size = rng.uniform(0.6, 1.8)
        hill.add('rock', stone((x, y + 0.1, z), (size, size * 0.55, size * rng.uniform(0.6, 1.0)), rng))
    for s in (-1.0, 1.0):
        for k in range(4):
            z = s * (w / 2 + 3.5 + 2.6 * k + rng.uniform(-0.6, 0.6))
            x = -t - rng.uniform(0.3, 2.0)
            y = max(float(mound_height(np.array(x), np.array(z))), 0.0)
            size = rng.uniform(1.0, 2.0)
            hill.add('rock', stone((x, y + 0.2, z), (size, size * 0.7, size * 0.9), rng))
    for _ in range(22):
        x, z = rng.uniform(-50, -2), rng.uniform(-30, 30)
        y = float(mound_height(np.array(x), np.array(z)))
        if y < -0.2:
            continue
        hill.merge(bush((x, y, z), rng.uniform(1.0, 2.2), rng))
    for x, z, h in ((-22, -9, 9.0), (-30, 6, 11.0), (-14, 12, 8.0), (-36, -4, 10.0), (-26, 15, 9.5), (-10, -13, 7.0)):
        y = float(mound_height(np.array(float(x)), np.array(float(z))))
        hill.merge(conifer((x, y, z), h, rng))
    # crates and drums by the left blast wall, a cable from the tunnel along the apron's edge
    zl = -(w / 2 + 1.0)
    for k, (x, dz) in enumerate(((5.0, 0.0), (5.95, 0.05), (5.45, 0.0))):
        built.merge(K.crate((x, 0.02 + (0.5 if k == 2 else 0.0), zl + dz), (0.9, 0.5, 0.6), 0.03 * k))
    for x in (7.2, 7.85):
        built.merge(K.drum((x, 0.02, zl - 0.1)))
    cable = [(-1.5, 0.05, w / 2 - 0.3), (0.5, 0.04, w / 2 + 0.5), (4.0, 0.04, w / 2 + 1.1), (8.0, 0.04, w / 2 + 1.0),
             (11.5, 0.04, w / 2 + 1.25)]
    built.add('cable', K.tube(K.fillet_path(cable, 0.8, 4), 0.025, sides=5))
    return hill, built, dark


def bank(side, w, rng):
    """Earth banked against the outside of a blast wall: highest at the wall, running out below
    the ground away from it and past its ends."""
    a = np.array([0.6, side * (w / 2 + 2.3)])
    b = np.array([7.0, side * (w / 2 + 4.4)])
    L = float(np.linalg.norm(b - a))
    along_dir = (b - a) / L
    out = np.array([-along_dir[1], along_dir[0]])
    out = out if out[1] * side > 0 else -out

    def h(X, Z):
        rel = np.stack([X - a[0], Z - a[1]], -1)
        t, d = rel @ along_dir, rel @ out
        along = np.clip(1 - np.maximum(np.maximum(-t, t - L), 0.0) / 2.5, 0.0, 1.0)
        across = np.where(d < -0.2, 0.0, np.exp(-(np.maximum(d, 0.0) / 2.6) ** 2))
        return 2.5 * along ** 1.5 * across - 0.35
    zs = np.sort(side * np.linspace(w / 2 + 1.2, w / 2 + 11.0, 24))
    return terrain(np.linspace(-1.5, 9.5, 26), zs, h, rng)


def sp_gun(dx=0.0, number='121'):
    """A tracked self-propelled gun facing +X, hull centre at x = dx: tracks of separate links on
    six road wheels a side, a long hull with sponsons, an open mount on the rear deck. Returns
    (body, turret part, barrel part)."""
    body = Parts()
    wheels = [(dx + x, 0.41, 0.335) for x in (-2.9, -1.9, -0.9, 0.1, 1.1, 2.1)]
    for s in (-1.0, 1.0):
        body.merge(K.running_gear(z=s * 1.385, width=0.47, drive=(dx + 2.95, 0.8, 0.3), idler=(dx - 3.62, 0.62, 0.29),
                                  wheels=wheels, rollers=[(dx - 1.4, 1.0, 0.1), (dx + 0.9, 1.0, 0.1)], pitch=0.16,
                                  thick=0.05, horn=0.07, sag=0.035))
    hull = [(-3.9, 0.48), (2.95, 0.48), (3.45, 0.86), (3.45, 1.08), (2.25, 1.7), (-3.9, 1.7)]
    body.add('paint', K.rslab([(x + dx, y) for x, y in hull], -1.1, 1.1, 0.05, seg=2, step=0.5))
    spon = [(-3.95, 1.24), (2.6, 1.24), (3.3, 1.34), (2.4, 1.76), (-3.95, 1.76)]
    for s in (-1.0, 1.0):
        z0, z1 = sorted((s * 1.06, s * 1.68))
        body.add('paint', K.rslab([(x + dx, y) for x, y in spon], z0, z1, 0.035, seg=2, step=0.5))
        n3 = np.array([0.0, 0.0, s])
        zo = s * 1.68
        body.merge(K.stencil(number, (dx + 0.9, 1.5, zo + s * 0.002), n3, height=0.24))
        # stowage boxes and tools on the sponson, a lamp at its front
        z0, z1 = sorted((s * 1.2, s * 1.62))
        body.add('paint', K.rbox((dx - 3.3, 1.76, z0), (dx - 1.55, 2.06, z1), 0.025, seg=2, step=0.4))
        body.merge(K.stripe([(dx - 3.22, 1.8, s * 1.624), (dx - 1.63, 1.8, s * 1.624), (dx - 1.63, 2.0, s * 1.624),
                             (dx - 3.22, 2.0, s * 1.624), (dx - 3.22, 1.8, s * 1.624)], n3, 0.01))
        body.merge(K.handle((dx - 2.55, 1.9, s * 1.624), (dx - 2.3, 1.9, s * 1.624), n3, stand=0.03, r=0.01))
        body.add('wood', K.cylinder((dx + 0.2, 1.81, s * 1.5), (dx + 1.6, 1.81, s * 1.5), 0.03, seg=8))
        body.add('steel', K.block((dx + 1.75, 1.795, s * 1.5), (0.3, 0.012, 0.2), 0.004))
        body.add('wood', K.cylinder((dx - 1.2, 1.8, s * 1.32), (dx - 0.2, 1.8, s * 1.32), 0.025, seg=8))
        body.add('steel', K.block((dx - 0.15, 1.8, s * 1.32), (0.08, 0.06, 0.3), 0.01))
        body.merge(K.lamp((dx + 2.95, 1.6, s * 1.4), (1, 0.2, 0), 0.08, guard=True))
        body.add('steel', K.tube(K.fillet_path([(dx + 3.45, 0.78, s * 0.72 - 0.06), (dx + 3.62, 0.78, s * 0.72 - 0.06),
                                                (dx + 3.62, 0.78, s * 0.72 + 0.06), (dx + 3.45, 0.78, s * 0.72 + 0.06)],
                                               0.04, 3), 0.024, sides=7))
        body.add('tyre', K.block((dx - 3.98, 0.85, s * 1.385), (0.02, 0.5, 0.5), 0.005))
    # driver's hatch and vision blocks, engine grilles, spare links on the glacis
    hx, hz = dx + 1.75, -0.55
    body.add('paint', K.revolve([(0.0, 0.0), (0.0, 0.38), (0.1, 0.36), (0.14, 0.3), (0.14, 0.0)], origin=(hx, 1.7, hz),
                                axis=(0, 1, 0), seg=24, hard=[1, 3]))
    body.add('paint', K.cylinder((hx - 0.02, 1.84, hz), (hx - 0.02, 1.88, hz), 0.29, seg=24, bevel=0.012))
    body.merge(K.hinge((hx - 0.3, 1.86, hz), (0, 0, 1), 0.3, 0.025))
    for k in range(3):
        a = (-40 + 40 * k) * DEG
        p = np.array([hx + 0.33 * math.cos(a), 1.86, hz + 0.33 * math.sin(a)])
        body.add('glass', K.block(p, (0.07, 0.06, 0.14), 0.008, R=ry(-a)))
    body.add('black', K.rbox((dx + 0.0, 1.69, -0.8), (dx + 1.3, 1.715, 0.8)))
    for x in np.linspace(dx + 0.06, dx + 1.24, 12):
        body.add('paint', K.rbox((x - 0.03, 1.7, -0.8), (x + 0.03, 1.74, 0.8), 0.008))
    gl = unit(np.array([3.45 - 2.25, 1.08 - 1.7, 0.0]))
    gn = unit(np.array([-gl[1], gl[0], 0.0]))
    gn = gn if gn[1] > 0 else -gn
    Rg = np.stack([gl, gn, np.array([0.0, 0.0, 1.0])], 1)
    for k, z in enumerate((-0.6, -0.15, 0.3)):
        p = np.array([dx + 2.85, 1.39, z]) + gn * 0.03
        body.add('track', K.block(p, (0.15, 0.05, 0.4), 0.01, R=Rg))
    # recoil spade folded at the back, its rams
    body.add('paint', slab_zy([(-1.0, 0.62), (1.0, 0.62), (1.05, 1.58), (-1.05, 1.58)], dx - 4.12, dx - 3.98, 0.03))
    for z in np.linspace(-0.9, 0.9, 7):
        body.add('steel', K.block((dx - 4.13, 0.57, z), (0.12, 0.12, 0.1), 0.02))
    for s in (-1.0, 1.0):
        body.add('paint', K.cylinder((dx - 3.7, 1.55, s * 0.7), (dx - 4.05, 1.2, s * 0.7), 0.07, seg=10, bevel=0.01))
        body.merge(K.hinge((dx - 4.05, 0.7, s * 0.7), (0, 0, 1), 0.2, 0.05))
    body.add('paint', K.cylinder((dx - 3.6, 1.7, -0.95), (dx - 3.6, 1.8, -0.95), 0.05, seg=10))
    body.add('antenna', K.tube([(dx - 3.6, 1.8, -0.95), (dx - 3.75, 4.3, -0.98)], 0.006, sides=5))
    # the open mount on the rear deck
    piv = np.array([dx - 1.6, 1.72, 0.0])
    turret = Part('gun_turret', 'train', piv, group='gun', axis=[0.0, 1.0, 0.0], when='engaging')
    T = Parts()
    T.add('paint', K.revolve([(0.0, 0.0), (0.0, 1.1), (0.1, 1.08), (0.14, 1.0), (0.14, 0.0)], origin=piv, axis=(0, 1, 0),
                             seg=40, hard=[1, 3]))
    for k in range(20):
        a = k * TAU / 20
        T.add('steel', K.cylinder(piv + (1.02 * math.cos(a), 0.1, 1.02 * math.sin(a)),
                                  piv + (1.02 * math.cos(a), 0.125, 1.02 * math.sin(a)), 0.022, seg=6))
    T.add('paint', K.rbox((dx - 2.6, 1.86, -0.95), (dx - 0.6, 2.25, 0.95), 0.04, seg=2, step=0.4))
    for s in (-1.0, 1.0):
        z0, z1 = sorted((s * 0.42, s * 0.56))
        T.add('paint', K.rslab([(dx - 2.4, 2.2), (dx - 0.7, 2.2), (dx - 1.05, 2.9), (dx - 2.1, 2.9)], z0, z1, 0.02, seg=2))
        T.add('steel', K.cylinder((dx - 1.5, 2.48, s * 0.56), (dx - 1.5, 2.48, s * 0.66), 0.16, seg=16, bevel=0.015))
        z0, z1 = sorted((s * 0.9, s * 0.96))
        T.add('paint', K.rbox((dx - 3.0, 1.88, z0), (dx - 2.0, 2.6, z1), 0.02, seg=2))
        T.merge(K.hinge((dx - 2.0, 2.24, s * 0.97), (0, 1, 0), 0.5, 0.02))
        T.add('paint', K.rbox((dx - 2.45, 2.25, s * 0.62 - 0.12), (dx - 2.15, 2.31, s * 0.62 + 0.12), 0.01))
        T.add('paint', K.rbox((dx - 2.47, 2.31, s * 0.62 - 0.12), (dx - 2.42, 2.62, s * 0.62 + 0.12), 0.01))
        rail = [(dx - 2.95, 2.25, s * 0.93), (dx - 2.95, 2.95, s * 0.93), (dx - 2.95, 2.95, s * 0.6)]
        T.add('steel', K.tube(K.fillet_path(rail, 0.08, 3), 0.018, sides=6))
    ring = [(dx - 1.5, 2.48 + 0.16 * math.cos(a), 0.72 + 0.16 * math.sin(a)) for a in np.linspace(0, TAU, 21)]
    T.add('steel', K.tube(ring, 0.012, sides=5, closed=True))
    T.add('steel', K.cylinder((dx - 1.5, 2.48, 0.66), (dx - 1.5, 2.48, 0.72), 0.02, seg=6))
    shield = [(-1.0, 1.9), (1.0, 1.9), (0.85, 2.72), (0.36, 2.72), (0.36, 2.12), (-0.36, 2.12), (-0.36, 2.72),
              (-0.85, 2.72)]
    T.add('paint', slab_zy(shield, dx - 0.62, dx - 0.5, 0.02))
    T.add('paint', K.rbox((dx - 2.95, 1.86, -0.5), (dx - 2.6, 2.4, 0.5), 0.02, seg=2))
    T.into(turret.mesh)
    # the barrel (rest 5 degrees) on its trunnions, built level about them and turned
    tp = np.array([dx - 1.5, 2.48, 0.0])
    barrel = Part('barrel', 'elevate', tp, parent='gun_turret', group='gun', axis=[0.0, 0.0, 1.0], rest_deg=5.0,
                  max_deg=40.0, when='engaging')
    B = Parts()
    B.add('paint', K.rbox((-1.55, -0.3, -0.28), (-0.25, 0.3, 0.28), 0.03, seg=2))
    B.add('steel', K.rbox((-1.62, -0.2, -0.2), (-1.55, 0.2, 0.2), 0.02))
    for s in (-1.0, 1.0):
        B.add('steel', K.cylinder((-1.2, 0.36, s * 0.17), (2.4, 0.36, s * 0.17), 0.085, seg=14, bevel=0.01))
        B.add('paint', K.cylinder((-1.2, 0.36, s * 0.17), (0.6, 0.36, s * 0.17), 0.125, seg=16, bevel=0.015))
    B.add('paint', K.rbox((-0.4, -0.27, -0.33), (1.6, 0.27, 0.33), 0.03, seg=2, step=0.5))
    prof = [(-0.25, 0.0), (-0.25, 0.24), (1.6, 0.235), (2.2, 0.2), (5.4, 0.17), (5.5, 0.205), (6.6, 0.205), (6.7, 0.165),
            (11.0, 0.14), (11.0, 0.0)]
    B.add('paint', K.revolve(prof, origin=(0.0, 0.0, 0.0), axis=(1, 0, 0), seg=24, hard=[1, 4, 5, 6, 7, 8]))
    B.add('steel', K.rbox((10.95, -0.17, -0.2), (11.72, 0.17, 0.2), 0.03, seg=2))
    for x in (11.1, 11.3, 11.5):
        for s in (-1.0, 1.0):
            z0, z1 = sorted((s * 0.195, s * 0.205))
            B.add('black', K.rbox((x - 0.05, -0.12, z0), (x + 0.05, 0.12, z1)))
    B.add('void', K.cylinder((11.7, 0.0, 0.0), (11.725, 0.0, 0.0), 0.085, seg=14))
    B.moved(None, tp).about(rz(5.0 * DEG), tp).into(barrel.mesh)
    body.merge(K.ground_shadow((dx - 0.2, 0.0, 0.0), 8.2, 3.6))
    return body, turret, barrel


def lra_gun_like():
    rng = np.random.default_rng(202)
    M = Mesh()
    hill, built, dark = portal(rng)
    body, turret, barrel = sp_gun(0.0)
    shade(body, turret, barrel)
    K.bake_ao(surfaces_of(built), surfaces_of(built, body, turret, barrel), texel=0.08, reach=2.5, ground=0.0)
    for p in (hill, built, dark, body):
        p.into(M)
    return 'lra_gun_like', [M], [turret, barrel]


def mrl_launcher(xt, yt):
    """A launcher on a turntable at (xt, yt): 12 framed tubes (rest 5 degrees, pointing forward
    over the cab) on A-frames. Returns the train and elevate parts."""
    pack = Part('launcher_pack', 'train', (xt, yt, 0.0), group='launcher', axis=[0.0, 1.0, 0.0], when='engaging')
    A = Parts()
    A.add('paint', K.revolve([(0.0, 0.0), (0.0, 0.92), (0.06, 0.92), (0.1, 0.88), (0.22, 0.86), (0.25, 0.8), (0.25, 0.0)],
                             origin=(xt, yt, 0.0), axis=(0, 1, 0), seg=40, hard=[1, 2, 5]))
    A.add('steel', K.revolve([(0.25, 0.0), (0.25, 0.74), (0.32, 0.72), (0.32, 0.0)], origin=(xt, yt, 0.0), axis=(0, 1, 0),
                             seg=40, hard=[1, 2]))
    for s in (-1.0, 1.0):
        z0, z1 = sorted((s * 0.6, s * 0.72))
        A.add('paint', K.rslab([(xt - 0.92, yt + 0.3), (xt + 0.5, yt + 0.3), (xt - 0.3, 2.97), (xt - 0.62, 2.97)], z0, z1,
                               0.02, seg=2, step=0.4))
        A.add('steel', K.cylinder((xt - 0.45, 2.85, s * 0.72), (xt - 0.45, 2.85, s * 0.8), 0.11, seg=14, bevel=0.012))
        A.add('paint', K.cylinder((xt + 0.42, yt + 0.32, s * 0.42), (xt + 0.68, 2.55, s * 0.42), 0.075, seg=12, bevel=0.01))
        A.add('chrome', K.cylinder((xt + 0.68, 2.55, s * 0.42), (xt + 0.74, 2.88, s * 0.42), 0.045, seg=10))
    A.into(pack.mesh)
    tp = np.array([xt - 0.45, 2.85, 0.0])
    tubes = Part('launcher_tubes', 'elevate', tp, parent='launcher_pack', group='launcher', axis=[0.0, 0.0, 1.0],
                 rest_deg=5.0, max_deg=45.0, when='engaging')
    B = Parts()
    L, r, pitch = 5.2, 0.15, 0.31
    for row in range(3):
        for col in range(4):
            y = 0.2 + r + row * pitch
            z = (col - 1.5) * pitch
            B.add('paint', K.revolve([(-0.1, r - 0.012), (-0.1, r), (L, r), (L, r - 0.012)], origin=(0.0, y, z),
                                     axis=(1, 0, 0), seg=18, hard=[1, 2], orient=False))
            B.add('steel', K.revolve([(L - 0.06, r), (L - 0.05, r + 0.012), (L - 0.005, r + 0.012), (L, r)],
                                     origin=(0.0, y, z), axis=(1, 0, 0), seg=18, hard=[], orient=False))
            B.add('void', K.cylinder((L - 0.45, y, z), (L - 0.44, y, z), r - 0.01, seg=18))
            B.add('paint_olive', K.revolve([(L - 0.44, 0.0), (L - 0.44, r - 0.03), (L - 0.3, r - 0.04), (L - 0.16, 0.0)],
                                           origin=(0.0, y, z), axis=(1, 0, 0), seg=14, hard=[1]))
            B.add('void', K.cylinder((-0.09, y, z), (-0.1, y, z), r - 0.012, seg=18))
    for x in (0.1, 1.6, 3.2, 4.8):
        B.add('paint', K.rbox((x - 0.08, 1.17, -0.68), (x + 0.08, 1.24, 0.68), 0.012))
        B.add('paint', K.rbox((x - 0.08, 0.15, -0.68), (x + 0.08, 0.22, 0.68), 0.012))
        for s in (-1.0, 1.0):
            z0, z1 = sorted((s * 0.62, s * 0.68))
            B.add('paint', K.rbox((x - 0.08, 0.15, z0), (x + 0.08, 1.24, z1), 0.012))
    B.add('paint', K.rbox((-0.2, 0.0, -0.4), (2.4, 0.2, 0.4), 0.02, seg=2))
    for s in (-1.0, 1.0):
        B.add('paint', K.rbox((-0.12, -0.08, s * 0.52 - 0.08), (0.12, 0.2, s * 0.52 + 0.08), 0.015))
        B.add('steel', K.cylinder((0.0, 0.0, s * 0.44), (0.0, 0.0, s * 0.72), 0.07, seg=12))
        B.add('cable', K.tube([(0.2, 0.25, s * 0.7), (2.6, 0.25, s * 0.7), (4.6, 0.3, s * 0.7)], 0.02, sides=5))
    B.moved(None, tp).about(rz(5.0 * DEG), tp).into(tubes.mesh)
    return pack, tubes


def lra_mrl_like():
    rng = np.random.default_rng(303)
    M = Mesh()
    hill, built, dark = portal(rng)
    dx = 1.6
    truck, info = K.truck(axles=(2.35, -1.05, -2.45), R=0.56, W=0.4, track=1.0, cab='bonnet', rear=-3.7, spare=False,
                          number='207')
    body = truck.moved(None, (dx, 0.0, 0.0))
    body.add('paint', K.rbox((dx - 3.7, info['deck_y'], -1.2), (dx + info['body_x1'], 1.25, 1.2), 0.03, step=0.6))
    for s in (-1.0, 1.0):
        body.merge(jack(dx - 3.35, s * 1.28, top=1.0))
        body.add('steel', K.tube([(dx - 3.6, 1.32, s * 1.15), (dx + 0.2, 1.32, s * 1.15)], 0.02, sides=6))
    body.merge(K.ground_shadow((dx - 0.2, 0.0, 0.0), 7.6, 2.7))
    pack, tubes = mrl_launcher(dx - 2.0, 1.25)
    shade(body, pack, tubes)
    K.bake_ao(surfaces_of(built), surfaces_of(built, body, pack, tubes), texel=0.08, reach=2.5, ground=0.0)
    for p in (hill, built, dark, body):
        p.into(M)
    return 'lra_mrl_like', [M], [pack, tubes]


# ---- the command post ----------------------------------------------------------------------------

def bunker(rng, at):
    """A semi-buried bunker: an earth mound with an entrance cut into it, concrete retaining walls
    as high as the cut, a concrete face with a steel door, a floor and steps up to the ground at
    the far end, sandbags either side of the way out, vents and a periscope on top. Returns
    (mound, structures)."""
    ax, az = at
    mound = lambda x, z: 3.2 * np.exp(-(((x - ax) / 8.0) ** 2 + ((z - az) / 7.0) ** 2) ** 1.3) - 1.0
    x0, x1 = ax + 1.5, ax + 8.5
    inner, outer = 1.65, 2.05

    def cut(x, z):
        # cut from just behind the face wall, so the earth's edge is hidden behind it
        return np.where((x > x0 - 0.55) & (x < x1) & (np.abs(z - az) < 2.0), -0.95, mound(x, z))
    xs = np.unique(np.r_[np.linspace(ax - 14, ax + 14, 36), x0 - 0.6, x0 - 0.5, x1 - 0.05, x1 + 0.05])
    zs = np.unique(np.r_[np.linspace(az - 13, az + 13, 34), az - 2.1, az - 1.95, az + 1.95, az + 2.1])
    earth, built = Parts(), Parts()
    earth.add('grass', terrain(xs, zs, cut, rng))
    wall = [(az - 2.1, -1.0), (az - 0.7, -1.0), (az - 0.7, 1.15), (az + 0.7, 1.15), (az + 0.7, -1.0), (az + 2.1, -1.0),
            (az + 2.1, 2.5), (az - 2.1, 2.5)]
    built.add('concrete', slab_zy(wall, x0 - 0.5, x0, 0.03))
    built.add('paint_olive', K.rbox((x0 - 0.36, -0.95, az - 0.68), (x0 - 0.3, 1.13, az + 0.68), 0.01, step=0.5))
    built.merge(K.stripe([(x0 - 0.295, -0.9, az - 0.6), (x0 - 0.295, 1.08, az - 0.6)], (1, 0, 0), 0.012))
    built.merge(K.handle((x0 - 0.3, 0.05, az + 0.45), (x0 - 0.3, 0.35, az + 0.45), (1, 0, 0), stand=0.05, r=0.014))
    for y in (-0.6, 0.7):
        built.merge(K.hinge((x0 - 0.29, y, az - 0.66), (0, 1, 0), 0.16, 0.025, material='paint_olive'))
    xw = np.linspace(x0, x1, 12)
    for s in (-1.0, 1.0):
        top = [max(float(mound(np.array(x), np.array(az + s * 2.1))), 0.05) + 0.12 for x in xw]
        side = [(x0, -1.0), (x1, -1.0)] + [(x, y) for x, y in zip(xw[::-1], top[::-1])]
        z0, z1 = sorted((az + s * inner, az + s * outer))
        built.add('concrete', K.rslab(side, z0, z1, 0.03, smooth_deg=25))
        built.merge(K.sandbag_wall([(x1 - 1.4, az + s * 2.5), (x1 + 1.2, az + s * 2.5)], 3, rng))
    built.add('concrete', K.rbox((x0, -1.0, az - inner), (x1 - 2.4, -0.88, az + inner), 0.02, step=0.8))
    for k in range(4):
        built.add('concrete', K.rbox((x1 - 2.4 + 0.6 * k, -1.0, az - inner), (x1, -0.88 + 0.22 * (k + 1), az + inner), 0.015))
    top = float(mound(np.array(float(ax)), np.array(float(az))))
    for dz in (-2.0, 2.4):
        built.add('steel', K.cylinder((ax - 1.0, top - 0.4, az + dz), (ax - 1.0, top + 0.85, az + dz), 0.12, seg=12))
        built.add('paint_olive', K.revolve([(0.0, 0.0), (0.0, 0.26), (0.08, 0.24), (0.16, 0.0)],
                                           origin=(ax - 1.0, top + 0.9, az + dz), axis=(0, 1, 0), seg=14, hard=[1]))
    built.add('steel', K.cylinder((ax + 0.5, top - 0.3, az), (ax + 0.5, top + 1.3, az), 0.06, seg=10))
    built.add('steel', K.block((ax + 0.55, top + 1.32, az), (0.16, 0.12, 0.12), 0.015))
    built.add('glass', K.quad([(ax + 0.632, top + 1.28, az - 0.05), (ax + 0.632, top + 1.28, az + 0.05),
                               (ax + 0.632, top + 1.36, az + 0.05), (ax + 0.632, top + 1.36, az - 0.05)], (1, 0, 0)))
    built.add('paint', K.cylinder((ax - 2.0, top - 0.2, az - 0.6), (ax - 2.0, top + 0.1, az - 0.6), 0.05, seg=10))
    built.add('antenna', K.tube([(ax - 2.0, top + 0.1, az - 0.6), (ax - 2.1, top + 4.0, az - 0.62)], 0.006, sides=5))
    for _ in range(6):
        a = rng.uniform(0, TAU)
        rr = rng.uniform(4.0, 7.0)
        x, z = ax + rr * math.cos(a) - 1.0, az + rr * math.sin(a)
        y = float(mound(np.array(x), np.array(z)))
        if y > 0 and not (x > ax + 1 and abs(z - az) < 3.0):
            earth.merge(bush((x, y, z), 1.2, rng))
    return earth, built


def ridge_tent(centre, yaw, *, length=4.4, width=3.4, height=2.3, wall=1.2, sag=0.08):
    """A canvas ridge tent with a slack ridge, poles, guy lines to pegs and a stove pipe."""
    P = Parts()
    sections = []
    for f in np.linspace(-0.5, 0.5, 5):
        dip = sag * (1 - (2 * f) ** 2)
        bulge = 0.04 * (1 - (2 * f) ** 2)
        sections.append((f * length, [(-width / 2 - bulge, 0.0), (width / 2 + bulge, 0.0), (width / 2 + bulge, wall - dip * 0.5),
                                      (0.0, height - dip), (-width / 2 - bulge, wall - dip * 0.5)]))
    P.add('canvas', K.rloft(sections, 0.03, smooth_deg=12))
    xe = -length / 2 - 0.006
    P.add('void', K.quad([(xe, 0.02, 0.45), (xe, 0.02, -0.45), (xe, 1.7, -0.28), (xe, 1.7, 0.28)], (-1, 0, 0)))
    P.add('canvas', K.cylinder((xe - 0.05, 1.75, -0.5), (xe - 0.05, 1.75, 0.5), 0.07, seg=10))
    for x in (-length / 2 - 0.35, length / 2 + 0.35):
        P.add('wood', K.cylinder((x * 0.93, 0.0, 0.0), (x * 0.93, height + 0.18, 0.0), 0.03, seg=8))
        for z in (-1.0, 1.0):
            P.add('cable', K.cylinder((x * 0.93, height + 0.1, 0.0), (x * 1.3, 0.0, z * 0.8), 0.006, seg=4,
                                      caps=(False, False)))
            P.add('wood', K.cylinder((x * 1.3, -0.1, z * 0.8), (x * 1.3, 0.15, z * 0.8), 0.02, seg=5))
    for xf in (-0.25, 0.25):
        for s in (-1.0, 1.0):
            p = np.array([xf * length, wall, s * width / 2])
            q = np.array([xf * length, 0.0, s * (width / 2 + 1.0)])
            P.add('cable', K.cylinder(p, q, 0.005, seg=4, caps=(False, False)))
            P.add('wood', K.cylinder(q - (0, 0.1, 0), q + (0, 0.15, 0), 0.02, seg=5))
    P.add('steel', K.cylinder((length * 0.3, height - 0.5, 0.6), (length * 0.3, height + 0.7, 0.6), 0.06, seg=10))
    P.add('steel', K.cylinder((length * 0.3, height + 0.7, 0.6), (length * 0.3, height + 0.76, 0.6), 0.11, seg=10))
    return P.moved(ry(yaw), centre)


def lattice_mast(base, height, *, side=0.5):
    """A guyed triangular lattice mast on a footing, a dipole and a beacon at the top."""
    P = Parts()
    b = np.asarray(base, float)
    legs = [b + side / math.sqrt(3) * np.array([math.cos(a), 0.0, math.sin(a)]) for a in (0.0, TAU / 3, 2 * TAU / 3)]
    P.add('concrete', K.cylinder(b - (0, 0.5, 0), b + (0, 0.25, 0), 0.6, seg=16, bevel=0.03))
    for p in legs:
        P.add('steel', K.cylinder(p, p + (0, height, 0), 0.028, seg=6))
    n = int(height)
    for k in range(n):
        y0, y1 = k * 1.0, (k + 1) * 1.0
        for i in range(3):
            a, c = legs[i], legs[(i + 1) % 3]
            P.add('steel', K.cylinder(a + (0, y0, 0), c + (0, y1, 0), 0.01, seg=4, caps=(False, False)))
            P.add('steel', K.cylinder(a + (0, y1, 0), c + (0, y1, 0), 0.01, seg=4, caps=(False, False)))
    top = b + (0, height, 0)
    P.add('antenna', K.cylinder(top, top + (0, 2.5, 0), 0.025, r1=0.01, seg=6))
    P.add('antenna', K.cylinder(top + (0, 1.2, -1.4), top + (0, 1.2, 1.4), 0.015, seg=5))
    P.add('lamp_red', K.revolve([(0.0, 0.0), (0.0, 0.05), (0.06, 0.04), (0.1, 0.0)], origin=top + (0, 2.5, 0),
                                axis=(0, 1, 0), seg=10, hard=[1]))
    for level in (0.45, 0.85):
        for a in (0.4, 0.4 + TAU / 3, 0.4 + 2 * TAU / 3):
            reach = height * (0.55 if level < 0.6 else 0.75)
            P.merge(guy(b + (0, height * level, 0), b + (reach * math.cos(a), 0.0, reach * math.sin(a))))
    return P


def command_vehicle(*, dish_on=False, number='411', spare=True):
    """A command truck: a 6x6 truck with an equipment shelter, a telescopic mast carrying an
    array (or a small dish), whips and lowered jacks."""
    P, info = K.truck(axles=(2.35, -1.05, -2.45), rear=-3.7, number=number, spare=spare, seg=20)
    x0, x1 = info['body_x0'] + 0.1, info['body_x1']
    y0, y1 = info['deck_y'], 3.35
    P.merge(K.shelter(x0, x1, y0, y1, 1.18, number=number))
    mast, top = telescopic_mast((x0 + 0.5, y1, 0.82), 5.5, r0=0.09, sections=4)
    P.merge(mast)
    if dish_on:
        P.add('steel', K.cylinder(top, top + (0.0, 0.35, 0.0), 0.04, seg=8))
        P.merge(dish(top + (0.15, 0.6, 0.0), (1.0, 0.35, 0.0), 0.55, 0.18))
    else:
        P.add('steel', K.cylinder(top, top + (0.0, 0.5, 0.0), 0.04, seg=8))
        P.merge(lpda(top + (0.4, 0.55, 0.0), 2.2, 2.6, elements=11))
    for z in (-0.8, 0.0):
        P.add('paint', K.cylinder((x1 - 0.4, y1, z), (x1 - 0.4, y1 + 0.1, z), 0.05, seg=10))
        P.add('antenna', K.tube([(x1 - 0.4, y1 + 0.1, z), (x1 - 0.6, y1 + 3.7 + z, z)], 0.006, sides=5))
    for x in (x0 + 0.3, 0.2):
        for s in (-1.0, 1.0):
            P.merge(jack(x, s * 1.28))
    P.add('cable', K.tube(K.fillet_path([(x0 + 0.3, y0 + 0.4, -1.19), (x0 - 0.2, 0.6, -1.25), (x0 - 1.0, 0.03, -1.4),
                                         (x0 - 3.0, 0.03, -1.6)], 0.4, 3), 0.022, sides=5))
    P.merge(K.ground_shadow((-0.2, 0.0, 0.0), 7.6, 2.7))
    return P


def command_post_like():
    rng = np.random.default_rng(404)
    M = Mesh()
    earth, built = bunker(rng, (-13.0, 0.0))
    shade(built, texel=0.04, grime=0.0)
    earth.into(M)
    built.into(M)
    for centre, yaw, kw in (((7.0, 0.0, -9.5), 0.0, {'number': '411'}),
                            ((3.0, 0.0, 10.5), 25 * DEG, {'number': '416', 'dish_on': True, 'spare': False})):
        truck = command_vehicle(**kw).renamed({'paint_dusty': 'paint'})
        shade(truck)
        truck.moved(ry(yaw), centre).into(M)
    camp = Parts()
    camp.merge(ridge_tent((-3.0, 0.0, -19.0), 10 * DEG))
    camp.merge(ridge_tent((-9.5, 0.0, 17.0), -15 * DEG, length=5.2))
    gen = K.trailer(x=15.0, z=3.5, yaw=95 * DEG).renamed({'paint_dusty': 'paint'})
    for k, (x, z) in enumerate(((17.6, 6.2), (18.3, 6.1), (17.9, 6.9), (18.6, 6.8))):
        gen.merge(K.drum((x, 0.0, z)))
    for k in range(5):
        gen.merge(K.jerrycan((16.4 + 0.2 * k, 0.0, 6.6), 0.02 * k))
    shade(camp, texel=0.04, grime=0.4)
    shade(gen, texel=0.03, grime=0.6)
    camp.merge(gen)
    camp.merge(K.ground_shadow((15.0, 0.0, 3.5), 4.4, 2.2, 95 * DEG))
    camp.merge(K.camo_net((-3.0, 0.0, -19.0), (8.5, 7.0), 3.0, yaw=10 * DEG, rng=rng))
    camp.merge(K.camo_net((-9.5, 0.0, 17.0), (9.0, 7.0), 3.0, yaw=-15 * DEG, rng=rng))
    camp.merge(K.camo_net((15.0, 0.0, 3.5), (6.5, 6.0), 2.6, yaw=5 * DEG, poles=((-0.2, 0.0), (0.25, 0.1)), rng=rng))
    camp.into(M)
    lattice_mast((-22.0, 0.0, -9.0), 24.0).into(M)
    lines = Parts()
    for a, b in (((14.0, 4.5), (8.0, -7.5)), ((14.0, 4.5), (4.0, 8.0)), ((5.0, -8.5), (-6.0, -2.0)), ((-6.0, -2.0), (-8.5, 0.0)),
                 ((-20.5, -8.5), (-9.0, -1.5))):
        mid = (0.5 * (a[0] + b[0]) + rng.uniform(-1, 1), 0.5 * (a[1] + b[1]) + rng.uniform(-1, 1))
        pts = [(a[0], 0.03, a[1]), (mid[0], 0.03, mid[1]), (b[0], 0.03, b[1])]
        lines.add('cable', K.tube(K.fillet_path(pts, 2.0, 5), 0.025, sides=5))
    for c, gap in (((23.0, -20.0), (110, 160)), ((23.0, 20.0), (200, 250)), ((-28.0, 20.0), (290, 340))):
        # a fighting position: a ring of sandbags open on the side facing the post
        arc = np.linspace(gap[1], gap[0] + 360, 24) * DEG
        ring = [(c[0] + 1.4 * math.cos(a), c[1] - 1.4 * math.sin(a)) for a in arc]
        lines.merge(K.sandbag_wall(ring, 3, rng, header=False))
    for x, z in ((26.0, -2.0), (26.0, 2.0)):
        lines.add('wood', K.cylinder((x, -0.2, z), (x, 1.1, z), 0.06, seg=8))
    lines.add('steel', K.cylinder((26.0, 1.0, -2.0), (26.0, 1.0, 2.0), 0.04, seg=8))
    shade(lines, texel=0.04, grime=0.0)
    lines.into(M)
    green = Parts()
    for x, z, s in ((20, -26, 1.8), (-25, -25, 2.2), (28, 12, 1.5), (-30, 4, 2.0), (6, 26, 1.7), (-16, -27, 1.6)):
        green.merge(bush((x, 0.0, z), s, rng))
    for x, z, h in ((-30.0, -18.0, 10.0), (-27.0, 26.0, 9.0), (24.0, 27.0, 8.5)):
        green.merge(conifer((x, 0.0, z), h, rng))
    green.into(M)
    return 'command_post_like', [M], []


# ---- jammers ---------------------------------------------------------------------------------

def jammer_vehicle(number):
    """A 6x6 truck with an equipment shelter and four lowered jacks."""
    P, info = K.truck(axles=(2.35, -1.05, -2.45), rear=-3.7, number=number, spare=True)
    x0, x1 = info['body_x0'] + 0.1, info['body_x1']
    P.merge(K.shelter(x0, x1, info['deck_y'], 3.35, 1.18, number=number))
    for x in (x0 + 0.3, 0.2):
        for s in (-1.0, 1.0):
            P.merge(jack(x, s * 1.28))
    P.merge(K.ground_shadow((-0.2, 0.0, 0.0), 7.6, 2.7))
    return P


def gnss_jammer_like():
    M = Mesh()
    P = jammer_vehicle('602')
    base = np.array([-0.6, 3.35, 0.0])
    P.add('paint', K.rbox(base + (-0.35, 0.0, -0.35), base + (0.35, 0.18, 0.35), 0.02))
    mast, top = telescopic_mast(base + (0, 0.18, 0), 8.0, r0=0.14, sections=6)
    P.merge(mast)
    hub = top + (0, 0.1, 0)
    P.add('paint', K.cylinder(hub - (0, 0.14, 0), hub - (0, 0.02, 0), 0.16, seg=16, bevel=0.01))
    P.add('paint', K.cylinder(hub - (0, 0.02, 0), hub + (0, 0.22, 0), 0.42, seg=24, bevel=0.02))
    for k in range(8):
        a = k * TAU / 8
        p = hub + np.array([0.55 * math.cos(a), 0.0, 0.55 * math.sin(a)])
        P.add('steel', K.cylinder(hub + (0, 0.1, 0), p + (0, 0.1, 0), 0.02, seg=6))
        P.add('radome', K.cylinder(p - (0, 0.05, 0), p + (0, 0.6, 0), 0.07, seg=14, bevel=0.035))
        P.add('paint', K.cylinder(p - (0, 0.08, 0), p + (0, 0.02, 0), 0.085, seg=14, bevel=0.01))
    for k in range(4):
        a = (k + 0.5) * TAU / 4
        d = np.array([math.cos(a), 0.0, math.sin(a)])
        c = hub + (0, 0.62, 0) + d * 0.26
        P.add('radome', K.block(c, (0.04, 0.36, 0.36), 0.012, R=ry(-a) @ rz(30 * DEG)))
    P.add('radome', K.cylinder(hub + (0, 0.22, 0), hub + (0, 0.95, 0), 0.06, seg=12, bevel=0.03))
    P.add('lamp_red', K.revolve([(0.0, 0.0), (0.0, 0.04), (0.05, 0.03), (0.07, 0.0)], origin=hub + (0, 0.95, 0),
                                axis=(0, 1, 0), seg=10, hard=[1]))
    for a in (0.5, 0.5 + TAU / 3, 0.5 + 2 * TAU / 3):
        P.merge(guy(base + (0, 5.0, 0), (base[0] + 7.0 * math.cos(a), 0.0, 7.0 * math.sin(a))))
    P.add('cable', K.tube([base + (0.17, 0.2, 0.0), base + (0.17, 8.12, 0.0)], 0.018, sides=5))
    gen = K.trailer(x=-7.2, z=0.3, yaw=0.0)
    gen.merge(K.ground_shadow((-7.0, 0.0, 0.3), 4.4, 2.2))
    gen.add('cable', K.tube(K.fillet_path([(-3.6, 0.6, 0.6), (-4.2, 0.2, 0.6), (-5.0, 0.03, 0.6), (-5.9, 0.03, 0.55),
                                           (-6.3, 0.5, 0.5)], 0.3, 3), 0.025, sides=5))
    shade(P)
    shade(gen)
    P.into(M)
    gen.into(M)
    return 'gnss_jammer_like', [M], []


def datalink_jammer_like():
    M = Mesh()
    P = jammer_vehicle('615')
    base = np.array([-2.9, 3.35, 0.0])
    P.add('paint', K.rbox(base + (-0.3, 0.0, -0.3), base + (0.3, 0.16, 0.3), 0.02))
    mast, top = telescopic_mast(base + (0, 0.16, 0), 6.2, r0=0.13, sections=5)
    P.merge(mast)
    for a in (0.9, 0.9 + TAU / 3, 0.9 + 2 * TAU / 3):
        P.merge(guy(base + (0, 4.0, 0), (base[0] + 6.0 * math.cos(a), 0.0, 6.0 * math.sin(a))))
    P.add('cable', K.tube([base + (0.16, 0.2, 0.0), base + (0.16, 6.0, 0.0)], 0.018, sides=5))
    pivot = top + (0, 0.05, 0)
    array = Part('array', 'scan', pivot, group='array', axis=[0.0, 1.0, 0.0], sweep_deg=140.0, period_s=7.0, when='radar')
    A = Parts()
    A.add('paint', K.cylinder(pivot - (0, 0.08, 0), pivot + (0, 0.3, 0), 0.18, seg=18, bevel=0.02))
    A.add('paint', K.rbox(pivot + (-0.3, 0.3, -0.25), pivot + (0.3, 0.6, 0.25), 0.03, seg=2))
    A.add('steel', K.cylinder(pivot + (-1.1, 0.75, 0), pivot + (1.0, 0.75, 0), 0.05, seg=10))
    for side in (-0.12, 0.12):
        A.add('steel', K.cylinder(pivot + (0, 0.6, side), pivot + (0, 0.75, side), 0.03, seg=8))
    A.merge(lpda(pivot + (1.15, 1.25, 0.0), 2.6, 3.0, elements=13))
    A.merge(lpda(pivot + (1.0, 0.4, 0.0), 2.0, 1.6, elements=9, vertical=True))
    A.add('steel', K.cylinder(pivot + (0.0, 0.75, 0), pivot + (0.0, 1.25, 0), 0.04, seg=8))
    A.add('paint', K.rbox(pivot + (-1.45, 0.6, -0.22), pivot + (-1.05, 0.9, 0.22), 0.03, seg=2))
    A.add('radome', K.rbox(pivot + (0.3, 0.62, -0.24), pivot + (0.36, 0.95, 0.24), 0.015))
    A.into(array.mesh)
    shade(P, array)
    P.into(M)
    return 'datalink_jammer_like', [M], [array]


# ---- writing -----------------------------------------------------------------------------------

def _points(meshes):
    """Every vertex but the soft ground patches (they reach past what stands there)."""
    return np.concatenate([s.P for m in meshes for name, parts in m.by_material.items() if name != 'shadow'
                           for s in parts])


def recentre_xz(meshes, parts):
    """Put the footprint (what stands above the ground) centred on the origin in x and z."""
    P = _points(meshes + [p.mesh for p in parts])
    above = P[P[:, 1] > 0.05]
    c = (above.min(axis=0) + above.max(axis=0)) / 2
    shift = np.array([c[0], 0.0, c[2]])
    for m in meshes + [p.mesh for p in parts]:
        for surfaces in m.by_material.values():
            for s in surfaces:
                s.P = s.P - shift
    for p in parts:
        p.pivot = p.pivot - shift
        for key in ('tip',):
            if key in p.fields and p.fields[key] is not None:
                p.fields[key] = list(np.asarray(p.fields[key], float) - shift)


def build_glb(build, centre=True):
    name, meshes, parts = build()
    if centre:
        recentre_xz(meshes, parts)
    P = _points(meshes + [p.mesh for p in parts])
    size = P.max(axis=0) - P.min(axis=0)
    above = P[P[:, 1] > 0.0]
    mats = materials()
    g = Glb(f'AeroDT {Path(TOOL).name}')
    root = g.root(name)
    for k, m in enumerate(meshes):
        g.mesh(name if k == 0 else f'{name}_{k}', m, mats, parent=root)
    index = {}
    for part in parts:
        parent = index[part.parent] if part.parent else root
        base = next(p for p in parts if p.node == part.parent).pivot if part.parent else np.zeros(3)
        for surfaces in part.mesh.by_material.values():
            for s in surfaces:
                s.P = s.P - part.pivot
        index[part.node] = g.mesh(part.node, part.mesh, mats, translation=part.pivot - base, parent=parent,
                                  extras={'aerodt_ground_part': part.record()})
    K.finish(g, mats)
    raw = g.bytes()
    triangles = sum(len(I) for m in meshes + [p.mesh for p in parts] for *_, I in m.primitives())
    return raw, {'triangles': int(triangles),
                 'extent': {'x': round(float(size[0]), 3), 'y': round(float(size[1]), 3), 'z': round(float(size[2]), 3)},
                 'above_ground': {'min': [round(float(v), 3) for v in above.min(axis=0)],
                                  'max': [round(float(v), 3) for v in above.max(axis=0)]},
                 'materials': len(g.doc['materials']), 'images': len(g.doc.get('images', [])),
                 'parts': [p.record() for p in parts]}


BUILDS = {'tel_ballistic_like': (tel_ballistic_like, True), 'lra_gun_like': (lra_gun_like, False),
          'lra_mrl_like': (lra_mrl_like, False), 'command_post_like': (command_post_like, True),
          'gnss_jammer_like': (gnss_jammer_like, True), 'datalink_jammer_like': (datalink_jammer_like, True)}
ORDER = tuple(BUILDS)

SPECS = {
    'tel_ballistic_like': dict(
        title='이동식 탄도미사일 발사대 (8x8 TEL)', origin='ground centre',
        dims={'length_m': 12.9, 'width_m': 3.0, 'height_m': 3.1},
        note=('A generic 8x8 heavy launcher truck with split cabs: two small cabs either side of the nose with an '
              'engine bay and grille between them, eight large lugged off-road tyres under arched mudguards, a flat '
              'deck with lockers, fuel tanks under it and exhaust stacks behind the cabs, a folded launch table, '
              'jacks and lamps at the rear. A finned missile lies nose-forward between the cabs on a beam erector '
              'with three cradles and straps. The erector node turns about its rear axle (rest 0, raised 88 '
              'degrees) and carries the missile node. Display proportions only.')),
    'lra_gun_like': dict(
        title='산악 포대 기지 (자주포)', origin='ground, at the middle of the portal mouth',
        dims={'length_m': 15.6, 'width_m': 3.4, 'height_m': 3.0, 'site_m': 76.0},
        note=('A hardened tunnel position: a concrete portal face with an arched 5.6 m opening, an arch ring and '
              'coping, cut into an earth and rock hill (a height field that rises 16 m behind the face and runs out '
              'below the ground) with rocks broken out round the face, vents, scrub and pines; a lining that '
              'darkens as it runs 24 m in, with steel ribs, a cable tray and lamps; steel blast doors folded back; '
              'a concrete apron with joints, a drain and flared blast walls banked with earth; crates, drums and a '
              'cable. A tracked self-propelled gun stands half out of the mouth: six road wheels a side, sprocket, '
              'idler and a track of separate links, sponsons with stowage, an open mount on the rear deck and a '
              'long barrel with a fume extractor and muzzle brake. gun_turret trains, barrel elevates (rest 5, max '
              '40 degrees). Display proportions only.')),
    'lra_mrl_like': dict(
        title='산악 포대 기지 (로켓 발사대)', origin='ground, at the middle of the portal mouth',
        dims={'length_m': 8.0, 'width_m': 2.5, 'height_m': 4.1, 'site_m': 76.0},
        note=('The same hardened tunnel position as lra_gun_like with a rocket-launcher truck at the mouth, its rear '
              'inside: a 6x6 bonneted army truck with a pack of 12 framed tubes (4 x 3, 5.2 m) on A-frame supports '
              'and rams over a turntable, pointing forward over the cab, rocket noses in the muzzles, rear jacks '
              'down. launcher_pack trains, launcher_tubes elevates (rest 5, max 45 degrees). Display proportions '
              'only.')),
    'command_post_like': dict(
        title='전방 지휘소', origin='ground centre',
        dims={'site_m': 58.0},
        note=('A forward command post about 58 m across: a semi-buried bunker (earth mound, a concrete entrance '
              'with a steel door down steps between sandbagged retaining walls, vents and a periscope), two 6x6 '
              'command trucks with panelled shelters, ladders, air conditioners, lowered jacks and telescopic masts '
              'with a log-periodic array and a small dish, whips, two canvas ridge tents with guy lines and a towed '
              'generator with fuel drums and cans under camouflage nets, a guyed 24 m triangular lattice mast, '
              'ground cables, sandbagged positions, a barrier pole, scrub and pines. No moving parts.')),
    'gnss_jammer_like': dict(
        title='GNSS 재밍 차량', origin='ground centre',
        dims={'length_m': 7.2, 'width_m': 2.5, 'height_m': 12.6},
        note=('A 6x6 bonneted army truck with an equipment shelter, a spare wheel and four lowered jacks; a '
              'six-section telescopic mast raised about 8 m over the shelter and guyed to three stakes, topped by a '
              'ring of eight antennas in radomes and four up-tilted panels; a cable down the mast to a towed '
              'generator behind. No moving parts.')),
    'datalink_jammer_like': dict(
        title='데이터링크 재밍 차량', origin='ground centre',
        dims={'length_m': 7.2, 'width_m': 2.5, 'height_m': 11.2},
        note=('A 6x6 bonneted army truck with an equipment shelter, a spare wheel and four lowered jacks, a guyed '
              'five-section mast at the rear and on it a rotator carrying a horizontal 13-element log-periodic '
              'array, a smaller vertical one and a counterweight. The array node sweeps about the mast (140 '
              'degrees, 7 s) while the jammer is on. Display proportions only.')),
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


PARTS_NOTE = ('Nodes the map moves (the MUM-T ground-part contract). Each is a glTF node whose origin is the pivot, '
              'authored at its rest pose; the map turns it by (angle - rest_deg) about `axis` on top of the authored '
              'matrix. `at` is the pivot in model space (glTF axes), `parent` the part it rides on. spin: turns while '
              'the radar emits; scan: sweeps `sweep_deg` back and forth in `period_s`; train: yaw toward the engaged '
              'target (0 = +X); elevate / erect: about +Z, positive raises the +X end, `max_deg` is the engage / '
              'raised pose; round: shown while loaded (order < remaining), `tip` is its nose.')


def metadata(asset_id, spec, figures):
    ext = figures['extent']
    return {
        'title': spec['title'],
        'source': {'provider': 'aerodt', 'url': '', 'original_file': None,
                   'note': f'Procedural model generated by {TOOL}'},
        'rights': {'label': 'AeroDT own work', 'credit': 'AeroDT procedural model', 'url': '',
                   'public_export': True,
                   'note': 'Generated in this repository; no third-party geometry or texture. A generic display '
                           'model of a widely photographed equipment type, not a survey of a real vehicle or site.'},
        'representation': 'mission_visualization',
        'aliases': [],
        'display': {'reference_extent_m': round(max(ext['x'], ext['z']), 2), 'forward_axis': '+X', 'up_axis': '+Y',
                    'right_axis': '+Z (starboard)', 'origin': spec['origin'],
                    'origin_detail': 'y = 0 is the ground surface; foundations, berms and hill edges run on below it',
                    'scale_basis': 'metres, plausible overall dimensions for the type (generic display model)',
                    'overall_dimensions': spec['dims'],
                    'extent': {'length_x': ext['x'], 'height_y': ext['y'], 'span_z': ext['z']},
                    'above_ground': figures['above_ground'],
                    'note': spec['note']},
        'ground_parts': {'note': PARTS_NOTE, 'parts': figures['parts']},
        'conversion': {'operation': 'procedural_build', 'tool': TOOL,
                       'note': 'Written by the tool from its constants with the shared kit ground_kit.py; running '
                               'it again writes the same bytes. PBR metallic-roughness materials with seamless base '
                               'colour, normal and occlusion-roughness-metallic images drawn by the kit and the tool, '
                               'ambient occlusion baked into vertex colours.'},
    }


def register(asset_id, raw, figures):
    from asset_library import LIBRARY, add_asset, write_json
    digest = hashlib.sha256(raw).hexdigest()
    found = evidence(asset_id, digest)
    folder = LIBRARY / CATEGORY / asset_id
    model = folder / 'model.glb'
    if model.is_file() and model.read_bytes() != raw:
        model.unlink()           # this tool owns the asset: a new build replaces the old bytes
    add_asset(LIBRARY, asset_id, CATEGORY, raw, metadata(asset_id, SPECS[asset_id], figures), found.get('thumbnail'))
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
        build, centre = BUILDS[asset_id]
        raw, figures = build_glb(build, centre)
        built[asset_id] = (raw, figures)
        print(json.dumps({'asset_id': asset_id, 'bytes': len(raw), 'sha256': hashlib.sha256(raw).hexdigest(),
                          **{k: v for k, v in figures.items() if k != 'parts'},
                          'parts': [p['node'] for p in figures['parts']]}))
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
