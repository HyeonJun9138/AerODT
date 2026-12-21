"""Simulation setup and operating profiles for the civil drone domain."""

import json
from math import cos, radians, sin

from digital_twin.dynamics import resolve_flight
from digital_twin.model_library.visual_catalog import KP2_NAMES, display_files
from .scenarios import departure_path, scenario_catalog


MODES = {
    "cinema": {"name": "시네마", "name_en": "Cine", "horizontal": .28, "vertical": .42, "yaw": .40},
    "normal": {"name": "일반", "name_en": "Normal", "horizontal": .62, "vertical": .72, "yaw": .67},
    "sport": {"name": "스포츠", "name_en": "Sport", "horizontal": 1., "vertical": 1., "yaw": 1.},
}

# Operating limits and representative pack endurance. The native airframe
# configurations own mass, geometry, inertia, drag and motor parameters.
OPERATING_PROFILES = {
    "compact": {
        "name": "소형 쿼드", "name_en": "Compact Quad", "purpose": "접이식, 빠른 방향 전환",
        "purpose_en": "Lightweight and responsive", "speed_mps": 13., "climb_mps": 4.3,
        "descent_mps": 3.2, "yaw_rate_deg_s": 135., "endurance_minutes": 22,
        "camera_hfov_deg": 84., "color": "#97c7d6",
    },
    "camera": {
        "name": "촬영용 쿼드", "name_en": "Camera Quad", "purpose": "안정적인 촬영과 순항",
        "purpose_en": "Stable tracking and filming", "speed_mps": 16., "climb_mps": 4.7,
        "descent_mps": 3.4, "yaw_rate_deg_s": 107., "endurance_minutes": 30,
        "camera_hfov_deg": 76., "color": "#67d7ed",
    },
    "utility": {
        "name": "다목적 쿼드", "name_en": "Utility Quad", "purpose": "높은 스키드와 묵직한 관성",
        "purpose_en": "High skids and greater inertia", "speed_mps": 11., "climb_mps": 3.3,
        "descent_mps": 2.5, "yaw_rate_deg_s": 75., "endurance_minutes": 26,
        "camera_hfov_deg": 70., "color": "#91dbb9",
    },
    "hex_pro": {
        "name": "헥사로터", "name_en": "Hexacopter", "purpose": "로터 6개, 촬영과 체공",
        "purpose_en": "Six rotors for stable flight", "speed_mps": 13., "climb_mps": 4.1,
        "descent_mps": 3., "yaw_rate_deg_s": 86., "endurance_minutes": 29,
        "camera_hfov_deg": 76., "color": "#e4bc75",
    },
    "vtol_pusher": {
        "name": "리프트 푸셔 VTOL", "name_en": "Lift + Pusher VTOL", "purpose": "수직 이륙, 푸셔 순항 전환",
        "purpose_en": "Vertical lift and pusher cruise", "speed_mps": 12., "climb_mps": 4.,
        "descent_mps": 2.8, "yaw_rate_deg_s": 85., "endurance_minutes": 32,
        "camera_hfov_deg": 78., "color": "#7bd3ca", "cruise_supported": True,
    },
    "kp2_mini": {
        "name": KP2_NAMES["drone_kp2_mini"], "name_en": KP2_NAMES["drone_kp2_mini"], "purpose": "전방 틸트, 수직 이륙",
        "purpose_en": "Front tilt, vertical takeoff", "speed_mps": 13., "climb_mps": 3.9,
        "descent_mps": 2.8, "yaw_rate_deg_s": 75., "endurance_minutes": 26,
        "camera_hfov_deg": 76., "color": "#dfe9f0", "cruise_supported": True, "front_tilt_default_deg": 90.,
    },
}


CONVENTIONAL_PROFILES = {
    "kp2_mini": {"name": KP2_NAMES["drone_kp2_mini"], "name_en": KP2_NAMES["drone_kp2_mini"], "purpose": "전방 틸트, 활주 이륙",
                 "purpose_en": "Front tilt, runway takeoff", "camera_hfov_deg": 76., "front_tilt_default_deg": 0.},
    "high_wing": {"name": "고익 훈련기", "name_en": "High-Wing Trainer", "purpose": "고익, 단발 프로펠러",
                  "purpose_en": "High wing, single propeller", "camera_hfov_deg": 76.},
    "powered_glider": {"name": "모터 글라이더", "name_en": "Motor Glider", "purpose": "긴 날개, 활공",
                       "purpose_en": "Long wing, powered glide", "camera_hfov_deg": 78.},
}


