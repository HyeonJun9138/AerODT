"""KP-2A front tilt joint: a boom-end fork on spherical bearings, a hollow spindle, crank horns and a redundant
pair of electromechanical actuators (2026-11-21 user request: design the tilting part "공학적으로 분석해서 실제처럼").

What it replaces: two flat flanges that turned *with* the nacelle (nothing fixed carried the hinge, the boom ends
0.25 m short of the axis) and one thin link whose line passed 14 mm from the axis at hover, where the hinge moment
is largest.

Design basis
- Loads: physics package front_tiltrotor_uam (1,600 kg, four rotors D 2.845 m at 1,600 rpm, front pair tilting
  0-90 deg at 5 deg/s). Geometry: laid out at the flight GLB's earlier display scale (13.2 m span, 1.79546 m per
  file unit). Since 2026-12-14 the GLB is drawn at its true size (10.0 m, kp2a_scale.py): the joint keeps its drawn
  shape and is 0.758 as large, and design_loads(size=0.758) restates its parts and margins at that size.
- The thrust line passes 0.10 m from the tilt axis, so thrust alone loads the hinge lightly; the nacelle's weight
  in cruise and the rotor's gyroscopic moment under roll or yaw rates dominate. design_loads() sums them per
  regime; the largest limit hinge moment, rounded up, is the design limit and 1.5 times it the ultimate.
- Load path: nacelle -> Ti-6Al-4V hollow spindle (OD 50 / ID 34 mm, the HV cables pass through its bore) -> two
  PTFE-lined spherical plain bearings (bore 50 mm) in a machined 7075 fork bolted to the boom's sides -> boom.
- Actuation: two ball-screw EMAs, main outboard and standby inboard (the source blueprint names TiltServoMain and
  TiltServoSub), each sized to hold the whole limit moment alone, with a power-off brake. Each drives a 0.16 m crank
  horn keyed to a spindle end. The horn angle and the fixed trunnion were searched so the lever arm stays >= 0.70 of
  the horn over 0-90 deg, largest where the moment is (kinematics()); stroke 0.226 m, 0.51-0.74 m pin to pin.
- Elastomer-faced stops 2-4 deg beyond each end of travel; a dual-channel RVDT on the outboard spindle end.

Visual engineering, not a certified design: the numbers size what is drawn and are recorded with it in asset.json
(flight_visual.rotors.tilt.joint).
"""
from __future__ import annotations

import math

import numpy as np

from kp2a_detail_geometry import MeshBatch, link_endpoints, rigid_matrix, segment_matrix, unit

G = 9.80665
# ---- design inputs (SI) -------------------------------------------------------------------------------------
MASS_KG = 1600.0                 # front_tiltrotor_uam / representative1600_v77
ROTOR_COUNT = 4
ROTOR_DIAMETER_M = 2.8453689102342
ROTOR_RPM = 1600.0
TILT_RATE_DPS = 5.0
THRUST_FACTOR = 1.6              # most thrust one front rotor gives / its hover share (control + manoeuvre)
NACELLE_MASS_KG = 110.0          # motor 45, gearbox 18, inverter 8, propeller and hub 24, housing 15 (estimate)
NACELLE_CG_M = 0.30              # forward of the axis along the rotor axis (motor and gearbox lie ahead of it)
ROTOR_INERTIA_KGM2 = 8.6         # three composite blades about 4 kg each, plus hub
LOAD_FACTOR = 2.5                # limit, on the nacelle's weight
HOVER_ROLL_RATE = 0.6            # rad/s, limit
CRUISE_YAW_RATE = 0.3            # rad/s, limit
PITCH_RATE = 0.5                 # rad/s, limit (gyroscopic couple on the bearings)
AERO_MOMENT_KNM = {'hover': 0.30, 'transition': 0.50, 'cruise': 0.20}   # unsteady rotor hub moment allowance
ULTIMATE = 1.5
HORN_M = 0.16                    # crank horn radius
HORN_DEG = 235.0                 # horn direction in the cruise-authored nacelle frame (+X forward, +Y up)
FIXED_M = (-0.5925, -0.2244)     # EMA fixed trunnion relative to the axis (searched, see kinematics())
EMA_DEAD_M = 0.25                # pin-to-pin length at full retraction minus stroke (motor beside the screw)
SCREW_ROOT_MM = 27.0             # 32 x 5 ball screw
SCREW_LEAD_MM = 5.0
SPINDLE_OD_MM, SPINDLE_ID_MM = 50.0, 34.0
TI_FTU, TI_FSU = 900.0, 550.0    # Ti-6Al-4V, MPa
STEEL_E = 205000.0               # MPa
BEARING_C0_KN = 300.0            # PTFE-lined spherical plain bearing, bore 50 mm, static rating (catalogue class)

