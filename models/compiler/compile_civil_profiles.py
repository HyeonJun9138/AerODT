"""The figures of the civil drones and runway aircraft as rows of C++ tables, included by the flight models of
platform/server/drone_native and platform/server/drone_conventional.

python models/compiler/compile_civil_profiles.py --output FOLDER            every table
python models/compiler/compile_civil_profiles.py --output FOLDER NAME ...   some of them

A file is only written when its text changes, so nothing is compiled again without a reason.
"""

from __future__ import annotations

import argparse
import json
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parents[2]
AIR = ROOT / "models/packages/vehicles/air"
QUADROTORS = AIR / "multirotor/aerodt_quadrotor/civil_profiles.json"
RUNWAY = AIR / "civil_fixed_wing/1.0.0/profiles.json"
# Drones that are a model package of their own.
PACKAGES = ("hex_pro", "vtol_pusher", "kp2_mini")

QUADROTOR = ("mass_kg", "motor_diagonal_m", "lateral_hub_fraction", "body_clearance_m",
             "prop_diameter_m", "max_rpm", "motor_response_s", "max_tilt_deg")
RESPONSE = ("acceleration_mps2", "brake_mps2", "vertical_mps2", "yaw_acceleration_deg_s2")
INSTRUMENTS = ("barometer_interval_ms", "magnetometer_interval_ms", "rangefinder_interval_ms",
               "rangefinder_max_m", "field_north_ut", "field_down_ut")
RUNWAY_AIRCRAFT = ("mass_kg", "wingspan_m", "length_m", "body_clearance_m", "wing_area_m2", "incidence_deg", "stall_alpha_deg",
                   "lift_slope_per_rad", "zero_lift_drag", "span_efficiency", "servo_response_s", "roll_stability",
                   "pitch_stability", "yaw_stability", "roll_damping", "pitch_damping", "yaw_damping", "aileron_moment",
                   "elevator_moment", "rudder_moment", "runway_powered_prop_count", "prop_diameter_m", "max_rpm",
                   "thrust_coefficient", "motor_response_s", "prop_pitch_speed_mps", "rotation_speed_mps",
                   "approach_speed_mps", "cruise_speed_mps", "battery_wh", "max_power_w")


def read(path: Path) -> dict[str, Any]:
    return json.loads(path.read_text(encoding="utf-8"))


def literal(value: Any) -> str:
    if isinstance(value, bool):
        return "true" if value else "false"
    if isinstance(value, (list, tuple)):
        return "{" + ", ".join(map(literal, value)) + "}"
    if not isinstance(value, (int, float)):
        raise ValueError(f"not a number: {value!r}")
    return repr(value)


def row(identifier: str, values: dict[str, Any]) -> str:
    return "  {" + ", ".join([f'.id = "{identifier}"', *(f".{name} = {literal(value)}" for name, value in values.items())]) + "},\n"


def drone_profiles() -> str:
    """Airframes of the quadrotors that share one package."""
    return "".join(row(model, {name: figures[name] for name in QUADROTOR}) for model, figures in read(QUADROTORS)["models"].items())


def pilot_response() -> str:
    """How sharply every drone follows its pilot."""
    given = {model: figures["pilot-response"] for model, figures in read(QUADROTORS)["models"].items()}
    given.update((model, read(QUADROTORS.parents[1] / model / "model.json")["pilot-response"]) for model in PACKAGES)
    cruise = "cruise_lateral_acceleration_mps2"
    return "".join(row(model, {**{name: response[name] for name in RESPONSE}, **({cruise: response[cruise]} if cruise in response else {})})
                   for model, response in given.items())


def drone_instruments() -> str:
    settings = read(QUADROTORS)["instruments"]
    return "".join(f"  .{name} = {literal(settings[name])},\n" for name in INSTRUMENTS)


def conventional_profiles() -> str:
    rows = []
    for model, figures in read(RUNWAY)["models"].items():
        actuators = figures.get("runway_actuators")
        # On the runway only the propellers that turn there count.
        powered = len(actuators["powered_rotors"]) if actuators else figures["prop_count"]
        values = {**figures, "runway_powered_prop_count": powered}
        optional = [name for name in ("wheelbase_m", "nose_load_fraction") if name in figures]
        rows.append(row(model, {name: values[name] for name in (*RUNWAY_AIRCRAFT, *optional)}))
    return "".join(rows)


def runway_rotors() -> str:
    """Runway aircraft with rotors that stand still there: which of them turn, in the order the picture knows them."""
    return "".join(row(model, dict(front_tilt_deg=float(actuators["front_tilt_deg"]), rotor_count=len(actuators["rotor_order"]),
                                   powered=[rotor in actuators["powered_rotors"] for rotor in actuators["rotor_order"]]))
                   for model, figures in read(RUNWAY)["models"].items() if (actuators := figures.get("runway_actuators")))


TABLES = {"drone_profiles.inc": drone_profiles, "pilot_response.inc": pilot_response, "drone_instruments.inc": drone_instruments,
          "conventional_profiles.inc": conventional_profiles, "runway_rotors.inc": runway_rotors}


def write_table(name: str, folder: Path) -> Path:
    path, text = folder / name, TABLES[name]()
    if not path.is_file() or path.read_text(encoding="utf-8") != text:
        folder.mkdir(parents=True, exist_ok=True)
        path.write_text(text, encoding="utf-8", newline="\n")
    return path


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("names", nargs="*", metavar="NAME", help=", ".join(TABLES))
    parser.add_argument("--output", type=Path, required=True)
    arguments = parser.parse_args()
    for name in arguments.names or TABLES:
        write_table(name, arguments.output)


if __name__ == "__main__":
    main()
