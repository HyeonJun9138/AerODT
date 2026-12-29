"""The X-57's flown model: airframe, propulsion, gear and cabin on the rig the app flies, with far and compact models.

  python tools/visual_assets/build_x57_airframe.py [--check] [--preview FOLDER]

The parts are modelled in Blender by blender/x57_parts.py and pinned beside the aircraft as source/parts.glb (near) and
source/parts_far.glb (far, compact). source/rig.glb holds what is kept from the file flown before: the node tree with its
pivots, and the four seated people. This step needs no Blender and writes the same bytes every time.

NASA's own model.glb and the older flight_model.glb are not read and not touched. Everything painted is one material whose
picture is a palette (x57_finishes.py); occlusion is in COLOR_0. Blades and their shutter sweeps are apart from the hubs
for rotor_spin.js: channel 0 port tip, 1 starboard tip, 2 the twelve high-lift propellers, which run at one speed.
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
import x57_finishes as finishes  # noqa: E402
from glb_scene import accessor, read_glb, world_matrices  # noqa: E402
from split_rotor_nodes import write_glb  # noqa: E402
from trailing_gear import articulate  # noqa: E402

VERSION = 'x57_airframe_20261229'
GEAR, STRUT, STEER = 'x57_landing_gear_20261230', (.012, .028), 50   # what a leg gives, metres: the nose leg shows 11 mm of rod above its fork
TOOL = 'tools/visual_assets/build_x57_airframe.py'
FOLDER = Path(__file__).resolve().parents[2] / 'models/visual_assets/aircraft/civilian/x_57'
NEAR, FAR, COMPACT = 'turnaround_model.glb', 'flight_x_exterior_lod_model.glb', 'flight_x_compact_model.glb'
RIG, PARTS, FAR_PARTS = 'source/rig.glb', 'source/parts.glb', 'source/parts_far.glb'
PAINT, GLASS, MOTOR, BLADE, SWEEP, CABIN = 'Pearl white fuselage', 'Dark blue cabin glass', 'Satin black tip propulsion', 'Graphite propellers', 'Propeller sweep', 'Cabin_trim'
SHAPES = [PAINT, GLASS, MOTOR, BLADE, SWEEP, CABIN]
BLACK = {'motor': 0, 'spinner': 0}
MIRROR = np.array([1., 1., -1.])
SEATS = ['Cabin_pilot'] + [f'Cabin_passenger_{k:02d}' for k in range(1, 5)]
TIPS = {'1': (0, True), '2': (1, False)}                          # node number: (channel, port?)
LIFT_CHANNEL = 2
FLOOR = {'near': .52, 'far': 1.}                                    # how dark full occlusion may get
SWEEP_SCALE, SWEEP_MOST, SWEEP_GAIN, SWEEP_TONE = 1e-6, .42, 1.5, (.055, .058, .063)
sha = lambda data: hashlib.sha256(data).hexdigest()


def materials(first):
    """`first`: number of the palette's texture; the next one is its surface picture. Paint shows its front only."""
    paint = {'name': PAINT,
             'pbrMetallicRoughness': {'baseColorFactor': [*finishes.PEARL, 1], 'baseColorTexture': {'index': first}, 'metallicRoughnessTexture': {'index': first + 1}},
             'extensions': {'KHR_materials_clearcoat': {'clearcoatFactor': 1.0, 'clearcoatTexture': {'index': first + 1}, 'clearcoatRoughnessFactor': .07}}}
    plain = lambda name, **more: {'name': name, 'pbrMetallicRoughness': copy.deepcopy(paint['pbrMetallicRoughness']), **more}
    return [paint,
            {'name': GLASS, 'alphaMode': 'BLEND', 'doubleSided': True,
             'pbrMetallicRoughness': {'baseColorFactor': [.82, .87, .90, .12], 'roughnessFactor': .12, 'metallicFactor': 0}},
            {'name': MOTOR, 'pbrMetallicRoughness': {'baseColorFactor': [.0125, .0135, .015, 1], 'roughnessFactor': .34, 'metallicFactor': .1},
             'extensions': {'KHR_materials_clearcoat': {'clearcoatFactor': .7, 'clearcoatRoughnessFactor': .10}}},
            plain(BLADE, alphaMode='BLEND'),
            {'name': SWEEP, 'alphaMode': 'BLEND', 'doubleSided': True,
             'pbrMetallicRoughness': {'baseColorFactor': [1, 1, 1, 1], 'metallicFactor': 0, 'roughnessFactor': .65}},
            plain(CABIN)]


