"""Hard-surface kit for the MUM-T ground display models: bevelled solids, wheels and tracks,
weathered paint and baked ambient occlusion.

What makes a display model read as a game model rather than a set of boxes:
  * edges that catch the light - every solid here can be rounded, its normals turning smoothly
    round the bevel while its faces stay flat;
  * detail at the scale the eye expects - lugged tyres on bolted rims, tracks of separate links
    round sprockets and road wheels, grilles, hinges, handles, lamps and glass;
  * paint that has lived outdoors - faded camouflage, dust, rain streaks, chips and scratches,
    drawn as seamless tiles so one scale (metres) runs across a whole model;
  * the darkening where parts crowd each other and meet the ground - ambient occlusion baked
    into vertex colours, which glTF multiplies into the base colour.

Axes are glTF's with the front on +X: +Y up, +Z to starboard, metres. Texture coordinates are
made in metres; KitMesh divides them by the tile (metres) of the material they are drawn with.
Every image and every random detail comes from a seeded generator: the same call writes the same
bytes on the same machine.

Used by build_mumt_threat_models.py, build_mumt_target_models.py and
build_mumt_ground_force_models.py. Display geometry only: nothing here knows about a weapon's
performance, and nothing here aims, moves or fires anything.
"""
from __future__ import annotations

import math
import sys
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFile, ImageFont

# The tools here import each other by name, also when this file is imported as a package module.
sys.path.insert(0, str(Path(__file__).resolve().parent))
from aircraft_surfaces import Mesh, Surface, encode_image, unit  # noqa: E402

# Optimised JPEGs of busy 1024-pixel tiles outgrow Pillow's default encoder buffer.
ImageFile.MAXBLOCK = max(ImageFile.MAXBLOCK, 1 << 25)

DEG = math.pi / 180
TAU = 2 * math.pi


# ---- transforms ------------------------------------------------------------------------------

def flat(items):
    """Surfaces from nested lists and tuples (None skipped)."""
    out = []
    for item in items if isinstance(items, (list, tuple)) else [items]:
        if isinstance(item, (list, tuple)):
            out += flat(item)
        elif item is not None:
            out.append(item)
    return out


def rx(a):
    c, s = math.cos(a), math.sin(a)
    return np.array([[1.0, 0, 0], [0, c, -s], [0, s, c]])


def ry(a):
    """About +Y: a positive angle turns +X toward -Z."""
    c, s = math.cos(a), math.sin(a)
    return np.array([[c, 0, s], [0, 1.0, 0], [-s, 0, c]])


def rz(a):
    """About +Z: a positive angle raises the +X end."""
    c, s = math.cos(a), math.sin(a)
    return np.array([[c, -s, 0], [s, c, 0], [0, 0, 1.0]])


MIRROR_Z = np.diag([1.0, 1.0, -1.0])


def frame(x_dir, up=(0.0, 1.0, 0.0)):
    """The rotation taking +X to x_dir and +Y as near `up` as it can."""
    x = unit(np.asarray(x_dir, float))
    up = unit(np.asarray(up, float))
    if abs(float(x @ up)) > 0.999:
        up = np.array([1.0, 0, 0]) if abs(x[0]) < 0.9 else np.array([0, 0, 1.0])
    z = unit(np.cross(x, up))
    return np.stack([x, np.cross(z, x), z], 1)


def moved(surfaces, R=None, t=(0, 0, 0)):
    R = np.eye(3) if R is None else np.asarray(R, float)
    return [s.transformed(R, t) for s in flat(surfaces)]


def about(surfaces, R, pivot):
    """Turn surfaces by R about `pivot`."""
    R = np.asarray(R, float)
    p = np.asarray(pivot, float)
    return [s.transformed(R, p - R @ p) for s in flat(surfaces)]


class Parts(dict):
    """Surfaces by material name: what a component returns, placed and merged as one."""

    def add(self, material, *surfaces):
        self.setdefault(material, []).extend(flat(list(surfaces)))
        return self

    def merge(self, *others):
        for other in others:
            for k, v in other.items():
                self.add(k, v)
        return self

    def moved(self, R=None, t=(0, 0, 0)):
        out = Parts()
        for k, v in self.items():
            out[k] = moved(v, R, t)
        return out

    def about(self, R, pivot):
        out = Parts()
        for k, v in self.items():
            out[k] = about(v, R, pivot)
        return out

    def renamed(self, mapping):
        out = Parts()
        for k, v in self.items():
            out.add(mapping.get(k, k), v)
        return out

    def surfaces(self):
        return [s for v in self.values() for s in v]

    def into(self, mesh):
        for k, v in self.items():
            if v:
                mesh.add(k, *v)
        return mesh


TILE: dict[str, float] = {}


class KitMesh(Mesh):
    """A Mesh whose texture coordinates are metres until written: each material's are divided
    by its tile (TILE, metres per repeat of its image)."""

    def put(self, parts):
        parts.into(self)
        return self

    def surfaces(self):
        return [s for v in self.by_material.values() for s in v]

    def primitives(self):
        for name, P, N, UV, C, I in super().primitives():
            yield name, P, N, UV / TILE.get(name, 1.0), C, I


# ---- surfaces ---------------------------------------------------------------------------------

def _quads(nu, nv):
    idx = np.arange(nu * nv).reshape(nu, nv)
    a, b = idx[:-1, :-1].ravel(), idx[1:, :-1].ravel()
    c, d = idx[1:, 1:].ravel(), idx[:-1, 1:].ravel()
    return np.concatenate([np.stack([a, b, c], 1), np.stack([a, c, d], 1)])


def sheet(P, N, UV, C=None):
    """A surface over the grid P[i, j] with normals N and texture coordinates UV on the same grid."""
    P = np.asarray(P, float)
    nu, nv = P.shape[:2]
    return Surface(P.reshape(-1, 3), np.asarray(N, float).reshape(-1, 3), np.asarray(UV, float).reshape(-1, 2),
                   _quads(nu, nv), None if C is None else np.asarray(C, float).reshape(-1, 3))


def planar_uv(P, axis):
    """Metres in the plane across `axis` (0, 1, 2; per point or one for all): image up is world up
    on walls, so streaks drawn down the image run down a wall."""
    P = np.asarray(P, float)
    axis = np.broadcast_to(np.asarray(axis), P.shape[:-1])
    u = np.where(axis == 0, P[..., 2], P[..., 0])
    v = np.where(axis == 1, P[..., 2], -P[..., 1])
    return np.stack([u, v], -1)


def planar(surfaces):
    """The same surfaces with texture coordinates from the plane each vertex faces."""
    out = []
    for s in flat(surfaces):
        a = np.argmax(np.abs(s.N), axis=1)
        out.append(Surface(s.P, s.N, planar_uv(s.P, a), s.I, s.C))
    return out


def _axis_map(R):
    """For each local axis, the world axis it lies nearest after R."""
    if R is None:
        return np.arange(3)
    return np.argmax(np.abs(np.asarray(R, float)), axis=0)


def _place(P, N, R, t):
    if R is not None:
        R = np.asarray(R, float)
        P = P @ R.T
        N = N @ R.T
    if t is not None:
        P = P + np.asarray(t, float)
    return P, N


def _edge_coords(a, b, r, seg, step):
    if r > 0:
        ang = np.linspace(math.pi / 4, 0.0, seg + 1)
        left = a + r - r * np.tan(ang)
        right = (b - r + r * np.tan(ang))[::-1]
        lo, hi = a + r, b - r
    else:
        left, right, lo, hi = np.array([a]), np.array([b]), a, b
    mid = np.array([])
    if step and hi - lo > step:
        n = int(math.ceil((hi - lo) / step))
        mid = np.linspace(lo, hi, n + 1)[1:-1]
    return np.concatenate([left, mid, right])


def rbox(lo, hi, r=0.0, *, seg=1, step=None, R=None, t=None):
    """A box from corner lo to corner hi with every edge rounded to radius r: faces flat, normals
    turning round each bevel (seg facets per 45 degrees). `step` (m) cuts the flat faces finer so
    baked shading has vertices to land on. R, t place it (texture planes follow)."""
    lo, hi = np.asarray(lo, float), np.asarray(hi, float)
    lo, hi = np.minimum(lo, hi), np.maximum(lo, hi)
    r = float(max(0.0, min(r, 0.49 * float((hi - lo).min()))))
    amap = _axis_map(R)
    out = []
    for k in range(3):
        b, c = [a for a in range(3) if a != k]
        gb = _edge_coords(lo[b], hi[b], r, seg, step)
        gc = _edge_coords(lo[c], hi[c], r, seg, step)
        B, Cc = np.meshgrid(gb, gc, indexing='ij')
        for sign, side in ((-1.0, lo[k]), (1.0, hi[k])):
            Q = np.empty(B.shape + (3,))
            Q[..., k], Q[..., b], Q[..., c] = side, B, Cc
            if r > 0:
                inner = np.clip(Q, lo + r, hi - r)
                N = unit(Q - inner)
                P = inner + r * N
            else:
                P = Q
                N = np.zeros_like(Q)
                N[..., k] = sign
            P, N = _place(P, N, R, t)
            out.append(sheet(P, N, planar_uv(P, amap[k])))
    return out


def block(centre, size, r=0.0, R=None, **kw):
    """rbox of `size` centred at `centre`, turned by R about its centre."""
    size = np.asarray(size, float)
    return rbox(-size / 2, size / 2, r, R=R, t=centre, **kw)


def _area(poly):
    x, y = poly[:, 0], poly[:, 1]
    return 0.5 * float(np.sum(x * np.roll(y, -1) - np.roll(x, -1) * y))


def _clean(outline):
    poly = np.asarray(outline, float)[:, :2]
    keep = np.linalg.norm(poly - np.roll(poly, 1, 0), axis=1) > 1e-9
    return poly[keep]


def _offset_point(p, n_in, n_out, d):
    A = np.array([n_in, n_out])
    if abs(np.linalg.det(A)) < 1e-6:
        return p - d * unit(n_in + n_out)
    return p + np.linalg.solve(A, np.array([-d, -d]))


def _turns(poly):
    t_out = unit(np.roll(poly, -1, 0) - poly)
    t_in = np.roll(t_out, 1, 0)
    return np.arctan2(t_in[:, 0] * t_out[:, 1] - t_in[:, 1] * t_out[:, 0], np.sum(t_in * t_out, axis=1))


def _columns(poly, r, seg, smooth_deg, classes=None):
    """Columns round a closed CCW outline: (point moved in by r, outward normal), a rounded convex
    corner giving a fan of normals at one point, a sharp one two normals there. Also the outline
    moved in by r (the flat faces' rim)."""
    n = len(poly)
    t_out = unit(np.roll(poly, -1, 0) - poly)
    t_in = np.roll(t_out, 1, 0)
    n_out = np.stack([t_out[:, 1], -t_out[:, 0]], 1)
    n_in = np.roll(n_out, 1, 0)
    turns = _turns(poly)
    Q, M, rim = [], [], []
    for i in range(n):
        q = _offset_point(poly[i], n_in[i], n_out[i], r) if r > 0 else poly[i].copy()
        rim.append(q)
        kind, k = classes[i] if classes else _classify(turns[i], r, seg, smooth_deg)
        if kind == 'smooth':
            Q.append(q)
            M.append(unit(n_in[i] + n_out[i]))
        elif kind == 'arc':
            a0 = math.atan2(n_in[i, 1], n_in[i, 0])
            turn = math.atan2(n_in[i, 0] * n_out[i, 1] - n_in[i, 1] * n_out[i, 0], float(n_in[i] @ n_out[i]))
            for a in np.linspace(a0, a0 + turn, k + 1):
                Q.append(q)
                M.append(np.array([math.cos(a), math.sin(a)]))
        else:
            Q += [q, q]
            M += [n_in[i], n_out[i]]
    return np.array(Q), np.array(M), np.array(rim)


def _classify(turn, r, seg, smooth_deg):
    if abs(turn) < smooth_deg * DEG:
        return 'smooth', 1
    if turn > 0 and r > 0:
        return 'arc', max(1, int(math.ceil(turn / (math.pi / 2) * 2 * seg)))
    return 'crease', 2


def _triangulate(poly):
    """Ear clipping of a simple CCW polygon (convex ones are fanned)."""
    poly = np.asarray(poly, float)
    n = len(poly)
    if n < 3:
        return np.zeros((0, 3), int)
    turns = _turns(poly)
    if np.all(turns >= -1e-9):
        return np.array([[0, k, k + 1] for k in range(1, n - 1)], int)
    idx = list(range(n))
    tris = []
    guard = 0
    while len(idx) > 3 and guard < 20000:
        guard += 1
        m = len(idx)
        pts = poly[idx]
        found = False
        for k in range(m):
            a, b, c = pts[k - 1], pts[k], pts[(k + 1) % m]
            if (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]) <= 1e-12:
                continue
            others = np.delete(pts, [(k - 1) % m, k, (k + 1) % m], axis=0)
            if len(others):
                d1 = (b[0] - a[0]) * (others[:, 1] - a[1]) - (b[1] - a[1]) * (others[:, 0] - a[0])
                d2 = (c[0] - b[0]) * (others[:, 1] - b[1]) - (c[1] - b[1]) * (others[:, 0] - b[0])
                d3 = (a[0] - c[0]) * (others[:, 1] - c[1]) - (a[1] - c[1]) * (others[:, 0] - c[0])
                if np.any((d1 > 1e-12) & (d2 > 1e-12) & (d3 > 1e-12)):
                    continue
            tris.append((idx[k - 1], idx[k], idx[(k + 1) % m]))
            idx.pop(k)
            found = True
            break
        if not found:
            tris += [(idx[0], idx[j], idx[j + 1]) for j in range(1, len(idx) - 1)]
            idx = []
            break
    if len(idx) == 3:
        tris.append(tuple(idx))
    return np.array(tris, int).reshape(-1, 3)


def _cap(points3, normal, poly2):
    tris = _triangulate(poly2)
    N = np.broadcast_to(unit(np.asarray(normal, float)), points3.shape).copy()
    return points3, N, tris


