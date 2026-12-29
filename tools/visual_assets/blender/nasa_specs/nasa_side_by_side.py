"""NASA's side-by-side helicopter: two intermeshing four-bladed rotors on the ends of a small wing, one engine under each,
a cross shaft in the wing's back tying them together so that they keep 45 degrees apart.

The aircraft's middle is z = .42849: everything but the rotors is drawn about z = 0 and moved at the end. The source has no
undercarriage and its belly touches the ground, between two strakes: here those are landing keels with wheels set into them.
"""
import copy
import math

import nasa_rotorcraft as R
import numpy as np
from nasa_rigs_rotorcraft import RIGS

ASSET = 'nasa_side_by_side'
MIDDLE = RIGS[ASSET]['middle']
SILL = [(4.56, .640), (4.2, .690), (3.8, .705), (3.2, .700), (2.6, .690), (2.0, .68)]
AXIS = (1.44188, 2.98703, 2.79851)                                  # the starboard rotor, z from the middle
TIP = 3.295
COWL = [(2.462, 2.672, 2.712, .020), (2.445, 2.620, 2.772, .078), (2.39, 2.556, 2.842, .148), (2.28, 2.482, 2.924, .216), (2.12, 2.424, 2.992, .264), (1.93, 2.394, 3.038, .291), (1.72, 2.382, 3.088, .303),
        (1.48, 2.379, 3.176, .3045), (1.25, 2.379, 3.250, .3045), (1.02, 2.384, 3.280, .300), (.86, 2.398, 3.262, .286), (.775, 2.424, 3.226, .262), (.735, 2.458, 3.184, .232), (.722, 2.500, 3.140, .196)]


def lines(N):
    sill = N.curve(SILL)
    ends = N.curve([(4.6, .55), (4.1, .95), (3.0, 1.0), (.2, 1.0), (-.6, .9)])      # level bands, as a waterline: they end where the hull rises through them

    def draw(x, y, z, near, corner):
        box = lambda a, b, c, d, r: corner(near(a - x), near(x - b), near(c - y), near(y - d), r=r)
        post = 2.36 + .20 * (1.90 - y) + .20 * N.smooth((y - 1.52) / .34)
        return {
            'panes': {'screen': corner(near(sill(x) - y), near(.028 - z), near(post - x), r=.07),
                      'front': corner(near(1.785 - x), near(x - post + .080), near(.70 - y), near(y - 1.60), r=.075),
                      'door': box(.985, 1.620, .70, 1.60, .075), 'rear': corner(near(.225 + .13 * (y - .7) - x), near(x - .815), near(.74 - y), near(y - 1.56), r=.085)},
            'doors': {'entry': (box(.890, 1.705, .30, 1.68, .10), ['door'])},
            'hatches': {'baggage': corner(near(-.74 - x), near(x + .20), near(.98 - y), near(y - 1.38), r=.05),
                        'gearbox': corner(near(.66 - x), near(x - 1.06), near(1.94 - y), near(.06 - z), r=.05), 'nosegear': corner(near(3.02 - x), near(x - 3.72), near(z - .135), near(y - .40), r=.035)},
            'grilles': {'oil': corner(near(2.02 - x), near(x - 2.22), near(z - .15), near(1.90 - y), r=.045),
                        'vent': corner(near(.22 - x), near(x - .40), near(z - .13), near(1.90 - y), r=.045)},
            'paint': [(near(y - .423), 'belly'), (near(np.abs(y - .518) - .037 * ends(x)), 'stripe')],
            'rings': [near(x + 1.42), near(x - 3.30)],
        }
    return draw