class Parts:
    """A pinned file as arrays: part -> [(finish, points, normals, occlusion, triangles)]."""

    def __init__(self, path):
        self.sha256, self.nodes, self.lines = sha(path.read_bytes()), {}, {}
        doc, blob = read_glb(path)
        for node in doc['nodes']:
            self.lines[node['name']] = node.get('extras', {}).get('line')
            self.nodes[node['name']] = [
                (doc['materials'][p['material']]['name'].removeprefix('fin_'), accessor(doc, blob, p['attributes']['POSITION']).astype(float),
                 accessor(doc, blob, p['attributes']['NORMAL']).astype(float), accessor(doc, blob, p['attributes']['COLOR_0'])[:, 0].astype(float),
                 accessor(doc, blob, p['indices']).reshape(-1, 3).astype(np.int64)) for p in doc['meshes'][node['mesh']]['primitives']]

    def take(self, name, level=None, at=(0, 0, 0)):
        """A part's chunks, moved by `at`."""
        return [(f, p + np.asarray(at), n, v, t) for f, p, n, v, t in self.nodes.get(name if level is None else f'{name}.{level}', [])]


def port(chunks):
    """The mirror image across the centre plane, faces turned to match."""
    return [(f, p * MIRROR, n * MIRROR, v, t[:, ::-1]) for f, p, n, v, t in chunks]


def lamps(chunks, side):
    """Position lights: red to port, green to starboard."""
    return [('green' if side > 0 else 'red', *rest) if f == 'navlamp' else (f, *rest) for f, *rest in chunks]


class File:
    """The rig's own file with accessors, meshes and materials appended."""

    def __init__(self, rig, blob, shade):
        self.doc, self.blob, self.shade = copy.deepcopy(rig), bytearray(blob), shade
        doc = self.doc
        doc['asset'] = {'version': '2.0', 'generator': 'AeroDT ' + Path(TOOL).name}
        for key in ('images', 'textures', 'samplers', 'materials', 'meshes', 'accessors', 'bufferViews'):
            doc.setdefault(key, [])
        doc['samplers'].append({'magFilter': 9728, 'minFilter': 9728, 'wrapS': 33071, 'wrapT': 33071})
        first = len(doc['textures'])
        for data in finishes.pictures():
            doc['images'].append({'bufferView': self.view(data), 'mimeType': 'image/png'})
            doc['textures'].append({'sampler': len(doc['samplers']) - 1, 'source': len(doc['images']) - 1})
        self.first = len(doc['materials'])
        doc['materials'] += materials(first)
        doc['extensionsUsed'] = sorted({*doc.get('extensionsUsed', []), 'KHR_materials_clearcoat'})
        self.world = {doc['nodes'][i].get('name'): m for i, m in world_matrices(doc).items()}
        self.number = {n.get('name'): i for i, n in enumerate(doc['nodes'])}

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

    def surface(self, chunks, frame, material, extra=None, tag=None):
        """One primitive from every chunk, its points put into the node whose world matrix is `frame`. extra: a sweep's
        (points, normal, colours, second coordinates, triangles) to draw in the same primitive."""
        P, N, C, U, T, V, count = [], [], [], [], [], [], 0
        for name, p, n, shade, t in chunks:
            P.append(p), N.append(n), T.append(t + count)
            dark = self.shade + (1 - self.shade) * shade
            C.append(np.column_stack([dark, dark, dark, np.ones(len(p))]))
            U.append(np.tile(finishes.cell(name) if name in finishes.FINISHES else (0, 0), (len(p), 1)))
            V.append(np.tile((tag or 0, -1.), (len(p), 1)))
            count += len(p)
        if extra is not None:
            p, n, c, uv, t = extra
            white = np.array(finishes.cell('white'))
            tone = np.array([finishes.linear(v) for v in finishes.FINISHES['white'][0]])
            P.append(p), N.append(n), C.append(np.column_stack([c[:, :3] / tone, c[:, 3]])), U.append(np.tile(white, (len(p), 1))), V.append(uv), T.append(t + count)
        P, N, C, U, T, V = (np.concatenate(v) for v in (P, N, C, U, T, V))
        back = np.linalg.inv(frame)
        P, N = P @ back[:3, :3].T + back[:3, 3], N @ frame[:3, :3]
        N /= np.maximum(np.linalg.norm(N, axis=1, keepdims=True), 1e-12)
        P, N, V = P.astype(np.float32), np.round(N, 3).astype(np.float32) + np.float32(0), V.astype(np.float32)
        P[np.abs(P) < 1e-6] = 0
        C, U = np.round(np.clip(C, 0, 1) * 255).astype(np.uint8), np.round(U * 65535).astype(np.uint16)
        rows = np.column_stack([P.view(np.uint32), N.view(np.uint32), C, U, V.view(np.uint32)]).astype(np.int64)
        _, first, where = np.unique(rows, axis=0, return_index=True, return_inverse=True)
        order = np.argsort(first)
        rank = np.empty(len(order), np.int64)
        rank[order] = np.arange(len(order))
        keep, T = first[order], rank[where.reshape(-1)][T]
        T = T[(T[:, 0] != T[:, 1]) & (T[:, 1] != T[:, 2]) & (T[:, 2] != T[:, 0])]
        used = np.unique(T)                                      # nothing left that no triangle asks for
        slot = np.full(len(keep), -1)
        slot[used] = np.arange(len(used))
        keep, T = keep[used], slot[T]
        a = {'POSITION': self.put(P[keep], 'VEC3', bounds=True), 'NORMAL': self.put(N[keep], 'VEC3')}
        if material != GLASS:
            a['COLOR_0'] = self.put(C[keep], 'VEC4', normalized=True)
        if material in (PAINT, BLADE, CABIN):
            a['TEXCOORD_0'] = self.put(U[keep], 'VEC2', normalized=True)
        if tag is not None:
            a['TEXCOORD_1'] = self.put(V[keep], 'VEC2')
        wide = np.uint32 if len(keep) > 65535 else np.uint16
        return {'attributes': a, 'indices': self.put(T.reshape(-1).astype(wide), 'SCALAR', index=True), 'material': self.first + SHAPES.index(material), 'mode': 4}

    def mesh(self, name, primitives):
        self.doc['meshes'].append({'name': name, 'primitives': primitives})
        return len(self.doc['meshes']) - 1

    def dress(self, node, mesh):
        self.doc['nodes'][self.number[node]]['mesh'] = mesh

    def child(self, parent, name, **more):
        """A new node with the parent's own frame."""
        self.doc['nodes'].append({'name': name, **more})
        self.doc['nodes'][self.number[parent]].setdefault('children', []).append(len(self.doc['nodes']) - 1)
        self.number[name], self.world[name] = len(self.doc['nodes']) - 1, self.world[parent]


