"""Build the KP-2A cockpit: an instrument panel, glareshield, side consoles, pedals and an
overhead panel laid out from the pilot's eye, and publish it into the KP-2A flight visual.

Laid out the way a single-pilot eVTOL cockpit is engineered, in real metres from the design
eye point (the cockpit record's `eye`), then written in the flight model's own units (the
model was drawn 1.79546 times its file size when this was laid out; since 2026-12-14 it is
drawn at its true size, 1.36020 times, kp2a_scale.py, so the panel is drawn 0.76 as large
as laid out). The airframe was not drawn for this cockpit, so the skin and glazing
are measured by casting rays at them (glb_scene.py) and every part keeps clear of them.
At the true size a full-size pilot sits with his eye at EYE, 0.27 m higher than the design
eye of the layout (2026-12-14). The panel is raised PANEL_RAISE so he sees the displays 32
degrees below the horizon, within 21 degrees of square, and the nose 20 degrees over the
glareshield (from LAYOUT_EYE the layout gave 26, 14 and 15), and his head would stand in the
overhead panel: the overhead box is
moved forward of his forehead and up to the windscreen header (OVERHEAD_SHIFT).

Engineering choices (each a constant below):
  - The three displays stay where the cockpit record has them across, but sit lower and lean
    back 12 degrees, so the pilot sees them within 15 degrees of square and the glareshield
    leaves 15 degrees of over-the-nose view: a helicopter-class down view for landing.
  - A short hooded glareshield carries the flight-guidance mode panel; master warning and
    caution sit at the left of the primary display, in the pilot's primary field of view.
  - The lower panel carries the standby display, emergency switches and the mission display
    (the dashboard's own console, drawn there by the page).
  - The inceptors go where an eVTOL has them: a side-stick on the right console and the
    thrust lever on the left, each at the end of an armrest. The page draws and moves both;
    this records where (`cockpit.controls`). The legs reach straight to the pedals.
  - The overhead panel, above and ahead of the head within reach, carries power, propulsion,
    lights and environment switches and the ballistic parachute handle.

The flight model is rebuilt from the refined model (left untouched) through the existing
batching (publish_kp2a_batched_visual.py); the cockpit before batching is kept in
data/workspace/visual_assets/kp2a_cockpit/. Run this after build_kp2a_refined_visual.py.

    python project_support/tools/visual_assets/build_kp2a_cockpit.py --check   # build, report, publish nothing
    python project_support/tools/visual_assets/build_kp2a_cockpit.py           # build and publish
"""
from __future__ import annotations

import argparse
import copy
import hashlib
import json
import math
import struct
import sys
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
from aircraft_surfaces import Gltf, Mesh, Surface, fan, grid, lathe, unit  # noqa: E402
from cockpit_paint import CockpitPaint  # noqa: E402
from glb_scene import accessor, cast, read_glb, triangles, world_matrices  # noqa: E402
from kp2a_scale import METRES_PER_UNIT  # noqa: E402

ROOT = Path(__file__).resolve().parents[3]
TOOL = 'project_support/tools/visual_assets/build_kp2a_cockpit.py'
ASSET = ROOT / 'digital_twin/model_library/visual_assets/aircraft/civilian/kp2a'
REFINED = ASSET / 'flight_kp2a_refined_model.glb'
BATCHED = ASSET / 'flight_kp2a_batched_model.glb'
WORK = ROOT / 'data/workspace/visual_assets/kp2a_cockpit'
VERSION = 'kp2a_cockpit_20261121'
DEG = math.pi / 180

# ---- the frame: design eye, scale, panel face ----------------------------------------------

LAYOUT_EYE = np.array([1.80, 1.14, 0.0])   # the design eye the panel was laid out from (file units)
EYE = np.array([1.87597, 1.35316, 0.0])    # the eye of the full-size pilot as seated (kp2a_cabin_people), cockpit.eye
SCALE = METRES_PER_UNIT                    # metres per file unit (display / measured extent)
MM = 1.0 / SCALE / 1000.0                  # file units per millimetre
TILT = 12.0 * DEG                          # displays lean back from vertical
UPF = np.array([math.sin(TILT), math.cos(TILT), 0.0])        # up the panel face
TOWARD = np.array([-math.cos(TILT), math.sin(TILT), 0.0])    # out of the face, at the pilot
RIGHT = np.array([0.0, 0.0, 1.0])
PANEL_RAISE = 0.190                        # 0.26 m, for the full-size pilot (2026-12-14)
F0 = np.array([2.300, 0.897 + PANEL_RAISE, 0.0])   # centre of the NAV display (was 2.3012, 0.932; 0.897 until 2026-12-14)
SCREEN_W, SCREEN_H = 0.184, 0.144          # display size kept from the cockpit record
SCREEN_B = {'pfd': -0.207, 'nav': 0.0, 'system': 0.207}
CLOCK_A, CLOCK_B = 0.024, 0.3375           # up and right from NAV on the sloping panel
MISSION_HALF_W, MISSION_HALF_H = 0.184, 0.036
MISSION_B, MISSION_A = 0.1035, -0.138
PANEL_FACE = 0.0004
MISSION_RIM, MISSION_GLASS = 0.004, -0.0035
STANDBY_B, STANDBY_A = -0.255, -0.122
STANDBY_HALF_W, STANDBY_HALF_H, STANDBY_GLASS = 0.031, 0.029, 0.0021
PANEL_W = 0.365                            # half width of the panel face
A_BOT, A_TOP = -0.205, 0.104               # panel face from its foot to the glareshield
HOOD = 0.025                               # glareshield lip over the displays
DASH_DEPTH = 0.19                          # panel body from its face toward the glazing

# Inceptors: the forward end of each armrest. Console tops are at CONSOLE_TOP.
CONSOLE_X = (1.70, 2.16)
CONSOLE_IN, CONSOLE_OUT = 0.255, 0.465
CONSOLE_TOP = 0.800
CONSOLE_FOOT = 0.56                        # lowest a console reaches, where the sill leaves room
CONSOLE_WALL = 0.016                       # clearance between a console and the skin beside it
CONSOLE_MIN_WIDTH = 0.05                   # narrowest a console is worth building
# Mount the two pivots at the inboard end of the side console adapter.
STICK = np.array([1.905, CONSOLE_TOP + 0.013, 0.305])
THROTTLE = np.array([1.905, CONSOLE_TOP + 0.015, -0.305])
PEDAL_Z = 0.112
OVERHEAD_X = (1.800, 1.990)                # the panel's own frame, as laid out (its paint and switches are drawn in it)
OVERHEAD_Z = 0.205
OVERHEAD_BOTTOM = 1.350
OVERHEAD_ROOF = 1.395                      # a slim box: shifted, its top is 1.50, under the roof lining at the front
# 2026-12-14: drawn where it clears the full-size pilot: 4 cm ahead of his forehead and 2 cm below the windscreen
# header (file units; the panel spans x 1.93 to 2.12, its face at y 1.455, 0.15 m above the eye).
OVERHEAD_SHIFT = np.array([0.130, 0.105, 0.0])


def face(a, b, d=0.0):
    """A point on the panel face: `a` up the face, `b` across (to the right), `d` toward the pilot."""
    return F0 + a * UPF + b * RIGHT + d * TOWARD


# ---- the airframe around it ----------------------------------------------------------------

INTERIOR_PREFIX = ('Cabin_', 'Premium_', 'detailed_cabin', 'AeroDT_Cabin', 'KP2A_sidestick', 'KP2A_instrument',
                   'KP2A_cockpit', 'KP2A_boarding', 'KP2A_cabin', 'KP2A_fixed_sill', 'KP2A_door_panel',
                   'KP2A_service', 'Cockpit_')


class Envelope:
    """The skin and glazing near the cockpit, to keep every part clear of them."""

    def __init__(self, doc, blob):
        skin = triangles(doc, blob, lambda n, m: not n.startswith(INTERIOR_PREFIX))
        lo, hi = skin.min(axis=1), skin.max(axis=1)
        near = (hi[:, 0] > 1.4) & (lo[:, 0] < 3.0) & (lo[:, 1] < 1.8) & (np.abs(skin[:, :, 2]).min(axis=1) < 0.9)
        self.skin = skin[near]

    def half(self, x, y):
        """Half width of the cabin at (x, y): the nearer of the two sides."""
        return min(cast(self.skin, (x, y, 0.0), (0, 0, 1)), cast(self.skin, (x, y, 0.0), (0, 0, -1)))

    def floor(self, x, z=0.0):
        return 1.2 - cast(self.skin, (x, 1.2, z), (0, -1, 0))

    def ahead(self, y, z=0.0, x=1.8):
        return x + cast(self.skin, (x, y, z), (1, 0, 0))


