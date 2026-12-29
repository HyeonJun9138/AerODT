"""Shared parts of AerODT's small drones, multirotor and fixed-wing (Blender 5.3, background).

Everything is in the drones' own axes, in metres: +Y up, +Z to the nose, +X to port. Nothing here knows a drone's name;
drone_multirotor_parts.py puts these on its four aircraft. RUN/work/multirotor/LIBRARY.md has the list with sizes.

A finish is a patch of the shared atlas (tools/visual_assets/drone_atlas.py) and a tint: `mat('paint', '#aab4b8')`.
`Kit.object` lays every face onto its patch, so all of a node is one material and one draw call; what a face is painted
with travels to build_multirotor_drones.py in the material's name, 'patch|#tint'.

LOW is the far model: fewer segments, and `detail()` parts are left out.
"""
import math
import os
import sys
from contextlib import contextmanager
from pathlib import Path

import bmesh
import bpy
import numpy as np
from mathutils import Matrix, Vector
from mathutils.geometry import tessellate_polygon

sys.path.insert(0, str(Path(__file__).resolve().parent))
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import aero_kit as ak                                   # noqa: E402
import drone_atlas as atlas                             # noqa: E402

LOW = False
FINE = 1.0                                              # under 1 on a drone with many motors: fewer sides to a round
TAU = 2 * math.pi
# How far a tiled patch may be stretched over one part before the part is cut into cells instead.
STRETCH = {'paint': 5, 'poly': 3, 'metal': 3, 'anod': 4, 'rubber': 6, 'glass': 100, 'foam': 3, 'lam': 100, 'copper': 2}


