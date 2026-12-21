"""AMVLab tilt joints: eight nacelles, each on a boom-end fork with a hollow spindle, a crank horn and a ball-screw
actuator (2026-12-16; user: "저 틸트하는쪽 설계를 잘 해야겠다").

What it replaces: the acquired model turned each propeller on a point at a bare tube end. Nothing carried the hinge,
nothing drove it, and the motor cone did not even turn with the propeller on two of the eight.

Design basis
- Loads: physics package amvlab_tiltrotor_uam/0.1.0 (3,200 kg, eight rotors D 3.115 m, 1,450 rpm at most, every
  nacelle tilting 0-90 deg at 7 deg/s). The thrust line passes through the tilt axis, so thrust alone puts no moment
  on the hinge; the nacelle's weight in cruise and the rotor's gyroscopic moment under roll and yaw rates dominate.
  design_loads() sums them per regime; the largest limit hinge moment, rounded up, is the design limit and 1.5 times
  it the ultimate.
- Load path: nacelle tang -> Ti-6Al-4V hollow spindle (OD 60 / ID 40 mm; the HV feeders pass through its bore) ->
  two PTFE-lined spherical plain bearings (bore 60 mm) in a machined 7075 fork that is the boom's end -> boom.
- Actuation: one ball-screw EMA per joint with two motors on the screw (each able to hold the limit moment alone)
  and a power-off brake, on the boom's outboard side. It drives a 0.17 m crank horn keyed to the spindle's outboard
  end. The horn angle and the trunnion were searched (kinematics()) so the lever arm stays at least 0.70 of the horn
  over 0-90 deg: 0.12 m at either end of travel, 0.17 m at mid tilt. 0.48-0.72 m pin to pin, 0.24 m stroke.
- A dual-channel RVDT on the inboard spindle end reads the tilt.
- The nacelle narrows to a 0.16 m wide tang for 0.13 m round the axis so it turns between the fork's lugs and clears
  the boom's end at any tilt; the pod widens to its motor beyond that.
- Front nacelles are pullers that swing up; rear nacelles are pushers that swing down (the same turn about the same
  axis): every rear joint is the front one turned half round about its tilt axis, so its actuator sits ahead of the
  pivot, under the wing's trailing edge.

Visual engineering, not a certified design: the numbers size what is drawn and are recorded with it in asset.json
(flight_visual.rotors.tilt.joint). Lengths here are drawn metres; the geometry module's `M` turns them into file units.
"""
from __future__ import annotations

import math

import numpy as np

import amvlab_airframe_geometry as G
from amvlab_airframe_geometry import Mesh

G0 = 9.80665
# ---- design inputs (SI) -----------------------------------------------------------------------------------------
MASS_KG = 3200.0                 # amvlab_tiltrotor_config.hpp
ROTOR_COUNT = 8
ROTOR_DIAMETER_M = 3.115         # the drawn propeller, which the flight model flies since 2026-12-17
ROTOR_RPM = 1450.0               # its max_rpm
TILT_RATE_DPS = 7.0
THRUST_FACTOR = 1.6              # most thrust one rotor gives / its hover share (control + manoeuvre)
NACELLE_MASS_KG = 78.0           # motor 28, inverter 9, propeller, hub and pitch change 30, housing 11 (estimate)
NACELLE_CG_M = .28               # along the rotor axis from the tilt axis
ROTOR_INERTIA_KGM2 = 9.5         # five composite blades about 4.5 kg each, plus hub
LOAD_FACTOR = 2.5                # limit, on the nacelle's weight
HOVER_ROLL_RATE = .6             # rad/s, limit
CRUISE_YAW_RATE = .3             # rad/s, limit
PITCH_RATE = .5                  # rad/s, limit (gyroscopic couple on the bearings)
AERO_MOMENT_KNM = {'hover': .30, 'transition': .50, 'cruise': .20}      # unsteady rotor hub moment allowance
ULTIMATE = 1.5
SCREW_ROOT_MM, SCREW_LEAD_MM = 27.0, 5.0       # 32 x 5 ball screw
SPINDLE_OD_MM, SPINDLE_ID_MM = 60.0, 40.0
TI_FTU, TI_FSU = 900.0, 550.0    # Ti-6Al-4V, MPa
STEEL_E = 205000.0               # MPa
BEARING_C0_KN = 380.0            # PTFE-lined spherical plain bearing, bore 60 mm, static rating (catalogue class)

