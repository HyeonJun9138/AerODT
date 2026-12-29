"""The AirTaxi's fuselage as one smooth surface, and what is cut out of it.

The surface is the fitted hull (airtaxi_hull.json) plus the roof cowl's height. Points on its starboard half are named
by a flat chart (stereographic, so nothing is singular on the nose or the tail); windows, doors, hatches and paint
lines are signed distances on that chart, and `cut` triangulates the half skin so that every one of those lines is an
edge of the mesh. Port is the mirror image. Coordinates: glTF axes (x forward, y up, z right), file units.
"""
import json
import math
from pathlib import Path

import numpy as np

DATA = json.loads((Path(__file__).parent / 'airtaxi_hull.json').read_text())
CENTRE, AXES = np.array(DATA['centre']), np.array(DATA['axes'])
COEF, (LOW, HIGH) = np.array(DATA['coefficients']), DATA['range']
STRETCH = 3.0                      # chart X times this is about isotropic on the surface


def unit(v):
    return v / np.maximum(np.linalg.norm(v, axis=-1, keepdims=True), 1e-12)


def rho(X, Y):
    k, h = len(COEF), (HIGH - LOW) / (len(COEF) - 3)

    def basis(t):
        u = (np.asarray(t, float) - LOW) / h
        i = np.clip(np.floor(u).astype(int), 0, k - 4)
        f = u - i
        return i, np.stack([(1 - f) ** 3, 3 * f ** 3 - 6 * f * f + 4, -3 * f ** 3 + 3 * f * f + 3 * f + 1, f ** 3], -1) / 6
    (i, a), (j, b) = basis(X), basis(Y)
    return sum(COEF[i + p, j + q] * a[..., p] * b[..., q] for p in range(4) for q in range(4))


def bare(X, Y):
    """Hull point of a chart point. Outside the unit disc lies the port half, which the fit treats as the mirror."""
    X, Y = np.asarray(X, float), np.asarray(Y, float)
    s = X * X + Y * Y
    d = np.stack([2 * X / (1 + s), 2 * Y / (1 + s), (1 - s) / (1 + s)], -1)
    return CENTRE + rho(X, Y)[..., None] * d * AXES


def _slopes(f, X, Y, e=1e-4):
    return (f(X + e, Y) - f(X - e, Y)) / (2 * e), (f(X, Y + e) - f(X, Y - e)) / (2 * e)


def bare_normal(X, Y):
    a, b = _slopes(bare, X, Y)
    return unit(np.cross(a, b))


def chart(P):
    """Chart point on the ray from the hull's centre through P (P's |z| is used)."""
    q = unit((np.asarray(P, float) - CENTRE) / AXES)
    z = 1 + np.abs(q[..., 2])
    return q[..., 0] / z, q[..., 1] / z


class Body:
    """Hull plus a height field `lift(P)` (the roof cowl) along the hull's normal."""

    def __init__(self, lift=None):
        self.lift = lift

    def point(self, X, Y):
        P = bare(X, Y)
        return P if self.lift is None else P + bare_normal(X, Y) * self.lift(P)[..., None]

    def normal(self, X, Y):
        a, b = _slopes(self.point, X, Y)
        return unit(np.cross(a, b))

    def onto(self, P):
        X, Y = chart(P)
        return self.point(X, Y), self.normal(X, Y)

    def height(self, P):
        """Distance above the skin, near it."""
        S, n = self.onto(P)
        return np.sum((np.asarray(P, float) - S) * n, -1)


# ---------------------------------------------------------------- fields: signed distances on the skin