def sweep(chunks, count, turn, channel, rings, segments):
    """What `count` blades cover while the shutter is open, about the origin with the shaft on x: an annulus whose second
    coordinates carry the channel's tag and, on a circle of .45 round it, how far each point lies behind its blade."""
    edge = np.concatenate([p[np.concatenate([t[:, [0, 1]], t[:, [1, 2]], t[:, [2, 0]]])] for _, p, _, _, t in chunks])
    r, q = np.hypot(edge[..., 1], edge[..., 2]), np.arctan2(edge[..., 1], edge[..., 2])
    low, high = r.min(), r.max()
    start = q[r > .9 * high]
    home = start[np.argmin(np.abs(start - np.median(start[np.abs(np.angle(np.exp(1j * (start - start[0])))) < math.pi / count])))]
    off = np.angle(np.exp(1j * (q - home)))
    ours = (np.abs(off) < math.pi / count * .98).all(1)
    r, off, x = r[ours], off[ours], edge[ours][..., 0]
    radii = low + (high - low) * np.linspace(0, 1, rings) ** .9
    middle, share, plane = [], [], []
    for ring in radii:
        at = np.clip(ring, low + .012 * (high - low), high - .012 * (high - low))
        a = (r.min(1) <= at) & (r.max(1) >= at)
        f = (at - r[a, 0]) / np.where(r[a, 1] == r[a, 0], 1, r[a, 1] - r[a, 0])
        v = off[a, 0] + f * (off[a, 1] - off[a, 0])
        middle.append((v.min() + v.max()) / 2), share.append((v.max() - v.min()) * count / (2 * math.pi)), plane.append(np.mean(x[a]))
    angle = np.linspace(0, 2 * math.pi, segments, endpoint=False)
    points = np.array([[(h, s * math.sin(b), s * math.cos(b)) for b in angle] for s, h in zip(radii, plane)]).reshape(-1, 3)
    k = np.arange(len(points)).reshape(rings, -1)
    a, b, c, d = k[:-1], np.roll(k[:-1], -1, 1), k[1:], np.roll(k[1:], -1, 1)
    faces = np.concatenate([np.stack([a, b, c], -1).reshape(-1, 3), np.stack([b, d, c], -1).reshape(-1, 3)])
    alpha = np.minimum(SWEEP_MOST, SWEEP_GAIN * np.array(share))
    alpha[0] = 0
    colour = np.column_stack([np.tile(SWEEP_TONE, (len(points), 1)), np.repeat(alpha, segments)])
    behind = turn * (np.tile(angle, rings) - home - np.repeat(middle, segments)) * count       # q falls as a shaft turns by +x
    uv = np.column_stack([2 * channel + 3 + .45 * np.cos(behind), 1 + .45 * np.sin(behind)])
    return points, np.tile((1., 0, 0), (len(points), 1)), colour, uv, faces


def flip(shape):
    p, n, c, uv, t = shape
    return p * MIRROR, n * MIRROR, c, uv, t[:, ::-1]


def rotor_frame(world, side):
    """World matrix of a rotor at the origin: a starboard one, or the mirror image's place for a port one."""
    m = world.copy()
    m[:3, 3] = 0
    return m


LIFT = {side: [f'{side}_{k}' for k in range(1, 7)] for side in (-1, 1)}      # node suffix -1 is the starboard side


