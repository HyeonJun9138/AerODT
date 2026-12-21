"""Tailored seat upholstery for the existing KP-2A cabin and seat mounts."""

import copy
import math

import numpy as np

from build_detailed_cabins import texture
from build_uam_cabins import LAYOUTS
from cabin_detail_geometry import Furniture
from kp2a_scale import GROWTH
from split_rotor_nodes import add_accessor, islands_of, read_accessor


# Seat design units in the source KP2A cabin.
S = LAYOUTS["kp2a"]["seat"]
SEATS = ("Cabin_pilot", *(f"Cabin_passenger_{n:02d}" for n in range(1, 5)))
# The cabin kit seats six in three rows. The KP-2A carries four, in two rows facing each other, and baggage
# behind them (2026-11-23, user: it was a four-seater to begin with). The kit's third row is retired here: its
# nodes stay in the file, renamed and empty, and leave the cabin's record. kp2a_baggage_bay.py fits the bay.
RETIRED_SEATS = ("05", "06")
PASSENGER_FLOOR_Y = .639
# True size (2026-12-14, kp2a_scale.py: 10.0 m span; the cabin is 1.27 m wide at the floor, 1.20 m high under the
# wing over the front row and 1.27 m over the aft row). A seat keeps the size in metres it had when the model was
# drawn 13.2 m across, GROWTH times as wide and deep in file units: 0.48 m cushion, 0.44 m between the arms, 0.57 m
# deep. Its cushion stays 0.27 m above the floor (0.62 seat units, the people sit on it at that height), as low as a
# car's, which is what the headroom allows; above the cushion it is drawn BACK_STRETCH times as tall so the back
# reaches the shoulders and the headrest the back of the head of a full-size person.
PASSENGER_SEAT_SCALE = (.94 * GROWTH, 1.0, .91 * GROWTH)
PILOT_SEAT_SCALE = (GROWTH, 1.0, GROWTH)
CUSHION = .62
BACK_STRETCH = 1.45                                    # the back's top 0.59 m above the cushion, at the shoulders
BACK_TOP, HEAD_LIFT = 1.555, .16                       # the headrest rides this much higher on longer posts (seat units):
                                                       # 0.70 to 0.83 m above the cushion, behind the head
# Forward position, seat centre off the aisle, facing sign and seat approach point. The front row's backs are 2 cm
# from the pilot's; facing feet 9 cm apart; the outer arms 1 cm inside the wall; the aft row's backs clear the
# baggage divider (kp2a_baggage_bay.DIVIDER_X).
PASSENGER_ROWS = ((1.25, .279, -1, .98, .279), (.205, .279, 1, .475, .279))
WALK_HEIGHT_M = 1.15                                   # under the wing, stooping (passenger_boarding passage height)
# The boarding stair (drawn by the page 0.548 m wide, in metres) stands at the middle of the door opening (x .10 to
# .72), 0.30 m clear of the door swung open on its forward hinge, and just ahead of the aft seats; people step in and
# walk to the cross aisle between the two rows (x .62) before turning to their seats.
DOOR_STAIR_X, AISLE_X = .425, .62
BOARDING_HANDLES = (((.5204926, .7213089, .3909118), (.6387074, .7518387, .421949), 48),)
# Each backrest station gives height, shell rear, front centre and half-width.
BACK = np.array(
    [
        [0.53, -0.38, -0.23, 0.29],
        [0.56, -0.42, -0.18, 0.36],
        [0.66, -0.45, -0.15, 0.41],
        [0.78, -0.46, -0.13, 0.414],
        [0.90, -0.47, -0.165, 0.392],
        [1.02, -0.48, -0.19, 0.373],
        [1.16, -0.49, -0.205, 0.37],
        [1.30, -0.51, -0.22, 0.39],
        [1.41, -0.523, -0.244, 0.415],
        [1.49, -0.53, -0.277, 0.396],
        [1.535, -0.527, -0.313, 0.338],
        [1.555, -0.493, -0.361, 0.27],
    ]
)
# Longitudinal stations in the pan. Front rolls down into a waterfall edge.
PAN = np.array(
    [
        [-0.45, 0.485, 0.545, 0.265],
        [-0.415, 0.455, 0.59, 0.386],
        [-0.32, 0.438, 0.61, 0.44],
        [-0.18, 0.425, 0.608, 0.46],
        [0, 0.416, 0.618, 0.46],
        [0.20, 0.419, 0.64, 0.456],
        [0.35, 0.426, 0.64, 0.44],
        [0.445, 0.434, 0.624, 0.411],
        [0.49, 0.45, 0.589, 0.37],
        [0.515, 0.484, 0.543, 0.285],
        [0.525, 0.493, 0.533, 0.232],
        [0.531, 0.508, 0.522, 0.126],
    ]
)


