"""Shapes of the Volocopter VoloCity display airframe, drawn at its published size (2026-12-14).

No acquired model stands behind this one. Everything is procedural, laid out on the published dimensions of the 2019
design release (models/packages/vehicles/air/multirotor/volocity/volocity_spec.json: rotor rim 11.3 m across the rotors
and 9.3 m without them, 2.3 m rotors, 2.5 m high, eighteen fixed-pitch rotors, skids) and shaped after public
pictures, which were looked at and not kept:

- an egg-shaped two-seat cabin of superellipse sections: a tinted canopy wrapped over the nose and the heads, a black
  upper shell behind it, a white lower body and a front-hinged door either side;
- the rotor rim: an outer ring carrying twelve motors, and six arms from a hub over the cabin, each forking at an
  inner motor into two branches out to the ring (6 + 12 motors); the hub stands on a swept pylon off the roof;
- eighteen two-blade fixed-pitch rotors on motor housings on top of the beams, neighbours turning opposite ways;
- two canted fins under the rear beams, skids on faired legs, position lights;
- the cabin's floor, two seats side by side (pilot to port), a console and an instrument panel.

Frame: the flight file's scene frame, +X nose, +Y up, +Z starboard, in metres; the origin is on the ground below the
rim centre. The helpers are this module's own (not the Joby module's), so a change made there for the Joby does not
change these files. A display model of a real manufacturer's aircraft drawn by AeroDT, not manufacturer geometry.
"""
from __future__ import annotations

import math

import numpy as np

# ---- published dimensions (2019 design release) --------------------------------------------------------------
OVERALL_DIAMETER = 11.3          # rotor rim including the rotors
RIM_DIAMETER = 9.3               # rotor rim without the rotors
ROTOR_DIAMETER = 2.3
HEIGHT = 2.5
ROTOR_COUNT = 18

ROTOR_RADIUS = ROTOR_DIAMETER / 2
RIM_RADIUS = OVERALL_DIAMETER / 2 - ROTOR_RADIUS        # 4.50 m: the outer rotors' centres
POD_RADIUS = RIM_DIAMETER / 2 - RIM_RADIUS              # 0.15 m: an outer motor housing reaches the 9.3 m rim
INNER_RADIUS = 2.33              # the inner rotors' discs clear their neighbours by about 3 cm, as the outer ones do
INNER_POD_RADIUS = .13
BEAM_Y = 2.27                    # centre line of the ring, the arms and the branches
POD_BOTTOM, POD_TOP = 2.17, 2.37
MOTOR_TOP = 2.41
ROTOR_PLANE = 2.43               # the blades
CAP_RISE = HEIGHT - ROTOR_PLANE  # the spinner cap's top is the aircraft's highest point

# ---- the cabin ------------------------------------------------------------------------------------------------
NOSE_X, TAIL_X = 1.72, -1.62
FLOOR_Y = .52
SEAT_X, SEAT_Z = .10, .33        # the occupants' hips: pilot to port (-Z), passenger to starboard
SEAT_M = .34                     # cushion above the floor
REACH_M = .42                    # ankles ahead of the hips
BULKHEAD_X = -.62                # behind the seats: the equipment bay
DOOR = (-.30, .66, .62, 1.72)    # x from, x to, y from, y to: the door outline on the side
DOOR_CORNER = .12
DOOR_GAP = .004
INSET = .03                      # black border between the shell's edges and the glass


def rotor_layout():
    """The eighteen rotors: dicts with number, id, node, ring, azimuth (degrees from the nose toward starboard),
    hub (X, Y, Z) in the scene frame and turn (+1 counter-clockwise seen from above, the right hand about +Y).

    Outer ring: twelve on the rim at 15 + 30k degrees, so none stands straight ahead. Inner ring: six at the forks of
    the six arms, 30 + 60j degrees (two ahead at +-30, two abeam, two aft at +-150). Neighbours turn opposite ways
    round each ring, and so do mirror images left and right: nine turn each way."""
    rotors = []
    for k in range(12):
        rotors.append(_rotor(len(rotors) + 1, "outer", 15 + 30 * k, RIM_RADIUS, 1 if k % 2 == 0 else -1))
    for j in range(6):
        rotors.append(_rotor(len(rotors) + 1, "inner", 30 + 60 * j, INNER_RADIUS, -1 if j % 2 == 0 else 1))
    return rotors


def _rotor(number, ring, azimuth, radius, turn):
    a = math.radians(azimuth)
    return {"number": number, "id": f"R{number:02d}", "node": f"AeroDT_Rotor_{number:02d}", "ring": ring,
            "azimuth_deg": azimuth, "radius": radius, "turn": turn,
            "hub": (round(radius * math.cos(a), 6) + 0., ROTOR_PLANE, round(radius * math.sin(a), 6) + 0.)}   # no -0.0


# ---- numbers --------------------------------------------------------------------------------------------------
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


def smoothstep(a, b, x):
    t = np.clip((np.asarray(x, float) - a) / (b - a), 0, 1)
    return t * t * (3 - 2 * t)


def smooth_max(a, b, k):
    return .5 * (a + b + np.sqrt((a - b) ** 2 + k * k))


def rotation(axis, degrees):
    """3 x 3 right-hand rotation about 'x', 'y' or 'z'."""
    c, s = math.cos(math.radians(degrees)), math.sin(math.radians(degrees))
    return {"x": np.array([[1, 0, 0], [0, c, -s], [0, s, c]]), "y": np.array([[c, 0, s], [0, 1, 0], [-s, 0, c]]),
            "z": np.array([[c, -s, 0], [s, c, 0], [0, 0, 1]])}[axis]


# ---- meshes ---------------------------------------------------------------------------------------------------
class Mesh:
    """Indexed triangles with their own normals and UVs (metres unless said otherwise)."""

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

    def moved(self, rotate=None, translate=(0, 0, 0)):
        r = np.eye(3) if rotate is None else np.asarray(rotate, float)
        return Mesh(self.p @ r.T + np.asarray(translate, float), self.n @ r.T, self.uv, self.f)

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

    def area(self):
        tri = self.p[self.f]
        return float(np.linalg.norm(np.cross(tri[:, 1] - tri[:, 0], tri[:, 2] - tri[:, 0]), axis=1).sum() / 2)


