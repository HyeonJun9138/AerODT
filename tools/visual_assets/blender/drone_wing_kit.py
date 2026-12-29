"""Wings, tails, fuselages, control surfaces and wheels for the small fixed-wing drones (Blender 5.3, background).

Beside drone_kit_parts.py, in the same axes (metres; +Y up, +Z nose, +X port) and with its Kit, finishes and occlusion.
Everything is drawn for the port side; the starboard side is the same call inside `k.at((0, 0, 0), mirror=True)`.

Wing     a lifting surface along a path in the x, y plane (dihedral, winglet, the corner of an inverted U tail)
skins    its skin with paint bands and control surfaces cut out: cove, nose radius, end gaps, hinge pins
linkage  servo hatch, arm, pushrod, clevises and horn of one control surface
Body     a fuselage: drone_kit_parts.Hull whose section may change along it, with `skin` for paint bands
pane     a panel, hatch or window lying on a body, with its seam or gasket
"""
import math
from contextlib import contextmanager

import numpy as np
from mathutils import Matrix, Vector

import aero_kit as ak
import drone_kit_parts as d

UP, DOWN, NOSE, TAIL, PORT = (0, 1, 0), (0, -1, 0), (0, 0, 1), (0, 0, -1), (1, 0, 0)


@contextmanager
def one_part(k):
    """Grids made inside are one skin: no edge is sharpened between them only because they were separate calls."""
    k.calls += 1
    keep, grid = k.calls, k.grid

    def joined(*a, **q):
        k.calls = keep - 1
        return grid(*a, **q)
    k.grid = joined
    try:
        yield
    finally:
        del k.grid
        k.calls = keep


# ---------------------------------------------------------------- lifting surfaces

class Wing:
    """rows: (x, y, leading edge z, chord) from the root outward. thick, camber: of the chord. blend: how far a corner of the
    path or planform is rounded each way. tip: length of the rounded tip. washout: nose-down twist at the tip, degrees.
    even: the path goes on as its mirror image beyond the root (True for a wing, False for a fin); end_even the same at the end."""

    def __init__(self, rows, thick=.115, camber=.018, blend=.04, tip=.05, washout=0.0, edge=.0007, even=True, end_even=False, end=.12):
        r = np.array(rows, float)
        self.raw = np.concatenate(([0], np.cumsum(np.hypot(*np.diff(r[:, :2], axis=0).T))))
        self.r, self.S, self.blend, self.tip = r, self.raw[-1], blend, tip
        self.thick, self.camber, self.washout, self.edge, self.even, self.end_even, self.end = thick, camber, washout, edge, even, end_even, end

    def _row(self, s):
        """The unrounded planform; beyond an end it goes on straight, or as the mirror image."""
        sign = 1
        if s < 0 and self.even:
            s, sign = -s, -1
        if s > self.S and self.end_even:
            s, sign = 2 * self.S - s, -1
        i = int(np.clip(np.searchsorted(self.raw, s) - 1, 0, len(self.raw) - 2))
        t = (s - self.raw[i]) / (self.raw[i + 1] - self.raw[i])
        v = self.r[i] + (self.r[i + 1] - self.r[i]) * t
        return np.array((v[0] * sign, *v[1:]))

    def _smooth(self, s):
        n, b = 10, self.blend
        w = [(1 - abs(i) / n, i * b / n) for i in range(-n + 1, n)]
        return sum(self._row(s + o) * q for q, o in w) / sum(q for q, _ in w)

    def at(self, s):
        """(x, y, leading edge z), chord, span direction, thickness ratio, twist."""
        v = self._smooth(s)
        a, b = self._smooth(s - 1e-3), self._smooth(s + 1e-3)
        t = (b - a)[:2]
        t /= np.linalg.norm(t)
        c, z, thick = v[3], v[2], self.thick(s / self.S) if callable(self.thick) else self.thick
        q = (s - self.S + self.tip) / self.tip if self.tip else -1
        if q > 0:
            e = max(self.end, (1 - min(1, q) ** 2.4) ** (1 / 2.2))
            z, c = z - c * (1 - e) * .42, c * e
        return np.array((v[0], v[1], z)), c, t, thick, math.radians(self.washout) * s / self.S

    def section(self, s, f, h):
        """(aft, up) in metres of the skin at chord fraction f, h = 1 above, -1 below, 0 the middle line."""
        _, c, _, t, w = self.at(s)
        yt = 5 * t * (.2969 * math.sqrt(max(f, 0)) - .126 * f - .3516 * f * f + .2843 * f ** 3 - .1036 * f ** 4)
        m, p = self.camber, .4
        yc = m / p ** 2 * (2 * p * f - f * f) if f < p else m / (1 - p) ** 2 * (1 - 2 * p + 2 * p * f - f * f)
        a, u = f * c, (yc + h * yt) * c + h * self.edge / 2 * f
        q = .25 * c                                          # twist about the quarter chord, nose down
        return q + (a - q) * math.cos(w) - u * math.sin(w), u * math.cos(w) + (a - q) * math.sin(w)

    def frame(self, s):
        o, _, t, *_ = self.at(s)
        return Vector(o), Vector((-t[1], t[0], 0)), Vector((t[0], t[1], 0))

    def lay(self, s, a, u):
        o, n, _ = self.frame(s)
        return o + Vector((0, 0, -a)) + n * u

    def point(self, s, f, h=1, out=0.0):
        p = self.lay(s, *self.section(s, f, h))
        return p + self.normal(s, f, h) * out if out else p

    def normal(self, s, f, h=1):
        """Outward. Followed along the square root of the chord fraction, which runs smoothly round the leading edge."""
        u, e = h * math.sqrt(max(f, 0)), .012
        u = max(-1 + e, min(1 - e, u))
        a, b = (self.section(s, q * q, 1 if q > 0 else -1) for q in (u - e, u + e))
        _, n, _ = self.frame(s)
        return (Vector((0, 0, b[1] - a[1])) + n * (b[0] - a[0])).normalized()

    def round(self, s, n):
        """Chord fractions from the upper trailing edge round the nose to the lower one, close together where the skin turns."""
        u = np.linspace(1, -1, 401)
        c = self.at(s)[1]
        p = [self.section(s, q * q, 1 if q > 0 else -1) for q in u]
        t = [math.atan2(b[1] - a[1], b[0] - a[0]) for a, b in zip(p, p[1:])]
        turn = [0, *(abs((b - a + math.pi) % (2 * math.pi) - math.pi) for a, b in zip(t, t[1:])), 0]
        way = np.cumsum([0, *(math.dist(a, b) / c + (turn[i] + turn[i + 1]) / 2 * .45 for i, (a, b) in enumerate(zip(p, p[1:])))])
        out = np.interp(np.linspace(0, way[-1], 2 * n + 1), way, u)
        out[n] = 0 if abs(out[n]) < .06 else out[n]
        return [(float(q * q), 1 if q >= 0 else -1) for q in out]

    def hinge(self, s, f):
        """Middle of the section at the hinge and the nose radius there."""
        a, b = self.point(s, f, 1), self.point(s, f, -1)
        return (a + b) / 2, (a - b).length / 2


