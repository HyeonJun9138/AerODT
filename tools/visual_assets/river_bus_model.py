"""The river bus and its pier as triangles: everything here is made up of a few lofts, boxes and thin lines.

A ship's frame: x ahead, y to port, z up from the water line. A pier's frame: x along the bank, y towards the river.
A corner is (x, y, z, along) in metres with a normal, a colour and a material (MATERIAL, the shader's own list).
`detail` 2 is what is seen from the quay, 1 from a few hundred metres, 0 from beyond.
"""
import math

import numpy as np

MATERIAL = dict(matte=0, hull=1, glass=2, deck=3, metal=4, solar=5, lamp=6, line=7, beacon=8, coach=9, wood=10, ring=11)
WHITE, PALE, STRAKE, DARK, GREY = (243, 245, 246), (222, 227, 229), (52, 60, 68), (40, 45, 50), (150, 156, 160)
BLUE, SEA = (24, 92, 158), (96, 176, 216)
RED, GREEN, WARM, LIGHT = (255, 46, 34), (40, 235, 120), (255, 214, 160), (255, 247, 230)


class Mesh:
    def __init__(self):
        self.corners, self.normals, self.looks, self.faces = [], [], [], []

    def face(self, points, colour, material='matte', normals=None, along=None):
        """A flat or softly bent polygon, its corners in turn; `along` is what the shader measures windows and planks by."""
        p = np.asarray(points, float)
        if normals is None:
            n = np.zeros(3)
            for a, b in zip(p, np.roll(p, -1, 0)):
                n += np.cross(a, b)
            size = np.linalg.norm(n)
            if size < 1e-9:
                return
            normals = [n / size] * len(p)
        first = len(self.corners)
        for i, q in enumerate(p):
            self.corners.append((*q, along[i] if along is not None else 0.))
            self.normals.append(normals[i])
            self.looks.append((*colour, MATERIAL[material]))
        self.faces += [(first, first + i, first + i + 1) for i in range(1, len(p) - 1)]

    def box(self, x, y, z, colour, material='matte', bottom=False, along='x'):
        (x0, x1), (y0, y1), (z0, z1) = x, y, z
        c = [[(x1, y0), (x1, y1)], [(x1, y1), (x0, y1)], [(x0, y1), (x0, y0)], [(x0, y0), (x1, y0)]]
        for a, b in c:
            run = (a[1], b[1]) if a[0] == b[0] else (a[0], b[0])
            self.face([(*a, z0), (*b, z0), (*b, z1), (*a, z1)], colour, material, along=(run[0], run[1], run[1], run[0]))
        top = [(x0, y0, z1), (x1, y0, z1), (x1, y1, z1), (x0, y1, z1)]
        self.face(top, colour, material, along=[p[0 if along == 'x' else 1] for p in top])
        if bottom:
            self.face([(x0, y1, z0), (x1, y1, z0), (x1, y0, z0), (x0, y0, z0)], colour, material)

    def tube(self, a, b, radius, colour, material='metal', sides=8, caps=True):
        a, b = np.array(a, float), np.array(b, float)
        axis = (b - a) / np.linalg.norm(b - a)
        side = np.cross(axis, (0, 0, 1) if abs(axis[2]) < .9 else (1, 0, 0))
        side /= np.linalg.norm(side)
        other = np.cross(axis, side)
        ring = [math.cos(t) * side + math.sin(t) * other for t in np.linspace(0, 2 * math.pi, sides + 1)]
        for n0, n1 in zip(ring, ring[1:]):
            self.face([a + n0 * radius, a + n1 * radius, b + n1 * radius, b + n0 * radius], colour, material, [n0, n1, n1, n0])
        if caps:
            self.face([b + n * radius for n in ring[:-1]], colour, material, [axis] * sides)
            self.face([a + n * radius for n in ring[-2::-1]], colour, material, [-axis] * sides)

    def line(self, *points, width=.045, colour=PALE):
        """Rails, stays and posts: a ribbon that turns to the eye and never gets thinner than the eye can hold."""
        for a, b in zip(points, points[1:]):
            a, b = np.array(a, float), np.array(b, float)
            way = (b - a) / max(1e-6, np.linalg.norm(b - a))
            first = len(self.corners)
            for p, side in ((a, -1), (a, 1), (b, 1), (b, -1)):
                self.corners.append((*p, side * width / 2))
                self.normals.append(way)
                self.looks.append((*colour, MATERIAL['line']))
            self.faces += [(first, first + 1, first + 2), (first, first + 2, first + 3)]

    def beacon(self, at, colour, radius=.11, facing=(0, 0, 0)):
        """A light seen as a point; `facing` other than zero hides it from behind."""
        first = len(self.corners)
        for k in range(4):
            self.corners.append((*at, radius + k * 10))
            self.normals.append(facing)
            self.looks.append((*colour, MATERIAL['beacon']))
        self.faces += [(first, first + 1, first + 2), (first, first + 2, first + 3)]

    def rail(self, points, height=1.1, bars=3, gap=1.6, colour=PALE):
        p = np.asarray(points, float)
        for k in range(1, bars + 1):
            self.line(*[(*q[:2], q[2] + height * k / bars) for q in p], width=.05 if k == bars else .028, colour=colour)
        for a, b in zip(p, p[1:]):
            n = max(1, round(np.linalg.norm(b - a) / gap))
            for i in range(n):
                q = a + (b - a) * i / n
                self.line(q, (*q[:2], q[2] + height), width=.045, colour=colour)
        self.line(p[-1], (*p[-1][:2], p[-1][2] + height), width=.045, colour=colour)

    def words(self, triangles, place, ahead, up, height, colour, lift=.02):
        """Lettering cut from its outlines (text height 1, starting at 0): `place` is its lower left corner."""
        ahead, up = np.array(ahead, float), np.array(up, float)
        n = np.cross(ahead, up)
        for t in triangles:
            q = [np.array(place) + ahead * x * height + up * y * height + n * lift for x, y in t]
            self.face(q, colour, 'matte', [n] * 3)

    def arrays(self):
        return (np.array(self.corners, float), np.array(self.normals, float), np.array(self.looks, int), np.array(self.faces, int))


