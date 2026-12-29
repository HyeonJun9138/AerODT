"""The inside of the VoloCity in Blender: what the shared instrument panel stands in (dash wings either side of it), the
console with the side-stick between the seats, the thrust lever's box outboard of the pilot, the seats with their harness,
roof hoops, bulkhead, floor and door trim. Called by volocity_parts.py. Metres; seats in their node's frame (origin on the
floor under the hips), everything else in the scene frame. The panel itself comes from the shared cockpit module
(build_volocity_airframe.py), and so do the stick and the lever."""
import math

import numpy as np

import volocity_shapes as S
from volocity_shapes import G, K
from volocity_exterior import BODY, DOORS
import cockpit_layout as L

FLOOR = G.FLOOR_Y
CONSOLE_HALF, CONSOLE_TOP = .064, G.STICK[1] - .018          # the stick's and the lever's pivots stand 18 mm over their mounts
BOX_HALF = .050


def fillet(points, radius, n=4):
    """A closed polygon with its corners rounded; `radius` one number or one per corner."""
    q = np.asarray(points, float)
    r = np.broadcast_to(np.asarray(radius, float), (len(q),))
    out = []
    for k in range(len(q)):
        a, b, c = q[k - 1], q[k], q[(k + 1) % len(q)]
        u, v = (a - b) / np.linalg.norm(a - b), (c - b) / np.linalg.norm(c - b)
        d = min(r[k], np.linalg.norm(a - b) * .49, np.linalg.norm(c - b) * .49)
        if d < 1e-5:
            out.append(b[None])
            continue
        t = np.linspace(0, 1, n + 1)[:, None]
        p, s = b + u * d, b + v * d
        out.append((1 - t) ** 2 * p + 2 * t * (1 - t) * b + t ** 2 * s)
    return np.vstack(out)


def extrude(part, plane, outline, d0, d1, finish, bevel=.003, steps=1):
    """An outline carried from d0 to d1 with both rims rounded and both ends closed."""
    small, mid = S.inset(outline, bevel), S.inset(outline, bevel * .3)
    rows = [plane.at(small, d0), plane.at(mid, d0 + bevel * .3)]
    rows += [plane.at(outline, d) for d in np.linspace(d0 + bevel, d1 - bevel, steps + 1)]
    rows += [plane.at(mid, d1 - bevel * .3), plane.at(small, d1)]
    S.sheet(part, rows, finish, cv=True)
    S.cap(part, rows[0], finish, -plane.n)
    S.cap(part, rows[-1], finish, plane.n)


# ---- round the shared panel ------------------------------------------------------------------------------------------------
def dash():
    """A wing either side of the instrument panel, carrying its face and its brow on to the cabin's wall."""
    part = K.Part(f"{BODY}__dash")
    foot, top, deep = L.PANEL_FOOT + .004, L.PANEL_TOP + .008, L.DEPTH - .004
    side = fillet([(foot, .010), (top, .010), (top + .002, .075), (top - .020, deep), (foot + .082, deep), (foot, .055)],
                  [.012, .020, .012, .012, .012, .012], 4)
    at = np.array([np.asarray(G.PANEL_ORIGIN) + L.face(a, 0., -s) for a, s in side])
    wall = G.skin_z(at[:, 0], at[:, 1]) - .018
    # where the skin draws in at the brow the wing follows it round
    for s in (1, -1):
        rows = []
        for w in (0., .02, .5, 1.):
            q = at.copy()
            q[:, 2] = s * (.4990 + (np.maximum(wall, .500) - .4990) * w)
            rows.append(q)
        S.sheet(part, rows, "soft:frame", cv=True, away=at.mean(0) + [0, 0, s * .56])
        S.cap(part, rows[0], "soft:frame", (0, 0, -s))
        S.cap(part, rows[-1], "soft:frame", (0, 0, s))            # the end at the wall is seen through the canopy
        # a gasper for the outboard shoulder and a stitched line along the pad
        c = np.asarray(G.PANEL_ORIGIN) + L.face(.075, s * .556, -.010)
        n = np.array(L.TOWARD)
        S.revolve(part, [(.030, -.002), (.030, .004), (.027, .007), (.0235, .007), (.0215, .002)], "hard:bezel", c, n, 24)
        S.revolve(part, [(.0215, .002), (.017, .006), (.008, .0075), (0, .0075)], "hard:knob", c, n, 20)
        for k in (-1, 0, 1):
            plane = S.Plane(c, (0, 0, 1), L.UP)
            S.slab(part, plane, S.rounded(.030 - abs(k) * .006, .0022, .001, 1), .005, .0088, "hard:alloy", 0, (0, k * .0085))
    return [S.done(part, 40)]


