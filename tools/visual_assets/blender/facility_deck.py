"""The small equipment of a deck, a piece each: edge barrier, net arms, light bodies, foam monitor, fire cabinet, sign
frame, the far versions of the charger and the lounges, and the charging connector.

Pieces carry colour in their vertices and no picture, so the page (visualization/web/vertiport_deck_kit.js) can repeat
them round a deck and draw all of it as one primitive. Metres; x right, y up, a piece faces -z and stands on y = 0.
Published into visualization/web/vertiport_deck_parts.js by tools/visual_assets/publish_deck_parts.py.

    blender -b -t 1 --factory-startup --python-exit-code 1 -P tools/visual_assets/blender/facility_deck.py -- OUT.glb
"""
import math
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import facility_kit as fk  # noqa: E402
import facility_lounge as fl  # noqa: E402
from facility_kit import Face, ak  # noqa: E402

FRONT = Face((0, 0, 0), (0, 0, -1))
BARRIER_M = 1.10
NET_OUT, NET_LOW, NET_HIGH = (.14, 1.60), -.55, -.18      # vertiport_massing.js safetyNet()


def turned(p, mat, profile, at, axis=(0, 1, 0), seg=20):
    """A turned piece, closed at its foot: Blender can only tell the outside of a closed one."""
    p.turned(mat, profile if profile[0][0] == 0 else [(0, profile[0][1]), *profile], at, axis, seg)


def box_top(p, mat, x, y, z):
    """A box that stands on something: no underside."""
    (a, b), (l, h), (c, d) = x, y, z
    for f in ([(a, l, c), (a, h, c), (b, h, c), (b, l, c)], [(b, l, d), (b, h, d), (a, h, d), (a, l, d)], [(a, l, d), (a, h, d), (a, h, c), (a, l, c)],
              [(b, l, c), (b, h, c), (b, h, d), (b, l, d)], [(a, h, c), (a, h, d), (b, h, d), (b, h, c)]):
        p.quad(mat, f)


def barrier_post(p):
    """A twin-blade post on a bolted foot with a clamp for the glass. x runs along the barrier."""
    box_top(p, 'steel', (-.085, .085), (0, .014), (-.065, .065))
    for x in (-.062, .062):
        box_top(p, 'alloy', (x - .011, x + .011), (.014, .028), (-.011, .011))
    for x in (-.020, .020):
        rows = [[(x + s * .006, y, z * w) for s, z in ((-1, -1), (1, -1), (1, 1), (-1, 1))] for y, w in ((.014, .048), (1.062, .026))]
        p.grid(rows, p.m('steel'), close_v=True)
        p.shell()
    p.b('graphite', (-.058, .058), (.80, .86), (-.022, .022))


def barrier_run(p):
    """One metre of rail and of the glass's shoe; the page stretches it from post to post."""
    ring = 8
    for y, r, mat in ((BARRIER_M - .024, .024, 'steel'),):
        rows = [[(x, y + r * math.cos(2 * math.pi * k / ring), r * math.sin(2 * math.pi * k / ring)) for k in range(ring)] for x in (0, 1)]
        p.grid(rows, p.m(mat), close_v=True)
        p.shell()
    for y0, y1, z, mat in ((.060, .120, .016, 'frame'),):
        rows = [[(x, y, k) for y, k in ((y0, -z), (y1, -z), (y1, z), (y0, z))] for x in (0, 1)]
        p.grid(rows, p.m(mat), close_v=True)
        p.shell()


def net_arm(p):
    """The outrigger of the safety net: a shoe on the deck's edge beam, a tapered arm, a strut, the end cleat. x is outward."""
    a, b = NET_OUT
    box_top(p, 'steel', (a - .02, a + .015), (NET_LOW - .22, NET_LOW + .10), (-.075, .075))
    rows = [[(x, y + h, z) for h, z in ((lo, -.026), (hi, -.026), (hi, .026), (lo, .026))]
            for x, y, hi, lo in ((a + .01, NET_LOW, .030, -.110), (b, NET_HIGH, .030, -.105))]
    p.grid(rows, p.m('grey_metal'), close_v=True)
    p.shell()
    p.b('steel', (b - .02, b + .045), (NET_HIGH - .115, NET_HIGH + .060), (-.045, .045))
    p.pipe('steel', [(a + .01, NET_LOW - .19, 0), (a + .62, NET_LOW + .10, 0)], .016, 4, False)