def airframe(N):
    shape = N.shapes(ASSET)
    shape = N.centred(shape, MIDDLE)
    roof = copy.deepcopy(shape['skin'])
    roof['centre'][1] -= MIDDLE
    skin, bare = N.Hull(roof), N.Hull(shape['hull'])
    draw = lines(N)
    fus = R.Fuselage(skin, draw)
    fus.skin('airframe')
    wing, tail = N.Surface(shape['surfaces']['wing']), N.Surface(shape['surfaces']['tail']).squared(.10, .30, .84, .885)
    cowl = R.Cowl(2.2555, COWL)

    def wings(p, side):
        R.carry(p, wing, skin, cowl, .16, 2.66, .92, mats=('body', 'body'), along=(.13, .085), across=(.13, .090), steps=6)
        if N.LOD:
            return
        R.shaft_cover(p, wing, .50, 2.36, frac=.46, half=.058, high=.026, mat='body', joints=3, ends=(.14, .12))
        for s in (.92, 2.18):
            R.band(p, wing, s)

    def nacelle(p, side):
        xs = np.array([c[0] for c in COWL])
        xs = np.unique(np.concatenate([xs, np.linspace(.86, 2.2, 12)])) if N.LOD == 0 else xs[::N.pick(1, 2, 3)]
        xs = np.sort(np.append(xs[(xs > .7221) & (xs < 2.4619)], [.722, 2.462]))[::-1]
        cowl.draw(p, xs, 'nacelle', 60)
        N.lid(p, cowl.ring(.722, N.seg(60)), 'dark_metal', False)
        N.lid(p, cowl.ring(2.462, N.seg(60)), 'nacelle', True)
        R.exhaust(p, N.Vector((.722, 2.2555, 2.90)), -N.X, .170, .088)
        scoop(N, R, p, cowl)
        if N.LOD:
            return
        for x in (2.06, 1.70, .90):
            cowl.band(p, x, n=60)
        for side_ in (1, -1):
            cowl.line(p, .905, 1.695, 2.2555 - .14 * (side_ < 0), side_)
        for x in np.linspace(1.0, 1.6, 6):                          # latches along the cowl doors
            q, n = cowl.onto(np.array((x, 2.225, float(cowl.zo(x)))))
            N.stud(p, N.Vector(q), N.Vector(n), 8 * N.MM)
        for a in np.linspace(0, 2 * math.pi, 14, endpoint=False):
            for x in (1.725, .875):
                q, n = cowl.onto(np.array((x, 2.2555 + .3 * math.sin(a), float(cowl.zi(x) + cowl.zo(x)) / 2 + .4 * math.cos(a))))
                N.stud(p, N.Vector(q), N.Vector(n), 6 * N.MM)
        for k in range(5):                                          # bay cooling slots, low on the outside
            q, n = (N.Vector(v) for v in cowl.onto(np.array((1.02 + .055 * k, 2.10, float(cowl.zo(1.1))))))
            up = (N.Y - n * n.y).normalized()
            p.box(q + n * .0005, (.110, .0030, .020), N.F['shade'], axes=(up, n, up.cross(n)))
            p.box(q + n * .004 + N.X * .013, (.114, .010, .006), N.F['nacelle'], axes=(up, n, up.cross(n)))

    def tails(p, side):
        N.rooted(p, tail, skin, .035, .30, along=.06, across=.06)
        N.flapped(p, tail, .30, .84, .64, name='ruddervator')
        N.plain(p, tail, (.84, .885), ends=(True, False))
        R.tip_cap(p, tail, .885, .9235)
        for s in (.40, .74):
            N.hinge_fairing(p, tail, s, .64, length=.13, wide=.020, high=.030, name='ruddervator')

    def keel(p, side):
        landing_keel(N, p, skin)

    def fittings(p, side):
        if N.LOD == 2:
            return
        q, n = fus.side(1.640, .60)
        N.door_handle(p, q, n)
        for y in (.42, 1.52):
            q, n = fus.side(.925, y)
            N.blister(p, q + N.X * .02, -N.X, n, .10, .018, .013, 'body')
        N.probe(p, *fus.side(3.90, .33))
        N.static_port(p, *fus.side(-.98, 1.42))
        N.landing_light(p, *fus.bottom(3.98, .13))
        for x in np.linspace(-.69, -.25, 5):
            for y in (1.005, 1.355):
                N.stud(p, *fus.side(x, y))
        if N.LOD == 0:
            for x in np.linspace(.72, 1.00, 4):
                N.stud(p, *fus.top(x, .30))

    N.both('airframe__wings', wings)
    N.both('airframe__nacelle', nacelle)
    N.both('airframe__tails', tails)
    N.both('airframe__keel', keel)
    N.both('airframe__fittings', fittings)

    p = N.Piece('airframe__centre')
    q, n = fus.top(-.62, 0)
    N.beacon_base(p, q, n)
    if N.LOD == 0:
        for x0, x1, half in ((2.02, 2.22, .15), (.22, .40, .13)):
            ring = []
            for t in np.linspace(0, 2 * math.pi, 40, endpoint=False):
                c, s = math.cos(t), math.sin(t)
                a, b = fus.top((x0 + x1) / 2 + (x1 - x0) / 2 * math.copysign(abs(c) ** .5, c), half * math.copysign(abs(s) ** .5, s))
                ring.append(a + b * .003)
            R.lip(p, ring, None, .009, 'body')
            R.screen(p, fus, lambda u, v: fus.top(x0 + .008 + (x1 - x0 - .016) * v, half * .96 * (2 * u - 1)), 8, 5)
        for z in (.085, -.085):
            N.wiper(p, fus, 4.14, z, 3.66, z * 1.1)
        q, n = fus.top(-.10, 0)
        p.revolve([(.050, -.005), (.050, .006), (.042, .014), (.02, .017), (0, .0175)], N.F['body'], q, n, 32)
    N.antenna(p, *fus.top(-1.75, 0), high=.13)
    end = N.Vector((-4.739, 1.6626, 0))
    p.turn([(.030, -.030), (.030, -.002), (.022, .003)], 'alloy', end, -N.X, 24)
    p.done()
    p = N.Piece('tail_light__lens')
    p.turn([(.022, -.002), (.018, .010), (0, .014)], N.WHITE, end, -N.X, 24)
    p.done()
    p = N.Piece('beacon__lens')
    N.beacon(p, *fus.top(-.62, 0))
    p.done()
    q, n = (N.Vector(v) for v in cowl.onto(np.array((1.40, 2.30, 3.3))))
    p = N.Piece('lamp__lens')
    N.flush_light(p, q, n, N.X, N.GREEN)
    p.done()
    N.both('airframe__bezel', lambda p, side: N.bezel(p, q, n, N.X))
    return bare, draw


