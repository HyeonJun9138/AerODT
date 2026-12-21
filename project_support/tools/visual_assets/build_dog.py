"""Build the vertiport's companion dog: a small dog that walks on a leash beside a passenger.

A Shiba-like small dog, red coat with the cream underside such dogs have (muzzle, cheeks, throat, chest, belly,
the inside of the legs and the underside of a tail curled over the back), erect ears, dark almond eyes with a
highlight, a black nose, a mouth whose corners turn up, and a collar for the leash. It is made here, by the same
means as the people (build_people.py): a body lofted from written dimensions (shoulder height 0.38 m, 0.60 m from
nose to rump), skinned to 29 joints, moved by clips that are worked out rather than drawn:
  walk  a lateral-sequence walk (footfalls LH, LF, RH, RF), one cycle of a stride that, at the schedule's walking
        speed of 1.15 m/s, is the dog's own (0.46 m in 0.40 s). Each paw is placed by inverse kinematics on a track
        that goes back under the body at that speed, so a paw on the ground stays where it is on the ground. The
        shoulder blade swings with the foreleg, the pastern straightens when a leg reaches, and the back sways;
  idle  standing, breathing, the head turning to look about and once tilting, an ear twitching, the tail wagging;
  sit   sitting on its haunches, the forelegs straight, the head up, breathing.
Every clip moves every joint, so changing clip never leaves a limb where the last clip put it.

The file keeps the conventions the page draws people by: +Y up, facing +Z, paws at y = 0, metres; one mesh with
vertex colours (the shade of the body's own folds baked in), one texture for the face, and a soft dark disc
under the body, the shade it leaves on the ground. The head is lit as a smooth form tipped toward the sky (as a
person's face is), so that the face is not dark from the eyes down.

    python project_support/tools/visual_assets/build_dog.py [--library <dir>] [--preview <dir>]

A representative animal for a display; no particular dog.
"""
from __future__ import annotations

import argparse
import hashlib
import io
import json
import math
import struct
from pathlib import Path

import numpy as np
from PIL import Image

ROOT = Path(__file__).resolve().parents[3]
LIBRARY = ROOT / 'digital_twin/model_library/visual_assets'
CATEGORY = 'people/civilian'
ASSET_ID = 'aerodt_dog_01'
TITLE = 'AeroDT companion dog'
TOOL = 'project_support/tools/visual_assets/build_dog.py'
VERSION = 'aerodt_dog_20261123_r1'
WALK_MPS = 1.15                       # the schedule's walking speed (passenger_boarding.py), as build_people.py
TEXTURE = (512, 512)                  # rows 0 .. HEAD_V[1]: the head unwrapped; below: white, for vertex-coloured parts
HEAD_V = (0.004, 0.860)
WHITE_UV = (0.5, 0.96)
# What the display lights a model with (build_people.AMBIENT / SUNLIGHT, measured in the dashboard 2026-11-23).
AMBIENT, SUNLIGHT = 0.354, 0.64

# The coat (sRGB): a red Shiba's red, a little darker along the back, and its cream.
COAT = '#c47b40'
COAT_DARK = '#9e5c2c'
CREAM = '#f0e6d4'
INNER_EAR = '#f2dbc6'
NOSE = '#1c1817'
COLLAR = '#2f6496'


# ---- small maths (as build_people.py) ----------------------------------------------------------------------------

def srgb(hex_colour):
    """Linear RGB of '#rrggbb'."""
    c = np.array([int(hex_colour[i:i + 2], 16) for i in (1, 3, 5)]) / 255.0
    return np.where(c <= 0.04045, c / 12.92, ((c + 0.055) / 1.055) ** 2.4)


def rgb8(hex_colour):
    return np.array([int(hex_colour[i:i + 2], 16) for i in (1, 3, 5)], float) / 255.0


def rot(axis, degrees):
    a = math.radians(degrees)
    c, s = math.cos(a), math.sin(a)
    if axis == 'x':
        return np.array([[1, 0, 0], [0, c, -s], [0, s, c]])
    if axis == 'y':
        return np.array([[c, 0, s], [0, 1, 0], [-s, 0, c]])
    return np.array([[c, -s, 0], [s, c, 0], [0, 0, 1]])


def quaternion(m):
    """Unit quaternion (x, y, z, w) of a rotation matrix."""
    t = m[0, 0] + m[1, 1] + m[2, 2]
    if t > 0:
        s = math.sqrt(t + 1.0) * 2
        q = [(m[2, 1] - m[1, 2]) / s, (m[0, 2] - m[2, 0]) / s, (m[1, 0] - m[0, 1]) / s, 0.25 * s]
    elif m[0, 0] > m[1, 1] and m[0, 0] > m[2, 2]:
        s = math.sqrt(1.0 + m[0, 0] - m[1, 1] - m[2, 2]) * 2
        q = [0.25 * s, (m[0, 1] + m[1, 0]) / s, (m[0, 2] + m[2, 0]) / s, (m[2, 1] - m[1, 2]) / s]
    elif m[1, 1] > m[2, 2]:
        s = math.sqrt(1.0 + m[1, 1] - m[0, 0] - m[2, 2]) * 2
        q = [(m[0, 1] + m[1, 0]) / s, 0.25 * s, (m[1, 2] + m[2, 1]) / s, (m[0, 2] - m[2, 0]) / s]
    else:
        s = math.sqrt(1.0 + m[2, 2] - m[0, 0] - m[1, 1]) * 2
        q = [(m[0, 2] + m[2, 0]) / s, (m[1, 2] + m[2, 1]) / s, 0.25 * s, (m[1, 0] - m[0, 1]) / s]
    q = np.array(q)
    return q / np.linalg.norm(q)


def smooth(a, b, x):
    t = np.clip((np.asarray(x, float) - a) / (b - a), 0.0, 1.0)
    out = t * t * (3 - 2 * t)
    return float(out) if np.ndim(out) == 0 else out


def blend(*pairs):
    total = sum(w for _, w in pairs)
    return {name: w / total for name, w in pairs if w > 0}


def unit(v):
    v = np.asarray(v, float)
    return v / np.linalg.norm(v)


def sgnpow(v, e):
    return np.sign(v) * np.abs(v) ** e


def catmull_rom(keys, s):
    """Rows of `keys` (K x F) along a Catmull-Rom curve at continuous key index `s` (any shape)."""
    keys = np.asarray(keys, float)
    s = np.clip(np.asarray(s, float), 0, len(keys) - 1)
    i = np.minimum(np.floor(s).astype(int), len(keys) - 2)
    u = (s - i)[..., None]
    p0, p1, p2, p3 = (keys[np.clip(i + k, 0, len(keys) - 1)] for k in (-1, 0, 1, 2))
    return 0.5 * (2 * p1 + (-p0 + p2) * u + (2 * p0 - 5 * p1 + 4 * p2 - p3) * u * u + (-p0 + 3 * p1 - 3 * p2 + p3) * u ** 3)


def bump(t, centre, width):
    """A smooth periodic bump (period 1) at `centre`."""
    d = (t - centre + 0.5) % 1.0 - 0.5
    return math.exp(-(d / width) ** 2)


# ---- the skeleton (bind pose, metres; +X is the dog's left, +Z forward) -------------------------------------------
TAIL_KNOTS = np.array([(0.000, 0.352, -0.212), (0.000, 0.398, -0.248), (0.004, 0.452, -0.250), (0.012, 0.484, -0.214),
                       (0.024, 0.476, -0.166), (0.036, 0.444, -0.142), (0.046, 0.414, -0.150)])
TAIL_CURL = np.array([0.020, 0.428, -0.200])          # the middle of the curl (the tail's cream underside faces away)


def tail_curve(n=200):
    s = np.linspace(0, len(TAIL_KNOTS) - 1, n)
    points = catmull_rom(TAIL_KNOTS, s)
    length = np.r_[0, np.cumsum(np.linalg.norm(np.diff(points, axis=0), axis=1))]
    return points, length / length[-1]


def _tail_at(fraction):
    points, f = tail_curve()
    return tuple(float(np.interp(fraction, f, points[:, k])) for k in range(3))


JOINTS = {'root': (None, (0.0, 0.0, 0.0)), 'pelvis': ('root', (0.0, 0.335, -0.150)), 'spine': ('pelvis', (0.0, 0.345, -0.040)),
          'chest': ('spine', (0.0, 0.335, 0.075)), 'neck': ('chest', (0.0, 0.375, 0.150)), 'head': ('neck', (0.0, 0.447, 0.228)),
          'ear_l': ('head', (0.031, 0.495, 0.212)), 'ear_r': ('head', (-0.031, 0.495, 0.212)),
          'tail_1': ('pelvis', tuple(TAIL_KNOTS[0])), 'tail_2': ('tail_1', _tail_at(0.40)), 'tail_3': ('tail_2', _tail_at(0.72))}
FORE_X, HIND_X = 0.062, 0.056
LEGS = {  # upper joint, lower joint, paw joint (wrist, hock), toe joint (the ball of the paw), and the tip of the toes
    'fore': [(0.300, 0.105), (0.185, 0.065), (0.058, 0.085), (0.012, 0.111), (0.0, 0.133)],
    'hind': [(0.310, -0.170), (0.195, -0.115), (0.085, -0.205), (0.012, -0.172), (0.0, -0.150)]}
LEG_PARTS = ('upper', 'lower', 'paw', 'toe')
for side, sign in (('l', 1), ('r', -1)):
    JOINTS[f'scapula_{side}'] = ('chest', (sign * 0.048, 0.366, 0.100))
    for leg, x, parent in (('fore', FORE_X, f'scapula_{side}'), ('hind', HIND_X, 'pelvis')):
        for part, (y, z) in zip(LEG_PARTS, LEGS[leg][:4]):
            JOINTS[f'{leg}_{part}_{side}'] = (parent, (sign * x, y, z))
            parent = f'{leg}_{part}_{side}'
JOINT_ORDER = ['root', 'pelvis', 'spine', 'chest', 'neck', 'head', 'ear_l', 'ear_r', 'tail_1', 'tail_2', 'tail_3'] + [
    name for side in 'lr' for name in ([f'scapula_{side}'] + [f'{leg}_{part}_{side}' for leg in ('fore', 'hind') for part in LEG_PARTS])]
