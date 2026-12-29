"""NASA lift+cruise reference aircraft: eight lifting rotors on four booms under the wing, a pusher propeller on the tail.

A boom runs from the front motor to the rear one and swells over the wing it carries. The front motors hang under the
booms with their rotors below them, the rear ones stand on short pylons; the inner four lean outward by 8 degrees. The
blades are parked along the booms as the published model has them. Nothing on this aircraft tilts.
"""
import math

import numpy as np
from nasa_rigs import RIGS

SILL = [(4.3, 1.905), (3.80, 1.895), (3.55, 1.88), (3.30, 1.845), (3.05, 1.76), (2.86, 1.67), (2.66, 1.605)]    # the foot of the windscreen
TAIL = 2.412                                                      # height of the pusher's shaft
# booms: height, |z|, nose, tail, how far the saddle stands over the wing; rotors: hub, lean outward (sine), up or hung
BOOMS = {'inner': (2.446, 2.500, 3.761, -1.118, .130), 'outer': (2.360, 5.715, 3.622, -1.194, .064)}
LIFT = (('outer', (3.356409, 2.089404, 5.715), 0.0, True), ('outer', (-.950415, 2.784348, 5.715), 0.0, False),
        ('inner', (3.490521, 2.183892, 2.576), .139173, True), ('inner', (-.816303, 2.872740, 2.576), .139173, False))
HIGH, STAND, CAN = .135, .050, .195                               # the motors


def lines(N):
    sill = N.curve(SILL)
    belly = N.curve([(4.4, 1.11), (3.6, 1.07), (2.0, 1.02), (.6, 1.03), (.1, 1.11), (-.35, 1.44), (-.8, 1.74), (-1.4, 1.875), (-2.6, 2.05), (-3.7, 2.21)])
    flash = N.curve([(4.4, 1.31), (3.4, 1.32), (2.4, 1.36), (1.0, 1.41), (.2, 1.48), (-.5, 1.68), (-1.2, 1.90), (-2.2, 2.08), (-3.7, 2.31)])
    wide = N.curve([(4.4, .022), (3.4, .036), (1.5, .050), (-.5, .046), (-2.0, .034), (-3.7, .012)])

    def draw(x, y, z, near, corner):
        box = lambda a, b, c, d, r: corner(near(a - x), near(x - b), near(c - y), near(y - d), r=r)
        return {
            'panes': {'screen': corner(near(sill(x) - y), near(.028 - z), near(2.765 + .10 * (2.58 - y) - x), r=.06),
                      'quarter': box(2.07, 2.68, 1.61, 2.235, .075), 'door': box(1.25, 1.865, 1.60, 2.225, .075), 'rear': box(.37, 1.025, 1.61, 2.17, .075)},
            'doors': {'entry': (box(1.155, 1.965, 1.245, 2.335, .10), ['door'])},
            'hatches': {'bay': box(-.74, -.16, 1.84, 2.24, .05), 'baggage': box(-1.62, -1.02, 2.06, 2.40, .05), 'nose': box(3.62, 3.88, 1.18, 1.44, .035)},
            'grilles': {'cooling': box(-2.12, -1.76, 2.32, 2.44, .03)},
            'paint': [(near(y - belly(x)), 'belly'), (near(np.abs(y - flash(x)) - wide(x)), 'stripe')],
            'rings': [near(x + 2.45), near(x + 4.02)],
        }
    return draw


def raised(N):
    """What stands on the fitted hull: the fairing over the middle of the wing, and the tail filled out round for the motor."""
    def lift(P):
        x, y, z = P[..., 0], P[..., 1], np.abs(P[..., 2])
        roof = .176 * N.smooth((x + .75) / 1.35) * (1 - N.smooth((x - 1.90) / .82)) * (1 - N.smooth((z - .44) / .42)) * N.smooth((y - 2.15) / .30)
        gap = .206 - np.hypot(y - TAIL, z)
        tail = .02 * np.log1p(np.exp(np.clip(gap / .02, -40, 40))) * N.smooth((-3.72 - x) / .80) * (1 - N.smooth((-4.63 - x) / .10))
        return roof + tail
    return lift