def net_edge(p):
    """One metre of the net's edge tube, and the cable the mesh is laced to."""
    for y, x, r, n in ((NET_HIGH - .01, .0, .040, 8), (NET_HIGH + .045, -.045, .008, 4)):
        rows = [[(s, y + r * math.cos(2 * math.pi * k / n), x + r * math.sin(2 * math.pi * k / n)) for k in range(n)] for s in (0, 1)]
        p.grid(rows, p.m('grey_metal'), close_v=True)
        p.shell()


def lamp(p):
    """An inset light, flush but for its bevelled ring: the cast body and a prism window in its shallow well. The window
    stays below the light's own sprite."""
    turned(p, 'steel', [(.125, 0), (.094, .0085), (.080, .0085), (.074, .003), (0, .003)], (0, 0, 0), seg=10)
    box_top(p, 'lamp_white', (-.030, .030), (.003, .0075), (-.060, .060))


def beacon(p):
    """The site beacon's stand: base, frangible stem, lamp house."""
    turned(p, 'steel', [(.17, 0), (.17, .02), (.06, .035), (.045, .05), (.045, .17), (.085, .19), (.095, .20)], (0, 0, 0), seg=16)
    turned(p, 'graphite', [(.095, .20), (.095, .235), (.0, .235)], (0, 0, 0), seg=16)
    turned(p, 'lamp_white', [(.075, .235), (.080, .26), (.055, .295), (0, .305)], (0, 0, 0), seg=12)


def foam_monitor(p):
    """A remote-controlled foam and water monitor on its riser, with the valve, the drive and a low guard round it."""
    p.b('plinth', (-.45, .45), (0, .06), (-.45, .45))
    turned(p, 'red', [(.17, .06), (.17, .085), (.075, .09), (.070, .10), (.070, .52), (.115, .525), (.115, .575), (.075, .58), (.075, .66), (.10, .67), (.10, .74), (.07, .75), (0, .75)], (0, 0, 0), seg=16)
    p.heads('steel', (0, .085, 0), (0, 1, 0), .14, 8, .013)
    p.heads('steel', (0, .575, 0), (0, 1, 0), .097, 8, .010)
    p.pipe('red', ak.spline([(0, .74, 0), (0, .84, .03), (0, .92, .10), (0, .99, .07), (0, 1.02, -.02), (0, 1.045, -.14)], 4), .058, 12)
    p.b('graphite', (.05, .21), (.70, .86), (-.07, .07), .01)                                       # azimuth and elevation drives
    p.b('graphite', (-.19, -.05), (.90, 1.03), (-.06, .06), .01)
    axis = (0, .17, -1)
    turned(p, 'red', [(.060, 0), (.050, .03), (.043, .10), (.037, .50), (.037, .52)], (0, 1.045, -.14), axis, 14)
    turned(p, 'steel', [(.037, .50), (.058, .53), (.062, .56), (.062, .66), (.070, .70), (.066, .705), (.050, .67), (0, .665)], (0, 1.045, -.14), axis, 14)
    turned(p, 'steel', [(.0, .0), (.012, 0), (.012, .10), (0, .10)], (.07, .33, 0), (1, 0, 0), 8)
    wheel = [(.17, .33 + .085 * math.cos(2 * math.pi * k / 14), .085 * math.sin(2 * math.pi * k / 14)) for k in range(15)]
    p.pipe('yellow', wheel, .010, 5, False)
    for k in range(3):
        c, s = math.cos(2.094 * k) * .085, math.sin(2.094 * k) * .085
        p.pipe('yellow', [(.17, .33, 0), (.17, .33 + c, s)], .006, 4, False)
    for x, z in ((-.40, -.40), (.40, -.40), (.40, .40), (-.40, .40)):
        p.pipe('yellow', [(x, .05, z), (x, .48, z)], .021, 8)
    corners = [(-.40, .48, -.40), (.40, .48, -.40), (.40, .48, .40), (-.40, .48, .40), (-.40, .48, -.40)]
    for a, b in zip(corners, corners[1:]):
        p.pipe('yellow', [a, b], .021, 8)