def rslab(outline, z0, z1, r=0.0, *, seg=1, smooth_deg=20.0, step=None, caps=True, R=None, t=None):
    """A solid whose side outline (closed (x, y) points) runs from z = z0 to z = z1: plates,
    hulls and cabs in profile, fenders, gear rings. With r > 0 every convex corner of the outline
    and the rim of both flat faces is rounded to radius r; corners that turn by less than
    `smooth_deg` are smooth (a curve drawn as a polyline). R, t place it."""
    poly = _clean(outline)
    if _area(poly) < 0:
        poly = poly[::-1]
    z0, z1 = min(z0, z1), max(z0, z1)
    r = float(max(0.0, min(r, 0.49 * (z1 - z0))))
    Q, M, rim = _columns(poly, r, seg, smooth_deg)
    mid = []
    lo, hi = (z0 + r, z1 - r)
    if step and hi - lo > step:
        mid = list(np.linspace(lo, hi, int(math.ceil((hi - lo) / step)) + 1)[1:-1])
    if r > 0:
        rows = [(p, lo) for p in np.linspace(-math.pi / 2, 0.0, 2 * seg + 1)] + [(0.0, z) for z in mid] + \
               [(p, hi) for p in np.linspace(0.0, math.pi / 2, 2 * seg + 1)]
    else:
        rows = [(0.0, z0)] + [(0.0, z) for z in mid] + [(0.0, z1)]
    psi = np.array([p for p, _ in rows])
    zb = np.array([z for _, z in rows])
    Qw, Mw = np.vstack([Q, Q[:1]]), np.vstack([M, M[:1]])
    cp, sp = np.cos(psi)[:, None], np.sin(psi)[:, None]
    P = np.empty((len(rows), len(Qw), 3))
    P[..., 0] = Qw[None, :, 0] + r * cp * Mw[None, :, 0]
    P[..., 1] = Qw[None, :, 1] + r * cp * Mw[None, :, 1]
    P[..., 2] = zb[:, None] + r * sp
    N = np.empty_like(P)
    N[..., 0], N[..., 1], N[..., 2] = cp * Mw[None, :, 0], cp * Mw[None, :, 1], np.broadcast_to(sp, P.shape[:2])
    amap = _axis_map(R)
    col_axis = np.where(np.abs(Mw[:, 1]) > np.abs(Mw[:, 0]), 1, 0)
    local_axis = np.where(np.abs(np.sin(psi))[:, None] > 0.7071, 2, col_axis[None, :])
    P, N = _place(P, N, R, t)
    out = [sheet(P, N, planar_uv(P, amap[local_axis]))]
    if caps:
        for z, sgn in ((z1, 1.0), (z0, -1.0)):
            Pc = np.column_stack([rim, np.full(len(rim), z)])
            Pc, Nc, tris = _cap(Pc, (0, 0, sgn), rim)
            Pc, Nc = _place(Pc, Nc, R, t)
            out.append(Surface(Pc, Nc, planar_uv(Pc, amap[2]), tris))
    return out


def rslab_plan(outline_xz, y0, y1, r=0.0, **kw):
    """rslab standing up: a plan outline (x, z) from y = y0 to y = y1 (a turret ring, a pad, a
    mounting plate)."""
    pts = [(x, -z) for x, z in outline_xz]
    R = rx(-math.pi / 2)
    t = kw.pop('t', None)
    if kw.get('R') is not None:
        R = np.asarray(kw.pop('R'), float) @ R
    return rslab(pts, y0, y1, r, R=R, t=t, **kw)


def rloft(sections, r=0.0, *, seg=1, smooth_deg=20.0, caps=(True, True), crease=()):
    """A solid through cross-sections along +x: sections [(x, outline), ...], each outline a closed
    list of (z, y) points (across, up) with the same number of points in the same order. With
    r > 0 convex corners are rounded (as rslab); `crease` lists section indices where the surface
    folds (a glacis meeting a roof). The two ends are closed flat."""
    order = sorted(range(len(sections)), key=lambda k: sections[k][0])
    xs = np.array([float(sections[k][0]) for k in order])
    outs = [_clean(sections[k][1]) for k in order]
    crease = {order.index(k) for k in crease}
    if _area(outs[0]) < 0:
        outs = [o[::-1] for o in outs]
    n = len(outs[0])
    turns = np.array([_turns(o) for o in outs])
    classes = []
    for i in range(n):
        tt = turns[:, i]
        if np.all(np.abs(tt) < smooth_deg * DEG):
            classes.append(('smooth', 1))
        elif np.all(tt > 0) and r > 0:
            classes.append(('arc', max(1, int(math.ceil(tt.max() / (math.pi / 2) * 2 * seg)))))
        else:
            classes.append(('crease', 2))
    rows_P, rows_M, rims = [], [], []
    for x, o in zip(xs, outs):
        Q, M, rim = _columns(o, r, seg, smooth_deg, classes)
        S = Q + r * M
        rows_P.append(np.column_stack([np.full(len(S), x), S[:, 1], S[:, 0]]))
        rows_M.append(np.column_stack([np.zeros(len(M)), M[:, 1], M[:, 0]]))
        rims.append(rim)
    rows_P, rows_M = np.array(rows_P), np.array(rows_M)
    # rows, with creased sections doubled (one row facing each way)
    seq = []
    for s in range(len(xs)):
        if s in crease and 0 < s < len(xs) - 1:
            seq += [(s, 'back'), (s, 'fwd')]
        else:
            seq.append((s, 'both'))
    P = np.array([rows_P[s] for s, _ in seq])
    N = np.empty_like(P)
    for k, (s, mode) in enumerate(seq):
        lo = s - 1 if (mode != 'fwd' and s > 0) else s
        hi = s + 1 if (mode != 'back' and s < len(xs) - 1) else s
        if lo == hi:
            lo, hi = max(0, s - 1), min(len(xs) - 1, s + 1)
        Tx = rows_P[hi] - rows_P[lo]
        M = rows_M[s]
        Ta = np.column_stack([np.zeros(len(M)), M[:, 2], -M[:, 1]])
        nn = unit(np.cross(Tx, Ta))
        flip = np.sum(nn * M, axis=1) < 0
        nn[flip] = -nn[flip]
        N[k] = nn
    P = np.concatenate([P, P[:, :1]], 1)
    N = np.concatenate([N, N[:, :1]], 1)
    out = [sheet(P, N, planar_uv(P, np.argmax(np.abs(N), axis=-1)))]
    for s, sgn, want in ((0, -1.0, caps[0]), (len(xs) - 1, 1.0, caps[1])):
        if want:
            rim = rims[s]
            Pc = np.column_stack([np.full(len(rim), xs[s]), rim[:, 1], rim[:, 0]])
            Pc, Nc, tris = _cap(Pc, (sgn, 0, 0), rim)
            out.append(Surface(Pc, Nc, planar_uv(Pc, 0), tris))
    return out


def revolve(profile, *, origin=(0, 0, 0), axis=(1, 0, 0), up=(0, 1, 0), seg=24, hard=None, smooth_deg=35.0,
            arc=None, orient=True):
    """A solid of revolution: profile points (a, r) - distance along `axis` from `origin`, and
    radius - walked from the back along the outside to the front (a closed solid starts and ends
    on the axis). Normals come from the profile's slope, so flat faces, cylinders and cones all
    shade right. Corners listed in `hard`, or (without `hard`) turning more than smooth_deg, are
    creases. `arc` (deg0, deg1) turns only part of the way round. With orient, a profile walked
    the other way is turned round first."""
    pr = np.asarray(profile, float)
    hard = None if hard is None else set(hard)
    if orient:
        a, r = pr[:, 0], pr[:, 1]
        if 0.5 * np.sum(a * np.roll(r, -1) - np.roll(a, -1) * r) > 0:
            pr = pr[::-1]
            hard = None if hard is None else {len(pr) - 1 - h for h in hard}
    m = len(pr)
    d = np.diff(pr, axis=0)
    sn = unit(np.stack([-d[:, 1], d[:, 0]], 1))
    vlen = np.r_[0.0, np.cumsum(np.linalg.norm(d, axis=1))]
    rp, rn, rv = [], [], []
    for j in range(m):
        ins = sn[j - 1] if j > 0 else None
        outs = sn[j] if j < m - 1 else None
        if ins is None or outs is None:
            normals = [outs if ins is None else ins]
        else:
            if hard is not None:
                crease = j in hard
            else:
                crease = math.degrees(math.acos(float(np.clip(ins @ outs, -1, 1)))) > smooth_deg
            normals = [ins, outs] if crease else [unit(ins + outs)]
        for nn in normals:
            rp.append(pr[j])
            rn.append(nn)
            rv.append(vlen[j])
    rp, rn, rv = np.array(rp), np.array(rn), np.array(rv)
    ax = unit(np.asarray(axis, float))
    upv = np.asarray(up, float)
    if np.linalg.norm(upv - (upv @ ax) * ax) < 1e-6:
        upv = np.array([1.0, 0, 0]) if abs(ax[0]) < 0.9 else np.array([0, 1.0, 0])
    e1 = unit(upv - (upv @ ax) * ax)
    e2 = np.cross(ax, e1)
    th = np.linspace(0.0, TAU, seg + 1) if arc is None else np.linspace(arc[0] * DEG, arc[1] * DEG, seg + 1)
    ring = np.cos(th)[:, None] * e1 + np.sin(th)[:, None] * e2
    o = np.asarray(origin, float)
    P = o + rp[:, 0, None, None] * ax + rp[:, 1, None, None] * ring[None]
    N = rn[:, 0, None, None] * ax + rn[:, 1, None, None] * ring[None]
    rmax = max(float(rp[:, 1].max()), 1e-3)
    UV = np.stack(np.broadcast_arrays(th[None, :] * rmax, rv[:, None]), -1)
    return [sheet(P, N, UV)]


def fillet(points, radii, steps=2):
    """A profile (a, r) with corners rounded: radii[i] at points[i] (0 keeps the corner). Returns
    (points, hard) for revolve: rounded corners turn smoothly, kept ones are creases, and a
    support point either side keeps the flat parts flat."""
    P = np.asarray(points, float)
    out, hard = [], []
    for i, p in enumerate(P):
        rad = radii[i] if i < len(radii) else 0.0
        if i == 0 or i == len(P) - 1 or rad <= 0:
            if 0 < i < len(P) - 1:
                hard.append(len(out))
            out.append(p)
            continue
        a, c = P[i - 1], P[i + 1]
        u1, u2 = unit(a - p), unit(c - p)
        ang = math.acos(float(np.clip(u1 @ u2, -1, 1)))
        if ang > math.pi - 1e-3:
            out.append(p)
            continue
        half = ang / 2
        d = min(rad / math.tan(half), 0.4 * np.linalg.norm(a - p), 0.4 * np.linalg.norm(c - p))
        re = d * math.tan(half)
        t1, t2 = p + u1 * d, p + u2 * d
        centre = p + unit(u1 + u2) * (re / math.sin(half))
        a1 = math.atan2(*(t1 - centre)[::-1])
        a2 = math.atan2(*(t2 - centre)[::-1])
        da = (a2 - a1 + math.pi) % TAU - math.pi
        out.append(p + u1 * d * 1.1)
        for k in range(steps + 1):
            q = a1 + da * k / steps
            out.append(centre + re * np.array([math.cos(q), math.sin(q)]))
        out.append(p + u2 * d * 1.1)
    return np.array(out), hard


def cylinder(p0, p1, r, *, seg=16, bevel=0.0, caps=(True, True), r1=None, up=(0, 1, 0)):
    """A round bar from p0 to p1 (radius r, r1 at p1), its end edges rounded by `bevel`."""
    p0, p1 = np.asarray(p0, float), np.asarray(p1, float)
    L = float(np.linalg.norm(p1 - p0))
    r1 = r if r1 is None else r1
    b = min(bevel, 0.45 * min(r, r1), 0.45 * L)
    pts, rad = [], []
    if caps[0]:
        pts.append((0.0, 0.0))
        rad.append(0.0)
    pts.append((0.0, r))
    rad.append(b)
    pts.append((L, r1))
    rad.append(b)
    if caps[1]:
        pts.append((L, 0.0))
        rad.append(0.0)
    if not caps[0]:
        rad[0] = 0.0
    if not caps[1]:
        rad[-1] = 0.0
    prof, hard = fillet(pts, rad) if b > 0 else (np.array(pts), list(range(1, len(pts) - 1)))
    return revolve(prof, origin=p0, axis=p1 - p0, up=up, seg=seg, hard=hard, orient=False)


def tube(points, r, *, sides=8, closed=False, caps=True):
    """A round tube along a polyline (handrails, hoses, cables, stays): rings kept square to the
    path by parallel transport. Sharp corners pinch; fillet_path rounds them first."""
    pts = np.asarray(points, float)
    n = len(pts)
    if closed:
        T = unit(np.roll(pts, -1, 0) - np.roll(pts, 1, 0))
    else:
        T = np.empty_like(pts)
        T[1:-1] = pts[2:] - pts[:-2]
        T[0], T[-1] = pts[1] - pts[0], pts[-1] - pts[-2]
        T = unit(T)
    ref = np.array([0.0, 1.0, 0.0]) if abs(T[0][1]) < 0.9 else np.array([1.0, 0.0, 0.0])
    U = [unit(np.cross(np.cross(T[0], ref), T[0]))]
    for i in range(1, n):
        v1 = pts[i] - pts[i - 1]
        c1 = float(v1 @ v1)
        if c1 < 1e-18:
            U.append(U[-1])
            continue
        rL = U[-1] - (2 / c1) * float(v1 @ U[-1]) * v1
        tL = T[i - 1] - (2 / c1) * float(v1 @ T[i - 1]) * v1
        v2 = T[i] - tL
        c2 = float(v2 @ v2)
        U.append(unit(rL - (2 / c2) * float(v2 @ rL) * v2) if c2 > 1e-18 else unit(rL))
    U = np.array(U)
    B = np.cross(T, U)
    th = np.linspace(0.0, TAU, sides + 1)
    ring = np.cos(th)[None, :, None] * U[:, None, :] + np.sin(th)[None, :, None] * B[:, None, :]
    P = pts[:, None, :] + r * ring
    N = ring
    L = np.r_[0.0, np.cumsum(np.linalg.norm(np.diff(pts, axis=0), axis=1))]
    if closed:
        P = np.concatenate([P, P[:1]], 0)
        N = np.concatenate([N, N[:1]], 0)
        L = np.r_[L, L[-1] + np.linalg.norm(pts[0] - pts[-1])]
    UV = np.stack(np.broadcast_arrays(th[None, :] * r, L[:, None]), -1)
    out = [sheet(P, N, UV)]
    if caps and not closed:
        for i, sgn in ((0, -1.0), (n - 1, 1.0)):
            ringp = P[i, :-1]
            c = pts[i]
            Pc = np.vstack([c, ringp])
            I = np.array([[0, 1 + k, 1 + (k + 1) % sides] for k in range(sides)])
            Nc = np.broadcast_to(sgn * T[i], Pc.shape).copy()
            out.append(Surface(Pc, Nc, planar_uv(Pc, int(np.argmax(np.abs(T[i])))), I))
    return out


