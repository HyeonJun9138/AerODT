"""The two NASA quadrotors: one cabin, two ways of governing the rotors.

COLLECTIVE  five-bladed articulated rotors on collective pitch, driven from the engine bay on the roof through cross shafts:
            arms with shaft covers, a right-angle gearbox at every end, swashplates and servos
SPEED       four-bladed stiff rotors of fixed pitch, each on its own direct-drive motor: long clean arms, clamp hubs, no
            swashplate
Both use the same hull; the second one's stands .236 m further aft.
"""
import math

import nasa_rotorcraft as R
import numpy as np
from nasa_rigs_rotorcraft import RIGS


class Kind:
    def __init__(self, asset, shift, front, rear, tip, phase):
        self.asset, self.shift, self.front, self.rear, self.tip, self.phase = asset, shift, front, rear, tip, phase


COLLECTIVE = Kind('nasa_quadrotor_collflap', 0., (4.00425, 2.95132, 3.76885), (-3.53345, 3.92973, 3.76885), 2.7937, 35.946)
SPEED = Kind('nasa_quadrotor_rpm', -.23581, (6.36808, 3.43291, 6.36808), (-6.36890, 5.08371, 6.36808), 4.7222, .107)


SILL = [(3.62, 1.425), (3.3, 1.405), (2.9, 1.36), (2.5, 1.315), (2.0, 1.28), (1.5, 1.27)]    # the foot of the windscreen


def lines(N, dx, speed):
    c = lambda pts: N.curve([(x + dx, y) for x, y in pts])
    sill = c(SILL)
    belly = c([(3.65, 1.165), (3.2, 1.10), (2.4, 1.02), (1.4, .98), (.4, .98), (-.5, 1.02), (-1.2, 1.12), (-1.9, 1.40), (-2.8, 1.95)])
    flash = c([(3.65, 1.235), (3.2, 1.175), (2.4, 1.10), (1.4, 1.065), (.4, 1.065), (-.5, 1.115), (-1.2, 1.25), (-1.9, 1.56), (-2.8, 2.16)])
    wide = c([(3.65, .014), (3.0, .026), (1.5, .036), (-.5, .034), (-1.6, .026), (-2.8, .008)])

    def draw(x, y, z, near, corner):
        x = x - dx
        box = lambda a, b, c, d, r: corner(near(a - x), near(x - b), near(c - y), near(y - d), r=r)
        roof = near(2.30 - y)
        post = 1.52 + .34 * (2.35 - y)                               # the pillar behind the windscreen leans
        paint = [(near(y - belly(x + dx)), 'belly'), (near(np.abs(y - flash(x + dx)) - wide(x + dx)), 'stripe')]
        return {
            'panes': {'screen': corner(near(sill(x + dx) - y), near(.030 - z), near(post - x), r=.07),
                      'front': corner(near(1.045 - x), near(x - post + .080), near(1.27 - y), near(y - 2.11), r=.075),
                      'door': box(.265, .875, 1.27, 2.11, .075), 'rear': box(-.535, .075, 1.27, 2.08, .075),
                      'aft': corner(near(-1.03 - x), near(x + .715), near(1.44 - y + .25 * (-.715 - x)), near(y - 1.99), r=.070)},
            'doors': {'entry': (box(.165, .975, .85, 2.19, .10), ['door'])},
            'hatches': {'bay': box(-1.72, -1.16, 1.42, 1.86, .05), 'cowl_a': corner(near(-1.46 - x), near(x + .70), near(2.40 - y), near(z - .60), near(.10 - z), r=.05),
                        'cowl_b': corner(near(-.64 - x), near(x - .28), near(2.40 - y), near(z - .66), near(.10 - z), r=.05),
                        'nose': corner(near(2.42 - x), near(x - 2.74), near(.86 - y), near(y - 1.02), r=.03)},
            'grilles': {'inlet': corner(near(.700 - x), near(x - .930), near(z - .36), roof, r=.075),
                        'outlet': corner(near(-2.02 - x), near(x + 1.80), near(z - .33), roof, r=.06)},
            'paint': paint,
            'rings': [near(x + 1.95), near(x - 2.98)] if speed else [near(x + 1.95), near(x - 2.98)],
        }
    return draw


def outline(fus, x0, x1, half, n=36, e=.45):
    """A rounded rectangle on the roof: points and normals."""
    out = []
    for t in np.linspace(0, 2 * math.pi, n, endpoint=False):
        c, s = math.cos(t), math.sin(t)
        out.append(fus.top((x0 + x1) / 2 + (x1 - x0) / 2 * math.copysign(abs(c) ** e, c), half * math.copysign(abs(s) ** e, s)))
    return out


