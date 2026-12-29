"""The two tilting-duct aircraft: one airframe, two ways of driving and trimming the fans.

direct   motors on the shaft, an exit flap in each duct on the tilt axis, which lies at the exit
cross    cross-shafted fans: the tilt axis at mid-chord, a strut with the drive shaft and a right-angle gearbox on it
"""
import math

import numpy as np
from nasa_rigs import RIGS


class Kind:
    def __init__(self, asset, hinges, tip, throat, outer, exit, hinge, wing, canard, surfaces):
        self.asset, self.hinges, self.tip, self.throat, self.outer, self.exit, self.hinge = asset, hinges, tip, throat, outer, exit, hinge
        self.wing, self.canard, self.surfaces = wing, canard, surfaces
        self.belt = max(r for _, r in outer)
        self.face = self.belt + .016                              # the hinge flange, just outside the widest part of the duct


# Outside of the ducts read off the reference models: (height over the rotor plane, radius)
DIRECT = Kind('nasa_tiltduct_direct', ((.042, 2.109, 4.203), (-4.077, 3.386, 1.576), (3.375, 1.417, 2.103)), 1.092, 1.100,
              [(.100, 1.262), (.010, 1.261), (-.156, 1.248), (-.322, 1.229), (-.488, 1.209), (-.655, 1.181)], -.655, -.607,
              wing=2.80, canard=.70, surfaces=((1.02, 1.72), (1.80, 2.40)))
CROSS = Kind('nasa_tiltduct_cross', ((.210, 2.109, 3.947), (-3.858, 3.386, 1.481), (3.677, 1.417, 1.972)), 1.006, 1.014,
             [(.100, 1.164), (.010, 1.162), (-.109, 1.151), (-.261, 1.139), (-.414, 1.115), (-.566, 1.089)], -.566, -.424,
             wing=2.64, canard=.665, surfaces=((1.02, 1.62), (1.70, 2.26)))


SILL = [(4.3, 1.66), (3.62, 1.655), (3.40, 1.645), (3.20, 1.60), (3.00, 1.52), (2.84, 1.44), (2.70, 1.38)]    # the foot of the windscreen


def lines(N):
    sill = N.curve(SILL)
    belly = N.curve([(4.4, .87), (3.6, .86), (2.0, .84), (.6, .86), (-.2, .98), (-1.0, 1.36), (-1.8, 1.56), (-2.8, 1.72), (-4.2, 1.90)])
    flash = N.curve([(4.4, 1.03), (3.6, 1.035), (2.4, 1.085), (1.0, 1.14), (.2, 1.22), (-.6, 1.44), (-1.4, 1.66), (-2.4, 1.83), (-4.2, 1.985)])
    wide = N.curve([(4.4, .022), (3.4, .036), (1.5, .048), (-.5, .046), (-2.0, .034), (-4.2, .012)])

    def draw(x, y, z, near, corner):
        box = lambda a, b, c, d, r: corner(near(a - x), near(x - b), near(c - y), near(y - d), r=r)
        under = near(y - belly(x))
        return {
            'panes': {'screen': corner(near(sill(x) - y), near(.028 - z), near(2.815 + .10 * (2.2 - y) - x), r=.06),
                      'quarter': box(2.12, 2.735, 1.36, 1.97, .075), 'door': box(1.30, 1.915, 1.35, 1.96, .075), 'rear': box(.42, 1.075, 1.36, 1.90, .075)},
            'doors': {'entry': (box(1.205, 2.015, .80, 2.05, .10), ['door'])},
            'hatches': {'bay': box(-.86, -.20, 1.12, 1.60, .05), 'baggage': box(-1.62, -1.06, 1.50, 1.84, .05), 'nose': box(3.66, 3.92, .96, 1.22, .035)},
            'grilles': {'cooling': box(-2.16, -1.80, 1.80, 1.92, .03)},
            'paint': [(under, 'belly'), (near(np.abs(y - flash(x)) - wide(x)), 'stripe')],
            'rings': [near(x + 2.52)],
        }
    return draw


