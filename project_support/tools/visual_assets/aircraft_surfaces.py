"""Surfaces for procedural aircraft display models, and a glTF 2.0 binary writer.

Bodies are lofted from cross-sections, wings and tails from airfoil sections, round parts
are turned about an axis. Every surface carries texture coordinates and per-vertex normals,
and every triangle is wound to face the way its vertex normals point, so a single-sided
material shows its outside. Parts that are painted also get tangents, so their normal maps
read the same in every viewer (glTF's convention: +X along increasing u, +Y toward the top
of the image).

Used by build_mumt_uav_models.py. Nothing here knows about a particular aircraft.
"""
from __future__ import annotations

import io
import json
import math
import struct

import numpy as np
from PIL import Image


def unit(v):
    v = np.asarray(v, float)
    return v / np.maximum(np.linalg.norm(v, axis=-1, keepdims=True), 1e-12)


def srgb_to_linear(c):
    c = np.asarray(c, float)
    return np.where(c <= 0.04045, c / 12.92, ((c + 0.055) / 1.055) ** 2.4)


def cosine_spacing(n, start=0.0, end=1.0):
    t = 0.5 - 0.5 * np.cos(np.linspace(0.0, math.pi, n))
    return start + (end - start) * t


def pchip(xs, ys):
    """Monotone cubic through (xs, ys) (Fritsch-Carlson); level beyond the ends."""
    x = np.asarray(xs, float)
    y = np.asarray(ys, float)
    h = np.diff(x)
    d = np.diff(y) / h
    m = np.zeros_like(y)
    for k in range(1, len(x) - 1):
        if d[k - 1] * d[k] > 0:
            w1, w2 = 2 * h[k] + h[k - 1], h[k] + 2 * h[k - 1]
            m[k] = (w1 + w2) / (w1 / d[k - 1] + w2 / d[k])
    m[0], m[-1] = _end_slope(h[0], h[1] if len(h) > 1 else h[0], d[0], d[1] if len(d) > 1 else d[0]), \
        _end_slope(h[-1], h[-2] if len(h) > 1 else h[-1], d[-1], d[-2] if len(d) > 1 else d[-1])

    def f(q):
        q = np.clip(np.asarray(q, float), x[0], x[-1])
        k = np.clip(np.searchsorted(x, q, side='right') - 1, 0, len(x) - 2)
        t = (q - x[k]) / h[k]
        h00, h10 = (1 + 2 * t) * (1 - t) ** 2, t * (1 - t) ** 2
        h01, h11 = t * t * (3 - 2 * t), t * t * (t - 1)
        return h00 * y[k] + h10 * h[k] * m[k] + h01 * y[k + 1] + h11 * h[k] * m[k + 1]
    return f


def _end_slope(h0, h1, d0, d1):
    m = ((2 * h0 + h1) * d0 - h0 * d1) / (h0 + h1)
    if m * d0 <= 0:
        return 0.0
    if d0 * d1 <= 0 and abs(m) > abs(3 * d0):
        return 3 * d0
    return m


def table(rows):
    """{name: function of x} from rows of (x, a, b, ...) under a header row of names."""
    header, *data = rows
    xs = [r[0] for r in data]
    return {name: pchip(xs, [r[k] for r in data]) for k, name in enumerate(header) if k}


# ---- surfaces ----------------------------------------------------------------------------

class Surface:
    """Vertices (P, N, UV, optional colour C) and triangles of one part."""

    def __init__(self, P, N, UV, I, C=None):
        self.P = np.asarray(P, float).reshape(-1, 3)
        self.N = unit(np.asarray(N, float).reshape(-1, 3))
        self.UV = np.asarray(UV, float).reshape(-1, 2)
        self.I = np.asarray(I, np.int64).reshape(-1, 3)
        self.C = None if C is None else np.asarray(C, float).reshape(-1, 3)

    def transformed(self, R=np.eye(3), t=(0, 0, 0)):
        R = np.asarray(R, float)
        mirror = np.linalg.det(R) < 0
        I = self.I[:, ::-1] if mirror else self.I
        return Surface(self.P @ R.T + np.asarray(t, float), self.N @ R.T, self.UV, I, self.C)

    def mirrored_z(self, uv=None):
        """The same part on the other side (z -> -z); `uv` remaps its texture coordinates."""
        s = self.transformed(np.diag([1.0, 1.0, -1.0]))
        if uv is not None:
            s.UV = uv(s.P, s.UV)
        return s


