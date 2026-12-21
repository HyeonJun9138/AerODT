"""A fitted one-piece lining for the KP-2A cabin and cockpit (2026-11-23).

The cabin's walls and ceiling were several things laid over one another: the airframe's own inner skin (a few
hundred large facets), panels fitted to it later, a ceiling panel that the wing's underside came down through
(the middle of the ceiling was the wing's white paint), and a strip of bare paint along the floor. Every piece
shaded differently and the facets showed.

This lines the inside the way a completion centre does: one smooth skin, a little inside the structure, cut out
for the glazing and split at the doors. It is measured, not drawn: from a line along the cabin's middle a ray
is cast outward in every direction at every station, and whatever structure it meets first (fuselage, wing,
door, sill, or glass) decides what goes there:
  * structure  -> lining, INSET inside it (after smoothing, so that the facets of the skin do not show);
  * a door     -> the same, as a separate piece that belongs to the door and opens with it;
  * glass      -> nothing: the edge of the lining is traced along the edge of the glass and tucked back to the
                  frame, the way a panel's edge is wrapped.
The lining is a lighter cloth above the waist line and a darker moulded panel below it, parted by a slim
brushed strip; these run along the cabin because the waist is one direction from the middle line.
The pieces it replaces are taken out, the ceiling lamps are set back under the new ceiling, and nothing of the
exterior, the glazing, the doors' motion or the seats is touched.

The cabin kit's rear wall goes too. The kit was laid out with its last row at x = -0.01 and a wall with a door
behind it at x = -0.2; the KP-2A cabin was later given three rows at a wider pitch (kp2a_cabin_finish.py), which
put the third row at x = -0.33, behind that wall, with the wall through its cushions. The KP-2A now carries four
in two rows, and the space from the second row back to the aft bulkhead (kp2a_cabin_lining.py) is the baggage bay
(kp2a_baggage_bay.py), open to the cabin: the lining is carried back to the bulkhead. The floor ends where it did,
at x = -0.45: behind that the fuselage's belly rises above floor height, and the lining over it is the bay's rear.
"""
from __future__ import annotations

import math

import numpy as np

from glb_scene import accessor, node_matrix

VERSION = 'kp2a_cabin_liner_20261123'
AXIS_Y = 1.05                     # the middle line the lining is measured from (file units)
AFT, FORWARD = -0.60, 2.64        # from the aft bulkhead to the nose glazing
STATION = 0.025                   # spacing along the cabin
STEP_DEG = 2.0                    # spacing around it
INSET = 0.012                     # the lining stands this far inside the structure
LOWEST = 0.57                     # nothing is lined below this height: the floors and their side boxes cover it
WAIST_DEG = 103.0                 # the waist line, measured from straight up
STRIP_DEG = 0.9                   # half the height of the strip along the waist, as an angle
STRIP_PROUD = 0.004               # how far the strip stands out of the wall
SMOOTH = 3.5                      # the skin's facets are smoothed over this many samples
REACH = 3                         # and the lining keeps inside the nearest structure within this many samples
SEAL = 0.003                      # at an opening the lining's edge is tucked this far into the structure
FRAME_LIP = 0.025                 # the glazing's frame trims stand up to this far in from the skin: the lining's edge
                                  # goes behind them (measured 0.022 at the side windows' headers)
BISECTIONS = 11
CLOSE = 0.05                      # an old lining face this near the new lining (or beyond it) is replaced by it
LAMP_Z, LAMP_DROP, LAMP_SIZE = 0.23, 0.005, (0.019, 0.009)   # the two ceiling lamps: where, how far below, section
LAMP_X = (-0.52, 1.46)
REAR_WALL = -0.12                 # everything of the old cabin kit aft of this is its rear wall and what hung on it
FLOOR_Y = 0.639                   # the passenger floor's height
CABIN, BULKHEAD = 'AeroDT_Cabin', 'KP2A_cabin_aft_bulkhead'
WALL_CELL, WALL_COLUMNS, WALL_TUCK = 0.03, 30, 0.004   # the aft wall's rows, its faces per row, and its reach behind the lining

