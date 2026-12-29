"""The AirTaxi's exterior, modelled anew: fuselage skin, glazing, doors, roof cowl, arms, fin, skids and ducted fans.

  blender -b -t 1 --factory-startup --python-exit-code 1 -P airtaxi_parts.py -- OUT.glb [far]

Writes parts only, each named `<rig node>__<part>`, one material per finish (airtaxi_finishes.py); `far` writes the
light set for the exterior model. assemble_airtaxi_exterior.py puts them on the rig's nodes. The starboard fans are
the only ones written: the assembler mirrors them to port. Axes and units: glTF, the rig file's (1 = 1.477261 m drawn).

What the parts are, from the inside out: a spar in each arm ends in a round housing on the tilt axis; a geared rotary
actuator in it turns a hollow spindle on two bearings; the spindle's flange bolts to a boss on the duct; a thick vane
behind that boss carries the load to the motor in the middle. Nothing that is not round about the tilt axis comes
nearer the arm than the flange, so the duct turns through its 90 degrees free.
"""
import math
import os
import sys
from pathlib import Path

import bpy
import numpy as np
from mathutils import Vector
from mathutils.bvhtree import BVHTree

HERE = Path(__file__).resolve().parent
sys.path[:0] = [str(HERE), str(HERE.parent)]
import aero_kit as K  # noqa: E402
import airtaxi_skin as S  # noqa: E402
from airtaxi_finishes import DECAL, FINISHES, decal_uv  # noqa: E402

ARGS = sys.argv[sys.argv.index('--') + 1:]
OUT, FAR = ARGS[0], 'far' in ARGS[1:]
MM = 1 / 1477.261                              # one drawn millimetre in file units

FRAME, DOOR_S, DOOR_P = 'AeroDTExport_00_Frame', 'Ground_door_left', 'Ground_door_right'
HINGE = {'front': np.array((2., .6543, 2.59)), 'rear': np.array((-1.5, 2.395, 2.6225))}
REACH = 1.29                                    # duct centre to the arm's end face

K.reset()
F = {}
for name, ((r, g, b), metal, rough, coat) in FINISHES.items():
    F[name] = K.material('fin_' + name, '#%02x%02x%02x' % (r, g, b), metal, rough, coat, .06)
F['decal'] = K.material('fin_decal', '#eceeed', 0, .36, 1, .06)
F['glass'] = K.material('AirTaxi_Glass', (.82, .87, .90), 0, .12, alpha=.12)
OBJECTS = []


def smooth(t):
    t = np.clip(t, 0, 1)
    return t * t * t * (t * (6 * t - 15) + 10)


def curve(points):
    """Smooth function through (x, y) points (monotone cubic), carried on straight outside them."""
    x, y = np.array(points, float).T
    if x[0] > x[-1]:
        x, y = x[::-1], y[::-1]
    h, d = np.diff(x), np.diff(y) / np.diff(x)
    m = np.zeros(len(x))
    for i in range(1, len(x) - 1):
        if d[i - 1] * d[i] > 0:
            a, b = 2 * h[i] + h[i - 1], h[i] + 2 * h[i - 1]
            m[i] = (a + b) / (a / d[i - 1] + b / d[i])
    m[0], m[-1] = d[0], d[-1]

    def f(q):
        q = np.asarray(q, float)
        i = np.clip(np.searchsorted(x, q) - 1, 0, len(h) - 1)
        t = (q - x[i]) / h[i]
        u = np.clip(t, 0, 1)
        v = ((2 * u ** 3 - 3 * u ** 2 + 1) * y[i] + (u ** 3 - 2 * u ** 2 + u) * h[i] * m[i] +
             (-2 * u ** 3 + 3 * u ** 2) * y[i + 1] + (u ** 3 - u ** 2) * h[i] * m[i + 1])
        return v + np.where(q < x[0], (q - x[0]) * m[0], 0) + np.where(q > x[-1], (q - x[-1]) * m[-1], 0)
    return f


# ================================================================ mesh objects

def soup_object(name, soup, mirror=False):
    P, N, UV, T, fin = soup.arrays()
    if mirror:
        P, N, T = P * (1, 1, -1), N * (1, 1, -1), T[:, ::-1]
    me = bpy.data.meshes.new(name)
    me.from_pydata([(p[0], -p[2], p[1]) for p in P], [], [tuple(map(int, t)) for t in T])
    names = sorted(set(fin), key=list(F).index)
    for n in names:
        me.materials.append(F[n])
    me.polygons.foreach_set('material_index', [names.index(f) for f in fin])
    me.polygons.foreach_set('use_smooth', [True] * len(T))
    layer = me.uv_layers.new(name='UVMap')
    loops = np.empty(len(me.loops), 'i')
    me.loops.foreach_get('vertex_index', loops)
    layer.data.foreach_set('uv', np.stack([UV[loops, 0], 1 - UV[loops, 1]], 1).ravel())
    N = S.unit(N)
    me.normals_split_custom_set_from_vertices([(n[0], -n[2], n[1]) for n in N])
    ob = K.link(bpy.data.objects.new(name, me))
    OBJECTS.append(ob)
    return ob


class Piece(K.Part):
    """A kit part that can be finished as its own mirror image."""

    def bolts(self, centre, axis, circle, count, size, mat, phase=0.0, height=None):
        """Plain hexagon heads: at this size a washer is not seen."""
        u, v, w = K.frame(axis)
        for k in range(count):
            a = phase + 2 * math.pi * k / count
            q = Vector(centre) + (u * math.cos(a) + v * math.sin(a)) * circle
            self.revolve([(size * .72, 0), (size * .72, size * .55), (0, size * .62)], mat, q, w, seg=6)

    def outward(self, make, along=None):
        """What `make` adds is a closed body, or a tube open at the ends that runs `along`: turned so that it faces out."""
        self.bm.faces.ensure_lookup_table()
        first = len(self.bm.faces)
        make()
        self.bm.faces.ensure_lookup_table()
        new = self.bm.faces[first:]
        middle = sum((f.calc_center_median() for f in new), Vector()) / len(new)
        volume = 0.0
        for f in new:
            f.normal_update()
            arm = f.calc_center_median() - middle
            if along is not None:
                arm -= along * arm.dot(along)
            volume += arm.dot(f.normal) * f.calc_area()
        if volume < 0:
            for f in new:
                f.normal_flip()

    def done(self, mirror=False, sharp=32.0, move=(0, 0, 0)):
        for v in self.bm.verts:
            v.co += K.g2b(move)
        if mirror:
            for v in self.bm.verts:
                v.co.y = -v.co.y
            for f in self.bm.faces:
                f.normal_flip()
        self.bm.normal_update()
        ob = self.object(sharp=sharp)
        OBJECTS.append(ob)
        return ob


def both(name, build, sharp=32.0):
    """A frame part and its port mirror image."""
    for side in (1, -1):
        p = Piece(f'{FRAME}__{name}_{"S" if side > 0 else "P"}')
        build(p, side)
        p.done(side < 0, sharp)


# ================================================================ body: hull and roof cowl

COWL_HIGH = curve([(.5, .112), (0, .118), (-.6, .122), (-1.1, .118), (-1.6, .098), (-2.05, .070), (-2.4, .036), (-2.66, 0), (-3, 0)])
COWL_WIDE = curve([(.6, .58), (.1, .64), (-.5, .71), (-1.2, .73), (-1.8, .66), (-2.3, .53), (-2.7, .30), (-3, .1)])


def lift(P):
    x, y, z = P[..., 0], P[..., 1], np.abs(P[..., 2])
    # nothing of the cowl is left where the windscreen starts
    return np.where(y > 1.7, np.maximum(COWL_HIGH(np.minimum(x, .5)), 0) * smooth((COWL_WIDE(x) - z) / .25) * (1 - smooth((x - .44) / .10)), 0.0)


BODY, HULL = S.Body(lift), S.Body()
SHEET = S.Sheet(BODY, 481 if FAR else 801)
bx, by, bz = SHEET.B[..., 0], SHEET.B[..., 1], np.abs(SHEET.B[..., 2])
px, py, pz = SHEET.P[..., 0], SHEET.P[..., 1], np.abs(SHEET.P[..., 2])
near = SHEET.distance


VENT = (-1.205, 1.80, .19, .075, .03)           # outlet in the flank, aft of the cabin's bulkhead: middle, half length, half height, corner


def vent_line(x):
    return VENT[1] - .05 * x