def segs(n, least=6):
    return max(least, n // 3) if LOW else max(min(n, 8), 2 * round(n * FINE / 2))


# ---------------------------------------------------------------- finishes

def mat(patch, tint='#ffffff'):
    """A patch of the atlas in a colour. In Blender it is drawn with the atlas, the tint and the baked occlusion."""
    if patch not in atlas.PATCHES:
        raise KeyError(patch)
    name = f'{patch}|{tint}'
    m = bpy.data.materials.get(name)
    if m:
        return m
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    t = m.node_tree
    b = next(n for n in t.nodes if n.type == 'BSDF_PRINCIPLED')

    def image(file, data):
        n = t.nodes.new('ShaderNodeTexImage')
        n.image = bpy.data.images.load(str(atlas.FOLDER / file), check_existing=True)
        n.image.colorspace_settings.name = 'Non-Color' if data else 'sRGB'
        return n
    mix = lambda a, c: (lambda n: (setattr(n, 'data_type', 'RGBA'), setattr(n, 'blend_type', 'MULTIPLY'),
                                   n.inputs[0].__setattr__('default_value', 1), t.links.new(a, n.inputs[6]),
                                   t.links.new(c, n.inputs[7]) if hasattr(c, 'node') else n.inputs[7].__setattr__('default_value', c),
                                   n.outputs[2])[-1])(t.nodes.new('ShaderNodeMix'))
    colour = [int(tint[i:i + 2], 16) / 255 for i in (1, 3, 5)]
    colour = [v / 12.92 if v <= .04045 else ((v + .055) / 1.055) ** 2.4 for v in colour]
    ao = t.nodes.new('ShaderNodeAttribute')
    ao.attribute_name = 'Color'
    t.links.new(mix(mix(image('base.jpg', False).outputs[0], (*colour, 1)), ao.outputs[0]), b.inputs['Base Color'])
    split = t.nodes.new('ShaderNodeSeparateColor')
    t.links.new(image('orm.jpg', True).outputs[0], split.inputs[0])
    t.links.new(split.outputs[1], b.inputs['Roughness'])
    t.links.new(split.outputs[2], b.inputs['Metallic'])
    bump = t.nodes.new('ShaderNodeNormalMap')
    t.links.new(image('normal.jpg', True).outputs[0], bump.inputs[1])
    t.links.new(bump.outputs[0], b.inputs['Normal'])
    return m


class Finish:
    """The palette the drones share. Shell colours are each drone's own."""
    def __init__(self, shell, panel=None, accent='#f0963a'):
        self.shell, self.panel, self.accent = mat('paint', shell), mat('paint', panel or shell), mat('paint', accent)
        self.dark = mat('poly', '#cad4dc')              # graphite composite, as light as the old drones' trim
        self.black = mat('poly', '#8f979c')
        self.seam = mat('rubber', '#70757a')
        self.rubber = mat('rubber')
        self.twill, self.steel = mat('twill', '#ffffff'), mat('metal', '#c9ced0')
        self.alloy, self.anod = mat('anod', '#a9b1b3'), mat('anod', '#454c52')
        self.bell, self.copper, self.lam = mat('anod', '#5d656a'), mat('copper'), mat('lam')
        self.glass, self.cable = mat('glass'), mat('rubber', '#a8b0b6')
        self.tip = mat('paint', '#d9cfb0')
        self.brass = mat('metal', '#d8b26a')


# ---------------------------------------------------------------- shapes in the plane

def rounded(w, h, r, k=4):
    """Rounded rectangle about the origin, counter-clockwise, w and h whole sizes. r: one radius or four (++ -+ -- +-)."""
    k = 1 if LOW else k
    r4 = r if isinstance(r, (list, tuple)) else [r] * 4
    out = []
    for q, (sx, sy) in enumerate(((1, 1), (-1, 1), (-1, -1), (1, -1))):
        r = min(r4[q], w / 2 * .999, h / 2 * .999)
        cx, cy = sx * (w / 2 - r), sy * (h / 2 - r)
        for i in range(k + 1):
            a = math.pi / 2 * (q + i / k)
            out.append((cx + r * math.cos(a), cy + r * math.sin(a)))
    return out


def circle(r, n=16, at=(0, 0), phase=0.0):
    return [(at[0] + r * math.cos(phase + TAU * i / n), at[1] + r * math.sin(phase + TAU * i / n)) for i in range(n)]


def stadium(r1, r2, length, n=10):
    """Two circles r1 at the origin and r2 at (0, length), joined by their outer tangents; counter-clockwise."""
    n = segs(n, 5)
    a = math.asin(max(-1, min(1, (r1 - r2) / length)))
    out = [(r2 * math.cos(t), length + r2 * math.sin(t)) for t in np.linspace(a, math.pi - a, n)]
    out += [(r1 * math.cos(t), r1 * math.sin(t)) for t in np.linspace(math.pi - a, TAU + a, n + 2)]
    return out


def offset(poly, d):
    """Move a counter-clockwise outline inward by d (mitred, for chamfers much smaller than its sides)."""
    p, out = np.array(poly, float), []
    for i in range(len(p)):
        a, b = p[i] - p[i - 1], p[(i + 1) % len(p)] - p[i]
        na, nb = np.array([-a[1], a[0]]), np.array([-b[1], b[0]])
        na, nb = na / max(np.linalg.norm(na), 1e-12), nb / max(np.linalg.norm(nb), 1e-12)
        m = na + nb
        out.append(p[i] + m * d / max(.35, 1 + na @ nb))
    return [tuple(q) for q in out]


def thin(points, slack):
    """Drop the points of a line that stand less than `slack` off it: the far model's profiles."""
    if len(points) < 3:
        return list(points)
    a, b = np.array(points[0], float), np.array(points[-1], float)
    d, n = b - a, np.linalg.norm(b - a)
    far = [abs((p[0] - a[0]) * d[1] - (p[1] - a[1]) * d[0]) / n if n > 1e-9 else math.dist(p, a) for p in points]
    i = max(range(len(points)), key=far.__getitem__)
    return [points[0], points[-1]] if far[i] < slack else thin(points[:i + 1], slack)[:-1] + thin(points[i:], slack)


def area(poly):
    p = np.array(poly)
    q = np.roll(p, -1, 0)
    return float(np.sum(p[:, 0] * q[:, 1] - q[:, 0] * p[:, 1]) / 2)


def table(rows):
    """Smooth monotone interpolation (Fritsch and Carlson) of rows (z, a, b, ...); returns f(z) -> values."""
    r = np.array(sorted(rows), float)
    x, y = r[:, 0], r[:, 1:]
    h, d = np.diff(x)[:, None], np.diff(y, axis=0) / np.diff(x)[:, None]
    m = np.zeros_like(y)
    m[0], m[-1] = d[0], d[-1]
    for i in range(1, len(x) - 1):
        w1, w2 = 2 * h[i, 0] + h[i - 1, 0], h[i, 0] + 2 * h[i - 1, 0]
        same = d[i - 1] * d[i] > 0
        m[i] = np.where(same, (w1 + w2) / (w1 / np.where(same, d[i - 1], 1) + w2 / np.where(same, d[i], 1)), 0)

    def f(z):
        i = int(np.clip(np.searchsorted(x, z) - 1, 0, len(x) - 2))
        t, k = (z - x[i]) / h[i, 0], h[i, 0]
        t = min(1, max(0, t))
        return ((1 + 2 * t) * (1 - t) ** 2 * y[i] + t * (1 - t) ** 2 * k * m[i] + t * t * (3 - 2 * t) * y[i + 1]
                + t * t * (t - 1) * k * m[i + 1])
    return f


# ---------------------------------------------------------------- the mesh builder

class Kit:
    """One node's mesh. Points go through the current placement, so a part is written once in its own small frame."""

    def __init__(self, name):
        self.name, self.bm, self.mats, self.M = name, bmesh.new(), [], Matrix.Identity(4)
        self.uv = self.bm.loops.layers.uv.new('UVMap')
        self.own = self.bm.faces.layers.int.new('own')      # 1: the UVs were written with the face
        self.part = self.bm.faces.layers.int.new('part')    # one number per call, so parts that touch keep apart
        self.calls = 0

    # -- placement
    @contextmanager
    def at(self, origin=(0, 0, 0), up=(0, 1, 0), fore=(0, 0, 1), mirror=False):
        """Local +y along `up`, local +z along `fore` (made square to up), +x = y cross z, or its mirror image."""
        y = Vector(up).normalized()
        z = Vector(fore)
        z = z - y * z.dot(y)
        if z.length < 1e-6:
            z = Vector((0, 0, 1)) if abs(y.z) < .9 else Vector((0, 1, 0))
            z -= y * z.dot(y)
        z.normalize()
        x = y.cross(z) * (-1 if mirror else 1)
        o = Vector(origin)
        keep = self.M
        self.M = keep @ Matrix(((x.x, y.x, z.x, o.x), (x.y, y.y, z.y, o.y), (x.z, y.z, z.z, o.z), (0, 0, 0, 1)))
        try:
            yield self
        finally:
            self.M = keep

    @property
    def mirrored(self):
        return self.M.to_3x3().determinant() < 0

    def point(self, p):
        return ak.g2b(self.M @ Vector(p))

    def slot(self, m):
        if m not in self.mats:
            self.mats.append(m)
        return self.mats.index(m)

    def face(self, vs, m, uv=None, flip=False):
        keep = [k for k in range(len(vs)) if (vs[k].co - vs[k - 1].co).length > 1e-8]
        if len(keep) < 3:
            return None
        if flip != self.mirrored:
            keep.reverse()
        try:
            f = self.bm.faces.new([vs[k] for k in keep])
        except ValueError:
            return None
        f.material_index, f.smooth, f[self.part] = self.slot(m), True, self.calls
        if uv is not None:
            f[self.own] = 1
            for l, k in zip(f.loops, keep):
                l[self.uv].uv = uv[k]
        return f

    # -- primitives
    def grid(self, rows, m, close_u=False, close_v=False, flip=False, uv=None):
        """Quads over rows[i][j]; the face looks along (next row) x (next point). uv: rows of atlas coordinates."""
        self.calls += 1
        vs = [[self.bm.verts.new(self.point(p)) for p in r] for r in rows]
        nu, nv = len(rows), len(rows[0])
        for i in range(nu if close_u else nu - 1):
            for j in range(nv if close_v else nv - 1):
                a, b = (i + 1) % nu, (j + 1) % nv
                self.face([vs[i][j], vs[a][j], vs[a][b], vs[i][b]], m,
                          uv and [uv[i][j], uv[i + 1][j], uv[i + 1][j + 1], uv[i][j + 1]], flip)
        return vs

    def rings(self, rows, m, caps=(True, True), inward=False, cap=None, uv=None):
        """A closed skin over rings of points, facing away from (or toward) its own middle whichever way it was listed."""
        p = np.array([[tuple(q) for q in r] for r in rows], float)
        c = p.mean(axis=1, keepdims=True)
        du = np.diff(p, axis=0)
        dv = np.roll(p, -1, 1) - p
        n = np.cross(du, dv[:-1])
        flip = (np.sum(n * (p[:-1] - c[:-1])) < 0) != inward
        vs = self.grid(rows, m, close_v=True, flip=flip, uv=uv)
        for ring, on, turn in ((vs[0], caps[0], flip), (vs[-1], caps[1], not flip)):
            if on:                                          # the first ring looks back along the path, the last one on
                self.face(ring, cap or m, flip=turn)
        return vs

    def revolve(self, profile, m, at=(0, 0, 0), axis=(0, 1, 0), seg=32, arc=(0, 360), close=False, phase=0.0):
        """profile (radius, height): the outside listed bottom to top faces out, a bore top to bottom faces the axis."""
        u, v, w = ak.frame(axis)
        at, seg = Vector(at), segs(seg)
        if LOW and not close:
            profile = thin(profile, .11 * max(r for r, _ in profile))
        full = abs(arc[1] - arc[0]) >= 360
        rows = []
        for i in range(seg if full else seg + 1):
            t = phase + math.radians(arc[0] + (arc[1] - arc[0]) * i / seg)
            d = u * math.cos(t) + v * math.sin(t)
            rows.append([at + d * r + w * h for r, h in profile])
        return self.grid(rows, m, close_u=full, close_v=close)

    def tube(self, path, radius, m, seg=10, caps=(True, True)):
        path = [Vector(q) for q in path]
        rad = radius if isinstance(radius, (list, tuple)) else [radius] * len(path)
        return self.rings(self.sections(path, lambda i: circle(rad[i], segs(seg, 5))), m, caps)

    def sections(self, path, shape, up=None):
        """Rings of a plane outline carried along a path without twist. shape(i) gives (across, up) points."""
        path, rows, side = [Vector(q) for q in path], [], None
        for i, q in enumerate(path):
            t = (path[min(i + 1, len(path) - 1)] - path[max(i - 1, 0)]).normalized()
            if up is not None:
                side = Vector(up).cross(t).normalized()
            elif side is None:
                side = ak.frame(t)[0]
            side = (side - t * side.dot(t)).normalized()
            top = t.cross(side)
            rows.append([q + side * a + top * b for a, b in shape(i)])
        return rows

    def sweep(self, path, shape, m, up=(0, 1, 0), caps=(True, True)):
        """shape: an outline, or a function of the station index."""
        return self.rings(self.sections(path, shape if callable(shape) else lambda i: shape, up), m, caps)

    def plate(self, outline, thick, m, holes=(), bevel=0.0, side=None, y=0.0):
        """An extruded plate: the outline is (x, z) seen from above, from y to y + thick, chamfered; holes go through."""
        self.calls += 1
        loops = []
        for k, loop in enumerate((outline, *holes)):
            loop = list(loop)
            if (area(loop) < 0) == (k == 0):
                loop.reverse()                              # outline counter-clockwise, holes clockwise: material on the left
            loops.append(loop)
        bevel = 0 if LOW else bevel
        inner = [offset(l, bevel) if bevel else l for l in loops]
        side = side or m
        make = lambda pts, h: [self.bm.verts.new(self.point((a, h, b))) for a, b in pts]
        top, low = [make(l, y + thick) for l in inner], [make(l, y) for l in inner]
        flat = [Vector((a, b, 0)) for l in inner for a, b in l]
        tris = tessellate_polygon([[Vector((a, b, 0)) for a, b in l] for l in inner])
        vt, vl = [v for l in top for v in l], [v for l in low for v in l]
        for t in tris:
            a, b, c = (flat[i] for i in t)
            s = (b - a).cross(c - a).z
            if abs(s) < 1e-14:
                continue
            # (x, z) is a left-handed pair seen from +y, so a counter-clockwise outline in it faces down
            self.face([vt[i] for i in t], m, flip=s > 0)
            self.face([vl[i] for i in t], m, flip=s < 0)
        for k, l in enumerate(loops):
            stack = [top[k]] + ([make(l, y + thick - bevel), make(l, y + bevel)] if bevel else []) + [low[k]]
            for a, b in zip(stack, stack[1:]):
                for i in range(len(l)):
                    j = (i + 1) % len(l)
                    self.face([a[i], a[j], b[j], b[i]], side)

    def slab(self, centre, size, m, r=.2, top=.0, bottom=.0, k=4, rings=3, lid=None, caps=(True, True), taper=1.0):
        """A moulded block: size (x, y, z), corner radius r in plan, filleted top and bottom edges. taper: top over bottom."""
        rings = 1 if LOW else rings
        x, y, z = centre
        w, h, d = size
        rows = []
        for f, sign in ((bottom, -1), (top, 1)):
            steps = [0.] if not f else [i / rings for i in range(rings + 1)]
            if sign < 0:
                steps = steps[::-1]
            for s in steps:
                a = s * math.pi / 2                         # 0 on the wall, 1 on the flat
                inset, rise = f * (1 - math.cos(a)), f * math.sin(a)
                yy = y + sign * (h / 2 - f + rise)
                g = 1 + (taper - 1) * ((yy - y) / h + .5)
                rows.append([(x + px, yy, z + pz) for px, pz in
                             rounded(w * g - 2 * inset, d * g - 2 * inset, max(1e-5, r - inset), k)])
        return self.rings(rows, m, caps, cap=lid)

    def box(self, centre, size, m, bevel=0.0):
        """Straight-sided block with single chamfers; 12 or 44 triangles."""
        x, y, z = centre
        w, h, d = (s / 2 for s in size)
        c = 0 if LOW else min(bevel, w * .9, h * .9, d * .9)
        ring = lambda i, q: [(a, b) for a, b in ((w - i, d - q), (-w + i, d - q), (-w + i, -d + q), (w - i, -d + q))]
        if not c:
            return self.rings([[(x + a, y + s * h, z + b) for a, b in ring(0, 0)] for s in (-1, 1)], m)
        def loop(i):
            a, b, e = w - i, d - i, c * (.5 if i else 1)
            return [(a, b - e), (a - e, b), (-a + e, b), (-a, b - e), (-a, -b + e), (-a + e, -b), (a - e, -b), (a, -b + e)]
        rows = [[(x + a, y + v, z + b) for a, b in loop(i)] for v, i in ((-h, c), (-h + c, 0), (h - c, 0), (h, c))]
        return self.rings(rows, m)

    # -- pictures from the atlas
    def picture(self, patch):
        x, y, w, h, *_ = atlas.PATCHES[patch]
        g = atlas.MARGIN
        return lambda u, v: ((x + g + u * (w - 2 * g)) / 1024, 1 - (y + g + (1 - v) * (h - 2 * g)) / 1024)

    def decal(self, centre, size, patch, up=(0, 1, 0), right=(1, 0, 0), tint='#ffffff', around=None):
        """A flat picture facing right x up; bent over a cylinder when around = (radius) and `up` is its axis."""
        if LOW:
            return
        self.calls += 1
        if self.mirrored:
            right = tuple(-c for c in right)
        c, r, u = Vector(centre), Vector(right).normalized() * size[0], Vector(up).normalized() * size[1]
        n, at = r.cross(u).normalized() * (-1 if self.mirrored else 1), self.picture(patch)
        columns = 1 if not around else 8
        lay = lambda s: c + r * (s - .5) if not around else (
            c + n * around * (math.cos((s - .5) * size[0] / around) - 1) + r.normalized() * around * math.sin((s - .5) * size[0] / around))
        rows = [[lay(i / columns) + u * (j - .5) for j in (0, 1)] for i in range(columns + 1)]
        uv = [[at(i / columns, j) for j in (0, 1)] for i in range(columns + 1)]
        self.grid(rows, mat(patch, tint), flip=self.mirrored, uv=uv)

    def disc(self, centre, axis, radius, patch, tint='#ffffff', seg=24, dome=0.0, up=(0, 1, 0)):
        """A round picture (lens, screw head, receiver top), optionally domed."""
        self.calls += 1
        w = Vector(axis).normalized()
        u = Vector(up) - w * Vector(up).dot(w)
        u = u.normalized() if u.length > .01 else ak.frame(w)[0]
        r, c, at, m = u.cross(w), Vector(centre), self.picture(patch), mat(patch, tint)
        seg, hoops = segs(seg), (1., .8, .5, .2) if dome and not LOW else (1.,)
        loops = [([self.bm.verts.new(self.point(c + (r * math.cos(TAU * i / seg) + u * math.sin(TAU * i / seg)) * radius * h
                                                + w * dome * (1 - h * h))) for i in range(seg)],
                  [at(.5 + .5 * h * math.cos(TAU * i / seg), .5 + .5 * h * math.sin(TAU * i / seg)) for i in range(seg)]) for h in hoops]
        for (a, ua), (b, ub) in zip(loops, loops[1:]):
            for i in range(seg):
                j = (i + 1) % seg
                self.face([a[i], a[j], b[j], b[i]], m, [ua[i], ua[j], ub[j], ub[i]])
        self.face(loops[-1][0], m, loops[-1][1])

    def cf_tube(self, a, b, radius, end=None, wall=.0015, seg=24, caps=True):
        """A carbon tube with its weave along it, cut where the pattern repeats. Its open ends show the wall."""
        a, b = Vector(a), Vector(b)
        length, end = (b - a).length, end or radius
        u, v, w = ak.frame(b - a)
        seg, m, size = segs(seg), mat('twill'), .048
        at = self.picture('twill')
        round_ = max(1, round(TAU * (radius + end) / 2 / size * 2) / 2)      # whole half-repeats, so the seam closes
        along = max(1, math.ceil(length / size)) if not LOW else 1
        pieces = max(1, math.ceil(round_))
        per = max(2, round(seg / pieces))
        ring = lambda h, k: (a + w * h + (u * math.cos(TAU * k) + v * math.sin(TAU * k)) * (radius + (end - radius) * h / length))
        for i in range(along):
            h0, h1 = i * size if not LOW else 0, min(length, (i + 1) * size) if not LOW else length
            for q in range(pieces):
                k0, k1 = q / round_, min(1, (q + 1) / round_)
                ks = [k0 + (k1 - k0) * j / per for j in range(per + 1)]
                self.grid([[ring(h, k) for k in ks] for h in (h0, h1)], m, flip=True,
                          uv=[[at((k - k0) * round_, (h - h0) / size if not LOW else (h > 0) * 1.) for k in ks] for h in (h0, h1)])
        if caps:
            for h, r, s in ((0, radius, -1), (length, end, 1)):
                bore = r - wall if not LOW else 0
                self.revolve([(r, 0), (bore, 0)] + ([] if LOW else [(bore, -r * .8), (0, -r * .8)]), mat('twill'), a + w * h, w * s, seg=seg)

    # -- finishing
    def object(self, sharp=62.0):
        """Weld inside each part, lay the faces on the atlas, sharpen by angle; the object is '<node>__<part>'."""
        bm = self.bm
        bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=2e-7)
        cells(self)
        bm.normal_update()
        for e in bm.edges:
            f = e.link_faces
            if len(f) == 2 and (e.calc_face_angle(0) > math.radians(sharp) or f[0][self.part] != f[1][self.part]):
                e.smooth = False
        me = bpy.data.meshes.new(self.name)
        bm.to_mesh(me)
        bm.free()
        for m in self.mats:
            me.materials.append(m)
        for name in ('own', 'part'):
            if name in me.attributes:
                me.attributes.remove(me.attributes[name])
        ob = ak.link(bpy.data.objects.new(self.name, me))
        n = ob.modifiers.new('flat', 'WEIGHTED_NORMAL')     # wide faces keep their own normal beside a fillet
        n.keep_sharp, n.weight = True, 80
        bpy.context.view_layer.objects.active = ob
        bpy.ops.object.modifier_apply(modifier='flat')
        return ob


