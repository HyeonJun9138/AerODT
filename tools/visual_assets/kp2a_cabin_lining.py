"""Line the KP-2A cabin where the source airframe was left bare (2026-11-22).

The operator's fuselage is an outer paint skin over an inner skin of black rough plastic, with nothing fitted
inside it; the cabin (seats, floor, liner, ceiling panel) was fitted to the glazing later. Seen from a seat that
left three bare places:
  * the roof and upper walls above the window line, the inside of both doors and of the fixed sills, which are the
    black inner skin: the cabin read as unlit however much light it was given;
  * the cabin's aft end, which is open above the aft wall, so the pilot looked through it at the wing's root
    (a white heart-shaped patch) and into the empty tail.
This recolours the cabin-facing triangles of the inner skin with a headliner material that matches the cabin
liner, and closes the aft end with a bulkhead behind the last seats. Nothing is moved: the exterior, glazing, doors
and flight systems are as they were, and the tail end of the fuselage keeps its original black panel.
"""
from __future__ import annotations

import copy

import numpy as np

from kp2a_detail_geometry import MeshBatch
from split_rotor_nodes import add_accessor, read_accessor

BARE = "MI_Plastic_Rough"
HEADLINER = "KP2A_cabin_headliner"
# The same cream as the cabin's own liner (detailed_cabin_20260923_liner), slightly rougher: a fabric headliner.
HEADLINER_COLOUR = (.59, .58, .54, 1)
AFT_LIMIT = -0.60           # inner skin aft of this (the tail) is not part of the cabin and is left as drawn
LOWEST = 0.0                # inner skin below this height is left as drawn (the dark floor-level panels)
BULKHEAD_X = AFT_LIMIT      # the closing bulkhead, behind the last seats (their backs end at x = -0.47)
BULKHEAD_INSET = 0.012      # clear of the inner skin so the two never fight
CROSS_SECTION_STEP_DEG = 3
BULKHEAD_CELL, BULKHEAD_COLUMNS = 0.03, 30


def _body_index(doc):
    return next(i for i, node in enumerate(doc["nodes"])
                if "KP2A_Parts_KP2A_Body" in node.get("name", "") and "BodyWindow" not in node.get("name", "")
                and "mesh" in node)


def _targets(doc):
    """The nodes whose inner faces are the bare plastic: the body and, once they exist, the doors and sills."""
    names = ("KP2A_door_panel_left", "KP2A_door_panel_right", "KP2A_fixed_sill_left", "KP2A_fixed_sill_right")
    found = [_body_index(doc)]
    for name in names:
        found.extend(i for i, node in enumerate(doc["nodes"]) if node.get("name") == name and "mesh" in node)
    return found


def _headliner(doc):
    existing = next((i for i, m in enumerate(doc["materials"]) if m.get("name") == HEADLINER), None)
    if existing is not None:
        return existing
    doc["materials"].append({"name": HEADLINER, "doubleSided": True,
                             "pbrMetallicRoughness": {"baseColorFactor": list(HEADLINER_COLOUR),
                                                      "roughnessFactor": .86, "metallicFactor": 0}})
    return len(doc["materials"]) - 1


def _world(doc, index):
    """Scene matrix of a node (the nodes this touches hang directly from the scene or one parent deep)."""
    parents = {c: i for i, n in enumerate(doc["nodes"]) for c in n.get("children", [])}

    def local(node):
        from build_ground_doors import matrix
        return matrix(node)
    chain, at = [], index
    while at is not None:
        chain.append(at)
        at = parents.get(at)
    m = np.eye(4)
    for at in reversed(chain):
        m = m @ local(doc["nodes"][at])
    return m


def recolour_inner_skin(doc, binary, material):
    """Move the cabin-facing triangles of every bare-plastic primitive onto the headliner. Returns the counts."""
    counts = {"triangles": 0, "primitives": 0, "nodes": 0}
    for index in _targets(doc):
        node = doc["nodes"][index]
        world = _world(doc, index)
        mesh = copy.deepcopy(doc["meshes"][node["mesh"]])
        primitives, changed = [], False
        for primitive in mesh["primitives"]:
            if doc["materials"][primitive.get("material", 0)].get("name") != BARE or "indices" not in primitive:
                primitives.append(primitive)
                continue
            points = np.asarray(read_accessor(doc, binary, primitive["attributes"]["POSITION"]), float)
            points = (np.c_[points, np.ones(len(points))] @ world.T)[:, :3]
            triangles = np.asarray(read_accessor(doc, binary, primitive["indices"]), int).reshape(-1, 3)
            corners = points[triangles]
            # The skin is a coarse mesh: a triangle that starts forward of the limit and runs back into the tail
            # is seen from the cabin, so it is lined whole.
            lined = (corners[:, :, 0].max(axis=1) > AFT_LIMIT) & (corners.mean(axis=1)[:, 1] >= LOWEST)
            if not lined.any():
                primitives.append(primitive)
                continue
            for keep, material_index in ((~lined, primitive["material"]), (lined, material)):
                if not keep.any():
                    continue
                part = copy.deepcopy(primitive)
                part["indices"] = add_accessor(doc, binary, [(int(i),) for i in triangles[keep].ravel()],
                                               kind="SCALAR", component=5125, target=34963)
                part["material"] = material_index
                primitives.append(part)
            counts["triangles"] += int(lined.sum())
            counts["primitives"] += 1
            changed = True
        if changed:
            mesh["primitives"] = primitives
            doc["meshes"].append(mesh)
            node["mesh"] = len(doc["meshes"]) - 1
            counts["nodes"] += 1
    return counts


