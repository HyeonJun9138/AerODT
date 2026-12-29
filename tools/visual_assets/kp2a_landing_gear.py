"""KP-2A landing gear (2026-11-25): an articulated oleo-pneumatic tricycle gear in place of the one-piece mesh.

The source rig (model.glb, skin 3) is a fixed gear with sprung legs: each leg's lower bone slides along its strut
(GearMain1 under GearMain2, GearNese1 under GearNese2) and the nose gear carries a three-bone torque link
(GearNese2P1-P3). The KP-2A report draws gear compression from the flight model's spring-damper contacts and says
nothing of retraction. So the gear stays fixed, and this module makes the suspension real:

- main legs: a streamlined painted stub arm from the fuselage, an oleo cylinder with a chrome piston, a scissor
  (torque) link that folds as the piston slides, a fork, a single wheel with a brake disc and caliper;
- nose leg: a cylinder under the belly with a steering collar, a chrome piston, a forward torque link, twin wheels on
  one axle, and a taxi/landing light whose lens the runtime lights (a drawn beam cone read as fake in daylight).

Layout is the source's: strut tops and axles at the source bones mapped into the flight model (gear node scale
0.7224), wheel radii from the source tyres. The model is drawn with the legs fully EXTENDED (unloaded) and the
wheels on the ground datum; the runtime (gear_pose.js) compresses the struts on the ground and lowers the body by
the same amount, so the wheels stay on the ground at every instant.

Every moving part is its own node whose origin is its pivot. flight_visual.landing_gear records the rig:
piston slide axis and stroke, wheel axles and radii, the nose steering axis, the torque-link angles tabulated over
the stroke, and the light nodes. Units are file units (display x 1.7955), +x nose, +y up, +z starboard.
"""
from __future__ import annotations

import math

import numpy as np

from kp2a_detail_geometry import MeshBatch, unit
from kp2a_scale import METRES_PER_UNIT

VERSION = "kp2a_landing_gear_20261125"
DISPLAY = METRES_PER_UNIT        # true size since 2026-12-14 (was 1.79546 at the 13.2 m display)

# Source layout (model.glb gear bones -> flight model: x .7224 + (.9107, 1.6153, .0013)), wheels from the tyres.
MAIN_TOP = (.3061, .4631, .8465)        # GearMain2 (z mirrored for port)
MAIN_AXLE = (.2155, .1395, .8460)       # GearMain1 = main wheel centre
MAIN_WHEEL = (.1395, .085)              # radius, tyre width
NOSE_TOP = (2.1272, .4168, 0.)          # GearNese2
NOSE_AXLE = (2.2200, .1375, 0.)         # GearNese1 = nose axle centre
NOSE_WHEEL = (.1375, .087, .0905)       # radius, width, wheel centre offset either side

# Stroke (file units; display x 1.3602): static compression under the aircraft's weight and the full stroke.
MAIN_STROKE = {"static": .020, "max": .050}     # 2.7 cm static, 6.8 cm full at the true size
NOSE_STROKE = {"static": .016, "max": .042}


def _frame(u, hint=(0., 0., 1.)):
    """Orthonormal (a, b, u) with u the given axis."""
    u = unit(u)
    a = unit(np.cross(hint, u)) if abs(np.dot(hint, u)) < .95 else unit(np.cross((1., 0, 0), u))
    b = np.cross(u, a)
    return a, b, u


def _append(dst, src, transform=None):
    pts = np.asarray(src.points, float)
    nrm = np.asarray(src.normals, float)
    if transform is not None:
        pts = (np.c_[pts, np.ones(len(pts))] @ transform.T)[:, :3]
        nrm = nrm @ transform[:3, :3].T
        nrm /= np.linalg.norm(nrm, axis=1, keepdims=True)
    offset = len(dst.points)
    dst.points.extend(pts); dst.normals.extend(nrm)
    dst.indices.extend(i + offset for i in src.indices)


