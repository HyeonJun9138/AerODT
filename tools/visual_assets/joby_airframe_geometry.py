"""Shapes of the Joby S4 display airframe, lofted from sections (2026-11-25).

The acquired model is a 12,840-triangle game mesh: slab wings and tail, can-shaped nacelles, paddle blades and
windows painted on. This module draws the same aircraft again on the same skeleton (rotor hubs, tilt hinges, cabin
envelope, wheel positions, all read off the acquired model) as smooth lofted surfaces:

- a fuselage of superellipse sections whose envelope is the acquired shell's, so the fitted cabin still sits inside;
- a gull wing and a V tail with real aerofoil sections, twist, and control surfaces that are their own closed bodies;
- nacelles, spinners and booms as bodies of revolution, and five-blade propellers with twist and drooped tips;
- a tricycle landing gear with faired legs.

Since 2026-12-29 the flown model takes its mechanical parts (tilt joints, hubs, gear, brackets, fillets, lights) from
the pinned source/parts.glb that blender/joby_s4_parts.py draws round these same surfaces; `lofts` is what stays here.
The plain nacelles, booms, legs and wheels below are now the far models' only.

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
DOOR = (-.20, .34, .38, 1.045)          # x from, x to, y from, y to: the side hatch the cabin was cut for. Its upper edge
                                        # stops at the cant rail: at 1.10 it ran over the crown and left slots in the roof
DOOR_CORNER = .030
DOOR_GAP = .0014                        # half the seam round the hatch, along the skin (5 mm drawn, all round)
JAMB = .0054                            # how deep the opening and the hatch are: as far in as the lining of the cabin
CABIN_AFT = -.533                       # the cabin's aft bulkhead (fit_cockpit_module.py, PLACE["joby_s4"])
NOSE_INSIDE = 1.12                      # ahead of this station the nose is lined: the windscreen looks into it
SPINDLE_TIP = 2.634                     # the wing's rounded end; the tilt bearing's ring and the pod stand outboard of it
TIP_ROUND = .030                        # the span it is rounded over
TAIL_END = .925                         # the V tail's panel ends here (fraction to the hinge), clear of the tilting pod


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
    """Indexed triangles with their own normals, metric UVs and, where something was worked out, a shade per point
    (baked occlusion, 0 to 1)."""

    def __init__(self, positions, normals, uv, faces, shade=None):
        self.p = np.asarray(positions, float).reshape(-1, 3)
        self.n = np.asarray(normals, float).reshape(-1, 3)
        self.uv = np.asarray(uv, float).reshape(-1, 2)
        self.f = np.asarray(faces, int).reshape(-1, 3)
        self.c = np.ones(len(self.p)) if shade is None else np.asarray(shade, float).reshape(-1)

    @staticmethod
    def join(meshes):
        meshes = [m for m in meshes if m is not None and len(m.f)]
        if not meshes:
            return Mesh(np.zeros((0, 3)), np.zeros((0, 3)), np.zeros((0, 2)), np.zeros((0, 3), int))
        offsets = np.cumsum([0] + [len(m.p) for m in meshes[:-1]])
        return Mesh(np.vstack([m.p for m in meshes]), np.vstack([m.n for m in meshes]),
                    np.vstack([m.uv for m in meshes]), np.vstack([m.f + o for m, o in zip(meshes, offsets)]),
                    np.concatenate([m.c for m in meshes]))

    def mirrored(self):
        """The same body on the other side of the aircraft (z -> -z), still facing outward."""
        s = np.array([1., 1., -1.])
        return Mesh(self.p * s, self.n * s, self.uv, self.f[:, ::-1], self.c)

    def moved(self, matrix):
        """Rigidly moved by a 4x4 matrix."""
        m = np.asarray(matrix, float)
        return Mesh(self.p @ m[:3, :3].T + m[:3, 3], self.n @ m[:3, :3].T, self.uv, self.f, self.c)

    def offset(self, distance):
        return Mesh(self.p + self.n * distance, self.n, self.uv, self.f, self.c)

    def inward(self):
        """The same surface seen from the other side."""
        return Mesh(self.p, -self.n, self.uv, self.f[:, ::-1], self.c)

    def welded(self):
        """The same surface with each distinct corner kept once (a cut leaves one for every triangle it divides)."""
        rows = np.round(np.column_stack((self.p, self.n, self.uv, self.c)), 6) + 0.
        _, first, index = np.unique(rows, axis=0, return_index=True, return_inverse=True)
        order = np.argsort(first)
        place = np.empty(len(order), int)
        place[order] = np.arange(len(order))
        keep = first[order]
        f = place[index.reshape(-1)][self.f]
        flat = (f[:, 0] == f[:, 1]) | (f[:, 1] == f[:, 2]) | (f[:, 2] == f[:, 0])
        return Mesh(self.p[keep], self.n[keep], self.uv[keep], f[~flat], self.c[keep])

    def compact(self):
        used = np.unique(self.f)
        remap = np.full(len(self.p), -1)
        remap[used] = np.arange(len(used))
        return Mesh(self.p[used], self.n[used], self.uv[used], remap[self.f], self.c[used])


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
        P, N, UV, F, C = [mesh.p], [mesh.n], [mesh.uv], [whole], [mesh.c]
        extra_p, extra_n, extra_uv, extra_f, extra_c = [], [], [], [], []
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
                    extra_c.append(mesh.c[a] + t * (mesh.c[b] - mesh.c[a]))
                    poly.append(base + len(extra_p) - 1)
            for i in range(1, len(poly) - 1):
                extra_f.append((poly[0], poly[i], poly[i + 1]))
        if extra_p:
            P.append(np.asarray(extra_p)); N.append(np.asarray(extra_n)); UV.append(np.asarray(extra_uv))
            F.append(np.asarray(extra_f, int))
            C.append(np.asarray(extra_c))
        parts.append(Mesh(np.vstack(P), np.vstack(N), np.vstack(UV), np.vstack(F), np.concatenate(C)).compact())
    return parts[0], parts[1]


def thin(mesh, height=.0006, turn=17., shade=.05, longest=.40, rounds=40):
    """The same surface with fewer triangles where it is nearly flat: corners are merged into a neighbour, never moved.

    What stays keeps its place, its normal and its shade, and every border (a cut, a seam, a paint line) keeps all its
    corners, so nothing opens. `height`: how far a corner that goes may stand off the new triangles, summed over all that
    went before it. `turn`: the most, in degrees, a new triangle may lean from the normals at its corners.
    """
    m = mesh.welded()
    P, N, U, C, F = m.p, m.n, m.uv, m.c, m.f
    count, lean = len(P), math.cos(math.radians(turn))
    off = np.zeros(count)

    def spread(a, b, c):
        """Twice the area a triangle has on the texture."""
        s, t = U[b] - U[a], U[c] - U[a]
        return np.abs(s[:, 0] * t[:, 1] - s[:, 1] * t[:, 0])
    wide = np.linalg.norm(np.cross(P[F[:, 1]] - P[F[:, 0]], P[F[:, 2]] - P[F[:, 0]]), axis=1)
    weight = np.bincount(F.reshape(-1), weights=np.repeat(wide, 3), minlength=count)
    scale = np.bincount(F.reshape(-1), weights=np.repeat(spread(*F.T), 3), minlength=count) / np.maximum(weight, 1e-15)
    for _ in range(rounds):
        sides = np.concatenate((F[:, [0, 1]], F[:, [1, 2]], F[:, [2, 0]]))
        low = np.sort(sides, axis=1)
        key = low[:, 0] * count + low[:, 1]
        edges, uses = np.unique(key, return_counts=True)
        a, b = edges // count, edges % count
        fixed = np.zeros(count, bool)
        fixed[a[uses != 2]] = fixed[b[uses != 2]] = True
        # corners that share a neighbour more than twice cannot be merged without folding the surface
        ring = np.concatenate((np.column_stack((a, b)), np.column_stack((b, a))))
        ring = ring[np.argsort(ring[:, 0] * count + ring[:, 1])]
        start = np.searchsorted(ring[:, 0], np.arange(count + 1))
        corner = F.reshape(-1)
        by = np.argsort(corner, kind="stable")
        first = np.searchsorted(corner[by], np.arange(count + 1))
        # every way to merge u into a neighbour v: the triangles of u that do not hold v get v for u
        ways = ring[~fixed[ring[:, 0]]]
        ways = ways[(np.abs(C[ways[:, 0]] - C[ways[:, 1]]) < shade) & ((N[ways[:, 0]] * N[ways[:, 1]]).sum(axis=1) > math.cos(math.radians(2 * turn)))]
        if not len(ways):
            break
        many = first[ways[:, 0] + 1] - first[ways[:, 0]]
        way = np.repeat(np.arange(len(ways)), many)
        slot = np.arange(many.sum()) - np.repeat(np.cumsum(many) - many, many)
        tri = by[first[ways[way, 0]] + slot]
        face, at = F[tri // 3], tri % 3
        rows = np.arange(len(face))
        v = ways[way, 1]
        kept = ~(face == v[:, None]).any(axis=1)
        x, y = face[rows, (at + 1) % 3], face[rows, (at + 2) % 3]
        new = np.cross(P[x] - P[v], P[y] - P[v])
        area = np.linalg.norm(new, axis=1)
        flat = new / np.maximum(area, 1e-15)[:, None]
        rise = np.abs(((P[ways[way, 0]] - P[v]) * flat).sum(axis=1))
        far = np.maximum(np.linalg.norm(P[x] - P[v], axis=1), np.linalg.norm(P[y] - P[v], axis=1))
        skew, was = spread(v, x, y), scale[ways[way, 0]] * area
        good = (np.minimum(np.minimum((flat * N[v]).sum(axis=1), (flat * N[x]).sum(axis=1)), (flat * N[y]).sum(axis=1)) > lean) & (area > .06 * far ** 2) & (far < longest)
        good &= (rise + off[ways[way, 0]] < height) & (skew >= .6 * was) & (skew <= 1.7 * was)
        bad = np.bincount(way, weights=(~good & kept), minlength=len(ways)) > 0
        cost = np.zeros(len(ways))
        np.maximum.at(cost, way[kept], rise[kept])
        # u and v share exactly the two corners beside their edge
        shared = np.bincount(way, weights=~kept, minlength=len(ways)) == 2
        pick = np.flatnonzero(~bad & shared)
        width = start[ways[pick, 1] + 1] - start[ways[pick, 1]]
        walk = np.repeat(np.arange(len(pick)), width)
        other = ring[start[ways[pick[walk], 1]] + np.arange(width.sum()) - np.repeat(np.cumsum(width) - width, width), 1]
        pairs, wanted = ring[:, 0] * count + ring[:, 1], ways[pick[walk], 0] * count + other          # `ring` is in order
        joined = pairs[np.minimum(np.searchsorted(pairs, wanted), len(pairs) - 1)] == wanted
        pick = pick[np.bincount(walk, weights=joined, minlength=len(pick)) == 2]
        if len(pick) < 8:
            break
        pick = pick[np.lexsort((ways[pick, 1], ways[pick, 0], np.round(cost[pick] + off[ways[pick, 0]], 9)))]
        # at once only where they do not touch: a corner goes if it comes first within two steps of itself
        rank = np.full(count, len(ways) + 1)
        np.minimum.at(rank, ways[pick, 0], np.arange(len(pick)))
        near = rank.copy()
        for _step in range(2):
            wide = near.copy()
            np.minimum.at(wide, ring[:, 0], near[ring[:, 1]])
            near = wide
        chosen = pick[rank[ways[pick, 0]] == np.arange(len(pick))]
        chosen = chosen[near[ways[chosen, 0]] == rank[ways[chosen, 0]]]
        u, v = ways[chosen, 0], ways[chosen, 1]
        np.maximum.at(off, v, off[u] + cost[chosen])
        to = np.arange(count)
        to[u] = v
        F = to[F]
        F = F[(F[:, 0] != F[:, 1]) & (F[:, 1] != F[:, 2]) & (F[:, 2] != F[:, 0])]
    return Mesh(P, N, U, F, C).compact()


def refine(mesh, fields, size, passes=3):
    """Divide the triangles a cut line will pass, so window corners and seams come out round. An edge is halved in every
    triangle that shares it (no cracks), and its new middle is lifted onto the curve the two normals describe."""
    m = mesh
    for _ in range(passes):
        e = np.concatenate((m.f[:, [0, 1]], m.f[:, [1, 2]], m.f[:, [2, 0]]))
        key = np.sort(e, axis=1)
        edges, at = np.unique(key, axis=0, return_inverse=True)
        at = at.reshape(3, -1).T                                # the three edges of each triangle
        a, b = edges.T
        d = m.p[b] - m.p[a]
        length = np.linalg.norm(d, axis=1)
        middle = (m.p[a] + m.p[b]) / 2
        near = np.zeros(len(edges), bool)
        for field in fields:
            f = field(m.p)
            near |= np.minimum(np.minimum(np.abs(f[a]), np.abs(f[b])), np.abs(field(middle))) < .6 * length
        cut = near & (length > size)
        if not cut.any():
            break
        # a triangle with any cut edge also halves its longest one: no slivers build up from pass to pass
        for _ in range(4):
            some = cut[at].any(axis=1)
            longest = at[np.arange(len(at)), length[at].argmax(axis=1)]
            grown = cut.copy()
            grown[longest[some]] = True
            if (grown == cut).all():
                break
            cut = grown
        number = np.full(len(edges), -1)
        number[cut] = len(m.p) + np.arange(cut.sum())
        a, b, d, middle = a[cut], b[cut], d[cut], middle[cut]
        n = m.n[a] + m.n[b]
        n /= np.maximum(np.linalg.norm(n, axis=1, keepdims=True), 1e-12)
        middle = middle + n * (((d * m.n[a]).sum(1) - (d * m.n[b]).sum(1)) / 8 * -1)[:, None]
        faces = []
        for tri, ids in zip(m.f, at):
            x = number[ids]
            i, j, k = tri
            p, q, r = x                                          # middles of ij, jk, ki
            c = int((x >= 0).sum())
            if c == 0:
                faces.append((i, j, k))
            elif c == 3:
                faces += [(i, p, r), (p, j, q), (r, q, k), (p, q, r)]
            else:
                while x[0] < 0 or (c == 2 and x[1] < 0):        # turn it until the cut edges come first
                    x = np.roll(x, -1)
                    i, j, k = j, k, i
                p, q, r = x
                if c == 1:
                    faces += [(i, p, k), (p, j, k)]
                else:
                    faces += [(p, j, q), (i, p, q), (i, q, k)]
        m = Mesh(np.vstack((m.p, middle)), np.vstack((m.n, n)), np.vstack((m.uv, (m.uv[a] + m.uv[b]) / 2)),
                 np.asarray(faces, int), np.concatenate((m.c, (m.c[a] + m.c[b]) / 2)))
    return m


SEAM = .0010                   # half a panel gap: 3.8 mm drawn
SEAM_DEPTH = .0012


def groove(mesh, field, region=None, half=SEAM, depth=SEAM_DEPTH):
    """A panel gap along field = 0 (inside region < 0): returns the skin without the gap, and the gap's floor, which
    reaches under both edges so nothing shows through."""
    rest, floor = [], mesh
    if region is not None:
        floor, away = split(mesh, region(mesh.p))
        rest.append(away)
    body = floor
    for sign in (1, -1):
        gap, side = split(body, sign * field(body.p) - half)
        rest.append(side)
        body = gap
        wide, _ = split(floor, sign * field(floor.p) - half * 4)
        floor = wide
    return Mesh.join(rest), floor.offset(-depth)


def rim_wall(mesh, depth):
    """The edge of a plate: a wall from its border down along its normals, facing away from it."""
    m = mesh.welded()
    e = np.concatenate((m.f[:, [0, 1]], m.f[:, [1, 2]], m.f[:, [2, 0]]))
    third = np.concatenate((m.f[:, 2], m.f[:, 0], m.f[:, 1]))
    _, first, times = np.unique(np.sort(e, axis=1), axis=0, return_index=True, return_counts=True)
    first = first[times == 1]
    i, j = e[first].T
    away = (m.p[i] + m.p[j]) / 2 - m.p[third[first]]
    up = (m.n[i] + m.n[j]) / 2
    n = np.cross(m.p[j] - m.p[i], up)
    n /= np.maximum(np.linalg.norm(n, axis=1, keepdims=True), 1e-12)
    n *= np.where((n * away).sum(axis=1) < 0, -1, 1)[:, None]
    p = np.vstack((m.p[i], m.p[j], m.p[j] - m.n[j] * depth, m.p[i] - m.n[i] * depth))
    k, r = len(i), np.arange(len(i))
    f = np.concatenate((np.column_stack((r, r + k, r + 2 * k)), np.column_stack((r, r + 2 * k, r + 3 * k))))
    wrong = (np.cross(p[f[:, 1]] - p[f[:, 0]], p[f[:, 2]] - p[f[:, 0]]) * np.vstack((n, n))).sum(axis=1) < 0
    f[wrong] = f[wrong][:, ::-1]
    return Mesh(p, np.tile(n, (4, 1)), np.tile(m.uv[i], (4, 1)), f)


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


def fuselage_depth(points):
    """About how deep points lie under the fuselage's skin, negative outside: continuous, so a mesh can be cut by it."""
    p = np.asarray(points, float)
    yb, yt, hw, yw, n = fuselage_section(p[:, 0])
    half = np.where(p[:, 1] >= yw, yt - yw, yw - yb)
    a, b = np.abs(p[:, 2]) / np.maximum(hw, 1e-9), np.abs(p[:, 1] - yw) / np.maximum(half, 1e-9)
    return (1 - np.minimum((a ** n + b ** n) ** (1 / n), 3.)) * np.minimum(hw, half)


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
    round_end = TAIL_X + np.array([.12, .085, .057, .036, .020, .009, .0025])        # the cone's end is short and round
    x = np.concatenate((x[x > round_end[0] + .02], round_end, [TAIL_X]))
    stations = len(x)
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
    # the lid turns up over the crown almost straight: how far a point is from that line, not how far below it
    bx = np.concatenate((np.linspace(-.66, .40, 20), np.linspace(.41, .60, 60), [1.40]))
    line = np.column_stack((bx, pchip(*zip(*LID), bx)))
    a, d = line[:-1], np.diff(line, axis=0)
    away = np.full(len(x), np.inf)
    for (ax, ay), (dx, dy) in zip(a, d):
        t = np.clip(((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy), 0, 1)
        away = np.minimum(away, np.hypot(x - ax - t * dx, y - ay - t * dy))
    f = smooth_max(sill - y, np.where(y > lid, away, -away), .012)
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


def _door_reach(x, y):
    """How far (x, y) is from the hatch's middle lines beyond its half width and half height, along the skin."""
    x0, x1, y0, y1 = DOOR
    x, y = np.asarray(x, float), np.asarray(y, float)
    edge = np.where(y > (y0 + y1) / 2, y1, y0)
    slope = (skin_z(x, edge + 1e-3) - skin_z(x, edge - 1e-3)) / 2e-3      # the skin leans there: a gap drawn level
    return (np.abs(x - (x0 + x1) / 2) - (x1 - x0) / 2,                    # would open wide under the belly
            (np.abs(y - (y0 + y1) / 2) - (y1 - y0) / 2) * np.sqrt(1 + slope ** 2))


def door_field(p, side, gap=0.):
    """Negative on the side hatch of one side (+1 starboard, -1 port): a rectangle with rounded corners, measured along
    the skin, `gap` inside its outline."""
    qx, qy = _door_reach(p[:, 0], p[:, 1])
    qx, qy = qx + DOOR_CORNER, qy + DOOR_CORNER
    f = np.minimum(np.maximum(qx, qy), 0) + np.hypot(np.maximum(qx, 0), np.maximum(qy, 0)) - DOOR_CORNER
    return np.maximum(f + gap, -p[:, 2] * side + .05)


def door_outline(grow, count=96):
    """The hatch's outline `grow` outside its nominal one (a closed run of x, y, and the way out in that plane)."""
    x0, x1, y0, y1 = DOOR
    per = count // 12
    r = DOOR_CORNER
    turn = np.linspace(0, math.pi / 2, per + 1)
    points = []
    for (cx, sx), (cy, sy), start in (((x1, 1), (y0, -1), -math.pi / 2), ((x1, 1), (y1, 1), 0.), ((x0, -1), (y1, 1), math.pi / 2),
                                      ((x0, -1), (y0, -1), math.pi)):
        ax, ay = np.cos(start + turn), np.sin(start + turn)
        xs = cx - sx * r + (r + grow) * ax
        out = r - (r + grow) * np.abs(ay)                 # how far inside the edge, along the skin
        edge = np.full_like(xs, cy)
        slope = (skin_z(xs, edge + 1e-3) - skin_z(xs, edge - 1e-3)) / 2e-3
        points.append(np.column_stack((xs, cy - sy * out / np.sqrt(1 + slope ** 2), ax, ay)))
    corners = points
    run = []
    for k, corner in enumerate(corners):
        run.append(corner)
        a, b = corner[-1], corners[(k + 1) % 4][0]
        steps = (y1 - y0) / .016 if k % 2 == 0 else (x1 - x0) / .045       # close round the body, wide along it
        t = np.linspace(0, 1, max(int(steps * count / 96), 2) + 1)[1:-1, None]
        run.append(a + (b - a) * t)
    run = np.vstack(run)
    return np.vstack((run, run[:1]))


def skin_z(x, y):
    """Half width of the fuselage skin at station x and height y."""
    yb, yt, hw, yw, n = fuselage_section(x)
    half = np.where(y >= yw, yt - yw, yw - yb)
    v = np.clip(np.abs(y - yw) / np.maximum(half, 1e-9), 0, 1)
    return hw * (1 - v ** n) ** (1 / n)


def _skin_normal(x, y):
    e = 1e-3
    normal = np.column_stack((-(skin_z(x + e, y) - skin_z(x - e, y)) / (2 * e), -(skin_z(x, y + e) - skin_z(x, y - e)) / (2 * e), np.ones(len(x))))
    return normal / np.linalg.norm(normal, axis=1, keepdims=True)


def door_frame(side, grow, depth, count=96):
    """A band from the skin inward along the hatch's outline (`grow` widens the outline), `depth` square to the skin: the
    jamb of the opening, or the edge of the door. The cabin's lining (cabin_liner.py) meets its inner edge. Faces the middle of the hatch; use .inward() for a door's edge."""
    outline = door_outline(grow, count)
    xs, ys = outline[:, 0], outline[:, 1]
    rim = np.column_stack((xs, ys, skin_z(xs, ys)))
    rings = np.stack([rim, rim - _skin_normal(xs, ys) * depth]) * [1, 1, side]
    band = grid(rings, outward=[(DOOR[0] + DOOR[1]) / 2, (DOOR[2] + DOOR[3]) / 2, side * .33], closed_v=True)
    # every normal looks across the opening, not along the skin
    normals = np.tile(np.column_stack((-outline[:, 2:4], np.zeros(len(outline)))), (2, 1))
    normals /= np.linalg.norm(normals, axis=1, keepdims=True)
    faces = band.f
    tri = band.p[faces]
    wrong = np.sum(np.cross(tri[:, 1] - tri[:, 0], tri[:, 2] - tri[:, 0]) * normals[faces].mean(axis=1), axis=1) < 0
    faces = np.where(wrong[:, None], faces[:, ::-1], faces)
    return Mesh(band.p, normals, band.uv, faces)


def door_seal(side, count=96):
    """The bulb seal the hatch closes on: down the jamb and across behind the gap, so the seam is dark all round. It lies
    between the skin and the cabin's lining, which is .0055 inside it (fit_cockpit_module.PLACE): deeper, it stood out of
    the lining beside the door as a wide black band."""
    rows = []
    for grow, depth in ((DOOR_GAP * 1.1, .0020), (DOOR_GAP * 1.1, .0040), (-.0080, .0044)):
        outline = door_outline(grow, count)
        x, y = outline[:, 0], outline[:, 1]
        rows.append((np.column_stack((x, y, skin_z(x, y))) - _skin_normal(x, y) * depth) * [1, 1, side])
    middle = [(DOOR[0] + DOOR[1]) / 2, (DOOR[2] + DOOR[3]) / 2]
    band = grid(np.stack(rows), closed_v=True)
    facing = band.p * [0, .3, 1] - [0, middle[1] * .3, 0]
    if (np.sum(band.n * facing, axis=1).mean() < 0):
        band = band.inward()
    return band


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


SURFACE_GAP = .003             # a control surface ends this far from the rib beside it (6 mm drawn)


class Wing:
    """The gull wing (starboard half; mirror it for port)."""
    ROOT, TIP = 0., SPINDLE_TIP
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
        if z > cls.TIP - TIP_ROUND:     # rounded tip
            t = (z - (cls.TIP - TIP_ROUND)) / TIP_ROUND
            shrink = max(math.sqrt(max(1 - t * t, 0)), .08)
        foil = aerofoil(.030, float(cls.thickness(z)), count)
        if shrink < 1:
            foil = foil * [1, shrink]
            le = le + chord_dir * chord * (1 - shrink) * .35
            chord = chord * shrink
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
    """The fixed part ahead of `at` closed by a concave cove wall, the moving part behind it with a round nose, or the
    whole section with its points where the fixed part has them, so neighbouring bays meet without a crack."""
    half = len(foil) // 2
    upper, lower = foil[:half + 1][::-1], foil[half:]          # both LE -> TE
    yu, yl = _surface_at(foil, at)
    if part == "full":
        xs = np.concatenate((at * np.sin(np.linspace(0, math.pi / 2, count)) ** 1.6, np.linspace(at, 1, 8)[1:]))
        up = np.column_stack((xs, np.interp(xs, upper[:, 0], upper[:, 1])))[::-1]
        low = np.column_stack((xs, np.interp(xs, lower[:, 0], lower[:, 1])))[1:]
        return np.vstack((up, low, up[:1]))
    if part == "main":
        xs = at * np.sin(np.linspace(0, math.pi / 2, count)) ** 1.6          # clustered at the leading edge
        up = np.column_stack((xs, np.interp(xs, upper[:, 0], upper[:, 1])))[::-1]     # cut -> LE on top
        low = np.column_stack((xs, np.interp(xs, lower[:, 0], lower[:, 1])))[1:]      # LE -> cut below
        # the cove: a shallow arc from the lower lip up to the upper lip, hollowed forward
        t = np.linspace(0, 1, 9)[1:-1]
        wall = np.column_stack((at - .020 * np.sin(math.pi * t), yl + (yu - yl) * t))
        return np.vstack((up, low, wall, up[:1]))
    gap = .009
    start = at + gap
    radius = (yu - yl) / 2 * .98
    xs = start + radius + (1 - start - radius) * np.linspace(0, 1, max(count - 8, 3)) ** 1.25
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


def bay(sections, count):
    """The fixed part of a control surface's bay: (its skin, open at the back; the cove that closes it)."""
    P = np.asarray(sections)
    edge = 2 * count - 2                                  # the lower lip's column (cut_section: count + count - 1 points)
    ahead = P[:, count - 1].mean(axis=0) + [.2, 0, 0]
    return grid(P[:, :edge + 1]), grid(P[:, edge:], outward=ahead)


def cap(section, normal):
    return fan(np.asarray(section)[:-1], normal)


def wing_half(step=.05, count=29):
    """Starboard wing: {'skin': Mesh, 'surfaces': [(span from, span to, Mesh, hinge point, hinge axis)]}."""
    W = Wing
    skins, coves, surfaces = [], [], []
    cuts = [W.ROOT] + [z for pair in W.SURFACES for z in pair] + [W.TIP]
    kinds = ["full"]
    for _ in W.SURFACES:
        kinds += ["main", "full"]
    for (z0, z1), kind in zip(zip(cuts[:-1], cuts[1:]), kinds):
        rows = max(int((z1 - z0) / step), 3) + 1
        zs = np.linspace(z0, z1, rows)
        if z1 == W.TIP:
            zs = np.concatenate((np.linspace(z0, W.TIP - TIP_ROUND, 2)[:-1], W.TIP - TIP_ROUND + TIP_ROUND * np.sin(np.linspace(0, math.pi / 2, 8))))
        if kind == "main":
            skin, cove = bay([W.station(z, kind, count) for z in zs], count)
            skins.append(skin)
            coves.append(cove)
            # ribs closing the full sections either side of the flap bay
            for z, n in ((z0, 1), (z1, -1)):
                coves.append(fan(_aft_outline(W, z), [0, 0, n]))
            flap = [W.station(z, "flap", count) for z in np.linspace(z0 + SURFACE_GAP, z1 - SURFACE_GAP, rows)]
            body = Mesh.join([loft(flap), cap(flap[0], [0, 0, -1]), cap(flap[-1], [0, 0, 1])])
            a, b = W.hinge(z0), W.hinge(z1)
            surfaces.append((z0, z1, body, (a + b) / 2, (b - a) / np.linalg.norm(b - a)))
        else:
            skins.append(loft([W.station(z, kind, count) for z in zs]))
    return {"skin": Mesh.join(skins), "cove": Mesh.join(coves), "surfaces": surfaces}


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

    @staticmethod
    def rake(t):
        """The leading edge sweeps back into the tilt joint's fairing over the panel's last fifth: how much of the
        section ahead of 45 % chord is left."""
        return 1 - .72 * np.clip((t - .74) / (TAIL_END - .74), 0, 1) ** 2.2

    @classmethod
    def station(cls, t, part="full", count=33):
        le, chord, chord_dir, up, _ = cls.frame(t)
        foil = aerofoil(0., .115 - .02 * t, 41)
        foil = np.column_stack((np.where(foil[:, 0] < .45, .45 - (.45 - foil[:, 0]) * cls.rake(t), foil[:, 0]), foil[:, 1]))
        close = TAIL_END - .035
        if t > close:                   # rounded end
            u = (t - close) / .035
            shrink = max(math.sqrt(max(1 - u * u, 0)), .08)
            foil = foil * [1, shrink]
            le = le + chord_dir * chord * (1 - shrink) * .35
            chord = chord * shrink
        return section_points(cut_section(foil, cls.FLAP_FROM, part, count), le, chord, 0., up, chord_dir)

    @classmethod
    def hinge(cls, t):
        le, chord, chord_dir, up, _ = cls.frame(t)
        return section_points(np.array([[cls.FLAP_FROM + .035, 0.]]), le, chord, 0., up, chord_dir)[0]


def tail_half(step=.06, count=25):
    T = Tail
    a, b = T.SURFACE
    skins, coves = [], []
    surface = None
    for (t0, t1), kind in (((-.12, a), "full"), ((a, b), "main"), ((b, TAIL_END), "full")):
        ts = np.linspace(t0, t1, max(int((t1 - t0) / step), 3) + 1)
        if t1 == TAIL_END:
            ts = np.concatenate(([t0], TAIL_END - .035 + .035 * np.sin(np.linspace(0, math.pi / 2, 8))))
        if kind == "main":
            skin, cove = bay([T.station(t, kind, count) for t in ts], count)
            skins.append(skin)
            coves.append(cove)
            _, _, _, _, span = T.frame(0)
            for t, n in ((t0, 1), (t1, -1)):
                coves.append(fan(_tail_aft_outline(T, t), span * n))
            flap = [T.station(t, "flap", count) for t in np.linspace(t0 + SURFACE_GAP, t1 - SURFACE_GAP, len(ts))]
            body = Mesh.join([loft(flap), cap(flap[0], -span), cap(flap[-1], span)])
            p, q = T.hinge(t0), T.hinge(t1)
            surface = (body, (p + q) / 2, (q - p) / np.linalg.norm(q - p))
        else:
            skins.append(loft([T.station(t, kind, count) for t in ts]))
    return {"skin": Mesh.join(skins), "cove": Mesh.join(coves), "surface": surface}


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


BOOM_TABLE = ((-.115, 0.), (-.108, .010), (-.085, .0195), (-.045, .0265), (.03, .0385), (.12, .048), (.25, .056), (.55, .0625), (.85, .0645), (1.098, .063))


def boom_section(x):
    """(height of the boom's axis, its radius) at station x: it hangs under the wing, whose section closes over it, and
    fairs out ahead of the control surfaces."""
    hy = HINGES[2][1]
    return hy - .085 * (1 - smoothstep(-.22, .66, x)), pchip(*zip(*BOOM_TABLE), x)


def boom(side, rows=30, segments=28, to=None):
    """Fixed inboard boom (starboard for side=+1): from under the wing forward to the hinge ball, or only `to` there."""
    hx, hy, hz = HINGES[2]
    hx = hx if to is None else to
    xs = BOOM_TABLE[0][0] + (hx - BOOM_TABLE[0][0]) * np.linspace(0, 1, rows) ** 1.35
    y, r = boom_section(xs)
    angle = np.linspace(0, 2 * math.pi, segments + 1)
    P = np.stack([np.column_stack((np.full(segments + 1, x), yy + rr * np.cos(angle), hz + rr * np.sin(angle)))
                  for x, yy, rr in zip(xs, y, r)])
    P[:, -1] = P[:, 0]
    body = grid(P, closed_v=True)
    body.n[:segments + 1] = [-1, 0, 0]
    return body if side > 0 else body.mirrored()


SHANK = .0198                 # radius of a blade's round root (75 mm across, drawn)
SHANK_FROM = .070             # it starts inside the hub barrel, this fraction of the radius out
CHORD = ((.0, .050), (.16, .070), (.26, .104), (.42, .132), (.62, .136), (.80, .118), (.92, .088), (.972, .060), (.992, .034), (1.0, .020))


def blade_pitch(x):
    return math.atan2(.085, max(x, .08)) + math.radians(7.0)


def blade(turn, azimuth, radius=ROTOR_RADIUS, stations=30, chord_points=17):
    """One propeller blade about the origin, shaft +Y: a round shank in the hub's grip, a cuff that flattens into the
    aerofoil by a third of the radius, wide, twisted, with the tip swept back and drooped. UV: u the radius (0..1),
    v once round the section from the trailing edge, the leading edge at one half."""
    root = max(stations // 3, 4)
    span = np.concatenate((np.linspace(SHANK_FROM, .30, root + 1)[:-1],
                           .30 + .70 * np.sin(np.linspace(0, math.pi / 2, stations - root)) ** .92))
    span[-1] = 1.0
    radial = np.array([math.cos(azimuth), 0., math.sin(azimuth)])
    up = np.array([0., 1., 0.])
    motion = turn * np.cross(up, radial)
    rows, around = [], []
    for x in span:
        chord = float(pchip(*zip(*CHORD), x)) * radius
        pitch = blade_pitch(x)
        thick = float(np.interp(x, [.26, .7, 1.], [.18, .105, .08]))
        foil = naca_section(float(np.interp(x, [.26, 1.], [.04, .02])), thick, chord_points)
        foil = np.column_stack((.30 - foil[:, 0], foil[:, 1])) * chord          # about the pitch axis, nose forward
        w = float(smoothstep(.125, .31, x))
        if w < 1:
            a = np.linspace(0, 2 * math.pi, len(foil))
            foil = (1 - w) * SHANK * np.column_stack((-np.cos(a), np.sin(a))) + w * foil
        sweep = -.060 * radius * smoothstep(.55, 1.0, x) ** 2          # tip swept back
        droop = -.034 * radius * smoothstep(.84, 1.0, x) ** 1.5        # and bent toward the nacelle
        chordwise = math.cos(pitch) * motion + math.sin(pitch) * up
        normal = -math.sin(pitch) * motion + math.cos(pitch) * up
        centre = radial * x * radius + motion * sweep + up * droop
        rows.append(centre + np.outer(foil[:, 0], chordwise) + np.outer(foil[:, 1], normal))
        half = chord_points - 1                 # v by length along each surface, the leading edge at one half
        d = np.concatenate(([0], np.cumsum(np.hypot(*np.diff(foil, axis=0).T))))
        around.append(np.where(np.arange(len(foil)) <= half, .5 * d / d[half], .5 + .5 * (d - d[half]) / (d[-1] - d[half])))
    P = np.asarray(rows)
    P[:, -1] = P[:, 0]
    uv = np.dstack((np.repeat(span[:, None], P.shape[1], 1), np.asarray(around)))
    skin = grid(P, uv=uv, closed_v=True)
    tip = fan(P[-1, :-1], radial)
    tip.uv[:] = (1.0, 0.)
    return Mesh.join([skin, tip])


def propeller(turn, blades=5, phase=0., stations=20, chord_points=9):
    return Mesh.join([blade(turn, phase + 2 * math.pi * k / blades, stations=stations, chord_points=chord_points)
                      for k in range(blades)])


BLADES = 5
SWEEP_RINGS = (.112, .15, .20, .27, .36, .47, .58, .69, .79, .87, .905, .92, .965, .985, 1.0)


def sweep(turn, phase, channel, segments=50, rings=SWEEP_RINGS):
    """What a camera sees of the turning propeller (rotor_spin.js): an annulus through the blades' mid height whose
    points carry the smeared blade's colour, the share of the circle the five chords cover, and in TEXCOORD_1 their
    place behind the nearer blade. Returns (points, normals, colours, texcoord_1, triangles) about the hub."""
    x, r = np.asarray(rings, float), np.asarray(rings, float) * ROTOR_RADIUS
    chord = pchip(*zip(*CHORD), x) * ROTOR_RADIUS
    pitch = np.array([blade_pitch(v) for v in x])
    share = np.clip(BLADES * np.maximum(chord * np.cos(pitch), 2 * SHANK * (x < .2)) / (2 * math.pi * r), 0, .42)
    middle = (.30 - .5) * chord * np.cos(pitch) - .060 * ROTOR_RADIUS * smoothstep(.55, 1.0, x) ** 2     # chord's middle ahead of the radial
    height = (.30 - .5) * chord * np.sin(pitch) - .034 * ROTOR_RADIUS * smoothstep(.84, 1.0, x) ** 1.5
    height[x < .27] *= smoothstep(.125, .31, x[x < .27])
    band = (x > .91) & (x < .97)
    colour = np.where(band[:, None], [.52, .53, .52], [.045, .050, .056])
    alpha = share * smoothstep(.10, .19, x) * (1 - smoothstep(.975, 1.0, x)) * 1.1
    a = np.linspace(0, 2 * math.pi, segments, endpoint=False)
    P = np.stack([np.column_stack((q * np.cos(a), np.full(segments, h), q * np.sin(a))) for q, h in zip(r, height)])
    # motion is turn * (up x radial), toward falling atan2(z, x): the phase grows behind the blade
    at = turn * (BLADES * (a[None] - phase)) + (BLADES * middle / r)[:, None]
    tag = np.dstack((2 * channel + 3 + .45 * np.cos(at), 1 + .45 * np.sin(at)))
    k = np.arange(len(x) * segments).reshape(len(x), segments)
    i, j, m, n = k[:-1], np.roll(k[:-1], -1, 1), k[1:], np.roll(k[1:], -1, 1)
    faces = np.concatenate([np.stack((i, j, m), -1).reshape(-1, 3), np.stack((j, n, m), -1).reshape(-1, 3)])
    points = P.reshape(-1, 3)
    return (points, np.tile([0., 1., 0.], (len(points), 1)), np.repeat(np.column_stack((colour, alpha)), segments, axis=0),
            tag.reshape(-1, 2), faces)


# ---- landing gear ---------------------------------------------------------------------------------------------
def wheel(centre, radius, width, axis=(0, 0, 1), segments=36):
    """Tyre and rim about `axis`: returns (tyre, rim)."""
    centre, axis = np.asarray(centre, float), np.asarray(axis, float)
    segments += -segments % 4         # a vertex straight down, so the tyre stands on the ground at any detail
    w = width / 2
    t = np.linspace(-math.pi / 2, math.pi / 2, 15)
    crown = np.column_stack((w * .92 * np.sin(t), radius - (1 - np.cos(t)) * w * .55))        # tread to shoulders
    wall_in = [(-w * .96, radius * .80), (-w * .86, radius * .64), (-w * .70, radius * .60)]
    wall_out = [(w * .70, radius * .60), (w * .86, radius * .64), (w * .96, radius * .80)]
    tyre = revolve(np.vstack((wall_in, crown, wall_out)), centre, axis, segments)
    rim = revolve([(-w * .62, 0.), (-w * .62, radius * .60), (w * .62, radius * .60), (w * .62, 0.)], centre, axis, segments)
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


def rounded_strut(count=33, thickness=.27, edge=.045):
    """strut_section with a trailing edge as round as a moulding's: every point stands `edge` off a thinner section."""
    q = strut_section(count, thickness)
    d = np.gradient(q, axis=0)
    n = np.column_stack((d[:, 1], -d[:, 0]))
    n /= np.linalg.norm(n, axis=1, keepdims=True)
    if (n[count // 4] @ q[count // 4]) < 0:
        n = -n
    ends = [math.atan2(n[-1, 1], n[-1, 0]), math.atan2(n[0, 1], n[0, 0])]
    turn = (ends[1] - ends[0]) % (2 * math.pi)
    if turn > math.pi * 1.2:
        turn -= 2 * math.pi
    a = ends[0] + turn * np.linspace(0, 1, 7)[1:]
    return np.vstack((q * (1 - edge) + n * edge, q[-1] * (1 - edge) + edge * np.column_stack((np.cos(a), np.sin(a)))))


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


# ---- the flown model's surfaces ---------------------------------------------------------------------------------
def panel_box(x0, x1, y0, y1, side, corner=.012):
    """An access panel on the fuselage's side, its corners given as station and height."""
    def field(p):
        x, y = p[:, 0] - (x0 + x1) / 2, p[:, 1] - (y0 + y1) / 2
        qx, qy = np.abs(x) - (x1 - x0) / 2 + corner, np.abs(y) - (y1 - y0) / 2 + corner
        return np.maximum(np.minimum(np.maximum(qx, qy), 0) + np.hypot(np.maximum(qx, 0), np.maximum(qy, 0)) - corner,
                          .03 - p[:, 2] * side)
    return field


def belly_box(x0, x1, half_z, corner=.018):
    """A hatch in the belly."""
    def field(p):
        qx, qz = np.abs(p[:, 0] - (x0 + x1) / 2) - (x1 - x0) / 2 + corner, np.abs(p[:, 2]) - half_z + corner
        return np.maximum(np.minimum(np.maximum(qx, qz), 0) + np.hypot(np.maximum(qx, 0), np.maximum(qz, 0)) - corner,
                          p[:, 1] - .60)
    return field


# station from, to, half width: battery bay, power electronics bay, avionics bay
BELLY_HATCHES = ((.10, .62, .125), (-.42, -.02, .125), (-1.02, -.74, .085))
# the charging port (starboard) and the ground service door (port), station from, to, height from, to
SIDE_PANELS = ((-.86, -.755, .640, .720, 1), (-.86, -.755, .640, .720, -1))
TAIL_JOINT = -1.314           # where the tail cone is bolted on
WING_SPAR = .13               # the leading edge's joint to the box, chord fraction
WING_RIBS = (.72, 1.46, 2.07)
# access panels under the wing beside the boom and at the tilt drive in the tip: span, chord fraction, half span, half chord (units)
WING_PANELS = ((1.075, .34, .026, .046), (1.325, .34, .026, .046), (2.33, .36, .040, .034))


# flush lights: the wing tips' position lights (span, half span, chord fraction reached), the tail light's station and
# the landing light in the nose (height, radius)
WING_LIGHT = (2.52, .034, .050)
TAIL_LIGHT = -1.942
NOSE_LIGHT = (.512, .021)
DOOR_HANDLE = (.215, .299, .506, .538)          # station from, to, height from, to


def wing_light_field(p):
    z, half, reach = WING_LIGHT
    qx = np.maximum(wing_chordwise(p), 0) * .43 - reach * .43 + .009
    qz = np.abs(p[:, 2] - z) - half + .009
    return np.minimum(np.maximum(qx, qz), 0) + np.hypot(np.maximum(qx, 0), np.maximum(qz, 0)) - .009


def nose_light_field(p):
    y, radius = NOSE_LIGHT
    return np.maximum(np.hypot(p[:, 1] - y, p[:, 2]) - radius, 1.30 - p[:, 0])


def wing_chordwise(p):
    return (Wing.le(p[:, 2]) - p[:, 0]) / (Wing.le(p[:, 2]) - Wing.te(p[:, 2]))


def lofts(detail=1.0):
    """{node key: {finish: Mesh}} of the surfaces that are lofted here, with their panel gaps, and the control surfaces'
    hinge lines. A finish 'fit:<name>' is a swatch of the fittings' palette (build_joby_airframe.FITTINGS)."""
    def n(count, least=6, odd=False):
        value = max(int(round(count * detail)), least)
        return value | 1 if odd else value

    nodes, hinges = {}, {}

    def put(node, finish, mesh):
        if mesh is not None and len(mesh.f):
            nodes.setdefault(node, {}).setdefault(finish, []).append(mesh)

    # fuselage: canopy band, glass, belly paint, the two side hatches, access panels
    doors = [lambda p, side=side: door_field(p, side) for side in (1, -1)]
    hatches = [belly_box(*b) for b in BELLY_HATCHES]
    sides = [panel_box(*b) for b in SIDE_PANELS]
    handles = [panel_box(*DOOR_HANDLE, side, corner=.007) for side in (1, -1)]
    skin = refine(fuselage(n(84, 40), n(32, 16) * 2), [canopy_field, glass_field, *doors, *hatches, *sides], .026, 2)
    skin = refine(skin, [*handles, nose_light_field], .008, 3)
    above = lambda f: (lambda p: np.where((p[:, 1] > .965) & (p[:, 0] > .40), f(p), 1.))  # noqa: E731
    skin = refine(skin, [above(canopy_field), above(glass_field)], .0085, 3)      # where the band's edge crosses the crown
    corner = lambda p, f: np.where(np.minimum(*_door_reach(p[:, 0], p[:, 1])) > -DOOR_CORNER - .012, f(p), 1.)  # noqa: E731
    skin = refine(skin, [lambda p, f=f: corner(p, f) for f in doors], .0085, 3)  # and round the hatches' corners
    lamp, skin = split(skin, nose_light_field(skin.p))
    skin, bezel = groove(skin, nose_light_field, half=.0016, depth=.0006)
    put("body", "fit:light_white", lamp)
    put("body", "fit:alloy", bezel)
    lamp, skin = split(skin, skin.p[:, 0] - TAIL_LIGHT)
    skin, bezel = groove(skin, lambda p: p[:, 0] - TAIL_LIGHT - .0015, half=.0015, depth=.0004)
    put("body", "fit:light_white", lamp)
    put("body", "fit:seam", bezel)
    band, body = split(skin, canopy_field(skin.p))
    glass, frit = split(band, glass_field(band.p))
    graphite, white = split(body, belly_field(body.p))
    # registration and wordmark on the boom, a thin skin over the paint
    for side in (1, -1):
        x0, x1, y0, y1 = -1.30, -.66, .742, .884
        p = white.p
        field = np.maximum(np.maximum(np.abs(p[:, 0] - (x0 + x1) / 2) - (x1 - x0) / 2, np.abs(p[:, 1] - (y0 + y1) / 2) - (y1 - y0) / 2), -p[:, 2] * side)
        patch, _ = split(white, field)
        u = (patch.p[:, 0] - x0) / (x1 - x0)
        patch = Mesh(patch.p, patch.n, np.column_stack((u if side > 0 else 1 - u, (y1 - patch.p[:, 1]) / (y1 - y0))), patch.f)
        put("body", "marks", patch.offset(.0009))
    joint = lambda p: p[:, 0] - TAIL_JOINT  # noqa: E731
    for finish, mesh in (("white", white), ("graphite", graphite), ("fit:canopy", frit), ("glass", glass)):
        rest = mesh
        for side, door in ((1, "door_left"), (-1, "door_right")):
            panel, _ = split(rest, door_field(rest.p, side, gap=DOOR_GAP))
            _, rest = split(rest, door_field(rest.p, side, gap=-DOOR_GAP))
            if finish == "white":                       # a flush handle, its paddle proud by the thickness of a coin
                paddle, panel = split(panel, handles[0 if side > 0 else 1](panel.p))
                panel, floor = groove(panel, handles[0 if side > 0 else 1], half=.0012, depth=.0025)
                put(door, "fit:seam", floor)
                put(door, "fit:alloy", paddle.offset(.0008))
                put(door, "fit:alloy", rim_wall(paddle.offset(.0008), .0036))
            put(door, finish, panel)
            if finish in ("white", "graphite"):         # behind the seam between the linings the skin is dark
                near, _ = split(panel, -door_field(panel.p, side) - .018)
                put(door, "fit:seam", near.offset(-.004).inward())
                near, _ = split(rest, door_field(rest.p, side) - .018)
                put("body", "fit:seam", near.offset(-.004).inward())
            if finish == "glass":
                put(door, "glass_in", panel.offset(-.002).inward())
            if finish == "fit:canopy":                  # the black border is seen from the seats too
                put(door, "fit:canopy", panel.offset(-.0007).inward())
        if finish == "white":
            for line in (*sides, joint):
                rest, floor = groove(rest, line)
                put("body", "fit:seam", floor)
        if finish == "graphite":
            for line in (*hatches, joint):
                rest, floor = groove(rest, line)
                put("body", "fit:seam", floor)
        put("body", finish, rest)
        if finish == "glass":
            put("body", "glass_in", rest.offset(-.002).inward())
            blank, _ = split(rest, rest.p[:, 0] - CABIN_AFT)        # behind the cabin's bulkhead the quarter window is blanked
            put("body", "fit:cove", blank.offset(-.005))
            put("body", "fit:cove", blank.offset(-.0055).inward())
        if finish == "fit:canopy":
            put("body", "fit:canopy", rest.offset(-.0007).inward())
        if finish in ("white", "graphite"):             # the nose's inside, seen through the windscreen over the shroud
            bow, _ = split(rest, NOSE_INSIDE - rest.p[:, 0])
            put("body", "fit:cove", bow.offset(-.003).inward())
    # the hatch has depth: a jamb with a bulb seal round the opening, an edge round the door
    count = n(96, 48)
    for side, door in ((1, "door_left"), (-1, "door_right")):
        seal = door_seal(side, count)
        put("body", "fit:rubber", seal)
        put("body", "fit:rubber", seal.offset(-.0006).inward())        # its back is what shows between the linings
        put("body", "fit:jamb", door_frame(side, DOOR_GAP, JAMB, count=count))
        put(door, "fit:jamb", door_frame(side, -DOOR_GAP, JAMB, count=count).inward())
        put(door, "fit:jamb", door_frame(side, -DOOR_GAP - .0007, JAMB, count=count))        # and its other side, for an open door

    # wing: the box's joints, ribs and access panels, then the six control surfaces
    W = Wing
    half = wing_half(min(.115 / detail, .22), n(23, 13, odd=True))
    skin = refine(half["skin"], [wing_light_field], .0055, 4)
    lamp, skin = split(skin, wing_light_field(skin.p))
    skin, bezel = groove(skin, wing_light_field, half=.0014, depth=.0006)
    for m, colour in ((lambda a: a, "green"), (Mesh.mirrored, "red")):
        put("body", f"fit:light_{colour}", m(lamp))
        put("body", "fit:seam", m(bezel))
    span = lambda p: np.maximum(.42 - p[:, 2], p[:, 2] - 2.585)  # noqa: E731
    lines = [(lambda p: (wing_chordwise(p) - WING_SPAR) * .6, span)]
    lines += [(lambda p, z=z: p[:, 2] - z, lambda p: np.maximum(WING_SPAR - wing_chordwise(p), wing_chordwise(p) - .695) * .6) for z in WING_RIBS]
    for z, c, hz, hx in WING_PANELS:
        def oval(p, z=z, c=c, hz=hz, hx=hx):
            le, chord, _, _, _ = W.frame(z)
            qx, qz = np.abs(p[:, 0] - (le[0] - c * chord)) - hx + .012, np.abs(p[:, 2] - z) - hz + .012
            return np.minimum(np.maximum(qx, qz), 0) + np.hypot(np.maximum(qx, 0), np.maximum(qz, 0)) - .012
        below = lambda p, m=float(W.height(z)): p[:, 1] - m  # noqa: E731
        skin = refine(skin, [lambda p, f=oval, b=below: np.where(b(p) < -.004, f(p), 1.)], .011, 4)
        lines.append((oval, below))
    floors = []
    for line, region in lines:
        skin, floor = groove(skin, line, region)
        floors.append(floor)
    middle = skin.p[skin.f]                                # what lies inside the fuselage is never seen
    skin = Mesh(skin.p, skin.n, skin.uv, skin.f[~(fuselage_inside(middle.reshape(-1, 3)).reshape(-1, 3) > .012).all(axis=1)], skin.c).compact()
    skin, _ = split(skin, fuselage_depth(skin.p) - .002)         # nor may its cut edge come through the cabin's roof
    for m in (lambda a: a, Mesh.mirrored):
        put("body", "white", m(skin))
        put("body", "fit:seam", m(Mesh.join(floors)))
        put("body", "fit:cove", m(half["cove"]))
    for (z0, z1, mesh, point, axis), (star, port) in zip(half["surfaces"], ((5, 1), (6, 2), (4, 3))):
        put(f"wing_surface_{star}", "white", mesh)
        hinges[f"Joby_wing_surface_{star}"] = (point, axis)
        put(f"wing_surface_{port}", "white", mesh.mirrored())
        hinges[f"Joby_wing_surface_{port}"] = (point * [1, 1, -1], axis * [-1, -1, 1])
    # V tail and ruddervators
    tail = tail_half(.22, n(21, 13, odd=True))
    for m in (lambda a: a, Mesh.mirrored):
        put("body", "white", m(tail["skin"]))
        put("body", "fit:cove", m(tail["cove"]))
    mesh, point, axis = tail["surface"]
    put("ruddervator_1", "white", mesh)
    hinges["Joby_ruddervator_1"] = (point, axis)
    put("ruddervator_-1", "white", mesh.mirrored())
    hinges["Joby_ruddervator_-1"] = (point * [1, 1, -1], axis * [-1, -1, 1])
    for side in (1, -1):
        put("body", "white", boom(side, n(26, 12), n(36, 12), to=HINGES[2][0] - .165))
    return {node: {m: Mesh.join(parts) for m, parts in by.items()} for node, by in nodes.items()}, hinges


# ---- the fittings' palette ----------------------------------------------------------------------------------------
# Everything that is not painted skin or glass is drawn with one material that looks its finish up here, so a joint made
# of eight metals and rubbers is one draw: name: (base colour, linear), metallic, roughness, clear coat, emission.
FITTINGS = {
    "white": ((.80, .815, .825), .08, .30, 1., 0.), "canopy": ((.010, .012, .015), 0., .10, 1., 0.),
    "seam": ((.012, .013, .015), 0., .80, 0., 0.), "rubber": ((.022, .023, .025), 0., .74, 0., 0.),
    "jamb": ((.075, .080, .087), .1, .52, 0., 0.), "cove": ((.115, .120, .128), .1, .60, 0., 0.),
    "spinner": ((.050, .056, .064), .55, .28, .7, 0.), "alloy": ((.50, .52, .54), .92, .34, 0., 0.),
    "steel": ((.60, .61, .62), 1., .20, 0., 0.), "titanium": ((.30, .285, .265), 1., .36, 0., 0.),
    "tyre": ((.028, .029, .031), 0., .86, 0., 0.), "cable": ((.78, .22, .020), 0., .48, 0., 0.),
    "light_red": ((.52, .008, .006), 0., .12, 1., .35), "light_green": ((.004, .30, .075), 0., .12, 1., .35),
    "light_white": ((.56, .58, .60), 0., .10, 1., .20), "graphite": ((.040, .048, .058), .38, .34, 1., 0.),
}
