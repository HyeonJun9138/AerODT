"""NASA's quiet helicopter: one slow six-bladed rotor and a blown tail boom instead of a tail rotor.

The rotor turns clockwise seen from above, so the body wants to turn the other way and the tail has to be pushed to port.
A fan behind the gearbox (its screened intake on top of the housing) fills the boom; two slots along the port side turn the
rotor's downwash there into a side force, and a jet at the end of the boom, blowing out to starboard, does the rest.
"""
import math

import nasa_rotorcraft as R
import numpy as np
from nasa_rigs_rotorcraft import RIGS

SILL = [(4.20, 1.150), (3.8, 1.165), (3.2, 1.165), (2.6, 1.155), (2.0, 1.15)]
HUB, TIP = (1.05299, 3.01043, 0.), 5.380


def lines(N):
    sill = N.curve(SILL)
    belly = N.curve([(4.3, .80), (3.8, .755), (2.5, .74), (1.0, .76), (0, .80), (-.5, .95), (-1.0, 1.25), (-1.6, 1.62), (-2.4, 1.70), (-6.2, 1.70)])
    flash = N.curve([(4.3, .895), (3.6, .885), (2.2, .905), (1.0, .945), (.2, 1.01), (-.4, 1.17), (-1.0, 1.50), (-1.6, 1.80), (-2.4, 1.93), (-6.2, 1.96)])
    wide = N.curve([(4.3, .004), (3.8, .012), (1.5, .017), (-.6, .017), (-1.8, .014), (-4.0, .010), (-6.2, .010)])

    def draw(x, y, z, near, corner):
        box = lambda a, b, c, d, r: corner(near(a - x), near(x - b), near(c - y), near(y - d), r=r)
        post = 2.10 + .26 * (2.40 - y) + .16 * N.smooth((y - 2.05) / .30)
        return {
            'panes': {'screen': corner(near(sill(x) - y), near(.030 - z), near(post - x), r=.07),
                      'front': corner(near(1.565 - x), near(x - post + .085), near(1.17 - y), near(y - 2.09), r=.075),
                      'door': box(.735, 1.395, 1.17, 2.09, .075), 'rear': corner(near(-.02 + .16 * (y - 1.2) - x), near(x - .555), near(1.21 - y), near(y - 2.03), r=.085)},
            'doors': {'entry': (box(.640, 1.490, .74, 2.17, .10), ['door'])},
            'hatches': {'baggage': corner(near(-1.02 + .55 * (1.75 - y) * 0 - x), near(x + .42), near(1.42 - y), near(y - 1.80), r=.05),
                        'cowl': corner(near(-.18 - x), near(x - .98), near(2.36 - y), near(z - .60), near(.10 - z), r=.05),
                        'gear': corner(near(1.30 - x), near(x - 1.92), near(2.40 - y), near(.10 - z), near(z - .50), r=.05),
                        'nose': corner(near(3.25 - x), near(x - 3.55), near(.90 - y - .10), near(y - .93 + .10), r=.02)},
            'grilles': {'engine': corner(near(.30 - x), near(x - .66), near(2.225 - y), near(y - 2.435), r=.055),
                        'fan': corner(near(-.90 - x), near(x + .40), near(z - .27), near(2.30 - y), r=.10)},
            'paint': [(near(y - belly(x)), 'belly'), (near(np.abs(y - flash(x)) - wide(x)), 'stripe')],
            'rings': [near(x + 2.02), near(x - 2.90)],
        }
    return draw


