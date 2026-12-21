"""Finish the KP-2A interior for the flight display: real surface maps, and the light that reaches each surface.

Why the cabin looked drawn rather than built (2026-11-23, measured in the dashboard):
  * the display lights a model with one constant from every direction (no sky above, no ground below, no
    reflection of its surroundings) plus the sun, and inside the aircraft the sun is not shadowed. So a seat
    cushion, the floor under it and the footwell under the panel were all lit alike;
  * the display ignores a model's ambient-occlusion map (Cesium 1.143 uses it for clearcoat only), so there was
    no way to say "less light gets here" other than through the base colour;
  * the surface maps were white noise stretched over whatever UVs a part had.
This step works on the complete model (airframe, cabin and cockpit together, before it is batched) and does
two things to the parts of the interior:
  1. gives them the cabin's materials, with maps drawn at the material's real size (kp2a_interior_textures.py)
     and laid on by world position, so one hide looks the same on every seat;
  2. computes, for every vertex, how much daylight arrives there through the glazing (directly and after two
     bounces off the cabin's own surfaces) and writes it as the vertex colour, which the display multiplies
     into the base colour. Faces are divided first so that the light has vertices to live on: coarsely
     everywhere, then again wherever the light changes quickly.
The sun moves independently. The instrument and overhead floodlights have their own vertex colours.
"""
from __future__ import annotations

import copy
import math

import numpy as np

import kp2a_interior_textures as maps
from glb_scene import accessor, node_matrix

VERSION = 'kp2a_interior_finish_20261123'

# ---- what the cabin is made of ---------------------------------------------------------------------------------
# colour is linear; `rough` is the mean roughness wanted; `specular` scales the dielectric reflection
# (KHR_materials_specular): cloth, suede and pile throw almost none back.
# The display gives a model nothing to reflect but the sun, so a pure metal indoors is black wherever the sun
# is not mirrored in it. The cabin's metal is written part metal, part satin, and keeps its body colour.
INDOOR_METAL = 0.35
FINISHES = {
    'KP2A_cabin_leather':   dict(map='leather', colour=(0.020, 0.033, 0.058), rough=0.50, normal=1.0),
    'KP2A_cabin_insert':    dict(map='perforated', colour=(0.046, 0.066, 0.096), rough=0.60, normal=1.0),
    'KP2A_cabin_piping':    dict(map='leather', colour=(0.400, 0.275, 0.140), rough=0.55, normal=0.7),
    'KP2A_cabin_shell':     dict(map='grain', colour=(0.062, 0.066, 0.070), rough=0.52, normal=0.8),
    'KP2A_cabin_liner':     dict(map='cloth', colour=(0.540, 0.520, 0.475), rough=0.90, normal=0.9, specular=0.35,
                                 double_sided=True),
    'KP2A_cabin_lower':     dict(map='grain', colour=(0.130, 0.128, 0.122), rough=0.62, normal=1.0),
    'KP2A_cabin_trim':      dict(map='grain', colour=(0.026, 0.027, 0.030), rough=0.58, normal=1.0),
    'KP2A_cabin_carpet':    dict(map='carpet', colour=(0.072, 0.076, 0.084), rough=0.97, normal=1.0, specular=0.2),
    'KP2A_cabin_webbing':   dict(map='webbing', colour=(0.030, 0.031, 0.034), rough=0.80, normal=1.0, specular=0.5),
    'KP2A_cabin_aluminium': dict(map='brushed', colour=(0.500, 0.510, 0.520), rough=0.36, normal=0.6, metallic=INDOOR_METAL),
    'KP2A_cabin_rubber':    dict(map='grain', colour=(0.014, 0.014, 0.015), rough=0.88, normal=0.5, specular=0.5),
    # what the passengers brought (kp2a_baggage_bay.py)
    'KP2A_cabin_case_dark': dict(map='grain', colour=(0.035, 0.038, 0.042), rough=0.42, normal=0.6),
    'KP2A_cabin_case_light': dict(map='grain', colour=(0.500, 0.460, 0.400), rough=0.45, normal=0.6),
    'KP2A_cabin_bag':       dict(map='leather', colour=(0.230, 0.130, 0.070), rough=0.55, normal=1.0),
    'ck_shell':             dict(map='grain', colour=(0.022, 0.023, 0.026), rough=0.60, normal=1.0),
    'ck_glare':             dict(map='suede', colour=(0.010, 0.010, 0.011), rough=0.95, normal=1.0, specular=0.2),
    'ck_leather':           dict(map='leather', colour=(0.012, 0.012, 0.013), rough=0.55, normal=1.0),
}
# Cockpit hardware that keeps its material but, like the cabin's aluminium, cannot stay a pure metal.
SOFTENED_METALS = {'ck_metal': 0.40, 'ck_chrome': 0.55}
# The share of its colour a surface gives off unlit, so that nothing in the cabin is ever pure black.
GLOW = 0.02

