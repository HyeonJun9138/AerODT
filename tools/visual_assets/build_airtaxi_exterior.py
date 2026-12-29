"""The AirTaxi's exterior on its flight rig, and the light exterior drawn from afar.

  python tools/visual_assets/build_airtaxi_exterior.py [--check] [--base RIG.glb] [--preview FOLDER]

The parts are modelled in Blender by blender/airtaxi_parts.py and pinned beside the aircraft as
source/exterior_parts.glb and source/exterior_parts_far.glb. This step needs no Blender: it takes the rig as it stands
(cabin, seats, people and cockpit are copied, not touched), takes the exterior off its nodes, puts the pinned parts
on, and writes near model, far model and the record. Run on its own output it writes the same bytes, which is what
--check and the tests hold it to; a rig whose cabin was rebuilt goes in with --base.

Everything painted is one material, AirTaxi_Paint, whose picture is a palette plus the livery (airtaxi_finishes.py);
occlusion is in COLOR_0. The blades and their sweeps are apart, for the turning rotor's shutter (rotor_spin.js).
"""
import argparse
import copy
import hashlib
import json
import math
import os
import sys
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
import airtaxi_finishes as finishes  # noqa: E402
from blender import airtaxi_skin  # noqa: E402  (the hull; its Blender-only part is not used here)
from glb_scene import COMPONENTS, accessor, read_glb, world_matrices  # noqa: E402
from split_rotor_nodes import write_glb  # noqa: E402

VERSION = 'airtaxi_exterior_20261229'
TOOL = 'tools/visual_assets/build_airtaxi_exterior.py'
FOLDER = Path(__file__).resolve().parents[2] / 'models/visual_assets/aircraft/civilian/projectairsim_airtaxi'
NEAR, FAR = 'flight_projectairsim_airtaxi_cabin_model.glb', 'flight_projectairsim_airtaxi_exterior_lod_model.glb'
PARTS, FAR_PARTS = 'source/exterior_parts.glb', 'source/exterior_parts_far.glb'
PAINT, GLASS, BLADE, SWEEP = 'AirTaxi_Paint', 'AirTaxi_Glass', 'AirTaxi_Blade', 'AirTaxi_Rotor_sweep'
EXTERIOR = {PAINT, GLASS, BLADE, SWEEP}
FRAME = 'AeroDTExport_00_Frame'
# rig node: (the starboard part it is made of, mirrored?)
SHROUDS = {'AeroDTExport_01_Shroud_FL': ('AeroDTExport_03_Shroud_FR', True), 'AeroDTExport_03_Shroud_FR': ('AeroDTExport_03_Shroud_FR', False),
           'AeroDTExport_05_Shroud_RL': ('AeroDTExport_07_Shroud_RR', True), 'AeroDTExport_07_Shroud_RR': ('AeroDTExport_07_Shroud_RR', False)}
# propeller node: (shutter channel, turn about +Y); the part is drawn counter-clockwise, the mirror image is clockwise
PROPS = {'AeroDTExport_02_Prop_FL': (0, -1), 'AeroDTExport_04_Prop_FR': (1, 1), 'AeroDTExport_06_Prop_RL': (2, 1), 'AeroDTExport_08_Prop_RR': (3, -1)}
PROP_PART = 'AeroDTExport_04_Prop_FR'
DOORS = {'Ground_door_right': 'AirTaxi_entry_panel_right', 'Ground_door_left': 'AirTaxi_entry_panel_left'}
TRIM = ('detailed_cabin_20260923_lining', 'Cockpit_KP2A_static')   # cabin sheets that may stand out of the hull
BLADES = 5
SWEEP_RINGS = (.146, .165, .19, .22, .26, .31, .37, .44, .52, .60, .68, .75, .81, .845, .865, .872)
SWEEP_SEGMENTS, SWEEP_SCALE, SWEEP_MOST, SWEEP_GAIN = 60, 1e-6, .42, 1.5
SWEEP_TONE = (.062, .065, .070)
MIRROR = np.array([1., 1., -1.])
sha = lambda data: hashlib.sha256(data).hexdigest()


