"""Tiling surface maps for the KP-2A cabin, drawn at the size the real material has.

The cabin's first maps were white noise on a 256-pixel tile stretched over whatever UVs a part had, so leather,
carpet and plastic all answered the light the same way and none of them read as a material. Each map here is
drawn from the structure of its material (hide pebbles and creases, perforation rows, cut-pile tufts, a woven
cloth, moulded grain, brushed streaks, belt ribs) on a tile whose side is given in millimetres. The cabin finish
(kp2a_interior_finish.py) lays that tile on the surface at that size.

Every map tiles: noise is shaped in the frequency domain and cells are laid on a wrapped grid. Each kind returns
three pictures of SIZE x SIZE:
  base    a near-white multiplier for the material's colour (creases, holes and the gaps between tufts are
          darker: the display has no ambient-occlusion input, so the cavities are in the colour);
  normal  tangent-space, +Z out;
  orm     glTF occlusion / roughness / metallic.
Illustrative finishes, not a supplier's specification.
"""
from __future__ import annotations

import io
import math

import numpy as np
from PIL import Image

SIZE = 512
ROUGHNESS_MEAN = 0.90
# Tile side in millimetres for every kind; the finish uses it to scale UVs.
TILE_MM = {'leather': 96.0, 'perforated': 80.0, 'suede': 120.0, 'cloth': 48.0, 'carpet': 190.0, 'grain': 70.0,
           'brushed': 110.0, 'webbing': 47.0}


def _grid():
    y, x = (np.mgrid[:SIZE, :SIZE] + 0.5) / SIZE
    return x, y


def band_noise(rng, low, high, stretch=(1.0, 1.0)):
    """Tiling noise with features between `low` and `high` cycles per tile (unit variance). `stretch` > 1 on an
    axis draws the features out along it."""
    f = np.fft.fftfreq(SIZE) * SIZE
    fx, fy = np.meshgrid(f, f)
    r = np.hypot(fx * stretch[0], fy * stretch[1])
    centre, width = math.log(math.sqrt(low * high)), 0.5 * math.log(high / low)
    weight = np.exp(-0.5 * ((np.log(np.maximum(r, 1e-6)) - centre) / width) ** 2)
    weight[0, 0] = 0.0
    spectrum = rng.normal(size=(SIZE, SIZE)) + 1j * rng.normal(size=(SIZE, SIZE))
    field = np.fft.ifft2(spectrum * weight).real
    return field / field.std()


def cells(rng, count, jitter=0.85):
    """A wrapped jittered grid of `count` x `count` cells: distance to the nearest centre and to the second
    nearest (in cell widths), and a random number per nearest cell."""
    px = (np.arange(count)[None, :] + 0.5 + jitter * (rng.random((count, count)) - 0.5)) / count
    py = (np.arange(count)[:, None] + 0.5 + jitter * (rng.random((count, count)) - 0.5)) / count
    value = rng.random((count, count))
    x, y = _grid()
    cx, cy = np.floor(x * count).astype(int), np.floor(y * count).astype(int)
    first = np.full(x.shape, np.inf)
    second = np.full(x.shape, np.inf)
    chosen = np.zeros(x.shape)
    for dy in (-1, 0, 1):
        for dx in (-1, 0, 1):
            ix, iy = cx + dx, cy + dy
            wx, wy = ix % count, iy % count
            qx = px[wy, wx] + (ix - wx) / count
            qy = py[wy, wx] + (iy - wy) / count
            d = np.hypot(x - qx, y - qy) * count
            nearer = d < first
            second = np.where(nearer, first, np.minimum(second, d))
            chosen = np.where(nearer, value[wy, wx], chosen)
            first = np.where(nearer, d, first)
    return first, second, chosen


def smooth(edge0, edge1, x):
    t = np.clip((x - edge0) / (edge1 - edge0), 0.0, 1.0)
    return t * t * (3.0 - 2.0 * t)


def normal_from(height, strength):
    """Tangent-space normal of a wrapped height field; `strength` is the slope a unit step between texels gives."""
    dx = (np.roll(height, -1, 1) - np.roll(height, 1, 1)) * 0.5 * strength
    dy = (np.roll(height, -1, 0) - np.roll(height, 1, 0)) * 0.5 * strength
    n = np.stack([-dx, dy, np.ones_like(dx)], axis=2)      # image rows run down: +V is up in tangent space
    return n / np.linalg.norm(n, axis=2, keepdims=True)


