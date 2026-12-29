"""Rounded solids and fillets from distance fields (numpy only; used by the Blender part scripts).

Where two shapes meet in one casting or under one fairing there is a radius, not a line. A solid here is a function of
points (n x 3, any frame) that is negative inside; `blend` joins two with a fillet and `carve` cuts one from another with
a rounded lip. `skin` draws the zero surface as an even triangle mesh whose points lie on the field and whose normals are
the field's own gradient, and `fillet` draws only the strip two existing surfaces need between them.

Deterministic: the same field and box give the same mesh.
"""
import numpy as np


# ---------------------------------------------------------------- shapes

def unit(v):
    v = np.asarray(v, float)
    return v / np.linalg.norm(v)


def ball(centre, radius):
    centre = np.asarray(centre, float)
    return lambda p: np.linalg.norm(p - centre, axis=1) - radius


def ellipsoid(centre, radii):
    """Close to a distance near the surface, which is where it is used."""
    centre, radii = np.asarray(centre, float), np.asarray(radii, float)

    def field(p):
        q = (p - centre) / radii
        k = np.linalg.norm(q, axis=1)
        g = np.linalg.norm(q / radii, axis=1)
        return k * (k - 1) / np.maximum(g, 1e-9)
    return field


def capsule(a, b, ra, rb=None):
    """A round bar from a to b, tapering from radius ra to rb."""
    a, b = np.asarray(a, float), np.asarray(b, float)
    rb = ra if rb is None else rb
    d = b - a

    def field(p):
        t = np.clip((p - a) @ d / (d @ d), 0, 1)
        return np.linalg.norm(p - a - t[:, None] * d, axis=1) - (ra + (rb - ra) * t)
    return field


def cylinder(centre, axis, radius, half, edge=0.):
    """A round disc or bar about `axis`, `half` long each way, with its edges rounded by `edge`."""
    centre, axis = np.asarray(centre, float), unit(axis)

    def field(p):
        q = p - centre
        h = q @ axis
        r = np.linalg.norm(q - h[:, None] * axis, axis=1)
        x, y = r - radius + edge, np.abs(h) - half + edge
        return np.minimum(np.maximum(x, y), 0) + np.hypot(np.maximum(x, 0), np.maximum(y, 0)) - edge
    return field


def box(centre, halves, axes=None, edge=0.):
    centre, halves = np.asarray(centre, float), np.asarray(halves, float)
    axes = np.eye(3) if axes is None else np.array([unit(a) for a in axes])

    def field(p):
        q = np.abs((p - centre) @ axes.T) - halves + edge
        return np.minimum(q.max(axis=1), 0) + np.linalg.norm(np.maximum(q, 0), axis=1) - edge
    return field


def plate(outline, half, edge=0.):
    """`outline(p)` is a field that does not depend on z; the plate is it between z = -half and half."""
    def field(p):
        x, y = outline(p) + edge, np.abs(p[:, 2]) - half + edge
        return np.minimum(np.maximum(x, y), 0) + np.hypot(np.maximum(x, 0), np.maximum(y, 0)) - edge
    return field


def turned(profile, centre, axis):
    """A body of revolution. `profile`: (distance along the axis, radius) from one end to the other."""
    profile, centre, axis = np.asarray(profile, float), np.asarray(centre, float), unit(axis)
    A, B = profile[:-1], profile[1:]
    D = B - A
    L = np.maximum((D * D).sum(1), 1e-18)

    def field(p):
        q = p - centre
        h = q @ axis
        r = np.linalg.norm(q - h[:, None] * axis, axis=1)
        best = np.full(len(p), np.inf)
        for a, d, l in zip(A, D, L):
            t = np.clip(((h - a[0]) * d[0] + (r - a[1]) * d[1]) / l, 0, 1)
            best = np.minimum(best, np.hypot(h - a[0] - t * d[0], r - a[1] - t * d[1]))
        inside = (h > profile[0, 0]) & (h < profile[-1, 0]) & (r < np.interp(h, profile[:, 0], profile[:, 1]))
        return np.where(inside, -best, best)
    return field


# ---------------------------------------------------------------- joining

def join(a, b, k):
    """The smaller of two distances with a fillet: exactly the plain union where they differ by more than k (one radius, or one per point)."""
    if np.ndim(k) == 0 and k <= 0:
        return np.minimum(a, b)
    h = np.maximum(k - np.abs(a - b), 0) / k
    return np.minimum(a, b) - h * h * k / 4


def blend(k, *fields):
    def field(p):
        d = fields[0](p)
        for f in fields[1:]:
            d = join(d, f(p), k)
        return d
    return field


def carve(k, solid, *tools):
    def field(p):
        d = solid(p)
        for f in tools:
            d = -join(-d, f(p), k)
        return d
    return field


def both(k, *fields):
    def field(p):
        d = fields[0](p)
        for f in fields[1:]:
            d = -join(-d, -f(p), k)
        return d
    return field


def mirrored(field):
    return lambda p: field(p * [1, 1, -1])


# ---------------------------------------------------------------- drawing

def gradient(field, p, e=2e-5):
    g = np.empty_like(p)
    for k in range(3):
        d = np.zeros(3)
        d[k] = e
        g[:, k] = (field(p + d) - field(p - d)) / (2 * e)
    return g