def materials():
    """The four exterior materials; textures 0 and 1 are the palette and its surface picture. The paint shows its front
    only: every part is closed or has a face for each side, and Cesium lights the back of a two-sided face turned round."""
    paint = {'name': PAINT,
             'pbrMetallicRoughness': {'baseColorTexture': {'index': 0}, 'metallicRoughnessTexture': {'index': 1}},
             'extensions': {'KHR_materials_clearcoat': {'clearcoatFactor': 1.0, 'clearcoatTexture': {'index': 1}, 'clearcoatRoughnessFactor': .06}}}
    return [paint,
            {'name': GLASS, 'alphaMode': 'BLEND', 'doubleSided': True,
             'pbrMetallicRoughness': {'baseColorFactor': [.82, .87, .90, .12], 'roughnessFactor': .12, 'metallicFactor': 0}},
            {'name': BLADE, 'alphaMode': 'BLEND', 'pbrMetallicRoughness': copy.deepcopy(paint['pbrMetallicRoughness'])},
            {'name': SWEEP, 'alphaMode': 'BLEND', 'doubleSided': True,
             'pbrMetallicRoughness': {'baseColorFactor': [1, 1, 1, 1], 'metallicFactor': 0, 'roughnessFactor': .65}}]


class Parts:
    """The pinned parts as arrays: node name -> [(finish, points, normals, colours, picture coordinates, triangles)]."""

    def __init__(self, path):
        self.sha256 = sha(path.read_bytes())
        doc, blob = read_glb(path)
        world, self.nodes = world_matrices(doc), {}
        for i, node in enumerate(doc['nodes']):
            if 'mesh' not in node:
                continue
            m, out = world[i], []
            for p in doc['meshes'][node['mesh']]['primitives']:
                a = {k: accessor(doc, blob, v) for k, v in p['attributes'].items()}
                name = doc['materials'][p['material']]['name'].removeprefix('fin_')
                points = a['POSITION'] @ m[:3, :3].T + m[:3, 3]
                shade = a['COLOR_0'][:, :3] if 'COLOR_0' in a else np.ones((len(points), 3))
                out.append((name, points, a['NORMAL'] @ np.linalg.inv(m[:3, :3]), shade, a['TEXCOORD_0'],
                            accessor(doc, blob, p['indices']).reshape(-1, 3).astype(np.int64)))
            self.nodes[node['name']] = out

    def under(self, rig, only=lambda part: True):
        return [p for name in sorted(self.nodes) if name.split('__')[0] == rig and only(name.split('__')[1]) for p in self.nodes[name]]