SEAT = '_upholstery'
# old material -> finish, by where the part is. A callable takes the node name.
ASSIGN = {
    'KP2A_cabin_leather': 'KP2A_cabin_leather',
    'KP2A_cabin_insert': 'KP2A_cabin_insert',
    'KP2A_cabin_stitch': 'KP2A_cabin_piping',
    'KP2A_cabin_shell': 'KP2A_cabin_shell',
    'KP2A_cabin_headliner': 'KP2A_cabin_liner',
    'detailed_cabin_20260923_liner': 'KP2A_cabin_liner',
    'detailed_cabin_20260923_shell': 'KP2A_cabin_lower',
    'detailed_cabin_20260923_panel': lambda node: 'KP2A_cabin_trim' if node.endswith(SEAT) else 'KP2A_cabin_lower',
    'detailed_cabin_20260923_carpet': 'KP2A_cabin_carpet',
    'detailed_cabin_20260923_belt': 'KP2A_cabin_webbing',
    'detailed_cabin_20260923_metal': 'KP2A_cabin_aluminium',
    'detailed_cabin_20260923_rubber': 'KP2A_cabin_rubber',
    'Cabin_trim': 'KP2A_cabin_trim',
    'KP2A_baggage_case_dark': 'KP2A_cabin_case_dark', 'KP2A_baggage_case_light': 'KP2A_cabin_case_light',
    'KP2A_baggage_leather': 'KP2A_cabin_bag',
    # The caps on the fixed door sills were body paint, a bright line along the floor: they are scuff plates.
    'KP2A_pearl_paint': lambda node: 'KP2A_cabin_aluminium' if node.startswith('KP2A_fixed_sill_cap') else None,
    'ck_shell': 'ck_shell', 'ck_glare': 'ck_glare', 'ck_leather': 'ck_leather',
}
# Parts that keep their own material and maps and only receive the light.
LIGHT_ONLY = ('ck_panel', 'ck_bezel', 'ck_overhead', 'ck_console_r', 'ck_console_l', 'ck_standby', 'ck_compass',
              'ck_tread', 'ck_warn', 'ck_caution', 'ck_metal', 'ck_chrome', 'ck_black', 'ck_red', 'ck_yellow')

# Positions and falloff radii in the authored cabin frame. Bake the two fixed lights
# once so that turning the pilot's head never moves the light or lights the nose outside.
CABIN_FLOODS = (((1.84, 1.32, 0.0), 1.18, (1.0, .87, .73)),
                ((2.19, .987, 0.0), .66, (.69, .83, 1.0)))


def flood_colours(position, normals):
    light = np.zeros_like(position)
    for origin, radius, colour in CABIN_FLOODS:
        ray = np.asarray(origin) - position
        distance = np.linalg.norm(ray, axis=1)
        t = np.clip(distance / radius, 0, 1)
        falloff = 1 - t * t * (3 - 2 * t)
        facing = np.maximum(0, np.sum(normals * ray, axis=1) / np.maximum(distance, 1e-8))
        light += (falloff * (.25 + facing))[:, None] * colour
    # Missing vertex colours are white in Cesium. White encodes zero extra light.
    return np.uint8(np.rint(255 * np.c_[1 - np.clip(light / 2, 0, 1), np.ones(len(light))]))
# Never touched: people (shown and hidden by the page), lamps and screens (they give light, they do not take it).
UNTOUCHED_NODES = ('Cabin_occupant',)
SURFACE_UV = 'KP2A_cabin_liner'

# ---- the light ----------------------------------------------------------------------------------------------
COARSE = 0.11           # first, no edge of a lit face is longer than this (file units; 0.2 m)
FINEST = 0.014          # and no edge shorter than this is divided again (25 mm)
STEP = 0.09             # an edge is divided while the light written at its ends differs by more than this
PASSES = 3
OFFSET = 0.002          # rays start this far off the surface
CABIN_LINE_X, CABIN_LINE_Y = (-0.45, 2.30), 1.05      # the cabin's middle line: which side of a lining is inside
RAYS = 256              # per vertex, cosine-weighted, to find what a surface sees of the rest of the cabin
SKY_RAYS = 1024         # and to find the sky: a window seen from deep in the cabin is a small target, and
                        # with few rays the light there comes out in blotches
SCOUT_RAYS = 96         # while deciding where to divide
SKY_HORIZON, SKY_ZENITH, GROUND = 0.85, 1.15, 0.22
BOUNCES = 2
# A vertex most of whose rays end within NEAR is under another part (a wall behind a panel, a floor under a
# rail). It is not seen, but its darkness would bleed along the face to where it is: it takes its neighbours'.
NEAR, COVERED = 0.010, 0.6
# The cabin is exposed for itself, as a camera inside would be: light of EXPOSED or more is full, and the
# range below it is drawn out a little (GAMMA < 1) so that the shade keeps its detail.
EXPOSED = 0.22
GAMMA = 0.68
FLOOR = 0.035           # the darkest a vertex is written
TINT = 0.5              # how much of the bounced light's colour is kept
INDIRECT_GUESS = 0.03   # stands in for the bounced light while deciding where to divide


