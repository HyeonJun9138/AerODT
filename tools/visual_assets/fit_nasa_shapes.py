"""Reads the outer shape of a NASA reference aircraft off its original model and writes it down as numbers.

  python tools/visual_assets/fit_nasa_shapes.py ORIGINAL.glb SPEC.json OUT.json

The hull becomes a smooth radius over a flat chart of its surface (nasa_hull.py); wings, canards and fins become
sections at a few stations of their span. SPEC names what to read:
  hull      {"node", "axis": [[x, y], ...] the line the radii are measured from, "z": side of the centre line,
             "size", "even": grid of the spline and how much it is smoothed, for a hull with quick changes}
  surfaces  {name: {"node", "span": "z" or "y", "at": [stations], "centre": z of the mirror plane}}
Only needed again if an original model changes; the aircraft are built from the JSON.
"""
import json
import math
import sys
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
from blender import nasa_hull  # noqa: E402
from glb_scene import accessor, read_glb, world_matrices  # noqa: E402


def triangles(doc, blob, name):
    world, out = world_matrices(doc), []
    for i, node in enumerate(doc['nodes']):
        if node.get('name') == name and 'mesh' in node:
            for p in doc['meshes'][node['mesh']]['primitives']:
                P = accessor(doc, blob, p['attributes']['POSITION']) @ world[i][:3, :3].T + world[i][:3, 3]
                out.append(P[accessor(doc, blob, p['indices']).reshape(-1, 3).astype(int)])
    return np.concatenate(out)


def slice_(tri, axis, at):
    d = tri[:, :, axis] - at
    d = np.where(d == 0, 1e-9, d)
    hit = (d.min(1) < 0) & (d.max(1) > 0)
    tri, d, out = tri[hit], d[hit], []
    for t, e in zip(tri, d):
        out.append([t[i] + (t[(i + 1) % 3] - t[i]) * e[i] / (e[i] - e[(i + 1) % 3]) for i in range(3) if (e[i] < 0) != (e[(i + 1) % 3] < 0)])
    return np.array(out)


def fit_hull(tri, axis, z0, size=40, even=1.2):
    x0, x1 = tri[:, :, 0].min(), tri[:, :, 0].max()
    centre, half = (x0 + x1) / 2, (x1 - x0) / 2
    line = nasa_hull.curve(axis)
    turns = np.linspace(-math.pi, math.pi, 121)[:-1]
    X, Y, R = [], [], []
    # chart points on circles t = constant are read where the skin is cut by a plane
    for t in np.cos(np.linspace(.035, math.pi - .035, 150)):
        x = centre + half * t
        s = slice_(tri, 0, x)[:, :, 1:] - (float(line(x)), z0)
        for a in turns:
            d = np.array((math.sin(a), math.cos(a)))                     # (up, right)
            n = np.array((-d[1], d[0]))
            u, v = s[:, 0] @ n, s[:, 1] @ n
            m = (u < 0) != (v < 0)
            if not m.any():
                continue
            f = u[m] / (u[m] - v[m])
            r = ((s[m, 0] + (s[m, 1] - s[m, 0]) * f[:, None]) @ d)
            if not (r > 0).any():
                continue
            r = r[r > 0].max()                                          # the outside where surfaces overlap
            w = math.sqrt(1 - t * t)
            dz, dy = w * d[1], w * d[0]
            if dz < -.35:
                continue
            X.append(t / (1 + dz)), Y.append(dy / (1 + dz)), R.append(r / w)
    X, Y, R = map(np.array, (X, Y, R))
    reach = 1.55
    low, high, h = -reach, reach, 2 * reach / (size - 3)

    def basis(q):
        u = (q - low) / h
        i = np.clip(np.floor(u).astype(int), 0, size - 4)
        f = u - i
        return i, np.stack([(1 - f) ** 3, 3 * f ** 3 - 6 * f * f + 4, -3 * f ** 3 + 3 * f * f + 3 * f + 1, f ** 3], -1) / 6
    (i, a), (j, b) = basis(X), basis(Y)
    A = np.zeros((size * size, size * size))
    rhs = np.zeros(size * size)
    for k0 in range(0, len(X), 2000):
        M = np.zeros((len(X[k0:k0 + 2000]), size * size))
        rows = np.arange(len(M))
        for p in range(4):
            for q in range(4):
                M[rows, (i[k0:k0 + 2000] + p) * size + j[k0:k0 + 2000] + q] += a[k0:k0 + 2000, p] * b[k0:k0 + 2000, q]
        A += M.T @ M
        rhs += M.T @ R[k0:k0 + 2000]
    smooth, k = np.zeros_like(A), np.arange(size * size).reshape(size, size)
    for grid in (k, k.T):                                               # second differences along both ways
        for r in range(size):
            for c in range(size - 2):
                ids, w = [grid[r, c], grid[r, c + 1], grid[r, c + 2]], np.array((1, -2, 1.))
                smooth[np.ix_(ids, ids)] += np.outer(w, w)
    coef = np.linalg.solve(A + even * smooth, rhs).reshape(size, size)
    shape = {'centre': [centre, z0], 'half': half, 'range': [low, high], 'axis': [list(p) for p in axis],
             'coefficients': np.round(coef, 5).tolist()}
    hull = nasa_hull.Hull(shape)
    P = tri.reshape(-1, 3)
    P = P[(P[:, 0] > x0 + .02) & (P[:, 0] < x1 - .02)]
    off = np.abs(hull.height(P))
    print('hull', len(X), 'samples; distance to the original: median %.4f, 95 %% %.4f, most %.4f' % (np.median(off), np.quantile(off, .95), off.max()))
    return shape