def console():
    """Between the seats: a trunk from the floor whose top carries the side-stick under the pilot's right hand, an armrest with
    a lid behind it and a cabin air outlet for each side ahead."""
    part = K.Part(f"{BODY}__console")
    plane = S.Plane((0, 0, 0), (1, 0, 0), (0, 1, 0))
    top = CONSOLE_TOP
    shape = fillet([(-.33, FLOOR + .004), (-.33, top - .015), (-.30, top), (.415, top), (.560, .775), (.575, FLOOR + .004)],
                   [.004, .020, .030, .050, .050, .004], 5)
    extrude(part, plane, shape, -CONSOLE_HALF, CONSOLE_HALF, "hard:console", .008, 2)
    kick = fillet([(-.322, FLOOR + .002), (-.322, FLOOR + .110), (.560, FLOOR + .110), (.569, FLOOR + .002)], [.001, .02, .02, .001], 3)
    extrude(part, plane, kick, -CONSOLE_HALF - .003, CONSOLE_HALF + .003, "soft:carpet", .002)
    for s in (1, -1):
        face = S.Plane((0, 0, s * CONSOLE_HALF), (s, 0, 0), (0, 1, 0))
        inset = fillet([(-.285, .665), (-.285, top - .050), (.395, top - .050), (.500, .775), (.505, .665)], [.02, .02, .03, .03, .02], 4)
        S.slab(part, face, inset * [s, 1], -.001, .0022, "hard:pale", .0012)
        # louvred outlet for the footwells
        S.slab(part, face, S.rounded(.150, .058, .012, 3), .0015, .0052, "hard:bezel", .0012, (s * .330, .745))
        for k in range(4):
            S.quad(part, face, (s * .330, .727 + .012 * k), .128, .0055, .0054, "hard:void")
        for x in (-.268, .378):
            S.screw(part, face, (s * x, top - .064), .0022, .008)
        for x in (-.268, .488):
            S.screw(part, face, (s * x, .681), .0022, .008)
    deck = S.Plane((0, top, 0), (0, 0, 1), (1, 0, 0))
    deck.n = np.array([0., 1., 0.])
    # the stick's mount plate, then the armrest on its lid
    S.slab(part, deck, S.rounded(.104, .150, .012, 4), -.001, .0025, "hard:unit", .001, (0, G.STICK[0]))
    for x in (-.064, .064):
        for z in (-.041, .041):
            S.screw(part, deck, (z, G.STICK[0] + x), .0025, .0075)
    S.slab(part, deck, S.rounded(.112, .400, .020, 4), -.001, .008, "hard:unit", .002, (0, -.105))
    pad(part, (-.105, top + .008, 0.), .385, .052, .040)
    S.slab(part, deck, S.rounded(.034, .014, .005, 2), .004, .011, "hard:steel", .001, (0, .106))
    # tray with two outlets ahead of the stick
    S.slab(part, deck, S.rounded(.092, .034, .006, 3), -.001, .0022, "hard:bezel", .0008, (0, .402))
    for z in (-.022, .022):
        S.revolve(part, [(.0105, .002), (.0105, .0040), (.0085, .0046), (.0075, .0010), (0, .0010)], "hard:knob",
                  (.402, top, z), seg=16)
    return [S.done(part, 40)]


