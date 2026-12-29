"""KP-2A exterior skins resampled on the acquired airframe: box wing, tilt and lift booms, fuselage.

Numbers only (numpy); kp2a_parts.py turns the grids into Blender meshes. File units, +x nose, +y up, +z starboard.

The acquired skins carry the right shape on very few triangles (the whole box wing is 488). Nothing here is drawn by
eye: every wing panel's section is fitted to slices of the acquired panel, the booms keep the acquired heights and
widths station by station, and the fuselage keeps its own vertices while the surface between them is faired. What
is new is what the coarse mesh could not hold: a leading edge radius, a thin trailing edge, box-wing corners that carry
the section round the bend, a hinge cove with a shroud lip, and a boom that is round where the round parts of the tilt
joint sit on it.
"""
from __future__ import annotations

import math

import numpy as np

CENTRE_Z = .0013                       # plane of symmetry
SECTION = 15                           # points per side between a control surface's shroud lip and the leading edge
AFT = 8                                # and from the trailing edge to the lip
TE_HALF = .0016                        # half thickness of a trailing edge (4 mm in all)
E_TAIL = np.array([0., .7657, .6432])  # V-tail span direction, starboard half
W_TAIL = np.array([0., -.6432, .7657])
HINGE = {"aileron": (np.array([.3386, 1.6173, 2.7988]), np.array([-.17614, .00708, .98434])),
         "ruddervator": (np.array([-2.0405, 2.2405, .5430]), np.array([-.38290, .70774, .59370]))}
AILERON = (2.166, 3.433)               # span stations z of the moving surface
RUDDERVATOR = (1.385, 2.715)           # span stations s = r . E_TAIL
GAP = .0052                            # hinge and end gaps, 7 mm
SPAN_LIMIT = 3.6759385                 # half span each side of z = 0: the recorded span is twice this


def unit(v):
    v = np.asarray(v, float)
    return v / np.maximum(np.linalg.norm(v, axis=-1, keepdims=True), 1e-15)


def smooth(t):
    t = np.clip(t, 0., 1.)
    return t * t * (3 - 2 * t)


# ---- slices of the acquired mesh -----------------------------------------------------------------------------------
def slice_segments(triangles, normal, offset):
    """(n, 2, 3) segments where triangles cross the plane normal . p = offset."""
    s = triangles @ normal - offset
    t = triangles[(s.min(1) < 0) & (s.max(1) >= 0)]
    s = t @ normal - offset
    lone = np.where((s >= 0).sum(1) == 1, np.argmax(s, 1), np.argmin(s, 1))      # the corner alone on its side
    i = np.arange(len(t))
    ends = []
    for k in (1, 2):
        other = (lone + k) % 3
        f = s[i, lone] / (s[i, lone] - s[i, other])
        ends.append(t[i, lone] + (t[i, other] - t[i, lone]) * f[:, None])
    return np.stack(ends, axis=1)


def _basis(u, order=4):
    """Class function sqrt(1-u) u (u from the trailing edge) times Bernstein polynomials."""
    u = np.clip(np.asarray(u, float), 0, 1)
    c = np.sqrt(1 - u) * u
    return np.stack([c * math.comb(order, k) * u ** k * (1 - u) ** (order - k) for k in range(order + 1)], axis=-1)


