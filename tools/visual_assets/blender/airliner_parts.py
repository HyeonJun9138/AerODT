"""The library's five airliners and their shared parts kit: fuselage, wing, tail, engine, fairings, lamps and antennas.

    blender -b -t 1 --factory-startup --python-exit-code 1 -P airliner_parts.py -- <asset id> <near|far> <out folder>

Dimensions, lines, feature positions and the atlas come from ../airliner_types.py; airliner_textures.py paints the same atlas.
Writes <out>/<asset>_<lod>.glb (parts in the file frame, one node per finish) and the baked occlusion of each picture.
`near` cuts every cabin window, door pane and cockpit pane into the skin mesh; `far` is one material for the live map.
"""
import math, os, sys
from collections import defaultdict
sys.path[:0] = [os.path.dirname(os.path.abspath(__file__)), os.path.dirname(os.path.dirname(os.path.abspath(__file__)))]
import bpy
import numpy as np
from mathutils.geometry import delaunay_2d_cdt
from aero_kit import reset, link, export, use_gpu
from airliner_types import Airliner, Atlas, Surface, smooth, swept

PLAIN = {'metal': 'metal', 'hot': 'metal', 'blade': 'metal', 'dark': 'dark', 'black': 'dark', 'glass': 'glass'}


def unit(v):
    return v / np.maximum(np.linalg.norm(v, axis=-1, keepdims=True), 1e-12)


class Skin:
    """Surfaces with their own normals and atlas positions, gathered by finish."""

    def __init__(self, atlas, near):
        self.atlas, self.near, self.parts = atlas, near, defaultdict(list)

    def put(self, p, n, uv, tri, finish, tex=None, mirror=True, bake=True, shade=1.0):
        """p, n (k,3) design frame; tri (m,3). finish 'skin' uses the picture `tex`; any other a plain finish or a swatch.
        shade: how much light reaches each point, written to the vertex colour (the depth of inlets and nozzles)."""
        p, n = np.asarray(p, float), unit(np.asarray(n, float))
        shade = np.broadcast_to(np.asarray(shade, float).reshape(-1) if np.ndim(shade) else shade, (len(p),))
        a, b, c = (p[tri[:, k]] for k in range(3))
        g = np.cross(b - a, c - a)
        keep = np.linalg.norm(g, axis=1) > 2e-9
        tri, g = tri[keep], g[keep]
        turn = np.sum(g * n[tri].sum(1), 1) < 0
        tri = np.where(turn[:, None], tri[:, ::-1], tri)
        if finish != 'skin':
            bake = False
            if self.near and finish in PLAIN:
                key, uv = PLAIN[finish], np.zeros((len(p), 2))
            else:
                key, uv = self.atlas.swatch_uv(finish, (len(p),))
        else:
            key = tex
        self.parts[key].append((p, n, np.array(uv, float), tri, bake, shade))
        if mirror:
            self.parts[key].append((p * (1, -1, 1), n * (1, -1, 1), np.array(uv, float), tri[:, ::-1], False, shade))

    def grid(self, p, finish, uv=None, tex=None, out='axis', normals=None, close=False, **k):
        """p (rows, cols, 3). out: 'axis' away from each row's centre, 'bore' towards it, or a direction."""
        p = np.asarray(p, float)
        r, c = p.shape[:2]
        n = normals
        if n is None:
            du = np.gradient(p, axis=0)
            if close:
                w = np.concatenate([p[:, -2:-1], p, p[:, 1:2]], 1)
                dv = (w[:, 2:] - w[:, :-2]) / 2
            else:
                dv = np.gradient(p, axis=1)
            n = np.cross(du, dv)
            bad = np.linalg.norm(n, axis=-1) < 1e-10
            n = unit(n)
            if bad.any():                                   # a row drawn to a point takes its neighbours' mean
                for i, j in zip(*np.nonzero(bad)):
                    near = [n[a] for a in (max(i - 1, 0), min(i + 1, r - 1)) if not bad[a].all()]
                    n[i, j] = unit(sum(m.mean(0) for m in near)) if near else 0
        if isinstance(out, str):
            ref = p.mean(1, keepdims=True)
            s = np.sum(n * (p - ref)) * (1 if out == 'axis' else -1)
        else:
            s = np.sum(n @ np.asarray(out, float))
        n = n if s >= 0 else -n
        i, j = np.meshgrid(np.arange(r - 1), np.arange(c - 1), indexing='ij')
        a = (i * c + j).ravel()
        tri = np.concatenate([np.stack([a, a + 1, a + c + 1], 1), np.stack([a, a + c + 1, a + c], 1)])
        if np.ndim(k.get('shade', 1)):
            k['shade'] = np.broadcast_to(k['shade'], (r, c))
        self.put(p.reshape(-1, 3), n.reshape(-1, 3), None if uv is None else np.asarray(uv).reshape(-1, 2), tri, finish, tex, **k)
        return n

    def chart(self, p, name, a, b, **k):
        tex, uv = self.atlas.uv(name, a, b)
        return self.grid(p, 'skin', uv, tex, **k)

    def turned(self, profile, finish, at=(0, 0, 0), seg=24, out='axis', shape=None, **k):
        """profile (x aft, radius) about the s axis."""
        a = np.linspace(0, 2 * math.pi, seg + 1)
        x, r = (np.array(v, float)[:, None] for v in zip(*profile))
        p = np.stack(np.broadcast_arrays(x, r * np.sin(a), r * np.cos(a)), -1)
        if shape:
            p = shape(p)
        return self.grid(p + np.asarray(at), finish, out=out, close=True, **k)

    def disc(self, x, r0, r1, finish, at, seg, facing, shape=None, **k):
        a = np.linspace(0, 2 * math.pi, seg + 1)
        r = np.array([[r0], [r1]])
        p = np.stack(np.broadcast_arrays(np.full((2, 1), float(x)), r * np.sin(a), r * np.cos(a)), -1)
        if shape:
            p = shape(p)
        self.grid(p + np.asarray(at), finish, out=(facing, 0, 0), normals=np.broadcast_to(np.array([facing, 0., 0.]), p.shape), **k)

    def bubble(self, centre, size, finish, seg=8, rows=5, **k):
        """An ellipsoid, half sunk in the skin: lamps and beacons."""
        t, a = np.linspace(0, math.pi, rows)[:, None], np.linspace(0, 2 * math.pi, seg + 1)
        u = np.stack(np.broadcast_arrays(np.cos(t), np.sin(t) * np.sin(a), np.sin(t) * np.cos(a)), -1)
        size = np.asarray(size, float)
        self.grid(np.asarray(centre) + u * size, finish, normals=unit(u / size), out='axis', **k)

    def rod(self, a, b, r, finish, seg=4, **k):
        a, b = np.asarray(a, float), np.asarray(b, float)
        w = unit(b - a)
        u = unit(np.cross(w, (0, 0, 1) if abs(w[2]) < .9 else (1, 0, 0)))
        v = np.cross(w, u)
        t = np.linspace(0, 2 * math.pi, seg + 1)
        ring = np.cos(t)[:, None] * u + np.sin(t)[:, None] * v
        r = r if isinstance(r, tuple) else (r, r)
        self.grid(np.stack([a + ring * r[0], b + ring * r[1], b + ring * 0]), finish,
                  normals=np.stack([ring, ring, np.broadcast_to(w, ring.shape)]), out='axis', **k)

    def plate(self, at, along, up, across, chord, tip, height, sweep, thick, finish='white', **k):
        """A swept blade standing on the skin: aerials, strakes."""
        at, along, up, across = (np.asarray(v, float) for v in (at, along, up, across))
        x = np.array([0, .25, 1, .25, 0])
        y = np.array([0, .5, 0, -.5, 0]) * thick
        rows = [at + along * (sweep * h + (x * (chord + (tip - chord) * h))[:, None]) + across * (y * (1 - .4 * h))[:, None] + up * (h * height)
                for h in (0, .9, 1)]
        rows[2] = rows[1].mean(0) + (rows[1] - rows[1].mean(0)) * .6 + up * height * .1
        self.grid(np.stack(rows + [np.broadcast_to(rows[2].mean(0), rows[2].shape)]), finish, **k)


