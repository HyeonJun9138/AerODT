"""The shared seat and a seated passenger in a light version, for cabins of six that are seen through a window.

  blender -b -t 1 --factory-startup --python-exit-code 1 -P nasa_cabin_light.py -- OUT.glb

The seat is the cockpit module's own (seat_parts.glb: leather, insert, stitch, belt, shell, metal, dark) with fewer
faces; the figure is built here from limbs with vertex colours. OUT.glb goes to
models/visual_assets/nasa_family/cabin_parts.glb; the seat's nodes keep their names, the figure is `occupant`.
"""
import math
import sys
from pathlib import Path

import bmesh
import bpy
import numpy as np

HERE = Path(__file__).resolve().parent
HOME = HERE.parents[2] / 'models/visual_assets/cockpit_module'
KEEP = {'leather': .170, 'insert': .20, 'stitch': 0, 'belt': .20, 'shell': .24, 'metal': .13, 'dark': .22}


def clean():
    bpy.ops.object.select_all(action='SELECT')
    bpy.ops.object.delete()


def lighten(ob, ratio):
    bpy.context.view_layer.objects.active = ob
    m = ob.modifiers.new('weld', 'WELD')
    m.merge_threshold = .0004
    bpy.ops.object.modifier_apply(modifier='weld')
    m = ob.modifiers.new('light', 'DECIMATE')
    m.ratio, m.use_collapse_triangulate = ratio, True
    bpy.ops.object.modifier_apply(modifier='light')
    ob.data.shade_smooth()
    return ob


TONE = {'skin': (.62, .40, .29), 'hair': (.035, .028, .024), 'coat': (.115, .165, .215), 'shirt': (.62, .64, .65), 'cloth': (.052, .058, .070), 'shoe': (.030, .026, .024)}


def tube(parts, tone, path, sizes, n=10, squash=1.0, ends=True):
    """A limb: rings of (across, deep) round a path of (x, y, z), metres, rounded over at both ends."""
    P = [np.array(q, float) for q in path]
    if ends:
        a, b = P[0] - P[1], P[-1] - P[-2]
        P = [P[0] + a / np.linalg.norm(a) * min(sizes[0]) * .7, *P, P[-1] + b / np.linalg.norm(b) * min(sizes[-1]) * .7]
        sizes = [tuple(v * .45 for v in sizes[0]), *sizes, tuple(v * .45 for v in sizes[-1])]
    v, f = [], []
    for i, (q, (w, d)) in enumerate(zip(P, sizes)):
        t = P[min(i + 1, len(P) - 1)] - P[max(i - 1, 0)]
        t /= np.linalg.norm(t)
        side = np.array([0, 0, 1.]) - t * t[2]
        side /= np.linalg.norm(side)
        fore = np.cross(side, t)
        v += [q + side * w * math.cos(k) + fore * d * math.sin(k) for k in np.linspace(0, 2 * math.pi, n, endpoint=False)]
    m = len(P)
    f = [(i * n + j, i * n + (j + 1) % n, (i + 1) * n + (j + 1) % n, (i + 1) * n + j) for i in range(m - 1) for j in range(n)]
    f += [tuple(range(n))[::-1], tuple((m - 1) * n + j for j in range(n))]
    parts.append((tone, v, f))


def ball(parts, tone, centre, radii, rows=8, n=12, lo=0.0, hi=1.0):
    """An ellipsoid, or a band of it from the top (0) to the bottom (1)."""
    v, f = [], []
    for t in np.linspace(lo * math.pi, hi * math.pi, rows + 1):
        s = max(math.sin(t), .02)
        v += [np.array(centre) + np.array(radii) * (s * math.cos(k), math.cos(t), s * math.sin(k)) for k in np.linspace(0, 2 * math.pi, n, endpoint=False)]
    f = [(i * n + j, i * n + (j + 1) % n, (i + 1) * n + (j + 1) % n, (i + 1) * n + j) for i in range(rows) for j in range(n)]
    parts.append((tone, v, f))