class Panel:
    """A ruled lifting surface: both sides' sections fitted at five stations, linear along the span."""

    def __init__(self, triangles, span, chord, up, stations, box):
        self.span, self.chord, self.up = (np.asarray(v, float) for v in (span, chord, up))
        rows = []
        for s in stations:
            p = slice_segments(triangles, self.span, s)
            p = p[((p >= box[0]) & (p <= box[1])).all(axis=(1, 2))]
            c, h = p @ self.chord, p @ self.up
            te, le = c.min(), c.max()
            h_te = np.mean([h[c < te + .004].min(), h[c < te + .004].max()])
            h_le = np.mean(h[c > le - .0015])
            u = (c - te) / (le - te)
            y = h - (h_te + (h_le - h_te) * u)
            fits = []
            # the polygon's height at evenly spaced chords; its corners lie on the true section, its sides inside it
            at = np.linspace(.04, .985, 64)
            lo, hi = np.minimum(u[:, 0], u[:, 1]), np.maximum(u[:, 0], u[:, 1])
            slope = (y[:, 1] - y[:, 0]) / np.where(np.abs(u[:, 1] - u[:, 0]) < 1e-9, 1e-9, u[:, 1] - u[:, 0])
            heights = [(y[:, 0] + slope * (q - u[:, 0]))[(lo <= q) & (hi >= q)] for q in at]
            for sign in (1, -1):
                edge = np.array([v.max() if sign > 0 else v.min() for v in heights])
                A = _basis(at)
                target = edge - sign * TE_HALF * (1 - at)
                for _ in range(3):                                    # lean onto the corners, off the chords' middles
                    w = np.where((target - A @ np.linalg.lstsq(A, target, rcond=None)[0]) * sign > 0, 1., .35)
                    k = np.linalg.lstsq(A * w[:, None], target * w, rcond=None)[0]
                fits.append(k)
            rows.append(np.r_[te, le, h_te, h_le, fits[0], fits[1]])
        design = np.c_[np.ones(len(stations)), stations]
        self.line = np.linalg.lstsq(design, np.asarray(rows), rcond=None)[0]
        self.residual = float(np.abs(design @ self.line - rows)[:, :4].max())

    def at(self, s):
        v = self.line[0] + self.line[1] * s
        k = (len(v) - 4) // 2
        return v[:4], v[4:4 + k], v[4 + k:]

    def side(self, s, u, sign):
        """World points at chord fractions u (0 at the trailing edge) on the upper (+1) or lower (-1) side."""
        (te, le, h_te, h_le), upper, lower = self.at(s)
        u = np.asarray(u, float)
        y = _basis(u) @ (upper if sign > 0 else lower) + sign * TE_HALF * (1 - u)
        return self.point(s, te + (le - te) * u, h_te + (h_le - h_te) * u + y)

    def point(self, s, c, h):
        c, h = np.broadcast_arrays(np.asarray(c, float), np.asarray(h, float))
        return s * self.span + c[..., None] * self.chord + h[..., None] * self.up

    def fraction(self, s, c):
        te, le = self.at(s)[0][:2]
        return (np.asarray(c) - te) / (le - te)


def chord_stations(lip):
    """Chord fractions of one side: trailing edge to the lip, then to the leading edge, closing up at the nose."""
    aft = lip * (1 - (1 - np.linspace(0, 1, AFT)) ** 1.15)
    t = np.linspace(0, 1, SECTION)
    fore = lip + (1 - lip) * np.sin(t * math.pi / 2) ** 1.12
    fore[-1] = 1.
    return np.r_[aft, fore[1:]]


