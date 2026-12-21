"""The KF-21 Boramae display model's airframe, part by part (shape only; paint is kf21_finish.py).

Built from public figures and measurements; no third-party model, drawing or texture is copied.

- Overall: 16.9 m long, 11.2 m span, 4.7 m tall on its gear, 46.5 m2 of wing (KAI, DAPA).
- Planform: DAPA's top view of prototypes 003 and 004 ("Comparison of the design of KF-21
  single-seat and twin-seat aircraft", KOGL type 1), measured at 2 cm a pixel: the forebody chine,
  the LERX edge from 4.2 m swept 40 degrees, the wing leading edge from 8.1 m swept 40.3 degrees,
  the trailing edge 10 degrees forward, a 1.34 m tip chord. Carried to the centreline that wing is
  46.6 m2 against the published 46.5. The fins (root 11.75-15.0 m, tip 1.18 m) lean 1.16 m out in
  that view; the stabilators reach 4.1 m out and their trailing edge is the 16.9 m tail.
- Heights, the intakes, canopy, fin cant (26 degrees, so the 4.7 m comes out on a 1.1 m gear)
  and the details: public photographs, checked by rendering this model from the same angles.

Axes are build axes here: s metres aft of the nose, y up, z to starboard; `at` turns them into
glTF's (+X forward). Every textured part is a Piece: it carries its own unwrapped chart in metres
and a tag saying what it is, for kf21_finish.py to lay out and paint.
"""
from __future__ import annotations

import math

import numpy as np

import build_mumt_air_models as kit
from build_mumt_air_models import AFT, UP, at, bezier, columns, cosine_spacing, pchip, unit

LENGTH, SPAN = 16.9, 11.2
TAN_LE = math.tan(math.radians(40.3))      # LERX, wing and stabilator leading edges (planform alignment)

# ---- pieces: parts that know their chart and what they are ---------------------------------------


def other_side(name):
    if name is None:
        return None
    if name.endswith('_right'):
        return name[:-6] + '_left'
    if name.endswith('_left'):
        return name[:-5] + '_right'
    return name + '_left'


class Piece(kit.Part):
    """A part with chart coordinates `uv` (metres on its own unwrapped chart), a `tag` naming what
    it is and the `chart` it belongs to (pieces of one chart are laid out together)."""

    count = 0

    def __init__(self, p, n, i, uv, tag, chart=None, cells=None):
        super().__init__(p, n, i, cells)
        self.uv = np.asarray(uv, float).reshape(-1, 2)
        self.tag = tag
        if chart is None:
            Piece.count += 1
            chart = f'{tag}#{Piece.count}'
        self.chart = chart

    def flipped(self):
        return Piece(self.p, -self.n, self.i[:, ::-1], self.uv, self.tag, self.chart, self.cells)

    def mirrored(self):
        flip = np.array([1.0, 1.0, -1.0])
        return Piece(self.p * flip, self.n * flip, self.i[:, ::-1], self.uv, other_side(self.tag),
                     other_side(self.chart), self.cells)

    def where(self, mask):
        return Piece(self.p, self.n, self.i[mask], self.uv, self.tag, self.chart,
                     None if self.cells is None else self.cells[mask])


def piece(part, uv, tag, chart=None):
    return Piece(part.p, part.n, part.i, uv, tag, chart, part.cells)


def planar_uv(p):
    """Coordinates on the best-fitting plane of a flat part."""
    q = np.asarray(p, float) - np.asarray(p, float).mean(0)
    _, _, vt = np.linalg.svd(q, full_matrices=False)
    return np.stack([q @ vt[0], q @ vt[1]], -1)


def flat_piece(part, tag, chart=None):
    return piece(part, planar_uv(part.p), tag, chart)


def sheet(P, tag, uv=None, wrap=False, chart=None):
    """A smooth surface over a (rows, columns, 3) grid. The chart is the station (metres aft) down
    the rows and the distance along each row across, unless `uv` (rows, columns(+1 if wrap), 2)
    is given. A wrapped ring gets its normals from the closed ring and a seam column for the chart."""
    P = np.asarray(P, float)
    rows, cols = P.shape[:2]
    if uv is None:
        ring = np.concatenate([P, P[:, :1]], 1) if wrap else P
        run = np.linalg.norm(np.diff(ring, axis=1), axis=-1)
        v = np.concatenate([np.zeros((rows, 1)), np.cumsum(run, 1)], 1)
        u = -ring[..., 0]
        uv = np.stack([u, v - v[:, -1:] / 2], -1)
    if wrap:
        faces, _ = kit.grid_faces(rows, cols, True)
        normals = kit.smooth_part(P.reshape(-1, 3), faces).n.reshape(rows, cols, 3)
        P2 = np.concatenate([P, P[:, :1]], 1)
        N2 = np.concatenate([normals, normals[:, :1]], 1)
        faces, cells = kit.grid_faces(rows, cols + 1)
        return Piece(P2.reshape(-1, 3), N2.reshape(-1, 3), faces, np.asarray(uv).reshape(-1, 2), tag, chart, cells)
    faces, cells = kit.grid_faces(rows, cols)
    smooth = kit.smooth_part(P.reshape(-1, 3), faces, cells)
    return Piece(smooth.p, smooth.n, smooth.i, np.asarray(uv).reshape(-1, 2), tag, chart, cells)


def cap(ring, tag, chart=None):
    return flat_piece(kit.fan(ring), tag, chart)


def band(first, second, tag, chart=None):
    return flat_piece(kit.strip(first, second), tag, chart)


def thin_airfoil(x):
    """Half thickness per unit thickness ratio of a thin fighter section: a small leading-edge
    radius, thickest near 40 per cent, a closed trailing edge."""
    x = np.clip(np.asarray(x, float), 0.0, 1.0)
    shape = x ** 0.62 * (1 - x) ** 0.98
    return 0.5 * shape / (0.62 ** 0.62 * 0.98 ** 0.98 / 1.6 ** 1.6)