def gear(file, parts):
    """The landing gear on nodes of its own under the ground datum, in metres, and its record for gear_pose.js (trailing_gear.py)."""
    if 'gear__arm' not in parts.nodes:
        return None
    names = {'mainarm': 'arm', 'mainrod': 'rod', 'mainwheel': 'wheel', 'nosefork': 'fork_centre', 'nosewheel': 'nosewheel_centre', 'noseupper': 'upper_centre', 'noselower': 'lower_centre'}

    def ends(part):
        line = np.array(parts.lines['gear__' + names[part]])
        return line * (1, 1, 0) if part.startswith('main') else line       # both sides are met in the middle

    def reach(part):
        p = np.concatenate([p for _, p, *_ in parts.take('gear__' + names[part])]) - ends(part)[0]
        return float(np.hypot(p[:, 0], p[:, 1]).max())

    def put(name, parent, at, part=None):
        file.child(parent, name, translation=[round(float(v), 9) for v in at - file.world[parent][:3, 3]])
        file.world[name] = np.eye(4)
        file.world[name][:3, 3] = at
        if part:
            ours = parts.take('gear__' + names[part])
            file.dress(name, file.mesh(name, [file.surface(ours + port(ours) if part.startswith('main') else ours, file.world[name], PAINT)]))
        return name
    return {'version': GEAR, 'kind': 'wheels', 'units': 'file', 'display_scale': 1.0, **articulate('X57_gear_', 'Flight_ground_datum', ends, reach, put, STRUT, STEER),
            'note': 'Own detail on the wheels of this model, not the X-57 gear. Strokes are display figures.'}


def near_model(rig, blob, parts):
    file = File(rig, blob, FLOOR['near'])
    w = file.world
    both = lambda name: parts.take(name) + port(parts.take(name))
    body = [c for name in sorted(parts.nodes) if name.startswith('body__') for c in (parts.take(name) if name.endswith('_centre') else both(name))]
    file.dress('x57', file.mesh('X57_airframe', [file.surface(body, w['x57'], PAINT)]))
    file.dress('X57_cabin_glazing', file.mesh('X57_glazing', [file.surface(both('glass__hull'), w['X57_cabin_glazing'], GLASS)]))
    for side, tag, door in ((1, '-1', 'Ground_door_left'), (-1, '1', 'Ground_door_right')):
        ours = lambda name: parts.take(name) if side > 0 else port(parts.take(name))
        file.dress('X57_aileron_' + tag, file.mesh('X57_aileron_' + tag, [file.surface(ours('aileron__surface'), w['X57_aileron_' + tag], PAINT)]))
        file.dress('X57_elevator_' + tag, file.mesh('X57_elevator_' + tag, [file.surface(ours('elevator__surface'), w['X57_elevator_' + tag], PAINT)]))
        file.dress(door, file.mesh(door, [file.surface(ours('door__panel'), w[door], PAINT), file.surface(ours('doorglass__pane'), w[door], GLASS)]))
    file.dress('X57_rudder', file.mesh('X57_rudder', [file.surface(both('rudder__surface'), w['X57_rudder'], PAINT)]))
    # tip propulsion: port is the mirror image
    hub_at = w['X57_tip_rotor_2'][:3, 3]
    disc = sweep(parts.take('tipblades__blades'), 3, -1, 0, 9, 72)
    for number, (channel, left) in TIPS.items():
        turned = port if left else lambda c: c
        hinge, motor, rotor = (f'X57_tip_{k}_{number}' for k in ('hinge', 'motor', 'rotor'))
        file.dress(motor, file.mesh(motor, [file.surface(turned(parts.take('motor__case')), w[motor], MOTOR)]))
        file.child(hinge, f'X57_tip_nacelle_{number}')
        file.dress(f'X57_tip_nacelle_{number}', file.mesh(f'X57_tip_nacelle_{number}', [file.surface(lamps(turned(parts.take('nacelle__body')), -1 if left else 1), w[hinge], PAINT)]))
        file.dress(rotor, file.mesh(rotor, [file.surface(turned(parts.take('tiphub__spinner', at=hub_at)), w[rotor], MOTOR)]))
        file.child(rotor, f'X57_tip_blades_{number}')
        file.dress(f'X57_tip_blades_{number}', file.mesh(f'X57_tip_blades_{number}', [file.surface(turned(parts.take('tipblades__blades', at=hub_at)), w[rotor], BLADE, tag=2 * channel + 3)]))
        file.child(rotor, f'X57_tip_sweep_{number}', scale=[SWEEP_SCALE] * 3)
        file.dress(f'X57_tip_sweep_{number}', file.mesh(f'X57_tip_sweep_{number}', [annulus(file, flip(disc) if left else disc, w[rotor], channel, 0)]))
    # high-lift propellers: two hands, each drawn six times
    disc = sweep(parts.take('liftblades__blades'), 5, 1, 0, 6, 40)
    for side, names in LIFT.items():
        turned = port if side > 0 else lambda c: c
        frame = rotor_frame(w['X57_inboard_rotor_' + names[0]], side)
        hub = file.mesh(f'X57_lift_hub_{side}', [file.surface(turned(parts.take('lifthub__spinner')), frame, PAINT)])
        blade = file.mesh(f'X57_lift_blades_{side}', [file.surface(turned(parts.take('liftblades__blades')), frame, BLADE, tag=2 * LIFT_CHANNEL + 3)])
        blur = file.mesh(f'X57_lift_sweep_{side}', [annulus(file, flip(disc) if side > 0 else disc, frame, LIFT_CHANNEL, 0)])
        for name in names:
            rotor = 'X57_inboard_rotor_' + name
            file.dress(rotor, hub)
            file.child(rotor, 'X57_inboard_blades_' + name, mesh=blade)
            file.child(rotor, 'X57_inboard_sweep_' + name, mesh=blur, scale=[SWEEP_SCALE] * 3)
    # cabin
    inside = both('cabin__lining') + parts.take('cabin__deck_centre')
    file.child('AeroDT_Cabin', 'Cabin_interior', mesh=file.mesh('Cabin_interior', [file.surface(inside, w['AeroDT_Cabin'], CABIN)]))
    seat = file.mesh('Cabin_seat', [file.surface(parts.take('seat__seat'), np.eye(4), CABIN)])
    for name in SEATS:
        file.child(name, name + '_upholstery', mesh=seat)
    file.gear = gear(file, parts)
    return file


