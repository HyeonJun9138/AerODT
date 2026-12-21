"""Prepare the two architectural fittings and the photographed surface of the Konkuk street.

Input contains Poly Haven's 2k modular_factory_facade glTF, binary and diffuse images,
asphalt_04's 2k diffuse and Crane21c's 960 px rendition of 20080129 Dojeonggung.jpg.
The originals stay outside the repository. The runtime registers the fittings against
the particular building features identified in the municipal survey.
"""
import argparse
import hashlib
import io
import json
from pathlib import Path

import cv2
import numpy as np
from PIL import Image

from aircraft_surfaces import Gltf, Mesh, Surface


def reviewed(path, digest, algorithm="md5"):
    data = path.read_bytes()
    if hashlib.new(algorithm, data).hexdigest() != digest:
        raise ValueError(f"Unexpected source photograph or model: {path.name}")
    return data


def attribute(document, binary, index):
    accessor = document["accessors"][index]
    view = document["bufferViews"][accessor["bufferView"]]
    dtype = {5126: "<f4", 5123: "<u2", 5125: "<u4"}[accessor["componentType"]]
    width = {"SCALAR": 1, "VEC2": 2, "VEC3": 3}[accessor["type"]]
    stride = view.get("byteStride", np.dtype(dtype).itemsize * width)
    return np.ndarray((accessor["count"], width), dtype, buffer=binary,
                      offset=view.get("byteOffset", 0) + accessor.get("byteOffset", 0),
                      strides=(stride, np.dtype(dtype).itemsize))


def window_and_brick(source, destination):
    document = json.loads(reviewed(source / "facade.gltf", "a62391e18db2708ad5ada4536fe5db08"))
    binary = reviewed(source / "modular_factory_facade.bin", "225eee006759007851584344b0b22847")
    textures = source / "textures"
    window = reviewed(textures / "modular_factory_facade_windows_diff_2k.jpg", "121d76deede671d436ef38a1dfd9a5db")
    brick = reviewed(textures / "modular_factory_facade_brick_diff_2k.jpg", "1b64dc2c47a30a818f71350ddaafaf46")
    # Retain individual bricks and mortar from the camera image. The registration supplies each band's tint.
    im = Image.open(io.BytesIO(brick)).convert("RGB").resize((1024, 1024), Image.Resampling.LANCZOS)
    colour = np.asarray(im, dtype=np.float32)
    luminance = colour @ [.2126, .7152, .0722]
    relative = 172 + .72 * (luminance - np.median(luminance))
    neutral = relative[:, :, None] + .20 * (colour - colour.mean(axis=(0, 1)))
    Image.fromarray(np.clip(neutral, 0, 255).astype("uint8")).save(destination / "engineering_masonry.webp", quality=93)
    out = Gltf("AeroDT engineering street photographic fittings")
    out.root("Engineering window fittings")
    materials = {
        "painted metal": {"color": (1, 1, 1), "metallic": .18, "roughness": .56,
                         "textures": {"base": (window, "image/jpeg")}, "double": True},
        "glazing": {"color": (.65, .71, .73), "metallic": .70, "roughness": .23, "double": True},
    }
    for name, variant in [("window_centered_large_01", "wide"), ("window_centered_double_01", "paired")]:
        node = next(n for n in document["nodes"] if n["name"] == name)
        primitives = document["meshes"][node["mesh"]]["primitives"]
        raw = [attribute(document, binary, v["attributes"]["POSITION"]) for v in primitives]
        xyz = np.concatenate(raw)
        lo, hi = xyz.min(axis=0), xyz.max(axis=0)
        centre = [(lo[0] + hi[0]) / 2, lo[1], 0]
        factor = np.array([1 / (hi[0] - lo[0]), 1 / (hi[1] - lo[1]), 1])
        mesh = Mesh()
        for prim, positions in zip(primitives, raw):
            attr = prim["attributes"]
            kind = "glazing" if document["materials"][prim["material"]]["name"].endswith("_glass") else "painted metal"
            normals = attribute(document, binary, attr["NORMAL"]) / factor
            mesh.add(kind, Surface((positions - centre) * factor, normals,
                     attribute(document, binary, attr["TEXCOORD_0"]), attribute(document, binary, prim["indices"])))
        out.mesh(variant, mesh, materials)
    out.doc["asset"]["copyright"] = "Modular Factory Facade by James Ray Cock / Poly Haven, CC0. Adapted for AeroDT."
    (destination / "engineering_windows.glb").write_bytes(out.bytes())


def street_photo(source, destination):
    raw = reviewed(source / "gyeongwondang_road.jpg",
                   "a296f7604b15ea595825ad8edf1ebe34884e4a94b1e309ecc8163bb84c2d3c3a", "sha256")
    original = np.array(Image.open(io.BytesIO(raw)).convert("RGB"))
    points = np.float32([[292, 593], [729, 580], [883, 670], [158, 679]])
    size = 1024
    target = np.float32([[0, 0], [size-1, 0], [size-1, size-1], [0, size-1]])
    patch = cv2.warpPerspective(original, cv2.getPerspectiveTransform(points, target), (size, size),
                                flags=cv2.INTER_CUBIC).astype(np.float32)
    asphalt = reviewed(source / "asphalt_diff.jpg", "a9c6f84cfd568368607898351fce9b51")
    grains = np.asarray(Image.open(io.BytesIO(asphalt)).convert("L").resize((size, size), Image.Resampling.LANCZOS),
                        dtype=np.float32)
    grains -= cv2.GaussianBlur(grains, (0, 0), 4.5)
    material = np.clip(patch + grains[:, :, None] * .90, 0, 255).astype("uint8")
    Image.fromarray(material).save(destination / "gyeongwondang_asphalt.webp", quality=94)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path)
    parser.add_argument("destination", type=Path)
    args = parser.parse_args()
    window_and_brick(args.source, args.destination)
    street_photo(args.source, args.destination)
