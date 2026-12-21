"""Build the MUM-T munition display models and register them in the visual-asset library.

The FighterSim map (mumt_air_layer.js and its weapon effects) draws every shot in flight as one
of these (MissionSim draws the LAH's anti-tank missile and rockets): the surface-to-air missiles the fictional red sites fire, the air-to-air missiles both
sides carry, the anti-radiation missile, the glide bomb and the standoff cruise missile. They
are generic look-alikes of widely photographed types, made here part by part at plausible public
overall sizes; no third-party geometry, drawing or texture is copied and no performance figure
is encoded. The shape between the overall figures is an estimate for the eye.

    sam_missile_a_like   방공 미사일 A형 (2단)       6.1 m: a 0.55 m booster with four large
                       fins under a 0.375 m sustainer with nose canards and four wings.
    sam_missile_b_like   장거리 방공 미사일 B형  10.7 m, 0.86 m body, four strap-on boosters,
                       four long delta wings, tail controls, a dielectric radome.
    sam_missile_c_like  방공 미사일 C형        7.0 m, 0.45 m, slender, cruciform tail fins.
    manpads_missile_like  휴대용 방공 미사일          1.67 m, 72 mm, IR dome behind a tripod
                       spike, two canards, four flip-out tail fins.
    aam_red_like           적 공대공 미사일         3.6 m, 0.2 m, small strakes, lattice tail fins.
    aam_long_like        장거리 공대공 미사일 3.65 m, 0.178 m, two ventral ramjet intakes.
    aam_short_like        단거리 공대공 미사일 2.94 m, 0.127 m, long strakes, thrust-vector vanes.
    arm_like           대레이더 미사일               4.17 m, 0.254 m, double-delta wings (HARM class).
    guided_bomb_like          유도폭탄               2.25 m 500-lb class body, diamond-back wing kit.
    standoff_missile_like    원거리 공대지 미사일   5.1 m low-observable cruise missile: a flat-
                       bottomed chined body, pop-out wings, X tail, flush ventral intake.
    atgm_like          공대지 대전차 미사일    1.85 m, 0.15 m, faceted IIR seeker, small wings (LAH).
    rocket70_like      70mm 공대지 로켓              1.4 m, 70 mm, wrap-around fins deployed (LAH).

Axes are glTF's: nose on +X, +Y up, +Z starboard, metres, the origin on the body axis at the
middle of the body length (the nose at +L/2, the nozzle exit or tail end at -L/2). Bodies carry
base colour, normal and occlusion-roughness-metallic images painted here (aircraft_textures.py):
bands (yellow high explosive, brown rocket motor), section joints, hatches, stencilling, soot at
the nozzle. Running the tool again writes the same bytes.

Validation is read, never invented: the Khronos validator report in
data/workspace/visual_assets/gltf/<id>.json and the browser receipt with its thumbnail in
data/workspace/visual_assets/browser/<id>.json|.jpg (check_mumt_munitions.cjs writes both) count
only when their sha256 is that of the model built.

    python project_support/tools/visual_assets/build_mumt_munitions.py --out DIR  # only write GLBs
    node   project_support/tools/visual_assets/check_mumt_munitions.cjs DIR       # validate, render
    python project_support/tools/visual_assets/build_mumt_munitions.py            # build and register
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
from aircraft_surfaces import Gltf, Mesh, Surface, fan, grid, lathe, lifting_surface, loft, table, unit  # noqa: E402
from aircraft_textures import Paint  # noqa: E402

TOOL = 'project_support/tools/visual_assets/build_mumt_munitions.py'
CATEGORY = 'munitions/military'
DEG = math.pi / 180
AX = np.array([1.0, 0.0, 0.0])

YELLOW = (0.86, 0.68, 0.10)      # high-explosive warhead band
BROWN = (0.47, 0.31, 0.15)       # rocket motor band
STENCIL = (0.10, 0.10, 0.11)


# ---- shapes ----------------------------------------------------------------------------------

def radial(a_deg):
    """The unit direction at roll angle a (degrees): 0 on top (+Y), 90 to starboard (+Z)."""
    a = a_deg * DEG
    return np.array([0.0, math.cos(a), math.sin(a)])


def x_of(L, s):
    """Model x of a station `s` metres aft of the nose of a body `L` long."""
    return L / 2 - np.asarray(s, float)


def ogive(length, radius, tip=0.0, n=14):
    """A tangent ogive `length` long from radius `tip` at s = 0 to `radius`: (s, r) arrays."""
    s = length * np.linspace(0, 1, n) ** 1.5
    rho = (radius ** 2 + length ** 2) / (2 * radius)
    r = np.sqrt(np.maximum(rho ** 2 - (length - s) ** 2, 0)) + radius - rho
    return s, np.maximum(r, tip)


def profile(*pieces):
    """Join (s, r) pieces (s from the nose aft), dropping repeated stations."""
    s = np.concatenate([np.asarray(p[0], float) for p in pieces])
    r = np.concatenate([np.asarray(p[1], float) for p in pieces])
    keep = np.r_[True, np.diff(s) > 1e-6]
    return s[keep], r[keep]


def body(L, s, r, segments, u_tex=True):
    """The body turned about the x axis from a profile in nose stations; texture u runs tail to nose."""
    xs = x_of(L, s)[::-1]
    rs = np.asarray(r, float)[::-1]
    return lathe(xs, rs, segments=segments, u=(xs + L / 2) / L if u_tex else None)


def ring_face(x, r0, r1, normal, segments, centre=(0.0, 0.0, 0.0)):
    th = np.linspace(0, 2 * math.pi, segments, endpoint=False)
    ring = np.stack([np.zeros(segments), np.cos(th), np.sin(th)], 1)
    c = np.asarray(centre, float) + np.array([x, 0.0, 0.0])
    P = np.array([c + ring * r0, c + ring * r1])
    uv = np.stack(np.meshgrid([0.0, 1.0], np.linspace(0, 1, segments + 1), indexing='ij'), -1)
    return grid(P, uv, wrap=True, N=np.broadcast_to(np.asarray(normal, float), P.shape).copy())


def disc(x, r, normal, segments, centre=(0.0, 0.0, 0.0)):
    th = np.linspace(0, 2 * math.pi, segments, endpoint=False)
    loop = np.asarray(centre, float) + np.array([x, 0, 0]) + r * np.stack([np.zeros(segments), np.cos(th), np.sin(th)], 1)
    return fan(loop, normal, np.zeros((segments, 2)))


def nozzle(m, x_exit, r_lip_outer, r_exit, r_throat, depth, segments, *, centre=(0.0, 0.0, 0.0), lip='metal'):
    """A nozzle at the tail facing -X: the lip ring, a dark sooty bell going in, its throat."""
    m.add(lip, ring_face(x_exit, r_exit, r_lip_outer, (-1, 0, 0), segments, centre))
    xs = np.array([x_exit, x_exit + depth * 0.55, x_exit + depth])
    rs = np.array([r_exit, r_throat + (r_exit - r_throat) * 0.35, r_throat])
    m.add('nozzle', lathe(xs, rs, origin=centre, segments=segments, inside=True))
    m.add('nozzle', disc(x_exit + depth, r_throat * 1.02, (-1, 0, 0), segments, centre))


def fin(x_le, r_root, a_deg, root_chord, tip_chord, span, sweep, *, t=0.05, points=12, steps=3,
        root_cap=False, sink=0.02):
    """A flat fin standing out from the body at roll angle a: its root leading edge at x_le on
    radius r_root (sunk a little into the body), the chord running aft, the tip leading edge
    `sweep` aft of the root's."""
    d = radial(a_deg)
    n = np.cross(AX, d)
    root = np.array([x_le, 0, 0]) + d * (r_root - sink)
    tip = root + d * (span + sink) - AX * sweep
    return lifting_surface([{'le': root, 'chord': root_chord, 't': t, 'n': n, 'cd': -AX},
                            {'le': tip, 'chord': tip_chord, 't': t * 0.8, 'n': n, 'cd': -AX}],
                           chord_points=points, span_steps=steps, root_cap=root_cap)


