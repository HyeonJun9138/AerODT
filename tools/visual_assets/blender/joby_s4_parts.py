"""Draw the Joby S4's mechanical parts: tilt joints, hubs, spinners, cowls, brackets, fillets, landing gear.

    blender -b -t 1 --factory-startup --python-exit-code 1 -P joby_s4_parts.py -- <out.glb>

The skins they join (fuselage, wing, tail, booms) are lofted by ../joby_airframe_geometry.py, and so are the points they
turn about; this script imports that module and draws round it, in the same scene frame (x forward, y up, z starboard,
file units, rotors up). The result is pinned as the asset's source/parts.glb: one node per rig node, one primitive per
finish, points shaded by the occlusion worked out here. build_joby_airframe.py puts them on the rig, so publishing needs
no Blender.

A display model from public pictures and ordinary practice, not manufacturer geometry.
"""
import json
import math
import struct
import sys
from pathlib import Path

import bpy
import numpy as np
from mathutils import Vector
from mathutils.bvhtree import BVHTree

HERE = Path(__file__).resolve().parent
sys.path[:0] = [str(HERE), str(HERE.parent)]
import aero_kit as K  # noqa: E402
import evtol_running_gear as R  # noqa: E402
import joby_airframe_geometry as G  # noqa: E402
from joby_airframe_geometry import Mesh  # noqa: E402
from sdf_solids import (blend, both, box, capsule, carve, cylinder, gradient, join, normals, settle, skin, turned)  # noqa: E402

OUT = {}                       # node: finish: [Mesh]
X, Y, Z = np.eye(3)
MIRROR = {"hinge_4": "hinge_3", "hinge_6": "hinge_5", "hinge_2": "hinge_1", "body": "body", "door_left": "door_right",
          "wing_surface_5": "wing_surface_1", "wing_surface_6": "wing_surface_2", "wing_surface_4": "wing_surface_3",
          "ruddervator_1": "ruddervator_-1", "gear_main_R_piston": "gear_main_L_piston", "gear_main_R_wheel": "gear_main_L_wheel"}


def mm(v):
    return v * G.M / 1000


def put(node, finish, mesh, both_sides=False):
    if "--count" in sys.argv and node == "body":
        print("  ", sys._getframe(1).f_code.co_name, finish, len(mesh.f))
    OUT.setdefault(node, {}).setdefault(finish, []).append(mesh)
    if both_sides:
        put(MIRROR[node], finish, mesh.mirrored())


# ---------------------------------------------------------------- from fields and from the kit to meshes

def metric_uv(p, n):
    """Box-projected metres, for the paint's flake and peel."""
    ax = np.abs(n).argmax(axis=1)
    pick = np.array([[2, 1], [0, 2], [0, 1]])[ax]
    return np.take_along_axis(p, pick, axis=1) / G.M


def solid(field, lo, hi, step, passes=6, ratio=.38):
    """A field's surface: an even mesh thinned where it is flat, its points put back on the field and shaded by it."""
    p, n, f = skin(field, lo, hi, step, passes)
    if ratio < 1:
        me = bpy.data.meshes.new("thin")
        me.from_pydata(p.tolist(), [], f.tolist())
        ob = K.link(bpy.data.objects.new("thin", me))
        change = ob.modifiers.new("thin", "DECIMATE")
        change.ratio = ratio
        thin = ob.evaluated_get(bpy.context.evaluated_depsgraph_get()).to_mesh()
        thin.calc_loop_triangles()
        q, g = np.empty(len(thin.vertices) * 3), np.empty(len(thin.loop_triangles) * 3, int)
        thin.vertices.foreach_get("co", q)
        thin.loop_triangles.foreach_get("vertices", g)
        q, f = q.reshape(-1, 3), g.reshape(-1, 3)
        near = settle(field, q, step * .5, 4)
        p = np.where(np.linalg.norm(near - q, axis=1, keepdims=True) < step * .6, near, q)
        n = normals(field, p)
        bpy.data.objects.remove(ob)
        bpy.data.meshes.remove(me)
    return Mesh(p, n, metric_uv(p, n), f)


def keep(mesh, wanted):
    """The triangles with any wanted corner."""
    return Mesh(mesh.p, mesh.n, mesh.uv, mesh.f[wanted[mesh.f].any(axis=1)], mesh.c).compact()


def islands(mesh, least=30):
    """The mesh without its crumbs: pieces of fewer than `least` triangles."""
    root = np.arange(len(mesh.p))
    while True:                                                    # every corner takes the lowest number it touches
        low = root[mesh.f].min(axis=1)
        new = root.copy()
        np.minimum.at(new, mesh.f.ravel(), np.repeat(low, 3))
        new = new[new]
        if (new == root).all():
            break
        root = new
    label = root[mesh.f[:, 0]]
    size = np.bincount(label, minlength=len(mesh.p))
    return Mesh(mesh.p, mesh.n, mesh.uv, mesh.f[size[label] >= least], mesh.c).compact()


DRAWN = {}


def seated(mesh, weight):
    """The mesh with its edge laid on the painted skin that is drawn: its light becomes the skin's, and its last corners
    lie a hair under the skin's own triangles. `weight`: 0 for a point that stays as it is, 1 at the edge."""
    if not DRAWN:
        body = G.lofts()[0]["body"]
        m = Mesh.join([body["white"], body["graphite"]])
        DRAWN.update(m=m, tree=BVHTree.FromPolygons(m.p.tolist(), m.f.tolist(), all_triangles=True))
    m, tree = DRAWN["m"], DRAWN["tree"]
    p, n = mesh.p.copy(), mesh.n.copy()
    for i in np.flatnonzero(weight > 0):
        at, _, face, _ = tree.find_nearest(Vector(p[i]), .006)
        if at is None:                                             # beside a pod, not the body: a hair under its own field
            p[i] -= n[i] * .0007 * G.smoothstep(.85, 1., weight[i])
            continue
        a, b, c = m.p[m.f[face]]
        at = np.array(at)
        whole = np.cross(b - a, c - a)
        s = whole @ whole
        if s < 1e-18:
            continue
        w = np.clip([np.cross(b - at, c - at) @ whole / s, np.cross(c - at, a - at) @ whole / s, np.cross(a - at, b - at) @ whole / s], 0, 1)
        light = w @ m.n[m.f[face]]
        light /= np.linalg.norm(light)
        if light @ n[i] < .75:
            continue
        lay = G.smoothstep(.55, 1., weight[i])
        p[i] += lay * (at - light * .0004 - p[i])
        n[i] = n[i] * (1 - weight[i]) + light * weight[i]
        n[i] /= np.linalg.norm(n[i])
    return Mesh(p, n, mesh.uv, mesh.f, mesh.c)


def fillet(base, other, k, lo, hi, step, with_other=True, also=None, ratio=.36):
    """What two joined shapes need drawn beside `base`, which is drawn elsewhere: the fillet, and the other shape unless
    it is drawn too. The strip's edge is seated on the drawn skin."""
    ks = k if callable(k) else (lambda p: k)
    field = lambda p: join(base(p), other(p), ks(p))  # noqa: E731
    m = solid(field, lo, hi, step, ratio=ratio)
    a, b, kk = base(m.p), other(m.p), ks(m.p)
    want = kk * .995 - (b - a if with_other else np.abs(a - b))
    if also is not None:                                            # a field too: positive where the strip is wanted
        want = np.minimum(want, also(m.p))
    m = islands(G.split(m, want)[1])
    a, b, kk = base(m.p), other(m.p), ks(m.p)
    edge = np.maximum(b - a, 0) / kk if with_other else np.abs(a - b) / kk
    return seated(m, G.smoothstep(.62, .985, edge))


def dying(mesh, base, other, k, least=.007, full=.020, under=.0045):
    """A fillet that ends along the joint: where its radius falls below `full` it sinks until, at `least`, it lies `under` both skins."""
    r = k(mesh.p)
    part = np.flatnonzero(r < full)
    p, n = mesh.p[part].copy(), mesh.n[part]
    for _ in range(6):
        p -= n * (np.minimum(base(p), other(p)) + under)[:, None]
    q = mesh.p.copy()
    q[part] += (1 - G.smoothstep(least, full, r[part]))[:, None] * (p - q[part])
    return G.split(Mesh(q, mesh.n, mesh.uv, mesh.f, mesh.c), r - least)[1]


def closed(mesh, base, least=.0006, under=.0012):
    """A fairing cut short of a moving surface ends in a wall: where its border stands off the skin `base`, a strip goes
    down from it into the skin, so nobody looks under the fairing."""
    e = np.concatenate((mesh.f[:, [0, 1]], mesh.f[:, [1, 2]], mesh.f[:, [2, 0]]))
    third = np.concatenate((mesh.f[:, 2], mesh.f[:, 0], mesh.f[:, 1]))
    same = np.unique(mesh.p.round(6), axis=0, return_inverse=True)[1].ravel()
    _, first, times = np.unique(np.sort(same[e], axis=1), axis=0, return_index=True, return_counts=True)
    first = first[times == 1]
    off = base(mesh.p)
    first = first[(off[e[first]] > least).any(axis=1)]
    if not len(first):
        return mesh
    a, b, c = (mesh.p[k] for k in (e[first, 0], e[first, 1], third[first]))

    def down(p):
        q = p.copy()
        for _ in range(4):
            q -= normals(base, q) * (base(q) + under)[:, None]
        return np.where(np.linalg.norm(q - p, axis=1, keepdims=True) < .05, q, p)
    a1, b1 = down(a), down(b)
    away = (a + b) / 2 - c
    n = np.cross(b - a, a1 - a) + np.cross(b1 - b, b - a) * -1
    n /= np.maximum(np.linalg.norm(n, axis=1, keepdims=True), 1e-12)
    n *= np.where((n * away).sum(axis=1) < 0, -1, 1)[:, None]
    k, i = len(a), np.arange(len(a))
    p = np.vstack((a, b, b1, a1))
    f = np.concatenate((np.column_stack((i, i + k, i + 2 * k)), np.column_stack((i, i + 2 * k, i + 3 * k))))
    wrong = (np.cross(p[f[:, 1]] - p[f[:, 0]], p[f[:, 2]] - p[f[:, 0]]) * np.vstack((n, n))).sum(axis=1) < 0
    f[wrong] = f[wrong][:, ::-1]
    n = np.tile(n, (4, 1))
    return Mesh.join([mesh, Mesh(p, n, metric_uv(p, n), f)])