def pad(part, centre, long, half, high, finish="soft:grip"):
    """A padded armrest along x with a crowned top and rolled ends."""
    x, y, z = centre
    rows = []
    for u in (-1, -.985, -.94, -.80, -.3, .3, .80, .94, .985, 1):
        k = (1 - abs(u) ** 14) ** .5 if abs(u) < 1 else 0.
        k = .55 + .45 * k
        o = G.oval(half * (.80 + .20 * k), high / 2 * k, 18, exponent=3.0)[:-1]
        rows.append(np.column_stack((np.full(len(o), x + u * long / 2), y + high / 2 * k + o[:, 1] - high / 2 * (k - 1) * 0, z + o[:, 0])))
    S.sheet(part, rows, finish, cv=True)
    S.cap(part, rows[0], finish, (-1, 0, 0))
    S.cap(part, rows[-1], finish, (1, 0, 0))


def lever_box():
    """Outboard of each seat an armrest on a post from the seat's rail; the pilot's carries the thrust lever's quadrant."""
    part = K.Part(f"{BODY}__arms")
    top = CONSOLE_TOP
    for s in (-1, 1):
        z = s * abs(G.THROTTLE[2])
        plane = S.Plane((0, 0, z), (1, 0, 0), (0, 1, 0))
        front = .400 if s < 0 else .180
        beam = fillet([(-.270, top - .052), (-.270, top), (front, top), (front, top - .030), (front - .050, top - .062), (-.10, top - .062)],
                      [.018, .012, .016, .020, .040, .03], 4)
        extrude(part, plane, beam, -BOX_HALF + .002, BOX_HALF - .002, "hard:console", .006, 1)
        deck = S.Plane((0, top, z), (0, 0, 1), (1, 0, 0))
        deck.n = np.array([0., 1., 0.])
        pad(part, (-.075 if s < 0 else -.055, top - .002, z), .340 if s < 0 else .400, .040, .036)
        if s < 0:
            for x in (-.108, .108):
                S.screw(part, deck, (0., G.THROTTLE[0] + x), 0., .008)
        # the post: a swan-necked arm from the seat's side frame
        inner = z - s * .118
        path = K.spline([(-.060, FLOOR + .155, inner), (-.060, FLOOR + .200, inner + s * .030), (-.060, FLOOR + .270, z - s * .012),
                         (-.060, FLOOR + .330, z), (-.060, top - .055, z)], 4)
        S.tube(part, path, .016, "hard:alloy", 12)
        S.revolve(part, [(.030, 0), (.030, .006), (.020, .012), (.0165, .012)], "hard:bezel", (-.060, top - .075, z), seg=18)
        clamp = S.Plane((-.060, FLOOR + .155, inner), (0, 0, 1), (1, 0, 0))
        clamp.n = np.array([0., 1., 0.])
        S.slab(part, clamp, S.rounded(.060, .080, .010, 3), -.020, .014, "hard:alloy", .003, back=True)
    return [S.done(part, 40)]


# ---- seats --------------------------------------------------------------------------------------------------------------------
HALF = .235                                      # half width of the seat
LEAN = math.tan(math.radians(14))


