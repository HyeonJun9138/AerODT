"""Build the furniture of the passenger terminal: doors, kiosks, checks, a café, a shop, seats and the rest.

The vertiport studio shows its terminal as a realistic tycoon view: a camera 30-60 degrees down and 8-40 m away,
over a hall that people walk through. What stands in that hall is made here, one GLB per kind of thing, so that
nothing is acquired or vendored. The look is a modern Korean airport (or UAM terminal) inside: white and grey
lacquer, brushed steel, warm oak, quartz tops, dark glass screens with a lit picture on them, and light glass.

What makes a made object read as real rather than as a toy is known, and each is done here on purpose:
  proportions   every piece is drawn at its own size in metres (a 1.05 m counter, a 0.45 m seat, a 2.2 m arch);
  edges         visible edges are chamfered by 1-2 cm with their own flat facet, so a box catches a line of light
                along each edge as a machined or lacquered part does; soft things (cushions, arms) are rounded with
                smooth normals instead;
  shade         the shade of each object's own creases and of the floor under it is baked into its vertex colours
                (a raycast of the hemisphere over every vertex, `occlusion`), so a part stands on the floor and a
                recess looks recessed even under the display's flat light (a constant and the sun);
  finish        each vertex names a finish (lacquer, brushed steel, oak, quartz, fabric, glossy screen glass ...)
                through a 32x16 texture of cells: the cell gives roughness and metalness, and for a lit sign or a
                screen picture an emissive colour, so one material serves the whole object;
  detail        the things people recognise an object by are there and nothing else: the card slot and passport
                reader of a kiosk, the zone lights of an arch, lead curtains and rollers of an x-ray, the bands on
                glass doors, pastries under a lit case, packets on shelves, grout between tiles.

Conventions (shared with the people of build_people.py): glTF 2.0, +Y up, metres, the FRONT (the customer's side)
faces +Z, the origin is the middle of the footprint on the floor (y = 0). One mesh with at most two primitives:
an opaque PBR material (vertex colour with the baked shade, the finish texture) and, where there is glass, a
second material blended (`alphaMode: BLEND`, double sided). No people.

`manifest.json` lists each kind with its file, sha256, bytes, triangles, footprint [width x, depth z], height and
the points the simulation needs, in the model's own metres on the floor: `service_m` (where the person being
served stands), `queue_dir` (the way a queue grows from there), `seats_m` ([x, z, heading]), `staff_m`; a few kinds
add their own (`doors_m`, `portal_m`, `lane_m`, `pass_dir`, `seat_height_m`, `belt_*`).

    python project_support/tools/visual_assets/build_terminal_furniture.py [--out <dir>] [--preview <dir>]

The output is the same bytes on every run (no clock, no unseeded randomness).
"""
from __future__ import annotations

import argparse
import hashlib
import json
import math
import struct
import zlib
from contextlib import contextmanager
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parents[3]
OUT = ROOT / 'digital_twin/model_library/visual_assets/procedural/terminal_furniture'
TOOL = 'project_support/tools/visual_assets/build_terminal_furniture.py'
VERSION = 'aerodt_terminal_furniture_20261123_r1'
AMBIENT, SUNLIGHT = 0.354, 0.64        # what the display lights a model with (build_people.py measured them)
CELL = 0.6                             # the largest face cell (m): big faces are split so the baked shade can vary
EMISSIVE = 0.55                        # the emissive factor of the opaque material (the cells carry the colour)
GLASS_ALPHA = 0.26
TRIANGLE_BUDGET = 4000


# ---- finishes ---------------------------------------------------------------------------------------------------
# name: (cell, roughness, metalness 0..1 (times the material's 0.6), emissive sRGB or None). The cells are laid out
# 8 across, 2 down in a 32x16 texture (4 x 8 px each) and sampled at their centres with nearest filtering.
# Metalness is kept low on purpose: the display has no reflected environment (Cesium 1.143 here: a constant ambient
# and the sun, no specular image-based light), so a truly metallic surface goes dark indoors. Steel reads as steel
# from its colour, a little sheen and the line of light on its chamfers.
FINISHES = {
    'paint': (0, 0.52, 0.0, None),      # lacquer, powder coat, laminate
    'matte': (1, 0.84, 0.0, None),      # matte plastic, plaster, soil
    'steel': (2, 0.40, 0.35, None),     # brushed steel, satin anodised aluminium
    'chrome': (3, 0.24, 0.5, None),     # polished steel
    'wood': (4, 0.64, 0.0, None),       # oiled oak, walnut
    'stone': (5, 0.34, 0.0, None),      # quartz, porcelain tile
    'fabric': (6, 0.93, 0.0, None),     # upholstery, belt webbing, mats
    'rubber': (7, 0.86, 0.0, None),     # rubber, lead curtains
    'gloss': (8, 0.16, 0.0, None),      # screen glass, glossy black
    'glow': (9, 0.30, 0.0, (255, 255, 255)),
    'amber': (10, 0.30, 0.0, (255, 182, 64)),
    'blue': (11, 0.30, 0.0, (96, 160, 255)),
    'green': (12, 0.30, 0.0, (70, 225, 130)),
    'red': (13, 0.30, 0.0, (255, 84, 72)),
    'warm': (14, 0.30, 0.0, (255, 226, 176)),
    'dim': (15, 0.30, 0.0, (92, 104, 122)),
}
GLOWING = {v[0] for v in FINISHES.values() if v[3] is not None}


def srgb(hex_colour):
    """Linear RGB of '#rrggbb'."""
    c = np.array([int(hex_colour[i:i + 2], 16) for i in (1, 3, 5)]) / 255.0
    return np.where(c <= 0.04045, c / 12.92, ((c + 0.055) / 1.055) ** 2.4)


class Style:
    """A colour (sRGB hex) and a finish; glass goes to the blended primitive."""

    def __init__(self, hex_colour, finish='paint', glass=False):
        self.rgb = srgb(hex_colour)
        self.cell = FINISHES[finish][0] if not glass else 0
        self.glass = glass

    def shade(self, factor):
        """The same finish, lighter or darker (factor on linear colour)."""
        other = Style.__new__(Style)
        other.rgb, other.cell, other.glass = np.clip(self.rgb * factor, 0, 1), self.cell, self.glass
        return other


S = Style
# The palette of the hall (sRGB). Named for what they are, not for a part.
ALU = S('#c3c8cc', 'steel')            # satin anodised aluminium
ALU_DARK = S('#5c6268', 'steel')
STEEL = S('#b4b9bd', 'steel')          # brushed stainless
CHROME = S('#d8dbde', 'chrome')
WHITE = S('#ebedec')                   # white lacquer
LIGHT = S('#d3d6d8')                   # light grey lacquer
WARM_GREY = S('#c8c4bc')
GREY = S('#8e9398')
CHARCOAL = S('#383c41')
BLACK = S('#1c1e21', 'matte')
RUBBER = S('#26282b', 'rubber')
OAK = S('#b98b5c', 'wood')
OAK_LIGHT = S('#cfa676', 'wood')
WALNUT = S('#6b4630', 'wood')
QUARTZ = S('#e7e4dd', 'stone')
TERRAZZO = S('#d2cfc8', 'stone')
SCREEN = S('#0b0f14', 'gloss')
NAVY = S('#16294a')
GLASS = S('#d4e6ea', glass=True)
GLASS_DARK = S('#7f9399', glass=True)
FROST = S('#eef3f4', 'matte')          # the manifestation bands on glass doors
# lit parts (the cell's emission adds to the lit colour)
G_WHITE = S('#f2f6fa', 'glow')
G_AMBER = S('#ffbe45', 'amber')
G_BLUE = S('#3c8cff', 'blue')
G_GREEN = S('#2fd27a', 'green')
G_RED = S('#ff4a3e', 'red')
G_WARM = S('#fff0d8', 'warm')
G_DIM = S('#8c9aae', 'dim')


# ---- geometry -----------------------------------------------------------------------------------------------------

def rot(yaw=0.0, pitch=0.0, roll=0.0):
    """Roll about z, then pitch about x (positive tips +Y toward +Z), then yaw about y (positive turns +Z to +X)."""
    y, p, r = (math.radians(a) for a in (yaw, pitch, roll))
    ry = np.array([[math.cos(y), 0, math.sin(y)], [0, 1, 0], [-math.sin(y), 0, math.cos(y)]])
    rx = np.array([[1, 0, 0], [0, math.cos(p), -math.sin(p)], [0, math.sin(p), math.cos(p)]])
    rz = np.array([[math.cos(r), -math.sin(r), 0], [math.sin(r), math.cos(r), 0], [0, 0, 1]])
    return ry @ rx @ rz


def unit(v):
    v = np.asarray(v, float)
    return v / max(np.linalg.norm(v), 1e-12)


def ear_clip(points):
    """Triangles of a simple polygon (2-D, either winding)."""
    pts = [np.asarray(p, float) for p in points]
    area = sum(pts[i][0] * pts[(i + 1) % len(pts)][1] - pts[(i + 1) % len(pts)][0] * pts[i][1] for i in range(len(pts)))
    order = list(range(len(pts))) if area > 0 else list(range(len(pts)))[::-1]
    tris = []
    guard = 0
    while len(order) > 3 and guard < 10000:
        guard += 1
        for k in range(len(order)):
            a, b, c = order[k - 1], order[k], order[(k + 1) % len(order)]
            pa, pb, pc = pts[a], pts[b], pts[c]
            if (pb[0] - pa[0]) * (pc[1] - pa[1]) - (pb[1] - pa[1]) * (pc[0] - pa[0]) <= 1e-12:
                continue
            inside = False
            for o in order:
                if o in (a, b, c):
                    continue
                p = pts[o]
                d1 = (pb[0] - pa[0]) * (p[1] - pa[1]) - (pb[1] - pa[1]) * (p[0] - pa[0])
                d2 = (pc[0] - pb[0]) * (p[1] - pb[1]) - (pc[1] - pb[1]) * (p[0] - pb[0])
                d3 = (pa[0] - pc[0]) * (p[1] - pc[1]) - (pa[1] - pc[1]) * (p[0] - pc[0])
                if d1 >= 0 and d2 >= 0 and d3 >= 0:
                    inside = True
                    break
            if not inside:
                tris.append((a, b, c))
                order.pop(k)
                break
    tris.append(tuple(order))
    return tris


