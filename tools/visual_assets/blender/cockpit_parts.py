"""The shared cockpit module, modelled in metres round the NAV display (layout in ../cockpit_layout.py).

    blender -b -t 1 --factory-startup -P cockpit_parts.py -- OUT.glb [PICTURE_FOLDER]

Writes one GLB of parts named <group>__<hard|soft|glass>: core (panel, consoles, pedals), overhead (KP-2A only),
pedestal and deck (aircraft without that overhead and with a lower floor), and the two inceptors, each as a fixed base
and a moving part with its origin on its own pivot. Every face carries its place in the painted atlas (UV 0) and its
finish code (UV 1); the vertex colour is baked occlusion. ../cockpit_module.py paints, checks and installs them.
"""
import math, os, sys
from pathlib import Path
sys.path[:0] = [str(Path(__file__).resolve().parent), str(Path(__file__).resolve().parents[1])]
import bpy, bmesh
from mathutils import Vector as V
import aero_kit as ak
import cockpit_layout as L

R, U, T = V((0, 0, 1)), V(L.UP), V(L.TOWARD)
X, Y, Z = V((1, 0, 0)), V((0, 1, 0)), V((0, 0, 1))
FACE = (R, U, T)                                        # box axes on the panel: across, up, out
DECK = (R, X, Y)                                        # on a console top: across, forward, up

# finish: atlas swatch (or None for a painted face), shader code, its parameter, which mesh
FINISH = {
    'fascia': ('fascia', 26, 0, 'hard'), 'bezel': ('bezel', 37, 0, 'hard'), 'black': ('black', 37, 0, 'hard'),
    'metal': ('metal', 36, 0, 'hard'), 'chrome': ('chrome', 36, 0, 'hard'), 'red': ('red', 26, 4, 'hard'),
    'yellow': ('yellow', 26, 0, 'hard'), 'white': ('white', 26, 0, 'hard'), 'rubber': ('rubber', 37, 0, 'hard'),
    'lens': ('lens', 26, 2, 'hard'), 'led': ('led', 34, 0, 'hard'), 'brass': ('brass', 36, 0, 'hard'),
    'shell': (None, 26, 3, 'soft'), 'glare': (None, 37, 0, 'soft'), 'leather': (None, 37, 1, 'soft'),
    'glass': ('glass', 35, 0, 'glass'),
    'painted': (None, 26, 0, 'hard'), 'roof': (None, 26, 1, 'hard'), 'warn': (None, 32, 0, 'hard'),
    'caution': (None, 33, 0, 'hard'),
}


class Bench:
    """One group of parts. Every piece is built on its own, turned outward, given its finish and then added."""

    def __init__(self, name):
        self.name, self.data = name, {}

    def add(self, finish, build, out=None, uv=None, param=None, smooth=True):
        """build(part) draws the piece. A closed piece needs no `out`; an open one names a direction it faces."""
        piece = ak.Part('piece')
        build(piece)
        bm = piece.bm
        bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=2e-6)
        bmesh.ops.dissolve_degenerate(bm, edges=bm.edges, dist=2e-6)
        bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
        bm.normal_update()
        if out is not None and sum(f.normal.dot(ak.g2b(out)) * f.calc_area() for f in bm.faces) < 0:
            bmesh.ops.reverse_faces(bm, faces=bm.faces)
        swatch, code, value, mesh = FINISH[finish]
        value = value if param is None else param
        verts, faces = self.data.setdefault(mesh, ([], []))
        base = len(verts)
        bm.verts.index_update()
        verts += [v.co.copy() for v in bm.verts]
        for f in bm.faces:
            ring = []
            for l in f.loops:
                p = V((l.vert.co.x, l.vert.co.z, -l.vert.co.y))
                if uv is not None: at = uv(p)
                elif swatch: at = L.swatch(swatch)
                else: at = cloth(p, V((f.normal.x, f.normal.z, -f.normal.y)))
                ring.append((base + l.vert.index, at))
            faces.append((ring, code, value))
        bm.free()

    def objects(self, materials):
        made = []
        for mesh, (verts, faces) in self.data.items():
            bm = bmesh.new()
            uv0, uv1 = bm.loops.layers.uv.new('Atlas'), bm.loops.layers.uv.new('Finish')
            vs = [bm.verts.new(v) for v in verts]
            for ring, code, value in faces:
                f = bm.faces.new([vs[i] for i, _ in ring])
                f.smooth = True
                for l, (_, at) in zip(f.loops, ring):
                    l[uv0].uv = (at[0], 1 - at[1])                 # the exporter turns V over
                    l[uv1].uv = (-code, 1 - value)
            for e in bm.edges:
                if len(e.link_faces) == 2 and e.calc_face_angle(0) > math.radians(34): e.smooth = False
            me = bpy.data.meshes.new(f'{self.name}__{mesh}')
            bm.to_mesh(me); bm.free()
            me.materials.append(materials[mesh])
            made.append(ak.link(bpy.data.objects.new(me.name, me)))
        return made


def cloth(p, n):
    """Grain of the soft parts, 90 mm to a repeat, laid on the face's own main plane."""
    a = [abs(c) for c in n]
    k = a.index(max(a))
    q = ((p.z, p.y), (p.z, p.x), (p.x, p.y))[k]
    return (q[0] / .09, q[1] / .09)


def F(a, b, d=0.0):
    return V(L.face(a, b, d))


def on_face(region):
    a0, a1, b0, b1 = L.FACE[region]
    def uv(p):
        a, b = p.dot(U), p.z
        return L.atlas_uv(region, min(1, max(0, (b - b0) / (b1 - b0))), min(1, max(0, (a - a0) / (a1 - a0))))
    return uv


def loop(a0, a1, b0, b1, r, n=4, inset=0.0):
    """Rounded rectangle on the panel, as (a, b)."""
    a0, a1, b0, b1, r = a0 + inset, a1 - inset, b0 + inset, b1 - inset, max(r - inset, 1e-4)
    out = []
    for ca, cb, t0 in ((a1 - r, b1 - r, 0), (a1 - r, b0 + r, 90), (a0 + r, b0 + r, 180), (a0 + r, b1 - r, 270)):
        for k in range(n):
            t = math.radians(t0 + 90 * k / (n - 1))
            out.append((ca + r * math.sin(t), cb + r * math.cos(t)))
    return out


def slab(rows, at=F, cap=True):
    """Closed rows of (loop, depth) from the mounting plane to the front, the front closed."""
    def build(p):
        vs = p.grid([[at(a, b, d) for a, b in lp] for lp, d in rows], 'm', close_v=True)
        if cap: p.bm.faces.new(vs[-1])
    return build


def tilted(origin, across, up, out):
    return lambda a, b, d=0.0: origin + up * a + across * b + out * d


