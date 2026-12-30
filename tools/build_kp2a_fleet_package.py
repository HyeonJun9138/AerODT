"""Write the KP-2A fleet model's numbers from the VDT database, never by hand.

The operating day cannot afford a JSBSim plant per aircraft (ADR 20261214_kp2a_dynamics_tiers). It flies a
FastPhysics front-tiltrotor whose numbers come from the same VDT airframe the single flights use:
`models/packages/vehicles/air/vdt_kp2/1.0.0` read through `model_library.vdt_kp2`.

Writes into `models/packages/vehicles/air/kp2a_tiltrotor_uam/0.1.0/`:

- `kp2a_vdt_values.hpp`  constants the hand-written `kp2a_tiltrotor_config.hpp` applies
- `manifest.json`        package identity and the mass the binary must report
- `eta_estimation.json`  the timing assumptions of the route ETA
- `vdt_extraction.json`  every value with where it came from, the fits and their residuals

    python tools/build_kp2a_fleet_package.py           # write
    python tools/build_kp2a_fleet_package.py --check   # compare, exit 1 on a difference
"""
import argparse
import hashlib
import json
import math
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

VDT_MODEL = "kp2a_v04"
PACKAGE_ID, VERSION = "kp2a_tiltrotor_uam", "0.1.0"
TARGET = ROOT / "models/packages/vehicles/air" / PACKAGE_ID / VERSION
SLUG_FT2 = 1.3558179483314  # kg m2
G = 9.80665
RHO = 1.225
DEG = math.pi / 180

# AeroDT rules, not VDT data. Each says what it does with a VDT number and why.
RULES = {
    # Full forward tilt and the start of tilting, as multiples of the 1 g stall speed: Joby's ratios
    # (45/36 = 1.25, 13/36 = 0.36). With 1.06 and the VDT's 8 m/s the AeroDT front-tilt controller tilted
    # faster than this heavily loaded wing (124 kg/m2) builds lift, could not find a trim with control reserve
    # after rotor-supported corners and held the tilt for minutes (ADR 20261214_kp2a_dynamics_tiers).
    "full_tilt_margin": 1.25,
    "transition_start_stall_ratio": 0.36,
    "forward_speed_ratio": 1.0909,  # fixed-wing forward speed / stall speed, as representative1600 (41.15/37.72)
    "wing_turn_margin": 1.10,     # wing-borne turns from 10 % above the 1 g stall speed
    "lift_fit_deg": (-4.0, None),  # lift line fitted from -4 deg up to the table's maximum
    # Level wing-borne speeds fitted for drag: from 1.15 x stall (the day's 47.3 m/s climb legs) to 68 m/s
    # (it cruises at 66.9). Fitted from full tilt instead, the lower incidence drag left the front-tilt
    # controller's corridor turns trimming at the wing's attached-flow edge and holding the tilt.
    "drag_fit_mps": (1.15, 68),
    # Simplifications of the fleet tier, each recorded beside the VDT value it replaces:
    # the rotor hubs at the CG height (VDT: 1.04 m above it), and front_tiltrotor 0.2.0's control surfaces
    # (the VDT ruddervator and aileron power made the controller's trim saturate them in transition).
    "hub_height": "cg",
    "control_surfaces": "front_tiltrotor_uam/0.2.0",
}


def sha256(path):
    return hashlib.sha256(Path(path).read_bytes()).hexdigest()


def body_inertia(identifier):
    """The body-axis inertia matrix JSBSim integrates the VDT airframe with (FRD, kg m2)."""
    from jsbsim import FGFDMExec
    from models.vdt_kp2 import PACKAGE
    fdm = FGFDMExec(str(PACKAGE))
    fdm.set_debug_level(0)
    fdm["vdt/reference-shift-chords"] = 0.0
    if not fdm.load_model(identifier):
        raise RuntimeError("VDT 기체를 불러오지 못했습니다.")
    fdm["ic/h-agl-ft"] = 100.0
    fdm.run_ic()
    matrix = fdm.get_mass_balance().get_J()
    return [[round(float(matrix[i, j]) * SLUG_FT2, 4) for j in range(3)] for i in range(3)]


def fit_line(xs, ys, weights=None):
    weights = weights or [1.0] * len(xs)
    sw = sum(weights)
    mx = sum(w * x for w, x in zip(weights, xs)) / sw
    my = sum(w * y for w, y in zip(weights, ys)) / sw
    sxx = sum(w * (x - mx) ** 2 for w, x in zip(weights, xs))
    sxy = sum(w * (x - mx) * (y - my) for w, x, y in zip(weights, xs, ys))
    slope = sxy / sxx
    return slope, my - slope * mx