def lettering(text, font='C:/Windows/Fonts/NotoSansKR-VF.ttf'):
    """Triangles of a text one unit high, from the outlines of Noto Sans KR (SIL Open Font License 1.1) at its bold weight."""
    import os
    import tempfile
    import shapely
    from fontTools import subset
    from fontTools.ttLib import TTFont
    from fontTools.varLib import instancer
    from matplotlib.font_manager import FontProperties
    from matplotlib.textpath import TextPath
    from shapely.geometry import Polygon
    face = TTFont(font)
    cut = subset.Subsetter()
    cut.populate(text=text)
    cut.subset(face)
    face = instancer.instantiateVariableFont(face, {'wght': 800})
    with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as folder:
        file = os.path.join(folder, 'bold.ttf')
        face.save(file)
        path = TextPath((0, 0), text, size=100, prop=FontProperties(fname=file))
    shape = None
    for ring in path.to_polygons():
        if len(ring) > 3:
            p = Polygon(ring).buffer(0).simplify(.9)
            shape = p if shape is None else shape.symmetric_difference(p)
    x0, y0, x1, y1 = shape.bounds
    found = []
    for part in getattr(shape, 'geoms', [shape]):
        for t in shapely.constrained_delaunay_triangles(part).geoms:
            q = np.array(t.exterior.coords)[:3]
            if np.cross(q[1] - q[0], q[2] - q[0]) < 0:
                q = q[::-1]
            found.append((q - (x0, y0)) / (y1 - y0))
    return found, (x1 - x0) / (y1 - y0)