def obox(centre, a, b, c):
    """A box from its centre and three half-axis vectors."""
    o = np.asarray(centre, float)
    A = [np.asarray(v, float) for v in (a, b, c)]
    parts = []
    for i in range(3):
        j, k = [q for q in range(3) if q != i]
        for sign in (-1.0, 1.0):
            n = A[i] * sign
            corners = np.array([o + n + A[j] * p + A[k] * q for p, q in ((-1, -1), (1, -1), (1, 1), (-1, 1))])
            parts.append(Surface(corners, np.broadcast_to(unit(n), (4, 3)), [[0, 0], [1, 0], [1, 1], [0, 1]],
                                 [[0, 1, 2], [0, 2, 3]]))
    return parts


def plate(p0, p1, x0, x1, thick):
    """A thin plate from p0 to p1 (points in the y-z plane) running from x0 to x1 along the axis."""
    p0, p1 = np.asarray(p0, float), np.asarray(p1, float)
    along = (p1 - p0) / 2
    across = unit(np.cross(AX, along)) * thick / 2
    centre = (p0 + p1) / 2 + AX * (x0 + x1) / 2
    return obox(centre, along, across, AX * (x1 - x0) / 2)


def rod(p0, p1, r, segments=6):
    p0, p1 = np.asarray(p0, float), np.asarray(p1, float)
    d = p1 - p0
    return lathe([0.0, float(np.linalg.norm(d))], [r, r], origin=p0, axis=unit(d), segments=segments)


def recentre_x(meshes, L):
    """Check the body spans [-L/2, L/2] in x (the origin is the body centre, not the box centre)."""
    P = np.concatenate([s.P for m in meshes for parts in m.by_material.values() for s in parts])
    return P.min(axis=0), P.max(axis=0)


# ---- paint -----------------------------------------------------------------------------------

class BodyPaint:
    """Paint on a turned body's texture: u from the tail (0) to the nose (1), v round the body
    from the top (0) through starboard (0.25)."""

    def __init__(self, L, base, *, size=(512, 128), rough=0.5, seed=0):
        self.L = L
        self.p = Paint(*size, base, roughness=rough, seed=seed, wrap_y=True)
        self.rng = np.random.default_rng(seed + 7)

    def X(self, s):
        return (self.L - s) / self.L * self.p.w

    def Y(self, a_deg):
        return (a_deg / 360.0) * self.p.h

    def band(self, s0, s1, colour, rough=None, metal=None):
        self.p.rect(self.X(s1), -6, self.X(s0), self.p.h + 6, feather=0.8, color=colour, rough=rough, metal=metal)

    def joint(self, s, width=0.9, depth=1.2):
        x = self.X(s)
        self.p.line([(x, -8), (x, self.p.h + 8)], width=width, depth=depth)

    def screws(self, s, count=12, radius=0.9):
        x = self.X(s) + 3
        self.p.dimples([(x, self.p.h * (k + 0.5) / count) for k in range(count)], radius, 0.6)

    def hatch(self, s0, s1, a0, a1, fasteners=5, tint=-0.03):
        self.p.panel(self.X(s1), self.Y(a0), self.X(s0), self.Y(a1), radius=2.5, width=0.9, fasteners=fasteners,
                     inset=2.5, tint=tint)

    def stencil(self, s, a_deg, colour=STENCIL, scale=1.0, lines=None):
        x, y = self.X(s), self.Y(a_deg)
        n = lines or int(self.rng.integers(1, 4))
        for k in range(n):
            w = scale * float(self.rng.uniform(10, 26))
            self.p.rect(x, y + k * 3.4 * scale, x + w, y + k * 3.4 * scale + 1.6 * scale, feather=0.6, alpha=0.6,
                        color=colour)

    def soot(self, s_from, amount=0.45):
        X = np.arange(self.p.w)[None, :]
        f = np.clip((self.X(s_from) - X) / max(self.X(s_from), 1.0), 0, 1) ** 1.6
        self.p.color *= (1 - amount * f)[..., None]
        self.p.rough = self.p.rough + 0.15 * f

    def finish(self, mottle=0.03, streak=0.025):
        self.p.mottle(mottle, 40, 3, rough=0.05)
        self.p.streaks(streak, length=60, width=4)
        return self.p


def painted(p: Paint, normal_strength=1.3):
    base, normal, orm = p.images(normal_strength, quality=86)
    return {'color': (1, 1, 1), 'metallic': 1.0, 'roughness': 1.0, 'textures': {'base': base, 'normal': normal, 'orm': orm}}


def plain(colour, roughness=0.5, metallic=0.0, **extra):
    return {'color': colour, 'roughness': roughness, 'metallic': metallic, **extra}


NOZZLE = plain((0.07, 0.065, 0.06), 0.92, 0.3, double=True)
METAL = plain((0.42, 0.42, 0.41), 0.4, 0.75)


# ---- Air-defence missile A: two-stage command-guided SAM ---------------------------------------------------

SA3 = dict(L=6.09, rs=0.1875, rb=0.276, stage=3.85)


def sam_missile_a_like():
    L, rs, rb = SA3['L'], SA3['rs'], SA3['rb']
    m = Mesh()
    s, r = profile(ogive(0.95, rs, tip=0.006, n=14),
                   ([1.2, 3.82], [rs, rs]),
                   ([3.85, 4.12], [rs + 0.006, rb]),            # the interstage skirt
                   ([4.14, 5.92, 6.09], [rb, rb, rb * 0.9]))
    m.add('body', body(L, s, r, 28))
    m.add('metal', body(L, [0.0, 0.03], [0.0, 0.009], 12, u_tex=False))
    # Canards near the nose, wings at the end of the sustainer (+), booster fins (x).
    for a in (0, 90, 180, 270):
        m.add('fin_white', fin(x_of(L, 0.52), rs * 0.6, a, 0.34, 0.04, 0.17, 0.28, t=0.06, points=10, steps=2))
        m.add('fin_white', fin(x_of(L, 2.92), rs, a, 0.86, 0.26, 0.43, 0.56, t=0.045))
    for a in (45, 135, 225, 315):
        m.add('fin_olive', fin(x_of(L, 4.98), rb, a, 0.98, 0.56, 0.62, 0.36, t=0.04))
        # A launch shoe on the booster.
        d = radial(a + 45)
        m.add('metal', obox(np.array([x_of(L, 4.6), 0, 0]) + d * (rb + 0.015), AX * 0.12, d * 0.015,
                            np.cross(AX, d) * 0.03))
    nozzle(m, -L / 2, rb * 0.9, 0.2, 0.11, 0.32, 28)
    p = BodyPaint(L, (0.83, 0.84, 0.81), seed=301, rough=0.48)
    p.band(SA3['stage'], L + 0.1, (0.30, 0.33, 0.22), rough=0.62)     # the booster in olive
    p.band(0.98, 1.02, (0.12, 0.12, 0.12))
    p.band(1.35, 1.42, (0.66, 0.15, 0.12))                           # a red ring at the fuze section
    for x in (0.95, 1.55, 2.4, 3.1, 3.84, 4.13, 5.0, 5.85):
        p.joint(x)
    for x in (1.55, 3.84, 4.13):
        p.screws(x, 14)
    for side in (90, 270):
        p.hatch(1.7, 2.2, side - 25, side + 25)
        p.hatch(4.4, 4.9, side - 18, side + 18)
        p.stencil(2.55, side - 10)
        p.stencil(5.2, side - 12, colour=(0.85, 0.85, 0.8))
    p.soot(5.6, 0.5)
    return 'sam_missile_a_like', [m], {
        'body': painted(p.finish(0.025)),
        'fin_white': plain((0.80, 0.81, 0.78), 0.5),
        'fin_olive': plain((0.29, 0.32, 0.22), 0.62),
        'metal': METAL, 'nozzle': NOZZLE,
    }


# ---- Air-defence missile B: long-range SAM with strap-on boosters ----------------------------------------------

SA5 = dict(L=10.72, R=0.43, booster_r=0.245, booster_len=4.9)