def cells(kit):
    """Lay every face that has no UVs of its own on its patch. Small parts take one oblique view of themselves; larger ones
    are seen along the axis each face looks at, stretched to the patch if the finish allows, else cut where it repeats."""
    bm, uv, own, part = kit.bm, kit.uv, kit.own, kit.part
    oblique = Matrix(((.83, -.41, .377), (.12, .79, .60), (-.545, -.456, .703)))      # near enough square; no axis on edge
    seen = set()
    bm.faces.ensure_lookup_table()
    charts = []
    for f in list(bm.faces):
        if f in seen or f[own]:
            continue
        comp, todo = [], [f]
        seen.add(f)
        while todo:
            g = todo.pop()
            comp.append(g)
            for e in g.edges:
                for h in e.link_faces:
                    if h not in seen and not h[own] and h.material_index == f.material_index and h[part] == f[part]:
                        seen.add(h)
                        todo.append(h)
        charts.append(comp)
    for comp in charts:
        patch = kit.mats[comp[0].material_index].name.split('|')[0]
        x, y, w, h, wide, tall = atlas.PATCHES[patch]
        g = atlas.MARGIN + .5
        place = lambda s, t: ((x + g + s * (w - 2 * g)) / 1024, 1 - (y + g + (1 - t) * (h - 2 * g)) / 1024)
        pts = np.array([v.co for f in comp for v in f.verts])
        span = np.ptp(pts, axis=0)
        limit = STRETCH.get(patch, 1)
        if wide is None or LOW or span.max() < min(wide * limit, .075 if patch != 'twill' else 0):
            see = np.array(oblique)[:2]
            q = pts @ see.T
            lo, size = q.min(0), np.maximum(np.ptp(q, axis=0), 1e-6)
            scale = size if wide is None or LOW else np.maximum(size, (wide, tall))
            for f in comp:
                for l in f.loops:
                    s, t = (see @ np.array(l.vert.co) - lo) / scale
                    l[uv].uv = place(s, t)
            continue
        by_axis = {}
        for f in comp:
            n = f.normal if f.normal.length > .5 else f.calc_normal() if hasattr(f, 'calc_normal') else Vector((0, 0, 1))
            by_axis.setdefault(max(range(3), key=lambda i: abs(n[i]) + (.02 if i == 2 else 0)), []).append(f)
        for axis, faces in by_axis.items():
            i, j = [k for k in range(3) if k != axis]
            p = np.array([v.co for f in faces for v in f.verts])
            lo, size = p.min(0)[[i, j]], np.maximum(np.ptp(p, axis=0)[[i, j]], 1e-6)
            step = np.array([wide, tall])
            need = max(size / step)
            if need <= limit:
                step = step * max(1, need)
            elif limit > 1:
                step = step * limit
            for k, c in ((0, i), (1, j)):
                for q in range(1, int(math.ceil(size[k] / step[k] - 1e-6))):
                    co, no = Vector((0, 0, 0)), Vector((0, 0, 0))
                    co[c], no[c] = lo[k] + q * step[k], 1
                    live = [f for f in faces if f.is_valid]
                    es = {e for f in live for e in f.edges}
                    vs = {v for f in live for v in f.verts}
                    out = bmesh.ops.bisect_plane(bm, geom=live + list(es) + list(vs), plane_co=co, plane_no=no, dist=1e-7)
                    faces = list({f for f in [*live, *(e for e in out['geom'] if isinstance(e, bmesh.types.BMFace))] if f.is_valid})
            for f in faces:
                m = f.calc_center_median()
                base = np.floor((np.array([m[i], m[j]]) - lo) / step - 1e-6)
                for l in f.loops:
                    s, t = (np.array([l.vert.co[i], l.vert.co[j]]) - lo) / step - base
                    l[uv].uv = place(min(1, max(0, s)), min(1, max(0, t)))


# ---------------------------------------------------------------- moulded hulls

