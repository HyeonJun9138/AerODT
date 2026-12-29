"""The X-57's airframe, propulsion and landing gear for the flown model, modelled part by part.

    blender -b -t 1 --factory-startup -P x57_parts.py -- OUT_FOLDER [--shots FOLDER] [--no-bake]

Writes parts.glb (near) and parts_far.glb (far and compact) with one node to a part, named <rig node>__<part>, and one
primitive to a finish. Everything stands in the flight model's metres in the authored (cruise) pose. Port parts are not
modelled: build_x57_airframe.py mirrors the starboard ones. The cabin is in x57_cabin.py, the surfaces in x57_shapes.py.
"""
import json
import math
import sys
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
from x57_shapes import LINES, Geo, Hull, inside, lip, patch, refined, rounded, spline, unit  # noqa: E402

TIP_HINGE = np.array([.8199, 1.2328, 4.8191])
TIP_HUB = np.array([1.4219, 1.2328, 4.8191])
LENGTH_HALF = 4.350027
SPAN_HALF = 5.4938265                               # the recorded box: half the span over the tip blades, less the hub's rounding
PODS = {6: (1.4688, .8882), 5: (1.4185, 1.4643), 4: (1.4688, 2.0404), 3: (1.3808, 2.6165), 2: (1.4313, 3.1925), 1: (1.3419, 3.7686)}
POD_Y = 1.0989
AILERON = np.array([.7183, 1.1489])                  # x, y of its hinge line
ELEVATOR = np.array([-3.8791, .6663])
RUDDER_X = -3.8791
RIB = 4.575                                         # the wing's tip rib; the nacelle's side is at 4.642
SCALE = (1., .55)                                   # hull parameters to metres, near enough for meshing
HULL = Hull()
clip = np.clip


def ab(xy):
    return HULL.side(xy)


def seam(loop, wide=.0035):
    """A closed panel line: (outer, inner) outlines."""
    return loop, HULL.inset(loop, wide)


def dense(loop, step=.03):
    return refined(np.asarray(loop) * SCALE, step) / SCALE


# ---------------------------------------------------------------- the hull's openings, seams and paint

def outlines():
    o = {}
    o['windshield'] = HULL.plan(rounded([(3.155, .0275, .004), (3.115, .19, .06), (2.935, .372, .03), (2.475, .392, .035), (2.425, .24, .10), (2.415, .0275, .004)], .03, .035))
    o['window'] = ab(rounded([(2.06, .905), (2.80, .885, .03), (2.795, .945, .03), (2.395, 1.118, .06), (2.06, 1.150)], .045, .035))
    o['door'] = ab(rounded([(1.262, .812), (1.945, .812), (1.945, 1.212), (1.300, 1.212, .06), (1.262, 1.165, .05)], .05, .035))
    o['door_window'] = ab(rounded([(1.345, .925), (1.865, .905), (1.865, 1.158), (1.345, 1.158)], .055, .035))
    side = [(4.02, .505), (3.6, .555), (3.0, .615), (2.2, .668), (1.2, .698), (.2, .706), (-1.0, .716), (-2.2, .742), (-3.2, .775), (-3.86, .802)]
    wide = [.004, .010, .017, .025, .034, .040, .044, .046, .046, .046]
    low = [(x, y - w) for (x, y), w in zip(side, wide)]
    o['stripe'] = ab(refined(np.array(side + low[::-1]), .10))
    fine = [(x, y - w - .012) for (x, y), w in zip(side, wide)]
    finer = [(x, y - .006) for x, y in fine]
    o['pin'] = ab(refined(np.array(fine[1:] + finer[1:][::-1]), .10))
    o['glare'] = HULL.plan(refined(np.array([(3.215, .0), (3.18, .16), (3.115, .285), (3.20, .29), (3.42, .235), (3.66, .15), (3.75, .07), (3.765, .0)]), .05))
    o['nose_hatch'] = HULL.plan(rounded([(3.33, .10), (3.33, .335), (3.72, .245), (3.72, .10)], .03, .04))
    o['battery_hatch'] = ab(rounded([(-.25, .47), (.42, .47), (.42, .665), (-.25, .665)], .03, .05))
    o['tail_hatch'] = ab(rounded([(-2.30, .50), (-1.86, .455), (-1.86, .66), (-2.30, .665)], .03, .05))
    o['wheel_bay'] = HULL.plan(rounded([(3.205, .0, .001), (3.205, .085), (3.545, .075), (3.545, .0, .001)], .02, .03), below=True)
    o['exit'] = [ab(rounded([(-.62 - k * .055, .50), (-.595 - k * .055, .50), (-.575 - k * .055, .63), (-.60 - k * .055, .63)], .008, .03)) for k in range(4)]
    o['inlet'] = ab(refined(np.array([(.98, .5675), (.93, .5600), (.85, .5450), (.78, .5180), (.75, .4950), (.70, .4950), (.70, .6400), (.75, .6400), (.78, .6170), (.85, .5900), (.93, .5750)]), .03))
    return o


