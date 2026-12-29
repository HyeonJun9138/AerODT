"""The library's Global Hawk (RQ-4B) as numbers: published dimensions, body lines, nacelle, wing and tail planforms, atlas.

Read by blender/global_hawk_parts.py, which makes the geometry, and by build_global_hawk.py, which paints it.
Same design frame as airliner_types.py, metres: s aft from the nose tip, Y to starboard, Z up. In the file x = nose_x - s,
y = Z, z = Y. Length 14.5, span 39.9 and height 4.7 on extended gear are the published figures; the lines are drawn here,
to the proportions seen in public ramp photographs of the type.
"""
import math

import numpy as np

from airliner_types import Body, Surface, smooth, spline

LENGTH, SPAN, HEIGHT, NOSE_X = 14.50, 39.90, 4.70, 7.00
GROUND = -1.72                                              # the tyres' underside
ACCENT = '#23405f'


class Hull(Body):
    """The fuselage: an egg-shaped antenna dome over a blunt low nose, a shallow boxy lower body with the radar's bulge
    under it, a low waist behind the wing's front and a flat deck that runs out to an edge between the tail fins.

    ZC is the height of the greatest width; above it the section has the exponent NU, below it ND.
    """
    S = (0, .05, .15, .35, .7, 1.2, 1.9, 2.7, 3.5, 4.3, 5.1, 5.9, 6.8, 8.0, 9.4, 10.8, 11.8, 12.6, 13.3, 14.05)
    TOP = (-.38, -.13, .08, .37, .71, 1.05, 1.34, 1.44, 1.37, 1.17, .92, .75, .68, .66, .65, .62, .52, .27, .18, .165)
    BOT = (-.38, -.59, -.70, -.785, -.845, -.875, -.89, -.905, -.965, -1.08, -1.14, -1.09, -.92, -.75, -.68, -.64, -.55, -.32, -.10, .125)
    HW = (0, .245, .405, .565, .685, .755, .79, .80, .80, .80, .80, .795, .785, .775, .765, .765, .770, .765, .740, .700)
    ZC = (-.38, -.35, -.31, -.25, -.18, -.12, -.11, -.10, -.10, -.10, -.10, -.10, -.10, -.09, -.08, -.06, -.02, .03, .08, .145)
    NU = (2.0, 2.0, 2.0, 2.0, 2.0, 2.0, 2.0, 2.0, 2.0, 2.05, 2.15, 2.3, 2.5, 2.7, 2.8, 3.0, 3.3, 4.0, 4.5, 5.0)
    ND = (2.0, 2.1, 2.2, 2.4, 2.6, 2.8, 2.8, 2.7, 2.6, 2.6, 2.6, 2.6, 2.7, 2.8, 2.8, 2.6, 2.4, 2.2, 2.0, 2.0)

    def __init__(self):
        self.length, self.W = 14.05, .80
        q = np.sqrt(self.S)
        self._l = [spline(q, v) for v in (self.TOP, self.BOT, self.HW, self.ZC)]

    def lines(self, s):
        q = np.sqrt(np.clip(np.asarray(s, float), 0, self.length))
        t, b, w = (f(q) for f in self._l[:3])
        return [t, b, np.maximum(w, 0)]

    def frame(self, s):
        t, b, w = self.lines(s)
        z = np.clip(self._l[3](np.sqrt(np.clip(np.asarray(s, float), 0, self.length))), b, t)
        return z, t - z, z - b, w

    def power(self, s, above):
        return np.where(above, np.interp(s, self.S, self.NU), np.interp(s, self.S, self.ND))

    def point(self, s, t):
        zc, up, dn, hw = self.frame(s)
        a = math.pi * np.asarray(t, float)
        c, k = np.cos(a), np.sin(a)
        e = 2 / self.power(s, c > 0)
        z = zc + np.where(c > 0, up, dn) * np.sign(c) * np.abs(c) ** e
        return np.stack(np.broadcast_arrays(np.asarray(s, float), hw * np.sign(k) * np.abs(k) ** e, z), -1)

    def t_at_z(self, s, z):
        zc, up, dn, _ = self.frame(s)
        r = np.clip((z - zc) / np.maximum(np.where(z > zc, up, dn), 1e-9), -1, 1)
        return np.arccos(np.sign(r) * np.abs(r) ** (self.power(s, z > zc) / 2)) / math.pi

    def t_at_y(self, s, y, below=False):
        hw = self.frame(s)[3]
        t = np.arcsin(np.clip(np.asarray(y, float) / hw, 0, 1) ** (self.power(s, not below) / 2)) / math.pi
        return 1 - t if below else t

    def side(self, s, z):
        zc, up, dn, hw = self.frame(s)
        r = np.abs(z - zc) / np.maximum(np.where(z > zc, up, dn), 1e-9)
        n = self.power(s, z > zc)
        return hw * np.maximum(1 - np.minimum(r, 1) ** n, 0) ** (1 / n)

    def crown(self, s, y):
        zc, up, _, hw = self.frame(s)
        n = self.power(s, True)
        return zc + up * np.maximum(1 - np.minimum(np.abs(y) / np.maximum(hw, 1e-6), 1) ** n, 0) ** (1 / n)

    def keel(self, s, y):
        zc, _, dn, hw = self.frame(s)
        n = self.power(s, False)
        return zc - dn * np.maximum(1 - np.minimum(np.abs(y) / np.maximum(hw, 1e-6), 1) ** n, 0) ** (1 / n)