def outline(rear, front, half, corner, sides):
    """Half of a rounded plan, from the middle of the stern round the starboard side to the bow's middle and back to port."""
    arc = [(front - corner + corner * math.sin(t), half - corner * .82 + corner * .82 * math.cos(t)) for t in np.linspace(0, math.pi / 2, sides + 1)]
    port = [(rear, half)] + arc
    return [(x, -y) for x, y in port] + [(x, y) for x, y in port[::-1]]


def loft(mesh, bands, soft=.8):
    """Walls between plans at rising heights. A band: (lower plan, z, upper plan, z, colour, material)."""
    for low, z0, high, z1, colour, material in bands:
        a, b = np.array([(*p, z0) for p in low]), np.array([(*p, z1) for p in high])
        n = len(a)
        run = np.r_[0, np.cumsum(np.hypot(*np.diff(a[:, :2], axis=0).T))]
        flat = []
        for i in range(n - 1):
            v = np.cross(a[i + 1] - a[i], (b[i] + b[i + 1] - a[i] - a[i + 1]) / 2)
            flat.append(v / max(1e-9, np.linalg.norm(v)))
        for i in range(n - 1):
            ends = []
            for j, k in ((i - 1, i), (i, i + 1)):
                other = flat[j] if 0 <= j < n - 1 else flat[i]
                nxt = flat[k] if 0 <= k < n - 1 else flat[i]
                v = other + nxt
                ends.append(v / np.linalg.norm(v) if other @ nxt > soft else flat[i])
            mesh.face([a[i], a[i + 1], b[i + 1], b[i]], colour, material, [ends[0], ends[1], ends[1], ends[0]],
                      (run[i], run[i + 1], run[i + 1], run[i]))
        mesh.face([a[-1], a[0], b[0], b[-1]], colour, material, along=(0, a[-1][1] - a[0][1], a[-1][1] - a[0][1], 0))


def lid(mesh, plan, z, colour, material='matte', down=False):
    p = [(*q, z) for q in plan]
    mesh.face(p[::-1] if down else p, colour, material, along=[q[1] for q in (p[::-1] if down else p)])