def fire_cabinet(p):
    """Two-door fire cabinet: hose reel behind glass on one side, extinguishers on the other, on a frame with feet."""
    f = Face((0, 0, -.22), (0, 0, -1))
    for x in (-.52, .52):
        p.b('steel', (x - .03, x + .03), (0, .12), (-.18, .18))
    p.b('red', (-.60, .60), (.10, 1.30), (-.22, .22), .018)
    p.b('red', (-.63, .63), (1.30, 1.335), (-.26, .24), .010)
    for s in ((-.57, -.012), (.012, .57)):
        p.on(f, 'red', s, (.14, 1.26), (.0, .020), .005)
    p.on(f, 'graphite', (-.50, -.08), (.62, 1.16), (.020, .024))
    p.on(f, 'solid_white', (.10, .48), (.72, 1.10), (.020, .023))
    p.on(f, 'red', (.215, .365), (.76, .98), (.023, .026))                                             # the extinguisher's outline
    p.on(f, 'red', (.262, .318), (.98, 1.03), (.023, .026))
    p.on(f, 'red', (.295, .40), (1.03, 1.05), (.023, .026))
    centre = f.at(-.29, .89, .025)
    turned(p, 'solid_white', [(.17, 0), (.17, .005), (.115, .005), (.115, .003), (0, .003)], centre, f.n, 18)
    turned(p, 'steel', [(.04, 0), (.04, .010), (0, .010)], centre, f.n, 10)
    for x in (-.045, .045):
        p.on(f, 'steel', (x - .010, x + .010), (.62, .80), (.020, .046), .004)
    p.on(f, 'yellow', (-.57, .57), (.14, .20), (.010, .026))


def sign_frame(p):
    """The body of a three-sided lit stand sign, radius 0.95 m: edge trims, lid, floor, frangible posts on bolted feet.
    x is the first face's outward direction, as in vertiport_pilot_detail.js signMesh()."""
    r, low, high = .95, .48, 1.28
    ring = [(.5 * r, -.5 * math.sqrt(3) * r), (.5 * r, .5 * math.sqrt(3) * r), (-r, 0)]
    inner = [(x * .972, z * .972) for x, z in ring]
    p.grid([[(x, y, z) for x, z in inner] for y in (low + .01, high - .01)], p.m('solid_black'), close_v=True)
    p.shell()
    outline = [(x * 1.02, z * 1.02) for x, z in ring]
    for y0, y1 in ((low - .045, low + .004), (high - .004, high + .018)):
        p.grid([[(x * k, y, z * k) for x, z in outline] for y, k in ((y0, .0), (y0, 1), (y1, 1), (y1, .0))], p.m('graphite'), close_v=True)
        p.shell()
    for x, z in ring:
        p.pipe('steel', [(x * .985, low, z * .985), (x * .985, high, z * .985)], .022, 8)
    for x, z in ring:
        x, z = x * .72, z * .72
        turned(p, 'steel', [(.095, 0), (.095, .012), (.030, .014), (.030, .09), (.021, .10), (.021, .115), (.030, .125), (.030, low - .04)], (x, 0, z), seg=8)


def charger_far(p):
    """The charging station as it is seen from across the deck."""
    p.b('stone', (-.96, .96), (0, .12), (-.62, .82))
    p.b('white_metal', (-.80, .80), (.12, 2.14), (-.40, .66))
    p.b('graphite', (-.845, .845), (2.14, 2.215), (-.50, .705))
    p.b('grey_metal', (-.66, .66), (2.215, 2.35), (-.10, .56))
    for x in (-.33, .33):
        turned(p, 'graphite', [(.275, 2.35), (.26, 2.43), (0, 2.425)], (x, 0, .23), seg=12)
    f = Face((0, 0, -.40), (0, 0, -1))
    p.on(f, 'graphite', (-.745, .745), (.87, 1.93), (.0, .02))
    p.on(f, 'white_metal', (-.72, .72), (.22, .86), (.0, .03))
    p.on(f, 'lamp_teal', (-.72, .72), (1.90, 1.93), (.0, .03))
    p.on(f, 'frame_dark', (-.70, -.22), (1.32, 1.66), (.02, .11))
    p.on(f, 'lamp_teal', (-.64, -.28), (1.40, 1.58), (.11, .112))
    p.on(f, 'yellow', (-.42, -.24), (1.00, 1.22), (.02, .06))
    p.on(f, 'grey_metal', (-.145, .145), (1.175, 1.465), (.02, .03))
    p.on(f, 'grey_metal', (.33, .59), (1.02, 1.42), (.02, .035))
    p.on(f, 'solid_black', (.41, .51), (1.05, 1.30), (.035, .20))
    b = Face((0, 0, .66), (0, 0, 1))
    for s in ((-.62, -.10), (.10, .62)):
        for t in ((.38, .84), (1.52, 1.90)):
            p.on(b, 'frame', s, t, (.0, .015))
    for out, x in (((1, 0, 0), .80), ((-1, 0, 0), -.80)):
        p.on(Face((x, 0, .13), out), 'frame', (-.38, .38), (.36, 1.02 if x > 0 else 1.92), (.0, .015))
    p.on(Face((.80, 0, .13), (1, 0, 0)), 'red', (-.15, .15), (1.18, 1.86), (.0, .18))
    p.pipe('steel', [(-.91, .1, -.26), (-.91, 2.62, -.26)], .047, 6)
    p.pipe('steel', [(-.91, 2.54, -.26), (-.52, 2.54, -1.02)], .032, 6)
    p.pipe('cable', [(-.60, 1.78, -.42), (-.52, 1.80, -1.0), (-.47, 1.12, -.82), (-.46, .90, -.62), (-.46, 1.02, -.58)], .024, 5)
    for x in (-1.02, 1.02):
        turned(p, 'yellow', [(.065, 0), (.065, .62), (.065, .82), (.05, .94), (0, .95)], (x, 0, -1.02), seg=8)
        for y in (.60, .74):
            turned(p, 'band', [(.068, y), (.068, y + .08)], (x, 0, -1.02), seg=8)