class Nacelle:
    """The engine housing. Its mouth, a D on its flat side raked aft, stands clear of the spine; behind it the flanks run
    down on to the fuselage, and aft of the nozzle the wall under it slopes to the deck between the fins."""
    s0, s1 = 7.36, 12.62
    S = (7.36, 7.8, 8.4, 9.4, 10.6, 11.6, 12.62)
    W = (.590, .635, .655, .655, .635, .590, .530)
    TOP = (1.665, 1.765, 1.825, 1.850, 1.830, 1.760, 1.655)
    BOT = (.835, .805, .78, .75, .72, .70, .70)
    RAKE = .21                                              # half the distance between the lower lip's and the upper lip's station
    FAN = (8.42, 1.275, .515)                               # station, height and radius of the fan
    NOZZLE = (12.86, 1.180, .445, .385)                     # station, height, half width and half height: a flattened oval

    def __init__(self, hull):
        self.hull = hull
        self.w, self.top, self.bot = (spline(self.S, v) for v in (self.W, self.TOP, self.BOT))

    def crown(self, s, y):
        s = np.asarray(s, float)
        return np.where((s > self.s0) & (s < self.s1), self.top(s), -9)

    @staticmethod
    def loop(w, top, bot, u, lower=3.0):
        """Half a rounded D from the top (u 0) by its widest point (.5) to the bottom (1), as (Y, Z)."""
        zc = bot + (top - bot) * .44
        a = np.pi * np.asarray(u, float)
        c, k = np.cos(a), np.sin(a)
        e = np.where(c > 0, 2 / 2.15, 2 / lower)
        return np.stack([w * np.abs(k) ** e, zc + np.where(c > 0, top - zc, zc - bot) * np.sign(c) * np.abs(c) ** e], -1)

    def lean(self, s, z):
        """How far a point at height z stands aft of its section's station: the mouth's rake, and the slope under the nozzle."""
        mid = (self.TOP[0] + self.BOT[0]) / 2
        front = (1 - smooth((s - self.s0) / 1.1)) * self.RAKE * np.clip((z - mid) / (self.TOP[0] - mid), -1.05, 1.05)
        zn = self.NOZZLE[1]
        return front + smooth((s - 11.4) / (self.s1 - 11.4)) * .55 * smooth((zn - z) / (zn - .27))

    def cowl(self, s, u):
        """Points of the cowl in the section s, half: (s, Y, Z)."""
        p = self.loop(float(self.w(s)), float(self.top(s)), float(self.bot(s)), u)
        return np.column_stack([s + self.lean(s, p[:, 1]), p])

    NECK = (7.47, .46, .15)                                 # where the neck under the mouth begins, the length of its round nose, its half width

    def neck(self, s):
        """Half width of the neck that carries the mouth clear of the spine: a round nose in plan, then an even strut."""
        x = min(max((s - self.NECK[0]) / self.NECK[1], 0), 1)
        return self.NECK[2] * math.sqrt(1 - (1 - x) ** 2)

    def leaves(self, s):
        """Where round the cowl the flank begins: under the mouth at the neck, further aft at the widest point."""
        k = float(smooth((s - self.s0 - .20) / 1.3))
        u = math.asin(min(self.neck(s) / float(self.w(s)), 1) ** 1.5) / math.pi
        return 1 - u - (.47 - u) * k

    def flank(self, s, n):
        """The wall from the cowl down to the fuselage: the neck under the mouth, opening to the full width."""
        k = float(smooth((s - self.s0 - .20) / 1.3))
        u = self.leaves(s)
        near, start = self.cowl(s, np.array([u - .015, u]))[:, 1:]
        nk = self.neck(s) * 1.08
        yf = nk + (.70 - nk) * k - .08 * float(smooth((s - 11.4) / 1.2))
        zf = float(self.hull.crown(s, yf))
        d = (start - near) / max(np.linalg.norm(start - near), 1e-9)
        free = float(smooth(k / .45))                       # the neck's walls stand upright, the flank further aft follows the cowl
        d = d * free + np.array([0, -1.]) * (1 - free)
        d = d / np.linalg.norm(d)
        drop = max(start[1] - zf, .02)
        t = np.linspace(0, 1, n)[:, None]
        c1 = start + d * .42 * drop
        c2 = np.array([max(yf - .13 * k, 0), zf + .10 * drop])
        q = (1 - t) ** 3 * start + 3 * t * (1 - t) ** 2 * c1 + 3 * t * t * (1 - t) * c2 + t ** 3 * np.array([yf, zf - .036])
        x = s + self.lean(s, q[:, 1])
        floor = self.hull.crown(x, q[:, 0]) - .012 - .024 * t[:, 0] ** 4      # the foot reaches in, so that two meshes meet cleanly
        q[:, 1] = np.maximum(q[:, 1], floor)
        q[-1, 1] = floor[-1]
        return np.column_stack([x, q])


