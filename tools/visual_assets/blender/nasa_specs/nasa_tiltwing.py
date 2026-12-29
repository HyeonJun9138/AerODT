"""NASA tiltwing reference aircraft: a wing that turns as a whole with six proprotors, two tilting fans on the tail.

The wing turns on a pin at 71 % chord, inside the section. Two forged lugs of the roof saddle hold the pin; the middle
of the wing is cut away behind it, and the saddle's own fairing fills the place in cruise. Two screw actuators in wells
of the saddle push the wing's leading edge up. Everything is drawn about z = 0 and moved to the aircraft's middle last.
"""
import math

import numpy as np
from nasa_rigs import RIGS

MIDDLE = RIGS['nasa_tiltwing']['middle']
PIN = 1.38557, 3.07176                                             # the wing's axis (x, y)
TAIL_PIN = -2.96396, 4.06692, 1.53630
PODS = (2.25868, 4.45740, 6.66278)                                 # rotor stations from the middle
WELL = (1.452, 2.066, .090, .190)                                  # x0, x1, z0, z1 of an actuator's well
DECK = 2.985                                                       # the pylon under the wing, 14 mm clear of it in cruise
LUG, SIDE = (.255, .345), .460                                     # the gap for a lug, the end of the cut-away middle


SILL = [(4.2, 1.79), (3.56, 1.785), (3.34, 1.775), (3.14, 1.73), (2.94, 1.65), (2.78, 1.57), (2.64, 1.51)]    # the foot of the windscreen


def lines(N):
    sill = N.curve(SILL)
    belly = N.curve([(4.3, .92), (3.2, .93), (1.0, .95), (.1, 1.00), (-.8, 1.30), (-1.6, 1.66), (-2.4, 1.99), (-3.7, 2.48)])
    flash = N.curve([(4.3, 1.07), (3.4, 1.075), (2.4, 1.11), (1.0, 1.16), (.1, 1.24), (-.8, 1.52), (-1.6, 1.84), (-2.4, 2.13), (-3.7, 2.53)])
    wide = N.curve([(4.3, .022), (3.4, .036), (1.5, .050), (-.5, .048), (-2.0, .034), (-3.7, .012)])

    def draw(x, y, z, near, corner):
        box = lambda a, b, c, d, r: corner(near(a - x), near(x - b), near(c - y), near(y - d), r=r)
        return {
            'panes': {'screen': corner(near(sill(x) - y), near(.028 - z), near(2.765 + .10 * (2.3 - y) - x), r=.06),
                      'quarter': box(2.07, 2.68, 1.475, 2.085, .075), 'door': box(1.25, 1.865, 1.465, 2.075, .075), 'rear': box(.37, 1.025, 1.475, 2.03, .075)},
            'doors': {'entry': (box(1.155, 1.965, .915, 2.18, .10), ['door'])},
            'hatches': {'bay': box(-.80, -.14, 1.32, 1.80, .05), 'baggage': box(-1.62, -1.02, 1.72, 2.12, .05), 'nose': box(3.62, 3.88, 1.02, 1.28, .035)},
            'grilles': {'cooling': box(-2.12, -1.76, 2.16, 2.28, .03)},
            'paint': [(near(y - belly(x)), 'belly'), (near(np.abs(y - flash(x)) - wide(x)), 'stripe')],
            'rings': [near(x + 2.45)],
        }
    return draw


# ---------------------------------------------------------------- the middle of the wing and what carries it

def middle_box(N, p, w, z0, z1, ends):
    """The wing ahead of its pin. Round behind (a bearing's housing), or, for a lug's gap, cut flat well ahead of it."""
    n = N.pick(14, 6, 4)
    rows, cut = [], z0 == LUG[0]
    for s in (z0, z1):
        le, te, half, middle = w.foil(s)
        c = le - te
        uh = (le - PIN[0] - (.100 if cut else 0)) / c
        a = uh * (1 - np.cos(np.linspace(0, math.pi / 2, n)))
        top = np.stack([le - a * c, middle(a) + half(a)], 1)[::-1]
        low = np.stack([le - a * c, middle(a) - half(a)], 1)[1:]
        parts = [top, low]
        if not cut:
            r, cy = float(half(np.array(uh))), float(middle(uh))
            t = np.linspace(-math.pi / 2, -1.5 * math.pi, N.pick(9, 5, 3))[1:-1]
            parts.append(np.stack([PIN[0] + r * np.cos(t), cy + r * np.sin(t)], 1))
        rows.append(w.place(s, *np.concatenate(parts).T))
    N.lay(p, rows, 'body', False)
    if ends[0]:
        N.cap(p, rows, 0, 'body')
    if ends[1]:
        N.cap(p, rows, -1, 'body')