def lounge_far(p, party=False):
    """The lounge from across the deck: its solids, its glass as one closed skin, its roof plant."""
    x1, far_d, back_a = 9.46, 4.30 if party else 5.06, 5.51 if party else 9.46
    p.b('plinth', (0, 9.6), (0, .032), (0, 4.33 if party else 5.2))
    if party:
        p.b('plinth', (0, 5.54), (0, .032), (4.33, 5.2))
    # the roof
    for a, d in ([((0, 9.6), (0, 4.33)), ((0, 5.54), (4.33, 5.2))] if party else [((0, 9.6), (0, 5.2))]):
        p.b('white_metal', a, (2.85, 3.12), d)
    for a, d in ([((.12, 9.48), (.12, 4.21)), ((.12, 5.42), (4.21, 5.08))] if party else [((.12, 9.48), (.12, 5.08))]):
        p.b('roof', a, (3.12, 3.122), d)
    p.b('core', (.25, 2.05), (3.12, 3.56), (.30, 2.90))
    p.b('grey_metal', (.21, 2.09), (3.55, 3.60), (.26, 2.94))
    p.b('frame', (.60, 1.70), (3.20, 3.44), (.285, .30))
    p.b('frame', (.60, 1.70), (3.20, 3.44), (2.90, 2.915))
    for a in (4.35, 5.55):
        p.b('white_metal', (a, a + .92), (3.15, 3.585), (2.90, 3.30))
        p.b('graphite', (a + .19, a + .53), (3.20, 3.53), (2.89, 2.90))
    p.b('white_metal', (2.52, 3.38), (3.12, 3.35), (3.42, 4.18))
    for i in range(2):
        a = 6.925 + i * 1.16
        for k in range(3 if party else 4):
            d = .62 + k * 1.03
            p.quad('far_pv', [(a, 3.185, d + .955), (a + 1.13, 3.185, d + .955), (a + 1.13, 3.315, d), (a, 3.315, d)][::1])
            p.quad('grey_metal', [(a, 3.185, d + .955), (a, 3.315, d), (a + 1.13, 3.315, d), (a + 1.13, 3.185, d + .955)])
    # the walls: a glass skin on an upstand, mullions on it
    walls = [((3.88, .14), (5.27, .14)), ((7.13, .14), (x1, .14)), ((x1, .14), (x1, far_d))]
    walls += [((back_a, 5.06), (.14, 5.06)), ((.14, 5.06), (.14, 2.90))]
    for (a0, d0), (a1, d1) in walls:
        for mat, y0, y1 in (('white_metal', .0, .36), ('far_glass', .36, 2.86)):
            p.quad(mat, [(a1, y0, d1), (a0, y0, d0), (a0, y1, d0), (a1, y1, d1)])
    p.quad('far_glass', [(7.13, 2.40, .14), (5.27, 2.40, .14), (5.27, 2.86, .14), (7.13, 2.86, .14)])
    p.b('frame', (5.19, 7.21), (2.235, 2.445), (.06, .28))
    p.quad('void', [(7.13, .04, 1.2), (5.27, .04, 1.2), (5.27, 2.24, 1.2), (7.13, 2.24, 1.2)])                 # the open door: depth behind it
    p.quad('tile', [(5.27, .04, .14), (5.27, .04, 1.2), (7.13, .04, 1.2), (7.13, .04, .14)])
    for a in (5.27, 7.13):
        side = [(a, .04, .14), (a, 2.24, .14), (a, 2.24, 1.2), (a, .04, 1.2)]
        p.quad('perf', side if a < 6 else side[::-1])
    if party:
        p.quad('core', [(back_a, 0, 4.30), (x1, 0, 4.30), (x1, 2.86, 4.30), (back_a, 2.86, 4.30)][::1])
        p.quad('core', [(back_a, 0, 5.06), (back_a, 0, 4.30), (back_a, 2.86, 4.30), (back_a, 2.86, 5.06)])
    for a in (3.91, 5.24, 7.16, 8.30, 9.46):
        p.b('frame_dark', (a - .03, a + .03), (.03, 2.86), (.10, .17))
    for a in ([.14, 1.32, 2.50, 3.70, 4.62] if party else [.14, 1.32, 2.50, 3.70, 4.90, 6.05, 7.20, 8.33, 9.46]):
        p.b('frame_dark', (a - .03, a + .03), (.03, 2.86), (5.03, 5.10))
    for d in ([1.50, 2.86, 4.27] if party else [1.37, 2.60, 3.83]):
        p.b('frame_dark', (9.43, 9.50), (.03, 2.86), (d - .03, d + .03))
    p.b('frame_dark', (.10, .17), (.03, 2.86), (3.96, 4.02))
    # the core's wall: oak on a dark ground, the sign
    p.b('grey_metal', (.095, .16), (.03, 2.85), (.10, 2.90))
    p.b('graphite', (.10, 3.90), (.03, 2.85), (.085, .17))
    # Past the handover the gaps are subpixel. A single face carries the
    # mean of the oak and graphite instead of a second, false pitch.
    p.b('oak_far', (.165, 3.833), (.09, 2.82), (.038, .085))
    p.b('night', (.88, 3.12), (1.80, 2.40), (.012, .042))
    p.b('lamp_white', (1.38, 2.42), (2.04, 2.17), (.010, .012))


