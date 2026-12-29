"""The one 1024 px finish atlas every AerODT small drone is painted from: base colour, normal, and occlusion/roughness/metal.

    python tools/visual_assets/drone_atlas.py            # writes tools/visual_assets/drone_atlas/{base,normal,orm}.jpg, emit.png

PATCHES is the map: name -> (x, y, w, h in pixels, width and height in metres or None for a picture that is not tiled).
A tiled patch repeats inside itself and carries a margin of its own continuation, so a part larger than the patch is cut
into cells (blender/drone_kit_parts.py `finish`) and a mip level never bleeds a neighbour in. Light finishes are painted
white and take their colour from the vertices; twill, rubber, copper and dark plastic are baked dark.
The four pictures are pinned beside this file: a published drone is rebuilt from them, not from a new drawing.
"""
from __future__ import annotations

import io
from pathlib import Path

import numpy as np

try:
    from PIL import Image, ImageDraw, ImageFont
except ImportError:          # Blender reads only the map
    pass

SIZE, MARGIN = 1024, 8
FOLDER = Path(__file__).resolve().parent / "drone_atlas"

PATCHES = {
    # tiled finishes
    "twill": (0, 512, 512, 512, .048, .048),        # 2 x 2 twill, 2 mm tows
    "poly": (512, 512, 256, 256, .024, .024),       # dark moulded plastic, fine spark-eroded grain
    "paint": (768, 512, 256, 256, .040, .040),      # satin shell paint, white
    "metal": (512, 768, 256, 256, .024, .024),      # turned and brushed metal, white
    "anod": (768, 768, 256, 256, .024, .024),       # bead-blasted anodised aluminium, white
    "copper": (0, 0, 128, 128, .0070, .0070),       # enamelled winding turns
    "lam": (128, 0, 64, 64, .0040, .0040),          # stator laminations
    "rubber": (192, 0, 64, 64, .012, .012),
    "glass": (128, 64, 64, 64, .010, .010),         # smooth dark cover glass
    "foam": (192, 64, 64, 64, .010, .010),
    "mesh": (256, 0, 128, 128, .0112, .0112),       # perforated air filter
    "knurl": (384, 0, 128, 64, .0140, .0060),
    "ribbon": (384, 64, 128, 64, .0140, .0060),     # flat flexible cable, traces along u
    # pictures
    "lens": (512, 0, 128, 128, None, None),
    "thermal": (640, 0, 64, 64, None, None),
    "screw": (704, 0, 64, 64, None, None),          # hexagon socket
    "torx": (768, 0, 64, 64, None, None),
    "pins": (832, 0, 64, 64, None, None),
    "lamp_red": (640, 64, 64, 64, None, None),
    "lamp_green": (704, 64, 64, 64, None, None),
    "lamp_white": (768, 64, 64, 64, None, None),
    "lamp_amber": (832, 64, 64, 64, None, None),
    "gnss": (896, 0, 128, 128, None, None),
    "label_compact": (0, 128, 192, 96, None, None),
    "label_camera": (192, 128, 192, 96, None, None),
    "label_utility": (384, 128, 192, 96, None, None),
    "label_hex_pro": (576, 128, 192, 96, None, None),
    "label_vtol_pusher": (768, 128, 192, 96, None, None),
    "label_high_wing": (0, 224, 192, 96, None, None),
    "label_powered_glider": (192, 224, 192, 96, None, None),
    "battery_1": (384, 224, 192, 96, None, None),
    "battery_2": (576, 224, 192, 96, None, None),
    "cw": (768, 224, 96, 96, None, None),
    "ccw": (864, 224, 96, 96, None, None),
    "caution": (0, 320, 256, 96, None, None),
    "plate": (256, 320, 256, 96, None, None),
    "ports": (512, 320, 256, 96, None, None),
    "release": (768, 320, 192, 64, None, None),
    "wing_walk": (0, 416, 256, 96, None, None),     # "no step" for the fixed-wing drones
    "arrow": (256, 416, 96, 96, None, None),        # unlock arrow of a collar or latch
    "vent": (352, 416, 160, 96, None, None),
}


