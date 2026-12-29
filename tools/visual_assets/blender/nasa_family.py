"""Part library of the NASA reference aircraft, and the script that models one of them from its spec.

  blender -b -t 1 --factory-startup --python-exit-code 1 -P nasa_family.py -- ASSET OUT.glb [far|compact] [quick]

ASSET names a module in nasa_specs/ (nasa_specs/README in the module docstrings there); it calls the parts below and
says where they go. Only parts are written, each object named `<rig group>__<part>`, one material per finish
(nasa_finishes.py); build_nasa_aircraft.py puts the groups on the rig's nodes. Axes: glTF (x forward, y up, z right),
metres, the aircraft as it stands on the ground.

Two frames are used. The airframe and everything fixed to it is drawn where it stands. A tilting duct or nacelle is
drawn once, about its own rotor hub, shaft up (+y), nose of the aircraft +x, for the starboard side with the airframe
toward -z; the assembler turns it on its hinge, moves it to every place and mirrors it to port in the mesh.

Everything here takes its size as an argument; LOD (0 near, 1 far, 2 compact) thins segments and leaves small parts out.
"""
import copy
import importlib
import math
import sys
from pathlib import Path

import bpy
import bmesh
import numpy as np
from mathutils import Matrix, Vector
from mathutils.bvhtree import BVHTree

HERE = Path(__file__).resolve().parent
sys.path[:0] = [str(HERE), str(HERE.parent)]
import aero_kit as K  # noqa: E402
import airtaxi_skin as S  # noqa: E402
import nasa_finishes  # noqa: E402
from nasa_fairing import Hump, Skin, Soup, swept  # noqa: E402,F401
from nasa_hull import Hull, curve, shapes, smooth, unit  # noqa: E402

LOD = 0
F, OBJECTS = {}, []
HOST = {}                                       # group of a moving part -> the group it is let into
MM = .001
X, Y, Z = Vector((1, 0, 0)), Vector((0, 1, 0)), Vector((0, 0, 1))
GLASS, RED, GREEN, WHITE = 'NASA_Glazing', 'NASA_Light_Red', 'NASA_Light_Green', 'NASA_Light_White'


def start(livery, lod=0):
    """A clean file with every finish as a material."""
    global LOD
    LOD = lod
    K.reset()
    F.clear(), OBJECTS.clear(), HOST.clear()
    for name, (_, metal, rough, coat) in nasa_finishes.FINISHES.items():
        F[name] = K.material('fin_' + name, '#%02x%02x%02x' % nasa_finishes.rgb(name, livery), metal, rough, coat, .06)
    F[GLASS] = K.material(GLASS, '#0c1218', 0, .05, .9, alpha=.74)
    F[RED] = K.material(RED, '#ff2a14', 0, .25, emit='#ff2a14', emit_strength=2)
    F[GREEN] = K.material(GREEN, '#1cff5a', 0, .25, emit='#1cff5a', emit_strength=2)
    F[WHITE] = K.material(WHITE, '#ffffff', 0, .25, emit='#fff7e8', emit_strength=2)


def pick(*by_lod):
    """The value for this level of detail."""
    return by_lod[min(LOD, len(by_lod) - 1)]


def seg(n):
    """Segments round a circle that near shows with n."""
    return max(8, 4 * round(n * (.80, .36, .17)[LOD] / 4))


def arc(r0, h0, r1, h1, n, start=0., end=math.pi / 2):
    """Points of a quarter ellipse from (r0, h0) to (r1, h1), leaving along h."""
    return [(r0 + (r1 - r0) * (1 - math.cos(t)), h0 + (h1 - h0) * math.sin(t)) for t in np.linspace(start, end, n + 1)]


# ================================================================ mesh objects

class Piece(K.Part):
    """A kit part that can be finished as its own mirror image, with the control surfaces let into it as parts of their own."""

    def __init__(self, name, side=''):
        super().__init__(name)
        self.side, self.moving, self.line = side, {}, {}

    def surface(self, name, part='panel', line=None):
        """The part that turns with control surface `name`, a rig group of its own (`<name>_S` or `_P` inside both()).
        line: the two ends of its hinge, written beside it as two empties; a second span goes on where the first ended."""
        group = name + self.side
        if line is not None:
            ends = [Vector(q) for q in line]
            if group in self.line:
                a, b = self.line[group][0], ends[1]
                off = (ends[0] - a).cross((b - a).normalized()).length
                if off > .001:
                    raise ValueError(f'{group}: its spans hinge {off * 1000:.1f} mm apart')
                ends[0] = a
            self.line[group] = ends
        HOST[group] = self.name.split('__')[0]
        if (group, part) not in self.moving:
            self.moving[group, part] = Piece(f'{group}__{part}')
        return self.moving[group, part]

    def turned(self):
        """Its own mirror image in the plane z = 0, before it is moved anywhere."""
        for q in (self, *self.moving.values()):
            for v in q.bm.verts:
                v.co.y = -v.co.y
            for f in q.bm.faces:
                f.normal_flip()
        for ends in self.line.values():
            for e in ends:
                e.z = -e.z

    def nuts(self, centre, axis, circle, count, size, mat='steel', phase=0.0):
        """Plain hexagon heads."""
        if LOD:
            return
        u, v, w = K.frame(axis)
        for k in range(count):
            a = phase + 2 * math.pi * k / count
            q = Vector(centre) + (u * math.cos(a) + v * math.sin(a)) * circle
            self.revolve([(size * .72, 0), (size * .72, size * .55), (0, size * .62)], F[mat], q, w, seg=6)

    def turn(self, profile, mat, at=(0, 0, 0), axis=(0, 1, 0), n=48):
        """A turned part: outside listed along the axis, a bore against it."""
        self.revolve(profile, F[mat], at, axis, seg(n))

    def rod(self, a, b, radius, mat, n=12):
        self.tube([a, b], radius, F[mat], seg(n) if LOD == 0 else 6)

    def hose(self, points, radius, mat='cable', n=10, per=5):
        if LOD < 2:
            self.tube(K.spline(points, per if LOD == 0 else 2), radius, F[mat], n if LOD == 0 else 5)

    def block(self, centre, size, mat, bevel=.004, axes=None):
        self.box(centre, size, F[mat], bevel if LOD == 0 else 0, axes, seg=1)

    def outward(self):
        """Blades: the kit draws them for a counter-clockwise rotor and leaves the other kind inside out."""
        self.bm.normal_update()
        if sum(f.calc_center_median().dot(f.normal) * f.calc_area() for f in self.bm.faces) < 0:
            for f in self.bm.faces:
                f.normal_flip()

    def done(self, mirror=False, sharp=32.0, move=(0, 0, 0)):
        for q in self.moving.values():
            q.done(mirror, sharp, move)
        for group, ends in self.line.items():
            for k, e in enumerate(ends):
                OBJECTS.append(K.empty(f'{group}__hinge_{k}', Vector((e.x, e.y, -e.z if mirror else e.z)) + Vector(move)))
        for v in self.bm.verts:
            v.co += K.g2b(move)
        if mirror:
            for v in self.bm.verts:
                v.co.y = -v.co.y
            for f in self.bm.faces:
                f.normal_flip()
        self.bm.normal_update()
        if not self.bm.verts:
            self.bm.free()
            return None
        ob = self.object(sharp=sharp)
        OBJECTS.append(ob)
        return ob


def both(name, build, middle=0.0, sharp=32.0):
    """A part and its mirror image in the plane z = middle; build(piece, side) draws the starboard one from middle."""
    for side in (1, -1):
        p = Piece(f'{name}_{"S" if side > 0 else "P"}', '_S' if side > 0 else '_P')
        build(p, side)
        if side < 0:
            p.turned()
        p.done(move=(0, 0, middle), sharp=sharp)


def centred(shape, middle):
    """The fitted shapes of an aircraft whose middle is not z = 0, moved there; shift() takes the parts back."""
    shape = copy.deepcopy(shape)
    shape['hull']['centre'][1] -= middle
    for s in shape['surfaces'].values():
        for q in s['sections']:
            if s['span'] == 'z':
                q['at'] -= middle
            else:
                q['top'], q['low'] = [v - middle for v in q['top']], [v - middle for v in q['low']]
    return shape


def shift(groups, middle):
    """Move finished parts, by the name before `__`, along z."""
    for ob in OBJECTS:
        group = ob.name.split('__')[0]
        if HOST.get(group, group) in groups:
            if ob.data is None:
                ob.location.y -= middle
            else:
                ob.data.transform(Matrix.Translation((0, -middle, 0)))


def soup_object(name, soup, mirror=False, middle=0.0):
    P, N, _, T, fin = soup.arrays()
    P = P - (0, 0, middle)
    if mirror:
        P, N, T = P * (1, 1, -1), N * (1, 1, -1), T[:, ::-1]
    P = P + (0, 0, middle)
    me = bpy.data.meshes.new(name)
    me.from_pydata([(p[0], -p[2], p[1]) for p in P], [], [tuple(map(int, t)) for t in T])
    names = sorted(set(fin), key=list(F).index)
    for n in names:
        me.materials.append(F[n])
    me.polygons.foreach_set('material_index', [names.index(f) for f in fin])
    me.polygons.foreach_set('use_smooth', [True] * len(T))
    me.uv_layers.new(name='UVMap')
    N = unit(N)
    me.normals_split_custom_set_from_vertices([(n[0], -n[2], n[1]) for n in N])
    ob = K.link(bpy.data.objects.new(name, me))
    OBJECTS.append(ob)
    return ob


# ================================================================ the hull: skin, glazing, doors, lining

class Sheet(S.Sheet):
    """airtaxi_skin's distance fields over a nasa_hull.Hull."""

    def __init__(self, hull, n):
        self.body, self.n, self.reach = hull, n, 1.02
        self.g = np.linspace(-1.02, 1.02, n)
        self.X, self.Y = np.meshgrid(self.g, self.g, indexing='ij')
        self.P = hull.point(self.X, self.Y)
        a, b = np.gradient(self.P, self.g, axis=0), np.gradient(self.P, self.g, axis=1)
        self.E, self.F, self.G = (a * a).sum(-1), (a * b).sum(-1), (b * b).sum(-1)


GAP, SEAM = 6 * MM, 4 * MM
FRIT, PANE = 28 * MM, 6 * MM                    # width of the bonded black edge, depth of the glass under the skin


class Fuselage:
    """A hull's skin with everything drawn on it.

    lines(x, y, z, near, corner) -> dict of distances, negative inside (z from the middle, starboard):
      panes    {name: field}               bonded windows
      doors    {name: (field, [panes])}    a door, and the windows that go with it
      hatches  {name: field}               flush panels: a 4 mm seam
      grilles  {name: field}               openings with a dark hollow behind; louvres are the spec's own parts
      paint    [(field, finish)]           inside of the field in that finish, later ones over earlier ones
      rings    [field]                     production joints: a seam on the zero line
      inside   (aft, front) x of the cabin lining, None for none
    """

    def __init__(self, hull, lines):
        self.hull, self.middle = hull, hull.cz
        S.STRETCH = hull.half / 0.85
        self.sheet = Sheet(hull, pick(801, 481, 321))
        P = self.sheet.P
        self.d = lines(P[..., 0], P[..., 1], np.abs(P[..., 2] - hull.cz), self.sheet.distance, S.corner)
        self.off_centre = lambda p: np.abs(p[:, 2] - hull.cz) > 1e-6

    def at(self, field, xy, tri):
        c = xy[tri].mean(1)
        return self.sheet.at(field, c[:, 0], c[:, 1])

    def skin(self, group):
        d, hull = self.d, self.hull
        near, fine = LOD == 0, LOD < 2
        panes, doors = d.get('panes', {}), d.get('doors', {})
        hatches, grilles = (d.get('hatches', {}), d.get('grilles', {})) if near else ({}, {})
        cuts = [(f, 0) for f, _ in d.get('paint', [])]
        for f in panes.values():
            cuts += [(f, 0), (f, -FRIT)] if fine else [(f, 0)]
        for f, _ in doors.values():
            cuts += [(f, GAP / 2), (f, -GAP / 2)] if near else []
        for f in [*hatches.values(), *(d.get('rings', []) if near else [])]:
            cuts += [(f, SEAM / 2), (f, -SEAM / 2)]
        cuts += [(f, 0) for f in grilles.values()]
        xy, tri = S.cut(self.sheet, cuts, tol=pick(.0016, .007, .024), longest=pick(.20, .45, .9), finest=pick(.038, .10, .26),
                        seed_step=pick(.014, .024, .045))
        P, N = hull.point(xy[:, 0], xy[:, 1]), hull.normal(xy[:, 0], xy[:, 1])
        opened, doorway, leaf = (np.zeros(len(tri), bool) for _ in range(3))
        inside = {k: self.at(f, xy, tri) for k, f in panes.items()}
        for v in inside.values():
            opened |= v < 0
        gates = {k: self.at(f, xy, tri) for k, (f, _) in doors.items()}
        if near:
            for v in gates.values():
                doorway |= v < GAP / 2
                leaf |= v < -GAP / 2
        finish = np.full(len(tri), 'body', object)
        for f, name in d.get('paint', []):
            finish[self.at(f, xy, tri) < 0] = name
        for f in [*hatches.values(), *(d.get('rings', []) if near else [])]:
            finish[np.abs(self.at(f, xy, tri)) < SEAM / 2] = 'seam'
        hollow = np.zeros(len(tri), bool)
        for f in grilles.values():
            hollow |= self.at(f, xy, tri) < 0
        shell = ~opened & ~hollow & (~doorway | leaf)
        soup, glass = S.Soup(), S.Soup()
        for name in sorted(set(finish[shell])):
            soup.add(P, N, tri[shell & (finish == name)], name)
        edge = S.rounded(4 * MM, 14 * MM, 2)
        for k, v in inside.items():
            Q, use = P - N * PANE * (1 if fine else 0), v < 0
            if fine:
                soup.add(Q, N, tri[use & (v >= -FRIT)], 'frit')
                glass.add(Q, N, tri[use & (v < -FRIT)], GLASS)
            else:
                soup.add(P, N, tri[use], 'frit')
            if near:
                S.rim(soup, P, -N, tri[use][:, ::-1], [(-a, -b) for a, b in edge], ['body'] * (len(edge) - 2) + ['rubber'], self.off_centre)
        if near:
            wall = S.rounded(3 * MM, 40 * MM, 2)
            for v in gates.values():
                S.rim(soup, P, N, tri[v < -GAP / 2], [*wall[:-1], (3 * MM, 40 * MM)], ['body'] * (len(wall) - 1), self.off_centre)
                S.rim(soup, P, -N, tri[v < GAP / 2][:, ::-1], [(-a, -b) for a, b in [*wall[:-1], (3 * MM, 14 * MM), (3 * MM, 40 * MM)]],
                      ['body'] * (len(wall) - 2) + ['body', 'rubber'], self.off_centre)
                S.rim(soup, P - N * .020, N, tri[v < GAP / 2], [(0, 0), (-GAP, 0)], ['rubber'], self.off_centre)     # the seal in the gap
            for f in grilles.values():
                hole = tri[self.at(f, xy, tri) < 0]
                soup.add(P - N * 45 * MM, N, hole, 'shade')
                S.rim(soup, P, -N, hole[:, ::-1], [(-a, -b) for a, b in S.rounded(3 * MM, 46 * MM, 2)], ['body', 'body', 'duct_in'], self.off_centre)
        for side in (1, -1):
            tag = 'S' if side > 0 else 'P'
            soup_object(f'{group}__skin_{tag}', soup, side < 0, self.middle)
            if glass.count:
                soup_object(f'{group}__glass_{tag}', glass, side < 0, self.middle)

    def lining(self, group, aft, front, deep=.034, floor=None, dado=None, deck=None):
        """The cabin's inner face: side walls and roof cut round the panes, with the inside of the glass's black edge and
        reveals out to it. deck: (x, height(x)) of the coaming under the windscreen; ahead of x only what stands above it is
        lined, and `front` lies ahead of the foot of the screen. Every pane must stand inside what is lined."""
        d, hull = self.d, self.hull
        x, y = self.sheet.P[..., 0], self.sheet.P[..., 1]
        near = self.sheet.distance
        zone = S.corner(near(aft - x), near(x - front), *([near(floor - y)] if floor is not None else []))
        if deck:
            zone = np.maximum(zone, np.minimum(near(x - deck[0]), near(deck[1](x) - y)))
        cuts = [(f, w) for f in d['panes'].values() for w in (4 * MM, -FRIT - 3 * MM)] + [(zone, 0)] + ([(near(y - dado), 0)] if dado else [])
        cuts += [(f, w) for f, _ in d.get('doors', {}).values() for w in (3 * MM, -3 * MM)]
        xy, tri = S.cut(self.sheet, cuts, tol=.003, longest=.24, finest=.06, seed_step=.02)
        P, N = hull.point(xy[:, 0], xy[:, 1]), hull.normal(xy[:, 0], xy[:, 1])
        Q, hole = P - N * deep, np.zeros(len(tri), bool)
        for f in d['panes'].values():
            hole |= self.at(f, xy, tri) < 4 * MM
        within = self.at(zone, xy, tri) < 0
        seam = np.zeros(len(tri), bool)
        for f, _ in d.get('doors', {}).values():
            seam |= np.abs(self.at(f, xy, tri)) < 3 * MM
        low = self.at(near(y - dado), xy, tri) < 0 if dado else np.zeros(len(tri), bool)
        soup = S.Soup()
        for name, use in (('seam', seam), ('lining_low', low & ~seam), ('lining', ~low & ~seam)):
            soup.add(Q, -N, tri[within & ~hole & use][:, ::-1], name)
        back = PANE + 2 * MM                                        # the inner face of the black edge, clear of the glass
        for f in d['panes'].values():
            v = self.at(f, xy, tri)
            soup.add(P - N * back, -N, tri[(v < 4 * MM) & (v >= -FRIT - 3 * MM)][:, ::-1], 'frit')
            S.rim(soup, P, -N, tri[v < 4 * MM][:, ::-1], [(0, -back), (0, -deep)], 'frit', self.off_centre)
        for side in (1, -1):
            soup_object(f'{group}__lining_{"S" if side > 0 else "P"}', soup, side < 0, self.middle)

    # ------------------------------------------------ places on the skin

    def side(self, x, y):
        """Starboard skin point and normal at a station and height."""
        return self._reach(lambda t: (x, y, self.middle + t), 0., 2.5)

    def top(self, x, z):
        return self._reach(lambda t: (x, float(self.hull.axis(x)) + t, self.middle + z), 0., 2.5)

    def bottom(self, x, z):
        return self._reach(lambda t: (x, float(self.hull.axis(x)) - t, self.middle + z), 0., 2.5)

    def _reach(self, line, a, b):
        for _ in range(40):
            m = (a + b) / 2
            if self.hull.height(np.array(line(m), float)) < 0:
                a = m
            else:
                b = m
        q = np.array(line(a), float)
        # places are given from the middle, so that `both` can mirror them
        return Vector(q) - Z * self.middle, Vector(self.hull.onto(q)[1])