def _append(doc, blob, array, kind, component, target=None, normalized=False, bounds=False):
    array = np.ascontiguousarray(array)
    blob.extend(b'\0' * (-len(blob) % 4))
    view = {'buffer': 0, 'byteOffset': len(blob), 'byteLength': array.nbytes}
    if target is not None:
        view['target'] = target
    blob.extend(array.tobytes())
    doc['bufferViews'].append(view)
    acc = {'bufferView': len(doc['bufferViews']) - 1, 'componentType': component, 'count': int(len(array)), 'type': kind}
    if normalized:
        acc['normalized'] = True
    if bounds:
        acc['min'] = [float(v) for v in array.min(axis=0)]
        acc['max'] = [float(v) for v in array.max(axis=0)]
    doc['accessors'].append(acc)
    return len(doc['accessors']) - 1


def _image(doc, blob, data, name):
    blob.extend(b'\0' * (-len(blob) % 4))
    doc['bufferViews'].append({'buffer': 0, 'byteOffset': len(blob), 'byteLength': len(data)})
    blob.extend(data)
    doc.setdefault('images', []).append({'name': name, 'bufferView': len(doc['bufferViews']) - 1, 'mimeType': 'image/jpeg'})
    return len(doc['images']) - 1


def add_finishes(doc, blob):
    """Append the cabin's materials and their maps; returns {finish name: material index}."""
    doc.setdefault('samplers', []).append({'magFilter': 9729, 'minFilter': 9987, 'wrapS': 10497, 'wrapT': 10497})
    sampler = len(doc['samplers']) - 1
    textures = {}
    for kind in sorted({spec['map'] for spec in FINISHES.values()}):
        base, normal, orm = maps.encoded(kind)
        entry = []
        for suffix, data in (('base', base), ('normal', normal), ('orm', orm)):
            doc.setdefault('textures', []).append({'source': _image(doc, blob, data, f'KP2A_cabin_{kind}_{suffix}'), 'sampler': sampler})
            entry.append(len(doc['textures']) - 1)
        textures[kind] = entry
    out = {}
    for name, spec in FINISHES.items():
        base, normal, orm = textures[spec['map']]
        colour = spec['colour']
        material = {
            'name': name,
            'pbrMetallicRoughness': {
                'baseColorFactor': [*colour, 1.0], 'baseColorTexture': {'index': base},
                'metallicFactor': float(spec.get('metallic', 0.0)),
                'roughnessFactor': round(min(1.0, spec['rough'] / maps.ROUGHNESS_MEAN), 4),
                'metallicRoughnessTexture': {'index': orm}},
            'normalTexture': {'index': normal, 'scale': spec['normal']},
            'occlusionTexture': {'index': orm},
            'emissiveFactor': [round(c * GLOW, 5) for c in colour],
        }
        if spec.get('double_sided'):
            material['doubleSided'] = True
        if 'specular' in spec:
            material['extensions'] = {'KHR_materials_specular': {'specularFactor': spec['specular']}}
            used = doc.setdefault('extensionsUsed', [])
            if 'KHR_materials_specular' not in used:
                used.append('KHR_materials_specular')
        doc['materials'].append(material)
        out[name] = len(doc['materials']) - 1
    return out


# ---- geometry ---------------------------------------------------------------------------------------------------

def _worlds(doc):
    out, parent = {}, {}

    def walk(index, matrix, above):
        m = matrix @ node_matrix(doc['nodes'][index])
        out[index] = m
        parent[index] = above
        for child in doc['nodes'][index].get('children', []):
            walk(child, m, index)
    for root in doc['scenes'][doc.get('scene', 0)]['nodes']:
        walk(root, np.eye(4), None)
    return out, parent


def _untouched(doc, parent, index):
    while index is not None:
        if doc['nodes'][index].get('name', '').startswith(UNTOUCHED_NODES):
            return True
        index = parent[index]
    return False


def _unit(vectors, fallback=(0.0, 1.0, 0.0)):
    length = np.linalg.norm(vectors, axis=1, keepdims=True)
    return np.where(length > 1e-12, vectors / np.maximum(length, 1e-12), fallback)


def box_uv(position_m, normal, faces, tile_m):
    """Lay a tile on the faces by position: each face is projected along the axis its normal is nearest to.
    Returns the vertices to keep (indices into the given ones), their UVs and the faces over them."""
    mean = normal[faces].sum(axis=1)
    geometric = np.cross(position_m[faces[:, 1]] - position_m[faces[:, 0]], position_m[faces[:, 2]] - position_m[faces[:, 0]])
    lost = np.linalg.norm(mean, axis=1) < 1e-9
    mean[lost] = geometric[lost]
    axis = np.abs(mean).argmax(axis=1)
    chart = axis * 2 + (mean[np.arange(len(mean)), axis] < 0)
    pair = faces * 6 + chart[:, None]
    unique, inverse = np.unique(pair.ravel(), return_inverse=True)
    keep, chart_of = unique // 6, unique % 6
    p = position_m[keep]
    x, y, z = p[:, 0], p[:, 1], p[:, 2]
    # Tangent along +U and N x T along image-up, so the maps' relief is the right way out on every chart.
    u = np.choose(chart_of, [-z, z, x, x, x, -x])
    v = np.choose(chart_of, [-y, -y, z, -z, -y, -y])
    return keep, np.c_[u, v] / tile_m, inverse.reshape(-1, 3)