def noise(size, cells, seed):
    """Periodic smooth noise, mean 0, about -1 to 1."""
    rng = np.random.default_rng(seed)
    g = rng.normal(size=(cells, cells))
    f = np.fft.fft2(g)
    big = np.zeros((size, size), complex)
    k = np.fft.fftfreq(cells, 1 / cells).astype(int)
    big[np.ix_(k % size, k % size)] = f
    out = np.fft.ifft2(big).real
    return out / np.abs(out).max()


class Sheet:
    def __init__(self):
        self.base = np.full((SIZE, SIZE, 3), .5)
        self.height = np.zeros((SIZE, SIZE))          # in pixels, up is out
        self.orm = np.dstack((np.ones((SIZE, SIZE)), np.full((SIZE, SIZE), .6), np.zeros((SIZE, SIZE))))
        self.emit = np.zeros((SIZE, SIZE, 3))

    def put(self, name, base, height=None, rough=.5, metal=0., ao=1., emit=None):
        """Values over the patch interior; the margin is its wrap (tiled) or its edge (picture)."""
        x, y, w, h, wide, _ = PATCHES[name]
        mode = "wrap" if wide else "edge"
        shape = (h - 2 * MARGIN, w - 2 * MARGIN)
        pad = ((MARGIN, MARGIN), (MARGIN, MARGIN))
        full = lambda v: np.pad(np.broadcast_to(np.asarray(v, float), shape), pad, mode)
        base = np.asarray(base, float)
        base = np.broadcast_to(base if base.ndim == 3 else base[..., None] if base.ndim == 2 else base, (*shape, 3))
        s = np.s_[y:y + h, x:x + w]
        self.base[s] = np.dstack([full(base[..., i]) for i in range(3)])
        self.height[s] = full(0 if height is None else height)
        self.orm[s] = np.dstack((full(ao), full(rough), full(metal)))
        if emit is not None:
            self.emit[s] = emit

    def normal(self):
        """OpenGL sense (green up the picture), each patch by itself so an edge never makes a ridge."""
        out = np.dstack((np.full((SIZE, SIZE), .5), np.full((SIZE, SIZE), .5), np.ones((SIZE, SIZE))))
        for x, y, w, h, *_ in PATCHES.values():
            z = self.height[y:y + h, x:x + w]
            gx, gy = np.gradient(z, axis=1), np.gradient(z, axis=0)
            n = np.dstack((-gx, gy, np.ones_like(z)))
            out[y:y + h, x:x + w] = n / np.linalg.norm(n, axis=2, keepdims=True) * .5 + .5
        return out


def grey(v):
    return np.array([v, v, v], float)


def rgb(text):
    return np.array([int(text[i:i + 2], 16) / 255 for i in (1, 3, 5)])


def font(size, bold=True):
    return ImageFont.load_default(size=size)


def picture(name, back):
    x, y, w, h, *_ = PATCHES[name]
    size = (w - 2 * MARGIN) * 4, (h - 2 * MARGIN) * 4
    im = Image.new("RGB", size, back)
    return im, ImageDraw.Draw(im)