class Sheet:
    """The starboard half on a fine square grid of chart points, for distances and contours."""

    def __init__(self, body, n=701, reach=1.02):
        self.body, self.n, self.reach = body, n, reach
        self.g = np.linspace(-reach, reach, n)
        self.X, self.Y = np.meshgrid(self.g, self.g, indexing='ij')
        self.P = body.point(self.X, self.Y)
        self.B = bare(self.X, self.Y)
        a, b = np.gradient(self.P, self.g, axis=0), np.gradient(self.P, self.g, axis=1)
        self.E, self.F, self.G = (a * a).sum(-1), (a * b).sum(-1), (b * b).sum(-1)

    def distance(self, f):
        """A field whose zero line matters, scaled to be the distance to that line along the skin."""
        fx, fy = np.gradient(f, self.g, axis=0), np.gradient(f, self.g, axis=1)
        slope = np.sqrt(np.maximum((self.G * fx * fx - 2 * self.F * fx * fy + self.E * fy * fy) /
                                   np.maximum(self.E * self.G - self.F ** 2, 1e-12), 1e-9))
        return f / slope

    def at(self, f, X, Y):
        u, v = (np.asarray(X) - self.g[0]) / (self.g[1] - self.g[0]), (np.asarray(Y) - self.g[0]) / (self.g[1] - self.g[0])
        i, j = np.clip(u.astype(int), 0, self.n - 2), np.clip(v.astype(int), 0, self.n - 2)
        a, b = u - i, v - j
        return (f[i, j] * (1 - a) * (1 - b) + f[i + 1, j] * a * (1 - b) + f[i, j + 1] * (1 - a) * b + f[i + 1, j + 1] * a * b)

    def contours(self, f, level=0.0):
        """Lines f = level inside the disc, as lists of chart points."""
        f = f - level
        f = np.where(f == 0, 1e-12, f)
        s, n = f > 0, self.n
        links = {}

        def join(a, b):
            links.setdefault(a, []).append(b)
            links.setdefault(b, []).append(a)
        code = s[:-1, :-1] + 2 * s[1:, :-1] + 4 * s[1:, 1:] + 8 * s[:-1, 1:]
        for i, j in zip(*np.nonzero((code > 0) & (code < 15))):
            c = int(code[i, j])
            # cell edges: 0 bottom (i..i+1, j), 1 right (i+1, j..), 2 top, 3 left
            e = [(0, i, j), (1, i + 1, j), (0, i, j + 1), (1, i, j)]
            pairs = {1: (3, 0), 2: (0, 1), 3: (3, 1), 4: (1, 2), 6: (0, 2), 7: (3, 2), 8: (2, 3), 9: (2, 0), 11: (2, 1),
                     12: (1, 3), 13: (1, 0), 14: (0, 3)}.get(c)
            for a, b in ((pairs,) if pairs else ((3, 0), (1, 2)) if c == 5 else ((0, 1), (2, 3))):
                join(e[a], e[b])

        def place(k):
            d, i, j = k
            a, b = f[i, j], (f[i + 1, j] if d == 0 else f[i, j + 1])
            t = a / (a - b)
            return (self.g[i] + (t * (self.g[1] - self.g[0]) if d == 0 else 0), self.g[j] + (t * (self.g[1] - self.g[0]) if d else 0))
        left, lines = dict(links), []
        starts = sorted(k for k, v in links.items() if len(v) == 1) + sorted(links)
        for k in starts:
            if k not in left:
                continue
            line = [k]
            del left[k]
            while True:
                nxt = [m for m in links[line[-1]] if m in left]
                if not nxt:
                    break
                line.append(nxt[0])
                del left[nxt[0]]
            closed = len(line) > 2 and line[0] in links[line[-1]]
            pts = np.array([place(m) for m in line])
            lines.append((pts, closed))
        return lines


def corner(*d, r=0.0):
    """Inside of all of them (each negative inside), the corners rounded to radius r."""
    out = d[0]
    for e in d[1:]:
        out = np.minimum(np.maximum(out, e), -r) + np.hypot(np.maximum(out + r, 0), np.maximum(e + r, 0)) if r else np.maximum(out, e)
    return out


def simplify(P, closed, tol, longest):
    """Indices of a line's points to keep: chord error under tol, no segment over `longest`."""
    n = len(P)
    keep = {0, n - 1}
    if closed:
        keep |= {int(np.argmax(np.linalg.norm(P - P[0], axis=1)))}
    todo = [(a, b) for a, b in zip(sorted(keep), sorted(keep)[1:])]
    while todo:
        a, b = todo.pop()
        if b - a < 2:
            continue
        d = unit(P[b] - P[a])
        q = P[a + 1:b] - P[a]
        off = np.linalg.norm(q - (q @ d)[:, None] * d, axis=1)
        k = int(np.argmax(off))
        if off[k] <= tol:
            if np.linalg.norm(P[b] - P[a]) <= longest:
                continue
            k = (b - a) // 2 - 1
        m = a + 1 + k
        keep.add(m)
        todo += [(a, m), (m, b)]
    return sorted(keep)


