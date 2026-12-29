"""What the four NASA rotorcraft need beyond the family library (nasa_family.py): long rotor blades with a bonded erosion
strip, two kinds of rotor head, the pods and arms that carry a rotor, an engine nacelle, a tail boom that works as an
anti-torque system, skids on bent cross tubes.

Used by nasa_specs/nasa_side_by_side.py, nasa_qsmr.py and quadrotor.py. Same frames and rules as nasa_family.py: glTF axes,
metres; what belongs to a rotor is drawn about its hub, shaft up, for a rotor that turns clockwise seen from above.
"""
import copy
import math

import bmesh
import nasa_family as N
import numpy as np
from mathutils import Vector
from nasa_family import F, K, MM, X, Y, Z, curve, smooth, unit


# ================================================================ bodies

class Fuselage(N.Fuselage):
    """The library's, finding places on the skin in fewer steps and remembering them (screens ask for hundreds)."""

    def __init__(self, hull, lines):
        super().__init__(hull, lines)
        self.known = {}

    def at(self, field, xy, tri):
        """The library asks at the middle of a triangle; on a round hull that loses pieces of a 4 mm joint. A thin
        triangle with all its corners on the edges of a joint belongs to it."""
        v = super().at(field, xy, tri)
        if any(field is f for f in [*self.d.get('hatches', {}).values(), *self.d.get('rings', [])]):
            corners = np.abs(self.sheet.at(field, xy[:, 0], xy[:, 1]))[tri]
            q = self.hull.point(xy[:, 0], xy[:, 1])[tri]
            edges = q - np.roll(q, -1, 1)
            thin = np.linalg.norm(np.cross(edges[:, 0], edges[:, 1]), axis=1) / np.linalg.norm(edges, axis=2).max(1)
            v = np.where((corners.max(1) < N.SEAM / 2 + .8 * MM) & (thin < N.SEAM + 1 * MM) & (corners.min(1) > .8 * MM), 0., v)
        return v

    def _reach(self, line, a, b):
        key = tuple(np.round([*line(a), *line(b)], 7))
        if key not in self.known:
            f = lambda t: float(self.hull.height(np.array(line(t), float)))
            fa, fb = f(a), f(b)
            if fa < 0 < fb:
                last = 0
                for _ in range(30):                                     # the Illinois method: a bracket that closes from both ends
                    t = b - fb * (b - a) / (fb - fa)
                    ft = f(t)
                    if ft < 0:
                        a, fa, fb, last = t, ft, fb * (.5 if last < 0 else 1), -1
                    else:
                        b, fb, fa, last = t, ft, fa * (.5 if last > 0 else 1), 1
                    if abs(ft) < 2e-6 or b - a < 1e-6:
                        break
                q = np.array(line(t), float)
                self.known[key] = Vector(q) - Z * self.middle, Vector(self.hull.onto(q)[1])
            else:
                self.known[key] = super()._reach(line, a, b)
        q, n = self.known[key]
        return q.copy(), n.copy()


class Can:
    """A body of revolution about a vertical line: radius by height. Arms are faired into it."""

    def __init__(self, x, z, stations):
        self.x, self.z, self.r = x, z, curve(stations)
        self.y0, self.y1 = min(s[0] for s in stations), max(s[0] for s in stations)

    def onto(self, P):
        P = np.asarray(P, float)
        a = np.arctan2(P[..., 2] - self.z, P[..., 0] - self.x)
        y = np.clip(P[..., 1], self.y0 + 1e-3, self.y1 - 1e-3)
        r, k = self.r(y), (self.r(y + 1e-4) - self.r(y - 1e-4)) / 2e-4
        n = unit(np.stack([np.cos(a), -k, np.sin(a)], -1))
        return np.stack([self.x + r * np.cos(a), y, self.z + r * np.sin(a)], -1), n

    def height(self, P):
        q, n = self.onto(P)
        return np.sum((np.asarray(P, float) - q) * n, -1)


class Cowl:
    """A nacelle along x with rounded-square sections: stations (x, inner z, outer z, half height), middle height y."""

    def __init__(self, y, stations, power=2.35):
        s = np.array(stations, float)
        self.y, self.p = y, power
        self.zi, self.zo, self.h = (curve(list(zip(s[:, 0], s[:, k]))) for k in (1, 2, 3))
        self.x0, self.x1 = s[:, 0].min(), s[:, 0].max()

    def field(self, P):
        x = np.clip(P[..., 0], self.x0, self.x1)
        a, b = self.zi(x), self.zo(x)
        u, v = np.abs(P[..., 2] - (a + b) / 2) / ((b - a) / 2), np.abs(P[..., 1] - self.y) / self.h(x)
        return (u ** self.p + v ** self.p + 1e-12) ** (1 / self.p) - 1

    def onto(self, P):
        Q = np.array(P, float)
        for _ in range(5):
            f = self.field(Q)
            g = np.stack([(self.field(Q + d) - self.field(Q - d)) / 2e-5 for d in np.eye(3) * 1e-5], -1)
            k = np.maximum(np.linalg.norm(g, axis=-1, keepdims=True), 1e-6)
            Q = Q - g / k * (f[..., None] / k)
        g = np.stack([(self.field(Q + d) - self.field(Q - d)) / 2e-5 for d in np.eye(3) * 1e-5], -1)
        return Q, unit(g)

    def height(self, P):
        q, n = self.onto(P)
        return np.sum((np.asarray(P, float) - q) * n, -1)

    def ring(self, x, count, grow=0.0):
        t = np.linspace(0, 2 * math.pi, count, endpoint=False)
        e = 2 / self.p
        a, b, h = float(self.zi(x)), float(self.zo(x)), float(self.h(x))
        c, s = np.cos(t), np.sin(t)
        return np.column_stack([np.full(count, x), self.y + (h + grow) * np.sign(s) * np.abs(s) ** e, (a + b) / 2 + ((b - a) / 2 + grow) * np.sign(c) * np.abs(c) ** e])

    def draw(self, p, xs, mat, n=56, grow=0.0):
        """From xs[0] on; forward or aft."""
        rows = [self.ring(x, N.seg(n), grow) for x in xs]
        N.lay(p, rows, mat, xs[0] > xs[-1])

    def band(self, p, x, mat='seam', wide=4 * MM, n=56, grow=.7 * MM):
        self.draw(p, [x - wide / 2, x + wide / 2], mat, n, grow)

    def line(self, p, x0, x1, y, side, mat='seam', wide=4 * MM, grow=.8 * MM):
        """A split line along the cowl at height y on the inner (-1) or outer (1) side."""
        rows = []
        for x in np.linspace(x0, x1, 17):
            a = np.array([(x, y + s * wide / 2, float(self.zo(x) if side > 0 else self.zi(x))) for s in (-1, 1)])
            q, m = self.onto(a)
            rows.append(q + m * grow)
        p.grid([[Vector(v) for v in r] for r in rows], F[mat], flip=side > 0)