def wing():
    return Surface([(0, 5.98, 2.28, .160, 2.5), (.9, 6.08, 2.22, .160, 2.5), (5.4, 6.62, 1.90, .155, 2.0), (19.6, 8.62, .92, .13, -.5)],
                   (0, -.30), lambda l: 2.0, camber=.028, half=SPAN / 2, cap=.9)


TAIL_CANT, TAIL_FOOT = 50.0, (.70, .145)                   # the root stands on the deck's edge and ends with it


def tail():
    """The starboard half of the V tail; its tip stands at the published height and ends the aircraft."""
    k = math.sin(math.radians(TAIL_CANT))

    def make(le, reach):
        m = reach - .16
        rows = [(0, le, 1.69, .11, 0), (.5, le + .19, 1.565, .11, 0), (m, le + 1.30 * m / reach, .84, .10, 0)]
        return Surface(rows, TAIL_FOOT, lambda l: TAIL_CANT, tip=dict(length=.16, cant=TAIL_CANT, sweep=20, chord=0, corner=.20, tc=.10), cap=.45)
    reach, le = 3.7, 12.4
    for _ in range(14):
        t = make(le, reach)
        reach += (GROUND + HEIGHT - (t.Z[-1] + t.tip_e() * k)) / k
        le += LENGTH - float((t.le + t.chord).max())
    return make(le, reach)