def airframe(N):
    shape = N.shapes('nasa_qsmr')
    plain = N.Hull(shape['skin'])
    boom = lambda P: N.smooth((-2.0 - P[..., 0]) / .7) * N.smooth((P[..., 0] + 5.95) / .05) * (.3052 - np.hypot(P[..., 1] - plain.axis(P[..., 0]), P[..., 2]))    # a true tube
    skin, bare = N.Hull(shape['skin'], boom), N.Hull(shape['hull'])
    draw = lines(N)
    fus = R.Fuselage(skin, draw)
    fus.skin('airframe')
    stab, plate = N.Surface(shape['surfaces']['stabiliser']), N.Surface(shape['surfaces']['endplate'])

    def tail(p, side):
        N.rooted(p, stab, skin, .12, .44, along=.08, across=.075)
        N.flapped(p, stab, .44, 1.20, .66, name='elevator')
        N.plain(p, stab, (1.20, 1.36), ends=(True, False))
        for s in (.60, 1.04):
            N.hinge_fairing(p, stab, s, .66, length=.17, wide=.026, high=.036, name='elevator')
        N.plain(p, plate, (1.80, 1.96), ends=(False, True))
        line = lambda s: plate.straight(.68, 1.96, 2.80, s)         # one rudder on one hinge, above and below the stabiliser, whose trailing edge stands beside it
        N.flapped(p, plate, 1.96, 2.205, (.68, line(2.205)), name='rudder')
        N.plain(p, plate, (2.205, 2.291))
        N.flapped(p, plate, 2.291, 2.80, (line(2.291), .68), name='rudder')
        N.plain(p, plate, (2.80, 2.94), ends=(True, False))
        R.tip_cap(p, plate, 1.80, 1.753), R.tip_cap(p, plate, 2.94, 2.997)
        if N.LOD:
            return
        for s in (.425, 1.21, 1.31):
            R.band(p, stab, s)
        for y in (2.10, 2.66):
            N.hinge_fairing(p, plate, y, line(y), False, length=.16, wide=.032, high=.024, name='rudder', ahead=.375, sink=.004)
        for y in (2.12, 2.36):                                     # the stabiliser's bolts through the endplate
            le, te, half, middle = plate.foil(y)
            for u in (.24, .44):
                N.stud(p, N.Vector((le - u * (le - te), y, float(middle(u) + half(np.array(u))))), N.Z, 9 * N.MM)

    def gear(p, side):
        N.trailing_leg(p, skin, (.070, .98, .64), (-.030, .375, .775), (-.318, .1905, .925), radius=.1905, width=.135, chord=(.27, .125))

    def fittings(p, side):
        if N.LOD == 2:
            return
        q, n = fus.side(1.425, 1.06)
        N.door_handle(p, q, n)
        for y in (.86, 2.02):
            q, n = fus.side(.675, y)
            N.blister(p, q + N.X * .02, -N.X, n, .10, .018, .013, 'body')
        if N.LOD == 0:                                              # the sliding door's rail
            a = [fus.side(x, 1.985) for x in np.linspace(-.05, -.62, 9)]
            for s, m in ((.012, 'dark_metal'),):
                p.grid([[q + n * .0012 + N.Y * t for t in (s, -s)] for q, n in a], N.F[m], flip=True)
        R.step(p, fus, 1.06, .56, length=.44, out=.17)
        N.probe(p, *fus.side(3.62, .78))
        N.static_port(p, *fus.side(-1.62, 1.90))
        N.tie_down(p, *fus.bottom(.35, .52))
        N.landing_light(p, *fus.bottom(3.36, .17))
        for x in np.linspace(-.98, -.46, 5):
            for y in (1.445, 1.775):
                N.stud(p, *fus.side(x, y))
        for x in np.linspace(-.12, .92, 6):
            N.stud(p, *fus.side(x, 2.385), 7 * N.MM)
        if N.LOD == 0:                                              # the intake: a raised lip and a screen
            pts = lambda u, v: fus.side(.31 + .34 * v, 2.232 + .196 * u)
            ring = []
            for t in np.linspace(0, 2 * math.pi, 40, endpoint=False):
                c, s = math.cos(t), math.sin(t)
                q, n = fus.side(.48 + .185 * math.copysign(abs(c) ** .5, c), 2.330 + .110 * math.copysign(abs(s) ** .5, s))
                ring.append(q + n * .010)
            R.lip(p, ring, None, .018, 'body')
            R.screen(p, fus, pts, 7, 10, sink=.010)
        # the engine's jet pipe, turned up and out
        q = N.Vector((-1.00, 2.375, .30))
        way = N.Vector((-1, .20, .30)).normalized()
        R.exhaust(p, q, way, .100, .20)
        if N.LOD == 0:
            p.turn([(.190, -.17), (.162, -.06), (.134, .035), (.113, .100), (.106, .106), (.101, .104)], 'body', q, way, 40)

    N.both('airframe__tail', tail)
    N.both('airframe__gear', gear)
    N.both('airframe__fittings', fittings)

    p = N.Piece('airframe__centre')
    N.nose_leg(p, skin, 2.935, 0, 0, 3.095, radius=.1905, width=.12, rake=-.10, hidden=(3.005, .730))
    for angle in (70, 140):
        R.blow_slot(p, skin, -5.35, -2.75, angle, -1)
    R.thruster(p, -5.90, -6.418, 2.043, .3075, side=1)
    if N.LOD < 2:                                                   # tail bumper
        p.tube([(-5.52, 1.76, 0), (-5.66, 1.60, 0), (-5.84, 1.565, 0), (-5.95, 1.60, 0)], .017, N.F['dark_metal'], N.seg(14))
        p.block((-5.79, 1.548, 0), (.16, .014, .046), 'steel', .004)
    q, n = fus.top(-1.92, 0)
    N.beacon_base(p, q, n)
    if N.LOD == 0:
        ring = []
        for t in np.linspace(0, 2 * math.pi, 44, endpoint=False):
            c, s = math.cos(t), math.sin(t)
            q, n = fus.top(-.65 + .252 * math.copysign(abs(c) ** .55, c), .272 * math.copysign(abs(s) ** .55, s))
            ring.append(q + n * .004)
        R.lip(p, ring, None, .011, 'body')
        R.screen(p, fus, lambda u, v: fus.top(-.89 + .48 * v, .262 * (2 * u - 1)), 13, 12)
        for z in (.09, -.09):
            N.wiper(p, fus, 3.86, z, 3.38, z * 1.1)
        for x in np.linspace(-3.0, -5.2, 6):                        # drains and inspection screws under the boom
            N.stud(p, *fus.bottom(x, 0), 7 * N.MM)
    N.antenna(p, *fus.bottom(-.35, 0), high=.11, chord=.10, mat='belly')
    N.antenna(p, *fus.top(-2.55, 0), high=.14)
    end = N.Vector((-6.418, 2.043, 0))
    p.turn([(.032, -.030), (.032, .001), (.024, .006)], 'alloy', end, -N.X, 24)
    p.done()
    p = N.Piece('tail_light__lens')
    p.turn([(.023, .003), (.019, .013), (0, .017)], N.WHITE, end, -N.X, 24)
    p.done()
    p = N.Piece('beacon__lens')
    N.beacon(p, *fus.top(-1.92, 0))
    p.done()
    le, te, half, middle = plate.foil(2.865)
    q = N.Vector((le - .34 * (le - te), 2.865, float(middle(.34) + half(np.array(.34)))))
    p = N.Piece('lamp__lens')
    N.flush_light(p, q, N.Z, N.X, N.GREEN)
    p.done()
    N.both('airframe__bezel', lambda p, side: N.bezel(p, q, N.Z, N.X))
    return bare, draw