def sam_missile_b_like():
    L, R = SA5['L'], SA5['R']
    m = Mesh()
    s, r = profile(ogive(1.85, R, tip=0.01, n=12), ([2.2, 10.45, 10.72], [R, R, R * 0.86]))
    seeker = s <= 1.45
    m.add('radome', body(L, s[seeker], r[seeker], 28, u_tex=False))
    m.add('body', body(L, s[s >= s[seeker][-1]], r[s >= s[seeker][-1]], 28))
    # Long delta wings (+) and the tail controls behind them.
    for a in (0, 90, 180, 270):
        m.add('fin', fin(x_of(L, 4.55), R, a, 3.65, 0.32, 1.0, 3.12, t=0.03, points=12, steps=3))
        m.add('fin', fin(x_of(L, 9.9), R, a, 0.72, 0.4, 0.44, 0.3, t=0.05, points=10, steps=2))
    # Four strap-on boosters between the wings, each with its nose cone and nozzle.
    br, blen = SA5['booster_r'], SA5['booster_len']
    for a in (45, 135, 225, 315):
        c = radial(a) * (R + br + 0.004)
        bs, brr = profile(([0.0, 0.25, 0.62], [0.02, br * 0.62, br]), ([0.9, blen - 0.12, blen], [br, br, br * 0.88]))
        xs = x_of(L, 10.65 - blen + bs)[::-1]
        m.add('booster', lathe(xs, brr[::-1], origin=c, segments=16))
        nozzle(m, xs[0], br * 0.88, br * 0.66, br * 0.36, 0.28, 16, centre=c)
        # Its struts to the body.
        for sx in (0.7, blen - 0.5):
            p0 = np.array([x_of(L, 10.65 - blen + sx), 0, 0]) + radial(a) * (R - 0.02)
            m.add('metal', rod(p0, p0 + radial(a) * 0.05, 0.035, 6))
    nozzle(m, -L / 2, R * 0.86, 0.3, 0.16, 0.45, 28)
    p = BodyPaint(L, (0.86, 0.87, 0.85), seed=305, rough=0.45, size=(512, 128))
    for x in (1.45, 2.6, 3.6, 4.5, 6.2, 8.3, 9.85):
        p.joint(x)
    for x in (2.6, 4.5, 8.3):
        p.screws(x, 16)
    p.band(2.75, 2.85, (0.15, 0.15, 0.15))
    p.band(3.15, 3.3, (0.66, 0.15, 0.12))
    for side in (60, 300, 150, 210):
        p.hatch(5.0, 5.8, side - 12, side + 12)
        p.hatch(7.0, 7.9, side - 10, side + 10, fasteners=6)
    for side in (90, 270):
        p.stencil(3.8, side, scale=1.1)
        p.stencil(6.6, side - 15)
    p.soot(10.0, 0.5)
    return 'sam_missile_b_like', [m], {
        'body': painted(p.finish(0.025)),
        'radome': plain((0.78, 0.76, 0.68), 0.25, 0.0),
        'fin': plain((0.84, 0.85, 0.83), 0.5),
        'booster': plain((0.74, 0.75, 0.73), 0.55),
        'metal': METAL, 'nozzle': NOZZLE,
    }


# ---- Air-defence missile C: cold-launched SAM ---------------------------------------------------------------

KN06 = dict(L=7.0, R=0.225)


def sam_missile_c_like():
    L, R = KN06['L'], KN06['R']
    m = Mesh()
    s, r = profile(ogive(1.35, R, tip=0.008, n=14), ([1.6, 6.82, 7.0], [R, R, R * 0.88]))
    seeker = s <= 0.95
    m.add('radome', body(L, s[seeker], r[seeker], 28, u_tex=False))
    m.add('body', body(L, s[s >= s[seeker][-1]], r[s >= s[seeker][-1]], 28))
    for a in (45, 135, 225, 315):
        m.add('fin', fin(x_of(L, 6.32), R, a, 0.6, 0.3, 0.33, 0.28, t=0.05))
        # Narrow strakes ahead of them.
        m.add('fin', fin(x_of(L, 3.2), R, a, 1.6, 1.3, 0.06, 0.3, t=0.06, points=8, steps=1))
    nozzle(m, -L / 2, R * 0.88, 0.165, 0.085, 0.3, 28)
    p = BodyPaint(L, (0.30, 0.33, 0.22), seed=307, rough=0.6)
    for x in (0.95, 1.9, 3.1, 4.9, 6.25):
        p.joint(x)
    for x in (1.9, 4.9):
        p.screws(x, 12)
    p.band(1.05, 1.12, (0.78, 0.76, 0.70))
    for side in (90, 270):
        p.hatch(2.2, 2.75, side - 20, side + 20)
        p.stencil(3.6, side - 8, colour=(0.82, 0.8, 0.72))
        p.stencil(5.4, side - 8, colour=(0.82, 0.8, 0.72))
    p.soot(6.5, 0.45)
    return 'sam_missile_c_like', [m], {
        'body': painted(p.finish(0.04)),
        'radome': plain((0.36, 0.37, 0.34), 0.3),
        'fin': plain((0.29, 0.32, 0.22), 0.62),
        'nozzle': NOZZLE, 'metal': METAL,
    }


# ---- Portable air-defence missile: shoulder-launched IR ----------------------------------------------------

SA16 = dict(L=1.67, R=0.036)


def manpads_missile_like():
    L, R = SA16['L'], SA16['R']
    m = Mesh()
    t = np.linspace(0, 1, 8)
    spike = 0.06                        # the tripod spike's tip is station 0; the dome sits behind it
    dome_s = spike + 0.022 * (1 - np.cos(t * math.pi / 2))
    dome_r = 0.022 * np.sin(t * math.pi / 2)
    m.add('seeker', body(L, dome_s, np.maximum(dome_r, 0.0), 20, u_tex=False))
    s, r = profile(([spike + 0.022, spike + 0.06, spike + 0.13, spike + 0.24, spike + 0.28],
                    [0.022, 0.026, 0.031, R * 0.98, R]), ([spike + 0.32, 1.6, 1.67], [R, R, R * 0.92]))
    m.add('body', body(L, s, r, 20))
    tip = np.array([x_of(L, 0.0), 0, 0])
    for a in (0, 120, 240):
        m.add('metal', rod(np.array([x_of(L, spike + 0.018), 0, 0]) + radial(a) * 0.02, tip, 0.0018, 5))
    # Two canards, four flip-out tail fins.
    for a in (90, 270):
        m.add('fin', fin(x_of(L, spike + 0.3), R, a, 0.055, 0.04, 0.045, 0.012, t=0.08, points=8, steps=1))
    for a in (45, 135, 225, 315):
        m.add('fin', fin(x_of(L, 1.52), R, a, 0.085, 0.085, 0.06, 0.0, t=0.04, points=8, steps=1))
    nozzle(m, -L / 2, R * 0.92, 0.025, 0.013, 0.05, 20)
    p = BodyPaint(L, (0.31, 0.35, 0.23), seed=309, rough=0.6, size=(512, 64))
    for x in (0.3, 0.52, 0.9, 1.25):
        p.joint(x, width=0.8)
    p.band(0.42, 0.47, (0.08, 0.08, 0.08))
    p.band(0.55, 0.6, YELLOW)
    p.band(1.05, 1.12, BROWN)
    p.stencil(0.75, 90, colour=(0.85, 0.83, 0.75), scale=0.8, lines=2)
    p.stencil(0.75, 270, colour=(0.85, 0.83, 0.75), scale=0.8, lines=2)
    p.soot(1.45, 0.4)
    return 'manpads_missile_like', [m], {
        'body': painted(p.finish(0.04), 1.0),
        'seeker': plain((0.12, 0.11, 0.14), 0.05, 0.2),
        'fin': plain((0.30, 0.33, 0.23), 0.6),
        'metal': METAL, 'nozzle': NOZZLE,
    }


# ---- Red air-to-air missile: active radar, lattice fins ----------------------------------------------

