"""A NASA reference aircraft from its modelled parts: near, far and compact model, record and pictures.

  python tools/visual_assets/build_nasa_aircraft.py ASSET [--parts FOLDER] [--check] [--preview FOLDER] [--pictures]

  --parts     take parts.glb, parts_far.glb and parts_compact.glb from this folder and pin them in source/ first
  --check     write nothing; exit 1 unless the library holds exactly what the pinned parts give
  --preview   write the three models to this folder and leave the library alone
  --pictures  also draw thumbnail.jpg and practice.webp again (headless Edge)

The parts are modelled in Blender (blender/nasa_family.py with blender/nasa_specs/ASSET.py) and pinned beside the
aircraft as source/parts*.glb; source/rig.json holds the nodes of the original with their places. nasa_rigs.py says
which part goes on which node. This step needs no Blender and writes the same bytes every time.

Materials: NASA_Livery_body is the plain skin, NASA_Livery_paint every other finish through one palette picture
(nasa_finishes.py), NASA_Blade the same for blades that fade into their sweep (rotor_spin.js), NASA_Glazing, the
lights, and in the cabin the three of the shared cockpit module. Occlusion is in COLOR_0. See LIBRARY.md of the run
that made it, or the docstrings of the files named here, for adding an aircraft.
"""
import argparse
import copy
import hashlib
import json
import math
import os
import subprocess
import sys
import tempfile
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
import cockpit_layout as L  # noqa: E402
import cockpit_module as module  # noqa: E402
import nasa_finishes as finishes  # noqa: E402
from bake_cockpit_footwell import bake  # noqa: E402
from glb_scene import accessor, read_glb, world_matrices  # noqa: E402
from nasa_rigs import RIGS  # noqa: E402
from refine_nasa_airframes import LIVERIES  # noqa: E402
from split_rotor_nodes import write_glb  # noqa: E402
from trailing_gear import articulate  # noqa: E402

VERSION = 'nasa_remodel_20261229'
GEAR = 'nasa_landing_gear_20261230'
TOOL = 'tools/visual_assets/build_nasa_aircraft.py'
ROOT = Path(__file__).resolve().parents[2]
SHELF = ROOT / 'models/visual_assets/aircraft/civilian'
FAMILY = ROOT / 'models/visual_assets/nasa_family/cabin_parts.glb'
NEAR, FAR, COMPACT = 'model.glb', 'flight_{}_exterior_lod_model.glb', 'flight_{}_compact_model.glb'
FLOWN = 'flight_{}_model.glb'                                       # the near model again, under the name the asset schema asks of a flown file
PARTS = ('source/parts.glb', 'source/parts_far.glb', 'source/parts_compact.glb')
RIG = 'source/rig.json'
BODY, PAINT, GLASS, BLADE, SWEEP = 'NASA_Livery_body', 'NASA_Livery_paint', 'NASA_Glazing', 'NASA_Blade', 'NASA_Rotor_sweep'
LIGHTS = {'NASA_Light_Red': (1, .16, .08), 'NASA_Light_Green': (.11, 1, .35), 'NASA_Light_White': (1, .97, .91)}
SWEEP_RINGS, SWEEP_SEGMENTS, SWEEP_SCALE, SWEEP_MOST, SWEEP_GAIN, SWEEP_TONE = 11, 44, 1e-6, .42, 1.5, (.062, .065, .070)
FOOT = .3048
# a part drawn about its hub in hover, laid down to cruise: forward -> down, up -> forward, starboard stays
DOWN = np.array([[0., 1, 0], [-1, 0, 0], [0, 0, 1]])


def lay(world):
    """(hub, turn) of a rotor node: the shortest turn that takes a part drawn about +y to the node's own shaft, +y of the
    node. A tilting rotor that rests in cruise gets DOWN, a lifting rotor stays as drawn, a canted one leans."""
    d = world[:3, 1] / np.linalg.norm(world[:3, 1])
    if d[0] > 1 - 1e-5:
        return world[:3, 3], DOWN
    if d[1] > 1 - 1e-6:
        return world[:3, 3], np.eye(3)
    v = np.cross((0, 1, 0), d)
    k = np.array([[0, -v[2], v[1]], [v[2], 0, -v[0]], [-v[1], v[0], 0]])
    return world[:3, 3], np.eye(3) + k + k @ k / (1 + d[1])


sha = lambda data: hashlib.sha256(data).hexdigest()


class Parts:
    """The pinned parts as arrays: object name -> [(finish, points, normals, colours, triangles)], metres."""

    def __init__(self, path):
        self.sha256 = sha(Path(path).read_bytes())
        doc, blob = read_glb(path)
        world, self.nodes, self.hinges = world_matrices(doc), {}, {}
        for i, node in enumerate(doc['nodes']):
            if 'mesh' not in node:
                group, _, what = node['name'].partition('__hinge_')
                if what:                                           # one end of a control surface's hinge
                    self.hinges.setdefault(group, {})[int(what)] = world[i][:3, 3]
                continue
            m, out = world[i], []
            for p in doc['meshes'][node['mesh']]['primitives']:
                a = {k: accessor(doc, blob, v) for k, v in p['attributes'].items()}
                name = doc['materials'][p['material']]['name'].removeprefix('fin_') if 'material' in p else node['name']
                points = a['POSITION'] @ m[:3, :3].T + m[:3, 3]
                shade = a['COLOR_0'][:, :3] if 'COLOR_0' in a else np.ones((len(points), 3))
                out.append((name, points, a['NORMAL'] @ np.linalg.inv(m[:3, :3]), shade,
                            accessor(doc, blob, p['indices']).reshape(-1, 3).astype(np.int64)))
            self.nodes[node['name']] = out

    def group(self, group, part=None):
        return [p for name in sorted(self.nodes) if name.split('__')[0] == group and (part is None or name.split('__')[1].startswith(part))
                for p in self.nodes[name]]


