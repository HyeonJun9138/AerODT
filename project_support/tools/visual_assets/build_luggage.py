"""Build the luggage passengers carry across the vertiport deck: suitcases they pull, bags they hold.

The deck view (Cesium, a camera 2-40 m away) shows passengers walking between the terminal and the aircraft.
What they carry is made here, one small static GLB per item, so that nothing is acquired or vendored, and the
page attaches each item to a walking person every frame at that person's hand. So every item has one point that
matters more than its looks: the grip, where the hand closes.

What makes made luggage read as real rather than as a box is known, and each is done here on purpose:
  proportions  real sizes in metres: a 55 x 40 x 23 cm cabin case (airline sizing, wheels included), a 68 cm
               check-in case, a weekend duffel, a slim briefcase, a duty-free paper bag;
  form         a hard shell is a rounded box whose faces bulge a little and carry vertical grooves; the two
               halves meet at a zip line round the sides and over the top; a soft bag is a loaf that narrows to
               pillowed ends; nothing is a plain box;
  parts        the things a case is recognised by and nothing else: four double spinner wheels in round
               housings, the telescopic handle (two aluminium stages and a collar) drawn EXTENDED, the grip bar,
               a top and a side carry handle, a lock by the zip; on a duffel, two straps joined in a leather
               wrap, a zip along the top and a darker base; rope handles through eyelets on a paper bag;
  shade        the shade of each item's own creases is baked into its vertex colours (a hemisphere raycast of the
               item alone: it is carried, so no floor is baked in);
  finish       one opaque material: vertex colour and a 32x16 finish texture (roughness/metalness cells, the same
               cells as build_terminal_furniture.py): lacquered shell, satin aluminium, rubber, leather, canvas.

Conventions: glTF 2.0, +Y up, metres, +Z is the way the carrier walks.
  pull   (wheeled) the item stands upright, origin on the floor under the middle of its footprint. The handle side
         faces +Z (toward the walker); the page tilts it about the axis through `wheel_contact_m` (parallel to x),
         top toward +Z, so that the grip comes to the hand (about 35 degrees; `tilt_deg`). On the two +Z wheels.
  hand   origin AT the grip; the item hangs below it, its long side along z (the way the carrier walks) and its
         broad faces to +/-x (toward the carrier's leg).
`manifest.json` (schema_version 1) lists per item: file, sha256, bytes, triangles, size_m [x, z, y] of the model
as built (a pull item's height includes the extended handle), body_m [width, depth, height] of the item itself
as it is sold (a hand item's width runs along z), grip_m, carry, and for pull items wheel_contact_m, tilt_deg and
the grip's height above the floor at that tilt.

    python project_support/tools/visual_assets/build_luggage.py [--out <dir>] [--preview <dir>]

The output is the same bytes on every run (no clock, no unseeded randomness). Display only.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import math
import struct
import sys
from pathlib import Path

import numpy as np

HERE = Path(__file__).resolve().parent
if str(HERE) not in sys.path:
    sys.path.insert(0, str(HERE))
import build_terminal_furniture as furniture  # noqa: E402  (geometry helpers, finish cells, offline renderer)

ROOT = HERE.parents[2]
OUT = ROOT / 'digital_twin/model_library/visual_assets/procedural/luggage'
TOOL = 'project_support/tools/visual_assets/build_luggage.py'
VERSION = 'aerodt_luggage_20261123_r1'
TRIANGLE_BUDGET = 2500
BYTE_BUDGET = 150_000
TILT_DEG = 35.0                         # how far the page leans a pulled case toward the walker
AO_RADIUS = 0.10                        # how far a crease's shade reaches (m): these are small things
# The extended handle's grip, upright (m above the floor). Real telescopic handles reach about 1.0 m (cabin) and
# 1.05-1.1 m (check-in). The people of build_people.py hold their hands 0.77-0.81 m above the floor while walking,
# so these lengths bring a case to about TILT_DEG with its wheels on the floor; a longer handle would lie flatter.
CABIN_GRIP_Y, LARGE_GRIP_Y = 1.00, 1.06

S = furniture.Style
unit = furniture.unit


# ---- finishes and colours (sRGB) ---------------------------------------------------------------------------------
TRIM = S('#2a2c30', 'matte')            # moulded black plastic: wheel housings, handle housing, grips
GRIP = S('#232427', 'rubber')           # soft-touch grip bar
TYRE = S('#1b1c1e', 'rubber')
HUB = S('#62666b', 'matte')
ALU = S('#b7bcc0', 'steel')             # satin anodised aluminium handle stages
ZIP = S('#26272a', 'fabric')
LOCK = S('#3b3e42', 'matte')
BADGE = S('#c9ccce', 'chrome')
STEEL = S('#a9adb1', 'steel')

CABIN = {'graphite': '#3c3f44', 'silver': '#b8bcbf', 'navy': '#1f2c4a', 'coral': '#dd735d'}
LARGE = {'burgundy': '#6a2633', 'sage': '#7e937f'}
DUFFEL = {'navy': ('#2b3550', '#8a5a36'), 'olive': ('#5d6045', '#4a3022')}        # canvas, leather
SHOPPING = {'ivory': ('#ebe5d8', '#1f1f21', '#1c1c1d'), 'crimson': ('#931d2c', '#e6dccb', '#5e1420')}   # paper, band, rope


# ---- a mesh whose surfaces may be coloured vertex by vertex ------------------------------------------------------

class Mesh(furniture.Mesh):
    """furniture.Mesh (boxes, rounded boxes, lathes, flat pieces, frames) plus surfaces coloured per vertex."""

    def add(self, style, points, normals, tris):
        if isinstance(style, S):
            return super().add(style, points, normals, tris)
        styles = list(style)
        points, normals = np.asarray(points, float), np.asarray(normals, float)
        keep = []
        for a, b, c in tris:
            g = np.cross(points[b] - points[a], points[c] - points[a])
            if np.linalg.norm(g) < 1e-10:
                continue
            keep.append((a, b, c) if g @ (normals[a] + normals[b] + normals[c]) >= 0 else (a, c, b))
        if not keep:
            return
        r, t = self.frames[-1]
        pos, nrm, col, cell, idx = self.parts['solid']
        base = len(pos)
        pos.extend(points @ r.T + t)
        nrm.extend(normals @ r.T)
        col.extend([s.rgb for s in styles])
        cell.extend([s.cell for s in styles])
        idx.extend((base + a, base + b, base + c) for a, b, c in keep)

    def loft(self, rings, styles, caps=(None, None)):
        """A closed surface through rings of the same count (M x N x 3), each ring a closed loop. Normals are
        smooth, from the faces, turned outward from each ring's middle. `caps` (style or None at either end) close
        an end with a flat fan of its own vertices."""
        rings = np.asarray(rings, float)
        m, n = rings.shape[:2]
        points = rings.reshape(-1, 3)
        tris = []
        for i in range(m - 1):
            for j in range(n):
                a, b = i * n + j, i * n + (j + 1) % n
                tris += [(a, b, b + n), (a, b + n, a + n)]
        tris = np.array(tris)
        normal = np.zeros_like(points)
        face = np.cross(points[tris[:, 1]] - points[tris[:, 0]], points[tris[:, 2]] - points[tris[:, 0]])
        for k in range(3):
            np.add.at(normal, tris[:, k], face)
        normal /= np.maximum(np.linalg.norm(normal, axis=1, keepdims=True), 1e-12)
        middles = np.repeat(rings.mean(axis=1), n, axis=0)
        if ((points - middles) * normal).sum() < 0:
            normal = -normal
        self.add([s for row in styles for s in row], points, normal, [tuple(t) for t in tris])
        for end, style in zip((0, m - 1), caps):
            if style is None:
                continue
            ring = rings[end]
            centre = ring.mean(axis=0)
            other = rings[1 if end == 0 else m - 2].mean(axis=0)
            outward = unit(sum(np.cross(ring[j], ring[(j + 1) % n]) for j in range(n)))     # Newell: the loop's own plane
            if outward @ (centre - other) < 0:
                outward = -outward
            pts = np.vstack([ring, centre])
            self.add(style, pts, [outward] * len(pts), [(n, j, (j + 1) % n) for j in range(n)])

    def sweep(self, path, profile, normals2d, style, start_normal, caps=True):
        """A profile (K x 2 in the path's normal/binormal plane, with its own 2-D normals; repeat a corner with
        two normals to keep it sharp) carried along a path by parallel transport, starting with `start_normal`."""
        path = np.asarray(path, float)
        tangent = np.gradient(path, axis=0)
        tangent /= np.linalg.norm(tangent, axis=1, keepdims=True)
        frames = []
        n = unit(np.asarray(start_normal, float) - (np.asarray(start_normal, float) @ tangent[0]) * tangent[0])
        for t in tangent:
            n = unit(n - (n @ t) * t)
            frames.append((n, np.cross(t, n)))
        profile, normals2d = np.asarray(profile, float), np.asarray(normals2d, float)
        k = len(profile)
        points, normal = [], []
        for p, (nn, bb) in zip(path, frames):
            points += [p + u * nn + v * bb for u, v in profile]
            normal += [unit(a * nn + b * bb) for a, b in normals2d]
        tris = []
        for i in range(len(path) - 1):
            for j in range(k):
                a, b = i * k + j, i * k + (j + 1) % k
                tris += [(a, b, b + k), (a, b + k, a + k)]
        self.add(style, points, normal, tris)
        if caps:
            for end, sign in ((0, -1), (len(path) - 1, 1)):
                ring = [path[end] + u * frames[end][0] + v * frames[end][1] for u, v in profile]
                pts = ring + [path[end]]
                self.add(style, pts, [tangent[end] * sign] * len(pts), [(k, j, (j + 1) % k) for j in range(k)])


def spline(points, per=4):
    """A Catmull-Rom curve through the points, `per` pieces between neighbours (ends kept)."""
    p = [np.asarray(q, float) for q in points]
    p = [2 * p[0] - p[1]] + p + [2 * p[-1] - p[-2]]
    out = []
    for i in range(1, len(p) - 2):
        p0, p1, p2, p3 = p[i - 1], p[i], p[i + 1], p[i + 2]
        for s in range(per):
            t = s / per
            out.append(0.5 * ((2 * p1) + (-p0 + p2) * t + (2 * p0 - 5 * p1 + 4 * p2 - p3) * t * t + (-p0 + 3 * p1 - 3 * p2 + p3) * t ** 3))
    out.append(p[-2])
    return np.array(out)


def rounded_rect_profile(w, t, r, corner=2):
    """A rounded rectangle (w along the binormal, t along the normal) with smooth normals: straps, grips."""
    pts, nrm = [], []
    for cx, cy, a0 in ((t / 2 - r, w / 2 - r, 0), (-(t / 2 - r), w / 2 - r, 90), (-(t / 2 - r), -(w / 2 - r), 180), (t / 2 - r, -(w / 2 - r), 270)):
        for k in range(corner + 1):
            a = math.radians(a0 + 90 * k / corner)
            pts.append((cx + r * math.cos(a), cy + r * math.sin(a)))
            nrm.append((math.cos(a), math.sin(a)))
    return pts, nrm


def circle_profile(r, sides=8):
    a = [2 * math.pi * k / sides for k in range(sides)]
    return [(r * math.cos(x), r * math.sin(x)) for x in a], [(math.cos(x), math.sin(x)) for x in a]


# ---- a hard shell -----------------------------------------------------------------------------------------------

def shell_loop(a, b, rc, grooves, groove_w, zip_side, corner=3):
    """Samples round a rounded rectangle in the xz plane (half extents a, b; vertical edge radius rc): base point,
    outward normal, and what the sample is (groove centre on a broad face, the zip on a side, plain)."""
    out = []

    def face(axis_z, sign, along):
        # along: the coordinate values to emit in order (last excluded by the caller)
        for x in along:
            kind = 'groove' if any(abs(x - g) < 1e-9 for g in grooves) else 'plain'
            out.append(((x, sign * b) if axis_z else (sign * a, x), (0, sign) if axis_z else (sign, 0), kind, x))

    def broad(x0, x1):
        span = a - rc
        xs = set(np.round(np.linspace(-span, span, 3), 6))
        for g in grooves:
            xs |= {round(g - groove_w / 2, 6), round(g, 6), round(g + groove_w / 2, 6)}
        xs = sorted(x for x in xs if -span <= x <= span)
        return xs if x0 < x1 else xs[::-1]

    def side(z0, z1):
        span = b - rc
        zs = sorted(set(np.round(np.linspace(-span, span, 4), 6)) | ({-0.006, 0.0, 0.006} if zip_side else set()))
        return zs if z0 < z1 else zs[::-1]

    def arc(cx, cz, t0, t1):
        for k in range(corner):
            t = math.radians(t0 + (t1 - t0) * k / corner)
            out.append(((cx + rc * math.cos(t), cz + rc * math.sin(t)), (math.cos(t), math.sin(t)), 'corner', None))

    xs = broad(-1, 1); face(True, 1, xs[:-1]); arc(a - rc, b - rc, 90, 0)
    zs = side(1, -1); face(False, 1, zs[:-1]); arc(a - rc, -(b - rc), 0, -90)
    xs = broad(1, -1); face(True, -1, xs[:-1]); arc(-(a - rc), -(b - rc), -90, -180)
    zs = side(-1, 1); face(False, -1, zs[:-1]); arc(-(a - rc), b - rc, 180, 90)
    for i, (p, n, kind, coord) in enumerate(out):
        if kind == 'plain' and n[0] != 0 and zip_side and abs(coord) < 1e-9:
            out[i] = (p, n, 'zip', coord)
    return out


def hard_shell(m, a, b, y0, y1, colour, rc=0.05, rb=0.03, rt=0.045, grooves=(), groove_w=0.020, groove_d=0.0065,
               bulge=0.005, zip_style=ZIP):
    """A polycarbonate shell: rounded box from y0 to y1 (half extents a, b including the bulge of its broad faces),
    vertical grooves on both broad faces that fade over the edges, and a zip groove round the sides."""
    b0 = b - bulge
    loop = shell_loop(a, b0, rc, grooves, groove_w, zip_style is not None)
    mid = (y0 + y1) / 2
    straight = (y1 - rt) - (y0 + rb)
    rows = []                                             # (y, inset, groove fade, bulge fade)
    for psi in (0, 45, 90):
        s = math.sin(math.radians(psi))
        rows.append((y0 + rb * (1 - math.cos(math.radians(psi))), rb * (1 - s), max(0.0, (s - 0.55) / 0.45), 0.3 * s * s))
    for f in (0.3, 0.7):
        y = y0 + rb + straight * f
        rows.append((y, 0.0, 1.0, 1 - 0.7 * ((y - mid) / (straight / 2)) ** 2))
    for psi in (90, 55, 25, 0):
        s = math.sin(math.radians(psi))
        rows.append((y1 - rt * (1 - math.cos(math.radians(psi))), rt * (1 - s), max(0.0, (s - 0.55) / 0.45), 0.3 * s * s))
    rings, styles = [], []
    for y, inset, fade, swell in rows:
        ring, row = [], []
        for (px, pz), (nx, nz), kind, coord in loop:
            d = -inset
            if nz != 0 and kind in ('groove', 'plain'):
                d += swell * bulge * (1 - (coord / (a - rc)) ** 2)
                if kind == 'groove':
                    d -= groove_d * fade
            if kind == 'zip':
                d -= 0.003
            ring.append((px + nx * d, y, pz + nz * d))
            row.append(zip_style if kind == 'zip' else colour)
        rings.append(ring); styles.append(row)
    m.loft(rings, styles, caps=(colour, colour))
    if zip_style is not None:                             # the zip carries on over the top
        m.box((0, y1 + 0.0008, 0), (2 * (a - rt) + 0.004, 0.0016, 0.012), zip_style)
    return y1


def spinner(m, x, z, y_body):
    """One double spinner wheel: round housing under the shell corner, a short swivel, two rubber wheels."""
    m.lathe([(0.024, y_body + 0.012), (0.027, y_body - 0.004), (0.019, 0.047), (0.0, 0.047)], TRIM, sides=8, c=(x, 0, z))
    m.box((x, 0.036, z), (0.006, 0.026, 0.022), TRIM)
    r = 0.025
    for side in (-1, 1):
        x0, x1 = x + side * 0.0045, x + side * 0.0175
        m.tube([(x0, r, z), (x1, r, z)], r, TYRE, sides=9, caps=True)
        with m.at((x1 + side * 0.0004, r, z), yaw=90 * side):
            m.disc(0, 0, 0.012, 0, HUB, sides=6)


def telescopic_handle(m, half_span, z, y_top, grip_y):
    """The handle housing on the top, two aluminium stages and a collar each side, and the grip bar."""
    m.rbox((0, y_top + 0.005, z), (2 * half_span + 0.05, 0.014, 0.042), TRIM, 0.006)
    lower_top = y_top + 0.62 * (grip_y - y_top - 0.02)
    for side in (-1, 1):
        x = side * half_span
        m.box((x, (y_top + lower_top) / 2, z), (0.021, lower_top - y_top, 0.0135), ALU)
        m.box((x, lower_top + 0.006, z), (0.025, 0.014, 0.017), TRIM)
        m.box((x, (lower_top + grip_y) / 2, z), (0.0165, grip_y - lower_top, 0.0105), ALU)
    # the grip bar: fuller in the middle, where the hand is
    xs = np.linspace(-half_span - 0.022, half_span + 0.022, 7)
    path = [(x, grip_y, z) for x in xs]
    prof, nrm = rounded_rect_profile(0.034, 0.030, 0.011, corner=1)
    m.sweep(path, prof, nrm, GRIP, start_normal=(0, 0, 1))
    return np.array([0.0, grip_y, z])


def carry_bar(m, centre, length, axis, standoff, out):
    """A small moulded carry handle: a bar on two posts, standing `standoff` off the surface along `out`."""
    centre, axis, out = (np.asarray(v, float) for v in (centre, axis, out))
    ends = [centre - axis * length / 2, centre + axis * length / 2]
    path = spline([ends[0], ends[0] + out * standoff * 0.9 + axis * 0.012, centre + out * standoff,
                   ends[1] + out * standoff * 0.9 - axis * 0.012, ends[1]], per=2)
    prof, nrm = rounded_rect_profile(0.026, 0.012, 0.005, corner=1)
    m.sweep(path, prof, nrm, TRIM, start_normal=out)
    for e in ends:
        m.box(tuple(e + out * 0.002), (0.024, 0.024, 0.024) * (1 - np.abs(out)) + 0.006 * np.abs(out), TRIM)


def carrier(colour_hex, w, d, h, grooves, half_span, grip_y):
    """A hard-shell spinner case standing upright, handle side +Z, its telescopic handle extended."""
    m = Mesh()
    colour = S(colour_hex, 'paint')
    a, b = w / 2, d / 2
    y0 = 0.058                                             # the shell's underside, above the wheels
    hard_shell(m, a, b, y0, h, colour, grooves=grooves)
    wx, wz = a - 0.040, b - 0.040
    for sx in (-1, 1):
        for sz in (-1, 1):
            spinner(m, sx * wx, sz * wz, y0)
    zt = b - 0.042
    grip = telescopic_handle(m, half_span, zt, h, grip_y)
    carry_bar(m, (0, h + 0.002, -0.035), 0.13, (1, 0, 0), 0.026, (0, 1, 0))                  # top carry handle
    carry_bar(m, (-a - 0.001, y0 + 0.55 * (h - y0), 0.0), 0.13, (0, 1, 0), 0.016, (-1, 0, 0))  # side carry handle
    m.box((a + 0.0015, h - 0.11, -0.006 - 0.022), (0.006, 0.028, 0.036), LOCK)              # lock beside the zip
    m.box((0, h - 0.085, -b - 0.0005), (0.06, 0.012, 0.003), BADGE)                          # badge on the front
    contact = np.array([0.0, 0.0, wz])
    return m, dict(grip=grip, wheel_contact=contact, body=(w, d, h))


# ---- soft and paper bags (hanging from the grip at the origin) ---------------------------------------------------

def duffel(canvas_hex, leather_hex):
    """A weekend duffel: a loaf of canvas with pillowed ends, a leather base, a zip along the top, two straps from
    the broad sides joined in a leather wrap at the grip."""
    m = Mesh()
    canvas, leather = S(canvas_hex, 'fabric'), S(leather_hex, 'paint')
    L, W, H = 0.50, 0.26, 0.28
    top = -0.135                                           # the top of the bag below the grip
    bottom = top - H
    yc = (top + bottom) / 2
    a0 = W / 2 / 1.05                                       # half width before the sides swell
    base_t = 21.7                                          # where the leather base meets the canvas (degrees below level)
    ts = sorted(set(np.round(np.linspace(-90, 270, 33)[:-1], 4)) | {86.0, 94.0, 90.0, -base_t + 0.7, -base_t - 0.7,
                                                                    180 + base_t - 0.7, 180 + base_t + 0.7})

    def section(t, z, inset):
        c, s = math.cos(math.radians(t)), math.sin(math.radians(t))
        swell = 1 + 0.05 * (1 - (2 * z / L) ** 2)
        e = 2 / (2.6 if s > 0 else 4.5)                    # rounder over the top, flatter underneath
        x = a0 * swell * math.copysign(abs(c) ** e, c)
        y = (H / 2) * math.copysign(abs(s) ** e, s)
        ax, ay = 1 - inset / (a0 * swell), 1 - inset / (H / 2)
        return x * ax, yc + y * ay

    re = 0.055
    stations = []
    for psi in (0, 30, 56, 60, 64, 90):
        stations.append((-(L / 2 - re + re * math.cos(math.radians(psi))), re * (1 - math.sin(math.radians(psi)))))
    for z in (-0.13, -0.06, 0.0, 0.06, 0.13):
        stations.append((z, 0.0))
    for psi in (90, 64, 60, 56, 30, 0):
        stations.append(((L / 2 - re + re * math.cos(math.radians(psi))), re * (1 - math.sin(math.radians(psi)))))
    zip_dark = S('#1d1d1f', 'fabric')
    piping = S(leather_hex, 'paint').shade(0.75)
    rings, styles = [], []
    for k, (z, inset) in enumerate(stations):
        ring, row = [], []
        for t in ts:
            x, y = section(t, z, inset)
            ring.append((x, y, z))
            if abs(t - 90) < 1e-6 and 2 < k < len(stations) - 3:
                row.append(zip_dark)
            elif t < -base_t or t > 180 + base_t:
                row.append(leather)
            elif k in (3, len(stations) - 4):
                row.append(piping)                            # piping round the end panels
            else:
                row.append(canvas)
        rings.append(ring); styles.append(row)
    m.loft(rings, styles, caps=(canvas, canvas))
    # a zip pull near one end
    m.box((0.0, top + 0.004, 0.17), (0.010, 0.006, 0.028), STEEL)
    # the two straps: from leather tabs on each broad side, up and in, joined at the grip
    prof, nrm = rounded_rect_profile(0.026, 0.0045, 0.0018, corner=1)
    t_attach = 32.0
    for sx in (-1, 1):
        pts = []
        for sz in (-1, 1):
            x, y = section(t_attach if sx > 0 else 180 - t_attach, sz * 0.12, 0.0)
            x2, y2 = section((t_attach if sx > 0 else 180 - t_attach) + 3, sz * 0.12, 0.0)
            normal = unit(np.array([y2 - y, -(x2 - x), 0.0]) * (-1 if sx < 0 else 1))
            if normal[0] * sx < 0:
                normal = -normal
            p = np.array([x, y, sz * 0.12])
            end = [p - normal * 0.002, p + normal * 0.010 + np.array([0, 0.04, -sz * 0.005]),
                   np.array([sx * 0.055, -0.055, sz * 0.085]), np.array([sx * 0.010, -0.010, sz * 0.050]),
                   np.array([sx * 0.006, 0.0, sz * 0.022])]
            pts.append(end)
            with m.at(tuple(p + normal * 0.002)):
                m.box((0, 0.004, 0), (0.008, 0.05, 0.036), leather)
        path = spline(pts[0] + pts[1][::-1], per=2)
        m.sweep(path, prof, nrm, leather, start_normal=(sx, 0.3, 0))
    # the leather wrap that holds both straps together at the grip
    zs = np.linspace(-0.055, 0.055, 5)
    prof_c, nrm_c = circle_profile(0.0175, 10)
    m.sweep([(0, 0, z) for z in zs], prof_c, nrm_c, S(leather_hex, 'paint').shade(0.9), start_normal=(0, 1, 0))
    return m, dict(grip=np.zeros(3), body=(L, W, H))


def briefcase():
    """A slim leather briefcase: soft-cornered body, a pocket panel on each broad face, a zip along the top, a
    leather handle on two steel mounts."""
    m = Mesh()
    leather = S('#1f1d1d', 'paint')
    L, W, H = 0.42, 0.11, 0.31
    top = -0.068
    bottom = top - H
    hard_shell(m, W / 2, L / 2, bottom, top, leather, rc=0.022, rb=0.018, rt=0.026, grooves=(), bulge=0.0, zip_style=None)
    seam = S('#141313', 'paint')
    for sx in (-1, 1):                                      # pocket panels, a little proud, with a zip across
        m.rbox((sx * (W / 2 - 0.001), bottom + 0.13, 0), (0.008, 0.20, 0.34), S('#252323', 'paint'), 0.003)
        m.box((sx * (W / 2 + 0.003), bottom + 0.226, 0), (0.002, 0.006, 0.30), seam)
        m.box((sx * (W / 2 + 0.0045), bottom + 0.226, 0.13), (0.002, 0.016, 0.008), STEEL)
    m.box((0, top + 0.0006, 0), (0.012, 0.0012, L - 0.07), seam)                              # top zip
    for sz in (-1, 1):
        m.box((0, top + 0.004, sz * 0.078), (0.018, 0.010, 0.022), STEEL)                    # handle mounts
    prof, nrm = rounded_rect_profile(0.022, 0.013, 0.005, corner=2)
    path = spline([(0, top + 0.006, -0.078), (0, top + 0.035, -0.068), (0, -0.004, -0.040), (0, 0.0, 0.0),
                   (0, -0.004, 0.040), (0, top + 0.035, 0.068), (0, top + 0.006, 0.078)], per=3)
    m.sweep(path, prof, nrm, leather, start_normal=(0, 1, 0))
    for sx in (-1, 1):                                       # a small steel plate by the handle
        m.box((sx * (W / 2 + 0.0005), top - 0.035, 0), (0.002, 0.012, 0.05), BADGE)
    return m, dict(grip=np.zeros(3), body=(L, W, H))


def shopping_bag(paper_hex, band_hex, rope_hex):
    """A duty-free paper bag: laminated paper walls with folded-in gussets, a printed band, an open top showing
    tissue paper, and two rope loops through eyelets, held together at the grip."""
    m = Mesh()
    paper, band, rope = S(paper_hex, 'paint'), S(band_hex, 'paint'), S(rope_hex, 'fabric')
    inside = S(paper_hex, 'matte').shade(0.62)
    L, W, H = 0.32, 0.12, 0.38
    top = -0.165
    bottom = top - H
    x0, z0, crease = W / 2, L / 2, 0.011
    band_lo, band_hi = bottom + 0.075, bottom + 0.115
    rows = [(bottom, band_lo, paper), (band_lo, band_hi, band), (band_hi, top, paper)]
    for sx in (-1, 1):                                       # broad faces
        for y_a, y_b, style in rows:
            m.poly([(sx * x0, y_a, -z0), (sx * x0, y_a, z0), (sx * x0, y_b, z0), (sx * x0, y_b, -z0)], style, (sx, 0, 0))
        # a printed mark above the band: a plain rectangle and a rule, no lettering
        m.poly([(sx * (x0 + 0.0007), top - 0.10, -0.045), (sx * (x0 + 0.0007), top - 0.10, 0.045),
                (sx * (x0 + 0.0007), top - 0.075, 0.045), (sx * (x0 + 0.0007), top - 0.075, -0.045)], band, (sx, 0, 0))
        m.poly([(sx * (x0 + 0.0007), top - 0.115, -0.03), (sx * (x0 + 0.0007), top - 0.115, 0.03),
                (sx * (x0 + 0.0007), top - 0.111, 0.03), (sx * (x0 + 0.0007), top - 0.111, -0.03)], band, (sx, 0, 0))
    for sz in (-1, 1):                                       # gussets folded in along their middle
        for sx in (-1, 1):
            n = unit((sx * crease, 0, sz * x0))
            for y_a, y_b, style in rows:
                m.poly([(sx * x0, y_a, sz * z0), (0, y_a, sz * (z0 - crease)), (0, y_b, sz * (z0 - crease)), (sx * x0, y_b, sz * z0)], style, n)
    m.poly([(-x0, bottom, -z0), (x0, bottom, -z0), (x0, bottom, z0), (-x0, bottom, z0)], paper, (0, -1, 0))
    # inside walls, the rim, and the floor of the bag
    t = 0.0022
    xi, zi = x0 - t, z0 - t
    for sx in (-1, 1):
        m.poly([(sx * xi, bottom + t, -zi), (sx * xi, bottom + t, zi), (sx * xi, top, zi), (sx * xi, top, -zi)], inside, (-sx, 0, 0))
        m.poly([(sx * x0, top, -z0), (sx * x0, top, z0), (sx * xi, top, zi), (sx * xi, top, -zi)], paper, (0, 1, 0))
    for sz in (-1, 1):
        for sx in (-1, 1):
            n = unit((-sx * crease, 0, -sz * x0))
            m.poly([(sx * xi, bottom + t, sz * zi), (0, bottom + t, sz * (zi - crease)), (0, top, sz * (zi - crease)), (sx * xi, top, sz * zi)], inside, n)
            m.poly([(sx * x0, top, sz * z0), (0, top, sz * (z0 - crease)), (0, top, sz * (zi - crease)), (sx * xi, top, sz * zi)], paper, (0, 1, 0))
    m.poly([(-xi, bottom + t, -zi), (xi, bottom + t, -zi), (xi, bottom + t, zi), (-xi, bottom + t, zi)], inside, (0, 1, 0))
    # tissue paper standing up out of the opening (both sides of each sheet)
    tissue = S('#f4f2ee', 'matte')
    sheets = [((-0.03, -0.09), (0.02, 0.035), (0.035, -0.07)), ((-0.025, 0.08), (-0.01, 0.03), (0.03, 0.07)),
              ((0.03, -0.04), (-0.015, 0.0), (0.02, 0.05)), ((-0.035, 0.0), (0.0, -0.06), (0.01, 0.04))]
    for k, ((ax, az), (bx, bz), (cx, cz)) in enumerate(sheets):
        rise = (0.035, 0.028, 0.042, 0.03)[k]
        tri = np.array([(ax, top - 0.06, az), (bx, top + rise, bz), (cx, top - 0.06, cz)])
        n = unit(np.cross(tri[1] - tri[0], tri[2] - tri[0]))
        m.add(tissue, tri, [n] * 3, [(0, 1, 2)])
        m.add(tissue, tri, [-n] * 3, [(0, 2, 1)])
    # rope loops through eyelets on each broad face, pinched together at the grip
    prof, nrm = circle_profile(0.0042, 6)
    for sx in (-1, 1):
        ends = []
        for sz in (-1, 1):
            e = np.array([sx * (x0 + 0.0015), top - 0.032, sz * 0.055])
            with m.at(tuple(e), yaw=90 * sx):
                m.ring(0, 0, 0.0045, 0.0085, 0.0, STEEL.shade(0.85), sides=8)
            ends.append([e - np.array([sx * 0.004, 0, 0]), e + np.array([sx * 0.006, 0.012, 0]),
                         np.array([sx * (x0 + 0.004), top + 0.03, sz * 0.050]), np.array([sx * 0.030, -0.06, sz * 0.032]),
                         np.array([sx * 0.008, -0.012, sz * 0.014]), np.array([sx * 0.006, 0.0, sz * 0.006])])
        path = spline(ends[0] + ends[1][::-1], per=3)
        m.sweep(path, prof, nrm, rope, start_normal=(sx, 0, 0))
    return m, dict(grip=np.zeros(3), body=(L, W, H))


# ---- the catalogue ------------------------------------------------------------------------------------------------

def _cabin(name):
    return lambda: carrier(CABIN[name], 0.40, 0.23, 0.55, (-0.105, -0.035, 0.035, 0.105), 0.105, CABIN_GRIP_Y)


def _large(name):
    return lambda: carrier(LARGE[name], 0.46, 0.28, 0.68, (-0.14, -0.07, 0.0, 0.07, 0.14), 0.12, LARGE_GRIP_Y)


ITEMS = {}
for _n in CABIN:
    ITEMS[f'carrier_cabin_{_n}'] = ('pull', f'Cabin spinner case, {_n}', _cabin(_n), CABIN[_n])
for _n in LARGE:
    ITEMS[f'carrier_large_{_n}'] = ('pull', f'Large spinner case, {_n}', _large(_n), LARGE[_n])
for _n, (_c, _l) in DUFFEL.items():
    ITEMS[f'duffel_{_n}'] = ('hand', f'Weekend duffel, {_n}', (lambda c=_c, l=_l: duffel(c, l)), _c)
ITEMS['briefcase'] = ('hand', 'Slim leather briefcase, black', briefcase, '#1f1d1d')
for _n, (_p, _b, _r) in SHOPPING.items():
    ITEMS[f'shopping_bag_{_n}'] = ('hand', f'Duty-free paper bag, {_n}', (lambda p=_p, b=_b, r=_r: shopping_bag(p, b, r)), _p)


# ---- shade, file, manifest ----------------------------------------------------------------------------------------

def occlusion(positions, normals, faces, radius=AO_RADIUS, count=64):
    """How open each vertex is to the sky around it (the item alone, no floor), as a factor for its colour."""
    import open3d as o3d
    scene = o3d.t.geometry.RaycastingScene()
    scene.add_triangles(o3d.core.Tensor(positions.astype(np.float32)), o3d.core.Tensor(faces.astype(np.uint32)))
    i = np.arange(count) + 0.5
    r, phi = np.sqrt(i / count), i * math.pi * (3 - math.sqrt(5))
    samples = np.c_[r * np.cos(phi), r * np.sin(phi), np.sqrt(1 - i / count)]
    helper = np.where(np.abs(normals[:, 1:2]) < 0.9, [[0, 1.0, 0]], [[1.0, 0, 0]])
    tangent = np.cross(helper, normals); tangent /= np.linalg.norm(tangent, axis=1, keepdims=True)
    bitangent = np.cross(normals, tangent)
    direction = samples[None, :, 0:1] * tangent[:, None] + samples[None, :, 1:2] * bitangent[:, None] + samples[None, :, 2:3] * normals[:, None]
    origin = np.broadcast_to((positions + normals * 0.0015)[:, None], direction.shape)
    hit = scene.cast_rays(o3d.core.Tensor(np.concatenate([origin, direction], axis=2).astype(np.float32)))
    t = hit['t_hit'].numpy()
    back = (hit['primitive_normals'].numpy() * direction).sum(axis=2) > 0
    occluded = np.where(np.isfinite(t), np.clip(1 - t / radius, 0, 1), 0.0) ** 0.7
    occluded = np.where(back, occluded * 0.25, occluded)
    return np.round(0.45 + 0.55 * (1 - occluded.mean(axis=1)), 4)


def bake(mesh):
    pos, nrm, col, cell, idx = mesh.parts['solid']
    out = dict(positions=np.array(pos, float).reshape(-1, 3), normals=np.array(nrm, float).reshape(-1, 3),
               colours=np.array(col, float).reshape(-1, 3), cells=np.array(cell, int), faces=np.array(idx, int).reshape(-1, 3))
    out['normals'] /= np.maximum(np.linalg.norm(out['normals'], axis=1, keepdims=True), 1e-12)
    out['positions'] = np.round(out['positions'], 6) + 0.0
    shade = occlusion(out['positions'], out['normals'], out['faces'])
    out['colours'] = np.clip(out['colours'] * shade[:, None], 0, 1)
    return out


def write_glb(name, baked):
    buffer = furniture.Buffer()
    p = baked
    count = len(p['positions'])
    rgba = np.c_[p['colours'], np.ones(count)]
    attributes = {'POSITION': buffer.add(p['positions'].astype(np.float32), 'VEC3', 5126, 34962, bounds=True),
                  'NORMAL': buffer.add(p['normals'].astype(np.float32), 'VEC3', 5126, 34962),
                  'COLOR_0': buffer.add(np.uint16(np.rint(rgba * 65535)), 'VEC4', 5123, 34962, normalized=True),
                  'TEXCOORD_0': buffer.add(furniture.cell_uv(p['cells']), 'VEC2', 5126, 34962)}
    indices = buffer.add(p['faces'].astype(np.uint16).reshape(-1, 1), 'SCALAR', 5123, 34963)
    mr, _ = furniture.finish_textures()
    image = buffer.image(mr)
    blob = bytes(buffer.blob) + b'\0' * (-len(buffer.blob) % 4)
    doc = {
        'asset': {'version': '2.0', 'generator': f'AeroDT {Path(TOOL).name} {VERSION}'},
        'scene': 0, 'scenes': [{'nodes': [0]}], 'nodes': [{'name': name, 'mesh': 0}],
        'meshes': [{'name': name, 'primitives': [{'attributes': attributes, 'indices': indices, 'material': 0, 'mode': 4}]}],
        'materials': [{'name': 'finish', 'pbrMetallicRoughness': {'baseColorFactor': [1.0, 1.0, 1.0, 1.0], 'metallicFactor': 0.6,
                                                                  'roughnessFactor': 1.0, 'metallicRoughnessTexture': {'index': 0}}}],
        'textures': [{'source': 0, 'sampler': 0}], 'images': [{'bufferView': image, 'mimeType': 'image/png', 'name': 'finish_metal_rough'}],
        'samplers': [{'magFilter': 9728, 'minFilter': 9728, 'wrapS': 33071, 'wrapT': 33071}],
        'bufferViews': buffer.views, 'accessors': buffer.accessors, 'buffers': [{'byteLength': len(blob)}]}
    text = json.dumps(doc, separators=(',', ':')).encode()
    text += b' ' * (-len(text) % 4)
    return (struct.pack('<4sII', b'glTF', 2, 12 + 8 + len(text) + 8 + len(blob)) + struct.pack('<I4s', len(text), b'JSON') + text
            + struct.pack('<I4s', len(blob), b'BIN\x00') + blob)


def tilted(point, pivot, degrees):
    """A point of a pull item after the page leans it `degrees` toward +Z about the axis through `pivot`."""
    r = furniture.rot(pitch=degrees)
    return r @ (np.asarray(point, float) - pivot) + pivot


def r3(v):
    return [round(float(x), 3) + 0.0 for x in v]


def make(name):
    carry, title, builder, colour = ITEMS[name]
    mesh, info = builder()
    return carry, title, colour, bake(mesh), info


def build(out=OUT, names=None):
    out = Path(out)
    out.mkdir(parents=True, exist_ok=True)
    entries, models = {}, {}
    for name in names or ITEMS:
        carry, title, colour, baked, info = make(name)
        raw = write_glb(name, baked)
        triangles = len(baked['faces'])
        if triangles > TRIANGLE_BUDGET:
            raise SystemExit(f'{name}: {triangles} triangles is over the budget of {TRIANGLE_BUDGET}')
        if len(raw) > BYTE_BUDGET:
            raise SystemExit(f'{name}: {len(raw)} bytes is over the budget of {BYTE_BUDGET}')
        lo, hi = baked['positions'].min(axis=0), baked['positions'].max(axis=0)
        (out / f'{name}.glb').write_bytes(raw)
        entry = {'title': title, 'file': f'{name}.glb', 'sha256': hashlib.sha256(raw).hexdigest(), 'bytes': len(raw),
                 'triangles': int(triangles), 'carry': carry, 'colour': colour,
                 'size_m': r3([hi[0] - lo[0], hi[2] - lo[2], hi[1] - lo[1]]),
                 'bounds_m': {'min': r3(lo), 'max': r3(hi)},
                 'body_m': r3(info['body']), 'grip_m': r3(info['grip'])}
        if carry == 'pull':
            contact = info['wheel_contact']
            grip_t = tilted(info['grip'], contact, TILT_DEG)
            entry.update(wheel_contact_m=r3(contact), tilt_deg=TILT_DEG, grip_height_at_tilt_m=round(float(grip_t[1]), 3),
                         grip_from_wheels_m=round(float(np.linalg.norm(info['grip'] - contact)), 3))
        else:
            entry.update(long_axis='z', hang_m=round(float(-lo[1]), 3))
        entries[name] = entry
        models[name] = baked
    manifest = {
        'schema_version': 1,
        'generator': f'{TOOL} ({VERSION})',
        'purpose': 'visual_only',
        'conventions': {
            'units': 'metres', 'up': '+Y', 'forward': '+Z: the way the carrier walks',
            'pull': 'stands upright; origin on the floor under the middle of the footprint; handle side faces +Z; the page '
                    'leans it toward +Z (top toward the walker) about the x-parallel axis through wheel_contact_m so that '
                    'grip_m reaches the hand; at tilt_deg the grip is grip_height_at_tilt_m above the floor',
            'hand': 'origin at the grip; hangs below it (to y = -hang_m); long side along z, broad faces to +/-x',
            'size_m': '[x, z, y] extent of the model as built (pull: includes the extended handle)',
            'body_m': '[width, depth, height] of the item itself as sold (pull: shell and wheels; hand: width along z, depth along x)',
            'grip_m': '[x, y, z] where the hand closes, in the model frame (centre of the grip bar, wrap or handle)',
            'wheel_contact_m': '[x, y, z] middle of the two +Z wheels where they touch the floor'},
        'materials': {'finish': 'one opaque PBR material: vertex colour with baked occlusion (no floor), a 32x16 finish '
                                'texture of roughness/metalness cells (the cells of build_terminal_furniture.py)'},
        'items': entries,
    }
    (out / 'manifest.json').write_bytes((json.dumps(manifest, ensure_ascii=False, indent=2) + '\n').encode('utf-8'))
    return manifest, models


# ---- pictures (offline, lit as the display lights a model) ---------------------------------------------------------

def _world(parts):
    """World arrays of (baked, rotation, translation) pieces, in render()'s form."""
    pos, nrm, col, cell, faces, offset = [], [], [], [], [], 0
    for baked, r, t in parts:
        pos.append(baked['positions'] @ r.T + t); nrm.append(baked['normals'] @ r.T)
        col.append(baked['colours']); cell.append(baked['cells']); faces.append(baked['faces'] + offset)
        offset += len(baked['positions'])
    empty = dict(positions=np.zeros((0, 3)), normals=np.zeros((0, 3)), colours=np.zeros((0, 3)), cells=np.zeros(0, int), faces=np.zeros((0, 3), int))
    return {'solid': dict(positions=np.vstack(pos), normals=np.vstack(nrm), colours=np.vstack(col), cells=np.concatenate(cell),
                          faces=np.vstack(faces)), 'glass': empty}