# ---- small geometry ------------------------------------------------------------------------

def rounded_rect(hu, hv, r, n=5, cu=0.0, cv=0.0):
    """A closed rounded rectangle (u, v), counter-clockwise from the right edge."""
    r = min(r, hu * 0.999, hv * 0.999)
    pts = []
    for (sx, sy), a0 in (((1, 1), 0.0), ((-1, 1), 90.0), ((-1, -1), 180.0), ((1, -1), 270.0)):
        c = (cu + sx * (hu - r), cv + sy * (hv - r))
        for k in range(n):
            t = (a0 + 90.0 * k / (n - 1)) * DEG
            pts.append((c[0] + r * math.cos(t), c[1] + r * math.sin(t)))
    return np.array(pts)


def ring_loft(rows, uv=None, cap_first=None, cap_last=None):
    """A closed tube through rows of points (each row one closed loop, same count).
    uv(P) gives texture coordinates; caps are flat fans with the given outward normals."""
    P = np.array(rows)
    centre = P.mean(axis=(0, 1))
    UV = np.zeros((P.shape[0], P.shape[1] + 1, 2)) if uv is None else np.concatenate([uv(P), uv(P[:, :1])], axis=1)
    out = [grid(P, UV, wrap=True, outward=lambda Q: Q - centre)]
    for cap, k in ((cap_first, 0), (cap_last, -1)):
        if cap is not None:
            loop = P[k]
            out.append(fan(loop, cap, np.zeros((len(loop), 2)) if uv is None else uv(loop[None])[0]))
    return out


def rounded_box(center, size, r, axes=(RIGHT, np.array([0, 1.0, 0]), np.array([1.0, 0, 0])), n=4, uv=None):
    """A box with rounded edges along its first axis: size (u, v, w) along axes (u is the
    extrusion; v, w the rounded section)."""
    eu, ev, ew = (unit(a) for a in axes)
    loop = rounded_rect(size[1] / 2, size[2] / 2, r, n)
    c = np.asarray(center, float)
    rows = [[c + s * size[0] / 2 * eu + p[0] * ev + p[1] * ew for p in loop] for s in (-1, 1)]
    return ring_loft(rows, uv=uv, cap_first=-eu, cap_last=eu)


def cylinder_along(base, axis, r0, r1, length, segments=20, ribs=0, rib_depth=0.0):
    """A turned part from `base` along `axis`: radius r0 at the base to r1 at the end,
    optionally with grip ribs, closed at the end."""
    ax = unit(axis)
    up = np.array([0, 1.0, 0]) if abs(ax[1]) < 0.9 else np.array([1.0, 0, 0])
    xs = np.array([0.0, length * 0.02, length * 0.98, length])
    rs = np.array([r0, r0, r1, 0.0])
    if ribs:
        xs = np.linspace(0, length, 6)
        rs = np.linspace(r0, r1, 6)
        rs[-1] = 0.0
    surf = lathe(xs, rs, origin=base, axis=ax, up=up, segments=segments)
    if ribs:
        rings = surf.P.reshape(len(xs), segments + 1, 3)
        th = np.linspace(0, 2 * math.pi, segments + 1)
        bump = 1 + rib_depth * (np.cos(th * ribs) > 0.3)
        centre = base + np.outer(xs, ax)
        rings[:] = centre[:, None, :] + (rings - centre[:, None, :]) * bump[None, :, None]
        surf.P = rings.reshape(-1, 3)
    return surf


# ---- the parts -----------------------------------------------------------------------------

def panel_uv(points):
    """Panel texture coordinates from a point's place on the face (a, b)."""
    rel = np.asarray(points) - F0
    a = rel @ UPF
    b = rel @ RIGHT
    return np.stack([(b + 0.38) / 0.76, (0.135 - a) / 0.35], -1)


def mission_contour(margin, depth):
    """One contour of the recessed display, in the same corner order as the dashboard front."""
    loop = rounded_rect(MISSION_HALF_W + margin, MISSION_HALF_H + margin, 0.003 + margin,
                        6, MISSION_B, MISSION_A)
    return np.array([face(a, b, depth) for b, a in loop])


def dash(m: Mesh, env: Envelope):
    """The panel body from its face forward to the glazing, its face and the hooded glareshield."""
    rows, depths = [], [0.0, 0.006, 0.02, 0.05, 0.09, 0.13, 0.16, DASH_DEPTH]
    loop0 = None
    for s in depths:
        half = PANEL_W
        for a in (-0.06, 0.0, A_TOP):
            p = face(a, 0, -s)
            half = min(half, env.half(p[0], p[1]) - 0.035)
        # Keep the foot of the panel clear of the nose floor across its width.
        a_bot = A_BOT
        while a_bot < A_TOP - 0.06:
            ok = True
            for b in (0.0, 0.6 * half, half):
                p = face(a_bot, b, -s)
                if p[1] < env.floor(p[0], b) + 0.012:
                    ok = False
                    break
            if ok:
                break
            a_bot += 0.003
        foot = face(a_bot, 0, -s)
        foot_half = min(half, env.half(foot[0], foot[1] + 0.01) - 0.035)
        loop = rounded_rect(half, (A_TOP - a_bot) / 2, 0.022, 6, 0.0, (A_TOP + a_bot) / 2)
        # The foot narrows with the fuselage below the displays: a trapezoid, rounded.
        lower = np.clip((-0.083 - loop[:, 1]) / max(-0.083 - a_bot, 1e-6), 0, 1)
        loop[:, 0] *= 1 - lower * (1 - foot_half / half)
        if loop0 is None:
            loop0 = loop
        # Each point keeps clear of the skin at its own height (the corners of the foot sat within a few mm of it).
        loop = [(math.copysign(max(0.05, min(abs(u), env.half(*face(v, u, -s)[:2]) - 0.02)), u), v) for u, v in loop]
        rows.append([face(v, u, -s) for u, v in loop])
    m.add('ck_shell', ring_loft(rows, cap_last=-TOWARD))
    # The painted fascia reaches the lip on all four sides. Leave the opening clear
    # through to the glass so the rim occludes it naturally from either seat height.
    front = np.stack([np.array(rows[0]) + TOWARD * PANEL_FACE, mission_contour(MISSION_RIM, PANEL_FACE)])
    uv = panel_uv(front)
    m.add('ck_panel', grid(front, np.concatenate([uv, uv[:, :1]], axis=1), wrap=True,
                           N=np.broadcast_to(TOWARD, front.shape)))
    # Glareshield hood: a lip out over the displays, padded and matte, LEDs underneath.
    lip = rounded_rect(HOOD / 2 + 0.004, 0.007, 0.006, 5, HOOD / 2 - 0.004, 0.0)
    rows = [[face(A_TOP + v - 0.001, s * (PANEL_W - 0.026), u) for u, v in lip] for s in (-1, 1)]
    m.add('ck_glare', ring_loft(rows, cap_first=-RIGHT, cap_last=RIGHT))
    led = [face(A_TOP - 0.0085, b, HOOD - 0.006) for b in (-PANEL_W + 0.05, PANEL_W - 0.05)]
    m.add('ck_led', rounded_box((led[0] + led[1]) / 2, (2 * PANEL_W - 0.10, 0.0018, 0.004), 0.0008,
                                axes=(RIGHT, UPF, TOWARD)))
    # Anti-glare top: a matte skin laid over the body's top.
    top = []
    for s in np.linspace(0.0, DASH_DEPTH, 6):
        half = PANEL_W
        for a in (0.0, A_TOP):
            p = face(a, 0, -s)
            half = min(half, env.half(p[0], p[1]) - 0.037)
        top.append([face(A_TOP + 0.0012, b, -s) for b in np.linspace(-half + 0.02, half - 0.02, 12)])
    P = np.array(top)
    m.add('ck_glare', grid(P, np.zeros(P.shape[:2] + (2,)), N=np.broadcast_to(UPF, P.shape).copy()))
    return loop0


