"""One fitted lining for a transplanted cabin: side walls with an arm ledge, headliner with light coves, window
surrounds that return to the skin, floor cove, nose shroud ahead of the instrument panel and an aft bulkhead.

The cabin kit's lining (build_detailed_cabins.py) was cut from one generic box, so in the redrawn fuselages it left
slivers across the windows, rails hanging in front of them and bare shell between. This one is drawn from the
aircraft's own skin: every point is the skin's section moved inward, and the openings are the glazing's own fields.

Coordinates are the flight model's file units; every length named in SPEC is in metres. What moves with a door is
returned apart, to hang under the door's node.
"""
from __future__ import annotations

import numpy as np

VERSION = 'cabin_liner_20261229'
TONE = {                                                     # as shown on screen, 0..1 sRGB
    'upper': (.800, .790, .765), 'spine': (.850, .842, .820), 'lower': (.455, .465, .470), 'ledge': (.150, .158, .166),
    'carpet': (.205, .225, .240), 'seal': (.070, .073, .078), 'shroud': (.110, .114, .120), 'wall': (.690, .684, .666),
}


def linear(rgb):
    c = np.asarray(rgb, float)
    return np.where(c <= .04045, c / 12.92, ((c + .055) / 1.055) ** 2.4)


def above(q, out, y0):
    """A half section from height y0 up, its first point exactly there: cut at the next point, the wall's foot stood in steps."""
    keep = (q[:, 0] >= y0) & (q[:, 1] >= 0)
    first = int(np.argmax(keep))
    if first and q[first, 0] > q[first - 1, 0] and q[first - 1, 1] > 0:
        t = np.clip((y0 - q[first - 1, 0]) / (q[first, 0] - q[first - 1, 0]), 0, 1)
        if t < 1 - 1e-9:
            foot = [v[first - 1] + (v[first] - v[first - 1]) * t for v in (q, out)]
            return np.vstack((foot[0], q[keep])), np.vstack((foot[1], out[keep]))
    return q[keep], out[keep]


class Skin:
    """A fuselage as sections, from the module that draws it (Joby S4 and AMVLab: joby/amvlab_airframe_geometry)."""

    def __init__(self, section, skin_z, glass, door):
        self.section, self.skin_z, self.glass, self.door = section, skin_z, glass, door

    def upper(self, x, y0, d, count=241):
        """The half section from height y0 up to the roof's middle, moved inward by d: (count, 2) of (y, z), and normals."""
        yb, yt, hw, yw, n = (float(np.asarray(v).reshape(-1)[0]) for v in self.section(np.array([x])))
        a = np.linspace(-np.pi / 2, np.pi / 2, 1441)
        c, s = np.abs(np.cos(a)) ** (2 / n), np.sign(np.sin(a)) * np.abs(np.sin(a)) ** (2 / n)
        z, y = hw * c, yw + np.where(s >= 0, yt - yw, yw - yb) * s
        q = np.column_stack((y, z))
        q = q[np.concatenate(([True], np.linalg.norm(np.diff(q, axis=0), axis=1) > 1e-7))]
        t = np.gradient(q, axis=0); t /= np.linalg.norm(t, axis=1, keepdims=True)
        out = np.column_stack((-t[:, 1], t[:, 0]))           # going up the section from the keel, the skin is outboard
        q = q - out * d
        q, out = above(q, out, y0)
        if q[-1, 1] > 1e-6: q, out = np.vstack((q, [q[-1, 0], 0])), np.vstack((out, [1, 0]))
        return q, out


    def edge(self, p, n, m):
        """Points of the lining carried out to the skin, where an opening's return ends."""
        q = p.copy()
        for i in range(len(q)):
            x, y, z = q[i]
            yb, yt, hw, yw, e = (float(np.asarray(v).reshape(-1)[0]) for v in self.section(np.array([x])))
            half = yt - yw if y >= yw else yw - yb
            a, b = abs(z) / hw, abs(y - yw) / half
            reach = (a ** e + b ** e) ** (1 / e)
            g = (1 - .004 * m / hw) / max(reach, 1e-9)
            q[i] = (x, yw + (y - yw) * g, z * g)
        return q