# ---- layout across the axis, in file units, measured outward from the nacelle's centre plane ----------------
COVER = 0.126                    # half width of the tilting housing (measured)
BOOM_WALL = 0.128                # half width of the boom (measured)
CHEEK = (0.132, 0.146)
HORN = (0.150, 0.162)
EYE = 0.186                      # actuator plane
EYE_HALF = 0.011
SPINDLE_END = 0.180
TUBE = (0.085, 0.236)            # screw tube along the actuator body, measured from its trunnion pin
ROD_LENGTH = 0.19                # eye to the rod's inner end: inside the tube over the whole stroke
FACE_EPS = 0.0005


def design_loads(thrust_offset_m: float, bearing_spacing_m: float, arms_m: dict, longest_m: float,
                 size: float = 1.0) -> dict:
    """Limit and ultimate loads on one front tilt joint and the margins of what is drawn.

    `thrust_offset_m`: distance from the tilt axis to the thrust line. `bearing_spacing_m`: between the two fork
    bearings. `arms_m`: actuator lever arm at cruise, transition and hover, `longest_m` its longest pin-to-pin
    length (kinematics()). `size`: how large the drawn spindle, bearings and screw are against the sizes written
    above (1 at the layout display; 0.758 at the true size).
    """
    weight_n = MASS_KG * G
    hover_share = weight_n / ROTOR_COUNT
    thrust = {'hover': THRUST_FACTOR * hover_share, 'transition': 1.3 * hover_share, 'cruise': 0.23 * hover_share}
    omega = ROTOR_RPM * 2 * math.pi / 60
    h = ROTOR_INERTIA_KGM2 * omega
    nacelle_n = NACELLE_MASS_KG * G * LOAD_FACTOR
    # The nacelle's weight acts at the CG; its arm about the axis depends on the tilt (cruise: horizontal).
    weight_arm = {'hover': 0.05, 'transition': NACELLE_CG_M * math.cos(math.radians(45)), 'cruise': NACELLE_CG_M}
    gyro = {'hover': h * HOVER_ROLL_RATE, 'transition': h * 0.45, 'cruise': h * CRUISE_YAW_RATE}
    hinge = {}
    for regime in ('hover', 'transition', 'cruise'):
        parts = {'thrust': thrust[regime] * thrust_offset_m / 1000, 'weight': nacelle_n * weight_arm[regime] / 1000,
                 'gyroscopic': gyro[regime] / 1000, 'aerodynamic': AERO_MOMENT_KNM[regime]}
        hinge[regime] = {'parts_kNm': {k: round(v, 3) for k, v in parts.items()}, 'limit_kNm': round(sum(parts.values()), 3)}
    limit = math.ceil(max(v['limit_kNm'] for v in hinge.values()) * 10) / 10
    ultimate = ULTIMATE * limit
    force = {r: hinge[r]['limit_kNm'] / arms_m[r] for r in hinge}       # kN, one EMA holding the joint alone
    f_limit = max(force.values())
    # Bearings: thrust and the nacelle's weight shared, the rotor torque and gyroscopic couples across the pair.
    torque_nm = (thrust['hover'] ** 1.5 / math.sqrt(2 * 1.225 * math.pi * (ROTOR_DIAMETER_M / 2) ** 2) / 0.75) / omega
    radial_kn = (thrust['hover'] + nacelle_n) / 2 / 1000 + (torque_nm + h * PITCH_RATE) / bearing_spacing_m / 1000
    # Spindle: simply supported between the bearings with the nacelle's load at mid span; torsion from one horn.
    od, idd = SPINDLE_OD_MM * size, SPINDLE_ID_MM * size
    z = math.pi * (od ** 4 - idd ** 4) / (32 * od)
    j = math.pi * (od ** 4 - idd ** 4) / 32
    bending = ULTIMATE * (thrust['hover'] + nacelle_n) * bearing_spacing_m * 1000 / 4 / z
    torsion = ultimate * 1e6 * (od / 2) / j
    # EMA: stroke speed at the commanded tilt rate, screw buckling pin to pin at full extension.
    i_root = math.pi * (SCREW_ROOT_MM * size) ** 4 / 64
    buckling_kn = math.pi ** 2 * STEEL_E * i_root / (longest_m * 1000) ** 2 / 1000
    return {
        'basis': 'front_tiltrotor_uam 1,600 kg, rotors D 2.845 m at 1,600 rpm, tilt 0-90 deg at 5 deg/s; display geometry'
                 + ('' if size == 1.0 else f' at the true size ({size:.3f} of the 13.2 m layout)'),
        'thrust_offset_m': round(thrust_offset_m, 3),
        'rotor_angular_momentum_Nms': round(h),
        'hinge_moment': hinge,
        'design_limit_kNm': limit, 'design_ultimate_kNm': round(ultimate, 2),
        'actuator': {'arms_m': {k: round(v, 3) for k, v in arms_m.items()},
                     'limit_force_kN': round(f_limit, 1), 'ultimate_force_kN': round(ULTIMATE * f_limit, 1),
                     'each_holds_full_load': True,
                     'screw': f'{32 * size:.0f} x {SCREW_LEAD_MM * size:.1f} mm ball screw, power-off brake'.replace('.0 mm', ' mm'),
                     'buckling_kN_at_full_extension': round(buckling_kn, 1),
                     'buckling_margin': round(buckling_kn / (ULTIMATE * f_limit) - 1, 2)},
        'bearing': {'type': f'PTFE-lined spherical plain, bore {SPINDLE_OD_MM * size:.0f} mm', 'limit_radial_kN': round(radial_kn, 1),
                    'static_rating_kN': round(BEARING_C0_KN * size ** 2, 1)},
        'spindle': {'section': f'Ti-6Al-4V tube OD {od:.0f} / ID {idd:.0f} mm', 'ultimate_bending_MPa': round(bending),
                    'ultimate_torsion_MPa': round(torsion),
                    'margin_bending': round(TI_FTU / bending - 1, 2), 'margin_torsion': round(TI_FSU / torsion - 1, 2)},
        'note': 'Visual engineering estimate sized from the physics package; not a certified design.',
    }


