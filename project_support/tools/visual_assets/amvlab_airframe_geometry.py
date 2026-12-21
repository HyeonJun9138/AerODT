"""Shapes of the AMVLab six-seat eVTOL display airframe, designed again on its flight model's skeleton (2026-12-16).

The acquired model was a 4,084-triangle game mesh: a flat rectangular plate for a wing with four round tubes laid
on top of it, propellers bolted straight onto the tube ends with nothing to tilt them, an angular body and a vivid
plastic blue. This module draws an aircraft that could be built around what the flight model
(`amvlab_tiltrotor_uam/0.1.0`) actually flies:

- eight tilting propellers at the flight model's rotor stations (the tilt hinges `EVTOL_hinge_1..8`): two rows of
  four on four booms slung under a high wing, front row pullers and rear row pushers in cruise. Each propeller is on
  its own nacelle that pivots about a ball joint at the boom end: the front ones swing up for vertical flight, the
  rear ones swing down (the layout of the Supernal S-A2, the eight-tilt aircraft it is closest to);
- a tapered high wing with an aerofoil section, washout and dihedral through the boom lines, a flaperon between the
  booms and a fixed flap inboard; a V tail with ruddervators at the flight model's tail station;
- a fuselage of superellipse sections lofted round the fitted cabin (pilot and six), a wrap-round windscreen,
  cabin windows per row, a plug door either side, a wing-root fairing and faired tricycle gear;
- five-blade variable-pitch propellers with twist, a cuff and a swept tip, each turning the way the flight model
  turns it.

Frame: the flight file's scene frame, +X nose, +Y up, +Z starboard, in file units (`M` units to the drawn metre).
The helpers are this module's own, so a change made for another aircraft does not change these files.
A display model, not manufacturer geometry.
"""
from __future__ import annotations

import math

import numpy as np

M = 7.351877724 / 15.8      # file units per drawn metre: the record draws the 7.3519 units across as 15.8 m

# ---- the skeleton: the flight model's rotor stations, as the rig's hinge nodes hold them (scene units) -----------
HINGES = {1: (-.915956, 1.199023, -1.203307), 2: (-.915955, 1.309891, -2.951135),
          3: (1.775300, 1.309890, -2.951135), 4: (1.775300, 1.199022, -1.203307)}
HINGES.update({k + 4: (x, y, -z) for k, (x, y, z) in list(HINGES.items())})
FRONT = (3, 4, 7, 8)                       # pullers ahead of the wing; 1, 2, 5, 6 are pushers behind it
# amvlab_tiltrotor_config.hpp counter_clockwise (seen from above in hover): mirrored stations turn opposite ways
COUNTER_CLOCKWISE = {1: True, 2: False, 3: True, 4: False, 5: False, 6: True, 7: False, 8: True}
EXTENT = 7.351877724                      # the record's measured extent: the span over the outer blade tips
ROTOR_RADIUS = EXTENT / 2 - 2.951135      # 0.7248 units, a 3.12 m propeller (the flight model uses 3.0 m)
BLADES = 5
HUB_FRONT = .360                           # blade plane ahead of the front hinges (cruise), above them in hover
HUB_REAR = .250                            # blade plane behind the rear hinges (cruise), below them in hover
BALL = .080                                # the nacelle's pivot ball

NOSE_X, TAIL_X = 2.640, -2.250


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


def rotation(axis, degrees):
    a = np.asarray(axis, float) / np.linalg.norm(axis)
    t = math.radians(degrees)
    k = np.array([[0, -a[2], a[1]], [a[2], 0, -a[0]], [-a[1], a[0], 0]])
    return np.eye(3) + math.sin(t) * k + (1 - math.cos(t)) * k @ k


# ---- meshes -----------------------------------------------------------------------------------------------------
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
        m = np.asarray(matrix, float)
        return Mesh(self.p @ m[:3, :3].T + m[:3, 3], self.n @ m[:3, :3].T, self.uv, self.f)

    def turned(self, rot, about):
        about = np.asarray(about, float)
        return Mesh((self.p - about) @ rot.T + about, self.n @ rot.T, self.uv, self.f)

    def offset(self, distance):
        return Mesh(self.p + self.n * distance, self.n, self.uv, self.f)

    def inward(self):
        return Mesh(self.p, -self.n, self.uv, self.f[:, ::-1])

    def compact(self):
        used = np.unique(self.f)
        remap = np.full(len(self.p), -1)
        remap[used] = np.arange(len(used))
        return Mesh(self.p[used], self.n[used], self.uv[used], remap[self.f])


def grid(points, outward=None, uv=None, closed_v=False):
    """A lofted surface from rows of points (rows x columns x 3) with smooth normals."""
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
    tri = P.reshape(-1, 3)[faces]
    cross = np.cross(tri[:, 1] - tri[:, 0], tri[:, 2] - tri[:, 0])
    keep = np.linalg.norm(cross, axis=1) > 1e-14
    faces, cross = faces[keep], cross[keep]
    if np.sum(cross * N.reshape(-1, 3)[faces].mean(axis=1)) < 0:
        faces = faces[:, ::-1]
    return Mesh(P.reshape(-1, 3), N.reshape(-1, 3), np.asarray(uv, float).reshape(-1, 2), faces)