FLAPS = [(1.35, 5.25, .74, 1.), (5.45, 9.6, .74, 1.)]          # along the wing path, chord fractions
AILERONS = [(12.6, 18.9, .74, 1.)]
SPOILERS = [(2.1, 5.0, .60, .72), (5.7, 9.2, .60, .72)]
RUDDERVATOR = (.62, 3.40, .68, 1.)
CUT = 9.75                                                 # where the wing's charts divide


class Craft:
    def __init__(self):
        self.body = self.hull = Hull()
        self.nacelle, self.wing, self.tail = Nacelle(self.hull), wing(), tail()


class Atlas:
    """Two pictures of 2048: body (hull in two rows, nacelle, tail, fillets, swatches) and wing (upper and lower in two rows).

    The nacelle's chart runs round it from the starboard foot (0) over the top (.5) to the port foot (1)."""
    near = True
    size = 2048
    NAMES = ('white', 'grey', 'belly', 'light', 'accent', 'red', 'green', 'lamp', 'liner', 'hull')

    def __init__(self, craft):
        self.c = craft
        w = 2040
        self.rows = [('body', 0.0, 6.6, 4, 560), ('body', 6.6, 14.05, 572, 560)]
        self.box = {'NA': ('body', 4, 1140, w, 400), 'VU': ('body', 4, 1548, 900, 480), 'VL': ('body', 912, 1548, 900, 480),
                    'WF': ('body', 1820, 1548, 110, 480), 'VF': ('body', 1936, 1548, 50, 480),
                    'WU0': ('wing', 4, 4, w, 500), 'WU1': ('wing', 4, 512, w, 500), 'WL0': ('wing', 4, 1020, w, 500), 'WL1': ('wing', 4, 1528, w, 500)}
        self.swatch = ('body', 1992, 1548, 52, 480)
        self.end = craft.wing.length + craft.wing.tip_e()
        self.tail_end = craft.tail.length + craft.tail.tip_e()

    def span(self, name):
        return (0, CUT) if name[-1] == '0' else (CUT, self.end)

    def pixel(self, name, a, b, row=None):
        a, b = np.asarray(a, float), np.asarray(b, float)
        if name == 'body':
            for tex, s0, s1, y, h in self.rows:
                if row == s0 or row is None and a.min() >= s0 - 1e-6 and a.max() <= s1 + 1e-6:
                    return tex, 4 + (a - s0) / (s1 - s0) * 2040, y + b * h
            raise ValueError('across two rows')
        tex, x, y, w, h = self.box[name]
        if name[0] == 'W' and name != 'WF':
            l0, l1 = self.span(name)
            return tex, x + (a - l0) / (l1 - l0) * w, y + np.interp(a, self.c.wing.l, self.c.wing.chord) * b / (2.30 if l0 == 0 else 1.62) * h
        if name in ('VU', 'VL'):
            return tex, x + a / self.tail_end * w, y + np.interp(a, self.c.tail.l, self.c.tail.chord) * b / 1.72 * h
        if name == 'NA':
            return tex, x + (a - 7.0) / 6.4 * w, y + b * h
        return tex, x + a * w, y + b * h

    def uv(self, name, a, b):
        tex, x, y = self.pixel(name, a, b)
        return tex, np.stack(np.broadcast_arrays(x / self.size, y / self.size), -1)

    def cell(self, name):
        k = self.NAMES.index(name)
        tex, x, y, w, h = self.swatch
        return tex, x, y + k * h / len(self.NAMES), w, h / len(self.NAMES)

    def swatch_uv(self, name, shape):
        tex, x, y, w, h = self.cell(name)
        return tex, np.broadcast_to(np.array([(x + w / 2) / self.size, (y + h / 2) / self.size]), (*shape, 2))