def boom(N, name, hub):
    """hub: the front rotor's (x, height of the motor's seat over the boom's line, |z| of it)."""
    y, z, nose, tail, hump = BOOMS[name]
    r, (x, seat, zs) = .1524, hub
    a = nose - x
    paddle = [(x + a * math.sin(t), .216 * max(math.cos(t), 0) ** .8) for t in np.linspace(0, math.pi / 2, 7)]
    side = paddle + [(x - .10, .214), (x - .24, .190), (x - .42, .160), (x - .60, r)]
    up = [(q, w * .52) for q, w in paddle] + [(x - .12, .118), (x - .30, .136), (x - .60, r)]
    low = [(q, w / .216 * seat) for q, w in paddle] + [(x - .12, seat * 1.02), (x - .26, seat * .7 + r * .3), (x - .46, r * .97), (x - .60, r)]
    end = [(tail + .62, r), (tail + .44, .149), (tail + .26, .137), (tail + .13, .113), (tail + .05, .076), (tail + .012, .036), (tail, 0)]
    over = [(2.60, 0), (2.38, hump * .10), (2.02, hump * .82), (1.72, hump), (1.15, hump), (.75, hump * .72), (.36, hump * .12), (.10, 0)]
    line = [(nose, zs), (x - .10, zs), (x - .35, zs * .6 + z * .4), (x - .70, z), (0, z), (tail, z)]
    return N.Boom(y, sorted(line), sorted(side + end), sorted(up + [(q, r + h) for q, h in over] + end), sorted(low + end))


def lift_hubs(side):
    """The four motors of one side; the front inner one of the port side stands 98 mm nearer to the fuselage."""
    return [(n, (h[0], h[1], 2.478024) if side < 0 and n == 'inner' and hung else h, lean, hung) for n, h, lean, hung in LIFT]


def seat(hub, lean, hung):
    up = np.array((0, math.sqrt(1 - lean * lean), lean))
    return np.array(hub) + up * (1 if hung else -1) * (STAND + HIGH + .012), up


def side_booms(N, side):
    out = {}
    for name, hub, lean, hung in lift_hubs(side):
        if hung:
            q, _ = seat(hub, lean, hung)
            out[name] = boom(N, name, (hub[0], BOOMS[name][0] - q[1] - .012, q[2]))
    return out