def lines():
    """Every line drawn on the skin, as distances (negative inside)."""
    d = {}
    side = near(py - curve([(.80, 2.055), (1.07, 2.012), (1.23, 1.97), (1.5, 1.90), (1.77, 1.81), (1.92, 1.752), (2.06, 1.668),
                            (2.25, 1.50), (2.40, 1.35), (2.48, 1.255), (2.56, 1.15), (2.70, .97)])(px))
    post = near(pz - .022)
    sill = near(py - curve([(1, 1.42), (2.2, 1.24), (2.57, 1.160), (2.69, 1.118), (2.85, 1.085), (3.05, 1.060)])(px))
    d['screen'] = S.corner(-(side - .046), near(1.005 - px), -post, -sill, r=.05)
    d['quarter'] = S.corner(side, near(1.075 - px), near(1.295 - .089 * (px - 1.07) - py), r=.035)
    d['chin'] = S.corner(near(2.545 - px), near(py - (.985 - .05 * (px - 2.5))), near(.705 - py), -near(pz - .026), r=.05)
    d['light'] = S.corner(near(.425 - px), near(px - .945), near(py - 1.955), near(1.415 - py), r=.045)
    d['door'] = S.corner(near(-.45 - px), near(px - .35), near(py - 2.02), near(.73 - py), r=.07)
    d['door_light'] = S.corner(near(-.383 - px), near(px - .283), near(py - 1.955), near(1.42 - py), r=.045)
    bowl = near(((px + 1.42) * 1.43 + (py - .64) * .68) / 1.583)
    low = near(py - curve([(3.1, .640), (2.72, .652), (2.50, .735), (2.25, .845), (2.0, .885), (1.70, .870), (1.35, .790), (.95, .705), (.6, .690), (-1.5, .690)])(px))
    top = near(py - (2.055 + .10 * (px + 2.1)))
    d['paint'] = -S.corner(-S.corner(bowl, top, r=.10), -low, r=.16)
    d['front'] = near(px - (.40 - .80 * pz ** 2))
    d['cowl'] = near(pz - COWL_WIDE(px))
    d['port'] = S.corner(near(np.abs(px + 1.6585) - .0745), near(np.abs(py - .9477) - .088), r=.016)
    d['pack'] = S.corner(near(.05 - pz), near(pz - .50), near(py - 1.86), near(1.10 - py), near(px + 1.5), r=.05)
    d['bay'] = S.corner(near(np.abs(px + .99) - .27), near(np.abs(py - 1.08) - .24), r=.05)
    d['vent'] = S.corner(near(np.abs(px - VENT[0]) - VENT[2]), near(np.abs(py - vent_line(px)) - VENT[3]), r=VENT[4])
    d['ring'] = near(px + .70)
    d['zone'] = S.corner(near(DECAL[0] + .01 - px), near(px - DECAL[1] + .01), near(py - DECAL[3] + .005), near(DECAL[2] + .005 - py))
    return d


D = lines()
GAP, SEAM = 5 * MM, 4 * MM
FRIT, PANE = 32 * MM, 9 * MM                    # width of the bonded black edge, depth of the glass under the skin
FLOOR = -.30                                    # how far the roof inlet runs back under the cowl's lip


def skin():
    roof = lambda p: p[:, 1] > 1.68               # the inlet's lines, not carried on down the flanks
    cuts = [(D['paint'], 0), (D['front'], 0, roof), (D['front'], -.02, roof), (D['front'], FLOOR, roof), (D['zone'], 0)]
    for k in ('screen', 'quarter', 'chin', 'light', 'door_light'):
        cuts += [(D[k], 0), (D[k], -FRIT)]
    cuts += [(D['door'], GAP / 2), (D['door'], -GAP / 2)]
    cuts += [(D['vent'], 0)]
    hatches = [] if FAR else ['port', 'pack', 'bay']
    # rows of vertices along the cowl's flank, where the skin bends over a hand's breadth and back again
    cowl = lambda p: (p[:, 1] > 1.9) & (p[:, 0] < .42) & (p[:, 0] > -2.75)
    cuts += [(D['cowl'], -w, cowl) for w in ((0, .125, .25) if FAR else (.004, .032, .060, .090, .125, .160, .190, .218, .246, .30))]
    if not FAR:
        cuts += [(D[k], w) for k in hatches for w in (SEAM / 2, -SEAM / 2)]
        cuts += [(D['ring'], SEAM / 2), (D['ring'], -SEAM / 2), (D['paint'], SEAM)]
    xy, tri = S.cut(SHEET, cuts, tol=.0030 if FAR else .0004, longest=.26 if FAR else .115, finest=.05 if FAR else .020)
    c = xy[tri].mean(1)
    at = {k: SHEET.at(v, c[:, 0], c[:, 1]) for k, v in D.items()}
    P, N = BODY.point(xy[:, 0], xy[:, 1]), BODY.normal(xy[:, 0], xy[:, 1])
    H, HN = HULL.point(xy[:, 0], xy[:, 1]), HULL.normal(xy[:, 0], xy[:, 1])
    x, y, z = H[tri].mean(1).T

    windows = ('screen', 'quarter', 'chin', 'light')
    opened = np.zeros(len(tri), bool)
    for k in windows:
        opened |= at[k] < 0
    door, doorway = at['door'] < -GAP / 2, at['door'] < GAP / 2
    pane = at['door_light'] < 0
    forward = (at['front'] > 0) | (y < 1.7)
    vent = at['vent'] < 0
    shell = ~opened & ~doorway & (FAR | ~vent)

    finish = np.where(at['paint'] < 0, 'graphite', 'white').astype(object)
    if not FAR:
        finish[(at['paint'] >= 0) & (at['paint'] < SEAM)] = 'seam'
        for k in hatches:
            finish[np.abs(at[k]) < SEAM / 2] = 'seam'
        finish[(np.abs(at['ring']) < SEAM / 2) & (at['paint'] > 0)] = 'seam'
    finish[(at['zone'] < 0) & (finish == 'white')] = 'decal'
    finish[vent] = 'carbon'                       # seen from afar the outlet is a dark patch

    def uv(side):
        return np.stack(decal_uv(P[:, 0], P[:, 1], side), 1)
    frame, doors = {1: S.Soup(), -1: S.Soup()}, {1: S.Soup(), -1: S.Soup()}
    panes = {1: S.Soup(), -1: S.Soup()}
    inside = lambda p: np.abs(p[:, 2]) > 1e-6
    round_edge = S.rounded(4 * MM, 14 * MM, 1 if FAR else 3)
    for side in (1, -1):
        s, d, g = frame[side], doors[side], panes[side]
        for name in sorted(set(finish)):
            use = shell & (finish == name)
            s.add(H, HN, tri[use & forward], name, uv(side))
            s.add(P, N, tri[use & ~forward], name, uv(side))
            d.add(P, N, tri[door & ~pane & (finish == name)], name, uv(side))
        # glass, with its black bonded edge, just under the skin; each opening's edge rounds down past it
        for holder, k, use in [(s, k, at[k] < 0) for k in windows] + [(d, 'door_light', pane)]:
            Q = P - N * PANE
            band = tri[use & (at[k] >= -FRIT)]
            holder.add(Q, N, band, 'frit')
            holder.add(Q - N * MM, -N, band[:, ::-1], 'frit')
            (g if holder is s else d).add(Q, N, tri[use & (at[k] < -FRIT)], 'glass')
            if not FAR:
                hole = tri[use]
                S.rim(holder, P, -N, hole[:, ::-1], [(-a, -b) for a, b in round_edge], ['white'] * (len(round_edge) - 2) + ['rubber'], inside)
                # the seal behind the edge, between the pane and the inner frame, as the seats see it
                S.rim(holder, P, -N, hole[:, ::-1], [(-.5 * MM, -10 * MM), (7 * MM, -14 * MM)], ['rubber'], inside)
        # the doorway: the door's own edge, the jamb behind the gap, a seal between them
        if not FAR:
            wall = S.rounded(3 * MM, 48 * MM, 2)
            S.rim(d, P, N, tri[door], [*wall[:-1], (3 * MM, 10 * MM), (3 * MM, 48 * MM)], ['white'] * (len(wall) - 2) + ['white', 'interior'], inside)
            S.rim(s, P, -N, tri[doorway][:, ::-1], [(-a, -b) for a, b in [*wall[:-1], (3 * MM, 14 * MM), (3 * MM, 64 * MM)]],
                  ['white'] * (len(wall) - 2) + ['white', 'rubber'], inside)
        # roof inlet: floor on the hull, the cowl's lip rolled under, its lining, and a dark throat
        under = ~forward & (at['front'] > FLOOR) & (at['cowl'] < 0)
        high = np.maximum(lift(H), 0)
        # where the cowl runs out into the hull the floor dips under it, so that the two never share a surface
        floor = H - HN * (.004 * (1 - smooth(high / .014)))[:, None]
        s.add(floor, HN, tri[under & (at['front'] > -.02)], 'white')
        s.add(floor, HN, tri[under & (at['front'] <= -.02)], 'liner')
        over = tri[~forward & (at['front'] > FLOOR) & (at['cowl'] < 0)]
        roll = np.minimum(13 * MM, high / 2)[:, None]
        s.add(P - N * 2 * roll, -N, over[:, ::-1], 'liner')
        for line, closed in S.borders(over):
            line = np.array(line)
            fx = SHEET.at(D['front'], xy[line, 0], xy[line, 1])
            lip = line[np.abs(fx) < 1e-3]
            if len(lip) > 2:
                p, n, out = S.edge_frame(P, N, lip, False)
                a = np.linspace(0, math.pi, 4 if FAR else 8)
                rows = [p + out * roll[lip] * math.sin(t) - n * roll[lip] * (1 - math.cos(t)) for t in a]
                s.strip(rows, [S.unit(out * math.sin(t) + n * math.cos(t)) for t in a], 'white', False, flip=True)
            back = line[np.abs(fx - FLOOR) < 1e-3]
            if len(back) > 2:
                p, h = P[back] - N[back] * roll[back], H[back] - HN[back] * .002
                ahead = np.tile([1., 0, 0], (len(back), 1))
                s.strip([p, h], [ahead, ahead], 'shade', False)
                s.strip([p, h], [ahead, ahead], 'shade', False, flip=True)
        if not FAR:
            hollow = P - N * 72 * MM
            hole = tri[vent]
            s.add(hollow, N, hole, 'shade')
            S.rim(s, P, -N, hole[:, ::-1], [(-a, -b) for a, b in [*S.rounded(4 * MM, 9 * MM, 3), (4 * MM, 74 * MM)]],
                  ['white'] * 4 + ['carbon'], inside)
    return xy, tri, at, (P, N), frame, doors, panes


