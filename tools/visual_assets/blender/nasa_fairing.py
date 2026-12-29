"""A faired hump on a hull (the pylon under a turning wing) as one smooth surface, cut where something else has to move.

`Hump` is a dome over a plan outline: every strand runs from the outline to a ridge on the middle line, upright at the
foot and level at the ridge, so that nose, shoulders and tail are round everywhere. nasa_family.fair() flares its foot
into the hull. The mesh then is a list of triangles with a normal at each corner; the cuts split triangles and carry the
normals along, so that a cut never shows in the shading beside it. numpy only.
"""
import math

import numpy as np
from nasa_hull import smooth, unit


class Hump:
    """outline(count) -> closed ring of (x, z); ridge (x0, x1); crown(x), base(x) heights; power(x): how square the
    shoulders are, 2 an ellipse."""

    def __init__(self, outline, ridge, crown, base, power):
        self.ring, self.crown, self.base, self.power = np.asarray(outline, float), crown, base, power
        x, (a, b) = self.ring[:, 0], ridge
        ease = .5 * (b - a) * .12
        soft = lambda q: (q + np.sqrt(q * q + ease * ease)) / 2
        self.ridge = a + soft(x - a) - soft(x - b)
        order, last = np.argsort(self.ridge), -np.inf              # no two ends of strands all but on one another
        for i in order:
            if self.ridge[i] - last < .008:
                self.ridge[i] = last
            last = self.ridge[i]

    def rows(self, count, skirt=.30):
        """count + 1 rings from `skirt` under the base up to the ridge."""
        t = np.linspace(0, math.pi / 2, count)[:, None]
        p = self.power(self.ring[:, 0])[None]
        out, up = np.cos(t) ** (2 / p), np.sin(t) ** (2 / p)
        out[-1] = 0
        x = self.ridge + (self.ring[:, 0] - self.ridge) * out
        y = self.base(x) + (self.crown(x) - self.base(x)) * up
        rows = np.stack([x, y, self.ring[:, 1] * out], -1)
        return np.concatenate([rows[:1] - (0, skirt, 0), rows])