def corners(faces):
    return np.stack([faces[:, [0, 1]], faces[:, [1, 2]], faces[:, [2, 0]]], axis=1)


def split(position, attributes, faces, mark):
    """Divide the marked edges (a bool per face corner: the edge leaving that corner) at their middles. An edge
    two faces share by its vertices is divided once, for both."""
    edge = corners(faces)
    edges, inverse = np.unique(np.sort(edge[mark], axis=1), axis=0, return_inverse=True)
    middle = np.full(mark.shape, -1, np.int64)
    middle[mark] = len(position) + inverse.ravel()
    position = np.vstack([position, 0.5 * (position[edges[:, 0]] + position[edges[:, 1]])])
    attributes = {name: np.vstack([values, 0.5 * (values[edges[:, 0]] + values[edges[:, 1]])])
                  for name, values in attributes.items()}
    count = mark.sum(axis=1)
    out = [faces[count == 0]]
    three = count == 3
    if three.any():
        a, b, c = faces[three].T
        ab, bc, ca = middle[three].T
        out += [np.c_[a, ab, ca], np.c_[ab, b, bc], np.c_[ca, bc, c], np.c_[ab, bc, ca]]
    for turn in range(3):                    # bring the marked edge(s) to the front
        f = np.roll(faces, -turn, axis=1)
        m = np.roll(middle, -turn, axis=1)
        k = np.roll(mark, -turn, axis=1)
        one = (count == 1) & k[:, 0]
        if one.any():
            a, b, c = f[one].T
            out += [np.c_[a, m[one, 0], c], np.c_[m[one, 0], b, c]]
        two = (count == 2) & k[:, 0] & k[:, 1]
        if two.any():
            a, b, c = f[two].T
            ab, bc = m[two, 0], m[two, 1]
            out += [np.c_[ab, b, bc], np.c_[a, ab, bc], np.c_[a, bc, c]]
    return position, attributes, np.concatenate(out)


class Part:
    """One primitive of one node, in scene coordinates while it is worked on."""

    def __init__(self, doc, blob, node, primitive_index, matrix, finish, material_index):
        self.node, self.primitive_index, self.matrix, self.finish = node, primitive_index, matrix, finish
        mesh = doc['meshes'][doc['nodes'][node]['mesh']]
        prim = mesh['primitives'][primitive_index]
        linear = matrix[:3, :3]
        self.inverse = np.linalg.inv(linear)
        local = accessor(doc, blob, prim['attributes']['POSITION'])
        self.position = local @ linear.T + matrix[:3, 3]
        faces = accessor(doc, blob, prim['indices']).astype(np.int64).reshape(-1, 3)
        if 'NORMAL' in prim['attributes']:
            normal = accessor(doc, blob, prim['attributes']['NORMAL']) @ self.inverse
        else:
            normal = np.zeros_like(self.position)
            n = np.cross(self.position[faces[:, 1]] - self.position[faces[:, 0]], self.position[faces[:, 2]] - self.position[faces[:, 0]])
            for corner in range(3):
                np.add.at(normal, faces[:, corner], n)
        self.attributes = {'NORMAL': _unit(normal)}
        self.faces = faces
        self.material = material_index
        self.double_sided = bool(doc['materials'][material_index].get('doubleSided')) or bool(
            finish and FINISHES[finish].get('double_sided'))
        self.scouted = np.zeros(0)
        self.hidden = np.zeros(0, bool)
        # The fitted lining comes with its own coordinates along the surface (file units): cloth laid on by
        # them does not break where a wall turns into the ceiling.
        self.surface_uv = None
        if finish is not None and doc['nodes'][node].get('name', '').startswith(SURFACE_UV) and 'TEXCOORD_0' in prim['attributes']:
            self.surface_uv = accessor(doc, blob, prim['attributes']['TEXCOORD_0'])
        if finish is None:                                   # light only: its own maps stay where they are
            if 'TEXCOORD_0' in prim['attributes']:
                self.attributes['TEXCOORD_0'] = accessor(doc, blob, prim['attributes']['TEXCOORD_0'])
            if 'TANGENT' in prim['attributes']:
                tangent = accessor(doc, blob, prim['attributes']['TANGENT'])
                self.attributes['TANGENT'] = np.c_[tangent[:, :3] @ linear.T, tangent[:, 3]]

    @property
    def normal(self):
        return self.attributes['NORMAL']

    def lay_maps(self, metres_per_unit):
        tile = maps.TILE_MM[FINISHES[self.finish]['map']] / 1000.0
        if self.surface_uv is not None:
            self.attributes['TEXCOORD_0'] = self.surface_uv * metres_per_unit / tile
            return
        keep, uv, faces = box_uv(self.position * metres_per_unit, self.normal, self.faces, tile)
        self.position = self.position[keep]
        self.attributes = {'NORMAL': self.normal[keep], 'TEXCOORD_0': uv}
        self.faces = faces

    def lengths(self):
        edge = corners(self.faces)
        return np.linalg.norm(self.position[edge[..., 0]] - self.position[edge[..., 1]], axis=2)

    def divide(self, mark):
        self.position, self.attributes, self.faces = split(self.position, self.attributes, self.faces, mark)
        self.attributes['NORMAL'] = _unit(self.attributes['NORMAL'])

    def coarsen_to(self, limit):
        for _ in range(12):
            mark = self.lengths() > limit
            if not mark.any():
                break
            self.divide(mark)

    def neighbours(self):
        edge = corners(self.faces).reshape(-1, 2)
        return np.concatenate([edge, edge[:, ::-1]])

    def write(self, doc, blob, colour):
        linear = self.matrix[:3, :3]
        local = (self.position - self.matrix[:3, 3]) @ self.inverse.T
        attributes = {'POSITION': _append(doc, blob, local.astype(np.float32), 'VEC3', 5126, 34962, bounds=True),
                      'NORMAL': _append(doc, blob, _unit(self.normal @ linear).astype(np.float32), 'VEC3', 5126, 34962)}
        if 'TEXCOORD_0' in self.attributes:
            attributes['TEXCOORD_0'] = _append(doc, blob, self.attributes['TEXCOORD_0'].astype(np.float32), 'VEC2', 5126, 34962)
        if 'TANGENT' in self.attributes:
            tangent = self.attributes['TANGENT']
            xyz = _unit(tangent[:, :3] @ self.inverse.T, (1.0, 0.0, 0.0))
            sign = np.where(tangent[:, 3] < 0, -1.0, 1.0)
            attributes['TANGENT'] = _append(doc, blob, np.c_[xyz, sign].astype(np.float32), 'VEC4', 5126, 34962)
        rgba = np.c_[np.clip(colour, 0.0, 1.0), np.ones(len(colour))]
        attributes['COLOR_0'] = _append(doc, blob, np.uint16(np.rint(rgba * 65535.0)), 'VEC4', 5123, 34962, normalized=True)
        # Keep one vertex layout for the cabin, including its unlit parts, so the
        # static batcher can still draw seats and lining that share a material together.
        attributes['COLOR_1'] = _append(doc, blob, flood_colours(self.position, self.normal), 'VEC4', 5121, 34962, normalized=True)
        indices = _append(doc, blob, self.faces.astype(np.uint32).reshape(-1, 1), 'SCALAR', 5125, 34963)
        return {'attributes': attributes, 'indices': indices, 'material': self.material, 'mode': 4}