# ---- layout (drawn metres): u along the nacelle in cruise, v up, w outboard from the boom's centre plane -----------
BOSS = .062                      # bearing boss radius round the axis
LUG = (.086, .127)               # inner and outer faces of each fork lug (inside the boom's round side)
LUG_ROOT = ((-.150, -.050), (-.075, .075))      # (u0, u1), (v0, v1): where the lug grows out of the boom's end
COVER = .079                     # half width of the nacelle's tang
HORN = (.150, .165)              # the horn's plane, outside the boom's wall
HORN_M = .170
HORN_DEG = 215.0                 # the horn's direction in cruise (searched, see kinematics())
FIXED_M = (-.610, -.010)         # the actuator's trunnion (searched)
EYE = .188                       # the actuator's plane
EYE_HALF = .012
SPINDLE = (-.150, .176)          # spindle ends: inboard (the RVDT) and outboard (the nut)
TUBE = (.080, .433)              # the screw tube along the actuator body, from its trunnion pin
ROD_LENGTH = .388                # the rod, eye to inner end: inside the tube over the whole stroke
EMA_DEAD = .235                  # pin to pin at full retraction minus stroke
BOOM_END = .129                  # the boom's closed end, behind the axis


def design_loads(arms_m: dict, longest_m: float, bearing_spacing_m: float = 2 * (LUG[0] + LUG[1]) / 2) -> dict:
    """Limit and ultimate loads on one tilt joint and the margins of what is drawn."""
    weight_n = MASS_KG * G0
    hover_share = weight_n / ROTOR_COUNT
    thrust = {'hover': THRUST_FACTOR * hover_share, 'transition': 1.3 * hover_share, 'cruise': .23 * hover_share}
    omega = ROTOR_RPM * 2 * math.pi / 60
    h = ROTOR_INERTIA_KGM2 * omega
    nacelle_n = NACELLE_MASS_KG * G0 * LOAD_FACTOR
    weight_arm = {'hover': .05, 'transition': NACELLE_CG_M * math.cos(math.radians(45)), 'cruise': NACELLE_CG_M}
    gyro = {'hover': h * HOVER_ROLL_RATE, 'transition': h * .45, 'cruise': h * CRUISE_YAW_RATE}
    hinge = {}
    for regime in ('hover', 'transition', 'cruise'):
        parts = {'thrust': 0.0, 'weight': nacelle_n * weight_arm[regime] / 1000, 'gyroscopic': gyro[regime] / 1000,
                 'aerodynamic': AERO_MOMENT_KNM[regime]}
        hinge[regime] = {'parts_kNm': {k: round(v, 3) for k, v in parts.items()}, 'limit_kNm': round(sum(parts.values()), 3)}
    limit = math.ceil(max(v['limit_kNm'] for v in hinge.values()) * 10) / 10
    ultimate = ULTIMATE * limit
    force = {r: hinge[r]['limit_kNm'] / arms_m[r] for r in hinge}
    f_limit = max(force.values())
    torque_nm = (thrust['hover'] ** 1.5 / math.sqrt(2 * 1.225 * math.pi * (ROTOR_DIAMETER_M / 2) ** 2) / .75) / omega
    radial_kn = (thrust['hover'] + nacelle_n) / 2 / 1000 + (torque_nm + h * PITCH_RATE) / bearing_spacing_m / 1000
    od, idd = SPINDLE_OD_MM, SPINDLE_ID_MM
    z = math.pi * (od ** 4 - idd ** 4) / (32 * od)
    j = math.pi * (od ** 4 - idd ** 4) / 32
    bending = ULTIMATE * (thrust['hover'] + nacelle_n) * bearing_spacing_m * 1000 / 4 / z
    torsion = ultimate * 1e6 * (od / 2) / j
    i_root = math.pi * SCREW_ROOT_MM ** 4 / 64
    buckling_kn = math.pi ** 2 * STEEL_E * i_root / (longest_m * 1000) ** 2 / 1000
    stroke_rate = TILT_RATE_DPS * math.pi / 180 * max(arms_m.values())          # m/s at the widest arm
    return {
        'basis': 'amvlab_tiltrotor_uam 3,200 kg, eight rotors D 3.115 m at up to 1,450 rpm, tilt 0-90 deg at 7 deg/s; '
                 'pivot on the thrust line; drawn at the record size (15.8 m)',
        'thrust_offset_m': 0.0,
        'rotor_angular_momentum_Nms': round(h),
        'hinge_moment': hinge,
        'design_limit_kNm': limit, 'design_ultimate_kNm': round(ultimate, 2),
        'actuator': {'type': 'ball-screw EMA, two motors on one screw, power-off brake', 'arms_m': {k: round(v, 3) for k, v in arms_m.items()},
                     'limit_force_kN': round(f_limit, 1), 'ultimate_force_kN': round(ULTIMATE * f_limit, 1),
                     'each_motor_holds_full_load': True, 'screw': '32 x 5 mm ball screw',
                     'stroke_m': round(kinematics()['stroke'], 3), 'speed_mm_s_at_7_deg_s': round(stroke_rate * 1000, 1),
                     'buckling_kN_at_full_extension': round(buckling_kn, 1),
                     'buckling_margin': round(buckling_kn / (ULTIMATE * f_limit) - 1, 2)},
        'bearing': {'type': 'PTFE-lined spherical plain, bore 60 mm', 'limit_radial_kN': round(radial_kn, 1),
                    'static_rating_kN': BEARING_C0_KN},
        'spindle': {'section': 'Ti-6Al-4V tube OD 60 / ID 40 mm', 'ultimate_bending_MPa': round(bending),
                    'ultimate_torsion_MPa': round(torsion),
                    'margin_bending': round(TI_FTU / bending - 1, 2), 'margin_torsion': round(TI_FSU / torsion - 1, 2)},
        'note': 'Visual engineering estimate sized from the physics package; not a certified design.',
    }


