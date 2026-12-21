"""Civil AAM hand-flying practice on the drone field, using installed aircraft packages."""
import json
import re
from math import cos, isfinite, pi, radians, sin

from communication.python.manual_runtime import ManualRuntime
from communication.python.native_model_artifacts import artifact_path
from engine.dynamics import resolve_flight
from engine.dynamics.multirotor.runtime import WIND_PROFILES
from engine.runtime.vdt_kp2 import wind_at
from models.visual_catalog import KP2_NAMES

from .aam_practice_multirotor import MultirotorPracticeRuntime, is_python_multirotor
from .aam_practice_multirotor import practice_model as multirotor_practice_model
from .aam_practice_vdt import VdtPracticeRuntime, definition_of, is_vdt
from .flight import clamp


# A native model can have more than one exterior. The flight always uses its original binding.
AIRCRAFT = {
    "projectairsim_airtaxi": ("에어택시", "AirTaxi"),
    "kp2a": (KP2_NAMES["kp2a"], KP2_NAMES["kp2a"]),
    "joby_s4": ("Joby S4", "Joby S4"),
    "amvlab_evtol": ("AMVLab 6인승", "AMVLab 6-seat"),
    "volocity": ("VoloCity", "VoloCity"),
}
# Practice aircraft flown by a Python plant that takes the field's velocity intent directly.
PYTHON_PRACTICE = (VdtPracticeRuntime, MultirotorPracticeRuntime)


def _binding(identifier, root):
    """The single-flight dynamics of a practice aircraft, and its manual library (None for a Python plant: VDT, or
    the multirotor plant of the VoloCity)."""
    if identifier not in AIRCRAFT:
        raise ValueError("조종 연습 기체를 다시 선택하세요.")
    binding = resolve_flight("aam", identifier, use="single")
    if is_vdt(binding) or is_python_multirotor(binding):
        return binding, None
    if binding.package.visual_asset_id != identifier:
        raise ValueError("기체와 비행 모델이 일치하지 않습니다.")
    return binding, artifact_path("manual", binding.package.native_variant, root, practice_wind=True)


def _check_native(binding, path):
    probe = ManualRuntime(0., path)
    try:
        probe.step(steps=1)
        binding.check_observation(probe.actuator_observation(), first_tick=True)
        return probe.live_wind
    finally:
        probe.close()


def _kp2a_looks(folder, visual, wheels):
    """Offer the skid only when it fits the very same practice rig."""
    skid = folder.parent / "kp2a_skid"
    try:
        meta = json.loads((skid / "asset.json").read_text(encoding="utf-8"))
        other = meta["flight_visual"]
        if any(other[key] != visual[key] for key in ("measured_extent_m", "display_extent_m", "rotors")):
            return {}
        preview = "practice.webp" if (skid / "practice.webp").is_file() else meta["thumbnail"]["path"]
        if not (skid / other["path"]).is_file() or not (skid / preview).is_file():
            return {}
        if not re.fullmatch(r"[a-fA-F0-9]{64}", other["sha256"]):
            return {}
    except (OSError, ValueError, KeyError, TypeError):
        return {}
    base = "/visual-assets/aircraft/civilian/kp2a_skid"
    return {"exteriors": [
        dict(exterior="wheels", name=KP2_NAMES["kp2a"], name_en=KP2_NAMES["kp2a"], **wheels),
        dict(exterior="skid", name=KP2_NAMES["kp2a_skid"], name_en=KP2_NAMES["kp2a_skid"],
             model_url=f"{base}/{other['path']}?v={other['sha256'][:12]}", preview_url=f"{base}/{preview}"),
    ]}


def _vdt_rotor(binding):
    m = definition_of(binding)
    return {"rotor_blades": m.blades, "rotor_diameter_m": m.diameter, "hover_rpm": m.hover_rps * 60}


