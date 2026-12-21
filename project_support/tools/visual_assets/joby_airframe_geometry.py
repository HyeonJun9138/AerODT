"""Shapes of the Joby S4 display airframe, lofted from sections (2026-11-25).

The acquired model is a 12,840-triangle game mesh: slab wings and tail, can-shaped nacelles, paddle blades and
windows painted on. This module draws the same aircraft again on the same skeleton (rotor hubs, tilt hinges, cabin
envelope, wheel positions, all read off the acquired model) as smooth lofted surfaces:

- a fuselage of superellipse sections whose envelope is the acquired shell's, so the fitted cabin still sits inside;
- a gull wing and a V tail with real aerofoil sections, twist, and control surfaces that are their own closed bodies;
- nacelles, spinners and booms as bodies of revolution, and five-blade propellers with twist and drooped tips;
- a tricycle landing gear with faired legs.

Everything is in the flight file's scene frame: +X nose, +Y up, +Z starboard, `M` file units to the display metre.
It is a display model of a real manufacturer's aircraft from public pictures, not manufacturer geometry.
"""
from __future__ import annotations

import math

import numpy as np

from kp2a_propeller_blades import naca_section

M = 7.324883 / 13.9         # file units per display metre: the flight file's 7.3249 units across are drawn 13.9 m,
                            # a 10.7 m wing and a 6.4 m fuselage (2026-12-14; it was 7.352 units to 10.7 m across)
NOSE_X = 1.412
TAIL_X = -1.965

# ---- the skeleton, read off the acquired model (flight file scene units) --------------------------------------
HINGES = {1: (1.098, 1.200, -1.199), 2: (1.098, 1.200, 1.199), 3: (0.227, 1.163, -2.802), 4: (0.227, 1.163, 2.802),
          5: (-1.218, 1.352, -1.196), 6: (-1.218, 1.352, 1.196)}
HUB_ABOVE = {1: .225, 2: .225, 3: .465, 4: .465, 5: .451, 6: .451}      # blade plane above its hinge, rotors up
ROTOR_RADIUS = .874
MAIN_WHEEL = (-.148, .087, .5625)       # centre (mirrored), radius is the height
NOSE_WHEEL = (1.300, .083, 0.)
DOOR = (-.20, .34, .38, 1.10)           # x from, x to, y from, y to: the side hatch the cabin was cut for


def pchip(xs, ys, x):
    """Monotone cubic interpolation (Fritsch-Carlson); flat beyond the ends."""
    xs, ys = np.asarray(xs, float), np.asarray(ys, float)
    x = np.clip(np.asarray(x, float), xs[0], xs[-1])
    h, d = np.diff(xs), np.diff(ys) / np.diff(xs)
    m = np.zeros_like(ys)
    same = d[:-1] * d[1:] > 0
    w1, w2 = 2 * h[1:] + h[:-1], h[1:] + 2 * h[:-1]
    with np.errstate(divide="ignore", invalid="ignore"):
        m[1:-1] = np.where(same, (w1 + w2) / (w1 / d[:-1] + w2 / d[1:]), 0.)
    m[0], m[-1] = d[0], d[-1]
    k = np.clip(np.searchsorted(xs, x, side="right") - 1, 0, len(xs) - 2)
    t = (x - xs[k]) / h[k]
    return ((2 * t ** 3 - 3 * t ** 2 + 1) * ys[k] + (t ** 3 - 2 * t ** 2 + t) * h[k] * m[k]
            + (-2 * t ** 3 + 3 * t ** 2) * ys[k + 1] + (t ** 3 - t ** 2) * h[k] * m[k + 1])


def smooth_max(a, b, k):
    return .5 * (a + b + np.sqrt((a - b) ** 2 + k * k))


def smooth_min(a, b, k):
    return .5 * (a + b - np.sqrt((a - b) ** 2 + k * k))


def smoothstep(a, b, x):
    t = np.clip((np.asarray(x, float) - a) / (b - a), 0, 1)
    return t * t * (3 - 2 * t)


# ---- meshes ---------------------------------------------------------------------------------------------------
class Mesh:
    """Indexed triangles with their own normals and metric UVs."""

    def __init__(self, positions, normals, uv, faces):
        self.p = np.asarray(positions, float).reshape(-1, 3)
        self.n = np.asarray(normals, float).reshape(-1, 3)
        self.uv = np.asarray(uv, float).reshape(-1, 2)
        self.f = np.asarray(faces, int).reshape(-1, 3)

    @staticmethod
    def join(meshes):
        meshes = [m for m in meshes if m is not None and len(m.f)]
        if not meshes:
            return Mesh(np.zeros((0, 3)), np.zeros((0, 3)), np.zeros((0, 2)), np.zeros((0, 3), int))
        offsets = np.cumsum([0] + [len(m.p) for m in meshes[:-1]])
        return Mesh(np.vstack([m.p for m in meshes]), np.vstack([m.n for m in meshes]),
                    np.vstack([m.uv for m in meshes]), np.vstack([m.f + o for m, o in zip(meshes, offsets)]))

    def mirrored(self):
        """The same body on the other side of the aircraft (z -> -z), still facing outward."""
        s = np.array([1., 1., -1.])
        return Mesh(self.p * s, self.n * s, self.uv, self.f[:, ::-1])

    def moved(self, matrix):
        """Rigidly moved by a 4x4 matrix."""
        m = np.asarray(matrix, float)
        return Mesh(self.p @ m[:3, :3].T + m[:3, 3], self.n @ m[:3, :3].T, self.uv, self.f)

    def offset(self, distance):
        return Mesh(self.p + self.n * distance, self.n, self.uv, self.f)

    def inward(self):
        """The same surface seen from the other side."""
        return Mesh(self.p, -self.n, self.uv, self.f[:, ::-1])

    def compact(self):
        used = np.unique(self.f)
        remap = np.full(len(self.p), -1)
        remap[used] = np.arange(len(used))
        return Mesh(self.p[used], self.n[used], self.uv[used], remap[self.f])