BIND = {name: np.array(position, float) for name, (_, position) in JOINTS.items()}


def toe_point(leg, side):
    """Where the tips of the paw's toes meet the ground in the bind pose: with the ball of the paw, the points that
    stay put while the paw is down."""
    y, z = LEGS[leg][4]
    return np.array([(1 if side == 'l' else -1) * (FORE_X if leg == 'fore' else HIND_X), y, z])




# ---- the surface -------------------------------------------------------------------------------------------------

class Mesh:
    """Vertices (position, colour, uv, weights) and faces; each vertex also keeps the middle of the ring it was made
    on, so that faces can be turned outward however a part curls."""

    def __init__(self):
        self.position, self.colour, self.uv, self.weights, self.middle, self.faces = [], [], [], [], [], []

    def add(self, p, colour, weights, uv, middle):
        self.position.append(np.asarray(p, float)); self.colour.append(np.asarray(colour, float))
        self.uv.append(tuple(float(v) for v in uv)); self.weights.append(dict(weights)); self.middle.append(np.asarray(middle, float))
        return len(self.position) - 1

    def tube(self, rings, closed=True, caps=(True, True)):
        """Rings (dicts: points, colours, weights (one dict or one per point), middle, uvs optional) joined in
        order, closed at each end by a fan; faces are turned outward."""
        face_from = len(self.faces)
        first = []
        for r in rings:
            first.append(len(self.position))
            for k, p in enumerate(r['points']):
                w = r['weights'][k] if isinstance(r['weights'], list) else r['weights']
                self.add(p, r['colours'][k], w, r['uvs'][k] if r.get('uvs') is not None else WHITE_UV, r['middle'])
        n = len(rings[0]['points'])
        m = n if closed else n - 1
        for a, b in zip(first, first[1:]):
            for k in range(m):
                j = (k + 1) % n
                self.faces += [(a + k, b + k, b + j), (a + k, b + j, a + j)]
        for end, (flag, at, r) in enumerate(((caps[0], first[0], rings[0]), (caps[1], first[-1], rings[-1]))):
            if not flag:
                continue
            w = r['weights'][0] if isinstance(r['weights'], list) else r['weights']
            uv = r['uvs'][0] if r.get('uvs') is not None else WHITE_UV
            c = self.add(r.get('tip', r['middle']), np.mean(r['colours'], axis=0), w, r.get('tip_uv', uv), r['middle'])
            for k in range(m):
                j = (k + 1) % n
                self.faces.append((c, at + k, at + j) if end == 0 else (c, at + j, at + k))
        self.orient(face_from)

    def orient(self, face_from):
        p, mid = np.array(self.position), np.array(self.middle)
        faces = np.array(self.faces[face_from:])
        normal = np.cross(p[faces[:, 1]] - p[faces[:, 0]], p[faces[:, 2]] - p[faces[:, 0]])
        out = p[faces].mean(axis=1) - mid[faces].mean(axis=1)
        if (normal * out).sum() < 0:
            self.faces[face_from:] = [(a, c, b) for a, b, c in self.faces[face_from:]]


def ring(centre, u, w, a_pos, a_neg, b_pos, b_neg, n, power=2.0, phase=0.0):
    """n points round `centre` in the plane of u and w (angle 0 at +u, a quarter turn at +w), half sizes on each side."""
    phi = phase + 2 * math.pi * np.arange(n) / n
    c, s = np.cos(phi), np.sin(phi)
    e = 2.0 / power
    x = np.where(c > 0, a_pos, a_neg) * sgnpow(c, e)
    y = np.where(s > 0, b_pos, b_neg) * sgnpow(s, e)
    return np.asarray(centre, float) + x[:, None] * np.asarray(u, float) + y[:, None] * np.asarray(w, float), phi


X, Y, Z = np.eye(3)


def mix(a, b, t):
    return np.asarray(a, float) * (1 - t) + np.asarray(b, float) * t


# ---- the body ----------------------------------------------------------------------------------------------------
# (z, centre height, half width, above, below, keel: narrower toward the bottom, squareness)
TORSO = [(-0.250, 0.326, 0.008, 0.008, 0.008, 0.0, 2.0), (-0.243, 0.326, 0.036, 0.036, 0.040, 0.0, 2.1),
         (-0.226, 0.322, 0.058, 0.048, 0.060, 0.05, 2.3), (-0.196, 0.318, 0.073, 0.054, 0.068, 0.10, 2.4),
         (-0.156, 0.318, 0.073, 0.054, 0.060, 0.12, 2.4), (-0.106, 0.320, 0.064, 0.052, 0.052, 0.15, 2.3),
         (-0.046, 0.308, 0.076, 0.064, 0.080, 0.22, 2.3), (0.012, 0.298, 0.087, 0.078, 0.097, 0.20, 2.4),
         (0.068, 0.300, 0.089, 0.080, 0.099, 0.22, 2.4), (0.118, 0.305, 0.078, 0.072, 0.090, 0.22, 2.4),
         (0.152, 0.312, 0.058, 0.058, 0.070, 0.26, 2.3), (0.172, 0.316, 0.034, 0.040, 0.046, 0.2, 2.1),
         (0.180, 0.318, 0.008, 0.010, 0.010, 0.0, 2.0)]
CREAM_LINE = ([-0.26, -0.215, -0.14, -0.05, 0.05, 0.10, 0.14, 0.19], [0.330, 0.288, 0.270, 0.250, 0.238, 0.244, 0.252, 0.262])


def torso_weights(z):
    if z < -0.13:
        return {'pelvis': 1.0}
    if z < -0.02:
        t = smooth(-0.13, -0.02, z)
        return blend(('pelvis', 1 - t), ('spine', t))
    if z < 0.07:
        t = smooth(-0.02, 0.07, z)
        return blend(('spine', 1 - t), ('chest', t))
    return {'chest': 1.0}


def coat(p, top=None):
    """The colour of the body's coat at a point: red above, cream below a line that runs from under the tail along
    the belly and up the front of the chest; a little darker along the back."""
    x, y, z = p
    line = float(np.interp(z, *CREAM_LINE))
    cream = 1 - smooth(line - 0.014, line + 0.014, y)
    cream = max(cream, smooth(-0.214, -0.236, z) * (1 - smooth(0.330, 0.352, y)))     # under the tail
    cream = max(cream, smooth(0.085, 0.130, z) * (1 - smooth(0.030, 0.058, abs(x))) * (1 - smooth(0.345, 0.375, y)))  # the chest's front
    colour = mix(srgb(COAT), srgb(COAT_DARK), 0.45 * smooth(0.352, 0.378, y) * (1 - smooth(0.11, 0.16, z)))
    return mix(colour, srgb(CREAM), cream)


def build_torso(m):
    s = np.linspace(0, len(TORSO) - 1, (len(TORSO) - 1) * 3 + 1)
    rows = catmull_rom(TORSO, s)
    rings = []
    for z, cy, a, bt, bb, keel, power in rows:
        pts, phi = ring((0, cy, z), X, Y, a, a, bt, bb, 24, power)
        below = np.clip(-np.sin(phi), 0, 1)
        pts[:, 0] *= 1 - keel * below ** 1.5
        rings.append(dict(points=pts, colours=[coat(p) for p in pts], weights=torso_weights(z), middle=(0, cy, z)))
    start = len(m.position)
    m.tube(rings)
    m.torso = (start, len(m.position) - start)


NECK = np.array([(0.0, 0.316, 0.082), (0.0, 0.368, 0.148), (0.0, 0.412, 0.194), (0.0, 0.436, 0.217)])
NECK_SIZE = np.array([(0.064, 0.062, 0.078), (0.060, 0.058, 0.074), (0.055, 0.052, 0.066), (0.047, 0.044, 0.054)])  # half width, nape, throat


def neck_frames(n=10):
    s = np.linspace(0, len(NECK) - 1, n)
    centre, size = catmull_rom(NECK, s), catmull_rom(NECK_SIZE, s)
    frames = []
    for k in range(n):
        axis = unit(centre[min(k + 1, n - 1)] - centre[max(k - 1, 0)])
        w = unit(np.cross(axis, X))                          # toward the nape
        frames.append((centre[k], axis, w, size[k], s[k]))
    return frames


COLLAR_AT = 11


def leash_point():
    """Where the leash is clipped to the collar: on top of it, over the nape (bind pose, world), and the joint it moves with."""
    centre, axis, w, (a, nape, throat), s = neck_frames(21)[COLLAR_AT]
    return 'neck', [round(float(v), 4) for v in centre + w * (nape + 0.007)]


def neck_weights(s):
    if s < 1.0:
        return blend(('chest', 1 - smooth(0.0, 1.0, s)), ('neck', smooth(0.0, 1.0, s)))
    return blend(('neck', 1 - smooth(1.0, 3.0, s)), ('head', smooth(1.0, 3.0, s)))


def build_neck(m):
    rings = []
    for centre, axis, w, (a, nape, throat), s in neck_frames():
        pts, phi = ring(centre, X, w, a, a, nape, throat, 20, 2.2)
        colours = []
        for p, ph in zip(pts, phi):
            cream = smooth(-0.35, -0.80, math.sin(ph))
            colours.append(mix(coat(p) if s < 1 else srgb(COAT), srgb(CREAM), cream))
        rings.append(dict(points=pts, colours=colours, weights=neck_weights(s), middle=centre))
    m.tube(rings)
    # the collar, round the neck where the leash is clipped on
    centre, axis, w, (a, nape, throat), s = neck_frames(21)[COLLAR_AT]
    collar = []
    for along, grow, shade_ in ((-0.009, 0.002, 0.55), (-0.008, 0.006, 1.0), (0.008, 0.006, 1.0), (0.009, 0.002, 0.55)):
        pts, _ = ring(centre + axis * along, X, w, a + grow, a + grow, nape + grow, throat + grow, 24, 2.2)
        collar.append(dict(points=pts, colours=[srgb(COLLAR) * shade_] * 24, weights=neck_weights(s), middle=centre + axis * along))
    m.tube(collar, caps=(False, False))