class Hull(Skin):
    """A fuselage given as a closed surface round a middle (AirTaxi: blender/airtaxi_skin.py), its openings read off the
    glazing that the flight model carries, so the lining follows the panes as drawn."""

    def __init__(self, body, glass, door, pane):
        from blender import airtaxi_skin as G
        self.G, self.body, self.door, self.pane, self.table = G, body, door, pane, None
        self.rings = [(np.concatenate((r, r[:1])), self.flat(np.concatenate((r, r[:1])))) for r in glass]

    def inside(self, p):
        return np.linalg.norm(p - self.G.CENTRE, axis=-1) < np.linalg.norm(self.body.onto(p)[0] * [1, 1, 1] - self.G.CENTRE, axis=-1)

    def flat(self, p):
        x, y = self.G.chart(p)
        return np.column_stack((x * self.G.STRETCH, y))

    def out(self, start, way, far=2.6):
        """Where rays from inside the starboard half leave the skin: their lengths."""
        a, b = np.zeros(len(start)), np.full(len(start), far)
        for _ in range(26):
            t = (a + b) / 2; within = self.inside(start + way * t[:, None])
            a, b = np.where(within, t, a), np.where(within, b, t)
        return (a + b) / 2

    def skin_z(self, x, y):
        x, y = np.broadcast_arrays(np.asarray(x, float), np.asarray(y, float))
        (x0, x1, nx), (y0, y1, ny) = (-1.4, 2.9, 431), (.60, 2.05, 146)      # a table every 0.01 units, read between its points
        if self.table is None:
            X, Y = np.meshgrid(np.linspace(x0, x1, nx), np.linspace(y0, y1, ny), indexing='ij')
            p = np.column_stack((X.ravel(), Y.ravel(), np.zeros(X.size)))
            self.table = self.out(p, np.tile([0., 0., 1.], (len(p), 1))).reshape(X.shape)
        u, v = np.clip((x - x0) / (x1 - x0), 0, 1) * (nx - 1), np.clip((y - y0) / (y1 - y0), 0, 1) * (ny - 1)
        i, j = np.minimum(u.astype(int), nx - 2), np.minimum(v.astype(int), ny - 2); a, b, t = u - i, v - j, self.table
        return t[i, j] * (1 - a) * (1 - b) + t[i + 1, j] * a * (1 - b) + t[i, j + 1] * (1 - a) * b + t[i + 1, j + 1] * a * b

    def upper(self, x, y0, d, count=241):
        a = np.linspace(-np.pi / 2, np.pi / 2, 721)
        way = np.column_stack((a * 0, np.sin(a), np.cos(a)))
        mid = np.tile([x, self.G.CENTRE[1], 0.], (len(a), 1))
        p = mid + way * self.out(mid, way)[:, None]
        q = p[:, 1:]
        t = np.gradient(q, axis=0); t /= np.linalg.norm(t, axis=1, keepdims=True)
        out = np.column_stack((-t[:, 1], t[:, 0])) * -1
        out *= np.sign((out * (q - q.mean(0) * [1, 0])).sum(1, keepdims=True))
        q = q - out * d
        q, out = above(q, out, y0)
        if q[-1, 1] > 1e-6: q, out = np.vstack((q, [q[-1, 0], 0])), np.vstack((out, [1, 0]))
        return q, out

    def glass(self, p):
        """Distance to the nearest pane's rim along the skin, negative in the pane."""
        p = np.asarray(p, float) * [1, 1, 1]; p[:, 2] = np.abs(p[:, 2]); s = self.flat(p)
        best = np.full(len(p), 9.)
        for ring, flat in self.rings:
            a, b = ring[:-1], ring[1:]; d = b - a; far = np.full(len(p), 9.)
            for i in range(len(a)):
                t = np.clip(((p - a[i]) @ d[i]) / max(d[i] @ d[i], 1e-12), 0, 1)
                far = np.minimum(far, np.linalg.norm(p - a[i] - t[:, None] * d[i], axis=1))
            within = np.zeros(len(p), bool)
            for (x0, y0), (x1, y1) in zip(flat[:-1], flat[1:]):
                hit = (y0 > s[:, 1]) != (y1 > s[:, 1])
                within ^= hit & (s[:, 0] < x0 + (s[:, 1] - y0) * (x1 - x0) / (y1 - y0 if y1 != y0 else 1))
            best = np.minimum(best, np.where(within, -far, far))
        return best

    def edge(self, p, n, m):
        q = np.abs(p) * [1, 1, 1]; q[:, 0] = p[:, 0]
        s, out = self.body.onto(q)
        s = s - out * self.pane * m; s[:, 2] *= np.where(p[:, 2] < 0, -1, 1)
        return s


