"""Read a GLB's scene as triangles in scene coordinates, and cast rays against them.

Used by build_kp2a_cockpit.py to fit a cockpit into an airframe it did not draw: how far
the skin and glazing are from a point in any direction. Reads plain float/int accessors
(no Draco or meshopt).
"""
from __future__ import annotations

import json
import struct
from pathlib import Path

import numpy as np

COMPONENTS = {5120: np.int8, 5121: np.uint8, 5122: np.int16, 5123: np.uint16, 5125: np.uint32, 5126: np.float32}
WIDTH = {'SCALAR': 1, 'VEC2': 2, 'VEC3': 3, 'VEC4': 4, 'MAT4': 16}


def read_glb(path):
    raw = Path(path).read_bytes()
    length = struct.unpack_from('<I', raw, 12)[0]
    doc = json.loads(raw[20:20 + length])
    offset = 20 + length
    bin_length = struct.unpack_from('<I', raw, offset)[0]
    return doc, raw[offset + 8:offset + 8 + bin_length]


def accessor(doc, blob, index):
    acc = doc['accessors'][index]
    view = doc['bufferViews'][acc['bufferView']]
    kind, width = COMPONENTS[acc['componentType']], WIDTH[acc['type']]
    start = view.get('byteOffset', 0) + acc.get('byteOffset', 0)
    stride = view.get('byteStride')
    item = np.dtype(kind).itemsize * width
    if stride and stride != item:
        rows = np.frombuffer(blob, np.uint8, acc['count'] * stride, start).reshape(acc['count'], stride)[:, :item]
        data = np.frombuffer(rows.tobytes(), kind).reshape(acc['count'], width)
    else:
        data = np.frombuffer(blob, kind, acc['count'] * width, start).reshape(acc['count'], width)
    if acc.get('normalized'):
        data = data.astype(float) / np.iinfo(kind).max
    return data.astype(float)


def node_matrix(node):
    if 'matrix' in node:
        return np.array(node['matrix'], float).reshape(4, 4).T
    t = np.array(node.get('translation', [0, 0, 0]), float)
    x, y, z, w = node.get('rotation', [0, 0, 0, 1])
    s = np.array(node.get('scale', [1, 1, 1]), float)
    r = np.array([[1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w)],
                  [2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w)],
                  [2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)]])
    m = np.eye(4)
    m[:3, :3] = r * s
    m[:3, 3] = t
    return m


def world_matrices(doc):
    """Scene-space matrix of every node reachable from the scene's roots."""
    out = {}

    def walk(index, parent):
        m = parent @ node_matrix(doc['nodes'][index])
        out[index] = m
        for child in doc['nodes'][index].get('children', []):
            walk(child, m)
    for root in doc['scenes'][doc.get('scene', 0)]['nodes']:
        walk(root, np.eye(4))
    return out


def triangles(doc, blob, keep=lambda node_name, material_name: True):
    """All triangles (n, 3, 3) in scene coordinates of the nodes and materials `keep` accepts."""
    mats = world_matrices(doc)
    out = []
    for index, m in mats.items():
        node = doc['nodes'][index]
        if 'mesh' not in node:
            continue
        for prim in doc['meshes'][node['mesh']]['primitives']:
            if prim.get('mode', 4) != 4:
                continue
            material = doc['materials'][prim['material']].get('name', '') if 'material' in prim else ''
            if not keep(node.get('name', ''), material):
                continue
            p = accessor(doc, blob, prim['attributes']['POSITION'])
            p = p @ m[:3, :3].T + m[:3, 3]
            idx = accessor(doc, blob, prim['indices']).astype(np.int64).ravel() if 'indices' in prim else np.arange(len(p))
            out.append(p[idx.reshape(-1, 3)])
    return np.concatenate(out) if out else np.zeros((0, 3, 3))


def cast(tris, origin, direction):
    """Distance along `direction` (unit) from `origin` to the nearest triangle, or inf."""
    origin, direction = np.asarray(origin, float), np.asarray(direction, float)
    e1, e2 = tris[:, 1] - tris[:, 0], tris[:, 2] - tris[:, 0]
    h = np.cross(direction, e2)
    det = np.einsum('ij,ij->i', e1, h)
    ok = np.abs(det) > 1e-12
    inv = np.where(ok, 1.0 / np.where(ok, det, 1.0), 0.0)
    s = origin - tris[:, 0]
    u = inv * np.einsum('ij,ij->i', s, h)
    q = np.cross(s, e1)
    v = inv * (q @ direction)
    t = inv * np.einsum('ij,ij->i', e2, q)
    hit = ok & (u >= 0) & (v >= 0) & (u + v <= 1) & (t > 1e-6)
    return float(t[hit].min()) if hit.any() else float('inf')
