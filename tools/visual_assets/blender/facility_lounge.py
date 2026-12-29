"""The gate lounge of a stand: the room its passengers wait in, round the lift and the stair that bring them up.

Metres on the layout's own plan: x along the front from the core's end, y up, z from the front (the stand) to the back.
Where people walk, queue, stand and sit is the layout's (LOUNGE_* in models/vertiport_layout.py) and nothing stands in
it. The deck under the room is the page's and cannot be cut, so the stair does not really go down: its enclosure is
solid to 1.10 m and slatted above, and the people who use it sink behind it (passenger_boarding.js).

`party` is the same room with its far back corner given up: on a split deck two lounges stand back to back and their
plans overlap there by 1.74 m, so each ends at the middle of the overlap and the two share one wall.

    blender -b -t 1 --factory-startup --python-exit-code 1 -P tools/visual_assets/blender/facility_lounge.py -- OUT.glb [party]
"""
import math
import os
import random
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import facility_kit as fk  # noqa: E402
from facility_kit import Face, ak  # noqa: E402

LENGTH, DEPTH, HEIGHT = 9.6, 5.2, 3.6
FLOOR, CEILING, ROOF = .032, 2.86, 3.10
NEAR, FAR, FRONT, BACK = .14, 9.46, .14, 5.06       # the walls' middle planes
DOOR = (5.30, 7.10)
CORE = (.25, 3.85, .30, 2.90)                       # the core: along, front to back
SHAFT = 2.05                                        # the lift's side of it
LIFT, LEAF = 1.15, .45                              # middle of the lift's opening, width of one leaf
PARTY_FROM, PARTY = 5.54, 4.33                      # where the shared wall starts, and its middle
SILL, HEAD = .36, 2.76
SEATS = [2.9 + .62 * k for k in range(10)]
END_SEATS = [1.2 + .62 * k for k in range(4)]


class Wall:
    """Boxes along a wall: s along it, k out of the room."""

    def __init__(self, kit, axis, line, out):
        self.p, self.axis, self.line, self.out = kit, axis, line, out

    def b(self, mat, s, y, k, bevel=0.0):
        d = sorted(self.line + self.out * v for v in k)
        self.p.b(mat, s, y, d, bevel) if self.axis == 'x' else self.p.b(mat, d, y, s, bevel)

    def pane(self, s, y, k=0.0):
        d = self.line + self.out * k
        ring = [(s[0], y[0]), (s[1], y[0]), (s[1], y[1]), (s[0], y[1])]
        self.p.quad('clear', [(a, h, d) if self.axis == 'x' else (d, h, a) for a, h in ring])

    def post(self, s, y=(FLOOR, CEILING), wide=.054):
        """A mullion: thermal box inside, a snap cap outside, gaskets where the glass meets it."""
        h = wide / 2
        self.b('frame', (s - h, s + h), y, (-.085, -.012), .004)
        self.b('gasket', (s - h - .007, s + h + .007), y, (-.012, .010))
        self.b('frame_dark', (s - h, s + h), y, (.010, .030), .003)

    def glaze(self, posts, sill=SILL, head=HEAD, open_=()):
        """Bays between posts: a clad upstand with its sill, the pane, the head."""
        for a, b in zip(posts, posts[1:]):
            if (a, b) in open_:
                continue
            s = (a + .027, b - .027)
            self.b('white_metal', s, (.0, sill - .02), (-.030, .022))
            self.b('alloy', s, (sill - .02, sill), (-.085, .040), .003)
            self.b('alloy', s, (FLOOR, FLOOR + .08), (-.040, -.030))
            self.b('frame', s, (sill, sill + .035), (-.045, .012), .003)
            self.b('frame', s, (head, CEILING), (-.060, .022), .003)
            self.pane((s[0] - .005, s[1] + .005), (sill + .02, head + .01))


def rail(p, points, r=.021):
    p.pipe('steel', points, r, 10)


