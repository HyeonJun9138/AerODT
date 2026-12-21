"""KP-2A front tilt nacelle cowl and boom-tip cradle, shaped for the 0-90 degree tilt.

Replaces the acquired boxy tilt housing (TiltRotor, TiltRotorCover and the Boom3 cone) with one cowl, and closes the
boom's flat end with a cradle. Everything is laid out in the joint's own frame: origin on the tilt axis, u forward
along the thrust line in the authored cruise pose, v up, w lateral (out of the boom), the same frame as
kp2a_tilt_joint.place(). The nacelle turns +90 degrees about the axis from cruise (u forward) to hover (u up).

Clearance rules (checked by sweeping the tilt in project_support/tests/visual_assets/test_kp2a_tilt_nacelle.py):
- Aft of the axis (u <= 0) the cowl is a drum about the tilt axis: every point lies within DRUM of the axis, so the
  aft end turns inside itself. The boom tip's concave face is a cylinder of radius CRADLE about the same axis.
- Forward of the axis, any cowl point above the 45 degree line (v >= u) also stays within DRUM, because tilting to
  hover carries those points over the top toward the boom; points below the line only swing forward and up.
- Near the axis the cowl is narrower than the fork's inner faces (kp2a_tilt_joint.CHEEK[0]); it widens to the
  spinner only where it is farther from the axis than the fork bosses.
"""
from __future__ import annotations

import math

import numpy as np

VERSION = "kp2a_tilt_nacelle_20261124"
DRUM = .105              # aft drum radius about the tilt axis (the hinge knuckle)
DRUM_EXP = 2.6           # superellipse exponent of the drum's lateral section (rounded edges)
CRADLE = .1155           # boom tip's concave face radius (gap 10.5 mm, about 19 mm displayed)
NARROW = .121            # cowl half width near the axis (fork inner faces at .132)
WIDE_FROM = .085         # forward of here the cowl may widen
SPINNER_U = .2125        # spinner base, just under its lip
SPINNER_R = .1665
THRUST_V = -.0571        # thrust line below the axis (hub 1.6269, axis 1.684 in file units)
BOOM_R = .1275           # boom outer radius at its end (measured .127), centred on the thrust line
BOOM_END = -.139         # the acquired boom's flat end
TIP_START = -.200        # where the boom tip starts to take its own shape (overlaps the boom tube)
TIP_TOP = .054           # boom tip's top at the concave face (the boom's own top is THRUST_V + BOOM_R = .070)
TIP_BOTTOM = -.1105      # its bottom at the face, swept up from the boom's -.185 so no chin stands under the drum
TOP_DIP = .0985           # cowl top where tilting to hover carries it back over the boom tip


def _smooth(t):
    t = np.clip(t, 0., 1.)
    return t * t * (3 - 2 * t)


def cowl_profile(stations=84):
    """Stations u and, per station, top/bottom heights, centre height, half width and section exponent."""
    t = np.linspace(0, 1, stations)
    u = -DRUM + (SPINNER_U + DRUM) * (1 - np.cos(np.pi * t)) / 2         # dense at both ends
    u[0] += 1e-4
    circle = np.sqrt(np.maximum(DRUM ** 2 - u ** 2, 0))
    final_top = THRUST_V + SPINNER_R
    # Forward of the axis the top eases from the drum down to TOP_DIP and back up to the cowl's crown: the points
    # between u = .05 and .09 swing back over the boom tip in hover and must stay inside the cradle's face there.
    ease = TOP_DIP + (DRUM - TOP_DIP) * (1 - _smooth(u / .06)) + (final_top - TOP_DIP) * _smooth((u - .07) / .07)
    top = np.where(u <= 0, circle, ease)
    bottom = np.where(u <= 0, -circle, -DRUM + (THRUST_V - SPINNER_R + DRUM) * _smooth((u - .015) / .17))
    centre = THRUST_V * _smooth((u - .03) / .14)
    half = NARROW + (SPINNER_R - NARROW) * _smooth((u - WIDE_FROM) / (.175 - WIDE_FROM))
    exponent = DRUM_EXP - (DRUM_EXP - 2.) * _smooth((u - .03) / .13)
    return u, top, bottom, centre, half, exponent