def annulus(file, shape, frame, channel, _=None):
    p, n, c, uv, t = shape
    back = np.linalg.inv(frame)
    move = frame[:3, 3] if np.abs(frame[:3, 3]).max() else np.zeros(3)
    q = (p + move) @ back[:3, :3].T + back[:3, 3]
    m = n @ frame[:3, :3]
    m /= np.linalg.norm(m, axis=1, keepdims=True)
    if np.linalg.det(frame[:3, :3]) < 0:
        t = t[:, ::-1]
    a = {'POSITION': file.put(q.astype(np.float32), 'VEC3', bounds=True), 'NORMAL': file.put(m.astype(np.float32) + np.float32(0), 'VEC3'),
         'COLOR_0': file.put(c.astype(np.float32), 'VEC4'), 'TEXCOORD_0': file.put(np.zeros((len(q), 2), np.uint16), 'VEC2', normalized=True),
         'TEXCOORD_1': file.put((uv + (2 * channel, 0)).astype(np.float32), 'VEC2')}
    return {'attributes': a, 'indices': file.put(t.reshape(-1).astype(np.uint16), 'SCALAR', index=True), 'material': file.first + SHAPES.index(SWEEP), 'mode': 4}


def far_model(rig, blob, parts, level):
    """The exterior alone on the same moving nodes: seventeen draws. Each propeller and its sweep are one draw."""
    file = File(*bare(rig), FLOOR['far'])
    w = file.world
    both = lambda name: parts.take(name, level) + port(parts.take(name, level))
    body = [c for name in ('hull', 'wing', 'tail', 'pods', 'gear') for c in both('body__' + name)] + parts.take('body__noseleg_centre', level)
    spin = parts.take('lifthub__spinner', level)
    for side, names in LIFT.items():
        for name in names:
            at = w['X57_inboard_rotor_' + name][:3, 3]
            body += [(f, p + at, n, v, t) for f, p, n, v, t in (port(spin) if side > 0 else spin)]
    file.dress('x57', file.mesh('X57_airframe', [file.surface(body, w['x57'], PAINT)]))
    rings, segments = ((5, 36), (3, 18))[level - 1]
    hub_at = w['X57_tip_rotor_2'][:3, 3]
    black = lambda chunks: [('carbon' if f in ('motor', 'spinner') else f, *rest) for f, *rest in chunks]
    disc = sweep(parts.take('tipblades__blades', level), 3, -1, 0, rings, segments)
    for number, (channel, left) in TIPS.items():
        turned = port if left else lambda c: c
        motor, rotor = f'X57_tip_motor_{number}', f'X57_tip_rotor_{number}'
        whole = parts.take('nacelle__body', level) + parts.take('motor__case', level) + parts.take('tiphub__spinner', level, hub_at)
        file.dress(motor, file.mesh(motor, [file.surface(lamps(turned(black(whole)), -1 if left else 1), w[motor], PAINT)]))
        shape = flip(disc) if left else disc
        shape = (shape[0] + w[rotor][:3, 3], shape[1], shape[2], shape[3] + (2 * channel, 0), shape[4])
        file.child(rotor, f'X57_tip_blades_{number}', mesh=file.mesh(f'X57_tip_blades_{number}', [
            file.surface(turned(parts.take('tipblades__blades', level, hub_at)), w[rotor], BLADE, shape, 2 * channel + 3)]))
        file.child(rotor, f'X57_tip_sweep_{number}')
    disc = sweep(parts.take('liftblades__blades', level), 5, 1, 0, (4, 3)[level - 1], (30, 15)[level - 1])
    for side, names in LIFT.items():
        turned = port if side > 0 else lambda c: c
        frame = rotor_frame(w['X57_inboard_rotor_' + names[0]], side)
        shape = flip(disc) if side > 0 else disc
        shape = (*shape[:3], shape[3] + (2 * LIFT_CHANNEL, 0), shape[4])
        blade = file.mesh(f'X57_lift_blades_{side}', [file.surface(turned(parts.take('liftblades__blades', level)), frame, BLADE, shape, 2 * LIFT_CHANNEL + 3)])
        for name in names:
            file.child('X57_inboard_rotor_' + name, 'X57_inboard_blades_' + name, mesh=blade)
            file.child('X57_inboard_rotor_' + name, 'X57_inboard_sweep_' + name)
    doc = file.doc                                            # materials nobody wears
    used = sorted({p['material'] for m in doc['meshes'] for p in m['primitives']})
    for m in doc['meshes']:
        for p in m['primitives']:
            p['material'] = used.index(p['material'])
    doc['materials'] = [doc['materials'][i] for i in used]
    return file


