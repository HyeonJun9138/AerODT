"""KP-2A propeller blades shaped from a hover rotor design instead of the acquired, drooping blade meshes.

The design is a classic blade-element sizing for the displayed rotor (five blades, the visual's own tip radius):
momentum-theory hover inflow sets the ideal twist (pitch = inflow angle + design angle of attack), blade loading
CT/sigma sets the chord, and cambered four-digit sections thin from the root cuff to the tip. A round shank starts
inside the spinner and becomes the airfoil just outside it; the quarter-chord line is straight and radial and the
tip is rounded. Each rotor's blades lead in its own sense of rotation and pitch so that they push air away from
the spinner (thrust along the rotor's +Y, as in the airframe's hover and cruise poses).

Only the blade primitive's geometry changes. Its node, material, rotation sense, azimuth of the five blades, tip
radius and mean blade plane stay those of the acquired rotor, so the amber tip paint, the spin blur disc and the
exposure streaks that build_kp2a_refined_visual.py derives from the blade keep working.
"""
from __future__ import annotations

import math

import numpy as np

from split_rotor_nodes import add_accessor, read_accessor

VERSION = "kp2a_propeller_blades_20261124"
BLADES = 5

# Sizing inputs. Mass and rotor count are the flight model's (front_tiltrotor_uam: 1,600 kg, four rotors).
MASS_KG = 1600.0
GRAVITY = 9.80665
ROTORS = 4
AIR_DENSITY = 1.225
HOVER_RPM = 1120.0          # 70 % of the flight model's 1,600 rpm ceiling; tip Mach about 0.51
INDUCED_POWER_FACTOR = 1.15  # kappa: non-uniform inflow and tip loss over ideal momentum theory
LIFT_SLOPE = 5.7            # per rad, finite-section value for a cambered section at this Reynolds number
ZERO_LIFT_DEG = -3.0        # 4 % camber

# Planform and sections, as fractions of the tip radius.
SHANK_START = .13           # inside the spinner (spinner radius at the blade plane is about .19 R)
SHANK_END = .20             # round shank, clear of the spinner's boot; the cuff starts here
AIRFOIL_FROM = .30          # full airfoil outboard of here
SHANK_DIAMETER = .052
CHORD = ((.21, .066), (.30, .095), (.40, .105), (.95, .066))  # c/R breakpoints, linear between
TIP_ROUND_FROM = .930       # elliptic tip rounding to the tip radius
THICKNESS = ((.30, .20), (.70, .12), (1.0, .08))              # t/c
CAMBER = ((.30, .045), (1.0, .02))                            # max camber, at 40 % chord
CUFF_PITCH_FROM = .27        # inboard of here the pitch is held: a straight cuff, not a wrung neck
PITCH_AXIS = .30            # fraction of chord from the leading edge


def _interp(table, x):
    xs, ys = zip(*table)
    return float(np.interp(x, xs, ys))


def design(tip_radius_m):
    """Hover sizing for the displayed rotor; returns the numbers the geometry uses and records."""
    radius = float(tip_radius_m)
    thrust = MASS_KG * GRAVITY / ROTORS
    area = math.pi * radius ** 2
    induced = math.sqrt(thrust / (2 * AIR_DENSITY * area))
    tip_speed = HOVER_RPM * 2 * math.pi / 60 * radius
    inflow = INDUCED_POWER_FACTOR * induced / tip_speed
    ct = thrust / (AIR_DENSITY * area * tip_speed ** 2)
    chord75 = chord_ratio(.75) * radius
    solidity = BLADES * chord75 / (math.pi * radius)
    blade_loading = ct / solidity
    design_cl = 6 * blade_loading
    alpha = math.degrees(design_cl / LIFT_SLOPE) + ZERO_LIFT_DEG
    return {
        "version": VERSION,
        "blades": BLADES,
        "tip_radius_m": round(radius, 4),
        "hover_thrust_per_rotor_n": round(thrust, 1),
        "disk_loading_n_m2": round(thrust / area, 1),
        "hover_rpm": HOVER_RPM,
        "tip_speed_mps": round(tip_speed, 1),
        "tip_mach": round(tip_speed / 340.3, 3),
        "induced_velocity_mps": round(induced, 2),
        "inflow_ratio": round(inflow, 4),
        "thrust_coefficient": round(ct, 5),
        "solidity_075": round(solidity, 4),
        "blade_loading_ct_sigma": round(blade_loading, 4),
        "design_cl": round(design_cl, 3),
        "design_alpha_deg": round(alpha, 2),
        "pitch_deg": {f"{x:.2f}R": round(pitch_deg(x, inflow, alpha), 2) for x in (.25, .5, .75, 1.0)},
        "chord_m": {f"{x:.2f}R": round(chord_ratio(x) * radius, 4) for x in (.25, .4, .75, .95)},
        "thickness_ratio": {f"{x:.2f}R": round(_interp(THICKNESS, x), 3) for x in (.3, .7, 1.0)},
        "note": ("Blade-element hover sizing: momentum inflow (kappa 1.15) gives the ideal twist, pitch = "
                 "atan(lambda/x) + design alpha; chord from blade loading CT/sigma; NACA four-digit sections "
                 "4.5 % camber, 20 % thick at the cuff to 2 % camber, 8 % thick at the tip; straight radial "
                 "quarter-chord line, round shank inside the spinner, elliptic tip. Collective shown at hover."),
    }