def airframe(N, shape):
    hull = N.Hull(shape['hull'], raised(N))
    fus = N.Fuselage(hull, lines(N))
    fus.skin('airframe')
    wing, plane, fin = (N.Surface(shape['surfaces'][n]) for n in ('wing', 'tail', 'fin'))
    pod = N.Lump((1.13, 1.010, .810), .66, 1.09, .205, .457)

    def wings(p, side):
        booms = side_booms(N, side)
        zi, zo = BOOMS['inner'][1], BOOMS['outer'][1]
        N.rooted(p, wing, hull, .10, 1.12, along=.11, across=.12)
        N.rooted(p, wing, booms['inner'], zi, 2.12, along=.06, across=.05, n=N.pick(15, 9, 5))
        N.rooted(p, wing, booms['inner'], zi, 2.88, along=.06, across=.05, n=N.pick(15, 9, 5))
        N.rooted(p, wing, booms['outer'], zo, 5.34, along=.05, across=.045, n=N.pick(15, 9, 5))
        N.rooted(p, wing, booms['outer'], zo, 6.09, along=.05, across=.045, n=N.pick(15, 9, 5))
        flaps = (('flaperon_inner', 1.12, 2.12, .74), ('flaperon_outer', 2.88, 4.09, .74), ('aileron_inner', 4.09, 5.34, .74), ('aileron_outer', 6.09, 6.95, .72))
        for name, a, b, hinge in flaps:
            N.flapped(p, wing, a, b, hinge, name=name)
            for s in (a + .20, b - .20):
                N.hinge_fairing(p, wing, s, hinge, length=.18, wide=.034, high=.050, name=name)
        N.plain(p, wing, N.pick((6.95, 7.08, 7.2, 7.32, 7.42, 7.51, 7.59), (6.95, 7.25, 7.45, 7.59), (6.95, 7.35, 7.59)), ends=(True, False))
        N.round_tip(p, wing, 7.59, 7.696)

    def carriers(p, side):
        booms = side_booms(N, side)
        for k, b in booms.items():
            b.draw(p, 'boom')
            y, z, nose, tail, hump = BOOMS[k]
            for x in (2.44, .06):                                 # the joints between saddle and boom
                a = np.linspace(0, 2 * math.pi, 40, endpoint=False)
                N.panel_line(p, b, b.ring(x, len(a)))
            if N.LOD == 0:
                for x in (2.48, .02):
                    for i in range(8):
                        a = 2 * math.pi * (i + .5) / 8
                        q, n = b.onto(np.array((x, y + .2 * math.sin(a), z + .2 * math.cos(a))))
                        N.stud(p, N.Vector(q), N.Vector(n))
                for x in (2.66, -.36):               # a cover over the motor's controller, low on the outside
                    a = math.radians(-22)
                    loop = [(x + .16 * math.copysign(abs(math.cos(t)) ** .35, math.cos(t)), y + .3 * math.sin(a + .30 * math.copysign(abs(math.sin(t)) ** .35, math.sin(t))),
                             z + .3 * math.cos(a + .30 * math.copysign(abs(math.sin(t)) ** .35, math.sin(t)))) for t in np.linspace(0, 2 * math.pi, 40, endpoint=False)]
                    N.panel_line(p, b, loop)
                    for t in (-.13, .13):
                        for u in (-.25, .25):
                            q, n = b.onto(np.array((x + t, y + .3 * math.sin(a + u), z + .3 * math.cos(a + u))))
                            N.stud(p, N.Vector(q), N.Vector(n), .0045)
        for name, hub, lean, hung in lift_hubs(side):
            b, (face, up) = booms[name], seat(hub, lean, hung)
            if hung:
                N.motor_seat(p, face, -up, CAN + .004, .075, 'boom')
            else:
                N.motor_mount(p, b, face, up, CAN * .92, (.40, .130), b.y + .02, 'boom', power=3.2, along=.055, across=.045, shift=.05)

    def sponson(p, side):
        rows = pod.rows(.42, N.pick(13, 6, 4), N.pick(56, 24, 14))
        fillet, top = N.fair(rows, hull, .05, .06, N.pick(6, 3, 2))
        N.loft_out(p, fillet, 'body')
        N.loft_out(p, N.follow(rows, top, N.pick(12, 5, 3)), 'body', (False, True))
        q, n = (N.Vector(v) for v in pod.onto(np.array((1.38, 1.178, 1.075))))   # air for the battery, on the shoulder
        N.scoop(p, q, -N.X, n, .17, .050, .40)
        loop = [(.98 + .24 * math.copysign(abs(math.cos(t)) ** .3, math.cos(t)), 1.0 + .062 * math.copysign(abs(math.sin(t)) ** .3, math.sin(t)), 1.5) for t in np.linspace(0, 2 * math.pi, 44, endpoint=False)]
        N.panel_line(p, pod, loop)
        for x in np.linspace(.78, 1.18, 5) if N.LOD == 0 else ():
            for y in (.955, 1.045):
                q, n = pod.onto(np.array((x, y, 1.5)))
                N.stud(p, N.Vector(q), N.Vector(n))
        N.trailing_leg(p, pod, (.86, .96, .74), (.62, .455, .735), (.225, .265, .915), radius=.265, width=.20, chord=(.30, .13), thick=(.085, .052))

    def tail(p, side):
        N.rooted(p, plane, hull, .02, .52, along=.07, across=.08)
        N.flapped(p, plane, .52, 1.88, .66, name='elevator')
        N.round_tip(p, plane, 1.88, 1.987)
        for s in (.78, 1.60):
            N.hinge_fairing(p, plane, s, .66, length=.16, wide=.030, high=.042, name='elevator')

    def fittings(p, side):
        if N.LOD == 2:
            return
        N.door_handle(p, *fus.side(1.905, 1.60))
        for v in (1.40, 2.16):
            q, n = fus.side(1.185, v)
            N.blister(p, q + N.X * .02, -N.X, n, .10, .018, .013, 'body')
        N.louvres(p, fus, -2.11, -1.77, 2.325, 2.435, 4, 'dark_metal')
        N.probe(p, *fus.side(3.80, 1.08))
        N.static_port(p, *fus.side(-.45, 2.36))
        N.tie_down(p, *fus.bottom(-1.05, .22))
        N.landing_light(p, *fus.bottom(3.92, .15))
        for v in np.linspace(-.68, -.22, 5):
            for w in (1.865, 2.215):
                N.stud(p, *fus.side(v, w))
        for w in np.linspace(1.95, 2.13, 3):
            for v in (-.715, -.185):
                N.stud(p, *fus.side(v, w))
        q, n = fus.side(3.75, 1.31)
        N.stud(p, q + N.Y * .09, n, .008), N.stud(p, q - N.Y * .09, n, .008)
        q, n, along = tip_light(N, wing)
        N.bezel(p, q, n, along)
        q, n = fus.side(-3.55, 2.36)                              # air for the pusher's motor
        N.scoop(p, q, -N.X, n, .15, .042, .36)

    N.both('airframe__wings', wings)
    N.both('airframe__booms', carriers)
    N.both('airframe__sponsons', sponson)
    N.both('airframe__tailplane', tail)
    N.both('airframe__fittings', fittings)

    p = N.Piece('airframe__fin')
    N.rooted(p, fin, hull, 2.45, 3.00, along=.12, across=.10, taper=lambda q: .25 + .75 * N.smooth((-1.75 - q[:, 0]) / .4))
    line = lambda s: fin.straight(.70, 3.00, 3.76, s)               # one rudder in two colours: one straight hinge
    N.flapped(p, fin, 3.00, 3.76, .70, name='rudder', gap=12 * N.MM, play=(12, 3))
    N.flapped(p, fin, 3.76, 4.12, (.70, line(4.12)), 'accent', name='rudder', gap=12 * N.MM, play=(3, 12))
    N.round_tip(p, fin, 4.12, 4.277, 'accent')
    for v, mat in ((3.18, 'body'), (3.58, 'body'), (3.98, 'accent')):
        for s in (1, -1):
            N.hinge_fairing(p, fin, v, line(v), s < 0, length=.20, wide=.040, high=.030, mat=mat, name='rudder', ahead=.35, sink=.004)
    p.done()

    p = N.Piece('airframe__pusher')                               # the motor's cowl: a ring behind the tail cone, its hot air out of a slot
    at, back = (-4.600, TAIL, 0), -N.X
    p.turn([(.206, -.02), (.2075, 0), (.2085, .040)], 'body', at, back, 48)
    p.turn([(.2085, .040), (.180, .046), (.176, .062)], 'shade', at, back, 48)
    p.turn([(.176, .062), (.188, .068), (.2085, .070), (.2095, .076), (.2095, .160), (.204, .170), (.160, .1725), (.070, .1725)], 'body', at, back, 48)
    p.turn([(.070, .1725), (.070, .196), (0, .196)], 'steel', at, back, 28)
    if N.LOD == 0:
        for i in range(20):
            a = 2 * math.pi * i / 20
            d, tan = N.Vector((0, math.cos(a), math.sin(a))), N.Vector((0, -math.sin(a), math.cos(a)))
            p.box(N.Vector(at) + back * .055 + d * .192, (.032, .030, .006), N.F['alloy'], axes=(d, back, tan))
        p.nuts(N.Vector(at) + back * .172, back, .115, 10, .010)
        a = np.linspace(0, 2 * math.pi, 48, endpoint=False)
        for i in range(14):
            q = N.Vector(at) + back * .118 + N.Vector((0, math.cos(2 * math.pi * i / 14), math.sin(2 * math.pi * i / 14))) * .2095
            N.stud(p, q, (q - N.Vector((q.x, TAIL, 0))).normalized())
    p.done()

    p = N.Piece('airframe__centre')
    N.nose_leg(p, hull, 3.43, 0, 0, 3.265, radius=.265, width=.18, stub=.05)
    q, n = fus.top(-.60, 0)
    N.beacon_base(p, q, n)
    N.antenna(p, *fus.top(-1.12, 0))
    N.antenna(p, *fus.bottom(-.62, 0), high=.11, chord=.10, mat='belly')
    if N.LOD == 0:
        N.wiper(p, fus, 3.70, .09, 3.32, .075)
        t, m = fus.top(1.40, 0)
        p.turn([(.052, -.005), (.052, .007), (.044, .015), (.02, .018), (0, .0185)], 'body', t, m, 32)
    le, te, half, _ = fin.foil(4.185)                             # the white light stands on the trailing edge of the fin, on the fixed tip over the rudder
    end = N.Vector((te + .014, 4.185, 0))
    p.turn([(0, -.070), (.014, -.060), (.021, -.036), (.022, -.004), (.018, .000)], 'accent', end, -N.X, 20)
    p.done()
    p = N.Piece('tail_light__lens')
    p.turn([(.018, -.001), (.016, .010), (.009, .018), (0, .021)], N.WHITE, end, -N.X, 20)
    p.done()
    p = N.Piece('beacon__lens')
    N.beacon(p, q, n)
    p.done()
    p = N.Piece('lamp__lens')
    q, n, along = tip_light(N, wing)
    N.flush_light(p, q, n, along, N.GREEN)
    p.done()
    return fus