def bezels(m: Mesh):
    """A frame round each display with a row of soft keys under it; dark glass inside."""
    for name, b in SCREEN_B.items():
        hw, hh = SCREEN_W / 2, SCREEN_H / 2
        inner = rounded_rect(hw, hh, 0.004, 3, b, 0.0)
        outer = rounded_rect(hw + 0.011, hh + 0.012, 0.009, 3, b, -0.006)
        rows = [[face(v, u, 0.0) for u, v in outer], [face(v, u, 0.0062) for u, v in outer],
                [face(v, u, 0.0062) for u, v in inner], [face(v, u, 0.0012) for u, v in inner]]
        P = np.array(rows)
        m.add('ck_bezel', grid(P, np.concatenate([panel_uv(P), panel_uv(P[:, :1])], axis=1), wrap=True,
                               outward=lambda Q: np.broadcast_to(TOWARD, Q.shape)))
        glass = np.array([face(v, u, 0.0011) for u, v in inner])
        m.add('ck_screen', fan(glass, TOWARD, panel_uv(glass)))
        for k in range(6):
            c = face(-hh - 0.0115, b - 0.0775 + k * 0.031, 0.0072)
            m.add('ck_panel', rounded_box(c, (0.022, 0.0075, 0.004), 0.0018, axes=(RIGHT, UPF, TOWARD), n=3,
                                          uv=panel_uv))


FGCP = [  # flight-guidance mode panel on the glareshield face: (b, legend, kind)
    (-0.262, 'AP', 'key'), (-0.226, 'HOVER', 'key'), (-0.190, 'ALT', 'key'), (-0.150, 'ALT', 'knob'),
    (-0.110, 'VS', 'key'), (-0.074, 'VS', 'wheel'), (-0.032, 'FD', 'key'), (0.032, 'HDG', 'key'),
    (0.072, 'HDG', 'knob'), (0.112, 'NAV', 'key'), (0.148, 'APR', 'key'), (0.184, 'SPD', 'key'),
    (0.222, 'SPD', 'knob'), (0.262, 'CRS', 'knob'),
]
A_FGCP = 0.0885


def knob(m: Mesh, centre, axis, radius, length, material='ck_black', skirt=True):
    if skirt:
        m.add('ck_metal', cylinder_along(centre, axis, radius * 1.32, radius * 1.30, length * 0.18, 24))
    m.add(material, cylinder_along(centre + axis * length * 0.15, axis, radius, radius * 0.94, length, 28,
                                   ribs=14, rib_depth=0.06))


def guidance_panel(m: Mesh):
    for b, legend, kind in FGCP:
        if kind == 'key':
            m.add('ck_panel', rounded_box(face(A_FGCP, b, 0.0035), (0.027, 0.0135, 0.007), 0.0025,
                                          axes=(RIGHT, UPF, TOWARD), n=3, uv=panel_uv))
        elif kind == 'knob':
            knob(m, face(A_FGCP - 0.001, b, 0.0), TOWARD, 0.0072, 0.010)
        else:
            m.add('ck_black', rounded_box(face(A_FGCP, b, 0.003), (0.008, 0.022, 0.009), 0.003,
                                          axes=(RIGHT, UPF, TOWARD), n=4))
    # Master warning and caution at the left of the primary display, a clock and dimmer at the right.
    for a, mat in ((0.045, 'ck_warn'), (0.004, 'ck_caution')):
        m.add(mat, rounded_box(face(a, -0.3375, 0.004), (0.036, 0.026, 0.008), 0.004, axes=(RIGHT, UPF, TOWARD),
                               n=3, uv=panel_uv))
    knob(m, face(-0.045, -0.3375, 0.0), TOWARD, 0.0068, 0.009)
    knob(m, face(-0.045, 0.3375, 0.0), TOWARD, 0.0068, 0.009)


def lower_panel(m: Mesh):
    """Standby display, emergency switches and the frame of the mission display."""
    sb = rounded_rect(STANDBY_HALF_W, STANDBY_HALF_H, 0.004, 3, STANDBY_B, STANDBY_A)
    outer = rounded_rect(0.039, 0.037, 0.007, 3, STANDBY_B, STANDBY_A)
    rows = [[face(v, u, 0.0) for u, v in outer],
            [face(v, u, 0.006) for u, v in outer],
            [face(v, u, 0.006) for u, v in sb], [face(v, u, 0.002) for u, v in sb]]
    P = np.array(rows)
    m.add('ck_bezel', grid(P, np.concatenate([panel_uv(P), panel_uv(P[:, :1])], axis=1), wrap=True,
                           outward=lambda Q: np.broadcast_to(TOWARD, Q.shape)))
    glass = np.array([face(v, u, STANDBY_GLASS) for u, v in sb])
    rel = glass - face(STANDBY_A, STANDBY_B)
    m.add('ck_standby', fan(glass, TOWARD, np.stack([(rel @ RIGHT + STANDBY_HALF_W) / (2 * STANDBY_HALF_W),
                                                       (STANDBY_HALF_H - rel @ UPF) / (2 * STANDBY_HALF_H)], -1)))
    for b, guarded in ((-0.335, True), (-0.295, True), (-0.255, False), (-0.215, False), (-0.175, False)):
        toggle(m, face(-0.186, b, 0.0), TOWARD, -UPF, guarded=guarded)
    # A flush lip and inward bevel meet the same opening cut in the fascia.
    rim = np.stack([mission_contour(MISSION_RIM, PANEL_FACE), mission_contour(0.0018, PANEL_FACE),
                    mission_contour(0.0, MISSION_GLASS)])
    uv = panel_uv(rim)
    m.add('ck_bezel', grid(rim, np.concatenate([uv, uv[:, :1]], axis=1), wrap=True,
                           outward=lambda Q: np.broadcast_to(TOWARD, Q.shape)))
    glass = rim[-1]
    m.add('ck_screen', fan(glass, TOWARD, panel_uv(glass)))


def toggle(m: Mesh, base, out, lean, guarded=False, on=True):
    """A bat-handle toggle on a panel (normal `out`), thrown toward `lean`, with a red guard."""
    out, lean = unit(out), unit(lean)
    m.add('ck_metal', cylinder_along(base, out, 0.0052, 0.0050, 0.0035, 16))
    m.add('ck_metal', cylinder_along(base + out * 0.0035, out, 0.0034, 0.0034, 0.0016, 6))
    tip = unit(out + (0.45 if on else -0.45) * lean)
    m.add('ck_chrome', cylinder_along(base + out * 0.004, tip, 0.0016, 0.0011, 0.0125, 12))
    m.add('ck_chrome', lathe(np.linspace(-0.0021, 0.0021, 7), 0.0021 * np.sqrt(np.clip(1 - np.linspace(-1, 1, 7) ** 2, 0, 1)),
                             origin=base + out * 0.004 + tip * 0.0127, axis=tip, segments=12))
    if guarded:
        side = unit(np.cross(out, lean))
        for s in (-1, 1):
            m.add('ck_red', rounded_box(base + side * s * 0.0068 + out * 0.008 + lean * 0.002, (0.0014, 0.016, 0.014), 0.0005,
                                        axes=(side, out, lean), n=2))
        m.add('ck_red', rounded_box(base + out * 0.016 + lean * 0.002, (0.0150, 0.0016, 0.014), 0.0005,
                                    axes=(side, out, lean), n=2))


def console_foot(env: Envelope, x):
    """How low a console can stand at `x`. The skin narrows toward the belly, and a console as wide at its
    foot as at its top came through it (two black patches on the lower nose, seen from outside, 2026-11-22):
    the foot rises until the skin beside it still leaves a console CONSOLE_MIN_WIDTH wide."""
    foot = y = CONSOLE_TOP - 0.06
    while y > CONSOLE_FOOT:
        y -= 0.004
        room = env.half(x, y) - CONSOLE_WALL
        if not np.isfinite(room) or room < CONSOLE_IN + CONSOLE_MIN_WIDTH:
            break
        foot = y
    return max(foot, CONSOLE_FOOT)