def thinned(line, slack):
    """The profile with as few points as stay within `slack` of it."""
    (x0, y0), (x1, y1) = line[0], line[-1]
    way = np.array([y0 - y1, x1 - x0]) / math.hypot(x1 - x0, y1 - y0)
    off = np.abs((line - line[0]) @ way)
    k = int(np.argmax(off))
    return line[[0, -1]] if off[k] < slack else np.concatenate([thinned(line[:k + 1], slack)[:-1], thinned(line[k:], slack)])


def saddle(N, p, hull, w):
    """The pylon on the roof: a streamlined hump, flared into the skin all round. Ahead of the pin its deck runs under the
    wing; behind the pin it rises to the wing's own upper surface and fills the place of the cut-away middle, then
    draws out to a tail. What the wing sweeps through while it turns is taken off it."""
    xh, yh = PIN
    nose, fore, aft, tail, most = 2.54, 1.60, 1.06, -.12, .444
    roof = N.curve([(x, hull.onto(np.array([(x, 2.9, 0.)]))[0][0, 1]) for x in np.linspace(-.6, 2.8, 18)])

    def outline():
        a, b = np.linspace(0, math.pi / 2, N.pick(12, 6, 4)), np.linspace(0, math.pi / 2, N.pick(11, 6, 4))
        front = np.stack([fore + (nose - fore) * np.cos(a) ** (2 / 2.15), most * np.sin(a) ** (2 / 2.15)], 1)
        side = np.stack([np.linspace(fore, aft, N.pick(9, 5, 4)), np.full(N.pick(9, 5, 4), most)], 1)[1:-1]
        back = np.stack([aft - (aft - tail) * np.sin(b), most * np.cos(b) ** 1.25], 1)
        half = np.concatenate([front, side, back])
        half[0, 1] = half[-1, 1] = 0
        return np.concatenate([half, half[-2:0:-1] * (1, -1)])
    crown = N.curve([(tail, 2.610), (.20, 2.745), (.50, 2.878), (.80, 2.988), (1.08, 3.074), (1.16, 3.095), (1.24, 3.117), (1.30, 3.132), (1.44, DECK), (1.60, DECK), (2.6, DECK)])
    square = N.curve([(tail, 2.1), (.35, 2.4), (.80, 3.4), (1.08, 6), (1.24, 8), (1.42, 8), (1.65, 5.5), (1.95, 3.4), (2.30, 2.2), (nose, 2.0)])
    hump = N.Hump(outline(), (.34, 1.92), crown, lambda x: roof(x) - .05, square)
    rows = hump.rows(N.pick(40, 30, 24))
    fillet, start = N.fair(rows, hull, N.pick(.155, .15, .10), .19, N.pick(7, 3, 2), taper=lambda q: 1 + .45 * N.smooth((1.15 - q[:, 0]) / .4) * N.smooth((q[:, 0] + .05) / .4))
    skin = N.Skin(np.concatenate([fillet, N.follow(rows, start, N.pick(12, 6, 4))[1:]]), hull.onto(fillet[0])[1])
    xs, section = np.arange(1.2720, 1.4601, .0005), []
    for z in (0, .1, .2, .3, SIDE):
        le, te, half, middle = w.foil(z)
        uh = (le - xh) / (le - te)
        u = uh * (1 - np.cos(np.linspace(0, math.pi / 2, 60)))
        t = np.linspace(math.pi / 2, 1.5 * math.pi, 40)
        x, r = le - u * (le - te), float(half(uh))
        section += [np.stack([x, middle(u) + half(u)], 1), np.stack([x, middle(u) - half(u)], 1), np.stack([xh + r * np.cos(t), float(middle(uh)) + r * np.sin(t)], 1)]
    free = np.minimum(N.swept(np.concatenate(section), PIN, np.arange(0, 90.5, .5), .012, xs), np.where(xs < PIN[0], 3.30, DECK + .012))
    seat = skin.shave(thinned(np.stack([xs, free], 1), N.pick(.0015, .003, .006)))
    if N.LOD == 0:
        x0, x1, z0, z1 = WELL
        for s in (1, -1):                                          # the wells of the two actuators, each with a seal round its mouth
            q = .030
            ring = np.array([(cx + q * math.cos(a), s * (cz + q * math.sin(a))) for cx, cz, turn in ((x1 - q, z1 - q, 0), (x0 + q, z1 - q, 1), (x0 + q, z0 + q, 2), (x1 - q, z0 + q, 3))
                             for a in np.linspace(0, math.pi / 2, 6) + turn * math.pi / 2])
            hole, ring = ring, np.concatenate([a + (b - a) * np.linspace(0, 1, 9 if np.hypot(*(b - a)) > .2 else 1, endpoint=False)[:, None] for a, b in zip(ring, np.roll(ring, -1, 0))])
            mouth = [skin.onto(*q) for q in ring]
            skin.pierce(hole)
            lip = [N.Vector((x, h[0], z)) for (x, z), h in zip(ring, mouth)]
            deep = [N.Vector((x, 2.695, z)) for x, z in ring]
            p.grid([deep, lip], N.F['dark_metal'], close_v=True, flip=s > 0)
            N.lid(p, deep, 'shade', s > 0)
            bead = []
            for (x, z), h in zip(ring, mouth):
                out = np.array([x, z]) - (np.clip(x, x0 + q, x1 - q), s * np.clip(abs(z), z0 + q, z1 - q))
                out = out / np.linalg.norm(out)
                bead.append([N.Vector((x + out[0] * a, h[0] + b, z + out[1] * a)) for a, b in ((-.001, -.010), (-.001, .0015), (.0015, .004), (.0065, .004), (.009, .0015), (.0095, -.004))])
            p.grid(bead, N.F['rubber'], close_u=True, flip=s < 0)
    skin.stitch()
    N.soup_object('saddle__skin', N.Soup([(skin.tri, 'body'), (seat, 'body')]))
    N.pin_fork(p, (xh, yh, 0), N.Z, 2 * LUG[0] + .020, .066, .070, back=(0, -.17, 0), mat='alloy')
    if N.LOD == 0:
        for s in (1, -1):                                          # the fixed eyes of the actuators, at the bottom of the wells
            for t in (1, -1):
                p.block((FIXED[0], FIXED[1] - .012, s * .140 + t * .032), (.070, .085, .014), 'alloy', .003)