def fan(points, normal):
    """A flat cap over a closed outline, facing `normal`."""
    P = np.asarray(points, float)
    normal = np.asarray(normal, float) / np.linalg.norm(normal)
    pts = np.vstack((P.mean(axis=0), P))
    k = len(P)
    faces = np.array([(0, 1 + i, 1 + (i + 1) % k) for i in range(k)])
    tri = pts[faces]
    if np.sum(np.cross(tri[:, 1] - tri[:, 0], tri[:, 2] - tri[:, 0]) @ normal) < 0:
        faces = faces[:, ::-1]
    a = np.cross(normal, [0, 1, 0] if abs(normal[1]) < .9 else [1, 0, 0])
    a /= np.linalg.norm(a)
    b = np.cross(normal, a)
    uv = np.column_stack((pts @ a, pts @ b)) / M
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
    tangent = np.gradient(profile, axis=0)
    tangent /= np.maximum(np.linalg.norm(tangent, axis=1, keepdims=True), 1e-12)
    N = (tangent[:, 0, None, None] * ring[None] - tangent[:, 1, None, None] * axis)
    mesh = grid(P, outward=origin + axis * profile[:, 0].mean(), uv=uv, closed_v=True)
    N = N.reshape(-1, 3)
    N /= np.maximum(np.linalg.norm(N, axis=1, keepdims=True), 1e-12)
    if np.sum(N * mesh.n) < 0:
        N = -N
    return Mesh(mesh.p, N, mesh.uv, mesh.f)


def naca(camber, thickness, count=41, position=.4):
    """Closed NACA four-digit section, LE at 0 and TE at 1: upper surface TE->LE, then lower LE->TE (closed TE)."""
    beta = np.linspace(0, math.pi, count)
    xc = (1 - np.cos(beta)) / 2
    yt = 5 * thickness * (.2969 * np.sqrt(xc) - .126 * xc - .3516 * xc ** 2 + .2843 * xc ** 3 - .1036 * xc ** 4)
    p = position
    yc = np.where(xc < p, camber / p ** 2 * (2 * p * xc - xc ** 2), camber / (1 - p) ** 2 * ((1 - 2 * p) + 2 * p * xc - xc ** 2))
    dyc = np.where(xc < p, 2 * camber / p ** 2 * (p - xc), 2 * camber / (1 - p) ** 2 * (p - xc))
    theta = np.arctan(dyc)
    upper = np.column_stack((xc - yt * np.sin(theta), yc + yt * np.cos(theta)))
    lower = np.column_stack((xc + yt * np.sin(theta), yc - yt * np.cos(theta)))
    out = np.vstack((upper[::-1], lower[1:]))
    out[0, 1] = out[-1, 1] = (out[0, 1] + out[-1, 1]) / 2
    return out


def tube(points, radii, segments=18, section=None, lean=None, caps=True):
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
    if not caps:
        return body
    return Mesh.join([body, fan(P[0, :-1], -tangent[0]), fan(P[-1, :-1], tangent[-1])])