NONE, BODY, DOOR_A, DOOR_B = 0, 1, 2, 3
STRUCTURE = ('KP2A_Parts_KP2A_Body', 'KP2A_Parts_KP2A_Wing')       # in the node's name (BodyWindow included)
STATIC_EXTRA = ('KP2A_fixed_sill_left', 'KP2A_fixed_sill_right')
DOORS = ('KP2A_door_panel_right', 'KP2A_door_panel_left')
OLD_LINING_NODES = ('detailed_cabin_20260923_lining_', 'KP2A_passenger_ceiling', 'KP2A_fixed_sill_left_liner',
                    'KP2A_fixed_sill_right_liner')
OLD_CABIN = 'detailed_cabin_20260923'
OLD_LINER, OLD_PANEL, LAMP = 'detailed_cabin_20260923_liner', 'detailed_cabin_20260923_panel', 'detailed_cabin_20260923_light'
UPPER, LOWER, STRIP = 'KP2A_cabin_liner_upper', 'KP2A_cabin_liner_lower', 'KP2A_cabin_liner_strip'
CARPET = 'detailed_cabin_20260923_carpet'
REAR_WALL_FITTINGS = ('detailed_cabin_20260923_shell', 'detailed_cabin_20260923_metal')   # its door and handle


def _worlds(doc):
    out = {}

    def walk(index, matrix):
        m = matrix @ node_matrix(doc['nodes'][index])
        out[index] = m
        for child in doc['nodes'][index].get('children', []):
            walk(child, m)
    for root in doc['scenes'][doc.get('scene', 0)]['nodes']:
        walk(root, np.eye(4))
    return out


def _triangles(doc, blob, index, matrix, glass):
    out = []
    for prim in doc['meshes'][doc['nodes'][index]['mesh']]['primitives']:
        if prim.get('mode', 4) != 4 or 'indices' not in prim:
            continue
        blended = doc['materials'][prim['material']].get('alphaMode') == 'BLEND' if 'material' in prim else False
        name = doc['materials'][prim['material']].get('name', '') if 'material' in prim else ''
        if blended != glass or (blended and 'Glass' not in name):
            continue
        p = accessor(doc, blob, prim['attributes']['POSITION']) @ matrix[:3, :3].T + matrix[:3, 3]
        f = accessor(doc, blob, prim['indices']).astype(np.int64).reshape(-1, 3)
        if len(f):
            out.append(p[f])
    return out


class Structure:
    """What a ray from the cabin's middle line meets first: fuselage or wing, a door, or glass."""

    def __init__(self, doc, blob):
        import open3d as o3d
        self.o3d = o3d
        worlds = _worlds(doc)
        triangles, kinds = [], []
        self.doors = {}
        for index, matrix in worlds.items():
            node = doc['nodes'][index]
            name = node.get('name', '')
            if 'mesh' not in node:
                continue
            if name in DOORS:
                kind = DOOR_A + DOORS.index(name)
                self.doors[kind] = (index, matrix)
            elif any(key in name for key in STRUCTURE) or name in STATIC_EXTRA:
                kind = BODY
            else:
                continue
            for glass, value in ((False, kind), (True, NONE)):
                for tri in _triangles(doc, blob, index, matrix, glass):
                    triangles.append(tri)
                    kinds.append(np.full(len(tri), value))
        if len(self.doors) != 2:
            raise ValueError('KP-2A lining: the two door panels were not found')
        tri = np.concatenate(triangles).astype(np.float32)
        self.kind = np.concatenate(kinds)
        self.scene = o3d.t.geometry.RaycastingScene()
        self.scene.add_triangles(o3d.core.Tensor(tri.reshape(-1, 3)), o3d.core.Tensor(np.arange(len(tri) * 3, dtype=np.uint32).reshape(-1, 3)))

    def cast(self, x, theta):
        """Kind met and distance to it, for rays from (x, AXIS_Y, 0) at angle theta from straight up toward +Z."""
        x, theta = np.asarray(x, float), np.asarray(theta, float)
        rays = np.zeros(x.shape + (6,), np.float32)
        rays[..., 0], rays[..., 1] = x, AXIS_Y
        rays[..., 4], rays[..., 5] = np.cos(theta), np.sin(theta)
        hit = self.scene.cast_rays(self.o3d.core.Tensor(rays))
        ids, distance = hit['primitive_ids'].numpy(), hit['t_hit'].numpy().astype(float)
        met = ids != self.scene.INVALID_ID
        kind = np.where(met, self.kind[np.where(met, ids, 0)], NONE)
        kind = np.where(met & (AXIS_Y + distance * np.cos(theta) < LOWEST), NONE, kind)
        return kind, np.where(met, distance, np.nan)