def seat():
    """One crew seat about its node: cushion and back in stitched panels between side bolsters, headrest, shell, energy-absorbing
    legs on the floor rails, and a four-point harness."""
    part = K.Part("Seat__seat")
    pan = G.SEAT_M
    z = np.concatenate((np.linspace(-HALF, -.165, 6), np.linspace(-.145, .145, 7), np.linspace(.165, HALF, 6)))
    n = len(z)

    def tint(i, j, count):
        if j >= n - 1 or not (5 <= j <= n - 7):
            return "leather:bolster" if j < n - 1 else "leather:seat"
        return "leather:seat"

    def bolster(a, high):
        t = np.clip((np.abs(a) - .150) / (HALF - .150), 0, 1)
        return high * np.sin(np.minimum(t * 1.30, 1) * math.pi / 2) * np.where(t > .77, np.sqrt(np.clip(1 - ((t - .77) / .23) ** 2, 0, 1)) * .75 + .25, 1)

    def groove(u, count, deep):
        return -deep * np.exp(-((np.abs((u * count) % 1 - .5) - .5) / .06) ** 2)
    # cushion: sections across, from the back edge to the waterfall in front
    rows = []
    for x in np.concatenate((np.linspace(-.215, .20, 19), np.linspace(.225, .315, 6))):
        fall = max(0., (x - .20) / .115)
        y = pan - .006 - .075 * (1 - math.sqrt(max(0., 1 - fall ** 2))) + .012 * max(0., x) / .2
        y += float(groove(np.array((x + .215) / .415), 5, .0055)) * (np.abs(z) < .15) * (fall == 0)
        up = y + bolster(z, .034) * (1 - .5 * fall)
        rows.append(np.vstack((np.column_stack((np.full(n, x), up, z)), [[x, pan - .105, HALF - .012], [x, pan - .105, -HALF + .012]])))
    S.sheet(part, rows, lambda i, j: tint(i, j, 0), cv=True)
    S.cap(part, rows[0], "leather:bolster", (-1, 0, 0))
    S.cap(part, rows[-1], "leather:bolster", (1, 0, 0))
    # back: the same, up a reclined line that swells at the loins
    rows = []
    spine = lambda h: -.236 - LEAN * (h - .70) + .020 * math.exp(-((h - .52) / .11) ** 2)       # noqa: E731
    for h in np.concatenate((np.linspace(.335, .97, 23), np.linspace(.985, 1.040, 5))):
        fall = max(0., (h - .97) / .070)
        wide = 1 - .16 * float(G.smoothstep(.70, 1.05, h))
        x = spine(h) - .040 * (1 - math.sqrt(max(0., 1 - fall ** 2)))
        x += float(groove(np.array((h - .335) / .635), 7, .0055)) * (np.abs(z) < .15) * (fall == 0)
        front = x + bolster(z, .046) * (1 - .6 * fall)
        back = x - .072 + .020 * fall
        rows.append(np.vstack((np.column_stack((front, np.full(n, h), z * wide)), [[np.min(back), h, (HALF - .014) * wide], [np.min(back), h, (-HALF + .014) * wide]])))
    S.sheet(part, rows, lambda i, j: tint(i, j, 0), cv=True)
    S.cap(part, rows[0], "leather:bolster", (0, -1, 0))
    S.cap(part, rows[-1], "leather:bolster", (0, 1, 0))
    for s in (-1, 1):                              # piping where bolster and panel are sewn together
        S.tube(part, [(x, pan - .0012 + .012 * max(0., x) / .2, s * .152) for x in np.linspace(-.18, .20, 8)], .0016, "leather:stitch", 5, False)
        S.tube(part, [(spine(h) + .0060, h, s * .152 * (1 - .16 * float(G.smoothstep(.70, 1.05, h)))) for h in np.linspace(.37, .97, 14)],
               .0016, "leather:stitch", 5, False)
    # shell behind the back, open round the cushion's foot
    rows = []
    for h in np.linspace(.300, 1.020, 13):
        wide = (HALF + .010) * (1 - .16 * float(G.smoothstep(.70, 1.05, h)))
        end = float(np.clip((h - .95) / .07, 0, 1))
        wide *= 1 - .10 * end ** 2
        x = spine(min(h, .97)) - (LEAN * max(0., h - .97))
        o = np.array([(-.022, .945), (-.013, .972), (-.016, 1.), (-.060, 1.), (-.083, .93), (-.094, .72), (-.098, .35), (-.098, 0.), (-.098, -.35), (-.094, -.72),
                      (-.083, -.93), (-.060, -1.), (-.016, -1.), (-.013, -.972), (-.022, -.945)])
        rows.append(np.column_stack((x + o[:, 0] * (1 - .15 * end), np.full(len(o), h), o[:, 1] * wide)))
    S.sheet(part, rows, "hard:shell", away=(-.10, .70, 0))
    S.cap(part, np.asarray(rows[-1]), "hard:shell", (0, 1, 0))
    S.cap(part, np.asarray(rows[0]), "hard:shell", (0, -1, 0))
    # headrest on two posts
    top = spine(1.17) - .010
    for s in (-1, 1):
        S.tube(part, [(spine(1.0) - .036, 1.00, s * .062), (spine(1.09) - .040, 1.09, s * .062)], .0075, "hard:steel", 10, False)
    rows = []
    for u in np.sin(np.linspace(-math.pi / 2, math.pi / 2, 13)):
        k = (1 - abs(u) ** 3.2) ** (1 / 3.2)
        o = G.oval(.044, .095, 26, exponent=2.9)[:-1] * (.45 + .55 * k)
        rows.append(np.column_stack((top - .022 + o[:, 0] - o[:, 1] * LEAN + .016 * abs(u) ** 2, 1.170 + o[:, 1], np.full(len(o), u * .148))))
    S.sheet(part, rows, "leather:bolster", cv=True)
    S.cap(part, rows[0], "leather:bolster", (0, 0, -1))
    S.cap(part, rows[-1], "leather:bolster", (0, 0, 1))
    # pan, legs and carriages on the rails
    deck = S.Plane((.035, pan - .128, 0), (0, 0, 1), (1, 0, 0))
    deck.n = np.array([0., 1., 0.])
    S.slab(part, deck, S.rounded(.450, .510, .040, 4), 0., .030, "hard:bezel", .004, back=True)
    for s in (-1, 1):
        for a, b, r in (((.225, .022, s * .170), (.120, pan - .124, s * .185), .013), ((-.170, .022, s * .170), (-.110, pan - .124, s * .185), .013),
                        ((.200, .030, s * .170), (-.130, pan - .130, s * .180), .010)):
            S.tube(part, [a, b], r, "hard:alloy", 10, False)
        a, b = np.array((.200, .030, s * .170)), np.array((-.130, pan - .130, s * .180))
        S.tube(part, [a + (b - a) * .30, a + (b - a) * .72], .0155, "hard:steel", 12)              # the stroking absorber
        for x in (.225, -.170):
            foot = S.Plane((x, .006, s * .170), (0, 0, 1), (1, 0, 0))
            foot.n = np.array([0., 1., 0.])
            S.slab(part, foot, S.rounded(.046, .085, .008, 3), 0., .022, "hard:alloy", .003)
        side = S.Plane((0, 0, s * (HALF - .004)), (s, 0, 0), (0, 1, 0))
        S.slab(part, side, fillet(np.array([(-.215, .205), (-.215, .335), (.03, .275), (.235, .262), (.250, .215)]) * [s, 1], [.02, .03, .05, .02, .02], 3),
               -.004, .012, "hard:shell", .004)
    # harness: two shoulder straps over the shell's top into one buckle, two lap straps from the pan
    buckle = np.array([spine(.44) + .030, .435, 0.])
    for s in (-1, 1):
        path = [(spine(1.03) - .080, .90, s * .080), (spine(1.03) - .074, 1.030, s * .080), (spine(1.03) - .010, 1.052, s * .080)]
        path += [(spine(h) + .0045 + .004 * math.sin((h - .5) * 5), h, s * (.080 - .055 * float(G.smoothstep(.95, .47, h)) if h < .95 else .080))
                 for h in (1.00, .93, .85, .76, .67, .58, .50)]
        path += [tuple(buckle + [0, .022, s * .018])]
        strap(part, path, .046, (0, 0, 1))
        strap(part, [(-.165, .270, s * .232), (-.165, .345, s * .222), (-.170, .385, s * .185), (buckle[0] - .024, .425, s * .110), tuple(buckle + [0, 0, s * .020])],
              .046, (.35, .95, 0))
        S.quad(part, S.Plane((-.165, .252, s * .240), (s, 0, 0), (0, 1, 0)), (0, 0), .030, .050, .0, "hard:steel")
    front = S.Plane(buckle + [.004, 0, 0], (0, 0, -1), (0, 1, 0))
    S.slab(part, front, S.rounded(.062, .056, .022, 5), -.010, .012, "hard:knob", .004, back=True)
    S.revolve(part, [(.020, .012), (.020, .016), (.017, .018), (0, .018)], "hard:steel", front.o, front.n, 18)
    return [S.done(part, 40)]