def hulls(mesh, detail):
    stations = {2: 26, 1: 11, 0: 5}[detail]
    x = np.r_[np.linspace(-17.1, 4, max(2, stations // 3)), np.linspace(4, 17.3, stations - stations // 3 + 1)[1:]]
    levels = [(-1.3, .10), (-.75, .74), (.05, .95), (1.36, 1.)] if detail else [(-.8, .8), (1.36, 1.)]
    for side in (-1, 1):
        rows = []
        for s in x:
            f = np.clip((s - 4) / 13.3, 0, 1)
            half = 1.32 * (1 - f ** 2.1) + .05
            row = []
            for z, share in levels:
                rake = 1.9 * f ** 3 * (z - 1.36) / 2.66
                row.append((s + rake, share * half, z + (.16 * f if z > 1 else 0) + (.62 * f ** 2 if z < -1 else 0)))
            rows.append(row)
        for hand in (-1, 1):
            grid = np.array([[(px, side * 3.38 + hand * w, z) for px, w, z in row] for row in rows])
            du, dv = np.gradient(grid, axis=0), np.gradient(grid, axis=1)
            normal = np.cross(du, dv) * -hand
            normal /= np.linalg.norm(normal, axis=2, keepdims=True)
            for i in range(len(x) - 1):
                for j in range(len(levels) - 1):
                    q = [(i, j), (i + 1, j), (i + 1, j + 1), (i, j + 1)]
                    if hand > 0:
                        q = q[::-1]
                    mesh.face([grid[k] for k in q], WHITE, 'hull', [normal[k] for k in q])
        back = [(-17.1, side * 3.38 + w, z) for w, z in ((-1.3, 1.36), (-1.25, .05), (-.9, -.75), (.9, -.75), (1.25, .05), (1.3, 1.36))]
        mesh.face(back[::-1], WHITE, 'hull')


def ship(detail, name):
    m = Mesh()
    hulls(m, detail)
    arc = {2: 7, 1: 4, 0: 2}[detail]
    deck = [(-17.3, -4.75), (12.2, -4.75), (15.6, -4.6), (17.25, -3.9), (17.35, -2.9), (15.9, -1.5), (15.6, 0)]
    deck += [(x, -y) for x, y in deck[-2::-1]]
    low = [(x, y * .985) for x, y in deck]
    loft(m, [(low, 1.18, deck, 1.36, STRAKE, 'matte'), (deck, 1.36, deck, 1.55, WHITE, 'matte')])
    lid(m, deck, 1.55, (166, 172, 172), 'deck')
    if detail:
        lid(m, [(-17.1, -2.1), (14.9, -2.1), (14.9, 2.1), (-17.1, 2.1)], .82, PALE, 'matte', down=True)
        m.face([(15.6, -2.2, 1.2), (15.6, 2.2, 1.2), (14.9, 2.2, .82), (14.9, -2.2, .82)][::-1], WHITE)
        m.face([(-17.1, 2.2, .82), (-17.1, -2.2, .82), (-17.3, -2.2, 1.2), (-17.3, 2.2, 1.2)][::-1], PALE)
    # The cabin: a sill, one band of glass round three sides of it, the roof's edge.
    half = 4.28
    plan = lambda front, inset=0.: outline(-11.6 + inset, front, half - inset, 2.7, arc)
    loft(m, [(plan(13.3), 1.55, plan(12.95, .02), 2.12, WHITE, 'hull'), (plan(12.93, .05), 2.12, plan(11.35, .10), 3.86, DARK, 'glass'),
             (plan(11.37, .06), 3.86, plan(10.95, .10), 4.32, WHITE, 'matte')])
    roof = outline(-14.9, 11.25, half + .12, 2.7, arc)
    loft(m, [(roof, 4.30, roof, 4.47, WHITE, 'matte')])
    lid(m, roof, 4.47, (232, 235, 236), 'deck')
    lid(m, roof, 4.30, (214, 218, 220), 'lamp', down=True)
    # The wheelhouse, raised at the front.
    house = lambda front, inset: outline(4.7 + inset, front, 2.35 - inset, 1.2, max(2, arc - 2))
    loft(m, [(house(9.9, 0), 4.47, house(9.55, .03), 5.02, WHITE, 'matte'), (house(9.53, .06), 5.02, house(8.75, .16), 5.98, DARK, 'glass')])
    top = outline(4.4, 9.15, 2.4, 1.2, max(2, arc - 2))
    loft(m, [(top, 5.96, top, 6.10, WHITE, 'matte')])
    lid(m, top, 6.10, (232, 235, 236))
    # Solar panels on the roof, and what keeps the cabin cool.
    if detail:
        for row in range(6 if detail > 1 else 1):
            x0, x1 = (-10.6 + row * 2.35, -8.42 + row * 2.35) if detail > 1 else (-10.6, 3.3)
            for y0, y1 in ((-3.3, -.35), (.35, 3.3)):
                m.box((x0, x1), (y0, y1), (4.62, 4.68), (34, 48, 78), 'solar')
        for y in (-1.35, 1.35):
            m.box((-13.9, -11.7), (y - 1., y + 1.), (4.47, 5.12), (206, 211, 213), 'metal')
    else:
        m.face([(-10.6, -3.3, 4.6), (3.3, -3.3, 4.6), (3.3, 3.3, 4.6), (-10.6, 3.3, 4.6)], (44, 58, 86), 'solar')
        m.box((-14.2, -11.7), (-2.3, 2.3), (4.47, 5.05), (206, 211, 213), 'metal')
    # Doors amidships.
    if detail:
        for side in (-1, 1):
            for x in (-1.55, 5.2):
                y = side * (half + .015)
                p = [(x - .95, y, 1.6), (x + .95, y, 1.6), (x + .95, y - side * .05, 3.98), (x - .95, y - side * .05, 3.98)]
                m.face(p if side < 0 else p[::-1], BLUE)
                for a, b in ((-.84, -.04), (.04, .84)):
                    p = [(x + a, y + side * .02, 1.75), (x + b, y + side * .02, 1.75), (x + b, y - side * .03, 3.84), (x + a, y - side * .03, 3.84)]
                    m.face(p if side < 0 else p[::-1], DARK, 'glass', along=(.9, 1.5, 1.5, .9))
    # A short mast with the lights: the ship has to pass under Jamsu bridge, seven metres over the water.
    if detail:
        m.tube((5.6, 0, 6.1), (5.35, 0, 6.85), .07 if detail > 1 else .1, WHITE, sides=6 if detail > 1 else 3, caps=False)
        m.box((5.3, 5.55), (-1.1, 1.1), (6.38, 6.46), WHITE)
    white = dict(radius=.10)
    m.beacon((5.45, 0, 6.85), LIGHT, facing=(1, 0, .02), **white)
    m.beacon((5.5, -2.45, 5.7), GREEN, facing=(.55, -.85, 0), **white)
    m.beacon((5.5, 2.45, 5.7), RED, facing=(.55, .85, 0), **white)
    m.beacon((-14.95, 0, 4.4), LIGHT, facing=(-1, 0, .02), **white)
    if detail == 2:
        fitted(m, name)
    elif detail == 1:
        # What railings amount to from further off.
        for side in (-1, 1):
            m.line((-17.1, side * 4.6, 2.65), (-11.8, side * 4.6, 2.65), width=.06)
            m.line((12.6, side * 4.5, 2.65), (16.9, side * 3.7, 2.65), width=.06)
        for side in (-1, 1):
            m.tube((-12.2, side * 4.0, 4.75), (-10.9, side * 4.0, 4.75), .27, WHITE, 'matte', 6)
    return m


def fitted(m, name):
    """All that only shows from close by: rails, posts, rafts, rings, benches, bicycle racks, people's things, the name."""
    for side in (-1, 1):
        s = side
        m.rail([(-11.8, s * 4.62, 1.55), (-17.15, s * 4.62, 1.55)])
        m.rail([(13.2, s * 4.6, 1.55), (15.5, s * 4.48, 1.55), (17.05, s * 3.85, 1.55), (17.15, s * 2.95, 1.55), (15.75, s * 1.4, 1.55), (15.45, 0, 1.55)])
        m.rail([(-14.6, s * 4.2, 4.47), (3.9, s * 4.2, 4.47)], height=.62, bars=2, gap=2.3)
        for x in (-14.4, -12.9):
            m.tube((x, s * 4.05, 1.55), (x, s * 4.05, 4.3), .06, WHITE, sides=6, caps=False)
        for x in (-12.3, -9.6):
            m.tube((x, s * 3.85, 4.86), (x + 1.35, s * 3.85, 4.86), .29, WHITE, 'matte', 12)
            for d in (.35, 1.):
                m.tube((x + d - .03, s * 3.85, 4.86), (x + d + .03, s * 3.85, 4.86), .305, GREY, 'matte', 12, caps=False)
        for x, z in ((-13.7, 2.25), (-16., 2.25), (14.4, 2.2)):
            ringed(m, (x, s * (4.66 if x < 0 else 4.6), z), s)
        for x in (-16.9, -11.9, 13.4):
            m.tube((x, s * 4.35, 1.55), (x, s * 4.35, 1.95), .10, DARK, sides=8)
        # Fenders and the seam under the sill.
        for x in (-14., -7., 0., 7., 12.):
            m.tube((x, s * 4.83, .55), (x, s * 4.83, 1.3), .13, (30, 33, 36), 'matte', 8)
        m.line((-11.5, s * 4.30, 2.12), (10.2, s * 4.30, 2.12), width=.05, colour=SEA)
        for x in (-10., -6., -2., 2., 6., 10.):
            m.box((x - .5, x + .5), sorted((s * 4.05, s * 4.2)), (4.24, 4.29), LIGHT, 'lamp', bottom=True)
        letters, wide = name
        h = .76
        ahead = (1, 0, 0) if s < 0 else (-1, 0, 0)
        start = -3.5 + (-.5 if s < 0 else .5) * wide * h
        m.words(letters, (start, s * 4.715, .37), ahead, (0, 0, 1), h, BLUE)
        h = .30
        start = 8.2 - wide * h if s < 0 else 8.2
        m.words(letters, (start, s * 4.24, 3.94), ahead, (0, 0, 1), h, BLUE)
    m.rail([(-17.15, 4.62, 1.55), (-17.15, -4.62, 1.55)])
    # Stern deck: benches, bicycle racks; bow: a hatch, a bench, the anchor's winch.
    for y in (-2.9, 2.9):
        m.box((-14.7, -12.4), (y - .22, y + .22), (1.93, 2.), (160, 118, 76), 'wood')
        for x in (-14.4, -12.7):
            m.box((x - .05, x + .05), (y - .2, y + .2), (1.55, 1.93), GREY, 'metal')
    for y in np.linspace(-1.2, 1.2, 6):
        m.line((-16.6, y, 1.55), (-16.6, y, 2.35), (-15.9, y, 2.35), (-15.9, y, 1.55), width=.04, colour=(188, 194, 197))
    m.box((13.3, 14.3), (-.55, .55), (1.55, 1.72), WHITE)
    m.tube((14.9, -.35, 1.75), (14.9, .35, 1.75), .17, GREY, sides=10)
    for y in (-3.1, 3.1):
        m.box((12.9, 13.9), (y - .3, y + .3), (1.93, 2.), (160, 118, 76), 'wood')
    # The wall behind the cabin with its door.
    m.face([(-11.63, .75, 1.6), (-11.63, -.75, 1.6), (-11.63, -.75, 3.7), (-11.63, .75, 3.7)][::-1], DARK, 'glass', along=(.9, 2.1, 2.1, .9))
    # Radar, aerials, horn, search light on the wheelhouse.
    m.tube((7.6, 0, 6.1), (7.6, 0, 6.5), .07, WHITE, sides=6)
    m.box((7.5, 7.7), (-.8, .8), (6.5, 6.62), WHITE, bottom=True)
    m.tube((6.6, 1.3, 6.1), (6.6, 1.3, 6.35), .22, WHITE, 'matte', 10)
    m.tube((6.6, 1.3, 6.35), (6.6, 1.3, 6.5), .15, WHITE, 'matte', 10)
    m.tube((8.6, -1.2, 6.22), (8.9, -1.2, 6.22), .12, GREY, sides=8)
    for y in (-1.7, 1.8):
        m.line((5.2, y, 6.1), (4.1, y, 6.8), width=.03, colour=PALE)
    m.tube((2.6, -1.9, 4.47), (2.6, -1.9, 4.9), .2, (206, 211, 213), sides=10)
    m.tube((2.6, 1.9, 4.47), (2.6, 1.9, 4.9), .2, (206, 211, 213), sides=10)


def ringed(m, at, side, radius=.36):
    """A life ring on a rail: eight flat pieces, orange with four white bands."""
    x, y, z = at
    for k in range(12):
        a, b = k / 12 * 2 * math.pi, (k + 1) / 12 * 2 * math.pi
        p = [(x + math.cos(t) * r, y + side * .05, z + math.sin(t) * r) for t, r in ((a, radius), (b, radius), (b, radius * .6), (a, radius * .6))]
        c = (244, 244, 240) if k % 3 == 0 else (226, 92, 30)
        m.face(p[::-1] if side > 0 else p, c)
        m.face(p if side > 0 else p[::-1], c)


def pier(kind, detail, name):
    """A floating pier: pontoon, two storeys of glass under a terrace, the stair houses on it, piles and lamps."""
    m = Mesh()
    large = kind == 'large'
    long_, wide = (40.6, 15.) if large else (31., 9.6)
    left, right, bank, river = -long_ / 2, long_ / 2, -wide / 2, wide / 2
    edge = 3. if large else 2.4
    x0, x1, y0, y1 = left - 3., right + 3. if large else right + 5.5, bank - 1.6, river + edge
    m.box((x0, x1), (y0, y1), (-1.2, .86), (150, 152, 150), 'matte')
    m.box((x0 - .06, x1 + .06), (y0 - .06, y1 + .06), (.60, .86), STRAKE, 'matte')
    lid(m, [(x0, y0), (x1, y0), (x1, y1), (x0, y1)], .90, (176, 172, 162), 'wood')
    floors = [(.90, 4.35), (4.85, 7.95)]
    slab, terrace = 7.95, 8.45
    for k, (z0, z1) in enumerate(floors):
        inset = .5 if k == 0 else 0.
        plan = [(right - inset, bank + inset), (right - inset, river - inset - (1.9 if k else 0)), (left + inset, river - inset - (1.9 if k else 0)), (left + inset, bank + inset)]
        for a, b in zip(plan, plan[1:] + plan[:1]):
            run = math.dist(a, b)
            m.face([(*a, z0), (*b, z0), (*b, z1), (*a, z1)], DARK, 'coach', along=(0, run, run, 0))
        m.box((left - .25, right + .25), (bank - .25, river + .25), (z1, z1 + .5), WHITE, 'matte', bottom=True)
    lid(m, [(left, bank), (right, bank), (right, river), (left, river)], terrace + .02, (186, 196, 186), 'deck')
    # The parapet round the terrace.
    for (ax, bx), (ay, by) in (((left - .25, right + .25), (river + .05, river + .25)), ((left - .25, right + .25), (bank - .25, bank - .05)),
                               ((left - .25, left - .05), (bank, river)), ((right + .05, right + .25), (bank, river))):
        m.box((ax, bx), (ay, by), (terrace, terrace + (.95 if large else .8)), WHITE)
    big = (10.2, 7.6) if large else (6.4, 5.)
    m.box((right - big[0], right - .1), (bank, bank + big[1]), (terrace, terrace + 2.9), WHITE)
    m.box((right - big[0] - .2, right + .1), (bank - .1, bank + big[1] + .2), (terrace + 2.9, terrace + 3.1), PALE)
    m.box((left + 5.5, left + 13. if large else left + 10.5), (river - 3.2, river - .2), (terrace, terrace + 2.5), WHITE)
    # Piles that hold it in its place.
    sides = {2: 14, 1: 8, 0: 4}[detail]
    for x in (x0 + 2.2, x1 - 2.2):
        for y in (y0 - .75,):
            m.tube((x, y, -1.2), (x, y, 6.2), .48, (118, 122, 122), 'matte', sides)
            m.tube((x, y, 6.2), (x, y, 6.5), .52, WHITE, 'matte', sides)
    if not detail:
        return m
    for x in (left + .25, *np.linspace(left, right, 6 if large else 5)[1:-1], right - .25):
        m.tube((x, river - .1, .9), (x, river - .1, 7.95), .17, WHITE, 'matte', 8 if detail > 1 else 4, caps=False)
    m.box((left - .1, right + .1), (river - 2.1, river + .1), (4.32, 4.86), WHITE, 'matte', bottom=True)
    letters, wide_ = name
    h = .98
    m.words(letters, (left + 14.5 + wide_ * h, river + .27, 8.2), (-1, 0, 0), (0, 0, 1), h, BLUE)
    if detail < 2:
        m.line((left, river + .02, 5.9), (right, river + .02, 5.9), width=.05)
        return m
    m.rail([(right, river + .05, 4.86), (left, river + .05, 4.86)], bars=4, gap=1.9)
    # Where the ship comes alongside the rail stands open.
    for a, b in ((x1 - .3, 9.4), (4.6, -4.6), (-9.4, x0 + .3)):
        m.rail([(a, y1 - .25, .9), (b, y1 - .25, .9)])
    for x in (x0 + .25, x1 - .25):
        m.rail([(x, y1 - .25, .9), (x, y0 + .25, .9)])
    for x in np.arange(x0 + 2, x1 - 1, 3.4):
        m.tube((x, y1 + .12, -.2), (x, y1 + .12, .82), .17, (28, 31, 34), 'matte', 8)
    for x in (x0 + 1.4, -12., 12., x1 - 1.4):
        m.tube((x, y1 - .75, .9), (x, y1 - .75, 1.35), .13, STRAKE, sides=8)
    for x in (x0 + .9, x0 + 11, x1 - 11, x1 - .9):
        m.tube((x, y1 - .5, .9), (x, y1 - .5, 4.9), .055, (92, 98, 102), sides=6, caps=False)
        m.box((x - .35, x + .35), (y1 - .62, y1 - .38), (4.9, 4.99), LIGHT, 'lamp', bottom=True)
    # The terrace: planters and tables under a few parasols.
    for i, x in enumerate(np.linspace(left + 3, right - big[0] - 3, 5 if large else 3)):
        y = bank + 2.4 if i % 2 else bank + 4.6
        m.tube((x, y, terrace), (x, y, terrace + 2.5), .035, GREY, sides=5, caps=False)
        for k in range(8):
            a, b = k / 8 * 2 * math.pi, (k + 1) / 8 * 2 * math.pi
            m.face([(x + 1.45 * math.cos(a), y + 1.45 * math.sin(a), terrace + 2.12), (x + 1.45 * math.cos(b), y + 1.45 * math.sin(b), terrace + 2.12),
                    (x, y, terrace + 2.62)], (226, 220, 204))
        m.tube((x, y, terrace + .70), (x, y, terrace + .75), .5, (196, 190, 178), 'wood', 10)
        for a in (.6, 2.7, 4.8):
            c, s = x + math.cos(a) * .95, y + math.sin(a) * .95
            m.box((c - .22, c + .22), (s - .22, s + .22), (terrace, terrace + .46), (206, 202, 192))
    for x in np.linspace(left + 1.6, right - big[0] - 2, 6 if large else 4):
        m.box((x - 1.1, x + 1.1), (bank + .15, bank + .75), (terrace, terrace + .55), (120, 104, 84), 'wood')
        m.box((x - 1., x + 1.), (bank + .2, bank + .7), (terrace + .55, terrace + .95), (88, 104, 62))
    m.box((right - 8., right - 6.2), (bank + big[1], bank + big[1] + .06), (terrace + .05, terrace + 2.2), DARK, 'glass')
    return m


def gangway(mesh, x, bank, reach, rise):
    """A covered way over the water to the bank, from the pontoon's edge."""
    a, b = (x, bank - 1.6, 1.0), (x, bank - 1.6 - reach, 1.0 + rise)
    h = 1.25
    p = [(x + s * h, q[1], q[2]) for q, s in ((a, -1), (a, 1), (b, 1), (b, -1))]
    mesh.face(p[::-1], (168, 162, 150), 'wood', along=(0, 0, reach, reach))
    mesh.face([(q[0], q[1], q[2] - .28) for q in p], GREY)
    for s in (-1, 1):
        e = x + s * h
        q = [(e, a[1], a[2] - .28), (e, b[1], b[2] - .28), (e, b[1], b[2] + .05), (e, a[1], a[2] + .05)]
        mesh.face(q, WHITE)
        mesh.face(q[::-1], WHITE)
        mesh.rail([(e, a[1], a[2]), (e, b[1], b[2])], gap=2.2)
    return mesh