def _section(stations, at, angle, *, wings=0, along_pan=False, channels=()):
    low, high, width = [np.interp(at, stations[:, 0], col) for col in stations.T[1:]]
    u, v = math.sin(angle), math.cos(angle)
    z = width * u
    cross = (low + high) / 2 + (high - low) / 2 * math.copysign(abs(v) ** 0.68, v)
    # Positive cross faces the occupant. Side bolsters cradle the back or hips.
    cross += wings * abs(u) ** 2.65 * max(0, v) ** 0.55
    central = max(0, 1 - (abs(u) / 0.74) ** 6) * max(0, v)
    for height in channels:
        cross -= 0.019 * central * math.exp(-(((at - height - 0.028 * u * u) / 0.018) ** 2))
    return [at, cross, z] if along_pan else [cross, at, z]


def _loft(f, stations, mat_face, cap_material, *, wings=0, along_pan=False, sides=36, channels=()):
    angles = np.linspace(-math.pi, math.pi, sides, endpoint=False)
    levels = sorted(
        {*stations[:, 0], *(h + offset for h in channels for offset in (-0.034, -0.016, 0, 0.016, 0.034, 0.05))}
    )
    vertices = np.array(
        [
            _section(stations, t, a, wings=wings, along_pan=along_pan, channels=channels)
            for t in levels
            for a in angles
        ]
    )
    faces, materials = [], []
    for row in range(len(levels) - 1):
        at = (levels[row] + levels[row + 1]) / 2
        for j, a in enumerate(angles):
            k = (j + 1) % sides
            a0, a1 = row * sides + j, row * sides + k
            face = [[a0, a0 + sides, a1 + sides], [a0, a1 + sides, a1]]
            if along_pan:
                face = [tri[::-1] for tri in face]
            faces.extend(face)
            materials.extend([mat_face(at, a + math.pi / sides)] * 2)
    # End caps have their own rim vertices so their normals stay flat.
    for first in (True, False):
        rim = vertices[:sides] if first else vertices[(len(levels) - 1) * sides : len(levels) * sides]
        base = len(vertices)
        vertices = np.vstack([vertices, rim, rim.mean(axis=0)])
        for j in range(sides):
            tri = [base + j, base + sides, base + (j + 1) % sides]
            if first != along_pan:
                tri = tri[::-1]
            faces.append(tri)
            materials.append(cap_material)
    faces = np.array(faces)
    normals = np.zeros_like(vertices)
    triangles = vertices[faces]
    normal = np.cross(triangles[:, 1] - triangles[:, 0], triangles[:, 2] - triangles[:, 0])
    for i in range(3):
        np.add.at(normals, faces[:, i], normal)
    normals /= np.maximum(np.linalg.norm(normals, axis=1, keepdims=True), 1e-12)
    uv = vertices[:, [0 if along_pan else 1, 2]] * 3.5
    for material in dict.fromkeys(materials):
        selection = faces[np.array(materials) == material]
        used, indices = np.unique(selection, return_inverse=True)
        f.append(material, vertices[used] * S, normals[used], uv[used], indices.ravel())