# ---------------------------------------------------------------- small hardware

def fastener(g, at, out, r=.0042):
    g.add('metal', lambda p: p.revolve([(r, 0), (r, .0007), (r * .8, .0011), (0, .0011)], 'm', at, out, 10), out=out)
    u = ak.frame(out)[0]; v = out.cross(u)
    s = (u + v * .6).normalized()
    g.add('black', lambda p: p.grid([[at + out * .0013 + s * x * r * .72 + out.cross(s) * y * r * .13 for y in (-1, 1)] for x in (-1, 1)], 'm'), out=out)


def knob(g, at, out, r, h, finish='black', param=None, seg=20, skirt=True, line=True, lean=None):
    """A turned knob: skirt, fluted grip, domed cap and an inlaid pointer."""
    u, v, w = ak.frame(out)
    if skirt:
        g.add('metal', lambda p: p.revolve([(r * 1.28, 0), (r * 1.28, h * .1), (r * 1.18, h * .16), (0, h * .16)], 'm', at, out, 20), out=out)
    def grip(p):
        rows = []
        for i in range(2 * seg):
            c, s = math.cos(math.pi * i / seg), math.sin(math.pi * i / seg)
            k = 1.0 if i % 2 else .925
            rows.append([at + (u * c + v * s) * (r * q) + w * z for q, z in ((k * 1.02, h * .16), (k * .96, h * .84), (.84, h), (0, h * 1.02))])
        p.grid(rows, 'm', close_u=True)
    g.add(finish, grip, out=out, param=param)
    if line:
        s = (lean or u).normalized()
        g.add('white', lambda p: p.box(at + w * h * 1.015 + s * r * .52, (r * .62, r * .13, h * .05), 'm', axes=(s, w.cross(s), w)))


def toggle(g, at, out, lean, guarded=False, on=True, param=None, legend=None):
    """A bat-handled toggle, 25 mm tall on the panel, thrown toward `lean`; guarded ones stand under a hinged red cover."""
    side = out.cross(lean).normalized()
    g.add('metal', lambda p: p.revolve([(.0072, 0), (.0072, .0016), (0, .0016)], 'm', at, out, 12), out=out)
    g.add('metal', lambda p: p.revolve([(.0058, .0016), (.0058, .0042), (.0050, .0046), (0, .0046)], 'm', at, out, 6), out=out)
    tip = (out + lean * (.42 if on else -.42)).normalized()
    root = at + out * .0040
    g.add('chrome', lambda p: p.revolve([(.0021, 0), (.0021, .006), (.0030, .012), (.0034, .0155), (.0028, .0178), (.0014, .0190), (0, .0193)],
                                        'm', root, tip, 10), out=out, param=param)
    if guarded:
        for s in (-1, 1):
            g.add('red', lambda p: p.box(at + side * s * .0088 + out * .0105, (.0013, .0270, .0195), 'm', axes=(side, lean, out)))
        g.add('red', lambda p: p.box(at + out * .0208, (.0189, .0270, .0013), 'm', axes=(side, lean, out)))
        g.add('red', lambda p: p.box(at + out * .0150 + lean * .0142, (.0189, .0013, .0130), 'm', axes=(side, lean, out)))
        g.add('metal', lambda p: p.tube([at + side * s * .0112 + out * .0030 - lean * .0150 for s in (-1, 1)], .0017, 'm', 6))


def cap(g, at, axes, size, uv, finish='painted', bevel=.0014):
    g.add(finish, lambda p: p.box(at, size, 'm', bevel, axes, 2), uv=uv)


# ---------------------------------------------------------------- instrument panel

def half(s):
    """Half width of the body `s` metres ahead of its face: the nose closes in on it."""
    return L.PANEL_HALF - .100 * max(0.0, s / L.DEPTH) ** 1.6


def panel(g):
    top, foot = L.PANEL_TOP - .002, L.PANEL_FOOT
    def body(p):
        rows = []
        for s in (0, .012, .04, .08, .12, .165, L.DEPTH):
            lift = max(0, s - .05) * .55
            rows.append([F(a, b, -s) for a, b in loop(foot + lift, top - .010 * (s / L.DEPTH), -half(s), half(s), .024, 4)])
        p.loft(rows, 'm')
    g.add('shell', body)

    # The padded brow: one wrapped roll over the guidance unit, sloping away to the windscreen, falling off at its ends.
    nose, r = L.HOOD, .0072
    prof = [(top + .0005, -.004), (top + .0005, nose - .012)]
    prof += [(top + .0005 + r + r * math.sin(t), nose - .012 + 1.5 * r * math.cos(t)) for t in (math.radians(x) for x in range(-80, 91, 24))]
    prof += [(top + .0150, .008), (top + .0148, -.020), (top + .0120, -.070), (top + .0060, -.130), (top - .0020, -.185), (top - .0100, -L.DEPTH - .006)]
    prof += [(top - .0170, -L.DEPTH - .004), (top - .0170, -.190)]
    def brow(p):
        rows = []
        for k in range(25):
            t = -math.cos(math.pi * k / 24)
            t = .55 * t + .45 * (-1 + k / 12)
            drop = .010 * abs(t) ** 6
            rows.append([F(a - (drop if a > top + .002 else 0), t * (half(max(0, -d)) + .002), d - (.012 * abs(t) ** 8 if d > .005 else 0)) for a, d in prof])
        p.loft(rows, 'm')
    g.add('glare', brow)
    seam = [F(top + .0149 - .010 * abs(t) ** 6, t * (L.PANEL_HALF - .001), -.006) for t in [-1 + k / 14 for k in range(29)]]
    g.add('leather', lambda p: p.tube(seam, .0014, 'm', 5))
    g.add('led', lambda p: p.box(F(top - .0010, 0, nose - .017), (.86, .0022, .0050), 'm', axes=FACE))


def demister(g):
    """Two windscreen outlets sunk in the top of the brow, and the service cover on the panel's back."""
    slope = math.atan2(.0080, .055)
    for s in (-1, 1):
        o = F(L.PANEL_TOP + .0002, s * .1450, -.158)
        fwd = (F(0, 0, -1) - F(0, 0, 0)).normalized() * math.cos(slope) - U * math.sin(slope)
        out = Z.cross(fwd).normalized()
        if out.y < 0: out = -out
        P = tilted(o, Z, fwd, out)
        lp = lambda i: loop(-.0190, .0190, -.1050, .1050, .008, 3, i)
        g.add('black', slab([(lp(0), -.004), (lp(0), .0032), (lp(.0012), .0042), (lp(.0040), .0042), (lp(.0045), .0006)], P), out=out)
        for k in (-1, 0, 1):
            g.add('fascia', lambda p: p.box(P(k * .0085, 0, .0024), (.2000, .0050, .0014), 'm', axes=(Z, (fwd + out * .5).normalized(), (out - fwd * .5).normalized())))
    back = F(-.0200, 0, -L.DEPTH)
    P = tilted(back, Z, U, -T)
    lp = lambda i: loop(-.1100, .1300, -.3400, .3400, .016, 4, i)
    g.add('fascia', slab([(lp(0), -.001), (lp(0), .0016), (lp(.0010), .0024)], P), out=-T)
    for b in (-.325, -.11, .11, .325):
        for a in (-.095, .115): fastener(g, P(a, b, .0024), -T, .0045)


