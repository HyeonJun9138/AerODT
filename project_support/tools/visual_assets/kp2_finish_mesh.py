"""Repack the operator's rigid KP-2 geometry without losing vertex seams or motion boundaries.

The metre frame below is the GLB's authored frame, before the flight display scale.
Edits are local to a primitive. Packed GLB columns can share identical, read-only payloads.
"""
from __future__ import annotations

from copy import deepcopy
from pathlib import Path

import struct
import subprocess

import numpy as np

from split_rotor_nodes import COMPONENT, COMPONENTS_OF, read_glb, write_glb
from static_mesh_batch import _active_worlds, _compact


# Cesium binds attribute locations in the order encountered in the GLB.
# Equal attributes with a different order otherwise produce a new shader
# family for shading, picking, log depth and shadows.
_ATTRIBUTE_ORDER = {name: i for i, name in enumerate((
    'POSITION', 'NORMAL', 'TANGENT', 'TEXCOORD_0', 'TEXCOORD_1', 'COLOR_0', 'COLOR_1',
))}


def column(doc, binary, index):
    a = doc["accessors"][index]
    v = doc["bufferViews"][a["bufferView"]]
    if "sparse" in a:
        raise ValueError("KP-2 airframe accessor must be dense")
    n = COMPONENTS_OF[a["type"]]
    dtype = np.dtype("<" + COMPONENT[a["componentType"]])
    stride = v.get("byteStride", n * dtype.itemsize)
    return np.ndarray((a["count"], n), dtype=dtype, buffer=binary,
                      offset=v.get("byteOffset", 0) + a.get("byteOffset", 0),
                      strides=(stride, dtype.itemsize))


def reindex(attributes, triangles):
    """Weld only byte-identical rows, preserving face order and every attribute."""
    count = len(attributes["POSITION"])
    raw = np.concatenate([np.ascontiguousarray(values).view(np.uint8).reshape(count, -1)
                          for values in attributes.values()], axis=1)
    rows = raw.view(np.dtype(f"V{raw.shape[1]}")).ravel()
    # Order the packed columns by first use. Neighbouring triangles keep
    # neighbouring vertices even when a shader uses normals, UVs and AO.
    _, first, inverse = np.unique(rows[triangles.ravel()], return_index=True, return_inverse=True)
    order = np.argsort(first)
    picked = triangles.ravel()[first[order]]
    lookup = np.empty(len(order), dtype=np.uint16 if len(order) < 65536 else np.uint32)
    lookup[order] = np.arange(len(order))
    return {key: a[picked] for key, a in attributes.items()}, lookup[inverse].reshape(-1, 3)


def _add(doc, binary, array, *, semantic=None, normalized=False, columns=None):
    kinds = {np.dtype("<f4"): 5126, np.dtype("<u4"): 5125, np.dtype("<u2"): 5123,
             np.dtype("u1"): 5121, np.dtype("<i2"): 5122, np.dtype("i1"): 5120}
    a = np.ascontiguousarray(array)
    if a.ndim != 2 or len(a) == 0 or not np.isfinite(a).all() or a.dtype not in kinds:
        raise ValueError("Invalid GLB surface column")
    width = a.shape[1]
    component = kinds[a.dtype]
    kind = "SCALAR" if width == 1 else f"VEC{width}"
    raw = a.tobytes()
    index = semantic == 'indices'
    # glTF allows a complete accessor to serve multiple draws. Compare the
    # unmodified bytes and their interpretation, including UV set and sign.
    if columns is not None:
        key = (semantic, width, component, normalized, raw)
        if key in columns:
            return columns[key]
        columns[key] = len(doc["accessors"])
    binary.extend(bytes(-len(binary) % 4))
    view = dict(buffer=0, byteOffset=len(binary), byteLength=len(raw), target=34963 if index else 34962)
    accessor = dict(bufferView=len(doc["bufferViews"]), count=len(a), componentType=component, type=kind)
    if not index:
        accessor.update(min=a.min(axis=0).tolist(), max=a.max(axis=0).tolist())
    if normalized:
        accessor["normalized"] = True
    doc["bufferViews"].append(view)
    doc["accessors"].append(accessor)
    binary.extend(raw)
    return len(doc["accessors"]) - 1


def unit(v):
    a = np.asarray(v, dtype=float)
    return a / np.maximum(np.linalg.norm(a, axis=-1, keepdims=True), 1.e-14)