# ---- the head (local to the head joint) ---------------------------------------------------------------------------
# (z, centre height, half width, above, below, squareness, cheek)
HEAD_KEYS = [(-0.066, 0.017, 0.004, 0.004, 0.004, 2.0, 0.00), (-0.060, 0.017, 0.024, 0.026, 0.024, 2.0, 0.00),
             (-0.048, 0.017, 0.040, 0.042, 0.037, 2.1, 0.00), (-0.030, 0.014, 0.049, 0.052, 0.045, 2.2, 0.03),
             (-0.008, 0.011, 0.053, 0.055, 0.049, 2.3, 0.07), (0.014, 0.007, 0.051, 0.051, 0.050, 2.3, 0.09),
             (0.032, 0.001, 0.043, 0.043, 0.048, 2.3, 0.07), (0.047, -0.006, 0.035, 0.030, 0.041, 2.4, 0.03),
             (0.060, -0.010, 0.031, 0.024, 0.034, 2.5, 0.00), (0.078, -0.011, 0.0280, 0.021, 0.030, 2.5, 0.00),
             (0.094, -0.011, 0.0245, 0.0195, 0.025, 2.5, 0.00), (0.106, -0.009, 0.0205, 0.0175, 0.020, 2.4, 0.00),
             (0.114, -0.007, 0.0150, 0.0135, 0.0140, 2.2, 0.00), (0.119, -0.006, 0.0050, 0.0050, 0.0050, 2.0, 0.00)]
HEAD_ROWS = np.concatenate([np.arange(len(HEAD_KEYS) - 1) [:, None] + np.array([0.0, 0.5])[None]]).ravel().tolist() + [len(HEAD_KEYS) - 1.0]
HEAD_AROUND = 28
FACE_FILL = 0.55                        # how far the head's normals are tipped toward the sky (as build_people.FACE_FILL)
FACE_SHAPE = 0.50                       # how much they follow its features (the rest: its smooth form)
FACE_FOLDS = 0.40                       # how much of the shade of its own folds the head keeps
HEAD_FORM = (np.array([0.0, 0.004, 0.030]), np.array([0.056, 0.056, 0.100]))   # the head's smooth form: centre, half axes


def head_point(s, phi):
    """The head's surface at key index `s` (0 the back of the skull, last the tip of the nose) and angle `phi`
    (0 on top, + toward the dog's left, +-pi under the jaw), in the head joint's frame."""
    s, phi = np.broadcast_arrays(np.asarray(s, float), np.asarray(phi, float))
    f = catmull_rom(HEAD_KEYS, s)
    z, cy, a, bt, bb, power, cheek = (f[..., k] for k in range(7))
    e = 2.0 / power
    sx, cx = np.sin(phi), np.cos(phi)
    full = 1 + cheek * np.exp(-((np.abs(phi) - 2.0) / 0.55) ** 2)
    x = a * full * sgnpow(sx, e)
    y = cy + np.where(cx > 0, bt, bb) * sgnpow(cx, e)
    return np.stack([x, y, z], axis=-1)


def head_uv(s, phi):
    return (np.asarray(phi) / math.pi + 1) / 2, HEAD_V[0] + (HEAD_V[1] - HEAD_V[0]) * np.asarray(s) / (len(HEAD_KEYS) - 1)


def eye_place(side):
    """Where an eye is on the head (its middle on the surface), the way it looks, and its axes across and up."""
    sign = 1 if side == 'l' else -1
    s_grid = np.linspace(0, len(HEAD_KEYS) - 1, 2001)
    zs = catmull_rom(HEAD_KEYS, s_grid)[:, 0]
    s = float(np.interp(0.036, zs, s_grid))
    phis = np.linspace(0.2, 1.5, 1301) * sign
    pts = head_point(np.full_like(phis, s), phis)
    phi = float(phis[np.argmin(np.abs(pts[:, 1] - 0.021))])
    centre = head_point(s, phi)
    d = 1e-4
    ds = head_point(s + d * 40, phi) - head_point(s - d * 40, phi)
    dp = head_point(s, phi + d) - head_point(s, phi - d)
    normal = unit(np.cross(ds, dp))
    if normal[0] * sign < 0:
        normal = -normal
    look = unit(0.55 * normal + 0.45 * Z)
    up = unit(Y - look * (Y @ look))
    across = unit(np.cross(up, look))                 # toward the outer corner (away from the nose)
    if across[0] * sign < 0:
        across = -across
    return centre, look, across, up


def build_head(m):
    origin = BIND['head']
    rows = []
    phis = -math.pi + 2 * math.pi * np.arange(HEAD_AROUND + 1) / HEAD_AROUND
    for s in HEAD_ROWS:
        pts = head_point(np.full_like(phis, s), phis) + origin
        u, v = head_uv(np.full_like(phis, s), phis)
        middle = np.array([0.0, pts[:, 1].mean(), pts[0, 2]])
        rows.append(dict(points=pts, colours=[np.ones(3)] * len(pts), weights={'head': 1.0}, middle=middle,
                         uvs=list(zip(u, v))))
    rows[0]['tip'] = head_point(0.0, 0.0) * [0, 1, 1] + origin - [0, 0, 0.001]
    rows[0]['tip_uv'] = head_uv(0.0, 0.0)
    rows[-1]['tip'] = head_point(len(HEAD_KEYS) - 1.0, 0.0) * [0, 1, 1] + origin + [0, 0, 0.001]
    rows[-1]['tip_uv'] = head_uv(len(HEAD_KEYS) - 1.0, 0.0)
    start = len(m.position)
    m.tube(rows, closed=False)
    m.head = (start, len(m.position) - start)


def build_ears(m):
    head = BIND['head']
    for side, sign in (('l', 1), ('r', -1)):
        base = head + np.array([sign * 0.031, 0.046, -0.016])
        tip = head + np.array([sign * 0.044, 0.110, -0.004])
        axis = unit(tip - base)
        face = unit(np.array([sign * 0.32, 0.10, 1.0]))
        face = unit(face - axis * (face @ axis))
        across = unit(np.cross(axis, face))
        rings = []
        for t, a, b in ((0.0, 0.028, 0.011), (0.22, 0.025, 0.010), (0.50, 0.018, 0.008), (0.78, 0.009, 0.005), (0.95, 0.003, 0.002)):
            centre = base + (tip - base) * t
            phi = 2 * math.pi * np.arange(12) / 12
            c, s = np.cos(phi), np.sin(phi)
            depth = np.where(s < 0, b * s, b * (0.30 * s - 0.55 * (1 - np.abs(c)) * (t < 0.9)))
            pts = centre + (a * sgnpow(c, 0.9))[:, None] * across + depth[:, None] * face
            colours = [mix(srgb(COAT), srgb(INNER_EAR), smooth(0.15, 0.55, sv) * (1 - smooth(0.80, 0.95, abs(cv))) * (1 - smooth(0.7, 0.92, t)))
                       for sv, cv in zip(s, c)]
            weights = blend(('head', 1 - smooth(0.0, 0.3, t)), (f'ear_{side}', smooth(0.0, 0.3, t)))
            rings.append(dict(points=pts, colours=colours, weights=weights, middle=centre + face * (-0.3 * b)))
        rings[-1]['tip'] = tip
        m.tube(rings)


# ---- legs, paws and the tail -------------------------------------------------------------------------------------

def polyline_at(points, d):
    """The point at arc distance d along a polyline (extended straight past either end) and the direction there."""
    points = np.asarray(points, float)
    seg = np.linalg.norm(np.diff(points, axis=0), axis=1)
    acc = np.r_[0, np.cumsum(seg)]

    def at(dd):
        k = int(np.clip(np.searchsorted(acc, dd) - 1, 0, len(seg) - 1))
        return points[k] + (points[k + 1] - points[k]) * (dd - acc[k]) / seg[k]
    return at(d), unit(at(d + 0.018) - at(d - 0.018))


FORE_PROFILE = [  # distance from the shoulder joint, half width (across), half depth to the front, to the back
    (-0.040, 0.010, 0.016, 0.016), (-0.020, 0.018, 0.028, 0.030), (0.010, 0.022, 0.034, 0.040), (0.055, 0.024, 0.032, 0.040),
    (0.095, 0.0235, 0.026, 0.034), (0.122, 0.0215, 0.022, 0.030), (0.150, 0.0200, 0.0205, 0.0235), (0.195, 0.0185, 0.0185, 0.0195),
    (0.238, 0.0168, 0.0165, 0.0170), (0.252, 0.0168, 0.0165, 0.0185), (0.272, 0.0155, 0.0160, 0.0160), (0.298, 0.0160, 0.0165, 0.0150)]
HIND_PROFILE = [
    (-0.046, 0.010, 0.014, 0.014), (-0.032, 0.030, 0.040, 0.046), (-0.005, 0.043, 0.057, 0.065), (0.030, 0.044, 0.056, 0.062),
    (0.070, 0.037, 0.046, 0.049), (0.105, 0.029, 0.033, 0.034), (0.128, 0.0245, 0.026, 0.028), (0.160, 0.0235, 0.020, 0.033),
    (0.205, 0.020, 0.016, 0.025), (0.255, 0.0160, 0.0135, 0.0175), (0.272, 0.0155, 0.0130, 0.0205), (0.295, 0.0148, 0.0135, 0.0150),
    (0.318, 0.0150, 0.0150, 0.0140), (0.340, 0.0160, 0.0160, 0.0140)]


def limb_weights(leg, side, d, first, second):
    upper, lower, paw = f'{leg}_upper_{side}', f'{leg}_lower_{side}', f'{leg}_paw_{side}'
    if d < first - 0.02:
        top = f'scapula_{side}' if leg == 'fore' else 'pelvis'
        t = smooth(-0.03, 0.05, d) if leg == 'fore' else smooth(-0.04, 0.06, d)
        return blend((top, 1 - t), (upper, t))
    if d < first + 0.02:
        t = smooth(first - 0.02, first + 0.02, d)
        return blend((upper, 1 - t), (lower, t))
    if d < second - 0.015:
        return {lower: 1.0}
    if d < second + 0.015:
        t = smooth(second - 0.015, second + 0.015, d)
        return blend((lower, 1 - t), (paw, t))
    third = second + np.linalg.norm(BIND[paw] - BIND[f'{leg}_toe_{side}'])
    t = 0.5 * smooth(third - 0.03, third, d)                 # where the pastern runs into the paw, half with the toes
    return blend((paw, 1 - t), (f'{leg}_toe_{side}', t))


