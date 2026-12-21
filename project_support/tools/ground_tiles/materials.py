"""Materials of the ground tiles: colour fields of true east and north metres, so neighbouring tiles join without a
seam and every zoom level shows the same ground. Drawn for the finest level (z21, about 6 cm a pixel): what a drone
camera sees of a real surface at 2 to 50 m, not what a texture artist would paint.

Where a photograph of the surface exists in the repository (CC0, see urban_photography/attribution.md) its luminance
gives the grain: asphalt aggregate (Poly Haven Asphalt 04), lawn (Leafy Grass), soil and mulch (Forest Floor). Each is
laid twice at two scales and angles so that it never repeats in sight. The rest is drawn by rule: the joints and laying
pattern of slabs and pavers, the tone of every stone, carved circles, irregular palace flags, kerbs, tactile blocks,
cast iron, worn paint.

The colours are the real ones of the place (calibrate_colors.py read them from the photograph: the national imagery
over Seoul has a green cast, so they are taken two thirds of the way to the neutral grey of the same brightness; the
greens keep theirs).
"""
from pathlib import Path

import numpy as np
from PIL import Image

PALETTE = {
    # asphalt by age: a road resurfaced last year is near black, one ten years old the grey of its stone
    "asphalt_new": (68, 70, 72), "asphalt_old": (114, 115, 112), "asphalt": (90, 92, 92), "parking": (104, 106, 103),
    "sealant": (34, 35, 37),
    "sidewalk": (142, 142, 136), "block": (136, 134, 128), "plaza": (163, 160, 152), "pedestrian": (152, 150, 142),
    "path": (140, 139, 131), "concrete": (142, 141, 135), "lot": (134, 133, 127), "building": (104, 104, 100),
    "curb": (176, 173, 166), "gutter": (112, 112, 108),
    "grass": (96, 116, 76), "planting": (62, 90, 56), "wood": (50, 76, 54), "mulch": (82, 76, 66), "soil": (96, 84, 68),
    "masato": (194, 184, 160), "woldae": (205, 193, 167), "palace_stone": (170, 166, 156), "sand": (184, 174, 147),
    "rock": (138, 134, 126), "construction": (150, 128, 100),
    "water": (44, 66, 64), "pitch_grass": (88, 122, 70), "pitch_hard": (150, 92, 80), "playground": (120, 150, 110),
    "white": (230, 230, 224), "yellow": (226, 176, 44), "blue": (40, 90, 176), "tactile": (212, 170, 58),
    "iron": (82, 78, 72), "manhole": (74, 73, 70),
}

ASSETS = Path(__file__).resolve().parents[3] / "digital_twin/model_library/visual_assets/environment/urban_photography"
# Photograph textures: (file, channel, metres the whole photograph covers, texels kept across it)
TEXTURES = {"asphalt": ("road_detail.webp", 0, 7.0, 200), "grass": ("ground_grain.webp", 1, 3.6, 120),
            "soil": ("soil_detail.webp", 0, 3.2, 110)}
_TEX = {}


# ----------------------------------------------------------------------------------------------------- noise
def _hash(ix, iy, seed):
    h = (ix.astype(np.uint32) * np.uint32(374761393)) ^ (iy.astype(np.uint32) * np.uint32(668265263)) ^ np.uint32(seed * 1442695041 & 0xFFFFFFFF)
    h = (h ^ (h >> np.uint32(13))) * np.uint32(1274126177)
    h = h ^ (h >> np.uint32(16))
    return h.astype(np.float64) / 4294967296.0


def hash2(a, b, seed=0):
    """A random number in [0, 1) for every pair of integers (arrays or numbers)."""
    return _hash(np.asarray(a, dtype=np.int64), np.asarray(b, dtype=np.int64), seed)


def cell_random(e, n, cell, seed=0):
    """One random value per square cell of `cell` metres."""
    return _hash(np.floor(e / cell).astype(np.int64), np.floor(n / cell).astype(np.int64), seed)