class File:
    """A glTF file being written: accessors in the order they are asked for, nothing left over."""

    def __init__(self, base=None):
        self.doc = {'asset': {'version': '2.0', 'generator': 'AeroDT ' + Path(TOOL).name}, 'scene': 0, 'scenes': [{'nodes': []}], 'nodes': [],
                    'meshes': [], 'materials': materials(), 'textures': [{'sampler': 0, 'source': 0}, {'sampler': 0, 'source': 1}],
                    'images': [], 'samplers': [{'magFilter': 9729, 'minFilter': 9987, 'wrapS': 33071, 'wrapT': 33071}],
                    'accessors': [], 'bufferViews': [], 'buffers': [{'byteLength': 0}], 'extensionsUsed': ['KHR_materials_clearcoat']}
        self.blob = bytearray()
        for data in finishes.pictures():
            self.doc['images'].append({'bufferView': self.view(data), 'mimeType': 'image/png'})

    def view(self, data, target=None):
        self.blob.extend(b'\0' * (-len(self.blob) % 4))
        self.doc['bufferViews'].append({'buffer': 0, 'byteOffset': len(self.blob), 'byteLength': len(data), **({'target': target} if target else {})})
        self.blob.extend(data)
        return len(self.doc['bufferViews']) - 1

    def put(self, values, kind, normalized=False, bounds=False, index=False):
        values = np.ascontiguousarray(values)
        code = {'float32': 5126, 'uint16': 5123, 'uint32': 5125, 'uint8': 5121}[values.dtype.name]
        record = {'bufferView': self.view(values.tobytes(), 34963 if index else 34962), 'componentType': code, 'count': len(values), 'type': kind}
        if normalized:
            record['normalized'] = True
        if bounds:
            record |= {'min': [float(v) for v in values.min(0)], 'max': [float(v) for v in values.max(0)]}
        self.doc['accessors'].append(record)
        return len(self.doc['accessors']) - 1

    def surface(self, parts, frame, material, mirror=False, tag=None):
        """One primitive from every part of `parts`, its points put into the node whose world matrix is `frame`."""
        P, N, C, U, T, count = [], [], [], [], [], 0
        for name, p, n, shade, uv, t in parts:
            if mirror:
                p, n, t = p * MIRROR, n * MIRROR, t[:, ::-1]
            if name != 'decal' and name in finishes.FINISHES:
                uv = np.tile(finishes.cell(name), (len(p), 1))
            P.append(p), N.append(n), C.append(shade), U.append(uv), T.append(t + count)
            count += len(p)
        P, N, C, U, T = (np.concatenate(v) for v in (P, N, C, U, T))
        back = np.linalg.inv(frame)
        P, N = P @ back[:3, :3].T + back[:3, 3], N @ frame[:3, :3]
        N /= np.maximum(np.linalg.norm(N, axis=1, keepdims=True), 1e-12)
        P, N = P.astype(np.float32), np.round(N, 4).astype(np.float32)
        P[np.abs(P) < 1e-7] = 0
        C = np.round(np.column_stack([C, np.ones(len(C))]) * 255).astype(np.uint8)
        U = np.round(np.clip(U, 0, 1) * 65535).astype(np.uint16)
        rows = np.column_stack([P.view(np.uint32), (N + 0.).view(np.uint32), C, U]).astype(np.int64)
        _, first, where = np.unique(rows, axis=0, return_index=True, return_inverse=True)
        order = np.argsort(first)
        rank = np.empty(len(order), np.int64)
        rank[order] = np.arange(len(order))
        keep, T = first[order], rank[where.reshape(-1)][T]
        T = T[(T[:, 0] != T[:, 1]) & (T[:, 1] != T[:, 2]) & (T[:, 2] != T[:, 0])]
        # flat ones carry nothing
        e = P[keep][T].astype(float)
        T = T[np.linalg.norm(np.cross(e[:, 1] - e[:, 0], e[:, 2] - e[:, 0]), axis=1) > 1e-12]
        a = {'POSITION': self.put(P[keep], 'VEC3', bounds=True), 'NORMAL': self.put(N[keep] + 0., 'VEC3')}
        if material != GLASS:
            a |= {'COLOR_0': self.put(C[keep], 'VEC4', normalized=True), 'TEXCOORD_0': self.put(U[keep], 'VEC2', normalized=True)}
        if tag is not None:
            a['TEXCOORD_1'] = self.put(np.tile(np.float32([tag, -1]), (len(keep), 1)), 'VEC2')
        wide = np.uint32 if len(keep) > 65535 else np.uint16
        return {'attributes': a, 'indices': self.put(T.reshape(-1).astype(wide), 'SCALAR', index=True),
                'material': [PAINT, GLASS, BLADE, SWEEP].index(material), 'mode': 4}

    def mesh(self, name, primitives):
        self.doc['meshes'].append({'name': name, 'primitives': primitives})
        return len(self.doc['meshes']) - 1


def sweep_shape(parts):
    """What five blades cover on each ring of the sweep: (angle of a chord's middle from its blade's own azimuth,
    share of the circle), measured on the blades themselves (drawn counter-clockwise, one of them along +x)."""
    edges = []
    for _, p, _, _, _, t in parts:
        q = p[np.concatenate([t[:, [0, 1]], t[:, [1, 2]], t[:, [2, 0]]])]
        edges.append(q)
    q = np.concatenate(edges)
    r = np.hypot(q[..., 0], q[..., 2])
    angle = np.arctan2(q[..., 2], q[..., 0])
    ours = (np.abs(angle) < math.pi / BLADES).all(1)
    r, angle = r[ours], angle[ours]
    middle, share = [], []
    for ring in SWEEP_RINGS:
        ring = min(max(ring, r.min() + .004), r.max() - .002)
        a = (r.min(1) <= ring) & (r.max(1) >= ring)
        f = (ring - r[a, 0]) / np.where(r[a, 1] == r[a, 0], 1, r[a, 1] - r[a, 0])
        at = angle[a, 0] + f * (angle[a, 1] - angle[a, 0])
        middle.append((at.min() + at.max()) / 2), share.append((at.max() - at.min()) * BLADES / (2 * math.pi))
    return np.array(middle), np.array(share)