def _revolve(profile, centre, axis, segments=48, side=0):
    """Surface of revolution of a (radius, along) polyline about `axis` through `centre`, smooth normals.

    It faces away from the axis, or, for a dished face, the way of `side` along the axis (+1 or -1)."""
    a, b, u = _frame(axis, (0., 1., 0.))
    out = MeshBatch()
    prof = np.asarray(profile, float)
    d = np.gradient(prof, axis=0)
    # profile normal (outward from the axis for a convex tyre): rotate the tangent by -90 degrees in (r, along)
    pn = np.column_stack((d[:, 1], -d[:, 0]))
    pn /= np.maximum(np.linalg.norm(pn, axis=1, keepdims=True), 1e-12)
    if (np.sum(pn[:, 1]) * side if side else np.mean(pn[:, 0])) < 0:
        pn = -pn
    angles = np.linspace(0, 2 * math.pi, segments + 1)
    for i in range(len(prof) - 1):
        for k in range(segments):
            quad, normals = [], []
            for j, t in ((i, angles[k]), (i, angles[k + 1]), (i + 1, angles[k + 1]), (i + 1, angles[k])):
                radial = math.cos(t) * a + math.sin(t) * b
                quad.append(np.asarray(centre) + prof[j, 0] * radial + prof[j, 1] * u)
                normals.append(pn[j, 0] * radial + pn[j, 1] * u)
            n = np.cross(quad[1] - quad[0], quad[2] - quad[0])
            if np.linalg.norm(n) < 1e-14:
                n = np.cross(quad[2] - quad[0], quad[3] - quad[0])
            if n @ normals[0] < 0:
                quad, normals = quad[::-1], normals[::-1]
            out.quad(*quad, normals=normals)
    return out


def tyre(centre, axis, radius, width):
    """Aviation tyre: rounded sidewalls, flat tread with three circumferential grooves."""
    w = width / 2
    rim = radius * .58
    prof = [(rim, -w * .80), (radius * .66, -w * .97), (radius * .78, -w), (radius * .88, -w * .97),
            (radius * .95, -w * .86), (radius * .99, -w * .66)]
    tread = [-.52, -.40, -.36, -.12, -.08, .08, .12, .36, .40, .52]
    for i, z in enumerate(tread):
        groove = 1 <= i % 4 <= 2 and i not in (0, 9)
        prof.append((radius - (.0035 if groove else 0), w * z))
    prof += [(radius * .99, w * .66), (radius * .95, w * .86), (radius * .88, w * .97), (radius * .78, w),
             (radius * .66, w * .97), (rim, w * .80)]
    return _revolve(prof, centre, axis, segments=56)


def wheel_rim(centre, axis, radius, width, outboard, bolts=6):
    """Two-piece split rim: flanges, barrel, a dished face with a bolt circle and a hub cap on the outboard side."""
    w = width / 2
    rim = radius * .58
    m = MeshBatch()
    _append(m, _revolve([(rim + .004, -w * .82), (rim, -w * .78), (rim * .96, -w * .55), (rim * .96, w * .55),
                         (rim, w * .78), (rim + .004, w * .82)], centre, axis, segments=40))
    side = outboard * w * .62
    face = [(rim * .96, side), (rim * .70, side * .92), (rim * .42, side * .80), (rim * .26, side * .86),
            (rim * .22, side * 1.08), (rim * .10, side * 1.16), (0.0005, side * 1.17)]
    _append(m, _revolve(face, centre, axis, segments=40, side=outboard))
    inner = [(rim * .96, -side), (rim * .30, -side * .9), (rim * .22, -side * 1.05), (0.0005, -side * 1.06)]
    _append(m, _revolve(inner, centre, axis, segments=32, side=-outboard))
    for end, dish in ((outboard, side), (-outboard, -side)):          # the barrel's inner face, from the lip down to the dish
        _append(m, _revolve([(rim + .004, end * w * .82), (rim * .93, end * w * .775), (rim * .93, dish * .985)], centre, axis, segments=40, side=end))
    a, b, u = _frame(axis, (0., 1., 0.))
    for k in range(bolts):
        t = 2 * math.pi * k / bolts
        p = np.asarray(centre) + rim * .34 * (math.cos(t) * a + math.sin(t) * b) + u * side * .84
        m.cylinder(p - u * outboard * .001, p + u * outboard * .0045, .0042, segments=6)
    return m