def build_leg(m, leg, side):
    sign = 1 if side == 'l' else -1
    names = [f'{leg}_upper_{side}', f'{leg}_lower_{side}', f'{leg}_paw_{side}']
    pts = [BIND[n] for n in names]
    toe = toe_point(leg, side)
    pts.append(np.array([toe[0], 0.016, toe[2] - 0.020]))
    first = np.linalg.norm(pts[1] - pts[0])
    second = first + np.linalg.norm(pts[2] - pts[1])
    rings = []
    for d, a, bf, bb in (FORE_PROFILE if leg == 'fore' else HIND_PROFILE):
        centre, axis = polyline_at(pts, d)
        w = unit(np.cross(axis, X))                          # forward
        ring_pts, phi = ring(centre, X, w, a, a, bf, bb, 12, 2.1)
        colours = []
        for p, ph in zip(ring_pts, phi):
            outer, front = math.cos(ph) * sign, math.sin(ph)
            if leg == 'fore':                                # red down the front and outside, cream behind, white socks
                red = max(smooth(-0.70, 0.10, 0.45 * outer + 0.85 * front), (1 - smooth(0.10, 0.14, d)) * smooth(-0.5, 0.0, outer)) * (1 - smooth(0.165, 0.225, d))
            else:                                            # red outside the thigh, cream behind it ("trousers") and below
                red = max(smooth(-0.80, -0.30, front), smooth(-0.3, 0.2, outer) * (1 - smooth(0.0, 0.08, d))) * (1 - smooth(first + 0.03, first + 0.11, d))
            colours.append(mix(srgb(CREAM), coat(p) if d < 0.06 else srgb(COAT), red))
        rings.append(dict(points=ring_pts, colours=colours, weights=limb_weights(leg, side, d, first, second), middle=centre))
    m.tube(rings)
    # the paw: an oval, flat beneath, its toes forward
    paw = names[2]
    rings = []
    for dz, cy, a, top, sole in ((-0.041, 0.019, 0.010, 0.010, 0.011), (-0.035, 0.018, 0.0175, 0.014, 0.007),
                                 (-0.025, 0.0160, 0.0210, 0.016, 0.002), (-0.013, 0.0145, 0.0215, 0.0145, 0.0),
                                 (-0.005, 0.0120, 0.0190, 0.0110, 0.0), (-0.001, 0.0095, 0.0135, 0.0075, 0.0),
                                 (0.000, 0.0075, 0.0060, 0.0045, 0.0)):  # the sole rises toward the heel
        centre = np.array([toe[0], cy, toe[2] + dz])
        ring_pts, _ = ring(centre, X, Y, a, a, top, cy - sole, 16, 2.4)
        ring_pts[:, 1] = np.maximum(ring_pts[:, 1], 0.0)
        t = smooth(-0.036, -0.016, dz)                       # the heel pad with the paw, the toes with the ball of the paw
        rings.append(dict(points=ring_pts, colours=[srgb(CREAM)] * 16, weights=blend((paw, 1 - t), (f'{leg}_toe_{side}', t)), middle=centre))
    rings[-1]['tip'] = np.array([toe[0], 0.006, toe[2] + 0.0015])
    m.tube(rings)


TAIL_PROFILE = ([0.0, 0.10, 0.30, 0.55, 0.80, 0.93, 1.0], [0.020, 0.024, 0.026, 0.023, 0.017, 0.011, 0.004])


def tail_weights(f):
    j = [0.0, 0.40, 0.72]
    if f < 0.08:
        return blend(('pelvis', 1 - smooth(-0.02, 0.08, f)), ('tail_1', smooth(-0.02, 0.08, f)))
    if f < j[1]:
        t = smooth(j[1] - 0.12, j[1] + 0.04, f)
        return blend(('tail_1', 1 - t), ('tail_2', t))
    t = smooth(j[2] - 0.12, j[2] + 0.04, f)
    return blend(('tail_2', 1 - t), ('tail_3', t))


def build_tail(m):
    points, f = tail_curve()
    rings = []
    for fraction in np.linspace(0.0, 0.985, 22):
        k = int(np.searchsorted(f, fraction))
        k = min(max(k, 1), len(points) - 2)
        centre = np.array([np.interp(fraction, f, points[:, i]) for i in range(3)])
        axis = unit(points[k + 1] - points[k - 1])
        inward = TAIL_CURL - centre
        inward = unit(inward - axis * (inward @ axis))
        across = unit(np.cross(axis, inward))
        r = float(np.interp(fraction, *TAIL_PROFILE))
        ring_pts, phi = ring(centre, across, inward, r, r, r * 0.9, r, 14, 2.0)
        colours = [mix(srgb(COAT), srgb(CREAM), smooth(-0.05, -0.6, math.sin(ph)) * smooth(0.05, 0.15, fraction)) for ph in phi]
        if fraction < 0.06:
            colours = [coat(p) for p in ring_pts]
        rings.append(dict(points=ring_pts, colours=colours, weights=tail_weights(fraction), middle=centre))
    rings[-1]['tip'] = points[-1]
    m.tube(rings)


def build_body():
    m = Mesh()
    build_torso(m)
    build_neck(m)
    build_head(m)
    build_ears(m)
    for side in 'lr':
        build_leg(m, 'fore', side)
        build_leg(m, 'hind', side)
    build_tail(m)
    return m


# ---- the face's texture ------------------------------------------------------------------------------------------

def face_texture():
    """The head unwrapped (rows HEAD_V: from the back of the skull to the nose; across: round from under the jaw),
    painted from where each texel lies on the head: the red and cream of the coat, eyes, nose and mouth."""
    w, h = TEXTURE
    image = np.ones((h, w, 3))
    rows = np.arange(h)
    v = (rows + 0.5) / h
    inside = (v >= HEAD_V[0] - 2 / h) & (v <= HEAD_V[1] + 2 / h)
    s = np.clip((v[inside] - HEAD_V[0]) / (HEAD_V[1] - HEAD_V[0]), 0, 1) * (len(HEAD_KEYS) - 1)
    phi = ((np.arange(w) + 0.5) / w * 2 - 1) * math.pi
    S, PHI = np.meshgrid(s, phi, indexing='ij')
    P = head_point(S, PHI)
    x, y, z = P[..., 0], P[..., 1], P[..., 2]
    ax = np.abs(x)
    red, cream, dark = rgb8(COAT), rgb8(CREAM), rgb8(COAT_DARK)
    colour = np.broadcast_to(red, P.shape).copy()
    colour = mix(colour, np.broadcast_to(dark, P.shape), (0.30 * smooth(0.030, 0.060, y) * (1 - smooth(0.0, 0.03, z)))[..., None])
    # cream: the muzzle but for the red bridge down its top, the lower cheeks, the chin and throat, and two brows
    bridge = np.interp(z, [0.030, 0.058, 0.092, 0.115], [0.022, 0.0125, 0.0095, 0.008])
    muzzle = smooth(0.032, 0.050, z) * smooth(bridge - 0.002, bridge + 0.003, ax)
    muzzle = np.maximum(muzzle, smooth(0.040, 0.056, z) * (1 - smooth(-0.004, 0.002, y - (np.interp(z, [0.04, 0.13], [0.000, -0.004])))))
    cheek_line = np.interp(z, [-0.050, -0.020, 0.010, 0.035, 0.050], [-0.040, -0.020, -0.008, 0.002, 0.008])
    cheeks = (1 - smooth(cheek_line - 0.004, cheek_line + 0.004, y)) * smooth(-0.060, -0.035, z)
    m_cream = np.maximum(muzzle, cheeks)
    for side in 'lr':
        centre, look, across, up = eye_place(side)
        brow = centre + up * 0.0125 - across * 0.0035
        d = P - brow
        spot = (1 - smooth(0.0036, 0.0052, np.linalg.norm(d - look * (d @ look)[..., None], axis=-1))) * (np.abs(d @ look) < 0.012)
        m_cream = np.maximum(m_cream, spot)
    colour = mix(colour, np.broadcast_to(cream, P.shape), m_cream[..., None])
    # the nose: black leather over the end of the muzzle, a soft light on its top, two nostrils
    nose = smooth(0.1015, 0.1040, z) * smooth(-0.0185, -0.0160, y)
    shine = np.exp(-(((y - 0.004) / 0.004) ** 2 + ((z - 0.112) / 0.004) ** 2 + (x / 0.006) ** 2))
    nose_colour = mix(np.broadcast_to(rgb8(NOSE), P.shape), np.broadcast_to(rgb8('#5a5150'), P.shape), (0.8 * shine)[..., None])
    colour = mix(colour, nose_colour, nose[..., None])
    for sx in (-1, 1):
        nostril = np.exp(-(((x - sx * 0.0058) / 0.0024) ** 2 + ((y + 0.0085) / 0.0019) ** 2)) * smooth(0.110, 0.116, z)
        colour = mix(colour, np.broadcast_to(rgb8('#070606'), P.shape), np.clip(nostril * 1.6, 0, 1)[..., None])
    # the mouth: a dark line down from the nose and back along each side, its corners turned up
    lip = rgb8('#2a201e')
    philtrum = (1 - smooth(0.0007, 0.0013, ax)) * smooth(-0.019, -0.017, -y - 0.0) * (1 - smooth(0.026, 0.028, -y)) * smooth(0.102, 0.108, z)
    line_z = np.array([0.110, 0.102, 0.090, 0.076, 0.063, 0.055, 0.049])
    line_y = np.array([-0.0270, -0.0300, -0.0322, -0.0325, -0.0305, -0.0262, -0.0225])
    mouth = np.zeros_like(z)
    inside_z = (z > line_z[-1]) & (z < line_z[0])
    target = np.interp(z, line_z[::-1], line_y[::-1])
    width = np.interp(z, line_z[::-1], np.array([0.0011, 0.0011, 0.0010, 0.0010, 0.0009, 0.0008, 0.0006])[::-1])
    mouth = np.where(inside_z & (ax > 0.004), 1 - smooth(width * 0.6, width * 1.5, np.abs(y - target)), 0.0)
    colour = mix(colour, np.broadcast_to(lip, P.shape), np.maximum(mouth, philtrum)[..., None])
    # the eyes: almond, dark brown, rimmed in black, each with a light in it
    for side in 'lr':
        centre, look, across, up = eye_place(side)
        d = P - centre
        facing = (d @ look) > -0.012
        ex, ey = d @ across, d @ up
        tilt = math.radians(11)
        ex, ey = ex * math.cos(tilt) + ey * math.sin(tilt), -ex * math.sin(tilt) + ey * math.cos(tilt)
        r = np.sqrt((ex / 0.0088) ** 2 + (ey / (0.0068 - 0.0012 * np.clip(ex / 0.0088, 0, 1))) ** 2)
        rim = (1 - smooth(1.20, 1.36, r)) * facing
        eye = (1 - smooth(0.96, 1.04, r)) * facing
        colour = mix(colour, np.broadcast_to(rgb8('#120c0a'), P.shape), rim[..., None])
        iris = mix(np.broadcast_to(rgb8('#4a2c1a'), P.shape), np.broadcast_to(rgb8('#140d0a'), P.shape), (1 - smooth(0.2, 0.75, np.hypot(ex, ey + 0.0005) / 0.0068))[..., None])
        colour = mix(colour, iris, eye[..., None])
        light = (1 - smooth(0.0011, 0.0017, np.hypot(ex + 0.0024, ey - 0.0022))) * eye
        light2 = 0.6 * (1 - smooth(0.0005, 0.0009, np.hypot(ex - 0.0026, ey + 0.0021))) * eye
        colour = mix(colour, np.broadcast_to(np.ones(3), P.shape), np.maximum(light, light2)[..., None])
    image[inside] = colour
    stream = io.BytesIO()
    Image.fromarray(np.uint8(np.clip(image, 0, 1) * 255 + 0.5)).save(stream, format='PNG', optimize=True)
    return stream.getvalue()


