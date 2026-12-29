"""The five airliners of the library as numbers: published dimensions, body lines, wing planforms, features and atlases.

Pure numpy, read by the Blender kit (blender/airliner_parts.py) that makes the geometry and by airliner_textures.py that
paints it, so that a door line, a window and the mesh under them come from one definition.

Design frame, metres: s aft from the nose tip, Y to starboard, Z up from the fuselage reference axis. The files' frame is
x = nose_x - s, y = Z, z = Y (nose +X, up +Y). Lengths, spans, heights, fuselage sections, fan diameters and tailplane
spans are the types' published figures. Nose profiles, cockpit panes, door sills and window lines follow the side, front and
plan views in the types' airport planning documents and published drawings; the rest is drawn here, not taken from a model.
"""
import math

import numpy as np


# ---------------------------------------------------------------- curves

def spline(x, y, d0=None, d1=None):
    """C2 cubic through the points; end slopes d0, d1 or natural ends. Returns a function."""
    x, y = np.asarray(x, float), np.asarray(y, float)
    n, h = len(x), np.diff(np.asarray(x, float))
    a, r = np.zeros((n, n)), np.zeros(n)
    for i in range(1, n - 1):
        a[i, i - 1:i + 2] = h[i - 1], 2 * (h[i - 1] + h[i]), h[i]
        r[i] = 6 * ((y[i + 1] - y[i]) / h[i] - (y[i] - y[i - 1]) / h[i - 1])
    a[0, 0] = a[-1, -1] = 1
    if d0 is not None:
        a[0, :2], r[0] = (2 * h[0], h[0]), 6 * ((y[1] - y[0]) / h[0] - d0)
    if d1 is not None:
        a[-1, -2:], r[-1] = (h[-1], 2 * h[-1]), 6 * (d1 - (y[-1] - y[-2]) / h[-1])
    m = np.linalg.solve(a, r)

    def f(q):
        q = np.asarray(q, float)
        i = np.clip(np.searchsorted(x, q, side='right') - 1, 0, n - 2)
        t, k = q - x[i], h[i]
        return (y[i] + t * ((y[i + 1] - y[i]) / k - k * (2 * m[i] + m[i + 1]) / 6)
                + t * t * m[i] / 2 + t ** 3 * (m[i + 1] - m[i]) / (6 * k))
    return f


def smooth(x):
    x = np.clip(x, 0, 1)
    return x * x * (3 - 2 * x)


def section(x, t, camber, tail=.0035):
    """Upper and lower heights of an aft-loaded section of unit chord; blunt trailing edge."""
    x = np.asarray(x, float)
    th = 5 * t * (.2969 * np.sqrt(x) - .1260 * x - .3300 * x ** 2 + .2530 * x ** 3 - .0939 * x ** 4) + tail * x
    line = camber * (1.5 * np.sin(math.pi * x ** 1.7) * .62 - .35 * np.sin(math.pi * x) * (1 - x))
    return line + th, line - th


# ---------------------------------------------------------------- fuselage

TAIL_F = (0, .115, .27, .42, .57, .73, .88, 1)
TAIL_BOT = (0, .042, .160, .330, .520, .712, .885, 1)
TAIL_TOP = (0, .004, .040, .135, .310, .560, .820, 1)
TAIL_HW = (1, .975, .890, .755, .580, .375, .195, .085)


class Body:
    """A fuselage: crown, keel and half width along s, joined by a superellipse section. t runs crown (0) to keel (1)."""

    def __init__(self, d):
        self.length, self.n = d['length'], d.get('n', 2.0)
        s, top, bot, hw = (np.array(c, float) for c in zip(*d['nose']))
        self.nose_s, self.tail_s = s[-1], d['tail_s']
        q = np.sqrt(s)
        self._nose = [spline(q, v, None, 0) for v in (top, bot, hw)]
        T, B, W = top[-1], bot[-1], hw[-1]
        self.T, self.B, self.W = T, B, W
        zt, zb, _ = d['tail_end']
        f = np.array(TAIL_F)
        self._tail = [spline(f, T + (zt - T) * np.array(TAIL_TOP), 0),
                      spline(f, B + (zb - B) * np.array(TAIL_BOT), 0),
                      spline(f, W * np.array(TAIL_HW), 0)]
        self.k = d.get('waist', .5)

    def lines(self, s):
        s = np.asarray(s, float)
        q, f = np.sqrt(np.clip(s, 0, self.nose_s)), np.clip((s - self.tail_s) / (self.length - self.tail_s), 0, 1)
        nose, tail = [g(q) for g in self._nose], [g(f) for g in self._tail]
        out = [np.where(s < self.nose_s, a, np.where(s > self.tail_s, b, c))
               for a, b, c in zip(nose, tail, (self.T, self.B, self.W))]
        out[2] = np.maximum(out[2], 0)
        return out

    def frame(self, s):
        top, bot, hw = self.lines(s)
        zc = bot + (top - bot) * self.k
        return zc, top - zc, zc - bot, hw

    def point(self, s, t):
        zc, up, dn, hw = self.frame(s)
        a = math.pi * np.asarray(t, float)
        e, c, k = 2 / self.n, np.cos(a), np.sin(a)
        z = zc + np.where(c > 0, up, dn) * np.sign(c) * np.abs(c) ** e
        return np.stack(np.broadcast_arrays(np.asarray(s, float), hw * np.sign(k) * np.abs(k) ** e, z), -1)

    def t_at_z(self, s, z):
        zc, up, dn, _ = self.frame(s)
        r = np.clip((z - zc) / np.maximum(np.where(z > zc, up, dn), 1e-9), -1, 1)      # the nose tip has no height
        return np.arccos(np.sign(r) * np.abs(r) ** (self.n / 2)) / math.pi

    def t_at_y(self, s, y, below=False):
        _, _, _, hw = self.frame(s)
        t = np.arcsin(np.clip(np.asarray(y, float) / hw, 0, 1) ** (self.n / 2)) / math.pi
        return 1 - t if below else t

    def side(self, s, z):
        """Half width at height z (0 outside the section)."""
        zc, up, dn, hw = self.frame(s)
        r = np.abs(z - zc) / np.where(z > zc, up, dn)
        return hw * np.maximum(1 - np.minimum(r, 1) ** self.n, 0) ** (1 / self.n)

    def crown(self, s, y):
        zc, up, _, hw = self.frame(s)
        return zc + up * np.maximum(1 - np.minimum(np.abs(y) / np.maximum(hw, 1e-6), 1) ** self.n, 0) ** (1 / self.n)