def scoop(N, R, p, cowl):
    """The engine's intake on the outer shoulder of the nacelle: a lip standing off the skin, a dark throat with a screen."""
    y, h = 2.2555, .135
    zo = lambda x: float(cowl.zo(x))
    proud = lambda x: .092 * math.sqrt(max(0., min(1., (x - 1.10) / .62)))
    face = 1.80
    n = N.seg(26)

    def ring(x, grow=0.):
        w, hh = proud(x) + grow, h * (.72 + .28 * min(1, (x - 1.10) / .5)) + grow
        out = []
        for t in np.linspace(-math.pi / 2, math.pi / 2, n):
            c, s = math.cos(t), math.sin(t)
            yy = y + hh * math.copysign(abs(s) ** .75, s)
            base, _ = cowl.onto(np.array((x, yy, zo(x))))
            out.append(N.Vector((x, yy, float(base[2]) - .012 + (w + .012) * abs(c) ** .55)))
        return out
    xs = np.linspace(face, 1.10, N.pick(12, 5, 3))
    p.grid([ring(x) for x in xs], N.F['nacelle'], flip=True)
    if N.LOD:
        a = ring(face)
        return p.grid([a, [N.Vector((face, v.y, zo(face) - .01)) for v in a]], N.F['shade'], flip=False)
    rows = []
    for a in np.linspace(0, math.pi, 7):                            # the rolled lip, then the throat
        rows.append([q for q in ring(face + .012 * math.sin(a), -.010 * (1 - math.cos(a)) / 1)])
    p.grid(rows, N.F['alloy'], flip=False)
    front = N.Vector((face + .3, y, zo(face) + .04))
    R.faced(p, [ring(face, -.020), ring(face - .16, -.022)], 'duct_in', N.Vector((face - .08, y, zo(face) + .02)))
    back = ring(face - .15, -.020)
    R.faced(p, [back, [N.Vector((v.x, v.y, zo(face - .15) - .01)) for v in back]], 'shade', front)
    x = face - .012
    edge = ring(x, -.012)                                           # the screen, wire by wire from lip to lip
    ys, zs = [q.y for q in edge], [q.z for q in edge]
    for yy in np.linspace(y - h, y + h, 10)[1:-1]:
        p.tube([(x, yy, zo(face) - .012), (x, yy, float(np.interp(yy, ys, zs)))], .0030, N.F['mesh'], 5, cap=False)
    top = max(zs)
    for t in (.30, .62):
        zz = zo(face) + (top - zo(face)) * t
        inside = [a for a, b in zip(ys, zs) if b > zz]
        p.tube([(x, min(inside), zz), (x, max(inside), zz)], .0030, N.F['mesh'], 5, cap=False)