def grid_normals(P, wrap=False):
    """Normals of a grid P[i, j] from its two directions of change, one-sided at open edges."""
    dPi = np.gradient(P, axis=0)
    if wrap:
        dPj = (np.roll(P, -1, axis=1) - np.roll(P, 1, axis=1)) / 2
    else:
        dPj = np.gradient(P, axis=1)
    N = np.cross(dPi, dPj)
    n = np.linalg.norm(N, axis=-1)
    # Rows collapsed to a point (a nose or a tip) take the normals of the row beside them.
    bad = n < 1e-12 * max(1.0, float(np.abs(P).max()))
    if bad.any():
        for i in range(P.shape[0]):
            if bad[i].all():
                k = i + 1 if i + 1 < P.shape[0] and not bad[i + 1].all() else i - 1
                N[i] = N[k] if k >= 0 else N[i]
            elif bad[i].any():
                N[i, bad[i]] = N[i, ~bad[i]].mean(axis=0)
    return unit(N)


def orient(N, P, outward):
    """Turn all normals over when they mostly point against `outward` (vectors at P)."""
    ref = outward(P) if callable(outward) else np.broadcast_to(np.asarray(outward, float), P.shape)
    return -N if float(np.sum(N * ref)) < 0 else N


def grid(P, UV, *, wrap=False, outward=None, N=None, C=None):
    """A surface over the grid P[i, j]; with `wrap` the last column joins the first (the
    texture seam is a duplicated column, so UV must have one more column than P)."""
    P = np.asarray(P, float)
    nu, nv = P.shape[:2]
    if N is None:
        N = grid_normals(P, wrap)
    if outward is not None:
        N = orient(N, P, outward)
    UV = np.asarray(UV, float)
    if C is not None:
        C = np.asarray(C, float)
    if wrap:
        P = np.concatenate([P, P[:, :1]], axis=1)
        N = np.concatenate([N, N[:, :1]], axis=1)
        if C is not None and C.shape[1] == nv:
            C = np.concatenate([C, C[:, :1]], axis=1)
        nv += 1
    if UV.shape[:2] != (nu, nv):
        raise ValueError(f'UV grid {UV.shape[:2]} does not match points {(nu, nv)}')
    idx = np.arange(nu * nv).reshape(nu, nv)
    a, b = idx[:-1, :-1].ravel(), idx[1:, :-1].ravel()
    c, d = idx[1:, 1:].ravel(), idx[:-1, 1:].ravel()
    I = np.concatenate([np.stack([a, b, c], 1), np.stack([a, c, d], 1)])
    return Surface(P, N, UV, I, None if C is None else C.reshape(-1, 3))


def fan(points, normal, uv, centre=None):
    """A flat cap over a closed ring of points."""
    points = np.asarray(points, float)
    centre = points.mean(axis=0) if centre is None else np.asarray(centre, float)
    P = np.vstack([centre, points])
    UVc = np.vstack([np.asarray(uv, float).mean(axis=0), uv])
    n = len(points)
    I = np.array([[0, 1 + k, 1 + (k + 1) % n] for k in range(n)])
    N = np.broadcast_to(unit(normal), P.shape)
    return Surface(P, N, UVc, I)


