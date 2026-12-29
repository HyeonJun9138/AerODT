"""Publish the deck facilities from their pinned Blender exports: one opaque primitive and one of glass each.

Blender (tools/visual_assets/blender/facility_*.py) writes models/visual_assets/procedural/vertiport_facilities/source/,
in metres, a material per finish and contact shade in the vertex colour. This step needs no Blender: it paints the atlas
(facility_atlas.py), folds every finish into one primitive, squeezes the piece into the unit envelope the page and Cinema
scale it from, and records what it made. The same bytes every time.

    python tools/visual_assets/publish_deck_facilities.py            # all of them
"""
import hashlib
import json
import struct
from pathlib import Path

import numpy as np

import facility_atlas as atlas
import glb_scene

ROOT = Path(__file__).resolve().parents[2]
OUT = ROOT / 'models/visual_assets/procedural/vertiport_facilities'
SOURCE = OUT / 'source'

# The lounge plan's own numbers (models/vertiport_layout.py, LOUNGE_*), written out again rather than imported: a tool
# that makes a model for the display does not reach into the environment model. tests/web_live/test_gate_lounge.py
# holds the two to each other.
LOUNGE = {
    'size_m': [9.6, 5.2, 3.6], 'axes': "x: along the row from the cabinet's end; y: up; z: front (the stand) to back",
    'stair_m': [[3.4, 3.2], [3.4, .55]], 'door_m': [6.2, 1.8],
    'seats_m': [[round(2.9 + .62 * k, 3), 4.55, 'front'] for k in range(10)] + [[8.95, round(1.2 + .62 * k, 3), 'row'] for k in range(4)],
}
# file: (atlas, kind, size across/up/front to back in metres, where the source's origin is in that box, extra record)
FACILITIES = {
    'charging_station': ('charger', 'charger', (2.38, 2.64, 2.38), (1.19, 0, 1.19),
                         {'size_m': [2.38, 2.38, 2.64], 'axes': 'x: across; y: up; z: front (the stand) to back', 'outlet_m': [0, 1.32, -.45]}),
    'gate_lounge': ('lounge', 'lounge', (9.6, 3.6, 5.2), (0, 0, 0), LOUNGE),
    'gate_lounge_party': ('lounge', 'lounge', (9.6, 3.6, 5.2), (0, 0, 0),
                          {**LOUNGE, 'party_wall_m': {'from': 5.54, 'depth': 4.33}}),
}
GLASS_COLOUR = [.70, .82, .85, .16]


def read_parts(path):
    """Every primitive of a Blender export as world-space triangles: finish, positions, normals, uv, shade."""
    doc, blob = glb_scene.read_glb(path)
    matrices = glb_scene.world_matrices(doc)
    for index, matrix in matrices.items():
        node = doc['nodes'][index]
        if 'mesh' not in node:
            continue
        for primitive in doc['meshes'][node['mesh']]['primitives']:
            get = lambda name: glb_scene.accessor(doc, blob, primitive['attributes'][name])
            order = glb_scene.accessor(doc, blob, primitive['indices']).astype(int).ravel()
            spin = matrix[:3, :3]
            p = get('POSITION') @ spin.T + matrix[:3, 3]
            n = get('NORMAL') @ np.linalg.inv(spin)
            n /= np.linalg.norm(n, axis=1, keepdims=True)
            shade = get('COLOR_0')[:, 0] if 'COLOR_0' in primitive['attributes'] else np.ones(len(p))
            uv = get('TEXCOORD_0') if 'TEXCOORD_0' in primitive['attributes'] else np.zeros((len(p), 2))
            finish = doc['materials'][primitive['material']]['name']
            yield node.get('name', ''), finish, p[order], n[order], uv[order], shade[order]