class Arm(N.Surface):
    """A rotor arm: the fitted aerofoils with the bends eased and the whole arm led onto the pod that carries the rotor.
    end: (z of the pod, x, y, chord, thickness); start: the station it leaves the fitted line at; soft: half width of the easing."""

    def __init__(self, shape, end, start=.95, soft=.35):
        super().__init__(shape)
        z1, px, py, chord, thick = end
        s = np.linspace(self.at[0], z1 + .35, 121)
        plain = lambda q: N.Surface.values(self, q)
        k = np.linspace(-1, 1, 21)
        w = np.cos(k * math.pi / 2) ** 2
        raw = []
        for q in s:
            wide = min(soft, max(q - self.at[0], .02))
            raw.append(sum(a * plain(q + wide * b) for a, b in zip(w, k)) / w.sum())
        half = lambda v: float(np.interp(.35, np.linspace(0, 1, 200), self.half_of(v, np.linspace(0, 1, 200))))
        centre = lambda v: sum(v[7 + i] * .5 ** i for i in range(5))
        last = raw[int(np.argmin(np.abs(s - z1)))]
        dx, dy = px - (last[0] + last[1]) / 2, py - centre(last)
        out = []
        for q, v in zip(s, raw):
            u = np.clip((q - start) / (z1 - start), 0, 1.1)
            t = u ** 1.25
            thin = float(smooth(min(u, 1)))
            c, m = v[0] - v[1], (v[0] + v[1]) / 2 + dx * t
            c += (chord - c) * thin
            grow = 1 + (thick / 2 / half(v) - 1) * thin
            v = v.copy()
            v[0], v[1] = m + c / 2, m - c / 2
            v[2:7] *= grow
            v[7] += dy * t
            out.append(v)
        self.at, self.rows = s, np.array(out)

    @staticmethod
    def half_of(v, u):
        h = v[2:7]
        return np.sqrt(u) * (1 - u) * h[0] + u * (1 - u) * (h[1] + h[2] * u + h[3] * u * u)


def band(p, w, s, mat='seam', wide=4 * MM, grow=.9 * MM, n=None):
    """A joint line round an aerofoil or arm at a station."""
    if N.LOD:
        return
    N.lay(p, [w.ring(q, n, inset=-grow) for q in (s - wide / 2, s + wide / 2)], mat, N.rows_flip(w))


def shaft_cover(p, w, s0, s1, frac=.42, half=.062, high=.030, mat='boom', joints=0, ends=(.0, .0)):
    """The hinged cover over a drive shaft (or the cable duct) along the top of an arm, with its joints and quick-release studs."""
    if N.LOD:
        return
    m = 11

    def row(s, k=1.0, lift=0.0):
        le, te, h, mid = w.foil(s)
        x = le - frac * (le - te)
        out = []
        for a in np.linspace(math.pi, 0, m):
            q = x - half * math.cos(a) * 1.0
            u = np.clip((le - q) / (le - te), .02, .98)
            y = float(mid(u) + h(u))
            out.append(Vector((q, y - .003 + lift + high * k * math.sin(a) ** .55, s)))
        return out
    n = 25
    rows = []
    for i, t in enumerate(np.linspace(0, 1, n)):
        k = 1.0
        if ends[0]:
            k = min(k, math.sqrt(max(1 - max(0, 1 - t * (s1 - s0) / ends[0]) ** 2, 1e-4)))
        if ends[1]:
            k = min(k, math.sqrt(max(1 - max(0, 1 - (1 - t) * (s1 - s0) / ends[1]) ** 2, 1e-4)))
        rows.append(row(s0 + (s1 - s0) * t, k))
    p.grid(rows, F[mat], flip=True)
    for j in range(joints):
        s = s0 + (s1 - s0) * (j + 1) / (joints + 1)
        p.grid([row(s - .002, 1, .0009), row(s + .002, 1, .0009)], F['seam'], flip=True)
    for j in range(joints + 1):
        s = s0 + (s1 - s0) * (j + .5) / (joints + 1)
        if ends[0] and s - s0 < ends[0]:
            continue
        r = row(s)
        for q, d in ((r[1], -1), (r[-2], 1)):
            N.stud(p, q + Vector((d * .001, .002, 0)), Vector((d * .75, .66, 0)), 6.5 * MM)


def tip_light(p, q, n, along, colour, seat=True):
    if seat:
        N.bezel(p, q, n, along)
    else:
        N.flush_light(p, q, n, along, colour)


# ================================================================ rotors

