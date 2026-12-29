"""Turns the raw photographs of shoot.html into the pictures the page loads."""
import os
from concurrent.futures import ThreadPoolExecutor

import numpy as np
from PIL import Image
from scipy import ndimage

from .assembly import LEAF_REF, lin

EFFORT = int(os.environ.get('TREE_KIT_EFFORT', 6))         # of the picture encoder: 6 for keeps, 2 for a quick look
# How much deeper than the light field says the dark between the leaves is drawn (a power of the openness), so that a
# tree keeps its brightness where its picture takes over from the mesh. Found by measuring both (proof.mjs, `measure`).
DEPTH = {'cherry_a-bare': 2.8, 'cherry_a-blossom': 2.4, 'cherry_a-leaf': 1.92, 'ginkgo_a-bare': 4.2,
         'ginkgo_a-leaf': 1.24, 'hedge_a-leaf': 1.62, 'maple_a-bare': 3.3, 'maple_a-leaf': 1.44,
         'metasequoia_a-bare': 2.9, 'metasequoia_a-leaf': 1.1, 'oak_a-bare': 3.3, 'oak_a-leaf': 1.32,
         'plane_a-bare': 3.6, 'plane_a-leaf': 1.2, 'red_pine_a-leaf': 0.92, 'red_pine_b-leaf': 0.94,
         'shrub_a-leaf': 1.46, 'silver_grass_a-leaf': 0.8, 'zelkova_a-bare': 2.8, 'zelkova_a-leaf': 1.4}

# How much stronger the clumps of leaves and the edges of a far picture are drawn than a photograph would (see crisp).
CLUMPS, EDGES = 1.6, 1.0


def srgb(c):
    c = np.clip(c, 0, 1)
    return np.where(c <= 0.0031308, c * 12.92, 1.055 * c ** (1 / 2.4) - 0.055)


def spread_out(values, cover, solid=0.02):
    """What lies under the transparent parts: the leaves nearest to them, softer the farther away, so that smaller
    sizes get no fringe and the file stays small. values: straight, ... x h x w x n."""
    w = np.where(cover < solid, 0, np.maximum(cover, solid)).astype(np.float32)[..., None]
    pyramid = [(values.astype(np.float32) * w, w)]
    while min(pyramid[-1][1].shape[-3:-1]) > 1:
        none = [(0, 0)] * (values.ndim - 3)
        v, k = (np.pad(q, none + [(0, q.shape[-3] % 2), (0, q.shape[-2] % 2), (0, 0)]) if (q.shape[-3] | q.shape[-2]) & 1 else q for q in pyramid[-1])
        down = lambda q: q[..., 0::2, 0::2, :] + q[..., 1::2, 0::2, :] + q[..., 0::2, 1::2, :] + q[..., 1::2, 1::2, :]
        pyramid.append((down(v), down(k)))
    fill = pyramid[-1][0] / np.maximum(pyramid[-1][1], 1e-6)
    for v, k in pyramid[-2::-1]:
        up = np.repeat(np.repeat(fill, 2, -3), 2, -2)[..., :v.shape[-3], :v.shape[-2], :]
        keep = np.minimum(1, k * 4)
        fill = v / np.maximum(k, 1e-6) * keep + up * (1 - keep)
    return np.where(cover[..., None] < solid, fill, values)


def open_up(raw):
    a = raw[..., 3]
    k = 1 / np.maximum(a, 1e-4)[..., None]
    colour, normal, light = raw[..., :3] * k, raw[..., 4:7] * k, raw[..., 7] * k[..., 0]
    normal = normal / np.maximum(np.linalg.norm(normal, axis=-1, keepdims=True), 1e-6)
    return colour, a, normal, np.clip(light, 0, 1)


def half(raw):
    h, w = raw.shape[0] // 2, raw.shape[1] // 2
    return raw[:h * 2, :w * 2].reshape(h, 2, w, 2, raw.shape[2]).mean((1, 3))


def level(raw, cell):
    """One size of a sheet: 8 bit colour with coverage and normal with openness, each cell for itself."""
    high, wide = raw.shape[0] // cell, raw.shape[1] // cell
    cells = raw.reshape(high, cell, wide, cell, 8).transpose(0, 2, 1, 3, 4).reshape(-1, cell, cell, 8)
    out_c, out_n = np.zeros(cells.shape[:3] + (4,), np.uint8), np.zeros(cells.shape[:3] + (4,), np.uint8)
    out_c[..., :3], out_n[...] = LEAF_REF, (128, 128, 255, 255)

    def work(i):
        s = i[cells[i, ..., 3].max((1, 2)) > 0.004]
        if len(s):
            colour, a, normal, light = open_up(cells[s])
            c = spread_out(np.concatenate([srgb(colour), normal * 0.5 + 0.5, light[..., None]], -1), a)
            out_c[s] = np.round(np.concatenate([c[..., :3], np.minimum(a * 1.08, 1)[..., None]], -1) * 255)
            out_n[s] = np.round(c[..., 3:] * 255)
    with ThreadPoolExecutor(6) as pool:
        list(pool.map(work, np.array_split(np.arange(len(cells)), 32)))
    sheet = lambda q: q.reshape(high, wide, cell, cell, 4).transpose(0, 2, 1, 3, 4).reshape(raw.shape[:2] + (4,))
    return sheet(out_c), sheet(out_n)


