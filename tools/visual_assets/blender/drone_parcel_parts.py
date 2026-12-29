"""The parcel quadcopter of the perceived and injected traffic, amvlab_drone (Blender 5.3, background).

    blender -b -t 1 --factory-startup --python-exit-code 1 -P drone_parcel_parts.py -- <out.glb> [--far]

AerODT's own drawing of the kind of drone that stood here: white cross-shaped shell, yellow parcel case in black straps,
four legs with red and blue bands, skid tubes. Drawn nose +Z like the others; build_fixedwing_drones.py turns it to the
nose +X the map expects. --far: the light model the map draws by the dozen.
"""
import math
import sys
from pathlib import Path

import numpy as np
from mathutils import Vector

sys.path.insert(0, str(Path(__file__).resolve().parent))
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import aero_kit as ak                                   # noqa: E402
import drone_kit_parts as d                             # noqa: E402
import drone_wing_kit as g                              # noqa: E402
from drone_fixedwing_spec import SPECS                  # noqa: E402
from drone_wing_kit import DOWN, NOSE, PORT, TAIL, UP   # noqa: E402

MID, S = .0850, SPECS['amvlab']
RED, BLUE, CYAN = '#d8352c', '#2f5fd0', '#2fa7bd'


class Cross:
    """The shell: a rounded square run together with four arms, seen from above; both skins fall to a rounded edge at MID."""

    def __init__(self, reach, waist=.128, edge=.040):
        self.reach, self.waist, self.edge = reach, waist, edge
        t = np.linspace(0, 2 * math.pi, 1441)
        r = np.array([self._radius(a) for a in t])
        x = np.column_stack((r * np.cos(t), r * np.sin(t)))
        self.t, self.s = t, np.concatenate(([0], np.cumsum(np.linalg.norm(np.diff(x, axis=0), axis=1))))

    def gap(self, x, z):
        """Distance to the outline, negative inside."""
        q = np.array((abs(x), abs(z)))
        a = np.hypot(self.reach, .020)
        L = np.linalg.norm(a)
        s = np.hypot(q, .020)                                # rounds the outline where two arms meet amidships
        u = max(0, min(1, s @ a / L / L))
        arm = np.linalg.norm(s - a * u) - (.0530 - .0130 * u + .030 * max(0, .55 - u) ** 2)
        b = q - (self.waist - .045)
        box = np.linalg.norm(np.maximum(b, 0)) + min(max(b[0], b[1]), 0) - .045
        k = .075                                             # how generously arm and body run into each other
        h = max(0, k - abs(arm - box)) / k
        return min(arm, box) - h * h * k / 4

    def _radius(self, a):
        lo, hi = 0.0, .6
        for _ in range(34):
            m = (lo + hi) / 2
            lo, hi = (m, hi) if self.gap(m * math.cos(a), m * math.sin(a)) < 0 else (lo, m)
        return lo

    def ring(self, n):
        """Directions spread evenly along the outline, the four corners of symmetry among them."""
        at = np.interp(np.linspace(0, self.s[-1], n + 1)[:-1], self.s, self.t)
        return [(a, self._radius(a)) for a in at]

    def height(self, x, z, side):
        """Of the skin above (1) or below (-1) the edge line."""
        r = math.hypot(x, z)
        f = min(1, max(0, -self.gap(x, z) / self.edge))
        full = (.0300 + .0240 * math.exp(-(r / .150) ** 2)) if side > 0 else (.0290 + .0170 * math.exp(-(r / .170) ** 4))
        return MID + side * full * (1 - (1 - f) ** 2.2) ** (1 / 2.2)

    def point(self, x, z, side, out=0.0):
        p = Vector((x, self.height(x, z, side), z))
        return p + self.normal(x, z, side) * out if out else p

    def normal(self, x, z, side):
        e = .0015
        dx = (self.height(x + e, z, side) - self.height(x - e, z, side)) / 2 / e
        dz = (self.height(x, z + e, side) - self.height(x, z - e, side)) / 2 / e
        return (Vector((-dx, 1, -dz)) * side).normalized()


def shell(k, F, c):
    n, inner, m = (56, (.055, .092), 3) if d.LOW else (136, (.018, .036, .0560, .070, .084, .096), 8)
    ways = c.ring(n)                                        # circles about the crown first, then out to the edge
    for side in (1, -1):
        rows = []
        for a, r in ways:
            q = [*inner, *(inner[-1] + (r - inner[-1]) * (1 - (1 - i / m) ** 1.9) for i in range(1, m)), r]
            rows.append([(0, c.height(0, 0, side), 0)] + [(v * math.cos(a), c.height(v * math.cos(a), v * math.sin(a), side) if v < r else MID, v * math.sin(a)) for v in q])
        k.grid(rows, F.shell, close_u=True, flip=side < 0)
    if d.LOW:
        return
    rim = [(Vector((r * math.cos(a), 0, r * math.sin(a)))) for a, r in c.ring(180)]
    k.grid([[p * (1 + .0004 / p.length) + Vector((0, MID + h, 0)) for h in (-.0007, .0007)] for p in rim], F.seam, close_u=True, flip=True)