def consoles(m: Mesh, env: Envelope):
    """Side consoles on the sills, armrests at their aft ends; the textured tops carry the
    switches round the inceptors the page draws."""
    xs = np.linspace(CONSOLE_X[0], CONSOLE_X[1], 9)
    for side, material in ((1, 'ck_console_r'), (-1, 'ck_console_l')):
        rows = []
        for x in xs:
            out = min(CONSOLE_OUT, env.half(x, CONSOLE_TOP - 0.03) - CONSOLE_WALL)
            foot = console_foot(env, x)
            centre = (out + CONSOLE_IN) / 2
            loop = rounded_rect((out - CONSOLE_IN) / 2, (CONSOLE_TOP - foot) / 2, 0.016, 5, centre, (CONSOLE_TOP + foot) / 2)
            # The outer side keeps clear of the skin at each point's own height, not only at the top.
            loop = [(max(CONSOLE_IN + 0.02, min(u, env.half(x, v) - CONSOLE_WALL)) if u > centre else u, v) for u, v in loop]
            rows.append([np.array([x, v, side * u]) for u, v in loop])
        m.add('ck_shell', ring_loft(rows, cap_first=(-1, 0, 0), cap_last=(1, 0, 0)))
        # The textured top plate, inset from the edges.
        top = []
        for x in np.linspace(CONSOLE_X[0] + 0.012, CONSOLE_X[1] - 0.012, 8):
            out = min(CONSOLE_OUT, env.half(x, CONSOLE_TOP - 0.03) - 0.016)
            top.append([np.array([x, CONSOLE_TOP + 0.0006, side * z]) for z in np.linspace(CONSOLE_IN + 0.012, out - 0.012, 6)])
        P = np.array(top)
        UV = console_uv(P, side)
        m.add(material, grid(P, UV, N=np.broadcast_to(np.array([0, 1.0, 0]), P.shape).copy()))
        # Armrest pad aft of the inceptor.
        m.add('ck_leather', rounded_box((1.775, CONSOLE_TOP + 0.014, side * 0.360), (0.15, 0.028, 0.085), 0.012,
                                        axes=(np.array([1.0, 0, 0]), np.array([0, 1.0, 0]), RIGHT), n=5))
    up = np.array([0, 1.0, 0])
    # Right: cursor control device (trackpad, two knobs, enter key) and a radio keypad.
    m.add('ck_black', rounded_box((2.015, CONSOLE_TOP + 0.003, 0.335), (0.050, 0.006, 0.040), 0.004,
                                  axes=(np.array([1.0, 0, 0]), up, RIGHT), n=3))
    for z in (0.392, 0.425):
        knob(m, np.array([2.020, CONSOLE_TOP, z]), up, 0.0075, 0.010)
    for i in range(4):
        for j in range(3):
            m.add('ck_console_r', rounded_box((2.072 + i * 0.019, CONSOLE_TOP + 0.003, 0.300 + j * 0.022), (0.014, 0.0055, 0.016),
                                              0.002, axes=(np.array([1.0, 0, 0]), up, RIGHT), n=3, uv=lambda P: console_uv(P, 1)))
    # Left: parking brake T-handle, tilt mode and emergency tilt switches.
    m.add('ck_metal', cylinder_along(np.array([2.105, CONSOLE_TOP, -0.405]), up, 0.004, 0.004, 0.018, 12))
    m.add('ck_red', rounded_box((2.105, CONSOLE_TOP + 0.022, -0.405), (0.044, 0.010, 0.012), 0.004, n=4))
    toggle(m, np.array([2.050, CONSOLE_TOP, -0.300]), up, np.array([1.0, 0, 0]))
    toggle(m, np.array([2.050, CONSOLE_TOP, -0.335]), up, np.array([1.0, 0, 0]), guarded=True, on=False)


def console_uv(P, side):
    """Console top texture: image up is forward, image right is the pilot's right."""
    x, z = P[..., 0], P[..., 2]
    u = (z - (-CONSOLE_OUT if side < 0 else CONSOLE_IN - 0.01)) / (CONSOLE_OUT - CONSOLE_IN + 0.01)
    v = (CONSOLE_X[1] - x) / (CONSOLE_X[1] - CONSOLE_X[0])
    return np.stack([u, v], -1)


def pedals(m: Mesh, env: Envelope):
    """Two pedals hinged at the floor, toe brakes on their upper halves, on adjustment rails."""
    for z in (-PEDAL_Z, PEDAL_Z):
        floor = env.floor(2.215, z)
        hinge = np.array([2.222, floor + 0.010, z])
        along = unit(np.array([-math.sin(34 * DEG), math.cos(34 * DEG), 0.0]))
        across = RIGHT
        normal = unit(np.cross(across, along))
        if normal[0] > 0:
            normal = -normal
        for dz in (-0.022, 0.022):
            m.add('ck_metal', rounded_box((2.175, env.floor(2.175, z + dz) + 0.004, z + dz), (0.13, 0.006, 0.008), 0.002,
                                          axes=(np.array([1.0, 0, 0]), np.array([0, 1.0, 0]), RIGHT), n=2))
        for dz in (-0.016, 0.016):
            m.add('ck_metal', rounded_box(hinge + along * 0.03 + RIGHT * dz - normal * 0.006, (0.006, 0.06, 0.008), 0.002,
                                          axes=(RIGHT, along, normal), n=2))
        m.add('ck_metal', cylinder_along(hinge - RIGHT * 0.022, RIGHT, 0.0045, 0.0045, 0.044, 12))
        plate = hinge + along * 0.052
        m.add('ck_tread', rounded_box(plate, (0.050, 0.088, 0.008), 0.006, axes=(RIGHT, along, normal), n=4,
                                      uv=lambda P: np.stack([(P[..., 2] + 0.2) * 10, P[..., 1] * 10], -1)))
        m.add('ck_metal', rounded_box(plate + along * 0.030 - normal * 0.005, (0.052, 0.006, 0.004), 0.0015,
                                      axes=(RIGHT, along, normal), n=2))


def overhead_uv(P):
    x, z = P[..., 0], P[..., 2]
    return np.stack([(z + OVERHEAD_Z + 0.005) / (2 * OVERHEAD_Z + 0.01), (x - OVERHEAD_X[0]) / (OVERHEAD_X[1] - OVERHEAD_X[0])], -1)


OVERHEAD_SWITCHES = [  # (x, z, guarded, on)
    (1.902, -0.175, True, True), (1.902, -0.145, True, True), (1.902, -0.115, False, True), (1.902, -0.085, False, True),
    (1.842, -0.175, False, True), (1.842, -0.145, False, True), (1.842, -0.115, False, False), (1.842, -0.085, False, False),
    (1.902, 0.085, True, True), (1.902, 0.115, True, True), (1.902, 0.145, True, True), (1.902, 0.175, True, True),
    (1.842, 0.145, False, True), (1.842, 0.175, False, False),
]


def overhead(m: Mesh):
    """Overhead panel under the roof lining, ahead of the head: switches face down."""
    down = np.array([0, -1.0, 0])
    loop = rounded_rect((OVERHEAD_X[1] - OVERHEAD_X[0]) / 2, (OVERHEAD_ROOF - OVERHEAD_BOTTOM) / 2, 0.012, 5,
                        (OVERHEAD_X[0] + OVERHEAD_X[1]) / 2, (OVERHEAD_ROOF + OVERHEAD_BOTTOM) / 2)
    rows = [[np.array([u, v, s * OVERHEAD_Z]) for u, v in loop] for s in (-1, 1)]
    m.add('ck_shell', ring_loft(rows, cap_first=(0, 0, -1), cap_last=(0, 0, 1)))
    plate = []
    for x in np.linspace(OVERHEAD_X[0] + 0.008, OVERHEAD_X[1] - 0.008, 6):
        plate.append([np.array([x, OVERHEAD_BOTTOM - 0.0006, z]) for z in np.linspace(-OVERHEAD_Z + 0.008, OVERHEAD_Z - 0.008, 8)])
    P = np.array(plate)
    m.add('ck_overhead', grid(P, overhead_uv(P), N=np.broadcast_to(down, P.shape).copy()))
    aft = np.array([-1.0, 0, 0])
    for x, z, guarded, on in OVERHEAD_SWITCHES:
        toggle(m, np.array([x, OVERHEAD_BOTTOM, z]), down, aft, guarded=guarded, on=on)
    for z in (0.085, 0.115):
        knob(m, np.array([1.842, OVERHEAD_BOTTOM, z]), down, 0.0068, 0.009)
    # Annunciators across the front, and the fire (thermal runaway) push button.
    for i in range(4):
        m.add('ck_overhead', rounded_box((1.968, OVERHEAD_BOTTOM - 0.003, -0.150 + i * 0.045), (0.034, 0.006, 0.016), 0.002,
                                         axes=(RIGHT, down, np.array([1.0, 0, 0])), n=3, uv=overhead_uv))
    m.add('ck_overhead', rounded_box((1.968, OVERHEAD_BOTTOM - 0.004, 0.150), (0.030, 0.008, 0.020), 0.003,
                                     axes=(RIGHT, down, np.array([1.0, 0, 0])), n=3, uv=overhead_uv))
    # The ballistic parachute: a red T-handle in a yellow cup, centre of the panel.
    cup = np.array([1.912, OVERHEAD_BOTTOM, 0.0])
    t = np.linspace(0, 1, 6)
    m.add('ck_yellow', lathe(t * 0.006, 0.026 - 0.004 * t, origin=cup, axis=down, segments=32))
    m.add('ck_black', lathe([0.0, 0.0005], [0.022, 0.0], origin=cup + down * 0.0055, axis=down, segments=32))
    m.add('ck_red', cylinder_along(cup + down * 0.004, down, 0.0035, 0.0035, 0.014, 12))
    m.add('ck_red', rounded_box(cup + down * 0.019, (0.046, 0.009, 0.011), 0.004, n=4))
    # Dome lights at the aft corners.
    for z in (-0.16, 0.16):
        m.add('ck_lens_white', lathe(np.linspace(0, 0.003, 5), 0.0065 * np.sqrt(np.clip(1 - np.linspace(0, 1, 5) ** 2, 0.02, 1)),
                                     origin=np.array([1.815, OVERHEAD_BOTTOM, z]), axis=down, segments=20))


