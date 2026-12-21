"""Repack the surface finishes used by the electric aircraft, including local texture maps."""
from copy import deepcopy
from functools import lru_cache
import json
from pathlib import Path
import struct

import numpy as np

_ROOT = Path(__file__).parent / "visual_assets/aircraft/civilian"
_FILES = {
    "kp2a": "kp2a/flight_kp2a_exterior_lod_model.glb",
    "interior": "kp2a/cabin_section_fitted_model.glb",
    "kp2a_skid": "kp2a_skid/flight_kp2a_skid_exterior_lod_model.glb",
    "kp2c": "drone_kp2_mini/vdt_model.glb",
    "camera": "drone_camera/model.glb",
    "compact": "drone_compact/model.glb",
    "hex": "drone_hex_pro/model.glb",
    "cruise": "nasa_lift_cruise/model.glb",
    "tilt": "nasa_multi_tiltrotor/model.glb",
    "urban": "nasa_quadrotor_rpm/model.glb",
    "utility": "drone_vtol_pusher/model.glb",
}


@lru_cache(maxsize=len(_FILES))
def source(form):
    """Only our known, self-contained GLBs. Cached arrays are read-only."""
    raw = (_ROOT / _FILES[form]).read_bytes()
    length, = struct.unpack_from("<I", raw, 12)
    doc = json.loads(raw[20:20+length])
    blob = memoryview(raw)[28+length:]

    def data(index):
        a = doc["accessors"][index]
        view = doc["bufferViews"][a["bufferView"]]
        dtype = {5121:"u1",5123:"<u2",5125:"<u4",5126:"<f4"}[a["componentType"]]
        dim = {"SCALAR":1,"VEC2":2,"VEC3":3,"VEC4":4}[a["type"]]
        pos = view.get("byteOffset",0)+a.get("byteOffset",0)
        n = np.dtype(dtype).itemsize
        values = np.ndarray((a["count"],dim), dtype, blob, pos, (view.get("byteStride",dim*n),n))
        return values.astype("f") / np.iinfo(dtype).max if a.get("normalized") else values
    return doc, blob, data


def channels(data, attrs):
    """UV and linear RGB travel together through the same vertex masks and seam splits."""
    uv = data(attrs["TEXCOORD_0"]) if "TEXCOORD_0" in attrs else None
    if "COLOR_0" not in attrs:
        return uv
    rgb = data(attrs["COLOR_0"])[:, :3]
    return np.column_stack((uv if uv is not None else np.zeros((len(rgb), 2)), rgb))


def finish(builder, key, form, material):
    """Keep the display role for pressure cuts and the PBR source for the renderer."""
    builder.finishes[key] = (form, material)
    return key


def pack_finishes(builder, materials, view, meta):
    """Remap texture indices into this design only. The registration already occupies slot 0."""
    packed = {}

    def texture(form, ref):
        doc, blob, _ = source(form)
        key = (form, ref["index"])
        if key not in packed:
            texture = doc["textures"][ref["index"]]
            image = doc["images"][texture["source"]]
            section = doc["bufferViews"][image["bufferView"]]
            start = section.get("byteOffset", 0)
            payload = blob[start:start+section["byteLength"]]
            entry = dict(source=len(meta["images"]))
            meta["images"].append(dict(bufferView=view(payload), mimeType=image["mimeType"]))
            if "sampler" in texture:
                sampler = doc["samplers"][texture["sampler"]]
                samplers = meta.setdefault("samplers", [])
                if sampler not in samplers:
                    samplers.append(sampler)
                entry["sampler"] = samplers.index(sampler)
            packed[key] = len(meta["textures"])
            meta["textures"].append(entry)
        ref["index"] = packed[key]

    for mat in materials:
        key = mat["name"]
        if key not in builder.finishes:
            continue
        form, index = builder.finishes[key]
        original = source(form)[0]["materials"][index]
        pbr = deepcopy(original.get("pbrMetallicRoughness", {}))
        if key in ("shell", "trim", "stripe"):
            pbr["baseColorFactor"] = mat["pbrMetallicRoughness"]["baseColorFactor"]
        if key == "canopy" and form.startswith("kp2a"):
            # A darker tint keeps the seat backs readable against the studio.
            pbr["baseColorFactor"] = [x*.39 for x in pbr["baseColorFactor"][:3]]+[.64]
            mat["alphaMode"] = "BLEND"
        elif original.get("alphaMode") == "BLEND" and pbr.get("baseColorFactor",[1]*4)[3] < 1:
            mat["alphaMode"] = "BLEND"
        mat["pbrMetallicRoughness"] = pbr
        for field in ("baseColorTexture","metallicRoughnessTexture"):
            if field in pbr:
                texture(form, pbr[field])
        if "normalTexture" in original:
            mat["normalTexture"] = deepcopy(original["normalTexture"])
            if key in ("trim","shell"):
                # The inspection view resolves individual paint flakes.
                # Filter the normal amplitude on small on-screen surfaces.
                mat["normalTexture"]["scale"] = min(.14,mat["normalTexture"].get("scale",1.))
            texture(form, mat["normalTexture"])
        coat = original.get("extensions",{}).get("KHR_materials_clearcoat")
        if coat:
            layer = deepcopy(coat)
            for k in ("clearcoatTexture","clearcoatNormalTexture","clearcoatRoughnessTexture"):
                if k in layer:
                    texture(form, layer[k])
            mat["extensions"] = {"KHR_materials_clearcoat":layer}
            meta["extensionsUsed"] = ["KHR_materials_clearcoat"]
        mat["extras"] = {"sourceMaterial":original["name"],"airframe":form}