# ---- the clips ---------------------------------------------------------------------------------------------------
STRIDE_M = 0.46                        # one cycle of the walk: each paw goes once round its track
WALK_S = STRIDE_M / WALK_MPS
DUTY = 0.60                            # the share of the cycle each paw is on the ground (a walk: more than half)
STANCE_M = DUTY * STRIDE_M             # how far a planted paw goes back under the body
FOOTFALL = {('hind', 'l'): 0.0, ('fore', 'l'): 0.25, ('hind', 'r'): 0.5, ('fore', 'r'): 0.75}
TRACK_MID = {'fore': 0.015, 'hind': 0.018}  # where along its track a paw is mid-stance, ahead of its bind place
LIFT = {'fore': 0.034, 'hind': 0.030}
FOLD = {'fore': 95.0, 'hind': 40.0}    # how far a paw folds back as it swings (degrees)
HEEL = 18.0                            # how far a paw rolls onto its toes before it lifts
SCAPULA = 24.0                         # how far the shoulder blade swings each way with the foreleg (degrees)
REACH = 0.996                          # the most of its length a leg straightens to
WALK_DROP = -0.016                     # the body carried a little lower when walking
SIT_PITCH = 44.0
SIT_DROP = -0.224


def leg_lengths(leg, side='l'):
    a, b, c = (BIND[f'{leg}_{part}_{side}'] for part in ('upper', 'lower', 'paw'))
    angle = lambda v: math.atan2(v[2], -v[1])
    return np.linalg.norm(b - a), np.linalg.norm(c - b), angle(b - a), angle(c - b)


def world_matrices(pose):
    """4x4 of every joint for a pose (rotations in the parent's frame; rest rotations are identity)."""
    out = {}
    for name in JOINT_ORDER:
        parent, position = JOINTS[name]
        local = np.eye(4)
        local[:3, :3] = pose.get(name, np.eye(3))
        offset = np.array(position, float) - (np.array(JOINTS[parent][1], float) if parent else 0.0)
        if name == 'pelvis':
            offset = offset + pose.get('pelvis_shift', 0.0)
        local[:3, 3] = offset
        out[name] = local if parent is None else out[parent] @ local
    return out


def place_leg(pose, leg, side, ball, pitch, toes=0.0):
    """Rotations of a leg's upper, lower, paw and toe joints that put the ball of the paw at `ball` (world), the
    pastern turned `pitch` degrees from its bind pose about the ball (positive: the heel rises and the paw folds
    back) and the toes `toes` degrees (0: flat on the ground). Where the leg could not reach, the heel rises as far
    as it must: the ball and the toes stay where they are."""
    upper, lower, paw, toe = (f'{leg}_{part}_{side}' for part in LEG_PARTS)
    world = world_matrices(pose)
    parent = JOINTS[upper][0]
    shoulder, turned = world[upper][:3, 3], world[parent][:3, :3]
    one, two, one_bind, two_bind = leg_lengths(leg, side)
    off = BIND[toe] - BIND[paw]
    limit = REACH * (one + two)
    reach = lambda p: np.linalg.norm(ball - rot('x', p) @ off - shoulder)
    if reach(pitch) > limit:
        grid = np.arange(-30.0, 85.01, 0.5)
        best = float(grid[int(np.argmin([reach(p) for p in grid]))])
        if reach(best) <= limit:                              # the least turn of the paw that lets the leg reach
            lo, hi = pitch, best
            for _ in range(40):
                mid = (lo + hi) / 2
                lo, hi = (mid, hi) if reach(mid) > limit else (lo, mid)
            best = hi
        pitch = best
    foot = rot('x', pitch)
    d = ball - foot @ off - shoulder
    side_angle = math.atan2(d[0], -d[1])
    down, ahead = -math.hypot(d[0], d[1]), d[2]
    r = min(max(math.hypot(down, ahead), abs(one - two) + 1e-5), one + two - 1e-6)
    toward = math.atan2(ahead, -down)
    alpha = math.acos(max(-1, min(1, (one ** 2 + r ** 2 - two ** 2) / (2 * one * r))))
    beta = math.acos(max(-1, min(1, (two ** 2 + r ** 2 - one ** 2) / (2 * two * r))))
    a1, a2 = (toward - alpha, toward + beta) if leg == 'fore' else (toward + alpha, toward - beta)
    first = rot('z', math.degrees(side_angle)) @ rot('x', -math.degrees(a1 - one_bind))
    second = rot('z', math.degrees(side_angle)) @ rot('x', -math.degrees(a2 - two_bind))
    pose[upper], pose[lower], pose[paw] = turned.T @ first, first.T @ second, second.T @ foot
    pose[toe] = foot.T @ rot('x', toes)
    return pitch


def ball_point(leg, side):
    return BIND[f'{leg}_toe_{side}'].copy()


def paw_track(leg, phase):
    """Through one cycle of the walk: the ball of a paw (ahead of its bind place, and its lift), the pastern's pitch
    (the heel rising before the paw leaves the ground, the paw folding back as it swings) and the toes' (flat on
    the ground while the paw is down, folding with it as it swings)."""
    phase %= 1.0
    mid = TRACK_MID[leg]
    if phase < DUTY:
        z = mid + STANCE_M / 2 - STANCE_M * phase / DUTY
        return z, 0.0, HEEL * smooth(0.72 * DUTY, DUTY, phase), 0.0
    u = (phase - DUTY) / (1 - DUTY)
    z = mid - STANCE_M / 2 + STANCE_M * smooth(0.0, 1.0, u)
    lift = LIFT[leg] * math.sin(math.pi * u) ** 1.2
    fold = (HEEL + (FOLD[leg] - HEEL) * smooth(0.0, 0.40, u)) * (1 - smooth(0.50, 0.96, u))
    return z, lift, fold, fold * smooth(0.0, 0.30, u)


def walk_pose(t):
    c, sn = math.cos(2 * math.pi * t), math.sin(2 * math.pi * t)
    c2 = math.cos(4 * math.pi * t)
    # lowest in front as each forepaw comes down (the forelegs have the least to spare), highest as a hind paw does
    pose = {'pelvis_shift': np.array([0.003 * sn, WALK_DROP + 0.003 * c2, 0.0]),
            'pelvis': rot('y', 3.0 * sn) @ rot('z', 2.0 * c) @ rot('x', -0.8 * c2),
            'spine': rot('y', -2.5 * sn) @ rot('z', -1.2 * c) @ rot('x', 0.4 * c2),
            'chest': rot('y', -2.5 * sn) @ rot('z', -1.5 * sn) @ rot('x', -0.3 * c2),
            'neck': rot('x', 5.0 + 2.0 * math.cos(4 * math.pi * t + 0.9)) @ rot('y', 2.0 * sn),
            'head': rot('x', -4.0 - 2.0 * math.cos(4 * math.pi * t + 0.9)) @ rot('y', 1.5 * sn),
            'ear_l': rot('x', 3.0 * math.cos(4 * math.pi * t + 1.4)) @ rot('z', -1.5),
            'ear_r': rot('x', 3.0 * math.cos(4 * math.pi * t + 1.4)) @ rot('z', 1.5),
            'tail_1': rot('y', 7.0 * sn) @ rot('x', 2.0 * c2),
            'tail_2': rot('y', 4.0 * math.sin(2 * math.pi * t - 0.7)),
            'tail_3': rot('y', 6.0 * math.sin(2 * math.pi * t - 1.4)) @ rot('x', 2.0 * math.cos(4 * math.pi * t - 1.0))}
    for (leg, side), start in FOOTFALL.items():
        z, lift, pitch, toes = paw_track(leg, t - start)
        if leg == 'fore':
            pose[f'scapula_{side}'] = rot('x', -SCAPULA * (z - TRACK_MID['fore']) / (STANCE_M / 2))
    for (leg, side), start in FOOTFALL.items():
        z, lift, pitch, toes = paw_track(leg, t - start)
        ball = ball_point(leg, side) + np.array([0.0, lift, z])
        ball[0] *= 0.92                                       # a walking dog puts its paws a little under itself
        tips = rot('x', toes) @ (toe_point(leg, side) - ball_point(leg, side))
        ball[1] = max(ball[1], -tips[1] + 0.6 * lift)         # folded toes clear the ground as they swing
        place_leg(pose, leg, side, ball, pitch, toes)
    return pose