R77 = dict(L=3.6, R=0.1)


def grid_fin(m, x_back, r0, a_deg, span, height, depth, cells=3, thick=0.004, material='grid'):
    """A lattice fin: a frame with diagonal plates, standing out at roll angle a from radius r0,
    its depth along the axis from x_back to x_back + depth."""
    d, n = radial(a_deg), np.cross(AX, radial(a_deg))
    P = lambda u, v: d * (r0 + u) + n * v
    x0, x1 = x_back, x_back + depth
    h = height / 2
    for (u0, v0), (u1, v1) in (((0, -h), (span, -h)), ((0, h), (span, h)), ((span, -h), (span, h)), ((0, -h), (0, h))):
        m.add(material, plate(P(u0, v0), P(u1, v1), x0, x1, thick * 1.5))
    # Diagonal plates u - v = c and u + v = c, clipped to the frame.
    step = span / cells
    for sign in (1, -1):
        for k in range(-cells * 2, cells * 3):
            c = k * step / 1.0
            pts = []
            for v in (-h, h):
                u = c + sign * v
                if 0 <= u <= span:
                    pts.append((u, v))
            for u in (0.0, span):
                v = (u - c) * sign
                if -h <= v <= h:
                    pts.append((u, v))
            pts = sorted(set((round(a, 6), round(b, 6)) for a, b in pts))
            if len(pts) >= 2 and math.dist(pts[0], pts[-1]) > thick * 3:
                m.add(material, plate(P(*pts[0]), P(*pts[-1]), x0 + 0.002, x1 - 0.002, thick))
    # The hinge stub to the body.
    m.add('metal', obox(np.array([x0 + depth / 2, 0, 0]) + d * (r0 - 0.012), d * 0.016, n * 0.012, AX * depth * 0.3))


def aam_red_like():
    L, R = R77['L'], R77['R']
    m = Mesh()
    s, r = profile(ogive(0.6, R, tip=0.004, n=14), ([0.75, 3.48, 3.6], [R, R, R * 0.86]))
    seeker = s <= 0.6
    m.add('radome', body(L, s[seeker], r[seeker], 24, u_tex=False))
    m.add('body', body(L, s[s >= 0.6], r[s >= 0.6], 24))
    for a in (45, 135, 225, 315):
        m.add('fin', fin(x_of(L, 1.45), R, a, 0.62, 0.36, 0.12, 0.24, t=0.04, points=10, steps=2))
        grid_fin(m, x_of(L, 3.58), R + 0.012, a, 0.25, 0.16, 0.05)
    nozzle(m, -L / 2, R * 0.86, 0.07, 0.04, 0.12, 24)
    p = BodyPaint(L, (0.72, 0.73, 0.72), seed=311, rough=0.45)
    for x in (0.6, 0.95, 1.4, 2.15, 3.3):
        p.joint(x)
    p.screws(0.95, 12)
    p.band(0.98, 1.06, YELLOW)
    p.band(2.25, 2.33, BROWN)
    for side in (90, 270):
        p.hatch(1.15, 1.35, side - 25, side + 25, fasteners=4)
        p.stencil(1.7, side - 10)
        p.stencil(2.6, side - 10)
    p.soot(3.2, 0.45)
    return 'aam_red_like', [m], {
        'body': painted(p.finish(0.03)),
        'radome': plain((0.80, 0.80, 0.77), 0.25),
        'fin': plain((0.70, 0.71, 0.70), 0.5),
        'grid': plain((0.50, 0.51, 0.50), 0.45, 0.5, double=True),
        'metal': METAL, 'nozzle': NOZZLE,
    }


# ---- Long-range air-to-air missile: ramjet ------------------------------------------------------------------

AAM_LONG = dict(L=3.65, R=0.089)


def intake(m, L, a_deg, s0, s1, width, height):
    """A ventral ramjet intake on the body at roll angle a: a rounded box fairing from its raked
    lip at s0 fading into the body at s1, with a dark open mouth."""
    d, n = radial(a_deg), np.cross(AX, radial(a_deg))
    R = AAM_LONG['R']
    stations = np.linspace(s0, s1, 14)
    th = np.linspace(0, 2 * math.pi, 16, endpoint=False)
    rows = []
    for k, s in enumerate(stations):
        f = (s - s0) / (s1 - s0)
        h = height * (1 - f ** 2.2) + 0.004
        w = width * (1 - 0.35 * f ** 2)
        centre = np.array([x_of(L, s), 0, 0]) + d * (R - 0.01 + h / 2)
        # A rounded rectangle (superellipse) in the d-n plane.
        cu, cv = np.cos(th), np.sin(th)
        ru = np.sign(cu) * np.abs(cu) ** 0.45 * (h / 2 + 0.002)
        rv = np.sign(cv) * np.abs(cv) ** 0.45 * w / 2
        rows.append(centre + ru[:, None] * d + rv[:, None] * n)
    P = np.array(rows)
    uv = np.stack(np.meshgrid(np.linspace(0, 1, len(stations)), np.linspace(0, 1, len(th) + 1), indexing='ij'), -1)
    ctr = np.array([np.array([x_of(L, s), 0, 0]) + d * (R + height / 2) for s in stations])[:, None, :]
    m.add('fin', grid(P, uv, wrap=True, outward=lambda Q, c=ctr: Q - c))
    m.add('intake', fan(rows[0] - AX * 0.012, AX, np.zeros((len(th), 2))))


def aam_long_like():
    L, R = AAM_LONG['L'], AAM_LONG['R']
    m = Mesh()
    s, r = profile(ogive(0.5, R, tip=0.004, n=14), ([0.62, 3.52, 3.65], [R, R, R * 0.92]))
    seeker = s <= 0.5
    m.add('radome', body(L, s[seeker], r[seeker], 24, u_tex=False))
    m.add('body', body(L, s[s >= 0.5], r[s >= 0.5], 24))
    for a in (135, 225):
        intake(m, L, a, 1.55, 3.05, 0.085, 0.075)
    for a in (0, 90, 180, 270):
        m.add('fin', fin(x_of(L, 3.08), R, a, 0.52, 0.2, 0.14, 0.3, t=0.04))
    nozzle(m, -L / 2, R * 0.92, 0.07, 0.05, 0.16, 24)
    p = BodyPaint(L, (0.76, 0.77, 0.76), seed=313, rough=0.42)
    for x in (0.5, 0.9, 1.45, 2.55, 3.05):
        p.joint(x)
    p.screws(0.9, 12)
    p.band(0.93, 1.0, YELLOW)
    p.band(1.32, 1.38, BROWN)
    for side in (90, 270):
        p.hatch(1.1, 1.3, side - 30, side + 30, fasteners=4)
        p.stencil(1.75, side - 15)
        p.stencil(2.3, side - 15)
    p.soot(3.3, 0.4)
    return 'aam_long_like', [m], {
        'body': painted(p.finish(0.025)),
        'radome': plain((0.86, 0.86, 0.83), 0.22),
        'fin': plain((0.74, 0.75, 0.74), 0.45),
        'intake': plain((0.03, 0.03, 0.035), 0.9),
        'metal': METAL, 'nozzle': NOZZLE,
    }


# ---- Short-range air-to-air missile: IR -------------------------------------------------------------

IRIS = dict(L=2.94, R=0.0635)