def link_bar(p, q, axis, width, thickness):
    """A flat forged link from p to q, its plates normal to `axis`, with round bosses at both ends."""
    m = MeshBatch()
    d = unit(np.asarray(q) - p)
    n = unit(axis)
    side = np.cross(n, d)
    for c, sign in ((p, 1), (q, -1)):
        m.cylinder(c - n * thickness * .65, c + n * thickness * .65, width * .62, segments=16)
    corners = [p + side * width / 2, q + side * width * .38, q - side * width * .38, p - side * width / 2]
    for s in (-1, 1):
        face = [c + n * s * thickness / 2 for c in corners]
        m.quad(*(face if s < 0 else face[::-1]), normals=[n * s] * 4)
    for a, b in zip(corners, corners[1:] + corners[:1]):
        m.quad(a + n * thickness / 2, b + n * thickness / 2, b - n * thickness / 2, a - n * thickness / 2)
    return m


def swept_arm(path, chords, thicknesses, chord_dir=(1., 0., 0.), segments=20):
    """A streamlined arm along `path` (symmetric section, chord along chord_dir), rounded end caps."""
    m = MeshBatch()
    path = [np.asarray(p, float) for p in path]
    rings = []
    for i, p in enumerate(path):
        t = unit(path[min(i + 1, len(path) - 1)] - path[max(i - 1, 0)])
        c = unit(np.asarray(chord_dir) - t * (np.dot(chord_dir, t)))
        h = np.cross(t, c)
        ring = []
        for k in range(segments):
            ang = 2 * math.pi * k / segments
            x = math.cos(ang)                      # along the chord (-1 trailing, +1 leading)
            y = math.sin(ang)
            taper = .55 + .45 * (1 + x) / 2          # thinner toward the trailing edge
            ring.append(p + c * chords[i] * .5 * x + h * thicknesses[i] * .5 * y * taper)
        rings.append(np.asarray(ring))
    for i in range(len(rings) - 1):
        for k in range(segments):
            a, b = rings[i][k], rings[i][(k + 1) % segments]
            cc, d = rings[i + 1][(k + 1) % segments], rings[i + 1][k]
            m.quad(a, b, cc, d)
    for ring, sign in ((rings[0], -1), (rings[-1], 1)):
        centre = ring.mean(axis=0)
        for k in range(segments):
            a, b = ring[k], ring[(k + 1) % segments]
            tri = (centre, b, a) if sign < 0 else (centre, a, b)
            m.tri(*tri)
    # smooth the arm's shading: average face normals per position
    pts = np.round(np.asarray(m.points) / 1e-7).astype(np.int64)
    _, inv = np.unique(pts, axis=0, return_inverse=True)
    acc = np.zeros((inv.max() + 1, 3))
    np.add.at(acc, inv.reshape(-1), np.asarray(m.normals))
    acc /= np.maximum(np.linalg.norm(acc, axis=1, keepdims=True), 1e-12)
    m.normals = list(acc[inv.reshape(-1)])
    return m


def torque_link_table(upper_pivot, lower_pivot, apex, axis_u, hinge_axis, max_stroke, samples=11):
    """Angles (degrees, about hinge_axis) of the upper link (at its pivot) and lower link (at its pivot, in the
    piston's frame) as the piston slides up by c in [0, max_stroke]; apex stays on its authored side."""
    A, B0, C0 = map(np.asarray, (upper_pivot, lower_pivot, apex))
    L1, L2 = np.linalg.norm(C0 - A), np.linalg.norm(C0 - B0)
    n = unit(hinge_axis)
    side0 = np.dot(np.cross(B0 - A, C0 - A), n)

    def apex_for(B):
        d = np.linalg.norm(B - A)
        a = (L1 ** 2 - L2 ** 2 + d ** 2) / (2 * d)
        h = math.sqrt(max(L1 ** 2 - a ** 2, 0.))
        e = unit(B - A)
        perp = np.cross(n, e)
        C = A + e * a + perp * h
        if np.dot(np.cross(B - A, C - A), n) * side0 < 0:
            C = A + e * a - perp * h
        return C

    def signed(v0, v1):
        return math.degrees(math.atan2(np.dot(np.cross(v0, v1), n), np.dot(v0, v1)))
    rows = []
    for c in np.linspace(0, max_stroke, samples):
        B = B0 + np.asarray(axis_u) * c
        C = apex_for(B)
        rows.append([round(float(c), 5), round(signed(C0 - A, C - A), 3), round(signed(C0 - B0, C - B), 3)])
    return rows