def compass(m: Mesh):
    """Standby magnetic compass on the glareshield, card toward the pilot."""
    s = 0.150
    base = face(A_TOP + 0.0015, 0.0, -s)
    up = np.array([0, 1.0, 0])
    m.add('ck_black', rounded_box(base + up * 0.004, (0.040, 0.008, 0.030), 0.003, n=3))
    body = base + up * 0.019
    m.add('ck_black', rounded_box(body, (0.034, 0.024, 0.026), 0.006, n=5))
    window = body + np.array([-0.0132, 0, 0])
    card = rounded_rect(0.012, 0.0075, 0.003, 3)
    loop = np.array([window + RIGHT * u + up * v for u, v in card])
    m.add('ck_compass', fan(loop, (-1, 0, 0), np.stack([(card[:, 0] + 0.012) / 0.024, (0.0075 - card[:, 1]) / 0.015], -1)))


# ---- paint -----------------------------------------------------------------------------------

LEGEND = (0.88, 0.90, 0.88)
GLOW = (0.32, 0.36, 0.30)


def paint_panel():
    """The panel face: 0.76 x 0.35 of the face's (b, a) at 2048 x 1024."""
    p = CockpitPaint(2048, 1024, (0.165, 0.172, 0.180), roughness=0.62, seed=211)
    X = lambda b: (b + 0.38) / 0.76 * p.w
    Y = lambda a: (0.135 - a) / 0.35 * p.h
    rect = lambda b0, a0, b1, a1, **kw: p.rect(X(b0), Y(a1), X(b1), Y(a0), **kw)
    p.mottle(0.02, 120, 3, rough=0.03)
    # Panel seams and fasteners: upper display panel, glareshield strip, lower panels.
    for a in (A_FGCP - 0.0135, -0.083):
        p.line([(X(-PANEL_W), Y(a)), (X(PANEL_W), Y(a))], width=1.2, depth=1.0)
    for b in (-0.12, 0.30):
        p.line([(X(b), Y(-0.083)), (X(b), Y(A_BOT))], width=1.2, depth=1.0)
    for b in (-0.352, -0.31, 0.31, 0.352):
        for a in (A_TOP - 0.008, -0.075, A_BOT + 0.008):
            p.screw(X(b), Y(a))
    # Display bezels (lighter, slightly satin) with soft key legends.
    keys = {'pfd': ('MENU', 'BARO', 'MINS', 'HSI', 'TFC', 'BACK'), 'nav': ('MAP', 'TFC', 'TERR', 'WX', 'PSU', 'BACK'),
            'system': ('CAM', 'EPU', 'BATT', 'TILT', 'ENV', 'BACK')}
    for name, b in SCREEN_B.items():
        rect(b - SCREEN_W / 2 - 0.011, -SCREEN_H / 2 - 0.018, b + SCREEN_W / 2 + 0.011, SCREEN_H / 2 + 0.012, radius=X(0.009) - X(0),
             color=(0.205, 0.212, 0.222), rough=0.45)
        rect(b - SCREEN_W / 2, -SCREEN_H / 2, b + SCREEN_W / 2, SCREEN_H / 2, color=(0.015, 0.018, 0.022), rough=0.08)
        for k, word in enumerate(keys[name]):
            bx = b - 0.0775 + k * 0.031
            rect(bx - 0.011, -SCREEN_H / 2 - 0.0153, bx + 0.011, -SCREEN_H / 2 - 0.0077, radius=3, color=(0.11, 0.115, 0.12), rough=0.5)
            p.text(word, X(bx), Y(-SCREEN_H / 2 - 0.0115), size=12)
        p.text({'pfd': 'PRIMARY FLIGHT', 'nav': 'NAVIGATION', 'system': 'SYSTEMS / VISION'}[name], X(b), Y(SCREEN_H / 2 + 0.006),
               size=11, color=(0.62, 0.65, 0.66), glow=None)
    # Flight-guidance strip.
    rect(-0.29, A_FGCP - 0.0125, 0.29, A_FGCP + 0.0125, radius=6, color=(0.115, 0.12, 0.128), rough=0.55)
    p.text('FLIGHT GUIDANCE', X(0.0), Y(A_FGCP + 0.0), size=11, color=(0.55, 0.58, 0.6), glow=None)
    for b, legend, kind in FGCP:
        if kind == 'key':
            rect(b - 0.0128, A_FGCP - 0.0062, b + 0.0128, A_FGCP + 0.0062, radius=5, color=(0.09, 0.095, 0.1), rough=0.5)
            p.text(legend, X(b), Y(A_FGCP - 0.0015), size=14)
            p.glow_rect(X(b - 0.006), Y(A_FGCP + 0.0045), X(b + 0.006), Y(A_FGCP + 0.0032), (0.05, 0.16, 0.08))
        else:
            p.text(legend, X(b), Y(A_FGCP + 0.0115), size=11)
    # Master warning (red) and caution (amber) lenses, the clock and the dimmer.
    for a, word, colour, glow in ((0.045, 'MASTER\nWARN', (0.55, 0.06, 0.05), (0.32, 0.02, 0.01)),
                                  (0.004, 'MASTER\nCAUT', (0.62, 0.42, 0.04), (0.30, 0.18, 0.0))):
        rect(-0.3555, a - 0.0130, -0.3195, a + 0.0130, radius=6, color=colour, rough=0.25)
        p.glow_rect(X(-0.3555), Y(a + 0.013), X(-0.3195), Y(a - 0.013), glow)
        for k, line in enumerate(word.split('\n')):
            p.text(line, X(-0.3375), Y(a + 0.004 - k * 0.008), size=12, color=(0.98, 0.95, 0.85), glow=glow)
    p.text('CLOCK', X(CLOCK_B), Y(CLOCK_A + .026), size=11)
    rect(CLOCK_B - .0155, CLOCK_A - .016, CLOCK_B + .0155, CLOCK_A + .016,
         radius=4, color=(0.02, 0.03, 0.03), rough=0.1)
    p.text('12:00', X(CLOCK_B), Y(CLOCK_A), size=15, color=(0.55, 0.95, 0.75), glow=(0.25, 0.55, 0.35))
    p.text('DIM', X(-0.3375), Y(-0.030), size=11)
    p.text('PANEL', X(0.3375), Y(-0.030), size=11)
    # Lower panel: standby display, emergency switches, the mission display frame.
    p.text('STBY', X(-0.255), Y(-0.083 - 0.006), size=11)
    for b, word in ((-0.335, 'EMER BATT'), (-0.295, 'ELT'), (-0.255, 'ANN TEST'), (-0.215, 'HORN'), (-0.175, 'BRK HOLD')):
        p.text(word, X(b), Y(-0.170), size=11)
    p.text('ON', X(-0.335 + 0.0), Y(-0.199), size=9)
    for side in (-1, 1):
        for end in (-1, 1):
            p.screw(X(MISSION_B + side * (MISSION_HALF_W + 0.012)),
                    Y(MISSION_A + end * (MISSION_HALF_H - 0.004)))
    p.text('MISSION DISPLAY', X(0.30 + 0.0275), Y(-0.105), size=10, rotate=90, color=(0.55, 0.58, 0.6), glow=None)
    p.text('AeroDT KP-2A', X(0.3375), Y(-0.190), size=11, color=(0.55, 0.58, 0.6), glow=None)
    p.text('SIM', X(0.3375), Y(-0.170), size=11, color=(0.55, 0.58, 0.6), glow=None)
    p.streaks(0.015, length=40, width=8)
    return p