def chord_ratio(x):
    c = _interp(CHORD, min(x, .95))
    if x > TIP_ROUND_FROM:
        t = (x - TIP_ROUND_FROM) / (1 - TIP_ROUND_FROM)
        c *= max(math.sqrt(max(1 - t ** 2.4, 0)), .10)  # rounded tip, closed by a cap
    return c


def pitch_deg(x, inflow, alpha_deg):
    return math.degrees(math.atan2(inflow, max(x, .05))) + alpha_deg


def naca_section(camber, thickness, count):
    """Closed NACA four-digit section, LE at 0 and TE at 1: upper surface TE->LE, then lower LE->TE."""
    beta = np.linspace(0, math.pi, count)
    xc = (1 - np.cos(beta)) / 2
    yt = 5 * thickness * (.2969 * np.sqrt(xc) - .126 * xc - .3516 * xc ** 2 + .2843 * xc ** 3 - .1036 * xc ** 4)
    p = .4
    yc = np.where(xc < p, camber / p ** 2 * (2 * p * xc - xc ** 2), camber / (1 - p) ** 2 * ((1 - 2 * p) + 2 * p * xc - xc ** 2))
    dyc = np.where(xc < p, 2 * camber / p ** 2 * (p - xc), 2 * camber / (1 - p) ** 2 * (p - xc))
    theta = np.arctan(dyc)
    upper = np.column_stack((xc - yt * np.sin(theta), yc + yt * np.cos(theta)))
    lower = np.column_stack((xc + yt * np.sin(theta), yc - yt * np.cos(theta)))
    return np.vstack((upper[::-1], lower[1:]))  # TE upper ... LE ... TE lower


def shank_section(diameter_over_chord, count):
    """A circle with the same point layout as naca_section (top half TE->LE, bottom half LE->TE)."""
    half = (count * 2 - 1)
    angle = np.linspace(0, 2 * math.pi, half)
    # TE at angle 0 (chord 1), LE at pi (chord 0); centred on the pitch axis like the airfoil.
    radius = diameter_over_chord / 2
    return np.column_stack((PITCH_AXIS + radius * np.cos(angle), radius * np.sin(angle)))