def extract():
    from models.vdt_kp2 import PACKAGE, REAR_MOTOR_SCHEDULE, definition
    from engine.simulation.vdt_electric import Battery, ElectricDrive

    m = definition(VDT_MODEL)
    p = m.profile
    cl, cd = m.tables["CL"], m.tables["CD"]
    mass, area, span = m.mass, m.area, m.span
    weight = mass * G

    # Lift: one straight line through the table's maximum (its incidence and value), fitted below it, so the
    # FastPhysics wing stalls where and as high as the VDT wing does. A line fitted to the linear range alone
    # stalled 4 deg early and left the wing at its limit on the 47 m/s climb legs of the day.
    peak_deg = max(range(-10, 26), key=lambda a: cl(a, 0.0))
    cl_max = cl(peak_deg, 0.0)
    lo = RULES["lift_fit_deg"][0]
    alphas = [lo + i for i in range(int(peak_deg - lo) + 1)]
    dx = [(a - peak_deg) * DEG for a in alphas]
    slope = sum(x * (cl(a, 0.0) - cl_max) for x, a in zip(dx, alphas)) / sum(x * x for x in dx)
    alpha_zero = cl_max / slope - peak_deg * DEG  # FastPhysics adds it to the geometric incidence
    alpha_stall = cl_max / slope
    lift_residual = max(abs(slope * (a * DEG + alpha_zero) - cl(a, 0.0)) for a in alphas)
    post = peak_deg + 6
    lift_stall_slope = (cl(post, 0.0) - cl_max) / (6 * DEG)
    v_stall = math.sqrt(2 * weight / (RHO * area * cl_max))

    def vdt_drag(speed):
        cl_need = weight / (0.5 * RHO * speed ** 2 * area)
        grid = [i * 0.05 for i in range(-160, int(peak_deg / 0.05) + 1)]  # attached flow only
        a = min(grid, key=lambda x: abs(cl(x, 0.0) - cl_need))
        return 0.5 * RHO * speed ** 2 * area * cd(a, 0.0), a

    full_tilt = max(p["full_tilt_mps"], RULES["full_tilt_margin"] * v_stall)
    # Drag in level wing-borne flight. On the FastPhysics wing it is the incidence drag, which at a given
    # weight is constant (drag slope / lift slope x weight), plus a forward drag area times dynamic pressure.
    # Both are fitted to the VDT drag over the wing-borne speeds the day flies, full tilt to 68 m/s.
    lo, hi = math.ceil(RULES["drag_fit_mps"][0] * v_stall), RULES["drag_fit_mps"][1]
    speeds = [float(v) for v in range(lo, hi + 1)]
    qs = [0.5 * RHO * v * v for v in speeds]
    drags = [vdt_drag(v)[0] for v in speeds]
    forward_area, constant = fit_line(qs, drags)
    if forward_area < 0 or constant < 0:
        raise ValueError("VDT 순항 항력을 맞출 수 없습니다.")
    drag_slope = constant * slope / weight
    stall_eff = 18 * DEG + alpha_zero
    drag_stall_slope = ((cd(18, 0.0) * area - forward_area) / area - drag_slope * alpha_stall) / (stall_eff - alpha_stall)

    def wing_drag_coefficient(alpha_eff):
        a = abs(alpha_eff)
        return drag_slope * a if a <= alpha_stall else max(0.0, drag_slope * alpha_stall + drag_stall_slope * (a - alpha_stall))

    def model_drag(speed):
        cl_need = weight / (0.5 * RHO * speed ** 2 * area)
        alpha_eff = cl_need / slope
        return 0.5 * RHO * speed ** 2 * (area * wing_drag_coefficient(alpha_eff) + forward_area), alpha_eff

    drag_check = []
    for speed in (45.0, 50.0, p["cruise_mps"], 66.9):
        model, alpha_eff = model_drag(speed)
        source, alpha = vdt_drag(speed)
        drag_check.append(dict(speed_mps=speed, vdt_alpha_deg=round(alpha, 2), vdt_drag_n=round(source, 1),
                               model_drag_n=round(model, 1), error=round(model / source - 1, 4)))

    # Body faces: whole-airframe drag in the other five directions, less what the wing already carries.
    def face(cd_value, wing_alpha=None):
        wing = area * wing_drag_coefficient(wing_alpha) if wing_alpha is not None else 0.0
        return round(max(0.0, area * cd_value - wing), 4)

    # Control surfaces: pitch from both ruddervators deflected together, roll from the aileron, as moment
    # per radian and dynamic pressure (m3). FastPhysics applies them on its elevator and the two wing halves.
    tables = m.tables

    def per_rad(table):
        return (table(3.0) - table(-3.0)) / (6 * DEG)

    elevator_moment = abs(per_rad(tables["Cm_lrv"]) + per_rad(tables["Cm_rrv"])) * area * m.chord
    aileron_roll = abs(per_rad(tables["Cl_ail"])) * area * span

    faces = {"forward": round(forward_area, 4), "aft": face(cd(180, 0.0)),
             "right": face(cd(0, 85.0)), "left": face(cd(0, -85.0)),
             "down": face(cd(90, 0.0), math.pi / 2), "up": face(cd(-90, 0.0), math.pi / 2)}

    # Rotors: the hover blade, and the speed the electric drive reaches at full charge (power limited).
    blade = m.blade_min
    drive, battery = ElectricDrive(m), Battery(m.battery)
    max_rps = drive.available_rps(0.0, RHO, blade, battery.voltage)
    ct, cp = m.ct(0.0, blade), m.cp(0.0, blade)
    rotor_thrust = ct * RHO * max_rps ** 2 * m.diameter ** 4
    hover_rps = math.sqrt(weight / 4 / (ct * RHO * m.diameter ** 4))
    # Front pair first in the FastPhysics order FL, FR; rear RL, RR. JSBSim rotor1..4: FR, RL, FL, RR.
    arms = {"FL": m.arms[2], "FR": m.arms[0], "RL": m.arms[1], "RR": m.arms[3]}
    senses = {"FL": m.senses[2], "FR": m.senses[0], "RL": m.senses[1], "RR": m.senses[3]}

    handling = p["handling"]["normal"]
    tilt_rate = p["tilt_rate_deg_s"]
    values = {
        "mass_kg": mass,
        "rear_motor_schedule": REAR_MOTOR_SCHEDULE,
        "inertia_kg_m2": body_inertia(VDT_MODEL),
        "wing_area_m2": area, "wing_span_m": span, "wing_chord_m": m.chord,
        "wing_station_m": round(span / 4, 4),
        "lift_slope_per_rad": round(slope, 5), "alpha_zero_rad": round(alpha_zero, 5),
        "alpha_stall_rad": round(alpha_stall, 5), "lift_stall_slope_per_rad": round(lift_stall_slope, 5),
        "drag_slope_per_rad": round(drag_slope, 5), "drag_stall_slope_per_rad": round(drag_stall_slope, 5),
        "drag_area_m2": faces,
        "rotor_diameter_m": m.diameter, "rotor_ct": round(ct, 5), "rotor_cp": round(cp, 5),
        "rotor_max_rpm": round(max_rps * 60, 2),
        "rotor_station_m": {k: [round(arm[0], 4), round(arm[1], 4), 0.0] for k, arm in arms.items()},
        "tilt_rate_deg_s": tilt_rate, "tilt_acceleration_deg_s2": p["nacelle_acceleration_deg_s2"],
        "transition_start_mps": round(max(p["transition_start_mps"], RULES["transition_start_stall_ratio"] * v_stall), 2),
        "full_tilt_mps": round(full_tilt, 2),
        "stall_mps": round(v_stall, 2),
        "forward_mps": round(RULES["forward_speed_ratio"] * v_stall, 2),
        "wing_turn_mps": round(RULES["wing_turn_margin"] * v_stall, 2),
        "turn_acceleration_mps2": handling["turn_accel_mps2"],
        "acceleration_mps2": p["acceleration_limit_mps2"],
        "cruise_mps": p["cruise_mps"], "climb_mps": p["climb_mps"], "descent_mps": p["descent_mps"],
    }
    source = {
        "vdt_model": VDT_MODEL, "reader": "models.vdt_kp2.definition",
        "files": {str(path.relative_to(ROOT)).replace("\\", "/"): sha256(path) for path in (
            PACKAGE / "aircraft" / VDT_MODEL / f"{VDT_MODEL}.xml", PACKAGE / "profiles.json",
            PACKAGE / "engine/prop_X57CR18.xml", PACKAGE / "engine/motor_EMRAX348.xml",
            PACKAGE / "engine/bat_INR217.xml")},
    }
    record = {
        "schema_version": 1, "package": f"{PACKAGE_ID}/{VERSION}", "source": source, "rules": RULES,
        "values": values,
        "derived_from": {
            "mass_kg": "XML mass_balance/emptywt",
            "rear_motor_schedule": "profiles.json rear_motor_schedule for the hand-flown fixed lift pair",
            "inertia_kg_m2": "JSBSim FGMassBalance J after run_ic (body FRD)",
            "wing_*": "XML metrics wingarea, wingspan, chord; station at a quarter span",
            "lift_*": "CL(alpha, beta=0): a line through the table maximum, least squares from -4 deg up to it",
            "drag_*": "level-flight VDT drag from 1.15 x stall to 68 m/s, least squares as a constant (wing incidence drag) plus forward drag area x dynamic pressure",
            "drag_area_m2": "CD at 180 deg, +-85 deg sideslip and +-90 deg incidence times the wing area, less the wing's own drag",
            "rotor_*": "prop_X57CR18 CT/CP at J=0 and the hover blade (blade_min); max speed from ElectricDrive.available_rps at full charge",
            "rotor_station_m": "thruster locations minus the CG, body FRD (Kp2Definition.arms), at the CG height",
            "tilt_*": "profiles.json tilt_rate_deg_s, nacelle_acceleration_deg_s2",
            "vdt_elevator_moment_m3_not_applied": "|dCm/d(lrv) + dCm/d(rrv)| at neutral, per rad, x wing area x chord",
            "vdt_aileron_roll_moment_m3_not_applied": "|dCl/d(ail)| at neutral, per rad, x wing area x span",
            "speeds": "profiles.json transition_start_mps, full_tilt_mps, cruise_mps, climb_mps, descent_mps, acceleration_limit_mps2, handling.normal.turn_accel_mps2",
        },
        "checks": {
            "cl_max": round(cl_max, 4), "cl_max_alpha_deg": peak_deg, "lift_fit_max_error": round(lift_residual, 4),
            "hover_rpm": round(hover_rps * 60, 1),
            "rotor_max_thrust_n": round(rotor_thrust, 1),
            "thrust_to_weight": round(4 * rotor_thrust / weight, 4),
            "vdt_rotor_senses": senses, "vdt_full_tilt_mps": p["full_tilt_mps"],
            "vdt_rotor_station_m": {k: [round(v, 4) for v in arm] for k, arm in arms.items()},
            "vdt_elevator_moment_m3_not_applied": round(elevator_moment, 4),
            "vdt_aileron_roll_moment_m3_not_applied": round(aileron_roll, 4),
            "vdt_transition_start_mps": p["transition_start_mps"],
            "cruise_drag": drag_check,
        },
    }
    return record


