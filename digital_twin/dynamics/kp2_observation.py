"""A KP-2 VDT sample as the AAM `actuator_observation` v1 (communication/external/actuator_observation.py).

The UAM single flight, the operations display and the AAM practice field read rotors and nacelles in that
form. A VDT flight reports the VDT airframe it flew under its own identity (`vdt_kp2` 1.0.0), never a
FastPhysics package's, so a reader can tell the two tiers apart (ADR 20261214_kp2a_dynamics_tiers).
"""
from math import pi, radians

PACKAGE_ID, PACKAGE_VERSION = "vdt_kp2", "1.0.0"
CONTROLLER_ID = "aerodt-vdt-simpleflight"
ROTORS = ("Prop_FL_actuator", "Prop_FR_actuator", "Prop_RL_actuator", "Prop_RR_actuator")
# The VDT drives in thruster order: rotor1 front right, rotor2 rear left, rotor3 front left, rotor4 rear right.
DRIVE_OF = {"Prop_FL_actuator": 2, "Prop_FR_actuator": 0, "Prop_RL_actuator": 1, "Prop_RR_actuator": 3}


def actuator_observation(sample, mass_kg):
    """`sample` is a Kp2Runtime/VdtRuntime observation; nacelle angles are from vertical, forward positive."""
    vdt = sample["vdt"]
    left, right = vdt["tilt_from_vertical_deg"]
    target_left, target_right = vdt["tilt_target_from_vertical_deg"]
    rate_left, rate_right = vdt["tilt_rate_deg_s"]
    tilt = {"Prop_FL_actuator": (left, target_left, rate_left), "Prop_FR_actuator": (right, target_right, rate_right)}
    rotors = {}
    for key in ROTORS:
        drive = vdt["drives"][DRIVE_OF[key]]
        rotors[key] = {"thrust_n": max(0.0, float(drive["thrust_n"])),
                       "speed_radps": max(0.0, float(drive["rpm"])) * pi / 30.0,
                       "tilt_actual_rad": radians(tilt[key][0]) if key in tilt else 0.0}
    tilts = {key.replace("_actuator", "_tilt_actuator"): {
        "rotor_id": key, "command": min(1.0, max(0.0, target / 90.0)), "actual_rad": radians(actual),
        "target_rad": radians(target), "rate_radps": radians(rate)} for key, (actual, target, rate) in tilt.items()}
    return {"schema_version": 1, "package_id": PACKAGE_ID, "package_version": PACKAGE_VERSION,
            "airframe": "vtol-front-tiltrotor", "controller_id": CONTROLLER_ID, "mass_kg": float(mass_kg),
            "physics_time_s": float(sample["time_s"]), "rotors": rotors, "tilts": tilts, "surfaces": {}}