def grid(points, outward=None, uv=None, closed_v=False):
    """A lofted surface from rows of points (rows x columns x 3) with smooth normals.

    `closed_v`: the last column repeats the first (a seam for the UVs), and normals are averaged across it.
    `outward`: a point the surface faces away from (default: each row's centroid).
    """
    P = np.asarray(points, float)
    rows, cols = P.shape[:2]
    du = np.gradient(P, axis=0)
    if closed_v:
        ring = P[:, :-1]
        dv = (np.roll(ring, -1, axis=1) - np.roll(ring, 1, axis=1)) / 2
        dv = np.concatenate((dv, dv[:, :1]), axis=1)
    else:
        dv = np.gradient(P, axis=1)
    N = np.cross(du, dv)
    length = np.linalg.norm(N, axis=2, keepdims=True)
    centre = P.mean(axis=1, keepdims=True) if outward is None else np.asarray(outward, float)
    if np.sum(N * (P - centre)) < 0:
        N = -N
    # a row drawn to a point has no normal of its own: it takes the direction the surface closes in
    for r in range(rows):
        bad = length[r, :, 0] < 1e-10
        if bad.any():
            near = N[1 if r == 0 else r - 1] if rows > 1 else N[r]
            axis = near.mean(axis=0)
            N[r, bad] = axis / max(np.linalg.norm(axis), 1e-12)
    N /= np.maximum(np.linalg.norm(N, axis=2, keepdims=True), 1e-12)
    if uv is None:
        u = np.zeros((rows, cols))
        u[1:] = np.cumsum(np.linalg.norm(np.diff(P, axis=0), axis=2).mean(axis=1))[:, None]
        v = np.zeros((rows, cols))
        v[:, 1:] = np.cumsum(np.linalg.norm(np.diff(P, axis=1), axis=2), axis=1)
        uv = np.dstack((u, v)) / M
    index = np.arange(rows * cols).reshape(rows, cols)
    a, b, c, d = index[:-1, :-1], index[1:, :-1], index[1:, 1:], index[:-1, 1:]
    faces = np.concatenate((np.stack((a, b, c), -1).reshape(-1, 3), np.stack((a, c, d), -1).reshape(-1, 3)))
    # drop the slivers of rows drawn to a point, then wind every face the way the normals look
    tri = P.reshape(-1, 3)[faces]
    cross = np.cross(tri[:, 1] - tri[:, 0], tri[:, 2] - tri[:, 0])
    faces, cross = faces[np.linalg.norm(cross, axis=1) > 1e-14], cross[np.linalg.norm(cross, axis=1) > 1e-14]
    if np.sum(cross * N.reshape(-1, 3)[faces].mean(axis=1)) < 0:
        faces = faces[:, ::-1]
    return Mesh(P.reshape(-1, 3), N.reshape(-1, 3), np.asarray(uv, float).reshape(-1, 2), faces)


def fan(points, normal, uv_scale=1 / M):
    """A flat cap over a closed outline, facing `normal`."""
    P = np.asarray(points, float)
    normal = np.asarray(normal, float) / np.linalg.norm(normal)
    centre = P.mean(axis=0)
    pts = np.vstack((centre, P))
    k = len(P)
    faces = np.array([(0, 1 + i, 1 + (i + 1) % k) for i in range(k)])
    tri = pts[faces]
    if np.sum(np.cross(tri[:, 1] - tri[:, 0], tri[:, 2] - tri[:, 0]) @ normal) < 0:
        faces = faces[:, ::-1]
    a = np.cross(normal, [0, 1, 0] if abs(normal[1]) < .9 else [1, 0, 0])
    a /= np.linalg.norm(a)
    b = np.cross(normal, a)
    uv = np.column_stack((pts @ a, pts @ b)) * uv_scale
    return Mesh(pts, np.tile(normal, (len(pts), 1)), uv, faces)


def split(mesh, field):
    """Cut a mesh along field = 0. Returns (the part where the field is negative, the part where it is positive)."""
    f = np.asarray(field, float)
    sign = f[mesh.f] < 0
    count = sign.sum(axis=1)
    parts = []
    for want_inside in (True, False):
        whole = mesh.f[count == (3 if want_inside else 0)]
        P, N, UV, F = [mesh.p], [mesh.n], [mesh.uv], [whole]
        extra_p, extra_n, extra_uv, extra_f = [], [], [], []
        base = len(mesh.p)
        for tri in mesh.f[(count > 0) & (count < 3)]:
            keep = (f[tri] < 0) == want_inside
            poly = []
            for i in range(3):
                a, b = tri[i], tri[(i + 1) % 3]
                if keep[i]:
                    poly.append(a)
                if keep[i] != keep[(i + 1) % 3]:
                    t = f[a] / (f[a] - f[b])
                    n = mesh.n[a] + t * (mesh.n[b] - mesh.n[a])
                    extra_p.append(mesh.p[a] + t * (mesh.p[b] - mesh.p[a]))
                    extra_n.append(n / max(np.linalg.norm(n), 1e-12))
                    extra_uv.append(mesh.uv[a] + t * (mesh.uv[b] - mesh.uv[a]))
                    poly.append(base + len(extra_p) - 1)
            for i in range(1, len(poly) - 1):
                extra_f.append((poly[0], poly[i], poly[i + 1]))
        if extra_p:
            P.append(np.asarray(extra_p)); N.append(np.asarray(extra_n)); UV.append(np.asarray(extra_uv))
            F.append(np.asarray(extra_f, int))
        parts.append(Mesh(np.vstack(P), np.vstack(N), np.vstack(UV), np.vstack(F)).compact())
    return parts[0], parts[1]


