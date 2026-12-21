"""Build the Starlink V2 Mini display model from published figures.

Made here, part by part, from what SpaceX and the press have published about the
satellite; no third-party 3D model is copied, so AeroDT owns the result. It is a
display model: the published figures fix its overall size, the rest is read from
photographs and is an estimate (see the constants below and the asset's notes).

Axes follow the library's satellites as the globe draws them: +X along the
ground track, +Y away from the Earth, +Z to the right of the track. So the face
with the user antennas looks down at the Earth, as the chassis does in service,
and the two wings reach out across the track.

    python project_support/tools/visual_assets/build_starlink_v2_mini.py
"""
import argparse
import hashlib
import io
import json
import math
import struct
from pathlib import Path

import numpy as np
from PIL import Image

ROOT = Path(__file__).resolve().parents[3]
ASSET = ROOT / 'digital_twin/model_library/visual_assets/spacecraft/satellites/starlink_v2_mini'

# Published (Spaceflight Now and SpaceX, February 2023): a body "more than 13 feet
# (4.1 meters) wide", two wings deployed "to a span of about 100 feet (30 meters)",
# and 116 m2 of surface in all.
BUS_LENGTH = 4.1
SPAN = 30.0
TOTAL_AREA_M2 = 116.0
# Estimated from photographs and the 21-satellite Falcon 9 stack.
BUS_WIDTH = 2.7
BUS_THICKNESS = 0.42
ARM = 0.95                     # pantograph left open between the chassis and the array
WING_WIDTH = BUS_LENGTH        # each wing folds onto the chassis for launch
WING_LENGTH = SPAN / 2 - BUS_WIDTH / 2 - ARM
WING_SEGMENTS = 5
SEGMENT_GAP = 0.035
PANEL_THICKNESS = 0.03
PANEL_LIFT = 0.10              # array face above the boom that carries it
DISH_RADIUS = 0.30
DISH_FOCUS = 0.25
# The arrays turn about the span to follow the Sun; the file holds one such pose.
ARRAY_TILT_DEG = 28.0

HX, HY, HZ = BUS_LENGTH / 2, BUS_THICKNESS / 2, BUS_WIDTH / 2


# ---- geometry -------------------------------------------------------------------------

def rotation(axis, degrees):
    a = math.radians(degrees)
    c, s = math.cos(a), math.sin(a)
    x, y, z = np.asarray(axis, float) / np.linalg.norm(axis)
    return np.array([[c + x * x * (1 - c), x * y * (1 - c) - z * s, x * z * (1 - c) + y * s],
                     [y * x * (1 - c) + z * s, c + y * y * (1 - c), y * z * (1 - c) - x * s],
                     [z * x * (1 - c) - y * s, z * y * (1 - c) + x * s, c + z * z * (1 - c)]])


def turning(frm, to):
    """The rotation carrying direction `frm` onto `to`."""
    a = np.asarray(frm, float) / np.linalg.norm(frm)
    b = np.asarray(to, float) / np.linalg.norm(to)
    axis = np.cross(a, b)
    if np.linalg.norm(axis) < 1e-9:
        if np.dot(a, b) > 0:
            return np.eye(3)
        perpendicular = np.cross(a, [1, 0, 0] if abs(a[0]) < .9 else [0, 0, 1])
        return rotation(perpendicular, 180)
    return rotation(axis, math.degrees(math.acos(np.clip(np.dot(a, b), -1, 1))))


class Pose:
    """A rigid placement: p -> R p + t."""

    def __init__(self, r=None, t=(0, 0, 0)):
        self.r = np.eye(3) if r is None else np.asarray(r, float)
        self.t = np.asarray(t, float)

    def __matmul__(self, other):
        return Pose(self.r @ other.r, self.r @ other.t + self.t)


def at(x=0, y=0, z=0, r=None):
    return Pose(r, (x, y, z))