def distance(field):
    """A field made into a distance near its surface."""
    def scaled(p):
        g = gradient(field, p, 1e-4)
        return field(p) / np.maximum(np.linalg.norm(g, axis=1), 1e-3)
    return scaled


class Kit(K.Part):
    """A part of the kit whose finishes are named, handed over as meshes in the scene frame."""

    def __init__(self):
        super().__init__("kit")

    def slot(self, mat):
        return super().slot(K.material(mat, "#808080") if isinstance(mat, str) else mat)

    def meshes(self, sharp=47.):
        ob = self.object(sharp=sharp)
        me = ob.data
        me.calc_loop_triangles()
        n = len(me.loop_triangles)
        loops, mats = np.empty(n * 3, int), np.empty(n, int)
        me.loop_triangles.foreach_get("loops", loops)
        me.loop_triangles.foreach_get("material_index", mats)
        co, at, no = np.empty(len(me.vertices) * 3), np.empty(len(me.loops), int), np.empty(len(me.loops) * 3)
        me.vertices.foreach_get("co", co)
        me.loops.foreach_get("vertex_index", at)
        me.corner_normals.foreach_get("vector", no)
        back = lambda v: np.column_stack((v[:, 0], v[:, 2], -v[:, 1]))  # noqa: E731
        co, no = back(co.reshape(-1, 3)), back(no.reshape(-1, 3))
        out = {}
        for i, mat in enumerate(self.mats):
            corner = loops.reshape(-1, 3)[mats == i].ravel()
            rows = np.round(np.column_stack((co[at[corner]], no[corner])), 5) + 0.
            rows, index = np.unique(rows, axis=0, return_inverse=True)
            out[mat.name] = Mesh(rows[:, :3], rows[:, 3:], metric_uv(rows[:, :3], rows[:, 3:]), index.reshape(-1, 3))
        bpy.data.objects.remove(ob)
        bpy.data.meshes.remove(me)
        return out


def done(node, kit, both_sides=False, matrix=None, sharp=47.):
    for finish, mesh in kit.meshes(sharp).items():
        put(node, finish, mesh if matrix is None else mesh.moved(matrix), both_sides)


def ring(kit, profile, at, axis, finish, seg=32):
    """A turned part: (radius, distance along the axis) from the bottom up on the outside."""
    kit.revolve(profile, finish, at, axis, seg=seg)


def hexes(kit, centre, axis, circle, count, size, finish="steel", phase=0.):
    """Bolt heads on a circle."""
    u, v, w = (np.array(q) for q in K.frame(Vector(axis)))
    for k in range(count):
        a = phase + 2 * math.pi * k / count
        kit.revolve([(size, 0), (size, size * .75), (size * .84, size * .95), (0, size * .95)], finish,
                    np.asarray(centre, float) + (u * math.cos(a) + v * math.sin(a)) * circle, w, seg=6)


def disc(kit, at, axis, radius, height, finish, seg=8):
    """A flush screw head, a cap: a low cylinder standing on `at`."""
    kit.revolve([(radius, -height), (radius, height * .7), (radius * .86, height), (0, height)], finish, at, axis, seg=seg)


def slab(outline, z0, z1, bevel):
    """A plate cut to a convex outline (n x 2, counter-clockwise), its edges chamfered."""
    q = np.asarray(outline, float)
    d = np.roll(q, -1, axis=0) - np.roll(q, 1, axis=0)
    n = np.column_stack((d[:, 1], -d[:, 0])) / np.linalg.norm(d, axis=1, keepdims=True)
    ring_ = lambda inset, z: np.column_stack((q - n * inset, np.full(len(q), z)))  # noqa: E731
    parts = []
    middle = [*q.mean(axis=0), (z0 + z1) / 2]
    for a, b in ((ring_(bevel, z0), ring_(0, z0 + bevel)), (ring_(0, z0 + bevel), ring_(0, z1 - bevel)), (ring_(0, z1 - bevel), ring_(bevel, z1))):
        parts.append(G.grid(np.stack([np.vstack((r, r[:1])) for r in (a, b)]), outward=middle, closed_v=True))
    parts += [G.fan(ring_(bevel, z0), [0, 0, -1.]), G.fan(ring_(bevel, z1), [0, 0, 1.])]
    return Mesh.join(parts)


def two_circles(a, ra, b, rb, per=16):
    """The outline round two circles, counter-clockwise."""
    a, b = np.asarray(a, float), np.asarray(b, float)
    d = b - a
    turn, lean = math.atan2(d[1], d[0]), math.acos((ra - rb) / np.linalg.norm(d))
    p = turn + lean + np.linspace(0, 2 * math.pi - 2 * lean, per)
    q = turn - lean + np.linspace(0, 2 * lean, per)
    return np.vstack((a + ra * np.column_stack((np.cos(p), np.sin(p))), b + rb * np.column_stack((np.cos(q), np.sin(q)))))


def place(origin, y_axis, z_axis=None):
    """A frame whose +y lies along y_axis."""
    y = np.asarray(y_axis, float) / np.linalg.norm(y_axis)
    z = np.asarray(Z if z_axis is None else z_axis, float)
    x = np.cross(y, z)
    x /= np.linalg.norm(x)
    m = np.eye(4)
    m[:3, :3] = np.column_stack((x, y, np.cross(x, y)))
    m[:3, 3] = origin
    return m


# ---------------------------------------------------------------- the lofted shapes as fields

def polygon_distance(q, v):
    """Signed distance of points q (n x 2) to closed polygons v (k x 2, or n x k x 2)."""
    v = np.broadcast_to(v, (len(q), *v.shape[-2:]))
    a, b = v, np.roll(v, -1, axis=1)
    d, w = b - a, q[:, None] - a
    t = np.clip((w * d).sum(-1) / np.maximum((d * d).sum(-1), 1e-18), 0, 1)
    best = np.sqrt(((w - t[..., None] * d) ** 2).sum(-1).min(axis=1))
    up = (a[..., 1] <= q[:, None, 1]) & (b[..., 1] > q[:, None, 1])
    down = (a[..., 1] > q[:, None, 1]) & (b[..., 1] <= q[:, None, 1])
    side = d[..., 0] * w[..., 1] - d[..., 1] * w[..., 0]
    wind = (up & (side > 0)).sum(axis=1) - (down & (side < 0)).sum(axis=1)
    return np.where(wind != 0, -best, best)


def in_parts(field, size=8000):
    return lambda p: np.concatenate([field(p[i:i + size]) for i in range(0, len(p), size)]) if len(p) else np.zeros(0)


def _fuselage(p):
    yb, yt, hw, yw, n = G.fuselage_section(np.clip(p[:, 0], G.TAIL_X + 1e-4, G.NOSE_X - 1e-4))
    half = np.where(p[:, 1] >= yw, yt - yw, yw - yb)
    return ((np.abs(p[:, 2]) / hw) ** n + (np.abs(p[:, 1] - yw) / half) ** n) ** (1 / n) - 1


fuselage = distance(_fuselage)


@in_parts
def wing(p):
    """The wing as a distance, both sides."""
    W = G.Wing
    z = np.clip(np.abs(p[:, 2]), 0, W.TIP)
    le, te = W.le(z), W.te(z)
    chord = le - te
    shrink = np.maximum(np.sqrt(np.maximum(1 - (np.maximum(z - W.TIP + G.TIP_ROUND, 0) / G.TIP_ROUND) ** 2, 0)), .08)
    le, chord = le - chord * (1 - shrink) * .35, chord * shrink
    slope = (W.height(z + 1e-3) - W.height(z - 1e-3)) / 2e-3
    along, up = le - .25 * chord - p[:, 0], (p[:, 1] - W.height(z)) / np.sqrt(1 + slope ** 2)
    t = np.radians(W.twist(z))
    q = np.column_stack(((along * np.cos(t) - up * np.sin(t)) / chord + .25, (along * np.sin(t) + up * np.cos(t)) / chord))
    w = ((.150 - W.thickness(z)) / .030)[:, None, None]
    v = G.aerofoil(.030, .150, 24)[None] * (1 - w) + G.aerofoil(.030, .120, 24)[None] * w
    v = v * np.stack((np.ones(len(p)), shrink), -1)[:, None]
    return np.maximum(polygon_distance(q, v[:, :-1]) * chord, np.abs(p[:, 2]) - W.TIP)


@in_parts
def tail(p):
    T = G.Tail
    p = p * [1, 1, 1] if (p[:, 2] >= 0).all() else np.column_stack((p[:, 0], p[:, 1], np.abs(p[:, 2])))
    S = T.TIP - T.ROOT
    _, _, _, up, _ = T.frame(0)
    r = p - T.ROOT
    t = (r[:, 1] * S[1] + r[:, 2] * S[2]) / (S[1] ** 2 + S[2] ** 2)
    beyond = (t - G.TAIL_END) * math.hypot(S[1], S[2])
    t = np.clip(t, -.12, G.TAIL_END)
    chord = T.ROOT_CHORD + (T.TIP_CHORD - T.ROOT_CHORD) * t
    shrink = np.maximum(np.sqrt(np.maximum(1 - (np.maximum(t - G.TAIL_END + .035, 0) / .035) ** 2, 0)), .08)
    le = T.ROOT[0] + S[0] * t - chord * (1 - shrink) * .35
    chord = chord * shrink
    q = np.column_stack(((le - p[:, 0]) / chord, r @ up / chord))
    w = np.clip(t, 0, 1)[:, None, None]
    v = G.aerofoil(0., .115, 24)[None] * (1 - w) + G.aerofoil(0., .095, 24)[None] * w
    v[..., 0] = np.where(v[..., 0] < .45, .45 - (.45 - v[..., 0]) * T.rake(t)[:, None], v[..., 0])
    v = v * np.stack((np.ones(len(p)), shrink), -1)[:, None]
    return np.maximum(polygon_distance(q, v[:, :-1]) * chord, beyond)