def bend(v0, v1, t):
    t = np.clip(t, 0, 1)
    return v0 + (v1 - v0) * t * t * (3 - 2 * t)


class Mesh:
    def __init__(self):
        self.p, self.n, self.c, self.f, self.count = [], [], [], [], 0

    def add(self, p, n, c, f):
        if not len(f): return
        self.p.append(np.asarray(p, float)); self.n.append(np.asarray(n, float)); self.c.append(np.asarray(c, float))
        self.f.append(np.asarray(f, np.int64) + self.count); self.count += len(p)

    def done(self):
        p, n, c, f = (np.concatenate(v) for v in (self.p, self.n, self.c, self.f))
        a, b, d = (p[f[:, i]] for i in range(3))
        f = f[np.linalg.norm(np.cross(b - a, d - a), axis=1) > 1e-9]
        used = np.unique(f); at = np.zeros(len(p), np.int64); at[used] = np.arange(len(used))
        return p[used], n[used], c[used], at[f]


def sheet(P, inside):
    """Points (rows, columns, 3) -> flat points, normals facing the point(s) `inside`, faces."""
    r, c = P.shape[:2]
    i = np.arange(r * c).reshape(r, c)
    q = np.stack([i[:-1, :-1], i[1:, :-1], i[1:, 1:], i[:-1, 1:]], -1).reshape(-1, 4)
    p = P.reshape(-1, 3)
    f = np.concatenate((q[:, [0, 1, 2]], q[:, [0, 2, 3]]))
    return face(p, f, inside)


def face(p, f, inside):
    a, b, c = (p[f[:, k]] for k in range(3))
    n = np.cross(b - a, c - a)
    to = (inside if callable(inside) else (lambda q: np.asarray(inside) - q))((a + b + c) / 3)
    turn = (n * to).sum(1) < 0
    f = f.copy(); f[turn] = f[turn][:, ::-1]; n[turn] *= -1
    v = np.zeros_like(p)
    for k in range(3): np.add.at(v, f[:, k], n)
    return p, v / np.maximum(np.linalg.norm(v, axis=1, keepdims=True), 1e-12), f


def clip(p, n, f, field):
    """What of a sheet has field > 0. Returns points, normals, faces and which points lie on the cut."""
    on = np.zeros(len(p), bool)
    value = np.where(np.abs(field) < 1e-9, 1e-9, field)
    P, N, V = list(p), list(n), {}
    out = []

    def cross(i, j):
        key = (min(i, j), max(i, j))
        if key not in V:
            t = value[key[0]] / (value[key[0]] - value[key[1]])
            P.append(p[key[0]] + (p[key[1]] - p[key[0]]) * t)
            m = n[key[0]] + (n[key[1]] - n[key[0]]) * t
            N.append(m / max(np.linalg.norm(m), 1e-12)); V[key] = len(P) - 1
        return V[key]
    keep = value[f] > 0
    whole = keep.all(1)
    for tri, k in zip(f[~whole & keep.any(1)], keep[~whole & keep.any(1)]):
        ring = []
        for a in range(3):
            i, j = tri[a], tri[(a + 1) % 3]
            if k[a]: ring.append(i)
            if k[a] != k[(a + 1) % 3]: ring.append(cross(i, j))
        out += [(ring[0], ring[a], ring[a + 1]) for a in range(1, len(ring) - 1)]
    P, N = np.array(P), np.array(N)
    on = np.zeros(len(P), bool); on[len(p):] = True
    return P, N, np.concatenate((f[whole], np.array(out, np.int64).reshape(-1, 3))), on


