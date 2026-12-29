"""The X-57's cabin and flight deck for the flown model: lining, floor, seats, panel, consoles.

The cabin keeps the size the record gives it (seats, eyes and people about a third of life size): what the app looks for
stands where asset.json says it does, above all the three display rectangles, which stay open in the panel."""
import math

import numpy as np

from x57_shapes import Geo, inside, patch, unit

FLOOR, DEPTH = .80, .031
SCREENS = [(-.2986, 'pfd'), (-.1600, 'nav'), (-.0214, 'system')]
SCREEN_Y, WIDE, HIGH, GLASS_X = .8845, .1232, .1215, 2.8535         # the app draws at x 2.85195
FACE = 2.8555
SCALE = (1., .55)
PILOT = -.20


def pillow(geo, finish, centre, size, axes=None, e=(.45, .55), n=(16, 7)):
    """A cushion: a rounded block whose faces swell."""
    A = np.eye(3) if axes is None else np.asarray(axes, float)
    power = lambda v, k: np.sign(v) * np.abs(v) ** k
    u, v = np.linspace(0, 2 * math.pi, n[0], endpoint=False), np.linspace(-math.pi / 2, math.pi / 2, n[1])
    P = np.array([[(power(math.cos(b), e[0]) * power(math.cos(a), e[1]), power(math.sin(b), e[0]), power(math.cos(b), e[0]) * power(math.sin(a), e[1])) for a in u] for b in v])
    k = 2 / np.array(e)
    q = np.abs(P)
    N = np.stack([np.sign(P[..., 0]) * q[..., 0] ** 1.2, np.sign(P[..., 1]) * q[..., 1] ** 1.2, np.sign(P[..., 2]) * q[..., 2] ** 1.2], 2) * 2 / np.asarray(size)
    del k
    geo.grid(finish, np.asarray(centre) + (P * np.asarray(size) / 2) @ A, close_v=True, normals=unit(N) @ A)


def seat():
    geo = Geo()
    lean = math.radians(9)
    back = np.array([(math.cos(lean), math.sin(lean), 0), (-math.sin(lean), math.cos(lean), 0), (0, 0, 1)])     # x out of the backrest, y up along it
    tilt = math.radians(5)
    base = np.array([(math.cos(tilt), math.sin(tilt), 0), (-math.sin(tilt), math.cos(tilt), 0), (0, 0, 1)])
    # pan and back shell
    geo.box('trim', (.024, .104, 0), (.215, .026, .212), base, .008)
    root = np.array([-.092, .130, 0])
    pillow(geo, 'trim', root + back[1] * .126 - back[0] * .013, (.026, .272, .206), back, e=(.28, .28), n=(20, 7))
    geo.box('belt', root + back[1] * .085 - back[0] * .0265, (.004, .070, .140), back, .0015)            # pocket
    geo.box('alloy', root + back[1] * .121 - back[0] * .0270, (.005, .004, .142), back)
    # cushion: two bolsters and a pierced middle
    pillow(geo, 'leather_light', (.030, .134, 0), (.196, .042, .142), base)
    for s in (-1, 1):
        pillow(geo, 'leather', (.028, .137, s * .086), (.208, .054, .044), base, n=(12, 6))
        pillow(geo, 'leather', root + back[1] * .124 + back[0] * .013 + (0, 0, s * .083), (.050, .232, .044), back, n=(12, 6))
    pillow(geo, 'leather_light', root + back[1] * .078 + back[0] * .008, (.034, .112, .136), back)
    pillow(geo, 'leather_light', root + back[1] * .183 + back[0] * .008, (.034, .098, .136), back)
    pillow(geo, 'leather', (.128, .126, 0), (.034, .046, .190), base, n=(12, 6))
    pillow(geo, 'leather', root + back[1] * .268 + back[0] * .006, (.034, .052, .116), back, n=(18, 9))
    for s in (-1, 1):
        geo.tube('alloy', [root + back[1] * .222 - back[0] * .004 + (0, 0, s * .030), root + back[1] * .262 - back[0] * .004 + (0, 0, s * .030)], .0035, 6)
        # arm rest
        pillow(geo, 'leather', (.010, .222, s * .118), (.150, .017, .024), n=(10, 5))
        geo.tube('alloy', [(-.080, .218, s * .118), (-.098, .196, s * .112)], .005, 6)
        # legs on the rails, with a brace
        for x in (-.056, .098):
            geo.tube('alloy', [(x, .010, s * .068), (x + .004, .094, s * .068)], .0055, 8)
            geo.box('alloy', (x, .008, s * .068), (.036, .012, .018), None, .003)
        geo.tube('alloy', [(-.052, .022, s * .068), (.098, .086, s * .068)], .0036, 6)
        # harness: shoulder straps, lap strap
        p = root + back[1] * .236 + back[0] * .026 + (0, 0, s * .028)
        q = root + back[1] * .130 + back[0] * .0275 + (0, 0, s * .034)
        r = np.array([-.028, .163, s * .036])
        strap(geo, [p - back[0] * .030 + back[1] * .012, p, (p + q) / 2, q, r], .017, (1, .1, 0))
        strap(geo, [(-.066, .150, s * .096), (-.040, .164, s * .070), (-.020, .1645, s * .030), (-.016, .1645, s * .010)], .017, (0, 1, 0))
    geo.box('steel', (-.018, .1665, 0), (.022, .006, .026), base, .002)
    geo.box('red', (-.012, .1700, 0), (.007, .003, .012), base)
    return geo