def practice_models(root):
    for identifier, (name, name_en) in AIRCRAFT.items():
        try:
            binding, path = _binding(identifier, root)
            if is_python_multirotor(binding):
                # Its own stick limits and real span: a multirotor that cruises, not a hover practice.
                model = multirotor_practice_model(identifier, name, name_en, binding, root)
                if model:
                    yield model
                continue
            folder = root / "models/visual_assets/aircraft/civilian" / identifier
            meta = json.loads((folder / "asset.json").read_text(encoding="utf-8"))
            visual = meta["flight_visual"]
            preview = "practice.webp" if (folder / "practice.webp").is_file() else meta["thumbnail"]["path"]
            rig = visual["rotors"]
            if not (folder / visual["path"]).is_file() or not (folder / preview).is_file():
                continue
            if len(rig["nodes"]) != binding.rotor_count:
                continue
            sha = visual["sha256"]
            if not re.fullmatch(r"[a-fA-F0-9]{64}", sha):
                continue
            vdt = is_vdt(binding)
            # A VDT airframe is drawn at the span its dynamics fly (the same 10 m as in VehicleTwin).
            span = float(definition_of(binding).span) if vdt else float(visual["display_extent_m"])
            scale = span / float(visual["measured_extent_m"])
            if not (isfinite(span) and span > 0 and isfinite(scale) and scale > 0):
                continue
            propellers = []
            for part in rig["nodes"]:
                node = part["name"]
                axis = part.get("axis", rig.get("axis"))
                if not isinstance(node, str) or not node.strip() or axis not in ("x", "y", "z") or part["turn"] not in (-1, 1):
                    raise ValueError("올바르지 않은 회전 날개 정보입니다.")
                propellers.append({"node": node, "turn": part["turn"],
                                   "axis": [int(axis == letter) for letter in "xyz"]})
            if len({p["node"] for p in propellers}) != len(propellers):
                continue
            windy = vdt or _check_native(binding, path)
        except (ValueError, KeyError, AttributeError, OSError, RuntimeError, TypeError, ZeroDivisionError):
            # Optional aircraft must not break the base six-aircraft simulator.
            continue
        base = f"/visual-assets/aircraft/civilian/{identifier}"
        look = dict(model_url=f"{base}/{visual['path']}?v={sha[:12]}", preview_url=f"{base}/{preview}")
        if identifier == "kp2a":
            look.update(_kp2a_looks(folder, visual, look))
        yield {
            "id": identifier, "name": name, "name_en": name_en, "aam_practice": True,
            "purpose": f"{binding.rotor_count}로터 · 수직 비행 연습",
            "purpose_en": f"{binding.rotor_count} rotors · vertical flight practice",
            **({"wind_profiles": list(WIND_PROFILES)} if windy else {}),
            "mass_kg": definition_of(binding).mass if vdt else binding.package.mass_kg, "dynamics": binding.reference(),
            # A VDT airframe reports the speed its rotors really turn at: the field's sound takes the rotor from it,
            # as the VDT room does (drone_sound_model.js), so KP-2A is the same aircraft to the ear in both.
            **(_vdt_rotor(binding) if vdt else {}),
            **look, "aam_rotors": rig, "propellers": propellers,
            "clearance_m": 0., "span_m": span, "rotor_span_m": span,
            "visual_scale": scale, "model_yaw_offset_deg": -90, "minimum_pixel_size": 0,
            "collision_radius_m": span / 2,
            "camera_offset_m": [span * .32, span * .1], "camera_hfov_deg": 78,
            # Practice stick limits and the same estimated endurance display as
            # the drone field. No physical package parameters are overridden.
            "speed_mps": 5., "climb_mps": .8, "descent_mps": .6, "yaw_rate_deg_s": 12.,
            "takeoff_height_m": 3., "endurance_minutes": 30, "energy_estimated": True,
        }


