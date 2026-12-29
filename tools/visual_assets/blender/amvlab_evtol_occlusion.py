"""Bake the AMVLab eVTOL exterior's ambient occlusion, point by point (2026-12-29).

    python build_amvlab_airframe.py --bake shapes.npz
    blender -b -t 1 --factory-startup --python-exit-code 1 -P amvlab_evtol_occlusion.py -- shapes.npz occlusion.npz

Every scene of the first file ("<scene>|<material>": points, normals, triangles) is baked against itself only: the
standing airframe with its gear, one nacelle of each kind, a hub, a wheel of each kind, the actuator's two parts. What moves carries no shadow of what it moves
past. The result keeps the points' order (one byte each); build_amvlab_airframe.py writes it as the base colour's
multiplier (COLOR_0). It is pinned in the asset's source/ folder: bake again only when the shapes change.
"""
import sys
from pathlib import Path

import bpy
import numpy as np
from mathutils.kdtree import KDTree

sys.path.insert(0, str(Path(__file__).resolve().parent))
import aero_kit as K  # noqa: E402

REACH = .11                                     # how near something must stand to shade a point (scene units: 0.24 m)
FLOOR = {'hw': .42, 'white': .80, 'navy': .72, 'silver': .80, 'frame': .8}       # the deepest shade; paint shades little
BURIED = .35                                    # paint darker than this lies under another skin (a fairing's edge)


def unburied(points, shade):
    """One skin running under another takes the shade of the nearest open point there, so that no shadow marks the joint."""
    open_, buried = np.flatnonzero(shade >= BURIED), np.flatnonzero(shade < BURIED)
    if not len(open_) or not len(buried):
        return shade
    tree = KDTree(len(open_))
    for i in open_:
        tree.insert(points[i], int(i))
    tree.balance()
    shade = shade.copy()
    shade[buried] = [shade[tree.find(points[i])[1]] for i in buried]
    return shade


def bake(shapes, out):
    K.reset()
    scene = K.use_gpu()
    scene.cycles.samples = 384
    scene.cycles.seed = 7
    scene.world = bpy.data.worlds.new('w')
    scene.world.light_settings.distance = REACH
    scene.render.bake.target = 'VERTEX_COLORS'
    material = K.material('plain', '#808080')
    groups = {}
    for key in shapes.files:
        name, part, what = key.rsplit('|', 2)
        groups.setdefault(name, {}).setdefault(part, {})[what] = shapes[key]
    result = {}
    for name, parts in groups.items():
        objects = []
        for part, a in parts.items():
            me = bpy.data.meshes.new(f'{name}|{part}')
            me.from_pydata([(p[0], -p[2], p[1]) for p in a['p'].tolist()], [], a['f'].tolist())
            me.polygons.foreach_set('use_smooth', np.ones(len(me.polygons), bool))
            me.normals_split_custom_set_from_vertices([(n[0], -n[2], n[1]) for n in a['n'].tolist()])
            me.materials.append(material)
            colour = me.color_attributes.new('Color', 'FLOAT_COLOR', 'POINT')
            me.color_attributes.active_color = colour
            objects.append((part, K.link(bpy.data.objects.new(me.name, me))))
        for part, ob in objects:
            for other in bpy.context.scene.objects:
                other.select_set(other is ob)
            bpy.context.view_layer.objects.active = ob
            bpy.ops.object.bake(type='AO')
            data = ob.data.color_attributes['Color'].data
            c = np.empty(len(data) * 4, 'f')
            data.foreach_get('color', c)
            shade = np.clip(c.reshape(-1, 4)[:, 0], 0, 1)
            finish = part.split('/')[-1]
            if finish in ('white', 'navy', 'silver'):
                shade = unburied(parts[part]['p'], shade)
            low = FLOOR.get(finish, .8)
            result[f'{name}|{part}'] = np.round((low + (1 - low) * shade) * 255).astype(np.uint8)
            print(f'{name}|{part}: {len(shade)} points, mean {shade.mean():.3f}, least {shade.min():.3f}')
        for _, ob in objects:
            bpy.data.objects.remove(ob)
    np.savez_compressed(out, **result)


if __name__ == '__main__':
    args = sys.argv[sys.argv.index('--') + 1:]
    with np.load(args[0]) as stored:
        bake(stored, args[1])