class Fairing:
    """The wing to body fairing under the wing root: a flatter superellipse that rises out of the keel and sinks back."""

    def __init__(self, d, body):
        self.s0, self.s1, self.w, self.bot, self.zc, self.up = d['s0'], d['s1'], d['w'], d['bottom'], d['zc'], d['up']
        self.n, self.body = d.get('n', 3.0), body

    def frame(self, s):
        f = np.clip((np.asarray(s, float) - self.s0) / (self.s1 - self.s0), 0, 1)
        e = smooth(f / .30) * smooth((1 - f) / .36)
        w = self.body.W * .70 + (self.w - self.body.W * .70) * e ** .8
        b = self.body.B * .90 + (self.bot - self.body.B * .90) * e
        return w, self.zc, np.full_like(e, self.up), self.zc - b

    def point(self, s, t):
        w, zc, up, dn = self.frame(s)
        a = math.pi * np.asarray(t, float)
        e, c, k = 2 / self.n, np.cos(a), np.sin(a)
        z = zc + np.where(c > 0, up, dn) * np.sign(c) * np.abs(c) ** e
        return np.stack(np.broadcast_arrays(np.asarray(s, float), w * np.sign(k) * np.abs(k) ** e, z), -1)

    def side(self, s, z):
        w, zc, up, dn = self.frame(s)
        r = np.abs(z - zc) / np.where(z > zc, up, dn)
        inside = (np.asarray(s) > self.s0) & (np.asarray(s) < self.s1)
        return np.where(inside, w * np.maximum(1 - np.minimum(r, 1) ** self.n, 0) ** (1 / self.n), 0)


# ---------------------------------------------------------------- lifting surfaces

class Surface:
    """A wing, tailplane, fin or fence along a path in the Y-Z plane.

    rows: (distance along the path, s of the leading edge, chord, thickness ratio, twist in degrees).
    cant(l): the path's slope in degrees. tip: a last piece whose cant and sweep turn and whose chord closes in, or,
    with `corner`, a flat end whose leading corner is rounded over that length of chord.
    """

    def __init__(self, rows, origin, cant, camber=0.0, tip=None, reach=None, half=None, cap=.55):
        self.camber, self.cap, self.corner = camber, cap, False
        rows = np.array(rows, float)
        if half is not None:                      # slide the last main row until the tip stands at the half span
            lo, hi = rows[-2, 0] + .1, rows[-1, 0] * 1.4
            slope = (rows[-1, 1:] - rows[-2, 1:]) / (rows[-1, 0] - rows[-2, 0])
            for _ in range(50):
                mid = (lo + hi) / 2
                rows[-1, 1:] = rows[-2, 1:] + slope * (mid - rows[-2, 0])
                rows[-1, 0] = mid
                self._build(rows, origin, cant, tip)
                lo, hi = (mid, hi) if self.reach() < half else (lo, mid)
        self._build(rows, origin, cant, tip)
        self.rows = rows

    def _build(self, rows, origin, cant, tip):
        l = np.linspace(0, rows[-1, 0], 401)
        v = [np.interp(l, rows[:, 0], rows[:, k]) for k in range(1, 5)]
        phi = np.array([cant(a) for a in l], float)
        self.main = rows[-1, 0]
        if tip:
            w = np.linspace(0, 1, 121)[1:]
            L, r = tip['length'], tip.get('turn', .5)
            sweep0 = (rows[-1, 1] - rows[-2, 1]) / (rows[-1, 0] - rows[-2, 0])
            turn = smooth(w / r) if tip.get('soft', True) else np.minimum(w / r, 1)
            ph = phi[-1] + (tip['cant'] - phi[-1]) * turn
            sw = sweep0 + (math.tan(math.radians(tip['sweep'])) - sweep0) * smooth(w / tip.get('sweep_turn', r))
            le = v[0][-1] + np.cumsum(sw) * L / len(w)
            c0, c1 = v[1][-1], tip['chord']
            ch = c0 + (c1 - c0) * w ** tip.get('power', 1.0)
            if tip.get('corner'):                   # a plain tip: a quarter ellipse from the leading edge into the flat end
                w = np.sin(np.linspace(0, math.pi / 2, 121)[1:])
                slope = (rows[-1, 1:3] - rows[-2, 1:3]) / (rows[-1, 0] - rows[-2, 0])
                back = tip['corner'] * (1 - np.sqrt(np.clip(1 - w * w, 0, 1)))
                ch = c0 + slope[1] * w * L - back
                le = v[0][-1] + slope[0] * w * L + back
                self.corner = True
            l = np.r_[l, l[-1] + w * L]
            v = [np.r_[v[0], le], np.r_[v[1], ch], np.r_[v[2], np.full(len(w), v[2][-1]) + (tip.get('tc', .09) - v[2][-1]) * w],
                 np.r_[v[3], np.full(len(w), v[3][-1])]]
            phi = np.r_[phi, ph]
        self.l, (self.le, self.chord, self.tc, self.twist), self.phi = l, v, np.radians(phi)
        mid = (self.phi[1:] + self.phi[:-1]) / 2
        self.Y = origin[0] + np.r_[0, np.cumsum(np.cos(mid) * np.diff(l))]
        self.Z = origin[1] + np.r_[0, np.cumsum(np.sin(mid) * np.diff(l))]
        self.length = l[-1]

    def reach(self):
        return self.Y[-1] + math.cos(self.phi[-1]) * self.cap * self.tc[-1] * self.chord[-1]

    def l_at_y(self, y):
        return np.interp(y, self.Y, self.l)

    def at(self, l, c, side):
        """Points at path distance l, chord fraction c; side +1 upper (or port for a fin), -1 lower. l past the end rounds off the tip."""
        l, c = np.broadcast_arrays(np.asarray(l, float), np.asarray(c, float))
        over = np.clip(l - self.length, 0, None)
        g = lambda v: np.interp(l, self.l, v)
        chord, tc, phi, tw = g(self.chord), g(self.tc), g(self.phi), np.radians(g(self.twist))
        e = self.cap * tc * chord
        a = np.arcsin(np.clip(over / np.maximum(e, 1e-9), 0, 1))
        up, dn = section(c, tc, self.camber)
        if self.corner:                             # the end's crown runs out where the section does: no step at the rounded corner
            over = over * np.clip((up - dn) / tc, 0, 1)
        line = (up + dn) / 2
        h = (line + (np.where(side > 0, up, dn) - line) * np.cos(a)) * chord
        xi = (c - .25) * chord
        s = g(self.le) + .25 * chord + xi * np.cos(tw) + h * np.sin(tw)
        n = -xi * np.sin(tw) + h * np.cos(tw)
        return np.stack([s, g(self.Y) - np.sin(phi) * n + np.cos(phi) * over, g(self.Z) + np.cos(phi) * n + np.sin(phi) * over], -1)

    def tip_e(self):
        return self.cap * self.tc[-1] * self.chord[-1]