class Movers:
    """The rig nodes of the parts that turn: one kit each, and where and about what it turns (aircraft axes, metres).
    A rod is a child of its panel and turns back by the panel's angle about the horn's hole. It then keeps its direction and
    its end stays in the horn, as a rod does whose servo arm is as long as the horn and stands beside it."""

    def __init__(self):
        self.kits, self.hinges = {}, {}

    def kit(self, name, k=None):
        """The kit of a node, drawing where k draws now."""
        if name not in self.kits:
            self.kits[name] = d.Kit(name + '__body')
        q = self.kits[name]
        q.M = k.M.copy() if k else Matrix.Identity(4)
        return q

    def hinge(self, name, at, axis, parent=None):
        self.hinges[name] = (parent, Vector(at), Vector(axis).normalized())


class Cut:
    """A control surface: from s0 to s1 along the span, hinged at chord fraction f (a number, or two for the ends).
    ends: gap at each end; 0 joins it to its mirror image. movers, node: it is a part of its own that turns, <node>_L and
    <node>_R for a mirrored pair, <node> when it is one piece; without them it is drawn into the airframe, at rest.
    way: where its trailing edge goes when it turns by a positive angle."""

    def __init__(self, s0, s1, f=.75, gap=.0011, ends=(.0011, .0011), mat=None, movers=None, node=None, single=False, way=DOWN):
        self.s0, self.s1, self.gap, self.ends, self.mat = s0, s1, gap, ends, mat
        self.f = f if isinstance(f, (tuple, list)) else (f, f)
        self.movers, self.node, self.single, self.way = movers, node, single, Vector(way)

    def name(self, k):
        return self.node + ('' if self.single else '_R' if k.mirrored else '_L')

    def panel(self, k):
        return self.movers.kit(self.name(k), k) if self.movers else k

    def rod(self, k):
        return self.movers.kit(self.name(k) + '_ROD', k) if self.movers else k

    def hang(self, k, w):
        """Enter the hinge line of the panel. A panel joined to its mirror image turns about the middle."""
        if self.movers:
            a, b = (k.M @ w.hinge(s, f)[0] for s, f in ((self.s0, self.f[0]), (self.s1, self.f[1])))
            axis = (b - a).normalized()
            axis *= 1 if axis.cross(Vector(TAIL)).dot(self.way) > 0 else -1
            self.movers.hinge(self.name(k), b if self.ends[1] == 0 else (a + b) / 2, axis)

    def hold(self, k, hole):
        """Enter the hole of the horn, about which the rod turns back."""
        if self.movers:
            name = self.name(k)
            _, at, axis = self.movers.hinges[name]
            p = k.M @ hole
            self.movers.hinge(name + '_ROD', p - axis * (p - at).dot(axis), -axis, name)

    def hinge(self, s):
        return self.f[0] + (self.f[1] - self.f[0]) * (s - self.s0) / (self.s1 - self.s0)


def hinge_at_z(w, s0, s1, z0, z1):
    """Chord fractions that put a hinge on a straight line across a wing whose planform bends."""
    return tuple((w.at(s)[0][2] - z) / w.at(s)[1] for s, z in ((s0, z0), (s1, z1)))