def grid(points, outward=None, uv=None, closed_v=False):
    """A lofted surface from rows of points (rows x columns x 3) with smooth normals.

    `closed_v`: the last column repeats the first (a seam for the UVs), and normals are averaged across it.
    `outward`: a point the surface faces away from (default: each row's centroid)."""
    P = np.asarray(points, float)
    rows, cols = P.shape[:2]
    du = np.gradient(P, axis=0) if rows > 1 else np.zeros_like(P)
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
        bad = length[r, :, 0] < 1e-12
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
        uv = np.dstack((u, v))
    index = np.arange(rows * cols).reshape(rows, cols)
    a, b, c, d = index[:-1, :-1], index[1:, :-1], index[1:, 1:], index[:-1, 1:]
    faces = np.concatenate((np.stack((a, b, c), -1).reshape(-1, 3), np.stack((a, c, d), -1).reshape(-1, 3)))
    # drop the slivers of rows drawn to a point, then wind every face the way the normals look
    tri = P.reshape(-1, 3)[faces]
    cross = np.cross(tri[:, 1] - tri[:, 0], tri[:, 2] - tri[:, 0])
    keep = np.linalg.norm(cross, axis=1) > 1e-14
    faces, cross = faces[keep], cross[keep]
    if np.sum(cross * N.reshape(-1, 3)[faces].mean(axis=1)) < 0:
        faces = faces[:, ::-1]
    return Mesh(P.reshape(-1, 3), N.reshape(-1, 3), np.asarray(uv, float).reshape(-1, 2), faces)


def fan(points, normal):
    """A flat cap over a closed outline (the last point not repeated), facing `normal`."""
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
    return Mesh(pts, np.tile(normal, (len(pts), 1)), np.column_stack((pts @ a, pts @ b)), faces)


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


def revolve(profile, origin, axis=(0, 1, 0), segments=48):
    """A body of revolution. `profile`: (distance along the axis, radius) pairs from one end to the other."""
    profile = np.asarray(profile, float)
    origin, axis = np.asarray(origin, float), np.asarray(axis, float) / np.linalg.norm(axis)
    side = np.cross(axis, [0, 0, 1] if abs(axis[2]) < .9 else [1, 0, 0])
    side /= np.linalg.norm(side)
    other = np.cross(axis, side)
    angle = np.linspace(0, 2 * math.pi, segments + 1)
    ring = np.outer(np.cos(angle), side) + np.outer(np.sin(angle), other)
    P = origin + profile[:, 0, None, None] * axis + profile[:, 1, None, None] * ring[None]
    P[:, -1] = P[:, 0]
    along = np.concatenate(([0], np.cumsum(np.hypot(*np.diff(profile, axis=0).T))))
    uv = np.dstack((np.repeat(along[:, None], segments + 1, 1),
                    np.repeat(angle[None] * max(profile[:, 1].max(), 1e-6), len(profile), 0)))
    # normals from the profile itself, so a pointed end is a point and not a crease
    tangent = np.gradient(profile, axis=0)
    tangent /= np.maximum(np.linalg.norm(tangent, axis=1, keepdims=True), 1e-12)
    N = (tangent[:, 0, None, None] * ring[None] - tangent[:, 1, None, None] * axis).reshape(-1, 3)
    N /= np.maximum(np.linalg.norm(N, axis=1, keepdims=True), 1e-12)
    mesh = grid(P, outward=origin + axis * profile[:, 0].mean(), uv=uv, closed_v=True)
    if np.sum(N * mesh.n) < 0:
        N = -N
    return Mesh(mesh.p, N, mesh.uv, mesh.f)


def hoop(section, radius_of, y_of, segments=180):
    """A closed ring about the Y axis: `section` (k x 2, closed, counter-clockwise) is (radial, up) offsets from the
    ring's centre line at `radius_of`, `y_of`. Normals are the section's own, turned round."""
    s = np.asarray(section, float)
    d = np.gradient(s, axis=0)
    d[0] = d[-1] = s[1] - s[-2]
    normal2 = np.column_stack((d[:, 1], -d[:, 0]))
    normal2 /= np.maximum(np.linalg.norm(normal2, axis=1, keepdims=True), 1e-12)
    phi = np.linspace(0, 2 * math.pi, segments + 1)
    r = radius_of + s[:, 0]
    P = np.stack([np.column_stack((r * math.cos(a), y_of + s[:, 1], r * math.sin(a))) for a in phi])
    N = np.stack([np.column_stack((normal2[:, 0] * math.cos(a), normal2[:, 1], normal2[:, 0] * math.sin(a))) for a in phi])
    if np.sum(N[0] * (P[0] - [radius_of, y_of, 0])) < 0:
        N = -N
    P[-1], N[-1] = P[0], N[0]
    along = phi * radius_of
    arc = np.concatenate(([0], np.cumsum(np.linalg.norm(np.diff(s, axis=0), axis=1))))
    uv = np.dstack(np.meshgrid(arc, along))
    mesh = grid(P, uv=uv, closed_v=True)
    faces = mesh.f
    tri = mesh.p[faces]
    if np.sum(np.cross(tri[:, 1] - tri[:, 0], tri[:, 2] - tri[:, 0]) * N.reshape(-1, 3)[faces].mean(axis=1)) < 0:
        faces = faces[:, ::-1]
    return Mesh(mesh.p, N.reshape(-1, 3), mesh.uv, faces)