def lining(frame, doors):
    """The inner face of the skin, seen from the seats and through the glass."""
    deep = 41 * MM
    cuts = [(D[k], w) for k, w in (('screen', 4 * MM), ('quarter', 4 * MM), ('chin', 4 * MM), ('light', 4 * MM))]
    cuts += [(D['door'], 3 * MM), (D['door'], -4 * MM), (D['door_light'], 4 * MM)]
    back = near(-1.36 - bx)
    cuts += [(back, 0)]
    xy, tri = S.cut(SHEET, cuts, tol=.004 if FAR else .002, longest=.30 if FAR else .2, finest=.06 if FAR else .045)
    c = xy[tri].mean(1)
    at = {k: SHEET.at(D[k], c[:, 0], c[:, 1]) for k in ('screen', 'quarter', 'chin', 'light', 'door', 'door_light')}
    behind = SHEET.at(back, c[:, 0], c[:, 1]) > 0
    H, N = HULL.point(xy[:, 0], xy[:, 1]), HULL.normal(xy[:, 0], xy[:, 1])
    Q = H - N * deep
    hole = np.zeros(len(tri), bool)
    for k in ('screen', 'quarter', 'chin', 'light'):
        hole |= at[k] < 4 * MM
    door = at['door'] < -4 * MM
    for side in (1, -1):
        frame[side].add(Q, -N, tri[~hole & ~behind & (at['door'] > 3 * MM)][:, ::-1], 'interior')
        doors[side].add(Q, -N, tri[door & (at['door_light'] > 4 * MM)][:, ::-1], 'interior')
        if FAR:                                   # the door's window seat, straight through from the glass to the lining
            S.rim(doors[side], H, -N, tri[at['door_light'] < 4 * MM][:, ::-1], [(0, 0), (0, -deep)], 'interior')
        else:
            for k, holder in [(k, frame) for k in ('screen', 'quarter', 'chin', 'light')] + [('door_light', doors)]:
                S.rim(holder[side], H, -N, tri[at[k] < 4 * MM][:, ::-1],
                      [(0, -13 * MM), (0, -deep)], 'interior', lambda p: np.abs(p[:, 2]) > 1e-6)


# ================================================================ lofted arms and fin, faired into the body

def section(le, te, y, thick, n, cap=0.0):
    """Symmetric aerofoil ring in the x-y plane (x forward), trailing edge first over the top; `cap` pulls it in."""
    ring = K.naca(0, .4, thick / (le - te), n)
    x, v = le - ring[:, 0] * (le - te), y + ring[:, 1] * (le - te)
    if cap:
        cx, cy = np.clip(x, te + thick * .5, le - thick * .5), y
        d = np.hypot(x - cx, v - cy)
        k = np.maximum(d - cap, 0) / np.maximum(d, 1e-9)
        x, v = cx + (x - cx) * k, cy + (v - cy) * k
    return x, v


def strands(sections):
    """rows[k][j] -> arrays; k runs outboard."""
    return np.array(sections, float)


def fair(rows, body, along, across, steps, taper=None, crown=.0012):
    """Where each spanwise strand of a loft leaves the body, and the fairing there.
    Returns (fairing rows from the body up to the loft, start parameter of every strand). `crown`: how high the
    fairing stands over the skin at the least, once in from its edge."""
    K_, J = rows.shape[:2]
    h = np.stack([body.height(rows[k]) for k in range(K_)])
    start, foot, lead = np.zeros(J), np.zeros((J, 3)), np.zeros((J, 3))
    for j in range(J):
        k = max((i for i in range(K_ - 1) if h[i, j] < 0 <= h[i + 1, j]), default=None)
        if k is None:
            raise ValueError(f'strand {j} of a loft starts outside the body, at {rows[0, j].round(3)}, height {h[0, j]:.3f}')
        t = -h[k, j] / (h[k + 1, j] - h[k, j])
        start[j] = k + t
        foot[j] = rows[k, j] + t * (rows[k + 1, j] - rows[k, j])
    foot, n = body.onto(foot)
    ring = np.roll(foot, -1, 0) - np.roll(foot, 1, 0)
    out = S.unit(np.cross(ring, n))
    middle = foot.mean(0)
    if np.sum((foot - middle) * out) < 0:
        out = -out
    for _ in range(3):                           # a corner's fan of directions, evened out
        out = S.unit(np.roll(out, 1, 0) + 2 * out + np.roll(out, -1, 0))
    up = np.zeros((J, 3))
    top = np.zeros(J)
    for j in range(J):
        left, k = along, start[j]
        p = foot[j]
        while True:
            m = min(int(math.floor(k)) + 1, K_ - 1)
            q = rows[m, j]
            step = np.linalg.norm(q - p)
            if step >= left or m == K_ - 1:
                f = min(left / max(step, 1e-9), 1)
                up[j], top[j] = p + (q - p) * f, k + (m - k) * f
                break
            left, p, k = left - step, q, float(m)
    wide = across if taper is None else across * taper(foot)[:, None]
    end, _ = body.onto(foot + out * wide)
    end = end + body.onto(end)[1] * .0012
    t = np.linspace(0, 1, steps + 1)[:, None, None]
    rows = (1 - t) ** 2 * end + 2 * t * (1 - t) * foot + t * t * up
    return clear(rows, body, .0012 + (crown - .0012) * np.sin(math.pi / 2 * np.minimum(t / .5, 1))), top


def clear(rows, body, least):
    """The rows with nothing lower over the skin than `least`: over a rounded skin a fairing's chords pass under it."""
    flat = rows.reshape(-1, 3)
    foot, n = body.onto(flat)
    h = np.sum((flat - foot) * n, 1)
    least = np.broadcast_to(least, rows.shape[:2] + (1,)).reshape(-1)
    soft = np.minimum(.004, least - .0012 + 1e-9)                      # the change from one to the other, rounded off
    d = np.clip(.5 + .5 * (h - least) / soft, 0, 1)
    up = np.where(h >= least + soft, h, least + (h - least) * d + soft * d * (1 - d))
    return (flat + n * (up - h)[:, None]).reshape(rows.shape)


def follow(rows, top, count, power=1.0):
    """The loft from the fairing's upper edge to its end, `count` rows, each strand evenly."""
    K_ = len(rows)
    out = []
    for i in range(count + 1):
        k = top + (K_ - 1 - top) * (i / count) ** power
        a = np.minimum(np.floor(k).astype(int), K_ - 2)
        f = (k - a)[:, None]
        j = np.arange(rows.shape[1])
        out.append(rows[a, j] * (1 - f) + rows[a + 1, j] * f)
    return np.array(out)


def lay(part, rows, mat, flip):
    part.grid([[Vector(p) for p in r] for r in rows], mat, close_v=True, flip=flip)


def cap(part, ring, mat, flip):
    c = Vector(np.mean(ring, 0))
    part.grid([[Vector(p) for p in ring], [c] * len(ring)], mat, close_v=True, flip=flip)


N_SIDE = 9 if FAR else 32
CROWN = .0075 if FAR else .0036                                   # least height of the arms' fairings over the skin, in from the edge
BARREL = .106                                   # radius of the arm's end round the tilt axis


def arm(which):
    """The arm's skin, root to tip. It is round where it holds the bearings and opens into an aerofoil towards the body
    with its depth nearly even all the way, so that light runs along it in one sweep: no waist, no shoulder."""
    hub = HINGE[which]
    tip = hub[2] - REACH
    root, reach, le1, te1, deep, sink = {'front': (.45, .47, 2.27, 1.16, .216, 0.), 'rear': (.30, .72, -.76, -2.20, .222, .045)}[which]
    z = np.concatenate([np.linspace(root, tip - .015, 38), tip - .015 + .015 * np.sin(np.linspace(0, math.pi / 2, 5)[1:])])
    rows = []
    for q in z:
        inset = .015 * (1 - math.sqrt(max(0, 1 - max(0, (q - tip + .015) / .015) ** 2)))
        t = float(np.clip((tip - .030 - q) / reach, 0, 1.15))
        wide = t ** 1.6
        le, te = hub[0] + BARREL + (le1 - hub[0] - BARREL) * wide, hub[0] - BARREL + (te1 - hub[0] + BARREL) * wide
        thick, y = 2 * BARREL + (deep - 2 * BARREL) * smooth(t), hub[1] - sink * smooth(t)
        x, v = section(le, te, y, thick, N_SIDE, 0)
        a = np.arctan2((v - y) / (thick / 2), (x - (le + te) / 2) / ((le - te) / 2))
        # between the circle and the aerofoil stands the ellipse through the same four ends
        round_ = 1 - smooth(t / .8)
        x += ((le + te) / 2 + (le - te) / 2 * np.cos(a) - x) * round_
        v += (y + thick / 2 * np.sin(a) - v) * round_
        k = 1 - inset / BARREL
        rows.append(np.stack([hub[0] + (x - hub[0]) * k, hub[1] + (v - hub[1]) * k, np.full(len(x), q)], 1))
    return strands(rows)


ARMS = {k: arm(k) for k in HINGE}


