"""Writing the trees as glTF binaries: plain models for previews and, for the tiles, one node a tree shape carrying
every tree of that shape in the tile through EXT_mesh_gpu_instancing (position, turn and size of each)."""
import json
import struct

import numpy as np

MATERIALS = {
    "bark": {"image": "bark.jpg", "mask": False, "roughness": 0.92, "wrap": 33648},      # mirrored repeat
    "leaves": {"image": "leaves.png", "mask": True, "roughness": 0.78, "wrap": 33071},   # clamp to edge
    "clumps": {"image": "clumps.png", "mask": True, "roughness": 0.80, "wrap": 33071},
    "grass": {"image": "grass.png", "mask": True, "roughness": 0.85, "wrap": 33071},
    "canopy": {"image": "clumps.png", "mask": False, "roughness": 0.92, "wrap": 33071},   # the hills' mounds, opaque
    # One picture for every part of every tree (make_trees.py atlas), so a tree shape is one draw (2026-12-17).
    "tree": {"image": "atlas.png", "mask": True, "cutoff": 0.4, "roughness": 0.85, "wrap": 33071},
    "mound": {"image": "atlas.png", "mask": False, "roughness": 0.92, "wrap": 33071},
}

# Where each picture sits in the atlas, as (u0, v0, width, height) of the unit square. The bark has no room to
# repeat there: its coordinates run to and fro over its patch (a triangle wave, continuous along a limb).
ATLAS = {"leaves": (0.0, 0.0, 0.5, 0.5), "clumps": (0.5, 0.0, 0.5, 0.5), "grass": (0.0, 0.5, 0.5, 0.5), "bark": (0.5, 0.5, 0.25, 0.25)}


def atlas_uv(picture, uv):
    u0, v0, w, h = ATLAS[picture]
    uv = np.asarray(uv, np.float32)
    if picture == "bark":
        wave = 1.0 - np.abs(np.mod(uv, 2.0) - 1.0)
        uv = 0.03 + 0.94 * wave
    return np.stack([u0 + uv[:, 0] * w, v0 + uv[:, 1] * h], axis=1).astype(np.float32)


def picture_of(kind, lod, part):
    if part == "wood":
        return "bark"
    if kind == "grass":
        return "grass"
    return "leaves" if (part == "leaf" and lod == "near" and kind != "mound") else "clumps"


