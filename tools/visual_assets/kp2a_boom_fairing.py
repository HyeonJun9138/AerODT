"""KP-2A boom-to-wing fairing: the booms take the wing's paint and the creases where they pierce the wing are filled.

The acquired booms are bodies of revolution (waisted to about 0.093 model units where the wing passes) that run
straight through the wing, leaving a sharp concave crease above and below the wing on both sides of each boom.
In every plane across the boom (constant x) the crease is a corner between the boom section and the wing surface;
it is filled with a circular fillet tangent to both, the way a wing-root fillet is drawn. The fillet radius tapers
smoothly to zero toward the wing's leading and trailing edges, so the fairing starts and ends on the crease itself.

Both contact points are solved against the model's actual (faceted) surfaces: the wing by vertical rays through
its triangles, the boom by the exact polygon of its cross section. The fillet's normals start and end on the two
surfaces' own shading normals, and its edges run a few millimetres inside each surface, so the joint has no seam
or shading step.
"""
from __future__ import annotations

import math

import numpy as np

from split_rotor_nodes import add_accessor, read_accessor

VERSION = "kp2a_boom_fairing_20261124"
WING = "AeroDTExport_kari_kp2a_03_KP2A_Parts_KP2A_Wing"
BOOMS = {"R": "AeroDTExport_kari_kp2a_12_KP2A_Parts_KP2A_Boom1_R",
         "L": "AeroDTExport_kari_kp2a_13_KP2A_Parts_KP2A_Boom1_L"}
FILLET_RADIUS = .055     # model units at mid chord (about 0.10 m on the 13.2 m display)
LE_TAPER = .18           # fraction of the local chord over which the fillet grows from the leading edge
TE_TAPER = .30           # and shrinks to the trailing edge
MIN_RADIUS = .0015       # stations whose fillet would be smaller than this are left out
STATION_STEP = .008      # model units along the boom
ARC_POINTS = 14
TUCK = .0025             # how far the fillet's edges run inside the wing and the boom
WINDOW = .2              # wing hits farther than this from the boom axis height belong to other panels


def _unit(v):
    return v / np.linalg.norm(v, axis=-1, keepdims=True)


def _triangles(doc, binary, worlds, index):
    """World positions, shading normals (n, 3, 3) and texture coordinates (n, 3, 2) of a node's triangles."""
    pos, nrm, tex = [], [], []
    normal_matrix = np.linalg.inv(worlds[index][:3, :3]).T
    for primitive in doc["meshes"][doc["nodes"][index]["mesh"]]["primitives"]:
        points = np.asarray(read_accessor(doc, binary, primitive["attributes"]["POSITION"]), float)
        normals = np.asarray(read_accessor(doc, binary, primitive["attributes"]["NORMAL"]), float)
        points = (np.c_[points, np.ones(len(points))] @ worlds[index].T)[:, :3]
        normals = _unit(normals @ normal_matrix.T)
        uv = np.asarray(read_accessor(doc, binary, primitive["attributes"]["TEXCOORD_0"]), float)
        faces = np.asarray(read_accessor(doc, binary, primitive["indices"]), int).reshape(-1, 3)
        pos.append(points[faces]); nrm.append(normals[faces]); tex.append(uv[faces])
    return np.concatenate(pos), np.concatenate(nrm), np.concatenate(tex)


class WingSurface:
    """Vertical rays through the wing triangles, with interpolated shading normals."""

    def __init__(self, triangles, normals, uvs):
        self.uv = uvs
        self.a = triangles[:, 0]
        self.e1 = triangles[:, 1] - self.a
        self.e2 = triangles[:, 2] - self.a
        self.n = normals
        self.lo = triangles[:, :, [0, 2]].min(axis=1)
        self.hi = triangles[:, :, [0, 2]].max(axis=1)

    def hits(self, x, z):
        near = (self.lo[:, 0] <= x) & (self.hi[:, 0] >= x) & (self.lo[:, 1] <= z) & (self.hi[:, 1] >= z)
        a, e1, e2, n, t = self.a[near], self.e1[near], self.e2[near], self.n[near], self.uv[near]
        det = e1[:, 0] * e2[:, 2] - e1[:, 2] * e2[:, 0]
        ok = np.abs(det) > 1e-12
        px, pz = x - a[:, 0], z - a[:, 2]
        u = np.where(ok, (px * e2[:, 2] - pz * e2[:, 0]) / np.where(ok, det, 1), -1)
        v = np.where(ok, (e1[:, 0] * pz - e1[:, 2] * px) / np.where(ok, det, 1), -1)
        hit = ok & (u >= -1e-9) & (v >= -1e-9) & (u + v <= 1 + 1e-9)
        heights = a[hit, 1] + u[hit] * e1[hit, 1] + v[hit] * e2[hit, 1]
        w = np.column_stack((1 - u[hit] - v[hit], u[hit], v[hit]))[:, :, None]
        normals = _unit((n[hit] * w).sum(axis=1))
        return heights, normals, (t[hit] * w).sum(axis=1)

    def skin(self, x, z, around, upper):
        """(height, shading normal, uv) of the wing's upper or lower skin at (x, z) near `around`, or None."""
        heights, normals, uvs = self.hits(x, z)
        keep = np.abs(heights - around) < WINDOW
        if keep.sum() < 2:
            return None
        heights, normals, uvs = heights[keep], normals[keep], uvs[keep]
        k = int(np.argmax(heights) if upper else np.argmin(heights))
        return float(heights[k]), normals[k], uvs[k]

    def thickness(self, x, z, around):
        heights = self.hits(x, z)[0]
        heights = heights[np.abs(heights - around) < WINDOW]
        return float(heights.max() - heights.min()) if len(heights) >= 2 else 0.


