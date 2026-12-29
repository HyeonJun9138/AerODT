"""Modelling helpers for the deck facilities, on top of aero_kit: every piece finds its patch of the facility atlas.

Coordinates are glTF metres (x right, y up, z back), standing on the deck at y = 0. A finish is a name of
facility_atlas.MATERIALS; its texture coordinates are laid out here, piece by piece, so nothing repeats beyond its
patch and grain runs along the length of whatever it is on.
"""
import math
import os
import random
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import bmesh  # noqa: E402
import bpy  # noqa: E402
from mathutils import Vector  # noqa: E402

import aero_kit as ak  # noqa: E402
import facility_atlas as atlas  # noqa: E402

X, Y, Z = Vector((1, 0, 0)), Vector((0, 1, 0)), Vector((0, 0, 1))


def b2g(v):
    return Vector((v.x, v.z, -v.y))


class Face:
    """A flat face to build on: `right` and `up` lie in it, `out` leaves it, seen by somebody looking at it."""

    def __init__(self, origin, out, up=Y):
        self.o, self.n, self.u = Vector(origin), Vector(out).normalized(), Vector(up).normalized()
        self.r = self.u.cross(self.n)

    def at(self, s, t, k=0.0):
        return self.o + self.r * s + self.u * t + self.n * k