def lifting(sections, n, tag, name=None):
    """A closed wing, tail or fin from sections (leading edge, chord direction, thickness
    direction, chord, thickness ratio), root first: sharp-edged thin sections, flat root and tip.
    Chart: round the section from the lower trailing edge (leading edge at 0) and along the span.
    Returns (skin, root, tip, mask of the skin's faces on the + side)."""
    x = cosine_spacing(n)
    half = thin_airfoil(x)
    rows = []
    for le, chord_dir, thick_dir, chord, ratio in sections:
        base = np.asarray(le, float) + np.outer(x * chord, chord_dir)
        offset = np.outer(half * ratio * chord, thick_dir)
        rows.append(np.concatenate([(base - offset)[::-1], (base + offset)[1:]]))
    P = np.array(rows)
    run = np.linalg.norm(np.diff(P, axis=1), axis=-1)
    u = np.concatenate([np.zeros((len(P), 1)), np.cumsum(run, 1)], 1)
    u -= u[:, n - 1:n]
    leading = np.array([np.asarray(s[0], float) for s in sections])
    span = np.concatenate([[0.0], np.cumsum(np.linalg.norm(np.diff(leading, axis=0), axis=1))])
    uv = np.stack([u, np.repeat(span[:, None], P.shape[1], 1)], -1)
    chart = f'{tag}#{name or "skin"}'
    skin = sheet(P, tag, uv, chart=chart)
    root = band(P[0, :n][::-1], P[0, n - 1:], tag)
    tip = band(P[-1, :n][::-1], P[-1, n - 1:], tag)
    skin, root, tip = kit.solid([skin, root, tip], name or tag)
    return skin, root, tip, skin.cells[:, 1] >= n - 1


def lathe_piece(s, r, y0, z0, tag, segments=32, ripple=None, chart=None):
    """A ring surface about a line along s, charted as station by distance round."""
    return sheet(kit.lathe(s, r, y0, z0, segments, ripple), tag, wrap=True, chart=chart)


def bump(t):
    t = np.clip(np.asarray(t, float), -1.0, 1.0)
    return (1 - t * t) ** 2


def smoothstep(a, b, x):
    t = np.clip((np.asarray(x, float) - a) / (b - a), 0.0, 1.0)
    return t * t * (3 - 2 * t)


def rounded_polygon(corners, radii, per_corner=6, per_edge=4):
    """A closed loop round a convex polygon (z, y) given anticlockwise, each corner rounded by a
    circular arc of its radius; the same number of points for the same counts every time."""
    corners = np.asarray(corners, float)
    k = len(corners)
    loop = []
    arcs = []
    for j in range(k):
        prev, here, nxt = corners[j - 1], corners[j], corners[(j + 1) % k]
        a, b = unit(prev - here), unit(nxt - here)
        half = math.acos(float(np.clip(a @ b, -1, 1))) / 2
        r = radii[j]
        reach = r / math.tan(half)
        start, end = here + a * reach, here + b * reach
        centre = here + unit(a + b) * r / math.sin(half)
        t0 = math.atan2(*(start - centre)[::-1])
        t1 = math.atan2(*(end - centre)[::-1])
        turn = (t1 - t0 + math.pi) % (2 * math.pi) - math.pi
        arcs.append([centre + r * np.array([math.cos(t0 + turn * f), math.sin(t0 + turn * f)])
                     for f in np.linspace(0, 1, per_corner)])
    for j in range(k):
        loop.extend(arcs[j])
        nxt = arcs[(j + 1) % k][0]
        for f in np.linspace(0, 1, per_edge + 2)[1:-1]:
            loop.append(arcs[j][-1] + f * (nxt - arcs[j][-1]))
    return np.array(loop)


def transformed(part, centre, scale=(1.0, 1.0, 1.0), rotation=None):
    """A part scaled about the origin, turned by `rotation` (3x3) and moved to `centre` (glTF)."""
    scale = np.asarray(scale, float)
    R = np.eye(3) if rotation is None else np.asarray(rotation, float)
    p = (part.p * scale) @ R.T + np.asarray(centre, float)
    n = unit((part.n / scale) @ R.T)
    return kit.Part(p, n, part.i, part.cells)


def about_z(degrees):
    a = math.radians(degrees)
    return np.array([[math.cos(a), -math.sin(a), 0], [math.sin(a), math.cos(a), 0], [0, 0, 1]])


def ellipsoid(s, y, z, radii, segments=20, name='ellipsoid'):
    """radii along s, y, z."""
    unit_sphere = kit.sphere(0.0, 0.0, 0.0, 1.0, segments, name)
    return transformed(unit_sphere, at(s, y, z), radii)


# ---- the fuselage ----------------------------------------------------------------------------------

# Forebody chine half-width (top view).
CHINE_W = [(0.0, 0.0), (0.02, 0.03), (0.06, 0.07), (0.12, 0.118), (0.2, 0.172), (0.3, 0.232), (0.45, 0.305),
           (0.6, 0.375), (0.8, 0.44), (1.0, 0.497), (1.25, 0.551), (1.5, 0.59), (1.8, 0.617), (2.2, 0.638),
           (2.7, 0.659), (3.2, 0.679), (3.7, 0.7), (4.2, 0.722)]
LERX = (4.20, 4.955)                       # the LERX edge, straight at the leading-edge sweep
# Behind it the body's widest line: over the intakes, then under the wing, then the tail.
SIDE_W = [(4.955, 1.62), (6.0, 1.682), (7.0, 1.745), (8.1, 1.81), (9.0, 1.826), (10.0, 1.822), (11.0, 1.785),
          (12.0, 1.71), (13.0, 1.615), (13.8, 1.535), (14.45, 1.46)]
BODY_END = 14.45
CHINE_Y = [(0.0, -0.12), (0.5, -0.105), (1.0, -0.088), (2.0, -0.058), (3.0, -0.036), (4.2, -0.015), (5.0, -0.004),
           (6.0, 0.0), (12.0, 0.0), (13.2, -0.02), (14.45, -0.06)]