def horn_at(tilt_deg):
    """The horn pin (u, v) at a tilt (0 hover, 90 cruise) in the front joint's frame."""
    a = math.radians(HORN_DEG + 90 - tilt_deg)
    return np.array([HORN_M * math.cos(a), HORN_M * math.sin(a)])


def kinematics() -> dict:
    """Pin-to-pin length and lever arm over the tilt range (metres)."""
    fixed = np.array(FIXED_M)
    lengths, arms = [], []
    for tilt in range(91):
        d = horn_at(tilt) - fixed
        length = float(np.linalg.norm(d))
        lengths.append(length)
        arms.append(abs(fixed[0] * d[1] - fixed[1] * d[0]) / length)
    stroke = max(lengths) - min(lengths)
    if min(arms) < .69 * HORN_M:
        raise ValueError('AMVLab tilt horn loses its lever arm')
    if min(lengths) < EMA_DEAD + stroke - 1e-6:
        raise ValueError('AMVLab tilt actuator cannot retract that short')
    if max(lengths) - ROD_LENGTH > TUBE[1] or min(lengths) - ROD_LENGTH < TUBE[0]:
        raise ValueError('the actuator rod leaves its tube')
    return {'stroke': stroke, 'lengths': lengths, 'arms': arms,
            'arms_m': {'hover': arms[0], 'transition': arms[45], 'cruise': arms[90]}}


# ---- placing a joint ----------------------------------------------------------------------------------------------
def frame(index):
    """place(u, v, w) -> scene point for joint `index`: front joints as drawn, rear joints turned half round about the
    tilt axis (u aft, v down), w outboard."""
    pivot = np.array(G.HINGES[index])
    front = index in G.FRONT
    along = np.array([1., 0, 0]) if front else np.array([-1., 0, 0])
    up = np.array([0., 1., 0]) if front else np.array([0., -1., 0])
    out = np.array([0., 0., 1. if pivot[2] > 0 else -1.])

    def place(u, v, w):
        return pivot + (np.asarray(u, float)[..., None] * along + np.asarray(v, float)[..., None] * up
                        + np.asarray(w, float)[..., None] * out) * G.M
    return place, along, up, out


def cylinder(place, u, v, radius, w0, w1, segments=24):
    """A capped cylinder across the joint (along w), crisp at its rims."""
    a = np.linspace(0, 2 * math.pi, segments + 1)
    ring = lambda w: place(u + radius * np.cos(a), v + radius * np.sin(a), np.full_like(a, w))
    P = np.stack([ring(w0), ring(w1)])
    P[:, -1] = P[:, 0]
    side = G.grid(P, outward=place(u, v, (w0 + w1) / 2), closed_v=True)
    axis = place(u, v, w1) - place(u, v, w0)
    return Mesh.join([side, G.fan(P[0, :-1], -axis), G.fan(P[1, :-1], axis)])