def strap(geo, path, wide, out):
    """Webbing laid along a path, its flat facing `out`."""
    p = np.asarray(path, float)
    t = unit(np.gradient(p, axis=0))
    o = unit(np.asarray(out, float) - t * np.sum(t * np.asarray(out, float), 1, keepdims=True))
    side = np.cross(t, o)
    geo.grid('belt', [p + side * wide / 2, p + o * .0016, p - side * wide / 2], outward=out)


def lining(hull, o):
    """The starboard half of lining, floor and rear bulkhead; port is its mirror image."""
    geo = Geo()
    x0, x1 = 1.196, 3.135
    a0, a1 = float(hull.a_of(x0)), float(hull.a_of(x1))
    xs = np.linspace(x0, x1, 28)
    under = np.concatenate([hull.side([(x, FLOOR - .004) for x in xs]), [(a1 + .1, math.pi), (a0 - .1, math.pi)]])
    under[0, 0], under[27, 0] = a0 - .1, a1 + .1
    dado = np.concatenate([hull.side([(x, .888) for x in xs]), [(a1 + .1, math.pi), (a0 - .1, math.pi)]])
    dado[0, 0], dado[27, 0] = a0 - .1, a1 + .1
    holes = [o['windshield'], o['window'], hull.inset(o['door'], .010)]

    def label(q):
        out = np.where(inside(dado, q), 'trim', 'liner').astype(object)
        for h in [under, *holes]:
            out[inside(h, q)] = ''
        return out
    patch(geo, hull, np.linspace(a0, a1, 30), np.linspace(0, math.pi, 26), [under, dado, *holes], label, SCALE, depth=DEPTH, turn=True)
    # floor, rails
    half = lambda x, y=FLOOR: hull.half_width(np.atleast_1d(x), np.full(np.size(x), y)) - DEPTH
    fx = np.linspace(x0, 3.06, 14)
    geo.grid('carpet', [[(x, FLOOR, 0), (x, FLOOR, float(h))] for x, h in zip(fx, half(fx))], outward=(0, 1, 0))
    for z in (.140, .276):
        geo.box('alloy', (1.86, FLOOR + .002, z), (1.24, .005, .012))
    # rear bulkhead with its padded panel
    b = np.linspace(0, math.pi, 60)
    ring = hull(np.column_stack([np.full(60, a0), b]), DEPTH)[0]
    ring = ring[ring[:, 1] > FLOOR]
    ring = np.vstack([ring, (x0, FLOOR, ring[-1, 2]), (x0, FLOOR, 0)])
    ring[:, 0] = x0 + .004
    geo.fan('trim', ring, (1, 0, 0), centre=(x0 + .004, 1.0, .1))
    q = np.array([(.0, .86), (.30, .86), (.36, .92), (.36, 1.10), (.27, 1.225), (.0, 1.265)])
    rows = [[(x, y, z) for z, y in q * (k, 1) + (0, 0)] for x, k in ((x0 + .004, 1.), (x0 + .014, .985))]
    geo.grid('liner', rows, outward=('from', (x0, 1.05, 0)))
    geo.fan('liner', rows[1], (1, 0, 0))
    # reading lamps, grab rail over the door, sill plate
    for x in (1.46, 2.0):
        q = hull(hull.plan([(x, .16)]), DEPTH)
        geo.revolve('alloy', [(.017, -.002), (.015, .004), (.011, .0045)], q[0][0], -q[1][0], 14)
        geo.revolve('clear', [(.011, .0045), (.007, .007), (0, .008)], q[0][0], -q[1][0], 12)
    y = 1.228
    z = float(half(1.6, y)[0])
    geo.tube('trim', [(1.40, y, z + .004), (1.42, y, z - .020), (1.60, y, z - .024), (1.78, y, z - .020), (1.80, y, z + .004)], .0055, 8)
    return geo