def arms(p, side):
    for which, paint in (('front', 'graphite'), ('rear', 'white')):
        rows = ARMS[which]
        fillet, top = fair(rows, BODY, *((.075, .085) if which == 'front' else (.13, .15)), 3 if FAR else 9,
                           (lambda q: .2 + .8 * smooth((q[:, 0] - 1.20) / .28)) if which == 'front' else
                           # behind the rear arm's trailing edge it runs out along the shoulder as a tail
                           (lambda q: 1 - .35 * smooth((-2.05 - q[:, 0]) / .18) - .55 * smooth((q[:, 0] + 1.10) / .30)), CROWN)
        lay(p, fillet, F[paint], False)
        lay(p, clear(follow(rows[:-4], top, 5 if FAR else 16), BODY, CROWN), F[paint], False)
        lay(p, rows[-5:], F[paint], False)
        cap(p, rows[-1], F[paint], False)


def housings(p, side):
    """Fixed half of each tilt joint: the bearing housing in the arm's end, its actuator motor and connector."""
    for which in HINGE:
        x, y, zc = HINGE[which]
        t, ax, seg = zc - REACH, Vector((0, 0, 1)), 24 if FAR else 48
        at = (x, y, t)
        # housing nose standing out of the arm: flange, retainer ring, seal
        p.revolve([(.0925, -.03), (.0925, .010), (.0895, .013), (.080, .013), (.080, .030), (.0775, .033), (.058, .033)], F['alloy'], at, ax, seg)
        if FAR:
            continue
        p.revolve([(.058, .033), (.058, .028), (.044, .028)], F['rubber'], at, ax, seg)
        p.bolts((x, y, t + .013), ax, .0862, 16, 5.4 * MM, F['steel'])
        # two stops, 90 degrees apart, that the tab on the duct's flange meets at the ends of its travel
        for deg in (76, 194):
            a = math.radians(deg)
            r = Vector((math.cos(a), math.sin(a), 0))
            q = Vector((-math.sin(a), math.cos(a), 0))
            p.box(Vector((x, y, t + .0265)) + r * .0865, (.014, .012, .027), F['steel'], .0016, axes=(r, q, ax))
        # the actuator's motor: a finned can along the arm's underside behind the housing
        can = Vector((x - .040, y - .128, t - .175))
        p.revolve([(0, 0), (.026, 0), (.031, .005), (.031, .020), (.029, .022), (.029, .086), (.031, .088), (.031, .110),
                   (.024, .116), (.024, .130), (0, .130)], F['alloy'], can, ax, 20)
        for k in range(7):
            zf = .029 + k * .0085
            p.revolve([(.029, zf), (.0325, zf + .0004), (.0325, zf + .0018), (.029, zf + .0022)], F['alloy'], can, ax, 20)
        p.box(can + Vector((0, .030, .055)), (.040, .040, .105), F['graphite' if which == 'front' else 'white'], .006)
        p.revolve([(.013, 0), (.013, .012), (.010, .013), (.010, .022)], F['steel'], can + Vector((0, -.006, -.018)), ax, 16)
        inner = Vector((x - .030, y - .085, t - .33))
        p.tube(K.spline([can + Vector((0, -.006, -.010)), can + Vector((.002, -.010, -.045)), can + Vector((.008, .008, -.095)),
                         inner], 5), 7.5 * MM, F['cable'], 10)
        p.revolve([(.0185, 0), (.0185, .004), (.012, .009), (0, .009)], F['rubber'], can + Vector((.010, .021, -.112)), Vector((-.1, -.8, .6)), 14)


def fin_rows():
    lead = curve([(1.90, .62), (2.30, .20), (2.50, -.12), (2.60, -.36), (2.70, -.62), (2.78, -.80), (2.84, -.95), (2.883, -1.12)])
    ys = np.concatenate([np.linspace(1.95, 2.47, 27), [2.4715, 2.473, 2.4745, 2.476], np.linspace(2.50, 2.80, 13),
                         2.80 + .083 * np.sin(np.linspace(0, math.pi / 2, 9)[1:])])
    rows = []
    for y in ys:
        t = np.clip((y - 2.80) / .083, 0, 1)
        round_ = math.sqrt(max(0, 1 - t * t))
        le = float(lead(y)) - .10 * (1 - round_)
        te = float(np.interp(y, [2.05, 2.72], [-2.715, -3.172]))
        te += .13 * (1 - round_)
        thick = np.interp(y, [1.95, 2.45, 2.80], [.150, .136, .092]) * max(round_, .02)
        chord = le - te
        hinge = float(np.clip((le - RUDDER(y)) / chord, .5, .9))
        w, deep = 3 * MM / chord, (0 if FAR else 9 * MM / chord)
        ahead = (hinge - w) * (1 - np.cos(np.linspace(0, math.pi / 2, 6 if FAR else 15)))
        aft = np.linspace(hinge + w, 1, 3 if FAR else 6)
        u = np.concatenate([ahead, [hinge - .8 * w, hinge + .8 * w], aft])
        v = 5 * thick / chord * (.2969 * np.sqrt(u) - .126 * u - .3516 * u ** 2 + .2843 * u ** 3 - .1036 * u ** 4)
        v += np.interp(u, [.8, 1], [0, 3 * MM / chord]) * round_        # a trailing edge 6 mm thick
        v[len(ahead):len(ahead) + 2] -= deep if thick > .02 else 0
        v = -np.maximum(v, 0)
        x = le - u * chord
        ring = np.concatenate([np.stack([x[::-1], np.full(len(x), y), -v[::-1] * chord], 1),
                               np.stack([x[1:], np.full(len(x) - 1, y), v[1:] * chord], 1)])
        rows.append(ring)
    return strands(rows), ys


RUDDER = curve([(1.9, -2.12), (2.40, -2.28), (2.883, -2.52)])


def fin():
    p = Piece(f'{FRAME}__fin')
    rows, ys = fin_rows()
    J = rows.shape[1]
    fillet, top = fair(rows, BODY, .055, .065, 3 if FAR else 7, lambda p: .12 + .88 * smooth((p[:, 0] + 2.70) / .45))
    first = int(np.argmin(np.abs(ys - 2.47)))
    # forward the cowl stands higher than the rudder's foot, so there the rows start where the fairing ends
    def level(k):
        t = np.maximum(top, k)
        a = np.minimum(np.floor(t).astype(int), len(rows) - 2)
        j = np.arange(J)
        return rows[a, j] + (t - a)[:, None] * (rows[a + 1, j] - rows[a, j])
    n = 3 if FAR else 6
    low = np.array([(1 - i / n) * level(0) + i / n * level(first) for i in range(n + 1)])
    lay(p, fillet, F['white'], True)
    lay(p, low, F['white'], True)
    upper = np.array([level(k) for k in range(first, len(rows))])
    if FAR:
        lay(p, upper[[0, 9, 17, *range(18, len(upper) - 1, 3), len(upper) - 1]], F['white'], True)
    else:
        # the rudder's lower edge: a groove across the rows between the hinge line and the trailing edge
        for r in (1, 2):
            sel = upper[r][:, 0] < RUDDER(ys[first + r]) - .004
            centre = upper[r][:, 2]
            upper[r][:, 2] = np.where(sel, np.sign(centre) * np.maximum(np.abs(centre) - 9 * MM, 0), centre)
        lay(p, upper, F['white'], True)
    cap(p, rows[-1], F['white'], True)
    if not FAR:
        for y in (2.55, 2.74):                    # hinge fairings on both faces
            x = float(RUDDER(y))
            for s in (1, -1):
                k = int(np.argmin(np.abs(ys - y)))
                ring = rows[k]
                face = ring[(ring[:, 2] * s > 0)]
                z = np.interp(x, face[::(-1 if face[0, 0] > face[-1, 0] else 1), 0], face[::(-1 if face[0, 0] > face[-1, 0] else 1), 2])
                blister(p, Vector((x + .02, y, z)), Vector((1, 0, 0)), Vector((0, 0, s)), .085, .012, .011, F['white'])
        k = int(np.argmin(np.abs(ys - 2.66)))     # tail light in the trailing edge
        te = rows[k][0]
        p.revolve([(.0095, -.012), (.0095, .003), (.0065, .0085), (0, .0105)], F['clear'], Vector((te[0] + .004, te[1], 0)), Vector((-1, .0, 0)), 16)
        p.revolve([(.0125, -.022), (.0125, -.001), (.0095, .001)], F['alloy'], Vector((te[0] + .004, te[1], 0)), Vector((-1, .0, 0)), 16)
    p.done()


def blister(p, at, along, up, length, wide, high, mat):
    """A small teardrop fairing sitting on a surface."""
    side, rows = along.cross(up), []
    for t in np.linspace(0, 1, 11):
        w = math.sqrt(max(0, 1 - (1 - t / .3) ** 2)) if t < .3 else math.cos((t - .3) / .7 * math.pi / 2)
        w = max(w, .02)
        rows.append([at + along * (length * (.3 - t)) + side * (wide * w * math.cos(a)) + up * (high * w * math.sin(a) - .002)
                     for a in np.linspace(0, math.pi, 9)])
    p.grid(rows, mat)


# ================================================================ skids

SKID_Z, SKID_R = 1.5102, .0325
GROUND = .00113
CLAMP = .008                                    # wall of the saddles, which stand on the ground with their feet
TOE = -.0345                                    # keeps the recorded reach of the contact at the toe (ground_footprint)


