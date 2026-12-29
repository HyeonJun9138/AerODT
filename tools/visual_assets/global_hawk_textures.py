"""Paints the Global Hawk's atlas from global_hawk_type.py: a light grey hull, pale wings, panel, door and control lines."""
import math

import numpy as np
from PIL import Image, ImageDraw

from global_hawk_type import ACCENT, AILERONS, CUT, FLAPS, RUDDERVATOR, SPOILERS

HULL, WING, KEEL, RADOME = (212, 216, 219), (228, 231, 233), (194, 199, 203), (232, 234, 234)
LINE, GAP, FAINT = (128, 135, 141), (74, 80, 86), (188, 194, 199)
SWATCH = {'white': WING, 'grey': (158, 164, 169), 'belly': KEEL, 'light': (214, 218, 221), 'red': (196, 30, 26), 'green': (18, 150, 74), 'lamp': (250, 250, 244), 'liner': (150, 155, 160), 'hull': HULL,
          'accent': tuple(int(ACCENT[i:i + 2], 16) for i in (1, 3, 5))}
SS = 3


class Brush:
    def __init__(self, atlas):
        self.a = atlas
        n = atlas.size * SS
        self.im = {k: Image.new('RGB', (n, n), c) for k, c in (('body', HULL), ('wing', WING))}
        self.d = {k: ImageDraw.Draw(i) for k, i in self.im.items()}

    def pix(self, chart, p):
        p = np.asarray(p, float)
        if chart != 'body':
            t, x, y = self.a.pixel(chart, p[:, 0], p[:, 1])
            return [(t, np.stack(np.broadcast_arrays(x, y), 1) * SS)]
        out = []
        for _, s0, s1, _, _ in self.a.rows:
            if p[:, 0].max() < s0 or p[:, 0].min() > s1:
                continue
            q = p.copy()
            q[:, 0] = np.clip(q[:, 0], s0, s1)
            out.append(('body', np.stack(self.a.pixel('body', q[:, 0], q[:, 1], s0)[1:], 1) * SS))
        return out

    def poly(self, chart, p, colour):
        for t, q in self.pix(chart, p):
            self.d[t].polygon([tuple(v) for v in q], fill=colour)

    def line(self, chart, p, width, colour, closed=False):
        """width in pixels of the finished picture."""
        p = np.asarray(p, float)
        if closed:
            p = np.concatenate([p, p[:1]])
        for t, q in self.pix(chart, p):
            self.d[t].line([tuple(v) for v in q], fill=colour, width=max(1, round(width * SS)), joint='curve')


def box(a0, a1, b0, b1, n=20):
    e = np.linspace(0, 1, n)
    return np.concatenate([np.stack([a0 + (a1 - a0) * e, 0 * e + b0], 1), np.stack([0 * e + a1, b0 + (b1 - b0) * e], 1),
                           np.stack([a1 + (a0 - a1) * e, 0 * e + b1], 1), np.stack([0 * e + a0, b1 + (b0 - b1) * e], 1)])


def rounded(c, half, r=.35, n=40):
    a = np.linspace(0, 2 * math.pi, n, endpoint=False)
    f = lambda v: np.sign(v) * np.abs(v) ** r
    return np.stack([c[0] + half[0] * f(np.cos(a)), c[1] + half[1] * f(np.sin(a))], 1)