def blades(p, tip, count, root, chord, pitch, thick, back=lambda s: 0., sag=lambda s: 0., phase=0.0, shank=None, tip_mat='tip',
           strip=(.24, .985), wrap=.085, cap_from=.955, stations=26, n=10, tab=None, tone='carbon'):
    """Main rotor blades of a rotor turning clockwise seen from above. chord(s) in metres, pitch(s) in degrees and thick(s)
    of the chord over s = r / tip; back and sag in parts of the radius. The leading edge carries a flush metal erosion strip
    over `strip`, wrap of the chord deep; shank: (radius, s it stays round to, s where the aerofoil is complete)."""
    if N.LOD:
        for k in range(count):
            N.leaf(p, tone, tip_mat, root, tip, chord, pitch, -1, phase + 2 * math.pi * k / count, 0.0, camber=.03, half=.0015)
        return
    s0 = root / tip
    ss = s0 + (1 - s0) * (1 - np.cos(np.linspace(0, math.pi, stations))) / 2
    ss = np.unique(np.concatenate([ss[np.abs(ss[:, None] - np.array([*strip, cap_from])).min(1) > .008], [*strip, cap_from, .993, .9985]]))
    if shank:
        ss = np.unique(np.concatenate([ss, np.linspace(shank[1], shank[2], 8)]))
    ss = ss[ss <= 1]
    for k in range(count):
        az = phase + 2 * math.pi * k / count
        d, tan = Vector((math.cos(az), 0, -math.sin(az))), Vector((math.sin(az), 0, math.cos(az)))
        rows = []
        for s in ss:
            c, th = chord(s), math.radians(pitch(s))
            end = math.sqrt(max(0, 1 - max(0, (s - .985) / .0151) ** 2)) if s > .985 else 1.0     # the tip cap rounds over
            sec = K.naca(.028 if s > .3 else .012, .4, thick(s) * max(end, .12), n)
            w = 1.0
            if shank:
                w = float(smooth((s - shank[1]) / (shank[2] - shank[1])))
            ring = []
            for i, (x, y) in enumerate(sec):
                a, h = (.27 - x) * c + back(s) * tip, y * c
                if w < 1:
                    e = math.sqrt(max(0, x - x * x)) * (1 if i < n else -1)
                    a, h = a * w + (1 - 2 * x) * shank[0] * (1 - w), h * w + 2 * e * shank[0] * (1 - w)
                ring.append(d * (s * tip) + tan * (a * math.cos(th) - h * math.sin(th)) + Y * (a * math.sin(th) + h * math.cos(th) + sag(s) * tip))
            rows.append(ring)
        chordwise = [x for x, _ in K.naca(0, .4, .1, n)]
        nose = [i for i, x in enumerate(chordwise) if x <= wrap + 1e-6 or i == n - 1]
        a, b, m = max(min(nose) - 0, 1), max(nose), len(chordwise)
        i0, i1 = (int(np.argmin(np.abs(ss - q))) for q in strip)
        cap = int(np.argmin(np.abs(ss - cap_from)))
        sheet = lambda r0, r1, j0, j1, mat: r1 > r0 and p.grid([r[j0:j1 + 1] for r in rows[r0:r1 + 1]], F[mat], flip=False)
        end = len(ss) - 1
        for r0, r1, mat in ((0, cap, tone), (cap, end, tip_mat)):
            sheet(r0, r1, 0, a, mat), sheet(r0, r1, b, m - 1, mat)
            p.grid([[r[m - 1], r[0]] for r in rows[r0:r1 + 1]], F[mat], flip=False)
        sheet(0, i0, a, b, tone), sheet(i0, i1, a, b, 'erosion'), sheet(i1, end, a, b, tip_mat)
        for r, mat in ((rows[0], tone), (rows[-1], tip_mat)):
            q = [p.bm.verts.new(K.g2b(v)) for v in (r if r is rows[0] else r[::-1])]
            p.bm.faces.new(q).material_index = p.slot(F[mat])
        if tab:
            s, c, th = tab, chord(tab), math.radians(pitch(tab))
            fore, up = tan * math.cos(th) + Y * math.sin(th), Y * math.cos(th) - tan * math.sin(th)
            p.box(d * (s * tip) + Y * (sag(s) * tip) - fore * (c * .73 - back(s) * tip + .008), (.055 * tip, .003, .034), F[tone], axes=(d, up, d.cross(up)))
    bmesh.ops.remove_doubles(p.bm, verts=p.bm.verts, dist=1e-6)
    bmesh.ops.recalc_face_normals(p.bm, faces=p.bm.faces)


def collective_blades(p, tip, count, grip, chord, phase, stations=26, n=10, *, swept=.09, taper=.52, twist=-10., collective=9.5, tip_mat='tip', droop=0.):
    """Blades for N.helicopter_head: a flat root between the grip's plates, then a constant chord out to a swept, tapered tip."""
    root = grip * .84
    a, b, ends = root / tip, (grip + .50 + .02 * tip) / tip, 1 - swept
    width = lambda s: float(np.interp(s, [a, a + .012, b, ends, 1 - swept * .45, 1], [.080, .090, chord, chord, chord * (.5 + taper / 2 + .10), chord * taper]))
    pitch = lambda s: (collective + twist * (s - .75)) * float(np.interp(s, [a, b], [0, 1]))
    thick = lambda s: float(np.interp(s, [a, a + .5 * (b - a), b, .8, 1], [.44, .25, .125, .11, .085]))
    back = lambda s: -.62 * chord / tip * max(0, (s - ends) / swept) ** 1.7
    blades(p, tip, count, root, width, pitch, thick, back, lambda s: -droop * s * s, phase, tip_mat=tip_mat, strip=(b + .01, .985), tab=.74, stations=stations, n=n)


def scissors(p, mast, swash, az, up=-.10):
    """The drag link that turns the upper swashplate ring with the mast: a clamp on the mast, two levers, three pins."""
    if N.LOD:
        return
    d, side = Vector((math.cos(az), 0, -math.sin(az))), Vector((math.sin(az), 0, math.cos(az)))
    p.turn([(mast, up - .022), (mast + .016, up - .020), (mast + .016, up + .020), (mast, up + .022)], 'alloy', (0, 0, 0), Y, 32)
    a, c = d * (mast + .020) + Y * up, d * (mast * 2.5) + Y * (swash + .018)
    knee = (a + c) / 2 + d * (.030 + .12 * abs(up - swash))
    for q, r in ((a, knee), (knee, c)):
        v = (r - q).normalized()
        w = side.cross(v)
        p.block((q + r) / 2, ((r - q).length + .012, .012, .034), 'alloy', .003, axes=(v, w, side))
    for q in (a, knee, c):
        N.rod_end(p, q, side, .012, .021)


class fewer:
    """While this holds, round parts are drawn with a share of their sides: a head has a hundred small ones."""

    def __init__(self, share):
        self.share = share

    def __enter__(self):
        self.seg, self.beam = N.seg, N.beam
        N.seg = lambda n: max(6 if n < 30 else 8, 2 * round(n * self.share / 2))
        if self.share < .5 and N.LOD == 0:
            N.beam = lambda p, at, axes, rows, mat, power=3.0, n=None: self.beam(p, at, axes, rows, mat, power, 12)

    def __exit__(self, *_):
        N.seg, N.beam = self.seg, self.beam