def skid(p, side):
    y0, seg = GROUND + CLAMP + SKID_R, 10 if FAR else 16
    line = [(-1.725 + .006, y0, SKID_Z), (-1.0, y0, SKID_Z), (0, y0, SKID_Z), (1.2, y0, SKID_Z), (2.18, y0, SKID_Z)]
    toe = [(x + TOE, y0 + y, SKID_Z - z) for x, y, z in ((2.30, .006, 0), (2.42, .046, .004), (2.52, .118, .014), (2.59, .212, .030), (2.63, .31, .050))]
    path = line + K.spline([line[-1]] + toe, 2 if FAR else 5)[1:]
    p.tube(path, SKID_R, F['graphite'], seg, cap=False)
    # end plugs
    end = Vector(path[-1]) - Vector(path[-2])
    for at, ax in ((Vector(path[0]), Vector((-1, 0, 0))), (Vector(path[-1]), end.normalized())):
        p.revolve([(SKID_R, 0), (SKID_R, .001), (SKID_R * .8, .006), (0, .006)], F['rubber' if ax.x > 0 else 'graphite'], at, ax, seg)
    for x, foot in LEGS.items():
        leg = K.spline(foot, 3 if FAR else 5)
        p.tube(leg, .0275, F['graphite'], 10 if FAR else 14, cap=False)
        if FAR:
            continue
        # saddle: a split clamp round the skid, four bolts, and a socket for the leg
        a = Vector((x, y0, SKID_Z))
        p.revolve([(SKID_R, -.075), (SKID_R + .008, -.072), (SKID_R + .008, .072), (SKID_R, .075)], F['alloy'], a, Vector((1, 0, 0)), 28)
        p.revolve([(.041, .020), (.041, .062), (.034, .072), (.0275, .074)], F['alloy'], a, Vector((0, 1, 0)), 24)
        for dx in (-.055, .055):
            for dz in (-1, 1):
                b = a + Vector((dx, 0, dz * (SKID_R + .010)))
                p.box(b, (.026, .024, .018), F['alloy'], .002)
                p.bolts(b + Vector((0, .012, dz * .002)), Vector((0, 1, 0)), 0, 1, 5.5 * MM, F['steel'])
        # a wide foot under the saddle spreads the load on soft ground
        pad = [[Vector((x + dx, GROUND + 5 * MM + h, SKID_Z + dz)) for dx, h in ((-.115, .018), (-.095, .004), (-.08, 0), (.08, 0), (.095, .004), (.115, .018))]
               for dz in (-.07445, .07445)]
        slab(p, pad, 5 * MM, F['alloy'])
        # collar where the leg enters the airframe
        top, below = Vector(leg[-2]), Vector(leg[-4])
        ax = (top - below).normalized()
        p.revolve([(.0275, -.012), (.0335, -.010), (.0335, .012)], F['rubber'], Vector(leg[-5]), ax, 20)
    if not FAR:
        # steel wear shoes and the boarding step
        for x0, x1 in ((-1.03, -.25), (.40, 1.60)):
            rows = []
            for x in (x0, x0 + .01, x1 - .01, x1):
                rows.append([Vector((x, y0 + (SKID_R + 4 * MM) * math.sin(a), SKID_Z + (SKID_R + 4 * MM) * math.cos(a)))
                             for a in np.linspace(math.radians(205), math.radians(335), 9)])
            p.grid(rows, F['steel'], flip=False)
        yt = y0 + SKID_R + .012
        p.box((-.05, yt, SKID_Z), (.30, .008, .120), F['alloy'], .0025)
        for k in range(7):
            p.box((-.05, yt + .005, SKID_Z - .048 + k * .016), (.285, .0035, .0055), F['rubber'], .001)
        for dx in (-.115, .115):
            p.revolve([(SKID_R + .004, -.012), (SKID_R + .004, .012)], F['alloy'], (-.05 + dx, y0, SKID_Z), (1, 0, 0), 24)
            p.box((-.05 + dx, yt - .009, SKID_Z), (.022, .014, .05), F['alloy'], .002)


def slab(p, rows, thick, mat):
    """Two rows of points made into a plate `thick` deep."""
    a, b = rows
    down = Vector((0, -thick, 0))
    ring = [a + [q + down for q in a[::-1]], b + [q + down for q in b[::-1]]]
    p.loft(ring, mat)


LEGS = {
    1.80: [(1.80, .068, SKID_Z), (1.80, .24, 1.508), (1.80, .38, 1.476), (1.80, .49, 1.392), (1.80, .565, 1.27), (1.80, .60, 1.17), (1.80, .62, 1.08)],
    -1.33: [(-1.33, .068, SKID_Z), (-1.33, .24, 1.506), (-1.33, .39, 1.462), (-1.33, .51, 1.352), (-1.33, .588, 1.19), (-1.33, .632, 1.02), (-1.33, .66, .86)],
}


# ================================================================ small fittings on the body

def on_body(x, y=None, z=None, down=False):
    """A skin point and normal, starboard, from two of its three coordinates."""
    p = np.array((x, 1.4 if y is None else y, .6 if z is None else z), float)
    for _ in range(60):
        q, n = HULL.onto(p) if down else BODY.onto(p)
        q = np.array(q)
        if y is None:
            q[0], q[2] = x, z
        elif z is None:
            q[0], q[1] = x, y
        p = q
        if y is None:
            p[1] = p[1] + (-1 if down else 1) * 0
    q, n = HULL.onto(p) if down else BODY.onto(p)
    return Vector(q), Vector(n)


def find(x, z, high):
    """The skin above (or below) a plan point, by bisection along y."""
    a, b = (1.4, 3.2) if high else (1.4, .1)
    for _ in range(50):
        m = (a + b) / 2
        if BODY.height(np.array((x, m, z))) < 0:
            a = m
        else:
            b = m
    q = np.array((x, a, z))
    return Vector(q), Vector(BODY.onto(q)[1])


def across(x, y):
    a, b = 0., 2.
    for _ in range(50):
        m = (a + b) / 2
        if BODY.height(np.array((x, y, m))) < 0:
            a = m
        else:
            b = m
    q = np.array((x, y, a))
    return Vector(q), Vector(BODY.onto(q)[1])


def fittings(p, side):
    # position light fairings on the roof's shoulders: red to port, green to starboard
    q, n = find(.66, .57, True)
    ahead = (Vector((1, 0, 0)) - n * n.x).normalized()
    cross = ahead.cross(n)
    rows = []
    for t in np.linspace(0, 1, 8 if FAR else 16):
        w = math.sqrt(max(0, 1 - (1 - t / .28) ** 2)) if t < .28 else math.cos((t - .28) / .72 * math.pi / 2) ** .8
        w = max(w, .015)
        rows.append([q + ahead * (.17 * (.3 - t)) + cross * (.026 * w * math.cos(a)) + n * (.050 * w * math.sin(a) - .003)
                     for a in np.linspace(0, math.pi, 7 if FAR else 13)])
    k = 3 if FAR else 5
    p.grid(rows[:k + 1], F['green' if side > 0 else 'red'], flip=True)
    p.grid(rows[k:], F['white'], flip=True)
    if FAR:
        return
    # belly landing lights, flush in a bezel
    q, n = find(2.30, .30, False)
    p.revolve([(.058, -.004), (.058, .0015), (.055, .003), (.049, .003), (.047, -.002)], F['alloy'], q, n, 36)
    p.revolve([(.047, -.002), (.030, .0012), (0, .0022)], F['clear'], q, n, 36)
    # hinge covers ahead of the door, its handle, the port's latch
    for y in (.835, 1.86):
        q, n = across(.385, y)
        blister(p, q, Vector((-1, 0, 0)), n, .075, .016, .011, F['white'])
    # air data probe low on the nose, static plate behind it
    q, n = across(2.36, 1.02)
    p.revolve([(.016, -.002), (.016, .002), (.010, .004), (0, .004)], F['alloy'], q, n, 18)
    e = q + n * .055
    p.tube([q, q + n * .035, e, e + Vector((.03, 0, 0)), e + Vector((.095, 0, 0))], [.0065, .0055, .005, .0045, .0035], F['alloy'], 12)
    q, n = across(1.42, 1.10)
    p.revolve([(.020, 0), (.020, .0009), (0, .0009)], F['alloy'], q, n, 20)
    for a in range(4):
        u, v, _ = K.frame(n)
        c = q + (u * math.cos(a * math.pi / 2) + v * math.sin(a * math.pi / 2)) * .009
        p.revolve([(.0022, .0011), (0, .0011)], F['shade'], c, n, 8)
    if side > 0:                                  # windscreen wiper, parked along the post
        q, n = find(2.62, .11, True)
        p.revolve([(.013, -.004), (.013, .010), (.009, .014), (0, .014)], F['graphite'], q, n, 18)
        tip, m = find(2.30, .10, True)
        p.tube([q + n * .011, (q + tip) / 2 + n * .030, tip + m * .012], [.0055, .0045, .0035], F['graphite'], 8)
        line = [find(x, .10 - (x - 2.30) * .02, True) for x in np.linspace(2.05, 2.54, 9)]
        p.tube([a + b * .0045 for a, b in line], .0028, F['rubber'], 6)
        p.tube([a + b * .0095 for a, b in line[1:-1]], .0030, F['steel'], 6)
    # outlet louvres: five blades across the opening in the skin, their edges under it and their ends in its walls
    x0, _, long, high, r = VENT
    pitch = 2 * high / 5
    for k in range(5):
        v = -high + pitch * (k + .5)
        over = max(0, abs(v) - (high - r))
        half = long - (r - math.sqrt(r * r - over * over)) + .003
        rows = []
        for x in np.linspace(x0 - half, x0 + half, 13):
            c, n = across(x, vent_line(x) + v)
            down = (Vector((0, -1, 0)) + n * n.y).normalized()
            # from the rolled outer edge, low, in and up to the plenum
            rows.append([c - n * a * MM + down * b * MM for a, b in
                         ((9, 16.5), (7, 15.5), (6.5, 13.5), (7.5, 11.5), (40, -14), (42, -15), (43, -13), (42.5, -11.5), (12, 13.5))])
        p.outward(lambda: p.loft(rows, F['white']))
    # quarter-turn fasteners round the hatches
    for x0, x1, y0, y1, nx, ny in ((-1.26, -.72, .84, 1.32, 5, 4),):
        ring = [(x0 + (x1 - x0) * (i + .5) / nx, y) for i in range(nx) for y in (y0 + .018, y1 - .018)]
        ring += [(x, y0 + (y1 - y0) * (j + .5) / ny) for j in range(ny) for x in (x0 + .018, x1 - .018)]
        for x, y in ring:
            stud(p, *across(x, y))
    for z in (.10, .21, .32, .43):
        for y in (1.125, 1.835):
            stud(p, *behind(y, z))
    for y in (1.27, 1.44, 1.61):
        for z in (.072, .478):
            stud(p, *behind(y, z))
    q, n = across(-1.6585, 1.018)
    p.box(q + n * .0008, (.030, .009, .003), F['steel'], .001, axes=(Vector((1, 0, 0)), n.cross(Vector((1, 0, 0))).normalized(), n))
    q, n = find(-1.02, .42, False)                # tie-down ring under each flank
    p.revolve([(.022, -.002), (.022, .003), (.017, .006), (0, .006)], F['alloy'], q, n, 20)
    loop = [q + n * .010 + Vector((math.cos(a) * .013, 0, 0)) + n * (math.sin(a) * .013) for a in np.linspace(0, 2 * math.pi, 15)]
    p.tube(loop, .0032, F['steel'], 8, cap=False)