def weld(columns, shade):
    """Corners that are the same vertex become one; their baked shade is averaged so that no patch shows an edge."""
    key = np.concatenate([np.round(c * s).astype(np.int64) for c, s in columns], axis=1)
    _, first, back = np.unique(key, axis=0, return_index=True, return_inverse=True)
    back = back.ravel()
    order = np.argsort(first, kind='stable')
    place = np.empty(len(order), int)
    place[order] = np.arange(len(order))
    index = place[back]
    mean = np.bincount(index, shade) / np.bincount(index)
    return first[order], index, mean


class Glb:
    def __init__(self, generator):
        self.doc = {'asset': {'version': '2.0', 'generator': generator}, 'scene': 0, 'scenes': [{'nodes': []}], 'nodes': [], 'meshes': [],
                    'materials': [], 'buffers': [{}], 'bufferViews': [], 'accessors': []}
        self.buffer = bytearray()

    def view(self, raw, target=None):
        self.buffer += b'\0' * (-len(self.buffer) % 4)
        item = {'buffer': 0, 'byteOffset': len(self.buffer), 'byteLength': len(raw)}
        if target:
            item['target'] = target
        self.buffer += raw
        self.doc['bufferViews'].append(item)
        return len(self.doc['bufferViews']) - 1

    def accessor(self, values, kind, dtype, normalized=False, target=34962):
        codes = {'f4': 5126, 'u4': 5125, 'u2': 5123, 'u1': 5121}
        values = np.asarray(values)
        item = {'bufferView': self.view(values.astype('<' + dtype).tobytes(), target), 'componentType': codes[dtype], 'count': len(values), 'type': kind}
        if normalized:
            item['normalized'] = True
        if kind == 'VEC3' and dtype == 'f4':
            exact = values.astype('<f4')
            item.update(min=[float(v) for v in exact.min(0)], max=[float(v) for v in exact.max(0)])
        self.doc['accessors'].append(item)
        return len(self.doc['accessors']) - 1

    def save(self, path):
        self.buffer += b'\0' * (-len(self.buffer) % 4)
        self.doc['buffers'][0]['byteLength'] = len(self.buffer)
        text = json.dumps(self.doc, separators=(',', ':')).encode()
        text += b' ' * (-len(text) % 4)
        raw = struct.pack('<III', 0x46546C67, 2, 28 + len(text) + len(self.buffer)) + struct.pack('<II', len(text), 0x4E4F534A) + text
        raw += struct.pack('<II', len(self.buffer), 0x004E4942) + bytes(self.buffer)
        path.write_bytes(raw)
        return raw


def primitive(glb, columns, shade, material, colour=None, tint=None):
    """columns: positions, normals, uv, finish number and kind, each a row per corner."""
    p, n, uv, tag = columns
    pick, index, mean = weld([(p, 2e5), (n, 90), (uv, 16384), (tag, 1)] + ([(tint, 4096)] if tint is not None else []), shade)
    attributes = {'POSITION': glb.accessor(p[pick], 'VEC3', 'f4')}
    unit = n[pick].astype('f4')
    attributes['NORMAL'] = glb.accessor(unit / np.linalg.norm(unit, axis=1, keepdims=True), 'VEC3', 'f4')
    if tint is not None:
        rgb = np.clip(tint[pick] * mean[:, None], 0, 1)
        attributes['TEXCOORD_0'] = glb.accessor(np.round(np.clip(uv[pick], 0, 1) * 65535), 'VEC2', 'u2', True)
        attributes['COLOR_0'] = glb.accessor(np.round(np.concatenate([rgb, np.ones((len(pick), 1))], 1) * 255), 'VEC4', 'u1', True)
    attributes['TEXCOORD_1' if tint is not None else 'TEXCOORD_0'] = glb.accessor(tag[pick], 'VEC2', 'f4')
    if tint is None:                                   # glass carries no picture: both sets hold its number
        attributes['TEXCOORD_1'] = attributes['TEXCOORD_0']
    small = len(pick) < 65536
    return {'attributes': attributes, 'indices': glb.accessor(index, 'SCALAR', 'u2' if small else 'u4', target=34963), 'material': material}, len(index) // 3, len(pick)