class Mesh:
    """Triangles in two parts (opaque and glass), each vertex with a position, normal, linear colour and finish."""

    def __init__(self):
        self.parts = {'solid': ([], [], [], [], []), 'glass': ([], [], [], [], [])}
        self.frames = [(np.eye(3), np.zeros(3))]

    @contextmanager
    def at(self, at=(0, 0, 0), yaw=0.0, pitch=0.0, roll=0.0):
        r0, t0 = self.frames[-1]
        self.frames.append((r0 @ rot(yaw, pitch, roll), r0 @ np.asarray(at, float) + t0))
        try:
            yield
        finally:
            self.frames.pop()

    def add(self, style, points, normals, tris):
        """Add triangles; each is turned to face its vertices' normals, and slivers of no area are dropped."""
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
        pos, nrm, col, cell, idx = self.parts['glass' if style.glass else 'solid']
        base = len(pos)
        pos.extend(points @ r.T + t)
        nrm.extend(normals @ r.T)
        col.extend([style.rgb] * len(points))
        cell.extend([style.cell] * len(points))
        idx.extend((base + a, base + b, base + c) for a, b, c in keep)

    # -- flat pieces
    def poly(self, points, style, normal=None):
        points = np.asarray(points, float)
        newell = np.zeros(3)
        for i in range(len(points)):
            a, b = points[i], points[(i + 1) % len(points)]
            newell += [(a[1] - b[1]) * (a[2] + b[2]), (a[2] - b[2]) * (a[0] + b[0]), (a[0] - b[0]) * (a[1] + b[1])]
        normal = unit(newell if normal is None else normal)
        self.add(style, points, [normal] * len(points), [(0, i, i + 1) for i in range(1, len(points) - 1)])

    def grid(self, origin, eu, ev, nu, nv, style, normal):
        origin, eu, ev = (np.asarray(v, float) for v in (origin, eu, ev))
        pts = [origin + eu * i / nu + ev * j / nv for j in range(nv + 1) for i in range(nu + 1)]
        tris = []
        for j in range(nv):
            for i in range(nu):
                a = j * (nu + 1) + i
                tris += [(a, a + 1, a + nu + 2), (a, a + nu + 2, a + nu + 1)]
        self.add(style, pts, [unit(normal)] * len(pts), tris)

    def rect(self, x0, y0, x1, y1, z, style):
        """A rectangle facing +Z at depth z (in the current frame): signs, screens, labels."""
        big = min(abs(x1 - x0), abs(y1 - y0)) > CELL
        n = (max(1, int(math.ceil(abs(x1 - x0) / CELL))), max(1, int(math.ceil(abs(y1 - y0) / CELL)))) if big else (1, 1)
        self.grid((x0, y0, z), (x1 - x0, 0, 0), (0, y1 - y0, 0), n[0], n[1], style, (0, 0, 1))

    def disc(self, cx, cy, r, z, style, sides=14):
        self.poly([(cx + r * math.cos(2 * math.pi * k / sides), cy + r * math.sin(2 * math.pi * k / sides), z) for k in range(sides)], style, (0, 0, 1))

    def ring(self, cx, cy, r0, r1, z, style, sides=16):
        for k in range(sides):
            a, b = 2 * math.pi * k / sides, 2 * math.pi * (k + 1) / sides
            self.poly([(cx + r0 * math.cos(a), cy + r0 * math.sin(a), z), (cx + r1 * math.cos(a), cy + r1 * math.sin(a), z),
                       (cx + r1 * math.cos(b), cy + r1 * math.sin(b), z), (cx + r0 * math.cos(b), cy + r0 * math.sin(b), z)], style, (0, 0, 1))

    def flat(self, points2d, z, style):
        """A flat polygon facing +Z (any simple outline)."""
        pts = [(x, y, z) for x, y in points2d]
        self.add(style, pts, [(0, 0, 1)] * len(pts), ear_clip(points2d))

    # -- solids
    def box(self, c, s, style, r=0.0, skip=(), cell=CELL):
        """A box, its edges chamfered by r with a flat facet each (the line of light a machined edge catches)."""
        names = {'left': (0, -1), 'right': (0, 1), 'bottom': (1, -1), 'top': (1, 1), 'back': (2, -1), 'front': (2, 1)}
        skip = {names[k] for k in skip}
        c, h = np.asarray(c, float), np.asarray(s, float) / 2
        r = min(r, 0.45 * h.min()) if r >= 0.009 else 0.0      # a chamfer under 9 mm is not seen: a plain box
        inner = h - r
        big = sorted(2 * h)[1] > 0.25                            # only a panel (two sides of some size) is split
        lines = [np.linspace(-inner[k], inner[k], (max(1, int(math.ceil(2 * inner[k] / cell - 1e-9))) if big else 1) + 1) for k in range(3)]
        for a in range(3):
            u, v = (a + 1) % 3, (a + 2) % 3
            for sign in (-1, 1):
                if (a, sign) in skip:
                    continue
                n = np.zeros(3); n[a] = sign
                o = c.copy(); o[a] += sign * h[a]; o[u] -= inner[u]; o[v] -= inner[v]
                eu, ev = np.zeros(3), np.zeros(3)
                eu[u], ev[v] = 2 * inner[u], 2 * inner[v]
                self.grid(o, eu, ev, len(lines[u]) - 1, len(lines[v]) - 1, style, n)
        if r <= 0:
            return
        for a, b in ((0, 1), (1, 2), (0, 2)):
            k = 3 - a - b
            for sa in (-1, 1):
                for sb in (-1, 1):
                    n = np.zeros(3); n[a], n[b] = sa, sb
                    for c0, c1 in zip(lines[k], lines[k][1:]):
                        quad = []
                        for ca, cb, ck in ((h[a], inner[b], c0), (h[a], inner[b], c1), (inner[a], h[b], c1), (inner[a], h[b], c0)):
                            p = c.copy(); p[a] += sa * ca; p[b] += sb * cb; p[k] += ck
                            quad.append(p)
                        self.poly(quad, style, n)
        for sx in (-1, 1):
            for sy in (-1, 1):
                for sz in (-1, 1):
                    sg = np.array([sx, sy, sz], float)
                    pts = [c + sg * np.array(v) for v in ((h[0], inner[1], inner[2]), (inner[0], h[1], inner[2]), (inner[0], inner[1], h[2]))]
                    self.poly(pts, style, sg)

    def rbox(self, c, s, style, r):
        """A box rounded by r with smooth normals: cushions, arms, soft corners."""
        c, h = np.asarray(c, float), np.asarray(s, float) / 2
        r = min(r, 0.49 * h.min())
        inner = h - r
        lines = []
        for k in range(3):
            n = max(1, int(math.ceil(2 * inner[k] / CELL - 1e-9)))
            lines.append(np.r_[-h[k], np.linspace(-inner[k], inner[k], n + 1), h[k]])
        for a in range(3):
            u, v = (a + 1) % 3, (a + 2) % 3
            for sign in (-1, 1):
                pts, nrm = [], []
                for cv in lines[v]:
                    for cu in lines[u]:
                        p = np.zeros(3); p[a] = sign * h[a]; p[u] = cu; p[v] = cv
                        q = np.clip(p, -inner, inner)
                        d = unit(p - q)
                        pts.append(c + q + r * d); nrm.append(d)
                nu = len(lines[u])
                tris = []
                for j in range(len(lines[v]) - 1):
                    for i in range(nu - 1):
                        i0 = j * nu + i
                        tris += [(i0, i0 + 1, i0 + nu + 1), (i0, i0 + nu + 1, i0 + nu)]
                self.add(style, pts, nrm, tris)

    def lathe(self, profile, style, sides=16, c=(0, 0, 0), phase=0.0):
        """A solid of revolution about +Y from (radius, height) pairs; each profile segment keeps its own facet."""
        c = np.asarray(c, float)
        angles = [phase + 2 * math.pi * k / sides for k in range(sides + 1)]
        for (r0, y0), (r1, y1) in zip(profile, profile[1:]):
            length = math.hypot(r1 - r0, y1 - y0)
            if length < 1e-9:
                continue
            nr, ny = (y1 - y0) / length, -(r1 - r0) / length
            pts, nrm = [], []
            for a in angles:
                sa, ca = math.sin(a), math.cos(a)
                pts += [c + (r0 * sa, y0, r0 * ca), c + (r1 * sa, y1, r1 * ca)]
                nrm += [(nr * sa, ny, nr * ca)] * 2
            tris = []
            for k in range(sides):
                i = 2 * k
                tris += [(i, i + 1, i + 3), (i, i + 3, i + 2)]
            self.add(style, pts, nrm, tris)

    def tube(self, points, radius, style, sides=8, caps=False):
        """A round bar through the points (legs, rails, stems)."""
        points = [np.asarray(p, float) for p in points]
        for a, b in zip(points, points[1:]):
            d = unit(b - a)
            helper = np.array([0, 1.0, 0]) if abs(d[1]) < 0.9 else np.array([1.0, 0, 0])
            u = unit(np.cross(d, helper)); v = np.cross(d, u)
            pts, nrm = [], []
            for k in range(sides + 1):
                t = 2 * math.pi * k / sides
                radial = u * math.cos(t) + v * math.sin(t)
                pts += [a + radius * radial, b + radius * radial]
                nrm += [radial, radial]
            tris = []
            for k in range(sides):
                i = 2 * k
                tris += [(i, i + 1, i + 3), (i, i + 3, i + 2)]
            self.add(style, pts, nrm, tris)
            if caps:
                for end, sign in ((a, -1), (b, 1)):
                    if (sign < 0 and end is not points[0]) or (sign > 0 and end is not points[-1]):
                        continue
                    self.poly([end + radius * (u * math.cos(2 * math.pi * k / sides) + v * math.sin(2 * math.pi * k / sides)) for k in range(sides)], style, d * sign)

    def prism(self, outline, axis, a0, a1, style):
        """An outline extruded along an axis: 'x' takes (z, y) points, 'z' takes (x, y), 'y' takes (x, z)."""
        def at(p, a):
            u, v = p
            return {'x': (a, v, u), 'z': (u, v, a), 'y': (u, a, v)}[axis]
        axis_n = np.array({'x': (1, 0, 0), 'y': (0, 1, 0), 'z': (0, 0, 1)}[axis], float)
        for a, sign in ((a0, -1), (a1, 1)):
            pts = [at(p, a) for p in outline]
            self.add(style, pts, [axis_n * sign] * len(pts), ear_clip(outline))
        centre = np.mean([at(p, (a0 + a1) / 2) for p in outline], axis=0)
        for p, q in zip(outline, outline[1:] + outline[:1]):
            quad = [at(p, a0), at(q, a0), at(q, a1), at(p, a1)]
            n = np.cross(np.subtract(quad[1], quad[0]), axis_n)
            mid = np.mean(quad, axis=0)
            if n @ (mid - centre) < 0:
                n = -n
            self.poly(quad, style, n)

    def surface(self, points, tris, style):
        """Free triangles; normals from the faces (smooth), front by winding."""
        points = np.asarray(points, float)
        nrm = np.zeros_like(points)
        for a, b, c in tris:
            nrm[[a, b, c]] += np.cross(points[b] - points[a], points[c] - points[a])
        nrm /= np.maximum(np.linalg.norm(nrm, axis=1, keepdims=True), 1e-12)
        self.add(style, points, nrm, tris)


# ---- signs and screens (drawn on a plane facing +Z of the current frame) ----------------------------------------

def hangul(m, x0, y, n, size, z, style):
    """A word of n square glyph blocks (reads as Korean at a distance)."""
    for k in range(n):
        m.rect(x0 + k * size * 1.18, y - size / 2, x0 + k * size * 1.18 + size, y + size / 2, z, style)
    return x0 + n * size * 1.18


def latin(m, x0, y, length, size, z, style, seed):
    """A line of word blocks of uneven length (reads as Latin text at a distance)."""
    rng = np.random.default_rng(seed)
    x = x0
    while x < x0 + length - size:
        w = min(size * rng.uniform(1.6, 4.2), x0 + length - x)
        m.rect(x, y - size * 0.36, x + w, y + size * 0.36, z, style)
        x += w + size * 0.55


def pictogram(m, cx, cy, s, z, style, kind='male'):
    """A standing figure s tall: 'male' (trousers) or 'female' (dress)."""
    m.disc(cx, cy + 0.39 * s, 0.095 * s, z, style, 12)
    if kind == 'female':
        m.flat([(cx - 0.11 * s, cy + 0.26 * s), (cx + 0.11 * s, cy + 0.26 * s), (cx + 0.21 * s, cy - 0.10 * s), (cx - 0.21 * s, cy - 0.10 * s)], z, style)
        for sx in (-1, 1):
            m.rect(cx + sx * 0.075 * s - 0.035 * s, cy - 0.5 * s, cx + sx * 0.075 * s + 0.035 * s, cy - 0.10 * s, z, style)
            m.flat([(cx + sx * 0.12 * s, cy + 0.25 * s), (cx + sx * 0.17 * s, cy + 0.25 * s), (cx + sx * 0.23 * s, cy + 0.02 * s), (cx + sx * 0.18 * s, cy + 0.0 * s)], z, style)
    else:
        m.rect(cx - 0.13 * s, cy - 0.06 * s, cx + 0.13 * s, cy + 0.27 * s, z, style)
        for sx in (-1, 1):
            m.rect(cx + sx * 0.065 * s - 0.05 * s, cy - 0.5 * s, cx + sx * 0.065 * s + 0.05 * s, cy - 0.04 * s, z, style)
            m.rect(cx + sx * 0.165 * s - 0.03 * s, cy - 0.02 * s, cx + sx * 0.165 * s + 0.03 * s, cy + 0.26 * s, z, style)


def arrow(m, cx, cy, s, z, style, heading=0.0):
    """An arrow s long pointing along heading (0 = +x in the plane, 90 = up)."""
    a = math.radians(heading)
    shape = [(-0.5, -0.12), (0.05, -0.12), (0.05, -0.3), (0.5, 0.0), (0.05, 0.3), (0.05, 0.12), (-0.5, 0.12)]
    m.flat([(cx + s * (x * math.cos(a) - y * math.sin(a)), cy + s * (x * math.sin(a) + y * math.cos(a))) for x, y in shape], z, style)


def plane_icon(m, cx, cy, s, z, style):
    """An aircraft seen from above, nose to the upper right (the departures symbol)."""
    shape = [(0.0, 0.5), (0.05, 0.42), (0.05, 0.12), (0.45, -0.08), (0.45, -0.16), (0.05, -0.04), (0.05, -0.32), (0.16, -0.42),
             (0.16, -0.48), (0.0, -0.44), (-0.16, -0.48), (-0.16, -0.42), (-0.05, -0.32), (-0.05, -0.04), (-0.45, -0.16),
             (-0.45, -0.08), (-0.05, 0.12), (-0.05, 0.42)]
    a = math.radians(-40)
    m.flat([(cx + s * (x * math.cos(a) - y * math.sin(a)), cy + s * (x * math.sin(a) + y * math.cos(a))) for x, y in shape], z, style)


SEGMENTS = {'0': 'abcdef', '1': 'bc', '2': 'abged', '3': 'abgcd', '4': 'fgbc', '5': 'afgcd', '6': 'afgedc', '7': 'abc',
            '8': 'abcdefg', '9': 'abcfgd', 'A': 'abcefg'}


def digit(m, ch, x, y, w, h, z, style):
    """A seven-segment character in the box (x, y) .. (x + w, y + h)."""
    t = 0.2 * w
    bars = {'a': (x, y + h - t, x + w, y + h), 'g': (x, y + h / 2 - t / 2, x + w, y + h / 2 + t / 2), 'd': (x, y, x + w, y + t),
            'f': (x, y + h / 2, x + t, y + h), 'b': (x + w - t, y + h / 2, x + w, y + h), 'e': (x, y, x + t, y + h / 2), 'c': (x + w - t, y, x + w, y + h / 2)}
    for s in SEGMENTS[ch]:
        m.rect(*bars[s][:2], *bars[s][2:], z, style)


def flight_row(m, x0, x1, y, h, z, seed, status):
    """One row of a departures screen: time, flight, destination, gate, status."""
    rng = np.random.default_rng(seed)
    w = x1 - x0
    m.rect(x0, y - h * 0.32, x0 + w * 0.09, y + h * 0.32, z, G_AMBER)
    m.rect(x0 + w * 0.12, y - h * 0.32, x0 + w * 0.12 + w * rng.uniform(0.08, 0.11), y + h * 0.32, z, G_WHITE)
    x = x0 + w * 0.28
    for k in range(int(rng.integers(2, 4))):
        size = w * rng.uniform(0.035, 0.05)
        m.rect(x, y - h * 0.34, x + size, y + h * 0.34, z, G_WHITE)
        x += size * 1.2
    m.rect(x0 + w * 0.28 + w * 0.2, y - h * 0.22, x0 + w * 0.28 + w * 0.2 + w * rng.uniform(0.06, 0.12), y + h * 0.22, z, G_DIM)
    m.rect(x0 + w * 0.66, y - h * 0.32, x0 + w * 0.71, y + h * 0.32, z, G_AMBER)
    style = {'ok': G_GREEN, 'board': G_AMBER, 'gate': G_WHITE, 'late': G_RED}[status]
    m.rect(x0 + w * 0.78, y - h * 0.32, x0 + w * (0.78 + rng.uniform(0.12, 0.2)), y + h * 0.32, z, style)


# ---- the pieces -----------------------------------------------------------------------------------------------

def glazed_leaf(m, x0, x1, y0, y1, z, frame=ALU, stile=0.045, depth=0.04, bands=True):
    """A framed glass door leaf (or fixed light) in the plane z, with the safety bands at 1.0 and 1.5 m."""
    m.box(((x0 + x1) / 2, y0 + 0.045, z), (x1 - x0, 0.09, depth), frame, r=0.006)
    m.box(((x0 + x1) / 2, y1 - 0.03, z), (x1 - x0, 0.06, depth), frame, r=0.006)
    for x in (x0 + stile / 2, x1 - stile / 2):
        m.box((x, (y0 + y1) / 2, z), (stile, y1 - y0 - 0.15, depth), frame, r=0.006)
    m.box(((x0 + x1) / 2, (y0 + y1) / 2 + 0.015, z), (x1 - x0 - 2 * stile, y1 - y0 - 0.15, 0.012), GLASS)
    if bands:
        for y in (1.0, 1.5):
            m.box(((x0 + x1) / 2, y, z), (x1 - x0 - 2 * stile, 0.05, 0.016), FROST)


def stool(m, x, z, seat=0.66, radius=0.17, base=0.19):
    m.lathe([(0, 0), (base, 0), (base, 0.012), (base * 0.85, 0.035), (0.03, 0.05), (0, 0.05)], CHARCOAL, 20, (x, 0, z))
    m.lathe([(0.022, 0.05), (0.022, seat - 0.05)], CHROME, 10, (x, 0, z))
    m.lathe([(0.14, 0.27), (0.15, 0.285), (0.14, 0.30)], CHROME, 16, (x, 0, z))
    for k in range(3):
        a = 2 * math.pi * k / 3
        m.tube([(x, 0.285, z), (x + 0.14 * math.sin(a), 0.285, z + 0.14 * math.cos(a))], 0.008, CHROME, 6)
    m.lathe([(0, seat - 0.05), (0.05, seat - 0.05), (radius, seat - 0.035), (radius + 0.005, seat - 0.015), (radius - 0.005, seat), (0, seat + 0.005)], CHARCOAL, 20, (x, 0, z))


def monitor(m, c, w, h, style_ui=G_BLUE, yaw=0.0, tilt=-8.0, stand=0.12):
    """A flat monitor on a foot, its screen facing +Z of the frame (turn with yaw)."""
    with m.at(c, yaw=yaw):
        m.box((0, 0.006, -0.03), (0.2, 0.012, 0.16), CHARCOAL, r=0.004)
        m.box((0, stand / 2 + 0.01, -0.06), (0.05, stand, 0.02), ALU_DARK, r=0.005)
        with m.at((0, stand + h / 2, -0.04), pitch=tilt):
            m.box((0, 0, 0), (w, h, 0.022), BLACK, r=0.006)
            m.rect(-w / 2 + 0.012, -h / 2 + 0.014, w / 2 - 0.012, h / 2 - 0.012, 0.0115, SCREEN)
            m.rect(-w / 2 + 0.02, -h / 2 + 0.022, w / 2 - 0.02, h / 2 - 0.02, 0.0135, style_ui.shade(0.35))
            m.rect(-w / 2 + 0.02, h / 2 - 0.05, w / 2 - 0.02, h / 2 - 0.02, 0.015, style_ui)
            for k in range(3):
                m.rect(-w / 2 + 0.035, h / 2 - 0.08 - k * 0.035, -w / 2 + 0.035 + w * (0.55 - 0.1 * k), h / 2 - 0.065 - k * 0.035, 0.015, G_DIM)