def kinematics(scale: float) -> dict:
    """Horn and trunnion in file units, and the lever arm and length over the tilt range (0 = hover, 90 = cruise)."""
    r = HORN_M / scale
    horn = r * np.array([math.cos(math.radians(HORN_DEG)), math.sin(math.radians(HORN_DEG))])
    fixed = np.array(FIXED_M) / scale
    rows = []
    for tilt in range(91):
        a = math.radians(90 - tilt)                  # turn from the authored cruise pose
        tip = np.array([horn[0] * math.cos(a) - horn[1] * math.sin(a), horn[0] * math.sin(a) + horn[1] * math.cos(a)])
        d = tip - fixed
        length = float(np.linalg.norm(d)); u = d / length
        rows.append((tilt, length, abs(fixed[0] * u[1] - fixed[1] * u[0])))
    lengths = [row[1] for row in rows]; arms = [row[2] for row in rows]
    stroke = max(lengths) - min(lengths)
    if min(arms) < 0.69 * r:
        raise ValueError('KP-2A tilt horn loses its lever arm')
    if min(lengths) * scale < EMA_DEAD_M + stroke * scale - 1e-6:
        raise ValueError('KP-2A tilt actuator cannot retract that short')
    return {'horn': horn, 'fixed': fixed, 'radius': r, 'stroke': stroke, 'lengths': lengths, 'arms': arms,
            'arms_m': {'hover': arms[0] * scale, 'transition': arms[45] * scale, 'cruise': arms[90] * scale}}


# ---- geometry -----------------------------------------------------------------------------------------------
def _face(batch, points, outward):
    """A planar convex polygon, wound so its normal points `outward`."""
    pts = [np.asarray(p, float) for p in points]
    normal = np.cross(pts[1] - pts[0], pts[2] - pts[0])
    if np.dot(normal, outward) < 0:
        pts = pts[::-1]
    for i in range(1, len(pts) - 1):
        batch.tri(pts[0], pts[i], pts[i + 1])


def _prism(batch, place, outline, w0, w1):
    """Extrude a convex outline (u, v) between two lateral offsets; `place(u, v, w)` gives world points."""
    lo = [place(u, v, w0) for u, v in outline]
    hi = [place(u, v, w1) for u, v in outline]
    axis = unit(hi[0] - lo[0])
    _face(batch, lo, -axis)
    _face(batch, hi, axis)
    centre = np.mean(lo + hi, axis=0)
    for i in range(len(outline)):
        j = (i + 1) % len(outline)
        quad = [lo[i], lo[j], hi[j], hi[i]]
        mid = np.mean(quad, axis=0)
        _face(batch, quad, mid - centre)


def _disc(batch, place, u, v, radius, w0, w1, segments=32):
    batch.cylinder(place(u, v, w0), place(u, v, w1), radius, segments=segments)


def _arm(horn_dir, hub_w, tip_w, r):
    """Outline of a horn tapering from `hub_w` at the axis to `tip_w` at radius r along `horn_dir`."""
    d = unit(np.asarray(horn_dir, float)); n = np.array([-d[1], d[0]])
    return [tuple(n * hub_w / 2), tuple(d * r + n * tip_w / 2), tuple(d * r - n * tip_w / 2), tuple(-n * hub_w / 2)]


