"""Batched, UV-mapped display furniture. Coordinates are authored glTF Y-up."""
import math
from collections import defaultdict

import numpy as np

from split_rotor_nodes import add_accessor


def tangents(vertices, normals, uv, indices):
    """Bake UV tangent frames once, so Cesium need not generate them on first entry."""
    vertices, normals, uv = map(lambda a: np.array(a, dtype=float), (vertices, normals, uv))
    triangles = np.array(indices, dtype=int).reshape(-1, 3)
    e1 = vertices[triangles[:, 1]]-vertices[triangles[:, 0]]
    e2 = vertices[triangles[:, 2]]-vertices[triangles[:, 0]]
    a = uv[triangles[:, 1]]-uv[triangles[:, 0]]
    b = uv[triangles[:, 2]]-uv[triangles[:, 0]]
    determinant = a[:, 0]*b[:, 1]-a[:, 1]*b[:, 0]
    inverse = np.divide(1, determinant, out=np.zeros_like(determinant), where=abs(determinant)>1e-10)
    tangent = (b[:, 1, None]*e1-a[:, 1, None]*e2)*inverse[:, None]
    bitangent = (a[:, 0, None]*e2-b[:, 0, None]*e1)*inverse[:, None]
    ts, bs = np.zeros_like(vertices), np.zeros_like(vertices)
    for k in range(3):
        np.add.at(ts, triangles[:, k], tangent)
        np.add.at(bs, triangles[:, k], bitangent)
    ts -= normals*(normals*ts).sum(axis=1, keepdims=True)
    length = np.linalg.norm(ts, axis=1)
    bad = length < 1e-8
    guide = np.tile([1., 0., 0.], (len(normals), 1))
    guide[abs(normals[:, 0])>.9] = [0., 1., 0.]
    ts[bad] = np.cross(normals[bad], guide[bad])
    ts /= np.linalg.norm(ts, axis=1, keepdims=True)
    sign = np.where((np.cross(normals, ts)*bs).sum(axis=1)<0, -1., 1.)
    return np.column_stack([ts, sign])


class Furniture:
    """One mesh per movable seat/door or static assembly, one primitive per material."""

    def __init__(self):
        self.parts = defaultdict(lambda: [[], [], [], []])

    def append(self, material, vertices, normals, uv, indices):
        v, n, t, i = self.parts[material]
        offset = len(v)
        v.extend(vertices)
        n.extend(normals)
        t.extend(uv)
        i.extend(offset + int(k) for k in indices)

    def box(self, material, center, size, radius=0, rotation=0, grain=18):
        half = np.array(size) / 2
        radius = min(radius, min(half) * .94)
        core = half - radius
        vertices, normals, uv, indices = [], [], [], []
        # Bevels use seven samples; flat housings need only four corners per face.
        for axis in range(3):
            u, v = (axis + 1) % 3, (axis + 2) % 3
            def coordinates(k):
                h, c = half[k], core[k]
                return [-h, -c-radius*.7071, -c, c, c+radius*.7071, h] if radius else [-h, h]
            a, b = coordinates(u), coordinates(v)
            for sign in (-1, 1):
                start = len(vertices)
                for x in a:
                    for y in b:
                        p = np.zeros(3); p[axis] = sign*half[axis]; p[u] = x; p[v] = y
                        if radius:
                            q = np.clip(p, -core, core)
                            n = p-q; n /= np.linalg.norm(n)
                            p = q+radius*n
                        else:
                            n = np.zeros(3); n[axis] = sign
                        vertices.append(p); normals.append(n); uv.append([x*grain, y*grain])
                for x in range(len(a)-1):
                    for y in range(len(b)-1):
                        i = start+x*len(b)+y
                        face = [i, i+len(b), i+len(b)+1, i, i+len(b)+1, i+1]
                        indices.extend(face if sign > 0 else [face[k] for k in (0, 2, 1, 3, 5, 4)])
        c, s = math.cos(rotation), math.sin(rotation)
        matrix = np.array([[c, -s, 0], [s, c, 0], [0, 0, 1]])
        self.append(material, np.array(vertices)@matrix.T+center, np.array(normals)@matrix.T, uv, indices)

    def tube(self, material, path, radius, sides=8, closed=False):
        path = np.array(path, dtype=float)
        if closed:
            path = np.concatenate([path, path[:1]])
        vertices, normals, uv, indices = [], [], [], []
        distance = 0
        previous_u = None
        for i, point in enumerate(path):
            if i:
                distance += np.linalg.norm(point-path[i-1])
            tangent = path[min(i+1, len(path)-1)]-path[max(0, i-1)]
            if closed and i in (0,len(path)-1):
                tangent = path[1]-path[-2]
            if np.linalg.norm(tangent) < 1e-9:
                continue
            tangent /= np.linalg.norm(tangent)
            # Parallel transport avoids a 90-degree frame flip at a bent handle.
            u = previous_u-tangent*np.dot(previous_u,tangent) if previous_u is not None else np.zeros(3)
            if np.linalg.norm(u)<1e-7:
                guide = np.eye(3)[np.argmin(abs(tangent))]
                u = np.cross(tangent,guide)
            u /= np.linalg.norm(u)
            previous_u = u
            v = np.cross(tangent, u)
            for k in range(sides+1):
                theta = k*2*math.pi/sides
                n = u*math.cos(theta)+v*math.sin(theta)
                vertices.append(point+radius*n); normals.append(n); uv.append([k/sides, distance*30])
        for row in range(len(path)-1):
            for k in range(sides):
                i = row*(sides+1)+k
                indices.extend([i, i+1, i+sides+2, i, i+sides+2, i+sides+1])
        self.append(material, vertices, normals, uv, indices)

    def ring(self, material, center, width, height, corner, radius, plane='yz'):
        path = []
        for x, y, start in ((1, 1, 0), (-1, 1, 90), (-1, -1, 180), (1, -1, 270)):
            for angle in np.linspace(start, start+90, 7, endpoint=False):
                angle = math.radians(angle)
                p = [x*(width/2-corner)+corner*math.cos(angle), y*(height/2-corner)+corner*math.sin(angle)]
                # Start angles trace the upper-right, upper-left, lower-left, lower-right corners.
                point = [0, p[1], p[0]] if plane == 'yz' else [p[0], 0, p[1]]
                path.append(np.array(center)+point)
        self.tube(material, path, radius, sides=8, closed=True)

    def write(self, doc, binary, name):
        primitives = []
        for material, (vertices, normals, uv, indices) in self.parts.items():
            if not indices:
                continue
            primitives.append({'attributes': {
                'POSITION': add_accessor(doc, binary, vertices, kind='VEC3', component=5126, target=34962),
                'NORMAL': add_accessor(doc, binary, normals, kind='VEC3', component=5126, target=34962),
                'TANGENT': add_accessor(doc, binary, tangents(vertices,normals,uv,indices), kind='VEC4', component=5126, target=34962),
                'TEXCOORD_0': add_accessor(doc, binary, uv, kind='VEC2', component=5126, target=34962)},
                'indices': add_accessor(doc, binary, [(i,) for i in indices], kind='SCALAR', component=5123 if len(vertices)<65536 else 5125, target=34963),
                'material': material})
        at = len(doc['meshes'])
        doc['meshes'].append({'name': name, 'primitives': primitives})
        return at
