"""Built detail for the KP-2C test airframe (the KP-2 miniature at its VDT span).

The miniature copies the operator's KP-2A blueprint exterior: fuselage, wings, tail,
control surfaces and landing gear. Those are modelled in Blender (blender/kp2c_parts.py) and
kept in the asset at source/parts.glb; `parts` reads them. The flown KP-2C test vehicle differs from that
blueprint where it was built rather than designed, and a photograph of it on the pad
shows how: black carbon booms carried under the wing, bare outrunner motors on black
mounts (the front pair on servo-driven tilt brackets at the boom ends), two-blade wooden
propellers, an all-white airframe without the blue tips, and dark landing-gear legs.
This module draws those parts, and the panel joints, hatches and fasteners of the shell.

All geometry is in the miniature's frame: metres at the 2.4 m build span, +Z forward,
+X port, +Y up. The hinge and shaft positions of the copied shell are kept as they are,
so the flight view turns the same nodes by the same angles.
"""
from __future__ import annotations

import hashlib
import json
import math
from pathlib import Path

import numpy as np
from PIL import Image

if __package__:
    from . import build_civilian_drones as drone, glb_scene, kp2c_gear_spec as gear
    from .aircraft_surfaces import Mesh, Surface, encode_image, fan, grid, grid_normals, unit
else:
    import build_civilian_drones as drone
    import glb_scene
    import kp2c_gear_spec as gear
    from aircraft_surfaces import Mesh, Surface, encode_image, fan, grid, grid_normals, unit

X = np.array((1.0, 0, 0))
Y = np.array((0, 1.0, 0))
Z = np.array((0, 0, 1.0))


# --------------------------------------------------------------------------- slicing

def slice_surfaces(surfaces, normal, offset):
    """Cut triangle surfaces with the plane normal . p = offset.

    Returns the cut polylines as (points, normals) arrays, in walking order.
    """
    normal = unit(np.asarray(normal, float))
    segments = []
    for s in surfaces:
        P, N, I = s.P, s.N, s.I
        d = P @ normal - offset
        for tri in I:
            sd = d[tri]
            if (sd > 0).all() or (sd < 0).all():
                continue
            cut = []
            for a, b in ((0, 1), (1, 2), (2, 0)):
                ia, ib = tri[a], tri[b]
                da, db = d[ia], d[ib]
                if (da > 0) == (db > 0) or da == db:
                    continue
                t = da / (da - db)
                cut.append((P[ia] + t * (P[ib] - P[ia]), N[ia] + t * (N[ib] - N[ia])))
            if len(cut) == 2:
                segments.append(cut)
    return _chain(segments)


def _chain(segments, tolerance=1e-6):
    if not segments:
        return []
    key = lambda p: tuple(np.round(p / tolerance).astype(np.int64))
    ends = {}
    for index, (a, b) in enumerate(segments):
        ends.setdefault(key(a[0]), []).append((index, 0))
        ends.setdefault(key(b[0]), []).append((index, 1))
    used = np.zeros(len(segments), bool)
    lines = []
    for start in range(len(segments)):
        if used[start]:
            continue
        used[start] = True
        chain = [segments[start][0], segments[start][1]]
        for forward in (True, False):
            while True:
                tip = chain[-1] if forward else chain[0]
                found = next(((i, e) for i, e in ends.get(key(tip[0]), []) if not used[i]), None)
                if found is None:
                    break
                index, end = found
                used[index] = True
                other = segments[index][1 - end]
                if forward:
                    chain.append(other)
                else:
                    chain.insert(0, other)
        points = np.array([c[0] for c in chain])
        normals = unit(np.array([c[1] for c in chain]))
        keep = np.r_[True, np.linalg.norm(np.diff(points, axis=0), axis=1) > 1e-7]
        if keep.sum() >= 2:
            lines.append((points[keep], normals[keep]))
    return lines


def clip(line, keep):
    """Split a polyline where `keep(point)` is false; returns the kept runs."""
    points, normals = line
    mask = np.array([bool(keep(p)) for p in points])
    runs, start = [], None
    for i, inside in enumerate(np.r_[mask, False]):
        if inside and start is None:
            start = i
        elif not inside and start is not None:
            if i - start >= 2:
                runs.append((points[start:i], normals[start:i]))
            start = None
    return runs


def seam(mesh, line, across, width=.0015, lift=.00035):
    """A thin joint line lying on the skin along a cut polyline."""
    points, normals = line
    across = unit(np.asarray(across, float))
    lifted = points + normals * lift
    rings = np.stack([lifted - across * width / 2, lifted + across * width / 2], axis=1)
    mesh.add("Joint line", grid(rings, np.zeros(rings.shape[:2] + (2,)), N=np.repeat(normals[:, None], 2, axis=1)))