def skins(k, w, bands, cuts=(), F=None, front=11, aft=5, step=.07, root=False, end=False, pins=True, marks=()):
    """The skin of a surface. bands: [(s where it ends, finish)], the last one to the tip. cuts: Cut, in order of span.
    marks: (s, half width) of fittings: rows of points beside them keep their contact shadow from spreading along the span."""
    if d.LOW:
        front, aft, step = 5, 2, .5
    edges = sorted({0.0, w.S, *(b for b, _ in bands if b < w.S), *(e for c in cuts for e in (c.s0, c.s1))})
    base = lambda s: next((c for c in cuts if c.s0 - 1e-9 <= s <= c.s1 + 1e-9), None)
    # one hinge line for the whole span, so that neighbouring intervals share their points
    knots = sorted((s, f) for c in cuts for s, f in ((c.s0, c.f[0]), (c.s1, c.f[1])))
    line = (lambda s: float(np.interp(s, [q for q, _ in knots], [f for _, f in knots]))) if knots else (lambda s: .72)
    gap = cuts[0].gap if cuts else 0
    lip = lambda s: line(s) - gap / w.at(s)[1]
    crease = [r for r in w.raw[1:-1]]
    near = [s + q * (h + o) for s, h in (() if d.LOW else marks) for q in (-1, 1) for o in (0, .012)]

    def stations(a, b):
        out = [a + (b - a) * i / max(1, round((b - a) / step)) for i in range(max(1, round((b - a) / step)) + 1)]
        for c in crease + ([0.] if w.even else []):
            out += [c + w.blend * q for q in ((-1, 0, 1) if d.LOW else (-1, -.66, -.33, 0, .33, .66, 1)) if a < c + w.blend * q < b]
        if w.tip:
            for q in (.35, .7, .92, 1) if d.LOW else (.2, .4, .56, .7, .81, .9, .96, .99, 1):
                x = w.S - w.tip + w.tip * q
                out += [x] if a < x < b else []
        out = sorted(out + [q for q in near if a < q < b])
        keep = [out[0]]
        for s in out[1:]:
            if s - keep[-1] > .0008:
                keep.append(s)
        keep[-1] = b
        return keep

    def row_front(s):
        m = lip(s)
        f = [m * (1 - i / front) ** 1.9 for i in range(front + 1)]
        return [w.point(s, q, 1) for q in f] + [w.point(s, q, -1) for q in f[-2::-1]]

    def row_aft(s):
        m = lip(s)
        f = [m + (1 - m) * i / aft for i in range(aft + 1)]
        return [w.point(s, q, 1) for q in f] + [w.point(s, q, -1) for q in f[::-1]]
    solid = []
    with one_part(k):
        for a, b in zip(edges, edges[1:]):
            m = next(q for e, q in bands if b <= e + 1e-9 or e >= w.S or e is bands[-1][0])
            ss = stations(a, b)
            k.grid([row_front(s) for s in ss], m, flip=True)
            c = next((c for c in cuts if c.s0 < (a + b) / 2 < c.s1), None)
            if c is None:
                k.grid([row_aft(s) for s in ss], m)
            solid.append((a, b, m, c))
    face = lambda s, m, flip, ring: (setattr(k, 'calls', k.calls + 1), k.face([k.bm.verts.new(k.point(p)) for p in ring(s)], m, flip=flip))
    whole = lambda s: row_front(s)[::-1] + row_aft(s)[1:-1]
    if root:
        face(0, solid[0][2], False, whole)
    if w.tip or end:
        face(w.S, solid[-1][2], True, whole)
    for (a, b, m, c), (a2, b2, m2, c2) in zip(solid, solid[1:]):       # end ribs seen through the gaps
        if c is None and c2 is not None:
            face(b, F.black, True, row_aft)
        if c2 is None and c is not None:
            face(a2, F.black, False, row_aft)
    for c in cuts:
        inner = [q for q in edges if c.s0 < q < c.s1]
        ss = stations(c.s0, c.s1)
        ss = sorted([s for s in ss if all(abs(s - q) > .004 for q in inner)] + inner)
        ss = [s for s in ss if c.s0 + c.ends[0] + .002 < s < c.s1 - c.ends[1] - .002]
        full = [c.s0, *ss, c.s1]
        rows = []
        for s in full:                                       # the cove: two lips and an arc round the hinge
            f = c.hinge(s)
            h, r = w.hinge(s, f)
            _, n, _ = w.frame(s)
            R = r + c.gap
            t0 = math.asin(max(.2, min(.95, (r - .0009) / R)))
            arc = [h + (n * math.sin(t) + Vector((0, 0, math.cos(t)))) * R for t in np.linspace(t0, -t0, 3 if d.LOW else 7)]
            rows.append([w.point(s, lip(s), 1), *arc, w.point(s, lip(s), -1)])
        k.grid(rows, F.black)
        c.hang(k, w)
        panel, rows = c.panel(k), []
        for s in (c.s0 + c.ends[0], *ss, c.s1 - c.ends[1]):
            f = c.hinge(s)
            h, r = w.hinge(s, f)
            _, n, _ = w.frame(s)
            q = [f + (1 - f) * i / (aft + 1) for i in range(aft + 2)]
            nose = [h + (n * -math.cos(t) + Vector((0, 0, math.sin(t)))) * r for t in np.linspace(0, math.pi, 4 if d.LOW else 8)[1:-1]]
            rows.append([w.point(s, x, 1) for x in q] + [w.point(s, x, -1) for x in q[::-1]] + nose)
        skin = 2 * (aft + 2)                                 # the round nose behind the gap is dark, so the gap reads as a line
        bandsof = [(a, b, m) for a, b, m, q in solid if q is c]
        at = [c.s0 + c.ends[0], *ss, c.s1 - c.ends[1]]
        with one_part(panel):
                panel.grid([[*row[skin - 1:], row[0]] for row in rows], F.black)
                for a, b, m in bandsof:                      # paint bands run over the surface too
                    lo = 0 if a <= c.s0 + 1e-9 else min(range(len(at)), key=lambda j: abs(at[j] - a))
                    hi = len(at) - 1 if b >= c.s1 - 1e-9 else min(range(len(at)), key=lambda j: abs(at[j] - b))
                    panel.grid([row[:skin] for row in rows[lo:hi + 1]], c.mat or m)
        for ring, flip in ((rows[0], False), (rows[-1], True)):
            panel.calls += 1
            panel.face([panel.bm.verts.new(panel.point(p)) for p in ring], bandsof[-1][2] if flip else bandsof[0][2], flip=flip)
        if pins and not d.LOW:                               # hinge leaves bridging the gap
            n = max(2, round((c.s1 - c.s0) / .11))
            for i in range(n):
                s = c.s0 + (c.s1 - c.s0) * (i + .5) / n
                h, r = w.hinge(s, c.hinge(s))
                _, up, out = w.frame(s)
                with k.at(h, up, (0, 0, -1)):
                    k.box((0, 0, -r), (.0110, .0014, r * 1.5 + c.gap), F.dark)
                k.revolve([(.0012, -.0070), (.0012, .0070)], F.steel, h + Vector((0, 0, r + c.gap * .5)), out, seg=8)


def flush_screw(k, centre, axis, r, dark, m):
    """A countersunk screw level with the skin: the head in the dark ring of its counterbore. Two discs, for skins that carry many."""
    if d.LOW:
        return
    c, w = Vector(centre), Vector(axis).normalized()
    k.disc(c + w * .00022, w, r * 1.45, 'rubber', '#70757a', seg=12)
    k.disc(c + w * .00036, w, r, 'torx', m.name.split('|')[1], seg=10)


def strip(k, points, normals, width, m, lift=.0003):
    """A flat line lying on a skin: panel joint, tape or pinstripe."""
    if d.LOW:
        return
    rows = []
    for i, (p, n) in enumerate(zip(points, normals)):
        t = (Vector(points[min(i + 1, len(points) - 1)]) - Vector(points[max(0, i - 1)])).normalized()
        n = Vector(n).normalized()
        side = n.cross(t).normalized() * width / 2
        rows.append([Vector(p) + n * lift - side, Vector(p) + n * lift + side])
    k.grid(rows, m)