class File:
    """A glTF file being written."""

    def __init__(self, livery):
        self.doc = {'asset': {'version': '2.0', 'generator': 'AeroDT ' + Path(TOOL).name}, 'scene': 0, 'scenes': [{'nodes': []}], 'nodes': [],
                    'meshes': [], 'materials': [], 'textures': [{'sampler': 0, 'source': 0}, {'sampler': 0, 'source': 1}],
                    'images': [], 'samplers': [{'magFilter': 9729, 'minFilter': 9729, 'wrapS': 33071, 'wrapT': 33071}],
                    'accessors': [], 'bufferViews': [], 'buffers': [{'byteLength': 0}], 'extensionsUsed': ['KHR_materials_clearcoat']}
        self.blob, self.at, self.livery = bytearray(), {}, livery
        for data in finishes.pictures(livery):
            self.doc['images'].append({'bufferView': self.view(data), 'mimeType': 'image/png'})

    def material(self, name):
        for i, m in enumerate(self.doc['materials']):
            if m['name'] == name:
                return i
        coat = lambda **more: {'KHR_materials_clearcoat': {'clearcoatFactor': 1.0, 'clearcoatRoughnessFactor': .06, **more}}
        flat = lambda c, metal, rough: {'baseColorFactor': [round(float(v), 6) for v in (*c, 1)][:4], 'metallicFactor': metal, 'roughnessFactor': rough}
        pictures = {'baseColorTexture': {'index': 0}, 'metallicRoughnessTexture': {'index': 1}}
        if name == BODY:
            _, metal, rough, _ = finishes.FINISHES['body']
            m = {'pbrMetallicRoughness': flat([finishes.linear(v) for v in finishes.rgb('body', self.livery)], metal, rough), 'extensions': coat()}
        elif name == PAINT:
            m = {'pbrMetallicRoughness': pictures, 'extensions': coat(clearcoatTexture={'index': 1})}
        elif name == BLADE:
            m = {'alphaMode': 'BLEND', 'pbrMetallicRoughness': pictures}
        elif name == GLASS:
            m = {'alphaMode': 'BLEND', 'pbrMetallicRoughness': {'baseColorFactor': [.0045, .0065, .0085, .74], 'metallicFactor': 0, 'roughnessFactor': .05},
                 'extensions': coat()}
        elif name == SWEEP:
            m = {'alphaMode': 'BLEND', 'doubleSided': True, 'pbrMetallicRoughness': flat((1, 1, 1), 0, .65)}
        elif name == 'AeroDT_Occupant':
            m = {'pbrMetallicRoughness': flat((1, 1, 1), 0, .82)}
        else:
            m = {'pbrMetallicRoughness': flat(LIGHTS[name], 0, .25), 'emissiveFactor': list(LIGHTS[name])}
        self.doc['materials'].append({'name': name, **m})
        return len(self.doc['materials']) - 1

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

    def surface(self, parts, material, tag=None):
        """One primitive of [(finish, points, normals, colours, triangles)] already in the node's own frame."""
        textured = material in (PAINT, BLADE)
        P, N, C, U, T, count = [], [], [], [], [], 0
        for name, p, n, shade, t in parts:
            P.append(p), N.append(n), C.append(shade), T.append(t + count)
            U.append(np.tile(finishes.cell(name) if textured else (0, 0), (len(p), 1)))
            count += len(p)
        P, N, C, U, T = (np.concatenate(v) for v in (P, N, C, U, T))
        N = N / np.maximum(np.linalg.norm(N, axis=1, keepdims=True), 1e-12)
        P, N = P.astype(np.float32), np.round(N, 4).astype(np.float32) + np.float32(0)
        P[np.abs(P) < 1e-7] = 0
        C = np.round(np.column_stack([np.clip(C, 0, 1), np.ones(len(C))]) * 255).astype(np.uint8)
        U = np.round(np.clip(U, 0, 1) * 65535).astype(np.uint16)
        rows = np.column_stack([P.view(np.uint32), N.view(np.uint32), C, U]).astype(np.int64)
        _, first, where = np.unique(rows, axis=0, return_index=True, return_inverse=True)
        order = np.argsort(first)
        rank = np.empty(len(order), np.int64)
        rank[order] = np.arange(len(order))
        keep, T = first[order], rank[where.reshape(-1)][T]
        T = T[(T[:, 0] != T[:, 1]) & (T[:, 1] != T[:, 2]) & (T[:, 2] != T[:, 0])]
        e = P[keep][T].astype(float)
        T = T[np.linalg.norm(np.cross(e[:, 1] - e[:, 0], e[:, 2] - e[:, 0]), axis=1) > 1e-11]          # flat ones carry nothing
        used, T = np.unique(T, return_inverse=True)
        keep, T = keep[used], T.reshape(-1, 3)
        a = {'POSITION': self.put(P[keep], 'VEC3', bounds=True), 'NORMAL': self.put(N[keep], 'VEC3')}
        if material not in LIGHTS and material != GLASS:
            a['COLOR_0'] = self.put(C[keep], 'VEC4', normalized=True)
        if textured:
            a['TEXCOORD_0'] = self.put(U[keep], 'VEC2', normalized=True)
        prim = {'attributes': a, 'indices': self.put(T.reshape(-1).astype(np.uint32 if len(keep) > 65535 else np.uint16), 'SCALAR', index=True),
                'material': self.material(material), 'mode': 4}
        return self.tagged(prim, tag) if tag is not None else prim

    def tagged(self, prim, channel):
        """The same draw with a rotor's shutter channel on it."""
        prim = copy.deepcopy(prim)
        count = self.doc['accessors'][prim['attributes']['POSITION']]['count']
        prim['attributes']['TEXCOORD_1'] = self.put(np.tile(np.float32([2 * channel + 3, -1]), (count, 1)), 'VEC2')
        return prim

    def painted(self, parts, split=False):
        """Primitives of a mixed bag of finishes; split: the skin in its own plain material."""
        out = []
        groups = {}
        for p in parts:
            kind = p[0] if p[0] == GLASS or p[0] in LIGHTS else BODY if split and p[0] == 'body' else PAINT
            groups.setdefault(kind, []).append(p)
        for kind in (BODY, PAINT, GLASS, *LIGHTS):
            if kind in groups:
                out.append(self.surface(groups[kind], kind))
        return out

    def mesh(self, name, primitives):
        self.doc['meshes'].append({'name': name, 'primitives': primitives})
        return len(self.doc['meshes']) - 1

    def node(self, node, parent=None):
        self.doc['nodes'].append(node)
        i = len(self.doc['nodes']) - 1
        self.at[node['name']] = i
        if parent is None:
            self.doc['scenes'][0]['nodes'].append(i)
        else:
            self.doc['nodes'][self.at[parent]].setdefault('children', []).append(i)
        return i

    def world(self, name):
        return world_matrices(self.doc)[self.at[name]]