def resample(line, step):
    """Evenly spaced stations along a polyline, with their skin normals."""
    points, normals = line
    lengths = np.r_[0, np.cumsum(np.linalg.norm(np.diff(points, axis=0), axis=1))]
    if lengths[-1] < step:
        return np.empty((0, 3)), np.empty((0, 3))
    count = int(lengths[-1] // step)
    at = (np.arange(count) + .5) * lengths[-1] / count
    p = np.column_stack([np.interp(at, lengths, points[:, k]) for k in range(3)])
    n = unit(np.column_stack([np.interp(at, lengths, normals[:, k]) for k in range(3)]))
    return p, n


def skin_hit(surfaces, origin, direction):
    """First skin point met by the ray origin + t * direction (t > 0), with its normal."""
    origin = np.asarray(origin, float)
    direction = unit(np.asarray(direction, float))
    best = None
    for s in surfaces:
        tri = s.P[s.I]
        a, b, c = tri[:, 0], tri[:, 1], tri[:, 2]
        e1, e2 = b - a, c - a
        h = np.cross(direction, e2)
        det = np.einsum('ij,ij->i', e1, h)
        ok = np.abs(det) > 1e-14
        f = np.where(ok, 1 / np.where(ok, det, 1), 0)
        sv = origin - a
        u = f * np.einsum('ij,ij->i', sv, h)
        q = np.cross(sv, e1)
        v = f * (q @ direction)
        t = f * np.einsum('ij,ij->i', e2, q)
        hit = ok & (u >= 0) & (v >= 0) & (u + v <= 1) & (t > 1e-9)
        if hit.any():
            k = np.flatnonzero(hit)[t[hit].argmin()]
            if best is None or t[k] < best[0]:
                n = unit(np.cross(e1[k], e2[k]))
                best = (t[k], n if n @ direction < 0 else -n)
    if best is None:
        return None
    return origin + direction * best[0], best[1]


# --------------------------------------------------------------------------- solids

def hull(points):
    """Convex hull of 2-D points, counter-clockwise."""
    pts = sorted(set(map(tuple, np.round(np.asarray(points, float), 9))))
    cross = lambda o, a, b: (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0])
    lower, upper = [], []
    for p in pts:
        while len(lower) >= 2 and cross(lower[-2], lower[-1], p) <= 0:
            lower.pop()
        lower.append(p)
    for p in reversed(pts):
        while len(upper) >= 2 and cross(upper[-2], upper[-1], p) <= 0:
            upper.pop()
        upper.append(p)
    return np.array(lower[:-1] + upper[:-1])


def circle(cy, cz, radius, count=20):
    a = np.linspace(0, math.tau, count, endpoint=False)
    return np.column_stack((cy + radius * np.cos(a), cz + radius * np.sin(a)))


def rect(y0, y1, z0, z1):
    return np.array(((y0, z0), (y1, z0), (y1, z1), (y0, z1)))


def plate_x(mesh, material, outline, x0, x1):
    """A flat plate across X: the convex hull of a (y, z) outline between stations x0 and x1."""
    outline = hull(outline)
    x0, x1 = min(x0, x1), max(x0, x1)
    rings = np.stack([np.column_stack((np.full(len(outline), x), outline)) for x in (x0, x1)])
    side = rings - np.array((0, *outline.mean(axis=0)))
    side[..., 0] = 0
    mesh.add(material, grid(rings, np.zeros((2, len(outline) + 1, 2)), wrap=True, N=unit(side)))
    blank = np.zeros((len(outline), 2))
    mesh.add(material, fan(rings[0], -X, blank), fan(rings[1], X, blank))


def block(mesh, material, a, b):
    """An axis-aligned block between two corners given in any order."""
    lo, hi = np.minimum(a, b), np.maximum(a, b)
    for axis in range(3):
        for upper in (0, 1):
            n = np.zeros(3)
            n[axis] = 1 if upper else -1
            i, j = [k for k in range(3) if k != axis]
            corners = []
            for ci, cj in ((0, 0), (1, 0), (1, 1), (0, 1)):
                p = np.empty(3)
                p[axis] = hi[axis] if upper else lo[axis]
                p[i] = hi[i] if ci else lo[i]
                p[j] = hi[j] if cj else lo[j]
                corners.append(p)
            mesh.add(material, Surface(np.array(corners), np.broadcast_to(n, (4, 3)), np.zeros((4, 2)),
                                       [[0, 1, 2], [0, 2, 3]]))


def cable(mesh, points, radius=.0016, steps=8):
    """A flexible lead through control points (a quadratic B-spline), swept as one tube."""
    points = np.asarray(points, float)
    path = [points[0]]
    for i in range(1, len(points) - 1):
        a = (points[i - 1] + points[i]) / 2 if i > 1 else points[0]
        c = (points[i] + points[i + 1]) / 2 if i < len(points) - 2 else points[-1]
        for t in np.linspace(0, 1, steps + 1)[1:]:
            path.append((1 - t) ** 2 * a + 2 * (1 - t) * t * points[i] + t ** 2 * c)
    path = np.array(path)
    along = unit(np.gradient(path, axis=0))
    side = unit(np.cross(along[0], X if abs(along[0][0]) < .9 else Y))
    rings, normals = [], []
    a = np.linspace(0, math.tau, 8, endpoint=False)
    for p, t in zip(path, along):
        side = unit(side - t * (side @ t))                         # carried along, so the lead does not twist
        n = np.outer(np.cos(a), side) + np.outer(np.sin(a), np.cross(t, side))
        rings.append(p + radius * n)
        normals.append(n)
    mesh.add("Cable", grid(np.array(rings), np.zeros((len(path), 9, 2)), wrap=True, N=np.array(normals)))


