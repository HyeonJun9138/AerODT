"""Small, authored-scale glTF meshes for the KP-2A visual derivative.

These are illustrative surface and mechanism details, not dimensioned CAD.
All positions are in the existing flight GLB's local metres. Nothing in this
module changes flight dynamics or the acquired source mesh.
"""
from __future__ import annotations

import math

import numpy as np

from split_rotor_nodes import add_accessor, read_accessor


def unit(value):
    value = np.asarray(value, dtype=float)
    length = np.linalg.norm(value)
    if length < 1e-12:
        raise ValueError("zero-length geometry axis")
    return value / length


def link_endpoints(spec, tilt_degrees):
    """Return the precisely mated visual sleeve/rod ends at an actuator tilt.

    The 'ema' style is two rigid parts: the actuator body on the fixed trunnion and the rod, eye on the moving
    pin, `rod_length` back along the line into the body's screw `tube` (from, to; measured from the trunnion).
    `gap` is how far the rod's inner end leaves the tube. Without a style: the older sleeve and stretched piston.
    """
    fixed = np.asarray(spec["fixed"], dtype=float)
    pivot = np.asarray(spec["pivot"], dtype=float)
    moving = np.asarray(spec["moving_at_cruise"], dtype=float) - pivot
    angle = math.radians((90 - float(tilt_degrees)) * spec.get("tilt_sign", 1))
    c, s = math.cos(angle), math.sin(angle)
    moving = pivot + np.array([moving[0] * c - moving[1] * s,
                               moving[0] * s + moving[1] * c, moving[2]])
    direction = unit(moving - fixed)
    length = float(np.linalg.norm(moving - fixed))
    if spec.get("style") == "ema":
        inner = length - float(spec["rod_length"])
        low, high = (float(v) for v in spec["tube"])
        return {"fixed": fixed, "moving": moving, "direction": direction, "length": length,
                "rod_inner": inner, "gap": max(0.0, low - inner, inner - high)}
    barrel_end = fixed + direction * 0.145
    piston_start = fixed + direction * 0.125
    return {"fixed": fixed, "moving": moving, "barrel_end": barrel_end,
            "piston_start": piston_start, "piston_end": moving,
            "length": length, "gap": 0.0}


def rigid_matrix(origin, direction):
    """Column-major transform with unit axes: local +Y along `direction`, origin at `origin` (no stretch)."""
    origin = np.asarray(origin, float)
    y = unit(np.asarray(direction, float))
    trial = np.array([0., 0., 1.]) if abs(y[2]) < .92 else np.array([1., 0., 0.])
    x = unit(np.cross(y, trial))
    z = np.cross(x, y)
    out = np.eye(4)
    out[:3, 0], out[:3, 1], out[:3, 2], out[:3, 3] = x, y, z, origin
    return out


def segment_matrix(start, end):
    """Column-major transform for a unit-Y cylinder, with actual length in Y."""
    start, end = np.asarray(start, float), np.asarray(end, float)
    delta = end - start
    y = unit(delta)
    trial = np.array([0., 0., 1.]) if abs(y[2]) < .92 else np.array([1., 0., 0.])
    x = unit(np.cross(y, trial))
    z = np.cross(x, y)
    out = np.eye(4)
    out[:3, 0], out[:3, 1], out[:3, 2], out[:3, 3] = x, delta, z, start
    return out


