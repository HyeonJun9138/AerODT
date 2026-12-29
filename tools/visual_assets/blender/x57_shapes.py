"""The X-57's surfaces as functions, and the mesher that cuts openings, seams and paint into them.

x57_lines.json holds what was measured on NASA's own model.glb (hull sections, wing section and stations, fin); this
file turns it into smooth surfaces in the flight model's metres (x forward, y up, z starboard, ground at y 0) and
triangulates them so that every window, door, gap and paint line is an edge of the mesh. Normals come from the
surface, not from the triangles, so panels meet without a crease. Only the starboard half is drawn; the assembler
(build_x57_airframe.py) mirrors it. Runs inside Blender (constrained Delaunay from mathutils)."""
import json
import math
from pathlib import Path

import numpy as np

LINES = json.loads(Path(__file__).with_name('x57_lines.json').read_text())
BELLY_LIFT, NOSE_LIFT, BELLY_TO = .22, .11, .75      # the flat belly stands off the ground on wheels, more at the nose; nothing changes above .75


def spline(x, y, at):
    """Natural cubic spline through (x, y[, columns]) at `at`."""
    x, y, at = np.asarray(x, float), np.asarray(y, float), np.asarray(at, float)
    flat = y.ndim == 1
    y = y[:, None] if flat else y
    n, h = len(x), np.diff(x)
    a, r = np.eye(n), np.zeros_like(y)
    for i in range(1, n - 1):
        a[i, i - 1:i + 2] = h[i - 1], 2 * (h[i - 1] + h[i]), h[i]
        r[i] = 6 * ((y[i + 1] - y[i]) / h[i] - (y[i] - y[i - 1]) / h[i - 1])
    m = np.linalg.solve(a, r)
    k = np.clip(np.searchsorted(x, at) - 1, 0, n - 2)
    t, u, w = (at - x[k])[:, None], (x[k + 1] - at)[:, None], h[k][:, None]
    out = m[k] * u ** 3 / (6 * w) + m[k + 1] * t ** 3 / (6 * w) + (y[k] / w - m[k] * w / 6) * u + (y[k + 1] / w - m[k + 1] * w / 6) * t
    return out[:, 0] if flat else out


def smooth(v, times, axis=0, fixed=True):
    v = np.moveaxis(np.array(v, float), axis, 0)
    for _ in range(times):
        s = v.copy()
        s[1:-1] = (v[:-2] + 2 * v[1:-1] + v[2:]) / 4
        if not fixed:                                  # mirrored ends: a section's crown and keel
            s[0], s[-1] = (v[0] + v[1]) / 2, (v[-1] + v[-2]) / 2
        v = s
    return np.moveaxis(v, 0, axis)


def unit(v):
    return v / np.maximum(np.linalg.norm(v, axis=-1, keepdims=True), 1e-12)


def lift(y, x):
    nose = np.clip((np.asarray(x) - 2.5) / 1.1, 0, 1)
    return y + (BELLY_LIFT + NOSE_LIFT * nose * nose * (3 - 2 * nose)) * np.clip(1 - y / BELLY_TO, 0, 1.2) ** 2


class Sheet:
    """A surface given on a fine grid over (a, b): position and unit normal by interpolation."""

    def __init__(self, a, b, points, normals):
        self.a, self.b, self.P, self.N = np.asarray(a), np.asarray(b), points, normals

    def _at(self, table, q):
        a, b = np.clip(q[:, 0], self.a[0], self.a[-1]), np.clip(q[:, 1], self.b[0], self.b[-1])
        i = np.clip(np.searchsorted(self.a, a, 'right') - 1, 0, len(self.a) - 2)
        j = np.clip(np.searchsorted(self.b, b, 'right') - 1, 0, len(self.b) - 2)
        s = ((a - self.a[i]) / (self.a[i + 1] - self.a[i]))[:, None]
        t = ((b - self.b[j]) / (self.b[j + 1] - self.b[j]))[:, None]
        return (1 - s) * (1 - t) * table[i, j] + s * (1 - t) * table[i + 1, j] + (1 - s) * t * table[i, j + 1] + s * t * table[i + 1, j + 1]

    def __call__(self, q, depth=0.):
        q = np.asarray(q, float)
        n = unit(self._at(self.N, q))
        return self._at(self.P, q) - n * np.reshape(depth, (-1, 1)), n