def paint_overhead():
    """Overhead panel: image up is aft (the pilot reads it looking up and forward)."""
    p = CockpitPaint(1024, 512, (0.165, 0.172, 0.180), roughness=0.62, seed=223)
    X = lambda z: (z + OVERHEAD_Z + 0.005) / (2 * OVERHEAD_Z + 0.01) * p.w
    Y = lambda x: (x - OVERHEAD_X[0]) / (OVERHEAD_X[1] - OVERHEAD_X[0]) * p.h
    p.mottle(0.02, 80, 3, rough=0.03)
    groups = (('LIGHTS', -0.130, 1.842, ('NAV', 'STROBE', 'LDG', 'TAXI')), ('POWER', -0.130, 1.902, ('HV A', 'HV B', 'DC BUS', 'AVIONICS')),
              ('PROPULSION', 0.130, 1.902, ('EPU 1', 'EPU 2', 'EPU 3', 'EPU 4')), ('ENVIRONMENT', 0.130, 1.842, ('FAN', 'TEMP', 'DEFOG', 'PITOT')))
    for title, zc, x, words in groups:
        p.rect(X(zc - 0.067), Y(x - 0.026), X(zc + 0.067), Y(x + 0.022), radius=8, color=(0.13, 0.135, 0.142), rough=0.55)
        p.line([(X(zc - 0.067), Y(x - 0.026)), (X(zc + 0.067), Y(x - 0.026))], width=1.0, depth=0.8)
        p.text(title, X(zc), Y(x - 0.0205), size=17, color=(0.80, 0.82, 0.80))
        for k, word in enumerate(words):
            p.text(word, X(zc - 0.045 + k * 0.030), Y(x - 0.010), size=14)
    for i, word in enumerate(('BATT TEMP', 'EPU FAULT', 'TILT FAULT', 'SMOKE')):
        lens = (0.55, 0.38, 0.04) if i < 3 else (0.55, 0.06, 0.05)
        p.rect(X(-0.150 + i * 0.045 - 0.017), Y(1.968 - 0.008), X(-0.150 + i * 0.045 + 0.017), Y(1.968 + 0.008), radius=5,
               color=lens, rough=0.25)
        p.text(word, X(-0.150 + i * 0.045), Y(1.968), size=12, color=(0.97, 0.92, 0.80), glow=(0.25, 0.18, 0.02) if i < 3 else (0.3, 0.03, 0.02))
    p.rect(X(0.135), Y(1.958), X(0.165), Y(1.978), radius=6, color=(0.55, 0.06, 0.05), rough=0.25)
    p.text('FIRE', X(0.150), Y(1.968), size=15, color=(0.98, 0.95, 0.85), glow=(0.32, 0.03, 0.02))
    p.text('EXTG', X(0.150), Y(1.981), size=11)
    # Parachute placard round the cup: yellow and black hazard band, red legend.
    for k in range(18):
        a0 = k * 20 * DEG
        p.polygon([(X(0.0) + 64 * math.cos(a0), Y(1.912) + 64 * math.sin(a0)), (X(0.0) + 64 * math.cos(a0 + 10 * DEG), Y(1.912) + 64 * math.sin(a0 + 10 * DEG)),
                   (X(0.0) + 52 * math.cos(a0 + 10 * DEG), Y(1.912) + 52 * math.sin(a0 + 10 * DEG)), (X(0.0) + 52 * math.cos(a0), Y(1.912) + 52 * math.sin(a0))],
                  color=(0.85, 0.68, 0.05), rough=0.4)
    p.text('PARACHUTE', X(0.0), Y(1.912 - 0.0335), size=17, color=(0.95, 0.25, 0.18), glow=(0.25, 0.03, 0.02))
    p.text('PULL HARD', X(0.0), Y(1.912 + 0.034), size=14, color=(0.95, 0.25, 0.18), glow=(0.25, 0.03, 0.02))
    for z in (-0.19, 0.19):
        for x in (1.808, 1.982):
            p.screw(X(z), Y(x), 5)
    return p


def paint_console(side):
    p = CockpitPaint(512, 1024, (0.165, 0.172, 0.180), roughness=0.62, seed=229 if side > 0 else 233)
    X = lambda z: (z - (-CONSOLE_OUT if side < 0 else CONSOLE_IN - 0.01)) / (CONSOLE_OUT - CONSOLE_IN + 0.01) * p.w
    Y = lambda x: (CONSOLE_X[1] - x) / (CONSOLE_X[1] - CONSOLE_X[0]) * p.h
    p.mottle(0.02, 60, 3, rough=0.03)
    s = side
    # The inceptor's boot plate.
    zc = s * 0.355
    p.rect(X(zc) - 82, Y(1.905) - 82, X(zc) + 82, Y(1.905) + 82, radius=14, color=(0.10, 0.105, 0.11), rough=0.5)
    for dx in (-68, 68):
        for dy in (-68, 68):
            p.screw(X(zc) + dx, Y(1.905) + dy, 4)
    if side > 0:
        p.text('FLIGHT CONTROL', X(zc), Y(1.905 - 0.040), size=13)
        p.rect(X(0.315), Y(2.040), X(0.355), Y(1.990), radius=8, color=(0.05, 0.05, 0.055), rough=0.2)
        p.text('CCD', X(0.335), Y(1.982), size=13)
        p.text('ENT', X(0.4085), Y(2.000), size=11)
        keys = ('1', '2', '3', '4', '5', '6', '7', '8', '9', 'CLR', '0', 'ENT')
        for i in range(4):
            for j in range(3):
                x, z = 2.072 + i * 0.019, 0.300 + j * 0.022
                p.rect(X(z - 0.008), Y(x + 0.007), X(z + 0.008), Y(x - 0.007), radius=4, color=(0.09, 0.095, 0.1), rough=0.5)
                p.text(keys[(3 - i) * 3 + j], X(z), Y(x), size=12)
        p.text('COM / XPDR', X(0.322), Y(2.145), size=12)
    else:
        p.text('THRUST', X(zc), Y(1.905 - 0.040), size=13)
        for k, word in enumerate(('MAX', 'CRUISE', 'TRANS', 'HOVER', 'IDLE')):
            p.text(word, X(zc + 0.050), Y(1.940 - k * 0.017), size=11, align='left')
        p.text('PARK BRK', X(-0.405), Y(2.080), size=12)
        p.text('TILT', X(-0.300), Y(2.030), size=11)
        p.text('AUTO', X(-0.300), Y(2.075), size=10)
        p.text('EMER TILT', X(-0.335), Y(2.020), size=10)
    p.streaks(0.015, length=30, width=6)
    return p


def paint_standby():
    """The standby display face: attitude ball, speed and altitude tapes, as lit."""
    p = CockpitPaint(512, 512, (0.02, 0.025, 0.03), roughness=0.1, seed=239)
    h = p.h
    p.rect(40, 40, 472, 256, color=(0.12, 0.36, 0.72), rough=0.1)
    p.rect(40, 256, 472, 472, color=(0.42, 0.28, 0.12), rough=0.1)
    p.line([(40, 256), (472, 256)], width=2.0, depth=0.0, color=(1, 1, 1), alpha=1.0)
    for k, w in ((-60, 60), (-30, 100), (30, 100), (60, 60)):
        p.line([(256 - w / 2, 256 + k), (256 + w / 2, 256 + k)], width=1.2, depth=0.0, color=(1, 1, 1), alpha=1.0)
    p.polygon([(206, 262), (256, 250), (306, 262), (256, 268)], color=(0.98, 0.85, 0.1))
    p.rect(40, 200, 120, 312, color=(0.05, 0.05, 0.06))
    p.rect(392, 200, 472, 312, color=(0.05, 0.05, 0.06))
    p.text('085', 80, 256, size=26, color=(1, 1, 1), glow=(0.7, 0.7, 0.7))
    p.text('1500', 432, 256, size=24, color=(1, 1, 1), glow=(0.7, 0.7, 0.7))
    p.text('STBY', 256, 440, size=22, color=(1, 1, 1), glow=(0.6, 0.6, 0.6))
    p.emit = np.maximum(p.emit, p.color * 0.85)
    return p