def beam(start, end, section, up=(0, 1, 0)):
    """A straight beam of a closed section (k x 2: across, up) from `start` to `end`, ends open (they stand inside
    a housing or the hub). Normals are the section's own."""
    start, end = np.asarray(start, float), np.asarray(end, float)
    t = (end - start) / np.linalg.norm(end - start)
    u = np.asarray(up, float) - t * (np.asarray(up, float) @ t)
    u /= np.linalg.norm(u)
    a = np.cross(u, t)
    s = np.asarray(section, float)
    d = np.gradient(s, axis=0)
    d[0] = d[-1] = s[1] - s[-2]
    n2 = np.column_stack((d[:, 1], -d[:, 0]))
    n2 /= np.maximum(np.linalg.norm(n2, axis=1, keepdims=True), 1e-12)
    ring = np.outer(s[:, 0], a) + np.outer(s[:, 1], u)
    normals = np.outer(n2[:, 0], a) + np.outer(n2[:, 1], u)
    if np.sum(normals * ring) < 0:
        normals = -normals
    P = np.stack((start + ring, end + ring))
    arc = np.concatenate(([0], np.cumsum(np.linalg.norm(np.diff(s, axis=0), axis=1))))
    uv = np.dstack(np.meshgrid(arc, [0, np.linalg.norm(end - start)]))
    mesh = grid(P, uv=uv, closed_v=True, outward=(start + end) / 2)
    N = np.concatenate((normals, normals))
    faces = mesh.f
    tri = mesh.p[faces]
    if np.sum(np.cross(tri[:, 1] - tri[:, 0], tri[:, 2] - tri[:, 0]) * N[faces].mean(axis=1)) < 0:
        faces = faces[:, ::-1]
    return Mesh(mesh.p, N, mesh.uv, faces)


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


def naca(camber, thickness, count=41, position=.4):
    """Closed NACA four-digit section, x/c 0 (leading edge) to 1 (trailing edge, closed): from the trailing edge over
    the upper surface to the leading edge and back along the lower one; `count` points, the last the first again."""
    half = (count + 1) // 2
    x = (1 - np.cos(np.linspace(0, math.pi, half))) / 2
    yt = 5 * thickness * (.2969 * np.sqrt(x) - .1260 * x - .3516 * x ** 2 + .2843 * x ** 3 - .1036 * x ** 4)
    if camber:
        p = position
        yc = np.where(x < p, camber / p ** 2 * (2 * p * x - x ** 2), camber / (1 - p) ** 2 * ((1 - 2 * p) + 2 * p * x - x ** 2))
        slope = np.where(x < p, 2 * camber / p ** 2 * (p - x), 2 * camber / (1 - p) ** 2 * (p - x))
    else:
        yc, slope = np.zeros_like(x), np.zeros_like(x)
    theta = np.arctan(slope)
    upper = np.column_stack((x - yt * np.sin(theta), yc + yt * np.cos(theta)))[::-1]
    lower = np.column_stack((x + yt * np.sin(theta), yc - yt * np.cos(theta)))[1:]
    foil = np.vstack((upper, lower))
    foil[-1] = foil[0]
    return foil


def oval(half_across, half_up, count=24, exponent=2.0, drop=0.):
    """A closed section (k x 2: across, up), counter-clockwise; `drop` pulls the lower half to a point (a teardrop
    that meets the downwash with its rounded top)."""
    a = np.linspace(0, 2 * math.pi, count + 1)
    c, s = np.cos(a), np.sin(a)
    across = half_across * np.sign(c) * np.abs(c) ** (2 / exponent)
    up = half_up * np.sign(s) * np.abs(s) ** (2 / exponent)
    up = np.where(s < 0, up * (1 + drop), up)
    across = np.where(s < 0, across * (1 - drop * np.abs(s) ** 1.5), across)
    out = np.column_stack((across, up))
    out[-1] = out[0]
    return out


def lens(centre, radius, squash=(1, 1, 1), segments=14):
    """A small light lens (an ellipsoid)."""
    t = np.linspace(-math.pi / 2, math.pi / 2, 9)
    ball = revolve(np.column_stack((radius * np.sin(t), radius * np.cos(t))), [0, 0, 0], [1, 0, 0], segments)
    s = np.asarray(squash, float)
    n = ball.n / s
    return Mesh(ball.p * s + centre, n / np.linalg.norm(n, axis=1, keepdims=True), ball.uv, ball.f)


def blob(centre, half, exponent=.3, rotate=None, rows=14, cols=28):
    """A rounded box (superellipsoid) of half sizes `half` (x, y, z): exponent toward 0 is boxier, 1 an ellipsoid."""
    def power(w):
        return np.sign(w) * np.abs(w) ** exponent
    u = np.linspace(-math.pi / 2, math.pi / 2, rows)
    v = np.linspace(-math.pi, math.pi, cols + 1)
    cu, su, cv, sv = power(np.cos(u)), power(np.sin(u)), power(np.cos(v)), power(np.sin(v))
    P = np.dstack((half[0] * np.outer(cu, cv), half[1] * np.outer(su, np.ones_like(v)), half[2] * np.outer(cu, sv)))
    P[:, -1] = P[:, 0]
    mesh = grid(P, outward=[0, 0, 0], closed_v=True)
    return mesh.moved(rotate, centre)


# ---- the cabin ------------------------------------------------------------------------------------------------
# station table (x descending from the nose): bottom line, top line, half width, height of the widest point and the
# superellipse exponents of the upper and the lower half. The cabin is sized round two seated people of the cast at
# full size (1.78 m pilot, up to 1.80 m passenger): about 8 cm over their heads.
_CAB = np.array([
    # x      bottom  top    half-w  widest  n up  n low
    (1.72, .880, .880, .000, .880, 2.0, 2.0),
    (1.70, .790, .975, .160, .885, 2.0, 2.2),
    (1.65, .705, 1.080, .285, .895, 2.1, 2.4),
    (1.55, .615, 1.225, .410, .915, 2.2, 2.7),
    (1.40, .530, 1.390, .525, .950, 2.3, 3.0),
    (1.20, .470, 1.550, .610, .990, 2.4, 3.2),
    (1.00, .440, 1.675, .660, 1.030, 2.4, 3.3),
    (.80, .422, 1.770, .693, 1.070, 2.45, 3.4),
    (.60, .410, 1.845, .712, 1.100, 2.5, 3.4),
    (.40, .402, 1.895, .722, 1.120, 2.5, 3.4),
    (.20, .400, 1.930, .725, 1.130, 2.5, 3.4),
    (.00, .400, 1.948, .725, 1.140, 2.5, 3.4),
    (-.20, .401, 1.950, .722, 1.150, 2.5, 3.4),
    (-.40, .405, 1.935, .712, 1.160, 2.5, 3.3),
    (-.60, .418, 1.905, .693, 1.170, 2.5, 3.2),
    (-.80, .445, 1.855, .660, 1.180, 2.45, 3.0),
    (-1.00, .500, 1.785, .610, 1.192, 2.4, 2.8),
    (-1.20, .600, 1.690, .535, 1.205, 2.3, 2.6),
    (-1.35, .720, 1.590, .445, 1.218, 2.2, 2.4),
    (-1.48, .870, 1.480, .330, 1.230, 2.1, 2.2),
    (-1.57, 1.020, 1.385, .195, 1.240, 2.0, 2.1),
    (-1.62, 1.245, 1.245, .000, 1.245, 2.0, 2.0),
])
_MID, _HALF = (NOSE_X + TAIL_X) / 2, (NOSE_X - TAIL_X) / 2