def rib_line(k, w, s, m, f=(0, 1), width=.0011, h=(1, -1), n=18):
    """A chordwise joint round the section at s."""
    for side in h:
        q = [f[0] + (f[1] - f[0]) * (i / n) ** 1.6 for i in range(n + 1)]
        q = q if side > 0 else q[::-1]
        strip(k, [w.point(s, x, side) for x in q], [w.normal(s, x, side) for x in q], width, m)


def span_line(k, w, a, b, f, m, h=1, width=.0011, step=.05):
    n = max(1, round((b - a) / step))
    q = [a + (b - a) * i / n for i in range(n + 1)]
    q = q if h > 0 else q[::-1]
    strip(k, [w.point(s, f, h) for s in q], [w.normal(s, f, h) for s in q], width, m)


def hatch(k, w, s, f, h, size, F, m=None, screws=True, thick=.0007, r=.0035):
    """A flush cover on a wing: size (span, chord). Returns its middle, its outward normal and the way aft."""
    p, n = w.point(s, f, h), w.normal(s, f, h)
    with k.at(p, n, NOSE):
        a, b = size
        if not d.LOW:
            k.plate(d.rounded(a + .0016, b + .0016, r + .0008), .0004, F.seam, y=-.0002)
            k.plate(d.rounded(a, b, r), thick + .0004, m or F.panel, bevel=.0003, y=-.0004)
            for x in (-1, 1) if screws else ():
                for z in (-1, 1):
                    flush_screw(k, (x * (a / 2 - .0040), thick, z * (b / 2 - .0040)), UP, .00125, F.seam, F.steel)
    return p, n


def horn(k, w, c, s, h, F, high=.0125, thick=.0014):
    """The control horn on a surface, its rod hole over the hinge. Returns the hole."""
    f = c.hinge(s)
    p, n = w.point(s, f + .010 / w.at(s)[1], h), w.normal(s, f + .02, h)
    hole = w.point(s, f, h) + n * high * .82
    out, fore = w.frame(s)[2], Vector(NOSE)
    c.hold(k, hole)
    k = c.panel(k)
    if not d.LOW:
        with k.at(p, n, fore):                               # base plate with two screws
            k.slab((0, .0006, -.0020), (.0120, .0016, .0190), F.black, r=.0030, top=.0004, rings=1, k=2)
            for z in (-.0085, .0045):
                flush_screw(k, (.0032 * (1 if z > 0 else -1), .0014, z), UP, .0013, F.seam, F.steel)
        with k.at(p, out, n):                                # the blade: x is chordwise here
            sx = 1 if (out.cross(n)).dot(fore) > 0 else -1   # local x is out cross n: forward or aft
            o = [(-.0095 * sx, .0004), (.0040 * sx, .0004), (.0125 * sx, high * .70), (.0122 * sx, high), (.0070 * sx, high)]
            k.plate(o, thick, F.black, bevel=.0003, y=-thick / 2)
    return hole


def clevis(k, at, along, side, F, r=.0009):
    """A rod end: fork, cross pin and lock nut. along: from the pin toward the rod."""
    if d.LOW:
        return
    a, w, x = Vector(at), Vector(along).normalized(), Vector(side).normalized()
    y = w.cross(x)
    with k.at(a + w * .0055, y, w):
        for q in (-1, 1):
            k.box((q * .0017, 0, 0), (.0009, .0032, .0150), F.steel)
        k.box((0, 0, .0072), (.0043, .0034, .0030), F.steel)
    k.revolve([(r * .9, -.0030), (r * .9, .0030)], F.steel, a, x, seg=8)
    k.revolve([(r * 1.9, .0080), (r * 1.9, .0120)], F.brass, a, w, seg=6)


def linkage(k, w, c, s, h, F, reach=.075, size=(.034, .044), high=.0125, blister=True):
    """Servo behind a screwed hatch, its arm through a slot, pushrod with clevises, horn on the surface."""
    chord = w.at(s)[1]
    fs = c.hinge(s) - reach / chord
    p, n = hatch(k, w, s, fs, h, size, F)
    out, tip = w.frame(s)[2], horn(k, w, c, s, h, F, high)
    if d.LOW:
        return
    base = p + n * .0008
    shaft = base + Vector((0, 0, size[1] * .12)) + n * .0006
    with k.at(base, n, NOSE):
        if blister:                                          # low fairing over the servo's output shaft
            k.sweep([(-.0065, 0, size[1] * .44 - size[1] * .80 * i / 8) for i in range(9)],
                    lambda i: d.rounded(.0088 * (.25 + .75 * math.sin(math.pi * (i + .5) / 9) ** .6), .0125 * max(.10, math.sin(math.pi * (i + .5) / 9) ** .7), .0030, 3), F.panel)
        k.slab((0, .0002, size[1] * .06), (.0030, .0010, size[1] * .60), F.black, r=.0014, rings=1, k=2)   # the slot
    top = shaft + n * high * .86
    k = c.rod(k)                                             # arm, rod and clevises move as one
    with k.at(shaft, out, (top - shaft)):
        k.plate(d.stadium(.0032, .0021, (top - shaft).length, 8), .0013, F.dark, bevel=.0002, y=-.00065)
        k.revolve([(.0021, .0006), (.0021, .0016), (.0012, .0018), (0, .0018)], F.steel, seg=10)
    along = (tip - top).normalized()
    k.tube([top + along * .012, tip - along * .012], .0009, F.steel, seg=7, caps=(False, False))
    clevis(k, top, along, out, F)
    clevis(k, tip, -along, out, F)


def fuselage_rod(k, start, end, side, F, r=.0010, spare=.010):
    """A pushrod from a slot in the fuselage to a horn. spare: how much more of it waits inside the fuselage."""
    if d.LOW:
        return
    a, b = Vector(start), Vector(end)
    t = (b - a).normalized()
    k.tube([a - t * spare, b - t * .012], r, F.steel, seg=7, caps=(False, False))
    clevis(k, b, -t, side, F)


