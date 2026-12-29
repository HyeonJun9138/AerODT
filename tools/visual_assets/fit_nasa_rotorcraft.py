"""Reads the outer shapes of the four NASA rotorcraft off their original models: fit_nasa_shapes.py, with what a
helicopter needs on top of it.

  python tools/visual_assets/fit_nasa_rotorcraft.py ASSET ORIGINAL.glb OUT.json

Two hulls are written: `hull` is the cabin's own shell (the lining follows it), `skin` the same with the fairings on its
roof grown into it (engine cowling, mast fairing, shaft fairing), so that panel lines, inlets and paint run over both.
The numbers are kept in blender/nasa_shapes/ASSET.json; this is only needed again if an original model changes.
"""
import json
import math
import sys
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
from blender import nasa_hull  # noqa: E402
from fit_nasa_shapes import fit_hull, section, slice_, triangles  # noqa: E402
from glb_scene import read_glb  # noqa: E402


def solid(rows):
    """Triangles of a loft of closed rings, both ends closed."""
    out = []
    for a, b in zip(rows, rows[1:]):
        c, d = np.roll(a, -1, 0), np.roll(b, -1, 0)
        out += [np.stack([a, b, d], 1), np.stack([a, d, c], 1)]
    for r in (rows[0], rows[-1]):
        out.append(np.stack([np.tile(r.mean(0), (len(r), 1)), r, np.roll(r, -1, 0)], 1))
    return np.concatenate(out)


def doghouse():
    """The quiet helicopter's roof housing: gearbox, two engines and the fan of the tail boom under one smooth cowl, on the
    height and breadth of the four overlapping bodies of the original."""
    top = nasa_hull.curve([(-1.62, 2.300), (-1.35, 2.385), (-1.05, 2.470), (-.65, 2.560), (-.20, 2.632), (.30, 2.668), (.90, 2.678), (1.50, 2.676), (1.95, 2.628), (2.37, 2.494), (2.80, 2.294), (3.02, 2.13)])
    wide = nasa_hull.curve([(-1.62, .10), (-1.35, .37), (-1.10, .555), (-.75, .690), (-.30, .738), (.05, .738), (.50, .700), (1.00, .660), (1.60, .610), (2.15, .530), (2.60, .390), (2.85, .24), (3.02, .05)])
    t, rows = np.linspace(0, 2 * math.pi, 72, endpoint=False), []
    for x in np.linspace(-1.60, 3.0, 70):
        w, h, e = float(wide(x)), float(top(x)) - 2.0, 2 / 2.7
        rows.append(np.column_stack([np.full(len(t), x), 2.0 + h * np.sign(np.sin(t)) * np.abs(np.sin(t)) ** e, w * np.sign(np.cos(t)) * np.abs(np.cos(t)) ** e]))
    return solid(rows)


QUAD_AXIS = [(-2.82, 2.390), (-2.55, 2.27), (-2.2, 2.06), (-1.8, 1.86), (-1.4, 1.72), (-1.0, 1.63), (-.5, 1.59), (.3, 1.565), (1.0, 1.54), (1.7, 1.48), (2.4, 1.40), (3.0, 1.345), (3.6, 1.305)]
SPECS = {
    'nasa_side_by_side': dict(
        hull='VSP_Fuselage_***.main', extra=['VSP_Fuselage_***.fairing'], middle=.42849,
        axis=[(-4.75, 1.663), (-3.8, 1.625), (-2.9, 1.58), (-2.0, 1.50), (-1.2, 1.38), (-.5, 1.22), (.1, 1.03), (.8, .95), (1.6, .93), (2.5, .92), (3.1, .86), (3.7, .73), (4.2, .60), (4.56, .54)],
        surfaces={'tail': ('VSP_Tail_1_156.tails12', 'z', [.60, .90, 1.10, 1.34]), 'wing': ('VSP_Wing_1', 'z', [.45, 1.2, 2.2, 3.2])}),
    'nasa_qsmr': dict(
        hull='VSP_Fuselage', extra=[doghouse], middle=0., tail=(-5.70, -5.985),
        axis=[(-6.45, 2.045), (-4.0, 2.027), (-1.9, 2.010), (-1.5, 1.98), (-1.1, 1.87), (-.6, 1.69), (-.1, 1.55), (.5, 1.50), (1.3, 1.47), (2.1, 1.42), (2.8, 1.34), (3.4, 1.20), (3.9, 1.04), (4.27, .93)],
        surfaces={'stabiliser': ('VSP_Tail_1', 'z', [.05, .6, 1.2]), 'endplate': ('VSP_Tail_2', 'y', [1.80, 2.1, 2.4, 2.7, 2.96])}),
    'nasa_quadrotor_collflap': dict(
        hull='VSP_Fuselage-100_cabin', extra=['VSP_EngineGroup-5-cowling'], middle=0., axis=QUAD_AXIS,
        surfaces={'front': ('VSP_Rotor-2-support', 'z', [.20, .6, 1.2, 2.0, 2.8, 3.5, 3.72]), 'rear': ('VSP_Rotor-4-support', 'z', [.10, .5, .72, 1.4, 2.2, 3.0, 3.6])}),
    'nasa_quadrotor_rpm': dict(
        hull='VSP_Fuselage-100_cabin', extra=['VSP_EngineGroup-5-cowling'], middle=0., axis=[(round(x - .23581, 5), y) for x, y in QUAD_AXIS],
        surfaces={'front': ('VSP_Rotor-2-support', 'z', [.20, 1.2, 2.2, 2.5, 3.2, 4.4, 5.6, 6.32]), 'rear': ('VSP_Rotor-4-support', 'z', [.10, .8, 1.2, 1.8, 2.4, 3.4, 4.6, 5.8, 6.32])}),
}