class Writer:
    """Pivot nodes and their meshes under the gear root (world = file coordinates)."""

    def __init__(self, doc, binary, root, root_world):
        self.doc, self.binary = doc, binary
        self.world = {root: root_world}
        self.root = root

    def node(self, name, parent, origin, scale=1.0):
        world = np.eye(4); world[:3, 3] = origin
        local = np.linalg.inv(self.world[parent]) @ world
        local[:3, :3] *= scale
        self.doc["nodes"].append({"name": name, "matrix": [float(v) for v in local.T.flat]})
        index = len(self.doc["nodes"]) - 1
        self.doc["nodes"][parent].setdefault("children", []).append(index)
        self.world[index] = world
        return index

    def mesh(self, batch, name, material, parent):
        if batch.points:
            batch.write(self.doc, self.binary, name, material, parent=parent, world_to_local=np.linalg.inv(self.world[parent]))


def gear_materials(doc):
    def add(name, colour, metallic, rough, **extra):
        doc["materials"].append(dict({"name": name, "pbrMetallicRoughness": {"baseColorFactor": list(colour),
                                     "metallicFactor": metallic, "roughnessFactor": rough}}, **extra))
        return len(doc["materials"]) - 1
    names = {m.get("name"): i for i, m in enumerate(doc["materials"])}
    mats = {
        "leg": add("KP2A_gear_leg_paint", (.56, .59, .62, 1), .30, .34,
                   extensions={"KHR_materials_clearcoat": {"clearcoatFactor": .6, "clearcoatRoughnessFactor": .18}}),
        "chrome": add("KP2A_gear_chrome", (.92, .93, .94, 1), 1.0, .05),
        "tyre": add("KP2A_tyre_rubber", (.021, .022, .024, 1), 0.0, .86),
        "alloy": add("KP2A_wheel_alloy", (.46, .48, .51, 1), .70, .34),
        "lens_on": add("KP2A_taxi_light_lens_on", (1, 1, 1, 1), 0.0, .05, emissiveFactor=[1.0, .96, .88]),
        "steel": names["KP2A_brushed_steel"],
        "paint": names["KP2A_pearl_paint"],
    }
    if "KHR_materials_clearcoat" not in doc.setdefault("extensionsUsed", []):
        doc["extensionsUsed"].append("KHR_materials_clearcoat")
    return mats


def _strut_parts(axle, top, piston_bottom_at, gland_at, cyl_r, rod_r):
    """Fixed cylinder (gland to top) and the chrome rod (piston bottom to inside the cylinder)."""
    axle, top = np.asarray(axle), np.asarray(top)
    u = unit(top - axle)
    cyl, rod = MeshBatch(), MeshBatch()
    gland = axle + u * gland_at
    cyl.cylinder(gland, top, cyl_r, segments=28)
    cyl.cylinder(gland - u * .006, gland + u * .010, cyl_r * 1.12, segments=28)        # gland nut
    rod.cylinder(axle + u * piston_bottom_at, gland + u * .06, rod_r, segments=24)
    return cyl, rod, u


