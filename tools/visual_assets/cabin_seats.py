"""The seat of the transplanted cabins as the flight models carry it: one mesh of two draws, shared by every seat node.

    python cabin_seats.py parts.glb          # pin a Blender export of blender/seat_parts.py beside the cockpit module

Padding, welts and webbing share the leather's grain and take their colour from the vertices; shell, struts and
buckles share one satin finish. The cushion stands where the seat it replaces had it, so nobody aboard moves.
"""
from __future__ import annotations

import hashlib
import json
import sys
from pathlib import Path

import numpy as np

from cabin_liner import linear
from cockpit_module import HOME, put, tangents
from glb_scene import accessor
from split_rotor_nodes import read_glb

SOFT = {'leather': (.190, .272, .312), 'insert': (.420, .512, .540), 'stitch': (.800, .765, .670), 'belt': (.330, .345, .352)}
HARD = {'shell': (.345, .368, .388), 'metal': (.600, .615, .625), 'dark': (.105, .115, .123)}
UNIT = .48                                                   # the seat unit it is modelled at (seat_parts.py)
GRAIN = .085                                                 # file units at that size the leather's picture covers
MESH = 'Realistic_contoured_seat'
PINNED = HOME / 'seat_parts.glb'


def load(path=PINNED):
    """{'soft'|'hard': columns} at the modelled size."""
    doc, blob = read_glb(Path(path))
    out = {}
    for kind, tones in (('soft', SOFT), ('hard', HARD)):
        P, N, C, F, count = [], [], [], [], 0
        for name, tone in tones.items():
            node = next(n for n in doc['nodes'] if n.get('name') == name)
            for prim in doc['meshes'][node['mesh']]['primitives']:
                at = {k: accessor(doc, blob, v) for k, v in prim['attributes'].items()}
                f = accessor(doc, blob, prim['indices']).astype(np.int64).reshape(-1, 3)
                p, n = at['POSITION'], at['NORMAL']
                a, b, c = (p[f[:, i]] for i in range(3))
                f = f[np.linalg.norm(np.cross(b - a, c - a), axis=1) > 1e-10]
                P.append(p); N.append(n / np.maximum(np.linalg.norm(n, axis=1, keepdims=True), 1e-9))
                C.append(at['COLOR_0'][:, :3] * linear(tone)); F.append(f + count); count += len(p)
        p, n, c, f = (np.concatenate(v) for v in (P, N, C, F))
        axis = np.argmax(np.abs(n), axis=1)
        uv = np.where((axis == 0)[:, None], p[:, [2, 1]], np.where((axis == 1)[:, None], p[:, [0, 2]], p[:, [0, 1]])) / GRAIN
        out[kind] = dict(POSITION=p.astype(np.float32), NORMAL=n.astype(np.float32), TANGENT=tangents(p, n, uv, f), TEXCOORD_0=uv.astype(np.float32),
                         COLOR_0=np.uint8(np.rint(255 * np.clip(np.c_[c, np.ones(len(c))], 0, 1))), faces=f)
    return out


def install(doc, blob, names, unit, grain):
    """Give every seat node in `names` the one new mesh, at this cabin's seat unit. `grain`: the leather normal picture's texture."""
    base = len(doc['materials'])
    doc['materials'] += [
        {'name': 'Realistic_cabin_leather', 'pbrMetallicRoughness': {'baseColorFactor': [1, 1, 1, 1], 'metallicFactor': 0.0, 'roughnessFactor': .62},
         'normalTexture': {'index': grain, 'scale': .45}},
        {'name': 'Realistic_cabin_shell', 'pbrMetallicRoughness': {'baseColorFactor': [1, 1, 1, 1], 'metallicFactor': .30, 'roughnessFactor': .42}}]
    prims = []
    parts = load()
    for i, kind in enumerate(('soft', 'hard')):
        c = parts[kind]
        columns = ('POSITION', 'NORMAL', 'TANGENT', 'TEXCOORD_0', 'COLOR_0') if kind == 'soft' else ('POSITION', 'NORMAL', 'COLOR_0')
        at = {n: put(doc, blob, c[n] * np.float32(unit / UNIT) if n == 'POSITION' else c[n], 34962, n == 'COLOR_0', n == 'POSITION') for n in columns}
        prims.append({'attributes': at, 'indices': put(doc, blob, c['faces'].reshape(-1).astype(np.uint16), 34963), 'material': base + i, 'mode': 4})
    doc['meshes'].append({'name': MESH, 'primitives': prims})
    done = 0
    for node in doc['nodes']:
        if node.get('name') in {n + '_upholstery' for n in names}: node['mesh'] = len(doc['meshes']) - 1; done += 1
    if done < len(names): raise ValueError(f'{done} of {len(names)} seats found')
    return sum(len(c['faces']) for c in parts.values())


if __name__ == '__main__':
    data = Path(sys.argv[1]).read_bytes()
    PINNED.write_bytes(data)
    print(json.dumps({'sha256': hashlib.sha256(data).hexdigest(), 'triangles': {k: len(v['faces']) for k, v in load().items()}}))