def on_shell(k, c, x, z, side, fore=NOSE, out=0.0):
    return k.at(c.point(x, z, side, out), c.normal(x, z, side), fore)


def fittings(k, F, c):
    """Receiver cover on the crown, cooling louvres, status lamp, navigation cameras, screws, printed caution."""
    r, n = .0560, 48
    top = lambda q, h: [c.point(q * r * math.cos(t), q * r * math.sin(t), 1, h) for t in (d.TAU * i / n for i in range(n))]
    k.grid([top(q, h) for q, h in ((1, -.0002), (1, .0010), (.975, .0016), (.70, .0016), (.40, .0016), (.12, .0016))], F.panel, close_v=True, flip=False)
    k.calls += 1
    k.face([k.bm.verts.new(k.point(p)) for p in top(.12, .0016)], F.panel, flip=True)
    ring = [*top(1.012, .0003), top(1.012, .0003)[0], top(1.012, .0003)[1]]
    k.tube(ring, .0005, F.seam, seg=5, caps=(False, False))
    k.disc((0, c.height(0, 0, 1) + .0018, 0), UP, .020, 'gnss', seg=32, up=NOSE)
    for s in (1, -1):
        for z in (.112, -.112):                              # shell screws beside the waist
            g.flush_screw(k, c.point(s * .080, z, -1), c.normal(s * .080, z, -1), .0022, F.seam, F.steel)
        for i in range(-3, 4):                               # cooling louvres over the edge of the waist
            z = i * .0085
            r = c._radius(math.atan2(z, c.waist))
            over = [c.point(s * (r - q), z, e, .0001) for e, q in ((1, .0200), (1, .0130), (1, .0075), (1, .0036), (1, .0012), (-1, .0012), (-1, .0036), (-1, .0075), (-1, .0130))]
            k.tube(over, .0013, F.black, seg=6)
        for x, z, r in ((.030, .1060, .0070), (.024, -.1080, .0055)):   # navigation cameras in raised collars
            p, q = c.point(s * x, z, 1), (c.normal(s * x, z, 1) + Vector((0, 0, math.copysign(.35, z)))).normalized()
            k.revolve([(r * 2.0, -.0050), (r * 1.55, .0016), (r * 1.40, .0026), (r * 1.05, .0026)], F.panel, p, q, seg=28)
            d.eye(k, p + q * .0024, q, r, F.anod)
    d.lamp(k, c.point(0, -.1080, 1), c.normal(0, -.1080, 1), (.0100, .0180, .0040), 'amber', F)
    with on_shell(k, c, 0, .0900, 1):
        k.slab((0, 0, 0), (.0230, .0018, .0080), F.black, r=.0038, top=.0005, rings=1)
        for i in range(4):
            k.disc((-.0072 + .0048 * i, .0010, 0), UP, .0012, 'lamp_green', seg=10)


def motor_seat(k, F, c, x, z, colour):
    """The moulded boss at an arm's end with its coloured position ring, screws from below."""
    low, top = c.height(x, z, 1) - .004, .1180
    k.revolve([(.0425, low - .004), (.0400, low + .003), (.0375, top - .0035), (.0360, top)], F.shell, (x, 0, z), seg=20 if d.LOW else 40)
    k.revolve([(.0388, top - .0062), (.0400, top - .0056), (.0400, top - .0030), (.0385, top - .0024)], d.mat('paint', colour), (x, 0, z), seg=20 if d.LOW else 40)
    k.revolve([(.0360, top), (.0300, top + .0004), (0, top + .0004)], F.anod, (x, 0, z), seg=20 if d.LOW else 40)
    if d.LOW:
        return
    for i in range(4):
        t = d.TAU * (i + .5) / 4
        p = (x + .0150 * math.cos(t), z + .0150 * math.sin(t))
        g.flush_screw(k, c.point(*p, -1), c.normal(*p, -1), .0019, F.seam, F.steel)
    out = Vector((x, 0, z)).normalized()
    e = out * c._radius(math.atan2(z, x))                    # position lamp in the arm's end
    d.lamp(k, (e.x - out.x * .001, MID, e.z - out.z * .001), out, (.0150, .0060, .0050), 'red' if colour == RED else 'white', F, fore=(-out.z, 0, out.x))