def rotor(N):
    swash, mast, a = -.225, .070, math.radians(-.50)
    p = N.Piece('mast__fairing')                                    # the housing round the gearbox's neck, out of the cowl
    p.turn([(.330, -.460), (.262, -.392), (.226, -.338), (.212, -.306), (.196, -.300)], 'body', n=56)
    p.turn([(.196, -.302), (.196, -.288), (.150, -.280), (.100, -.278), (.074, -.276)], 'alloy', n=48)
    if N.LOD == 0:
        p.nuts((0, -.284, 0), N.Y, .172, 14, 8 * N.MM)
    p.done()
    p = N.Piece('mast__servos')
    R.servo_set(p, -.290, 3, mast, swash, phase=.52, spread=-.030)
    p.done()
    hub, blades = N.Piece('rotor__hub'), N.Piece('rotor__blades')
    R.collective_head(hub, 6, 'articulated', .255, .78, a, mast, swash, cap=(.300, .135, .230))
    R.collective_blades(blades, TIP, 6, .78, .210, a, swept=.085, taper=.50, twist=-12, collective=10)
    hub.done(), blades.done()


def model(N):
    bare, draw = airframe(N)
    R.cockpit(N, bare, draw, RIGS['nasa_qsmr']['cabin'], N.curve(SILL), -.18, 2.74, 1.10, .95)
    rotor(N)