# Height of the top on the centreline before the spine is added: the radome and forebody, the
# cockpit deck under the canopy, the LERX deck, the deck over the engines.
TOP = [(0.0, -0.12), (0.02, -0.105), (0.06, -0.082), (0.12, -0.05), (0.2, -0.012), (0.35, 0.052), (0.6, 0.142),
       (1.0, 0.255), (1.4, 0.335), (1.86, 0.4), (2.4, 0.432), (3.0, 0.452), (3.7, 0.466), (4.2, 0.475),
       (4.6, 0.43), (5.2, 0.37), (6.0, 0.33), (7.0, 0.3), (8.0, 0.285), (9.0, 0.28), (10.0, 0.28), (11.0, 0.29),
       (12.0, 0.3), (13.0, 0.28), (13.8, 0.2), (14.45, 0.11)]
# The dorsal spine from behind the seat (height over TOP, half-width).
SPINE = [(0.0, 0.0, 0.3), (3.6, 0.0, 0.3), (3.9, 0.08, 0.3), (4.2, 0.22, 0.32), (4.5, 0.4, 0.35), (4.8, 0.48, 0.4),
         (5.4, 0.47, 0.47), (6.0, 0.45, 0.53), (7.0, 0.42, 0.58), (8.0, 0.395, 0.6), (9.0, 0.37, 0.6),
         (10.0, 0.34, 0.58), (11.0, 0.28, 0.55), (12.0, 0.2, 0.5), (13.0, 0.1, 0.42), (14.0, 0.03, 0.35),
         (14.45, 0.0, 0.3)]
# The engine tops either side of the centre at the tail.
NACELLE_Z, NACELLE_Y = 0.62, -0.30
LOBE = [(0.0, 0.0), (10.6, 0.0), (11.6, 0.05), (12.6, 0.11), (13.6, 0.15), (14.45, 0.15)]
# Handles of the top curve from the chine: a rounded nose top, then flat LERX decks.
HANDLES = [(0.0, 0.3, 0.22, 0.55), (3.9, 0.3, 0.22, 0.55), (4.6, 0.52, 0.04, 0.72), (14.45, 0.52, 0.04, 0.72)]
# Underneath (as build_mumt_air_models' fighter): a shelf leaving the chine `alpha` degrees down as
# far in as z = shelf, a wall leaving at `beta` and turning (`round`) into a flat keel from z = flat
# in at depth `keel`. The nose is one smooth curve (beta = alpha); over the intakes the shelf is the
# LERX underside and the wall the forebody between the intake ducts; from 6.95 m a box the ducts
# disappear into; at the tail the belly lifts between the engines.
LOWER = [
    (0.00, 36, 0.000, 36, 0.45, 0.000, -0.120),
    (0.06, 38, 0.060, 38, 0.47, 0.005, -0.152),
    (0.20, 42, 0.155, 42, 0.50, 0.018, -0.232),
    (0.45, 47, 0.280, 47, 0.52, 0.040, -0.340),
    (0.80, 51, 0.395, 51, 0.55, 0.065, -0.430),
    (1.25, 54, 0.490, 54, 0.58, 0.090, -0.525),
    (1.80, 56, 0.555, 56, 0.6, 0.115, -0.605),
    (2.50, 57, 0.595, 57, 0.6, 0.140, -0.685),
    (3.30, 57, 0.625, 57, 0.6, 0.165, -0.745),
    (3.90, 52, 0.650, 60, 0.58, 0.190, -0.785),
    (4.20, 30, 0.670, 70, 0.5, 0.215, -0.800),
    (4.60, 6, 0.680, 84, 0.46, 0.240, -0.825),
    (5.20, 3, 0.700, 89, 0.45, 0.255, -0.855),
    (6.00, 3, 0.705, 90, 0.45, 0.270, -0.885),
    (6.45, 3, 0.710, 90, 0.45, 0.280, -0.900),
    (6.95, 26, 1.640, 90, 0.55, 1.180, -1.000),
    (7.60, 26, 1.680, 90, 0.55, 1.250, -1.040),
    (8.60, 26, 1.730, 90, 0.55, 1.300, -1.050),
    (10.0, 26, 1.740, 90, 0.55, 1.300, -1.050),
    (11.0, 27, 1.700, 88, 0.55, 1.220, -1.030),
    (12.0, 28, 1.620, 84, 0.55, 1.050, -0.980),
    (13.0, 30, 1.520, 78, 0.55, 0.700, -0.870),
    (13.8, 32, 1.440, 72, 0.55, 0.350, -0.740),
    (14.45, 34, 1.370, 66, 0.55, 0.120, -0.600),
]
# Canopy: station, half-width where it sits, crown height.
CANOPY = [(1.86, 0.02, 0.405), (1.95, 0.15, 0.47), (2.05, 0.245, 0.545), (2.2, 0.335, 0.65), (2.4, 0.415, 0.775),
          (2.6, 0.465, 0.875), (2.8, 0.498, 0.95), (3.0, 0.518, 1.005), (3.25, 0.535, 1.045), (3.5, 0.53, 1.06),
          (3.75, 0.512, 1.05), (4.0, 0.47, 1.015), (4.2, 0.42, 0.975), (4.4, 0.36, 0.93), (4.6, 0.29, 0.895),
          (4.75, 0.2, 0.865)]