def fillet_path(points, radius, steps=4):
    """A 3-D polyline with its corners rounded to `radius`."""
    P = np.asarray(points, float)
    out = [P[0]]
    for i in range(1, len(P) - 1):
        a, p, c = P[i - 1], P[i], P[i + 1]
        u1, u2 = unit(a - p), unit(c - p)
        ang = math.acos(float(np.clip(u1 @ u2, -1, 1)))
        if ang > math.pi - 1e-3 or radius <= 0:
            out.append(p)
            continue
        half = ang / 2
        d = min(radius / math.tan(half), 0.45 * np.linalg.norm(a - p), 0.45 * np.linalg.norm(c - p))
        re = d * math.tan(half)
        t1, t2 = p + u1 * d, p + u2 * d
        centre = p + unit(u1 + u2) * (re / math.sin(half))
        v1, v2 = t1 - centre, t2 - centre
        om = math.acos(float(np.clip(unit(v1) @ unit(v2), -1, 1)))
        for k in range(steps + 1):
            f = k / steps
            if om < 1e-6:
                out.append(t1 + (t2 - t1) * f)
            else:
                out.append(centre + (math.sin((1 - f) * om) * v1 + math.sin(f * om) * v2) / math.sin(om))
    out.append(P[-1])
    return np.array(out)


def quad(corners, normal=None, uv=None):
    """A flat four-cornered face (corners in order round it)."""
    P = np.asarray(corners, float)
    n = unit(np.cross(P[1] - P[0], P[2] - P[0])) if normal is None else unit(np.asarray(normal, float))
    N = np.broadcast_to(n, P.shape).copy()
    UV = planar_uv(P, int(np.argmax(np.abs(n)))) if uv is None else np.asarray(uv, float)
    return Surface(P, N, UV, [[0, 1, 2], [0, 2, 3]])


def superquadric(centre, radii, *, e_side=0.35, e_top=0.6, nu=14, nv=8, R=None, jitter=0.0, rng=None):
    """A pillow or a stone: a superquadric with squarish sides (e_side small) and a rounder top
    (e_top), its surface roughened by `jitter` (fraction of the radii)."""
    u = np.linspace(-math.pi, math.pi, nu + 1)
    v = np.linspace(-math.pi / 2, math.pi / 2, nv + 1)
    V, U = np.meshgrid(v, u, indexing='ij')

    def sp(x, e):
        return np.sign(x) * np.abs(x) ** e
    cv, sv, cu, su = np.cos(V), np.sin(V), np.cos(U), np.sin(U)
    a, b, c = radii
    P = np.stack([a * sp(cv, e_top) * sp(cu, e_side), b * sp(sv, e_top), c * sp(cv, e_top) * sp(su, e_side)], -1)
    if jitter and rng is not None:
        k = 1 + jitter * (rng.random(P.shape[:2]) - 0.5)
        k[:, -1] = k[:, 0]
        k[0, :], k[-1, :] = k[0, 0], k[-1, 0]
        P = P * k[..., None]
    # normals from the grid
    dU = np.gradient(P, axis=1)
    dV = np.gradient(P, axis=0)
    N = unit(np.cross(dU, dV))
    out = np.sum(N * P, axis=-1) < 0
    N[out] = -N[out]
    N[0, :] = (0, -1, 0)
    N[-1, :] = (0, 1, 0)
    P, N = _place(P, N, R, centre)
    return [sheet(P, N, planar_uv(P, np.argmax(np.abs(N), axis=-1)))]


# ---- wheels and tracks ------------------------------------------------------------------------

def wheel(R, W, *, rim=0.55, seg=28, lugs=18, nuts=10, tyre='tyre', disc='paint_dusty', metal='steel',
          valve=True):
    """A lugged off-road wheel at the origin turning about +Z, its outer face toward +Z: a squarish
    tyre with chevron lugs, a dished steel wheel with a nut ring and a hub, a tyre-pressure hose.
    Mirror it (MIRROR_Z) for the port side."""
    P = Parts()
    rr = rim * R
    A = W / 2
    rc, B = (R + rr) / 2, (R - rr) / 2
    ts = np.linspace(math.radians(245), math.radians(-65), 26)
    ca, sa = np.cos(ts), np.sin(ts)
    a = A * np.sign(ca) * np.abs(ca) ** 0.4
    rad = rc + B * np.sign(sa) * np.abs(sa) ** 0.4
    P.add(tyre, revolve(np.stack([a, rad], 1), axis=(0, 0, 1), seg=seg, hard=[], orient=False))
    circ = TAU * R / lugs
    H = 0.06 * R
    lug = rbox((-0.25 * circ, -H / 2, -0.18 * W), (0.25 * circ, H / 2, 0.18 * W), 0.0)
    for row, side in enumerate((-1.0, 1.0)):
        yaw = ry(side * 0.4)
        for k in range(lugs):
            th = TAU * (k + 0.5 * row) / lugs
            radial = np.array([math.cos(th), math.sin(th), 0.0])
            tang = np.array([-math.sin(th), math.cos(th), 0.0])
            Rm = np.stack([tang, radial, [0.0, 0.0, 1.0]], 1) @ yaw
            P.add(tyre, moved(lug, Rm, radial * (R + 0.18 * H) + np.array([0.0, 0.0, side * 0.21 * W])))
    w = W
    face = [(0.37 * w, 1.02 * rr), (0.42 * w, 0.99 * rr), (0.41 * w, 0.92 * rr), (0.30 * w, 0.86 * rr),
            (0.27 * w, 0.66 * rr), (0.29 * w, 0.50 * rr), (0.31 * w, 0.40 * rr), (0.46 * w, 0.37 * rr),
            (0.52 * w, 0.30 * rr), (0.53 * w, 0.12 * rr), (0.53 * w, 0.0)]
    P.add(disc, revolve(face, axis=(0, 0, 1), seg=seg, hard=[1, 2, 3, 6, 7], orient=False))
    P.add(disc, revolve([(-0.41 * w, 0.0), (-0.41 * w, 0.93 * rr), (0.41 * w, 0.93 * rr)], axis=(0, 0, 1),
                        seg=seg, hard=[1], orient=False))
    rn, hn = 0.05 * rr, 0.045 * rr
    for k in range(nuts):
        th = TAU * k / nuts
        c = np.array([0.58 * rr * math.cos(th), 0.58 * rr * math.sin(th), 0.27 * w])
        P.add(metal, revolve([(0.0, 0.0), (0.0, rn), (hn, rn), (hn, 0.0)], origin=c, axis=(0, 0, 1), seg=6,
                             hard=[1, 2], orient=False))
    P.add(metal, revolve([(0.0, 0.0), (0.0, 0.2 * rr), (0.035 * w + 0.01, 0.16 * rr), (0.05 * w + 0.01, 0.0)],
                         origin=(0, 0, 0.53 * w), axis=(0, 0, 1), seg=12, hard=[1], orient=False))
    if valve:
        th = 0.5
        d = np.array([math.cos(th), math.sin(th), 0.0])
        path = fillet_path([d * 0.30 * rr + (0, 0, 0.535 * w), d * 0.36 * rr + (0, 0, 0.56 * w),
                            d * 0.82 * rr + (0, 0, 0.40 * w), d * 0.9 * rr + (0, 0, 0.36 * w)], 0.04)
        P.add('cable', tube(path, 0.009, sides=6))
    return P


def road_wheel(r, width, gap, *, seg=22, disc='paint_dusty', rubber='tyre', metal='steel', nuts=8, cap=True):
    """A twin road wheel (or idler, rubber=None) at the origin turning about +Z: two dished discs
    either side of a gap the track's guide horns run in, rubber tyres, a bolted hub on the outer
    disc (+Z)."""
    P = Parts()
    lo, hi = gap / 2, width / 2
    rim = 0.84 if rubber else 0.97
    prof = [(lo, 0.0), (lo, rim * r), (hi, rim * r), (hi, 0.80 * r), (hi - 0.015, 0.56 * r),
            (hi - 0.008, 0.34 * r), (hi + 0.02, 0.27 * r), (hi + 0.025, 0.0)]
    one = revolve(prof, axis=(0, 0, 1), seg=seg, hard=[1, 2, 3, 6], orient=False)
    P.add(disc, one, moved(one, MIRROR_Z))
    if rubber:
        band = [(lo, rim * r), (lo + 0.012, 0.985 * r), (hi - 0.012, 0.985 * r), (hi, rim * r)]
        b = revolve(band, axis=(0, 0, 1), seg=seg, hard=[], orient=False)
        P.add(rubber, b, moved(b, MIRROR_Z))
    rn = 0.045 * r
    for k in range(nuts):
        th = TAU * k / nuts
        c = np.array([0.45 * r * math.cos(th), 0.45 * r * math.sin(th), hi - 0.012])
        P.add(metal, revolve([(0.0, 0.0), (0.0, rn), (0.8 * rn + 0.004, rn), (0.8 * rn + 0.004, 0.0)], origin=c,
                             axis=(0, 0, 1), seg=6, hard=[1, 2], orient=False))
    if cap:
        P.add(metal, revolve([(0.0, 0.0), (0.0, 0.2 * r), (0.03, 0.17 * r), (0.045, 0.0)],
                             origin=(0, 0, hi + 0.025), axis=(0, 0, 1), seg=12, hard=[1], orient=False))
    return P


def sprocket(r, width, gap, *, teeth=13, tooth=0.05, seg=22, disc='paint_dusty', metal='steel'):
    """A drive sprocket at the origin turning about +Z: two toothed rings on a dished hub."""
    P = Parts()
    pa = TAU / teeth
    pts = []
    for k in range(teeth):
        c = k * pa
        for f, rr in ((-0.5, r - 0.6 * tooth), (-0.3, r - 0.5 * tooth), (-0.16, r + tooth), (0.16, r + tooth),
                      (0.3, r - 0.5 * tooth)):
            a = c + f * pa
            pts.append((rr * math.cos(a), rr * math.sin(a)))
    ring_t = 0.035
    for s in (-1.0, 1.0):
        z0 = s * (gap / 2 + 0.005)
        z1 = s * (gap / 2 + 0.005 + ring_t)
        P.add(metal, rslab(pts, z0, z1, 0.006, smooth_deg=12.0))
    hub = [(gap / 2, 0.0), (gap / 2, 0.86 * r), (width / 2, 0.86 * r), (width / 2, 0.55 * r),
           (width / 2 + 0.03, 0.30 * r), (width / 2 + 0.045, 0.0)]
    one = revolve(hub, axis=(0, 0, 1), seg=seg, hard=[1, 2, 3], orient=False)
    P.add(disc, one, moved(one, MIRROR_Z))
    for k in range(10):
        th = TAU * k / 10
        c = np.array([0.42 * r * math.cos(th), 0.42 * r * math.sin(th), width / 2 + 0.02])
        P.add(metal, revolve([(0.0, 0.0), (0.0, 0.03), (0.03, 0.03), (0.03, 0.0)], origin=c, axis=(0, 0, 1),
                             seg=6, hard=[1, 2], orient=False))
    return P


def _hull2d(points):
    pts = sorted(set(map(tuple, np.round(np.asarray(points, float), 9))))
    if len(pts) < 3:
        return np.array(pts)

    def cross(o, a, b):
        return (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0])
    lower, upper = [], []
    for p in pts:
        while len(lower) >= 2 and cross(lower[-2], lower[-1], p) <= 0:
            lower.pop()
        lower.append(p)
    for p in reversed(pts):
        while len(upper) >= 2 and cross(upper[-2], upper[-1], p) <= 0:
            upper.pop()
        upper.append(p)
    return np.array(lower[:-1] + upper[:-1])


def track_path(circles, *, pitch, sag=0.04):
    """The closed path (CCW in x, y) a track's inner face takes round wheels (x, y, radius): the
    tight belt round them all, with the top run sagging between supports. Returns the link ends
    (one every `pitch`, closing exactly) and the path length."""
    ring = []
    for cx, cy, cr in circles:
        th = np.linspace(0, TAU, 144, endpoint=False)
        ring.append(np.stack([cx + cr * np.cos(th), cy + cr * np.sin(th)], 1))
    hull = _hull2d(np.concatenate(ring))
    seg = np.roll(hull, -1, 0) - hull
    L = np.linalg.norm(seg, axis=1)
    cum = np.r_[0.0, np.cumsum(L)]
    total = float(cum[-1])
    count = max(8, int(round(total / pitch)))
    s = np.arange(count) * total / count
    k = np.clip(np.searchsorted(cum, s, side='right') - 1, 0, len(hull) - 1)
    f = (s - cum[k]) / np.maximum(L[k], 1e-12)
    ends = hull[k] + f[:, None] * seg[k]
    t = seg[k] / np.maximum(L[k], 1e-12)[:, None]
    top = (L[k] > 3 * pitch) & (t[:, 0] < -0.7)
    ends[top, 1] -= sag * np.minimum(1.0, L[k][top] / 2.0) * 4 * f[top] * (1 - f[top])
    return ends, total