# ---------------------------------------------------------------- fuselage

def body_normals(body, s, t):
    ds, dt = 1e-3, 1e-4
    a, b = np.maximum(s - ds, 0), np.minimum(s + ds, body.length)
    n = np.cross(body.point(s, t + dt) - body.point(s, t - dt), body.point(b, t) - body.point(a, t))
    small = np.linalg.norm(n, axis=-1) < 1e-13
    n = np.where(small[..., None], (-1., 0, 0), unit(n))
    out = np.stack([np.zeros_like(s), np.sin(math.pi * t), np.cos(math.pi * t)], -1)
    return np.where(np.sum(n * out, -1, keepdims=True) < -1e-6, -n, n)


def stations(plane, near):
    b = plane.body
    end = b.length - .10
    if near:
        nose = b.nose_s * (np.arange(27) / 26) ** 2
        mid = np.linspace(b.nose_s, b.tail_s, int((b.tail_s - b.nose_s) / 1.6) + 1)[1:]
        tail = b.tail_s + (end - b.tail_s) * np.linspace(0, 1, 21)[1:]
    else:
        nose = b.nose_s * (np.arange(16) / 15) ** 1.9
        mid = np.array([b.tail_s])
        tail = b.tail_s + (end - b.tail_s) * np.linspace(0, 1, 11)[1:]
    return np.r_[nose, mid, tail]