class Body:
    """Sections of the fuselage: over the top a cubic from the chine to the centreline with the
    spine, the engine tops and the cockpit tub added; underneath shelf, wall and keel."""
    UPPER, SHELF, WALL, KEEL = 24, 7, 16, 6

    def __init__(self):
        self.nose = pchip(CHINE_W)
        self.side = pchip(SIDE_W)
        self.chine_y = pchip(CHINE_Y)
        self.top_y = pchip(TOP)
        self.spine = columns(SPINE, ('amp', 'half'))
        self.lobe = pchip(LOBE)
        self.handles = columns(HANDLES, ('a1', 'b1', 'k2'))
        self.lower = columns(LOWER, ('alpha', 'shelf', 'beta', 'round', 'flat', 'keel'))
        self.canopy = columns(CANOPY, ('half', 'crown'))
        self.t = cosine_spacing(self.UPPER)

    def w(self, s):
        if s <= LERX[0]:
            return float(self.nose(s))
        if s <= LERX[1]:
            return float(self.nose(LERX[0])) + (s - LERX[0]) / TAN_LE
        return float(self.side(s))

    def tub(self, s):
        """Depth and half-width of the cockpit tub under the canopy."""
        depth = 0.22 * smoothstep(2.35, 2.75, s) * (1 - smoothstep(3.75, 4.1, s))
        return depth, 0.86 * float(self.canopy['half'](np.clip(s, 1.86, 4.75)))

    def upper_quarter(self, s, t=None):
        """Right half of the top as (z, y), chine first."""
        w, yc, yb = self.w(s), float(self.chine_y(s)), float(self.top_y(s))
        a1, b1, k2 = (float(self.handles[k](s)) for k in ('a1', 'b1', 'k2'))
        q = bezier((w, yc), (w * (1 - a1), yc + b1 * (yb - yc)), (k2 * w, yb), (0.0, yb), self.t if t is None else t)
        z = q[:, 0]
        keep = 1 - smoothstep(w - 0.18, w, z) if w > 0.2 else np.ones_like(z)
        amp, half = float(self.spine['amp'](s)), float(self.spine['half'](s))
        lift = amp * bump(z / half) + float(self.lobe(s)) * bump((z - NACELLE_Z) / 0.62)
        depth, wide = self.tub(s)
        if depth > 0:
            lift -= depth * bump(z / wide)
        return np.stack([z, q[:, 1] + lift * keep], -1)

    def lower_quarter(self, s):
        """Right half underneath as (z, y), chine first; the shelf's inner end is point SHELF."""
        w, yc = self.w(s), float(self.chine_y(s))
        alpha, shelf, beta, rounding, flat, keel = (float(self.lower[k](s)) for k in
                                                   ('alpha', 'shelf', 'beta', 'round', 'flat', 'keel'))
        shelf = min(shelf, 0.97 * w)
        flat = min(flat, 0.9 * shelf)
        a, b = math.radians(alpha), math.radians(beta)
        chine = np.array([w, yc])
        corner = np.array([shelf, yc - (w - shelf) * math.tan(a)])
        bottom = np.array([flat, keel])
        h2 = rounding * (corner[0] - flat)
        h1 = rounding * (corner[1] - keel) / max(math.sin(b), 0.2)
        if math.cos(b) > 1e-6:
            h1 = min(h1, max(corner[0] - flat - h2, 0.0) / math.cos(b))
        side = bezier(corner, corner + h1 * np.array([-math.cos(b), -math.sin(b)]), bottom + [h2, 0], bottom,
                      cosine_spacing(self.WALL + 1)[:-1])
        return np.concatenate([chine + np.outer(np.linspace(0, 1, self.SHELF, endpoint=False), corner - chine),
                               side, bottom + np.outer(np.linspace(0, 1, self.KEEL), [-flat, 0.0])])

    @staticmethod
    def across(quarter):
        return np.concatenate([quarter, quarter[::-1][1:] * [-1, 1]])

    def top(self, s, z):
        """Height of the top surface at (s, z)."""
        q = self.upper_quarter(s, np.linspace(0, 1, 600))
        return float(np.interp(abs(z), q[::-1, 0], q[::-1, 1]))

    def bottom(self, s, z):
        q = self.lower_quarter(s)
        order = np.argsort(q[:, 0])
        return float(np.interp(abs(z), q[order, 0], q[order, 1]))


def stations():
    nose = [0.0, 0.004, 0.015, 0.035, 0.065, 0.1, 0.15, 0.21, 0.28, 0.36, 0.45, 0.55, 0.67, 0.8, 0.95, 1.1,
            1.27, 1.45, 1.65, 1.86]
    rest = np.linspace(1.96, BODY_END, int(round((BODY_END - 1.96) / 0.1)) + 1)
    return np.unique(np.round(np.concatenate([nose, rest, LERX]), 6))


def fuselage(body):
    S = stations()
    upper = np.array([body.across(body.upper_quarter(s)) for s in S])
    lower = np.array([body.across(body.lower_quarter(s)) for s in S])
    U = at(S[:, None], upper[..., 1], upper[..., 0])
    L = at(S[:, None], lower[..., 1], lower[..., 0])
    k = body.SHELF
    parts = kit.solid([sheet(U, 'fuselage', chart='fuselage#top'),
                       sheet(L[:, :k + 1], 'fuselage', chart='fuselage#shelf_right'),
                       sheet(L[:, k:-k], 'fuselage', chart='fuselage#bottom'),
                       sheet(L[:, -k - 1:], 'fuselage', chart='fuselage#shelf_left'),
                       cap(np.concatenate([U[-1], L[-1, ::-1][1:-1]]), 'fuselage_end')], 'fuselage')
    return parts


# ---- intakes ---------------------------------------------------------------------------------------

INTAKE_INNER = 0.785                       # the duct's inner wall; the forebody is at 0.70 (diverter gap)
INTAKE_TOP, INTAKE_BOTTOM = 0.01, -1.03


def intake_rake(z, y):
    """Station of the lip at (z, y): swept with the LERX in plan, raked 18 degrees in side view."""
    return 4.42 + (z - INTAKE_INNER) * TAN_LE + (INTAKE_TOP - 0.045 - y) * 0.332


