"""How a tree grows: limbs by the habit of its kind, branches by space colonisation, thickness by the pipe model.

Metres, z up, the foot of the trunk at the origin. Everything is seeded: the same kind always grows the same tree.
"""
import math

import numpy as np
from scipy.spatial import cKDTree

UP = np.array([0.0, 0.0, 1.0])


def unit(v):
    return v / np.maximum(np.linalg.norm(v, axis=-1, keepdims=True), 1e-9)


def smooth(low, high, x):
    t = np.clip((x - low) / (high - low), 0, 1)
    return t * t * (3 - 2 * t)


class Lobes:
    """A crown is never a turned body: slow swellings and hollows round it and up it."""

    def __init__(self, rng, strength, count=7):
        self.a = rng.normal(0, 1, count) * strength / math.sqrt(count) * 1.6
        self.n = rng.integers(1, 5, count)
        self.m = rng.uniform(0.6, 3.4, count)
        self.p = rng.uniform(0, 2 * math.pi, count)
        self.q = rng.uniform(0, 2 * math.pi, count)

    def __call__(self, angle, t):
        out = np.ones(np.broadcast(angle, t).shape)
        for a, n, m, p, q in zip(self.a, self.n, self.m, self.p, self.q):
            out = out + a * np.cos(n * angle + p) * np.cos(m * t * math.pi + q)
        return np.clip(out, 0.45, 1.6)


# Radius of the crown against height, both 0..1.
PROFILES = {
    'vase': lambda t: (0.22 + 0.78 * smooth(0, 0.62, t)) * np.sqrt(np.clip(1 - np.clip((t - 0.62) / 0.38, 0, 1) ** 2.4, 0, 1)),
    'round': lambda t: np.sqrt(np.clip(1 - ((t - 0.44) / 0.58) ** 2, 0, 1)) ** 0.9,
    'dome': lambda t: np.sqrt(np.clip(1 - np.clip((t - 0.30) / 0.70, 0, 1) ** 2.1, 0, 1)) * smooth(-0.35, 0.28, t),
    'column': lambda t: np.clip(smooth(-0.12, 0.22, t) * (1 - 0.62 * t ** 1.5) * np.sqrt(np.clip(1 - t ** 7, 0, 1)), 0, 1),
    'cone': lambda t: np.clip(smooth(-0.15, 0.10, t) * (1 - t) ** 0.86 + 0.02, 0, 1),
    'spire': lambda t: np.clip(smooth(-0.2, 0.14, t) * (1 - t ** 1.25) ** 0.95 + 0.015, 0, 1),
}


def crown_points(kind, rng):
    """Where leaves want to be: more of them towards the outside of the crown."""
    H, R, base = kind['height'], kind['crown'] / 2, kind['base']
    count = kind.get('points', 2600)
    if 'pads' in kind:
        pts = []
        pads = kind['pads'](rng)
        area = np.array([p[1] ** 2 for p in pads])
        for (centre, radius, thick), n in zip(pads, np.maximum(8, (count * area / area.sum()).astype(int))):
            a, u = rng.uniform(0, 2 * math.pi, n), np.sqrt(rng.uniform(0, 1, n))
            wob = 1 + 0.22 * np.cos(2 * a + rng.uniform(0, 6)) + 0.14 * np.cos(3 * a + rng.uniform(0, 6))
            x, y = np.cos(a) * u * radius * wob, np.sin(a) * u * radius * wob
            z = thick * (np.sqrt(np.clip(1 - u ** 2, 0, 1)) * rng.uniform(0.1, 1, n) - 0.18)
            pts.append(np.column_stack([x, y, z]) + centre)
        return np.concatenate(pts)
    lobes = Lobes(rng, kind.get('lobes', 0.16))
    profile = PROFILES[kind['profile']]
    out = []
    while sum(map(len, out)) < count:
        n = count * 3
        t, a = rng.uniform(0, 1, n), rng.uniform(0, 2 * math.pi, n)
        u = rng.uniform(0, 1, n)
        r = R * profile(t) * lobes(a, t)
        keep = rng.uniform(0, 1, n) < (profile(t) ** 1.2 + 0.05) * (0.25 + 0.75 * u)
        rr = r * np.sqrt(u)
        p = np.column_stack([rr * np.cos(a), rr * np.sin(a), base + t * (H - base)])[keep]
        # leave pockets of air between the limbs
        holes = kind.get('holes', 0)
        if holes:
            c = kind.setdefault('_holes', np.column_stack([rng.normal(0, R * 0.62, 40), rng.normal(0, R * 0.62, 40),
                                                            base + rng.uniform(0.05, 1.0, 40) * (H - base)]))
            d = np.min(np.linalg.norm(p[:, None] - c[None, :int(holes)], axis=2), axis=1)
            p = p[d > R * 0.21 * (1 + 0.25 * rng.normal(size=len(p)))]
        out.append(p)
    return np.concatenate(out)[:count]