# ---------------------------------------------------------------- the rig

def pin_rig(asset, source):
    """source/rig.json: the nodes nasa_rigs keeps, where the original has them, without meshes."""
    doc, _ = read_glb(Path(source))
    keep = RIGS[asset]['keep']
    names = [n.get('name') for n in doc['nodes']]
    parent = {c: i for i, n in enumerate(doc['nodes']) for c in n.get('children', [])}
    out = []
    for i, node in enumerate(doc['nodes']):
        if node.get('name') not in keep:
            continue
        up = parent.get(i)
        while up is not None and names[up] not in keep:
            up = parent.get(up)
        place = {k: node[k] for k in ('translation', 'rotation', 'scale') if k in node}
        out.append({'name': node['name'], 'parent': None if up is None else names[up], **place})
    missing = set(keep) - {n['name'] for n in out}
    if missing:
        raise SystemExit(f'{asset}: the original has no {sorted(missing)}')
    order, done = [], {None}
    while len(order) < len(out):
        for n in out:
            if n['parent'] in done and n['name'] not in done:
                order.append(n), done.add(n['name'])
    path = SHELF / asset / RIG
    path.parent.mkdir(exist_ok=True)
    path.write_bytes((json.dumps({'source_sha256': sha(Path(source).read_bytes()), 'nodes': order}, indent=1) + '\n').encode())


def tree(file, asset):
    """The rig's nodes in the file."""
    rig = json.loads((SHELF / asset / RIG).read_bytes())
    local = {}
    for n in rig['nodes']:
        node = {k: v for k, v in n.items() if k != 'parent'}
        local[n['name']] = {k: v for k, v in node.items() if k != 'name'}
        file.node(node, n['parent'])
    for name, (parent, like) in RIGS[asset]['hang'].items():
        place = copy.deepcopy(local[like]) if like else {}
        file.node({'name': name, **place}, parent)


def laid(parts, frame, hub=None, mirror=False, swap=None, middle=0.0):
    """Parts in the frame of a node whose world matrix is `frame`; hub: lay() of the rotor a part was drawn about."""
    back, swap = np.linalg.inv(frame), swap or {}
    hub, turn = (None, np.eye(3)) if hub is None else hub
    turn = back[:3, :3] @ turn
    flip = np.array([1., 1., -1.])
    for name, p, n, shade, t in parts:
        p, n = p.astype(float), n.astype(float)
        if mirror:
            p, n, t = p * flip, n * flip, t[:, ::-1]
            if hub is None:
                p = p + (0, 0, 2 * middle)
        q = p @ turn.T + (back[:3, :3] @ hub + back[:3, 3] if hub is not None else back[:3, 3])
        yield swap.get(name, name), q, n @ turn.T, shade, t


def dress(file, asset, parts, spin, lod):
    """The exterior on the rig. lod: 0 near, 1 far, 2 compact."""
    rig, world = RIGS[asset], {n: file.world(n) for n in file.at}
    hub = lambda at: None if at is None else lay(world[at])
    shared = {n: names[0] for names in rig['share'] for n in names}
    made = {}
    still = {}                                                     # from afar a hub stands still in its duct, a draw fewer each
    if lod:
        carrier = {}
        for node, pieces in rig['mesh'].items():
            for group, at, mirror, _ in pieces:
                if at is not None and group not in ('lamp',):
                    carrier.setdefault(at, node)
        for rotor, (group, mirror) in rig['rotors'].items():
            still.setdefault(carrier.get(rotor, rig.get('hull', 'VSP_Fuselage')), []).append((rotor, group, mirror))
    for node, pieces in rig['mesh'].items():
        first = shared.get(node, node)
        if first not in made:
            bag = []
            for group, at, mirror, swap in pieces:
                if lod:                                            # no cabin behind it: the glass is dark paint
                    swap = {GLASS: 'frit', **swap}
                bag += laid(parts.group(group), world[node], hub(at), mirror, swap, rig['middle'])
            for rotor, group, mirror in still.get(node, []):
                bag += laid(parts.group(group, 'hub'), world[node], hub(rotor), mirror)
                if lod == 2 and not rig.get('compact_spins'):
                    bag += laid(parts.group(group, 'blades'), world[node], hub(rotor), mirror)
            if lod and any(p[0] in LIGHTS for p in bag) and node.startswith(('AeroDT_Light', 'AeroDT_Beacon')):
                bag = []
            made[first] = file.mesh(first, file.painted(bag, split=lod == 0 and node == rig.get('hull', 'VSP_Fuselage'))) if bag else None
        if made[first] is not None:
            file.doc['nodes'][file.at[node]]['mesh'] = made[first]
    if lod == 2 and not rig.get('compact_spins'):
        return
    shapes = {}
    for channel, (rotor, (group, mirror)) in enumerate(rig['rotors'].items()):
        spec, frame = spin[rotor], world[rotor]
        key = (group, mirror)
        if key not in shapes:
            place = lambda part: list(laid(parts.group(group, part), frame, hub(rotor), mirror))
            shapes[key] = (file.mesh(f'NASA_hub_{group}_' + ('port' if mirror else 'starboard'), [file.surface(place('hub'), PAINT)]) if lod == 0 else None,
                           file.surface(place('blades'), BLADE if lod == 0 else PAINT), sweep(parts.group(group, 'blades'), frame, hub(rotor), mirror, spec['blades'], file) if lod == 0 else None)
        hub_mesh, blades, swept = shapes[key]
        if lod:
            mesh = file.mesh(rotor + '_blades', [blades]) if key not in made else made[key]
            made[key] = mesh
            file.node({'name': rotor + '_blades', 'mesh': mesh}, rotor)
            continue
        file.doc['nodes'][file.at[rotor]]['mesh'] = hub_mesh
        file.node({'name': rotor + '_blades', 'mesh': file.mesh(rotor + '_blades', [file.tagged(blades, channel)])}, rotor)
        base, phase = swept
        tag = 2 * channel + 3
        uv = np.column_stack([tag + .45 * np.cos(phase), 1 + .45 * np.sin(phase)]).astype(np.float32)
        prim = {**base, 'attributes': {**base['attributes'], 'TEXCOORD_1': file.put(uv, 'VEC2')}}
        file.node({'name': rotor + '_motion_blur', 'mesh': file.mesh(rotor + '_motion_blur', [prim]), 'scale': [SWEEP_SCALE] * 3}, rotor)


