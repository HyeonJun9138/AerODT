"""Shape tools of the VoloCity's Blender scripts, over aero_kit's Part: surfaces from rows of points that turn themselves
outward, struts whose ends flare into a round housing or into the cabin's skin, slabs and frames on a plane, strips and
seams that follow the skin. Coordinates are the flight file's (x forward, y up, z starboard), in metres."""
import math
import sys
from pathlib import Path

import bpy
import numpy as np
from mathutils import Vector

sys.path.insert(0, str(Path(__file__).resolve().parent))
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import aero_kit as K  # noqa: E402
import volocity_airframe_geometry as G  # noqa: E402
import volocity_airframe_parts as P  # noqa: E402


def mat(name):
    """The Blender material of a finish (volocity_airframe_parts.TINTS), for the file's names and for test renders."""
    key, tint = P.finish(name)
    look = {"white": ((.80, .815, .825), .08, .30, 1), "black": ((.018, .020, .024), .3, .24, 1), "glass": ((.03, .04, .05), 0, .05, 1),
            "metal": (tint, .85, .34, 0), "soft": (tint, 0, .85, 0), "hard": (tint, 0, .42, 0), "leather": (tint, 0, .62, 0)}.get(key, ((.8, .8, .8), 0, .4, 0))
    return K.material(name, look[0], look[1], look[2], look[3])


# ---- surfaces -------------------------------------------------------------------------------------------------------
def sheet(part, rows, finish, cu=False, cv=False, away=None, face=None, uv=None):
    """Quads over rows x columns of points. The surface turns itself to face away from `away` (default: each pair of rows'
    middle) or along `face`. `finish` is a name, or a function of (row, column) giving one."""
    Q = np.asarray(rows, float)
    nu, nv = Q.shape[:2]
    A = Q if cu else Q[:-1]
    B = np.roll(Q, -1, 0) if cu else Q[1:]
    if cv:
        a, b, c, d = A, B, np.roll(B, -1, 1), np.roll(A, -1, 1)
    else:
        a, b, c, d = A[:, :-1], B[:, :-1], B[:, 1:], A[:, 1:]
    n = np.cross(c - a, d - b)
    mid = (a + b + c + d) / 4
    if face is not None:
        total = np.sum(n @ np.asarray(face, float))
    else:
        ref = (A.mean(1) + B.mean(1))[:, None] / 2 if away is None else np.asarray(away, float)
        total = np.sum(n * (mid - ref))
    flip = total < 0
    vs = [[part.bm.verts.new((p[0], -p[2], p[1])) for p in r] for r in Q]
    for i in range(a.shape[0]):
        for j in range(a.shape[1]):
            i2, j2 = (i + 1) % nu, (j + 1) % nv
            at = [(i, j), (i2, j), (i2, j2), (i, j2)]
            keep = [k for k in range(4) if np.sum((Q[at[k]] - Q[at[k - 1]]) ** 2) > 1e-13]
            if len(keep) < 3:
                continue
            if flip:
                keep.reverse()
            f = part.bm.faces.new([vs[at[k][0]][at[k][1]] for k in keep])
            f.material_index, f.smooth = part.slot(mat(finish(i, j) if callable(finish) else finish)), True
            if uv is not None:
                for l, k in zip(f.loops, keep):
                    l[part.uv].uv = (uv[at[k][0]][at[k][1]][0], 1 - uv[at[k][0]][at[k][1]][1])
    return Q


def cap(part, ring, finish, face):
    """A flat lid over a closed outline, facing `face`."""
    q = np.asarray(ring, float)
    n = np.sum(np.cross(q, np.roll(q, -1, 0)), axis=0)
    if n @ np.asarray(face, float) < 0:
        q = q[::-1]
    f = part.bm.faces.new([part.bm.verts.new((p[0], -p[2], p[1])) for p in q])
    f.material_index, f.smooth = part.slot(mat(finish)), True