def airframe(N, k):
    shape = N.shapes(k.asset)
    hull = N.Hull(shape['hull'])
    fus = N.Fuselage(hull, lines(N))
    fus.skin('airframe')
    wing, canard, fin = (N.Surface(shape['surfaces'][n]) for n in ('wing', 'canard', 'fin'))
    front, rear, nose = k.hinges
    gap = .010
    tail = N.Spindle(rear[1], 0, N.teardrop(-3.40, -3.93, -4.400, .150, .42))

    def wings(p, side):
        (a0, a1), (b0, b1) = k.surfaces
        N.rooted(p, wing, hull, .30, a0, along=.10, across=.11)
        hinge = .73
        N.flapped(p, wing, a0, a1, hinge, name='flaperon')
        N.plain(p, wing, (a1, b0))
        N.flapped(p, wing, b0, b1, hinge, name='aileron')
        n = N.pick(32, 12, 6)
        N.plain(p, wing, (b1, b1 + .02), n=n, ends=(True, False))
        N.tip_knuckle(p, wing, front[0], .150, b1 + .02, k.wing, n=n, fore=2.5 if k is DIRECT else 1.9, aft=3.1, ahead=k is CROSS, y0=front[1])
        for name, s in (('flaperon', a0 + .16), ('flaperon', a1 - .16), ('aileron', b0 + .13), ('aileron', b1 - .13)):
            N.hinge_fairing(p, wing, s, hinge, name=name)
        N.plain(p, canard, (.28, .47), n=n, ends=(False, False))
        N.tip_knuckle(p, canard, nose[0], .140, .47, k.canard, n=n, ahead=True, y0=nose[1])

    def joints(p, side):
        for (x, y, z), base, r in ((front, k.wing, .148), (nose, k.canard, .138), (rear, .128, .122)):
            end = z - k.face - gap
            N.bearing_nose(p, (x, y, base), N.Z, r, end - base + .010, .055, bolts=12 if r > .13 else 10)
        x, y, _ = front                                           # the drive under the wing, its gearbox let into the knuckle
        way = N.Vector((-.10, -.118, 0))
        N.drive_can(p, N.Vector((x, y, k.wing - .235)) + way, N.Z, .20, .046, cable_to=N.Vector((x - .09, y - .055, k.wing - .46)), bracket=(0, .05, 0))
        N.drive_can(p, (x - .10, y - .118, k.wing - .015), N.Z, .040, .036, mat='dark_metal')

    def gear(p, side):
        N.trailing_leg(p, hull, (1.02, .86, .56), (.47, .305, .655), (.255, .185, .755), chord=(.26, .12))

    def fittings(p, side):
        if N.LOD == 2:
            return
        N.step(p, fus, 1.60, .72)
        q, n = fus.side(1.955, 1.42)
        N.door_handle(p, q, n)
        for y in (.95, 1.88):
            q, n = fus.side(1.235, y)
            N.blister(p, q + N.X * .02, -N.X, n, .10, .018, .013, 'body')
        N.louvres(p, fus, -2.15, -1.81, 1.805, 1.915, 4, 'dark_metal')
        N.probe(p, *fus.side(3.78, .905))
        N.static_port(p, *fus.side(-.62, 1.70))
        N.tie_down(p, *fus.bottom(-1.05, .22))
        N.landing_light(p, *fus.bottom(3.86, .15))
        x0, x1, y0, y1 = -.86, -.20, 1.12, 1.60
        for x in np.linspace(x0 + .06, x1 - .06, 6):
            for y in (y0 + .025, y1 - .025):
                N.stud(p, *fus.side(x, y))
        for y in np.linspace(y0 + .09, y1 - .09, 4):
            for x in (x0 + .025, x1 - .025):
                N.stud(p, *fus.side(x, y))
        q, n = fus.side(3.79, 1.09)
        N.stud(p, q + N.Y * .09, n, .008), N.stud(p, q - N.Y * .09, n, .008)

    N.both('airframe__wings', wings)
    N.both('airframe__joints', joints)
    N.both('airframe__gear', gear)
    N.both('airframe__fittings', fittings)

    p = N.Piece('airframe__tail')
    N.rooted(p, fin, hull, 2.02, 2.52, along=.11, across=.10, taper=lambda q: .25 + .75 * N.smooth((-2.6 - q[:, 0]) / .3))
    N.flapped(p, fin, 2.52, 3.08, .66, name='rudder', play=(8, 8))
    N.rooted(p, fin, tail, 3.372, 3.08, along=.05, across=.055)
    tail.draw(p, 'body')
    for y in (2.66, 2.94):
        for s in (1, -1):
            N.hinge_fairing(p, fin, y, fin.straight(.66, 2.52, 3.08, y), s < 0, length=.20, wide=.040, high=.030, name='rudder', ahead=.35, sink=.004)
    p.done()

    p = N.Piece('airframe__centre')
    N.nose_leg(p, hull, 3.33, 0, 0, 3.13)
    q, n = fus.top(-.52, 0)
    N.beacon_base(p, q, n)
    N.antenna(p, *fus.top(-1.35, 0))
    N.antenna(p, *fus.bottom(-.05, 0), high=.11, chord=.10, mat='belly')
    if N.LOD == 0:
        q, n = fus.top(.80, 0)
        p.revolve([(.052, -.005), (.052, .007), (.044, .015), (.02, .018), (0, .0185)], N.F['body'], q, n, 32)
        N.wiper(p, fus, 3.53, .09, 3.22, .075)
    te = tail.x0
    p.revolve([(.030, -.030), (.030, -.004), (.022, .001)], N.F['alloy'], (te + .012, rear[1], 0), -N.X, N.seg(24))
    p.done()
    p = N.Piece('tail_light__lens')
    p.revolve([(.022, -.002), (.018, .010), (0, .014)], N.F[N.WHITE], (te + .012, rear[1], 0), -N.X, N.seg(20))
    p.done()
    p = N.Piece('beacon__lens')
    N.beacon(p, q if N.LOD else fus.top(-.52, 0)[0], n if N.LOD else fus.top(-.52, 0)[1])
    p.done()
    return fus