def strap(part, path, width, across):
    """Flat webbing along points, 2 mm thick, its width along `across` as far as the path allows."""
    q = np.array([tuple(p) for p in K.spline(path, 4)])
    t = np.gradient(q, axis=0)
    t /= np.linalg.norm(t, axis=1, keepdims=True)
    a = np.asarray(across, float) - t * (t @ np.asarray(across, float))[:, None]
    a /= np.linalg.norm(a, axis=1, keepdims=True)
    n = np.cross(t, a)
    h, e = width / 2, .0010
    rows = np.stack([q + a * i + n * j for i, j in ((-h, -e), (h, -e), (h, e), (-h, e))], 1)
    S.sheet(part, rows, "leather:belt", cv=True)


# ---- the room ---------------------------------------------------------------------------------------------------------------
def hoop(part, x, low, half=.026, proud=.030, finish="soft:frame"):
    """A padded frame under the skin from one side over the roof to the other."""
    o = G._half_outline(x, 90)
    o = o[o[:, 0] > low][::2]
    ring = np.vstack((o, o[::-1][1:] * [1, -1]))                     # y, z: up starboard, down port
    d = np.gradient(ring, axis=0)
    inward = np.column_stack((-d[:, 1], d[:, 0]))
    inward /= np.linalg.norm(inward, axis=1, keepdims=True)
    if np.sum(inward * (ring - [1.1, 0])) > 0:
        inward = -inward
    rows = []
    for dx, lift in ((-half, .0165), (-half * .92, .017 + proud * .75), (-half * .60, .017 + proud), (half * .60, .017 + proud),
                     (half * .92, .017 + proud * .75), (half, .0165)):
        # the skin's own width at that station
        scale = G.cabin_section(np.array([x + dx]))
        here = G._half_outline(x + dx, 90)
        here = here[here[:, 0] > low][::2]
        k = min(len(here), len(o))
        q = np.vstack((here[-k:], here[-k:][::-1][1:] * [1, -1]))
        del scale
        rows.append(np.column_stack((np.full(len(q), x + dx), q + inward[-len(q):] * lift if len(q) == len(inward) else q)))
    if len({len(r) for r in rows}) != 1:
        raise ValueError("a hoop's sections must have the same points")
    S.sheet(part, rows, finish, away=None, face=None) if False else _inward_sheet(part, rows, finish, x)
    _inward_sheet(part, [rows[0], rows[-1]], finish, x, back=True)       # its back, seen through the canopy