def sweeps(file, blades, at, height):
    """The parked sweep of each rotor: one annulus shared by all four, and each its own TEXCOORD_1, its channel's tag
    plus where every point lies behind the nearer blade as a point on a circle of .45 round (tag, 1)."""
    local = [(n, p - at, *rest) for n, p, *rest in blades]
    middle, share = sweep_shape(local)
    angle = np.linspace(0, 2 * math.pi, SWEEP_SEGMENTS, endpoint=False)
    points = np.array([[(r * math.cos(a), height, r * math.sin(a)) for a in angle] for r in SWEEP_RINGS]).reshape(-1, 3)
    k = np.arange(len(points)).reshape(len(SWEEP_RINGS), -1)
    a, b, c, d = k[:-1], np.roll(k[:-1], -1, 1), k[1:], np.roll(k[1:], -1, 1)
    faces = np.concatenate([np.stack([a, b, c], -1).reshape(-1, 3), np.stack([b, d, c], -1).reshape(-1, 3)])
    alpha = np.minimum(SWEEP_MOST, SWEEP_GAIN * share)
    alpha[0] = 0
    colour = np.column_stack([np.tile(SWEEP_TONE, (len(points), 1)), np.repeat(alpha, SWEEP_SEGMENTS)])
    shared = {'POSITION': file.put(points.astype(np.float32), 'VEC3', bounds=True),
              'NORMAL': file.put(np.tile(np.float32([0, 1, 0]), (len(points), 1)), 'VEC3'),
              'COLOR_0': file.put(colour.astype(np.float32), 'VEC4'),
              'TEXCOORD_0': file.put(np.zeros((len(points), 2), np.uint16), 'VEC2', normalized=True)}    # glTF numbers sets from 0
    indices, out = file.put(faces.reshape(-1).astype(np.uint16), 'SCALAR', index=True), {}
    theta, ring = np.arctan2(points[:, 2], points[:, 0]), np.repeat(np.arange(len(SWEEP_RINGS)), SWEEP_SEGMENTS)
    for node, (channel, turn) in PROPS.items():
        phase = turn * BLADES * (theta - turn * middle[ring])
        tag = 2 * channel + 3
        uv = np.column_stack([tag + .45 * np.cos(phase), 1 + .45 * np.sin(phase)]).astype(np.float32)
        out[node] = {'attributes': {**shared, 'TEXCOORD_1': file.put(uv, 'VEC2')}, 'indices': indices, 'material': 3, 'mode': 4}
    return out


def dress(file, parts, rig, near):
    """The exterior's meshes on the rig: {node name: mesh index}, and the blade and sweep children of each propeller."""
    world = {rig['nodes'][i].get('name'): m for i, m in world_matrices(rig).items()}
    painted = lambda ps: [p for p in ps if p[0] != GLASS]
    clear = lambda ps: [p for p in ps if p[0] == GLASS]
    out = {}
    for node, rig_name in [(FRAME, FRAME)] + [(panel, door) for door, panel in DOORS.items()]:
        ps = parts.under(rig_name)
        out[node] = file.mesh(node, [file.surface(painted(ps), world[node], PAINT), file.surface(clear(ps), world[node], GLASS)])
    hub, blades = parts.under(PROP_PART, lambda k: k == 'hub'), parts.under(PROP_PART, lambda k: k == 'blades')
    centre = world[PROP_PART][:3, 3]
    for node, (source, mirror) in SHROUDS.items():
        ps = [p for p in parts.under(source)]
        prims = ps
        if not near:                                # from afar a round spinner may as well stand still: a draw fewer each
            home = world[source][:3, 3] - centre
            prims = ps + [(n, p + home, *rest) for n, p, *rest in hub]
        out[node] = file.mesh(node, [file.surface(prims, world[node], PAINT, mirror)])
    swept, children = sweeps(file, blades, centre, .012), {}
    base = world[PROP_PART]
    hubs, blade_shapes = {}, {}
    for node, (channel, turn) in PROPS.items():
        flat = np.eye(4)
        flat[:3, 3] = base[:3, 3] * (1, 1, turn)
        if turn not in blade_shapes:
            blade_shapes[turn] = file.surface(blades, flat, BLADE, turn < 0)
            if near:
                hubs[turn] = file.mesh('AirTaxi_hub_' + ('ccw' if turn > 0 else 'cw'), [file.surface(hub, flat, PAINT, turn < 0)])
        shape = copy.deepcopy(blade_shapes[turn])
        count = file.doc['accessors'][shape['attributes']['POSITION']]['count']
        shape['attributes']['TEXCOORD_1'] = file.put(np.tile(np.float32([2 * channel + 3, -1]), (count, 1)), 'VEC2')
        if near:
            out[node] = hubs[turn]
        children[node] = [{'name': node + '_blades', 'mesh': file.mesh(node + '_blades', [shape])},
                          {'name': node + '_motion_blur', 'mesh': file.mesh(node + '_motion_blur', [swept[node]]), 'scale': [SWEEP_SCALE] * 3}]
    return out, children