def tail_height(z):
    T = G.Tail
    return T.ROOT[1] + (T.TIP[1] - T.ROOT[1]) * (z - T.ROOT[2]) / (T.TIP[2] - T.ROOT[2])


def tail_place(p):
    """Where a point lies over the starboard tail panel: fractions of its span and of the chord there."""
    T = G.Tail
    span, r = T.TIP - T.ROOT, p - T.ROOT
    t = (r[:, 1] * span[1] + r[:, 2] * span[2]) / (span[1] ** 2 + span[2] ** 2)
    return t, (T.ROOT[0] + span[0] * t - p[:, 0]) / (T.ROOT_CHORD + (T.TIP_CHORD - T.ROOT_CHORD) * t)


def ahead_of_flap(p, panel):
    """How far a point is ahead of the line where the control surfaces' cove begins (a fairing must not cross it)."""
    if panel == "tail":
        return (G.Tail.FLAP_FROM - .015 - tail_place(p)[1]) * G.Tail.ROOT_CHORD
    return (G.Wing.FLAP_FROM - .015 - G.wing_chordwise(p)) * .60


def boom(p):
    hz = G.HINGES[2][2]
    y, r = G.boom_section(np.clip(p[:, 0], G.BOOM_TABLE[0][0] + 1e-4, G.BOOM_TABLE[-1][0]))
    return np.hypot(p[:, 1] - y, p[:, 2] - hz) - r


def swept(line, radii, section, lean):
    """A streamlined leg: `section` (k x 2, chord 2) carried along a line, as a distance."""
    line = np.asarray(line, float)
    tangent = np.gradient(line, axis=0)
    tangent /= np.linalg.norm(tangent, axis=1, keepdims=True)
    a = np.asarray(lean, float) - tangent * (tangent @ np.asarray(lean, float))[:, None]
    a /= np.linalg.norm(a, axis=1, keepdims=True)
    b = np.cross(tangent, a)
    pitch = float(np.linalg.norm(np.diff(line, axis=0), axis=1).mean())

    @in_parts
    def field(p):
        i = np.argmin(((p[:, None] - line[None]) ** 2).sum(-1), axis=1)
        s = np.clip(i + ((p - line[i]) * tangent[i]).sum(1) / pitch, 0, len(line) - 1)       # between the samples
        i = np.minimum(s.astype(int), len(line) - 2)
        w = (s - i)[:, None]
        at = lambda v: v[i] * (1 - w) + v[i + 1] * w  # noqa: E731
        d = p - at(line)
        h = (d * at(tangent)).sum(1)
        q = np.column_stack(((d * at(a)).sum(1), (d * at(b)).sum(1)))
        r = radii[i] * (1 - w[:, 0]) + radii[i + 1] * w[:, 0]
        i = np.where(s <= 0, 0, np.where(s >= len(line) - 1, len(line) - 1, 1))
        f = polygon_distance(q / r[:, None], section) * r
        beyond = np.where(i == 0, -h, np.where(i == len(line) - 1, h, -1.))
        return np.maximum(f, beyond)
    return field


# ---------------------------------------------------------------- propeller hub and spinner

BLADES = 5
CUT = G.SHANK + mm(6.5)        # the opening round a blade root


def spinner_radius(y):
    table = G.spinner_profile(0.)
    return G.pchip(table[:, 0], table[:, 1], y)


def hub():
    """Everything that turns with the blades, about the hub (blade plane), the first blade along +x."""
    parts = {}

    def add(finish, mesh):
        parts.setdefault(finish, []).append(mesh)

    base = -G.SPINNER_BASE
    ys = base + (.158 - base) * np.sin(np.linspace(0, math.pi / 2, 14))
    profile = np.column_stack((ys, spinner_radius(ys)))
    cone = G.revolve(profile, [0, 0, 0], Y, 48)
    spokes = [(np.array([math.cos(a), 0, math.sin(a)]), np.array([-math.sin(a), 0, math.cos(a)]))
              for a in 2 * math.pi * np.arange(BLADES) / BLADES]

    def cut(p):
        return np.min([np.where(p @ r > 0, np.hypot(p @ t, p[:, 1]), 1.) for r, t in spokes], axis=0) - CUT
    cone = G.refine(cone, [cut], .0120, 2)
    _, cone = G.split(cone, cut(cone.p))
    add("spinner", cone)
    # its inside, seen through the openings round the blade roots and up through the gap over the cowl
    ys = np.linspace(base, .085, 6)
    shell = G.refine(G.revolve(np.column_stack((ys, spinner_radius(ys) - mm(2.2))), [0, 0, 0], Y, 30), [cut], .0160, 1)
    _, shell = G.split(shell, cut(shell.p))
    add("jamb", shell.inward())
    a = np.linspace(0, 2 * math.pi, 23)
    for r, t in spokes:                                        # each opening's turned-in lip
        y, side = CUT * np.sin(a), CUT * np.cos(a)
        reach = np.sqrt(spinner_radius(y) ** 2 - side ** 2)
        rows = np.stack([np.outer(reach - d, r) + np.outer(side, t) + np.outer(y, Y) for d in (0, .010)])
        rows[:, -1] = rows[:, 0]
        add("spinner", G.grid(rows, outward=r * .08, closed_v=True).inward())
    kit = Kit()
    ring(kit, [(0, -.044), (.036, -.044), (.044, -.034), (.044, .026), (.036, .034), (0, .034)], (0, 0, 0), Y, "alloy", 16)
    for r, t in spokes:                                        # pitch bearing housing, its nut and the shank's seal
        ring(kit, [(.0275, .036), (.0275, .056), (.0255, .058), (.0232, .068), (G.SHANK, .068), (0, .067)], (0, 0, 0), r, "titanium", 14)
        ring(kit, [(.0218, .068), (G.SHANK * .98, .075)], (0, 0, 0), r, "rubber", 14)
    ring(kit, [(.028, base - .0004), (.0893, base - .0004), (.0893, base + .003), (.028, base + .003)], (0, 0, 0), Y, "alloy", 48)
    ring(kit, [(.028, base - .060), (.028, base)], (0, 0, 0), Y, "steel", 24)
    for k in range(10):
        a0 = 2 * math.pi * (k + .5) / 10
        d = np.array([math.cos(a0), 0, math.sin(a0)])
        y = base + .0085
        disc(kit, d * float(spinner_radius(y)) + Y * y, d, mm(5.2), mm(.8), "steel", 6)
    for finish, mesh in kit.meshes().items():
        add(finish, mesh)
    return {f: Mesh.join(m) for f, m in parts.items()}


# ---------------------------------------------------------------- cowls

def lip(kit, at, base, seg=48):
    """The cowl's rolled inlet lip behind the spinner, the dark annulus the cooling air takes and the motor in it."""
    ring(kit, [(.0935, base - .0062), (.0932, base - .0050), (.0918, base - .0044), (.0904, base - .0052), (.0896, base - .010)], at, Y, "white", seg)
    ring(kit, [(.0896, base - .010), (.0880, base - .030)], at, Y, "seam", seg)
    ring(kit, [(.0800, base - .034), (.0800, base - .012), (.0780, base - .009), (.0400, base - .009)], at, Y, "alloy", 40)
    ring(kit, [(.0890, base - .032), (.0400, base - .032)], at, Y, "seam", seg)


def cowl_profile(hub, split):
    """The pod's outline with the joint between its two cowls."""
    table = G.pod_profile(hub)[:-1]
    ys = np.concatenate((table[0, 0] + (table[-1, 0] - table[0, 0]) * (np.linspace(0, 1, 26) ** 1.25), ))
    ys = np.concatenate((ys[np.abs(ys - split) > .006], split + mm(1) * np.array([-2.6, -2.2, -1.6, 1.6, 2.2, 2.6])))
    ys.sort()
    r = G.pchip(table[:, 0], table[:, 1], ys)
    r[np.abs(ys - split) < mm(1.9)] -= mm(4)
    return np.column_stack((ys, r))


