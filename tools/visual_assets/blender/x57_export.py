"""Bakes the ambient occlusion of the X-57's parts in Cycles and writes them as plain GLB files (one node to a part)."""
import hashlib
import json
import math
import struct
import sys
from pathlib import Path

import numpy as np

MIRROR = np.array([1., 1., -1.])
ALONE = ('tipblades', 'liftblades', 'tiphub', 'lifthub', 'seat')      # baked by themselves, not in the airframe
CLEAR = {'glass', 'clear', 'navlamp'}


def objects(name, geo, mirror=False, at=(0, 0, 0)):
    """A Blender mesh of a part; returns (object, finishes, offsets)."""
    import bpy
    P, N, T, tone, count, spans = [], [], [], [], 0, []
    for finish in sorted(geo.parts):
        for p, n, t in geo.parts[finish]:
            P.append(p + at), N.append(n), T.append(t + count), spans.append((finish, count, len(p)))
            tone += [finish] * len(t)
            count += len(p)
    P, N, T = np.concatenate(P), np.concatenate(N), np.concatenate(T)
    if mirror:
        P, N, T = P * MIRROR, N * MIRROR, T[:, ::-1]
    me = bpy.data.meshes.new(name)
    me.from_pydata([(p[0], -p[2], p[1]) for p in P], [], T.tolist())
    me.polygons.foreach_set('use_smooth', np.ones(len(T), bool))
    me.normals_split_custom_set_from_vertices([(n[0], -n[2], n[1]) for n in N])
    ob = bpy.data.objects.new(name, me)
    bpy.context.collection.objects.link(ob)
    return ob, P, N, T, spans, tone


def bake(parts, samples, distance):
    """{part: occlusion of every point of its chunks, in order}."""
    import bpy
    import aero_kit as kit
    kit.reset()
    made, shade = {}, {}
    homes = {}
    order = sorted(parts, key=lambda name: (name.startswith('gear__'), name))      # the landing gear last: the places of the rest stay
    for k, (name, geo) in enumerate((name, parts[name]) for name in order):
        alone = name.startswith(ALONE)
        homes[name] = np.array([0, 40. + 6 * k, 0]) if alone else np.zeros(3)
        solid = type(geo)()
        solid.parts = {f: c for f, c in geo.parts.items() if f not in CLEAR}
        if not solid.parts:
            continue
        made[name] = (objects(name, solid, at=homes[name]), solid)
        if not alone and not name.endswith('_centre'):
            objects(name + '.port', solid, True)
    kit.bake_occlusion([m[0][0] for m in made.values()], distance=distance, samples=samples, low=0.)
    for name, ((ob, P, N, T, spans, tone), solid) in made.items():
        a = ob.data.color_attributes['Color']
        c = np.empty(len(a.data) * 4, 'f')
        a.data.foreach_get('color', c)
        corner = np.empty(len(ob.data.loops), 'i')
        ob.data.loops.foreach_get('vertex_index', corner)
        c = c.reshape(-1, 4)[:, 0]
        total, weight = np.bincount(corner, c, len(P)), np.bincount(corner, minlength=len(P))
        v = np.where(weight > 0, total / np.maximum(weight, 1), 1.)
        key = np.round(np.column_stack([P * 2000, N * 4])).astype(np.int64)      # one value where chunks meet
        _, inv = np.unique(key, axis=0, return_inverse=True)
        inv = inv.reshape(-1)
        v = (np.bincount(inv, v * weight) / np.maximum(np.bincount(inv, weight), 1e-9))[inv]
        shade[name] = {}
        for finish, start, n in spans:
            shade[name].setdefault(finish, []).append(v[start:start + n])
    return shade


