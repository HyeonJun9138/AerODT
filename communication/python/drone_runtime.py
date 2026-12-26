"""The civil drones of DroneSim, flown in C++: platform/server/drone_native. Positions and velocities use local north/east/up."""
import json
import math
from pathlib import Path

from foundation.native import load

DroneRuntime = load("drone_runtime").DroneRuntime
_ROOT = Path(__file__).resolve().parents[2]
_PROFILE = (_ROOT / "models/packages/vehicles/air/multirotor"
            / "aerodt_quadrotor/civil_profiles.json")


def load_profiles():
    """Physical model metadata from the same package compiled into the extension."""
    profiles = json.loads(_PROFILE.read_text(encoding="utf-8"))["models"]
    for name in ("hex_pro", "vtol_pusher", "kp2_mini"):
        path = _PROFILE.parents[1] / name / "model.json"
        model = json.loads(path.read_text(encoding="utf-8"))
        frame = model["links"][0]["inertial"]
        lift = [item for item in model["actuators"] if item["type"] == "rotor"
                and tuple(map(float, item["rotor-settings"]["normal-vector"].split())) == (0, 0, -1)]
        hubs = [tuple(map(float, item["origin"]["xyz"].split()[:2])) for item in lift]
        profiles[name] = {"mass_kg": frame["mass"],
                          "motor_diagonal_m": max(math.dist(a, b) for a in hubs for b in hubs),
                          "body_clearance_m": float(frame["inertia"]["geometry"]["box"]["size"].split()[2]) / 2,
                          "prop_diameter_m": lift[0]["rotor-settings"]["propeller-diameter"],
                          "max_rpm": lift[0]["rotor-settings"]["max-rpm"]}
        front_tilt = model["controller"]["simple-flight-api-settings"].get("front-tilt-control")
        if front_tilt:
            # The airspeed from which the front tiltrotor's controller counts on attached flow over the wing.
            profiles[name]["attached_flow_speed_mps"] = front_tilt["attached_flow_speed_mps"]
    return profiles
