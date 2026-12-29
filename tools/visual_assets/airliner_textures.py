"""Paints the airliners' atlases: skin colours, door, window and panel lines, control surface gaps, one accent per type.

Everything is drawn from airliner_types.py, the same definition the mesh is cut from, at three times the size and averaged
down. A line gives its width in metres and is never thinner than a readable fraction of a pixel."""
import math

import numpy as np
from PIL import Image, ImageDraw

from airliner_types import Airliner, Atlas

WHITE, GREY, BELLY, LINE, FAINT = (236, 238, 239), (196, 201, 205), (190, 196, 201), (92, 99, 106), (208, 212, 215)
SWATCH = {'white': (WHITE, .34, 0), 'grey': (GREY, .42, 0), 'belly': (BELLY, .40, 0), 'accent': (None, .34, 0),
          'metal': ((204, 208, 212), .28, .22), 'hot': ((150, 143, 135), .42, .22), 'dark': ((52, 56, 61), .42, 0),
          'glass': ((24, 30, 37), .10, 0), 'blade': ((198, 199, 201), .34, .22), 'red': ((196, 30, 26), .2, 0),
          'green': ((18, 150, 74), .2, 0), 'lamp': ((250, 250, 244), .2, 0), 'liner': ((150, 155, 160), .55, 0), 'black': ((17, 19, 22), .6, 0)}


def hexrgb(h):
    return tuple(int(h[i:i + 2], 16) for i in (1, 3, 5))


def mix(a, b, k):
    return tuple(round(x + (y - x) * k) for x, y in zip(a, b))


class Painter:
    def __init__(self, plane, atlas, ss=3):
        self.p, self.a, self.ss = plane, atlas, ss
        n = atlas.size * ss
        self.im = {t: Image.new('RGB', (n, n), WHITE) for t in (('body', 'wing') if atlas.near else ('body',))}
        self.draw = {t: ImageDraw.Draw(i) for t, i in self.im.items()}
        self.gloss = Image.new('RGB', (n, n), (255, 92, 0)) if not atlas.near else None      # G roughness, B metal
        self.gdraw = ImageDraw.Draw(self.gloss) if self.gloss else None

    def box(self, chart, colour):
        if chart == 'body':
            for tex, _, _, y, h in self.a.rows:
                self.rect(tex, 0, y - 2, self.a.size, h + 4, colour)
        else:
            tex, x, y, w, h = self.a.box[chart]
            self.rect(tex, x - 2, y - 2, w + 4, h + 4, colour)

    def rect(self, tex, x, y, w, h, colour):
        s = self.ss
        self.draw[tex].rectangle([x * s, y * s, (x + w) * s, (y + h) * s], fill=colour)

    def pix(self, chart, pts, open_=False):
        pts = np.asarray(pts, float)
        if chart != 'body':
            tex, x, y = self.a.pixel(chart, pts[:, 0], pts[:, 1])
            return [(tex, np.stack(np.broadcast_arrays(x, y), 1) * self.ss)]
        out = []
        for tex, s0, s1, _, _ in self.a.rows:                    # a shape across two rows is drawn in both, clipped by the rows' edges
            if pts[:, 0].max() < s0 or pts[:, 0].min() > s1:
                continue
            q = pts.copy()
            if open_:
                q = q[(q[:, 0] > s0 - .4) & (q[:, 0] < s1 + .4)]
                if len(q) < 2 or np.ptp(np.clip(q, (s0, 0), (s1, 1)), axis=0).max() == 0:
                    continue
            q[:, 0] = np.clip(q[:, 0], s0, s1)
            _, x, y = self.a.pixel('body', q[:, 0], q[:, 1], s0)
            out.append((tex, np.stack([x, y], 1) * self.ss))
        return out

    def poly(self, chart, pts, colour, gloss=None):
        for tex, q in self.pix(chart, pts):
            q = [tuple(v) for v in q]
            self.draw[tex].polygon(q, fill=colour)
            if gloss and self.gdraw:
                self.gdraw.polygon(q, fill=gloss)

    def line(self, chart, pts, width, colour, closed=False, least=.8, row=None):
        """width in metres, turned into pixels by the length of the line itself on the skin."""
        pts = np.asarray(pts, float)
        if closed:
            pts = np.concatenate([pts, pts[:1]])
        found = self.pix(chart, pts, True)
        if row is not None:
            _, x, y = self.a.pixel('body', pts[:, 0], pts[:, 1], row)
            found = [('body', np.stack([x, y], 1) * self.ss)]
        for tex, q in found:
            w = max(least, width * self.scale(chart)) * self.ss
            q = [tuple(v) for v in q]
            self.draw[tex].line(q, fill=colour, width=max(1, round(w)), joint='curve')

    def scale(self, chart):
        """Pixels to a metre, the mean of the two directions."""
        a, p = self.a, self.p
        if chart == 'body':
            _, s0, s1, _, h = a.rows[1]
            return ((a.size - 6) / (s1 - s0) + h / (math.pi * p.body.W)) / 2
        _, _, _, w, h = a.box[chart]
        if chart in ('WU', 'WL'):
            return (w / a.wl + h / a.wc) / 2
        if chart == 'HT':
            return (w / a.hl + h / a.hc) / 2
        if chart == 'FN':
            return (w / (a.f1 - a.f0) + h / (a.fz1 - a.fz0)) / 2
        if chart == 'BF':
            return (w / (a.bf[1] - a.bf[0]) + h / (math.pi * p.body.W * 1.2)) / 2
        e = p.d['engines'][0]
        return (w / a.nl + h / (2 * math.pi * e['R'])) / 2


