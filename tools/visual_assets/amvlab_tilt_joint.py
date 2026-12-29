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

The parts themselves are modelled in Blender (blender/amvlab_evtol_parts.py, 2026-12-29: the fork forged onto the boom's
end fitting, bearings with retainers, pocketed titanium yoke, horn, trunnion bracket, feeders through the bore) on the
layout below, once each, and placed at the eight joints by build_amvlab_airframe.py.

Visual engineering, not a certified design: the numbers size what is drawn and are recorded with it in asset.json
(flight_visual.rotors.tilt.joint). Lengths here are drawn metres; the geometry module's `M` turns them into file units.
"""
from __future__ import annotations

import math

import numpy as np

import amvlab_airframe_geometry as G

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
COVER = .079                     # half width of the nacelle's tang
HORN = (.150, .165)              # the horn's plane, outside the boom's wall
HORN_M = .170
HORN_DEG = 215.0                 # the horn's direction in cruise (searched, see kinematics())
FIXED_M = (-.610, -.010)         # the actuator's trunnion (searched)
EYE = .188                       # the actuator's plane
EYE_HALF = .012
SPINDLE = (-.150, .176)          # spindle ends: inboard (the RVDT) and outboard (the nut)
TUBE = (.080, .433)              # the screw tube along the actuator body, from its trunnion pin
ROD_RADIUS = .0135
ROD_LENGTH = .388                # the rod, eye to inner end: inside the tube over the whole stroke
EMA_DEAD = .235                  # pin to pin at full retraction minus stroke
BOOM_END = .129                  # the boom's closed end (its machined end fitting), behind the axis

# What the machined parts are finished in: linear colour, metalness, roughness and, for a lamp, how brightly it glows.
# Every exterior part that is not paint, glass or blade draws from this one palette (build_amvlab_airframe.py), so a
# joint of a dozen finishes is one draw.
FINISHES = {
    'anodised': ((.115, .122, .132), .80, .38),         # hard-anodised 7075 forgings: fork, horn, trunnion bracket
    'titanium': ((.300, .285, .262), 1.0, .36),         # nacelle yoke
    'steel': ((.500, .510, .525), 1.0, .27),            # spindle, pins, nuts, bolts
    'alloy': ((.420, .435, .450), .95, .34),            # clear-anodised covers, retainers, rims
    'bearing': ((.090, .078, .060), .55, .42),          # PTFE-lined races and thrust washers
    'chrome': ((.780, .785, .795), 1.0, .08),           # actuator rod, nose strut piston
    'graphite': ((.034, .037, .042), .35, .44),         # motor and actuator housings
    'spinner': ((.048, .053, .060), .45, .30),
    'rubber': ((.013, .013, .014), 0., .78),            # seals, grommets, boots
    'tyre': ((.022, .023, .024), 0., .88),
    'cable': ((.640, .150, .012), 0., .48),             # high-voltage orange
    'marking': ((.700, .420, .020), 0., .45),
    'jamb': ((.075, .080, .086), .10, .55),             # primed structure in door reveals and coves
    'void': ((.007, .0075, .008), 0., .85),             # recesses, panel gaps
    'lens': ((.180, .190, .200), .90, .16),             # lamp reflectors
    'lamp_red': ((.560, .012, .010), 0., .12, .30),
    'lamp_green': ((.008, .420, .110), 0., .12, .30),
    'lamp_white': ((.820, .800, .740), 0., .14, .45),
}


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


def link(index) -> dict:
    """The record of joint `index`'s actuator (flight_visual.rotors.tilt.links): its pins in the scene at cruise, the
    nodes rotor_linkage.js poses, and how the rod runs in its tube."""
    place, *_ = frame(index)
    hu, hv = horn_at(90)
    trunnion, pin = place(*FIXED_M, EYE), place(hu, hv, EYE)
    return {"id": f"{index}", "side": f"{index}", "style": "ema",
            "fixed": [round(float(v), 6) for v in trunnion], "moving_at_cruise": [round(float(v), 6) for v in pin],
            "pivot": [round(float(v), 6) for v in G.HINGES[index]], "tilt_sign": 1,
            "barrel_node": f"AMV_tilt_{index}_ema_body", "piston_node": f"AMV_tilt_{index}_ema_rod",
            "rod_length": round(ROD_LENGTH * G.M, 6), "tube": [round(TUBE[0] * G.M, 6), round(TUBE[1] * G.M, 6)]}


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