def bare(rig):
    """The rig without cabin, doors and people."""
    keep, doc = [], {k: copy.deepcopy(v) for k, v in rig.items() if k in ('asset', 'scene', 'scenes', 'nodes')}
    top = next(i for i in doc['scenes'][0]['nodes'] if doc['nodes'][i]['name'] == 'Flight_ground_datum')

    def walk(i):
        keep.append(i)
        for c in doc['nodes'][i].get('children', []):
            walk(c)
    walk(top)
    drop = lambda n: n.startswith(('X57_aileron', 'X57_elevator', 'X57_rudder', 'X57_cabin_glazing'))
    keep = sorted(i for i in keep if not drop(doc['nodes'][i]['name']))
    number = {old: new for new, old in enumerate(keep)}
    nodes = []
    for i in keep:
        n = doc['nodes'][i]
        n.pop('mesh', None)
        if 'children' in n:
            n['children'] = [number[c] for c in n['children'] if c in number]
            if not n['children']:
                del n['children']
        nodes.append(n)
    doc['nodes'], doc['scenes'][0]['nodes'], doc['buffers'] = nodes, [number[top]], [{'byteLength': 0}]
    return doc, b''


def extract(source, target):
    """source/rig.glb from the file flown before: its nodes without their meshes, and the seated people as they are."""
    doc, blob = read_glb(source)
    order = []

    def walk(i):
        name = doc['nodes'][i].get('name', '')
        if name.startswith('Cabin_') and not name.startswith(('Cabin_occupant', *SEATS)) or any(name.startswith(s + '_') for s in SEATS):
            return
        order.append(i)
        for c in doc['nodes'][i].get('children', []):
            walk(c)
    for i in doc['scenes'][doc.get('scene', 0)]['nodes']:
        walk(i)
    number = {old: new for new, old in enumerate(order)}
    out = {'asset': {'version': '2.0', 'generator': 'AeroDT ' + Path(TOOL).name}, 'scene': 0, 'scenes': [{'name': 'Scene', 'nodes': [number[i] for i in doc['scenes'][0]['nodes']]}],
           'nodes': [], 'meshes': [], 'materials': [], 'textures': [], 'images': [], 'samplers': [], 'accessors': [], 'bufferViews': [], 'buffers': [{}]}
    data, moved = bytearray(), {}

    def view(i):
        v = doc['bufferViews'][i]
        data.extend(b'\0' * (-len(data) % 4))
        out['bufferViews'].append({**v, 'buffer': 0, 'byteOffset': len(data)})
        data.extend(blob[v.get('byteOffset', 0):v.get('byteOffset', 0) + v['byteLength']])
        return len(out['bufferViews']) - 1

    def move(kind, i):
        if (kind, i) in moved:
            return moved[kind, i]
        item = copy.deepcopy(doc[kind][i])
        if kind == 'accessors':
            v = accessor(doc, blob, i)
            slim = None                                         # the same people in the smallest types that hold them
            if item['type'] == 'SCALAR' and v.max() < 65535:
                slim = v.astype(np.uint16), 5123, False
            elif item['type'] == 'VEC4' and item['componentType'] == 5123:
                slim = np.round(v * 255).astype(np.uint8), 5121, True
            elif item['type'] == 'VEC2' and v.min() >= 0 and v.max() <= 1:
                slim = np.round(v * 65535).astype(np.uint16), 5123, True
            if slim:
                target = doc['bufferViews'][item['bufferView']].get('target')
                data.extend(b'\0' * (-len(data) % 4))
                raw = np.ascontiguousarray(slim[0]).tobytes()
                out['bufferViews'].append({'buffer': 0, 'byteOffset': len(data), 'byteLength': len(raw), **({'target': target} if target else {})})
                data.extend(raw)
                item = {'bufferView': len(out['bufferViews']) - 1, 'componentType': slim[1], 'count': item['count'], 'type': item['type'], **({'normalized': True} if slim[2] else {})}
                out['accessors'].append(item)
                moved[kind, i] = len(out['accessors']) - 1
                return moved[kind, i]
        if kind in ('accessors', 'images'):
            item['bufferView'] = move('bufferViews', item['bufferView'])
        if kind == 'textures':
            item['source'] = move('images', item['source'])
            if 'sampler' in item:
                item['sampler'] = move('samplers', item['sampler'])
        if kind == 'materials':
            def walk_(v):
                for k, x in v.items():
                    if isinstance(x, dict):
                        if k.lower().endswith('texture'):
                            x['index'] = move('textures', x['index'])
                        walk_(x)
            walk_(item)
        if kind == 'bufferViews':
            moved[kind, i] = view(i)
            return moved[kind, i]
        out[kind].append(item)
        moved[kind, i] = len(out[kind]) - 1
        return moved[kind, i]
    for i in order:
        n = copy.deepcopy(doc['nodes'][i])
        mesh = n.pop('mesh', None)
        if mesh is not None and n['name'].endswith('_figure'):
            m = copy.deepcopy(doc['meshes'][mesh])
            for p in m['primitives']:
                p['attributes'] = {k: move('accessors', v) for k, v in p['attributes'].items()}
                p['indices'], p['material'] = move('accessors', p['indices']), move('materials', p['material'])
            out['meshes'].append(m)
            n['mesh'] = len(out['meshes']) - 1
        if 'children' in n:
            n['children'] = [number[c] for c in n['children'] if c in number]
            if not n['children']:
                del n['children']
        out['nodes'].append(n)
    used = {e for item in out['materials'] for e in item.get('extensions', {})}
    if used:
        out['extensionsUsed'] = sorted(used)
    out['buffers'][0]['byteLength'] = len(data)
    write_glb(target, out, bytes(data))


