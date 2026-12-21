"""Build the MUM-T fighter, the KF-21 Boramae display model, and register it in the visual-asset library.

The shape is kf21_airframe.py's and the paint kf21_finish.py's; this tool holds the mesh kit both
use, writes the GLB and registers it. It is made here from public figures and measurements: no
third-party 3D model, drawing or texture is copied, so AeroDT owns the result.

    kf21_like    KF-21 보라매   16.9 m long, 11.2 m span, 3.54 m without its gear (4.7 m on it)

The unmanned models of the same scenarios (lowus_like, ew_uav_like, swarm_drone, rq4_global_hawk)
are build_mumt_uav_models.py's.

Axes are glTF's with the nose on +X: +Y up, +Z to the right (starboard), metres, the origin at
the centre of the model's bounding box. Every part is a closed surface, checked edge by edge and
turned to face outward before it is written. Running the tool again writes the same bytes with
the same NumPy and Pillow, so a registered model is kept as it is.

Validation is read, never invented: a Khronos validator report in
data/workspace/visual_assets/gltf/<id>.json and a browser receipt with the thumbnail it rendered
in data/workspace/visual_assets/browser/<id>.json|.jpg (check_mumt_uav_models.cjs writes both for
any id) count only when their sha256 is that of the model built.

    python project_support/tools/visual_assets/build_mumt_air_models.py --out DIR  # only write the GLB
    node project_support/tools/visual_assets/check_mumt_uav_models.cjs DIR kf21_like
    python project_support/tools/visual_assets/build_mumt_air_models.py            # build and register
"""
from __future__ import annotations

import argparse
import hashlib
import json
import math
import struct
from pathlib import Path

import numpy as np

from asset_library import (LIBRARY, ROOT, add_asset, eligible_for_web, rebuild_catalog,
                           validate_library, write_json)
from propulsion_record import for_asset

TOOL = 'project_support/tools/visual_assets/build_mumt_air_models.py'
CATEGORY = 'aircraft/military'
EVIDENCE = ROOT / 'data/workspace/visual_assets'
AFT = np.array([-1.0, 0.0, 0.0])          # +s, from the nose toward the tail
UP = np.array([0.0, 1.0, 0.0])
SIDE = np.array([0.0, 0.0, 1.0])


# ---- small maths ----------------------------------------------------------------------

def unit(v):
    v = np.asarray(v, float)
    return v / np.maximum(np.linalg.norm(v, axis=-1, keepdims=True), 1e-12)


def pchip(points):
    """Monotone cubic through (x, y) pairs (Fritsch-Carlson), level beyond the ends."""
    x = np.array([p[0] for p in points], float)
    y = np.array([p[1] for p in points], float)
    h = np.diff(x)
    d = np.diff(y) / h
    m = np.zeros_like(y)
    if len(x) == 2:
        m[:] = d[0]
    else:
        for k in range(1, len(x) - 1):
            if d[k - 1] * d[k] > 0:
                w1, w2 = 2 * h[k] + h[k - 1], h[k] + 2 * h[k - 1]
                m[k] = (w1 + w2) / (w1 / d[k - 1] + w2 / d[k])
        m[0], m[-1] = end_slope(h[0], h[1], d[0], d[1]), end_slope(h[-1], h[-2], d[-1], d[-2])

    def f(t):
        t = np.asarray(t, float)
        k = np.clip(np.searchsorted(x, t, side='right') - 1, 0, len(x) - 2)
        u = np.clip((t - x[k]) / h[k], 0.0, 1.0)
        return ((2 * u ** 3 - 3 * u ** 2 + 1) * y[k] + (u ** 3 - 2 * u ** 2 + u) * h[k] * m[k]
                + (3 * u ** 2 - 2 * u ** 3) * y[k + 1] + (u ** 3 - u ** 2) * h[k] * m[k + 1])
    return f


def end_slope(h0, h1, d0, d1):
    s = ((2 * h0 + h1) * d0 - h0 * d1) / (h0 + h1)
    if np.sign(s) != np.sign(d0):
        return 0.0
    if np.sign(d0) != np.sign(d1) and abs(s) > abs(3 * d0):
        return 3 * d0
    return s


def columns(rows, names):
    """The columns of a station table as smooth functions of its first column."""
    rows = np.asarray(rows, float)
    return {name: pchip(list(zip(rows[:, 0], rows[:, k + 1]))) for k, name in enumerate(names)}