def value_noise(e, n, cell, seed=0):
    x, y = e / cell, n / cell
    ix, iy = np.floor(x).astype(np.int64), np.floor(y).astype(np.int64)
    fx, fy = x - ix, y - iy
    fx, fy = fx * fx * (3 - 2 * fx), fy * fy * (3 - 2 * fy)
    a, b = _hash(ix, iy, seed), _hash(ix + 1, iy, seed)
    c, d = _hash(ix, iy + 1, seed), _hash(ix + 1, iy + 1, seed)
    return (a * (1 - fx) + b * fx) * (1 - fy) + (c * (1 - fx) + d * fx) * fy


def fbm(e, n, cell, octaves=3, seed=0, gain=.5):
    total, amp, norm = 0.0, 1.0, 0.0
    for k in range(octaves):
        total = total + amp * value_noise(e, n, cell / 2 ** k, seed + 17 * k)
        norm += amp
        amp *= gain
    return total / norm


def signed(x):
    """0..1 noise as -1..1."""
    return (x - .5) * 2


def line_cover(d, half_width, px):
    """How much of a pixel `px` metres wide a line covers whose centre is `d` metres away: a box filter, so a joint a
    few millimetres wide darkens the pixels it crosses a little instead of vanishing or turning into a black line."""
    d = np.abs(d)
    return np.clip(np.minimum(d + half_width, px / 2) - np.maximum(d - half_width, -px / 2), 0, None) / px


def smoothstep(a, b, x):
    t = np.clip((x - a) / (b - a), 0, 1)
    return t * t * (3 - 2 * t)


def rgb(name):
    return np.array(PALETTE[name], dtype=np.float64)


def tint(base, field):
    """A colour times a brightness field -> field.shape + (3,)."""
    base = np.asarray(base, dtype=np.float64)
    return base * field[..., None]


def mix(a, b, t):
    t = np.asarray(t)[..., None]
    return a * (1 - t) + b * t


# ----------------------------------------------------------------------------------------------------- photographs
def texture(name):
    """The luminance of a surface photograph as brightness around 1, filtered to the texels kept."""
    if name not in _TEX:
        file, channel, _metres, size = TEXTURES[name]
        image = Image.open(ASSETS / file).convert("RGB")
        lum = np.asarray(image, dtype=np.float32)[..., channel]
        small = np.asarray(Image.fromarray(lum).resize((size, size), Image.BOX), dtype=np.float64)
        _TEX[name] = small / small.mean()
    return _TEX[name]


def _bilinear(tex, x, y):
    h, w = tex.shape
    x0, y0 = np.floor(x).astype(np.int64), np.floor(y).astype(np.int64)
    fx, fy = x - x0, y - y0
    x0, y0 = x0 % w, y0 % h
    x1, y1 = (x0 + 1) % w, (y0 + 1) % h
    return (tex[y0, x0] * (1 - fx) + tex[y0, x1] * fx) * (1 - fy) + (tex[y1, x0] * (1 - fx) + tex[y1, x1] * fx) * fy


def photo_grain(name, e, n, seed=0, scale=1.0):
    """The photograph's grain in world metres, brightness around 1: two layers of it at sizes 1 and 1.37 and turned
    by 90 and 37 degrees against each other, so the pattern never repeats within a view."""
    tex = texture(name)
    size = tex.shape[0]
    metres = TEXTURES[name][2] * scale
    out = 0
    for k, (s, a) in enumerate(((1.0, 0.0), (1.37, .65 + 1.5708))):
        c, si = np.cos(a), np.sin(a)
        u = (e * c + n * si) / (metres * s) * size + 97.3 * (seed + 1) * (k + 1)
        v = (-e * si + n * c) / (metres * s) * size + 41.9 * (seed + 3) * (k + 1)
        out = out + _bilinear(tex, u, v)
    return 1 + (out / 2 - 1) * 1.41


# ----------------------------------------------------------------------------------------------------- patterns
def rotate(e, n, angle):
    c, s = np.cos(angle), np.sin(angle)
    return e * c + n * s, -e * s + n * c