def _curve(points, samples=6):
    """Catmull-Rom through the points, for cable runs."""
    pts = [np.asarray(p, float) for p in points]
    pts = [pts[0]] + pts + [pts[-1]]
    out = []
    for i in range(1, len(pts) - 2):
        p0, p1, p2, p3 = pts[i - 1], pts[i], pts[i + 1], pts[i + 2]
        for k in range(samples):
            t = k / samples
            out.append(0.5 * ((2 * p1) + (-p0 + p2) * t + (2 * p0 - 5 * p1 + 4 * p2 - p3) * t * t
                              + (-p0 + 3 * p1 - 3 * p2 + p3) * t ** 3))
    out.append(pts[-2])
    return out


def _tube(batch, points, radius, segments=8):
    """A smooth swept tube through the points, capped only at its two ends."""
    pts = [np.asarray(p, float) for p in points]
    rings, last = [], None
    for i, p in enumerate(pts):
        tangent = unit(pts[min(i + 1, len(pts) - 1)] - pts[max(i - 1, 0)])
        if last is None:
            trial = np.array([1., 0., 0.]) if abs(tangent[0]) < .9 else np.array([0., 1., 0.])
            last = unit(np.cross(tangent, trial))
        u = unit(last - tangent * np.dot(last, tangent)); v = np.cross(tangent, u); last = u
        rings.append([(p + radius * (math.cos(a) * u + math.sin(a) * v), math.cos(a) * u + math.sin(a) * v)
                      for a in (2 * math.pi * k / segments for k in range(segments))])
    for a, b in zip(rings, rings[1:]):
        for k in range(segments):
            k2 = (k + 1) % segments
            batch.quad(a[k][0], a[k2][0], b[k2][0], b[k][0], normals=[a[k][1], a[k2][1], b[k2][1], b[k][1]])
    for ring, p, sign in ((rings[0], pts[0], -1), (rings[-1], pts[-1], 1)):
        tangent = unit(pts[1] - pts[0]) if sign < 0 else unit(pts[-1] - pts[-2])
        for k in range(segments):
            _face(batch, [p, ring[k][0], ring[(k + 1) % segments][0]], sign * tangent)


LUG_BOSS = 0.060                 # bearing boss radius around the axis
LUG_ROOT = ((-0.280, -0.122), (-0.160, 0.008))   # (u0, u1), (v0, v1) of the root along the boom side
LUG_EDGE = (CHEEK[1] - CHEEK[0]) / 2   # full-round edge: the lug is CHEEK[0]..CHEEK[1] thick at the boss
BOOM_AXIS_V = -0.0571            # boom (and thrust) line below the tilt axis
BOOM_SURFACE = 0.1275            # boom outer radius at the fork root


def lug_outline(samples=96):
    """Convex outline (u, v) of a fork lug: the bearing boss and a rounded root along the boom."""
    (u0, u1), (v0, v1) = LUG_ROOT
    pts = [(LUG_BOSS * math.cos(a), LUG_BOSS * math.sin(a)) for a in np.linspace(0, 2 * math.pi, 64, endpoint=False)]
    corner = 0.022
    for cu, cv in ((u0 + corner, v0 + corner), (u1 - corner, v0 + corner), (u1 - corner, v1 - corner), (u0 + corner, v1 - corner)):
        pts += [(cu + corner * math.cos(a), cv + corner * math.sin(a)) for a in np.linspace(0, 2 * math.pi, 24, endpoint=False)]
    pts = np.asarray(pts)
    out = []
    for beta in np.linspace(0, 2 * math.pi, samples, endpoint=False):      # support points by outward normal angle
        d = np.array([math.cos(beta), math.sin(beta)])
        out.append(pts[int(np.argmax(pts @ d))])
    return np.asarray(out)


def lug_inner_w(u, v):
    """Inner face of a lug: flat at the bearing (CHEEK[0]); on the boom side it follows the boom's round surface."""
    seat = np.sqrt(np.maximum(BOOM_SURFACE ** 2 - (v - BOOM_AXIS_V) ** 2, 0.08 ** 2))
    t = np.clip((u - (-0.150)) / (-0.075 - (-0.150)), 0, 1)
    t = t * t * (3 - 2 * t)
    return seat * (1 - t) + CHEEK[0] * t


def lug_outer_w(u, v):
    return lug_inner_w(u, v) + 2 * LUG_EDGE