class MeshBatch:
    """Indexed triangles with face or supplied normals, one draw call per part."""

    def __init__(self):
        self.points = []
        self.normals = []
        self.indices = []

    def tri(self, a, b, c, normals=None):
        a, b, c = (np.asarray(p, dtype=float) for p in (a, b, c))
        if normals is None:
            normal = unit(np.cross(b - a, c - a))
            normals = (normal, normal, normal)
        offset = len(self.points)
        self.points.extend((a, b, c))
        self.normals.extend(unit(n) for n in normals)
        self.indices.extend((offset, offset + 1, offset + 2))

    def quad(self, a, b, c, d, normals=None):
        self.tri(a, b, c, normals[:3] if normals else None)
        self.tri(a, c, d, (normals[0], normals[2], normals[3]) if normals else None)

    def cylinder(self, start, end, radius, segments=24, cap=True):
        start, end = np.asarray(start, float), np.asarray(end, float)
        axis = unit(end - start)
        trial = np.array([1., 0., 0.]) if abs(axis[0]) < .9 else np.array([0., 1., 0.])
        u = unit(np.cross(axis, trial))
        v = np.cross(axis, u)
        for i in range(segments):
            a, b = 2 * math.pi * i / segments, 2 * math.pi * (i + 1) / segments
            na, nb = math.cos(a) * u + math.sin(a) * v, math.cos(b) * u + math.sin(b) * v
            p, q = start + radius * na, start + radius * nb
            r, t = end + radius * nb, end + radius * na
            self.quad(p, q, r, t, (na, nb, nb, na))
            if cap:
                self.tri(start, q, p, (-axis,) * 3)
                self.tri(end, t, r, (axis,) * 3)

    def cone(self, start, end, r_start, r_end, segments=32):
        start, end = np.asarray(start, float), np.asarray(end, float)
        axis = unit(end - start)
        trial = np.array([1., 0., 0.]) if abs(axis[0]) < .9 else np.array([0., 1., 0.])
        u = unit(np.cross(axis, trial)); v = np.cross(axis, u)
        for i in range(segments):
            a, b = 2 * math.pi * i / segments, 2 * math.pi * (i + 1) / segments
            na, nb = math.cos(a) * u + math.sin(a) * v, math.cos(b) * u + math.sin(b) * v
            pa, pb = start + r_start * na, start + r_start * nb
            qa, qb = end + r_end * na, end + r_end * nb
            self.quad(pa, pb, qb, qa)
            if r_start: self.tri(start, pb, pa, (-axis,) * 3)
            if r_end: self.tri(end, qa, qb, (axis,) * 3)

    def rounded_spinner(self, start_y, end_y, base_radius, segments=40, rings=12):
        """Closed oblate dome with analytic smooth normals and a single pole."""
        height = end_y - start_y
        if height <= 0 or base_radius <= 0 or segments < 3 or rings < 2:
            raise ValueError("invalid spinner dimensions")

        def sample(phi, angle):
            c, s = math.cos(phi), math.sin(phi)
            ca, sa = math.cos(angle), math.sin(angle)
            point = np.array([base_radius*c*ca, start_y+height*s, base_radius*c*sa])
            normal = unit([c*ca/base_radius, s/height, c*sa/base_radius])
            return point, normal

        for j in range(rings):
            phi0, phi1 = math.pi*j/(2*rings), math.pi*(j+1)/(2*rings)
            for i in range(segments):
                a, b = 2*math.pi*i/segments, 2*math.pi*(i+1)/segments
                p, np_ = sample(phi0, a)
                q, nq = sample(phi0, b)
                if j == rings - 1:
                    self.tri(p, [0, end_y, 0], q, (np_, [0, 1, 0], nq))
                else:
                    r, nr = sample(phi1, a)
                    s, ns = sample(phi1, b)
                    self.quad(p, r, s, q, (np_, nr, ns, nq))
                if j == 0:
                    self.tri([0, start_y, 0], p, q, ([0, -1, 0],) * 3)

    def torus(self, centre, axis, major, minor, segments=40, rings=8):
        centre, axis = np.asarray(centre, float), unit(axis)
        trial = np.array([1., 0., 0.]) if abs(axis[0]) < .9 else np.array([0., 1., 0.])
        u = unit(np.cross(axis, trial)); v = np.cross(axis, u)
        def point(i, j):
            a, b = 2 * math.pi * i / segments, 2 * math.pi * j / rings
            radial = math.cos(a) * u + math.sin(a) * v
            normal = math.cos(b) * radial + math.sin(b) * axis
            return centre + major * radial + minor * normal, normal
        for i in range(segments):
            for j in range(rings):
                corners = [point(i, j), point(i + 1, j), point(i + 1, j + 1), point(i, j + 1)]
                self.quad(*(p for p, _ in corners), normals=[n for _, n in corners])

    def box(self, centre, size):
        c, h = np.asarray(centre, float), np.asarray(size, float) / 2
        for axis in range(3):
            others = [i for i in range(3) if i != axis]
            for sign in (-1, 1):
                normal = np.zeros(3); normal[axis] = sign
                corners = []
                for a, b in ((-1, -1), (1, -1), (1, 1), (-1, 1)):
                    p = c.copy();p[axis] += sign * h[axis]
                    p[others[0]] += a * h[others[0]];p[others[1]] += b * h[others[1]]
                    corners.append(p)
                if (sign < 0) != (axis == 1): corners.reverse()      # across y the other two axes run the other way round
                self.quad(*corners, normals=[normal] * 4)

    def polyline(self, points, radius, segments=10):
        for a, b in zip(points, points[1:]):
            if np.linalg.norm(np.asarray(b) - a) > 1e-6:
                self.cylinder(a, b, radius, segments=segments)

    def annulus(self, y, inner, outer, segments=64):
        for i in range(segments):
            a, b = 2*math.pi*i/segments, 2*math.pi*(i+1)/segments
            self.quad([inner*math.cos(a), y, inner*math.sin(a)],
                      [outer*math.cos(a), y, outer*math.sin(a)],
                      [outer*math.cos(b), y, outer*math.sin(b)],
                      [inner*math.cos(b), y, inner*math.sin(b)],
                      normals=[(0, 1, 0)]*4)

    def write(self, doc, binary, name, material, parent=None, world_to_local=None, matrix=None):
        if not self.points:
            raise ValueError(f"empty KP-2A detail mesh: {name}")
        points = np.asarray(self.points)
        normals = np.asarray(self.normals)
        if world_to_local is not None:
            points = (np.c_[points, np.ones(len(points))] @ world_to_local.T)[:, :3]
            normals = normals @ np.linalg.inv(world_to_local[:3, :3])
            normals /= np.linalg.norm(normals, axis=1)[:, None]
        primitive = {"attributes": {
            "POSITION": add_accessor(doc, binary, points.tolist(), kind="VEC3", component=5126, target=34962),
            "NORMAL": add_accessor(doc, binary, normals.tolist(), kind="VEC3", component=5126, target=34962)},
            "indices": add_accessor(doc, binary, [(i,) for i in self.indices], kind="SCALAR", component=5125, target=34963),
            "material": material, "mode": 4}
        mesh = len(doc["meshes"])
        doc["meshes"].append({"name": name, "primitives": [primitive]})
        node = {"name": name, "mesh": mesh}
        if matrix is not None:
            node["matrix"] = [float(x) for x in np.asarray(matrix).T.flat]
        index = len(doc["nodes"])
        doc["nodes"].append(node)
        if parent is None:
            doc["scenes"][doc.get("scene", 0)]["nodes"].append(index)
        else:
            doc["nodes"][parent].setdefault("children", []).append(index)
        return index