def fuselage(sk, plane):
    b, near, girth = plane.body, sk.near, math.pi * plane.body.W
    ss, nt = stations(plane, near), 36 if near else 18
    tt = np.linspace(0, 1, nt + 1)
    for tex, s0, s1, _, _ in sk.atlas.rows:
        s1_ = min(s1, ss[-1])
        row = np.unique(np.r_[s0, ss[(ss > s0 + (.12 if s0 else 0)) & (ss < s1_ - .12)], s1_])
        if not near:
            s, t = np.meshgrid(row, tt, indexing='ij')
            _, uv = sk.atlas.uv('body', s, t, s0)
            sk.grid(b.point(s, t), 'skin', uv, tex, normals=body_normals(b, s, t), out='axis')
            continue
        loops = [('glass', plane.loop(*w)) for w in plane.windows() if s0 < w[0] < s1_]
        if s0 == 0:
            for finish, grow in (('black', None), ('dark', .012), ('glass', 0)):        # a black surround on the A350, a dark seal round each pane
                for c in plane.d['cockpit'] if grow is not None else [0] * bool(plane.d.get('mask')):
                    p = plane.surround() if grow is None else plane.pane(c, None, grow)
                    q = [p[0]]
                    for a, d in zip(p, np.roll(p, -1, 0)):      # no edge longer than 0.11 m, so that it follows the skin
                        k = max(1, math.ceil(np.linalg.norm((d - a) * (1, girth)) / .11))
                        q += [a + (d - a) * i / k for i in range(1, k + 1)]
                    loops.append((finish, np.array(q[:-1])))
        s, t = (v.ravel() for v in np.meshgrid(row, tt, indexing='ij'))
        lat, edge = np.stack([s, t], 1), (s == row[0]) | (s == row[-1]) | (t == 0) | (t == 1)
        if s0 == 0:                                             # finer points where the panes are
            c = np.concatenate([l for f, l in loops if len(l) > 16])
            g = np.stack([v.ravel() for v in np.meshgrid(np.arange(c[:, 0].min() - .2, c[:, 0].max() + .2, .14),
                                                         np.arange(.02, c[:, 1].max() + .03, .13 / girth), indexing='ij')], 1)
            lat, edge = np.concatenate([lat, g]), np.r_[edge, np.zeros(len(g), bool)]
        flat = lat * (1, girth)
        ok = np.ones(len(flat), bool)
        for f, l in loops:
            m = l * (1, girth)
            reach = np.flatnonzero((np.abs(flat[:, 0] - m[:, 0].mean()) < np.ptp(m[:, 0]) / 2 + .1) & ~edge)
            if len(reach):
                d = segment_distance(flat[reach], m)
                small = np.ptp(m[:, 0]) < .45 and len(m) < 16
                ok[reach[(d < .035) | (small & inside(flat[reach], m))]] = False
        flat, edge = flat[ok], edge[ok]
        vert, faces = [tuple(v) for v in flat], []
        for f, l in loops:
            faces.append(list(range(len(vert), len(vert) + len(l))))
            vert += [tuple(v) for v in l * (1, girth)]
        side = []
        for axis, value in ((0, flat[:, 0].min()), (0, flat[:, 0].max()), (1, 0.0), (1, girth)):
            on = np.flatnonzero(edge & (np.abs(flat[:, axis] - value) < 1e-9))
            on = on[np.argsort(flat[on, 1 - axis])]
            side += [(int(i), int(j)) for i, j in zip(on[:-1], on[1:])]
        v, _, tri, _, _, of = delaunay_2d_cdt(vert, side, faces, 0, 1e-7, True)
        v, tri = np.array([tuple(q) for q in v]) / (1, girth), np.array(tri)
        first = [f for f, _ in loops]
        kind = np.array(['skin' if not o else 'glass' if any(first[k] == 'glass' for k in o) else 'dark' if any(first[k] == 'dark' for k in o) else 'black'
                         for o in of])
        v[:, 1] = np.clip(v[:, 1], 0, 1)
        p, n = b.point(v[:, 0], v[:, 1]), body_normals(b, v[:, 0], v[:, 1])
        _, uv = sk.atlas.uv('body', np.clip(v[:, 0], s0, s1), v[:, 1], s0)
        for finish in ('skin', 'glass', 'dark', 'black'):
            mask = kind == finish
            if not mask.any():
                continue
            used, idx = np.unique(tri[mask], return_inverse=True)
            sk.put(p[used], n[used], uv[used], idx.reshape(-1, 3), finish, tex)
    # auxiliary power unit outlet: a metal ring that takes over the cone's own section at its flat end, a dark bore inside it
    end, cut = b.length, float(ss[-1])
    zc, up, dn, hw = (float(v) for v in b.frame(cut))
    half = b.point(np.full(19 if near else 8, cut), np.linspace(0, 1, 19 if near else 8))
    loop = np.concatenate([half, half[-2::-1] * (1, -1, 1)])

    def ring(x, inset):
        """The section moved to x and drawn in by the same width all round."""
        y, z = loop[:, 1], loop[:, 2] - zc
        return np.column_stack([np.full(len(loop), x), y * (1 - inset / hw), zc + z * (1 - inset / np.where(z > 0, up, dn))])
    rows = lambda *v: np.stack([ring(*q) for q in v])
    sk.grid(rows((cut - .03, .006), (cut, .004), (end - .018, .012), (end - .004, .018), (end, .028)), 'hot', close=True, mirror=False)
    sk.grid(rows((end, .028), (end - .05, .036), (end - .5, .040)), 'black', out='bore', close=True, mirror=False)
    plug = rows((end - .5, .040), (end - .5, .040))
    plug[1] = (end - .5, 0, zc)
    sk.grid(plug, 'black', out=(1, 0, 0), normals=np.broadcast_to(np.array([1., 0, 0]), plug.shape), mirror=False)


def segment_distance(p, loop):
    a, b = loop, np.roll(loop, -1, 0)
    d = b - a
    t = np.clip(np.einsum('ijk,jk->ij', p[:, None] - a, d) / np.maximum(np.sum(d * d, 1), 1e-12), 0, 1)
    return np.linalg.norm(p[:, None] - (a + t[..., None] * d), axis=-1).min(1)


def inside(p, loop):
    a, b = loop, np.roll(loop, -1, 0)
    cross = (a[:, 1] > p[:, 1:2]) != (b[:, 1] > p[:, 1:2])
    with np.errstate(divide='ignore', invalid='ignore'):
        x = (b[:, 0] - a[:, 0]) * (p[:, 1:2] - a[:, 1]) / (b[:, 1] - a[:, 1]) + a[:, 0]
    return (np.sum(cross & (p[:, :1] < x), 1) % 2).astype(bool)


def belly(sk, plane):
    f = plane.fairing
    n, m = (40, 26) if sk.near else (17, 12)
    s, t = np.meshgrid(f.s0 + (f.s1 - f.s0) * np.linspace(0, 1, n), np.linspace(.14, 1, m), indexing='ij')
    sk.chart(f.point(s, t), 'BF', s, t, out=(0, .7, -1))


# ---------------------------------------------------------------- lifting surfaces

def spans(sf, near, main, tip, cap, breaks=()):
    l = np.r_[np.linspace(0, sf.main, main), breaks]
    if sf.length > sf.main:
        e = np.linspace(0, 1, tip + 1)[1:]
        l = np.r_[l, sf.main + (sf.length - sf.main) * (np.sin(e * math.pi / 2) if sf.corner else e)]
    e = sf.tip_e()
    return np.r_[np.unique(np.round(l, 5)), sf.length + e * np.sin(np.linspace(0, math.pi / 2, cap + 1)[1:])]


def chordwise(k):
    x = (1 - np.cos(np.linspace(0, math.pi * .93, k))) / (1 - math.cos(math.pi * .93))
    return x ** 1.12


def ring_points(sf, l, x):
    up = sf.at(l[:, None], x[::-1][None], 1)
    dn = sf.at(l[:, None], x[None], -1)
    return np.concatenate([up, dn[:, 1:]], 1)