# ---- box wing --------------------------------------------------------------------------------------------------------
class BoxWing:
    """Starboard half of the closed wing: front wing, tip fin, upper wing and tail half as one run of stations.

    Side A is the front wing's top, the tip fin's inner face, the upper wing's underside and the tail's outer face;
    side B is the other. Port is the mirror image."""

    def __init__(self, triangles):
        x, y, z = np.eye(3)
        self.front = Panel(triangles, z, x, y, [.4, 1., 1.6, 2.1, 3.38], ([-.3, 1.2, 0], [2., 1.76, 3.44]))
        self.fin = Panel(triangles, y, x, -z, [1.8, 1.95, 2.1, 2.3, 2.5], ([-1.1, 1.7, 3.3], [.7, 2.6, 3.8]))
        self.upper = Panel(triangles, z, x, -y, [3.4, 3., 2.5, 2., 1.4], ([-2.9, 2.4, 1.3], [-.2, 3, 3.5]))
        self.tail = Panel(triangles, E_TAIL, x, W_TAIL, [1.45, 1.8, 2.1, 2.4, 2.66], ([-2.9, 1.6, -.05], [-1.1, 2.9, 1.2]))
        self.panels = (self.front, self.fin, self.upper, self.tail)

    # hinge geometry in a panel's own section plane
    def hinge(self, kind, s):
        """Hinge crossing (chord, height), the ellipse stretch along the chord and the nose radius at station s."""
        panel = self.front if kind == "aileron" else self.tail
        origin, axis = HINGE[kind]
        t = (s - origin @ panel.span) / (axis @ panel.span)
        p = origin + axis * t
        c, h = float(p @ panel.chord), float(p @ panel.up)
        u = panel.fraction(s, c)
        a, b = (float(panel.side(s, u, k) @ panel.up) for k in (1, -1))
        stretch = 1 / abs(float(unit(axis) @ panel.span))
        return c, h, stretch, min(a - h, h - b), u, a, b

    def nose(self, kind, s, degrees):
        """Radius of the moving nose about the hinge at an angle from straight ahead (+ towards side A).

        Round where it works inside the cove; it swells to meet a skin that is farther from the hinge than the other."""
        _, h, _, r, _, a, b = self.hinge(kind, s)
        degrees = np.asarray(degrees, float)
        full = np.where(degrees >= 0, a - h, h - b)
        return r + (full - r) * smooth((np.abs(degrees) - 38) / 52)

    def clear(self, kind, s, degrees):
        """The cove's radius: every nose radius that a travel of 22 degrees can bring there, and the gap."""
        degrees = np.asarray(degrees, float)
        return np.max([self.nose(kind, s, np.clip(degrees + d, -90, 90)) for d in (-22, -11, 0, 11, 22)], axis=0) + GAP

    def lip(self, kind, s, sign):
        """Chord fraction of the fixed skin's shroud lip: over the nose of the surface, clear of it by GAP."""
        panel = self.front if kind == "aileron" else self.tail
        c, h, stretch, r, *_ = self.hinge(kind, s)
        return float(panel.fraction(s, c + stretch * float(self.clear(kind, s, 64 * sign)) * math.cos(math.radians(64))))

    def section(self, panel, s, lip_a, lip_b):
        """Closed ring of points: trailing edge along side A to the leading edge and back along side B."""
        a = panel.side(s, chord_stations(lip_a), 1)
        b = panel.side(s, chord_stations(lip_b), -1)
        return np.vstack((a, b[::-1][1:]))

    def corner(self, first, s1, second, s2, lips, stations, turn=(1, 1)):
        """Rings carrying the section round a bend: every chord line is a cubic tangent to both panels' own lines."""
        eps = 1e-3
        p1, p2 = self.section(first, s1, *lips[0]), self.section(second, s2, *lips[1])
        t1 = unit(self.section(first, s1 + turn[0] * eps, *lips[0]) - p1)
        t2 = unit(self.section(second, s2 + turn[1] * eps, *lips[1]) - p2)
        rows = []
        cos = np.einsum("ij,ij->i", t1, t2)
        # where the two tangent lines pass closest
        d = p2 - p1
        den = 1 - cos ** 2
        a = (np.einsum("ij,ij->i", d, t1) - cos * np.einsum("ij,ij->i", d, t2)) / den
        b = (cos * np.einsum("ij,ij->i", d, t1) - np.einsum("ij,ij->i", d, t2)) / den
        turned = np.arccos(np.clip(-cos, -1, 1))
        k = 4 / 3 * np.tan(turned / 4) / np.tan(turned / 2)
        h1, h2 = p1 + t1 * (a * k)[:, None], p2 + t2 * (b * k)[:, None]
        for t in np.linspace(0, 1, stations):
            rows.append((1 - t) ** 3 * p1 + 3 * (1 - t) ** 2 * t * h1 + 3 * (1 - t) * t * t * h2 + t ** 3 * p2)
        return np.asarray(rows)

    WING_END, FIN = 3.458, (1.778, 2.548)
    UPPER = (3.474, 1.240)
    TAIL_TOP, TAIL_ROOT = 2.738, 1.225

    def rings(self):
        """Named runs of rings (stations, points, 3), starboard. Neighbouring runs share their end ring."""
        a0, a1 = AILERON[0] - GAP, AILERON[1] + GAP
        r0, r1 = RUDDERVATOR[0] - GAP, RUDDERVATOR[1] + GAP
        flap = lambda s: (self.lip("aileron", s, 1), self.lip("aileron", s, -1))                                     # noqa: E731
        rudder = lambda s: (self.lip("ruddervator", s, 1), self.lip("ruddervator", s, -1))                               # noqa: E731
        def run(panel, stations, lips):
            return np.stack([self.section(panel, s, *lips(s)) for s in stations])
        far = flap(a1)
        root_lips = flap(a0)                                                                     # the bay's own ring
        inner = lambda s: tuple(v + .06 * smooth((a0 - s) / 1.2) for v in root_lips)             # noqa: E731
        apex = np.array([0., .02, .045, .075, .11, .15, .2, .26, .34, .44, .56, .7, .86, 1.02, 1.18, 1.34, 1.475, 1.6253,
                         1.775, 1.95, a0])
        front = run(self.front, apex, inner)
        # the two halves meet under a radius at the centre line instead of a crease
        soft = np.sqrt(apex ** 2 + .085 ** 2) - .085 * (1 - smooth(apex / .5))
        for k, s in enumerate(apex):
            if s < .5:
                front[k] = self.section(self.front, soft[k], *inner(s))
                front[k][:, 2] = s
        mid = (.30, .30)
        out = {"front": front,
               "aileron_bay": run(self.front, np.linspace(a0, a1, 9), flap),
               "front_tip": run(self.front, [a1, .5 * (a1 + self.WING_END), self.WING_END], lambda s: far),
               "corner_low": self.corner(self.front, self.WING_END, self.fin, self.FIN[0], (far, mid), 15, (1, -1)),
               "fin": run(self.fin, np.linspace(*self.FIN, 7), lambda s: mid),
               "corner_high": self.corner(self.fin, self.FIN[1], self.upper, self.UPPER[0], (mid, mid), 15, (1, 1)),
               "upper": run(self.upper, np.linspace(*self.UPPER, 15), lambda s: mid)}
        top = rudder(r1)
        out["corner_tail"] = self.corner(self.upper, self.UPPER[1], self.tail, self.TAIL_TOP, (mid, top), 13, (-1, 1))
        out["tail_top"] = run(self.tail, [self.TAIL_TOP, r1], lambda s: top)
        out["ruddervator_bay"] = run(self.tail, np.linspace(r1, r0, 10), rudder)
        foot = rudder(r0)
        out["tail_root"] = run(self.tail, [r0, 1.33, 1.28, self.TAIL_ROOT], lambda s: foot)
        for name in out:
            out[name] = out[name] + [0, 0, 0]
        # the root of each tail half stops on the plane of symmetry
        out["tail_root"][..., 2] = np.maximum(out["tail_root"][..., 2], 0.)
        widest = max(r[..., 2].max() for r in out.values()) + CENTRE_Z
        self.stretch = SPAN_LIMIT - widest
        return out

    def place(self, points, side):
        """Starboard (+1) or port (-1) in file coordinates; the last 0.7 of span takes up the recorded span exactly."""
        p = np.array(points, float)
        z = p[..., 2] - CENTRE_Z                                           # panels are fitted in file coordinates
        limit = SPAN_LIMIT - side * CENTRE_Z
        reach = (SPAN_LIMIT - self.stretch) - CENTRE_Z - CENTRE_Z
        z = z + (limit - reach) * smooth((z - 2.95) / (reach - 2.95))
        p[..., 2] = CENTRE_Z + side * z
        return p

    # moving surfaces and coves ----------------------------------------------------------------------------------------
    def cove(self, kind, s, n=11):
        """Concave face of the fixed structure from side A's lip to side B's, concentric with the hinge."""
        panel = self.front if kind == "aileron" else self.tail
        c, h, stretch, r, *_ = self.hinge(kind, s)
        ends = [panel.side(s, self.lip(kind, s, k), k) for k in (1, -1)]
        degrees = np.linspace(62, -62, n)
        a, radius = np.radians(degrees), self.clear(kind, s, degrees)
        arc = panel.point(s, c + stretch * radius * np.cos(a), h + radius * np.sin(a))
        return np.vstack((ends[0][None], arc, ends[1][None]))

    def moving_section(self, kind, s):
        """Closed ring of the surface: trailing edge, side A to over the hinge, round the nose, side B back."""
        panel = self.front if kind == "aileron" else self.tail
        c, h, stretch, r, u, a, b = self.hinge(kind, s)
        back = u * (1 - (1 - np.linspace(0, 1, 10)) ** 1.25)
        side_a, side_b = panel.side(s, back, 1), panel.side(s, back, -1)
        ang = np.linspace(90, -90, 13)[1:-1]
        radius = self.nose(kind, s, ang)
        nose = panel.point(s, c + stretch * radius * np.cos(np.radians(ang)), h + radius * np.sin(np.radians(ang)))
        return np.vstack((side_a, nose, side_b[::-1]))