def pod(node, index, collar, neck, inward):
    """A tilting pod (starboard; its mirror is port): cowls, inlet, exhaust slots, latches, and the collar that carries it."""
    hub_y = G.HUB_ABOVE[index]
    origin = np.array(G.HINGES[index])
    base = hub_y - G.SPINNER_BASE
    split = base * .42
    plain = G.pod_profile(hub_y)[:-1]
    radius = lambda y: G.pchip(plain[:, 0], plain[:, 1], np.clip(y, plain[0, 0], plain[-1, 0]))  # noqa: E731
    shell = G.revolve(cowl_profile(hub_y, split), [0, 0, 0], Y, 48, reference=Z)
    groove = np.abs(shell.p[:, 1] - split) < mm(2.4)
    seam = groove[shell.f].all(axis=1)
    outward = shell.p * [1, 0, 1]
    outward /= np.maximum(np.linalg.norm(outward, axis=1, keepdims=True), 1e-9)
    put(node, "seam", Mesh(shell.p, outward, shell.uv, shell.f[seam]).compact().moved(shift(origin)), True)
    shell = Mesh(shell.p, shell.n, shell.uv, shell.f[~seam]).compact()
    # exhaust slots, on the pod's outboard shoulders below the hinge
    slots = [(math.radians(a), -.118) for a in (48, -48)]        # angle from outboard (+z) toward the nose, height

    def slot(p):
        best = np.full(len(p), 1.)
        for a, y0 in slots:
            u = radius(p[:, 1]) * _wrapped(np.arctan2(p[:, 0], p[:, 2]) - a)
            v = p[:, 1] - y0
            qx, qy = np.abs(u) - mm(56) + mm(11), np.abs(v) - mm(12) + mm(11)
            best = np.minimum(best, np.minimum(np.maximum(qx, qy), 0) + np.hypot(np.maximum(qx, 0), np.maximum(qy, 0)) - mm(11))
        return best
    shell = G.refine(shell, [slot], .010, 3)
    _, shell = G.split(shell, slot(shell.p))
    put(node, "white", shell.moved(shift(origin)), True)
    kit = Kit()
    for a, y0 in slots:
        outline = slot_outline(mm(56), mm(12), mm(11))
        rows = []
        for depth in (0, mm(9), mm(16)):
            y = y0 + outline[:, 1] - depth * .55                 # it slopes back, so the air leaves along the skin
            r = radius(y0 + outline[:, 1])
            th = a + outline[:, 0] / r
            rows.append(np.column_stack(((r - depth) * np.sin(th), y, (r - depth) * np.cos(th))))
        rows = np.asarray(rows)
        rows[:, -1] = rows[:, 0]
        middle = np.array([math.sin(a), 0, math.cos(a)]) * float(radius(y0)) + Y * y0
        put(node, "cove", G.grid(rows, outward=middle, closed_v=True).inward().moved(shift(origin)), True)
        put(node, "seam", G.fan(rows[-1, :-1], [math.sin(a), 0, math.cos(a)]).moved(shift(origin)), True)
        for k in (-1, 0, 1):                                      # guide vanes
            th = a + k * mm(28) / float(radius(y0))
            d, t = np.array([math.sin(th), 0, math.cos(th)]), np.array([math.cos(th), 0, -math.sin(th)])
            kit.box(tuple(d * (float(radius(y0)) - mm(10)) + Y * (y0 - mm(3))), (mm(2.6), mm(20), mm(10)), "cove", axes=(Vector(t), Vector(Y), Vector(d)))
    lip(kit, (0, 0, 0), base)
    # latches across the joint, and the screws of the forward cowl
    for k in range(4):
        th = math.radians(28 + 90 * k)
        d, t = np.array([math.sin(th), 0, math.cos(th)]), np.array([math.cos(th), 0, -math.sin(th)])
        kit.box(tuple(d * (float(radius(split)) - mm(1.2)) + Y * split), (mm(17), mm(44), mm(5)), "alloy", bevel=mm(1.2), axes=(Vector(t), Vector(Y), Vector(d)), seg=1)
    for k in range(16):
        th = math.radians(11.25 + 22.5 * k)
        d = np.array([math.sin(th), 0, math.cos(th)])
        y = split + mm(26)
        disc(kit, d * float(radius(y)) + Y * y, d, mm(5), mm(.7), "alloy")
    d = np.array([0, 0, 1.])
    disc(kit, d * float(radius(-.33)) + Y * -.33, d, mm(5), mm(.6), "seam")
    # the rotating collar about the tilt axis
    end = -collar
    stub = cylinder((0, 0, end / 2), Z, neck, -end / 2 - mm(6), mm(4))
    strip = fillet(turned(plain, [0, 0, 0], Y), stub, .015, (-.115, -.12, end - .01), (.115, .12, -.02), .0076,
                   also=lambda p: -.045 - p[:, 2])
    put(node, "white", strip.moved(shift(origin)), True)
    ring(kit, [(neck, -mm(17)), (neck + mm(3), -mm(16)), (neck + mm(3), -mm(4)), (neck + mm(1), -mm(1)), (neck - mm(12), -mm(1))], (0, 0, end + mm(1)), -Z, "titanium", 48)
    for k in range(12):
        th = 2 * math.pi * k / 12
        d = np.array([math.cos(th), math.sin(th), 0])
        disc(kit, d * (neck + mm(3)) + Z * (end + mm(10)), d, mm(4.2), mm(1), "steel")
    done(node, kit, True, shift(origin))


def _wrapped(a):
    return (a + math.pi) % (2 * math.pi) - math.pi


def slot_outline(hx, hy, r, per=5):
    out = []
    for cx, cy, start in ((hx - r, hy - r, 0), (-hx + r, hy - r, 90), (-hx + r, -hy + r, 180), (hx - r, -hy + r, 270)):
        a = np.radians(start + np.linspace(0, 90, per + 1))
        out.append(np.column_stack((cx + r * np.cos(a), cy + r * np.sin(a))))
    out = np.vstack(out)
    # the long sides carry points too, so they follow the curved skin
    run = []
    for p, q in zip(out, np.roll(out, -1, axis=0)):
        n = max(int(np.linalg.norm(q - p) / mm(14)), 1)
        run.append(p + (q - p) * np.linspace(0, 1, n, endpoint=False)[:, None])
    run = np.vstack(run)
    return np.vstack((run, run[:1]))


def shift(v):
    m = np.eye(4)
    m[:3, 3] = v
    return m


# ---------------------------------------------------------------- the fixed side of the tip and tail joints

def flap_line(z, panel):
    """Where the control surfaces' cove begins, at span station z."""
    if panel == "wing":
        W = G.Wing
        return W.le(z) - (W.FLAP_FROM - .015) * (W.le(z) - W.te(z))
    T = G.Tail
    t = (z - T.ROOT[2]) / (T.TIP[2] - T.ROOT[2])
    return T.ROOT[0] + (T.TIP[0] - T.ROOT[0]) * t - (T.FLAP_FROM - .015) * (T.ROOT_CHORD + (T.TIP_CHORD - T.ROOT_CHORD) * t)


def boss(z0, z1, xc, yc, panel, radius, aft):
    """The fairing that grows out of a panel's end and closes round the tilt bearing: teardrop where it starts, round
    where the pod's collar turns against it."""
    def raw(p):
        u = np.clip((p[:, 2] - z0) / (z1 - mm(30) - z0), 0, 1)              # round and in line before the ring begins
        r = np.maximum(radius * (1 - (1 - u) ** 2.1) ** .62, 1e-3)
        y = panel(p[:, 2]) + (yc - panel(p[:, 2])) * G.smoothstep(0, .85, u)
        dx = p[:, 0] - xc
        room = np.maximum(xc - aft(p[:, 2]) - .010, r * .5)                          # it stops ahead of the control surface
        long = r * (1 + 2.3 * (1 - u))
        a = np.where(dx > 0, r * (1 + 1.0 * (1 - u)), np.where(u < 1, np.minimum(long, room), r))
        return (np.hypot(dx / a, (p[:, 1] - y) / r) - 1) * r
    return both(mm(5), distance(raw), lambda p: p[:, 2] - z1 + mm(6))


def fixed_joint(base, index, z0, end, radius, panel, k, flap_end, step=.0105):
    """Boss, clamp ring, seal, bearing and trunnion on the fixed side of a pod's tilt axis (starboard and its mirror)."""
    x, y, z = G.HINGES[index]
    kind = "tail" if base is tail else "wing"
    b = boss(z0, end, x, y, panel, radius, lambda z: flap_line(z, kind))
    grow = lambda p: .003 + (k - .003) * G.smoothstep(z0, z0 + .06, p[:, 2]) * (1 - G.smoothstep(end - .060, end - .026, p[:, 2]))  # noqa: E731
    m = fillet(base, b, grow, (x - .30, y - .115, z0 - .02), (x + .25, y + .10, end + .012), step,
               also=lambda p: np.minimum(p[:, 2] - z0 - .012, np.maximum(ahead_of_flap(p, kind), p[:, 2] - flap_end)))
    put("body", "white", closed(m, base), True)
    kit = Kit()
    at = (x, y, end)
    ring(kit, [(radius + mm(.5), -mm(24)), (radius + mm(3.5), -mm(22)), (radius + mm(3.5), -mm(3)), (radius + mm(1), 0), (radius - mm(14), 0)], at, Z, "titanium", 48)
    for i in range(12):
        t = 2 * math.pi * (i + .5) / 12
        d = np.array([math.cos(t), math.sin(t), 0])
        disc(kit, np.array(at) + d * (radius + mm(3.5)) - Z * mm(12.5), d, mm(5.2), mm(1), "steel")
    ring(kit, [(radius - mm(9), 0), (radius - mm(7), mm(4)), (radius - mm(12), mm(7)), (radius - mm(24), mm(7))], at, Z, "rubber", 40)
    ring(kit, [(radius - mm(20), 0), (radius - mm(20), mm(24)), (.03, mm(24))], at, Z, "steel", 40)
    ring(kit, [(.042, -.02), (.042, z - end), (.036, z - end + mm(4)), (0, z - end + mm(4))], at, Z, "titanium", 28)
    done("body", kit, True)


# ---------------------------------------------------------------- the inboard tilting heads: fork, head, crank, actuator

LINK_Z = .099                  # the actuator's plane, outboard of the hinge's middle
CRANK = .075                   # its arm
TRUNNION = np.array([-.270, .045])