class Kit(ak.Part):
    def __init__(self, name, asset):
        super().__init__(name)
        self.asset = asset
        self.regions = atlas.ATLAS[asset][2] if asset else {}
        self.size = atlas.ATLAS[asset][:2] if asset else (1, 1)
        self.random = random.Random(name)
        self.done = 0
        self.kept = {}

    # ------------------------------------------------------------------ finishes

    def m(self, name):
        if not isinstance(name, str):
            return name
        if name not in self.kept:
            region, tint, finish = atlas.finish_of(name)
            self.kept[name] = ak.material(name, tint, .1 if finish == 'anodized' else 0, .45, alpha=.2 if finish == 'glass' else 1,
                                          emit=tint if finish in ('signal', 'screen') else None)
        return self.kept[name]

    def patch(self, region, u, v):
        """Blender texture coordinate of a point (0..1 right, 0..1 up) of a region, kept off its neighbours."""
        x, y, w, h = self.regions[region][:4]
        edge = 1.5 if region in atlas.ART else 2.0
        px, py = x + edge + u * (w - 2 * edge), y + edge + (1 - v) * (h - 2 * edge)
        return px / self.size[0], 1 - py / self.size[1]

    def lay(self, grain=None, share=False):
        """Texture coordinates for the faces made since the last call, as one piece.

        `share`: a face whose corners were laid by a larger neighbour takes theirs, so a chamfer or the side of a rod
        adds no vertices of its own."""
        self.bm.faces.ensure_lookup_table()
        faces = self.bm.faces[self.done:]
        self.done = len(self.bm.faces)
        if not faces or not self.asset:
            return
        self.bm.normal_update()
        points = [b2g(v.co) for f in faces for v in f.verts]
        low = [min(p[i] for p in points) for i in range(3)]
        span = [max(1e-6, max(p[i] for p in points) - low[i]) for i in range(3)]
        along = 'xyz'.index(grain) if grain else span.index(max(span))
        shift, known = [self.random.random(), self.random.random()], {}
        if share:
            faces = sorted(faces, key=lambda f: -round(f.calc_area(), 7))
        for f in faces:
            region = atlas.finish_of(self.mats[f.material_index].name)[0]
            if region is None or region in atlas.ART:
                continue
            if share and all((v, region) in known for v in f.verts):
                for loop in f.loops:
                    loop[self.uv].uv = known[loop.vert, region]
                continue
            metres = self.regions[region][4]
            n = b2g(f.normal)
            across = max(range(3), key=lambda i: abs(n[i]))
            axes = [i for i in range(3) if i != across]
            v_axis = along if along in axes else (1 if 1 in axes else axes[1])
            u_axis = next(i for i in axes if i != v_axis)
            for loop in f.loops:
                p, uv = b2g(loop.vert.co), []
                for axis, move in ((u_axis, shift[0]), (v_axis, shift[1])):
                    scale = 1 / max(metres, span[axis])
                    uv.append((p[axis] - low[axis]) * scale + move * (1 - span[axis] * scale))
                loop[self.uv].uv = known[loop.vert, region] = self.patch(region, *uv)

    # ------------------------------------------------------------------ pieces

    def b(self, mat, x, y, z, bevel=0.0, grain=None, seg=1):
        """A box between two values on each axis."""
        size = [abs(r[1] - r[0]) for r in (x, y, z)]
        self.box([(r[0] + r[1]) / 2 for r in (x, y, z)], size, self.m(mat), bevel, seg=seg)
        self.lay(grain, bool(bevel))

    def on(self, face, mat, s, t, k, bevel=0.0, grain=None, tilt=0.0):
        """A box on a face: s to the right, t up, k out of it. `tilt` turns it about its long (s) axis, degrees."""
        r, u, n = face.r, face.u, face.n
        if tilt:
            c, q = math.cos(math.radians(tilt)), math.sin(math.radians(tilt))
            u, n = u * c + n * q, n * c - u * q
        self.box(face.at((s[0] + s[1]) / 2, (t[0] + t[1]) / 2, (k[0] + k[1]) / 2),
                 (abs(s[1] - s[0]), abs(t[1] - t[0]), abs(k[1] - k[0])), self.m(mat), bevel, axes=(r, u, n), seg=1)
        self.lay(grain, bool(bevel))

    def quad(self, mat, points, uv=None):
        """One face, anticlockwise from outside; `uv` in 0..1 of its region."""
        slot, region = self.slot(self.m(mat)), atlas.finish_of(mat)[0]
        f = self.bm.faces.new([self.bm.verts.new(ak.g2b(p)) for p in points])
        f.material_index, f.smooth = slot, True
        if uv and region and self.asset:
            for loop, (u, v) in zip(f.loops, uv):
                loop[self.uv].uv = self.patch(region, u, v)
            self.bm.faces.ensure_lookup_table()
            self.done = len(self.bm.faces)
        else:
            self.lay()

    def art(self, region, face, s, t, k):
        """A sign or a display on a face, upright and readable from in front of it."""
        self.quad('art:' + region, [face.at(s[0], t[0], k), face.at(s[1], t[0], k), face.at(s[1], t[1], k), face.at(s[0], t[1], k)],
                  [(0, 0), (1, 0), (1, 1), (0, 1)])

    def pane(self, face, s, t, k=0.0):
        """One sheet of glass (drawn from both sides by its material)."""
        self.quad('clear', [face.at(s[0], t[0], k), face.at(s[1], t[0], k), face.at(s[1], t[1], k), face.at(s[0], t[1], k)])

    def tiles(self, mat, x, z, y, pitch, origin=(0, 0), up=True, turn=True):
        """Square tiles over a rectangle, each a whole patch with its joints, cut where the rectangle ends."""
        cuts = []
        for (low, high), start in ((x, origin[0]), (z, origin[1])):
            k = math.floor((low - start) / pitch + 1e-6)
            row = []
            while start + k * pitch < high - 1e-6:
                p, q = max(low, start + k * pitch), min(high, start + (k + 1) * pitch)
                if q - p > .002:
                    row.append((p, q, (p - start) / pitch - k, (q - start) / pitch - k))
                k += 1
            cuts.append(row)
        for x0, x1, u0, u1 in cuts[0]:
            for z0, z1, v0, v1 in cuts[1]:
                points = [(x0, y, z1), (x1, y, z1), (x1, y, z0), (x0, y, z0)]
                uv = [(u0, 1 - v1), (u1, 1 - v1), (u1, 1 - v0), (u0, 1 - v0)]
                if not up:
                    points, uv = points[::-1], uv[::-1]
                if turn:
                    k = self.random.randrange(4)
                    uv = [(1 - u if k & 1 else u, 1 - v if k & 2 else v) for u, v in uv]
                self.quad(mat, points, uv)

    def outward(make):
        """The kit's piece with its outside out: whichever way it was listed or turned, it encloses its own volume."""
        def made(self, *args, **options):
            before = len(self.bm.faces)
            result = make(self, *args, **options)
            self.bm.faces.ensure_lookup_table()
            faces = self.bm.faces[before:]
            bmesh.ops.recalc_face_normals(self.bm, faces=faces)          # all of it one way, then that way out
            self.bm.normal_update()
            area = [f.calc_area() for f in faces]
            middle = sum((f.calc_center_median() * a for f, a in zip(faces, area)), Vector()) / (sum(area) or 1)
            if sum((f.calc_center_median() - middle).dot(f.normal) * a for f, a in zip(faces, area)) <= 1e-12:
                bmesh.ops.reverse_faces(self.bm, faces=faces)
            return result
        return made

    revolve, box = outward(ak.Part.revolve), outward(ak.Part.box)
    tube, loft = outward(ak.Part.tube), outward(ak.Part.loft)

    def turned(self, mat, profile, at, axis=(0, 1, 0), seg=20, grain=None):
        self.revolve(profile, self.m(mat), at, axis, seg)
        self.lay(grain, True)

    def rod(self, mat, a, b, r, seg=12, ease=None):
        """A round bar with softened ends."""
        a, b = Vector(a), Vector(b)
        d, c = b - a, min(r * .35 if ease is None else ease, (b - a).length * .4)
        self.turned(mat, [(0, 0), (r - c, 0), (r, c), (r, d.length - c), (r - c, d.length), (0, d.length)], a, d, seg)

    def pipe(self, mat, points, r, seg=10, cap=True):
        self.tube(points, r, self.m(mat), seg, cap)
        self.lay(None, True)

    def heads(self, mat, at, axis, circle, count, size, phase=0.0):
        """Bolt heads round a flange: a plain hexagon each, which is what is left of one at arm's length."""
        u, v, w = ak.frame(axis)
        for k in range(count):
            a = phase + 2 * math.pi * k / count
            p = Vector(at) + (u * math.cos(a) + v * math.sin(a)) * circle
            self.revolve([(size, 0), (size * .92, size * .8), (0, size * .8)], self.m(mat), p, w, seg=6)
        self.lay()

    def loftpiece(self, mat, sections, cap=True, grain=None):
        self.loft(sections, self.m(mat), cap)
        self.lay(grain)

    def shell(self, grain=None):
        """Turn the closed pieces made since the last call right side out, then lay them."""
        self.bm.faces.ensure_lookup_table()
        bmesh.ops.recalc_face_normals(self.bm, faces=self.bm.faces[self.done:])
        self.lay(grain)

    def sweep(self, mat, outline, profile):
        """A closed section (distance out of the outline, height) carried round a closed plan of (x, z) corners, mitred."""
        n = len(outline)
        turn = sum(outline[i - 1][0] * outline[i][1] - outline[i][0] * outline[i - 1][1] for i in range(n))
        rows = []
        for i in range(n):
            before, here, after = (Vector(outline[k % n]) for k in (i - 1, i, i + 1))
            sides = [Vector((d.y, -d.x)) * (1 if turn > 0 else -1) for d in ((here - before).normalized(), (after - here).normalized())]
            out = (sides[0] + sides[1]) / (1 + sides[0].dot(sides[1]))
            rows.append([(here.x + out.x * k, y, here.y + out.y * k) for k, y in profile])
        self.grid(rows, self.m(mat), close_u=True, close_v=True)
        self.shell()

    def split(self):
        """The opaque part and the glass as two objects, so that glass neither shades its neighbours nor merges with them."""
        name, mats = self.name, self.mats
        ob = self.object(sharp=50)
        # Chamfers shade into the faces they join, which stay flat: the look of a rounded edge for a box's own vertices.
        flat = ob.modifiers.new('weighted', 'WEIGHTED_NORMAL')
        flat.keep_sharp, flat.weight = True, 100
        clear = next((i for i, m in enumerate(mats) if m.name == 'clear'), None)
        if clear is None:
            return ob, None
        glass = ob.copy()
        glass.data = ob.data.copy()
        glass.name = glass.data.name = name + '_glass'
        ak.link(glass)
        for target, keep in ((ob, False), (glass, True)):
            bm = bmesh.new()
            bm.from_mesh(target.data)
            bmesh.ops.delete(bm, geom=[f for f in bm.faces if (f.material_index == clear) != keep], context='FACES')
            bm.to_mesh(target.data)
            bm.free()
        return ob, glass


