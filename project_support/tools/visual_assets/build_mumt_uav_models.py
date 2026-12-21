"""Build the MUM-T unmanned display aircraft and register them in the visual-asset library.

Made here part by part from published overall figures and photographs; no third-party 3D
model, drawing or texture is copied, so AeroDT owns the result. They are display models:
the published overall size is met, the shape in between is read from photographs and is an
estimate, not a survey of any real airframe.

    lowus_like   저피탐 무인편대기 (LOWUS형)  10.4 m long, 9.4 m span: Korean Air's LOWUS as
                 published (Breaking Defense, Janes, ADEX 2025): a trapezoidal chined body,
                 a dorsal intake, high swept wings, a V-tail and an EO turret under the nose.
    ew_uav_like  전자전 무인기             the same airframe as an electronic-warfare aircraft:
                 underwing jammer pods with ram-air turbines, wingtip ESM fairings, a ventral
                 canoe and more blade antennas, in a lighter grey.
    swarm_drone  군집 소형 무인기          1.6 m long, 2.0 m span: a tube-launched loitering drone.
    rq4_global_hawk  RQ-4 글로벌호크       14.5 m long, 39.9 m span: Northrop Grumman's published
                 Block 30/40 figures, in the US Air Force's grey (the MissionSim UAV).

Axes are glTF's with the nose on +X: +Y up, +Z to the right (starboard), metres, the origin
at the centre of each model's bounding box. Painted parts carry base colour, normal and
occlusion-roughness-metallic images drawn here (aircraft_textures.py). Running the tool
again writes the same bytes, so a registered model is kept as it is.

Validation is read, never invented: a Khronos validator report in
data/workspace/visual_assets/gltf/<id>.json and a browser receipt with the thumbnail it
rendered in data/workspace/visual_assets/browser/<id>.json|.jpg (check_mumt_uav_models.cjs
writes both) count only when their sha256 is that of the model built.

    python project_support/tools/visual_assets/build_mumt_uav_models.py --out DIR  # only write GLBs
    node   project_support/tools/visual_assets/check_mumt_uav_models.cjs DIR       # validate, render
    python project_support/tools/visual_assets/build_mumt_uav_models.py            # build and register

The KF-21 is built by build_mumt_air_models.py; this tool owns the other models.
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
from aircraft_surfaces import (Gltf, Mesh, Surface, box, cosine_spacing, fan, grid, hinge_line, lathe,  # noqa: E402
                               lifting_surface, loft, section_at, span_cut, table, unit)
from aircraft_textures import Paint  # noqa: E402

TOOL = 'project_support/tools/visual_assets/build_mumt_uav_models.py'
CATEGORY = 'aircraft/military'
DEG = math.pi / 180


# ---- shared shapes ------------------------------------------------------------------------

def half_path(wt, wb, yt, yb, r, n=160):
    """The starboard half of a rounded trapezoid from the top centre (0, yt) across the top,
    round the corner (radius r) and down the side to the bottom edge (wb, yb): (z, y) points
    and their running arc length."""
    if wt <= 1e-6 and wb <= 1e-6:
        z = np.zeros(n)
        y = np.linspace(yt, yb, n)
        return np.stack([z, y], 1), np.linspace(0, 1, n)
    C = np.array([wt, yt])
    a = np.array([1.0, 0.0])
    d = np.array([wb - wt, yb - yt])
    d = d / max(np.linalg.norm(d), 1e-9)
    turn = math.acos(float(np.clip(np.dot(a, d), -1, 1)))
    r = min(r, 0.45 * wt / max(math.tan(turn / 2), 1e-6), 0.45 * abs(yt - yb))
    t = r * math.tan(turn / 2)
    S, E = C - a * t, C + d * t
    centre = S + np.array([0.0, -1.0]) * r
    a0 = math.atan2(S[1] - centre[1], S[0] - centre[0])
    a1 = math.atan2(E[1] - centre[1], E[0] - centre[0])
    arc = centre + r * np.stack([np.cos(np.linspace(a0, a1, 24)), np.sin(np.linspace(a0, a1, 24))], 1)
    pts = np.vstack([np.linspace([0, yt], S, 40), arc[1:], np.linspace(E, [wb, yb], 60)[1:]])
    seg = np.r_[0, np.cumsum(np.linalg.norm(np.diff(pts, axis=0), axis=1))]
    return pts, seg / max(seg[-1], 1e-9)


def along(pts, frac, f):
    return np.stack([np.interp(f, frac, pts[:, 0]), np.interp(f, frac, pts[:, 1])], 1)


def chined_section(spec, edge=0.3, keel=0.0):
    """A body section: a rounded trapezoid over a flat bottom with sharp chines.
    spec(x) -> (yt, yb, wt, wb, r). s in [-edge, edge] runs over the top, the rest is bottom."""
    def section(x, s):
        yt, yb, wt, wb, r = spec(x)
        s = np.asarray(s, float)
        side = np.sign(s) + (s == 0)
        a = np.abs(s)
        y = np.empty_like(a)
        z = np.empty_like(a)
        top = a <= edge
        if top.any():
            pts, frac = half_path(wt, wb, yt, yb, r)
            p = along(pts, frac, a[top] / edge)
            z[top], y[top] = p[:, 0], p[:, 1]
        bot = ~top
        if bot.any():
            g = (0.5 - a[bot]) / (0.5 - edge)
            z[bot] = wb * g
            y[bot] = yb - keel * (1 - g ** 2)
        return y, z * side
    return section


def stations(length, nose=0.6, n_nose=14, n=96):
    return np.unique(np.round(np.concatenate([nose * np.linspace(0, 1, n_nose) ** 2,
                                              np.linspace(nose, length, n)]), 6))


def blade_antenna(x, y, z, height, chord, *, down=False, lean=0.35, side=0.0):
    """A swept blade antenna standing on (x, y, z)."""
    up = np.array([0.0, -1.0 if down else 1.0, 0.0])
    up = unit(up + np.array([0, 0, side]))
    n = unit(np.cross(np.array([1.0, 0, 0]), up))
    root = np.array([x, y, z]) - up * 0.02
    tip = root + up * height + np.array([chord * lean, 0, 0])
    return lifting_surface([{'le': root, 'chord': chord, 't': 0.12, 'n': n},
                            {'le': tip, 'chord': chord * 0.45, 't': 0.12, 'n': n}],
                           chord_points=10, span_steps=2, uv=lambda P, up_: P[..., [0, 1]])


def light(centre, radius, axis=(1, 0, 0)):
    """A small lens: a squashed sphere."""
    t = np.linspace(-1, 1, 9)
    return lathe(radius * t, radius * np.sqrt(np.maximum(1 - t ** 2, 0)), origin=centre, axis=axis,
                 segments=12)


def to_library_axes(meshes):
    """Parts are built with x running aft from the nose; the library wants the nose on +X.
    Mirror x (starboard stays +Z); Surface.transformed rewinds the triangles."""
    flip = np.diag([-1.0, 1.0, 1.0])
    for m in meshes:
        for name, parts in m.by_material.items():
            m.by_material[name] = [s.transformed(flip) for s in parts]


def recentre(meshes):
    """Move every mesh so the model's bounding box is centred on the origin."""
    P = np.concatenate([s.P for m in meshes for parts in m.by_material.values() for s in parts])
    c = (P.min(axis=0) + P.max(axis=0)) / 2
    for m in meshes:
        for parts in m.by_material.values():
            for s in parts:
                s.P = s.P - c
    return c


def extent(meshes):
    P = np.concatenate([s.P for m in meshes for parts in m.by_material.values() for s in parts])
    return P.max(axis=0) - P.min(axis=0)


def ramp(rows, start, end):
    """Vertex colours fading from `start` to `end` along the rows of a grid."""
    f = np.linspace(0, 1, rows)[:, None]
    return np.asarray(start, float) * (1 - f) + np.asarray(end, float) * f


# ---- parts the map moves ------------------------------------------------------------------

# How each kind of control surface answers the three commands (roll right, nose up, nose
# right), and how far it travels. Display figures, not any airframe's control laws.
MIX = {'aileron': {'roll': 1.0}, 'flaperon': {'roll': 0.6},
       'ruddervator': {'pitch': 1.0, 'yaw': 0.8}, 'fin': {'pitch': 1.0, 'yaw': 1.0, 'roll': 0.7}}
TRAVEL_DEG = {'aileron': 18.0, 'flaperon': 12.0, 'ruddervator': 18.0, 'fin': 15.0}


class Moving:
    """A part the map turns: a control surface about its hinge, a propeller about its shaft.
    Its mesh is built where it sits on the airframe; build_glb puts it in a node of its own
    whose origin is the pivot, so turning that node about `axis` turns the part in place.
    A surface's `toward` is the side its trailing edge goes to at a positive deflection."""

    def __init__(self, name, role, pivot, axis, *, toward=None, te=None, turns_per_s=0.0, turn=1):
        self.name, self.role = name, role
        self.mesh = Mesh()
        self.pivot = np.asarray(pivot, float)
        self.axis = unit(axis)
        self.toward = None if toward is None else unit(toward)
        self.te = None if te is None else np.asarray(te, float)
        self.turns_per_s, self.turn = float(turns_per_s), int(turn)

    def mirrored(self, name, uv=None):
        """The same part on the port side (z -> -z); a propeller there turns the other way."""
        f = np.array([1.0, 1.0, -1.0])
        other = Moving(name, self.role, self.pivot * f, self.axis * f,
                       toward=None if self.toward is None else self.toward * f,
                       te=None if self.te is None else self.te * f, turns_per_s=self.turns_per_s, turn=-self.turn)
        for material, parts in self.mesh.by_material.items():
            other.mesh.add(material, [s.mirrored_z(uv) for s in parts])
        return other

    def settle(self):
        """In the library's axes: turn the hinge so a positive angle moves the trailing edge
        toward `toward`, then move the mesh into the node's own frame."""
        if self.te is not None and self.toward is not None:
            a = self.te - self.pivot
            a = a - np.dot(a, self.axis) * self.axis
            if np.dot(np.cross(self.axis, a), self.toward) < 0:
                self.axis = -self.axis
        for parts in self.mesh.by_material.values():
            for s in parts:
                s.P = s.P - self.pivot

    def record(self):
        r = lambda v: [round(float(x), 5) for x in v]
        if self.role == 'propeller':
            return {'node': self.name, 'role': 'propeller', 'axis': r(self.axis), 'turn': self.turn,
                    'turns_per_s': self.turns_per_s}
        return {'node': self.name, 'role': self.role, 'hinge': r(self.axis), 'toward': r(self.toward),
                'at': r(self.pivot), 'mix': MIX[self.role], 'max_deg': TRAVEL_DEG[self.role]}


