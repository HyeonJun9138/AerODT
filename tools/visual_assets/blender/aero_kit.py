"""Shared Blender modelling kit for AerODT aircraft and facilities (Blender 5.3, background).

Frame: every coordinate given to this kit is in the library's glTF axes (x forward, y up, z right),
because the flight rigs, hinge records and tests are written in them. `g2b` turns them into Blender's
(z up) on the way in and the exporter turns them back, so nobody converts by hand.
"""
import math, os
import bpy, bmesh
import numpy as np
from mathutils import Matrix, Vector

# ---------------------------------------------------------------- frame and scene

def g2b(p):
    return Vector((p[0], -p[2], p[1]))

G2B = Matrix(((1, 0, 0, 0), (0, 0, -1, 0), (0, 1, 0, 0), (0, 0, 0, 1)))

def reset():
    bpy.ops.wm.read_factory_settings(use_empty=True)

def link(ob, parent=None):
    bpy.context.scene.collection.objects.link(ob)
    if parent is not None:
        ob.parent = parent
    return ob

def empty(name, at=(0, 0, 0), parent=None):
    ob = bpy.data.objects.new(name, None)
    ob.location = g2b(at)
    return link(ob, parent)

# ---------------------------------------------------------------- materials

def material(name, colour, metal=0.0, rough=0.5, coat=0.0, coat_rough=0.05, alpha=1.0, emit=None, emit_strength=1.0):
    m = bpy.data.materials.get(name)
    if m:
        return m
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    b = next(n for n in m.node_tree.nodes if n.type == 'BSDF_PRINCIPLED')
    if isinstance(colour, str):
        c = colour.lstrip('#')
        s = [int(c[i:i + 2], 16) / 255 for i in (0, 2, 4)]
        colour = [v / 12.92 if v <= .04045 else ((v + .055) / 1.055) ** 2.4 for v in s]
    b.inputs['Base Color'].default_value = (*colour, 1)
    b.inputs['Metallic'].default_value = metal
    b.inputs['Roughness'].default_value = rough
    b.inputs['Alpha'].default_value = alpha
    if coat:
        b.inputs['Coat Weight'].default_value = coat
        b.inputs['Coat Roughness'].default_value = coat_rough
    if emit:
        c = emit.lstrip('#')
        b.inputs['Emission Color'].default_value = (*[(int(c[i:i + 2], 16) / 255) ** 2.2 for i in (0, 2, 4)], 1)
        b.inputs['Emission Strength'].default_value = emit_strength
    m.diffuse_color = (*colour, alpha)
    return m

def finishes():
    """The one palette every aircraft draws from: few materials, so few draw calls."""
    return {
        'paint': material('AK_Paint_White', '#eef0ef', 0, .32, 1, .06),
        'dark': material('AK_Paint_Graphite', '#23282d', .1, .38, .7, .08),
        'liner': material('AK_Duct_Liner', '#3b4147', 0, .62),
        'carbon': material('AK_Carbon', '#15171a', .15, .34, .6, .1),
        'alloy': material('AK_Alloy_Anodised', '#8d959c', .92, .36),
        'steel': material('AK_Steel', '#c3c8cc', 1, .22),
        'titanium': material('AK_Titanium', '#8b8680', 1, .34),
        'rubber': material('AK_Rubber', '#111214', 0, .82),
        'erosion': material('AK_Erosion_Strip', '#a9adb0', 1, .28),
        'cable': material('AK_HV_Cable', '#e07a18', 0, .5),
        'marking': material('AK_Marking_Yellow', '#e8b21c', 0, .42),
    }

# ---------------------------------------------------------------- mesh building