def paint(craft, atlas):
    b = Brush(atlas)
    accent, hull = SWATCH['accent'], craft.hull
    t_at = lambda s, z: hull.t_at_z(s, z)
    # hull: a darker keel under one slim deep blue line at the widest line, the pale antenna dome over the nose
    (_, _, cut, _, _), (_, _, end, _, _) = atlas.rows
    s = np.r_[0, .012 * 1.25 ** np.arange(18), np.linspace(.7, 12.35, 160)]
    line = t_at(s, np.maximum(np.interp(s, (0, .15, .35, .62, 1.6, 3, 11, 12.35), (-.38, -.31, -.26, -.22, -.19, -.17, -.17, -.10)), hull.lines(s)[1]))
    for row in atlas.rows:
        s0, s1 = max(row[1], s[0]), min(row[2], s[-1])
        q = np.r_[s0, s[(s > s0) & (s < s1)], s1]
        edge = np.stack(atlas.pixel('body', q, np.interp(q, s, line), row[1])[1:], 1) * SS
        low = (row[3] + row[4] + 3) * SS
        b.d['body'].polygon([tuple(v) for v in edge] + [(edge[-1, 0] + 12, low), (edge[0, 0] - (12 if row[1] else 0), low)], fill=KEEL)
        b.d['body'].line([tuple(v) for v in edge], fill=accent, width=round(8 * SS))
    # the dome's joint: from the nose along the shoulder, up over the back behind the peak
    a = np.linspace(0, 1, 90)
    q = .10 + 4.27 * a
    z = np.interp(q, (.10, .35, .62, 1.4, 2.4, 3.3, 4.0, 4.37), (-.30, -.20, -.14, -.06, .10, .45, .90, 1.16))
    dome = np.stack([q, t_at(q, np.minimum(z, hull.lines(q)[0]))], 1)
    dome[-1, 1] = 0
    b.poly('body', np.concatenate([[[-.02, 0], [-.02, dome[0, 1]]], dome]), RADOME)
    b.line('body', dome, 1.8, LINE)
    t = np.linspace(0, 1, 40)
    for q in (1.30, 2.12, 4.62, 6.95, 9.45, 10.9, 12.2, 13.35):
        k = t if q > 4.4 else t[t > np.interp(q, dome[:, 0], dome[:, 1])]
        b.line('body', np.stack([np.full(len(k), q), k], 1), 1.0, FAINT if q in (1.30, 12.2) else LINE)
    for z in (-.42,):
        q = np.linspace(2.12, 12.0, 80)
        b.line('body', np.stack([q, t_at(q, np.full(80, z))], 1), .8, FAINT)
    for c, h in (((2.75, .56), (.40, .050)), ((3.70, .56), (.32, .050)), ((5.25, .50), (.44, .060)), ((8.35, .60), (.50, .040)), ((9.95, .60), (.34, .040)),
                 ((11.45, .58), (.30, .04))):
        b.line('body', rounded(c, h), 1.3, LINE, True)
        for i in (-1, 1):
            for j in (-1, 1):
                b.poly('body', rounded((c[0] + i * h[0] * .82, c[1] + j * h[1] * .74), (.012, .0035), 1, 10), LINE)
    for i in range(5):                                             # cooling louvres
        b.poly('body', rounded((5.05 + .11 * i, .36), (.034, .016), .3), GAP)
    # the radar's window under the wing's front
    q = np.linspace(0, 2 * math.pi, 60)
    s = 5.28 + 1.28 * np.sign(np.cos(q)) * np.abs(np.cos(q)) ** .5
    y = .62 * np.abs(np.sin(q)) ** .5
    b.poly('body', np.concatenate([np.stack([s[:30], hull.t_at_y(s[:30], y[:30], True)], 1), [[s[29], 1.01], [s[0], 1.01]]]), RADOME)
    b.line('body', np.stack([s[:30], hull.t_at_y(s[:30], y[:30], True)], 1), 1.8, LINE)
    # bay outlines
    for s0, s1, half in ((2.30, 3.72, .285), (7.72, 9.28, None)):
        q = np.linspace(s0, s1, 20)
        if half:
            b.line('body', np.concatenate([[[s0, 1]], np.stack([q, hull.t_at_y(q, half, True)], 1), [[s1, 1]]]), 2.2, GAP)
        else:
            lo, hi = hull.t_at_y(q, .16, True), hull.t_at_y(q, .61, True)
            b.line('body', np.concatenate([np.stack([q, lo], 1), np.stack([q, hi], 1)[::-1]]), 2.2, GAP, True)
    # nacelle: cowl joints and the hinge line on top
    v = np.linspace(0, 1, 60)
    for q in (7.95, 8.95, 10.35, 11.5):
        b.line('NA', np.stack([np.full(60, q), v], 1), 1.6, LINE)
    for q in (.30, .5, .70):
        b.line('NA', np.stack([np.linspace(7.95, 12.5, 60), np.full(60, q)], 1), 1.6 if q == .5 else 1.1, LINE)
    for m in (0, 1):
        for i in range(6):
            b.poly('NA', rounded((9.05 + .12 * i, abs(m - .36)), (.036, .022), .3), GAP)
        b.line('NA', rounded((11.0, abs(m - .33)), (.24, .035)), 1.2, LINE, True)
    # wing: spars, ribs, control gaps, the joint between inner and outer wing, a dark leading edge strip is left out
    end = craft.wing.length
    for side in 'UL':
        for piece, l0, l1 in (('0', 0, CUT), ('1', CUT, end)):
            c = 'W' + side + piece
            q = np.linspace(l0, l1, 60)
            for f, w, col in ((.085, 1.2, LINE), (.36, .8, FAINT), (.57, .8, FAINT)):
                b.line(c, np.stack([q, np.full(60, f)], 1), w, col)
            for r in np.arange(1.35, end, 1.42):
                if l0 < r < l1:
                    b.line(c, [(r, .085), (r, .57)], .8, FAINT)
            for r in (5.4, 12.0):
                if l0 < r < l1:
                    b.line(c, [(r, 0), (r, 1)], 1.8, LINE)
            for a0, a1, c0, c1 in FLAPS + AILERONS + (SPOILERS if side == 'U' else []):
                if l0 <= a0 and a1 <= l1:
                    rim = box(a0, a1, c0, c1)
                    b.poly(c, rim, tuple(k - 5 for k in WING))
                    b.line(c, rim[:60] if c1 < 1 else np.concatenate([rim[60:], rim[:40]]), 2.0, GAP, c1 < 1)
            if side == 'L':
                for r in np.arange(1.9, 18, 1.42):
                    if l0 < r < l1:
                        b.line(c, rounded((r + .15, .34), (.17, .075), 1), 1.0, FAINT, True)
        if side == 'U':                                            # the accent, a short band inside the tip
            b.poly('WU1', box(19.05, 19.32, -.02, 1.02), accent)
    end = atlas.tail_end
    for c in ('VU', 'VL'):
        x, y, w, h = (k * SS for k in atlas.box[c][1:])
        b.d['body'].rectangle([x - 6, y - 6, x + w + 6, y + h + 6], fill=WING)
        for lo, hi in ((2.95, end), (2.78, 2.86)):                 # slanted a little, sampled because the chart follows the chord
            v = np.linspace(-.02, 1.03, 30)
            top = np.full(30, end) if hi == end else hi + .14 * v
            side = np.linspace(lo + .14 * 1.03, top[-1], 30)
            b.poly(c, np.concatenate([np.stack([lo + .14 * v, v], 1), np.stack([side, np.full(30, 1.03)], 1), np.stack([top, v], 1)[::-1],
                                      np.stack([np.linspace(top[0], lo, 30), np.full(30, -.02)], 1)]), accent)
        q = np.linspace(0, end, 40)
        b.line(c, np.stack([q, np.full(40, .09)], 1), 1.1, LINE)
        a0, a1, c0, c1 = RUDDERVATOR
        rim = box(a0, a1, c0, c1)
        b.line(c, np.concatenate([rim[60:], rim[:40]]), 2.2, GAP)
        for r in (1.2, 2.2):
            b.line(c, [(r, .09), (r, c0)], .8, FAINT)
    for name in ('WF', 'VF'):
        _, x, y, w, h = atlas.box[name]
        b.d['body'].rectangle([(x - 2) * SS, (y - 2) * SS, (x + w + 2) * SS, (y + h + 2) * SS], fill=HULL)
    for name in atlas.NAMES:
        _, x, y, w, h = atlas.cell(name)
        b.d['body'].rectangle([x * SS, y * SS, (x + w + 4) * SS, (y + h) * SS], fill=SWATCH[name])
    n = atlas.size
    return {k: i.resize((n, n), Image.BOX) for k, i in b.im.items()}
