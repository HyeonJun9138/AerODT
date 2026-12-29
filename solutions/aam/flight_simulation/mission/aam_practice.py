"""Civil AAM hand-flying practice on the drone field, using installed aircraft packages."""
import json
from math import isfinite
import re

from communication.python.manual_runtime import ManualRuntime
from communication.python.native_model_artifacts import artifact_path
from engine.dynamics import resolve_flight
from engine.dynamics.civil import hand_cruise
from engine.dynamics.multirotor.runtime import WIND_PROFILES
from foundation.native import load
from models.visual_catalog import KP2_NAMES

from .aam_practice_multirotor import is_python_multirotor, multirotor_practice
from .aam_practice_multirotor import practice_model as multirotor_practice_model
from .aam_practice_vdt import definition_of, is_vdt, vdt_practice
from .manual_gate import turnaround_facts

_native = load("practice_aircraft")

# By hand on the rotors, at the highest sensitivity. The usual one climbs at about 2.2 m/s: 이륙 asks for 2.1 m/s, and KP-2A has 3 in its
# VDT room as well. With 0.8 somebody who held W for ten seconds saw nothing happen.
CLIMB_MPS = 3.

# A native model can have more than one exterior. The flight always uses its original binding.
AIRCRAFT = {
    "projectairsim_airtaxi": ("에어택시", "AirTaxi"),
    "kp2a": (KP2_NAMES["kp2a"], KP2_NAMES["kp2a"]),
    "joby_s4": ("Joby S4", "Joby S4"),
    "amvlab_evtol": ("AMVLab 6인승", "AMVLab 6-seat"),
    "volocity": ("VoloCity", "VoloCity"),
}


def _binding(identifier, root):
    """The single-flight dynamics of a practice aircraft, and its manual library (None for a plant of the program: VDT, or
    the multirotor of the VoloCity)."""
    if identifier not in AIRCRAFT:
        raise ValueError("조종 연습 기체를 다시 선택하세요.")
    binding = resolve_flight("aam", identifier, use="single")
    if is_vdt(binding) or is_python_multirotor(binding):
        return binding, None
    if binding.package.visual_asset_id != identifier:
        raise ValueError("기체와 비행 모델이 일치하지 않습니다.")
    return binding, artifact_path("manual", binding.package.native_variant, root)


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
        # Figures for a hand on the wing: T leads from the hover to the cruise and back.
        hand = hand_cruise(identifier)
        base = f"/visual-assets/aircraft/civilian/{identifier}"
        look = dict(model_url=f"{base}/{visual['path']}?v={sha[:12]}", preview_url=f"{base}/{preview}")
        if identifier == "kp2a":
            look.update(_kp2a_looks(folder, visual, look))
        # A seat to look out of: the room reads the record in the asset.json beside the model (drone_scene.js).
        seat = {"cockpit": True} if (meta.get("cockpit") or {}).get("eye") else {}
        yield {
            "id": identifier, "name": name, "name_en": name_en, "aam_practice": True,
            "purpose": f"{binding.rotor_count}로터, " + ("수직 비행과 순항" if hand else "수직 비행 연습"),
            "purpose_en": f"{binding.rotor_count} rotors, " + ("vertical flight and cruise" if hand else "vertical flight practice"),
            **({"wind_profiles": list(WIND_PROFILES)} if windy else {}),
            "mass_kg": definition_of(binding).mass if vdt else binding.package.mass_kg, "dynamics": binding.reference(),
            # A VDT airframe reports the speed its rotors really turn at: the field's sound takes the rotor from it,
            # as the VDT room does (drone_sound_model.js), so KP-2A is the same aircraft to the ear in both.
            **(_vdt_rotor(binding) if vdt else {}),
            **look, **seat, **turnaround_facts(identifier), "aam_rotors": rig, "propellers": propellers,
            "clearance_m": 0., "span_m": span, "rotor_span_m": span,
            "visual_scale": scale, "model_yaw_offset_deg": -90, "minimum_pixel_size": 0,
            "collision_radius_m": span / 2,
            "camera_offset_m": [span * .32, span * .1], "camera_hfov_deg": 78,
            # Practice stick limits and the same estimated endurance display as
            # the drone field. No physical package parameters are overridden.
            "speed_mps": 5., "climb_mps": CLIMB_MPS, "descent_mps": .6, "yaw_rate_deg_s": 12.,
            "takeoff_height_m": 3., "endurance_minutes": 30, "energy_estimated": not vdt,
            **({"cruise_supported": True, "cruise_height_m": 3., "cruise_speed_mps": hand["usual_mps"], "hand_cruise": hand,
                "practice_note": "수직 비행과 순항, 배터리" + ("는 동역학 계산값" if vdt else " 잔량은 추정치"),
                "practice_note_en": "Vertical flight and cruise. Battery charge is " +
                                    ("calculated by the dynamics." if vdt else "estimated.")} if hand else {}),
        }


def AamPractice(identifier, *, heading_deg, root, wind_ned_mps=(0., 0., 0.), wind_profile="steady"):
    """The practice aircraft of the field: velocity, climb and turn rate in, one report a step out.

    Flown in C++ (practice_aircraft.hpp) on the only runtime of the flight: the VDT plant (KP-2A), the multirotor plant
    (VoloCity) or, through the stick of a hand, the manual library of the aircraft. Older manual libraries still fly, without
    a wind that changes."""
    binding, path = _binding(identifier, root)
    if path is not None:
        return _native.StickPractice(ManualRuntime(heading_deg, path), binding.package, binding.step_s, wind_ned_mps, wind_profile, CLIMB_MPS)
    runtime = multirotor_practice if is_python_multirotor(binding) else vdt_practice
    return runtime(binding, heading_deg=heading_deg, wind_ned_mps=wind_ned_mps, wind_profile=wind_profile)