def shade(objects, distance, samples=256, low=.52, floor=True, hide=()):
    """Bake contact shade into the vertex colour, with the deck there to take part in it."""
    ground = None
    if floor:
        mesh = bpy.data.meshes.new('ground')
        s = 30
        mesh.from_pydata([(-s, -s, -.004), (s, -s, -.004), (s, s, -.004), (-s, s, -.004)], [], [(0, 1, 2, 3)])
        ground = ak.link(bpy.data.objects.new('ground', mesh))
    others = {o: o.hide_render for o in bpy.context.scene.objects}
    for o in hide:
        o.hide_render = True
    for o in objects:
        for other in objects:
            other.hide_render = other is not o
        ak.bake_occlusion([o], distance, samples, low)
    for o, was in others.items():
        o.hide_render = was
    if ground:
        bpy.data.objects.remove(ground)


def plain_colour(ob):
    a = ob.data.color_attributes.get('Color') or ob.data.color_attributes.new('Color', 'BYTE_COLOR', 'CORNER')
    for d in a.data:
        d.color = (1, 1, 1, 1)


def export(path, objects):
    for o in bpy.context.scene.objects:
        o.hide_viewport = o not in objects
        o.hide_set(o not in objects)
    ak.export(path)
    print('EXPORT', path, {o.name: sum(len(p.vertices) - 2 for p in o.data.polygons) for o in objects})