def plate(g, a0, a1, b0, b1, region=None, screws=True, r=.004):
    e = .0011
    lp = lambda i: loop(a0, a1, b0, b1, r, 3, i)
    rows = [(lp(0), -.0004), (lp(0), L.PLATE - e), (lp(e), L.PLATE)]
    g.add('painted' if region else 'fascia', slab(rows), out=T, uv=on_face(region) if region else None)
    if screws:
        m = .0075
        for a in (a0 + m, a1 - m):
            for b in (b0 + m, b1 - m): fastener(g, F(a, b, L.PLATE), T)


def bezel(g, a, b, hb, ha, side, chin, crown, r=.007, front=None, drop=None):
    """A display's surround: a stepped, rounded frame with its glass set behind the front."""
    front, drop = front or L.BEZEL, drop or L.GLASS_DROP
    glass = front - drop
    out = lambda i: loop(a - ha - chin, a + ha + crown, b - hb - side, b + hb + side, r, 4, i)
    inn = lambda o: loop(a - ha - o, a + ha + o, b - hb - o, b + hb + o, .003 + o, 4)
    rows = [(out(0), -.0004), (out(0), front - .0030), (out(.0009), front - .0009), (out(.0030), front),
            (inn(.0034), front), (inn(.0022), front - .0008), (inn(0), glass - .0002)]
    g.add('bezel', slab(rows, cap=False), out=T)
    g.add('glass', slab([(inn(.0004), glass)]), out=T)
    return glass


def displays(g):
    w, h = L.SCREEN
    lo, hi = L.ROW_DISPLAY
    for name, b in L.SCREEN_B.items():
        bezel(g, 0, b, w / 2, h / 2, L.DISPLAY_HALF - w / 2, -lo - h / 2, hi - h / 2)
        for off in L.SOFT_KEYS:
            a = -.0835 * L.M
            cap(g, F(a, b + off, L.BEZEL + .0009), FACE, (.0300, .0150, .0046), on_face('keys_' + name))
        for b2 in (b - L.DISPLAY_HALF + .0072, b + L.DISPLAY_HALF - .0072):
            for a in (lo + .0075, hi - .0052): fastener(g, F(a, b2, L.BEZEL), T, .0030)


def guidance(g):
    a0, a1 = L.ROW_GUIDE
    plate(g, a0, a1, -L.GUIDE_HALF, L.GUIDE_HALF, 'guide')
    for name in ('ap', 'hover', 'alt', 'hdg'):
        a, b, w, h = (v * L.M for v in L.KEY[name])
        g.add('black', slab([(loop(a - h / 2 - .0012, a + h / 2 + .0012, b - w / 2 - .0012, b + w / 2 + .0012, .003, 3), L.PLATE - .0002),
                             (loop(a - h / 2 - .0008, a + h / 2 + .0008, b - w / 2 - .0008, b + w / 2 + .0008, .003, 3), L.PLATE + .0016)]), out=T)
        cap(g, F(a, b, L.PLATE + .0030), FACE, (w - .0024, h - .0024, .0052), on_face('guide'))
    win, kn = L.SELECTOR_WINDOW, L.SELECTOR_KNOB
    for _, b in L.SELECTORS:
        bezel(g, win['a'], b, *win['half'], .0022, .0022, .0022, .0022, L.PLATE + .0026, .0014)
        knob(g, F(kn['a'], b, L.PLATE), T, kn['radius'], .0150, 'metal', skirt=False, lean=U)
        g.add('black', lambda p: p.revolve([(kn['radius'] * 1.22, 0), (kn['radius'] * 1.22, .0008), (0, .0008)], 'm', F(kn['a'], b, L.PLATE), T, 20), out=T)
    # Either side of it: a plain unit with a round air outlet.
    for s in (-1, 1):
        b0, b1 = sorted((s * (L.GUIDE_HALF + L.GAP), s * L.COLUMN[1]))
        plate(g, a0, a1, b0, b1)
        vent(g, F((a0 + a1) / 2, s * L.VENTS, L.PLATE), T)


def vent(g, at, out):
    g.add('black', lambda p: p.revolve([(.0212, 0), (.0212, .0030), (.0200, .0052), (.0178, .0058), (.0164, .0040), (.0160, .0004)], 'm', at, out, 24), out=out)
    turn = (out + U * -.22 + R * .10).normalized()              # the ball is turned a little toward the pilot
    g.add('fascia', lambda p: p.revolve([(.0160, .0004), (.0152, .0052), (.0128, .0094), (.0112, .0106), (.0104, .0100), (.0100, .0060)], 'm', at, turn, 20), out=out)
    g.add('black', lambda p: p.revolve([(.0100, .0062), (0, .0062)], 'm', at, turn, 16), out=out)
    u, v, w = ak.frame(turn)
    for k in (-1, 0, 1):
        g.add('black', lambda p: p.box(at + turn * .0084 + v * k * .0052, (.0190 if k == 0 else .0160, .0012, .0042), 'm', axes=(u, v, w)))


def columns(g):
    a0, a1 = L.ROW_DISPLAY
    c0, c1 = L.COLUMN
    plate(g, a0, a1, -c1, -c0, 'lamps')
    plate(g, a0, a1, c0, c1, 'clock')
    w, h = L.WARNING['size']
    for a, finish in zip(L.WARNING['a'], ('warn', 'caution')):
        b = L.WARNING['b']
        lp = lambda o: loop(a - h / 2 - o, a + h / 2 + o, b - w / 2 - o, b + w / 2 + o, .0045 + o, 4)
        g.add('black', slab([(lp(.0040), L.PLATE - .0002), (lp(.0040), L.PLATE + .0042), (lp(.0030), L.PLATE + .0052),
                             (lp(.0008), L.PLATE + .0052), (lp(.0006), L.PLATE + .0020)], cap=False), out=T)
        g.add(finish, slab([(lp(0), L.PLATE + .0010), (lp(0), L.PLATE + .0060), (lp(-.0016), L.PLATE + .0074)]), out=T, uv=on_face('lamps'))
    for name, side in (('dim', -1), ('panel', 1)):
        a, b = L.KEY[name][0] * L.M, L.KEY[name][1] * L.M
        knob(g, F(a, b, L.PLATE), T, .0105, .0135, lean=U, line=False)
    c = L.CLOCK
    bezel(g, c['a'], c['b'], *c['half'], .0050, .0050, .0050, .0060, L.PLATE + .0050, .0036)