def build_gear(doc, binary, gear_node, datum, worlds):
    """Replace the one-piece gear with the articulated gear. Returns the rig record."""
    gear = doc["nodes"][gear_node]
    gear.pop("mesh", None)
    gear.pop("skin", None)
    root_world = worlds[datum]
    doc["nodes"].append({"name": "KP2A_landing_gear", "matrix": [float(v) for v in np.eye(4).T.flat]})
    root = len(doc["nodes"]) - 1
    doc["nodes"][datum].setdefault("children", []).append(root)
    W = Writer(doc, binary, root, root_world)
    W.world[root] = root_world.copy()
    mats = gear_materials(doc)
    legs = []
    fixed_paint, fixed_leg, fixed_dark = MeshBatch(), MeshBatch(), MeshBatch()

    # ---- main legs: cantilever oleo struts inboard of the wheels -----------------------------------------------
    for s, label in ((1, "R"), (-1, "L")):
        radius, width = MAIN_WHEEL
        inset = width / 2 + .026                               # strut axis inboard of the wheel's centre plane
        axle = np.array([MAIN_AXLE[0], MAIN_AXLE[1], s * MAIN_AXLE[2]])
        boss = axle - np.array([0, 0, s * inset])               # axle boss at the strut foot
        top = np.array([MAIN_TOP[0], MAIN_TOP[1], s * (MAIN_TOP[2] - inset)])
        u = unit(top - boss)
        head = top + u * .022
        z_axis = np.array([0, 0, s * 1.])
        cyl, rod, _ = _strut_parts(boss, head, .018, .105, .0235, .0150)
        x0 = np.cross(u, [0, 0, 1.])
        aft = unit(x0) * (1 if x0[0] < 0 else -1)
        # stub arm from inside the fuselage side to the strut head, streamlined, in the airframe paint
        root_pt = np.array([.318, .600, s * .43])
        end = head + u * .004
        out = unit(end - root_pt)
        arm_path = [root_pt + (end - root_pt) * t for t in np.linspace(0, 1, 7)]
        chords, thick = list(np.linspace(.165, .100, 7)), list(np.linspace(.050, .044, 7))
        for d, k in ((.010, .92), (.019, .72), (.025, .42), (.028, .12)):     # rounded tip beyond the strut head
            arm_path.append(end + out * d); chords.append(.100 * k); thick.append(.044 * k)
        _append(fixed_paint, swept_arm(arm_path, chords, thick))
        strut = W.node(f"KP2A_gear_main_{label}_strut", root, top)
        W.mesh(cyl, f"KP2A_gear_main_{label}_cylinder", mats["leg"], strut)
        piston = W.node(f"KP2A_gear_main_{label}_piston", strut, boss)
        W.mesh(rod, f"KP2A_gear_main_{label}_rod", mats["chrome"], piston)
        foot = MeshBatch()                                      # forged foot: boss across the strut, lug aft
        foot.cylinder(boss - z_axis * .020, boss + z_axis * .022, .0215, segments=24)
        foot.cone(boss + u * .006, boss + u * .030, .0205, .0165, segments=24)
        W.mesh(foot, f"KP2A_gear_main_{label}_foot", mats["leg"], piston)
        axle_rod = MeshBatch()
        axle_rod.cylinder(boss, axle + z_axis * (width / 2 + .010), .0080, segments=16)
        axle_rod.cylinder(axle + z_axis * (width / 2 + .004), axle + z_axis * (width / 2 + .013), .0125, segments=6)
        W.mesh(axle_rod, f"KP2A_gear_main_{label}_axle", mats["chrome"], piston)
        # brake: disc on the inboard face of the wheel, caliper on a torque plate at the boss
        disc_at = axle - z_axis * (width / 2 + .0075)
        caliper = MeshBatch()
        cal_at = disc_at + unit(aft * .75 + u * .66) * (radius * .44)
        box = MeshBatch(); box.box((0, 0, 0), (.028, .021, .017))
        _append(caliper, box, _rt(np.column_stack((aft, u, np.cross(aft, u))), cal_at))
        plate = MeshBatch(); plate.cylinder(boss + z_axis * .020, boss + z_axis * .026, .030, segments=20)
        _append(caliper, plate)
        W.mesh(caliper, f"KP2A_gear_main_{label}_brake", mats["leg"], piston)
        wheel = W.node(f"KP2A_gear_main_{label}_wheel", piston, axle)
        W.mesh(tyre(axle, z_axis, radius, width), f"KP2A_gear_main_{label}_tyre", mats["tyre"], wheel)
        W.mesh(wheel_rim(axle, z_axis, radius, width, outboard=1), f"KP2A_gear_main_{label}_rim", mats["alloy"], wheel)
        disc = MeshBatch()
        disc.cylinder(disc_at - z_axis * .0022, disc_at + z_axis * .0022, radius * .47, segments=36)
        W.mesh(disc, f"KP2A_gear_main_{label}_brake_disc", mats["alloy"], wheel)
        # torque link on the aft side: upper pivot on the gland lug, lower pivot on the foot lug
        A = boss + u * .118 + aft * .028
        B = boss + u * .032 + aft * .028
        C = (A + B) / 2 + aft * .036
        upper = W.node(f"KP2A_gear_main_{label}_link_upper", strut, A)
        lower = W.node(f"KP2A_gear_main_{label}_link_lower", piston, B)
        W.mesh(link_bar(A, C, z_axis, .014, .010), f"KP2A_gear_main_{label}_link_upper_bar", mats["leg"], upper)
        W.mesh(link_bar(B, C, z_axis, .014, .010), f"KP2A_gear_main_{label}_link_lower_bar", mats["leg"], lower)
        lugs = MeshBatch()
        for p, at in ((A, boss + u * .118), (B, boss + u * .032)):
            lugs.cylinder(at, p + aft * .004, .0065, segments=10)
        W.mesh(lugs, f"KP2A_gear_main_{label}_link_lugs", mats["leg"], strut)
        legs.append(_leg_record(f"main_{label}", strut, piston, [wheel], upper, lower, A, B, C, u, z_axis, radius,
                                MAIN_STROKE, doc))

    # ---- nose leg ------------------------------------------------------------------------------------------
    top = np.array(NOSE_TOP)
    axle = np.array(NOSE_AXLE)
    radius, width, offset = NOSE_WHEEL
    u = unit(top - axle)
    belly_top = axle + u * ((.575 - axle[1]) / u[1])            # strut runs up into the belly
    cyl, rod, _ = _strut_parts(axle, belly_top, .040, .150, .0250, .0160)
    fwd = unit(np.cross([0, 0, 1.], u))
    if fwd[0] < 0:
        fwd = -fwd
    strut = W.node("KP2A_gear_nose_strut", root, top)
    W.mesh(cyl, "KP2A_gear_nose_cylinder", mats["leg"], strut)
    collar = MeshBatch()                                       # belly boot where the strut enters
    collar.cone(belly_top - u * .030, belly_top + u * .004, .036, .046, segments=28)
    _append(fixed_paint, collar)
    # taxi / landing light on the fixed cylinder, looking forward and a little down
    lamp_at = axle + u * .222 + fwd * .030
    look = unit(fwd * .97 - u * .05 + np.array([0, -.12, 0]))
    housing = MeshBatch(); housing.cylinder(lamp_at - look * .016, lamp_at + look * .006, .0175, segments=24)
    housing.cylinder(lamp_at - look * .016 - fwd * .012, lamp_at - fwd * .022, .006, segments=10)
    W.mesh(housing, "KP2A_gear_nose_light_housing", mats["leg"], strut)
    lens_on, lens_off = MeshBatch(), MeshBatch()
    lens_off.cylinder(lamp_at + look * .006, lamp_at + look * .0075, .0150, segments=24)
    lens_on.cylinder(lamp_at + look * .0068, lamp_at + look * .0092, .0156, segments=24)     # just proud of the dark lens
    light_on = W.node("KP2A_gear_taxi_light_on", strut, lamp_at)
    collapsed = 1e-3            # authored off: the runtime restores scale 1 to switch the light on
    light_off = W.node("KP2A_gear_taxi_light_off", strut, lamp_at)
    W.mesh(lens_on, "KP2A_gear_taxi_light_lens_on", mats["lens_on"], light_on)
    m = np.asarray(doc["nodes"][light_on]["matrix"], float).reshape(4, 4).T
    m[:3, :3] *= collapsed
    doc["nodes"][light_on]["matrix"] = [float(v) for v in m.T.flat]
    W.mesh(lens_off, "KP2A_gear_taxi_light_lens_dark", mats["leg"], light_off)
    # steering: the collar, piston and wheels turn about the strut axis
    steer = W.node("KP2A_gear_nose_steer", strut, top)
    gland = axle + u * .150
    ring = MeshBatch(); ring.cylinder(gland - u * .006, gland + u * .022, .0285, segments=28)
    W.mesh(ring, "KP2A_gear_nose_steering_collar", mats["leg"], strut)      # round: the same drawn fixed or turning
    piston = W.node("KP2A_gear_nose_piston", steer, axle + u * .040)
    W.mesh(rod, "KP2A_gear_nose_rod", mats["chrome"], piston)
    housing = MeshBatch()
    housing.cylinder(axle - np.array([0, 0, .046]), axle + np.array([0, 0, .046]), .0185, segments=24)
    fork = MeshBatch(); fork.cone(axle + u * .010, axle + u * .046, .020, .0175, segments=24)
    _append(housing, fork)
    W.mesh(housing, "KP2A_gear_nose_axle_housing", mats["leg"], piston)
    axle_rod = MeshBatch(); axle_rod.cylinder(axle - np.array([0, 0, offset + width * .62]), axle + np.array([0, 0, offset + width * .62]), .0085, segments=16)
    W.mesh(axle_rod, "KP2A_gear_nose_axle", mats["chrome"], piston)
    # the twin wheels share one axle and turn together: one node (one draw per material)
    wheel = W.node("KP2A_gear_nose_wheels", piston, axle)
    tyres, rims = MeshBatch(), MeshBatch()
    for sign in (1, -1):
        c = axle + np.array([0, 0, sign * offset])
        _append(tyres, tyre(c, np.array([0, 0, 1.]), radius, width))
        _append(rims, wheel_rim(c, np.array([0, 0, sign * 1.]), radius, width, outboard=1))
    W.mesh(tyres, "KP2A_gear_nose_tyres", mats["tyre"], wheel)
    W.mesh(rims, "KP2A_gear_nose_rims", mats["alloy"], wheel)
    wheels = [wheel]
    A = axle + u * .168 + fwd * .028
    B = axle + u * .060 + fwd * .028
    C = (A + B) / 2 + fwd * .034
    upper = W.node("KP2A_gear_nose_link_upper", steer, A)
    lower = W.node("KP2A_gear_nose_link_lower", piston, B)
    z_axis = np.array([0, 0, 1.])
    W.mesh(link_bar(A, C, z_axis, .013, .010), "KP2A_gear_nose_link_upper_bar", mats["leg"], upper)
    W.mesh(link_bar(B, C, z_axis, .013, .010), "KP2A_gear_nose_link_lower_bar", mats["leg"], lower)
    record = _leg_record("nose", strut, piston, wheels, upper, lower, A, B, C, u, z_axis, radius, NOSE_STROKE, doc)
    record["steer"] = {"node": doc["nodes"][steer]["name"], "axis": [round(float(v), 6) for v in u], "max_deg": 50}
    legs.append(record)

    W.mesh(fixed_paint, "KP2A_gear_fairings", mats["paint"], root)
    return {"version": VERSION, "kind": "wheels", "units": "file", "display_scale": DISPLAY, "legs": legs,
            "modelled": "fully extended (unloaded), wheels on the ground datum",
            "wheelbase_file": round(float(NOSE_AXLE[0] - MAIN_AXLE[0]), 4),
            "light": {"on": "KP2A_gear_taxi_light_on", "collapsed_scale": 1e-3},
            "source": "model.glb skin 3 gear bones (GearMain1/2, GearNese1/2, GearNese2P1-P3), layout only"}