def lifting(sk, sf, charts, l, x, first=0, mirror=True, bake=(True, True)):
    """Upper and lower skins of a surface with one set of normals round the leading edge, and its blunt trailing edge."""
    k = len(x)
    p = ring_points(sf, l, x)
    du, dv = np.gradient(p, axis=0), np.gradient(p, axis=1)
    if sf.tip_e() and len(l) > 2:
        du[-1] = du[-2]
    n = unit(np.cross(du, dv))
    ref = p.mean(1, keepdims=True)
    if np.sum(n * (p - ref)) < 0:
        n = -n
    a = np.broadcast_to(l[:, None], (len(l), k))
    for q, m, c, name, b in ((p[:, :k], n[:, :k], x[::-1], charts[0], bake[0]), (p[:, k - 1:], n[:, k - 1:], x, charts[1], bake[1])):
        if name == 'grey':
            tex, uv = sk.atlas.swatch_uv(name, a.shape)
        elif name == 'FN':
            tex, uv = sk.atlas.uv('FN', q[..., 0], q[..., 2])
        else:
            tex, uv = sk.atlas.uv(name, a, np.broadcast_to(c, a.shape))
        sk.grid(q[first:], 'skin', uv[first:], tex, normals=m[first:], out=m[first:].reshape(-1, 3).mean(0), mirror=mirror, bake=b)
    edge = np.stack([p[first:, 0], p[first:, -1]], 1)
    tex, uv = sk.atlas.swatch_uv('grey' if name != 'FN' else 'white', edge.shape[:2])
    sk.grid(edge, 'skin', uv, tex, normals=np.broadcast_to(np.array([1., 0, 0]), edge.shape), out=(1, 0, 0), mirror=mirror, bake=False)
    return p, n