def airframe(N, k):
    shape, dx, speed = N.shapes(k.asset), k.shift, k is SPEED
    skin, bare = N.Hull(shape['skin']), N.Hull(shape['hull'])
    draw = lines(N, dx, speed)
    fus = R.Fuselage(skin, draw)
    fus.skin('airframe')
    profile = R.MOTOR_POD if speed else R.GEAR_POD
    arms, chord, thick, down = {}, (.350 if speed else .335), .118, .425 if speed else .415
    for name, (x, y, z) in (('front', k.front), ('rear', k.rear)):
        arms[name] = R.Arm(shape['surfaces'][name], (z, x, y - down, chord, thick), soft=.60 if speed else .40)

    def carriers(p, side):
        for name, (x, y, z) in (('front', k.front), ('rear', k.rear)):
            w, pod = arms[name], R.Can(x, z, [(y + a, r) for a, r in profile])
            R.carry(p, w, skin, pod, .34, z, 1.32, steps=(13 if name == 'front' else 24) if speed else 8, around=14)
            joints = (1.32, z - .62)
            for s in joints:
                R.band(p, w, s)
            if N.LOD:
                continue
            if speed:                                                 # access hatches to the power cables, and a joint half way
                R.band(p, w, z * .55)
                for s in np.linspace(1.75, z - 1.0, 4):
                    hatch(N, p, w, s, .30)
            else:
                R.shaft_cover(p, w, 1.08, z - .34, frac=.42, half=.070, high=.034, joints=3, ends=(.16, .14))
            for s in joints:
                for q, n in around(N, w, s + .022):
                    N.stud(p, q, n, 5.5 * N.MM)

    def gear(p, side):
        y = R.skid(p, -1.02 + dx, 1.62 + dx, 1.052, (-.92 + dx, 1.60 + dx))
        for x, lean in ((-.80, -.12), (1.70, -.10)):
            R.cross_tube(p, bare, x + dx, 1.052, y, lean=lean, radius=.036, wide=1.15)

    def fittings(p, side):
        if N.LOD == 2:
            return
        q, n = fus.side(.905 + dx, 1.17)
        N.door_handle(p, q, n)
        for y in (.98, 1.98):
            q, n = fus.side(.20 + dx, y)
            N.blister(p, q + N.X * .02, -N.X, n, .10, .018, .013, 'body')
        R.step(p, fus, .57 + dx, .74, length=.42, out=.17)
        N.probe(p, *fus.side(2.86 + dx, 1.02))
        N.static_port(p, *fus.side(-1.44 + dx, 1.98))
        N.tie_down(p, *fus.bottom(-.45 + dx, .52))
        N.tie_down(p, *fus.bottom(1.15 + dx, .52))
        N.landing_light(p, *fus.bottom(2.66 + dx, .13))
        for x in np.linspace(-1.66, -1.22, 5):
            for y in (1.445, 1.835):
                N.stud(p, *fus.side(x + dx, y))
        for y in (1.54, 1.64, 1.74):
            for x in (-1.695, -1.185):
                N.stud(p, *fus.side(x + dx, y))
        for x0, x1, z in ((-1.40, -.76, .57), (-.58, .22, .63)):       # quarter-turn latches along the cowl doors
            for x in np.linspace(x0, x1, 5):
                N.stud(p, *fus.top(x + dx, z - .015), 7 * N.MM)

    N.both('airframe__arms', carriers)
    N.both('airframe__gear', gear)
    N.both('airframe__fittings', fittings)

    p = N.Piece('airframe__centre')
    q, n = fus.top(-1.60 + dx, 0)
    N.beacon_base(p, q, n)
    if N.LOD == 0:
        for x0, x1, half, cols in ((.700, .930, .36, 13), (-2.02, -1.80, .33, 12)):
            ring = outline(fus, x0 + dx, x1 + dx, half)
            R.lip(p, [a + b * .003 for a, b in ring], None, .0085, 'body' if x0 > 0 else 'dark_metal')
            R.screen(p, fus, lambda u, v: fus.top(x0 + dx + (x1 - x0) * (.02 + .96 * v), half * .97 * (2 * u - 1)), cols, 5)
        for z in (.09, -.09):                                          # wipers, one each side of the post
            N.wiper(p, fus, 3.10 + dx, z, 2.66 + dx, z * 1.05)
    N.antenna(p, *fus.bottom(-.62 + dx, 0), high=.11, chord=.10, mat='belly')
    if N.LOD == 0:
        q, n = fus.top(1.22 + dx, 0)                                   # satellite antenna ahead of the cowl
        p.revolve([(.050, -.005), (.050, .006), (.042, .014), (.02, .017), (0, .0175)], N.F['body'], q, n, 32)
    end = N.Vector(skin.point(np.array(-.9999), np.array(0.)))
    p.turn([(.030, -.030), (.030, -.002), (.022, .003)], 'alloy', end - N.X * .004, -N.X, 24)
    p.done()
    p = N.Piece('tail_light__lens')
    p.turn([(.022, -.002), (.018, .010), (0, .014)], N.WHITE, end - N.X * .006, -N.X, 24)
    p.done()
    p = N.Piece('beacon__lens')
    N.beacon(p, *fus.top(-1.60 + dx, 0))
    p.done()
    return bare, draw


