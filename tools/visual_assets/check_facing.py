"""Find faces of a GLB that show their back to a viewer outside it: python check_facing.py model.glb [--inside x,y,z ...]

Rays come in from 200 directions round the model; an opaque face met from behind is reported by node and material with the
share of that part's hits. With --inside, rays leave the given points (metres, scene frame) instead, for a cabin or a room.
Needs open3d (the python_venv of the run environment)."""
import argparse
import json
import struct
from pathlib import Path

import numpy as np

SIZES = {'SCALAR': 1, 'VEC2': 2, 'VEC3': 3, 'VEC4': 4, 'MAT4': 16}
TYPES = {5120: np.int8, 5121: np.uint8, 5122: np.int16, 5123: np.uint16, 5125: np.uint32, 5126: np.float32}


def load(path):
    data = Path(path).read_bytes()
    size = struct.unpack_from('<I', data, 12)[0]
    doc, blob = json.loads(data[20:20 + size]), data[28 + size:]

    def read(i):
        a = doc['accessors'][i]
        v, t, n = doc['bufferViews'][a['bufferView']], np.dtype(TYPES[a['componentType']]), SIZES[a['type']]
        start, step = v.get('byteOffset', 0) + a.get('byteOffset', 0), v.get('byteStride') or t.itemsize * n
        raw = np.frombuffer(blob, np.uint8, (a['count'] - 1) * step + t.itemsize * n, start)
        rows = np.lib.stride_tricks.as_strided(raw, (a['count'], t.itemsize * n), (step, 1))
        out = np.frombuffer(rows.tobytes(), t).reshape(-1, n).astype(float)
        return out / np.iinfo(t).max if a.get('normalized') else out

    def local(n):
        if 'matrix' in n:
            return np.array(n['matrix'], float).reshape(4, 4).T
        m, (x, y, z, w) = np.eye(4), n.get('rotation', (0, 0, 0, 1))
        m[:3, :3] = np.array([[1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w)],
                              [2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w)],
                              [2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)]]) * np.array(n.get('scale', (1, 1, 1)))
        m[:3, 3] = n.get('translation', (0, 0, 0))
        return m

    parts, todo = [], [(i, np.eye(4)) for i in doc['scenes'][doc.get('scene', 0)]['nodes']]
    while todo:
        i, up = todo.pop()
        n = doc['nodes'][i]
        m = up @ local(n)
        todo += [(c, m) for c in n.get('children', [])]
        if 'mesh' not in n:
            continue
        for p in doc['meshes'][n['mesh']]['primitives']:
            mat = doc['materials'][p['material']] if 'material' in p else {}
            if p.get('mode', 4) != 4 or mat.get('alphaMode', 'OPAQUE') != 'OPAQUE':
                continue
            v = read(p['attributes']['POSITION']) @ m[:3, :3].T + m[:3, 3]
            f = read(p['indices']).astype(int).reshape(-1, 3) if 'indices' in p else np.arange(len(v)).reshape(-1, 3)
            if np.linalg.det(m[:3, :3]) < 0:
                f = f[:, ::-1]
            parts.append((n.get('name', '?'), mat.get('name', '?') + (' (two-sided)' if mat.get('doubleSided') else ''), v, f))
    return parts


def main():
    import open3d as o3d
    ap = argparse.ArgumentParser()
    ap.add_argument('model')
    ap.add_argument('--inside', nargs='*', default=[])
    ap.add_argument('--grid', type=int, default=220)
    ap.add_argument('--least', type=float, default=.02, help='share of hits from behind worth reporting')
    a = ap.parse_args()
    parts = load(a.model)
    scene, ids = o3d.t.geometry.RaycastingScene(), {}
    for k, (_, _, v, f) in enumerate(parts):
        ids[scene.add_triangles(o3d.core.Tensor(v.astype(np.float32)), o3d.core.Tensor(f.astype(np.uint32)))] = k
    every = np.vstack([p[2] for p in parts])
    lo, hi = every.min(0), every.max(0)
    mid, reach = (lo + hi) / 2, np.linalg.norm(hi - lo) / 2
    k = np.arange(200 if not a.inside else 40000) + .5
    z, t = 1 - 2 * k / len(k), np.pi * (1 + 5 ** .5) * k
    ball = np.column_stack((np.sqrt(1 - z * z) * np.cos(t), z, np.sqrt(1 - z * z) * np.sin(t)))
    bundles = []
    if a.inside:
        for text in a.inside:
            bundles.append(np.column_stack((np.tile(np.array([float(x) for x in text.split(',')]), (len(ball), 1)), ball)))
    else:
        s = np.linspace(-reach, reach, a.grid)
        gx, gy = (g.ravel() for g in np.meshgrid(s, s))
        for d in ball:
            u = np.cross(d, (0, 1, 0) if abs(d[1]) < .9 else (1, 0, 0))
            u /= np.linalg.norm(u)
            o = mid + d * reach * 1.1 + gx[:, None] * u + gy[:, None] * np.cross(d, u)
            bundles.append(np.column_stack((o, np.tile(-d, (len(o), 1)))))
    hits, back, spot = np.zeros(len(parts), int), np.zeros(len(parts), int), {}
    for rays in bundles:
        r = scene.cast_rays(o3d.core.Tensor(rays.astype(np.float32)))
        g, n, far = r['geometry_ids'].numpy(), r['primitive_normals'].numpy(), r['t_hit'].numpy()
        ok = np.isfinite(far)
        which = np.array([ids[i] for i in g[ok]], int)
        behind = np.sum(n[ok] * rays[ok, 3:], axis=1) > .02
        hits += np.bincount(which, minlength=len(parts))
        back += np.bincount(which[behind], minlength=len(parts))
        at = (rays[ok, :3] + rays[ok, 3:] * far[ok, None])[behind]
        for w in np.unique(which[behind]):
            spot.setdefault(int(w), at[which[behind] == w][0])
    order = sorted((i for i in range(len(parts)) if hits[i] and back[i] / hits[i] > a.least), key=lambda i: -back[i])
    print(f'{a.model}: {len(parts)} opaque parts, {back.sum()} of {hits.sum()} hits from behind '
          f'({100 * back.sum() / max(hits.sum(), 1):.2f} %)')
    for i in order[:40]:
        print(f'  {parts[i][0]} | {parts[i][1]}: {back[i]} of {hits[i]} from behind, e.g. at {np.round(spot[i], 3).tolist()}')


if __name__ == '__main__':
    main()