def _seat(f, m):
    def box(mat, center, size, radius=0.01):
        f.box(m[mat], np.array(center) * S, np.array(size) * S, radius * S, grain=12 / S)

    def tube(mat, coords, radius, sides=8):
        f.tube(m[mat], np.array(coords) * S, radius * S, sides)

    def front(stations, at, u, wings, pan=False):
        return np.array(_section(stations, at, math.asin(u), wings=wings, along_pan=pan))

    def upholstery(at, angle):
        if math.cos(angle) < -0.14:
            return m["shell"]
        return m["insert"] if abs(angle) < 0.78 else m["leather"]

    _loft(f, BACK, upholstery, m["leather"], wings=0.19, channels=(0.91, 1.07, 1.23))
    _loft(f, PAN, upholstery, m["leather"], wings=0.095, along_pan=True)
    # Reinforced shoulder yoke and head cushion sit on two telescoping posts.
    head = np.array(
        [
            [1.594, -0.438, -0.326, 0.19],
            [1.601, -0.458, -0.302, 0.240],
            [1.62, -0.474, -0.276, 0.289],
            [1.657, -0.487, -0.26, 0.308],
            [1.755, -0.503, -0.265, 0.322],
            [1.798, -0.495, -0.29, 0.30],
            [1.819, -0.477, -0.314, 0.262],
            [1.828, -0.451, -0.345, 0.205],
        ]
    )
    _loft(f, head, lambda t, a: m["leather"] if math.cos(a) > -0.55 else m["shell"], m["leather"], wings=0.085)
    for sign in (-1, 1):
        # Welt lies on the bolster boundary and follows its curvature.
        tube(
            "stitch",
            [front(BACK, t, sign * 0.704, 0.19) + [0.003, 0, 0] for t in np.linspace(0.60, 1.50, 27)],
            0.0045,
            6,
        )
        tube(
            "stitch",
            [front(PAN, t, sign * 0.704, 0.095, True) + [0, 0.003, 0] for t in np.linspace(-0.36, 0.47, 24)],
            0.0045,
            6,
        )
        tube("metal", [[-0.397, 1.52, sign * 0.145], [-0.402, 1.65, sign * 0.145]], 0.021)
        # Paired floor runners, raised shoes and a swept open-frame foot.
        z = sign * 0.286
        box("metal", [0.005, 0.035, z], [0.91, 0.047, 0.075], 0.013)
        for x in (-0.30, 0.31):
            box("panel", [x, 0.084, z], [0.115, 0.07, 0.108], 0.015)
        tube("shell", [[-0.30, 0.09, z], [-0.26, 0.16, z], [-0.113, 0.36, z], [-0.05, 0.40, z]], 0.041)
        tube("metal", [[0.31, 0.09, z], [0.273, 0.17, z], [0.163, 0.341, z], [0.10, 0.40, z]], 0.032)
        # Slim, curved arm with a recessed cantilever rising out of the seat shell.
        za = sign * 0.493
        tube(
            "metal",
            [
                [-0.30, 0.50, sign * 0.36],
                [-0.30, 0.55, sign * 0.435],
                [-0.285, 0.62, za],
                [-0.26, 0.72, za],
                [-0.195, 0.87, za],
                [-0.15, 0.885, za],
            ],
            0.033,
        )
        arm = np.array(
            [
                [-0.318, 0.873, 0.914, 0.026],
                [-0.27, 0.85, 0.951, 0.058],
                [-0.16, 0.85, 0.97, 0.071],
                [0.10, 0.86, 0.96, 0.073],
                [0.286, 0.867, 0.947, 0.065],
                [0.34, 0.903, 0.923, 0.036],
            ]
        )
        piece = Furniture()
        _loft(
            piece,
            arm,
            lambda t, a: m["leather"] if math.cos(a) > 0 else m["shell"],
            m["leather"],
            along_pan=True,
            sides=20,
        )
        for mat, (v, n, uv, ind) in piece.parts.items():
            f.append(mat, np.array(v) + [0, 0, za * S], n, uv, ind)
    box("shell", [-0.002, 0.389, 0], [0.79, 0.095, 0.76], 0.04)
    # A flat woven lap restraint follows the pan crown; buckle has a separate lift tab.
    for sign in (-1, 1):
        v = []
        for z in np.linspace(sign * 0.406, 0.017, 14):
            cx = 0.09 + 0.13 * (1 - abs(z) / 0.406)
            for x in (cx - 0.045, cx + 0.045):
                width = np.interp(x, PAN[:, 0], PAN[:, 3])
                p = front(PAN, x, z / width, 0.095, True)
                v.append(p + [0, 0.008 + 0.01 * (1 - abs(z) / 0.406), 0])
        v = np.array(v)
        ids = []
        for j in range(0, len(v) - 2, 2):
            pair = [j, j + 1, j + 3, j, j + 3, j + 2]
            ids.extend(pair if sign > 0 else [pair[k] for k in (0, 2, 1, 3, 5, 4)])
        f.append(m["belt"], v * S, [[0, 1, 0]] * len(v), v[:, [0, 2]] * 24, ids)
    box("metal", [0.215, 0.672, 0.016], [0.13, 0.033, 0.105], 0.013)
    box("panel", [0.222, 0.693, 0.016], [0.078, 0.016, 0.071], 0.006)