def deck(hull):
    """Panel, glare shield, consoles, controls: port and starboard differ, so this one is drawn whole."""
    geo = Geo()
    wall = lambda x, y: float(hull.half_width(np.atleast_1d(x), np.atleast_1d(float(y)))[0]) - DEPTH - .002
    top, low = .960, .812
    edge = [-wall(FACE, .95), *[v for z, _ in SCREENS for v in (z - WIDE / 2, z + WIDE / 2)], wall(FACE, .95)]
    y0, y1 = SCREEN_Y - HIGH / 2, SCREEN_Y + HIGH / 2
    quad = lambda z0, z1, a, b, x=FACE, tone='dark': geo.grid(tone, [[(x, a, z0), (x, b, z0)], [(x, a, z1), (x, b, z1)]], outward=(-1, 0, 0))
    left, right = -wall(FACE, .90), wall(FACE, .90)
    quad(left, right, y1, top), quad(left, right, low, y0)
    for a, b in zip([left] + edge[2:-1:2], edge[1:-1:2] + [right]):
        quad(a, b, y0, y1)
    for z, _ in SCREENS:                                      # bezels: a rounded frame proud of the panel, keys below and beside
        c = (z, SCREEN_Y)
        loops = [np.array([(z + sx * (WIDE / 2 + g), SCREEN_Y + sy * (HIGH / 2 + g)) for sx, sy in ((-1, -1), (1, -1), (1, 1), (-1, 1))]) for g in (.0068, .0060, .0010, .0004)]
        xs = (FACE, 2.8478, 2.8478, GLASS_X)
        rows = [[(x, y, zz) for zz, y in loop] for loop, x in zip(loops, xs)]
        for k, (a, b) in enumerate(zip(rows, rows[1:])):
            for i in range(4):
                j = (i + 1) % 4
                m = (np.array(a[i]) + a[j]) / 2 - (FACE, c[1], c[0])
                geo.grid('trim' if k != 1 else 'dark', [[a[i], a[j]], [b[i], b[j]]], outward=(-1, 0, 0) if k == 1 else m * (0, 1, 1) * (1 if k == 0 else -1))
        geo.fan('screen', [(GLASS_X, y, zz) for zz, y in loops[-1]], (-1, 0, 0))
        for i in range(7):
            geo.box('trim', (FACE - .002, y1 + .0112, z + (i - 3) * .0150), (.004, .0050, .0095))
    # to the right: stand-by instrument, switches, breakers
    geo.box('trim', (FACE - .002, .915, .083), (.005, .058, .058), None, .002)
    geo.box('screen', (FACE - .0042, .915, .083), (.0012, .046, .046))
    for i in range(3):
        c = (FACE, .842, .066 + i * .022)
        geo.revolve('trim', [(.0082, 0), (.0072, .007), (0, .0075)], c, (-1, 0, 0), 12)
        geo.box('marking', (FACE - .0078, .8455, .066 + i * .022), (.0008, .006, .0012))
    limit = right - .025
    for r, y in enumerate((.930, .902)):
        for i in range(9):
            z = .135 + i * .0265
            if z > limit:
                continue
            geo.revolve('alloy', [(.0040, 0), (.0040, .002), (0, .002)], (FACE, y, z), (-1, 0, 0), 8)
            d = unit(np.array([-1, .55 if (i + r) % 3 else -.55, 0]))
            geo.tube('steel', [np.array([FACE, y, z]), np.array([FACE, y, z]) + d * .013], [.0014, .0022], 6)
            geo.box('marking', (FACE - .0004, y + .0095, z), (.0008, .0018, .010))
    for r in range(2):
        for i in range(12):
            z = .135 + i * .0195
            if z < limit:
                geo.revolve('trim' if (i + r) % 5 else 'amber', [(.0045, 0), (.0040, .0045), (0, .0045)], (FACE, .868 - r * .020, z), (-1, 0, 0), 7)
    # glare shield: from its rolled edge forward to the foot of the windshield
    crown = lambda x: float(hull.crown(np.array([x]))[0])
    xs = [2.812, 2.86, 2.92, 2.98, 3.04, 3.09, 3.135]
    rows, under = [], []
    for x in xs:
        y = min(.9655, crown(x) - .040)
        h = wall(x, y) if y < crown(x) - .036 else .05
        z = np.linspace(-1, 1, 13)
        rows.append([(x, y + .004 * (1 - v * v), v * h) for v in z])
        under.append([(x, y - .008, v * h) for v in z])
    geo.grid('matte', rows, outward=(0, 1, 0))
    geo.grid('matte', under[:2], outward=(0, -1, 0))
    lipline = (np.array(rows[0]) + np.array(under[0])) / 2
    geo.tube('matte', lipline, .0068, 10)
    # footwell: front bulkhead, pedals
    x = 3.058
    h0, h1 = wall(x, FLOOR + .01), wall(x, .93)
    geo.grid('trim', [[(x, FLOOR, -h0), (x, .94, -h1)], [(x, FLOOR, h0), (x, .94, h1)]], outward=(-1, 0, 0))
    for z in (PILOT - .052, PILOT + .052):
        n = unit(np.array([-1., .45, 0]))
        geo.box('alloy', (3.000, .838, z), (.052, .040, .006), np.array([np.cross((0, 0, 1), n), (0, 0, 1), n]), .0015)
        geo.tube('trim', [(3.004, .836, z), (3.030, .806, z)], .004, 6)
    # centre console with the lever that sets the tip motors' tilt, power lever, trim wheel, keys
    z = -.006
    side = [(2.440, FLOOR), (2.440, .858), (2.455, .866), (2.735, .8725), (2.752, .866), (2.832, .814), (2.832, FLOOR)]     # falls away below the ray from the pilot's eye to the third display
    block(geo, 'trim', side, z, .076)
    slope = unit(np.array([.245, .006, 0]))
    up = np.cross((0, 0, 1), slope)
    axes = np.array([slope, up, (0, 0, 1)])
    on = lambda x, lift=0.: np.array([x, .866 + (x - 2.455) * .0245 + lift, z])
    geo.box('dark', on(2.575, .0012), (.215, .003, .066), axes, .001)
    for dz, x, tone in ((-.016, 2.640, 'marking'), (.014, 2.600, 'amber')):
        geo.box('shade', on(2.615, .0030) + (0, 0, dz), (.090, .001, .005), axes)
        a = on(x, .002) + (0, 0, dz)
        b = a + (.012, .046, 0)
        geo.tube('steel', [a, b], .0025, 6)
        pillow(geo, tone, b + (.001, .006, 0), (.022, .016, .018), n=(12, 6))
    geo.revolve('dark', [(0, -.005), (.019, -.005), (.021, -.003), (.021, .003), (.019, .005), (0, .005)], on(2.520, -.004) + (0, 0, .020), (0, 0, 1), 20)
    for i in range(3):
        for j in range(2):
            geo.box('leather_light', on(2.492 + i * .014, .0042) + (0, 0, -.020 + j * .014), (.009, .004, .009), axes)
    # port side console with the stick
    x0, x1 = 2.34, 2.80
    zin = -.366
    n = 9
    xs = np.linspace(x0, x1, n)
    topy = .902
    outer = [-(wall(x, topy)) for x in xs]
    geo.grid('trim', [[(x, topy, zin), (x, topy, z)] for x, z in zip(xs, outer)], outward=(0, 1, 0))
    geo.grid('trim', [[(x, topy, zin), (x, FLOOR, zin)] for x in xs], outward=(0, 0, 1))
    for x, z, s in ((x0, outer[0], -1), (x1, outer[-1], 1)):
        geo.fan('trim', [(x, topy, zin), (x, topy, z), (x, FLOOR, z), (x, FLOOR, zin)], (s, 0, 0))
    pillow(geo, 'leather', (2.430, topy + .010, -.420), (.150, .024, .056))
    c = np.array([2.585, topy, -.420])
    geo.revolve('dark', [(.030, 0), (.028, .006), (.019, .010), (.014, .018), (.010, .026)], c, (0, 1, 0), 18)
    grip = [c + (0, .022, 0), c + (.002, .040, 0), c + (.005, .062, .001), c + (.012, .084, .003), c + (.016, .092, .004)]
    geo.tube('matte', grip, [.0085, .0115, .0105, .0125, .0080], 12)
    geo.revolve('red', [(.0032, 0), (.0028, .002), (0, .002)], c + (.010, .0905, .001), unit(np.array([-.6, .8, 0])), 8)
    for i in range(4):
        geo.box('leather_light', (2.665 + i * .018, topy + .002, -.420), (.011, .005, .011))
    # on the other side of the cabin floor: stowage locker, fire bottle
    geo.box('trim', (2.610, FLOOR + .044, .255), (.300, .088, .290), None, .008)
    geo.box('leather_light', (2.610, FLOOR + .0905, .255), (.286, .007, .276), None, .003)
    geo.box('alloy', (2.4585, FLOOR + .066, .255), (.004, .012, .040), None, .001)
    geo.revolve('red', [(0, -.056), (.012, -.056), (.0165, -.050), (.0165, .040), (.010, .050), (.006, .054), (0, .054)], (2.415, FLOOR + .058, .125), (0, 1, 0), 16)
    geo.box('dark', (2.415, FLOOR + .118, .125), (.026, .010, .010), None, .002)
    return geo


def block(geo, finish, side, z, wide):
    """A prism: outline in x, y (walked with the solid on one side), `wide` across at z."""
    from x57_parts import plate
    plate(geo, finish, side, z, wide)


def build(hull, o):
    return {'cabin__lining': lining(hull, o), 'cabin__deck_centre': deck(hull), 'seat__seat': seat()}