def bezier(p0, p1, p2, p3, t):
    t = np.asarray(t, float)[:, None]
    u = 1 - t
    return (u ** 3 * np.asarray(p0, float) + 3 * u * u * t * np.asarray(p1, float)
            + 3 * u * t * t * np.asarray(p2, float) + t ** 3 * np.asarray(p3, float))


def cosine_spacing(n):
    return 0.5 - 0.5 * np.cos(np.linspace(0, math.pi, n))


def naca(x):
    """NACA four-digit half thickness per unit thickness ratio, closed trailing edge."""
    x = np.clip(np.asarray(x, float), 0.0, 1.0)
    t = 5 * (0.2969 * np.sqrt(x) - 0.1260 * x - 0.3516 * x ** 2 + 0.2843 * x ** 3 - 0.1036 * x ** 4)
    return np.where(x >= 1, 0.0, t)


def at(s, y, z):
    """Build coordinates (s metres aft of the nose, y up, z right) to glTF (+X forward)."""
    s, y, z = np.broadcast_arrays(np.asarray(s, float), np.asarray(y, float), np.asarray(z, float))
    return np.stack([-s, y, z], -1)


def srgb(r, g, b):
    """Linear base colour of an sRGB paint chip."""
    def linear(c):
        c /= 255
        return c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4
    return tuple(round(linear(float(c)), 4) for c in (r, g, b))


# ---- surfaces -------------------------------------------------------------------------

class Part:
    """Triangles over their own vertices and normals; `cells` keeps a grid face's (row, column)."""

    def __init__(self, p, n, i, cells=None):
        self.p = np.asarray(p, float).reshape(-1, 3)
        self.n = np.asarray(n, float).reshape(-1, 3)
        self.i = np.asarray(i, np.int64).reshape(-1, 3)
        self.cells = cells

    def flipped(self):
        return Part(self.p, -self.n, self.i[:, ::-1], self.cells)

    def mirrored(self):
        """The same part on the other side of the plane of symmetry."""
        flip = np.array([1.0, 1.0, -1.0])
        return Part(self.p * flip, self.n * flip, self.i[:, ::-1], self.cells)

    def where(self, mask):
        return Part(self.p, self.n, self.i[mask], None if self.cells is None else self.cells[mask])


def smooth_part(p, i, cells=None):
    p = np.asarray(p, float).reshape(-1, 3)
    i = np.asarray(i, np.int64).reshape(-1, 3)
    face = np.cross(p[i[:, 1]] - p[i[:, 0]], p[i[:, 2]] - p[i[:, 0]])
    n = np.zeros_like(p)
    for k in range(3):
        np.add.at(n, i[:, k], face)
    return Part(p, unit(n), i, cells)


def planar_part(p, i):
    """A flat face: every vertex takes the face's one normal (a hard edge all round)."""
    p = np.asarray(p, float).reshape(-1, 3)
    i = np.asarray(i, np.int64).reshape(-1, 3)
    face = np.cross(p[i[:, 1]] - p[i[:, 0]], p[i[:, 2]] - p[i[:, 0]]).sum(0)
    return Part(p, np.repeat(unit(face)[None], len(p), 0), i)


def grid_faces(rows, cols, wrap=False):
    index = np.arange(rows * cols).reshape(rows, cols)
    j0 = np.arange(cols if wrap else cols - 1)
    j1 = (j0 + 1) % cols
    a, b, c, d = index[:-1][:, j0], index[1:][:, j0], index[1:][:, j1], index[:-1][:, j1]
    faces = np.concatenate([np.stack([a, b, c], -1).reshape(-1, 3), np.stack([a, c, d], -1).reshape(-1, 3)])
    r, k = np.meshgrid(np.arange(rows - 1), j0, indexing='ij')
    cells = np.concatenate([np.stack([r, k], -1).reshape(-1, 2)] * 2)
    return faces, cells


def surface(P, wrap=False):
    """A smooth-shaded surface over a (rows, columns, 3) grid of points."""
    P = np.asarray(P, float)
    faces, cells = grid_faces(P.shape[0], P.shape[1], wrap)
    return smooth_part(P.reshape(-1, 3), faces, cells)


def fan(ring):
    """A flat cap over a closed ring of points."""
    ring = np.asarray(ring, float)
    n = len(ring)
    faces = np.stack([np.zeros(n, int), 1 + np.arange(n), 1 + (np.arange(n) + 1) % n], -1)
    return planar_part(np.concatenate([ring.mean(0)[None], ring]), faces)