def seats(p, places, facing):
    """Beam seating: moulded oak shells with woven pads on one beam, cast legs, an arm at every second place."""
    def at(along, back, y):                       # `back`: from the sitter's middle towards the backrest
        return (along, y, facing[1] + back) if facing[0] == 'front' else (facing[1] + back, y, along)

    def box(mat, along, y, back, bevel=0.0):
        a, b = at(along[0], back[0], y[0]), at(along[1], back[1], y[1])
        p.b(mat, *[tuple(sorted((a[i], b[i]))) for i in range(3)], bevel)

    first, last = min(places), max(places)
    box('steel', (first - .30, last + .30), (.300, .360), (-.03, .03), .008)
    legs = [first, last] if len(places) < 5 else [first, places[len(places) // 3] + .31, places[2 * len(places) // 3] + .31, last]
    for a in legs:
        box('steel', (a - .022, a + .022), (FLOOR + .02, .31), (-.020, .020), .006)
        for sign in (-1, 1):
            p.loftpiece('steel', [[at(a + x, sign * q, y) for x, y in ((-.026, FLOOR), (.026, FLOOR), (.018, FLOOR + h), (-.018, FLOOR + h))][::1 if sign > 0 else -1]
                                  for q, h in ((.0, .055), (.27, .022))])
    shell = [(-.262, .404), (-.20, .398), (-.02, .384), (.14, .384), (.215, .412), (.258, .50), (.300, .66), (.332, .82),
             (.346, .818), (.316, .655), (.276, .49), (.232, .398), (.145, .366), (-.02, .366), (-.20, .380), (-.262, .388)]
    pad = [(-.250, .412), (-.235, .436), (-.18, .446), (-.02, .440), (.12, .438), (.185, .456), (.225, .53), (.268, .68), (.296, .785),
           (.313, .790), (.322, .780), (.292, .665), (.250, .505), (.208, .420), (.14, .394), (-.02, .394), (-.20, .406)]
    for a in places:
        p.loftpiece('oak', [[at(a + w, u, y) for u, y in shell] for w in (-.275, .275)])
        middle = (sum(u for u, _ in pad) / len(pad), sum(y for _, y in pad) / len(pad))
        rings = []
        for w, f in ((-.252, .0), (-.228, 1), (.228, 1), (.252, .0)):
            rings.append([at(a + w, u if f else u, y - (1 - f) * .010 * (1 if i < 9 else 0)) for i, (u, y) in enumerate(pad)])
        del middle
        p.loft(rings, p.m('fabric'), True)
        p.shell()
        box('steel', (a - .10, a + .10), (.355, .372), (-.10, .10), .003)
    p.shell()
    ends = [first - .31] + [a + .31 for a in places][1::2]
    if ends[-1] < last:
        ends.append(last + .31)
    for a in ends:
        for q in (-.13, .10):
            box('steel', (a - .009, a + .009), (.34, .63), (q - .014, q + .014), .003)
        box('solid_black', (a - .024, a + .024), (.63, .652), (-.17, .15), .008)


def plant(p, at, height, spread, leaves, seed):
    """An indoor plant: slender leaves out of one crown, the inner ones upright, the outer ones arching over.

    A leaf is a blade folded along its rib: narrow at the stalk, widest before its middle, drawn out to a point."""
    rng = random.Random(seed)
    x, y, z = at
    shape = [(.0, .10), (.16, .34), (.34, .90), (.52, 1.0), (.70, .78), (.87, .40), (1.0, .03)]
    for k in range(leaves):
        out = (k + .5) / leaves
        a = 2.399963 * k + rng.uniform(-.35, .35)
        rise = height * (1 - .72 * out + rng.uniform(-.10, .10))
        reach = spread * (.30 + .75 * out) * rng.uniform(.85, 1.15)
        droop, twist = .35 + .75 * out, rng.uniform(-.5, .5)
        half = (.013 + .011 * height) * rng.uniform(.8, 1.15)
        c, s = math.cos(a), math.sin(a)
        rows = []
        for f, w in shape:
            r, up = .012 + reach * f ** 1.25, rise * (f * (1 + droop) - droop * f * f)
            q, w = (x + c * r - s * twist * reach * .3 * f * f, y + up, z + s * r + c * twist * reach * .3 * f * f), w * half
            t = twist * f
            rows.append([(q[0] - s * w, q[1] + w * (.45 + t), q[2] + c * w), q, (q[0] + s * w, q[1] + w * (.45 - t), q[2] - c * w)])
        for flip in (False, True):
            p.grid(rows, p.m('leaf'), flip=flip)
        p.lay()


def pot(p, a, d, y, soil=.04):
    p.b('white_metal', a, (FLOOR, y), d, .012)
    p.b('soil', (a[0] + .02, a[1] - .02), (y - soil, y + .003), (d[0] + .02, d[1] - .02))


def build(party=False):
    p = fk.Kit('lounge_party' if party else 'lounge', 'lounge')
    plan = [(0, 0), (LENGTH, 0), (LENGTH, PARTY), (PARTY_FROM, PARTY), (PARTY_FROM, DEPTH), (0, DEPTH)] if party else [(0, 0), (LENGTH, 0), (LENGTH, DEPTH), (0, DEPTH)]
    far_d = PARTY - .03 if party else BACK
    back_a = PARTY_FROM - .03 if party else FAR
    front, back = Wall(p, 'x', FRONT, -1), Wall(p, 'x', BACK, 1)
    near, far = Wall(p, 'z', NEAR, -1), Wall(p, 'z', FAR, 1)

    # --- floor: a kerb round the slab, 0.6 m tiles cut at the walls, the door's mats and guides
    p.sweep('plinth', plan, [(0, 0), (0, .022), (-.008, FLOOR - .002), (-.32, FLOOR - .002), (-.32, 0)])
    for a, d in ([((.17, CORE[1]), (CORE[3], BACK)), ((CORE[1], back_a), (FRONT, BACK))] if not party else
                 [((.17, CORE[1]), (CORE[3], BACK)), ((CORE[1], back_a), (FRONT, BACK)), ((back_a, FAR), (FRONT, far_d))]):
        p.tiles('tile', a, d, FLOOR, .6, (0, .1))
    p.b('rubber', (DOOR[0], DOOR[1]), (0, .012), (-.18, -.002), .004, grain='x')
    p.b('steel', (DOOR[0] - .05, DOOR[1] + .05), (FLOOR - .004, FLOOR + .004), (.02, .27))
    p.b('rubber', (DOOR[0] + .03, DOOR[1] - .03), (FLOOR - .004, FLOOR + .005), (.30, 1.10), grain='x')
    p.b('steel', (4.34, 8.06), (FLOOR, FLOOR + .006), (.222, .234))
    p.tiles('tactile', (LIFT - .45, LIFT + .45), (2.97, 3.27), FLOOR + .004, .3, (LIFT - .45, 2.97))

    # --- roof: membrane inside a coped parapet, a fascia with its drip, the ceiling below
    deck = [((.10, LENGTH - .10), (.10, PARTY - .10)), ((.10, PARTY_FROM - .10), (PARTY - .10, DEPTH - .10))] if party else [((.10, LENGTH - .10), (.10, DEPTH - .10))]
    for a, d in deck:
        p.tiles('roof', a, d, ROOF, 1.2)
    p.sweep('white_metal', plan, [(0, 2.885), (0, 3.115), (-.012, 3.127), (-.018, 2.885)])
    p.sweep('grey_metal', plan, [(.0, 3.118), (.0, 3.142), (-.012, 3.150), (-.115, 3.142), (-.115, ROOF - .01), (-.018, 3.112)])
    p.sweep('frame_dark', plan, [(-.012, 2.846), (-.012, 2.887), (-.030, 2.887), (-.030, 2.846)])
    p.sweep('white_metal', plan, [(-.028, 2.850), (-.028, 2.90), (-.20, 2.90), (-.20, 2.850)])
    if party:
        p.tiles('perf', (.17, FAR), (.17, far_d), CEILING, .6, (0, .1), up=False, turn=False)
        p.tiles('perf', (.17, back_a), (far_d, BACK), CEILING, .6, (0, .1), up=False, turn=False)
    else:
        p.tiles('perf', (.17, FAR), (.17, BACK), CEILING, .6, (0, .1), up=False, turn=False)
    p.b('lamp', (.24, FAR - .1), (2.842, 2.849), (.050, .078))                                  # the line of light under the front edge

    # --- the front: oak flutes on the core, then glass and the sliding door
    p.b('core', (NEAR - .03, CORE[1]), (FLOOR, CEILING), (.110, .175))
    p.b('graphite', (NEAR - .03, CORE[1] - .02), (.05, 2.84), (.082, .110))
    count = 30
    for k in range(count):
        a = .165 + k * (3.60 / (count - 1))
        p.b('oak', (a, a + .068), (.09, 2.82), (.038, .083), .005, grain='y')
    p.b('frame_dark', (NEAR - .03, CORE[1] - .02), (.045, .085), (.034, .11), .004)
    p.b('frame_dark', (.88, 3.12), (1.80, 2.40), (.010, .040), .006)
    face = Face((2.0, 0, .0095), (0, 0, -1))
    p.art('fascia', face, (-1.07, 1.07), (1.848, 2.350), .0)
    posts = [3.91, 5.24, 7.16, 8.30, FAR]
    for s in posts:
        front.post(s)
    front.glaze(posts, open_=((5.24, 7.16),))
    front.b('frame', (5.267, 7.133), (HEAD, CEILING), (-.060, .022), .003)
    front.pane((5.262, 7.138), (2.44, HEAD + .01))
    p.b('frame', (5.19, 7.21), (2.235, 2.445), (.070, .285), .008)                               # the operator over the door
    p.b('alloy', (5.26, 7.14), (2.262, 2.420), (.064, .072), .003)
    p.b('frame', (4.32, 5.19), (2.262, 2.335), (.190, .270), .005)
    p.b('frame', (7.21, 8.08), (2.262, 2.335), (.190, .270), .005)
    for z, n in ((.064, -1), (.285, 1)):                                                         # presence sensors
        p.b('solid_black', (6.11, 6.29), (2.247, 2.285), (min(z, z + n * .035), max(z, z + n * .035)), .010)
    p.b('lamp_white', (5.42, 6.98), (2.2315, 2.236), (.10, .125))
    for a0, a1 in ((4.36, 5.31), (7.09, 8.04)):                                                  # leaves, run back
        p.quad('clear', [(a0 + .02, .10, .228), (a1 - .02, .10, .228), (a1 - .02, 2.22, .228), (a0 + .02, 2.22, .228)])
        for s in (a0, a1 - .038):
            p.b('frame_dark', (s, s + .038), (.045, 2.262), (.208, .248), .004)
        p.b('frame_dark', (a0 + .038, a1 - .038), (.045, .125), (.208, .248), .004)
        p.b('frame_dark', (a0 + .038, a1 - .038), (2.20, 2.262), (.208, .248), .004)
        grip = a1 - .10 if a0 < 5 else a0 + .10
        rail(p, [(grip, .86, .262), (grip, 1.26, .262)], .011)
        for y in (.90, 1.22):
            p.rod('steel', (grip, y, .23), (grip, y, .262), .007, 8)

    # --- the other walls
    posts = [NEAR, 1.32, 2.50, 3.70, 4.90, 6.05, 7.20, 8.33, FAR] if not party else [NEAR, 1.32, 2.50, 3.70, 4.62, back_a]
    for s in posts:
        back.post(s)
    back.glaze(posts)
    posts = [FRONT, 1.37, 2.60, 3.83, BACK] if not party else [FRONT, 1.50, 2.86, far_d]
    for s in posts[1:-1]:
        far.post(s)
    for s in (posts[0], posts[-1]):
        far.b('frame', (s - .030, s + .030), (FLOOR, CEILING), (-.03, .03), .005)
    far.glaze(posts)
    near.b('core', (.11, CORE[3]), (FLOOR, CEILING), (-.030, .020))
    for k in range(3):                                                                           # rainscreen panels with open joints
        d0, d1 = .10 + k * .935, .10 + (k + 1) * .935 - .012
        for y0, y1 in ((.05, 1.44), (1.452, 2.84)):
            near.b('grey_metal', (d0, d1), (y0, y1), (.030, .046), .004)
    near.post(CORE[3] + .03)
    near.post(3.99)
    near.b('frame', (BACK - .030, BACK + .030), (FLOOR, CEILING), (-.03, .03), .005)
    near.glaze([CORE[3] + .03, 3.99, BACK])
    if party:                                                                                    # the shared wall and its return
        p.b('core', (back_a - .03, FAR + .03), (.0, CEILING), (PARTY - .06, PARTY - .002))
        p.b('core', (back_a - .03, back_a + .028), (.0, CEILING), (PARTY - .06, BACK + .03))
        p.b('alloy', (back_a, FAR), (FLOOR, FLOOR + .08), (PARTY - .072, PARTY - .06))
        for k in range(5):
            s = back_a + .10 + k * .765
            p.b('oak' if k in (1, 3) else 'perf', (s, s + .74), (.40, 2.62), (PARTY - .085, PARTY - .06), .006)
        p.b('perf', (back_a - .055, back_a - .03), (.40, 2.62), (PARTY + .05, BACK - .10), .006)

    core(p)
    fittings(p, party)
    services(p, party)
    ob, glass = p.split()
    return ob, glass


def core(p):
    a0, a1, d0, d1 = CORE
    out = Face((0, 0, d1), (0, 0, 1))
    # --- the lift: shaft, portal, hollow car, two leaves the page can part
    p.b('core', (a0, SHAFT), (2.10, 3.56), (d0, d1))
    p.b('core', (a0, a0 + .05), (FLOOR, 2.10), (d0, d1))
    p.b('core', (SHAFT - .05, SHAFT), (FLOOR, 2.10), (d0, d1))
    p.b('grey_metal', (a0 - .035, SHAFT + .035), (3.545, 3.598), (d0 - .035, d1 + .035), .010)
    p.b('oak_dark', (a0 + .05, SHAFT - .05), (FLOOR + .9, 2.10), (d0 + .17, d0 + .19))                 # the car
    p.b('steel', (a0 + .05, SHAFT - .05), (FLOOR, FLOOR + .9), (d0 + .165, d0 + .19))
    for a in (a0 + .05, SHAFT - .062):
        p.b('steel', (a, a + .012), (FLOOR, 2.10), (d0 + .19, d1 - .16))
    p.b('rubber', (a0 + .05, SHAFT - .05), (FLOOR - .01, FLOOR + .001), (d0 + .19, d1 - .13))
    rail(p, [(a0 + .10, .92, d0 + .235), (SHAFT - .10, .92, d0 + .235)], .017)
    p.b('lamp_white', (a0 + .30, SHAFT - .30), (2.094, 2.099), (.9, 2.3))
    opening = (LIFT - LEAF, LIFT + LEAF)
    for s in ((a0, opening[0] - .06), (opening[1] + .06, SHAFT)):
        p.b('oak', s, (FLOOR + .10, 2.10), (d1 - .055, d1 + .012), .004, grain='y')
        p.b('alloy', s, (FLOOR, FLOOR + .10), (d1 - .055, d1 + .008))
    p.b('oak', (a0, SHAFT), (2.16, CEILING), (d1, d1 + .012), .004, grain='x')
    for s in ((opening[0] - .06, opening[0]), (opening[1], opening[1] + .06)):
        p.b('steel', s, (FLOOR, 2.10), (d1 - .06, d1 + .030), .004)
    p.b('steel', (opening[0] - .06, opening[1] + .06), (2.10, 2.16), (d1 - .06, d1 + .030), .004)
    p.b('steel', (opening[0], opening[1]), (FLOOR - .006, FLOOR + .003), (d1 - .14, d1 + .02))
    p.b('void', (opening[0], opening[1]), (FLOOR + .003, FLOOR + .004), (d1 - .088, d1 - .082))
    for side, name in ((-1, 'lift_left'), (1, 'lift_right')):
        s = sorted((LIFT + side * .002, LIFT + side * (LEAF + .012)))
        p.b(name, s, (FLOOR + .006, 2.105), (d1 - .098, d1 - .072), grain='y')
    p.on(out, 'solid_black', (LIFT - .215, LIFT + .215), (2.235, 2.375), (.012, .030), .005)
    p.art('liftsign', out, (LIFT - .20, LIFT + .20), (2.245, 2.365), .0305)
    p.on(out, 'solid_black', (1.765, 1.885), (.965, 1.155), (.012, .024), .006)
    p.art('call', out, (1.773, 1.877), (.975, 1.145), .0245)
    # --- the stair: solid to the hand, oak slats above, its head open to the room
    p.b('core', (SHAFT, a1), (FLOOR, CEILING), (d0 - .13, d0 + .02))
    p.b('core', (a1 - .10, a1), (FLOOR, 1.10), (d0, d1), .004)
    p.b('alloy', (a1 - .108, a1 + .008), (FLOOR, FLOOR + .09), (d0, d1 + .008))
    p.b('oak', (a1 - .118, a1 + .018), (1.10, 1.135), (d0, d1 + .018), .008, grain='z')
    for k in range(20):
        d = d0 + .10 + k * .124
        p.b('oak', (a1 - .085, a1 - .015), (1.135, 2.40), (d, d + .042), .005, grain='y')
    p.b('white_metal', (a1 - .10, a1), (2.40, CEILING), (d0, d1))
    p.b('white_metal', (SHAFT, a1 - .10), (2.40, CEILING), (d1 - .10, d1))
    p.b('steel', (a1 - .10, a1), (1.135, 2.40), (d1 - .06, d1), .006)
    p.art('stair', out, (2.62, 3.22), (2.52, 2.7075), .0015)
    side = Face((a1, 0, 0), (1, 0, 0))                                                               # out of the core, into the room
    p.art('stair', side, (-2.10, -1.50), (2.52, 2.7075), .0015)
    p.b('void', (SHAFT, a1 - .10), (FLOOR - .01, FLOOR + .001), (d0, d1))
    tones = ['stone', 'plinth', 'plinth', 'grey_metal', 'frame', 'frame', 'frame_dark', 'frame_dark', 'graphite']
    for k, tone in enumerate(tones[:9]):
        d = d1 - .02 - k * .275
        p.b(tone, (SHAFT + .02, a1 - .12), (FLOOR + .001, FLOOR + .004), (d - .225, d))
        p.b('yellow' if k == 0 else 'steel' if k < 4 else 'frame', (SHAFT + .02, a1 - .12), (FLOOR + .004, FLOOR + .008), (d - .045, d - .005))
    for a, wall in ((SHAFT + .07, SHAFT), (a1 - .17, a1 - .10)):
        points = [(a, .93, d1 + .14), (a, .93, d1 - .10), (a, .30, d1 - 1.02), (a, .04, d1 - 1.40)]
        rail(p, points)
        for q in (points[1], points[2]):
            p.rod('steel', q, (wall, q[1] - .05, q[2]), .008, 8)
    p.b('steel', (a1 - .06, a1 - .02), (FLOOR, 1.10), (d1 + .10, d1 + .14), .006)
    p.b('oak', (a1 - .118, a1 + .018), (1.10, 1.135), (d1 + .018, d1 + .16), .008, grain='z')


def fittings(p, party):
    # --- seats
    if party:
        seats(p, SEATS[:4], ('front', 4.55))
        seats(p, [7.24, 7.86, 8.48], ('front', 3.90))
    else:
        seats(p, SEATS, ('front', 4.55))
    seats(p, END_SEATS, ('row', 8.95))
    # --- the boarding desk against the front glass: oak front, white top, reader, screen
    p.b('oak', (4.30, 5.06), (.12, 1.02), (.36, .76), .010, grain='x')
    p.b('frame_dark', (4.33, 5.03), (FLOOR, .12), (.39, .73))
    p.b('solid_white', (4.26, 5.10), (1.02, 1.055), (.32, .80), .010)
    desk = Face((4.68, 0, .76), (0, 0, 1))
    p.on(desk, 'solid_white', (-.26, .26), (.66, .83), (.0, .012), .004)
    p.art('desk', desk, (-.24, .24), (.67, .82), .0125)
    p.on(desk, 'lamp_white', (-.37, .37), (1.004, 1.014), (.0, .004))
    p.b('solid_black', (4.84, 5.00), (1.055, 1.115), (.56, .74), .012)
    pad = Face((4.92, 1.118, .65), (0, 1, .25), (0, .25, -1))
    p.art('reader', pad, (-.07, .07), (-.0525, .0525), .004)
    p.rod('steel', (4.52, 1.055, .50), (4.52, 1.24, .50), .014, 10)
    screen = Face((4.52, 1.34, .50), (0, .18, -1), (0, 1, .18))
    p.on(screen, 'solid_black', (-.22, .22), (-.13, .13), (-.016, .008), .006)
    p.art('manifest', screen, (-.075, .075), (-.11, .11), .009)
    # --- the screen everybody looks at, hung clear of heads
    board = Face((4.62, 2.475, .92), (0, 0, 1))
    p.on(board, 'solid_black', (-.635, .635), (-.365, .365), (-.055, -.004), .008)
    p.on(board, 'graphite', (-.40, .40), (-.24, .24), (-.085, -.055), .010)
    p.art('board', board, (-.61, .61), (-.343, .343), -.003)
    for s in (-.34, .34):
        p.rod('steel', board.at(s, .20, -.07), (4.62 + s, CEILING, .85), .012, 10)
    # --- notices, safety, bins
    side = Face((3.85, 0, 0), (1, 0, 0))
    p.on(side, 'alloy', (-1.42, -.88), (1.20, 1.93), (-.014, .010), .005)
    p.art('notice', side, (-1.40, -.90), (1.224, 1.906), .0105)
    p.on(side, 'solid_white', (-2.40, -2.08), (1.20, 1.56), (-.014, .12), .010)
    p.art('aed', side, (-2.36, -2.12), (1.27, 1.51), .1205)
    p.on(side, 'red', (-2.72, -2.50), (.50, 1.06), (.0, .15), .010)
    p.art('extinguisher', side, (-2.70, -2.52), (.80, .98), .1505)
    p.b('white_metal', (8.52, 9.26), (FLOOR + .02, .92), (.28, .62), .010)
    p.b('frame_dark', (8.55, 9.23), (FLOOR, FLOOR + .02), (.31, .59))
    p.b('solid_white', (8.50, 9.28), (.92, .95), (.26, .64), .008)
    bins = Face((8.89, 0, .62), (0, 0, 1))
    p.art('bins', bins, (-.36, .36), (.72, .90), .0015)
    for k in range(3):
        a = 8.65 + k * .24
        p.b('void', (a - .075, a + .075), (.949, .953), (.36, .54), .001)
    # --- planting, in the corners nobody walks through
    pot(p, (7.76, 8.38), (.29, .55), .46)
    for k in range(3):
        plant(p, (7.88 + k * .19, .45, .42), .40, .17, 18, 30 + k)
    corners = [((.24, .68), (4.52, 4.96))] + ([((9.02, 9.40), (3.68, 4.10))] if party else [((8.96, 9.38), (4.20, 4.62))])
    for k, (a, d) in enumerate(corners):
        x, z = sum(a) / 2, sum(d) / 2
        p.turned('white_metal', [(0, 0), (.15, 0), (.165, .012), (.205, .44), (.20, .455), (.185, .45), (.18, .40), (0, .40)], (x, FLOOR, z), seg=24)
        p.turned('soil', [(.182, .0), (0, .012)], (x, FLOOR + .405, z), seg=16)
        for i, (dx, dz) in enumerate(((.0, .0), (.03, -.04), (-.04, .02))):
            p.pipe('oak_dark', [(x + dx, .42, z + dz), (x + dx * 1.6, .80, z + dz * 1.4), (x + dx * 2.4, 1.02 + .16 * i, z + dz * 2.2)], [.013, .010, .006], 6)
            plant(p, (x + dx * 2.4, .98 + .16 * i, z + dz * 2.2), .46, .27, 16, 50 + 10 * k + i)
        plant(p, (x, .42, z), .50, .24, 16, 80 + k)


def services(p, party):
    # --- the ceiling: two lines of light, downlights, air, sprinklers, detectors, a camera, the way out
    for a0, a1, d in ((4.02, 9.20, 1.76), (.50, 9.20, 3.98)):
        p.b('alloy', (a0 - .02, a1 + .02), (CEILING - .022, CEILING + .004), (d - .050, d + .050), .004)
        p.b('lamp', (a0, a1), (CEILING - .0245, CEILING - .021), (d - .036, d + .036))
    for a, d in ((.70, 3.30), (1.60, 3.30), (2.55, 3.30), (3.40, 3.30), (5.60, .62), (6.80, .62)):
        p.turned('alloy', [(0, -.012), (.060, -.012), (.066, -.006), (.066, .002), (0, .002)], (a, CEILING, d), seg=20)
        p.turned('lamp', [(0, -.0135), (.046, -.0135), (.046, -.011), (0, -.011)], (a, CEILING, d), seg=20)
    for a, d in ((5.70, 2.80), (8.10, 2.80), (2.10, 4.60)):                                       # swirl diffusers
        p.b('solid_white', (a - .24, a + .24), (CEILING - .012, CEILING + .002), (d - .24, d + .24), .003)
        for ring, r in enumerate((.075, .14, .20)):
            p.turned('grey_metal', [(r - .022, -.014), (r, -.020), (r + .004, -.012), (r - .022, -.012)], (a, CEILING, d), seg=24)
    for a, d in ((5.05, 2.30), (7.35, 2.30), (3.0, 4.30), (.95, 4.10)) + (() if party else ((7.0, 4.40),)):
        p.turned('steel', [(0, -.052), (.016, -.050), (.016, -.047), (.005, -.045), (.005, -.012), (.030, -.010), (.034, .0), (0, .0)], (a, CEILING, d), seg=12)
        p.turned('solid_white', [(0, -.036), (.036, -.036), (.052, -.018), (.052, 0), (0, 0)], (a + .62, CEILING, d), seg=16)
    p.turned('solid_white', [(.056, -.026), (.060, 0), (0, 0)], (5.05, CEILING, 3.30), seg=20)
    p.turned('solid_black', [(0, -.062), (.022, -.058), (.040, -.044), (.046, -.024), (0, -.024)], (5.05, CEILING, 3.30), seg=20)
    way = Face((6.20, 2.62, .36), (0, 0, 1))
    p.on(way, 'solid_white', (-.24, .24), (-.105, .105), (-.05, -.002), .006)
    p.art('exit', way, (-.215, .215), (-.092, .092), -.001)
    for s in (-.18, .18):
        p.rod('steel', way.at(s, .10, -.025), way.at(s, .245, -.025), .005, 8)
    # --- the roof: overrun louvres, two outdoor units on rails, hatch, photovoltaics, outlets
    for face in (Face((LIFT, 0, CORE[3]), (0, 0, 1)), Face((LIFT, 0, CORE[2]), (0, 0, -1))):
        p.on(face, 'void', (-.55, .55), (3.20, 3.44), (.0, .004))
        for k in range(5):
            p.on(face, 'alloy', (-.55, .55), (3.205 + k * .047, 3.24 + k * .047), (.006, .010), tilt=-38)
        for s in ((-.58, -.55), (.55, .58)):
            p.on(face, 'alloy', s, (3.17, 3.47), (0, .026), .003)
        for t in ((3.17, 3.20), (3.44, 3.47)):
            p.on(face, 'alloy', (-.55, .55), t, (0, .026), .003)
    for a in (4.35, 5.55):
        p.b('frame', (a, a + .92), (ROOF, ROOF + .05), (2.92, 2.97))
        p.b('frame', (a, a + .92), (ROOF, ROOF + .05), (3.23, 3.28))
        p.b('white_metal', (a, a + .92), (ROOF + .05, 3.585), (2.90, 3.30), .014)
        grille = Face((a + .36, 0, 2.90), (0, 0, -1))
        p.turned('void', [(.0, .003), (.175, .003), (.175, .0)], grille.at(0, 3.365, 0), grille.n, 24)
        for r in (.07, .125, .178):
            ring = [grille.at(r * math.cos(math.pi * k / 9), 3.365 + r * math.sin(math.pi * k / 9), .012) for k in range(19)]
            p.pipe('alloy', ring, .004, 4, False)
        for k in range(4):
            q = math.pi * k / 4
            p.pipe('alloy', [grille.at(.178 * math.cos(q), 3.365 + .178 * math.sin(q), .012), grille.at(-.178 * math.cos(q), 3.365 - .178 * math.sin(q), .012)], .003, 4, False)
        p.pipe('solid_white', [(a + .92, 3.22, 3.18), (a + 1.02, 3.22, 3.18), (a + 1.04, ROOF + .04, 3.18), (a + 1.04, ROOF, 3.18)], .018, 8)
    p.b('grey_metal', (2.55, 3.35), (ROOF, ROOF + .20), (3.45, 4.15), .012)
    p.b('white_metal', (2.52, 3.38), (ROOF + .20, ROOF + .25), (3.42, 4.18), .014)
    p.b('steel', (2.88, 3.02), (ROOF + .13, ROOF + .15), (4.18, 4.21), .004)
    for a, d in ((1.30, 3.70), (3.70, .75)):
        p.turned('alloy', [(.12, 0), (.075, .02), (.06, .03), (.06, .26), (.095, .27), (.095, .32), (.06, .36), (0, .37)], (a, ROOF, d), seg=18)
    slope = math.radians(8)
    for i in range(2):
        for k in range(4 if not party else 3):
            u = Face((6.92 + i * 1.16 + .57, ROOF + .15, .62 + k * 1.03 + .48), (0, math.cos(slope), -math.sin(slope)), (0, math.sin(slope), math.cos(slope)))
            p.on(u, 'alloy', (-.565, .565), (-.48, .48), (-.034, .0), .003)
            for s in ((-.55, -.006), (.006, .55)):
                p.quad('pv', [u.at(s[0], -.465, .001), u.at(s[1], -.465, .001), u.at(s[1], .465, .001), u.at(s[0], .465, .001)], [(0, 0), (1, 0), (1, 1), (0, 1)])
            for s in (-.42, .42):
                q = u.at(s, .40, -.034)
                p.b('alloy', (q.x - .015, q.x + .015), (ROOF, q.y), (q.z - .015, q.z + .015))
    # rainwater: an outlet and a downpipe at the core's back corner, and a lightning conductor on the coping
    p.pipe('grey_metal', [(.055, 2.96, 4.90), (.055, .10, 4.90), (.055, .05, 4.93)], .032, 12)
    p.b('grey_metal', (.015, .10), (2.85, 3.02), (4.82, 4.98), .008)
    for y in (.6, 1.7, 2.6):
        p.b('steel', (.02, .10), (y, y + .03), (4.86, 4.94), .003)


if __name__ == '__main__':
    args = sys.argv[sys.argv.index('--') + 1:]
    ak.reset()
    ob, glass = build(len(args) > 1 and args[1] == 'party')
    fk.shade([ob], .55, low=.50, hide=[glass])
    fk.plain_colour(glass)
    fk.export(args[0], [ob, glass])