def normals_of(points, outward):
    """Unit normals of a grid of points, turned to the side `outward` (a grid of rough directions) says."""
    da, db = np.gradient(points, axis=0), np.gradient(points, axis=1)
    n = np.cross(da, db)
    weak = np.linalg.norm(n, axis=2) < 1e-14
    n = unit(n)
    n[np.sum(n * outward, axis=2) < 0] *= -1
    n[weak] = unit(outward)[weak]
    return n


class Hull(Sheet):
    """a: metres along the crown from the tail; b: angle round the section from the crown (0) to the keel (pi)."""

    def __init__(self):
        g = LINES['hull']
        x, yc, r = np.array(g['x']), np.array(g['yc']), np.array(g['r'])
        r = smooth(smooth(r, 3, 1, fixed=False), 2, 0)
        yc = smooth(yc, 3)
        along = np.concatenate([[0], np.cumsum(np.hypot(np.diff(x), np.diff(r.mean(1))))])
        a, th = np.linspace(0, along[-1], 900), np.linspace(0, math.pi, 241)
        k = np.linspace(0, math.pi, r.shape[1])
        wide = np.concatenate([r[:, 8:0:-1], r, r[:, -2:-10:-1]], 1)            # mirrored over crown and keel
        kw = np.concatenate([-k[8:0:-1], k, 2 * math.pi - k[-2:-10:-1]])
        fine = np.maximum(spline(along, spline(kw, wide.T, th).T, a), 0)
        fine[[0, -1]] = 0
        xx, yy = spline(along, x, a), spline(along, yc, a)
        P = np.stack([np.repeat(xx[:, None], len(th), 1), lift(yy[:, None] + fine * np.cos(th), xx[:, None]), fine * np.sin(th)], 2)
        out = np.stack([np.zeros_like(fine), np.cos(th) * np.ones_like(fine), np.sin(th) * np.ones_like(fine)], 2)
        out[:3], out[-3:] = (-1, 0, 0), (1, 0, 0)
        N = normals_of(P, out)
        N[:, 0, 2] = N[:, -1, 2] = 0
        N[0], N[-1] = (-1, 0, 0), (1, 0, 0)
        super().__init__(a, th, P, unit(N))
        self.x = xx

    def a_of(self, x):
        return np.interp(x, self.x, self.a)

    def row(self, x):
        a = self.a_of(np.atleast_1d(x))
        i = np.clip(np.searchsorted(self.a, a) - 1, 0, len(self.a) - 2)
        s = ((a - self.a[i]) / (self.a[i + 1] - self.a[i]))[:, None, None]
        return a, (1 - s) * self.P[i] + s * self.P[i + 1]

    def side(self, xy):
        """(x, y) seen from starboard -> (a, b)."""
        xy = np.asarray(xy, float)
        a, rows = self.row(xy[:, 0])
        return np.array([(k, np.interp(-y, -r[:, 1], self.b)) for k, y, r in zip(a, xy[:, 1], rows)])

    def plan(self, xz, below=False):
        """(x, z) seen from above (or below) -> (a, b)."""
        xz = np.asarray(xz, float)
        a, rows = self.row(xz[:, 0])
        out = []
        for k, z, r in zip(a, xz[:, 1], rows):
            m = r[:, 2].argmax()
            out.append((k, np.interp(-z, -r[m:, 2], self.b[m:]) if below else np.interp(z, r[:m + 1, 2], self.b[:m + 1])))
        return np.array(out)

    def nearest(self, p):
        """(a, b) of the hull point in each p's own section that lies nearest to it."""
        p = np.asarray(p, float)
        a, rows = self.row(p[:, 0])
        out = []
        for k, q, r in zip(a, p, rows):
            d = np.hypot(r[:, 1] - q[1], r[:, 2] - q[2])
            j = int(np.clip(d.argmin(), 1, len(d) - 2))
            lo, mid, hi = d[j - 1] ** 2, d[j] ** 2, d[j + 1] ** 2
            t = np.clip(.5 * (lo - hi) / max(lo - 2 * mid + hi, 1e-12), -1, 1)
            out.append((k, np.clip(self.b[j] + t * (self.b[1] - self.b[0]), 0, math.pi)))
        return np.array(out)

    def half_width(self, x, y):
        return self(self.side(np.column_stack([np.atleast_1d(x), np.atleast_1d(y)])))[0][:, 2]

    def crown(self, x):
        return self(np.column_stack([self.a_of(np.atleast_1d(x)), np.zeros(np.size(x))]))[0][:, 1]

    def keel(self, x):
        return self(np.column_stack([self.a_of(np.atleast_1d(x)), np.full(np.size(x), math.pi)]))[0][:, 1]

    def inset(self, loop, by):
        """A closed loop moved into itself by `by` metres, along the surface."""
        P, N = self(loop)
        t = unit(np.roll(P, -1, 0) - np.roll(P, 1, 0))
        side = unit(np.cross(N, t))
        if area(loop * (1, .55)) < 0:
            side = -side
        middle = P.mean(0)
        if np.mean(np.sum(side * (middle - P), 1)) < 0:
            side = -side
        q = P + side * np.reshape(by, (-1, 1))
        ab = self.nearest(q)
        ab[:, 0] = self.a_of(q[:, 0])
        return ab