def sweep(parts, frame, hub, mirror, count, file):
    """The parked sweep of a rotor drawn clockwise seen from above: an annulus, and for every point of it how far it lies
    behind the nearer blade (as a phase). Measured on the blades themselves; the mirror image turns the other way."""
    q = np.concatenate([p[np.concatenate([t[:, [0, 1]], t[:, [1, 2]], t[:, [2, 0]]])] for _, p, _, _, t in parts])
    r, angle = np.hypot(q[..., 0], q[..., 2]), np.arctan2(q[..., 2], q[..., 0])
    tip = r.max()
    one = angle[r > .9 * tip]
    lead = one[np.argmin(np.abs(one))]                             # any one blade: the one nearest to straight ahead
    near = np.abs(angle - lead)
    ours = (near < math.pi / count).all(1)
    r, angle = r[ours], angle[ours]
    lo, hi = max(r.min(), .18 * tip) + .004, tip - .002
    rings = lo + (hi - lo) * (1 - (1 - np.linspace(0, 1, SWEEP_RINGS)) ** 1.25)
    middle, share = [], []
    for ring in rings:
        a = (r.min(1) <= ring) & (r.max(1) >= ring)
        f = (ring - r[a, 0]) / np.where(r[a, 1] == r[a, 0], 1, r[a, 1] - r[a, 0])
        at = angle[a, 0] + f * (angle[a, 1] - angle[a, 0])
        middle.append((at.min() + at.max()) / 2), share.append((at.max() - at.min()) * count / (2 * math.pi))
    theta = np.linspace(0, 2 * math.pi, SWEEP_SEGMENTS, endpoint=False)
    points = np.array([[(x * math.cos(a), .012, x * math.sin(a)) for a in theta] for x in rings]).reshape(-1, 3)
    k = np.arange(len(points)).reshape(SWEEP_RINGS, -1)
    a, b, c, d = k[:-1], np.roll(k[:-1], -1, 1), k[1:], np.roll(k[1:], -1, 1)
    faces = np.concatenate([np.stack([a, b, c], -1).reshape(-1, 3), np.stack([b, d, c], -1).reshape(-1, 3)])
    alpha = np.minimum(SWEEP_MOST, SWEEP_GAIN * np.array(share))
    alpha[0] = 0
    phase = -count * (np.tile(theta, SWEEP_RINGS) - np.repeat(middle, SWEEP_SEGMENTS))              # clockwise from above: behind is back towards x from z
    normal = np.tile([0., 1, 0], (len(points), 1))
    (_, p, n, _, t), = laid([('carbon', points, normal, None, faces)], frame, hub, mirror)
    n = n / np.linalg.norm(n, axis=1, keepdims=True)
    colour = np.column_stack([np.tile(SWEEP_TONE, (len(points), 1)), np.repeat(alpha, SWEEP_SEGMENTS)])
    return {'attributes': {'POSITION': file.put(p.astype(np.float32), 'VEC3', bounds=True), 'NORMAL': file.put(np.round(n, 4).astype(np.float32) + np.float32(0), 'VEC3'),
                           'COLOR_0': file.put(colour.astype(np.float32), 'VEC4'),
                           'TEXCOORD_0': file.put(np.zeros((len(points), 2), np.uint16), 'VEC2', normalized=True)},                # glTF numbers sets from 0
            'indices': file.put(t.reshape(-1).astype(np.uint16), 'SCALAR', index=True), 'material': file.material(SWEEP), 'mode': 4}, phase


def metric(file, name):
    """A node under the root in which a metre is a metre and the axes are the world's."""
    root = file.doc['nodes'][file.doc['scenes'][0]['nodes'][0]]
    if name not in file.at:
        x, y, z, w = root['rotation']
        back = np.linalg.inv(world_matrices(file.doc)[file.doc['scenes'][0]['nodes'][0]])
        file.node({'name': name, 'translation': [round(float(v), 9) for v in back[:3, 3]], 'rotation': [-x, -y, -z, w],
                   'scale': [round(1 / root['scale'][0], 9)] * 3}, root['name'])
    return name


# ---------------------------------------------------------------- the cabin