def revolve(part, profile, finish, at=(0, 0, 0), axis=(0, 1, 0), seg=32, phase=0.0):
    """A body of revolution; `profile` is (radius, height along the axis), walked with the outside on the right hand when it
    goes up: bottom to top outside, then inward over the top."""
    u, v, w = (np.array(x) for x in K.frame(axis))
    t = phase + 2 * math.pi * np.arange(seg) / seg
    ring = np.outer(np.cos(t), u) + np.outer(np.sin(t), v)
    prof = np.asarray(profile, float)
    Q = np.asarray(at, float) + prof[:, 0, None, None] * ring[None] + prof[:, 1, None, None] * w
    # outward is known from the way the profile runs: right-hand normal of (dr, dh) is (dh, -dr)
    out = np.zeros(3)
    a, b = Q[:-1], Q[1:]
    c, d = np.roll(b, -1, 1), np.roll(a, -1, 1)
    n = np.cross(c - a, d - b)
    dr, dh = np.diff(prof[:, 0]), np.diff(prof[:, 1])
    want = dh[:, None, None] * ((ring + np.roll(ring, -1, 0)) / 2)[None] - dr[:, None, None] * w
    flip = np.sum(n * want) < 0
    vs = [[part.bm.verts.new((p[0], -p[2], p[1])) for p in r] for r in Q]
    slot = part.slot(mat(finish))
    for i in range(len(prof) - 1):
        for j in range(seg):
            j2 = (j + 1) % seg
            q = [vs[i][j], vs[i + 1][j], vs[i + 1][j2], vs[i][j2]]
            if prof[i, 0] < 1e-7:
                q = [vs[i][0], q[1], q[2]]
            elif prof[i + 1, 0] < 1e-7:
                q = [q[0], vs[i + 1][0], q[3]]
            f = part.bm.faces.new(q[::-1] if flip else q)
            f.material_index, f.smooth = slot, True
    return out


def slotted(part, r0, r1, y, depth, count, solid, finish, at=(0, 0, 0), up=1, steps=3, bottom="soft:void"):
    """An annulus facing up (or down) with `count` pockets cut into it; `solid` is the share of the circle left between."""
    at = np.asarray(at, float)
    c0, step = 0.0, 2 * math.pi / count

    def arc(r, a, b, h):
        t = np.linspace(a, b, steps + 1)
        return at + np.column_stack((r * np.cos(t), np.full(steps + 1, h), r * np.sin(t)))
    for k in range(count):
        a, b, c = c0 + k * step, c0 + (k + solid) * step, c0 + (k + 1) * step
        sheet(part, [arc(r0, a, b, y), arc(r1, a, b, y)], finish, face=(0, up, 0))
        low = y - up * depth
        sheet(part, [arc(r0, b, c, low), arc(r1, b, c, low)], bottom, face=(0, up, 0))
        mid = (b + c) / 2
        out = np.array([math.cos(mid), 0, math.sin(mid)])
        sheet(part, [arc(r0, b, c, y), arc(r0, b, c, low)], finish, face=out)
        sheet(part, [arc(r1, b, c, y), arc(r1, b, c, low)], finish, face=-out)
        for t, sign in ((b, 1), (c, -1)):
            d = np.array([math.cos(t), 0, math.sin(t)])
            side = np.array([-math.sin(t), 0, math.cos(t)]) * sign
            q = [[at + d * r0 + [0, y, 0], at + d * r1 + [0, y, 0]], [at + d * r0 + [0, low, 0], at + d * r1 + [0, low, 0]]]
            sheet(part, q, finish, face=side)


def rounded(w, h, r, n=4):
    """A rounded rectangle about the origin, counter-clockwise from its right side: (4 (n + 1), 2) points."""
    r = min(r, w / 2 - 1e-5, h / 2 - 1e-5)
    out = []
    for k, (sx, sy) in enumerate(((1, 1), (-1, 1), (-1, -1), (1, -1))):
        t = np.linspace(k * math.pi / 2, (k + 1) * math.pi / 2, n + 1)
        out.append(np.column_stack((sx * (w / 2 - r) + r * np.cos(t), sy * (h / 2 - r) + r * np.sin(t))))
    return np.vstack(out)


def inset(outline, d):
    """The outline moved in by d along its own normals (for chamfers: small d)."""
    q = np.asarray(outline, float)
    t = np.roll(q, -1, 0) - np.roll(q, 1, 0)
    n = np.column_stack((t[:, 1], -t[:, 0]))
    n /= np.maximum(np.linalg.norm(n, axis=1, keepdims=True), 1e-12)
    area = np.sum(q[:, 0] * np.roll(q[:, 1], -1) - np.roll(q[:, 0], -1) * q[:, 1])
    return q - n * d * (1 if area > 0 else -1)


