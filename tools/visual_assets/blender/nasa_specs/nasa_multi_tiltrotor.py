"""NASA multi-tiltrotor reference aircraft: six proprotors on six nacelles that lean forward for cruise.

The tip nacelles hang on spindles in the wing's end ribs, the front ones between the two cheeks of a boom's fork. The rear
pair carries two rotors each, one over the other and turning against each other. Its axis lies behind and below the wing and
its discs come to stand just behind the wing in cruise, so no boom from the wing can reach the axis without crossing them:
the rear nacelles hang on arms out of the fuselage instead, and the booms end under the wing. The file rests in hover.
"""
import math

import numpy as np
from nasa_rigs import RIGS

TIP, FORK, REAR = (1.675, 2.168, 5.250), (3.073, 2.172, 2.415), (-.285, 1.752, 2.415)     # the axes, starboard
DOWN_TIP, DOWN_FORK, DOWN_REAR, GAP = .991, .357, .847, .259       # from the (upper) hub down to its axis; between the two hubs
BLADE, SPIN, NOSE = 1.400, .195, .540
WING_END, TIP_FACE, ARM_END, ARM_FACE = 4.860, .236, 2.050, .206    # where the ribs end; the flanges, from the middle of a nacelle
SILL = [(4.2, 1.64), (3.49, 1.635), (3.27, 1.625), (3.07, 1.58), (2.87, 1.50), (2.71, 1.42), (2.57, 1.36)]    # the foot of the windscreen


def lines(N):
    sill = N.curve(SILL)
    belly = N.curve([(4.3, .88), (3.6, .86), (2.0, .84), (.6, .86), (-.2, .96), (-1.0, 1.26), (-1.8, 1.52), (-2.8, 1.74), (-4.2, 1.93)])
    flash = N.curve([(4.3, 1.03), (3.5, 1.035), (2.4, 1.085), (1.0, 1.14), (.2, 1.20), (-.6, 1.36), (-1.4, 1.60), (-2.4, 1.83), (-4.2, 1.99)])
    wide = N.curve([(4.3, .022), (3.3, .036), (1.5, .048), (-.5, .046), (-2.0, .034), (-3.2, .022), (-3.8, -.02), (-4.3, -.02)])

    def draw(x, y, z, near, corner):
        box = lambda a, b, c, d, r: corner(near(a - x), near(x - b), near(c - y), near(y - d), r=r)
        return {
            'panes': {'screen': corner(near(sill(x) - y), near(.028 - z), near(2.690 + .10 * (2.2 - y) - x), r=.06),
                      'quarter': box(1.99, 2.605, 1.35, 1.96, .075), 'door': box(1.17, 1.785, 1.34, 1.95, .075), 'rear': box(.29, .945, 1.35, 1.89, .075)},
            'doors': {'entry': (box(1.075, 1.885, .80, 2.04, .10), ['door'])},
            'hatches': {'bay': box(-.92, -.26, 1.06, 1.50, .05), 'baggage': box(-1.86, -1.28, 1.58, 1.92, .05), 'nose': box(3.52, 3.78, .96, 1.22, .035)},
            'grilles': {'cooling': box(-2.34, -1.98, 1.90, 2.02, .03)},
            'paint': [(near(y - belly(x)), 'belly'), (near(np.abs(y - flash(x)) - wide(x)), 'stripe')],
            'rings': [near(x + 2.62)],
        }
    return draw


def raised(N):
    """The tail cone filled out round so that the tailplane's root lies inside it."""
    around = N.curve([(-4.30, .004), (-4.145, .012), (-4.10, .040), (-4.02, .072), (-3.85, .104), (-3.60, .140), (-3.35, .160), (-3.05, .165), (-2.8, .165)])

    def lift(P):
        x, y, z = P[..., 0], P[..., 1], P[..., 2]
        gap = around(x) - np.hypot(y - 2.030, z)
        return .012 * np.log1p(np.exp(np.clip(gap / .012, -40, 40))) * N.smooth((-2.65 - x) / .35)
    return lift


def boom(N):
    """From the fork to the wing's trailing edge: boxy where the fork grows out of it, hung under the wing, its tail let
    into the wing's underside ahead of where the rear spinner comes past."""
    return N.Boom([(1.12, 2.088), (1.168, 2.080), (1.258, 2.058), (1.36, 2.012), (1.528, 1.9515), (2.665, 1.9515)], FORK[2],
                  [(1.12, .006), (1.144, .040), (1.168, .062), (1.258, .118), (1.378, .170), (1.528, .207), (1.678, .2205), (2.665, .2205)],
                  [(1.12, .004), (1.168, .030), (1.258, .062), (1.378, .130), (1.528, .2205), (2.665, .2205)],
                  [(1.12, .004), (1.144, .026), (1.168, .042), (1.258, .102), (1.36, .150), (1.498, .198), (1.678, .2205), (2.665, .2205)],
                  [(1.12, 2.0), (1.528, 2.4), (2.10, 2.4), (2.55, 5.0), (2.665, 5.0)])