_FIGURES = {}


def _figure(asset):
    if asset not in _FIGURES:
        import io
        from PIL import Image
        import build_people as people
        spec = people.CAST[asset]
        body = people.assemble(spec)
        texture = np.asarray(Image.open(io.BytesIO(people.face_texture(spec))).convert('RGB'), float) / 255.0
        th, tw = texture.shape[:2]
        uv = body['uv']
        texel = texture[np.clip((uv[:, 1] * th).astype(int), 0, th - 1), np.clip((uv[:, 0] * tw).astype(int), 0, tw - 1)]
        _FIGURES[asset] = (people, spec, body, texel)
    return _FIGURES[asset]


def _person(pose_name='idle', t=0.1, asset='aerodt_person_01'):
    """The scale figure of build_people.py, posed, as a renderable piece; and where its hands close."""
    people, spec, body, texel = _figure(asset)
    pose = people.clip_pose(spec, pose_name)(t)
    positions = people.skinned(body['positions'], body['weights'], body['joints'], pose, body['scale'])
    normals = people.skinned_normals(body['normals'], body['weights'], body['joints'], pose)
    baked = dict(positions=positions, normals=normals, colours=body['colours'] * texel ** 2.2,
                 cells=np.full(len(positions), furniture.FINISHES['fabric'][0]), faces=body['faces'])
    joints, scale = body['joints'], body['scale']
    world = people.world_matrices(joints, pose, scale)
    hands = {}
    for side in 'lr':
        wrist, elbow = np.array(joints[f'wrist_{side}'][1]) * scale, np.array(joints[f'elbow_{side}'][1]) * scale
        palm = wrist + 0.075 * unit(wrist - elbow)
        mtx = world[f'wrist_{side}']
        hands[side] = mtx[:3, :3] @ (palm - wrist) + mtx[:3, 3]
    return baked, hands