def screw(mesh, at, normal, radius=.0021, head=.0008):
    normal = unit(np.asarray(normal, float))
    first = unit(np.cross(normal, Z if abs(normal[2]) < .9 else X))
    a = np.linspace(0, math.tau, 9, endpoint=False)
    ring = np.outer(np.cos(a), first) + np.outer(np.sin(a), np.cross(normal, first))
    at = np.asarray(at, float) - normal * .0002
    rings = np.array([at + ring * r + normal * h for r, h in ((radius, 0), (radius * .92, head * .55), (radius * .55, head))])
    mesh.add("Fastener", grid(rings, np.zeros((3, 10, 2)), wrap=True, N=unit(np.array([ring, ring + normal * .6, ring * .5 + normal]))),
             fan(rings[-1], normal, np.zeros((9, 2))))


def rounded_square(half, corner, per_corner=5):
    """A square section with rounded corners, counter-clockwise from +X."""
    points = []
    for k, (sx, sy) in enumerate(((1, 1), (-1, 1), (-1, -1), (1, -1))):
        cx, cy = sx * (half - corner), sy * (half - corner)
        for a in np.linspace(k * math.pi / 2, (k + 1) * math.pi / 2, per_corner):
            points.append((cx + corner * math.cos(a), cy + corner * math.sin(a)))
    return np.array(points)


def tube_z(mesh, material, centre, half, z0, z1, corner=.005, tile=.048):
    """A square carbon tube along Z with closed ends; the weave repeats every `tile` metres."""
    section = rounded_square(half, corner)
    cx, cy = centre
    rings = np.stack([np.column_stack((cx + section[:, 0], cy + section[:, 1], np.full(len(section), z)))
                      for z in (z0, z1)])
    normals = np.repeat(unit(np.column_stack((section, np.zeros(len(section)))))[None], 2, axis=0)
    around = np.r_[0, np.cumsum(np.linalg.norm(np.diff(np.vstack([section, section[:1]]), axis=0), axis=1))]
    uv = np.stack(np.meshgrid(np.array((z0, z1)) / tile, around / tile, indexing="ij"), axis=-1)
    mesh.add(material, grid(rings, uv, wrap=True, N=normals))
    for z, n in ((z0, -Z), (z1, Z)):
        cap = np.column_stack((cx + section[:, 0], cy + section[:, 1], np.full(len(section), z)))
        mesh.add(material, fan(cap, n, section / tile))


# --------------------------------------------------------------------------- moulded parts

def parts(folder):
    """The parts modelled in Blender, checked against the digest in the asset's record: {node: [(finish, Surface)]}."""
    folder = Path(folder)
    record = json.loads((folder / "asset.json").read_text(encoding="utf-8"))["vdt_visual"]["parts"]
    path = folder / record["path"]
    if hashlib.sha256(path.read_bytes()).hexdigest() != record["sha256"]:
        raise ValueError("KP-2C parts differ from their registered digest")
    doc, blob = glb_scene.read_glb(path)
    found = {}
    for node in doc["nodes"]:
        if "mesh" not in node:
            continue
        for p in doc["meshes"][node["mesh"]]["primitives"]:
            xyz, normal = (glb_scene.accessor(doc, blob, p["attributes"][k]).astype(float) for k in ("POSITION", "NORMAL"))
            faces = glb_scene.accessor(doc, blob, p["indices"]).astype(int).reshape(-1, 3)
            found.setdefault(node["name"], []).append(
                (doc["materials"][p["material"]]["name"], Surface(xyz, normal, np.zeros((len(xyz), 2)), faces)))
    return found


# --------------------------------------------------------------------------- finishes

WOOD = (.43, .27, .15)   # lacquered beech, as the propellers in the photograph

def finishes(weave):
    """Materials of the built test airframe, by the names the shell and this module use.

    `weave` is the carbon textile image the drone modeller uses for its booms.
    """
    wood = WOOD
    return {
        # Primed and painted composite: matt white everywhere, the fuselage a little smoother.
        "Opaque white fuselage": drone.mat((.935, .935, .925), .46, .01),
        "Porcelain": drone.mat((.93, .93, .92), .52, .01),
        "Access panel": drone.mat((.90, .90, .89), .44, .02),
        "Joint line": drone.mat((.46, .48, .50), .70),
        "Carbon boom": drone.mat((.30, .31, .33), .36, .18, textures={"base": weave}),
        "Black anodised": drone.mat((.06, .065, .07), .38, .55),
        "Fastener": drone.mat((.63, .65, .67), .30, .86),
        "Servo case": drone.mat((.045, .05, .055), .48),
        "Servo heat sink": drone.mat((.30, .31, .33), .34, .84),
        "Servo horn": drone.mat((.12, .29, .62), .31, .78),
        "Motor bell": drone.mat((.66, .68, .70), .27, .90),
        "Motor cap": drone.mat((.07, .075, .08), .34, .60),
        "Motor winding": drone.mat((.60, .31, .125), .49, .67),
        "Cable": drone.mat((.035, .035, .04), .62),
        "Gear leg": drone.mat((.10, .105, .11), .40, .35),
        # Lacquered beech propellers (the two-blade XOAR fixed-pitch set of the KP-2C package).
        "Propeller": drone.mat(wood, .42, .0),
        "Blade tip": drone.mat(wood, .42, .0),
        "Prop hub": drone.mat(tuple(c * .80 for c in wood), .45, .0),
        "Propeller sweep colour": drone.mat(wood, .55),
    }


# --------------------------------------------------------------------------- running gear

# The finishes of the parts that turn, with the label each carries for the flight view's light (build_kp2_finish.py: 29
# machined metal, 31 rubber, composite and dark paint).
GEAR_FINISH = {"Gear leg": 31, "Machined metal": 29, "Elastomer": 31, "Graphite composite": 31}