def intake_section(body, s, inset=0.0):
    """The duct's outline at station s: a quadrilateral, inner wall upright, outer wall leaning in
    at the mouth and upright where it becomes the fuselage side, rounded corners."""
    out_top = min(body.w(max(s, LERX[1])) - 0.035, 1.705)
    lean = smoothstep(5.2, 7.4, s)
    out_bottom = (1.36 + (1.64 - 1.36) * smoothstep(4.9, 6.9, s)) * (1 - lean) + (out_top - 0.004) * lean
    bottom = INTAKE_BOTTOM - 0.015 * smoothstep(6.0, 7.8, s)
    corners = [(INTAKE_INNER + inset, bottom + inset), (out_bottom - inset, bottom + inset),
               (out_top - inset, INTAKE_TOP - inset), (INTAKE_INNER + inset, INTAKE_TOP - inset)]
    radii = [0.1 - inset * 0.6, 0.17 - inset * 0.8, 0.05, 0.05]
    return rounded_polygon(corners, radii, per_corner=7, per_edge=5)


def intakes(body):
    mouth_out = intake_section(body, 4.9)
    mouth_in = intake_section(body, 4.9, inset=0.026)
    rows = [at(intake_rake(mouth_out[:, 0], mouth_out[:, 1]), mouth_out[:, 1], mouth_out[:, 0])]
    for s in (5.65, 5.95, 6.3, 6.7, 7.1, 7.5, 7.85):
        q = intake_section(body, s)
        rows.append(at(s, q[:, 1], q[:, 0]))
    lining = [at(intake_rake(mouth_in[:, 0], mouth_in[:, 1]) + 0.012, mouth_in[:, 1], mouth_in[:, 0])]
    for s in (5.7, 6.0, 6.25):
        q = intake_section(body, s, inset=0.026)
        lining.append(at(s, q[:, 1], q[:, 0]))
    rows, lining = np.array(rows), np.array(lining)
    lip_v = np.concatenate([[0.0], np.cumsum(np.linalg.norm(np.diff(np.concatenate([rows[0], rows[0][:1]]), axis=0),
                                                             axis=1))])
    lip_uv = np.stack([np.repeat([[0.0], [0.04]], len(lip_v), 1), np.repeat(lip_v[None], 2, 0)], -1)
    parts = kit.solid([sheet(rows, 'intake_right', wrap=True, chart='intake_right#shell'),
                       sheet(np.array([rows[0], lining[0]]), 'intake_lip_right', lip_uv, wrap=True,
                             chart='intake_right#lip'),
                       sheet(lining, 'intake_duct_right', wrap=True, chart='intake_right#duct'),
                       cap(lining[-1], 'intake_face_right'), cap(rows[-1], 'intake_right')], 'intake')
    return parts


# ---- canopy and cockpit ------------------------------------------------------------------------------

def canopy_section(body, s, t):
    """The glass at station s: from the right sill over the crown to the left sill (z, y)."""
    half = float(body.canopy['half'](s))
    crown = float(body.canopy['crown'](s))
    foot = body.top(s, half) - 0.015
    rise = max(crown - foot, 1e-3)
    angle = t * math.pi / 2
    z = half * np.cos(angle) ** 0.78
    y = foot + rise * np.sin(angle) ** 0.86
    return z, y, foot


def canopy(body, m):
    S = np.concatenate([[1.862, 1.875, 1.9, 1.93, 1.97], np.linspace(2.02, 4.75, 36)])
    t = cosine_spacing(16)
    rows, sills = [], []
    for s in S:
        z, y, foot = canopy_section(body, s, t)
        floor = np.linspace(-z[0], z[0], 7)[1:-1]
        loop_z = np.concatenate([z, -z[::-1][1:], floor[::-1] * -1])
        loop_y = np.concatenate([y, y[::-1][1:], np.full(len(floor), foot)])
        rows.append(at(s, loop_y, loop_z))
        sills.append((s, foot, z[0]))
    rows = np.array(rows)
    m.add('canopy', 'canopy_glass', kit.solid([kit.surface(rows, wrap=True), kit.fan(rows[0]), kit.fan(rows[-1])],
                                              'canopy'))
    # The sill rails, and the bow inside the glass behind the seat.
    sills = np.array(sills)
    for side in (1, -1):
        rail = at(sills[3:, 0], sills[3:, 1] + 0.012, side * (sills[3:, 2] + 0.008))
        m.add('canopy', 'canopy_frame', tube_along(rail, 0.017, 'canopy rail'))
    for s, inset, radius in ((3.86, 0.012, 0.014),):
        z, y, _ = canopy_section(body, s, np.linspace(0, 1, 14))
        arch_z = np.concatenate([z, -z[::-1][1:]])
        arch_y = np.concatenate([y, y[::-1][1:]])
        norm = unit(np.stack([np.gradient(arch_y), -np.gradient(arch_z)], -1))
        arch_z, arch_y = arch_z - inset * norm[:, 0], arch_y - inset * norm[:, 1]
        m.add('canopy', 'canopy_frame', kit.tube(at(s, arch_y, arch_z), radius, 10, 'canopy frame'))


def tube_along(path, radius, name, segments=10):
    """A round bar along any path, closed at both ends."""
    path = np.asarray(path, float)
    tangent = unit(np.gradient(path, axis=0))
    ref = np.array([0.0, 1.0, 0.0])
    u = unit(np.cross(tangent, ref))
    v = np.cross(tangent, u)
    phi = np.linspace(0, 2 * math.pi, segments, endpoint=False)
    ring = path[:, None] + radius * (np.cos(phi)[None, :, None] * u[:, None] + np.sin(phi)[None, :, None] * v[:, None])
    return kit.solid([kit.surface(ring, wrap=True), kit.fan(ring[0]), kit.fan(ring[-1])], name)