# ================================================================ lofts that grow out of a body

def fair(rows, body, along, across, steps, taper=None, crown=.0012):
    """Where each spanwise strand rows[k][j] leaves the body, and the fillet there: (rows from the body up, start of
    every strand). `along`: how far up the loft it reaches, `across`: how far out on the body."""
    K_, J = rows.shape[:2]
    h = np.stack([body.height(rows[k]) for k in range(K_)])
    start, foot = np.zeros(J), np.zeros((J, 3))
    for j in range(J):
        k = max((i for i in range(K_ - 1) if h[i, j] < 0 <= h[i + 1, j]), default=None)
        if k is None:
            raise ValueError(f'strand {j} of a loft does not leave the body: at {rows[0, j].round(3)}, heights {h[:, j].round(3)}')
        t = -h[k, j] / (h[k + 1, j] - h[k, j])
        start[j], foot[j] = k + t, rows[k, j] + t * (rows[k + 1, j] - rows[k, j])
    foot, n = body.onto(foot)
    out = unit(np.cross(np.roll(foot, -1, 0) - np.roll(foot, 1, 0), n))
    if np.sum((foot - foot.mean(0)) * out) < 0:
        out = -out
    for _ in range(3):
        out = unit(np.roll(out, 1, 0) + 2 * out + np.roll(out, -1, 0))
    up, top = np.zeros((J, 3)), np.zeros(J)
    for j in range(J):
        left, k, p = along, start[j], foot[j]
        while True:
            m = min(int(math.floor(k)) + 1, K_ - 1)
            q = rows[m, j]
            step = np.linalg.norm(q - p)
            if step >= left or m == K_ - 1:
                f = min(left / max(step, 1e-9), 1)
                up[j], top[j] = p + (q - p) * f, k + (m - k) * f
                break
            left, p, k = left - step, q, float(m)
    wide = across if taper is None else across * taper(foot)[:, None]
    end, _ = body.onto(foot + out * wide)
    end = end + body.onto(end)[1] * .0012
    t = np.linspace(0, 1, steps + 1)[:, None, None]
    fillet = (1 - t) ** 2 * end + 2 * t * (1 - t) * foot + t * t * up
    return clear(fillet, body, .0012 + (crown - .0012) * np.sin(math.pi / 2 * np.minimum(t / .5, 1))), top


def clear(rows, body, least):
    """The rows with nothing lower over the skin than `least`."""
    flat = rows.reshape(-1, 3)
    foot, n = body.onto(flat)
    h = np.sum((flat - foot) * n, 1)
    least = np.broadcast_to(least, rows.shape[:2] + (1,)).reshape(-1)
    return (flat + n * (np.maximum(h, least) - h)[:, None]).reshape(rows.shape)


def follow(rows, top, count, end=None):
    """The loft from parameter `top` of every strand to `end` (default the last row), `count` steps, each strand evenly."""
    K_, j = len(rows), np.arange(rows.shape[1])
    end = np.full(len(j), K_ - 1.) if end is None else end
    out = []
    for i in range(count + 1):
        k = top + (end - top) * i / count
        a = np.clip(np.floor(k).astype(int), 0, K_ - 2)
        f = (k - a)[:, None]
        out.append(rows[a, j] * (1 - f) + rows[a + 1, j] * f)
    return np.array(out)


def lay(p, rows, mat, flip):
    p.grid([[Vector(q) for q in r] for r in rows], F[mat], close_v=True, flip=flip)


def lid(p, ring, mat, flip):
    """A flat end on a closed ring (any outline)."""
    q = [p.bm.verts.new(K.g2b(v)) for v in ring]
    f = p.bm.faces.new(q[::-1] if flip else q)
    f.material_index = p.slot(F[mat])


def cap(p, rows, end, mat):
    """The flat end of a loft, facing away from the loft whichever way its rings run. end: 0 or -1."""
    ring, last = np.asarray(rows[end], float), np.asarray(rows[1 if end == 0 else -2], float)
    away = ring.mean(0) - last.mean(0)
    normal = np.cross(ring - ring.mean(0), np.roll(ring, -1, 0) - ring.mean(0)).sum(0)
    lid(p, ring, mat, float(normal @ away) < 0)


# ================================================================ aerofoil surfaces

class Surface:
    """A wing, canard or fin from the sections in nasa_shapes: smooth aerofoils, straight between stations.

    span 'z': x and y at a station z (measured from the middle for the caller's `middle`); span 'y': x and z at a y."""

    def __init__(self, shape, middle=0.0):
        self.span, self.middle, self.square = shape['span'], middle, None
        self.at = np.array([s['at'] for s in shape['sections']], float)
        phi = np.linspace(0, math.pi, len(shape['sections'][0]['top']))
        u = np.clip((1 - np.cos(phi)) / 2, 4e-4, 1 - 4e-4)
        self.rows = []
        for s in shape['sections']:
            top, low = np.array(s['top']), np.array(s['low'])
            H = np.stack([np.sqrt(u) * (1 - u), u * (1 - u), u ** 2 * (1 - u), u ** 3 * (1 - u), u], 1)
            half = np.linalg.lstsq(H, (top - low) / 2, rcond=None)[0]
            C = np.stack([u ** k for k in range(5)], 1)
            mid = np.linalg.lstsq(C, (top + low) / 2, rcond=None)[0]
            self.rows.append(np.concatenate([[s['le'], s['te']], half, mid]))
        self.rows = np.array(self.rows)

    def values(self, s):
        """Interpolated numbers at a station, carried on straight past both ends."""
        i = int(np.clip(np.searchsorted(self.at, s) - 1, 0, len(self.at) - 2))
        t = (s - self.at[i]) / (self.at[i + 1] - self.at[i])
        return self.rows[i] * (1 - t) + self.rows[i + 1] * t

    def foil(self, s, blunt=3 * MM):
        """(leading edge x, trailing edge x, half thickness(u), middle(u)); u 0..1 from the leading edge."""
        v = self.values(s)
        le, te, h, m = v[0], v[1], v[2:7], v[7:]
        half = lambda u: np.maximum(np.sqrt(np.maximum(u, 0)) * (1 - u) * h[0] + u * (1 - u) * (h[1] + h[2] * u + h[3] * u * u), 0) + blunt / 2 * smooth(u / .3)
        middle = lambda u: sum(c * np.asarray(u, float) ** k for k, c in enumerate(m))
        return le, te, half, middle

    def place(self, s, x, v):
        """Points of a section from x and the thickness coordinate."""
        x, v = np.asarray(x, float), np.asarray(v, float)
        if self.square is not None:                                 # the section across the surface instead of upright: see squared()
            mid = lambda q: float(np.dot(self.values(q)[7:], .5 ** np.arange(5)))
            g = (mid(s + .01) - mid(s - .01)) / .02
            t = -self.square(s) * (v - mid(s)) * g / (1 + g * g)
            return np.stack([x, v + g * t, s - self.middle + t], 1)
        if self.span == 'z':
            return np.stack([x, v, np.full(len(x), s - self.middle)], 1)
        return np.stack([x, np.full(len(x), s), v - self.middle], 1)

    def squared(self, inner, a, b, outer):
        """Between stations a and b the ribs stand across a leaning tail, not upright, so that a hinged panel swings along
        them; upright again at `inner` and `outer`. The surface itself stays where it is."""
        self.square = lambda s: float(smooth((s - inner) / (a - inner)) * smooth((outer - s) / (outer - b)))
        return self

    def straight(self, hinge, s0, s1, s):
        """The chord fraction at station s on the hinge line that has `hinge` at s0 and s1."""
        x = lambda q: (lambda v: v[0] - hinge * (v[0] - v[1]))(self.values(q))
        le, te = self.values(s)[:2]
        return float((le - x(s0) - (x(s1) - x(s0)) * (s - s0) / (s1 - s0)) / (le - te))

    def ring(self, s, n=None, inset=0.0, swell=None, u0=0.0, u1=1.0, drawn=None, level=None):
        """A closed section, trailing edge first over the top and back under. inset: drawn in all round by that much.
        swell(x, half) -> half thickness, for a knuckle; drawn (x0, x1): what lies ahead of x0 is drawn out so that the nose is at x1;
        level(x, middle) -> middle line."""
        n = n or pick(24, 10, 5)
        le, te, half, middle = self.foil(s)
        u = u0 + (u1 - u0) * (1 - np.cos(np.linspace(0, math.pi, n))) / 2
        x, h, m = le + (te - le) * u, half(u), middle(u)
        if drawn:
            x = np.where(x > drawn[0], drawn[0] + (x - drawn[0]) * (drawn[1] - drawn[0]) / max(le - drawn[0], 1e-3), x)
        if swell is not None:
            h = swell(x, h)
        if level is not None:
            m = level(x, m)
        top, low = np.stack([x, m + h], 1)[::-1], np.stack([x, m - h], 1)[1:]
        q = np.concatenate([top, low])
        if inset:
            t = np.roll(q, -1, 0) - np.roll(q, 1, 0)
            nn = unit(np.stack([-t[:, 1], t[:, 0]], 1))
            deep = np.minimum(inset, .92 * np.concatenate([h[::-1], h[1:]]))
            if np.sum((q - q.mean(0)) * nn) > 0:
                nn = -nn
            q = q + nn * deep[:, None]
        return self.place(s, q[:, 0], q[:, 1])


def rows_flip(surface):
    """Whether a loft along growing stations needs its faces turned (sections run trailing edge, top, leading edge, under)."""
    return surface.span == 'y'


LIP = .36                                        # how far ahead of the hinge the lower lip of a cove ends, in radii of the cove


def flapped(p, w, s0, s1, hinge, mat='body', gap=8 * MM, name=None, play=(3, 3)):
    """A span of wing whose rear part is a separate surface: main box with a cove, the surface with a round nose in it.
    hinge: chord fraction of its axis, one number or one for each end. name: the control surface it is, which makes the rear
    part a moving one (Piece.surface) in the near model; from afar it stays with the wing. Both lips of the cove end ahead of
    the hinge, and the skin behind the upper one is let down a few millimetres, so that the nose turns 20 degrees either way
    under them. play: millimetres open at either end; a swept
    hinge dips the ends as it turns and wants more."""
    if LOD == 2:
        return plain(p, w, (s0, s1), mat, (False, False))
    n = pick(14, 6, 3)
    main, tail, line = [], [], []
    for s, h0, inset in zip((s0, s1), hinge if isinstance(hinge, tuple) else (hinge, hinge), (play[0] * MM, -play[1] * MM)):
        le, te, half, middle = w.foil(s)
        c = le - te
        hx, r = le - h0 * c, float(half(np.array(h0))) - 1.5 * MM
        cy = float(middle(h0))
        R, ahead, down = r + gap, .12 * r + 1.5 * MM, .025 * r + 3.5 * MM   # at 20 degrees up the skin let down so far stays under the lip
        ut, ub = h0 - ahead / c, h0 - LIP * R / c                   # the nose at 20 degrees down reaches .342 r ahead of the hinge
        u = lambda a, b, k: a + (b - a) * (1 - np.cos(np.linspace(0, math.pi / 2, k)))
        a = u(0, ut, n)
        b = u(0, ub, n)
        top = np.stack([le - a * c, middle(a) + half(a)], 1)[::-1]
        low = np.stack([le - b * c, middle(b) - half(b)], 1)[1:]
        under = float(middle(ut) + half(np.array(ut))) - cy - 1.8 * MM      # the lip keeps some thickness to its end
        ang = np.linspace(-math.acos(LIP), math.acos(ahead / R), pick(7, 4, 3))
        cove = np.stack([hx + R * np.cos(ang), cy + np.clip(R * np.sin(ang), -r + 1 * MM, under)], 1)
        main.append(w.place(s, *np.concatenate([top, low, cove]).T))
        k = np.linspace(h0, 1, pick(9, 5, 3))
        if LOD == 0:
            k = np.concatenate([h0 + np.array((0, .27, .5)) * r / c, np.linspace(h0 + .75 * r / c, 1, 6)])
        drop = down * (1 - smooth(((k - h0) * c / r - .27) / .48))
        up = np.stack([le - k * c, middle(k) + half(k) - drop], 1)[::-1]
        below = np.stack([le - k * c, middle(k) - half(k)], 1)
        nose = np.linspace(math.pi / 2, -math.pi / 2, pick(9, 5, 3))[1:-1]
        nose = np.stack([hx + r * np.cos(nose), cy + np.where(nose > 0, r + 1.5 * MM - down, r - 2 * MM) * np.sin(nose)], 1)
        tail.append(w.place(s + inset, *np.concatenate([up, nose, below]).T))
        line.append(Vector(w.place(s, [hx], [cy])[0]))
    flip = rows_flip(w)
    rear = p.surface(name, line=line) if name and LOD == 0 else p
    lay(p, main, mat, flip), lay(rear, tail, mat, flip)
    for q, rings in ((p, main), (rear, tail)):
        cap(q, rings, 0, mat), cap(q, rings, -1, mat)


def plain(p, w, stations, mat='body', ends=(True, True), **kw):
    rows = [w.ring(s, **kw) for s in stations]
    flip = rows_flip(w)
    lay(p, rows, mat, flip)
    if ends[0]:
        cap(p, rows, 0, mat)
    if ends[1]:
        cap(p, rows, -1, mat)


def round_tip(p, w, s0, s1, mat='body', steps=None):
    """The last bit of a surface, rounded over in elevation like a cast tip cap."""
    steps = steps or pick(7, 3, 2)
    le, te, half, _ = w.foil(s1)
    thick = float(half(np.array(.35)))
    rows = [w.ring(s0)]
    t = np.linspace(0, math.pi / 2, steps + 1)
    for a in t:
        rows.append(w.ring(s1 - (s1 - s0) * (1 - math.sin(a)) * .999, inset=thick * (1 - math.cos(a)) * .95))
    lay(p, rows, mat, rows_flip(w))
    cap(p, rows, -1, mat)


def rooted(p, w, body, inside, outside, mat='body', along=.07, across=.09, taper=None, clear_by=.0012, end=True, **kw):
    """The root of a surface out of a body, with its fillet: from `inside` (hidden) to `outside`, either way along the span."""
    flip = rows_flip(w) != (outside < inside)
    rows = np.array([w.ring(s, **kw) for s in np.linspace(inside, outside, 15)])
    if w.middle or w.span == 'z':                                      # back to where the body stands
        rows = rows + (0, 0, w.middle)
    fillet, top = fair(rows, body, along, across, pick(6, 3, 2), taper)
    back = np.array((0, 0, w.middle))
    lay(p, fillet - back, mat, flip)
    free = clear(follow(rows, top, pick(6, 3, 1)), body, clear_by) - back
    lay(p, free, mat, flip)
    if end:
        cap(p, free, -1, mat)


def hinge_fairing(p, w, s, hinge, under=True, length=.22, wide=.040, high=.060, mat='body', name=None, ahead=.30, sink=.006):
    """A hinge bracket's fairing on the lower (or upper) side. name: the control surface it serves; its rear part then turns
    with it, and dips into the front one as the trailing edge goes its way. The gap of the cove goes on between them."""
    if LOD:
        return
    le, te, half, middle = w.foil(s)
    x = le - hinge * (le - te)
    sign = -1 if under else 1
    r = float(half(np.array(hinge)))
    v = float(middle(hinge)) + sign * r
    at = Vector(w.place(s, [x + ahead * length], [v - sign * sink])[0])
    up = (Vector(w.place(s, [0], [1])[0] - w.place(s, [0], [0])[0]) * sign).normalized()
    blister(p, at, -X, up, length, wide / 2, high, mat, None if name is None else
            (p.surface(name, 'fairing'), ahead * length - LIP * (r + .0065) - .006, ahead * length - .36 * r, sink - .0015))


def blister(p, at, along, up, length, wide, high, mat, split=None):
    """A teardrop fairing sitting on a surface: blunt end first. split (piece, a, b, c): it ends at a from its nose, no
    deeper in the skin than c over its line, and goes on at b in that other piece, both ends closed."""
    if LOD:
        return
    side = along.cross(up).normalized()

    def row(t, base=-1):
        w = math.sqrt(max(0, 1 - (1 - t / .3) ** 2)) if t < .3 else math.cos((t - .3) / .7 * math.pi / 2)
        w = max(w, .02)
        return [at + along * (length * t) + side * (wide * w * math.cos(a)) + up * max(high * w * math.sin(a) - .002, base)
                for a in np.linspace(0, math.pi, 7)]
    ts = list(1 - np.cos(np.linspace(0, math.pi / 2, 9)))
    if split is None:
        return p.grid([row(t) for t in ts], F[mat])
    rear, end, start = split[0], split[1] / length, split[2] / length
    fore, aft = [row(t) for t in ts if t < end - .02] + [row(end, split[3])], [row(start)] + [row(t) for t in ts if t > start + .03]
    p.grid(fore, F[mat]), rear.grid(aft, F[mat])
    cap(p, fore, -1, mat), cap(rear, aft, 0, mat)


# ================================================================ bodies of revolution to grow things out of

def teardrop(nose, middle, tail, radius, blunt=.5):
    """Stations of a fairing: elliptic nose, elliptic (blunt .5) or finer tail."""
    t = np.linspace(0, math.pi / 2, 15)
    fore = [(middle + (nose - middle) * math.sin(a), radius * math.cos(a)) for a in t]
    aft = [(middle + (tail - middle) * math.sin(a), radius * max(math.cos(a), 0) ** (2 * blunt)) for a in t[1:]]
    return fore[::-1] + aft