def _spread(values, mask, sigma):
    """Masked Gaussian smoothing over a grid that wraps around its second axis; also fills the unmasked."""
    import cv2
    pad = int(math.ceil(3 * sigma))
    def wrapped(a):
        a = np.pad(a, ((pad, pad), (0, 0)), mode='edge')
        return np.pad(a, ((0, 0), (pad, pad)), mode='wrap')
    weight = wrapped(mask.astype(np.float64))
    total = wrapped(np.where(mask, values, 0.0))
    k = 2 * pad + 1
    blurred = cv2.GaussianBlur(total, (k, k), sigma, borderType=cv2.BORDER_REPLICATE)
    norm = cv2.GaussianBlur(weight, (k, k), sigma, borderType=cv2.BORDER_REPLICATE)
    out = np.where(norm > 1e-6, blurred / np.maximum(norm, 1e-6), np.nan)
    return out[pad:-pad, pad:-pad]


def _nearest(values, mask, reach=REACH):
    """Smallest masked value within `reach` samples (wrapping around the second axis)."""
    best = np.where(mask, values, np.inf)
    out = best.copy()
    for di in range(-reach, reach + 1):
        moved = best if di == 0 else np.roll(best, di, axis=0)
        if di > 0:
            moved[:di] = np.inf
        elif di < 0:
            moved[di:] = np.inf
        for dj in range(-reach, reach + 1):
            out = np.minimum(out, np.roll(moved, dj, axis=1))
    return out


def measure(structure):
    """The grid: stations, angles (waist rows included), what each sample meets, and the lining's distance from
    the middle line at every sample (smoothed, never outside the structure, filled across glass)."""
    stations = np.arange(AFT, FORWARD + 1e-9, STATION)
    waist = math.radians(WAIST_DEG)
    strip = math.radians(STRIP_DEG)
    # Angles run from straight down, round by the +Z wall... no: by 180 to 540 degrees, so that the place where
    # the surface coordinate starts again is under the floor and not in the middle of the ceiling.
    centres = (2 * math.pi - waist, 2 * math.pi + waist)
    angles = [a for a in np.radians(np.arange(180.0, 540.0, STEP_DEG))
              if min(abs(a - centres[0]), abs(a - centres[1])) > strip * 1.6]
    for centre in centres:
        angles += [centre - strip, centre, centre + strip]
    angles = np.array(sorted(angles))
    x, theta = np.meshgrid(stations, angles, indexing='ij')
    kind, distance = structure.cast(x, theta)
    lined = kind != NONE
    raw = np.where(lined, distance, np.nan)
    inner = _nearest(raw, lined)
    smooth = _spread(np.where(np.isfinite(inner), inner, 0.0), np.isfinite(inner), SMOOTH)
    filled = _spread(np.where(lined, raw, 0.0), lined, SMOOTH * 2)
    radius = np.where(lined, np.minimum(smooth, raw), np.where(np.isfinite(smooth), smooth, filled)) - INSET
    radius = np.where(np.isfinite(radius), radius, np.nanmedian(radius))
    # The strip along the waist stands a little proud of the wall.
    proud = np.isin(angles, centres)
    radius[:, proud] -= STRIP_PROUD
    return stations, angles, kind, radius


def _point(x, theta, radius):
    x, theta, radius = np.broadcast_arrays(np.asarray(x, float), np.asarray(theta, float), np.asarray(radius, float))
    return np.stack([x, AXIS_Y + radius * np.cos(theta), radius * np.sin(theta)], axis=-1)


def _zone(angles, row):
    """Which finish the cells between angle rows `row` and `row + 1` take."""
    waist, strip = math.radians(WAIST_DEG), math.radians(STRIP_DEG)
    a = 0.5 * (angles[row] + (angles[row + 1] if row + 1 < len(angles) else angles[0] + 2 * math.pi)) % (2 * math.pi)
    a = min(a, 2 * math.pi - a)
    if abs(a - waist) < strip:
        return STRIP
    return UPPER if a < waist else LOWER