def cockpit(body, m):
    """What shows through the glass: the pilot, the seat, the glare shield and the HUD."""
    m.add('cockpit', 'pilot_suit', ellipsoid(3.52, 0.5, 0.0, (0.13, 0.25, 0.2), 20, 'pilot torso'))
    for z in (-0.16, 0.16):                # shoulders
        m.add('cockpit', 'pilot_suit', ellipsoid(3.47, 0.6, z, (0.1, 0.11, 0.085), 14, 'shoulder'))
    m.add('cockpit', 'pilot_suit', ellipsoid(3.45, 0.735, 0.0, (0.065, 0.06, 0.065), 14, 'pilot neck'))
    m.add('cockpit', 'pilot_helmet', ellipsoid(3.42, 0.86, 0.0, (0.142, 0.138, 0.124), 22, 'helmet'))
    m.add('cockpit', 'visor', ellipsoid(3.345, 0.85, 0.0, (0.1, 0.082, 0.118), 20, 'visor'))
    m.add('cockpit', 'seat', ellipsoid(3.31, 0.77, 0.0, (0.058, 0.055, 0.052), 14, 'oxygen mask'))
    m.add('cockpit', 'seat', kit.box(at(3.81, 0.43, -0.17), at(3.63, 0.97, 0.17)))
    m.add('cockpit', 'seat', kit.box(at(3.83, 0.93, -0.13), at(3.61, 1.0, 0.13)))
    m.add('cockpit', 'seat', kit.box(at(2.52, 0.5, -0.3), at(2.25, 0.535, 0.3)))
    hud = [transformed(p, at(2.42, 0.535, 0.0), rotation=about_z(-24))
           for p in kit.box(np.array([-0.008, 0.0, -0.08]), np.array([0.008, 0.15, 0.08]))]
    m.add('cockpit', 'hud_glass', hud)


# ---- wing, fins, stabilators -----------------------------------------------------------------------

WING_ROOT_Z, WING_TIP_Z = 1.81, 5.575
DIHEDRAL = math.tan(math.radians(-1.5))


def wing_le(z):
    return 8.10 + (z - WING_ROOT_Z) * TAN_LE


def wing_te(z):
    return 12.62 + (WING_TIP_Z - z) * 0.176


def wing_y(z):
    return -0.012 + (z - WING_ROOT_Z) * DIHEDRAL


def wing():
    sections = []
    for z in np.concatenate([[1.1, 1.45], np.linspace(WING_ROOT_Z, WING_TIP_Z, 13)]):
        ratio = 0.046 - 0.013 * max(0.0, z - WING_ROOT_Z) / (WING_TIP_Z - WING_ROOT_Z)
        sections.append((at(wing_le(z), wing_y(z), z), AFT, UP, wing_te(z) - wing_le(z), ratio))
    return lifting(sections, 34, 'wing_right', 'wing')


FIN_CANT = math.radians(26)
FIN_SPAN = 2.65
FIN_ROOT_Z = 1.27
FIN = dict(root_le=11.75, root_te=15.0, tip_le=12.72, tip_te=13.9)


def fin_frame():
    """Span and thickness directions of the right fin (canted out)."""
    span = np.array([0.0, math.cos(FIN_CANT), math.sin(FIN_CANT)])
    thick = np.array([0.0, -math.sin(FIN_CANT), math.cos(FIN_CANT)])
    return span, thick


def fin_root_y(body):
    """Height of the fins' root line: just inside the body all along it."""
    return min(body.top(s, FIN_ROOT_Z) for s in np.linspace(FIN['root_le'], BODY_END, 12)) - 0.03


def fin(body):
    span, thick = fin_frame()
    root_y = fin_root_y(body)
    sections = []
    for f in np.linspace(0, 1, 11):
        le = FIN['root_le'] + (FIN['tip_le'] - FIN['root_le']) * f
        te = FIN['root_te'] + (FIN['tip_te'] - FIN['root_te']) * f
        origin = at(le, root_y, FIN_ROOT_Z) + f * FIN_SPAN * span
        sections.append((origin, AFT, thick, te - le, 0.042 - 0.012 * f))
    return lifting(sections, 28, 'fin_right', 'fin'), root_y


STAB = dict(root_z=1.40, tip_z=4.10, y=-0.24)


def stab_le(z):
    return 14.2 + (z - 2.19) * 0.8377


def stab_te(z):
    return float(np.interp(z, [1.40, 2.9, 4.10], [16.79, 16.9, 16.70]))


def stabilator():
    sections = []
    for z in (1.4, 1.75, 2.1, 2.5, 2.9, 3.3, 3.7, 4.1):
        f = (z - STAB['root_z']) / (STAB['tip_z'] - STAB['root_z'])
        sections.append((at(stab_le(z), STAB['y'], z), AFT, UP, stab_te(z) - stab_le(z), 0.04 - 0.01 * f))
    return lifting(sections, 26, 'stabilator_right', 'stabilator')


# ---- the tail: engine nacelles, booms, nozzles --------------------------------------------------------

BOOM_Z = 1.32
BOOM = [  # s, top, bottom, half-width
    (12.9, 0.14, -0.62, 0.17), (13.6, 0.14, -0.55, 0.17), (14.45, 0.14, -0.47, 0.17), (15.0, 0.12, -0.42, 0.165),
    (15.6, 0.04, -0.38, 0.15), (16.1, -0.06, -0.34, 0.12), (16.33, -0.13, -0.3, 0.075), (16.45, -0.2, -0.265, 0.02)]


def boom(fin_root_y):
    rows = []
    for s, top, bottom, half in BOOM:
        if s <= 15.05:
            top = max(top, fin_root_y + 0.05)
        loop = rounded_polygon([(BOOM_Z - half, bottom), (BOOM_Z + half, bottom), (BOOM_Z + half * 0.7, top),
                                (BOOM_Z - half * 0.7, top)], [0.6 * half, 0.6 * half, 0.45 * half, 0.45 * half],
                               per_corner=5, per_edge=2)
        rows.append(at(s, loop[:, 1], loop[:, 0]))
    rows = np.array(rows)
    return kit.solid([sheet(rows, 'boom_right', wrap=True, chart='boom_right#skin'), cap(rows[0], 'boom_right'),
                      cap(rows[-1], 'boom_right')], 'boom')