def track(circles, z, width, *, pitch=0.15, thick=0.045, horn=0.07, sag=0.04, material='track'):
    """A track of separate links round wheels (x, y, radius), its centre plane at z: plates with
    grousers outside, guide horns inside, end connectors at the edges."""
    ends, _ = track_path(circles, pitch=pitch, sag=sag)
    nxt = np.roll(ends, -1, 0)
    centre = (ends + nxt) / 2
    along = unit(nxt - ends)
    outward = np.stack([along[:, 1], -along[:, 0]], 1)
    p = float(np.mean(np.linalg.norm(nxt - ends, axis=1)))
    w = width / 2
    template = flat([
        rbox((-0.47 * p, 0.0, -w), (0.47 * p, thick, w)),
        rbox((-0.11 * p, thick, -w + 0.012), (0.11 * p, thick + 0.4 * thick, w - 0.012)),
        rbox((-0.17 * p, -horn, -0.032), (0.17 * p, 0.0, 0.032)),
        rbox((0.40 * p, 0.15 * thick, w - 0.004), (0.60 * p, 0.85 * thick, w + 0.028)),
        rbox((0.40 * p, 0.15 * thick, -w - 0.028), (0.60 * p, 0.85 * thick, -w + 0.004)),
    ])
    n = len(ends)
    Rk = np.zeros((n, 3, 3))
    Rk[:, 0, 0], Rk[:, 1, 0] = along[:, 0], along[:, 1]
    Rk[:, 0, 1], Rk[:, 1, 1] = outward[:, 0], outward[:, 1]
    Rk[:, 2, 2] = 1.0
    tk = np.column_stack([centre, np.full(n, z)])
    out = []
    for s in template:
        Pw = np.einsum('kij,mj->kmi', Rk, s.P) + tk[:, None, :]
        Nw = np.einsum('kij,mj->kmi', Rk, s.N)
        I = (s.I[None, :, :] + (np.arange(n) * len(s.P))[:, None, None]).reshape(-1, 3)
        UV = np.broadcast_to(s.UV, (n,) + s.UV.shape).reshape(-1, 2)
        out.append(Surface(Pw.reshape(-1, 3), Nw.reshape(-1, 3), UV, I))
    return Parts().add(material, out)


def running_gear(*, z, width, drive, idler, wheels, rollers=(), pitch=0.15, thick=0.045, horn=0.07, sag=0.04,
                 seg=22, disc='paint_dusty', rubber='tyre', teeth=13):
    """One side of a tracked hull: road wheels, drive sprocket and idler given as (x, y, radius),
    return rollers above, and the track round them, centred on the plane z (z > 0: starboard,
    the outer faces toward +Z; z < 0: port, mirrored)."""
    P = Parts()
    gap = 2 * 0.032 + 0.03
    side = MIRROR_Z if z < 0 else None

    def put(parts, x, y):
        P.merge(parts.moved(side).moved(None, (x, y, z)))
    for x, y, r in wheels:
        put(road_wheel(r, 0.9 * width, gap, seg=seg, disc=disc, rubber=rubber), x, y)
    x, y, r = drive
    put(sprocket(r, 0.8 * width, gap, teeth=teeth, tooth=0.7 * thick + 0.02, seg=seg, disc=disc), x, y)
    x, y, r = idler
    put(road_wheel(r, 0.8 * width, gap, seg=seg, disc=disc, rubber=None, nuts=6), x, y)
    for x, y, r in rollers:
        put(road_wheel(r, 0.5 * width + gap, gap, seg=14, disc=disc, rubber=rubber, nuts=0, cap=True), x, y)
    belt = [drive, idler] + list(wheels) + list(rollers)
    P.merge(track(belt, z, width, pitch=pitch, thick=thick, horn=horn, sag=sag))
    return P


# ---- small fittings ---------------------------------------------------------------------------

def stripe(points, normal, width=0.012, lift=0.003, material='black'):
    """A thin flat line along a polyline lying on a face (door and hatch seams, weld beads)."""
    pts = np.asarray(points, float)
    n = unit(np.asarray(normal, float))
    out = []
    for a, b in zip(pts[:-1], pts[1:]):
        t = unit(b - a)
        s = unit(np.cross(n, t)) * width / 2
        a2, b2 = a - t * width / 2, b + t * width / 2
        out.append(quad([a2 - s + n * lift, b2 - s + n * lift, b2 + s + n * lift, a2 + s + n * lift], n))
    return Parts().add(material, out)


def lamp(centre, direction, r=0.09, *, depth=0.12, lens='lamp', body='black', guard=False):
    """A round lamp: a housing turned toward `direction` with a lens in its face."""
    c = np.asarray(centre, float)
    d = unit(np.asarray(direction, float))
    P = Parts()
    prof = [(-depth, 0.0), (-depth, 0.6 * r), (-0.4 * depth, 1.05 * r), (0.0, 1.1 * r), (0.0, 0.95 * r),
            (-0.03 * r, 0.9 * r)]
    P.add(body, revolve(prof, origin=c, axis=d, seg=16, hard=[1, 3, 4], orient=False))
    P.add(lens, revolve([(-0.03 * r, 0.9 * r), (0.0, 0.5 * r), (0.02 * r, 0.0)], origin=c, axis=d, seg=16,
                        hard=[], orient=False))
    if guard:
        R = frame(d)
        for zz in (-0.5, 0.0, 0.5):
            pts = [c + R @ np.array([0.0, -1.1 * r, zz * r]), c + R @ np.array([0.5 * r, -0.6 * r, zz * r]),
                   c + R @ np.array([0.5 * r, 0.6 * r, zz * r]), c + R @ np.array([0.0, 1.1 * r, zz * r])]
            P.add('steel', tube(pts, 0.006, sides=5))
    return P


def handle(a, b, normal, *, stand=0.05, r=0.012, material='steel'):
    """A grab handle from a to b standing `stand` off the face it is bolted to."""
    a, b = np.asarray(a, float), np.asarray(b, float)
    n = unit(np.asarray(normal, float))
    pts = fillet_path([a, a + n * stand, b + n * stand, b], stand * 0.6, steps=3)
    return Parts().add(material, tube(pts, r, sides=6))


def hinge(centre, axis, length=0.12, r=0.018, material='paint'):
    c = np.asarray(centre, float)
    ax = unit(np.asarray(axis, float))
    return Parts().add(material, cylinder(c - ax * length / 2, c + ax * length / 2, r, seg=8, bevel=0.004))


def jerrycan(centre, yaw=0.0, *, material='paint_olive'):
    """A 20-litre can standing on the ground, its handles on top."""
    c = np.asarray(centre, float)
    R = ry(yaw)
    P = Parts()
    P.add(material, block(c + R @ np.array([0.0, 0.235, 0.0]), (0.34, 0.47, 0.165), 0.025, R=R, seg=2))
    for s in (-1, 1):
        P.add(material, block(c + R @ np.array([0.0, 0.235, s * 0.083]), (0.26, 0.36, 0.006), 0.003, R=R @ rz(0.62)))
        P.add(material, block(c + R @ np.array([0.0, 0.235, s * 0.083]), (0.26, 0.36, 0.006), 0.003, R=R @ rz(-0.62)))
    for k, dx in enumerate((-0.09, 0.0, 0.09)):
        a = c + R @ np.array([dx - 0.025, 0.47, 0.0])
        b = c + R @ np.array([dx + 0.025, 0.47, 0.0])
        P.add(material, tube(fillet_path([a, a + (0, 0.04, 0), b + (0, 0.04, 0), b], 0.02, 2), 0.008, sides=5))
    P.add('steel', cylinder(c + R @ np.array([0.14, 0.47, 0.0]), c + R @ np.array([0.15, 0.53, 0.0]), 0.025, seg=10,
                            bevel=0.004))
    return P


def drum(centre, *, r=0.29, h=0.88, material='paint_olive', lying=False, yaw=0.0):
    """A 200-litre drum with rolling hoops, standing (or lying along x)."""
    c = np.asarray(centre, float)
    prof = [(0.0, 0.0), (0.0, r - 0.01), (0.012, r)]
    for f in (1 / 3, 2 / 3):
        prof += [(h * f - 0.03, r), (h * f - 0.012, r + 0.012), (h * f + 0.012, r + 0.012), (h * f + 0.03, r)]
    prof += [(h - 0.012, r), (h, r - 0.01), (h, 0.0)]
    axis = (1, 0, 0) if lying else (0, 1, 0)
    origin = c + (np.array([-h / 2, r, 0.0]) if lying else np.zeros(3))
    body = revolve(prof, origin=origin, axis=axis, seg=20, smooth_deg=50.0, orient=False)
    if yaw:
        body = about(body, ry(yaw), c)
    P = Parts().add(material, body)
    top = c + (np.array([0, 2 * r, 0]) if lying else np.array([0.0, h, 0.0]))
    if not lying:
        P.add('steel', cylinder(top + (0.15, 0, 0.0), top + (0.15, 0.015, 0.0), 0.03, seg=8))
    return P


def crate(centre, size, yaw=0.0, *, material='wood'):
    """A wooden box with battens round it."""
    c = np.asarray(centre, float)
    sx, sy, sz = size
    R = ry(yaw)
    P = Parts().add(material, block(c + R @ np.array([0.0, sy / 2, 0.0]), size, 0.012, R=R))
    for fx in (-0.42, 0.42):
        P.add(material, block(c + R @ np.array([fx * sx, sy / 2, 0.0]), (0.05, sy + 0.01, sz + 0.02), 0.006, R=R))
    for sgn in (-1, 1):
        P.add('cable', tube([c + R @ np.array([sgn * (sx / 2 + 0.005), sy * 0.62, -0.08]),
                             c + R @ np.array([sgn * (sx / 2 + 0.03), sy * 0.55, 0.0]),
                             c + R @ np.array([sgn * (sx / 2 + 0.005), sy * 0.62, 0.08])], 0.008, sides=5))
    return P


def sandbag(centre, yaw, rng, *, size=(0.6, 0.16, 0.33), material='sandbag'):
    """A filled sandbag lying flat: a soft pillow, a little uneven."""
    sx, sy, sz = size
    R = ry(yaw + 0.08 * (rng.random() - 0.5)) @ rz(0.04 * (rng.random() - 0.5))
    c = np.asarray(centre, float) + np.array([0.0, sy / 2, 0.0])
    bag = superquadric(c, (sx / 2, sy / 2, sz / 2), e_side=0.5, e_top=0.7, nu=14, nv=7, R=R, jitter=0.08, rng=rng)
    tone = 0.84 + 0.2 * rng.random()
    for s in bag:
        s.C = np.full((len(s.P), 3), tone) * np.array([1.0, 1.0 - 0.04 * rng.random(), 1.0 - 0.08 * rng.random()])
    return Parts().add(material, bag)


def sandbag_wall(path, rows, rng, *, size=(0.6, 0.16, 0.33), base_y=0.0, material='sandbag', header=True,
                 closed=False):
    """Bags laid along a polyline (x, z points), staggered row on row: stretchers along the wall
    and, with `header`, a top row of headers across it."""
    pts = np.asarray(path, float)
    if closed:
        pts = np.vstack([pts, pts[:1]])
    seg = np.diff(pts, axis=0)
    L = np.linalg.norm(seg, axis=1)
    cum = np.r_[0.0, np.cumsum(L)]
    total = float(cum[-1])
    P = Parts()
    sx, sy, sz = size
    for row in range(rows):
        y = base_y + row * sy * 0.86
        across = header and row == rows - 1 and rows > 1
        step = (sz if across else sx) * 1.02
        n = max(1, int(total / step))
        step = total / n if closed else step
        shift = 0.5 * step if row % 2 else 0.0
        for k in range(n):
            s = shift + (k + 0.5) * step
            if s > total:
                s -= total if closed else total + 1
            if s < 0:
                continue
            j = int(np.clip(np.searchsorted(cum, s, side='right') - 1, 0, len(L) - 1))
            f = (s - cum[j]) / max(L[j], 1e-9)
            p = pts[j] + seg[j] * f
            yaw = -math.atan2(seg[j][1], seg[j][0])
            P.merge(sandbag((p[0], y, p[1]), yaw + (math.pi / 2 if across else 0.0), rng, size=size, material=material))
    return P


def sandbag_ring(centre, radius, rows, rng, *, gap_deg=(0.0, 0.0), size=(0.6, 0.16, 0.33), base_y=0.0,
                 material='sandbag'):
    """A round emplacement wall of sandbags, open across the arc gap_deg (deg0, deg1) if given."""
    c = np.asarray(centre, float)
    g0, g1 = gap_deg
    full = g1 == g0
    a0 = 0.0 if full else g1 * DEG
    a1 = TAU if full else g0 * DEG + TAU
    n = max(12, int((a1 - a0) * radius / 0.15))
    ang = np.linspace(a0, a1, n + 1)[:-1] if full else np.linspace(a0, a1, n + 1)
    pts = [(c[0] + radius * math.cos(a), c[2] - radius * math.sin(a)) for a in ang]
    return sandbag_wall(pts, rows, rng, size=size, base_y=base_y + c[1], material=material, closed=full)


def camo_net(centre, size, height, *, yaw=0.0, poles=((-0.25, -0.2), (0.25, 0.2)), rng=None, step=0.35,
             material='net', pole_material='wood'):
    """A camouflage net draped over poles and pegged at its edges: a sagging sheet of garnish."""
    rng = rng or np.random.default_rng(5)
    c = np.asarray(centre, float)
    lx, lz = size
    nx, nz = max(4, int(lx / step)), max(4, int(lz / step))
    xs, zs = np.linspace(-lx / 2, lx / 2, nx + 1), np.linspace(-lz / 2, lz / 2, nz + 1)
    X, Z = np.meshgrid(xs, zs, indexing='ij')
    H = np.zeros_like(X)
    for px, pz in poles:
        d = np.hypot((X - px * lx) / (0.55 * lx), (Z - pz * lz) / (0.55 * lz))
        H = np.maximum(H, height * np.clip(1 - d ** 1.4, 0, 1))
    edge = np.minimum.reduce([(X + lx / 2), (lx / 2 - X), (Z + lz / 2), (lz / 2 - Z)])
    H *= np.clip(edge / (0.18 * min(lx, lz)), 0, 1) ** 0.7
    H += 0.06 * (rng.random(H.shape) - 0.5) * (H > 0.05)
    H = np.maximum(H, 0.03)
    R = ry(yaw)
    Pl = np.stack([X, H, Z], -1)
    dX, dZ = np.gradient(Pl, axis=0), np.gradient(Pl, axis=1)
    N = unit(np.cross(dZ, dX))
    N[N[..., 1] < 0] *= -1
    Pw = Pl @ R.T + c
    Nw = N @ R.T
    # texture runs over the cloth, not its shadow on the ground, so steep folds are not streaked
    du = np.r_['0,2', np.zeros((1, Pl.shape[1])), np.linalg.norm(np.diff(Pl, axis=0), axis=-1)].cumsum(0)
    dv = np.r_['1,2', np.zeros((Pl.shape[0], 1)), np.linalg.norm(np.diff(Pl, axis=1), axis=-1)].cumsum(1)
    P = Parts().add(material, sheet(Pw, Nw, np.stack([du, dv], -1)))
    for px, pz in poles:
        base = c + R @ np.array([px * lx, 0.0, pz * lz])
        top = H[int(round((px + 0.5) * nx)), int(round((pz + 0.5) * nz))]
        P.add(pole_material, cylinder(base, base + (0, top - 0.04, 0), 0.03, seg=6))
        P.add(pole_material, cylinder(base + (0, top - 0.06, 0), base + (0, top - 0.02, 0), 0.16, seg=10))
    return P