class Skin:
    """Triangles (n, 3, 6): position and normal of every corner."""

    def __init__(self, rows, foot=None):
        """rows[k][j]: rings, closed in j, listed upward; foot: the hull's normals under the first ring."""
        K, J = rows.shape[:2]
        k, j = [v.reshape(-1) for v in np.meshgrid(np.arange(K - 1), np.arange(J), indexing='ij')]
        at = lambda a, b: a * J + b % J
        a, b, c, d = at(k, j), at(k, j + 1), at(k + 1, j), at(k + 1, j + 1)
        P = rows.reshape(-1, 3)
        short = np.linalg.norm(P[a] - P[d], axis=1) <= np.linalg.norm(P[b] - P[c], axis=1)
        T = np.concatenate([np.where(short[:, None], np.stack([a, b, d], 1), np.stack([a, b, c], 1)),
                            np.where(short[:, None], np.stack([a, d, c], 1), np.stack([b, d, c], 1))])
        _, same = np.unique(np.round(P, 5), axis=0, return_inverse=True)
        same = same.reshape(-1)
        W = same[T]
        T = T[(W[:, 0] != W[:, 1]) & (W[:, 1] != W[:, 2]) & (W[:, 2] != W[:, 0])]
        e = P[T]
        flat = np.cross(e[:, 1] - e[:, 0], e[:, 2] - e[:, 0])
        T, flat = T[np.linalg.norm(flat, axis=1) > 1e-10], flat[np.linalg.norm(flat, axis=1) > 1e-10]
        if (flat[:, 1]).sum() < 0:
            T, flat = T[:, ::-1], -flat
        e, n = P[T], np.zeros((same.max() + 1, 3))
        for i in range(3):                                         # corners weighed by their angle
            u, v = unit(e[:, (i + 1) % 3] - e[:, i]), unit(e[:, (i + 2) % 3] - e[:, i])
            np.add.at(n, same[T[:, i]], unit(flat) * np.arccos(np.clip((u * v).sum(1), -1, 1))[:, None])
        n = unit(n)[same]
        if foot is not None:
            n[:J] = foot
        self.tri = np.concatenate([P[T], n[T]], -1)

    @staticmethod
    def split(tri, n, d):
        """(what lies under n . p = d, what lies over it, the cut's segments)."""
        under, over, cut = [], [], []
        h = tri[..., :3] @ np.asarray(n, float) - d
        h[np.abs(h) < 1e-7] = 0
        for t, k in zip(tri, h):
            if k.max() <= 0:
                under.append(t)
            elif k.min() >= 0:
                over.append(t)
            else:
                low, high, new = [], [], []
                for i in range(3):
                    p, q, a, b = t[i], t[(i + 1) % 3], k[i], k[(i + 1) % 3]
                    if a <= 0:
                        low.append(p)
                    if a >= 0:
                        high.append(p)
                    if a == 0:
                        new.append(p)
                    if a * b < 0:
                        m = p + (q - p) * (a / (a - b))
                        m[3:] = unit(m[3:])
                        low.append(m), high.append(m), new.append(m)
                for part, out in ((low, under), (high, over)):
                    out += [np.stack([part[0], part[i], part[i + 1]]) for i in range(1, len(part) - 1)]
                cut.append(np.stack(new[:2]))
        shape = lambda v, m: np.array(v) if v else np.zeros((0, m, 6))
        return shape(under, 3), shape(over, 3), shape(cut, 2)

    def shave(self, line):
        """Take off what stands over the profile `line` [(x, y)], drawn across the whole width and rising in x; returns
        the new surface there, triangles like the others."""
        line = np.asarray(line, float)
        x, y = self.tri[..., 0], self.tri[..., 1]
        rise = np.stack([np.interp(x[:, i] * (1 - t) + x[:, (i + 1) % 3] * t, *line.T, np.inf, np.inf) - y[:, i] * (1 - t) - y[:, (i + 1) % 3] * t
                         for i in range(3) for t in np.linspace(0, 1, 9)])
        hit = rise.min(0) < 0                                      # the others stay whole
        keep, rest, _ = self.split(self.tri[hit], (1, 0, 0), line[0, 0])
        keep, edge = [self.tri[~hit], keep], []
        slope = unit(np.stack([-np.diff(line[:, 1]), np.diff(line[:, 0])], 1))
        corner = unit(np.concatenate([slope[:1], slope[1:] + slope[:-1], slope[-1:]]))
        for i, (a, b) in enumerate(zip(line[:-1], line[1:])):
            slab, rest, _ = self.split(rest, (1, 0, 0), b[0])
            n = (*slope[i], 0)
            under, _, cut = self.split(slab, n, slope[i] @ a)
            keep.append(under)
            if len(cut):
                p = cut.reshape(-1, 6)[:, :3]
                p = p[np.argsort(p[:, 0])]
                xs = [p[0, 0]]
                for x in p[1:, 0]:
                    if x - xs[-1] > 3e-3:
                        xs.append(x)
                xs[-1] = p[-1, 0]
                wide = [np.abs(p[np.argmin(np.abs(p[:, 0] - x) - 1e-3 * np.abs(p[:, 2])), 2]) for x in xs]
                for (x0, w0), (x1, w1) in zip(zip(xs, wide), zip(xs[1:], wide[1:])):
                    q = []
                    for x in (x0, x1):
                        f = (x - a[0]) / (b[0] - a[0])
                        m = unit(corner[i] * (1 - f) + corner[i + 1] * f)
                        q.append((x, a[1] + f * (b[1] - a[1]), *m))
                    for s0, s1 in zip((-1, -.5, 0, .5), (-.5, 0, .5, 1)):
                        v = [np.array([c[0], c[1], s * w, c[2], c[3], 0]) for c, w, s in ((q[0], w0, s0), (q[0], w0, s1), (q[1], w1, s1), (q[1], w1, s0))]
                        edge += [np.stack([v[0], v[1], v[2]]), np.stack([v[0], v[2], v[3]])]
        self.tri = np.concatenate([*keep, rest])
        return faced(np.array(edge)) if edge else np.zeros((0, 3, 6))

    def pierce(self, loop):
        """Open a hole over a convex outline [(x, z)]."""
        loop, keep = np.asarray(loop, float), []
        ways = np.stack([np.roll(loop, -1, 0)[:, 1] - loop[:, 1], loop[:, 0] - np.roll(loop, -1, 0)[:, 0]], 1)
        ways = unit(ways * np.sign(((loop - loop.mean(0)) * ways).sum(1))[:, None])
        low, high = loop.min(0), loop.max(0)
        for t in self.tri:
            if (t[:, [0, 2]].max(0) <= low).any() or (t[:, [0, 2]].min(0) >= high).any():
                keep.append(t[None])
                continue
            inside, out = t[None], []
            for a, n in zip(loop, ways):
                inside, over, _ = self.split(inside, (n[0], 0, n[1]), n @ a)
                out.append(over)
            keep += out if len(inside) else [t[None]]
        self.tri = np.concatenate(keep)

    def stitch(self):
        """Give a triangle the corners its cut neighbours have on its edges, so that no light shows between them."""
        corners = np.unique(np.round(self.tri.reshape(-1, 6)[:, :3], 6), axis=0)
        out = []
        for t in self.tri:
            low, high = t[:, :3].min(0) - 1e-5, t[:, :3].max(0) + 1e-5
            near = corners[((corners > low) & (corners < high)).all(1)]
            ring = []
            for a, b in zip(t, np.roll(t, -1, 0)):
                ring.append(a)
                d = b[:3] - a[:3]
                f = (near - a[:3]) @ d / max(d @ d, 1e-18)
                on = (np.linalg.norm(near - a[:3] - f[:, None] * d, axis=1) < 4e-6) & (f > 1e-3) & (f < 1 - 1e-3)
                for k in np.sort(f[on]):
                    m = a + (b - a) * k
                    m[3:] = unit(m[3:])
                    ring.append(m)
            if len(ring) == 3:
                out.append(t)
                continue
            q = np.array(ring)
            m = q.mean(0)                                          # a fan from the middle: no flat ears
            m[:3], m[3:] = t[:, :3].mean(0), unit(t[:, 3:].mean(0))
            out += [np.stack([m, q[i - 1], q[i]]) for i in range(len(q))]
        self.tri = np.array(out)

    def onto(self, x, z):
        """Height and normal of the skin over a plan point."""
        p = self.tri[..., :3]
        a, b, c = p[:, 0][:, [0, 2]], p[:, 1][:, [0, 2]], p[:, 2][:, [0, 2]]
        cross = lambda u, v: u[..., 0] * v[..., 1] - u[..., 1] * v[..., 0]
        q, area = np.array([x, z]), cross(b - a, c - a)
        with np.errstate(divide='ignore', invalid='ignore'):
            w = np.stack([cross(b - q, c - q), cross(c - q, a - q), cross(a - q, b - q)], 1) / area[:, None]
        hit = np.flatnonzero(np.isfinite(w).all(1) & (w > -1e-6).all(1))
        y = (w[hit] * p[hit][..., 1]).sum(1)
        best = np.argmax(y)
        return y[best], unit((w[hit[best]][:, None] * self.tri[hit[best], :, 3:]).sum(0))