def prism(place, outline, w0, w1):
    """A convex outline (u, v) extruded across the joint between w0 and w1."""
    o = np.vstack((outline, outline[:1]))
    P = np.stack([place(o[:, 0], o[:, 1], np.full(len(o), w)) for w in (w0, w1)])
    centre = place(*np.mean(outline, axis=0), (w0 + w1) / 2)
    side = G.grid(P, outward=centre, closed_v=True)
    axis = place(0, 0, w1) - place(0, 0, w0)
    return Mesh.join([side, G.fan(P[0, :-1], -axis), G.fan(P[1, :-1], axis)])


def _hull(points):
    """Convex hull (counter-clockwise) of 2D points."""
    pts = sorted(map(tuple, np.round(points, 9)))
    def half(seq):
        out = []
        for p in seq:
            while len(out) >= 2 and (out[-1][0] - out[-2][0]) * (p[1] - out[-2][1]) - (out[-1][1] - out[-2][1]) * (p[0] - out[-2][0]) <= 0:
                out.pop()
            out.append(p)
        return out
    lower, upper = half(pts), half(pts[::-1])
    return np.array(lower[:-1] + upper[:-1])


def lug_outline():
    a = np.linspace(0, 2 * math.pi, 48, endpoint=False)
    pts = [np.column_stack((BOSS * np.cos(a), BOSS * np.sin(a)))]
    (u0, u1), (v0, v1) = LUG_ROOT
    c = .022
    b = np.linspace(0, 2 * math.pi, 16, endpoint=False)
    for cu, cv in ((u0 + c, v0 + c), (u1 - c, v0 + c), (u1 - c, v1 - c), (u0 + c, v1 - c)):
        pts.append(np.column_stack((cu + c * np.cos(b), cv + c * np.sin(b))))
    return _hull(np.vstack(pts))


def horn_outline():
    h = horn_at(90)
    d = h / np.linalg.norm(h)
    n = np.array([-d[1], d[0]])
    a = np.linspace(0, 2 * math.pi, 32, endpoint=False)
    pts = [np.column_stack((.046 * np.cos(a), .046 * np.sin(a))), h + np.column_stack((.028 * np.cos(a), .028 * np.sin(a)))]
    pts.append(np.array([n * .040, -n * .040, h + n * .024, h - n * .024]))
    return _hull(np.vstack(pts))


# ---- the nacelle ------------------------------------------------------------------------------------------------
# (s along the thrust line from the axis, half width, half height, superellipse exponent), drawn metres. A tang that
# fits between the lugs for 0.13 m, then the motor pod.
NACELLE = ((0.00, .079, .075, 6.0), (.06, .079, .084, 5.5), (.12, .081, .100, 4.6), (.17, .108, .116, 3.2), (.22, .145, .142, 2.4),
           (.30, .168, .166, 2.1), (.40, .178, .177, 2.0), (.50, .174, .173, 2.0), (.58, .160, .160, 2.0))


def nacelle(index, stations=40, around=40):
    """The tilting nacelle of joint `index` in the scene frame, drawn in cruise: the tang's rounded end round the axis,
    the pod, and the lip under the spinner (front: 0.645 m ahead of the axis; rear: 0.408 m behind it)."""
    place, *_ = frame(index)
    front = index in G.FRONT
    base = ((G.HUB_FRONT if front else G.HUB_REAR) - .060) / G.M          # the spinner's base, drawn metres
    table = [row for row in NACELLE if row[0] < base - .03]
    table.append((base, .1415, .1415, 2.0))                                  # the lip, just over the spinner's base
    table = np.array(table)
    # the tang's end: a half round about the axis in side view, flat sided (between the lugs)
    back = np.linspace(-.075, 0, 9)[:-1]
    ss = np.concatenate((back, np.linspace(0, base, stations)))
    w = np.where(ss < 0, COVER, G.pchip(table[:, 0], table[:, 1], np.maximum(ss, 0)))
    h = np.where(ss < 0, np.sqrt(np.maximum(.075 ** 2 - ss ** 2, 0)), G.pchip(table[:, 0], table[:, 2], np.maximum(ss, 0)))
    n = np.where(ss < 0, 6.0, G.pchip(table[:, 0], table[:, 3], np.maximum(ss, 0)))
    a = np.linspace(0, 2 * math.pi, around + 1)
    rows = []
    for s, ww, hh, nn in zip(ss, w, h, n):
        c, sn = np.cos(a), np.sin(a)
        wz = ww * np.sign(c) * np.abs(c) ** (2 / nn)
        vy = hh * np.sign(sn) * np.abs(sn) ** (2 / nn)
        rows.append(place(np.full_like(a, s), vy, wz))
    P = np.asarray(rows)
    P[:, -1] = P[:, 0]
    body = G.grid(P, outward=place(base / 2, 0, 0), closed_v=True)
    lip = G.fan(P[-1, :-1], place(1, 0, 0) - place(0, 0, 0))
    return Mesh.join([body, lip])