def undercarriage(k, F, c, colour_of):
    """Four faired legs into sleeves on two skid tubes, cross tubes under the parcel, rubber feet on the contact plane."""
    y, r = -.1725, .0078
    for s in (1, -1):
        k.tube([(s * .168, y, -.170), (s * .168, y, .170)], r, F.shell, seg=8 if d.LOW else 18)
        for e in (1, -1):
            x, z, colour = s * .150, e * .150, colour_of(s)
            a = c.point(x, z, -1, -.004)
            b = Vector((s * .168, y + .004, e * .150))
            L = b - a
            p = [a + L * q + Vector((s * .004 * math.sin(math.pi * q), 0, 0)) for q in (np.linspace(0, 1, 4) if d.LOW else np.linspace(0, 1, 13))]
            size = d.table([(0, .0205, .0175), (.10, .0165, .0140), (.45, .0140, .0118), (1, .0128, .0108)])
            n = len(p) - 1
            cut = [(0, .55, F.shell), (.55, .78, d.mat('paint', colour)), (.78, 1, F.shell)]
            with g.one_part(k):
                for lo, hi, m in cut:
                    q = sorted({lo, hi, *(i / n for i in range(n + 1) if lo < i / n < hi)})
                    rows = []
                    for u in q:
                        w, t = size(u)
                        m0 = a + L * u + Vector((s * .004 * math.sin(math.pi * u), 0, 0))
                        rows.append([m0 + Vector((w * math.cos(v), 0, t * math.sin(v))) for v in (d.TAU * i / (8 if d.LOW else 22) for i in range(8 if d.LOW else 22))])
                    k.grid(rows, m, close_v=True, flip=True)
            if not d.LOW:
                for u in (.55, .78):                         # edge of the reflective band
                    w, t = size(u)
                    m0 = a + L * u + Vector((s * .004 * math.sin(math.pi * u), 0, 0))
                    ring = [m0 + Vector((1.01 * w * math.cos(v), 0, 1.01 * t * math.sin(v))) for v in (d.TAU * i / 22 for i in range(24))]
                    k.tube(ring, .0005, F.seam, seg=5, caps=(False, False))
            # tee on the skid with its clamp screw, rubber foot
            k.revolve([(r, -.0200), (r * 1.36, -.0190), (r * 1.43, -.0160), (r * 1.43, .0160), (r * 1.36, .0190), (r, .0200)], F.shell if d.LOW else F.panel, (s * .168, y, z), NOSE, seg=10 if d.LOW else 24)
            if not d.LOW:
                d.screw(k, (s * (.168 + r * 1.41), y, z + e * .0100), (s, 0, 0), .0022, F.steel)
                rubber = .1840 + y
                k.revolve([(r, -.0100), (rubber * .97, -.0100), (rubber, -.0080), (rubber, .0080), (rubber * .97, .0100), (r, .0100)], F.rubber, (s * .168, y, e * .1100), NOSE, seg=24)
            else:
                rubber = .1840 + y
                k.revolve([(r, -.0100), (rubber, -.0080), (rubber, .0080), (r, .0100)], F.rubber, (s * .168, y, e * .1100), NOSE, seg=8)
            k.revolve([(r * 1.10, 0), (r * 1.10, .0050), (r * .80, .0072), (0, .0072)], F.rubber, (s * .168, y, e * .1660), (0, 0, e), seg=8 if d.LOW else 18)
    for z in (.082, -.082):
        k.tube([(-.168, y + .0070, z), (.168, y + .0070, z)], .0056, F.shell, seg=6 if d.LOW else 14, caps=(False, False))
        if not d.LOW:
            for s in (1, -1):
                k.revolve([(.0056, 0), (.0088, .0010), (.0088, .0130), (.0074, .0150), (.0056, .0150)], F.panel, (s * .1610, y + .0070, z), (-s, 0, 0), seg=18)