def _leg_record(name, strut, piston, wheels, upper, lower, A, B, C, u, hinge, radius, stroke, doc):
    table = torque_link_table(A, B, C, u, hinge, stroke["max"])
    spin = [0., 0., 1.]          # every wheel turns about +z: rolling forward is a negative angle (-distance/radius)
    # the fixed strut is not named here: unnamed, it joins the airframe's static batch (one draw fewer per leg)
    return {"name": name, "piston": doc["nodes"][piston]["name"],
            "axis": [round(float(v), 6) for v in u], "static": stroke["static"], "max": stroke["max"],
            "wheels": [{"node": doc["nodes"][w]["name"], "axis": spin,
                        "radius": radius} for w in wheels],
            "links": {"upper": doc["nodes"][upper]["name"], "lower": doc["nodes"][lower]["name"],
                      "axis": [round(float(v), 6) for v in hinge], "table": table}}


def _rt(R, t):
    M = np.eye(4); M[:3, :3] = R; M[:3, 3] = t
    return M


def _place(base, up):
    """Matrix taking +y at the origin to `up` at `base`."""
    y = unit(up)
    x = unit(np.cross(y, [0, 0, 1.])) if abs(y[2]) < .9 else unit(np.cross(y, [1., 0, 0]))
    z = np.cross(x, y)
    return _rt(np.column_stack((x, y, z)), base)