def revolve(profile, origin, axis, segments=48, reference=None):
    """A body of revolution. `profile`: (distance along the axis, radius) pairs from one end to the other."""
    profile = np.asarray(profile, float)
    origin, axis = np.asarray(origin, float), np.asarray(axis, float) / np.linalg.norm(axis)
    side = np.cross(axis, [0, 0, 1] if abs(axis[2]) < .9 else [1, 0, 0]) if reference is None else np.asarray(reference, float)
    side = side - axis * (side @ axis)
    side /= np.linalg.norm(side)
    other = np.cross(axis, side)
    angle = np.linspace(0, 2 * math.pi, segments + 1)
    ring = np.outer(np.cos(angle), side) + np.outer(np.sin(angle), other)
    P = origin + profile[:, 0, None, None] * axis + profile[:, 1, None, None] * ring[None]
    P[:, -1] = P[:, 0]
    along = np.concatenate(([0], np.cumsum(np.hypot(*np.diff(profile, axis=0).T))))
    uv = np.dstack((np.repeat(along[:, None], segments + 1, 1),
                    np.repeat(angle[None] * max(profile[:, 1].max(), 1e-6), len(profile), 0))) / M
    # normals from the profile itself, so a pointed end is a point and not a crease
    tangent = np.gradient(profile, axis=0)
    tangent /= np.maximum(np.linalg.norm(tangent, axis=1, keepdims=True), 1e-12)
    N = (tangent[:, 0, None, None] * ring[None] - tangent[:, 1, None, None] * axis)
    mesh = grid(P, outward=origin + axis * profile[:, 0].mean(), uv=uv, closed_v=True)
    N = N.reshape(-1, 3)
    N /= np.maximum(np.linalg.norm(N, axis=1, keepdims=True), 1e-12)
    if np.sum(N * mesh.n) < 0:
        N = -N
    return Mesh(mesh.p, N, mesh.uv, mesh.f)


def arc(profile_from, profile_to, count, bulge=1.0):
    """Quarter-ellipse profile points between two (along, radius) ends: leaves the first end along the axis' normal."""
    a0, r0 = profile_from
    a1, r1 = profile_to
    t = np.linspace(0, math.pi / 2, count)
    return np.column_stack((a0 + (a1 - a0) * (1 - np.cos(t)) ** bulge, r0 + (r1 - r0) * np.sin(t)))


# ---- fuselage -------------------------------------------------------------------------------------------------
# station tables (x descending from the nose): bottom line, top line, half width, height of the widest point,
# superellipse exponent. The cabin stations follow the acquired shell, which the fitted interior was cut to; from
# x = -0.05 aft the belly is kept low to x = -0.55 before it sweeps up to the tail (2026-12-14: at the true size the
# second passenger row stands there, and the acquired belly rose under its seats).
_FUS = np.array([
    # x      bottom  top     half-w  widest  n
    (1.412, .520, .520, .000, .520, 2.0),
    (1.390, .479, .566, .088, .523, 2.0),
    (1.350, .449, .611, .138, .529, 2.1),
    (1.250, .406, .697, .204, .544, 2.6),
    (1.150, .379, .765, .246, .557, 3.0),
    (1.050, .353, .825, .274, .571, 3.1),
    (.950, .336, .880, .300, .590, 3.2),
    (.850, .323, .927, .323, .606, 3.3),
    (.750, .311, .969, .344, .620, 3.4),
    (.650, .303, 1.005, .361, .632, 3.5),
    (.550, .297, 1.036, .376, .648, 3.6),
    (.450, .295, 1.062, .389, .664, 3.8),
    (.350, .296, 1.086, .399, .680, 3.9),
    (.250, .299, 1.114, .406, .692, 4.0),
    (.150, .304, 1.133, .409, .700, 4.0),
    (.050, .312, 1.140, .409, .709, 4.0),
    (-.050, .320, 1.137, .407, .716, 4.0),
    (-.150, .326, 1.128, .403, .722, 4.0),
    (-.250, .331, 1.115, .400, .728, 4.0),
    (-.350, .334, 1.099, .395, .734, 3.8),
    (-.450, .340, 1.083, .388, .740, 3.5),
    (-.550, .352, 1.067, .376, .746, 3.2),
    (-.650, .384, 1.051, .351, .752, 2.8),
    (-.750, .432, 1.034, .324, .758, 2.6),
    (-.850, .484, 1.017, .298, .764, 2.45),
    (-.950, .527, .999, .276, .772, 2.3),
    (-1.050, .568, .982, .254, .780, 2.2),
    (-1.250, .638, .952, .208, .796, 2.1),
    (-1.450, .700, .926, .164, .812, 2.05),
    (-1.650, .756, .905, .122, .830, 2.0),
    (-1.850, .808, .890, .082, .848, 2.0),
    (-1.940, .836, .880, .050, .858, 2.0),
    (-1.965, .858, .858, .000, .858, 2.0),
])[::-1]
_FUS_S = np.sqrt(np.maximum(NOSE_X - _FUS[:, 0], 0))[::-1]      # ascending from the nose: sqrt opens the blunt nose


def fuselage_section(x):
    """bottom, top, half width, widest height, exponent at station x (arrays)."""
    s = np.sqrt(np.maximum(NOSE_X - np.asarray(x, float), 0))
    table = _FUS[::-1]
    return tuple(pchip(_FUS_S, table[:, k], s) for k in range(1, 6))


def fuselage_inside(points, margin=0.):
    """Signed clearance of points inside the fuselage skin: positive is that far inside (approximate, per section)."""
    p = np.asarray(points, float)
    yb, yt, hw, yw, n = fuselage_section(p[:, 0])
    half = np.where(p[:, 1] >= yw, yt - yw, yw - yb)
    v = np.clip(np.abs(p[:, 1] - yw) / np.maximum(half, 1e-9), 0, 1)
    limit = hw * (1 - v ** n) ** (1 / n)
    beyond = (np.abs(p[:, 1] - yw) > half) | (p[:, 0] > NOSE_X) | (p[:, 0] < TAIL_X)
    return np.where(beyond, -1., limit - np.abs(p[:, 2])) - margin


def fuselage_pull_inside(points, margin=.004):
    """Points of the fitted interior that reach the skin (or pass it) drawn back inside it, toward the section's
    widest point. Returns (points, how many moved). Points beyond the nose or tail are left alone."""
    p = np.array(points, float)
    yb, yt, hw, yw, n = fuselage_section(p[:, 0])
    ok = (hw > margin * 3) & (p[:, 0] < NOSE_X) & (p[:, 0] > TAIL_X)
    half = np.where(p[:, 1] >= yw, yt - yw, yw - yb)
    a = np.abs(p[:, 2]) / np.maximum(hw - margin, 1e-9)
    b = np.abs(p[:, 1] - yw) / np.maximum(half - margin, 1e-9)
    reach = (a ** n + b ** n) ** (1 / n)
    move = ok & (reach > 1)
    scale = 1 / reach[move]
    p[move, 2] *= scale
    p[move, 1] = yw[move] + (p[move, 1] - yw[move]) * scale
    return p, int(move.sum())