def section(tri, axis, at, count=22):
    """Leading edge, trailing edge and the two sides of one cut, over chord fractions packed to both ends."""
    s = slice_(tri, axis, at)
    side = 1 if axis == 2 else 2                                        # thickness runs along y for a wing, z for a fin
    q = s.reshape(-1, 3)
    le, te = q[np.argmax(q[:, 0])], q[np.argmin(q[:, 0])]
    u = (1 - np.cos(np.linspace(0, math.pi, count))) / 2
    top, low = [], []
    for f in np.clip(u, 4e-4, 1 - 4e-4):
        x = le[0] + (te[0] - le[0]) * f
        d = s[:, :, 0] - x
        m = (d[:, 0] < 0) != (d[:, 1] < 0)
        g = d[m, 0] / (d[m, 0] - d[m, 1])
        v = s[m, 0, side] + (s[m, 1, side] - s[m, 0, side]) * g
        top.append(v.max()), low.append(v.min())
    return {'at': at, 'le': round(float(le[0]), 5), 'te': round(float(te[0]), 5),
            'top': np.round(top, 5).tolist(), 'low': np.round(low, 5).tolist()}


def main(source, spec, out):
    doc, blob = read_glb(Path(source))
    spec = json.loads(Path(spec).read_text())
    shape = {'hull': fit_hull(triangles(doc, blob, spec['hull']['node']), spec['hull']['axis'], spec['hull']['z'],
                              spec['hull'].get('size', 40), spec['hull'].get('even', 1.2)), 'surfaces': {}}
    for name, s in spec['surfaces'].items():
        tri = triangles(doc, blob, s['node'])
        rows = [section(tri, {'y': 1, 'z': 2}[s['span']], a) for a in s['at']]
        shape['surfaces'][name] = {'span': s['span'], 'sections': rows}
        for r in rows:
            print(name, r['at'], 'x', r['te'], r['le'], 'thick %.3f' % max(a - b for a, b in zip(r['top'], r['low'])), 'mid %.3f' % ((r['top'][0] + r['low'][0]) / 2))
    Path(out).write_text(json.dumps(shape, separators=(',', ':')) + '\n', newline='\n')


if __name__ == '__main__':
    main(*sys.argv[1:4])