def header(values):
    v = values
    lines = [
        "#pragma once",
        "// Generated by tools/build_kp2a_fleet_package.py from the VDT database",
        f"// (vdt_kp2/1.0.0 {VDT_MODEL}). Do not edit; run the tool. Sources and fits: vdt_extraction.json.",
        "#include <array>",
        "",
        "namespace kp2a_vdt {",
    ]

    def scalar(name, value):
        lines.append(f"inline constexpr double {name} = {value!r};")

    scalar("kMassKg", v["mass_kg"])
    lines.append("inline constexpr std::array<std::array<double, 3>, 3> kInertiaKgM2{{")
    lines += [f"    {{{', '.join(repr(x) for x in row)}}}," for row in v["inertia_kg_m2"]]
    lines.append("}};")
    for name, key in (("kWingAreaM2", "wing_area_m2"), ("kWingSpanM", "wing_span_m"),
                      ("kWingStationM", "wing_station_m"), ("kLiftSlopePerRad", "lift_slope_per_rad"),
                      ("kAlphaZeroRad", "alpha_zero_rad"), ("kAlphaStallRad", "alpha_stall_rad"),
                      ("kLiftStallSlopePerRad", "lift_stall_slope_per_rad"),
                      ("kDragSlopePerRad", "drag_slope_per_rad"), ("kDragStallSlopePerRad", "drag_stall_slope_per_rad"),
                      ("kRotorDiameterM", "rotor_diameter_m"), ("kRotorCt", "rotor_ct"), ("kRotorCp", "rotor_cp"),
                      ("kRotorMaxRpm", "rotor_max_rpm"), ("kTiltRateDegS", "tilt_rate_deg_s"),
                      ("kTiltAccelerationDegS2", "tilt_acceleration_deg_s2"),
                      ("kTransitionStartMps", "transition_start_mps"), ("kFullTiltMps", "full_tilt_mps"),
                      ("kStallMps", "stall_mps"), ("kForwardMps", "forward_mps"), ("kWingTurnMps", "wing_turn_mps"),
                      ("kTurnAccelerationMps2", "turn_acceleration_mps2"), ("kAccelerationMps2", "acceleration_mps2"),
                      ("kCruiseMps", "cruise_mps")):
        scalar(name, v[key])
    rear = v["rear_motor_schedule"]
    scalar("kRearRampStartDeg", rear["forward_ramp_start_deg"])
    scalar("kRearRestartDelayS", rear["reverse_throttle_start_s"])
    scalar("kRearRestartRampS", rear["reverse_throttle_ramp_s"])
    faces = v["drag_area_m2"]
    lines.append("// Drag area (drag coefficient x area, m2) seen by each body face: +x, -x, +y, -y, +z, -z.")
    lines.append("inline constexpr std::array<double, 6> kFaceDragAreaM2{"
                 f"{faces['forward']!r}, {faces['aft']!r}, {faces['right']!r}, {faces['left']!r}, "
                 f"{faces['down']!r}, {faces['up']!r}}};")
    lines.append("// Rotor hubs about the CG, body FRD (m): FL, FR, RL, RR.")
    lines.append("inline constexpr std::array<std::array<double, 3>, 4> kRotorStationM{{")
    lines += [f"    {{{', '.join(repr(x) for x in v['rotor_station_m'][k])}}}," for k in ("FL", "FR", "RL", "RR")]
    lines.append("}};")
    lines.append("}  // namespace kp2a_vdt")
    return "\n".join(lines) + "\n"