def write(path, parts, shade):
    doc = {'asset': {'version': '2.0', 'generator': 'x57_parts.py'}, 'scene': 0, 'scenes': [{'nodes': []}], 'nodes': [], 'meshes': [], 'materials': [],
           'accessors': [], 'bufferViews': [], 'buffers': [{}]}
    blob, names = bytearray(), []

    def put(v, kind, target, bounds=False, normal=False):
        v = np.ascontiguousarray(v)
        blob.extend(b'\0' * (-len(blob) % 4))
        doc['bufferViews'].append({'buffer': 0, 'byteOffset': len(blob), 'byteLength': v.nbytes, 'target': target})
        blob.extend(v.tobytes())
        a = {'bufferView': len(doc['bufferViews']) - 1, 'componentType': {'float32': 5126, 'uint32': 5125, 'uint8': 5121, 'int16': 5122}[v.dtype.name], 'count': len(v), 'type': kind}
        if normal:
            a['normalized'] = True
        if bounds:
            a |= {'min': [float(x) for x in v.min(0)], 'max': [float(x) for x in v.max(0)]}
        doc['accessors'].append(a)
        return len(doc['accessors']) - 1
    report = {}
    for name in sorted(parts):
        prims = []
        for finish in sorted(parts[name].parts):
            chunks = parts[name].parts[finish]
            P, N = np.concatenate([c[0] for c in chunks]), np.concatenate([c[1] for c in chunks])
            starts = np.cumsum([0] + [len(c[0]) for c in chunks[:-1]])
            T = np.concatenate([c[2] + s for c, s in zip(chunks, starts)])
            v = np.concatenate(shade[name][finish]) if finish in shade.get(name, {}) else np.ones(len(P))
            used, back = np.unique(T, return_inverse=True)
            P, N, v, T = P[used], N[used], v[used], back.reshape(-1, 3)
            Q, M, V = P.astype(np.float32), np.round(N * 32767).astype(np.int16), np.round(clip01(v) * 255).astype(np.uint8)
            rows = np.column_stack([np.round(P * 1e6).astype(np.int64), M, V])
            _, first, inv = np.unique(rows, axis=0, return_index=True, return_inverse=True)
            T = inv.reshape(-1)[T]
            T = T[(T[:, 0] != T[:, 1]) & (T[:, 1] != T[:, 2]) & (T[:, 0] != T[:, 2])]
            Q, M, V = Q[first], M[first], V[first]
            if finish not in names:
                names.append(finish)
                doc['materials'].append({'name': 'fin_' + finish})
            prims.append({'attributes': {'POSITION': put(Q, 'VEC3', 34962, True), 'NORMAL': put(np.column_stack([M, np.zeros(len(M), np.int16)])[:, :3].copy() if False else np.float32(M / 32767.), 'VEC3', 34962),
                                         'COLOR_0': put(np.column_stack([V, V, V, np.full(len(V), 255, np.uint8)]), 'VEC4', 34962, normal=True)},
                          'indices': put(T.reshape(-1).astype(np.uint32), 'SCALAR', 34963), 'material': names.index(finish), 'mode': 4})
            report[name] = report.get(name, 0) + len(T)
        doc['meshes'].append({'name': name, 'primitives': prims})
        line = getattr(parts[name], 'line', None)                  # a moving part of the landing gear: where it turns or slides
        doc['nodes'].append({'name': name, 'mesh': len(doc['meshes']) - 1, **({'extras': {'line': line}} if line else {})})
        doc['scenes'][0]['nodes'].append(len(doc['nodes']) - 1)
    doc['buffers'][0]['byteLength'] = len(blob)
    text = json.dumps(doc, separators=(',', ':')).encode()
    text += b' ' * (-len(text) % 4)
    blob.extend(b'\0' * (-len(blob) % 4))
    data = struct.pack('<4sII', b'glTF', 2, 28 + len(text) + len(blob)) + struct.pack('<I4s', len(text), b'JSON') + text + struct.pack('<I4s', len(blob), b'BIN\0') + bytes(blob)
    path.write_bytes(data)
    print(json.dumps({'file': str(path), 'bytes': len(data), 'sha256': hashlib.sha256(data).hexdigest(), 'triangles': sum(report.values()), 'parts': report}, indent=1))


def clip01(v):
    return np.clip(v, 0, 1)


def run(build, folder, options):
    folder.mkdir(parents=True, exist_ok=True)
    quick = '--no-bake' in options
    near = build(0)
    write(folder / 'parts.glb', near, {} if quick else bake(near, 192, .22))
    far = {f'{k}.{level}': g for level in (1, 2) for k, g in build(level).items()}
    write(folder / 'parts_far.glb', far, {})