def publish(name):
    asset, kind, size, origin, extra = FACILITIES[name]
    source = SOURCE / f'{name}.glb'
    solid, clear = [], []
    for _, finish, p, n, uv, shade in read_parts(source):
        p = (p + np.array(origin)) / np.array(size) - .5
        n = n * np.array(size)
        n /= np.linalg.norm(n, axis=1, keepdims=True)
        _, tint, look = atlas.finish_of(finish)
        tag = np.tile([atlas.FINISH[look], atlas.LIFT_LEAF.get(finish, atlas.KIND[kind])], (len(p), 1)).astype(float)
        (clear if look == 'glass' else solid).append((p, n, uv, tag, np.tile(atlas.linear(tint), (len(p), 1)), shade))
    glb = Glb('AerODT publish_deck_facilities.py')
    doc = glb.doc
    doc.update(images=[], textures=[], samplers=[{'magFilter': 9729, 'minFilter': 9987, 'wrapS': 33071, 'wrapT': 33071}])
    for raw in atlas.paint(asset):
        doc['images'].append({'bufferView': glb.view(raw), 'mimeType': 'image/png'})
        doc['textures'].append({'source': len(doc['images']) - 1, 'sampler': 0})
    doc['materials'].append({'name': 'facility', 'pbrMetallicRoughness': {'baseColorTexture': {'index': 0}, 'metallicRoughnessTexture': {'index': 1}},
                             'normalTexture': {'index': 2, 'scale': .8}, 'occlusionTexture': {'index': 1}, 'emissiveTexture': {'index': 3},
                             'emissiveFactor': [.62, .62, .62]})
    primitives, triangles, vertices = [], 0, 0
    for rows, material in ((solid, 0), (clear, 1)):
        if not rows:
            continue
        p, n, uv, tag, tint, shade = (np.concatenate(c) for c in zip(*rows))
        made, t, v = primitive(glb, (p, n, uv, tag), shade, material, tint=tint if material == 0 else None)
        primitives.append(made)
        triangles, vertices = triangles + t, vertices + v
    if clear:
        doc['materials'].append({'name': 'clear', 'pbrMetallicRoughness': {'baseColorFactor': GLASS_COLOUR, 'metallicFactor': 0, 'roughnessFactor': .08},
                                 'alphaMode': 'BLEND', 'doubleSided': True})
    doc['nodes'], doc['scenes'][0]['nodes'], doc['meshes'] = [{'name': 'Facility', 'mesh': 0}], [0], [{'name': name, 'primitives': primitives}]
    raw = glb.save(OUT / f'{name}.glb')
    return {'file': f'{name}.glb', 'bytes': len(raw), 'sha256': hashlib.sha256(raw).hexdigest(), 'triangles': triangles, 'vertices': vertices,
            'primitives': len(primitives), 'source': {'file': f'source/{name}.glb', 'sha256': hashlib.sha256(source.read_bytes()).hexdigest()}, **extra}


def record(reports=(), **parts):
    """Put the reports into the manifest, each in the place it had, and what is not a model file under its own name."""
    path = OUT / 'manifest.json'
    raw = path.read_bytes()
    newline = '\r\n' if b'\r\n' in raw else '\n'
    manifest = json.loads(raw)
    by_file = {r['file']: r for r in reports}
    manifest['assets'] = [by_file.pop(item['file'], item) for item in manifest['assets']] + list(by_file.values())
    manifest.update(parts)
    path.write_bytes((json.dumps(manifest, indent=2) + '\n').replace('\n', newline).encode('utf-8'))


if __name__ == '__main__':
    import sys
    made = [publish(name) for name in FACILITIES if (SOURCE / f'{name}.glb').exists() and (len(sys.argv) < 2 or name in sys.argv[1:])]
    record(made)
    print(json.dumps([{k: r[k] for k in ('file', 'bytes', 'triangles', 'vertices', 'primitives')} for r in made]))