class Hull:
    """A two-shell body over z. rows: (z, half width, top y, bottom y); nose and tail: (length, side, top, bottom) fillets.

    Sections are squared ellipses that are widest at the parting height, so the split line runs round the widest point.
    """

    def __init__(self, rows, nose, tail, part, squared=(2.6, 3.4)):
        self.f, self.nose, self.tail, self.part, self.squared = table(rows), nose, tail, part, squared
        self.z0, self.z1 = min(r[0] for r in rows), max(r[0] for r in rows)

    def size(self, z):
        w, top, low = self.f(z)
        for (long, side, up, down), gap in ((self.nose, self.z1 - z), (self.tail, z - self.z0)):
            if gap < long:
                u = 1 - gap / long
                k = 1 - math.sqrt(max(0, 1 - u * u))
                w, top, low = w - side * k, top - up * k, low + down * k
        return w, top, low

    def point(self, z, degrees, out=0.0):
        """0 at the crown, 90 on the port parting line, 180 at the keel, negative to starboard."""
        w, top, low = self.size(z)
        a = math.radians(abs(degrees))
        upper = abs(degrees) <= 90
        n = self.squared[0 if upper else 1]
        c, s = abs(math.cos(a)) ** (2 / n), abs(math.sin(a)) ** (2 / n)
        yp = self.part(z) if callable(self.part) else self.part
        x, y = (w + out) * s, yp + (top + out - yp) * c if upper else yp - (yp - low + out) * c
        return Vector((x if degrees >= 0 else -x, y, z))

    def normal(self, z, degrees):
        e = 1e-4
        n = (self.point(min(self.z1, z + e), degrees) - self.point(max(self.z0, z - e), degrees)).cross(
            self.point(z, degrees + .5) - self.point(z, degrees - .5))
        n.normalize()
        mid = Vector((0, sum(self.size(z)[1:]) / 2, z))
        return n if n.dot(self.point(z, degrees) - mid) > 0 else -n

    def stations(self, n, a=None, b=None):
        a, b = self.z0 if a is None else a, self.z1 if b is None else b
        zs = [a + (b - a) * i / n for i in range(n + 1)]
        for end, (long, *_), s in ((self.z1, self.nose, -1), (self.z0, self.tail, 1)):
            k = 3 if LOW else 7
            zs += [end + s * long * (1 - math.sin(math.pi / 2 * i / k)) for i in range(k + 1)]
        zs = sorted(z for z in zs if a - 1e-9 <= z <= b + 1e-9)
        out = zs[:1]
        for z in zs[1:]:
            if z - out[-1] > (self.z1 - self.z0) * .004:
                out.append(z)
        out[-1] = zs[-1]
        return out

    def shell(self, kit, m, upper=True, n=36, along=16, gap=.0005, lip=.0012, z=None, out=0.0, close=True, lift=0.0):
        """One moulding, crown or belly, with its edge turned in at the split line and its ends closed."""
        zs = self.stations(6 if LOW else along, *(z or ()))
        a = [-90 + 180 * i / n for i in range(n + 1)] if not LOW else [-90 + 15 * i for i in range(13)]
        rows = []
        for s in zs:
            ring = []
            for q in a:
                p = self.point(s, q if upper else math.copysign(180 - abs(q), q if q else 1), out)
                # the last points come down to the split line: hold them half the gap away from it
                yp = self.part(s) if callable(self.part) else self.part
                p.y = max(p.y, yp + gap / 2) if upper else min(p.y, yp - gap / 2)
                p.y += lift
                ring.append(p)
            edge = Vector((lip, 0, 0))
            rows.append([ring[0] + edge, *ring, ring[-1] - edge])
        kit.grid(rows, m, flip=not upper)
        for ring, front in ((rows[0], False), (rows[-1], True)):
            if close:
                kit.calls += 1
                kit.face([kit.bm.verts.new(kit.point(p)) for p in ring], m, flip=front == upper)

    def band(self, kit, m, inset=.0011, high=.0022, along=16):
        """The dark tongue between the two shells."""
        if LOW:
            return
        rows = []
        for s in self.stations(along):
            w = self.size(s)[0] - inset
            yp = self.part(s) if callable(self.part) else self.part
            rows.append([(x, yp + y, s) for x, y in ((w, -high / 2), (w, high / 2), (-w, high / 2), (-w, -high / 2))])
        rows[0] = [(x, y, z + inset) for x, y, z in rows[0]]
        rows[-1] = [(x, y, z - inset) for x, y, z in rows[-1]]
        kit.rings(rows, m)


# ---------------------------------------------------------------- fasteners and small fittings

def screw(k, centre, axis, r, m, kind='screw', proud=.55, phase=None):
    """Socket or star head seated on a face; `proud` is its height over its radius."""
    if LOW:
        return
    c, w = Vector(centre), Vector(axis).normalized()
    h = r * proud
    k.revolve([(r, -r * .3), (r, h * .72), (r * .86, h)], m, c, w, seg=8)
    k.disc(c + w * h, w, r * .86, kind, m.name.split('|')[1], seg=8)


def sunk_screw(k, centre, axis, r, dark, m):
    """A screw at the bottom of its moulded counterbore, drawn as a dark ring round the head."""
    if LOW:
        return
    c, w = Vector(centre), Vector(axis).normalized()
    k.revolve([(r * 1.45, -r * .5), (r * 1.45, r * .06), (r * 1.2, r * .10), (r * 1.0, r * .05)], dark, c, w, seg=12)
    k.disc(c + w * r * .05, w, r, 'torx', m.name.split('|')[1], seg=10)


def eye(k, centre, axis, r, ring, up=(0, 1, 0), seg=20, patch='lens', depth=.25):
    """A small camera: bezel standing on the skin, recessed glass."""
    c, w = Vector(centre), Vector(axis).normalized()
    k.revolve([(r * 1.32, -r * .5), (r * 1.32, r * .16), (r * 1.18, r * .30), (r * 1.02, r * .26), (r * .96, r * (.26 - depth))],
              ring, c, w, seg=seg)
    k.disc(c + w * r * (.24 - depth), w, r * .98, patch, seg=seg, up=up, dome=r * .12)


def lens(k, centre, axis, r, F, up=(0, 1, 0), seg=40, hood=.30):
    """A camera objective: hood with a stepped bezel, focus ring, domed coated glass set back in it."""
    c, w = Vector(centre), Vector(axis).normalized()
    k.revolve([(r * 1.16, -r * .30), (r * 1.16, 0), (r * 1.10, r * .05), (r * 1.10, r * (hood - .06)), (r * 1.06, r * hood),
               (r * .98, r * hood)], F.black, c, w, seg=seg)
    k.revolve([(r * .98, r * hood), (r * .93, r * (hood - .05)), (r * .90, r * (hood - .14))], F.anod, c, w, seg=seg)
    k.revolve([(r * .90, r * (hood - .14)), (r * .80, r * (hood - .16)), (r * .77, r * (hood - .26))], F.black, c, w, seg=seg)
    if not LOW:                                         # the silver ring that shows at a glance it is glass, not a hole
        k.revolve([(r * 1.162, r * -.02), (r * 1.175, r * .01), (r * 1.175, r * .05), (r * 1.11, r * .055)], F.steel, c, w, seg=seg)
    k.disc(c + w * r * (hood - .26), w, r * .78, 'lens', seg=seg, up=up, dome=r * .10)


def lamp(k, centre, axis, size, colour, F, fore=(0, 0, 1)):
    """A position light: ribbed lens pressed into a dark seat. size (along fore, across, height)."""
    with k.at(centre, axis, fore):
        a, b, h = size
        if not LOW:
            k.slab((0, h * .02, 0), (b * 1.35, h * .5, a * 1.18), F.black, r=b * .5, top=h * .12, rings=1)
        k.slab((0, h * .40, 0), (b, h, a), mat('lamp_' + colour), r=b * .42, top=min(h, b) * .38, rings=2)


def antenna(k, base, axis, length, F, r=.0042, fore=(0, 0, 1)):
    """A folding rod aerial: knurled swivel, sleeve and cap."""
    with k.at(base, axis, fore):
        k.revolve([(r * 1.7, -r), (r * 1.7, r * 1.6), (r * 1.3, r * 2.2)], F.anod, seg=16)
        k.revolve([(r * 1.3, r * 2.2), (r * 1.15, r * 4), (r, r * 4.6), (r * .82, length - r), (r * .5, length - r * .2), (0, length)], F.rubber, seg=12)


def gnss_mast(k, base, F, height=.075, r=.026):
    """A satellite receiver on its folding mast: foot with two screws, hinge, carbon tube, puck with its arrow to the nose."""
    with k.at(base):
        k.slab((0, .0022, 0), (.034, .0044, .024), F.anod, r=.006, top=.001, rings=1)
        for s in (-1, 1):
            screw(k, (s * .0125, .0044, 0), (0, 1, 0), .0025, F.steel)
            k.box((s * .0060, .0100, 0), (.0025, .0125, .0125), F.anod, .0008)
        if not LOW:
            k.revolve([(.0021, -.0092), (.0021, .0092)], F.steel, (0, .0110, 0), (1, 0, 0), seg=10)
        k.revolve([(.0044, 0), (.0044, .0165), (.0050, .0170), (.0050, .0230), (.0042, .0240)], F.anod, (0, .0062, 0), seg=14)
        k.cf_tube((0, .028, 0), (0, height - .004, 0), .0035, seg=12, caps=False)
        k.revolve([(.0042, -.010), (.0052, -.006), (.012, -.003), (r * .90, 0), (r, .0024), (r, .0105), (r * .94, .0135), (r * .84, .0150)], F.black,
                  (0, height, 0), seg=36)
        k.disc((0, height + .0150, 0), (0, 1, 0), r * .84, 'gnss', seg=36, up=(0, 0, 1))
        if not LOW:
            k.revolve([(r * 1.004, .0050), (r * 1.004, .0058)], F.seam, (0, height, 0), seg=36)


def rubber_foot(k, centre, size, F, fore=(0, 0, 1), up=(0, 1, 0)):
    """An overmoulded pad; its underside is the contact plane at centre.y - size.y / 2."""
    with k.at(centre, up, fore):
        w, h, d = size
        k.slab((0, 0, 0), (w, h, d), F.rubber, r=min(w, d) * .35, top=h * .22, bottom=h * .22, rings=2)


def harness(k, points, r, m, per=5, seg=7):
    if LOW:
        return
    k.tube(ak.spline(points, per), r, m, seg=seg)