def fork():
    """The boom's end: two cheeks round the head, a mouth the head turns in, the pivot, and the actuator's bracket."""
    H = np.array(G.HINGES[2])
    hx = H[0]
    to = lambda f: (lambda p: f(p - H))  # noqa: E731

    def bar(p):
        d = p[:, :2] - [0, 0]
        t = np.clip(-d[:, 0] / .19, 0, 1)
        return np.hypot(d[:, 0] + .19 * t, d[:, 1]) - (.046 + .010 * t)

    def cheeks(p):
        x, y = bar(p) + .0068, np.abs(np.abs(p[:, 2]) - .071) - .009 + .0068
        return np.minimum(np.maximum(x, y), 0) + np.hypot(np.maximum(x, 0), np.maximum(y, 0)) - .0068
    profile = G.head_profile(G.HUB_ABOVE[2])[:-1]
    outline = turned(np.vstack(([(profile[0, 0] - 1e-4, 0)], profile, [(profile[-1, 0] + 1e-4, 0)])), [0, 0, 0], Y)

    def mouth(p):
        """Everything the head passes through between hover and cruise, and 10 mm round it."""
        turns = np.radians(np.linspace(-1, 91, 15))
        flat = [np.column_stack((p[:, 0] * math.cos(t) - p[:, 1] * math.sin(t), p[:, 0] * math.sin(t) + p[:, 1] * math.cos(t), np.zeros(len(p)))) for t in turns]
        return np.min([outline(q) for q in flat], axis=0) - mm(10)
    tube = carve(.010, both(mm(4), lambda p: boom(p + H), lambda p: p[:, 0] + .02), mouth)      # the boom ends at its mouth
    shape = blend(.030, tube, cheeks)
    shape = carve(.004, shape, cylinder((0, 0, 0), Z, .0815, .0608))
    whole = solid(shape, (-.330, -.075, -.090), (.055, .075, .090), .0074, 8)
    # the actuator's bracket: a foot on the boom's shoulder and two ears
    tx, ty = TRUNNION
    seat = blend(.012, box((tx, ty - .037, LINK_Z - .010), (.021, .0060, .030), edge=.0050),
                 box((tx, ty - .012, LINK_Z - .0205), (.0125, .026, .0038), edge=.0036),
                 box((tx, ty - .012, LINK_Z + .0205), (.0125, .026, .0038), edge=.0036))
    put("body", "white", to_scene(solid(seat, (tx - .03, -.01, .050), (tx + .03, .065, .130), .0042, 8), H), True)
    # the plain boom ahead of the bracket is this mesh's own; behind it the loft carries on
    plain = lambda p: np.abs(boom(p + H)) < 2e-5  # noqa: E731
    whole = keep(whole, ~(plain(whole.p) & (whole.p[:, 0] < -.168)))
    edge = plain(whole.p) & (whole.p[:, 0] < -.168)
    whole = Mesh(whole.p - whole.n * (edge * .0007)[:, None], whole.n, whole.uv, whole.f)
    put("body", "white", to_scene(whole, H), True)
    kit = Kit()
    for s in (1, -1):                                             # bush flanges in the cheeks, inside and out
        ring(kit, [(.031, 0), (.031, mm(2.5)), (.029, mm(3.5)), (.012, mm(3.5))], (0, 0, s * .080), Z * s, "titanium", 28)
        ring(kit, [(.033, 0), (.033, mm(2)), (.012, mm(2))], (0, 0, s * .062), -Z * s, "steel", 28)
    # the pivot's inboard nut, locked
    ring(kit, [(.019, 0), (.019, .0085), (.017, .0100), (.010, .0100)], (0, 0, -.0818), -Z, "steel", 6)
    ring(kit, [(.0105, 0), (.0105, .0135), (.009, .0150), (0, .0150)], (0, 0, -.0818), -Z, "titanium", 16)
    # the trunnion pins
    for s in (1, -1):
        ring(kit, [(.0082, 0), (.0082, .0034), (.0070, .0044), (0, .0044)], (tx, ty, LINK_Z + s * .0240), Z * s, "steel", 14)
    hexes(kit, (tx, ty - .0300, LINK_Z - .006), Y, .0165, 4, mm(5.5), phase=math.pi / 4)
    # actuator lead: from its connector into a grommet on the boom
    lead = K.spline([(tx - .036, ty - .012, LINK_Z + .004), (tx - .062, ty - .012, LINK_Z), (tx - .085, ty - .026, LINK_Z - .020), (tx - .100, ty - .020, LINK_Z - .046)], 5)
    kit.tube(lead, mm(6), "cable", 8)
    g = np.array([tx - .100, ty - .020, LINK_Z - .046])
    out = np.array([0, g[1], g[2]]) / math.hypot(g[1], g[2])
    ring(kit, [(mm(16), -mm(8)), (mm(16), mm(3)), (mm(11), mm(7)), (mm(6), mm(8))], g - out * mm(3), out, "rubber", 14)
    done("body", kit, True, shift(H))
    del hx


def to_scene(mesh, origin):
    return mesh.moved(shift(origin))


def head():
    """The head that drops down: flat-sided where it turns between the cheeks, round where it carries the motor."""
    H = np.array(G.HINGES[2])
    hub_y = G.HUB_ABOVE[2]
    base = hub_y - G.SPINNER_BASE
    profile = G.head_profile(hub_y)[:-1]
    top = .124
    width = lambda y: .0585 + (.12 - .0585) * G.smoothstep(.052, .150, y) ** 1.1  # noqa: E731
    shape = both(mm(11), turned(np.vstack((profile, [(profile[-1, 0] + .05, profile[-1, 1])])), [0, 0, 0], Y), distance(lambda p: np.abs(p[:, 2]) - width(p[:, 1])))
    m = solid(shape, (-.11, -.09, -.11), (.11, top + .004, .11), .0088)
    put("hinge_2", "white", to_scene(m, H), True)
    ys = np.array([top - .001, .132, .1370, .1375, .1395, .1400, .148, base - .0062])
    r = G.pchip(profile[:, 0], profile[:, 1], ys)
    r[3:5] -= mm(4)
    upper = G.revolve(np.column_stack((ys, r)), [0, 0, 0], Y, 48)
    dark = (np.abs(upper.p[:, 1] - .1385) < .00155)[upper.f].all(axis=1)
    put("hinge_2", "seam", to_scene(Mesh(upper.p, upper.n, upper.uv, upper.f[dark]).compact(), H), True)
    put("hinge_2", "white", to_scene(Mesh(upper.p, upper.n, upper.uv, upper.f[~dark]).compact(), H), True)
    kit = Kit()
    lip(kit, (0, 0, 0), base)
    for k in range(12):
        th = math.radians(15 + 30 * k)
        d = np.array([math.sin(th), 0, math.cos(th)])
        disc(kit, d * float(G.pchip(profile[:, 0], profile[:, 1], .1335)) + Y * .1335, d, mm(5), mm(.7), "alloy")
    ring(kit, [(.030, 0), (.030, mm(4)), (.012, mm(4))], (0, 0, .0575), Z, "titanium", 28)
    ring(kit, [(.030, 0), (.030, mm(4)), (.012, mm(4))], (0, 0, -.0575), -Z, "titanium", 28)
    ring(kit, [(.0155, -.080), (.0155, .0835), (.0140, .0835), (0, .0835)], (0, 0, 0), Z, "steel", 24)
    # crank on the pivot's outboard end
    eye = CRANK * np.array([math.cos(math.radians(135)), math.sin(math.radians(135))])

    outline = two_circles((0, 0), .0255, eye, .0130, 14)
    put("hinge_2", "alloy", to_scene(slab(outline, .0830, .0912, .0012), H), True)
    put("hinge_2", "seam", to_scene(G.fan(np.column_stack((two_circles(eye * .46, .0088, eye * .66, .0068, 8), np.full(16, .09135))), [0, 0, 1.]), H), True)
    ring(kit, [(.0190, 0), (.0190, .0080), (.0170, .0095), (.0100, .0095)], (0, 0, .0912), Z, "steel", 6)
    ring(kit, [(.0098, 0), (.0098, .0130), (.0085, .0145), (0, .0145)], (0, 0, .0912), Z, "titanium", 16)
    e = (eye[0], eye[1], 0)
    ring(kit, [(.0100, .0905), (.0100, .0935), (.0058, .0935)], e, Z, "steel", 14)
    ring(kit, [(.0058, .0905), (.0058, .1045), (.0095, .1045), (.0095, .1095), (.0080, .1108), (0, .1108)], e, Z, "steel", 12)
    done("hinge_2", kit, True, shift(H))


def link_ends(tilt):
    """(fixed, moving) of the starboard head's actuator, scene frame."""
    H = np.array(G.HINGES[2])
    a = math.radians(135 - tilt)
    return H + [*TRUNNION, LINK_Z], H + [CRANK * math.cos(a), CRANK * math.sin(a), LINK_Z]


ROD = .160                     # the rod, from its eye back into the screw tube
TUBE = (.014, .190)


def actuator():
    """The two bodies of the head's screw actuator, each about its own pin (+y to the other end), drawn as posed in hover."""
    fixed, moving = link_ends(0)
    along = moving - fixed
    kit = Kit()                                                   # body: gimbal block, screw tube, gearbox, motor
    kit.box((0, 0, 0), (.027, .032, .0290), "alloy", bevel=.004)
    ring(kit, [(.0165, .012), (.0165, .020), (.0128, .023), (.0128, TUBE[1] - .012)], (0, 0, 0), Y, "alloy", 20)
    ring(kit, [(.0128, TUBE[1] - .014), (.0148, TUBE[1] - .013), (.0148, TUBE[1] - .002), (.0135, TUBE[1]), (.0074, TUBE[1])], (0, 0, 0), Y, "titanium", 20)
    ring(kit, [(.0105, TUBE[1] - .001), (.0095, TUBE[1] + .003), (.0072, TUBE[1] + .003)], (0, 0, 0), Y, "rubber", 16)
    kit.box((-.012, -.022, 0), (.052, .016, .030), "alloy", bevel=.004)
    ring(kit, [(.0125, -.016), (.0138, -.014), (.0138, .044), (.0125, .047), (0, .047)], (-.030, 0, 0), Y, "jamb", 20)
    for y in (.004, .012, .020, .028, .036):                      # the motor's cooling rings
        ring(kit, [(.0138, y - .0012), (.0150, y - .0008), (.0150, y + .0008), (.0138, y + .0012)], (-.030, 0, 0), Y, "jamb", 20)
    ring(kit, [(.0062, 0), (.0062, .010), (.0050, .012), (0, .012)], (.012, -.030, .004), -Y, "steel", 10)
    hexes(kit, (-.012, -.0300, 0), -Y, .0130, 4, mm(4), phase=math.pi / 4)
    for s, node in ((1, "link_2_body"), (-1, "link_1_body")):
        o = fixed * [1, 1, s]
        for finish, mesh in kit_copy(kit).items():
            put(node, finish, mesh.moved(place(o, along * [1, 1, s])))
    kit = Kit()                                                   # rod: eye with its bearing, lock nut, chromed rod
    ring(kit, [(.0072, .006), (.0072, ROD)], (0, 0, 0), Y, "steel", 16)
    ring(kit, [(.0108, .0165), (.0108, .0235)], (0, 0, 0), Y, "titanium", 6)
    ring(kit, [(.0062, .0165), (.0108, .0165)], (0, 0, 0), Y, "titanium", 6)
    ring(kit, [(.0108, .0235), (.0062, .0235)], (0, 0, 0), Y, "titanium", 6)
    kit.revolve([(.0062, -.0052), (.0118, -.0052), (.0128, -.0040), (.0128, .0040), (.0118, .0052), (.0062, .0052)], "alloy", (0, 0, 0), Z, seg=22)
    for s, node in ((1, "link_2_rod"), (-1, "link_1_rod")):
        o = moving * [1, 1, s]
        for finish, mesh in kit_copy(kit).items():
            put(node, finish, mesh.moved(place(o, -along * [1, 1, s])))