# ---- one whole joint ------------------------------------------------------------------------------------------------
def joint(index, detail=1.0):
    """{'fixed': {material: Mesh}, 'tilting': {material: Mesh}, 'link': spec, 'body': {material: Mesh} (actuator, local),
    'rod': {...}} for joint `index`. Fixed parts hang on the airframe, tilting ones on the nacelle node; the actuator's
    body and rod are drawn in their own frames (origin at their pin, +Y toward the other pin)."""
    place, along, up, out = frame(index)
    seg = max(int(24 * detail), 10)
    fixed, tilting = {}, {}

    def put(where, material, mesh):
        where.setdefault(material, []).append(mesh)

    # fixed: the fork's two lugs, bearing races, the RVDT on the inboard end, the actuator's trunnion bracket and pin
    outline = lug_outline()
    for sign in (1, -1):
        w0, w1 = sorted((sign * LUG[0], sign * LUG[1]))
        put(fixed, 'fitting', prism(place, outline, w0, w1))
        face = sign * (LUG[1] + .004)
        put(fixed, 'bearing', cylinder(place, 0, 0, .040, *sorted((sign * LUG[1], face)), segments=seg))
    put(fixed, 'steel', cylinder(place, 0, 0, .032, -.176, -LUG[1] - .003, segments=seg))         # RVDT
    put(fixed, 'steel', cylinder(place, 0, .028, .006, -.168, -.150, segments=10))                # its connector
    fu, fv = FIXED_M
    ear = (EYE - EYE_HALF - .013, EYE - EYE_HALF - .001), (EYE + EYE_HALF + .001, EYE + EYE_HALF + .013)
    bracket = np.array([(fu - .045, fv - .050), (fu + .045, fv - .050), (fu + .045, fv + .030), (fu - .045, fv + .030)])
    put(fixed, 'fitting', prism(place, bracket, .140, ear[0][0]))                                  # web off the boom
    for e0, e1 in ear:
        lug = _hull(np.vstack([np.column_stack((fu + .024 * np.cos(t), fv + .024 * np.sin(t))) for t in [np.linspace(0, 2 * math.pi, 24, endpoint=False)]]
                              + [np.array([(fu - .040, fv - .050), (fu + .040, fv - .050)])]))
        put(fixed, 'fitting', prism(place, lug, e0, e1))
    put(fixed, 'steel', cylinder(place, fu, fv, .0095, ear[0][0] - .004, ear[1][1] + .004, segments=14))
    # tilting: the nacelle, the spindle with its washers and nut, the crank horn and its pin
    put(tilting, 'white', nacelle(index, max(int(40 * detail), 14), max(int(40 * detail), 16)))
    put(tilting, 'steel', cylinder(place, 0, 0, .030, SPINDLE[0], SPINDLE[1], segments=seg))
    for sign in (1, -1):
        put(tilting, 'steel', cylinder(place, 0, 0, .046, *sorted((sign * COVER, sign * (LUG[0] - .0005))), segments=seg))
    put(tilting, 'steel', cylinder(place, 0, 0, .037, HORN[1], HORN[1] + .011, segments=6))             # castellated nut
    put(tilting, 'fitting', prism(place, horn_outline(), *HORN))
    hu, hv = horn_at(90)
    put(tilting, 'steel', cylinder(place, hu, hv, .0105, HORN[0], EYE + EYE_HALF + .006, segments=14))
    put(tilting, 'steel', cylinder(place, hu, hv, .016, EYE + EYE_HALF + .006, EYE + EYE_HALF + .012, segments=6))

    # the actuator: endpoints in the scene, parts in their own frames
    trunnion = place(fu, fv, EYE)
    pin = place(hu, hv, EYE)
    spec = {"id": f"{index}", "side": f"{index}", "style": "ema",
            "fixed": [round(float(v), 6) for v in trunnion], "moving_at_cruise": [round(float(v), 6) for v in pin],
            "pivot": [round(float(v), 6) for v in G.HINGES[index]], "tilt_sign": 1,
            "barrel_node": f"AMV_tilt_{index}_ema_body", "piston_node": f"AMV_tilt_{index}_ema_rod",
            "rod_length": round(ROD_LENGTH * G.M, 6), "tube": [round(TUBE[0] * G.M, 6), round(TUBE[1] * G.M, 6)]}
    body, rod = actuator(seg)
    return {'fixed': fixed, 'tilting': tilting, 'link': spec, 'body': body, 'rod': rod}


