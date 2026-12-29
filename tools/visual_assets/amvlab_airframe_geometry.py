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

import functools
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

NOSE_X, TAIL_X = 2.640, -2.460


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


def grid(points, outward=None, uv=None, closed_v=False, sharp=False):
    """A lofted surface from rows of points (rows x columns x 3) with smooth normals. `closed_v`: the last column is the
    first again; `sharp`: that seam is an edge (a trailing edge), and each side of it keeps its own normal."""
    P = np.asarray(points, float)
    rows, cols = P.shape[:2]
    du = np.gradient(P, axis=0)
    if closed_v and not sharp:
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


def refine(mesh, fields, error=.0004, shortest=.004, passes=6):
    """Split the edges at the zero line of one of `fields` (functions of the points) where the line bends by more than
    `error` within an edge's length, so a cut along it follows its corners and straight runs stay coarse. Neighbours
    share every new point (no cracks); each lies on the curved surface its two ends' normals describe."""
    for _ in range(passes):
        P, N, F = mesh.p, mesh.n, mesh.f
        edges = np.sort(np.concatenate((F[:, [0, 1]], F[:, [1, 2]], F[:, [2, 0]])), axis=1)
        unique, where = np.unique(edges, axis=0, return_inverse=True)
        where = where.reshape(3, -1).T
        a, b = unique.T
        size = np.linalg.norm(P[b] - P[a], axis=1)
        near = np.zeros(len(unique), bool)
        for field in fields:
            f = field(P)
            bend = np.abs(field((P[a] + P[b]) / 2) - (f[a] + f[b]) / 2)
            near |= ((np.minimum(np.abs(f[a]), np.abs(f[b])) < .5 * size) | (f[a] * f[b] < 0)) & (bend > error)
        cut = near & (size > shortest)
        if not cut.any():
            break
        a, b = a[cut], b[cut]
        d = P[b] - P[a]
        mid = (P[a] + P[b]) / 2 - (np.sum(d * N[a], axis=1)[:, None] * N[a] - np.sum(d * N[b], axis=1)[:, None] * N[b]) / 8
        n = N[a] + N[b]
        n /= np.maximum(np.linalg.norm(n, axis=1, keepdims=True), 1e-12)
        new = np.full(len(unique), -1)
        new[cut] = len(P) + np.arange(cut.sum())
        m = new[where]                                   # the new point on each side of each triangle, or -1
        out = [F[(m < 0).all(axis=1)]]
        for k in range(3):                               # turn each triangle until its split sides come first
            f, e = np.roll(F, -k, axis=1), np.roll(m, -k, axis=1)
            one = (e[:, 0] >= 0) & (e[:, 1] < 0) & (e[:, 2] < 0)
            out += [np.column_stack((f[one, 0], e[one, 0], f[one, 2])), np.column_stack((e[one, 0], f[one, 1], f[one, 2]))]
            two = (e[:, 0] >= 0) & (e[:, 1] >= 0) & (e[:, 2] < 0)
            out += [np.column_stack((e[two, 0], f[two, 1], e[two, 1])), np.column_stack((f[two, 0], e[two, 0], e[two, 1])),
                    np.column_stack((f[two, 0], e[two, 1], f[two, 2]))]
        three = (m >= 0).all(axis=1)
        f, e = F[three], m[three]
        out += [np.column_stack((f[:, 0], e[:, 0], e[:, 2])), np.column_stack((e[:, 0], f[:, 1], e[:, 1])),
                np.column_stack((e[:, 2], e[:, 1], f[:, 2])), e]
        mesh = Mesh(np.vstack((P, mid)), np.vstack((N, n)), np.vstack((mesh.uv, (mesh.uv[a] + mesh.uv[b]) / 2)), np.vstack(out))
    return mesh


def rims(mesh, least=8):
    """The open edges of a mesh as closed loops of point indices, in the order of its faces' sides."""
    key = np.unique(np.round(mesh.p, 7), axis=0, return_inverse=True)[1].reshape(-1)       # points the cut wrote twice
    F = key[mesh.f]
    sides = np.concatenate((F[:, [0, 1]], F[:, [1, 2]], F[:, [2, 0]]))
    raw = np.concatenate((mesh.f[:, [0, 1]], mesh.f[:, [1, 2]], mesh.f[:, [2, 0]]))
    sides, raw = sides[sides[:, 0] != sides[:, 1]], raw[sides[:, 0] != sides[:, 1]]
    code = sides[:, 0] * (key.max() + 1) + sides[:, 1]
    back = sides[:, 1] * (key.max() + 1) + sides[:, 0]
    open_ = ~np.isin(code, back)
    follow = {int(a): (int(b), int(r)) for (a, b), r in zip(sides[open_], raw[open_][:, 0])}
    loops = []
    while follow:
        start = next(iter(follow))
        loop, at = [], start
        while at in follow:
            at, point = follow.pop(at)
            loop.append(point)
        if len(loop) >= least and at == start:
            loops.append(np.array(loop))
    return loops