class Spindle:
    """A fairing about a line along x: radius by station. `flat` scales its height."""

    def __init__(self, y, z, stations, flat=1.0):
        self.y, self.z, self.r, self.flat = y, z, curve(stations), flat
        self.x0, self.x1 = min(s[0] for s in stations), max(s[0] for s in stations)

    def onto(self, P):
        P = np.asarray(P, float)
        x = np.clip(P[..., 0], self.x0 + 1e-3, self.x1 - 1e-3)
        a = np.arctan2((P[..., 1] - self.y) / self.flat, P[..., 2] - self.z)
        r, k = self.r(x), (self.r(x + 1e-4) - self.r(x - 1e-4)) / 2e-4
        n = unit(np.stack([-k, np.sin(a) / self.flat, np.cos(a)], -1))
        return np.stack([x, self.y + r * self.flat * np.sin(a), self.z + r * np.cos(a)], -1), n

    def height(self, P):
        q, n = self.onto(P)
        return np.sum((np.asarray(P, float) - q) * n, -1)

    def draw(self, p, mat, stations=None, n=48, a0=0., a1=2 * math.pi):
        """The body itself, nose (+x) to tail."""
        t = np.linspace(0, math.pi, pick(27, 12, 6)) if stations is None else None
        x = self.x0 + (self.x1 - self.x0) * (1 + np.cos(t)) / 2 if stations is None else np.array(stations)
        m, full = seg(n), abs(a1 - a0) > 6.28
        rows = []
        for q in x:
            r = max(float(self.r(q)), 0)
            rows.append([Vector((q, self.y + r * self.flat * math.sin(a), self.z + r * math.cos(a)))
                         for a in np.linspace(a0, a1, m, endpoint=not full)])
        p.grid(rows, F[mat], close_v=full, flip=True)


def bridge(p, w, below, above, inside, outside, mat='body', along=(.09, .05), across=(.11, .06), taper=None, steps=8, rows=17, trim=None):
    """A fin between two bodies, a fillet at both ends. Returns the free rows (for a rudder to be put on)."""
    net = np.array([w.ring(s) for s in np.linspace(inside, outside, rows)])
    low, start = fair(net, below, along[0], across[0], pick(7, 3, 2), taper)
    lay(p, low, mat, rows_flip(w))
    high, end = fair(net[::-1], above, along[1], across[1], pick(5, 3, 2))
    lay(p, high, mat, not rows_flip(w))
    end = len(net) - 1 - end
    free = follow(net, start, pick(steps, 4, 2), end)
    lay(p, free, mat, rows_flip(w))
    return free


class Boom(Spindle):
    """A beam along x whose half width, height over and depth under its line are curves of their own, so that it can swell
    over the wing it carries and widen to a seat for a motor. Its line may wander: y and z are numbers or stations.
    power: 2 for round sections, more for boxier ones, by station."""

    def __init__(self, y, z, side, up, low, power=None):
        super().__init__(y, 0, side)
        self.up, self.low = curve(up), curve(low)
        line = lambda v: curve(v) if isinstance(v, (list, tuple)) else (lambda x: np.asarray(x, float) * 0 + v)
        self.yc, self.z, self.power = line(y), line(z), curve(power) if power else None

    def _at(self, x, a):
        c, s = np.cos(a), np.sin(a)
        if self.power is not None:
            e = 2 / self.power(x)
            c, s = np.sign(c) * np.abs(c) ** e, np.sign(s) * np.abs(s) ** e
        t = np.where(s > 0, self.up(x), self.low(x))
        return np.stack([x, self.yc(x) + np.maximum(t, 0) * s, self.z(x) + np.maximum(self.r(x), 0) * c], -1)

    def onto(self, P):
        P = np.asarray(P, float)
        x = np.clip(P[..., 0], self.x0 + 1e-3, self.x1 - 1e-3)
        dy, dz = P[..., 1] - self.yc(x), P[..., 2] - self.z(x)
        s, c = dy / np.maximum(np.where(dy > 0, self.up(x), self.low(x)), 1e-5), dz / np.maximum(self.r(x), 1e-5)
        if self.power is not None:
            e = self.power(x) / 2
            s, c = np.sign(s) * np.abs(s) ** e, np.sign(c) * np.abs(c) ** e
        a = np.arctan2(s, c)
        q = self._at(x, a)
        n = np.cross(self._at(x, a + 1e-4) - self._at(x, a - 1e-4), self._at(x + 1e-4, a) - self._at(x - 1e-4, a))
        out = np.sum(n * np.stack([0 * a, np.sin(a), np.cos(a)], -1), -1, keepdims=True)
        return q, unit(n * np.where(out < 0, -1., 1.))

    def ring(self, x, count, swell=1.0):
        a = np.linspace(0, 2 * math.pi, count, endpoint=False)
        q = self._at(np.full(count, float(x)), a)
        o = np.array((x, float(self.yc(x)), float(self.z(x))))
        return o + (q - o) * swell

    def draw(self, p, mat, n=32, steps=None):
        t = np.linspace(0, math.pi, steps or pick(36, 18, 9))
        p.grid([[Vector(q) for q in self.ring(v, seg(n))] for v in self.x0 + (self.x1 - self.x0) * (1 + np.cos(t)) / 2], F[mat], close_v=True, flip=True)


def foil_shape(stations, thick, y, axis=.35):
    """Sections for Surface of a symmetrical arm along z: stations (z, x of its axis, chord), the axis at `axis` of the chord;
    thick: thickness over chord by station."""
    u = (1 - np.cos(np.linspace(0, math.pi, 41))) / 2
    half = 5 * (.2969 * np.sqrt(u) - .1260 * u - .3516 * u ** 2 + .2843 * u ** 3 - .1036 * u ** 4)
    return Surface(dict(span='z', sections=[dict(at=z, le=x + axis * c, te=x - (1 - axis) * c, top=list(y + half * t * c), low=list(y - half * t * c))
                                            for (z, x, c), t in zip(stations, thick)]))