def aam_short_like():
    L, R = IRIS['L'], IRIS['R']
    m = Mesh()
    t = np.linspace(0, 1, 9)
    dome_r = 0.045
    m.add('seeker', body(L, dome_r * (1 - np.cos(t * math.pi / 2)), dome_r * np.sin(t * math.pi / 2), 24, u_tex=False))
    s, r = profile(([dome_r, 0.1, 0.2, 0.26], [dome_r + 0.002, 0.052, 0.061, R]), ([0.32, 2.88, 2.94], [R, R, R * 0.9]))
    m.add('body', body(L, s, r, 24))
    m.add('metal', ring_face(x_of(L, dome_r), dome_r * 0.98, dome_r + 0.004, AX, 24))
    for a in (45, 135, 225, 315):
        m.add('fin', fin(x_of(L, 0.95), R, a, 1.3, 1.15, 0.035, 0.15, t=0.05, points=8, steps=1))
        m.add('fin', fin(x_of(L, 2.62), R, a, 0.26, 0.12, 0.09, 0.12, t=0.05, points=10, steps=2))
        # A thrust-vector vane in the nozzle exit.
        d, n = radial(a), np.cross(AX, radial(a))
        m.add('metal', lifting_surface([{'le': np.array([-L / 2 + 0.046, 0, 0]) + d * 0.012, 'chord': 0.04, 't': 0.12, 'n': n, 'cd': -AX},
                                        {'le': np.array([-L / 2 + 0.046, 0, 0]) + d * 0.05, 'chord': 0.038, 't': 0.12, 'n': n, 'cd': -AX}],
                                       chord_points=6, span_steps=1, root_cap=True))
    nozzle(m, -L / 2, R * 0.9, 0.05, 0.03, 0.1, 24)
    p = BodyPaint(L, (0.62, 0.64, 0.65), seed=317, rough=0.45, size=(512, 128))
    for x in (0.26, 0.6, 0.9, 1.6, 2.6):
        p.joint(x)
    p.band(0.63, 0.7, YELLOW)
    p.band(1.0, 1.06, BROWN)
    for side in (90, 270):
        p.hatch(0.36, 0.55, side - 30, side + 30, fasteners=4)
        p.stencil(1.25, side - 12)
        p.stencil(2.1, side - 12)
    p.soot(2.7, 0.4)
    return 'aam_short_like', [m], {
        'body': painted(p.finish(0.025)),
        'seeker': plain((0.16, 0.14, 0.2), 0.04, 0.3),
        'fin': plain((0.60, 0.62, 0.63), 0.45),
        'metal': METAL, 'nozzle': NOZZLE,
    }


# ---- anti-radiation missile (HARM class) ---------------------------------------------------------

ARM = dict(L=4.17, R=0.127)


def arm_like():
    L, R = ARM['L'], ARM['R']
    m = Mesh()
    s, r = profile(ogive(0.66, R, tip=0.006, n=14), ([0.8, 4.05, 4.17], [R, R, R * 0.88]))
    seeker = s <= 0.66
    m.add('radome', body(L, s[seeker], r[seeker], 24, u_tex=False))
    m.add('body', body(L, s[s >= 0.66], r[s >= 0.66], 24))
    for a in (45, 135, 225, 315):
        d = radial(a)
        n = np.cross(AX, d)
        root = np.array([x_of(L, 1.5), 0, 0]) + d * (R - 0.02)
        kink = np.array([x_of(L, 1.98), 0, 0]) + d * (R + 0.17)
        tip = np.array([x_of(L, 2.22), 0, 0]) + d * (R + 0.433)
        m.add('fin', lifting_surface([{'le': root, 'chord': 0.86, 't': 0.035, 'n': n, 'cd': -AX},
                                      {'le': kink, 'chord': 0.38, 't': 0.035, 'n': n, 'cd': -AX},
                                      {'le': tip, 'chord': 0.13, 't': 0.03, 'n': n, 'cd': -AX}],
                                     chord_points=12, span_steps=2))
        m.add('fin', fin(x_of(L, 3.74), R, a, 0.38, 0.16, 0.19, 0.17, t=0.045))
    nozzle(m, -L / 2, R * 0.88, 0.09, 0.05, 0.16, 24)
    p = BodyPaint(L, (0.66, 0.67, 0.67), seed=319, rough=0.45)
    for x in (0.66, 1.05, 1.45, 2.45, 3.7):
        p.joint(x)
    p.screws(1.05, 12)
    p.screws(2.45, 12)
    p.band(1.1, 1.18, YELLOW)
    p.band(2.52, 2.6, BROWN)
    for side in (90, 270):
        p.hatch(0.75, 0.98, side - 30, side + 30, fasteners=4)
        p.stencil(1.75, side - 12)
        p.stencil(3.0, side - 12)
    p.soot(3.85, 0.4)
    return 'arm_like', [m], {
        'body': painted(p.finish(0.025)),
        'radome': plain((0.82, 0.81, 0.77), 0.25),
        'fin': plain((0.64, 0.65, 0.65), 0.45),
        'metal': METAL, 'nozzle': NOZZLE,
    }


# ---- Guided bomb: 500-lb class body with a wing kit -------------------------------------------------------

GUIDED_BOMB = dict(L=2.25, R=0.1365, span=2.6)


def guided_bomb_like():
    L, R = GUIDED_BOMB['L'], GUIDED_BOMB['R']
    m = Mesh()
    t = np.linspace(0, 1, 6)
    m.add('metal', body(L, 0.05 * t, 0.012 + 0.018 * np.sqrt(t), 12, u_tex=False))   # the nose fuze
    s, r = profile(([0.05, 0.12], [0.03, 0.045]),
                   (0.12 + np.linspace(0, 0.5, 12), 0.045 + (R - 0.045) * np.sin(np.linspace(0, 1, 12) * math.pi / 2)),
                   ([0.66, 1.25], [R, R]),
                   (1.25 + np.linspace(0, 0.68, 10), R - (R - 0.088) * np.linspace(0, 1, 10) ** 1.3),
                   ([1.95, 2.25], [0.086, 0.062]))
    m.add('body', body(L, s, r, 28))
    m.add('kit', disc(-L / 2, 0.062, (-1, 0, 0), 20))
    # The tail guidance kit: four fins (x).
    for a in (45, 135, 225, 315):
        m.add('kit', fin(x_of(L, 1.86), 0.09, a, 0.36, 0.24, 0.18, 0.1, t=0.05))
    # The wing kit: a saddle on top and two pairs of wings meeting at the tips (diamond back).
    top = R
    m.add('kit', obox((x_of(L, 0.98), top + 0.025, 0), AX * 0.42, np.array([0, 0.03, 0]), np.array([0, 0, 0.075])))
    for sx in (0.62, 1.38):
        m.add('metal', obox((x_of(L, sx), top + 0.005, 0), AX * 0.03, np.array([0, 0.02, 0]), np.array([0, 0, R * 0.95])))
    span = GUIDED_BOMB['span'] / 2
    up = np.array([0, 1.0, 0])
    for side in (1, -1):
        tip_le = np.array([x_of(L, 1.06), top + 0.072, side * span])
        front = [{'le': np.array([x_of(L, 0.66), top + 0.062, side * 0.05]), 'chord': 0.12, 't': 0.1, 'n': up, 'cd': -AX},
                 {'le': tip_le, 'chord': 0.09, 't': 0.08, 'n': up, 'cd': -AX}]
        rear = [{'le': np.array([x_of(L, 1.34), top + 0.082, side * 0.05]), 'chord': 0.12, 't': 0.1, 'n': up, 'cd': -AX},
                {'le': tip_le + np.array([0, 0.01, 0]), 'chord': 0.09, 't': 0.08, 'n': up, 'cd': -AX}]
        m.add('wing', lifting_surface(front, chord_points=10, span_steps=4, root_cap=True))
        m.add('wing', lifting_surface(rear, chord_points=10, span_steps=4, root_cap=True))
    # Suspension lugs.
    for sx in (0.8, 1.15):
        m.add('metal', lathe([0, 0.03], [0.012, 0.012], origin=(x_of(L, sx), top + 0.05, 0.11), axis=(0, 1, 0),
                             up=(1, 0, 0), segments=8))
    p = BodyPaint(L, (0.29, 0.31, 0.21), seed=321, rough=0.6, size=(512, 128))
    p.band(0.13, 0.19, YELLOW)
    for x in (0.62, 1.25, 1.95):
        p.joint(x, width=1.1)
    p.band(1.95, L + 0.1, (0.36, 0.38, 0.33), rough=0.5)     # the tail kit's grey-olive
    for side in (90, 270):
        p.stencil(0.85, side - 15, colour=(0.85, 0.8, 0.6), lines=3)
        p.stencil(1.4, side - 10, colour=(0.85, 0.8, 0.6), lines=2)
    p.hatch(2.0, 2.15, 80, 100, fasteners=3)
    return 'guided_bomb_like', [m], {
        'body': painted(p.finish(0.05, 0.03)),
        'kit': plain((0.36, 0.38, 0.33), 0.5),
        'wing': plain((0.48, 0.50, 0.48), 0.45),
        'metal': plain((0.38, 0.38, 0.37), 0.45, 0.6),
    }


