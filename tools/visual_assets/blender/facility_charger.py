"""The DC charging station of a stand: power cabinet, dispenser face, cable management, protection.

Metres on the deck, always at this size (a charger does not grow with the aircraft it serves). It faces the stand,
-z; the cable in use leaves the fairlead at x 0, y 1.32, z -0.45, where charging_cables.js picks it up. A second
connector rests in its holster, its cable carried by the swing boom so that none of it lies on the deck.

    blender -b -t 1 --factory-startup --python-exit-code 1 -P tools/visual_assets/blender/facility_charger.py -- OUT.glb [shots]
"""
import math
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import facility_kit as fk  # noqa: E402
from facility_kit import Face, ak  # noqa: E402

SIZE = (2.38, 2.64, 2.38)           # the envelope the page scales it into: across, up, front to back
OUTLET = (0.0, 1.32, -.45)          # where the cable in use leaves the cabinet
HALF, FRONT, BACK = .80, -.40, .66  # the cabinet's sides, its front and its back
BASE, TOP = .14, 2.14


def louvre(p, face, s, t, count, mat='grey_metal'):
    """A louvred opening: a dark recess, blades that shed rain, a frame round them."""
    p.on(face, 'void', s, t, (.002, .006))
    pitch = (t[1] - t[0]) / count
    for i in range(count):
        y = t[0] + (i + .5) * pitch
        p.on(face, mat, (s[0], s[1]), (y - pitch * .42, y + pitch * .42), (.012, .017), tilt=-38)
    for a, b in ((s[0] - .022, s[0]), (s[1], s[1] + .022)):
        p.on(face, mat, (a, b), (t[0] - .022, t[1] + .022), (0, .03), .003)
    for a, b in ((t[0] - .022, t[0]), (t[1], t[1] + .022)):
        p.on(face, mat, s, (a, b), (0, .03), .003)


def door(p, face, s, t, hinge, handle=True):
    """A cabinet door standing 12 mm proud, on three hinges, with a swing handle and its lock."""
    p.on(face, 'white_metal', s, t, (.002, .024), .006)
    x = s[0] if hinge < 0 else s[1]
    for f in (.12, .5, .88):
        y = t[0] + (t[1] - t[0]) * f
        p.rod('steel', face.at(x, y - .045, .026), face.at(x, y + .045, .026), .010, 8)
        p.on(face, 'grey_metal', (x - .012, x + .034) if hinge < 0 else (x - .034, x + .012), (y - .035, y + .035), (.024, .029), .002)
    if handle:
        x = s[1] - .075 if hinge < 0 else s[0] + .075
        y = (t[0] + t[1]) / 2
        p.on(face, 'graphite', (x - .022, x + .022), (y - .13, y + .13), (.024, .034), .006)
        p.on(face, 'solid_black', (x - .013, x + .013), (y - .115, y + .035), (.034, .052), .006)
        p.turned('steel', [(0, 0), (.011, 0), (.011, .006), (.009, .008), (0, .008)], face.at(x, y + .085, .034), face.n, 10)


def fan(p, at, r):
    """A roof fan: cowl, five blades below the rim, a wire guard over them."""
    x, y, z = at
    p.turned('graphite', [(r + .05, 0), (r + .05, .03), (r + .035, .075), (r + .01, .085), (r, .075), (r, .01), (0, .01)], at, seg=28)
    p.turned('solid_black', [(.07, .012), (.07, .045), (.055, .055), (0, .055)], at, seg=16)
    for k in range(5):
        a = 2 * math.pi * k / 5
        c, s = math.cos(a), math.sin(a)
        rows = []
        for f, w in ((.07, .04), (r * .6, .075), (r - .012, .085)):
            rows.append([(x + c * f + s * w * q, y + .03 + .024 * q, z + s * f - c * w * q) for q in (-1, 1)])
        p.grid(rows, p.m('solid_black'))
        p.grid(rows, p.m('solid_black'), flip=True)
    p.lay()
    for ring in (.33, .62, .9):
        n = 24
        p.pipe('steel', [(x + r * ring * math.cos(2 * math.pi * k / n), y + .082, z + r * ring * math.sin(2 * math.pi * k / n)) for k in range(n + 1)], .003, 4, False)
    for k in range(6):
        a = math.pi * k / 6 + .2
        c, s = math.cos(a) * (r + .02), math.sin(a) * (r + .02)
        p.pipe('steel', [(x - c, y + .084, z - s), (x + c, y + .084, z + s)], .003, 4, False)