def refine(p, n, f, fields, least, slack, passes=5):
    """More points where an opening's edge bends: an edge of the sheet beside a field's zero is halved as long as the field at its
    middle is not what its ends say (`slack`), down to `least`. The corners of the windows and doors came out as three straight cuts."""
    at_points = [field(p, n) for field in fields]
    for _ in range(passes):
        e = np.unique(np.sort(np.concatenate((f[:, [0, 1]], f[:, [1, 2]], f[:, [2, 0]])), axis=1), axis=0)
        size = np.linalg.norm(p[e[:, 0]] - p[e[:, 1]], axis=1)
        q = (p[e[:, 0]] + p[e[:, 1]]) / 2
        r = n[e[:, 0]] + n[e[:, 1]]; r /= np.maximum(np.linalg.norm(r, axis=1, keepdims=True), 1e-12)
        split = np.zeros(len(e), bool)
        middles = []
        for field, value in zip(fields, at_points):
            ends, mid = value[e], np.zeros(len(e))
            near = (np.abs(ends).min(1) < size) & (size > least)
            if near.any(): mid[near] = field(q[near], r[near])
            split |= near & (np.abs(mid - ends.mean(1)) > slack)
            middles.append((near, mid))
        if not split.any(): break
        for i, (field, (near, mid)) in enumerate(zip(fields, middles)):
            rest = split & ~near
            if rest.any(): mid[rest] = field(q[rest], r[rest])
            at_points[i] = np.concatenate((at_points[i], mid[split]))
        at = {tuple(v): len(p) + i for i, v in enumerate(e[split].tolist())}
        p, n = np.concatenate((p, q[split])), np.concatenate((n, r[split]))
        out = []
        for t in f.tolist():
            m = [at.get((min(t[i], t[(i + 1) % 3]), max(t[i], t[(i + 1) % 3]))) for i in range(3)]
            count = sum(v is not None for v in m)
            if count == 0: out.append(t); continue
            if count == 3: out += [[t[0], m[0], m[2]], [m[0], t[1], m[1]], [m[2], m[1], t[2]], m]; continue
            i = next(i for i in range(3) if (m[i] is not None) and (count == 1 or m[(i + 1) % 3] is not None))
            a, b, c = t[i], t[(i + 1) % 3], t[(i + 2) % 3]
            if count == 1: out += [[a, m[i], c], [m[i], b, c]]
            else: out += [[m[i], b, m[(i + 1) % 3]], [a, m[i], m[(i + 1) % 3]], [a, m[(i + 1) % 3], c]]
        f = np.array(out, np.int64)
    return p, n, f


def cut_edges(f, on):
    """Directed edges of the cut: both ends on it, used by one face."""
    e = np.concatenate((f[:, [0, 1]], f[:, [1, 2]], f[:, [2, 0]]))
    e = e[on[e].all(1)]
    key = np.sort(e, axis=1)
    _, first, times = np.unique(key, axis=0, return_index=True, return_counts=True)
    return e[first[times == 1]]