def write(file, path):
    file.doc['buffers'] = [{'byteLength': len(file.blob)}]
    for key in [k for k, v in file.doc.items() if v == []]:
        del file.doc[key]
    write_glb(path, file.doc, bytes(file.blob))
    return path.read_bytes()


def drawn(doc):
    """(draws, triangles) of the default scene."""
    draws = count = 0

    def walk(i):
        nonlocal draws, count
        n = doc['nodes'][i]
        if 'mesh' in n:
            for p in doc['meshes'][n['mesh']]['primitives']:
                draws, count = draws + 1, count + doc['accessors'][p['indices']]['count'] // 3
        for c in n.get('children', []):
            walk(c)
    for i in doc['scenes'][0]['nodes']:
        walk(i)
    return draws, count


def build(folder, source=FOLDER):
    rig, blob = read_glb(source / RIG)
    parts, light = Parts(source / PARTS), Parts(source / FAR_PARTS)
    files = [near_model(rig, blob, parts), far_model(rig, blob, light, 1), far_model(rig, blob, light, 2)]
    return files, [write(f, folder / name) for f, name in zip(files, (NEAR, FAR, COMPACT))], parts, light


def record(meta, files, data, parts, light, source=FOLDER):
    flight = meta['flight_visual']
    a, b, c = data
    unique = lambda f: sum(len(m['primitives']) for m in f.doc['meshes'])
    flight |= {'path': NEAR, 'sha256': sha(a), 'bytes': len(a), 'distant_path': FAR, 'distant_sha256': sha(b), 'distant_bytes': len(b),
               'distant_articulated': True, 'distant_rotor_exposure': True, 'compact_path': COMPACT, 'compact_sha256': sha(c), 'compact_bytes': len(c),
               'compact_source_sha256': sha(b)}
    flight['note'] = ('Hypothetical wing-tip VTOL conversion, not real X-57 capability: the whole tip nacelle turns on a trunnion at the wing tip. '
                      'The twelve inboard propellers turn only at tilt >=85 deg by user display policy, not actual X-57 high-lift operation, and are drawn unfolded. '
                      'Airframe modelled anew on the sections of NASA\'s own model.glb, which is kept as it is; .0254 scale, rig nodes and pivots retained. '
                      'The belly below y .75 m is raised (by .22 m at the lowest line, .33 m at the nose) to stand on wheels within the recorded height. '
                      'Own neutral white scheme; clear glazing, alpha .12. Cabin at the recorded size, about a third of life size.')
    if files[0].gear:
        flight['landing_gear'] = files[0].gear
        flight['note'] += ' In the near model the legs give under load, the wheels roll and the nose wheel steers; from afar they stand still.'
    draws, count = drawn(files[0].doc)
    flight['exterior'] = {'version': VERSION, 'tool': TOOL, 'modelled_by': 'tools/visual_assets/blender/x57_parts.py', 'rig': RIG,
                          'rig_sha256': sha((source / RIG).read_bytes()), 'parts': PARTS, 'parts_sha256': parts.sha256,
                          'draws': draws, 'primitives': unique(files[0]), 'triangles': count}
    for key, f, src in (('exterior_lod', files[1], (NEAR, a)), ('exterior_compact', files[2], (FAR, b))):
        draws, count = drawn(f.doc)
        flight[key] = {'version': VERSION, 'tool': TOOL, 'source': src[0], 'source_sha256': sha(src[1]), 'parts': FAR_PARTS, 'parts_sha256': light.sha256,
                       'draws': draws, 'primitives': unique(f), 'triangles': count, 'nodes': len(f.doc['nodes'])}
    for node in flight['rotors']['nodes']:
        family, tail = ('tip', node['name'].rsplit('_', 1)[1]) if '_tip_' in node['name'] else ('inboard', node['name'].removeprefix('X57_inboard_rotor_'))
        node |= {'blade_node': f'X57_{family}_blades_{tail}', 'blur_node': f'X57_{family}_sweep_{tail}',
                 'exposure_channel': TIPS[tail][0] if family == 'tip' else LIFT_CHANNEL}
    if 'cabin_people' in flight:
        flight['cabin_people'] |= {'source': RIG, 'source_sha256': sha((source / RIG).read_bytes())}
    meta['cockpit']['interior'] = 'turnaround_model.glb: AeroDT_Cabin; own flight deck at the recorded display rectangles, illustrative, not certified dimensions'
    return meta