# ---- booms -----------------------------------------------------------------------------------------------------------
BOOM_Z = {"R": 1.6266, "L": -1.6240}
MOTOR_X = -1.2635
FRONT_AXIS_Y = 1.6269                  # thrust line: the tilt joint's round seats are struck about it, radius .1275
# x, bottom, top, half width of the acquired boom
_BOOM = np.array([(-1.4926, 1.640, 1.7534, .1262), (-1.48, 1.6144, 1.7536, .1268), (-1.45, 1.5785, 1.7536, .1270), (-1.42, 1.5539, 1.7535, .1270),
                  (-1.35, 1.5224, 1.7535, .1270), (-1.2, 1.5000, 1.7533, .1266), (-1., 1.5011, 1.7531, .1260),
                  (-.8, 1.5024, 1.7524, .1246), (-.5, 1.5066, 1.7487, .1181), (-.2, 1.5147, 1.7382, .1077),
                  (0., 1.5215, 1.7307, .0994), (.3, 1.5298, 1.7218, .0886), (.6, 1.5339, 1.7198, .0828),
                  (.9, 1.5317, 1.7231, .0887), (1.2, 1.5223, 1.7323, .0995), (1.5, 1.5112, 1.7423, .1122),
                  (1.8, 1.5043, 1.7493, .1213), (2.0084, 1.4994, 1.7544, .1275)])