def nacelle():
    s = np.array([10.6, 11.0, 11.6, 12.3, 13.0, 13.7, 14.2, BODY_END])
    r = pchip([(10.6, 0.42), (11.2, 0.5), (12.0, 0.535), (13.0, 0.54), (13.8, 0.52), (BODY_END, 0.485)])(s)
    skin = lathe_piece(s, r, NACELLE_Y, NACELLE_Z, 'nacelle_right', 40, chart='nacelle_right#skin')
    rings = kit.lathe(s, r, NACELLE_Y, NACELLE_Z, 40)
    return kit.solid([skin, cap(rings[0], 'nacelle_right'), cap(rings[-1], 'nacelle_right')], 'nacelle')


def nozzle(m, side):
    """A convergent-divergent nozzle: sixteen outer flaps, the divergent flaps inside, the
    afterburner liner and the flame holder deep in."""
    z0, y0 = side * NACELLE_Z, NACELLE_Y
    node = 'nozzle_right' if side > 0 else 'nozzle_left'
    s_out = np.linspace(BODY_END - 0.05, 15.3, 22)
    r_out = pchip([(BODY_END - 0.05, 0.483), (14.6, 0.48), (14.95, 0.462), (15.3, 0.432)])(s_out)

    def flaps(s, phi):                     # the outer flaps and the seals between them
        edge = np.clip((s - 14.62) / 0.6, 0, 1)
        return 1 + 0.014 * np.sign(np.cos(16 * phi)) * np.abs(np.cos(16 * phi)) ** 0.3 * edge

    outer = kit.lathe(s_out, r_out, y0, z0, 96, flaps)
    s_in = np.array([15.3, 15.12, 14.95, 14.8])
    r_in = np.array([0.408, 0.37, 0.335, 0.35])
    inner = kit.lathe(s_in, r_in, y0, z0, 96)
    s_liner = np.array([14.8, 14.55, 14.2, 13.95])
    liner = kit.lathe(s_liner, np.array([0.35, 0.385, 0.39, 0.39]), y0, z0, 96)
    # One closed solid: outside, the lip, the divergent flaps, the liner, the flame holder.
    ring_inner = np.concatenate([inner, liner[1:]])
    parts = kit.solid([kit.surface(outer, wrap=True), kit.surface(np.array([outer[-1], ring_inner[0]]), wrap=True),
                       kit.surface(ring_inner, wrap=True), kit.fan(outer[0]), kit.fan(ring_inner[-1])], 'nozzle')
    skin, lip, duct, front, holder = parts
    m.add(node, 'nozzle_outer', [skin, front])
    m.add(node, 'nozzle_inner', [lip, duct.where(duct.cells[:, 0] < len(inner) - 1)])
    m.add(node, 'engine_liner', duct.where(duct.cells[:, 0] >= len(inner) - 1))
    m.add(node, 'engine_dark', holder)
    # The flame holder's spokes and the centre body, dark against the liner.
    cone, _ = kit.body_of_revolution(np.array([13.97, 14.06, 14.18, 14.26]), np.array([0.16, 0.15, 0.09, 0.0]),
                                     y0, z0, 24, 'tail cone')
    m.add(node, 'engine_dark', cone)


# ---- details ---------------------------------------------------------------------------------------

def blade(s, foot, reach, z, chord, sweep, name, thick_ratio=0.09):
    sections = [(at(s + sweep * f, foot + reach * f, z), AFT, np.array([0.0, 0.0, 1.0]),
                 chord * (1 - 0.45 * f), thick_ratio) for f in np.linspace(0, 1, 3)]
    skin, root, tip, _ = kit.lifting_surface(sections, 10, name)
    return [skin, root, tip]


def details(body, m):
    # IRST ahead of the windscreen, to starboard; the gun's muzzle fairing on the port LERX.
    m.add('fuselage', 'irst_glass', kit.sphere(1.6, body.top(1.6, 0.2) - 0.015, 0.2, 0.082, 24, 'irst'))
    collar, _ = kit.body_of_revolution(np.array([1.5, 1.52, 1.68, 1.7]), np.array([0.0, 0.09, 0.09, 0.0]),
                                       body.top(1.6, 0.2) - 0.06, 0.2, 24, 'irst collar')
    m.add('fuselage', 'antenna', collar)
    # Blade antennas: two on the spine, two under the belly.
    for s, z, up, reach in ((9.2, 0.0, True, 0.22), (10.9, 0.0, True, 0.16), (6.3, 0.0, False, 0.2),
                            (11.6, 0.0, False, 0.15)):
        foot = body.top(s, z) - 0.02 if up else body.bottom(s, z) + 0.02
        m.add('antennas', 'antenna', blade(s, foot, reach if up else -reach, z, 0.3, 0.14, 'blade antenna'))
    # Navigation lights on the wingtips (the formation-light strips are paint, kf21_finish.py).
    tip_le = wing_le(WING_TIP_Z)
    for side, material in ((1, 'light_green'), (-1, 'light_red')):
        m.add('lights', material, kit.sphere(tip_le + 0.3, wing_y(WING_TIP_Z), side * WING_TIP_Z, 0.025, 12,
                                             'nav light'))


# ---- stores ----------------------------------------------------------------------------------------