# ---------------------------------------------------------------- structure

def cheek(k, r1, r2, length, thick, m, y, bevel=.0008, hole=0.0):
    """One lug of a hinge fork: a strap from the body (radius r1 at the origin) to the pin (radius r2 at z = length)."""
    holes = [circle(hole, 14, (0, length))] if hole and not LOW else ()
    k.plate(stadium(r1, r2, length), thick, m, holes=holes, bevel=bevel, y=y)


def pin(k, centre, axis, r, length, F, cap=1.5):
    """A hinge pin with a low cap at each end and a socket in the upper one."""
    if LOW:
        return
    c, w = Vector(centre), Vector(axis).normalized()
    for s in (1, -1):
        e = c + w * s * length / 2
        k.revolve([(r * cap, -r * .2), (r * cap, r * .35), (r * cap * .86, r * .6)], F.steel, e, w * s, seg=20)
        k.disc(e + w * s * r * .6, w * s, r * cap * .86, 'screw', '#c9ced0', seg=20)
    k.revolve([(r, -length / 2), (r, length / 2)], F.steel, c, w, seg=14)


def tube_clamp(k, r, F, size, m=None, bolts=2, head=.0036, gap=.0014, crown=1.0):
    """A split clamp round a tube along local z: two milled halves, a gap, bolts through both. size (across, high, long)."""
    m = m or F.anod
    w, h, d = size
    if LOW:
        k.slab((0, 0, 0), (w * .94, h, d), m, r=.001, caps=(True, True))
        return
    n = 5 if LOW else 12
    with k.at((0, 0, -d / 2), (0, 0, 1), (0, 1, 0)):               # local (x, z) of the plate is (across, up); y runs along
        for s in (1, -1):
            flip = lambda pts: [(x, y * s) for x, y in pts]
            a0 = math.asin(gap / 2 / r)
            arc = [(r * math.cos(t), r * math.sin(t)) for t in np.linspace(a0, math.pi - a0, n)]
            c = min(w, h) * .16
            q = w * .5 * crown
            outer = [(-w / 2, gap / 2), (-w / 2, h * .30), (-q + c, h / 2), (q - c, h / 2), (w / 2, h * .30), (w / 2, gap / 2)]
            k.plate(flip(arc + outer), d, m, bevel=.0007)
    x = (w / 2 + r) / 2
    y = h * .30 + (h * .20) * max(0, (w / 2 - x)) / max(1e-6, w / 2 - (w / 2 * crown - min(w, h) * .16))
    for s in (1, -1):
        for i in range(bolts):
            z = (i - (bolts - 1) / 2) * d * .52
            y1 = min(h / 2, y)
            screw(k, (s * x, y1, z), (0, 1, 0), head, F.steel, proud=.8)
            screw(k, (s * x, -y1, z), (0, -1, 0), head * .92, F.steel, proud=.5)


def fold_collar(k, r, F, sleeve=None):
    """The folding joint of a tube arm along local z, hinge at z = 0: two sockets, side lugs with their pin, and the
    knurled locking sleeve screwed over the split. About 74 mm long for a 48 mm tube."""
    R, m = r * 1.20, sleeve or F.anod
    L = r * 1.45
    if LOW:
        k.revolve([(r, -L * 1.5), (R, -L * 1.5), (R, -L * .55)], m, axis=(0, 0, 1), seg=24)
        k.revolve([(R * 1.13, -L * .55), (R * 1.13, L * .55)], F.anod, axis=(0, 0, 1), seg=24)
        k.revolve([(R, L * .55), (R, L * 1.5), (r, L * 1.5)], m, axis=(0, 0, 1), seg=24)
        return
    k.revolve([(r, -L * 1.5), (R * .96, -L * 1.5), (R, -L * 1.44), (R, -L * .62), (R * .96, -L * .58)], m, axis=(0, 0, 1), seg=28)
    k.revolve([(R * .96, L * .58), (R, L * .62), (R, L * 1.44), (R * .96, L * 1.5), (r, L * 1.5)], m, axis=(0, 0, 1), seg=28)
    Rk = R * 1.13
    k.revolve([(R * .9, -L * .57), (Rk * .97, -L * .57), (Rk, -L * .52)], F.anod, axis=(0, 0, 1), seg=36)
    knurl = mat('knurl', '#6d757a')
    at, n, size = k.picture('knurl'), 36, .014
    turns = max(1, round(TAU * Rk / size))
    per = max(2, round(n / turns))
    for q in range(turns):
        a = [TAU * (q + j / per) / turns for j in range(per + 1)]
        k.grid([[(Rk * math.cos(t), Rk * math.sin(t), z) for t in a] for z in (-L * .52, L * .52)], knurl, flip=True,
               uv=[[at(j / per, v) for j in range(per + 1)] for v in (0, 1)])
    k.revolve([(Rk, L * .52), (Rk * .97, L * .57), (R * .9, L * .57)], F.anod, axis=(0, 0, 1), seg=36)
    # hinge lugs under the tube, one leaf from each socket, and the pin across
    y = -R - r * .16
    for s, side in ((-1, (-1, 1)), (1, (0,))):
        for q in side:
            with k.at((q * r * .36, y, 0), (1, 0, 0), (0, 0, s)):
                k.plate([(-r * .30, -r * .32), (r * .34, -r * .32), (r * .52, L * .72), (r * .52, L * 1.36), (r * .20, L * 1.36), (-r * .30, r * .30)],
                        r * (.24 if q else .40), m, bevel=.0006, y=-r * (.12 if q else .20))
    pin(k, (0, y, 0), (1, 0, 0), r * .12, r * 1.02, F, cap=1.7)
    k.decal((0, Rk + .0001, 0), (r * .42, L * .8), 'arrow', up=(0, 0, 1), right=(-1, 0, 0))


def moulded_arm(k, path, sizes, F, m, up=(0, 1, 0), ribs=.016, hollow=.62):
    """A moulded arm: rounded on top and sides, open channel below with cross ribs and the motor leads. sizes: (half width,
    half height) along the path."""
    path = [Vector(q) for q in path]
    f = table([(i / (len(sizes) - 1), *s) for i, s in enumerate(sizes)])
    length = [0.]
    for a, b in zip(path, path[1:]):
        length.append(length[-1] + (b - a).length)
    size = lambda i: f(length[i] / length[-1])
    q = 3 if LOW else 5

    def skin(i):
        w, h = size(i)
        pts = [(w * .93, -h), (w, -h * .86)]
        for a in np.linspace(0, math.pi, 2 * q + 1):
            n = 2.9
            pts.append((w * math.copysign(abs(math.cos(a)) ** (2 / n), math.cos(a)), h * .05 + h * .95 * abs(math.sin(a)) ** (2 / n)))
        return pts + [(-w, -h * .86), (-w * .93, -h)]

    def channel(i):
        w, h = size(i)
        t = min(.0016, w * .22)
        top = -h + 2 * h * hollow
        return [(-w * .93, -h), (-w * .93 + t, -h), (-w * .80 + t, top), (w * .80 - t, top), (w * .93 - t, -h), (w * .93, -h)]
    k.grid(k.sections(path, skin, up), m, flip=True)
    for ring, turn in ((0, True), (-1, False)):
        k.calls += 1
        pts = k.sections(path, skin, up)[ring]
        k.face([k.bm.verts.new(k.point(p)) for p in pts], m, flip=turn)
    if LOW:
        k.grid(k.sections(path, lambda i: [(-size(i)[0] * .93, -size(i)[1]), (size(i)[0] * .93, -size(i)[1])], up), F.dark, flip=True)
        return
    k.grid(k.sections(path, channel, up), F.dark, flip=True)
    side = [Vector(up).cross((path[min(i + 1, len(path) - 1)] - path[max(0, i - 1)]).normalized()).normalized() for i in range(len(path))]
    n = max(2, int(length[-1] / ribs))
    for j in range(1, n):
        s = length[-1] * j / n
        i = max(0, next(i for i in range(len(length)) if length[i] >= s - 1e-9) - 1)
        t = (s - length[i]) / max(1e-9, length[min(i + 1, len(length) - 1)] - length[i])
        p = path[i].lerp(path[min(i + 1, len(path) - 1)], t)
        d = (path[min(i + 1, len(path) - 1)] - path[i]).normalized()
        w, h = f(s / length[-1])
        with k.at(p, up, d):
            k.box((0, h * (hollow - 1) + h * .12, 0), (w * 1.52, h * (2 * hollow - .55), .0010), F.dark)
    lead = [p + Vector(up) * (-size(i)[1] * (1.62 - hollow)) for i, p in enumerate(path)]
    for e in (-.36, 0, .36):
        k.tube([p + side[i] * size(i)[0] * e for i, p in enumerate(lead)], min(.0011, size(0)[0] * .11), F.cable, seg=5, caps=(False, False))


# ---------------------------------------------------------------- motor and propeller