# ---------------------------------------------------------------- the types

def rel(base, dl, ds):
    return base[0] + dl, base[1] + ds


def swept(l0, le0, sweep, stations):
    """Rows for a straight leading edge: stations are (l, chord, t/c, twist)."""
    k = math.tan(math.radians(sweep))
    return [(l, le0 + (l - l0) * k, c, t, w) for l, c, t, w in stations]


TYPES = {
    'amvlab_a320': dict(
        title='A320', length=37.57, span=35.80, height=11.76, tail_span=12.45, fuselage=(3.95, 4.14), fan=1.73,
        nose_x=15.785, ground=-3.87, accent='#2f6d9b', accent2='#7fa9c6', n=2.0, waist=.515, tail_s=24.2, tail_end=(1.42, .98, .2),
        nose=[(0, -.73, -.73, 0), (.03, -.58, -.87, .18), (.1, -.45, -1.01, .33), (.25, -.255, -1.2, .54), (.5, -.05, -1.38, .77),
              (.8, .125, -1.53, .96), (1.1, .285, -1.64, 1.11), (1.4, .46, -1.73, 1.24), (1.85, .91, -1.85, 1.42), (2.15, 1.155, -1.9, 1.51),
              (2.5, 1.36, -1.96, 1.6), (3, 1.57, -2.01, 1.71), (3.5, 1.73, -2.045, 1.79), (4.2, 1.9, -2.066, 1.875), (5.2, 2.03, -2.07, 1.945),
              (6.6, 2.07, -2.07, 1.975)],
        cockpit=[[('c', 1.40, .045), ('c', 1.83, .045), ('z', 2.20, .885), ('z', 1.90, .425)],
                 [('z', 1.99, .41), ('z', 2.29, .885), ('z', 2.62, .885), ('z', 2.62, .33)],
                 [('z', 2.705, .325), ('z', 2.705, .885), ('z', 3.06, .885), ('z', 3.23, .74), ('z', 3.23, .33)]],
        corner=.05, radome=.83,
        windows=[dict(z=.68, w=.23, h=.33, pitch=.533, ranges=[(6.35, 29.0)])],
        doors=[(5.00, .81, 1.85, -.47, 'I'), (30.15, .81, 1.85, -.47, 'I'), (14.62, .51, 1.02, .11, 'III'), (15.69, .51, 1.02, .11, 'III')],
        cargo=[(9.0, 1.82, 1.24, -1.72), (24.0, 1.82, 1.24, -1.66)],
        wing=dict(z=-1.28, rows=swept(1.975, 11.95, 27.4, [(0.6, 6.95, .152, 3.0), (1.975, 6.15, .150, 2.6), (6.35, 3.86, .118, .9), (16.9, 1.60, .108, -1.0)]),
                  cant=lambda l: 5.1 + .06 * l, camber=.022,
                  tip=dict(length=3.05, cant=79, turn=.46, sweep=48, sweep_turn=.7, chord=.52, power=.85, tc=.085)),
        belly=dict(s0=9.4, s1=22.6, w=2.09, bottom=-2.50, zc=-1.22, up=1.02),
        flaps=[(.06, .355), (.365, .765)], aileron=(.775, .985), spoilers=[(.14, .33), (.375, .47), (.475, .57), (.575, .67), (.675, .765)],
        slats=[(.10, .30), (.38, .52), (.53, .67), (.68, .82), (.83, .975)], tracks=[(.375, 1.0), (.545, .92), (.72, .82)],
        htp=dict(z=.72, root=.45, rows=swept(.45, 31.05, 32.5, [(0, 4.35, .105, 0), (.45, 4.12, .105, 0), (6.1, 1.42, .095, 0)]), cant=6, elevator=(.12, .97)),
        fin=dict(z=1.55, rows=swept(.45, 28.95, 40.6, [(0, 6.25, .105, 0), (.45, 6.05, .105, 0), (6.34, 1.98, .095, 0)]), rudder=(.03, .97), dorsal=None, corner=(.42, .55)),
        engines=[dict(y=5.75, s=10.95, z=-2.06, rf=.865, R=1.19, Lc=3.55, nozzle=.95, core=.60, core_end=1.20, tail=.40, plug=1.95, blades=36, droop=3)],
        gear=dict(nose=(4.45, 6.35, .42), main=(16.45, 18.75, 1.72))),
    'amvlab_a350': dict(
        title='A350-900', length=66.80, span=64.75, height=17.05, tail_span=18.73, fuselage=(5.96, 6.09), fan=3.00,
        nose_x=33.40, ground=-5.10, accent='#3f7f86', accent2='#8fb8bb', n=2.0, waist=.50, tail_s=43.0, tail_end=(1.62, 1.12, .3),
        nose=[(0, -1.45, -1.45, 0), (.03, -1.29, -1.61, .16), (.1, -1.12, -1.76, .29), (.25, -.9, -1.91, .48), (.5, -.62, -2.08, .72),
              (.8, -.35, -2.23, .94), (1.1, -.11, -2.35, 1.11), (1.45, .14, -2.46, 1.29), (1.8, .41, -2.55, 1.45), (2.3, .86, -2.66, 1.67),
              (2.75, 1.27, -2.735, 1.83), (3.25, 1.67, -2.8, 1.99), (4, 2.1, -2.88, 2.19), (5, 2.46, -2.95, 2.41), (6, 2.7, -2.995, 2.58),
              (7.2, 2.89, -3.025, 2.75), (8.6, 3.01, -3.042, 2.88), (10.2, 3.045, -3.045, 2.96)],
        mask=True,
        cockpit=[[('c', 1.90, .05), ('c', 2.58, .05), ('z', 3.02, 1.13), ('z', 2.52, .42)],
                 [('z', 2.61, .40), ('z', 3.11, 1.13), ('z', 3.45, 1.12), ('z', 3.34, .36)],
                 [('z', 3.43, .355), ('z', 3.54, 1.11), ('z', 3.80, 1.02), ('z', 4.02, .74), ('z', 3.98, .37)]],
        corner=.12, radome=1.34,
        windows=[dict(z=.62, w=.24, h=.34, pitch=.635, ranges=[(8.3, 51.2)])],
        doors=[(6.75, 1.07, 1.93, -.52, 'A'), (19.2, 1.07, 1.93, -.52, 'A'), (36.9, 1.07, 1.93, -.52, 'A'), (52.6, 1.07, 1.93, -.52, 'A')],
        cargo=[(13.2, 2.70, 1.75, -2.30), (42.6, 2.70, 1.75, -2.25)],
        wing=dict(z=-1.75, rows=swept(2.98, 20.6, 34.6, [(.8, 13.6, .145, 3.4), (2.98, 12.1, .140, 3.0), (11.0, 7.35, .112, 1.0), (29.0, 2.75, .100, -1.4)]),
                  cant=lambda l: 4.6 + .17 * l, camber=.024,
                  tip=dict(length=4.7, cant=66, turn=1.0, sweep=62, sweep_turn=.95, chord=.42, power=1.35, tc=.08)),
        belly=dict(s0=16.4, s1=40.2, w=3.16, bottom=-3.72, zc=-1.72, up=1.45),
        flaps=[(.07, .335), (.345, .70)], aileron=(.71, .915), spoilers=[(.12, .31), (.35, .435), (.44, .525), (.53, .61), (.615, .695)],
        slats=[(.11, .27), (.345, .46), (.465, .58), (.585, .70), (.705, .82), (.825, .93)], tracks=[(.205, .85), (.385, 1.0), (.545, .90), (.695, .72)],
        htp=dict(z=1.05, root=.9, rows=swept(.9, 56.35, 36.0, [(0, 7.0, .10, 0), (.9, 6.5, .10, 0), (9.2, 2.25, .09, 0)]), cant=6, elevator=(.12, .97)),
        fin=dict(z=2.2, rows=swept(.8, 49.75, 40.5, [(0, 10.1, .10, 0), (.8, 9.6, .10, 0), (9.75, 3.15, .09, 0)]), rudder=(.03, .97), dorsal=None, corner=(.62, .95)),
        engines=[dict(y=10.5, s=20.0, z=-2.55, rf=1.50, R=1.98, Lc=5.35, nozzle=1.62, core=1.02, core_end=1.75, tail=.70, plug=2.75, blades=22, droop=3)],
        gear=dict(nose=(4.6, 8.0, .62), main=(31.0, 36.6, 2.55))),
    'amvlab_a380': dict(
        title='A380-800', length=72.72, span=79.75, height=24.09, tail_span=30.37, fuselage=(7.14, 8.41), fan=2.95, body=71.9,
        nose_x=32.65, ground=-6.20, accent='#54658f', accent2='#9aa6c4', n=2.12, waist=.485, tail_s=46.5, tail_end=(2.55, 1.95, .35),
        nose=[(0, -1.7, -1.7, 0), (.03, -1.5, -1.92, .18), (.1, -1.32, -2.11, .32), (.25, -1.1, -2.33, .52), (.5, -.8, -2.55, .77),
              (.8, -.49, -2.77, 1.02), (1.1, -.23, -2.94, 1.23), (1.5, .09, -3.12, 1.48), (2, .5, -3.31, 1.76), (2.5, .96, -3.46, 2),
              (3, 1.45, -3.59, 2.21), (3.5, 1.9, -3.7, 2.39), (4.2, 2.44, -3.82, 2.61), (5.2, 2.98, -3.95, 2.86), (6.5, 3.44, -4.06, 3.1),
              (8, 3.79, -4.14, 3.3), (10, 4.06, -4.19, 3.46), (12, 4.18, -4.203, 3.54), (14, 4.205, -4.205, 3.57)],
        cockpit=[[('c', 1.97, .06), ('c', 2.44, .06), ('z', 2.83, .90), ('z', 2.52, .35)],
                 [('z', 2.65, .335), ('z', 2.96, .90), ('z', 3.33, .89), ('z', 3.26, .29)],
                 [('z', 3.39, .285), ('z', 3.46, .885), ('z', 3.69, .85), ('z', 3.92, .64), ('z', 3.90, .28)]],
        corner=.08, radome=1.36,
        windows=[dict(z=.04, w=.25, h=.36, pitch=.533, ranges=[(9.8, 58.4)]), dict(z=2.66, w=.25, h=.36, pitch=.533, ranges=[(9.8, 54.6)])],
        doors=[(8.55, 1.07, 1.93, -1.28, 'A'), (17.6, 1.07, 1.93, -1.28, 'A'), (30.4, 1.07, 1.93, -1.28, 'A'), (43.5, 1.07, 1.93, -1.28, 'A'),
               (55.6, 1.07, 1.93, -1.28, 'A'), (18.8, 1.07, 1.93, 1.28, 'A'), (32.6, 1.07, 1.93, 1.28, 'A'), (47.4, 1.07, 1.93, 1.28, 'A')],
        cargo=[(13.6, 2.90, 1.90, -3.30), (47.8, 2.90, 1.90, -3.10)],
        wing=dict(z=-2.95, rows=swept(3.57, 17.6, 36.8, [(.9, 20.6, .150, 3.6), (3.57, 17.9, .145, 3.2), (14.2, 10.7, .115, 1.0), (39.4, 3.90, .100, -1.6)]),
                  cant=lambda l: 6.4 - .02 * l + .0042 * l * l, camber=.024, tip=None),
        fence=dict(up=1.20, down=1.20, chord=3.1, tip=.75, sweep=57),
        belly=dict(s0=12.6, s1=44.6, w=3.86, bottom=-4.78, zc=-2.45, up=1.55),
        flaps=[(.07, .30), (.31, .485), (.49, .645)], aileron=(.655, .97),
        spoilers=[(.13, .20), (.205, .275), (.33, .40), (.405, .475), (.48, .55), (.555, .625), (.63, .70), (.705, .77)],
        slats=[(.12, .21), (.24, .345), (.40, .51), (.515, .62), (.685, .79), (.795, .89), (.895, .975)],
        tracks=[(.165, .85), (.285, 1.0), (.40, .95), (.51, .85), (.62, .75)],
        htp=dict(z=1.35, root=1.6, rows=swept(1.6, 58.6, 41.3, [(0, 10.4, .105, 0), (1.6, 9.7, .105, 0), (15.0, 3.75, .095, 0)]), cant=6.5, elevator=(.155, .97)),
        fin=dict(z=3.0, rows=swept(1.0, 52.6, 40.5, [(0, 14.7, .105, 0), (1.0, 14.0, .105, 0), (14.89, 5.05, .095, 0)]), rudder=(.03, .97), dorsal=dict(ahead=3.6, up=2.2), corner=(.65, .85)),
        engines=[dict(y=14.9, s=20.35, z=-3.38, rf=1.475, R=1.94, Lc=5.10, nozzle=1.60, core=1.00, core_end=1.65, tail=.68, plug=2.65, blades=24, droop=3),
                 dict(y=25.7, s=28.55, z=-2.68, rf=1.475, R=1.94, Lc=5.10, nozzle=1.60, core=1.00, core_end=1.65, tail=.68, plug=2.65, blades=24, droop=3)],
        gear=dict(nose=(4.9, 8.6, .72), main=(28.2, 37.4, 3.0))),
    'amvlab_b737': dict(
        title='B737-800', length=39.47, span=35.79, height=12.55, tail_span=14.35, fuselage=(3.76, 4.01), fan=1.55, body=38.02,
        nose_x=18.25, ground=-3.32, accent='#4b8560', accent2='#94b9a0', n=2.0, waist=.52, tail_s=23.0, tail_end=(1.36, .88, .2),
        nose=[(0, -.62, -.62, 0), (.03, -.51, -.74, .1), (.1, -.4, -.85, .185), (.25, -.25, -.97, .32), (.5, -.07, -1.12, .48),
              (.8, .09, -1.26, .615), (1.1, .23, -1.38, .745), (1.5, .43, -1.52, .925), (1.9, .8, -1.635, 1.075), (2.2, 1, -1.71, 1.17),
              (2.6, 1.19, -1.79, 1.29), (3, 1.34, -1.85, 1.39), (3.5, 1.5, -1.905, 1.5), (4, 1.63, -1.945, 1.59), (5, 1.83, -1.985, 1.73),
              (6, 1.95, -2, 1.82), (7.4, 2.005, -2.005, 1.88)],
        corner=.045,
        cockpit=[[('c', 1.56, .045), ('c', 1.88, .045), ('z', 2.12, .80), ('z', 1.90, .455)],
                 [('z', 1.98, .44), ('z', 2.20, .80), ('z', 2.57, .79), ('z', 2.31, .225)],
                 [('z', 2.395, .225), ('z', 2.655, .785), ('z', 2.93, .77), ('z', 2.98, .64), ('z', 2.91, .47)]],
        radome=1.05,
        windows=[dict(z=.52, w=.25, h=.36, pitch=.508, ranges=[(5.75, 30.4)])],
        doors=[(4.65, .86, 1.83, -.52, 'I'), (31.55, .76, 1.65, -.52, 'I'), (15.02, .51, .97, .05, 'III'), (16.04, .51, .97, .05, 'III')],
        cargo=[(8.7, 1.22, .89, -1.62), (24.4, 1.22, .84, -1.55)],
        wing=dict(z=-1.42, rows=swept(1.88, 13.15, 27.6, [(.5, 7.8, .152, 2.4), (1.88, 6.85, .150, 2.0), (5.35, 4.55, .125, .8), (16.6, 1.62, .108, -1.2)]),
                  cant=lambda l: 6.0 + .05 * l, camber=.020,
                  tip=dict(length=3.20, cant=72, turn=.62, sweep=50, sweep_turn=.75, chord=.50, power=.80, tc=.085)),
        belly=dict(s0=10.4, s1=23.4, w=1.98, bottom=-2.36, zc=-1.25, up=.95),
        flaps=[(.07, .255), (.31, .70)], aileron=(.71, .93), spoilers=[(.13, .235), (.325, .415), (.42, .51), (.515, .605), (.61, .695)],
        slats=[(.10, .235), (.325, .47), (.475, .62), (.625, .77), (.775, .93)], tracks=[(.225, .72), (.395, 1.0), (.61, .92)],
        polished_edge=True,
        htp=dict(z=.95, root=.45, rows=swept(.45, 33.85, 33.0, [(0, 3.35, .11, 0), (.45, 3.22, .11, 0), (7.0, 1.25, .10, 0)]), cant=7, elevator=(.13, .95)),
        fin=dict(z=1.5, rows=swept(.45, 29.35, 36.5, [(0, 6.6, .11, 0), (.45, 6.3, .11, 0), (7.73, 1.95, .10, 0)]), rudder=(.05, .97), dorsal=dict(ahead=4.4, up=1.75), corner=(.34, .40)),
        engines=[dict(y=4.83, s=11.20, z=-1.83, rf=.775, R=1.06, Lc=3.25, nozzle=.86, core=.55, core_end=1.15, tail=.37, plug=1.80, blades=24, droop=4, flat=.17)],
        gear=dict(nose=(3.3, 5.0, .40), main=(18.6, 20.7, 1.0))),
    'amvlab_b787': dict(
        title='B787-8', length=56.72, span=60.12, height=16.92, tail_span=19.81, fuselage=(5.77, 5.94), fan=2.82, body=55.91,
        nose_x=25.79, ground=-4.77, accent='#a9693a', accent2='#cda988', n=2.0, waist=.50, tail_s=34.0, tail_end=(1.42, .98, .26),
        nose=[(0, -1.26, -1.26, 0), (.03, -1.15, -1.38, .13), (.1, -1.03, -1.5, .24), (.25, -.81, -1.66, .4), (.5, -.5, -1.83, .61),
              (.8, -.18, -1.99, .83), (1.1, .1, -2.11, 1.02), (1.5, .46, -2.25, 1.26), (2, .89, -2.38, 1.51), (2.5, 1.28, -2.48, 1.73),
              (3, 1.61, -2.56, 1.92), (3.5, 1.89, -2.62, 2.08), (4, 2.12, -2.67, 2.22), (5, 2.46, -2.76, 2.45), (6, 2.69, -2.83, 2.62),
              (7.2, 2.86, -2.89, 2.76), (9, 2.955, -2.95, 2.865), (11.4, 2.97, -2.97, 2.885)],
        cockpit=[[('c', 1.52, .05), ('c', 2.22, .05), ('z', 2.58, 1.09), ('z', 1.96, .43)],
                 [('z', 2.07, .42), ('z', 2.69, 1.09), ('z', 3.10, 1.04), ('z', 3.24, .66), ('z', 2.86, .38)]],
        corner=.07, radome=.94,
        windows=[dict(z=.76, w=.28, h=.47, pitch=.610, ranges=[(7.0, 42.4)])],
        doors=[(6.05, 1.07, 1.88, -.50, 'A'), (15.8, 1.07, 1.88, -.50, 'A'), (31.0, 1.07, 1.88, -.50, 'A'), (43.7, 1.07, 1.88, -.50, 'A')],
        cargo=[(10.9, 2.70, 1.70, -2.25), (35.6, 2.70, 1.70, -2.15)],
        wing=dict(z=-1.72, rows=swept(2.88, 17.35, 34.7, [(.8, 13.0, .145, 3.0), (2.88, 11.45, .140, 2.6), (9.9, 6.75, .110, .9), (26.6, 2.35, .098, -1.4)]),
                  cant=lambda l: 4.8 + .010 * l * l, camber=.024,
                  tip=dict(length=3.3, cant=15, turn=.8, sweep=62, sweep_turn=.75, chord=.38, power=1.15, tc=.08)),
        belly=dict(s0=13.2, s1=34.2, w=3.05, bottom=-3.56, zc=-1.68, up=1.40),
        flaps=[(.07, .315), (.365, .665)], aileron=(.675, .87), spoilers=[(.13, .30), (.375, .445), (.45, .52), (.525, .595), (.60, .66)],
        slats=[(.10, .285), (.375, .50), (.505, .63), (.635, .76), (.765, .875)], tracks=[(.215, .75), (.41, 1.0), (.56, .88), (.675, .62)],
        htp=dict(z=.98, root=.8, rows=swept(.8, 47.25, 36.5, [(0, 6.9, .10, 0), (.8, 6.4, .10, 0), (9.8, 2.05, .09, 0)]), cant=7, elevator=(.12, .97)),
        fin=dict(z=2.1, rows=swept(.8, 40.3, 40.5, [(0, 9.4, .10, 0), (.8, 8.9, .10, 0), (10.05, 2.75, .09, 0)]), rudder=(.03, .97), dorsal=None, corner=(1.05, 1.45)),
        engines=[dict(y=9.75, s=17.05, z=-2.33, rf=1.41, R=1.86, Lc=4.75, nozzle=1.53, core=.95, core_end=1.60, tail=.62, plug=2.55, blades=18, droop=3, chevrons=20)],
        gear=dict(nose=(4.3, 7.4, .60), main=(26.4, 31.6, 2.45))),
}