def around(N, w, s, count=5):
    """Places round an arm at a station, on its upper and lower side."""
    le, te, half, middle = w.foil(s)
    for u in np.linspace(.12, .86, count):
        for t in (1, -1):
            q = w.place(s, [le - u * (le - te)], [float(middle(u)) + t * float(half(np.array(u)))])[0]
            e = 1e-3
            slope = (float(middle(u + e) + t * half(np.array(u + e))) - float(middle(u - e) + t * half(np.array(u - e)))) / (2 * e * (le - te))
            yield N.Vector(q), N.Vector((slope * t, t, 0)).normalized()


def hatch(N, p, w, s, long, u0=.34, u1=.62):
    """A flush oval cover on the upper side of an arm: its joint and its screws."""
    ring = []
    for t in np.linspace(0, 2 * math.pi, 40, endpoint=False):
        c, v = math.cos(t), math.sin(t)
        at = s + long / 2 * math.copysign(abs(c) ** .55, c)
        u = (u0 + u1) / 2 + (u1 - u0) / 2 * math.copysign(abs(v) ** .55, v)
        le, te, half, middle = w.foil(at)
        ring.append(N.Vector(w.place(at, [le - u * (le - te)], [float(middle(u)) + float(half(np.array(u)))])[0]))
    mid = sum(ring, N.Vector()) / len(ring)
    a = [q + N.Y * .0013 for q in ring]
    b = [q.lerp(mid, .035) + N.Y * .0013 for q in ring]
    way = (a[1] - a[0]).cross(b[0] - a[0]).y > 0
    p.grid([a, b], N.F['seam'], close_v=True, flip=way)
    for i in range(0, 40, 5):
        N.stud(p, ring[i].lerp(mid, .13) + N.Y * .0004, N.Y, 5.5 * N.MM)


def rotors(N, k):
    p = N.Piece('pod__case')
    swash, mast = -.196, .052
    with R.fewer(N.pick(.84 if k is SPEED else .66, .36, .17)):
        (R.motor_pod if k is SPEED else R.gearbox_pod)(p)
    p.done()
    if k is COLLECTIVE:
        p = N.Piece('pod__servos')
        with R.fewer(N.pick(.52, .36, .17)):
            R.servo_set(p, -.276, 3, mast, swash, phase=.52, spread=.012)
        p.done()
    can = R.Can(0, 0, R.MOTOR_POD if k is SPEED else R.GEAR_POD)
    q, n = (N.Vector(v) for v in can.onto(np.array((.0, -.42, 1.))))
    p = N.Piece('lamp__lens')
    N.flush_light(p, q, n, N.X, N.GREEN)
    p.done()
    p = N.Piece('pod__bezel')
    N.bezel(p, q, n, N.X)
    p.done()
    hub, blades, a = N.Piece('rotor__hub'), N.Piece('rotor__blades'), math.radians(k.phase)          # one drawing for all four
    if k is SPEED:
        with R.fewer(N.pick(.84, .36, .17)):
            R.clamp_hub(hub, 4, a)
        R.speed_blades(blades, k.tip, 4, a)
    else:
        R.collective_head(hub, 5, 'articulated', .152, .50, a, mast, swash, cap=(.210, .132, .357), share=.52)
        R.collective_blades(blades, k.tip, 5, .50, .150, a, 22, 9, tip_mat='body')
    hub.done(), blades.done()


def cabin(N, k, bare, draw, rig):
    dx = k.shift
    sill = N.curve([(x + dx, y) for x, y in SILL])
    R.cockpit(N, bare, draw, rig, sill, -1.075 + dx, 1.80 + dx, 1.18, 1.05)


def model(N, k):
    bare, draw = airframe(N, k)
    cabin(N, k, bare, draw, RIGS[k.asset]['cabin'])
    rotors(N, k)