def grid(u, v, size_u, size_v, bond=0.0):
    """A laying pattern of units size_u by size_v, every row shifted by `bond` of a unit (0 stack, 0.5 half bond):
    unit column and row, position inside the unit (0..1) and the distance in metres to the nearest joint."""
    row = np.floor(v / size_v)
    shift = (row * bond % 1) * size_u
    uu = u + shift
    col = np.floor(uu / size_u)
    fu, fv = uu / size_u - col, v / size_v - row
    du = np.minimum(fu, 1 - fu) * size_u
    dv = np.minimum(fv, 1 - fv) * size_v
    return col, row, fu, fv, du, dv


def joint_shade(du, dv, px, width=.012, depth=.32):
    """Darkening of the joints of a laid surface: the dirt in a joint `width` metres wide, a fraction of a pixel."""
    cover = np.maximum(line_cover(du, width / 2, px), line_cover(dv, width / 2, px))
    return 1 - depth * cover


def voronoi(e, n, cell, seed=0, jitter=.85):
    """Irregular stones: id of the nearest jittered point, F1 and F2 distances (F2 - F1 is twice the distance to the
    joint)."""
    x, y = e / cell, n / cell
    ix, iy = np.floor(x).astype(np.int64), np.floor(y).astype(np.int64)
    f1 = np.full(x.shape, 9.0)
    f2 = np.full(x.shape, 9.0)
    ident = np.zeros(x.shape, dtype=np.int64)
    for dx in (-1, 0, 1):
        for dy in (-1, 0, 1):
            cx, cy = ix + dx, iy + dy
            px = cx + .5 + jitter * (_hash(cx, cy, seed) - .5)
            py = cy + .5 + jitter * (_hash(cx, cy, seed + 1) - .5)
            d = np.hypot(x - px, y - py)
            closer = d < f1
            f2 = np.where(closer, f1, np.minimum(f2, d))
            ident = np.where(closer, cx * 92821 + cy, ident)
            f1 = np.where(closer, d, f1)
    return ident, f1 * cell, f2 * cell


def specks(e, n, cell, chance, radius, px, seed):
    """Small dark or light things scattered at random: one may sit in each cell of `cell` metres. Coverage 0..1."""
    ix, iy = np.floor(e / cell).astype(np.int64), np.floor(n / cell).astype(np.int64)
    there = _hash(ix, iy, seed) < chance
    cx = (ix + .2 + .6 * _hash(ix, iy, seed + 1)) * cell
    cy = (iy + .2 + .6 * _hash(ix, iy, seed + 2)) * cell
    d = np.hypot(e - cx, n - cy)
    return np.where(there, line_cover(d, radius, px), 0.0)


# ----------------------------------------------------------------------------------------------------- asphalt
def asphalt(e, n, age, px, seed=0):
    """Asphalt seen from above: the aggregate (the photograph), a few percent of mottling, oil spots. `age` 0..1 runs
    from fresh black to the grey of old stone, and old asphalt shows more of its stone."""
    age = np.asarray(age, dtype=np.float64) * np.ones_like(e)
    base = mix(rgb("asphalt_new")[None], rgb("asphalt_old")[None], age ** .85)
    grain = photo_grain("asphalt", e, n, seed)
    field = 1 + (grain - 1) * (.85 + .6 * age)
    field = field * (1 + .022 * signed(cell_random(e, n, px, seed + 5)))
    field = field * (1 + .028 * signed(fbm(e, n, 2.2, 3, seed + 6)) + .03 * signed(fbm(e, n, 14, 2, seed + 7)))
    spots = np.clip((value_noise(e, n, .45, seed + 8) - .80) * 6, 0, 1) * np.clip((value_noise(e, n, 6, seed + 9) - .45) * 3, 0, 1)
    field = field * (1 - .10 * spots)
    return base * field[..., None]


def lane_wear(frac, along_e, along_n, seed=0):
    """Brightness of the lane's own wear by position across it (0 left edge .. 1 right edge): the dark strip of oil
    in the middle where nothing rolls, lighter wheel paths polished by tyres."""
    middle = np.exp(-((frac - .5) / .10) ** 2)
    drips = .55 + .9 * np.clip(fbm(along_e, along_n, 1.3, 2, seed) - .3, 0, 1)
    wheels = np.exp(-((frac - .23) / .075) ** 2) + np.exp(-((frac - .77) / .075) ** 2)
    return 1 - .10 * middle * drips + .045 * wheels