FIXED, MOVING = (1.500, 2.745), (1.986, 2.952)


def airframe(N, shape):
    hull = N.Hull(shape['hull'])
    fus = N.Fuselage(hull, lines(N))
    fus.skin('airframe')
    wing, rear, fin = (N.Surface(shape['surfaces'][n]) for n in ('wing', 'rear', 'fin'))
    x, y, z = TAIL_PIN
    bullet = N.Spindle(4.088, 0, N.teardrop(-3.02, -3.60, -4.230, .140, .42))
    pod = N.Spindle(y, z, [(-3.150, .140), (-3.24, .152), (-3.50, .150), (-3.80, .128), (-4.05, .086), (-4.200, .046), (-4.262, .008)])

    p = N.Piece('saddle__pylon')
    saddle(N, p, hull, wing)
    p.done()

    def tail(p, side):
        N.plain(p, rear, (0, .34), ends=(False, True))
        N.flapped(p, rear, .34, 1.20, .70, name='elevator')
        N.plain(p, rear, (1.20, z), ends=(True, True))
        pod.draw(p, 'boom')
        p.turn([(.140, 0), (.128, .009), (0, .009)], 'dark_metal', (-3.150, y, z), N.X, 48)
        N.pin_fork(p, (x, y, z), N.Z, .100, .058, .032, back=(-.185, 0, 0), mat='alloy')
        N.drive_can(p, (x, y, z + .112), N.Z, .120, .046, bracket=None)
        for s in (.50, 1.04):
            N.hinge_fairing(p, rear, s, .70, length=.17, wide=.032, high=.046, name='elevator')

    def gear(p, side):
        N.trailing_leg(p, hull, (.95, .74, .56), (.40, .305, .665), (.150, .185, .775), chord=(.27, .12))

    def fittings(p, side):
        if N.LOD == 2:
            return
        N.step(p, fus, 1.55, .80)
        N.door_handle(p, *fus.side(1.905, 1.53))
        for v in (1.06, 2.02):
            q, n = fus.side(1.185, v)
            N.blister(p, q + N.X * .02, -N.X, n, .10, .018, .013, 'body')
        N.louvres(p, fus, -2.11, -1.77, 2.165, 2.275, 4, 'dark_metal')
        N.probe(p, *fus.side(3.74, .96))
        N.static_port(p, *fus.side(-.56, 1.92))
        N.tie_down(p, *fus.bottom(-1.05, .22))
        N.landing_light(p, *fus.bottom(3.86, .15))
        for v in np.linspace(-.74, -.20, 6):
            for w in (1.345, 1.775):
                N.stud(p, *fus.side(v, w))
        for w in np.linspace(1.41, 1.71, 4):
            for v in (-.775, -.165):
                N.stud(p, *fus.side(v, w))
        q, n = fus.side(3.75, 1.15)
        N.stud(p, q + N.Y * .09, n, .008), N.stud(p, q - N.Y * .09, n, .008)

    N.both('airframe__tailplane', tail)
    N.both('airframe__gear', gear)
    N.both('airframe__fittings', fittings)

    p = N.Piece('airframe__fin')
    N.rooted(p, fin, hull, 2.50, 3.02, along=.12, across=.10, taper=lambda q: .25 + .75 * N.smooth((-2.2 - q[:, 0]) / .3))
    N.flapped(p, fin, 3.02, 3.62, .68, 'accent', name='rudder', play=(8, 8))
    N.rooted(p, fin, bullet, 4.088, 3.62, 'accent', along=.05, across=.055)
    bullet.draw(p, 'accent')
    for v in (3.16, 3.48):
        for s in (1, -1):
            N.hinge_fairing(p, fin, v, fin.straight(.68, 3.02, 3.62, v), s < 0, length=.20, wide=.040, high=.030, mat='accent', name='rudder', ahead=.35, sink=.004)
    p.done()

    p = N.Piece('airframe__centre')
    N.nose_leg(p, hull, 3.495, 0, 0, 3.295)
    q, n = fus.top(-.322, 0)
    N.beacon_base(p, q, n)
    N.antenna(p, *fus.top(-1.15, 0))
    N.antenna(p, *fus.bottom(-.02, 0), high=.11, chord=.10, mat='belly')
    if N.LOD == 0:
        N.wiper(p, fus, 3.47, .09, 3.16, .075)
    end = N.Vector((-3.618, 2.453, 0))
    p.turn([(.030, -.030), (.030, -.004), (.022, .001)], 'alloy', end, -N.X, 24)
    p.done()
    p = N.Piece('tail_light__lens')
    p.turn([(.022, -.002), (.018, .010), (0, .014)], N.WHITE, end, -N.X, 24)
    p.done()
    p = N.Piece('beacon__lens')
    N.beacon(p, q, n)
    p.done()
    return fus, wing