def boom_stations():
    return np.r_[-1.4926, -1.485, -1.47, -1.45, -1.427, -1.40, -1.36, -1.31, -1.2635, -1.21, -1.15, -1.08, -1., np.linspace(-.9, 1.6, 21),
                 1.68, 1.76, 1.84, 1.90, 1.945]


def boom_section(x, n=36):
    """One ring (y, z offset) of the boom: round where the joint sits, a crowned rounded box behind it."""
    lo, hi, half = (float(np.interp(x, _BOOM[:, 0], _BOOM[:, k])) for k in (1, 2, 3))
    round_front = float(smooth((x - 1.30) / .42))
    if round_front > 0:                                               # exact circle about the thrust line at the fork
        lo = lo + (FRONT_AXIS_Y - .1275 - lo) * round_front
        hi = hi + (FRONT_AXIS_Y + .1275 - hi) * round_front
        half = half + (.1275 - half) * round_front
    swell = float(np.exp(-((x - MOTOR_X) / .19) ** 4)) * float(smooth((x + 1.4926) / .12))
    half = half + (.1505 - half) * swell                              # the motor pylon: 0.41 m across under the drum
    a = np.linspace(0, 2 * math.pi, n, endpoint=False) + math.pi / n
    c, s = np.cos(a), np.sin(a)
    mid, reach = (lo + hi) / 2, (hi - lo) / 2
    top, bottom = 2.12, 2. + 1.15 * (1 - round_front)                 # superellipse exponents: rounded box below, tube above
    top = 2. + .12 * (1 - round_front)
    e = np.where(s >= 0, 2 / top, 2 / bottom)
    y = mid + reach * np.sign(s) * np.abs(s) ** e
    z = half * np.sign(c) * np.abs(c) ** np.where(s >= 0, 2 / top, 2 / bottom)
    return y, z