def blade_tip_overlay(doc, binary, propeller_index, material, name):
    """Conformal amber tip paint cut from the five *existing* blade surfaces."""
    mesh = doc["meshes"][doc["nodes"][propeller_index]["mesh"]]
    blade = max(mesh["primitives"], key=lambda p: len(read_accessor(doc, binary, p["indices"])))
    positions = np.asarray(read_accessor(doc, binary, blade["attributes"]["POSITION"]), float)
    normals = np.asarray(read_accessor(doc, binary, blade["attributes"]["NORMAL"]), float)
    indices = np.asarray(read_accessor(doc, binary, blade["indices"]), int).reshape(-1, 3)
    radii = np.linalg.norm(positions[:, (0, 2)], axis=1)
    threshold = .925 * float(radii.max())
    batch = MeshBatch()
    for ids in indices:
        poly = [(positions[i], normals[i]) for i in ids]
        clipped = []
        for a, b in zip(poly, poly[1:] + poly[:1]):
            ra = np.linalg.norm(a[0][[0, 2]]) - threshold
            rb = np.linalg.norm(b[0][[0, 2]]) - threshold
            if ra >= 0: clipped.append(a)
            if (ra >= 0) != (rb >= 0):
                t = ra / (ra - rb)
                clipped.append((a[0] + (b[0] - a[0]) * t, unit(a[1] + (b[1] - a[1]) * t)))
        for i in range(1, len(clipped) - 1):
            triangle = (clipped[0], clipped[i], clipped[i + 1])
            batch.tri(*(p + unit(n) * .0018 for p, n in triangle), normals=[n for _, n in triangle])
    if not batch.points:
        raise ValueError(f"no blade tips found: {name}")
    return batch.write(doc, binary, name, material, parent=propeller_index)
