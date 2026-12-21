"""AAM hand-flying practice on the Python multirotor plant, for aircraft whose single-flight dynamics are
`multirotor_python` (the VoloCity, `resolve_flight("aam", "volocity", use="single")`).

The practice field asks for a velocity, a climb rate and a yaw rate. MultirotorRuntime (DroneSim's runtime shape,
digital_twin/dynamics/multirotor/runtime.py) takes them as they are, and its own pilot layer slews them as the native
runtime does, so nothing is translated into sticks. The field draws the rotors with its propeller rig, one reading
per rotor: `rotors_rpm` is in the package's rotor order (R01..R18), which is the order of the exterior's rotor nodes
(`flight_visual.rotors.nodes`, AeroDT_Rotor_01..18). The catalog entry is only offered when the exterior numbers and
turns its rotors as the package does, so a renumbered exterior is left out rather than drawn wrong.
"""

import json
from math import isfinite, pi
import re

from digital_twin.dynamics.multirotor.runtime import WIND_PROFILES

ENGINES = ("multirotor_python",)


def is_python_multirotor(binding):
    return binding.engine in ENGINES


def practice_model(identifier, name, name_en, binding, root):
    """The DroneSim catalog entry of a Python multirotor practice aircraft, or None if its exterior does not match."""
    from digital_twin.dynamics.multirotor import load
    airframe = load(binding.model)
    folder = root / "digital_twin/model_library/visual_assets/aircraft/civilian" / identifier
    meta = json.loads((folder / "asset.json").read_text(encoding="utf-8"))
    visual = meta["flight_visual"]
    preview = "practice.webp" if (folder / "practice.webp").is_file() else meta["thumbnail"]["path"]
    sha = visual["sha256"]
    rig = visual["rotors"]
    if (not (folder / visual["path"]).is_file() or not (folder / preview).is_file()
            or not re.fullmatch(r"[a-fA-F0-9]{64}", sha) or len(rig["nodes"]) != airframe.rotor_count):
        return None
    propellers = []
    for part, rotor, spin in zip(rig["nodes"], airframe.rotor_ids, airframe.spin):
        axis = part.get("axis", rig.get("axis"))
        if part["name"] != f"AeroDT_Rotor_{rotor[1:]}" or part["turn"] != int(spin) or axis not in ("x", "y", "z"):
            return None
        propellers.append({"node": part["name"], "turn": part["turn"], "axis": [int(axis == letter) for letter in "xyz"]})
    span = float(visual["display_extent_m"])
    scale = span / float(visual["measured_extent_m"])
    sim = airframe.profile["drone_sim"]
    # The pilot's eye in the cabin (forward, up from the exterior's origin), else the practice field's own mount.
    cockpit_eye = (meta.get("cockpit") or {}).get("eye")
    eye = cockpit_eye or (span * .32, span * .1)
    base = f"/visual-assets/aircraft/civilian/{identifier}"
    cruise_kmh = round(sim["speed_mps"] * 3.6)
    return {
        "id": identifier, "name": name, "name_en": name_en, "aam_practice": True,
        "purpose": f"{airframe.rotor_count}로터 멀티로터, 순항 {cruise_kmh} km/h",
        "purpose_en": f"{airframe.rotor_count}-rotor multicopter, cruise {cruise_kmh} km/h",
        # Unlike the calm hover practice of the other AAM aircraft: it flies in the field's wind (base speed and
        # direction, and gusts as the VDT flights have them), and its battery is the plant's, not an estimate.
        "wind_profiles": list(WIND_PROFILES),
        "practice_note": "바람 속 이착륙과 순항 연습, 배터리는 동역학 계산값",
        "practice_note_en": "Takeoff, landing and cruise in wind, battery from the dynamics",
        "mass_kg": airframe.mass, "dynamics": binding.reference(),
        "model_url": f"{base}/{visual['path']}?v={sha[:12]}", "preview_url": f"{base}/{preview}",
        "propellers": propellers, "clearance_m": 0., "span_m": span, "rotor_span_m": sim["rotor_span_m"],
        "visual_scale": scale, "model_yaw_offset_deg": -90, "minimum_pixel_size": 0,
        "collision_radius_m": sim["rotor_span_m"] / 2,
        "camera_offset_m": [float(eye[0]) * scale, float(eye[1]) * scale], "camera_hfov_deg": 78,
        "speed_mps": sim["speed_mps"], "climb_mps": sim["climb_mps"], "descent_mps": sim["descent_mps"],
        "yaw_rate_deg_s": sim["yaw_rate_deg_s"], "takeoff_height_m": sim["takeoff_height_m"],
        # Room to reach its cruise speed, turn and brake: wider than the field's drones (drone.py opens it).
        "range_m": sim["range_m"],
        "endurance_minutes": sim["endurance_minutes"], "energy_estimated": False,
        # The rotors as they are, for the field's sound (drone_sound_model.js): the plant reports the speed they
        # really turn at, so the blade passage is heard at that speed and not guessed from the weight.
        "rotor_blades": int(airframe.data["rotors"]["blades"]), "rotor_diameter_m": 2. * airframe.rotors.radius,
        "hover_rpm": round(airframe.hover_speed() * 30. / pi, 1),
        # The onboard camera is the pilot's own eye where the exterior has a cockpit: heard from inside the cabin.
        **({"onboard_view": "cabin"} if cockpit_eye else {}),
        # Each rotor's parked sweep and the camera exposure it was drawn for: the field draws a turning rotor as
        # video shows one, each from its own reading (drone_scene.js sweepOptics).
        **_rotor_optics(rig, propellers),
    }