def lower(g):
    a0, a1 = L.ROW_LOW
    plate(g, a0, a1, -L.COLUMN[1], L.LOW_SPLIT - L.GAP, 'low')
    plate(g, a0, a1, L.LOW_SPLIT, L.COLUMN[1])
    s = L.STANDBY
    bezel(g, s['a'], s['b'], *s['half'], .0095, .0095, .0095, .008)
    m = L.MISSION
    bezel(g, m['a'], m['b'], *m['half'], .0130, .0110, .0110, .007)
    for k in (-1, 1):                                            # carrying handles of the unit, as on a rack-mounted display
        b = m['b'] + k * (m['half'][0] + .0260)
        if b < L.COLUMN[1] - .014 and b > L.LOW_SPLIT + .014:
            g.add('metal', lambda p: p.tube(ak.spline([F(m['a'] - .034, b, L.PLATE - .001), F(m['a'] - .033, b, .013), F(m['a'] - .024, b, .0185),
                                                       F(m['a'] + .024, b, .0185), F(m['a'] + .033, b, .013), F(m['a'] + .034, b, L.PLATE - .001)], 3), .0026, 'm', 8))
    for a, b, _, guarded in L.SWITCHES: toggle(g, F(a, b, L.PLATE), T, -U if not guarded else U, guarded, on=not guarded)
    a, b, w, h = (v * L.M for v in L.KEY['test'])
    g.add('metal', lambda p: p.revolve([(.0125, 0), (.0125, .0034), (.0112, .0046), (.0098, .0046), (.0098, .0020)], 'm', F(a, b, L.PLATE), T, 24), out=T)
    g.add('black', lambda p: p.revolve([(.0094, .0010), (.0094, .0072), (.0084, .0082), (0, .0078)], 'm', F(a, b, L.PLATE), T, 24), out=T)


def compass(g):
    """The standby compass on a post at the right of the brow, clear of the view ahead."""
    at = F(L.PANEL_TOP + .0145, .2500, -.045)
    aft = V((-1, .10, -.18)).normalized()                       # turned to the pilot's eye
    side = Y.cross(aft).normalized(); up = aft.cross(side).normalized()
    if side.z < 0: side = -side
    g.add('black', lambda p: p.box(at + Y * .003, (.044, .034, .010), 'm', .0025, (side, X, Y), 1))
    c = at + Y * .034
    g.add('black', lambda p: p.box(at + Y * .011, (.016, .012, .012), 'm', .001, (side, X, Y), 1))
    P = tilted(c, side, up, aft)
    lp = lambda hw, hh, r: loop(-hh, hh, -hw, hw, r, 4)
    def body(p):
        vs = p.grid([[P(a, b, d) for a, b in ring] for ring, d in (
            (lp(.012, .010, .008), -.024), (lp(.022, .019, .010), -.019), (lp(.026, .0215, .011), -.006), (lp(.026, .0215, .011), .013),
            (lp(.0245, .0200, .010), .0160), (lp(.0205, .0110, .004), .0160), (lp(.0200, .0105, .004), .0070))], 'm', close_v=True)
        p.bm.faces.new(vs[0]); p.bm.faces.new(vs[-1])
    g.add('black', body)
    def card(p):
        return L.atlas_uv('compass', .5 + (p - c).dot(side) / .0410, .5 + (p - c).dot(up) / .0220)
    g.add('painted', lambda p: p.grid([[P(a, .0204 * t, .0125 - .004 * t * t) for a in (-.0108, .0108)] for t in (-1, -.5, 0, .5, 1)], 'm'), out=aft, uv=card)
    for s in (-1, 1): fastener(g, P(-.0155, s * .017, .0160), aft, .0021)


# ---------------------------------------------------------------- side consoles

def console_section(x):
    """(y, z) round one console, z positive; nothing outboard of CONSOLE_FIXED but its own wall."""
    top, zi, zo, foot = L.CONSOLE_TOP, *L.CONSOLE_Z, L.CONSOLE_FOOT
    r = .016
    ring = [(foot, zi + .026), (-.62, zi + .018), (-.52, zi + .006), (top - r, zi)]
    ring += [(top - r + r * math.sin(t), zi + r - r * math.cos(t)) for t in (math.radians(d) for d in (30, 60, 90))]
    ring += [(top, .3580), (top, .5130), (top, L.CONSOLE_FIXED), (top, zo - .012), (top - .012, zo), (-.45, zo), (-.52, zo), (-.60, zo), (foot, zo)]
    return ring


def consoles(g):
    x0, x1 = L.CONSOLE_X
    for s in (-1, 1):
        def shell(p):
            rows = []
            for k, x in enumerate((x0, x0 + .006, x0 + .018, -.72, -.62, -.52, -.42, -.32, -.24, x1)):
                e = (.012, .004, 0)[k] if k < 3 else 0
                rows.append([V((x, y - (e if y > L.CONSOLE_TOP - .02 else 0), s * (z + (e if z < .37 else 0)))) for y, z in console_section(x)])
            p.loft(rows, 'm')
        g.add('shell', shell)
        top = L.CONSOLE_TOP
        for z in L.RAIL_Z:                                       # Dzus rails with their fastener strip
            g.add('metal', lambda p: p.box((-.4310, top + .0014, s * z), (.4240, .0032, .0096), 'm', .0008, seg=1))
        units = dict(L.UNITS[s])
        ends = max(v[1] for v in units.values())
        units['blank'] = (ends + .002, L.CONSOLE_X[1] - .012)
        for name, (a, b) in units.items():
            z0, z1 = L.UNIT_Z
            e = .0009
            P = lambda x, z, d=0.0: V((x, top + d, s * z))
            lp = lambda i: loop(a, b, z0, z1, .003, 3, i)
            g.add('painted' if name != 'blank' else 'fascia', slab([(lp(0), .0002), (lp(0), L.UNIT_TOP - e), (lp(e), L.UNIT_TOP)], P), out=Y,
                  uv=None if name == 'blank' else (lambda p, n=name: L.unit_uv(n, s, p.x, p.z)))
            for x in ((a + .010, b - .010) if b - a > .04 else ((a + b) / 2,)):
                for z in L.RAIL_Z: fastener(g, V((x, top + .0030, s * z)), Y, .0036)
        # Armrest: a leather pad with piping on a low plinth.
        r = L.ARMREST
        cx, cz = sum(r['x']) / 2, s * sum(r['z']) / 2
        lx, lz = r['x'][1] - r['x'][0], r['z'][1] - r['z'][0]
        g.add('shell', lambda p: p.box((cx, top + .005, cz), (lx - .022, .014, lz - .022), 'm', .002, seg=1))
        def pad(p):
            P = lambda x, z, d: V((cx + x, top + d, cz + z))
            rows = []
            for inset, d in ((.006, .0100), (.0010, .0135), (0, .0180), (.0015, .0245), (.0070, .0300), (.018, .0328), (.036, .0338)):
                rows.append([P(a, b, d + .0030 * (a / lx)) for a, b in loop(-lx / 2, lx / 2, -lz / 2, lz / 2, .034, 6, inset)])
            vs = p.grid(rows, 'm', close_v=True)
            p.bm.faces.new(vs[-1]); p.bm.faces.new(vs[0])
        g.add('leather', pad)
        pipe = [V((cx + a, top + .0190, cz + b)) for a, b in loop(-lx / 2, lx / 2, -lz / 2, lz / 2, .034, 6, -.0006)]
        g.add('glare', lambda p: p.tube(pipe + pipe[:1], .0014, 'm', 5, cap=False))
    right(g)
    left(g)