def stud(p, q, n):
    p.revolve([(5.5 * MM, 0), (5.1 * MM, .9 * MM), (0, .9 * MM)], F['steel'], q, n, 8)


def behind(y, z):
    a, b = -1., -3.4
    for _ in range(50):
        m = (a + b) / 2
        if BODY.height(np.array((m, y, z))) < 0:
            a = m
        else:
            b = m
    q = np.array((a, y, z))
    return Vector(q), Vector(BODY.onto(q)[1])


def single_fittings():
    p = Piece(f'{FRAME}__centre')
    q, n = find(.02, .0, True)                    # beacon on the cowl
    p.revolve([(.034, -.004), (.034, .006), (.030, .010)], F['alloy'], q, n, 14 if FAR else 32)
    p.revolve([(.030, .008), (.030, .022), (.026, .036), (.015, .045), (0, .048)], F['red'], q, n, 14 if FAR else 32)
    if not FAR:
        q, n = find(.72, .0, True)                # blade antenna and the navigation puck behind it
        rows = []
        for h, c, w in ((-.004, .085, .0085), (.03, .075, .0075), (.07, .058, .0055), (.088, .047, .004), (.092, .038, .002)):
            sec = K.naca(0, .4, .5 * w / c * 2, 9)
            rows.append([q + Vector((.03 - h * .55 - x * c, h, v * c)) for x, v in sec])
        p.outward(lambda: p.loft(rows, F['white']))
        q, n = find(.53, .0, True)
        p.revolve([(.040, -.004), (.040, .006), (.034, .012), (.015, .0145), (0, .015)], F['white'], q, n, 32)
        q, n = find(1.30, 0., False)              # radio antenna under the belly
        rows = []
        for h, c, w in ((-.004, .080, .008), (.03, .070, .007), (.062, .055, .005), (.070, .044, .002)):
            sec = K.naca(0, .4, .5 * w / c * 2, 9)
            rows.append([q + Vector((.03 - h * .6 - x * c, -h, -v * c)) for x, v in sec])
        p.outward(lambda: p.loft(rows, F['graphite']))
        for z in (-.36, -.18, 0, .18, .36):       # struts across the roof inlet
            x = .40 - .8 * z * z - .045
            base, _ = HULL.onto(np.array((x, 2.5, z)))
            roof, _ = BODY.onto(np.array((x, 2.5, z)))
            rows = []
            for y in (base[1] - .006, roof[1] - .012):
                rows.append([Vector((x + .02 - u * .075, y, z + v * .075)) for u, v in K.naca(0, .4, .13, 8)])
            p.outward(lambda: p.loft(rows, F['alloy']))
    p.done()


def door_fittings(p):
    """Flush handle by the door's aft edge: a dished plate and the paddle in it."""
    q, n = across(-.375, 1.315)
    u = (Vector((1, 0, 0)) - n * n.x).normalized()
    v = n.cross(u)
    p.box(q + u * .062, (.150, .050, .0016), F['graphite'], .0007, axes=(u, v, n), seg=1)
    p.box(q + u * .070 + n * .004, (.108, .024, .0075), F['steel'], .003, axes=(u, v, n))
    p.revolve([(.0085, 0), (.0085, .0024), (.0045, .0024), (.0040, .0010), (0, .0010)], F['steel'], q + u * .004, n, 18)


# ================================================================ ducted fans

TIP, THROAT, SHOULDER = .8720, .8800, 1.05344   # shoulder is the drawn width of the aircraft: never change
# The ring's section is an aerofoil bent round the fan: 755 mm of chord, a bell-mouth lip of 130 mm radius run into the
# throat, its greatest depth a third of the way down, and a trailing edge 6 mm thick.
LIP, EXIT = .160, -.352
CROWN_R, WAIST = .968, .010                     # radius of the lip's highest line; height of the shoulder
SEG = 48 if FAR else 96
HUB_R = .150
JOINT, AFT = .066, -.170                        # heights of the outside's two joints: lip to cowl, cowl to aft ring
_side = curve([(WAIST, SHOULDER), (-.030, 1.0505), (-.080, 1.0395), (-.140, 1.0150), (-.200, .9830), (-.270, .9445), (EXIT + .012, .9048 + .0088), (EXIT, .9088)])
_bore = curve([(-.050, THROAT), (-.075, .8806), (-.110, .8830), (-.180, .8893), (-.260, .8966), (EXIT, .9048)])


def duct_radius(y):
    """Radius of the ring's outside at a height."""
    y = np.asarray(y, float)
    t = np.clip((y - WAIST) / (LIP - WAIST), 0, 1)
    return np.where(y > WAIST, CROWN_R + (SHOULDER - CROWN_R) * np.sqrt(1 - t * t), _side(np.minimum(y, WAIST)))


def bore_radius(y):
    """Radius of the ring's inside at a height, below the lip."""
    return np.where(np.asarray(y, float) > -.050, THROAT, _bore(np.minimum(y, -.050)))


class Ring:
    """The duct's outside as a surface for fairings: height above it and the nearest point, about the fan's axis."""

    f = staticmethod(duct_radius)

    def onto(self, P):
        P = np.asarray(P, float)
        r, a = np.hypot(P[..., 0], P[..., 2]), np.arctan2(P[..., 2], P[..., 0])
        y = np.minimum(P[..., 1], LIP - .004)
        R = self.f(y)
        k = (self.f(y + 1e-4) - self.f(y - 1e-4)) / 2e-4
        n = S.unit(np.stack([np.cos(a), -k, np.sin(a)], -1))
        return np.stack([R * np.cos(a), y, R * np.sin(a)], -1), n

    def height(self, P):
        q, n = self.onto(P)
        return np.sum((np.asarray(P, float) - q) * n, -1)


def turned(p, spans, seams=(), wide=SEAM):
    """Rings about the fan's axis: spans of (finish, [(radius, height)]) listed as `revolve` wants them, with the joint
    lines `seams` (degrees) drawn across them. Every line is a strip of the wall itself, so nothing lies on anything."""
    half = math.degrees(wide / 2 / SHOULDER)
    step = 360 / SEG
    ring = [k * step for k in range(SEG) if not any(abs((k * step - s + 180) % 360 - 180) < .4 * step for s in seams)]
    marks = sorted([(a, None) for a in ring] + [(s + d * half, s if d < 0 else None) for s in seams for d in (-1, 1)])
    at = lambda a, r, y: Vector((math.cos(math.radians(a)) * r, y, -math.sin(math.radians(a)) * r))
    runs, run = [], [marks[0][0]]
    for (a, s), (b, _) in zip(marks, marks[1:] + [(marks[0][0] + 360, None)]):
        if s is not None:
            runs += [(run, False), ([a, b], True)]
            run = [b]
        else:
            run.append(b)
    runs.append((run, False))
    for finish, profile in spans:
        for angles, seam in runs:
            if len(angles) > 1:
                p.grid([[at(a, r, y) for r, y in profile] for a in angles], F['seam' if seam and finish != 'red' else finish])


def heights(*stops):
    """Heights between stops [(y, rows up to the next)]."""
    out = []
    for (a, n), (b, _) in zip(stops, stops[1:]):
        out += list(np.linspace(a, b, n, endpoint=False))
    return out + [stops[-1][0]]


