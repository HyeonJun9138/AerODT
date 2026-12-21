"""The baggage bay behind the KP-2A's second row (2026-11-23).

The KP-2A carries four passengers in two rows facing each other; the space behind the second row, back to the aft
bulkhead, is for their baggage (user, 2026-11-23: it was a four-seater to begin with). The cabin kit's third row
stood there (kp2a_cabin_finish.py retires it). This fits the bay:
  * a low divider behind the second row, across the cabin from wall to wall, so that nothing on the floor slides
    under the seats: a moulded panel with a brushed cap, cut to the lining's own section;
  * tie-down rings in the floor;
  * the baggage itself: two cabin cases standing against the bulkhead, each under a strap, and a holdall in front
    of them. LUGGAGE lists them; an empty tuple leaves the bay empty.
It is fitted after the lining (kp2a_cabin_liner.py), whose section it reads, and carries the cabin's source
materials, so the cabin finish (kp2a_interior_finish.py) treats it like everything else in the cabin.
Illustrative: not a certified baggage restraint.
"""
from __future__ import annotations

import math

import numpy as np

import kp2a_cabin_liner as liner
from cabin_detail_geometry import Furniture
from kp2a_scale import UNIT                # file units per metre (true size, 10.0 m span, since 2026-12-14)

VERSION = 'kp2a_baggage_bay_20261214'
FLOOR_Y = liner.FLOOR_Y
DIVIDER_X = (-0.045, -0.013)               # clear of the second row's backs, which reach x = -0.0055 at the top
DIVIDER_HEIGHT = 0.30 * UNIT               # what a case leans on
DIVIDER_CELL, DIVIDER_COLUMNS, DIVIDER_TUCK = 0.03, 24, 0.004
CASE = (0.23, 0.55, 0.38)                  # a cabin case, metres: depth, height, width
WHEEL = 0.034 * UNIT
STRAP = (0.047 * UNIT, 0.003)              # webbing width, and how far it stands off what it holds
# what stands in the bay: kind, (x, z) of its middle on the floor, turn about the vertical in degrees, finish
# The flat floor ends at x = -0.45 (the belly rises behind it) and is 0.26 to 0.40 wide each side: the cases stand
# just ahead of its end, side by side (each 0.38 m wide).
LUGGAGE = (('case', (-0.352, -0.142), 3.0, 'case_dark'),
           ('case', (-0.350, 0.146), -4.0, 'case_light'),
           ('holdall', (-0.162, 0.02), 84.0, 'bag'))
RINGS = ((-0.06, -0.29), (-0.06, 0.29), (-0.25, -0.31), (-0.25, 0.31))     # tie-down rings, (x, z)

# source materials: the cabin finish maps each to one of the cabin's finishes
MATERIALS = {
    'panel': ('detailed_cabin_20260923_panel', None),
    'metal': ('detailed_cabin_20260923_metal', None),
    'trim': ('Cabin_trim', None),
    'strap': ('detailed_cabin_20260923_belt', None),
    'case_dark': ('KP2A_baggage_case_dark', (0.035, 0.038, 0.042)),
    'case_light': ('KP2A_baggage_case_light', (0.50, 0.46, 0.40)),
    'bag': ('KP2A_baggage_leather', (0.23, 0.13, 0.07)),
}


def _materials(doc):
    out = {}
    for key, (name, colour) in MATERIALS.items():
        found = next((i for i, m in enumerate(doc['materials']) if m.get('name') == name), None)
        if found is None:
            if colour is None:
                raise ValueError(f'KP-2A baggage bay: the cabin material {name} is missing')
            doc['materials'].append({'name': name, 'pbrMetallicRoughness': {'baseColorFactor': [*colour, 1.0],
                                                                             'roughnessFactor': 0.5, 'metallicFactor': 0.0}})
            found = len(doc['materials']) - 1
        out[key] = found
    return out


def _place(target, piece, middle, turn_deg):
    """Add a piece built about its own origin, turned about the vertical and moved to `middle`."""
    a = math.radians(turn_deg)
    turn = np.array([[math.cos(a), 0, math.sin(a)], [0, 1, 0], [-math.sin(a), 0, math.cos(a)]])
    for material, (vertices, normals, uv, indices) in piece.parts.items():
        target.append(material, np.array(vertices) @ turn.T + middle, np.array(normals) @ turn.T, uv, indices)