def fillet(sk, sf, x, body, plane_axes, height_axis, l_at, radius, chart, rows, mirror=True):
    """A round between a surface's root and the body it leaves: body(a, b) gives the body's height over the plane."""
    side = np.r_[np.ones(len(x)), -np.ones(len(x) - 1)]
    c = np.r_[x[::-1], x[1:]]
    point = lambda l: np.concatenate([sf.at(l[:len(x)], x[::-1], 1), sf.at(l[len(x):], x[1:], -1)])
    a, b = plane_axes
    l = np.full(len(c), 1.0)
    for _ in range(12):
        p = point(l)
        l = l_at(body(p[:, a], p[:, b]))
    foot = point(l)
    d = np.gradient(foot, axis=0)
    n = np.stack([d[:, b], -d[:, a]], 1)
    n = unit(n)
    if np.sum(n * (foot[:, [a, b]] - foot[:, [a, b]].mean(0))) < 0:
        n = -n
    r = radius(c, side)
    if height_axis == 1:                                        # less of it where the body itself is narrow
        r = r * np.clip(foot[:, 1] / (.80 * sk.width), .25, 1)
    out = point(l_at(body(foot[:, a], foot[:, b]) + r))
    # close the ring behind the trailing edge: the round sweeps from the upper side through aft to the lower one
    k = np.linspace(0, 1, 7 if sk.near else 4)[1:, None]
    more = unit((1 - k) * n[-1] + k * n[0] + 1.2 * np.sin(math.pi * k) * np.eye(2)[0])
    more[-1] = n[0]
    foot, out = (np.concatenate([v, (1 - k) * v[-1] + k * v[0]]) for v in (foot, out))
    n, r, c = np.concatenate([n, more]), np.r_[r, np.full(len(k), r[-1])], np.r_[c, np.ones(len(k))]
    if height_axis == 1:                                        # and never round the corner to the flat underside
        for _ in range(8):
            z = foot[:, b] + n[:, 1] * r
            r = np.where(body(foot[:, a] + n[:, 0] * r, z) < .90 * foot[:, 1], r * .75, r)
    q = np.empty_like(foot)
    q[:, a], q[:, b] = foot[:, a] + n[:, 0] * r, foot[:, b] + n[:, 1] * r
    q[:, height_axis] = np.maximum(body(q[:, a], q[:, b]), 0 if height_axis == 1 else -99) + .014
    t = np.linspace(0, 1, rows)[None, :, None]
    p = (1 - t) ** 2 * q[:, None] + 2 * t * (1 - t) * foot[:, None] + t * t * out[:, None]
    p[..., height_axis] = np.maximum(p[..., height_axis], body(p[..., a], p[..., b]) + .014 * (1 - t[..., 0]) ** .5)      # never under the body's bulge
    lift = np.array([0., 0, 0])
    lift[height_axis] = 1
    m = np.zeros(3)
    if chart is None:
        tex, uv = sk.atlas.swatch_uv('white', p.shape[:2])
    else:
        i, j = np.meshgrid(np.linspace(0, 1, len(c)), np.linspace(0, 1, rows), indexing='ij')
        tex, uv = sk.atlas.uv(chart, i, j)
    du, dv = np.gradient(p, axis=0), np.gradient(p, axis=1)
    nn = unit(np.cross(du, dv))
    if np.sum(nn[:, rows // 2][:, [a, b]] * n) < 0:
        nn = -nn
    sk.grid(p, 'skin', uv, tex, normals=nn, out=nn.reshape(-1, 3).mean(0) + 1e-9 * lift + m, mirror=mirror, bake=chart is not None)


def wing(sk, plane):
    near, w = sk.near, plane.wing
    x = chordwise(19 if near else 9)
    rows = w.rows[:, 0]
    l = spans(w, near, 22 if near else 6, 18 if near else 7, 5 if near else 2, rows[1:-1])
    lifting(sk, w, ('WU', 'WL'), l, x)
    size = plane.body.W
    fillet(sk, w, x, plane.side, (0, 2), 1, w.l_at_y, lambda c, s: size * (.13 + .13 * c), 'WF', 8 if near else 4)
    fence = plane.d.get('fence')
    if fence:
        e, tail = w.length, float(w.chord[-1])
        y, z, s = w.Y[-1], w.Z[-1], w.le[-1]
        for turn, h in ((1, fence['up']), (-1, fence['down'])):
            f = Surface(swept(0, s + tail - fence['chord'] - .12, fence['sweep'], [(0, fence['chord'], .055, 0), (h, fence['tip'], .055, 0)]),
                        (y + .02, z), lambda a: 90 * turn, tip=None)
            lifting(sk, f, ('grey', 'grey'), spans(f, near, 6 if near else 3, 0, 3 if near else 1), chordwise(11 if near else 6),
                    bake=(False, False))
    # canoe fairings over the flap tracks, from mid chord to past the trailing edge
    for i, (f, k) in enumerate(plane.d['tracks']):
        y = f * plane.d['span'] / 2
        a = float(w.l_at_y(y))
        c = float(np.interp(a, w.l, w.chord))
        deep, wide = (.075 * c + .10) * k, (.036 * c + .085) * k
        q = np.linspace(0, 1, 18 if near else 8)
        run = .47 + q * (.70 + .05 * (c < 5))
        on = w.at(np.full(len(q), a), np.minimum(run, 1), -1)
        lean = (on[-1, 2] - w.at(a, .80, -1)[2]) / (.2 * c) if run[-1] > 1 else 0
        cs = on[:, 0] + np.maximum(run - 1, 0) * c
        fat = np.sin(math.pi * np.clip(q, 0, 1) ** .74) ** .72
        cz = on[:, 2] + np.maximum(run - 1, 0) * c * min(lean, 0) * .6 - .42 * deep * fat * (1 - .15 * q)
        t = np.linspace(0, 2 * math.pi, (14 if near else 8) + 1)
        p = np.stack(np.broadcast_arrays(cs[:, None], y + wide * fat[:, None] * np.sin(t), cz[:, None] + deep * .62 * fat[:, None] * np.cos(t)), -1)
        u, v = np.meshgrid(q, np.linspace(0, 1, len(t)), indexing='ij')
        sk.chart(p, 'FT', u, v, close=True, bake=i == 1)


def tail(sk, plane):
    near, b = sk.near, plane.body
    h, f = plane.htp, plane.fin
    x = chordwise(13 if near else 7)
    lifting(sk, h, ('HT', 'HT'), spans(h, near, 11 if near else 3, 7 if near else 3, 4 if near else 1), x, bake=(True, False))
    fillet(sk, h, x, b.side, (0, 2), 1, h.l_at_y, lambda c, s: .085 * b.W * (.7 + c), 'HF', 6 if near else 3)
    lifting(sk, f, ('FN', 'FN'), spans(f, near, 11 if near else 3, 7 if near else 3, 4 if near else 1), x, mirror=False, bake=(True, False))
    z0 = f.Z[0]
    fillet(sk, f, x, lambda s, y: b.crown(s, y), (0, 1), 2, lambda z: z - z0, lambda c, s: .10 * b.W * (.6 + c), None, 6 if near else 3, mirror=False)
    ds = plane.d['fin'].get('dorsal')
    if ds:
        base = float(np.interp(b.crown(f.le[0] + 1, 0.) - z0, f.l, f.le))
        a, e = base - ds['ahead'], float(np.interp(b.crown(f.le[0] + 1, 0.) + ds['up'] - z0, f.l, f.le)) + .85
        q = np.linspace(0, 1, 16 if near else 6)[:, None]
        s = a + (e - a) * q
        c = np.linspace(0, math.pi / 2, 8 if near else 4)[None]
        w = .03 + .105 * q ** .8 * b.W / 1.9
        ht = ds['up'] * (.10 * q + .90 * q ** 2.3)
        y, z = w * np.cos(c) ** .8, b.crown(s, 0.) - .05 + (ht + .05) * np.sin(c)
        p = np.stack(np.broadcast_arrays(s, y, z), -1)
        tex, uv = sk.atlas.swatch_uv('white', p.shape[:2])
        sk.grid(p, 'skin', uv, tex, out=(0, 1, .3), bake=False)


# ---------------------------------------------------------------- engines

def engine(sk, plane, e, first):
    near = sk.near
    rf, R, Lc, xm = e['rf'], e['R'], e['Lc'], .40 * e['Lc']
    rh, rt, xs, xf, xt = rf * 1.085, rf * .985, rf * 1.02, rf * .74, rf * .42      # xs: the length over which the scarf fades
    seg = 64 if near else 28
    if near and e.get('chevrons'):
        seg = e['chevrons'] * 6
    at = np.array([e['s'], e['y'], e['z']])
    flat, droop = e.get('flat', 0), math.tan(math.radians(e['droop']))

    def shape(p):
        """Droop and scarf of the inlet; the flattened underside where the type has one."""
        x, y, z = p[..., 0], p[..., 1], p[..., 2]
        w = smooth(1 - x / xs * .55) if flat else 0 * x
        r = np.sqrt(y * y + z * z) + 1e-9
        k = -z / r
        z = np.where(z < 0, z + r * flat * w * smooth((k - .30) / .70), z)
        y = y * (1 + .045 * (flat > 0) * w * smooth((k + .2) / .8) * (1 - smooth((k - .75) / .25)))
        f = np.clip(1 - x / xs, 0, None)
        return np.stack([x - z * droop * 1.2 * np.minimum(f, 1), y, z - droop * f * xs * .8], -1)

    def bore(p):
        """The duct: the lip's own shape at its mouth, round at the fan."""
        return p + (shape(p) - p) * (1 - smooth(p[..., :1] / (.94 * xf)))

    q = np.linspace(0, 1, 15 if near else 6)
    ox = xm * q ** 2
    outer = [(x, rh + (R - rh) * (1 - (1 - x / xm) ** 2.3) ** (1 / 1.9)) for x in ox]
    aft = np.linspace(0, 1, 11 if near else 4)[1:]
    outer += [(xm + (Lc - xm) * a, R - (R - e['nozzle']) * a ** 1.9) for a in aft]
    q = np.linspace(0, 1, 9 if near else 4)
    inner = [(xt * a ** 1.6, rt + (rh - rt) * (1 - math.sqrt(max(0, 1 - (1 - a ** 1.6) ** 2)))) for a in q] + [(xf, rf * 1.005)]
    cut = next(i for i, o in enumerate(outer) if o[0] > .085 * Lc)
    chev = None
    if near and e.get('chevrons'):
        def chev(p):
            p = shape(p)
            a = (np.arange(p.shape[1]) % 6) / 6
            tooth = 1 - np.abs(2 * a - 1) ** 1.35
            d = np.clip((p[..., 0] - Lc + .80) / .80, 0, 1)
            return p - np.stack([d * (1 - tooth) * .32, 0 * d, 0 * d], -1)
    th = np.linspace(0, 1, seg + 1)

    def cowl(profile, chart, out, form, shade=1.0):
        a = th * 2 * math.pi
        x, r = (np.array(v, float)[:, None] for v in zip(*profile))
        p = form(np.stack(np.broadcast_arrays(x, r * np.sin(a), r * np.cos(a)), -1))
        if chart:
            u, v = np.meshgrid(np.array([o[0] for o in profile]) / sk.atlas.nl, th, indexing='ij')
            tex, uv = sk.atlas.uv('NC', u, v)
            sk.grid(p + at, 'skin', uv, tex, close=True, out=out, bake=first)
        else:
            sk.grid(p + at, 'metal', close=True, out=out, shade=shade)

    # one set of normals over the lip and the cowl: draw the lip first and let the paint start on its last ring
    cowl(outer[:cut + 1], None, 'axis', shape, .60)
    cowl(outer[cut:], 'NC', 'axis', chev or shape)
    turn = len(inner) // 2 if near else 2                       # the polished lip ends here, the lined duct begins
    cowl(inner[:turn + 1], None, 'bore', bore, np.linspace(.60, .42, turn + 1)[:, None])
    liner = [(x, r, .46 - .30 * (x / xf) ** 1.1) for x, r in inner[turn:]] + [(xf + .30 * rf, rf * 1.01, .10)]
    sk.turned([v[:2] for v in liner], 'liner', at, seg, 'bore', bore, shade=np.array([v[2] for v in liner])[:, None])
    # fan: spinner, blades, and the dark behind them
    hub = .29 * rf
    sk.disc(xf + .30 * rf, 0, rf * 1.01, 'black', at, seg, -1, shade=.35)
    tall = .54 * rf
    cone = [(xf - tall + (tall + .10 * rf) * a ** 1.35, hub * a ** .72) for a in np.linspace(0, 1, 9 if near else 4)]
    sk.turned(cone, 'dark', at, 24 if near else 14)
    n = e['blades']
    for side in (1, -1):
        blades(sk, n if near else min(n, 18), rf, hub, xf, at * (1, side, 1), near)
        if near:                                                # the white comma that shows a turning fan
            t = np.linspace(0, 1, 15)
            r, a = hub * (.22 + .66 * t), 4.4 * t
            x = xf - tall + (tall + .10 * rf) * (r / hub) ** (1.35 / .72) - .012
            w = .042 * rf * np.sin(math.pi * np.clip(t * .9 + .08, 0, 1)) / r
            p = np.stack([np.stack([x, r * np.sin(a + k * w), r * np.cos(a + k * w)], -1) for k in (0, 1)], 1)
            sk.grid(p + at * (1, side, 1), 'white', out=(-1, 0, 0), mirror=False)
    # bypass duct, its struts, core cowl, core nozzle and plug
    rn, cx = e['nozzle'] - .028 * R, Lc + e['core_end']
    back = [(Lc, e['nozzle']), (Lc - .02, rn), (Lc * .80, rn * 1.03), (Lc * .58, rn * 1.04)]
    form = (lambda p: chev(p) if chev else p) if chev else None
    sk.turned(back, 'liner', at, seg, 'bore', form, shade=np.array([.7, .55, .28, .10])[:, None])
    sk.disc(Lc * .58, e['core'] * .8, rn * 1.04, 'black', at, seg if near else 12, 1)
    k = np.linspace(0, 1, 12 if near else 5)
    core = [(Lc * .58 + (cx - Lc * .58) * a, e['core'] * (1.03 - .03 * a) + (e['tail'] - e['core']) * a ** 2.6) for a in k]
    sk.turned(core, 'hot', at, 40 if near else 12)
    t = e['tail']
    sk.turned([(cx, t), (cx - .01, t * .955), (cx - .40, t * .97)], 'black', at, 40 if near else 12, 'bore')
    sk.disc(cx - .35, t * .3, t * .97, 'black', at, 24 if near else 12, 1)
    px = Lc + e['plug']
    plug = [(cx - .36 + (px - cx + .36) * a, t * .74 * (1 - a ** 1.7) ** .9 + .012) for a in np.linspace(0, 1, 11 if near else 4)]
    sk.turned(plug + [(px + .005, 0)], 'hot', at, 28 if near else 10)
    pylon(sk, plane, e, first)
    if near:                                                    # inboard vortex strake
        a = math.radians(-52)
        up = np.array([0, math.sin(a), math.cos(a)])
        sk.plate(at + (.26 * Lc, 0, 0) + up * R * .975, (1, 0, 0), up, np.cross((1, 0, 0), up), .30 * Lc, .12 * Lc, .17 * R, .75, .03, 'white')


def blades(sk, n, rf, hub, xf, at, near):
    """Twisted fan blades that together cover most of the disc, darker towards the edge each hides under the next."""
    q = np.linspace(0, 1, 7 if near else 3)
    r = hub * .95 + (rf * .990 - hub * .95) * q
    beta = np.radians(26 + 38 * q ** .8)                        # stagger from the shaft line
    chord = .90 * 2 * math.pi * r / (n * np.sin(beta))
    lean = rf * (.10 * np.sin(math.pi * q) - .10 * q ** 2.2)    # swept back at mid span, forward again at the tip
    c = np.array([0, .22, .55, 1]) if near else np.array([0, .5, 1])
    bow = .075 * np.sin(math.pi * c)
    fat = np.array([0, .030, .028, 0]) if near else None
    for k in range(n):
        a = 2 * math.pi * k / n
        for s in (1, -1):
            across = bow - (fat * s if near else 0)      # +s looks forward, so it is the front skin
            x = xf + lean[:, None] + chord[:, None] * (c * np.cos(beta)[:, None] + across * np.sin(beta)[:, None])
            y = chord[:, None] * ((c - .5) * np.sin(beta)[:, None] - across * np.cos(beta)[:, None])
            g = a + y / r[:, None]
            p = np.stack([x, r[:, None] * np.sin(g), r[:, None] * np.cos(g)], -1)
            shade = np.interp(q, (0, .35, .85, 1), (.34, .70, .74, .50))[:, None] * np.interp(c, (0, .22, .55, 1), (.62, .36, .24, .10))
            sk.grid(p + at, 'blade', out=np.array([-1., 0, 0]) * s, mirror=False, shade=shade if s > 0 else shade * .5)


def pylon(sk, plane, e, first):
    """A thin strut: from the bypass duct and the cowl's crown up into the wing, with its aft fairing under the wing."""
    w, near = plane.wing, sk.near
    a = float(w.l_at_y(e['y']))
    c = float(np.interp(a, w.l, w.chord))
    le, mid = w.at(a, 0., 1), w.at(a, .30, 1)
    x = np.r_[0, np.linspace(0, 1, 13 if near else 6)[1:] ** 1.35]
    z0, z1 = e['z'] + e['core'] * .75, float((w.at(a, .30, 1)[2] + w.at(a, .30, -1)[2]) / 2)
    crown = e['z'] + e['R'] * .97
    rows = []
    for h in np.linspace(0, 1, 15 if near else 7):
        z = z0 + (z1 - z0) * h
        over = np.clip((z - crown) / max(z1 - crown, .05), 0, 1)
        front = e['s'] + .34 * e['Lc'] + (le[0] + .06 * c - e['s'] - .34 * e['Lc']) * (over ** .8 if z1 > crown else smooth((h - .5) / .5) ** .8)
        aft = e['s'] + e['Lc'] + e['core_end'] * .85 + (le[0] + .62 * c - e['s'] - e['Lc'] - e['core_end'] * .85) * smooth(h) ** .8
        t = (.17 + .035 * c) * .5
        y = t * np.minimum(1, (x / .16)) ** .5 * np.minimum(1, (1 - x) / .42 + .03) ** .8
        s = front + (aft - front) * x
        rows.append(np.stack([s, e['y'] + y, np.full_like(s, z)], -1))
    p = np.stack(rows)
    lo, hi = np.array([p[..., 0].min(), p[..., 2].min()]), np.array([p[..., 0].max(), p[..., 2].max()])
    u, v = (p[..., 0] - lo[0]) / (hi - lo)[0], 1 - (p[..., 2] - lo[1]) / (hi - lo)[1]
    sk.chart(p, 'PY', u, v, out=(0, 1, 0), bake=first)
    q = p.copy()
    q[..., 1] = 2 * e['y'] - q[..., 1]
    sk.chart(q, 'PY', u, v, out=(0, -1, 0), bake=False)


# ---------------------------------------------------------------- lamps, aerials, probes

def fittings(sk, plane):
    b, w, near, d = plane.body, plane.wing, sk.near, plane.d
    k = b.W / 1.975
    for s, up in ((.40 * b.length, 1), (d['belly']['s0'] + .34 * (d['belly']['s1'] - d['belly']['s0']), -1)):   # red beacons
        z = float(b.lines(s)[0]) if up > 0 else plane.d['belly']['bottom']
        sk.bubble((s, 0, z), (.16, .075, .085), 'red', 8 if near else 5, 5 if near else 3, mirror=False)
    a = w.main if d['wing']['tip'] else w.length
    p = w.at(a - .02, .02, 1)
    for side, colour in ((1, 'green'), (-1, 'red')):            # starboard green, port red
        sk.bubble((p[0], side * p[1], p[2]), (.13, .11, .040), colour, 8 if near else 5, 5 if near else 3, mirror=False)
    zc = float(b.frame(b.length - .1)[0])
    top = float(b.crown(b.length - .55, 0.))
    sk.bubble((b.length - .55, 0, top), (.10, .05, .05), 'lamp', 6 if near else 5, 5 if near else 3, mirror=False)
    for s, up, h in ((.155, 1, .34), (.245, -1, .36), (.62, 1, .30), (.72, -1, .30)):     # VHF and transponder blades
        s *= b.length
        z = float(b.lines(s)[0 if up > 0 else 1])
        sk.plate((s, 0, z - up * .02), (1, 0, 0), (0, 0, up), (0, 1, 0), .42, .20, h, .22, .035, 'white' if up > 0 else 'belly', mirror=False)
    if b.W > 2.5:                                               # satellite antenna radome of the long range types
        s, t = np.meshgrid(np.linspace(0, 1, 20 if near else 7), np.linspace(-1, 1, 13 if near else 5), indexing='ij')
        L, x0 = 2.9, .585 * b.length
        rise = .30 * np.sin(math.pi * s ** .72) ** .6
        y = t * .62 * np.sin(math.pi * np.clip(s, .02, .98) ** .72) ** .5
        q = np.stack([x0 + L * s, y, b.crown(x0 + L * s, y) - .02 + rise * np.cos(t * math.pi / 2) ** .8], -1)
        sk.grid(q, 'white', out=(0, 0, 1), mirror=False)
    if not near:
        return
    for i, (s, z) in enumerate(((2.35, -.42), (2.62, -.58), (2.95, -.30))):               # pitot heads and an angle of attack vane
        s, z = s * k ** .8, z * k
        y = float(b.side(s, z))
        at = np.array([s, y, z])
        o = unit(body_normals(b, np.array([s]), b.t_at_z(np.array([s]), np.array([z])))[0])
        if i < 2:
            sk.rod(at - o * .02, at + o * .11 + (-.03, 0, 0), (.022, .014), 'metal', 6)
            sk.rod(at + o * .11 + (.03, 0, 0), at + o * .11 + (-.21, 0, 0), .011, 'metal', 6)
        else:
            sk.plate(at - o * .01, (1, 0, 0), o, np.cross((1, 0, 0), o), .10, .06, .10, .04, .012, 'metal')
    wiper = d['cockpit'][0]                                     # wipers parked along the sill
    p0, p1 = (np.array([c[1], float(b.t_at_y(c[1], c[2]) if c[0] == 'c' else b.t_at_z(c[1], c[2]))]) for c in (wiper[0], wiper[3]))
    q = p0 + (p1 - p0) * np.linspace(.10, .74, 9)[:, None] + np.array([.10, -.004])
    path, o = b.point(q[:, 0], q[:, 1]), body_normals(b, q[:, 0], q[:, 1])
    for i in range(8):
        sk.rod(path[i] + o[i] * .018, path[i + 1] + o[i + 1] * .018, .011, 'black', 5)
    root = p0 + (p1 - p0) * .12 + np.array([-.02, .004])
    base, o0 = b.point(*root), body_normals(b, root[:1], root[1:])[0]
    sk.rod(base - o0 * .01, base + o0 * .045, .028, 'black', 8)
    sk.rod(base + o0 * .035, path[4] + o[4] * .035, .012, 'black', 5)
    for l0, l1, n, sf, c in ((.80, .985, 5, w, 1), (.55, .97, 4, plane.htp, 1)):           # static wicks
        for f in np.linspace(l0, l1, n):
            a = f * sf.main
            p = sf.at(a, 1., 1)
            sk.rod(p, p + np.array([.17, 0, -.01]), (.009, .003), 'black', 4)
    for z in np.linspace(.45, .93, 4):
        p = plane.fin.at(z * plane.fin.main, 1., 1)
        sk.rod(p, p + np.array([.17, 0, 0]), (.009, .003), 'black', 4, mirror=False)
    # landing lamps in the wing root's leading edge
    a = float(w.l_at_y(b.W * 1.20))
    for f in (0, .28):
        p = w.at(a + f * k, .012, -1)
        sk.bubble(p + (0.0, 0, .02), (.05, .105, .075), 'glass', 10, 5)


# ---------------------------------------------------------------- Blender objects, occlusion, export

def objects(sk, nose, prefix=''):
    made = {}
    for key in sorted(sk.parts):
        P, N, U, T, B, C, base = [], [], [], [], [], [], 0
        for p, n, uv, tri, bake, shade in sk.parts[key]:
            P.append(p), N.append(n), U.append(uv), T.append(tri + base), B.append(np.full(len(tri), bake)), C.append(shade)
            base += len(p)
        P, N, U, T, B, C = (np.concatenate(v) for v in (P, N, U, T, B, C))
        # file frame (nose - s, Z, Y) to Blender (x, -z, y): (nose - s, -Y, Z)
        P, N = np.stack([nose - P[:, 0], -P[:, 1], P[:, 2]], 1), np.stack([-N[:, 0], -N[:, 1], N[:, 2]], 1)
        me = bpy.data.meshes.new(prefix + key)
        me.from_pydata(P.tolist(), [], T.tolist())
        uv = me.uv_layers.new(name='UVMap')
        flip = U[T.ravel()] * (1, -1) + (0, 1)
        uv.data.foreach_set('uv', flip.ravel())
        if (C < 1).any():
            c = me.color_attributes.new('Color', 'FLOAT_COLOR', 'POINT')
            c.data.foreach_set('color', np.column_stack([C, C, C, np.ones(len(C))]).ravel())
            me.color_attributes.active_color = c
        me.polygons.foreach_set('use_smooth', np.ones(len(T), bool))
        me.normals_split_custom_set_from_vertices(N.tolist())
        me.validate(verbose=False, clean_customdata=False)
        m = bpy.data.materials.new(key)
        m.use_nodes = True
        me.materials.append(m)
        ob = link(bpy.data.objects.new(prefix + key, me))
        ob['bake'] = 1
        made[key] = (ob, U, T, B)
    return made


def occlusion(made, keys, folder, name, size, distance, samples=256):
    """Ambient occlusion into each picture, from the faces that own their place in it; the others only cast."""
    s = use_gpu()
    s.cycles.samples = samples
    s.world = s.world or bpy.data.worlds.new('w')
    s.world.light_settings.distance = distance
    s.render.bake.margin = 6
    for key in keys:
        ob, U, T, B = made[key]
        copy = ob.copy()
        copy.data = ob.data.copy()
        link(copy)
        ob.hide_render = True
        flip = (U[T.ravel()] * (1, -1) + (0, 1)).reshape(-1, 3, 2)
        flip[~B] = (-5, -5)
        copy.data.uv_layers[0].data.foreach_set('uv', flip.ravel())
        image = bpy.data.images.new(name + key, size, size, float_buffer=False)
        image.colorspace_settings.name = 'Non-Color'
        image.generated_color = (1, 1, 1, 1)
        nt = copy.data.materials[0].node_tree
        node = nt.nodes.new('ShaderNodeTexImage')
        node.image = image
        nt.nodes.active = node
        for o in bpy.context.scene.objects:
            o.select_set(o is copy)
        bpy.context.view_layer.objects.active = copy
        s.render.bake.use_clear = False
        bpy.ops.object.bake(type='AO')
        image.filepath_raw = os.path.join(folder, f'{name}_{key}_ao.png')
        image.file_format = 'PNG'
        image.save()
        bpy.data.objects.remove(copy)
        ob.hide_render = False
        nt.nodes.remove(node)


def build(name, lod):
    plane = Airliner(name)
    near = lod == 'near'
    sk = Skin(Atlas(plane, near), near)
    sk.width = plane.body.W
    fuselage(sk, plane)
    belly(sk, plane)
    wing(sk, plane)
    tail(sk, plane)
    for i, e in enumerate(plane.d['engines']):
        engine(sk, plane, e, i == 0)
    fittings(sk, plane)
    return plane, sk


def main():
    name, lod, folder = sys.argv[sys.argv.index('--') + 1:][:3]
    reset()
    plane, sk = build(name, lod)
    made = objects(sk, plane.d['nose_x'])
    pts = np.concatenate([p[0] for v in sk.parts.values() for p in v])
    print('EXTENT', name, lod, np.round(np.ptp(pts, 0), 3).tolist(), 'fin top over ground', round(float(pts[:, 2].max() - plane.d['ground']), 3),
          'triangles', {k: len(v[2]) for k, v in made.items()}, sum(len(v[2]) for v in made.values()))
    if '--no-bake' not in sys.argv:
        occlusion(made, [k for k in ('body', 'wing') if k in made], folder, f'{name}_{lod}', 1024 if lod == 'near' else 512, .55 * plane.body.W)
    export(os.path.join(folder, f'{name}_{lod}.glb'))


if __name__ == '__main__':
    main()