def _angle(x):
    """0 at the nose to pi at the tail: the stations' parameter, which rounds both ends."""
    return np.arccos(np.clip((np.asarray(x, float) - _MID) / _HALF, -1, 1))


_CAB_T = _angle(_CAB[:, 0])


def cabin_section(x):
    """bottom, top, half width, widest height, upper and lower exponent at station x (arrays)."""
    t = _angle(x)
    return tuple(pchip(_CAB_T, _CAB[:, k], t) for k in range(1, 7))


def skin_z(x, y):
    """Half width of the cabin skin at station x and height y (0 above or below it)."""
    yb, yt, hw, yw, nu, nl = cabin_section(x)
    y = np.asarray(y, float)
    upper = y >= yw
    half = np.where(upper, yt - yw, yw - yb)
    n = np.where(upper, nu, nl)
    v = np.clip(np.abs(y - yw) / np.maximum(half, 1e-9), 0, 1)
    return hw * (1 - v ** n) ** (1 / n)


def skin_top(x, z):
    """Height of the cabin's upper skin above (x, z)."""
    yb, yt, hw, yw, nu, nl = cabin_section(x)
    a = np.clip(np.abs(np.asarray(z, float)) / np.maximum(hw, 1e-9), 0, 1)
    return yw + (yt - yw) * (1 - a ** nu) ** (1 / nu)


def cabin_inside(points, margin=0.):
    """Signed clearance of points inside the cabin skin: positive is that far inside (approximate, per section)."""
    p = np.asarray(points, float)
    yb, yt, hw, yw, nu, nl = cabin_section(p[:, 0])
    upper = p[:, 1] >= yw
    half = np.where(upper, yt - yw, yw - yb)
    n = np.where(upper, nu, nl)
    v = np.clip(np.abs(p[:, 1] - yw) / np.maximum(half, 1e-9), 0, 1)
    limit = hw * (1 - v ** n) ** (1 / n)
    beyond = (np.abs(p[:, 1] - yw) > half) | (p[:, 0] > NOSE_X) | (p[:, 0] < TAIL_X)
    vertical = np.minimum(yt - p[:, 1], p[:, 1] - yb)
    return np.where(beyond, -1., np.minimum(limit - np.abs(p[:, 2]), vertical)) - margin


def _half_outline(x, count):
    """Starboard half of the section at x, from the keel up the side over the top: (count, 2) points (y, z)."""
    yb, yt, hw, yw, nu, nl = [float(v) for v in cabin_section(x)]
    a = np.linspace(-math.pi / 2, math.pi / 2, 721)
    n = np.where(a >= 0, nu, nl)
    z = hw * np.abs(np.cos(a)) ** (2 / n)
    y = yw + np.where(a >= 0, yt - yw, yw - yb) * np.sign(np.sin(a)) * np.abs(np.sin(a)) ** (2 / n)
    length = np.concatenate(([0], np.cumsum(np.hypot(np.diff(z), np.diff(y)))))
    if length[-1] < 1e-9:
        return np.column_stack((np.full(count, y[0]), np.zeros(count)))
    want = np.linspace(0, length[-1], count)
    out = np.column_stack((np.interp(want, length, y), np.interp(want, length, z)))
    out[0, 1] = out[-1, 1] = 0
    return out


def cabin_skin(stations=120, around=96):
    """The cabin skin: rows nose to tail, columns from the keel up the starboard side over the top and back."""
    x = _MID + _HALF * np.cos(np.linspace(0, math.pi, stations))
    half = around // 2
    rows = []
    for xi in x:
        o = _half_outline(xi, half + 1)
        star = np.column_stack((np.full(half + 1, xi), o[:, 0], o[:, 1]))
        rows.append(np.vstack((star, star[::-1][1:] * [1, 1, -1])))
    P = np.asarray(rows)
    P[:, -1] = P[:, 0]
    mesh = grid(P, closed_v=True)
    mesh.n[:around + 1] = [1, 0, 0]
    mesh.n[-(around + 1):] = [-1, 0, 0]
    return mesh


# the dark upper shell's lower edge, and where the glass ends at the back
SILL = ((-1.62, 1.215), (-1.40, 1.165), (-1.00, 1.100), (-.60, 1.070), (-.20, 1.055), (.20, 1.045), (.60, 1.025),
        (1.00, .975), (1.30, .910), (1.55, .845), (1.72, .800))
GLASS_REAR = (-.28, -.44)        # x where the glass ends at the sill and at the roof


def sill(x):
    return pchip(*zip(*SILL), x)


def shell_field(p):
    """Negative on the dark upper shell (above the sill)."""
    return sill(p[:, 0]) - p[:, 1]


def _rounded_box(x, y, box, corner):
    x0, x1, y0, y1 = box
    dx = np.abs(x - (x0 + x1) / 2) - ((x1 - x0) / 2 - corner)
    dy = np.abs(y - (y0 + y1) / 2) - ((y1 - y0) / 2 - corner)
    return np.hypot(np.maximum(dx, 0), np.maximum(dy, 0)) + np.minimum(np.maximum(dx, dy), 0) - corner