def cowl_grid(points=88):
    """Cowl surface (stations x points x 3) in joint coordinates (u, v, w), w signed (+ out of the boom)."""
    u, top, bottom, centre, half, n = cowl_profile()
    ang = np.linspace(0, 2 * np.pi, points, endpoint=False)
    c, s = np.cos(ang), np.sin(ang)
    rows = []
    for k in range(len(u)):
        e = 2. / n[k]
        w = half[k] * np.sign(c) * np.abs(c) ** e
        reach = np.where(s >= 0, top[k] - centre[k], centre[k] - bottom[k])
        v = centre[k] + np.sign(s) * reach * np.abs(s) ** e
        rows.append(np.column_stack((np.full(points, u[k]), v, w)))
    rows.insert(0, np.repeat(rows[0].mean(axis=0, keepdims=True), points, axis=0))   # close the drum's aft edge
    return np.asarray(rows)


def face_u(v):
    """The boom tip's concave face: a cylinder of radius CRADLE about the tilt axis."""
    return -np.sqrt(np.maximum(CRADLE ** 2 - np.asarray(v) ** 2, 0))


def tip_section(progress):
    """Boom tip section at a progress 0 (boom) .. 1 (face): centre height, upper and lower reach, half width."""
    s = _smooth(progress)
    top = (THRUST_V + BOOM_R) * (1 - s) + TIP_TOP * s
    bottom = (THRUST_V - BOOM_R) * (1 - s) + TIP_BOTTOM * s
    return THRUST_V, top - THRUST_V, THRUST_V - bottom, BOOM_R


def cradle_grid(rings=10, points=88, steps=12):
    """Boom tip from TIP_START to its concave face, and that face. Joint coordinates."""
    ang = np.linspace(0, 2 * np.pi, points, endpoint=False)
    c, s = np.cos(ang), np.sin(ang)

    def section(progress, scale=1.0):
        centre, up, down, half = tip_section(progress)
        return centre + np.where(s >= 0, up, down) * s * scale, half * c * scale

    v_end, _ = section(1.0)
    end = face_u(v_end)
    rows = []
    for f in np.linspace(0, 1, steps):
        v, w = section(f)
        rows.append(np.column_stack((TIP_START + (end - TIP_START) * f, v, w)))
    for k in np.linspace(1, 0, rings + 1)[1:]:                         # the face, ring by ring to its centre
        v, w = section(1.0, k)
        rows.append(np.column_stack((face_u(v), v, w)))
    return np.asarray(rows)


def tip_contains(points):
    """Whether joint-frame points lie inside the boom (to its end) or the boom tip (to its face)."""
    q = np.asarray(points, float)
    u, v, w = q[:, 0], q[:, 1], q[:, 2]
    boom = (u <= TIP_START) & ((v - THRUST_V) ** 2 + w ** 2 <= BOOM_R ** 2)
    progress = np.clip((u - TIP_START) / (face_u(v) - TIP_START + 1e-9), 0, 1)
    centre, up, down, half = tip_section(progress)
    reach = np.where(v >= centre, up, down)
    inside = ((v - centre) / reach) ** 2 + (w / half) ** 2 <= 1
    tip = (u > TIP_START) & (u <= face_u(v)) & inside
    return boom | tip


def grid_triangles(grid, closed_columns=True):
    """Indexed triangles and smooth normals for a (rows, cols, 3) grid wrapped around its columns."""
    rows, cols = grid.shape[:2]
    positions = grid.reshape(-1, 3)
    index = np.arange(rows * cols).reshape(rows, cols)
    faces = []
    for i in range(rows - 1):
        for j in range(cols if closed_columns else cols - 1):
            j2 = (j + 1) % cols
            a, b, c, d = index[i, j], index[i, j2], index[i + 1, j2], index[i + 1, j]
            faces += [(a, b, c), (a, c, d)]
    faces = np.asarray(faces)
    tri = positions[faces]
    face_n = np.cross(tri[:, 1] - tri[:, 0], tri[:, 2] - tri[:, 0])
    normals = np.zeros_like(positions)
    for k in range(3):
        np.add.at(normals, faces[:, k], face_n)
    length = np.linalg.norm(normals, axis=1, keepdims=True)
    normals = np.where(length > 1e-12, normals / np.maximum(length, 1e-12), 0)
    return positions, normals, faces