def tip_light(N, w):
    """A place on the raked leading edge near the tip, with the way out and the way along it."""
    edge = lambda s: N.Vector((w.foil(s)[0], float(w.foil(s)[3](np.array(0.))), s))
    s = 7.50
    along = (edge(s - .03) - edge(s + .03)).normalized()
    out = N.Vector((-along.z, 0, along.x))
    out = (out if out.x > 0 else -out).normalized()
    return edge(s) - out * .006, out, along


def turning(N):
    """What is drawn about a hub: the two ways a motor stands, the lifting rotors in their parked places, the propeller."""
    for name, hung in (('hung', True), ('stood', False)):
        p = N.Piece(f'motor{name}__can')
        N.lift_motor(p, (0, 0, 0), CAN, HIGH, STAND, 'boom', hung)
        p.done()
    for name, first, hung in (('fronto', 12.9, True), ('rearo', -10.7, False), ('fronti', -10.7, True), ('reari', 12.9, False)):
        hub, blades = N.Piece(name + '__hub'), N.Piece(name + '__blades')
        N.lift_rotor(hub, blades, 1.524, 2, -1, phase=math.radians(first), hung=hung)
        hub.done(), blades.done()
    hub, blades = N.Piece('pusher__hub'), N.Piece('pusher__blades')
    N.open_rotor(hub, blades, 1.3716, 6, -1, spin=.205, nose=.208, chord=.125, phase=math.radians(22.5), twist=(56, 24), spinner='nacelle', pusher=True, blunt=1.05)
    hub.done(), blades.done()


def cabin(N, fus, rig):
    if N.LOD:
        return
    nav, y = rig['nav'], rig['floor']
    sill = N.curve(SILL)
    deck = lambda x: np.asarray(sill(x)) - .045
    p = N.Piece('cabin__structure')
    start, end = N.coaming(p, fus, nav, deck, 1.63)
    fus.lining('cabin', .11, end + .04, floor=y - .007, dado=1.45, deck=(start + .03, lambda x: deck(x) - .025))
    N.floor(p, fus, y, .11, 2.86, rails=(.19, .45))
    N.bulkhead(p, fus, .115, y)
    at = lambda k: tuple(a + b for a, b in zip(nav, rig[k]))
    N.pilot_stations(p, nav, y, at('stick'), at('throttle'), .800, 2.80)
    N.cabin_lights(p, fus, .25, 2.45)
    p.done()


def model(N):
    fus = airframe(N, N.shapes('nasa_lift_cruise'))
    cabin(N, fus, RIGS['nasa_lift_cruise']['cabin'])
    turning(N)