def outrunner(fixed, turning, pivot, R, low, top, F, up=(0, 1, 0), fore=(0, 0, 1), bell=None, poles=14, teeth=12, spokes=8):
    """An external-rotor motor below the propeller plane at `pivot`. low, top: heights of its foot and of the bell's crown
    relative to the pivot (both negative). `fixed` gets foot, bearing tube, wound stator; `turning` the bell with its magnets."""
    H, bell = top - low, bell or F.alloy
    gap = low + H * .27                                      # the bell's lower lip; the windings show below it
    with fixed.at(pivot, up, fore):
        k = fixed
        k.revolve([(0, low), (R * .80, low), (R * .86, low + H * .03), (R * .86, low + H * .09), (R * .80, low + H * .13), (R * .30, low + H * .13)],
                  F.anod, seg=32)
        if LOW:
            k.revolve([(R * .80, low + H * .13), (R * .80, gap + H * .05)], F.copper, seg=24)
        else:
            for i in range(4):
                a = TAU * (i + .5) / 4
                screw(k, (R * .60 * math.cos(a), low + H * .13, R * .60 * math.sin(a)), (0, 1, 0), R * .075, F.steel)
            k.revolve([(R * .30, low + H * .13), (R * .24, low + H * .20), (R * .24, top - H * .22)], F.steel, seg=16)
            at = k.picture('copper')
            y0, y1 = low + H * .155, low + H * .74
            for i in range(teeth):
                a = TAU * i / teeth
                with k.at((0, 0, 0), (0, 1, 0), (math.sin(a), 0, math.cos(a))):
                    ym, hy, wide = (y0 + y1) / 2, (y1 - y0) / 2, R * .118
                    loop = [(wide * math.copysign(abs(math.cos(t)) ** .55, math.cos(t)), hy * math.copysign(abs(math.sin(t)) ** .35, math.sin(t)))
                            for t in (TAU * (j + .5) / 8 for j in range(8))]
                    rows = [[(x * s, ym + y * (.9 if e else 1), r) for x, y in loop] for r, s, e in
                            ((R * .42, .66, 0), (R * .72, 1.10, 0), (R * .755, 1.02, 1))]
                    uv = [[at(j / 8, v) for j in range(9)] for v in (0, .85, 1)]
                    k.rings(rows, F.copper, caps=(False, True), uv=uv)
                    w = R * .165
                    k.box((0, ym, R * .795), (w * 2, hy * 1.66, R * .05), F.lam)
    with turning.at(pivot, up, fore):
        k = turning
        # flux ring: chamfered lip, wall, shoulder turning in to the spokes, and the bore
        k.revolve([(R * .925, gap), (R * .985, gap), (R, gap + H * .025), (R, top - H * .30)], F.bell, seg=48)
        k.revolve([(R, top - H * .30), (R * 1.004, top - H * .29), (R * 1.004, top - H * .245), (R * .99, top - H * .20), (R * .93, top - H * .12), (R * .84, top - H * .075)],
                  bell, seg=48)
        if LOW:
            k.revolve([(R * .84, top - H * .075), (R * .30, top), (0, top)], bell, seg=24)
            return
        k.revolve([(R * .84, top - H * .075), (R * .82, top - H * .13), (R * .925, top - H * .24)], bell, seg=48)
        k.revolve([(R * .925, top - H * .24), (R * .925, gap)], F.steel, seg=28)
        r0, r1 = R * .33, R * .85
        for i in range(spokes):
            a = TAU * (i + .5) / spokes
            with k.at((0, 0, 0), (0, 1, 0), (math.sin(a), 0, math.cos(a))):
                rows = []
                for r, w, y, t in ((r0, .080, top - H * .010, .11), ((r0 + r1) / 2, .070, top - H * .030, .085), (r1, .115, top - H * .076, .07)):
                    w, t = w * R, t * H
                    rows.append([(w, y - w * .25, r), (w * .7, y, r), (-w * .7, y, r), (-w, y - w * .25, r), (-w * .8, y - t, r), (w * .8, y - t, r)])
                k.rings(rows, bell, caps=(False, False))
        k.revolve([(R * .20, top - H * .16), (R * .33, top - H * .14), (R * .36, top - H * .10), (R * .36, top - H * .02), (R * .34, top), (0, top)], bell, seg=28)
        for i in range(poles):
            a = TAU * i / poles
            with k.at((0, 0, 0), (0, 1, 0), (math.sin(a), 0, math.cos(a))):
                k.box((0, (gap + top - H * .24) / 2 + H * .01, R * .895), (R * .34, H * .44, R * .05), F.steel)


def blade_section(chord, thick, camber, n):
    """Closed section about 35 % chord, x toward the leading edge; the trailing edge keeps .3 mm or 3 % of the chord."""
    s = ak.naca(camber, .42, thick, n)
    edge = min(.0003, chord * .03) / chord / 2
    up = s[:n, 1] + edge * s[:n, 0]
    lo = s[n:, 1] - edge * s[n:, 0]
    return np.column_stack((.35 - s[:, 0], np.concatenate((up, lo))))


def propeller(hub, blades, pivot, R, turn, clock, F, kind='folding', e=None, boss=None, up=(0, 1, 0), fore=(0, 0, 1), lift=0.0,
              chord=.19, stations=20, n=11):
    """Two folding blades on their pivot screws between hub plates. turn: +1 when the shaft turns about its own +y.

    kind 'folding' is a moulded quick-release hub with plastic blades, 'clamp' a machined clamp with carbon blades.
    R: tip radius. clock: angle of the first blade from local +x toward +z. e: pivot radius, boss: hub plate half width.
    `blades` receives only what blurs with speed; the hub stays solid.
    """
    carbon = kind == 'clamp'
    e, boss = e or R * (.074 if carbon else .078), boss or R * (.034 if carbon else .040)
    t = R * (.0125 if carbon else .016)                      # thickness of the blade's root lug
    n, stations = (4, 6) if LOW else (n, stations)
    m = mat('twill') if carbon else mat('poly', '#dce4ec')
    c_at = table([(0, .062), (.09, .070), (.14, .105), (.20, .165), (.28, chord), (.40, chord * .985), (.60, chord * .81), (.80, chord * .605),
                  (.90, chord * .50), (.955, chord * .41), (.985, chord * .26), (1, chord * .10)])
    twist = table([(0, 0), (.10, 7), (.17, 20), (.25, 22.5), (.40, 18.5), (.60, 13.5), (.80, 10), (1, 7.5)])
    thick = table([(0, .24), (.15, .20), (.25, .125), (.5, .095), (1, .075)])
    sweep = table([(0, 0), (.3, .012), (.7, .004), (.9, -.010), (1, -.036)])
    at_twill, at_poly, at_tip = blades.picture('twill'), blades.picture('poly'), blades.picture('paint')
    for b in (0, 1):
        th = clock + b * math.pi
        span = (math.cos(th), 0, math.sin(th))
        with blades.at(pivot, up, fore):
            # local frame of one blade: z out along the span, x toward the leading edge
            lead = Vector((math.sin(th), 0, -math.cos(th))) * turn
            Y, S = Vector((0, 1, 0)), Vector(span)

            def ring(s, inset=1.0):
                c = float(c_at(s)[0]) * R * inset
                sec = blade_section(c, float(thick(s)[0]), .042 if s > .2 else .042 * max(0, (s - .1) / .1), n) * c
                a = math.radians(float(twist(s)[0]))
                x = sec[:, 0] * math.cos(a) - sec[:, 1] * math.sin(a) + float(sweep(s)[0]) * R
                y = sec[:, 0] * math.sin(a) + sec[:, 1] * math.cos(a) + lift + .010 * R * s * s
                return [S * (s * R) + lead * p + Y * q for p, q in zip(x, y)]
            root = (e + boss * 1.05) / R
            ss = root + (1 - root) * (1 - np.cos(np.linspace(.32, math.pi * .985, stations))) / 2
            ss = (ss - ss[0]) / (ss[-1] - ss[0]) * (1 - root) + root
            k_tip = min(range(len(ss)), key=lambda i: abs(ss[i] - .925))
            ss[k_tip] = .925
            rows = [ring(s) for s in ss]
            # the lug: a round eye about the pivot, flat top and bottom, growing into the first section
            count = 2 * n - 1
            first = rows[0]
            mid = S * (ss[0] * R) + Y * lift
            wide = max((Vector(p) - mid).dot(lead) for p in first), min((Vector(p) - mid).dot(lead) for p in first)
            neck = []
            for f_ in (0., .5):
                r_ = S * (e + boss * .55 + (ss[0] * R - e - boss * .55) * f_)
                g = f_ * f_ * (3 - 2 * f_)
                neck.append([])
                for i, p in enumerate(first):
                    q = Vector(p) - mid
                    a = q.dot(lead)
                    x = (a - sum(wide) / 2) / ((wide[0] - wide[1]) / 2) * boss * .80
                    upper = i < n
                    y = (t / 2 if upper else -t / 2) if 0 < i < count - 1 and i != n - 1 else 0
                    neck[-1].append(r_ + lead * (x * (1 - g) + a * g) + Y * (lift + y * (1 - g) + q.dot(Y) * g))
            flip = turn < 0
            size = .048
            def lay(rs, dist, mat_, at, tile):
                """Rows cut into lengths of one repeat along the span."""
                i = 0
                while i < len(rs) - 1:
                    j = i + 1
                    while j < len(rs) - 1 and dist[j + 1] - dist[i] <= tile:
                        j += 1
                    reach = max(tile, dist[j] - dist[i])
                    pts, uv = rs[i:j + 1], []
                    for a_, r_ in enumerate(pts):
                        xs = [(Vector(p) - S * Vector(p).dot(S)).dot(lead) for p in r_]
                        half = max(max(map(abs, xs)), 1e-6)
                        wide_ = max(tile, 2 * half)
                        uv.append([at(.5 + x / wide_, (dist[i + a_] - dist[i]) / reach) for x in xs + xs[:1]])
                    blades.grid(pts, mat_, close_v=True, flip=flip, uv=uv)
                    i = j
            allrows = neck + rows
            reach = [Vector(np.mean([tuple(p) for p in r], axis=0)).dot(S) for r in allrows]
            cut = 2 + k_tip
            lay(allrows[:cut + 1], reach[:cut + 1], m, at_twill if carbon else at_poly, size if carbon else .060)
            lay(allrows[cut:], reach[cut:], F.tip, at_tip, .08)
            blades.calls += 1
            blades.face([blades.bm.verts.new(blades.point(p)) for p in rows[-1]], F.tip, [at_tip(.5 + .01 * i, .5 + .013 * (i % 5)) for i in range(count)], flip=not flip)
            # the eye round the pivot screw
            with blades.at(S * e + Y * (lift - t / 2), Y, S):
                eye_ = [(boss * .80 * math.cos(a), boss * .80 * math.sin(a)) for a in np.linspace(math.pi - .62, TAU + .62, segs(14, 6))]
                blades.plate(eye_, t, m, bevel=0)
    with hub.at(pivot, up, fore):
        k = hub
        with k.at((0, 0, 0), (0, 1, 0), (math.cos(clock), 0, math.sin(clock))):
            metal = F.alloy if carbon else F.dark
            bar = stadium(boss * .98, boss * .98, 2 * e, 12)
            bar = [(x, z - e) for x, z in bar]
            if carbon:                                       # waisted machined plates
                q = segs(9, 4)
                arc = lambda s: [(boss * math.cos(a), s * e + boss * math.sin(a)) for a in np.linspace(-.35, math.pi + .35, q)]
                a = arc(1)
                bar = a + [(-boss * .80, 0)] + [(-x, -z) for x, z in a] + [(boss * .80, 0)]
            th = t * (.62 if carbon else .70)
            lo = lift - t / 2 - R * .0006
            hi = lift + t / 2 + R * .0006
            k.plate(bar, th, metal, bevel=t * .14, y=lo - th)
            k.plate(bar, th, metal if carbon else F.black, bevel=t * .16, y=hi)
            top = hi + th
            # adaptor between bell and hub, spacer between the plates, centre fixing
            k.revolve([(boss * .86, lo - th - R * .03), (boss * .86, lo - th)], metal, seg=20)
            k.revolve([(boss * .50, lo), (boss * .50, hi)], metal, seg=14)
            for s in (-1, 1):
                screw(k, (0, top, s * e), (0, 1, 0), boss * .40, F.steel, proud=.42)
                if not LOW:
                    k.revolve([(boss * .30, lo), (boss * .30, hi)], F.steel, (0, 0, s * e), seg=10)
            if carbon:
                for s in (-1, 1):
                    screw(k, (0, top, s * boss * .55), (0, 1, 0), boss * .26, F.steel, proud=.8)
            else:                                            # the sprung button of a quick-release hub
                k.revolve([(boss * .66, top - t * .1), (boss * .66, top + t * .16), (boss * .58, top + t * .26), (boss * .30, top + t * .30), (0, top + t * .30)],
                          F.dark, seg=20)
            return top