def trimmed(rig, blob):
    """Cabin sheets cut off at the skin. The boarding cabin's side linings and an overhead panel were drawn on past the
    fuselage and stood out of it by up to 0.34 m as drawn; what is outside the hull goes, the rest stays as it is.
    A sheet that is already inside is left alone, so this changes nothing the second time.
    Returns {(mesh, primitive): {attribute: values}} with 'indices'."""
    body, world, out = airtaxi_skin.Body(), world_matrices(rig), {}
    for i, node in enumerate(rig['nodes']):
        if 'mesh' not in node or i not in world or not node.get('name', '').startswith(TRIM):
            continue
        for k, prim in enumerate(rig['meshes'][node['mesh']]['primitives']):
            if rig['materials'][prim['material']]['name'] in EXTERIOR:
                continue
            m = world[i]
            height = lambda p: body.height(p @ m[:3, :3].T + m[:3, 3])
            kinds = {a: rig['accessors'][j] for a, j in prim['attributes'].items()}
            values = {a: accessor(rig, blob, j) for a, j in prim['attributes'].items()}
            faces = accessor(rig, blob, prim['indices']).reshape(-1, 3).astype(int)
            over = height(values['POSITION']) > -.004
            hit = over[faces].any(1)
            if not hit.any():
                continue
            names, widths = list(values), [values[a].shape[1] for a in values]
            table = np.column_stack([values[a] for a in names])
            at, wide = names.index('POSITION'), np.cumsum([0, *widths])
            soup = table[faces[hit]]
            place = slice(wide[at], wide[at] + 3)
            for _ in range(8):                          # small enough that the cut follows the skin
                side = np.linalg.norm(soup[:, :, place] - soup[:, [1, 2, 0]][:, :, place], axis=2)
                far = side.max(1) > .05
                if not far.any():
                    break
                turn = side[far].argmax(1)
                t = np.take_along_axis(soup[far], ((turn[:, None] + np.arange(3)) % 3)[:, :, None], 1)
                middle = (t[:, 0] + t[:, 1]) / 2
                soup = np.concatenate([soup[~far], np.stack([t[:, 0], middle, t[:, 2]], 1), np.stack([middle, t[:, 1], t[:, 2]], 1)])
            kept = []
            for t, h in zip(soup, height(soup[:, :, place].reshape(-1, 3)).reshape(-1, 3) + .010):
                ring = []
                for a in range(3):
                    b = (a + 1) % 3
                    if h[a] <= 0:
                        ring.append(t[a])
                    if (h[a] <= 0) != (h[b] <= 0):
                        ring.append(t[a] + (t[b] - t[a]) * h[a] / (h[a] - h[b]))
                kept += [(ring[0], ring[j], ring[j + 1]) for j in range(1, len(ring) - 1)]
            flat = np.concatenate([table[faces[~hit]].reshape(-1, table.shape[1]), np.array(kept).reshape(-1, table.shape[1])])
            _, first, where = np.unique(np.round(flat, 6), axis=0, return_index=True, return_inverse=True)
            order = np.argsort(first)
            rank = np.empty(len(order), int)
            rank[order] = np.arange(len(order))
            rows, tri = flat[first[order]], rank[where.reshape(-1)].reshape(-1, 3)
            tri = tri[(tri[:, 0] != tri[:, 1]) & (tri[:, 1] != tri[:, 2]) & (tri[:, 2] != tri[:, 0])]
            fresh = {}
            for j, a in enumerate(names):
                v, acc = rows[:, wide[j]:wide[j + 1]], kinds[a]
                kind = COMPONENTS[acc['componentType']]
                if a == 'NORMAL':
                    v = v / np.maximum(np.linalg.norm(v, axis=1, keepdims=True), 1e-9)
                fresh[a] = ((np.round(v * np.iinfo(kind).max) if acc.get('normalized') else v).astype(kind), acc['type'], bool(acc.get('normalized')))
            out[node['mesh'], k] = {'attributes': fresh, 'indices': tri.reshape(-1).astype(np.uint32 if len(rows) > 65535 else np.uint16)}
    return out


