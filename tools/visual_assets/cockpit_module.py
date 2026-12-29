"""The one cockpit every AAM aircraft shares: painted, checked and ready to be fitted.

    python tools/visual_assets/cockpit_module.py PARTS.glb      # PARTS.glb from blender/cockpit_parts.py

writes models/visual_assets/cockpit_module/: parts.glb (the modelled geometry, kept so that nobody needs Blender to
build again), cockpit_module.glb (metres, origin at the NAV display, three materials), module.json (sizes and digests)
and visualization/web/cockpit_inceptor_mesh.js (the side-stick and thrust lever the page draws and moves).
fit_cockpit_module.py puts the module into an aircraft; `load()` and `add()` here are what it uses.
"""
from __future__ import annotations

import base64
import hashlib
import io
import json
import math
import sys
from pathlib import Path

import numpy as np
from PIL import Image

sys.path.insert(0, str(Path(__file__).resolve().parent))
import cockpit_layout as L  # noqa: E402
from cockpit_paint import CockpitPaint  # noqa: E402
from glb_scene import accessor, read_glb  # noqa: E402
from split_rotor_nodes import write_glb  # noqa: E402

ROOT = Path(__file__).resolve().parents[2]
HOME = ROOT / 'models/visual_assets/cockpit_module'
SCRIPT = ROOT / 'visualization/web/cockpit_inceptor_mesh.js'
TOOL = 'tools/visual_assets/cockpit_module.py'
STATIC = ('core', 'overhead', 'pedal_mount', 'pedestal', 'deck')
MATERIAL = {'hard': 'ck_panel', 'soft': 'ck_soft', 'glass': 'ck_screen'}
LIMIT = dict(triangles=30000, primitives=14)
# Tints of the soft parts by finish code, over the one grain texture (linear factors).
SOFT_TINT = {(26, 3): (1.0, 1.0, 1.0), (37, 0): (.42, .42, .43), (37, 1): (.62, .59, .56)}
# Same cabin floods as kp2a_interior_finish.CABIN_FLOODS, here in the module's metres.
FLOODS = (((-.6257, .3169, 0.0), 1.605, (1.0, .87, .73)), ((-.1496, -.1360, 0.0), .898, (.69, .83, 1.0)))

INK, DIM = (.90, .91, .88), (.66, .68, .68)
GLOW = (.34, .38, .32)
BOLD = 1.0


# ---------------------------------------------------------------- paint

SWATCH = {  # colour (sRGB), roughness, metal, glow
    'fascia': ((.272, .281, .292), .60, 0, 0), 'bezel': ((.128, .133, .140), .50, 0, 0), 'black': ((.082, .085, .090), .52, 0, 0),
    'metal': ((.560, .575, .590), .36, .42, 0), 'chrome': ((.800, .810, .825), .20, .50, 0), 'red': ((.700, .085, .065), .40, 0, 0),
    'yellow': ((.850, .660, .070), .44, 0, 0), 'lens': ((.900, .890, .840), .35, 0, .25), 'glass': ((.018, .021, .026), .07, 0, 0),
    'led': ((.360, .400, .392), .35, 0, .20), 'amber': ((.700, .450, .050), .35, 0, 0), 'warn': ((.600, .060, .050), .35, 0, 0),
    'brass': ((.640, .540, .330), .34, .40, 0), 'label': ((.780, .790, .770), .55, 0, 0), 'white': ((.880, .885, .860), .50, 0, .10),
    'rubber': ((.088, .089, .092), .84, 0, 0),
}