def fuselage(stations=150, around=104):
    """The fuselage skin: rows nose to tail, columns from the keel up the starboard side over the top and back."""
    s = np.linspace(0, math.sqrt(NOSE_X - TAIL_X), stations)
    x = NOSE_X - s ** 2
    yb, yt, hw, yw, n = fuselage_section(x)
    half = around // 2
    a = np.linspace(-math.pi / 2, math.pi / 2, 721)
    rows = []
    for i in range(stations):
        c, sn = np.abs(np.cos(a)) ** (2 / n[i]), np.sign(np.sin(a)) * np.abs(np.sin(a)) ** (2 / n[i])
        z = hw[i] * c
        y = yw[i] + np.where(sn >= 0, yt[i] - yw[i], yw[i] - yb[i]) * sn
        length = np.concatenate(([0], np.cumsum(np.hypot(np.diff(z), np.diff(y)))))
        if length[-1] < 1e-9:
            zs, ys = np.zeros(half + 1), np.full(half + 1, y[0])
        else:
            want = np.linspace(0, length[-1], half + 1)
            zs, ys = np.interp(want, length, z), np.interp(want, length, y)
        zs[0] = zs[-1] = 0
        star = np.column_stack((np.full(half + 1, x[i]), ys, zs))
        port = star[::-1][1:] * [1, 1, -1]
        rows.append(np.vstack((star, port)))
    P = np.asarray(rows)
    P[:, -1] = P[:, 0]
    mesh = grid(P, closed_v=True)
    # the two ends close to a point: face them along the axis
    mesh.n[:around + 1] = [1, 0, 0]
    mesh.n[-(around + 1):] = [-1, 0, 0]
    return mesh


# glazing: one dark canopy band (windscreen wrapped over the nose, then a door window and a rear quarter window)
SILL = ((-.66, .800), (-.52, .668), (-.34, .606), (0., .580), (.40, .562), (.70, .545), (1.00, .522), (1.20, .505), (1.36, .500))
LID = ((-.66, .800), (-.52, .884), (-.34, .950), (0., .985), (.30, .990), (.44, .998), (.50, 1.03), (.56, 1.30), (1.40, 1.30))
CANOPY_FRONT = 1.225
WINDOW_INSET = .020          # black border between the band's edge and the glass
PILLAR_A = (.300, .405)      # between the door window and the windscreen's side
PILLAR_B = (-.250, -.155)    # between the rear quarter window and the door window


def canopy_field(p):
    """Negative inside the dark canopy band."""
    x, y = p[:, 0], p[:, 1]
    sill = pchip(*zip(*SILL), x)
    lid = pchip(*zip(*LID), x)
    f = smooth_max(sill - y, y - lid, .012)
    f = smooth_max(f, x - CANOPY_FRONT + .10 * (y - .60), .11)      # the front edge leans back up the nose
    return smooth_max(f, -.645 - x, .02)


def glass_field(p):
    """Negative on the glass itself: the band less its border and its two pillars."""
    x = p[:, 0]
    inner = canopy_field(p) + WINDOW_INSET
    rear = smooth_max(inner, x - PILLAR_B[0], .02)
    door = smooth_max(smooth_max(inner, PILLAR_B[1] - x, .02), x - PILLAR_A[0], .02)
    screen = smooth_max(inner, PILLAR_A[1] - x, .02)
    return np.minimum(np.minimum(rear, door), screen)


BELLY = ((-1.965, .850), (-1.60, .812), (-1.20, .722), (-.80, .604), (-.45, .520), (-.10, .478), (.40, .458), (.90, .446), (1.25, .462), (1.412, .505))


def belly_field(p):
    """Negative below the paint line (the graphite lower surface)."""
    return p[:, 1] - pchip(*zip(*BELLY), p[:, 0])


def door_field(p, side, gap=0.):
    """Negative on the side hatch of one side (+1 starboard, -1 port)."""
    x0, x1, y0, y1 = DOOR
    f = np.maximum(np.abs(p[:, 0] - (x0 + x1) / 2) - (x1 - x0) / 2, np.abs(p[:, 1] - (y0 + y1) / 2) - (y1 - y0) / 2)
    return np.maximum(f + gap, -p[:, 2] * side + .05)


def skin_z(x, y):
    """Half width of the fuselage skin at station x and height y."""
    yb, yt, hw, yw, n = fuselage_section(x)
    half = np.where(y >= yw, yt - yw, yw - yb)
    v = np.clip(np.abs(y - yw) / np.maximum(half, 1e-9), 0, 1)
    return hw * (1 - v ** n) ** (1 / n)


def door_frame(side, grow, depth, floor=.262, count=96):
    """A band from the skin inward along the hatch's outline (`grow` widens the outline): the jamb of the opening,
    or the edge of the door. Faces the middle of the hatch; use .inward() for a door's edge."""
    x0, x1, y0, y1 = DOOR
    x0, x1, y0, y1 = x0 - grow, x1 + grow, y0 - grow, y1 + grow
    per = count // 4
    t = np.linspace(0, 1, per, endpoint=False)
    xs = np.concatenate((x0 + (x1 - x0) * t, np.full(per, x1), x1 - (x1 - x0) * t, np.full(per, x0)))
    ys = np.concatenate((np.full(per, y0), y0 + (y1 - y0) * t, np.full(per, y1), y1 - (y1 - y0) * t))
    xs, ys = np.append(xs, xs[0]), np.append(ys, ys[0])
    outer = skin_z(xs, ys)
    inner = np.maximum(outer - depth, np.minimum(floor, outer))
    rings = np.stack([np.column_stack((xs, ys, side * (outer + (inner - outer) * k))) for k in np.linspace(0, 1, 4)])
    band = grid(rings, outward=[(x0 + x1) / 2, (y0 + y1) / 2, side * .33], closed_v=True)
    # four flat faces: every normal looks across the opening, not along the skin
    centre = np.array([(x0 + x1) / 2, (y0 + y1) / 2])
    away = band.p[:, :2] - centre
    flat = np.where(np.abs(away[:, :1]) / (x1 - x0) > np.abs(away[:, 1:]) / (y1 - y0),
                    np.column_stack((np.sign(away[:, 0]), np.zeros(len(away)))), np.column_stack((np.zeros(len(away)), np.sign(away[:, 1]))))
    normals = np.column_stack((-flat, np.zeros(len(flat))))
    faces = band.f
    tri = band.p[faces]
    wrong = np.sum(np.cross(tri[:, 1] - tri[:, 0], tri[:, 2] - tri[:, 0]) * normals[faces].mean(axis=1), axis=1) < 0
    faces = np.where(wrong[:, None], faces[:, ::-1], faces)
    return Mesh(band.p, normals, band.uv, faces)