def cut(sheet, lines, tol=.0006, longest=.12, finest=.02, seed_step=.012, keep=None):
    """Triangles of the starboard skin with every line of `lines` [(field, level[, where])] among their edges.
    Returns chart points and triangles, counter-clockwise seen from outside."""
    pts, edges, place = [], [], sheet.body.point

    def add(line, closed):
        base = len(pts)
        P = place(line[:, 0], line[:, 1])
        k = simplify(np.vstack([P, P[:1]]) if closed else P, closed, tol, longest)
        k = [i for i in k if i < len(P)]
        pts.extend(map(tuple, line[k]))
        edges.extend((base + i, base + i + 1) for i in range(len(k) - 1))
        if closed:
            edges.append((base + len(k) - 1, base))
    a = np.linspace(0, 2 * math.pi, 2401)[:-1]
    rim = np.stack([np.cos(a), np.sin(a)], 1)
    add(rim, True)
    for f, level, *where in lines:
        found = sheet.contours(f, level)
        if where:                                   # only the runs where where[0](points) holds
            split = []
            for line, closed in found:
                good = where[0](place(line[:, 0], line[:, 1]))
                if closed and not good.all():
                    k = int(np.argmin(good))
                    line, good = np.roll(line, -k, 0), np.roll(good, -k)
                    closed = False
                ends = np.flatnonzero(np.diff(np.concatenate([[0], good.astype(int), [0]])))
                split += [(line[a:b], closed) for a, b in zip(ends[::2], ends[1::2])]
            found = split
        for line, closed in found:
            r = np.hypot(line[:, 0], line[:, 1])
            if not (r < 1).any():
                continue
            if (r < 1).all():
                if len(line) > 3:
                    add(line, closed)
                continue
            # open lines that leave the disc: keep the runs inside, ended exactly on the rim
            if closed:
                k = int(np.argmax(r))
                line, r = np.roll(line, -k, 0), np.roll(r, -k)
                line, r = np.vstack([line, line[:1]]), np.append(r, r[0])
            run = []
            for i in range(len(line)):
                if r[i] < 1:
                    if not run and i:
                        t = (1 - r[i - 1]) / (r[i] - r[i - 1])
                        p = line[i - 1] + t * (line[i] - line[i - 1])
                        run = [p / np.hypot(*p)]
                    run.append(line[i])
                elif run:
                    t = (1 - r[i - 1]) / (r[i] - r[i - 1])
                    p = line[i - 1] + t * (line[i] - line[i - 1])
                    run.append(p / np.hypot(*p))
                    if len(run) > 3:
                        add(np.array(run), False)
                    run = []
            if len(run) > 3:
                add(np.array(run), False)
    fixed = np.array(pts)
    # fill: a greedy blue-noise set, dense where the skin curves
    m = int(2 / seed_step)
    gx, gy = np.meshgrid(np.linspace(-1, 1, int(m * 1.7)), np.linspace(-1, 1, m), indexing='ij')
    gx = gx + (np.arange(gx.shape[1]) % 2)[None] * (gx[1, 0] - gx[0, 0]) / 2
    ok = gx ** 2 + gy ** 2 < .985
    gx, gy = gx[ok], gy[ok]
    P = place(gx, gy)
    n0, e = sheet.body.normal(gx, gy), .004
    bend = np.maximum(*[np.linalg.norm(sheet.body.normal(gx + dx, gy + dy) - n0, axis=1) /
                        np.maximum(np.linalg.norm(place(gx + dx, gy + dy) - P, axis=1), 1e-9)
                        for dx, dy in ((e / STRETCH, 0), (0, e))])
    want = np.clip(np.sqrt(8 * tol / np.maximum(bend, 1e-3)), finest, longest)
    cell, grid = longest, {}

    def key(p):
        return tuple(int(math.floor(v / cell)) for v in p)

    def near(p, r):
        c = key(p)
        for i in (-1, 0, 1):
            for j in (-1, 0, 1):
                for k in (-1, 0, 1):
                    for q, s in grid.get((c[0] + i, c[1] + j, c[2] + k), ()):
                        if (p[0] - q[0]) ** 2 + (p[1] - q[1]) ** 2 + (p[2] - q[2]) ** 2 < (r * s) ** 2:
                            return True
        return False
    for p in place(fixed[:, 0], fixed[:, 1]):
        grid.setdefault(key(p), []).append((tuple(p), .62))
    chosen = []
    # a fixed scramble, so neighbours are not taken in rows
    for i in np.argsort((np.arange(len(P)) * 7919) % len(P), kind='stable'):
        if not near(P[i], want[i]):
            chosen.append(i)
            grid.setdefault(key(P[i]), []).append((tuple(P[i]), 1.0))
    every = np.vstack([fixed, np.stack([gx[chosen], gy[chosen]], 1)])
    from mathutils import Vector                 # only here: the assembler reads the hull without Blender
    from mathutils.geometry import delaunay_2d_cdt
    out = delaunay_2d_cdt([Vector((p[0] * STRETCH, p[1])) for p in every], edges, [], 0, 1e-7, False)
    xy = np.array([(v[0] / STRETCH, v[1]) for v in out[0]])
    tri = np.array([list(f) for f in out[2]], int)
    a, b, c = xy[tri[:, 0]], xy[tri[:, 1]], xy[tri[:, 2]]
    turn = (b[:, 0] - a[:, 0]) * (c[:, 1] - a[:, 1]) - (b[:, 1] - a[:, 1]) * (c[:, 0] - a[:, 0])
    tri[turn < 0] = tri[turn < 0][:, ::-1]
    return xy, tri[np.abs(turn) > 1e-12]