class Sheet:
    """A region of the atlas addressed in metres: x across, y up."""

    def __init__(self, paint, region, x0, x1, y0, y1, flip=False):
        self.p, self.box = paint, L.REGION[region]
        self.x0, self.x1, self.y0, self.y1, self.flip = x0, x1, y0, y1, flip
        self.k = self.box[2] / abs(x1 - x0)                       # pixels per metre

    def X(self, x): return self.box[0] + (x - self.x0) / (self.x1 - self.x0) * self.box[2]
    def Y(self, y):
        t = (y - self.y0) / (self.y1 - self.y0)
        return self.box[1] + (t if self.flip else 1 - t) * self.box[3]

    def fill(self, **kw):
        x, y, w, h = self.box
        self.p.rect(x - 2, y - 2, x + w + 2, y + h + 2, **kw)

    def rect(self, x, y, w, h, r=0.0, **kw):
        self.p.rect(self.X(x) - w / 2 * self.k, self.Y(y) - h / 2 * self.k, self.X(x) + w / 2 * self.k, self.Y(y) + h / 2 * self.k, radius=r * self.k, **kw)

    def frame(self, x, y, w, h, r, width=.0006, color=DIM):
        a, b = (x - w / 2, x + w / 2), (y - h / 2, y + h / 2)
        self.p.line([(self.X(i), self.Y(j)) for i, j in ((a[0], b[0]), (a[1], b[0]), (a[1], b[1]), (a[0], b[1]))], closed=True,
                    width=width * self.k, depth=.2, color=color, alpha=.9)

    def line(self, pts, width=.0006, color=DIM, depth=.2):
        self.p.line([(self.X(i), self.Y(j)) for i, j in pts], width=width * self.k, depth=depth, color=color, alpha=.95)

    def text(self, word, x, y, cap=.0042, color=INK, glow=GLOW, rotate=0):
        """`cap` is the height of the capitals in metres; built-in letters stand 0.72 of their size."""
        self.p.text(word, self.X(x), self.Y(y), size=max(8, int(round(cap * self.k / .72))), color=color, glow=glow, rotate=rotate)

    def ticks(self, x, y, r0, r1, angles, width=.0007, color=INK):
        for a in angles:
            c, s = math.sin(math.radians(a)), math.cos(math.radians(a))
            self.line([(x + r0 * c, y + r0 * s), (x + r1 * c, y + r1 * s)], width, color)


def face_sheet(p, region):
    a0, a1, b0, b1 = L.FACE[region]
    s = Sheet(p, region, b0, b1, a0, a1)
    s.fill(color=SWATCH['fascia'][0], rough=SWATCH['fascia'][1])
    return s


def key_cap(s, x, y, w, h, word='', bar=False, cap=.0044):
    s.rect(x, y, w, h, .0016, color=(.165, .171, .180), rough=.50)
    if word: s.text(word, x, y + (.0022 if bar else 0), cap)
    if bar: s.rect(x, y - h * .27, w * .42, .0016, .0006, color=(.190, .250, .205), rough=.4)