def transform(position, matrix):
    return position @ matrix[:3, :3].T + matrix[:3, 3]


def _reuse_constants(doc):
    """GLB: one strided buffer for all identical, constant UVs, one count per accessor."""
    groups = {}
    for mesh in doc["meshes"]:
        for p in mesh["primitives"]:
            for key, index in p["attributes"].items():
                if not key.startswith("TEXCOORD_"):
                    continue
                a = doc["accessors"][index]
                if a.get("componentType") != 5126 or a.get("type") != "VEC2":
                    continue
                if a.get("min") is not None and a["min"] == a["max"]:
                    groups.setdefault(tuple(a["min"]), []).append(a)
    for group in groups.values():
        if len(group)<2:
            continue
        view = max(group,key=lambda a:a["count"])["bufferView"]
        doc["bufferViews"][view]["byteStride"] = 8
        for a in group:
            a["bufferView"] = view


def normal_tangents(surfaces):
    """MikkTSpace is a corner attribute. Never average across a mirrored seam."""
    todo = [p for p in surfaces if 'normalTexture' in p.material and 'TANGENT' not in p.cols]
    if not todo:
        return
    data = bytearray()
    for p in todo:
        if p.material["normalTexture"].get('texCoord',0)!=0:
            raise ValueError("Unexpected normal map chart")
        data.extend(struct.pack('<I',p.faces.size))
        for key in ('POSITION','NORMAL','TEXCOORD_0'):
            data.extend(p.cols[key][p.faces].astype('<f4',copy=False).tobytes())
    result = subprocess.run(["node",str(Path(__file__).with_name("kp2_tangents.mjs"))],
                            input=data,stdout=subprocess.PIPE,check=True)
    vectors = np.frombuffer(result.stdout,dtype='<f4').reshape(-1,4)
    if len(vectors)!=sum(p.faces.size for p in todo):
        raise ValueError("Invalid MikkTSpace result")
    offset = 0
    for p in todo:
        n = p.faces.size
        corners = p.faces.ravel()
        p.cols = {k:a[corners] for k,a in p.cols.items()}
        p.faces = np.arange(n).reshape(-1,3)
        t = vectors[offset:offset+n]
        offset += n
        normal = unit(p.cols['NORMAL'])
        v = t[:,:3].astype(float)
        v -= normal*(normal*v).sum(axis=1,keepdims=True)
        singular = (~np.isfinite(v).all(axis=1))|(np.linalg.norm(v,axis=1)<1.e-8)
        if singular.any():
            axes = np.eye(3)[np.argmin(np.abs(normal[singular]),axis=1)]
            v[singular] = np.cross(axes,normal[singular])
        # Unmapped bevels and collapsed UVs still need a consistent handedness.
        handedness = np.where((t[:,3].reshape(-1,3)<0).sum(axis=1)>=2,-1.,1.)
        p.cols['TANGENT'] = np.c_[unit(v),np.repeat(handedness,3)].astype(np.float32)