def _first_hit(triangles, origin, direction):
    """Distance along `direction` from `origin` to the nearest of `triangles` (n, 3, 3), or inf."""
    e1, e2 = triangles[:, 1] - triangles[:, 0], triangles[:, 2] - triangles[:, 0]
    h = np.cross(direction, e2)
    det = np.einsum("ij,ij->i", e1, h)
    ok = np.abs(det) > 1e-12
    inv = np.where(ok, 1.0 / np.where(ok, det, 1.0), 0.0)
    s = origin - triangles[:, 0]
    u = inv * np.einsum("ij,ij->i", s, h)
    q = np.cross(s, e1)
    v = inv * (q @ direction)
    t = inv * np.einsum("ij,ij->i", e2, q)
    hit = ok & (u >= 0) & (v >= 0) & (u + v <= 1) & (t > 1e-6)
    return float(t[hit].min()) if hit.any() else float("inf")


def close_aft_end(doc, binary, material):
    """A bulkhead across the cabin behind the last seats, as wide and high as the inner skin there."""
    body = _body_index(doc)
    world = _world(doc, body)
    triangles = []
    for primitive in doc["meshes"][doc["nodes"][body]["mesh"]]["primitives"]:
        if "indices" not in primitive:
            continue
        points = np.asarray(read_accessor(doc, binary, primitive["attributes"]["POSITION"]), float)
        points = (np.c_[points, np.ones(len(points))] @ world.T)[:, :3]
        triangles.extend(points[np.asarray(read_accessor(doc, binary, primitive["indices"]), int).reshape(-1, 3)])
    triangles = np.asarray(triangles)
    across = triangles[(triangles[:, :, 0].min(axis=1) <= BULKHEAD_X) & (triangles[:, :, 0].max(axis=1) >= BULKHEAD_X)]
    centre = np.array([BULKHEAD_X, 1.1, 0.0])
    rim = []
    for degrees in range(0, 360, CROSS_SECTION_STEP_DEG):
        a = np.radians(degrees)
        direction = np.array([0.0, np.cos(a), np.sin(a)])
        reach = _first_hit(across, centre, direction)
        if np.isfinite(reach):
            rim.append(centre + direction * (reach - BULKHEAD_INSET))
    if len(rim) < 60:
        raise ValueError("the cabin's cross-section at the aft end could not be measured")
    batch = MeshBatch()
    forward = np.array([1.0, 0.0, 0.0])
    normals = (forward, forward, forward)
    # Even rows of faces rather than a fan from the middle: the cabin finish bakes light on the vertices, and a
    # fan's long thin faces smear it into spokes.
    rim = np.asarray(rim)
    sides = []
    for sign in (-1, 1):
        half = rim[rim[:, 2] * sign > 0]
        order = np.argsort(half[:, 1])
        sides.append((half[order, 1], half[order, 2]))
    low = max(sides[0][0][0], sides[1][0][0])
    high = min(sides[0][0][-1], sides[1][0][-1])
    heights = np.linspace(low, high, max(2, int(round((high - low) / BULKHEAD_CELL)) + 1))
    rows = []
    for y in heights:
        left, right = (float(np.interp(y, ys, zs)) for ys, zs in sides)
        rows.append([np.array([BULKHEAD_X, y, z]) for z in np.linspace(left, right, BULKHEAD_COLUMNS + 1)])
    triangles = 0
    for lower, upper in zip(rows, rows[1:]):
        for k in range(BULKHEAD_COLUMNS):
            batch.tri(lower[k], upper[k], upper[k + 1], normals)          # wound to face forward, into the cabin
            batch.tri(lower[k], upper[k + 1], lower[k + 1], normals)
            triangles += 2
    batch.write(doc, binary, "KP2A_cabin_aft_bulkhead", material)
    return {"x": BULKHEAD_X, "rim_points": len(rim), "triangles": triangles}


def line_cabin(doc, binary):
    """Line the bare inner skin and close the aft end. Returns what was done, for the asset record."""
    material = _headliner(doc)
    skin = recolour_inner_skin(doc, binary, material)
    bulkhead = close_aft_end(doc, binary, material)
    return {"version": "kp2a_cabin_lining_20261122", "material": HEADLINER, "inner_skin": skin, "aft_bulkhead": bulkhead}