def paint(e, n, name, wear, px, seed=0):
    """Road paint: colour and coverage. Paint lies on the tops of the stones, so where it wears the aggregate breaks
    it from below; `wear` 0 (fresh) .. 1 (nearly gone); dirtier where `wear` is high."""
    grain = photo_grain("asphalt", e, n, 0)
    patchy = signed(fbm(e, n, .9, 2, seed + 81))
    keep = np.clip(1.15 - 1.25 * wear - .5 * patchy * wear + 2.6 * (grain - 1), 0, 1)
    pores = specks(e, n, .09, .10, .012, px, seed + 82)
    alpha = keep * (1 - .6 * pores)
    color = rgb(name)[None] * np.ones(e.shape + (1,))
    dirt = np.clip(.10 + .45 * wear, 0, .6)
    grime = np.array([128.0, 127.0, 120.0]) if name == "white" else rgb(name) * .62
    color = mix(color, grime[None] * np.ones_like(color), dirt)
    return color * (1 + .03 * signed(cell_random(e, n, px, seed + 83)))[..., None], alpha


# ----------------------------------------------------------------------------------------------------- stone
def granite_slabs(e, n, angle, size, base_name, px, seed=31, carve=None, bond=0.0, size_v=None):
    """Granite slabs: every slab its own tone (warm and cool mixed, a few replaced ones darker), the fine grain of the
    stone, joints with dirt, stains, a few spots of gum. `carve` (0..1 per pixel) is the share of slabs carved with a
    circle (the old Gwanghwamun Square)."""
    size_v = size_v or size
    u, v = rotate(e, n, angle)
    col, row, fu, fv, du, dv = grid(u, v, size, size_v, bond)
    tone = hash2(col, row, seed)
    warm = hash2(col, row, seed + 1) - .5
    field = 1 + .022 * signed(tone)
    odd = hash2(col, row, seed + 2)
    field = field * np.where(odd < .012, .95, np.where(odd > .993, 1.035, 1.0))
    field = field * (1 + .022 * signed(cell_random(e, n, px, seed + 3)))
    field = field * (1 + .018 * signed(fbm(e, n, .35, 2, seed + 12)))
    field = field * (1 + .03 * signed(fbm(e, n, 3.5, 3, seed + 4)) + .025 * signed(fbm(e, n, 12, 2, seed + 5)))
    field = field * joint_shade(du, dv, px, .012, .34)
    if carve is not None:
        has = (hash2(col, row, seed + 6) < .45) & (carve > .5)
        r = np.where(hash2(col, row, seed + 7) < .5, .10 + .13 * hash2(col, row, seed + 8), .22 + .19 * hash2(col, row, seed + 9))
        r = np.minimum(r, size * .46)
        cx, cy = (fu - .5) * size, (fv - .5) * size_v
        d = np.hypot(cx, cy)
        ring = line_cover(d - r, .006, px)
        inner = np.where(hash2(col, row, seed + 10) < .35, line_cover(d - r * .55, .005, px), 0)
        rough = np.clip((r - d) / px + .5, 0, 1)
        field = np.where(has, field * (1 + .03 * rough) * (1 - .26 * np.maximum(ring, inner)), field)
    gum = specks(e, n, .35, .16, .011, px, seed + 11)
    field = field * (1 - .40 * gum)
    color = tint(rgb(base_name), field)
    color[..., 0] += 3 * warm
    color[..., 2] -= 3 * warm
    return color


def pavers(e, n, angle, size_u, size_v, bond, base_name, variation, px, seed, joint=.010):
    """Pavers of size_u by size_v laid along a direction (bond 0.5: running bond)."""
    u, v = rotate(e, n, angle)
    col, row, fu, fv, du, dv = grid(u, v, size_u, size_v, bond)
    tone = hash2(col, row, seed)
    field = 1 + variation * signed(tone)
    odd = hash2(col, row, seed + 1)
    field = field * np.where(odd < .015, .90, np.where(odd > .993, 1.06, 1.0))
    field = field * (1 + .03 * signed(cell_random(e, n, px, seed + 2)))
    field = field * (1 + .03 * signed(fbm(e, n, 1.2, 3, seed + 3)) + .025 * signed(fbm(e, n, 7, 2, seed + 4)))
    field = field * joint_shade(du, dv, px, joint, .38)
    gum = specks(e, n, .3, .12, .011, px, seed + 5)
    field = field * (1 - .5 * gum)
    color = tint(rgb(base_name), field)
    warm = hash2(col, row, seed + 6) - .5
    color[..., 0] += 4 * warm
    color[..., 2] -= 4 * warm
    return color


