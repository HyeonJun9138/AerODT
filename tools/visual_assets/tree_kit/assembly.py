"""A whole plant: the grown wood, clothed in the sprays of its kind, with the light that reaches every part of it."""
import math

import numpy as np
from scipy import ndimage
from scipy.ndimage import gaussian_filter, map_coordinates
from scipy.spatial import cKDTree

from . import sprays as sp
from .growth import UP, merge, smooth, spline, tube, unit


def lin(c):
    c = np.asarray(c, float) / 255
    return np.where(c <= 0.04045, c / 12.92, ((c + 0.055) / 1.055) ** 2.4)


# The leaf that every tint is laid on: a middle green (sRGB), far enough from every bark that the two are told apart by
# their hue. Its mean in every picture is this colour exactly.
LEAF_REF = (98, 130, 90)
BLOSSOM = (0.73, 0.60, 0.63)            # cherry in flower, linear: nearly white, pink only in the shade
# Bark: foot of the trunk, limbs, twigs (sRGB as seen by daylight), how rough its light and dark is.
BARK = {
    'zelkova': ((126, 121, 113), (117, 112, 106), (119, 115, 111), 0.16),
    'ginkgo': ((121, 116, 107), (126, 120, 112), (131, 127, 120), 0.20),
    'plane': ((147, 141, 124), (163, 157, 143), (129, 124, 117), 0.26),
    'pine': ((101, 92, 86), (137, 106, 88), (111, 101, 92), 0.24),
    'conifer': ((100, 92, 85), (106, 97, 89), (112, 103, 95), 0.18),
    'redwood': ((122, 106, 95), (118, 104, 95), (122, 112, 105), 0.18),
    'cherry': ((95, 87, 83), (101, 93, 89), (113, 106, 103), 0.20),
    'oak': ((110, 104, 97), (110, 105, 99), (119, 114, 109), 0.22),
    'maple': ((125, 119, 111), (118, 112, 106), (121, 116, 111), 0.14),
    'twig': ((111, 104, 98), (111, 104, 98), (121, 114, 108), 0.12),
}