class Part:
    """One node's mesh, built up from primitives. Material by finish; sharp edges by angle."""

    def __init__(self, name):
        self.name, self.bm, self.mats = name, bmesh.new(), []
        self.uv = self.bm.loops.layers.uv.new('UVMap')

    def slot(self, mat):
        if mat not in self.mats:
            self.mats.append(mat)
        return self.mats.index(mat)

    def grid(self, rows, mat, close_u=False, close_v=False, uv=(1, 1), flip=False):
        """Quads over rows[i][j] (points in glTF axes). Repeated points weld into triangles."""
        s = self.slot(mat)
        vs = [[self.bm.verts.new(g2b(p)) for p in r] for r in rows]
        nu, nv = len(rows), len(rows[0])
        for i in range(nu if close_u else nu - 1):
            for j in range(nv if close_v else nv - 1):
                a, b = (i + 1) % nu, (j + 1) % nv
                q = [vs[i][j], vs[a][j], vs[a][b], vs[i][b]]
                t = [(i / nu, j / nv), ((i + 1) / nu, j / nv), ((i + 1) / nu, (j + 1) / nv), (i / nu, (j + 1) / nv)]
                keep = [k for k in range(4) if (q[k].co - q[k - 1].co).length > 1e-7]
                if len(keep) < 3:
                    continue
                if flip:
                    keep.reverse()
                f = self.bm.faces.new([q[k] for k in keep])
                f.material_index, f.smooth = s, True
                for l, k in zip(f.loops, keep):
                    l[self.uv].uv = (t[k][0] * uv[0], t[k][1] * uv[1])
        return vs

    def revolve(self, profile, mat, at=(0, 0, 0), axis=(0, 1, 0), seg=64, arc=(0, 360), close=False):
        """profile: (radius, height along the axis). The outside listed bottom to top faces away from the axis and a last
        point at radius 0 closes the top facing up; a bore is listed top to bottom, so that it faces the axis."""
        u, v, w = frame(axis)
        at = Vector(at)
        full = abs(arc[1] - arc[0]) >= 360
        n = seg if full else seg + 1
        rows = []
        for i in range(n):
            t = math.radians(arc[0] + (arc[1] - arc[0]) * i / seg)
            d = u * math.cos(t) + v * math.sin(t)
            rows.append([at + d * r + w * h for r, h in profile])
        return self.grid(rows, mat, close_u=full, close_v=close, uv=(4, 1))

    def tube(self, path, radius, mat, seg=12, cap=True):
        path = [Vector(p) for p in path]
        rad = radius if isinstance(radius, (list, tuple)) else [radius] * len(path)
        rows, side = [], None
        for i, p in enumerate(path):
            t = (path[min(i + 1, len(path) - 1)] - path[max(i - 1, 0)]).normalized()
            if side is None:
                side = frame(t)[0]
            side = (side - t * side.dot(t)).normalized()      # parallel transport: no twist
            up = t.cross(side)
            rows.append([p + (side * math.cos(a) + up * math.sin(a)) * rad[i]
                         for a in (2 * math.pi * k / seg for k in range(seg))])
        vs = self.grid(rows, mat, close_v=True, uv=(len(path), 1), flip=True)
        if cap:
            for ring, rev in ((vs[0], True), (vs[-1], False)):
                try:
                    f = self.bm.faces.new(ring[::-1] if rev else ring)
                    f.material_index = self.slot(mat)
                except ValueError:
                    pass
        return vs

    def loft(self, sections, mat, cap=True):
        vs = self.grid(sections, mat, close_v=True, uv=(1, 1))
        if cap:
            for ring in (vs[0], vs[-1][::-1]):
                f = self.bm.faces.new(ring)
                f.material_index = self.slot(mat)
        return vs

    def box(self, centre, size, mat, bevel=0.0, axes=None, seg=2):
        x, y, z = axes or (Vector((1, 0, 0)), Vector((0, 1, 0)), Vector((0, 0, 1)))
        c, tmp = Vector(centre), bmesh.new()
        r = bmesh.ops.create_cube(tmp, size=1)
        for v in r['verts']:
            v.co = g2b(c + x * v.co.x * size[0] + y * v.co.y * size[1] + z * v.co.z * size[2])
        if tmp.calc_volume(signed=True) < 0:                    # mirrored axes turn the cube inside out
            bmesh.ops.reverse_faces(tmp, faces=tmp.faces)
        tmp.normal_update()
        if bevel:
            bmesh.ops.bevel(tmp, geom=tmp.edges[:], offset=bevel, segments=seg, profile=.5, affect='EDGES', clamp_overlap=True)
        self.absorb(tmp, mat)

    def absorb(self, other, mat):
        s, seen = self.slot(mat), {}
        for v in other.verts:
            seen[v] = self.bm.verts.new(v.co)
        for f in other.faces:
            try:
                g = self.bm.faces.new([seen[v] for v in f.verts])
            except ValueError:
                continue
            g.material_index, g.smooth = s, True
        other.free()

    def bolts(self, centre, axis, circle, count, size, mat, phase=0.0, height=None):
        """Hexagon heads on washers, seated on a face whose outward normal is `axis`."""
        u, v, w = frame(axis)
        height = height or size * .62
        for k in range(count):
            a = phase + 2 * math.pi * k / count
            p = Vector(centre) + (u * math.cos(a) + v * math.sin(a)) * circle
            self.revolve([(size * .95, 0), (size * .95, size * .16), (0, size * .16)], mat, p, w, seg=10)
            self.revolve([(size * .62, size * .16), (size * .62, height * .86), (size * .5, height), (0, height)], mat, p, w, seg=6)

    def object(self, parent=None, at=(0, 0, 0), sharp=32.0, matrix=None):
        bmesh.ops.remove_doubles(self.bm, verts=self.bm.verts, dist=1e-6)
        for e in self.bm.edges:
            if len(e.link_faces) == 2 and e.calc_face_angle(0) > math.radians(sharp):
                e.smooth = False
        me = bpy.data.meshes.new(self.name)
        for f in self.bm.faces:
            f.smooth = True
        self.bm.to_mesh(me)
        self.bm.free()
        for m in self.mats:
            me.materials.append(m)
        ob = bpy.data.objects.new(self.name, me)
        ob.location = g2b(at)
        if matrix is not None:
            ob.matrix_local = G2B @ matrix @ G2B.inverted()
        return link(ob, parent)