def references(material):
    """Every texture reference inside a material."""
    found = []

    def walk(value, key=''):
        if isinstance(value, dict):
            if key.lower().endswith('texture') and 'index' in value:
                found.append(value)
            for k, v in value.items():
                walk(v, k)
    walk(material)
    return found


def carry(file, rig, blob, keep, cut):
    """Copy a rig's nodes and the meshes `keep` lets through; everything they use follows, nothing else does."""
    moved = {'accessor': {}, 'material': {}, 'texture': {}, 'image': {}, 'sampler': {}, 'mesh': {}}
    doc = file.doc

    def view(index):
        v = rig['bufferViews'][index]
        start = v.get('byteOffset', 0)
        new = file.view(blob[start:start + v['byteLength']], v.get('target'))
        if 'byteStride' in v:
            doc['bufferViews'][new]['byteStride'] = v['byteStride']
        return new
    views = {}

    def take(kind, index, make):
        if index not in moved[kind]:
            moved[kind][index] = make(index)
        return moved[kind][index]

    def shared_view(index):
        if index not in views:
            views[index] = view(index)
        return views[index]

    def new_accessor(i):
        doc['accessors'].append({**rig['accessors'][i], 'bufferView': shared_view(rig['accessors'][i]['bufferView'])})
        return len(doc['accessors']) - 1

    def new_image(i):
        doc['images'].append({**rig['images'][i], 'bufferView': shared_view(rig['images'][i]['bufferView'])})
        return len(doc['images']) - 1

    def new_sampler(i):
        doc['samplers'].append(rig['samplers'][i])
        return len(doc['samplers']) - 1

    def new_texture(i):
        t = dict(rig['textures'][i])
        t['source'] = take('image', t['source'], new_image)
        if 'sampler' in t:
            t['sampler'] = take('sampler', t['sampler'], new_sampler)
        doc['textures'].append(t)
        return len(doc['textures']) - 1

    def new_material(i):
        m = copy.deepcopy(rig['materials'][i])
        for r in references(m):
            r['index'] = take('texture', r['index'], new_texture)
        for name in m.get('extensions', {}):
            if name not in doc['extensionsUsed']:
                doc['extensionsUsed'] = sorted([*doc['extensionsUsed'], name])
        doc['materials'].append(m)
        return len(doc['materials']) - 1

    def new_mesh(i):
        mesh = copy.deepcopy(rig['meshes'][i])
        numbered = [(k, p) for k, p in enumerate(mesh['primitives']) if keep(rig['materials'][p['material']]['name'])]
        mesh['primitives'] = [p for _, p in numbered]
        for k, p in numbered:
            if (i, k) in cut:
                new = cut[i, k]
                p['attributes'] = {a: file.put(v, kind, normal, bounds=a == 'POSITION') for a, (v, kind, normal) in new['attributes'].items()}
                p['indices'] = file.put(new['indices'], 'SCALAR', index=True)
                p['material'] = take('material', p['material'], new_material)
                continue
            p['attributes'] = {k: take('accessor', v, new_accessor) for k, v in p['attributes'].items()}
            p['indices'] = take('accessor', p['indices'], new_accessor)
            p['material'] = take('material', p['material'], new_material)
        if not mesh['primitives']:
            return None
        doc['meshes'].append(mesh)
        return len(doc['meshes']) - 1
    ours = {i for i, n in enumerate(rig['nodes']) if n.get('name', '').startswith('AeroDTExport_') and n['name'].endswith(('_blades', '_motion_blur'))}
    left = [i for i in range(len(rig['nodes'])) if i not in ours]
    number = {old: new for new, old in enumerate(left)}
    for i in left:
        node = copy.deepcopy(rig['nodes'][i])
        if 'mesh' in node:
            mesh = take('mesh', node.pop('mesh'), new_mesh)
            if mesh is not None:
                node['mesh'] = mesh
        if 'children' in node:
            node['children'] = [number[c] for c in node['children'] if c in number]
            if not node['children']:
                del node['children']
        doc['nodes'].append(node)
    doc['scenes'] = [{**scene, 'nodes': [number[i] for i in scene['nodes'] if i in number]} for scene in rig['scenes']]
    doc['scene'] = rig.get('scene', 0)