def running_gear():
    """The steered nose leg, its wheels and the main wheels, as (node, mesh, pivot, axis) for the moulded parts."""
    return [(node, Mesh(), np.array(at), axis) for node, _, at, axis, _ in gear.MOVERS]


def gear_node(doc, name, mesh, palette, pivot, parent):
    """One draw call for one turning part. Its finishes are the rows of a picture of four by four points, picked by the
    second number of the label, so each keeps the colour, metalness and roughness it has on the parts that stand still."""
    label = "KP2C running gear"
    if label not in doc.material_index:
        rows = [palette[finish] for finish in GEAR_FINISH]
        colour = np.array([[row["color"]] * 4 for row in rows])
        orm = np.array([[(1., row["roughness"], row["metallic"])] * 4 for row in rows])
        pictures = [encode_image(Image.fromarray(np.rint(a * 255).astype(np.uint8)), "png") for a in (colour, orm)]
        doc.material(label, dict(color=(1, 1, 1), metallic=1, roughness=1))
        doc.doc["samplers"].append({"magFilter": 9728, "minFilter": 9728, "wrapS": 10497, "wrapT": 10497})
        pbr = doc.doc["materials"][-1]["pbrMetallicRoughness"]
        for key, picture in zip(("baseColorTexture", "metallicRoughnessTexture"), pictures):
            index = doc._texture(*picture)
            doc.doc["textures"][index]["sampler"] = len(doc.doc["samplers"]) - 1
            pbr[key] = {"index": index, "texCoord": 1}
    P, N, tags, faces, count = [], [], [], [], 0
    for finish, p, n, _, _, i in mesh.primitives():
        P.append(p)
        N.append(n)
        tags.append(np.tile((-GEAR_FINISH[finish], (list(GEAR_FINISH).index(finish) + .5) / len(GEAR_FINISH)), (len(p), 1)))
        faces.append(i + count)
        count += len(p)
    P, N, tags = (np.concatenate(a).astype(np.float32) for a in (P, N, tags))
    faces = np.concatenate(faces).astype(np.uint16)
    vertex = lambda a, kind, **more: doc._accessor(a, kind, 5126, 34962, **more)
    attributes = {"POSITION": vertex(P, "VEC3", bounds=True), "NORMAL": vertex(N, "VEC3"),
                  "TEXCOORD_0": vertex(np.zeros((count, 2), np.float32), "VEC2"), "TEXCOORD_1": vertex(tags, "VEC2")}
    doc.doc["meshes"].append({"name": name, "primitives": [{"attributes": attributes, "mode": 4, "material": doc.material_index[label],
                                                           "indices": doc._accessor(faces.ravel(), "SCALAR", 5123, 34963)}]})
    doc.doc["nodes"].append({"name": name, "mesh": len(doc.doc["meshes"]) - 1, "translation": [float(x) for x in pivot]})
    index = len(doc.doc["nodes"]) - 1
    doc.doc["nodes"][parent].setdefault("children", []).append(index)
    return index


def gear_records():
    """What the flights turn (axes in the nodes' frames), and the same legs for the Library (gear_pose.js)."""
    still = {"piston": "Airframe", "axis": [0, 1, 0], "static": 0, "max": 0}           # drawn loaded, without a stroke
    turning = {"positive": "nose wheel to starboard, wheel rolling forward",
               "nodes": [{"name": node, **({"parent": parent} if parent else {}), "axis": list(axis), "channel": channel,
                          **({"radius_m": gear.RADIUS[node]} if node in gear.RADIUS else {})}
                         for node, parent, _, axis, channel in gear.MOVERS]}
    legs = {"kind": "wheels", "units": "metres", "wheelbase_file": round(gear.NOSE_AXLE[2] - gear.MAIN_AXLE[2], 6), "legs": [
        {"name": "nose", **still, "wheels": [{"node": gear.NOSE_WHEEL, "axis": [-1, 0, 0], "radius": gear.NOSE_RADIUS}],
         "steer": {"node": gear.STEER, "axis": [0. - v for v in gear.RAKE], "max_deg": gear.STEER_LIMIT_DEG}},
        {"name": "main", **still, "wheels": [{"node": gear.MAIN_WHEELS, "axis": [-1, 0, 0], "radius": gear.MAIN_RADIUS}]}]}
    return turning, legs


# --------------------------------------------------------------------------- booms

BOOM_Y = .341        # centre line of the carbon booms, carried on the wing's underside
BOOM_HALF = .0165    # half the side of the square tube
BOOM_FRONT, BOOM_REAR = .497, -.648
CHEEK = .0245        # inner face of the tilt-fork cheeks from the boom centre line
CHEEK_T = .003


def booms(body, centres):
    """The two square carbon booms with their end caps and the bolts of the saddles under the wing."""
    for x in centres:
        tube_z(body, "Carbon boom", (x, BOOM_Y), BOOM_HALF, BOOM_REAR, BOOM_FRONT)
        cap = BOOM_HALF + .0012
        block(body, "Black anodised", (x - cap, BOOM_Y - cap, BOOM_REAR - .006), (x + cap, BOOM_Y + cap, BOOM_REAR + .004))
        # Each printed saddle (kp2c_parts.py) is held by two bolts up through its ears.
        for z, y in ((.183, .3414), (-.078, .3364)):
            for side in (-1, 1):
                for dz in (-.012, .012):
                    screw(body, (x + side * (BOOM_HALF + .0162), y, z + dz), -Y, .0026, .0014)