def motor_nacelle(p, stations, slot, mat='boom', seams=(), chin=None, steps=15):
    """A short nacelle about +y from stations (y, radius), top first: motor face, cooling slot at y = `slot`, a closed bottom
    with a round exhaust in it. chin (y, half width, height): an air scoop on +x, which is under once it is laid to cruise."""
    n, body = 40, curve(sorted(stations))
    front, back, r = stations[0][0], stations[-1][0], stations[0][1]
    at = lambda y: float(body(y))
    p.turn([(r, front - .002), (r * .95, front + .004), (r * .50, front + .004)], 'alloy', n=n)
    p.turn([(at(slot), slot), (at(front - .002), front - .002)], 'nacelle', n=n)
    d = at(slot) - .028
    p.turn([(d, slot - .025), (d, slot)], 'shade', n=n)
    p.turn([(d, slot), (at(slot), slot)], 'shade', n=n)
    ys = back + (slot - .025 - back) * np.linspace(0, 1, pick(steps, steps // 2, 4))
    p.turn([(at(y), y) for y in ys] + [(d, slot - .025)], mat, n=n)
    e, m = at(back), pick(5, 3, 2)
    edge = [(e - .016 * (1 - math.sin(a)), back - .016 * math.cos(a)) for a in np.linspace(0, math.pi / 2, m)]
    p.turn([(e * .62, back - .016), *edge], mat, n=n)
    p.turn([(e * .62, back + .040), (e * .62, back - .016)], 'dark_metal', n=n)
    p.turn([(0, back + .040), (e * .62, back + .040)], 'shade', n=n)
    if LOD:
        return body
    for i in range(14):                                             # struts across the slot, vanes in the exhaust
        a = 2 * math.pi * i / 14
        q, tan = Vector((math.cos(a), 0, math.sin(a))), Vector((-math.sin(a), 0, math.cos(a)))
        p.box(q * (at(slot) - .015) + Y * (slot - .0125), (.032, .030, .005), F['alloy'], axes=(q, Y, tan))
    for k in (-1, 0, 1):
        w = math.sqrt(max((e * .61) ** 2 - (k * e * .29) ** 2, 1e-6))
        p.box((k * e * .29, back - .004, 0), (.006, .018, 2 * w), F['alloy'])
    for y in seams:
        p.turn([(at(v) + .0007, v) for v in (y - SEAM / 2, y + SEAM / 2)], 'seam', n=n)
        for i in range(8):
            a = 2 * math.pi * (i + .5) / 8
            stud(p, Vector((math.cos(a) * at(y - .018), y - .018, math.sin(a) * at(y - .018))), Vector((math.cos(a), 0, math.sin(a))))
    if chin:
        y0, w, h = chin
        rows = []
        for t in np.linspace(0, 1, 9):
            y, k = y0 - t * .26, math.cos(t * math.pi / 2) ** .7
            rows.append([Vector((at(y) - .010 + (h * k + .010) * math.sin(a), y, w * (.55 + .45 * k) * math.cos(a))) for a in np.linspace(0, math.pi, 13)])
        p.grid(rows, F[mat], flip=False)
        inner = [Vector((at(y0) - .008 + (h - .002) * math.sin(a), y0 - .012, (w - .010) * math.cos(a))) for a in np.linspace(0, math.pi, 13)]
        p.grid([rows[0], inner], F['erosion'], flip=True)
        p.grid([inner, [Vector((at(y0) - .010, y0 - .012, q.z)) for q in inner]], F['shade'], flip=True)
    return body


def fork(p, pin, gap, cheek, radius, root, mat='boom'):
    """Two cheeks from a boom's blunt end to a tilt axis along z at `pin`, their edges broken, a bearing cap on each and the
    pin between them. root (x, y low, y high): where a cheek starts, inside the boom."""
    (px, py, pz), (rx, y0, y1), m, e = pin, root, pick(17, 8, 5), .009
    reach = math.radians(62)
    round_ = [(px + radius * math.sin(t), py - radius * math.cos(t)) for t in np.linspace(-reach * .55, math.pi + reach * .25, m)]
    way = np.linspace(0, 1, pick(6, 3, 2), endpoint=False)
    # from the root the edges run out level and bend into the round
    low = [(rx + (round_[0][0] - rx) * t, y0 + (round_[0][1] - y0) * float(smooth(t)) * t ** .4) for t in way]
    high = [(rx + (round_[-1][0] - rx) * t, y1 + (round_[-1][1] - y1) * float(smooth(t)) * t ** .4) for t in way][::-1]
    ring = np.array(low + round_ + high)
    t = np.roll(ring, -1, 0) - np.roll(ring, 1, 0)
    inset = ring + unit(np.stack([-t[:, 1], t[:, 0]], 1)) * e
    for s in (1, -1):
        a, b = pz + s * gap / 2, pz + s * (gap / 2 + cheek)
        rows = [[(x, y, z) for x, y in r] for r, z in ((inset, a), (ring, a + s * e), (ring, b - s * e), (inset, b))]
        loft_out(p, rows, mat, (True, True))
        q, ax = Vector((px, py, b)), Z * s
        p.turn([(radius * .72, 0), (radius * .72, .012), (radius * .66, .016), (0, .016)], 'alloy', q, ax, 32)
        p.nuts(q + ax * .016, ax, radius * .56, 6, 8 * MM)
    p.turn([(radius * .36, -gap / 2), (radius * .36, gap / 2)], 'steel', pin, Z, 24)


def hinge_boss(p, y, inside, face, radius=.112, bore=.055, mat='boom'):
    """The strong point on a nacelle's inboard side (-z) at the height `y` of its tilt axis: a lug, a bolted flange and the
    spindle that runs into the airframe's bearing_nose, `face` from the nacelle's own middle."""
    z1, ax, at = face - .016, Vector((0, 0, -1)), Vector((0, y, 0))
    p.turn([(radius * 1.45, inside), (radius * 1.30, inside + (z1 - inside) * .45), (radius * 1.10, inside + (z1 - inside) * .85), (radius, z1)], mat, at, ax, 40)
    if LOD == 2:
        return p.turn([(radius, z1), (0, z1)], mat, at, ax, 40)
    p.turn([(radius, z1), (radius * 1.14, z1 + .001), (radius * 1.16, z1 + .004), (radius * 1.16, z1 + .014), (radius * 1.14, face), (bore, face)], 'alloy', at, ax, 40)
    p.turn([(bore, face), (bore, face + .085)], 'titanium', at, ax, 36)
    if LOD == 0:
        p.nuts(at + ax * face, ax, radius * .92, 10, 11 * MM, phase=math.radians(18))


def loft_out(p, rows, mat, ends=(False, False)):
    """Closed rings laid with their outside out, whichever way they run."""
    rows = np.asarray(rows, float)
    d0, d1 = rows[1:] - rows[:-1], np.roll(rows, -1, 1)[:-1] - rows[:-1]
    out = (rows - rows.mean(1, keepdims=True))[:-1]
    flip = np.sum(np.cross(d0, d1) * out) < 0
    lay(p, rows, mat, flip)
    if ends[0]:
        cap(p, rows, 0, mat)
    if ends[1]:
        cap(p, rows, -1, mat)


def motor_mount(p, body, at, axis, radius, foot, start, mat='body', power=3.0, along=.05, across=.07, shift=0.0):
    """What carries a lift motor on a boom: a strut grown out of `body` that opens into a round flange with eight bolts.
    at, axis: middle of the flange and the way it faces; foot (chord, width) of the strut; start: y inside the body it begins at."""
    n = pick(30, 16, 10)
    at, ax = np.array(at, float), unit(np.array(axis, float))
    u = unit(np.cross(np.cross(ax, (1., 0, 0)), ax))
    v = np.cross(u, ax)
    v = v if v[2] > 0 else -v
    t = np.linspace(0, 2 * math.pi, n, endpoint=False)
    c, s = np.cos(t), np.sin(t)
    base = np.array((at[0] + shift, start, float(body.z(at[0])) if callable(body.z) else body.z))
    strut = np.stack([np.where(c > 0, .42, .58) * foot[0] * c, 0 * c, foot[1] / 2 * s * np.where(c > 0, 1, np.abs(s) ** .25)], 1)
    ring = radius * (u * c[:, None] + v * s[:, None])
    rows = np.array([base + (at - base) * k + strut * (1 - k ** power) + ring * k ** power for k in np.linspace(0, 1, 15)])
    fillet, top = fair(rows, body, along, across, pick(5, 3, 2))
    free = follow(rows, top, pick(9, 4, 2))
    loft_out(p, fillet, mat)
    loft_out(p, free, mat, (False, True))
    ax = Vector(ax)
    p.turn([(radius * 1.0, -.012), (radius * 1.035, -.009), (radius * 1.035, .004), (radius * .99, .008), (0, .008)], 'alloy', at, ax, 40)
    for k in range(8 if LOD == 0 else 0):
        a = 2 * math.pi * (k + .5) / 8
        q = Vector(at) + (Vector(u) * math.cos(a) + Vector(v) * math.sin(a)) * radius * 1.03
        p.block(q - ax * .004, (.026, .030, .022), 'steel', 0, axes=((q - Vector(at)).normalized(), ax, (q - Vector(at)).normalized().cross(ax)))


def motor_seat(p, at, axis, radius, deep, mat='body'):
    """The collar a hung motor is bolted into: a round wall `deep` into the boom above it, flange and bolts at its rim."""
    ax = Vector(axis).normalized()
    p.turn([(radius, -deep), (radius, -.014), (radius * 1.035, -.010), (radius * 1.035, .004), (radius * .99, .008)], mat, at, ax, 44)
    p.turn([(radius * .99, .008), (0, .008)], 'alloy', at, ax, 44)
    u, v, _ = K.frame(ax)
    for k in range(8 if LOD == 0 else 0):
        a = 2 * math.pi * k / 8
        d = u * math.cos(a) + v * math.sin(a)
        p.block(Vector(at) + d * radius * 1.035 - ax * .004, (.018, .024, .026), 'steel', 0, axes=(d, ax, d.cross(ax)))


def lift_rotor(hub, blades, tip, count, turn, chord=.155, phase=0.0, twist=(24, 9), cap=.085, hung=False, band=True):
    """A lifting rotor with fixed pitch: blade roots bolted flat between two plates, a low cap on the side away from the motor."""
    up = Vector((0, -1 if hung else 1, 0))
    r0, r1 = .150, .300
    if LOD < 2:
        hub.turn([(.050, -.050), (.050, -.026), (.112, -.026)], 'steel', (0, 0, 0), up, 24)
        hub.turn([(.112, -.026), (.118, -.022), (.118, -.017)], 'alloy', (0, 0, 0), up, 36)
    m = pick(9, 4, 2)
    hub.turn([(.118, -.017), (.118, .018)] + [(.112 * math.cos(t) ** .8, .022 + (cap - .022) * math.sin(t)) for t in np.linspace(0, math.pi / 2 - .02, m)] + [(0, cap)],
             'nacelle', (0, 0, 0), up, 32)
    s0, sf, s1 = r0 / tip, r1 / tip, (r1 + .20) / tip
    width = lambda s: chord * tip * float(np.interp(s, [s0, sf, s1, .50, .75, .93, .985, 1], [.40, .44, .98, 1.08, .86, .60, .44, .24]))
    pitch = lambda s: (twist[1] + (twist[0] - twist[1]) * max(0, (1 - s) / (1 - s1)) ** 1.4) * float(smooth((s - sf) / (s1 - sf)))
    thick = lambda s: float(np.interp(s, [s0, sf, s1, .8, 1], [.034 / (.42 * chord * tip), .034 / (.44 * chord * tip), .15, .10, .08]))
    for k in range(count):
        az = phase + 2 * math.pi * k / count
        d, tan = Vector((math.cos(az), 0, -math.sin(az))), Vector((-math.sin(az), 0, -math.cos(az))) * turn
        for s in (1, -1)[:pick(2, 2, 1)]:
            lug_plate(hub, Vector((0, 0, 0)), (d, Y, tan), .060, r1 - .012, .066, .040, s * .0235, .010, 'alloy')
        for x in (.165, .205, .250) if LOD == 0 else ():
            for s in (1, -1):
                for w in (.022, -.022) if x < .24 else (0,):
                    hub.revolve([(.0095, 0), (.0095, .008), (0, .010)], F['steel'], d * x + tan * w + Y * s * .0285, Y * s, 6)
        if LOD:
            leaf(blades, 'carbon', 'tip' if band else 'carbon', r0, tip, width, pitch, turn, az)
            continue
        K.blade(blades, F['carbon'], F['tip' if band else 'carbon'], r0, tip, width, pitch, thick, sweep=lambda s: -.010 * max(0, s - .75) * 4,
                turn=turn, azimuth=az, stations=15, n=8, cap_from=.945)
    if not LOD:
        blades.outward()


class Lump:
    """A smooth closed body (half sizes to front, back, up, side; exponents along x, y, z): sponsons and the like."""

    def __init__(self, centre, front, back, high, side, power=(2.5, 2.2, 2.2)):
        self.c, self.size, self.e = np.array(centre, float), (front, back, high, side), power

    def _f(self, q):
        a = np.where(q[..., 0] > 0, self.size[0], self.size[1])
        return np.abs(q[..., 0] / a) ** self.e[0] + np.abs(q[..., 1] / self.size[2]) ** self.e[1] + np.abs(q[..., 2] / self.size[3]) ** self.e[2]

    def onto(self, P):
        q = np.asarray(P, float) - self.c
        lo, hi = np.zeros(q.shape[:-1]), np.full(q.shape[:-1], 60.)
        for _ in range(44):
            m = (lo + hi) / 2
            inside = self._f(q * m[..., None]) < 1
            lo, hi = np.where(inside, m, lo), np.where(inside, hi, m)
        foot, e = q * lo[..., None], 1e-4
        n = np.stack([self._f(foot + np.eye(3)[k] * e) - self._f(foot - np.eye(3)[k] * e) for k in range(3)], -1)
        return foot + self.c, unit(n)

    def height(self, P):
        q, n = self.onto(P)
        return np.sum((np.asarray(P, float) - q) * n, -1)

    def rows(self, inside, count, around):
        """Outlines at growing z, from `inside` (the full section up to the middle) to the outer end."""
        t = np.linspace(0, 2 * math.pi, around, endpoint=False)
        d = np.stack([np.where(np.cos(t) > 0, self.size[0], self.size[1]) * np.cos(t), self.size[2] * np.sin(t), 0 * t], 1)
        z = np.concatenate([np.linspace(inside - self.c[2], 0, 6)[:-1], self.size[3] * np.sin(np.linspace(0, math.pi / 2 - .03, count))])
        out = []
        for v in z:
            rest = 1 - (max(v, 0) / self.size[3]) ** self.e[2]
            lo, hi = np.zeros(around), np.full(around, 2.)
            for _ in range(40):
                m = (lo + hi) / 2
                ok = self._f(d * m[:, None]) < rest
                lo, hi = np.where(ok, m, lo), np.where(ok, hi, m)
            out.append(d * lo[:, None] + self.c + (0, 0, v))
        return np.array(out)


def panel_line(p, body, points, wide=SEAM, mat='seam', closed=True, lift=.0008):
    """A joint drawn on a body: a thin ribbon through the points, laid on its skin."""
    if LOD:
        return
    q, n = body.onto(np.array(points, float))
    t = np.roll(q, -1, 0) - np.roll(q, 1, 0)
    if not closed:
        t[0], t[-1] = q[1] - q[0], q[-1] - q[-2]
    side = unit(np.cross(n, t))
    rows = [[Vector(a) for a in q + n * lift + side * w] for w in (wide / 2, -wide / 2)]
    p.grid(rows, F[mat], close_v=closed, flip=False)


def scoop(p, at, along, up, wide=.20, high=.055, length=.42, mat='body', sink=.012):
    """An air inlet standing on a surface: mouth against `along`, running out flush behind it."""
    at, along, up = Vector(at), Vector(along).normalized(), Vector(up).normalized()
    side = along.cross(up).normalized()
    m, rows = pick(15, 8, 5), []
    for t in np.linspace(0, 1, pick(9, 5, 3)):
        k = math.cos(t * math.pi / 2) ** .8
        w = wide / 2 * (.62 + .38 * k)
        rows.append([at + along * length * t + side * w * math.copysign(abs(math.cos(a)) ** .6, math.cos(a)) + up * ((high + sink) * k * math.sin(a) ** .75 - sink)
                     for a in np.linspace(0, math.pi, m)])
    p.grid(rows, F[mat], flip=False)
    if LOD == 2:
        return
    mouth = [at + along * .010 + side * (q - at).dot(side) * .90 + up * ((q - at).dot(up) - .006) for q in rows[0]]
    p.grid([mouth, rows[0]], F['erosion'], flip=False)
    lid(p, mouth, 'shade', False)


# ================================================================ tilt joints

def knuckle(x0, radius, fore=1.6, aft=2.7):
    """swell() for Surface.ring: the section grows a round of `radius` about x0, faired fore and aft."""
    def shape(x, half, share=1.0):
        s = (x - x0) / radius
        fwd, back = np.clip(s / fore, 0, 1), np.clip(-s / aft, 0, 1)
        b = radius * np.where(s > 0, np.sqrt(np.maximum(1 - fwd ** 2.2, 0)), np.cos(back * math.pi / 2) ** 1.25) * share
        k = .018
        d = np.clip(.5 + .5 * (b - half) / k, 0, 1)
        return half * (1 - d) + b * d + k * d * (1 - d)
    return shape


def tip_knuckle(p, w, x0, radius, s0, s1, mat='body', n=None, fore=1.6, aft=2.7, edge=.014, ahead=False, y0=None):
    """The outer end of a surface growing into the round housing of a tilt axis at x0; the end face is flat.
    ahead: the axis lies close to the leading edge, so the housing's nose stands out in front of it.
    y0: height of the axis, for a surface whose middle line does not run through it."""
    nose = x0 + fore * radius * .985

    def drawn(s, share):
        le = w.foil(s)[0]
        return (x0, le + (nose - le) * share) if ahead and le < nose else None
    def level(share):
        if y0 is None:
            return None
        return lambda x, m: m + (y0 - m) * share * (1 - smooth(np.clip((x0 - x) / (aft * radius * .9), 0, 1)))
    grow, rows = knuckle(x0, radius, fore, aft), []
    n = n or pick(32, 12, 6)
    for s in np.linspace(s0, s1 - edge, pick(9, 5, 3)):
        share = smooth((s - s0) / (s1 - edge - s0) * 1.08)
        rows.append(w.ring(s, n, swell=lambda x, h, q=share: grow(x, h, q) if q > 0 else h, drawn=drawn(s, float(share)), level=level(float(np.clip(share, 0, 1)))))
    for a in np.linspace(0, math.pi / 2, pick(5, 3, 2))[1:]:
        rows.append(w.ring(s1 - edge + edge * math.sin(a), n, inset=edge * (1 - math.cos(a)), swell=grow, drawn=drawn(s1, 1), level=level(1)))
    lay(p, rows, mat, rows_flip(w))
    cap(p, rows, -1, mat)


def pod(p, body, x0, y0, radius, s0, s1, mat='body', fore=1.7, aft=2.9, middle=0.0, edge=.014, along=.05, across=.06, rise=1.0):
    """The same housing where no wing is: a teardrop standing out of a body toward +z, faired into it."""
    n = pick(44, 20, 12)
    t = np.linspace(0, 2 * math.pi, n, endpoint=False)
    c, s = np.cos(t), np.sin(t)
    ax = np.where(c > 0, fore, aft)
    out = np.stack([np.sign(c) * np.abs(c) ** np.where(c > 0, 1.05, 1.25) * ax * radius, s * radius * np.where(c > 0, 1, np.abs(s) ** .12)], 1)
    rows = [np.column_stack([x0 + out[:, 0] * k, y0 + out[:, 1] * k * rise, np.full(n, z)]) for z, k in
            [(z, 1 + .10 * (1 - (z - s0) / (s1 - s0))) for z in np.linspace(s0, s1 - edge, 9)]]
    rows = np.array(rows)
    fillet, top = fair(rows, body, along, across, pick(6, 3, 2))
    back = np.array((0, 0, middle))
    lay(p, fillet - back, mat, False)
    lay(p, follow(rows, top, pick(4, 2, 1)) - back, mat, False)
    last = []
    nn = unit(np.roll(rows[-1], 1, 0) - np.roll(rows[-1], -1, 0))
    inward = np.stack([-nn[:, 1], nn[:, 0], np.zeros(n)], 1)
    if np.sum((rows[-1] - rows[-1].mean(0)) * inward) > 0:
        inward = -inward
    for a in np.linspace(0, math.pi / 2, pick(5, 3, 2)):
        last.append(rows[-1] + inward * edge * (1 - math.cos(a)) + (0, 0, edge * math.sin(a)) - back)
    lay(p, last, mat, False)
    cap(p, last, -1, mat)


def bearing_nose(p, at, axis, radius, reach, bore, bolts=16, stops=(76, 194), stop_way=1):
    """The fixed half of a tilt joint: a machined housing standing `reach` off the structure at `at`, its two bearings
    behind a bolted retainer, a seal round the spindle, two stops at the ends of the 90 degree travel."""
    r, n, ax = radius, pick(40, 28, 40), Vector(axis).normalized()
    at = Vector(at)
    if LOD == 2:
        return p.turn([(r, -.02), (r, reach - .02), (0, reach - .02)], 'alloy', at, ax, n)
    p.turn([(r, -.02), (r, reach - .034), (r - .004, reach - .030), (r * .86, reach - .030), (r * .86, reach - .014), (r * .83, reach - .010),
            (bore + .022, reach - .010)], 'alloy', at, ax, n)
    if LOD:
        p.turn([(bore + .022, reach - .010), (0, reach - .010)], 'rubber', at, ax, n)
        return
    p.turn([(bore + .022, reach - .010), (bore + .018, reach - .018), (bore + .002, reach - .018)], 'rubber', at, ax, n)
    p.nuts(at + ax * (reach - .030), ax, r * .93, bolts, 7 * MM)
    p.turn([(r + .0012, .010), (r + .0012, .016)], 'seam', at, ax, n)
    u, v, _ = K.frame(ax)
    for deg in stops:
        a = math.radians(deg)
        d = (X * math.cos(a) + Y * math.sin(a))
        q = ax.cross(d)
        p.block(at + ax * (reach - .012) + d * r * .93, (.020, .016, .036), 'steel', .002, axes=(d, q, ax))


def drive_can(p, at, axis, length=.20, radius=.045, mat='alloy', cable_to=None, bracket=None, ribs=7):
    """An electric tilt drive: finned can, end bell with connector, harness to `cable_to`, and a bracket block."""
    if LOD == 2:
        return
    at, ax = Vector(at), Vector(axis).normalized()
    r, L_ = radius, length
    p.turn([(0, 0), (r * .8, 0), (r, .008), (r, .026), (r * .92, .030), (r * .92, L_ * .72), (r, L_ * .75), (r, L_ - .010), (r * .8, L_), (0, L_)], mat, at, ax, 24)
    if LOD:
        return
    for k in range(ribs):
        z = .036 + (L_ * .72 - .046) * k / (ribs - 1)
        p.turn([(r * .92, z), (r * 1.03, z + .001), (r * 1.03, z + .004), (r * .92, z + .005)], mat, at, ax, 20)
    if bracket is not None:
        p.block(at + ax * L_ * .5 + Vector(bracket) * .5, (abs(bracket[0]) + r * 1.1, abs(bracket[1]) + .01, L_ * .55), 'dark_metal', .006)
    p.turn([(r * .42, 0), (r * .42, .018), (r * .32, .020), (r * .32, .034), (0, .034)], 'steel', at, -ax, 16)
    if cable_to is not None:
        a = at - ax * .030
        p.hose([a, a - ax * .06 + Vector((.01, -.015, 0)), (a - ax * .06 + Vector(cable_to)) / 2 + Vector((0, -.02, 0)), Vector(cable_to)], 9 * MM)


def screw_actuator(tube, rod, length, stroke, radius=.040, eye=.030):
    """A screw actuator as two parts drawn along +y from their own pins, as rotor_linkage.js poses them ('ema'):
    the body from the fixed pin, the rod from the moving pin back into it."""
    r = radius
    tube.turn([(r * .55, .045), (r * .95, .060), (r * 1.25, .075), (r * 1.25, .19), (r * 1.05, .205), (r, .215), (r, length - .020), (r * .92, length), (r * .62, length)],
              'nacelle', n=28)
    tube.turn([(r * .62, length), (r * .62, length - .05)], 'rubber', n=28)
    rod.turn([(r * .50, .045), (r * .58, .050), (r * .58, .075), (r * .46, .080), (r * .46, stroke)], 'steel', n=20)
    for part in (tube, rod):
        part.turn([(eye, -.018), (eye, .018), (eye * .5, .018)], 'alloy', (0, 0, 0), Z, 24)
        part.turn([(eye * .5, -.018), (eye, -.018)], 'alloy', (0, 0, 0), Z, 24)
        part.turn([(eye * .5, -.026), (eye * .5, .026), (0, .026)], 'steel', (0, 0, 0), Z, 16)
        part.turn([(eye * .5, .026), (0, .026)], 'steel', (0, 0, 0), -Z, 16)
        part.block((0, .034, 0), (eye * 1.2, .050, .030), 'alloy', .004)
    if LOD == 0:
        tube.turn([(r * .55, .10), (r * .55, .24), (r * .45, .25), (0, .25)], 'alloy', (r * 1.65, 0, 0), Y, 20)      # the motor beside it
        tube.block((r * .9, .135, 0), (r * 1.6, .06, r * 1.5), 'alloy', .006)
        tube.nuts((0, length, 0), Y, r * .78, 6, 6 * MM)


# ================================================================ ducted fans

class Duct:
    """A tilting ducted fan about its rotor hub, shaft +y, the airframe toward -z.

    tip      blade tip radius                 throat   inner radius at the rotor plane
    outer    [(y, radius)] of the outside, from the shoulder under the lip down to the exit
    lip      y of the lip's crown             exit     y of the trailing edge
    hinge    y of the tilt axis               face     radius (-z) the hinge flange stands at
    body     radius of the centre body        tail     y of its end
    """

    def __init__(self, tip, throat, outer, lip, exit, hinge, face, body, tail, stators=7, diffuser=6.0, turn=-1):
        self.tip, self.throat, self.lip, self.exit, self.hinge, self.face = tip, throat, lip, exit, hinge, face
        self.body, self.tail, self.stators, self.turn = body, tail, stators, turn
        wall, self.belt = curve(outer), max(outer, key=lambda q: q[1])
        yb, rb = self.belt
        crown = throat + (rb - throat) * .50                    # over the belt the shell rounds over into the lip

        def side(y):
            t = np.clip((np.asarray(y, float) - yb) / (lip - yb), 0, 1)
            return np.where(t > 0, crown + (rb - crown) * np.sqrt(1 - t * t), wall(np.minimum(y, yb)))
        self.side = side
        self.low = -.075                                        # where the straight throat ends
        self.exit_r = throat + (self.low - exit) * math.tan(math.radians(diffuser))

    # -- as a body for fairings
    def onto(self, P):
        P = np.asarray(P, float)
        r, a = np.hypot(P[..., 0], P[..., 2]), np.arctan2(P[..., 2], P[..., 0])
        y = P[..., 1]
        R = self.side(y)
        k = (self.side(y + 1e-4) - self.side(y - 1e-4)) / 2e-4
        n = unit(np.stack([np.cos(a), -k, np.sin(a)], -1))
        return np.stack([R * np.cos(a), y, R * np.sin(a)], -1), n

    def height(self, P):
        q, n = self.onto(P)
        return np.sum((np.asarray(P, float) - q) * n, -1)

    def wall(self, y):
        """Inner radius at y below the lip."""
        return self.throat if y > self.low else self.throat + (self.low - y) * math.tan(math.radians(6))

    def shell(self, p, mat='boom', inner='duct_in', line=True):
        """Outside, bell-mouth lip with its erosion band, straight throat with the rub strip, diffuser, thin exit."""
        n = 84
        yb, rb = self.belt
        if LOD == 2:
            t, m = self.throat, .5 * (self.throat + rb)
            over, under = (m + (rb - m) * .75, yb + (self.lip - yb) * .7), (t + (m - t) * .25, self.lip * .80)
            p.turn([(float(self.side(self.exit)), self.exit), (rb, yb), over], mat, n=n)
            p.turn([over, (m, self.lip), under], 'erosion', n=n)
            p.turn([under, (t, self.lip * .32), (self.exit_r, self.exit), (float(self.side(self.exit)), self.exit)], inner, n=n)
            return
        crown = self.throat + (rb - self.throat) * .50
        lip0 = self.lip * .32                                    # where the inner round meets the throat
        # over the lip: outside from the belt to the crown, inside down to the throat
        t = np.linspace(0, math.pi / 2, pick(7, 3, 3))
        out = [(crown + (rb - crown) * math.cos(a), yb + (self.lip - yb) * math.sin(a)) for a in t]
        k = pick(7, 4, 3)
        within = [(crown - (crown - self.throat) * math.sin(a), lip0 + (self.lip - lip0) * math.cos(a)) for a in np.linspace(0, math.pi / 2, k)]
        cut_o, cut_i = (pick(3, 1, 1), pick(3, 2, 1))
        down = [(float(self.side(v)), float(v)) for v in np.linspace(self.exit, yb, pick(6, 3, 2))]
        p.turn(down + out[1:cut_o + 1], mat, n=n)
        p.turn(out[cut_o:], 'erosion' if LOD < 2 else mat, n=n)
        p.turn(within[:cut_i + 1], 'erosion' if LOD < 2 else mat, n=n)
        p.turn(within[cut_i:], inner, n=n)
        T, low = self.throat, self.low
        if LOD < 2:
            p.turn([(T, lip0), (T, .060)], inner, n=n)
            p.turn([(T, .060), (T, -.060)], 'rub', n=n)
            p.turn([(T, -.060), (T, low), (T + (low - self.exit) * .45 * .097, low - (low - self.exit) * .48), (self.exit_r, self.exit)], inner, n=n)
        else:
            p.turn([(T, lip0), (self.exit_r, self.exit)], inner, n=n)
        p.turn([(self.exit_r, self.exit), (float(self.side(self.exit)), self.exit)], 'alloy', n=n)
        if line and LOD < 2:                                      # the plane of the blades, marked on the outside
            p.turn([(float(self.side(y)) + .0008, y) for y in (-.009, .009)], 'red_line', n=n)
        if LOD == 0:
            ys = self.exit * .42                                  # the joint between lip ring and exit ring
            p.turn([(float(self.side(y)) + .0006, y) for y in (ys - SEAM / 2, ys + SEAM / 2)], 'seam', n=n)
            for i in range(16):
                a = 2 * math.pi * (i + .5) / 16
                for y in (ys - .020, ys + .020):
                    q, m = self.onto(np.array((math.cos(a), y, math.sin(a))))
                    stud(p, Vector(q), Vector(m))

    def _vane(self, p, a, y0, chord, thick, mat, lean=(0., 0.), root=None, tip=None, swell=.5, rows=None, camber=.05, n=None):
        """One radial aerofoil from the centre body to the wall; y0 is its leading edge."""
        d, tan = np.array((math.cos(a), 0, math.sin(a))), np.array((-math.sin(a), 0, math.cos(a)))
        r0, r1 = root or self.body - .02, tip or self.wall(y0 - chord / 2) + .012
        out = []
        for r in np.concatenate([[r0], np.linspace(r0 + .03, r1 - .03, rows or pick(3, 1, 0)), [r1]]):
            s = (r - r0) / (r1 - r0)
            grow = 1 + swell * (math.exp(-s * 14) + .8 * math.exp(-(1 - s) * 16))
            c = chord * (1 + .10 * (grow - 1))
            g = math.radians(lean[0] + (lean[1] - lean[0]) * s)
            ring = [d * r + np.array((0, y0 - x * c, 0)) + tan * self.turn * -(v * c * math.cos(g) + (x - .5) * c * math.sin(g))
                    for x, v in K.naca(camber, .45, thick * grow, n or pick(5, 3, 2))]
            out.append([Vector(q) for q in (ring if self.turn > 0 else ring[::-1])])
        p.grid(out, F[mat], close_v=True, flip=True)

    def vanes(self, p, count, y0, chord=.17, thick=.09, mat='dark_metal', skip=(), phase=-math.pi / 2):
        """Swirl recovery vanes; the first stands toward the airframe. `skip`: places a strut takes."""
        for i in range(count):
            if i not in skip:
                self._vane(p, phase + 2 * math.pi * i / count, y0, chord, thick, mat, lean=(16, 7))

    def strut(self, p, y, chord, thick, mat='nacelle', both_ways=False):
        """The member that carries the fan, on the tilt axis at height y, from the hinge side to the middle."""
        for a in ((-math.pi / 2, math.pi / 2) if both_ways else (-math.pi / 2,)):
            self._vane(p, a, y + chord * .42, chord, thick / chord, mat, camber=0, swell=.35, rows=pick(4, 1, 0), n=pick(10, 5, 3))

    def exit_vane(self, p, y, chord=.30, thick=.12, mat='dark_metal', name=None, cone=None):
        """The flap across the exit, turning about the tilt axis at y: a spar on two pins, the nose round in front of it,
        cut round the centre body. name: it is a control surface and turns on its pins in the near model; cone (vane_y, vane_chord)
        as given to centre(): its inner end then follows the tail cone and its outer end the wall, clear of both as it turns."""
        still = p
        if name and LOD == 0:
            r = self.wall(y)
            p = still.surface(name, line=((0, y, -r), (0, y, r)))
        for side in (1, -1):
            r0, r1 = self.body * .80, self.wall(y) - .012
            rows = []
            foot = (lambda v: r0) if cone is None else self.tail_cone(cone[0] - cone[1] - .012, .018)
            lip = (lambda v: r1) if cone is None else (lambda v: self.wall(v) - .020)
            for i, r in enumerate([r0, r1 - .16, r1 - .09, r1 - .04, r1] if LOD < 2 else [r0, r1]):
                c = chord * (1 - .42 * smooth((abs(r) - r1 + .16) / .16) ** 2)
                rows.append([Vector((v * chord * c / chord, y + .36 * chord - u * c, side * min(r if i else foot(y + .36 * chord - u * c), lip(y + .36 * chord - u * c)))) for u, v in K.naca(0, .4, thick, pick(11, 5, 3))])
            p.grid(rows, F[mat], close_v=True, flip=side > 0)
            for ring, way in ((rows[0], side < 0), (rows[-1], side > 0)):
                f = p.bm.faces.new([p.bm.verts.new(K.g2b(q)) for q in (ring if way else ring[::-1])])
                f.material_index = p.slot(F[mat])
            if LOD == 0:
                still.turn([(.017, 0), (.017, .030)], 'steel', (0, y, side * (r1 - .008)), Vector((0, 0, side)), 16)
                still.turn([(.034, .002), (.034, .012), (.026, .016), (.017, .016)], 'alloy', (0, y, side * (r1 + .012)), Vector((0, 0, -side)), 24)
                for k in (.30, .68):                                # ribs' rivet lines read as thin joints
                    r = r0 + (r1 - r0) * k
                    line = [Vector((v * chord * 1.004 + math.copysign(.0004, v), y + (.36 - u) * chord, side * (r + dz))) for dz in (-.0015, .0015)
                            for u, v in K.naca(0, .4, thick, 11)]
                    m = len(line) // 2
                    p.grid([line[:m], line[m:]], F['seam'], close_v=True, flip=True)

    def tail_line(self, low, n):
        """(radius, height) of the tail cone under `low`, down to its point."""
        return [(self.body * math.cos(t) ** .82 if t < math.pi / 2 - .01 else 0, low - .012 - (low - self.tail - .012) * math.sin(t) ** 1.12) for t in np.linspace(0, math.pi / 2, n)]

    def tail_cone(self, low, clear):
        """Radius `clear` outside the tail cone as a function of height."""
        r, h = np.array(self.tail_line(low, 60)[::-1]).T
        return lambda y: float(np.interp(y, h, r)) + clear

    def centre(self, p, vane_y, vane_chord, mat='nacelle', gearbox=None):
        """Motor can with fins under the rotor, the fairing that carries the vanes, the tail cone with its vent ring."""
        b, n = self.body, 48
        top = vane_y + .012
        if LOD == 2:
            low = vane_y - vane_chord
            p.turn([(0, self.tail), (b * .72, low - (low - self.tail) * .62), (b, low), (b, top), (b * .9, -.045)], mat, n=n)
            return
        p.turn([(b * .42, -.050), (b * .86, -.050), (b * .90, -.056), (b * .90, top - .008), (b, top)][::-1] if LOD else
               [(b * .42, -.050), (b * .86, -.050), (b * .91, -.055), (b * .91, -.070), (b * .86, -.074), (b * .86, top - .020), (b * .95, top - .016), (b, top)][::-1], 'alloy', n=n)
        low = vane_y - vane_chord - .012
        prof = [(b, low), (b, top)]
        p.turn(prof, mat, n=n)
        cone = self.tail_line(low, pick(12, 6, 4))
        p.turn(cone[::-1], mat, n=n)
        p.turn([(b * .995, low - .012), (b * .94, low - .010), (b * .94, low - .002), (b * .995, low)], 'shade', n=n)
        if LOD:
            return
        fins = 28
        for i in range(fins):
            a = 2 * math.pi * i / fins
            d, tan = Vector((math.cos(a), 0, math.sin(a))), Vector((-math.sin(a), 0, math.cos(a)))
            p.box(d * b * .895 + Y * ((top - .020 - .074) / 2), (b * .075, -.074 - (top - .020), .0034), F['alloy'], axes=(d, Y, tan))
        for i in range(12):
            a = 2 * math.pi * (i + .5) / 12
            d = Vector((math.cos(a), 0, math.sin(a)))
            stud(p, d * b + Y * (low + .014), d)
        for i in range(4):                                         # power and coolant lines run in the lee of the first vane
            a = -math.pi / 2 + (i - 1.5) * .11
            d = Vector((math.cos(a), 0, math.sin(a)))
            p.tube([d * b * .93 + Y * (top + .004), d * b * .93 + Y * -.076], .0065, F['cable'], 8)

    def boss(self, p, radius=.115, mat='boom'):
        """The strong point on the duct's side at the tilt axis: a lug faired into the shell, a flange, the spindle stub.
        Its spindle goes `into` the airframe's bearing nose."""
        y, n = self.hinge, pick(30, 12, 6)
        if LOD == 2:
            z = float(self.side(max(y, self.exit)))
            p.turn([(radius * 1.2, 0), (radius * 1.1, self.face - z + .05), (0, self.face - z + .05)], mat, (0, y, -z + .05), -Z, 40)
            return self.longeron(p, radius, mat) if y - radius * 1.25 < self.exit else None
        t = np.linspace(0, 2 * math.pi, n, endpoint=False)
        r_skin = float(self.side(y))
        z1 = self.face - .016
        inside = y - radius * 1.25 < self.exit                      # it stands past the trailing edge: a lug, no fillet all round
        rows = []
        for z in np.concatenate([[r_skin - (.012 if inside else .05)], np.linspace(r_skin, z1, pick(5, 3, 2))]):
            s = np.clip((z1 - z) / max(z1 - r_skin, 1e-6), 0, 1.3)
            up = 1 + (1.25 if inside else .55) * s ** 1.5           # drawn out up the shell, where the load goes
            rx, ry = radius * (1 + .30 * s ** 1.8), radius * (1 + .12 * s ** 1.8)
            rows.append([(rx * math.cos(a), y + (ry * up if math.sin(a) > 0 else ry * (1 - .10 * s)) * math.sin(a), -z) for a in t])
        rows = np.array(rows, float)
        if inside:
            lay(p, rows, mat, False)
            lid(p, rows[0], mat, True)
            self.longeron(p, radius, mat)
        else:
            fillet, top = fair(rows, self, .030, .060, pick(6, 3, 2))
            lay(p, fillet, mat, False), lay(p, follow(rows, top, pick(4, 2, 1)), mat, False)
        ax, at = -Z, Vector((0, y, -z1))
        p.turn([(radius, 0), (radius * 1.14, .001), (radius * 1.16, .004), (radius * 1.16, .014), (radius * 1.14, .016), (.062, .016)], 'alloy', at, ax, 40)
        p.turn([(.055, .016), (.055, .100)], 'titanium', at, ax, 36)
        if LOD:
            return
        p.turn([(.066, .016), (.066, .021), (.055, .024)], 'titanium', at, ax, 36)
        p.nuts(at + ax * .016, ax, radius * .92, 10, 11 * MM, phase=math.radians(18))
        a = math.radians(194 - 14.5)
        d = X * math.cos(a) + Y * math.sin(a)
        p.block(at + ax * .022 + d * radius * 1.10, (.022, .018, .020), 'steel', .002, axes=(d, ax.cross(d), ax))

    def longeron(self, p, radius, mat):
        """The faired beam that takes a lug at the exit up the outside of the shell to the ring at the rotor plane."""
        top, n = -.040, pick(11, 6, 4)
        rows = []
        for t in np.linspace(0, 1, pick(9, 4, 3)):
            y = self.hinge - radius * .20 + (top - self.hinge + radius * .20) * t
            k = math.cos(t * math.pi / 2) ** .8
            wide, high = radius * (.34 + .52 * k), .008 + (radius * .62) * k
            r = float(self.side(max(y, self.exit)))
            row = []
            for a in np.linspace(0, math.pi, n):
                x = wide * math.cos(a)
                row.append(Vector((x, y, -(math.sqrt(r * r - x * x) - .003 + high * math.sin(a) ** .8))))
            rows.append(row)
        p.grid(rows, F[mat], flip=True)

    def lamp(self, p, colour, y=.10):
        """A position light flush in the outboard shoulder of the lip."""
        a = math.pi / 2
        q, n = self.onto(np.array((0., y, 1.)))
        flush_light(p, Vector(q), Vector(n), Y, colour)


def spin_axes(turn):
    return 1 if turn > 0 else -1


def ducted_rotor(hub, blades, tip, body, count, turn, root=None, chord=None, nose=.30, y0=0.0, twist=(50, 21), spinner='nacelle', mat='carbon',
                 band=True, phase=0.0, square=True):
    """Hub with spinner and one cuff a blade, and `count` blades about +y. nose: height of the spinner over the rotor plane."""
    r = root or body
    chord = chord or tip * .16
    m = pick(9, 4, 2)
    dome = [(r * math.cos(t) ** .70, y0 + .040 + (nose - .040) * math.sin(t)) for t in np.linspace(0, math.pi / 2 - .02, m)] + [(0, y0 + nose)]
    if LOD == 2:
        hub.turn([(r, y0 - .040), (r, y0 + .040), *dome[1:]], spinner, n=48)
    else:
        hub.turn([(r * .36, y0 - .046), (r * .93, y0 - .046), (r * .985, y0 - .040), (r, y0 - .032)], 'alloy', n=48)
        hub.turn([(r, y0 - .032), (r, y0 + .040)], 'dark_metal', n=48)
        hub.turn(dome, spinner, n=48)
    if LOD == 0:
        hub.turn([(r + .0008, y0 + .038), (r + .0008, y0 + .042)], 'seam', n=48)
    ratio = r / tip
    for k in range(count):
        az = phase + 2 * math.pi * k / count
        d = Vector((math.cos(az), 0, -math.sin(az)))
        tipped = (lambda s: 1) if square else (lambda s: 1 - .55 * max(0, (s - .90) / .10) ** 2)
        width = lambda s: chord * (.80 + .52 * math.sin(math.pi * min(1, max(0, (s - ratio) / (1 - ratio)) * .80 + .10))) * tipped(s)
        pitch = lambda s: twist[1] + (twist[0] - twist[1]) * max(0, (1 - s) / (1 - ratio)) ** 1.25
        thick = lambda s: .085 + .16 * max(0, (.45 - s) / .45) ** 1.3
        if LOD:
            leaf(blades, mat, 'tip' if band else mat, r * .95, tip, width, pitch, turn, az, y0)
            continue
        K.blade(blades, F[mat], F['tip' if band else mat], r * .90, tip, width, pitch, thick, turn=turn, azimuth=az, centre=(0, y0, 0),
                shank=(min(.030, chord * .26), ratio * 1.02, ratio * 1.02 + .13), stations=10, n=6, cap_from=.945)
        o = Vector((0, y0, 0))
        c = min(.030, chord * .26)
        hub.revolve([(c * 1.75, -.012), (c * 1.75, .009), (c * 1.45, .014), (c * 1.45, .026), (c * 1.02, .029)], F['alloy'], o + d * r, d, 12)
    if not LOD:
        blades.outward()


def leaf(p, mat, tip_mat, root, tip, chord, twist, turn, azimuth, y0=0.0, camber=.045, half=.0025):
    """A blade for far away: two cambered faces back to back, their quads split the same way so neither cuts through the other."""
    d, along = Vector((math.cos(azimuth), 0, -math.sin(azimuth))), Vector((-math.sin(azimuth) * turn, 0, -math.cos(azimuth) * turn))
    ss = [root / tip, root / tip + .16, .62, .945, 1.0] if LOD == 1 else [root / tip, .5, 1.0]
    us = (0., .45, 1.) if LOD == 1 else (0., 1.)
    half *= 1 if LOD == 1 else .3                               # no closing edges on the smallest: next to nothing to look into
    grid = []
    for q in ss:
        c, th = chord(q) * (.45 if q == ss[0] else 1), math.radians(twist(q))
        grid.append([[d * (q * tip) + Y * y0 + (along * math.cos(th) + Y * math.sin(th)) * ((.3 - u) * c) +
                      (Y * math.cos(th) - along * math.sin(th)) * (4 * camber * c * u * (1 - u) + (e if LOD == 2 or 0 < u < 1 else 0)) for u in us] for e in (half, -half)])
    for i in range(len(ss) - 1):
        for e, way in ((0, True), (1, False)):
            for j in range(len(us) - 1):
                a, b, c, k = grid[i][e][j], grid[i][e][j + 1], grid[i + 1][e][j + 1], grid[i + 1][e][j]
                for t in ((a, b, c), (a, c, k)):
                    if way == (turn < 0):
                        t = t[::-1]
                    f = p.bm.faces.new([p.bm.verts.new(K.g2b(v)) for v in t])
                    f.material_index, f.smooth = p.slot(F[tip_mat if LOD == 1 and i == len(ss) - 2 else mat]), True


def proprotor_nacelle(p, radius, front, back, mat='boom', inlet=True, split=True, tail_flat=1.0, base='nacelle', under=False):
    """An open rotor's nacelle about +y, from the motor under the rotor (y = front) to its tail (y = back): cooling slot,
    motor ring, firewall joint, an air scoop on -x, which is the top once it is laid to cruise; under: on +x, the bottom."""
    L_, n = front - back, 44
    r = radius
    body = curve([(front, r * .93), (front - .05 * L_, r * .985), (front - .22 * L_, r), (front - .55 * L_, r * .93), (front - .80 * L_, r * .62), (back + .02 * L_, r * .16), (back, 0)])
    p.turn([(r * .93, front - .002), (r * .88, front + .004), (r * .50, front + .004)], 'alloy', n=n)
    slot = front - .060
    p.turn([(float(body(y)), y) for y in (slot, front - .002)], base, n=n)
    p.turn([(float(body(slot)) - .030, slot - .025), (float(body(slot)) - .030, slot)], 'shade', n=n)
    p.turn([(float(body(slot)) - .030, slot), (float(body(slot)), slot)], 'shade', n=n)
    ys = back + (slot - .025 - back) * np.sin(np.linspace(0, math.pi / 2, pick(17, 8, 5)))
    p.turn([(max(float(body(y)), 0), y) for y in ys], mat, n=n)
    p.turn([(float(body(slot - .025)), slot - .025), (float(body(slot)) - .030, slot - .025)], mat, n=n)
    if LOD:
        return body
    for i in range(24):                                             # struts across the cooling slot
        a = 2 * math.pi * i / 24
        d, tan = Vector((math.cos(a), 0, math.sin(a))), Vector((-math.sin(a), 0, math.cos(a)))
        p.box(d * (float(body(slot)) - .016) + Y * (slot - .0125), (.034, .030, .005), F['alloy'], axes=(d, Y, tan))
    if split:
        y = front - .30 * L_
        p.turn([(float(body(v)) + .0007, v) for v in (y - SEAM / 2, y + SEAM / 2)], 'seam', n=n)
        for i in range(16):
            a = 2 * math.pi * (i + .5) / 16
            for v in (y - .018, y + .018):
                stud(p, Vector((math.cos(a) * float(body(v)), v, math.sin(a) * float(body(v)))), Vector((math.cos(a), 0, math.sin(a))))
    if inlet:                                                       # a scoop 160 x 55 under the chin
        y0, w, h, m = front - .10, .080, .048, 1 if under else -1
        rows = []
        for t in np.linspace(0, 1, 9):
            y = y0 - t * .30
            k = math.cos(t * math.pi / 2) ** .7
            base_r = float(body(y)) - .010
            rows.append([Vector((m * (base_r + (h * k + .010) * math.sin(a)), y, w * (.55 + .45 * k) * math.cos(a))) for a in np.linspace(0, math.pi, 13)])
        p.grid(rows, F[mat], flip=not under)
        inner = [Vector((m * (float(body(y0)) - .008 + (h - .002) * math.sin(a)), y0 - .012, (w - .010) * math.cos(a))) for a in np.linspace(0, math.pi, 13)]
        p.grid([rows[0], inner], F['erosion'], flip=under)
        p.grid([inner, [Vector((m * (float(body(y0)) - .010), y0 - .012, q.z)) for q in inner]], F['shade'], flip=under)
    return body


def open_rotor(hub, blades, tip, count, turn, spin=.18, nose=.24, chord=.16, y0=0.0, phase=0.0, twist=(42, 14), spinner='body', band=True, fold=False, pusher=False, blunt=.78, drum=None, detail=(14, 8, 20, 48)):
    """A propeller in the open: spinner, cuffs with pitch-link horns, tapered blades with thin rounded tips. pusher: the spinner
    stands behind the blades (-y), the thrust stays along +y. drum (height, bore): an open hub a second shaft runs through.
    detail: stations and chord points of a blade, segments of its cuff and of the spinner."""
    r, m, up = spin, pick(14, 6, 4), Vector((0, -1 if pusher else 1, 0))
    dome = [(r * math.cos(t) ** blunt, y0 + .045 + (nose - .045) * math.sin(t)) for t in np.linspace(0, math.pi / 2 - .02, m)] + [(0, y0 + nose)]
    if drum:
        dome = [(r, y0 + .045), (r, y0 + drum[0] - .006), (r - .006, y0 + drum[0]), (drum[1], y0 + drum[0])]
    hub.turn([(drum[1] if drum else r * .55, y0 - .070), (r * .94, y0 - .070), (r, y0 - .062)], 'alloy', (0, 0, 0), up, detail[3])
    hub.turn([(r, y0 - .062), (r, y0 + .045)], spinner, (0, 0, 0), up, detail[3])
    hub.turn(dome, spinner, (0, 0, 0), up, detail[3])
    if LOD == 0:
        for y in (y0 - .058, y0 + .047):
            hub.turn([(r + .0008, y - .002), (r + .0008, y + .002)], 'seam', (0, 0, 0), up, detail[3])
    ratio, c = r / tip, max(.016, .027 * tip)
    for k in range(count):
        az = phase + 2 * math.pi * k / count
        d, o = Vector((math.cos(az), 0, -math.sin(az))), Vector((0, y0, 0))
        width = lambda s: chord * tip * float(np.interp(s, [ratio, .32, .50, .72, .90, .965, 1], [.70, 1.04, 1.10, .92, .66, .50, .26]))
        pitch = lambda s: twist[1] + (twist[0] - twist[1]) * max(0, (1 - s) / (1 - ratio)) ** 1.5
        thick = lambda s: .080 + .20 * max(0, (.45 - s) / .45) ** 1.3
        if LOD:
            leaf(blades, 'carbon', 'tip' if band else 'carbon', r * .95, tip, width, pitch, turn, az, y0)
            continue
        K.blade(blades, F['carbon'], F['tip' if band else 'carbon'], r * .86, tip, width, pitch, thick, sweep=lambda s: -.012 * max(0, s - .75) * 4,
                turn=turn, azimuth=az, centre=(0, y0, 0), shank=(c, ratio * 1.05, ratio * 1.05 + .15), stations=detail[0], n=detail[1], cap_from=.94)
        hub.revolve([(c * 1.9, -.018), (c * 1.9, .006), (c * 1.6, .012), (c * 1.6, .030), (c * 1.35, .035), (c * 1.02, .036)], F['alloy'], o + d * r, d, detail[2])
        hub.revolve([(c * 1.06, 0), (c * 1.06, .008), (c * 1.0, .010)], F['rubber'], o + d * (r + .034), d, detail[2] - 2)
        tan = Vector((-math.sin(az), 0, -math.cos(az))) * turn
        hub.box(o + d * (r + .018) + tan * -.050 + Y * -.006, (.016, .014, .050), F['steel'], .002, axes=(d, Y, tan))
        if fold:
            hub.revolve([(.012, -.034), (.012, .034), (0, .034)], F['steel'], o + d * (r + .070), Y, 14)
    if not LOD:
        blades.outward()


def pin_fork(p, at, axis, gap, radius=.085, cheek=.045, back=(0, 0, 0), mat='dark_metal'):
    """Two fork cheeks round a pin along `axis`, with the pin, its nuts and washers. back: where the cheeks grow from."""
    at, ax, back = Vector(at), Vector(axis).normalized(), Vector(back)
    reach = back.length
    along = back.normalized()
    up = ax.cross(along)
    n = pick(15, 7, 5)
    for s in (1, -1):
        mid = at + ax * s * (gap / 2 + cheek / 2)
        outline = [along * reach + up * radius * 1.15] + [along * (-radius * math.sin(t)) * 1 + up * radius * math.cos(t) for t in np.linspace(0, math.pi, n)] + [along * reach - up * radius * 1.15]
        a, b = [mid + q + ax * cheek / 2 for q in outline], [mid + q - ax * cheek / 2 for q in outline]
        vol = along.cross(up).dot(ax)
        p.grid([a, b], F[mat], close_v=True, flip=vol < 0)
        lid(p, a, mat, vol < 0), lid(p, b, mat, vol > 0)
        p.turn([(radius * .62, 0), (radius * .62, .010), (radius * .45, .013), (radius * .45, .030), (0, .030)], 'steel', mid + ax * s * cheek / 2, ax * s, 24)
        p.nuts(mid + ax * s * cheek / 2, ax * s, radius * .82, 8, 9 * MM)
    p.turn([(radius * .42, -gap / 2), (radius * .42, gap / 2)], 'steel', at, ax, 24)


# ================================================================ vertical lift: motors on booms, helicopter heads

def lift_motor(p, at, radius=.20, height=.16, stand=.06, mat='nacelle', hung=False):
    """An outrunner on a boom, its rotor plane `stand` above it; `at` is the rotor hub. hung: the motor is over the rotor."""
    at, Y = Vector(at), Vector((0, -1 if hung else 1, 0))
    r, y = radius, -stand
    base = y - height
    if LOD == 2:
        p.turn([(r * .62, base - .10), (r, base), (r, y - .01), (r * .3, y)], 'alloy', at, Y, 30)
        return
    p.turn([(r * .30, base - .10), (r * .62, base - .10), (r * .74, base - .02), (r * .95, base), (r * .95, base + .012), (r * .90, base + .014)], mat, at, Y, 36)
    p.turn([(r * .90, base + .010), (r * .90, base + .026)], 'shade', at, Y, 36)                       # the air gap between stator and can
    p.turn([(r * .88, base + .022), (r * .985, base + .022), (r, base + .030), (r, y - .034), (r * .985, y - .022), (r * .90, y - .006), (r * .80, y), (r * .52, y), (r * .44, y + .012),
            (r * .26, y + .014)], 'alloy', at, Y, 36)
    p.turn([(r * .26, y + .010), (r * .26, -.004), (r * .22, 0), (0, 0)], 'steel', at, Y, 24)
    if LOD == 0:
        for i in range(10):                                         # cooling holes in the top, ribs down the can
            a = 2 * math.pi * i / 10
            d, tan = Vector((math.cos(a), 0, math.sin(a))), Vector((-math.sin(a), 0, math.cos(a)))
            ring = [at + Y * (y + .0012) + d * (r * .665 + r * .105 * math.cos(t)) - tan * r * .10 * math.sin(t) for t in np.linspace(0, 2 * math.pi, 10, endpoint=False)]
            lid(p, ring, 'shade', hung)
        for i in range(18):
            a = 2 * math.pi * (i + .5) / 18
            d, tan = Vector((math.cos(a), 0, math.sin(a))), Vector((-math.sin(a), 0, math.cos(a)))
            p.box(at + d * (r + .001) + Y * ((base + y) / 2), (.006, height * .58, .005), F['alloy'], axes=(d, Y, d.cross(Y)))
        p.nuts(at + Y * (y + .013), Y, r * .36, 6, 8 * MM)


def pylon(p, body, at, top, chord, thick, inside, mat='body', along=.05, across=.07, lean=0.0):
    """A streamlined strut from a boom or a hull (`body`) up to y = top at (x, z) = (at[0], at[2]); inside: y it starts at."""
    rows = []
    for y in np.linspace(inside, top, 9):
        q = [(at[0] + lean * (y - top) + (.40 - u) * chord, y, at[2] + v * chord) for u, v in K.naca(0, .4, thick / chord, pick(13, 6, 4))]
        rows.append(q)
    rows = np.array(rows, float)
    fillet, start = fair(rows, body, along, across, pick(6, 3, 2))
    lay(p, fillet, mat, True), lay(p, follow(rows, start, pick(3, 2, 1)), mat, True)
    cap(p, rows, -1, mat)


def beam(p, at, axes, rows, mat, power=3.0, n=None):
    """A forged arm: rounded sections (distance along, half width, half height) in the frame (along, up, across), closed ends."""
    d, up, side = axes
    t = np.linspace(0, 2 * math.pi, n or pick(20, 10, 6), endpoint=False)
    e = 2 / power
    ring = [(math.copysign(abs(math.cos(k)) ** e, math.cos(k)), math.copysign(abs(math.sin(k)) ** e, math.sin(k))) for k in t]
    net = [[at + d * x + side * w * u + up * h * v for u, v in ring] for x, w, h in rows]
    flip = d.dot(side.cross(up)) > 0
    p.grid(net, F[mat], close_v=True, flip=flip)
    lid(p, net[0], mat, flip), lid(p, net[-1], mat, not flip)


def lug_plate(p, at, axes, x0, x1, half, end, y, thick, mat):
    """A flat plate along `axes[0]` from x0 to a round end at x1: half width at the root, `end` radius at the tip."""
    d, up, side = axes
    outline = [(x0, -half), (x1 - end, -end)] + [(x1 - end + end * math.sin(t), -end * math.cos(t)) for t in np.linspace(0, math.pi, pick(12, 6, 3))[1:-1]] + [(x1 - end, end), (x0, half)]
    low, high = ([at + d * u + side * v + up * (y + s * thick / 2) for u, v in outline] for s in (-1, 1))
    flip = up.dot(d.cross(side)) > 0
    p.grid([low, high], F[mat], close_v=True, flip=flip)
    lid(p, low, mat, flip), lid(p, high, mat, not flip)


def rod_end(p, at, axis, radius=.017, half=.013):
    p.turn([(0, -half - .006), (radius * .55, -half - .006), (radius * .55, -half), (radius, -half * .8), (radius, half * .8), (radius * .55, half), (radius * .55, half + .006), (0, half + .006)], 'steel', at, axis, 14)


def helicopter_head(p, hub, count, kind='articulated', radius=.18, grip=.62, phase=0.0, mast=.075, swash=-.40, turn=1):
    """The turning head of a helicopter rotor about +y at `hub`: mast, hub plate, one grip a blade, pitch links, swashplate.
    kind: 'articulated' (hub plates, elastomeric hinges, lead-lag dampers), 'rigid' (flexbeams, no hinges), 'fixed' (speed
    controlled: grips bolted down, no pitch gear). A blade starts inside the grip, at `grip` from the shaft."""
    o, near = Vector(hub), LOD == 0
    metal = 'titanium' if kind == 'rigid' else 'alloy'
    p.turn([(mast, swash - .22), (mast, -.075), (mast * 1.25, -.060)], 'steel', o, n=32)
    p.turn([(mast * 1.25, -.070), (radius * .60, -.070), (radius * .66, -.062), (radius * .66, .062), (radius * .60, .070), (radius * .50, .074), (radius * .50, .100), (radius * .44, .112), (radius * .20, .120), (0, .121)], metal, o, n=40)
    p.nuts(o + Y * .072, Y, radius * .555, 12, 9 * MM)
    if kind != 'fixed' and LOD < 2:                                 # the swashplate: the ring that stands still under the one that turns
        p.turn([(mast * 1.7, swash - .034), (mast * 2.7, swash - .030), (mast * 2.75, swash - .008), (mast * 1.7, swash - .004), (mast * 1.7, swash - .034)], 'dark_metal', o, n=36)
        p.turn([(mast * 1.12, swash - .012), (mast * 1.12, swash + .034), (mast * 1.4, swash + .038), (mast * 2.5, swash + .026), (mast * 2.55, swash + .002), (mast * 1.6, swash - .002)][::-1], 'alloy', o, n=36)
        p.turn([(mast * 1.02, swash - .10), (mast * 1.45, swash - .09), (mast * 1.55, swash - .03), (mast * 1.2, swash + .02)], 'rubber', o, n=24)
    e = radius + .055                                               # the hinge, or where a flexbeam leaves the plates
    for k in range(count):
        az = phase + 2 * math.pi * k / count
        d, tan = Vector((math.cos(az), 0, -math.sin(az))), Vector((-math.sin(az), 0, -math.cos(az))) * turn
        ax = (d, Y, tan)
        if kind == 'fixed':
            beam(p, o, ax, [(radius * .40, .070, .050), (radius, .058, .042), (grip * .62, .046, .036), (grip * .74, .058, .034), (grip * 1.02, .064, .026)], 'alloy', 4)
        else:
            for s in (1, -1):
                lug_plate(p, o, ax, radius * .35, e + .052, .092, .052, s * .048, .020, metal)
            if kind == 'articulated':                               # an elastomeric bearing between the plates carries the grip
                p.turn([(.036, -.038), (.046, -.032), (.040, -.020), (.047, -.010), (.047, .010), (.040, .020), (.046, .032), (.036, .038)], 'rubber', o + d * e, Y, 24)
                p.turn([(.017, .058), (.026, .058), (.026, .066), (.012, .070), (0, .070)], 'steel', o + d * e, Y, 16)
                p.turn([(.017, .058), (.026, .058), (.026, .066), (.012, .070), (0, .070)], 'steel', o + d * e, -Y, 16)
                beam(p, o, ax, [(e + .036, .040, .026), (e + .075, .036, .030), (grip * .58, .040, .034), (grip * .70, .058, .036), (grip * .78, .062, .036)], 'dark_metal', 3.2)
            else:
                for x in (e - .02, e + .025):
                    for s in (1, -1):
                        p.turn([(.014, .058), (.014, .066), (0, .068)], 'steel', o + d * x + tan * .026, Y * s, 10)
                beam(p, o, ax, [(radius * .5, .050, .037), (e + .02, .046, .034), (e + .10, .042, .013), (grip * .66, .042, .013), (grip * .76, .050, .030)], 'titanium', 4)
                beam(p, o, ax, [(grip * .60, .058, .028), (grip * .66, .066, .038), (grip * .78, .068, .038)], 'dark_metal', 3.2)
        if kind != 'fixed':                                         # two plates take the blade's root
            for s in (1, -1):
                lug_plate(p, o, ax, grip * .72, grip * 1.10, .062, .046, s * .036, .014, 'dark_metal')
        bolts = (grip * .78, grip * .94) if kind == 'fixed' else (grip * .86, grip * 1.02)
        for x in bolts[:1 if LOD else 2]:
            for s in (1, -1):
                p.turn([(.015, .024), (.022, .044), (.022, .050), (.013, .052), (.013, .062), (0, .063)], 'steel', o + d * x, Y * s, 14)
        if not near:
            continue
        if kind == 'articulated':                                   # lead-lag damper from the hub plate to the grip
            a, b = o + d * (radius * .74) + tan * (radius * .74), o + d * (grip * .68) + tan * .105
            beam(p, o + d * (radius * .50) + tan * (radius * .50), ((d + tan).normalized(), Y, (tan - d).normalized()), [(-.03, .036, .030), (radius * .34 + .02, .020, .014)], 'alloy', 4, 14)
            p.block(o + d * (grip * .68) + tan * .076, (.036, .022, .070), 'alloy', .004, axes=ax)
            along = (b - a).normalized()
            p.turn([(.012, 0), (.014, .014), (.030, .020), (.033, .028), (.033, (b - a).length * .56), (.027, (b - a).length * .58), (.013, (b - a).length * .59)], 'dark_metal', a, along, 20)
            p.turn([(.013, (b - a).length * .58), (.013, (b - a).length)], 'steel', a, along, 14)
            rod_end(p, a, Y), rod_end(p, b, Y)
        if kind != 'fixed':                                         # pitch horn, link and the swashplate's lug under it
            horn, foot = o + d * (grip * .62) - tan * .135, o + d * (mast * 2.55 + .035) - tan * .110 + Y * (swash + .012)
            beam(p, o + d * (grip * .62), (-tan, Y, d), [(.030, .030, .022), (.080, .018, .014), (.128, .014, .011)], 'alloy', 3.2, 14)
            out = Vector((foot.x - o.x, 0, foot.z - o.z))
            beam(p, o + Y * (swash + .012), (out.normalized(), Y, Y.cross(out.normalized())), [(mast * 2.2, .030, .012), (out.length, .015, .011)], 'alloy', 3.2, 14)
            v = (horn - foot).normalized()
            p.turn([(.007, .012), (.007, .050), (.012, .056), (.012, (horn - foot).length - .056), (.007, (horn - foot).length - .050), (.007, (horn - foot).length - .012)], 'steel', foot, v, 14)
            rod_end(p, foot, d), rod_end(p, horn, d)


def main_blades(p, tip, count, turn, grip=.62, chord=.060, y0=0.0, phase=0.0, twist=-9.0, collective=11.0, swept=.10, taper=.55, droop=0.0, band=True):
    """The long blades of a helicopter_head: a flat root between the grip's plates, a constant chord (of the tip radius),
    linear twist (degrees, root to tip), and a swept, tapering tip outboard of 1 - swept. droop: tip sag at rest, of the
    radius; a turning rotor cones up, so keep it small."""
    root = grip * .84
    s0, s1 = root / tip, (grip + .55 * (.4 + tip / 6)) / tip          # the flat root, and where the aerofoil is complete
    ends = 1 - swept
    width = lambda s: chord * tip * float(np.interp(s, [s0, s0 + .012, s1, ends, 1 - swept * .4, 1], [.052 / chord / tip * 1.5, .052 / chord / tip * 1.7, 1, 1, (1 + taper) / 2 + .06, taper]))
    pitch = lambda s: (collective + twist * (s - .75)) * float(np.interp(s, [s0, s1], [0, 1]))
    thick = lambda s: float(np.interp(s, [s0, s1, .8, 1], [.040 / (.052 * 1.6), .13, .115, .08]))
    back = lambda s: -.42 * chord * max(0, (s - ends) / swept) ** 1.6 * (swept / .1)
    sag = lambda s: -droop * s * s
    for k in range(count):
        az = phase + 2 * math.pi * k / count
        if LOD:
            leaf(p, 'carbon', 'tip' if band else 'carbon', root, tip, width, pitch, turn, az, y0, camber=.03, half=.0015)
            continue
        K.blade(p, F['carbon'], F['tip' if band else 'carbon'], root, tip, width, pitch, thick, sweep=back, droop=sag, turn=turn, azimuth=az, centre=(0, y0, 0),
                stations=26, n=10, cap_from=.955)
    if LOD:
        return
    p.outward()
    for k in range(count):                                            # the trim tab, bent out of the trailing edge
        az = phase + 2 * math.pi * k / count
        d, tan = Vector((math.cos(az), 0, -math.sin(az))), Vector((-math.sin(az), 0, -math.cos(az))) * turn
        r, c, th = .74 * tip, width(.74), math.radians(pitch(.74))
        fore, up = tan * math.cos(th) + Y * math.sin(th), Y * math.cos(th) - tan * math.sin(th)
        p.box(d * r + Y * (y0 + sag(.74) * tip) - fore * (c * .70 + .006), (.05 * tip, .003, .030), F['carbon'], axes=(d, up, d.cross(up)))


def servos(p, hub, foot, count=3, mast=.075, swash=-.40, spread=.10, phase=0.4):
    """What stands still under a helicopter_head: the servos that lift its swashplate, from the deck at y = foot."""
    o = Vector(hub)
    for k in range(count):
        az = phase + 2 * math.pi * k / count
        d = Vector((math.cos(az), 0, -math.sin(az)))
        a, b = o + d * (mast * 2.7 + spread) + Y * (foot - o.y), o + d * (mast * 2.7 + .018) + Y * (swash - .020)
        v, long = (b - a).normalized(), (b - a).length
        p.turn([(.030, 0), (.034, .010), (.034, long * .56), (.026, long * .60), (.013, long * .61)], 'dark_metal', a, v, 20)
        p.turn([(.013, long * .60), (.013, long)], 'steel', a, v, 14)
        if LOD == 0:
            p.block(a + Y * .012, (.090, .024, .080), 'alloy', .005, axes=(d, Y, d.cross(Y)))
            p.block(b - d * .020, (.050, .016, .030), 'dark_metal', .003, axes=(d, Y, d.cross(Y)))
            rod_end(p, b, d.cross(Y))


# ================================================================ undercarriage

def part_of(p, name, *line):
    """A moving part of the landing gear, a rig group of its own in the near model; from afar the leg is one piece. line: the
    point it turns about or slides from, and a second one that gives the direction (build_nasa_aircraft.py, gear)."""
    return p if LOD else p.surface(name, 'leg', line)


def wheel(p, at, radius=.185, width=.13, axis=(0, 0, 1), rim=.55, disc=True, side=1, caliper=None):
    """A tyre with a rounded, grooved tread on a dished rim; brake disc on the side the leg is on (-side). caliper: the part
    that carries it, when the wheel turns."""
    r, w, at, ax = radius, width / 2, Vector(at), Vector(axis).normalized()
    rr = r * rim
    if LOD == 2:
        return p.turn([(0, -w * .7), (r * .86, -w), (r, -w * .5), (r, w * .5), (r * .86, w), (0, w * .7)], 'tyre', at, ax, 44)
    m = 44
    out = [(rr, -w * .72), (rr + .010, -w * .86), (r * .80, -w), (r * .93, -w * .92), (r * .985, -w * .66)]
    tread = [(r, -w * .45), (r, w * .45)] if LOD else \
        [(r, -w * .46), (r, -w * .30), (r - .006, -w * .28), (r - .006, -w * .22), (r, -w * .20), (r, w * .20), (r - .006, w * .22), (r - .006, w * .28), (r, w * .30), (r, w * .46)]
    p.turn(out + tread + [(q, -v) for q, v in out[::-1]], 'tyre', at, ax, m)
    for s in (1, -1):
        a = ax * s
        p.turn([(rr, w * .72), (rr * .94, w * .70), (rr * .90, w * .30), (rr * .55, w * .22), (rr * .42, w * .55), (0, w * .60)], 'alloy', at, a, 32)
        if LOD == 0:
            p.nuts(at + a * w * .25, a, rr * .72, 6, 8 * MM)
    if disc and LOD == 0:
        a = ax * -side
        p.turn([(.086, w * .60), (.086, w * .60 + .010), (.050, w * .60 + .010)], 'steel', at, a, 36)
        p.turn([(.050, w * .60), (.086, w * .60)], 'steel', at, a, 36)
        (caliper or p).block(at + a * (w * .60 + .005) + X * .070 + Y * .040, (.060, .060, .036), 'dark_metal', .006)


def oleo(p, top, axle, outer=.036, inner=.024, share=.58, scissor=(1, 0, 0), piston=None):
    """A telescopic leg from `top` to `axle`: cylinder, bright piston, gland, torque links on the `scissor` side. piston: the
    part that slides; the two links are then parts of their own, each from its pin to the knee."""
    a, b = Vector(top), Vector(axle)
    d, long = (b - a).normalized(), (b - a).length
    if LOD == 2:
        return p.rod(a, b, outer * .9, 'body')
    p.turn([(outer * .9, 0), (outer, .010), (outer, long * share - .030), (outer * 1.16, long * share - .026), (outer * 1.16, long * share), (inner * 1.1, long * share)], 'body', a, d, 28)
    piston = piston or p
    piston.turn([(inner, long * share), (inner, long)], 'steel', a, d, 24)
    if LOD:
        return
    s = Vector(scissor).normalized()
    s = (s - d * s.dot(d)).normalized()
    side = d.cross(s)
    up, low = a + d * (long * share - .013) + s * outer, a + d * (long - .030) + s * inner
    knee = (up + low) / 2 + s * .085
    links = [p, p] if piston is p else [part_of(p, 'noseupper', up, knee), part_of(p, 'noselower', low, knee)]
    for link, q, m in zip(links, (up, knee), (knee, low)):
        v = (m - q).normalized()
        w = side.cross(v)
        link.block((q + m) / 2, ((m - q).length + .012, .012, .040), 'alloy', .003, axes=(v, w, side))
    for link, q in zip((links[0], links[0], piston), (up, knee, low)):
        link.turn([(.010, -.028), (.010, .028), (0, .028)], 'steel', q, side, 12)
        link.turn([(.010, .028), (0, .028)], 'steel', q, -side, 12)


def nose_leg(p, body, x, z, ground, axle, radius=.185, width=.12, rake=.10, stub=.06, pair=False, hidden=None):
    """Steerable nose gear: leg out of a well in the belly, steering collar, fork and wheel. axle: x of the axle. hidden: (x, y) of
    the leg's top in the hull where the belly comes down to the fork: near, nothing of the leg shows but the end of its piston."""
    at = Vector((axle, ground + radius, z))
    low = at + Vector((rake * .45, radius + .045, 0))
    q = np.array((x, ground + .9, z), float)
    a, b = ground + .2, ground + 1.6
    for _ in range(40):
        m = (a + b) / 2
        a, b = (m, b) if body.height(np.array((x, m, z))) > 0 else (a, m)
    top = Vector((x, a + stub, z))
    if hidden and LOD == 0:
        top = Vector((*hidden, z))
    fork = part_of(p, 'nosefork', low, top)
    if hidden and LOD == 0:
        fork.rod(low, low.lerp(top, .5), .023, 'steel', 24)
    else:
        oleo(p, top, low, .034, .023, .60, (1, 0, 0), fork)
    d = (low - top).normalized()
    if LOD == 2:
        return wheel(p, at, radius, width, disc=False)
    if not hidden or LOD:
        p.turn([(.044, .10), (.050, .104), (.050, .150), (.044, .154)], 'alloy', top, d, 28)
    arms = (1, -1)
    fork.block(low, (.070, .050, width + .060), 'alloy', .010)
    for s in arms:
        w = s * (width / 2 + .022)
        rows = [(low + Vector((0, 0, w)), .030, .016), (low.lerp(at, .55) + Vector((.004, 0, w)), .026, .013), (at + Vector((0, 0, w)), .026, .012)]
        ring = lambda c, a_, b_: [c + X * a_ * math.cos(t) + Z * b_ * math.sin(t) for t in np.linspace(0, 2 * math.pi, 12, endpoint=False)]
        fork.grid([ring(*r) for r in rows], F['body'], close_v=True, flip=True)
        fork.turn([(.032, -.012), (.032, .012), (.020, .016), (.020, .024), (0, .026)], 'alloy', at + Vector((0, 0, w)), Vector((0, 0, s)), 20)
        fork.turn([(.032, .012), (0, .012)], 'alloy', at + Vector((0, 0, w)), Vector((0, 0, -s)), 20)
    fork.turn([(.013, -width / 2 - .03), (.013, width / 2 + .03)], 'steel', at, Z, 12)
    wheel(part_of(p, 'nosewheel', at - Z * .05, at + Z * .05), at, radius, width, disc=False)
    if LOD == 0:                                                    # the well's edge and the two small doors that stay open
        q, n = Vector((x, a, z)), Vector(body.onto(np.array((x, a, z)))[1])
        for s in (1, -1):
            mid = q + Vector((-.02, -.055, s * .115))
            p.block(mid, (.34, .125, .008), 'belly', .003, axes=(X, Vector((0, 1, s * -.10)).normalized(), Vector((0, s * .10, 1)).normalized()))
        ring = [q + X * (.20 * math.copysign(abs(math.cos(t)) ** .5, math.cos(t))) + Z * (.105 * math.copysign(abs(math.sin(t)) ** .5, math.sin(t))) for t in np.linspace(0, 2 * math.pi, 28, endpoint=False)]
        hole = [Vector(body.onto(np.array(v))[0]) + Vector(body.onto(np.array(v))[1]) * .0012 for v in ring]
        lid(p, hole, 'shade', False)


def trailing_leg(p, body, root, knee, axle, radius=.185, width=.13, chord=(.24, .11), thick=(.070, .046), ground=0.0, fillet=(.05, .06)):
    """Main gear: a faired leg out of the hull at `root` down to a knuckle at `knee`, a trailing arm to the wheel's axle
    and a shock strut between them. Starboard, z from the middle; `body` must stand with its middle at z = 0."""
    a, b, c = Vector(root), Vector(knee), Vector(axle)
    d = (b - a).normalized()
    fore = (X - d * d.x).normalized()
    side = fore.cross(d)
    n = pick(13, 6, 4)
    rows = []
    for t in np.linspace(0, 1, 11):
        q = a.lerp(b, t) + Vector((0, 0, .05 * math.sin(t * math.pi)))
        ch, th = chord[0] + (chord[1] - chord[0]) * t, thick[0] + (thick[1] - thick[0]) * t
        rows.append([q + fore * ((.42 - u) * ch) + side * (v * ch) for u, v in K.naca(0, .4, th / ch, n)])
    rows = np.array([[list(q) for q in r] for r in rows], float)
    low, start = fair(rows, body, *fillet, pick(6, 3, 2))
    flip = side.dot(fore.cross(d)) > 0
    lay(p, low, 'body', flip), lay(p, follow(rows, start, pick(6, 3, 1)), 'body', flip)
    cap(p, rows, -1, 'body')
    if LOD == 2:
        return wheel(p, c, radius, width)
    inner = c.z - width / 2 - .045                                  # the arm runs inboard of the wheel
    swing, spin = part_of(p, 'mainarm', b - Z * .05, b + Z * .05), part_of(p, 'mainwheel', c - Z * .05, c + Z * .05)
    p.turn([(.040, -.050), (.040, .050), (.024, .056), (0, .056)], 'alloy', b, Z, 28)
    p.turn([(.040, .050), (.024, .056), (0, .056)], 'alloy', b, -Z, 28)
    hub = Vector((c.x, c.y, inner))
    arm = (hub - b).normalized()
    up = arm.cross(Z).normalized()
    if up.y < 0:
        up = -up
    rows = [[b.lerp(hub, t) + up * h * math.cos(k) + Z * w * math.sin(k) for k in np.linspace(0, 2 * math.pi, pick(14, 8, 6), endpoint=False)]
            for t, h, w in ((0, .036, .026), (.35, .040, .024), (1, .032, .022))]
    swing.grid(rows, F['alloy'], close_v=True, flip=arm.dot(up.cross(Z)) > 0)
    swing.turn([(.038, -.026), (.038, .026), (.020, .030), (.020, inner * 0 + (c.z - inner) + width / 2 - .01)], 'alloy', hub, Z, 24)
    swing.turn([(.038, .026), (0, .030)], 'alloy', hub, -Z, 24)
    if LOD < 2:
        s0, s1 = a.lerp(b, .42) + fore * -.030 + Vector((0, 0, .035)), b.lerp(hub, .62) + up * .040
        e = (s1 - s0).normalized()
        long = (s1 - s0).length
        p.turn([(.026, 0), (.026, long * .56), (.021, long * .57)], 'dark_metal', s0, e, 20)
        part_of(p, 'mainrod', s1, s0).turn([(.013, long * .55), (.013, long)], 'steel', s0, e, 14)
        for g, q in ((p, s0), (swing, s1)):
            g.turn([(.020, -.020), (.020, .020), (0, .020)], 'alloy', q, Z, 16)
            g.turn([(.020, .020), (0, .020)], 'alloy', q, -Z, 16)
    if LOD == 0:                                                    # brake line
        line = K.spline([a.lerp(b, .5) - fore * .03, b + Vector((-.05, .02, .03)), b.lerp(hub, .6) + up * .05 + Z * .01, hub + up * .05], 5)
        p.tube(line[:6], .0055, F['rubber'], 8), swing.tube(line[5:], .0055, F['rubber'], 8)
    wheel(spin, c, radius, width, disc=True, side=1, caliper=swing)


def skid_gear(p, side, body, x0, x1, z, legs, ground=0.0, radius=.045, toe=.42):
    """Starboard half of a skid undercarriage: a tube with its turned-up toe, wear shoes, and a bowed leg out of the hull at
    every x in `legs`; the body must stand with its middle at z = 0."""
    y = ground + radius + .004
    line = [Vector((x0, y, z)), Vector(((x0 + x1) / 2, y, z)), Vector((x1, y, z))]
    bend = [Vector((x1 + toe * a, y + toe * b, z - .02 * b)) for a, b in ((.35, .02), (.62, .12), (.84, .32), (.98, .62))]
    path = line + K.spline([line[-1]] + bend, pick(5, 3, 1))[1:]
    p.tube(path, radius, F['nacelle'], seg(20))
    if LOD == 0:
        for a, b in ((x0 + .10, x0 + .9), (x1 - .9, x1 - .05)):
            p.block(((a + b) / 2, ground + .006, z), (b - a, .010, radius * 1.3), 'steel', .003)
    for x in legs:
        a, b = 0., 2.
        for _ in range(40):
            m = (a + b) / 2
            h = body.height(np.array((x, float(body.axis(x)) - (.30 + .0) * m * 1.2, m)))
            a, b = (m, b) if h < 0 else (a, m)
        top = Vector((x, float(body.axis(x)) - .36 * a, a - .05))
        mid = Vector((x, top.y - (top.y - y) * .34, a + (z - a) * .55))
        leg = K.spline([top, mid, Vector((x, y + (top.y - y) * .30, z - (z - a) * .10)), Vector((x, y + radius * .8, z))], pick(7, 3, 2))
        rows, n = [], pick(14, 8, 6)
        for i, q in enumerate(leg):
            t = (leg[min(i + 1, len(leg) - 1)] - leg[max(i - 1, 0)]).normalized()
            s = X.cross(t).normalized()
            rows.append([q + X * .062 * math.cos(k) + s * .026 * math.sin(k) for k in np.linspace(0, 2 * math.pi, n, endpoint=False)])
        p.grid(rows, F['nacelle'], close_v=True, flip=False)
        if LOD == 0:
            p.turn([(radius, -.07), (radius + .010, -.066), (radius + .010, .066), (radius, .07)], 'alloy', (x, y, z), X, 28)
            p.nuts((x, y + radius + .008, z), Y, .045, 4, 9 * MM, phase=math.pi / 4)


# ================================================================ small fittings

def stud(p, q, n, size=5.5 * MM):
    if LOD == 0:
        p.revolve([(size, 0), (size * .9, size * .16), (0, size * .16)], F['steel'], q, n, 6)


def flush_light(p, q, n, along, colour, length=.090, wide=.035, high=.016):
    """A position light: a clear teardrop in a thin bezel, sunk into the skin; the lens is `colour`."""
    ahead = (along - n * n.dot(along)).normalized()
    cross = ahead.cross(n)
    rows = []
    for t in np.linspace(0, 1, pick(13, 7, 4)):
        w = max(math.sqrt(max(0, 1 - (2 * t - 1) ** 2)), .02)
        rows.append([q + ahead * (length * (.5 - t)) + cross * (wide / 2 * w * math.cos(a)) + n * (high * w * math.sin(a) - .004)
                     for a in np.linspace(0, math.pi, pick(11, 6, 4))])
    flip = cross.cross(n).dot(ahead) < 0
    p.grid(rows, F[colour], flip=flip)


def bezel(p, q, n, along, length=.090, wide=.035):
    if LOD:
        return
    ahead = (along - n * n.dot(along)).normalized()
    cross = ahead.cross(n)
    ring = lambda k, h: [q + ahead * (length / 2 + k) * math.cos(a) + cross * (wide / 2 + k) * math.sin(a) + n * h for a in np.linspace(0, 2 * math.pi, 28, endpoint=False)]
    p.grid([ring(-.002, .003), ring(.004, .003), ring(.007, -.002)], F['alloy'], close_v=True, flip=True)


def beacon(p, q, n, colour=RED, radius=.036):
    r = radius
    p.revolve([(r, -.006), (r, .016), (r * .86, .034), (r * .5, .046), (0, .049)], F[colour], q, n, seg(28))


def beacon_base(p, q, n, radius=.036):
    r = radius
    p.revolve([(r * 1.35, -.006), (r * 1.35, .004), (r * 1.05, .008), (r * .9, .008)], F['alloy'], q, n, seg(28))


def antenna(p, q, n, high=.13, chord=.12, mat='body', sweep=.45):
    """A blade antenna."""
    if LOD:
        return
    fwd = (X - n * n.x).normalized()
    side = fwd.cross(n)
    rows = []
    for t, c, w in ((-.06, 1.05, 1), (.35, .82, .9), (.80, .58, .7), (.96, .46, .45), (1, .34, .2)):
        rows.append([q + n * high * t + fwd * ((.35 - u) * chord * c - sweep * high * t) + side * v * chord * c * w for u, v in K.naca(0, .4, .13, 8)])
    p.grid(rows, F[mat], close_v=True, flip=side.cross(fwd).dot(n) > 0)
    f = p.bm.faces.new([p.bm.verts.new(K.g2b(v)) for v in rows[-1]])
    f.material_index = p.slot(F[mat])


def probe(p, q, n):
    """A pitot head on its mast."""
    if LOD:
        return
    p.revolve([(.020, -.002), (.020, .003), (.012, .005), (0, .005)], F['alloy'], q, n, 18)
    e = q + n * .070
    p.tube([q, q + n * .045, e, e + X * .04, e + X * .13], [.0085, .007, .0065, .006, .0045], F['alloy'], 12)


def static_port(p, q, n):
    if LOD:
        return
    p.revolve([(.024, 0), (.024, .0010), (0, .0010)], F['alloy'], q, n, 20)
    u, v, _ = K.frame(n)
    for a in range(4):
        p.revolve([(.0028, .0013), (0, .0013)], F['shade'], q + (u * math.cos(a * math.pi / 2) + v * math.sin(a * math.pi / 2)) * .011, n, 8)


def door_handle(p, q, n):
    """A flush handle: a dished plate with the paddle in it."""
    if LOD:
        return
    u = (X - n * n.x).normalized()
    v = n.cross(u)
    p.box(q, (.150, .052, .0020), F['dark_metal'], .0009, axes=(u, v, n), seg=1)
    p.box(q + u * .010 + n * .004, (.108, .026, .0080), F['steel'], .003, axes=(u, v, n))
    p.revolve([(.0085, 0), (.0085, .0030), (0, .0030)], F['steel'], q - u * .058, n, 16)


def wiper(p, fus, x0, z0, x1, z1):
    """A parked windscreen wiper from its spindle (x0, z0) to the end of its arm (x1, z1) on the glass."""
    if LOD:
        return
    q, n = fus.top(x0, z0)
    p.revolve([(.015, -.006), (.015, .012), (.010, .017), (0, .017)], F['nacelle'], q, n, 18)
    e, m = fus.top(x1, z1)
    p.tube([q + n * .012, (q + e) / 2 + n * .034, e + m * .014], [.0065, .0055, .0042], F['nacelle'], 8)
    line = [fus.top(x1 + (x0 - x1) * t, z1 + (z0 - z1) * t * .3 + .02 * (t - .3)) for t in np.linspace(-.38, .62, 9)]
    p.tube([a + b * .0050 for a, b in line], .0034, F['rubber'], 6)
    p.tube([a + b * .0105 for a, b in line[1:-1]], .0036, F['steel'], 6)


def louvres(p, fus, x0, x1, y0, y1, count=5, mat='body'):
    """Blades across a grille on the flank."""
    if LOD:
        return
    for k in range(count):
        y = y0 + (y1 - y0) * (k + .5) / count
        pitch, rows = (y1 - y0) / count, []
        for x in np.linspace(x0, x1, 7):
            c, n = fus.side(x, y)
            down = (n * n.y - Y).normalized()
            rows.append([c - n * .001 + down * .004, c - n * .001 - down * .001, c - n * .030 - down * pitch * .85, c - n * .030 - down * pitch * .68])
        p.grid(rows, F[mat], close_v=True, flip=False)


def step(p, fus, x, y, length=.30, out=.16, mat='alloy'):
    """A fixed boarding step on two brackets under the door sill."""
    if LOD == 2:
        return
    q, n = fus.side(x, y)
    n = Vector((0, 0, 1))
    c = q + n * (out - .06)
    p.block(c, (length, .014, .115), mat, .004)
    if LOD:
        return
    for k in range(6):
        p.box(c + Vector((0, .009, -.045 + k * .018)), (length - .03, .004, .006), F['rubber'], .001)
    for s in (1, -1):
        a = q + X * s * length * .33
        p.block((a + c + X * s * length * .33) / 2 + Y * -.012, (.016, .022, out - .02), mat, .003)
        p.revolve([(.034, -.012), (.034, .004), (.026, .008), (0, .008)], F['body'], a, fus.side(x + s * length * .33, y)[1], 18)


def tie_down(p, q, n):
    if LOD:
        return
    p.revolve([(.026, -.002), (.026, .003), (.019, .007), (0, .007)], F['alloy'], q, n, 20)
    u, _, _ = K.frame(n)
    p.tube([q + n * .012 + u * math.cos(a) * .016 + n * math.sin(a) * .016 for a in np.linspace(0, 2 * math.pi, 15)], .0038, F['steel'], 8, cap=False)


def landing_light(p, q, n, radius=.055):
    r = radius
    p.revolve([(r, -.004), (r, .002), (r * .94, .0034), (r * .84, .0034), (r * .81, -.003)], F['alloy'], q, n, seg(36))
    p.revolve([(r * .81, -.003), (r * .5, .0012), (0, .0024)], F['lens'], q, n, seg(36))


# ================================================================ cabin

def floor(p, fus, y, aft, front, deep=.040, rails=(), carpet='carpet', drop=.030):
    """The cabin floor to the side walls, with seat rails at |z| in `rails`; z from the middle."""
    rows = []
    for x in np.linspace(front, aft, 19):
        w = max(fus.side(x, y)[0].z - deep, .05)
        rows.append([Vector((x, y, w)), Vector((x, y, w / 3)), Vector((x, y, -w / 3)), Vector((x, y, -w))])
    p.grid(rows, F[carpet], flip=True)
    for z in rails:
        for s in (1, -1):
            for dz in (-.012, .012):
                p.block(((front + aft) / 2 - .25, y + .004, s * z + dz), (abs(front - aft) - .85, .008, .008), 'cabin_metal', 0)


def bulkhead(p, fus, x, y0, deep=.040, mat='lining', way=1):
    """A wall across the cabin at x, facing `way` along x (0: both), from the floor to the roof."""
    n = 41
    axis_y = float(fus.hull.axis(x))
    ring = []
    for a in np.linspace(-math.pi / 2, math.pi / 2, n):
        d = np.array((0., math.sin(a), math.cos(a)))
        lo, hi = 0., 2.
        for _ in range(36):
            m = (lo + hi) / 2
            lo, hi = (m, hi) if fus.hull.height(np.array((x, axis_y, fus.middle)) + d * m) < -deep else (lo, m)
        ring.append((axis_y + d[1] * lo, d[2] * lo))
    ring = [(max(v, y0), w if v > y0 else np.interp(y0, [r[0] for r in ring], [r[1] for r in ring])) for v, w in ring]
    rows = [[Vector((x, v, w * t)) for t in np.linspace(1, -1, 5)] for v, w in ring]
    for w in (way,) if way else (1, -1):
        p.grid([[q + X * .004 * w * (not way) for q in r] for r in rows], F[mat], flip=w > 0)


def pilot_stations(p, nav, floor_y, stick, throttle, wall, seat_front):
    """What the shared panel does not bring for a pilot on the left of two: a console down the middle under the panel that
    carries the side-stick, and a ledge on the wall with the thrust lever. nav: the NAV display; stick, throttle: the
    anchors of the two (z from the middle); wall: |z| of the side wall there; seat_front: x where the seats end."""
    n = Vector(nav)
    top = stick[1] - .010
    x0, x1 = stick[0] - .085, n.x - .010
    # the console: slim between the seats, wide under the panel
    rows = []
    for x, w, h in ((x0, .040, top - .055), (x0 + .012, .049, top - .008), (x0 + .05, .052, top), (seat_front + .02, .054, top), (seat_front + .16, .090, top + .012),
                    (x1 - .09, .098, top + .040), (x1, .098, top + .115)):
        r = .012
        side = [(w, floor_y - .02), (w, h - r), (w - r * .3, h - r * .3), (w - r, h)]
        rows.append([Vector((x, y, z)) for z, y in side] + [Vector((x, y, -z)) for z, y in side[::-1]])
    p.grid(rows, F['ledge'], flip=False)
    f = p.bm.faces.new([p.bm.verts.new(K.g2b(q)) for q in rows[0]])
    f.material_index = p.slot(F['ledge'])
    p.block((stick[0], top + .003, stick[2]), (.110, .012, .086), 'dark_metal', .004)
    for k in range(3):                                              # a tray, two covered switches, a cable port
        p.block((seat_front + .10 + .055 * k, top + .010 + .004 * k, 0), (.040, .010, .060), 'dark_metal', .003)
    p.block((x0 + .055, top + .004, .0), (.050, .010, .060), 'rubber', .004)
    # the ledge at the wall
    inner, outer = throttle[2] + .062, -wall - .01
    a, b = throttle[0] - .24, throttle[0] + .15
    y = throttle[1] - .010
    rows = []
    for x, s in ((a, .55), (a + .02, .9), (a + .05, 1), (b - .05, 1), (b - .02, .9), (b, .55)):
        e = outer + (inner - outer) * s
        rows.append([Vector((x, y - .115 * s, outer)), Vector((x, y - .110 * s, outer + (e - outer) * .55)), Vector((x, y - .030, e - .004)), Vector((x, y - .010, e)),
                     Vector((x, y, e - .010)), Vector((x, y, outer))])
    p.grid(rows, F['ledge'], flip=False)
    p.block(((a + throttle[0] - .06) / 2, y + .008, (inner + outer) / 2 + .01), (throttle[0] - .06 - a - .03, .022, abs(inner - outer) * .62), 'leather', .009)
    p.block((throttle[0] + .012, y + .003, throttle[2]), (.115, .010, .092), 'dark_metal', .004)


def coaming(p, fus, nav, deck, foot, deep=.030, ahead=.060, mat='carpet'):
    """What closes the cabin in front: a matt deck under the windscreen from wall to wall, `deck`(x) high, out to the nose,
    and the plate that carries the panel, from the deck down to y = foot. nav: the NAV display. Returns the x the deck starts
    at and the x it runs out into the nose, for lining(deck=, front=)."""
    def half(x, y):
        a, lo, hi = float(fus.hull.axis(x)), 0., 2.
        if fus.hull.height(np.array((x, y, fus.middle))) > -deep:
            return 0.
        for _ in range(36):
            m = (lo + hi) / 2
            lo, hi = (m, hi) if fus.hull.height(np.array((x, y, fus.middle + m))) < -deep else (lo, m)
        return lo
    x0, lo, hi = nav[0] + ahead, nav[0] + ahead, nav[0] + 2.0
    for _ in range(36):
        m = (lo + hi) / 2
        lo, hi = (m, hi) if half(m, float(deck(m))) > .02 else (lo, m)
    rows = []
    for x in x0 + (lo - x0) * np.sin(np.linspace(0, math.pi / 2, 9)):
        w, y = half(x, float(deck(x))), float(deck(x))
        rows.append([Vector((x, y - .014 * (abs(t) > .99), w * t)) for t in (1, .96, .5, -.5, -.96, -1)])
    p.grid(rows, F[mat], flip=False)
    wall = []
    for y in np.linspace(float(deck(x0)), foot, 7):
        w = half(x0, y)
        wall.append([Vector((x0, y, w * t)) for t in np.linspace(1, -1, 5)])
    p.grid(wall, F[mat], flip=True)
    return x0, lo


def cabin_lights(p, fus, x0, x1, angle=62, deep=.052):
    """Two light lines along the roof."""
    rows = []
    for x in np.linspace(x1, x0, 9):
        a = math.radians(angle)
        d = np.array((0., math.sin(a), math.cos(a)))
        lo, hi = 0., 2.
        for _ in range(30):
            m = (lo + hi) / 2
            lo, hi = (m, hi) if fus.hull.height(np.array((x, float(fus.hull.axis(x)), fus.middle)) + d * m) < -deep else (lo, m)
        c = Vector((x, float(fus.hull.axis(x)) + d[1] * lo, d[2] * lo))
        t = Vector((0, -math.cos(a), math.sin(a)))
        rows.append([c + t * .012, c - t * .012])
    p.grid(rows, F['cabin_light'], flip=True)


# ================================================================ occlusion and export

def shade_vertices(objects, reach=.30, rays=64, low=.50):
    """Ambient occlusion into a colour per corner: cast rays, no renderer, the same numbers every time. What stands in
    another rig group is not in the way (it moves, or is drawn at several places), but a control surface is shaded in the
    wing it is let into, at rest."""
    k = np.arange(rays) + .5
    z = np.sqrt(1 - k / rays)
    a = math.pi * (1 + math.sqrt(5)) * k
    dirs = np.stack([np.sqrt(1 - z * z) * np.cos(a), np.sqrt(1 - z * z) * np.sin(a), z], 1)
    groups = {}
    for o in objects:
        group = o.name.split('__')[0]
        if o.data is not None:
            groups.setdefault(HOST.get(group, group), []).append(o)
    for members in groups.values():
        V, T = [], []
        for o in members:
            clear_ = {i for i, m in enumerate(o.data.materials) if m.name in (GLASS, RED, GREEN, WHITE)}
            base = len(V)
            V += [v.co.copy() for v in o.data.vertices]
            T += [tuple(base + i for i in q.vertices) for q in o.data.polygons if q.material_index not in clear_]
        tree = BVHTree.FromPolygons(V, T, epsilon=0) if T else None
        for o in members:
            me = o.data
            corner = np.empty(len(me.loops) * 3, 'f')
            me.corner_normals.foreach_get('vector', corner)
            loops = np.empty(len(me.loops), 'i')
            me.loops.foreach_get('vertex_index', loops)
            P, corner = np.array([v.co for v in me.vertices]), corner.reshape(-1, 3)
            keys, back = np.unique(np.column_stack([loops, np.round(corner * 20).astype(int)]), axis=0, return_inverse=True)
            back = back.reshape(-1)
            N = np.zeros((len(keys), 3))
            np.add.at(N, back, corner)
            N, shade = unit(N), np.ones(len(keys))
            for i, (vi, nn) in enumerate(zip(keys[:, 0], N)):
                if tree is None:
                    break
                t = unit(np.cross(nn, (1, 0, 0) if abs(nn[0]) < .7 else (0, 0, 1)))
                at, hit = Vector(P[vi] + nn * .0015), 0.
                for q in dirs @ np.stack([t, np.cross(nn, t), nn]):
                    h = tree.ray_cast(at, Vector(q), reach)
                    if h[0] is not None:
                        hit += (1 - h[3] / reach) ** .7
                shade[i] = low + (1 - low) * (1 - hit / rays) ** 1.1
            layer = me.color_attributes.new('Color', 'BYTE_COLOR', 'CORNER')
            me.color_attributes.active_color = layer
            rgba = np.ones((len(me.loops), 4), 'f')
            rgba[:, :3] = shade[back][:, None]
            layer.data.foreach_set('color', rgba.ravel())


def audit():
    """Name every piece of surface that encloses a negative volume about its own middle: drawn inside out (a lining is meant to)."""
    for ob in OBJECTS:
        if ob.data is None:
            continue
        bm = bmesh.new()
        bm.from_mesh(ob.data)
        bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=1e-6)
        seen, bad = set(), {}
        for f in bm.faces:
            if f.index in seen:
                continue
            seen.add(f.index)
            island, stack = [], [f]
            while stack:
                g = stack.pop()
                island.append(g)
                for e in g.edges:
                    for h in e.link_faces:
                        if h.index not in seen:
                            seen.add(h.index), stack.append(h)
            mid = sum((v.co for g in island for v in g.verts), Vector()) / sum(len(g.verts) for g in island)
            vol = sum((g.calc_center_median() - mid).dot(g.normal) * g.calc_area() for g in island) / 3
            area = sum(g.calc_area() for g in island)
            if vol < -1e-5 * area:
                key = ob.data.materials[island[0].material_index].name
                n, a, at = bad.get(key, (0, 0, []))
                bad[key] = (n + 1, a + area, at + [tuple(round(v, 3) for v in (mid.x, mid.z, -mid.y))] * (n < 4))
        if bad:
            print('AUDIT', ob.name, bad)
        bm.free()


def run(asset, out, *flags):
    from refine_nasa_airframes import LIVERIES
    spec = importlib.import_module('nasa_specs.' + asset)
    start(LIVERIES[asset], 1 if 'far' in flags else 2 if 'compact' in flags else 0)
    spec.model(sys.modules[__name__])
    if 'audit' in flags:
        audit()
    count = K.triangles()
    print('TRIANGLES', sum(count.values()), {k: v for k, v in sorted(count.items())})
    if 'quick' not in flags:
        shade_vertices(OBJECTS, rays=pick(64, 24, 16))
    K.export(out)


if __name__ == '__main__':
    sys.modules['nasa_family'] = sys.modules['__main__']
    run(*sys.argv[sys.argv.index('--') + 1:])