class Geometry:
    def __init__(self, p, n, uv, i):
        self.p = np.asarray(p, float).reshape(-1, 3)
        self.n = np.asarray(n, float).reshape(-1, 3)
        self.uv = np.asarray(uv, float).reshape(-1, 2)
        self.i = np.asarray(i, np.int64).reshape(-1, 3)

    def placed(self, pose):
        return Geometry(self.p @ pose.r.T + pose.t, self.n @ pose.r.T, self.uv, self.i)


def quad(corners, normal, uv=((0, 0), (1, 0), (1, 1), (0, 1))):
    return Geometry(corners, [normal] * 4, uv, [(0, 1, 2), (0, 2, 3)])


def planar_uv(points, normal, metres):
    """Texture coordinates laid on a face in metres, so a tiling finish keeps its scale."""
    axis = int(np.argmax(np.abs(normal)))
    u, v = [k for k in range(3) if k != axis]
    return np.stack([points[:, u], points[:, v]], 1) / metres


def polygon(points, normal, metres=None):
    points = np.asarray(points, float)
    n = len(points)
    uv = planar_uv(points, normal, metres) if metres else np.zeros((n, 2))
    return Geometry(points, [normal] * n, uv, [(0, k, k + 1) for k in range(1, n - 1)])


def chamfered_box(hx, hy, hz, c, metres=None):
    """A box with bevelled edges, split by which way each face looks."""
    faces = []
    for axis in range(3):
        for sign in (1, -1):
            half = [hx - c, hy - c, hz - c]
            u, v = [k for k in range(3) if k != axis]
            corners = []
            for a, b in ((-1, -1), (1, -1), (1, 1), (-1, 1)):
                point = [0, 0, 0]
                point[axis] = sign * (hx, hy, hz)[axis]
                point[u], point[v] = a * half[u], b * half[v]
                corners.append(point)
            normal = [0, 0, 0]
            normal[axis] = sign
            faces.append(polygon(corners, normal, metres))
    full, inner = (hx, hy, hz), (hx - c, hy - c, hz - c)
    for along in range(3):
        a, b = [k for k in range(3) if k != along]
        for sa in (1, -1):
            for sb in (1, -1):
                ends = []
                for end in (-1, 1):
                    for edge in ((full[a], inner[b]), (inner[a], full[b])):
                        point = [0, 0, 0]
                        point[along] = end * inner[along]
                        point[a], point[b] = sa * edge[0], sb * edge[1]
                        ends.append(point)
                normal = [0, 0, 0]
                normal[a], normal[b] = sa * .7071, sb * .7071
                faces.append(polygon([ends[0], ends[1], ends[3], ends[2]], normal, metres))
    for sx in (1, -1):
        for sy in (1, -1):
            for sz in (1, -1):
                s = np.array([sx, sy, sz])
                points = [s * (hx, inner[1], inner[2]), s * (inner[0], hy, inner[2]),
                          s * (inner[0], inner[1], hz)]
                faces.append(polygon(points, s / math.sqrt(3), metres))
    return faces


def box(hx, hy, hz, metres=None):
    return chamfered_box(hx, hy, hz, 0, metres)[:6]


def lathe(profile, segments=32, u_turns=1.0):
    """A surface of revolution about +Y from (radius, height) pairs, smooth around."""
    profile = np.asarray(profile, float)
    rows = len(profile)
    phi = np.linspace(0, 2 * math.pi, segments + 1)
    tangent = np.gradient(profile, axis=0)
    points, normals, uv = [], [], []
    length = np.concatenate([[0], np.cumsum(np.hypot(*np.diff(profile, axis=0).T))])
    for k in range(rows):
        r, y = profile[k]
        dr, dy = tangent[k]
        for angle in phi:
            c, s = math.cos(angle), math.sin(angle)
            points.append((r * c, y, r * s))
            normal = np.array([dy * c, -dr, dy * s])
            normals.append(normal / (np.linalg.norm(normal) or 1))
            uv.append((angle / (2 * math.pi) * u_turns, length[k] / (length[-1] or 1)))
    index = []
    stride = segments + 1
    for k in range(rows - 1):
        for j in range(segments):
            a, b = k * stride + j, (k + 1) * stride + j
            index += [(a, b, b + 1), (a, b + 1, a + 1)]
    return Geometry(points, normals, uv, index)