def boom_grid(side):
    rows = []
    for x in boom_stations():
        y, z = boom_section(x)
        rows.append(np.column_stack((np.full(len(y), x), y, BOOM_Z[side] + z)))
    return np.asarray(rows)


# ---- fuselage --------------------------------------------------------------------------------------------------------
def weld(triangles, digits=4):
    points, index = np.unique(np.round(triangles.reshape(-1, 3), digits), axis=0, return_inverse=True)
    f = index.reshape(-1, 3)
    good = (f[:, 0] != f[:, 1]) & (f[:, 1] != f[:, 2]) & (f[:, 0] != f[:, 2])
    return points, f[good]


def _edges(f):
    e = np.r_[f[:, [0, 1]], f[:, [1, 2]], f[:, [2, 0]]]
    return np.unique(np.sort(e, axis=1), axis=0, return_inverse=True, return_counts=True)


def close_t_junctions(p, f, tolerance=6e-4):
    """Split boundary edges at the boundary vertices that lie on them, so joined cuts become one surface."""
    while True:
        e, _, count = _edges(f)
        rim = e[count == 1]
        ids = np.unique(rim)
        done = True
        for a, b in rim:
            d = p[b] - p[a]
            length = d @ d
            t = (p[ids] - p[a]) @ d / length
            near = np.linalg.norm(p[ids] - p[a] - t[:, None] * d, axis=1) < tolerance
            hit = ids[near & (t > 1e-3) & (t < 1 - 1e-3) & (ids != a) & (ids != b)]
            if not len(hit):
                continue
            k = int(np.flatnonzero(((f == a).any(1)) & ((f == b).any(1)))[0])
            tri = f[k].tolist()
            i = next(i for i in range(3) if {tri[i], tri[(i + 1) % 3]} == {a, b})
            u, v, w = tri[i], tri[(i + 1) % 3], tri[(i + 2) % 3]
            f = np.vstack((np.delete(f, k, 0), [[u, hit[0], w], [hit[0], v, w]]))
            done = False
            break
        if done:
            return p, f


def refine(p, f, size):
    """Split the longest edges until none exceeds `size`, flipping to better-shaped pairs as it goes."""
    p = np.asarray(p, float)
    f = np.asarray(f, int)
    for _ in range(60):
        e, inverse, count = _edges(f)
        length = np.linalg.norm(p[e[:, 0]] - p[e[:, 1]], axis=1)
        if length.max() <= size:
            break
        n = len(f)
        per = inverse.reshape(3, n).T                                 # edge id of (01, 12, 20)
        longest = per[np.arange(n), np.argmax(length[per], axis=1)]
        # split an edge when it is the longest of every triangle it borders
        votes = np.bincount(longest, minlength=len(e))
        split = np.flatnonzero((votes == count) & (length > size))
        new = np.full(len(e), -1)
        new[split] = len(p) + np.arange(len(split))
        p = np.vstack((p, (p[e[split, 0]] + p[e[split, 1]]) / 2))
        out = []
        for t, ids in zip(f, per):
            k = next((k for k in range(3) if new[ids[k]] >= 0), None)
            if k is None:
                out.append(t); continue
            a, b, c = t[k], t[(k + 1) % 3], t[(k + 2) % 3]
            m = new[ids[k]]
            out += [[a, m, c], [m, b, c]]
        f = flip(p, np.asarray(out, int))
    return p, f