def plate(p, place, wide, high, r, mat, edge='seam', rise=.0009):
    """An access cover: a rounded plate laid on a surface, its joint drawn round it. place(u, v, h) -> point."""
    def loop(inset):
        out, w, h, q = [], wide / 2 - inset, high / 2 - inset, max(r - inset, .001)
        for cu, cv, a0 in ((w - q, h - q, 0), (q - w, h - q, 90), (q - w, q - h, 180), (w - q, q - h, 270)):
            out += [(cu + q * math.cos(math.radians(a0 + a)), cv + q * math.sin(math.radians(a0 + a))) for a in (0, 30, 60, 90)]
        return out
    rows = [[place(u, v, .0003) for u, v in loop(-.0025)], [place(u, v, .0004) for u, v in loop(0)]]
    p.grid(rows, F[edge], close_v=True)
    k = (1.0, .8, .55, .28, 0)
    face = [[place(u * s, v * s, rise) for u, v in loop(.0004)] for s in k]
    p.grid([[place(u, v, .0004) for u, v in loop(0)]] + face, F[mat], close_v=True)


def vane(p, i, turn):
    """One stator, standing on the motor's nacelle and on the bore with a fillet at each end and a bolted shoe at the
    bore. The first is the spar behind the boss: deeper, and it carries the tilt load and the power cable."""
    t = -math.pi / 2 + 2 * math.pi * i / 7
    d, tan = np.array((math.cos(t), 0, math.sin(t))), np.array((-math.sin(t), 0, math.cos(t)))
    spar = i == 0
    chord0, thick0, top, R = (.182, .19, -.078, .024) if spar else (.150, .115, -.084, .018)
    m = 6 if FAR else 10

    def section(s, grow, end=0):
        """Points (height, sideways) of the aerofoil at span share s, grown outward by `grow`."""
        chord, lean = chord0 * (1.04 - .10 * s), math.radians(17 - 9 * s)
        q = K.naca(.05, .45, thick0 * (1.08 - .16 * s), m) * chord
        q[:, 0] -= chord / 2
        e = np.roll(q, -1, 0) - np.roll(q, 1, 0)
        n = np.stack([e[:, 1], -e[:, 0]], 1)
        n /= np.maximum(np.linalg.norm(n, axis=1, keepdims=True), 1e-9)
        if np.sum(n * (q - q.mean(0))) < 0:
            n = -n
        q = q + n * grow
        side = -(q[:, 1] * math.cos(lean) + q[:, 0] * math.sin(lean)) * turn
        down = -(q[:, 0] * math.cos(lean) - q[:, 1] * math.sin(lean))
        return top - chord0 / 2 + down, side

    def ring(s, inner, outer, grow):
        """A ring at `inner` off the nacelle, or `outer` off the bore; in between, by share."""
        y, w = section(s, grow)
        a, b = np.sqrt(HUB_R ** 2 - w ** 2), np.sqrt(bore_radius(y) ** 2 - w ** 2)
        r = a + inner if inner is not None else b - outer if outer is not None else a + (b - a) * s
        return d * r[:, None] + tan * w[:, None] + np.stack([0 * y, y, 0 * y], 1)
    long = THROAT - HUB_R
    off = [0, .12, .38, 1] if not FAR else [0]
    fillet = lambda h: R * (1 - math.sqrt(max(0, 1 - (1 - h) ** 2))) if not FAR else 0
    shoe = 0 if FAR else .0032
    rows = [ring(h * R / long, h * R - (.002 if h == 0 else 0), None, fillet(h)) for h in off]
    rows += [ring(s, None, None, 0) for s in np.linspace(0, 1, 3 if FAR else 5)[1:-1]]
    rows += [ring(1 - h * R / long, None, h * R + shoe - (.002 if h == 0 and FAR else 0), fillet(h)) for h in off[::-1]]
    if not FAR:                                    # the shoe: a plate with a bevelled edge, let into the liner's surface
        rows += [ring(1, None, shoe, R + .007), ring(1, None, shoe - .0008, R + .0085), ring(1, None, -.001, R + .0085)]
    J = len(rows[0])
    finish = 'graphite' if spar else 'liner'
    cut = len(rows) - (0 if FAR else 4)
    p.outward(lambda: (p.grid([[Vector(q) for q in r] for r in rows[:cut + (0 if FAR else 1)]], F[finish], close_v=True),
                       None if FAR else p.grid([[Vector(q) for q in r] for r in rows[cut:]], F['alloy'], close_v=True)), K.g2b(d))
    if not FAR:
        y, w = section(1, R + .0035)
        for j in (round(J * .14), round(J * .36), round(J * .64), round(J * .86)):
            rr = math.sqrt(float(bore_radius(y[j])) ** 2 - w[j] ** 2) - shoe
            p.revolve([(4.2 * MM, 0), (3.8 * MM, 1.6 * MM), (0, 1.6 * MM)], F['steel'], Vector(d * rr + tan * w[j]) + Vector((0, y[j], 0)), Vector(-d), seg=6)


