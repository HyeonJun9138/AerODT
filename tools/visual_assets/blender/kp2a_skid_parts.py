"""KP2A-SKID landing gear fittings, modelled in Blender.

    blender -b -t 1 --factory-startup --python-exit-code 1 -P kp2a_skid_parts.py -- <kp2a parts.glb> <skid parts.glb>

The skid tubes and the two cross-tubes are swept in tools/visual_assets/build_kp2a_skid_visual.py (they carry the brushed
metal's own texture directions); their lines are in tools/visual_assets/kp2a_skid_gear.py and are read here. This script
models what sits on them: the belly fairings that hold the cross-tubes, streamlined leg fairings, bolted saddles, the
replaceable wear shoes, the tube plugs and the maintenance step. File units and axes of the KP-2A.
"""
import math, sys
from pathlib import Path

import bmesh
import bpy
import numpy as np
from mathutils import Vector
from mathutils.bvhtree import BVHTree

HERE = Path(__file__).resolve().parent
sys.path[:0] = [str(HERE), str(HERE.parent)]
import aero_kit as kit                                                                       # noqa: E402
import kp2a_skid_gear as gear                                                                # noqa: E402
from glb_scene import accessor, read_glb                                                     # noqa: E402

BODY = "AeroDTExport_kari_kp2a_14_KP2A_Parts_KP2A_Body__skin"
UV_PER_UNIT = .20


def unit(v):
    v = np.asarray(v, float)
    return v / np.linalg.norm(v)


class Part(kit.Part):
    def finish(self, sharp=40.):
        self.bm.normal_update()
        for f in self.bm.faces:
            f.smooth = True
            for l in f.loops:
                c, n = l.vert.co, [abs(v) for v in f.normal]                   # x along, the face's own way across
                v = -c.y if n[2] >= n[1] else c.z
                l[self.uv].uv = (c.x * UV_PER_UNIT, 1 - v * UV_PER_UNIT)
        return self.object(sharp=sharp)


def wound(part, rows, mat, direction, close_v=False):
    """grid() with its faces turned so that the normal in the middle has a positive share of `direction`."""
    rows = np.asarray(rows)
    i, j = rows.shape[0] // 2, rows.shape[1] // 2
    before = len(part.bm.faces)
    part.grid(rows, mat, close_v=close_v)
    faces = list(part.bm.faces)[before:]
    part.bm.normal_update()
    f = min(faces, key=lambda f: (f.calc_center_median() - kit.g2b(rows[i, j])).length)
    if f.normal.dot(kit.g2b(direction)) < 0:
        bmesh.ops.reverse_faces(part.bm, faces=faces)


def body_tree(path):
    doc, raw = read_glb(Path(path))
    node = next(n for n in doc["nodes"] if n.get("name") == BODY)
    p = doc["meshes"][node["mesh"]]["primitives"][0]
    v = np.asarray(accessor(doc, raw, p["attributes"]["POSITION"]), float)
    f = np.asarray(accessor(doc, raw, p["indices"]), int).reshape(-1, 3)
    return BVHTree.FromPolygons([Vector(q) for q in v], [tuple(map(int, t)) for t in f])


def belly_fairing(part, tree, x0, m):
    """A shallow streamlined trough under the belly: the cross-tube lies in it on two bearers and flexes inside."""
    low = gear.CROSS_Y - gear.CROSS_R - .013
    s = np.sin(np.linspace(-math.pi / 2, math.pi / 2, 41))
    t = (1 - np.cos(np.linspace(0, math.pi, 23))) / 2
    rows = []
    for u in t:
        nose = .34
        w = (1 - (1 - u / nose) ** 2.2) ** .5 if u < nose else (1 - ((u - nose) / (1 - nose)) ** 2.3) ** .95
        row = []
        for q in s:
            chord = .205 * (1 - .42 * abs(q) ** 4)
            x, z = x0 + chord * (.44 - u), q * gear.FAIRING_HALF
            at = tree.ray_cast(Vector((x, 0, z)), Vector((0, 1, 0)))[0]
            end = max(1 - abs(q) ** 5, 0) ** .5
            row.append((x, at[1] + .0012 - (at[1] - low + .0012) * max(w, 0) * end, z))
        rows.append(row)
    wound(part, rows, m["slate"], (0, -1, 0))