def cabin(N, fus, rig):
    if N.LOD:
        return
    nav = rig['nav']
    sill = N.curve(SILL)
    deck = lambda x: np.asarray(sill(x)) - .045
    p = N.Piece('cabin__structure')
    start, end = N.coaming(p, fus, nav, deck, 1.38)
    fus.lining('cabin', .16, end + .04, floor=.845, dado=1.20, deck=(start + .03, lambda x: deck(x) - .025))
    N.floor(p, fus, .852, .16, 2.92, rails=(.19, .45))
    N.bulkhead(p, fus, .165, .852)
    at = lambda k: tuple(a + b for a, b in zip(nav, rig[k]))
    N.pilot_stations(p, nav, .852, at('stick'), at('throttle'), .775, 2.86)
    N.cabin_lights(p, fus, .30, 2.55)
    p.done()


def fan(N, k):
    d = N.Duct(k.tip, k.throat, k.outer, .425, k.exit, k.hinge, k.face, .192, -.936, stators=9)
    p = N.Piece('duct__shell')
    d.shell(p)
    d.boss(p, .112)
    p.done()
    p = N.Piece('duct__core')
    if k is DIRECT:
        d.vanes(p, 9, -.250, .165)
        d.centre(p, -.250, .165)
        d.exit_vane(p, k.hinge, .31, .125, name='vane', cone=(-.250, .165))
        # the vane's pins stand on fittings at the wall; a push rod in the lee of the first stator works it
        for s in (1, -1):
            r = d.wall(k.hinge)
            N.LOD or p.block((0, k.hinge, s * (r - .004)), (.090, .075, .016), 'dark_metal', .006)
    else:
        d.strut(p, k.hinge, .335, .088)
        for i in range(5):
            d._vane(p, -math.pi / 2 + math.pi * 2 * (i + 1) / 6, -.300, .155, .095, 'dark_metal', lean=(16, 7))
        d.centre(p, -.262, .345)
        # the right-angle gearbox shows as a bulge on the hinge side, its cover bolted on
        p.turn([(.190, -.085), (.212, -.070), (.218, -.030), (.218, .030), (.212, .070), (.190, .085)], 'nacelle', (0, k.hinge, 0), N.Y, 48)
        p.turn([(.112, .195), (.112, .226), (.104, .232), (.070, .232)], 'alloy', (0, k.hinge, 0), -N.Z, 36)
        p.nuts((0, k.hinge, -.230), -N.Z, .094, 10, .008)
    p.done()
    p = N.Piece('lamp__lens')
    d.lamp(p, N.GREEN, .285)
    p.done()
    if N.LOD == 0:
        p = N.Piece('duct__bezel')                                # every duct has the seat of the lamp; the outer pair carries it
        q, n = d.onto(np.array((0., .285, 1.)))
        N.bezel(p, N.Vector(q), N.Vector(n), N.Y)
        p.done()
    hub, blades = N.Piece('rotor__hub'), N.Piece('rotor__blades')
    N.ducted_rotor(hub, blades, k.tip, .205, 8, -1, nose=.355, phase=math.radians(9))
    hub.done(), blades.done()


def model(N, k):
    fus = airframe(N, k)
    cabin(N, fus, RIGS[k.asset]['cabin'])
    fan(N, k)