def standing(pose):
    for leg in ('fore', 'hind'):
        for side in 'lr':
            place_leg(pose, leg, side, ball_point(leg, side), 0.0)
    return pose


def idle_pose(t):
    """Standing: breathing (three breaths), shifting a little, looking about and once tilting its head, an ear
    twitching now and then, and the tail wagging (two wags a second) more and less."""
    breath, sway = math.sin(6 * math.pi * t), math.sin(2 * math.pi * t)
    look = 16.0 * math.sin(2 * math.pi * t) + 6.0 * math.sin(4 * math.pi * t + 1.0)
    tilt = 10.0 * bump(t, 0.62, 0.06)
    wag = (0.65 + 0.35 * math.sin(2 * math.pi * t - 0.5))
    beat = 2 * math.pi * 12 * t
    pose = {'pelvis_shift': np.array([0.003 * sway, 0.0006 * breath, 0.0]), 'pelvis': rot('z', 0.8 * sway) @ rot('y', 0.6 * sway),
            'spine': rot('x', 0.6 * breath) @ rot('z', -0.4 * sway), 'chest': rot('x', -0.7 * breath) @ rot('z', -0.5 * sway),
            'neck': rot('y', 0.55 * look) @ rot('x', -2.0 + 2.5 * math.sin(4 * math.pi * t)),
            'head': rot('y', 0.45 * look) @ rot('z', tilt) @ rot('x', 0.6 * breath - 1.0),
            'ear_l': rot('y', -14.0 * bump(t, 0.27, 0.012)) @ rot('x', -6.0 * bump(t, 0.27, 0.012) - 0.3 * tilt),
            'ear_r': rot('y', 14.0 * bump(t, 0.83, 0.012)) @ rot('x', -6.0 * bump(t, 0.83, 0.012) - 0.3 * tilt),
            'tail_1': rot('y', 13.0 * wag * math.sin(beat)) @ rot('x', 1.0 * breath),
            'tail_2': rot('y', 6.0 * wag * math.sin(beat - 0.9)),
            'tail_3': rot('y', 9.0 * wag * math.sin(beat - 1.8))}
    for side in 'lr':
        pose[f'scapula_{side}'] = rot('x', 0.4 * breath)
    return standing(pose)


def sit_pose(t):
    """Sitting on its haunches: the rump on the ground, the hind legs folded beside it with the hocks down, the
    forelegs straight under the shoulders, the head up; breathing, glancing about."""
    breath = math.sin(4 * math.pi * t)
    look = 8.0 * math.sin(2 * math.pi * t)
    pose = {'pelvis_shift': np.array([0.0, SIT_DROP, 0.030]), 'pelvis': rot('x', -SIT_PITCH + 0.3 * breath),
            'spine': rot('x', -9.0 + 0.6 * breath), 'chest': rot('x', -6.0 - 0.7 * breath),
            'neck': rot('x', 34.0) @ rot('y', 0.5 * look), 'head': rot('x', 17.0 + 0.5 * breath) @ rot('y', 0.6 * look),
            'ear_l': rot('x', -2.0 * bump(t, 0.4, 0.03)), 'ear_r': rot('x', -2.0 * bump(t, 0.9, 0.03)),
            'tail_1': rot('x', SIT_PITCH * 0.80) @ rot('y', -10.0 + 3.0 * math.sin(2 * math.pi * t)),
            'tail_2': rot('y', 3.0 * math.sin(2 * math.pi * t - 0.8)), 'tail_3': rot('y', 4.0 * math.sin(2 * math.pi * t - 1.6))}
    for side in 'lr':
        pose[f'scapula_{side}'] = rot('x', 4.0 + 0.3 * breath)
    world = world_matrices(pose)
    for side, sign in (('l', 1), ('r', -1)):
        shoulder = world[f'fore_upper_{side}'][:3, 3]
        place_leg(pose, 'fore', side, np.array([shoulder[0], BIND[f'fore_toe_{side}'][1], shoulder[2] + 0.028]), 0.0)
        hip = world[f'hind_upper_{side}'][:3, 3]
        flat = -52.0                                          # the hock down, the pastern along the ground, the toes flat
        reach = rot('x', flat) @ (BIND[f'hind_toe_{side}'] - BIND[f'hind_paw_{side}'])
        ball = np.array([hip[0] + sign * 0.022, BIND[f'hind_toe_{side}'][1], hip[2] - 0.004 + reach[2]])
        place_leg(pose, 'hind', side, ball, flat, 0.0)
    return pose


CLIPS = {'walk': (walk_pose, WALK_S, 24), 'idle': (idle_pose, 6.0, 120), 'sit': (sit_pose, 4.0, 40)}


def skinned(positions, weights, pose):
    """The vertices as the pose moves them (for previews and checks)."""
    world = world_matrices(pose)
    out = np.zeros_like(positions)
    for name in JOINT_ORDER:
        column = np.array([w.get(name, 0.0) for w in weights])
        if not column.any():
            continue
        bind = np.eye(4); bind[:3, 3] = -BIND[name]
        m = world[name] @ bind
        out += column[:, None] * (positions @ m[:3, :3].T + m[:3, 3])
    return out


def skinned_normals(normals, weights, pose):
    world = world_matrices(pose)
    out = np.zeros_like(normals)
    for name in JOINT_ORDER:
        column = np.array([w.get(name, 0.0) for w in weights])
        if column.any():
            out += column[:, None] * (normals @ world[name][:3, :3].T)
    return out / np.maximum(np.linalg.norm(out, axis=1, keepdims=True), 1e-12)


# ---- writing the file --------------------------------------------------------------------------------------------
GROUND_SHADE = (0.15, 0.36, 0.34, 0.010, -0.040)  # half width, half length (m), how dark at its middle, height, centre z


def shade(positions, faces, normals):
    """How open each vertex is to the sky around it, as a factor for its colour (build_people.shade)."""
    import open3d as o3d
    scene = o3d.t.geometry.RaycastingScene()
    scene.add_triangles(o3d.core.Tensor(positions.astype(np.float32)), o3d.core.Tensor(faces.astype(np.uint32)))
    count = 48
    i = np.arange(count) + 0.5
    r, phi = np.sqrt(i / count), i * math.pi * (3 - math.sqrt(5))
    samples = np.c_[r * np.cos(phi), r * np.sin(phi), np.sqrt(1 - i / count)]
    helper = np.where(np.abs(normals[:, 1:2]) < 0.9, [[0, 1.0, 0]], [[1.0, 0, 0]])
    tangent = np.cross(helper, normals); tangent /= np.linalg.norm(tangent, axis=1, keepdims=True)
    bitangent = np.cross(normals, tangent)
    direction = samples[None, :, 0:1] * tangent[:, None] + samples[None, :, 1:2] * bitangent[:, None] + samples[None, :, 2:3] * normals[:, None]
    origin = np.broadcast_to((positions + normals * 0.002)[:, None], direction.shape)
    hit = scene.cast_rays(o3d.core.Tensor(np.concatenate([origin, direction], axis=2).astype(np.float32)))['t_hit'].numpy()
    return 0.52 + 0.48 * (hit > 0.10).mean(axis=1)    # kept lighter than a person's: a coat, not cloth in folds


def assemble():
    m = build_body()
    positions = np.array(m.position)
    faces = np.array(m.faces)
    normal = np.zeros_like(positions)
    tri = positions[faces]
    face_normal = np.cross(tri[:, 1] - tri[:, 0], tri[:, 2] - tri[:, 0])
    for k in range(3):
        np.add.at(normal, faces[:, k], face_normal)
    key = np.rint(positions / 1e-5).astype(np.int64)        # vertices that share a place share a normal (seams)
    _, inverse = np.unique(key, axis=0, return_inverse=True)
    merged = np.zeros((inverse.max() + 1, 3))
    np.add.at(merged, inverse.ravel(), normal)
    normal = merged[inverse.ravel()]
    normal /= np.maximum(np.linalg.norm(normal, axis=1, keepdims=True), 1e-12)
    # The head is lit as the smooth form it is, tipped toward the sky, so that the sun and the display's constant
    # light the whole of a face it is in front of (build_people: a face darker below than above is a mask).
    start, count = m.head
    centre, half = HEAD_FORM
    local = positions[start:start + count] - BIND['head'] - centre
    smooth_normal = local / half ** 2
    smooth_normal /= np.linalg.norm(smooth_normal, axis=1, keepdims=True)
    blended = (1 - FACE_SHAPE) * smooth_normal + FACE_SHAPE * normal[start:start + count]
    blended /= np.linalg.norm(blended, axis=1, keepdims=True)
    blended[:, 1] += FACE_FILL
    normal[start:start + count] = blended / np.linalg.norm(blended, axis=1, keepdims=True)
    open_to_sky = shade(positions, faces, normal)
    open_to_sky[start:start + count] = 1 - FACE_FOLDS * (1 - open_to_sky[start:start + count])
    colours = np.array(m.colour) * open_to_sky[:, None]
    return dict(positions=positions, normals=normal, faces=faces, colours=np.clip(colours, 0, 1), uv=np.array(m.uv),
                weights=m.weights, head=m.head, torso=m.torso)


class Buffer:
    def __init__(self):
        self.blob, self.views, self.accessors = bytearray(), [], []

    def add(self, array, kind, component, target=None, normalized=False, bounds=False):
        array = np.ascontiguousarray(array)
        self.blob.extend(b'\0' * (-len(self.blob) % 4))
        view = {'buffer': 0, 'byteOffset': len(self.blob), 'byteLength': array.nbytes}
        if target:
            view['target'] = target
        self.blob.extend(array.tobytes())
        self.views.append(view)
        accessor = {'bufferView': len(self.views) - 1, 'componentType': component, 'count': int(len(array)), 'type': kind}
        if normalized:
            accessor['normalized'] = True
        if bounds:
            flat = array.reshape(len(array), -1)
            accessor['min'] = [float(v) for v in flat.min(axis=0)]
            accessor['max'] = [float(v) for v in flat.max(axis=0)]
        self.accessors.append(accessor)
        return len(self.accessors) - 1

    def image(self, data):
        self.blob.extend(b'\0' * (-len(self.blob) % 4))
        self.views.append({'buffer': 0, 'byteOffset': len(self.blob), 'byteLength': len(data)})
        self.blob.extend(data)
        return len(self.views) - 1