def leg_fairing(part, path, m, side):
    """A two-piece streamlined sleeve on the straight of a leg, its trailing edge aft."""
    path = np.asarray(path)
    length = np.r_[0, np.cumsum(np.linalg.norm(np.diff(path, axis=0), axis=1))]
    along = np.linspace(gear.SLEEVE[0], gear.SLEEVE[1], 9) * length[-1]
    a = np.linspace(0, 2 * math.pi, 32, endpoint=False)
    rows = []
    centre = [np.array([np.interp(h, length, path[:, k]) for k in range(3)]) for h in along]
    for i, c in enumerate(centre):
        d = unit(centre[min(i + 1, 8)] - centre[max(i - 1, 0)])
        fwd = unit(np.array([1., 0, 0]) - d * d[0])
        out = np.cross(d, fwd)
        x = np.where(np.cos(a) > 0, .036 * np.cos(a), .066 * np.cos(a))
        y = .0265 * np.sin(a) * np.where(np.cos(a) > 0, 1., (1 - np.abs(np.cos(a)) ** 1.6) ** .35 * 1.)
        rows.append(c + np.outer(x, fwd) + np.outer(y, out))
    # rolled ends that close onto the tube
    first, last = rows[0], rows[-1]
    close = lambda ring, c, d, k: c + (ring - c) * k + d                                     # noqa: E731
    e0, e1 = unit(centre[0] - centre[1]), unit(centre[-1] - centre[-2])
    rows = [close(first, centre[0], e0 * .009, .62), close(first, centre[0], e0 * .006, .90)] + rows \
        + [close(last, centre[-1], e1 * .006, .90), close(last, centre[-1], e1 * .009, .62)]
    rows = np.asarray(rows)
    k = 8                                                                     # the flank a quarter turn from the nose
    wound(part, np.roll(rows, 16 - k, axis=1), m["white"], rows[len(rows) // 2, k] - centre[4], close_v=True)


def arc_shell(part, x0, x1, z, r0, r1, a0, a1, mat, seg=20):
    """Part of a pipe clip round a skid: inner radius r0, outer r1, from a0 to a1 degrees (0 up, 90 outboard)."""
    a = np.radians(np.linspace(a0, a1, seg))
    ring = lambda r: np.column_stack((gear.SKID_R + r * np.cos(a), z + r * np.sin(a)))       # noqa: E731
    outer, inner = ring(r1), ring(r0)
    chamfer = (r1 - r0) * .5
    prof = [(x0, inner), (x0, ring(r1 - chamfer)), (x0 + chamfer, outer), (x1 - chamfer, outer), (x1, ring(r1 - chamfer)), (x1, inner)]
    rows = np.array([np.column_stack((np.full(seg, x), p)) for x, p in prof])
    i = seg // 2
    wound(part, rows, mat, np.array([0, math.cos(a[i]), math.sin(a[i])]))
    for k in (0, -1):                                                         # the long edges
        d = np.array([0, -math.sin(a[k]), math.cos(a[k])]) * (-1 if k == 0 else 1)
        edge = np.array([[[x0, *inner[k]], [x1, *inner[k]]], [[x0, *outer[k]], [x1, *outer[k]]]])
        mid = np.array([[(edge[0, 0] + edge[1, 0]) / 2, (edge[0, 1] + edge[1, 1]) / 2]])
        wound(part, np.concatenate((edge[:1], mid, edge[1:])), mat, d)


def saddle(part, foot, side, m):
    """Upper and lower halves clamped round the skid with four bolts, and the socket the cross-tube is pinned in."""
    x, z = foot[0], foot[2]
    r = gear.SKID_R
    arc_shell(part, x - .056, x + .056, z, r - .002, r + .0060, -78, 78, m["steel"], 24)
    arc_shell(part, x - .050, x + .050, z, r - .002, r + gear.SHOE, 102, 258, m["steel"], 24)
    for s in (1, -1):
        part.box((x, r, z + s * (r + .0115)), (.112, .0150, .0200), m["steel"], bevel=.0025)
        for dx in (-.040, .040):
            for up in (1, -1):
                part.revolve([(.0060, 0), (.0060, .0044), (.0045, .0060), (0, .0060)], m["dark"],
                             (x + dx, r + up * .0074, z + s * (r + .0125)), (0, up, 0), seg=6)
    # the socket: a tapered collar standing on the upper half
    d = unit(gear.leg_direction())
    d = np.array([d[0], d[1], d[2] * side])
    base = np.array([x, r + .020, z])
    part.revolve([(gear.CROSS_R + .024, .002), (gear.CROSS_R + .013, .012), (gear.CROSS_R + .0075, .026), (gear.CROSS_R + .0068, .062),
                  (gear.CROSS_R + .0040, .066), (gear.CROSS_R - .001, .0665)], m["steel"], base, d, seg=28)
    pin = base + d * .046
    for s in (1, -1):
        part.revolve([(.0066, 0), (.0066, .0046), (.0050, .0062), (0, .0062)], m["dark"], pin + np.array([s * (gear.CROSS_R + .0060), 0, 0]),
                     (s, 0, 0), seg=12)


def boot(part, path, m):
    """The flexible boot where a leg leaves the belly fairing."""
    path = np.asarray(path)
    length = np.r_[0, np.cumsum(np.linalg.norm(np.diff(path, axis=0), axis=1))]
    at = lambda h: np.array([np.interp(h, length, path[:, k]) for k in range(3)])             # noqa: E731
    h = gear.BOOT * length[-1]
    d = unit(at(h + .01) - at(h - .01))
    prof, r = [], gear.CROSS_R
    for i in range(4):
        prof += [(r + .012 - i * .0022, i * .011), (r + .0065 - i * .0014, i * .011 + .0055)]
    part.revolve(prof + [(r + .0022, .044), (r - .001, .0445)], m["rubber"], at(h), d, seg=24)


def shoes(part, side, m):
    z = side * gear.SKID_Z
    for x0, x1 in gear.SHOES:
        arc_shell(part, x0, x1, z, gear.SKID_R - .001, gear.SKID_R + gear.SHOE, 96, 264, m["rubber"], 22)


def plugs(part, side, m):
    path = gear.skid_path(side)
    for end, near in ((path[-1], path[-2]), (path[0], path[1])):
        d = unit(np.subtract(end, near))
        r = gear.SKID_R
        part.revolve([(r + .0012, -.010), (r + .0016, 0.), (r * .985, .0075), (r * .82, .0155), (r * .48, .0205), (0, .0220)],
                     m["rubber"], end, d, seg=28)


def step(part, tread, path, side, m):
    """Maintenance step carried from the front leg by two arms, with a ribbed tread."""
    path = np.asarray(path)
    y = .245
    at = np.array([np.interp(-y, -path[:, 1], path[:, k]) for k in range(3)])
    c = np.array([at[0] - .165, y, at[2] + side * .012])
    part.box(tuple(c), (.200, .0090, .066), m["white"], bevel=.0035)
    tread.box(tuple(c + [0, .0052, 0]), (.186, .0026, .054), m["rubber"], bevel=.0009)
    for dx in np.linspace(-.080, .080, 9):
        tread.box(tuple(c + [dx, .0070, 0]), (.0052, .0022, .050), m["rubber"])
    for dy, dz in ((-.006, -.022), (-.006, .022)):
        a = c + [.092, dy, dz]
        b = np.array([at[0] - .004, y + dy, at[2] + dz * .35])
        part.tube([tuple(a - [.170, 0, 0]), tuple(a), tuple(b)], .0062, m["white"], seg=10)


def main():
    source, output = sys.argv[sys.argv.index("--") + 1:][:2]
    kit.reset()
    c = kit.material
    m = {"white": c("MI_CarPaint_White", (.84, .86, .88), 0, .36), "slate": c("KP2A_SKID_lower_slate", (.03, .05, .064), .3, .36),
         "steel": c("KP2A_brushed_steel", (.48, .54, .56), .82, .3), "dark": c("KP2A_brushed_steel", (.48, .54, .56), .82, .3),
         "rubber": c("KP2A_SKID_rubber", (.02, .021, .023), 0, .82)}
    tree = body_tree(source)
    fixed = Part("Flight_ground_datum__KP2A_SKID_leg_fairings")
    sleeves, clamps, rubber = (Part("KP2A_SKID_gear__" + n) for n in ("KP2A_SKID_leg_sleeves", "KP2A_SKID_saddles", "KP2A_SKID_wear_strips_and_saddles"))
    for x in gear.STRUT_X:
        belly_fairing(fixed, tree, x, m)
        for side in (1, -1):
            path = gear.leg_path(x, side)
            leg_fairing(sleeves, path, m, side)
            saddle(clamps, path[-1], side, m)
            boot(rubber, path, m)
            if x == max(gear.STRUT_X):
                step(sleeves, rubber, path, side, m)
    for side in (1, -1):
        shoes(rubber, side, m)
        plugs(rubber, side, m)
    for part in (fixed, sleeves, clamps, rubber):
        part.finish()
    count = kit.triangles()
    print("KP2A-SKID PARTS", sum(count.values()), dict(sorted(count.items())))
    bpy.context.view_layer.update()
    kit.export(str(Path(output)))


main()