def fit(skin, spec, k):
    """{'cabin'|'left'|'right': {'liner'|'light': (points, normals, colours, faces)}}; `right` is starboard (+z)."""
    m = 1 / k                                               # file units to a metre
    d, floor, x0, x1 = spec['inset'] * m, spec['floor'], spec['aft'], spec['front']
    X = np.linspace(x0, x1, int(round((x1 - x0) * k / spec.get('step', .05))) + 1)
    centre = lambda q: np.column_stack((q[:, 0] * 0, spec['middle'] - q[:, 1], -q[:, 2]))
    ledge = lambda x: float(np.interp(x, *zip(*spec['ledge'])))
    depth = lambda x: float(np.interp(x, *zip(*spec['ledge_depth']))) * m
    lap = spec.get('lap', .006) * m
    door = skin.door
    out = {key: {'liner': Mesh(), 'light': Mesh()} for key in ('cabin', 'left', 'right', 'floor')}

    def wall(x, y): return float(np.asarray(skin.skin_z(np.array([x]), np.array([y]))).reshape(-1)[0])

    # rows of the lower wall: (tone, [(height, inset)]) from the carpet's edge up to the ledge's root
    def lower(x):
        yl, L, f = ledge(x), depth(x), floor
        up = lambda t: f + .045 * m + (yl - .118 * m - f - .045 * m) * t
        return [('carpet', [(f + .0015 * m, None), (f + .0015 * m, d + .070 * m), (f + .006 * m, d + .042 * m), (f + .022 * m, d + .014 * m), (f + .045 * m, d)]),
                ('lower', [(up(t), d) for t in (0, .33, .67, 1)] + [(yl - .114 * m, d - .003 * m), (yl - .110 * m, d - .003 * m), (yl - .106 * m, d), (yl - .062 * m, d)]),
                ('ledge', [(yl - .062 * m, d), (yl - .050 * m, d + L * .55), (yl - .036 * m, d + L * .93), (yl - .026 * m, d + L), (yl - .010 * m, d + L),
                           (yl - .003 * m, d + L * .95), (yl, d + L * .80), (yl + .001 * m, d + L * .30), (yl + .006 * m, d), (yl + .016 * m, d)])]
    # rows of the upper wall: distance along the section from the roof's middle, and drop below the lining
    crown = [('spine', [(0, .014), (.07, .014), (.135, .014), (.146, .012), (.150, .006), (.150, -.004)]),
             ('light', [(.150, -.004), (.172, -.004)]), ('upper', [(.172, -.004), (.172, .0), (.186, .0)])]

    bands = {}
    for sign in (1, -1):
        columns = {}
        for x in X:
            for tone, rows in lower(x):
                columns.setdefault(tone, []).append([(x, y, sign * (spec['carpet'] if i is None else wall(x, y) - i)) for y, i in rows])
            q, nq = skin.upper(x, ledge(x) + .016 * m, d)
            q, nq = q[::-1], nq[::-1]                       # from the roof's middle down to the ledge
            s = np.concatenate(([0], np.cumsum(np.linalg.norm(np.diff(q, axis=0), axis=1))))
            def at(dist, drop):
                y, z = np.interp(dist, s, q[:, 0]), np.interp(dist, s, q[:, 1])
                o = np.array([np.interp(dist, s, nq[:, 0]), np.interp(dist, s, nq[:, 1])]); o /= np.linalg.norm(o)
                y, z = y - o[0] * drop, max(0., z - o[1] * drop)
                for box in spec.get('wing_box', ()):        # the wing runs through the roof here: the headliner passes under it
                    along = float(np.interp(x, box['x'], (0, 1, 1, 0)))
                    if box.get('smooth'): along = along * along * (3 - 2 * along)
                    y -= box['drop'] * m * along * float(np.interp(z, box['z'], box.get('across', (0, 1, 1, 0))))
                return (x, y, sign * z)
            for tone, rows in crown:
                level = float(np.clip((spec['roof_front'] - x) / (.12 * m), 0, 1))    # the raised middle ends flush before the canopy
                columns.setdefault('c' + tone, []).append([at(a * m, b * m * level) for a, b in rows])
            a0 = .186 * m
            columns.setdefault('wall', []).append([at(a0 + (s[-1] - a0) * t, 0) for t in np.linspace(0, 1, spec.get('rows', 22))])
        for tone, c in columns.items(): bands[tone, sign] = np.array(c)
    names = {'carpet': 'carpet', 'lower': 'lower', 'ledge': 'ledge', 'cspine': 'spine', 'clight': 'light', 'cupper': 'upper', 'wall': 'upper'}

    def shade(tone, p):
        rise = np.clip((p[:, 1] - floor) * k / .85, 0, 1)
        return linear(TONE[tone])[None] * (.60 + .40 * rise)[:, None]

    # where the edge of an opening meets the frame on the skin; square: a hatch's edge goes in square to the skin
    on_skin = lambda p, n: skin.edge(p - n * d if spec.get('square') else p, n, m)

    def place(target, tone, sign, p, n, f, on, seal=True, window=None):
        kind = 'light' if tone == 'light' else 'liner'
        target[kind].add(p, n, np.ones_like(p) if kind == 'light' else shade(tone, p), f)
        e = cut_edges(f, on)
        if not seal or not len(e): return
        ids, at = np.unique(e, return_inverse=True); at = at.reshape(e.shape)
        a = p[ids]; b = on_skin(a, n[ids])
        lip = a + (b - a) * min(1., .010 * m / max(np.median(np.linalg.norm(b - a, axis=1)), 1e-9))
        rest = tone if tone != 'light' else 'upper'
        for first, last, colour in ((a, lip, 'seal'), (lip, b, rest)):
            P = np.concatenate((first, last)); L = len(ids)
            F = np.concatenate((np.column_stack((at[:, 0], at[:, 1], at[:, 1] + L)), np.column_stack((at[:, 0], at[:, 1] + L, at[:, 0] + L))))
            # a return faces the opening: away from the lining it belongs to
            tri = {tuple(sorted(x)): None for x in e.tolist()}
            opp = {}
            for t in f:
                for i in range(3):
                    key = tuple(sorted((t[i], t[(i + 1) % 3])))
                    if key in tri: opp[key] = t[(i + 2) % 3]
            away = np.array([(p[i] + p[j]) / 2 - p[opp[tuple(sorted((i, j)))]] for i, j in e.tolist()])
            away = np.concatenate((away, away))
            tint = shade(colour, P)
            if window is not None:                           # a window's black surround is its frame: no second black line on the
                tint = shade('seal', P)                      # lining; the seam round a door is dark all the way in
                bare = np.tile(window(a, n[ids]), 2); tint[bare] = shade(rest, P)[bare]
            target['liner'].add(*_faced(P, F, away, tint))

    for (tone, sign), P in bands.items():
        side = 'right' if sign > 0 else 'left'
        p, n, f = sheet(P, centre)
        if tone == 'cspine':                                 # the raised middle's edge faces the light beside it
            edge = f.min(axis=1) % P.shape[1] == P.shape[1] - 2
            f[edge] = f[edge][:, ::-1]
        def pane(p, n, tone=tone):
            v = np.asarray(skin.glass(on_skin(p, n))) - lap
            if tone in ('carpet', 'lower', 'ledge'): v = np.maximum(v, np.interp(p[:, 0], X, [ledge(x) for x in X]) - p[:, 1] + .017 * m)
            return v
        edge_of_door = lambda p, n: np.asarray(door(on_skin(p, n) if spec.get('square') else p, sign))      # negative on the door
        window = None
        if spec.get('trim') == 'light':
            window = lambda p, n: np.abs(pane(p, n)) < .002 * m
        p, n, f = refine(p, n, f, [pane] + ([edge_of_door] if door is not None else []), *(v * m for v in spec.get('fine', (.009, .0006))))
        glass = pane(p, n)
        w = names[tone]
        if w == 'light':                                     # the light coves stop short of the canopy and the bulkhead
            q, r, g, _ = clip(p, n, f, np.minimum(spec['roof_front'] - .10 * m - p[:, 0], p[:, 0] - x0 - .12 * m))
            place(out['cabin'], w, sign, q, r, g, np.zeros(len(q), bool), seal=False)
            q, r, g, _ = clip(p, n, f, np.maximum(p[:, 0] - spec['roof_front'] + .10 * m, x0 + .12 * m - p[:, 0]))
            on = np.zeros(len(q), bool)
            q, r, g, on = clip(q, r, g, np.asarray(skin.glass(on_skin(q, r))) - lap); place(out['cabin'], 'upper', sign, q, r, g, on, window=window); continue
        if door is None or tone == 'carpet' and not spec.get('square'):
            q, r, g, on = clip(p, n, f, glass); place(out['cabin'], w, sign, q, r, g, on, window=window); continue
        gap = .004 * m
        for target, way in ((out['cabin'], 1), (out[side], -1)):
            if spec.get('apart'):                            # one cut after the other: a strip narrower than the rows stays straight
                q, r, g, first = clip(p, n, f, glass)
                q, r, g, on = clip(q, r, g, way * edge_of_door(q, r) - gap); on[:len(first)] |= first
            else:
                q, r, g, on = clip(p, n, f, np.minimum(glass, way * edge_of_door(p, n) - gap))
            place(target, w, sign, q, r, g, on, window=window)

    # nose shroud: closes the space round and ahead of the instrument panel, down to the floor. At the panel it is as
    # high as the panel's brow; beside it, and toward the nose, it falls to the foot of the glazing.
    s, o, clear = spec['shroud'], np.asarray(spec['origin'], float), spec.get('skin_gap', .004) * m
    deck = [(s['x'], s['y'])] + [tuple(v) for v in s['fall']]
    across = np.concatenate((np.linspace(-1, -.4, 13), np.linspace(-.35, .35, 7), np.linspace(.4, 1, 13)))
    def height(xm, ym, t):
        x = o[0] + xm * m; low = ledge(x) - .012 * m
        z = t * (wall(x, low) - clear)
        half = min(s['half'], wall(x, low) * k - .10) if s.get('hug') else s['half']     # hug: down at the wall in a narrow nose too
        side = np.clip((abs(z - o[2]) * k - half) / .10, 0, 1)
        y = max(low, bend(o[1] + ym * m, low, side))
        return x, y, np.sign(z) * min(abs(z), wall(x, y) - clear)
    top = np.array([[height(x, y, t) for t in across] for x, y in deck])
    p, n, f = sheet(top, lambda q: np.tile([-.35, 1., 0.], (len(q), 1)))
    out['cabin']['liner'].add(p, n, shade('shroud', p), f)
    base = floor + .0015 * m
    rows = [[(x, base + (y - base) * t, np.sign(z) * min(abs(z), wall(x, base + (y - base) * t) - clear)) for x, y, z in top[0]]
            for t in np.linspace(0, 1, 10)]
    p, n, f = sheet(np.array(rows), lambda q: np.tile([-1., 0., 0.], (len(q), 1)))
    out['cabin']['liner'].add(p, n, shade('shroud', p), f)
    if spec.get('chin'): out['cabin']['liner'].add(p + [.004 * m, 0, 0], -n, shade('shroud', p), f[:, ::-1])   # seen through the chin panes

    # the floor between the two coves, from the bulkhead to the firewall under the panel
    ends = np.array([x0, *np.arange(np.ceil(x0 / .1) * .1, o[0], .1), o[0] + (s['x'] + .02) * m])
    p, n, f = sheet(np.array([[(x, base, z) for z in np.linspace(-spec['carpet'], spec['carpet'], 9)] for x in ends]), lambda q: np.tile([0., 1., 0.], (len(q), 1)))
    out['floor']['liner'].add(p, n, np.ones_like(p), f)

    # aft bulkhead: the lining's own end section, with a shallow sunk panel
    ring = []
    ring += [tuple(v) for v in bands['lower', 1][0]] + [tuple(bands['ledge', 1][0][i]) for i in (0, -1)]     # straight on behind the ledge
    ring += [tuple(v) for v in bands['wall', 1][0][::-1]] + [tuple(v) for v in bands['cspine', 1][0][::-1]]
    foot = min(ring[0][2], wall(x0, floor + .0015 * m) - spec['skin_gap'] * m) if 'skin_gap' in spec else ring[0][2]
    ring = np.array([(x0, floor + .0015 * m, min(foot, spec.get('foot', foot)))] + ring)
    ring = np.concatenate((ring, ring[::-1] * [1, 1, -1], ring[:1]))         # closed along the floor
    mid = np.array([x0, (ring[:, 1].min() + ring[:, 1].max()) / 2, 0])
    loops = [(1.0, 0), (.90, 0), (.885, -.010 * m), (.0, -.010 * m)]
    rows = [mid + (ring - mid) * g + [t, 0, 0] for g, t in loops]
    for a, b, tone in ((0, 2, 'upper'), (1, 3, 'wall'), (2, 4, 'wall')):
        p, n, f = sheet(np.array(rows[a:b]), lambda q: np.tile([1., 0., 0.], (len(q), 1)))
        out['cabin']['liner'].add(p, n, shade(tone, p), f)
    return {key: {kind: v.done() for kind, v in g.items() if v.count} for key, g in out.items()}