def strut_section(count=25, thickness=.34):
    """A streamlined fairing section, chord 2 (x from +1 nose to -1 tail), closed."""
    foil = naca(0., thickness, (count + 1) // 2)
    return np.column_stack((1 - 2 * foil[:, 0], 2 * foil[:, 1]))


def lens(centre, radius, squash=(1, 1, 1), segments=14):
    t = np.linspace(-math.pi / 2, math.pi / 2, 9)
    ball = revolve(np.column_stack((radius * np.sin(t), radius * np.cos(t))), [0, 0, 0], [1, 0, 0], segments)
    s = np.asarray(squash, float)
    n = ball.n / s
    return Mesh(ball.p * s + centre, n / np.linalg.norm(n, axis=1, keepdims=True), ball.uv, ball.f)


def ellipsoid(centre, half, rows=12, cols=24, exponent=2.0):
    """A superellipsoid (rows from -Y to +Y), e.g. a wheel pant or a fairing blister."""
    cx, cy, cz = centre
    a, b, c = half
    v = np.linspace(-math.pi / 2, math.pi / 2, rows + 1)
    u = np.linspace(0, 2 * math.pi, cols + 1)
    e = 2 / exponent
    sv, cv = np.sign(np.sin(v)) * np.abs(np.sin(v)) ** e, np.abs(np.cos(v)) ** e
    su, cu = np.sign(np.sin(u)) * np.abs(np.sin(u)) ** e, np.sign(np.cos(u)) * np.abs(np.cos(u)) ** e
    P = np.stack([np.column_stack((cx + a * c_ * cu, np.full_like(u, cy + b * s_), cz + c * c_ * su)) for s_, c_ in zip(sv, cv)])
    P[:, -1] = P[:, 0]
    return grid(P, outward=centre, closed_v=True)


# ---- fuselage -----------------------------------------------------------------------------------------------------
# station table (x descending from the nose): bottom, top, half width, height of the widest point, superellipse
# exponent. Round the fitted cabin (floor 0.30, head lining 0.99, cockpit top 1.10, cabin half width 0.36) with
# 4-8 cm to spare; the roof rises behind the cockpit into the fairing under the wing's root (chord line 1.284).
_FUS = np.array([
    # x       bottom  top     half-w  widest  n
    (2.640, .505, .505, 0.000, .505, 2.00),
    (2.620, .452, .560, 0.072, .508, 2.00),
    (2.570, .385, .640, 0.150, .512, 2.10),
    (2.480, .312, .742, 0.232, .520, 2.40),
    (2.350, .250, .850, 0.305, .535, 2.80),
    (2.200, .212, .955, 0.360, .552, 3.02),
    (2.050, .196, 1.045, 0.390, .570, 3.04),
    (1.900, .190, 1.110, 0.408, .590, 3.06),
    (1.750, .189, 1.152, 0.418, .608, 3.08),
    (1.550, .189, 1.176, 0.423, .628, 3.09),
    (1.300, .190, 1.190, 0.425, .648, 3.10),
    (1.050, .192, 1.208, 0.425, .665, 3.10),
    (.850, .195, 1.236, 0.424, .678, 3.10),
    (.600, .200, 1.256, 0.422, .690, 3.10),
    (.300, .212, 1.260, 0.415, .703, 3.09),
    (.050, .240, 1.256, 0.400, .716, 3.06),
    (-.200, .292, 1.246, 0.374, .733, 3.02),
    (-.450, .372, 1.228, 0.328, .758, 2.80),
    (-.700, .470, 1.198, 0.280, .795, 2.60),
    (-1.000, .592, 1.160, 0.222, .845, 2.40),
    (-1.300, .708, 1.126, 0.166, .895, 2.25),
    (-1.600, .815, 1.100, 0.118, .944, 2.15),
    (-1.900, .912, 1.083, 0.075, .990, 2.05),
    (-2.120, .978, 1.072, 0.040, 1.022, 2.00),
    (-2.250, 1.040, 1.040, 0.000, 1.040, 2.00),
])
_FUS_S = np.sqrt(np.maximum(NOSE_X - _FUS[:, 0], 0))      # ascending from the nose: sqrt opens the blunt nose


def section(x):
    """bottom, top, half width, widest height, exponent at station x (arrays)."""
    s = np.sqrt(np.maximum(NOSE_X - np.asarray(x, float), 0))
    return tuple(pchip(_FUS_S, _FUS[:, k], s) for k in range(1, 6))


def skin_z(x, y):
    """Half width of the fuselage skin at station x and height y."""
    yb, yt, hw, yw, n = section(x)
    half = np.where(y >= yw, yt - yw, yw - yb)
    v = np.clip(np.abs(y - yw) / np.maximum(half, 1e-9), 0, 1)
    return hw * (1 - v ** n) ** (1 / n)


def fuselage_inside(points, margin=0.):
    """Signed clearance of points inside the fuselage skin: positive is that far inside (approximate, per section)."""
    p = np.asarray(points, float)
    yb, yt, hw, yw, n = section(p[:, 0])
    half = np.where(p[:, 1] >= yw, yt - yw, yw - yb)
    v = np.clip(np.abs(p[:, 1] - yw) / np.maximum(half, 1e-9), 0, 1)
    limit = hw * (1 - v ** n) ** (1 / n)
    beyond = (np.abs(p[:, 1] - yw) > half) | (p[:, 0] > NOSE_X) | (p[:, 0] < TAIL_X)
    return np.where(beyond, -1., limit - np.abs(p[:, 2])) - margin


def fuselage_pull_inside(points, margin=.006):
    """Interior vertices that reach the skin drawn back inside it, toward the section's widest point."""
    p = np.array(points, float)
    yb, yt, hw, yw, n = section(p[:, 0])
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


def fuselage(stations=170, around=112):
    """The fuselage skin: rows nose to tail, columns from the keel up the starboard side over the top and back."""
    s = np.linspace(0, math.sqrt(NOSE_X - TAIL_X), stations)
    x = NOSE_X - s ** 2
    yb, yt, hw, yw, n = section(x)
    half = around // 2
    a = np.linspace(-math.pi / 2, math.pi / 2, 721)
    rows = []
    for i in range(stations):
        c = np.abs(np.cos(a)) ** (2 / n[i])
        sn = np.sign(np.sin(a)) * np.abs(np.sin(a)) ** (2 / n[i])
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
    mesh.n[:around + 1] = [1, 0, 0]
    mesh.n[-(around + 1):] = [-1, 0, 0]
    return mesh


# ---- glazing, paint and the doors (fields on the skin: negative inside) -------------------------------------------
def _rounded_box(x, y, box, corner):
    x0, x1, y0, y1 = box
    dx = np.abs(x - (x0 + x1) / 2) - ((x1 - x0) / 2 - corner)
    dy = np.abs(y - (y0 + y1) / 2) - ((y1 - y0) / 2 - corner)
    outside = np.hypot(np.maximum(dx, 0), np.maximum(dy, 0))
    return outside + np.minimum(np.maximum(dx, dy), 0) - corner


# the windscreen and cockpit side windows: one dark band wrapped over the nose to the roof
SCREEN_SILL = ((1.46, .636), (1.75, .624), (2.00, .610), (2.20, .604), (2.34, .622), (2.44, .662), (2.52, .712), (2.60, .800))
SCREEN_TOP_X = 1.58          # the band runs over the roof back to here
FRAME = .016                 # black border between a window's edge and its glass
CABIN_WINDOWS = ((1.070, 1.430, .630, .992), (.205, .350, .648, .975))     # row 1, and a quarter window behind the door
DOOR = (.405, .935, .316, 1.010)        # x from, x to, y from, y to: the plug door either side (row 2 and row 3)
DOOR_CORNER = .075
DOOR_WINDOW = (.470, .872, .630, .992)
DOOR_GAP = .0035


def canopy_field(p):
    """Negative on the dark windscreen band (frame included)."""
    x, y = p[:, 0], p[:, 1]
    sill = pchip(*zip(*SCREEN_SILL), x)
    f = sill - y                                                    # above the sill
    f = smooth_max(f, SCREEN_TOP_X - x - .30 * np.maximum(y - 1.05, 0), .02)   # ahead of the rear edge, leaning back
    return f


A_POST = (2.185, .46, .017)     # the A pillar: x at the sill, lean back per unit of height, half width


def screen_glass_field(p):
    """Negative on the windscreen glass: the band less its frame and the two A pillars, which lean back from the
    sill and meet over the roof (the side windows behind them, the screen ahead)."""
    x, y = p[:, 0], p[:, 1]
    inner = canopy_field(p) + FRAME
    x0, lean, half = A_POST
    post = half - np.abs(x - (x0 - lean * (y - .62)))
    return smooth_max(inner, post, .006)


def window_fields(p):
    """Negative on the cabin windows of the body (frames included), and on their glass."""
    x, y = p[:, 0], p[:, 1]
    frames = np.min([_rounded_box(x, y, box, .055) for box in CABIN_WINDOWS], axis=0)
    glass = np.min([_rounded_box(x, y, box, .055) + FRAME for box in CABIN_WINDOWS], axis=0)
    return frames, glass


def door_field(p, side, gap=0.):
    """Negative on one plug door (+1 starboard, -1 port)."""
    f = _rounded_box(p[:, 0], p[:, 1], DOOR, DOOR_CORNER)
    return np.maximum(f + gap, -p[:, 2] * side + .05)


def door_window_fields(p):
    frame = _rounded_box(p[:, 0], p[:, 1], DOOR_WINDOW, .06)
    return frame, frame + FRAME


# the paint: deep blue lower body under a sweeping line, a thin silver line on it
PAINT_LINE = ((-2.25, .985), (-1.60, .905), (-.90, .720), (-.30, .520), (.30, .452), (1.00, .440), (1.80, .445),
              (2.30, .462), (2.64, .505))


def lower_paint_field(p):
    """Negative below the paint line."""
    return p[:, 1] - pchip(*zip(*PAINT_LINE), p[:, 0])


def door_outline(grow=0., count=120):
    """The door's outline on the skin (x, y), `grow` outward."""
    x0, x1, y0, y1 = DOOR
    r = DOOR_CORNER + grow
    x0, x1, y0, y1 = x0 - grow, x1 + grow, y0 - grow, y1 + grow
    per = count // 4
    out = []
    for (cx, cy, a0) in ((x1 - r, y0 + r, -math.pi / 2), (x1 - r, y1 - r, 0.), (x0 + r, y1 - r, math.pi / 2), (x0 + r, y0 + r, math.pi)):
        t = np.linspace(a0, a0 + math.pi / 2, per, endpoint=False)
        out.append(np.column_stack((cx + r * np.cos(t), cy + r * np.sin(t))))
    pts = np.vstack(out)
    return np.vstack((pts, pts[:1]))


def door_band(side, grow, depth, count=120):
    """A band from the skin inward along the door's outline: the jamb of the opening or the edge of the door."""
    xy = door_outline(grow, count)
    outer = skin_z(xy[:, 0], xy[:, 1])
    rings = np.stack([np.column_stack((xy[:, 0], xy[:, 1], side * (outer - depth * k))) for k in np.linspace(0, 1, 3)])
    centre = [(DOOR[0] + DOOR[1]) / 2, (DOOR[2] + DOOR[3]) / 2, side * .2]
    band = grid(rings, outward=centre, closed_v=True)
    return band


# ---- the wing ---------------------------------------------------------------------------------------------------
class Wing:
    """The tapered high wing (starboard half; mirror it for port): 15.0 m span and 35 m2, the area the flight model
    flies with; a straight trailing edge for the flaps, the leading edge swept about 4 degrees; the mean chord's
    quarter point 0.15 m ahead of the rotor rows' centre, where the flight model puts the wing."""
    TIP = 7.5 * M                     # a 15.0 m span
    ROOT_CHORD, TIP_CHORD = 2.85 * M, 1.82 * M      # 35.0 m2: the flight model's wing (amvlab_tiltrotor_config.hpp)
    TRAILING_X = -.3288               # straight trailing edge: the mean chord's quarter point 0.15 m ahead of the
                                      # rotor rows' centre, where the flight model puts the wing
    ROOT_Y = 1.284                    # chord line at the root; dihedral through the boom lines (3.3 degrees)
    DIHEDRAL = .0578
    FLAP_FROM = .72                   # moving and fixed surfaces: the aft 28 % of the chord
    FLAP = (.445, 1.105)              # the fixed flap inboard (fuselage to the inner boom)
    FLAPERON = (1.300, 2.860)         # the flaperon between the booms: the rig's EVTOL_aileron_*
    TIP_ROUND = .060

    @classmethod
    def chord(cls, z):
        return cls.ROOT_CHORD + (cls.TIP_CHORD - cls.ROOT_CHORD) * np.clip(np.asarray(z, float) / cls.TIP, 0, 1)

    @classmethod
    def height(cls, z):
        return cls.ROOT_Y + cls.DIHEDRAL * np.asarray(z, float)

    @staticmethod
    def twist(z):
        return 1.5 - 2.5 * np.clip(np.asarray(z, float) / Wing.TIP, 0, 1)

    @staticmethod
    def thickness(z):
        return .150 - .030 * np.clip(np.asarray(z, float) / Wing.TIP, 0, 1)

    @classmethod
    def frame(cls, z):
        """Leading edge point, chord, unit chord direction, unit thickness direction, unit span at station z."""
        span = np.array([0, cls.DIHEDRAL, 1.]) / math.hypot(cls.DIHEDRAL, 1)
        chord_dir = np.array([-1., 0, 0])
        up = np.cross(span, chord_dir)
        up = up / np.linalg.norm(up)
        if up[1] < 0:
            up = -up
        c = float(cls.chord(z))
        return np.array([cls.TRAILING_X + c, float(cls.height(z)), z]), c, chord_dir, up, span

    @classmethod
    def station(cls, z, part="full", count=41):
        le, chord, chord_dir, up, _ = cls.frame(z)
        shrink = 1.0
        if z > cls.TIP - cls.TIP_ROUND:
            t = (z - (cls.TIP - cls.TIP_ROUND)) / cls.TIP_ROUND
            shrink = max(math.sqrt(max(1 - t * t, 0)), .06)
        foil = naca(.030, float(cls.thickness(z)), count)
        if shrink < 1:
            foil = foil * [1, shrink]
            le = le + chord_dir * chord * (1 - shrink) * .45
            chord = chord * (.55 + .45 * shrink)
        if part != "full":
            foil = cut_section(foil, cls.FLAP_FROM, part, count)
        return section_points(foil, le, chord, float(cls.twist(z)), up, chord_dir)

    @classmethod
    def hinge(cls, z):
        le, chord, chord_dir, up, _ = cls.frame(z)
        foil = naca(.030, float(cls.thickness(z)), 41)
        upper, lower = _surface_at(foil, cls.FLAP_FROM + .035)
        return section_points(np.array([[cls.FLAP_FROM + .035, (upper + lower) / 2]]), le, chord, float(cls.twist(z)), up, chord_dir)[0]

    @classmethod
    def lower_y(cls, x, z):
        """Height of the wing's lower surface at (x, z), or nan outside the chord."""
        outline = cls.station(float(z), "full", 61)
        half = len(outline) // 2
        lower = outline[half:]
        order = np.argsort(lower[:, 0])
        xs, ys = lower[order, 0], lower[order, 1]
        x = np.asarray(x, float)
        return np.where((x >= xs[0]) & (x <= xs[-1]), np.interp(x, xs, ys), np.nan)


def section_points(foil, le, chord, twist_deg, normal_up, chord_dir, pivot=.25):
    t = math.radians(twist_deg)
    c, s = math.cos(t), math.sin(t)
    x = (foil[:, 0] - pivot) * chord
    y = foil[:, 1] * chord
    along = x * c + y * s
    up = -x * s + y * c
    origin = np.asarray(le, float) + pivot * chord * np.asarray(chord_dir, float)
    return origin + np.outer(along, chord_dir) + np.outer(up, normal_up)


def _surface_at(foil, xc):
    half = len(foil) // 2
    upper, lower = foil[:half + 1][::-1], foil[half:]
    return float(np.interp(xc, upper[:, 0], upper[:, 1])), float(np.interp(xc, lower[:, 0], lower[:, 1]))


def cut_section(foil, at, part, count):
    """The fixed part ahead of `at` closed by a cove wall, or the moving part behind it with a round nose."""
    half = len(foil) // 2
    upper, lower = foil[:half + 1][::-1], foil[half:]
    yu, yl = _surface_at(foil, at)
    if part == "main":
        xs = at * np.sin(np.linspace(0, math.pi / 2, count)) ** 1.6
        up = np.column_stack((xs, np.interp(xs, upper[:, 0], upper[:, 1])))[::-1]
        low = np.column_stack((xs, np.interp(xs, lower[:, 0], lower[:, 1])))[1:]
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
    up = np.column_stack((xs, yu2))[::-1]
    low = np.column_stack((xs, yl2))
    return np.vstack((up, nose, low, up[:1]))


def loft(sections, outward=None):
    return grid(np.asarray(sections), outward=outward, closed_v=True)


def cap(section_, normal):
    return fan(np.asarray(section_)[:-1], normal)


def _aft_outline(frame_of, z, flap_from, camber, thickness, twist):
    le, chord, chord_dir, up, _ = frame_of(z)
    foil = naca(camber, thickness, 41)
    half = len(foil) // 2
    upper, lower = foil[:half + 1][::-1], foil[half:]
    xs = np.linspace(flap_from - .012, 1, 14)
    outline = np.vstack((np.column_stack((xs, np.interp(xs, upper[:, 0], upper[:, 1])))[::-1],
                         np.column_stack((xs, np.interp(xs, lower[:, 0], lower[:, 1])))))
    return section_points(outline, le, chord, twist, up, chord_dir)


def wing_half(step=.05, count=33):
    """Starboard wing: {'skin': Mesh, 'flap': Mesh (fixed), 'flaperon': (Mesh, hinge point, hinge axis)}."""
    W = Wing
    cuts = [0., W.FLAP[0], W.FLAP[1], W.FLAPERON[0], W.FLAPERON[1], W.TIP]
    kinds = ["full", "main", "full", "main", "full"]
    skins, out = [], {}
    for (z0, z1), kind in zip(zip(cuts[:-1], cuts[1:]), kinds):
        rows = max(int((z1 - z0) / step), 3) + 1
        zs = np.linspace(z0, z1, rows)
        if z1 == W.TIP:
            zs = np.concatenate((np.linspace(z0, W.TIP - W.TIP_ROUND, max(rows - 6, 3))[:-1],
                                 W.TIP - W.TIP_ROUND + W.TIP_ROUND * np.sin(np.linspace(0, math.pi / 2, 9))))
        skins.append(loft([W.station(z, kind, count) for z in zs]))
        if kind == "main":
            for z, n in ((z0, 1), (z1, -1)):
                skins.append(fan(_aft_outline(W.frame, z, W.FLAP_FROM, .030, float(W.thickness(z)), float(W.twist(z))), [0, 0, n]))
            flap = [W.station(z, "flap", count) for z in np.linspace(z0 + .006, z1 - .006, rows)]
            body = Mesh.join([loft(flap), cap(flap[0], [0, 0, -1]), cap(flap[-1], [0, 0, 1])])
            a, b = W.hinge(z0), W.hinge(z1)
            if (z0, z1) == W.FLAPERON:
                out["flaperon"] = (body, (a + b) / 2, (b - a) / np.linalg.norm(b - a))
            else:
                out["flap"] = body
    out["skin"] = Mesh.join(skins)
    return out


# ---- V tail -------------------------------------------------------------------------------------------------------
class Tail:
    """One panel of the V tail (starboard): 40 degrees up from level, quarter chord about the flight model's
    tail station (5.2 m behind the centre of mass, 0.9 m above it)."""
    ROOT = np.array([-1.640, 1.050, .020])          # leading edge at the tail cone
    DIRECTION = np.array([0., math.sin(math.radians(40)), math.cos(math.radians(40))])
    LENGTH = 1.230                                   # along the panel: 2.64 m
    SWEEP = .520                                     # the leading edge runs this far aft root to tip
    ROOT_CHORD, TIP_CHORD = .640, .330
    FLAP_FROM = .66
    SURFACE = (.10, .92)

    @classmethod
    def frame(cls, t):
        le = cls.ROOT + cls.DIRECTION * cls.LENGTH * t + np.array([-cls.SWEEP * t, 0, 0])
        chord = cls.ROOT_CHORD + (cls.TIP_CHORD - cls.ROOT_CHORD) * t
        span = cls.DIRECTION
        chord_dir = np.array([-1., 0, 0])
        up = np.cross(span, chord_dir)
        up /= np.linalg.norm(up)
        if up[1] < 0:
            up = -up
        return le, chord, chord_dir, up, span

    @classmethod
    def thickness(cls, t):
        return .110 - .020 * t

    @classmethod
    def station(cls, t, part="full", count=33):
        le, chord, chord_dir, up, _ = cls.frame(t)
        shrink = 1.0
        if t > .965:
            k = (t - .965) / .035
            shrink = max(math.sqrt(max(1 - k * k, 0)), .06)
        foil = naca(0., cls.thickness(t), count)
        if shrink < 1:
            foil = foil * [1, shrink]
            le = le + chord_dir * chord * (1 - shrink) * .4
            chord = chord * (.6 + .4 * shrink)
        if part != "full":
            foil = cut_section(foil, cls.FLAP_FROM, part, count)
        return section_points(foil, le, chord, 0., up, chord_dir)

    @classmethod
    def hinge(cls, t):
        le, chord, chord_dir, up, _ = cls.frame(t)
        return section_points(np.array([[cls.FLAP_FROM + .035, 0.]]), le, chord, 0., up, chord_dir)[0]


def tail_half(step=.05, count=29):
    T = Tail
    a, b = T.SURFACE
    skins, surface = [], None
    for (t0, t1), kind in (((-.10, a), "full"), ((a, b), "main"), ((b, 1.0), "full")):
        ts = np.linspace(t0, t1, max(int((t1 - t0) * T.LENGTH / step), 3) + 1)
        if t1 == 1.0:
            ts = np.concatenate((np.linspace(t0, .965, max(len(ts) - 5, 3))[:-1], .965 + .035 * np.sin(np.linspace(0, math.pi / 2, 8))))
        skins.append(loft([T.station(t, kind, count) for t in ts]))
        if kind == "main":
            for t, n in ((t0, 1), (t1, -1)):
                skins.append(fan(_aft_outline(T.frame, t, T.FLAP_FROM, 0., T.thickness(t), 0.), T.DIRECTION * n))
            flap = [T.station(t, "flap", count) for t in np.linspace(t0 + .006, t1 - .006, len(ts))]
            body = Mesh.join([loft(flap), cap(flap[0], -T.DIRECTION), cap(flap[-1], T.DIRECTION)])
            p, q = T.hinge(t0), T.hinge(t1)
            surface = (body, (p + q) / 2, (q - p) / np.linalg.norm(q - p))
    return {"skin": Mesh.join(skins), "surface": surface}


# ---- booms --------------------------------------------------------------------------------------------------------
BOOM_HALF_WIDTH = .068
BOOM_HALF_HEIGHT = .084


def boom(index_front, rows=64, around=36):
    """The boom under the wing from the front hinge (`index_front`) back to the rear one on the same line, with a
    pylon fillet up into the wing's lower surface over the chord. Each end is closed 0.129 m short of its tilt axis:
    the fork's lugs grow out of it (amvlab_tilt_joint.py)."""
    fx, fy, fz = HINGES[index_front]
    rear = {3: 2, 4: 1, 7: 6, 8: 5}[index_front]
    rx, ry, rz = HINGES[rear]
    x0, x1 = rx + .129 * M, fx - .129 * M
    xs = x0 + (x1 - x0) * (.5 - .5 * np.cos(np.linspace(0, math.pi, rows)))
    taper = pchip([x0, x0 + .10, x0 + .40, x1 - .40, x1 - .10, x1], [.965, .985, 1.0, 1.0, .985, .965], xs)
    lower = np.array([Wing.lower_y(x, fz) for x in xs]).ravel()
    gap = np.where(np.isfinite(lower), lower - (fy + BOOM_HALF_HEIGHT), 0.)
    le, chord = Wing.frame(fz)[:2]
    lead, trail = le[0], le[0] - chord
    rise = smoothstep(trail - .10, trail + .12, xs) * (1 - smoothstep(lead - .14, lead + .06, xs))
    top = BOOM_HALF_HEIGHT * taper + rise * (np.maximum(gap, 0) + .020)
    bottom = BOOM_HALF_HEIGHT * taper
    a = np.linspace(0, 2 * math.pi, around + 1)
    ring = []
    for x, t, b, k in zip(xs, top, bottom, taper):
        hw = BOOM_HALF_WIDTH * k
        c, s = np.cos(a), np.sin(a)
        n = 2.3
        zz = hw * np.sign(c) * np.abs(c) ** (2 / n)
        yy = np.where(s >= 0, t, b) * np.sign(s) * np.abs(s) ** (2 / n)
        # the pylon narrows to a fin where it meets the wing
        pinch = 1 - .45 * np.clip((yy - BOOM_HALF_HEIGHT * k) / max(t - BOOM_HALF_HEIGHT * k, 1e-6), 0, 1) * (t > b + .003)
        ring.append(np.column_stack((np.full_like(a, x), fy + yy, fz + zz * pinch)))
    P = np.asarray(ring)
    P[:, -1] = P[:, 0]
    body = grid(P, closed_v=True)
    caps = [fan(P[0, :-1], [-1, 0, 0]), fan(P[-1, :-1], [1, 0, 0])]
    return Mesh.join([body, *caps])


# ---- the tilting nacelles, spinners and propellers ----------------------------------------------------------------
def nacelle_profile(front):
    """(along the thrust line from the hinge, radius): the pivot ball, the motor cowl, the lip under the spinner.
    Front nacelles run forward of the hinge (pullers), rear ones aft (pushers)."""
    hub = HUB_FRONT if front else HUB_REAR
    base = hub - .060                         # the spinner starts here
    t = np.linspace(-math.pi / 2, 0, 9)
    ball = np.column_stack((BALL * np.sin(t), BALL * np.cos(t)))
    ys = np.linspace(0, base - .004, 14)[1:]
    cowl = np.column_stack((ys, pchip([0, base * .35, base * .75, base - .004], [BALL, .084, .076, .066], ys)))
    return np.vstack((ball, cowl, [(base - .002, .062)]))


def spinner_profile(front):
    hub = HUB_FRONT if front else HUB_REAR
    base = hub - .060
    length = .150
    t = np.linspace(0, 1, 12)
    r = .064 * np.sqrt(np.maximum(1 - t ** 2.1, 0))
    return np.column_stack((base + length * t, r))


def thrust_direction():
    """Every nacelle is drawn in cruise: thrust forward (+X), front ones pulling, rear ones pushing."""
    return np.array([1., 0, 0])


def spin_vector(index):
    """World spin axis of propeller `index` in cruise (right-hand): along the thrust when it turns counter-clockwise
    seen from above in hover, against it when clockwise."""
    return thrust_direction() * (1 if COUNTER_CLOCKWISE[index] else -1)


def blade(index, azimuth, stations=26, chord_points=17):
    """One blade of propeller `index` about the scene origin: thrust +X, `azimuth` from +Y toward +Z (cruise)."""
    R = ROTOR_RADIUS
    axis = thrust_direction()
    spin = spin_vector(index)
    radial = np.array([0., math.cos(azimuth), math.sin(azimuth)])
    motion = np.cross(spin, radial)                       # where the blade section is going: its leading edge side
    span = np.concatenate((np.linspace(.085, .24, 6)[:-1], .24 + .76 * np.sin(np.linspace(0, math.pi / 2, stations - 5)) ** .85))
    span[-1] = 1.0
    chord_table = ((.085, .070), (.15, .082), (.24, .118), (.36, .128), (.55, .118), (.75, .098), (.90, .076), (.97, .056), (1.0, .026))
    rows = []
    for x in span:
        chord = float(pchip(*zip(*chord_table), x)) * R
        pitch = math.atan2(.27, max(x, .08)) + math.radians(3.0)
        thick = float(np.interp(x, [.24, .7, 1.], [.16, .095, .070]))
        foil = naca(float(np.interp(x, [.24, 1.], [.045, .025])), thick, chord_points)
        if x < .24:
            w = smoothstep(.12, .24, x)
            a = np.linspace(0, 2 * math.pi, len(foil))
            circle = np.column_stack((.32 + .5 * .60 * np.cos(a), .5 * .60 * np.sin(a)))
            foil = (1 - w) * circle + w * foil
        sweep = -.055 * R * smoothstep(.60, 1.0, x) ** 2           # the tip swept back against the motion
        chordwise = math.cos(pitch) * motion + math.sin(pitch) * axis     # LE -> forward and toward the thrust
        normal = -math.sin(pitch) * motion + math.cos(pitch) * axis
        centre = radial * x * R + motion * sweep
        rows.append(centre + np.outer((.32 - foil[:, 0]) * chord, chordwise) + np.outer(foil[:, 1] * chord, normal))
    P = np.asarray(rows)
    P[:, -1] = P[:, 0]
    arc_len = np.concatenate((np.zeros((len(span), 1)), np.cumsum(np.linalg.norm(np.diff(P, axis=1), axis=2), axis=1)), axis=1)
    uv = np.dstack((np.repeat(span[:, None], P.shape[1], 1), arc_len / R))
    skin = grid(P, uv=uv, closed_v=True)
    tip = fan(P[-1, :-1], radial)
    tip.uv[:] = (1.0, 0.)
    return Mesh.join([skin, tip])


def propeller(index, stations=26, chord_points=17):
    """All blades of propeller `index` about the origin (thrust +X). One blade of each outer propeller points straight
    outboard, so the span over the tips is exactly the record's extent."""
    outboard = 1 if HINGES[index][2] > 0 else -1
    phase = math.pi / 2 if outboard > 0 else -math.pi / 2
    if index not in (2, 3, 6, 7):
        phase += math.pi / BLADES * (.5 if index in FRONT else 1.5)
    return Mesh.join([blade(index, phase + 2 * math.pi * k / BLADES, stations, chord_points) for k in range(BLADES)])


def hub_point(index):
    hx, hy, hz = HINGES[index]
    along = HUB_FRONT if index in FRONT else -HUB_REAR
    return np.array([hx + along, hy, hz])


# ---- landing gear -------------------------------------------------------------------------------------------------
NOSE_WHEEL = (2.215, .082, 0., .082)                 # centre x, y, z and radius
MAIN_WHEEL = (.115, .104, .660, .104)


def wheel(centre, radius, width, axis=(0, 0, 1), segments=36):
    """Tyre and rim about `axis`: returns (tyre, rim)."""
    centre, axis = np.asarray(centre, float), np.asarray(axis, float)
    segments += segments % 2
    w = width / 2
    t = np.linspace(-math.pi / 2, math.pi / 2, 13)
    crown = np.column_stack((w * .92 * np.sin(t), radius - (1 - np.cos(t)) * w * .55))
    wall_in = [(-w * .96, radius * .80), (-w * .86, radius * .64), (-w * .70, radius * .60)]
    wall_out = [(w * .70, radius * .60), (w * .86, radius * .64), (w * .96, radius * .80)]
    tyre = revolve(np.vstack((wall_in, crown, wall_out)), centre, axis, segments)
    rim_profile = [(-w * .70, radius * .60), (-w * .62, radius * .56), (-w * .58, radius * .30), (-w * .78, radius * .16), (-w * .80, 0.)]
    rim = Mesh.join([revolve(rim_profile, centre, axis, segments), revolve([(-a, r) for a, r in rim_profile][::-1], centre, axis, segments)])
    return tyre, rim


def wheel_pant(cx, cy, cz, radius, width, length):
    """A spat over the upper wheel: a superellipsoid cut open below the axle line."""
    pant = ellipsoid((cx - length * .08, cy + radius * .25, cz), (length / 2, radius * 1.05, width / 2 + .012), 14, 32, 2.3)
    upper, _ = split(pant, cy - radius * .35 - pant.p[:, 1])
    return upper


def main_gear(side, segments=36):
    """One main gear for side=+1 starboard: (fairing, metal, tyre, rim). A faired sponson from the lower fuselage out
    to a spatted wheel."""
    cx, cy, cz, r = MAIN_WHEEL
    root = np.array([cx + .020, .300, float(skin_z(cx + .02, .30)) - .030])
    tip = np.array([cx, cy + r * 1.02, cz - .010])
    line = np.vstack([root + (tip - root) * k for k in np.linspace(0, 1, 12)])
    sponson = tube(line, np.linspace(.170, .120, 12), section=strut_section(29, thickness=.22), lean=[1, 0, 0])
    pant = wheel_pant(cx, cy, cz, r, .072, .36)
    tyre, rim = wheel((cx, cy, cz), r, .068, segments=segments)
    axle = tube([[cx, cy, cz - .046], [cx, cy, cz + .046]], [.012, .012], 12, lean=[1, 0, 0])
    parts = (Mesh.join([sponson, pant]), axle, tyre, rim)
    return parts if side > 0 else tuple(p.mirrored() for p in parts)


def nose_gear(segments=36):
    cx, cy, _, r = NOSE_WHEEL
    top = np.array([cx + .015, float(section(cx + .015)[0]) + .02, 0.])
    crown = np.array([cx + .004, cy + r * 1.05, 0.])
    leg = tube([top, crown], [.040, .032], section=strut_section(25, thickness=.42), lean=[1, 0, 0])
    fork = Mesh.join([tube([crown + [0, 0, s * .040], [cx, cy, s * .040]], [.011, .011], 12, lean=[1, 0, 0]) for s in (-1, 1)])
    axle = tube([[cx, cy, -.044], [cx, cy, .044]], [.010, .010], 12, lean=[1, 0, 0])
    pant = wheel_pant(cx, cy, 0., r, .056, .29)
    tyre, rim = wheel((cx, cy, 0.), r, .052, segments=segments)
    return Mesh.join([leg, pant]), Mesh.join([fork, axle]), tyre, rim