def _values(field, lo, n, step, reach):
    """The field on the grid's corners, worked out only near its surface (a coarse pass finds where)."""
    skip = 4
    c = [np.arange(0, m + skip, skip) for m in n]
    C = np.stack(np.meshgrid(*c, indexing='ij'), -1).reshape(-1, 3)
    coarse = field(lo + C * step).reshape([len(k) for k in c])
    near = np.abs(coarse) < reach + step * skip * 1.8
    grown = near.copy()
    for ax in range(3):                         # a cell is wanted when any of its corners is near
        a = np.moveaxis(grown, ax, 0)
        b = a.copy()
        b[:-1] |= a[1:]
        b[1:] |= a[:-1]
        grown = np.moveaxis(b, 0, ax)
    pick = [np.minimum(np.arange(m) // skip, len(k) - 1) for m, k in zip(n, c)]
    V = np.sign(coarse[np.ix_(*pick)]) * (reach + 10 * step)
    V[V == 0] = reach + 10 * step
    want = grown[np.ix_(*pick)]
    at = np.argwhere(want)
    out = np.empty(len(at))
    for i in range(0, len(at), 400000):
        out[i:i + 400000] = field(lo + at[i:i + 400000] * step)
    V[want] = out
    return V


def skin(field, lo, hi, step, passes=5):
    """(points, normals, triangles) of the zero surface inside the box, by surface nets drawn onto the field."""
    lo, hi = np.asarray(lo, float), np.asarray(hi, float)
    n = np.maximum(np.ceil((hi - lo) / step).astype(int) + 1, 2)
    V = _values(field, lo, n, step, 0.)
    inside = V < 0
    # one vertex in every cell the surface passes, at the mean of its edge crossings
    corners = np.array([(i, j, k) for i in (0, 1) for j in (0, 1) for k in (0, 1)])
    edges = [(a, b) for a in range(8) for b in range(a + 1, 8) if np.abs(corners[a] - corners[b]).sum() == 1]
    m = n - 1
    cut = np.stack([inside[c[0]:c[0] + m[0], c[1]:c[1] + m[1], c[2]:c[2] + m[2]] for c in corners], -1)
    some = cut.any(-1) & ~cut.all(-1)
    cells = np.argwhere(some)
    if not len(cells):
        raise ValueError('nothing of the solid is inside the box')
    v = np.stack([V[tuple((cells + c).T)] for c in corners], -1)
    total, count = np.zeros((len(cells), 3)), np.zeros(len(cells))
    for a, b in edges:
        hit = (v[:, a] < 0) != (v[:, b] < 0)
        t = np.where(hit, v[:, a] / np.where(hit, v[:, a] - v[:, b], 1), 0)
        total += np.where(hit[:, None], corners[a] + t[:, None] * (corners[b] - corners[a]), 0)
        count += hit
    P = lo + (cells + total / count[:, None]) * step
    number = np.full(m, -1)
    number[tuple(cells.T)] = np.arange(len(cells))
    faces = []
    for ax in range(3):
        u, w = [(1, 2), (2, 0), (0, 1)][ax]
        a = inside
        b = np.roll(inside, -1, axis=ax)
        flip = a != b
        idx = [slice(None)] * 3
        idx[ax] = slice(0, m[ax])
        idx[u] = slice(1, m[u])
        idx[w] = slice(1, m[w])
        at = np.argwhere(flip[tuple(idx)])
        at[:, u] += 1
        at[:, w] += 1
        eu, ew = np.eye(3, dtype=int)[u], np.eye(3, dtype=int)[w]
        q = np.stack([number[tuple((at - eu - ew).T)], number[tuple((at - ew).T)], number[tuple(at.T)], number[tuple((at - eu).T)]], 1)
        out = inside[tuple(at.T)]
        q = np.where(out[:, None], q, q[:, ::-1])
        faces.append(q[(q >= 0).all(1)])
    Q = np.concatenate(faces)
    P = settle(field, P, step, passes)
    # the shorter diagonal of each quad
    d1 = np.linalg.norm(P[Q[:, 0]] - P[Q[:, 2]], axis=1)
    d2 = np.linalg.norm(P[Q[:, 1]] - P[Q[:, 3]], axis=1)
    F = np.where((d1 <= d2)[:, None], np.c_[Q[:, 0], Q[:, 1], Q[:, 2], Q[:, 0], Q[:, 2], Q[:, 3]],
                 np.c_[Q[:, 0], Q[:, 1], Q[:, 3], Q[:, 1], Q[:, 2], Q[:, 3]]).reshape(-1, 3)
    N = normals(field, P)
    return P, N, F


def settle(field, P, step, passes=5):
    """Points drawn onto the field's zero surface."""
    P = P.copy()
    for _ in range(passes):
        g = gradient(field, P)
        s = np.maximum((g * g).sum(1), .05)
        P -= np.clip(field(P) / s, -step, step)[:, None] * g
    return P


def normals(field, P):
    g = gradient(field, P)
    return g / np.maximum(np.linalg.norm(g, axis=1, keepdims=True), 1e-12)


def rounded_rect(x, y, half_x, half_y, corner):
    """Distance to a rounded rectangle about the origin of the plane (x, y)."""
    qx, qy = np.abs(x) - half_x + corner, np.abs(y) - half_y + corner
    return np.minimum(np.maximum(qx, qy), 0) + np.hypot(np.maximum(qx, 0), np.maximum(qy, 0)) - corner