def kit_copy(kit):
    """The kit's meshes, kept for a second use."""
    if not hasattr(kit, "_kept"):
        kit._kept = kit.meshes()
    return kit._kept


# ---------------------------------------------------------------- where wing, tail and booms meet the body

def body_fillets():
    G_door = G.DOOR

    def k(p):                       # full above, ahead of and behind the wing root; none under it, where the hatch's top runs
        x, up = p[:, 0], p[:, 1] - G.Wing.height(np.abs(p[:, 2]))
        nose = G.smoothstep(.200, .450, x)
        aft = 1 - G.smoothstep(G_door[0] - .12, G_door[0] - .02, x)
        return .004 + .054 * np.maximum.reduce((nose, aft, G.smoothstep(-.012, .016, up)))
    clear_of_hatch = lambda p: np.maximum.reduce((p[:, 1] - G_door[3] - .0035, G_door[0] - .006 - p[:, 0], p[:, 0] - G_door[1] - .006))  # noqa: E731
    # under the wing's nose, where it runs out to nothing in the corner, the strip is drawn finer
    corner = lambda p: np.minimum.reduce((p[:, 0] - .10, .315 - p[:, 0], G.Wing.height(np.abs(p[:, 2])) - p[:, 1]))  # noqa: E731
    for lo, hi, step, ratio, where in (((-.50, .93, -.022), (.42, 1.20, .47), .0064, .40, lambda p: -corner(p)),
                                       ((.12, 1.02, .22), (.33, 1.115, .43), .0026, .30, corner)):
        m = fillet(fuselage, wing, k, lo, hi, step, with_other=False, ratio=ratio, also=lambda p, w=where: np.minimum(clear_of_hatch(p), w(p)))
        m = dying(m, fuselage, wing, k)
        m, _ = G.split(m, -G.canopy_field(m.p) + .001)
        put("body", "white", m, True)
    # tail: its fairing ends where the ruddervator starts
    T = G.Tail
    span = T.TIP - T.ROOT
    clear = lambda p: np.maximum((T.SURFACE[0] - .004 - tail_place(p)[0]) * np.linalg.norm(span), ahead_of_flap(p, "tail"))  # noqa: E731
    kt = lambda p: .003 + .037 * G.smoothstep(-1.87, -1.70, p[:, 0])  # noqa: E731
    m = fillet(fuselage, tail, kt, (-1.90, .70, -.016), (-1.28, 1.05, .30), .0090, with_other=False, also=lambda p: np.minimum.reduce((clear(p), p[:, 1] - .79, p[:, 0] + 1.875)))
    put("body", "white", dying(m, fuselage, tail, kt), True)
    hz = G.HINGES[2][2]
    m = fillet(wing, boom, .034, (-.14, .98, hz - .13), (.45, 1.26, hz + .13), .0100, with_other=False, also=lambda p: p[:, 0] + .040)
    put("body", "white", closed(m, lambda p: np.minimum(wing(p), boom(p))), True)


# ---------------------------------------------------------------- control surface brackets, wicks

def canoes():
    """The hinge brackets' fairings, split about the hinge line: the front half stays with the wing."""
    W, T = G.Wing, G.Tail
    for (z0, z1), node in zip(W.SURFACES, ("wing_surface_5", "wing_surface_6", "wing_surface_4")):
        for f in (.16, .84):
            z = z0 + (z1 - z0) * f
            canoe(node, W.hinge(z), -Y, Z, .070 * W.frame(z)[1] / .5 + .012, .30 * W.frame(z)[1] * .62)
    _, _, _, up, along = T.frame(0)
    for t in (.24, .76):
        chord = T.frame(t)[1]
        flat = along - X * (along @ X)
        canoe("ruddervator_1", T.hinge(t), -up, flat / np.linalg.norm(flat), .050, .34 * chord * .60)


def canoe(node, h, down, across, front, rear, half=.0088, deep=.034):
    """One fairing: a slim keel below the hinge, its front half cut back so the rear one may turn 20 degrees."""
    a = np.linspace(0, math.pi, 9)

    def rows(xs, lean, end):
        out = []
        for i, s in enumerate(np.linspace(0, 1, xs)):
            shape = max(1 - s ** 2.4, 0) ** .75
            w, d = half * max(shape, .02), deep * (.30 + .70 * shape) if s < 1 else deep * .30
            y = d * np.sin(a)
            x0 = end + lean * y
            x = x0 + (s * (front if end > 0 else rear)) * (1 if end > 0 else -1)
            y = y + (0 if end > 0 else .0085 * s)                    # the surface is thin aft: the keel leaves through its lower skin
            out.append(h + np.outer(x, X) + np.outer(y, down) + np.outer(w * np.cos(a), across))
        return np.asarray(out)
    for where, P, face in (("body", rows(9, math.tan(math.radians(23)), .0105), -X), (node, rows(9, 0., 0.), X)):
        P = P if where == "body" else P + X * .0005
        put(where, "white", G.grid(P, outward=h + down * .010 + (X if where == "body" else -X) * .03), True)
        put(where, "white", G.fan(P[0], face), True)


def wicks():
    kit = Kit()
    W, T = G.Wing, G.Tail
    for z in (2.070, 2.609):                               # clear of the tail propellers as they tilt past the inner wing
        section = W.station(z)
        te = section[np.argmin(section[:, 0])]
        kit.tube([te + X * .006, te - X * .012], mm(3.2), "alloy", 6)
        kit.tube([te - X * .010, te - X * .034, te - X * .062 - Y * .003], [mm(1.7), mm(1.5), mm(1.0)], "seam", 5)
    section = T.station(.906)
    te = section[np.argmin(section[:, 0])]
    kit.tube([te + X * .020, te - X * .010], mm(3.2), "alloy", 6)
    kit.tube([te - X * .008, te - X * .060], mm(1.4), "seam", 5)
    done("body", kit, True)


# ---------------------------------------------------------------- landing gear

def wheel(kit, centre, radius, width, side, grooves=3):
    """A tyre with its grooves, a two-piece wheel with its tie bolts, hub cap and valve; `side` is the way out. A painted slip
    mark over the bead on either side shows it turning."""
    c, w, out = np.asarray(centre, float), width / 2, Z * side
    t = np.linspace(-math.pi / 2, math.pi / 2, 17)
    crown = [(radius - (1 - math.cos(a)) * w * .55, w * .93 * math.sin(a)) for a in t]
    profile = [(radius * .600, -w * .70), (radius * .645, -w * .87), (radius * .80, -w * .97)]
    for r, h in crown:
        profile.append((r, h))
    profile += [(radius * .80, w * .97), (radius * .645, w * .87), (radius * .600, w * .70)]
    seg = 48
    kit.revolve(profile, "tyre", c, Z, seg=seg)
    for g in np.linspace(-.42, .42, grooves):                     # grooves are drawn as dark bands sunk by the tread's edge
        r = radius - (1 - math.cos(math.asin(min(abs(g) / .93, 1)))) * w * .55
        kit.revolve([(r - .0012, g * w - .0020), (r + .00025, g * w - .0013), (r + .00025, g * w + .0013), (r - .0012, g * w + .0020)], "seam", c, Z, seg=seg)
    for s in (1, -1):
        kit.revolve([(radius * .615, w * .66), (radius * .625, w * .76), (radius * .595, w * .78), (radius * .555, w * .70), (radius * .515, w * .42),
                     (radius * .30, w * .34), (radius * .27, w * .60), (radius * .23, w * .68), (0, w * .68)], "alloy", c, Z * s, seg=36)
        hexes(kit, c + Z * s * w * .372, Z * s, radius * .405, 8, mm(6), phase=math.pi / 8)
        kit.revolve([(radius * .745, w * .956), (radius * .650, w * .896), (radius * .625, w * .816), (radius * .598, w * .800)], "cable", c, Z * s, seg=2, arc=(84, 96))
    kit.revolve([(radius * .20, w * .67), (radius * .19, w * .84), (radius * .16, w * .90), (0, w * .91)], "titanium", c, out, seg=20)
    hexes(kit, c + out * w * .82, out, radius * .175 * .72, 6, mm(3))
    kit.tube([c + X * radius * .50 + out * w * .42, c + X * radius * .505 + out * w * .86], mm(4), "steel", 6)