def blade_grid(tip_radius, axis_y, inflow, alpha, turn, azimuth, stations=34, chord_points=21):
    """Positions (stations x section points x 3) of one blade in the rotor's local frame."""
    span = np.concatenate((np.linspace(SHANK_START, AIRFOIL_FROM, 8)[:-1],
                           AIRFOIL_FROM + (1 - AIRFOIL_FROM) * np.sin(np.linspace(0, math.pi / 2, stations - 7)) ** .9))
    span[-1] = 1.0
    radial = np.array([math.cos(azimuth), 0., math.sin(azimuth)])
    up = np.array([0., 1., 0.])
    motion = turn * np.cross(up, radial)  # direction the blade moves: its leading edge side
    rows = []
    for x in span:
        chord = chord_ratio(x) * tip_radius if x >= SHANK_END else CHORD[0][1] * tip_radius
        theta = math.radians(pitch_deg(max(x, CUFF_PITCH_FROM), inflow, alpha))   # the cuff does not twist on
        foil = naca_section(_interp(CAMBER, x), _interp(THICKNESS, x), chord_points)
        if x < AIRFOIL_FROM:
            shank = shank_section(SHANK_DIAMETER * tip_radius / chord, chord_points)
            w = 0. if x <= SHANK_END else (x - SHANK_END) / (AIRFOIL_FROM - SHANK_END)
            w = w * w * (3 - 2 * w)
            foil = (1 - w) * shank + w * foil
        chordwise = math.cos(theta) * motion + math.sin(theta) * up      # trailing edge -> leading edge
        normal = -math.sin(theta) * motion + math.cos(theta) * up        # suction side
        centre = radial * x * tip_radius + up * axis_y
        rows.append(centre + np.outer((PITCH_AXIS - foil[:, 0]) * chord, chordwise) + np.outer(foil[:, 1] * chord, normal))
    return np.asarray(rows), span


def grid_mesh(grid, span, uv_density, tip_radius):
    """Indexed triangles, smooth normals and a carbon UV map for one blade grid with root and tip caps."""
    rows, cols = grid.shape[:2]
    positions = grid.reshape(-1, 3)
    index = np.arange(rows * cols).reshape(rows, cols)
    faces = []
    for i in range(rows - 1):
        for j in range(cols - 1):
            a, b, c, d = index[i, j], index[i + 1, j], index[i + 1, j + 1], index[i, j + 1]
            faces += [(a, b, c), (a, c, d)]
    # caps: fan to each end section's centre
    extra = []
    for row in (0, rows - 1):
        k = len(positions) + len(extra)
        extra.append(grid[row].mean(axis=0))
        for j in range(cols - 1):
            faces.append((k, index[row, j], index[row, j + 1]))
    positions = np.vstack((positions, extra))
    faces = np.asarray(faces)
    # Orient every face outward: side faces away from their sections' centre, caps along the span.
    centres = grid.mean(axis=1)
    radial = centres[-1] - centres[0]
    radial /= np.linalg.norm(radial)
    tri = positions[faces]
    face_normals = np.cross(tri[:, 1] - tri[:, 0], tri[:, 2] - tri[:, 0])
    rows_of = np.minimum(faces, rows * cols - 1) // cols
    inside = centres[rows_of].mean(axis=1)
    reference = tri.mean(axis=1) - inside
    cap = (faces >= rows * cols).any(axis=1)
    root_cap = cap & (faces.max(axis=1) == rows * cols)
    reference[cap] = np.where(root_cap[cap, None], -radial, radial)
    flip = np.einsum("ij,ij->i", face_normals, reference) < 0
    faces[flip] = faces[flip][:, ::-1]
    face_normals[flip] *= -1
    normals = np.zeros_like(positions)
    for k in range(3):
        np.add.at(normals, faces[:, k], face_normals)
    normals /= np.maximum(np.linalg.norm(normals, axis=1, keepdims=True), 1e-12)
    # UV: span by radius, chord by arc length around the section, at the acquired blades' texel density
    arc = np.zeros((rows, cols))
    arc[:, 1:] = np.cumsum(np.linalg.norm(np.diff(grid, axis=1), axis=2), axis=1)
    uv = np.column_stack(((span[:, None] * tip_radius * np.ones(cols)).reshape(-1), arc.reshape(-1))) * uv_density
    uv = np.vstack((uv, [[span[0] * tip_radius * uv_density, 0], [span[-1] * tip_radius * uv_density, 0]]))
    return positions, normals, uv, faces