def _local(u, v, z):
    """Actuator-local point from drawn metres: x across in the tilt plane, +Y along the actuator, z along the pins."""
    return np.array([u, v, z], float) * G.M


def actuator(segments=24):
    """Body (on the trunnion) and rod (on the horn pin) in their own frames: origin at the pin, +Y along the actuator."""
    def cyl(c0, c1, r, seg=segments):
        c0, c1 = np.asarray(c0, float), np.asarray(c1, float)
        axis = c1 - c0
        length = np.linalg.norm(axis)
        mesh = G.revolve([(0, 0), (0, r * .999), (0, r), (length, r), (length, r * .999), (length, 0)], c0, axis, seg)
        return mesh

    body = {'actuator': []}                 # one material per moving part: one draw each
    m = G.M
    body['actuator'].append(cyl(_local(0, 0, -EYE_HALF), _local(0, 0, EYE_HALF), .022 * m))                  # eye
    body['actuator'].append(cyl(_local(0, .012, 0), _local(0, .062, 0), .016 * m))                         # neck
    body['actuator'].append(cyl(_local(.012, .060, 0), _local(.012, .118, 0), .036 * m))                   # gear head
    body['actuator'].append(cyl(_local(0, TUBE[0], 0), _local(0, TUBE[1], 0), .026 * m))                   # screw tube
    body['actuator'].append(cyl(_local(.044, .100, 0), _local(.044, .262, 0), .021 * m))                   # motors
    body['actuator'].append(cyl(_local(0, TUBE[1] - .004, 0), _local(0, TUBE[1] + .006, 0), .0285 * m))    # rod wiper
    for y in (.130, .165, .200, .235):
        body['actuator'].append(cyl(_local(.044, y, 0), _local(.044, y + .006, 0), .0232 * m))            # fins
    rod = {'chrome': [cyl(_local(0, .020, 0), _local(0, ROD_LENGTH, 0), .0135 * m),
                      cyl(_local(0, 0, -EYE_HALF), _local(0, 0, EYE_HALF), .020 * m),           # rod end eye
                      cyl(_local(0, .010, 0), _local(0, .024, 0), .016 * m),
                      cyl(_local(0, .026, 0), _local(0, .036, 0), .019 * m, 6)]}                # jam nut
    return ({k: Mesh.join(v) for k, v in body.items()}, {k: Mesh.join(v) for k, v in rod.items()})


def rigid_matrix(origin, direction):
    """rotor_linkage.js rigidMatrix as a column-major 4x4: local +Y along `direction`, same side axes."""
    y = np.asarray(direction, float) / np.linalg.norm(direction)
    trial = np.array([0, 0, 1.]) if abs(y[2]) < .92 else np.array([1., 0, 0])
    x = np.cross(y, trial)
    x /= np.linalg.norm(x)
    z = np.cross(x, y)
    m = np.eye(4)
    m[:3, 0], m[:3, 1], m[:3, 2], m[:3, 3] = x, y, z, origin
    return m


def link_pose(spec, tilt_rad):
    """rotor_linkage.js linkEndpoints for an 'ema' link."""
    fixed, pivot = np.array(spec['fixed']), np.array(spec['pivot'])
    rest = np.array(spec['moving_at_cruise']) - pivot
    angle = (math.pi / 2 - min(math.pi / 2, max(0., tilt_rad))) * (-1 if spec['tilt_sign'] < 0 else 1)
    c, s = math.cos(angle), math.sin(angle)
    moving = pivot + np.array([rest[0] * c - rest[1] * s, rest[0] * s + rest[1] * c, rest[2]])
    d = moving - fixed
    return fixed, moving, d / np.linalg.norm(d), float(np.linalg.norm(d))