def tessellate(structure, stations, angles, kind, radius, wanted):
    """Triangles of the lining where samples meet `wanted`, with the edge traced where they stop meeting it.
    Returns positions, UV in file units along the surface, faces, and the finish of each face."""
    inside = kind == wanted
    count_x, count_a = inside.shape
    theta_next = np.r_[angles[1:], angles[0] + 2 * math.pi]
    grid = _point(stations[:, None], angles[None, :], radius)
    # Distance along the surface around the cabin, for cloth that does not stretch or break at the corners.
    step = np.linalg.norm(np.roll(grid, -1, axis=1) - grid, axis=2)
    around = np.c_[np.zeros(count_x), np.cumsum(step, axis=1)]
    vertices, uvs = [], []
    index_of = {}

    def corner(i, j):                       # j may be count_a: the first row again, a full turn further on
        key = (i, j)
        if key not in index_of:
            index_of[key] = len(vertices)
            vertices.append(grid[i, j % count_a])
            uvs.append((stations[i], around[i, j]))
        return index_of[key]

    # Crossings: grid edges with one end inside. Found together by bisection.
    crossing = []
    for i in range(count_x):
        for j in range(count_a + 1):
            jm = j % count_a
            if j < count_a and inside[i, jm] != inside[i, (j + 1) % count_a]:
                crossing.append((i, j, i, j + 1))
            if i + 1 < count_x and inside[i, jm] != inside[i + 1, jm]:
                crossing.append((i, j, i + 1, j))
    crossing = np.array(crossing, int).reshape(-1, 4)
    edge_vertex = {}
    returned_edge = {}
    if len(crossing):
        i0, j0, i1, j1 = crossing.T
        x0, x1 = stations[i0], stations[i1]
        turn = lambda j: np.where(j >= count_a, angles[0] + 2 * math.pi, angles[j % count_a])
        a0, a1 = turn(j0), turn(j1)
        from_inside = inside[i0, j0 % count_a]
        low, high = np.zeros(len(crossing)), np.ones(len(crossing))          # the crossing lies between
        for _ in range(BISECTIONS):
            middle = 0.5 * (low + high)
            met, _ = structure.cast(x0 + (x1 - x0) * middle, a0 + (a1 - a0) * middle)
            same = (met == wanted) == from_inside
            low, high = np.where(same, middle, low), np.where(same, high, middle)
        at = 0.5 * (low + high)
        r0, r1 = radius[i0, j0 % count_a], radius[i1, j1 % count_a]
        # At its edge the lining turns back to the structure it is fixed to (and a little into it), as a panel's
        # edge is wrapped: nothing behind the lining shows there, and a door's outline reads as a joint.
        inner = np.where(from_inside, low, high)
        met, reach = structure.cast(x0 + (x1 - x0) * inner, a0 + (a1 - a0) * inner)
        r = np.where((met == wanted) & np.isfinite(reach), reach + SEAL, r0 + (r1 - r0) * at)
        x, angle = x0 + (x1 - x0) * at, a0 + (a1 - a0) * at
        points = _point(x, angle, r)
        # The visible lip and the seam behind it must both follow the glass. Turning
        # back from the last complete grid row leaves a staircase in the pilot's view.
        # Fade into the existing side-window joint aft of the pilot.
        blend = np.clip((x - 1.65) / 0.10, 0.0, 1.0) if wanted == BODY else np.zeros_like(x)
        inner_r = np.minimum(r, r0 + (r1 - r0) * at)
        lip = _point(x, angle, r + blend * (inner_r - r))
        s0, s1 = around[i0, j0], around[i1, j1]
        for k in range(len(crossing)):
            index = len(vertices)
            edge_vertex[(i0[k], j0[k], i1[k], j1[k])] = index
            uv = (x[k], s0[k] + (s1[k] - s0[k]) * at[k])
            vertices.append(lip[k])
            uvs.append(uv)
            returned_edge[index] = (index, index)
            if blend[k] * (r[k] - inner_r[k]) > 1e-6:
                # Separate normals at the fold. Sharing them with the cabin face
                # paints the old grid as alternating dark and light triangles.
                start = len(vertices)
                returned_edge[index] = (start, start + 1)
                vertices.extend((lip[k], points[k]))
                uvs.extend((uv, (uv[0], uv[1] + np.linalg.norm(points[k] - lip[k]))))
    faces, zones, returns = [], [], []
    for i in range(count_x - 1):
        for j in range(count_a):
            ring = [(i, j), (i + 1, j), (i + 1, j + 1), (i, j + 1)]
            flags = [inside[a, b % count_a] for a, b in ring]
            if not any(flags):
                continue
            polygon = []
            for k in range(4):
                (a, b), (c, d) = ring[k], ring[(k + 1) % 4]
                if flags[k]:
                    polygon.append(corner(a, b))
                if flags[k] != flags[(k + 1) % 4]:
                    key = (a, b, c, d) if (a, b) < (c, d) else (c, d, a, b)
                    polygon.append(edge_vertex[key])
            zone = _zone(angles, j)
            for k in range(1, len(polygon) - 1):
                faces.append((polygon[0], polygon[k], polygon[k + 1]))
                zones.append(zone)
            for a, b in zip(polygon, polygon[1:] + polygon[:1]):
                if a in returned_edge and b in returned_edge:
                    # Close only the cut segments between neighbouring crossings.
                    a0, a1 = returned_edge[a]
                    b0, b1 = returned_edge[b]
                    if a1 != a0:
                        returns.append(len(faces))
                        faces.append((b0, a0, a1))
                        zones.append(zone)
                    if b1 != b0:
                        returns.append(len(faces))
                        faces.append((b0, a1, b1))
                        zones.append(zone)
    if not faces:
        return None
    position, uv, faces = np.array(vertices), np.array(uvs), np.array(faces)
    # Faces look at the middle line.
    tri = position[faces]
    normal = np.cross(tri[:, 1] - tri[:, 0], tri[:, 2] - tri[:, 0])
    centre = tri.mean(axis=1)
    inward = np.c_[np.zeros(len(centre)), AXIS_Y - centre[:, 1], -centre[:, 2]]
    flip = (normal * inward).sum(axis=1) < 0
    # The return turns through a right angle toward the glass. Looking
    # at the cabin axis here reversed alternating halves of the folded rim.
    # Retain both halves in the perimeter walk's original winding.
    flip[returns] = False
    faces[flip] = faces[flip][:, ::-1]
    degenerate = np.linalg.norm(normal, axis=1) < 1e-12
    return position, uv, faces[~degenerate], np.array(zones)[~degenerate]