def flip(p, f, rounds=6):
    """Swap the shared edge of two nearly coplanar triangles when that opens their smallest angle."""
    f = f.copy()
    def quality(a, b, c):
        ab, bc, ca = p[b] - p[a], p[c] - p[b], p[a] - p[c]
        area = np.linalg.norm(np.cross(ab, ca), axis=-1)
        return area / np.maximum((ab * ab).sum(-1) + (bc * bc).sum(-1) + (ca * ca).sum(-1), 1e-15)
    def normal(a, b, c):
        return unit(np.cross(p[b] - p[a], p[c] - p[a]))
    for _ in range(rounds):
        e, inverse, count = _edges(f)
        n = len(f)
        owner = np.tile(np.arange(n), 3)
        corner = np.repeat(np.arange(3), n)
        order = np.argsort(inverse.reshape(-1), kind="stable")
        inv = inverse.reshape(-1)[order]
        starts = np.flatnonzero(np.r_[True, inv[1:] != inv[:-1]])
        pair = starts[count[inv[starts]] == 2]
        t1, k1, t2, k2 = owner[order[pair]], corner[order[pair]], owner[order[pair + 1]], corner[order[pair + 1]]
        a, b, c = f[t1, k1], f[t1, (k1 + 1) % 3], f[t1, (k1 + 2) % 3]
        d = f[t2, (k2 + 2) % 3]
        before = np.minimum(quality(a, b, c), quality(b, a, d))
        after = np.minimum(quality(a, d, c), quality(d, b, c))
        n1, n2, m1, m2 = normal(a, b, c), normal(b, a, d), normal(a, d, c), normal(d, b, c)
        flat = ((n1 * n2).sum(-1) > .985) & ((m1 * n1).sum(-1) > .98) & ((m2 * n1).sum(-1) > .98) & ((m1 * n2).sum(-1) > .98) & ((m2 * n2).sum(-1) > .98)
        gain = np.where(flat & (c != d), after - before, 0)
        used, changed = np.zeros(n, bool), 0
        known = {tuple(sorted(q)) for q in e.tolist()}
        for i in np.argsort(-gain, kind="stable"):
            if gain[i] < 1e-3:
                break
            if used[t1[i]] or used[t2[i]] or tuple(sorted((int(c[i]), int(d[i])))) in known:
                continue
            used[t1[i]] = used[t2[i]] = True
            f[t1[i]], f[t2[i]] = (a[i], d[i], c[i]), (d[i], b[i], c[i])
            changed += 1
        if not changed:
            break
    return f