class Plane:
    """A place to put slabs and frames: an origin, two directions on it and the one out of it."""

    def __init__(self, origin, right, up):
        self.o, self.r, self.u = np.asarray(origin, float), np.asarray(right, float), np.asarray(up, float)
        self.n = np.cross(self.r, self.u)

    def at(self, q, d):
        q = np.asarray(q, float)
        return self.o + q[..., :1] * self.r + q[..., 1:2] * self.u + np.asarray(d, float).reshape(-1, 1) * self.n if q.ndim > 1 \
            else self.o + q[0] * self.r + q[1] * self.u + d * self.n


def slab(part, plane, outline, d0, d1, finish, bevel=.001, centre=(0, 0), back=False, lid=True):
    """An outline standing on a plane from d0 to d1, its front edge chamfered twice."""
    q = np.asarray(outline, float) + np.asarray(centre, float)
    rows = [plane.at(q, d0)]
    if bevel:
        rows += [plane.at(q, d1 - bevel), plane.at(inset(q, bevel * .3), d1 - bevel * .3), plane.at(inset(q, bevel), d1)]
    else:
        rows += [plane.at(q, d1)]
    sheet(part, rows, finish, cv=True)
    if lid:
        cap(part, rows[-1], finish, plane.n)
    if back:
        cap(part, rows[0], finish, -plane.n)


def bezel(part, plane, outer, inner, d0, d1, dg, finish, bevel=.0012, centre=(0, 0), inner_centre=None):
    """A frame round an opening: up the outside, over a rounded front and down to the glass at `dg`."""
    q = np.asarray(outer, float) + np.asarray(centre, float)
    p = np.asarray(inner, float) + np.asarray(centre if inner_centre is None else inner_centre, float)
    wide = inset(p, -bevel * 1.6)
    rows = [plane.at(q, d0), plane.at(q, d1 - bevel), plane.at(inset(q, bevel), d1), plane.at(wide, d1), plane.at(p, d1 - bevel * 1.4),
            plane.at(p, dg)]
    vs = np.asarray(rows)
    middle = plane.at((q.mean(0) + p.mean(0)) / 2, dg - .05)
    # outside wall and front face away from the frame's inside; the reveal faces the opening
    sheet(part, vs[:4], finish, cv=True, away=middle)
    centre_line = vs[4:6].mean((0, 1))
    n = centre_line - vs[4]
    sheet(part, vs[3:5], finish, cv=True, face=plane.n)
    q0 = vs[4:6]
    a, b, c, d = q0[0], q0[1], np.roll(q0[1], -1, 0), np.roll(q0[0], -1, 0)
    if np.sum(np.cross(c - a, d - b) * n) < 0:
        q0 = q0[::-1]
        a, b, c, d = q0[0], q0[1], np.roll(q0[1], -1, 0), np.roll(q0[0], -1, 0)
    _facing(part, q0, finish, n)


def _facing(part, two, finish, n):
    """A closed band whose every face looks along the row of directions `n` given for its columns."""
    vs = [[part.bm.verts.new((p[0], -p[2], p[1])) for p in r] for r in two]
    k = len(two[0])
    slot = part.slot(mat(finish))
    for j in range(k):
        j2 = (j + 1) % k
        a, b, c, d = two[0][j], two[1][j], two[1][j2], two[0][j2]
        x = np.cross(c - a, d - b)
        if np.linalg.norm(x) < 1e-14:
            continue
        q = [vs[0][j], vs[1][j], vs[1][j2], vs[0][j2]]
        f = part.bm.faces.new(q if x @ (n[j] + n[j2]) > 0 else q[::-1])
        f.material_index, f.smooth = slot, True


def quad(part, plane, centre, w, h, d, finish):
    """A flat rectangle on a plane."""
    x, y = centre
    q = plane.at(np.array([[x - w / 2, y + h / 2], [x + w / 2, y + h / 2], [x - w / 2, y - h / 2], [x + w / 2, y - h / 2]]), d).reshape(2, 2, 3)
    sheet(part, q, finish, face=plane.n)