def pack(base, normal, roughness, metallic=0.0, occlusion=None):
    base = np.asarray(base, float)
    if base.ndim == 2:
        base = np.repeat(base[:, :, None], 3, axis=2)
    # The display multiplies a map's roughness by the material's factor, which cannot exceed 1: every map is
    # written around ROUGHNESS_MEAN and the material brings it down to what the finish needs.
    roughness = np.clip(roughness / roughness.mean() * ROUGHNESS_MEAN, 0.0, 1.0)
    orm = np.stack([np.ones_like(roughness) if occlusion is None else occlusion, roughness,
                    np.full_like(roughness, metallic)], axis=2)
    quantise = lambda a: np.uint8(np.clip(np.rint(a * 255.0), 0, 255))
    return quantise(base), quantise(normal * 0.5 + 0.5), quantise(orm)


def leather(seed=11, count=64):
    """Corrected-grain hide: flat-topped pebbles about 1.5 mm across, parted by creases, with a few pores."""
    rng = np.random.default_rng(seed)
    first, second, chosen = cells(rng, count)
    crease = smooth(0.0, 0.34, second - first)                        # 0 in the crease, 1 on the pebble
    dome = 1.0 - 0.35 * np.clip(first, 0, 1) ** 2
    lay = band_noise(rng, 3, 9)                                       # the hide is not flat over centimetres
    fine = band_noise(rng, 90, 200)
    height = crease * dome * (0.82 + 0.18 * chosen) + 0.05 * fine + 0.10 * lay
    pores = (chosen > 0.93) * np.exp(-(first / 0.16) ** 2)
    height -= 0.5 * pores
    base = 0.90 + 0.10 * crease - 0.10 * pores + 0.022 * lay
    rough = 0.50 + 0.20 * (1.0 - crease) + 0.035 * lay + 0.03 * fine
    return pack(base, normal_from(height, 2.6), rough, occlusion=0.7 + 0.3 * crease)


def perforated(seed=12, columns=16, rows=18):
    """The same hide, finer, punched in staggered rows: 1.2 mm holes on a 5 mm pitch."""
    rng = np.random.default_rng(seed)
    first, second, chosen = cells(rng, 80)
    crease = smooth(0.0, 0.36, second - first)
    lay = band_noise(rng, 3, 9)
    height = crease * (0.86 + 0.14 * chosen) * 0.55 + 0.06 * lay
    x, y = _grid()
    row = np.floor(y * rows)
    u = (x * columns + 0.5 * (row % 2)) % 1.0 - 0.5
    v = (y * rows) % 1.0 - 0.5
    r = np.hypot(u / columns, v / rows) * columns                     # in pitches
    hole = 1.0 - smooth(0.105, 0.150, r)                              # 1 inside the hole
    dimple = np.exp(-(r / 0.26) ** 2)                                 # the punch pulls the hide in around it
    height = height * (1.0 - hole) - 1.4 * hole - 0.35 * dimple
    base = (0.91 + 0.09 * crease + 0.02 * lay) * (1.0 - 0.80 * hole) * (1.0 - 0.10 * dimple)
    rough = np.clip(0.58 + 0.16 * (1.0 - crease) + 0.03 * lay + 0.4 * hole, 0, 1)
    return pack(base, normal_from(height, 2.2), rough, occlusion=1.0 - 0.8 * hole)


def suede(seed=13):
    """Microfibre suede: short fibres with no order, and the broad darker and lighter strokes its nap keeps."""
    rng = np.random.default_rng(seed)
    fibre = band_noise(rng, 110, 240)
    stroke = band_noise(rng, 2, 6, stretch=(0.45, 1.0))
    mottling = band_noise(rng, 14, 40)
    height = fibre + 0.25 * mottling
    base = 0.93 + 0.045 * stroke + 0.02 * mottling + 0.012 * fibre
    rough = np.clip(0.93 + 0.03 * stroke + 0.02 * fibre, 0, 1)
    return pack(base, normal_from(height, 0.55), rough)


def cloth(seed=14, threads=64):
    """A plain-weave panel cloth, 0.75 mm threads: warp and weft pass over one another in turn."""
    rng = np.random.default_rng(seed)
    x, y = _grid()
    u, v = x * threads, y * threads
    over = ((np.floor(u) + np.floor(v)) % 2).astype(bool)             # where the warp is on top
    warp = np.sin(np.pi * (u % 1.0)) ** 0.8 * (0.55 + 0.45 * np.sin(np.pi * (v % 1.0)))
    weft = np.sin(np.pi * (v % 1.0)) ** 0.8 * (0.55 + 0.45 * np.sin(np.pi * (u % 1.0)))
    yarn = band_noise(rng, 20, 60, stretch=(1.0, 5.0)) * over + band_noise(rng, 20, 60, stretch=(5.0, 1.0)) * ~over
    slub = band_noise(rng, 4, 12)
    height = np.where(over, warp, weft) + 0.10 * yarn + 0.05 * band_noise(rng, 120, 250)
    base = 0.86 + 0.12 * np.where(over, warp, weft) + 0.025 * yarn + 0.015 * slub
    rough = np.clip(0.90 + 0.04 * yarn + 0.02 * slub, 0, 1)
    return pack(base, normal_from(height, 1.5), rough, occlusion=0.75 + 0.25 * np.where(over, warp, weft))