def frame(axis):
    w = Vector(axis).normalized()
    a = Vector((1, 0, 0)) if abs(w.x) < .8 else Vector((0, 0, 1))
    u = (a - w * a.dot(w)).normalized()
    return u, w.cross(u), w

# ---------------------------------------------------------------- aerofoils and blades

def naca(m, p, t, n=22):
    """Closed section, chord 0..1 from the leading edge, trailing edge first, blunt trailing edge."""
    b = np.linspace(0, math.pi, n)
    x = (1 - np.cos(b)) / 2
    yt = 5 * t * (.2969 * np.sqrt(x) - .126 * x - .3516 * x**2 + .2843 * x**3 - .1015 * x**4)
    yc = np.where(x < p, m / p**2 * (2 * p * x - x**2), m / (1 - p)**2 * ((1 - 2 * p) + 2 * p * x - x**2)) if m else 0 * x
    up, lo = np.stack([x, yc + yt], 1), np.stack([x, yc - yt], 1)
    return np.concatenate([up[::-1], lo[1:]])

def blade(part, mat, tip_mat, root, tip, chord, twist, thick, sweep=lambda s: 0, droop=lambda s: 0,
          turn=1, azimuth=0.0, centre=(0, 0, 0), stations=30, n=16, shank=None, cap_from=.965):
    """One propeller blade about +y. chord(s), twist(s) in degrees, thick(s) over s = r / tip.

    turn +1 is counter-clockwise from above, so the leading edge points that way.
    shank: (radius, s where the round root starts to flatten, s where it is the aerofoil).
    """
    ss = root / tip + (1 - root / tip) * (1 - np.cos(np.linspace(0, math.pi, stations))) / 2
    rows = []
    for s in ss:
        c, th = chord(s), math.radians(twist(s))
        sec = naca(.035 if s > .3 else .015, .4, thick(s), n)
        ring, w = [], 1.0
        if shank:
            w = min(1, max(0, (s - shank[1]) / (shank[2] - shank[1])))
            w = w * w * (3 - 2 * w)
        for i, (x, y) in enumerate(sec):
            a, h = (.3 - x) * c + sweep(s) * tip, y * c      # pitch axis at 30 % chord
            if w < 1:
                rnd = math.sqrt(max(0, x - x * x)) * (1 if i < n else -1)
                a, h = a * w + (1 - 2 * x) * shank[0] * (1 - w), h * w + 2 * rnd * shank[0] * (1 - w)
            fwd, up = a * math.cos(th) - h * math.sin(th), a * math.sin(th) + h * math.cos(th)
            ang = azimuth
            r = s * tip
            # radial along x', tangential along the turn, up along y
            rx, rz = math.cos(ang), -math.sin(ang)
            tx, tz = -math.sin(ang) * turn, -math.cos(ang) * turn
            ring.append(Vector(centre) + Vector((rx * r + tx * fwd, up + droop(s) * tip, rz * r + tz * fwd)))
        rows.append(ring if turn > 0 else ring[::-1])
    k = next(i for i, s in enumerate(ss) if s >= cap_from)
    part.grid(rows[:k + 1], mat, close_v=True, uv=(1, 1), flip=True)
    vs = part.grid(rows[k:], tip_mat, close_v=True, flip=True)
    f = part.bm.faces.new(vs[-1][::-1])
    f.material_index = part.slot(tip_mat)

# ---------------------------------------------------------------- finishing: baked occlusion, renders, export