def _faced(p, f, away, colours):
    a, b, c = (p[f[:, i]] for i in range(3))
    n = np.cross(b - a, c - a)
    turn = (n * away).sum(1) < 0
    f = f.copy(); f[turn] = f[turn][:, ::-1]; n[turn] *= -1
    v = np.zeros_like(p)
    for i in range(3): np.add.at(v, f[:, i], n)
    return p, v / np.maximum(np.linalg.norm(v, axis=1, keepdims=True), 1e-12), colours, f


def columns(part, k, tile=.12, matrix=None):
    """A part as the columns cockpit_module.add writes, box-mapped so the leather grain keeps one size."""
    from cockpit_module import tangents
    p, n, c, f = part
    axis = np.argmax(np.abs(n), axis=1)
    uv = np.where((axis == 0)[:, None], p[:, [2, 1]], np.where((axis == 1)[:, None], p[:, [0, 2]], p[:, [0, 1]])) * k / tile
    t = tangents(p, n, uv, f)
    if matrix is not None:
        inv = np.linalg.inv(matrix)
        p = p @ inv[:3, :3].T + inv[:3, 3]
        for v in (n, t): v[:, :3] = v[:, :3] @ inv[:3, :3].T; v[:, :3] /= np.linalg.norm(v[:, :3], axis=1, keepdims=True)
    return dict(POSITION=p.astype(np.float32), NORMAL=n.astype(np.float32), TANGENT=t, TEXCOORD_0=uv.astype(np.float32),
                COLOR_0=np.uint8(np.rint(255 * np.clip(np.c_[c, np.ones(len(p))], 0, 1))), faces=f)