def bead(mesh, loop, half_width, height, rows=5):
    """A round-topped gasket along one rim of `mesh`, seated on its skin."""
    P, N = mesh.p[loop], mesh.n[loop]
    keep = np.linalg.norm(P - np.roll(P, 1, axis=0), axis=1) > 1e-5
    P, N = P[keep], N[keep]
    t = np.roll(P, -1, axis=0) - np.roll(P, 1, axis=0)
    t /= np.linalg.norm(t, axis=1, keepdims=True)
    side = np.cross(N, t)
    angle = np.linspace(math.pi, 0, rows)
    R = np.stack([P + side * half_width * math.cos(a) + N * (height * math.sin(a) - .0004) for a in angle])
    n = np.stack([side * math.cos(a) + N * math.sin(a) for a in angle])
    R, n = np.concatenate((R, R[:, :1]), axis=1), np.concatenate((n, n[:, :1]), axis=1)
    strip = grid(R, outward=np.zeros(3), closed_v=True)
    if np.sum(strip.n.reshape(R.shape) * n) < 0:
        strip = strip.inward()
    return Mesh(strip.p, n, strip.uv, strip.f)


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
    (-1.900, .905, 1.086, 0.080, .990, 2.05),
    (-2.120, .958, 1.086, 0.058, 1.018, 2.00),
    (-2.300, .996, 1.084, 0.040, 1.038, 2.00),
    (-2.420, 1.026, 1.078, 0.024, 1.052, 2.00),
    (-2.460, 1.054, 1.054, 0.000, 1.054, 2.00),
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
    extra = max(stations // 8, 3)                    # the cone's tip rounds in over a short length: rows for it
    x = np.concatenate((x[x > -2.16], TAIL_X + .30 * (1 - np.sin(np.linspace(0, math.pi / 2, extra)))))
    stations = len(x)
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
JAMB = .0098                                 # the opening's jamb and the door's edge, 21 mm deep: to just behind the cabin's lining (24 mm)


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


# panel lines, a few millimetres wide, cut into the skin: negative on the line
LINE = .0007                                  # half width (units: 3 mm across)
BELLY_HATCHES = ((.860, 1.130, .020, .185), (1.170, 1.440, .020, .185), (-.500, -.260, -.090, .090))    # x, |z|: battery
                                                                                                    # packs, equipment
SIDE_HATCHES = ((2.235, 2.405, .405, .520), (-.475, -.310, .845, .965))       # x, y: avionics in the nose, aft bay
CHARGE_DOOR = (-.255, -.150, .700, .800)      # port side
FRAMES = (-.640, -1.880)                       # the aft fuselage's production joint and the tail cone's


def cut_lines(mesh, fields):
    """Cut a narrow line along the zero of each signed field: (the lines, the rest of the mesh)."""
    lines = []
    for field in fields:
        inside, rest = split(mesh, field(mesh.p) + LINE)
        line, rest = split(rest, field(rest.p) - LINE)
        lines.append(line)
        mesh = Mesh.join([inside, rest]).compact()
    return Mesh.join(lines), mesh


def hatch_field(p):
    """Negative inside a hatch or door of the skin (doors and windows apart)."""
    x, y, z = p.T
    yw = section(x)[3]
    under, side = y < .36 + np.maximum(-x, 0) * .55, np.abs(y - yw) < .32
    boxes = [np.where(under, _rounded_box(x, np.abs(z) if a[2] > 0 else z, a, .022), 1.) for a in BELLY_HATCHES]
    boxes += [np.where(side, _rounded_box(x, y, a, .018), 1.) for a in SIDE_HATCHES]
    boxes.append(np.where(side & (z < 0), _rounded_box(x, y, CHARGE_DOOR, .018), 1.))
    return np.min(boxes, axis=0)


def frame_fields():
    return [lambda p, x=x: p[:, 0] - x for x in FRAMES]


LANDING_LIGHT = (2.330, .030, .0205)          # x, |z| and radius of the two lamps under the nose


def landing_light_field(p):
    x, z, r = LANDING_LIGHT
    return np.where(p[:, 1] < .36, np.hypot(p[:, 0] - x, np.abs(p[:, 2]) - z), 1.) - r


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
    per = count // 8
    out = []
    corners = ((x1 - r, y0 + r, -math.pi / 2), (x1 - r, y1 - r, 0.), (x0 + r, y1 - r, math.pi / 2), (x0 + r, y0 + r, math.pi))
    for k, (cx, cy, a0) in enumerate(corners):
        t = np.linspace(a0, a0 + math.pi / 2, per + 1)
        out.append(np.column_stack((cx + r * np.cos(t), cy + r * np.sin(t))))
        nx, ny, a1 = corners[(k + 1) % 4]                      # the straight run on to the next corner follows the skin
        a, b = out[-1][-1], np.array([nx + r * math.cos(a1), ny + r * math.sin(a1)])
        out.append(a + (b - a) * np.linspace(0, 1, per + 1)[1:-1, None])
    pts = np.vstack(out)
    return np.vstack((pts, pts[:1]))


def door_band(side, grow, depth, count=120):
    """A band from the skin inward along the door's outline: the jamb of the opening or the edge of the door."""
    xy = door_outline(grow, count)
    outer = skin_z(xy[:, 0], xy[:, 1])
    rings = np.stack([np.column_stack((xy[:, 0], xy[:, 1], side * (outer - depth * k))) for k in (0, 1)])
    centre = [(DOOR[0] + DOOR[1]) / 2, (DOOR[2] + DOOR[3]) / 2, side * .2]
    band = grid(rings, outward=centre, closed_v=True)
    return band


def door_seal(side, count=120):
    """The door's rubber seal: a round lip on the door's edge that closes the gap to the jamb a finger's width in."""
    inner, outer = door_outline(-DOOR_GAP, count), door_outline(DOOR_GAP, count)
    rows = []
    for t, depth in ((-.6, .0088), (-.6, .0082), (0., .0064), (.5, .0056), (1., .0064), (1.05, .0094)):
        xy = inner + (outer - inner) * t
        rows.append(np.column_stack((xy, side * (skin_z(xy[:, 0], xy[:, 1]) - depth))))
    P = np.asarray(rows)
    mesh = grid(P, outward=np.zeros(3))
    return mesh if np.sum(mesh.n.reshape(P.shape)[3, :, 2]) * side > 0 else mesh.inward()


# ---- lifting surfaces -------------------------------------------------------------------------------------------
# A moving surface turns about the middle of its own round nose. The fixed skin ends in two thin lips just ahead of the
# hinge, with a dark cove behind them that keeps the same gap all the way round the nose, so the slot stays closed to
# the eye at any deflection the record allows.
HINGE_BEHIND = .035               # hinge line behind the cove's front, as a share of the chord (the rig's nodes)
COVE_GAP, LIP_GAP = .0045, .0012  # between nose and cove wall, and between nose and lip (share of the chord)
END_GAP = .0030                   # between a moving surface's end and the fixed rib beside it (units: 6 mm)


def _surfaces(foil):
    half = len(foil) // 2
    return foil[:half + 1][::-1], foil[half:]


def _surface_at(foil, xc):
    upper, lower = _surfaces(foil)
    return float(np.interp(xc, upper[:, 0], upper[:, 1])), float(np.interp(xc, lower[:, 0], lower[:, 1]))


def section_points(foil, le, chord, twist_deg, normal_up, chord_dir, pivot=.25):
    t = math.radians(twist_deg)
    c, s = math.cos(t), math.sin(t)
    x = (foil[:, 0] - pivot) * chord
    y = foil[:, 1] * chord
    along = x * c + y * s
    up = -x * s + y * c
    origin = np.asarray(le, float) + pivot * chord * np.asarray(chord_dir, float)
    return origin + np.outer(along, chord_dir) + np.outer(up, normal_up)


SKIN_EDGE, RIB_INSET, TUBE_RADIUS = .0015 * M, .005 * M, .012 * M      # the end of a moving surface and its hinge tube


def _band(outer, inner, normal):
    """The flat strip between two rings of equal length, facing `normal`."""
    n = len(outer)
    i = np.arange(n - 1)
    f = np.vstack((np.column_stack((i, i + 1, i + 1 + n)), np.column_stack((i, i + 1 + n, i + n))))
    p = np.vstack((outer, inner))
    a, b, c = (p[f[:, k]] for k in range(3))
    if np.sum(np.cross(b - a, c - a) @ normal) < 0:
        f = f[:, ::-1]
    return Mesh(p, np.tile(normal, (len(p), 1)), np.zeros((len(p), 2)), f)


class Surface:
    """What the wing and the V tail share: sections at a span station, a skin, and moving parts cut out of it."""

    @classmethod
    def place(cls, t, foil):
        le, chord, chord_dir, up, _ = cls.frame(t)
        return section_points(np.asarray(foil, float), le, chord, cls.twist(t), up, chord_dir)

    @classmethod
    def nose(cls, t):
        """Hinge point and nose radius in the section's own frame (shares of the chord)."""
        h = cls.FLAP_FROM + HINGE_BEHIND
        upper, lower = _surface_at(cls.foil(t), h)
        return np.array([h, (upper + lower) / 2]), (upper - lower) / 2

    @classmethod
    def hinge(cls, t):
        return cls.place(t, cls.nose(t)[0][None])[0]

    @classmethod
    def lip(cls, t):
        return cls.FLAP_FROM + HINGE_BEHIND - cls.nose(t)[1] * math.tan(math.radians(23))

    @classmethod
    def chart(cls, p):
        """Points in the frame of the section through them: station, chord share, height over the chord line (both shares of the
        chord), chord and thickness."""
        t = cls.station(p)
        chord, thick, twist = cls.measure(t)
        x = cls.lead(t, chord) - p[:, 0]
        up = np.sum((p - cls.root(t)) * cls.upward(t), axis=1)
        s, c = np.sin(np.radians(twist)), np.cos(np.radians(twist))
        along = x - .25 * chord
        return t, (along * c - up * s) / chord + .25, (along * s + up * c) / chord, chord, thick

    @classmethod
    def distance(cls, p, count=161):
        """Signed distance to the skin (the surface's moving parts at rest), within each point's own section."""
        t, x, y, chord, thick = cls.chart(p)
        flat = naca(cls.CAMBER, 0., count)
        ring = flat[None] + (naca(cls.CAMBER, 1., count) - flat)[None] * thick[:, None, None]
        q = np.column_stack((x, y))[:, None]
        a, d = ring[:, :-1], np.diff(ring, axis=1)
        s = np.clip(np.sum((q - a) * d, axis=2) / np.maximum(np.sum(d * d, axis=2), 1e-18), 0, 1)
        far = np.linalg.norm(q - a - d * s[..., None], axis=2).min(axis=1)
        y0, y1 = a[..., 1], a[..., 1] + d[..., 1]
        over = (y0 > q[..., 1]) != (y1 > q[..., 1])
        with np.errstate(divide="ignore", invalid="ignore"):
            cross = a[..., 0] + d[..., 0] * (q[..., 1] - y0) / (y1 - y0)
        inside = (over & (q[..., 0] < cross)).sum(axis=1) % 2 == 1
        return np.where(inside, -far, far) * chord

    @classmethod
    def above(cls, p):
        """Height over the section's chord line, carried on ahead of the leading and behind the trailing edge."""
        _, _, y, chord, _ = cls.chart(p)
        return y * chord

    @classmethod
    def room(cls, p):
        """How far a skin may dip into the section here without coming out on its other side: nothing at the trailing edge."""
        _, x, _, chord, thick = cls.chart(p)
        x = np.clip(x, .02, 1)
        return 2 * thick * chord * np.maximum(.2969 * np.sqrt(x) - .126 * x - .3516 * x ** 2 + .2843 * x ** 3 - .1036 * x ** 4, 0)

    @classmethod
    def within(cls, t, xc, depth, hand=1):
        """A point just under the skin at chord share xc of station t: below the chord (hand 1) or above it (-1)."""
        chord = cls.frame(t)[1]
        xc = float(np.clip(xc, depth / chord, 1 - 6 * depth / chord))
        upper, lower = _surface_at(cls.foil(t, 161), xc)
        middle, half = (upper + lower) / 2, max((upper - lower) / 2 - depth / chord, 0)
        return cls.place(t, [[xc, middle - hand * half]])[0]

    @classmethod
    def skin(cls, ts, zones, fore=20, aft=6):
        """The whole skin as one loft over the stations `ts`; behind the lips it is left out in the moving zones."""
        rows, lips = [], None
        for t in ts:
            foil, lip = cls.foil(t, 161), cls.lip(t)
            sides = []
            for side in _surfaces(foil):
                k = np.arange(len(side), dtype=float)
                at = np.interp(np.linspace(lip, 1, aft), side[8:, 0], k[8:])
                at = np.concatenate((at[0] * np.linspace(0, 1, fore) ** 1.15, at[1:]))
                sides.append(np.column_stack((np.interp(at, k, side[:, 0]), np.interp(at, k, side[:, 1]))))
            rows.append(cls.place(t, np.vstack((sides[0][::-1], sides[1][1:]))))
        P = np.asarray(rows)
        P[:, -1] = P[:, 0]
        mesh = grid(P, closed_v=True, sharp=True)
        cols = P.shape[1]
        r, c = mesh.f // cols, mesh.f % cols
        behind = (c.max(axis=1) <= aft - 1) | (c.min(axis=1) >= cols - aft)
        middle = np.asarray(ts)[r].mean(axis=1)
        gone = np.zeros(len(mesh.f), bool)
        for a, b in zones:
            gone |= behind & (middle > a) & (middle < b)
        return Mesh(mesh.p, mesh.n, mesh.uv, mesh.f[~gone]).compact(), P

    @classmethod
    def cove(cls, ts, count=13):
        """The dark wall behind the lips, the same distance from the nose all round."""
        rows = []
        for t in ts:
            foil = cls.foil(t, 161)
            (hx, hy), r = cls.nose(t)
            lip = cls.lip(t)
            yu, yl = _surface_at(foil, lip)
            a0 = math.atan2(hx - lip, yu - hy)
            a1 = math.atan2(hx - lip, yl - hy)
            a = np.linspace(a0, a1, count)
            open_ = smoothstep(0, math.radians(18), np.minimum(a - a0, a1 - a))
            rho = r + LIP_GAP + (COVE_GAP - LIP_GAP) * open_
            arc = np.column_stack((hx - rho * np.sin(a), hy + rho * np.cos(a)))
            rows.append(cls.place(t, np.vstack(([[lip, yu]], arc, [[lip, yl]]))))
        P = np.asarray(rows)
        return grid(P, outward=P.reshape(-1, 3).mean(axis=0) + [10, 0, 0])

    @classmethod
    def rib(cls, t, normal):
        """The fixed end wall beside a moving surface: the section behind the lip."""
        foil, lip = cls.foil(t, 161), cls.lip(t)
        upper, lower = _surfaces(foil)
        xs = np.linspace(lip - .004, 1, 12)
        outline = np.vstack((np.column_stack((xs, np.interp(xs, upper[:, 0], upper[:, 1])))[::-1],
                             np.column_stack((xs, np.interp(xs, lower[:, 0], lower[:, 1])))[:-1]))
        return fan(cls.place(t, outline), normal)

    @classmethod
    def moving(cls, ts, count=9, nose=11):
        """The surface between the stations: skin behind the hinge, half-round nose about the hinge, closed ends."""
        rows = []
        for t in ts:
            foil = cls.foil(t, 161)
            upper, lower = _surfaces(foil)
            (hx, hy), r = cls.nose(t)
            xs = hx + (1 - hx) * np.linspace(0, 1, count) ** 1.15
            a = np.linspace(0, math.pi, nose)[1:-1]
            rows.append(cls.place(t, np.vstack((
                np.column_stack((xs, np.interp(xs, upper[:, 0], upper[:, 1])))[::-1],
                np.column_stack((hx - r * np.sin(a), hy + r * np.cos(a))),
                np.column_stack((xs, np.interp(xs, lower[:, 0], lower[:, 1])))))))
        P = np.asarray(rows)
        P[:, -1] = P[:, 0]
        return Mesh.join([grid(P, closed_v=True, sharp=True), cls.end(ts[0], P[0], -1), cls.end(ts[-1], P[-1], 1)])

    @classmethod
    def end(cls, t, ring, way):
        """A moving surface's end toward the tip (way 1) or the root (-1): the skin's edge, and the closing rib set in from it."""
        chord, span = cls.frame(t)[1], cls.frame(t)[4] * way
        middle = cls.place(t, naca(cls.CAMBER, 0., 161))                 # each point draws in toward the chord line
        to = middle[np.argmin(np.linalg.norm(ring[:, None] - middle[None], axis=2), axis=1)] - ring
        far = np.linalg.norm(to, axis=1, keepdims=True)
        lip = ring + to * np.minimum(SKIN_EDGE / np.maximum(far, 1e-9), 1)
        deep = lip - span * RIB_INSET
        wall = grid(np.asarray([lip, deep]), closed_v=True).inward()
        return Mesh.join([_band(ring, lip, span), wall, fan(deep[:-1], span)])

    @classmethod
    def movable(cls, t0, t1, step, gap):
        """(moving mesh, its cove and end ribs, hinge point at mid-span, hinge axis)."""
        rows = max(int(round((t1 - t0) / step)), 3) + 1
        body = cls.moving(np.linspace(t0 + gap, t1 - gap, rows))
        span = cls.frame(t0)[4]
        a, b = cls.hinge(t0), cls.hinge(t1)
        along = (b - a) / np.linalg.norm(b - a)
        reach, tubes = gap * np.linalg.norm(b - a) / (t1 - t0) + 1.2 * RIB_INSET, []        # the hinge tube over the gap at either end
        for start, way, t in ((a, 1, t0), (b, -1, t1)):
            radius = min(TUBE_RADIUS, .75 * cls.nose(t)[1] * cls.frame(t)[1])
            tubes.append(tube([start - along * way * .002, start + along * way * reach], [radius, radius], 14))
        fixed = Mesh.join([cls.cove(np.linspace(t0, t1, rows)), *tubes]), Mesh.join([cls.rib(t0, span), cls.rib(t1, -span)])
        return body, fixed, (a + b) / 2, (b - a) / np.linalg.norm(b - a)


# ---- the wing ---------------------------------------------------------------------------------------------------
class Wing(Surface):
    """The tapered high wing (starboard half; mirror it for port): 15.0 m span and 35 m2, the area the flight model
    flies with; a straight trailing edge for the flaps, the leading edge swept about 4 degrees; the mean chord's
    quarter point 0.15 m ahead of the rotor rows' centre, where the flight model puts the wing. The two halves run into
    each other over a 1.2 m centre section with the dihedral and the taper rounded out, not in a ridge."""
    TIP = 7.5 * M                     # a 15.0 m span
    ROOT_CHORD, TIP_CHORD = 2.85 * M, 1.82 * M      # 35.0 m2: the flight model's wing (amvlab_tiltrotor_config.hpp)
    TRAILING_X = -.3288               # straight trailing edge: the mean chord's quarter point 0.15 m ahead of the
                                      # rotor rows' centre, where the flight model puts the wing
    ROOT_Y = 1.284                    # chord line at the root; dihedral through the boom lines (3.3 degrees)
    DIHEDRAL = .0578
    CENTRE = .28                      # half width of the centre section the two halves blend over
    FLAP_FROM = .72                   # moving and fixed surfaces: the aft 28 % of the chord
    FLAP = (.445, 1.105)              # the fixed flap inboard (fuselage to the inner boom)
    FLAPERON = (1.300, 2.860)         # the flaperon between the booms: the rig's EVTOL_aileron_*
    TIP_ROUND = .060

    @classmethod
    def out(cls, z):
        """Distance outboard as dihedral and taper see it: |z|, rounded to a parabola over the centre section."""
        z = np.abs(np.asarray(z, float))
        return np.where(z < cls.CENTRE, z * z / (2 * cls.CENTRE) + cls.CENTRE / 2, z)

    @classmethod
    def chord(cls, z):
        return cls.ROOT_CHORD + (cls.TIP_CHORD - cls.ROOT_CHORD) * np.clip(cls.out(z) / cls.TIP, 0, 1)

    @classmethod
    def height(cls, z):
        return cls.ROOT_Y + cls.DIHEDRAL * cls.out(z)

    @classmethod
    def twist(cls, z):
        return 1.5 - 2.5 * float(np.clip(cls.out(z) / cls.TIP, 0, 1))

    @classmethod
    def thickness(cls, z):
        return .150 - .030 * float(np.clip(cls.out(z) / cls.TIP, 0, 1))

    @classmethod
    def shrink(cls, z):
        t = (abs(z) - (cls.TIP - cls.TIP_ROUND)) / cls.TIP_ROUND
        return max(math.sqrt(max(1 - t * t, 0)), .05) if t > 0 else 1.

    @classmethod
    def foil(cls, z, count=41):
        foil = naca(.030, cls.thickness(z), count)
        return foil * [1, cls.shrink(z)]

    @classmethod
    def frame(cls, z):
        """Leading edge point, chord, unit chord direction, unit thickness direction, unit span at station z."""
        slope = cls.DIHEDRAL * float(np.clip(z / cls.CENTRE, -1, 1))
        span = np.array([0, slope, 1.]) / math.hypot(slope, 1)
        chord_dir = np.array([-1., 0, 0])
        up = np.array([0, span[2], -span[1]])
        c = float(cls.chord(z))
        le = np.array([cls.TRAILING_X + c, float(cls.height(z)), z])
        s = cls.shrink(z)
        if s < 1:
            le, c = le + chord_dir * c * (1 - s) * .45, c * (.55 + .45 * s)
        return le, c, chord_dir, up, span

    CAMBER = .030

    @classmethod
    def station(cls, p):
        z = np.abs(p[:, 2])
        for _ in range(3):
            slope = cls.DIHEDRAL * np.clip(z / cls.CENTRE, -1, 1)
            z = np.maximum(np.abs(p[:, 2]) + slope * (p[:, 1] - cls.height(z)), 0)
        return z

    @classmethod
    def measure(cls, z):
        share = np.clip(cls.out(z) / cls.TIP, 0, 1)
        return cls.chord(z), .150 - .030 * share, 1.5 - 2.5 * share

    @classmethod
    def lead(cls, z, chord):
        return cls.TRAILING_X + chord

    @classmethod
    def root(cls, z):
        return np.column_stack((0 * z, cls.height(z), z))

    @classmethod
    def upward(cls, z):
        slope = cls.DIHEDRAL * np.clip(z / cls.CENTRE, -1, 1)
        return np.column_stack((0 * z, np.ones_like(z), -slope)) / np.hypot(slope, 1)[:, None]

    @classmethod
    def lower_y(cls, x, z):
        """Height of the wing's lower surface at (x, z), or nan outside the chord."""
        lower = cls.place(z, _surfaces(cls.foil(float(z), 61))[1])[::-1]
        x = np.asarray(x, float)
        return np.where((x >= lower[0, 0]) & (x <= lower[-1, 0]), np.interp(x, lower[:, 0], lower[:, 1]), np.nan)

    @classmethod
    def share(cls, p):
        """Chord share of points on the skin (0 at the leading edge)."""
        chord = cls.chord(p[:, 2])
        return (cls.TRAILING_X + chord - p[:, 0]) / chord


def wing(step=.05, fore=20, aft=6):
    """The wing: {'skin' (both sides, one loft), 'cove', 'ribs', 'flap' (fixed, starboard), 'flaperon': (Mesh, hinge
    point, hinge axis) (starboard)}; mirror what is starboard only."""
    W = Wing
    half = [0.]
    for a, b in zip((0., *W.FLAP, *W.FLAPERON), (*W.FLAP, *W.FLAPERON, W.TIP - W.TIP_ROUND)):
        half.extend(np.linspace(a, b, max(int(round((b - a) / step)), 2) + 1)[1:])
    half.extend(W.TIP - W.TIP_ROUND + W.TIP_ROUND * np.sin(np.linspace(0, math.pi / 2, 9))[1:])
    ts = np.concatenate((-np.array(half[:0:-1]), half))
    zones = [W.FLAP, W.FLAPERON]
    skin, P = W.skin(ts, zones + [(-b, -a) for a, b in zones], fore, aft)
    out = {"skin": Mesh.join([skin, fan(P[0, :-1], [0, 0, -1]), fan(P[-1, :-1], [0, 0, 1])])}
    flap, fixed_a, _, _ = W.movable(*W.FLAP, step, END_GAP)
    flaperon, fixed_b, point, axis = W.movable(*W.FLAPERON, step, END_GAP)
    out.update(flap=flap, flaperon=(flaperon, point, axis), cove=Mesh.join([fixed_a[0], fixed_b[0]]),
               ribs=Mesh.join([fixed_a[1], fixed_b[1]]))
    return out


def wing_line_fields():
    """The wing's panel lines, each a signed field of the points: the leading edge strip from the fuselage's fairing
    out, the tip cap, the inspection covers underneath."""
    def lead(p):
        return np.maximum((Wing.share(p) - .105) * Wing.chord(p[:, 2]), .43 - np.abs(p[:, 2]))

    def tip(p):
        return Wing.TIP - .115 - np.abs(p[:, 2])

    def covers(p):
        xc, out, chord = Wing.share(p), np.abs(p[:, 2]), Wing.chord(p[:, 2])
        middle = Wing.height(p[:, 2]) + .0 * xc
        r = np.min([np.hypot((xc - .40) * chord / 1.7, out - z) - .024 for z in WING_COVERS], axis=0)
        return np.where(p[:, 1] < middle, r, 1.)
    return [lead, tip, covers]


WING_COVERS = (.62, .92, 1.52, 1.90, 2.28, 2.66)
NAV_LIGHT = (.022, .070)                      # how far aft round the leading edge and inboard from the tip the lens runs


def nav_light_field(p):
    """Negative on the lens flush in each tip's leading edge."""
    le = Wing.TRAILING_X + Wing.chord(p[:, 2])
    inboard = Wing.TIP - np.abs(p[:, 2])
    return np.maximum(le - p[:, 0] - NAV_LIGHT[0] - .10 * np.maximum(.04 - inboard, 0), inboard - NAV_LIGHT[1])


CANOES = {"flap": (.600, .950), "flaperon": (1.440, 2.080, 2.720)}


def canoe(z, rows=8, cols=16):
    """The fairing under one flap hinge, split at the hinge: (fixed half, moving half, hinge arm). The split opens
    downward by 22 degrees, room for the surface's 20."""
    W = Wing
    c = float(W.chord(z))
    h = W.hinge(z)
    lower = float(W.lower_y(h[0], z))
    ahead = float(W.lower_y(h[0] + .10, z))
    slope = math.atan2(ahead - lower, .10)
    r = W.nose(z)[1] * c
    body = ellipsoid((0, 0, 0), (.150, .046, .0190), rows, cols, 2.2)
    body.p[:, 0] = np.where(body.p[:, 0] < 0, body.p[:, 0] * 1.05, body.p[:, 0])
    body = body.turned(rotation([0, 0, 1], math.degrees(slope)), [0, 0, 0])
    body.p += [h[0] + .012, lower + .002, z]
    d, below = body.p[:, 0] - h[0], h[1] - body.p[:, 1]
    fixed, _ = split(body, -np.minimum(d - .0025, np.hypot(d, below) - r - .004))
    moving, _ = split(body, d + .0025 + math.tan(math.radians(22)) * np.maximum(below - r * .2, 0))
    closed = []
    for part in (fixed, moving):
        caps = [fan(part.p[loop], [-1, 0, 0] if part is fixed else [1, 0, 0]) for loop in rims(part)]
        closed.append(Mesh.join([part, *caps]))
    y = lower - .020
    arm = Mesh.join([tube([h + [.030, y - h[1], 0], h + [.006, y - h[1], 0], h], [.0075, .0075, .0075], 10, lean=[0, 0, 1])])
    return closed[0], closed[1], arm


# ---- V tail -------------------------------------------------------------------------------------------------------
class Tail(Surface):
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
    def shrink(cls, t):
        k = (t - .965) / .035
        return max(math.sqrt(max(1 - k * k, 0)), .05) if k > 0 else 1.

    @classmethod
    def frame(cls, t):
        le = cls.ROOT + cls.DIRECTION * cls.LENGTH * t + np.array([-cls.SWEEP * t, 0, 0])
        chord = cls.ROOT_CHORD + (cls.TIP_CHORD - cls.ROOT_CHORD) * t
        chord_dir = np.array([-1., 0, 0])
        up = np.array([0, cls.DIRECTION[2], -cls.DIRECTION[1]])
        s = cls.shrink(t)
        if s < 1:
            le, chord = le + chord_dir * chord * (1 - s) * .4, chord * (.6 + .4 * s)
        return le, chord, chord_dir, up, cls.DIRECTION

    CAMBER = 0.

    @classmethod
    def station(cls, p):
        return (p - cls.ROOT) @ cls.DIRECTION / cls.LENGTH

    @classmethod
    def measure(cls, t):
        return cls.ROOT_CHORD + (cls.TIP_CHORD - cls.ROOT_CHORD) * t, .110 - .020 * t, 0 * t

    @classmethod
    def lead(cls, t, chord):
        return cls.ROOT[0] - cls.SWEEP * t

    @classmethod
    def root(cls, t):
        return cls.ROOT + cls.DIRECTION * (cls.LENGTH * t)[:, None]

    @classmethod
    def upward(cls, t):
        return np.tile([0, cls.DIRECTION[2], -cls.DIRECTION[1]], (len(t), 1))

    @staticmethod
    def twist(t):
        return 0.

    @classmethod
    def thickness(cls, t):
        return .110 - .020 * t

    @classmethod
    def foil(cls, t, count=41):
        return naca(0., cls.thickness(t), count) * [1, cls.shrink(t)]


def tail_half(step=.05, fore=16, aft=6):
    """The starboard panel: {'skin', 'cove', 'ribs', 'surface': (Mesh, hinge point, hinge axis)}. It starts inside the
    tail cone; tail_fairing() closes the corner between them."""
    T = Tail
    a, b = T.SURFACE
    step = step / T.LENGTH
    ts = np.concatenate((np.linspace(0., a, 4), np.linspace(a, b, max(int(round((b - a) / step)), 3) + 1)[1:],
                         np.linspace(b, .965, 3)[1:], .965 + .035 * np.sin(np.linspace(0, math.pi / 2, 8))[1:]))
    skin, P = T.skin(ts, [T.SURFACE], fore, aft)
    surface, fixed, point, axis = T.movable(a, b, step, END_GAP / T.LENGTH)
    return {"skin": Mesh.join([skin, fan(P[-1, :-1], T.DIRECTION)]), "cove": fixed[0], "ribs": fixed[1],
            "surface": (surface, point, axis)}


# ---- fairings: one skin running into another ------------------------------------------------------------------------
# A fairing is the smooth union of what it joins: signed distances to the skins, and to a streamlined core where a lifting
# surface stands off its body, blended with their curvature carried on. A ring of points between a loop on the lifting surface
# and a loop on the body is drawn onto that surface; its normals are the field's own, so light runs over the joint
# without a ridge. Where only one skin is near, the fairing dips SUNK under it: nothing ends in a step or a seam.
SUNK = {"near": .0010, "far": .0024}


def union(a, b, k):
    """The smaller of two distances, the corner between them filled over the width k (second derivatives run through)."""
    h = np.maximum(k - np.abs(a - b), 0) / k
    return np.minimum(a, b) - h ** 3 * k / 6


def common(a, b, k):
    return -union(-a, -b, k)


def _gauge(y, z, half_y, half_z, n):
    """Distance to a superellipse, by its gauge over the gauge's slope."""
    a, b = np.abs(z) / half_z + 1e-9, np.abs(y) / half_y + 1e-9
    r = (a ** n + b ** n) ** (1 / n)
    slope = r ** (1 - n) * np.hypot(a ** (n - 1) / half_z, b ** (n - 1) / half_y)
    return (r - 1) / slope


def fuselage_distance(p):
    yb, yt, hw, yw, n = section(np.clip(p[:, 0], TAIL_X + .02, NOSE_X - .02))
    return _gauge(p[:, 1] - yw, p[:, 2], np.where(p[:, 1] >= yw, yt - yw, yw - yb), hw, n)


def core(p, middle, half_width, top, corner, flare):
    """A streamlined body between two skins: `half_width` about z = middle at its `top`, its flanks spreading by `flare`
    on the way down."""
    flank = (np.abs(p[:, 2] - middle) - half_width - flare * (top - p[:, 1])) / math.hypot(1, flare)
    return common(flank, p[:, 1] - top, corner)


def fuselage_point(x, theta):
    """Skin point at station x, `theta` degrees round from the crown to starboard."""
    yb, yt, hw, yw, n = (float(v) for v in section(x))
    c, s = math.cos(math.radians(theta)), math.sin(math.radians(theta))
    return np.array([x, yw + (yt - yw if c >= 0 else yw - yb) * math.copysign(abs(c) ** (2 / n), c), hw * math.copysign(abs(s) ** (2 / n), s)])


def boom_point(index_front, x, angle):
    """A boom's skin at station x, `angle` degrees round from the top toward +Z."""
    _, fy, fz = HINGES[index_front]
    e = 2 / BOOM_EXPONENT
    c, s = math.cos(math.radians(angle)), math.sin(math.radians(angle))
    return np.array([x, fy + BOOM_HALF_HEIGHT * math.copysign(abs(c) ** e, c), fz + BOOM_HALF_WIDTH * math.copysign(abs(s) ** e, s)])


def _crest(x, body, stations, tail_y, nose_y):
    """The top line of a core under a lifting surface: inside it from edge to edge, then down to the body's own line
    ahead of the leading and behind the trailing edge, setting off from just inside each."""
    tail, te, le, nose = stations
    line = tail_y + (nose_y - tail_y) * (np.clip(x, te, le) - te) / (le - te)
    a = np.where(x > (te + le) / 2, (x - le + .06) / (nose - le + .06), (te + .06 - x) / (te + .06 - tail))
    return line + (body - line) * smoothstep(0, 1, a) ** .85


def fading(bare, filled, p, ends, y, z, n, spread, m):
    """`filled` in the middle of a fairing's outer loop, `bare` body skin from the loop on, so that nothing ends in a step.
    y, z: height over the body's axis and distance from it, over its half height and half width."""
    c, s = np.maximum(y, 0) ** (n / 2), np.abs(z) ** (n / 2)
    around = np.degrees(np.arctan2(s, np.where(y > 0, c, -np.abs(y)))) / spread
    along = np.abs(p[:, 0] - sum(ends) / 2) / abs(ends[1] - ends[0]) * 2
    around = around / np.maximum(1 - np.minimum(along, .999) ** m, 1e-3) ** (1 / m)      # 1 on the loop at every station
    return filled + (bare - filled) * (1 - (1 - smoothstep(.55, .98, around)) * (1 - smoothstep(.86, .99, along)))


def _oval(t, m):
    """A point on the unit superellipse |a|^m + |b|^m = 1 at angle t: (a, b)."""
    c, s = math.cos(t), math.sin(t)
    return math.copysign(abs(c) ** (2 / m), c), math.copysign(abs(s) ** (2 / m), s)


def fairing(inner, outer, field, surface, body, rows, level, closed):
    """The skirt between two loops of points: `inner` hidden inside the lifting `surface`, `outer` on the `body` (a
    distance), the rows between them drawn onto field = 0."""
    t = np.linspace(0, 1, rows + 1) ** .9
    P = np.asarray(inner)[None] + (np.asarray(outer) - np.asarray(inner))[None] * t[:, None, None]
    shape = P.shape

    def slope(f, p, e=4e-4):
        return np.column_stack([(f(p + d) - f(p - d)) / (2 * e) for d in np.eye(3) * e])

    def target(p):
        f, a, b = field(p), surface.distance(p), body(p)
        sunk = np.where(a < b, np.minimum(surface.room(p), SUNK[level]), SUNK[level])
        return f + sunk * (1 - smoothstep(0, 4 * SUNK[level], np.minimum(a, b) - f))
    def settle(p, tries):
        for _ in range(tries):
            value = target(p)
            if np.abs(value).max() < 2e-5:
                break
            g = slope(target, p)
            step = value[:, None] * g / np.maximum(np.sum(g * g, axis=1), .15)[:, None]
            size = np.linalg.norm(step, axis=1, keepdims=True)
            p = p - step * np.minimum(1, .012 / np.maximum(size, 1e-12))
        return p
    P[1:] = settle(P[1:].reshape(-1, 3), 30).reshape(P[1:].shape)
    for turn in range(12):                               # evened out along the skin, so that no cell folds over another
        if closed:
            P[:, -1] = P[:, 0]
            before, after = np.roll(P[:, :-1], 1, axis=1), np.roll(P[:, :-1], -1, axis=1)
            before, after = (np.concatenate((q, q[:, :1]), axis=1) for q in (before, after))
            P[1:-1] = P[1:-1] * .4 + (P[:-2] + P[2:] + before[1:-1] + after[1:-1]) * .15
        else:
            P[1:-1, 1:-1] = P[1:-1, 1:-1] * .4 + (P[:-2, 1:-1] + P[2:, 1:-1] + P[1:-1, :-2] + P[1:-1, 2:]) * .15
        P[1:] = settle(P[1:].reshape(-1, 3), 30 if turn == 11 else 3).reshape(P[1:].shape)
    if closed:
        P[:, -1] = P[:, 0]
    mesh = grid(P, closed_v=closed)
    q = P.reshape(-1, 3)
    f, a, b = field(q), surface.distance(q), body(q)
    unit = lambda v: v / np.maximum(np.linalg.norm(v, axis=1, keepdims=True), 1e-12)
    bare = np.where((a < b)[:, None], unit(slope(surface.distance, q)), unit(slope(body, q)))
    share = 1 - smoothstep(SUNK[level], 5 * SUNK[level], np.minimum(a, b) - f)      # shaded as the skin where it goes under it
    n = unit(unit(slope(field, q)) * (1 - share)[:, None] + bare * share[:, None])
    n[:shape[1]] = n[shape[1]:2 * shape[1]]
    faces, tri = mesh.f, mesh.p[mesh.f]
    if np.sum(np.cross(tri[:, 1] - tri[:, 0], tri[:, 2] - tri[:, 0]) * n[faces].mean(axis=1)) < 0:
        faces = faces[:, ::-1]
    flat, tri = np.zeros_like(n), mesh.p[faces]
    for k in range(3):                                   # over a sharp edge the field's normal may point through the skin
        np.add.at(flat, faces[:, k], np.cross(tri[:, 1] - tri[:, 0], tri[:, 2] - tri[:, 0]))
    flat = unit(flat)
    n = np.where((np.sum(n * flat, axis=1) < .3)[:, None], flat, n)
    return Mesh(mesh.p, n, mesh.uv, faces)


def wing_fairing(columns=34, rows=9, level="near"):
    """The wing's root fairing (starboard half): from the crown ahead of the leading edge up to the wing's nose, a broad
    fillet between shoulder and lower skin, and a tail running out along the spine behind the trailing edge."""
    te, le, nose, tail = Wing.TRAILING_X, Wing.TRAILING_X + float(Wing.chord(0)), 1.42, -1.16
    nose_y, tail_y = float(Wing.height(0)) + .009, 1.2655
    ts = np.linspace(0, math.pi, 721)                    # the columns crowd where the loop turns at the two edges
    turn = np.cumsum(.010 + np.exp(-((ts - .62) / .30) ** 2) * .012 + np.exp(-((ts - 2.60) / .25) ** 2) * .008)
    turns = np.interp(np.linspace(0, 1, columns), (turn - turn[0]) / (turn[-1] - turn[0]), ts)

    def width(x):
        return pchip((tail, -.80, te, .10, .50, .80, le, 1.20, nose), (-.03, .095, .200, .245, .260, .250, .215, .120, -.03), x)

    def base(p):
        x, z = p[:, 0], p[:, 2]
        crown = section(x)[1]
        up = Wing.DIHEDRAL * (Wing.out(z) - Wing.CENTRE / 2)
        bare = fuselage_distance(p)
        _, yt, hw, yw, n = section(np.clip(x, TAIL_X + .02, NOSE_X - .02))
        full = union(bare, core(p, 0., width(x), _crest(x, crown, (tail, te, le, nose), tail_y, nose_y) + up, .09, .9), .13)
        return fading(bare, full, p, (tail, nose), (p[:, 1] - yw) / (yt - yw), z / hw, n, 66., 2.6)

    def field(p):
        k = pchip((te - .10, te + .02, .10, .55, le, le + .20), (.012, .020, .080, .110, .085, .060), p[:, 0])
        above = np.maximum(Wing.above(p) + .012, 0)
        return union(Wing.distance(p), base(p) + 40 * above ** 2, k)
    inner, outer = [], []
    for t in turns:
        a, b = _oval(t, 4.)
        inner.append(Wing.within(b * (float(width((te + le) / 2 + (le - te) / 2 * a)) + .055), (1 - a) / 2, .0035))
        a, b = _oval(t, 2.6)
        outer.append(fuselage_point((nose + tail) / 2 + (nose - tail) / 2 * a, 66 * b))
    return fairing(inner, outer, field, Wing, fuselage_distance, rows, level, False)


@functools.lru_cache(maxsize=None)
def boom_fairing(index_front, columns=44, rows=7, level="near"):
    """The pylon between a boom and the wing over it, one skin all round: a rounded nose ahead of the leading edge, fillets
    along both sides, a tail that runs out along the boom behind the trailing edge."""
    if index_front < 5:                       # port: the starboard one mirrored
        return boom_fairing(index_front + 4, columns, rows, level).mirrored()
    _, fy, zc = HINGES[index_front]
    te, le = Wing.TRAILING_X, Wing.TRAILING_X + float(Wing.chord(zc))
    nose, tail = le + .36, te - .465
    nose_y, tail_y = float(Wing.height(zc)) + .002, float(Wing.place(zc, [[1., 0.]])[0][1]) - .003
    crest = fy + BOOM_HALF_HEIGHT

    def width(x):
        return pchip((0, .16, .30, .55, .78, .90, 1), (-.012, .020, .036, .042, .040, .030, -.004), (x - tail) / (nose - tail))

    def boom_skin(p):
        return _gauge(p[:, 1] - fy, p[:, 2] - zc, BOOM_HALF_HEIGHT, BOOM_HALF_WIDTH, BOOM_EXPONENT)

    def base(p):
        x = p[:, 0]
        s = np.clip((x - tail) / (nose - tail), 0, 1)
        bare = boom_skin(p)
        full = union(bare, core(p, zc, width(x), _crest(x, crest - np.where(x > .3, .05, .025), (tail, te, le, nose), tail_y, nose_y), .026, .08), pchip((0, .25, .6, 1), (.022, .050, .065, .045), s))
        return fading(bare, full, p, (tail, nose), (p[:, 1] - fy) / BOOM_HALF_HEIGHT, (p[:, 2] - zc) / BOOM_HALF_WIDTH, BOOM_EXPONENT, 74., 2.4)

    def field(p):
        k = pchip((te - .06, te + .02, te + .30, le - .25, le, le + .15), (.010, .016, .050, .075, .060, .040), p[:, 0])
        above = np.maximum(Wing.above(p) + .010, 0)
        return union(Wing.distance(p), base(p) + 60 * above ** 2, k)
    inner, outer = [], []
    for t in np.linspace(0, 2 * math.pi, columns + 1):
        a, b = _oval(t, 3.)
        z = zc + b * (float(width((te + le) / 2 + (le - te) / 2 * a)) + float(pchip((-1, -.45, 0, .7, 1), (.030, .040, .060, .055, .045), a)))
        inner.append(Wing.within(z, (1 - a) / 2, .003))
        a, b = _oval(t, 2.4)
        outer.append(boom_point(index_front, (nose + tail) / 2 + (nose - tail) / 2 * a, 74 * b))
    return fairing(inner, outer, field, Wing, boom_skin, rows, level, True)


def tail_fairing(columns=56, rows=8, level="near"):
    """The root fairing of one V-tail panel (starboard) on the tail cone, all round it: a nose that runs forward into the
    cone, fillets on both faces, a bullet behind the trailing edge."""
    T = Tail

    def panel(p):
        """The panel, below its root rib swept forward into the spine and aft into the cone."""
        t, x, y, chord, _ = T.chart(p)
        low = np.clip(1.06 - t / T.SURFACE[0], 0, 1.4)            # nothing of it at the rib
        web = common(np.abs(y * chord) - .0052 * low ** .7, np.maximum((x - 1) * chord - .105 * low ** 2.2, (.6 - x) * chord), .006)
        strake = common(np.abs(y * chord) - .0130 * low ** .5, np.maximum(-x * chord - .15 * low ** 2, (x - .3) * chord), .022)
        return common(union(union(T.distance(p), web, .010), strake, .030), -(t + .06) * T.LENGTH, .010)

    def field(p):
        k = pchip((-2.38, -2.24, -2.05, -1.90, -1.75, -1.50), (.014, .030, .048, .060, .070, .075), p[:, 0])   # short of the paint line
        return union(fuselage_distance(p), union(panel(p), panel(p * [1, 1, -1]), .05), k)
    inner, outer = [], []
    for t in np.linspace(0, 2 * math.pi, columns + 1):
        a, b = _oval(t, 2.)
        xc = (1 - a) / 2
        station = .097 + .060 * max(1 - xc / .66, 0) ** 1.3         # short of the root rib along the ruddervator
        inner.append(T.within(station, xc, .0022, 1 if b >= 0 else -1))
        a, b = _oval(t, 2.3)
        x = -1.880 + .520 * a
        yb, yt, _, yw, n = (float(v) for v in section(x))        # down to just over the paint line, up to the crown
        down = min(max((yw - float(pchip(*zip(*PAINT_LINE), x)) - .014) / (yw - yb), 0), .5)
        low = 90 + math.degrees(math.asin(down ** (n / 2)))
        outer.append(fuselage_point(x, max(50 + ((low - 50) if b > 0 else 62) * b, 0)))      # on the crown it meets its mirror image
    return fairing(inner, outer, field, T, fuselage_distance, rows, level, True)


# ---- booms --------------------------------------------------------------------------------------------------------
BOOM_HALF_WIDTH = .068
BOOM_HALF_HEIGHT = .084
BOOM_EXPONENT = 2.3
BOOM_SKIN_END = .215 * M           # the painted skin stops this far short of each tilt axis: the machined end fitting
                                   # that carries the fork takes over (blender/amvlab_evtol_parts.py)


def boom(index_front, rows=26, around=40):
    """The boom under the wing from the front hinge (`index_front`) back to the rear one on the same line: the painted
    tube between the two end fittings; boom_fairing() carries it into the wing."""
    fx, fy, fz = HINGES[index_front]
    rear = {3: 2, 4: 1, 7: 6, 8: 5}[index_front]
    x0, x1 = HINGES[rear][0] + BOOM_SKIN_END, fx - BOOM_SKIN_END
    xs = np.linspace(x0, x1, rows)
    a = np.linspace(0, 2 * math.pi, around + 1)
    e = 2 / BOOM_EXPONENT
    c, s = np.cos(a), np.sin(a)
    zz, yy = np.sign(c) * np.abs(c) ** e, np.sign(s) * np.abs(s) ** e

    def ring(x, k):
        return np.column_stack((np.full_like(a, x), fy + BOOM_HALF_HEIGHT * k * yy, fz + BOOM_HALF_WIDTH * k * zz))
    P = np.asarray([ring(x, 1.) for x in xs])
    P[:, -1] = P[:, 0]
    body = grid(P, closed_v=True)
    # the skin's own thickness at each end, over the seal
    ends = []
    for x, inner, n in ((x0, x0 + .004, -1), (x1, x1 - .004, 1)):
        E = np.asarray([ring(x, 1.), ring(x, .965), ring(inner, .955)])
        E[:, -1] = E[:, 0]
        ends.append(grid(E, outward=[x - n * 1., fy, fz], closed_v=True))
    return Mesh.join([body, *ends])


# ---- the propellers (nacelles, spinners and hubs: blender/amvlab_evtol_parts.py) ---------------------------------------
SHANK = .0350 * M                          # radius of a blade's round root, inside its pitch bearing
BLADE_ROOT = .0585                         # where the blade starts, as a share of the radius (in the hub barrel)


def thrust_direction():
    """Every nacelle is drawn in cruise: thrust forward (+X), front ones pulling, rear ones pushing."""
    return np.array([1., 0, 0])


def spin_vector(index):
    """World spin axis of propeller `index` in cruise (right-hand): along the thrust when it turns counter-clockwise
    seen from above in hover, against it when clockwise."""
    return thrust_direction() * (1 if COUNTER_CLOCKWISE[index] else -1)


def blade(index, azimuth, stations=21, chord_points=11):
    """One blade of propeller `index` about the scene origin: thrust +X, `azimuth` from +Y toward +Z (cruise). A round
    shank out of the hub's pitch bearing runs through a cuff into a cambered, twisted section; the tip is swept back.
    UV: u is the radius (0 to 1), v runs round the section from the trailing edge, .5 at the leading edge."""
    R = ROTOR_RADIUS
    axis = thrust_direction()
    spin = spin_vector(index)
    radial = np.array([0., math.cos(azimuth), math.sin(azimuth)])
    motion = np.cross(spin, radial)                       # where the blade section is going: its leading edge side
    inner = max(stations // 3, 5)
    span = np.concatenate((np.linspace(BLADE_ROOT, .26, inner)[:-1],
                           .26 + .74 * np.sin(np.linspace(0, math.pi / 2, stations - inner + 1)) ** .85))
    span[-1] = 1.0
    chord_table = ((.085, .070), (.15, .086), (.24, .116), (.36, .128), (.55, .118), (.75, .098), (.90, .076), (.97, .056), (1.0, .026))
    rows = []
    for x in span:
        chord = float(pchip(*zip(*chord_table), x)) * R
        pitch = math.atan2(.27, max(x, .08)) + math.radians(3.0)
        thick = float(np.interp(x, [.26, .7, 1.], [.16, .095, .070]))
        foil = naca(float(np.interp(x, [.24, 1.], [.045, .025])), thick, chord_points)
        fore, up = (.32 - foil[:, 0]) * chord, foil[:, 1] * chord
        w = float(smoothstep(.105, .26, x))
        if w < 1:
            a = np.linspace(0, 2 * math.pi, len(foil))
            fore, up = w * fore - (1 - w) * SHANK * np.cos(a), w * up + (1 - w) * SHANK * np.sin(a)
        sweep = -.055 * R * smoothstep(.60, 1.0, x) ** 2           # the tip swept back against the motion
        chordwise = math.cos(pitch) * motion + math.sin(pitch) * axis     # LE -> forward and toward the thrust
        normal = -math.sin(pitch) * motion + math.cos(pitch) * axis
        centre = radial * x * R + motion * sweep
        rows.append(centre + np.outer(fore, chordwise) + np.outer(up, normal))
    P = np.asarray(rows)
    P[:, -1] = P[:, 0]
    uv = np.dstack((np.repeat(span[:, None], P.shape[1], 1), np.repeat(np.linspace(0, 1, P.shape[1])[None], len(span), 0)))
    skin = grid(P, uv=uv, closed_v=True)
    tip = fan(P[-1, :-1], radial)
    tip.uv[:] = (1.0, 0.)
    return Mesh.join([skin, tip])


def blade_phase(index):
    """Azimuth of the first blade as drawn. One blade of each outer propeller points straight outboard, so the span
    over the tips is exactly the record's extent."""
    phase = math.pi / 2 if HINGES[index][2] > 0 else -math.pi / 2
    if index not in (2, 3, 6, 7):
        phase += math.pi / BLADES * (.5 if index in FRONT else 1.5)
    return phase


def propeller(index, stations=21, chord_points=11):
    """All blades of propeller `index` about the origin (thrust +X)."""
    phase = blade_phase(index)
    return Mesh.join([blade(index, phase + 2 * math.pi * k / BLADES, stations, chord_points) for k in range(BLADES)])


def hub_point(index):
    hx, hy, hz = HINGES[index]
    along = HUB_FRONT if index in FRONT else -HUB_REAR
    return np.array([hx + along, hy, hz])


# ---- rotor sweeps --------------------------------------------------------------------------------------------------
# What a camera sees of a turning rotor: each blade smeared round behind itself while the shutter is open (as on the
# KP-2A and the VoloCity). An annulus over the blades' span, parked in the file and drawn by the flight rigs' shutter
# (rotor_spin.js): its alpha follows the share of each circle the chords cover, its texture coordinates where each point
# lies behind the nearer blade.
SWEEP_SHUTTER_S = 1 / 185
SWEEP_GAIN, SWEEP_MOST = .9, .40
SWEEP_RINGS = tuple(ROTOR_RADIUS * x for x in (.100, .13, .20, .32, .50, .70, .88, .97, 1.0))
SWEEP_TONE = ((0., (.115, .120, .128)), (.60, (.130, .135, .142)), (1., (.165, .170, .176)))


def sweep(index, segments=36):
    """The sweep of propeller `index` about the scene origin (thrust +X): (points, faces, RGBA, phase). `phase` is the
    blade count times the angle back to the middle of the nearer blade's chord, positive behind the blade."""
    turn = 1 if COUNTER_CLOCKWISE[index] else -1
    rows = blade(index, 0., 60, 25)
    P = rows.p[:60 * 49].reshape(60, 49, 3)
    reach = np.hypot(P[..., 1], P[..., 2]).mean(axis=1)
    psi = np.angle(np.exp(1j * BLADES * np.arctan2(P[..., 2], P[..., 1])))
    low, high = psi.min(axis=1), psi.max(axis=1)
    centre = np.interp(SWEEP_RINGS, reach, (low + high) / 2)
    share = np.interp(SWEEP_RINGS, reach, (high - low) / (2 * math.pi))
    share[0] = 0.                                       # fades in just outside the spinner
    plane = float(np.median(P[..., 0][reach > .6 * ROTOR_RADIUS]))
    angle = np.linspace(0, 2 * math.pi, segments, endpoint=False)
    points = np.array([[(plane, ring * math.cos(a), ring * math.sin(a)) for a in angle] for ring in SWEEP_RINGS])
    k = np.arange(len(SWEEP_RINGS) * segments).reshape(len(SWEEP_RINGS), segments)
    a, b = k[:-1], np.roll(k[:-1], -1, axis=1)
    c, d = k[1:], np.roll(k[1:], -1, axis=1)
    faces = np.concatenate([np.stack((a, c, b), -1).reshape(-1, 3), np.stack((b, c, d), -1).reshape(-1, 3)])
    radii = np.asarray(SWEEP_RINGS) / ROTOR_RADIUS
    rgb = np.column_stack([np.interp(radii, [t[0] for t in SWEEP_TONE], [t[1][i] for t in SWEEP_TONE]) for i in range(3)])
    alpha = np.minimum(SWEEP_MOST, SWEEP_GAIN * np.sqrt(share))
    colours = np.repeat(np.column_stack((rgb, alpha)), segments, axis=0)
    behind = -turn * (BLADES * (np.tile(angle, len(SWEEP_RINGS)) - blade_phase(index)) - np.repeat(centre, segments))
    return points.reshape(-1, 3), faces, colours, behind


# ---- landing gear -------------------------------------------------------------------------------------------------
NOSE_WHEEL = (2.215, .082, 0., .082)                 # centre x, y, z and radius
MAIN_WHEEL = (.115, .104, .660, .104)