def use_gpu():
    p = bpy.context.preferences.addons['cycles'].preferences
    p.compute_device_type = 'OPTIX'
    p.get_devices()
    for d in p.devices:
        d.use = d.type == 'OPTIX'
    s = bpy.context.scene
    s.render.engine, s.cycles.device = 'CYCLES', 'GPU'
    return s

def studio(sky='#b9c4cd', strength=.75):
    w = bpy.data.worlds.new('studio')
    bpy.context.scene.world = w
    w.use_nodes = True
    bg = next(n for n in w.node_tree.nodes if n.type == 'BACKGROUND')
    c = sky.lstrip('#')
    bg.inputs[0].default_value = (*[(int(c[i:i + 2], 16) / 255) ** 2.2 for i in (0, 2, 4)], 1)
    bg.inputs[1].default_value = strength
    for name, at, power, size in (('key', (6, 9, 5), 1500, 4), ('rim', (-7, 6, -5), 900, 3), ('fill', (3, 3, 9), 350, 6)):
        l = bpy.data.lights.new(name, 'AREA')
        l.energy, l.size = power, size
        o = link(bpy.data.objects.new(name, l))
        o.location = g2b(at)
        o.rotation_euler = (-o.location).to_track_quat('-Z', 'Y').to_euler()

def shoot(path, eye, target, fov=30, size=(1400, 1000), samples=48):
    if os.environ.get('AK_SHOTS') and not any(k in path for k in os.environ['AK_SHOTS'].split(',')):
        return      # AK_SHOTS=joint,hub renders only those; AK_SHOTS=none renders nothing
    s = use_gpu()
    cam = bpy.data.objects.get('cam') or link(bpy.data.objects.new('cam', bpy.data.cameras.new('cam')))
    cam.location = g2b(eye)
    cam.rotation_euler = (g2b(target) - cam.location).to_track_quat('-Z', 'Y').to_euler()
    cam.data.angle, cam.data.clip_start = math.radians(fov), .005
    s.camera, s.cycles.samples, s.cycles.use_denoising = cam, samples, True
    s.render.resolution_x, s.render.resolution_y = size
    s.view_settings.view_transform = 'AgX'
    s.render.filepath = path
    bpy.ops.render.render(write_still=True)

def triangles():
    d = bpy.context.evaluated_depsgraph_get()
    return {o.name: sum(len(p.vertices) - 2 for p in o.evaluated_get(d).data.polygons)
            for o in bpy.context.scene.objects if o.type == 'MESH'}

def export(path, draco=False):
    bpy.ops.export_scene.gltf(filepath=path, export_format='GLB', export_yup=True, export_apply=True,
                              export_tangents=False, export_animations=False, export_cameras=False,
                              export_lights=False, export_extras=False, use_visible=True,
                              export_vertex_color='ACTIVE', export_all_vertex_colors=False,
                              export_draco_mesh_compression_enable=draco)

def spline(points, per=8):
    """Catmull-Rom through the points, for cables, hoses and swept tubes."""
    p = [Vector(q) for q in points]
    p = [p[0] * 2 - p[1]] + p + [p[-1] * 2 - p[-2]]
    out = []
    for i in range(1, len(p) - 2):
        for k in range(per):
            t = k / per
            out.append(.5 * (2 * p[i] + (p[i + 1] - p[i - 1]) * t + (2 * p[i - 1] - 5 * p[i] + 4 * p[i + 1] - p[i + 2]) * t * t
                             + (3 * p[i] - p[i - 1] - 3 * p[i + 1] + p[i + 2]) * t ** 3))
    return out + [p[-2]]

def bake_occlusion(objects, distance=.25, samples=256, low=.6):
    """Few samples blotch wide painted panels and a low floor blackens bare metal, hence 256 and 0.6.
    Ambient occlusion into the vertex colour glTF multiplies the base colour by: depth in joints without a texture."""
    s = use_gpu()
    s.cycles.samples = samples
    s.world = s.world or bpy.data.worlds.new('w')
    s.world.light_settings.distance = distance
    s.render.bake.target = 'VERTEX_COLORS'
    for o in objects:
        a = o.data.color_attributes.get('Color') or o.data.color_attributes.new('Color', 'BYTE_COLOR', 'CORNER')
        o.data.color_attributes.active_color = a
        for x in bpy.context.scene.objects:
            x.select_set(x is o)
        bpy.context.view_layer.objects.active = o
        bpy.ops.object.bake(type='AO')
        c = np.empty(len(a.data) * 4, 'f')
        a.data.foreach_get('color', c)
        c = c.reshape(-1, 4)
        c[:, :3] = low + (1 - low) * c[:, :3]
        a.data.foreach_set('color', c.ravel())