# ---------------------------------------------------------------- outlines

def area(p):
    return .5 * float(np.sum(p[:, 0] * np.roll(p[:, 1], -1) - np.roll(p[:, 0], -1) * p[:, 1]))


def rounded(corners, radius, step=.03, n=6):
    """A closed outline with its corners rounded and no segment longer than `step`."""
    c = [np.array(q[:2], float) for q in corners]
    rad = [q[2] if len(q) > 2 else radius for q in corners]
    out = []
    for i, b in enumerate(c):
        a, d, r = c[i - 1], c[(i + 1) % len(c)], rad[i]
        u, v = (a - b) / np.linalg.norm(a - b), (d - b) / np.linalg.norm(d - b)
        half = math.acos(np.clip(u @ v, -1, 1)) / 2
        cut = min(r / math.tan(half), .49 * np.linalg.norm(a - b), .49 * np.linalg.norm(d - b))
        p, q = b + u * cut, b + v * cut
        for k in range(n + 1):
            t = k / n
            out.append((1 - t) ** 2 * p + 2 * t * (1 - t) * (b * .72 + (p + q) / 2 * .28) + t * t * q)
    return refined(np.array(out), step)


def refined(loop, step, closed=True):
    out = []
    for i in range(len(loop) if closed else len(loop) - 1):
        a, b = loop[i], loop[(i + 1) % len(loop)]
        n = max(1, int(math.ceil(np.linalg.norm(b - a) / step)))
        if np.linalg.norm(b - a) < 1e-7:
            continue
        out += [a + (b - a) * k / n for k in range(n)]
    if not closed:
        out.append(loop[-1])
    return np.array(out)


def ribbon(line, width, step=.05):
    """The closed outline of a line drawn `width` wide (coordinates taken as metres)."""
    p = refined(np.array(line, float), step, False)
    t = unit(np.gradient(p, axis=0))
    n = np.column_stack([-t[:, 1], t[:, 0]]) * width / 2
    return np.concatenate([p + n, (p - n)[::-1]])


def disc(centre, radius, n=20):
    t = np.linspace(0, 2 * math.pi, n, endpoint=False)
    return np.asarray(centre) + radius * np.column_stack([np.cos(t), np.sin(t)])


def inside(poly, q):
    """Which of the points q lie in the closed outline."""
    a, b = poly, np.roll(poly, -1, 0)
    hit = np.zeros(len(q), bool)
    for (x0, y0), (x1, y1) in zip(a, b):
        cross = (y0 > q[:, 1]) != (y1 > q[:, 1])
        if cross.any():
            with np.errstate(divide='ignore', invalid='ignore'):
                hit ^= cross & (q[:, 0] < (x1 - x0) * (q[:, 1] - y0) / (y1 - y0) + x0)
    return hit


def near(points, loops, scale, reach):
    """Which points lie closer than `reach` (metres after `scale`) to any outline."""
    p, close = points * scale, np.zeros(len(points), bool)
    for loop in loops:
        a, b = loop * scale, np.roll(loop, -1, 0) * scale
        lo, hi = a.min(0) - reach, a.max(0) + reach
        k = np.flatnonzero(~close & (p >= lo).all(1) & (p <= hi).all(1))
        if not len(k):
            continue
        d = b - a
        w = p[k][:, None] - a[None]
        t = np.clip((w * d).sum(2) / np.maximum((d * d).sum(1), 1e-18), 0, 1)
        close[k[(np.linalg.norm(w - t[..., None] * d, axis=2) < reach).any(1)]] = True
    return close