def screw(part, plane, centre, d, size, finish="hard:steel", slot="hard:void"):
    """A quarter-turn fastener: a low head and its slot."""
    at = plane.at(np.asarray(centre, float), d)
    revolve(part, [(size / 2, 0), (size / 2, size * .10), (size * .42, size * .17), (0, size * .17)], finish, at, plane.n, 12)
    t = .6 + 3.1 * (centre[0] * 7 + centre[1] * 3)
    r, u = plane.r * math.cos(t) + plane.u * math.sin(t), -plane.r * math.sin(t) + plane.u * math.cos(t)
    quad(part, Plane(at, r, u), (0, 0), size * .74, size * .13, size * .17 + .0002, slot)


def tube(part, path, radius, finish, seg=10, ends=True):
    """A round tube along points; its ends closed by small domes."""
    q = np.asarray([tuple(p) for p in path], float)
    r = np.broadcast_to(np.asarray(radius, float), (len(q),))
    t = np.gradient(q, axis=0)
    t /= np.linalg.norm(t, axis=1, keepdims=True)
    side = np.array(K.frame(t[0])[0])
    rows = []
    ang = 2 * math.pi * np.arange(seg) / seg
    frames = []
    for p, d, k in zip(q, t, r):
        side = side - d * (side @ d)
        side /= np.linalg.norm(side)
        up = np.cross(d, side)
        ring = np.outer(np.cos(ang), side) + np.outer(np.sin(ang), up)
        frames.append((p, d, k, ring))
        rows.append(p + ring * k)
    if ends:
        p, d, k, ring = frames[0]
        rows = [p - d * k * .30 + ring * k * .55] + rows
        p, d, k, ring = frames[-1]
        rows = rows + [p + d * k * .30 + ring * k * .55]
    sheet(part, rows, finish, cv=True)
    if ends:
        cap(part, rows[0], finish, -t[0])
        cap(part, rows[-1], finish, t[-1])


def tube_loop(part, points, radius, finish, seg=6):
    """A round tube along a closed row of points."""
    q = np.asarray(points, float)
    t = np.roll(q, -1, 0) - np.roll(q, 1, 0)
    t /= np.linalg.norm(t, axis=1, keepdims=True)
    side = q - q.mean(0)
    side -= t * np.sum(side * t, 1, keepdims=True)
    side /= np.linalg.norm(side, axis=1, keepdims=True)
    up = np.cross(t, side)
    ang = 2 * math.pi * np.arange(seg) / seg
    rows = q[:, None] + radius * (np.cos(ang)[None, :, None] * side[:, None] + np.sin(ang)[None, :, None] * up[:, None])
    sheet(part, rows, finish, cu=True, cv=True)


# ---- struts that flow into what they meet -------------------------------------------------------------------------------
FLARE = (0., .05, .20, .48, 1.)


def flare(h, R):
    """How far a quarter-round fillet of radius one stands out at height h over the wall."""
    t = np.clip(1 - h / R, 0, 1)
    return 1 - np.sqrt(1 - t * t)


def normals2(s):
    d = np.roll(s, -1, 0) - np.roll(s, 1, 0)
    n = np.column_stack((d[:, 1], -d[:, 0]))
    return n / np.maximum(np.linalg.norm(n, axis=1, keepdims=True), 1e-12)