def _pull_pose(info_or_entry, hand):
    """Rotation and translation that lean a pull item so its grip is at `hand` with its wheels on the floor."""
    grip, contact = np.asarray(info_or_entry['grip_m'], float), np.asarray(info_or_entry['wheel_contact_m'], float)
    lo_d, hi_d = 0.0, 85.0
    for _ in range(60):
        mid = (lo_d + hi_d) / 2
        if (furniture.rot(pitch=mid) @ (grip - contact))[1] > hand[1]:
            lo_d = mid
        else:
            hi_d = mid
    r = furniture.rot(pitch=(lo_d + hi_d) / 2)
    pivot = hand - r @ (grip - contact)
    return r, pivot - r @ contact, (lo_d + hi_d) / 2


def preview(manifest, models, folder):
    from PIL import Image, ImageDraw
    folder = Path(folder)
    folder.mkdir(parents=True, exist_ok=True)
    items = manifest['items']
    eye3 = np.eye(3)
    paths = []
    # 1. a line-up beside the 1.75 m figure: pull items upright, hand items set down on their bottoms
    person, hands = _person('idle', 0.1)
    parts, x = [(person, eye3, np.zeros(3))], 0.55
    labels = []
    for name, e in items.items():
        lo, hi = np.array(e['bounds_m']['min']), np.array(e['bounds_m']['max'])
        width = hi[0] - lo[0]
        x += width / 2 + 0.08
        parts.append((models[name], eye3, np.array([x - (lo[0] + hi[0]) / 2, -lo[1], 0.0])))
        labels.append((name, x))
        x += width / 2
    world = _world(parts)
    span = x + 0.6
    scale = 1900 / span
    size = (1900, 700)
    img = furniture.render(world, size, (span / 2 - 0.45, 0.62, 0.0), 30.0, elevation=8.0, azimuth=0.0, scale=scale)
    draw = ImageDraw.Draw(img)
    for name, lx in labels:
        draw.text((int((lx - (span / 2 - 0.45)) * scale + size[0] / 2) - 30, size[1] - 40 - (labels.index((name, lx)) % 2) * 14), name, fill=(20, 20, 20))
    draw.text((8, 8), 'scale: aerodt_person_01 (1.77 m); floor tiles 1.2 m', fill=(20, 20, 20))
    img.save(folder / 'luggage_lineup.png'); paths.append(folder / 'luggage_lineup.png')
    # 2. carried: walking figures pulling cases, holding bags (as the page will attach them)
    scenes = [('carrier_cabin_coral', 'walk', 0.5, 'r'), ('carrier_large_sage', 'walk', 0.5, 'r'), ('duffel_navy', 'idle', 0.1, 'r'),
              ('shopping_bag_crimson', 'idle', 0.1, 'r'), ('briefcase', 'walk', 0.25, 'r'), ('carrier_cabin_navy', 'walk', 0.5, 'r')]
    parts = []
    for k, (name, pose_name, t, side) in enumerate(scenes):
        body, hands = _person(pose_name, t)
        offset = np.array([(k - 2.5) * 1.15, 0.0, 0.0])
        parts.append((body, eye3, offset))
        hand = hands[side] + offset
        e = items[name]
        if e['carry'] == 'pull':
            r, t_vec, tilt = _pull_pose(e, hand)
            parts.append((models[name], r, t_vec))
        else:
            parts.append((models[name], eye3, hand))
    world = _world(parts)
    for fname, target, dist, el, az, fov, sz in (('luggage_carried_near.png', (0, 0.8, 0), 7.5, 14.0, 62.0, 45.0, (1600, 900)),
                                               ('luggage_carried_back.png', (0, 0.8, 0), 7.5, 18.0, 150.0, 45.0, (1600, 900)),
                                               ('luggage_carried_far.png', (0, 0.6, 0), 30.0, 35.0, 40.0, 22.0, (1600, 900)),
                                               ('luggage_carried_side.png', (2.75, 0.7, -0.3), 3.6, 8.0, 115.0, 40.0, (1200, 900))):
        furniture.render(world, sz, target, dist, el, az, fov=fov).save(folder / fname)
        paths.append(folder / fname)
    # 3. close-ups: each item from the front quarter and the back quarter
    names = list(items)
    tile = (420, 420)
    sheet = Image.new('RGB', (tile[0] * 4, tile[1] * math.ceil(len(names) / 2)), (200, 202, 205))
    draw = ImageDraw.Draw(sheet)
    for k, name in enumerate(names):
        e = items[name]
        lo, hi = np.array(e['bounds_m']['min']), np.array(e['bounds_m']['max'])
        lift = np.array([0, -lo[1], 0]) if e['carry'] == 'hand' else np.zeros(3)
        w = _world([(models[name], eye3, lift)])
        target = (lo + hi) / 2 + lift
        extent = float(np.max(hi - lo))
        for j, az in enumerate((-35.0, 145.0)):
            img = furniture.render(w, tile, target, 30.0, 18.0, az, scale=tile[1] * 0.82 / extent)
            col = (k % 2) * 2 + j
            sheet.paste(img, (col * tile[0], (k // 2) * tile[1]))
        draw.text(((k % 2) * 2 * tile[0] + 8, (k // 2) * tile[1] + 6), name, fill=(20, 20, 20))
    sheet.save(folder / 'luggage_closeup.png'); paths.append(folder / 'luggage_closeup.png')
    return paths


def main():
    parser = argparse.ArgumentParser(description=__doc__.split('\n\n')[0])
    parser.add_argument('--out', type=Path, default=OUT)
    parser.add_argument('--preview', type=Path, help='also write preview sheets here')
    args = parser.parse_args()
    manifest, models = build(args.out)
    for name, e in manifest['items'].items():
        extra = f"  grip@{TILT_DEG:.0f}deg {e['grip_height_at_tilt_m']:.2f} m" if e['carry'] == 'pull' else f"  hangs {e['hang_m']:.2f} m"
        print(f"{name:24s} {e['carry']:5s} {e['triangles']:5d} tris {e['bytes']:7d} B  size {e['size_m']}  grip {e['grip_m']}{extra}")
    if args.preview:
        for path in preview(manifest, models, args.preview):
            print(path)


if __name__ == '__main__':
    main()