def disc(radius, y=0, segments=32, up=True, inner=0.0):
    """A flat ring or disc in the XZ plane facing +Y (or -Y)."""
    phi = np.linspace(0, 2 * math.pi, segments + 1)
    points, uv = [], []
    for r in (inner, radius):
        for angle in phi:
            points.append((r * math.cos(angle), y, r * math.sin(angle)))
            uv.append((.5 + .5 * r / radius * math.cos(angle), .5 + .5 * r / radius * math.sin(angle)))
    index = []
    for j in range(segments):
        a, b = j, segments + 1 + j
        index += [(a, b + 1, b), (a, a + 1, b + 1)]
    return Geometry(points, [(0, 1 if up else -1, 0)] * len(points), uv, index)


def cylinder(radius, height, segments=24, caps=True, top=None):
    """Upright from y=0 to y=height; `top` narrows it into a frustum."""
    top = radius if top is None else top
    parts = [lathe([(radius, 0), (top, height)], segments)]
    if caps:
        parts += [disc(radius, 0, segments, up=False), disc(top, height, segments, up=True)]
    return parts


def tube(start, end, radius, segments=10):
    start, end = np.asarray(start, float), np.asarray(end, float)
    length = np.linalg.norm(end - start)
    pose = Pose(turning((0, 1, 0), end - start), start)
    return [g.placed(pose) for g in cylinder(radius, length, segments)]


class Mesh:
    """Geometry gathered by material, one glTF primitive per material."""

    def __init__(self):
        self.parts = {}

    def add(self, material, geometry, pose=None):
        items = geometry if isinstance(geometry, (list, tuple)) else [geometry]
        for item in items:
            self.parts.setdefault(material, []).append(item.placed(pose) if pose else item)

    def merged(self):
        result = {}
        for material, items in self.parts.items():
            offset, p, n, uv, i = 0, [], [], [], []
            for item in items:
                p.append(item.p), n.append(item.n), uv.append(item.uv), i.append(item.i + offset)
                offset += len(item.p)
            p, n, uv, i = map(np.concatenate, (p, n, uv, i))
            # Every triangle faces the way its vertex normals do, and none has no area.
            a, b, c = p[i[:, 0]], p[i[:, 1]], p[i[:, 2]]
            face = np.cross(b - a, c - a)
            area = np.linalg.norm(face, axis=1)
            keep = area > 1e-10
            flip = np.einsum('ij,ij->i', face, n[i].sum(1)) < 0
            i = np.where(flip[:, None], i[:, [0, 2, 1]], i)[keep]
            n = n / np.maximum(np.linalg.norm(n, axis=1, keepdims=True), 1e-12)
            result[material] = (p.astype(np.float32), n.astype(np.float32), uv.astype(np.float32), i)
        return result


# ---- surface finishes -----------------------------------------------------------------

def jpeg(pixels, quality=90):
    data = io.BytesIO()
    Image.fromarray(np.clip(pixels, 0, 255).astype(np.uint8)).save(data, 'JPEG', quality=quality,
                                                                    optimize=True, subsampling=0)
    return data.getvalue()