# ---- light ------------------------------------------------------------------------------------------------------

def _hemisphere(count):
    i = np.arange(count) + 0.5
    r, phi = np.sqrt(i / count), i * math.pi * (3.0 - math.sqrt(5.0))
    return np.c_[r * np.cos(phi), r * np.sin(phi), np.sqrt(1.0 - i / count)]


def _frames(normal):
    helper = np.where(np.abs(normal[:, 1:2]) < 0.9, [[0.0, 1.0, 0.0]], [[1.0, 0.0, 0.0]])
    tangent = _unit(np.cross(helper, normal), (1.0, 0.0, 0.0))
    return tangent, np.cross(normal, tangent)


def _sky(direction):
    up = direction[..., 1]
    return np.where(up >= 0.0, SKY_HORIZON + (SKY_ZENITH - SKY_HORIZON) * up, GROUND)


def cabin_side(position, normal, both):
    """The normals, with those marked `both` turned to face the cabin's middle line. A lining that is drawn from
    either side has no side of its own, and the brighter one is not always the cabin's: the aft bulkhead's back
    looks into the tail, which daylight reaches through the airframe's joints."""
    if not both.any():
        return normal
    nearest = np.c_[np.clip(position[:, 0], *CABIN_LINE_X), np.full(len(position), CABIN_LINE_Y), np.zeros(len(position))]
    away = ((nearest - position) * normal).sum(axis=1) < 0
    return np.where((both & away)[:, None], -normal, normal)


class Daylight:
    """Daylight on points of the model, through whatever of it is not glass."""

    def __init__(self, triangles):
        import open3d as o3d
        self.o3d = o3d
        self.scene = o3d.t.geometry.RaycastingScene()
        flat = np.ascontiguousarray(triangles.reshape(-1, 3), np.float32)
        self.scene.add_triangles(o3d.core.Tensor(flat), o3d.core.Tensor(np.arange(len(flat), dtype=np.uint32).reshape(-1, 3)))
        self.invalid = self.scene.INVALID_ID
        self.normal = _unit(np.cross(triangles[:, 1] - triangles[:, 0], triangles[:, 2] - triangles[:, 0]))

    def gather(self, position, normal, rays=RAYS, keep_hits=True, chunk=12000):
        """For every point: the sky's light arriving unblocked, the share of its rays that end within NEAR, and
        (keep_hits) for every ray the face it met (-1 for the sky) and whether it met that face's front."""
        samples = _hemisphere(rays)
        sky = np.zeros(len(position))
        near = np.zeros(len(position))
        hit = np.full((len(position), rays), -1, np.int32) if keep_hits else None
        front = np.zeros((len(position), rays), bool) if keep_hits else None
        tangent, bitangent = _frames(normal)
        for start in range(0, len(position), chunk):
            stop = min(len(position), start + chunk)
            n, t, b = normal[start:stop, None], tangent[start:stop, None], bitangent[start:stop, None]
            direction = samples[None, :, 0:1] * t + samples[None, :, 1:2] * b + samples[None, :, 2:3] * n
            origin = np.broadcast_to((position[start:stop] + OFFSET * normal[start:stop])[:, None], direction.shape)
            cast = self.scene.cast_rays(self.o3d.core.Tensor(np.concatenate([origin, direction], axis=2).astype(np.float32)))
            ids = cast['primitive_ids'].numpy()
            free = ids == self.invalid
            sky[start:stop] = np.where(free, _sky(direction), 0.0).mean(axis=1)
            near[start:stop] = (cast['t_hit'].numpy() < NEAR).mean(axis=1)
            if keep_hits:
                ids = np.where(free, -1, ids).astype(np.int32)
                hit[start:stop] = ids
                front[start:stop] = (self.normal[np.maximum(ids, 0)] * direction).sum(axis=2) < 0.0
        return sky, near, hit, front

    def look(self, position, normal, both, rays, keep_hits):
        """gather(), with the points marked `both` (a lining drawn from either side) lit on their cabin side."""
        return self.gather(position, cabin_side(position, normal, both), rays, keep_hits)