def _append(doc, blob, array, kind, component, target=None, bounds=False):
    array = np.ascontiguousarray(array)
    blob.extend(b'\0' * (-len(blob) % 4))
    view = {'buffer': 0, 'byteOffset': len(blob), 'byteLength': array.nbytes}
    if target is not None:
        view['target'] = target
    blob.extend(array.tobytes())
    doc['bufferViews'].append(view)
    acc = {'bufferView': len(doc['bufferViews']) - 1, 'componentType': component, 'count': int(len(array)), 'type': kind}
    if bounds:
        acc['min'] = [float(v) for v in array.min(axis=0)]
        acc['max'] = [float(v) for v in array.max(axis=0)]
    doc['accessors'].append(acc)
    return len(doc['accessors']) - 1


def _material(doc, name, colour, rough, metallic=0.0, double_sided=False):
    found = next((i for i, m in enumerate(doc['materials']) if m.get('name') == name), None)
    if found is not None:
        return found
    doc['materials'].append({'name': name, 'pbrMetallicRoughness': {'baseColorFactor': [*colour, 1.0], 'roughnessFactor': rough,
                                                                     'metallicFactor': metallic}})
    if double_sided:
        doc['materials'][-1]['doubleSided'] = True
    return len(doc['materials']) - 1


def _write_mesh(doc, blob, name, position, uv, faces, zones, matrix, materials):
    """A node's mesh from scene-space triangles: one primitive per finish, in the node's own coordinates."""
    linear = matrix[:3, :3]
    inverse = np.linalg.inv(linear)
    normal = np.zeros_like(position)
    tri = position[faces]
    face_normal = np.cross(tri[:, 1] - tri[:, 0], tri[:, 2] - tri[:, 0])
    for k in range(3):
        np.add.at(normal, faces[:, k], face_normal)
    primitives = []
    for zone in sorted(set(zones.tolist())):
        chosen = faces[zones == zone]
        used, compact = np.unique(chosen, return_inverse=True)
        local = (position[used] - matrix[:3, 3]) @ inverse.T
        n = normal[used] @ linear
        n /= np.maximum(np.linalg.norm(n, axis=1, keepdims=True), 1e-12)
        attributes = {'POSITION': _append(doc, blob, local.astype(np.float32), 'VEC3', 5126, 34962, bounds=True),
                      'NORMAL': _append(doc, blob, n.astype(np.float32), 'VEC3', 5126, 34962)}
        attributes['TEXCOORD_0'] = _append(doc, blob, uv[used].astype(np.float32), 'VEC2', 5126, 34962)
        primitives.append({'attributes': attributes,
                           'indices': _append(doc, blob, compact.astype(np.uint32).reshape(-1, 1), 'SCALAR', 5125, 34963),
                           'material': materials[zone], 'mode': 4})
    doc['meshes'].append({'name': name, 'primitives': primitives})
    return len(doc['meshes']) - 1