def rollers(m, x0, x1, z0, z1, y, pitch=0.085, radius=0.024):
    """A run of conveyor rollers across x between z0 and z1, their tops at y."""
    n = int((z1 - z0) / pitch)
    for k in range(n):
        z = z0 + (k + 0.5) * (z1 - z0) / n
        m.tube([(x0, y - radius, z), (x1, y - radius, z)], radius, CHROME, 6)


# ---- the models -------------------------------------------------------------------------------------------------

def doorway(width, opening, band, front_sign, back_sign):
    """An automatic sliding door set: aluminium jambs, fixed side lights, two leaves slid open in front of them,
    a transom, the operator housing and a lit sign band on top; a ribbed mat runs through under the doors."""
    m = Mesh()
    jamb, depth = 0.09, 0.18
    side = (width - 2 * jamb - opening) / 2
    leaf = opening / 2 + 0.05
    mat_w = opening + 0.9
    m.box((0, 0.007, 0), (mat_w, 0.014, 0.6), S('#3b3e42', 'fabric'), r=0.003)
    for k in range(10):
        m.box((0, 0.0145, -0.27 + k * 0.06), (mat_w - 0.08, 0.004, 0.024), S('#2a2c2f', 'rubber'), skip=('bottom',))
    for sx in (-1, 1):
        m.box((sx * (mat_w / 2 - 0.01), 0.008, 0), (0.02, 0.016, 0.6), ALU, r=0.003)
    for sx in (-1, 1):
        m.box((sx * (width / 2 - jamb / 2), 1.32, 0), (jamb, 2.64, depth), ALU, r=0.014)
        # fixed side light, behind the leaf
        x_in, x_out = sx * (opening / 2 + 0.02), sx * (width / 2 - jamb)
        glazed_leaf(m, min(x_in, x_out), max(x_in, x_out), 0.0, 2.32, -0.045, bands=True)
        # the sliding leaf, open: in front of the side light
        a, b = sx * (opening / 2 - 0.02), sx * (opening / 2 - 0.02 + leaf)
        glazed_leaf(m, min(a, b), max(a, b), 0.012, 2.30, 0.035, bands=True)
        m.box((sx * (opening / 2 - 0.005), 1.16, -0.045), (0.05, 2.32, 0.06), ALU, r=0.008)   # mullion
    m.box((0, 0.004, 0.035), (width - 2 * jamb, 0.008, 0.05), ALU_DARK, r=0.002)               # floor guide
    m.box((0, 2.355, 0), (width - 2 * jamb, 0.07, 0.12), ALU, r=0.01)                          # transom
    m.box((0, 2.51, 0), (width, 0.24, 0.24), ALU, r=0.016)                                     # operator housing
    for sz in (-1, 1):
        m.box((0, 2.45, sz * 0.121), (width - 0.1, 0.008, 0.004), ALU_DARK)                     # its access seam
        m.lathe([(0, 0), (0.035, 0), (0.03, -0.018), (0, -0.026)], BLACK, 10, (0, 2.39, sz * 0.07))   # the motion sensor
    m.box((0, 2.81, 0), (width, 0.38, 0.22), band[0], r=0.012)                                 # sign band
    for sign, yaw in ((front_sign, 0.0), (back_sign, 180.0)):
        with m.at((0, 2.81, 0), yaw=yaw):
            sign(m, 0.1115)
    return m


def entrance():
    def sign(m, z):
        m.rect(-1.9, -0.16, 1.9, 0.16, z, NAVY.shade(0.85))
        m.rect(-0.98, -0.14, -0.7, 0.14, z + 0.002, G_WHITE)
        m.rect(-0.94, -0.1, -0.77, 0.1, z + 0.004, NAVY)
        arrow(m, -0.84, -0.005, 0.17, z + 0.006, G_WHITE, 0)
        hangul(m, -0.6, 0.045, 2, 0.15, z + 0.002, G_WHITE)
        latin(m, -0.6, -0.105, 1.45, 0.075, z + 0.002, G_DIM, 11)
    m = doorway(4.0, 1.8, (NAVY,), sign, sign)
    return m, dict(service_m=[0.0, 0.45], queue_dir=[0.0, 1.0], staff_m=None, pass_dir=[0.0, -1.0])


def exit_door():
    def front(m, z):
        m.rect(-1.4, -0.16, 1.4, 0.16, z, S('#11804a', 'green'))
        m.rect(-0.86, -0.14, -0.58, 0.14, z + 0.002, G_WHITE)
        m.rect(-0.82, -0.115, -0.66, 0.11, z + 0.004, S('#11804a', 'green'))
        with m.at((-0.71, -0.005, z + 0.006), roll=-12):
            pictogram(m, 0, 0, 0.2, 0, G_WHITE)
        arrow(m, -0.47, 0.0, 0.14, z + 0.002, G_WHITE, 0)
        hangul(m, -0.32, 0.045, 2, 0.15, z + 0.002, G_WHITE)
        latin(m, -0.32, -0.105, 1.0, 0.075, z + 0.002, G_WHITE, 21)

    def back(m, z):                                  # one way: no entry from outside
        m.rect(-1.4, -0.16, 1.4, 0.16, z, CHARCOAL)
        m.disc(-0.62, 0, 0.14, z + 0.002, G_WHITE, 20)
        m.ring(-0.62, 0, 0.105, 0.14, z + 0.004, G_RED, 20)
        m.rect(-0.71, -0.025, -0.53, 0.025, z + 0.004, G_RED)
        hangul(m, -0.4, 0.045, 4, 0.13, z + 0.002, G_WHITE)
        latin(m, -0.4, -0.105, 1.0, 0.07, z + 0.002, G_DIM, 22)
    m = doorway(3.0, 1.3, (S('#1d6b45'),), front, back)
    # floor arrows on the mat pointing the one way through (-Z)
    with m.at((0, 0.0175, 0.04), pitch=-90):
        for k in range(2):
            y = 0.1 - k * 0.2
            m.flat([(-0.2, y - 0.07), (0, y + 0.07), (0.2, y - 0.07), (0.2, y - 0.13), (0, y + 0.01), (-0.2, y - 0.13)], 0, S('#e9efe9', 'matte'))
    return m, dict(service_m=[0.0, 0.45], queue_dir=[0.0, 1.0], staff_m=None, pass_dir=[0.0, -1.0])


def kiosk():
    """Self check-in kiosk: a slim white body on a dark plinth, a shelf with the passport reader, the screen tipped
    back 22 degrees in its own housing, card reader and boarding-pass printer under the shelf."""
    m = Mesh()
    m.box((0, 0.03, -0.075), (0.44, 0.06, 0.34), CHARCOAL, r=0.008)                      # plinth (recessed)
    m.box((0, 0.52, -0.0775), (0.52, 0.92, 0.395), WHITE, r=0.024)                      # lower body z -.275 .. .12
    m.box((0, 0.995, 0.1075), (0.60, 0.05, 0.335), LIGHT, r=0.014)                      # shelf to the front edge
    m.box((0, 1.31, -0.19), (0.56, 0.58, 0.17), WHITE, r=0.024)                         # the back of the head
    m.prism([(0.10, 1.02), (-0.125, 1.56), (-0.12, 1.02)], 'x', -0.27, 0.27, LIGHT)        # cheeks under the housing
    tilt, length, thick = 22.0, 0.62, 0.07
    up = np.array([0, math.cos(math.radians(tilt)), -math.sin(math.radians(tilt))])
    out = np.array([0, math.sin(math.radians(tilt)), math.cos(math.radians(tilt))])
    centre = np.array([0, 1.02, 0.155]) + up * length / 2 - out * thick / 2
    with m.at(centre, pitch=-tilt):
        m.box((0, 0, 0), (0.56, length, thick), WHITE, r=0.02)
        z = thick / 2
        m.rect(-0.255, -0.27, 0.255, 0.285, z + 0.001, SCREEN)
        m.rect(-0.235, -0.25, 0.235, 0.265, z + 0.004, S('#dfe8f2', 'glow'))
        m.rect(-0.235, 0.205, 0.235, 0.265, z + 0.007, S('#1f5fbf', 'blue'))
        m.rect(-0.21, -0.03, -0.012, 0.16, z + 0.007, S('#2f7cf0', 'blue'))
        m.rect(0.012, -0.03, 0.21, 0.16, z + 0.007, S('#20a86f', 'green'))
        for k in range(3):
            m.rect(-0.21, -0.08 - k * 0.04, -0.21 + 0.3 - 0.06 * k, -0.06 - k * 0.04, z + 0.007, G_DIM)
        m.rect(-0.08, -0.235, 0.08, -0.205, z + 0.007, S('#1f5fbf', 'blue'))
        m.lathe([(0, 0), (0.008, 0), (0.008, 0.004)], BLACK, 8, (0, 0.30, z))        # camera
    m.box((0, 1.598, -0.19), (0.5, 0.006, 0.12), G_BLUE)                                # light line on top
    # under the shelf: card reader with its light, boarding-pass printer slot, bag tag slot, speaker
    m.box((0.15, 0.86, 0.135), (0.1, 0.07, 0.03), CHARCOAL, r=0.006)
    m.box((0.15, 0.885, 0.151), (0.05, 0.006, 0.004), G_GREEN)
    m.box((-0.07, 0.86, 0.124), (0.2, 0.04, 0.01), STEEL, r=0.003)
    m.box((-0.07, 0.86, 0.13), (0.17, 0.008, 0.004), BLACK)
    m.box((0.0, 0.62, 0.124), (0.24, 0.035, 0.01), STEEL, r=0.003)
    m.box((0.0, 0.62, 0.13), (0.2, 0.007, 0.004), BLACK)
    for k in range(4):
        m.box((-0.17, 0.74 - k * 0.018, 0.123), (0.07, 0.006, 0.004), GREY)
    # passport reader in the shelf, scanner window
    m.box((-0.15, 1.021, 0.14), (0.2, 0.004, 0.15), SCREEN)
    m.box((-0.15, 1.024, 0.14), (0.16, 0.002, 0.11), S('#1b3f6e', 'blue'))
    m.box((0.15, 1.021, 0.16), (0.12, 0.004, 0.08), BLACK)
    # side accent and a navy band
    for sx in (-1, 1):
        m.box((sx * 0.261, 0.5, -0.08), (0.004, 0.62, 0.3), NAVY)
    m.box((0, 0.075, 0.123), (0.46, 0.03, 0.006), ALU)
    return m, dict(service_m=[0.0, 0.6], queue_dir=[0.0, 1.0], staff_m=None)


def id_check():
    """ID check: an officer's podium (oak front, quartz ledge with the passport scanner and a face camera, a monitor
    turned to the officer), the officer's stool behind, and a two-post e-gate with glass flaps beside it."""
    m = Mesh()
    cx, w = -0.425, 0.75
    m.box((cx, 0.05, 0.405), (w, 0.1, 0.09), ALU_DARK, r=0.006)                     # kick plate
    m.box((cx, 0.59, 0.405), (w, 0.98, 0.09), OAK, r=0.012)                         # passenger-side panel
    for k in range(6):
        m.box((cx - w / 2 + 0.08 + k * 0.118, 0.59, 0.4505), (0.006, 0.9, 0.002), WALNUT, skip=('back',))
    m.box((cx, 1.095, 0.37), (w, 0.03, 0.16), QUARTZ, r=0.008)                       # passenger ledge
    for sx in (-1, 1):
        m.box((cx + sx * (w / 2 - 0.015), 0.39, 0.13), (0.03, 0.78, 0.46), WHITE, r=0.008)
    m.box((cx, 0.78, 0.13), (w, 0.03, 0.46), QUARTZ, r=0.008)                        # officer's desk
    m.box((cx, 0.35, -0.04), (w - 0.06, 0.4, 0.02), LIGHT, r=0.004)                  # modesty panel
    monitor(m, (cx + 0.08, 0.795, 0.1), 0.40, 0.25, G_BLUE, yaw=180.0, stand=0.04)
    m.box((cx - 0.06, 0.8, 0.0), (0.32, 0.012, 0.11), CHARCOAL, r=0.003)             # keyboard
    # passport scanner on the ledge, glowing window; face camera on a short post
    m.box((cx + 0.17, 1.13, 0.37), (0.18, 0.04, 0.13), CHARCOAL, r=0.008)
    m.box((cx + 0.17, 1.151, 0.37), (0.14, 0.003, 0.09), S('#2a6fd6', 'blue'))
    m.lathe([(0.012, 1.11), (0.012, 1.12)], CHROME, 8, (cx - 0.28, 0, 0.36))
    m.box((cx - 0.28, 1.135, 0.36), (0.07, 0.03, 0.05), BLACK, r=0.008)
    m.box((cx - 0.28, 1.135, 0.386), (0.02, 0.02, 0.003), SCREEN)
    stool(m, cx, -0.27, seat=0.66, radius=0.16, base=0.175)
    # e-gate: two posts, lane between, glass flaps closed with a hand's gap
    for x0, x1 in ((-0.01, 0.15), (0.64, 0.80)):
        xc = (x0 + x1) / 2
        m.rbox((xc, 0.48, 0.0), (x1 - x0, 0.96, 0.84), STEEL, 0.03)
        m.box((xc, 0.965, 0.0), (x1 - x0 - 0.02, 0.012, 0.8), SCREEN, r=0.004)
        m.box((xc, 0.973, 0.33), (x1 - x0 - 0.05, 0.004, 0.08), S('#2a6fd6', 'blue'))
        m.box((xc, 0.03, 0.0), (x1 - x0 + 0.01, 0.06, 0.85), CHARCOAL, r=0.006)
        m.box((xc, 0.85, 0.421), (0.05, 0.05, 0.003), G_GREEN)                     # entry arrow light
        inner = x1 if x0 < 0.3 else x0
        m.box((inner, 0.94, 0.0), (0.006, 0.02, 0.78), G_GREEN.shade(0.8))            # lane light strip
    for xa, xb in ((0.15, 0.385), (0.405, 0.64)):
        m.box(((xa + xb) / 2, 0.66, 0.0), (xb - xa, 0.5, 0.012), GLASS)
        edge = xb if xa < 0.3 else xa
        m.box((edge, 0.66, 0.0), (0.016, 0.5, 0.016), FROST)
    return m, dict(service_m=[cx, 0.75], queue_dir=[0.0, 1.0], staff_m=[cx, -0.27], lane_m=[0.395, 0.6])