def hull(level):
    """Skin with its openings; glass and doors separately. level 0 near, 1 far, 2 compact."""
    o, skin = outlines(), Geo()
    fine = level == 0
    doors = [HULL.inset(o['door'], .0045)]
    seams = [seam(dense(o[k], .06)) for k in ('nose_hatch', 'battery_hatch', 'tail_hatch')] if fine else []
    joints = []
    if fine:                                         # frames where the shell is spliced: nose cap and tail cone
        for x in (3.86, -2.62):
            a = float(HULL.a_of(x))
            joints.append(np.array([(a, b) for b in np.linspace(0, math.pi, 40)] + [(a + .003, b) for b in np.linspace(math.pi, 0, 40)]))
    paint = [('slate', o['stripe'])] + ([('slate', o['pin'])] if level < 2 else []) + ([('matte', o['glare'])] if level < 2 else [])
    holes = [o['windshield'], o['window'], o['door'], o['wheel_bay'], o['inlet'], *o['exit']] if fine else []
    glass = [o['windshield'], o['window'], o['door_window']]
    loops = holes + [q for pair in seams for q in pair] + joints + [q for _, q in paint] + ([] if fine else glass)

    def finish(q):
        out = np.full(len(q), 'white', object)
        for name, loop in paint:
            out[inside(loop, q)] = name
        for a, b in seams:
            out[inside(a, q) & ~inside(b, q)] = 'seam'
        for j in joints:
            out[inside(j, q)] = 'seam'
        for h in holes:
            out[inside(h, q)] = ''
        if not fine:
            for g in glass:
                out[inside(g, q)] = 'screen'
        return out
    n, m = ((66, 34), (30, 17), (16, 10))[level]
    x = np.linspace(HULL.a[0], HULL.a[-1], n)
    ends = np.concatenate([HULL.a[0] + np.array([0, .004, .015, .035, .065]), HULL.a[-1] - np.array([.10, .06, .03, .012, .003, 0])]) if level < 2 else [HULL.a[0], HULL.a[0] + .03, HULL.a[-1] - .04, HULL.a[-1]]
    rows = np.unique(np.concatenate([ends, x[(x > max(ends[:len(ends) // 2]) + .02) & (x < min(ends[len(ends) // 2:]) - .02)]]))
    patch(skin, HULL, rows, np.linspace(0, math.pi, m), loops, finish, SCALE)
    if not fine:
        return skin, Geo(), Geo(), Geo()
    glazing, panel, pane = Geo(), Geo(), Geo()
    for key in ('windshield', 'window'):
        window(skin, glazing, o[key])
    # doorway: jamb and its seal
    lip(skin, 'white', HULL, o['door'], 0, .012)
    lip(skin, 'rubber', HULL, o['door'], .012, .031, into=.010)
    door(panel, pane, doors[0], o['door_window'])
    # nose wheel bay: walls, roof
    bay = dense(o['wheel_bay'], .03)
    top = HULL(bay)[0]
    roof = np.column_stack([top[:, 0], np.full(len(top), .455), top[:, 2]])
    keep = top[:, 2] > 1e-4
    skin.grid('shade', [top, roof], outward=('to', top.mean(0) * (1, 1, 0)), close_v=True)
    skin.fan('shade', roof, (0, -1, 0))
    del keep
    # cooling: a flush ramp inlet each side, four louvres behind the battery bay
    ramp(skin, o['inlet'])
    for e in o['exit']:
        lip(skin, 'white', HULL, e, 0, .016)
        patch(skin, HULL, np.linspace(e[:, 0].min(), e[:, 0].max(), 3), np.linspace(e[:, 1].min(), e[:, 1].max(), 5), [e],
              lambda q, e=e: np.where(inside(e, q), 'shade', ''), SCALE, depth=.016)
    return skin, glazing, panel, pane


def window(skin, glass, loop, depth=.004):
    """A pane set just under the skin on a black seal, and the reveal seen from the cabin."""
    bed = HULL.inset(loop, .0025)
    inner = HULL.inset(loop, .013)
    lip(skin, 'white', HULL, loop, 0, depth, again=bed, into=0)
    box = lambda q, n: np.linspace(q[:, 0].min(), q[:, 0].max(), n), lambda q, n: np.linspace(q[:, 1].min(), q[:, 1].max(), n)
    size = np.ptp(loop, axis=0) * SCALE
    n, m = (max(4, int(round(s / .06))) for s in size)
    patch(skin, HULL, box[0](loop, n), box[1](loop, m), [bed, inner], lambda q: np.where(inside(bed, q) & ~inside(inner, q), 'rubber', ''), SCALE, depth=depth - .0012)
    patch(glass, HULL, box[0](loop, n), box[1](loop, m), [bed], lambda q: np.where(inside(bed, q), 'glass', ''), SCALE, depth=depth)
    patch(skin, HULL, box[0](loop, n), box[1](loop, m), [bed, inner], lambda q: np.where(inside(bed, q) & ~inside(inner, q), 'rubber', ''), SCALE, depth=depth + .003, turn=True)
    lip(skin, 'trim', HULL, inner, depth, .031, again=loop)


def door(panel, pane, edge, light):
    """The boarding door: outer and inner skin, thickness, window, handle, hinge knuckles."""
    n = np.linspace(edge[:, 0].min(), edge[:, 0].max(), 13), np.linspace(edge[:, 1].min(), edge[:, 1].max(), 9)
    handle = ab(rounded([(1.30, .846), (1.42, .846), (1.42, .884), (1.30, .884)], .012, .03))
    ring = lambda q: inside(edge, q) & ~inside(light, q)
    patch(panel, HULL, *n, [edge, light, handle], lambda q: np.where(ring(q), np.where(inside(handle, q), '', 'white'), ''), SCALE)
    patch(panel, HULL, *n, [edge, light], lambda q: np.where(ring(q), 'liner', ''), SCALE, depth=.028, turn=True)
    lip(panel, 'white', HULL, edge, 0, .012, face=-1)
    lip(panel, 'dark', HULL, edge, .012, .028, face=-1)
    window(panel, pane, light)
    lip(panel, 'alloy', HULL, handle, 0, .008)
    patch(panel, HULL, np.linspace(handle[:, 0].min(), handle[:, 0].max(), 3), np.linspace(handle[:, 1].min(), handle[:, 1].max(), 3), [handle],
          lambda q: np.where(inside(handle, q), 'alloy', ''), SCALE, depth=.008)
    p, nrm = HULL(ab([(1.36, .865)]), .003)
    panel.box('steel', p[0], (.085, .014, .006), frame_on(nrm[0]), .0025)
    # inside: pull, latch, arm rest
    p, nrm = HULL(ab([(1.60, .868)]), .040)
    panel.box('trim', p[0], (.36, .030, .024), frame_on(nrm[0]), .008)
    p, nrm = HULL(ab([(1.40, .895)]), .034)
    panel.box('alloy', p[0], (.07, .012, .010), frame_on(nrm[0]), .003)
    for y in (.90, 1.13):                                # goose-neck hinges: knuckle on the pivot line x 1.95, z .63
        z = float(HULL.half_width(1.925, y)[0])
        panel.revolve('alloy', [(0, -.016), (.0085, -.016), (.0085, .016), (0, .016)], (1.95, y, .63), (0, 1, 0), 12)
        panel.box('alloy', (1.925, y, (z + .63) / 2 + .002), (.030, .022, .63 - z + .014), None, .003)


def frame_on(normal, along=(1, 0, 0)):
    """Axes of a block lying on a surface: along, across, out."""
    n = unit(np.asarray(normal, float))
    a = unit(np.asarray(along, float) - n * np.dot(along, n))
    return np.array([a, np.cross(n, a), n])


def ramp(skin, loop):
    """A flush inlet: the floor falls from the skin at the front to 30 mm at the back, where the duct starts."""
    x0, x1 = .98, .70
    half = lambda x: .985 * np.interp(x, [.70, .75, .78, .85, .93, .98], [.0725, .0725, .0495, .0225, .0075, 0.])
    rows, edges = [], ([], [])
    for x in np.linspace(x0, x1, 15):
        q = ab([(x, .5675 + half(x) * t) for t in np.linspace(-1, 1, 5)])
        d = .032 * ((x0 - x) / (x0 - x1)) ** 1.15
        rows.append(HULL(q, d)[0])
        for k, e in ((0, edges[0]), (-1, edges[1])):
            e.append((HULL(q[[k]], 0)[0][0], rows[-1][k]))
    out = HULL(ab([(.85, .5675)]))[1][0]
    skin.grid('white', rows, outward=out)
    middle = np.array(rows)[8].mean(0)
    for e in edges:
        skin.grid('white', np.array(e), outward=('to', middle))
    skin.grid('shade', np.array([HULL(ab([(x1 + .0005, .5675 + half(x1) * t) for t in np.linspace(-1, 1, 5)]), d)[0] for d in (0, .032)]), outward=(1, 0, 0))


# ---------------------------------------------------------------- wing

_st = np.array(LINES['wing']['stations'])
_fit = [np.polyfit(_st[:, 0], _st[:, k], 1) for k in (1, 2, 3, 4)]                     # LE x, y, TE x, y against z
_s = np.concatenate([[0], LINES['wing']['x'], [1]])
_u, _l = (np.concatenate([[0], LINES['wing'][k], [0]]) for k in ('upper', 'lower'))


def _soft(v):
    w = v.copy()
    for _ in range(3):
        w[2:-2] = (w[1:-3] + 2 * w[2:-2] + w[3:-1]) / 4
    return w


_u, _l = _soft(_u), _soft(_l)
_fine = .5 - .5 * np.cos(np.linspace(0, math.pi, 241))
_uf, _lf = (np.sign(v[5]) * np.interp(np.sqrt(_fine), np.sqrt(_s), np.abs(v)) if False else np.interp(np.sqrt(_fine), np.sqrt(_s), v) for v in (_u, _l))
_uf[-1], _lf[-1] = .0016, -.0016


def section(z):
    """Dense upper and lower lines of the wing at z, leading edge first: (x, y) arrays."""
    le = np.array([np.polyval(_fit[0], z), np.polyval(_fit[1], z)])
    te = np.array([np.polyval(_fit[2], z), np.polyval(_fit[3], z)])
    c = np.linalg.norm(te - le)
    e = (te - le) / c
    n = np.array([e[1], -e[0]])
    n = n * np.sign(n[1])
    base = le + np.outer(_fine * c, e)
    return base + np.outer(_uf * c, n), base + np.outer(_lf * c, n)


def at_x(line, x):
    return np.interp(-np.asarray(x), -line[:, 0], line[:, 1])


def spread(x0, x1, n, tight0=False, tight1=False):
    t = np.linspace(0, 1, n)
    if tight0 and tight1:
        t = .5 - .5 * np.cos(math.pi * t)
    elif tight0:
        t = 1 - np.cos(math.pi / 2 * t)
    elif tight1:
        t = np.sin(math.pi / 2 * t)
    return x0 + (x1 - x0) * t


UP_LIP, LOW_LIP, WALL = .703, .757, .806                                                # chordwise stations of the coves


def fixed_line(z, n=26, cove=True):
    """The fixed wing's skin at z from the upper lip round the leading edge to the lower lip (whole section without a cove)."""
    up, low = section(z)
    lex = up[0, 0]
    x0, x1 = (UP_LIP, LOW_LIP) if cove else (up[-1, 0], low[-1, 0])
    xu, xl = spread(x0, lex, n, tight1=True)[:-1], spread(lex, x1, n, tight0=True)
    # near the nose, equal steps of the root of the distance keep the round round
    a = np.column_stack([xu, at_x(up, xu)])
    b = np.column_stack([xl, at_x(low, xl)])
    b[0] = up[0]
    return np.concatenate([a, b])


def swollen(z, n):
    """The last bay before the tip rib, where the thin wing thickens to take the trunnion's round flange."""
    q = fixed_line(z, n, False).copy()
    up, low = section(z)
    t = clip((z - 4.464) / (RIB - 4.470), 0, 1)
    t = t * t * (3 - 2 * t)
    middle = (at_x(up, q[:, 0]) + at_x(low, q[:, 0])) / 2
    q[:, 1] += np.sign(q[:, 1] - middle) * .0235 * t * np.exp(-((q[:, 0] - TIP_HINGE[0]) / .066) ** 2)
    return q


def cove_line(z):
    """Inside of the cove: under the upper lip, along the slot, down the rear spar."""
    up, low = section(z)
    u = np.array([UP_LIP, at_x(up, UP_LIP)])
    r = np.linalg.norm(u - AILERON) - .0028
    t0 = math.atan2(u[1] - AILERON[1], u[0] - AILERON[0])
    t1 = math.acos((WALL - AILERON[0]) / r) if WALL - AILERON[0] < r else .5
    arc = [AILERON + r * np.array([math.cos(t), math.sin(t)]) for t in np.linspace(t0, t1, 7)]
    return np.array(arc), np.array([arc[-1], (WALL, at_x(low, WALL) + .0025), (LOW_LIP, at_x(low, LOW_LIP) + .0025), (LOW_LIP, at_x(low, LOW_LIP))]), u


def mover_line(z, n=16):
    """The flap's or aileron's outline: trailing edge, upper side, nose arc about the hinge, lower side, trailing edge."""
    up, low = section(z)
    u = np.array([UP_LIP, at_x(up, UP_LIP)])
    r = np.linalg.norm(u - AILERON) - .0048
    arc = lambda x: AILERON[1] + np.sqrt(np.maximum(r * r - (x - AILERON[0]) ** 2, 0))
    x = spread(up[-1, 0], .752, n)
    top = np.column_stack([x, np.where(x > .655, np.minimum(at_x(up, x), arc(x)), at_x(up, x))])
    foot = np.array([.722, at_x(low, .722)])
    head = top[-1]
    nose = [head + (np.array([.766, (head[1] + foot[1]) / 2 + .006]) - head) * 2 * t * (1 - t) * 1.0 + (foot - head) * t * t for t in np.linspace(0, 1, 9)[1:]]
    x = spread(.722, low[-1, 0], 8)[1:]
    return np.concatenate([top, nose, np.column_stack([x, at_x(low, x)])]), len(top) - 1


def solid(geo, finish, lines, zs, seams=(), ends=(True, True), breaks=()):
    """Skin through section lines (one list of (x, y) per z). seams: span intervals drawn as panel lines. ends: closed or not.
    breaks: point indices where the surface has an edge."""
    P = np.array([[(x, y, z) for x, y in line] for line, z in zip(lines, zs)])
    cuts = [0, *breaks, P.shape[1] - 1]
    label = ['seam' if any(a <= (z0 + z1) / 2 <= b for a, b in seams) else finish for z0, z1 in zip(zs, zs[1:])]
    for a, b in zip(cuts, cuts[1:]):
        Q = P[:, a:b + 1]
        N = np.cross(np.gradient(Q, axis=0), np.gradient(Q, axis=1))
        N = unit(N)
        ref = Q - np.array([P[..., 0].mean(), P[..., 1].mean(), 0]) * (1, 1, 0)
        ref[..., 2] = 0
        if np.sum(N * ref) < 0:
            N = -N
        geo.cells(np.repeat(np.array(label, object)[:, None], b - a, 1), Q, N)
    for on, row, s in ((ends[0], P[0], -1), (ends[1], P[-1], 1)):
        if on:
            web(geo, finish, row, s)
    return P


def web(geo, finish, ring, side):
    """The flat end of a section, filled by ear clipping (sections are simple outlines)."""
    from mathutils.geometry import tessellate_polygon
    from mathutils import Vector
    tri = tessellate_polygon([[Vector((p[0], p[1], 0)) for p in ring]])
    return geo.add(finish, ring, np.tile((0, 0, float(side)), (len(ring), 1)), np.array([tuple(t) for t in tri]))


def wing(level):
    """Fixed wing with flap and aileron coves, the flap, the fillet to the body, probes and joints. Returns (static, aileron)."""
    static, aileron = Geo(), Geo()
    n = (26, 12, 7)[level]
    if level:
        zs = [.40, 1.65, 4.452, RIB] if level == 1 else [.40, RIB]
        solid(static, 'white', [fixed_line(z, n, False) for z in zs], zs, ends=(False, True))
        return static, aileron
    hinge = lambda a, b: [a, a + .003]
    root = np.linspace(.28, .640, 7)
    solid(static, 'white', [fixed_line(z, n, False) for z in root], root, ends=(False, False))
    # behind the coves' ends the section goes on to the trailing edge: ribs
    for z, s in ((.640, 1), (4.464, -1)):
        whole = fixed_line(z, n, False)
        rib = np.concatenate([[(WALL, at_x(section(z)[0], WALL))], [p for p in whole[:n] if p[0] < WALL][::-1], [p for p in whole[n:] if p[0] < WALL][::-1], [(WALL, at_x(section(z)[1], WALL))]])
        web(static, 'white', np.column_stack([rib, np.full(len(rib), z)]), s)
    marks = [1.175, 1.752, 2.328, 2.905, 3.481, 4.10]
    zs = sorted({.640, 4.464, 1.655, *[z for m in marks for z in (m, m + .003)]})
    solid(static, 'white', [fixed_line(z, n) for z in zs], zs, [(m, m + .003) for m in marks], (False, False))
    for lines in zip(*[cove_line(z)[:2] for z in (.640, 4.464)]):
        P = np.array([[(x, y, z) for x, y in line] for line, z in zip(lines, (.640, 4.464))])
        static.grid('dark', P, outward=(-1, -.6, 0))
    lipz = [(lambda q, u: [(u[0], u[1], z), (q[0][0], q[0][1], z)])(cove_line(z)[0], cove_line(z)[2]) for z in (.640, 4.464)]
    static.grid('white', lipz, outward=(-1, 0, 0))
    tip = [4.464, 4.482, 4.500, 4.503, 4.520, 4.540, 4.560, RIB]
    solid(static, 'white', [swollen(z, n) for z in tip], tip, [(4.500, 4.503)], (False, True))
    # flap (drawn closed) and aileron
    for geo, z0, z1, cuts in ((static, .648, 1.642, (1.146,)), (aileron, 1.652, 4.452, (2.60, 3.55))):
        zs = sorted({z0, z1, *cuts, *[c + .0025 for c in cuts]}) if geo is aileron else [z0, z1]
        line, brk = mover_line(z0)
        solid(geo, 'white', [mover_line(z)[0] for z in zs], zs, [(c, c + .0025) for c in cuts] if geo is aileron else (), (True, True), (brk,))
        ends = [[(*mover_line(z)[0][0], z), (*mover_line(z)[0][-1], z)] for z in (z0, z1)]
        geo.grid('white', ends, outward=(-1, 0, 0))
    # aileron trim tab line and static wicks
    for z in (3.70, 3.98, 4.26):
        up, low = section(z)
        aileron.tube('dark', [(up[-1, 0] + .012, up[-1, 1] + .001, z), (up[-1, 0] - .035, up[-1, 1] - .003, z)], .0014, 5)
    fillet(static)
    # pitot-static boom under the outer wing, stall vane, inspection covers, fuel-free: battery cable access
    low = section(4.22)[1]
    x = .905
    y = float(at_x(low, x))
    static.loft('white', [[(x + dx * s + .055 * (1 - s), y + .006 - .050 * (1 - s), 4.22 + dz) for dx, dz in ellipse(.040 - .012 * (1 - s), .006, 14)] for s in (1, .66, .33, 0)], caps=False)
    static.tube('steel', [(x + .010, y - .046, 4.22), (x + .20, y - .046, 4.22), (x + .29, y - .046, 4.22), (x + .335, y - .046, 4.22)], [.0085, .0085, .0060, .0052], 12)
    static.revolve('shade', [(.0036, 0), (0, 0)], (x + .3353, y - .046, 4.22), (1, 0, 0), 10, turn=True)
    for px, pz in ((1.02, 1.06), (1.0, 1.66), (.98, 2.22), (.97, 2.80), (.95, 3.38), (.94, 4.03)):
        low = section(pz)[1]
        q = np.array([(px + .042 * math.cos(t), pz + .042 * math.sin(t)) for t in np.linspace(0, 2 * math.pi, 20, endpoint=False)])
        ring = np.array([(a, float(at_x(section(b)[1], a)), b) for a, b in q])
        tilt = unit(np.array([(at_x(low, px + .03) - at_x(low, px - .03)) / .06, -1, 0]))
        rows = [ring - tilt * .001, ring + tilt * .0012, ring + (ring.mean(0) - ring) * .06 + tilt * .0016]
        static.grid('white', rows, outward=('from', ring.mean(0) - tilt * .02), close_v=True)
        static.fan('white', rows[-1], tilt)
        static.bolts('steel', ring.mean(0) + tilt * .0012, tilt, .034, 6, .0032)
    # aileron hinges: fork on the wing, blade and pin on the aileron, at the drop hinge line
    for z in (1.76, 2.33, 2.905, 3.48, 4.12):
        y = float(at_x(section(z)[1], .775))
        for s in (-1, 1):
            plate(static, 'white', [(.850, y + .012), (.775, y + .012), (.7075, AILERON[1] + .009), (.7060, AILERON[1] - .004), (.7120, AILERON[1] - .012), (.7250, AILERON[1] - .012), (.850, y - .006)], z + s * .0095, .004)
        y = float(at_x(section(z)[1], .69))
        plate(aileron, 'alloy', [(.716, y + .012), (.655, y + .012), (.655, y - .002), (.7085, AILERON[1] - .006), (.7183, AILERON[1] - .011), (.7285, AILERON[1] - .005), (.7290, AILERON[1] + .006)], z, .009)
        static.revolve('steel', [(0, -.015), (.0055, -.015), (.0055, .015), (0, .015)], (*AILERON, z), (0, 0, 1), 10)
    # push-pull rod to the aileron horn
    z = 2.36
    static.tube('alloy', [(.860, 1.194, z), (.768, 1.164, z)], .0055, 8)
    return static, aileron


def ellipse(a, b, n):
    t = np.linspace(0, 2 * math.pi, n, endpoint=False)
    return np.column_stack([a * np.cos(t), b * np.sin(t)])


def plate(geo, finish, outline, z, thick):
    """A flat fitting cut from sheet, standing in the x-y plane at z."""
    from mathutils import Vector
    from mathutils.geometry import tessellate_polygon
    q = np.array(outline, float)
    tri = np.array([tuple(t) for t in tessellate_polygon([[Vector((*p, 0)) for p in q]])])
    for s in (-1, 1):
        geo.add(finish, np.column_stack([q, np.full(len(q), z + s * thick / 2)]), np.tile((0, 0, float(s)), (len(q), 1)), tri)
    c = np.append(q.mean(0), z)
    for a, b in zip(q, np.roll(q, -1, 0)):
        wall = [[(*a, z - thick / 2), (*a, z + thick / 2)], [(*b, z - thick / 2), (*b, z + thick / 2)]]
        d = b - a
        n = np.array([d[1], -d[0], 0])
        area2 = np.sum(q[:, 0] * np.roll(q[:, 1], -1) - np.roll(q[:, 0], -1) * q[:, 1])
        geo.grid(finish, wall, outward=n if area2 > 0 else -n)
    return c


def crossing(point, z0=.05):
    """z at which the wing's skin line through (x, y) leaves the hull."""
    x, y = point
    a, row = HULL.row(np.array([x]))
    row = row[0]
    if y > row[0, 1]:
        return z0
    return float(np.interp(-y, -row[:, 1], row[:, 2]))


def fillet(geo, wide=.085):
    """The fairing between wing and body: tangent to the wing outside, to the hull inside."""
    n = 30
    out, zs = [], (.30, .62)
    A, B = (fixed_line(z, n, False) for z in zs)
    rows = []
    for k in range(len(A)):
        z = .45
        for _ in range(8):
            q = A[k] + (B[k] - A[k]) * (z - zs[0]) / (zs[1] - zs[0])
            z = crossing(q)
        out.append((*q, z))
    out = np.array(out)
    tangent = np.gradient(out[:, :2], axis=0)
    normal = unit(np.column_stack([tangent[:, 1], -tangent[:, 0]]))
    middle = out[:, :2].mean(0)
    normal *= np.sign(np.sum(normal * (out[:, :2] - middle), 1))[:, None]
    normal[0], normal[-1] = unit(np.array([-1., .9])), unit(np.array([-1., -.9]))
    s = np.linspace(0, 1, len(out))
    nose = np.exp(-((s - .5) / .10) ** 2)
    f = wide * (1 - .55 * nose)
    top = HULL.crown(out[:, 0])
    rise = np.where(normal[:, 1] > 0, np.minimum(f, np.maximum(top - out[:, 1] - .004, .01) / np.maximum(normal[:, 1], .2)), f)
    body = out.copy()
    body[:, :2] += normal * rise[:, None]
    on = HULL.nearest(body)
    H, HN = HULL(on)
    outer = []
    for k in range(len(A)):
        z = out[k, 2] + f[k]
        q = A[k] + (B[k] - A[k]) * (z - zs[0]) / (zs[1] - zs[0])
        outer.append((*q, z))
    outer = np.array(outer)
    for t in np.linspace(0, 1, 8):
        rows.append((1 - t) ** 2 * outer + 2 * t * (1 - t) * out + t * t * H)
    rows = np.array(rows)
    N = unit(np.cross(np.gradient(rows, axis=0), np.gradient(rows, axis=1)))
    if np.sum(N[-1] * HN) < 0:
        N = -N
    N[-1] = HN
    geo.grid('white', rows, normals=N)


# ---------------------------------------------------------------- tail

def sym(s, thick):
    """Half thickness of a symmetrical section with its greatest `thick` at 30 % chord."""
    s = clip(s, 0, 1)
    return thick * 2 * 5 * (.2969 * np.sqrt(s) - .1260 * s - .3516 * s ** 2 + .2843 * s ** 3 - .1030 * s ** 4)


def half_section(le, te, thick, x):
    return sym((le - np.asarray(x)) / (le - te), thick)


def hinged(le, te, thick, hinge, n, moving, gap=.0035):
    """One side of a symmetrical section about a mid-plane hinge: (x, half thickness). Fixed: skin aft lip to nose.
    Moving: nose arc then side to the trailing edge. Returns the outline from the plane of symmetry on."""
    h = float(half_section(le, te, thick, hinge))
    if moving:
        r = h - .0008
        slope = math.atan2(h - float(half_section(le, te, thick, hinge - .02)), .02)
        arc = [(hinge + r * math.cos(t), r * math.sin(t)) for t in np.linspace(0, math.pi / 2 + slope, 7)]
        x = spread(arc[-1][0] - .006, te, max(3, n // 3))
        return np.array(arc + [(a, float(half_section(le, te, thick, a))) for a in x])
    dx = math.sqrt((h + gap) ** 2 - h * h)
    x = spread(hinge + dx, le, n, tight1=True)
    t = np.linspace(math.atan2(h, dx), 0, 6)
    return np.column_stack([x, half_section(le, te, thick, x)]), np.array([(hinge + (h + gap) * math.cos(a), (h + gap) * math.sin(a)) for a in t])


_fin = np.array(LINES['fin'])
_finle = _soft(_fin[:, 1])


def fin_at(y):
    """(leading edge x, trailing edge x, half thickness)."""
    le = spline(_fin[:, 0], _finle, np.array([y]))[0]
    te = -4.0309 - (y - .86) * (4.3474 - 4.0309) / (2.33 - .86)
    return float(le), float(te), float(np.interp(y, _fin[:, 0], _fin[:, 3]))


def tail(level):
    """Fin, rudder, stabilator and elevator (starboard). Returns (static, rudder, elevator)."""
    static, rudder, elevator = Geo(), Geo(), Geo()
    n = (18, 9, 5)[level]
    ys = np.array([.80, .84, .88, .905, .93, .957, .985, .99, 1.01, 1.035, 1.07, 1.12, 1.17, 1.23, 1.31, 1.42, 1.54, 1.70, 1.95, 2.12, 2.123, 2.24, 2.285, 2.312, 2.328, 2.337, 2.340]) if level == 0 else \
        np.array([.80, .90, 1.0, 1.12, 1.32, 1.70, 2.123, 2.285, 2.34]) if level == 1 else np.array([.80, 1.12, 1.6, 2.123, 2.285, 2.34])
    crown = lambda x: HULL.crown(np.atleast_1d(x))
    foot = .872                                           # the rudder starts above the tail cone
    band = (2.123, 2.285)

    def rows(kind, ys):
        out = []
        for y in ys:
            le, te, t = fin_at(min(y, 2.33))
            shrink = math.sqrt(max(1 - ((max(y, 2.285) - 2.285) / .0552) ** 2, .0004))      # the cap rounds over
            le, te, t = le - .030 * (1 - shrink), te + .012 * (1 - shrink), t * shrink
            if kind == 'whole':
                x = spread(te, le, n, tight1=True)
                q = np.column_stack([x, half_section(le, te, t, x)])
            elif kind == 'mover':
                q = hinged(le, te, t, RUDDER_X, n, True)
            else:
                q = hinged(le, te, t, RUDDER_X, n, False)[kind == 'cove']
            if kind != 'mover' and kind != 'cove':
                high = np.maximum(y - crown(q[:, 0]), 0)                                     # flare into the body
                q = q.copy()
                q[:, 1] += .055 * clip(1 - high / .085, 0, 1) ** 2.2 * clip((le - q[:, 0]) / .10, 0, 1) ** .5
            out.append([(a, y, b) for a, b in q])
        return np.array(out)
    if level:
        P = rows('whole', ys)
        for k, y in enumerate(ys[:-1]):
            static.grid('slate' if y == band[0] else 'white', P[k:k + 2], outward=(0, 0, 1))
        static.fan('white', np.concatenate([P[-1], (P[-1] * (1, 1, -1))[::-1]]), (0, 1, 0))
    else:
        def skin(geo, kind, ys, label):
            P = rows(kind, ys)
            N = unit(np.cross(np.gradient(P, axis=0), np.gradient(P, axis=1)))
            if N[..., 2].sum() < 0:
                N = -N
            N[N[..., 2] < 0] *= -1 if kind != 'cove' else 1
            if kind == 'cove':
                N = -np.abs(N) * np.sign(P - np.array([RUDDER_X, 0, 0]))
                N[..., 1] = 0
            geo.cells([[label(a, b)] * (P.shape[1] - 1) for a, b in zip(ys, ys[1:])], P, unit(N))
            return P
        tone = lambda a, b: 'seam' if b - a < .006 and a in (.985, 2.12) else 'slate' if band[0] <= a and b <= band[1] + .001 else 'white'
        low = ys[ys < foot]
        skin(static, 'whole', np.append(low, foot), tone)
        up = np.concatenate([[foot], ys[ys > foot]])
        base = rows('whole', [ys[0]])[0]
        static.fan('white', np.concatenate([base, (base * (1, 1, -1))[::-1]]), (0, -1, 0))
        P = skin(static, 'fixed', up, tone)
        skin(static, 'cove', up, lambda a, b: 'dark')
        top = P[-1]
        static.fan('white', np.concatenate([top, (top * (1, 1, -1))[::-1]]), (0, 1, 0))
        # the shelf under the rudder
        shelf = rows('whole', [foot])[0]
        shelf = shelf[shelf[:, 0] < RUDDER_X + .10]
        static.fan('trim', np.concatenate([shelf, (shelf * (1, 1, -1))[::-1]]), (0, 1, 0))
        ry = np.concatenate([[foot + .006], ys[ys > foot + .01]])
        R = skin(rudder, 'mover', ry, tone)
        for row, s in ((R[0], -1), (R[-1], 1)):
            rudder.fan('white', np.concatenate([row, (row * (1, 1, -1))[::-1]]), (0, s, 0))
        # hinges, tab line actuator, wick
        for y in (1.02, 1.50, 1.98):
            static.box('alloy', (RUDDER_X + .055, y, 0), (.11, .010, .030), None, .002)
            static.revolve('steel', [(0, -.016), (.007, -.016), (.007, .016), (0, .016)], (RUDDER_X, y, 0), (0, 1, 0), 10)
        for y in (2.02, 2.18):
            x = fin_at(y)[1]
            rudder.tube('dark', [(x + .010, y, 0), (x - .040, y - .004, 0)], .0014, 5)
    # stabilator: section fitted to the original, elevator hinge as recorded
    le, te, t, mid = -3.3796, -4.1575, .0436, .6512
    span = 1.637

    def plan(z):
        k = clip((z - 1.52) / (span - 1.52), 0, 1)
        s = math.sqrt(max(1 - k * k, .0003))
        return le - .16 * (1 - s), te + .06 * (1 - s), t * (.12 + .88 * s)
    drop = float(ELEVATOR[1] - mid)                                      # the recorded hinge sits this far above the mid-plane

    def srows(kind, zs):
        out = []
        for z in zs:
            a, b, c = plan(z)
            if kind == 'whole':
                x = spread(b, a, n, tight1=True)
                q = np.column_stack([x, half_section(a, b, c, x)])
            elif kind == 'mover':
                q = hinged(a, b, c, ELEVATOR[0], n, True)
            else:
                q = hinged(a, b, c, ELEVATOR[0], n, False)[kind == 'cove']
            if kind in ('whole', 'fixed'):
                q = q.copy()
                half = HULL.half_width(clip(q[:, 0], -3.95, 0), np.full(len(q), mid))
                q[:, 1] += .040 * clip(1 - (z - half) / .07, 0, 1) ** 2.2 * clip((a - q[:, 0]) / .08, 0, 1) ** .5
            out.append([(x, h, z) for x, h in q])
        return np.array(out)

    def sheet(geo, kind, zs, label):
        P = srows(kind, zs)
        for s in (1, -1):
            Q = P * (1, s, 1) + (0, mid, 0)
            N = unit(np.cross(np.gradient(Q, axis=0), np.gradient(Q, axis=1)))
            if kind == 'cove':
                d = Q - np.array([ELEVATOR[0], mid, 0])
                d[..., 2] = 0
                N = -unit(d)
            else:
                N[N[..., 1] * s < 0] *= -1
            geo.cells([[label(a, b)] * (Q.shape[1] - 1) for a, b in zip(zs, zs[1:])], Q, N)
        return P
    round_ = np.array([1.52, 1.56, 1.595, 1.617, 1.630, 1.6365, 1.637])
    if level:
        zs = np.concatenate([[.0], round_[[0, 2, 4, 6]] if level == 1 else round_[[0, 6]]])
        sheet(static, 'whole', zs, lambda a, b: 'white')
        return static, rudder, elevator
    end = 1.6176
    zs = np.concatenate([[.03, .06, .085, .11, .135, .1505, .19, .80, .803], round_[round_ < end], [end]])
    line = lambda a, b: 'seam' if (a, b) == (.80, .803) else 'white'
    P = sheet(static, 'fixed', zs, line)
    sheet(static, 'cove', zs[[0, -1]], lambda a, b: 'dark')
    tipz = np.concatenate([[end], round_[round_ > end]])
    Q = sheet(static, 'whole', tipz, lambda a, b: 'white')
    face = lambda geo, row, s, tone='white': geo.fan(tone, np.concatenate([row, (row * (1, -1, 1))[::-1]]) + (0, mid, 0), (0, 0, s))
    face(static, Q[0][Q[0][:, 0] < ELEVATOR[0] + .05], -1, 'seam')
    face(static, Q[-1], 1)
    zs = np.concatenate([[.156, .60, .603], round_[round_ < end - .008], [end - .006]])
    E = sheet(elevator, 'mover', zs, lambda a, b: 'white')
    face(elevator, E[0], -1), face(elevator, E[-1], 1)
    # tab line and its horn, hinges, wick
    for z in (.42, .95, 1.42):
        static.box('alloy', (ELEVATOR[0] + .045, mid, z), (.09, .020, .012), None, .002)
        static.revolve('steel', [(0, -.012), (.006, -.012), (.006, .012), (0, .012)], (ELEVATOR[0], mid, z), (0, 0, 1), 10)
    elevator.tube('dark', [(te + .010, mid, 1.40), (te - .0005, mid, 1.40)], .0014, 5)
    y = mid - float(half_section(le, te, t, -4.02))
    elevator.box('alloy', (-4.005, y - .010, .42), (.030, .024, .005), None, .001)
    elevator.tube('steel', [(-4.0, y - .016, .4245), (-3.935, y - .020, .4245)], .0028, 6)
    del drop, P
    return static, rudder, elevator


# ---------------------------------------------------------------- high-lift nacelles

def pod_line(x, front):
    """(half width, top, bottom) of a high-lift nacelle at x; `front` is where its spinner starts."""
    r = .0805
    s = clip((1.10 - x) / (1.10 - .585), 0, 1)
    low = POD_Y - r + .186 * s ** 1.95
    top = POD_Y + r - .001 + (.030 * clip((.80 - x) / .10, 0, 1) ** 2)
    half = r * (1 - s ** 2.1) + .004
    nose = clip(1 - (front - x) / .022, 0, 1)
    dip = .0045 * nose ** 2
    return min(half, r) - dip, top - dip, low + dip


def pod_ring(x, front, n, grow=0.):
    h, top, low = pod_line(x, front)
    c, v = (top + low) / 2, (top - low) / 2
    t = np.linspace(0, 2 * math.pi, n, endpoint=False) + math.pi / 2
    return np.column_stack([np.full(n, x), c + (v + grow) * np.sin(t), (h + grow) * np.cos(t)])


def pod(geo, move, hub, z, level, aileron):
    """One high-lift nacelle with pylon and tail fairing at span station z; the fairing's end moves with the aileron."""
    front, n = hub - .1205, (24, 12, 6)[level]
    cut = .742
    at = np.array([0, 0, z])
    if level:
        xs = [front, front - .03, 1.10, .92, .76, .60] if level == 1 else [front, 1.05, .60]
        rings = np.array([pod_ring(x, front, n) for x in xs]) + at
        geo.loft('white', rings, caps=False)
        pylon(geo, front, z, level)
        return
    slots = [front - .205 + k * .017 for k in range(4)]                       # cooling air leaves here, both sides
    slot = [q for s in slots for q in (s, s + .008)]
    band = (front - .046, front - .034)
    ring_seam = (front - .100, front - .097)
    xs = np.array(sorted({front, front - .004, front - .010, front - .022, *band, *ring_seam, *slot, *[v for v in (1.06, 1.01, .95, .89, .82) if v < slots[0] - .015], cut}, reverse=True))
    P = np.array([pod_ring(x, front, n) for x in xs]) + at
    N = unit(np.cross(np.gradient(P, axis=0), np.roll(P, -1, 1) - np.roll(P, 1, 1)))
    if np.sum(N * (P - P.mean(1, keepdims=True))) < 0:
        N = -N
    close = lambda v: np.concatenate([v, v[:, :1]], 1)
    k = np.arange(n) + .5
    ang = k / n * 2 * math.pi + math.pi / 2
    side = (np.abs(np.cos(ang)) > .55) & (np.abs(np.sin(ang)) < .80)
    label = []
    for a, b in zip(xs, xs[1:]):
        m = (a + b) / 2
        base = 'slate' if band[0] < m < band[1] else 'seam' if ring_seam[0] < m < ring_seam[1] else 'white'
        open_ = any(s < m < s + .008 for s in slots)
        label.append(['' if open_ and q else base for q in side])
    geo.cells(label, close(P), close(N))
    inner = np.array([pod_ring(x, front, n, -.007) for x in (slots[0] - .012, slots[-1] + .022)]) + at
    geo.loft('shade', inner, caps=False)
    # front lip, annular inlet round the spinner's root
    c = np.array([front, POD_Y, z])
    h = pod_line(front, front)[0]
    geo.revolve('white', [(h - .008, -.010), (h - .0065, -.002), (h - .003, .0012), (h, 0)], c, (1, 0, 0), n, turn=True)
    geo.revolve('shade', [(h - .008, -.010), (.050, -.012)], c, (1, 0, 0), n, turn=True)
    # tail fairing: closed end, then the part that swings with the surface
    open_end = pod_ring(cut, front, n) + at
    geo.fan('shade', open_end + (.004, 0, 0), (-1, 0, 0))
    tail_xs = [cut - .008, .70, .66, .625, .600, .588]
    target = move if aileron else geo
    rings = np.array([pod_ring(x, front, n, -.0022 if x > .70 else 0) for x in tail_xs]) + at
    target.loft('white', rings, caps=True)
    pylon(geo, front, z, level)
    # five rubber pads where the folded blades come to rest
    for j in range(5):
        t = 2 * math.pi * j / 5 + math.pi / 2
        x = hub - .205
        d = np.array([0, math.sin(t), math.cos(t)])
        r = .0805
        if d[1] > .9:
            continue                                                       # the top blade rests on the pylon's shoulder
        geo.box('rubber', np.array([x, POD_Y, z]) + d * (r + .0006), (.026, .010, .0040), np.array([(1, 0, 0), np.cross(d, (1, 0, 0)), d]))


def pylon(geo, front, z, level):
    """The shoulder between nacelle and wing: slices parallel to the ground, flared at both ends."""
    up, low = section(z)
    nose, tail = up[0, 0] + .060, .752
    rows, n = [], (13, 6, 3)[level]
    heights = np.linspace(0, 1, (5, 3, 2)[level])
    for t in heights:
        y = 1.150 + t * (up[0, 1] + .012 - 1.150)
        le, te = nose - .052 * t, tail + .010 * t
        x = spread(te, le, n, tight1=True)
        h = half_section(le, te, .030, x) + .012 * (abs(2 * t - 1) ** 2.5) * np.sqrt(clip((le - x) / .05, 0, 1))
        rows.append(np.concatenate([np.column_stack([x, np.full(n, y), z + h]), np.column_stack([x, np.full(n, y), z - h])[::-1][1:]]))
    geo.loft('white', rows, caps=False)


def lift_hub(geo, level=0):
    """The folding propeller's spinner and hub about the origin, shaft along +x."""
    a, b, r = -.118, .162, .0785
    if level:
        x = np.linspace(0, 1, (8, 4)[level - 1])
        geo.revolve('white', [(r * math.sqrt(max(1 - max(t * (b - a) + a + .05, 0) ** 2 / (b + .05) ** 2, 0)), a + t * (b - a)) for t in x], (0, 0, 0), (1, 0, 0), (12, 6)[level - 1])
        return
    line = lambda x: r * math.sqrt(max(1 - (max(x + .035, 0) / (b + .035)) ** 2.1, 0))
    slot0, slot1 = -.100, .016
    xs = np.array([a, slot0, -.03, slot1, .045, .075, .102, .125, .143, .155, b])
    seg = 35
    t = np.arange(seg + 1) * 2 * math.pi / seg - 2 * math.pi / seg                      # slots are two cells wide about each blade
    P = np.array([[(x, line(x) * math.sin(q), line(x) * math.cos(q)) for q in t] for x in xs])
    slope = np.gradient([line(x) for x in xs], xs)
    slope[-1] = -8
    N = unit(np.array([[(-s, math.sin(q), math.cos(q)) for q in t] for s in slope]))
    label = [['' if slot0 <= x < slot1 - 1e-6 and k % 7 in (0, 1) else 'white' for k in range(seg)] for x in xs[:-1]]
    geo.cells(label, P, N)
    geo.revolve('white', [(.040, a), (line(a), a)], (0, 0, 0), (1, 0, 0), seg, turn=True)
    for k in range(5):                                                                 # the slots' walls and floors
        e = [2 * math.pi * (k + s / 7) / 5 for s in (-1, 1)]
        at = lambda x, h, q: (x, h * math.sin(q), h * math.cos(q))
        x0, x1, deep = slot0, slot1, .047
        out = np.array(at(0, 1, sum(e) / 2))
        geo.grid('shade', [[at(x0, deep, q) for q in e], [at(x1, deep, q) for q in e]], outward=out)
        for i, q in enumerate(e):
            n = np.array([0, math.cos(q), -math.sin(q)]) * (1 if i == 0 else -1)
            geo.grid('shade', [[at(x, deep, q) for x in (slot0, -.03, slot1)], [at(x, line(x), q) for x in (slot0, -.03, slot1)]], outward=n)
        for x, s in ((x0, 1), (x1, -1)):
            geo.grid('shade', [[at(x, deep, q) for q in e], [at(x, line(x), q) for q in e]], outward=(s, 0, 0))
    for k in range(5):                                                                 # fold hinge: fork, pin
        q = 2 * math.pi * k / 5
        d, v = np.array([0, math.sin(q), math.cos(q)]), np.array([0, math.cos(q), -math.sin(q)])
        for s in (-1, 1):
            geo.box('alloy', d * .060 + v * s * .0105, (.018, .022, .003), np.array([(1, 0, 0), d, v]))
        geo.revolve('steel', [(0, -.0125), (.0035, -.0125), (.0035, .0125), (0, .0125)], d * .062, v, 6)


def blades(geo, count, radii, chord, pitch, thick, turn, azimuth=0., n=9, shank=None, tips=None, axis=.33, sweep=None, tone='carbon'):
    """Propeller blades about the origin, shaft +x, turning by the right-hand rule about +x for turn 1.

    shank: (radius, until): a round root that blends into the section. tips: (from radius, finish)."""
    s = .5 - .5 * np.cos(np.linspace(0, math.pi, n))
    camber = .040
    yc = np.where(s < .4, camber / .16 * (.8 * s - s * s), camber / .36 * (.2 + .8 * s - s * s))
    for k in range(count):
        q = azimuth + 2 * math.pi * k / count
        rad, vel = np.array([0, math.sin(q), math.cos(q)]), turn * np.array([0, -math.cos(q), math.sin(q)])
        rings = []
        for i, r in enumerate(radii):
            c, b, t = float(spline(*chord, np.array([r]))[0]) if r < chord[0][-3] else np.interp(r, *chord), math.radians(float(spline(*pitch, np.array([r]))[0])), np.interp(r, *thick)
            lead, up = vel * math.cos(b) + np.array([math.sin(b), 0, 0]), np.array([math.cos(b), 0, 0]) - vel * math.sin(b)
            h = sym(s, t / 2)
            u, l = np.column_stack([axis - s, yc + h]), np.column_stack([axis - s, yc - h])
            ring = np.concatenate([u, l[::-1][1:-1]]) * c
            if shank and r < shank[1]:
                g = clip((r - shank[2]) / (shank[1] - shank[2]), 0, 1)
                g = g * g * (3 - 2 * g)
                m = len(ring)
                w = np.concatenate([np.pi * s, 2 * math.pi - np.pi * s[::-1][1:-1]])
                ring = (1 - g) * shank[0] * np.column_stack([np.cos(w), np.sin(w)]) + g * ring
                assert len(ring) == m
            if sweep is not None:
                ring = ring - (np.interp(r, *sweep), 0)
            rings.append(rad * r + ring[:, :1] * lead + ring[:, 1:] * up)
        rings = np.array(rings)
        at = len(radii) if tips is None else int(np.searchsorted(radii, tips[0]))
        N = unit(np.cross(np.gradient(rings, axis=0), np.roll(rings, -1, 1) - np.roll(rings, 1, 1)))
        if np.sum(N * (rings - rings.mean(1, keepdims=True))) < 0:
            N = -N
        geo.grid(tone, rings[:at + 1], close_v=True, normals=N[:at + 1])
        if at < len(radii) - 1:
            geo.grid(tips[1], rings[at:], close_v=True, normals=N[at:])
        geo.fan(tone if tips is None else tips[1], rings[-1], rad)


def lift_blades(geo, level=0):
    radii = ([.056, .078, .087, .097, .109, .125, .150, .185, .225, .262, .279, .2875], [.07, .11, .17, .24, .2875], [.07, .13, .2875])[level]
    blades(geo, 5, radii, ([.05, .09, .115, .14, .17, .20, .23, .26, .276, .284, .2875], [.050, .064, .0675, .0585, .0465, .0390, .0336, .0289, .0246, .016, .007]),
           ([.06, .09, .11, .14, .17, .20, .23, .2875], [66, 57, 49, 38.6, 32.6, 28.9, 26.3, 24.5]),
           ([.06, .10, .15, .2875], [.17, .14, .125, .10]), 1, 0., (6, 4, 3)[level], (.0105, .128, .074) if level == 0 else None,
           (.262, 'marking') if level == 0 else None)


# ---------------------------------------------------------------- tip propulsion

_tipline = np.array([(-.046, .0300), (.06, .0542), (.166, .0758), (.272, .0958), (.378, .1145), (.484, .1319), (.59, .1473), (.696, .1607), (.802, .1711), (.86, .1748), (.908, .1764), (1.014, .1765), (1.1205, .1765)])


def tip_radius(x):
    return float(np.interp(x, _tipline[:, 0], _soft(_tipline[:, 1])))


def on_axis(x, r, t, c=TIP_HINGE):
    return np.array([x, c[1] + r * math.sin(t), c[2] + r * math.cos(t)])


def tip_nacelle(level):
    """The tilting nacelle's body behind the motor, with the trunnion boss on its inboard side."""
    geo = Geo()
    axis = (TIP_HINGE * (0, 1, 1))
    seg = (48, 18, 8)[level]
    if level:
        xs = [-.046, *np.linspace(.15, .82, (6, 2)[level - 1]), .963, 1.02, 1.1205]
        geo.revolve('white', [(0, -.050)] + [(tip_radius(x), x) for x in xs[:-2]], axis, (1, 0, 0), seg)
        for k, tone in ((-3, 'slate'), (-2, 'white')):
            geo.revolve(tone, [(tip_radius(x), x) for x in (xs[k], xs[k + 1])], axis, (1, 0, 0), seg)
        return geo
    slots = [.500 + .026 * k for k in range(4)]
    seams = [(.930, .933), (.36, .363)]
    xs = np.array(sorted({-.046, *np.linspace(0, .84, 11), .90, .96, 1.02, 1.08, 1.1165, *[v for s in seams for v in s], *[v for s in slots for v in (s, s + .013)]}))
    xs = xs[np.concatenate([[True], np.diff(xs) > .002])]
    t = np.linspace(0, 2 * math.pi, seg + 1)
    P = np.array([[on_axis(x, tip_radius(x), q, axis + (0, 0, 0)) for q in t] for x in xs])
    slope = np.gradient([tip_radius(x) for x in xs], xs)
    N = unit(np.array([[(-s, math.sin(q), math.cos(q)) for q in t] for s in slope]))
    mid = (t[:-1] + t[1:]) / 2
    side = np.abs(np.sin(mid)) > .72                                       # louvres above and below
    label = []
    for a, b in zip(xs, xs[1:]):
        m = (a + b) / 2
        base = 'seam' if any(s[0] < m < s[1] for s in seams) else 'slate' if .963 < m < 1.02 else 'white'
        label.append(['' if q and any(s < m < s + .013 for s in slots) else base for q in side])
    geo.cells(label, P, N)
    geo.revolve('shade', [(tip_radius(.48) - .011, .48), (tip_radius(.62) - .011, .62)], axis, (1, 0, 0), 28)
    # tail light and its housing, firewall to the motor
    geo.revolve('alloy', [(.0300, -.046), (.0265, -.052), (.0225, -.052)], axis, (1, 0, 0), 24, turn=True)
    geo.revolve('clear', [(.0225, -.052), (.020, -.061), (.011, -.067), (0, -.069)], axis, (1, 0, 0), 18, turn=True)
    geo.revolve('white', [(.1765, 1.1165), (.1745, 1.1185), (.160, 1.1185)], axis, (1, 0, 0), seg)
    geo.revolve('dark', [(.166, 1.112), (.166, 1.128)], axis, (1, 0, 0), 40)
    # access door on the outboard side with its fasteners, position light on the outer cheek
    q = rounded([(.66, -.42), (.90, -.42), (.90, .42), (.66, .42)], .03, .05)
    ring = lambda loop, up: np.array([on_axis(x, tip_radius(x) + up, a / .175 * .175, axis) for x, a in loop])
    line = np.array([(x + (.78 - x) * .022, a * .965) for x, a in q])
    geo.grid('seam', [ring(q, .0005), ring(line, .0005)], outward=('from', axis + (.78, 0, 0)), close_v=True)
    for x in (.675, .74, .82, .885):
        for a in (-.385, .385):
            p = on_axis(x, tip_radius(x), a, axis)
            geo.revolve('steel', [(.0042, 0), (.0036, .0009), (0, .0009)], p, (0, math.sin(a), math.cos(a)), 8)
    cheek = np.array([1.055, axis[1], axis[2]])
    rows = []
    for k, s in enumerate(np.linspace(0, math.pi, 13)):
        rows.append([cheek + (.034 * math.cos(s), .0, 0) + np.array([0, math.sin(q), math.cos(q)]) * (.1755 + .016 * math.sin(s)) * (1, 1, 1) for q in np.linspace(-.085, .085, 5)])
    geo.grid('navlamp', rows, outward=(0, 0, 1))
    for k in (0, -1):
        edge = np.array(rows)[:, k]
        base = np.array([on_axis(p[0], .1755, math.atan2(p[1] - axis[1], p[2] - axis[2]), axis) for p in edge])
        geo.grid('navlamp', [edge, base], outward=(0, 1 if k else -1, 0))
    # the trunnion boss: a flared fairing out of the cheek, closed by a machined face
    face, prof = 4.6285, []
    for s in np.linspace(0, 1, 9):
        z = 4.668 - (4.668 - face) * s
        prof.append((.062 + .055 * (1 - s) ** 2.6, z))
    trunnion = np.array([TIP_HINGE[0], TIP_HINGE[1], 0])
    geo.revolve('white', prof, trunnion, (0, 0, 1), 40, turn=True)
    geo.revolve('alloy', [(.062, face), (.059, face - .0022), (.0295, face - .0022)], trunnion, (0, 0, 1), 40, turn=True)
    geo.bolts('steel', (*trunnion[:2], face - .0022), (0, 0, -1), .046, 10, .0048)
    geo.revolve('steel', [(.0290, face + .01), (.0290, 4.600)], trunnion, (0, 0, 1), 28, turn=True)        # output shaft
    a = math.radians(-128)                                                                                  # stop dog
    geo.box('steel', trunnion + np.array([math.cos(a) * .0535, math.sin(a) * .0535, 4.6215]), (.012, .014, .012), np.array([(math.cos(a), math.sin(a), 0), (-math.sin(a), math.cos(a), 0), (0, 0, 1)]), .001)
    return geo


def tip_mount():
    """The wing's half of the tilt joint: rib flange, rotary actuator, stops, high-voltage leads."""
    geo = Geo()
    c = np.array([TIP_HINGE[0], TIP_HINGE[1] + .0035, 0])
    c = np.array([TIP_HINGE[0], TIP_HINGE[1], 0])
    geo.revolve('alloy', [(.060, RIB - .012), (.060, RIB + .004), (.057, RIB + .006), (.040, RIB + .006)], c, (0, 0, 1), 40)
    geo.bolts('steel', (*c[:2], RIB + .006), (0, 0, 1), .0515, 10, .0042)
    prof = [(.0445, RIB + .006)]
    for k in range(4):
        z = RIB + .010 + k * .0068
        prof += [(.0445, z), (.0480, z), (.0480, z + .0034), (.0445, z + .0034)]
    prof += [(.0445, .0385 + RIB), (.0425, .0405 + RIB), (.0300, .0405 + RIB)]
    geo.revolve('dark', prof, c, (0, 0, 1), 36)
    geo.revolve('shade', [(.0300, .0405 + RIB), (.0300, .020 + RIB)], c, (0, 0, 1), 28)
    # hard stops for 0 and 90 degrees either side of the dog's travel
    for deg in (-128 + 17, -128 - 107):
        a = math.radians(deg)
        axes = np.array([(math.cos(a), math.sin(a), 0), (-math.sin(a), math.cos(a), 0), (0, 0, 1)])
        geo.box('steel', c + np.array([math.cos(a) * .0545, math.sin(a) * .0545, RIB + .0245]), (.010, .012, .044), axes, .001)
    for k, y in enumerate((-.012, .012)):
        p = np.array([.955, 1.236 + y, RIB - .004])
        path = [p, p + (0, 0, .016), p + (-.018, 0, .025), p + (-.055, -.3 * y, .025), (c[0] + .058, c[1] + y * .55, RIB + .025), (c[0] + .044, c[1] + y * .5, RIB + .025)]
        geo.tube('cable', curve(path, 3), .0052, 7)
        geo.revolve('dark', [(.0085, 0), (.0085, .010), (.0058, .012)], p + (0, 0, .002), (0, 0, 1), 12)
        geo.revolve('dark', [(.0082, 0), (.0082, .012), (.0058, .013)], (c[0] + .043, c[1] + y * .5, RIB + .025), (1, 0, 0), 10)
    return geo


def curve(points, per=6):
    p = [np.asarray(q, float) for q in points]
    p = [2 * p[0] - p[1]] + p + [2 * p[-1] - p[-2]]
    out = []
    for i in range(1, len(p) - 2):
        for t in np.arange(per) / per:
            out.append(.5 * (2 * p[i] + (p[i + 1] - p[i - 1]) * t + (2 * p[i - 1] - 5 * p[i] + 4 * p[i + 1] - p[i + 2]) * t * t + (3 * p[i] - p[i - 1] - 3 * p[i + 1] + p[i + 2]) * t ** 3))
    return np.array(out + [p[-2]])


def tip_motor(level):
    """The electric motor's black case with a rounded inlet lip; stators stand in the annulus round the spinner."""
    geo = Geo()
    axis = TIP_HINGE * (0, 1, 1)
    seg = (44, 18, 8)[level]
    line = [(.1745, 1.1225), (.1766, 1.1245), (.1777, 1.168), (.1783, 1.2025), (.1780, 1.237), (.1771, 1.283), (.1763, 1.306), (.1742, 1.329), (.1702, 1.352), (.1655, 1.366), (.1600, 1.3745), (.1555, 1.3762), (.1515, 1.3740), (.1490, 1.366), (.1480, 1.345), (.1480, 1.300)]
    if level:
        line = [(.1766, 1.1205), (.1783, 1.21), (.1763, 1.306), (.1690, 1.355), (.1555, 1.376), (.13, 1.372)] if level == 1 else [(.1766, 1.12), (.1763, 1.31), (.150, 1.376), (.12, 1.376)]
        geo.revolve('motor', line, axis, (1, 0, 0), seg)
        return geo
    geo.revolve('motor', [(.160, 1.1225), *line], axis, (1, 0, 0), seg)
    geo.revolve('motor', [(.1480, 1.300), (.095, 1.300), (.095, 1.334), (.060, 1.334)], axis, (1, 0, 0), 40)
    for k in range(18):
        t = 2 * math.pi * k / 18
        d, v = np.array([0, math.sin(t), math.cos(t)]), np.array([0, math.cos(t), -math.sin(t)])
        c, w = math.cos(.35), math.sin(.35)
        geo.box('motor', axis + (1.321, 0, 0) + d * .1365, (.040, .026, .0035), np.array([(c, *(v[1:] * w)), d, (-w, *(v[1:] * c))]))
    for x in (1.150, 1.262):                                                 # split lines of the cowl, raised latches
        geo.revolve('motor', [(.1775, x), (.1792, x + .001), (.1792, x + .005), (.1775, x + .006)], axis, (1, 0, 0), seg)
    for t in (.6, 2.54, 3.74, 5.68):
        d, v = np.array([0, math.sin(t), math.cos(t)]), np.array([0, math.cos(t), -math.sin(t)])
        geo.box('motor', axis + (1.206, 0, 0) + d * .1792, (.055, .016, .005), np.array([(1, 0, 0), v, d]))
    return geo


def tip_hub(level):
    """Spinner with three cuffs, about the origin, shaft +x (the plane of the blades)."""
    geo = Geo()
    line = [(-.0835, .1310), (-.049, .1303), (-.015, .1290), (.019, .1270), (.054, .1241), (.088, .1198), (.123, .1133), (.157, .1038), (.191, .0895), (.226, .0706), (.250, .0540), (.270, .0375), (.285, .0225), (.2935, .0100), (.2961, 0)]
    if level:
        geo.revolve('spinner', [(r, x) for x, r in line[::(2, 4)[level - 1]]] + [(0, .2961)], (0, 0, 0), (1, 0, 0), (16, 7)[level - 1])
        return geo
    geo.revolve('spinner', [(r, x) for x, r in line], (0, 0, 0), (1, 0, 0), 44)
    geo.revolve('spinner', [(.070, -.0835), (.1285, -.0835), (.1310, -.0810)], (0, 0, 0), (1, 0, 0), 44, turn=True)
    geo.revolve('spinner', [(.1312, -.0745), (.1322, -.0735), (.1322, -.0690), (.1312, -.0680)], (0, 0, 0), (1, 0, 0), 44)
    for k in range(3):
        t = -math.pi / 2 + 2 * math.pi * k / 3
        d = np.array([0, math.sin(t), math.cos(t)])
        geo.revolve('spinner', [(.0520, .112), (.0465, .1295), (.0425, .1345), (.0385, .1362), (.0350, .1355), (.0345, .125)], (0, 0, 0), d, 20)
    return geo


def tip_blades(level, radius):
    geo = Geo()
    end = radius
    radii = ([.110, .130, .150, .168, .188, .210, .235, .265, .31, .37, .44, .52, .60, .675, .725, end - .024, end - .010, end - .003, end], [.12, .20, .30, .46, .64, end - .02, end], [.12, .30, end])[level]
    blades(geo, 3, np.array(radii), ([.12, .15, .20, .30, .40, .50, .60, .70, end - .03, end - .01, end], [.062, .066, .080, .1006, .1130, .1155, .1080, .0927, .078, .052, .020]),
           ([.10, .15, .20, .30, .40, .50, .60, .70, .80], [67, 65.9, 59.3, 49.6, 40.8, 34.2, 30.5, 25.9, 21.8]),
           ([.12, .20, .30, .40, .50, .60, .80], [.50, .34, .24, .165, .135, .115, .095]), -1, -math.pi / 2, (11, 5, 3)[level],
           (.0325, .290, .138) if level == 0 else None, (.725, 'marking') if level < 2 else None,
           sweep=([.1, .45, end], [0, -.004, .012]))
    return geo


def reach(level=0, r=.78):
    q = np.concatenate([p for chunks in tip_blades(level, r).parts.values() for p, _, _ in chunks])
    return q[:, 2].max()


# ---------------------------------------------------------------- landing gear, antennas, lamps

def tyre(geo, c, r, w, axis=(0, 0, 1), seg=36, rim=.52, bead=.0):
    """A tyre with three grooves on a wheel, brake side to -axis."""
    h = w / 2
    shoulder = [(rim * r, -h * .72), (rim * r * 1.10, -h * .86), (r * .80, -h), (r * .925, -h * .90), (r * .985, -h * .62)]
    tread = []
    for g in (-.3, .3):
        tread += [(r * .998, (g - .07) * h), (r * .965, (g - .045) * h), (r * .965, (g + .045) * h), (r * .998, (g + .07) * h)]
    line = shoulder + tread + [(a, -b) for a, b in shoulder[::-1]]
    geo.revolve('rubber', line, c, axis, seg)
    R = rim * r
    geo.revolve('alloy', [(0, h * .34), (R * .30, h * .34), (R * .34, h * .22), (R * .78, h * .26), (R * .86, h * .62), (R * 1.02, h * .74), (R, h * .70)][::-1], c, axis, seg)
    geo.revolve('alloy', [(R, -h * .70), (R * 1.02, -h * .74), (R * .86, -h * .62), (R * .80, -h * .20), (0, -h * .20)][::-1], c, axis, seg, turn=True)
    geo.bolts('steel', np.asarray(c) + np.asarray(axis, float) * h * .25, axis, R * .56, 6, .006)


def gear(level):
    """Main legs on the body sponsons and the nose leg: (starboard, centre, parts that move). A moving part's `line` is the
    point it turns about or slides from and a second one that gives the direction (build_x57_airframe.py, gear)."""
    side, centre = Geo(), Geo()
    # sponson: the original's pod, shortened to make room for the wheel
    n = (22, 9, 5)[level]
    out = .765
    zs = np.array([.30, .50, .62, .67, .71, .735, .752, .762, out]) if level == 0 else np.array([.30, .62, out])
    from x57_shapes import lift
    rows = []
    for z in zs:
        s = math.sqrt(max(1 - (max(z - .60, 0) / (out - .60 + .0005)) ** 2.4, 0))
        le, te = .62 + (.4475 - .10 * (1 - s)) * (.25 + .75 * s), .62 - (.516 - .10 * (1 - s)) * (.25 + .75 * s)
        half = HULL.half_width(np.array([.6]), np.array([.36]))[0]
        x = spread(te, le, n, tight1=True)
        h = half_section(le, te, .081 * (.18 + .82 * s), x)
        up, dn = lift(.230 + h, x), lift(.230 - h, x)
        flare = .035 * clip(1 - (z - half) / .06, 0, 1) ** 2
        up, dn = up + flare * clip((le - x) / .1, 0, 1) ** .5, dn - .5 * flare * clip((le - x) / .1, 0, 1) ** .5
        rows.append(np.concatenate([np.column_stack([x, up, np.full(n, z)]), np.column_stack([x, dn, np.full(n, z)])[::-1][1:]]))
    side.loft('white', rows, caps=False)
    side.fan('white', rows[-1], (0, 0, 1))
    wheel, r = np.array([.575, .180 * .998, .868]), .180
    nose, rn = np.array([3.360, .132 * .998, 0.]), .132
    if level:
        k = (12, 7)[level - 1]
        side.revolve('rubber', [(0, -.055), (r * .9, -.060), (r, -.03), (r, .03), (r * .9, .060), (0, .055)], wheel, (0, 0, 1), k)
        centre.revolve('rubber', [(0, -.04), (rn * .9, -.045), (rn, -.02), (rn, .02), (rn * .9, .045), (0, .04)], nose, (0, 0, 1), k)
        return side, centre, {}
    arm, rod, roller, fork, front, upper, lower = (Geo() for _ in range(7))
    tyre(roller, wheel, r, .122, seg=32)
    y = .338
    pivot = np.array([.845, y - .006, .787])
    # pivot bearing on the sponson's end, trailing arm, axle
    side.revolve('alloy', [(0, .738), (.040, .738), (.040, .768), (.034, .772), (.034, .803), (0, .803)], pivot * (1, 1, 0), (0, 0, 1), 24)
    side.revolve('steel', [(.017, .803), (.017, .808), (0, .808)], pivot * (1, 1, 0), (0, 0, 1), 6)
    axle = wheel * (1, 1, 0) + (0, 0, .787)
    along = unit(axle - pivot)
    upv = np.cross((0, 0, 1), along)
    rings = []
    L = np.linalg.norm(axle - pivot)
    for t, hh, ww in ((0, .034, .013), (.12, .031, .013), (.5, .025, .012), (.86, .022, .012), (1.0, .026, .012), (1.07, .018, .010)):
        c = pivot + along * L * t - upv * .012 * math.sin(math.pi * min(t, 1))
        rings.append([c + upv * hh * np.sign(math.sin(a)) * abs(math.sin(a)) ** .6 + np.array([0, 0, 1]) * ww * np.sign(math.cos(a)) * abs(math.cos(a)) ** .6 for a in np.linspace(0, 2 * math.pi, 16, endpoint=False)])
    arm.loft('white', rings)
    arm.revolve('steel', [(0, .772), (.017, .772), (.017, .870), (0, .870)], wheel * (1, 1, 0), (0, 0, 1), 16)
    # brake: disc and caliper between arm and wheel
    roller.revolve('steel', [(.040, .8085), (.102, .8085), (.102, .8145), (.040, .8145)], wheel * (1, 1, 0), (0, 0, 1), 32)
    for a in (.55,):
        d = np.array([math.cos(a), math.sin(a), 0])
        arm.box('dark', wheel * (1, 1, 0) + d * .088 + (0, 0, .8115), (.040, .064, .026), np.array([d, np.cross((0, 0, 1), d), (0, 0, 1)]), .004)
    # oleo from the arm to the sponson's rear fitting
    low, top = pivot + along * L * .74 + upv * -.004 + (0, 0, .0), np.array([.450, y + .036, .787])
    low = low + (0, .012, 0)
    strut = low, top
    d = unit(top - low)
    S = np.linalg.norm(top - low)
    side.revolve('white', [(.012, S * .40), (.0195, S * .42), (.0195, S * .93), (.012, S * .97)], low, d, 18)
    rod.revolve('steel', [(.0125, S * .08), (.0125, S * .42)], low, d, 16)
    for geo, p in ((arm, low), (side, top)):
        geo.revolve('alloy', [(0, -.015), (.019, -.015), (.019, .015), (0, .015)], p, (0, 0, 1), 16)
    side.box('alloy', top + (0, 0, -.024), (.050, .036, .026), None, .004)
    side.revolve('steel', [(0, .748), (.009, .748), (.009, .808), (0, .808)], top * (1, 1, 0), (0, 0, 1), 10)
    arm.tube('dark', curve([pivot + (-.02, .020, .017), pivot + along * .10 + upv * -.028 + (0, 0, .018), pivot + along * .20 + upv * -.024 + (0, 0, .018), wheel * (1, 1, 0) + np.array([.088 * math.cos(.55) + .012, .088 * math.sin(.55) + .034, .806])], 5), .0035, 6)
    # nose leg: oleo, torque links, fork, wheel
    tyre(front, nose, rn, .088, seg=28, rim=.50)
    head = np.array([3.392, .300, 0.])
    d = unit(np.array([.10, 1, 0]))
    centre.revolve('white', [(.0245, .0), (.0265, .004), (.0265, .150)], head, d, 20)
    fork.revolve('steel', [(.0185, -.024), (.0185, .004)], head, d, 18)
    crown = head - d * .022
    fork.box('white', crown + (-.004, -.004, 0), (.066, .022, .124), np.array([(1, -.1, 0), (.1, 1, 0), (0, 0, 1)]) / math.hypot(1, .1), .005)
    for s in (-1, 1):
        a, b = crown + np.array([-.006, -.006, s * .054]), nose + (0, 0, s * .054)
        rings = []
        for t, wide in ((0, .024), (.35, .021), (.8, .016), (1.0, .018), (1.10, .012)):
            c = a + (b - a) * t
            fw = np.array([1., .25, 0])
            rings.append([c + unit(fw) * wide * math.cos(q) + np.array([0, 0, .0065 * math.sin(q)]) for q in np.linspace(0, 2 * math.pi, 12, endpoint=False)])
        fork.loft('white', rings)
        fork.revolve('steel', [(.010, 0), (.010, .007), (0, .007)], b + (0, 0, s * .0065), (0, 0, s), 6)
    fork.revolve('steel', [(0, -.052), (.009, -.052), (.009, .052), (0, .052)], nose, (0, 0, 1), 12)
    knee = head + np.array([-.070, .010, 0])
    pins = head + d * .030 + (-.026, 0, 0), crown + (-.030, 0, 0)
    for geo, a, b, w in ((upper, pins[0], knee, .020), (lower, pins[1], knee, .016)):
        e = unit(b - a)
        geo.box('alloy', (a + b) / 2, (np.linalg.norm(b - a) + .010, .008, w), np.array([e, np.cross((0, 0, 1), e), (0, 0, 1)]), .002)
    upper.revolve('steel', [(0, -.014), (.005, -.014), (.005, .014), (0, .014)], knee, (0, 0, 1), 8)
    # bay doors, hinged on the opening's edges and hanging down
    for s in (-1, 1):
        rows = []
        for x in np.linspace(3.215, 3.535, 7):
            z = .0800 - (x - 3.215) * .03
            top = float(HULL.keel(x)[0]) + .003
            rows.append([(x, top - v, s * (z + .008 + v * .42)) for v in (0, .035, .072)])
        rows = np.array(rows)
        centre.grid('white', rows, outward=(0, 0, s)), centre.grid('liner', rows - (0, 0, s * .003), outward=(0, 0, -s))
        edge = np.concatenate([rows[:, -1], rows[::-1, -1] - (0, 0, s * .003)])
        centre.grid('white', [rows[:, -1], rows[:, -1] - (0, 0, s * .003)], outward=(0, -1, 0))
        for k, q in ((0, -1), (-1, 1)):
            centre.grid('white', [rows[k], rows[k] - (0, 0, s * .003)], outward=(q, 0, 0))
        del edge
    # taxi and landing lamp on the part that slides and steers
    lamp = head + np.array([.038, .012, 0])
    fork.revolve('dark', [(.010, -.020), (.024, -.004), (.025, .008), (.0225, .009)], lamp, unit(np.array([1., -.12, 0])), 20)
    fork.revolve('clear', [(.0225, .009), (.012, .0125), (0, .0135)], lamp, unit(np.array([1., -.12, 0])), 20)
    away = np.array([0, 0, .05])
    for geo, a, b in ((arm, pivot - away, pivot + away), (rod, *strut), (roller, wheel - away, wheel + away), (front, nose - away, nose + away),
                      (fork, crown, head), (upper, pins[0], knee), (lower, pins[1], knee)):
        geo.line = [[float(v) for v in p] for p in (a, b)]
    return side, centre, {'gear__arm': arm, 'gear__rod': rod, 'gear__wheel': roller, 'gear__fork_centre': fork, 'gear__nosewheel_centre': front,
                          'gear__upper_centre': upper, 'gear__lower_centre': lower}


def blade_antenna(geo, x, y, high, chord, down=False, rake=.6, z=0., tone='white'):
    """A swept blade antenna on its base plate."""
    s = -1 if down else 1
    rows = []
    for t in (0, .5, .9, 1.0):
        c = chord * (1 - .45 * t) * (.8 if t == 1 else 1)
        e = ellipse(c / 2, .0045 * (1 - .4 * t) * (.4 if t == 1 else 1) + .0005, 14)
        rows.append([(x - rake * high * t + a, y + s * high * t, z + b) for a, b in e])
    geo.loft(tone, rows)
    base = [[(x + a, y + s * h, z + b) for a, b in ellipse(chord * k, .020 * k / .62, 18)] for h, k in ((-.012, .66), (.002, .62), (.0035, .57))]
    geo.loft(tone, base)


def fittings():
    """Antennas, lamps and ports on the centre line and the sides: (starboard, centre)."""
    side, centre = Geo(), Geo()
    crown, keel = (lambda x: float(HULL.crown(x)[0])), (lambda x: float(HULL.keel(x)[0]))
    blade_antenna(centre, .10, crown(.10) - .003, .150, .100)
    blade_antenna(centre, -1.35, crown(-1.35) - .002, .105, .080)
    blade_antenna(centre, 1.05, keel(1.05) + .002, .070, .085, down=True)
    blade_antenna(centre, -.75, keel(-.75) + .002, .060, .070, down=True, tone='dark')
    for x, r in ((.42, .042), (-.42, .034)):                                  # satellite navigation pucks
        centre.revolve('white', [(r * 1.12, -.006), (r * 1.10, .003), (r, .008), (r * .80, .0135), (r * .45, .0165), (0, .0175)], (x, crown(x), 0), HULL(np.array([[float(HULL.a_of(x)), 0.]]))[1][0], 22)
    for x, y, s in ((-.92, crown(-.92), 1), (.35, keel(.35), -1)):               # anti-collision beacons
        centre.revolve('alloy', [(.034, -.008), (.034, .005), (.028, .007)], (x, y, 0), (0, s, 0), 22)
        centre.revolve('red', [(.026, .007), (.0265, .020), (.023, .032), (.014, .039), (0, .0415)], (x, y, 0), (0, s, 0), 20)
    top = 2.340
    centre.revolve('clear', [(.0085, -.004), (.0085, .0)], (-3.985, top - .002, 0), (0, 1, 0), 10)
    centre.tube('dark', curve([(-1.95, crown(-1.95) - .004, 0), (-1.96, crown(-1.95) + .10, 0), (-2.03, crown(-1.95) + .20, 0)], 5), np.linspace(.0035, .0014, 11), 6)
    # tail cone: closing lamp and tie-down
    end = HULL(np.array([[0., 0.]]))[0][0]
    centre.revolve('alloy', [(.032, -.010), (.032, .004), (.026, .007)], end, (-1, 0, 0), 20)
    centre.revolve('clear', [(.026, .007), (.022, .017), (.010, .023), (0, .024)], end, (-1, 0, 0), 18)
    for x, y, r in ((-1.45, .60, .010), (-1.52, .60, .010), (3.02, .70, .014)):   # static ports, outside air probe
        p, n = HULL(ab([(x, y)]))
        side.revolve('steel', [(r, -.001), (r * .94, .0012), (r * .30, .0012)], p[0], n[0], 16)
        side.revolve('shade', [(r * .30, .0012), (0, .0010)], p[0], n[0], 8)
    # charging port cover beside the battery bay
    p, n = HULL(ab([(.60, .575)]))
    f = frame_on(n[0])
    q = rounded([(-.055, -.055), (.055, -.055), (.055, .055), (-.055, .055)], .016, .04)
    rows = [HULL(ab([(p[0][0] + a * k, .575 + b * k) for a, b in q]), -h)[0] for k, h in ((1.0, .0002), (.985, .0024), (.95, .0030))]
    side.grid('white', rows, outward=('from', p[0] - n[0] * .05), close_v=True)
    side.fan('white', rows[-1], n[0])
    side.revolve('steel', [(.008, .0025), (.007, .0045), (0, .0045)], p[0] + f[0] * .036, n[0], 10)
    # step below the door
    s = float(HULL.half_width(1.52, .36)[0])
    side.tube('white', curve([(1.60, .40, s - .03), (1.60, .345, s + .055), (1.585, .335, s + .085), (1.45, .335, s + .085), (1.435, .345, s + .055), (1.435, .40, s - .03)], 5), .0095, 8)
    side.box('rubber', (1.5175, .3455, s + .085), (.13, .004, .024), None, .001)
    return side, centre


# ---------------------------------------------------------------- assembly

def build(level):
    """{node name: Geo}. Names ending in _centre are symmetrical about the centre plane and are not mirrored."""
    out = {}
    skin, glass, panel, pane = hull(level)
    static, aileron = wing(level)
    tail_static, rudder, elevator = tail(level)
    pods = Geo()
    for k, (hub, z) in PODS.items():
        pod(pods, aileron, hub, z, level, z > 1.9)
    side, centre, moving = gear(level)
    out |= {'body__hull': skin, 'body__wing': static, 'body__tail': tail_static, 'body__pods': pods, 'body__gear': side, 'body__noseleg_centre': centre, **moving,
            'motor__case': tip_motor(level), 'nacelle__body': tip_nacelle(level), 'tiphub__spinner': tip_hub(level)}
    # the tip blades' radius is what gives the recorded span
    lo, hi = .74, .82
    for _ in range(30):
        mid = (lo + hi) / 2
        lo, hi = (mid, hi) if TIP_HUB[2] + reach(0, mid) < SPAN_HALF else (lo, mid)
    out['tipblades__blades'] = tip_blades(level, (lo + hi) / 2)
    hub, blade = Geo(), Geo()
    lift_hub(hub, level), lift_blades(blade, level)
    out |= {'lifthub__spinner': hub, 'liftblades__blades': blade}
    if level == 0:
        a, b = fittings()
        out |= {'body__joint': tip_mount(), 'glass__hull': glass, 'door__panel': panel, 'doorglass__pane': pane, 'aileron__surface': aileron, 'elevator__surface': elevator,
                'rudder__surface': rudder, 'body__fittings': a, 'body__fittings_centre': b}
        import x57_cabin
        out |= x57_cabin.build(HULL, outlines())
    out = {k: v for k, v in out.items() if v.triangles()}
    if level == 0:                                    # nose and rudder end exactly on the recorded box (2 mm and 5 mm, eased in over .35 m)
        ends = [f(p[:, 0].max() if f is max else p[:, 0].min() for g in out.values() for chunk in g.parts.values() for p, _, _ in chunk) for f in (min, max)]
        for g in out.values():
            for chunk in g.parts.values():
                for p, _, _ in chunk:
                    for end, sign in zip(ends, (-1, 1)):
                        far = p[:, 0] * sign > 4.0
                        p[far, 0] = sign * (4.0 + (p[far, 0] * sign - 4.0) * (LENGTH_HALF - 4.0) / (end * sign - 4.0))
    return out


def main():
    import x57_export
    args = sys.argv[sys.argv.index('--') + 1:]
    x57_export.run(build, Path(args[0]), args[1:])


if __name__ == '__main__':
    main()