# --------------------------------------------------------------------------- motors

def outrunner(fixed, fixed_origin, rotor, axis, face, root):
    """A bare outrunner (the KDE5215 of the package) and the hub of a two-blade propeller.

    The base goes to `fixed` at `fixed_origin` (the mounting face), the bell, collet, hub
    and nut to `rotor` about its own origin on the same axis. `face` and `root` are the
    mounting face's and the blade root's stations along the shaft in the rotor's frame.
    """
    axis = unit(np.asarray(axis, float))
    origin = np.asarray(fixed_origin, float)
    drone.turned(fixed, "Motor cap", origin, axis, [0, .0040], [.0318, .0310], 36)
    for k in range(4):
        angle = math.pi / 4 + k * math.pi / 2
        side = unit(np.cross(axis, X if abs(axis[0]) < .9 else Y))
        other = np.cross(axis, side)
        screw(fixed, origin + axis * .0040 + .0225 * (math.cos(angle) * side + math.sin(angle) * other), axis,
              .0018, .0007)
    turn = lambda material, lengths, radii, sides=40: drone.turned(rotor, material, axis * face, axis,
                                                                    lengths, radii, sides)
    turn("Motor winding", [.0038, .0052], [.0333, .0333])
    turn("Motor bell", [.0050, .0064, .0400, .0440], [.0346, .0362, .0362, .0336])
    turn("Motor cap", [.0280, .0312], [.03635, .03635])
    # Six ventilation spokes across the top of the bell, and the shaft collet.
    side = unit(np.cross(axis, X if abs(axis[0]) < .9 else Y))
    other = np.cross(axis, side)
    for k in range(6):
        a = k * math.tau / 6
        d = math.cos(a) * side + math.sin(a) * other
        drone.rod(rotor, "Motor cap", axis * (face + .0442) + d * .010, axis * (face + .0442) + d * .0282, .0030, sides=6)
    hub = root - face
    turn("Fastener", [.0440, .0462, hub - .0095], [.0105, .0105, .0090], 20)
    turn("Prop hub", [hub - .0095, hub - .0080, hub + .0080, hub + .0095], [.0150, .0176, .0176, .0154], 28)
    turn("Fastener", [hub + .0095, hub + .0130, hub + .0185], [.0086, .0078, .0028], 16)


FRONT_LIFT = .010    # the front blades sit this much further along the shaft, ahead of the bell
REAR_LIFT = .018     # and the rear blades this much higher


def wooden_blades(rotor, front, turn, radius, count):
    """Carve the two-blade propeller in place of the blueprint's blades: same shaft, clock and root plane.

    One smooth twisted aerofoil from the hub boss to a rounded tip, at the packaged propeller's diameter. The pitch
    line is that of a fixed 0.40 D pitch, washed into the boss where the blade thickens to the full depth of the wood.
    """
    shaft = 2 if front else 1
    old = np.concatenate([part.P for part in rotor.by_material.pop("Propeller")])
    planar = np.delete(old, shaft, axis=1)
    tip = old[np.linalg.norm(planar, axis=1).argmax()]
    clock = math.atan2(-tip[1] if front else tip[2], tip[0])
    root = np.zeros(3)
    root[shaft] = np.median(old[np.linalg.norm(planar, axis=1) < .4 * np.linalg.norm(planar, axis=1).max(), shaft])
    # About +Y; the front pair is turned to pull along +Z.
    basis = np.array(((1., 0, 0), (0, 0, -1.), (0, 1., 0))) if front else np.eye(3)
    r = np.array([.055, .085, .12, .16, .21, .27, .34, .42, .51, .60, .69, .78, .86, .915, .95, .975, .991, 1.])
    chord = np.interp(r, [.055, .10, .16, .22, .30, .38, .50, .65, .80, .92, .95, .975, .991, 1.],
                      [.082, .088, .126, .170, .196, .200, .186, .160, .131, .105, .094, .073, .045, .018])
    thick = np.interp(r, [.055, .12, .22, .35, .6, 1.], [.80, .62, .27, .165, .120, .105])
    sweep = .012 * np.sin(np.pi * np.clip((r - .1) / .75, 0, 1)) - .030 * np.clip((r - .72) / .28, 0, 1) ** 2
    pitch = np.arctan(.80 / (2 * math.pi * np.maximum(r, .20))) * np.interp(r, [.05, .24], [.45, 1.])
    a = np.linspace(0, math.tau, 14, endpoint=False)
    u = np.cos(a)                                                  # +1 at the leading edge
    # A flat-bottomed section, deepest ahead of the middle, that becomes an oval at the boss.
    upper = np.where(np.sin(a) >= 0, 1., 0.)
    shape = np.sin(a) * (1 + .28 * u) * np.where(upper > 0, 1., .34)
    oval = np.sin(a)
    blend = np.clip((r - .08) / .16, 0, 1)
    rows, layers = [], []
    for i, t in enumerate(r):
        w = blend[i] * blend[i] * (3 - 2 * blend[i])
        along, up = (.5 * u + .06 * w) * chord[i], .5 * (w * shape * 1.35 + (1 - w) * oval) * thick[i] * chord[i]
        c, s = math.cos(pitch[i]), math.sin(pitch[i])
        rows.append(np.column_stack((np.full(len(a), t), along * c - up * s + sweep[i], along * s + up * c)))
        layers.append(1 + .035 * np.sin(9 * t + 2.2 * u) - .05 * (1 - w))
    rows, layers = np.array(rows), np.array(layers)
    extent = np.linalg.norm(rows[..., :2], axis=-1).max()
    rows *= radius / extent
    split = 13                                                     # the lacquered tip is its own finish
    for blade in range(count):
        angle = clock + blade * math.tau / count
        span = np.array((math.cos(angle), 0, math.sin(angle)))
        ahead = -turn * np.array((-math.sin(angle), 0, math.cos(angle)))
        points = rows[..., :1] * span + rows[..., 1:2] * ahead + rows[..., 2:] * Y
        normals = grid_normals(points, wrap=True)
        if np.sum(normals * (points - points.mean(axis=1, keepdims=True))) < 0:
            normals = -normals
        points, normals = points @ basis.T + root, normals @ basis.T
        for material, part in (("Propeller", slice(None, split + 1)), ("Blade tip", slice(split, None))):
            shape_uv = np.zeros((len(points[part]), len(a) + 1, 2))
            rotor.add(material, grid(points[part], shape_uv, wrap=True, N=normals[part],
                                     C=np.repeat(layers[part][..., None], 3, axis=2)))
        end = fan(points[-1], basis @ span, np.zeros((len(a), 2)))
        end.C = np.full((len(end.P), 3), layers[-1].mean())
        rotor.add("Blade tip", end)