def _ribbon(piece, material, path, width, across):
    """A flat band along `path`, `width` wide in the direction `across`, facing away from the turn of the path."""
    path = np.array(path, float)
    across = np.array(across, float)
    vertices, normals = [], []
    for i, point in enumerate(path):
        along = path[min(i + 1, len(path) - 1)] - path[max(i - 1, 0)]
        normal = np.cross(along, across)
        normal /= np.linalg.norm(normal)
        vertices += [point - across * width / 2, point + across * width / 2]
        normals += [normal, normal]
    indices = []
    for i in range(len(path) - 1):
        a = 2 * i
        indices += [a, a + 3, a + 1, a, a + 2, a + 3]              # wound to the side the normals face
    piece.append(material, vertices, normals, [[v[0] * 20, v[2] * 20 + v[1] * 20] for v in vertices], indices)


def cabin_case(m, shell):
    """A hard cabin case standing on its wheels: shell, the seam where it opens, handles, and a strap over it.
    Built about the middle of its foot; depth along X, width along Z."""
    depth, height, width = (v * UNIT for v in CASE)
    piece = Furniture()
    middle = WHEEL + height / 2
    piece.box(m[shell], [0, middle, 0], [depth, height, width], 0.045 * UNIT, grain=10)
    piece.ring(m['trim'], [0, middle, 0], width + 0.004, height + 0.004, 0.047 * UNIT, 0.004)      # the seam
    top = WHEEL + height
    for z in (-0.055 * UNIT, 0.055 * UNIT):                    # the pull handle, pushed home
        piece.tube(m['metal'], [[-depth * 0.28, top - 0.01, z], [-depth * 0.28, top + 0.022 * UNIT, z]], 0.006 * UNIT, 8)
    piece.box(m['trim'], [-depth * 0.28, top + 0.028 * UNIT, 0], [0.026 * UNIT, 0.018 * UNIT, 0.15 * UNIT], 0.006 * UNIT)
    grip = [[depth * 0.12, top - 0.004, z] for z in (-0.07 * UNIT, 0.07 * UNIT)]
    piece.tube(m['trim'], [grip[0], [depth * 0.12, top + 0.02 * UNIT, -0.05 * UNIT], [depth * 0.12, top + 0.02 * UNIT, 0.05 * UNIT], grip[1]],
               0.007 * UNIT, 8)                                 # the carrying handle
    for x in (-depth * 0.32, depth * 0.32):
        for z in (-width * 0.36, width * 0.36):
            piece.box(m['trim'], [x, WHEEL * 0.55, z], [WHEEL * 0.9, WHEEL * 1.1, WHEEL * 0.7], WHEEL * 0.3)
    # A strap from the floor in front, over the top and down behind it.
    reach, lift, off = depth / 2 + STRAP[1], top + STRAP[1], 0.03 * UNIT
    path = [[reach + off, 0.004, 0], [reach, 0.03 * UNIT, 0], [reach, top - 0.03 * UNIT, 0], [reach - 0.02 * UNIT, lift, 0],
            [-reach + 0.02 * UNIT, lift, 0], [-reach, top - 0.03 * UNIT, 0], [-reach, 0.03 * UNIT, 0], [-reach - off, 0.004, 0]]
    _ribbon(piece, m['strap'], path, STRAP[0], [0, 0, 1.0])
    piece.box(m['metal'], [reach + 0.002, top * 0.55, 0], [0.008 * UNIT, 0.05 * UNIT, STRAP[0] * 1.25], 0.003 * UNIT)   # its buckle
    return piece


def holdall(m, finish):
    """A leather holdall lying on the floor: body, two handles and its end patches. Length along X."""
    length, height, width = 0.52 * UNIT, 0.26 * UNIT, 0.27 * UNIT
    piece = Furniture()
    piece.box(m[finish], [0, height / 2, 0], [length, height, width], 0.11 * UNIT, grain=10)
    for z in (-0.045 * UNIT, 0.045 * UNIT):
        arc = [[x, height - 0.01 + 0.085 * UNIT * math.sin(math.pi * k / 8), z * (1 - 0.5 * math.sin(math.pi * k / 8))]
               for k, x in enumerate(np.linspace(-0.11 * UNIT, 0.11 * UNIT, 9))]
        piece.tube(m[finish], arc, 0.008 * UNIT, 8)
    piece.ring(m['trim'], [0, height / 2 + 0.02 * UNIT, 0], 0.012, 0.012, 0.004, 0.0015, plane='xz')     # the zip's pull
    for x in (-length / 2 + 0.01, length / 2 - 0.01):
        piece.box(m['trim'], [x, height / 2, 0], [0.012 * UNIT, 0.09 * UNIT, 0.12 * UNIT], 0.004 * UNIT)
    return piece