class AamPractice:
    """Map the field's velocity intent to the native pilot's normalized sticks.

    The only integration and current aircraft state are in ManualRuntime. A
    zero-step read is a fresh observation from the same handle. No replay,
    parallel clock, guidance override, or secondary dynamics is involved.
    """

    def __init__(self, identifier, *, heading_deg, root, wind_ned_mps=(0., 0., 0.), wind_profile="steady"):
        self.binding, path = _binding(identifier, root)
        if path is None:
            runtime = MultirotorPracticeRuntime if is_python_multirotor(self.binding) else VdtPracticeRuntime
            self.native = runtime(self.binding, heading_deg=heading_deg, wind_ned_mps=wind_ned_mps,
                                  wind_profile=wind_profile)
            return
        self.native = ManualRuntime(heading_deg, path)
        try:
            # Ground contact and actuator observations start at the first
            # native tick. Start the flight clock at this settled sample.
            self.origin_s = self.native.step(steps=1)[0]
            self.binding.check_observation(self.native.actuator_observation(), first_tick=True)
            if self.live_wind or any(wind_ned_mps) or wind_profile != "steady":
                self.change_wind(wind_ned_mps, wind_profile)
        except Exception:
            self.close()
            raise

    def close(self):
        self.native.close()

    # Older manual libraries can still fly, without advertising unsupported changes.
    @property
    def live_wind(self):
        return getattr(self.native, "live_wind", None)

    @property
    def wind_ned_mps(self):
        if not self.live_wind:
            raise AttributeError("wind_ned_mps")
        return self.native.wind_ned_mps if isinstance(self.native, PYTHON_PRACTICE) else self.base_wind

    @property
    def wind_profile(self):
        if not self.live_wind:
            raise AttributeError("wind_profile")
        return self.native.wind_profile if isinstance(self.native, PYTHON_PRACTICE) else self.profile

    @property
    def local_wind_ned_mps(self):
        if isinstance(self.native, VdtPracticeRuntime):
            return self.native.runtime.wind
        if isinstance(self.native, MultirotorPracticeRuntime):
            return self.native.runtime.plant.wind
        return self.applied_wind

    def set_wind(self, velocity):
        self.change_wind(velocity, "steady")

    def change_wind(self, base, profile):
        if not self.live_wind:
            raise ValueError("설치된 기체 모델이 바람 변경을 지원하지 않습니다.")
        if profile not in WIND_PROFILES or len(base) != 3 or not all(map(isfinite, base)):
            raise ValueError("바람 설정을 확인하세요.")
        if isinstance(self.native, PYTHON_PRACTICE):
            self.native.change_wind(base, profile)
            return
        self.native.set_wind(base)
        self.base_wind = self.applied_wind = tuple(base)
        self.profile = profile
        self.wind_start_s = self.native.step(steps=0)[0]

    def observe(self):
        if isinstance(self.native, PYTHON_PRACTICE):
            return self.native.observe()
        return self._report(self.native.step(steps=0))

    def _report(self, sample):
        actuators = self.native.actuator_observation()
        self.binding.check_observation(actuators)
        rpm = [abs(part["speed_radps"]) * 30 / pi for part in actuators["rotors"].values()]
        return {
            "time_s": sample[0] - self.origin_s, "north_m": sample[1], "east_m": sample[2], "altitude_m": -sample[3],
            "north_mps": sample[4], "east_mps": sample[5], "climb_mps": -sample[6],
            "heading_deg": sample[7] % 360, "pitch_deg": sample[8], "roll_deg": sample[9],
            "grounded": bool(sample[12]), "rotors_rpm": rpm, "flight_regime": "hover",
            "actuator_observation": actuators,
            "wing_lift_n": 0., "sensors": {}, "energy_estimated": True,
        }

    def step(self, north_mps, east_mps, climb_mps, yaw_rate_deg_s, elapsed_s):
        if isinstance(self.native, PYTHON_PRACTICE):
            return self.native.step(north_mps, east_mps, climb_mps, yaw_rate_deg_s, elapsed_s)
        if not all(isfinite(v) for v in (north_mps, east_mps, climb_mps, yaw_rate_deg_s, elapsed_s)):
            raise ValueError("유한한 조종 입력이 필요합니다.")
        ticks = round(elapsed_s / self.binding.step_s)
        if not 1 <= ticks <= 25 or abs(ticks * self.binding.step_s - elapsed_s) > 1.e-9:
            raise ValueError("기체의 물리 계산 간격과 일치하지 않습니다.")
        sample = self.native.step(steps=0)
        if self.live_wind and self.profile != "steady":
            local = wind_at(self.base_wind, self.profile, sample[0] - self.wind_start_s)
            if local != self.applied_wind:
                self.native.set_wind(local)
                self.applied_wind = local
        heading = radians(sample[7])
        dn, de = north_mps - sample[4], east_mps - sample[5]
        ahead = dn * cos(heading) + de * sin(heading)
        right = de * cos(heading) - dn * sin(heading)
        # Hand controller fine band: 10% neutral, 7..13% graded vertical
        # speed. Let the native altitude hold and ground contact own the rest.
        throttle = .10
        if abs(climb_mps) > .001:
            demand = clamp(climb_mps / (.8 if climb_mps > 0 else .6), -1., 1.)
            throttle += (.002 if demand > 0 else -.002) + .028 * demand
        if sample[12] and climb_mps <= 0:
            throttle = 0.
            right = ahead = yaw_rate_deg_s = 0.
        roll = clamp(.29 * right - .055 * sample[9], -.8, .8)
        pitch = clamp(-.29 * ahead - .055 * sample[8], -.65, .65)
        yaw = clamp(yaw_rate_deg_s / 12., -1., 1.)
        return self._report(self.native.step(throttle, roll, pitch, steps=ticks, yaw=yaw))