def right(g):
    top = L.CONSOLE_TOP + L.UNIT_TOP
    uv = lambda p: L.unit_uv('radio', 1, p.x, p.z)
    a, b = L.UNITS[1]['radio']
    for i in range(4):                                          # keypad
        for j in range(3):
            cap(g, V((a + .0170 + .0190 * i, top + .0016, .4000 + .0215 * j)), DECK, (.0170, .0145, .0050), uv)
    # cursor pad and its two selector knobs ahead of the keypad
    P = lambda x, z, d=0.0: V((x, top + d, z))
    lp = lambda o: loop(b - .0600 - o, b - .0180 + o, .3860 - o, .4410 + o, .005 + o, 4)
    g.add('black', slab([(lp(.0025), 0), (lp(.0025), .0024), (lp(.0008), .0032), (lp(0), .0016)], P), out=Y)
    for x in (b - .0260, b - .0530): knob(g, V((x, top, .4720)), Y, .0088, .0125, lean=X)


def left(g):
    top = L.CONSOLE_TOP + L.UNIT_TOP
    a, b = L.UNITS[-1]['brake']
    at = V((b - .034, top, -.4700))                              # parking brake: a T-handle in its socket
    g.add('metal', lambda p: p.revolve([(.0130, 0), (.0130, .003), (.0085, .0048), (.0085, .0060), (0, .0060)], 'm', at, Y, 20), out=Y)
    g.add('chrome', lambda p: p.revolve([(.0042, .005), (.0042, .030), (0, .030)], 'm', at, Y, 12), out=Y)
    g.add('black', lambda p: p.box(at + Y * .035, (.056, .015, .014), 'm', .0055, DECK, 3))
    toggle(g, V((a + .030, top, -.3990)), Y, X, on=True)
    toggle(g, V((a + .030, top, -.4490)), Y, X, guarded=True, on=False)


# ---------------------------------------------------------------- pedals, overhead, pedestal, deck

def pedals(g, mount):
    hx, hy = L.PEDAL_HINGE
    t = math.radians(30)
    up, out = V((math.sin(t), math.cos(t), 0)), V((-math.cos(t), math.sin(t), 0))
    for s in (-1, 1):
        z = s * L.PEDAL_Z
        H = V((hx, hy, z))
        # floor rail with adjuster, carriage and cheeks: only where the floor lies below (the KP-2A has its own raised deck)
        for dz in (-.031, .031):
            mount.add('metal', lambda p: p.box((hx + .012, -.7010, z + dz), (.190, .012, .009), 'm', .0015, seg=1))
        mount.add('metal', lambda p: p.tube([(hx - .078, -.6985, z), (hx + .100, -.6985, z)], .0045, 'm', 8))
        mount.add('black', lambda p: p.box((hx + .010, -.6890, z), (.066, .018, .078), 'm', .003, seg=1))
        for dz in (-.0300, .0300):
            arm = [V((hx - .018, -.684, z + dz)), V((hx + .040, -.684, z + dz)), H + up * .020 + V((.014, 0, dz)), H - up * .012 + V((-.002, 0, dz))]
            def cheek(p):
                rows = [[q + Z * o for q in arm] for o in (-.0032, .0032)]
                p.loft(rows, 'm')
            mount.add('fascia', cheek)
        g.add('chrome', lambda p: p.tube([H - Z * .0480, H + Z * .0480], .0062, 'm', 12))
        P = tilted(H + up * .0750, Z, up, out)                  # pad centre: 100 x 150 mm
        lp = lambda a0, a1, i: loop(a0, a1, -.050, .050, .010, 4, i)
        tread = lambda p: L.atlas_uv('tread', .5 + (p.z - z) / .104, .5 + (p - H - up * .075).dot(up) / .154)
        for a0, a1 in ((-.0750, .0120), (.0145, .0750)):         # fixed lower pad, hinged toe brake above it
            g.add('rubber', slab([(lp(a0, a1, .001), -.0070), (lp(a0, a1, 0), -.0050), (lp(a0, a1, 0), -.0014), (lp(a0, a1, .0016), 0)], P), uv=tread, out=out)
            g.add('fascia', lambda p: p.box(P((a0 + a1) / 2, 0, -.0085), (.092, a1 - a0 - .010, .0032), 'm', .0008, (Z, up, out), 1))
        g.add('chrome', lambda p: p.tube([P(.0132, -.052, -.0072), P(.0132, .052, -.0072)], .0036, 'm', 8))
        for dz in (-.028, .028):                                  # spine to the carriage and the toe-brake cylinder
            g.add('metal', lambda p: p.tube([P(-.070, dz, -.0105), P(.010, dz, -.0120)], .0042, 'm', 8))
        g.add('metal', lambda p: p.tube([P(.044, 0, -.0110), P(.012, 0, -.0300), P(-.020, 0, -.0370)], [.0032, .0032, .0062], 'm', 8))
        g.add('black', lambda p: p.tube([P(-.020, 0, -.0370), P(-.074, 0, -.0400)], .0078, 'm', 10))