def security_lane():
    """A screening lane, +Z the entry end: roller table with trays, the x-ray (tunnel with lead curtains, belt, an
    operator screen on its outer side), the exit roller table; beside it the walk-through arch with zone lights."""
    m = Mesh()
    xl0, xl1 = -0.71, -0.09                     # x-ray line
    xc = (xl0 + xl1) / 2
    tray = S('#6d747b', 'matte')
    # roller tables
    for z0, z1 in ((0.95, 2.1), (-2.1, -0.65)):
        for x in (xl0 + 0.015, xl1 - 0.015):
            m.box((x, 0.7, (z0 + z1) / 2), (0.03, 0.09, z1 - z0), STEEL, r=0.006)
        for x in (xl0 + 0.03, xl1 - 0.03):
            for z in (z0 + 0.05, z1 - 0.05):
                m.box((x, 0.33, z), (0.04, 0.66, 0.04), STEEL, r=0.006)
                m.box((x, 0.01, z), (0.06, 0.02, 0.06), RUBBER)
        m.box((xc, 0.18, (z0 + z1) / 2), (xl1 - xl0 - 0.06, 0.02, z1 - z0 - 0.1), GREY, r=0.004)   # lower shelf
        rollers(m, xl0 + 0.03, xl1 - 0.03, z0 + 0.02, z1 - 0.02, 0.735)
    m.box((xc, 0.77, -2.09), (xl1 - xl0, 0.06, 0.02), STEEL, r=0.005)                 # end stop
    # trays: a stack at the entry end, one with a bag on the rollers, one coming out
    for k in range(5):
        m.box((xc, 0.765 + k * 0.03, 1.85), (0.56, 0.028, 0.4), tray, r=0.008)
    m.box((xc, 0.87, 1.85), (0.52, 0.002, 0.36), tray.shade(0.7))
    m.box((xc, 0.765, 1.2), (0.56, 0.06, 0.4), tray, r=0.01)
    m.box((xc, 0.796, 1.2), (0.5, 0.002, 0.34), tray.shade(0.7))
    m.rbox((xc + 0.03, 0.85, 1.2), (0.38, 0.13, 0.25), S('#2c3442', 'fabric'), 0.03)
    m.box((xc, 0.765, -1.5), (0.56, 0.06, 0.4), tray, r=0.01)
    m.rbox((xc - 0.05, 0.81, -1.5), (0.22, 0.05, 0.15), S('#8a3b2e', 'fabric'), 0.02)
    # x-ray housing z -0.65 .. 0.95, tunnel 0.52 x 0.38 from y 0.72
    body = S('#d8d7d2')
    zc, zl = 0.15, 1.6
    m.box((xc, 0.35, zc), (xl1 - xl0, 0.7, zl), body, r=0.02)
    m.box((xc, 0.06, zc), (xl1 - xl0 - 0.04, 0.12, zl - 0.04), CHARCOAL, r=0.005)
    for x in (xl0 + 0.035, xl1 - 0.035):
        m.box((x, 0.91, zc), (0.07, 0.42, zl), body, r=0.015)
    m.rbox((xc, 1.2, zc), (xl1 - xl0, 0.2, zl), body, 0.05)
    m.box((xc, 1.105, zc), (xl1 - xl0 - 0.14, 0.01, zl - 0.02), CHARCOAL)            # tunnel roof
    m.box((xc, 0.715, zc), (xl1 - xl0 - 0.14, 0.012, zl + 0.3), RUBBER, r=0.004)      # belt
    for x in (xl0 - 0.001, xl1 + 0.001):
        m.box((x, 0.95, zc), (0.002, 0.07, zl - 0.2), S('#1d4e8f'))                   # blue band
    for z in (zc + zl / 2 + 0.002, zc - zl / 2 - 0.002):
        for k in range(6):
            x = xl0 + 0.08 + (k + 0.5) * (xl1 - xl0 - 0.16) / 6
            m.box((x, 0.915, z), (0.074, 0.37, 0.004), S('#454b52', 'rubber'))
        m.box((xc, 1.2, z), (0.3, 0.05, 0.004), S('#e9b93a', 'amber'))                 # warning label
    # operator screen and keyboard on the outer side (staff stand at -x)
    m.box((xl0 - 0.02, 1.0, -0.25), (0.04, 0.03, 0.4), CHARCOAL, r=0.005)
    with m.at((xl0 - 0.01, 1.3, -0.25), yaw=-90):
        m.box((0, 0, 0.01), (0.03, 0.12, 0.02), ALU_DARK)
        with m.at((0, 0.17, 0.02), pitch=-6):
            m.box((0, 0, 0), (0.44, 0.27, 0.022), BLACK, r=0.006)
            m.rect(-0.205, -0.12, 0.205, 0.12, 0.0115, SCREEN)
            m.rect(-0.19, -0.11, 0.19, 0.105, 0.0135, S('#1a3550', 'dim'))
            m.rect(-0.08, -0.06, 0.07, 0.06, 0.015, S('#e39a3a', 'amber'))
            m.rect(-0.04, -0.03, 0.03, 0.03, 0.017, S('#3aa0e3', 'blue'))
    # walk-through arch at the middle, passage x 0.04 .. 0.67
    panel = S('#dcdedf')
    for xa in (0.0, 0.71):
        m.box((xa, 1.0, 0.0), (0.08, 2.0, 0.5), panel, r=0.018)
        m.box((xa, 0.01, 0.0), (0.12, 0.02, 0.56), CHARCOAL, r=0.004)
        side = 1 if xa < 0.3 else -1
        m.box((xa + side * 0.0405, 1.0, 0.0), (0.002, 1.8, 0.38), LIGHT.shade(0.9))
        for k in range(6):
            m.box((xa, 0.35 + k * 0.28, 0.251), (0.03, 0.1, 0.003), G_GREEN if k < 5 else G_AMBER)
    m.box((0.355, 2.1, 0.0), (0.79, 0.2, 0.5), panel, r=0.018)
    with m.at((0.355, 2.1, 0.251)):
        m.rect(-0.16, -0.06, 0.16, 0.06, 0.0, SCREEN)
        for k, ch in enumerate('08'):
            digit(m, ch, -0.1 + k * 0.06, -0.035, 0.04, 0.07, 0.002, G_GREEN)
        m.rect(0.04, -0.03, 0.13, 0.03, 0.002, G_DIM)
    m.box((0.355, 0.004, 0.0), (0.63, 0.008, 0.6), S('#3b3e42', 'fabric'))            # floor mat in the arch
    return m, dict(service_m=[0.355, 0.5], queue_dir=[0.0, 1.0], staff_m=[-1.0, -0.25], pass_dir=[0.0, -1.0])


def cafe_counter():
    """A café counter: oak slatted front over a dark recess, quartz top, espresso machine and grinder, a lit pastry
    case, a till, and a lit menu board on two slim posts behind."""
    m = Mesh()
    m.box((0, 0.05, 0.09), (3.1, 0.1, 0.56), BLACK)                                   # toe kick
    m.box((0, 0.56, 0.1), (3.16, 0.92, 0.6), WALNUT.shade(0.55), r=0.01)              # body z -0.2 .. 0.4
    n = 44
    for k in range(n):
        x = -1.54 + (k + 0.5) * 3.08 / n
        m.box((x, 0.56, 0.412), (0.044, 0.9, 0.024), OAK, r=0.004, skip=('back', 'bottom'))
    m.box((0, 1.04, 0.125), (3.2, 0.04, 0.65), QUARTZ, r=0.008)                       # top z -0.2 .. 0.45
    # the staff side: steel under-counter fridge doors and an open shelf
    for k, x in enumerate((-1.1, -0.4, 0.3)):
        m.box((x, 0.5, -0.205), (0.66, 0.78, 0.012), STEEL, r=0.004)
        m.box((x, 0.82, -0.214), (0.4, 0.02, 0.012), CHROME, r=0.004)
    m.box((1.05, 0.55, -0.205), (0.9, 0.85, 0.012), BLACK)
    # espresso machine (its face to the barista, polished back to the customer)
    ex = 0.35
    m.rbox((ex, 1.27, 0.02), (0.74, 0.42, 0.42), STEEL, 0.03)
    m.box((ex, 1.49, 0.02), (0.7, 0.02, 0.38), CHROME, r=0.006)
    m.box((ex, 1.27, 0.232), (0.6, 0.08, 0.004), G_WARM)
    for gx in (-0.18, 0.18):
        m.lathe([(0.04, 1.18), (0.045, 1.2), (0.04, 1.22)], CHROME, 12, (ex + gx, 0, -0.21))
        m.box((ex + gx, 1.15, -0.25), (0.12, 0.02, 0.05), BLACK, r=0.004)
    m.box((ex, 1.07, -0.12), (0.62, 0.02, 0.14), CHROME, r=0.004)                     # drip tray
    for k in range(4):
        m.lathe([(0.035, 1.5), (0.04, 1.58), (0.035, 1.58)], WHITE, 8, (ex - 0.2 + k * 0.13, 0, 0.0))
    # grinder
    m.box((0.9, 1.25, -0.02), (0.18, 0.38, 0.22), BLACK, r=0.02)
    m.lathe([(0.03, 1.44), (0.09, 1.6), (0.09, 1.62), (0, 1.62)], S('#3a2a20', 'gloss'), 12, (0.9, 0, -0.02))
    # pastry case: steel base, glass box tipped front, lit, two shelves of pastries
    px, pw = -0.95, 1.0
    m.box((px, 1.1, 0.15), (pw, 0.08, 0.56), STEEL, r=0.01)
    m.box((px, 1.141, 0.15), (pw - 0.04, 0.003, 0.52), S('#f2e8d8', 'warm'))
    m.box((px, 1.44, -0.11), (pw, 0.6, 0.02), STEEL, r=0.006)                         # back frame
    for sx in (-1, 1):
        m.box((px + sx * (pw / 2 - 0.006), 1.36, 0.15), (0.012, 0.44, 0.52), GLASS)
    with m.at((px, 1.36, 0.38), pitch=-14):
        m.box((0, 0, 0), (pw - 0.02, 0.46, 0.01), GLASS)
    m.box((px, 1.6, 0.12), (pw, 0.012, 0.5), GLASS)
    m.box((px, 1.598, 0.0), (pw - 0.06, 0.006, 0.04), G_WARM)
    m.box((px, 1.32, 0.12), (pw - 0.04, 0.008, 0.38), GLASS_DARK)
    rng = np.random.default_rng(5)
    pastry = [S('#c98a43', 'matte'), S('#a8642f', 'matte'), S('#e2c48a', 'matte'), S('#b8414d', 'matte'), S('#f0e3cf', 'matte'), S('#5a3522', 'matte')]
    for y, z in ((1.145, 0.25), (1.145, 0.05), (1.325, 0.15)):
        for k in range(6):
            x = px - 0.38 + k * 0.152
            st = pastry[int(rng.integers(len(pastry)))]
            m.lathe([(0.044, 0), (0.044, 0.014), (0.03, 0.032), (0, 0.038)], st, 6, (x, y, z), phase=rng.uniform(0, 1))
    # till: customer display facing +Z, POS screen facing the staff
    tx = 1.3
    m.box((tx, 1.08, 0.0), (0.38, 0.04, 0.3), CHARCOAL, r=0.006)
    m.box((tx, 1.17, 0.0), (0.04, 0.14, 0.04), ALU_DARK, r=0.004)
    with m.at((tx, 1.29, -0.02), yaw=180, pitch=-20):
        m.box((0, 0, 0), (0.3, 0.2, 0.02), BLACK, r=0.006)
        m.rect(-0.135, -0.085, 0.135, 0.085, 0.011, S('#d8e4ee', 'glow'))
        for k in range(3):
            for j in range(4):
                m.rect(-0.12 + j * 0.06, -0.07 + k * 0.045, -0.072 + j * 0.06, -0.035 + k * 0.045, 0.013, S('#3a7fd0', 'blue'))
    with m.at((tx, 1.25, 0.03), pitch=-12):
        m.box((0, 0, 0), (0.16, 0.1, 0.015), BLACK, r=0.004)
        m.rect(-0.07, -0.04, 0.07, 0.04, 0.008, S('#f0e2c4', 'warm'))
    m.box((tx + 0.25, 1.1, 0.22), (0.08, 0.06, 0.14), BLACK, r=0.01)                 # card terminal
    m.lathe([(0.04, 1.06), (0.045, 1.2), (0.04, 1.2)], WHITE, 10, (-0.25, 0, 0.3))    # cup stack
    m.lathe([(0.03, 1.06), (0.03, 1.15)], S('#2d6a4f'), 8, (-0.38, 0, 0.32))          # straws, napkins
    # menu board on two slim posts
    for x in (-0.9, 0.9):
        m.box((x, 1.2, -0.43), (0.04, 2.4, 0.04), ALU_DARK, r=0.006)
        m.box((x, 0.005, -0.43), (0.12, 0.01, 0.12), ALU_DARK, r=0.003)
    m.box((0, 2.1, -0.43), (2.6, 0.6, 0.04), OAK, r=0.008)
    with m.at((0, 2.1, -0.409)):
        m.rect(-1.27, -0.27, 1.27, 0.27, 0.0, S('#1a1c1f', 'gloss'))
        for col in range(3):
            x0 = -1.2 + col * 0.82
            m.rect(x0, 0.16, x0 + 0.36, 0.22, 0.002, G_WARM)
            for k in range(5):
                m.rect(x0, 0.1 - k * 0.075, x0 + 0.28 + 0.1 * ((k * 7 + col) % 3) / 2, 0.13 - k * 0.075, 0.002, G_WHITE)
                m.rect(x0 + 0.56, 0.1 - k * 0.075, x0 + 0.66, 0.13 - k * 0.075, 0.002, G_AMBER)
        for k, colour in enumerate(('#7a4a2a', '#c49a62', '#e8dcc8')):
            m.rect(-1.24 + k * 0.82 + 0.42, 0.155, -1.24 + k * 0.82 + 0.58, 0.235, 0.003, S(colour, 'warm'))
    return m, dict(service_m=[1.3, 0.8], queue_dir=[0.0, 1.0], staff_m=[1.3, -0.5])


def chair(m):
    """A café chair facing +Z of the frame: black steel legs, oak seat and curved back."""
    legs = S('#24262a', 'steel')
    for sx in (-1, 1):
        for sz in (-1, 1):
            top = (sx * 0.17, 0.44, sz * 0.165)
            m.tube([(sx * 0.2, 0.0, sz * 0.195), top], 0.011, legs, 6)
    for sx in (-1, 1):
        m.tube([(sx * 0.17, 0.44, -0.165), (sx * 0.175, 0.80, -0.21)], 0.011, legs, 6)
        m.tube([(sx * 0.19, 0.18, -0.18), (sx * 0.19, 0.18, 0.18)], 0.007, legs, 5)
    m.box((0, 0.455, 0.0), (0.42, 0.03, 0.42), OAK_LIGHT, r=0.012)
    m.box((0, 0.44, 0.0), (0.38, 0.012, 0.36), legs)
    radius = 0.32                                   # the back is a bent band: four facets on an arc
    for k in range(4):
        a = (k - 1.5) * 17.0
        with m.at((0.0, 0.735, -0.2 + radius), yaw=a):
            m.box((0, 0, -radius), (2 * radius * math.tan(math.radians(8.5)) + 0.002, 0.12, 0.02), OAK_LIGHT)