def lathe(xs, rs, *, origin=(0, 0, 0), axis=(1, 0, 0), up=(0, 1, 0), segments=32,
          u=None, v_turns=1.0, start_deg=0.0, C=None, inside=False):
    """A body turned about `axis` through `origin`: radius rs[i] at distance xs[i] along it.
    u: texture coordinate along the axis (defaults to the fraction of the length)."""
    xs = np.asarray(xs, float)
    rs = np.asarray(rs, float)
    ax = unit(axis)
    up = np.asarray(up, float)
    if np.linalg.norm(up - np.dot(up, ax) * ax) < 1e-6:
        up = np.array([1.0, 0.0, 0.0]) if abs(ax[0]) < 0.9 else np.array([0.0, 1.0, 0.0])
    e1 = unit(up - np.dot(up, ax) * ax)
    e2 = np.cross(ax, e1)
    th = np.radians(start_deg) + np.linspace(0, 2 * math.pi, segments, endpoint=False)
    ring = np.cos(th)[:, None] * e1 + np.sin(th)[:, None] * e2
    P = np.asarray(origin, float) + xs[:, None, None] * ax + rs[:, None, None] * ring[None]
    # Normals from the profile: d(r)/d(x) tilts them along the axis.
    dr = np.gradient(rs, xs) if len(xs) > 1 else np.zeros_like(rs)
    N = ring[None] - dr[:, None, None] * ax
    N = unit(np.broadcast_to(N, P.shape).copy())
    if inside:
        N = -N
    uu = (xs - xs[0]) / max(xs[-1] - xs[0], 1e-9) if u is None else np.asarray(u, float)
    vv = np.linspace(0, v_turns, segments + 1)
    UV = np.stack(np.meshgrid(uu, vv, indexing='ij'), axis=-1)
    if C is not None:
        C = np.broadcast_to(np.asarray(C, float).reshape(len(xs), 1, 3), (len(xs), segments, 3))
    return grid(P, UV, wrap=True, N=N, C=C)


def airfoil_thickness(x, t, le=1.0):
    """Half thickness of a symmetric NACA 4-digit section with a closed trailing edge, as a
    fraction of chord; `le` below 1 gives a sharper, fighter-like nose. The thickest point
    stays at t / 2 either way."""
    def shape(q):
        q = np.clip(q, 0.0, 1.0)
        return 0.2969 * le * np.sqrt(q) - 0.1260 * q - 0.3516 * q ** 2 + 0.2843 * q ** 3 - 0.1036 * q ** 4
    peak = shape(np.linspace(0, 1, 401)).max()
    return np.maximum(shape(x), 0.0) * (t / 2) / peak


def lifting_surface(sections, *, chord_points=24, span_steps=6, uv=None, le=1.0, tip_cap=True,
                    root_cap=False, chord_range=(0.0, 1.0)):
    """A wing, tail or blade through `sections`, each a dict with
        le    leading-edge point (x, y, z)
        chord chord length (m), along `cd` (default +X)
        t     thickness ratio
        n     the direction the upper surface faces (default +Y)
    The surface runs around the section from the lower trailing edge, over the leading edge,
    to the upper trailing edge, so the leading edge is smooth and the trailing edge sharp.
    `chord_range` keeps only that part of the chord (a wing box ahead of a hinge, or the
    control surface behind it); a cut is closed with a flat face.
    uv(points, upper) gives texture coordinates (default: the points' x and z).
    Returns a list of surfaces: upper, lower, the cut faces and the caps."""
    rows = []
    for a, b in zip(sections[:-1], sections[1:]):
        for k in range(span_steps):
            f = k / span_steps
            rows.append({key: _lerp(a, b, key, f) for key in ('le', 'chord', 't', 'n', 'cd')})
    last = sections[-1]
    rows.append({key: _lerp(last, last, key, 0.0) for key in ('le', 'chord', 't', 'n', 'cd')})
    c0, c1 = chord_range
    xc = c0 + (c1 - c0) * cosine_spacing(chord_points)
    lower, upper = [], []
    for row in rows:
        cd, n = unit(row['cd']), unit(row['n'])
        n = unit(n - np.dot(n, cd) * cd)
        yt = airfoil_thickness(xc, row['t'], le) * row['chord']
        base = np.asarray(row['le'], float) + xc[:, None] * row['chord'] * cd
        upper.append(base + yt[:, None] * n)
        lower.append(base - yt[:, None] * n)
    upper, lower = np.array(upper), np.array(lower)
    nvec = np.array([unit(r['n']) for r in rows])
    cdvec = np.array([unit(r['cd']) for r in rows])
    tex = uv or (lambda P, up: P[..., [0, 2]])
    if c0 <= 0.0:
        # One grid around the section for smooth normals at the leading edge.
        ring = np.concatenate([lower[:, ::-1], upper[:, 1:]], axis=1)
        N = grid_normals(ring)
        outward = np.concatenate([-np.ones(chord_points), np.ones(chord_points - 1)])
        if float(np.sum(N * (outward[None, :, None] * nvec[:, None, :]))) < 0:
            N = -N
        N_lower, N_upper = N[:, :chord_points][:, ::-1], N[:, chord_points - 1:]
    else:
        N_upper, N_lower = grid_normals(upper), grid_normals(lower)
        if float(np.sum(N_upper * nvec[:, None, :])) < 0:
            N_upper = -N_upper
        if float(np.sum(N_lower * nvec[:, None, :])) > 0:
            N_lower = -N_lower
    parts = [grid(upper, tex(upper, True), N=N_upper), grid(lower, tex(lower, False), N=N_lower)]
    for k, facing in ((0, -1.0), (-1, 1.0)):
        if (k == 0 and c0 > 0.0) or (k == -1 and c1 < 1.0):
            face = np.stack([lower[:, k], upper[:, k]], axis=1)
            normal = np.broadcast_to((facing * cdvec)[:, None, :], face.shape).copy()
            parts.append(grid(face, tex(face, True), N=normal))
    les = np.array([np.asarray(r['le'], float) for r in rows])
    for cap, k, out in ((tip_cap, -1, unit(les[-1] - les[-2])), (root_cap, 0, unit(les[0] - les[1]))):
        if cap:
            if c0 <= 0.0:
                loop = np.concatenate([lower[k][::-1], upper[k][1:-1]])
            else:
                loop = np.concatenate([lower[k][::-1], upper[k]])
            parts.append(fan(loop, out, tex(loop, True)))
    return parts