def _smooth_rows(batch, rows):
    """Emit a grid (rows of equal-length closed rings) with smooth normals, faces outward by the volume they enclose."""
    grid = np.asarray(rows)
    r, c = grid.shape[:2]
    pos = grid.reshape(-1, 3)
    idx = np.arange(r * c).reshape(r, c)
    faces = []
    for i in range(r - 1):
        for j in range(c):
            j2 = (j + 1) % c
            faces += [(idx[i, j], idx[i, j2], idx[i + 1, j2]), (idx[i, j], idx[i + 1, j2], idx[i + 1, j])]
    faces = np.asarray(faces)
    tri = pos[faces]
    fn = np.cross(tri[:, 1] - tri[:, 0], tri[:, 2] - tri[:, 0])
    if np.einsum("ij,ij->", fn, tri[:, 0] - pos.mean(axis=0)) < 0:       # a thin curved plate has faces on both sides of its centre
        faces = faces[:, ::-1]; fn = -fn
    normals = np.zeros_like(pos)
    for k in range(3):
        np.add.at(normals, faces[:, k], fn)
    length = np.linalg.norm(normals, axis=1, keepdims=True)
    normals = np.where(length > 1e-12, normals / np.maximum(length, 1e-12), [0., 0., 1.])
    for a, b, cc in faces:
        batch.tri(pos[a], pos[b], pos[cc], normals=[normals[a], normals[b], normals[cc]])


def _rounded_lug(batch, place):
    """A fork lug with full-round edges, its inner face seated on the boom (lug_inner_w)."""
    outline = lug_outline()
    centre = outline.mean(axis=0)
    inset = centre + (outline - centre) * (1 - LUG_EDGE / np.linalg.norm(outline - centre, axis=1))[:, None]
    rows = []
    for f in np.linspace(0, 1, 6):                                   # outer face, centre outward
        uv = centre + (inset - centre) * f
        rows.append([place(u, v, lug_outer_w(u, v)) for u, v in uv])
    for a in np.linspace(0, math.pi, 9)[1:-1]:                        # the round edge
        uv = inset + (outline - inset) * math.sin(a)
        rows.append([place(u, v, lug_inner_w(u, v) + LUG_EDGE * (1 + math.cos(a))) for u, v in uv])
    for f in np.linspace(1, 0, 6):                                   # inner face back to the centre
        uv = centre + (inset - centre) * f
        rows.append([place(u, v, lug_inner_w(u, v)) for u, v in uv])
    _smooth_rows(batch, rows)


def _saddle_pad(batch, place, u0, u1, v0, v1, thickness):
    """A pad curved to the boom's round side between heights v0..v1 and stations u0..u1, with rounded ends."""
    def at(u, v, lift):
        w = math.sqrt(max(BOOM_SURFACE ** 2 - (v - BOOM_AXIS_V) ** 2, 0)) + lift
        return place(u, v, w)
    rows = []
    vs = np.linspace(v0, v1, 9)
    us = np.linspace(u0, u1, 9)
    ring = [(u, v0) for u in us[:-1]] + [(u1, v) for v in vs[:-1]] + [(u, v1) for u in us[::-1][:-1]] + [(u0, v) for v in vs[::-1][:-1]]
    ring = np.asarray(ring)
    mid = ring.mean(axis=0)
    for f, lift in ((0.0, thickness), (0.85, thickness), (0.97, thickness * 0.6), (1.0, -0.002), (0.85, -0.002), (0.0, -0.002)):
        rows.append([at(*(mid + (q - mid) * f), lift) for q in ring])
    _smooth_rows(batch, rows)