def joby():
    import joby_airframe_geometry as G
    return Skin(G.fuselage_section, G.skin_z, G.glass_field, lambda p, side: G.door_field(p, side))


def amvlab():
    import amvlab_airframe_geometry as G
    def glass(p):
        f = np.minimum(G.screen_glass_field(p), G.window_fields(p)[1])
        return np.minimum(f, G._rounded_box(p[:, 0], p[:, 1], G.DOOR_WINDOW, .055) + G.FRAME)
    return Skin(G.section, G.skin_z, glass, lambda p, side: G.door_field(p, side))


def airtaxi(doc, blob):
    from blender import airtaxi_skin as G
    from glb_scene import accessor, world_matrices
    world, soup = world_matrices(doc), []
    for i, node in enumerate(doc['nodes']):                  # the starboard panes, body and door
        if i not in world or 'mesh' not in node or node['name'] not in ('AeroDTExport_00_Frame', 'AirTaxi_entry_panel_left'): continue
        for prim in doc['meshes'][node['mesh']]['primitives']:
            if doc['materials'][prim['material']]['name'] != 'AirTaxi_Glass': continue
            p = accessor(doc, blob, prim['attributes']['POSITION']).astype(float) @ world[i][:3, :3].T + world[i][:3, 3]
            t = p[accessor(doc, blob, prim['indices']).astype(int).reshape(-1, 3)]
            soup.append(t[t[:, :, 2].mean(1) > 0])
    soup = np.concatenate(soup)
    body = G.Body()
    q, f = np.unique(np.round(soup.reshape(-1, 3), 4), axis=0, return_inverse=True); f = f.reshape(-1, 3)
    e = np.concatenate((f[:, [0, 1]], f[:, [1, 2]], f[:, [2, 0]]))
    _, first, times = np.unique(np.sort(e, axis=1), axis=0, return_index=True, return_counts=True)
    step, rings = {}, []
    for a, b in e[np.sort(first[times == 1])].tolist(): step.setdefault(a, []).append(b)
    while step:
        a = next(iter(step)); ring = [a]
        while ring[-1] in step:
            b = step[ring[-1]].pop()
            if not step[ring[-1]]: del step[ring[-1]]
            if b == a: break
            ring.append(b)
        r = q[ring]
        if len(ring) > 5 and np.ptp(r, axis=0).max() > .15: rings.append(r)
    def door(p, side):
        a, b = np.abs(p[:, 0] + .05) - .40 + .07, np.abs(p[:, 1] - 1.375) - .645 + .07
        field = np.minimum(np.maximum(a, b), 0) + np.hypot(np.maximum(a, 0), np.maximum(b, 0)) - .07
        return np.where(p[:, 2] * side > .3, field, np.maximum(field, .5))
    return Hull(body, rings, door, .0125)
