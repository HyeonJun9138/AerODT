"""The leaf atlas of the near trees: every spray photographed from above, tufts of grass from the side, strips of bark."""
import math
from pathlib import Path

import numpy as np
from PIL import Image
from scipy import ndimage

from . import grasses, sprays as sp
from .assembly import BARK, BLOSSOM, LEAF_REF, among_leaves, lin
from .growth import merge, tube, unit

SIZE, GUTTER, UNIT = 2048, 6, 0.01          # pixels; metres of the photographed table for one pixel
# spray: looks, pixels for a metre
SPRITES = {
    'zelkova': (('leaf', 'bare'), 205), 'oak': (('leaf', 'bare'), 205), 'cherry': (('leaf', 'bare', 'blossom'), 200), 'maple': (('leaf', 'bare'), 225),
    'plane': (('leaf', 'bare'), 190), 'ginkgo': (('leaf', 'bare'), 215), 'metasequoia': (('leaf', 'bare'), 225), 'pine': (('leaf',), 235), 'korean_pine': (('leaf',), 225),
    'hedge': (('leaf',), 620), 'shrub': (('leaf', 'bare'), 330),
}
TUFTS = {'silver_grass_a': (0.34, 132), 'reed_a': (0.30, 118), 'grass_a': (0.55, 420)}         # share of the tuft in one card, pixels for a metre
# The middle trees have a fifth of the cards. A spray drawn twice as large would have leaves like plates: their cards show
# a whole bough, this many sprays long, with leaves of the right size.
BOUGH, BOUGH_HIGH = 2.6, 136
SLIM = {'maple': 0.68, 'plane': 0.77, 'metasequoia': 0.68, 'zelkova': 0.70, 'oak': 0.77}       # dense sprays stand apart, or the bough is a plate
STRIPS = ('zelkova', 'ginkgo', 'plane', 'pine', 'conifer', 'redwood', 'cherry', 'oak', 'maple')
STRIP_W, STRIP_H = 96, 512