def ground_shade():
    """The shade the dog leaves on the ground: a soft dark oval under it, darkest in the middle."""
    half_w, half_l, depth, lift, middle = GROUND_SHADE
    rim = 16
    ground = [(0.0, 0.0, depth)] + [(f * math.cos(2 * math.pi * k / rim), f * math.sin(2 * math.pi * k / rim), a)
                                    for f, a in ((0.45, depth * 0.72), (0.76, depth * 0.24), (1.0, 0.0)) for k in range(rim)]
    at = np.array([[x * half_w, lift, z * half_l + middle] for x, z, _ in ground], np.float32)
    rgba = np.array([[0.0, 0.0, 0.0, a] for _, _, a in ground])
    faces = [(0, 1 + (k + 1) % rim, 1 + k) for k in range(rim)]
    for r in range(2):
        a, b = 1 + r * rim, 1 + (r + 1) * rim
        for k in range(rim):
            j = (k + 1) % rim
            faces += [(a + k, a + j, b + j), (a + k, b + j, b + k)]
    return at, rgba, faces


def clip_poses(clip):
    pose_at, seconds, frames = CLIPS[clip]
    return np.linspace(0, seconds, frames + 1, dtype=np.float32), [pose_at(k / frames) for k in range(frames)] + [pose_at(0.0)]


def write_glb(body, texture):
    buffer = Buffer()
    index_of = {name: i for i, name in enumerate(JOINT_ORDER)}
    count = len(body['positions'])
    joint_ids = np.zeros((count, 4), np.uint8)
    joint_weights = np.zeros((count, 4), np.float32)
    for i, weights in enumerate(body['weights']):
        top = sorted(weights.items(), key=lambda item: (-item[1], index_of[item[0]]))[:4]
        total = sum(w for _, w in top)
        for k, (name, w) in enumerate(top):
            joint_ids[i, k], joint_weights[i, k] = index_of[name], w / total
    byte_weights = np.rint(joint_weights * 255).astype(np.int32)
    biggest = byte_weights.argmax(axis=1)
    byte_weights[np.arange(count), biggest] += 255 - byte_weights.sum(axis=1)
    rgba = np.c_[body['colours'], np.ones(count)]
    attributes = {
        'POSITION': buffer.add(body['positions'].astype(np.float32), 'VEC3', 5126, 34962, bounds=True),
        'NORMAL': buffer.add(body['normals'].astype(np.float32), 'VEC3', 5126, 34962),
        'TEXCOORD_0': buffer.add(body['uv'].astype(np.float32), 'VEC2', 5126, 34962),
        'COLOR_0': buffer.add(np.uint16(np.rint(rgba * 65535)), 'VEC4', 5123, 34962, normalized=True),
        'JOINTS_0': buffer.add(joint_ids, 'VEC4', 5121, 34962),
        'WEIGHTS_0': buffer.add(byte_weights.astype(np.uint8), 'VEC4', 5121, 34962, normalized=True)}
    indices = buffer.add(body['faces'].astype(np.uint16).reshape(-1, 1), 'SCALAR', 5123, 34963)
    ground_at, ground_rgba, ground_faces = ground_shade()
    ground_weights = np.zeros((len(ground_at), 4), np.float32); ground_weights[:, 0] = 1.0
    ground_attributes = {
        'POSITION': buffer.add(ground_at, 'VEC3', 5126, 34962, bounds=True),
        'NORMAL': buffer.add(np.tile(np.array([0.0, 1.0, 0.0], np.float32), (len(ground_at), 1)), 'VEC3', 5126, 34962),
        'COLOR_0': buffer.add(np.uint16(np.rint(ground_rgba * 65535)), 'VEC4', 5123, 34962, normalized=True),
        'JOINTS_0': buffer.add(np.zeros((len(ground_at), 4), np.uint8), 'VEC4', 5121, 34962),
        'WEIGHTS_0': buffer.add(ground_weights, 'VEC4', 5126, 34962)}
    ground_indices = buffer.add(np.array(ground_faces, np.uint16).reshape(-1, 1), 'SCALAR', 5123, 34963)
    nodes = [{'name': 'Dog', 'children': [1, 2]}, {'name': 'Body', 'mesh': 0, 'skin': 0}]
    first = len(nodes)
    for name in JOINT_ORDER:
        parent, position = JOINTS[name]
        offset = np.array(position, float) - (np.array(JOINTS[parent][1], float) if parent else 0.0)
        nodes.append({'name': name, 'translation': [float(v) for v in offset]})
    for name in JOINT_ORDER:
        parent = JOINTS[name][0]
        if parent:
            nodes[first + index_of[parent]].setdefault('children', []).append(first + index_of[name])
    inverse = np.tile(np.eye(4, dtype=np.float32), (len(JOINT_ORDER), 1, 1))
    for i, name in enumerate(JOINT_ORDER):
        inverse[i, 3, :3] = -BIND[name].astype(np.float32)          # column-major: translation in the last row
    skin = {'joints': [first + i for i in range(len(JOINT_ORDER))], 'skeleton': first,
            'inverseBindMatrices': buffer.add(inverse.reshape(-1, 16), 'MAT4', 5126)}
    animations = []
    for clip in CLIPS:
        times, poses = clip_poses(clip)
        time_accessor = buffer.add(times.reshape(-1, 1), 'SCALAR', 5126, bounds=True)
        samplers, channels = [], []
        for name in JOINT_ORDER[1:]:
            keys = np.array([quaternion(p.get(name, np.eye(3))) for p in poses], np.float32)
            for k in range(1, len(keys)):                    # the short way round between neighbouring keys
                if np.dot(keys[k], keys[k - 1]) < 0:
                    keys[k] = -keys[k]
            samplers.append({'input': time_accessor, 'output': buffer.add(keys, 'VEC4', 5126), 'interpolation': 'LINEAR'})
            channels.append({'sampler': len(samplers) - 1, 'target': {'node': first + index_of[name], 'path': 'rotation'}})
        rest = BIND['pelvis'] - BIND['root']
        moves = np.array([rest + p['pelvis_shift'] for p in poses], np.float32)
        samplers.append({'input': time_accessor, 'output': buffer.add(moves, 'VEC3', 5126), 'interpolation': 'LINEAR'})
        channels.append({'sampler': len(samplers) - 1, 'target': {'node': first + index_of['pelvis'], 'path': 'translation'}})
        animations.append({'name': clip, 'samplers': samplers, 'channels': channels})
    texture_view = buffer.image(texture)
    blob = bytes(buffer.blob) + b'\0' * (-len(buffer.blob) % 4)
    doc = {
        'asset': {'version': '2.0', 'generator': f'AeroDT {Path(TOOL).name} {VERSION}'},
        'scene': 0, 'scenes': [{'nodes': [0]}], 'nodes': nodes,
        'meshes': [{'name': 'Body', 'primitives': [{'attributes': attributes, 'indices': indices, 'material': 0, 'mode': 4},
                                                   {'attributes': ground_attributes, 'indices': ground_indices, 'material': 1, 'mode': 4}]}],
        'skins': [skin], 'animations': animations,
        'materials': [{'name': 'Dog', 'pbrMetallicRoughness': {'baseColorTexture': {'index': 0}, 'metallicFactor': 0.0, 'roughnessFactor': 0.88}},
                      {'name': 'GroundShade', 'pbrMetallicRoughness': {'baseColorFactor': [0.0, 0.0, 0.0, 1.0], 'metallicFactor': 0.0, 'roughnessFactor': 1.0},
                       'alphaMode': 'BLEND'}],
        'textures': [{'source': 0, 'sampler': 0}], 'images': [{'bufferView': texture_view, 'mimeType': 'image/png', 'name': 'face'}],
        'samplers': [{'magFilter': 9729, 'minFilter': 9987, 'wrapS': 33071, 'wrapT': 33071}],
        'bufferViews': buffer.views, 'accessors': buffer.accessors, 'buffers': [{'byteLength': len(blob)}]}
    text = json.dumps(doc, separators=(',', ':')).encode()
    text += b' ' * (-len(text) % 4)
    return (struct.pack('<4sII', b'glTF', 2, 12 + 8 + len(text) + 8 + len(blob)) + struct.pack('<I4s', len(text), b'JSON') + text
            + struct.pack('<I4s', len(blob), b'BIN\x00') + blob)


# ---- pictures, the record, the library ---------------------------------------------------------------------------