def _inward_sheet(part, rows, finish, x, back=False):
    Q = np.asarray(rows)
    a, b, c, d = Q[:-1, :-1], Q[1:, :-1], Q[1:, 1:], Q[:-1, 1:]
    n = np.cross(c - a, d - b)
    if (np.sum(n * ((a + c) / 2 - [x, 1.15, 0])) > 0) != back:
        Q = Q[::-1]
    vs = [[part.bm.verts.new((p[0], -p[2], p[1])) for p in r] for r in Q]
    slot = part.slot(S.mat(finish))
    for i in range(len(Q) - 1):
        for j in range(Q.shape[1] - 1):
            f = part.bm.faces.new((vs[i][j], vs[i + 1][j], vs[i + 1][j + 1], vs[i][j + 1]))
            f.material_index, f.smooth = slot, True


def room():
    out = []
    part = K.Part(f"{BODY}__room")
    hoop(part, .700, 1.030)
    hoop(part, -.352, .640, .036)
    # floor with its rails and a sill step under either door
    xs = np.linspace(G.BULKHEAD_X + .002, 1.24, 24)
    w = np.maximum(G.skin_z(xs, np.full_like(xs, FLOOR + .004)) - .018, .02)
    zs = np.linspace(-1, 1, 11)
    S.sheet(part, [np.column_stack((np.full(11, x), np.full(11, FLOOR), zs * k)) for x, k in zip(xs, w)], "soft:deck", face=(0, 1, 0))
    flat = S.Plane((0, FLOOR, 0), (0, 0, 1), (1, 0, 0))
    flat.n = np.array([0., 1., 0.])
    for s in (-1, 1):
        for dz in (-.170, .170):
            S.slab(part, flat, S.rounded(.030, .640, .003, 1), 0., .0095, "metal:alloy", .001, (s * G.SEAT_Z + dz, .115))
            S.quad(part, flat, (s * G.SEAT_Z + dz, .115), .007, .620, .0098, "soft:void")
    # bulkhead: lining, a dark lower half, a padded panel behind each head, an equipment cooling grille
    wall = G.bulkhead()
    out.append(S.from_mesh(f"{BODY}__bulkhead", wall, "soft:liner"))
    face = S.Plane((G.BULKHEAD_X, 0, 0), (0, 0, -1), (0, 1, 0))
    for s in (-1, 1):
        shape = fillet([(s * .055, 1.080), (s * .600, 1.080), (s * .580, 1.420), (s * .420, 1.690), (s * .055, 1.760)], [.03, .04, .12, .12, .03], 6)
        S.slab(part, face, shape if s > 0 else shape[::-1], -.001, .020, "soft:frame", .010)
        lower = fillet([(s * .055, .565), (s * .500, .565), (s * .600, .760), (s * .610, 1.055), (s * .055, 1.055)], [.03, .06, .06, .03, .03], 5)
        S.slab(part, face, lower if s > 0 else lower[::-1], -.001, .008, "hard:console", .003)
        for q in ((.085, .600), (.085, 1.020), (.570, 1.020), (.540, .770), (.460, .600)):
            S.screw(part, face, (s * q[0], q[1]), .008, .010)
        S.slab(part, face, S.rounded(.240, .150, .012, 3), .007, .013, "hard:bezel", .002, (s * .300, .860))
        for k in range(7):
            S.quad(part, face, (s * .300, .806 + .018 * k), .205, .0085, .0133, "hard:void")
    # fire extinguisher in its bracket at the foot of the middle strip
    at = np.array((G.BULKHEAD_X + .062, .585, 0.))
    S.revolve(part, [(0, 0), (.036, 0), (.042, .008), (.042, .215), (.036, .240), (.018, .256), (.013, .258), (.013, .270), (0, .270)], "hard:red", at, seg=22)
    S.revolve(part, [(.0435, .060), (.0435, .082)], "hard:steel", at, seg=22)
    S.revolve(part, [(.0435, .160), (.0435, .182)], "hard:steel", at, seg=22)
    S.quad(part, S.Plane(at + [.0425, .120, 0], (0, 0, -1), (0, 1, 0)), (0, 0), .040, .050, 0., "hard:mark")
    part.box(at + [.004, .282, 0], (.052, .022, .018), S.mat("hard:knob"), .003, seg=1)
    part.box(at + [.024, .304, 0], (.090, .008, .014), S.mat("hard:knob"), .002, seg=1)
    bracket = S.Plane((G.BULKHEAD_X, 0, 0), (0, 0, -1), (0, 1, 0))
    S.slab(part, bracket, S.rounded(.070, .200, .010, 3), -.001, .021, "hard:alloy", .002, (0, .705))
    # roof strip behind the glass: a lamp and an outlet for each seat
    for s in (-1, 1):
        x, z = -.505, s * .22
        y = float(G.skin_top(np.array([x]), np.array([z]))[0]) - .017
        n = np.array([.18, -1., -s * .30])
        n /= np.linalg.norm(n)
        S.revolve(part, [(.036, -.006), (.036, .005), (.032, .010), (.026, .010), (.022, .003)], "hard:bezel", (x, y, z), n, 22)
        S.revolve(part, [(.022, .003), (.018, .008), (.008, .010), (0, .010)], "hard:knob", (x, y, z), n, 18)
        x2, z2 = -.505, s * .125
        y2 = float(G.skin_top(np.array([x2]), np.array([z2]))[0]) - .017
        S.revolve(part, [(.022, -.006), (.022, .004), (.019, .007), (.015, .007), (.013, .003), (0, .003)], "hard:pale", (x2, y2, z2), n, 18)
    out.append(S.done(part, 40))
    return out