def glb(nodes, texture_prefix, path, *, palette=MATERIALS):
    """nodes: [{"parts": [(arrays, material, tint)], "instances": None or (T (n,3), R (n,4), S (n,3)), "name"}]."""
    blob = bytearray()
    views, accessors, meshes, gnodes = [], [], [], []

    def add_view(array, target=None):
        while len(blob) % 4:
            blob.append(0)
        off = len(blob)
        data = np.ascontiguousarray(array).tobytes()
        blob.extend(data)
        view = {"buffer": 0, "byteOffset": off, "byteLength": len(data)}
        if target:
            view["target"] = target
        views.append(view)
        return len(views) - 1

    def add_accessor(array, kind, target=None, minmax=False, component=5126, normalized=False):
        v = add_view(array, target)
        acc = {"bufferView": v, "componentType": component, "count": int(array.shape[0]), "type": kind}
        if normalized:
            acc["normalized"] = True
        if minmax:
            acc["min"] = array.min(axis=0).tolist(); acc["max"] = array.max(axis=0).tolist()
        accessors.append(acc)
        return len(accessors) - 1

    used = []
    for node in nodes:
        prims = []
        for arrays, material, tint in node["parts"]:
            if arrays is None:
                continue
            if material not in used:
                used.append(material)
            col = arrays["color"].copy()
            col[:, :3] *= np.asarray(tint, np.float32)
            col = np.clip(col, 0, 1)
            attrs = {"POSITION": add_accessor(arrays["position"].astype(np.float32), "VEC3", 34962, minmax=True),
                     "NORMAL": add_accessor(arrays["normal"].astype(np.float32), "VEC3", 34962),
                     "TEXCOORD_0": add_accessor(arrays["uv"].astype(np.float32), "VEC2", 34962),
                     "COLOR_0": add_accessor((col * 255).round().astype(np.uint8), "VEC4", 34962, component=5121, normalized=True)}
            index = arrays["index"]
            if index.max() < 65535:
                ia = add_accessor(index.astype(np.uint16), "SCALAR", 34963, component=5123)
            else:
                ia = add_accessor(index.astype(np.uint32), "SCALAR", 34963, component=5125)
            prims.append({"attributes": attrs, "indices": ia, "material": used.index(material), "mode": 4})
        if not prims:
            continue
        meshes.append({"primitives": prims})
        g = {"mesh": len(meshes) - 1, "name": node.get("name", "tree")}
        if node.get("instances") is not None:
            T, R, S = node["instances"]
            g["extensions"] = {"EXT_mesh_gpu_instancing": {"attributes": {
                "TRANSLATION": add_accessor(np.asarray(T, np.float32), "VEC3"),
                "ROTATION": add_accessor(np.asarray(R, np.float32), "VEC4"),
                "SCALE": add_accessor(np.asarray(S, np.float32), "VEC3")}}}
        if "translation" in node:
            g["translation"] = list(map(float, node["translation"]))
        gnodes.append(g)
    images, textures, materials, samplers = [], [], [], []
    for name in used:
        m = palette[name]
        samplers.append({"magFilter": 9729, "minFilter": 9987, "wrapS": m["wrap"], "wrapT": m["wrap"]})
        if isinstance(m["image"], bytes):  # a self-contained landmark, also usable outside the tile set
            images.append({"bufferView": add_view(np.frombuffer(m["image"], dtype=np.uint8)), "mimeType": m["mime"]})
        else:
            images.append({"uri": texture_prefix + m["image"]})
        textures.append({"sampler": len(samplers) - 1, "source": len(images) - 1})
        mat = {"name": name, "pbrMetallicRoughness": {"baseColorTexture": {"index": len(textures) - 1}, "metallicFactor": 0.0,
                                                       "roughnessFactor": m["roughness"]}}
        if m["mask"]:
            mat.update({"alphaMode": "MASK", "alphaCutoff": 0.5})
        if m.get("emissive"):
            mat["emissiveFactor"] = list(m["emissive"])
            mat["emissiveTexture"] = {"index": len(textures) - 1}
        materials.append(mat)
    doc = {"asset": {"version": "2.0", "generator": "AeroDT ground_tiles/make_trees"}, "scene": 0,
           "scenes": [{"nodes": list(range(len(gnodes)))}], "nodes": gnodes, "meshes": meshes, "materials": materials,
           "textures": textures, "images": images, "samplers": samplers, "accessors": accessors, "bufferViews": views,
           "buffers": [{"byteLength": len(blob)}]}
    if any("extensions" in g for g in gnodes):
        doc["extensionsUsed"] = ["EXT_mesh_gpu_instancing"]
        doc["extensionsRequired"] = ["EXT_mesh_gpu_instancing"]
    js = json.dumps(doc, separators=(",", ":")).encode()
    js += b" " * (-len(js) % 4)
    while len(blob) % 4:
        blob.append(0)
    out = struct.pack("<4sII", b"glTF", 2, 12 + 8 + len(js) + 8 + len(blob))
    out += struct.pack("<I4s", len(js), b"JSON") + js + struct.pack("<I4s", len(blob), b"BIN\x00") + bytes(blob)
    with open(path, "wb") as f:
        f.write(out)
    return len(out)


# ---------------------------------------------------------------- shared kit, tiles of positions only

def _align(blob):
    while len(blob) % 4:
        blob.append(0)