def ground_shadow(centre, length, width, yaw=0.0, *, y=0.015, grow=1.3, material='shadow'):
    """A soft dark patch on the ground under a vehicle (the light it keeps off the ground)."""
    c = np.asarray(centre, float)
    R = ry(yaw)
    hx, hz = length * grow / 2, width * grow / 2
    corners = [c + R @ np.array(v) for v in ((-hx, y, -hz), (hx, y, -hz), (hx, y, hz), (-hx, y, hz))]
    return Parts().add(material, quad(corners, (0, 1, 0), uv=[(0, 0), (1, 0), (1, 1), (0, 1)]))


# ---- stencilled numbers -----------------------------------------------------------------------

_DIGITS = '0123456789-'
_CELL = 92


def stencil(text, centre, normal, *, height=0.2, up=(0.0, 1.0, 0.0), lift=0.004, material='decal'):
    """White stencilled characters (digits and '-') on a face, centred at `centre`, read from
    outside the face (`normal` points at the reader)."""
    c = np.asarray(centre, float)
    n = unit(np.asarray(normal, float))
    upv = np.asarray(up, float)
    upv = unit(upv - (upv @ n) * n)
    right = unit(np.cross(upv, n))
    w = height * 0.62
    gap = height * 0.12
    total = len(text) * w + (len(text) - 1) * gap
    out = []
    for k, ch in enumerate(text):
        if ch not in _DIGITS:
            continue
        i = _DIGITS.index(ch)
        x0 = -total / 2 + k * (w + gap)
        o = c + n * lift + right * x0 - upv * height / 2
        corners = [o, o + right * w, o + right * w + upv * height, o + upv * height]
        u0, u1 = (i * _CELL + 4) / 1024, ((i + 1) * _CELL - 4) / 1024
        out.append(quad(corners, n, uv=[(u0, 124 / 128), (u1, 124 / 128), (u1, 4 / 128), (u0, 4 / 128)]))
    return Parts().add(material, out)


def _stencil_atlas():
    img = Image.new('L', (1024, 128), 0)
    draw = ImageDraw.Draw(img)
    try:
        font = ImageFont.load_default(size=116)
    except Exception:  # pragma: no cover - Pillow without FreeType
        font = None
    for i, ch in enumerate(_DIGITS):
        x = i * _CELL + _CELL / 2
        if font is not None:
            draw.text((x, 66), ch, fill=255, font=font, anchor='mm', stroke_width=2, stroke_fill=255)
        else:
            draw.rectangle((x - 20, 20, x + 20, 108), outline=255, width=12)
    a = np.asarray(img, float) / 255
    # stencil bridges: the closed loops are cut where a stencil plate holds its islands
    for i, ch in enumerate(_DIGITS):
        x = i * _CELL + _CELL // 2
        if ch in '04689':
            a[14:36, x - 3:x + 4] = 0
            a[92:116, x - 3:x + 4] = 0
    rng = np.random.default_rng(91)
    wear = np.asarray(Image.fromarray((rng.random((16, 128)) * 255).astype(np.uint8)).resize((1024, 128), Image.BICUBIC), float) / 255
    a = a * np.clip(1.25 - 0.55 * wear, 0, 1)
    rgba = np.zeros((128, 1024, 4), np.uint8)
    rgba[..., 0], rgba[..., 1], rgba[..., 2] = 222, 220, 206
    rgba[..., 3] = np.round(np.clip(a, 0, 1) * 255)
    return encode_image(Image.fromarray(rgba, 'RGBA'), 'png')


def _shadow_image():
    n = 128
    y, x = np.mgrid[0:n, 0:n] + 0.5
    d = np.hypot((x - n / 2) / (n / 2), (y - n / 2) / (n / 2))
    a = np.clip(1 - smoothstep(0.25, 1.0, d), 0, 1) ** 1.6 * 0.62
    rgba = np.zeros((n, n, 4), np.uint8)
    rgba[..., :3] = 8
    rgba[..., 3] = np.round(a * 255)
    return encode_image(Image.fromarray(rgba, 'RGBA'), 'png')


# ---- baked shading ----------------------------------------------------------------------------

def smoothstep(e0, e1, x):
    t = np.clip((np.asarray(x, float) - e0) / (e1 - e0), 0.0, 1.0)
    return t * t * (3 - 2 * t)


def directions(n):
    """n directions spread evenly over the sphere (+Y up)."""
    k = np.arange(n) + 0.5
    phi = np.arccos(1 - 2 * k / n)
    th = math.pi * (1 + 5 ** 0.5) * k
    return np.stack([np.cos(th) * np.sin(phi), np.cos(phi), np.sin(th) * np.sin(phi)], 1)