def exit_slot(k, p, n, fore, F, long=.030):
    """The moulded slot a pushrod leaves the fuselage through."""
    if d.LOW:
        return
    with k.at(p, n, fore):
        k.slab((0, .0002, 0), (.0085, .0016, long), F.panel, r=.0040, top=.0006, rings=1, k=3)
        k.slab((0, .0011, -long * .06), (.0040, .0004, long * .74), F.black, r=.0019, rings=1, k=3)


# ---------------------------------------------------------------- fuselages

class Body(d.Hull):
    """d.Hull whose section exponent may follow z: squared may hold two functions of z. Origin on the body's middle line."""

    def _n(self, z):
        return [q(z) if callable(q) else q for q in self.squared]

    def _part(self, z):
        return self.part(z) if callable(self.part) else self.part

    def point(self, z, degrees, out=0.0):
        keep = self.squared
        self.squared = self._n(z)
        try:
            return super().point(z, degrees, out)
        finally:
            self.squared = keep

    def side(self, y, z):
        """Half width at height y, 0 outside the section."""
        if not self.z0 <= z <= self.z1:
            return 0.0
        w, top, low = self.size(z)
        yp, (a, b) = self._part(z), self._n(z)
        u, n = ((y - yp) / max(1e-6, top - yp), a) if y >= yp else ((yp - y) / max(1e-6, yp - low), b)
        return w * max(0, 1 - u ** n) ** (1 / n) if u < 1 else 0.0

    def degree(self, z, y):
        """The section angle at height y: the inverse of `point`."""
        w, top, low = self.size(z)
        yp, (a, b) = self._part(z), self._n(z)
        if y >= yp:
            return math.degrees(math.acos(min(1, ((y - yp) / max(1e-6, top - yp))) ** (a / 2)))
        return 180 - math.degrees(math.acos(min(1, ((yp - y) / max(1e-6, yp - low))) ** (b / 2)))