def kit_binary(shapes, kinds, lods=("near", "far", "distant")):
    """Every shape's geometry at every level in one buffer (the kind's leaf tint baked into the vertex colour), and
    where each piece is. Tiles point into it; the browser loads it once and every tile shares it."""
    blob = bytearray()
    catalogue = {}
    for name, shape in shapes.items():
        tint = kinds[name.rsplit("_", 1)[0]]["tint"]
        for lod in lods:
            for part, arrays in shape[lod].items():
                if arrays is None:
                    continue
                col = arrays["color"].copy()
                if part != "wood":
                    col[:, :3] *= np.asarray(tint, np.float32)
                col = (np.clip(col, 0, 1) * 255).round().astype(np.uint8)
                entry = {}
                for key, data, kind, comp, norm in (("POSITION", arrays["position"].astype(np.float32), "VEC3", 5126, False),
                                                    ("NORMAL", arrays["normal"].astype(np.float32), "VEC3", 5126, False),
                                                    ("TEXCOORD_0", arrays["uv"].astype(np.float32), "VEC2", 5126, False),
                                                    ("COLOR_0", col, "VEC4", 5121, True)):
                    _align(blob)
                    entry[key] = {"offset": len(blob), "length": data.nbytes, "count": int(len(data)), "type": kind,
                                  "componentType": comp, "normalized": norm,
                                  **({"min": data.min(axis=0).tolist(), "max": data.max(axis=0).tolist()} if key == "POSITION" else {})}
                    blob.extend(np.ascontiguousarray(data).tobytes())
                index = arrays["index"]
                index = index.astype(np.uint16) if index.max() < 65535 else index.astype(np.uint32)
                _align(blob)
                entry["indices"] = {"offset": len(blob), "length": index.nbytes, "count": int(len(index)), "type": "SCALAR",
                                    "componentType": 5123 if index.dtype == np.uint16 else 5125, "normalized": False}
                blob.extend(index.tobytes())
                catalogue[f"{name}/{lod}/{part}"] = entry
    _align(blob)
    return bytes(blob), catalogue