def paint_compass():
    p = CockpitPaint(512, 256, (0.04, 0.04, 0.045), roughness=0.2, seed=241)
    for k, word in enumerate(('W', '30', '33', 'N', '3', '6', 'E')):
        x = 40 + k * 72
        p.line([(x, 150), (x, 200)], width=1.6, depth=0.0, color=(0.95, 0.95, 0.9), alpha=1.0)
        p.text(word, x, 110, size=34 if len(word) == 1 else 26, color=(0.95, 0.95, 0.9), glow=None)
    p.line([(256, 20), (256, 236)], width=2.2, depth=0.0, color=(0.9, 0.3, 0.1), alpha=1.0)
    return p


def tread():
    p = CockpitPaint(256, 256, (0.06, 0.06, 0.065), roughness=0.85, seed=251, wrap_y=True)
    for y in range(8, 256, 16):
        p.line([(-4, y), (260, y)], width=2.5, depth=2.0)
    return p


def textured(paint: CockpitPaint, **extra):
    base, normal, orm, emit = paint.images_with_emission()
    spec = {'color': (1, 1, 1), 'metallic': 1.0, 'roughness': 1.0,
            'textures': {'base': base, 'normal': normal, 'orm': orm, 'emit': emit}}
    spec.update(extra)
    return spec


def materials():
    panel = textured(paint_panel())
    return {
        'ck_panel': panel, 'ck_bezel': panel,
        'ck_overhead': textured(paint_overhead()),
        'ck_console_r': textured(paint_console(1)), 'ck_console_l': textured(paint_console(-1)),
        'ck_standby': textured(paint_standby()), 'ck_compass': textured(paint_compass()),
        'ck_tread': textured(tread()),
        'ck_warn': {**panel, 'emissive_factor': (1.0, 1.0, 1.0)},
        'ck_caution': {**panel, 'emissive_factor': (1.0, 1.0, 1.0)},
        'ck_shell': {'color': (0.150, 0.156, 0.165), 'roughness': 0.78},
        'ck_glare': {'color': (0.055, 0.058, 0.062), 'roughness': 0.95},
        'ck_screen': {'color': (0.012, 0.014, 0.018), 'roughness': 0.06},
        'ck_metal': {'color': (0.62, 0.64, 0.66), 'roughness': 0.38, 'metallic': 0.85},
        'ck_chrome': {'color': (0.85, 0.86, 0.88), 'roughness': 0.18, 'metallic': 1.0},
        'ck_black': {'color': (0.035, 0.037, 0.04), 'roughness': 0.55},
        'ck_red': {'color': (0.72, 0.06, 0.05), 'roughness': 0.4},
        'ck_yellow': {'color': (0.86, 0.68, 0.05), 'roughness': 0.45},
        'ck_leather': {'color': (0.11, 0.115, 0.12), 'roughness': 0.7},
        'ck_led': {'color': (0.9, 0.92, 0.9), 'emissive': (0.55, 0.58, 0.55), 'roughness': 0.3},
        'ck_lens_white': {'color': (0.92, 0.92, 0.88), 'emissive': (0.25, 0.25, 0.22), 'roughness': 0.2},
    }


# ---- building and publishing -----------------------------------------------------------------

OLD_PARTS = ('Cabin_screen_pfd', 'Cabin_screen_nav', 'Cabin_screen_system', 'Cabin_sidestic_base',
             'KP2A_sidestick_mount', 'KP2A_sidestick_boot', 'KP2A_sidestick_grip', 'KP2A_instrument_fascia',
             'KP2A_cockpit_switchgear')
OLD_DASH_NODE = 'detailed_cabin_20260923'
OLD_DASH_BOX = ((2.19, 0.64, -0.345), (2.53, 1.075, 0.345))
# The displays the cabin kit's panel was built round (build_uam_cabins.py records them 0.006 aft of its screen boxes;
# build_detailed_cabins.py built the panel round them, 2026-09-23), which OLD_DASH_BOX takes out. Kept in the record
# (cockpit_module.kit_screens) because this module's displays stand PANEL_RAISE higher since 2026-12-14: a kit rebuilt
# round those would leave its upper surrounds above the box, in front of the displays.
KIT_SCREENS = [{'id': name, 'center': [2.3012, 0.932, z], 'width': 0.184, 'height': 0.144, 'right': [0, 0, 1], 'up': [0, 1, 0]}
               for name, z in (('pfd', -0.207), ('nav', 0.0), ('system', 0.207))]


def build_cockpit(env):
    m = Mesh()
    dash(m, env)
    bezels(m)
    guidance_panel(m)
    lower_panel(m)
    consoles(m, env)
    pedals(m, env)
    roof = Mesh()
    overhead(roof)
    for material, parts in roof.by_material.items():
        m.add(material, *[p.transformed(t=OVERHEAD_SHIFT) for p in parts])
    compass(m)
    mats = materials()
    g = Gltf(f'AeroDT {Path(TOOL).name}')
    root = g.root('Cockpit_KP2A')
    g.doc['nodes'][root]['extras'] = {'aerodt_cockpit': VERSION, 'tool': TOOL}
    g.mesh('Cockpit_KP2A_static', m, mats, parent=root)
    return g, m


def merge(base_doc, base_blob, add_doc, add_blob):
    """Append one glTF (its own buffer) to another, under the base scene's roots."""
    doc = copy.deepcopy(base_doc)
    blob = bytearray(base_blob)
    while len(blob) % 4:
        blob.append(0)
    shift = len(blob)
    blob.extend(add_blob)
    n = {k: len(doc.get(k, [])) for k in ('bufferViews', 'accessors', 'images', 'samplers', 'textures', 'materials',
                                         'meshes', 'nodes')}
    for view in add_doc['bufferViews']:
        doc['bufferViews'].append({**view, 'buffer': 0, 'byteOffset': view.get('byteOffset', 0) + shift})
    for acc in add_doc['accessors']:
        doc['accessors'].append({**acc, 'bufferView': acc['bufferView'] + n['bufferViews']})
    for image in add_doc.get('images', []):
        doc.setdefault('images', []).append({**image, 'bufferView': image['bufferView'] + n['bufferViews']})
    doc.setdefault('samplers', []).extend(add_doc.get('samplers', []))
    for tex in add_doc.get('textures', []):
        doc.setdefault('textures', []).append({**tex, 'sampler': tex['sampler'] + n['samplers'], 'source': tex['source'] + n['images']})
    for mat in add_doc['materials']:
        mat = copy.deepcopy(mat)
        for holder in (mat, mat.get('pbrMetallicRoughness', {})):
            for key in ('baseColorTexture', 'metallicRoughnessTexture', 'normalTexture', 'occlusionTexture', 'emissiveTexture'):
                if key in holder:
                    holder[key]['index'] += n['textures']
        doc['materials'].append(mat)
    for mesh in add_doc['meshes']:
        mesh = copy.deepcopy(mesh)
        for prim in mesh['primitives']:
            prim['attributes'] = {k: v + n['accessors'] for k, v in prim['attributes'].items()}
            prim['indices'] += n['accessors']
            prim['material'] += n['materials']
        doc['meshes'].append(mesh)
    for node in add_doc['nodes']:
        node = copy.deepcopy(node)
        if 'mesh' in node:
            node['mesh'] += n['meshes']
        if 'children' in node:
            node['children'] = [c + n['nodes'] for c in node['children']]
        doc['nodes'].append(node)
    doc['scenes'][doc.get('scene', 0)]['nodes'].append(add_doc['scenes'][0]['nodes'][0] + n['nodes'])
    doc['buffers'] = [{'byteLength': len(blob)}]
    return doc, blob