def _retire(doc, blob, worlds, stations, angles, radius):
    """Take out the old lining where the new one stands: whole nodes fitted to the skin, and from the cabin box the
    faces near the walls. Floor-like faces (facing up, low) stay: they are floor, not wall."""
    removed = {}
    def lining_distance(points):
        r = np.hypot(points[:, 1] - AXIS_Y, points[:, 2])
        theta = np.mod(np.arctan2(points[:, 2], points[:, 1] - AXIS_Y), 2 * math.pi)
        i = np.clip(np.rint((points[:, 0] - stations[0]) / STATION).astype(int), 0, len(stations) - 1)
        j = np.abs(np.mod(theta[:, None] - angles[None, :] + math.pi, 2 * math.pi) - math.pi).argmin(axis=1)
        return r, radius[i, j], (points[:, 0] >= stations[0] - 0.02) & (points[:, 0] <= stations[-1] + 0.02)
    for index, matrix in worlds.items():
        node = doc['nodes'][index]
        name = node.get('name', '')
        if 'mesh' not in node or not (name.startswith(OLD_LINING_NODES) or name == OLD_CABIN):
            continue
        mesh = dict(doc['meshes'][node['mesh']])
        kept = []
        for prim in mesh['primitives']:
            material = doc['materials'][prim['material']].get('name', '')
            if material == LAMP and name.startswith('KP2A_passenger_ceiling'):
                removed[name] = removed.get(name, 0) + doc['accessors'][prim['indices']]['count'] // 3
                continue                                      # the lamps are set again under the new ceiling
            wall = material in (OLD_LINER, OLD_PANEL)
            if not wall and (name != OLD_CABIN or material not in REAR_WALL_FITTINGS):
                kept.append(prim)
                continue
            p = accessor(doc, blob, prim['attributes']['POSITION']) @ matrix[:3, :3].T + matrix[:3, 3]
            f = accessor(doc, blob, prim['indices']).astype(np.int64).reshape(-1, 3)
            if not len(f):
                continue
            tri = p[f]
            n = np.cross(tri[:, 1] - tri[:, 0], tri[:, 2] - tri[:, 0])
            n /= np.maximum(np.linalg.norm(n, axis=1, keepdims=True), 1e-12)
            centre = tri.mean(axis=1)
            r, lining, within = lining_distance(centre)
            floor = (n[:, 1] > 0.7) & (centre[:, 1] < 0.85)
            gone = within & ~floor & (r > lining - CLOSE) if wall else np.zeros(len(f), bool)
            if name == OLD_CABIN:                             # the kit's rear wall, its door and what hung on them
                gone |= centre[:, 0] < REAR_WALL
            if gone.any():
                removed[name] = removed.get(name, 0) + int(gone.sum())
            if gone.all():
                continue
            if gone.any():
                prim = dict(prim)
                prim['indices'] = _append(doc, blob, f[~gone].astype(np.uint32).reshape(-1, 1), 'SCALAR', 5125, 34963)
            kept.append(prim)
        if kept:
            mesh['primitives'] = kept
            doc['meshes'].append(mesh)
            node['mesh'] = len(doc['meshes']) - 1
        else:
            del node['mesh']
    return removed