# ---- lifting surfaces -----------------------------------------------------------------------------------------
def aerofoil(camber, thickness, count=41):
    """Closed section, x/c from 0 (LE) to 1 (TE): upper TE -> LE, then lower LE -> TE. Blunt TE closed."""
    return naca_section(camber, thickness, count)


def section_points(foil, le, chord, twist_deg, normal_up, chord_dir, pivot=.25):
    """Place a section: `le` leading-edge point, `chord_dir` unit vector LE -> TE, `normal_up` unit thickness axis."""
    t = math.radians(twist_deg)
    c, s = math.cos(t), math.sin(t)
    x = (foil[:, 0] - pivot) * chord
    y = foil[:, 1] * chord
    along = x * c + y * s          # nose-up twist about the pivot
    up = -x * s + y * c
    origin = np.asarray(le, float) + pivot * chord * np.asarray(chord_dir, float)
    return origin + np.outer(along, chord_dir) + np.outer(up, normal_up)


class Wing:
    """The gull wing (starboard half; mirror it for port)."""
    ROOT, TIP = 0., 2.700
    FLAP_FROM = .70                      # control surfaces start at this fraction of the chord
    SURFACES = ((.47, 1.165), (1.215, 2.045), (2.095, 2.600))   # inner, middle, outer spans (starboard: 5, 6, 4)

    @staticmethod
    def le(z):
        return .297 + .0525 * z

    @staticmethod
    def te(z):
        return -.420 + .1675 * z

    @staticmethod
    def height(z):
        z = np.maximum(np.asarray(z, float), .33)
        return smooth_min(1.103 + .090 * (z - .40), 1.175 - .0161 * (z - 1.2), .03)

    @staticmethod
    def twist(z):
        return 2.5 - 2.0 * np.clip(z / 2.7, 0, 1)

    @staticmethod
    def thickness(z):
        return .150 - .030 * np.clip(z / 2.7, 0, 1)

    @classmethod
    def frame(cls, z):
        """Leading edge point, chord, unit chord direction, unit thickness direction at span station z."""
        dz = 1e-3
        dy = float(cls.height(z + dz) - cls.height(z - dz)) / (2 * dz)
        span = np.array([0, dy, 1.]) / math.hypot(dy, 1)
        chord_dir = np.array([-1., 0, 0])
        up = np.cross(span, chord_dir)
        up = up / np.linalg.norm(up) * (1 if np.cross(span, chord_dir)[1] > 0 else -1)
        chord = cls.le(z) - cls.te(z)
        return np.array([cls.le(z), float(cls.height(z)), z]), chord, chord_dir, up, span

    @classmethod
    def station(cls, z, part="full", count=41):
        """Section outline at z. part: 'full', 'main' (cut at the flap line and walled) or 'flap'."""
        le, chord, chord_dir, up, _ = cls.frame(z)
        shrink = 1.0
        if z > cls.TIP - .06:           # rounded tip
            t = (z - (cls.TIP - .06)) / .06
            shrink = max(math.sqrt(max(1 - t * t, 0)), .08)
        foil = aerofoil(.030, float(cls.thickness(z)), count)
        if shrink < 1:
            foil = foil * [1, shrink]
            le = le + chord_dir * chord * (1 - shrink) * .35
            chord = chord * shrink
        if part != "full":
            foil = cut_section(foil, cls.FLAP_FROM, part, count)
        return section_points(foil, le, chord, float(cls.twist(z)), up, chord_dir)

    @classmethod
    def hinge(cls, z):
        """A point on the control surfaces' hinge line at span station z (mid-thickness at the flap line)."""
        le, chord, chord_dir, up, _ = cls.frame(z)
        foil = aerofoil(.030, float(cls.thickness(z)), 41)
        upper, lower = _surface_at(foil, cls.FLAP_FROM + .035)
        local = np.array([[cls.FLAP_FROM + .035, (upper + lower) / 2]])
        return section_points(local, le, chord, float(cls.twist(z)), up, chord_dir)[0]


def _surface_at(foil, xc):
    """Upper and lower surface heights of a closed section at chord fraction xc."""
    half = len(foil) // 2
    upper, lower = foil[:half + 1][::-1], foil[half:]
    return float(np.interp(xc, upper[:, 0], upper[:, 1])), float(np.interp(xc, lower[:, 0], lower[:, 1]))


def cut_section(foil, at, part, count):
    """The fixed part ahead of `at` closed by a concave cove wall, or the moving part behind it with a round nose."""
    half = len(foil) // 2
    upper, lower = foil[:half + 1][::-1], foil[half:]          # both LE -> TE
    yu, yl = _surface_at(foil, at)
    if part == "main":
        xs = at * np.sin(np.linspace(0, math.pi / 2, count)) ** 1.6          # clustered at the leading edge
        up = np.column_stack((xs, np.interp(xs, upper[:, 0], upper[:, 1])))[::-1]     # cut -> LE on top
        low = np.column_stack((xs, np.interp(xs, lower[:, 0], lower[:, 1])))[1:]      # LE -> cut below
        # the cove: a shallow arc from the lower lip up to the upper lip, hollowed forward
        t = np.linspace(0, 1, 9)[1:-1]
        wall = np.column_stack((at - .012 * np.sin(math.pi * t), yl + (yu - yl) * t))
        return np.vstack((up, low, wall, up[:1]))
    gap = .010
    start = at + gap
    radius = (yu - yl) / 2 * .98
    xs = start + radius + (1 - start - radius) * np.linspace(0, 1, count - 8) ** 1.25
    yu2 = np.interp(xs, upper[:, 0], upper[:, 1])
    yl2 = np.interp(xs, lower[:, 0], lower[:, 1])
    mid = (yu + yl) / 2
    theta = np.linspace(math.pi / 2, 3 * math.pi / 2, 11)[1:-1]
    nose = np.column_stack((start + radius + radius * np.cos(theta), mid + (yu2[0] - yl2[0]) / 2 * np.sin(theta)))
    up = np.column_stack((xs, yu2))[::-1]                      # TE -> front on top
    low = np.column_stack((xs, yl2))                           # front -> TE below
    return np.vstack((up, nose, low, up[:1]))