def wings(N, w):
    def build(p, side):
        middle_box(N, p, w, 0, LUG[0], (False, True))
        middle_box(N, p, w, *LUG, (True, True))
        middle_box(N, p, w, LUG[1], SIDE, (True, False))
        a, b, c = PODS
        hinge = .765
        spans = [(SIDE, .62, None), (.62, 1.98, 'flaperon'), (1.98, 2.54, None), (2.54, 4.17, 'aileron_inner'), (4.17, 4.75, None), (4.75, 6.34, 'aileron_outer'), (6.34, c, None)]
        for s0, s1, flap in spans:
            if flap:
                N.flapped(p, w, s0, s1, hinge, name=flap)
            else:
                N.plain(p, w, (s0, s1))
            if flap:
                for s in (s0 + .20, s1 - .20):
                    N.hinge_fairing(p, w, s, hinge, length=.18, wide=.034, high=.050, name=flap)
        if N.LOD == 0:                                             # the moving eye of the actuator under the skin
            le, te, half, middle = w.foil(.14)
            u = (le - MOVING[0]) / (le - te)
            skin = float(middle(u) - half(u))
            for t in (1, -1):
                p.block((MOVING[0], (skin + .012 + MOVING[1] - .022) / 2, .140 + t * .032), (.066, skin + .012 - MOVING[1] + .022, .014), 'alloy', .003)
    N.both('wing__half', build)