def aam_long(m, node, s0, y0, z0):
    """A ramjet air-to-air missile semi-recessed under the belly: 3.65 m, 0.178 m across, the
    two air intakes under its rear half, four small tail fins."""
    nose = np.linspace(0, 1, 14)
    s = np.concatenate([s0 + 0.62 * nose, [s0 + 1.0, s0 + 2.3, s0 + 3.5, s0 + 3.65]])
    r = np.concatenate([0.089 * (1 - (1 - nose) ** 2) ** 0.62, [0.089, 0.089, 0.089, 0.078]])
    skin, (base,) = kit.body_of_revolution(s, r, y0, z0, 28, 'aam long')
    station = s[skin.cells[:, 0]]
    m.add(node, 'missile_dark', skin.where(station < s0 + 0.5))
    m.add(node, 'missile_grey', skin.where(station >= s0 + 0.5))
    m.add(node, 'nozzle_outer', base)
    for side in (1, -1):                   # the intakes: boxes faired into the lower body
        a = math.radians(-45 * side - 90)
        cy, cz = y0 + 0.085 * math.sin(a), z0 + 0.085 * math.cos(a)
        sections = [(at(s0 + 2.05 + 0.25 * f, cy - 0.01 * f, cz), AFT, np.array([0.0, 0.0, 1.0]),
                     1.3 - 0.25 * f, 0.07 / (1.3 - 0.25 * f) * 1.6) for f in np.linspace(0, 1, 3)]
        inlet_skin, inlet_root, inlet_tip, _ = kit.lifting_surface(sections, 10, 'aam long intake')
        m.add(node, 'missile_grey', [inlet_skin, inlet_root, inlet_tip])
    for angle in (45, 135, 225, 315):
        a = math.radians(angle)
        span = np.array([0.0, math.cos(a), math.sin(a)])
        thick = np.array([0.0, -math.sin(a), math.cos(a)])
        sections = [(at(s0 + 3.2 + 0.14 * f, y0, z0) + (0.08 + 0.1 * f) * span, AFT, thick, 0.4 - 0.2 * f,
                     0.012 / (0.4 - 0.2 * f)) for f in np.linspace(0, 1, 3)]
        fin_skin, fin_root, fin_tip, _ = kit.lifting_surface(sections, 8, 'aam long fin')
        m.add(node, 'missile_grey', [fin_skin, fin_root, fin_tip])


def aam_short(m, node, s0, y0, z0):
    """A short-range air-to-air missile on a wing pylon: 2.94 m, 0.127 m across, long thin strakes
    and four tail control fins."""
    nose = np.linspace(0, 1, 12)
    s = np.concatenate([s0 + 0.16 * nose, [s0 + 0.3, s0 + 1.2, s0 + 2.8, s0 + 2.94]])
    r = np.concatenate([0.0635 * np.sqrt(np.clip(1 - (1 - nose) ** 2, 0, 1)), [0.0635, 0.0635, 0.0635, 0.055]])
    skin, (base,) = kit.body_of_revolution(s, r, y0, z0, 24, 'aam short')
    station = s[skin.cells[:, 0]]
    m.add(node, 'seeker_glass', skin.where(station < s0 + 0.12))
    m.add(node, 'missile_white', skin.where(station >= s0 + 0.12))
    m.add(node, 'nozzle_outer', base)
    for angle in (45, 135, 225, 315):
        a = math.radians(angle)
        span = np.array([0.0, math.cos(a), math.sin(a)])
        thick = np.array([0.0, -math.sin(a), math.cos(a)])
        for start, root, tip, reach, sweep in ((s0 + 0.55, 1.35, 1.25, 0.05, 0.06), (s0 + 2.55, 0.32, 0.16, 0.13, 0.16)):
            sections = [(at(start + sweep * f, y0, z0) + (0.058 + reach * f) * span, AFT, thick,
                         root + (tip - root) * f, 0.016 / (root + (tip - root) * f)) for f in np.linspace(0, 1, 3)]
            fin_skin, fin_root, fin_tip, _ = kit.lifting_surface(sections, 8, 'aam short fin')
            m.add(node, 'missile_white', [fin_skin, fin_root, fin_tip])


PYLON_Z = 4.25


def stores(body, m):
    # Four semi-recessed long-range air-to-air missiles under the belly.
    for z in (-0.86, -0.3, 0.3, 0.86):
        aam_long(m, 'stores_belly', 7.55, body.bottom(9.0, z) - 0.05, z)
    # A pylon and rail with a short-range missile under each outer wing.
    for side in (1, -1):
        node = 'stores_right' if side > 0 else 'stores_left'
        z = PYLON_Z * side
        lower = wing_y(PYLON_Z) - 0.5 * 0.035 * (wing_te(PYLON_Z) - wing_le(PYLON_Z)) * 0.6
        sections = []
        for f in np.linspace(0, 1, 4):
            y = lower + 0.06 - (0.06 + 0.24) * f
            le = 10.45 + 0.25 * f
            sections.append((at(le, y, z), AFT, np.array([0.0, 0.0, 1.0]), 12.3 - le, 0.11 / (12.3 - le)))
        skin, root, tip, _ = kit.lifting_surface(sections, 14, 'pylon')
        rail = kit.box(at(12.2, lower - 0.36, z - 0.035), at(10.65, lower - 0.29, z + 0.035))
        m.add(node, 'pylon', [skin, root, tip] + rail)
        aam_short(m, node, 9.85, lower - 0.43, z)


# ---- assembly --------------------------------------------------------------------------------------

def both(m, node, parts, material_of):
    """A starboard part and its mirror image as <node>_right and <node>_left."""
    for suffix, side in (('_right', lambda p: p), ('_left', lambda p: p.mirrored())):
        for material, part in material_of(parts):
            m.add(node + suffix, material, side(part))


def build(materials):
    """The airframe as a Model whose textured parts are Pieces in material 'airframe'."""
    Piece.count = 0
    m = kit.Model('kf21_like', materials)
    body = Body()
    m.add('fuselage', 'airframe', fuselage(body))
    intake = intakes(body)
    m.add('intakes', 'airframe', intake + [p.mirrored() for p in intake])
    canopy(body, m)
    cockpit(body, m)
    wing_parts = wing()
    both(m, 'wing', wing_parts, lambda parts: [('airframe', p) for p in parts[:3]])
    fin_parts, fin_root_y = fin(body)
    both(m, 'fin', fin_parts, lambda parts: [('airframe', p) for p in parts[:3]])
    both(m, 'stabilator', stabilator(), lambda parts: [('airframe', p) for p in parts[:3]])
    tail = boom(fin_root_y) + nacelle()
    m.add('tail', 'airframe', tail + [p.mirrored() for p in tail])
    nozzle(m, 1)
    nozzle(m, -1)
    details(body, m)
    stores(body, m)
    return m, body