def faced(tri):
    """The triangles turned the way their normals point."""
    e = tri[..., :3]
    back = (np.cross(e[:, 1] - e[:, 0], e[:, 2] - e[:, 0]) * tri[..., 3:].sum(1)).sum(1) < 0
    tri[back] = tri[back][:, ::-1]
    return tri


class Soup:
    """Triangles of several finishes in the form nasa_family.soup_object takes."""

    def __init__(self, parts):
        self.parts = [(faced(np.array(t)), name) for t, name in parts if len(t)]

    def arrays(self):
        P, T, fin, base = [], [], [], 0
        for tri, name in self.parts:
            e = tri[..., :3]
            longest = np.max([np.linalg.norm(e[:, i] - e[:, i - 1], axis=1) for i in range(3)], 0)
            tri = tri[np.linalg.norm(np.cross(e[:, 1] - e[:, 0], e[:, 2] - e[:, 0]), axis=1) > 4e-5 * longest]          # nor slivers
            v, where = np.unique(np.round(tri.reshape(-1, 6), 6), axis=0, return_inverse=True)
            t = where.reshape(-1, 3)
            t = t[(t[:, 0] != t[:, 1]) & (t[:, 1] != t[:, 2]) & (t[:, 2] != t[:, 0])]
            P.append(v), T.append(t + base)
            fin += [name] * len(t)
            base += len(v)
        P = np.concatenate(P)
        return P[:, :3], unit(P[:, 3:]), None, np.concatenate(T), fin


def swept(profile, pin, angles, gap, xs):
    """The lowest height at each x that a section turning about `pin` (nose up) reaches, less `gap` all round."""
    xs, low = np.asarray(xs, float), np.full(len(xs), 9.)
    P = np.asarray(profile, float) - pin
    for a in np.radians(angles):
        c, s = math.cos(a), math.sin(a)
        q = P @ np.array([[c, s], [-s, c]]) + pin
        d = xs[:, None] - q[None, :, 0]
        low = np.minimum(low, np.where(np.abs(d) < gap, q[None, :, 1] - np.sqrt(np.maximum(gap * gap - d * d, 0)), 9.).min(1))
    return low