def expose(light):
    """Vertex colour for a light value: the cabin's own exposure, with the shade drawn out a little."""
    light = np.asarray(light, float)
    if light.ndim == 2:
        grey = light.mean(axis=1, keepdims=True)
        light = grey + TINT * (light - grey)
    return np.clip((np.maximum(light, 0.0) / EXPOSED) ** GAMMA, FLOOR, 1.0)


def _edge_keys(position, edge):
    """An edge's identity by where its ends are, so faces that meet without sharing vertices agree about it."""
    q = np.rint(position / 2e-5).astype(np.int64)
    a, b = q[edge[..., 0]].reshape(-1, 3), q[edge[..., 1]].reshape(-1, 3)
    swap = (a[:, 0] > b[:, 0]) | ((a[:, 0] == b[:, 0]) & ((a[:, 1] > b[:, 1]) | ((a[:, 1] == b[:, 1]) & (a[:, 2] > b[:, 2]))))
    lo, hi = np.where(swap[:, None], b, a), np.where(swap[:, None], a, b)
    return np.c_[lo, hi]


def refine(parts, others):
    """Divide the parts' faces where the daylight changes quickly, to FINEST at most. Returns faces divided."""
    for part in parts:
        part.coarsen_to(COARSE)
    scene = Daylight(np.concatenate([p.position[p.faces] for p in parts] + [others]))   # the shapes do not change below
    for part in parts:
        both = np.full(len(part.position), part.double_sided)
        part.scouted, near, _, _ = scene.look(part.position, part.normal, both, SCOUT_RAYS, False)
        part.hidden = near > COVERED
    divided = 0
    for _ in range(PASSES):
        marks, keys = [], []
        for part in parts:
            edge = corners(part.faces)
            written = expose(part.scouted + INDIRECT_GUESS)
            a, b = edge[..., 0], edge[..., 1]
            # Round a small part the light differs because the surface turns, and its own vertices already
            # say so: only edges along a surface that keeps its direction are divided.
            straight = (part.normal[a] * part.normal[b]).sum(axis=2) > 0.9
            marks.append(((np.abs(written[a] - written[b]) > STEP) & (part.lengths() > FINEST) & straight
                          & ~part.hidden[a] & ~part.hidden[b]).ravel())
            keys.append(_edge_keys(part.position, edge))
        _, inverse = np.unique(np.concatenate(keys), axis=0, return_inverse=True)
        inverse = inverse.ravel()
        wanted = np.zeros(inverse.max() + 1, bool)
        np.logical_or.at(wanted, inverse, np.concatenate(marks))
        agreed = wanted[inverse]
        if not agreed.any():
            break
        at = 0
        for part in parts:
            count = len(part.faces) * 3
            mark = agreed[at:at + count].reshape(-1, 3)
            at += count
            if not mark.any():
                continue
            before = len(part.position)
            divided += int(mark.any(axis=1).sum())
            part.divide(mark)
            new_position, new_normal = part.position[before:], part.normal[before:]
            both = np.full(len(new_position), part.double_sided)
            sky, near, _, _ = scene.look(new_position, new_normal, both, SCOUT_RAYS, False)
            part.scouted = np.concatenate([part.scouted, sky])
            part.hidden = np.concatenate([part.hidden, near > COVERED])
    return divided