class Airliner:
    def __init__(self, name):
        d = self.d = TYPES[name]
        self.name = name
        self.body = Body(dict(d, length=d.get('body', d['length'])))
        self.fairing = Fairing(d['belly'], self.body)
        w = d['wing']
        half = d['span'] / 2
        self.wing = Surface(w['rows'], (0, w['z']), w['cant'], w['camber'], w['tip'], half=half - (.06 if d.get('fence') else 0))
        h = d['htp']
        self.htp = Surface(h['rows'], (0, h['z']), lambda l: h['cant'], tip=dict(length=.032 * d['tail_span'], cant=h['cant'], sweep=52, chord=0, corner=.42 * h['rows'][-1][2], tc=.09),
                           half=d['tail_span'] / 2)
        if d['length'] != d.get('body', d['length']):         # the tailplane tips are the aftmost point of these types
            at = self.htp.at(np.full(41, self.htp.length), np.linspace(0, 1, 41), 1)[:, 0].max()
            shift = d['length'] - at
            h = dict(h, rows=[(l, s + shift, c, t, a) for l, s, c, t, a in h['rows']])
            self.htp = Surface(h['rows'], (0, h['z']), lambda l: h['cant'], tip=dict(length=.032 * d['tail_span'], cant=h['cant'], sweep=52, chord=0, corner=.42 * h['rows'][-1][2], tc=.09),
                               half=d['tail_span'] / 2)
        f = d['fin']
        top = d['height'] + d['ground']                       # published height, on the wheels
        rows = np.array(f['rows'], float)
        up, run = f['corner']
        tip = dict(length=up, cant=90, sweep=62, chord=rows[-1, 2], corner=run, tc=.09)
        k = (rows[-1, 1:] - rows[-2, 1:]) / (rows[-1, 0] - rows[-2, 0])
        end = top - f['z'] - up
        for _ in range(20):
            end = top - f['z'] - up - .55 * .09 * (rows[-2, 2] + k[1] * (end + up - rows[-2, 0]) - run)
        rows[-1, 1:] = rows[-2, 1:] + k * (end - rows[-2, 0])
        rows[-1, 0] = end
        self.fin = Surface(rows, (0, f['z']), lambda l: 90, tip=tip)

    # body outside at (s, z): fuselage or fairing, whichever stands further out
    def side(self, s, z):
        a, b = self.body.side(s, z), self.fairing.side(s, z)      # rounded a little where the two cross
        m = np.maximum(np.maximum(a, b), 1e-6)
        return m * ((a / m) ** 40 + (b / m) ** 40) ** (1 / 40)

    # ---- cabin windows clear of the doors, one list of (s, z, w, h)
    def windows(self):
        out = []
        for row in self.d['windows']:
            for a, b in row['ranges']:
                n = int((b - a) / row['pitch'])
                for i in range(n + 1):
                    s = a + i * row['pitch']
                    if any(abs(s - d[0]) < d[1] / 2 + row['w'] * .5 + (.10 if d[4] != 'III' else .05) and d[3] - .2 < row['z'] < d[3] + d[2] + .2
                           for d in self.d['doors']):
                        continue
                    out.append((s, row['z'], row['w'], row['h']))
        for s, w, h, z, kind in self.d['doors']:             # the pane in each door
            row = min(self.d['windows'], key=lambda r: abs(r['z'] - (z + h * .6)))
            k = 1 if kind == 'III' else .62
            out.append((s, row['z'] + (0 if kind == 'III' else .06), row['w'] * k, row['h'] * k))
        return sorted(out)

    def loop(self, s, z, w, h, n=12, power=3.2):
        """A rounded rectangle on the body side, as (s, t) of the fuselage."""
        a = 2 * math.pi * (np.arange(n) + .5) / n
        e = 2 / power
        x = s + w / 2 * np.sign(np.cos(a)) * np.abs(np.cos(a)) ** e
        y = z + h / 2 * np.sign(np.sin(a)) * np.abs(np.sin(a)) ** e
        return np.stack([x, self.body.t_at_z(x, y)], -1)

    def pane(self, corners, round_=None, grow=0.0):
        """A cockpit pane from its corners, rounded, as (s, t); each corner is given at the crown ('c', s, Y) or by height ('z', s, z)."""
        round_ = self.d.get('corner', .16) if round_ is None else round_
        c = np.array([(s, float(self.body.t_at_y(s, v)) if k == 'c' else float(self.body.t_at_z(s, v))) for k, s, v in corners])
        g = math.pi * self.body.W                                   # t to metres, near enough for rounding
        p = c * (1, g)
        out = []
        for i in range(len(p)):
            a, b, d = p[i - 1], p[i], p[(i + 1) % len(p)]
            u, v = a - b, d - b
            r = min(round_, .32 * np.linalg.norm(u), .32 * np.linalg.norm(v))
            q0, q1 = b + u / np.linalg.norm(u) * r, b + v / np.linalg.norm(v) * r
            for k in np.linspace(0, 1, 5):
                out.append((1 - k) ** 2 * q0 + 2 * k * (1 - k) * b + k * k * q1)
        out = np.array(out)
        if grow:
            m = np.roll(out, -1, 0) - np.roll(out, 1, 0)
            nrm = np.stack([m[:, 1], -m[:, 0]], -1) / np.linalg.norm(m, axis=1, keepdims=True)
            sign = np.sign(np.sum((out - out.mean(0)) * nrm))
            out = out + nrm * sign * grow
        out[:, 1] = np.maximum(out[:, 1], .0)
        return out / (1, g)


    def surround(self, grow=.14):
        """One outline round all the panes of a side, up to the centre line: the black mask of the A350."""
        g = math.pi * self.body.W
        p = np.concatenate([self.pane(c, .22, grow) for c in self.d['cockpit']]) * (1, g)
        front = p[p[:, 1] < .35]
        p = np.concatenate([p, [[front[:, 0].min() - .5, 0], [front[:, 0].max() + .9, 0]]])
        p = p[np.lexsort((p[:, 1], p[:, 0]))]

        def chain(points):
            out = []
            for q in points:
                while len(out) > 1 and np.cross(np.append(out[-1] - out[-2], 0), np.append(q - out[-1], 0))[2] <= 0:
                    out.pop()
                out.append(q)
            return out[:-1]
        hull = np.array(chain(p) + chain(p[::-1])) / (1, g)
        # across the centre line both edges keep to one height instead of bending with the outline of the panes
        t = np.linspace(0, hull[:, 1].max() * .999, 46)
        a, b = hull, np.roll(hull, -1, 0)
        z = [c[2] for pane in self.d['cockpit'] for c in pane if c[0] == 'z']
        s = np.linspace(hull[:, 0].min(), hull[:, 0].max(), 400)
        fore, aft = [], []

        def lesser(u, v, k=.20):
            e = np.clip(.5 + .5 * (u - v) / k, 0, 1)
            return u + (v - u) * e - k * e * (1 - e)
        for q in t:
            k = (np.minimum(a[:, 1], b[:, 1]) <= q) & (np.maximum(a[:, 1], b[:, 1]) >= q) & (a[:, 1] != b[:, 1])
            x = a[k, 0] + (b[k, 0] - a[k, 0]) * (q - a[k, 1]) / (b[k, 1] - a[k, 1])
            _, y, h = self.body.point(s, np.full(400, q)).T
            over, above = h > max(z) + .20 - .045 * y * y, h > min(z) - .03 - .045 * y * y
            aft.append((lesser(x.max(), s[np.argmax(over)] if over.any() else 9), q))
            fore.append((-lesser(-x.min(), -s[np.argmax(above)] if above.any() else 9), q))
        k = [i for i in range(len(t)) if fore[i][0] < aft[i][0] - .02]
        p = np.array([aft[i] for i in k] + [fore[i] for i in k[::-1]]) * (1, g)
        # round the corners: a running mean along the whole outline, both sides of the centre line
        p = np.concatenate([p, p[::-1][1:-1] * (1, -1)])
        d = np.r_[0, np.cumsum(np.linalg.norm(np.diff(np.concatenate([p, p[:1]]), axis=0), axis=1))]
        e = np.linspace(0, d[-1], 600, endpoint=False)
        p = np.stack([np.interp(e, d, np.r_[p[:, i], p[0, i]]) for i in (0, 1)], 1)
        n = round(.17 / d[-1] * 600)
        p = np.mean([np.roll(p, i, 0) for i in range(-n, n + 1)], 0)
        half = np.flatnonzero(p[:, 1] > .02)
        half = p[half[np.r_[0, np.diff(half) > 1].cumsum() == 0]][::4]
        return np.concatenate([[[half[0, 0], 0]], half, [[half[-1, 0], 0]]]) / (1, g)