def table_set():
    """A round café table (quartz top, steel column and foot) with three chairs turned to it."""
    m = Mesh()
    m.lathe([(0, 0), (0.22, 0), (0.22, 0.01), (0.2, 0.025), (0.05, 0.04), (0, 0.04)], S('#2a2c30', 'steel'), 24)
    m.lathe([(0.035, 0.04), (0.035, 0.7)], S('#2a2c30', 'steel'), 12)
    m.lathe([(0.0, 0.7), (0.12, 0.7), (0.12, 0.72), (0, 0.72)], S('#2a2c30', 'steel'), 16)
    m.lathe([(0, 0.72), (0.34, 0.72), (0.35, 0.73), (0.35, 0.742), (0.342, 0.75), (0, 0.75)], QUARTZ, 32)
    seats = []
    for phi in (0.0, 120.0, 240.0):
        a = math.radians(phi)
        p = (0.6 * math.sin(a), 0.6 * math.cos(a))
        heading = (phi + 180.0) % 360.0
        with m.at((p[0], 0, p[1]), yaw=heading):
            chair(m)
        seats.append([round(p[0], 3), round(p[1], 3), heading])
    m.lathe([(0.03, 0.75), (0.034, 0.80), (0.03, 0.80)], WHITE, 10, (0.1, 0, 0.05))   # a cup
    return m, dict(service_m=None, queue_dir=None, staff_m=None, seats_m=seats, seat_height_m=0.47)


def stock(m, length, depth, clearance, seed, palette):
    """A shelf run of packets along +x from 0 to length, fronts at z = 0 facing +Z, bottoms at y = 0."""
    rng = np.random.default_rng(seed)
    x = 0.004
    while x < length - 0.05:
        w = float(rng.choice([0.065, 0.08, 0.095, 0.11, 0.14]))
        h = clearance * float(rng.uniform(0.45, 0.88))
        st = palette[int(rng.integers(len(palette)))]
        facings = int(rng.integers(2, 5))
        for f in range(facings):
            if x + w > length:
                break
            m.rect(x, 0, x + w - 0.006, h, 0, st)
            m.poly([(x, h, 0), (x + w - 0.006, h, 0), (x + w - 0.006, h, -depth), (x, h, -depth)], st.shade(0.82), (0, 1, 0))
            ends = ([x] if f == 0 else []) + ([x + w - 0.006] if f == facings - 1 or x + 2 * w > length else [])
            for edge in ends:
                m.poly([(edge, 0, 0), (edge, h, 0), (edge, h, -depth), (edge, 0, -depth)], st.shade(0.6), (1 if edge > x else -1, 0, 0))
            x += w
        x += 0.01


PRODUCTS = [S(c, 'paint') for c in ('#c8352e', '#e8e4dc', '#2b5ca8', '#e9b632', '#3f8f4e', '#e2762d', '#26282c', '#d97aa0',
                                    '#3fa3a3', '#8a5c3c', '#f2f0ea', '#6b3f8f', '#9fb4c8')]


def shelving(m, length, height, shelves, depth, seed, double=False):
    """Shelving along +x from -length/2, back at z = -depth (or both sides if double), with stock on every shelf."""
    frame = S('#e6e7e8')
    sides = (1, -1) if double else (1,)
    m.box((0, height / 2, -depth if not double else 0), (length, height, 0.03), frame, cell=1.0)
    for x in np.linspace(-length / 2 + 0.015, length / 2 - 0.015, max(2, int(length / 0.9) + 1)):
        m.box((x, height / 2, 0 if double else -depth / 2), (0.03, height, 2 * depth if double else depth), ALU, cell=99)
    m.box((0, 0.05, 0 if double else -depth / 2), (length, 0.1, 2 * depth if double else depth), CHARCOAL, cell=99, skip=('bottom',))
    for side in sides:
        with m.at((0, 0, 0), yaw=0 if side > 0 else 180):
            zf = depth if double else 0.0
            for k, y in enumerate(shelves):
                m.box((0, y - 0.012, zf - depth / 2), (length, 0.024, depth), frame, cell=99, skip=('back',))
                m.box((0, y - 0.03, zf + 0.002), (length, 0.035, 0.006), S('#f4f1e6') if k % 2 else S('#f2d64b'))
                top = shelves[k + 1] - 0.03 if k + 1 < len(shelves) else height
                with m.at((-length / 2 + 0.02, y, zf - 0.02)):
                    stock(m, length - 0.04, depth - 0.06, min(0.34, top - y - 0.04), seed + k * 17 + (0 if side > 0 else 7), PRODUCTS)


def shop():
    """A small convenience / duty-free unit, open to the front: oak-look floor, white walls with grey outside, a lit
    header band, back-wall shelving, two double-sided gondolas, and a counter with a till near the front."""
    m = Mesh()
    m.box((0, 0.006, 0), (3.8, 0.012, 2.9), S('#cdb592', 'wood'), skip=('bottom',), cell=0.8)
    m.box((0, 1.3, -1.45), (4.0, 2.6, 0.1), WHITE, skip=('bottom',), cell=0.8)
    for sx in (-1, 1):
        m.box((sx * 1.95, 1.3, 0), (0.1, 2.6, 3.0), WHITE, skip=('bottom',), cell=0.8)
        m.box((sx * 2.0, 1.3, 0.05), (0.004, 2.5, 2.8), LIGHT.shade(0.9))
        m.box((sx * 2.0, 2.0, 0.05), (0.006, 0.08, 2.8), NAVY)
    m.box((0, 2.43, 1.44), (4.0, 0.34, 0.12), NAVY, r=0.012)
    with m.at((0, 2.43, 1.501)):
        m.rect(-0.75, -0.11, -0.53, 0.11, 0.0, G_AMBER)
        m.rect(-0.71, -0.07, -0.57, 0.07, 0.002, NAVY)
        hangul(m, -0.44, 0.03, 4, 0.11, 0.0, G_WHITE)
        latin(m, -0.44, -0.09, 1.3, 0.055, 0.0, G_DIM, 31)
    m.box((0, 2.25, 1.4), (3.8, 0.04, 0.2), ALU, r=0.006)
    # back wall shelving
    with m.at((0, 0, -1.4)):
        with m.at((0, 0, 0.35)):
            shelving(m, 3.7, 2.0, (0.14, 0.52, 0.9, 1.28, 1.66), 0.35, 100)
    # gondolas along z
    for gx, seed in ((-1.0, 200), (0.1, 300)):
        with m.at((gx, 0, -0.05), yaw=90):
            shelving(m, 1.4, 1.42, (0.14, 0.56, 0.98), 0.24, seed, double=True)
        m.box((gx, 0.75, 0.665), (0.5, 1.5, 0.02), WHITE, r=0.006)
        with m.at((gx, 1.15, 0.676)):
            m.rect(-0.2, -0.25, 0.2, 0.25, 0.0, S('#d9534f', 'red'))
            m.rect(-0.16, 0.08, 0.16, 0.2, 0.002, G_WHITE)
    # counter with till (customer on its -x side, staff on its +x side)
    m.box((1.275, 0.05, 0.6), (0.4, 0.1, 1.2), ALU_DARK, r=0.004)
    m.box((1.275, 0.52, 0.6), (0.45, 0.86, 1.25), WHITE, r=0.012)
    m.box((1.275, 0.97, 0.6), (0.5, 0.04, 1.3), OAK, r=0.008)
    with m.at((1.3, 0.99, 0.55), yaw=90):
        monitor(m, (0, 0, 0), 0.3, 0.2, G_BLUE, stand=0.08)
    with m.at((1.15, 1.05, 0.55), yaw=-90, pitch=-15):
        m.box((0, 0, 0), (0.18, 0.11, 0.015), BLACK, r=0.004)
        m.rect(-0.08, -0.045, 0.08, 0.045, 0.008, S('#e2eaf2', 'glow'))
    m.box((1.25, 1.03, 0.95), (0.08, 0.05, 0.14), BLACK, r=0.01)
    with m.at((1.05 - 0.002, 0.5, 0.6), yaw=-90):                                    # impulse rack on the front
        m.box((0, 0, 0.01), (0.9, 0.5, 0.02), S('#e6e7e8'))
        with m.at((-0.43, -0.2, 0.02)):
            stock(m, 0.86, 0.08, 0.14, 401, PRODUCTS)
        with m.at((-0.43, 0.02, 0.02)):
            stock(m, 0.86, 0.08, 0.14, 402, PRODUCTS)
    # lit picture on the left wall, inside
    with m.at((-1.899, 1.55, -0.2), yaw=90):
        m.rect(-0.7, -0.45, 0.7, 0.45, 0.0, S('#f3efe6', 'warm'))
        m.rect(-0.6, -0.35, 0.1, 0.35, 0.002, S('#b06a4a', 'warm'))
        m.rect(0.2, 0.05, 0.6, 0.15, 0.002, S('#3a3a3a'))
        m.rect(0.2, -0.1, 0.5, -0.04, 0.002, S('#7a7a7a'))
    return m, dict(service_m=[0.75, 0.6], queue_dir=[0.0, -1.0], staff_m=[1.72, 0.6])


def tiles(m, x0, x1, y0, y1, z, style, seed, size=(0.6, 0.6), joint=0.005):
    """Porcelain tiles over the rectangle (facing +Z), each a shade apart, the wall's grout showing between."""
    rng = np.random.default_rng(seed)
    xs = list(np.arange(x0, x1 - 1e-6, size[0])) + [x1]
    ys = list(np.arange(y0, y1 - 1e-6, size[1])) + [y1]
    for a, b in zip(ys, ys[1:]):
        for c, d in zip(xs, xs[1:]):
            m.rect(c + joint / 2, a + joint / 2, d - joint / 2, b - joint / 2, z, style.shade(float(rng.uniform(0.95, 1.04))))


def restroom():
    """A restroom block: a tiled box under a flat lid, two doorways on the +Z face (men's left, women's right) with
    privacy walls behind, lit pictogram signs above each door, a pictogram strip and a drinking fountain between."""
    m = Mesh()
    W, D, H, t = 5.0, 3.8, 2.8, 0.15             # the fountain stands 0.2 proud of the front
    grout = S('#a9a7a2')
    tile = S('#dcdad5', 'stone')
    wood = OAK
    dx, dw, dh = 1.3, 1.0, 2.2
    zf = D / 2 - t / 2
    # front wall in pieces round the two doorways
    # (the walls are not split: the tiles over them carry the shade)
    m.box((-(W / 2 + dx + dw / 2) / 2, H / 2, zf), (W / 2 - dx - dw / 2, H, t), grout, cell=99, skip=('top', 'bottom'))
    m.box(((W / 2 + dx + dw / 2) / 2, H / 2, zf), (W / 2 - dx - dw / 2, H, t), grout, cell=99, skip=('top', 'bottom'))
    m.box((0, H / 2, zf), (2 * (dx - dw / 2), H, t), grout, cell=99, skip=('top', 'bottom'))
    for sx in (-1, 1):
        m.box((sx * dx, (dh + H) / 2, zf), (dw, H - dh, t), grout, cell=99, skip=('top',))
    m.box((0, H / 2, -zf), (W, H, t), grout, cell=99, skip=('top', 'bottom'))
    for sx in (-1, 1):
        m.box((sx * (W / 2 - t / 2), H / 2, 0), (t, H, D - 2 * t), grout, cell=99, skip=('top', 'bottom'))
    m.box((0, H - 0.06, 0), (W, 0.12, D), LIGHT, r=0.01)                                # the lid
    m.box((0, 0.006, 0), (W - 2 * t, 0.012, D - 2 * t), S('#6f726f', 'stone'))          # floor inside
    zface = D / 2 + 0.003
    # tiles: front around the doors, sides, back
    edges = [-W / 2, -dx - dw / 2, -dx + dw / 2, dx - dw / 2, dx + dw / 2, W / 2]
    for k, (a, b) in enumerate(zip(edges, edges[1:])):
        if k in (1, 3):
            tiles(m, a, b, dh, H - 0.12, zface, tile, 10 + k)
        elif k == 2:
            continue
        else:
            tiles(m, a, b, 0.1, H - 0.12, zface, tile, 10 + k)
    with m.at((0, 0, 0), yaw=180):
        tiles(m, -W / 2, W / 2, 0.1, H - 0.12, zface, tile, 20)
    for sx, seed in ((1, 30), (-1, 40)):
        with m.at((0, 0, 0), yaw=90 * sx):
            tiles(m, -D / 2, D / 2, 0.1, H - 0.12, W / 2 + 0.003, tile, seed)
    for yaw, half in ((0, W), (180, W), (90, D), (-90, D)):
        with m.at((0, 0, 0), yaw=yaw):
            z = (D if yaw in (0, 180) else W) / 2
            m.box((0, 0.05, z + 0.003), (half - 0.002, 0.1, 0.008), CHARCOAL)                 # skirting
    # the middle pier: oak, pictogram strip, fountain
    m.box((0, 1.1, D / 2 + 0.006), (2 * (dx - dw / 2) - 0.1, 2.2, 0.012), wood)
    with m.at((0, 0, D / 2 + 0.013)):
        m.rect(-0.62, 1.55, 0.62, 1.95, 0.0, CHARCOAL)
        pictogram(m, -0.38, 1.75, 0.3, 0.002, G_BLUE, 'male')
        pictogram(m, 0.0, 1.75, 0.3, 0.002, G_RED, 'female')
        m.disc(0.38, 1.81, 0.03, 0.002, G_WHITE, 10)
        m.ring(0.37, 1.67, 0.06, 0.085, 0.002, G_WHITE, 12)
        m.rect(0.36, 1.7, 0.39, 1.79, 0.002, G_WHITE)
    m.box((0, 0.85, D / 2 + 0.11), (0.42, 0.06, 0.2), STEEL, r=0.012)
    m.box((0, 0.6, D / 2 + 0.05), (0.32, 0.5, 0.08), STEEL, r=0.012)
    m.lathe([(0.012, 0.88), (0.012, 0.92)], CHROME, 8, (0.08, 0, D / 2 + 0.12))
    # door reveals, privacy walls, signs over the doors
    for sx, kind, colour in ((-1, 'male', G_BLUE), (1, 'female', G_RED)):
        x = sx * dx
        m.box((x, dh + 0.01, D / 2 - t / 2), (dw, 0.02, t + 0.01), ALU)
        for ex in (-1, 1):
            m.box((x + ex * (dw / 2 - 0.01), dh / 2, D / 2 - t / 2), (0.02, dh, t + 0.01), ALU)
        m.box((x, 1.2, D / 2 - t - 0.9), (dw + 0.9, 2.4, 0.1), S('#9a9d9b'))
        with m.at((x, 2.48, D / 2 + 0.003)):
            m.box((0, 0, 0.02), (0.9, 0.32, 0.04), CHARCOAL, r=0.008)
            pictogram(m, -0.28, 0.0, 0.24, 0.041, colour, kind)
            hangul(m, -0.1, 0.045, 2 if kind == 'male' else 2, 0.085, 0.041, G_WHITE)
            latin(m, -0.1, -0.06, 0.45, 0.05, 0.041, G_DIM, 50 + sx)
    return m, dict(service_m=[0.0, D / 2 + 0.5], queue_dir=[0.0, 1.0], staff_m=None, doors_m=[[-dx, D / 2 + 0.4], [dx, D / 2 + 0.4]])