def _divider(bay, m, stations, angles, radius):
    """The low wall behind the second row, cut to the lining's section at that station."""
    x_back, x_front = DIVIDER_X
    i = int(np.abs(stations - 0.5 * (x_back + x_front)).argmin())
    ys = liner.AXIS_Y + radius[i] * np.cos(angles)
    zs = radius[i] * np.sin(angles)
    ring = np.c_[ys, zs]
    following = np.roll(ring, -1, axis=0)

    def reach(y, sign):                                       # how far the lining stands from the middle at this height
        (y0, z0), (y1, z1) = ring.T, following.T
        crosses = ((y0 - y) * (y1 - y) <= 0) & (y0 != y1) & (np.minimum(z0, z1) * sign > 0)
        if not crosses.any():
            raise ValueError('KP-2A baggage bay: the lining has no wall at the divider')
        z = z0[crosses] + (z1[crosses] - z0[crosses]) * (y - y0[crosses]) / (y1[crosses] - y0[crosses])
        return float(np.abs(z).max()) + DIVIDER_TUCK
    top = FLOOR_Y + DIVIDER_HEIGHT
    heights = np.linspace(FLOOR_Y - 0.01, top, max(2, int(round(DIVIDER_HEIGHT / DIVIDER_CELL)) + 1))
    rows = [np.linspace(-reach(y, -1), reach(y, 1), DIVIDER_COLUMNS + 1) for y in heights]
    for x, facing in ((x_front, 1.0), (x_back, -1.0)):
        vertices = [[x, y, z] for y, row in zip(heights, rows) for z in row]
        indices = []
        for r in range(len(heights) - 1):
            for k in range(DIVIDER_COLUMNS):
                a, b = r * (DIVIDER_COLUMNS + 1) + k, (r + 1) * (DIVIDER_COLUMNS + 1) + k
                quad = [a, b, b + 1, a, b + 1, a + 1]
                indices += quad if facing > 0 else [quad[j] for j in (0, 2, 1, 3, 5, 4)]
        bay.append(m['panel'], vertices, [[facing, 0, 0]] * len(vertices), [[v[2] * 12, v[1] * 12] for v in vertices], indices)
    cap = [[x, top, z] for z in rows[-1] for x in (x_back, x_front)]
    indices = []
    for k in range(DIVIDER_COLUMNS):
        a = 2 * k
        indices += [a, a + 3, a + 1, a, a + 2, a + 3]              # wound to face up
    bay.append(m['metal'], cap, [[0, 1, 0]] * len(cap), [[v[2] * 12, v[0] * 12] for v in cap], indices)
    return {'x': [x_back, x_front], 'top_y': round(top, 4), 'width': round(float(rows[-1][-1] - rows[-1][0]), 4)}


def fit_baggage_bay(doc, blob):
    """Fit the bay into the unbatched KP-2A (doc and its bytearray, changed in place). Returns the record."""
    cabin = next((i for i, n in enumerate(doc['nodes']) if n.get('name') == liner.CABIN), None)
    if cabin is None:
        raise ValueError('KP-2A baggage bay: the cabin node is missing')
    m = _materials(doc)
    stations, angles, _, radius = liner.measure(liner.Structure(doc, blob))
    bay = Furniture()
    record = {'version': VERSION, 'tool': 'project_support/tools/visual_assets/kp2a_baggage_bay.py',
              'divider': _divider(bay, m, stations, angles, radius), 'tie_down_rings': len(RINGS), 'luggage': []}
    for x, z in RINGS:
        arc = [[x + 0.014 * math.cos(a), FLOOR_Y + 0.002 + 0.012 * math.sin(a), z] for a in np.linspace(0, math.pi, 7)]
        bay.tube(m['metal'], arc, 0.0022, 6)
        bay.box(m['metal'], [x, FLOOR_Y + 0.0015, z], [0.045, 0.003, 0.022], 0.001)
    for kind, (x, z), turn, finish in LUGGAGE:
        piece = cabin_case(m, finish) if kind == 'case' else holdall(m, finish)
        _place(bay, piece, [x, FLOOR_Y, z], turn)
        record['luggage'].append({'kind': kind, 'at': [x, z], 'turn_deg': turn, 'finish': MATERIALS[finish][0]})
    doc['nodes'].append({'name': 'KP2A_cabin_baggage_bay', 'mesh': bay.write(doc, blob, 'KP2A_cabin_baggage_bay')})
    doc['nodes'][cabin].setdefault('children', []).append(len(doc['nodes']) - 1)
    doc['buffers'] = [{'byteLength': len(blob)}]
    return record