def wander(start, heading, length, rng, step=0.3, bend=0.10, tropism=(0, 0, 0), curve=None):
    """A limb: a run of points that keeps its heading, wanders a little and turns towards the light."""
    p, d = np.array(start, float), unit(np.array(heading, float))
    pts, n = [p.copy()], max(2, int(round(length / step)))
    slow = rng.normal(0, 1, 3)
    for i in range(n):
        slow = 0.72 * slow + 0.69 * rng.normal(0, 1, 3)
        d = unit(d + bend * slow * 0.5 + np.array(tropism) * step + (curve(i / n) * step if curve else 0))
        p = p + d * step
        pts.append(p.copy())
    return np.array(pts)


class Skeleton:
    def __init__(self):
        self.p, self.parent = [], []

    def add(self, points, parent=-1):
        """Adds a run of points; the first one hangs on `parent` (which is not repeated)."""
        first = len(self.p)
        for q in points:
            self.p.append(np.asarray(q, float))
            self.parent.append(parent)
            parent = len(self.p) - 1
        return first, parent

    def nearest(self, q, low=0):
        P = np.array(self.p)
        d = np.linalg.norm(P - np.asarray(q), axis=1)
        d[P[:, 2] < low] += 99
        return int(np.argmin(d))


def colonise(sk, attract, kind, rng):
    """Every branch end grows towards the free light near it until all of it is taken (Runions and others, 2007)."""
    step = kind.get('step', 0.28)
    influence, kill = kind.get('influence', 2.6), kind.get('kill', 0.62)
    trop = np.array(kind.get('tropism', (0, 0, 0.10)), float)
    inertia, jitter, low = kind.get('inertia', 0.55), kind.get('jitter', 0.16), kind.get('lowest', kind['base'] * 0.82)
    P, parent = np.array(sk.p), np.array(sk.parent)
    heading = unit(np.where(parent[:, None] >= 0, P - P[np.maximum(parent, 0)], UP))
    can = P[:, 2] > kind.get('fork', kind['base'] * 0.75)
    alive = np.ones(len(attract), bool)
    for _ in range(kind.get('rounds', 160)):
        live = np.flatnonzero(alive)
        if len(live) < 3:
            break
        idx = np.flatnonzero(can)
        dist, near = cKDTree(P[idx]).query(attract[live], distance_upper_bound=influence)
        ok = np.isfinite(dist)
        if not ok.any():
            influence *= 1.35
            if influence > 9:
                break
            continue
        j = idx[near[ok]]
        v = unit(attract[live[ok]] - P[j])
        pull = np.zeros((len(P), 3))
        np.add.at(pull, j, v)
        who = np.unique(j)
        d = unit(unit(pull[who]) + inertia * heading[who] + trop + rng.normal(0, jitter, (len(who), 3)))
        q = P[who] + d * step
        fine = q[:, 2] > low
        who, d, q = who[fine], d[fine], q[fine]
        if not len(q):
            break
        gap, _ = cKDTree(P).query(q)
        far = gap > step * 0.45
        if not far.any():
            alive[live[ok]] &= rng.uniform(size=ok.sum()) > 0.3   # stuck points give up
            continue
        who, d, q = who[far], d[far], q[far]
        parent = np.concatenate([parent, who])
        P, heading, can = np.concatenate([P, q]), np.concatenate([heading, d]), np.concatenate([can, np.ones(len(q), bool)])
        taken, _ = cKDTree(q).query(attract[live], distance_upper_bound=kill)
        alive[live[np.isfinite(taken)]] = False
    sk.p, sk.parent = list(P), list(parent)
    return sk