def cabin(file, asset, meta, parts):
    """The lining, floor and pilot's station from the parts, the shared panel at its true size, six seats and the people."""
    spec, doc, rig = RIGS[asset]['cabin'], file.doc, RIGS[asset]
    middle = rig['middle']
    nav = np.array(spec['nav'], float) + (0, 0, middle)
    cabin_node = 'AeroDT_Cabin'
    frame = file.world(cabin_node)
    light = Parts(FAMILY)
    # lining, floor, consoles and the seats in one draw
    bag = list(laid(parts.group('cabin'), frame))
    seats = meta['cockpit']['seat_nodes']
    for name in seats:
        base = file.world(name)[:3, 3]
        o = np.array([base[0] + spec['seat'][0], spec['floor'], base[2]])
        for tone in ('leather', 'insert', 'belt', 'shell', 'metal', 'dark'):
            for _, p, n, shade, t in light.nodes[tone]:
                finish = {'metal': 'cabin_metal', 'dark': 'rubber'}.get(tone, tone)
                size = np.array(SEAT)
                bag += laid([(finish, p * size + o, n / size, shade, t)], frame)
    file.node({'name': 'Cabin_floor', 'mesh': file.mesh('Cabin_floor', [file.surface(bag, PAINT)])}, cabin_node)
    # people: one figure, on every occupant node, which stands at a ten-thousandth until somebody is aboard
    first = f'{seats[0].replace("passenger", "occupant")}'
    home = file.world(first)
    home[:3, :3] /= doc['nodes'][file.at[first]]['scale'][0]
    seat = file.world(seats[0])[:3, 3]
    o = np.array([seat[0] + spec['person'][0], spec['floor'], seat[2]])
    figure = [(n, p * PERSON + o, nn, shade, t) for n, p, nn, shade, t in light.nodes['occupant']]
    mesh = file.mesh('Cabin_occupant', [file.surface(list(laid(figure, home)), 'AeroDT_Occupant')])
    for name in meta['cockpit']['occupant_nodes']:
        doc['nodes'][file.at[name]]['mesh'] = mesh
    # the shared panel, without the side consoles that suit a pilot in the middle only
    groups, images, record = module.load()
    core = {}
    for kind, c in groups['core'].items():
        middle_x = c['POSITION'][c['faces']].mean(1)[:, 0]
        core[kind] = {**c, 'faces': c['faces'][middle_x > -.19]}
    pedals = {k: {**c, 'POSITION': c['POSITION'] + np.float32([0, spec['pedals'][1], spec['pedals'][0]])} for k, c in groups['pedal_mount'].items()}
    cols = {}
    for kind, c in module.join([core, pedals]).items():
        used, f = np.unique(c['faces'], return_inverse=True)
        cols[kind] = {k: v[used] for k, v in c.items() if k != 'faces'} | {'faces': f.reshape(-1, 3)}
        cols[kind]['POSITION'] = (cols[kind]['POSITION'] + nav).astype(np.float32)
    mats = module.add_materials(doc, file.blob, images)
    prims = module.add(doc, file.blob, cols, mats, tags=False)
    doc['meshes'].append({'name': 'Cockpit_module', 'primitives': prims})
    file.node({'name': 'Cockpit_module', 'mesh': len(doc['meshes']) - 1}, metric(file, 'AeroDT_Metric'))
    # the record, and from it the footwell
    r = lambda v: [round(float(x), 6) for x in v]
    at = lambda a, b: r(nav + np.array(L.face(a, b, L.BEZEL - L.GLASS_DROP)))
    show = dict(right=[0.0, 0.0, 1.0], up=r(L.UP), overlay_offset=.0003)
    half = lambda s: dict(width=round(2 * s['half'][0], 6), height=round(2 * s['half'][1], 6), **show)
    meta['cockpit']['screens'] = [{'id': n, 'center': at(0, b), 'width': round(L.SCREEN[0], 6), 'height': round(L.SCREEN[1], 6), **show} for n, b in L.SCREEN_B.items()]
    meta['cockpit']['controls'] = {n: {'anchor': r(nav + np.array(spec[n])), 'right': [0, 0, 1], 'up': [0, 1, 0]} for n in ('stick', 'throttle')}
    meta['cockpit']['cockpit_module'] = {
        'version': 'nasa_cockpit_20261229', 'module': L.VERSION, 'tool': TOOL, 'metres_per_unit': 1.0, 'panel_origin': r(nav), 'module_sha256': record['sha256'],
        'lower_display': {'id': 'console', 'center': at(L.MISSION['a'], L.MISSION['b']), **half(L.MISSION)},
        'standby_display': {'id': 'standby', 'center': at(L.STANDBY['a'], L.STANDBY['b']), **half(L.STANDBY)},
        'note': 'The shared single-pilot panel at its true size on the centre line; the front left seat flies: side-stick on the centre console, thrust lever '
                'on the wall ledge, pedals ahead of that seat. Illustrative layout, not a certified cockpit.'}
    meta['cockpit']['interior'] = ('AeroDT_Cabin: lining cut from the fuselage lines, shared cockpit panel, seats and consoles; an illustrative arrangement, '
                                   'not certified cabin dimensions')
    bake(doc, file.blob, asset, meta['cockpit'])


SEAT = (1.10, 1.10, .985)                                          # the shared seat (modelled at 0.88 m) to a 0.97 m back
PERSON = .905                                                      # the figure's eye to the seat's recorded eye


# ---------------------------------------------------------------- files and record