def section_at(sections, f):
    """The section a fraction f of the way along the leading edge from the first to the last."""
    les = np.array([np.asarray(s['le'], float) for s in sections])
    run = np.r_[0, np.cumsum(np.linalg.norm(np.diff(les, axis=0), axis=1))]
    at = f * run[-1]
    k = int(np.clip(np.searchsorted(run, at, side='right') - 1, 0, len(sections) - 2))
    g = (at - run[k]) / max(run[k + 1] - run[k], 1e-12)
    a, b = sections[k], sections[k + 1]
    out = {key: _lerp(a, b, key, g) for key in ('le', 'chord', 't', 'n', 'cd')}
    return out


def span_cut(sections, f0, f1):
    """The sections from fraction f0 to f1 of the span, keeping the ones in between."""
    les = np.array([np.asarray(s['le'], float) for s in sections])
    run = np.r_[0, np.cumsum(np.linalg.norm(np.diff(les, axis=0), axis=1))]
    frac = run / run[-1]
    inner = [s for s, f in zip(sections, frac) if f0 + 1e-9 < f < f1 - 1e-9]
    return [section_at(sections, f0)] + inner + [section_at(sections, f1)]


def hinge_line(sections, f0, f1, hinge):
    """End points of the hinge at chord fraction `hinge` from span fraction f0 to f1."""
    ends = []
    for f in (f0, f1):
        s = section_at(sections, f)
        ends.append(np.asarray(s['le'], float) + hinge * s['chord'] * unit(s['cd']))
    return ends


def _lerp(a, b, key, f):
    default = {'n': (0, 1, 0), 'cd': (1, 0, 0)}.get(key)
    va, vb = a.get(key, default), b.get(key, default)
    if isinstance(va, (int, float)):
        return va + (vb - va) * f
    return np.asarray(va, float) + (np.asarray(vb, float) - np.asarray(va, float)) * f