class Surface:
    """One material in one frame. A geometry edit is made in the authored world and returned to that frame."""

    def __init__(self, doc, binary, node, world, primitive, *, geometry=None):
        if primitive.get('mode', 4) != 4 or primitive.get('targets'):
            raise ValueError("Expected a static triangle mesh under a rigid motion node")
        self.node = node
        self.name = node.get('name', '')
        self.frame = world
        self.primitive = primitive
        self.material = doc["materials"][primitive["material"]]
        self.finish = self.material.get("name", "")
        self.instances = 1
        if geometry is not None:
            self.cols, self.faces = geometry
            self.normalized = {"COLOR_0"}
            return
        # A packed input may reference one accessor from several motion nodes.
        self.cols = {k: column(doc, binary, i).copy() for k, i in primitive["attributes"].items()}
        self.normalized = {k for k, i in primitive["attributes"].items() if doc['accessors'][i].get('normalized')}
        self.faces = (column(doc, binary, primitive["indices"]).copy() if 'indices' in primitive else
                      np.arange(len(self.cols["POSITION"]))).reshape(-1, 3)

    @property
    def world(self):
        return transform(self.cols["POSITION"], self.frame)

    def apply(self, doc, data, output, columns):
        cols, faces = reindex(self.cols, self.faces)
        # Tiny unindexed, flat-shaded triangles are already optimal.
        if 'indices' not in self.primitive and sum(a.nbytes for a in cols.values()) + faces.nbytes >= sum(
                a.nbytes for a in self.cols.values()):
            if self.faces.size == len(self.cols["POSITION"]) and np.array_equal(
                    self.faces.ravel(), np.arange(self.faces.size)):
                cols, faces = self.cols, None
        order = sorted(cols, key=lambda k: (_ATTRIBUTE_ORDER.get(k, len(_ATTRIBUTE_ORDER)), k))
        output["attributes"] = {
            k: _add(doc, data, cols[k], semantic=k, normalized=k in self.normalized, columns=columns)
            for k in order
        }
        if faces is None:
            output.pop("indices", None)
        else:
            output['indices'] = _add(doc, data, faces.reshape(-1, 1), semantic="indices", columns=columns)

    def tag(self, number, tone=0., uv=None):
        """Negative second-U values are disjoint from the four existing positive rotor tags."""
        count = len(self.cols['POSITION'])
        if 'TEXCOORD_1' in self.cols:
            raise ValueError(f"Existing motion tag on {self.name}")
        if uv is None:
            self.cols.setdefault('TEXCOORD_0', np.zeros((count, 2), np.float32))
        else:
            self.cols['TEXCOORD_0'] = np.asarray(uv, np.float32)
        labels = np.empty((count, 2), np.float32)
        labels[:, 0], labels[:, 1] = -np.asarray(number), tone
        self.cols['TEXCOORD_1'] = labels


class FinishMesh:
    def __init__(self, source):
        self.source = Path(source)
        doc, raw = read_glb(source)
        if doc.get("skins") or doc.get("animations") or len(doc["scenes"]) != 1:
            raise ValueError("Expected the rigid single-scene KP-2 source")
        self.doc = doc
        self.binary = raw
        self.image_bytes = {}
        self.surfaces = []
        self.parts = {}
        for i, world in _active_worlds(doc).items():
            node = doc['nodes'][i]
            if "mesh" not in node:
                continue
            key = node['mesh']
            if key in self.parts:
                for surface in self.parts[key]:
                    surface.instances += 1
                continue
            surfaces = [Surface(doc, raw, node, world, primitive)
                        for primitive in doc['meshes'][key]['primitives']]
            self.parts[key] = surfaces
            self.surfaces.extend(surfaces)
        if set(self.parts) != set(range(len(doc['meshes']))):
            raise ValueError("Expected all flight meshes to be reachable in the active scene")

    def select(self, finish, node=None):
        return [p for p in self.surfaces if p.finish == finish and (node is None or p.name == node)]

    def one(self, finish, node=None):
        candidates = self.select(finish, node)
        if len(candidates) != 1:
            raise ValueError(f"Expected one {finish} on {node}, found {len(candidates)}")
        return candidates[0]

    def add_trim(self, label, cols, faces):
        if self.select(label):
            raise ValueError("This trim has already been fitted")
        doc = self.doc
        primitive = dict(attributes={}, material=len(doc['materials']))
        doc["materials"].append(dict(name=label, doubleSided=False,
                                      pbrMetallicRoughness=dict(metallicFactor=.13, roughnessFactor=.44)))
        node = dict(name=label, mesh=len(doc["meshes"]))
        doc["scenes"][0]["nodes"].append(len(doc["nodes"]))
        doc["nodes"].append(node)
        doc["meshes"].append(dict(name=label, primitives=[primitive]))
        surface = Surface(doc, None, node, np.eye(4), primitive, geometry=(cols, faces))
        self.parts[node["mesh"]] = [surface]
        self.surfaces.append(surface)

    def write(self, target):
        path = Path(target)
        if path.resolve() == self.source.resolve():
            raise ValueError("Output must differ from source")
        doc, binary = deepcopy(self.doc), self.binary.copy()
        columns = {}
        for view, payload in self.image_bytes.items():
            binary.extend(bytes(-len(binary)%4))
            doc['bufferViews'][view].update(byteOffset=len(binary),byteLength=len(payload))
            binary.extend(payload)
        for index, batch in self.parts.items():
            for surface, part in zip(batch, doc["meshes"][index]["primitives"], strict=True):
                surface.apply(doc, binary, part, columns)
        _reuse_constants(doc)
        packed = _compact(doc, binary)
        path.parent.mkdir(parents=True, exist_ok=True)
        write_glb(path, doc, packed)