def lounge_seats():
    """Beam seating, five places: a polished beam on two T-legs, aluminium shells with dark leather pads, armrests."""
    m = Mesh()
    pitch = 0.62
    leather = S('#2f3339', 'paint')
    m.box((0, 0.3, -0.05), (2.9, 0.07, 0.12), ALU, r=0.01)
    for x in (-1.1, 1.1):
        m.box((x, 0.17, -0.05), (0.07, 0.26, 0.08), ALU, r=0.008)
        m.rbox((x, 0.025, -0.03), (0.075, 0.05, 0.66), ALU, 0.02)
        for z in (-0.33, 0.27):
            m.box((x, 0.004, z), (0.06, 0.008, 0.05), RUBBER)
    seats = []
    for k in range(5):
        x = (k - 2) * pitch
        m.box((x, 0.355, 0.0), (0.06, 0.06, 0.25), ALU_DARK, r=0.006)
        with m.at((x, 0.44, 0.06), pitch=-4):
            m.box((0, -0.03, 0), (0.56, 0.02, 0.47), ALU, r=0.008)
            m.rbox((0, 0.01, 0.005), (0.53, 0.06, 0.45), leather, 0.025)
        with m.at((x, 0.62, -0.235), pitch=-12):
            m.box((0, 0, -0.04), (0.56, 0.44, 0.02), ALU, r=0.008)
            m.rbox((0, 0.005, -0.005), (0.53, 0.41, 0.06), leather, 0.025)
        m.box((x, 0.47, -0.2), (0.12, 0.16, 0.04), ALU_DARK, r=0.006)
        seats.append([x, 0.06, 0.0])
    for k in range(6):
        x = (k - 2.5) * pitch
        m.box((x, 0.46, -0.0), (0.04, 0.32, 0.05), ALU, r=0.008)
        m.box((x, 0.635, 0.03), (0.055, 0.035, 0.44), RUBBER, r=0.012)
    return m, dict(service_m=None, queue_dir=None, staff_m=None, seats_m=seats, seat_height_m=0.46)


def sofa():
    """A three-seat lounge sofa: warm grey upholstery over a firm base, rounded arms and cushions, walnut legs."""
    m = Mesh()
    fabric = S('#8b857c', 'fabric')
    base = S('#726c64', 'fabric')
    for sx in (-1, 1):
        for sz in (-1, 1):
            m.lathe([(0.02, 0), (0.028, 0.1), (0, 0.1)], WALNUT, 8, (sx * 1.0, 0, sz * 0.36))
    m.rbox((0, 0.21, 0), (2.2, 0.22, 0.86), base, 0.035)
    for sx in (-1, 1):
        m.rbox((sx * 1.0, 0.36, 0.0), (0.2, 0.52, 0.86), fabric, 0.07)
    m.rbox((0, 0.56, -0.34), (1.8, 0.48, 0.18), fabric, 0.06)
    seats = []
    for k in range(3):
        x = (k - 1) * 0.6
        m.rbox((x, 0.39, 0.12), (0.594, 0.16, 0.62), fabric.shade(1.04), 0.06)
        with m.at((x, 0.6, -0.18), pitch=-10):
            m.rbox((0, 0, 0), (0.59, 0.4, 0.16), fabric.shade(1.08), 0.07)
        seats.append([x, 0.1, 0.0])
    with m.at((-0.66, 0.62, -0.05), pitch=-14, roll=8):
        m.rbox((0, 0, 0), (0.38, 0.34, 0.12), S('#b98d3a', 'fabric'), 0.05)
    return m, dict(service_m=None, queue_dir=None, staff_m=None, seats_m=seats, seat_height_m=0.47)


def gate():
    """A boarding gate on the back plane: a white wall with a lit gate number, the glass portal of the lift to the
    deck (closed glass doors, the car lit behind), a departures screen over it, a scanner pedestal and a podium."""
    m = Mesh()
    xp, ow, oh = 0.55, 1.2, 2.25
    wall = WHITE
    zw = -0.525
    m.box(((-1.5 + xp - ow / 2 - 0.1) / 2, 1.4, zw), (xp - ow / 2 - 0.1 + 1.5, 2.8, 0.15), wall, r=0.01)
    m.box(((1.5 + xp + ow / 2 + 0.1) / 2, 1.4, zw), (1.5 - xp - ow / 2 - 0.1, 2.8, 0.15), wall, r=0.01)
    m.box((xp, (oh + 0.1 + 2.8) / 2, zw), (ow + 0.2, 2.8 - oh - 0.1, 0.15), wall, r=0.01)
    # the portal frame stands proud of the wall; the lift car behind the glass
    for sx in (-1, 1):
        m.box((xp + sx * (ow / 2 + 0.05), (oh + 0.1) / 2, -0.45), (0.1, oh + 0.1, 0.3), ALU, r=0.014)
    m.box((xp, oh + 0.05, -0.45), (ow + 0.2, 0.1, 0.3), ALU, r=0.014)
    m.box((xp, 1.12, -0.595), (ow, 2.24, 0.01), S('#6a625b'))
    m.box((xp, 0.95, -0.575), (ow - 0.2, 0.025, 0.03), CHROME, r=0.008)
    m.box((xp, 2.2, -0.52), (ow - 0.1, 0.02, 0.12), G_WARM)
    m.box((xp, 0.005, -0.47), (ow, 0.01, 0.26), CHARCOAL)
    for sx in (-1, 1):
        a, b = xp, xp + sx * ow / 2
        glazed_leaf(m, min(a, b), max(a, b), 0.01, oh, -0.33, frame=ALU, stile=0.035, depth=0.03)
    m.box((xp, 0.005, -0.31), (ow, 0.01, 0.04), ALU_DARK)
    # departures screen over the portal
    with m.at((xp, 2.6, -0.45 + 0.025)):
        m.box((0, 0, 0), (1.36, 0.34, 0.05), BLACK, r=0.008)
        m.rect(-0.66, -0.15, 0.66, 0.15, 0.026, S('#0d1b33', 'gloss'))
        m.rect(-0.66, 0.06, 0.66, 0.15, 0.028, S('#153e7a', 'blue').shade(0.6))
        plane_icon(m, -0.6, 0.105, 0.07, 0.03, G_WHITE)
        latin(m, -0.54, 0.105, 0.5, 0.045, 0.03, G_WHITE, 61)
        digit(m, '1', 0.38, 0.075, 0.035, 0.06, 0.03, G_WHITE)
        digit(m, '4', 0.43, 0.075, 0.035, 0.06, 0.03, G_WHITE)
        digit(m, '2', 0.5, 0.075, 0.035, 0.06, 0.03, G_WHITE)
        digit(m, '0', 0.55, 0.075, 0.035, 0.06, 0.03, G_WHITE)
        flight_row(m, -0.62, 0.62, -0.02, 0.07, 0.03, 62, 'board')
        flight_row(m, -0.62, 0.62, -0.1, 0.07, 0.03, 63, 'ok')
    # the gate number, lit, on the wall to the left
    with m.at((-0.95, 2.2, -0.449)):
        m.box((0, 0, 0.02), (0.9, 0.62, 0.04), S('#16181b'), r=0.01)
        m.rect(-0.42, -0.28, -0.02, 0.28, 0.041, G_AMBER)
        digit(m, '1', -0.35, -0.2, 0.1, 0.4, 0.043, S('#16181b'))
        digit(m, '2', -0.19, -0.2, 0.12, 0.4, 0.043, S('#16181b'))
        arrow(m, 0.22, 0.12, 0.22, 0.041, G_WHITE, 0)
        hangul(m, 0.04, -0.08, 3, 0.09, 0.041, G_WHITE)
        latin(m, 0.04, -0.2, 0.34, 0.05, 0.041, G_DIM, 64)
    # boarding pass scanner pedestal in front of the portal's left jamb
    sx_, sz_ = -0.3, 0.2
    m.box((sx_, 0.01, sz_), (0.3, 0.02, 0.3), CHARCOAL, r=0.004)
    m.rbox((sx_, 0.52, sz_), (0.2, 1.0, 0.2), STEEL, 0.03)
    with m.at((sx_, 1.06, sz_ + 0.02), pitch=-30):
        m.box((0, 0, 0), (0.26, 0.06, 0.24), WHITE, r=0.015)
        m.box((0, 0.031, 0.04), (0.17, 0.003, 0.12), S('#1f8f5a', 'green'))
        m.box((0, 0.031, -0.075), (0.17, 0.003, 0.05), S('#e2eaf2', 'glow'))
    # podium for the agent (agent behind it, at -z)
    px = -1.1
    m.box((px, 0.05, 0.2), (0.66, 0.1, 0.5), ALU_DARK, r=0.004)
    m.box((px, 0.55, 0.2), (0.7, 0.9, 0.54), WHITE, r=0.016)
    m.box((px, 0.55, 0.471), (0.6, 0.7, 0.004), OAK)
    m.box((px, 1.02, 0.2), (0.74, 0.04, 0.58), QUARTZ, r=0.008)
    monitor(m, (px, 1.04, 0.25), 0.36, 0.22, G_BLUE, yaw=180.0, stand=0.06)
    m.box((px + 0.22, 1.08, 0.36), (0.14, 0.08, 0.18), CHARCOAL, r=0.01)                 # pass printer
    return m, dict(service_m=[-0.3, 0.55], queue_dir=[0.0, 1.0], staff_m=[px, -0.27], portal_m=[xp, -0.25])


def info_board():
    """A freestanding departures board: a 2.4 m screen in a slim black housing on two columns and feet."""
    m = Mesh()
    for x in (-0.75, 0.75):
        m.rbox((x, 0.03, 0.0), (0.12, 0.06, 0.4), ALU_DARK, 0.02)
        m.box((x, 0.52, -0.05), (0.09, 1.0, 0.06), ALU, r=0.01)
    m.box((0, 1.575, -0.055), (2.4, 1.25, 0.09), BLACK, r=0.014)
    with m.at((0, 1.575, -0.098)):
        m.box((0, 0, 0), (2.2, 1.1, 0.006), S('#4a4e54'))
        for k in range(10):
            m.box((0, -0.45 + k * 0.1, -0.004), (2.0, 0.02, 0.003), CHARCOAL)
    W2, H2 = 2.3, 1.15
    with m.at((0, 1.575, -0.0095)):
        m.rect(-W2 / 2, -H2 / 2, W2 / 2, H2 / 2, 0.0, S('#0c1930', 'gloss'))
        m.rect(-W2 / 2, H2 / 2 - 0.15, W2 / 2, H2 / 2, 0.003, S('#173f7d', 'blue').shade(0.55))
        plane_icon(m, -1.05, H2 / 2 - 0.075, 0.11, 0.006, G_AMBER)
        hangul(m, -0.94, H2 / 2 - 0.075, 2, 0.08, 0.006, G_WHITE)
        latin(m, -0.7, H2 / 2 - 0.075, 0.5, 0.07, 0.006, G_WHITE, 71)
        for k, ch in enumerate('1442'):
            digit(m, ch, 0.82 + k * 0.07 + (0.02 if k > 1 else 0), H2 / 2 - 0.11, 0.045, 0.075, 0.006, G_WHITE)
        y0 = H2 / 2 - 0.2
        m.rect(-W2 / 2 + 0.05, y0 - 0.02, W2 / 2 - 0.05, y0 + 0.02, 0.003, G_DIM.shade(0.4))
        statuses = ['board', 'board', 'ok', 'ok', 'gate', 'ok', 'late', 'ok', 'ok']
        for k, status in enumerate(statuses):
            y = y0 - 0.085 - k * 0.093
            if k % 2 == 0:
                m.rect(-W2 / 2 + 0.03, y - 0.045, W2 / 2 - 0.03, y + 0.045, 0.003, S('#13264a', 'gloss'))
            flight_row(m, -W2 / 2 + 0.07, W2 / 2 - 0.07, y, 0.09, 0.006, 80 + k, status)
    return m, dict(service_m=[0.0, 1.2], queue_dir=[0.0, 1.0], staff_m=None)


def queue_post():
    """A queue stanchion: heavy domed base on a rubber ring, polished post, belt head with a belt stub to +X."""
    m = Mesh()
    m.lathe([(0, 0), (0.175, 0), (0.175, 0.012)], RUBBER, 28)
    m.lathe([(0.172, 0.012), (0.17, 0.028), (0.13, 0.05), (0.06, 0.066), (0.03, 0.072), (0, 0.072)], CHROME, 28)
    m.lathe([(0.032, 0.07), (0.032, 0.93)], CHROME, 14)
    m.lathe([(0.04, 0.925), (0.042, 0.93), (0.042, 0.985), (0.03, 0.995), (0, 1.0)], S('#2a2c30', 'steel'), 16)
    m.box((0.1, 0.958, 0.0), (0.12, 0.05, 0.004), S('#1f3b6e', 'fabric'))
    m.box((0.163, 0.958, 0.0), (0.024, 0.062, 0.014), CHROME, r=0.004)
    return m, dict(service_m=None, queue_dir=None, staff_m=None, belt_end_m=[0.175, 0.0], belt_height_m=0.958)


def plant():
    """A planter (white tapered pot, pebbles) with a leafy rubber-plant: curved stems, broad leaves in a spiral,
    each leaf folded along its midrib and drooping, darker inside the crown."""
    m = Mesh()
    pot = S('#e4e2dd', 'paint')
    m.lathe([(0, 0), (0.18, 0), (0.18, 0.015), (0.235, 0.5), (0.25, 0.505), (0.25, 0.53), (0.225, 0.53), (0.22, 0.48)], pot, 28)
    m.lathe([(0.22, 0.48), (0, 0.48)], S('#8e877b', 'matte'), 28)
    rng = np.random.default_rng(42)
    for k in range(14):
        a, r = rng.uniform(0, 2 * math.pi), rng.uniform(0.03, 0.19)
        m.lathe([(0, 0), (0.022, 0), (0.016, 0.014), (0, 0.018)], S('#b5aea2', 'matte').shade(rng.uniform(0.8, 1.15)), 6, (r * math.sin(a), 0.478, r * math.cos(a)))
    stem = S('#5d4a33', 'wood')
    greens = ['#2f5a2a', '#36652d', '#3f7132', '#2a4f27', '#4a7d36']
    up = np.array([0, 1.0, 0])
    for s in range(5):
        a0 = s * 2 * math.pi / 5 + rng.uniform(-0.3, 0.3)
        top = rng.uniform(1.0, 1.3)
        lean = rng.uniform(0.1, 0.2)
        path = [np.array([0.03 * math.sin(a0), 0.48, 0.03 * math.cos(a0)])]
        for t in (0.35, 0.7, 1.0):
            path.append(np.array([lean * t * math.sin(a0), 0.48 + (top - 0.48) * t, lean * t * math.cos(a0)]))
        m.tube(path, 0.011, stem, 5)
        leaves = 24
        for k in range(leaves):
            t = 0.25 + 0.75 * k / (leaves - 1)
            base = np.array([lean * t * math.sin(a0), 0.48 + (top - 0.48) * t, lean * t * math.cos(a0)])
            az = a0 + k * 2.39996 + rng.uniform(-0.2, 0.2)
            rise = rng.uniform(0.15, 0.7) * (1.2 - t)
            out = unit([math.sin(az), rise + 0.25 * t, math.cos(az)])
            length = rng.uniform(0.22, 0.32) * (1.1 - 0.35 * t)
            width = length * rng.uniform(0.42, 0.55)
            droop = rng.uniform(0.15, 0.45)
            colour = S(greens[int(rng.integers(len(greens)))], 'matte').shade(0.85 + 0.35 * t)
            side = unit(np.cross(up, out)) if abs(out[1]) < 0.99 else np.array([1.0, 0, 0])
            norm = np.cross(out, side)
            spine = [base + out * length * u + norm * (-droop * length * u * u) for u in (0.0, 0.12, 0.45, 0.78, 1.0)]
            half = [0, 0.3, 0.5, 0.34, 0]
            pts = [spine[0]]
            for i in (1, 2, 3):
                lift = norm * width * half[i] * 0.3
                pts += [spine[i] + side * width * half[i] + lift, spine[i], spine[i] - side * width * half[i] + lift]
            pts.append(spine[4])
            # indices: 0 base; 1,2,3 = L1 M1 R1; 4,5,6 = L2 M2 R2; 7,8,9 = L3 M3 R3; 10 tip
            top_tris = [(0, 2, 1), (0, 3, 2), (1, 2, 5), (1, 5, 4), (2, 3, 6), (2, 6, 5), (4, 5, 8), (4, 8, 7), (5, 6, 9), (5, 9, 8),
                        (7, 8, 10), (8, 9, 10)]
            # the upper face is the one facing +norm
            pts_a = np.array(pts)
            g = np.cross(pts_a[2] - pts_a[0], pts_a[1] - pts_a[0])
            if g @ norm < 0:
                top_tris = [(a, c, b) for a, b, c in top_tris]
            m.surface(pts_a, top_tris, colour)
            m.surface(pts_a, [(a, c, b) for a, b, c in top_tris], colour.shade(1.25))
    return m, dict(service_m=None, queue_dir=None, staff_m=None)


