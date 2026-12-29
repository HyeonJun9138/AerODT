"""Leaves with the outline of their kind, as small meshes: a fine one for the twig pictures, a plain one for whole trees.

A leaf lies along x from its stalk at 0 to its tip at 1, its upper side towards z. `shade` per vertex is the drawing of
the leaf (paler midrib, darker towards the edge), 1 on average.
"""
import math

import numpy as np


def blade(width, segments, fold=0.18, curl=0.16, rib=0.16, edge=-0.10, wave=0.0, waves=0):
    """A simple leaf: `width(t)` is half of its breadth. Folded along the midrib, its tip bent down."""
    t = np.linspace(0, 1, segments + 1)
    w = np.maximum(width(t), 0)
    if waves:
        w = w * (1 + wave * np.cos(t * waves * 2 * math.pi))
    z = -curl * t ** 2
    mid = np.column_stack([t, 0 * t, z])
    left = np.column_stack([t, w, z + fold * w])
    right = np.column_stack([t, -w, z + fold * w])
    pos = np.concatenate([mid, left, right])
    n, tri = segments + 1, []
    for i in range(segments):
        a, b = i, i + 1
        tri += [[a, b, n + b], [a, n + b, n + a], [a, 2 * n + a, 2 * n + b], [a, 2 * n + b, b]]
    shade = np.concatenate([np.full(n, 1 + rib), np.full(n, 1 + edge), np.full(n, 1 + edge * 0.5)])
    keep = [q for q in tri if np.linalg.norm(np.cross(pos[q[1]] - pos[q[0]], pos[q[2]] - pos[q[0]])) > 1e-7]
    return pos, np.array(keep), shade


def star(radius, count, centre=0.18, droop=0.22, fold=0.05, rib=0.14, edge=-0.08, ribs=None):
    """A lobed leaf: `radius(angle)` from its centre near the stalk, angles from -pi to pi, 0 to the tip."""
    ang = np.linspace(-math.pi, math.pi, count, endpoint=False)
    r = radius(ang)
    x, y = centre + (1 - centre) * r * np.cos(ang), (1 - centre) * r * np.sin(ang)
    ridge = 0.5 + 0.5 * np.cos(ang * 5)
    pos = np.column_stack([x, y, -droop * r ** 2 + fold * ridge * r])
    pos = np.concatenate([[[centre, 0, 0]], pos, np.column_stack([centre + (x - centre) * 0.5, y * 0.5, -droop * (0.5 * r) ** 2 + 0.6 * fold * ridge * r])])
    tri, n = [], count
    for i in range(n):
        j = (i + 1) % n
        tri += [[0, 1 + n + i, 1 + n + j], [1 + n + i, 1 + i, 1 + j], [1 + n + i, 1 + j, 1 + n + j]]
    shade = np.concatenate([[1 + rib], 1 + edge + 0 * ang, 1 + 0.4 * rib * (ridge * 2 - 1)])
    return pos, np.array(tri), shade


def web(radius, count, centre=0.18, droop=0.22):
    """The same leaf for a whole tree: one ring of points round its middle."""
    ang = np.linspace(-math.pi, math.pi, count, endpoint=False)
    r = radius(ang)
    pos = np.column_stack([centre + (1 - centre) * r * np.cos(ang), (1 - centre) * r * np.sin(ang), -droop * r ** 2])
    tri = np.array([[0, 1 + i, 1 + (i + 1) % count] for i in range(count)])
    return np.concatenate([[[centre, 0, 0]], pos]), tri, np.concatenate([[1.08], np.full(count, 0.97)])


def lobes(tips, lengths, valley, sharp):
    tips, lengths = np.radians(tips), np.array(lengths, float)

    def radius(a):
        out = np.full_like(a, 0.0)
        for t, l in zip(tips, lengths):
            d = np.abs(np.angle(np.exp(1j * (a - t))))
            out = np.maximum(out, l * np.clip(1 - d / sharp, 0, 1) ** 0.75)
        back = np.clip(1 - np.abs(np.abs(a) - math.pi) / 0.5, 0, 1)
        return np.maximum(out, valley * (1 - 0.75 * back))
    return radius


def fan(count, plain=False):
    """은행잎: a fan on a stalk, its rim wavy with one notch, ribs that run out like a hand of cards."""
    a = np.linspace(-0.98, 0.98, count)
    r = (0.93 + 0.05 * np.cos(a * 9) - 0.30 * np.exp(-(a / 0.10) ** 2)) * (1 - 0.10 * np.abs(a) ** 3)
    x, y = r * np.cos(a), r * np.sin(a)
    rim = np.column_stack([x, y, -0.10 * r ** 2 + 0.035 * np.cos(a * 11)])
    pos = np.concatenate([[[0, 0, 0]], rim])
    tri = np.array([[0, i + 1, i + 2] for i in range(count - 1)])
    return pos, tri, np.concatenate([[1.10], 0.98 + 0.05 * np.cos(np.arange(count) * 2.4)])


def ovate(peak, sharp=1.0):
    """Half breadth of a leaf broadest at `peak`, 1 there."""
    e = math.log(0.5) / math.log(peak)
    return lambda t: np.sin(math.pi * np.clip(t, 0, 1) ** e) ** sharp