def put_on(file, meshes, children):
    at = {}
    for i, node in enumerate(file.doc['nodes']):
        if node.get('name') in at and node['name'] in meshes:
            raise SystemExit(f"{node['name']}: more than one")
        at[node.get('name')] = i
    for name, mesh in meshes.items():
        node = file.doc['nodes'][at[name]]
        if 'mesh' in node:
            raise SystemExit(f'{name}: still carries something')
        node['mesh'] = mesh
    for name, new in children.items():
        for node in new:
            file.doc['nodes'].append(node)
            file.doc['nodes'][at[name]].setdefault('children', []).append(len(file.doc['nodes']) - 1)


def near_model(rig, blob, parts):
    file = File()
    meshes, children = dress(file, parts, rig, True)
    carry(file, rig, blob, lambda material: material not in EXTERIOR, trimmed(rig, blob))
    put_on(file, meshes, children)
    return file


def far_model(rig, parts):
    """The paint and the glazing alone, from the light parts, on the rig's own moving nodes; no cabin."""
    file = File()
    names = {n.get('name'): n for n in rig['nodes']}
    for name in [FRAME, *SHROUDS, *PROPS, *DOORS]:
        node = {k: copy.deepcopy(v) for k, v in names[name].items() if k in ('name', 'translation', 'rotation', 'scale', 'matrix')}
        file.doc['nodes'].append(node)
        file.doc['scenes'][0]['nodes'].append(len(file.doc['nodes']) - 1)
    for door, panel in DOORS.items():
        node = {k: copy.deepcopy(v) for k, v in names[panel].items() if k in ('name', 'translation', 'rotation', 'scale', 'matrix')}
        file.doc['nodes'].append(node)
        next(n for n in file.doc['nodes'] if n['name'] == door)['children'] = [len(file.doc['nodes']) - 1]
    # every node of the far file stands where the rig has it: the rig's parents of these are the scene itself
    put_on(file, *dress(file, parts, rig, False))
    return file


def write(file, path):
    write_glb(path, file.doc, file.blob)
    return path.read_bytes()