# ---------------------------------------------------------------- atlases: where each part of the skin lies in the pictures

class Atlas:
    """Charts in pixels of square pictures. `near`: a body picture and a wings picture; `far`: everything in one."""

    def __init__(self, plane, near, size=None):
        self.p, self.near = plane, near
        L, W = plane.body.length, plane.wing
        if near:
            N = self.size = size or 2048
            cut = plane.d['cuts'] if 'cuts' in plane.d else self.cuts(3)
            h = round(N * .255)
            self.rows = [('body', cut[i], cut[i + 1], 4 + i * (h + 6), h) for i in range(3)]
            y = 4 + 3 * (h + 6)
            self.box = {'BF': ('body', 4, y, N - 8, N - y - 4)}
            wh = round(N * .47)
            self.box |= {'WU': ('wing', 4, 4, N - 8, wh), 'WL': ('wing', 4, 4, N - 8, wh)}
            y = wh + 12
            r = N - y - 4
            self.box |= {'FN': ('wing', 4, y, round(N * .30), r), 'HT': ('wing', round(N * .30) + 12, y, round(N * .33), round(r * .47)),
                         'NC': ('wing', round(N * .63) + 20, y, N - round(N * .63) - 24, round(r * .60)),
                         'PY': ('wing', round(N * .63) + 20, y + round(r * .60) + 8, round(N * .20), r - round(r * .60) - 8),
                         'FT': ('wing', round(N * .30) + 12, y + round(r * .47) + 8, round(N * .33), round(r * .20)),
                         'WF': ('wing', round(N * .30) + 12, y + round(r * .67) + 16, round(N * .33), round(r * .14)),
                         'HF': ('wing', round(N * .30) + 12, y + round(r * .81) + 24, round(N * .33), r - round(r * .81) - 24)}
            x = round(N * .83) + 28
            self.swatch = ('wing', x, y + round(r * .60) + 8, N - x - 4, r - round(r * .60) - 8)
        else:
            N = self.size = size or 1024
            cut = self.cuts(2)
            self.rows = [('body', cut[i], cut[i + 1], 3 + i * 236, 232) for i in range(2)]
            self.box = {'WU': ('body', 3, 476, N - 6, 268), 'WL': ('body', 3, 476, N - 6, 268)}
            y, r = 750, N - 750 - 3
            self.box |= {'FN': ('body', 3, y, 246, r), 'HT': ('body', 254, y, 262, 128), 'BF': ('body', 254, y + 132, 262, r - 132),
                         'NC': ('body', 521, y, 262, 200), 'PY': ('body', 521, y + 204, 262, r - 204), 'FT': ('body', 788, y, 232, 60),
                         'WF': ('body', 788, y + 64, 232, 44), 'HF': ('body', 788, y + 112, 232, 40)}
            self.swatch = ('body', 788, y + 156, 232, r - 156)
        w = plane.wing
        wmax = w.length + w.tip_e()
        l = np.linspace(0, w.length, 300)
        c = np.interp(l, w.l, w.chord)
        self.wl, self.wc = wmax, float((c + np.interp(w.length - l, w.l, w.chord)).max()) * 1.03
        h = plane.htp
        self.hl, self.hc = h.length + h.tip_e(), h.chord.max() * 1.02
        f = plane.fin
        ds = plane.d['fin'].get('dorsal')
        self.f0 = f.le[0] - 1.2 - (ds['ahead'] if ds else 0)
        self.f1 = max((f.le + f.chord).max(), 0) + .6
        self.fz0, self.fz1 = f.Z[0] - .4, f.Z[-1] + .3
        e = plane.d['engines'][0]
        self.nl = e['Lc'] + .3
        self.py = None
        self.bf = (plane.fairing.s0, plane.fairing.s1)

    def cuts(self, n):
        """Where the fuselage is cut into rows: between two windows, clear of doors, with more room for the nose."""
        L = self.p.body.length
        share = {3: (0, .315, .66, 1), 2: (0, .47, 1)}[n]
        out, clash = [0.0], lambda s: any(abs(s - w[0]) < w[2] / 2 + .06 for w in wins)
        wins = [w for w in self.p.windows()]
        for f in share[1:-1]:
            best = min(np.arange(f * L - 2.5, f * L + 2.5, .02),
                       key=lambda s: (clash(s) or any(abs(s - d[0]) < d[1] / 2 + .15 for d in self.p.d['doors'])
                                      or any(abs(s - d[0]) < d[1] / 2 + .15 for d in self.p.d['cargo']), abs(s - f * L)))
            assert not clash(best), 'a cut through a window'
            out.append(round(float(best), 3))
        return out + [L]

    def cell(self, name):
        names = ['white', 'grey', 'belly', 'accent', 'metal', 'hot', 'dark', 'glass', 'blade', 'red', 'green', 'lamp', 'liner', 'black']
        k = names.index(name)
        tex, x, y, w, h = self.swatch
        cw, ch = w / 7, h / 2
        return tex, x + (k % 7) * cw, y + (k // 7) * ch, cw, ch

    def pixel(self, chart, a, b, c=None):
        """Pixel position. body: (s, t); BF: (s, t); WU, WL, HT: (l, chord fraction); FN, PY: (s, z); NC, FT, WF, HF: (0..1, 0..1)."""
        a, b = np.asarray(a, float), np.asarray(b, float)
        if chart == 'body':
            for tex, s0, s1, y, h in self.rows:
                if c is None and np.all(a >= s0 - 1e-6) and np.all(a <= s1 + 1e-6) or c == s0:
                    return tex, 3 + (a - s0) / (s1 - s0) * (self.size - 6), y + b * h
            raise ValueError(f'fuselage span {a.min():.2f} to {a.max():.2f} lies across two rows')
        tex, x, y, w, h = self.box[chart]
        if chart in ('WU', 'WL'):
            ch = np.interp(a, self.p.wing.l, self.p.wing.chord) * b / self.wc
            u = a / self.wl
            return (tex, x + u * w, y + ch * h) if chart == 'WU' else (tex, x + (1 - u) * w, y + (1 - ch) * h)
        if chart == 'HT':
            return tex, x + a / self.hl * w, y + np.interp(a, self.p.htp.l, self.p.htp.chord) * b / self.hc * h
        if chart == 'FN':
            return tex, x + (a - self.f0) / (self.f1 - self.f0) * w, y + (self.fz1 - b) / (self.fz1 - self.fz0) * h
        if chart == 'BF':
            return tex, x + (a - self.bf[0]) / (self.bf[1] - self.bf[0]) * w, y + b * h
        return tex, x + a * w, y + b * h

    def uv(self, chart, a, b, c=None):
        tex, x, y = self.pixel(chart, a, b, c)
        return tex, np.stack(np.broadcast_arrays(x / self.size, y / self.size), -1)

    def swatch_uv(self, name, shape):
        tex, x, y, w, h = self.cell(name)
        return tex, np.broadcast_to(np.array([(x + w / 2) / self.size, (y + h / 2) / self.size]), (*shape, 2))