def loft(xs, section, patches, *, length=None, u0=0.0):
    """A body lofted through stations xs. section(x, s) returns (y, z) arrays for the
    section parameters s in [-0.5, 0.5] (0 on top, +-0.5 underneath, + to starboard); each
    patch (s0, s1, n) is one smooth sheet, and patches meet at creases. Texture coordinates:
    u = (x - u0) / length, v = 0.5 + s (the texture wraps under the body)."""
    xs = np.asarray(xs, float)
    length = (xs[-1] - xs[0]) if length is None else length
    ring = np.linspace(-0.5, 0.5, 65)
    cy = np.array([np.mean(section(x, ring)[0]) for x in xs])
    out = []
    for s0, s1, n in patches:
        whole = abs((s1 - s0) - 1.0) < 1e-9
        s = np.linspace(s0, s1, n + 1)[:-1] if whole else np.linspace(s0, s1, n)
        P = np.empty((len(xs), n, 3))
        for i, x in enumerate(xs):
            y, z = section(x, ((s + 0.5) % 1.0) - 0.5 if s1 > 0.5 else s)
            P[i, :, 0], P[i, :, 1], P[i, :, 2] = x, y, z
        sv = np.append(s, s1) if whole else s
        UV = np.stack(np.meshgrid((xs - u0) / length, 0.5 + sv, indexing='ij'), axis=-1)
        centre = np.stack([xs, cy, np.zeros_like(xs)], -1)[:, None, :]
        out.append(grid(P, UV, wrap=whole, outward=lambda P, c=centre: P - c))
    return out


def box(lo, hi, uv_scale=1.0):
    """An axis-aligned box with flat faces."""
    lo, hi = np.asarray(lo, float), np.asarray(hi, float)
    parts = []
    for axis in range(3):
        for side in (0, 1):
            n = np.zeros(3)
            n[axis] = 1 if side else -1
            a, b = [k for k in range(3) if k != axis]
            corners = []
            for ca, cb in ((0, 0), (1, 0), (1, 1), (0, 1)):
                p = np.empty(3)
                p[axis] = hi[axis] if side else lo[axis]
                p[a] = hi[a] if ca else lo[a]
                p[b] = hi[b] if cb else lo[b]
                corners.append(p)
            corners = np.array(corners)
            uv = np.stack([corners[:, a], corners[:, b]], 1) * uv_scale
            parts.append(Surface(corners, np.broadcast_to(n, (4, 3)), uv, [[0, 1, 2], [0, 2, 3]]))
    return parts


# ---- meshes and the glTF file ------------------------------------------------------------

class Mesh:
    """Surfaces gathered by material name."""

    def __init__(self):
        self.by_material: dict[str, list[Surface]] = {}

    def add(self, material, *surfaces):
        for s in surfaces:
            if isinstance(s, (list, tuple)):
                self.add(material, *s)
            else:
                self.by_material.setdefault(material, []).append(s)
        return self

    def primitives(self):
        for name, parts in self.by_material.items():
            P = np.concatenate([p.P for p in parts])
            N = np.concatenate([p.N for p in parts])
            UV = np.concatenate([p.UV for p in parts])
            has_colour = any(p.C is not None for p in parts)
            C = np.concatenate([p.C if p.C is not None else np.ones((len(p.P), 3)) for p in parts]) if has_colour else None
            offsets = np.cumsum([0] + [len(p.P) for p in parts[:-1]])
            I = np.concatenate([p.I + o for p, o in zip(parts, offsets)])
            I = facing(P, N, I)
            yield name, P, N, UV, C, I


def facing(P, N, I):
    """Wind each triangle to face the way its vertex normals point; drop empty ones."""
    p0, p1, p2 = P[I[:, 0]], P[I[:, 1]], P[I[:, 2]]
    fn = np.cross(p1 - p0, p2 - p0)
    area = np.linalg.norm(fn, axis=1)
    keep = area > 1e-12
    I, fn = I[keep], fn[keep]
    vn = N[I[:, 0]] + N[I[:, 1]] + N[I[:, 2]]
    back = np.sum(fn * vn, axis=1) < 0
    I = I.copy()
    I[back] = I[back][:, [0, 2, 1]]
    return I