def radii(tri, xs, line, middle, turns):
    """How far the outside stands from the axis at each station, each way round; 0 where there is nothing."""
    out = np.zeros((len(xs), len(turns)))
    for i, x in enumerate(xs):
        s = slice_(tri, 0, x)
        if not len(s):
            continue
        s = s[:, :, 1:] - (float(line(x)), middle)
        for j, a in enumerate(turns):
            d = np.array((math.sin(a), math.cos(a)))                     # (up, right)
            u, v = s[:, 0] @ (-d[1], d[0]), s[:, 1] @ (-d[1], d[0])
            m = (u < 0) != (v < 0)
            f = u[m] / (u[m] - v[m])
            r = (s[m, 0] + (s[m, 1] - s[m, 0]) * f[:, None]) @ d
            out[i, j] = max(r.max(initial=0), 0)
    return out


def grown(bare, more, spec, soft=.11):
    """The hull with the bodies on its roof grown out of it: the greater of the two radii, the crease between them filled."""
    line, turns = nasa_hull.curve(spec['axis']), np.linspace(-math.pi, math.pi, 121)[:-1]
    x0, x1 = bare[:, :, 0].min(), bare[:, :, 0].max()
    xs = (x0 + x1) / 2 + (x1 - x0) / 2 * np.cos(np.linspace(math.pi - .012, .012, 210))
    a, b = radii(bare, xs, line, spec['middle'], turns), radii(more, xs, line, spec['middle'], turns)
    r = np.maximum(a, b) + np.maximum(soft - np.abs(a - b), 0) ** 2 / (4 * soft) * (b > 0) * np.clip(b / np.maximum(a, 1e-6), 0, 1) ** 4
    k = np.array([.25, .5, .25])
    for _ in range(3):                                                  # the join only, along and round
        edge = np.exp(-((a - b) / soft) ** 2) * (b > 0)
        round_ = sum(w * np.roll(r, i, 1) for i, w in zip((-1, 0, 1), k))
        round_[1:-1] = sum(w * round_[1 + i:len(r) - 1 + i] for i, w in zip((-1, 0, 1), k))
        r = r + (round_ - r) * edge
    rows = [np.column_stack([np.full(len(turns), x), float(line(x)) + q * np.sin(turns), spec['middle'] + q * np.cos(turns)]) for x, q in zip(xs, r)]
    return solid(rows)


def main(asset, source, out):
    spec = SPECS[asset]
    doc, blob = read_glb(Path(source))
    bare = triangles(doc, blob, spec['hull'])
    if 'tail' in spec:                                                  # the boom stops short, inside the thruster that turns on its end
        x0, x1 = spec['tail']
        end = bare[:, :, 0].min()
        bare[:, :, 0] = np.where(bare[:, :, 0] < x0, x0 + (bare[:, :, 0] - x0) * (x1 - x0) / (end - x0), bare[:, :, 0])
    more = [triangles(doc, blob, e) if isinstance(e, str) else e() for e in spec['extra']]
    size = 64
    shape = {'hull': fit_hull(bare, spec['axis'], spec['middle'], size), 'skin': fit_hull(grown(bare, np.concatenate(more), spec), spec['axis'], spec['middle'], size), 'surfaces': {}}
    for name, (node, span, at) in spec['surfaces'].items():
        tri = triangles(doc, blob, node)
        tri = tri[tri[:, :, 2].max(1) > spec['middle']]                  # the starboard one
        if span == 'y':
            tri = tri[tri[:, :, 2].min(1) > spec['middle']]
        shape['surfaces'][name] = {'span': span, 'sections': [section(tri, {'y': 1, 'z': 2}[span], a) for a in at]}
        for r in shape['surfaces'][name]['sections']:
            print(name, r['at'], 'x', r['te'], r['le'], 'thick %.3f' % max(a - b for a, b in zip(r['top'], r['low'])), 'mid %.3f' % ((r['top'][10] + r['low'][10]) / 2))
    Path(out).write_text(json.dumps(shape, separators=(',', ':')) + '\n', newline='\n')


if __name__ == '__main__':
    main(*sys.argv[1:4])