def door_field(p, side, grow=0.):
    """Negative on the door of one side (+1 starboard, -1 port); `grow` widens the outline."""
    f = _rounded_box(p[:, 0], p[:, 1], DOOR, DOOR_CORNER) - grow
    return np.maximum(f, -p[:, 2] * side + .15)


def glass_field(p):
    """Negative on the glass: the shell ahead of the rear edge, less its border and a frame round each door."""
    x, y = p[:, 0], p[:, 1]
    rise = np.clip((y - 1.05) / (1.95 - 1.05), 0, 1)
    rear = GLASS_REAR[0] + (GLASS_REAR[1] - GLASS_REAR[0]) * rise
    f = smooth_max(shell_field(p) + INSET, rear + INSET - x, .02)
    for side in (1, -1):
        f = np.maximum(f, INSET - np.abs(door_field(p, side)))
    return f


def door_outline(grow=0., count=96):
    """The door's outline on the side (x, y), closed (the last point the first), counter-clockwise from the front."""
    x0, x1, y0, y1 = DOOR
    x0, x1, y0, y1, r = x0 - grow, x1 + grow, y0 - grow, y1 + grow, DOOR_CORNER + grow
    centres = ((x1 - r, y1 - r), (x0 + r, y1 - r), (x0 + r, y0 + r), (x1 - r, y0 + r))
    per = count // 4
    out = []
    for k, (cx, cy) in enumerate(centres):
        a = np.linspace(k * math.pi / 2, (k + 1) * math.pi / 2, per, endpoint=False)
        out.append(np.column_stack((cx + r * np.cos(a), cy + r * np.sin(a))))
    out = np.vstack(out)
    return np.vstack((out, out[:1]))


def door_band(side, grow, depth, count=96):
    """A band from the skin inward along the door's outline: the jamb of the opening (facing the middle of the
    door), or with .inward() the edge of the door itself."""
    o = door_outline(grow, count)
    outer = skin_z(o[:, 0], o[:, 1])
    rings = np.stack([np.column_stack((o[:, 0], o[:, 1], side * (outer - depth * k))) for k in np.linspace(0, 1, 3)])
    centre = np.array([(DOOR[0] + DOOR[1]) / 2, (DOOR[2] + DOOR[3]) / 2])
    band = grid(rings, closed_v=True)
    towards = centre - band.p[:, :2]
    normals = np.column_stack((towards, np.zeros(len(towards))))
    normals /= np.maximum(np.linalg.norm(normals, axis=1, keepdims=True), 1e-12)
    faces = band.f
    tri = band.p[faces]
    if np.sum(np.cross(tri[:, 1] - tri[:, 0], tri[:, 2] - tri[:, 0]) * normals[faces].mean(axis=1)) < 0:
        faces = faces[:, ::-1]
    return Mesh(band.p, normals, band.uv, faces)


def door_hinge(side):
    """The door turns about a vertical line at its front edge, where that edge stands furthest out."""
    x = DOOR[1]
    ys = np.linspace(DOOR[2] + DOOR_CORNER, DOOR[3] - DOOR_CORNER, 41)
    z = skin_z(np.full_like(ys, x), ys)
    return np.array([x, float(ys[np.argmax(z)]), side * float(z.max())])