def main_gear():
    cx, cy, cz = G.MAIN_WHEEL
    top, knee = np.array([-.105, .400, .275]), np.array([-.125, .215, .455])
    axle = np.array([cx, cy + .004, cz - .066])
    t = np.linspace(0, 1, 60)[:, None]
    line = (1 - t) ** 2 * top + 2 * t * (1 - t) * knee + t ** 2 * axle
    radii = np.interp(t[:, 0], [0, .15, 1], [.096, .090, .052])
    section = G.rounded_strut(33, .25)
    leg = swept(line, radii, section[:-1], X)
    # the root's fairing belongs to the belly: dark, and it ends square to the leg
    m = fillet(fuselage, leg, .036, (-.25, .20, .12), (.03, .42, .47), .0095, also=lambda p: p[:, 2] - .13)
    stop = 15
    along = np.gradient(line, axis=0)[stop]
    along /= np.linalg.norm(along)
    m, _ = G.split(m, (m.p - line[stop]) @ along)
    proud = .0016 * G.smoothstep(-.035, -.010, (m.p - line[stop]) @ along)                 # its lip laps over the leg
    m = Mesh(m.p + m.n * proud[:, None], m.n, m.uv, m.f, m.c)
    put("body", "graphite", m, True)
    pick = np.r_[stop - 1, np.linspace(stop, 59, 11).round().astype(int)]
    last = np.gradient(line, axis=0)[-1]
    last /= np.linalg.norm(last)
    u = np.sin(np.linspace(0, math.pi / 2, 7))[1:]                                       # rounded off below the axle
    path = np.vstack((line[pick], line[-1] + np.outer(u * .016, last)))
    size = np.concatenate((radii[pick], radii[-1] * np.sqrt(np.maximum(1 - (u * .985) ** 2, 0)) ** .8))
    put("gear_main_R_piston", "white", G.tube(path, size * 1.002, section=section, lean=X), True)       # slides up into the fairing
    kit = Kit()
    c = np.array([cx, cy, cz])
    foot = [(0, -.090), (.0165, -.090), (.0205, -.0875), (.0215, -.083), (.0215, -.057), (.0200, -.0548), (.014, -.0548)]
    kit.revolve(foot, "white", c, Z, seg=30)                                             # the axle's housing in the leg's foot
    kit.revolve([(.0165, -.0560), (.0165, .0)], "steel", c, Z, seg=20)                    # axle
    kit.revolve([(.022, -.0500), (.0465, -.0500), (.0475, -.0492), (.0475, -.0440), (.0465, -.0432), (.022, -.0432)], "steel", c, Z, seg=40)   # brake disc
    kit.revolve([(.0245, -.0435), (.0245, -.024)], "titanium", c, Z, seg=24)             # disc bell
    a = math.radians(152)                                                                 # caliper, above and behind the axle
    d, s = np.array([math.cos(a), math.sin(a), 0]), np.array([-math.sin(a), math.cos(a), 0])
    axes = (Vector(d), Vector(s), Vector(Z))
    for z in (-.0555, -.0380):
        kit.box(tuple(c + d * .040 + Z * z), (.022, .036, .0085), "titanium", bevel=.0022, axes=axes)
    kit.box(tuple(c + d * .0525 + Z * -.0467), (.008, .032, .026), "titanium", bevel=.0020, axes=axes)
    for k in (-1, 1):
        hexes(kit, c + d * .043 + s * k * .010 + Z * -.0597, -Z, 0, 1, mm(5))
    kit.box(tuple(c + d * .030 + Z * -.0610), (.030, .015, .006), "alloy", bevel=.0015, axes=axes)
    # brake hose up the leg's trailing edge
    path = [c + d * .040 + s * .016 + Z * -.0570]
    for u in (.80, .62, .44, .30):
        i = int(u * 59)
        path.append(line[i] - X * (radii[i] * 1.0 + .0035))
    path.append(line[int(.20 * 59)] - X * .080)
    kit.tube(K.spline(path, 6), mm(4.2), "rubber", 8)
    for u in (.70, .40):
        i = int(u * 59)
        kit.box(tuple(line[i] - X * radii[i] * 1.0), (.009, .008, .010), "alloy", bevel=.001)
    done("gear_main_R_piston", kit, True)
    kit = Kit()
    wheel(kit, c, cy, .066, 1)
    done("gear_main_R_wheel", kit, True)


def nose_gear():
    cx, cy, _ = G.NOSE_WHEEL
    top = np.array([1.2600, .470, 0.])
    crown = np.array([cx - .010, cy + .136, 0.])
    d = (crown - top) / np.linalg.norm(crown - top)              # down the leg
    ahead = np.cross(Z, d) * (1 if np.cross(Z, d)[0] > 0 else -1)
    at = lambda s, f=0., z=0.: top + d * s + ahead * f + Z * z  # noqa: E731
    long = float(np.linalg.norm(crown - top))
    # a short fairing out of the belly, the oleo's outer cylinder below it
    line = top + d * np.linspace(0, .100, 40)[:, None]
    fairing = swept(line, np.linspace(.066, .056, 40), G.rounded_strut(33, .36, .09)[:-1], ahead)
    fairing = both(.010, fairing, lambda p: (p - top) @ d - .100)
    m = fillet(fuselage, fairing, .026, (1.16, .33, -.07), (1.36, .50, .07), .0070)
    put("body", "graphite", m)
    kit = Kit()
    kit.revolve([(.0215, .080), (.0215, .150), (.0235, .152), (.0235, .164), (.0205, .167), (.0140, .167)], "alloy", top, d, seg=26)
    kit.revolve([(.0140, .166), (.0160, .167), (.0150, .171), (.0125, .171)], "rubber", top, d, seg=20)
    piston = Kit()                                                # what rises under the collar, and steers with the links
    piston.revolve([(.0122, .160), (.0122, long)], "steel", top, d, seg=22)               # chromed
    # steering collar with its two actuators
    kit.revolve([(.0215, .112), (.0275, .114), (.0275, .134), (.0215, .136)], "titanium", top, d, seg=26)
    for s in (1, -1):
        kit.box(tuple(at(.124, .012, s * .030)), (.018, .014, .014), "titanium", bevel=.002, axes=(Vector(ahead), Vector(-d), Vector(Z)))
        kit.box(tuple(at(.124, -.034, s * .022)), (.012, .012, .024), "titanium", bevel=.002, axes=(Vector(ahead), Vector(-d), Vector(Z)))
        kit.tube([at(.124, -.040, s * .034), at(.124, -.036, s * .034), at(.124, -.010, s * .034), at(.124, -.008, s * .034)], [.0050, .0066, .0066, .0050], "alloy", 12)
        kit.tube([at(.124, -.010, s * .034), at(.124, .014, s * .034)], .0034, "steel", 10)
    # torque links behind the leg
    a, c, b = (np.array(p) for p in R.JOBY["links"])
    upper, lower = Kit(), Kit()
    for s in (1, -1):
        for link, p, q, w0, w1 in ((upper, a, b, .017, .007), (lower, c, b, .017, .007)):
            link.tube([p + Z * s * w0, q + Z * s * w1], [.0052, .0044], "alloy", 8)
    upper.tube([a - Z * .024, a + Z * .024], .0060, "steel", 10)
    upper.tube([b - Z * .013, b + Z * .013], .0058, "steel", 10)
    lower.tube([c - Z * .024, c + Z * .024], .0060, "steel", 10)
    done("gear_nose_link_upper", upper)
    done("gear_nose_link_lower", lower)
    # forged fork: crown block, two legs, axle lugs in one casting
    A = np.array([cx, cy, 0.])
    arms = []
    for s in (1, -1):
        w = Z * s * .0455
        arms.append(blend(.010, capsule(crown + d * .004, crown + d * .036 + w * .97, .0150, .0108),
                          capsule(crown + d * .036 + w * .97, A + w, .0108, .0094)))
        arms.append(cylinder(A + w, Z, .0170, .0068, mm(5)))
    block = cylinder(crown + d * .002, d, .0205, .017, mm(9))
    lugs = capsule(crown + d * .002, c + d * .004, .0100, .0080)
    m = solid(blend(.013, block, lugs, *arms), (1.20, cy - .02, -.060), (1.33, cy + .185, .060), .0062, 9)
    put("gear_nose_piston", "alloy", m)
    piston.revolve([(.0085, -.058), (.0085, .058)], "steel", A, Z, seg=16)
    for s in (1, -1):
        piston.revolve([(.0135, .0520), (.0135, .0580), (.0120, .0592), (0, .0592)], "steel", A, Z * s, seg=6)
    # taxi light on the collar
    l = at(.122, .036)
    kit.revolve([(.004, -.020), (.0150, -.012), (.0180, .000), (.0180, .010), (.0165, .012), (.0160, .008)], "graphite", l, X, seg=24)
    kit.revolve([(.0162, .0085), (.0120, .0105), (0, .0118)], "light_white", l, X, seg=24)
    kit.tube([at(.122, .020), l - X * .016], .0060, "titanium", 10)
    done("gear_nose_piston", piston)
    done("body", kit)
    kit = Kit()
    wheel(kit, (cx, cy, 0.), cy, .058, 1, grooves=3)
    done("gear_nose_wheel", kit)


# ---------------------------------------------------------------- small things on the fuselage

def skin_point(x, y=None, side=1, belly=None):
    """A point on the fuselage and its normal: on the side at height y, or on the keel (belly True) or crown line."""
    if belly is None:
        p = np.array([[x, y, side * float(G.skin_z(np.array([x]), np.array([y]))[0])]])
    else:
        lo, hi = (float(G.fuselage_section(x)[k]) for k in (0, 1))
        p = np.array([[x, lo if belly else hi, 0.]])
    return p[0], normals(_fuselage, p)[0]


def aerial(x, height, chord, belly, sweep=.35, finish="white"):
    p, n = skin_point(x, belly=belly)
    kit = Kit()
    tip = p + n * height - X * height * sweep
    body = G.tube(np.array([p - n * .006, p + n * height * .5 - X * height * sweep * .5, tip]), [chord, chord * .82, chord * .55],
                  section=G.strut_section(count=17, thickness=.17), lean=X)
    put("body", finish, body)
    m = place(p + n * .0004, n)
    foot = slot_outline(chord * 1.18, chord * .42, chord * .40, 6)[:-1]
    rows = [np.column_stack((foot[:, 0] * s, np.full(len(foot), h), foot[:, 1] * s)) for s, h in ((1., -.004), (1., .0008), (.94, .0022))]
    ring_ = np.asarray([np.vstack((r, r[:1])) for r in rows])
    base = Mesh.join([G.grid(ring_, outward=[0, -.02, 0], closed_v=True), G.fan(rows[-1], [0, 1, 0])])
    put("body", "jamb", base.moved(m))
    for k in range(6):
        a = math.radians(60 * k + 30)
        q = np.array([math.cos(a) * chord * .98, .0022, math.sin(a) * chord * .30, 1])
        disc(kit, (m @ q)[:3], n, mm(3.4), mm(.8), "steel")
    done("body", kit)


