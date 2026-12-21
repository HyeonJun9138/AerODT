"""Bake source-camera visibility from the library glTF and the two calibrated photographs.

RGB channels store high/low bytes of optical depth in centimetres and a visibility flag.
The nearest triangle wins, including foreground planting that can hide the facade.
"""
import argparse
import json
import struct
from pathlib import Path

import numpy as np
from PIL import Image


def triangles(path):
    data = path.read_bytes()
    length = struct.unpack_from("<I", data, 12)[0]
    doc = json.loads(data[20:20+length])
    binary = memoryview(data)[28+length:]
    def read(i, width):
        a = doc["accessors"][i]
        v = doc["bufferViews"][a["bufferView"]]
        dtype = {5126: "<f4", 5123: "<u2", 5125: "<u4"}[a["componentType"]]
        return np.frombuffer(binary, dtype, count=a["count"]*width,
                             offset=v.get("byteOffset", 0)+a.get("byteOffset", 0)).reshape(-1, width)
    faces = []
    for node in doc["nodes"]:
        if any(key in node for key in ("matrix", "translation", "rotation", "scale")):
            raise ValueError("Bake the stored node transforms into the building frame first")
        if "mesh" not in node:
            continue
        for prim in doc["meshes"][node["mesh"]]["primitives"]:
            p = read(prim["attributes"]["POSITION"], 3)
            faces.append(p[read(prim["indices"], 1).reshape(-1, 3)])
    return np.concatenate(faces)


def depth_image(faces, camera):
    w, h = camera["resolution"]
    view = (faces - camera["eye"]) @ np.array(camera["world_to_camera"]).T
    depth = view[:, :, 2]
    uv = np.array(camera["principal"]) + camera["focal"] * view[:, :, :2] / depth[:, :, None]
    nearest = np.full((h, w), np.inf)
    mins = np.maximum(0, np.floor(uv.min(axis=1)-.5)).astype(int)
    maxs = np.minimum([w-1, h-1], np.ceil(uv.max(axis=1)-.5)).astype(int)
    for i in np.flatnonzero(np.all(maxs >= mins, axis=1) & (depth.min(axis=1) > 0)):
        (x0, y0), (x1, y1) = mins[i], maxs[i]
        a, b, c = uv[i]
        dx, dy = b-a
        ex, ey = c-a
        det = dx*ey - dy*ex
        if abs(det) < .02:
            continue
        yy, xx = np.ogrid[y0:y1+1, x0:x1+1]
        x, y = xx+.5-a[0], yy+.5-a[1]
        u, v = (x*ey-y*ex)/det, (dx*y-dy*x)/det
        covered = (u >= -1e-7) & (v >= -1e-7) & (u+v <= 1+1e-7)
        patch = nearest[y0:y1+1, x0:x1+1]
        z = 1 / ((1-u-v)/depth[i, 0] + u/depth[i, 1] + v/depth[i, 2])
        np.minimum(patch, z, out=patch, where=covered)
    valid = np.isfinite(nearest)
    cm = np.rint(np.where(valid, nearest, 0)*100).clip(0, 65535).astype(np.uint16)
    return np.stack([cm >> 8, cm & 255, valid*255], axis=2).astype(np.uint8)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("assets", type=Path)
    assets = parser.parse_args().assets
    faces = triangles(assets / "sanghuh_library.glb")
    for view in json.loads((assets / "sanghuh_cameras.json").read_bytes()):
        pixels = depth_image(faces, view)
        Image.fromarray(pixels).save(assets / ("sanghuh_" + view["id"] + "_visibility.png"), optimize=True)
        print(view["id"], len(faces), int((pixels[:, :, 2] > 0).sum()))