def strip(first, second):
    """A flat cap between two matching open rows of points (an airfoil's two sides)."""
    faces, _ = grid_faces(2, len(first))
    return planar_part(np.stack([first, second]).reshape(-1, 3), faces)


def box(lo, hi):
    lo, hi = np.asarray(lo, float), np.asarray(hi, float)
    parts = []
    for axis in range(3):
        u, v = [k for k in range(3) if k != axis]
        for side in (lo[axis], hi[axis]):
            corners = []
            for a, b in ((0, 0), (1, 0), (1, 1), (0, 1)):
                point = np.zeros(3)
                point[axis], point[u], point[v] = side, (lo[u], hi[u])[a], (lo[v], hi[v])[b]
                corners.append(point)
            parts.append(planar_part(corners, [(0, 1, 2), (0, 2, 3)]))
    return solid(parts, 'box')


def solid(parts, name):
    """Make the parts of one closed surface agree in winding and face outward; prove it closed.

    Vertices are welded by position. Every edge must then be used exactly twice, once each
    way, and the enclosed volume must be positive: no holes and no inverted faces.
    """
    points = np.concatenate([part.p for part in parts])
    _, weld = np.unique(np.round(points, 6), axis=0, return_inverse=True)
    weld = weld.reshape(-1)
    starts = np.cumsum([0] + [len(part.p) for part in parts])
    faces = []
    for k, part in enumerate(parts):
        w = weld[starts[k]:starts[k + 1]][part.i]
        faces.append(w[(w[:, 0] != w[:, 1]) & (w[:, 1] != w[:, 2]) & (w[:, 2] != w[:, 0])])

    def edges(f):
        return np.concatenate([f[:, [0, 1]], f[:, [1, 2]], f[:, [2, 0]]])

    flip = [False] + [None] * (len(parts) - 1)
    seen = set(map(tuple, edges(faces[0]).tolist()))
    waiting = list(range(1, len(parts)))
    while waiting:
        placed = False
        for k in list(waiting):
            pairs = edges(faces[k]).tolist()
            same = sum((a, b) in seen for a, b in pairs)
            reverse = sum((b, a) in seen for a, b in pairs)
            if not same + reverse:
                continue
            flip[k] = same > reverse
            seen.update((b, a) if flip[k] else (a, b) for a, b in pairs)
            waiting.remove(k)
            placed = True
        if not placed:
            raise ValueError(f'{name}: parts {waiting} do not join the rest')
    every = np.concatenate([f[:, ::-1] if flip[k] else f for k, f in enumerate(faces)])
    e = edges(every)
    count = int(weld.max()) + 1
    code, back = e[:, 0] * count + e[:, 1], e[:, 1] * count + e[:, 0]
    unique, uses = np.unique(code, return_counts=True)
    if uses.max() > 1:
        raise ValueError(f'{name}: {int((uses > 1).sum())} edges run the same way twice')
    if not np.isin(back, unique).all():
        raise ValueError(f'{name}: {int((~np.isin(back, unique)).sum())} open edges')
    where = np.zeros((count, 3))
    where[weld] = points
    a, b, c = where[every[:, 0]], where[every[:, 1]], where[every[:, 2]]
    volume = np.einsum('ij,ij->i', a, np.cross(b, c)).sum() / 6
    if abs(volume) < 1e-12:
        raise ValueError(f'{name}: encloses no volume')
    return [part.flipped() if flip[k] != (volume < 0) else part for k, part in enumerate(parts)]


def lifting_surface(sections, n=26, name='lifting surface'):
    """A closed wing, tail or fin from sections (leading edge, chord direction, thickness
    direction, chord, thickness ratio), root first. Round leading edge, sharp trailing edge,
    flat root and tip. Returns (skin, root, tip, mask of the skin's faces on the + side)."""
    x = cosine_spacing(n)
    half = naca(x)
    rows = []
    for le, chord_dir, thick_dir, chord, ratio in sections:
        base = np.asarray(le, float) + np.outer(x * chord, chord_dir)
        offset = np.outer(half * ratio * chord, thick_dir)
        rows.append(np.concatenate([(base - offset)[::-1], (base + offset)[1:]]))
    P = np.array(rows)
    skin = surface(P)
    root = strip(P[0, :n][::-1], P[0, n - 1:])
    tip = strip(P[-1, :n][::-1], P[-1, n - 1:])
    skin, root, tip = solid([skin, root, tip], name)
    return skin, root, tip, skin.cells[:, 1] >= n - 1