def orient_outward(positions, normals, faces, inside):
    """Flip faces and normals so they point away from `inside(points) -> reference points`."""
    tri = positions[faces]
    face_n = np.cross(tri[:, 1] - tri[:, 0], tri[:, 2] - tri[:, 0])
    out = tri.mean(axis=1) - inside(tri.mean(axis=1))
    if np.sum(np.einsum("ij,ij->i", face_n, out) < 0) > len(faces) / 2:
        faces = faces[:, ::-1]
        normals = -normals
    return positions, normals, faces


def cowl_mesh():
    """Closed cowl: aft end (u = -DRUM) is a vanishing section; the front stays open under the spinner."""
    grid = cowl_grid()
    p, n, f = grid_triangles(grid)
    axis_point = lambda q: np.column_stack((q[:, 0], np.interp(q[:, 0], *cowl_profile()[0:4:3]), np.zeros(len(q))))  # noqa: E731
    return orient_outward(p, n, f, axis_point)


def cradle_mesh():
    grid = cradle_grid()
    p, n, f = grid_triangles(grid)
    inside = lambda q: np.column_stack((q[:, 0] - .05, np.full(len(q), THRUST_V - .02), np.zeros(len(q))))  # noqa: E731
    return orient_outward(p, n, f, inside)


def nacelle_record(scale):
    return {"version": VERSION, "drum_radius_m": round(DRUM * scale, 4), "cradle_radius_m": round(CRADLE * scale, 4),
            "drum_gap_m": round((CRADLE - DRUM) * scale, 4), "narrow_half_width_m": round(NARROW * scale, 4),
            "note": ("Front tilt nacelle cowl and boom-tip cradle (kp2a_tilt_nacelle.py): the cowl's aft end is a drum "
                     "about the tilt axis and its upper surface stays within the drum radius where tilting carries it "
                     "toward the boom, so it turns 0-90 degrees inside the boom tip's concave face.")}


def _write(doc, binary, name, material, positions, normals, faces, parent, to_local):
    """Append one indexed primitive with POSITION/NORMAL/TEXCOORD_0 (the airframe paint's attribute set)."""
    from split_rotor_nodes import add_accessor
    p = (np.c_[positions, np.ones(len(positions))] @ to_local.T)[:, :3]
    n = normals @ np.linalg.inv(to_local[:3, :3])
    n /= np.maximum(np.linalg.norm(n, axis=1, keepdims=True), 1e-12)
    uv = np.column_stack((positions[:, 0] * 2.0, np.arctan2(positions[:, 1], positions[:, 2]) * .3))
    primitive = {"attributes": {
        "POSITION": add_accessor(doc, binary, p.tolist(), kind="VEC3", component=5126, target=34962),
        "NORMAL": add_accessor(doc, binary, n.tolist(), kind="VEC3", component=5126, target=34962),
        "TEXCOORD_0": add_accessor(doc, binary, uv.tolist(), kind="VEC2", component=5126, target=34962)},
        "indices": add_accessor(doc, binary, [(int(i),) for i in faces.reshape(-1)], kind="SCALAR",
                                component=5125, target=34963),
        "material": material, "mode": 4}
    doc["meshes"].append({"name": name, "primitives": [primitive]})
    doc["nodes"].append({"name": name, "mesh": len(doc["meshes"]) - 1})
    doc["nodes"][parent].setdefault("children", []).append(len(doc["nodes"]) - 1)


SUPERSEDED = ("_KP2A_TiltRotor_{side}", "_KP2A_Parts_KP2A_TiltRotorCover_{side}", "_KP2A_PublicParts_Boom3_{side}")