def strut(part, finish, place, length, section, end_a, end_b, middle=6, sleeve=.15, seam=None, lift=.0022, flares=FLARE):
    """A beam between two round housings. `place(s, across, up)` gives points; `section(q)` the closed (across, up) outline at
    share q of the length. An end is (housing radius, fillet across, fillet up). Near each end a bonded sleeve stands `lift`
    proud and stops at a seam."""
    def row(s, q, ea, eu, extra):
        o = section(q)
        n = normals2(o)
        a, u = o[:, 0] + n[:, 0] * (ea + extra), o[:, 1] + n[:, 1] * (eu + extra)
        return s, a, u

    def end(spec):
        r, fa, fu = spec
        R = max(fa, .02)
        out = []
        for h in np.asarray(flares) * R:
            f = flare(h, R)
            _, a, u = row(0, 0 if spec is end_a else 1, fa * f, fu * f, lift)
            a = np.clip(a, -.97 * r, .97 * r)
            out.append((np.sqrt(r * r - a * a) + .0007 + h, a, u))
        return out
    A, B = end(end_a), end(end_b)
    s0 = float(A[-1][0].max()) + .008
    s1 = length - float(B[-1][0].max()) - .008
    ra, rb = end_a[0] + sleeve, length - end_b[0] - sleeve
    stops = [(s0, lift)] + ([(ra - .0012, lift), (ra + .0012, 0.)] if sleeve else [])
    tail = ([(rb - .0012, 0.), (rb + .0012, lift)] if sleeve else []) + [(s1, lift)]
    lo, hi = stops[-1][0], tail[0][0]
    stops += [(float(s), 0. if sleeve else lift) for s in np.linspace(lo, hi, middle + 1)[1:-1]] + tail
    rows = [place(s, a, u) for s, a, u in A]
    for s, extra in stops:
        _, a, u = row(s, s / length, 0, 0, extra)
        rows.append(place(np.full(len(a), s), a, u))
    rows += [place(length - s, a, u) for s, a, u in reversed(B)]
    sheet(part, rows, finish, cv=True)
    if seam and sleeve:
        for s in (ra, rb):
            ring = []
            for x, extra in ((s - .0016, lift + .0005), (s + .0016, lift + .0005)):
                _, a, u = row(x, x / length, 0, 0, extra)
                ring.append(place(np.full(len(a), x), a, u))
            sheet(part, ring, seam, cv=True)


def straight(start, end, up=(0, 1, 0)):
    """(place, length) of a straight strut."""
    a, b = np.asarray(start, float), np.asarray(end, float)
    L = float(np.linalg.norm(b - a))
    t = (b - a) / L
    u = np.asarray(up, float) - t * (np.asarray(up, float) @ t)
    u /= np.linalg.norm(u)
    c = np.cross(u, t)
    return (lambda s, across, high: a + np.outer(s, t) + np.outer(across, c) + np.outer(high, u)), L


def outside(points):
    """Signed distance out of the cabin skin, near enough close to it."""
    return -G.cabin_inside(np.asarray(points, float))


def from_skin(part, finish, path, section, lean, radius, seat=None, flares=FLARE, n=10, reverse=False, foot=0.):
    """A strut leaving the cabin's skin: a closed (along lean, across) section swept along `path`, whose first points stand
    inside the skin. Its root flares into the skin by `radius`; `foot` flares its other end."""
    q = np.asarray(path, float)
    arc = np.concatenate(([0], np.cumsum(np.linalg.norm(np.diff(q, axis=0), axis=1))))
    o = np.asarray(section, float)
    n2 = normals2(o)
    lean = np.asarray(lean, float)

    def at(s, e):
        s = np.asarray(s, float)
        p = np.column_stack([np.interp(s, arc, q[:, k]) for k in range(3)])
        t = np.column_stack([np.interp(np.minimum(s + .012, arc[-1]), arc, q[:, k]) - np.interp(np.maximum(s - .012, 0), arc, q[:, k])
                             for k in range(3)])
        t /= np.linalg.norm(t, axis=1, keepdims=True)
        a = lean - t * (t @ lean)[:, None]
        a /= np.linalg.norm(a, axis=1, keepdims=True)
        b = np.cross(t, a)
        w = o + n2 * np.asarray(e).reshape(-1, 1)
        return p + a * w[:, :1] + b * w[:, 1:2]
    rows = []
    k = len(o)
    none = np.zeros(k)

    def crossing(p, way):
        """How far each point travels along `way` until it is out of the skin."""
        lo, hi = np.full(k, -.25), np.full(k, .25)
        for _ in range(40):
            mid = (lo + hi) / 2
            inside = outside(p + way * mid[:, None]) < 0
            lo, hi = np.where(inside, mid, lo), np.where(inside, hi, mid)
        return hi
    # where the strut's own line comes through, and its direction there: the root is drawn straight along it
    line = np.linspace(0, arc[-1], 400)
    s0 = float(line[np.argmax(outside(np.column_stack([np.interp(line, arc, q[:, i]) for i in range(3)])) >= 0)])
    here = np.full(k, s0)
    ahead = at(here + .012, none) - at(here - .012, none)
    way = ahead.mean(0) / np.linalg.norm(ahead.mean(0))
    own = at(here, none)
    centre = (own.max(0) + own.min(0)) / 2
    a = lean - way * (way @ lean)
    a /= np.linalg.norm(a)
    b = np.cross(way, a)
    u, v = (own - centre) @ a, (own - centre) @ b
    # the edge on the skin is an oval round the section, its points evenly spread, whatever corners the section has
    turn = np.unwrap(np.arctan2(v / np.abs(v).max(), u / np.abs(u).max()))
    even = turn[0] + np.sign(turn[-1] - turn[0]) * 2 * math.pi * np.arange(k) / k
    turn = .35 * turn + .65 * even
    oval = centre + np.outer((np.abs(u).max() + radius) * np.cos(turn), a) + np.outer((np.abs(v).max() + radius * .6) * np.sin(turn), b)
    for i, h in enumerate(np.asarray(flares) * radius):
        p = own + (oval - own) * float(flare(h, radius)) / float(flare(0., radius))
        d = crossing(p, way)
        if i == 0:
            rows.append(p + way * (d - .005)[:, None])       # a short wall down into the skin
        rows.append(p + way * (d + .0015 + h)[:, None])
        root = np.minimum(s0 + d + .0015 + h, arc[-1])
    stop = arc[-1] - foot
    for w in np.linspace(0, 1, n + 1)[1:]:
        rows.append(at(root + (stop - root) * w, np.zeros(k)))
    if foot:
        for h in np.asarray(flares)[::-1][1:] * foot:
            rows.append(at(np.full(k, arc[-1] - h), np.full(k, foot * float(flare(h, foot)))))
    sheet(part, rows, finish, cv=True)
    return rows