def bulkhead(count=48):
    """The wall behind the seats, closing the cabin off from the equipment bay (faces forward)."""
    o = _half_outline(BULKHEAD_X, count // 2 + 1)
    yw = float(cabin_section(BULKHEAD_X)[3])
    half = np.column_stack((np.full(len(o), BULKHEAD_X), yw + (o[:, 0] - yw) * .985, o[:, 1] * .985))
    ring = np.vstack((half, half[::-1][1:-1] * [1, 1, -1]))
    return fan(ring, [1, 0, 0])


def floor_panel(stations=24):
    xs = np.linspace(BULKHEAD_X, 1.25, stations)
    w = np.maximum(skin_z(xs, FLOOR_Y + .004) - .012, .02)
    P = np.stack((np.column_stack((xs, np.full_like(xs, FLOOR_Y), -w)), np.column_stack((xs, np.full_like(xs, FLOOR_Y), w))), axis=1)
    mesh = grid(P, outward=[0, FLOOR_Y - 1, 0])
    mesh.n[:] = [0, 1, 0]
    return mesh


# ---- the rotor rim ----------------------------------------------------------------------------------------------
RING_SECTION = oval(.105, .058, 24, exponent=2.3)                 # radial, up: a broad flat tube
ARM_SECTION = oval(.048, .072, 20, exponent=2.2, drop=.30)        # across, up: a teardrop into the downwash
BRANCH_SECTION = oval(.042, .065, 20, exponent=2.2, drop=.30)


def ring(segments=240):
    return hoop(RING_SECTION, RIM_RADIUS, BEAM_Y, segments)


def arms_and_branches(detail=1.0):
    """Six arms from the hub to the inner motors, and from each two branches out to the ring."""
    rotors = rotor_layout()
    outer = {r["azimuth_deg"] % 360: r for r in rotors if r["ring"] == "outer"}
    section = lambda s: s if detail >= 1 else s[::2] if len(s) > 13 else s           # noqa: E731
    parts = []
    for r in rotors:
        if r["ring"] != "inner":
            continue
        a = math.radians(r["azimuth_deg"])
        hub = np.array([.30 * math.cos(a), BEAM_Y, .30 * math.sin(a)])
        fork = np.array([r["hub"][0], BEAM_Y, r["hub"][2]])
        parts.append(beam(hub, fork, section(ARM_SECTION)))
        for turn in (-15, 15):
            tip = outer[(r["azimuth_deg"] + turn) % 360]
            parts.append(beam(fork, [tip["hub"][0], BEAM_Y, tip["hub"][2]], section(BRANCH_SECTION)))
    return Mesh.join(parts)


def hub(segments=48):
    profile = [(-.110, 0.), (-.106, .10), (-.096, .22), (-.078, .31), (-.050, .355), (-.010, .372), (.030, .365),
               (.060, .330), (.080, .260), (.095, .170), (.104, .080), (.108, 0.)]
    return revolve(profile, [0, BEAM_Y, 0], [0, 1, 0], segments)


def pylon(rows=10, count=29):
    """The swept fairing that carries the hub on the cabin roof: aerofoil sections from the roof (each point on the
    skin) up to the hub's underside."""
    sections = []
    for s in np.linspace(0, 1, rows):
        cx, chord, thick = -.82 + .76 * s, .80 - .36 * s, .19 - .06 * s
        foil = naca(0, thick / chord, count)
        x = cx + (.5 - foil[:, 0]) * chord
        z = foil[:, 1] * chord
        base = skin_top(x, z) - .012
        y = base + (BEAM_Y - .075 - base) * s
        sections.append(np.column_stack((x, y, z)))
    return grid(np.asarray(sections), closed_v=True)


def pod(centre, radius, segments=36):
    """A motor housing round the beam joint, from under the beam to the motor's foot."""
    r = radius
    profile = [(POD_BOTTOM - .012, 0.), (POD_BOTTOM - .008, r * .55), (POD_BOTTOM, r * .86), (POD_BOTTOM + .02, r * .98),
               (POD_BOTTOM + .05, r), (POD_TOP - .03, r), (POD_TOP - .012, r * .97), (POD_TOP - .002, r * .90),
               (POD_TOP, r * .80), (POD_TOP, 0.)]
    return revolve([(y - centre[1], rr) for y, rr in profile], centre, [0, 1, 0], segments)


def motor(centre, segments=32):
    """The motor's bell on top of its housing."""
    profile = [(POD_TOP - .004, .108), (POD_TOP + .006, .110), (MOTOR_TOP - .012, .104), (MOTOR_TOP - .004, .098),
               (MOTOR_TOP, .085), (MOTOR_TOP, 0.)]
    return revolve([(y - centre[1], r) for y, r in profile], centre, [0, 1, 0], segments)


def spinner(segments=28):
    """The cap turning with the blades, about the rotor node's own origin (the blade plane)."""
    low = MOTOR_TOP - ROTOR_PLANE
    profile = [(low, .072), (low + .01, .074), (.0, .072), (.025, .066), (.045, .053), (.058, .037), (.066, .020),
               (CAP_RISE, 0.)]
    return revolve(profile, [0, 0, 0], [0, 1, 0], segments)


def blade_sections(turn, azimuth, stations=20, chord_points=13):
    """The sections of one blade: (station radii, points [station, around the foil, xyz]) about the origin."""
    R = ROTOR_RADIUS
    r = .05 + (R - .05) * np.sin(np.linspace(0, 1, stations) * math.pi / 2) ** .85
    radial = np.array([math.cos(azimuth), 0., math.sin(azimuth)])
    up = np.array([0., 1., 0.])
    motion = turn * np.cross(up, radial)
    chord_table = ((.05, .060), (.10, .086), (.20, .118), (.32, .128), (.50, .121), (.75, .101), (.95, .080), (1.06, .064),
                   (1.11, .048), (1.14, .026), (1.15, .010))
    rows = []
    for x in r:
        chord = float(pchip(*zip(*chord_table), x))
        pitch = math.atan2(.75, 2 * math.pi * max(x, .12)) + math.radians(2.0)
        thick = float(np.interp(x, [.05, .14, .35, 1.15], [.30, .18, .12, .08]))
        foil = naca(float(np.interp(x, [.14, .6], [.01, .04])), thick, chord_points)
        if x < .14:                       # round cuff into the cap
            w = smoothstep(.06, .14, x)
            a = np.linspace(0, 2 * math.pi, len(foil))
            circle = np.column_stack((.30 + .5 * .5 * np.cos(a), .5 * .5 * np.sin(a)))
            foil = (1 - w) * circle + w * foil
        chordwise = math.cos(pitch) * motion + math.sin(pitch) * up
        normal = -math.sin(pitch) * motion + math.cos(pitch) * up
        rows.append(radial * x + np.outer((.30 - foil[:, 0]) * chord, chordwise) + np.outer(foil[:, 1] * chord, normal))
    P = np.asarray(rows)
    P[:, -1] = P[:, 0]
    return r, P


def blade(turn, azimuth, stations=20, chord_points=13):
    """One fixed-pitch blade about the origin, shaft +Y, pointing along `azimuth` (radians from +X toward +Z): pitched
    so that turning the way `turn` gives (right hand about +Y) it pushes the air down."""
    radial = np.array([math.cos(azimuth), 0., math.sin(azimuth)])
    r, P = blade_sections(turn, azimuth, stations, chord_points)
    arc = np.concatenate((np.zeros((len(r), 1)), np.cumsum(np.linalg.norm(np.diff(P, axis=1), axis=2), axis=1)), axis=1)
    uv = np.dstack((np.repeat(r[:, None], P.shape[1], 1), arc))
    skin = grid(P, uv=uv, closed_v=True)
    tip = fan(P[-1, :-1], radial)
    return Mesh.join([skin, tip])


def rotor(turn, azimuth, detail=1.0):
    """Two blades at `azimuth` and opposite it, and the spinner: the rotor node's mesh about its own origin."""
    def n(count, least):
        return max(int(round(count * detail)), least)
    blades = [blade(turn, azimuth + k * math.pi, n(20, 8), n(13, 7) | 1) for k in (0, 1)]
    return Mesh.join(blades), spinner(n(28, 12))


# ---- rotor sweeps --------------------------------------------------------------------------------------------------
# What a camera sees of a turning rotor: each blade smeared round behind itself while the shutter is open. The sweep is
# an annulus over the blades' span (the spinner stays solid), parked in the file and drawn by the flight rigs'
# shutter (rotor_spin.js): its alpha follows the share of each circle the two chords cover, its texture coordinates
# where each point lies behind the nearer blade. The exposure is 1/90 s: at the hover's 870 rpm each blade smears over
# about 58 degrees, as video at 1/60 to 1/120 s shows a rotor of this size, and a trace of the blade stays at the head
# of its smear. Two thin blades put little on a circle (3 to 16 per cent of it, falling as one over the radius), too
# little to read as a disc at the chase camera's distance, so the alpha is SWEEP_GAIN times the share's square root (up
# to SWEEP_MOST): the same order from hub to tip, compressed to about the KP-2A's five-blade sweeps (0.36 near the hub,
# 0.21 at mid-span, 0.12 near the tips). The smear's grey is the glossy blade catching the sky as it sweeps round,
# lighter than its dark paint at rest.
BLADES = 2
SWEEP_SHUTTER_S = 1 / 90
SWEEP_GAIN, SWEEP_MOST = .9, .45
SWEEP_RINGS = (.078, .092, .11, .14, .18, .24, .31, .40, .51, .64, .78, .91, 1.01, 1.08, 1.12, 1.15)
SWEEP_SEGMENTS = 48
SWEEP_TONE = ((.078, (.120, .125, .132)), (.60, (.130, .135, .142)), (1.15, (.150, .155, .162)))


def sweep_profile(turn):
    """Where the two chords lie on each ring of the sweep, for blades turning `turn`: (centre, share). `centre` is the
    middle of a chord as the blade count times its angle from the blade's own azimuth (radians), `share` the part of
    the ring's circle the two chords cover seen from above, which is what a blade smeared round averages to."""
    r, P = blade_sections(turn, 0., 60, 25)
    psi = np.angle(np.exp(1j * BLADES * np.arctan2(P[..., 2], P[..., 0])))
    low, high = psi.min(axis=1), psi.max(axis=1)
    centre = np.interp(SWEEP_RINGS, r, (low + high) / 2)
    share = np.interp(SWEEP_RINGS, r, (high - low) / (2 * math.pi))
    share[0] = 0.                     # fades in just outside the spinner
    return centre, share


def sweep_disc():
    """The annulus every sweep is drawn on, about a rotor node's origin at the blades' mid height: (points, faces),
    ring by ring. The same for all eighteen rotors; each one's phase goes in its own texture coordinates."""
    r, P = blade_sections(1, 0.)
    reach = np.hypot(P[..., 0], P[..., 2])
    y = float(np.median(P[..., 1][reach > .65 * ROTOR_RADIUS]))
    angle = np.linspace(0, 2 * math.pi, SWEEP_SEGMENTS, endpoint=False)
    points = np.array([[(ring * math.cos(a), y, ring * math.sin(a)) for a in angle] for ring in SWEEP_RINGS])
    index = np.arange(len(SWEEP_RINGS) * SWEEP_SEGMENTS).reshape(len(SWEEP_RINGS), SWEEP_SEGMENTS)
    a, b = index[:-1], np.roll(index[:-1], -1, axis=1)
    c, d = index[1:], np.roll(index[1:], -1, axis=1)
    faces = np.concatenate([np.stack((a, b, c), -1).reshape(-1, 3), np.stack((b, d, c), -1).reshape(-1, 3)])
    return points.reshape(-1, 3), faces


def sweep_colours(share):
    """RGBA of each annulus point: the smeared blade's colour (lighter toward the thin tips) and the display alpha
    from the chords' share of the circle."""
    radii = [ring for ring, _ in SWEEP_TONE]
    rgb = np.column_stack([np.interp(SWEEP_RINGS, radii, [tone[k] for _, tone in SWEEP_TONE]) for k in range(3)])
    alpha = np.minimum(SWEEP_MOST, SWEEP_GAIN * np.sqrt(np.asarray(share)))
    return np.repeat(np.column_stack((rgb, alpha)), SWEEP_SEGMENTS, axis=0)


def sweep_phase(turn, azimuth, points, centre):
    """Each annulus point's place behind the nearer blade of a rotor whose blades point along `azimuth` at rest: the
    blade count times the angle back to the chord's middle (radians), positive behind the blade whichever way it
    turns. The shutter integrates the chord over it."""
    theta = np.arctan2(points[:, 2], points[:, 0])
    ring = np.repeat(np.arange(len(SWEEP_RINGS)), SWEEP_SEGMENTS)
    return turn * (BLADES * (theta - azimuth) - centre[ring])


# ---- fins, skids, lights -----------------------------------------------------------------------------------------
FIN_CANT = 12.0                   # degrees from vertical, lower edge outward


def fin(side, rows=10, count=29):
    """A stabiliser hanging under the rear beam that runs fore and aft: a swept panel, canted a little outward."""
    z0 = INNER_RADIUS * math.sin(math.radians(150))          # 1.165: the beam from the inner to the outer rear motor
    span = .72
    c = math.radians(FIN_CANT)
    down = np.array([0, -math.cos(c), side * math.sin(c)])
    thickness_axis = np.cross([1., 0, 0], down)
    thickness_axis /= np.linalg.norm(thickness_axis)
    sections = []
    for s in np.linspace(0, 1, rows):
        le = -2.30 - .62 * s ** 1.1                  # the leading edge sweeps back
        te = -3.52 + .02 * s                         # the trailing edge stands nearly upright
        shrink = 1.0 if s < .9 else math.sqrt(max(1 - ((s - .9) / .1) ** 2, .02))
        chord = (le - te) * (.7 + .3 * shrink)
        root = np.array([le, BEAM_Y - .04, side * z0]) + down * span * s
        foil = naca(0, .06 * shrink + .008, count)
        sections.append(root + np.outer(-foil[:, 0] * chord, [1, 0, 0]) + np.outer(foil[:, 1] * chord, thickness_axis))
    skin = grid(np.asarray(sections), closed_v=True)
    return Mesh.join([skin, fan(sections[-1][:-1], down)])


def skid(side, rows=28):
    """One skid: a flat bar on the ground, the front turned up."""
    x = np.concatenate((np.linspace(-1.05, 1.08, rows - 8), 1.08 + .30 * np.sin(np.linspace(0, 1, 9)[1:] * math.pi / 2)))
    lift = .018 + .15 * smoothstep(1.06, 1.40, x) ** 1.6           # the section is 3.6 cm deep: it stands on y = 0
    points = np.column_stack((x, lift, np.full_like(x, side * .62)))
    # tube() lays a section's first column along `lean` (up) and its second across: 3.6 cm deep, 9.2 cm wide
    return tube(points, 1.0, section=oval(.018, .046, 20, exponent=3.0), lean=[0, 1, 0])


def leg(points, chord, thickness, count=17):
    """A faired leg along a polyline, its chord along the airflow (+X)."""
    foil = naca(0, thickness / chord, count)
    section = np.column_stack(((.5 - foil[:, 0]) * chord, foil[:, 1] * chord))
    return tube(points, 1.0, section=section, lean=[1, 0, 0])


def legs(side):
    """(front leg, rear leg) of one side: white front struts, black blade-like rear struts."""
    front = leg([[.80, .03, side * .62], [.76, .25, side * .53], [.70, .47, side * .40]], .075, .034)
    rear = leg([[-.62, .03, side * .62], [-.70, .22, side * .62], [-.80, .44, side * .58], [-.90, .66, side * .50]], .13, .030)
    return front, rear


def lights():
    """{material: [Mesh]}: red to port and green to starboard on the ring abeam, white at the back of the ring, a
    red beacon on the hub, a white landing light in the nose."""
    edge = RIM_RADIUS + RING_SECTION[:, 0].max() + .004
    return {"light_red": [lens([0, BEAM_Y, -edge], .022, (.9, .8, .6)), lens([0, BEAM_Y + .116, 0], .028, (1, .7, 1))],
            "light_green": [lens([0, BEAM_Y, edge], .022, (.9, .8, .6))],
            "light_white": [lens([-edge, BEAM_Y, 0], .020, (.6, .8, .9)), lens([1.700, .815, 0], .030, (.7, .45, 1.4))]}


# ---- the interior -------------------------------------------------------------------------------------------------
def seat(detail=1.0):
    """{material: Mesh} of one seat in its node's frame: the origin on the floor under the hips, +X ahead."""
    def n(count, least):
        return max(int(round(count * detail)), least)
    lean = rotation("z", 14.0)                     # the back reclines
    upholstery = [blob([.06, SEAT_M - .045, 0], [.25, .05, .235], .25, rotation("z", 4.0), n(14, 8), n(28, 12)),
                  blob([-.29, SEAT_M + .36, 0], [.055, .36, .225], .25, lean, n(14, 8), n(28, 12)),
                  blob([-.40, SEAT_M + .82, 0], [.06, .115, .15], .35, lean, n(12, 8), n(24, 12))]
    trim = [blob([-.02, .13, 0], [.20, .13, .16], .3, None, n(10, 6), n(24, 12))]
    for z in (-.245, .245):
        trim.append(blob([-.04, SEAT_M + .20, z], [.22, .028, .034], .3, None, n(8, 6), n(16, 10)))
    return {"upholstery": Mesh.join(upholstery), "trim": Mesh.join(trim)}


PANEL_TILT = 24.0                 # the instrument panel's face leans back from vertical
PANEL = (.99, .99, .54)           # x, y of the face's middle, half width
SCREENS = (("pfd", -SEAT_Z), ("nav", 0.), ("system", SEAT_Z))
SCREEN_SIZE = (.19, .135)


def panel_face_frame():
    """(right, up, facing) unit vectors of the panel's face: it faces the seats (-X) and leans back."""
    t = math.radians(PANEL_TILT)
    up = np.array([math.sin(t), math.cos(t), 0.])
    return np.array([0., 0., 1.]), up, np.array([-math.cos(t), math.sin(t), 0.])


def screens():
    """The cockpit record's screens: centre, width, height, right and up, just in front of the panel's face."""
    right, up, facing = panel_face_frame()
    out = []
    for name, z in SCREENS:
        centre = np.array([PANEL[0], PANEL[1], z]) + facing * .004
        out.append({"id": name, "center": [round(float(v), 5) for v in centre], "width": SCREEN_SIZE[0],
                    "height": SCREEN_SIZE[1], "right": [round(float(v), 5) for v in right], "up": [round(float(v), 5) for v in up]})
    return out


def interior(detail=1.0):
    """{material: Mesh} of what is fixed in the cabin: floor, bulkhead, console, panel, screens, controls."""
    def n(count, least):
        return max(int(round(count * detail)), least)
    right, up, facing = panel_face_frame()
    frame = np.column_stack((-facing, up, right))          # the panel's own x (into it), y (up its face), z (right)
    panel = blob([PANEL[0] - facing[0] * .07, PANEL[1] - facing[1] * .07, 0], [.07, .16, PANEL[2]], .28, frame, n(12, 8), n(40, 16))
    hood = blob([PANEL[0] + .03, PANEL[1] + .17, 0], [.13, .025, PANEL[2] - .02], .3, rotation("z", -8.0), n(8, 6), n(36, 14))
    console = blob([.28, FLOOR_Y + .20, 0], [.40, .20, .052], .28, None, n(10, 6), n(24, 12))
    glass = []
    for _, z in SCREENS:
        w, h = SCREEN_SIZE
        corners = np.array([[0, -h / 2, -w / 2], [0, -h / 2, w / 2], [0, h / 2, w / 2], [0, h / 2, -w / 2]])
        world = corners @ frame.T + [PANEL[0], PANEL[1], z] + facing * .002
        quad = Mesh(world, np.tile(facing, (4, 1)), [[0, 1], [1, 1], [1, 0], [0, 0]], [[0, 1, 2], [0, 2, 3]])
        tri = quad.p[quad.f]
        if np.sum(np.cross(tri[:, 1] - tri[:, 0], tri[:, 2] - tri[:, 0]) @ facing) < 0:
            quad.f = quad.f[:, ::-1]
        glass.append(quad)
    controls = []
    hand = np.array([SEAT_X + .20, FLOOR_Y + SEAT_M + .21, -SEAT_Z])
    for side in (-1, 1):                                    # power lever outboard, side-stick inboard
        foot = hand + [0, -.03, side * .245]
        controls.append(tube([foot, foot + [.01, .08, 0]], .011, 12))
        controls.append(blob(foot + [.012, .11, 0], [.022, .042, .020], .55, rotation("z", -8.0), n(10, 6), n(16, 10)))
    return {"floor": floor_panel(n(24, 8)), "liner": bulkhead(n(48, 24)), "trim": Mesh.join([panel, hood, console]),
            "screen": Mesh.join(glass), "control": Mesh.join(controls)}