def save(meta):
    path = FOLDER / 'asset.json'
    old = path.read_bytes().decode('utf-8')
    eol = '\r\n' if '\r\n' in old else '\n'
    text = json.dumps(meta, ensure_ascii=False, indent=2).replace('\n', eol) + (eol if old.endswith('\n') else '')
    spare = path.with_suffix('.json.new')
    spare.write_bytes(text.encode('utf-8'))
    os.replace(spare, path)


def pictures(meta):
    """Library portrait and practice picture of the flown file, tip rotors up as it stands before take-off."""
    doc, blob = read_glb(FOLDER / NEAR)
    for node in doc['nodes']:
        if node.get('name', '').startswith('X57_tip_hinge_'):
            node['rotation'] = [0, 0, -math.sqrt(.5), math.sqrt(.5)]
    with tempfile.TemporaryDirectory() as spare:
        posed = Path(spare) / 'posed.glb'
        write_glb(posed, doc, bytes(blob))
        subprocess.run(['node', str(Path(__file__).with_name('render_aircraft_views.cjs')), '--model', str(posed), '--out', spare,
                        '--views', 'thumbnail,practice', '--portrait', 'fitted'], check=True, stdout=subprocess.DEVNULL)
        image = (Path(spare) / 'thumbnail.jpg').read_bytes()
        (FOLDER / 'practice.webp').write_bytes((Path(spare) / 'practice.webp').read_bytes())
    old, name = meta['thumbnail']['path'], f'thumbnail_flight_{sha(image)[:12]}.jpg'
    (FOLDER / name).write_bytes(image)
    if old != name and old.startswith('thumbnail_flight_'):
        (FOLDER / old).unlink(missing_ok=True)
    meta['thumbnail'] = {'path': name, 'bytes': len(image), 'sha256': sha(image), 'source_model_sha256': meta['flight_visual']['sha256'],
                         'variant': 'flight', 'width': 960, 'height': 640, 'view': 'tip rotors up, front three-quarter, fitted'}
    return meta


def main():
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument('--check', action='store_true', help='write nothing; exit 1 unless the library holds exactly this')
    p.add_argument('--preview', help='write the models to this folder and leave the library alone')
    p.add_argument('--source', default=str(FOLDER), help='folder whose source/ holds rig and parts')
    p.add_argument('--extract', help='write source/rig.glb from this older flown file, then stop')
    p.add_argument('--pictures', action='store_true', help='draw the portrait and the practice picture again (headless Edge)')
    a = p.parse_args()
    source = Path(a.source)
    if a.extract:
        (source / 'source').mkdir(exist_ok=True)
        extract(Path(a.extract), source / RIG)
        print(json.dumps({'rig': sha((source / RIG).read_bytes()), 'bytes': (source / RIG).stat().st_size}))
        return 0
    with tempfile.TemporaryDirectory() as spare:
        files, data, parts, light = build(Path(a.preview or spare), source)
        facts = {n: [len(d), *drawn(f.doc), sha(d)[:12]] for n, d, f in zip((NEAR, FAR, COMPACT), data, files)}
        if a.check:
            meta = json.loads((FOLDER / 'asset.json').read_text(encoding='utf-8'))
            now = json.dumps(meta, sort_keys=True)
            ok = all(d == (FOLDER / n).read_bytes() for n, d in zip((NEAR, FAR, COMPACT), data)) and json.dumps(record(meta, files, data, parts, light), sort_keys=True) == now
            print(json.dumps({'ok': ok, **facts}))
            return 0 if ok else 1
        if not a.preview:
            meta = json.loads((FOLDER / 'asset.json').read_text(encoding='utf-8'))
            for name, d in zip((NEAR, FAR, COMPACT), data):
                (FOLDER / (name + '.new')).write_bytes(d)
                os.replace(FOLDER / (name + '.new'), FOLDER / name)
            meta = record(meta, files, data, parts, light, source)
            save(pictures(meta) if a.pictures else meta)
        else:
            meta = json.loads((FOLDER / 'asset.json').read_text(encoding='utf-8'))
            (Path(a.preview) / 'asset.json').write_text(json.dumps(record(meta, files, data, parts, light, source), ensure_ascii=False, indent=1), encoding='utf-8')
    print(json.dumps(facts, indent=1))
    return 0


if __name__ == '__main__':
    sys.exit(main())