def _lamps(stations, angles, radius):
    """Two slim lamps along the ceiling, LAMP_DROP below the lining wherever it is."""
    position, faces = [], []
    xs = stations[(stations >= LAMP_X[0]) & (stations <= LAMP_X[1])]
    half_w, thick = LAMP_SIZE[0] / 2, LAMP_SIZE[1]
    for side in (-1, 1):
        base = len(position)
        for x in xs:
            i = int(np.rint((x - stations[0]) / STATION))
            # where the ray through (x, z = side * LAMP_Z) meets the lining
            ys = AXIS_Y + radius[i] * np.cos(angles)
            zs = radius[i] * np.sin(angles)
            upper = ys > AXIS_Y + 0.2
            y = np.interp(side * LAMP_Z, zs[upper][np.argsort(zs[upper])], ys[upper][np.argsort(zs[upper])]) - LAMP_DROP
            z = side * LAMP_Z
            position += [(x, y, z - half_w), (x, y, z + half_w), (x, y - thick, z + half_w), (x, y - thick, z - half_w)]
        for k in range(len(xs) - 1):
            a, b = base + 4 * k, base + 4 * (k + 1)
            for u in range(4):
                v = (u + 1) % 4
                faces += [(a + u, b + u, b + v), (a + u, b + v, a + v)]
        last = base + 4 * (len(xs) - 1)
        faces += [(base, base + 1, base + 2), (base, base + 2, base + 3), (last, last + 2, last + 1), (last, last + 3, last + 2)]
    position, faces = np.array(position), np.array(faces)
    tri = position[faces]
    normal = np.cross(tri[:, 1] - tri[:, 0], tri[:, 2] - tri[:, 0])
    centre = tri.mean(axis=1)
    # Outward is away from the lamp's own middle: the mean of the section ring(s) the face touches.
    ring = position.reshape(-1, 4, 3).mean(axis=1)
    middle = ring[faces // 4].mean(axis=1)
    out = centre - middle
    ends = np.linalg.norm(out, axis=1) < 1e-9          # an end cap: its middle is the ring's; outward is along X
    out[ends] = normal[ends] * np.sign(normal[ends, 0:1]) * np.sign(centre[ends, 0:1] - np.mean(LAMP_X))
    flip = (normal * out).sum(axis=1) < 0
    faces[flip] = faces[flip][:, ::-1]
    return position, faces


def _aft_wall(stations, angles, radius):
    """The wall across the cabin's aft end, cut to the lining's section there and reaching a little behind it."""
    ys = AXIS_Y + radius[0] * np.cos(angles)
    zs = radius[0] * np.sin(angles)
    ring = np.c_[ys, zs]
    following = np.roll(ring, -1, axis=0)

    def reach(y, sign):                                   # the widest the section is at this height, on one side
        (y0, z0), (y1, z1) = ring.T, following.T
        crosses = ((y0 - y) * (y1 - y) <= 0) & (y0 != y1) & (np.minimum(z0, z1) * sign > 0)
        if not crosses.any():
            return 0.0
        z = z0[crosses] + (z1[crosses] - z0[crosses]) * (y - y0[crosses]) / (y1[crosses] - y0[crosses])
        return float(np.abs(z).max()) + WALL_TUCK
    # The section is rounded at its foot and nearly flat at its crown: the first and last rows are taken just inside
    # them, where the section already has its width, and the rows are closer there.
    top = float(ys.max()) - 5e-4
    foot = max(LOWEST, float(ys.min()) + 5e-4)
    heights = np.unique(np.r_[np.linspace(foot, foot + WALL_CELL, 6), np.linspace(top - WALL_CELL, top, 6),
                              np.linspace(foot + WALL_CELL, top - WALL_CELL, max(2, int(round((top - foot) / WALL_CELL))))])
    position = []
    for y in heights:
        left, right = -reach(y, -1), reach(y, 1)
        position += [(stations[0], y, z) for z in np.linspace(left, right, WALL_COLUMNS + 1)]
    faces = []
    for row in range(len(heights) - 1):
        for k in range(WALL_COLUMNS):
            a, b = row * (WALL_COLUMNS + 1) + k, (row + 1) * (WALL_COLUMNS + 1) + k
            faces += [(a, b, b + 1), (a, b + 1, a + 1)]          # wound to face forward, into the cabin
    return np.array(position), np.array(faces)


def fit_liner(doc, blob):
    """Line the cabin of the unbatched KP-2A (doc and its bytearray, changed in place). Returns the record."""
    structure = Structure(doc, blob)
    stations, angles, kind, radius = measure(structure)
    worlds = _worlds(doc)
    removed = _retire(doc, blob, worlds, stations, angles, radius)
    materials = {UPPER: _material(doc, 'KP2A_cabin_headliner', (.59, .58, .54), .86, double_sided=True),
                 LOWER: _material(doc, OLD_PANEL, (.04, .04, .05), .9),
                 STRIP: _material(doc, 'detailed_cabin_20260923_metal', (.38, .43, .45), .36, .78)}
    record = {'version': VERSION, 'tool': 'project_support/tools/visual_assets/kp2a_cabin_liner.py',
              'stations': int(len(stations)), 'angles': int(len(angles)), 'inset': INSET, 'waist_deg': WAIST_DEG,
              'pieces': {}, 'replaced_faces': removed}
    # The fixed pieces hang from the cabin's own node, with its floor and seats: one set of draws, not one each.
    cabin = next((i for i, n in enumerate(doc['nodes']) if n.get('name') == CABIN), None)
    if cabin is None or cabin not in worlds:
        raise ValueError('KP-2A lining: the cabin node is missing')
    scene_root = doc['scenes'][doc.get('scene', 0)]['nodes']

    def hang(node, parent):
        doc['nodes'].append(node)
        doc['nodes'][parent].setdefault('children', []).append(len(doc['nodes']) - 1)

    def flat(name, position, faces, material):       # a mesh of flat faces, in the cabin node's coordinates
        tri = position[faces]
        n = np.cross(tri[:, 1] - tri[:, 0], tri[:, 2] - tri[:, 0])
        real = np.linalg.norm(n, axis=1) > 1e-10                       # a row that closes to a point has no faces
        tri, n = tri[real], n[real]
        n /= np.linalg.norm(n, axis=1, keepdims=True)
        corners = tri.reshape(-1, 3)
        local = (corners - worlds[cabin][:3, 3]) @ np.linalg.inv(worlds[cabin][:3, :3]).T
        normals = np.repeat(n, 3, axis=0) @ worlds[cabin][:3, :3]
        doc['meshes'].append({'name': name, 'primitives': [{
            'attributes': {'POSITION': _append(doc, blob, local.astype(np.float32), 'VEC3', 5126, 34962, bounds=True),
                           'NORMAL': _append(doc, blob, normals.astype(np.float32), 'VEC3', 5126, 34962)},
            'indices': _append(doc, blob, np.arange(len(corners), dtype=np.uint32).reshape(-1, 1), 'SCALAR', 5125, 34963),
            'material': material, 'mode': 4}]})
        return len(doc['meshes']) - 1

    for wanted, name in ((BODY, 'KP2A_cabin_liner_fixed'), (DOOR_A, 'KP2A_cabin_liner_door_right'), (DOOR_B, 'KP2A_cabin_liner_door_left')):
        built = tessellate(structure, stations, angles, kind, radius, wanted)
        if built is None:
            raise ValueError(f'KP-2A lining: no surface for {name}')
        position, uv, faces, zones = built
        parent, matrix = (cabin, worlds[cabin]) if wanted == BODY else structure.doors[wanted]
        hang({'name': name, 'mesh': _write_mesh(doc, blob, name, position, uv, faces, zones, matrix, materials)}, parent)
        record['pieces'][name] = {'triangles': int(len(faces)), 'by_finish': {z: int((zones == z).sum()) for z in sorted(set(zones.tolist()))}}
    # The aft bulkhead (kp2a_cabin_lining.py) is cut again to the lining's own section, so that the two meet.
    wall_position, wall_faces = _aft_wall(stations, angles, radius)
    bulkhead = next((i for i, n in enumerate(doc['nodes']) if n.get('name') == BULKHEAD), None)
    if bulkhead is None:
        raise ValueError('KP-2A lining: the aft bulkhead is missing')
    if bulkhead in scene_root:
        scene_root.remove(bulkhead)
        doc['nodes'][cabin].setdefault('children', []).append(bulkhead)
    doc['nodes'][bulkhead] = {'name': BULKHEAD, 'mesh': flat(BULKHEAD, wall_position, wall_faces, materials[UPPER])}
    record['aft_bulkhead'] = {'x': float(stations[0]), 'triangles': int(len(wall_faces))}
    lamp_position, lamp_faces = _lamps(stations, angles, radius)
    lamp = next((i for i, m in enumerate(doc['materials']) if m.get('name') == LAMP), None)
    if lamp is None:
        raise ValueError('KP-2A lining: the cabin lamp material is missing')
    hang({'name': 'KP2A_cabin_ceiling_lamps', 'mesh': flat('KP2A_cabin_ceiling_lamps', lamp_position, lamp_faces, lamp)}, cabin)
    record['lamps'] = {'triangles': int(len(lamp_faces))}
    doc['buffers'] = [{'byteLength': len(blob)}]
    return record