# ---- lines and patches on the cabin's skin ---------------------------------------------------------------------------------
def side_point(x, y, side, lift=0.):
    """Points on the skin at (x, y) of one side, lifted along the skin's normal; returns (points, normals)."""
    x, y = np.asarray(x, float), np.asarray(y, float)
    z = G.skin_z(x, y)
    e = 1e-3
    n = np.column_stack((-(G.skin_z(x + e, y) - G.skin_z(x - e, y)) / (2 * e), -(G.skin_z(x, y + e) - G.skin_z(x, y - e)) / (2 * e),
                         np.ones_like(z)))
    n /= np.linalg.norm(n, axis=1, keepdims=True)
    s = np.array([1, 1, side])
    p = np.column_stack((x, y, z)) * s
    n = n * s
    return p + n * lift, n


def tail_point(z, y, lift=0., front=False):
    """The same on the tail, seen from behind, or with `front` on the nose: (z, y) to the skin."""
    z, y = np.asarray(z, float), np.asarray(y, float)

    def reach(z, y):
        far, near = (np.full_like(z, G.NOSE_X), np.full_like(z, .9)) if front else (np.full_like(z, G.TAIL_X), np.full_like(z, -.7))
        for _ in range(50):
            mid = (far + near) / 2
            inside = np.abs(z) < G.skin_z(mid, y)
            near, far = np.where(inside, mid, near), np.where(inside, far, mid)
        return near
    e = 2e-3
    x = reach(z, y)
    sign = 1 if front else -1
    n = np.column_stack((np.ones_like(x), -(reach(z, y + e) - reach(z, y - e)) / (2 * e), -(reach(z + e, y) - reach(z - e, y)) / (2 * e))) * sign
    n /= np.linalg.norm(n, axis=1, keepdims=True)
    return np.column_stack((x, y, z)) + n * lift, n


def seam(part, points, normals, width, finish="soft:seam", lift=.0006, closed=True):
    """A narrow dark line drawn on a surface along points of it."""
    q, n = np.asarray(points, float), np.asarray(normals, float)
    t = np.roll(q, -1, 0) - np.roll(q, 1, 0) if closed else np.gradient(q, axis=0)
    t /= np.linalg.norm(t, axis=1, keepdims=True)
    b = np.cross(n, t)
    rows = np.stack((q - b * width / 2 + n * lift, q + b * width / 2 + n * lift))
    if closed:
        rows = np.concatenate((rows, rows[:, :1]), 1)
    sheet(part, rows, finish, face=None, away=q.mean(0) - n.mean(0) * 5)


