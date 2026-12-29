"""Simulation setup and operating profiles for the civil drone domain.

The pilot's modes, the wind a pilot sets and the angles of the KP2C's panels are calculated in C++: src/mission_catalog.cpp."""

import json

from engine.dynamics import resolve_flight
from foundation.native import load
from models.visual_catalog import KP2_NAMES, display_files
from .scenarios import departure_path, scenario_catalog

_native = load('mission_catalog')
wind_ned = _native.wind_ned
kp2c_runway_panels = _native.kp2c_runway_panels
kp2c_field_panels = _native.kp2c_field_panels
# How far each of the KP2C's panels turns either way (deg): the as-built aircraft's stops (vdt_kp2 `surface_limits_deg`).
KP2C_PANEL_STOPS_DEG = _native.KP2C_PANEL_STOPS_DEG

# With the share of the aircraft's own speed, climb and turn rate that a full stick asks for.
MODES = {
    "cinema": {"name": "시네마", "name_en": "Cine", **_native.mode_limits("cinema")},
    "normal": {"name": "일반", "name_en": "Normal", **_native.mode_limits("normal")},
    "sport": {"name": "스포츠", "name_en": "Sport", **_native.mode_limits("sport")},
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


def kp2c_panel_hinges(asset):
    """The display's hinge for each panel: its node, the axis in the node's frame and its place in `surface_deg`."""
    axes = {hinge["name"]: hinge["axis"] for hinge in asset["vdt_visual"]["control_surfaces"]}
    return [dict(node=name, axis=axes[name], channel=channel, sign=1) for channel, name in enumerate(KP2C_PANELS)]


# Its wheels and steered nose leg take the two places the page adds after the panels' (ui/panel_angles.js 'reported'):
# the nose leg goes with the flight model's rudder, the wheels with the ground under them.
KP2C_GEAR_CHANNELS = ("nose_steer", "wheels")


def kp2c_running_gear(asset):
    """The display's hinges for the nose leg and the wheels, and where the page takes their angles from."""
    nodes = asset["vdt_visual"]["running_gear"]["nodes"]
    radius = max(part["radius_m"] for part in nodes if "radius_m" in part)
    hinges = [dict(node=part["name"], axis=part["axis"], channel=len(KP2C_PANELS) + KP2C_GEAR_CHANNELS.index(part["channel"]),
                   sign=radius / part.get("radius_m", radius)) for part in nodes]
    return hinges, {"source": "reported", "panels": len(KP2C_PANELS), "wheel_radius_m": radius}


# The panels of the fixed-wing drones turn by angles the page works out from each report (ui/panel_angles.js), in the
# channels their asset names. The conventional flights report their aileron, elevator and rudder. The lift and pusher
# aircraft is turned by its lift rotors at every speed and its flight model commands no surface, so its panels show the
# deflection that would make the turn it reports. Mass moments: its model package. Moment coefficients: the high-wing
# trainer's (civil_fixed_wing profiles.json).
PANEL_CHANNELS = ("left_aileron", "right_aileron", "elevator", "rudder", "wheels")
PANEL_ANGLES = {
    "high_wing": {"source": "runway_loads"},
    "powered_glider": {"source": "runway_loads"},
    "vtol_pusher": {
        "source": "motion", "wing_area_m2": .58, "span_m": 2.2, "chord_m": .264, "reference_speed_mps": 14.,
        "inertia_kgm2": [.19, .92, .93], "limit_deg": 20., "servo_response_s": .12,
        "roll": {"damping": -.56, "sideslip": -.10, "control": .26},
        "pitch": {"damping": -7.5, "alpha": -.42, "control": .86},
        "yaw": {"damping": -.28, "sideslip": .14, "control": .22},
    },
}


def panel_angles(identifier, parts):
    """Where a drawn aircraft's panel angles come from, and the hinge of each panel, rod and wheel in the display's form."""
    if identifier not in PANEL_ANGLES:
        return {}
    wheels = {wheel["node"]: wheel["radius"] for leg in parts.get("landing_gear", {}).get("legs", []) for wheel in leg["wheels"]}
    radius = max(wheels.values(), default=None)
    hinges = [dict(node=part["name"], axis=part["axis"], channel=PANEL_CHANNELS.index(part["channel"]),
                   sign=radius / wheels[part["name"]] if part["name"] in wheels else 1)
              for part in parts["control_surfaces"]["nodes"]]
    return {"panel_angles": {**PANEL_ANGLES[identifier], **({"wheel_radius_m": radius} if radius else {}), "hinges": hinges}}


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
    if identifier == "kp2_mini":
        gear, angles = kp2c_running_gear(asset)
        look = dict(kp2c_appearance(asset), rotor_blades=2, control_surfaces=kp2c_panel_hinges(asset) + gear, panel_angles=angles)
    else:
        look = {"model_url": f"{assets}/{asset['model']['path']}?v={asset['model']['sha256'][:12]}", "preview_url": f"{assets}/preview.webp"}
    if "attached_flow_speed_mps" in physical:
        # From this airspeed the field flight draws its control surfaces as the flight model holds them.
        look["wing_speed_mps"] = physical["attached_flow_speed_mps"]
    return {"id": identifier, **settings, "dynamics": dynamics.reference(),
            "mass_kg": physical["mass_kg"], "clearance_m": physical["body_clearance_m"],
            "span_m": asset["display"]["extent"]["width_x"],
            **look, **panel_angles(identifier, parts), "propellers": propellers, "tilt": parts.get("tilt"), "gimbal_node": parts.get("camera", {}).get("node"),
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