def spray_mesh(name, look, variant):
    """A spray with its true leaves, in its own frame: x along it, z its upper side."""
    runs, l = sp.spray(name, variant)
    wood = sp.wood_mesh(runs, sides=(6, 5, 4), thicker=1.0 if look != 'bare' else 1.5)
    rng = np.random.default_rng([variant, 31])
    bark = next(k['bark'] for k in __import__('tree_kit.species', fromlist=['KINDS']).KINDS.values() if k['spray'] == name)
    twig = lin(BARK[bark][2])
    n = len(wood['pos'])
    colour = twig * np.exp(0.10 * np.sin(wood['uv'][:, 1] * 40 + wood['uv'][:, 0] * 6))[:, None]
    if look == 'leaf':
        colour = among_leaves(colour, np.full(n, 0.95 if 'pine' in name else 0.70))
    parts = [dict(pos=wood['pos'], colour=colour, leaf=np.zeros(n), tri=wood['tri'])]
    if look == 'leaf':
        m = sp.leaf_mesh(l, np.random.default_rng([variant, 3]), True)
        each = len(m['pos']) // len(l['base']) if l['shape'] != 'feather' else 1
        own = np.repeat(rng.normal(0, 1, len(m['pos']) // each + 1), each)[:len(m['pos'])]
        c = lin(LEAF_REF)[None] * m['shade'][:, None] * np.stack([1 + 0.10 * own, 1 + 0.02 * own, 1 - 0.12 * own], 1).clip(0.4, 1.8)
        parts.append(dict(pos=m['pos'], colour=c, leaf=np.ones(len(c)), tri=m['tri']))
    elif look == 'blossom':
        f = sp.blossom(runs, np.random.default_rng([variant, 4]))
        m = sp.flowers(f, np.exp(np.random.default_rng([variant, 5]).normal(0, 0.05, len(f['base']))), True)
        c = np.array(BLOSSOM)[None] * m['shade'][:, None]
        c[:, 1:] *= np.where(m['shade'] < 0.8, 0.72, 1.0)[:, None]
        parts.append(dict(pos=m['pos'], colour=c, leaf=np.ones(len(c)), tri=m['tri']))
    return merge(parts)


def bough_mesh(name, look):
    """A branch that bears sprays to both sides and one at its end, in the frame of a spray."""
    L, rng = sp.SPRAYS[name]['length'], np.random.default_rng([len(name), 77])
    two = [spray_mesh(name, look, v) for v in (0, 1)]
    reach = (BOUGH - 1) * L                                       # the sprays grow from this much of the branch
    places = [(reach, 0.0, 1.0)]
    for j, t in enumerate(np.linspace(0.02, 0.90, 7 if name in SLIM else 10)):
        places.append((t * reach, (1 if j % 2 else -1) * math.radians(64 - 26 * t + rng.normal(0, 6)), (1.05 - 0.30 * t) * math.exp(rng.normal(0, 0.12))))
    parts = []
    for i, (x, turn, size) in enumerate(places):
        pitch, roll = rng.normal(0.06, 0.14), rng.normal(0, 0.42)
        ax = np.array([math.cos(turn) * math.cos(pitch), math.sin(turn) * math.cos(pitch), math.sin(pitch)])
        side = unit(np.cross([0, 0, 1.0], ax))
        up = np.cross(ax, side)
        side, up = side * math.cos(roll) + up * math.sin(roll), up * math.cos(roll) - side * math.sin(roll)
        m = two[i % 2]
        parts.append(dict(m, pos=m['pos'] * [1, SLIM.get(name, 1), 1] @ np.stack([ax, side, up]) * size + np.array([x, 0, rng.normal(0, 0.05) * L]),
                          colour=m['colour'] * math.exp(rng.normal(0, 0.07))))
    s = np.linspace(0, 1, 6)
    pos, _, _, tri = tube(np.column_stack([s * reach * 1.05, 0.02 * L * np.sin(3 * s), 0 * s]), np.linspace(0.016, 0.007, 6), 5)
    wood = parts[0]['colour'][parts[0]['leaf'] < 0.5].mean(0)
    parts.append(dict(pos=pos, colour=np.tile(wood, (len(pos), 1)), leaf=np.zeros(len(pos)), tri=tri))
    return merge([{k: p[k] for k in ('pos', 'colour', 'leaf', 'tri')} for p in parts])


def tuft_mesh(name, seed):
    """A thin slice of a tuft seen from the side: x across, y up, z towards the eye."""
    share = TUFTS[name][0]
    m = grasses.tuft(name, seed=seed + 5, share=share)
    p = m['pos'][:, [0, 2, 1]] * np.array([1, 1, -1])
    c = lin(LEAF_REF)[None] * m['shade'][:, None]
    c = grasses.plumed(c, m)
    return dict(pos=p, colour=c, leaf=np.ones(len(p)), tri=m['tri'])


def layout():
    """Every sprite with its place on the sheet: tall ones first, in shelves."""
    items = []
    for name, (looks, density) in SPRITES.items():
        for look in looks:
            for v in (0, 1):
                items.append(dict(key=f'{name}-{look}-{v}', name=name, look=look, variant=v, density=density, mesh=spray_mesh(name, look, v)))
        if name not in ('hedge', 'shrub'):
            for look in (k for k in looks if k != 'bare'):
                items.append(dict(key=f'{name}-{look}-bough', name=name, look=look, variant=0, bough=True, mesh=bough_mesh(name, look)))
    for name, (share, density) in TUFTS.items():
        for v in (0, 1):
            items.append(dict(key=f'{name}-leaf-{v}', name=name, look='leaf', variant=v, density=density, mesh=tuft_mesh(name, v)))
    for it in items:
        p = it['mesh']['pos']
        lo, hi = np.percentile(p[:, :2], 0.05, axis=0), np.percentile(p[:, :2], 99.95, axis=0)
        if it['name'] in TUFTS:
            lo[1] = 0
        if it.get('bough'):
            it['density'] = BOUGH_HIGH / (hi[1] - lo[1])
        it['box'] = [float(lo[0]), float(hi[0]), float(lo[1]), float(hi[1])]
        it['w'], it['h'] = (int(math.ceil((hi[k] - lo[k]) * it['density'])) for k in (0, 1))
    strips_wide = len(STRIPS) * (STRIP_W + GUTTER)
    shelves = [[SIZE - STRIP_H - GUTTER, STRIP_H, strips_wide + GUTTER]]          # y, height, x used so far (the strips stand at the foot)
    y = GUTTER
    for it in sorted(items, key=lambda q: -q['h']):
        for s in shelves:
            if it['h'] <= s[1] and s[2] + it['w'] + GUTTER <= SIZE:
                it['x'], it['y'] = s[2], s[0]
                s[2] += it['w'] + GUTTER
                break
        else:
            if y + it['h'] > SIZE - STRIP_H - 2 * GUTTER:
                raise SystemExit('the leaf atlas is full at ' + it['key'])
            shelves.append([y, it['h'], GUTTER + it['w'] + GUTTER])
            it['x'], it['y'] = GUTTER, y
            y += it['h'] + GUTTER
    strips = {name: (GUTTER + i * (STRIP_W + GUTTER), SIZE - STRIP_H - GUTTER, STRIP_W, STRIP_H) for i, name in enumerate(STRIPS)}
    return items, strips, y


def table(items):
    """All sprites laid out as one mesh to be photographed at once."""
    parts = []
    for it in items:
        m, d = it['mesh'], it['density'] * UNIT
        x0, x1, y0, y1 = it['box']
        p = m['pos'] * d
        p = p + np.array([it['x'] * UNIT - x0 * d - SIZE * UNIT / 2, SIZE * UNIT / 2 - it['y'] * UNIT - y1 * d, 0])
        n = len(p)
        parts.append(dict(pos=p, colour=m['colour'], bulge=np.tile([0.0, 0, 1], (n, 1)), share=np.where(m['leaf'] > 0.5, 0.10, 0.05), open=np.ones(n), tri=m['tri']))
    return merge(parts)


# ---------------------------------------------------------------- bark

def noise(shape, stretch, rng, power=1.7):
    """Smooth noise that repeats, drawn out along the trunk by `stretch`."""
    f = np.hypot(np.fft.fftfreq(shape[0])[:, None] * stretch * shape[0] / 64, np.fft.fftfreq(shape[1])[None] * shape[1] / 64 * 1.0)
    f[0, 0] = 1
    n = np.fft.ifft2(np.fft.fft2(rng.normal(size=shape)) / np.maximum(f, 0.05) ** power).real
    return (n - n.mean()) / n.std()


def bark_strip(name, photo):
    """Colour (linear) and form of a strip of bark, 2 m tall: the grain of the photograph under the marks of the kind."""
    rng = np.random.default_rng(sum(map(ord, name)))
    h, w = STRIP_H, STRIP_W
    foot, limb, twig, rough = BARK[name]
    y0, x0 = rng.integers(0, photo.shape[0] - 520), rng.integers(0, photo.shape[1] - 400)
    grain = photo[y0:y0 + 512, x0:x0 + 384].reshape(512, 96, 4).mean(2)
    grain = (grain - ndimage.gaussian_filter(grain, 24)) / 0.12
    fine, broad = noise((h, w), 5.0, rng), noise((h, w), 1.6, rng, 2.3)
    furrow = np.clip(np.abs(noise((h, w), 7.0, rng, 1.9)) / 0.5, 0, 1)
    t = np.linspace(1, 0, h)[:, None]                           # 1 at the top of the strip
    c = lin(foot)[None, None] * np.ones((h, w, 1))
    height = 0.35 * grain + 0.4 * fine
    if name in ('oak', 'ginkgo', 'redwood', 'conifer'):         # long furrows between ridges
        c = c * (0.50 + 0.62 * furrow ** 0.6)[..., None] * np.exp(0.14 * grain + 0.10 * broad)[..., None]
        height = furrow ** 0.6 * 2.2 + 0.3 * grain
    elif name == 'pine':                                         # red plates with dark cracks, darker towards the ground
        cell = np.minimum(np.abs(noise((h, w), 2.2, rng, 1.6)), np.abs(noise((h, w), 3.0, rng, 1.6)))
        crack = np.clip(cell / 0.22, 0, 1) ** 0.7
        red = 1.06 * lin(limb)[None, None] * smoothish(t, 0.20, 0.62)[..., None] + lin(foot)[None, None] * (1 - smoothish(t, 0.20, 0.62))[..., None]
        c = red * (0.42 + 0.70 * crack)[..., None] * np.exp(0.12 * grain + 0.10 * broad)[..., None]
        height = crack * 2.4 + 0.3 * grain
    elif name == 'plane':                                        # scales fall off and leave cream and olive patches
        a, b = noise((h, w), 1.5, rng, 2.0), noise((h, w), 1.5, rng, 2.0)
        cream, olive, grey = lin((186, 174, 146)), lin((156, 144, 117)), lin((138, 125, 106))
        ka, kb = np.clip((a - 0.15) * 3 + 0.5, 0, 1)[..., None], np.clip((b - 0.55) * 3 + 0.5, 0, 1)[..., None]
        c = (olive * (1 - ka) + cream * ka) * (1 - kb) + grey * kb
        c = c * np.exp(0.07 * grain)[..., None]
        height = 0.5 * np.clip(a * 3, -1, 1) + 0.15 * grain
    elif name == 'cherry':                                       # bands of pores that run round the trunk
        band = np.clip(noise((h, w), 0.16, rng, 1.5) - 0.7, 0, 1.2)
        c = c * np.exp(0.15 * grain + 0.10 * broad)[..., None] + lin((150, 122, 100))[None, None] * (0.55 * band)[..., None]
        height = band * 1.4 + 0.3 * grain
    else:                                                        # smooth grey bark with flecks
        fleck = np.clip(noise((h, w), 0.5, rng, 1.2) - 1.3, 0, 1)
        c = c * np.exp(0.13 * grain + 0.11 * broad)[..., None] * (1 + 0.35 * fleck[..., None])
        height = 0.35 * grain + 0.6 * fleck
    gy, gx = np.gradient(ndimage.gaussian_filter(height, 0.7))
    normal = unit(np.stack([-gx * 0.55, gy * 0.55, np.ones_like(gx)], -1))
    dark = np.clip(1 + 0.22 * (ndimage.gaussian_filter(height, 0.8) - ndimage.gaussian_filter(height, 5)), 0.45, 1)
    return c, normal, dark


def smoothish(t, a, b):
    s = np.clip((t - a) / (b - a), 0, 1)
    return s * s * (3 - 2 * s)


def finish(raw, items, strips, photo_path, pictures, out):
    """Puts the photographs and the strips together: colour with coverage, normals with small shade."""
    photo = np.asarray(Image.open(photo_path).convert('L')).astype(float) / 255
    colour, a, normal, light = pictures.open_up(raw)
    ref = lin(LEAF_REF)
    C, N = np.zeros((SIZE, SIZE, 4), np.float32), np.zeros((SIZE, SIZE, 4), np.float32)
    C[..., :3] = pictures.srgb(ref)
    N[..., :] = (0.5, 0.5, 1, 1)
    for it in items:
        s = np.s_[it['y']:it['y'] + it['h'], it['x']:it['x'] + it['w']]
        g = np.s_[max(0, it['y'] - GUTTER // 2):it['y'] + it['h'] + GUTTER // 2, max(0, it['x'] - GUTTER // 2):it['x'] + it['w'] + GUTTER // 2]
        c = colour[g]
        if it['look'] == 'leaf':
            leaf = (a[g] > 0.6) & (c[..., 1] > c[..., 0] * 1.02)
            c = np.where((c[..., 1:2] > c[..., 0:1]), c * (ref / c[leaf].mean(0)), c)
        q = pictures.spread_out(np.concatenate([pictures.srgb(c), normal[g] * 0.5 + 0.5, light[g][..., None]], -1), a[g], 0.05)
        C[g][..., :3], N[g] = q[..., :3], q[..., 3:]
        C[g][..., 3] = a[g]
        it['cover'] = a[s].copy()
    for name, (x, y, w, h) in strips.items():
        c, n, d = bark_strip(name, photo)
        s = np.s_[y:y + h, x:x + w]
        C[s] = np.concatenate([pictures.srgb(c), np.ones((h, w, 1))], -1)
        N[s] = np.concatenate([n * 0.5 + 0.5, d[..., None]], -1)
        # carry the edges over into the gutter
        for k in range(1, GUTTER // 2 + 1):
            C[y:y + h, x - k], C[y:y + h, x + w - 1 + k] = C[y:y + h, x], C[y:y + h, x + w - 1]
            N[y:y + h, x - k], N[y:y + h, x + w - 1 + k] = N[y:y + h, x], N[y:y + h, x + w - 1]
    # a leaf edge is sharp at this size: near trees are tested or blended at one half
    e = np.clip((C[..., 3] - 0.5) * 1.35 + 0.5, 0, 1)
    C[..., 3] = np.where(C[..., 3] > 0.02, e, 0)
    for tail, k in (('', 1), ('_half', 2)):
        c, n = C, N
        if k > 1:
            w = C[..., 3:] + 1e-3
            box = lambda q: q.reshape(SIZE // k, k, SIZE // k, k, q.shape[-1]).mean((1, 3))
            c = np.concatenate([box(C[..., :3] * w) / box(w), box(C[..., 3:])], -1)
            n = np.concatenate([box(N[..., :3] * w) / box(w), box(N[..., 3:] * w) / box(w)], -1)
        pictures.save(out / f'foliage_color{tail}.webp', np.round(np.clip(c, 0, 1) * 255).astype(np.uint8), 84)
        pictures.save(out / f'foliage_normal{tail}.webp', np.round(np.clip(n, 0, 1) * 255).astype(np.uint8), 72)