def collective_head(p, count, kind='articulated', radius=.17, grip=.60, phase=0., mast=.060, swash=-.24, cap=None, share=.62):
    """N.helicopter_head with the rest of what turns: scissors between two blades and the fairing over the hub."""
    if N.LOD == 2:
        p.turn([(radius * .9, -.05), (radius * .9, .05), (0, .06)], 'alloy', n=40)
        p.turn([(mast, swash - .04), (mast, -.05)], 'steel', n=32)
        for k in range(count):
            az = phase + 2 * math.pi * k / count
            d = Vector((math.cos(az), 0, -math.sin(az)))
            N.beam(p, Vector((0, 0, 0)), (d, Y, d.cross(Y)), [(radius * .5, .055, .05), (grip * 1.05, .045, .046)], 'dark_metal', 4, 4)
    else:
        with fewer(N.pick(share, .30)):
            N.helicopter_head(p, (0, 0, 0), count, kind, radius=radius, grip=grip, phase=phase, mast=mast, swash=swash, turn=-1)
            for k in ((0, count // 2) if count % 2 == 0 else (0,)):
                scissors(p, mast, swash, phase + math.pi / count + 2 * math.pi * k / count)
    if cap:                                                            # the hub's fairing: (radius, foot, top)
        r, y0, h = cap[0], cap[1], cap[2] - cap[1]
        t = np.linspace(0, math.pi / 2 - .02, N.pick(12, 5, 3))
        if y0 > .11 and N.LOD < 2:
            p.turn([(radius * .50, .098), (radius * .56, y0 + .004)], 'alloy', n=36)
        p.turn([(0, y0 - .004), (r * .955, y0 - .004), (r * .99, y0), (r, y0 + .008)], 'dark_metal', n=52)
        p.turn([(r * math.cos(a) ** .80, y0 + .008 + (h - .008) * math.sin(a)) for a in t] + [(0, y0 + h)], 'nacelle', n=52)
        if N.LOD == 0:
            a = .30
            for k in range(8):
                b = 2 * math.pi * k / 8
                N.stud(p, Vector((r * math.cos(a) ** .80 * math.cos(b), y0 + .008 + (h - .008) * math.sin(a), r * math.cos(a) ** .80 * math.sin(b))), Vector((math.cos(b), .35, math.sin(b))).normalized(), 7 * MM)


def servo_set(p, deck, count=3, mast=.060, swash=-.24, phase=.5, spread=.030, sunk=.10):
    """What stands still under the swashplate: servos sunk in the deck, their rods up to the lower ring, boots where they come
    out, and the scissors that keep that ring from turning. About the hub; deck: height of the deck there."""
    if N.LOD == 2:
        return
    lug = mast * 2.72 + .020
    for k in range(count):
        a = phase + 2 * math.pi * k / count
        d = Vector((math.cos(a), 0, -math.sin(a)))
        foot, top = d * (lug + spread) + Y * (deck - .02), d * lug + Y * (swash - .022)
        v, long = (top - foot).normalized(), (top - foot).length
        p.turn([(.036, 0), (.036, .030), (.030, .040), (.026, .046), (.026, .046 + (long - .046) * .25), (.013, .05 + (long - .046) * .28)], 'dark_metal', foot, v, 20)
        p.turn([(.012, .04), (.012, long)], 'steel', foot, v, 14)
        if N.LOD == 0:
            p.turn([(.052, .018), (.052, .026), (.044, .030), (.036, .031)], 'alloy', foot, Y, 22)
            p.block(d * (lug - .024) + Y * (swash - .022), (.060, .016, .028), 'dark_metal', .003, axes=(d, Y, d.cross(Y)))
            N.rod_end(p, top, d.cross(Y), .014, .012)
    if N.LOD == 0:                                                    # the still ring's own scissors, down to the deck
        a = phase + math.pi / count
        d, side = Vector((math.cos(a), 0, -math.sin(a))), Vector((math.sin(a), 0, math.cos(a)))
        q, r = d * (mast * 2.55) + Y * (swash - .022), d * (mast * 2.4) + Y * (deck + .012)
        knee = (q + r) / 2 + d * .055
        for s, e in ((q, knee), (knee, r)):
            v = (e - s).normalized()
            p.block((s + e) / 2, ((e - s).length + .010, .010, .030), 'alloy', .003, axes=(v, side.cross(v), side))
        for s in (q, knee, r):
            N.rod_end(p, s, side, .011, .019)


def clamp_hub(p, count, phase, radius=.225, socket=.505, shank=.054, stand=.075, cap=(.245, .298)):
    """A rigid hub for a rotor that is governed by its speed: one forged star bolted to the motor's flange, a split clamp round
    every blade's root, no hinge, no pitch gear; a low cap over the middle."""
    n = 44
    p.turn([(radius * .62, -stand - .002), (radius * .62, -.050), (radius * .80, -.046), (radius * .86, -.036), (radius * .86, .036), (radius * .80, .046), (radius * .50, .050), (radius * .50, .062), (0, .062)], 'alloy', n=n)
    if N.LOD < 2:
        p.nuts((0, -.046, 0), -Y, radius * .73, 12, 9 * MM)
    r = shank
    for k in range(count):
        az = phase + 2 * math.pi * k / count
        d, tan = Vector((math.cos(az), 0, -math.sin(az))), Vector((math.sin(az), 0, math.cos(az)))
        ax = (d, Y, tan)
        o = Vector((0, 0, 0))
        if N.LOD == 2:
            N.beam(p, o, ax, [(radius * .4, .07, .046), (socket, .062, .05)], 'alloy', 3)
            continue
        N.beam(p, o, ax, [(radius * .35, .098, .040), (radius * .74, .088, .042), (radius * 1.02, .073, .052), (radius * 1.24, r + .020, r + .016), (radius * 1.34, r + .017, r + .016)], 'alloy', 2.7, N.pick(24, 12, 6))
        p.turn([(r + .016, radius * 1.30), (r + .016, socket - .010), (r + .010, socket), (r + .001, socket)], 'alloy', o, d, 32)
        if N.LOD:
            continue
        for x in (radius * 1.56, radius * 1.86, radius * 2.16):         # the clamp's ears and their bolts, both sides of the split
            for s in (1, -1):
                p.block(d * x + tan * s * (r + .024), (.040, .034, .030), 'alloy', .005, axes=ax)
                for t in (1, -1):
                    p.turn([(.0095, .016), (.0095, .025), (.0062, .026), (.0062, .031), (0, .031)], 'steel', d * x + tan * s * (r + .026), Y * t, 8)
        for s in (1, -1):
            a, b = radius * 1.36, socket - .012
            p.block(d * (a + b) / 2 + tan * s * (r + .0165), (b - a, .0024, .0022), 'shade', 0, axes=ax)
        p.turn([(r + .003, socket - .002), (r + .003, socket + .012), (r, socket + .016)], 'rubber', o, d, 26)
        p.turn([(r + .002, socket - .004), (r - .004, socket - .010), (0, socket - .010)], 'shade', o, d, 26)      # closed behind the blade, which is not drawn while it spins
    rc, h = cap
    t = np.linspace(0, math.pi / 2 - .02, N.pick(9, 4, 3))
    p.turn([(rc * .5, .050), (rc * .965, .050), (rc, .058)], 'dark_metal', n=n)
    p.turn([(rc * math.cos(a), .058 + h * math.sin(a)) for a in t] + [(0, .058 + h)], 'nacelle', n=n)
    if N.LOD == 0:
        a = .22
        for k in range(8):
            b = 2 * math.pi * k / 8
            N.stud(p, Vector((rc * math.cos(a) * math.cos(b), .058 + h * math.sin(a), rc * math.cos(a) * math.sin(b))), Vector((math.cos(b), .25, math.sin(b))).normalized(), 7 * MM)


def speed_blades(p, tip, count, phase, shank=.054, root=.36, tip_mat='body'):
    """Fixed-pitch blades with the twist of a rotor that hovers at one pitch: a round root, wide inboard, thin at the tip."""
    chord = lambda s: float(np.interp(s, [.05, .14, .20, .30, .5, .75, .93, .975, 1], [.16, .24, .315, .335, .325, .285, .235, .195, .110]))
    pitch = lambda s: float(np.interp(s, [.06, .13, .2, .3, .4, .5, .62, .75, .88, 1], [31, 31, 28.5, 23, 18.4, 15.2, 12.5, 10.4, 8.8, 7.6]))
    thick = lambda s: float(np.interp(s, [.05, .16, .25, .4, .7, 1], [.34, .24, .17, .135, .11, .08]))
    back = lambda s: -.012 * max(0, (s - .90) / .10) ** 1.8
    blades(p, tip, count, root, chord, pitch, thick, back, phase=phase, shank=(shank, .118, .205), tip_mat=tip_mat, strip=(.235, .985), stations=21, n=9)


# ================================================================ what carries a rotor at the end of an arm

GEAR_POD = [(-.600, .120), (-.565, .172), (-.500, .212), (-.420, .226), (-.350, .222), (-.300, .204), (-.284, .190)]


def gearbox_pod(p, lamp=None):
    """A right-angle gearbox at the end of a cross-shafted arm, about the hub: a faired case, its finned oil sump below, the
    mast's bearing cover on top."""
    n = 52
    p.turn([(r, y) for y, r in dense(GEAR_POD, N.pick(12, 8, 5))], 'boom', n=n)
    p.turn([(.190, -.284), (.184, -.278), (.150, -.276)], 'boom', n=n)
    p.turn([(.150, -.278), (.150, -.262), (.118, -.254), (.100, -.248), (.092, -.244), (.056, -.244)], 'alloy', n=44)
    p.turn([(0, -.655), (.060, -.654), (.096, -.644), (.112, -.628), (.116, -.606), (.120, -.600)], 'alloy', n=n)
    if N.LOD:
        return
    p.nuts((0, -.262, 0), Y, .134, 12, 8 * MM)
    p.turn([(.0615, -.246), (.0615, -.240), (.056, -.236)], 'rubber', n=36)
    for i in range(20):                                                # cooling ribs round the sump
        a = 2 * math.pi * i / 20
        d, tan = Vector((math.cos(a), 0, math.sin(a))), Vector((-math.sin(a), 0, math.cos(a)))
        p.box(d * .111 + Y * -.627, (.024, .040, .004), F['alloy'], axes=(d, Y, d.cross(Y)))
    p.turn([(.017, 0), (.017, .010), (.011, .012), (.011, .020), (0, .020)], 'steel', (.030, -.653, 0), -Y, 6)     # drain plug
    can = Can(0, 0, GEAR_POD)
    rs = float(can.r(-.545))
    p.turn([(float(can.r(y)) + .0009, y) for y in (-.547, -.543)], 'seam', n=n)
    for i in range(14):
        a = 2 * math.pi * (i + .5) / 14
        q, m = can.onto(np.array((math.cos(a) * rs, -.528, math.sin(a) * rs)))
        N.stud(p, Vector(q), Vector(m), 6 * MM)


MOTOR_POD = [(-.680, .070), (-.655, .135), (-.600, .195), (-.520, .234), (-.440, .250), (-.360, .252), (-.305, .248)]


def motor_pod(p):
    """A direct-drive motor on the end of an arm, about the hub: ribbed can with its air gap, the fairing it stands in with
    inverter fins below, cooling slots round its foot."""
    n = 56
    p.turn([(r, y) for y, r in dense(MOTOR_POD, N.pick(12, 8, 5))], 'boom', n=n)
    p.turn([(0, -.684), (.046, -.684), (.070, -.680)], 'boom', n=n)
    p.turn([(.248, -.305), (.240, -.298), (.205, -.298)], 'boom', n=n)
    base, top, r = -.292, -.088, .236
    p.turn([(r * .86, base - .010), (r * .86, base + .010)], 'shade', n=48)
    p.turn([(r * .86, base + .008), (r * .985, base + .008), (r, base + .016), (r, top - .026), (r * .97, top - .012), (r * .88, top), (r * .52, top), (r * .52, top + .012), (.05, top + .012)], 'alloy', n=n)
    if N.LOD:
        return
    for i in range(48):
        a = 2 * math.pi * (i + .5) / 48
        d = Vector((math.cos(a), 0, math.sin(a)))
        p.box(d * (r + .0035) + Y * ((base + top) / 2 - .004), (.013, (top - base) * .72, .0045), F['alloy'], axes=(d, Y, d.cross(Y)))
    for i in range(16):                                                # cooling holes in the top plate
        a = 2 * math.pi * i / 16
        d, tan = Vector((math.cos(a), 0, math.sin(a))), Vector((-math.sin(a), 0, math.cos(a)))
        N.lid(p, [Y * (top + .0012) + d * (r * .70 + r * .095 * math.cos(t)) - tan * r * .075 * math.sin(t) for t in np.linspace(0, 2 * math.pi, 14, endpoint=False)], 'shade', False)
    can = Can(0, 0, MOTOR_POD)
    p.turn([(float(can.r(y)) + .0009, y) for y in (-.402, -.398)], 'seam', n=n)
    for i in range(16):
        a = 2 * math.pi * (i + .5) / 16
        q, m = can.onto(np.array((math.cos(a) * .25, -.375, math.sin(a) * .25)))
        N.stud(p, Vector(q), Vector(m), 6 * MM)
    for i in range(18):                                                # the inverter's heat sink shows through the belly
        a = 2 * math.pi * i / 18
        d = Vector((math.cos(a), 0, math.sin(a)))
        for y, long in ((-.622, .050),):
            q, m = (Vector(v) for v in can.onto(np.array((d.x * .18, y, d.z * .18))))
            up = (Y - m * m.y).normalized()
            p.box(q + m * .004, (long, .014, .004), F['dark_metal'], axes=(up, m, up.cross(m)))


def dense(profile, count):
    f = curve(profile)
    ys = np.linspace(profile[0][0], profile[-1][0], count)
    return [(float(y), float(f(y))) for y in ys]


def carry(p, w, skin, pod, inside, z1, joint, mats=('body', 'boom'), along=(.10, .055), across=(.12, .060), steps=15, around=None):
    """An arm between the hull and the pod at z1, a fillet at both ends; the paint changes at the `joint`."""
    net = np.array([w.ring(q, around if N.LOD == 0 else None) for q in np.linspace(inside, z1, N.pick(49, 33, 25))])
    thin = lambda foot: .30 + .70 * smooth((foot[:, 0] - foot[:, 0].min()) / .22)      # a short fillet at the sharp edge
    low, start = N.fair(net, skin, along[0], across[0], N.pick(7, 3, 2), thin)
    high, end = N.fair(net[::-1], pod, along[1], across[1], N.pick(5, 3, 2))
    end = len(net) - 1 - end
    split = np.full(net.shape[1], (joint - inside) / (z1 - inside) * (len(net) - 1))
    flip = N.rows_flip(w)
    N.lay(p, low, mats[0], flip), N.lay(p, high, mats[1], not flip)
    N.lay(p, N.follow(net, start, N.pick(4, 1, 1), split), mats[0], flip)
    N.lay(p, N.follow(net, split, N.pick(steps, 3, 2), end), mats[1], flip)


def tip_cap(p, w, s0, s1, mat='body', steps=None):
    """N.round_tip for either end of a surface: from s0 out to s1."""
    steps = steps or N.pick(6, 3, 2)
    _, _, half, _ = w.foil(s0)
    thick = float(half(np.array(.35)))
    rows = [w.ring(s1 - (s1 - s0) * (1 - math.sin(a)), inset=thick * (1 - math.cos(a)) * .95) for a in np.linspace(0, math.pi / 2, steps + 1)]
    flip = N.rows_flip(w) != (s1 < s0)
    N.lay(p, rows, mat, flip)
    N.lid(p, rows[-1], mat, flip)


# ================================================================ undercarriage

def cross_tube(p, body, x, z, y, radius=.036, wide=1.0, mat='nacelle', lean=0.0, shoulder=.62, fair=True):
    """The starboard half of a bent cross tube: out of a saddle in the belly at x, straight, then down to the skid at (z, y)."""
    a, b = 0., 2.
    drop = -.62
    base = float(body.axis(x))
    for _ in range(40):
        m = (a + b) / 2
        a, b = (m, b) if body.height(np.array((x, base + drop * m - .15, m))) < 0 else (a, m)
    root = Vector((x, base + drop * a - .15, a))
    path = [root + Vector((0, .060, -.075)), root, root + Vector((lean * .2, (y - root.y) * .22, (z - root.z) * .42)), root + Vector((lean * .6, (y - root.y) * .58, (z - root.z) * .80)), Vector((x + lean, y + .10, z - .012)), Vector((x + lean, y, z))]
    line = K.spline(path, N.pick(4, 3, 2))
    rows, n = [], N.pick(14, 9, 6)
    for i, q in enumerate(line):
        t = (line[min(i + 1, len(line) - 1)] - line[max(i - 1, 0)]).normalized()
        side = X.cross(t).normalized()
        fore = t.cross(side).normalized()
        if fore.x < 0:
            fore = -fore
        ring = []
        for k in np.linspace(0, 2 * math.pi, n, endpoint=False):
            c, s = math.cos(k), math.sin(k)
            ring.append(q + fore * radius * wide * c * (1.0 if c > 0 or not fair else 1.9) + side * radius * s * (1 if c > 0 or not fair else (1 - .75 * abs(c))))
        rows.append(ring)
    v = rows[0]
    way = (line[1] - line[0]).dot((v[1] - v[0]).cross(v[n // 3] - v[0])) > 0
    p.grid(rows, F[mat], close_v=True, flip=way)
    if N.LOD == 0:                                                     # saddle on the belly
        q, m = (Vector(v) for v in body.onto(np.array(root)))
        u = (X - m * m.x).normalized()
        N.blister(p, q + u * .11 + m * .0, -u, m, .24, .055, .020, 'body')
        for s in (1, -1):
            for t in (1, -1):
                g = q + u * s * .060 + u.cross(m) * t * .062
                g, h = (Vector(v) for v in body.onto(np.array(g)))
                N.stud(p, g, h, 7 * MM)
    return root


def skid(p, x0, x1, z, legs, ground=0.0, radius=.038, toe=.36, mat='nacelle'):
    """The starboard skid tube with its turned-up toe, end plug, wear shoes, saddles at the legs, a handling lug and a step."""
    y = ground + radius + .006
    path = [Vector((x0, y, z)), Vector(((x0 + x1) / 2, y, z)), Vector((x1, y, z))]
    bend = [Vector((x1 + toe * a, y + toe * b, z - .015 * b)) for a, b in ((.30, .012), (.58, .09), (.82, .26), (.97, .52))]
    p.tube(path + K.spline([path[-1]] + bend, N.pick(5, 3, 2))[1:], radius, F[mat], N.seg(22) if N.LOD < 2 else 6)
    if N.LOD:
        return y
    p.turn([(radius + .003, 0), (radius + .003, .020), (radius * .6, .028), (0, .028)], 'rubber', (x0 + .012, y, z), -X, 22)
    for a, b in ((x0 + .06, x0 + .62), (x0 + .74, x1 - .70), (x1 - .58, x1 - .02)):
        p.block(((a + b) / 2, ground + .004, z), (b - a, .008, radius * 1.25), 'steel', .002)
        for x in (a + .04, b - .04):
            p.turn([(.010, 0), (.010, .006), (0, .006)], 'steel', (x, y, z + radius * .97), Z, 8)
    for x in legs:
        p.turn([(radius, -.085), (radius + .008, -.080), (radius + .008, .080), (radius, .085)], 'alloy', (x, y, z), X, 26)
        for s in (1, -1):
            p.turn([(radius + .008, s * .055 - .008), (radius + .0135, s * .055 - .007), (radius + .0135, s * .055 + .007), (radius + .008, s * .055 + .008)], 'steel', (x, y, z), X, 26)
    x = sum(legs) / 2
    for s in (1, -1):                                                  # lugs for the ground-handling wheels
        q = Vector((x + s * .16, y + radius + .016, z))
        p.block(q, (.050, .050, .012), 'alloy', .004)
        p.turn([(.012, -.008), (.012, .008), (0, .008)], 'steel', q + Y * .008, Z, 12)
        p.turn([(.012, .008), (0, .008)], 'steel', q + Y * .008, -Z, 12)
    return y


def step(p, fus, x, y, length=.42, out=.17, mat='alloy'):
    """A fixed boarding step under the door: a grooved tread on two brackets."""
    if N.LOD == 2:
        return
    q, n = fus.side(x, y)
    c = q + Z * (out - .06)
    p.block(c, (length, .014, .115), mat, .004)
    if N.LOD:
        return
    for k in range(6):
        p.box(c + Vector((0, .0085, -.045 + k * .018)), (length - .03, .004, .006), F['rubber'])
    for s in (1, -1):
        a = fus.side(x + s * length * .33, y)
        p.block((a[0] + c + X * s * length * .33) / 2 + Y * -.012, (.016, .022, out - .02), mat, .003)
        p.revolve([(.034, -.012), (.034, .004), (.026, .008), (0, .008)], F['body'], *a, 12)


# ================================================================ inlets, exhausts, screens

def exhaust(p, at, axis, radius=.10, long=.16, mat='titanium', flat=1.0):
    """A jet pipe: outer skin, rolled lip, dark bore with the turbine's cone deep inside."""
    r = radius
    p.turn([(r * 1.02, -.16), (r, long * .3), (r * .96, long - .006), (r * .945, long)], mat, at, axis, 36)
    p.turn([(r * .945, long), (r * .92, long - .004), (r * .90, long - .05)], mat, at, axis, 36)
    p.turn([(r * .90, long - .05), (r * .86, long - .14), (r * .84, -.09), (0, -.09)], 'shade', at, axis, 36)
    if N.LOD == 0:
        p.turn([(r * .42, -.09), (r * .36, long * .25), (r * .18, long * .55), (0, long * .66)], 'dark_metal', at, axis, 24)


def screen(p, fus, points, cols, rows, bar=.0042, mat='mesh', sink=.012):
    """A wire screen over an opening: points(u, v) -> (skin point, normal) over 0..1, bars both ways."""
    if N.LOD:
        return
    for count, turned in ((cols, False), (rows, True)):
        for k in range(1, count):
            t = k / count
            path = [points(*((t, s) if not turned else (s, t))) for s in np.linspace(0, 1, 5)]
            p.tube([q - n * sink for q, n in path], bar, F[mat], 4, cap=False)


def lip(p, ring, normal, radius=.012, mat='body'):
    """A rolled lip round an opening: a tube along a closed line of points."""
    if N.LOD:
        return
    q = [Vector(v) for v in ring]
    p.tube(q + [q[0], q[1]], radius, F[mat], 7, cap=False)


def on_hull(hull, x, angle, side=1):
    """The point and normal of a body at station x and `angle` degrees from its top, on `side` (1 starboard)."""
    a = math.radians(angle)
    d = np.array((0., math.cos(a), side * math.sin(a)))
    lo, hi, o = 0., 3., np.array((x, float(hull.axis(x)), hull.cz))
    for _ in range(40):
        m = (lo + hi) / 2
        lo, hi = (m, hi) if hull.height(o + d * m) < 0 else (lo, m)
    q = o + d * lo
    return Vector(q) - Z * hull.cz, Vector(hull.onto(q)[1])


def blow_slot(p, hull, x0, x1, angle, side, wide=.012, count=27):
    """A circulation slot along a blown tail boom: a dark gap under a raised guide lip that turns the sheet of air down."""
    rows = []
    for x in np.linspace(x0, x1, N.pick(count, 9, 2)):
        q, n = on_hull(hull, x, angle, side)
        down = Vector((0, -n.z * side, n.y * side)).normalized() * (1 if side > 0 else 1)
        down = n.cross(X).normalized()
        if down.y > 0:
            down = -down
        rows.append([q + down * s + n * h for s, h in ((-.030, -.001), (-.012, .0055), (-.002, .0070), (0, .0062), (0, .0008))] + [q + down * wide + n * .0008])
    flip = side > 0
    p.grid([r[:5] for r in rows], F['body'], flip=flip)
    p.grid([r[4:] for r in rows], F['shade'], flip=flip)


def rigid_ring(x, y, z, radius, n):
    return [Vector((x, y + radius * math.cos(t), z + radius * math.sin(t))) for t in np.linspace(0, 2 * math.pi, n, endpoint=False)]


def faced(p, rows, mat, towards):
    """A sheet that is seen from the point `towards`."""
    count = len(p.bm.faces)
    p.grid(rows, F[mat])
    p.bm.faces.ensure_lookup_table()
    for f in p.bm.faces[count:]:
        f.normal_update()
        if f.normal.dot(K.g2b(towards) - f.calc_center_median()) < 0:
            f.normal_flip()


def thruster(p, x0, x1, y, radius, side=1, window=(50, 152), louvres=5):
    """The direct jet at the end of a blown boom: a drum that turns on the boom's end, its window of cascade vanes to `side`.
    x0 the joint, x1 the end; angles from the top in degrees."""
    n = 60 if N.LOD == 0 else 24 if N.LOD == 1 else 12
    a0, a1 = window
    xa, xb = x0 - .112, x0 - .330                                       # the window's edges along the boom
    r = radius
    ang = np.linspace(0, 360, n + 1)
    pt = lambda x, a, q=r: Vector((x, y + q * math.cos(math.radians(a)), side * q * math.sin(math.radians(a))))
    flip = side < 0
    near = 150 / n                                                      # keep the window's edges on the net
    ang = np.unique(np.concatenate([ang[(np.abs(ang - a0) > near) & (np.abs(ang - a1) > near)], [a0, a1]]))
    end = [(x1 + .30 * (1 - math.sin(t)) * .55, r * (1 - (1 - math.cos(t)) * 1.0)) for t in np.linspace(0, math.pi / 2, N.pick(9, 5, 3))]
    dome = [(end[0][0] + (x1 - end[0][0]) * math.sin(t), r * math.cos(t) ** .9) for t in np.linspace(0, math.pi / 2, N.pick(10, 5, 3))]
    p.grid([[pt(x, a) for a in ang] for x in (x0, xa)], F['body'], flip=flip)
    p.grid([[pt(x, a) for a in ang] for x in (xb, dome[0][0])], F['body'], flip=flip)
    p.grid([[pt(x, a, max(q, 0)) for a in ang] for x, q in dome], F['body'], flip=flip)
    shut = [a for a in ang if a <= a0 + 1e-6], [a for a in ang if a >= a1 - 1e-6]
    for part in shut:
        p.grid([[pt(x, a) for a in part] for x in (xa, xb)], F['body'], flip=flip)
    inside = [a for a in ang if a0 - 1e-6 <= a <= a1 + 1e-6]
    if N.LOD:
        return p.grid([[pt(x, a) for a in inside] for x in (xa, xb)], F['shade'], flip=flip)
    deep = r - .095
    middle = pt((xa + xb) / 2, (a0 + a1) / 2, r + .4)
    faced(p, [[pt(x, a, deep) for a in inside] for x in (xa, (xa + xb) / 2, xb)], 'shade', middle)
    centre = pt((xa + xb) / 2, (a0 + a1) / 2, r - .03)
    for x in (xa, xb):                                                  # the window's walls
        faced(p, [[pt(x, a, q) for a in inside] for q in (r, deep)], 'duct_in', centre)
    for a in (a0, a1):
        faced(p, [[pt(x, a, q) for x in (xa, xb)] for q in (r, deep)], 'duct_in', centre)
    for k in range(louvres):                                            # cascade vanes along the boom
        a = a0 + (a1 - a0) * (k + .5) / louvres
        rows = []
        for x in (xa, xb):
            q0, q1 = pt(x, a - 3.2, r - .004), pt(x, a + 5.0, r - .074)
            t = (pt(x, a + 1) - pt(x, a)).normalized() * .0035
            rows.append([q0 - t * .4, q0 + t * .4, (q0 + q1) / 2 + t * 2.4, q1 + t * .4, q1 - t * .4, (q0 + q1) / 2 + t * .8])
        p.grid(rows, F['alloy'], close_v=True, flip=flip)
    frame = [pt(xa, a, r + .0025) for a in inside] + [pt(xb, a, r + .0025) for a in inside[::-1]]
    lip(p, frame, None, .0065, 'alloy')
    p.grid([[pt(x, a, r + .0009) for a in ang] for x in (xb - .030, xb - .034)], F['seam'], flip=flip)
    for i in range(16):
        a = 360 * (i + .5) / 16
        N.stud(p, pt(xb - .052, a, r), (pt(0, a, 1) - pt(0, a, 0)).normalized(), 5.5 * MM)


# ================================================================ cabin

def binnacle(p, fus, nav, deck, mat='carpet', long=.62):
    """The hood behind the shared panel where the windscreen reaches lower than the panel: from its back down to the deck."""
    x0 = nav[0] + .205
    top, half = nav[1] + .160, .478
    rows = []
    for t in np.linspace(0, 1, 9):
        x = x0 + long * t
        low = float(deck(x)) - .02
        w = min(half * (1 - .34 * t ** 1.6), fus.side(x, low)[0].z - .06)
        y = max(low + .012, low + (top - low) * (1 - t ** 1.3))
        r = min(.07, (y - low) * .45)
        side = [(w * 1.03, low), (w, y - r), (w - r * .30, y - r * .30), (w - r, y)]
        rows.append([Vector((x, a, z)) for z, a in side] + [Vector((x, a, -z)) for z, a in side[::-1]])
    p.grid(rows, F[mat], flip=False)
    back = rows[0]
    q = [p.bm.verts.new(K.g2b(v)) for v in back]
    f = p.bm.faces.new(q)
    f.normal_update()
    if f.normal.x > 0:
        f.normal_flip()
    f.material_index = p.slot(F[mat])
    for v in rows[-1:]:
        q = [p.bm.verts.new(K.g2b(a)) for a in v]
        f = p.bm.faces.new(q)
        f.normal_update()
        if f.normal.x < 0:
            f.normal_flip()
        f.material_index = p.slot(F[mat])


def cockpit(N, bare, draw, rig, sill, aft, front, dado, foot, seat_front=.31, wall=.86, lights=None, rails=(.19, .45), middle=0.0):
    """The whole cabin from the bare shell: lining, floor, aft wall, windscreen deck and hood, the pilot's station."""
    if N.LOD:
        return
    floor, nav = rig['floor'], rig['nav']
    fus = Fuselage(bare, lambda *a: {**draw(*a), 'doors': {}})          # no door lines inside
    p = N.Piece('cabin__structure')
    deck = lambda x: np.asarray(sill(x)) - .045
    start, end = N.coaming(p, fus, nav, deck, foot)
    fus.lining('cabin', aft, end + .04, deep=.048, floor=floor - .007, dado=dado, deck=(start + .03, lambda x: deck(x) - .025))
    if float(deck(nav[0] + .25)) < nav[1] + .12:
        binnacle(p, fus, nav, deck)
    N.floor(p, fus, floor, aft, front, rails=rails)
    N.bulkhead(p, fus, aft + .005, floor, deep=.042)
    at = lambda n: tuple(a + b for a, b in zip(nav, rig[n]))
    N.pilot_stations(p, nav, floor, at('stick'), at('throttle'), wall, nav[0] - seat_front)
    N.cabin_lights(p, fus, *(lights or (aft + .17, front - .35)))
    p.done()