def tangents(P, N, UV, I):
    """Per-vertex tangents (xyz, w) for glTF normal maps: xyz along increasing u, and the
    bitangent cross(N, T) * w toward the top of the image (decreasing v)."""
    T = np.zeros_like(P)
    B = np.zeros_like(P)
    p0, p1, p2 = P[I[:, 0]], P[I[:, 1]], P[I[:, 2]]
    t0, t1, t2 = UV[I[:, 0]], UV[I[:, 1]], UV[I[:, 2]]
    e1, e2 = p1 - p0, p2 - p0
    du1, dv1 = t1[:, 0] - t0[:, 0], -(t1[:, 1] - t0[:, 1])
    du2, dv2 = t2[:, 0] - t0[:, 0], -(t2[:, 1] - t0[:, 1])
    det = du1 * dv2 - du2 * dv1
    r = np.where(np.abs(det) > 1e-14, 1.0 / np.where(det == 0, 1, det), 0.0)
    ft = (e1 * dv2[:, None] - e2 * dv1[:, None]) * r[:, None]
    fb = (e2 * du1[:, None] - e1 * du2[:, None]) * r[:, None]
    for k in range(3):
        np.add.at(T, I[:, k], ft)
        np.add.at(B, I[:, k], fb)
    T = T - np.sum(T * N, axis=1, keepdims=True) * N
    bad = np.linalg.norm(T, axis=1) < 1e-12
    if bad.any():
        # No texture gradient here (a cap or a point): any direction across the normal will do.
        alt = np.cross(N[bad], np.array([0.0, 0.0, 1.0]))
        alt[np.linalg.norm(alt, axis=1) < 1e-6] = np.cross(N[bad][np.linalg.norm(alt, axis=1) < 1e-6], [1.0, 0, 0])
        T[bad] = alt
    T = unit(T)
    w = np.where(np.sum(np.cross(N, T) * B, axis=1) < 0, -1.0, 1.0)
    return np.hstack([T, w[:, None]])


def encode_image(image, kind='jpeg', quality=88):
    buf = io.BytesIO()
    if kind == 'png':
        image.save(buf, format='PNG', optimize=True)
        return buf.getvalue(), 'image/png'
    image.convert('RGB').save(buf, format='JPEG', quality=quality, subsampling=0 if quality >= 90 else 2,
                              optimize=True)
    return buf.getvalue(), 'image/jpeg'