def loft(sections, outward=None):
    """Sections (each a closed outline whose last point repeats its first) into a skin."""
    return grid(np.asarray(sections), outward=outward, closed_v=True)


def cap(section, normal):
    return fan(np.asarray(section)[:-1], normal)


def wing_half(step=.05, count=29):
    """Starboard wing: {'skin': Mesh, 'surfaces': [(span from, span to, Mesh, hinge point, hinge axis)]}."""
    W = Wing
    skins, surfaces = [], []
    cuts = [W.ROOT] + [z for pair in W.SURFACES for z in pair] + [W.TIP]
    kinds = ["full"]
    for _ in W.SURFACES:
        kinds += ["main", "full"]
    for (z0, z1), kind in zip(zip(cuts[:-1], cuts[1:]), kinds):
        rows = max(int((z1 - z0) / step), 3) + 1
        zs = np.linspace(z0, z1, rows)
        if z1 == W.TIP:
            zs = np.concatenate((np.linspace(z0, W.TIP - .06, 4)[:-1], W.TIP - .06 + .06 * np.sin(np.linspace(0, math.pi / 2, 8))))
        skins.append(loft([W.station(z, kind, count) for z in zs]))
        if kind == "main":
            # ribs closing the full sections either side of the flap bay
            for z, n in ((z0, 1), (z1, -1)):
                skins.append(fan(_aft_outline(W, z), [0, 0, n]))
            flap = [W.station(z, "flap", count) for z in np.linspace(z0 + .006, z1 - .006, rows)]
            body = Mesh.join([loft(flap), cap(flap[0], [0, 0, -1]), cap(flap[-1], [0, 0, 1])])
            a, b = W.hinge(z0), W.hinge(z1)
            surfaces.append((z0, z1, body, (a + b) / 2, (b - a) / np.linalg.norm(b - a)))
    return {"skin": Mesh.join(skins), "surfaces": surfaces}


def _aft_outline(W, z):
    """Outline of a full section behind the flap line (to wall the end of a flap bay)."""
    le, chord, chord_dir, up, _ = W.frame(z)
    foil = aerofoil(.030, float(W.thickness(z)), 41)
    half = len(foil) // 2
    upper, lower = foil[:half + 1][::-1], foil[half:]
    xs = np.linspace(W.FLAP_FROM - .012, 1, 14)
    outline = np.vstack((np.column_stack((xs, np.interp(xs, upper[:, 0], upper[:, 1])))[::-1],
                         np.column_stack((xs, np.interp(xs, lower[:, 0], lower[:, 1])))))
    return section_points(outline, le, chord, float(W.twist(z)), up, chord_dir)


class Tail:
    """One side of the V tail (starboard), from the boom to the tail rotor's hinge."""
    ROOT = np.array([-1.365, .905, .070])        # leading edge at the boom
    TIP = np.array([-1.075, 1.345, 1.105])       # leading edge at the hinge fairing
    ROOT_CHORD, TIP_CHORD = .50, .330
    FLAP_FROM = .66
    SURFACE = (.10, .90)                          # ruddervator span as a fraction of the panel

    @classmethod
    def frame(cls, t):
        le = cls.ROOT + (cls.TIP - cls.ROOT) * t
        chord = cls.ROOT_CHORD + (cls.TIP_CHORD - cls.ROOT_CHORD) * t
        span = (cls.TIP - cls.ROOT) / np.linalg.norm(cls.TIP - cls.ROOT)
        chord_dir = np.array([-1., 0, 0])
        up = np.cross(span, chord_dir)
        up /= np.linalg.norm(up)
        if up[1] < 0:
            up = -up
        return le, chord, chord_dir, up, span

    @classmethod
    def station(cls, t, part="full", count=33):
        le, chord, chord_dir, up, _ = cls.frame(t)
        foil = aerofoil(0., .115 - .02 * t, count)
        if part != "full":
            foil = cut_section(foil, cls.FLAP_FROM, part, count)
        return section_points(foil, le, chord, 0., up, chord_dir)

    @classmethod
    def hinge(cls, t):
        le, chord, chord_dir, up, _ = cls.frame(t)
        return section_points(np.array([[cls.FLAP_FROM + .035, 0.]]), le, chord, 0., up, chord_dir)[0]


def tail_half(step=.06, count=25):
    T = Tail
    a, b = T.SURFACE
    skins = []
    surface = None
    for (t0, t1), kind in (((-.12, a), "full"), ((a, b), "main"), ((b, 1.0), "full")):
        ts = np.linspace(t0, t1, max(int((t1 - t0) / step), 3) + 1)
        skins.append(loft([T.station(t, kind, count) for t in ts]))
        if kind == "main":
            _, _, _, _, span = T.frame(0)
            for t, n in ((t0, 1), (t1, -1)):
                skins.append(fan(_tail_aft_outline(T, t), span * n))
            flap = [T.station(t, "flap", count) for t in np.linspace(t0 + .008, t1 - .008, len(ts))]
            body = Mesh.join([loft(flap), cap(flap[0], -span), cap(flap[-1], span)])
            p, q = T.hinge(t0), T.hinge(t1)
            surface = (body, (p + q) / 2, (q - p) / np.linalg.norm(q - p))
    skins.append(cap(T.station(1.0, "full", count), T.frame(1.0)[4]))
    return {"skin": Mesh.join(skins), "surface": surface}