def add_tilt_joint(doc, binary, side, pivot, parent, inv, mats, scale, frame, frame_inv):
    """Draw one side's joint. `side` 'L' or 'R'; `parent` the tilting hinge node and `inv` its world-to-local;
    `frame` the static airframe node the fixed parts hang under (so the batcher merges them with the airframe's
    own parts) and `frame_inv` its world-to-local. Returns the two actuator link specs (main outboard, standby).

    Finishes are the palette's own (brushed steel fittings, graphite actuators and cables) so the static batch
    absorbs them; only the actuator rods are chrome. Each actuator is two moving parts: the body on its trunnion,
    and the rod with its eye on the horn pin, sliding inside the screw tube (telescoping, never stretched)."""
    out = -1.0 if side == 'L' else 1.0
    pivot = np.asarray(pivot, float)
    kin = kinematics(scale)
    horn, fixed, r = kin['horn'], kin['fixed'], kin['radius']

    def place(u, v, w):
        return pivot + np.array([u, v, out * w])

    # -- fixed: the boom-end fork, bearings and stops -------------------------------------------------------------
    fork = MeshBatch()
    for sign in (1.0, -1.0):
        pl = (lambda s: (lambda u, v, w: place(u, v, s * w)))(sign)
        _rounded_lug(fork, pl)                                                     # boss + root, seated on the boom
        fork.cylinder(pl(0.0, LUG_BOSS - 0.002, 0.139), pl(0.0, LUG_BOSS + 0.006, 0.139), 0.0035, segments=12)  # grease fitting
    fork.write(doc, binary, f"KP2A_{side}_tilt_fork", mats['steel'], parent=frame, world_to_local=frame_inv)
    hardware = MeshBatch()
    for sign in (1.0, -1.0):
        pl = (lambda s: (lambda u, v, w: place(u, v, s * w)))(sign)
        for u in (-0.262, -0.222, -0.182):
            for v in (-0.104, -0.010):
                face = float(lug_outer_w(u, v))
                _disc(hardware, pl, u, v, 0.0062, face - 0.001, face + 0.003, segments=6)
        for k in range(6):
            a = math.radians(30 + 60 * k)
            _disc(hardware, pl, 0.036 * math.cos(a), 0.036 * math.sin(a), 0.0045, CHEEK[1], CHEEK[1] + 0.0025, segments=6)
        hardware.torus(pl(0.0, 0.0, CHEEK[1] + 0.0016), [0, 0, 1], 0.0265, 0.0032, segments=28, rings=4)
    hardware.write(doc, binary, f"KP2A_{side}_tilt_fork_fasteners", mats['steel'], parent=frame, world_to_local=frame_inv)
    races = MeshBatch()
    for sign in (1.0, -1.0):
        pl = (lambda s: (lambda u, v, w: place(u, v, s * w)))(sign)
        _disc(races, pl, 0.0, 0.0, 0.0209, CHEEK[0] - FACE_EPS, CHEEK[1] + 0.0008, segments=40)
    races.write(doc, binary, f"KP2A_{side}_tilt_bearings", mats['graphite'], parent=frame, world_to_local=frame_inv)
    stops, pads = MeshBatch(), MeshBatch()
    for sign in (1.0, -1.0):
        pl = (lambda s: (lambda u, v, w: place(u, v, s * w)))(sign)
        for deg in (204.5, 357.0):
            u, v = 0.054 * math.cos(math.radians(deg)), 0.054 * math.sin(math.radians(deg))
            _disc(stops, pl, u, v, 0.0090, CHEEK[1], CHEEK[1] + 0.008, segments=20)
            _disc(pads, pl, u, v, 0.0072, CHEEK[1] + 0.008, CHEEK[1] + 0.012, segments=20)
    stops.write(doc, binary, f"KP2A_{side}_tilt_stops", mats['steel'], parent=frame, world_to_local=frame_inv)
    pads.write(doc, binary, f"KP2A_{side}_tilt_stop_pads", mats['graphite'], parent=frame, world_to_local=frame_inv)
    # Dual-channel RVDT on the outboard spindle end, held from turning by an arm to a post on the fork.
    sensor = MeshBatch()
    sensor.cylinder(place(0, 0, SPINDLE_END), place(0, 0, 0.205), 0.016, segments=28)
    sensor.cylinder(place(0, 0, 0.205), place(0, 0, 0.209), 0.012, segments=28)
    sensor.cylinder(place(0, 0.014, 0.196), place(0, 0.024, 0.196), 0.0045, segments=12)       # connector
    sensor.box(place(0, 0.030, 0.191), (0.008, 0.026, 0.005))                                  # anti-rotation arm
    sensor.cylinder(place(0, 0.040, CHEEK[1]), place(0, 0.040, 0.194), 0.0045, segments=12)    # its post
    sensor.write(doc, binary, f"KP2A_{side}_tilt_rvdt", mats['steel'], parent=frame, world_to_local=frame_inv)

    # -- tilting: spindle, washers, horns and the pins the actuators drive ---------------------------------------
    spindle = MeshBatch()
    spindle.cylinder(place(0, 0, -SPINDLE_END), place(0, 0, SPINDLE_END), 0.0139, segments=36)
    for sign in (1.0, -1.0):
        spindle.cylinder(place(0, 0, sign * COVER), place(0, 0, sign * CHEEK[0]), 0.022, segments=36)      # thrust washers
        spindle.cylinder(place(0, 0, sign * CHEEK[1]), place(0, 0, sign * HORN[0]), 0.022, segments=36)
        spindle.cylinder(place(0, 0, sign * (HORN[1] + 0.001)), place(0, 0, sign * (HORN[1] + 0.010)), 0.0190, segments=6)  # nut
    spindle.write(doc, binary, f"KP2A_{side}_tilt_spindle", mats['steel'], parent=parent, world_to_local=inv)
    horns = MeshBatch()
    for sign in (1.0, -1.0):
        pl = (lambda s: (lambda u, v, w: place(u, v, s * w)))(sign)
        _prism(horns, pl, _arm(horn, 0.044, 0.032, r), HORN[0], HORN[1])
        _disc(horns, pl, 0.0, 0.0, 0.026, HORN[0], HORN[1], segments=40)
        _disc(horns, pl, horn[0], horn[1], 0.017, HORN[0], HORN[1], segments=28)
    horns.write(doc, binary, f"KP2A_{side}_tilt_horns", mats['steel'], parent=parent, world_to_local=inv)
    pins = MeshBatch()
    for sign in (1.0, -1.0):
        pl = (lambda s: (lambda u, v, w: place(u, v, s * w)))(sign)
        _disc(pins, pl, horn[0], horn[1], 0.0078, HORN[0], EYE + EYE_HALF + 0.003, segments=20)
        _disc(pins, pl, horn[0], horn[1], 0.0125, EYE + EYE_HALF + 0.001, EYE + EYE_HALF + 0.007, segments=6)
    pins.write(doc, binary, f"KP2A_{side}_tilt_horn_pins", mats['steel'], parent=parent, world_to_local=inv)
    gland = MeshBatch()
    gland.cylinder(place(0, 0, -(HORN[1] + 0.011)), place(0, 0, -(SPINDLE_END + 0.004)), 0.0120, segments=24)
    gland.write(doc, binary, f"KP2A_{side}_tilt_cable_gland", mats['steel'], parent=parent, world_to_local=inv)

    # -- fixed: the HV feed into the hollow spindle and the actuator trunnions --------------------------------------
    feed, signal = MeshBatch(), MeshBatch()
    start = SPINDLE_END + 0.004
    for dv, radius, batch in ((0.0, 0.0035, feed), (0.0075, 0.0035, feed), (-0.0068, 0.0024, signal)):
        path = [(0.0, dv * 0.3, start), (0.0, dv * 0.6, start + 0.010), (-0.030, 0.026 + dv, start + 0.014),
                (-0.100, 0.044 + dv, start + 0.006), (-0.170, 0.040 + dv, 0.160), (-0.205, 0.034 + dv, BOOM_WALL + 0.006),
                (-0.215, 0.032 + dv, BOOM_WALL - 0.004)]
        _tube(batch, _curve([place(u, v, -w) for u, v, w in path], samples=4), radius, segments=8)
    feed.write(doc, binary, f"KP2A_{side}_tilt_hv_cables", mats['graphite'], parent=frame, world_to_local=frame_inv)
    signal.write(doc, binary, f"KP2A_{side}_tilt_signal_cable", mats['graphite'], parent=frame, world_to_local=frame_inv)
    grommet = MeshBatch()
    grommet.torus(place(-0.215, 0.034, -(BOOM_WALL + 0.001)), [0, 0, 1], 0.012, 0.0028, segments=28, rings=6)
    grommet.write(doc, binary, f"KP2A_{side}_tilt_cable_grommet", mats['graphite'], parent=frame, world_to_local=frame_inv)

    links = []
    for name, sign in (("main", 1.0), ("standby", -1.0)):
        w = sign * EYE
        bracket = MeshBatch()
        fu, fv = fixed
        ws = lambda x: sign * x
        _saddle_pad(bracket, lambda u, v, x: place(u, v, sign * x), fu - 0.050, fu + 0.050, fv - 0.040, fv + 0.040, 0.006)
        seat = math.sqrt(max(BOOM_SURFACE ** 2 - (fv - BOOM_AXIS_V) ** 2, 0))
        bracket.box(place(fu, fv - 0.006, ws((seat + 0.163) / 2)), (0.060, 0.044, 0.163 - seat))   # web to the ears
        for ear0, ear1 in ((EYE - 0.023, EYE - EYE_HALF - 0.001), (EYE + EYE_HALF + 0.001, EYE + 0.023)):
            _disc(bracket, lambda u, v, x: place(u, v, sign * x), fu, fv, 0.017, ear0, ear1, segments=28)
            bracket.box(place(fu, fv - 0.020, ws((ear0 + ear1) / 2)), (0.034, 0.040, ear1 - ear0))
        bracket.box(place(fu, fv - 0.034, ws((EYE - 0.023 + EYE + 0.023) / 2)), (0.034, 0.012, 0.046))   # bridge below the eye
        for du, dv in ((-0.038, -0.028), (0.038, -0.028), (-0.038, 0.028), (0.038, 0.028)):
            pad = math.sqrt(max(BOOM_SURFACE ** 2 - (fv + dv - BOOM_AXIS_V) ** 2, 0)) + 0.006
            _disc(bracket, lambda u, v, x: place(u, v, sign * x), fu + du, fv + dv, 0.0050,
                  pad - 0.001, pad + 0.0025, segments=6)
        bracket.write(doc, binary, f"KP2A_{side}_ema_{name}_trunnion", mats['steel'], parent=frame, world_to_local=frame_inv)
        tpin = MeshBatch()
        _disc(tpin, lambda u, v, x: place(u, v, sign * x), fu, fv, 0.0078, EYE - 0.025, EYE + 0.025, segments=20)
        _disc(tpin, lambda u, v, x: place(u, v, sign * x), fu, fv, 0.0120, EYE + 0.025, EYE + 0.029, segments=6)
        tpin.write(doc, binary, f"KP2A_{side}_ema_{name}_trunnion_pin", mats['steel'], parent=frame, world_to_local=frame_inv)

        spec = {"id": f"{side}_{name}", "side": side, "style": "ema",
                "fixed": place(fu, fv, w).tolist(), "moving_at_cruise": place(horn[0], horn[1], w).tolist(),
                "pivot": pivot.tolist(), "tilt_sign": 1,
                "barrel_node": f"KP2A_{side}_ema_{name}_body", "piston_node": f"KP2A_{side}_ema_{name}_rod",
                "rod_length": ROD_LENGTH, "tube": list(TUBE)}
        ends = link_endpoints(spec, 90)
        body = MeshBatch()                       # local: origin at the trunnion pin, +Y toward the horn
        body.cylinder([0, 0, -EYE_HALF], [0, 0, EYE_HALF], 0.016, segments=28)
        body.box([0, 0.024, 0], (0.022, 0.026, 0.018))
        body.box([0.016, 0.060, 0], (0.074, 0.050, 0.042))
        body.cylinder([0, 0.085, 0], [0, 0.236, 0], 0.0195, segments=32)
        body.cylinder([0, 0.232, 0], [0, 0.244, 0], 0.022, segments=32)
        # The motor beside the screw, its fins, connector and lead, and the rod wiper are one mesh with the body:
        # one draw for the part the map moves.
        body.cylinder([0.040, 0.088, 0], [0.040, 0.200, 0], 0.0168, segments=24)
        body.cylinder([0.040, 0.200, 0], [0.040, 0.205, 0], 0.0155, segments=24)
        for y in np.linspace(0.110, 0.182, 4):
            body.torus([0.040, y, 0], [0, 1, 0], 0.0168, 0.0012, segments=24, rings=4)
        body.cylinder([0.0568, 0.190, 0], [0.0640, 0.190, 0], 0.0045, segments=12)
        _tube(body, _curve([[0.064, 0.190, 0], [0.066, 0.150, 0.004], [0.050, 0.060, 0.010],
                            [0.024, 0.016, 0.014], [0.006, 0.0, 0.016]], samples=4), 0.0024, segments=6)
        body.cylinder([0, 0.244, 0], [0, 0.2475, 0], 0.0115, segments=28)
        body.write(doc, binary, spec["barrel_node"], mats['graphite'], matrix=rigid_matrix(ends["fixed"], ends["direction"]))
        rod = MeshBatch()                        # local: origin at the horn pin, +Y back into the body
        rod.cylinder([0, 0, -EYE_HALF], [0, 0, EYE_HALF], 0.016, segments=28)
        rod.cylinder([0, 0.012, 0], [0, 0.031, 0], 0.0089, segments=20)
        rod.cylinder([0, 0.022, 0], [0, 0.030, 0], 0.0125, segments=6)
        rod.cylinder([0, 0.030, 0], [0, spec["rod_length"], 0], 0.0089, segments=24)
        rod.write(doc, binary, spec["piston_node"], mats['chrome'], matrix=rigid_matrix(ends["moving"], -ends["direction"]))
        # Harness from the motor, crossing the trunnion near its pin, into the boom.
        harness = MeshBatch()
        _tube(harness, _curve([place(fu + 0.004, fv + 0.008, sign * (EYE - 0.016)),
                               place(fu - 0.010, fv + 0.030, sign * (EYE - 0.030)),
                               place(fu - 0.030, fv + 0.040, sign * (BOOM_WALL + 0.010)),
                               place(fu - 0.042, fv + 0.040, sign * (BOOM_WALL - 0.004))], samples=4), 0.0024, segments=6)
        harness.write(doc, binary, f"KP2A_{side}_ema_{name}_harness", mats['graphite'], parent=frame, world_to_local=frame_inv)
        links.append(spec)
    return links