def bollard(p, x, z):
    """A round steel post, bolted down, with a dome cap and two reflective bands."""
    r = .065
    p.turned('steel', [(0, 0), (.125, 0), (.125, .012), (.12, .016), (r + .008, .016), (r, .026)], (x, .0, z), seg=20)
    p.heads('steel', (x, .016, z), (0, 1, 0), .098, 4, .013, math.pi / 4)
    p.turned('yellow', [(r, .02), (r, .60)], (x, 0, z), seg=20)
    p.turned('band', [(r + .001, .60), (r + .001, .68)], (x, 0, z), seg=20)
    p.turned('yellow', [(r, .68), (r, .74)], (x, 0, z), seg=20)
    p.turned('band', [(r + .001, .74), (r + .001, .82)], (x, 0, z), seg=20)
    p.turned('yellow', [(r, .82), (r, .90)] + [(r * math.cos(t), .90 + r * .7 * math.sin(t)) for t in (.4, .8, 1.2)] + [(0, .90 + r * .7)], (x, 0, z), seg=20)


def connector(p, at, face):
    """The liquid-cooled connector as it hangs in its holster: nose in, grip out, cable out of the grip's foot."""
    o = Face(at, face.n)
    p.turned('solid_black', [(.036, -.07), (.036, 0), (.046, .006), (.046, .05), (.052, .058), (.052, .12), (.044, .15), (.030, .165), (0, .165)], o.at(0, 0, .0), face.n, 18)
    p.turned('steel', [(.0525, .066), (.055, .070), (.055, .080), (.0525, .084)], o.at(0, 0, 0), face.n, 18)
    grip = [o.at(0, .01, .12), o.at(0, -.05, .158), o.at(0, -.12, .172), o.at(0, -.19, .165)]
    p.pipe('graphite', ak.spline(grip, 4), .027, 12)
    p.on(o, 'yellow', (-.012, .012), (.046, .058), (.02, .05), .003)
    p.on(o, 'solid_black', (-.011, .011), (-.10, -.05), (.128, .146), .004)
    return grip[-1]