def save(path, rgba, quality):
    levels = 90 if 'color' in path.name else 70           # some 180 steps of coverage and 80 of shade are plenty
    Image.fromarray(rgba, 'RGBA').save(path, quality=quality, method=EFFORT, exact=True, alpha_quality=levels)


def crisp(cells, cell):
    """Clumps of leaves a little lighter and darker against each other and firmer edges, the mean light and cover as
    before: a far picture is shown up to three times enlarged, and a smooth one looks like a sponge beside a near tree."""
    a, own = cells[..., 3], cells[..., 7] / np.maximum(cells[..., 3], 1e-4)
    soft = lambda q, size: ndimage.gaussian_filter(q, (0, size * cell / 128, size * cell / 128))
    around = soft(cells[..., 7], 3.0) / np.maximum(soft(a, 3.0), 1e-4)
    new = np.clip(own * (own / np.maximum(around, 1e-3)).clip(0.4, 2.2) ** CLUMPS, 0, 1)
    full = a.sum((1, 2), keepdims=True).clip(1e-3)
    new *= (own * a).sum((1, 2), keepdims=True) / (new * a).sum((1, 2), keepdims=True).clip(1e-3)
    firm = np.clip(a + EDGES * (a - soft(a, 1.1)), 0, 1)
    firm = np.clip(firm * full / firm.sum((1, 2), keepdims=True).clip(1e-3), 0, 1)
    out = cells * (firm / np.maximum(a, 1e-4))[..., None]
    out[..., 3], out[..., 7] = firm, np.minimum(new, 1) * firm
    return out


def even(cells):
    """Bare twigs take the light from all round: the crown of a winter tree has no bright and dark half, only its trunk and
    thick limbs have. Where a pixel is partly covered there are twigs."""
    a = cells[..., 3:4]
    n = cells[..., 4:7] / np.maximum(a, 1e-4)
    n /= np.maximum(np.linalg.norm(n, axis=-1, keepdims=True), 1e-6)
    twig = n * [0.55, 0.55, 1] + [0, 0, 0.1]
    twig /= np.linalg.norm(twig, axis=-1, keepdims=True).clip(1e-6)
    solid = np.clip((a - 0.7) / 0.28, 0, 1)
    out = cells.copy()
    out[..., 4:7] = (n * solid + twig * (1 - solid)) * a
    return out


def far_sheet(plants, rows, photographs, work, out, cell, azimuths, elevations, say):
    lines = 32
    sheet = np.zeros((lines * cell, 2 * azimuths * cell, 8), np.float32)
    ref = lin(LEAF_REF)
    for plant, looks in plants.items():
        for look in looks:
            key = plant + '-' + look
            raw = photographs(key)
            if look == 'bare':
                raw = crisp(even(raw), cell)
            elif 'grass' in plant:           # stalks stand upright and apart: no black foot as under a shrub
                a = raw[..., 3]
                raw[..., 7] = 0.4 * a + 0.6 * raw[..., 7]
                raw[..., 6] = np.maximum(raw[..., 6], 0.55 * a)
            else:
                raw = crisp(raw, cell)
            raw = np.concatenate([np.concatenate(list(raw[e * azimuths:(e + 1) * azimuths]), 1) for e in range(len(elevations))], 0)
            if look == 'leaf':           # the mean leaf is LEAF_REF exactly, whatever grew
                a = raw[..., 3]
                c = raw[..., :3] / np.maximum(a, 1e-4)[..., None]
                leaf = (a > 0.5) & (c[..., 1] > c[..., 0] * 1.02)
                mean = c[leaf].mean(0)
                gain = ref / mean
                raw[..., :3] = np.where(leaf[..., None] | (c[..., 1:2] > c[..., 0:1]), raw[..., :3] * gain, raw[..., :3])
            if key in DEPTH:
                raw[..., 7] = (raw[..., 7] / np.maximum(raw[..., 3], 1e-4)).clip(0, 1) ** DEPTH[key] * raw[..., 3]
            for e in range(len(elevations)):
                r = rows[key] + e
                x, y = azimuths * cell * (r // lines), (r % lines) * cell
                sheet[y:y + cell, x:x + azimuths * cell] = raw[e * cell:(e + 1) * cell]
    raw, size = sheet, cell
    for tail in ('', '_half'):
        c, n = level(raw, size)
        save(out / f'impostor_color{tail}.webp', c, 80)
        save(out / f'impostor_normal{tail}.webp', n, 66 if tail else 52)
        raw, size = half(raw), size // 2
    say('far pictures', {p.name: p.stat().st_size // 1024 for p in out.glob('impostor_*')}, 'KB')