def lathe(s, r, y0=0.0, z0=0.0, segments=32, ripple=None):
    """Rings about a line parallel to X through (y0, z0); `ripple(s, phi)` scales a radius."""
    s, r = np.asarray(s, float), np.asarray(r, float)
    phi = np.linspace(0, 2 * math.pi, segments, endpoint=False)
    radius = r[:, None] * (1 if ripple is None else ripple(s[:, None], phi[None, :]))
    return at(s[:, None], y0 + radius * np.cos(phi), z0 + radius * np.sin(phi))


def body_of_revolution(s, r, y0=0.0, z0=0.0, segments=32, name='body'):
    """A closed lathe; the ends close on themselves where the radius is zero, else with caps."""
    r = np.where(np.asarray(r, float) < 1e-9, 0.0, r)
    rings = lathe(s, r, y0, z0, segments)
    parts = [surface(rings, wrap=True)]
    if r[0] > 0:
        parts.append(fan(rings[0]))
    if r[-1] > 0:
        parts.append(fan(rings[-1]))
    parts = solid(parts, name)
    return parts[0], parts[1:]


def sphere(s0, y0, z0, radius, segments=20, name='sphere'):
    t = np.linspace(0, math.pi, segments // 2 + 1)
    skin, _ = body_of_revolution(s0 - radius * np.cos(t), radius * np.sin(t), y0, z0, segments, name)
    return skin


def tube(path, radius, segments=10, name='tube'):
    """A round bar along a path lying in a plane of constant X (a frame across a canopy)."""
    path = np.asarray(path, float)
    tangent = unit(np.gradient(path, axis=0))
    u = unit(np.array([1.0, 0, 0]) - tangent * tangent[:, :1])
    v = np.cross(tangent, u)
    phi = np.linspace(0, 2 * math.pi, segments, endpoint=False)
    ring = (path[:, None] + radius * (np.cos(phi)[None, :, None] * u[:, None]
                                      + np.sin(phi)[None, :, None] * v[:, None]))
    return solid([surface(ring, wrap=True), fan(ring[0]), fan(ring[-1])], name)


# ---- the model and its file -----------------------------------------------------------

class Model:
    def __init__(self, name, materials):
        self.name, self.materials, self.nodes = name, materials, {}

    def add(self, node, material, parts):
        for part in parts if isinstance(parts, (list, tuple)) else [parts]:
            if material not in self.materials:
                raise KeyError(material)
            if len(part.i):
                self.nodes.setdefault(node, {}).setdefault(material, []).append(part)


def merge(parts):
    """One primitive's arrays: unused vertices and zero-area triangles dropped. Parts laid out on
    a texture (an `atlas` attribute, texture coordinates per vertex) give their coordinates too,
    and then every part of the primitive must have them; otherwise the coordinates are None."""
    charted = [getattr(part, 'atlas', None) is not None for part in parts]
    if any(charted) and not all(charted):
        raise ValueError('a textured primitive mixes parts with and without texture coordinates')
    points, normals, faces, coords, offset = [], [], [], [], 0
    for part in parts:
        a, b, c = part.p[part.i[:, 0]], part.p[part.i[:, 1]], part.p[part.i[:, 2]]
        keep = part.i[np.linalg.norm(np.cross(b - a, c - a), axis=1) > 1e-12]
        used = np.unique(keep)
        remap = np.full(len(part.p), -1, np.int64)
        remap[used] = np.arange(len(used))
        points.append(part.p[used])
        normals.append(part.n[used])
        if all(charted):
            coords.append(part.atlas[used])
        faces.append(remap[keep] + offset)
        offset += len(used)
    p, n, i = np.concatenate(points), np.concatenate(normals), np.concatenate(faces)
    face = np.cross(p[i[:, 1]] - p[i[:, 0]], p[i[:, 2]] - p[i[:, 0]])
    lost = np.linalg.norm(n, axis=1) < 0.5
    if lost.any():                         # a vertex only on slivers: take its faces' normal
        fallback = np.zeros_like(p)
        for k in range(3):
            np.add.at(fallback, i[:, k], face)
        n[lost] = fallback[lost]
    return p, unit(n), i, (np.concatenate(coords) if coords else None)


def build_glb(model):
    """The model as GLB bytes (centred on its bounding box) and what was measured on it."""
    meshes = []
    for node, materials in model.nodes.items():
        meshes.append((node, [(material, *merge(parts)) for material, parts in materials.items()]))
    every = np.concatenate([p for _, prims in meshes for _, p, _, _, _ in prims])
    lo, hi = every.min(0), every.max(0)
    centre = (lo + hi) / 2
    doc = {'asset': {'version': '2.0', 'generator': 'AeroDT build_mumt_air_models.py',
                     'copyright': 'AeroDT procedural model (own work)'},
           'scene': 0, 'scenes': [{'name': model.name, 'nodes': [0]}],
           'nodes': [{'name': model.name, 'children': list(range(1, len(meshes) + 1))}],
           'meshes': [], 'materials': [], 'accessors': [], 'bufferViews': [], 'buffers': []}
    binary = bytearray()
    material_index, triangles, wrong_way = {}, 0, 0
    textures = getattr(model, 'textures', {})
    texture_index = {}

    def view(data, target, stride=None):
        while len(binary) % 4:
            binary.append(0)
        entry = {'buffer': 0, 'byteOffset': len(binary), 'byteLength': len(data)}
        if target:
            entry['target'] = target
        if stride:
            entry['byteStride'] = stride
        binary.extend(data)
        doc['bufferViews'].append(entry)
        return len(doc['bufferViews']) - 1

    def accessor(array, kind, target, bounds=False):
        component = {np.dtype(np.float32): 5126, np.dtype(np.uint16): 5123, np.dtype(np.uint32): 5125}[array.dtype]
        width = {'VEC3': 12, 'VEC2': 8}.get(kind)
        entry = {'bufferView': view(array.tobytes(), target, width),
                 'componentType': component, 'count': int(len(array) if width else array.size),
                 'type': kind}
        if bounds:
            entry['min'] = [float(v) for v in array.min(0)]
            entry['max'] = [float(v) for v in array.max(0)]
        doc['accessors'].append(entry)
        return len(doc['accessors']) - 1

    def texture(name):
        """A texture of the model's own (images are written after the meshes)."""
        if name not in texture_index:
            texture_index[name] = len(texture_index)
        return {'index': texture_index[name]}

    for node, prims in meshes:
        primitives = []
        for material, p, n, i, uv in prims:
            p = (p - centre).astype(np.float32)
            n = n.astype(np.float32)
            face = np.cross(p[i[:, 1]] - p[i[:, 0]], p[i[:, 2]] - p[i[:, 0]])
            wrong_way += int((np.einsum('ij,ij->i', face, n[i].sum(1)) <= 0).sum())
            triangles += len(i)
            index = i.astype(np.uint16 if len(p) < 65535 else np.uint32).reshape(-1)
            if material not in material_index:
                spec = model.materials[material]
                pbr = {'baseColorFactor': [*spec['color'], spec.get('alpha', 1.0)],
                       'metallicFactor': spec['metal'], 'roughnessFactor': spec['rough']}
                if spec.get('base_texture'):
                    pbr['baseColorTexture'] = texture(spec['base_texture'])
                if spec.get('metal_rough_texture'):
                    pbr['metallicRoughnessTexture'] = texture(spec['metal_rough_texture'])
                entry = {'name': material, 'pbrMetallicRoughness': pbr}
                if spec.get('emissive'):
                    entry['emissiveFactor'] = list(spec['emissive'])
                if spec.get('alpha', 1.0) < 1:
                    entry['alphaMode'] = 'BLEND'
                entry['doubleSided'] = bool(spec.get('double_sided'))
                doc['materials'].append(entry)
                material_index[material] = len(doc['materials']) - 1
            attributes = {'POSITION': accessor(p, 'VEC3', 34962, bounds=True), 'NORMAL': accessor(n, 'VEC3', 34962)}
            if uv is not None:
                attributes['TEXCOORD_0'] = accessor(uv.astype(np.float32), 'VEC2', 34962)
            primitives.append({'attributes': attributes, 'indices': accessor(index, 'SCALAR', 34963),
                               'material': material_index[material], 'mode': 4})
        doc['meshes'].append({'name': node, 'primitives': primitives})
        doc['nodes'].append({'name': node, 'mesh': len(doc['meshes']) - 1})
    if texture_index:
        doc['images'] = [{'name': name, 'bufferView': view(textures[name][0], None), 'mimeType': textures[name][1]}
                         for name in texture_index]
        doc['samplers'] = [{'magFilter': 9729, 'minFilter': 9987, 'wrapS': 33071, 'wrapT': 33071}]
        doc['textures'] = [{'sampler': 0, 'source': k} for k in range(len(texture_index))]
    while len(binary) % 4:
        binary.append(0)
    doc['buffers'] = [{'byteLength': len(binary)}]
    text = json.dumps(doc, separators=(',', ':')).encode()
    text += b' ' * (-len(text) % 4)
    raw = (struct.pack('<4sII', b'glTF', 2, 28 + len(text) + len(binary))
           + struct.pack('<I4s', len(text), b'JSON') + text
           + struct.pack('<I4s', len(binary), b'BIN\x00') + bytes(binary))
    size = hi - lo
    figures = {'triangles': triangles, 'faces_against_normals': wrong_way,
               'extent': {'x': round(float(size[0]), 4), 'y': round(float(size[1]), 4), 'z': round(float(size[2]), 4)},
               'nodes': [node for node, _ in meshes], 'materials': list(material_index)}
    return raw, figures


# ---- KF-21 Boramae -------------------------------------------------------------------------------
# The airframe and its paint are modules of their own: kf21_airframe.py (shape, from the measured
# planform) and kf21_finish.py (one baked texture atlas). These are the other materials.

KF21_MATERIALS = {
    'airframe': dict(color=srgb(154, 161, 167), metal=0.0, rough=0.62),
    'canopy_glass': dict(color=(0.2, 0.225, 0.25), metal=0.0, rough=0.04, alpha=0.24),
    'canopy_frame': dict(color=srgb(58, 61, 64), metal=0.0, rough=0.5),
    'pilot_suit': dict(color=srgb(78, 82, 64), metal=0.0, rough=0.85),
    'pilot_helmet': dict(color=srgb(178, 181, 178), metal=0.0, rough=0.45),
    'visor': dict(color=srgb(24, 22, 20), metal=0.6, rough=0.08),
    'seat': dict(color=srgb(42, 43, 45), metal=0.0, rough=0.75),
    'hud_glass': dict(color=(0.08, 0.16, 0.1), metal=0.0, rough=0.05, alpha=0.35),
    'nozzle_outer': dict(color=srgb(86, 82, 77), metal=0.75, rough=0.42),
    'nozzle_inner': dict(color=srgb(196, 190, 178), metal=0.15, rough=0.62),
    'engine_liner': dict(color=srgb(58, 56, 53), metal=0.55, rough=0.6),
    'engine_dark': dict(color=srgb(22, 22, 24), metal=0.0, rough=0.9),
    'irst_glass': dict(color=(0.09, 0.07, 0.03), metal=0.6, rough=0.08),
    'antenna': dict(color=srgb(118, 124, 130), metal=0.0, rough=0.6),
    'light_red': dict(color=(0.6, 0.02, 0.02), metal=0.0, rough=0.3, emissive=(1.0, 0.06, 0.04)),
    'light_green': dict(color=(0.02, 0.5, 0.15), metal=0.0, rough=0.3, emissive=(0.05, 1.0, 0.3)),
    'missile_dark': dict(color=srgb(78, 80, 82), metal=0.0, rough=0.45),
    'missile_grey': dict(color=srgb(178, 182, 184), metal=0.0, rough=0.5),
    'missile_white': dict(color=srgb(214, 216, 214), metal=0.0, rough=0.5),
    'seeker_glass': dict(color=(0.03, 0.03, 0.04), metal=0.3, rough=0.08),
    'pylon': dict(color=srgb(158, 164, 170), metal=0.0, rough=0.6),
}


def kf21_like():
    import kf21_airframe
    import kf21_finish
    m, body = kf21_airframe.build({name: dict(spec) for name, spec in KF21_MATERIALS.items()})
    kf21_finish.paint(m, body)
    return m


# ---- registration ---------------------------------------------------------------------

SPECS = {
    'kf21_like': dict(
        build=kf21_like, title='KF-21 보라매', span=11.2,
        published={'length_m': 16.9, 'span_m': 11.2, 'height_m': 4.7},
        scale_basis=("metres; overall size from the published figures, the planform measured on DAPA's "
                     "published top view of prototypes 003 and 004 (2 cm a pixel)"),
        note=("The ROKAF KF-21 Boramae, single seat, in the prototypes' two-tone grey. Planform measured on "
              "DAPA's top view: wing leading edge 40.3 degrees from 8.1 m, trailing edge 10 degrees forward, "
              "the LERX and stabilators aligned with it, which gives back the published 46.5 m2 of wing. "
              "Chined radome and forebody, frameless bubble canopy with the pilot, seat, HUD and IRST, caret "
              "intakes with a diverter gap under the LERX, canted twin fins with rudders, stabilators on the "
              "tail booms, F414 nozzles with their flaps and afterburner liners, four long-range air-to-air missiles semi-recessed "
              "under the belly and a short-range one under each wing. Height: the published 4.7 m stands on the gear; "
              "this model flies with it up, so it is the airframe and stores alone. Painted from one baked "
              "atlas: panel lines, control surfaces, sawtooth gear doors, low-visibility ROKAF roundels and "
              "KF-21 on the fins, stencils, the refuelling receptacle, occlusion. Shapes between the measured "
              "lines are estimated from photographs; not a copy of any model or drawing of the aircraft."),
        conversion_note=("Written by the tool from its constants; running it again writes the same bytes. PBR "
                         "metallic-roughness: the airframe in one 2048-pixel texture atlas (base colour JPEG, "
                         "metallic-roughness PNG) baked by kf21_finish.py; the glass, cockpit, nozzles and "
                         "stores untextured.")),
}
ORDER = ('kf21_like',)


def evidence(asset_id, digest):
    """Validation recorded for exactly these bytes, or nothing."""
    found = {}
    report = EVIDENCE / 'gltf' / f'{asset_id}.json'
    if report.is_file():
        record = json.loads(report.read_text(encoding='utf-8'))
        if record.get('sha256') == digest:
            found['gltf'] = record
    receipt = EVIDENCE / 'browser' / f'{asset_id}.json'
    if receipt.is_file():
        record = json.loads(receipt.read_text(encoding='utf-8'))
        if record.get('sha256') == digest:
            found['browser'] = record
            image = receipt.with_suffix('.jpg')
            if record.get('status') == 'passed' and image.is_file():
                found['thumbnail'] = image.read_bytes()
    return found


def metadata(asset_id, spec, figures):
    extent = figures['extent']
    return {
        'title': spec['title'],
        'source': {'provider': 'aerodt', 'url': '', 'original_file': None,
                   'note': f'Procedural model generated by {TOOL}'},
        'rights': {'label': 'AeroDT own work', 'credit': 'AeroDT procedural model', 'url': '',
                   'public_export': True, 'note': 'Generated in this repository; no third-party geometry.'},
        'representation': 'mission_visualization',
        'aliases': [],
        'display': {'reference_extent_m': spec['span'], 'forward_axis': '+X', 'up_axis': '+Y',
                    'origin': 'aircraft centre',
                    'scale_basis': spec.get('scale_basis', 'metres, built to stated public overall dimensions'),
                    'right_axis': '+Z (starboard)', 'origin_detail': 'centre of the model bounding box',
                    'published_dimensions': spec['published'],
                    'extent': {'length_x': extent['x'], 'height_y': extent['y'], 'span_z': extent['z']},
                    'note': spec['note']},
        'conversion': {'operation': 'procedural_build', 'tool': TOOL,
                       'note': spec.get('conversion_note', 'Written by the tool from its constants; running it '
                                                           'again writes the same bytes. Untextured PBR '
                                                           'metallic-roughness materials.')},
    }


def register(asset_id, raw, figures):
    digest = hashlib.sha256(raw).hexdigest()
    found = evidence(asset_id, digest)
    meta = metadata(asset_id, SPECS[asset_id], figures)
    model = LIBRARY / CATEGORY / asset_id / 'model.glb'
    if model.is_file() and model.read_bytes() != raw:
        model.unlink()           # this tool owns the asset: a new build replaces the old bytes
    add_asset(LIBRARY, asset_id, CATEGORY, raw, meta, found.get('thumbnail'))
    path = LIBRARY / CATEGORY / asset_id / 'asset.json'
    meta = json.loads(path.read_text(encoding='utf-8'))
    meta['geometry']['triangles'] = figures['triangles']
    if 'gltf' in found:
        issues = found['gltf']['issues']
        meta['validation'].update({'gltf_validator': 'passed' if issues['numErrors'] == 0 else 'failed',
                                   'gltf_validator_version': found['gltf']['validator'],
                                   'gltf_errors': issues['numErrors'], 'gltf_warnings': issues['numWarnings']})
    if 'browser' in found:
        proof = found['browser']
        meta['validation'].update({'browser': proof['status'], 'browser_scope': proof.get('scope', 'failed'),
                                   'browser_sha256': digest})
        if proof['status'] == 'passed':
            meta['display']['browser_measured_extent'] = proof['native_extent']
            meta['geometry']['rendered_triangles'] = proof['triangles']
    # Where the nozzles end, measured from this GLB, for the map's exhaust flames (propulsion_effects.js).
    effects = for_asset(asset_id, raw)
    if effects:
        meta['propulsion_effects'] = effects
    write_json(path, meta)
    return meta


def place(items, item, key):
    """Insert before the first item that sorts after it; every other item keeps its place."""
    items.insert(next((k for k, x in enumerate(items) if key(x) > key(item)), len(items)), item)


def rebuild_catalogue():
    """rebuild_catalog re-derives catalog.json from the asset.json files on disk and refuses a
    duplicate GLB, but returns its rows sorted by path. The committed file is kept by asset_id
    (as openvsp_register.py writes it), so rows already listed keep their place and new rows
    go in by asset_id: the change is only the new rows."""
    before = [row['asset_id'] for row in json.loads((LIBRARY / 'catalog.json').read_text(encoding='utf-8'))['assets']]
    rebuilt = rebuild_catalog(LIBRARY)
    rows = {row['asset_id']: row for row in rebuilt['assets']}
    ordered = [rows[asset_id] for asset_id in before if asset_id in rows]
    for row in rebuilt['assets']:
        if row['asset_id'] not in before:
            place(ordered, row, lambda x: x['asset_id'])
    write_json(LIBRARY / 'catalog.json', {**rebuilt, 'assets': ordered})


def publish_web_rows(ids):
    """Project these assets into web_catalog.json as finalize_catalog.py does: the same
    rights-and-validation rule (eligible_for_web) and row shape. finalize_catalog.py itself
    cannot run here (it needs a browser receipt for every asset in the library and rewrites
    every asset.json), so only these rows change, placed in the file's own order (by path)."""
    path = LIBRARY / 'web_catalog.json'
    web = json.loads(path.read_text(encoding='utf-8'))
    web['assets'] = [row for row in web['assets'] if row['asset_id'] not in ids]
    web['excluded'] = [x for x in web['excluded'] if x not in ids]
    for asset_id in ids:
        meta = json.loads((LIBRARY / CATEGORY / asset_id / 'asset.json').read_text(encoding='utf-8'))
        if eligible_for_web(meta):
            base = f'{CATEGORY}/{asset_id}'
            place(web['assets'], {'asset_id': asset_id, 'title': meta['title'], 'category': meta['category'],
                                  'metadata': f'{base}/asset.json', 'model': f'{base}/model.glb',
                                  'thumbnail': f'{base}/thumbnail.jpg', 'attribution': f'{base}/attribution.txt',
                                  'sha256': meta['model']['sha256']}, lambda x: x['metadata'])
        else:
            place(web['excluded'], asset_id, lambda x: x)
    write_json(path, web)
    return [row['asset_id'] for row in web['assets'] if row['asset_id'] in ids]


def main():
    parser = argparse.ArgumentParser(description=__doc__.split('\n\n')[0])
    parser.add_argument('--out', type=Path, help='only write <id>.glb files here; register nothing')
    parser.add_argument('--only', default=','.join(ORDER))
    args = parser.parse_args()
    ids = [x for x in args.only.split(',') if x]
    built = {}
    for asset_id in ids:
        raw, figures = build_glb(SPECS[asset_id]['build']())
        if figures['faces_against_normals']:
            raise SystemExit(f'{asset_id}: {figures["faces_against_normals"]} faces wound against their normals')
        built[asset_id] = (raw, figures)
        print(json.dumps({'asset_id': asset_id, 'bytes': len(raw), 'sha256': hashlib.sha256(raw).hexdigest(),
                          'triangles': figures['triangles'], 'extent_m': figures['extent'],
                          'nodes': figures['nodes'], 'materials': figures['materials']}))
    if args.out:
        args.out.mkdir(parents=True, exist_ok=True)
        for asset_id, (raw, _) in built.items():
            (args.out / f'{asset_id}.glb').write_bytes(raw)
        return
    for asset_id, (raw, figures) in built.items():
        meta = register(asset_id, raw, figures)
        print(json.dumps({'registered': asset_id, 'validation': meta['validation'],
                          'thumbnail': bool(meta.get('thumbnail'))}))
    rebuild_catalogue()
    print(json.dumps({'web_catalog': publish_web_rows(ids)}))
    report = validate_library(LIBRARY)
    print(json.dumps(report, ensure_ascii=False))
    # The whole library is checked and reported; only errors in these assets fail this tool.
    if any(error.split(':')[0] in ids for error in report['errors']):
        raise SystemExit(1)


if __name__ == '__main__':
    main()