def strip_old_cockpit(doc, blob):
    """Take the old cockpit out: its own parts lose their meshes, and the old panel's
    triangles leave the cabin mesh they were merged into. Nothing else changes."""
    doc = copy.deepcopy(doc)
    blob = bytearray(blob)
    removed = {'parts': [], 'dash_triangles': 0}
    for node in doc['nodes']:
        if node.get('name') in OLD_PARTS and 'mesh' in node:
            del node['mesh']
            removed['parts'].append(node['name'])
    lo, hi = (np.array(v) for v in OLD_DASH_BOX)
    mats = world_matrices(doc)
    for index, node in enumerate(doc['nodes']):
        if node.get('name') != OLD_DASH_NODE or 'mesh' not in node or index not in mats:
            continue
        m = mats[index]
        mesh = copy.deepcopy(doc['meshes'][node['mesh']])
        for prim in mesh['primitives']:
            p = accessor(doc, bytes(blob), prim['attributes']['POSITION']) @ m[:3, :3].T + m[:3, 3]
            tri = accessor(doc, bytes(blob), prim['indices']).astype(np.int64).reshape(-1, 3)
            c = p[tri].mean(axis=1)
            inside = np.all((c >= lo) & (c <= hi), axis=1)
            if not inside.any():
                continue
            removed['dash_triangles'] += int(inside.sum())
            keep = tri[~inside].ravel().astype(np.uint32)
            while len(blob) % 4:
                blob.append(0)
            doc['bufferViews'].append({'buffer': 0, 'byteOffset': len(blob), 'byteLength': keep.nbytes, 'target': 34963})
            blob.extend(keep.tobytes())
            doc['accessors'].append({'bufferView': len(doc['bufferViews']) - 1, 'componentType': 5125, 'count': int(keep.size),
                                     'type': 'SCALAR'})
            prim['indices'] = len(doc['accessors']) - 1
        doc['meshes'].append(mesh)
        node['mesh'] = len(doc['meshes']) - 1
    doc['buffers'] = [{'byteLength': len(blob)}]
    return doc, blob, removed


def write_glb(doc, blob):
    blob = bytes(blob) + b'\0' * (-len(blob) % 4)
    doc['buffers'] = [{'byteLength': len(blob)}]
    js = json.dumps(doc, separators=(',', ':'), ensure_ascii=True).encode()
    js += b' ' * (-len(js) % 4)
    return (struct.pack('<4sII', b'glTF', 2, 12 + 8 + len(js) + 8 + len(blob)) + struct.pack('<I4s', len(js), b'JSON') + js
            + struct.pack('<I4s', len(blob), b'BIN\x00') + blob)


def cockpit_record():
    """What the page needs: the displays where the panel holds them, the inceptors where
    the consoles hold them, and what this module is."""
    r = lambda v: [round(float(x), 5) for x in v]
    screens = [{'id': name, 'center': r(face(0.0, b)), 'width': SCREEN_W, 'height': SCREEN_H, 'right': r(RIGHT), 'up': r(UPF)}
               for name, b in SCREEN_B.items()]
    controls = {'stick': {'anchor': r(STICK), 'right': [0, 0, 1], 'up': [0, 1, 0]},
                'throttle': {'anchor': r(THROTTLE), 'right': [0, 0, 1], 'up': [0, 1, 0]}}
    module = {'version': VERSION, 'tool': TOOL, 'design_eye': r(EYE), 'layout_eye': r(LAYOUT_EYE),
              'scale_m_per_unit': round(SCALE, 6), 'panel_origin': r(F0), 'overhead_shift': r(OVERHEAD_SHIFT),
              'lower_display': {'id': 'console', 'center': r(face(MISSION_A, MISSION_B, MISSION_GLASS)),
                                'width': 2 * MISSION_HALF_W, 'height': 2 * MISSION_HALF_H,
                                'right': r(RIGHT), 'up': r(UPF), 'overlay_offset': 0.00018},
              'standby_display': {'id': 'standby', 'center': r(face(STANDBY_A, STANDBY_B, STANDBY_GLASS)),
                                  'width': 2 * STANDBY_HALF_W, 'height': 2 * STANDBY_HALF_H,
                                  'right': r(RIGHT), 'up': r(UPF)},
              'note': ('Single-pilot eVTOL layout from the design eye: displays lean back 12 degrees within 15 degrees '
                       'of square to the eye; the glareshield leaves 15 degrees over the nose; master warning and '
                       'caution beside the primary display; right side-stick and left thrust lever at the armrest ends; '
                       'pedals ahead of the seat; overhead power, propulsion, lights, environment and parachute. '
                       'Illustrative layout fitted to this airframe, not a certified cockpit.')}
    return screens, controls, module


def over_nose_deg(eye=EYE):
    lip = face(A_TOP + 0.002, 0.0, HOOD)
    return math.degrees(math.atan2(eye[1] - lip[1], lip[0] - eye[0]))


def main():
    parser = argparse.ArgumentParser(description=__doc__.split('\n\n')[0])
    parser.add_argument('--check', action='store_true', help='build and report; publish nothing')
    args = parser.parse_args()
    doc, blob = read_glb(REFINED)
    env = Envelope(doc, blob)
    g, m = build_cockpit(env)
    add = g.bytes()
    add_len = struct.unpack_from('<I', add, 12)[0]
    add_doc = json.loads(add[20:20 + add_len])
    add_blob = add[20 + add_len + 8:]
    stripped, sblob, removed = strip_old_cockpit(doc, blob)
    merged, mblob = merge(stripped, sblob, add_doc, add_blob)
    # The last thing done to the model before it is batched: the cabin and cockpit get their surface maps and
    # the daylight that reaches them (kp2a_interior_finish.py). It needs airframe, cabin and cockpit together.
    from kp2a_interior_finish import finish_interior
    interior = finish_interior(merged, mblob, SCALE)
    # Then the exterior: paint system, glass, carbon and baked occlusion (kp2a_surface_finish.py).
    from kp2a_surface_finish import finish_kp2a_exterior
    exterior = finish_kp2a_exterior(merged, mblob)
    raw = write_glb(merged, mblob)
    WORK.mkdir(parents=True, exist_ok=True)
    source = WORK / 'flight_kp2a_cockpit_model.glb'
    source.write_bytes(raw)
    (WORK / 'cockpit_only.glb').write_bytes(add)
    triangles_added = sum(len(I) for *_, I in m.primitives())
    report = {'refined_sha256': hashlib.sha256(REFINED.read_bytes()).hexdigest(), 'source': str(source.relative_to(ROOT)),
              'source_sha256': hashlib.sha256(raw).hexdigest(), 'bytes': len(raw), 'cockpit_bytes': len(add),
              'cockpit_triangles': int(triangles_added), 'removed': removed, 'over_nose_deg': round(over_nose_deg(), 2),
              'interior_light': interior['light']}
    print(json.dumps(report, indent=2))
    if args.check:
        return
    meta_path = ASSET / 'asset.json'
    text = meta_path.read_bytes().decode('utf-8')
    newline = '\r\n' if '\r\n' in text else '\n'
    meta = json.loads(text)
    screens, controls, module = cockpit_record()
    module['cockpit_sha256'] = hashlib.sha256(add).hexdigest()
    module['removed'] = {'meshes_of': removed['parts'], 'old_panel_triangles': removed['dash_triangles']}
    # Not in cockpit_record(): build_realistic_cabins.py places that record in other cabins, and keeps their own kits.
    module['kit_screens'] = copy.deepcopy(KIT_SCREENS)
    meta['cockpit']['screens'] = screens
    meta['cockpit']['controls'] = controls
    meta['cockpit']['cockpit_module'] = module
    meta['flight_visual']['interior_finish'] = interior
    meta['flight_visual']['surface_finish'] = exterior
    meta_path.write_bytes((json.dumps(meta, ensure_ascii=False, indent=2) + '\n').replace('\n', newline).encode('utf-8'))
    from publish_kp2a_batched_visual import publish_batched
    result = publish_batched(source, meta_path, BATCHED, expected_sha256=report['source_sha256'], refined_input=REFINED)
    print(json.dumps({'published': str(BATCHED.relative_to(ROOT)), 'batch': {k: result[k] for k in list(result)[:6]}}, default=str))


if __name__ == '__main__':
    main()