def body_details():
    for args in ((-.52, .062, .046, True), (.80, .046, .036, True), (-1.180, .074, .046, False)):
        aerial(*args)
    kit = Kit()
    for x in (.02, -.66):                                          # drain masts, cut on the slant
        p, n = skin_point(x, belly=True)
        q = p + Z * .035
        kit.tube([q - n * .004, q + n * .020 - X * .008, q + n * .034 - X * .022], mm(6), "alloy", 10)
        kit.tube([q + n * .0338 - X * .0216, q + n * .0342 - X * .0223], mm(4.4), "seam", 10)
    for x, z in ((.92, 0.), (-.60, .13), (-.60, -.13)):            # jacking points
        p, n = skin_point(x, belly=True)
        q = np.array([[x, p[1], z]])
        q = settle(fuselage, q, .02, 8)[0]
        n = normals(_fuselage, q[None])[0]
        kit.revolve([(.0165, -.002), (.0165, mm(1.8)), (.0150, mm(2.6)), (.0085, mm(2.6)), (.0070, -mm(2))], "alloy", q, n, seg=20)
        kit.revolve([(.0072, -mm(1.6)), (0, -mm(1.6))], "seam", q, n, seg=14)
    # anticollision beacon on the crown
    p, n = skin_point(-.86, belly=False)
    kit.revolve([(.0235, -.004), (.0235, .0022), (.0215, .0040), (.0190, .0040)], "alloy", p, n, seg=26)
    kit.revolve([(.0192, .0036), (.0186, .0110), (.0160, .0165), (.0110, .0200), (.0055, .0213), (0, .0216)], "light_red", p, n, seg=26)
    done("body", kit)
    side = Kit()
    # air data probes with their masts and heated heads
    p, n = skin_point(1.13, .497)
    m = p + n * .024
    side.revolve([(.0135, -.003), (.0135, .0012), (.0120, .0022), (.0050, .0022)], "alloy", p, n, seg=18)
    side.tube(K.spline([p + X * .002, p + n * .014 + X * .004, m + X * .016, m + X * .036], 5), [.0062] * 6 + [.0055] * 5 + [.0050] * 5, "alloy", 10)
    side.tube([m + X * .034, m + X * .076, m + X * .084], [.0048, .0042, .0032], "steel", 10)
    # static ports
    for x in (.98, 1.00):
        p, n = skin_point(x, .470)
        disc(side, p, n, mm(9), mm(.7), "steel", 14)
        disc(side, p + n * mm(.5), n, mm(2), mm(.4), "seam", 8)
    # latches of the charging port and the service door
    x0, x1, y0, y1, _ = G.SIDE_PANELS[0]
    for x in (x0 + .020, x1 - .020):
        p, n = skin_point(x, y0 + .010)
        u = np.cross(n, X)
        side.box(tuple(p), (mm(26), mm(12), mm(2.4)), "alloy", bevel=mm(.8), axes=(Vector(X), Vector(u), Vector(n)), seg=1)
    # the hatch's hinge covers, ahead of its forward edge
    for y, paint in ((.418, "graphite"), (.545, "white")):
        p, n = skin_point(G.DOOR[1] + .024, y)
        u = np.cross(n, X)
        P = []
        for a in np.linspace(0, math.pi, 9):
            r = math.sin(a)
            P.append([p + X * .0175 * math.cos(a) + u * .0110 * r * math.cos(b) + n * (.0062 * r * math.sin(b) - .0008) for b in np.linspace(0, math.pi, 9)])
        put("body", paint, G.grid(np.asarray(P), outward=p - n * .01), True)
    done("body", side, True)
    # the entry step's scuff plate on the hatch's sill
    xs = np.linspace(G.DOOR[0] + .05, G.DOOR[1] - .05, 16)
    edge = np.stack([np.column_stack((xs, np.full(16, G.DOOR[2] + .0022), G.skin_z(xs, np.full(16, G.DOOR[2])) - d)) for d in (.004, .045)])
    m = G.grid(edge, outward=[.07, G.DOOR[2] - .1, .33])
    put("body", "alloy", m, True)


# ---------------------------------------------------------------- occlusion and writing

def occlusion(rays=72, reach=.16, low=.42):
    """How open each point of the fittings is, by casting rays at everything drawn (rotors up), a little like the shade
    in a joint. Painted skins keep 1, so a fillet and the loft beside it stay one colour. A landing wheel turns, so it is
    shaded by itself."""
    lofted, _ = G.lofts()
    P, F, n = [], [], 0
    for parts in (lofted, {k: {f: Mesh.join(v) for f, v in by.items()} for k, by in OUT.items()}):
        for by in parts.values():
            for finish, m in by.items():
                if finish in ("glass_in", "marks"):
                    continue
                P.append(m.p)
                F.append(m.f + n)
                n += len(m.p)
    whole = BVHTree.FromPolygons(np.vstack(P).tolist(), np.vstack(F).tolist(), all_triangles=True)
    i = np.arange(rays) + .5
    r, a = np.sqrt(i / rays), i * math.pi * (3 - math.sqrt(5))
    local = np.column_stack((r * np.cos(a), r * np.sin(a), np.sqrt(1 - i / rays)))     # cosine-weighted, the same for every point
    for node, by in OUT.items():
        tree = whole
        if node.startswith("gear_") and node.endswith("_wheel"):
            m = Mesh.join([mesh for meshes in by.values() for mesh in meshes])
            tree = BVHTree.FromPolygons(m.p.tolist(), m.f.tolist(), all_triangles=True)
        for finish, meshes in by.items():
            if finish in ("white", "graphite") or finish.startswith("light"):
                continue
            for m in meshes:
                trial = np.where(np.abs(m.n[:, :1]) < .8, [[1., 0, 0]], [[0, 0, 1.]])
                u = np.cross(m.n, trial)
                u /= np.linalg.norm(u, axis=1, keepdims=True)
                v = np.cross(m.n, u)
                start = m.p + m.n * .0012
                shade = np.empty(len(m.p))
                for k in range(len(m.p)):
                    s, hit = Vector(start[k]), 0.
                    for d in (local[:, :1] * u[k] + local[:, 1:2] * v[k] + local[:, 2:] * m.n[k]).tolist():
                        h = tree.ray_cast(s, d, reach)[3]
                        if h is not None:
                            hit += 1 - (h / reach) ** 2
                    shade[k] = 1 - hit / rays
                m.c = low + (1 - low) * shade


def write(path):
    doc = {"asset": {"version": "2.0", "generator": "joby_s4_parts"}, "scene": 0, "scenes": [{"nodes": []}], "nodes": [], "meshes": [],
           "materials": [], "accessors": [], "bufferViews": []}
    blob = bytearray()

    def accessor(a, kind, code, target):
        blob.extend(b"\0" * (-len(blob) % 4))
        doc["bufferViews"].append({"buffer": 0, "byteOffset": len(blob), "byteLength": a.nbytes, "target": target})
        blob.extend(a.tobytes())
        out = {"bufferView": len(doc["bufferViews"]) - 1, "componentType": code, "count": len(a), "type": kind}
        if kind == "VEC3":
            out.update(min=a.min(0).tolist(), max=a.max(0).tolist())
        if code == 5121:
            out["normalized"] = True
        doc["accessors"].append(out)
        return len(doc["accessors"]) - 1
    names = sorted({f for by in OUT.values() for f in by})
    doc["materials"] = []
    for f in names:
        base, metal, rough, coat, glow = G.FITTINGS[f]
        doc["materials"].append({"name": f, "pbrMetallicRoughness": {"baseColorFactor": [*base, 1], "metallicFactor": metal, "roughnessFactor": rough}})
    count = {}
    for node, by in sorted(OUT.items()):
        prims = []
        for f in sorted(by):
            m = Mesh.join(by[f])
            shade = np.round(np.clip(m.c, 0, 1) * 255).astype(np.uint8)
            prims.append({"attributes": {
                "POSITION": accessor(m.p.astype("<f4"), "VEC3", 5126, 34962), "NORMAL": accessor(m.n.astype("<f4"), "VEC3", 5126, 34962),
                "COLOR_0": accessor(np.column_stack((shade, shade, shade, np.full(len(shade), 255, np.uint8))), "VEC4", 5121, 34962)},
                "indices": accessor(m.f.reshape(-1).astype("<u4"), "SCALAR", 5125, 34963), "material": names.index(f), "mode": 4})
            count[node] = count.get(node, 0) + len(m.f)
        doc["meshes"].append({"name": node, "primitives": prims})
        doc["nodes"].append({"name": node, "mesh": len(doc["meshes"]) - 1})
        doc["scenes"][0]["nodes"].append(len(doc["nodes"]) - 1)
    blob.extend(b"\0" * (-len(blob) % 4))
    doc["buffers"] = [{"byteLength": len(blob)}]
    text = json.dumps(doc, separators=(",", ":")).encode()
    text += b" " * (-len(text) % 4)
    Path(path).parent.mkdir(parents=True, exist_ok=True)
    with open(path, "wb") as f:
        f.write(struct.pack("<III", 0x46546C67, 2, 28 + len(text) + len(blob)))
        f.write(struct.pack("<II", len(text), 0x4E4F534A) + text + struct.pack("<II", len(blob), 0x004E4942) + blob)
    print("PARTS", sum(count.values()), json.dumps(count))


def main(path, shade=True):
    K.reset()
    turning = hub()
    for i in range(1, 7):
        a = .31 * i                                                # the blades' phase (build_joby_airframe.py)
        m = np.eye(4)
        m[:3, :3] = [[math.cos(a), 0, -math.sin(a)], [0, 1, 0], [math.sin(a), 0, math.cos(a)]]
        m[:3, 3] = np.array(G.HINGES[i]) + [0, G.HUB_ABOVE[i], 0]
        for finish, mesh in turning.items():
            put(f"rotor_{i}", finish, mesh.moved(m))
    pod("hinge_4", 4, .1290, .0640, None)
    pod("hinge_6", 6, .1230, .0560, None)
    fixed_joint(wing, 4, 2.440, 2.6640, .0700, lambda z: G.Wing.height(z) - .004, .034, G.Wing.SURFACES[-1][1])
    fixed_joint(tail, 6, .880, 1.0640, .0620, tail_height, .030, G.Tail.frame(G.Tail.SURFACE[1])[0][2])
    fork()
    head()
    actuator()
    body_fillets()
    canoes()
    wicks()
    main_gear()
    nose_gear()
    body_details()
    if shade:
        occlusion()
    write(path)


if __name__ == "__main__":
    argv = sys.argv[sys.argv.index("--") + 1:]
    main(argv[0], "--plain" not in argv)