def landing_keel(N, p, body):
    """The strake as something to land on: a faired keel out of the hull's corner with a steel shoe, and a wheel at either
    end, let into a slot so that half of it shows."""
    z, x0, x1 = .800, .735, 2.105
    n = N.pick(11, 6, 5)
    a = np.linspace(0, math.pi, N.pick(23, 9, 5))
    rows = []
    for t in a:
        x, full = (x0 + x1) / 2 - (x1 - x0) / 2 * math.cos(t), max(math.sin(t), 1e-3) ** .42
        u = min(1, 2.2 * math.sin(t))
        w, top, low = .080 * full, .135 + .150 * full * (.72 + .28 * u), .135 - .121 * full
        ring = []
        for q in np.linspace(0, 2 * math.pi, 2 * n, endpoint=False):
            c, s = math.cos(q), math.sin(q)
            yy = (top + low) / 2 + (top - low) / 2 * math.copysign(abs(s) ** .62, s)
            lean = -.075 * max(0, (yy - .06)) / .22                 # its top leans in towards the hull
            ring.append(N.Vector((x, yy, z + lean + w * math.copysign(abs(c) ** .75, c))))
        rows.append(ring)
    p.grid(rows, N.F['nacelle'], close_v=True, flip=False)
    if N.LOD == 2:
        return
    p.block((1.42, .009, z), (.86, .018, .074), 'steel', .004)
    r, wd = .110, .086
    for x, s in ((x0 - .012, -1), (x1 + .012, 1)):
        at = N.Vector((x, r + .0005, z - .010))
        N.wheel(N.part_of(p, 'keelrear' if s < 0 else 'keelfront', at - N.Z * .05, at + N.Z * .05), at, r, wd, disc=False)
        if N.LOD == 0:                                              # fork cheeks out of the keel's end, and the axle
            for k in (1, -1):
                c = at + N.Z * k * (wd / 2 + .015)
                p.block(c - N.X * s * .075, (.170, .044, .012), 'alloy', .004)
                p.turn([(.026, -.008), (.026, .008), (.017, .011), (.017, .017), (0, .018)], 'alloy', c, N.Z * k, 18)
                p.turn([(.026, .008), (0, .008)], 'alloy', c, N.Z * -k, 18)
    if N.LOD:
        return
    for x in np.linspace(1.08, 1.76, 5):
        p.turn([(.010, 0), (.010, .004), (0, .005)], 'dark_metal', (x, .040, z + .080), N.Z, 8)


def rotors(N):
    swash, mast = -.235, .058
    p = N.Piece('mast__fairing')
    p.turn([(.330, -.470), (.300, -.428), (.246, -.392), (.214, -.352), (.204, -.330), (.190, -.324)], 'nacelle', n=56)
    p.turn([(.190, -.326), (.190, -.314), (.140, -.306), (.090, -.304), (.062, -.302)], 'alloy', n=48)
    if N.LOD == 0:
        p.nuts((0, -.310, 0), N.Y, .166, 12, 8 * N.MM)
    p.done()
    p = N.Piece('mast__servos')
    R.servo_set(p, -.316, 3, mast, swash, phase=.52, spread=-.022)
    p.done()
    for name, phase in (('rotor', -44.89), ('rotorp', .107)):
        a = math.radians(phase)
        hub, blades = N.Piece(name + '__hub'), N.Piece(name + '__blades')
        R.collective_head(hub, 4, 'articulated', .168, .56, a, mast, swash, cap=(.225, .122, .183))
        R.collective_blades(blades, TIP, 4, .56, .195, a, swept=.09, taper=.52)
        hub.done(), blades.done()


def model(N):
    bare, draw = airframe(N)
    rig = dict(RIGS[ASSET]['cabin'])
    R.cockpit(N, bare, draw, rig, N.curve(SILL), .12, 3.02, .66, .50)
    N.shift(('airframe', 'cabin', 'lamp', 'tail_light', 'beacon'), MIDDLE)
    rotors(N)