# ---------------------------------------------------------------- meshes

class Geo:
    """What one node is made of: finish -> points, normals, triangles. Facing follows the normals."""

    def __init__(self):
        self.parts = {}

    def add(self, finish, P, N, T, turn=False):
        P, N, T = np.asarray(P, float), unit(np.asarray(N, float)), np.asarray(T, int).reshape(-1, 3)
        if turn:
            N = -N
        if not len(T):
            return self
        e = P[T]
        c = np.cross(e[:, 1] - e[:, 0], e[:, 2] - e[:, 0])
        ok = np.linalg.norm(c, axis=1) > 1e-11
        T, c = T[ok], c[ok]
        wrong = np.sum(c * N[T].sum(1), 1) < 0
        T = np.where(wrong[:, None], T[:, ::-1], T)
        self.parts.setdefault(finish, []).append((P, N, T))
        return self

    def grid(self, finish, rows, outward=None, close_u=False, close_v=False, turn=False, normals=None):
        """Quads over rows[i][j]. `outward`: a direction, or a point to face away from given as ('from', p) or ('to', p)."""
        P = np.asarray(rows, float)
        n, m = P.shape[:2]
        if normals is None:
            def step(axis, close):
                if close:
                    return np.roll(P, -1, axis) - np.roll(P, 1, axis)
                return np.gradient(P, axis=axis) if P.shape[axis] > 1 else np.zeros_like(P)
            N = np.cross(step(0, close_u), step(1, close_v))
            weak = np.linalg.norm(N, axis=2) < 1e-13
            N = unit(N)
            if weak.any():                                         # poles: the mean of the neighbours
                for i, j in zip(*np.nonzero(weak)):
                    near_ = [N[a % n, b % m] for a in (i - 1, i, i + 1) for b in (j - 1, j, j + 1)
                             if (close_u or 0 <= a < n) and (close_v or 0 <= b < m) and not weak[a % n, b % m]]
                    N[i, j] = unit(np.sum(near_, 0)) if near_ else (0, 1, 0)
            if outward is not None:
                if isinstance(outward[0], str):
                    ref = (P - np.asarray(outward[1])) * (1 if outward[0] == 'from' else -1)
                else:
                    ref = np.broadcast_to(np.asarray(outward, float), P.shape)
                if np.sum(N * ref) < 0:
                    N = -N
        else:
            N = np.asarray(normals, float)
        i, j = np.arange(n if close_u else n - 1), np.arange(m if close_v else m - 1)
        i, j = (g.ravel() for g in np.meshgrid(i, j, indexing='ij'))
        q = [i * m + j, (i + 1) % n * m + j, (i + 1) % n * m + (j + 1) % m, i * m + (j + 1) % m]
        T = np.concatenate([np.column_stack([q[0], q[1], q[2]]), np.column_stack([q[0], q[2], q[3]])])
        return self.add(finish, P.reshape(-1, 3), N.reshape(-1, 3), T, turn)

    def cells(self, label, P, N):
        """Quads over a grid whose finish is given cell by cell; '' leaves a hole."""
        P, label = np.asarray(P, float), np.asarray(label)
        n, m = P.shape[:2]
        for name in sorted(set(label.ravel()) - {''}):
            i, j = np.nonzero(label == name)
            q = [i * m + j, (i + 1) * m + j, (i + 1) * m + j + 1, i * m + j + 1]
            T = np.concatenate([np.column_stack([q[0], q[1], q[2]]), np.column_stack([q[0], q[2], q[3]])])
            used, back = np.unique(T, return_inverse=True)
            self.add(str(name), P.reshape(-1, 3)[used], np.asarray(N).reshape(-1, 3)[used], back.reshape(-1, 3))
        return self

    def fan(self, finish, ring, normal, centre=None):
        """A flat lid over a ring of points."""
        ring = np.asarray(ring, float)
        c = ring.mean(0) if centre is None else np.asarray(centre, float)
        k = np.arange(len(ring))
        return self.add(finish, np.vstack([ring, c]), np.tile(normal, (len(ring) + 1, 1)), np.column_stack([k, np.roll(k, -1), np.full(len(k), len(ring))]))

    def revolve(self, finish, profile, at, axis, seg=48, arc=(0, 360), smooth_from=None, turn=False, ref=None):
        """profile: (radius, distance along the axis). Faces to the left of the walk along the profile: a wall walked up
        faces away from the axis. A kink sharper than 32 degrees is drawn as an edge."""
        w = unit(np.asarray(axis, float))
        u = unit(np.cross((0, 1, 0) if abs(w[1]) < .8 else (1, 0, 0), w)) if ref is None else unit(np.asarray(ref, float) - w * np.dot(ref, w))
        v = np.cross(w, u)
        full = abs(arc[1] - arc[0]) >= 360
        t = np.radians(np.linspace(arc[0], arc[1], seg if full else seg + 1, endpoint=not full))
        d = np.cos(t)[:, None] * u + np.sin(t)[:, None] * v
        pr = np.asarray(profile, float)
        run = [[0]]
        for i in range(1, len(pr) - 1):
            a, b = unit(pr[i] - pr[i - 1]), unit(pr[i + 1] - pr[i])
            run[-1].append(i)
            if a @ b < math.cos(math.radians(32)):
                run.append([i])
        run[-1].append(len(pr) - 1)
        for ids in run:
            q = pr[ids]
            if len(q) < 2 or np.abs(np.diff(q, axis=0)).sum() < 1e-9:
                continue
            g = np.gradient(q, axis=0) if len(q) > 2 else np.repeat(q[1:] - q[:1], 2, 0)
            nr, nh = unit(np.column_stack([g[:, 1], -g[:, 0]])).T
            P = np.asarray(at) + d[:, None] * q[None, :, :1] + w * q[None, :, 1:]
            N = d[:, None] * nr[None, :, None] + w * nh[None, :, None]
            self.grid(finish, P, close_u=full, normals=N, turn=turn)
        return self

    def tube(self, finish, path, radius, seg=10, caps=True):
        path = np.asarray(path, float)
        rad = np.broadcast_to(np.asarray(radius, float), len(path))
        t = unit(np.gradient(path, axis=0))
        side = unit(np.cross(t[0], (0, 1, 0) if abs(t[0][1]) < .8 else (1, 0, 0)))
        rows, normals = [], []
        k = np.linspace(0, 2 * math.pi, seg, endpoint=False)
        for p, d, r in zip(path, t, rad):
            side = unit(side - d * (side @ d))
            up = np.cross(d, side)
            n = np.cos(k)[:, None] * side + np.sin(k)[:, None] * up
            rows.append(p + n * r), normals.append(n)
        self.grid(finish, rows, close_v=True, normals=normals)
        if caps:
            for i, s in ((0, -1), (-1, 1)):
                if rad[i] > 1e-6:
                    self.fan(finish, rows[i], s * t[i])
        return self

    def loft(self, finish, rings, caps=True, sharp=False):
        """Closed rings joined along their order; the outside faces away from the rings' own middles."""
        P = np.asarray(rings, float)
        middle = P.mean(1, keepdims=True)
        Nu = np.gradient(P, axis=0) if len(P) > 1 else None
        N = unit(np.cross(Nu, np.roll(P, -1, 1) - np.roll(P, 1, 1)))
        if np.sum(N * (P - middle)) < 0:
            N = -N
        self.grid(finish, P, close_v=True, normals=N)
        if caps:
            along = unit(P[-1].mean(0) - P[0].mean(0))
            self.fan(finish, P[0], -along), self.fan(finish, P[-1], along)
        return self

    def box(self, finish, centre, size, axes=None, bevel=0.):
        """A block; bevel cuts its twelve edges at 45 degrees."""
        A = np.eye(3) if axes is None else np.asarray(axes, float)
        h, c, b = np.asarray(size, float) / 2, np.asarray(centre, float), min(bevel, .45 * min(size))
        for k in range(3):
            i, j = (k + 1) % 3, (k + 2) % 3
            for s in (-1, 1):
                q = []
                for u, v in ((-1, -1), (1, -1), (1, 1), (-1, 1)):
                    p = np.zeros(3)
                    p[k], p[i], p[j] = s * h[k], u * (h[i] - b), v * (h[j] - b)
                    q.append(c + p @ A)
                self.fan(finish, q, s * A[k])
        if b:
            for k in range(3):
                i, j = (k + 1) % 3, (k + 2) % 3
                for u, v in ((-1, -1), (1, -1), (1, 1), (-1, 1)):
                    q = []
                    for s in (-1, 1):
                        for flat in (0, 1):
                            p = np.zeros(3)
                            p[k] = s * (h[k] - b)
                            p[i], p[j] = u * (h[i] - b * flat), v * (h[j] - b * (1 - flat))
                            q.append(c + p @ A)
                    self.fan(finish, [q[0], q[1], q[3], q[2]], unit(u * A[i] + v * A[j]))
            for s in np.array(np.meshgrid((-1, 1), (-1, 1), (-1, 1))).reshape(3, -1).T:
                q = [c + (s * (h - b * (np.arange(3) != k))) @ A for k in range(3)]
                self.fan(finish, q, unit(s @ A))
        return self

    def bolts(self, finish, at, axis, circle, count, size, phase=0.):
        w = unit(np.asarray(axis, float))
        u = unit(np.cross((0, 1, 0) if abs(w[1]) < .8 else (1, 0, 0), w))
        v = np.cross(w, u)
        for k in range(count):
            t = phase + 2 * math.pi * k / count
            p = np.asarray(at) + (u * math.cos(t) + v * math.sin(t)) * circle
            self.revolve(finish, [(size, 0), (size, size * .7), (0, size * .7)], p, w, seg=6)
        return self

    def join(self, other, matrix=None):
        for finish, chunks in other.parts.items():
            for P, N, T in chunks:
                if matrix is not None:
                    m = np.asarray(matrix, float)
                    P, N = P @ m[:3, :3].T + m[:3, 3], N @ np.linalg.inv(m[:3, :3])
                    if np.linalg.det(m[:3, :3]) < 0:
                        T = T[:, ::-1]
                self.parts.setdefault(finish, []).append((P, unit(N), T))
        return self

    def triangles(self):
        return sum(len(t) for c in self.parts.values() for _, _, t in c)