def solar_cells(rng):
    """One fold of the array: covered cells, their gaps and busbars, the panel frame."""
    w, h, cell = 1024, 512, 32
    y, x = np.mgrid[:h, :w]
    cx, cy = x % cell, y % cell
    tint = rng.normal(0, 1.6, (h // cell, w // cell))[y // cell, x // cell]
    image = np.zeros((h, w, 3)) + np.array([20, 27, 50])
    image += tint[..., None] * np.array([.8, .9, 1.5])
    image += (cy % 4 == 0)[..., None] * np.array([3, 3, 4])                         # fingers
    image[(cx == 10) | (cx == 21)] = (44, 48, 62)                                   # busbars
    corner = np.minimum(cx, cell - 1 - cx) + np.minimum(cy, cell - 1 - cy) < 4
    image[corner] = (86, 90, 102)                                                   # cut corners
    image[(cx == 0) | (cy == 0)] = (58, 62, 72)                                     # cell gaps
    edge = (x < 6) | (x >= w - 6) | (y < 6) | (y >= h - 6)
    image[edge] = (138, 142, 148)
    image += rng.normal(0, .8, image.shape)
    return jpeg(image)


def array_back(rng):
    w, h = 512, 256
    y, x = np.mgrid[:h, :w]
    image = np.zeros((h, w, 3)) + np.array([30, 31, 34])
    image += rng.normal(0, 1.2, image.shape)
    rib = ((x % 64) < 3) | ((y % 64) < 3)
    image[rib] = (44, 45, 49)
    image[(np.abs(x - w // 2) < 10)] = (24, 24, 26)                                 # harness run
    image[(x < 4) | (x >= w - 4) | (y < 4) | (y >= h - 4)] = (120, 122, 126)
    return jpeg(image)


def mirror_film(rng):
    """Sheets of dielectric mirror film, laid edge to edge (tiles every 1.2 m, sheets of 0.6 m)."""
    w = h = 512
    y, x = np.mgrid[:h, :w]
    sheet = rng.normal(0, 2.0, (2, 2))[y // 256, x // 256]
    image = np.zeros((h, w, 3)) + np.array([228, 231, 237])
    image += sheet[..., None] * np.array([1, 1, 1.2])
    image += rng.normal(0, 1.0, image.shape)
    seam = (x % 256 == 0) | (y % 256 == 0)
    image[seam] = (196, 199, 205)
    return jpeg(image)


def phased_array(rng):
    """A user-beam phased array: a lattice of radiating elements under its radome."""
    w, h = 256, 512
    y, x = np.mgrid[:h, :w].astype(float)
    image = np.zeros((h, w, 3)) + np.array([56, 58, 63])
    row = np.floor(y / 7)
    shift = (row % 2) * 4
    dx = ((x + shift) % 8) - 4
    dy = (y % 7) - 3.5
    element = dx * dx + dy * dy < 6
    image[element] = (74, 77, 84)
    image += rng.normal(0, 1.0, image.shape)
    image[(x < 5) | (x >= w - 5) | (y < 5) | (y >= h - 5)] = (34, 35, 38)
    return jpeg(image)


# ---- the satellite --------------------------------------------------------------------

def chassis(mesh):
    for face in chamfered_box(HX, HY, HZ, .025, metres=1.2):
        looks_up = face.n[0][1] > .5
        mesh.add('black_paint' if looks_up else 'mirror_film', face)
    # Launch-stack interfaces at the corners, where the stack's tension rods ran.
    for sx in (1, -1):
        for sz in (1, -1):
            mesh.add('aluminium', cylinder(.05, BUS_THICKNESS + .04, 16), at(sx * (HX - .1), -HY, sz * (HZ - .1)))
    # Hold-downs that kept the folded arrays on the chassis during launch.
    for sz in (1, -1):
        for x in (-1.45, 0, 1.45):
            mesh.add('aluminium', box(.06, .03, .05), at(x, HY + .03, sz * (HZ - .07)))


def user_antennas(mesh):
    """Five Ku-band phased arrays on the Earth face."""
    for x in (-1.6, -.8, 0, .8, 1.6):
        pose = at(x, -HY - .025, .5)
        faces = box(.37, .025, .62)
        for face in faces:
            if face.n[0][1] < -.5:
                face.uv = np.array([[0, 0], [1, 0], [1, 1], [0, 1]], float)
                mesh.add('phased_array', face, pose)
            else:
                mesh.add('black_paint', face, pose)


def gateway_dishes(mesh):
    """Three gimballed Ka/E-band dishes, painted black, each turned to its own ground station."""
    depth = DISH_RADIUS ** 2 / (4 * DISH_FOCUS)
    radii = np.linspace(0, DISH_RADIUS, 9)
    bowl = lathe([(r, r * r / (4 * DISH_FOCUS)) for r in radii], 40)
    for (x, azimuth, elevation) in ((-1.35, 20, 14), (0, -35, -10), (1.35, 70, 18)):
        mount = at(x, -HY, -.78, rotation((0, 1, 0), azimuth))
        mesh.add('dark_metal', cylinder(.11, .07, 20), mount @ at(0, -.07))
        mesh.add('black_paint', box(.36, .02, .07), mount @ at(0, -.09))
        for side in (1, -1):
            mesh.add('black_paint', box(.025, .11, .045), mount @ at(side * .335, -.21))
            mesh.add('dark_metal', tube((side * .31, -.3, 0), (side * .35, -.3, 0), .03, 12), mount)
        # The bowl opens toward the Earth and tips on its trunnions.
        tilt = mount @ at(0, -.3, 0) @ at(r=rotation((1, 0, 0), elevation)) @ at(0, .05, 0, rotation((1, 0, 0), 180))
        mesh.add('dish', bowl, tilt)
        mesh.add('dark_metal', lathe([(DISH_RADIUS + .012, depth - .012), (DISH_RADIUS + .012, depth + .008),
                                      (DISH_RADIUS - .004, depth + .008)], 40), tilt)
        mesh.add('dark_metal', cylinder(.035, .07, 16, top=.045), tilt @ at(0, DISH_FOCUS - .06))
        for k in range(3):
            angle = math.radians(90 + 120 * k)
            rim = (DISH_RADIUS * .93 * math.cos(angle), depth * .9, DISH_RADIUS * .93 * math.sin(angle))
            mesh.add('dark_metal', tube(rim, (0, DISH_FOCUS - .04, 0), .007, 6), tilt)


def thruster(mesh):
    """The argon Hall thruster on the trailing end, firing back along the track."""
    base = at(-HX, 0, .35, turning((0, 1, 0), (-1, 0, 0)))
    mesh.add('black_paint', box(.15, .012, .15), base @ at(0, .012))
    mesh.add('dark_metal', cylinder(.11, .13, 32), base @ at(0, .024))
    face = base @ at(0, .154)
    mesh.add('dark_metal', disc(.11, 0, 32, inner=.093), face)
    mesh.add('thruster_ceramic', disc(.093, -.004, 32, inner=.068), face)
    mesh.add('optics', disc(.085, -.012, 32, inner=.076), face)
    mesh.add('dark_metal', disc(.068, 0, 32), face)
    mesh.add('aluminium', cylinder(.016, .1, 12), base @ at(.0, .03, 0) @ at(.135, 0, 0))


def star_tracker(mesh, x, z, lean):
    pose = at(x, HY, z) @ at(r=rotation((1, 0, 0), lean))
    mesh.add('black_paint', box(.08, .03, .08), pose @ at(0, .03))
    mesh.add('aluminium', cylinder(.055, .12, 24), pose @ at(0, .06))
    mesh.add('black_paint', lathe([(.06, 0), (.1, .13), (.094, .13), (.054, .005)], 24), pose @ at(0, .18))
    mesh.add('optics', disc(.05, 0, 24), pose @ at(0, .185))


def laser_terminal(mesh, x, z, turn):
    """An optical inter-satellite link head: a squat base and a glossy turret."""
    pose = at(x, HY, z, rotation((0, 1, 0), turn))
    mesh.add('black_paint', cylinder(.13, .06, 28), pose)
    dome = [(math.cos(a) * .11, .06 + math.sin(a) * .11) for a in np.linspace(0, math.pi / 2, 10)]
    mesh.add('optics', lathe(dome, 28), pose)
    mesh.add('aluminium', disc(.035, 0, 20), pose @ at(.105, .11, 0, turning((0, 1, 0), (1, .5, 0))))


def zenith_equipment(mesh):
    star_tracker(mesh, -1.55, .55, 22)
    star_tracker(mesh, -1.55, -.55, -22)
    laser_terminal(mesh, 1.55, .62, 30)
    laser_terminal(mesh, 1.55, -.62, -30)
    laser_terminal(mesh, -.55, 0, 180)
    mesh.add('aluminium', cylinder(.06, .015, 20), at(.35, HY, .7))      # GNSS patch


def wing(mesh):
    """One wing in its own frame: hinge on +Z at the origin, cells facing +Y."""
    along = at(r=rotation((1, 0, 0), 90))                    # +Y of a part laid along +Z
    # The array drive on the chassis side, then its flange.
    mesh.add('dark_metal', [g.placed(along) for g in cylinder(.16, .32, 28)])
    mesh.add('black_paint', [g.placed(along) for g in cylinder(.12, .08, 24)], at(0, 0, .32))
    # Pantograph: an A-frame from the drive to the root of the array, and the boom along it.
    root = ARM
    for side in (1, -1):
        mesh.add('black_paint', tube((0, 0, .36), (side * 1.75, PANEL_LIFT - .02, root), .035))
        mesh.add('black_paint', tube((side * .9, PANEL_LIFT * .5, (root + .36) / 2), (0, 0, root), .022))
    start, end = .40, root + WING_LENGTH - .25
    mesh.add('black_paint', [g.placed(along) for g in box(.05, (end - start) / 2, .05)], at(0, 0, (start + end) / 2))
    fold = (WING_LENGTH - SEGMENT_GAP * (WING_SEGMENTS - 1)) / WING_SEGMENTS
    for k in range(WING_SEGMENTS):
        z0 = root + k * (fold + SEGMENT_GAP)
        z1 = z0 + fold
        y0, y1 = PANEL_LIFT, PANEL_LIFT + PANEL_THICKNESS
        x = WING_WIDTH / 2
        mesh.add('solar_cells', quad([(-x, y1, z0), (x, y1, z0), (x, y1, z1), (-x, y1, z1)], (0, 1, 0)))
        mesh.add('array_back', quad([(-x, y0, z0), (-x, y0, z1), (x, y0, z1), (x, y0, z0)], (0, -1, 0)))
        for corners, normal in (([(x, y0, z0), (x, y0, z1), (x, y1, z1), (x, y1, z0)], (1, 0, 0)),
                                ([(-x, y0, z0), (-x, y1, z0), (-x, y1, z1), (-x, y0, z1)], (-1, 0, 0)),
                                ([(-x, y0, z0), (x, y0, z0), (x, y1, z0), (-x, y1, z0)], (0, 0, -1)),
                                ([(-x, y0, z1), (-x, y1, z1), (x, y1, z1), (x, y0, z1)], (0, 0, 1))):
            mesh.add('aluminium', quad(corners, normal))
        # Stand-offs from the boom to the panel, and the hinges between folds.
        mesh.add('black_paint', tube((0, .05, (z0 + z1) / 2), (0, y0, (z0 + z1) / 2), .025, 8))
        if k:
            for hinge in (-1.6, 0, 1.6):
                mesh.add('aluminium', [g.placed(at(r=rotation((0, 0, 1), 90))) for g in cylinder(.012, .22, 8)],
                         at(hinge + .11, y0 + PANEL_THICKNESS / 2, z0 - SEGMENT_GAP / 2))


# ---- glTF -----------------------------------------------------------------------------

MATERIALS = {
    'mirror_film': dict(color=(1, 1, 1), metal=1.0, rough=.14, image='mirror_film'),
    'black_paint': dict(color=(.03, .03, .034), metal=0.0, rough=.78),
    'aluminium': dict(color=(.8, .81, .83), metal=1.0, rough=.34),
    'solar_cells': dict(color=(1, 1, 1), metal=0.0, rough=.24, image='solar_cells', two_sided=True),
    'array_back': dict(color=(1, 1, 1), metal=0.0, rough=.85, image='array_back', two_sided=True),
    'phased_array': dict(color=(1, 1, 1), metal=0.0, rough=.6, image='phased_array'),
    'dish': dict(color=(.028, .028, .032), metal=0.0, rough=.55, two_sided=True),
    'dark_metal': dict(color=(.2, .2, .22), metal=.85, rough=.42, two_sided=True),
    'thruster_ceramic': dict(color=(.82, .8, .74), metal=0.0, rough=.82, two_sided=True),
    'optics': dict(color=(.012, .016, .03), metal=0.0, rough=.06, two_sided=True),
}


class Gltf:
    def __init__(self):
        self.doc = {'asset': {'version': '2.0', 'generator': 'AeroDT build_starlink_v2_mini.py'},
                    'scene': 0, 'scenes': [{'name': 'starlink_v2_mini', 'nodes': [0]}],
                    'nodes': [], 'meshes': [], 'materials': [], 'textures': [], 'images': [],
                    'samplers': [{'magFilter': 9729, 'minFilter': 9987, 'wrapS': 10497, 'wrapT': 10497}],
                    'accessors': [], 'bufferViews': [], 'buffers': []}
        self.bin = bytearray()
        self.material_index, self.texture_index = {}, {}

    def view(self, data, target=None):
        while len(self.bin) % 4:
            self.bin.append(0)
        entry = {'buffer': 0, 'byteOffset': len(self.bin), 'byteLength': len(data)}
        if target:
            entry['target'] = target
        self.bin.extend(data)
        self.doc['bufferViews'].append(entry)
        return len(self.doc['bufferViews']) - 1

    def accessor(self, array, kind, bounds=False, target=34962):
        component = {np.float32: 5126, np.uint16: 5123, np.uint32: 5125}[array.dtype.type]
        entry = {'bufferView': self.view(array.tobytes(), target), 'componentType': component,
                 'count': int(array.shape[0]) if kind != 'SCALAR' else int(array.size), 'type': kind}
        if bounds:
            entry['min'] = [float(v) for v in array.min(0)]
            entry['max'] = [float(v) for v in array.max(0)]
        self.doc['accessors'].append(entry)
        return len(self.doc['accessors']) - 1

    def texture(self, name, data):
        if name not in self.texture_index:
            self.doc['images'].append({'name': name, 'mimeType': 'image/jpeg', 'bufferView': self.view(data)})
            self.doc['textures'].append({'sampler': 0, 'source': len(self.doc['images']) - 1})
            self.texture_index[name] = len(self.doc['textures']) - 1
        return self.texture_index[name]

    def material(self, name, images):
        if name not in self.material_index:
            spec = MATERIALS[name]
            pbr = {'baseColorFactor': [*spec['color'], 1.0], 'metallicFactor': spec['metal'],
                   'roughnessFactor': spec['rough']}
            if spec.get('image'):
                pbr['baseColorTexture'] = {'index': self.texture(spec['image'], images[spec['image']])}
            self.doc['materials'].append({'name': name, 'pbrMetallicRoughness': pbr,
                                          'doubleSided': bool(spec.get('two_sided'))})
            self.material_index[name] = len(self.doc['materials']) - 1
        return self.material_index[name]

    def mesh(self, name, mesh, images):
        primitives = []
        for material, (p, n, uv, i) in mesh.merged().items():
            index = i.astype(np.uint16 if len(p) < 65536 else np.uint32).reshape(-1)
            attributes = {'POSITION': self.accessor(p, 'VEC3', bounds=True), 'NORMAL': self.accessor(n, 'VEC3')}
            if MATERIALS[material].get('image'):
                attributes['TEXCOORD_0'] = self.accessor(uv, 'VEC2')
            primitives.append({'attributes': attributes,
                               'indices': self.accessor(index, 'SCALAR', target=34963),
                               'material': self.material(material, images), 'mode': 4})
        self.doc['meshes'].append({'name': name, 'primitives': primitives})
        return len(self.doc['meshes']) - 1

    def node(self, name, **fields):
        self.doc['nodes'].append({'name': name, **fields})
        return len(self.doc['nodes']) - 1

    def glb(self):
        while len(self.bin) % 4:
            self.bin.append(0)
        self.doc['buffers'] = [{'byteLength': len(self.bin)}]
        text = json.dumps(self.doc, separators=(',', ':')).encode()
        text += b' ' * (-len(text) % 4)
        total = 12 + 8 + len(text) + 8 + len(self.bin)
        return (struct.pack('<4sII', b'glTF', 2, total) + struct.pack('<I4s', len(text), b'JSON') + text
                + struct.pack('<I4s', len(self.bin), b'BIN\x00') + bytes(self.bin))


def quaternion(m):
    """glTF [x, y, z, w] of a rotation matrix (Shepperd: steady for half turns too)."""
    trace = m[0, 0] + m[1, 1] + m[2, 2]
    if trace > 0:
        s = math.sqrt(trace + 1) * 2
        q = ((m[2, 1] - m[1, 2]) / s, (m[0, 2] - m[2, 0]) / s, (m[1, 0] - m[0, 1]) / s, s / 4)
    elif m[0, 0] > m[1, 1] and m[0, 0] > m[2, 2]:
        s = math.sqrt(1 + m[0, 0] - m[1, 1] - m[2, 2]) * 2
        q = (s / 4, (m[0, 1] + m[1, 0]) / s, (m[0, 2] + m[2, 0]) / s, (m[2, 1] - m[1, 2]) / s)
    elif m[1, 1] > m[2, 2]:
        s = math.sqrt(1 + m[1, 1] - m[0, 0] - m[2, 2]) * 2
        q = ((m[0, 1] + m[1, 0]) / s, s / 4, (m[1, 2] + m[2, 1]) / s, (m[0, 2] - m[2, 0]) / s)
    else:
        s = math.sqrt(1 + m[2, 2] - m[0, 0] - m[1, 1]) * 2
        q = ((m[0, 2] + m[2, 0]) / s, (m[1, 2] + m[2, 1]) / s, s / 4, (m[1, 0] - m[0, 1]) / s)
    return [round(float(v), 9) for v in q]


def build(seed=20261120):
    rng = np.random.default_rng(seed)
    images = {'solar_cells': solar_cells(rng), 'array_back': array_back(rng),
              'mirror_film': mirror_film(rng), 'phased_array': phased_array(rng)}
    bus = Mesh()
    chassis(bus)
    user_antennas(bus)
    gateway_dishes(bus)
    thruster(bus)
    zenith_equipment(bus)
    wing_mesh = Mesh()
    wing(wing_mesh)

    gltf = Gltf()
    root = gltf.node('starlink_v2_mini', children=[])
    bus_node = gltf.node('chassis', mesh=gltf.mesh('chassis', bus, images))
    # Both wings turn together about the span (Z) to follow the Sun, so both nodes carry the
    # same turn. The port wing's mesh is the starboard one already turned half round about Y
    # (its cells still face up): Cesium bounds a model by carrying each mesh's min and max
    # corners through its node, and a node turned half round swaps them, which left the
    # whole port wing outside the model's bounding sphere.
    port_mesh = Mesh()
    for material, items in wing_mesh.parts.items():
        port_mesh.add(material, items, at(r=rotation((0, 1, 0), 180)))
    tilt = quaternion(rotation((0, 0, 1), ARRAY_TILT_DEG))
    starboard = gltf.node('solar_wing_starboard', mesh=gltf.mesh('solar_wing_starboard', wing_mesh, images),
                          translation=[0, 0, HZ], rotation=tilt)
    port = gltf.node('solar_wing_port', mesh=gltf.mesh('solar_wing_port', port_mesh, images),
                     translation=[0, 0, -HZ], rotation=tilt)
    gltf.doc['nodes'][root]['children'] = [bus_node, starboard, port]
    return gltf.glb(), {
        'array_area_m2': round(2 * WING_LENGTH * WING_WIDTH, 2),
        'total_area_m2': round(2 * WING_LENGTH * WING_WIDTH + BUS_LENGTH * BUS_WIDTH, 2),
        'span_m': round(2 * (HZ + ARM + WING_LENGTH), 3),
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument('--output', type=Path, default=ASSET / 'model.glb')
    args = parser.parse_args()
    data, figures = build()
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_bytes(data)
    print(json.dumps({'path': str(args.output), 'bytes': len(data),
                      'sha256': hashlib.sha256(data).hexdigest(), **figures}))


if __name__ == '__main__':
    main()
