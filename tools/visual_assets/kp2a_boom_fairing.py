"""Reading the KP-2A's wing and booms back from the model: world triangles and vertical rays through the wing.

The fairings between them are modelled in Blender (blender/kp2a_fittings.py, 2026-12-29); the SKID's livery and the
exterior tests measure the result with these.
"""
from __future__ import annotations

import numpy as np

from split_rotor_nodes import read_accessor

WING = "AeroDTExport_kari_kp2a_03_KP2A_Parts_KP2A_Wing"
BOOMS = {"R": "AeroDTExport_kari_kp2a_12_KP2A_Parts_KP2A_Boom1_R",
         "L": "AeroDTExport_kari_kp2a_13_KP2A_Parts_KP2A_Boom1_L"}


def _unit(v):
    return v / np.linalg.norm(v, axis=-1, keepdims=True)


def _triangles(doc, binary, worlds, index):
    """World positions, shading normals (n, 3, 3) and texture coordinates (n, 3, 2) of a node's triangles."""
    pos, nrm, tex = [], [], []
    normal_matrix = np.linalg.inv(worlds[index][:3, :3]).T
    for primitive in doc["meshes"][doc["nodes"][index]["mesh"]]["primitives"]:
        points = np.asarray(read_accessor(doc, binary, primitive["attributes"]["POSITION"]), float)
        normals = np.asarray(read_accessor(doc, binary, primitive["attributes"]["NORMAL"]), float)
        points = (np.c_[points, np.ones(len(points))] @ worlds[index].T)[:, :3]
        normals = _unit(normals @ normal_matrix.T)
        if "TEXCOORD_0" not in primitive["attributes"]:            # the panel joints' shadow
            continue
        uv = np.asarray(read_accessor(doc, binary, primitive["attributes"]["TEXCOORD_0"]), float)
        faces = np.asarray(read_accessor(doc, binary, primitive["indices"]), int).reshape(-1, 3)
        pos.append(points[faces]); nrm.append(normals[faces]); tex.append(uv[faces])
    return np.concatenate(pos), np.concatenate(nrm), np.concatenate(tex)


class WingSurface:
    """Vertical rays through the wing triangles, with interpolated shading normals."""

    def __init__(self, triangles, normals, uvs):
        self.uv = uvs
        self.a = triangles[:, 0]
        self.e1 = triangles[:, 1] - self.a
        self.e2 = triangles[:, 2] - self.a
        self.n = normals
        self.lo = triangles[:, :, [0, 2]].min(axis=1)
        self.hi = triangles[:, :, [0, 2]].max(axis=1)

    def hits(self, x, z):
        near = (self.lo[:, 0] <= x) & (self.hi[:, 0] >= x) & (self.lo[:, 1] <= z) & (self.hi[:, 1] >= z)
        a, e1, e2, n, t = self.a[near], self.e1[near], self.e2[near], self.n[near], self.uv[near]
        det = e1[:, 0] * e2[:, 2] - e1[:, 2] * e2[:, 0]
        ok = np.abs(det) > 1e-12
        px, pz = x - a[:, 0], z - a[:, 2]
        u = np.where(ok, (px * e2[:, 2] - pz * e2[:, 0]) / np.where(ok, det, 1), -1)
        v = np.where(ok, (e1[:, 0] * pz - e1[:, 2] * px) / np.where(ok, det, 1), -1)
        hit = ok & (u >= -1e-9) & (v >= -1e-9) & (u + v <= 1 + 1e-9)
        heights = a[hit, 1] + u[hit] * e1[hit, 1] + v[hit] * e2[hit, 1]
        w = np.column_stack((1 - u[hit] - v[hit], u[hit], v[hit]))[:, :, None]
        normals = _unit((n[hit] * w).sum(axis=1))
        return heights, normals, (t[hit] * w).sum(axis=1)