# ---- Standoff missile: low-observable cruise missile ---------------------------------------------------

CHEON = dict(L=5.1, W=0.98, H=0.36, span=2.06)
# Stations aft of the nose: half widths of the top and bottom edges, top and bottom heights.
CHEON_SECTION = table([
    ('s', 'wt', 'wb', 'yt', 'yb'),
    (0.00, 0.020, 0.030, -0.150, -0.180),
    (0.15, 0.090, 0.170, -0.060, -0.180),
    (0.45, 0.190, 0.330, 0.060, -0.180),
    (0.95, 0.290, 0.470, 0.160, -0.180),
    (1.40, 0.310, 0.490, 0.180, -0.180),
    (4.20, 0.310, 0.490, 0.180, -0.180),
    (4.75, 0.250, 0.400, 0.150, -0.160),
    (5.10, 0.170, 0.270, 0.110, -0.120),
])
CHINE = 0.36        # section parameter of the chine (the top and sides run 0..CHINE)


def cheon_section(x, s):
    L = CHEON['L']
    k = {name: float(f(L / 2 - x)) for name, f in CHEON_SECTION.items()}
    wt, wb, yt, yb = k['wt'], k['wb'], k['yt'], k['yb']
    rc = min(0.07, 0.4 * (yt - yb), 0.45 * wt)
    # The starboard half: top centre to the rounded top edge, down the side to the chine ...
    arc = np.linspace(0, math.pi / 2, 10)
    top = np.stack([np.linspace(0, wt - rc, 8), np.full(8, yt)], 1)
    corner = np.stack([wt - rc + rc * np.sin(arc), yt - rc + rc * np.cos(arc)], 1)
    start = corner[-1]
    flank = np.stack([np.linspace(start[0], wb, 10), np.linspace(start[1], yb, 10)], 1)
    upper = np.vstack([top, corner[1:], flank[1:]])
    lower = np.stack([np.linspace(wb, 0, 10), np.full(10, yb)], 1)

    def along(path, f):
        seg = np.r_[0, np.cumsum(np.linalg.norm(np.diff(path, axis=0), axis=1))]
        q = f * seg[-1]
        return np.interp(q, seg, path[:, 0]), np.interp(q, seg, path[:, 1])
    s = np.asarray(s, float)
    a = np.abs(s)
    z = np.empty_like(a)
    y = np.empty_like(a)
    up = a <= CHINE
    z[up], y[up] = along(upper, a[up] / CHINE)
    z[~up], y[~up] = along(lower, (a[~up] - CHINE) / (0.5 - CHINE))
    return y, np.sign(s + 1e-12) * z


def standoff_missile_like():
    L = CHEON['L']
    m = Mesh()
    xs = x_of(L, np.r_[np.linspace(0, 0.5, 10) ** 1.0, np.linspace(0.6, 4.6, 14), np.linspace(4.7, 5.1, 5)])[::-1]
    m.add('body', loft(xs, cheon_section, [(-CHINE, CHINE, 40), (CHINE, 1 - CHINE, 10)], length=L, u0=-L / 2))
    # Nose and tail caps.
    for x, normal in ((xs[-1], AX), (xs[0], -AX)):
        y, z = cheon_section(x, np.linspace(-0.5, 0.5, 40, endpoint=False))
        loop = np.stack([np.full(len(y), x), y, z], 1)
        m.add('body_plain', fan(loop, normal, np.zeros((len(loop), 2))))
    # The turbojet exhaust in the tail cap.
    nozzle(m, -L / 2 + 0.002, 0.13, 0.1, 0.06, 0.25, 20, centre=(0.0, -0.01, 0.0))
    # Pop-out wings from the top, swept back.
    up = np.array([0, 1.0, 0])
    for side in (1, -1):
        root = np.array([x_of(L, 2.0), 0.168, side * 0.2])
        tip = np.array([x_of(L, 2.0) - (1.03 - 0.2) * math.tan(26 * DEG), 0.176, side * CHEON['span'] / 2])
        m.add('wing', lifting_surface([{'le': root, 'chord': 0.62, 't': 0.06, 'n': up, 'cd': -AX},
                                       {'le': tip, 'chord': 0.32, 't': 0.05, 'n': up, 'cd': -AX}],
                                      chord_points=12, span_steps=4, root_cap=True))
        # The wing's pivot fairing.
        m.add('body_plain', obox((x_of(L, 2.35), 0.175, side * 0.12), AX * 0.32, np.array([0, 0.012, 0]),
                                 np.array([0, 0, 0.1])))
    # The X tail on the rear corners.
    for a in (45, 135, 225, 315):
        d = radial(a)
        y, z = cheon_section(x_of(L, 4.6), np.linspace(-0.5, 0.5, 80, endpoint=False))
        reach = float(np.max(y * d[1] + z * d[2]))
        m.add('wing', fin(x_of(L, 4.42), reach, a, 0.56, 0.26, 0.3, 0.26, t=0.05, sink=0.03))
    # The flush intake underneath: a dark mouth with a lip.
    yb = -0.18
    m.add('intake', obox((x_of(L, 3.25), yb - 0.004, 0), AX * 0.22, np.array([0, 0.004, 0]), np.array([0, 0, 0.11])))
    m.add('body_plain', obox((x_of(L, 3.03), yb - 0.008, 0), AX * 0.02, np.array([0, 0.008, 0]), np.array([0, 0, 0.125])))
    # A data-link blade and a small window for the seeker under the nose.
    m.add('metal', obox((x_of(L, 1.2), 0.2, 0), AX * 0.07, np.array([0, 0.03, 0]), np.array([0, 0, 0.004])))
    m.add('seeker', obox((x_of(L, 0.55), -0.181, 0), AX * 0.1, np.array([0, 0.003, 0]), np.array([0, 0, 0.07])))
    # Paint: v = 0.5 + s round the section (0.5 on top), u from the tail.
    base = (0.31, 0.33, 0.34)
    p = Paint(512, 256, base, roughness=0.6, seed=323, wrap_y=True)
    X = lambda s: (L - s) / L * p.w
    V = lambda q: (0.5 + q) * p.h
    dark = tuple(np.asarray(base) * 0.78)
    for s in (0.5, 1.4, 2.0, 2.75, 3.6, 4.4):
        p.line([(X(s), -8), (X(s), p.h + 8)], width=1.0, depth=1.1)
    for q in (CHINE, -CHINE):
        p.line([(X(0.2), V(q)), (X(5.0), V(q))], width=1.4, depth=0.6, color=dark, alpha=0.5)
    p.rect(X(0.45), -8, X(0.0), p.h + 8, feather=2, color=dark, rough=0.7)        # the nose's RAM cap
    for q in (0.1, -0.1, 0.2, -0.2):
        p.panel(X(1.6), V(q - 0.04), X(1.95), V(q + 0.04), radius=2.5, fasteners=5)
        p.panel(X(3.7), V(q - 0.04), X(4.2), V(q + 0.04), radius=2.5, fasteners=5)
    p.sawtooth(X(2.9), V(0.47), X(3.6), V(0.47), 4, 4, width=0.9)
    rng = np.random.default_rng(329)
    for q in (0.22, -0.22):
        for s in (1.1, 2.9, 4.0):
            x, y = X(s), V(q)
            for k in range(int(rng.integers(1, 3))):
                p.rect(x, y + 3.4 * k, x + rng.uniform(10, 24), y + 3.4 * k + 1.6, feather=0.6, alpha=0.5,
                       color=(0.14, 0.14, 0.15))
    p.mottle(0.03, 50, 3, rough=0.05)
    p.streaks(0.03, length=80, width=5)
    soot = np.clip((X(4.6) - np.arange(p.w)[None, :]) / X(4.6), 0, 1) ** 1.5
    p.color *= (1 - 0.35 * soot)[..., None]
    return 'standoff_missile_like', [m], {
        'body': painted(p, 1.2),
        'body_plain': plain(base, 0.6),
        'wing': plain(tuple(np.asarray(base) * 0.96), 0.6),
        'intake': plain((0.03, 0.03, 0.035), 0.9),
        'seeker': plain((0.05, 0.06, 0.08), 0.05, 0.2),
        'metal': METAL, 'nozzle': NOZZLE,
    }