def render(body, texture, pose=None, size=(640, 480), turn=60.0, elevation=8.0, frame=(0.0, 0.27, 0.0, 0.70),
           sun=(0.45, 0.75, 0.48), ground=True):
    """A picture of the dog lit as the display lights it (its own normals, a constant and the sun). `turn` is the
    camera's bearing round the dog (0: in front of it, 90: at its left), `frame` the middle (x, y, z) of the picture
    and its height in metres."""
    import open3d as o3d
    positions = body['positions'] if pose is None else skinned(body['positions'], body['weights'], pose)
    normals = body['normals'] if pose is None else skinned_normals(body['normals'], body['weights'], pose)
    faces = body['faces']
    scene = o3d.t.geometry.RaycastingScene()
    scene.add_triangles(o3d.core.Tensor(positions.astype(np.float32)), o3d.core.Tensor(faces.astype(np.uint32)))
    w, h = size
    a, e = math.radians(turn), math.radians(elevation)
    forward = -np.array([math.sin(a) * math.cos(e), math.sin(e), math.cos(a) * math.cos(e)])
    right = unit(np.cross(forward, [0, 1, 0]))
    up = np.cross(right, forward)
    middle, height = np.array(frame[:3]), frame[3]
    eye = middle - forward * 5.0
    xs = ((np.arange(w) + 0.5) / w - 0.5) * height * w / h
    ys = (0.5 - (np.arange(h) + 0.5) / h) * height
    origin = eye[None, None] + xs[None, :, None] * right + ys[:, None, None] * up
    rays = np.concatenate([origin, np.broadcast_to(forward, origin.shape)], axis=2).astype(np.float32)
    hit = scene.cast_rays(o3d.core.Tensor(rays))
    ids = hit['primitive_ids'].numpy()
    ok = ids != scene.INVALID_ID
    image = np.full((h, w, 3), 0.86)
    if ground and forward[1] < -1e-3:                       # the ground, and the shade the dog leaves on it
        t = -origin[..., 1] / forward[1]
        g = origin + t[..., None] * forward
        half_w, half_l, depth, _, mid_z = GROUND_SHADE
        rr = np.hypot(g[..., 0] / half_w, (g[..., 2] - mid_z) / half_l)
        alpha = np.interp(rr, [0, 0.45, 0.76, 1.0], [depth, depth * 0.72, depth * 0.24, 0.0])
        on = (t > 0) & (t < hit['t_hit'].numpy())
        base = 0.72 ** 2.2 * (AMBIENT + SUNLIGHT * unit(sun)[1])
        image[on] = (np.clip(base * (1 - alpha[on]), 0, 1) ** (1 / 2.2))[:, None]
    tri = faces[ids[ok]]
    uvw = hit['primitive_uvs'].numpy()[ok]
    bary = np.c_[1 - uvw.sum(axis=1), uvw]
    colour = (body['colours'][tri] * bary[:, :, None]).sum(axis=1)
    uv = (body['uv'][tri] * bary[:, :, None]).sum(axis=1)
    tex = np.asarray(Image.open(io.BytesIO(texture)).convert('RGB'), float) / 255.0
    th, tw = tex.shape[:2]
    fx, fy = np.clip(uv[:, 0] * tw - 0.5, 0, tw - 1.001), np.clip(uv[:, 1] * th - 0.5, 0, th - 1.001)
    x0, y0 = fx.astype(int), fy.astype(int)
    tx, ty = (fx - x0)[:, None], (fy - y0)[:, None]
    texel = (tex[y0, x0] * (1 - tx) + tex[y0, x0 + 1] * tx) * (1 - ty) + (tex[y0 + 1, x0] * (1 - tx) + tex[y0 + 1, x0 + 1] * tx) * ty
    colour = colour * texel ** 2.2
    normal = (normals[tri] * bary[:, :, None]).sum(axis=1)
    normal /= np.maximum(np.linalg.norm(normal, axis=1, keepdims=True), 1e-9)
    lit = colour * (AMBIENT + SUNLIGHT * np.clip(normal @ unit(sun), 0, 1))[:, None]
    image[ok] = np.clip(lit, 0, 1) ** (1 / 2.2)
    return Image.fromarray(np.uint8(image * 255 + 0.5))


def measures(body):
    at = body['positions']
    start, count = body['head']
    torso = at[body['torso'][0]:sum(body['torso'])]
    withers = torso[np.abs(torso[:, 2] - 0.068) < 0.02]
    return {'height_m': float(at[:, 1].max()), 'head_top_m': float(at[start:start + count, 1].max()),
            'shoulder_height_m': float(withers[:, 1].max()), 'length_m': float(at[:, 2].max() - torso[:, 2].min()),
            'nose_z': float(at[:, 2].max()), 'rump_z': float(torso[:, 2].min()), 'tail_z': float(at[:, 2].min())}


def record(body, raw, thumbnail):
    sha = lambda data: hashlib.sha256(data).hexdigest()
    size = measures(body)
    return {
        'schema_version': 1, 'asset_id': ASSET_ID, 'category': CATEGORY, 'purpose': 'visual_only',
        'title': TITLE, 'representation': 'representative', 'aliases': ['companion_dog_01'],
        'source': {'provider': 'AeroDT', 'url': 'https://github.com/', 'original_file': TOOL, 'version': VERSION},
        'rights': {'label': 'project-authored', 'url': 'https://github.com/', 'credit': 'AeroDT', 'public_export': True,
                   'note': 'Generated by this repository\'s own tool from written dimensions; nothing acquired. No particular dog.'},
        'model': {'path': 'model.glb', 'bytes': len(raw), 'sha256': sha(raw)},
        'thumbnail': {'path': 'thumbnail.jpg', 'bytes': len(thumbnail), 'sha256': sha(thumbnail)},
        'conversion': {'operation': 'generated', 'note': f'Built by {TOOL} ({VERSION}).'},
        'validation': {'container': 'passed', 'gltf_validator': 'not_run', 'browser': 'not_run',
                       'browser_scope': 'Offline previews only (build_dog.render); not yet loaded in the dashboard\'s Cesium view.'},
        'display': {'scale_basis': 'Authored in metres at the dog\'s own size.', 'browser_measured_extent': round(size['height_m'], 3),
                    'native_height': round(size['height_m'], 3), 'reference_height_m': round(size['height_m'], 3),
                    'head_top_m': round(size['head_top_m'], 3), 'shoulder_height_m': round(size['shoulder_height_m'], 3), 'length_m': round(size['length_m'], 3),
                    'forward_axis': '+Z', 'role': 'pet'},
        'geometry': {'meshes': 1, 'materials': 2, 'animations': len(CLIPS), 'skins': 1, 'joints': len(JOINT_ORDER), 'required_extensions': [],
                     'native_coordinates': 'glTF right-handed +Y up; the dog faces +Z; paws at y = 0',
                     'physical_dimensions_verified': False, 'rendered_triangles': int(len(body['faces'])), 'vertices': int(len(body['positions']))},
        'animation_clips': list(CLIPS),
        'walk': {'speed_mps': WALK_MPS, 'cycle_s': round(WALK_S, 4), 'stride_m': STRIDE_M, 'duty_factor': DUTY,
                 'footfall_order': ['hind_l', 'fore_l', 'hind_r', 'fore_r']},
        'leash': dict(zip(('joint', 'bind_position_m'), leash_point())),
    }


def build(library=LIBRARY, preview=None):
    library = Path(library)
    body = assemble()
    texture = face_texture()
    raw = write_glb(body, texture)
    folder = library / CATEGORY / ASSET_ID
    folder.mkdir(parents=True, exist_ok=True)
    stream = io.BytesIO()
    render(body, texture, idle_pose(0.1), size=(480, 360), turn=38.0, elevation=10.0, frame=(0.0, 0.29, 0.03, 0.66)).save(stream, format='JPEG', quality=86)
    thumbnail = stream.getvalue()
    (folder / 'model.glb').write_bytes(raw)
    (folder / 'thumbnail.jpg').write_bytes(thumbnail)
    meta = record(body, raw, thumbnail)
    (folder / 'asset.json').write_bytes((json.dumps(meta, ensure_ascii=False, indent=2) + '\n').encode('utf-8'))
    (folder / 'attribution.txt').write_bytes(f"{meta['title']}\nAuthor: AeroDT (generated by {TOOL})\nRights: project-authored\n".encode('utf-8'))
    if preview:
        previews(body, texture, Path(preview))
    return {'bytes': len(raw), 'triangles': int(len(body['faces'])), 'vertices': int(len(body['positions'])), **measures(body)}


def previews(body, texture, out):
    out.mkdir(parents=True, exist_ok=True)
    stand = idle_pose(0.1)
    render(body, texture, stand, turn=90.0, elevation=4.0).save(out / 'side.png')
    render(body, texture, stand, turn=-90.0, elevation=4.0).save(out / 'side_right.png')
    render(body, texture, stand, turn=0.0, elevation=6.0, frame=(0.0, 0.29, 0.0, 0.62), size=(480, 480)).save(out / 'front.png')
    render(body, texture, stand, turn=180.0, elevation=12.0, frame=(0.0, 0.29, 0.0, 0.62), size=(480, 480)).save(out / 'back.png')
    render(body, texture, stand, turn=35.0, elevation=12.0).save(out / 'three_quarter.png')
    render(body, texture, stand, turn=145.0, elevation=25.0).save(out / 'three_quarter_back.png')
    render(body, texture, stand, turn=-40.0, elevation=40.0, size=(640, 480), frame=(0.0, 0.25, 0.0, 0.8)).save(out / 'from_above.png')
    head = world_matrices(stand)['head'][:3, 3] + [0, 0.02, 0.04]
    for name, turn, sun in (('head_front', 0.0, (0.45, 0.75, 0.48)), ('head_three_quarter', 35.0, (0.45, 0.75, 0.48)),
                            ('head_side', 90.0, (0.45, 0.75, 0.48)), ('head_away_from_sun', -35.0, (0.3, 0.7, -0.65))):
        render(body, texture, stand, turn=turn, elevation=6.0, frame=(*head, 0.20), size=(480, 480), sun=sun, ground=False).save(out / f'{name}.png')
    frames = 8
    sheet = Image.new('RGB', (480 * 4, 300 * 2), (220, 220, 220))
    for k in range(frames):
        sheet.paste(render(body, texture, walk_pose(k / frames), size=(480, 300), turn=90.0, elevation=3.0, frame=(0.0, 0.25, 0.0, 0.52)),
                    (480 * (k % 4), 300 * (k // 4)))
    sheet.save(out / 'walk_frames.png')
    render(body, texture, walk_pose(0.125), turn=40.0, elevation=12.0).save(out / 'walk_three_quarter.png')
    render(body, texture, sit_pose(0.0), turn=90.0, elevation=4.0).save(out / 'sit_side.png')
    render(body, texture, sit_pose(0.0), turn=35.0, elevation=10.0).save(out / 'sit_three_quarter.png')
    render(body, texture, sit_pose(0.0), turn=0.0, elevation=6.0, frame=(0.0, 0.29, 0.0, 0.62), size=(480, 480)).save(out / 'sit_front.png')
    sheet = Image.new('RGB', (480 * 3, 360), (220, 220, 220))
    for k, t in enumerate((0.25, 0.62, 0.85)):
        sheet.paste(render(body, texture, idle_pose(t), size=(480, 360), turn=30.0, elevation=10.0, frame=(0.0, 0.29, 0.03, 0.66)), (480 * k, 0))
    sheet.save(out / 'idle_frames.png')
    Image.open(io.BytesIO(texture)).save(out / 'face_texture.png')


def main():
    parser = argparse.ArgumentParser(description=__doc__.split('\n\n')[0])
    parser.add_argument('--library', type=Path, default=LIBRARY)
    parser.add_argument('--preview', type=Path, help='also write offline renders of poses and the face here')
    args = parser.parse_args()
    print(json.dumps(build(args.library, args.preview), indent=1))


if __name__ == '__main__':
    main()