def bin_unit():
    """A stainless recycling bin with three colour-coded openings (general, paper, cans and bottles) and doors."""
    m = Mesh()
    m.box((0, 0.02, 0), (0.46, 0.04, 0.36), BLACK, r=0.006)
    m.rbox((0, 0.46, 0), (0.5, 0.84, 0.4), STEEL, 0.035)
    m.box((0, 0.885, 0), (0.48, 0.03, 0.38), S('#8c9196', 'steel'), r=0.01)
    colours = [S('#6b6f74'), S('#2f6fc0'), S('#e2a52a')]
    for k, colour in enumerate(colours):
        x = (k - 1) * 0.16
        with m.at((x, 0, 0.2005)):
            if k == 2:
                m.disc(0, 0.72, 0.05, 0.002, BLACK, 14)
                m.ring(0, 0.72, 0.05, 0.068, 0.002, colour, 14)
            elif k == 1:
                m.rect(-0.06, 0.7, 0.06, 0.73, 0.002, BLACK)
                m.rect(-0.07, 0.69, 0.07, 0.7, 0.002, colour)
                m.rect(-0.07, 0.73, 0.07, 0.74, 0.002, colour)
                m.rect(-0.07, 0.7, -0.06, 0.73, 0.002, colour)
                m.rect(0.06, 0.7, 0.07, 0.73, 0.002, colour)
            else:
                m.rect(-0.05, 0.68, 0.05, 0.76, 0.002, BLACK)
                m.rect(-0.062, 0.668, 0.062, 0.68, 0.002, colour)
                m.rect(-0.062, 0.76, 0.062, 0.772, 0.002, colour)
                m.rect(-0.062, 0.68, -0.05, 0.76, 0.002, colour)
                m.rect(0.05, 0.68, 0.062, 0.76, 0.002, colour)
            m.rect(-0.06, 0.5, 0.06, 0.6, 0.002, colour)
            m.disc(0, 0.55, 0.025, 0.004, S('#f4f4f2', 'matte'), 10)
            m.rect(-0.04, 0.47, 0.04, 0.485, 0.002, S('#2b2d30'))
    for x in (-0.08, 0.08):
        m.box((x, 0.42, 0.2), (0.004, 0.72, 0.004), S('#55595e', 'steel'))
    m.box((0, 0.1, 0.2), (0.44, 0.004, 0.004), S('#55595e', 'steel'))
    return m, dict(service_m=[0.0, 0.5], queue_dir=[0.0, 1.0], staff_m=None)


KINDS = {
    'entrance': entrance, 'exit': exit_door, 'kiosk': kiosk, 'id_check': id_check, 'security_lane': security_lane,
    'cafe_counter': cafe_counter, 'table_set': table_set, 'shop': shop, 'restroom': restroom, 'lounge_seats': lounge_seats,
    'sofa': sofa, 'gate': gate, 'info_board': info_board, 'queue_post': queue_post, 'plant': plant, 'bin': bin_unit,
}
# what each kind was asked to be (w x d x h, m): the build says so when a model strays far from it
NOMINAL = {
    'entrance': (4.0, 0.6, 3.0), 'exit': (3.0, 0.6, 3.0), 'kiosk': (0.6, 0.55, 1.6), 'id_check': (1.6, 0.9, 1.15),
    'security_lane': (1.5, 4.2, 2.2), 'cafe_counter': (3.2, 0.9, 2.4), 'table_set': (1.6, 1.6, 0.8), 'shop': (4.0, 3.0, 2.6),
    'restroom': (5.0, 4.0, 2.8), 'lounge_seats': (3.2, 0.8, 0.85), 'sofa': (2.2, 0.9, 0.8), 'gate': (3.0, 1.2, 2.8),
    'info_board': (2.4, 0.4, 2.2), 'queue_post': (0.35, 0.35, 1.0), 'plant': (0.8, 0.8, 1.4), 'bin': (0.5, 0.4, 0.9),
}


# ---- the shade of each object's own creases -------------------------------------------------------------------

def occlusion(positions, normals, faces, radius=0.32, count=64):
    """How open each vertex is to the sky around it, as a factor for its colour. The floor (y = 0) is part of the
    scene, so whatever stands on it is darker at its foot. A ray that leaves through the back of a face started
    inside another part (where two pieces meet): it counts for little, so a joint does not go black."""
    import open3d as o3d
    floor = np.array([[-60, 0, -60], [60, 0, -60], [60, 0, 60], [-60, 0, 60]], np.float32)
    tri = np.vstack([positions, floor]).astype(np.float32)
    n0 = len(positions)
    all_faces = np.vstack([faces, [[n0, n0 + 2, n0 + 1], [n0, n0 + 3, n0 + 2]]]).astype(np.uint32)
    scene = o3d.t.geometry.RaycastingScene()
    scene.add_triangles(o3d.core.Tensor(tri), o3d.core.Tensor(all_faces))
    i = np.arange(count) + 0.5
    r, phi = np.sqrt(i / count), i * math.pi * (3 - math.sqrt(5))
    samples = np.c_[r * np.cos(phi), r * np.sin(phi), np.sqrt(1 - i / count)]
    helper = np.where(np.abs(normals[:, 1:2]) < 0.9, [[0, 1.0, 0]], [[1.0, 0, 0]])
    tangent = np.cross(helper, normals); tangent /= np.linalg.norm(tangent, axis=1, keepdims=True)
    bitangent = np.cross(normals, tangent)
    direction = samples[None, :, 0:1] * tangent[:, None] + samples[None, :, 1:2] * bitangent[:, None] + samples[None, :, 2:3] * normals[:, None]
    origin = np.broadcast_to((positions + normals * 0.0025)[:, None], direction.shape)
    hit = scene.cast_rays(o3d.core.Tensor(np.concatenate([origin, direction], axis=2).astype(np.float32)))
    t = hit['t_hit'].numpy()
    back = (hit['primitive_normals'].numpy() * direction).sum(axis=2) > 0
    occluded = np.where(np.isfinite(t), np.clip(1 - t / radius, 0, 1), 0.0) ** 0.7
    occluded = np.where(back, occluded * 0.25, occluded)
    openness = 1 - occluded.mean(axis=1)
    return np.round(0.36 + 0.64 * openness, 4)


def bake(mesh):
    """Arrays for a model: positions, normals, colours with the shade baked in, finish cells, faces (both parts)."""
    out = {}
    for part, (pos, nrm, col, cell, idx) in mesh.parts.items():
        out[part] = dict(positions=np.array(pos, float).reshape(-1, 3), normals=np.array(nrm, float).reshape(-1, 3),
                         colours=np.array(col, float).reshape(-1, 3), cells=np.array(cell, int), faces=np.array(idx, int).reshape(-1, 3))
    solid = out['solid']
    solid['normals'] /= np.maximum(np.linalg.norm(solid['normals'], axis=1, keepdims=True), 1e-12)
    shade = occlusion(solid['positions'], solid['normals'], solid['faces'])
    lit = np.isin(solid['cells'], list(GLOWING))
    shade = np.where(lit, 1 - 0.35 * (1 - shade), shade)
    solid['colours'] = np.clip(solid['colours'] * shade[:, None], 0, 1)
    return out


# ---- the file ---------------------------------------------------------------------------------------------------

def png(rgb):
    """A deterministic PNG of an RGB uint8 image."""
    h, w, _ = rgb.shape
    raw = b''.join(b'\x00' + rgb[y].tobytes() for y in range(h))

    def chunk(kind, data):
        return struct.pack('>I', len(data)) + kind + data + struct.pack('>I', zlib.crc32(kind + data) & 0xffffffff)
    return b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', struct.pack('>IIBBBBB', w, h, 8, 2, 0, 0, 0)) + chunk(b'IDAT', zlib.compress(raw, 9)) + chunk(b'IEND', b'')