def done(im):
    return np.asarray(im.resize((im.width // 4, im.height // 4), Image.Resampling.LANCZOS), float) / 255


def text(d, at, words, size, fill, anchor="lm"):
    d.text((at[0] * 4, at[1] * 4), words, font=font(size * 4), fill=fill, anchor=anchor)


def draw():
    s = Sheet()
    # ---- 2 x 2 twill. Warp and weft tows cross over two, under two, shifted one per row.
    n = 512 - 2 * MARGIN                     # 496 px, 24 tows
    t = np.arange(n) * 24 / n
    u, v = np.meshgrid(t, t)
    iu, iv = np.floor(u).astype(int), np.floor(v).astype(int)
    fu, fv = u - iu, v - iv
    warp = (iu + iv) % 4 < 2                 # warp (along v) on top here
    along = np.where(warp, (v + iu) % 4, (u + iv + 2) % 4)
    along = np.where(along < 2, along / 2, (along - 2) / 2)
    across = np.where(warp, fu, fv)
    crown = np.sqrt(np.clip(1 - (2 * across - 1) ** 2, 0, 1))
    hump = np.sin(np.pi * np.clip(along, 0, 1))
    fibre = np.sin(across * 2 * np.pi * 5) * .5
    height = 2.0 * crown + 1.7 * hump + .10 * fibre
    shade = .070 + .040 * crown * (.5 + .5 * hump) + np.where(warp, .020, 0) + .006 * fibre + .006 * noise(n, 31, 3)
    s.put("twill", 1.45 * shade[..., None] * np.array([.97, 1., 1.04]) + .025, height * .55,
          .40 - .07 * crown + .02 * noise(n, 24, 4), 0, .55 + .45 * crown)
    # ---- moulded and painted plastics, metals
    n = 256 - 2 * MARGIN
    grain = noise(n, 90, 5) * .8 + noise(n, 40, 6) * .6
    s.put("poly", np.clip(.31 + .006 * grain, 0, 1)[..., None] * np.array([1, 1.01, 1.02]), grain * .10,
          .56 + .04 * noise(n, 20, 7), 0, 1 - .05 * np.clip(-grain, 0, 1))
    peel = noise(n, 26, 8)
    s.put("paint", np.clip(.955 + .010 * noise(n, 9, 9) + .006 * peel, 0, 1), peel * .10, .36 + .035 * noise(n, 14, 10), 0)
    lines = np.tile(noise(n, 110, 11)[:, :1], (1, n)) + .35 * noise(n, 60, 12)
    s.put("metal", np.clip(.90 + .035 * lines, 0, 1), lines * .16, np.clip(.27 + .07 * lines, .12, .5), 1)
    blast = noise(n, 100, 13)
    s.put("anod", np.clip(.90 + .008 * blast, 0, 1), blast * .07, .42 + .03 * blast, .85)
    # ---- windings: 14 turns of enamelled wire across the patch
    n = 112
    v = np.arange(n) * 14 / n
    wire = np.sqrt(np.clip(1 - (2 * (v - np.floor(v)) - 1) ** 2, 0, 1))[:, None] * np.ones((1, n))
    tone = (1 + .10 * np.tile(noise(n, 40, 14)[:, :1], (1, n)))[..., None]
    s.put("copper", np.clip((.42 + .58 * wire)[..., None] * np.array([.78, .40, .17]) * tone, 0, 1), wire * 3.0, .34, .75, .45 + .55 * wire)
    n = 48
    v = np.arange(n) * 12 / n
    sheet_ = np.where(v - np.floor(v) < .72, 1., 0.)[:, None] * np.ones((1, n))
    s.put("lam", (.30 + .34 * sheet_), sheet_ * .8, .46, .8, .6 + .4 * sheet_)
    grain = noise(n, 22, 15)
    s.put("rubber", np.clip(.125 + .012 * grain, 0, 1)[..., None] * np.array([1, 1.02, 1.05]), grain * .2, .86, 0)
    s.put("glass", np.broadcast_to(np.array([.045, .055, .065]), (n, n, 3)), None, .07, 0)
    foam = noise(n, 24, 16)
    s.put("foam", np.clip(.17 + .05 * foam, 0, 1), foam * 1.6, .95, 0, .8 + .2 * foam)
    # ---- perforated filter: hexagonal holes on a 1.4 mm pitch
    n = 112
    a, b = np.meshgrid(np.arange(n) * 8 / n, np.arange(n) * 8 / n)
    d1 = np.hypot(a - np.round(a), b - 2 * np.round(b / 2))
    d2 = np.hypot(a - .5 - np.round(a - .5), b - 1 - 2 * np.round((b - 1) / 2))
    hole = np.clip((.34 - np.minimum(d1, d2)) * 9 + .5, 0, 1)
    s.put("mesh", (.20 * (1 - hole) + .015 * hole), -hole * 2.2, .55 + .3 * hole, .3 * (1 - hole), 1 - .8 * hole)
    a, b = np.meshgrid(np.arange(112) * 14 / 112, np.arange(48) * 6 / 48)
    di = np.abs((a + b) % 1 - .5) + np.abs((a - b) % 1 - .5)
    s.put("knurl", np.clip(.62 + .5 * di, 0, 1), di * 3.4, .38, .85, .55 + .45 * di)
    b = np.arange(48) * 12 / 48
    trace = np.clip(np.sin((b - np.floor(b)) * np.pi) * 2.2 - .9, 0, 1)[:, None] * np.ones((1, 112))
    s.put("ribbon", np.array([.13, .075, .030]) + trace[..., None] * np.array([.42, .25, .09]), trace * .5, .33, .25 * trace)

    # ---- pictures
    def disc(name):
        x, y, w, h, *_ = PATCHES[name]
        n = w - 2 * MARGIN
        g = (np.arange(n) + .5) / n * 2 - 1
        a, b = np.meshgrid(g, g)
        return a, b, np.hypot(a, b)
    # front element: coating colours toward the rim, the aperture blades behind, two window reflections
    a, b, r = disc("lens")
    c = np.zeros((*r.shape, 3))
    c += np.array([.012, .016, .022])
    c += np.exp(-((r - .80) / .10) ** 2)[..., None] * np.array([.030, .070, .110])
    c += np.exp(-((r - .55) / .07) ** 2)[..., None] * np.array([.055, .025, .090])
    c += np.exp(-((r - .36) / .05) ** 2)[..., None] * np.array([.020, .065, .060])
    ang = np.arctan2(b, a)
    iris = np.cos(ang % (2 * np.pi / 7) - np.pi / 7) * r
    c *= np.where(iris < .20, .15, 1)[..., None]
    c += (np.exp(-(((a + .34) / .16) ** 2 + ((b + .40) / .10) ** 2) ** 2)[..., None] * np.array([.10, .15, .17]))
    c += (np.exp(-(((a - .30) / .07) ** 2 + ((b - .36) / .05) ** 2) ** 2)[..., None] * np.array([.07, .05, .09]))
    ring = r > .93
    c = np.where(ring[..., None], .028, c)
    s.put("lens", c, np.sqrt(np.clip(1.6 - r * r, 0, 4)) * 6, np.where(ring, .5, .05), 0)
    a, b, r = disc("thermal")                # germanium: a dull violet mirror
    c = np.array([.24, .20, .25]) * (1 - .35 * r)[..., None]
    s.put("thermal", np.where((r > .92)[..., None], .03, c), np.sqrt(np.clip(1.6 - r * r, 0, 4)) * 3, .16, np.where(r > .92, 0, .8))
    for name, points, depth in (("screw", 6, .50), ("torx", 6, .46)):
        a, b, r = disc(name)
        ang = np.arctan2(b, a)
        if name == "screw":
            inner = r * np.cos((ang + np.pi / 6) % (np.pi / 3) - np.pi / 6) < depth
        else:
            inner = r < depth * (1 + .16 * np.cos(points * ang))
        soft = np.where(inner, 0., 1.)
        rim = np.clip((.97 - r) * 10, 0, 1)
        s.put(name, (.10 + .72 * soft), soft * 3 + rim * 2, .30 + .25 * (1 - soft), .9, .25 + .75 * soft)
    n = 48
    a, b = np.meshgrid(np.arange(n) * 5 / n, np.arange(n) * 3 / n)
    pin = (np.abs(a - np.floor(a) - .5) < .27) & (np.abs(b - 1.5) < 1.1)
    s.put("pins", np.where(pin[..., None], np.array([.80, .62, .26]), .07), pin * 1.5, np.where(pin, .25, .7), np.where(pin, 1., 0.))
    for name, colour, glow in (("red", (.62, .045, .035), (.55, .03, .02)), ("green", (.03, .42, .17), (.02, .42, .16)),
                               ("white", (.78, .80, .80), (.42, .43, .42)), ("amber", (.80, .36, .05), (.42, .17, .02))):
        n = 48
        rib = np.cos(np.arange(n) * 2 * np.pi * 6 / n)[None, :] * np.ones((n, 1))
        s.put("lamp_" + name, np.array(colour) * (1 + .10 * rib)[..., None], rib * .9, .16, 0, 1, emit=np.array(glow))

    ink, pale, soft, ochre = (33, 44, 51), (225, 229, 226), (174, 192, 197), (243, 165, 65)
    im, d = picture("gnss", (48, 53, 57))    # the puck's top: arrow to the nose
    d.ellipse((20, 20, 428, 428), outline=(92, 99, 104), width=8)
    d.polygon([(224, 60), (292, 190), (246, 176), (246, 300), (202, 300), (202, 176), (156, 190)], fill=pale)
    text(d, (56, 88), "GNSS", 14, soft, "mm")
    s.put("gnss", done(im), None, .55, 0)
    for name, mark in (("compact", "C / 01"), ("camera", "C / 02"), ("utility", "U / 03"), ("hex_pro", "H / 06"),
                       ("vtol_pusher", "V / 05"), ("high_wing", "T / 01"), ("powered_glider", "G / 01")):
        im, d = picture("label_" + name, ink)
        d.rectangle((44, 40, 152, 58), fill=ochre)
        text(d, (11, 37), mark, 33, pale)
        text(d, (11, 67), "AERODT  /  SURVEY", 12, soft)
        s.put("label_" + name, done(im), None, .42, 0)
    for k in (1, 2):
        im, d = picture(f"battery_{k}", (30, 34, 37))
        text(d, (10, 22), f"BATTERY {k}", 19, pale)
        for i in range(4):
            d.rounded_rectangle((40 + i * 96, 176, 40 + i * 96 + 72, 200), 10, fill=(126, 201, 140) if i < 3 else (70, 78, 82))
        d.ellipse((560, 116, 672, 228), outline=soft, width=10)
        d.arc((592, 148, 640, 196), 300, 600, fill=pale, width=8)
        d.line((616, 140, 616, 170), fill=pale, width=8)
        d.line((40, 250, 520, 250), fill=(70, 78, 82), width=5)
        text(d, (10, 71), "LITHIUM ION", 11, soft)
        s.put(f"battery_{k}", done(im), None, .45, 0)
    for name, flip in (("cw", 1), ("ccw", -1)):          # as seen from above
        g = np.arange(80) + .5 - 40
        a, b = np.meshgrid(g, -g)
        r, ang = np.hypot(a, b), np.degrees(np.arctan2(b, a)) % 360          # counter-clockwise from the right
        band = (np.abs(r - 24) < 3.2) & (ang > 40) & (ang < 320)
        head = np.zeros_like(band)
        # arrow head at the end the propeller moves towards
        e = np.radians(320 if flip < 0 else 40)
        p, q = np.array([np.cos(e), np.sin(e)]) * 24, np.array([-np.sin(e), np.cos(e)]) * (1 if flip < 0 else -1)
        along = (a - p[0]) * q[0] + (b - p[1]) * q[1]
        side = np.abs((a - p[0]) * p[0] / 24 + (b - p[1]) * p[1] / 24)
        head = (along > -2) & (along < 13) & (side < (13 - along) * .72)
        mark = (band | head)[..., None]
        s.put(name, np.where(mark, np.array(pale) / 255, np.array([.20, .225, .24])), None, .5, 0)
    im, d = picture("caution", (240, 178, 52))
    d.polygon([(150, 40), (268, 268), (32, 268)], fill=(28, 32, 34))
    d.polygon([(150, 82), (232, 246), (68, 246)], fill=(240, 178, 52))
    d.line((150, 130, 150, 190), fill=(28, 32, 34), width=18)
    d.ellipse((140, 206, 160, 226), fill=(28, 32, 34))
    text(d, (78, 25), "PROPELLERS", 21, (28, 32, 34))
    text(d, (78, 53), "KEEP CLEAR", 21, (28, 32, 34))
    s.put("caution", done(im), None, .45, 0)
    im, d = picture("plate", (168, 174, 177))
    for box in ((24, 24, 936, 296),):
        d.rounded_rectangle(box, 18, outline=(80, 88, 92), width=6)
    text(d, (14, 20), "AERODT", 17, (40, 46, 50))
    text(d, (14, 42), "UNMANNED AIRCRAFT", 12, (40, 46, 50))
    text(d, (14, 60), "TYPE", 11, (70, 78, 82))
    d.line((190, 252, 560, 252), fill=(80, 88, 92), width=4)
    for i, ch in enumerate(np.random.default_rng(2).integers(0, 2, (13, 13))):
        for j, on in enumerate(ch):
            if on or i in (0, 12) and j % 2 == 0 or j == 0:
                d.rectangle((700 + j * 16, 52 + i * 16, 715 + j * 16, 67 + i * 16), fill=(40, 46, 50))
    s.put("plate", done(im), None, .36, .7)
    im, d = picture("ports", (38, 42, 45))   # rubber port cover, three ports named
    for x0, w, name in ((30, 250, "USB"), (320, 270, "LINK"), (630, 300, "SERVICE")):
        d.rounded_rectangle((x0, 60, x0 + w, 200), 40, outline=(18, 20, 22), width=12)
        text(d, ((x0 + w / 2) / 4, 64), name, 13, soft, "mm")
    s.put("ports", done(im), None, .75, 0)
    im, d = picture("release", (38, 42, 45))
    text(d, (30, 24), "RELEASE", 24, pale)
    d.polygon([(26, 96), (84, 56), (84, 136)], fill=ochre)
    s.put("release", done(im), None, .5, 0)
    im, d = picture("wing_walk", (236, 239, 239))
    text(d, (120, 40), "NO LIFT", 34, (150, 44, 34), "mm")
    s.put("wing_walk", done(im), None, .4, 0)
    im, d = picture("arrow", (52, 58, 62))
    d.polygon([(160, 40), (270, 170), (200, 170), (200, 280), (120, 280), (120, 170), (50, 170)], fill=ochre)
    s.put("arrow", done(im), None, .5, 0)
    n, m = 80, 144
    b = np.arange(n) * 6 / n
    f = b - np.floor(b)
    slot = np.where(f > .52, 1., 0.)[:, None] * np.ones((1, m))
    edge = np.minimum(np.arange(m), m - 1 - np.arange(m))[None, :] > 5
    slot = slot * edge
    s.put("vent", .30 * (1 - slot) + .02 * slot, (1 - slot) * 2.6 + (f * 2)[:, None] * (1 - slot), .6, 0, 1 - .75 * slot)
    return s


def encode(array, kind="JPEG", **options):
    im = Image.fromarray(np.uint8(np.clip(np.rint(array * 255), 0, 255)))
    out = io.BytesIO()
    im.save(out, kind, **options)
    return out.getvalue()


if __name__ == "__main__":
    s = draw()
    FOLDER.mkdir(exist_ok=True)
    jpeg = dict(quality=91, subsampling=0, optimize=True)
    files = {"base.jpg": encode(s.base, **jpeg), "normal.jpg": encode(s.normal(), **(jpeg | {"quality": 90})),
             "orm.jpg": encode(s.orm, **(jpeg | {"quality": 84})),
             "emit.png": encode(s.emit[4::8, 4::8], "PNG", optimize=True)}
    for name, raw in files.items():
        (FOLDER / name).write_bytes(raw)
        print(name, len(raw))