def actuators(file, asset, parts):
    """Screw actuators, as rotor_linkage.js poses them: two parts on nodes in the metric frame, authored at cruise."""
    links = RIGS[asset].get('links') or []
    if not links:
        return []
    frame = metric(file, 'AeroDT_Metric')
    meshes = [file.mesh('NASA_actuator_' + k, [file.surface(list(laid(parts.group('actuator', k), np.eye(4))), PAINT)]) for k in ('tube', 'rod')]
    out = []
    for link in links:
        a, b = np.array(link['fixed'], float), np.array(link['moving_at_cruise'], float)
        y = (b - a) / np.linalg.norm(b - a)
        for node, mesh, at, up in ((link['id'] + '_body', meshes[0], a, y), (link['id'] + '_rod', meshes[1], b, -y)):
            trial = np.array([0., 0, 1]) if abs(up[2]) < .92 else np.array([1., 0, 0])
            x = np.cross(up, trial)
            x /= np.linalg.norm(x)
            m = np.eye(4)
            m[:3, :3], m[:3, 3] = np.column_stack([x, up, np.cross(x, up)]), at
            file.node({'name': node, 'mesh': mesh, 'matrix': [round(float(v), 9) for v in m.T.ravel()]}, frame)
        out.append({'id': link['id'], 'side': link['side'], 'style': 'ema', 'barrel_node': link['id'] + '_body', 'piston_node': link['id'] + '_rod',
                    'fixed': link['fixed'], 'moving_at_cruise': link['moving_at_cruise'], 'pivot': link['pivot'], 'tilt_sign': link['tilt_sign'], 'rod_length': link['rod_length']})
    return out


def travel(mix):
    """Degrees either way that the coves are cut for (blender/nasa_family.py, flapped). A fin's hinge is swept and dips the ends
    of the rudder as it turns; 15 clears them, and the yaw command ends at 12."""
    return 15 if set(mix) == {'yaw'} else 20


def surfaces(file, asset, parts):
    """The control surfaces of the near model, each on a node that stands on its hinge line; the record's nodes for
    control_surface_pose.js. The axis is in the parent's frame and signed so that a positive turn takes the trailing edge up,
    or to starboard on a fin."""
    rig, out, shapes = RIGS[asset], [], {}
    for name, (group, parent, at, mirror, mix) in rig.get('surfaces', {}).items():
        frame, hub = file.world(parent), None if at is None else lay(file.world(at))
        place = lambda pieces, to: list(laid(pieces, to, hub, mirror, None, rig['middle']))
        ends = np.array([parts.hinges[group][k] for k in (0, 1)])
        (_, (a, b), *_), = place([(None, ends, np.zeros((2, 3)), None, np.zeros((0, 3), int))], np.eye(4))
        axis, middle = (b - a) / np.linalg.norm(b - a), (a + b) / 2
        arm = np.concatenate([p for _, p, *_ in place(parts.group(group, 'panel'), np.eye(4))]).mean(0) - middle
        swing = np.cross(axis, arm)
        axis = axis * np.sign(swing[1] if abs(swing[1]) >= abs(swing[2]) else swing[2])
        back = np.linalg.inv(frame)
        file.node({'name': name, 'translation': [round(float(v), 9) for v in back[:3, :3] @ middle + back[:3, 3]]}, parent)
        key = (group, mirror)
        if key not in shapes:
            pieces = place(parts.group(group), file.world(name))
            shapes[key] = file.mesh('NASA_' + group, file.painted(pieces, split=parent == rig.get('hull', 'VSP_Fuselage') and {p[0] for p in pieces} == {'body'}))
        file.doc['nodes'][file.at[name]]['mesh'] = shapes[key]
        axis = back[:3, :3] @ axis
        out.append({'name': name, 'axis': [round(float(v), 6) + 0. for v in axis / np.linalg.norm(axis)], 'mix': dict(mix), 'limit_deg': travel(mix)})
    return out


STRUT = (.030, .070)                                               # height a leg gives under the parked weight, and at its stop, metres
STEER = 50                                                         # degrees either way, unless the rig says less


def gear(file, asset, parts):
    """The landing gear of the near model on nodes in the metric frame, and its record for gear_pose.js (trailing_gear.py)."""
    has = lambda name: [g for g in (name, name + '_S', name + '_P') if g in parts.hinges]
    if not has('mainwheel') and not has('keelfront'):
        return None
    frame, middle = metric(file, 'AeroDT_Metric'), RIGS[asset]['middle']

    def ends(name):
        """What stands on both sides of the aircraft is met in its middle."""
        found = has(name)
        if not found:
            return None
        a, b = (np.array(parts.hinges[found[0]][k], float) for k in (0, 1))
        if len(found) > 1:
            a[2] = b[2] = middle
        return a, b

    def reach(name):
        p = np.concatenate([p for g in has(name) for _, p, *_ in parts.group(g)]) - ends(name)[0]
        return float(np.hypot(p[:, 0], p[:, 1]).max())

    def put(name, parent, at, part=None):
        file.node({'name': name, 'translation': [round(float(v), 9) for v in at - file.world(parent)[:3, 3]]}, parent)
        if part:
            pieces = [p for g in has(part) for p in parts.group(g)]
            file.doc['nodes'][file.at[name]]['mesh'] = file.mesh(name, [file.surface(list(laid(pieces, file.world(name))), PAINT)])
        return name
    head = {'version': GEAR, 'kind': 'wheels', 'units': 'file', 'display_scale': 1.0}
    note = {'note': 'Our own detail: the published model says nothing of how its gear moves. Strokes are display figures.'}
    if has('mainwheel'):
        return {**head, **articulate('NASA_gear_', frame, ends, reach, put, STRUT, RIGS[asset].get('steer', STEER)), **note}
    foot = put('NASA_gear_keel', frame, np.array([0, 0, middle]))    # wheels let into the ends of a keel: nothing gives, nothing steers
    wheels = [{'node': put(f'NASA_gear_{end}_wheels', foot, ends('keel' + end)[0], 'keel' + end), 'axis': [0, 0, 1], 'radius': round(reach('keel' + end), 5)} for end in ('front', 'rear')]
    return {**head, 'legs': [{'name': 'keel', 'piston': foot, 'axis': [0, 1, 0], 'static': 0, 'max': 0, 'wheels': wheels}],
            'modelled': 'wheels set in the ends of the landing keels, no strut', **note}


