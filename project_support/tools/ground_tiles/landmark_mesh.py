"""Batched, Y-up surfaces and embedded finishes for the surveyed landmark tiles."""
from io import BytesIO

import numpy as np


def finish(im, ambient, roughness=.78):
    data = BytesIO()
    im.save(data, "JPEG", quality=92, subsampling=0, optimize=True)
    return {"image": data.getvalue(), "mime": "image/jpeg", "wrap": 10497, "mask": False,
            "roughness": roughness, "emissive": (ambient,) * 3}


class Mesh:
    """Batch by finish. Parametric strips keep shared vertices and continuous normals over each curve."""

    def __init__(self):
        self.parts = {}

    def surface(self, points, outward, material="enamel", uv=None, colour=(1, 1, 1)):
        p = np.array(points, dtype=float)
        rows, cols, _ = p.shape
        v, u = np.gradient(p, axis=(0, 1))
        normal = np.cross(u, v)
        indices = np.arange(rows * cols).reshape(rows, cols)[:-1, :-1].ravel()[:, None]
        triangles = (indices + [0, 1, cols, cols, 1, cols + 1]).reshape(-1, 3)
        if np.dot(normal[0, 0], outward) < 0:
            normal *= -1
            triangles = triangles[:, ::-1]
        normal /= np.linalg.norm(normal, axis=2, keepdims=True)
        if uv is None:
            uv = np.zeros((rows, cols, 2))
        def gltf(a):
            return a.reshape(-1, 3)[:, [0, 2, 1]] * (1, 1, -1)
        part = self.parts.setdefault(material, [])
        count = part[-1]["index"].max() + 1 if part else 0
        part.append({"position": gltf(p), "normal": gltf(normal), "uv": np.array(uv).reshape(-1, 2),
                     "color": np.tile((*colour, 1.), (rows * cols, 1)), "index": triangles.ravel() + count})

    def node(self, name):
        parts = []
        for material, batch in self.parts.items():
            arrays = {k: np.concatenate([face[k] for face in batch]) for k in batch[0]}
            parts.append((arrays, material, (1, 1, 1)))
        return {"name": name, "parts": parts}

    def box(self, x0, x1, y0, y1, z0, z1, material="enamel", colour=(1, 1, 1)):
        x0, x1 = sorted((x0, x1))
        y0, y1 = sorted((y0, y1))
        for x in (x0, x1):
            self.surface([[(x, y, z) for y in (y0, y1)] for z in (z0, z1)], (x - (x0+x1)/2, 0, 0), material,
                         [[(y / 4.65, -z / 3.6) for y in (y0, y1)] for z in (z0, z1)], colour)
        for y in (y0, y1):
            self.surface([[(x, y, z) for x in (x0, x1)] for z in (z0, z1)], (0, y - (y0+y1)/2, 0), material,
                         [[(x / 4.65, -z / 3.6) for x in (x0, x1)] for z in (z0, z1)], colour)
        for z in (z0, z1):
            self.surface([[(x, y, z) for x in (x0, x1)] for y in (y0, y1)], (0, 0, z - (z0+z1)/2), material,
                         [[(x / 4.65, y / 3.6) for x in (x0, x1)] for y in (y0, y1)], colour)