def _rotor_optics(rig, propellers):
    """The exterior's rotor sweeps for the field, in the propellers' order, and the exposure they were drawn for
    (asset.json flight_visual.rotors.exposure). Nothing unless every rotor has its own sweep and channel."""
    exposure = rig.get("exposure") or {}
    sweeps = [{"name": part["name"], "blur_node": part["blur_node"], "exposure_channel": part["exposure_channel"]}
              for part in rig["nodes"] if part.get("blur_node") and isinstance(part.get("exposure_channel"), int)]
    if ([s["name"] for s in sweeps] != [p["node"] for p in propellers]
            or len({s["exposure_channel"] for s in sweeps}) != len(sweeps)
            or not exposure.get("blades") or not exposure.get("shutter_s")):
        return {}
    return {"rotor_optics": {"blades": int(exposure["blades"]), "shutter_s": float(exposure["shutter_s"]),
                             "sweeps": sweeps}}


class MultirotorPracticeRuntime:
    """observe() and step() in the AAM practice report, from one MultirotorRuntime this object owns. The wind is the
    runtime's: a base wind and a profile, changed in flight (`live_wind`)."""

    live_wind = True

    def __init__(self, binding, *, heading_deg, wind_ned_mps=(0.0, 0.0, 0.0), wind_profile="steady"):
        from digital_twin.dynamics.multirotor.runtime import MultirotorRuntime
        if not is_python_multirotor(binding):
            raise ValueError("조종 연습 멀티로터 실행기를 확인하세요.")
        self.binding = binding
        self.runtime = MultirotorRuntime(binding.model, heading_deg=heading_deg, wind_ned_mps=wind_ned_mps,
                                         wind_profile=wind_profile)
        self.origin_s = self.runtime.observe()["time_s"]

    @property
    def wind_ned_mps(self):
        return self.runtime.wind_ned_mps

    @property
    def wind_profile(self):
        return self.runtime.wind_profile

    def set_wind(self, velocity):
        self.runtime.set_wind(velocity)

    def change_wind(self, base, profile):
        self.runtime.change_wind(base, profile)

    def close(self):
        if self.runtime is not None:
            self.runtime.close()
            self.runtime = None

    def observe(self):
        return self._report(self.runtime.observe())

    def step(self, north_mps, east_mps, climb_mps, yaw_rate_deg_s, elapsed_s):
        if not all(isfinite(v) for v in (north_mps, east_mps, climb_mps, yaw_rate_deg_s, elapsed_s)):
            raise ValueError("유한한 조종 입력이 필요합니다.")
        ticks = round(elapsed_s / self.binding.step_s)
        if not 1 <= ticks <= 25 or abs(ticks * self.binding.step_s - elapsed_s) > 1.e-9:
            raise ValueError("기체의 물리 계산 간격과 일치하지 않습니다.")
        return self._report(self.runtime.step(north_mps, east_mps, climb_mps, yaw_rate_deg_s, elapsed_s))

    def set_failed_rotors(self, rotors, *, seized=False):
        return self._report(self.runtime.set_failed_rotors(rotors, seized=seized))

    def _report(self, s):
        return dict(s, time_s=s["time_s"] - self.origin_s, sensors={}, energy_estimated=False)