# Virtual camera origin relative to the visual body in metres (forward, up).
CAMERA_OFFSETS = {
    "compact": (.056, -.02555), "camera": (.0984, -.0504), "utility": (.1001, -.1353),
    "hex_pro": (.17, -.145), "vtol_pusher": (.32, -.104),
    "kp2_mini": (.74, .12), "high_wing": (.74, .12), "powered_glider": (.81, .06),
}


def kp2c_appearance(asset):
    """One render rig for the field, runway and precision flight. Keep the selected flight profile."""
    visual, preview = display_files(asset)
    base = f"/visual-assets/aircraft/civilian/{asset['asset_id']}"
    return {
        "model_url": f"{base}/{visual['path']}?v={visual['sha256'][:12]}",
        "preview_url": f"{base}/{preview['path']}?v={preview['sha256'][:12]}",
    }


# That rig's four panels as the field and runway flights report them in `surface_deg`: left aileron, right aileron,
# left ruddervator, right ruddervator (degrees, positive with the trailing edge down). A positive turn about the
# axis the asset records puts every panel's trailing edge down, so each panel takes its own channel as it is.
# The precision flight keeps its flight model's three channels (vdt_flight.py SURFACE_BINDINGS).
KP2C_PANELS = ("KP2_control_surface_0", "KP2_control_surface_3", "KP2_control_surface_2", "KP2_control_surface_1")
# How far each panel turns either way (deg): the as-built aircraft's stops (vdt_kp2 `surface_limits_deg`).
KP2C_PANEL_STOPS_DEG = (20., 20., 23., 23.)


def kp2c_panel_hinges(asset):
    """The display's hinge for each panel: its node, the axis in the node's frame and its place in `surface_deg`."""
    axes = {hinge["name"]: hinge["axis"] for hinge in asset["vdt_visual"]["control_surfaces"]}
    return [dict(node=name, axis=axes[name], channel=channel, sign=1) for channel, name in enumerate(KP2C_PANELS)]


def kp2c_runway_panels(loads):
    """The panels' angles for the runway flight model's three surfaces (`runway_loads`). Its positive aileron
    rolls right, elevator raises the nose and rudder turns the nose right. The V tail's two panels share the
    elevator and take the rudder opposite ways: nose right is the left panel up and the right one down."""
    aileron, elevator, rudder = loads["aileron_deg"], loads["elevator_deg"], loads["rudder_deg"]
    angles = (aileron, -aileron, -elevator - rudder, -elevator + rudder)
    return [max(-stop, min(stop, angle)) for angle, stop in zip(angles, KP2C_PANEL_STOPS_DEG)]


def kp2c_field_panels(surfaces, airspeed_mps, wing_speed_mps):
    """The panels' angles for the field (vertical takeoff) flight model's three surfaces (`surfaces_deg`): one on
    each wing and one tail surface, each positive when it takes lift off, its trailing edge up. That model turns
    the nose with its rotors, so both ruddervators follow the one tail surface.

    The model's allocation drives all three hard, to their stops for seconds at a time, at speeds where they
    carry almost nothing: on the pad and hovering in a wind, moving off in a hover, the ends of a conversion.
    A panel is therefore drawn by what it does in the air: below the speed at which the wing takes over
    (`wing_speed_mps`, the package's attached-flow speed) its angle is scaled by the dynamic pressure it has of
    what it has at that speed, and from there up it is the model's angle.
    The model's surfaces also travel further (32 deg) than the as-built aircraft's: the drawn panel stops where
    the aircraft's does."""
    carried = min(1., (airspeed_mps / wing_speed_mps) ** 2)
    angles = (-surfaces["WingL"], -surfaces["WingR"], -surfaces["Elevator"], -surfaces["Elevator"])
    return [max(-stop, min(stop, carried * angle)) for angle, stop in zip(angles, KP2C_PANEL_STOPS_DEG)]


def _aircraft(asset_root, identifier, settings, physical, family):
    folder = f"drone_{identifier}"
    asset = json.loads((asset_root / folder / "asset.json").read_text(encoding="utf-8"))
    assets = f"/visual-assets/aircraft/civilian/{folder}"
    parts = asset["moving_parts"]
    propellers = parts["propellers"]
    dynamics = resolve_flight(family, identifier)
    if (physical["mass_kg"] != dynamics.mass_kg or len(propellers) != dynamics.rotor_count or
            len({p["node"] for p in propellers}) != dynamics.rotor_count or
            (family == "multirotor" and len((parts.get("tilt") or {}).get("nodes", [])) != dynamics.tilt_count)):
        raise ValueError(f"기체의 질량, 로터와 틸트 표시 구성을 확인하세요. {identifier}")
    if identifier in ("compact", "camera", "utility"):
        # The original quad assets store blade handedness rather than render rotation.
        propellers = [dict(propeller, turn=-propeller["turn"]) for propeller in propellers]
    look = (dict(kp2c_appearance(asset), rotor_blades=2, control_surfaces=kp2c_panel_hinges(asset))
            if identifier == "kp2_mini" else
            {"model_url": f"{assets}/{asset['model']['path']}", "preview_url": f"{assets}/preview.webp"})
    if "attached_flow_speed_mps" in physical:
        # From this airspeed the field flight draws its control surfaces as the flight model holds them.
        look["wing_speed_mps"] = physical["attached_flow_speed_mps"]
    return {"id": identifier, **settings, "dynamics": dynamics.reference(),
            "mass_kg": physical["mass_kg"], "clearance_m": physical["body_clearance_m"],
            "span_m": asset["display"]["extent"]["width_x"],
            **look, "propellers": propellers, "tilt": parts.get("tilt"), "gimbal_node": parts.get("camera", {}).get("node"),
            "camera_offset_m": CAMERA_OFFSETS[identifier]}