class BoomSection:
    """The exact polygon of the boom in the plane x = const, with interpolated shading normals."""

    def __init__(self, triangles, normals, uvs, x):
        ends, ends_n, ends_uv = [], [], []
        for t, n, w in zip(triangles, normals, uvs):
            crossing = []
            for a, b in ((0, 1), (1, 2), (2, 0)):
                xa, xb = t[a, 0], t[b, 0]
                if (xa - x) * (xb - x) < 0:
                    s = (x - xa) / (xb - xa)
                    crossing.append((t[a] + (t[b] - t[a]) * s, n[a] + (n[b] - n[a]) * s, w[a] + (w[b] - w[a]) * s))
            if len(crossing) == 2:
                ends.append([crossing[0][0][1:], crossing[1][0][1:]])
                ends_n.append([crossing[0][1], crossing[1][1]])
                ends_uv.append([crossing[0][2], crossing[1][2]])
        self.ok = len(ends) >= 6
        if not self.ok:
            return
        self.ends, self.ends_n, self.ends_uv = np.asarray(ends), np.asarray(ends_n), np.asarray(ends_uv)
        pts = self.ends.reshape(-1, 2)
        A = np.c_[pts, np.ones(len(pts))]
        D, E, _ = np.linalg.lstsq(A, -(pts ** 2).sum(axis=1), rcond=None)[0]
        self.centre = np.array([-D / 2, -E / 2])          # (y, z)
        self.radius = float(np.linalg.norm(pts - self.centre, axis=1).max())

    def along(self, direction):
        """Distance from the centre to the polygon along a (y, z) direction, and the shading normal there."""
        p0, p1 = self.ends[:, 0] - self.centre, self.ends[:, 1] - self.centre
        d = direction / np.linalg.norm(direction)
        edge = p1 - p0
        den = d[0] * edge[:, 1] - d[1] * edge[:, 0]
        ok = np.abs(den) > 1e-12
        t = np.where(ok, (p0[:, 0] * edge[:, 1] - p0[:, 1] * edge[:, 0]) / np.where(ok, den, 1), -1)
        s = np.where(ok, (p0[:, 0] * d[1] - p0[:, 1] * d[0]) / np.where(ok, den, 1), -1)
        hit = ok & (t > 0) & (s >= -1e-9) & (s <= 1 + 1e-9)
        if not hit.any():
            return self.radius, np.array([0., d[0], d[1]]), self.ends_uv[0, 0]
        k = int(np.argmin(np.where(hit, t, np.inf)))
        normal = self.ends_n[k, 0] * (1 - s[k]) + self.ends_n[k, 1] * s[k]
        uv = self.ends_uv[k, 0] * (1 - s[k]) + self.ends_uv[k, 1] * s[k]
        return float(t[k]), normal / np.linalg.norm(normal), uv


def _smooth(t):
    t = min(max(t, 0.), 1.)
    return t * t * (3 - 2 * t)


def fillet_arc(radius, skin, slope, rho, upper):
    """2-D fillet in a section plane (u outward from the boom axis, v up), the boom section at the origin.

    The wing skin is v = skin + slope * u and the boom is a circle of `radius`. Returns the fillet centre and the
    tangent points on the wing and the boom, or None when they do not exist.
    """
    sign = 1. if upper else -1.
    k = math.hypot(1, slope)
    n = np.array([-slope, 1.]) * sign / k                    # out of the wing
    tangent = np.array([1., slope]) / k                       # along the wing, away from the boom
    d = float(n @ np.array([0., skin])) + rho
    big = radius + rho
    if abs(d) >= big:
        return None
    h = math.sqrt(big * big - d * d)
    centre = max((d * n + h * tangent, d * n - h * tangent), key=lambda p: p[0])
    return centre, centre - rho * n, centre * radius / big, n, tangent