def seg(a, b, n=24):
    return np.stack([np.linspace(a[0], b[0], n), np.linspace(a[1], b[1], n)], 1)


def path(*pts, n=24):
    return np.concatenate([seg(p, q, n) for p, q in zip(pts[:-1], pts[1:])])


def paint(plane, atlas):
    d, b, P = plane.d, plane.body, Painter(plane, atlas)
    near, accent, accent2 = atlas.near, hexrgb(d['accent']), hexrgb(d['accent2'])
    SW = dict(SWATCH, accent=(accent, .34, 0))
    glass = SWATCH['glass'][0]
    L = b.length

    # ---- fuselage: white over a grey keel, a thin accent along the change of colour
    P.box('body', WHITE)
    s = np.r_[np.linspace(0, b.nose_s, 60) ** 1.0, np.linspace(b.nose_s, L - .1, 80)[1:]]
    middle = float(b.t_at_z(b.nose_s, b.B * .60))
    into = lambda q: np.clip(q, 0, 1) ** 2                       # the grey runs out to a point under the nose and under the tail
    tl = middle + (1 - middle) * np.maximum(into((b.nose_s * 1.05 - s) / (b.nose_s * .93)), into((s - b.tail_s + .5) / (L * .82 - b.tail_s + .5)))
    for tex, s0, s1, _, _ in atlas.rows:
        k = (s > s0) & (s < s1)
        ss = np.r_[s0, s[k], s1]
        tt = np.interp(ss, s, tl)
        P.poly('body', np.concatenate([np.stack([ss, tt], 1), [[s1, 1], [s0, 1]]]), BELLY)
        k = tt < .999
        P.line('body', np.stack([ss, tt], 1)[k], .055 * b.W / 1.975, accent, row=s0)
    joint = mix(WHITE, (0, 0, 0), .10)
    for f in (.075, .165, .30, .555, .665, .765, .86, .935):      # section joints
        P.line('body', seg((f * L, 0), (f * L, 1), 40), .016, joint, least=.5)
    P.line('body', seg((L * .165, .27), (L * .765, .27), 60), .012, joint, least=.4)          # crown skin lap joints
    P.line('body', seg((L * .165, .70), (L * .765, .70), 60), .012, mix(BELLY, (0, 0, 0), .10), least=.4)
    if near:                                                       # radome, its lightning strips, service hatches
        r = d['radome']
        P.line('body', seg((r, 0), (r, 1), 40), .022, mix(WHITE, LINE, .75))
        for t in (.12, .3, .5, .7, .88):
            P.line('body', seg((.12, t), (r - .1, t), 20), .010, FAINT)
        for f, z, w, h in ((.105, -.55, .55, .42), (.19, -.60, .42, .42), (.70, -.52, .60, .40)):
            P.line('body', plane.loop(f * L, z * b.W, w, h, 24, 9), .014, mix(WHITE, LINE, .55), closed=True)
    keel = lambda s, y: float(b.t_at_y(s, y, True))
    s0, s1, w = d['gear']['nose']                                  # nose gear doors: a pair either side of the keel, split across
    m = s0 + (s1 - s0) * .38
    dark = mix(BELLY, LINE, .85)
    P.line('body', [(q, keel(q, w)) for q in np.linspace(s0, s1, 20)], .022, dark)
    for q in (s0, m, s1):
        P.line('body', [(q, keel(q, y)) for y in np.linspace(w, .001, 10)], .022, dark)
    P.line('body', seg((s0, .998), (s1, .998)), .03, dark)

    # ---- doors: gap, a pale surround, sill plate, handle; windows and cockpit
    for s, w, h, z, kind in d['doors']:
        r = plane.loop(s, z + h / 2, w, h, 40, 11 if kind != 'III' else 8)
        P.line('body', plane.loop(s, z + h / 2, w + .10, h + .10, 40, 11), .035, mix(WHITE, LINE, .22), closed=True)
        P.line('body', r, .028, mix(LINE, (0, 0, 0), .15), closed=True)
        if kind != 'III':
            P.poly('body', plane.loop(s, z - .10, w * .96, .07, 12, 8), (160, 166, 171))
            if near:
                P.poly('body', plane.loop(s - w * .26, z + h * .52, .18, .07, 12, 5), (120, 127, 133))
                P.line('body', plane.loop(s, z + h * .5, w * .80, h * .90, 32, 9), .008, FAINT, closed=True)
    if d.get('mask'):                                              # the black surround of the A350's panes
        P.poly('body', plane.surround(.135 if near else .14), (17, 19, 22), (255, 40, 0))
    for c in d['cockpit']:
        P.poly('body', plane.pane(c, grow=.014 if near else .025), (62, 68, 74))
        P.poly('body', plane.pane(c), glass, (255, 26, 0))
    rim = mix(WHITE, LINE, .42)
    for w in plane.windows():
        s, z, ww, hh = w
        P.poly('body', plane.loop(s, z, ww + (.075 if near else .05), hh + (.075 if near else .05), 20), rim)
        P.poly('body', plane.loop(s, z, ww, hh, 20), glass if near else mix(glass, WHITE, .06), (255, 26, 0))

    # ---- wing to body fairing: main gear doors, panel joints
    P.box('BF', BELLY)
    f = plane.fairing
    if near or True:
        w_at = lambda s: float(f.frame(s)[0])
        t_of = lambda s, y: 1 - math.asin(min(1, (y / w_at(s))) ** (f.n / 2)) / math.pi
        s0, s1, w = d['gear']['main']
        w = min(w, f.w * .93)
        for y in ((.02, w) if b.W < 2.5 else (.02, w * .5, w)):
            P.line('BF', [(q, t_of(q, y)) for q in np.linspace(s0, s1, 30)], .03, dark)
        for q in ((s0, s1) if b.W < 2.5 else (s0, (s0 + s1) / 2, s1)):
            P.line('BF', [(q, t_of(q, y)) for y in np.linspace(.02, w, 24)], .03, dark)
        for k in (.17, .34, .84):
            q = f.s0 + (f.s1 - f.s0) * k
            P.line('BF', seg((q, .14), (q, 1), 30), .016, mix(BELLY, LINE, .35), least=.5)
        q = f.s0 + (f.s1 - f.s0) * .27                             # ram air inlet and outlet of the cooling packs
        P.poly('BF', [(q, t_of(q, .35 * f.w)), (q + .55, t_of(q, .35 * f.w)), (q + .55, t_of(q, .62 * f.w)), (q, t_of(q, .62 * f.w))], (45, 49, 54))

    wings(P, plane, near, accent)
    tails(P, plane, near, accent, accent2)

    # ---- nacelle, pylon, track fairings, root fillets
    P.box('NC', WHITE)
    e = d['engines'][0]
    N = lambda x: x * e['Lc'] / atlas.nl
    gap = mix(WHITE, LINE, .9)
    for x, w in ((.42, .024), (.70, .016)):
        P.line('NC', seg((N(x), 0), (N(x), 1), 60), w, gap if x == .42 else mix(WHITE, LINE, .5))
    for v in (.055, .5, .945):
        P.line('NC', seg((N(.09), v), (N(.995), v), 40), .022, gap)
    P.poly('NC', [(N(.965), 0), (N(1.0), 0), (N(1.0), 1), (N(.965), 1)], (150, 155, 160))
    if near:
        for v in (.36, .64):                                       # latch and drain hatches, reverser cascade edge
            P.line('NC', path((N(.18), v), (N(.30), v), (N(.30), v + .05), (N(.18), v + .05), (N(.18), v)), .012, mix(WHITE, LINE, .6))
        for v in (.44, .47, .53, .56):
            P.poly('NC', [(N(.50), v), (N(.53), v), (N(.53), v + .012), (N(.50), v + .012)], (120, 127, 133))
    P.box('PY', GREY)
    P.line('PY', path((.16, .55), (.9, .55)), .014, mix(GREY, LINE, .6))
    P.line('PY', path((.45, .05), (.45, .95)), .014, mix(GREY, LINE, .6))
    P.box('FT', GREY)
    P.line('FT', path((.52, 0), (.52, 1)), .02, mix(GREY, LINE, .9))
    P.box('WF', BELLY)
    P.box('HF', WHITE)

    # ---- plain finishes
    for name, (c, rough, metal) in SW.items():
        tex, x, y, w, h = atlas.cell(name)
        P.rect(tex, x, y, w, h, c)
        if P.gdraw:
            q = [v * P.ss for v in (x, y, x + w, y + h)]
            P.gdraw.rectangle(q, fill=(255, round(rough * 255), round(metal * 255)))
    n = atlas.size
    out = {t: i.resize((n, n), Image.BOX) for t, i in P.im.items()}
    return out, P.gloss.resize((n // 2, n // 2), Image.BOX) if P.gloss else None


def wings(P, plane, near, accent):
    d, w = plane.d, plane.wing
    P.box('WU', GREY)
    half = d['span'] / 2
    gap, soft = mix(GREY, (30, 34, 38), .80), mix(GREY, LINE, .55)
    at = lambda f: float(w.l_at_y(f * half)) if f * half < w.Y[-1] else w.length
    Lm, end = w.main, w.length + w.tip_e()
    # leading edge: slats a shade lighter, bare metal on the 737
    edge = (214, 217, 220) if d.get('polished_edge') else mix(GREY, WHITE, .45)
    for chart, c in (('WU', .165), ('WL', .085)):
        for a, b in d['slats']:
            a, b = at(a), min(at(b), Lm)
            P.poly(chart, np.concatenate([seg((a, 0), (b, 0)), seg((b, c), (a, c))]), edge)
            P.line(chart, seg((a, c), (b, c), 60), .022, gap)
            for q in (a, b):
                P.line(chart, seg((q, 0), (q, c)), .022, gap)
    if d['wing']['tip']:                                           # the tip device in the accent colour
        a = Lm + (w.length - Lm) * (.40 if d['wing']['tip']['cant'] > 50 else .55)
        for chart in ('WU', 'WL'):
            P.poly(chart, np.concatenate([path((a, -.02), (end, -.02), n=40), path((end, 1.2), (a, 1.2), n=40)]), accent)
            P.line(chart, seg((Lm, 0), (Lm, 1)), .016, soft, least=.5)
    roof = .705
    for a, b in d['spoilers']:
        a, b = at(a), at(b)
        P.line('WU', path((a, roof), (a, .565), (b, .565), (b, roof), n=30), .020, gap)
    for a, b in d['flaps']:
        a, b = at(a), at(b)
        P.line('WU', seg((a, roof), (b, roof), 60), .032, gap)
        P.line('WL', seg((a, .635), (b, .635), 60), .032, gap)
        for q in (a, b):
            P.line('WU', seg((q, roof), (q, 1)), .026, gap)
            P.line('WL', seg((q, .635), (q, 1)), .026, gap)
        if near:
            P.line('WU', seg((a, .86), (b, .86), 60), .012, soft)
    a, b = at(d['aileron'][0]), min(at(d['aileron'][1]), Lm - .05)
    for chart in ('WU', 'WL'):
        cuts = [a, b] if P.p.body.W < 2.5 else [a, (a + b) / 2, b]
        P.line(chart, seg((a, .745), (b, .745), 60), .030, gap)
        for q in cuts:
            P.line(chart, seg((q, .745), (q, 1)), .026, gap)
    # skin joints along the spars, tank access panels below, walkway mark by the root
    for chart in ('WU', 'WL'):
        P.line(chart, seg((at(.10), .24), (Lm, .24), 80), .010, soft, least=.35)
        P.line(chart, seg((at(.10), .55), (Lm, .55), 80), .010, soft, least=.35)
        for f in (.36, .62) if near else ():
            P.line(chart, seg((at(f), .17), (at(f), .56)), .010, soft, least=.35)
    if near:
        for q in np.linspace(at(.14), Lm * .96, int(Lm / .95)):
            t = np.linspace(0, 2 * math.pi, 17)
            c = float(np.interp(q, w.l, w.chord))
            P.line('WL', np.stack([q + .24 * np.cos(t), .40 + .13 / c * np.sin(t)], 1), .010, soft, least=.4)
        a, b = at(.125), at(.30)
        P.line('WU', path((a, .20), (b, .22), (b, .54), (a, .54)), .05, mix(GREY, (40, 44, 48), .55))


def tails(P, plane, near, accent, accent2):
    d, h, f = plane.d, plane.htp, plane.fin
    P.box('HT', GREY)
    gap, soft = mix(GREY, (30, 34, 38), .80), mix(GREY, LINE, .55)
    a, b = (k * h.main for k in d['htp']['elevator'])
    P.poly('HT', np.concatenate([seg((0, -.05), (h.main, -.05)), seg((h.main, .07), (0, .07))]), mix(GREY, WHITE, .5))
    P.line('HT', seg((a, .69), (b, .69), 50), .028, gap)
    for q in (a, b):
        P.line('HT', seg((q, .69), (q, 1)), .024, gap)
    P.line('HT', seg((0, .22), (h.main, .22), 50), .010, soft, least=.35)
    P.box('FN', WHITE)
    # accent: the fin above a rising line, with one lighter stripe under it
    s_at = lambda l, c: float(np.interp(l, f.l, f.le) + c * np.interp(l, f.l, f.chord))
    z = lambda k: f.Z[0] + k * (f.Z[-1] - f.Z[0])
    s0, s1 = P.a.f0, P.a.f1
    def rising(k0, k1):
        q = np.linspace(0, 1, 40)
        return np.stack([s0 + (s1 - s0) * q, z(k0) + (z(k1) - z(k0)) * q ** 1.5], 1)
    P.poly('FN', np.concatenate([rising(.18, .92), [[s1, P.a.fz1], [s0, P.a.fz1]]]), accent)
    P.poly('FN', np.concatenate([rising(.105, .845), rising(.145, .885)[::-1]]), accent2)
    a, b = (k * f.main for k in d['fin']['rudder'])
    a = max(a, float(plane.body.crown(s_at(1, .7), 0.)) - f.Z[0] + .10)
    line = mix(LINE, (0, 0, 0), .35)
    pt = lambda l, c: (s_at(l, c), f.Z[0] + l)
    P.line('FN', [pt(q, .685) for q in np.linspace(a, b, 30)], .028, line)
    for q in (a, b):
        P.line('FN', [pt(q, c) for c in np.linspace(.685, 1.0, 12)], .024, line)
    if near:
        P.line('FN', [pt(q, .16) for q in np.linspace(a, b, 30)], .010, mix(accent, (0, 0, 0), .18), least=.4)