def skin(k, body, bands, along=24, ring=30, z=None, caps=(None, None), out=0.0):
    """A fuselage skin in paint bands. bands: [(border below it, finish)] from the crown to the keel; a border is degrees or a
    function z -> degrees, the last one 180. caps: finishes that close the tail and the nose."""
    zs = body.stations(7 if d.LOW else along)               # z: extra stations where the shape turns quickly
    if z is not None and not d.LOW:
        zs = sorted([q for q in zs if min(abs(q - e) for e in z) > .003 or q in (zs[0], zs[-1])] + [float(e) for e in z])
    ring = 12 if d.LOW else ring
    first, spans = 0, []
    rough = [b(zs[len(zs) // 2]) if callable(b) else b for b, _ in bands]
    for (b, m), r in zip(bands, rough):
        spans.append((first, b, m, max(1, round(ring * (r - (rough[len(spans) - 1] if spans else 0)) / 180))))
        first = b
    val = lambda b, s: b(s) if callable(b) else b
    with one_part(k):
        for side in (1, -1):
            for a, b, m, n in spans:
                rows = [[body.point(s, side * (val(a, s) + (val(b, s) - val(a, s)) * i / n), out) for i in range(n + 1)] for s in zs]
                k.grid(rows, m, flip=side < 0)
    for s, m, fore in ((zs[0], caps[0], False), (zs[-1], caps[1], True)):
        if m:
            loop = section_ring(body, s, 2 * ring, out)
            k.calls += 1
            k.face([k.bm.verts.new(k.point(p)) for p in loop], m, flip=fore)


def section_ring(body, z, n, out=0.0):
    """Points round the section, counter-clockwise seen from ahead of the nose... port first over the crown."""
    return [body.point(z, a if a <= 180 else a - 360, out) for a in (360 * i / n for i in range(n))]


def body_decal(k, body, z, degrees, size, patch, up=NOSE, lift=.0002, tint='#ffffff', n=(8, 3)):
    """A picture bent over the skin. Near the crown and keel it is laid by x, on the sides by height."""
    if d.LOW:
        return
    at, nor = k.picture(patch), body.normal(z, degrees)
    u = Vector(up)
    u = (u - nor * u.dot(nor)).normalized()
    r, c = u.cross(nor) * (-1 if k.mirrored else 1), body.point(z, degrees)

    def on(p):
        w, *_ = body.size(p.z)
        if min(abs(degrees), 180 - abs(degrees)) < 45:
            e = body._n(p.z)[0 if abs(degrees) < 90 else 1]
            a = math.degrees(math.asin(min(1, abs(p.x) / w) ** (e / 2)))
            a = (a if abs(degrees) < 90 else 180 - a) * (1 if p.x >= 0 else -1)
        else:
            a = body.degree(p.z, p.y) * (1 if degrees > 0 else -1)
        return body.point(p.z, a) + body.normal(p.z, a) * lift
    rows = [[on(c + r * (i / n[0] - .5) * size[0] + u * (j / n[1] - .5) * size[1]) for j in range(n[1] + 1)] for i in range(n[0] + 1)]
    k.grid(rows, d.mat(patch, tint), flip=k.mirrored, uv=[[at(i / n[0], j / n[1]) for j in range(n[1] + 1)] for i in range(n[0] + 1)])


def body_line(k, body, pts, width, m, lift=.0003, step=.014):
    """A joint drawn on a fuselage through (z, degrees) points."""
    if d.LOW:
        return
    near = [pts[0]]
    for a, b in zip(pts, pts[1:]):
        n = max(1, math.ceil((body.point(*b) - body.point(*a)).length / step))
        near += [(a[0] + (b[0] - a[0]) * i / n, a[1] + (b[1] - a[1]) * i / n) for i in range(1, n + 1)]
    pts = near
    strip(k, [body.point(z, a) for z, a in pts], [body.normal(z, a) for z, a in pts], width, m, lift)


def outline(corners, r, step):
    """A rounded polygon as dense points, counter-clockwise, from corners in the plane."""
    p = [np.array(q, float) for q in corners]
    if d.area(p) < 0:
        p.reverse()
    out = []
    for i in range(len(p)):
        a, b, c = p[i - 1], p[i], p[(i + 1) % len(p)]
        u, v = (a - b) / np.linalg.norm(a - b), (c - b) / np.linalg.norm(c - b)
        half = math.acos(max(-1, min(1, u @ v))) / 2
        rr = r[i % len(r)] if isinstance(r, (list, tuple)) else r
        t = min(rr / math.tan(half), .48 * min(np.linalg.norm(a - b), np.linalg.norm(c - b)))
        rr = t * math.tan(half)
        m = b + (u + v) / np.linalg.norm(u + v) * rr / math.sin(half)
        a0, a1 = np.arctan2(*(b + u * t - m)[::-1]), np.arctan2(*(b + v * t - m)[::-1])
        da = (a1 - a0 + math.pi) % (2 * math.pi) - math.pi
        n = 1 if d.LOW else 4
        out += [m + rr * np.array((math.cos(a0 + da * j / n), math.sin(a0 + da * j / n))) for j in range(n + 1)]
    dense = []
    for a, b in zip(out, out[1:] + out[:1]):
        n = max(1, math.ceil(np.linalg.norm(b - a) / step))
        dense += [a + (b - a) * j / n for j in range(n)]
    return dense


def pane(k, body, corners, r, m, F, lift=.0006, seam=.0008, gasket=None, step=.02, rings=5, edge=.0012, dense=False):
    """A panel on a body. corners: (z, degrees); r: corner radius in metres. It rises from the skin to `lift` within `edge`.
    seam: width of the shadow line round it; gasket: a finish makes it a raised rubber instead."""
    if d.LOW:
        step, rings = .06, 2
    zc, ac = np.mean([c[0] for c in corners]), np.mean([c[1] for c in corners])
    span = max(c[1] for c in corners) - min(c[1] for c in corners)
    arc = sum((body.point(zc, ac + span * (i + 1) / 12) - body.point(zc, ac + span * i / 12)).length for i in range(-6, 6)) / span
    flat = [np.array((z, a * arc)) for z, a in corners]      # dense: the corners are already a smooth outline
    loop = flat if dense else outline(flat, r, step)
    mid = np.mean(flat, axis=0)
    size = min(np.linalg.norm(q - mid) for q in loop)

    def on(q, high):
        z, a = q[0], q[1] / arc
        z = min(max(z, body.z0 + 1e-5), body.z1 - 1e-5)
        return body.point(z, a) + body.normal(z, a) * high
    rings = rings if d.LOW else max(rings, min(12, math.ceil(size / (.008 if lift < .003 else .015))))
    shrink = [1, 1 - edge * .5 / size, 1 - edge / size] + [(1 - edge / size) * (1 - (i + 1) / rings) for i in range(rings - 1)]
    lifts = [-.0002, lift * .75, lift] + [lift] * (rings - 1)
    if d.LOW:
        shrink, lifts = shrink[2:], lifts[2:]
    rows = [[on(mid + (q - mid) * s, h) for q in loop] for s, h in zip(shrink, lifts)]
    # which way round it runs on the skin
    t = (rows[0][1] - rows[0][0]).cross(rows[-1][0] - rows[0][0])
    flip = t.dot(body.normal(zc, ac)) > 0
    k.calls += 1
    grid = [[k.bm.verts.new(k.point(p)) for p in row] for row in rows]
    n = len(loop)
    for a, b in zip(grid, grid[1:]):
        for i in range(n):
            j = (i + 1) % n
            k.face([a[i], b[i], b[j], a[j]], m, flip=flip)
    c = k.bm.verts.new(k.point(on(mid, lift)))
    for i in range(n):
        k.face([grid[-1][i], c, grid[-1][(i + 1) % n]], m, flip=flip)
    if d.LOW:
        return loop, on
    if gasket:
        path = [on(q, lift * .5 + seam * .15) for q in loop]
        k.tube([*path, *path[:2]], seam, gasket, seg=6, caps=(False, False))
    elif seam:
        q = [mid + (p - mid) * (1 + seam * .5 / size) for p in loop]
        strip(k, [on(p, 0) for p in [*q, q[0]]], [body.normal(min(max(p[0], body.z0 + 1e-4), body.z1 - 1e-4), p[1] / arc) for p in [*q, q[0]]], seam * 1.6, F.seam)
    return loop, on


def pane_screws(k, loop, on, body, mid_inset, count, F, r=.0014, lift=.0006):
    """Countersunk screws just inside a panel's edge."""
    if d.LOW:
        return
    mid = np.mean(loop, axis=0)
    n = len(loop)
    gone = [0.]
    for a, b in zip(loop, loop[1:] + loop[:1]):
        gone.append(gone[-1] + np.linalg.norm(b - a))
    for i in range(count):
        s = gone[-1] * (i + .5) / count
        j = min(n - 1, int(np.searchsorted(gone, s) - 1))
        q = loop[j] + (loop[(j + 1) % n] - loop[j]) * (s - gone[j]) / (gone[j + 1] - gone[j])
        q = q + (mid - q) / np.linalg.norm(mid - q) * mid_inset
        p, up = on(q, lift), on(q, lift + .01) - on(q, lift)
        flush_screw(k, p, up, r, F.seam, F.steel)


def taper(q):
    """How much of a fillet's radius is left at chord fraction q: it runs out to nothing at the trailing edge."""
    u = max(0, (q - .55) / .45)
    return 1 - .9 * u * u * (3 - 2 * u)


def root_fillet(k, w, body, radius, m, F=None, n=18, rings=6):
    """The fairing between a fuselage and a wing: a smooth turn from the skin of one to the other."""
    if d.LOW:
        n, rings = 7, 2
    f = w.round(.03, n)
    rows, foot = [], []
    for q, h in f:
        R = radius * taper(q)
        s = R + .02
        for _ in range(6):
            p = w.point(s, q, h)
            s += body.side(p.y, p.z) + R - p.x
        p, nor = w.point(s, q, h), w.normal(s, q, h)
        b = Vector((0, p.y, p.z)) + Vector((0, nor.y, nor.z)) * R
        b.x = body.side(b.y, b.z) + .00025                   # just proud: a clean edge where two skins run into each other
        flat = body.normal(b.z, body.degree(b.z, b.y))
        c = Vector((body.side(p.y, p.z), p.y, p.z)) - b
        c = b + c - flat * c.dot(flat)                       # in the plane that touches the fuselage at the edge
        end = w.point(s + .002, q, h) + w.normal(s, q, h) * .00015
        row = [b * (1 - t) ** 2 + c * 2 * t * (1 - t) + end * t * t for t in (i / rings for i in range(rings + 1))]
        rows.append(row)
        foot.append(b)
    rows.append(rows[0])                                     # round the trailing edge
    k.grid(rows, m, flip=False)
    return rows


def fin_fillet(k, w, body, radius, m, n=16, rings=5):
    """The same turn between a fuselage's crown and an upright fin on the centre line; both sides at once."""
    if d.LOW:
        n, rings = 6, 2

    def high(x, z):
        ww, top, _ = body.size(min(max(z, body.z0), body.z1))
        yp, (a, _) = body._part(z), body._n(z)
        return yp + (top - yp) * max(0, 1 - (abs(x) / ww) ** a) ** (1 / a)
    way = w.round(.03, n)
    for h in (1, -1):
        rows = []
        for q, _ in (way[n::-1] if h > 0 else way[n:]):
            R, s = radius * taper(q), .02
            for _ in range(8):                               # where this line of the fin's skin enters the crown
                c = w.point(s, q, h)
                s += high(c.x, c.z) - c.y
            nor, end = w.normal(s, q, h), w.point(s + R, q, h)
            b = c + Vector((nor.x, 0, nor.z)) * R
            b.y = high(b.x, b.z) + .00025
            flat = body.normal(b.z, math.copysign(body.degree(b.z, b.y - .0003), b.x))
            c = c - b
            c = b + c - flat * c.dot(flat)
            end = end + w.normal(s + R, q, h) * .00015
            rows.append([b * (1 - t) ** 2 + c * 2 * t * (1 - t) + end * t * t for t in (j / rings for j in range(rings + 1))])
        g = n // 2
        e = (rows[g + 1][0] - rows[g][0]).cross(rows[g][-1] - rows[g][0])
        k.grid(rows, m, flip=e.x * w.normal(.05, .3, h).x < 0)


def wrap(k, w, a, b, f, m, step=.03, lift=.00022):
    """Tape round the leading edge, from chord fraction f above to f below."""
    if d.LOW:
        return
    q = [(f * (1 - i / 6) ** 1.9, 1) for i in range(7)] + [(f * (i / 6) ** 1.9, -1) for i in range(1, 7)]
    n = math.ceil((b - a) / step)
    k.grid([[w.point(a + (b - a) * i / n, x, h, lift) for x, h in q] for i in range(n + 1)], m, flip=True)


def scoop(k, at, normal, fore, size, F, m=None, mouth=None):
    """A cooling scoop: a hood open to the front with a dark throat. size (across, high, long)."""
    a, h, L = size
    m, n = m or F.panel, 5 if d.LOW else 9
    with k.at(at, normal, fore):
        def arc(z, g, lift=0.0):
            u = (L / 2 - z) / L
            hh, ww = h * g * (1 - u ** 1.7) ** .8 + lift, a / 2 * g * (1 - .45 * u * u)
            return [(ww * math.copysign(abs(math.cos(t)) ** .6, math.cos(t)), hh * math.sin(t) ** .6, z) for t in np.linspace(0, math.pi, n + 1)]
        zs = [L / 2 - L * i / 5 for i in range(6)]
        k.grid([arc(z, 1) for z in zs], m)
        if d.LOW:
            return
        front = L / 2
        lip = [[(x, y, front + z) for x, y, _ in arc(front, g)] for g, z in ((1, 0), (.965, .0008), (.90, .0008), (.86, 0))]
        k.grid(lip, m, flip=True)
        k.grid([arc(z, .86) for z in np.linspace(front, front - L * .45, 4)], F.black, flip=True)
        back = arc(front - L * .42, .86)
        k.calls += 1
        k.face([k.bm.verts.new(k.point(p)) for p in back], mouth or F.black)
        k.box((0, h * .30, front - L * .12), (a * .035, h * .62, L * .18), F.black)


# ---------------------------------------------------------------- wheels, spinner, probes

def wheel(k, centre, r, wide, F, rim=None, spokes=5):
    """A foam-rubber tyre on a split aluminium rim, on the x axis. The tread touches the ground at r."""
    rim = rim or F.alloy
    w = wide / 2
    if d.LOW:
        k.revolve([(0, -w * .7), (r * .55, -w), (r * .93, -w * .8), (r, 0), (r * .93, w * .8), (r * .55, w), (0, w * .7)], F.rubber, centre, PORT, seg=24)
        return
    tread = [(r * .58, -w * .74), (r * .62, -w * .92), (r * .74, -w), (r * .87, -w * .95), (r * .955, -w * .72), (r * .990, -w * .44),
             (r * .990, -w * .30), (r * .965, -w * .27), (r * .965, -w * .21), (r, -w * .17), (r, w * .17), (r * .965, w * .21), (r * .965, w * .27),
             (r * .990, w * .30), (r * .990, w * .44), (r * .955, w * .72), (r * .87, w * .95), (r * .74, w), (r * .62, w * .92), (r * .58, w * .74)]
    # a tread vertex must stand exactly under the axle
    k.revolve(tread, F.rubber, centre, PORT, seg=40, phase=ground_phase())
    for s in (-1, 1):
        ax = (s, 0, 0)
        k.revolve([(r * .60, w * .74), (r * .60, w * .86), (r * .55, w * .86), (r * .52, w * .60)], rim, centre, ax, seg=36)
        k.revolve([(r * .52, w * .60), (r * .22, w * .52), (r * .20, w * .56), (r * .20, w * .90), (r * .16, w * .96), (0, w * .96)], rim, centre, ax, seg=28)
        for i in range(spokes):                              # lightening holes, drawn as deep dark sockets
            t = d.TAU * i / spokes
            p = Vector(centre) + Vector((s * w * .565, r * .365 * math.sin(t), r * .365 * math.cos(t)))
            k.revolve([(r * .110, 0), (r * .100, .0006), (r * .088, .0002), (r * .088, -.0004)], rim, p, ax, seg=12)
            k.disc(p + Vector((s * .00015, 0, 0)), ax, r * .088, 'rubber', '#505458', seg=12)
        k.disc(Vector(centre) + Vector((s * w * .965, 0, 0)), ax, r * .13, 'screw', '#c9ced0', seg=12)


def ground_phase():
    """The angle that puts a vertex of a revolve about +X straight down."""
    u, v, _ = ak.frame(PORT)
    return math.atan2(-v.y, -u.y)


def spinner(k, pivot, r, front, back, F, clock, m=None, up=NOSE, fore=UP, cuff=(.013, .006), turn=1):
    """A turned spinner over the hub with its back plate, and the slots the blades leave through. front, back: from the pivot."""
    m = m or F.alloy
    L = front - back
    with k.at(pivot, up, fore):
        prof = [(r * .985, back), (r, back + .0012), (r, back + L * .12)]
        prof += [(r * (1 - (i / 11) ** 2.1) ** .62, back + L * (.12 + .88 * i / 11)) for i in range(1, 11)] + [(0, front)]
        k.revolve(prof, m, seg=44)
        k.revolve([(0, back), (r * .985, back)], F.black, seg=44)
        k.revolve([(r * 1.012, back - .0002), (r * 1.012, back + .0014)], F.steel, seg=44)
        if not d.LOW:
            for b in (0, 1):
                t = clock + b * math.pi
                e = Vector((math.cos(t), 0, math.sin(t)))
                q = max(0, -back / L - .12) / .88
                with k.at(e * r * (1 - q ** 2.1) ** .62 * .985, e, (0, 1, 0)):
                    k.slab((0, 0, 0), (cuff[0], .0016, cuff[1]), F.black, r=cuff[1] * .48, top=.0004, rings=1, k=4)


def pitot(k, base, fore, length, F, r=.0026, foot=True):
    """An air data probe: tapered boom, steel tube with static holes, open tip."""
    with k.at(base, fore, UP):
        k.revolve([(r * 2.2, 0), (r * 2.0, length * .10), (r * 1.30, length * .26), (r * 1.15, length * .56), (r * .8, length * .58)], F.black, seg=14)
        k.revolve([(r * .72, length * .56), (r * .72, length * .985), (r * .62, length), (r * .34, length)], F.steel, seg=12)
        if not d.LOW:
            k.revolve([(r * .34, length), (r * .34, length * .96), (0, length * .96)], F.black, seg=10)
            k.revolve([(r * .76, length * .78), (r * .76, length * .80)], F.black, seg=12)


def puck(k, at, r, F, tilt=UP):
    """A satellite receiver seated flat on the skin."""
    with k.at(at, tilt, NOSE):
        k.revolve([(r * 1.16, -.002), (r * 1.16, .0006), (r * 1.02, .0014), (r, .0070), (r * .94, .0094), (r * .85, .0104)], F.black, seg=36)
        k.disc((0, .0104, 0), UP, r * .85, 'gnss', seg=36, up=NOSE)


def blade_aerial(k, at, normal, fore, high, chord, F, m=None):
    """A swept blade antenna with its base plate."""
    m = m or F.dark
    with k.at(at, normal, fore):
        k.slab((0, .0004, -chord * .10), (chord * .42, .0014, chord * 1.25), m, r=chord * .20, top=.0005, rings=1)
        rows = []
        for i in range(6):
            q = i / 5
            c, z0 = chord * (1 - .38 * q), chord * .5 - high * .42 * q
            sec = ak.naca(0, .3, .13, 7)
            e = 1 if i < 5 else .55
            rows.append([((y * c) * e, high * (q if i < 5 else 1.02), z0 - c * (.5 + (x - .5) * e)) for x, y in sec])
        k.rings(rows, m)


def strut(k, a, b, chord, thick, m, F, ends=True, pin_axis=NOSE):
    """A faired tube between two points, with a forked fitting and its bolt at each end."""
    a, b = Vector(a), Vector(b)
    t = (b - a).normalized()
    inset = .016 if ends and not d.LOW else 0
    sec = ak.naca(0, .3, thick / chord, 4 if d.LOW else 9)
    fore = Vector((0, 0, 1))
    fore = (fore - t * fore.dot(t)).normalized()
    up = t.cross(fore)
    ring = lambda p, g: [p + fore * (.38 - x) * chord * g + up * y * chord * g for x, y in sec]
    n = 1 if d.LOW else 6
    p, q = a + t * inset, b - t * inset
    k.rings([ring(p + (q - p) * i / n, .82 if i in (0, n) and not d.LOW else 1) for i in range(n + 1)] if d.LOW else
            [ring(p, .55), ring(p + t * .004, .85), ring(p + t * .014, 1), *[ring(p + (q - p) * i / n, 1) for i in range(1, n)], ring(q - t * .014, 1), ring(q - t * .004, .85), ring(q, .55)], m)
    if ends and not d.LOW:
        for e, w in ((a, t), (b, -t)):
            x = Vector(pin_axis)
            x = (x - w * x.dot(w)).normalized()
            y = w.cross(x)
            k.revolve([(.0026, .004), (.0026, .020)], F.steel, e, w, seg=10)
            with k.at(e, x, w):
                k.plate(d.stadium(.0050, .0036, .0090, 10), .0032, F.anod, bevel=.0005, y=-.0016)
            d.pin(k, e, x, .0018, .0092, F, cap=1.7)


def lug(k, at, normal, along, F, size=(.016, .024), pin_axis=NOSE, high=.007):
    """A two-eared bracket screwed to a skin: what a strut's bolt goes through."""
    if d.LOW:
        return
    with k.at(at, normal, along):
        k.slab((0, .0004, 0), (size[0], .0018, size[1]), F.anod, r=.0030, top=.0005, rings=1, k=3)
        for z in (-1, 1):
            d.screw(k, (0, .0012, z * size[1] * .36), UP, .0015, F.steel)
    x, n = Vector(pin_axis).normalized(), Vector(normal).normalized()
    for q in (-1, 1):
        with k.at(Vector(at) + x * q * .0030, x * q, n):
            k.plate([(-.0060, 0), (.0060, 0), (.0040, high + .0030), (-.0040, high + .0030)], .0014, F.anod, bevel=.0003)