def overhead(g):
    o = L.OVERHEAD
    O = V(o['at'])
    down, fwd = -Y, X
    P = lambda x, z, d=0.0: O + X * x + Z * z + down * d
    (x0, x1), hz = o['x'], o['z']
    lp = lambda i, r=.016: loop(x0, x1, -hz, hz, r, 4, i)
    top = -o['roof']
    g.add('shell', slab([(lp(.020), top), (lp(.004), top + .010), (lp(0), top + .030), (lp(0), -.0060), (lp(.0030), -.0014), (lp(.0070), -.0004)], P), out=down)
    g.add('roof', slab([(lp(.0080, .010), -.0006), (lp(.0080, .010), .0012), (lp(.0092, .010), .0022)], P), out=down, uv=lambda p: L.overhead_uv(p.x - O.x, p.z))
    face = .0022
    m = L.M
    for k, (_, _, z) in enumerate(L.OVERHEAD_LEVERS):
        toggle(g, P(0, z * m, face), down, -X, param=k + 1, on=k != 2 and k != 3)
    for k, (_, _, z) in enumerate(L.OVERHEAD_KNOBS):
        knob(g, P(0, z * m, face), down, .0092, .0125, param=6 + k, finish='metal', lean=X, line=False)
        g.add('white', lambda p: p.box(P(.0050, z * m, face + .0128), (.0060, .0014, .0006), 'm', axes=(X, Z, down)))
    for _, z in L.OVERHEAD_GUARDED: toggle(g, P(L.OVERHEAD_ROW * m, z * m, face), down, X, guarded=True)
    uv = lambda p: L.overhead_uv(p.x - O.x, p.z)
    for k in range(4): cap(g, P(.126 * m, L.ANNUNCIATOR[k] * m, face + .0018), (Z, X, down), (.040, .018, .0046), uv, 'roof')
    cap(g, P(.126 * m, .150 * m, face + .0030), (Z, X, down), (.040, .026, .0070), uv, 'roof', .002)
    parachute(g, P(.060 * m, 0, face), down, Z, X)
    for s in (-1, 1):
        g.add('black', lambda p: p.revolve([(.0130, 0), (.0130, .0030), (.0110, .0042), (.0100, .0020)], 'm', P(-.022 * m, s * .035 * m, face), down, 18), out=down)
        g.add('lens', lambda p: p.revolve([(.0104, .0018), (.0080, .0042), (.0042, .0056), (0, .0060)], 'm', P(-.022 * m, s * .035 * m, face), down, 16), out=down)


def parachute(g, at, out, across, along):
    """The ballistic parachute's T-handle: red grip in a yellow socket, held by a pin with a flag."""
    g.add('yellow', lambda p: p.revolve([(.0330, 0), (.0330, .0050), (.0312, .0068), (.0268, .0068), (.0250, .0040)], 'm', at, out, 28), out=out)
    g.add('black', lambda p: p.revolve([(.0252, .0042), (.0070, .0030), (0, .0030)], 'm', at, out, 28), out=out)
    g.add('red', lambda p: p.revolve([(.0054, .002), (.0054, .024), (0, .024)], 'm', at, out, 12), out=out)
    g.add('red', lambda p: p.box(at + out * .0300, (.0660, .0190, .0170), 'm', .0070, (across, along, out), 3))
    pin = at + out * .0150
    g.add('chrome', lambda p: p.tube([pin - along * .0190, pin + along * .0190], .0016, 'm', 6))
    g.add('chrome', lambda p: p.tube([pin + along * .0190 + (across * math.cos(t) * .5 + along * (1 + math.sin(t))) * .0066 for t in (2 * math.pi * k / 10 - math.pi / 2 for k in range(11))], .0010, 'm', 5, cap=False))


def pedestal(g):
    """Under the panel's centre, between the feet: a trunk down to the floor whose sloped head carries the parachute handle."""
    (tx, ty), (hx, hy) = L.CHUTE['head']
    w = L.CHUTE['half']
    prof = [(.0200, -.268), (tx + .012, -.272), (tx, ty), (hx, hy), (hx - .003, hy - .012), (hx + .004, hy - .050), (-.0880, -.560), (-.0820, L.CONSOLE_FOOT), (.0200, L.CONSOLE_FOOT)]
    c = V((-.040, -.46, 0))
    def trunk(p):
        rows = []
        for z, k in ((-w, .985), (-w + .004, .997), (-w + .010, 1), (w - .010, 1), (w - .004, .997), (w, .985)):
            rows.append([V((c.x + (x - c.x) * k, y if y < -.65 else c.y + (y - c.y) * k, z)) for x, y in prof])
        p.loft(rows, 'm')
    g.add('shell', trunk)
    A, B = V((tx, ty, 0)), V((hx, hy, 0))
    up = (A - B).normalized(); out = V((-up.y, up.x, 0))
    span = (A - B).length
    P = tilted((A + B) / 2, Z, up, out)
    lp = lambda i: loop(-span / 2 + .004, span / 2 - .004, -w + .010, w - .010, .004, 3, i)
    uv = lambda p: L.atlas_uv('chute', .5 + p.z / (2 * w - .020), .5 + (p - (A + B) / 2).dot(up) / (span - .008))
    g.add('painted', slab([(lp(0), -.0004), (lp(0), .0020), (lp(.0010), .0030)], P), out=out, uv=uv)
    parachute(g, P(-.007, 0, .0030), out, Z, -up)
    for s in (-1, 1):
        for a in (-1, 1): fastener(g, P(a * (span / 2 - .012), s * (w - .018), .0030), out, .0034)


def deck(g):
    """Raised heel deck for a floor lower than the one the pedals were set on: treadplate top, kick face, side cheeks."""
    y, foot = -.7080, -.7600
    prof = [(-.560, foot), (-.552, y - .014), (-.540, y - .002), (-.525, y), (-.120, y), (-.120, foot)]
    g.add('shell', lambda p: p.loft([[V((x, h, z)) for x, h in prof] for z in (-.3440, .3440)], 'm'))
    tread = lambda p: L.atlas_uv('tread', ((p.z / .10) % 1) * .98 + .01, ((p.x / .10) % 1) * .98 + .01)
    for s in (-1, 1):
        g.add('rubber', lambda p: p.box((-.420, y + .0012, s * L.PEDAL_Z), (.160, .0040, .170), 'm', .0012, seg=1))
        for x in (-.490, -.350):
            for dz in (-.074, .074): fastener(g, V((x, y + .0032, s * L.PEDAL_Z + dz)), Y, .0036)


# ---------------------------------------------------------------- inceptors: the page draws and moves these

def boot(g, r0, r1, y0, y1, folds=5):
    prof = []
    for k in range(folds):
        t = k / folds
        r, y = r0 + (r1 - r0) * t, y0 + (y1 - y0) * t
        prof += [(r, y), (r * .90 + r1 * .02, y + (y1 - y0) / folds * .62)]
    prof += [(r1, y1), (0, y1)]
    g.add('rubber', lambda p: p.revolve(prof, 'm', (0, 0, 0), Y, 24), out=Y)