def drawn(doc):
    """(primitives, triangles) a file holds; a mesh several nodes share counts once, as in the asset records."""
    prims = [p for m in doc['meshes'] for p in m['primitives']]
    return len(prims), sum(doc['accessors'][p['indices']]['count'] // 3 for p in prims)


def build(folder, base=None):
    meta = json.loads((FOLDER / 'asset.json').read_bytes())
    rig, blob = read_glb(Path(base) if base else FOLDER / meta['flight_visual']['path'])
    parts, light = Parts(FOLDER / PARTS), Parts(FOLDER / FAR_PARTS)
    near, far = near_model(rig, blob, parts), far_model(rig, light)
    folder.mkdir(parents=True, exist_ok=True)
    a, b = write(near, folder / NEAR), write(far, folder / FAR)
    return meta, near, far, a, b, parts, light


def record(meta, near, far, a, b, parts, light):
    flight = meta['flight_visual']
    flight |= {'path': NEAR, 'sha256': sha(a), 'bytes': len(a), 'distant_path': FAR, 'distant_sha256': sha(b), 'distant_bytes': len(b),
               'distant_articulated': True, 'distant_rotor_exposure': True}
    draws, count = drawn(near.doc)
    flight['exterior'] = {'version': VERSION, 'tool': TOOL, 'modelled_by': 'tools/visual_assets/blender/airtaxi_parts.py', 'parts': PARTS,
                          'parts_sha256': parts.sha256, 'primitives': draws, 'triangles': count,
                          'note': 'Exterior modelled anew on the ProjectAirSim AirTaxi\'s proportions: fuselage skin fitted to the original, '
                                  'glazing frames, doors, roof cowl and inlet, aerofoil arms with bearing housings and rotary tilt actuators, '
                                  'four ducted fans of one five-blade row and seven vanes, fin with rudder line, skids, lights and services. '
                                  'Rig nodes, pivots, turning directions, door cut, skid contact and overall size are the original\'s.'}
    draws, count = drawn(far.doc)
    flight['exterior_lod'] = {'version': VERSION, 'tool': TOOL, 'source': NEAR, 'source_sha256': sha(a), 'parts': FAR_PARTS,
                              'parts_sha256': light.sha256, 'primitives': draws, 'triangles': count, 'nodes': len(far.doc['nodes']),
                              'materials': sorted(m['name'] for m in far.doc['materials']),
                              'note': 'The same exterior from light parts, on the rig\'s own moving nodes; no cabin, people or cockpit.'}
    rotors = flight['rotors']
    rotors['note'] = ('The four tilting propellers: one row of five blades each, radius 0.872 (1.288 m drawn) in a duct of 0.880. A spin is a '
                      'rotation about the disc\'s own Y applied inside the node, which leaves the node\'s own placement alone. Directions are the '
                      'ones declared for the rotor actuators in the vehicle model package this was exported from, '
                      'models/packages/vehicles/air/tiltrotor_uam/aerodt_airtaxi/model.jsonc. Blades and their shutter sweeps are children of '
                      'their own (rotor_spin.js).')
    for node in rotors['nodes']:
        channel, turn = PROPS[node['name']]
        if node['turn'] != turn:
            raise SystemExit('the record turns a propeller the other way')
        node |= {'blade_node': node['name'] + '_blades', 'blur_node': node['name'] + '_motion_blur', 'exposure_channel': channel}
    if 'cabin_fit' in flight:                       # fit_cockpit_module.py worked on this same file before
        flight['cabin_fit'] |= {'rig_sha256': sha(a), 'rig_bytes': len(a)}
    flight['cabin_refit']['written'] |= {'path': NEAR, 'sha256': sha(a), 'bytes': len(a), 'exterior_added_by': TOOL}
    return meta


def save(meta):
    path = FOLDER / 'asset.json'
    old = path.read_bytes().decode('utf-8')
    eol = '\r\n' if '\r\n' in old else '\n'
    text = json.dumps(meta, ensure_ascii=False, indent=2).replace('\n', eol) + (eol if old.endswith('\n') else '')
    spare = path.with_suffix('.json.new')
    spare.write_bytes(text.encode('utf-8'))
    os.replace(spare, path)


def main():
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument('--check', action='store_true', help='write nothing; exit 1 unless the library holds exactly this')
    p.add_argument('--base', help='take cabin and rig from this file instead of the published near model')
    p.add_argument('--preview', help='write the two models to this folder and leave the library alone')
    a = p.parse_args()
    import tempfile
    with tempfile.TemporaryDirectory() as spare:
        meta, near, far, x, y, parts, light = build(Path(a.preview or spare), a.base)
        facts = {'near': [len(x), *drawn(near.doc)], 'far': [len(y), *drawn(far.doc)], 'sha256': [sha(x), sha(y)]}
        if a.check:
            ok = x == (FOLDER / NEAR).read_bytes() and y == (FOLDER / FAR).read_bytes()
            now = json.dumps(meta, sort_keys=True)
            ok = ok and json.dumps(record(meta, near, far, x, y, parts, light), sort_keys=True) == now
            print(json.dumps({'ok': ok, **facts}))
            return 0 if ok else 1
        if not a.preview:
            for name, data in ((NEAR, x), (FAR, y)):
                (FOLDER / (name + '.new')).write_bytes(data)
                os.replace(FOLDER / (name + '.new'), FOLDER / name)
            save(record(meta, near, far, x, y, parts, light))
    print(json.dumps(facts))
    return 0


if __name__ == '__main__':
    sys.exit(main())