def carpet(seed=15, count=76):
    """Dense cut pile: 2.5 mm tufts, each a little lighter or darker than its neighbours, leaning in drifts."""
    rng = np.random.default_rng(seed)
    first, second, chosen = cells(rng, count, jitter=0.95)
    tuft = np.clip(1.0 - (first / 0.62) ** 2, 0.0, 1.0)
    lean = band_noise(rng, 2, 5)
    fibre = band_noise(rng, 100, 220)
    height = tuft * (0.75 + 0.25 * chosen) + 0.12 * fibre + 0.04 * lean
    shade = 0.62 + 0.30 * tuft + 0.16 * (chosen - 0.5) + 0.012 * lean + 0.03 * fibre
    fleck = (chosen > 0.90)[:, :, None] * np.array([0.10, 0.09, 0.07])[None, None]   # a lighter yarn in ten
    base = np.clip(np.repeat(shade[:, :, None], 3, axis=2) + fleck * tuft[:, :, None], 0, 1)
    rough = np.clip(0.97 + 0.02 * fibre, 0, 1)
    return pack(base, normal_from(height, 3.2), rough, occlusion=0.55 + 0.45 * tuft)


def grain(seed=16):
    """Moulded soft-touch trim: a fine stipple, half a millimetre across."""
    rng = np.random.default_rng(seed)
    stipple = band_noise(rng, 70, 130)
    bump = np.tanh(1.4 * stipple)
    lay = band_noise(rng, 3, 8)
    base = 0.955 + 0.03 * bump + 0.012 * lay
    rough = np.clip(0.64 - 0.05 * bump + 0.025 * lay, 0, 1)
    return pack(base, normal_from(bump, 0.9), rough)


def brushed(seed=17):
    """Brushed aluminium: fine streaks along U, a few longer scratches."""
    rng = np.random.default_rng(seed)
    streak = band_noise(rng, 60, 220, stretch=(70.0, 1.0))
    long = band_noise(rng, 12, 40, stretch=(40.0, 1.0))
    height = streak + 0.6 * long
    base = 0.965 + 0.02 * streak + 0.012 * long
    rough = np.clip(0.34 + 0.05 * streak + 0.03 * long, 0, 1)
    return pack(base, normal_from(height, 0.5), rough, metallic=1.0)


def webbing(seed=18, ribs=28):
    """Seat-belt webbing across its 47 mm width: a 2/2 herringbone of ribs turning every few millimetres."""
    rng = np.random.default_rng(seed)
    x, y = _grid()
    bands = 8
    zig = np.abs(((y * bands) % 2.0) - 1.0)                           # 0..1..0 across each pair of bands
    phase = x * ribs + zig * ribs / bands * 0.75
    rib = 0.5 + 0.5 * np.sin(2 * np.pi * phase)
    yarn = band_noise(rng, 60, 160, stretch=(1.0, 0.3))
    height = rib ** 0.8 + 0.12 * yarn
    edge = smooth(0.0, 0.04, np.minimum(y, 1.0 - y))                  # selvedge
    base = (0.80 + 0.18 * rib + 0.02 * yarn) * (0.9 + 0.1 * edge)
    rough = np.clip(0.80 + 0.06 * (1.0 - rib) + 0.03 * yarn, 0, 1)
    return pack(base, normal_from(height, 1.8), rough, occlusion=0.7 + 0.3 * rib)


KINDS = {'leather': leather, 'perforated': perforated, 'suede': suede, 'cloth': cloth, 'carpet': carpet,
         'grain': grain, 'brushed': brushed, 'webbing': webbing}


def jpeg(pixels, quality):
    stream = io.BytesIO()
    Image.fromarray(np.ascontiguousarray(pixels)).save(stream, format='JPEG', quality=quality, subsampling=0)
    return stream.getvalue()


_drawn = {}


def drawn(kind):
    if kind not in _drawn:
        _drawn[kind] = KINDS[kind]()
    return _drawn[kind]


def encoded(kind):
    """The three maps of one kind as JPEG bytes: (base, normal, orm). Full chroma, so a normal keeps its slope."""
    base, normal, orm = drawn(kind)
    return jpeg(base, 85), jpeg(normal, 87), jpeg(orm, 84)


def base_mean(kind):
    """Mean of a kind's base map as a linear multiplier: what the map does to the material's colour overall."""
    return float(((drawn(kind)[0] / 255.0) ** 2.2).mean())