def seat_rotor(rotor, front):
    """Drop the KP-2A spinner and fairing hub; move the copied blades onto the motor."""
    rotor.by_material.pop("Graphite composite", None)
    shift = (0, 0, FRONT_LIFT) if front else (0, REAR_LIFT, 0)
    rotor.by_material["Propeller"] = [s.transformed(np.eye(3), shift) for s in rotor.by_material.get("Propeller", [])]


def blade_root(rotor, front):
    """Where the fitted blades meet the shaft, along it, in the rotor's own coordinates."""
    shaft = 2 if front else 1
    points = np.concatenate([s.P for s in rotor.by_material["Propeller"]])
    radii = np.linalg.norm(np.delete(points, shaft, axis=1), axis=1)
    return float(np.median(points[radii < .4 * radii.max(), shaft]))


def rear_motor(body, rotor, shaft):
    """The black mount box at a boom's aft end, its plate, and the motor on it."""
    sx, sy, sz = map(float, shaft)
    top = BOOM_Y + BOOM_HALF
    drone.enclosure(body, "Black anodised", (sx, (top + sy - .004) / 2, sz), (.0215, (sy - .004 - top) / 2 + .003, .033), .24)
    drone.turned(body, "Black anodised", (sx, sy - .0045, sz), Y, [0, .0040, .0045], [.034, .034, .0325], 36)
    for k in range(4):
        angle = math.pi / 4 + k * math.pi / 2
        screw(body, (sx + .0275 * math.cos(angle), sy - .0005, sz + .0275 * math.sin(angle)), Y, .0022, .0009)
    # Speed-controller lead out of the box and back into the boom.
    cable(body, [(sx - .016, sy - .03, sz - .028), (sx - .02, sy - .046, sz - .046), (sx - .011, top - .002, sz - .06)], .0019)
    outrunner(body, (sx, sy, sz), rotor, Y, 0.0, blade_root(rotor, False))


# --------------------------------------------------------------------------- tilt fittings

SERVO = dict(height=.0456, length=.048, width=.024, front=.012)  # a standard high-torque servo at 1.2 scale