def connector(p, part):
    """The charging connector, seated in the port at the origin with its cable running off along +x. One finish a piece:
    the cable's primitive colours by instance."""
    if part == 'body':
        turned(p, 'solid_black', [(0, -.012), (.034, -.012), (.036, -.006), (.036, .020), (.050, .024), (.053, .032), (.053, .090), (.046, .112), (.038, .150), (.030, .215), (.0265, .245), (0, .245)], (0, 0, 0), (1, 0, 0), 20)
        for x in (.180, .197, .214):
            turned(p, 'solid_black', [(.030, x - .005), (.036, x - .003), (.036, x + .003), (.029, x + .005)], (0, 0, 0), (1, 0, 0), 16)
    elif part == 'grip':
        loop = ak.spline([(.052, .040, 0), (.056, .088, 0), (.088, .112, 0), (.140, .108, 0), (.168, .078, 0), (.166, .030, 0)], 5)
        p.pipe('graphite', loop, .0135, 10)
        p.b('graphite', (.036, .068), (-.060, -.046), (-.018, .018), .004)
    else:
        turned(p, 'steel', [(.0535, .036), (.0565, .040), (.0565, .050), (.0535, .054)], (0, 0, 0), (1, 0, 0), 20)
        p.b('steel', (.072, .100), (.052, .060), (-.010, .010), .003)


def main(out):
    ak.reset()
    fk.atlas.MATERIALS.update({'far_glass': (None, '#5b7680', 'glass'), 'far_pv': (None, '#1f3044', 'cladding'),
                               'oak_far': (None, '#d6b592', 'timber'), 'night': (None, '#17303d', 'cladding')})
    pieces, makers = [], {
        'barrier_post': (barrier_post, .10), 'barrier_run': (barrier_run, 0), 'net_arm': (net_arm, 0), 'net_edge': (net_edge, 0),
        'lamp': (lamp, .02), 'beacon': (beacon, .08), 'foam_monitor': (foam_monitor, .25), 'fire_cabinet': (fire_cabinet, .20),
        'sign_frame': (sign_frame, .35), 'charger_far': (charger_far, .60), 'lounge_far': (lounge_far, 1.0),
        'lounge_party_far': (lambda p: lounge_far(p, True), 1.0),
        'plug_body': (lambda p: connector(p, 'body'), 0), 'plug_grip': (lambda p: connector(p, 'grip'), 0), 'plug_metal': (lambda p: connector(p, 'metal'), 0)}
    for name, (make, reach) in makers.items():
        p = fk.Kit(name, None)
        make(p)
        ob = p.object(sharp=50)
        flat = ob.modifiers.new('weighted', 'WEIGHTED_NORMAL')
        flat.keep_sharp, flat.weight = True, 100
        for other in pieces:
            other.hide_render = True
        if reach:
            fk.shade([ob], reach, low=.55, floor=name not in ('lamp',))
        else:
            fk.plain_colour(ob)
        pieces.append(ob)
    fk.export(out, pieces)


if __name__ == '__main__':
    main(sys.argv[sys.argv.index('--') + 1])