def drawn(doc):
    """(primitives, triangles) as the scene draws them: a mesh that three nodes share counts three times."""
    tris = lambda m: sum(doc['accessors'][p['indices']]['count'] // 3 for p in doc['meshes'][m]['primitives'])
    held = [n['mesh'] for n in doc['nodes'] if 'mesh' in n]
    return sum(len(doc['meshes'][m]['primitives']) for m in held), sum(tris(m) for m in held)


def extent(doc, blob):
    """Size of what stands there in cruise, without parked sweeps and people."""
    world, lo, hi = world_matrices(doc), np.full(3, 9e9), np.full(3, -9e9)
    for i, n in enumerate(doc['nodes']):
        if 'mesh' not in n or n['name'].endswith('_motion_blur') or 'occupant' in n['name']:
            continue
        for p in doc['meshes'][n['mesh']]['primitives']:
            q = accessor(doc, blob, p['attributes']['POSITION']) @ world[i][:3, :3].T + world[i][:3, 3]
            lo, hi = np.minimum(lo, q.min(0)), np.maximum(hi, q.max(0))
    return lo, hi


def build(asset, folder):
    """Writes the three models to a folder; returns the new record."""
    home = SHELF / asset
    meta = json.loads((home / 'asset.json').read_bytes())
    spin, livery = {n['name']: n for n in meta['rotors']['nodes']}, LIVERIES[asset]
    parts = [Parts(home / p) for p in PARTS]
    files, links, moving, legs = [], [], [], None
    for lod in range(3):
        file = File(livery)
        tree(file, asset)
        dress(file, asset, parts[lod], spin, lod)
        if lod == 0:
            cabin(file, asset, meta, parts[0])
            links, moving, legs = actuators(file, asset, parts[0]), surfaces(file, asset, parts[0]), gear(file, asset, parts[0])
        else:                                                      # nothing empty that nobody looks for
            prune(file, set(RIGS[asset]['rotors']) | {h['name'] for h in meta['rotors'].get('tilt', {}).get('nodes', [])})
        files.append(file)
    data = []
    for file, name in zip(files, (NEAR, FAR.format(asset), COMPACT.format(asset))):
        file.blob.extend(b'\0' * (-len(file.blob) % 4))
        write_glb(folder / name, file.doc, file.blob)
        data.append((name, (folder / name).read_bytes(), drawn(file.doc)))
    meta = record(asset, meta, files, data, parts, links, moving, legs)
    data.append((FLOWN.format(asset), data[0][1], data[0][2]))
    return meta, data


def prune(file, wanted):
    """Take out nodes without a mesh below them, except those the record names."""
    doc = file.doc
    nodes = doc['nodes']

    def needed(i):
        keep = [c for c in nodes[i].get('children', []) if needed(c)]
        nodes[i].pop('children', None)
        if keep:
            nodes[i]['children'] = keep
        return bool(keep) or 'mesh' in nodes[i] or nodes[i]['name'] in wanted
    needed(doc['scenes'][0]['nodes'][0])
    left, stack = [], [doc['scenes'][0]['nodes'][0]]
    while stack:
        i = stack.pop(0)
        left.append(i)
        stack += nodes[i].get('children', [])
    number = {old: new for new, old in enumerate(left)}
    doc['nodes'] = [{**nodes[i], **({'children': [number[c] for c in nodes[i]['children']]} if 'children' in nodes[i] else {})} for i in left]
    doc['scenes'][0]['nodes'] = [0]
    file.at = {n['name']: i for i, n in enumerate(doc['nodes'])}


def record(asset, meta, files, data, parts, links, moving, legs):
    rig = RIGS[asset]
    near, far, compact = data
    lo, hi = extent(files[0].doc, files[0].blob)
    size = [float(v) for v in hi - lo]
    reference = meta['display']['reference_extent_m']
    meta['display']['extent'] = dict(zip('xyz', size))
    meta['model'] = {'path': NEAR, 'bytes': len(near[1]), 'sha256': sha(near[1])}
    meta['geometry']['meshes'] = len(files[0].doc['meshes'])
    for channel, node in enumerate(n for r in rig['rotors'] for n in meta['rotors']['nodes'] if n['name'] == r):
        node |= {'blade_node': node['name'] + '_blades', 'blur_node': node['name'] + '_motion_blur', 'exposure_channel': channel}
    for node in meta['rotors']['nodes']:
        if node['name'] in rig.get('stops', {}):
            node['stop_at_tilt_deg'] = rig['stops'][node['name']]
    blades = max(n['blades'] for n in meta['rotors']['nodes'])
    meta['rotors']['exposure'] = {'blades': blades, 'shutter_s': EXPOSURE[blades],
                                  'note': 'The camera exposure the sweeps are drawn for (rotor_spin.js rotorExposure).'}
    if links:
        meta['rotors']['tilt']['links'] = links
    before = meta['refine'].get('triangles', {})
    meta['refine']['triangles'] = {**{k: v for k, v in before.items() if k in ('before', 'after')}, 'remodel': near[2][1]}
    rotors = copy.deepcopy(meta['rotors'])
    rotors.setdefault('tilt', {'axis': 'x', 'sign': -1, 'frame': 'parent', 'nodes': []})
    if moving:
        rotors['control_surfaces'] = {
            'source': 'attitude_proxy_not_actuator_telemetry', 'nodes': moving,
            'note': 'Control surfaces of the near model, each on its hinge line. Their flight model reports no surface angles: control_surface_pose.js turns '
                    'them from the observed attitude and its rates. Roles are ours, and a mix is degrees per degree of command, trailing edge up or to starboard.'}
    budget = lambda d: {'bytes': len(d[1]), 'primitives': d[2][0], 'triangles': d[2][1]}
    meta['flight_visual'] = {
        'path': FLOWN.format(asset), 'sha256': sha(near[1]), 'bytes': len(near[1]), 'source_sha256': sha(near[1]),
        'purpose': 'NASA reference aircraft for the operations map and flight views; not manufacturer simulation', 'validation': 'passed', 'display_extent_m': reference, 'measured_extent_m': reference, 'rotors': rotors,
        **({'landing_gear': legs} if legs else {}),
        'distant_path': far[0], 'distant_sha256': sha(far[1]), 'distant_bytes': len(far[1]), 'distant_articulated': True, 'distant_rotor_exposure': True,
        'compact_path': compact[0], 'compact_sha256': sha(compact[1]), 'compact_bytes': len(compact[1]), 'compact_source_sha256': sha(far[1]),
        'remodel': {'version': VERSION, 'tool': TOOL, 'modelled_by': f'tools/visual_assets/blender/nasa_specs/{asset}.py', 'rig': RIG,
                    'parts': {p: q.sha256 for p, q in zip(PARTS, parts)}, 'drawn': {k: budget(d) for k, d in zip(('near', 'far', 'compact'), data)}},
        'note': 'Drawn again on the lines of the published OpenVSP model: hull and aerofoil sections fitted to it (blender/nasa_shapes), rotor hubs, hinge axes, '
                'turning directions and overall size unchanged. Joints, ducts, blades, control surfaces, gear, glazing and cabin are our own detail. '
                + ('Control surfaces turn on their hinges in the near model and stand still in the far and compact ones, which '
                   'carry the same rotors and tilting parts without cabin.' if moving else 'Far and compact models carry the same moving nodes without cabin.')
                + ('' if not legs else ' Its wheels roll in the near model; the landing keels have no strut.' if legs['legs'][0]['name'] == 'keel' else
                   ' In the near model the legs give under load, the wheels roll and the nose wheel steers.')}
    return meta


EXPOSURE = {2: 1 / 90, 3: .0074, 4: .0060, 5: .005405, 6: .0045, 8: .0036}


def validate(folder, names):
    """Khronos validation of files, [(errors, warnings)] in order."""
    script = ("const v=require(process.argv[1]),fs=require('fs');(async()=>{const o=[];for(const f of process.argv.slice(2)){const r=await v.validateBytes(new Uint8Array(fs.readFileSync(f)),"
              "{maxIssues:200});o.push([r.issues.numErrors,r.issues.numWarnings,r.issues.messages.filter(m=>m.severity<2).slice(0,6).map(m=>m.code+' '+m.pointer+' '+m.message)]);}console.log(JSON.stringify([v.version(),o]))})()")
    where = ROOT / 'data/workspace/environment/visual_assets/node_modules/gltf-validator'
    out = subprocess.run(['node', '-e', script, str(where), *(str(folder / n) for n in names)], capture_output=True, text=True, check=True)
    return json.loads(out.stdout)


def save(asset, meta):
    path = SHELF / asset / 'asset.json'
    old = path.read_bytes().decode('utf-8')
    eol = '\r\n' if '\r\n' in old else '\n'
    text = json.dumps(meta, ensure_ascii=False, indent=2).replace('\n', eol) + (eol if old.endswith('\n') else '')
    spare = path.with_suffix('.json.new')
    spare.write_bytes(text.encode('utf-8'))
    os.replace(spare, path)


def pictures(asset, meta):
    """thumbnail.jpg and practice.webp of the near model (nasa_pictures.py)."""
    from nasa_pictures import draw
    home = SHELF / asset
    draw(home, meta)
    data = (home / 'thumbnail.jpg').read_bytes()
    meta['thumbnail'] = {'path': 'thumbnail.jpg', 'bytes': len(data), 'sha256': sha(data), 'width': 760, 'height': 428,
                         'view': 'Front quarter, laid down for cruise, three.js studio light in headless Edge (nasa_pictures.py)'}


def main():
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument('asset', choices=sorted(RIGS))
    p.add_argument('--parts'), p.add_argument('--preview'), p.add_argument('--rig')
    p.add_argument('--check', action='store_true'), p.add_argument('--pictures', action='store_true')
    a = p.parse_args()
    home = SHELF / a.asset
    if a.rig:
        pin_rig(a.asset, a.rig)
    if a.parts:
        for name in PARTS:
            (home / name).parent.mkdir(exist_ok=True)
            (home / name).write_bytes((Path(a.parts) / Path(name).name).read_bytes())
    with tempfile.TemporaryDirectory() as spare:
        folder = Path(a.preview or spare)
        folder.mkdir(parents=True, exist_ok=True)
        now = json.loads((home / 'asset.json').read_bytes())
        meta, data = build(a.asset, folder)
        facts = {n: dict(bytes=len(b), primitives=d[0], triangles=d[1]) for n, b, d in data} | {'extent': {k: round(v, 4) for k, v in meta['display']['extent'].items()}}
        if a.check:
            ok = all((home / n).read_bytes() == b for n, b, _ in data) and json.dumps(meta, sort_keys=True) == json.dumps(now, sort_keys=True)
            print(json.dumps({'ok': ok, **facts}))
            return 0 if ok else 1
        version, issues = validate(folder, [n for n, _, _ in data[:3]])
        print(json.dumps(facts, indent=1), 'validator', issues)
        if any(e or w for e, w, _ in issues):
            raise SystemExit('the validator found something')
        if a.preview:
            (folder / 'asset.json').write_text(json.dumps(meta, ensure_ascii=False, indent=2), encoding='utf-8')
            return 0
        for name, bytes_, _ in data:
            (home / (name + '.new')).write_bytes(bytes_)
            os.replace(home / (name + '.new'), home / name)
        meta['validation'] |= {'gltf_validator': 'passed', 'gltf_errors': 0, 'gltf_warnings': 0, 'gltf_validator_version': version, 'browser_sha256': sha(data[0][1]),
                               'browser_scope': 'Near, far and compact model rendered in three.js and in the application\'s Cesium at tilt 0, 45 and 90 in headless Edge. Visual check only.'}
        if a.pictures:
            pictures(a.asset, meta)
        save(a.asset, meta)
    return 0


if __name__ == '__main__':
    sys.exit(main())