def figure():
    """Somebody of 1.75 m sitting on a seat 0.36 m high, hands in the lap; x ahead, y up from the floor, z to the right."""
    parts = []
    tube(parts, 'coat', [(-.02, .44, 0), (-.03, .56, 0), (-.05, .70, 0), (-.075, .86, 0), (-.085, .97, 0), (-.080, 1.035, 0)],
         [(.165, .115), (.160, .112), (.168, .118), (.195, .125), (.185, .098), (.085, .062)], 14)
    tube(parts, 'shirt', [(-.055, 1.02, 0), (-.050, 1.062, 0)], [(.064, .060), (.057, .054)], 10, ends=False)
    tube(parts, 'skin', [(-.055, 1.03, 0), (-.035, 1.13, 0)], [(.052, .050), (.050, .054)], 10, ends=False)
    ball(parts, 'skin', (-.005, 1.205, 0), (.096, .122, .076), 9, 14)
    tube(parts, 'skin', [(.080, 1.212, 0), (.093, 1.182, 0)], [(.007, .008), (.012, .010)], 6)
    ball(parts, 'hair', (-.019, 1.222, 0), (.104, .122, .086), 5, 14, 0, .46)
    ball(parts, 'hair', (-.040, 1.195, 0), (.080, .105, .083), 6, 12, .15, .80)
    for s in (1, -1):
        ball(parts, 'skin', (-.012, 1.198, s * .078), (.020, .030, .010), 4, 6)
        tube(parts, 'cloth', [(-.02, .455, s * .085), (.20, .475, s * .100), (.42, .490, s * .110), (.475, .440, s * .112), (.470, .28, s * .112), (.455, .11, s * .112)],
             [(.092, .088), (.086, .080), (.066, .062), (.060, .060), (.056, .058), (.044, .046)], 10)
        tube(parts, 'shoe', [(.425, .040, s * .114), (.52, .042, s * .118), (.655, .030, s * .124)], [(.040, .038), (.046, .040), (.040, .024)], 8)
        tube(parts, 'coat', [(-.080, .965, s * .185), (-.060, .86, s * .222), (-.020, .715, s * .238), (.075, .655, s * .215), (.205, .610, s * .120)],
             [(.058, .060), (.054, .054), (.048, .048), (.043, .043), (.034, .034)], 9)
        ball(parts, 'skin', (.245, .592, s * .095), (.052, .024, .036), 5, 8)
    verts, faces, colours, count = [], [], [], 0
    for tone, v, f in parts:
        verts += [(a, -c, b) for a, b, c in v]
        faces += [tuple(k + count for k in q) for q in f]
        colours += [TONE[tone] + (1,)] * len(v)
        count += len(v)
    me = bpy.data.meshes.new('occupant')
    me.from_pydata(verts, [], faces)
    layer = me.color_attributes.new('Color', 'FLOAT_COLOR', 'POINT')
    layer.data.foreach_set('color', np.array(colours, 'f').ravel())
    me.shade_smooth()
    ob = bpy.data.objects.new('occupant', me)
    bpy.context.collection.objects.link(ob)
    bm = bmesh.new()
    bm.from_mesh(me)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)              # every limb is closed: outside is outside
    bmesh.ops.triangulate(bm, faces=bm.faces)
    bm.to_mesh(me)
    bm.free()
    return ob


def main(out):
    clean()
    bpy.ops.import_scene.gltf(filepath=str(HOME / 'seat_parts.glb'))
    for ob in [o for o in bpy.context.scene.objects if o.type == 'MESH']:
        ratio = KEEP[ob.name]
        if not ratio:
            bpy.data.objects.remove(ob)
            continue
        lighten(ob, ratio)
        ob.data.materials.clear()
    figure()
    for ob in bpy.context.scene.objects:
        if ob.type == 'MESH':
            print('LIGHT', ob.name, len(ob.data.polygons))
    bpy.ops.export_scene.gltf(filepath=out, export_format='GLB', export_yup=True, export_apply=True, export_materials='NONE',
                              export_vertex_color='ACTIVE', export_all_vertex_colors=True, export_animations=False)


main(sys.argv[sys.argv.index('--') + 1])