def clothe(tree, kind, rng):
    """Where the sprays sit: every branch end carries one, the rest spread evenly along the thin wood."""
    name = kind['spray']
    L = sp.SPRAYS[name]['length']
    needle = name in ('pine', 'korean_pine')
    bearing = kind.get('bearing', 0.030 if kind['height'] > 3 else 0.008)
    centre = np.array([0, 0, kind['base'] + 0.42 * (kind['height'] - kind['base'])])
    at, ax, tip = [], [], []
    for P, r in tree.runs:
        q, rq = spline(P, r, 0.10 if kind['height'] > 3 else 0.03)
        d = unit(np.gradient(q, axis=0))
        thin = np.flatnonzero(rq < bearing)
        if not len(thin):
            continue
        back = max(thin[0], len(q) - 1 - int(0.10 * L / 0.10))
        i = np.repeat(thin[:-1], 2)                     # one to the left and one to the right of every step
        a = np.radians(rng.uniform(*((25, 80) if needle else (34, 64)), len(i))) * np.tile([1, -1], len(i) // 2)
        aside = unit(np.cross(UP, d[i]) + 1e-6)
        h = d[i] * np.cos(a)[:, None] + aside * np.sin(a)[:, None] + UP * rng.normal(0.08, 0.16, (len(i), 1))
        at += [q[back:back + 1], q[i]]
        ax += [d[-1:], unit(h)]
        tip += [[True], np.zeros(len(i), bool)]
    at, ax, tip = np.concatenate(at), np.concatenate(ax), np.concatenate(tip)
    size = rng.uniform(0.80, 1.16, len(at)) * kind.get('spray_size', 1.0)
    mid = at + ax * (size * L * 0.5)[:, None]
    # leaves grow outwards: a spray that points back into the crown would stand in the dark
    out = unit(mid - centre)
    fine = (np.sum(ax * out, axis=1) > (-0.25 if not needle else -0.6)) & (mid[:, 2] > kind['base'] * 0.72) & (mid[:, 2] < kind['height'] + 0.35)
    fine |= tip & (mid[:, 2] > 0.1)
    fine &= np.linalg.norm(mid[:, :2], axis=1) < kind['crown'] / 2 * 1.06
    at, ax, tip, size, mid, out = at[fine], ax[fine], tip[fine], size[fine], mid[fine], out[fine]
    want = kind['sprays']
    tips = np.flatnonzero(tip)
    chosen = []
    far = np.full(len(at), 1e9)
    luck = rng.uniform(0.6, 1.35, len(at))
    for i in rng.permutation(tips)[:int(want * 0.72)]:
        chosen.append(i)
        far = np.minimum(far, np.linalg.norm(mid - mid[i], axis=1))
    while len(chosen) < min(want, len(at)):
        i = int(np.argmax(far * luck))
        chosen.append(i)
        far = np.minimum(far, np.linalg.norm(mid - mid[i], axis=1))
        far[i] = 0
    i = np.array(chosen)
    if kind['height'] > 3:              # one that stands far from all the others would seem to hang in the air
        third = cKDTree(mid[i]).query(mid[i], 4)[0][:, 3]
        i = i[third < 1.55 * np.median(third)]
    at, ax, size, out = at[i], ax[i], size[i], out[i]
    n = len(i)
    lift = {'pine': 0.10, 'korean_pine': 0.18}.get(name, 0.55)
    up = UP + out * lift + rng.normal(0, 0.16 if needle else 0.32, (n, 3))
    if needle:
        ax = unit(ax * np.array([1, 1, 0.55]))
    y = unit(np.cross(up, ax))
    z = np.cross(ax, y)
    flip = np.where(rng.uniform(size=n) < 0.5, 1.0, -1.0)
    frame = np.stack([ax, y * flip[:, None], z], axis=2) * size[:, None, None]
    return dict(at=at, frame=frame, variant=rng.integers(0, 2, n), flip=flip, size=size, tone=np.exp(rng.normal(0, 0.10, n)))


def move(mesh, placed, i):
    out = dict(mesh)
    F, p = placed['frame'][i], placed['at'][i]
    out['pos'] = mesh['pos'] @ F.T + p
    if 'centre' in mesh:
        out['centre'] = mesh['centre'] @ F.T + p
    if placed['flip'][i] < 0:
        out['tri'] = mesh['tri'][:, ::-1]
    return out


def bark_colour(name, uv, radius, z, H, rng):
    foot, limb, twig, rough = BARK[name]
    foot, limb, twig = lin(foot), lin(limb), lin(twig)
    a = smooth(0.012, 0.05, radius)[:, None]
    low = (1 - smooth(0.16, 0.42, z / H)) if name == 'pine' else smooth(0.05, 0.16, radius)
    c = twig * (1 - a) + (limb * (1 - low[:, None]) + foot * low[:, None]) * a
    # streaks along the branch and slow patches
    p = rng.uniform(0, 6.28, 6)
    u, v = uv[:, 0] * 2 * math.pi, uv[:, 1]
    n = np.sin(3 * u + p[0] + 1.3 * np.sin(v * 1.7 + p[1])) * 0.5 + np.sin(5 * u + v * 2.3 + p[2]) * 0.35 + np.sin(v * 5.1 + 2 * u + p[3]) * 0.45
    if name == 'plane':
        n = np.sign(n) * np.abs(n) ** 0.5 * 1.1
    return c * np.exp(rough * n)[:, None]


def among_leaves(colour, share):
    """Twigs between leaves are dark and take their green: pale ones would speckle the crown when it is small."""
    dark = 0.40 * lin(LEAF_REF).mean() * np.array([1.0, 1.02, 0.72])
    return colour * (1 - 0.85 * share[:, None]) + dark * 0.85 * share[:, None]


def limbs(tree, kind, look, thin=0.0, sides=((0.10, 14), (0.04, 9), (0.015, 6), (0, 4)), spacing=0.12, rng=None):
    parts = []
    for P, r in tree.runs:
        if r.max() < thin:
            continue
        q, rq = spline(P, r, spacing if kind['height'] > 3 else spacing * 0.35)
        if look != 'bare' and kind['height'] > 3:         # no dead ends beyond the leaves
            out = (rq < 0.02) & (np.linalg.norm(q[:, :2], axis=1) > kind['crown'] / 2 * 0.97)
            if out.any():
                end = max(2, int(np.argmax(out)))
                q, rq = q[:end], rq[:end]
        if P[0][2] < 0.05 and kind['height'] > 3:         # the flare of the roots
            rq = rq * (1 + 0.55 * np.exp(-q[:, 2] / 0.30))
            q = q.copy()
            q[0, 2] = -0.25
        n = next(s for low, s in sides if rq.max() >= low)
        pos, nor, uv, tri = tube(q, rq, n)
        parts.append(dict(pos=pos, uv=uv, radius=np.repeat(rq, n + 1), tri=tri))
    return merge(parts)


class Light:
    """How open each point of a crown is to the sky, and which way the crown bulges there, from the density of its leaves."""

    def __init__(self, points, weight, kind, cell=None):
        self.cell = cell or (max(0.34, kind['height'] / 36) if kind['height'] > 3 else kind['height'] / 26)
        pad = 4
        self.low = points.min(0) - pad * self.cell
        size = np.ceil((points.max(0) - self.low) / self.cell).astype(int) + pad
        idx = tuple(((points - self.low) / self.cell).astype(int).T)
        g = np.zeros(size)
        np.add.at(g, idx, weight)
        g /= self.cell ** 3                                   # square metres of leaf in a cubic metre
        self.density = gaussian_filter(g, 0.8)
        soft, wide = gaussian_filter(g, 1.5), gaussian_filter(g, 3.6)
        G1 = -np.stack(np.gradient(soft), -1)
        G2 = -np.stack(np.gradient(wide), -1)
        ax = np.stack(np.meshgrid(*[np.arange(s) for s in size], indexing='ij'), -1) * self.cell + self.low
        c = np.array([0, 0, kind['base'] + 0.36 * (kind['height'] - kind['base'])])
        ball = unit((ax - c) * np.array([1, 1, 1.05]))
        self.normal = unit(unit(G1) * 0.55 * smooth(0.02, 0.6, np.linalg.norm(G1, axis=-1) / (soft.max() * 0.25 + 1e-9))[..., None] + unit(G2) * 0.75 + ball * 0.55)
        # light from the sky above, weakened by the leaves it passes
        rays = []
        for lift, count, w in ((90, 1, 1.0), (66, 5, 0.92), (42, 8, 0.70), (18, 8, 0.36), (2, 6, 0.12)):
            for k in range(count):
                a, b = 2 * math.pi * (k + 0.3 * lift) / count, math.radians(lift)
                rays.append((np.array([math.cos(a) * math.cos(b), math.sin(a) * math.cos(b), math.sin(b)]), w))
        # only where something grows; the air around it is as open as it is a step outside
        grid = np.stack(np.nonzero(ndimage.maximum_filter(self.density, 5) > 1e-3)).astype(float)
        total, weights = np.zeros(grid.shape[1]), 0
        for d, w in rays:
            depth, live = np.zeros(grid.shape[1]), np.arange(grid.shape[1])
            for s in np.arange(0.8, 40, 1.6):
                q = grid[:, live] + d[:, None] * s
                inside = ((q > 0) & (q < np.array(size)[:, None] - 1)).all(0)
                live, q = live[inside], q[:, inside]
                if not len(live):
                    break
                depth[live] += map_coordinates(self.density, q, order=1, mode='constant') * 1.6 * self.cell
            total += w * np.exp(-0.42 * depth)
            weights += w
        free = np.ones(size)
        free[tuple(grid.astype(int))] = total / weights
        self.open = free
        # the outermost leaves count as free, the rest against them
        self.most = np.quantile(self.sample(self.open, points), 0.93)

    def free(self, p):
        return np.clip(self.sample(self.open, p) / self.most, 0, 1) ** 0.72

    def sample(self, field, p):
        q = ((p - self.low) / self.cell - 0.5).T
        if field.ndim == 3:
            return map_coordinates(field, q, order=1, mode='nearest')
        return np.stack([map_coordinates(field[..., k], q, order=1, mode='nearest') for k in range(field.shape[-1])], -1)


def plant(tree, kind, placed, look, seed=5, fine=False):
    """The whole plant as one mesh for the far pictures. Colours are linear; leaves neutral (mean LEAF_REF)."""
    rng = np.random.default_rng(seed)
    name = kind['spray']
    leafy, bare = [], []
    for v in (0, 1):
        runs, l = sp.spray(name, v)
        wood = sp.wood_mesh(runs, sides=(4, 3, 3), thicker=1.15)
        bare.append(wood)
        if look == 'leaf':
            leafy.append(sp.leaf_mesh(l, np.random.default_rng([v, 3]), fine))
        elif look == 'blossom':
            f = sp.blossom(runs, np.random.default_rng([v, 4]))
            leafy.append(sp.flowers(f, np.exp(np.random.default_rng([v, 5]).normal(0, 0.05, len(f['base']))), False))
        else:
            leafy.append(None)
    parts, woods = [], []
    for i in range(len(placed['at'])):
        v = placed['variant'][i]
        woods.append(move(bare[v], placed, i))
        if leafy[v] is not None:
            m = move(leafy[v], placed, i)
            m['shade'] = m['shade'] * placed['tone'][i]
            m['hue'] = np.full(len(m['pos']), rng.normal(0, 1) * 0.5)
            parts.append(m)
    wood = merge([limbs(tree, kind, look)] + woods)
    n = len(wood['pos'])
    H = kind['height']
    colour = bark_colour(kind['bark'], wood['uv'], wood['radius'], wood['pos'][:, 2], H, rng)
    if look == 'leaf':
        colour = among_leaves(colour, 1 - smooth(0.012, 0.040, wood['radius']))
    mesh = dict(pos=wood['pos'], colour=colour, centre=wood['pos'], leaf=np.zeros(n), radius=wood['radius'], tri=wood['tri'])
    if parts:
        L = merge(parts)
        m = len(L['pos'])
        # a leaf's own tint: some to yellow, some to blue green; the upper crown a little lighter
        each = np.concatenate([[0], np.cumsum(np.any(np.diff(L['centre'], axis=0) != 0, axis=1))])
        own = rng.normal(0, 1, each.max() + 1)[each]
        warm = 0.55 * own + L['hue']
        if look == 'leaf':
            c = lin(LEAF_REF)[None] * L['shade'][:, None] * np.stack([1 + 0.085 * warm, 1 + 0.02 * warm, 1 - 0.10 * warm], 1).clip(0.4, 1.8)
        else:
            c = np.array(BLOSSOM)[None] * L['shade'][:, None] * np.stack([1 + 0 * warm, 1 + 0.05 * warm, 1 + 0.04 * warm], 1)
        mesh = merge([mesh, dict(pos=L['pos'], colour=c, centre=L['centre'], leaf=np.ones(m), radius=np.zeros(m), tri=L['tri'])])
    return mesh


def area(mesh):
    p, t = mesh['pos'], mesh['tri']
    return 0.5 * np.linalg.norm(np.cross(p[t[:, 1]] - p[t[:, 0]], p[t[:, 2]] - p[t[:, 0]]), axis=1)


def light_of(mesh, kind):
    """The light field of a plant from its triangles; wood counts by half of its skin (a tube shades with one side)."""
    a = area(mesh)
    leaf = mesh['leaf'][mesh['tri'][:, 0]] > 0.5
    c = mesh['pos'][mesh['tri']].mean(1)
    crown = c[:, 2] > 0.03 * kind['height']
    return Light(c[crown], np.where(leaf, a, a * 0.35)[crown], kind)