def airframe(N, shape):
    hull = N.Hull(shape['hull'], raised(N))
    fus = N.Fuselage(hull, lines(N))
    fus.skin('airframe')
    wing, plane, fin = (N.Surface(shape['surfaces'][n]) for n in ('wing', 'tail', 'fin'))
    m = N.pick(22, 12, 6)
    arm = N.foil_shape([(.40, REAR[0], .74), (1.20, REAR[0], .62), (ARM_END, REAR[0], .54)], (.200, .185, .170), REAR[1])
    n = N.pick(26, 12, 6)

    def wings(p, side):
        hinge = .73
        spans = (('flaperon', 1.02, 2.12), ('aileron_inner', 2.71, 3.72), ('aileron_outer', 3.80, 4.56))
        N.rooted(p, wing, hull, .30, 1.02, along=.10, across=.11)
        N.plain(p, wing, (2.12, 2.71))
        N.plain(p, wing, (3.72, 3.80))
        for name, a, b in spans:
            N.flapped(p, wing, a, b, hinge, name=name)
            for s in (a + .17, b - .17):
                N.hinge_fairing(p, wing, s, hinge, name=name)
        N.plain(p, wing, (4.56, 4.60), n=n, ends=(True, False))
        N.tip_knuckle(p, wing, TIP[0], .150, 4.60, WING_END, n=n, fore=1.9, aft=3.1, y0=TIP[1])
        N.bearing_nose(p, (TIP[0], TIP[1], WING_END), N.Z, .148, TIP[2] - TIP_FACE - .010 - WING_END + .010, .055, bolts=10)
        way = N.Vector((-.10, -.152, 0))                          # the conversion drive under the wing, its gearbox let into the housing
        x, y = TIP[:2]
        N.drive_can(p, N.Vector((x, y, WING_END - .235)) + way, N.Z, .20, .046, ribs=5, cable_to=N.Vector((x - .09, y - .085, WING_END - .46)), bracket=(0, .05, 0))
        N.drive_can(p, N.Vector((x, y, WING_END - .015)) + way, N.Z, .040, .036, mat='dark_metal')

    def booms(p, side):
        b = boom(N)
        b.draw(p, 'boom', n=36, steps=N.pick(28, 14, 7))
        end = [b.ring(b.x1, N.seg(36)), b.ring(b.x1, N.seg(36), .94) + (.010, 0, 0)]
        N.loft_out(p, end, 'boom')
        N.cap(p, end, -1, 'dark_metal')
        N.fork(p, FORK, .342, .037, .112, (2.600, 1.826, 2.077))
        x, y, z = FORK
        N.drive_can(p, (x, y, z + .171 + .037 + .014 + .115), -N.Z, .115, .052, ribs=5)
        p.hose([(x + a, y + b, z + c) for a, b, c in ((0, 0, .362), (-.045, -.030, .392), (-.130, -.080, .345), (-.230, -.125, .250), (-.340, -.165, .224), (-.440, -.185, .222), (-.500, -.190, .170))], .009)
        if N.LOD == 0:
            N.panel_line(p, b, b.ring(2.28, 44))
            for k in range(8):
                a = 2 * math.pi * (k + .5) / 8
                q, d = b.onto(np.array((2.31, 1.9515 + .3 * math.sin(a), z + .3 * math.cos(a))))
                N.stud(p, N.Vector(q), N.Vector(d))
            loop = [(2.10 + .14 * math.copysign(abs(math.cos(t)) ** .3, math.cos(t)), 1.930 + .070 * math.copysign(abs(math.sin(t)) ** .3, math.sin(t)), z + .4) for t in np.linspace(0, 2 * math.pi, 44, endpoint=False)]
            N.panel_line(p, b, loop)
            for u in (-.115, .115):
                for v in (-.048, .048):
                    q, d = b.onto(np.array((2.10 + u, 1.930 + v, z + .22)))
                    N.stud(p, N.Vector(q), N.Vector(d))

    def arms(p, side):
        x, y, z = REAR
        N.rooted(p, arm, hull, .42, 1.12, along=.10, across=.11, n=m)
        N.plain(p, arm, N.pick((1.12, 1.78), (1.12, 1.78), (1.12, 1.78)), n=m, ends=(True, False))
        N.tip_knuckle(p, arm, x, .140, 1.78, ARM_END, n=m, fore=1.35, aft=2.4, ahead=True, y0=y)
        N.bearing_nose(p, (x, y, ARM_END), N.Z, .138, z - ARM_FACE - .010 - ARM_END + .010, .055, bolts=10)
        way = N.Vector((-.105, -.118, 0))
        N.drive_can(p, N.Vector((x, y, ARM_END - .235)) + way, N.Z, .20, .046, ribs=5, cable_to=N.Vector((x - .06, y - .050, ARM_END - .46)), bracket=(0, .05, 0))
        N.drive_can(p, N.Vector((x, y, ARM_END - .015)) + way, N.Z, .040, .036, mat='dark_metal')

    def tail(p, side):
        N.rooted(p, plane, hull, .02, .40, along=.06, across=.06)
        N.flapped(p, plane, .40, 1.34, .68, name='elevator')
        N.round_tip(p, plane, 1.34, 1.442)
        for s in (.56, 1.16):
            N.hinge_fairing(p, plane, s, .68, length=.16, wide=.030, high=.044, name='elevator')

    def gear(p, side):
        N.trailing_leg(p, hull, (1.08, .86, .56), (.53, .305, .655), (.315, .185, .755), chord=(.26, .12))

    def fittings(p, side):
        if N.LOD == 2:
            return
        N.step(p, fus, 1.47, .72)
        N.door_handle(p, *fus.side(1.825, 1.41))
        for v in (.95, 1.87):
            q, d = fus.side(1.105, v)
            N.blister(p, q + N.X * .02, -N.X, d, .10, .018, .013, 'body')
        N.louvres(p, fus, -2.33, -1.99, 1.905, 2.015, 4, 'dark_metal')
        N.probe(p, *fus.side(3.64, .905))
        N.static_port(p, *fus.side(-1.10, 1.80))
        N.tie_down(p, *fus.bottom(-1.18, .22))
        N.landing_light(p, *fus.bottom(3.72, .15))
        for v in np.linspace(-.86, -.32, 6):
            for w in (1.085, 1.475):
                N.stud(p, *fus.side(v, w))
        for w in np.linspace(1.15, 1.41, 4):
            for v in (-.895, -.285):
                N.stud(p, *fus.side(v, w))
        q, d = fus.side(3.65, 1.09)
        N.stud(p, q + N.Y * .09, d, .008), N.stud(p, q - N.Y * .09, d, .008)

    N.both('airframe__wings', wings)
    N.both('airframe__booms', booms)
    N.both('airframe__arms', arms)
    N.both('airframe__tailplane', tail)
    N.both('airframe__gear', gear)
    N.both('airframe__fittings', fittings)

    p = N.Piece('airframe__fin')
    N.rooted(p, fin, hull, 2.04, 2.52, along=.10, across=.09, taper=lambda q: .25 + .75 * N.smooth((-2.9 - q[:, 0]) / .3))
    line = lambda s: fin.straight(.68, 2.52, 3.00, s)               # one rudder in two colours: one straight hinge
    N.flapped(p, fin, 2.52, 3.00, .68, name='rudder', play=(8, 3))
    N.flapped(p, fin, 3.00, 3.34, (.68, line(3.34)), 'accent', name='rudder', play=(3, 8))
    N.round_tip(p, fin, 3.34, 3.442, 'accent')
    for v, mat in ((2.66, 'body'), (2.90, 'body'), (3.20, 'accent')):
        for s in (1, -1):
            N.hinge_fairing(p, fin, v, line(v), s < 0, length=.18, wide=.036, high=.027, mat=mat, name='rudder', ahead=.07 / .18, sink=.004)
    p.done()

    p = N.Piece('airframe__centre')
    N.nose_leg(p, hull, 3.145, 0, 0, 2.945)
    q, d = fus.top(-.62, 0)
    N.beacon_base(p, q, d)
    N.antenna(p, *fus.top(-1.45, 0))
    N.antenna(p, *fus.bottom(-.18, 0), high=.11, chord=.10, mat='belly')
    if N.LOD == 0:
        N.wiper(p, fus, 3.40, .09, 3.09, .075)
        t, k = fus.top(.68, 0)
        p.turn([(.052, -.005), (.052, .007), (.044, .015), (.02, .018), (0, .0185)], 'body', t, k, 32)
    end = N.Vector((-4.118, 2.030, 0))
    p.turn([(.032, -.030), (.032, -.004), (.024, .001)], 'alloy', end, -N.X, 24)
    p.done()
    p = N.Piece('tail_light__lens')
    p.turn([(.024, -.002), (.019, .010), (0, .014)], N.WHITE, end, -N.X, 24)
    p.done()
    p = N.Piece('beacon__lens')
    N.beacon(p, q, d)
    p.done()
    return fus