def same_area(fine, plain):
    """The plain leaf as large as the fine one, so that a tree is as thick from afar as it is near."""
    def size(shape):
        p, t = shape[0][:, :2], shape[1]
        a, b = p[t[:, 1]] - p[t[:, 0]], p[t[:, 2]] - p[t[:, 0]]
        return np.abs(a[:, 0] * b[:, 1] - a[:, 1] * b[:, 0]).sum() / 2
    k = math.sqrt(size(fine) / size(plain))
    return fine, (plain[0] * np.array([k, k, 1]), plain[1], plain[2])


def shapes():
    """name: (fine, plain). Breadths are given with the leaf's length as 1."""
    v = ovate(0.40, 1.05)
    c = ovate(0.52, 0.95)
    q = ovate(0.60, 0.85)
    r = ovate(0.50, 0.75)
    plane = lobes([0, 50, -50, 100, -100], [1, 0.94, 0.94, 0.74, 0.74], 0.66, 0.74)
    maple = lobes([0, 40, -40, 82, -82, 128, -128], [1, 0.93, 0.93, 0.74, 0.74, 0.42, 0.42], 0.26, 0.30)
    return {
        'zelkova': (blade(lambda t: 0.225 * v(t), 8), blade(lambda t: 0.27 * v(t), 2)),
        'cherry': (blade(lambda t: 0.245 * c(t), 8, curl=0.28), blade(lambda t: 0.29 * c(t), 2, curl=0.24)),
        'oak': (blade(lambda t: 0.27 * q(t), 14, wave=0.10, waves=6, curl=0.20), blade(lambda t: 0.31 * q(t), 2, curl=0.2)),
        'round': (blade(lambda t: 0.30 * r(t), 6, fold=0.25), blade(lambda t: 0.36 * r(t), 2, fold=0.25)),
        'plane': same_area(star(plane, 40), web(plane, 9)),
        'maple': same_area(star(maple, 56, droop=0.3), web(lambda a: 0.72 * maple(a) + 0.16, 8, droop=0.3)),
        'ginkgo': (fan(15), fan(5)),
    }


def place(shape, base, axis, up, size, tone, breadth=1.0):
    """Many leaves of one shape. base, axis, up: n x 3; size, tone: n. Returns a mesh with colour strength `shade`."""
    pos, tri, shade = shape
    n, m = len(base), len(pos)
    axis = axis / np.maximum(np.linalg.norm(axis, axis=1, keepdims=True), 1e-9)
    side = np.cross(up, axis)
    side /= np.maximum(np.linalg.norm(side, axis=1, keepdims=True), 1e-9)
    top = np.cross(axis, side)
    s = np.asarray(size)[:, None, None]
    p = base[:, None] + s * (pos[None, :, 0:1] * axis[:, None] + breadth * pos[None, :, 1:2] * side[:, None] + pos[None, :, 2:3] * top[:, None])
    t = (tri[None] + (np.arange(n) * m)[:, None, None]).reshape(-1, 3)
    return dict(pos=p.reshape(-1, 3), shade=(shade[None] * np.asarray(tone)[:, None]).ravel(),
                centre=np.repeat(base + axis * np.asarray(size)[:, None] * 0.55, m, axis=0), tri=t)


def needles(base, axis, length, thick, tone, plain=False):
    """Needles as slim triangles turned every way. Each stands for a few: a real one is a third of a pixel."""
    k = 4 if plain else 3
    base, axis, length, thick, tone = base[::k], axis[::k], length[::k], thick * k * 0.8, tone[::k]
    n = len(base)
    axis = axis / np.maximum(np.linalg.norm(axis, axis=1, keepdims=True), 1e-9)
    ref = np.where(np.abs(axis[:, 2:3]) < 0.9, np.array([[0, 0, 1.0]]), np.array([[1.0, 0, 0]]))
    side = np.cross(axis, ref)
    side /= np.linalg.norm(side, axis=1, keepdims=True)
    turn = (np.arange(n) * 2.399)[:, None]
    side = side * np.cos(turn) + np.cross(axis, side) * np.sin(turn)
    L, w = np.asarray(length)[:, None], np.asarray(thick)[:, None] / 2 if np.ndim(thick) else thick / 2
    if plain:
        p = np.stack([base - side * w * 1.4, base + side * w * 1.4, base + axis * L], axis=1)
        shade = np.array([0.92, 0.92, 1.08])[None] * np.asarray(tone)[:, None]
        return dict(pos=p.reshape(-1, 3), shade=shade.ravel(), centre=np.repeat(base + axis * L * 0.5, 3, axis=0), tri=np.arange(3 * n).reshape(-1, 3))
    p = np.stack([base - side * w, base + side * w, base + axis * L * 0.62 + side * w * 0.9, base + axis * L * 0.62 - side * w * 0.9, base + axis * L], axis=1)
    k = np.arange(n)[:, None, None] * 5
    tri = (np.array([[0, 1, 2], [0, 2, 3], [3, 2, 4]])[None] + k).reshape(-1, 3)
    shade = np.array([0.80, 0.80, 1.04, 1.04, 1.12])[None] * np.asarray(tone)[:, None]
    return dict(pos=p.reshape(-1, 3), shade=shade.ravel(), centre=np.repeat(base + axis * L * 0.5, 5, axis=0), tri=tri)