class Hull:
    """The fuselage as one smooth sheet: distance from a centre line over station x and angle about it.

    The acquired polygons are read ray by ray; the sheet is the least-curved one that stays with them, stiff along the
    length and light around the section, so straight runs stay straight and polygon corners become curves."""
    X = np.linspace(-2.36, 2.40, 239)
    A = np.radians(np.arange(0, 360, 3.))
    LENGTH, ROUND = 2500., 4.                                           # stiffness along x and around the section

    def __init__(self, triangles):
        self.mid = 1.10 + .50 * smooth((-.1 - self.X) / 2.25)
        data = np.full((len(self.X), len(self.A)), np.nan)
        ca, sa = np.cos(self.A), np.sin(self.A)
        for i, x in enumerate(self.X):
            seg = slice_segments(triangles, np.array([1., 0, 0]), x)[:, :, 1:] - (self.mid[i], CENTRE_Z)
            if not len(seg):
                continue
            d = seg[:, 1] - seg[:, 0]
            # ray t (sin, cos) = a + u d, with (y, z) coordinates
            den = sa[:, None] * -d[None, :, 1] + ca[:, None] * d[None, :, 0]
            den = np.where(np.abs(den) < 1e-12, 1e-12, den)
            t = (seg[None, :, 0, 0] * -d[None, :, 1] + seg[None, :, 0, 1] * d[None, :, 0]) / den
            u = (sa[:, None] * seg[None, :, 0, 1] - ca[:, None] * seg[None, :, 0, 0]) / den
            ok = (u > -1e-6) & (u < 1 + 1e-6) & (t > 0)
            r = np.where(ok, t, -1).max(1)
            data[i] = np.where(r > 0, r, np.nan)
        # the airframe is one shape either side of its plane of symmetry
        mirror = (len(self.A) // 2 - np.arange(len(self.A))) % len(self.A)
        data = np.where(np.isnan(data), data[:, mirror], data)
        self.known = ~np.isnan(data)
        self.raw = data
        start = np.where(self.known, data, np.nanmean(data))
        # Under the cabin the lining sits just inside the acquired skin: there the sheet goes round it, not through it.
        cabin = (self.X[:, None] > -1.0) & (sa[None] < .15)
        # and it leaves room for the lower corners of the pedal deck, x 1.64, at +-137 degrees from the top
        for a in (-.40, .38):
            y = .538 - np.interp(1.64, self.X, self.mid)
            off = np.angle(np.exp(1j * (self.A - math.atan2(y, a - CENTRE_Z))))
            data = data + .011 * np.exp(-((self.X[:, None] - 1.64) / .30) ** 2 - (off[None] / .35) ** 2)
        start = np.where(self.known, data, start)
        weight = self.known.astype(float)
        self.radius = self.settle(weight, start)
        for _ in range(8):
            weight = np.where(cabin & self.known & (self.radius < data - .0015), np.minimum(weight * 3., 400.), weight)
            self.radius = self.settle(weight, start)

    def settle(self, w, start):
        """The least-curved sheet near `start`, each reading holding with its weight `w` (conjugate gradients)."""

        def curve(r):
            along, around = np.zeros_like(r), np.roll(r, 1, 1) - 2 * r + np.roll(r, -1, 1)
            along[1:-1] = r[:-2] - 2 * r[1:-1] + r[2:]
            back = np.zeros_like(r)
            back[:-2] += along[1:-1]; back[1:-1] -= 2 * along[1:-1]; back[2:] += along[1:-1]
            return self.LENGTH * back + self.ROUND * (np.roll(around, 1, 1) - 2 * around + np.roll(around, -1, 1))
        apply = lambda r: w * r + curve(r)                                                       # noqa: E731
        x, b = start.copy(), w * start
        r = b - apply(x)
        d, rr = r.copy(), (r * r).sum()
        for _ in range(6000):
            q = apply(d)
            step = rr / (d * q).sum()
            x, r = x + step * d, r - step * q
            new = (r * r).sum()
            if new < 1e-16:
                break
            d, rr = r + d * (new / rr), new
        return x

    def onto(self, points):
        """The points moved straight out from (or in to) the centre line onto the sheet."""
        i = np.clip((points[:, 0] - self.X[0]) / (self.X[1] - self.X[0]), 0, len(self.X) - 1.0001)
        mid = np.interp(points[:, 0], self.X, self.mid)
        y, z = points[:, 1] - mid, points[:, 2] - CENTRE_Z
        r = np.hypot(y, z)
        a = np.mod(np.arctan2(y, z), 2 * math.pi) / (self.A[1] - self.A[0])
        i0, a0 = i.astype(int), a.astype(int) % len(self.A)
        fi, fa, a1 = i - i0, a - np.floor(a), (a0 + 1) % len(self.A)
        R = self.radius
        want = (R[i0, a0] * (1 - fa) + R[i0, a1] * fa) * (1 - fi) + (R[i0 + 1, a0] * (1 - fa) + R[i0 + 1, a1] * fa) * fi
        out = points.copy()
        out[:, 1], out[:, 2] = mid + y / r * want, CENTRE_Z + z / r * want
        return out


def fuselage(outer):
    """The acquired fuselage skin (white triangles) as one smooth surface. Door cuts and glass rims stay where they are."""
    p, f = weld(outer)
    p, f = close_t_junctions(p, f)
    p, f = refine(p, f, .105)
    e, _, uses = _edges(f)
    rim = np.zeros(len(p), bool)
    rim[np.unique(e[uses == 1])] = True
    q = Hull(outer).onto(p)
    # beside a door cut or a glass rim the skin stays with the edge it meets, and the tail's flat end stays flat
    near = np.min([np.linalg.norm(p[:, None] - part, axis=2).min(1) for part in np.array_split(p[rim], 8)], axis=0)
    q = p + (q - p) * (smooth(near / .16) * smooth((p[:, 0] + 2.385) / .03))[:, None]
    move = np.linalg.norm(q - p, axis=1)
    return q, f, {"moved_max": round(float(move.max()), 4), "moved_95": round(float(np.percentile(move, 95)), 4),
                  "vertices": len(q), "triangles": len(f), "rim": int(rim.sum())}