class Gltf:
    """A small glTF 2.0 binary writer: one scene, a root node, child nodes holding meshes."""

    def __init__(self, generator):
        self.doc = {'asset': {'version': '2.0', 'generator': generator}, 'scene': 0,
                    'scenes': [{'nodes': [0]}], 'nodes': [], 'meshes': [], 'materials': [],
                    'accessors': [], 'bufferViews': [], 'buffers': []}
        self.blob = bytearray()
        self.material_index: dict[str, int] = {}
        self.image_index: dict[int, int] = {}
        self.texture_index: dict[int, int] = {}

    def _view(self, data, target=None):
        while len(self.blob) % 4:
            self.blob.append(0)
        view = {'buffer': 0, 'byteOffset': len(self.blob), 'byteLength': len(data)}
        if target:
            view['target'] = target
        self.blob.extend(data)
        self.doc['bufferViews'].append(view)
        return len(self.doc['bufferViews']) - 1

    def _accessor(self, array, kind, component, target=None, bounds=False):
        array = np.ascontiguousarray(array)
        view = self._view(array.tobytes(), target)
        acc = {'bufferView': view, 'componentType': component, 'count': int(array.shape[0]), 'type': kind}
        if bounds:
            acc['min'] = [float(x) for x in array.min(axis=0)]
            acc['max'] = [float(x) for x in array.max(axis=0)]
        self.doc['accessors'].append(acc)
        return len(self.doc['accessors']) - 1

    def _texture(self, image_bytes, mime):
        key = id(image_bytes)
        if key not in self.image_index:
            view = self._view(image_bytes)
            self.doc.setdefault('images', []).append({'bufferView': view, 'mimeType': mime})
            self.doc.setdefault('samplers', [{'magFilter': 9729, 'minFilter': 9987, 'wrapS': 10497, 'wrapT': 10497}])
            self.doc.setdefault('textures', []).append({'sampler': 0, 'source': len(self.doc['images']) - 1})
            self.image_index[key] = len(self.doc['textures']) - 1
        return self.image_index[key]

    def material(self, name, spec):
        if name in self.material_index:
            return self.material_index[name]
        base = list(srgb_to_linear(spec.get('color', (0.8, 0.8, 0.8)))) + [float(spec.get('alpha', 1.0))]
        pbr = {'baseColorFactor': [round(float(x), 6) for x in base],
               'metallicFactor': float(spec.get('metallic', 0.0)),
               'roughnessFactor': float(spec.get('roughness', 0.6))}
        mat = {'name': name, 'pbrMetallicRoughness': pbr}
        tex = spec.get('textures', {})
        if 'base' in tex:
            pbr['baseColorTexture'] = {'index': self._texture(*tex['base'])}
        if 'orm' in tex:
            pbr['metallicRoughnessTexture'] = {'index': self._texture(*tex['orm'])}
            mat['occlusionTexture'] = {'index': self._texture(*tex['orm']), 'strength': float(spec.get('occlusion', 1.0))}
        if 'normal' in tex:
            mat['normalTexture'] = {'index': self._texture(*tex['normal']), 'scale': float(spec.get('normal_scale', 1.0))}
        if 'emit' in tex:
            mat['emissiveTexture'] = {'index': self._texture(*tex['emit'])}
            mat['emissiveFactor'] = [round(float(x), 6) for x in spec.get('emissive_factor', (1.0, 1.0, 1.0))]
        elif spec.get('emissive'):
            mat['emissiveFactor'] = [round(float(x), 6) for x in srgb_to_linear(spec['emissive'])]
        if spec.get('alpha', 1.0) < 1.0 or spec.get('blend'):
            mat['alphaMode'] = 'BLEND'
        if spec.get('double'):
            mat['doubleSided'] = True
        self.doc['materials'].append(mat)
        self.material_index[name] = len(self.doc['materials']) - 1
        return self.material_index[name]

    def mesh(self, name, mesh: Mesh, materials, translation=None, parent=0, extras=None):
        prims = []
        for mat_name, P, N, UV, C, I in mesh.primitives():
            spec = materials[mat_name]
            attrs = {'POSITION': self._accessor(P.astype(np.float32), 'VEC3', 5126, 34962, bounds=True),
                     'NORMAL': self._accessor(N.astype(np.float32), 'VEC3', 5126, 34962)}
            textured = bool(spec.get('textures'))
            if textured:
                attrs['TEXCOORD_0'] = self._accessor(UV.astype(np.float32), 'VEC2', 5126, 34962)
            if textured and 'normal' in spec['textures']:
                attrs['TANGENT'] = self._accessor(tangents(P, N, UV, I).astype(np.float32), 'VEC4', 5126, 34962)
            if C is not None:
                attrs['COLOR_0'] = self._accessor(np.clip(C, 0, 1).astype(np.float32), 'VEC3', 5126, 34962)
            big = len(P) > 65535
            idx = I.astype(np.uint32 if big else np.uint16).ravel()
            prims.append({'attributes': attrs,
                          'indices': self._accessor(idx, 'SCALAR', 5125 if big else 5123, 34963),
                          'material': self.material(mat_name, spec), 'mode': 4})
        self.doc['meshes'].append({'name': name, 'primitives': prims})
        node = {'name': name, 'mesh': len(self.doc['meshes']) - 1}
        if translation is not None:
            node['translation'] = [float(x) for x in translation]
        if extras:
            node['extras'] = extras
        self.doc['nodes'].append(node)
        index = len(self.doc['nodes']) - 1
        if index != parent:
            self.doc['nodes'][parent].setdefault('children', []).append(index)
        return index

    def root(self, name):
        self.doc['nodes'].append({'name': name})
        return len(self.doc['nodes']) - 1

    def bytes(self):
        while len(self.blob) % 4:
            self.blob.append(0)
        self.doc['buffers'] = [{'byteLength': len(self.blob)}]
        js = json.dumps(self.doc, separators=(',', ':'), ensure_ascii=True).encode()
        js += b' ' * (-len(js) % 4)
        total = 12 + 8 + len(js) + 8 + len(self.blob)
        return (struct.pack('<4sII', b'glTF', 2, total) + struct.pack('<I4s', len(js), b'JSON') + js
                + struct.pack('<I4s', len(self.blob), b'BIN\x00') + bytes(self.blob))


def triangles_of(meshes):
    return sum(len(I) for m in meshes for *_, I in m.primitives())