def paint(tilt=True):
    """The atlas. `tilt=False` leaves the words about tilting rotors off: an aircraft without them has no such page or switch."""
    p = CockpitPaint(L.ATLAS, L.ATLAS, SWATCH['fascia'][0], roughness=.58, seed=1229)
    M = L.M
    # guidance unit
    s = face_sheet(p, 'guide')
    for name, word in (('ap', 'AP'), ('hover', 'HOVER'), ('alt', 'ALT'), ('hdg', 'HDG')):
        a, b, w, h = (v * M for v in L.KEY[name])
        key_cap(s, b, a, w, h, word, True, .0050)
    for word, b in L.SELECTORS:
        s.text(word, b - .0238, L.SELECTOR_KNOB['a'], .0038)
        s.ticks(b, L.SELECTOR_KNOB['a'], .0112, .0132, (-135, -45, 0, 45, 135))
    s.line([(-.1045, .1160), (-.1045, .1500)], color=(.10, .105, .11), depth=.8)
    s.line([(.1985, .1160), (.1985, .1500)], color=(.10, .105, .11), depth=.8)
    # lamps and display dimmer; clock and panel dimmer
    s = face_sheet(p, 'lamps')
    w, h = L.WARNING['size']
    for a, words, lens, glow in zip(L.WARNING['a'], (('MASTER', 'WARNING'), ('MASTER', 'CAUTION')), ((.500, .050, .042), (.600, .385, .040)),
                                    ((.30, .02, .01), (.28, .17, 0))):
        s.rect(L.WARNING['b'], a, w + .004, h + .004, .004, color=lens, rough=.24)
        p.glow_rect(s.X(L.WARNING['b'] - w / 2), s.Y(a + h / 2), s.X(L.WARNING['b'] + w / 2), s.Y(a - h / 2), glow)
        for k, word in enumerate(words): s.text(word, L.WARNING['b'], a + .0052 - .0104 * k, .0054, (.98, .95, .86), glow)
    dials(s, L.KEY['dim'], 'DISPLAY')
    s = face_sheet(p, 'clock')
    dials(s, L.KEY['panel'], 'PANEL')
    s.text('CLOCK', L.CLOCK['b'], L.CLOCK['a'] + .0330, .0042)
    # display key rows: only the keys that do something carry a legend
    for name, words in (('pfd', {1: 'UNITS'}), ('nav', {}), ('system', {0: 'CAM', 1: 'EPU', 2: 'BATT', 3: 'TILT' if tilt else ''})):
        s = face_sheet(p, 'keys_' + name)
        s.fill(color=SWATCH['bezel'][0], rough=.46)
        for k, off in enumerate(L.SOFT_KEYS): key_cap(s, L.SCREEN_B[name] + off, -.0835 * M, .0300, .0150, words.get(k, ''))
    # switch unit
    s = face_sheet(p, 'low')
    s.text('STANDBY', L.STANDBY['b'], L.ROW_LOW[1] - .0120, .0038, DIM, None)
    for a, b, word, guarded in L.SWITCHES:
        s.text(word, b, a + .0232, .0040)
        if not guarded: s.text('ON', b, a - .0205, .0032, DIM)
    a, b, w, h = (v * M for v in L.KEY['test'])
    s.text('LAMP TEST', b, a + .0232, .0040)
    s.line([(-.3850, -.2030), (-.2060, -.2030)], color=(.10, .105, .11), depth=.8)
    overhead(p, tilt)
    consoles(p, tilt)
    # compass card, tread, parachute placard
    x, y, w, h = L.REGION['compass']
    p.rect(x, y, x + w, y + h, color=(.045, .046, .050), rough=.25)
    for k in range(-12, 13):
        cx = x + w / 2 + k * 40
        if not x + 8 < cx < x + w - 8: continue
        p.line([(cx, y + h - 26), (cx, y + h - (62 if k % 3 == 0 else 46))], width=2.2, depth=0, color=(.95, .95, .90), alpha=1)
        if k % 3 == 0:
            p.text(('N', '3', '6', 'E', '12', '15', 'S', '21', '24', 'W', '30', '33')[(k // 3) % 12], cx, y + 82, size=62, color=(.95, .95, .90), glow=(.12, .13, .11))
    p.line([(x + w / 2, y + 10), (x + w / 2, y + h - 10)], width=2.4, depth=0, color=(.93, .42, .12), alpha=1)
    x, y, w, h = L.REGION['tread']
    p.rect(x, y, x + w, y + h, color=SWATCH['rubber'][0], rough=.86)
    for k in range(12):
        yy = y + (k + .5) * h / 12
        p.rect(x + 8, yy - 4.2, x + w - 8, yy + 4.2, radius=4, color=(.150, .152, .156), rough=.74, height=2.4)
    chute(p)
    # finishes
    for name in L.SWATCHES:
        u, v = L.swatch(name)
        cx, cy = u * L.ATLAS, v * L.ATLAS
        colour, rough, metal, glow = SWATCH[name]
        p.rect(cx - 32, cy - 32, cx + 32, cy + 32, color=colour, rough=rough, metal=metal, ao=1.0)
        p.height[int(cy - 32):int(cy + 32), int(cx - 32):int(cx + 32)] = 0
        p.emit[int(cy - 32):int(cy + 32), int(cx - 32):int(cx + 32)] = np.asarray(colour) * glow
    return p


def dials(s, key, word):
    a, b = key[0] * L.M, key[1] * L.M
    s.text(word, b, a + .0232, .0042)
    s.ticks(b, a, .0150, .0174, (-132, -66, 0, 66, 132))


def overhead(p, tilt=True):
    o, M = L.OVERHEAD, L.M
    s = Sheet(p, 'overhead', -o['z'], o['z'], o['x'][0], o['x'][1], flip=True)
    s.fill(color=SWATCH['fascia'][0], rough=.58)
    aft, row = -.0245, L.OVERHEAD_ROW * M
    for _, word, z in L.OVERHEAD_LEVERS: s.text(word, z * M, aft, .0044)
    for _, word, z in L.OVERHEAD_KNOBS:
        s.text(word, z * M, aft, .0044)
        s.ticks(z * M, 0, .0125, .0145, range(-120, 121, 60 if word == 'FAN' else 40))
    for word, z in L.OVERHEAD_GUARDED: s.text(word, z * M, row + aft - .0010, .0040)
    for z0, z1, word in ((-.198, -.062, 'EXTERIOR LIGHTS'), (.062, .198, 'ENVIRONMENT')):
        s.text(word, (z0 + z1) / 2 * M, -.0425, .0040, DIM, None)
        s.line([(z0 * M, .0290), (z1 * M, .0290)], color=(.10, .105, .11), depth=.8)
    for z in (-.056, .056): s.line([(z * M, -.045), (z * M, .190)], color=(.10, .105, .11), depth=.8)
    for k, word in enumerate(('BATT TEMP', 'EPU FAIL', 'TILT FAIL' if tilt else '', 'SMOKE')):
        z = L.ANNUNCIATOR[k] * M
        s.rect(z, .126 * M, .043, .022, .002, color=(.120, .105, .070) if k < 3 else (.135, .070, .065), rough=.28)
        if word: s.text(word, z, .126 * M, .0036, (.62, .52, .34) if k < 3 else (.70, .42, .38), None)
    s.rect(.150 * M, .126 * M, .044, .030, .002, color=(.52, .052, .044), rough=.28)
    s.text('FIRE', .150 * M, .126 * M, .0062, (.98, .95, .86), (.28, .03, .02))
    # the window of the exterior lights' automatic return: the page shows and works it here (cockpit_fascia.js)
    s.rect(-.033 * M, .0009, .0500, .0232, .0022, color=(.115, .120, .128), rough=.5)
    s.rect(-.033 * M, .0009, .0478, .0212, .0016, color=(.012, .014, .016), rough=.16)
    placard(s, 0, .060 * M)


def placard(s, x, y):
    """Black and yellow band round the parachute's socket."""
    for k in range(20):
        a, b = math.radians(18 * k), math.radians(18 * k + 9)
        ring = [(r * math.cos(t), r * math.sin(t)) for r, t in ((.0395, a), (.0395, b), (.0325, b), (.0325, a))]
        s.p.polygon([(s.X(x + i), s.Y(y + j)) for i, j in ring], color=(.84, .66, .06), rough=.4)
    s.text('PARACHUTE', x, y - .0530 if s.flip else y + .0530, .0052, (.95, .30, .22), (.28, .04, .03))
    s.text('PULL', x, y - .0455 if s.flip else y + .0455, .0040, (.95, .30, .22), (.28, .04, .03))


def chute(p):
    (tx, ty), (hx, hy) = L.CHUTE['head']
    span, w = math.hypot(tx - hx, ty - hy) - .008, 2 * L.CHUTE['half'] - .020
    s = Sheet(p, 'chute', -w / 2, w / 2, -span / 2, span / 2)
    s.fill(color=SWATCH['fascia'][0], rough=.58)
    for k in range(20):
        a, b = math.radians(18 * k), math.radians(18 * k + 9)
        ring = [(r * math.cos(t), -.007 + r * math.sin(t)) for r, t in ((.0365, a), (.0365, b), (.0325, b), (.0325, a))]
        s.p.polygon([(s.X(i), s.Y(j)) for i, j in ring], color=(.84, .66, .06), rough=.4)
    s.text('PARACHUTE', 0, .0378, .0050, (.95, .30, .22), (.28, .04, .03))


def consoles(p, tilt=True):
    top = {}
    for side, units in L.UNITS.items():
        for name, (x0, x1) in units.items():
            z = L.UNIT_Z if side > 0 else (-L.UNIT_Z[1], -L.UNIT_Z[0])
            s = top[name] = Sheet(p, name, z[0], z[1], x0, x1)
            s.fill(color=SWATCH['fascia'][0], rough=.58)
    s = top['stick']
    s.text('FLIGHT CONTROL', .4350, -.4675, .0040)
    s = top['thrust']
    cx = L.THROTTLE[0]
    for word, dx in (('MAX', .0330), ('HOVER', .0), ('IDLE', -.0340)): s.text(word, -.4810, cx + dx, .0042)
    s.text('THRUST', -.4810, cx + .0780, .0046)
    s.rect(-.4810, cx - .0700, .0400, .0200, .0015, color=(.024, .034, .036), rough=.12)
    s = top['brake']
    a, b = L.UNITS[-1]['brake']
    s.text('PARK BRAKE', -.4700, b - .0095, .0038)
    if tilt:
        s.text('TILT MODE', -.3990, a + .0540, .0038)
        s.text('EMER TILT', -.4490, a + .0540, .0038)
    s.text('AUTO', -.3990, a + .0085, .0032, DIM)
    s = top['radio']
    a, b = L.UNITS[1]['radio']
    keys = ('CLR', '0', 'ENT', '7', '8', '9', '4', '5', '6', '1', '2', '3')
    for i in range(4):
        for j in range(3): key_cap(s, .4000 + .0215 * j, a + .0170 + .0190 * i, .0170, .0145, keys[3 * i + j], cap=.0048 if i else .0040)
    s.text('ENTRY', .4215, a + .0880, .0038)
    s.text('CURSOR', .4135, b - .0115, .0038)
    s.text('RANGE', .4870, b - .0400, .0034, INK, GLOW, 90)
    s.text('SELECT', .4870, b - .0680, .0034, INK, GLOW, 90)


def grain(n=256):
    """Leather grain that repeats without a seam: noise shaped in its own spectrum."""
    rng = np.random.default_rng(77)
    f = np.fft.fft2(rng.standard_normal((n, n)))
    k = np.hypot(*np.meshgrid(np.fft.fftfreq(n) * n, np.fft.fftfreq(n) * n))
    h = np.real(np.fft.ifft2(f * np.exp(-((k - 26) / 13) ** 2)))
    h = np.abs(h / h.std())                                         # creases between pebbles
    h = np.clip(h, 0, 1.3) / 1.3
    gx, gy = np.roll(h, -1, 1) - np.roll(h, 1, 1), np.roll(h, -1, 0) - np.roll(h, 1, 0)
    normal = np.stack([-gx * .55, gy * .55, np.ones_like(h)], -1)
    normal /= np.linalg.norm(normal, axis=-1, keepdims=True)
    tone = .185 * (.86 + .20 * h)
    base = np.stack([tone * .985, tone * 1.005, tone * 1.04], -1)
    return base, normal


def jpeg(rgb, size=None, quality=88):
    im = Image.fromarray(np.uint8(np.rint(np.clip(rgb, 0, 1) * 255)))
    if size and im.size != (size, size): im = im.resize((size, size), Image.LANCZOS)
    out = io.BytesIO()
    im.save(out, 'JPEG', quality=quality, subsampling=0 if quality >= 90 else 2, optimize=True)
    return out.getvalue()


def pictures(tilt=True):
    p = paint(tilt)
    h = p.height
    gy, gx = np.gradient(h)
    n = np.stack([-gx, gy, np.ones_like(h)], -1)
    n /= np.linalg.norm(n, axis=-1, keepdims=True)
    base, normal = grain()
    return {'panel_base': jpeg(p.color, quality=90), 'panel_normal': jpeg(n * .5 + .5, 1024, 90),
            'panel_orm': jpeg(np.stack([np.clip(p.ao, 0, 1), np.clip(p.rough, .04, 1), p.metal], -1), 1024, 86),
            'panel_emit': jpeg(p.emit, 1024, 86), 'soft_base': jpeg(base, quality=88), 'soft_normal': jpeg(normal * .5 + .5, quality=90)}


# ---------------------------------------------------------------- geometry

def flood(p, n):
    light = np.zeros_like(p, dtype=float)
    for origin, radius, colour in FLOODS:
        ray = np.asarray(origin) - p
        d = np.linalg.norm(ray, axis=1)
        t = np.clip(d / radius, 0, 1)
        light += ((1 - t * t * (3 - 2 * t)) * (.25 + np.maximum(0, (n * ray).sum(1) / np.maximum(d, 1e-8))))[:, None] * colour
    return np.uint8(np.rint(255 * np.c_[1 - np.clip(light / 2, 0, 1), np.ones(len(p))]))


def tangents(p, n, uv, f):
    """One tangent per vertex. The exporter has split every seam of the charts, so the corners agree."""
    a, b, c = (p[f[:, i]] for i in range(3))
    ua, ub, uc = (uv[f[:, i]].astype(float) for i in range(3))
    e1, e2, d1, d2 = b - a, c - a, ub - ua, uc - ua
    det = d1[:, 0] * d2[:, 1] - d2[:, 0] * d1[:, 1]
    ok = np.abs(det) > 1e-14
    r = np.where(ok, 1 / np.where(ok, det, 1), 0)[:, None]
    t, s = (e1 * d2[:, 1:] - e2 * d1[:, 1:]) * r, (e2 * d1[:, :1] - e1 * d2[:, :1]) * r
    T, S = np.zeros_like(p, dtype=float), np.zeros_like(p, dtype=float)
    for i in range(3): np.add.at(T, f[:, i], t); np.add.at(S, f[:, i], s)
    T -= n * (n * T).sum(1, keepdims=True)
    size = np.linalg.norm(T, axis=1)
    flat = size < 1e-9                                               # plain finishes have no chart: any tangent does
    axis = np.eye(3)[np.argmin(np.abs(n[flat]), axis=1)]
    T[flat] = np.cross(axis, n[flat]); size[flat] = np.linalg.norm(T[flat], axis=1)
    T /= size[:, None]
    # glTF's V runs down the picture, so the bitangent is the one against S.
    hand = np.where((np.cross(n, T) * S).sum(1) > 0, 1.0, -1.0)
    return np.c_[T, np.where(flat, 1.0, hand)].astype(np.float32)


def parts(path):
    """{group: {hard|soft|glass: columns}} of the Blender export, in the module's metres."""
    doc, blob = read_glb(Path(path))
    out = {}
    for node in doc['nodes']:
        if 'mesh' not in node: continue
        if any(k in node for k in ('matrix', 'rotation', 'scale')) or any(node.get('translation', ())): raise ValueError(node['name'] + ': the module is modelled in place')
        group, _, kind = node['name'].partition('__')
        prim, = doc['meshes'][node['mesh']]['primitives']
        at = {k: accessor(doc, blob, v) for k, v in prim['attributes'].items()}
        f = accessor(doc, blob, prim['indices']).reshape(-1, 3).astype(np.int64)
        p, n = at['POSITION'].astype(float), at['NORMAL'].astype(float)
        n /= np.maximum(np.linalg.norm(n, axis=1, keepdims=True), 1e-9)
        a, b, c = (p[f[:, i]] for i in range(3))
        area = np.linalg.norm(np.cross(b - a, c - a), axis=1)
        f = f[area > 1e-13]
        tag = np.rint(at['TEXCOORD_1'])
        shade = at.get('COLOR_0', np.ones((len(p), 4)))[:, :3].astype(float)
        if kind == 'soft':
            shade = shade * np.array([SOFT_TINT[int(-x), int(y)] for x, y in tag])
        out.setdefault(group, {})[kind] = dict(
            POSITION=p.astype(np.float32), NORMAL=n.astype(np.float32), TANGENT=tangents(p, n, at['TEXCOORD_0'], f),
            TEXCOORD_0=at['TEXCOORD_0'].astype(np.float32), TEXCOORD_1=tag.astype(np.float32),
            COLOR_0=np.uint8(np.rint(255 * np.clip(np.c_[shade, np.ones(len(p))], 0, 1))), COLOR_1=flood(p, n), faces=f)
    return out


CODE = {'float32': 5126, 'uint8': 5121, 'uint16': 5123, 'uint32': 5125}


def put(doc, blob, values, target, normalized=False, bounds=False):
    values = np.ascontiguousarray(values)
    blob.extend(b'\0' * (-len(blob) % 4))
    doc['bufferViews'].append({'buffer': 0, 'byteOffset': len(blob), 'byteLength': values.nbytes, 'target': target})
    blob.extend(values.tobytes())
    rows = values.reshape(len(values), -1)
    record = {'bufferView': len(doc['bufferViews']) - 1, 'componentType': CODE[values.dtype.name], 'count': len(rows),
              'type': {1: 'SCALAR', 2: 'VEC2', 3: 'VEC3', 4: 'VEC4'}[rows.shape[1]]}
    if normalized: record['normalized'] = True
    if bounds: record |= {'min': rows.min(0).tolist(), 'max': rows.max(0).tolist()}
    doc['accessors'].append(record)
    return len(doc['accessors']) - 1


def add(doc, blob, columns, materials, tags=True):
    """Primitives for {kind: columns}; `tags` keeps the finish codes only the KP-2A's own shader reads."""
    prims = []
    for kind in ('hard', 'soft', 'glass'):
        if kind not in columns: continue
        c = columns[kind]
        at = {}
        for name in ('POSITION', 'NORMAL', 'TANGENT', 'TEXCOORD_0', 'TEXCOORD_1', 'COLOR_0', 'COLOR_1'):
            if name == 'TEXCOORD_1' and not tags or name == 'TANGENT' and kind == 'glass': continue
            at[name] = put(doc, blob, c[name], 34962, name.startswith('COLOR'), name == 'POSITION')
        f = c['faces'].reshape(-1)
        prims.append({'attributes': at, 'indices': put(doc, blob, f.astype(np.uint16 if len(c['POSITION']) < 65536 else np.uint32), 34963),
                      'material': materials[kind], 'mode': 4})
    return prims


def join(groups):
    """{group: {kind: columns}} -> {kind: columns} in one draw each."""
    out = {}
    for kind in ('hard', 'soft', 'glass'):
        some = [g[kind] for g in groups if kind in g]
        if not some: continue
        base = np.cumsum([0] + [len(s['POSITION']) for s in some])
        out[kind] = {k: np.concatenate([s[k] for s in some]) for k in some[0] if k != 'faces'}
        out[kind]['faces'] = np.concatenate([s['faces'] + b for s, b in zip(some, base)])
    return out


def add_materials(doc, blob, images):
    """The module's three materials and six pictures, once per file."""
    known = {m.get('name'): i for i, m in enumerate(doc.setdefault('materials', []))}
    if all(MATERIAL[k] in known and 'aerodt_cockpit' in doc['materials'][known[MATERIAL[k]]].get('extras', {}) for k in MATERIAL):
        return {k: known[v] for k, v in MATERIAL.items()}
    for key in ('images', 'textures', 'samplers'): doc.setdefault(key, [])
    doc['samplers'].append({'magFilter': 9729, 'minFilter': 9987, 'wrapS': 10497, 'wrapT': 10497})
    sampler, tex = len(doc['samplers']) - 1, {}
    for name, data in images.items():
        blob.extend(b'\0' * (-len(blob) % 4))
        doc['bufferViews'].append({'buffer': 0, 'byteOffset': len(blob), 'byteLength': len(data)})
        blob.extend(data)
        doc['images'].append({'name': 'cockpit_' + name, 'mimeType': 'image/jpeg', 'bufferView': len(doc['bufferViews']) - 1})
        doc['textures'].append({'sampler': sampler, 'source': len(doc['images']) - 1})
        tex[name] = {'index': len(doc['textures']) - 1}
    extras = {'aerodt_cockpit': L.VERSION}
    out = {}
    for kind, spec in (
            ('hard', {'pbrMetallicRoughness': {'baseColorTexture': tex['panel_base'], 'metallicRoughnessTexture': tex['panel_orm']},
                      'normalTexture': tex['panel_normal'], 'occlusionTexture': tex['panel_orm'], 'emissiveTexture': tex['panel_emit'],
                      'emissiveFactor': [1.0, 1.0, 1.0]}),
            ('soft', {'pbrMetallicRoughness': {'baseColorTexture': tex['soft_base'], 'metallicFactor': 0.0, 'roughnessFactor': .80},
                      'normalTexture': {**tex['soft_normal'], 'scale': .8}}),
            ('glass', {'pbrMetallicRoughness': {'baseColorFactor': [.0035, .0042, .0056, 1.0], 'metallicFactor': 0.0, 'roughnessFactor': .09}})):
        doc['materials'].append({'name': MATERIAL[kind], **spec, 'extras': extras})
        out[kind] = len(doc['materials']) - 1
    return out


# ---------------------------------------------------------------- the inceptors, for the page

INCEPTORS = ('stick_base', 'stick_grip', 'throttle_base', 'throttle_grip')


def inceptor_script(groups):
    """Positions in tenths of a millimetre, normals in 127ths, colours as they are shown: one line of base64 per part."""
    lines = []
    size = {}
    colours = {}
    for name in L.SWATCHES: colours[tuple(np.round(L.swatch(name), 4))] = SWATCH[name][0]
    for group in INCEPTORS:
        c = groups[group]['hard']
        tone = np.array([colours[tuple(np.round(uv, 4))] for uv in c['TEXCOORD_0'].astype(float)])
        shade = (c['COLOR_0'][:, :3] / 255.0) ** (1 / 2.2)               # occlusion is linear, page colours are not
        rgb = np.uint8(np.rint(255 * np.clip(tone * 1.10 * shade, 0, 1)))
        p = np.rint(c['POSITION'] * 10000).astype('<i2')
        rows = np.zeros((len(p), 12), np.uint8)
        rows[:, 0:6] = p.view(np.uint8).reshape(-1, 6)
        rows[:, 6:9] = np.rint(c['NORMAL'] * 127).astype(np.int8).view(np.uint8)
        rows[:, 9:12] = rgb
        # local axes of the page: x right, y up, z toward the pilot; the module's are x forward, y up, z right
        q = np.stack([p[:, 2], p[:, 1], -p[:, 0]], 1).astype('<i2')
        m = np.rint(np.stack([c['NORMAL'][:, 2], c['NORMAL'][:, 1], -c['NORMAL'][:, 0]], 1) * 127).astype(np.int8)
        rows[:, 0:6], rows[:, 6:9] = q.view(np.uint8).reshape(-1, 6), m.view(np.uint8)
        f = c['faces'].astype('<u2')
        size[group] = (len(p), len(f))
        lines.append(f"  {group}: ['{base64.b64encode(rows.tobytes()).decode()}',\n    '{base64.b64encode(f.tobytes()).decode()}'],")
    head = (f"// Side-stick and thrust lever modelled in Blender (tools/visual_assets/blender/cockpit_parts.py), written by\n"
            f"// {TOOL}: do not edit. Each part is [vertices, triangles] in base64, a vertex being\n"
            f"// three int16 of 0.1 mm, three int8 of a normal and three uint8 of colour. Origin at the control's own pivot;\n"
            f"// x to the right, y up, z toward the pilot.\n")
    return head + f"export const VERSION = '{L.VERSION}';\nexport const INCEPTOR_PARTS = Object.freeze({{\n" + '\n'.join(lines) + '\n});\n', size


# ---------------------------------------------------------------- the pinned module

def load():
    """({group: {kind: columns}}, images, record) of the pinned module."""
    record = json.loads((HOME / 'module.json').read_text(encoding='utf-8'))
    path = HOME / 'cockpit_module.glb'
    if hashlib.sha256(path.read_bytes()).hexdigest() != record['sha256']: raise ValueError('cockpit_module.glb is not the one its record names')
    doc, blob = read_glb(path)
    groups = {}
    for node in doc['nodes']:
        if 'mesh' not in node: continue
        for prim in doc['meshes'][node['mesh']]['primitives']:
            kind = next(k for k, v in MATERIAL.items() if doc['materials'][prim['material']]['name'] == v)
            c = {}
            for k, i in prim['attributes'].items():
                c[k] = raw(doc, blob, i)
            c['faces'] = raw(doc, blob, prim['indices']).reshape(-1, 3).astype(np.int64)
            if kind == 'glass': c['TANGENT'] = np.zeros((len(c['POSITION']), 4), np.float32)
            groups.setdefault(node['name'], {})[kind] = c
    images = {}
    for image in doc['images']:
        view = doc['bufferViews'][image['bufferView']]
        images[image['name'].removeprefix('cockpit_')] = bytes(blob[view['byteOffset']:view['byteOffset'] + view['byteLength']])
    return groups, images, record


def raw(doc, blob, index):
    """An accessor in the type it is stored in (glb_scene.accessor turns normalised bytes into floats)."""
    a = doc['accessors'][index]; v = doc['bufferViews'][a['bufferView']]
    dtype = {5126: '<f4', 5121: 'u1', 5123: '<u2', 5125: '<u4'}[a['componentType']]
    n = {'SCALAR': 1, 'VEC2': 2, 'VEC3': 3, 'VEC4': 4}[a['type']]
    return np.frombuffer(blob, dtype, a['count'] * n, v.get('byteOffset', 0) + a.get('byteOffset', 0)).reshape(-1, n).copy()


def build(source, home=HOME, script=SCRIPT):
    home.mkdir(parents=True, exist_ok=True)
    source = Path(source)
    data = source.read_bytes()
    groups = parts(source)
    images = pictures()
    doc = {'asset': {'version': '2.0', 'generator': f'AerODT {TOOL}'}, 'scene': 0, 'scenes': [{'nodes': []}], 'nodes': [], 'meshes': [],
           'accessors': [], 'bufferViews': [], 'buffers': [{'byteLength': 0}]}
    blob = bytearray()
    materials = add_materials(doc, blob, images)
    count = {}
    for name in STATIC:
        doc['meshes'].append({'name': name, 'primitives': add(doc, blob, groups[name], materials)})
        doc['nodes'].append({'name': name, 'mesh': len(doc['meshes']) - 1})
        doc['scenes'][0]['nodes'].append(len(doc['nodes']) - 1)
        count[name] = sum(len(c['faces']) for c in groups[name].values())
    text, size = inceptor_script(groups)
    if source.resolve() != (home / 'parts.glb').resolve(): (home / 'parts.glb').write_bytes(data)
    write_glb(home / 'cockpit_module.glb', doc, blob)
    raw_glb = (home / 'cockpit_module.glb').read_bytes()
    record = {'version': L.VERSION, 'tool': TOOL, 'model': 'tools/visual_assets/blender/cockpit_parts.py',
              'units': 'metres; origin at the NAV display; +x forward, +y up, +z right', 'sha256': hashlib.sha256(raw_glb).hexdigest(),
              'bytes': len(raw_glb), 'parts_sha256': hashlib.sha256(data).hexdigest(),
              'inceptor_script_sha256': hashlib.sha256(text.encode()).hexdigest(), 'triangles': count,
              'inceptor_triangles': {k: v[1] for k, v in size.items()}, 'draws_when_fitted': 3,
              'pictures': {k: len(v) for k, v in images.items()}}
    if sum(count[k] for k in ('core', 'overhead')) > LIMIT['triangles']: raise ValueError(f'over the triangle budget: {count}')
    (home / 'module.json').write_bytes((json.dumps(record, indent=1) + '\n').encode())
    script.write_bytes(text.encode())
    return record


if __name__ == '__main__':
    if len(sys.argv) != 2: raise SystemExit(__doc__)
    print(json.dumps(build(sys.argv[1]), indent=1))