def motor_leads(k, start, end, r, F, side=(1, 0, 0), sag=.004):
    """Three phase wires from the motor's foot into the arm."""
    if LOW:
        return
    a, b, s = Vector(start), Vector(end), Vector(side).normalized()
    for i in (-1, 0, 1):
        k.tube(ak.spline([a + s * i * r * 2.3, a.lerp(b, .5) + s * i * r * 2.15 + Vector((0, -sag, 0)), b + s * i * r * 2.0], 4), r, F.cable, seg=6)


# ---------------------------------------------------------------- payload

def damper(k, centre, size, F, ball=.0042, high=.010, corner=None):
    """Two plates on four rubber balls; centre is the middle of the LOWER plate's underside. size (x, z)."""
    w, d = size
    r = corner or min(w, d) * .22
    t = max(.0010, high * .11)
    with k.at(centre):
        window = [] if LOW else [rounded(w * .42, d * .42, r * .5)]
        k.plate(rounded(w, d, r), t, F.twill if min(w, d) > .05 else F.anod, holes=window, bevel=t * .2)
        k.plate(rounded(w * .94, d * .94, r), t, F.anod, holes=window, bevel=t * .2, y=high - t)
        for sx in (-1, 1):
            for sz in (-1, 1):
                x, z = sx * (w / 2 - r * .80), sz * (d / 2 - r * .80)
                m = high / 2
                b = ball
                k.revolve([(b * .55, -t * .9), (b * .62, 0), (b * .42, t * .9), (b * .42, t * 1.05), (b * .92, m - b * .42), (b, m), (b * .92, m + b * .42), (b * .42, high - t * 1.05),
                           (b * .42, high - t)], F.rubber, (x, 0, z), seg=14)


def servo_can(k, centre, axis, r, length, F, face=True, m=None, body=None):
    """A flat gimbal motor: stator can, turned rim, cap with three screws. It runs from centre along axis."""
    c, w = Vector(centre), Vector(axis).normalized()
    k.revolve([(0, 0), (r * .95, 0), (r, length * .06), (r, length * .60)], body or F.anod, c, w, seg=32)
    k.revolve([(r, length * .60), (r * .955, length * .63), (r * .955, length * .70), (r, length * .73), (r, length * .92), (r * .94, length), (r * .60, length)], m or F.alloy, c, w, seg=32)
    if face:
        k.revolve([(r * .60, length), (r * .57, length * .93), (0, length * .93)], F.black, c, w, seg=24)
        u, v, _ = ak.frame(w)
        for i in range(3):
            a = TAU * i / 3 + .5
            screw(k, c + (u * math.cos(a) + v * math.sin(a)) * r * .77 + w * length, w, r * .085, F.steel, 'torx')
    else:
        k.revolve([(r * .60, length), (0, length)], m or F.alloy, c, w, seg=24)


def ribbon(k, points, width, across, per=6, thick=.0003):
    """A flat flexible cable; `across` is its width direction."""
    if LOW:
        return
    path = ak.spline(points, per)
    a, at, m = Vector(across).normalized(), k.picture('ribbon'), mat('ribbon')
    dist = [0.]
    for p, q in zip(path, path[1:]):
        dist.append(dist[-1] + (q - p).length)
    cell = .014
    normals = []
    for i in range(len(path)):
        t = path[min(i + 1, len(path) - 1)] - path[max(0, i - 1)]
        normals.append(t.cross(a).normalized())
    i = 0
    while i < len(path) - 1:
        j = i + 1
        while j < len(path) - 1 and dist[j + 1] - dist[i] <= cell:
            j += 1
        for s in (1, -1):
            rows = [[path[q] + normals[q] * thick * s + a * width * e for e in (-.5, .5)] for q in range(i, j + 1)]
            uv = [[at((dist[q] - dist[i]) / max(cell, dist[j] - dist[i]), e) for e in (0, 1)] for q in range(i, j + 1)]
            k.grid(rows, m, flip=s > 0, uv=uv)
        i = j


def gimbal(fixed, head, pivot, F, w, rh, roof, yaw=None, motor=None, arm=None, tint=None, plate=None, ball=.0042, high=.010, side=1):
    """Three-axis mount for a head of half width w that needs radius rh about the pitch axis (local x through pivot).

    From the hull down: damper plates under `roof` (y), yaw motor on the plate at z = pivot + yaw, yaw arm down to the roll
    motor behind the head, L-shaped roll arm round to the pitch motor on one side (`side`: +1 port). All of it is fixed;
    only what the caller builds in `head` turns with DRONE_GIMBAL.
    """
    P = Vector(pivot)
    g = max(.0008, rh * .035)                                 # running clearance
    motor = motor or rh * .56
    tm = motor * .62
    arm = arm or motor * .30
    zr = -(rh + g) - arm * .5                                 # middle of the roll arm's cross piece
    back = zr - arm * .2                                      # front face of the roll motor
    yaw = back - tm * .5 if yaw is None else yaw
    k, M, xa = fixed, tint or F.panel, w + g + arm * .55
    servo_can(k, P + Vector((side * (w + g), 0, 0)), (side, 0, 0), motor, tm, F)                   # pitch, beside the head
    servo_can(k, P + Vector((0, 0, back - tm)), (0, 0, 1), motor, tm, F, face=False)               # roll, behind it
    # the roll arm: from the pitch motor back round the corner to the roll motor's front
    corner = motor * .9
    path = [Vector((side * xa, 0, motor * .55)), Vector((side * xa, 0, -motor * .5))]
    path += [Vector((side * (xa - corner * (1 - math.cos(t))), 0, zr + corner * (1 - math.sin(t)))) for t in
             np.linspace(0, math.pi / 2, 3 if LOW else 8) if zr + corner * (1 - math.sin(t)) < -motor * .55]
    path += [Vector((-side * motor * .55, 0, zr))]
    h = motor * 1.25
    k.sweep([P + p for p in path], lambda i: rounded(arm, h * (1 if i else .8), arm * .38, 2), M, up=(0, 1, 0))
    k.revolve([(motor * 1.05, -arm * .15), (motor * 1.09, 0), (motor * 1.09, arm * 1.15), (motor * 1.02, arm * 1.3), (motor * .98, arm * 1.3)], M,
              P + Vector((side * (w + g), 0, 0)), (side, 0, 0), seg=32)                        # its eye round the pitch motor
    # the yaw arm: up behind the roll motor to the yaw motor under the damper
    plate_y = roof - high                                     # underside of the lower damper plate
    tw = max(tm * .55, rh * .16)
    y1 = plate_y - tw - P.y                                   # underside of the yaw motor
    zb = back - tm - arm * .45
    k.revolve([(0, -arm * .55), (motor * .98, -arm * .55), (motor * .98, arm * .62), (motor * .91, arm * .95), (0, arm * .95)], M, P + Vector((0, 0, zb)), (0, 0, -1), seg=32)
    for i in range(3):
        a = TAU * i / 3 - .52
        screw(k, P + Vector((motor * .72 * math.cos(a), motor * .72 * math.sin(a), zb - arm * .95)), (0, 0, -1), motor * .085, F.steel, 'torx')
    path = [Vector((0, 0, zb)), Vector((0, max(motor * .3, y1 - motor * .5), zb))]
    if abs(yaw - zb) > motor:                                 # reach forward or aft to the yaw axis
        q = motor * .45 * (1 if yaw > zb else -1)
        path += [Vector((0, y1 - abs(q) * (1 - math.sin(t)) - arm * .45, zb + q * (1 - math.cos(t)))) for t in np.linspace(.35, math.pi / 2, 2 if LOW else 5)]
        path += [Vector((0, y1 - arm * .45, yaw + motor * .5 * (1 if yaw > zb else -1)))]
    else:
        path += [Vector((0, y1 + tw * .5, zb + arm * .1))]
    k.rings(strap([P + p for p in path], motor * 1.15, arm * 1.1, (1, 0, 0)), M)
    servo_can(k, P + Vector((0, y1, yaw)), (0, 1, 0), motor * 1.05, tw, F, face=False)
    pw, pd = plate or (motor * 3.6, motor * 3.2)
    damper(k, (P.x, plate_y, P.z + yaw), (pw, pd), F, ball, high)
    # flat cables: plate to roll motor behind the yaw arm, roll motor to pitch motor outside the roll arm
    s = -side
    ribbon(k, [P + Vector((s * motor * .75, y1 + tw * .6, yaw - motor * .2)), P + Vector((s * motor * 1.30, y1 * .72, zb - arm * .2)),
               P + Vector((s * motor * 1.22, y1 * .2, zb + arm * .3)), P + Vector((s * motor * .96, -motor * .12, back - tm * .5))],
           motor * .42, (0, .35, 1))
    ribbon(k, [P + Vector((side * motor * .9, motor * .1, back - tm * .45)), P + Vector((side * xa * .92, motor * .2, zr - arm * .75)),
               P + Vector((side * (xa + arm * .95), motor * .1, zr * .70)), P + Vector((side * (w + g + tm * .62), 0, -motor * .93))],
           motor * .40, (0, 1, 0))
    return y1