def tilt_fittings(body, mount, rotor, hinge, shaft, side):
    """Fork, bearing, direct-drive tilt servo and motor bracket of one front boom.

    `side` is +1 for the port boom (x > 0) and -1 for starboard. The fixed parts go to
    `body` in airframe coordinates and the parts that tilt to `mount`, about the hinge.
    The servo's output shaft is the hinge axis, so its horn turns with the bracket by
    exactly the drawn tilt and needs no linkage of its own.
    """
    hx, hy, hz = map(float, hinge)
    foot = np.asarray(shaft, float) - hinge    # the motor's shaft from the hinge, at cruise (+Z)
    out, inb = side, -side
    at = lambda offset: hx + offset

    # Clamp block on the boom end, and the fork cheeks it carries up to the hinge.
    cap = BOOM_HALF + .004
    block(body, "Black anodised", (hx - cap, BOOM_Y - cap, BOOM_FRONT - .040), (hx + cap, BOOM_Y + cap, BOOM_FRONT + .002))
    for z in (BOOM_FRONT - .031, BOOM_FRONT - .011):
        for direction in (out, inb):
            screw(body, (at(direction * cap), BOOM_Y, z), (direction, 0, 0), .0024, .0009)
    small = np.vstack([rect(BOOM_Y - cap, BOOM_Y + cap, BOOM_FRONT - .036, BOOM_FRONT - .002), circle(hy, hz, .0130)])
    servo_plate = np.vstack([small, rect(hy - .0165, hy + .0165, hz - .046, hz + .0205)])
    for direction, outline in ((out, small), (inb, servo_plate)):
        plate_x(body, "Black anodised", outline, at(direction * CHEEK), at(direction * (CHEEK + CHEEK_T)))
    face = CHEEK + CHEEK_T
    drone.turned(body, "Black anodised", (at(out * face), hy, hz), (out, 0, 0), [0, .0035, .0045],
                 [.0090, .0090, .0078], 28)
    drone.turned(body, "Fastener", (at(out * (face + .0045)), hy, hz), (out, 0, 0), [0, .0034], [.0062, .0062], 6)
    drone.turned(body, "Fastener", (at(out * (face + .0079)), hy, hz), (out, 0, 0), [0, .0013, .0020],
                 [.0032, .0032, .0022], 12)

    # The servo: output face toward the bracket, its body standing inboard of the cheek.
    top = face + .0023
    h, length, width = SERVO["height"], SERVO["length"], SERVO["width"]
    z0, z1 = hz - (length - SERVO["front"]), hz + SERVO["front"]
    y0, y1 = hy - width / 2, hy + width / 2
    span = lambda a, b: (at(inb * a), at(inb * b))
    xa, xb = span(top, top + .010)
    block(body, "Servo case", (xa, y0, z0), (xb, y1, z1))
    xa, xb = span(top + .010, top + .034)
    block(body, "Servo heat sink", (xa, y0 + .0005, z0 + .0005), (xb, y1 - .0005, z1 - .0005))
    for k in range(5):
        xa, xb = span(top + .0148 + .0042 * k, top + .0160 + .0042 * k)
        block(body, "Servo heat sink", (xa, y0 - .0007, z0 - .0007), (xb, y1 + .0007, z1 + .0007))
    xa, xb = span(top + .034, top + h)
    block(body, "Servo case", (xa, y0, z0), (xb, y1, z1))
    xa, xb = span(top + .0105, top + .0135)
    block(body, "Servo case", (xa, y0 + .0015, z0 - .0085), (xb, y1 - .0015, z1 + .0085))
    drone.turned(body, "Servo case", (at(inb * top), hy, hz), (out, 0, 0), [0, .0017], [.0078, .0071], 24)
    for z in (z0 - .0045, z1 + .0045):
        for dy in (-.0062, .0062):
            drone.turned(body, "Fastener", (at(inb * face), hy + dy, z), (inb, 0, 0), [0, top + .0105 - face],
                         [.0027, .0027], 6)
            screw(body, (at(inb * (top + .0135)), hy + dy, z), (inb, 0, 0), .0020, .0011)
    # The servo lead runs aft beside the boom and into it behind the clamp.
    cable(body, [(at(inb * (top + h - .006)), hy - .007, z0 - .0005),
                 (at(inb * (top + h - .004)), hy - .020, z0 - .012),
                 (at(inb * .040), BOOM_Y + .006, BOOM_FRONT - .050),
                 (at(inb * (BOOM_HALF + .003)), BOOM_Y + .004, BOOM_FRONT - .062),
                 (at(inb * (BOOM_HALF - .002)), BOOM_Y + .004, BOOM_FRONT - .066)], .0017)
    drone.turned(body, "Servo case", (at(inb * (BOOM_HALF - .0005)), BOOM_Y + .004, BOOM_FRONT - .066), (inb, 0, 0),
                 [0, .0018, .0026], [.0040, .0040, .0032], 14)

    # Parts that tilt, about the hinge: the hub between the cheeks, two side arms out to the
    # motor plate, the servo horn and the washers.
    drone.turned(mount, "Black anodised", (-CHEEK + .0003, 0, 0), X, [0, 2 * CHEEK - .0006], [.0092, .0092], 28)
    plate_at = foot[2] - .0150
    arm = np.vstack([circle(0, 0, .0092), rect(foot[1] - .021, foot[1] + .021, plate_at - .006, plate_at)])
    for direction in (out, inb):
        plate_x(mount, "Black anodised", arm, direction * .0165, direction * .0195)
    block(mount, "Black anodised", (-.0215, foot[1] - .0235, plate_at), (.0215, foot[1] + .0235, plate_at + .0036))
    drone.turned(mount, "Servo horn", (inb * .0198, 0, 0), (inb, 0, 0), [0, .0005, .0035, .0042],
                 [.0140, .0147, .0147, .0137], 32)
    for k in range(4):
        angle = math.pi / 4 + k * math.pi / 2
        screw(mount, (inb * .0198, .0110 * math.cos(angle), .0110 * math.sin(angle)), (out, 0, 0), .0017, .0006)
    drone.turned(mount, "Fastener", (inb * .0240, 0, 0), (inb, 0, 0), [0, top - .0240 + .0002], [.0030, .0030], 12)
    drone.turned(mount, "Fastener", (out * .0195, 0, 0), (out, 0, 0), [0, CHEEK - .0195], [.0070, .0070], 24)
    # Motor lead from the boom into the bracket, looping past the hinge.
    cable(mount, [(inb * .010, foot[1] - .012, plate_at - .001), (inb * .012, -.016, .018),
                  (inb * .011, -.014, -.004)], .0019)

    # The motor stands on the bracket's plate; its rotor turns about the shaft.
    # The rotor node sits at the shaft station `foot`, a little ahead of the plate.
    outrunner(mount, (foot[0], foot[1], plate_at + .0036), rotor, Z, plate_at + .0036 - foot[2],
              blade_root(rotor, True))


# --------------------------------------------------------------------------- joints