def kit_binary_merged(shapes, kinds, lods=("near", "far", "distant")):
    """As kit_binary, with the parts of a shape at a level joined into one piece that reads the atlas: a tree shape
    is then one draw, not three (bark, leaves, inner clumps). The catalogue is keyed "<shape>/<level>"."""
    blob = bytearray()
    catalogue = {}
    for name, shape in shapes.items():
        kind = name.rsplit("_", 1)[0]
        tint = np.asarray(kinds[kind]["tint"], np.float32)
        for lod in lods:
            pos, nor, uv, col, idx = [], [], [], [], []
            base = 0
            for part, arrays in (shape.get(lod) or {}).items():
                if arrays is None:
                    continue
                c = arrays["color"].astype(np.float32).copy()
                if part != "wood":
                    c[:, :3] *= tint
                pos.append(arrays["position"].astype(np.float32)); nor.append(arrays["normal"].astype(np.float32))
                uv.append(atlas_uv(picture_of(kind, lod, part), arrays["uv"])); col.append(c)
                idx.append(arrays["index"].astype(np.uint32) + base)
                base += len(arrays["position"])
            if not pos:
                continue
            data = {"POSITION": np.vstack(pos), "NORMAL": np.vstack(nor), "TEXCOORD_0": np.vstack(uv),
                    "COLOR_0": (np.clip(np.vstack(col), 0, 1) * 255).round().astype(np.uint8)}
            entry = {}
            for key, kind_, comp, norm in (("POSITION", "VEC3", 5126, False), ("NORMAL", "VEC3", 5126, False),
                                           ("TEXCOORD_0", "VEC2", 5126, False), ("COLOR_0", "VEC4", 5121, True)):
                _align(blob)
                d = data[key]
                entry[key] = {"offset": len(blob), "length": d.nbytes, "count": int(len(d)), "type": kind_, "componentType": comp, "normalized": norm,
                              **({"min": d.min(axis=0).tolist(), "max": d.max(axis=0).tolist()} if key == "POSITION" else {})}
                blob.extend(np.ascontiguousarray(d).tobytes())
            index = np.concatenate(idx)
            index = index.astype(np.uint16) if index.max() < 65535 else index.astype(np.uint32)
            _align(blob)
            entry["indices"] = {"offset": len(blob), "length": index.nbytes, "count": int(len(index)), "type": "SCALAR",
                                "componentType": 5123 if index.dtype == np.uint16 else 5125, "normalized": False}
            blob.extend(index.tobytes())
            entry["triangles"] = int(len(index) // 3)
            catalogue[f"{name}/{lod}"] = entry
    _align(blob)
    return bytes(blob), catalogue


def tile_glb_merged(nodes, catalogue, kit_uri, kit_length, texture_prefix, path):
    """nodes: [{"name": shape, "lod": lod, "material": "tree" or "mound", "instances": (T, R, S)}]: one draw a node."""
    blob = bytearray()
    views, accessors, meshes, gnodes = [], [], [], []
    kit_views = {}

    def kit_accessor(spec):
        key = (spec["offset"], spec["length"])
        if key not in kit_views:
            views.append({"buffer": 1, "byteOffset": spec["offset"], "byteLength": spec["length"], "target": 34963 if spec["type"] == "SCALAR" else 34962})
            kit_views[key] = len(views) - 1
        acc = {"bufferView": kit_views[key], "componentType": spec["componentType"], "count": spec["count"], "type": spec["type"]}
        if spec.get("normalized"):
            acc["normalized"] = True
        if "min" in spec:
            acc["min"], acc["max"] = spec["min"], spec["max"]
        accessors.append(acc)
        return len(accessors) - 1

    def own_accessor(array, kind):
        _align(blob)
        views.append({"buffer": 0, "byteOffset": len(blob), "byteLength": array.nbytes})
        blob.extend(np.ascontiguousarray(array).tobytes())
        accessors.append({"bufferView": len(views) - 1, "componentType": 5126, "count": int(array.shape[0]), "type": kind})
        return len(accessors) - 1

    used, shared = [], {}
    for node in nodes:
        spec = catalogue.get(f"{node['name']}/{node['lod']}")
        if spec is None:
            continue
        if node["material"] not in used:
            used.append(node["material"])
        key = (node["name"], node["lod"], node["material"])
        if key not in shared:
            attrs = {k: kit_accessor(spec[k]) for k in ("POSITION", "NORMAL", "TEXCOORD_0", "COLOR_0")}
            meshes.append({"primitives": [{"attributes": attrs, "indices": kit_accessor(spec["indices"]), "material": used.index(node["material"]), "mode": 4}]})
            shared[key] = len(meshes) - 1
        T, R, S = node["instances"]
        gnodes.append({"mesh": shared[key], "name": node["name"], "extensions": {"EXT_mesh_gpu_instancing": {"attributes": {
            "TRANSLATION": own_accessor(np.asarray(T, np.float32), "VEC3"),
            "ROTATION": own_accessor(np.asarray(R, np.float32), "VEC4"),
            "SCALE": own_accessor(np.asarray(S, np.float32), "VEC3")}}}})
    images, textures, materials, samplers = [], [], [], []
    for name in used:
        m = MATERIALS[name]
        if not images:      # every material reads the same atlas: one image, one texture
            samplers.append({"magFilter": 9729, "minFilter": 9987, "wrapS": m["wrap"], "wrapT": m["wrap"]})
            images.append({"uri": texture_prefix + m["image"]})
            textures.append({"sampler": 0, "source": 0})
        mat = {"name": name, "pbrMetallicRoughness": {"baseColorTexture": {"index": 0}, "metallicFactor": 0.0, "roughnessFactor": m["roughness"]}}
        if m["mask"]:
            mat.update({"alphaMode": "MASK", "alphaCutoff": m.get("cutoff", 0.4)})
        materials.append(mat)
    _align(blob)
    doc = {"asset": {"version": "2.0", "generator": "AeroDT ground_tiles/tree_tiles"}, "scene": 0,
           "scenes": [{"nodes": list(range(len(gnodes)))}], "nodes": gnodes, "meshes": meshes, "materials": materials,
           "textures": textures, "images": images, "samplers": samplers, "accessors": accessors, "bufferViews": views,
           "buffers": [{"byteLength": len(blob)}, {"uri": kit_uri, "byteLength": kit_length}],
           "extensionsUsed": ["EXT_mesh_gpu_instancing"], "extensionsRequired": ["EXT_mesh_gpu_instancing"]}
    js = json.dumps(doc, separators=(",", ":")).encode()
    js += b" " * (-len(js) % 4)
    out = struct.pack("<4sII", b"glTF", 2, 12 + 8 + len(js) + 8 + len(blob))
    out += struct.pack("<I4s", len(js), b"JSON") + js + struct.pack("<I4s", len(blob), b"BIN" + bytes(1)) + bytes(blob)
    with open(path, "wb") as f:
        f.write(out)
    return len(out)


def tile_glb(nodes, catalogue, kit_uri, kit_length, texture_prefix, path):
    """nodes: [{"name": shape, "lod": lod, "parts": [(part, material)], "instances": (T, R, S)}]."""
    blob = bytearray()
    views, accessors, meshes, gnodes = [], [], [], []
    kit_views = {}

    def kit_accessor(spec):
        key = (spec["offset"], spec["length"])
        if key not in kit_views:
            view = {"buffer": 1, "byteOffset": spec["offset"], "byteLength": spec["length"]}
            view["target"] = 34963 if spec["type"] == "SCALAR" else 34962
            views.append(view)
            kit_views[key] = len(views) - 1
        acc = {"bufferView": kit_views[key], "componentType": spec["componentType"], "count": spec["count"], "type": spec["type"]}
        if spec.get("normalized"):
            acc["normalized"] = True
        if "min" in spec:
            acc["min"], acc["max"] = spec["min"], spec["max"]
        accessors.append(acc)
        return len(accessors) - 1

    def own_accessor(array, kind):
        _align(blob)
        views.append({"buffer": 0, "byteOffset": len(blob), "byteLength": array.nbytes})
        blob.extend(np.ascontiguousarray(array).tobytes())
        accessors.append({"bufferView": len(views) - 1, "componentType": 5126, "count": int(array.shape[0]), "type": kind})
        return len(accessors) - 1

    used = []
    for node in nodes:
        prims = []
        for part, material in node["parts"]:
            spec = catalogue.get(f"{node['name']}/{node['lod']}/{part}")
            if spec is None:
                continue
            if material not in used:
                used.append(material)
            attrs = {k: kit_accessor(spec[k]) for k in ("POSITION", "NORMAL", "TEXCOORD_0", "COLOR_0")}
            prims.append({"attributes": attrs, "indices": kit_accessor(spec["indices"]), "material": used.index(material), "mode": 4})
        if not prims:
            continue
        meshes.append({"primitives": prims})
        T, R, S = node["instances"]
        gnodes.append({"mesh": len(meshes) - 1, "name": node["name"], "extensions": {"EXT_mesh_gpu_instancing": {"attributes": {
            "TRANSLATION": own_accessor(np.asarray(T, np.float32), "VEC3"),
            "ROTATION": own_accessor(np.asarray(R, np.float32), "VEC4"),
            "SCALE": own_accessor(np.asarray(S, np.float32), "VEC3")}}}})
    images, textures, materials, samplers = [], [], [], []
    for name in used:
        m = MATERIALS[name]
        samplers.append({"magFilter": 9729, "minFilter": 9987, "wrapS": m["wrap"], "wrapT": m["wrap"]})
        images.append({"uri": texture_prefix + m["image"]})
        textures.append({"sampler": len(samplers) - 1, "source": len(images) - 1})
        mat = {"name": name, "pbrMetallicRoughness": {"baseColorTexture": {"index": len(textures) - 1}, "metallicFactor": 0.0,
                                                       "roughnessFactor": m["roughness"]}}
        if m["mask"]:
            mat.update({"alphaMode": "MASK", "alphaCutoff": {"leaves": 0.5, "grass": 0.4}.get(name, 0.35)})
        materials.append(mat)
    _align(blob)
    doc = {"asset": {"version": "2.0", "generator": "AeroDT ground_tiles/tree_tiles"}, "scene": 0,
           "scenes": [{"nodes": list(range(len(gnodes)))}], "nodes": gnodes, "meshes": meshes, "materials": materials,
           "textures": textures, "images": images, "samplers": samplers, "accessors": accessors, "bufferViews": views,
           "buffers": [{"byteLength": len(blob)}, {"uri": kit_uri, "byteLength": kit_length}],
           "extensionsUsed": ["EXT_mesh_gpu_instancing"], "extensionsRequired": ["EXT_mesh_gpu_instancing"]}
    js = json.dumps(doc, separators=(",", ":")).encode()
    js += b" " * (-len(js) % 4)
    out = struct.pack("<4sII", b"glTF", 2, 12 + 8 + len(js) + 8 + len(blob))
    out += struct.pack("<I4s", len(js), b"JSON") + js + struct.pack("<I4s", len(blob), b"BIN" + bytes(1)) + bytes(blob)
    with open(path, "wb") as f:
        f.write(out)
    return len(out)