def bake(parts, others, others_albedo, albedo_of):
    """Light at every vertex of `parts` (RGB, an open sky being about 1) with the opaque rest of the model
    (`others`: triangles and their albedo) in the way. Also returns the sky's direct share per vertex."""
    counts = [len(p.faces) for p in parts]
    part_triangles = np.concatenate([p.position[p.faces] for p in parts])
    scene = Daylight(np.concatenate([part_triangles, others]))
    first_other = len(part_triangles)
    albedo = np.concatenate([np.repeat(np.asarray(albedo_of(p))[None], n, axis=0) for p, n in zip(parts, counts)] + [others_albedo])
    offsets = np.cumsum([0] + [len(p.position) for p in parts])
    face_vertices = np.concatenate([p.faces + offsets[i] for i, p in enumerate(parts)])
    position = np.concatenate([p.position for p in parts])
    normal = np.concatenate([p.normal for p in parts])
    both = np.concatenate([np.full(len(p.position), p.double_sided) for p in parts])
    _, near, hit, front = scene.look(position, normal, both, RAYS, True)
    sky = scene.look(position, normal, both, SKY_RAYS, False)[0]

    # What the faces that were met send back. Faces of the parts carry the light of their own vertices; any
    # other face (a wing seen through a window, the inside of the skin) gets its own daylight on the side met.
    seen = np.unique(hit[hit >= first_other])
    front_light = np.zeros((len(albedo), 3))
    back_light = np.zeros((len(albedo), 3))
    if len(seen):
        centre = others[seen - first_other].mean(axis=1)
        front_light[seen] = scene.gather(centre, scene.normal[seen], 48, False)[0][:, None]
        back_light[seen] = scene.gather(centre, -scene.normal[seen], 48, False)[0][:, None]
    total = np.repeat(sky[:, None], 3, axis=1)
    current = total.copy()
    missed = hit < 0
    safe = np.maximum(hit, 0)
    for bounce in range(BOUNCES):
        if bounce:                                   # the rest of the model is not followed past its first light
            front_light[first_other:] = back_light[first_other:] = 0.0
        front_light[:first_other] = back_light[:first_other] = current[face_vertices].mean(axis=1)
        radiosity_front, radiosity_back = front_light * albedo, back_light * albedo
        received = np.zeros((len(position), 3))
        for start in range(0, len(position), 8000):
            stop = min(len(position), start + 8000)
            ids, face = safe[start:stop], front[start:stop]
            value = np.where(face[..., None], radiosity_front[ids], radiosity_back[ids])
            value[missed[start:stop]] = 0.0
            received[start:stop] = value.mean(axis=1)
        total += received
        current = received

    # Vertices under another part take the light of the vertices beside them that are not.
    hidden = near > COVERED
    edges = np.concatenate([p.neighbours() + offsets[i] for i, p in enumerate(parts)])
    known = ~hidden
    for _ in range(6):
        take = ~known[edges[:, 0]] & known[edges[:, 1]]
        if not take.any():
            break
        summed = np.zeros_like(total)
        weight = np.zeros(len(total))
        np.add.at(summed, edges[take, 0], total[edges[take, 1]])
        np.add.at(weight, edges[take, 0], 1.0)
        filled = weight > 0
        total[filled] = summed[filled] / weight[filled, None]
        known = known | filled
    return [total[offsets[i]:offsets[i + 1]] for i in range(len(parts))], sky, int(hidden.sum())


# ---- the whole step -----------------------------------------------------------------------------------------

def _albedo(material):
    pbr = material.get('pbrMetallicRoughness', {})
    colour = np.array(pbr.get('baseColorFactor', [1, 1, 1, 1])[:3], float)
    return colour * (0.6 if 'baseColorTexture' in pbr else 1.0)


def _prune(doc):
    """Drop what the model no longer draws: the meshes of nodes that are in no scene (the cabin kit's first seats
    were left that way, still holding their materials), empty primitives, then meshes no node uses, materials no
    primitive uses, and textures, images and samplers nothing uses."""
    drawn = set(_worlds(doc)[0])
    for index, node in enumerate(doc['nodes']):
        if index not in drawn:
            node.pop('mesh', None)
    for mesh in doc['meshes']:
        mesh['primitives'] = [p for p in mesh['primitives']
                              if 'indices' not in p or doc['accessors'][p['indices']]['count']] or mesh['primitives'][:1]
    meshes = sorted({node['mesh'] for node in doc['nodes'] if 'mesh' in node})
    mesh_map = {old: new for new, old in enumerate(meshes)}
    doc['meshes'] = [doc['meshes'][old] for old in meshes]
    for node in doc['nodes']:
        if 'mesh' in node:
            node['mesh'] = mesh_map[node['mesh']]
    used = sorted({p['material'] for mesh in doc['meshes'] for p in mesh['primitives'] if 'material' in p})
    material_map = {old: new for new, old in enumerate(used)}
    removed = [m.get('name') for i, m in enumerate(doc['materials']) if i not in material_map]
    doc['materials'] = [doc['materials'][old] for old in used]
    for mesh in doc['meshes']:
        for p in mesh['primitives']:
            if 'material' in p:
                p['material'] = material_map[p['material']]

    def slots(material):
        pbr = material.get('pbrMetallicRoughness', {})
        for holder, key in ((pbr, 'baseColorTexture'), (pbr, 'metallicRoughnessTexture'), (material, 'normalTexture'),
                            (material, 'occlusionTexture'), (material, 'emissiveTexture')):
            if key in holder:
                yield holder[key]
        for extension in material.get('extensions', {}).values():
            for value in extension.values():
                if isinstance(value, dict) and 'index' in value:
                    yield value
    textures = sorted({slot['index'] for m in doc['materials'] for slot in slots(m)})
    texture_map = {old: new for new, old in enumerate(textures)}
    for m in doc['materials']:
        for slot in slots(m):
            slot['index'] = texture_map[slot['index']]
    doc['textures'] = [doc['textures'][old] for old in textures]
    images = sorted({t['source'] for t in doc['textures']})
    image_map = {old: new for new, old in enumerate(images)}
    samplers = sorted({t['sampler'] for t in doc['textures'] if 'sampler' in t})
    sampler_map = {old: new for new, old in enumerate(samplers)}
    for t in doc['textures']:
        t['source'] = image_map[t['source']]
        if 'sampler' in t:
            t['sampler'] = sampler_map[t['sampler']]
    doc['images'] = [doc['images'][old] for old in images]
    doc['samplers'] = [doc['samplers'][old] for old in samplers]
    return removed