def _tail_aft_outline(T, t):
    le, chord, chord_dir, up, _ = T.frame(t)
    foil = aerofoil(0., .115 - .02 * t, 33)
    half = len(foil) // 2
    upper, lower = foil[:half + 1][::-1], foil[half:]
    xs = np.linspace(T.FLAP_FROM - .012, 1, 12)
    outline = np.vstack((np.column_stack((xs, np.interp(xs, upper[:, 0], upper[:, 1])))[::-1],
                         np.column_stack((xs, np.interp(xs, lower[:, 0], lower[:, 1])))))
    return section_points(outline, le, chord, 0., up, chord_dir)


# ---- nacelles, booms, propellers ------------------------------------------------------------------------------
SPINNER_BASE = .065          # the spinner starts this far below the blade plane
SPINNER_RADIUS = .088


def spinner_profile(hub):
    """(along the shaft from the hinge, radius): the turning cone over the motor, around the blade plane `hub`."""
    base = hub - SPINNER_BASE
    return np.array([(base, .0905), (base + .012, .0915), (hub - .02, .0895), (hub, SPINNER_RADIUS),
                     (hub + .035, .0805), (hub + .070, .0680), (hub + .100, .0535), (hub + .125, .0385),
                     (hub + .143, .0245), (hub + .154, .0125), (hub + .158, .0)])


def pod_profile(hub):
    """A tilting pod (wing tip, tail): pointed tail below the hinge, widest about the hinge, collar under the spinner."""
    base = hub - SPINNER_BASE
    low = -.390
    table = ((low, 0.), (low + .012, .012), (low + .05, .030), (low + .12, .058), (low + .20, .083), (-.10, .103), (0., .113),
             (.10, .112), (base - .12, .104), (base - .03, .0955), (base - .006, .0935), (base - .004, .090))
    ys = np.array([p[0] for p in table])
    dense = np.linspace(low, base - .006, 26)
    return np.vstack((np.column_stack((dense, pchip(ys[:-1], [p[1] for p in table[:-1]], dense))), [table[-1]]))


def head_profile(hub):
    """The tilting head on an inboard boom: a ball about the hinge, a short motor, collar under the spinner."""
    base = hub - SPINNER_BASE
    ball = .076
    t = np.linspace(-math.pi / 2, 0, 10)
    sphere = np.column_stack((ball * np.sin(t), ball * np.cos(t)))
    ys = np.linspace(0, base - .006, 10)[1:]
    flare = np.column_stack((ys, pchip([0, base * .45, base - .03, base - .006], [ball, .086, .0945, .0935], ys)))
    return np.vstack((sphere, flare, [(base - .004, .090)]))


def boom(side, rows=30, segments=28):
    """Fixed inboard boom (starboard for side=+1): from under the wing forward to the hinge ball."""
    hx, hy, hz = HINGES[2]
    xs = np.linspace(-.22, hx, rows)
    y = hy - .085 * (1 - smoothstep(-.22, .66, xs))
    r = pchip([-.22, -.15, 0., .25, .55, .85, hx], [0., .016, .038, .054, .062, .0645, .063], xs)
    angle = np.linspace(0, 2 * math.pi, segments + 1)
    P = np.stack([np.column_stack((np.full(segments + 1, x), yy + rr * np.cos(angle), hz + rr * np.sin(angle)))
                  for x, yy, rr in zip(xs, y, r)])
    P[:, -1] = P[:, 0]
    body = grid(P, closed_v=True)
    body.n[:segments + 1] = [-1, 0, 0]
    return body if side > 0 else body.mirrored()


def blade(turn, azimuth, radius=ROTOR_RADIUS, stations=30, chord_points=17):
    """One propeller blade about the origin, shaft +Y: wide, twisted, with the tip swept back and drooped."""
    span = np.concatenate((np.linspace(.085, .26, 6)[:-1], .26 + .74 * np.sin(np.linspace(0, math.pi / 2, stations - 5)) ** .85))
    span[-1] = 1.0
    radial = np.array([math.cos(azimuth), 0., math.sin(azimuth)])
    up = np.array([0., 1., 0.])
    motion = turn * np.cross(up, radial)
    chord_table = ((.085, .050), (.16, .058), (.26, .100), (.42, .132), (.62, .136), (.80, .118), (.92, .088), (.975, .056), (1.0, .020))
    rows = []
    for x in span:
        chord = float(pchip(*zip(*chord_table), x)) * radius
        pitch = math.radians(math.degrees(math.atan2(.085, max(x, .08))) + 7.0)
        thick = float(np.interp(x, [.26, .7, 1.], [.17, .105, .08]))
        foil = naca_section(float(np.interp(x, [.26, 1.], [.04, .02])), thick, chord_points)
        if x < .26:                       # round cuff into the spinner
            w = smoothstep(.13, .26, x)
            a = np.linspace(0, 2 * math.pi, len(foil))
            circle = np.column_stack((.30 + .5 * .56 * np.cos(a), .5 * .56 * np.sin(a)))
            foil = (1 - w) * circle + w * foil
        sweep = -.060 * radius * smoothstep(.55, 1.0, x) ** 2          # tip swept back
        droop = -.034 * radius * smoothstep(.84, 1.0, x) ** 1.5        # and bent toward the nacelle
        chordwise = math.cos(pitch) * motion + math.sin(pitch) * up
        normal = -math.sin(pitch) * motion + math.cos(pitch) * up
        centre = radial * x * radius + motion * sweep + up * droop
        rows.append(centre + np.outer((.30 - foil[:, 0]) * chord, chordwise) + np.outer(foil[:, 1] * chord, normal))
    P = np.asarray(rows)
    P[:, -1] = P[:, 0]
    arc_len = np.concatenate((np.zeros((len(span), 1)), np.cumsum(np.linalg.norm(np.diff(P, axis=1), axis=2), axis=1)), axis=1)
    uv = np.dstack((np.repeat(span[:, None], P.shape[1], 1), arc_len / radius))     # u: radius 0..1 (tip band), v: around
    skin = grid(P, uv=uv, closed_v=True)
    tip = fan(P[-1, :-1], radial)
    tip.uv[:] = (1.0, 0.)
    return Mesh.join([skin, tip])