def parcel(k, F, c):
    """The case under the shell in two halves with ribs and a label, and the black strap cradle that carries it."""
    w, L, top, low = .200, .316, .0440, -.1590
    yellow = F.accent
    split = -.040
    if d.LOW:
        k.box((0, (top + low) / 2, 0), (w, top - low, L), yellow)
    else:
        k.slab((0, (low + split - .0008) / 2, 0), (w, split - .0008 - low, L), yellow, r=.0120, bottom=.0060, k=5, rings=2)
        k.slab((0, (top + split + .0008) / 2, 0), (w, top - split - .0008, L), yellow, r=.0120, top=.0060, k=5, rings=2)
        k.slab((0, split, 0), (w - .0024, .0020, L - .0024), F.black, r=.0110, k=5, rings=1, caps=(False, False))
        for z in (-.125, -.092, .092, .125):                 # stiffening ribs down both sides
            for s in (1, -1):
                with k.at((s * w / 2, (low + split) / 2, z), (s, 0, 0), UP):
                    k.slab((0, .0008, 0), (.0100, .0032, .086), yellow, r=.0048, top=.0014, rings=1)
        for s in (1, -1):
            for z in (-.060, .060):                          # latches over the joint
                with k.at((s * w / 2, split, z), (s, 0, 0), UP):
                    k.slab((0, .0016, 0), (.0260, .0044, .0300), F.black, r=.0034, top=.0012, rings=1)
                    k.slab((0, .0042, -.0030), (.0180, .0024, .0150), F.anod, r=.0026, top=.0008, rings=1)
        k.decal((w / 2 + .0002, -.004, 0), (.072, .027), 'caution', up=UP, right=(0, 0, -1))
        k.decal((-w / 2 - .0002, -.004, 0), (.072, .027), 'caution', up=UP, right=(0, 0, 1))
        k.decal((0, .004, L / 2 + .0002), (.066, .0248), 'plate', up=UP, right=(1, 0, 0))
        for z in (.085, -.085):                              # four hangers with quick pins into the shell
            for s in (1, -1):
                k.revolve([(.0085, .0360), (.0085, .0520)], F.anod, (s * .060, 0, z), UP, seg=18)
    t = .0026
    def cradle(half, wide, high):
        """A strap plate folded up both sides."""
        r = 0 if d.LOW else .006
        path = [(-half - t, high), (-half - t, low - t + r), (-half - t + r * .3, low - t + r * .3), (-half - t + r, low - t), (half + t - r, low - t), (half + t - r * .3, low - t + r * .3), (half + t, low - t + r), (half + t, high)]
        if d.LOW:
            path = [path[0], (-half - t, low - t), (half + t, low - t), path[-1]]
        inner = []
        for x, y in path:
            inner.append((max(-half + .0002, min(half - .0002, x)), max(low + .0002, y)))
        rows = [[(x, y, z) for x, y in p] for p, z in ((inner, -wide / 2), (path, -wide / 2 + (0 if d.LOW else .0006)), (path, wide / 2 - (0 if d.LOW else .0006)), (inner, wide / 2))]
        k.grid(rows, F.black, flip=True)
        for s in (1, -1):
            k.box((s * (half + t / 2), high + .0002, 0), (t, .0016, wide - .0012), F.black)
            for z in (-wide * .32, wide * .32):
                if d.LOW:
                    k.box((s * (half + t + .0015), high - .0130, z), (.0030, .0110, .0110), F.shell)
                else:
                    d.screw(k, (s * (half + t), high - .0130, z), (s, 0, 0), .0050, F.steel)
    cradle(w / 2, .150, -.1050)
    with k.at((0, 0, 0), UP, PORT):
        cradle(L / 2, .085, -.1050)


def quad(k):
    F = d.Finish('#f8faf9', '#eceff0', accent='#f8b030')
    R = S['rotors']
    reach = (abs(R[0][1][0]), abs(R[0][1][2]))
    c = Cross(reach)
    shell(k, F, c)
    if not d.LOW:
        fittings(k, F, c)
    else:
        for s in (1, -1):
            with on_shell(k, c, s * .1130, 0, 1, UP, .0006):
                k.plate(d.rounded(.052, .020, .004), .0010, F.black)
    colour_of = lambda s: RED if s > 0 else BLUE               # port red, starboard blue
    out = []
    for node, pivot, turn, clock, _, radius in R:
        hub, blades = d.Kit(node + '__hub'), d.Kit(node + '__blades')
        motor_seat(k, F, c, pivot[0], pivot[2], RED if pivot[0] > 0 else CYAN)
        d.outrunner(k, hub, pivot, .0215, .1184 - pivot[1], -.0060, F, poles=12, teeth=9, spokes=6)
        d.propeller(hub, blades, pivot, radius, turn, clock, F, kind='folding', stations=20, n=9, chord=.185)
        g.spinner(hub, pivot, .0125, .0257, .0030, F, clock, m=F.black, up=UP, fore=NOSE, cuff=(.004, .002))
        out.append((hub, blades))
    undercarriage(k, F, c, colour_of)
    parcel(k, F, c)
    return out


if __name__ == '__main__':
    a = sys.argv[sys.argv.index('--') + 1:]
    d.LOW = '--far' in a
    d.start()
    k = d.Kit('Airframe__body')
    turning = quad(k)
    solid = [k.object(), *(h.object() for h, _ in turning)]
    blades = [b.object() for _, b in turning]
    print('hidden faces dropped', [d.cull(o, 2) for o in solid] if not d.LOW else 'none')
    d.bake(solid, blades, distance=.11, samples=128)
    print('triangles', {n: t for n, t in ak.triangles().items() if '__' in n}, 'all', sum(ak.triangles().values()))
    d.export(a[0])