def station(wing, boom, x, outward, upper, rho):
    """One section of a fillet strip: world points and normals from the wing edge to the boom edge, or None."""
    yc, zc = boom.centre
    sign = 1. if upper else -1.

    def world(u, v):
        return np.array([x, yc + v, zc + outward * u])

    def wing_at(u):
        found = wing.skin(x, zc + outward * u, yc, upper)
        return None if found is None else (found[0] - yc, found[1], found[2])

    radius = boom.radius
    u1 = radius + rho
    for _ in range(4):  # contact points on the actual faceted wing and boom
        here, before, after = wing_at(u1), wing_at(u1 - .004), wing_at(u1 + .004)
        if None in (here, before, after):
            return None
        slope = (after[0] - before[0]) / .008
        solved = fillet_arc(radius, here[0] - slope * u1, slope, rho, upper)
        if solved is None:
            return None
        centre, on_wing, on_boom, n, tangent = solved
        u1 = float(on_wing[0])
        angle = math.atan2(on_boom[1], on_boom[0])
        radius = boom.along(np.array([math.sin(angle), outward * math.cos(angle)]))[0]
    a0 = math.atan2(*(on_wing - centre)[::-1])
    a1 = math.atan2(*(on_boom - centre)[::-1])
    sweep = (a1 - a0 + math.pi) % (2 * math.pi) - math.pi        # the short way, through the corner
    angles = a0 + sweep * np.linspace(0, 1, ARC_POINTS)
    arc = centre + rho * np.column_stack((np.cos(angles), np.sin(angles)))
    analytic = (centre - arc) / rho                               # out of the solid
    analytic3 = np.column_stack((np.zeros(len(arc)), analytic[:, 1], outward * analytic[:, 0]))
    _, wing_normal, wing_uv = wing_at(u1)
    angle = math.atan2(on_boom[1], on_boom[0])
    _, boom_normal, boom_uv = boom.along(np.array([math.sin(angle), outward * math.cos(angle)]))
    t = np.linspace(0, 1, ARC_POINTS)[:, None]
    normals = analytic3 + (1 - t) * (wing_normal - analytic3[0]) + t * (boom_normal - analytic3[-1])
    normals = _unit(normals)
    # edges tucked under each surface
    depth = min(TUCK, .3 * wing.thickness(x, zc + outward * u1, yc))
    wing_far = wing_at(u1 + 2 * TUCK)
    tuck_w = world(u1 + 2 * TUCK, (wing_far[0] if wing_far else arc[0, 1]) - sign * depth)
    tuck_angle = angle + sign * 2 * TUCK / radius
    tuck_r = boom.along(np.array([math.sin(tuck_angle), outward * math.cos(tuck_angle)]))[0] - TUCK
    tuck_b = world(tuck_r * math.cos(tuck_angle), tuck_r * math.sin(tuck_angle))
    points = np.vstack((tuck_w, [world(u, v) for u, v in arc], tuck_b))
    normals = np.vstack((wing_normal, normals, boom_normal))
    # texture coordinates carried over from both surfaces, so the paint's clear-coat map runs on across the seams
    t = np.linspace(0, 1, ARC_POINTS + 2)[:, None]
    return points, normals, wing_uv * (1 - t) + boom_uv * t


def fair_boom(wing, boom_tri, boom_nrm, boom_uv):
    """Fillet strips {key: (grid, normals)} for one boom, in world coordinates, and their record."""
    xs = np.arange(boom_tri[:, :, 0].min() + .02, boom_tri[:, :, 0].max() - .02, STATION_STEP)
    sections = [BoomSection(boom_tri, boom_nrm, boom_uv, x) for x in xs]
    strips, record = {}, {}
    for outward in (1., -1.):
        for upper in (True, False):
            rows = []
            for x, boom in zip(xs, sections):
                if not boom.ok:
                    continue
                yc, zc = boom.centre
                if all(wing.skin(x, zc + outward * (boom.radius + u), yc, upper) for u in (.004, .03, .06)):
                    rows.append((x, boom))
            runs, current = [], []
            for row in rows:  # the main wing's crossing: the longest run of consecutive stations
                if current and row[0] - current[-1][0] > 2.5 * STATION_STEP:
                    runs.append(current); current = []
                current.append(row)
            runs.append(current)
            rows = max(runs, key=len)
            if len(rows) < 4:
                continue
            x_te, x_le = rows[0][0], rows[-1][0]
            grid, grid_n, grid_uv = [], [], []
            for x, boom in rows:
                xi = (x - x_te) / (x_le - x_te)
                rho = FILLET_RADIUS * _smooth(xi / TE_TAPER) * _smooth((1 - xi) / LE_TAPER)
                if rho < MIN_RADIUS:
                    continue
                found = station(wing, boom, x, outward, upper, rho)
                if found is not None:
                    grid.append(found[0]); grid_n.append(found[1]); grid_uv.append(found[2])
            if len(grid) < 4:
                continue
            zc = rows[0][1].centre[1]
            key = f"{'outboard' if outward * zc > 0 else 'inboard'}_{'upper' if upper else 'lower'}"
            strips[key] = (np.asarray(grid), np.asarray(grid_n), np.asarray(grid_uv))
            record[key] = {"x_trailing": round(float(grid[0][0, 0]), 4), "x_leading": round(float(grid[-1][0, 0]), 4),
                           "stations": len(grid)}
    return strips, record