def _stretch_back(f):
    """Draw the seat above its cushion BACK_STRETCH times as tall (the back, arms and headrest), in place, and lift
    what is above the back (the headrest, on its posts) by HEAD_LIFT more. Below the cushion nothing moves. Normals
    follow the stretch."""
    top = CUSHION * S
    for v, n, _, _ in f.parts.values():
        p, q = np.array(v, float), np.array(n, float)
        head = p[:, 1] > BACK_TOP * S
        above = p[:, 1] > top
        p[above, 1] = top + (p[above, 1] - top) * BACK_STRETCH
        p[head, 1] += HEAD_LIFT * S
        q[above, 1] /= BACK_STRETCH
        q /= np.maximum(np.linalg.norm(q, axis=1, keepdims=True), 1e-12)
        v[:] = list(p)
        n[:] = list(q)


def _perforations(doc, binary, mat):
    # Subtle staggered pinholes, shared by all seat inserts. The normal map
    # rounds their edges; texture sampling supplies the farther-view mipmaps.
    y, x = np.mgrid[:128, :128]
    dx = (x + 8 * (y // 16) % 16) % 16 - 8
    dy = y % 16 - 8
    r2 = dx * dx + dy * dy
    hole = np.exp(-r2 / 2.8)
    fine = np.sin(x * math.pi / 2) * np.sin(y * math.pi / 2)
    luma = 241 + 2 * fine - 75 * hole
    rgb = np.repeat(luma[:, :, None], 3, axis=2)
    normal = np.stack([-dx * hole * 0.44, -dy * hole * 0.44, np.ones_like(hole)], axis=2)
    normal /= np.linalg.norm(normal, axis=2, keepdims=True)
    mat["pbrMetallicRoughness"]["baseColorTexture"] = {
        "index": texture(doc, binary, rgb, "KP2A_perforated_hide")
    }
    mat["normalTexture"] = {
        "index": texture(doc, binary, (normal * 0.5 + 0.5) * 255, "KP2A_perforation_normal"),
        "scale": 0.65,
    }


def _remove_boarding_trim(doc, binary, cabin, material, components):
    """Remove isolated decorative parts from the fixed boarding opening."""
    primitive, = [p for p in doc["meshes"][cabin["mesh"]]["primitives"]
                  if p["material"] == material]
    positions = np.asarray(read_accessor(doc, binary, primitive["attributes"]["POSITION"]))
    index = primitive["indices"]
    faces = np.asarray(read_accessor(doc, binary, index), dtype=int).reshape(-1, 3)
    groups = islands_of(positions, faces.ravel())
    removed = np.zeros(len(faces), dtype=bool)
    for side in (-1, 1):
        inboard = positions * [1, 1, side]
        for low, high, count in components:
            matches = [g for g in groups if np.allclose(inboard[g].min(axis=0), low, rtol=0, atol=1e-6)
                       and np.allclose(inboard[g].max(axis=0), high, rtol=0, atol=1e-6)]
            if len(matches) != 1:
                raise ValueError("KP-2A legacy cabin trim geometry changed")
            membership = np.isin(faces, matches[0])
            select = membership.all(axis=1)
            if select.sum() != count or np.any(membership.any(axis=1) != select):
                raise ValueError("KP-2A boarding trim is not isolated")
            removed |= select
    primitive["indices"] = add_accessor(
        doc, binary, faces[~removed].reshape(-1, 1).tolist(), kind="SCALAR",
        component=doc["accessors"][index]["componentType"], target=34963)


def _fit_passenger_floor(doc, binary, cabin, carpet):
    # A contoured passenger deck sits on the wider section of the fuselage;
    # the forward edge ends just below the cockpit step.
    sections = ((-.448, .358), (-.417, .373), (-.34, .400), (-.12, .443),
                (.16, .470), (.46, .491), (1.20, .490), (1.56, .466))
    vertices = [[x, PASSENGER_FLOOR_Y, side*width]
                for x, width in sections for side in (-1, 1)]
    ids = [(i, i+1, i+2, i+2, i+1, i+3)
           for i in range(0, len(vertices)-2, 2)]
    floor = Furniture()
    floor.append(carpet, vertices, [[0, 1, 0]]*len(vertices),
                 [[x*9, z*9] for x, _, z in vertices], np.asarray(ids).ravel())
    x, width = sections[-1]
    edge = [[x, y, side*half] for y, half in ((.55, .365), (PASSENGER_FLOOR_Y, width))
            for side in (-1, 1)]
    floor.append(carpet, edge, [[1, 0, 0]]*4,
                 [[z*9, y*9] for _, y, z in edge], [0, 2, 1, 1, 2, 3])
    for side in (-1, 1):
        # Keep the first tread level with the existing sill before the cabin steps down.
        tread = [[x, .740, side*z] for x, z in ((.318,.400),(.318,.534),(.685,.400),(.685,.534))]
        riser = [[x, y, side*.400] for x, y in ((.318,PASSENGER_FLOOR_Y),(.685,PASSENGER_FLOOR_Y),
                                                (.318,.740),(.685,.740))]
        indices = [0, 1, 2, 2, 1, 3]
        if side < 0:
            indices = [2, 1, 0, 3, 1, 2]
        floor.append(carpet, tread, [[0, 1, 0]]*4,
                     [[x*9, z*9] for x, _, z in tread], indices)
        floor.append(carpet, riser, [[0, 0, -side]]*4,
                     [[x*9, y*9] for x, y, _ in riser], [indices[i] for i in (2, 1, 0, 5, 4, 3)])
    cabin["children"].append(len(doc["nodes"]))
    doc["nodes"].append({"name": "KP2A_boarding_floor",
                         "mesh": floor.write(doc, binary, "KP2A_boarding_floor")})


def _fit_passenger_ceiling(doc, binary, cabin, static_cabin, materials):
    # The old boxes, lights and suspended trim hang below the door lintel.
    # Clear only the passenger overhead band; retain the sidewalls and cockpit.
    mesh = doc["meshes"][static_cabin["mesh"]]
    overhead = {materials[name] for name in ("liner", "metal", "rubber", "light")}
    for primitive in mesh["primitives"][:]:
        if primitive["material"] not in overhead:
            continue
        positions = np.asarray(read_accessor(doc, binary, primitive["attributes"]["POSITION"]))
        index = primitive["indices"]
        faces = np.asarray(read_accessor(doc, binary, index)).reshape(-1, 3)
        inside = ((positions[:, 0] >= -.261) & (positions[:, 0] <= 1.401)
                  & (positions[:, 1] >= 1.243) & (positions[:, 1] <= 1.355)
                  & (np.abs(positions[:, 2]) <= .493))
        remove = inside[faces].all(axis=1)
        if not remove.any():
            raise ValueError("KP-2A overhead trim geometry changed")
        if remove.all():
            mesh["primitives"].remove(primitive)
            continue
        primitive["indices"] = add_accessor(
            doc, binary, faces[~remove].reshape(-1, 1).tolist(), kind="SCALAR",
            component=doc["accessors"][index]["componentType"], target=34963)
    roof = Furniture()

    def ceiling(z):
        return 1.622 - .68*z*z

    stations = np.linspace(-.414, .414, 17)
    for z0, z1 in zip(stations[:-1], stations[1:]):
        panel = [[x, ceiling(z), z] for x, z in ((-.37,z0),(1.50,z0),(-.37,z1),(1.50,z1))]
        n = np.asarray([[0, -1, -1.36*z] for _, _, z in panel])
        n /= np.linalg.norm(n, axis=1)[:, None]
        roof.append(materials["liner"], panel, n, [[x*6, z*6] for x, _, z in panel],
                    [0, 1, 2, 2, 1, 3])
    for side in (-1, 1):
        z = side*.23
        roof.box(materials["light"], [.58, ceiling(z)-.004, z], [1.76, .009, .019], .004)
    cabin["children"].append(len(doc["nodes"]))
    doc["nodes"].append({"name": "KP2A_passenger_ceiling",
                         "mesh": roof.write(doc, binary, "KP2A_passenger_ceiling")})


def _fit_passenger_rows(nodes, profile, scale):
    approaches = []
    views = {view["id"]: view for view in profile["viewpoints"]}
    for row, (x, width, facing, approach_x, approach_z) in enumerate(PASSENGER_ROWS):
        depth, _, seat_width = PASSENGER_SEAT_SCALE
        rotation = [0, 1, 0, 0] if facing < 0 else [0, 0, 0, 1]
        for position, side in enumerate((-1, 1), start=1):
            suffix = f"{row * 2 + position:02d}"
            seat = nodes[f"Cabin_passenger_{suffix}"]
            occupant = nodes[f"Cabin_occupant_{suffix}"]
            origin = [x, PASSENGER_FLOOR_Y, side*width]
            seat.update(translation=origin, rotation=rotation, scale=[depth, 1, seat_width])
            # Keep the hidden authored scale used to show/hide seated passengers.
            hidden = profile["occupant_default_scale"]
            occupant.update(translation=origin, rotation=rotation,
                            scale=[depth*hidden, hidden, seat_width*hidden])
            view = views[f"seat_{suffix}"]
            view.update(eye=[x+facing*S*.06*depth, PASSENGER_FLOOR_Y+S*1.67, side*width],
                        forward=[facing, 0, 0])
            approaches.append([approach_x*scale, side*approach_z*scale])
    profile["ground_door"].update(
        forward_m=DOOR_STAIR_X*scale, right_m=.55*scale,
        cabin_path={"floor_height_m": PASSENGER_FLOOR_Y*scale,
                    "walk_height_m": WALK_HEIGHT_M, "walk_width_m": .42,
                    "entry_waypoints_m": [[x*scale, z*scale, y*scale] for x,z,y in (
                        (DOOR_STAIR_X,.500,.740), (AISLE_X,.500,.740), (AISLE_X,.278,.740),
                        (AISLE_X,.180,PASSENGER_FLOOR_Y),
                    )],
                    "seat_approaches_m": approaches})


def _retire_third_row(doc, nodes, profile):
    """Take the kit's third row (seats and their seated figures) out of the scene and out of the cabin's record."""
    index = {id(node): i for i, node in enumerate(doc["nodes"])}
    gone = set()

    def empty(node):
        for child in node.get("children", []):
            empty(doc["nodes"][child])
        name = node.get("name", "")
        node.clear()
        node["name"] = "Retired_" + name

    for suffix in RETIRED_SEATS:
        for name in (f"Cabin_passenger_{suffix}", f"Cabin_occupant_{suffix}"):
            gone.add(index[id(nodes[name])])
            empty(nodes[name])
    for node in doc["nodes"]:
        if "children" in node:
            node["children"] = [child for child in node["children"] if child not in gone]
    for scene in doc["scenes"]:
        scene["nodes"] = [root for root in scene["nodes"] if root not in gone]
    views = {f"seat_{suffix}" for suffix in RETIRED_SEATS}
    profile["viewpoints"] = [view for view in profile["viewpoints"] if view["id"] not in views]
    for key, prefix in (("occupant_nodes", "Cabin_occupant_"), ("seat_nodes", "Cabin_passenger_")):
        if key in profile:
            retired = {prefix + suffix for suffix in RETIRED_SEATS}
            profile[key] = [name for name in profile[key] if name not in retired]
    profile["passenger_seats"] = 2 * len(PASSENGER_ROWS)


def finish_cabin(doc, binary, profile, scale):
    """Replace shared seat furniture and recolour existing fitted cabin trim in memory."""
    nodes = {node.get("name"): node for node in doc["nodes"]}
    _retire_third_row(doc, nodes, profile)
    upholstery = []
    for name in SEATS:
        parent = nodes[name]
        child = nodes[name + "_upholstery"]
        if [doc["nodes"][i] for i in parent["children"]] != [child]:
            raise ValueError("Unexpected KP2 seat hierarchy: " + name)
        upholstery.append(child)
    if len({node["mesh"] for node in upholstery}) != 1:
        raise ValueError("KP2 seats no longer share the same upholstery")
    materials = {
        mat["name"].removeprefix("detailed_cabin_20260923_"): i
        for i, mat in enumerate(doc["materials"])
        if mat.get("name", "").startswith("detailed_cabin_20260923_")
    }
    static_cabin = nodes["detailed_cabin_20260923"]
    # These were added after the hatch was cut. Remove the rail, expansion
    # joint and recessed handle whose supporting wall ends at the opening.
    _remove_boarding_trim(doc, binary, static_cabin, materials["rubber"], (
        ((-.202, .7932, .4246), (1.326, .7996, .4310), 16),
        ((.36072, .5964, .42712), (.36328, .7596, .43032), 12),
    ))
    _remove_boarding_trim(doc, binary, static_cabin, materials["metal"], BOARDING_HANDLES)
    # Keep original woven/leather textures, normal maps and UV scale. Use material
    # copies for seat shells and supports so the cockpit panel keeps its finish.
    for name, color, rough in [
        ("leather", [0.037, 0.083, 0.108], 0.60),
        ("insert", [0.087, 0.173, 0.197], 0.86),
        ("shell", [0.185, 0.219, 0.224], 0.56),
        ("stitch", [0.55, 0.425, 0.255], 0.80),
        ("liner", [0.59, 0.58, 0.535], 0.92),
        ("carpet", [0.041, 0.064, 0.074], 0.98),
    ]:
        index = materials[name]
        mat = doc["materials"][index]
        if name in ("shell", "stitch", "leather", "insert"):
            mat = copy.deepcopy(mat)
            mat["name"] = "KP2A_cabin_" + name
            materials[name] = len(doc["materials"])
            doc["materials"].append(mat)
        mat["pbrMetallicRoughness"].update(baseColorFactor=[*color, 1], roughnessFactor=rough)
        mat["emissiveFactor"] = [c * 0.025 for c in color]
    _perforations(doc, binary, doc["materials"][materials["insert"]])
    f = Furniture()
    _seat(f, materials)
    _stretch_back(f)
    idx = f.write(doc, binary, "KP2A_contoured_upholstery")
    for child in upholstery:
        child["mesh"] = idx
    nodes["Cabin_pilot"]["scale"] = list(PILOT_SEAT_SCALE)
    cabin = nodes["AeroDT_Cabin"]
    _fit_passenger_floor(doc, binary, cabin, materials["carpet"])
    _fit_passenger_ceiling(doc, binary, cabin, static_cabin, materials)
    _fit_passenger_rows(nodes, profile, scale)
    # The people aboard are figures of the cast, sitting on these seats (kp2a_cabin_people.py).
    from kp2a_cabin_people import seat_people
    return seat_people(doc, binary, profile)