def shape_rotor_blades(doc, binary, node_index, turn):
    """Replace one rotor's blade primitive geometry; returns the record of what was built."""
    mesh = doc["meshes"][doc["nodes"][node_index]["mesh"]]
    blade = next(p for p in mesh["primitives"] if doc["materials"][p["material"]]["name"] == "MI_Plastic_Clean")
    old = np.asarray(read_accessor(doc, binary, blade["attributes"]["POSITION"]), float)
    old_uv = np.asarray(read_accessor(doc, binary, blade["attributes"]["TEXCOORD_0"]), float)
    old_idx = np.asarray(read_accessor(doc, binary, blade["indices"]), int).reshape(-1, 3)
    radii = np.hypot(old[:, 0], old[:, 2])
    tip = float(radii.max())
    axis_y = float(np.median(old[radii > .65 * tip, 1]))
    outer = (radii > .5 * tip) & (radii < .9 * tip)
    phase = float(np.angle(np.mean(np.exp(5j * np.arctan2(old[outer, 2], old[outer, 0]))))) / 5
    edges = np.r_[old_idx[:, [0, 1]], old_idx[:, [1, 2]], old_idx[:, [2, 0]]]
    lengths = np.linalg.norm(old[edges[:, 0]] - old[edges[:, 1]], axis=1)
    keep = lengths > 1e-6
    density = float(np.median(np.linalg.norm(old_uv[edges[keep, 0]] - old_uv[edges[keep, 1]], axis=1) / lengths[keep]))
    return tip, axis_y, phase, density, blade


def shape_blades(doc, binary, display_scale, turns):
    """Shape every KP-2A rotor's blades. `turns` maps a node name suffix (e.g. "PropellerA_CW_L") to +1/-1."""
    records = {}
    sizing = None
    for index, node in enumerate(doc["nodes"]):
        name = node.get("name", "")
        suffix = next((s for s in turns if name.endswith(s)), None)
        if suffix is None or "mesh" not in node:
            continue
        tip, axis_y, phase, density, blade = shape_rotor_blades(doc, binary, index, turns[suffix])
        scale = _world_scale(doc, index)
        tip_m = tip * scale * display_scale
        sizing = sizing or design(tip_m)
        inflow, alpha = sizing["inflow_ratio"], sizing["design_alpha_deg"]
        parts, offset = [], 0
        all_pos, all_nrm, all_uv, all_idx = [], [], [], []
        for k in range(BLADES):
            grid, span = blade_grid(tip, axis_y, inflow, alpha, turns[suffix], phase + 2 * math.pi * k / BLADES)
            pos, nrm, uv, faces = grid_mesh(grid, span, density, tip)
            all_pos.append(pos); all_nrm.append(nrm); all_uv.append(uv); all_idx.append(faces + offset)
            offset += len(pos)
        pos, nrm, uv, idx = (np.vstack(a) for a in (all_pos, all_nrm, all_uv, all_idx))
        blade["attributes"] = {
            "POSITION": add_accessor(doc, binary, pos.tolist(), kind="VEC3", component=5126, target=34962),
            "NORMAL": add_accessor(doc, binary, nrm.tolist(), kind="VEC3", component=5126, target=34962),
            "TEXCOORD_0": add_accessor(doc, binary, uv.tolist(), kind="VEC2", component=5126, target=34962),
        }
        blade["indices"] = add_accessor(doc, binary, [(int(i),) for i in idx.reshape(-1)], kind="SCALAR",
                                        component=5125, target=34963)
        records[suffix] = {"turn": turns[suffix], "tip_radius_local": round(tip, 4), "blade_plane_y_local": round(axis_y, 4),
                           "azimuth_deg": round(math.degrees(phase), 2), "vertices": int(len(pos)),
                           "triangles": int(len(idx))}
    if len(records) != len(turns):
        raise ValueError(f"KP-2A rotors not all found: {sorted(set(turns) - set(records))}")
    return dict(sizing, rotors=records)


def _world_scale(doc, index):
    """Uniform scale of a node's world matrix (the acquired rotors carry 0.722)."""
    parents = {child: i for i, n in enumerate(doc["nodes"]) for child in n.get("children", [])}
    scale = 1.0
    while index is not None:
        node = doc["nodes"][index]
        if "matrix" in node:
            m = np.asarray(node["matrix"], float).reshape(4, 4).T
            scale *= float(np.cbrt(abs(np.linalg.det(m[:3, :3]))))
        elif "scale" in node:
            scale *= float(np.cbrt(abs(np.prod(node["scale"]))))
        index = parents.get(index)
    return scale