def strip_mesh(grid, normals, uvs):
    rows, cols = grid.shape[:2]
    index = np.arange(rows * cols).reshape(rows, cols)
    faces = []
    for i in range(rows - 1):
        for j in range(cols - 1):
            faces += [(index[i, j], index[i + 1, j], index[i + 1, j + 1]), (index[i, j], index[i + 1, j + 1], index[i, j + 1])]
    faces = np.asarray(faces)
    positions, normals = grid.reshape(-1, 3), normals.reshape(-1, 3)
    tri = positions[faces]
    face_n = np.cross(tri[:, 1] - tri[:, 0], tri[:, 2] - tri[:, 0])
    flip = np.einsum("ij,ij->i", face_n, normals[faces].mean(axis=1)) < 0
    faces[flip] = faces[flip][:, ::-1]
    return positions, normals, uvs.reshape(-1, 2), faces


def fair_booms(doc, binary, worlds):
    """Paint both booms like the wing and add their fillets; returns the record for asset.json."""
    by_name = {node.get("name"): i for i, node in enumerate(doc["nodes"])}
    materials = {m.get("name"): i for i, m in enumerate(doc["materials"])}
    white = materials["MI_CarPaint_White"]
    wing = WingSurface(*_triangles(doc, binary, worlds, by_name[WING]))
    parents = {child: i for i, node in enumerate(doc["nodes"]) for child in node.get("children", [])}
    record = {"version": VERSION, "fillet_radius_model": FILLET_RADIUS, "leading_edge_taper": LE_TAPER,
              "trailing_edge_taper": TE_TAPER, "booms": {}}
    for label, name in BOOMS.items():
        index = by_name[name]
        for primitive in doc["meshes"][doc["nodes"][index]["mesh"]]["primitives"]:
            if doc["materials"][primitive["material"]]["name"] != "MI_CarPaint_Silver":
                raise ValueError(f"KP-2A boom finish changed: {name}")
            primitive["material"] = white
        strips, strip_record = fair_boom(wing, *_triangles(doc, binary, worlds, index))
        if len(strips) != 4:
            raise ValueError(f"KP-2A boom {label}: expected four fillet strips, got {sorted(strips)}")
        to_local = np.linalg.inv(worlds[parents[index]])
        all_p, all_n, all_t, all_f, offset = [], [], [], [], 0
        for key in sorted(strips):
            p, n, t, f = strip_mesh(*strips[key])
            all_p.append(p); all_n.append(n); all_t.append(t); all_f.append(f + offset); offset += len(p)
        p, n, t, f = np.vstack(all_p), np.vstack(all_n), np.vstack(all_t), np.vstack(all_f)
        p = (np.c_[p, np.ones(len(p))] @ to_local.T)[:, :3]
        n = _unit(n @ np.linalg.inv(to_local[:3, :3]))
        primitive = {"attributes": {
            "POSITION": add_accessor(doc, binary, p.tolist(), kind="VEC3", component=5126, target=34962),
            "NORMAL": add_accessor(doc, binary, n.tolist(), kind="VEC3", component=5126, target=34962),
            "TEXCOORD_0": add_accessor(doc, binary, t.tolist(), kind="VEC2", component=5126, target=34962)},
            "indices": add_accessor(doc, binary, [(int(i),) for i in f.reshape(-1)], kind="SCALAR",
                                    component=5125, target=34963),
            "material": white, "mode": 4}
        mesh = len(doc["meshes"])
        node_name = f"KP2A_boom_{label}_wing_fillet"
        doc["meshes"].append({"name": node_name, "primitives": [primitive]})
        doc["nodes"].append({"name": node_name, "mesh": mesh})
        doc["nodes"][parents[index]].setdefault("children", []).append(len(doc["nodes"]) - 1)
        record["booms"][label] = {"node": node_name, "strips": strip_record, "triangles": int(len(f))}
    return record