def _surface_points(surfaces, spacing):
    out = []
    for s in surfaces:
        P, I = s.P, s.I
        if len(I) == 0:
            continue
        out.append(P)
        p0, p1, p2 = P[I[:, 0]], P[I[:, 1]], P[I[:, 2]]
        e = np.maximum.reduce([np.linalg.norm(p1 - p0, axis=1), np.linalg.norm(p2 - p1, axis=1),
                               np.linalg.norm(p0 - p2, axis=1)])
        k = np.clip(np.ceil(e / spacing), 1, 300).astype(int)
        for kk in np.unique(k):
            sel = np.nonzero(k == kk)[0]
            if kk == 1:
                out.append((p0[sel] + p1[sel] + p2[sel]) / 3)
                continue
            ii, jj = np.meshgrid(np.arange(kk + 1), np.arange(kk + 1), indexing='ij')
            m = (ii + jj) <= kk
            a, b = (ii[m] / kk)[None, :, None], (jj[m] / kk)[None, :, None]
            chunk = max(1, 400000 // a.shape[1])
            for c0 in range(0, len(sel), chunk):
                ss = sel[c0:c0 + chunk]
                pts = p0[ss][:, None] + a * (p1[ss] - p0[ss])[:, None] + b * (p2[ss] - p0[ss])[:, None]
                out.append(pts.reshape(-1, 3))
    return np.concatenate(out) if out else np.zeros((0, 3))


def bake_ao(targets, occluders=None, *, texel=0.03, count=64, reach=1.6, ground=0.0, ground_reach=1.0,
            ground_dark=0.6, strength=1.0, floor=0.22):
    """Ambient occlusion into the vertex colours of `targets` (Surfaces, changed in place): for
    `count` directions round the sphere the occluders are drawn into a height map seen from that
    direction (texel metres), and a vertex is shaded by the share of its sky - weighted by how
    squarely it faces each direction - that something within `reach` hides. Below the horizon
    the ground (y = ground; None for none) hides what is within `ground_reach` of it, darkening
    wheels, skirts and the bottom of every wall."""
    targets = [s for s in flat(targets) if len(s.P)]
    if not targets:
        return
    occ = targets if occluders is None else [s for s in flat(occluders) if len(s.P)]
    pts = _surface_points(occ, texel * 0.7)
    V = np.concatenate([s.P for s in targets])
    Nv = unit(np.concatenate([s.N for s in targets]))
    Vb = V + Nv * (texel * 1.5)
    vis = np.zeros(len(V))
    wsum = np.zeros(len(V))
    for d in directions(count):
        w = np.clip(Nv @ d, 0.0, None)
        live = np.nonzero(w > 1e-3)[0]
        if not len(live):
            continue
        e1 = unit(np.cross(d, [0.0, 0.0, 1.0] if abs(d[2]) < 0.9 else [1.0, 0.0, 0.0]))
        e2 = np.cross(d, e1)
        Vl = Vb[live]
        pu, pv = pts @ e1, pts @ e2
        tu, tv = Vl @ e1, Vl @ e2
        u0, v0 = min(pu.min(), tu.min()), min(pv.min(), tv.min())
        nu = int((max(pu.max(), tu.max()) - u0) / texel) + 3
        nv = int((max(pv.max(), tv.max()) - v0) / texel) + 3
        if nu * nv > 60_000_000:
            raise ValueError('bake_ao: too much ground for this texel; bake the parts separately')
        buf = np.full(nu * nv, -np.inf)
        np.maximum.at(buf, ((pu - u0) / texel).astype(np.int64) * nv + ((pv - v0) / texel).astype(np.int64), pts @ d)
        buf = buf.reshape(nu, nv)
        b2 = buf.copy()
        b2[1:] = np.maximum(b2[1:], buf[:-1])
        b2[:-1] = np.maximum(b2[:-1], buf[1:])
        b3 = b2.copy()
        b3[:, 1:] = np.maximum(b3[:, 1:], b2[:, :-1])
        b3[:, :-1] = np.maximum(b3[:, :-1], b2[:, 1:])
        top = b3[((tu - u0) / texel).astype(np.int64), ((tv - v0) / texel).astype(np.int64)]
        gap = top - Vl @ d
        o = np.where(gap > texel, np.clip((reach - gap) / (0.6 * reach), 0.0, 1.0), 0.0)
        if ground is not None and d[1] < -1e-3:
            dist = np.maximum(Vl[:, 1] - ground, 0.0) / (-d[1])
            o = np.maximum(o, ground_dark * np.clip(1.0 - dist / ground_reach, 0.0, 1.0))
        vis[live] += w[live] * (1.0 - o)
        wsum[live] += w[live]
    ao = vis / np.maximum(wsum, 1e-9)
    ao = np.clip(1.0 - strength * (1.0 - ao), floor, 1.0)
    k = 0
    for s in targets:
        m = len(s.P)
        C = np.ones((m, 3)) if s.C is None else s.C
        s.C = C * ao[k:k + m, None]
        k += m


def grime(surfaces, *, ground=0.0, height=0.9, colour=(0.82, 0.74, 0.62), amount=0.55):
    """Mud and dust thrown up from the ground: lower vertices tinted toward `colour`."""
    tint = 1.0 - np.asarray(colour, float)
    for s in flat(surfaces):
        t = smoothstep(height, 0.0, s.P[:, 1] - ground)
        C = np.ones((len(s.P), 3)) if s.C is None else s.C
        s.C = C * (1.0 - amount * t[:, None] * tint)


# ---- seamless paint ---------------------------------------------------------------------------

class Tile:
    """A seamless square texture being painted: colour (sRGB 0..1), height (for the normal map),
    roughness, metallic and occlusion, all wrapping at the edges so a model can repeat it over
    any distance. Noise comes from filtered white noise in the frequency domain, which wraps by
    construction."""

    def __init__(self, size, colour, *, rough=0.7, metal=0.0, seed=0, metres=1.0):
        self.n = int(size)
        self.ppm = self.n / float(metres)
        self.rng = np.random.default_rng(seed)
        self.color = np.empty((self.n, self.n, 3))
        self.color[:] = colour
        self.height = np.zeros((self.n, self.n))
        self.rough = np.full((self.n, self.n), float(rough))
        self.metal = np.full((self.n, self.n), float(metal))
        self.ao = np.ones((self.n, self.n))
        f = np.fft.fftfreq(self.n)
        self.fx, self.fy = f[None, :], f[:, None]

    def field(self, size_m, *, aspect=1.0, angle=0.0, octaves=1, gain=0.5):
        """Seamless noise, mean 0 and deviation 1, its features about size_m metres across
        (`aspect` times longer down the image, turned by `angle`)."""
        ca, sa = math.cos(angle), math.sin(angle)
        u = self.fx * ca + self.fy * sa
        v = -self.fx * sa + self.fy * ca
        total = np.zeros((self.n, self.n))
        amp = 1.0
        for k in range(octaves):
            c = max(size_m * self.ppm / 2 ** k, 1.0)
            env = np.exp(-((u * c) ** 2 + (v * c * aspect) ** 2) * 3.0)
            f = np.real(np.fft.ifft2(np.fft.fft2(self.rng.standard_normal((self.n, self.n))) * env))
            total += amp * f / (f.std() + 1e-12)
            amp *= gain
        return total / (total.std() + 1e-12)

    def warped(self, F, amount_m, size_m):
        """F sampled through a smooth displacement (organic outlines)."""
        n = self.n
        wx = self.field(size_m) * amount_m * self.ppm
        wy = self.field(size_m) * amount_m * self.ppm
        Y, X = np.mgrid[0:n, 0:n].astype(float)
        X, Y = X + wx, Y + wy
        x0, y0 = np.floor(X), np.floor(Y)
        fx, fy = X - x0, Y - y0
        x0, y0 = x0.astype(int) % n, y0.astype(int) % n
        x1, y1 = (x0 + 1) % n, (y0 + 1) % n
        return (F[y0, x0] * (1 - fx) * (1 - fy) + F[y0, x1] * fx * (1 - fy) + F[y1, x0] * (1 - fx) * fy
                + F[y1, x1] * fx * fy)

    def layer(self, mask, colour=None, *, rough=None, metal=None, height=None, ao=None):
        a = np.clip(mask, 0.0, 1.0)
        if colour is not None:
            self.color = self.color * (1 - a[..., None]) + np.asarray(colour, float) * a[..., None]
        if rough is not None:
            self.rough = self.rough * (1 - a) + rough * a
        if metal is not None:
            self.metal = self.metal * (1 - a) + metal * a
        if height is not None:
            self.height = self.height + height * a
        if ao is not None:
            self.ao = self.ao * (1 - a) + ao * a
        return self

    def lines(self, period_px, axis, width=1.2, phase=0.0):
        """Straight lines across the tile every period_px pixels (period_px divides the size)."""
        i = np.arange(self.n) + 0.5 - phase
        d = np.abs(((i + period_px / 2) % period_px) - period_px / 2)
        g = np.exp(-(d / width) ** 2)
        return np.broadcast_to(g[None, :] if axis == 'x' else g[:, None], (self.n, self.n))

    def images(self, normal_strength=1.0, quality=86, normal_scale=0.5):
        """(base colour, normal, occlusion-roughness-metallic) images; the normal map is kept at
        `normal_scale` of the size - its fine grain is what makes it the biggest image, and at the
        distances these models are seen from half the pixels carry the same relief."""
        h = self.height
        gx = (np.roll(h, -1, 1) - np.roll(h, 1, 1)) / 2
        gy = (np.roll(h, -1, 0) - np.roll(h, 1, 0)) / 2
        nrm = np.stack([-gx * normal_strength, gy * normal_strength, np.ones_like(h)], -1)
        nrm /= np.linalg.norm(nrm, axis=-1, keepdims=True)
        base = Image.fromarray(np.round(np.clip(self.color, 0, 1) * 255).astype(np.uint8))
        normal = Image.fromarray(np.round((nrm * 0.5 + 0.5) * 255).astype(np.uint8))
        if normal_scale < 1 and self.n >= 512:
            m = int(self.n * normal_scale)
            normal = normal.resize((m, m), Image.BOX)
        orm = np.stack([np.clip(self.ao, 0, 1), np.clip(self.rough, 0.04, 1), np.clip(self.metal, 0, 1)], -1)
        orm = Image.fromarray(np.round(orm * 255).astype(np.uint8))
        return {'base': encode_image(base, quality=quality), 'normal': encode_image(normal, quality=90),
                'orm': encode_image(orm, quality=quality)}


SCHEMES = {
    # base, then blotches (colour, size m, threshold in deviations): a generic three-tone forest
    # scheme and a plain faded olive. Neither is any army's pattern.
    'woodland': ((0.375, 0.39, 0.255), (((0.205, 0.235, 0.155), 0.55, 0.35), ((0.335, 0.295, 0.215), 0.45, 0.85))),
    'olive': ((0.36, 0.375, 0.245), ()),
}


def paint_tile(seed, scheme='woodland', *, dust=0.0, size=1024, metres=4.0):
    base, blotches = SCHEMES[scheme]
    t = Tile(size, base, rough=0.74, seed=seed, metres=metres)
    for colour, size_m, thresh in blotches:
        f = t.warped(t.field(size_m, octaves=2, gain=0.35), 0.12, size_m * 0.35)
        t.layer(smoothstep(thresh - 0.025, thresh + 0.025, f), colour)
    t.color *= (1 + 0.035 * t.field(1.0, octaves=3))[..., None]
    fade = smoothstep(0.2, 1.8, t.field(0.9, octaves=2)) * 0.25
    grey = t.color.mean(-1, keepdims=True) * np.array([1.03, 1.0, 0.93]) + 0.03
    t.color = t.color * (1 - fade[..., None]) + grey * fade[..., None]
    veil = np.clip(0.08 + dust + 0.07 * t.field(0.5, octaves=3) + 0.06 * t.field(0.06, aspect=7), 0, 1)
    t.layer(veil, (0.55, 0.50, 0.41), rough=0.88)
    streak = smoothstep(1.2, 2.3, t.field(0.03, aspect=14, octaves=2)) * smoothstep(-0.3, 0.9, t.field(0.6))
    t.layer(streak * 0.4, (0.17, 0.16, 0.13), rough=0.74)
    hf = t.field(0.01, octaves=2)
    zone = t.field(0.4, octaves=2)
    t.layer(smoothstep(2.4, 2.6, hf + 0.55 * zone), (0.20, 0.18, 0.15), rough=0.62, height=-1.0)
    t.layer(smoothstep(2.85, 3.05, hf + 0.55 * zone), (0.43, 0.42, 0.40), rough=0.45, metal=0.5)
    for ang in (0.5, 2.1):
        sc = t.field(0.22, aspect=9, angle=ang)
        line = np.exp(-(sc / 0.035) ** 2) * smoothstep(1.0, 1.8, t.field(0.35))
        t.layer(line * 0.4, (0.52, 0.50, 0.44), rough=0.5, height=-0.3)
    t.height += 0.06 * t.field(0.005)
    t.rough += 0.05 * t.field(0.3, octaves=2)
    return t.images()


def steel_tile(seed, *, size=512, metres=1.5, worn=False):
    t = Tile(size, (0.235, 0.24, 0.23) if not worn else (0.19, 0.18, 0.17), rough=0.5, metal=0.6, seed=seed,
             metres=metres)
    t.color *= (1 + 0.06 * t.field(0.3, octaves=3))[..., None]
    t.layer(smoothstep(0.2, 1.6, t.field(0.25, octaves=2)) * 0.6, (0.11, 0.105, 0.095), rough=0.62)
    rust = smoothstep(1.4 if worn else 1.8, 2.3, t.field(0.03, octaves=2) + 0.5 * t.field(0.4))
    t.layer(rust * 0.85, (0.36, 0.21, 0.11), rough=0.88, metal=0.1, height=0.4)
    for ang in (0.3, 1.9):
        sc = t.field(0.2, aspect=10, angle=ang)
        t.layer(np.exp(-(sc / 0.04) ** 2) * 0.45, (0.56, 0.56, 0.54), rough=0.28, metal=0.95)
    t.layer(np.clip((0.3 if worn else 0.14) + 0.12 * t.field(0.4, octaves=2), 0, 1), (0.47, 0.43, 0.36),
            rough=0.9, metal=0.0)
    t.height += 0.25 * t.field(0.008)
    return t.images()


def tyre_tile(seed, *, size=512, metres=1.2):
    t = Tile(size, (0.07, 0.07, 0.068), rough=0.88, seed=seed, metres=metres)
    t.color *= (1 + 0.12 * t.field(0.2, octaves=3))[..., None]
    t.layer(np.clip(0.28 + 0.16 * t.field(0.3, octaves=3), 0, 1), (0.41, 0.38, 0.33), rough=0.95)
    t.layer(smoothstep(0.7, 1.7, t.field(0.1, octaves=2)) * 0.85, (0.26, 0.21, 0.155), rough=0.92, height=0.5)
    t.height += 0.3 * t.field(0.01)
    return t.images()


def canvas_tile(seed, *, colour=(0.37, 0.37, 0.245), size=512, metres=2.0):
    t = Tile(size, colour, rough=0.92, seed=seed, metres=metres)
    t.color *= (1 + 0.06 * t.field(0.4, octaves=3))[..., None]
    t.height += 2.2 * t.field(0.22, aspect=3.0, octaves=2) + 0.25 * t.field(0.004)
    t.layer(smoothstep(0.5, 1.8, t.field(0.3, octaves=2)) * 0.35, (0.24, 0.24, 0.17))
    t.layer(np.clip(0.12 + 0.1 * t.field(0.5, octaves=2), 0, 1), (0.55, 0.51, 0.42), rough=0.95)
    t.layer(smoothstep(1.3, 2.4, t.field(0.03, aspect=10)) * 0.3, (0.2, 0.19, 0.15))
    return t.images(normal_strength=0.8)


def concrete_tile(seed, *, size=1024, metres=4.0):
    t = Tile(size, (0.56, 0.55, 0.51), rough=0.9, seed=seed, metres=metres)
    t.color *= (1 + 0.05 * t.field(0.8, octaves=3) + 0.03 * t.field(0.05))[..., None]
    t.layer(smoothstep(1.4, 2.2, t.field(0.004)) * 0.6, (0.38, 0.37, 0.35), height=-0.6)
    t.layer(smoothstep(1.6, 2.3, t.field(0.006)) * 0.5, (0.7, 0.69, 0.66))
    t.layer(t.lines(size // 4, 'y', 1.6) * 0.5, (0.36, 0.35, 0.33), height=-1.2)
    t.layer(t.lines(size // 2, 'x', 1.4) * 0.35, (0.4, 0.39, 0.37), height=-0.8)
    st = smoothstep(0.8, 2.2, t.field(0.05, aspect=16, octaves=2)) * smoothstep(-0.2, 1.0, t.field(0.7))
    t.layer(st * 0.45, (0.27, 0.27, 0.25), rough=0.85)
    rust = smoothstep(1.9, 2.6, t.field(0.025, aspect=18)) * smoothstep(1.0, 1.6, t.field(0.5))
    t.layer(rust * 0.5, (0.45, 0.30, 0.17))
    moss = smoothstep(0.9, 1.9, t.field(0.5, octaves=3))
    t.layer(moss * 0.45, (0.27, 0.31, 0.17), rough=0.95)
    crack = np.exp(-(t.field(0.3, octaves=2) / 0.02) ** 2) * smoothstep(1.2, 1.8, t.field(0.6))
    t.layer(crack * 0.7, (0.25, 0.24, 0.22), height=-0.8)
    t.height += 0.35 * t.field(0.006)
    return t.images()


def ground_tile(seed, *, grass=0.6, size=1024, metres=8.0):
    t = Tile(size, (0.42, 0.355, 0.26), rough=0.95, seed=seed, metres=metres)
    t.color *= (1 + 0.09 * t.field(1.2, octaves=3))[..., None]
    t.layer(smoothstep(0.3, 1.6, t.field(0.6, octaves=2)) * 0.5, (0.31, 0.26, 0.19))
    peb = smoothstep(1.9, 2.3, t.field(0.012, octaves=2))
    t.layer(peb * 0.8, (0.6, 0.58, 0.53), rough=0.7, height=1.2)
    if grass > 0:
        g = smoothstep(-0.6, 0.6, t.field(0.9, octaves=3) + 1.4 * (grass - 0.5))
        blade = t.field(0.008, aspect=3.0, octaves=2)
        tone = 0.5 + 0.5 * np.tanh(t.field(0.4, octaves=2))
        green = np.stack([0.27 + 0.10 * tone, 0.32 + 0.07 * tone, 0.15 + 0.03 * tone], -1)
        green = green * (1 + 0.18 * blade)[..., None]
        t.color = t.color * (1 - g[..., None] * 0.92) + green * (g[..., None] * 0.92)
        t.height += 0.6 * g * blade
        dry = smoothstep(0.8, 1.8, t.field(0.5)) * g
        t.layer(dry * 0.5, (0.52, 0.48, 0.30))
    t.height += 0.4 * t.field(0.02, octaves=2)
    return t.images()


def sandbag_tile(seed, *, size=512, metres=1.2):
    t = Tile(size, (0.50, 0.46, 0.33), rough=0.93, seed=seed, metres=metres)
    t.color *= (1 + 0.1 * t.field(0.3, octaves=3))[..., None]
    t.layer(smoothstep(0.0, 1.5, t.field(0.25)) * 0.5, (0.40, 0.40, 0.27))
    t.height += 0.15 * (np.sin(np.arange(size) * TAU / 4)[None, :] + np.sin(np.arange(size) * TAU / 4)[:, None])
    t.height += 1.5 * t.field(0.08, octaves=2)
    t.layer(smoothstep(0.6, 1.8, t.field(0.15, octaves=2)) * 0.5, (0.36, 0.30, 0.21), rough=0.95)
    return t.images(normal_strength=0.6)


def wood_tile(seed, *, size=512, metres=1.2):
    t = Tile(size, (0.43, 0.35, 0.24), rough=0.82, seed=seed, metres=metres)
    grain = t.field(0.06, aspect=0.08, octaves=2)
    t.color *= (1 + 0.12 * grain)[..., None]
    t.layer(t.lines(size // 8, 'y', 1.3), (0.16, 0.13, 0.09), height=-1.2)
    t.layer(smoothstep(0.4, 1.6, t.field(0.3, octaves=2)) * 0.45, (0.37, 0.36, 0.33), rough=0.9)
    t.height += 0.4 * grain
    return t.images()


def radome_tile(seed, *, size=512, metres=2.0):
    t = Tile(size, (0.74, 0.73, 0.66), rough=0.48, seed=seed, metres=metres)
    t.color *= (1 + 0.03 * t.field(0.5, octaves=2))[..., None]
    t.layer(smoothstep(1.0, 2.2, t.field(0.04, aspect=12, octaves=2)) * 0.35, (0.45, 0.43, 0.37), rough=0.6)
    t.layer(np.clip(0.12 + 0.1 * t.field(0.4, octaves=2), 0, 1), (0.57, 0.53, 0.44), rough=0.8)
    return t.images(normal_strength=0.5)


def net_tile(seed, *, size=512, metres=2.0):
    t = Tile(size, (0.3, 0.33, 0.2), seed=seed, metres=metres)
    leaf = t.warped(t.field(0.03, octaves=2), 0.02, 0.03)
    a = smoothstep(0.1, 0.3, leaf)
    tone = t.field(0.12, octaves=2)
    pal = [(0.15, 0.19, 0.10), (0.25, 0.28, 0.15), (0.29, 0.25, 0.16), (0.20, 0.23, 0.12)]
    idx = np.clip(((tone + 2) / 4 * len(pal)).astype(int), 0, len(pal) - 1)
    col = np.array(pal)[idx] * (1 + 0.2 * t.field(0.01) + 0.25 * leaf.clip(0, 2) / 2)[..., None]
    mesh = np.maximum(t.lines(size // 32, 'x', 0.6), t.lines(size // 32, 'y', 0.6))
    a = np.maximum(a, mesh * 0.75)
    col = col * (1 - mesh[..., None] * 0.5)
    rgba = np.zeros((size, size, 4), np.uint8)
    rgba[..., :3] = np.round(np.clip(col, 0, 1) * 255)
    rgba[..., 3] = np.round(np.clip(a, 0, 1) * 255)
    return encode_image(Image.fromarray(rgba, 'RGBA'), 'png')


_CACHE: dict = {}


def _cached(key, make):
    if key not in _CACHE:
        _CACHE[key] = make()
    return _CACHE[key]


def materials():
    """The kit's materials (name -> Gltf material spec, `tile` metres), drawn once per process.
    `mask` marks cut-out materials (alphaMode MASK, see finish())."""
    if 'materials' in _CACHE:
        return dict(_CACHE['materials'])
    m = {}

    def textured(name, tile, make, **spec):
        m[name] = dict(color=(1.0, 1.0, 1.0), metallic=1.0, roughness=1.0, textures=_cached(name, make), **spec)
        TILE[name] = tile
    textured('paint', 4.0, lambda: paint_tile(21, 'woodland'))
    textured('paint_olive', 4.0, lambda: paint_tile(22, 'olive'))
    textured('paint_dusty', 4.0, lambda: paint_tile(23, 'woodland', dust=0.3))
    textured('steel', 1.5, lambda: steel_tile(24))
    textured('track', 1.0, lambda: steel_tile(25, metres=1.0, worn=True))
    textured('tyre', 1.2, lambda: tyre_tile(26))
    textured('canvas', 2.0, lambda: canvas_tile(27))
    textured('concrete', 4.0, lambda: concrete_tile(28))
    textured('soil', 8.0, lambda: ground_tile(29, grass=0.0))
    textured('grass', 8.0, lambda: ground_tile(30, grass=0.65))
    textured('sandbag', 1.2, lambda: sandbag_tile(31))
    textured('wood', 1.2, lambda: wood_tile(32))
    textured('radome', 2.0, lambda: radome_tile(33))
    m['net'] = dict(color=(1.0, 1.0, 1.0), roughness=0.95, metallic=0.0, double=True, mask=0.5,
                    textures={'base': _cached('net', lambda: net_tile(34))})
    TILE['net'] = 2.0
    m['decal'] = dict(color=(1.0, 1.0, 1.0), roughness=0.8, metallic=0.0, mask=0.5,
                      textures={'base': _cached('decal', _stencil_atlas)})
    m['shadow'] = dict(color=(1.0, 1.0, 1.0), roughness=1.0, metallic=0.0, blend=True,
                       textures={'base': _cached('shadow', _shadow_image)})
    m['glass'] = dict(color=(0.05, 0.065, 0.075), roughness=0.06, metallic=0.0)
    m['lamp'] = dict(color=(0.86, 0.86, 0.82), roughness=0.08)
    m['lamp_red'] = dict(color=(0.55, 0.04, 0.03), roughness=0.15)
    m['lamp_amber'] = dict(color=(0.85, 0.45, 0.05), roughness=0.15)
    m['black'] = dict(color=(0.03, 0.03, 0.03), roughness=0.75)
    m['chrome'] = dict(color=(0.78, 0.78, 0.76), roughness=0.18, metallic=0.9)
    m['antenna'] = dict(color=(0.16, 0.16, 0.15), roughness=0.45, metallic=0.5)
    m['cable'] = dict(color=(0.04, 0.04, 0.04), roughness=0.55)
    _CACHE['materials'] = m
    return dict(m)


def finish(gltf, mats):
    """After the meshes are written: cut-out materials (spec `mask`) to alphaMode MASK."""
    for mat in gltf.doc['materials']:
        spec = mats.get(mat['name'], {})
        if spec.get('mask'):
            mat['alphaMode'] = 'MASK'
            mat['alphaCutoff'] = float(spec['mask'])
    return gltf


# ---- trucks -----------------------------------------------------------------------------------

def truck(*, axles=(2.55, -0.75, -2.1), R=0.56, W=0.38, track=1.0, cab='bonnet', rear=-3.6, frame_top=None,
          spare=True, number=None, exhaust=1.0, paint='paint', lower='paint_dusty', seg=26):
    """A generic all-wheel-drive army truck facing +X, front axle first in `axles` (x), wheels of
    radius R and width W on a track of +-track (z). cab 'bonnet' (a long nose ahead of the cab)
    or 'cabover' (the cab over the front wheels). The load bed is left for the equipment it
    carries: the returned dict says where (deck_y, body_x0, body_x1, half_width).

    Returns (Parts, info)."""
    P = Parts()
    xf = axles[0]
    ft = 2 * R * 0.93 if frame_top is None else frame_top
    rail_z, rail_w, rail_h = 0.45, 0.09, 0.25
    front = xf + (1.05 if cab == 'bonnet' else 1.0)
    # frame, cross members, bumpers
    for s in (-1.0, 1.0):
        P.add(lower, rbox((rear, ft - rail_h, s * rail_z - rail_w / 2), (front - 0.12, ft, s * rail_z + rail_w / 2),
                          0.012, step=0.8))
    for x in np.linspace(rear + 0.08, front - 0.35, 6):
        P.add(lower, rbox((x - 0.045, ft - 0.21, -rail_z), (x + 0.045, ft - 0.05, rail_z), 0.01))
    P.add(paint, rbox((front - 0.12, 0.72, -1.2), (front + 0.08, 1.0, 1.2), 0.03, seg=2))
    for s in (-1.0, 1.0):
        hook = fillet_path([(front + 0.04, 0.83, s * 0.62 - 0.05), (front + 0.2, 0.83, s * 0.62 - 0.05),
                            (front + 0.2, 0.83, s * 0.62 + 0.05), (front + 0.04, 0.83, s * 0.62 + 0.05)], 0.04, 3)
        P.add('steel', tube(hook, 0.022, sides=7))
    P.add('steel', cylinder((front + 0.02, 0.86, -0.32), (front + 0.02, 0.86, 0.32), 0.12, seg=16, bevel=0.015))
    P.add(lower, rbox((rear - 0.06, 0.8, -1.08), (rear + 0.06, 0.98, 1.08), 0.02))
    P.add('steel', tube(fillet_path([(rear - 0.05, 0.82, -0.08), (rear - 0.22, 0.82, -0.08), (rear - 0.22, 0.82, 0.08),
                                     (rear - 0.05, 0.82, 0.08)], 0.05, 3), 0.025, sides=7))
    for s in (-1.0, 1.0):
        P.add('lamp_red', block((rear - 0.07, 0.9, s * 0.92), (0.03, 0.09, 0.16), 0.01))
        P.add('lamp_amber', block((rear - 0.07, 0.9, s * 0.74), (0.03, 0.07, 0.09), 0.01))
    # wheels, axles, springs, differentials
    for x in axles:
        for s in (-1.0, 1.0):
            w = wheel(R, W, seg=seg)
            P.merge(w.moved(None if s > 0 else MIRROR_Z, (x, R, s * track)))
        P.add(lower, cylinder((x, R, -track + 0.25), (x, R, track - 0.25), 0.07, seg=12))
        P.add(lower, revolve([(-0.28, 0.0), (-0.28, 0.1), (-0.16, 0.2), (0.12, 0.22), (0.22, 0.13), (0.24, 0.0)],
                             origin=(x, R, 0.05), axis=(1, 0, 0), seg=16, hard=[1], orient=False))
        for s in (-1.0, 1.0):
            for k in range(5):
                L = 1.15 - 0.17 * k
                y = R + 0.09 + 0.032 * k
                P.add('steel', block((x, y, s * rail_z), (L, 0.028, 0.08), 0.006))
            P.add('steel', block((x, R + 0.06, s * rail_z), (0.14, 0.08, 0.13), 0.01))
    # mudguards over the rear wheels, mudflaps behind them
    rx0, rx1 = min(axles[1:]) - R - 0.12, max(axles[1:]) + R + 0.12
    for s in (-1.0, 1.0):
        zg = (s * (track - W / 2 - 0.06), s * (track + W / 2 + 0.08))
        P.add(lower, rbox((rx0, 2 * R + 0.05, min(zg)), (rx1, 2 * R + 0.08, max(zg)), 0.01, step=0.6))
        for x in (rx0 + 0.15, rx1 - 0.15):
            P.add('steel', tube([(x, 2 * R + 0.05, s * 0.5), (x, 2 * R + 0.05, s * (track + W / 2))], 0.02, sides=6))
        P.add('tyre', block((rx0 - 0.05, 0.62, s * track), (0.02, 0.62, W + 0.12), 0.005))
    # cab
    hw = 1.13
    yb = ft + 0.07
    if cab == 'bonnet':
        cab_back, cowl = xf - 1.82, xf - 0.36
        roof = yb + 1.42
        side = [(cab_back, yb), (cowl + 0.03, yb), (cowl + 0.03, yb + 0.86), (cowl - 0.23, roof - 0.06),
                (cowl - 0.33, roof), (cab_back + 0.05, roof), (cab_back, roof - 0.06)]
        screen = ((cowl + 0.03, yb + 0.86), (cowl - 0.23, roof - 0.06))
        P.add(paint, rslab(side, -hw, hw, 0.05, seg=2, step=0.35))
        hood = []
        for x, top, half in ((cowl, yb + 0.86, 0.62), (front - 0.12, yb + 0.78, 0.56)):
            hood.append((x, [(-half, yb + 0.1), (half, yb + 0.1), (half, top - 0.12), (half - 0.12, top),
                             (-half + 0.12, top), (-half, top - 0.12)]))
        P.add(paint, rloft(hood, 0.04, seg=2, smooth_deg=30))
        P.add(paint, rbox((front - 0.17, yb + 0.06, -0.55), (front - 0.09, yb + 0.76, 0.55), 0.025, seg=2))
        P.add('black', rbox((front - 0.1, yb + 0.12, -0.45), (front - 0.07, yb + 0.68, 0.45)))
        for z in np.linspace(-0.4, 0.4, 9):
            P.add(paint, rbox((front - 0.1, yb + 0.13, z - 0.018), (front - 0.04, yb + 0.67, z + 0.018), 0.008))
        # front wings: arched over the wheel, a flat top running back to the cab, lamps on them
        for s in (-1.0, 1.0):
            z0, z1 = sorted((s * (track - W / 2 - 0.1), s * (track + W / 2 + 0.07)))
            arc = [(xf + (R + 0.1) * math.cos(a), R + (R + 0.1) * math.sin(a)) for a in np.linspace(0.12, 2.75, 12)]
            outer = [(xf + (R + 0.16) * math.cos(a), R + (R + 0.16) * math.sin(a)) for a in np.linspace(2.75, 0.12, 12)]
            P.add(paint, rslab(arc + outer, z0, z1, 0.02, smooth_deg=25))
            top_y = R + R + 0.16
            P.add(paint, rbox((cowl - 0.02, top_y - 0.04, z0), (xf + 0.75, top_y, z1), 0.02, step=0.5))
            P.add(paint, rbox((cowl - 0.02, yb - 0.05, min(z0, z1) if s > 0 else z1 - 0.03),
                              (cowl + 0.05, top_y, max(z0, z1) if s < 0 else z0 + 0.03), 0.01))
            P.merge(lamp((xf + 0.7, top_y + 0.13, s * track), (1, 0, 0), 0.11, guard=True))
            P.add(paint, cylinder((xf + 0.62, top_y - 0.02, s * track), (xf + 0.62, top_y + 0.07, s * track), 0.04, seg=8))
            P.merge(lamp((xf + 0.74, top_y + 0.02, s * (track + 0.3)), (1, 0, 0), 0.035, depth=0.05, lens='lamp_amber'))
            P.add(paint, block((xf + 0.35, top_y + 0.01, s * (track + 0.42)), (0.5, 0.02, 0.06), 0.008))
    else:
        cab_back, front_face = xf - 0.95, front - 0.05
        roof = yb + 1.75
        notch = [(xf + (R + 0.1) * math.cos(a), R + (R + 0.1) * math.sin(a)) for a in np.linspace(2.62, 0.52, 12)]
        side = [(cab_back, yb + 0.45), (cab_back + 0.05, yb - 0.25)] + [(p[0], max(p[1], yb - 0.25)) for p in notch] + \
               [(front_face, yb - 0.25), (front_face, yb + 0.95), (front_face - 0.18, roof - 0.08),
                (front_face - 0.26, roof), (cab_back + 0.05, roof), (cab_back, roof - 0.06)]
        screen = ((front_face, yb + 0.95), (front_face - 0.18, roof - 0.08))
        cowl = front_face
        P.add(paint, rslab(side, -hw, hw, 0.05, seg=2, step=0.35))
        P.add('black', rbox((front_face, yb + 0.25, -0.75), (front_face + 0.02, yb + 0.75, 0.75)))
        for y in np.linspace(yb + 0.3, yb + 0.7, 6):
            P.add(paint, rbox((front_face + 0.005, y - 0.022, -0.74), (front_face + 0.045, y + 0.022, 0.74), 0.01))
        for s in (-1.0, 1.0):
            P.merge(lamp((front + 0.06, 0.96, s * 0.9), (1, 0, 0), 0.08, depth=0.08))
            P.merge(lamp((front + 0.06, 0.96, s * 0.66), (1, 0, 0), 0.04, depth=0.05, lens='lamp_amber'))
            P.add(paint, rbox((xf - R - 0.1, yb - 0.25, s * hw - 0.06), (xf + R + 0.1, yb - 0.18, s * hw + 0.03 * s), 0.01))
    # glass: windscreen in two panes, door and back windows
    (ax_, ay_), (bx_, by_) = screen
    tvec = unit(np.array([bx_ - ax_, by_ - ay_, 0.0]))
    nvec = unit(np.array([tvec[1], -tvec[0], 0.0]))
    nvec = nvec if nvec[0] > 0 else -nvec
    L = float(np.hypot(bx_ - ax_, by_ - ay_))
    base = np.array([ax_, ay_, 0.0]) + nvec * 0.004
    for za, zb in ((-hw + 0.1, -0.05), (0.05, hw - 0.1)):
        c0, c1 = base + tvec * 0.07, base + tvec * (L - 0.06)
        P.add('glass', quad([c0 + (0, 0, za), c0 + (0, 0, zb), c1 + (0, 0, zb), c1 + (0, 0, za)], nvec))
        P.add('black', tube([c0 + (0, 0, za + 0.02) + nvec * 0.01, c1 + (0, 0, za + 0.06) + nvec * 0.01], 0.008, sides=5))
    ws_top = screen[1]
    for s in (-1.0, 1.0):
        z = s * (hw + 0.004)
        n3 = np.array([0.0, 0.0, s])
        y0w, y1w = ws_top[1] - 0.62, ws_top[1] - 0.1
        xw1 = (screen[0][0] + (screen[1][0] - screen[0][0]) * (y0w - screen[0][1]) / (screen[1][1] - screen[0][1])) - 0.1
        xw1b = ws_top[0] - 0.1
        xw0 = cab_back + 0.55
        P.add('glass', quad([(xw0, y0w, z), (xw1, y0w, z), (xw1b, y1w, z), (xw0, y1w, z)], n3))
        P.add('glass', quad([(cab_back + 0.12, y0w, z), (cab_back + 0.42, y0w, z), (cab_back + 0.42, y1w, z),
                             (cab_back + 0.12, y1w, z)], n3))
        door = [(cab_back + 0.48, yb + 0.04, z), (cowl - 0.03, yb + 0.04, z), (cowl - 0.03, screen[0][1] - 0.02, z),
                (xw1b + 0.04, roof - 0.07, z), (cab_back + 0.48, roof - 0.07, z), (cab_back + 0.48, yb + 0.04, z)]
        P.merge(stripe(door, n3, 0.01))
        P.merge(handle((cab_back + 0.62, yb + 0.72, z), (cab_back + 0.78, yb + 0.72, z), n3, stand=0.03, r=0.01))
        for y in (yb + 0.25, roof - 0.35):
            P.merge(hinge((cowl - 0.05, y, z + s * 0.015), (0, 1, 0), 0.1, 0.014, material=paint))
        for k, y in enumerate((0.55, 0.85)):
            P.add('steel', rbox((cab_back + 0.55, y - 0.02, s * hw - 0.2), (cab_back + 1.05, y + 0.02, s * hw + s * 0.04),
                                0.008))
        P.add('steel', tube([(cab_back + 0.5, 0.5, s * (hw - 0.05)), (cab_back + 0.5, 0.95, s * (hw + 0.02))], 0.015,
                            sides=6))
        arm0 = np.array([ws_top[0] + 0.05, ws_top[1] - 0.4, s * (hw - 0.05)])
        arm1 = arm0 + (0.12, -0.05, s * 0.36)
        P.add('steel', tube(fillet_path([arm0, arm0 + (0.0, 0.0, s * 0.18), arm1], 0.06), 0.013, sides=6))
        P.add('black', block(arm1 + (0.0, 0.0, 0.0), (0.05, 0.3, 0.2), 0.02))
        P.add('glass', quad([arm1 + (-0.027, -0.13, -0.08), arm1 + (-0.027, -0.13, 0.08), arm1 + (-0.027, 0.13, 0.08),
                             arm1 + (-0.027, 0.13, -0.08)], (-1, 0, 0)))
        if number:
            P.merge(stencil(number, (cab_back + 0.75 if cab == 'bonnet' else cab_back + 0.95, yb + 0.42, z + s * 0.002),
                            n3, height=0.2))
    P.add('glass', quad([(cab_back - 0.004, roof - 0.55, -0.45), (cab_back - 0.004, roof - 0.55, 0.45),
                         (cab_back - 0.004, roof - 0.18, 0.45), (cab_back - 0.004, roof - 0.18, -0.45)], (-1, 0, 0)))
    P.add(paint, rbox((cab_back + 0.4, roof - 0.01, -0.36), (cab_back + 1.0, roof + 0.06, 0.36), 0.025, seg=2))
    P.merge(hinge((cab_back + 0.4, roof + 0.03, 0.0), (0, 0, 1), 0.5, 0.018, material=paint))
    P.add(paint, cylinder((cab_back + 0.12, roof, -hw + 0.15), (cab_back + 0.12, roof + 0.08, -hw + 0.15), 0.05, seg=10))
    P.add('antenna', tube([(cab_back + 0.12, roof + 0.08, -hw + 0.15), (cab_back + 0.1, roof + 2.6, -hw + 0.17)],
                          0.006, sides=5))
    # behind the cab: spare wheel, exhaust stack, fuel tank, battery and tool boxes, air tanks
    body_x1 = cab_back - 0.12
    if spare:
        sw = wheel(R, W, seg=seg).moved(ry(-math.pi / 2), (cab_back - 0.38, ft + R + 0.05, 0.0))
        P.merge(sw)
        P.add(lower, rbox((cab_back - 0.62, ft, -0.55), (cab_back - 0.14, ft + 0.06, 0.55), 0.01))
        P.add('steel', rbox((cab_back - 0.18, ft, -0.5), (cab_back - 0.12, ft + 1.25, -0.44), 0.01))
        P.add('steel', rbox((cab_back - 0.18, ft, 0.44), (cab_back - 0.12, ft + 1.25, 0.5), 0.01))
        body_x1 = cab_back - 0.66
    ze = exhaust * (hw - 0.1)
    xe = cab_back - 0.1 if not spare else cab_back - 0.08
    P.add('steel', cylinder((xe, yb - 0.3, ze), (xe, roof + 0.32, ze), 0.055, seg=12, caps=(True, False)))
    P.add('black', cylinder((xe, roof + 0.32, ze), (xe, roof + 0.3, ze), 0.045, seg=12))
    P.add(paint, cylinder((xe, yb + 0.35, ze), (xe, roof - 0.15, ze), 0.085, seg=12, bevel=0.01))
    P.add('steel', cylinder((xe + 0.02, roof + 0.32, ze), (xe + 0.1, roof + 0.36, ze), 0.06, seg=12))
    zt = -exhaust * 0.84
    x_t1 = min(cab_back + 0.35, xf - R - 0.15)
    x_t0 = max(x_t1 - 1.05, axles[1] + R + 0.15)
    if x_t1 - x_t0 > 0.4:
        P.add(paint, cylinder((x_t0, 0.82, zt), (x_t1, 0.82, zt), 0.24, seg=18, bevel=0.03))
        for x in (x_t0 + 0.2, x_t1 - 0.2):
            ring = [(x, 0.82 + 0.255 * math.cos(a), zt + 0.255 * math.sin(a)) for a in np.linspace(0, TAU, 25)]
            P.add('steel', tube(ring, 0.012, sides=5, closed=True))
        P.add('steel', cylinder((x_t1 - 0.25, 1.06, zt), (x_t1 - 0.25, 1.1, zt), 0.05, seg=10))
        zb = exhaust * 0.84
        P.add(paint, rbox((x_t0 + 0.05, 0.62, zb - 0.2), (x_t0 + 0.65, 1.02, zb + 0.2), 0.02, seg=2))
        P.merge(handle((x_t0 + 0.2, 0.9, zb + exhaust * 0.205), (x_t0 + 0.5, 0.9, zb + exhaust * 0.205),
                       (0, 0, exhaust), stand=0.02, r=0.008))
    for s in (-1.0, 1.0):
        P.add(paint, cylinder((axles[1] + R + 0.2, 0.7, s * 0.2), (min(axles[1] + R + 0.8, x_t1), 0.7, s * 0.2),
                              0.09, seg=12, bevel=0.02))
    info = dict(deck_y=ft, body_x0=rear, body_x1=body_x1, half_width=1.22, cab_back=cab_back, roof=roof,
                frame_top=ft, track=track, R=R)
    return P, info


def shelter(x0, x1, y0, y1, half, *, r=0.05, door='rear', ladder=True, conditioner=True, paint='paint',
            number=None):
    """A box body for electronics on a deck from x0 to x1 (y0 its floor): bevelled walls on a
    base frame, a gutter round the roof, a door with hinges and a folding step, louvres, an air
    conditioner on the front wall, corner fittings and roof rails."""
    P = Parts()
    P.add(paint, rbox((x0, y0 + 0.1, -half), (x1, y1, half), r, seg=2, step=0.5))
    P.add('paint_dusty', rbox((x0 + 0.04, y0, -half + 0.05), (x1 - 0.04, y0 + 0.1, half - 0.05), 0.01))
    for x in np.linspace(x0 + 0.3, x1 - 0.3, max(2, int((x1 - x0) / 0.9))):
        for s in (-1.0, 1.0):
            P.add(paint, rbox((x - 0.035, y0 + 0.14, s * half - 0.02), (x + 0.035, y1 - 0.08, s * half + s * 0.012), 0.008))
    for s in (-1.0, 1.0):
        P.add(paint, rbox((x0 - 0.02, y1 - 0.06, s * half - 0.03 * (1 - s) / 2 - 0.0), (x1 + 0.02, y1 - 0.02,
                          s * (half + 0.03)), 0.008))
    for x in (x0, x1):
        for y in (y0 + 0.1, y1):
            for s in (-1.0, 1.0):
                P.add('steel', block((x, y - 0.05 if y == y1 else y + 0.05, s * half), (0.16, 0.1, 0.16), 0.015))
    if door == 'rear':
        n3 = np.array([-1.0, 0.0, 0.0])
        xd = x0 - 0.004
        zc = 0.0
        door_pts = [(xd, y0 + 0.2, zc - 0.42), (xd, y0 + 0.2, zc + 0.42), (xd, y1 - 0.25, zc + 0.42),
                    (xd, y1 - 0.25, zc - 0.42), (xd, y0 + 0.2, zc - 0.42)]
        P.merge(stripe(door_pts, n3, 0.012))
        for y in (y0 + 0.5, y1 - 0.55):
            P.merge(hinge((xd - 0.012, y, zc - 0.44), (0, 1, 0), 0.14, 0.018, material=paint))
        P.merge(handle((xd, y0 + 1.0, zc + 0.3), (xd, y0 + 1.25, zc + 0.3), n3, stand=0.04, r=0.012))
        if ladder:
            for k, y in enumerate(np.linspace(y0 - 0.55, y0 - 0.05, 3)):
                P.add('steel', rbox((x0 - 0.32, y - 0.02, -0.3), (x0 - 0.05, y + 0.02, 0.3), 0.006))
            for s in (-1.0, 1.0):
                P.add('steel', tube([(x0 - 0.05, y0 - 0.02, s * 0.32), (x0 - 0.3, y0 - 0.6, s * 0.32)], 0.018, sides=6))
                P.merge(handle((x0 - 0.01, y0 + 0.4, s * 0.55), (x0 - 0.01, y0 + 1.3, s * 0.55), n3, stand=0.06, r=0.014))
    for s in (-1.0, 1.0):
        for k in range(2):
            xc = x0 + (x1 - x0) * (0.3 + 0.4 * k)
            z = s * (half + 0.005)
            P.add('black', block((xc, y1 - 0.55, z), (0.42, 0.28, 0.012)))
            for j in range(6):
                P.add(paint, block((xc, y1 - 0.66 + j * 0.044, z + s * 0.012), (0.42, 0.012, 0.03), 0.004,
                                   R=rx(s * 0.6)))
    if conditioner:
        P.add(paint, rbox((x1, y1 - 0.85, -0.45), (x1 + 0.32, y1 - 0.2, 0.45), 0.03, seg=2))
        P.add('black', rbox((x1 + 0.32, y1 - 0.8, -0.38), (x1 + 0.335, y1 - 0.25, 0.38)))
        for z in np.linspace(-0.33, 0.33, 9):
            P.add(paint, rbox((x1 + 0.31, y1 - 0.8, z - 0.008), (x1 + 0.345, y1 - 0.25, z + 0.008), 0.003))
    for s in (-1.0, 1.0):
        P.add('steel', tube([(x0 + 0.2, y1 + 0.02, s * (half - 0.15)), (x0 + 0.2, y1 + 0.12, s * (half - 0.15)),
                             (x1 - 0.2, y1 + 0.12, s * (half - 0.15)), (x1 - 0.2, y1 + 0.02, s * (half - 0.15))],
                            0.016, sides=6))
    for k in range(3):
        P.add('black', cylinder((x1 - 0.004, y0 + 0.5 + 0.13 * k, 0.6), (x1 + 0.05, y0 + 0.5 + 0.13 * k, 0.6), 0.04,
                                seg=10))
    if number:
        for s in (-1.0, 1.0):
            P.merge(stencil(number, (x0 + 0.6, y1 - 0.4, s * (half + 0.015)), (0, 0, s), height=0.24))
    return P


def trailer(*, x=0.0, z=0.0, yaw=0.0, length=2.6, width=1.7, R=0.42, W=0.3, body_h=1.1, paint='paint',
            louvres=True):
    """A two-wheel trailer with a generator set on it, drawbar forward (+X before yaw)."""
    P = Parts()
    deck = 2 * R * 0.95
    P.add('paint_dusty', rbox((-length / 2, deck - 0.16, -0.5), (length / 2, deck, 0.5), 0.015))
    P.add(paint, rbox((-length / 2 + 0.05, deck, -width / 2 + 0.05), (length / 2 - 0.15, deck + body_h, width / 2 - 0.05),
                      0.04, seg=2, step=0.6))
    for s in (-1.0, 1.0):
        P.merge(wheel(R, W, rim=0.5, lugs=14, seg=22).moved(None if s > 0 else MIRROR_Z, (-0.1, R, s * (width / 2 + 0.12))))
        P.add('paint_dusty', rslab([((-0.1 + (R + 0.06) * math.cos(a)), R + (R + 0.06) * math.sin(a))
                                    for a in np.linspace(0.2, math.pi - 0.2, 10)] +
                                   [((-0.1 + (R + 0.1) * math.cos(a)), R + (R + 0.1) * math.sin(a))
                                    for a in np.linspace(math.pi - 0.2, 0.2, 10)],
                                   s * (width / 2 - 0.05), s * (width / 2 + 0.3), 0.01))
        if louvres:
            for j in range(7):
                P.add('black', block((0.1, deck + 0.3 + j * 0.08, s * (width / 2 - 0.045)), (0.9, 0.035, 0.01)))
        P.merge(stripe([(length / 2 - 0.5, deck + 0.15, s * (width / 2 - 0.046)),
                        (length / 2 - 0.5, deck + body_h - 0.15, s * (width / 2 - 0.046))], (0, 0, s), 0.01))
    P.add('steel', cylinder((-0.1, R, -width / 2), (-0.1, R, width / 2), 0.045, seg=10))
    bar = fillet_path([(length / 2 - 0.1, deck - 0.1, -0.45), (length / 2 + 1.2, 0.7, 0.0), (length / 2 - 0.1, deck - 0.1, 0.45)],
                      0.2, 3)
    P.add('paint_dusty', tube(bar, 0.04, sides=8))
    P.add('steel', tube(fillet_path([(length / 2 + 1.2, 0.7, -0.07), (length / 2 + 1.35, 0.7, -0.07),
                                     (length / 2 + 1.35, 0.7, 0.07), (length / 2 + 1.2, 0.7, 0.07)], 0.05, 3), 0.02, sides=6))
    P.add('steel', cylinder((length / 2 + 0.6, 0.0, 0.0), (length / 2 + 0.6, deck - 0.2, 0.0), 0.03, seg=8))
    P.add('steel', cylinder((-length / 2 + 0.4, deck + body_h, 0.4), (-length / 2 + 0.4, deck + body_h + 0.45, 0.4),
                            0.04, seg=10))
    for s in (-1.0, 1.0):
        P.add('steel', cylinder((-length / 2 + 0.15, 0.0, s * 0.45), (-length / 2 + 0.15, deck - 0.16, s * 0.45), 0.03,
                                seg=8))
    return P.moved(ry(yaw), (x, 0.0, z))