# ---- LAH weapons (MissionSim): an anti-tank missile and a 70 mm rocket --------------------

def faceted(L, s, r, facets, start_deg=0.0):
    """A turned shape made of flat facets (an imaging seeker's window): each panel has its own normal."""
    xs = x_of(L, np.asarray(s, float))
    r = np.asarray(r, float)
    th = np.radians(start_deg) + np.linspace(0, 2 * math.pi, facets + 1)
    parts = []
    for k in range(facets):
        a0, a1 = th[k], th[k + 1]
        mid = np.array([0.0, math.cos((a0 + a1) / 2), math.sin((a0 + a1) / 2)])
        for i in range(len(xs) - 1):
            def at(j, a):
                return np.array([xs[j], r[j] * math.cos(a), r[j] * math.sin(a)])
            P = np.array([at(i, a0), at(i, a1), at(i + 1, a1), at(i + 1, a0)])
            N = np.cross(P[2] - P[0], P[3] - P[1])
            if np.linalg.norm(N) < 1e-12:
                continue
            N = unit(N)
            if float(np.dot(N, mid + AX * 0.2)) < 0:
                N = -N
            parts.append(Surface(P, np.broadcast_to(N, (4, 3)), np.zeros((4, 2)), [[0, 1, 2], [0, 2, 3]]))
    return parts


ATGM = dict(L=1.85, R=0.075)


def atgm_like():
    L, R = ATGM['L'], ATGM['R']
    m = Mesh()
    # The imaging infrared seeker: a flat octagonal window ahead of faceted panels, in a bezel.
    ss, rr = [0.0, 0.035, 0.09, 0.15], [0.03, 0.05, 0.066, R * 0.97]
    m.add('seeker', faceted(L, ss, rr, 8, start_deg=22.5))
    th = np.radians(22.5) + np.linspace(0, 2 * math.pi, 8, endpoint=False)
    window = np.stack([np.full(8, x_of(L, 0.0)), 0.03 * np.cos(th), 0.03 * np.sin(th)], 1)
    m.add('seeker', fan(window, AX, np.zeros((8, 2))))
    m.add('metal', lathe(x_of(L, np.array([0.17, 0.15])), [R * 1.005, R * 0.97], segments=24))
    s, r = profile(([0.17, 0.2, 1.78, 1.85], [R, R, R, R * 0.88]))
    m.add('body', body(L, s, r, 24))
    for a in (45, 135, 225, 315):
        m.add('fin', fin(x_of(L, 0.78), R, a, 0.3, 0.12, 0.085, 0.17, t=0.05, points=10, steps=2))
        m.add('fin', fin(x_of(L, 1.6), R, a, 0.2, 0.11, 0.1, 0.08, t=0.06, points=10, steps=2))
    # Launch lugs on top.
    for sx in (0.62, 1.32):
        m.add('metal', obox((x_of(L, sx), R + 0.008, 0), AX * 0.025, np.array([0, 0.01, 0]), np.array([0, 0, 0.012])))
    nozzle(m, -L / 2, R * 0.88, 0.05, 0.028, 0.1, 24)
    p = BodyPaint(L, (0.24, 0.29, 0.21), seed=331, rough=0.58)
    for x in (0.2, 0.45, 0.72, 1.12, 1.55):
        p.joint(x)
    p.screws(0.45, 10)
    p.screws(1.12, 10)
    p.band(0.24, 0.29, YELLOW)
    p.band(1.17, 1.23, BROWN)
    for side in (90, 270):
        p.hatch(0.5, 0.66, side - 30, side + 30, fasteners=4)
        p.stencil(0.85, side - 12, colour=(0.85, 0.82, 0.7), lines=2)
        p.stencil(1.3, side - 12, colour=(0.85, 0.82, 0.7), lines=2)
    p.soot(1.7, 0.45)
    return 'atgm_like', [m], {
        'body': painted(p.finish(0.035)),
        'seeker': plain((0.07, 0.08, 0.11), 0.04, 0.35),
        'fin': plain((0.23, 0.28, 0.2), 0.6),
        'metal': METAL, 'nozzle': NOZZLE,
    }


ROCKET70 = dict(L=1.4, R=0.035)


def wraparound_fin(x_le, chord, R, a_deg, span, bend=0.45, nu=6, nc=4):
    """A deployed wrap-around fin: a thin sheet hinged at the body, curving the way it lay folded."""
    d, n = radial(a_deg), np.cross(AX, radial(a_deg))
    u = np.linspace(0, 1, nu)
    xs = x_le - chord * np.linspace(0, 1, nc)
    P = np.array([[np.array([x, 0, 0]) + d * (R - 0.002 + span * q) + n * (bend * span * q * q) for q in u] for x in xs])
    UV = np.stack(np.meshgrid(np.linspace(0, 1, nc), np.linspace(0, 1, nu), indexing='ij'), -1)
    return grid(P, UV)


def rocket70_like():
    L, R = ROCKET70['L'], ROCKET70['R']
    m = Mesh()
    t = np.linspace(0, 1, 6)
    m.add('metal', body(L, 0.05 * t, 0.004 + 0.008 * np.sqrt(t), 12, u_tex=False))     # the point-detonating fuze
    ws = 0.05 + 0.37 * np.linspace(0, 1, 12) ** 1.3
    rho = (R ** 2 + 0.37 ** 2) / (2 * R)
    wr = np.maximum(np.sqrt(np.maximum(rho ** 2 - (0.42 - ws) ** 2, 0)) + R - rho, 0.012)
    s, r = profile((ws, wr), ([0.44, 1.37, 1.4], [R, R, R * 0.95]))
    m.add('body', body(L, s, r, 20))
    m.add('metal', lathe(x_of(L, np.array([0.445, 0.425])), [R * 1.02, R * 1.02], segments=20))   # the joint ring
    for a in (45, 135, 225, 315):
        m.add('fin', wraparound_fin(x_of(L, 1.31), 0.075, R, a, 0.055))
        d = radial(a)
        m.add('metal', obox(np.array([x_of(L, 1.35), 0, 0]) + d * R, AX * 0.03, d * 0.004, np.cross(AX, d) * 0.008))
    nozzle(m, -L / 2, R * 0.95, 0.027, 0.015, 0.06, 20)
    p = BodyPaint(L, (0.53, 0.53, 0.50), seed=333, rough=0.5)
    p.band(0.0, 0.43, (0.30, 0.31, 0.21), rough=0.6)          # the warhead in olive drab
    p.band(0.3, 0.335, YELLOW)
    p.band(0.52, 0.555, BROWN)
    for x in (0.43, 1.3):
        p.joint(x)
    for side in (90, 270):
        p.stencil(0.75, side - 10, lines=3)
        p.stencil(0.2, side - 8, colour=(0.85, 0.82, 0.7), lines=1, scale=0.8)
    p.soot(1.3, 0.5)
    return 'rocket70_like', [m], {
        'body': painted(p.finish(0.03)),
        'fin': plain((0.45, 0.45, 0.43), 0.45, 0.4, double=True),
        'metal': METAL, 'nozzle': NOZZLE,
    }


# ---- writing ---------------------------------------------------------------------------------

