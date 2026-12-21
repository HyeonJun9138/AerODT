"""Embed pilot trim in the finished +X forward GLB, after axis alignment.

For offline publishers only. Geometry is authored in the flight profile frame,
including transplanted panels. Author once in cockpit_footwell.mjs and convert
to the actual cabin parent space here (OpenVSP uses feet and a rotated root).
"""
from functools import lru_cache
from io import BytesIO
import json
from pathlib import Path
import subprocess

import numpy as np
from PIL import Image

from glb_scene import world_matrices
from split_rotor_nodes import add_accessor

NAME = "AeroDT_CockpitFootwell"


@lru_cache(maxsize=1)
def trim_atlas():
    """Seven tiles sharing one embedded texture, including sill, tread and vents."""
    palette = [
        ("323c46", "222c37", "101720"), ("43505b", "2c3944", "19222c"),
        ("151e28", "202b36", "0c121a"), ("697881", "48585f", "202c38"),
        ("0c141b", "151e25", "0b1016"), ("090e15", "263340", "101820"),
        ("24313c", "0a1016", "222c35"),
    ]
    pixels = np.zeros((256, 512, 3), dtype=np.int16)
    for i, ramp in enumerate(palette):
        y, x = 128 * (i // 4), 128 * (i % 4)
        tile = pixels[y:y+128, x:x+128]
        for channel, stops in enumerate(zip(*(bytes.fromhex(c) for c in ramp))):
            tile[:, :, channel] = np.interp(np.arange(128), [0, 64, 127], stops)[:, None]
        if i in (0, 5):
            tile[14:16] = [14, 21, 30]
            tile[16] = [65, 79, 91]
        if i in (4, 6):
            step = 8 if i == 4 else 17
            for row in range(6, 122, step):
                edge = row + step // 2
                tile[row:edge, 3:-3] = [16, 23, 29] if i == 4 else [6, 10, 15]
                tile[edge:edge+step//6, 3:-3] = [27, 38, 46] if i == 4 else [65, 80, 90]
    pixels += np.random.RandomState(397).randint(-2, 3, (256, 512, 1), dtype=np.int32)
    stream = BytesIO()
    Image.fromarray(pixels.clip(0, 255).astype("uint8")).save(stream, format="PNG")
    return stream.getvalue()


def add_trim_material(doc, blob):
    png = trim_atlas()
    blob.extend(b"\0" * (-len(blob) % 4))
    doc["bufferViews"].append({"buffer": 0, "byteOffset": len(blob), "byteLength": len(png)})
    blob.extend(png)
    doc.setdefault("images", []).append({"name": NAME, "mimeType": "image/png",
                                         "bufferView": len(doc["bufferViews"]) - 1})
    doc.setdefault("textures", []).append({"source": len(doc["images"]) - 1})
    texture = {"index": len(doc["textures"]) - 1}
    doc["materials"].append({
        "name": NAME, "doubleSided": True,
        "pbrMetallicRoughness": {"baseColorTexture": texture, "metallicFactor": 0, "roughnessFactor": .86},
        "emissiveTexture": texture, "emissiveFactor": [.35, .35, .35],
    })
    return len(doc["materials"]) - 1


def bake(doc, blob, asset_id, profile):
    """Return True only when adding the single, rigid cabin primitive."""
    nodes = doc["nodes"]
    parent, = [i for i, n in enumerate(nodes) if n.get("name") == "AeroDT_Cabin"]
    existing = [i for i, n in enumerate(nodes) if n.get("name") == NAME]
    if existing:
        if len(existing) != 1 or nodes[parent].get("children", []).count(existing[0]) != 1:
            raise ValueError(f"{asset_id}: duplicate or detached cockpit trim")
        return False
    request = json.dumps({"id": asset_id, "profile": profile}).encode()
    mesh = json.loads(subprocess.check_output(
        ["node", str(Path(__file__).with_name("cockpit_footwell.mjs"))], input=request))
    if not mesh:
        raise ValueError(f"{asset_id}: missing cockpit fit")

    inverse = np.linalg.inv(world_matrices(doc)[parent])
    # Flight renderer +Z up -> glTF +Y up. Texture origin is top left in glTF.
    points = np.reshape(mesh["positions"], (-1, 3))[:, [0, 2, 1]]
    points[:, 2] *= -1
    points = points @ inverse[:3, :3].T + inverse[:3, 3]
    uv = np.reshape(mesh["uv"], (-1, 2))
    uv[:, 1] = 1 - uv[:, 1]
    faces = np.reshape(mesh["indices"], (-1, 3))
    a, b, c = points[faces].transpose(1, 0, 2)
    normal = np.cross(b - a, c - a)
    eye = inverse @ [*profile["eye"], 1]
    reverse = np.sum(normal * (eye[:3] - a), axis=1) < 0
    faces[reverse] = faces[reverse, ::-1]
    normal[reverse] *= -1
    normals = np.zeros_like(points)
    for corner in faces.T:
        np.add.at(normals, corner, normal)
    lengths = np.linalg.norm(normals, axis=1)
    if not np.all(lengths > 1e-12):
        raise ValueError(f"{asset_id}: degenerate cockpit trim")
    normals /= lengths[:, None]

    def attr(values):
        return add_accessor(doc, blob, values.astype("<f4").tolist(), kind=f"VEC{values.shape[1]}",
                            component=5126, target=34962)

    primitive = {
        "attributes": {"POSITION": attr(points), "NORMAL": attr(normals), "TEXCOORD_0": attr(uv)},
        "indices": add_accessor(doc, blob, faces.reshape(-1, 1).tolist(), kind="SCALAR",
                                component=5123, target=34963),
        "material": add_trim_material(doc, blob),
    }
    # Keep stable animation/node indices. These obsolete OpenVSP occupants
    # occupied the pilot's legs and were previously hidden on camera entry.
    for node in nodes:
        if node.get("name") in mesh["omit"]:
            node.pop("mesh", None)
    doc["meshes"].append({"name": NAME, "primitives": [primitive]})
    compact = asset_id == "projectairsim_airtaxi" or mesh["omit"]
    if compact:
        # The AirTaxi refit left zero-length index streams where overlapping
        # trim was cut away. Remove the empty draws and dead placeholder data.
        from static_mesh_batch import _compact
        for part in doc["meshes"]:
            part["primitives"] = [p for p in part["primitives"]
                                  if "indices" not in p or doc["accessors"][p["indices"]]["count"]]
    nodes[parent].setdefault("children", []).append(len(nodes))
    nodes.append({"name": NAME, "mesh": len(doc["meshes"]) - 1})
    if compact:
        blob[:] = _compact(doc, blob)
    return True