def fit_nacelle(doc, binary, side, pivot, hinge, hinge_inv, frame, frame_inv, scale):
    """Replace one side's boxy tilt housing by the cowl (on the hinge) and close the boom tip (on the airframe)."""
    out = -1.0 if side == "L" else 1.0
    materials = {m.get("name"): i for i, m in enumerate(doc["materials"])}
    for pattern in SUPERSEDED:
        suffix = pattern.format(side=side)
        found = [n for n in doc["nodes"] if n.get("name", "").endswith(suffix) and "mesh" in n]
        if len(found) != 1:
            raise ValueError(f"KP-2A tilt housing part changed: {suffix}")
        del found[0]["mesh"]           # the node stays (rig and observation bindings name it); its box goes

    def world(points):
        q = np.asarray(points, float)
        return np.column_stack((pivot[0] + q[:, 0], pivot[1] + q[:, 1], pivot[2] + out * q[:, 2]))

    def world_n(normals):
        return np.column_stack((normals[:, 0], normals[:, 1], out * normals[:, 2]))

    p, n, f = cowl_mesh()
    if out < 0:
        f = f[:, ::-1]                 # mirroring w flips the winding
    _write(doc, binary, f"KP2A_{side}_tilt_cowl", materials["MI_CarPaint_Silver"], world(p), world_n(n), f,
           hinge, hinge_inv)
    p, n, f = cradle_mesh()
    if out < 0:
        f = f[:, ::-1]
    _write(doc, binary, f"KP2A_{side}_boom_tip_cradle", materials["MI_CarPaint_White"], world(p), world_n(n), f,
           frame, frame_inv)
    return nacelle_record(scale)


def _inside_convex(points_uv, outline):
    """Points inside a convex counter-clockwise outline."""
    a, b = outline, np.roll(outline, -1, axis=0)
    edge = b - a
    rel = points_uv[:, None, :] - a[None, :, :]
    cross = edge[None, :, 0] * rel[:, :, 1] - edge[None, :, 1] * rel[:, :, 0]
    return (cross >= 0).all(axis=1)


def tilt_sweep(step_deg=1.0):
    """Rotate the cowl through the tilt (0 = cruise as authored .. 90 = hover) and measure it against the static
    boom tip and both fork lugs. Returns per angle: points inside a static part and the least clearance (file units)."""
    from kp2a_tilt_joint import lug_inner_w, lug_outer_w, lug_outline, LUG_EDGE
    cowl = cowl_grid().reshape(-1, 3)
    static = [cradle_grid().reshape(-1, 3)]
    outline = lug_outline()
    lug_pts = []
    for sign in (1., -1.):                                     # sampled lug surfaces for the clearance distance
        for f in np.linspace(0, 1, 6):
            uv = outline.mean(axis=0) + (outline - outline.mean(axis=0)) * f
            for w in (lug_inner_w(uv[:, 0], uv[:, 1]), lug_outer_w(uv[:, 0], uv[:, 1])):
                lug_pts.append(np.column_stack((uv, sign * w)))
    static.append(np.concatenate(lug_pts))
    static = np.concatenate(static)
    rows = []
    for deg in np.arange(0, 90 + 1e-9, step_deg):
        a = math.radians(deg)
        u = cowl[:, 0] * math.cos(a) - cowl[:, 1] * math.sin(a)
        v = cowl[:, 0] * math.sin(a) + cowl[:, 1] * math.cos(a)
        moved = np.column_stack((u, v, cowl[:, 2]))
        in_tip = int(tip_contains(moved).sum())
        lateral = np.abs(moved[:, 2])
        in_band = (lateral >= lug_inner_w(u, v) - 1e-6) & (lateral <= lug_outer_w(u, v) + 1e-6)
        in_lug = int((in_band & _inside_convex(moved[:, :2], outline)).sum())
        near = moved[np.linalg.norm(moved[:, :2], axis=1) < .35]
        gap = min(float(np.min(np.linalg.norm(chunk[:, None, :] - static[None, :, :], axis=2)))
                  for chunk in np.array_split(near, max(1, len(near) // 400)))
        rows.append({"tilt_from_cruise_deg": float(deg), "inside_boom_tip": in_tip, "inside_lugs": in_lug,
                     "clearance": round(gap, 5)})
    return rows