def fan(name, turn):
    """Fixed half of a starboard fan about its own centre; the arm is towards -z."""
    p = Piece(name)
    g = SEAM / 2
    out = lambda ys: [(float(duct_radius(y)), float(y)) for y in ys]
    # outside, bottom to top: closing ring, aft ring, cowl with the rotor-plane line, metal lip over the crown
    lip = [LIP - (LIP - JOINT - g) * (1 - math.sin(a)) for a in np.linspace(0, math.pi / 2, 5 if FAR else 10)]
    lip[-1] = LIP
    line = (WAIST, WAIST + 8 * MM)
    if FAR:
        turned(p, [('white', out(heights((EXIT, 4), (WAIST, 1), (JOINT, 1)))), ('erosion', out([JOINT, *lip[1:]]))])
    else:
        halves, quarters = (0, 60, 120, 180, 240, 300), (45, 135, 225, 315)
        turned(p, [('alloy', out([EXIT, EXIT + .012]))])
        turned(p, [('white', out(heights((EXIT + .012, 4), (AFT - g, 1)))), ('white', out(heights((AFT + g, 5), (line[0], 1)))),
                   ('red', out(line)), ('white', out(heights((line[1], 2), (JOINT - g, 1))))], halves)
        turned(p, [('seam', out([AFT - g, AFT + g])), ('seam', out([JOINT - g, JOINT + g]))])
        turned(p, [('erosion', out(lip))], quarters)
    # inside, top to bottom: the lip's other half, the liner, the band the tips run in, the diffuser at five degrees
    a = np.linspace(0, math.pi / 2, 5 if FAR else 11)
    inner = [(THROAT + (CROWN_R - THROAT) * (1 - math.sin(t)), .040 + (LIP - .040) * math.cos(t)) for t in a]
    k = next(i for i, (r, y) in enumerate(inner) if y < .092)
    turned(p, [('erosion', inner[:k + 1])], () if FAR else quarters)
    turned(p, [('liner', inner[k:]), ('carbon', [(THROAT, .040), (THROAT, -.036)]),
               ('liner', [(THROAT, -.036)] + [(float(bore_radius(y)), y) for y in (heights((-.050, 2), (EXIT, 1)) if FAR else heights((-.050, 6), (EXIT, 1)))]),
               ('alloy', [(float(bore_radius(EXIT)), EXIT), (float(duct_radius(EXIT)), EXIT)])])
    for i in range(7):
        vane(p, i, turn)
    # centre body: motor can with cooling fins above the vanes, its nacelle between them, a bolted tail cone
    seg = 24 if FAR else 56
    p.revolve([(HUB_R, -.074), (.140, -.068), (.130, -.066), (.130, -.048), (.134, -.046), (.134, -.038), (.126, -.034), (.060, -.034)], F['alloy'], seg=seg)
    p.revolve([(HUB_R, -.262), (HUB_R, -.074)], F['graphite'], seg=seg)
    p.revolve([(0, -.408), (.014, -.407), (.045, -.396), (.082, -.368), (.114, -.328), (.138, -.286), (.146, -.271), (.143, -.268)], F['white'], seg=seg)
    p.revolve([(.143, -.268), (.143, -.262), (HUB_R, -.262)], F['shade'], seg=seg)      # cooling air leaves here
    ring = Ring()
    if not FAR:
        for i in range(40):
            t = 2 * math.pi * i / 40
            d, tan = Vector((math.cos(t), 0, math.sin(t))), Vector((-math.sin(t), 0, math.cos(t)))
            p.box(d * .1345 + Vector((0, -.057, 0)), (.011, .016, .0032), F['alloy'], axes=(d, Vector((0, 1, 0)), tan))
        for i in range(12):
            t = 2 * math.pi * (i + .5) / 12
            d = Vector((math.cos(t), 0, math.sin(t)))
            stud(p, d * .1425 + Vector((0, -.2775, 0)), (d * .8 + Vector((0, -.6, 0))).normalized())
        # fasteners along the outside's joints, clear of the boss's fairing
        for y, count in ((AFT - .015, 60), (AFT + .015, 60), (JOINT - .014, 72)):
            for i in range(count):
                t = 2 * math.pi * (i + .5) / count
                q, n = ring.onto(np.array((math.cos(t), y, math.sin(t))))
                if abs(q[0]) > .26 or q[2] > 0 or y < -.16:
                    stud(p, Vector(q), Vector(n))
        # covers on the outboard side: actuator cable and inspection
        for t0, y0, wide, high in ((62, -.075, .150, .088), (118, -.075, .110, .088)):
            def place(u, v, h, t0=math.radians(t0), y0=y0):
                r = float(duct_radius(y0))
                a = t0 - u / r
                q, n = ring.onto(np.array((math.cos(a), y0 + v, math.sin(a))))
                return Vector(q + n * h)
            plate(p, place, wide, high, .016, 'white')
            for u in (-1, 1):
                for v in (-1, 1):
                    q, r = place(u * (wide / 2 - .012), v * (high / 2 - .012), .0008), place(u * (wide / 2 - .012), v * (high / 2 - .012), .01)
                    stud(p, q, (r - q).normalized())
    # boss: a cone from the ring's skin in to a flange, faired into the skin
    zf = REACH - .044                              # flange face, 4 mm from the housing's nose
    n = 16 if FAR else 40
    rows = []
    for z in np.concatenate([np.linspace(.95, 1.10, 16), np.linspace(1.12, zf - .012, 6)]):
        s = np.clip((zf - .012 - z) / (zf - .012 - SHOULDER), 0, 1.4)
        rx, ry = .081 + .050 * s ** 1.6, .081 + .012 * s ** 1.6
        rows.append([(rx * math.cos(t), ry * math.sin(t) - .004 * s, -z) for t in np.linspace(0, 2 * math.pi, n, endpoint=False)])
    rows = strands(rows)
    fillet, top = fair(rows, ring, .028, .060, 3 if FAR else 7, lambda q: 1 - .85 * smooth((q[:, 1] - .01) / .075))
    lay(p, fillet, F['white'], False)
    lay(p, follow(rows, top, 2 if FAR else 5), F['white'], False)
    ax = Vector((0, 0, -1))
    p.revolve([(.081, 0), (.091, .001), (.093, .003), (.093, .011), (.091, .013), (.050, .013)], F['alloy'], (0, 0, -(zf - .013)), ax, SEG // 2)
    p.revolve([(.041, .013), (.041, .050)], F['titanium'], (0, 0, -(zf - .013)), ax, 16 if FAR else 36)
    if not FAR:
        p.revolve([(.050, .013), (.050, .0185), (.041, .021)], F['titanium'], (0, 0, -(zf - .013)), ax, 36)
        p.bolts((0, 0, -zf), ax, .0735, 12, 6.6 * MM, F['steel'], phase=math.radians(15))
        # the tab that meets the housing's stops
        a = math.radians(TAB)
        r, q = Vector((math.cos(a), math.sin(a), 0)), Vector((-math.sin(a), math.cos(a), 0))
        p.box(Vector((0, 0, -(zf + .0075))) + r * .0875, (.012, .014, .022), F['steel'], .0016, axes=(r, q, ax))
        # drain holes above the trailing edge
        for i in range(6):
            t = math.pi / 6 + 2 * math.pi * i / 6
            q, nn = ring.onto(np.array((math.cos(t), EXIT + .030, math.sin(t))))
            p.revolve([(.0042, .0006), (0, .0006)], F['shade'], Vector(q), Vector(nn), 10)
    p.done(move=HINGE['front'] if '_FR' in name else HINGE['rear'])


TAB = 194 - 14.5        # at rest (rotors up); 90 degrees of tilt later it stands by the other stop


def rotor():
    """Turning half of a fan, counter-clockwise from above, about its own centre (node Prop_FR)."""
    at = HINGE['front']
    hub = Piece('AeroDTExport_04_Prop_FR__hub')
    seg = 24 if FAR else 48
    y0 = .012
    spin = [(.142 * math.cos(t) ** .74, y0 + .030 + .110 * math.sin(t)) for t in np.linspace(0, math.pi / 2 - .03, 6 if FAR else 11)] + [(0, y0 + .140)]
    hub.revolve([(0, y0 - .040), (.132, y0 - .040), (.139, y0 - .036), (.142, y0 - .028)], F['alloy'], seg=seg)
    hub.revolve([(.142, y0 - .028), (.142, y0 + .030)], F['graphite'], seg=seg)
    hub.revolve(spin, F['white'], seg=seg)
    if not FAR:
        hub.revolve([(.1428, y0 + .0285), (.1428, y0 + .0315)], F['seam'], seg=seg)
    blades = Piece('AeroDTExport_04_Prop_FR__blades')
    for k in range(5):
        az = 2 * math.pi * k / 5
        blades.outward(lambda: K.blade(blades, F['carbon'], F['marking'], .128, TIP, turn=1, azimuth=az, centre=(0, y0, 0),
                chord=lambda s: (.146 - .058 * s) * (1 - .30 * max(0, (s - .95) / .05) ** 2) * (.50 + .50 * float(smooth((s - .13) / .30))),
                twist=lambda s: 16 + 25 * max(0, 1 - s) ** 1.35 / (1 - .17) ** 1.35,
                thick=lambda s: .095 + .30 * max(0, (.36 - s) / .36) ** 1.5, shank=(.0265, .185, .43),
                stations=9 if FAR else 18, n=6 if FAR else 11, cap_from=.955))
        if FAR:
            continue
        d = Vector((math.cos(az), 0, -math.sin(az)))
        o = Vector((0, y0, 0))
        hub.revolve([(.020, 0), (.0425, 0), (.0425, .010), (.0365, .015), (.0365, .030), (.0335, .034), (.0265, .035)], F['alloy'], o + d * .136, d, 24)
        hub.bolts(o + d * .146, d, .0393, 8, 3.6 * MM, F['steel'])
        hub.revolve([(.0275, 0), (.0275, .006), (.0262, .007), (.004, .0072)], F['rubber'], o + d * .170, d, 20)
    if not FAR:
        for i in range(10):
            t = 2 * math.pi * (i + .5) / 10
            d = Vector((math.cos(t), 0, math.sin(t)))
            stud(hub, d * .1421 + Vector((0, y0 + .020, 0)), d)
    hub.done(move=at)
    blades.done(move=at)


# ================================================================ occlusion

def shade_vertices(objects, reach=.30, rays=72, low=.50):
    """Ambient occlusion into a colour per vertex: cast rays, no renderer, the same numbers every time."""
    solid = [o for o in objects if not all(m.name == 'AirTaxi_Glass' for m in o.data.materials)]
    V, T = [], []
    for o in solid:
        glass = {i for i, m in enumerate(o.data.materials) if m.name == 'AirTaxi_Glass'}
        base = len(V)
        V += [v.co.copy() for v in o.data.vertices]
        T += [tuple(base + i for i in q.vertices) for q in o.data.polygons if q.material_index not in glass]
    tree = BVHTree.FromPolygons(V, T, epsilon=0)
    k = np.arange(rays) + .5
    z = np.sqrt(1 - k / rays)                       # cosine weighted
    a = math.pi * (1 + math.sqrt(5)) * k
    dirs = np.stack([np.sqrt(1 - z * z) * np.cos(a), np.sqrt(1 - z * z) * np.sin(a), z], 1)
    for o in objects:
        me = o.data
        n = np.zeros((len(me.vertices), 3))
        corner = np.empty(len(me.loops) * 3, 'f')
        me.corner_normals.foreach_get('vector', corner)
        loops = np.empty(len(me.loops), 'i')
        me.loops.foreach_get('vertex_index', loops)
        # a colour per corner: a sharp edge has a light side and a dark side
        P = np.array([v.co for v in me.vertices])
        corner = corner.reshape(-1, 3)
        keys, back = np.unique(np.column_stack([loops, np.round(corner * 20).astype(int)]), axis=0, return_inverse=True)
        back = back.reshape(-1)
        N = np.zeros((len(keys), 3))
        np.add.at(N, back, corner)
        N = S.unit(N)
        shade = np.ones(len(keys))
        for i, (vi, nn) in enumerate(zip(keys[:, 0], N)):
            t = S.unit(np.cross(nn, (1, 0, 0) if abs(nn[0]) < .7 else (0, 0, 1)))
            w = dirs @ np.stack([t, np.cross(nn, t), nn])
            at = Vector(P[vi] + nn * .0012)
            hit = 0.
            for q in w:
                h = tree.ray_cast(at, Vector(q), reach)
                # a face met from behind: this point is hidden inside another part, and a dark corner there would
                # smudge the triangles that come out from under it
                if h[0] is not None and h[1].dot(Vector(q)) < 0:
                    hit += (1 - h[3] / reach) ** .7
            shade[i] = low + (1 - low) * (1 - hit / rays) ** 1.1
        layer = me.color_attributes.new('Color', 'BYTE_COLOR', 'CORNER')
        me.color_attributes.active_color = layer
        c = shade[back]
        rgba = np.ones((len(me.loops), 4), 'f')
        rgba[:, :3] = c[:, None]
        layer.data.foreach_set('color', rgba.ravel())


# ================================================================ build

def build():
    xy, tri, at, _, frame, doors, panes = skin()
    lining(frame, doors)
    for side, tag, node in ((1, 'S', DOOR_S), (-1, 'P', DOOR_P)):
        soup_object(f'{FRAME}__skin_{tag}', frame[side], side < 0)
        soup_object(f'{FRAME}__glass_{tag}', panes[side], side < 0)
        soup_object(f'{node}__panel', doors[side], side < 0)
        if not FAR:
            p = Piece(f'{node}__handle')
            door_fittings(p)
            p.done(side < 0)
    both('arms', arms, 40)
    both('housings', housings)
    both('skid', skid)
    both('fittings', fittings)
    single_fittings()
    fin()
    fan('AeroDTExport_03_Shroud_FR__fan', 1)
    fan('AeroDTExport_07_Shroud_RR__fan', -1)
    rotor()


if __name__ == '__main__':
    build()
    count = K.triangles()
    print('TRIANGLES', sum(count.values()), {k: v for k, v in sorted(count.items())})
    if 'quick' not in ARGS:
        shade_vertices(OBJECTS, rays=24 if FAR else 72)
    K.export(OUT)