def stick(base, lever):
    """Side-stick, pivot at the origin: gimbal housing and gaiter below; above it a right-hand grip 125 mm tall with
    a palm shelf, index trigger, four-way hat and the red autopilot disconnect under the thumb."""
    y0 = -.0125
    lp = lambda i: loop(-.0560, .0560, -.0470, .0470, .012, 5, i)
    P = lambda a, b, d=0.0: V((a, y0 + d, b))
    base.add('fascia', slab([(lp(0), -.0040), (lp(0), .0052), (lp(.0016), .0070)], P), out=Y)
    for a in (-1, 1):
        for b in (-1, 1): fastener(base, P(a * .0460, b * .0370, .0070), Y, .0036)
    base.add('metal', lambda p: p.revolve([(.0400, 0), (.0400, .0045), (.0385, .0060), (.0340, .0060)], 'm', P(0, 0, .0068), Y, 32), out=Y)
    boot(base, .0350, .0190, -.0010, .0130, 3)
    lever.add('metal', lambda p: p.revolve([(.0135, .0060), (.0135, .0125), (.0185, .0140), (.0185, .0175), (0, .0175)], 'm', (0, 0, 0), Y, 20), out=Y)
    # The grip: sections up a neck leaning 12 degrees forward; wider fore and aft than across, waisted at the middle finger.
    lean = math.radians(12)
    axis = V((math.sin(lean), math.cos(lean), 0)); fore = V((math.cos(lean), -math.sin(lean), 0))
    root = V((-.0050, .0150, 0))
    # height, half fore-aft, half across, forward offset, sideways offset
    secs = ((0, .0190, .0180, 0, 0), (.006, .0215, .0205, 0, 0), (.020, .0205, .0190, .0005, 0), (.036, .0190, .0172, .0015, 0), (.052, .0186, .0166, .0020, 0),
            (.068, .0196, .0172, .0010, 0), (.084, .0222, .0192, .0005, -.001), (.098, .0243, .0211, .0015, -.002), (.106, .0246, .0216, .0022, -.0026),
            (.113, .0232, .0209, .0025, -.003), (.1185, .0200, .0184, .0025, -.003), (.1225, .0145, .0137, .0025, -.003), (.1240, .0070, .0066, .0025, -.003))
    def at(h, f, z): return root + axis * h + fore * f + Z * z
    def grip(p):
        rows = []
        for h, a, b, f, z in secs:
            ring = []
            for k in range(24):
                t = 2 * math.pi * k / 24
                c, s = math.cos(t), math.sin(t)
                q = 1 / (abs(c) ** 2.5 + abs(s) ** 2.5) ** (1 / 2.5)
                finger = .0011 * math.cos(h / .0165 * 2 * math.pi) * max(0, c) ** 2 if .014 < h < .080 else 0
                ring.append(at(h, f + (a + finger) * q * c, z + b * q * s))
            rows.append(ring)
        vs = p.grid(rows, 'm', close_v=True)
        p.bm.faces.new(vs[0]); p.bm.faces.new(vs[-1])
    lever.add('black', grip)
    def palm(p):                                                 # shelf under the heel of a right hand
        rows = []
        for t in (-1, -.8, -.4, 0, .4, .8, 1):
            w = math.sqrt(max(.03, 1 - t * t))
            rows.append([at(.0085 + .0052 * v, u * .0290 * w - .0060 + .0040 * t, .0060 + .0330 * t) for u, v in ((-1, 0), (-.8, .8), (0, 1), (.8, .8), (1, 0), (.8, -.7), (0, -.9), (-.8, -.7))])
        p.loft(rows, 'm')
    lever.add('bezel', palm)
    def trigger(p):
        rows = []
        for h in (.0700, .0745, .0810, .0880, .0925):
            bend = .0060 * math.cos((h - .0812) / .0130 * 1.35)
            rows.append([at(h, .0215 + bend * u, v) for u, v in ((0, -.0065), (.75, -.0062), (1, -.003), (1, .003), (.75, .0062), (0, .0065))])
        p.loft(rows, 'm')
    lever.add('metal', trigger)
    face = (axis * .82 - fore * .57).normalized()                 # the head's switch face, turned to the pilot
    head = at(.1130, -.0110, -.0030)
    side = Z
    lever.add('black', lambda p: p.revolve([(.0120, -.004), (.0112, .0030), (.0088, .0038), (0, .0038)], 'm', head, face, 18), out=face)
    along = side.cross(face).normalized()
    if along.y < 0: along = -along
    hat = head + face * .0036
    lever.add('metal', lambda p: p.revolve([(.0028, 0), (.0028, .0036), (0, .0036)], 'm', hat, face, 10), out=face)
    for d in (side, along):
        lever.add('metal', lambda p: p.box(hat + face * .0052, (.0130, .0046, .0030), 'm', .0010, (d, face.cross(d), face), 1))
    red = at(.1050, -.0215, -.0145)
    n = (face * .5 - fore * .55 - Z * .55).normalized()
    lever.add('black', lambda p: p.revolve([(.0066, -.004), (.0066, .0016), (.0052, .0020), (0, .0020)], 'm', red, n, 14), out=n)
    lever.add('red', lambda p: p.revolve([(.0046, .001), (.0046, .0042), (.0034, .0052), (0, .0054)], 'm', red, n, 14), out=n)
    lever.add('metal', lambda p: p.revolve([(.0030, 0), (.0022, .0034), (0, .0038)], 'm', at(.1190, .0060, .0080), axis, 10), out=axis)


SWEEP = (math.radians(30), math.radians(-28))                    # idle and full, as cockpit_inceptors.js moves the lever