def strap(path, wide, thick, across):
    """Rings of a flat bar bent along a path; `across` is its wide direction."""
    a, rows = Vector(across).normalized(), []
    shape = rounded(wide, thick, thick * .38, 2)
    for i, p in enumerate(path):
        t = (path[min(i + 1, len(path) - 1)] - path[max(0, i - 1)]).normalized()
        n = t.cross(a).normalized()
        rows.append([p + a * x + n * y for x, y in shape])
    return rows


# ---------------------------------------------------------------- power

def battery(k, centre, size, F, picture='battery_1', m=None, handle=True, latch=True, back=-1, part=.46):
    """A removable pack: finned lower tray, moulded lid, charge display, two sprung release tabs, a strap handle, contacts.
    centre: middle of the pack; size (x, y, z). back: which end (-1 aft) carries latch and handle."""
    x, y, z = centre
    w, h, d = size
    m = m or F.panel
    r = min(w, d) * .13
    split = y - h / 2 + h * part
    k.slab((x, (y - h / 2 + split) / 2 - h * .005, z), (w, split - y + h / 2, d), F.black, r=r, bottom=h * .06, rings=1, k=5)
    if not LOW:
        k.slab((x, split, z), (w * .985, h * .05, d * .99), F.seam, r=r, k=5)
        for s in (-1, 1):                                    # cooling fins along the tray
            for i in range(7):
                k.box((x + s * w / 2, (y - h / 2 + split) / 2, z + (i - 3) * d * .088), (w * .018, (split - y + h / 2) * .62, d * .022), F.black)
    k.slab((x, (split + y + h / 2) / 2 + h * .008, z), (w * .985, y + h / 2 - split - h * .016, d * .985), m, r=r, top=min(w, h) * .16, k=6, rings=4)
    top = y + h / 2
    k.decal((x, top + .00015, z + d * .20), (w * .56, w * .28), picture, up=(0, 0, -back), right=(back, 0, 0))
    if latch:
        for s in (-1, 1):
            k.slab((x + s * w * .492, split + (top - split) * .45, z + back * d * .30), (w * .035, h * .20, d * .13), F.accent, r=w * .012, top=.0006, rings=1, k=2)
    if handle and not LOW:
        e = z + back * d * .33
        for s in (-1, 1):
            k.slab((x + s * w * .30, top + h * .012, e), (w * .13, h * .06, d * .075), F.black, r=w * .02, top=h * .015, rings=1, k=2)
            screw(k, (x + s * w * .30, top + h * .040, e), (0, 1, 0), w * .026, F.steel, 'torx')
        arch = [Vector((x + w * .30 * math.cos(t), top + h * .045 + h * .075 * math.sin(t), e)) for t in np.linspace(math.pi, 0, 9)]
        k.rings(strap(arch, d * .062, h * .028, (0, 0, 1)), F.rubber)
    elif handle:
        k.box((x, top + h * .06, z + back * d * .33), (w * .7, h * .10, d * .07), F.black)
    if not LOW:
        for i in range(3):                                   # grip ribs forward of the handle
            k.slab((x, top + .0003, z + back * d * (.17 + .035 * i)), (w * .60, .0016, d * .012), F.black, r=d * .005, top=.0005, rings=1, k=2)


def slots(k, w, h, n, F, m, thick=.0016, gap=.46):
    """A real louvred opening in the local x, z plane: frame plate with n slots over a dark mesh. Lies on y = 0."""
    if LOW:
        k.plate(rounded(w, h, h * .2), thick, F.black)
        return
    pitch = (h * .84) / n
    holes = [[(x, y + (i - (n - 1) / 2) * pitch) for x, y in rounded(w * .90, pitch * gap, pitch * gap * .45, 2)] for i in range(n)]
    k.plate(rounded(w, h, h * .22), thick, m, holes=holes, bevel=thick * .3)
    k.plate(rounded(w * .94, h * .92, h * .1, 1), thick * .15, mat('mesh'), y=-thick * .2)


# ---------------------------------------------------------------- scene, occlusion, export

def start():
    ak.reset()


def cull(o, total, rays=72):
    """Drop the faces nothing outside can see: tube ends inside clamps, undersides of seats, the inside of closed shells. A face
    goes when no ray from its middle or near its corners gets clear of the mesh; neighbours of a visible face stay."""
    from mathutils.bvhtree import BVHTree
    me = o.data
    bm = bmesh.new()
    bm.from_mesh(me)
    tree = BVHTree.FromBMesh(bm)
    i = np.arange(rays) + .5
    z, t = 1 - 2 * i / rays, math.pi * (1 + 5 ** .5) * i
    ball = [Vector((math.sqrt(1 - a * a) * math.cos(b), math.sqrt(1 - a * a) * math.sin(b), a)) for a, b in zip(z, t)]
    seen = set()
    for f in bm.faces:
        c, n = f.calc_center_median(), f.normal
        for p in (c, *(v.co.lerp(c, .12) for v in f.verts[:6])):
            p = p + n * 2e-5
            if any(d.dot(n) > .02 and tree.ray_cast(p, d, total)[0] is None for d in ball):
                seen.add(f)
                break
    near = set() if LOW else {g for f in seen for v in f.verts for g in v.link_faces}
    gone = [f for f in bm.faces if f not in seen and f not in near]
    bmesh.ops.delete(bm, geom=gone, context='FACES')
    bm.to_mesh(me)
    bm.free()
    return len(gone)


def bake(objects, blades=(), distance=.05, samples=96, low=.42):
    """Occlusion into the vertex colours with the turning blades left out, one value per vertex and normal so that a smooth
    vertex stays one vertex in the file."""
    for o in blades:
        o.hide_render = True
    ak.bake_occlusion(list(objects), distance=distance, samples=samples, low=low)
    for o in blades:
        o.hide_render = False
        a = o.data.color_attributes.new('Color', 'BYTE_COLOR', 'CORNER')
        a.data.foreach_set('color', np.ones(len(a.data) * 4, 'f'))
        o.data.color_attributes.active_color = a
    for o in objects:
        me = o.data
        n = len(me.loops)
        v, nor, c = np.empty(n, 'i'), np.empty(n * 3, 'f'), np.empty(n * 4, 'f')
        me.loops.foreach_get('vertex_index', v)
        me.corner_normals.foreach_get('vector', nor)
        a = me.color_attributes['Color']
        a.data.foreach_get('color', c)
        key = np.column_stack((v, np.round(nor.reshape(-1, 3) * 40).astype(int)))
        _, back = np.unique(key, axis=0, return_inverse=True)
        back = back.reshape(-1)
        c = c.reshape(-1, 4)
        mean = np.stack([np.bincount(back, c[:, i]) for i in range(4)], 1) / np.bincount(back)[:, None]
        a.data.foreach_set('color', mean[back].astype('f').ravel())


def export(path):
    """Geometry, atlas coordinates, occlusion and finish names only: the pictures are added when the file is assembled."""
    for m in bpy.data.materials:
        for n in list(m.node_tree.nodes):
            if n.type in ('TEX_IMAGE', 'MIX', 'NORMAL_MAP', 'ATTRIBUTE', 'SEPARATE_COLOR'):
                m.node_tree.nodes.remove(n)
    ak.export(str(path))


def stage():
    """A light grey sky with a key light, for close-ups of parts a few centimetres long."""
    ak.studio('#c9d2d9', 1.0)
    for o in bpy.data.objects:
        if o.type == 'LIGHT':
            o.data.energy *= .35


def shoot(path, eye_, target, fov=24, size=(1400, 1000), samples=64):
    cam = bpy.data.objects.get('cam')
    if cam:
        cam.data.clip_start = .0005
    ak.shoot(path, eye_, target, fov, size, samples)