def dense(outline, step=.02, closed=True):
    q = np.asarray(outline, float)
    if closed:
        q = np.vstack((q, q[:1]))
    out = []
    for a, b in zip(q[:-1], q[1:]):
        k = max(1, int(math.ceil(np.linalg.norm(b - a) / step)))
        out += [a + (b - a) * i / k for i in range(k)]
    if not closed:
        out.append(q[-1])
    return np.asarray(out)


# ---- finishing -----------------------------------------------------------------------------------------------------------
def dice(part, step, axes=(0, 1, 2)):
    """Cut large flat faces on a grid, so that baked shade has points to live on."""
    import bmesh
    for k in axes:                                      # Blender's axes: x, -z, y
        co = [v.co[k] for v in part.bm.verts]
        if not co:
            return
        lo, hi = min(co), max(co)
        normal = Vector([1. if i == k else 0. for i in range(3)])
        for c in np.arange(math.floor(lo / step) * step + step, hi - 1e-4, step):
            bmesh.ops.bisect_plane(part.bm, geom=part.bm.verts[:] + part.bm.edges[:] + part.bm.faces[:], dist=1e-5,
                                   plane_co=normal * float(c), plane_no=normal)


def box_uv(ob):
    """Texture coordinates in metres, from the axis each face looks along."""
    me = ob.data
    layer = me.uv_layers.active or me.uv_layers.new(name="UVMap")
    for f in me.polygons:
        n = [abs(v) for v in f.normal]
        k = n.index(max(n))
        i, j = ((1, 2), (0, 2), (0, 1))[k]
        for li in f.loop_indices:
            co = me.vertices[me.loops[li].vertex_index].co
            layer.data[li].uv = (co[i], 1 - co[j])
    return ob


def done(part, sharp=32.0):
    return box_uv(part.object(sharp=sharp))


def from_mesh(name, mesh, finish):
    """An object from a volocity_airframe_geometry.Mesh, keeping the normals it was drawn with."""
    if not len(mesh.f):
        return None
    key = np.round(np.hstack((mesh.p, mesh.n)), 6)
    _, first, back = np.unique(key, axis=0, return_index=True, return_inverse=True)
    p, n, f = mesh.p[first], mesh.n[first], back.reshape(-1)[mesh.f]
    f = f[(f[:, 0] != f[:, 1]) & (f[:, 1] != f[:, 2]) & (f[:, 2] != f[:, 0])]
    me = bpy.data.meshes.new(name)
    me.from_pydata([(a, -c, b) for a, b, c in p.tolist()], [], f.tolist())
    me.materials.append(mat(finish))
    me.polygons.foreach_set("use_smooth", np.ones(len(me.polygons), bool))
    me.normals_split_custom_set_from_vertices([(a, -c, b) for a, b, c in n.tolist()])
    ob = bpy.data.objects.new(name, me)
    K.link(ob)
    return box_uv(ob)


def bake(objects, distance, low, samples=128):
    """aero_kit's occlusion, evened out over the corners that share a point and a normal: the bake's own grain would
    otherwise split every vertex of the file."""
    if not objects:
        return
    K.bake_occlusion(objects, distance, samples, low)
    for ob in objects:
        me = ob.data
        a = me.color_attributes["Color"]
        c = np.empty(len(a.data) * 4, "f")
        a.data.foreach_get("color", c)
        c = c.reshape(-1, 4)
        v = np.empty(len(me.loops), "i")
        me.loops.foreach_get("vertex_index", v)
        n = np.empty(len(me.loops) * 3, "f")
        me.corner_normals.foreach_get("vector", n)
        key = np.column_stack((v, np.round(n.reshape(-1, 3) * 20).astype(int)))
        _, back = np.unique(key, axis=0, return_inverse=True)
        back = back.reshape(-1)
        grey = np.bincount(back, c[:, 0]) / np.bincount(back)
        c[:, :3] = grey[back, None]
        c[:, 3] = 1
        a.data.foreach_set("color", c.ravel())