def build():
    p = fk.Kit('charger', 'charger')
    front, back = Face((0, 0, FRONT), (0, 0, -1)), Face((0, 0, BACK), (0, 0, 1))
    left, right = Face((-HALF, 0, (FRONT + BACK) / 2), (-1, 0, 0)), Face((HALF, 0, (FRONT + BACK) / 2), (1, 0, 0))
    half_d = (BACK - FRONT) / 2
    # --- foundation: a raised plinth with a chamfered edge, drain slots, a yellow kick line
    p.b('stone', (-HALF - .16, HALF + .16), (0, .10), (FRONT - .22, BACK + .16), .012)
    p.b('graphite', (-HALF + .03, HALF - .03), (.10, BASE + .02), (FRONT + .03, BACK - .03))
    for x in (-HALF + .14, HALF - .14):
        for z in (FRONT + .14, BACK - .14):
            p.b('steel', (x - .05, x + .05), (.10, .112), (z - .16, z + .16), .002)
    p.art('hazard', Face((0, 0, FRONT - .22), (0, 0, -1)), (-.32, .32), (.022, .082), .001)
    # --- the cabinet: one welded body, corner posts, a rain gutter and a sloping roof
    p.b('white_metal', (-HALF, HALF), (BASE, TOP), (FRONT, BACK), .014, seg=2)
    for x in (-HALF, HALF):
        for z in (FRONT, BACK):
            p.b('grey_metal', (x - .008, x + .008), (BASE + .02, TOP - .03), (z - .008, z + .008), .004)
    p.b('graphite', (-HALF - .045, HALF + .045), (TOP, TOP + .045), (FRONT - .10, BACK + .045), .010)
    p.b('grey_metal', (-HALF - .025, HALF + .025), (TOP + .045, TOP + .075), (FRONT - .08, BACK + .025), .008)
    # --- cooling on the roof: a plenum with its own louvres and two guarded fans
    z0, z1 = -.10, .56
    p.b('grey_metal', (-.66, .66), (TOP + .07, TOP + .21), (z0, z1), .010)
    louvre(p, Face((0, TOP + .14, z0), (0, 0, -1)), (-.58, .58), (-.040, .040), 3)
    louvre(p, Face((0, TOP + .14, z1), (0, 0, 1)), (-.58, .58), (-.040, .040), 3)
    for x in (-.33, .33):
        fan(p, (x, TOP + .21, (z0 + z1) / 2), .225)
    for x in (-.70, .70):                                            # lifting eyes, on the frame and not on the sheet
        for z in (FRONT + .05, BACK - .08):
            p.turned('steel', [(0, 0), (.026, 0), (.026, .008), (.011, .012), (.011, .024), (0, .024)], (x, TOP + .075, z), seg=12)
            ring = [(x + .024 * math.cos(2 * math.pi * k / 12), TOP + .119 + .024 * math.sin(2 * math.pi * k / 12), z) for k in range(13)]
            p.pipe('steel', ring, .007, 6, False)
    # --- the back: two louvred doors, the warning, the rating plate
    for sign in (-1, 1):
        s = (-HALF + .05, -.006) if sign < 0 else (.006, HALF - .05)
        door(p, back, s, (BASE + .07, TOP - .05), sign)
        face = Face(back.at(0, 0, .024), back.n)
        inner = (s[0] + .10, s[1] - .15) if sign < 0 else (s[0] + .15, s[1] - .10)
        louvre(p, face, inner, (.38, .84), 7)
        louvre(p, face, inner, (1.52, 1.90), 6)
    p.art('voltage', back, (.30, .46), (1.12, 1.28), .026)
    p.art('rating', back, (-.52, -.34), (1.14, 1.26), .026)
    # --- the sides: intakes on one, extinguisher and conduits on the other
    for face, high in ((right, 1.02), (left, 1.92)):
        louvre(p, face, (-half_d + .14, half_d - .14), (.36, high), 9 if high < 1.1 else 18)
    p.on(right, 'red', (-.15, .15), (1.18, 1.86), (.004, .17), .012)                                        # extinguisher box
    p.on(right, 'red', (-.13, .13), (1.20, 1.84), (.17, .182), .006)
    p.art('extinguisher', right, (-.085, .085), (1.55, 1.72), .183)
    p.on(right, 'solid_white', (-.10, .10), (1.26, 1.44), (.182, .184))
    p.on(right, 'solid_black', (.095, .115), (1.46, 1.54), (.182, .204), .004)
    # --- the front: dispenser face
    p.on(front, 'graphite', (-.745, .745), (BASE + .06, 1.93), (.002, .018), .006)
    p.on(front, 'white_metal', (-.72, .72), (BASE + .085, .86), (.018, .030), .006)                         # lower service panel
    for x in (-.66, .66):
        for y in (.30, .78):
            p.turned('steel', [(0, 0), (.012, 0), (.010, .005), (0, .005)], front.at(x, y, .030), front.n, 10)
    p.on(front, 'white_metal', (-.74, .74), (1.94, TOP - .02), (.002, .040), .008)                          # name board
    p.art('fascia', front, (-.55, .55), (1.965, 2.095), .0415)
    p.on(front, 'lamp_teal', (-.72, .72), (1.905, 1.925), (.018, .030), .003)                               # status light
    # screen, on the user's left, tilted up to standing eyes
    tilt = Face(front.at(-.46, 1.48, .052), front.n * math.cos(.17) + fk.Y * math.sin(.17), fk.Y * math.cos(.17) - front.n * math.sin(.17))
    p.on(tilt, 'solid_black', (-.245, .245), (-.170, .170), (-.05, .012), .010)
    p.on(tilt, 'frame', (-.250, -.236), (-.175, .175), (-.03, .018), .004)
    p.on(tilt, 'frame', (.236, .250), (-.175, .175), (-.03, .018), .004)
    p.art('screen', tilt, (-.222, .222), (-.139, .139), .0128)
    p.on(front, 'graphite', (-.72, -.20), (1.665, 1.685), (.018, .15), .004)                                # its rain hood
    for x in (-.715, -.205):
        p.on(front, 'graphite', (x - .005, x + .005), (1.55, 1.68), (.018, .13), .003)
    p.on(front, 'solid_black', (-.70, -.57), (1.02, 1.20), (.018, .040), .008)                              # card reader
    p.art('reader', front, (-.69, -.58), (1.032, 1.188), .0405)
    p.on(front, 'yellow', (-.42, -.24), (1.00, 1.22), (.018, .050), .008)                                   # emergency stop
    p.art('estop', front, (-.41, -.25), (1.012, 1.072), .0505)
    stop = front.at(-.33, 1.145, .050)
    p.turned('steel', [(.046, 0), (.046, .006), (.022, .008), (.022, .022)], stop, front.n, 20)
    p.turned('red', [(.022, .020), (.036, .020), (.040, .026), (.040, .034), (.030, .044), (0, .046)], stop, front.n, 22)
    # the fairlead of the cable in use: a flared bell over four rollers
    lead = Face(OUTLET, (0, 0, -1))
    p.on(lead, 'grey_metal', (-.145, .145), (-.145, .145), (-.034, -.022), .012)
    p.heads('steel', lead.at(0, 0, -.022), lead.n, .165, 4, .012, math.pi / 4)
    p.turned('solid_black', [(.110, -.022), (.110, .0), (.098, .016), (.080, .020), (.062, .010), (.054, -.010), (.054, -.018), (0, -.018)], OUTLET, lead.n, 28)
    for k in range(4):
        a = k * math.pi / 2
        c, s = math.cos(a) * .066, math.sin(a) * .066
        t = (-math.sin(a) * .036, math.cos(a) * .036)
        p.rod('steel', lead.at(c - t[0], s - t[1], .010), lead.at(c + t[0], s + t[1], .010), .012, 10)
    p.art('plug', front, (-.10, .10), (.95, 1.13), .0190)
    # the holster with the second connector
    hold = front.at(.46, 1.22, .018)
    seat = Face(hold, (front.n + fk.Y * .28))
    p.on(front, 'grey_metal', (.33, .59), (1.02, 1.42), (.018, .034), .010)
    p.turned('solid_black', [(.082, -.02), (.082, .055), (.074, .068), (.060, .066), (.058, .02), (0, .02)], seat.at(0, 0, .012), seat.n, 24)
    foot = connector(p, seat.at(0, 0, .062), seat)
    p.on(front, 'lamp_white', (.35, .57), (1.385, 1.397), (.034, .040), .002)
    # --- cable management: a mast on the cabinet's side, a boom swung over the front, a spring balancer
    mast_x, mast_z = -HALF - .11, FRONT + .14
    p.turned('steel', [(0, 0), (.10, 0), (.10, .014), (.095, .018), (.052, .018), (.045, .03), (.045, 2.36), (.060, 2.36), (.060, 2.52), (.050, 2.54), (0, 2.54)], (mast_x, .10, mast_z), seg=20)
    p.heads('steel', (mast_x, .118, mast_z), (0, 1, 0), .076, 4, .012, math.pi / 4)
    for y in (.86, 1.74):
        p.b('steel', (mast_x, -HALF), (y - .03, y + .03), (mast_z - .012, mast_z + .012), .003)
        p.turned('steel', [(.047, -.032), (.056, -.028), (.056, .028), (.047, .032)], (mast_x, y, mast_z), seg=20)
    tip = (-.52, 2.54, -1.02)
    root = (mast_x, 2.54, mast_z)
    p.pipe('steel', [root, tip], .030, 14)
    p.pipe('steel', [(mast_x, 2.30, mast_z), tuple(root[i] + (tip[i] - root[i]) * .55 for i in range(3))], .016, 10)
    p.turned('solid_black', [(0, -.034), (.036, -.034), (.036, .034), (0, .034)], tip, (tip[0] - root[0], 0, tip[2] - root[2]), 14)
    drum = (tip[0], tip[1] - .16, tip[2] + .03)
    p.rod('steel', (tip[0], tip[1] - .02, tip[2] + .03), (tip[0], tip[1] - .08, tip[2] + .03), .007, 8)
    p.turned('yellow', [(0, -.032), (.060, -.032), (.072, -.022), (.072, .022), (.060, .032), (0, .032)], drum, (1, 0, 0), 24)
    p.turned('steel', [(.018, .032), (.018, .040), (0, .040)], drum, (1, 0, 0), 12)
    low = (drum[0], 1.80, drum[2] + .01)
    p.rod('steel', (drum[0], drum[1] - .06, drum[2]), (low[0], low[1] + .05, low[2]), .003, 6)
    p.turned('solid_black', [(0, -.045), (.040, -.045), (.044, -.035), (.044, .035), (.040, .045), (0, .045)], low, (-.35, .25, 1), 14)
    out = (-.60, 1.78, FRONT - .018)
    p.turned('solid_black', [(.062, 0), (.062, .02), (.046, .05), (.030, .085)], out, (0, 0, -1), 18)
    hang = ak.spline([out, (-.60, 1.80, FRONT - .16), (-.565, 1.86, FRONT - .36), low, (-.505, 1.55, FRONT - .55), (-.468, 1.12, FRONT - .42), (-.462, .885, FRONT - .285), (-.46, .90, FRONT - .205), tuple(foot)], 7)
    p.pipe('cable', hang, .021, 10)
    p.turned('solid_black', [(.021, 0), (.030, .004), (.026, .07), (.021, .075)], tuple(foot), tuple(hang[-4][i] - foot[i] for i in range(3)), 12)
    # --- services out of the deck at the back: two coolant hoses, the feeder duct, the bonding strap
    for x, mat in ((-.42, 'cable'), (-.28, 'cable')):
        p.turned('steel', [(.055, 0), (.055, .010), (.034, .012), (.034, .05)], (x, .10, BACK + .085), seg=14)
        p.pipe(mat, ak.spline([(x, .11, BACK + .085), (x, .22, BACK + .085), (x, .29, BACK + .05), (x, .30, BACK - .01)], 5), .026, 10)
    p.b('grey_metal', (.18, .52), (.10, .24), (BACK, BACK + .11), .008)
    p.pipe('yellow', [(HALF + .10, .102, BACK - .10), (HALF + .06, .13, BACK - .10), (HALF, .22, BACK - .10)], .007, 6)
    for x in (-1.02, 1.02):
        bollard(p, x, -1.02)
    ob, _ = p.split()
    return ob


if __name__ == '__main__':
    args = sys.argv[sys.argv.index('--') + 1:]
    ak.reset()
    ob = build()
    fk.shade([ob], .45, low=.50)
    fk.export(args[0], [ob])