def fans(N):
    """What is drawn about a rotor hub, shaft up: nacelle, tail motor, lamp, the two kinds of rotor."""
    p = N.Piece('nacelle__body')
    body = N.proprotor_nacelle(p, .172, -.080, -1.60, 'boom')
    p.done()
    p = N.Piece('lamp__lens')
    N.flush_light(p, N.Vector((0, -.42, float(body(-.42)) - .001)), N.Z, N.Y, N.GREEN)
    p.done()
    p = N.Piece('tailmotor__can')
    drop = TAIL_PIN[0] + 2.60144                                   # the pin under the hub
    p.turn([(0, -.300), (.105, -.300), (.140, -.284), (.150, -.258), (.150, -.236)], 'dark_metal', n=44)
    p.turn([(.150, -.236), (.141, -.232), (.141, -.112), (.150, -.108), (.150, -.090), (.140, -.080), (.070, -.080)], 'alloy', n=44)
    if N.LOD == 0:
        for i in range(24):
            a = 2 * math.pi * i / 24
            d, tan = N.Vector((math.cos(a), 0, math.sin(a))), N.Vector((-math.sin(a), 0, math.cos(a)))
            p.box(d * .143 + N.Y * -.172, (.013, .118, .004), N.F['alloy'], axes=(d, N.Y, tan))
        p.nuts((0, -.300, 0), -N.Y, .088, 8, .009)
    p.block((0, (drop - .290) / 2, 0), (.074, -.290 - drop, .084), 'alloy', .004)
    p.turn([(.050, -.045), (.050, .045), (0, .045)], 'alloy', (0, drop, 0), N.Z, 28)
    p.turn([(.050, .045), (0, .045)], 'alloy', (0, drop, 0), -N.Z, 28)
    p.done()
    for name, first in (('rotor', 18.5), ('rotorp', -17.5)):       # blades as the published model parks them
        hub, blades = N.Piece(name + '__hub'), N.Piece(name + '__blades')
        N.open_rotor(hub, blades, 1.107948, 5, -1, spin=.160, nose=.265, chord=.160, phase=math.radians(first + 180))
        hub.done(), blades.done()


def actuators(N):
    if N.LOD:
        return
    tube, rod = N.Piece('actuator__tube'), N.Piece('actuator__rod')
    N.screw_actuator(tube, rod, .470, .462, radius=.032, eye=.026)
    tube.done(), rod.done()


def cabin(N, fus, rig):
    if N.LOD:
        return
    nav = rig['nav']
    sill = N.curve(SILL)
    deck = lambda x: np.asarray(sill(x)) - .045
    p = N.Piece('cabin__structure')
    start, end = N.coaming(p, fus, nav, deck, 1.50)
    fus.lining('cabin', .11, end + .04, floor=rig['floor'] - .007, dado=1.32, deck=(start + .03, lambda x: deck(x) - .025))
    N.floor(p, fus, rig['floor'], .11, 2.86, rails=(.19, .45))
    N.bulkhead(p, fus, .115, rig['floor'])
    at = lambda k: tuple(a + b for a, b in zip(nav, rig[k]))
    N.pilot_stations(p, nav, rig['floor'], at('stick'), at('throttle'), .775, 2.80)
    N.cabin_lights(p, fus, .25, 2.45)
    p.done()


def model(N):
    shape = N.centred(N.shapes('nasa_tiltwing'), MIDDLE)
    fus, wing = airframe(N, shape)
    wings(N, wing)
    cabin(N, fus, RIGS['nasa_tiltwing']['cabin'])
    N.shift(('airframe', 'saddle', 'wing', 'cabin', 'tail_light', 'beacon'), MIDDLE)
    fans(N)
    actuators(N)