def finish_interior(doc, blob, metres_per_unit):
    """Refit the interior of the complete, unbatched KP-2A (doc and its bytearray, both changed in place).
    Returns the record for asset.json."""
    finishes = add_finishes(doc, blob)
    for material in doc['materials']:
        if material.get('name') in SOFTENED_METALS:
            material.setdefault('pbrMetallicRoughness', {})['metallicFactor'] = SOFTENED_METALS[material['name']]
    worlds, parent = _worlds(doc)
    parts, others, others_albedo = [], [], []
    for index, matrix in worlds.items():
        node = doc['nodes'][index]
        if 'mesh' not in node or _untouched(doc, parent, index):
            continue
        name = node.get('name', '')
        for primitive_index, prim in enumerate(doc['meshes'][node['mesh']]['primitives']):
            if prim.get('mode', 4) != 4 or 'indices' not in prim or 'material' not in prim:
                continue
            material = doc['materials'][prim['material']]
            old = material.get('name', '')
            if not doc['accessors'][prim['indices']]['count']:
                continue
            rule = ASSIGN.get(old)
            finish = rule(name) if callable(rule) else rule
            if finish is not None:
                parts.append(Part(doc, blob, index, primitive_index, matrix, finish, finishes[finish]))
            elif old in LIGHT_ONLY:
                parts.append(Part(doc, blob, index, primitive_index, matrix, None, prim['material']))
            elif material.get('alphaMode') != 'BLEND':            # glass and blurred rotors let the light by
                p = accessor(doc, blob, prim['attributes']['POSITION']) @ matrix[:3, :3].T + matrix[:3, 3]
                tri = p[accessor(doc, blob, prim['indices']).astype(np.int64).reshape(-1, 3)]
                others.append(tri)
                others_albedo.append(np.repeat(_albedo(material)[None], len(tri), axis=0))
    others, others_albedo = np.concatenate(others), np.concatenate(others_albedo)
    before = sum(len(p.faces) for p in parts)
    for part in parts:
        if part.finish is not None:
            part.lay_maps(metres_per_unit)
    divided = refine(parts, others)

    def albedo_of(part):
        if part.finish is not None:
            return np.array(FINISHES[part.finish]['colour']) * maps.base_mean(FINISHES[part.finish]['map'])
        return _albedo(doc['materials'][part.material])
    light, sky, hidden = bake(parts, others, others_albedo, albedo_of)

    by_node = {}
    for part, values in zip(parts, light):
        by_node.setdefault(part.node, {})[part.primitive_index] = part.write(doc, blob, expose(values))
    for node_index, replaced in by_node.items():
        node = doc['nodes'][node_index]
        mesh = copy.deepcopy(doc['meshes'][node['mesh']])
        mesh['primitives'] = [replaced.get(i, p) for i, p in enumerate(mesh['primitives'])]
        doc['meshes'].append(mesh)
        node['mesh'] = len(doc['meshes']) - 1
    removed = _prune(doc)
    doc['buffers'] = [{'byteLength': len(blob)}]

    every = np.concatenate(light).mean(axis=1)
    return {
        'version': VERSION,
        'tool': 'project_support/tools/visual_assets/kp2a_interior_finish.py',
        'materials': sorted(FINISHES),
        'maps': {kind: {'tile_mm': maps.TILE_MM[kind], 'pixels': maps.SIZE} for kind in sorted({s['map'] for s in FINISHES.values()})},
        'light': {
            'parts': len(parts), 'triangles_before': int(before), 'triangles': int(sum(len(p.faces) for p in parts)),
            'vertices': int(len(every)), 'faces_divided_for_light': int(divided), 'vertices_under_other_parts': hidden,
            'coarsest_edge': COARSE, 'finest_edge': FINEST, 'rays_per_vertex': SKY_RAYS, 'bounces': BOUNCES,
            'exposed': EXPOSED, 'gamma': GAMMA,
            'percentiles': {str(q): round(float(np.percentile(every, q)), 4) for q in (5, 25, 50, 75, 95, 99)},
            'direct_share': round(float(sky.sum() / max(every.sum(), 1e-9)), 3),
        },
        'retired_materials': sorted(n for n in removed if n),
        'note': ('Cabin and cockpit surfaces carry maps drawn at the material\'s real size and, in COLOR_0, the daylight '
                 'that reaches each vertex through the glazing (direct and two bounces). The display multiplies it into '
                 'the base colour. COLOR_1 on illuminated interior surfaces encodes the overhead and panel '
                 'floodlight contribution as 2 * (1 - RGB), independent of daylight. Illustrative finishes.'),
    }