def turning(N):
    """What is drawn about a rotor hub, shaft up."""
    p = N.Piece('tipnacelle__body')
    body = N.motor_nacelle(p, [(-.078, .205), (-.150, .214), (-.460, .2205), (-.800, .2155), (-1.10, .200), (-1.36, .171), (-1.58, .131), (-1.72, .097), (-1.799, .070)], -.140,
                           seams=(-.560,), chin=(-.215, .080, .048), steps=17)
    N.hinge_boss(p, -DOWN_TIP, .11, TIP_FACE)
    p.done()
    p = N.Piece('lamp__lens')
    N.flush_light(p, N.Vector((0, -.42, float(body(-.42)) - .001)), N.Z, N.Y, N.GREEN)
    p.done()
    if N.LOD == 0:
        p = N.Piece('tipnacelle__bezel')
        N.bezel(p, N.Vector((0, -.42, float(body(-.42)) - .001)), N.Z, N.Y)
        p.done()

    p = N.Piece('boomnacelle__body')
    N.motor_nacelle(p, [(-.078, .183), (-.130, .188), (-.210, .183), (-.285, .166), (-.357, .158), (-.450, .156), (-.560, .140), (-.640, .112), (-.672, .096)], -.135, seams=(-.300,))
    for s in (1, -1):                                              # the trunnions between the cheeks
        p.turn([(.098, .10), (.092, .160), (.086, .166), (.040, .166)], 'alloy', (0, -DOWN_FORK, 0), N.Z * s, 32)
    p.done()

    p = N.Piece('rearnacelle__body')
    top = -GAP - .078
    N.motor_nacelle(p, [(top, .183), (top - .06, .188), (-.52, .186), (-.68, .178), (-.847, .168), (-.930, .150), (-.990, .122), (-1.018, .104)], top - .060, seams=(-.600,),
                    chin=(-.470, .066, .042))
    N.hinge_boss(p, -DOWN_REAR, .09, ARM_FACE)
    p.turn([(.088, top - .01), (.088, -.050)], 'alloy', n=32)       # the still sleeve round the upper rotor's shaft
    p.done()

    kw = dict(spin=SPIN, spinner='nacelle')
    hub, blades = N.Piece('rotor__hub'), N.Piece('rotor__blades')
    N.open_rotor(hub, blades, BLADE, 8, -1, nose=NOSE, chord=.088, phase=math.radians(.5), twist=(44, 15), detail=(10, 7, 12, 40), **kw)
    hub.done(), blades.done()
    hub, blades = N.Piece('upper__hub'), N.Piece('upper__blades')
    # The trailing edge stands 1.131 m from the rear hinge, the hub .847 m: a spinner under .284 m high swings past it.
    N.open_rotor(hub, blades, BLADE, 2, -1, nose=.250, chord=.135, phase=math.radians(-59), twist=(40, 13), detail=(12, 8, 14, 40), **kw)
    hub.done(), blades.done()
    hub, blades = N.Piece('lower__hub'), N.Piece('lower__blades')
    N.open_rotor(hub, blades, BLADE, 2, -1, nose=NOSE, chord=.135, phase=math.radians(31), twist=(40, 13), drum=(.078, .094), detail=(12, 8, 14, 40), **kw)
    hub.done(), blades.done()


def cabin(N, fus, rig):
    if N.LOD:
        return
    nav, y = rig['nav'], rig['floor']
    sill = N.curve(SILL)
    deck = lambda x: np.asarray(sill(x)) - .045
    p = N.Piece('cabin__structure')
    start, end = N.coaming(p, fus, nav, deck, 1.36)
    fus.lining('cabin', .04, end + .04, floor=y - .007, dado=1.19, deck=(start + .03, lambda x: deck(x) - .025))
    N.floor(p, fus, y, .04, 2.79, rails=(.19, .45))
    N.bulkhead(p, fus, .045, y)
    at = lambda k: tuple(a + b for a, b in zip(nav, rig[k]))
    N.pilot_stations(p, nav, y, at('stick'), at('throttle'), .765, 2.73)
    N.cabin_lights(p, fus, .18, 2.43)
    p.done()


def model(N):
    fus = airframe(N, N.shapes('nasa_multi_tiltrotor'))
    cabin(N, fus, RIGS['nasa_multi_tiltrotor']['cabin'])
    turning(N)