def wing_with_surfaces(sections, cuts, paint, *, uv, le=1.0, chord_points=24, span_steps=10, gap=0.006,
                       root_cap=False):
    """A wing (or tail) through `sections` with its control surfaces cut out as parts.
    cuts: (name, role, f0, f1, hinge) — the span fractions the surface runs over and the chord
    fraction of its hinge. Returns the fixed surfaces and the Moving parts."""
    fixed, moving = [], []
    edges = sorted({0.0, 1.0} | {c[2] for c in cuts} | {c[3] for c in cuts})
    for f0, f1 in zip(edges[:-1], edges[1:]):
        secs = span_cut(sections, f0, f1)
        steps = max(2, int(round(span_steps * (f1 - f0) * 1.5)))
        caps = dict(tip_cap=True, root_cap=f0 > 0 or root_cap)
        cut = next((c for c in cuts if abs(c[2] - f0) < 1e-9), None)
        if cut is None:
            fixed += lifting_surface(secs, chord_points=chord_points, span_steps=steps, uv=uv, le=le, **caps)
            continue
        name, role, _, _, hinge = cut
        fixed += lifting_surface(secs, chord_points=chord_points, span_steps=steps, uv=uv, le=le,
                                 chord_range=(0.0, hinge - gap), **caps)
        ends = hinge_line(sections, f0, f1, hinge)
        mid = section_at(sections, (f0 + f1) / 2)
        te = np.asarray(mid['le'], float) + mid['chord'] * unit(mid['cd'])
        part = Moving(name, role, (ends[0] + ends[1]) / 2, ends[1] - ends[0], toward=-unit(mid['n']), te=te)
        part.mesh.add(paint, lifting_surface(secs, chord_points=max(8, chord_points // 3), span_steps=steps, uv=uv,
                                             le=le, chord_range=(hinge, 1.0), **caps))
        moving.append(part)
    return fixed, moving


def both_sides(fixed, moving, mesh, paint, uv=None):
    """Add a starboard wing or tail and its port twin; the parts are named _starboard and _port."""
    mesh.add(paint, fixed)
    mesh.add(paint, [s.mirrored_z(uv) for s in fixed])
    out = []
    for part in moving:
        base = part.name
        part.name = f'{base}_starboard'
        out += [part, part.mirrored(f'{base}_port', uv)]
    return out


# ---- LOWUS-type loyal wingman ------------------------------------------------------------

LOWUS_LENGTH = 10.4          # m, published
LOWUS_SPAN = 9.4             # m, published
BODY_END = 10.1              # the exhaust exit; the heat shield runs on to the full length
WING = dict(root_z=0.40, root_le=4.45, root_chord=3.45, sweep=38.0, tip_chord=1.05, y=0.34)
VTAIL = dict(root_le=8.05, root_chord=1.85, span=1.65, sweep=42.0, tip_chord=0.72, cant=45.0, z=0.30)

LOWUS_BODY = table([
    ('x', 'yt', 'yb', 'wt', 'wb', 'r'),
    (0.00, -0.220, -0.240, 0.000, 0.000, 0.00),
    (0.25, -0.050, -0.320, 0.070, 0.140, 0.03),
    (0.70, 0.120, -0.400, 0.160, 0.310, 0.06),
    (1.40, 0.290, -0.470, 0.260, 0.490, 0.10),
    (2.30, 0.410, -0.530, 0.350, 0.630, 0.12),
    (3.40, 0.480, -0.570, 0.420, 0.730, 0.14),
    (4.60, 0.520, -0.590, 0.460, 0.800, 0.15),
    (6.00, 0.510, -0.590, 0.470, 0.820, 0.15),
    (7.40, 0.450, -0.560, 0.450, 0.780, 0.14),
    (8.60, 0.350, -0.490, 0.400, 0.680, 0.12),
    (9.50, 0.250, -0.400, 0.360, 0.580, 0.10),
    (10.10, 0.170, -0.330, 0.330, 0.500, 0.08),
])
INTAKE = table([
    ('x', 'h', 'wt', 'wb', 'r'),
    (3.00, 0.360, 0.290, 0.390, 0.08),
    (4.00, 0.370, 0.300, 0.400, 0.09),
    (5.20, 0.310, 0.270, 0.380, 0.09),
    (6.30, 0.190, 0.200, 0.340, 0.08),
    (7.30, 0.070, 0.120, 0.280, 0.05),
    (7.90, 0.000, 0.060, 0.220, 0.02),
])
INTAKE_LIP_TOP, INTAKE_LIP_BASE, INTAKE_END = 3.00, 3.42, 7.90


def lowus_spec(x):
    b = LOWUS_BODY
    return float(b['yt'](x)), float(b['yb'](x)), float(b['wt'](x)), float(b['wb'](x)), float(b['r'](x))


LOWUS_SECTION = chined_section(lowus_spec, keel=0.02)


def lowus_body(m: Mesh, paint='body'):
    xs = stations(BODY_END)
    m.add(paint, loft(xs, LOWUS_SECTION, [(-0.3, 0.3, 61), (0.3, 0.7, 25)], length=LOWUS_LENGTH))
    # The exhaust: a lip round the end of the body, a duct going in, and the heat shield.
    ring_s = np.r_[np.linspace(-0.3, 0.3, 61), np.linspace(0.3, 0.7, 25)[1:-1]]
    y, z = LOWUS_SECTION(BODY_END, np.where(ring_s > 0.5, ring_s - 1, ring_s))
    yt, yb = lowus_spec(BODY_END)[:2]
    cy = 0.5 * (yt + yb) + 0.02
    outer = np.stack([np.full_like(y, BODY_END), y, z], 1)
    inner = outer.copy()
    inner[:, 1] = cy + (y - cy) * 0.80
    inner[:, 2] = z * 0.88
    lip = grid(np.stack([outer, inner]), np.zeros((2, len(y) + 1, 2)), wrap=True, outward=(1, 0, 0))
    m.add('nozzle_lip', lip)
    depth = np.linspace(0, 0.75, 8)
    duct = np.stack([inner + np.array([-d, 0, 0]) * 1 for d in depth])
    duct[:, :, 1] = cy + (duct[:, :, 1] - cy) * np.linspace(1, 0.7, 8)[:, None]
    duct[:, :, 2] *= np.linspace(1, 0.75, 8)[:, None]
    C = ramp(8, (0.24, 0.21, 0.19), (0.02, 0.02, 0.02))[:, None, :].repeat(len(y), 1)
    m.add('nozzle', grid(duct, np.zeros((8, len(y) + 1, 2)), wrap=True,
                          outward=lambda P: -(P - np.array([P[..., 0].mean(), cy, 0.0])), C=C))
    back = duct[-1]
    cap = fan(back, (1, 0, 0), np.zeros((len(back), 2)))
    cap.C = np.full((len(cap.P), 3), 0.02)
    m.add('nozzle', cap)
    # Heat shield: a flat deck under the exhaust, running past it to the full length.
    shield_y = yb + 0.035
    outline = [(BODY_END - 0.45, 0.50), (LOWUS_LENGTH - 0.05, 0.40), (LOWUS_LENGTH, 0.34)]
    m.add('shield', _plate(outline, shield_y - 0.015, shield_y + 0.025))


def _plate(outline, y0, y1):
    """A flat plate from a symmetric outline [(x, half width), ...] between heights y0 and y1."""
    ring = [(x, -h) for x, h in outline] + [(x, h) for x, h in reversed(outline)]
    ring = np.array(ring)
    top = np.stack([ring[:, 0], np.full(len(ring), y1), ring[:, 1]], 1)
    bottom = np.stack([ring[:, 0], np.full(len(ring), y0), ring[:, 1]], 1)
    parts = [fan(top, (0, 1, 0), top[:, [0, 2]]), fan(bottom, (0, -1, 0), bottom[:, [0, 2]])]
    for a, b in zip(range(len(ring)), np.roll(np.arange(len(ring)), -1)):
        quad = np.array([bottom[a], bottom[b], top[b], top[a]])
        n = unit(np.cross(quad[1] - quad[0], np.array([0, 1.0, 0])))
        mid = quad.mean(axis=0)
        if np.dot(n, mid - np.array([ring[:, 0].mean(), mid[1], 0])) < 0:
            n = -n
        parts.append(Surface(quad, np.broadcast_to(n, (4, 3)), quad[:, [0, 2]], [[0, 1, 2], [0, 2, 3]]))
    return parts


def intake_lip_x(s):
    """The raked mouth: the top lip leads, the sides sweep back to the body."""
    return INTAKE_LIP_TOP + (INTAKE_LIP_BASE - INTAKE_LIP_TOP) * (np.abs(s) / 0.5) ** 1.4


def intake_section(x, s, shrink=0.0):
    yt_body = float(LOWUS_BODY['yt'](x))
    h, wt, wb, r = (float(INTAKE[k](x)) for k in ('h', 'wt', 'wb', 'r'))
    base = yt_body - 0.025
    pts, frac = half_path(max(wt - shrink, 0.01), max(wb - shrink, 0.02), base + max(h - shrink, 0.005), base, r)
    p = along(pts, frac, np.abs(s) / 0.5)
    return p[:, 1], p[:, 0] * (np.sign(s) + (s == 0))


def lowus_intake(m: Mesh, paint='body'):
    s = np.linspace(-0.5, 0.5, 41)
    rows = cosine_spacing(30)
    P = np.empty((len(rows), len(s), 3))
    for j, sj in enumerate(s):
        x0 = float(intake_lip_x(sj))
        for i, f in enumerate(rows):
            x = x0 + f * (INTAKE_END - x0)
            y, z = intake_section(x, np.array([sj]))
            P[i, j] = (x, y[0], z[0])
    UV = np.stack([P[..., 0] / LOWUS_LENGTH, 0.5 + np.broadcast_to(s, P.shape[:2]) * 0.16], -1)
    m.add(paint, grid(P, UV, outward=lambda P: P - np.array([0, float(LOWUS_BODY['yt'](5.0)), 0])))
    # The duct: a closed rounded tube behind the mouth, falling into the body and darkening.
    ts = np.linspace(-0.5, 0.5, 41)
    depth = np.linspace(0.0, 1.6, 10)
    lip_x = intake_lip_x(ts) + 0.004
    yt0 = float(LOWUS_BODY['yt'](INTAKE_LIP_TOP))
    D = np.empty((len(depth), len(ts) + 22, 3))
    for i, dd in enumerate(depth):
        drop = 0.28 * (dd / depth[-1]) ** 1.5
        scale = 1 - 0.25 * dd / depth[-1]
        for j, sj in enumerate(ts):
            y, z = intake_section(lip_x[j] + dd, np.array([sj]), shrink=0.028)
            D[i, j] = (lip_x[j] + dd, y[0] - drop, z[0] * scale)
        floor_y = yt0 - 0.005 - drop
        fl = np.linspace(D[i, len(ts) - 1, 2], D[i, 0, 2], 24)[1:-1]
        D[i, len(ts):, 0] = INTAKE_LIP_BASE + dd
        D[i, len(ts):, 1] = floor_y
        D[i, len(ts):, 2] = fl
    C = ramp(len(depth), (0.36, 0.37, 0.39), (0.02, 0.02, 0.02))[:, None, :].repeat(D.shape[1], 1)
    centre = lambda P: -(P - np.stack([P[..., 0], P[..., 1].mean(axis=1, keepdims=True).repeat(P.shape[1], 1), np.zeros(P.shape[:2])], -1))
    m.add('duct', grid(D, np.zeros((len(depth), D.shape[1] + 1, 2)), wrap=True, outward=centre, C=C))
    m.add('duct', Surface(*_cap(D[-1], (0.02, 0.02, 0.02))))
    # The lip between the outer skin and the duct.
    outer = P[0]
    inner = D[0, :len(ts)]
    lip = grid(np.stack([outer, inner]), np.stack([np.stack([outer[:, 0] / LOWUS_LENGTH, 0.5 + s * 0.16], 1)] * 2),
               outward=(1, 0, 0))
    m.add(paint, lip)


def _cap(loop, colour):
    c = loop.mean(axis=0)
    P = np.vstack([c, loop])
    n = len(loop)
    I = [[0, 1 + k, 1 + (k + 1) % n] for k in range(n)]
    N = np.broadcast_to(np.array([-1.0, 0, 0]), P.shape)
    return P, N, np.zeros((len(P), 2)), I, np.broadcast_to(colour, P.shape)


WING_TEX = dict(z0=-4.8, z1=4.8, x0=4.3, x1=10.5)


def wing_uv(P, upper):
    t = WING_TEX
    u = (P[..., 2] - t['z0']) / (t['z1'] - t['z0']) * 0.5 + np.where(upper, 0.0, 0.5)
    v = (P[..., 0] - t['x0']) / (t['x1'] - t['x0'])
    return np.stack([u, v], -1)


def lowus_wings(m: Mesh, paint='wing'):
    w = WING
    semispan = LOWUS_SPAN / 2
    tip_le = w['root_le'] + (semispan - w['root_z']) * math.tan(w['sweep'] * DEG)
    sections = [{'le': (w['root_le'], w['y'], w['root_z']), 'chord': w['root_chord'], 't': 0.055},
                {'le': (w['root_le'] + 0.35 * (tip_le - w['root_le']), w['y'] + 0.005, w['root_z'] + 0.35 * (semispan - w['root_z'])),
                 'chord': w['root_chord'] + 0.35 * (w['tip_chord'] - w['root_chord']), 't': 0.05},
                {'le': (tip_le, w['y'] + 0.01, semispan), 'chord': w['tip_chord'], 't': 0.04}]
    # Flaperons inboard, ailerons outboard, hinged at 76 % chord (the paint draws the same lines).
    fixed, moving = wing_with_surfaces(sections, [('flaperon', 'flaperon', 0.17, 0.6, 0.76),
                                                  ('aileron', 'aileron', 0.6, 0.96, 0.76)],
                                       paint, uv=wing_uv, le=0.85, chord_points=30, span_steps=10)
    return sections, both_sides(fixed, moving, m, paint, lambda P, UV: wing_uv(P, UV[:, 0] < 0.5))


TAIL_TEX = dict(x0=7.95, length=2.6, span=1.9)


def lowus_vtail(m: Mesh, paint='tail'):
    t = VTAIL
    cant = t['cant'] * DEG
    d = np.array([0.0, math.cos(cant), math.sin(cant)])
    n = np.array([0.0, -math.sin(cant), math.cos(cant)])
    x_root = t['root_le']
    y_root = float(LOWUS_BODY['yt'](x_root + 0.9)) - 0.06
    root = np.array([x_root, y_root, t['z']])
    tip = root + d * t['span'] + np.array([t['span'] * math.tan(t['sweep'] * DEG), 0, 0])

    def uv(P, upper):
        span = (P - root) @ d
        return np.stack([(P[..., 0] - TAIL_TEX['x0']) / TAIL_TEX['length'], span / TAIL_TEX['span']], -1)
    fixed, moving = wing_with_surfaces([{'le': root, 'chord': t['root_chord'], 't': 0.055, 'n': n},
                                        {'le': tip, 'chord': t['tip_chord'], 't': 0.045, 'n': n}],
                                       [('ruddervator', 'ruddervator', 0.08, 0.95, 0.7)],
                                       paint, uv=uv, le=0.85, chord_points=24, span_steps=8)
    return root, tip, d, both_sides(fixed, moving, m, paint)


def eo_turret(m: Mesh, x, paint='turret'):
    yb = float(LOWUS_BODY['yb'](x))
    base = np.array([x, yb + 0.03, 0.0])
    m.add(paint, lathe([0.0, 0.06, 0.075], [0.16, 0.155, 0.12], origin=base, axis=(0, -1, 0), up=(1, 0, 0), segments=32))
    centre = base + np.array([0, -0.15, 0])
    a = np.linspace(0, math.pi, 17)
    m.add(paint, lathe(0.13 * np.cos(a), 0.13 * np.sin(a), origin=centre, axis=(0, 1, 0), up=(1, 0, 0), segments=32))
    # The window, a cap of the ball looking forward and a little down.
    look = unit(np.array([1.0, -0.35, 0.0]))
    b = np.linspace(0, 38 * DEG, 8)
    m.add('glass', lathe(0.1312 * np.cos(b), 0.1312 * np.sin(b), origin=centre, axis=look, up=(0, 1, 0), segments=28))


def lowus_airframe(m: Mesh, *, ew=False):
    lowus_body(m)
    lowus_intake(m)
    wing, moving = lowus_wings(m)
    root, tip, d, tail = lowus_vtail(m)
    moving += tail
    eo_turret(m, 1.55)
    top = lambda x: float(LOWUS_BODY['yt'](x))
    bottom = lambda x: float(LOWUS_BODY['yb'](x))
    m.add('antenna', blade_antenna(8.2, top(8.2), 0.0, 0.17, 0.2))
    m.add('antenna', blade_antenna(2.2, bottom(2.2), 0.0, 0.13, 0.17, down=True))
    m.add('antenna', blade_antenna(7.9, bottom(7.9), 0.0, 0.15, 0.19, down=True))
    semispan = LOWUS_SPAN / 2
    tip_le = wing[-1]['le']
    for side, colour in ((1, 'light_green'), (-1, 'light_red')):
        m.add(colour, light((tip_le[0] + 0.55, WING['y'] + 0.01, side * (semispan - 0.03)), 0.03, axis=(1, 0, 0)))
    m.add('light_white', light(tuple(tip + np.array([0.5, 0.0, 0.0])), 0.025))
    m.add('light_white', light(tuple((tip + np.array([0.5, 0.0, 0.0])) * np.array([1, 1, -1])), 0.025))
    if ew:
        moving += ew_kit(m, wing)
    return moving


# ---- electronic-warfare kit ---------------------------------------------------------------

def pod(m, x0, length, radius, y, z, *, paint='pod', radome='radome', rat=False):
    """A store: a round body with dielectric ends, optionally a ram-air turbine at the front."""
    t = np.linspace(0, 1, 40)
    nose, tail = 0.16, 0.12
    r = radius * np.where(t < nose, np.sqrt(np.clip(1 - ((nose - t) / nose) ** 2, 0, 1)),
                          np.where(t > 1 - tail, np.sqrt(np.clip(1 - ((t - 1 + tail) / tail) ** 2 * 0.85, 0, 1)), 1.0))
    xs = x0 + t * length
    front, mid, back = t <= nose + 0.02, (t >= nose) & (t <= 1 - tail), t >= 1 - tail - 0.02
    for mask, mat in ((front, radome), (mid, paint), (back, radome)):
        idx = np.where(mask)[0]
        m.add(mat, lathe(xs[idx] - x0, r[idx], origin=(x0, y, z), segments=28))
    if rat:
        hub = np.array([x0 - 0.02, y, z])
        turbine = Moving('ram_air_turbine', 'propeller', hub, (1, 0, 0), turns_per_s=4.0)
        turbine.mesh.add('rat', lathe([-0.09, -0.05, 0.0], [0.0, 0.045, 0.05], origin=hub, segments=16))
        for k in range(2):
            a = k * math.pi + 0.4
            blade_dir = np.array([0, math.cos(a), math.sin(a)])
            root = hub + np.array([-0.04, 0, 0]) + blade_dir * 0.04
            turbine.mesh.add('rat', lifting_surface([{'le': root, 'chord': 0.07, 't': 0.10, 'n': (1, 0, 0), 'cd': unit(np.cross(blade_dir, (1, 0, 0)))},
                                                     {'le': root + blade_dir * 0.19, 'chord': 0.045, 't': 0.08, 'n': (1, 0, 0), 'cd': unit(np.cross(blade_dir, (1, 0, 0)))}],
                                                    chord_points=8, span_steps=3, uv=lambda P, u: P[..., [1, 2]]))
        return turbine
    return None


def pylon(m, x0, chord, y_top, y_bottom, z, paint='pod'):
    return m.add(paint, lifting_surface([{'le': (x0, y_top, z), 'chord': chord, 't': 0.09, 'n': (0, 0, 1), 'cd': (1, 0, 0)},
                                         {'le': (x0 + 0.08, y_bottom, z), 'chord': chord * 0.9, 't': 0.09, 'n': (0, 0, 1)}],
                                        chord_points=12, span_steps=2, uv=lambda P, u: P[..., [0, 1]]))


def wing_lower_y(sections, z):
    """Height of the wing's lower surface near mid chord at span z (thin-wing estimate)."""
    a, b = sections[0], sections[-1]
    f = (abs(z) - a['le'][2]) / (b['le'][2] - a['le'][2])
    chord = a['chord'] + (b['chord'] - a['chord']) * f
    t = a['t'] + (b['t'] - a['t']) * f
    le_x = a['le'][0] + (b['le'][0] - a['le'][0]) * f
    return a['le'][1] - 0.5 * t * chord, le_x, chord


def ew_kit(m: Mesh, wing):
    turbines = []
    for side in (1, -1):
        z = side * 2.25
        y, le_x, chord = wing_lower_y(wing, z)
        pod_y = y - 0.42
        pylon(m, le_x + 0.25 * chord, 0.75, y + 0.02, pod_y + 0.15, z)
        turbine = pod(m, le_x - 0.55, 2.7, 0.2, pod_y, z, rat=True)
        turbine.name = f"ram_air_turbine_{'starboard' if side > 0 else 'port'}"
        turbine.turn = side
        turbines.append(turbine)
        # ESM fairing on the wingtip.
        tip = wing[-1]
        pod(m, tip['le'][0] - 0.25, tip['chord'] + 0.55, 0.075, tip['le'][1], side * (LOWUS_SPAN / 2 + 0.05),
            paint='pod', radome='radome')
    # A ventral canoe for the receivers, and more blade antennas.
    yb = lambda x: float(LOWUS_BODY['yb'](x))
    xs = np.linspace(3.5, 6.6, 24)
    t = (xs - xs[0]) / (xs[-1] - xs[0])
    r = 0.17 * np.sqrt(np.clip(np.sin(np.pi * t), 0, 1)) ** 0.8
    canoe = lathe(xs - xs[0], r, origin=(xs[0], yb(5.0) - 0.02, 0), segments=28)
    canoe.P[:, 1] = np.minimum(canoe.P[:, 1], yb(5.0) + 0.02)
    m.add('radome', canoe)
    top = lambda x: float(LOWUS_BODY['yt'](x))
    m.add('antenna', blade_antenna(1.5, top(1.5), 0.0, 0.2, 0.22))
    m.add('antenna', blade_antenna(9.0, top(9.0), 0.0, 0.16, 0.18))
    m.add('antenna', blade_antenna(7.2, yb(7.2), 0.25, 0.18, 0.2, down=True, side=0.3))
    m.add('antenna', blade_antenna(7.2, yb(7.2), -0.25, 0.18, 0.2, down=True, side=-0.3))
    return turbines


# ---- LOWUS paint ---------------------------------------------------------------------------

class BodyMap:
    """Pixels of the body texture: u = x / length across, v = 0.5 + s down (wrapping)."""

    def __init__(self, paint: Paint, length):
        self.p, self.length = paint, length

    def x(self, x):
        return x / self.length * self.p.w

    def y(self, s):
        return (0.5 + s) * self.p.h

    def panel(self, x0, s0, x1, s1, **kw):
        self.p.panel(self.x(x0), self.y(s0), self.x(x1), self.y(s1), **kw)

    def rect(self, x0, s0, x1, s1, **kw):
        self.p.rect(self.x(x0), self.y(s0), self.x(x1), self.y(s1), **kw)

    def ring(self, x, s0=-0.5, s1=0.5, **kw):
        self.p.line([(self.x(x), self.y(s0)), (self.x(x), self.y(s1))], **kw)

    def stringer(self, s, x0, x1, **kw):
        self.p.line([(self.x(x0), self.y(s)), (self.x(x1), self.y(s))], **kw)

    def door(self, x0, s0, x1, s1, teeth=3, amp=0.06, fasteners=None):
        """A gear or bay door: straight sides, saw-toothed ends."""
        P, X, Y = self.p, self.x, self.y
        P.line([(X(x0), Y(s0)), (X(x1), Y(s0))])
        P.line([(X(x0), Y(s1)), (X(x1), Y(s1))])
        P.sawtooth(X(x0), Y(s0), X(x0), Y(s1), teeth, -self.x(amp))
        P.sawtooth(X(x1), Y(s0), X(x1), Y(s1), teeth, -self.x(amp))
        if fasteners:
            P.fasteners_on_box(X(x0) + 8, Y(s0) + 4, X(x1) - 8, Y(s1) - 4, fasteners, radius=0.8, depth=0.4)


def stencil(p: Paint, x, y, rng, colour, scale=1.0):
    """A block of small placard lines, read from afar as aircraft stencilling."""
    lines = rng.integers(1, 4)
    for k in range(lines):
        w = scale * rng.uniform(14, 34)
        p.rect(x, y + k * 4.2 * scale, x + w, y + k * 4.2 * scale + 2.0 * scale, feather=0.8, alpha=0.55, color=colour)


def paint_lowus_body(base, seed, *, ew=False, size=(2048, 1024)):
    p = Paint(*size, base, roughness=0.62, seed=seed, wrap_y=True)
    B = BodyMap(p, LOWUS_LENGTH)
    rng = np.random.default_rng(seed + 1)
    dark = tuple(np.asarray(base) * 0.78)
    # Dielectric nose cap and RAM edges.
    B.rect(0, -0.5, 0.86, 1.0, feather=2, color=tuple(np.asarray(base) * 1.04), rough=0.7)
    for s in (0.3, -0.3, 0.7):
        B.rect(0.3, s - 0.012, BODY_END, s + 0.012, feather=3, color=dark, rough=0.72)
    B.rect(INTAKE_LIP_TOP - 0.02, -0.08, INTAKE_LIP_TOP + 0.14, 0.08, feather=2, color=dark, rough=0.7)
    # Structural joints.
    for x in (0.86, 2.62, 8.32):
        B.ring(x, width=1.3, depth=1.1)
    for x in (1.7, 3.6, 5.0, 6.4, 7.5, 9.2):
        B.ring(x, -0.3, 0.3, width=0.9, depth=0.45)
        B.ring(x, 0.33, 0.67, width=0.9, depth=0.45)
    for s in (0.1, -0.1, 0.22, -0.22):
        B.stringer(s, 0.86, BODY_END, width=0.8, depth=0.35)
    # Access panels on the top and sides.
    for side in (1, -1):
        for x0, x1, s0, s1 in ((1.0, 2.45, 0.03, 0.12), (1.0, 2.45, 0.13, 0.26), (2.8, 3.45, 0.12, 0.26),
                               (3.7, 4.9, 0.13, 0.27), (5.15, 6.25, 0.13, 0.27), (6.6, 7.35, 0.14, 0.27),
                               (4.1, 7.4, 0.085, 0.12), (8.45, 9.95, 0.05, 0.27)):
            a, b = sorted((side * s0, side * s1))
            B.panel(x0 + 0.04, a + 0.006, x1 - 0.04, b - 0.006, radius=4, fasteners=11,
                    tint=float(rng.uniform(-0.035, 0.03)))
    # Doors underneath: nose gear, weapons bay, main gear; panels aft.
    B.door(1.3, 0.46, 2.3, 0.54, teeth=2)
    B.ring(1.8, 0.46, 0.54, width=0.8, depth=0.6)
    B.door(3.6, 0.39, 5.7, 0.5, teeth=3, fasteners=14)
    B.door(3.6, 0.5, 5.7, 0.61, teeth=3, fasteners=14)
    B.door(6.0, 0.33, 7.3, 0.42, teeth=2)
    B.door(6.0, 0.58, 7.3, 0.67, teeth=2)
    for x0, x1 in ((7.6, 8.25), (8.45, 9.6)):
        B.panel(x0, 0.43, x1, 0.57, radius=4, fasteners=10, tint=float(rng.uniform(-0.03, 0.02)))
    # Intake fairing: its own joints, read through the body's top (v 0.42..0.58).
    for x in (4.0, 5.3, 6.6):
        B.ring(x, -0.08, 0.08, width=0.9, depth=0.6)
    # Low-visibility national insignia and stencils.
    for side in (1, -1):
        p.roundel(B.x(6.9), B.y(side * 0.2), 30, ry=27, low_vis=(tuple(np.asarray(base) * 0.72), tuple(np.asarray(base) * 1.14)))
        for x, s in ((1.2, 0.2), (3.0, 0.17), (8.6, 0.12), (5.3, 0.22)):
            stencil(p, B.x(x), B.y(side * s), rng, (0.12, 0.12, 0.13) if not ew else (0.18, 0.2, 0.22))
    # Weathering: grime carried aft, soot round the exhaust, a lighter top bleached by sun.
    p.mottle(0.035, 120, 4, rough=0.05)
    p.streaks(0.03, length=170, width=12)
    X = np.arange(p.w)[None, :] / p.w * LOWUS_LENGTH
    soot = np.clip((X - 9.1) / 1.0, 0, 1) ** 1.5 * np.ones((p.h, 1))
    p.color *= (1 - 0.45 * soot)[..., None]
    p.rough += 0.1 * soot
    return p


def paint_lowus_wing(base, seed, wing, size=(2048, 1024)):
    p = Paint(*size, base, roughness=0.6, seed=seed)
    t = WING_TEX
    X = lambda z, upper: ((z - t['z0']) / (t['z1'] - t['z0']) * 0.5 + (0 if upper else 0.5)) * p.w
    Y = lambda x: (x - t['x0']) / (t['x1'] - t['x0']) * p.h
    rng = np.random.default_rng(seed + 2)
    dark = tuple(np.asarray(base) * 0.76)
    root, tip = wing[0], wing[-1]

    def at(f_span, f_chord):
        le = np.asarray(root['le']) + f_span * (np.asarray(tip['le']) - root['le'])
        chord = root['chord'] + f_span * (tip['chord'] - root['chord'])
        return le[0] + f_chord * chord, le[2]
    for upper in (True, False):
        for side in (1, -1):
            def pt(fs, fc):
                x, z = at(fs, fc)
                return X(side * z, upper), Y(x)
            spans = np.linspace(0, 1, 20)
            le = [pt(f, 0) for f in spans]
            band = [pt(f, 0.045) for f in spans]
            p.polygon(le + band[::-1], feather=2, color=dark, rough=0.72)
            te = [pt(f, 1.0) for f in spans]
            p.polygon([pt(f, 0.975) for f in spans] + te[::-1], feather=2, color=dark, rough=0.72)
            p.polygon([pt(0.985, 0), pt(0.985, 1), pt(1.0, 1), pt(1.0, 0)], feather=2, color=dark)
            # Control surfaces: hinge line and streamwise cuts.
            f0, f1, f2 = 0.17, 0.6, 0.96
            p.line([pt(f, 0.76) for f in np.linspace(f0, f2, 12)], width=1.3, depth=1.2)
            for f in (f0, f1, f2):
                p.line([pt(f, 0.76), pt(f, 1.0)], width=1.2, depth=1.2)
            # Spars and ribs.
            for fc in (0.16, 0.62):
                p.rivets([pt(f, fc) for f in np.linspace(0.08, 0.97, 10)], spacing=9, radius=0.7, depth=0.3)
                p.line([pt(f, fc) for f in np.linspace(0.08, 0.97, 10)], width=0.7, depth=0.25)
            for f in np.linspace(0.12, 0.92, 9):
                p.rivets([pt(f, 0.06), pt(f, 0.74)], spacing=10, radius=0.6, depth=0.22)
            # Root fairing joint and access panels.
            p.line([pt(0.04, 0), pt(0.04, 1)], width=1.1, depth=1.0)
            panels = ((0.25, 0.3, 0.42, 0.52), (0.48, 0.25, 0.6, 0.45)) if upper else \
                ((0.2, 0.22, 0.34, 0.45), (0.42, 0.3, 0.55, 0.55), (0.66, 0.2, 0.76, 0.42))
            for fs0, fc0, fs1, fc1 in panels:
                (ax, ay), (bx, by) = pt(fs0, fc0), pt(fs1, fc1)
                p.panel(min(ax, bx), min(ay, by), max(ax, bx), max(ay, by), radius=3, fasteners=9,
                        tint=float(rng.uniform(-0.03, 0.03)))
    p.mottle(0.03, 110, 4)
    p.streaks(0.025, length=120, width=12)
    return p


def paint_lowus_tail(base, seed, size=(512, 512)):
    p = Paint(*size, base, roughness=0.6, seed=seed)
    t = VTAIL
    X = lambda x: (x - TAIL_TEX['x0']) / TAIL_TEX['length'] * p.w
    Y = lambda span: span / TAIL_TEX['span'] * p.h
    dark = tuple(np.asarray(base) * 0.76)
    sw = math.tan(t['sweep'] * DEG)

    def pt(f_span, f_chord):
        span = f_span * t['span']
        chord = t['root_chord'] + f_span * (t['tip_chord'] - t['root_chord'])
        return X(t['root_le'] + span * sw + f_chord * chord), Y(span)
    f = np.linspace(0, 1, 12)
    p.polygon([pt(a, 0) for a in f] + [pt(a, 0.06) for a in f[::-1]], feather=1.5, color=dark, rough=0.72)
    p.polygon([pt(0.96, 0), pt(0.96, 1), pt(1.0, 1), pt(1.0, 0)], feather=1.5, color=dark)
    p.line([pt(a, 0.7) for a in np.linspace(0.08, 0.95, 6)], width=1.1, depth=1.2)
    for a in (0.08, 0.95):
        p.line([pt(a, 0.7), pt(a, 1.0)], width=1.0, depth=1.2)
    p.rivets([pt(a, 0.25) for a in np.linspace(0.05, 0.95, 6)], spacing=7, radius=0.7, depth=0.3)
    p.mottle(0.03, 60, 3)
    p.streaks(0.03, length=50, width=4)
    return p


def paint_materials(paint: Paint, normal_strength=1.4):
    base, normal, orm = paint.images(normal_strength)
    return {'color': (1, 1, 1), 'metallic': 1.0, 'roughness': 1.0,
            'textures': {'base': base, 'normal': normal, 'orm': orm}}


def lowus_materials(base, seed, *, ew=False):
    wing_sections = _wing_sections()
    mats = {
        'body': paint_materials(paint_lowus_body(base, seed, ew=ew)),
        'wing': paint_materials(paint_lowus_wing(base, seed + 10, wing_sections)),
        'tail': paint_materials(paint_lowus_tail(base, seed + 20)),
        'turret': {'color': tuple(np.asarray(base) * 0.95), 'roughness': 0.55},
        'glass': {'color': (0.05, 0.07, 0.09), 'roughness': 0.06, 'metallic': 0.0},
        'duct': {'color': (1, 1, 1), 'roughness': 0.85},
        'nozzle': {'color': (1, 1, 1), 'roughness': 0.6, 'metallic': 0.3},
        'nozzle_lip': {'color': (0.17, 0.16, 0.16), 'roughness': 0.55, 'metallic': 0.4},
        'shield': {'color': (0.2, 0.19, 0.19), 'roughness': 0.7, 'metallic': 0.25},
        'antenna': {'color': (0.16, 0.17, 0.18), 'roughness': 0.6},
        'light_red': {'color': (0.9, 0.12, 0.1), 'emissive': (0.6, 0.05, 0.03), 'roughness': 0.2},
        'light_green': {'color': (0.15, 0.85, 0.35), 'emissive': (0.05, 0.5, 0.15), 'roughness': 0.2},
        'light_white': {'color': (0.95, 0.95, 0.95), 'emissive': (0.45, 0.45, 0.45), 'roughness': 0.2},
    }
    if ew:
        mats.update({
            'pod': {'color': tuple(np.asarray(base) * 0.92), 'roughness': 0.55},
            'radome': {'color': (0.72, 0.7, 0.62), 'roughness': 0.65},
            'rat': {'color': (0.2, 0.2, 0.21), 'roughness': 0.45, 'metallic': 0.5},
        })
    return mats


def _wing_sections():
    m = Mesh()
    return lowus_wings(m)[0]


def lowus_like():
    m = Mesh()
    moving = lowus_airframe(m)
    return 'lowus_like', [m], lowus_materials((0.40, 0.43, 0.46), 41), moving


def ew_uav_like():
    m = Mesh()
    moving = lowus_airframe(m, ew=True)
    return 'ew_uav_like', [m], lowus_materials((0.53, 0.57, 0.61), 43, ew=True), moving


# ---- swarm drone ---------------------------------------------------------------------------

DRONE_LENGTH = 1.6           # m, the FighterSim figure
DRONE_SPAN = 2.0
DRONE_R = 0.088              # body radius
DRONE_TEX_X = 1.6
DRONE_AILERON = (0.3, 0.95, 0.72)    # span fractions of each half wing, hinge at 72 % chord


def drone_profile():
    xs = np.r_[np.linspace(0.0, 0.07, 9), np.linspace(0.08, 1.30, 40), np.linspace(1.33, 1.49, 10)]
    r = np.where(xs <= 0.075, DRONE_R * np.sqrt(np.clip(1 - ((0.075 - xs) / 0.075) ** 2, 0, 1)) * 0.94 + 0.004,
                 np.where(xs <= 1.30, DRONE_R, DRONE_R - (DRONE_R - 0.052) * (np.clip(xs - 1.30, 0, None) / 0.19) ** 1.4))
    r[0] = 0.0
    return xs, r


def annulus(centre, r0, r1, segments=48):
    """A flat ring facing both ways along x."""
    th = np.linspace(0, 2 * math.pi, segments, endpoint=False)
    ring = np.stack([np.zeros(segments), np.cos(th), np.sin(th)], 1)
    P = np.array([centre + ring * r0, centre + ring * r1])
    uv = np.stack(np.meshgrid([0.0, 1.0], np.linspace(0, 1, segments + 1), indexing='ij'), -1)
    front = grid(P, uv, wrap=True, N=np.broadcast_to(np.array([1.0, 0, 0]), P.shape).copy())
    back = grid(P, uv, wrap=True, N=np.broadcast_to(np.array([-1.0, 0, 0]), P.shape).copy())
    return [front, back]


def disc(centre, r, normal, colour, segments=32):
    th = np.linspace(0, 2 * math.pi, segments, endpoint=False)
    loop = np.asarray(centre, float) + r * np.stack([np.zeros(segments), np.cos(th), np.sin(th)], 1)
    cap = fan(loop, normal, np.zeros((segments, 2)))
    cap.C = np.full((len(cap.P), 3), colour)
    return cap


def swarm_drone():
    m = Mesh()
    xs, r = drone_profile()
    glass = xs <= 0.072
    body = xs >= 0.068
    m.add('seeker', lathe(xs[glass], r[glass], segments=40))
    m.add('drone_body', lathe(xs[body], r[body], segments=40, u=xs[body] / DRONE_TEX_X))
    # Seeker bezel, spinner.
    m.add('metal', lathe([0.066, 0.072, 0.082], [DRONE_R * 0.97, DRONE_R + 0.003, DRONE_R + 0.001], segments=40))
    t = np.linspace(0, 1, 10)
    m.add('spinner', lathe(1.49 + 0.11 * t, 0.05 * np.sqrt(np.clip(1 - t ** 2, 0, 1)) + 0.001, segments=24))
    # Wing: one straight panel on a pivot above the body, unfolded.
    wing_y = DRONE_R + 0.035
    x_le = 0.56
    sections = [{'le': (x_le, wing_y, 0.0), 'chord': 0.13, 't': 0.09},
                {'le': (x_le + 0.01, wing_y + 0.012, DRONE_SPAN / 2), 'chord': 0.095, 't': 0.08}]

    def wuv(P, upper):
        return np.stack([(P[..., 2] + 1.05) / 2.1, (P[..., 0] - 0.5) / 0.25 * 0.5 + np.where(upper, 0.0, 0.5)], -1)
    fixed, ailerons = wing_with_surfaces(sections, [('aileron', 'aileron') + DRONE_AILERON],
                                         'drone_wing', uv=wuv, le=1.0, chord_points=18, span_steps=10)
    moving = both_sides(fixed, ailerons, m, 'drone_wing', lambda P, UV: wuv(P, UV[:, 1] < 0.5))
    m.add('drone_plain', lathe([0, 0.03, 0.05], [0.05, 0.05, 0.0], origin=(x_le + 0.07, DRONE_R - 0.01, 0),
                               axis=(0, 1, 0), up=(1, 0, 0), segments=24))
    m.add('drone_plain', box((x_le - 0.01, DRONE_R - 0.02, -0.03), (x_le + 0.16, wing_y - 0.005, 0.03)))
    # X tail: four swept fins, each turning whole about its own span.
    for k, where in enumerate(('upper_starboard', 'lower_starboard', 'lower_port', 'upper_port')):
        a = (45 + 90 * k) * DEG
        d = np.array([0.0, math.cos(a), math.sin(a)])
        n = np.array([0.0, -math.sin(a), math.cos(a)])
        root = np.array([1.17, 0, 0]) + d * (DRONE_R - 0.01)
        tip = root + d * 0.17 + np.array([0.07, 0, 0])
        fin = Moving(f'fin_{where}', 'fin', root + np.array([0.15 * 0.35, 0, 0]), d, toward=n,
                     te=root + np.array([0.15, 0, 0]))
        fin.mesh.add('drone_fin', lifting_surface([{'le': root, 'chord': 0.15, 't': 0.07, 'n': n},
                                                   {'le': tip, 'chord': 0.075, 't': 0.06, 'n': n}],
                                                  chord_points=12, span_steps=3, root_cap=True,
                                                  uv=lambda P, u: P[..., [0, 1]]))
        moving.append(fin)
    # Pusher propeller: two blades at a fine pitch.
    hub = np.array([1.53, 0.0, 0.0])
    ax = np.array([1.0, 0, 0])
    propeller = Moving('propeller', 'propeller', hub, ax, turns_per_s=6.0)
    moving.append(propeller)
    for k in range(2):
        a = (k * 180 + 20) * DEG
        radial = np.array([0.0, math.cos(a), math.sin(a)])
        tangential = np.cross(ax, radial)
        blade = []
        for f, chord, beta in ((0.03, 0.03, 40), (0.09, 0.034, 26), (0.17, 0.018, 14)):
            b = beta * DEG
            cd = math.cos(b) * tangential + math.sin(b) * ax
            n = -math.sin(b) * tangential + math.cos(b) * ax
            blade.append({'le': hub + radial * f - cd * chord * 0.4, 'chord': chord, 't': 0.1, 'n': n, 'cd': cd})
        propeller.mesh.add('prop', lifting_surface(blade, chord_points=10, span_steps=4, uv=lambda P, u: P[..., [1, 2]]))
    # No disc for the blur of the blades: the map outlines every part of a model it highlights,
    # and a see-through disc drew as a ring round the tail.
    # Antennas: GPS patch on top behind the wing, a whip below, a data-link blade; lights.
    m.add('antenna', box((0.95, DRONE_R - 0.004, -0.025), (1.0, DRONE_R + 0.004, 0.025)))
    m.add('antenna', lathe([0, 0.13], [0.004, 0.0025], origin=(0.9, -DRONE_R + 0.004, 0), axis=(0.25, -1, 0),
                           up=(1, 0, 0), segments=8))
    m.add('antenna', blade_antenna(0.35, -DRONE_R, 0.0, 0.05, 0.05, down=True))
    m.add('light_green', light((1.0, DRONE_R * 0.2, DRONE_R * 0.98), 0.007, axis=(0, 0, 1)))
    m.add('light_red', light((1.0, DRONE_R * 0.2, -DRONE_R * 0.98), 0.007, axis=(0, 0, 1)))
    return 'swarm_drone', [m], drone_materials(), moving


def paint_drone_body(seed, size=(1024, 256)):
    base = (0.40, 0.42, 0.41)
    p = Paint(*size, base, roughness=0.55, seed=seed, wrap_y=True)
    X = lambda x: x / DRONE_TEX_X * p.w
    rng = np.random.default_rng(seed + 1)
    # Sections of the airframe: warhead, avionics, battery, motor; each joint a band of screws.
    for x in (0.30, 0.58, 0.95, 1.28):
        p.line([(X(x), -10), (X(x), p.h + 10)], width=1.3, depth=1.3)
        p.dimples([(X(x) + 4, p.h * k / 8) for k in range(8)], 1.4, 0.8)
    # The warhead's yellow band, the motor bay darker, hatches over the avionics and battery.
    p.rect(X(0.2), -10, X(0.24), p.h + 10, feather=1, color=(0.78, 0.62, 0.12), rough=0.5)
    p.rect(X(1.28), -10, X(1.5), p.h + 10, feather=1, color=(0.22, 0.23, 0.23), rough=0.45, metal=0.5)
    p.panel(X(0.66), p.h * 0.38, X(0.88), p.h * 0.62, radius=4, fasteners=7)
    p.panel(X(1.0), p.h * 0.4, X(1.2), p.h * 0.6, radius=4, fasteners=7)
    for k in range(6):
        stencil(p, X(rng.uniform(0.32, 1.15)), p.h * rng.uniform(0.1, 0.9), rng, (0.1, 0.1, 0.1), scale=0.8)
    p.mottle(0.05, 50, 3)
    p.streaks(0.03, length=60, width=6)
    return p


def paint_drone_wing(seed, size=(1024, 256)):
    p = Paint(*size, (0.42, 0.44, 0.43), roughness=0.5, seed=seed)
    f0, f1, hinge = DRONE_AILERON

    def pt(f, fc, side, half):
        x = 0.56 + 0.01 * f + fc * (0.13 - 0.035 * f)
        return (side * f * DRONE_SPAN / 2 + 1.05) / 2.1 * p.w, ((x - 0.5) / 0.25 * 0.5 + half * 0.5) * p.h
    for half in (0, 1):
        for side in (1, -1):
            # The aileron's hinge and its two ends, as the part is cut.
            p.line([pt(f0, hinge, side, half), pt(f1, hinge, side, half)], width=1.0, depth=1.0)
            for f in (f0, f1):
                p.line([pt(f, hinge, side, half), pt(f, 1.0, side, half)], width=1.0, depth=1.0)
        # The fold joint in the middle.
        p.line([(p.w * 0.5, half * p.h / 2), (p.w * 0.5, (half + 1) * p.h / 2)], width=1.0, depth=1.2)
    p.mottle(0.04, 40, 3)
    return p


def drone_materials():
    return {
        'drone_body': paint_materials(paint_drone_body(61), 1.6),
        'drone_wing': paint_materials(paint_drone_wing(63), 1.4),
        'drone_plain': {'color': (0.38, 0.40, 0.39), 'roughness': 0.55},
        'drone_fin': {'color': (0.36, 0.38, 0.37), 'roughness': 0.55},
        'seeker': {'color': (0.04, 0.05, 0.07), 'roughness': 0.05, 'metallic': 0.2},
        'metal': {'color': (0.55, 0.56, 0.57), 'roughness': 0.35, 'metallic': 0.8},
        'spinner': {'color': (0.12, 0.12, 0.13), 'roughness': 0.4},
        'prop': {'color': (0.08, 0.08, 0.09), 'roughness': 0.45},
        'antenna': {'color': (0.12, 0.12, 0.13), 'roughness': 0.6},
        'light_red': {'color': (0.9, 0.12, 0.1), 'emissive': (0.6, 0.05, 0.03), 'roughness': 0.2},
        'light_green': {'color': (0.15, 0.85, 0.35), 'emissive': (0.05, 0.5, 0.15), 'roughness': 0.2},
    }


# ---- RQ-4 Global Hawk ----------------------------------------------------------------------

RQ4_LENGTH = 14.5            # m, Northrop Grumman (Block 30/40)
RQ4_SPAN = 39.9
RQ4_BODY = table([
    ('x', 'yt', 'ym', 'yb', 'w', 'pt', 'pb'),
    (0.00, -0.08, -0.10, -0.12, 0.00, 2.0, 2.0),
    (0.35, 0.36, -0.12, -0.42, 0.36, 2.0, 2.1),
    (1.00, 0.78, -0.10, -0.64, 0.56, 2.0, 2.2),
    (1.80, 1.02, -0.08, -0.74, 0.67, 2.1, 2.3),
    (2.60, 1.08, -0.06, -0.77, 0.72, 2.2, 2.4),
    (3.50, 0.98, -0.04, -0.77, 0.73, 2.3, 2.5),
    (4.60, 0.70, -0.02, -0.75, 0.71, 2.4, 2.5),
    (6.00, 0.58, 0.00, -0.72, 0.68, 2.4, 2.4),
    (7.60, 0.56, 0.02, -0.66, 0.62, 2.4, 2.3),
    (9.20, 0.50, 0.04, -0.56, 0.53, 2.3, 2.2),
    (10.80, 0.42, 0.06, -0.44, 0.42, 2.2, 2.1),
    (12.20, 0.32, 0.08, -0.30, 0.30, 2.1, 2.0),
    (13.60, 0.24, 0.10, -0.14, 0.19, 2.0, 2.0),
    (14.50, 0.15, 0.10, 0.03, 0.05, 2.0, 2.0),
])
RQ4_WING = dict(root_le=5.15, root_chord=2.05, tip_chord=0.62, sweep=4.0, dihedral=2.0, y=0.62)
RQ4_VTAIL = dict(root_le=11.6, root_chord=2.15, tip_chord=0.95, span=3.05, sweep=32.0, dihedral=50.0, z=0.18)
RQ4_NACELLE = dict(x0=8.05, x1=13.55, y=1.0)


def rq4_spec(x):
    return {k: float(f(x)) for k, f in RQ4_BODY.items()}


def rq4_section(x, s):
    q = rq4_spec(x)
    th = 2 * math.pi * np.asarray(s, float)
    c, sn = np.cos(th), np.sin(th)
    top = c >= 0
    p = np.where(top, q['pt'], q['pb'])
    z = q['w'] * np.abs(sn) ** (2 / p) * np.sign(sn)
    y = np.where(top, q['ym'] + (q['yt'] - q['ym']) * np.abs(c) ** (2 / p),
                 q['ym'] - (q['ym'] - q['yb']) * np.abs(c) ** (2 / p))
    return y, z


RQ4_WING_TEX = dict(z0=-20.2, z1=20.2, x0=4.9, x1=8.1)


def rq4_wing_uv(P, upper):
    t = RQ4_WING_TEX
    u = (P[..., 2] - t['z0']) / (t['z1'] - t['z0'])
    v = (P[..., 0] - t['x0']) / (t['x1'] - t['x0']) * 0.5 + np.where(upper, 0.0, 0.5)
    return np.stack([u, v], -1)


def rq4_wing_sections():
    w = RQ4_WING
    semi = RQ4_SPAN / 2
    tan_s, tan_d = math.tan(w['sweep'] * DEG), math.tan(w['dihedral'] * DEG)
    out = []
    for f, t in ((0.0, 0.15), (0.06, 0.148), (0.45, 0.13), (1.0, 0.11)):
        z = f * semi
        chord = w['root_chord'] + f * (w['tip_chord'] - w['root_chord'])
        out.append({'le': (w['root_le'] + z * tan_s, w['y'] + z * tan_d, z), 'chord': chord, 't': t})
    return out


def ring_points(centre, r, n=32):
    th = np.linspace(0, 2 * math.pi, n, endpoint=False)
    return np.asarray(centre, float) + r * np.stack([np.zeros(n), np.cos(th), np.sin(th)], 1)


def rq4():
    m = Mesh()
    xs = np.unique(np.round(np.concatenate([0.5 * np.linspace(0, 1, 12) ** 2, np.linspace(0.5, RQ4_LENGTH, 112)]), 6))
    m.add('rq4_body', loft(xs, rq4_section, [(-0.5, 0.5, 72)], length=RQ4_LENGTH))
    end_y, end_z = rq4_section(RQ4_LENGTH, np.linspace(-0.5, 0.5, 72, endpoint=False))
    end_loop = np.stack([np.full(72, RQ4_LENGTH), end_y, end_z], 1)
    m.add('rq4_body', fan(end_loop, (1, 0, 0), np.full((72, 2), 0.96)))
    # Wing, passing over the body as one piece.
    sections = rq4_wing_sections()
    # Ailerons outboard, flaperons in the middle; the inboard flaps stay up in cruise.
    fixed, surfaces = wing_with_surfaces(sections, [('flaperon', 'flaperon', 0.45, 0.78, 0.76),
                                                    ('aileron', 'aileron', 0.8, 0.97, 0.78)],
                                         'rq4_wing', uv=rq4_wing_uv, le=1.0, chord_points=30, span_steps=12)
    moving = both_sides(fixed, surfaces, m, 'rq4_wing', lambda P, UV: rq4_wing_uv(P, UV[:, 1] < 0.5))
    # Engine nacelle on the back, drooping toward the tail.
    n = RQ4_NACELLE
    t = np.linspace(0, 1, 40)
    xn = n['x0'] + t * (n['x1'] - n['x0'])
    rn = np.where(t < 0.04, 0.47 + 0.08 * np.sqrt(t / 0.04),
                  0.55 + 0.1 * np.sin(np.pi / 2 * np.clip((t - 0.04) / 0.46, 0, 1)) ** 0.7)
    rn = np.where(t > 0.5, 0.65 - (0.65 - 0.33) * (np.clip(t - 0.5, 0, None) / 0.5) ** 1.3, rn)
    yn = n['y'] - 0.18 * t ** 2
    nacelle = lathe(xn - n['x0'], rn, origin=(n['x0'], 0, 0), segments=48, u=xn / RQ4_LENGTH)
    rings = nacelle.P.reshape(len(xn), 49, 3)
    rings[:, :, 1] += yn[:, None]
    nacelle.P = rings.reshape(-1, 3)
    m.add('rq4_nacelle', nacelle)
    # A fairing under the nacelle down into the body.
    fair_x = np.linspace(n['x0'] + 0.4, n['x1'] - 0.6, 20)
    fair = []
    for x in fair_x:
        k = int(np.argmin(np.abs(xn - x)))
        top_y = yn[k] - rn[k] * 0.2
        body_top = rq4_spec(x)['yt'] - 0.12
        half = rn[k] * 0.72
        fair.append([(x, body_top, -half * 1.15), (x, top_y, -half), (x, top_y, half), (x, body_top, half * 1.15)])
    fair = np.array(fair)
    m.add('rq4_nacelle', grid(fair, np.zeros((len(fair_x), 4, 2)),
                              outward=lambda P: P - np.stack([P[..., 0], np.full(P.shape[:2], 0.3), np.zeros(P.shape[:2])], -1)))
    # Intake duct and fan face; exhaust duct.
    lip = np.array([n['x0'], yn[0], 0.0])
    m.add('duct', lathe([0.0, 0.5, 1.1], [0.46, 0.44, 0.40], origin=lip, segments=40, inside=True,
                        C=np.array([[0.3, 0.31, 0.32], [0.08, 0.08, 0.08], [0.03, 0.03, 0.03]])))
    m.add('duct', disc(lip + np.array([1.1, 0, 0]), 0.40, (-1, 0, 0), 0.04))
    # The fan behind the intake: blades round a spinner, turning slowly enough to read.
    fan_x = lip + np.array([0.98, 0, 0])
    fan_part = Moving('fan', 'propeller', fan_x, (1, 0, 0), turns_per_s=1.2)
    fan_part.mesh.add('spinner', lathe([-0.08, 0.04, 0.12], [0.0, 0.1, 0.13], origin=fan_x, axis=(1, 0, 0), segments=24))
    ax = np.array([1.0, 0, 0])
    for k in range(18):
        a = k * 2 * math.pi / 18
        radial = np.array([0.0, math.cos(a), math.sin(a)])
        tangential = np.cross(ax, radial)
        blade = []
        for r, chord, beta in ((0.11, 0.09, 55), (0.25, 0.1, 40), (0.39, 0.085, 28)):
            b = beta * DEG
            cd = math.cos(b) * tangential + math.sin(b) * ax
            nb = -math.sin(b) * tangential + math.cos(b) * ax
            blade.append({'le': fan_x + radial * r - cd * chord * 0.5, 'chord': chord, 't': 0.08, 'n': nb, 'cd': cd})
        fan_part.mesh.add('fan_blade', lifting_surface(blade, chord_points=6, span_steps=2, uv=lambda P, u: P[..., [1, 2]]))
    moving.append(fan_part)
    m.add('rq4_lip', lathe([0.0, 0.02, 0.06], [0.46, 0.5, 0.53], origin=lip, segments=48))
    ex = np.array([n['x1'], yn[-1], 0.0])
    m.add('nozzle', lathe([-0.5, 0.0], [0.28, 0.31], origin=ex, segments=40, inside=True,
                          C=np.array([[0.02, 0.02, 0.02], [0.16, 0.14, 0.13]])))
    m.add('nozzle', disc(ex + np.array([-0.5, 0, 0]), 0.28, (1, 0, 0), 0.02))
    m.add('nozzle_lip', annulus(ex, 0.31, 0.335))
    # V-tail.
    v = RQ4_VTAIL
    dih = v['dihedral'] * DEG
    d = np.array([0.0, math.sin(dih), math.cos(dih)])
    nrm = np.array([0.0, math.cos(dih), -math.sin(dih)])
    root = np.array([v['root_le'], rq4_spec(v['root_le'] + 1.0)['ym'] + 0.12, v['z']])
    tip = root + d * v['span'] + np.array([v['span'] * math.tan(v['sweep'] * DEG), 0, 0])

    def tuv(P, upper):
        return np.stack([(P[..., 0] - 11.4) / 3.6, (P - root) @ d / 3.2 * 0.5 + np.where(upper, 0.0, 0.5)], -1)
    fixed, tail = wing_with_surfaces([{'le': root, 'chord': v['root_chord'], 't': 0.1, 'n': nrm},
                                      {'le': tip, 'chord': v['tip_chord'], 't': 0.09, 'n': nrm}],
                                     [('ruddervator', 'ruddervator', 0.06, 0.94, 0.7)],
                                     'rq4_tail', uv=tuv, chord_points=24, span_steps=8)
    moving += both_sides(fixed, tail, m, 'rq4_tail')
    # Sensors under the nose: the EO/IR turret and the SAR canoe; antennas; lights.
    yb = lambda x: rq4_spec(x)['yb']
    xs_c = np.linspace(4.1, 7.3, 30)
    tc = (xs_c - xs_c[0]) / (xs_c[-1] - xs_c[0])
    rc = 0.34 * np.clip(np.sin(np.pi * tc), 0, 1) ** 0.55
    canoe = lathe(xs_c - xs_c[0], rc, origin=(xs_c[0], yb(5.7) + 0.16, 0), segments=40)
    canoe.P[:, 1] = np.minimum(canoe.P[:, 1], yb(5.7) + 0.05)
    m.add('rq4_radome', canoe)
    m.add('glass', lathe([0.0, 0.05, 0.08], [0.2, 0.19, 0.0], origin=(2.4, yb(2.4) + 0.02, 0), axis=(0, -1, 0),
                         up=(1, 0, 0), segments=32))
    top = lambda x: rq4_spec(x)['yt']
    for x, h in ((4.6, 0.32), (7.4, 0.28)):
        m.add('antenna', blade_antenna(x, top(x), 0.0, h, 0.28))
    for x, h in ((3.6, 0.26), (8.2, 0.3), (10.0, 0.22)):
        m.add('antenna', blade_antenna(x, yb(x), 0.0, h, 0.26, down=True))
    tip_le = sections[-1]['le']
    m.add('light_green', light((tip_le[0] + 0.3, tip_le[1], RQ4_SPAN / 2 - 0.05), 0.04))
    m.add('light_red', light((tip_le[0] + 0.3, tip_le[1], -RQ4_SPAN / 2 + 0.05), 0.04))
    m.add('light_red', light((9.6, n['y'] + 0.62, 0.0), 0.05, axis=(0, 1, 0)))
    return 'rq4_global_hawk', [m], rq4_materials(), moving


def paint_rq4_body(seed, size=(2048, 1024)):
    base = (0.58, 0.61, 0.63)
    p = Paint(*size, base, roughness=0.5, seed=seed, wrap_y=True)
    B = BodyMap(p, RQ4_LENGTH)
    rng = np.random.default_rng(seed + 1)
    # The SATCOM radome over the nose and the joints of the airframe.
    B.rect(0.0, -0.22, 4.25, 0.22, radius=30, feather=3, color=(0.63, 0.65, 0.66), rough=0.62)
    B.panel(0.05, -0.22, 4.25, 0.22, radius=30, width=1.3)
    for x in (0.55, 4.4, 8.0, 11.0):
        B.ring(x, 0.22, 0.78, width=1.2, depth=1.0)
    for x in (2.0, 3.0, 5.3, 6.4, 7.3, 9.0, 10.0, 12.0, 13.0):
        B.ring(x, 0.25, 0.75, width=0.8, depth=0.4)
    for s in (0.25, -0.25, 0.4, 0.6):
        B.stringer(s, 0.6, 13.9, width=0.8, depth=0.35)
    for s in (0.12, -0.12):
        B.stringer(s, 4.3, 13.9, width=0.8, depth=0.35)
    # Equipment bays down both sides and underneath.
    for side in (1, -1):
        for x0, x1, s0, s1 in ((0.9, 1.9, 0.27, 0.37), (2.1, 3.3, 0.27, 0.37), (4.6, 5.6, 0.14, 0.24),
                               (8.2, 9.8, 0.14, 0.24), (10.1, 11.4, 0.14, 0.24), (5.8, 7.6, 0.27, 0.37)):
            a, b = sorted((side * s0, side * s1))
            B.panel(x0, a, x1, b, radius=4, fasteners=11, tint=float(rng.uniform(-0.03, 0.03)))
    for x0, x1 in ((1.0, 2.0), (3.4, 3.9), (7.6, 8.8), (9.0, 10.6)):
        B.panel(x0, 0.43, x1, 0.57, radius=4, fasteners=12, tint=float(rng.uniform(-0.03, 0.02)))
    B.panel(1.2, 0.46, 2.2, 0.54, radius=3)
    B.panel(6.7, 0.42, 8.1, 0.58, radius=3)
    B.stringer(0.5, 6.7, 8.1, width=1.0, depth=1.0)
    for side in (1, -1):
        p.roundel(B.x(9.8), B.y(side * 0.3), 34, ry=40, low_vis=((0.44, 0.46, 0.48), (0.66, 0.68, 0.7)))
        for x, s in ((1.4, 0.3), (5.0, 0.3), (11.6, 0.28), (3.8, 0.34)):
            stencil(p, B.x(x), B.y(side * s), rng, (0.18, 0.19, 0.2))
    p.mottle(0.03, 140, 4)
    p.streaks(0.03, length=200, width=12)
    return p


def paint_rq4_wing(seed, sections, size=(2048, 1024)):
    p = Paint(*size, (0.6, 0.63, 0.65), roughness=0.48, seed=seed)
    t = RQ4_WING_TEX
    X = lambda z: (z - t['z0']) / (t['z1'] - t['z0']) * p.w
    Y = lambda x, upper: ((x - t['x0']) / (t['x1'] - t['x0']) * 0.5 + (0 if upper else 0.5)) * p.h
    root, tip = sections[0], sections[-1]
    semi = RQ4_SPAN / 2

    def pt(f, fc, side, upper):
        z = f * semi
        le = root['le'][0] + f * (tip['le'][0] - root['le'][0])
        chord = root['chord'] + f * (tip['chord'] - root['chord'])
        return X(side * z), Y(le + fc * chord, upper)
    rng = np.random.default_rng(seed + 3)
    for upper in (True, False):
        for side in (1, -1):
            f = np.linspace(0.03, 1, 30)
            p.polygon([pt(a, 0, side, upper) for a in f] + [pt(a, 0.035, side, upper) for a in f[::-1]], feather=1.5,
                      color=(0.5, 0.52, 0.54), rough=0.4)
            # Ailerons and flaps.
            for f0, f1, hinge in ((0.08, 0.42, 0.74), (0.45, 0.78, 0.76), (0.8, 0.97, 0.78)):
                p.line([pt(a, hinge, side, upper) for a in np.linspace(f0, f1, 6)], width=1.0, depth=1.1)
                for a in (f0, f1):
                    p.line([pt(a, hinge, side, upper), pt(a, 1.0, side, upper)], width=0.9, depth=1.0)
            if upper:
                for f0 in (0.15, 0.26):
                    a, b = pt(f0, 0.58, side, upper), pt(f0 + 0.09, 0.72, side, upper)
                    p.panel(min(a[0], b[0]), a[1], max(a[0], b[0]), b[1], radius=2)
            for fc in (0.2, 0.6):
                p.line([pt(a, fc, side, upper) for a in np.linspace(0.05, 0.98, 12)], width=0.6, depth=0.3)
            for a in np.linspace(0.08, 0.95, 16):
                p.line([pt(a, 0.04, side, upper), pt(a, 0.72, side, upper)], width=0.6, depth=0.25)
            if not upper:
                for a in (0.1, 0.22, 0.34, 0.5, 0.64):
                    c, d = pt(a, 0.3, side, upper), pt(a + 0.035, 0.5, side, upper)
                    p.panel(min(c[0], d[0]), c[1], max(c[0], d[0]), d[1], radius=2, fasteners=6,
                            tint=float(rng.uniform(-0.03, 0.03)))
    p.roundel(X(-11.0), Y(6.0, True), 22, ry=60, low_vis=((0.46, 0.48, 0.5), (0.68, 0.7, 0.72)))
    p.roundel(X(11.0), Y(6.0, False), 22, ry=60, low_vis=((0.46, 0.48, 0.5), (0.68, 0.7, 0.72)))
    p.mottle(0.03, 90, 4)
    p.streaks(0.025, length=60, width=10)
    return p


def paint_rq4_tail(seed, size=(1024, 1024)):
    p = Paint(*size, (0.59, 0.62, 0.64), roughness=0.5, seed=seed)
    v = RQ4_VTAIL
    sw = math.tan(v['sweep'] * DEG)
    for half in (0, 1):
        def pt(f, fc):
            span = f * v['span']
            chord = v['root_chord'] + f * (v['tip_chord'] - v['root_chord'])
            x = v['root_le'] + span * sw + fc * chord
            return (x - 11.4) / 3.6 * p.w, (span / 3.2 * 0.5 + half * 0.5) * p.h
        p.line([pt(a, 0.7) for a in np.linspace(0.06, 0.94, 6)], width=1.2, depth=1.2)
        for a in (0.06, 0.94):
            p.line([pt(a, 0.7), pt(a, 1.0)], width=1.1, depth=1.1)
        p.line([pt(a, 0.25) for a in np.linspace(0.03, 0.97, 6)], width=0.7, depth=0.3)
        f = np.linspace(0, 1, 10)
        p.polygon([pt(a, 0) for a in f] + [pt(a, 0.04) for a in f[::-1]], feather=1.5, color=(0.5, 0.52, 0.54))
    p.mottle(0.03, 70, 3)
    return p


def rq4_materials():
    return {
        'rq4_body': paint_materials(paint_rq4_body(71)),
        'rq4_wing': paint_materials(paint_rq4_wing(73, rq4_wing_sections())),
        'rq4_tail': paint_materials(paint_rq4_tail(75)),
        'rq4_nacelle': {'color': (0.59, 0.62, 0.64), 'roughness': 0.5},
        'rq4_lip': {'color': (0.62, 0.63, 0.64), 'roughness': 0.35, 'metallic': 0.6},
        'rq4_radome': {'color': (0.63, 0.65, 0.66), 'roughness': 0.62},
        'duct': {'color': (1, 1, 1), 'roughness': 0.8},
        'nozzle': {'color': (1, 1, 1), 'roughness': 0.6, 'metallic': 0.3},
        'nozzle_lip': {'color': (0.3, 0.28, 0.27), 'roughness': 0.5, 'metallic': 0.5},
        'glass': {'color': (0.05, 0.07, 0.09), 'roughness': 0.06},
        'spinner': {'color': (0.2, 0.2, 0.21), 'roughness': 0.4, 'metallic': 0.6},
        'fan_blade': {'color': (0.24, 0.24, 0.25), 'roughness': 0.4, 'metallic': 0.7},
        'antenna': {'color': (0.3, 0.31, 0.32), 'roughness': 0.55},
        'light_red': {'color': (0.9, 0.12, 0.1), 'emissive': (0.6, 0.05, 0.03), 'roughness': 0.2},
        'light_green': {'color': (0.15, 0.85, 0.35), 'emissive': (0.05, 0.5, 0.15), 'roughness': 0.2},
    }


# ---- writing ---------------------------------------------------------------------------------

def build_glb(build):
    name, meshes, materials, *rest = build()
    moving = rest[0] if rest else []
    everything = meshes + [part.mesh for part in moving]
    to_library_axes(everything)
    flip = np.array([-1.0, 1.0, 1.0])
    for part in moving:
        part.pivot, part.axis = part.pivot * flip, part.axis * flip
        part.toward = None if part.toward is None else part.toward * flip
        part.te = None if part.te is None else part.te * flip
    centre = recentre(everything)
    size = extent(everything)
    for part in moving:
        part.pivot = part.pivot - centre
        part.te = None if part.te is None else part.te - centre
        part.settle()
    g = Gltf(f'AeroDT {Path(TOOL).name}')
    root = g.root(name)
    for k, m in enumerate(meshes):
        g.mesh(name if k == 0 else f'{name}_{k}', m, materials, parent=root)
    for part in moving:
        g.mesh(part.name, part.mesh, materials, translation=part.pivot, parent=root,
               extras={'aerodt_moving_part': part.record()})
    raw = g.bytes()
    triangles = sum(len(I) for m in everything for *_, I in m.primitives())
    record = {'surfaces': [p.record() for p in moving if p.role != 'propeller'],
              'propellers': [p.record() for p in moving if p.role == 'propeller']}
    return raw, {'triangles': int(triangles), 'extent': {'x': round(float(size[0]), 4), 'y': round(float(size[1]), 4),
                                                       'z': round(float(size[2]), 4)},
                 'materials': len(g.doc['materials']), 'images': len(g.doc.get('images', [])),
                 'moving_parts': record}


BUILDS = {'lowus_like': lowus_like, 'ew_uav_like': ew_uav_like, 'swarm_drone': swarm_drone, 'rq4_global_hawk': rq4}
ORDER = tuple(BUILDS)

SPECS = {
    'lowus_like': dict(
        title='저피탐 무인편대기 (LOWUS형)', span=LOWUS_SPAN,
        published={'length_m': LOWUS_LENGTH, 'span_m': LOWUS_SPAN},
        note=("Korean Air's LOWUS loyal wingman as published (10.4 m long, 9.4 m span; Breaking Defense "
              '2026-11, Janes ADEX 2025): a trapezoidal body with sharp lower chines, a raked dorsal intake '
              'over an S-duct, high wings swept 38 degrees, a V-tail canted 45 degrees, a shielded exhaust '
              'over a heat deck and an EO turret under the nose. Panel lines, saw-toothed bay and gear '
              'doors, darker RAM edges and a low-visibility roundel are painted in the textures. The shape '
              'between the published figures is read from photographs, not surveyed.')),
    'ew_uav_like': dict(
        title='전자전 무인기 (LOWUS 기체)', span=LOWUS_SPAN,
        published={'length_m': LOWUS_LENGTH, 'span_m': LOWUS_SPAN},
        note=('The lowus_like airframe as an electronic-warfare aircraft, in a lighter grey: two underwing '
              'jammer pods on pylons with dielectric ends and ram-air turbines, ESM fairings on the wingtips '
              '(the span over them is 9.65 m), a ventral receiver canoe and three more blade antennas.')),
    'swarm_drone': dict(
        title='군집 소형 무인기 (발사관형 배회 드론)', span=DRONE_SPAN,
        published={'length_m': DRONE_LENGTH, 'span_m': DRONE_SPAN},
        note=('A tube-launched loitering drone: a 0.18 m body in sections (seeker dome and bezel, the '
              "warhead's yellow band, avionics and battery hatches, the motor bay), one straight wing "
              'unfolded on its pivot, four swept tail fins, a two-blade pusher propeller, GPS patch and '
              'antennas.')),
    'rq4_global_hawk': dict(
        title='RQ-4 글로벌호크', span=RQ4_SPAN,
        published={'length_m': RQ4_LENGTH, 'span_m': RQ4_SPAN, 'height_m': 4.7},
        note=("The RQ-4 Block 30/40 to Northrop Grumman's published length and span (14.5 m, 39.9 m; the "
              'published 4.7 m height stands on the landing gear, which this model has retracted). The '
              'SATCOM bulge over the nose, a high wing of aspect ratio about 32, the engine nacelle on the '
              'back with intake and fan face, a 50-degree V-tail beside the exhaust, the SAR canoe and EO '
              'turret underneath, in light grey with low-visibility ROKAF roundels. Drawn for the MUM-T '
              'MissionSim UAV, which DSS_KU drew as a Global Hawk.')),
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


def metadata(spec, figures):
    extent = figures['extent']
    return {
        'title': spec['title'],
        'source': {'provider': 'aerodt', 'url': '', 'original_file': None,
                   'note': f'Procedural model generated by {TOOL}'},
        'rights': {'label': 'AeroDT own work', 'credit': 'AeroDT procedural model', 'url': '',
                   'public_export': True,
                   'note': 'Generated in this repository from published figures; no third-party geometry or texture.'},
        'representation': 'mission_visualization',
        'aliases': [],
        'display': {'reference_extent_m': spec['span'], 'forward_axis': '+X', 'up_axis': '+Y',
                    'origin': 'aircraft centre',
                    'scale_basis': 'metres, built to published overall dimensions',
                    'right_axis': '+Z (starboard)', 'origin_detail': 'centre of the model bounding box',
                    'published_dimensions': spec['published'],
                    'extent': {'length_x': extent['x'], 'height_y': extent['y'], 'span_z': extent['z']},
                    'note': spec['note']},
        # Which nodes the map turns and how (moving_parts.js reads this).
        'moving_parts': {'note': ('Control surfaces turn about `hinge` (glTF axes, through the node origin); a '
                                  'positive angle moves the trailing edge toward `toward`. `mix` says how a surface '
                                  'answers roll right, nose up and nose right; `max_deg` is its travel. Propellers '
                                  'turn about `axis` at `turns_per_s` (a legible display rate, not the real one).'),
                         **figures['moving_parts']},
        'conversion': {'operation': 'procedural_build', 'tool': TOOL,
                       'note': 'Written by the tool from its constants; running it again writes the same bytes. '
                               'PBR metallic-roughness materials with base colour, normal and '
                               'occlusion-roughness-metallic images painted by the tool.'},
    }


def register(asset_id, raw, figures):
    from asset_library import LIBRARY, add_asset, write_json
    from propulsion_record import for_asset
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
    # Where a propeller turns, measured from this GLB, for the map's blur disc (propulsion_effects.js).
    effects = for_asset(asset_id, raw)
    if effects:
        meta['propulsion_effects'] = effects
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
        print(json.dumps({'asset_id': asset_id, 'bytes': len(raw), 'sha256': hashlib.sha256(raw).hexdigest(), **figures}))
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