def finish_textures():
    """The 32x16 metallic-roughness (G roughness, B metalness) and emissive textures of the finish cells."""
    mr = np.zeros((16, 32, 3), np.uint8)
    em = np.zeros((16, 32, 3), np.uint8)
    for cell, rough, metal, emit in FINISHES.values():
        # each cell is 4 px wide and 8 px tall, so the two rows fill the texture and a cell's centre (cell_uv) falls
        # inside it: with 4 px rows the centre of the first row sat on the line to the second, and nearest filtering
        # flickered between two finishes pixel by pixel in the display
        x, y = (cell % 8) * 4, (cell // 8) * 8
        mr[y:y + 8, x:x + 4] = (0, round(rough * 255), round(metal * 255))
        if emit:
            em[y:y + 8, x:x + 4] = emit
    return png(mr), png(em)


def cell_uv(cells):
    return np.c_[((cells % 8) + 0.5) / 8, ((cells // 8) + 0.5) / 2].astype(np.float32)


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


def write_glb(kind, baked):
    buffer = Buffer()
    primitives = []
    for part in ('solid', 'glass'):
        p = baked[part]
        if not len(p['faces']):
            continue
        count = len(p['positions'])
        rgba = np.c_[p['colours'], np.ones(count)]
        attributes = {'POSITION': buffer.add(p['positions'].astype(np.float32), 'VEC3', 5126, 34962, bounds=True),
                      'NORMAL': buffer.add(p['normals'].astype(np.float32), 'VEC3', 5126, 34962),
                      'COLOR_0': buffer.add(np.uint16(np.rint(rgba * 65535)), 'VEC4', 5123, 34962, normalized=True)}
        if part == 'solid':
            attributes['TEXCOORD_0'] = buffer.add(cell_uv(p['cells']), 'VEC2', 5126, 34962)
        big = count >= 65536
        indices = buffer.add(p['faces'].astype(np.uint32 if big else np.uint16).reshape(-1, 1), 'SCALAR', 5125 if big else 5123, 34963)
        primitives.append({'attributes': attributes, 'indices': indices, 'material': 0 if part == 'solid' else 1, 'mode': 4})
    mr, em = finish_textures()
    images = [{'bufferView': buffer.image(mr), 'mimeType': 'image/png', 'name': 'finish_metal_rough'},
              {'bufferView': buffer.image(em), 'mimeType': 'image/png', 'name': 'finish_emissive'}]
    blob = bytes(buffer.blob) + b'\0' * (-len(buffer.blob) % 4)
    materials = [{'name': 'finish', 'pbrMetallicRoughness': {'baseColorFactor': [1.0, 1.0, 1.0, 1.0], 'metallicFactor': 0.6, 'roughnessFactor': 1.0,
                                                              'metallicRoughnessTexture': {'index': 0}},
                  'emissiveTexture': {'index': 1}, 'emissiveFactor': [EMISSIVE, EMISSIVE, EMISSIVE]},
                 {'name': 'glass', 'pbrMetallicRoughness': {'baseColorFactor': [1.0, 1.0, 1.0, GLASS_ALPHA], 'metallicFactor': 0.0, 'roughnessFactor': 0.08},
                  'alphaMode': 'BLEND', 'doubleSided': True}][:len(primitives)]
    doc = {
        'asset': {'version': '2.0', 'generator': f'AeroDT {Path(TOOL).name} {VERSION}'},
        'scene': 0, 'scenes': [{'nodes': [0]}], 'nodes': [{'name': kind, 'mesh': 0}],
        'meshes': [{'name': kind, 'primitives': primitives}],
        'materials': materials,
        'textures': [{'source': 0, 'sampler': 0}, {'source': 1, 'sampler': 0}], 'images': images,
        'samplers': [{'magFilter': 9728, 'minFilter': 9728, 'wrapS': 33071, 'wrapT': 33071}],
        'bufferViews': buffer.views, 'accessors': buffer.accessors, 'buffers': [{'byteLength': len(blob)}]}
    text = json.dumps(doc, separators=(',', ':')).encode()
    text += b' ' * (-len(text) % 4)
    return (struct.pack('<4sII', b'glTF', 2, 12 + 8 + len(text) + 8 + len(blob)) + struct.pack('<I4s', len(text), b'JSON') + text
            + struct.pack('<I4s', len(blob), b'BIN\x00') + blob)


def centred(mesh, anchors):
    """Move the model so the middle of its footprint is at the origin, and its anchors with it."""
    allpos = [np.array(p[0]).reshape(-1, 3) for p in mesh.parts.values() if p[0]]
    pos = np.vstack(allpos)
    lo, hi = pos.min(axis=0), pos.max(axis=0)
    shift = np.array([-(lo[0] + hi[0]) / 2, -lo[1], -(lo[2] + hi[2]) / 2])
    for part in mesh.parts.values():
        part[0][:] = [np.asarray(p) + shift for p in part[0]]
    moved = {}
    for key, value in anchors.items():
        if key in ('service_m', 'staff_m', 'portal_m', 'lane_m', 'belt_end_m') and value is not None:
            value = [round(value[0] + shift[0], 3) + 0.0, round(value[1] + shift[2], 3) + 0.0]
        elif key == 'seats_m':
            value = [[round(x + shift[0], 3) + 0.0, round(z + shift[2], 3) + 0.0, round(h, 1) + 0.0] for x, z, h in value]
        elif key == 'doors_m':
            value = [[round(x + shift[0], 3) + 0.0, round(z + shift[2], 3) + 0.0] for x, z in value]
        moved[key] = value
    return hi - lo, moved


def make(kind):
    mesh, anchors = KINDS[kind]()
    size, anchors = centred(mesh, anchors)
    return bake(mesh), size, anchors


def build(out=OUT, kinds=None):
    out = Path(out)
    out.mkdir(parents=True, exist_ok=True)
    entries = {}
    models = {}
    for kind in kinds or KINDS:
        baked, size, anchors = make(kind)
        raw = write_glb(kind, baked)
        triangles = sum(len(baked[p]['faces']) for p in baked)
        if triangles > TRIANGLE_BUDGET:
            raise SystemExit(f'{kind}: {triangles} triangles is over the budget of {TRIANGLE_BUDGET}')
        nominal = NOMINAL[kind]
        if max(abs(size[0] - nominal[0]), abs(size[2] - nominal[1]), abs(size[1] - nominal[2])) > 0.12:
            print(f'note: {kind} measures {size[0]:.2f} x {size[2]:.2f} x {size[1]:.2f} m against {nominal}')
        (out / f'{kind}.glb').write_bytes(raw)
        entry = {'file': f'{kind}.glb', 'sha256': hashlib.sha256(raw).hexdigest(), 'bytes': len(raw), 'triangles': int(triangles),
                 'footprint_m': [round(float(size[0]), 3), round(float(size[2]), 3)], 'height_m': round(float(size[1]), 3)}
        entry['service_m'] = anchors.pop('service_m')
        entry['queue_dir'] = anchors.pop('queue_dir')
        entry['seats_m'] = anchors.pop('seats_m', [])
        entry['staff_m'] = anchors.pop('staff_m')
        entry.update(anchors)
        entries[kind] = entry
        models[kind] = baked
    manifest = {
        'schema_version': 1,
        'generator': f'{TOOL} ({VERSION})',
        'purpose': 'visual_only',
        'conventions': {'units': 'metres', 'up': '+Y', 'front': '+Z (the customer side)',
                        'origin': 'middle of the footprint, on the floor (y = 0)',
                        'footprint_m': '[width along x, depth along z]',
                        'points': '[x, z] on the floor in the model\'s own metres',
                        'heading_deg': '0 faces +Z, 90 faces +X',
                        'queue_dir': 'unit [x, z] from the service point along which a queue forms',
                        'pass_dir': 'the way people walk through (doors, screening)'},
        'materials': {'finish': 'opaque PBR: vertex colour with baked occlusion; a 32x16 finish texture gives roughness/metalness and the emissive colour of lit signs and screens',
                      'glass': 'alphaMode BLEND, double sided'},
        'kinds': entries,
    }
    (out / 'manifest.json').write_bytes((json.dumps(manifest, ensure_ascii=False, indent=2) + '\n').encode('utf-8'))
    return manifest, models


# ---- pictures -----------------------------------------------------------------------------------------------------

EMIT = {v[0]: (srgb('#%02x%02x%02x' % v[3]) if v[3] else np.zeros(3)) for v in FINISHES.values()}
METAL = {v[0]: v[2] * 0.6 for v in FINISHES.values()}
ROUGH = {v[0]: v[1] for v in FINISHES.values()}


def placed(models, layout):
    """World arrays of models set down at (x, z, yaw)."""
    parts = {'solid': [], 'glass': []}
    for kind, x, z, yaw in layout:
        r = rot(yaw)
        for part in parts:
            p = models[kind][part]
            if len(p['faces']):
                parts[part].append((p['positions'] @ r.T + [x, 0, z], p['normals'] @ r.T, p['colours'], p['cells'], p['faces']))
    world = {}
    for part, items in parts.items():
        offset, faces = 0, []
        for item in items:
            faces.append(item[4] + offset)
            offset += len(item[0])
        world[part] = dict(positions=np.vstack([i[0] for i in items]) if items else np.zeros((0, 3)),
                           normals=np.vstack([i[1] for i in items]) if items else np.zeros((0, 3)),
                           colours=np.vstack([i[2] for i in items]) if items else np.zeros((0, 3)),
                           cells=np.concatenate([i[3] for i in items]) if items else np.zeros(0, int),
                           faces=np.vstack(faces) if faces else np.zeros((0, 3), int))
    return world


def render(world, size, target, distance, elevation=40.0, azimuth=25.0, sun=(0.42, 0.78, 0.46), floor=True, fov=None, scale=None, supersample=2):
    """A picture lit as the display lights a model (a constant and the sun, plus the emissive cells), the glass
    blended over what is behind it, the floor taking the models' shadows. Orthographic when `scale` (px per m) is
    given, otherwise a perspective camera `distance` from `target` with the vertical field of view `fov`."""
    import open3d as o3d
    from PIL import Image
    w, h = size[0] * supersample, size[1] * supersample
    el, az = math.radians(elevation), math.radians(azimuth)
    back = np.array([math.sin(az) * math.cos(el), math.sin(el), math.cos(az) * math.cos(el)])
    forward = -back
    right = unit(np.cross(forward, [0, 1, 0]))
    up = np.cross(right, forward)
    eye = np.asarray(target, float) + back * distance
    xs = (np.arange(w) + 0.5) / w - 0.5
    ys = 0.5 - (np.arange(h) + 0.5) / h
    if scale:
        origin = eye[None, None] + (xs[None, :, None] * w / (scale * supersample)) * right + (ys[:, None, None] * h / (scale * supersample)) * up
        direction = np.broadcast_to(forward, origin.shape)
    else:
        f = math.tan(math.radians(fov) / 2) * 2
        direction = forward + (xs[None, :, None] * f * w / h) * right + (ys[:, None, None] * f) * up
        direction = direction / np.linalg.norm(direction, axis=2, keepdims=True)
        origin = np.broadcast_to(eye, direction.shape)
    rays = np.concatenate([origin, direction], axis=2).reshape(-1, 6).astype(np.float32)
    light = unit(sun)
    solid = world['solid']
    scene = o3d.t.geometry.RaycastingScene()
    scene.add_triangles(o3d.core.Tensor(solid['positions'].astype(np.float32)), o3d.core.Tensor(solid['faces'].astype(np.uint32)))
    hit = scene.cast_rays(o3d.core.Tensor(rays))
    t = hit['t_hit'].numpy()
    ids = hit['primitive_ids'].numpy()
    ok = np.isfinite(t)
    image = np.zeros((len(rays), 3))
    sky = np.array([0.80, 0.82, 0.84])
    image[:] = sky
    d = rays[:, 3:]
    o = rays[:, :3]
    if floor:
        tf = np.where(d[:, 1] < -1e-6, -o[:, 1] / np.minimum(d[:, 1], -1e-6), np.inf)
        on_floor = np.isfinite(tf) & (~ok | (tf < t))
        p = o + d * np.where(np.isfinite(tf), tf, 0)[:, None]
        base = np.full((len(rays), 3), 0.62)
        line = (np.abs(((p[:, 0] + 0.6) % 1.2) - 0.6) > 0.588) | (np.abs(((p[:, 2] + 0.6) % 1.2) - 0.6) > 0.588)
        base[line] *= 0.86
        shadow_rays = np.concatenate([p + [0, 0.002, 0], np.broadcast_to(light, p.shape)], axis=1).astype(np.float32)
        lit = np.ones(len(rays))
        sel = np.where(on_floor)[0]
        if len(sel):
            sh = scene.cast_rays(o3d.core.Tensor(shadow_rays[sel]))['t_hit'].numpy()
            lit[sel] = np.where(np.isfinite(sh), 0.0, 1.0)
        image[on_floor] = base[on_floor] * (AMBIENT + SUNLIGHT * light[1] * lit[on_floor])[:, None]
    if ok.any():
        tri = solid['faces'][ids[ok]]
        uvw = hit['primitive_uvs'].numpy()[ok]
        bary = np.c_[1 - uvw.sum(axis=1), uvw]
        colour = (solid['colours'][tri] * bary[:, :, None]).sum(axis=1)
        normal = (solid['normals'][tri] * bary[:, :, None]).sum(axis=1)
        normal /= np.maximum(np.linalg.norm(normal, axis=1, keepdims=True), 1e-9)
        cell = solid['cells'][tri[:, 0]]
        metal = np.vectorize(METAL.get)(cell)
        rough = np.vectorize(ROUGH.get)(cell)
        emit = np.array([EMIT[c] for c in cell]) * EMISSIVE
        diffuse = colour * (1 - metal[:, None]) * (AMBIENT + SUNLIGHT * np.clip(normal @ light, 0, 1))[:, None]
        view = -d[ok]
        hv = (view + light) / np.linalg.norm(view + light, axis=1, keepdims=True)
        spec_power = 2 / np.maximum(rough ** 4, 1e-3)
        spec = np.clip((normal * hv).sum(axis=1), 0, 1) ** np.minimum(spec_power, 400) * (0.04 + metal) * (1 - rough) * 1.2
        image[ok] = diffuse + emit + (spec[:, None] * np.where(metal[:, None] > 0, colour, 1.0))
    glass = world['glass']
    if len(glass['faces']):
        gscene = o3d.t.geometry.RaycastingScene()
        gscene.add_triangles(o3d.core.Tensor(glass['positions'].astype(np.float32)), o3d.core.Tensor(glass['faces'].astype(np.uint32)))
        for layer in range(2):
            ghit = gscene.cast_rays(o3d.core.Tensor(rays))
            gt = ghit['t_hit'].numpy()
            front = np.isfinite(gt) & (gt < np.where(ok, t, np.inf))
            if not front.any():
                break
            gtri = glass['faces'][ghit['primitive_ids'].numpy()[front]]
            gcol = glass['colours'][gtri[:, 0]]
            gn = glass['normals'][gtri[:, 0]]
            shade = AMBIENT + SUNLIGHT * np.abs(gn @ light)
            image[front] = image[front] * (1 - GLASS_ALPHA) + gcol * shade[:, None] * GLASS_ALPHA + 0.03
            rays[front, :3] = rays[front, :3] + rays[front, 3:] * (gt[front, None] + 0.003)
            with np.errstate(invalid='ignore'):
                t = np.where(front, t - gt - 0.003, t)
    picture = np.clip(image.reshape(h, w, 3), 0, 1) ** (1 / 2.2)
    img = Image.fromarray(np.uint8(picture * 255))
    return img.resize(size, Image.LANCZOS) if supersample > 1 else img


TERMINAL = [  # a small hall laid out to look at the kinds together at their own sizes
    ('entrance', -4.0, 7.3, 0), ('exit', 3.5, 7.3, 180), ('plant', -6.6, 7.2, 0), ('plant', -1.4, 7.2, 0),
    ('kiosk', -8.6, 4.4, 0), ('kiosk', -7.8, 4.4, 0), ('kiosk', -7.0, 4.4, 0), ('kiosk', -6.2, 4.4, 0),
    ('info_board', -3.6, 4.6, 0), ('bin', -5.3, 4.5, 0),
    ('id_check', -1.0, 2.0, 0), ('queue_post', -1.9, 3.0, 0), ('queue_post', -1.9, 4.2, 0), ('queue_post', -0.7, 3.0, 0), ('queue_post', -0.7, 4.2, 0),
    ('security_lane', 1.4, 1.2, 0), ('security_lane', 3.0, 1.2, 0), ('security_lane', 4.6, 1.2, 0),
    ('restroom', -9.0, -2.0, 90), ('shop', -4.2, -3.5, 0), ('plant', -1.6, -1.6, 0),
    ('cafe_counter', 7.2, -3.8, 0), ('table_set', 6.0, -1.6, 0), ('table_set', 8.2, -1.6, 30), ('table_set', 7.1, 0.2, 60), ('bin', 9.3, -3.4, -90),
    ('lounge_seats', 0.4, -4.4, 0), ('lounge_seats', 0.4, -5.3, 180), ('lounge_seats', 3.9, -4.4, 0), ('lounge_seats', 3.9, -5.3, 180),
    ('sofa', -0.6, -7.0, 90), ('plant', 2.15, -4.85, 0), ('bin', 5.8, -4.85, 0),
    ('gate', 0.6, -8.6, 0), ('gate', 4.2, -8.6, 0), ('gate', 7.8, -8.6, 0),
]


def preview(models, folder):
    from PIL import Image, ImageDraw
    folder = Path(folder)
    folder.mkdir(parents=True, exist_ok=True)
    paths = []
    world = placed(models, TERMINAL)
    for name, target, distance, elevation, azimuth, fov, size in (
            ('preview_hall_far.png', (0.0, 0, -0.5), 26.0, 50.0, 18.0, 45.0, (1600, 1000)),
            ('preview_hall_near.png', (-2.0, 0, 3.0), 14.0, 38.0, 28.0, 50.0, (1600, 1000)),
            ('preview_hall_back.png', (3.0, 0, -4.5), 13.0, 42.0, -35.0, 50.0, (1600, 1000))):
        render(world, size, target, distance, elevation, azimuth, fov=fov).save(folder / name)
        paths.append(folder / name)
    # one tile per kind, fitted, from the tycoon angle; and a sheet of close-ups lower down
    kinds = list(models)
    for name, elevation, azimuth, tile in (('preview_models.png', 40.0, 28.0, (400, 340)), ('preview_closeup.png', 16.0, 22.0, (480, 420))):
        cols = 4
        sheet = Image.new('RGB', (tile[0] * cols, tile[1] * math.ceil(len(kinds) / cols)), (200, 202, 205))
        draw = ImageDraw.Draw(sheet)
        for k, kind in enumerate(kinds):
            wpart = placed(models, [(kind, 0, 0, 0)])
            pos = np.vstack([wpart['solid']['positions'], wpart['glass']['positions']])
            lo, hi = pos.min(axis=0), pos.max(axis=0)
            extent = max(hi[0] - lo[0], hi[2] - lo[2], hi[1] - lo[1])
            target = ((lo + hi) / 2) * [1, 1, 1]
            scale = min(tile) * 0.78 / extent
            img = render(wpart, tile, target, 30.0, elevation, azimuth, scale=scale)
            sheet.paste(img, ((k % cols) * tile[0], (k // cols) * tile[1]))
            draw.text(((k % cols) * tile[0] + 8, (k // cols) * tile[1] + 6), kind, fill=(20, 20, 20))
        sheet.save(folder / name)
        paths.append(folder / name)
    # close in, in perspective, on what each is recognised by
    details = [('kiosk', (0, 1.15, 0.1), 2.0, 14, 28), ('cafe_counter', (-0.5, 1.25, 0.2), 2.7, 22, 18),
               ('security_lane', (0.0, 0.9, 0.7), 3.6, 28, 38), ('id_check', (0.0, 0.8, 0.2), 2.6, 24, 30),
               ('shop', (0.0, 1.0, 0.0), 5.2, 32, 12), ('restroom', (0.0, 1.5, 1.6), 5.4, 14, 18),
               ('gate', (0.0, 1.45, 0.0), 4.6, 12, 14), ('table_set', (0.0, 0.45, 0.0), 2.8, 32, 30), ('plant', (0.0, 0.75, 0.0), 2.6, 18, 20)]
    tile = (560, 420)
    sheet = Image.new('RGB', (tile[0] * 3, tile[1] * 3), (200, 202, 205))
    draw = ImageDraw.Draw(sheet)
    for k, (kind, target, distance, elevation, azimuth) in enumerate(details):
        img = render(placed(models, [(kind, 0, 0, 0)]), tile, target, distance, elevation, azimuth, fov=42.0)
        sheet.paste(img, ((k % 3) * tile[0], (k // 3) * tile[1]))
        draw.text(((k % 3) * tile[0] + 8, (k // 3) * tile[1] + 6), kind, fill=(20, 20, 20))
    sheet.save(folder / 'preview_details.png')
    paths.append(folder / 'preview_details.png')
    return paths


def main():
    parser = argparse.ArgumentParser(description=__doc__.split('\n\n')[0])
    parser.add_argument('--out', type=Path, default=OUT)
    parser.add_argument('--preview', type=Path, help='also write preview sheets here')
    parser.add_argument('--kinds', nargs='*', help='only these kinds (preview and checks; the manifest lists only these)')
    args = parser.parse_args()
    manifest, models = build(args.out, args.kinds)
    for kind, entry in manifest['kinds'].items():
        print(f"{kind:14s} {entry['triangles']:5d} tris {entry['bytes']:7d} B  {entry['footprint_m'][0]:.2f} x {entry['footprint_m'][1]:.2f} x {entry['height_m']:.2f} m")
    if args.preview:
        for path in preview(models, args.preview):
            print(path)


if __name__ == '__main__':
    main()