def manifest(values):
    return {
        "package_id": PACKAGE_ID, "version": VERSION, "format": "cpp_config_overlay",
        "base_package": "front_tiltrotor_uam/0.2.0", "configuration": "kp2a_tiltrotor_config.hpp",
        "generated_values": "kp2a_vdt_values.hpp", "entry_point": "ApplyKp2aTiltrotorConfig",
        "airframe": "vtol-front-tiltrotor", "controller": "front-tiltrotor-wrench-v3", "physics": "fast-physics",
        "model": {"airframe-setup": "vtol-front-tiltrotor", "mass_kg": values["mass_kg"]},
        "rotor_count": 4, "tilt_count": 2,
        "front_rotor_ids": ["Prop_FL_actuator", "Prop_FR_actuator"],
        "rear_rotor_ids": ["Prop_RL_actuator", "Prop_RR_actuator"],
        "selection": "aircraft_binding", "visual_asset_id": "kp2a",
        "validated_cruise_mps": values["cruise_mps"], "rotor_supported_turn_speed_mps": 15,
        "speed_policy": "operator_profile",
        "source": {"dynamics": f"vdt_kp2/1.0.0/aircraft/{VDT_MODEL}", "tool": "tools/build_kp2a_fleet_package.py",
                   "record": "vdt_extraction.json"},
        "validation_report": "docs/adr/20261214_kp2a_dynamics_tiers.md",
    }