def _inside(x, y, side, depth):
    p, n = S.side_point(x, y, side, -depth)
    return p, -n


def door_trim(side):
    """The door's inner face: a padded waist with its pull, the release lever and a map pocket."""
    part = K.Part(f"{DOORS[side]}__trim")

    def panel(x, y, w, h, r, d0, d1, finish, bevel=.006, n=4):
        q = S.dense(S.rounded(w, h, r, n) + [x, y], .045)
        c = np.array([x, y])
        at = lambda k, d: _inside(*(c + (q - c) * k).T, side, d)[0]          # noqa: E731
        s = 1 - 2 * bevel / min(w, h)
        rows = [at(1, d0), at(1, d1 - bevel), at((1 + s) / 2, d1 - bevel * .25), at(s, d1), at(s * .6, d1), at(s * .2, d1)]
        S.sheet(part, rows, finish, cv=True, face=(0, 0, -side))
        S.cap(part, rows[-1], finish, (0, 0, -side))
    panel(.175, .950, .760, .112, .030, .014, .034, "soft:frame", .010)
    panel(.220, .760, .560, .185, .035, .014, .026, "soft:carpet", .004)
    # pocket lip
    u = np.linspace(-.02, .46, 9)
    p, n = _inside(u, np.full(9, .835), side, .026)
    S.tube(part, p + n * .006, .0065, "soft:grip", 8)
    # pull: a bar on two feet
    ends = [_inside([x], [.958], side, .034) for x in (.18, .40)]
    a, b, m = ends[0][0][0], ends[1][0][0], ends[0][1][0]
    S.tube(part, K.spline([tuple(a), tuple(a + m * .024 + [.006, 0, 0]), tuple(a + m * .034 + [.030, 0, 0]), tuple(b + m * .034 - [.030, 0, 0]),
                           tuple(b + m * .024 - [.006, 0, 0]), tuple(b)], 4), .0085, "soft:grip", 10)
    # release lever in its cup
    p, n = _inside([-.125], [.955], side, .034)
    plane = S.Plane(p[0], np.array([side, 0, 0]), (0, 1, 0))
    plane.n = np.array([0, 0, -side], float)
    plane.r = np.array([1., 0, 0])
    S.slab(part, plane, S.rounded(.100, .052, .020, 4), -.004, .0020, "metal:dark", .001)
    S.slab(part, plane, S.rounded(.072, .020, .009, 4), .001, .0110, "metal:alloy", .003, (.004, 0))
    return [S.done(part, 40)]


def build():
    out = dash() + console() + lever_box() + room() + seat()
    for side in (1, -1):
        out += door_trim(side)
    return out