def propeller(turn, blades=5, phase=0., stations=20, chord_points=9):
    return Mesh.join([blade(turn, phase + 2 * math.pi * k / blades, stations=stations, chord_points=chord_points)
                      for k in range(blades)])


# ---- landing gear ---------------------------------------------------------------------------------------------
def wheel(centre, radius, width, axis=(0, 0, 1), segments=36):
    """Tyre and rim about `axis`: returns (tyre, rim)."""
    centre, axis = np.asarray(centre, float), np.asarray(axis, float)
    segments += segments % 2          # a vertex straight down, so the tyre stands on the ground at any detail
    w = width / 2
    t = np.linspace(-math.pi / 2, math.pi / 2, 15)
    crown = np.column_stack((w * .92 * np.sin(t), radius - (1 - np.cos(t)) * w * .55))        # tread to shoulders
    wall_in = [(-w * .96, radius * .80), (-w * .86, radius * .64), (-w * .70, radius * .60)]
    wall_out = [(w * .70, radius * .60), (w * .86, radius * .64), (w * .96, radius * .80)]
    tyre = revolve(np.vstack((wall_in, crown, wall_out)), centre, axis, segments)
    rim_profile = [(-w * .70, radius * .60), (-w * .62, radius * .56), (-w * .58, radius * .30), (-w * .78, radius * .16),
                   (-w * .80, 0.)]
    rim = Mesh.join([revolve(rim_profile, centre, axis, segments),
                     revolve([(-a, r) for a, r in rim_profile][::-1], centre, axis, segments)])
    return tyre, rim


def tube(points, radii, segments=18, section=None, lean=None):
    """A swept tube along a polyline; `section` (k x 2) replaces the circle (x across `lean`, y along the binormal)."""
    pts = np.asarray(points, float)
    radii = np.broadcast_to(np.asarray(radii, float), (len(pts),))
    tangent = np.gradient(pts, axis=0)
    tangent /= np.linalg.norm(tangent, axis=1, keepdims=True)
    ref = np.array([1., 0, 0]) if lean is None else np.asarray(lean, float)
    rows = []
    for p, t, r in zip(pts, tangent, radii):
        a = ref - t * (ref @ t)
        a /= np.linalg.norm(a)
        b = np.cross(t, a)
        if section is None:
            ang = np.linspace(0, 2 * math.pi, segments + 1)
            ring = np.outer(np.cos(ang), a) + np.outer(np.sin(ang), b)
        else:
            ring = np.outer(section[:, 0], a) + np.outer(section[:, 1], b)
        rows.append(p + r * ring)
    P = np.asarray(rows)
    P[:, -1] = P[:, 0]
    body = grid(P, closed_v=True)
    return Mesh.join([body, fan(P[0, :-1], -tangent[0]), fan(P[-1, :-1], tangent[-1])])


def strut_section(count=25, thickness=.34):
    """A streamlined fairing section, chord 2 (x from +1 nose to -1 tail), closed."""
    foil = naca_section(0., thickness, (count + 1) // 2)
    return np.column_stack((1 - 2 * foil[:, 0], 2 * foil[:, 1]))


def main_gear(side, segments=36):
    """One main leg: (fairing, metal, tyre, rim) for side=+1 starboard."""
    cx, cy, cz = MAIN_WHEEL
    top = np.array([-.105, .385, .285])
    knee = np.array([-.125, .215, .455])
    axle = np.array([cx, cy + .012, cz - .058])
    t = np.linspace(0, 1, 14)[:, None]
    line = (1 - t) ** 2 * top + 2 * t * (1 - t) * knee + t ** 2 * axle
    fairing = tube(line, np.linspace(.092, .058, 14), section=strut_section(thickness=.30), lean=[1, 0, 0])
    stub = tube([axle + [0, 0, -.004], [cx, cy, cz + .012]], [.020, .017], 16, lean=[1, 0, 0])
    brake = revolve([(-.040, .0), (-.040, .046), (-.022, .050), (-.022, .0)], [cx, cy, cz], [0, 0, 1], 28)
    tyre, rim = wheel((cx, cy, cz), cy, .066, segments=segments)
    parts = (fairing, Mesh.join([stub, brake]), tyre, rim)
    return parts if side > 0 else tuple(p.mirrored() for p in parts)


def nose_gear(segments=36):
    """(fairing, metal, tyre, rim) of the nose leg."""
    cx, cy, _ = NOSE_WHEEL
    top = np.array([1.262, .452, 0.])
    crown = np.array([cx - .012, cy + .128, 0.])
    fairing = tube([top, top + (crown - top) * .58], [.062, .046], section=strut_section(thickness=.42), lean=[1, 0, 0])
    oleo = tube([top + (crown - top) * .50, crown], [.019, .019], 18, lean=[1, 0, 0])
    yoke = tube([crown + [0, .004, -.050], crown + [0, .004, .050]], [.017, .017], 14, lean=[1, 0, 0])
    arms = [tube([crown + [0, 0, s * .046], [cx - .004, cy + .06, s * .047], [cx, cy, s * .046]], [.013, .012, .012], 12, lean=[1, 0, 0])
            for s in (-1, 1)]
    axle = tube([[cx, cy, -.052], [cx, cy, .052]], [.011, .011], 12, lean=[1, 0, 0])
    tyre, rim = wheel((cx, cy, 0.), cy, .058, segments=segments)
    return fairing, Mesh.join([oleo, yoke, axle, *arms]), tyre, rim


def lens(centre, radius, squash=(1, 1, 1)):
    """A small light lens (an ellipsoid)."""
    t = np.linspace(-math.pi / 2, math.pi / 2, 9)
    ball = revolve(np.column_stack((radius * np.sin(t), radius * np.cos(t))), [0, 0, 0], [1, 0, 0], 14)
    s = np.asarray(squash, float)
    n = ball.n / s
    return Mesh(ball.p * s + centre, n / np.linalg.norm(n, axis=1, keepdims=True), ball.uv, ball.f)