def joints(body, shells):
    """Panel joints of the shell, with the bolts and fasteners that close them."""
    wing = shells["_KP2A_Wing"]
    hull_parts = shells["_KP2A_Body"]
    for side in (1, -1):
        # Outer wing panels at the fuselage; the rear wing on the V struts.
        for line in slice_surfaces(wing, X, side * .186):
            for run in clip(line, lambda p: p[1] < .45):
                seam(body, run, X)
        for line in slice_surfaces(wing, X, side * .345):
            for run in clip(line, lambda p: p[1] > .62):
                seam(body, run, X)
        for z in (.035, .235):
            hit = skin_hit(wing, (side * .118, 1, z), -Y)
            if hit is not None:
                screw(body, hit[0], hit[1], .0042, .0013)
    # Nose and tail joints, and the battery hatch ahead of the wing.
    for z in (.505, -.47):
        for line in slice_surfaces(hull_parts, Z, z):
            seam(body, line, Z)
            for point, normal in zip(*resample(line, .05)):
                screw(body, point, normal, .0019, .0007)
    hatch = dict(x=.072, z0=.372, z1=.522)
    top = lambda p: p[1] > .30
    for z in (hatch["z0"], hatch["z1"]):
        for line in slice_surfaces(hull_parts, Z, z):
            for run in clip(line, lambda p: top(p) and abs(p[0]) <= hatch["x"]):
                seam(body, run, Z)
    for x in (-hatch["x"], hatch["x"]):
        for line in slice_surfaces(hull_parts, X, x):
            for run in clip(line, lambda p: top(p) and hatch["z0"] <= p[2] <= hatch["z1"]):
                seam(body, run, X)
        for z in (hatch["z0"] + .013, hatch["z1"] - .013):
            hit = skin_hit(hull_parts, (x * .80, 1, z), -Y)
            if hit is not None:
                point, normal = hit
                drone.turned(body, "Fastener", point - normal * .0002, normal, [0, .0008, .0014],
                             [.0046, .0044, .0030], 14)
                drone.rod(body, "Joint line", point + normal * .0013 - (.0032, 0, 0),
                          point + normal * .0013 + (.0032, 0, 0), .0006, sides=6)


# --------------------------------------------------------------------------- control surfaces

def control_linkages(body, levers, shells):
    """A servo hatch on the fixed skin and a horn on each control surface, joined by a rod.

    `levers` holds (mesh or None, pivot, hinge axis) per surface. The horn goes to the
    surface's own mesh about its pivot (so it deflects with it) or, without one, to `body`.
    """
    fixed = shells["_KP2A_Wing"]
    moving = shells["_KP2A_FlightSurface"]
    for mesh, pivot, axis in levers:
        pivot, axis = np.asarray(pivot, float), unit(np.asarray(axis, float))
        aft = unit(-Z + axis * axis[2])
        normal = unit(np.cross(axis, aft))
        # The hardware goes on the lower side of a wing and the outer side of a V strut.
        if (abs(normal[1]) > .5 and normal[1] > 0) or (abs(normal[1]) <= .5 and normal[0] * pivot[0] < 0):
            normal = -normal
        base = skin_hit(moving, pivot + aft * .020 + normal * .2, -normal)
        hatch = skin_hit(fixed, pivot - aft * .038 + normal * .2, -normal)
        if base is None or hatch is None:
            continue
        base_point, base_normal = base
        hatch_point, hatch_normal = hatch
        tip = base_point + base_normal * .0145 - aft * .003
        horn = Mesh() if mesh is None else mesh
        offset = np.zeros(3) if mesh is None else pivot
        across = axis * .0013
        outline = [base_point - aft * .006, base_point + aft * .010, tip + aft * .003, tip - aft * .003]
        for sign in (-1, 1):
            quad = np.array(outline) + sign * across - offset
            horn.add("Black anodised", Surface(quad, np.broadcast_to(sign * axis, (4, 3)), np.zeros((4, 2)),
                                               [[0, 1, 2], [0, 2, 3]]))
        ring = np.array(outline + [outline[0]])
        sides = np.stack([ring - across, ring + across]) - offset
        horn.add("Black anodised", grid(sides, np.zeros((2, len(ring), 2)),
                                        outward=sides - (np.mean(outline, axis=0) - offset)))
        drone.turned(horn, "Fastener", tip - offset - axis * .004, axis, [0, .008], [.0015, .0015], 8)
        if mesh is None:
            for material, parts in horn.by_material.items():
                body.add(material, parts)
        size = (.019, .013)
        along = unit(np.cross(hatch_normal, aft))
        fore = unit(np.cross(along, hatch_normal))
        corners = [hatch_point + hatch_normal * .0006 + along * a * size[0] + fore * b * size[1]
                   for a, b in ((-1, -1), (1, -1), (1, 1), (-1, 1))]
        body.add("Access panel", Surface(np.array(corners), np.broadcast_to(hatch_normal, (4, 3)),
                                         np.zeros((4, 2)), [[0, 1, 2], [0, 2, 3]]))
        for a, b in ((-1, -1), (1, -1), (1, 1), (-1, 1)):
            screw(body, hatch_point + hatch_normal * .0006 + along * a * (size[0] - .0035)
                  + fore * b * (size[1] - .003), hatch_normal, .0014, .0005)
        arm = hatch_point + hatch_normal * .0065 - fore * .004
        drone.rod(body, "Servo case", hatch_point + hatch_normal * .0006 - fore * .004, arm, .0021, sides=8)
        drone.rod(body, "Fastener", arm, tip, .0010, sides=8)