def build_glb(build, L):
    name, meshes, materials = build()
    g = Gltf(f'AeroDT {Path(TOOL).name}')
    root = g.root(name)
    for k, m in enumerate(meshes):
        # Drop parts added as None (a helper that adds nothing returns None).
        for key in list(m.by_material):
            m.by_material[key] = [s for s in m.by_material[key] if s is not None]
        g.mesh(name if k == 0 else f'{name}_{k}', m, materials, parent=root)
    raw = g.bytes()
    lo, hi = recentre_x(meshes, L)
    triangles = sum(len(I) for m in meshes for *_, I in m.primitives())
    return raw, {'triangles': int(triangles),
                 'extent': {'x': round(float(hi[0] - lo[0]), 4), 'y': round(float(hi[1] - lo[1]), 4),
                            'z': round(float(hi[2] - lo[2]), 4)},
                 'bounds': {'min': [round(float(v), 4) for v in lo], 'max': [round(float(v), 4) for v in hi]},
                 'materials': len(g.doc['materials']), 'images': len(g.doc.get('images', []))}


# Overall figures the map reads (asset.json display): length, body diameter (the widest cross
# dimension for the flat standoff missile), span across the fins or wings, where the nozzle exit (or the tail
# end of an unpowered weapon) is, and what pushes it.
SPECS = {
    'sam_missile_a_like': dict(build=sam_missile_a_like, title='방공 미사일 A형', length=6.09, diameter=0.552,
                             span=1.79, nozzle=-3.045, motor='rocket',
                             note=('A two-stage command-guided surface-to-air missile of a fictional short-range class: a 0.552 m '
                                   'olive booster with four large trapezoidal fins (x), an interstage skirt, a white '
                                   '0.375 m sustainer with four clipped-delta wings and four nose canards (+), '
                                   'launch shoes, joints, hatches and stencils, a sooty nozzle.')),
    'sam_missile_b_like': dict(build=sam_missile_b_like, title='장거리 방공 미사일 B형', length=10.72, diameter=0.86,
                             span=2.86, nozzle=-5.36, motor='rocket',
                             note=('A long-range surface-to-air missile of a fictional long-range class: a 0.86 m white body with '
                                   'a dielectric radome, four long low-aspect delta wings and tail controls (+), four '
                                   'strap-on boosters with nose cones and nozzles between them (x).')),
    'sam_missile_c_like': dict(build=sam_missile_c_like, title='방공 미사일 C형', length=7.0, diameter=0.45,
                              span=1.09, nozzle=-3.5, motor='rocket',
                              note=('A slender 0.45 m cold-launched surface-to-air missile in olive: an ogive radome, '
                                    'four narrow strakes and four cruciform tail fins (x).')),
    'manpads_missile_like': dict(build=manpads_missile_like, title='휴대용 방공 미사일', length=1.67, diameter=0.072,
                              span=0.19, nozzle=-0.835, motor='rocket',
                              note=('A 72 mm shoulder-launched infrared missile: a dark IR dome behind a tripod '
                                    'spike, two canards, four flip-out tail fins, black, yellow and brown bands.')),
    'aam_red_like': dict(build=aam_red_like, title='적 공대공 미사일', length=3.6, diameter=0.2, span=0.72, nozzle=-1.8,
                     motor='rocket',
                     note=('A 0.2 m active-radar air-to-air missile: an ogive radome, four small strakes and four '
                           'lattice (grid) tail fins on hinge stubs (x), yellow and brown bands.')),
    'aam_long_like': dict(build=aam_long_like, title='장거리 공대공 미사일', length=3.65, diameter=0.178,
                        span=0.46, nozzle=-1.825, motor='ramjet',
                        note=('A 0.178 m ramjet air-to-air missile: an ogive radome, two ventral intakes faired '
                              'into the body with dark open mouths, four tail fins (+), yellow and brown bands.')),
    'aam_short_like': dict(build=aam_short_like, title='단거리 공대공 미사일', length=2.94, diameter=0.127,
                        span=0.31, nozzle=-1.47, motor='rocket',
                        note=('A 0.127 m infrared air-to-air missile: a dark hemispherical dome with its bezel, '
                              'four long thin strakes, four small tail fins and four thrust-vector vanes in the '
                              'nozzle exit (x).')),
    'arm_like': dict(build=arm_like, title='대레이더 미사일 (ARM)', length=4.17, diameter=0.254, span=1.12,
                     nozzle=-2.085, motor='rocket',
                     note=('A 0.254 m anti-radiation missile of the HARM class: an off-white radome, four '
                           'double-delta mid-body wings and four tail fins (x), yellow and brown bands.')),
    'guided_bomb_like': dict(build=guided_bomb_like, title='유도폭탄', length=2.25, diameter=0.273, span=2.6,
                      nozzle=-1.125, motor='none',
                      note=('A 500-lb-class low-drag bomb body in olive drab with a yellow nose band and fuze, a '
                            'tail guidance kit with four fins (x) and a saddle wing kit whose two pairs of wings '
                            'meet at the tips (diamond back, deployed, 2.6 m span), lugs and straps.')),
    'standoff_missile_like': dict(build=standoff_missile_like, title='원거리 공대지 미사일', length=5.1, diameter=0.98,
                            span=2.06, nozzle=-2.55, motor='turbojet', height=0.36,
                            note=('A low-observable cruise missile: a flat-bottomed body with sharp chines and a '
                                  'rounded top (0.98 m wide, 0.36 m high), a darker radar-absorbent nose cap, '
                                  'pop-out wings swept 26 degrees from the top, an X tail on the rear corners, a '
                                  'flush ventral intake and a round turbojet exhaust in the tail cap.')),
    'atgm_like': dict(build=atgm_like, title='공대지 대전차 미사일', length=1.85, diameter=0.15, span=0.35,
                      nozzle=-0.925, motor='rocket',
                      note=('A 0.15 m air-to-ground anti-tank missile for the LAH: a glossy '
                            'faceted imaging-infrared seeker with a flat octagonal window in a bezel, four small '
                            'mid-body wings and four tail control fins (x), launch lugs, a dark green body with '
                            'yellow and brown bands, a sooty nozzle.')),
    'rocket70_like': dict(build=rocket70_like, title='70mm 공대지 로켓 (2.75인치)', length=1.4, diameter=0.07,
                          span=0.19, nozzle=-0.7, motor='rocket',
                          note=('A 2.75-inch (70 mm) folding-fin rocket: a pointed olive-drab warhead with a yellow '
                                'band and a point-detonating fuze, a grey motor tube with a brown band, four '
                                'wrap-around tail fins deployed on their hinges, a sooty nozzle.')),
}
ORDER = tuple(SPECS)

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
    display = {'reference_extent_m': spec['length'], 'forward_axis': '+X', 'up_axis': '+Y',
               'right_axis': '+Z (starboard)', 'origin': 'body centre',
               'origin_detail': 'on the body axis at the middle of the body length: the nose at +length/2, '
                                'the nozzle exit (or the tail end) at -length/2',
               'scale_basis': 'metres, plausible public overall dimensions of the type',
               'length_m': spec['length'], 'diameter_m': spec['diameter'], 'span_m': spec['span'],
               'nozzle_x_m': spec['nozzle'], 'motor': spec['motor'],
               'extent': {'length_x': extent['x'], 'height_y': extent['y'], 'span_z': extent['z']},
               'note': spec['note']}
    if 'height' in spec:
        display['height_m'] = spec['height']
    return {
        'title': spec['title'],
        'source': {'provider': 'aerodt', 'url': '', 'original_file': None,
                   'note': f'Procedural model generated by {TOOL}'},
        'rights': {'label': 'AeroDT own work', 'credit': 'AeroDT procedural model', 'url': '',
                   'public_export': True,
                   'note': 'Generated in this repository; a generic look-alike, no third-party geometry or texture.'},
        'representation': 'mission_visualization',
        'aliases': [],
        'display': display,
        'conversion': {'operation': 'procedural_build', 'tool': TOOL,
                       'note': 'Written by the tool from its constants; running it again writes the same bytes. '
                               'PBR metallic-roughness materials; the body carries base colour, normal and '
                               'occlusion-roughness-metallic images painted by the tool.'},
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
        spec = SPECS[asset_id]
        raw, figures = build_glb(spec['build'], spec['length'])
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