class Tree:
    """The grown skeleton with its thickness, and its branches as runs of points."""

    def __init__(self, sk, kind):
        P, parent = np.array(sk.p), np.array(sk.parent)
        n = len(P)
        kids = [[] for _ in range(n)]
        for i, q in enumerate(parent):
            if q >= 0:
                kids[q].append(i)
        order = self.order(parent)
        # relax the kinks of the growth
        for _ in range(kind.get('relax', 3)):
            Q = P.copy()
            for i in range(1, n):
                if len(kids[i]) == 1 and parent[i] >= 0:
                    Q[i] = 0.5 * P[i] + 0.25 * (P[parent[i]] + P[kids[i][0]])
                elif len(kids[i]) > 1 and parent[i] >= 0:
                    Q[i] = 0.8 * P[i] + 0.2 * P[parent[i]]
            P = Q
        tip, girth = kind.get('tip', 0.0045), kind['girth'] / 2
        lo, hi = 1.5, 4.5
        for _ in range(40):          # the exponent that makes the trunk as thick as it is
            e = (lo + hi) / 2
            r = self.pipe(order, parent, tip, e, n)
            if r[0] > girth:
                lo = e
            else:
                hi = e
        self.P, self.parent, self.kids, self.r, self.exponent = P, parent, kids, r * (girth / r[0]) ** smooth(0, 0.3, r / r[0]), e
        self.runs = self.follow()

    @staticmethod
    def order(parent):
        depth = np.zeros(len(parent), int)
        for i, q in enumerate(parent):
            depth[i] = depth[q] + 1 if q >= 0 else 0
        return np.argsort(-depth, kind='stable')

    @staticmethod
    def pipe(order, parent, tip, e, n):
        s = np.zeros(n)
        t = tip ** e
        for i in order:
            if s[i] == 0:
                s[i] = t
            if parent[i] >= 0:
                s[parent[i]] += s[i] * 1.004
        return s ** (1 / e)

    def follow(self):
        runs, starts = [], [0]
        while starts:
            s = starts.pop()
            run, i = ([self.parent[s]] if self.parent[s] >= 0 else []), s
            joined = len(run)
            while True:
                run.append(i)
                k = self.kids[i]
                if not k:
                    break
                # the straightest thick child carries the branch on
                if len(k) > 1 and len(run) > 1:
                    d = unit(self.P[i] - self.P[run[-2]])
                    score = [self.r[c] * (1 + 0.35 * float(unit(self.P[c] - self.P[i]) @ d)) for c in k]
                else:
                    score = [self.r[c] for c in k]
                best = k[int(np.argmax(score))]
                starts.extend(c for c in k if c != best)
                i = best
            r = self.r[run].copy()
            if joined:
                r[0] = min(r[0], r[1] * 1.45)
            runs.append((self.P[run], r))
        return runs


def spline(points, radii, spacing):
    """A smooth run through the points (Catmull-Rom), sampled about every `spacing`."""
    n = len(points)
    if n < 3:
        return points, radii
    length = np.linalg.norm(np.diff(points, axis=0), axis=1)
    total = length.sum()
    m = max(2, int(math.ceil(total / spacing))) + 1
    s = np.concatenate([[0], np.cumsum(length)])
    t = np.interp(np.linspace(0, total, m), s, np.arange(n))
    i = np.clip(t.astype(int), 0, n - 2)
    f = (t - i)[:, None]
    p0, p1, p2, p3 = points[np.maximum(i - 1, 0)], points[i], points[i + 1], points[np.minimum(i + 2, n - 1)]
    q = 0.5 * (2 * p1 + (p2 - p0) * f + (2 * p0 - 5 * p1 + 4 * p2 - p3) * f ** 2 + (3 * p1 - p0 - 3 * p2 + p3) * f ** 3)
    return q, np.interp(t, np.arange(n), radii)


def tube(points, radii, sides, u0=0.0, along0=0.0, close=False):
    """One branch as a tapering tube: positions, normals, (turn 0..1, metres along) and triangles."""
    n = len(points)
    t = unit(np.gradient(points, axis=0))
    ref = np.array([1.0, 0, 0]) if abs(t[0][0]) < 0.8 else np.array([0, 1.0, 0])
    a = np.zeros((n, 3))
    v = unit(np.cross(t[0], ref))
    for i in range(n):           # carry the frame along so that the bark does not twist
        v = unit(v - t[i] * (v @ t[i]))
        a[i] = v
    b = np.cross(t, a)
    ang = np.linspace(0, 2 * math.pi, sides + 1)
    c, s = np.cos(ang), np.sin(ang)
    normal = a[:, None] * c[None, :, None] + b[:, None] * s[None, :, None]
    pos = points[:, None] + normal * radii[:, None, None]
    along = along0 + np.concatenate([[0], np.cumsum(np.linalg.norm(np.diff(points, axis=0), axis=1))])
    uv = np.stack(np.broadcast_arrays(np.linspace(0, 1, sides + 1)[None] + u0, along[:, None]), axis=-1)
    i, j = np.meshgrid(np.arange(n - 1), np.arange(sides), indexing='ij')
    k = (i * (sides + 1) + j).ravel()
    w = sides + 1
    tri = np.concatenate([np.column_stack([k, k + 1, k + w + 1]), np.column_stack([k, k + w + 1, k + w])])
    return pos.reshape(-1, 3), normal.reshape(-1, 3), uv.reshape(-1, 2), tri


def merge(parts):
    """Joins meshes given as dicts of arrays with `tri`."""
    parts = [p for p in parts if len(p['tri'])]
    keys = [k for k in parts[0] if k != 'tri']
    out = {k: np.concatenate([p[k] for p in parts]) for k in keys}
    base, tris = 0, []
    for p in parts:
        tris.append(p['tri'] + base)
        base += len(p[keys[0]])
    out['tri'] = np.concatenate(tris)
    return out