def palace_flags(e, n, px, seed=61):
    """박석: thin irregular granite flags with tan stains and earth in the wide joints."""
    ident, f1, f2 = voronoi(e, n, .85, seed)
    edge = (f2 - f1) / 2
    tone = _hash(ident, ident // 7, seed + 1)
    field = (1 + .10 * signed(tone)) * (1 + .04 * signed(cell_random(e, n, px, seed + 2)))
    field = field * (1 + .03 * signed(fbm(e, n, .7, 2, seed + 3)))
    color = tint(rgb("palace_stone"), field)
    stain = np.clip(fbm(e, n, 2.8, 3, seed + 4) - .35, 0, 1) * 1.1
    color = mix(color, tint(rgb("masato"), field), np.clip(stain, 0, .55))
    joint = line_cover(edge, .018, px)
    earth = mix(np.array([[104.0, 96.0, 80.0]]), np.array([[92.0, 102.0, 72.0]]), np.clip(fbm(e, n, 3, 2, seed + 5) - .3, 0, 1))
    return mix(color, earth * np.ones_like(color), joint * .85)


def ashlar(e, n, angle, base_name, px, seed=71):
    """Dressed granite in rows across a path, stones of random length in every row (the palace's 삼도)."""
    u, v = rotate(e, n, angle)
    row = np.floor(u / .62)
    length = .75 + .65 * hash2(row, 0, seed)
    vv = v + hash2(row, 1, seed) * 3
    col = np.floor(vv / length)
    fv = vv / length - col
    fu = u / .62 - row
    du = np.minimum(fu, 1 - fu) * .62
    dv = np.minimum(fv, 1 - fv) * length
    tone = hash2(col, row, seed + 2)
    field = (1 + .035 * signed(tone)) * (1 + .035 * signed(cell_random(e, n, px, seed + 3)))
    field = field * (1 + .03 * signed(fbm(e, n, 1.5, 3, seed + 4)))
    field = field * joint_shade(du, dv, px, .014, .30)
    color = tint(rgb(base_name), field)
    stain = np.clip(fbm(e, n, 3.0, 2, seed + 5) - .45, 0, 1)
    return mix(color, tint(rgb("masato"), field), stain * .6)


def kerb(e, n, angle, px, seed=41):
    """Granite kerb stones a metre long (the band is drawn 30 cm wide along the carriageway)."""
    u, v = rotate(e, n, angle)
    piece = np.floor(u / 1.0)
    fu = u - piece
    du = np.minimum(fu, 1 - fu)
    field = (1 + .06 * signed(hash2(piece, 0, seed))) * (1 + .03 * signed(cell_random(e, n, px, seed + 1)))
    field = field * (1 + .03 * signed(fbm(e, n, 1.0, 2, seed + 2)))
    field = field * (1 - .38 * line_cover(du, .006, px))
    grime = np.clip(fbm(e, n, 4, 2, seed + 3) - .4, 0, 1)
    return tint(rgb("curb"), field * (1 - .12 * grime))


def tactile(e, n, angle, px, guide=False, seed=51):
    """Yellow tactile blocks 30 cm square; the dots or bars are finer than a pixel and show as a rough speckle."""
    u, v = rotate(e, n, angle)
    col, row, fu, fv, du, dv = grid(u, v, .3, .3, 0)
    field = (1 + .06 * signed(hash2(col, row, seed))) * (1 + .06 * signed(cell_random(e, n, px, seed + 1)))
    if guide:
        field = field * (1 + .04 * np.sin(fu * np.pi * 8))
    field = field * joint_shade(du, dv, px, .012, .4)
    grime = np.clip(fbm(e, n, 2, 2, seed + 2) - .35, 0, 1)
    color = tint(rgb("tactile"), field)
    return mix(color, tint(np.array([140.0, 128.0, 96.0]), field), grime * .5)


# ----------------------------------------------------------------------------------------------------- green and earth
def lawn(e, n, angle, px, base="grass", stripe=1.0):
    """A lawn: the grass photograph, the stripes the mower leaves along the lawn, greener and drier patches."""
    grain = photo_grain("grass", e, n, 2)
    field = 1 + (grain - 1) * .55
    u, v = rotate(e, n, angle)
    band = np.sin(v / 1.1 * np.pi)
    field = field * (1 + .045 * stripe * np.tanh(band * 4))
    field = field * (1 + .06 * signed(fbm(e, n, 1.8, 3, 41)) + .05 * signed(fbm(e, n, 9, 2, 42)))
    color = tint(rgb(base), field)
    dry = np.clip((fbm(e, n, 7, 3, 44) - .62) * 3, 0, 1)
    color = color + dry[..., None] * np.array([12.0, 6.0, 0.0])
    bare = np.clip((fbm(e, n, 3, 3, 45) - .78) * 5, 0, 1)
    return mix(color, tint(rgb("soil"), field), bare * .7)


def mulch_bed(e, n, px, cover=.78, base="planting", seed=0):
    """A planting bed under trees: bark mulch and soil (the forest floor photograph), with clumps of ground cover."""
    soil = photo_grain("soil", e, n, seed + 1)
    ground = tint(rgb("mulch"), 1 + (soil - 1) * .45)
    ident, f1, f2 = voronoi(e, n, .62, seed + 20, jitter=.9)
    size = .85 + .6 * _hash(ident, ident // 3, seed + 21)
    dense = cover + .30 * signed(fbm(e, n, 2.5, 2, seed + 25))
    there = _hash(ident, ident // 5, seed + 22) < dense
    r = f1 / (.62 * .62 * size)
    leafy = photo_grain("grass", e, n, seed + 6, scale=.3)
    body = smoothstep(1.10, .78, r + .25 * (leafy - 1)) * there
    leaves = photo_grain("grass", e, n, seed + 5, scale=.45)
    tone = .78 + .38 * _hash(ident, ident // 7, seed + 23)
    shade = tone * (1.10 - .30 * np.clip(r, 0, 1.1) ** 2) * (1 + (leaves - 1) * .55)
    plants = tint(rgb(base), shade)
    hue = _hash(ident, ident // 11, seed + 24) - .5
    plants = plants + hue[..., None] * np.array([24.0, 20.0, 2.0])
    out = mix(ground, plants, body)
    # where mounds touch, the gap between them is in their shade
    return out * (1 - .12 * (1 - body) * there)[..., None]


def tree_pit(d, radius, px, e, n):
    """A round planting pit round a tree standing in a plaza: ground cover and mulch inside a ring of dressed stone.
    d: metres from the trunk. Returns colour and coverage."""
    bed = mulch_bed(e, n, px, cover=.6, seed=5)
    ring = line_cover(d - radius, .1, px)
    stone = tint(rgb("curb"), 1 + .04 * signed(cell_random(e, n, px, 7)))
    color = mix(bed, stone, ring)
    return color, np.clip((radius + .1 - d) / px + .5, 0, 1)


def understory(e, n, px):
    """The floor of a wood seen between trees: shrubs and leaf litter."""
    return mulch_bed(e, n, px, cover=.9, base="wood", seed=11)


def masato(e, n, px, base="masato", seed=0):
    """Compacted decomposed granite (마사토) of a palace court: fine grit, scattered pebbles, broad patches where it is
    damper or more trodden."""
    soil = photo_grain("soil", e, n, seed + 3, scale=.6)
    field = 1 + (soil - 1) * .07
    field = field * (1 + .025 * signed(cell_random(e, n, px, seed + 4)))
    field = field * (1 + .025 * signed(fbm(e, n, .6, 2, seed + 10)))
    field = field * (1 + .022 * signed(fbm(e, n, 2.2, 3, seed + 5)) + .012 * signed(fbm(e, n, 13, 2, seed + 6)))
    pebbles = specks(e, n, .12, .12, .02, px, seed + 7)
    dark = specks(e, n, .15, .10, .018, px, seed + 8)
    field = field * (1 + .10 * pebbles - .14 * dark)
    trodden = np.clip((fbm(e, n, 3.5, 3, seed + 9) - .58) * 3, 0, 1)
    color = tint(rgb(base), field * (1 - .035 * trodden))
    return color


def sand(e, n, px):
    field = (1 + .05 * signed(cell_random(e, n, px, 25))) * (1 + .05 * signed(fbm(e, n, 3, 3, 26)))
    return tint(rgb("sand"), field)


def ground(e, n, base, px, cell=3.0, amount=.06, grain_amount=.05, seed=61):
    field = (1 + amount * signed(fbm(e, n, cell, 3, seed))) * (1 + grain_amount * signed(cell_random(e, n, px, seed + 1)))
    return tint(rgb(base), field)


def concrete(e, n, px, base="lot", seed=91):
    """Poured concrete of yards and lots: saw-cut joints every few metres, stains."""
    u, v = e, n
    col, row, fu, fv, du, dv = grid(u, v, 3.6, 3.6, 0)
    field = (1 + .012 * signed(hash2(col, row, seed))) * (1 + .03 * signed(cell_random(e, n, px, seed + 1)))
    field = field * (1 + .035 * signed(fbm(e, n, 2.5, 3, seed + 2)) + .035 * signed(fbm(e, n, 15, 2, seed + 3)))
    stain = np.clip((fbm(e, n, 1.8, 3, seed + 4) - .6) * 3, 0, 1)
    field = field * joint_shade(du, dv, px, .006, .3) * (1 - .06 * stain)
    return tint(rgb(base), field)


def water(e, n, px):
    field = (1 + .05 * signed(fbm(e, n, 2.5, 3, 71))) * (1 + .03 * np.sin((e * .6 + n) * 9 + 3 * fbm(e, n, 1.5, 2, 72)))
    return tint(rgb("water"), field)


def shallow_water(stone):
    """A film of water over stone (a floor fountain, a water channel): the stone darker and a little blue."""
    return stone * np.array([.62, .68, .74]) + np.array([4.0, 8.0, 14.0])


# ----------------------------------------------------------------------------------------------------- iron
def tree_grate(u, v, half, px, seed=0):
    """A cast iron tree grate seen from above: frame, rings of slots, the opening round the trunk with soil.
    u, v: metres from the tree along and across the street. Returns colour and coverage."""
    r = np.maximum(np.abs(u), np.abs(v))
    cover = np.clip((half - r) / px + .5, 0, 1)
    rho = np.hypot(u, v)
    angle = np.arctan2(v, u)
    slots = np.clip(1.6 * np.sin(rho / .13 * 2 * np.pi), -1, 1) * .5 + .5
    spokes = np.clip(2 * np.cos(angle * 16), -1, 1) * .5 + .5
    pattern = 1 - .38 * slots * (1 - .7 * spokes)
    iron = tint(rgb("iron"), pattern * (1 + .05 * signed(cell_random(u, v, px, seed))))
    rust = np.clip(fbm(u, v, .5, 2, seed + 1) - .4, 0, 1)
    iron = mix(iron, iron * np.array([1.18, 1.0, .82]), rust)
    frame = np.clip((r - (half - .07)) / px + .5, 0, 1)
    iron = mix(iron, tint(np.array([104.0, 100.0, 93.0]), np.ones_like(u)), frame)
    hole = np.clip((.26 - rho) / px + .5, 0, 1)
    soil = tint(np.array([68.0, 56.0, 45.0]), 1 + .12 * signed(cell_random(u, v, px, seed + 2)))
    return mix(iron, soil, hole), cover


def manhole(d, px, seed_field):
    """A round cast iron cover 65 cm across: rings of its pattern and the steel frame round it."""
    disc = np.clip((.33 - d) / px + .5, 0, 1)
    rings = .5 + .5 * np.sin(d / .07 * 2 * np.pi)
    field = (1 - .10 * rings) * (1 + .06 * signed(seed_field))
    rim = line_cover(d - .31, .025, px)
    color = tint(rgb("manhole"), field * (1 + .22 * rim))
    return color, disc