def throttle(base, lever):
    """Thrust lever, hinge at the origin: a curved quadrant with a gated slot and detent lands, and a palm-sized head."""
    y0 = -.0125
    lp = lambda i: loop(-.0960, .0960, -.0440, .0440, .010, 4, i)
    P = lambda a, b, d=0.0: V((a, y0 + d, b))
    base.add('fascia', slab([(lp(0), -.0040), (lp(0), .0050), (lp(.0014), .0064)], P), out=Y)
    for a in (-1, 1):
        for b in (-1, 1): fastener(base, P(a * .0870, b * .0360, .0064), Y, .0036)
    R0 = .0460                                                   # the quadrant's drum about the hinge line, sunk in the console
    arcs = [math.radians(-56 + 112 * k / 16) for k in range(17)]
    def cheek(z0, z1):
        def build(p):
            rows = []
            for z, r in ((z0, R0 - .0030), (z0, R0 - .0012), (z0 + .0012 * (1 if z1 > z0 else -1), R0), (z1 - .0010 * (1 if z1 > z0 else -1), R0), (z1, R0 - .0010), (z1, R0 - .0140)):
                rows.append([V((r * 1.32 * math.sin(t), max(r * math.cos(t) - .0140, y0 + .0060), z)) for t in arcs])
            p.grid(rows, 'm')
        return build
    base.add('black', cheek(-.0300, -.0058), out=Y)
    base.add('black', cheek(.0300, .0058), out=Y)
    top = lambda t, z, d=0.0: V((R0 * 1.32 * math.sin(t), R0 * math.cos(t) - .0140 + d, z))
    for z in (-.0300, .0300):                                     # side walls down to the plate
        base.add('black', lambda p: p.grid([[V((R0 * .985 * 1.32 * math.sin(t), max((R0 - .003) * math.cos(t) - .0140, y0 + .0060), z)) for t in arcs],
                                            [V((R0 * .985 * 1.32 * math.sin(t), y0 + .0058, z)) for t in arcs]], 'm'), out=V((0, 0, z)))
    base.add('rubber', lambda p: p.grid([[top(t, z, -.0045) for z in (-.0060, .0060)] for t in arcs], 'm'), out=Y)   # brush seal in the slot
    for t in (-56, 56):                                          # the slot's ends
        t = math.radians(t)
        base.add('metal', lambda p: p.box(top(t * .93, 0, -.0018), (.0060, .0050, .0118), 'm', .0008, seg=1))
    for t in (-1, 1):                                            # and the drum's own ends
        e = arcs[0] if t < 0 else arcs[-1]
        base.add('black', lambda p: p.box((R0 * 1.31 * math.sin(e), y0 + .0120, 0), (.0030, .0190, .0596), 'm', .0008, seg=1))
    for k in range(11):                                          # scale beside the slot: idle, hover and full are the long marks
        t = -(SWEEP[0] + (SWEEP[1] - SWEEP[0]) * k / 10)
        w = .0150 if k % 5 == 0 else .0085
        n = V((math.sin(t), math.cos(t), 0)); f = V((math.cos(t), -math.sin(t), 0))
        for s in (-1, 1):
            base.add('white', lambda p: p.box(top(t, s * (.0085 + w / 2), .0002), (.0013, .0008, w), 'm', axes=(f, n, Z)))
    for k in (0, 5, 10):                                         # detent gates across the slot's lip
        t = -(SWEEP[0] + (SWEEP[1] - SWEEP[0]) * k / 10)
        n = V((math.sin(t), math.cos(t), 0)); f = V((math.cos(t), -math.sin(t), 0))
        for s in (-1, 1): base.add('metal', lambda p: p.box(top(t, s * .0066, .0004), (.0044, .0016, .0022), 'm', axes=(f, n, Z)))
    # Moving part: flat arm, collar with the detent lift ring, and the head.
    def arm(p):
        rows = []
        for h, a, b in ((.0100, .0092, .0038), (.0260, .0090, .0038), (.0420, .0084, .0040), (.0540, .0080, .0044)):
            rows.append([V((x * a, h, z * b)) for x, z in ((-1, -.6), (-.85, -1), (.85, -1), (1, -.6), (1, .6), (.85, 1), (-.85, 1), (-1, .6))])
        p.loft(rows, 'm')
    lever.add('metal', arm)
    lever.add('black', lambda p: p.box((0, .0400, 0), (.0200, .0040, .0150), 'm', .0014, seg=1))
    c = V((0, .0620, 0))
    def head(p):                                                 # 76 mm across, a rounded D that fills the palm
        rows = []
        for t in (-1, -.94, -.78, -.4, 0, .4, .78, .94, 1):
            k = (1 - abs(t) ** 6 * .42)
            ring = []
            for q in range(20):
                th = 2 * math.pi * q / 20
                x, y = math.cos(th), math.sin(th)
                e = 1 / (abs(x) ** 2.6 + abs(y) ** 2.6) ** (1 / 2.6)
                ring.append(c + V((.0225 * x * e * k + .0015 * (1 - abs(t)), .0165 * y * e * k + (.0020 if y > 0 else 0) * (1 - t * t), t * .0380)))
            rows.append(ring)
        p.loft(rows, 'm')
    lever.add('black', head)
    for s in (-1, 1):
        lever.add('metal', lambda p: p.revolve([(.0115, 0), (.0115, .0014), (.0100, .0022), (0, .0022)], 'm', c + Z * s * .0374, Z * s, 20), out=Z * s)
    lever.add('fascia', lambda p: p.box(c + V((-.0205, .0010, 0)), (.0080, .0160, .0480), 'm', .0030, seg=2))        # rubber heel insert
    b = c + V((-.0060, .0170, .0230))                             # go-around button under the thumb
    lever.add('metal', lambda p: p.revolve([(.0066, -.004), (.0066, .0014), (.0054, .0018)], 'm', b, Y, 14), out=Y)
    lever.add('red', lambda p: p.revolve([(.0050, -.002), (.0050, .0032), (.0038, .0040), (0, .0042)], 'm', b, Y, 14), out=Y)


# ---------------------------------------------------------------- run

def materials():
    out = {'hard': ak.material('ck_panel', '#2b2e31', .1, .5), 'soft': ak.material('ck_soft', '#24272a', 0, .8),
           'glass': ak.material('ck_screen', '#05070a', 0, .1)}
    return out


def main(out, pictures=None):
    ak.reset()
    mats = materials()
    groups = {n: Bench(n) for n in ('core', 'overhead', 'pedal_mount', 'pedestal', 'deck', 'stick_base', 'stick_grip', 'throttle_base', 'throttle_grip')}
    c = groups['core']
    for build in (panel, displays, guidance, columns, lower, compass, consoles, demister): build(c)
    pedals(c, groups['pedal_mount'])
    overhead(groups['overhead']); pedestal(groups['pedestal']); deck(groups['deck'])
    stick(groups['stick_base'], groups['stick_grip']); throttle(groups['throttle_base'], groups['throttle_grip'])
    made = {n: g.objects(mats) for n, g in groups.items()}
    count = ak.triangles()
    for n, obs in made.items(): print('TRI', n, {o.name.split('__')[1]: count[o.name] for o in obs}, sum(count[o.name] for o in obs))
    parked = {n: V(at) for n, at in (('stick_base', L.STICK), ('stick_grip', L.STICK), ('throttle_base', L.THROTTLE), ('throttle_grip', L.THROTTLE))}
    # Occlusion is baked with each inceptor away from the console: it is a moving part and is seen against any of them.
    for n, obs in made.items():
        for o in obs:
            if n in parked: o.location = ak.g2b((0, 3 + 2 * list(parked).index(n) // 2, 0))
    bpy.context.view_layer.update()
    if os.environ.get('AK_BAKE', '1') != '0':
        ak.bake_occlusion([o for obs in made.values() for o in obs], distance=.12, samples=256, low=.45)
    for n, obs in made.items():
        for o in obs:
            if n in parked: o.location = (0, 0, 0)
    ak.export(out)


if __name__ == '__main__':
    main(*sys.argv[sys.argv.index('--') + 1:])