# ---------------------------------------------------------------- mesh pieces

class Soup:
    """Triangles with their own normals, a finish each and picture coordinates."""

    def __init__(self):
        self.p, self.n, self.uv, self.t, self.f = [], [], [], [], []
        self.count = 0

    def add(self, P, N, T, finish, uv=None):
        P = np.asarray(P, float)
        T = np.asarray(T, int).reshape(-1, 3)
        used, back = np.unique(T, return_inverse=True)
        if not len(used):
            return
        self.p.append(P[used]), self.n.append(np.asarray(N, float)[used])
        self.uv.append(np.zeros((len(used), 2)) if uv is None else np.asarray(uv, float)[used])
        self.t.append(back.reshape(-1, 3) + self.count)
        self.f += [finish] * len(T)
        self.count += len(used)

    def strip(self, rows, normals, finish, closed=True, flip=False):
        """Quads between successive rows of equal length."""
        n = len(rows[0])
        P, N = np.concatenate(rows), np.concatenate(normals)
        T = []
        for r in range(len(rows) - 1):
            for j in range(n if closed else n - 1):
                a, b = r * n + j, r * n + (j + 1) % n
                T += [(a, b, b + n), (a, b + n, a + n)]
        T = np.array(T)
        self.add(P, N, T[:, ::-1] if flip else T, finish)

    def arrays(self):
        return np.concatenate(self.p), np.concatenate(self.n), np.concatenate(self.uv), np.concatenate(self.t), self.f


def borders(tri):
    """Boundary lines of a set of triangles, each with its triangles on the left: (vertex list, closed)."""
    have = {(int(a), int(b)) for t in tri for a, b in ((t[0], t[1]), (t[1], t[2]), (t[2], t[0]))}
    nxt = {}
    for a, b in sorted(have):
        if (b, a) not in have:
            nxt.setdefault(a, []).append(b)
    lines = []
    into = {b for v in nxt.values() for b in v}
    for start in [a for a in sorted(nxt) if a not in into] + sorted(nxt):
        while nxt.get(start):
            line = [start, nxt[start].pop()]
            while nxt.get(line[-1]) and line[-1] != start:
                line.append(nxt[line[-1]].pop())
            closed = line[-1] == start
            lines.append((line[:-1] if closed else line, closed))
    return lines


def edge_frame(P, N, line, closed):
    """Along a border: points, skin normals and the directions that lead off the skin."""
    p, n = P[line], N[line]
    if closed:
        t = np.roll(p, -1, 0) - np.roll(p, 1, 0)
    else:
        t = np.gradient(p, axis=0)
    out = unit(np.cross(unit(t), n))
    return p, n, out


def rim(soup, P, N, tri, profile, finish, pick=None):
    """Turns the skin's edge inward along `profile` [(out, down)], measured off the edge and into the body."""
    prof = np.asarray(profile, float)
    d = np.gradient(prof, axis=0)
    nor = unit(np.stack([-d[:, 1] * -1, d[:, 0]], 1))            # out, up: outside of a line going down
    for line, closed in borders(tri):
        if pick is not None:
            use = pick(P[line])
            if not use.any():
                continue
            if not use.all():
                line, closed = [v for v, u in zip(line, use) if u], False
                if len(line) < 2:
                    continue
        p, n, out = edge_frame(P, N, np.array(line), closed)
        rows = [p + out * a - n * b for a, b in prof]
        nrm = [unit(out * a + n * b) for a, b in nor]
        fin = finish if isinstance(finish, (list, tuple)) else [finish] * (len(prof) - 1)
        for k in range(len(prof) - 1):
            soup.strip(rows[k:k + 2], nrm[k:k + 2], fin[k], closed, flip=True)


def rounded(radius, depth, steps=3):
    """Edge profile: a quarter round off the skin, then straight down."""
    a = np.linspace(0, math.pi / 2, steps + 1)
    return [(radius * math.sin(t), radius * (1 - math.cos(t))) for t in a] + [(radius, depth)]