def eta(values):
    return {
        "schema_version": 1, "status": "nominal_timing_assumptions_not_flight_limits",
        "acceleration_mps2": values["acceleration_mps2"],
        "turn_acceleration_mps2": values["turn_acceleration_mps2"],
        "turn_speed_mps": 15.0,
        "transition_s": round(90.0 / values["tilt_rate_deg_s"], 2),
        # As kp2a_tiltrotor_config.hpp has them.
        "corners": {"rotor_mps": 15.0, "wing_mps": values["wing_turn_mps"],
                    "lateral_mps2": 2.0, "braking_response_s": 6.0, "budgets_braking": True},
        # From flown days: in level flight on its wing only its drag slows it down.
        "slows_on_wing_mps2": 0.47,
        "change_to_the_rotors": {"decides_in_s": 0.0, "answers_in_s": 4.6},
        "notes": "ETA only, from the VDT KP-2A profile (acceleration_limit_mps2, handling.normal.turn_accel_mps2, "
                 "tilt_rate_deg_s); written by tools/build_kp2a_fleet_package.py.",
    }


def outputs():
    record = extract()
    values = record["values"]
    dump = lambda value: json.dumps(value, ensure_ascii=False, indent=2) + "\n"
    return {"kp2a_vdt_values.hpp": header(values), "manifest.json": dump(manifest(values)),
            "eta_estimation.json": dump(eta(values)), "vdt_extraction.json": dump(record)}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true", help="compare with the package files; exit 1 on a difference")
    args = parser.parse_args()
    produced = outputs()
    if args.check:
        stale = [name for name, text in produced.items()
                 if not (TARGET / name).is_file() or (TARGET / name).read_text(encoding="utf-8") != text]
        print(json.dumps({"stale": stale}, ensure_ascii=False))
        return 1 if stale else 0
    TARGET.mkdir(parents=True, exist_ok=True)
    for name, text in produced.items():
        (TARGET / name).write_text(text, encoding="utf-8", newline="")
    print(json.dumps({"written": sorted(produced), "folder": str(TARGET.relative_to(ROOT))}, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