def read_catalog(site_path, physical_profiles, asset_root):
    site = json.loads(site_path.read_text(encoding="utf-8"))
    models = [dict(_aircraft(asset_root, identifier, settings, physical_profiles[identifier], "multirotor"),
                   rotor_span_m=physical_profiles[identifier]["motor_diagonal_m"])
              for identifier, settings in OPERATING_PROFILES.items()]
    for model in models:
        rig = physical_profiles[model["id"]].get("reality_cameras")
        if rig:
            model["reality_cameras"] = rig
        model["heading_deg"] = site.get("launch_headings_deg", {}).get(model["id"], site.get("heading_deg", 0.))
        if len(model["propellers"]) > 4 or model["tilt"]:
            model["collision_radius_m"] = model["span_m"] / 2
    return {"schema_version": 1, "family": "multirotor", "site": site, "models": models,
            "modes": MODES, "scenarios": scenario_catalog(site)}


def read_runway_catalog(site_path, physical_profiles, asset_root):
    site = json.loads(site_path.read_text(encoding="utf-8"))
    models = []
    for identifier, settings in CONVENTIONAL_PROFILES.items():
        physical = physical_profiles[identifier]
        aircraft = _aircraft(asset_root, identifier, settings, physical, "conventional")
        for field in ("wingspan_m", "rotation_speed_mps", "approach_speed_mps", "cruise_speed_mps"):
            aircraft[field] = physical[field]
        models.append(aircraft)
    scenarios = [
        {"id": "departure", "name": "한강 방향 이륙", "name_en": "Han River departure",
         "description": "활주 이륙 후 왼쪽 선회, 한강 위 경유점 통과",
         "description_en": "Take off along the runway, then turn left through the river gate.",
         "waypoints": site["runway"]["departures"],
         "departure_paths": {model["id"]: departure_path(site["runway"]["departures"], model["cruise_speed_mps"])
                             for model in models}},
        {"id": "free", "name": "자유 비행", "name_en": "Free flight",
         "description": "스로틀과 피치로 이륙, 직접 비행과 착륙 연습",
         "description_en": "Set throttle and pitch, take off, then practice flight and landing.", "waypoints": []},
    ]
    return {"schema_version": 1, "family": "conventional", "site": site, "models": models,
            "modes": {"normal": {"name": "일반", "name_en": "Normal"}}, "scenarios": scenarios}


def select_flight(values, request):
    model = next((item for item in values["models"] if request.get("model") == item["id"]), None)
    scenario = next((item for item in values["scenarios"] if request.get("scenario") == item["id"]), None)
    mode = request.get("mode", "normal")
    if model is None or scenario is None or not isinstance(mode, str) or mode not in values["modes"]:
        raise ValueError("선택한 기체, 임무 또는 비행 모드를 찾을 수 없습니다.")
    return model, scenario, mode


def wind_ned(wind):
    """The air's velocity (north, east, down) in m/s for a flight's wind setting: the earlier
    on/off light wind, or {speed_mps, from_deg} - a speed up to 15 m/s blowing from a bearing."""
    if isinstance(wind, bool):
        return (2.6, -.9, 0.) if wind else (0., 0., 0.)
    if not isinstance(wind, dict):
        raise ValueError("바람 설정 형식이 올바르지 않습니다.")
    speed, origin = wind.get("speed_mps", 0), wind.get("from_deg", 0)
    if not all(isinstance(value, (int, float)) and not isinstance(value, bool) for value in (speed, origin)):
        raise ValueError("바람 설정 형식이 올바르지 않습니다.")
    if not 0 <= speed <= 15 or not -360 <= origin <= 720:
        raise ValueError("풍속은 0~15 m/s, 풍향은 0~360°로 정하세요.")
    bearing = radians(origin)
    return (-speed * cos(bearing), -speed * sin(bearing), 0.)