def patch(geo, sheet, stations, across, loops, finish_of, scale=(1., 1.), depth=0., turn=False, reach=.45, frame=None):
    """Triangulate a sheet between stations[0..-1] and across[0..-1] with every outline of `loops` as an edge.

    finish_of(q) names the finish of each (a, b) point, '' where there is no skin. `frame`: a closed outline to use in place
    of the rectangle. `reach`: grid points nearer to an outline than this share of the grid step are left out."""
    from mathutils.geometry import delaunay_2d_cdt
    s = np.asarray(scale, float)
    A, B = np.meshgrid(stations, across, indexing='ij')
    q = np.column_stack([A.ravel(), B.ravel()])
    ga, gb = np.gradient(np.asarray(stations, float)) * s[0], np.gradient(np.asarray(across, float)) * s[1]
    local = np.minimum.outer(np.abs(ga), np.abs(gb)).ravel()
    rim = np.zeros(A.shape, bool)
    rim[[0, -1]] = True
    rim[:, [0, -1]] = True
    keep = np.ones(len(q), bool)
    for level in np.unique(np.round(local, 3)):
        k = np.round(local, 3) == level
        keep[k] = ~near(q[k], loops, s, max(reach * level, .002))
    keep |= rim.ravel() & ~near(q, loops, s, .0015)
    points, edges = [tuple(p) for p in q[keep] * s], []
    for loop in loops:
        n = len(points)
        points += [tuple(p) for p in np.clip(loop, (stations[0], across[0]), (stations[-1], across[-1])) * s]
        edges += [(n + i, n + (i + 1) % len(loop)) for i in range(len(loop))]
    verts, _, faces, *_ = delaunay_2d_cdt(points, edges, [], 0, 1e-6)
    v = np.array([tuple(p) for p in verts]) / s
    f = np.array([tuple(t) for t in faces], int)
    middle = v[f].mean(1)
    label = finish_of(middle)
    P, N = sheet(v, depth)
    for name in sorted(set(label) - {''}):
        t = f[label == name]
        used, back = np.unique(t, return_inverse=True)
        geo.add(name, P[used], N[used], back.reshape(-1, 3), turn)
    return geo


def lip(geo, finish, sheet, loop, d0, d1, into=0., again=None, face=1):
    """The wall of an opening: from the outline at depth d0 to depth d1, its far edge moved `into` the opening.
    face 1 looks into the opening, -1 out of the panel that fills it."""
    a, _ = sheet(loop, d0)
    b, _ = sheet(sheet.inset(loop, into) if into else (loop if again is None else again), d1)
    middle = sheet(loop)[0].mean(0)
    return geo.grid(finish, [a, b], outward=('to' if face > 0 else 'from', middle), close_v=True)
