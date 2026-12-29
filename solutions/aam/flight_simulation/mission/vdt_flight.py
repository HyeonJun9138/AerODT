"""KP2 handling tests and pilot commands in the civil DroneSim workspace."""

import json
from math import atan2, degrees, hypot
from engine import dynamics
from foundation.native import load
from models.vdt_kp2 import definition, PROFILES
from engine.simulation.control.simple_flight.vdt_transition import transition_options
from models.visual_catalog import KP2_NAMES
from .catalog import MODES, kp2c_appearance
from .manual_gate import turnaround_facts
from .vdt_turn_course import plot_path, turn_waypoints

_native = load('vdt_flight')

# Both exteriors are derived from the same four authored KP-2 panels. The FDM's
# positive aileron command produces negative roll (port trailing edge up).
SURFACE_BINDINGS = {
    "KP2_control_surface_0": (0, -1),
    "KP2_control_surface_3": (0, 1),
    "KP2_control_surface_2": (1, 1),
    "KP2_control_surface_1": (2, 1),
}

# How far round a view's camera and the aircraft the photo buildings are kept (m).
PHOTO_BUILDINGS_FOLLOW_M = 4000

SCENARIOS = [
    (
        "free",
        "수동 조종",
        "Manual flight",
        "이륙 후 조종키와 틸트로 비행합니다.",
        "Fly with the sticks and tilt controls.",
    ),
    (
        "conversion",
        "천이, 순항, 착륙 시험",
        "Conversion and landing",
        "이륙 후 자동으로 천이, 순항, 호버 복귀와 착륙을 수행합니다.",
        "Take off to run a closed-loop conversion, cruise, hover recovery and landing.",
    ),
    (
        "step",
        "수직속도 계단응답",
        "Climb-rate step",
        "정지비행에서 1 m/s 상승 지령을 6초간 가하고 응답을 기록합니다.",
        "Apply a 1 m/s climb-rate step for six seconds from hover and record the response.",
    ),
    (
        "seoul_route", "서울 운항, 광나루 → 잠실", "Seoul flight, Gwangnaru to Jamsil",
        "출발 대기와 수직이륙 후 한강 경유점을 지나 잠실 모의 패드에 수직착륙하고 대기합니다.",
        "Stand by, take off vertically, fly the Hangang waypoints and park on the simulated Jamsil pad.",
    ),
]
TURN_CHECKS = {"seoul_turn_90": (90, 1), "seoul_turn_135": (135, -1)}

POWERTRAINS = tuple(dynamics.catalog()["vdt_executors"])
AERO_SETUPS = ("flight_trim", "source")


def open_kp2(identifier, package, *, origin, heading_for, powertrain, aero_setup,
             kfds_available, receipt, wind_ned_mps, wind_profile, wind_field=None):
    """Both flight rooms use the same plant, package checks and clock. The mission chooses the heading."""
    from communication.python.vdt_control import VdtSimpleFlight

    if powertrain not in POWERTRAINS or (powertrain == "kfds" and not kfds_available):
        raise ValueError("설치된 전동계 모델을 선택하세요.")
    if aero_setup not in AERO_SETUPS:
        raise ValueError("공력 설정을 확인하세요.")
    selected = dynamics.resolve_flight("vdt", identifier, powertrain=powertrain)
    if selected.engine == "vdt_python":
        from engine.dynamics.vdt import setup_refusal
        from engine.dynamics.vdt.definition import profile
        from engine.dynamics.vdt.runtime import VdtRuntime as Runtime
        refusal = setup_refusal(receipt, identifier)
        if refusal:
            raise ValueError(refusal)
        aircraft = profile(identifier)
        options = {"dt": selected.step_s}
    elif selected.engine == "vdt_jsbsim":
        from engine.runtime.vdt_kp2 import Kp2Runtime as Runtime
        aircraft = PROFILES[identifier]
        source = receipt.get("aero_source") if receipt and not receipt.get("imported") else None
        options = dict(package=package, aero_setup=aero_setup, aero_source=source)
        if powertrain == "kfds":
            from communication.python.vdt_kfds import original_exec
            options["original_fdm"] = original_exec()
    else:
        raise ValueError(f"KP-2 실행기를 확인하세요. {selected.engine}")
    heading = heading_for(aircraft)
    native = Runtime(identifier, VdtSimpleFlight, heading_deg=heading,
                     home=(origin["latitude"], origin["longitude"], origin["orthometric_height_m"]),
                     wind_ned_mps=wind_ned_mps, wind_profile=wind_profile, wind_field=wind_field, **options)
    if native.dt != selected.step_s or native.powertrain != powertrain:
        native.close()
        raise ValueError("선택한 동역학과 설치된 실행기의 전동계 또는 계산 주기가 다릅니다.")
    return native, heading


def vdt_start_heading(model, scenario, wind, profile=None):
    """Nose into a wind on the route's pad that the aircraft (`profile`, its plant's if not the package's) lands into."""
    threshold = (profile or PROFILES[model["id"]])["landing_alignment_wind_mps"]
    if scenario.get("procedure", scenario["id"]) == "seoul_route" and hypot(*wind[:2]) >= threshold:
        return degrees(atan2(-wind[1], -wind[0])) % 360
    return model["heading_deg"]


# The KP-2A flies as one aircraft (one AeroDB, one mass) in either of its two exteriors: the wheeled one every other
# AeroDT view flies, and the skid one (kp2a_skid). The exterior is a choice of look only.
KP2A_EXTERIORS = (("wheels", "kp2a", KP2_NAMES["kp2a"], "바퀴 착륙장치", "Wheeled landing gear"),
                  ("skid", "kp2a_skid", KP2_NAMES["kp2a_skid"], "스키드 착륙장치", "Skid landing gear"))


def kp2a_exterior(assets, folder, span):
    """What the flight display needs to draw one KP-2A exterior: its flown model, the parts that move and how big."""
    asset = json.loads((assets / folder / "asset.json").read_text(encoding="utf-8"))
    base = f"/visual-assets/aircraft/civilian/{folder}"
    visual = asset["flight_visual"]
    preview = "practice.webp" if (assets / folder / "practice.webp").is_file() else asset["thumbnail"]["path"]
    rotors = visual["rotors"]
    axes = {hinge["name"]: hinge["axis"] for hinge in rotors["control_surfaces"]["nodes"]}
    return dict(
        model_url=f"{base}/{visual['path']}?v={visual['sha256'][:12]}",
        preview_url=f"{base}/{preview}",
        clearance_m=0.0,
        visual_scale=span / visual["measured_extent_m"],
        propellers=[dict(node=part["name"], axis=[0, 1, 0], turn=part["turn"]) for part in rotors["nodes"]],
        # The tilt actuators go with the nacelles (drone_scene.js poses them with rotor_linkage.js).
        tilt=dict(axis=[0, 0, 1], nodes=[part["name"] for part in rotors["tilt"]["nodes"]],
                  links=rotors["tilt"].get("links", [])),
        control_surfaces=[dict(node=name, axis=axes[name], channel=channel, sign=sign)
                          for name, (channel, sign) in SURFACE_BINDINGS.items()],
    )


def vdt_catalog(field, assets):
    from engine.dynamics.vdt import available as has_delivery

    site = json.loads(field.read_text(encoding="utf-8"))
    # The field's photo buildings stop 1.6 km from the pad, which suits a drone that stays over the field.
    # This aircraft leaves it (Jamsil is 5.7 km away), so the buildings are kept this far round each view's
    # camera and the aircraft instead (drone_buildings.js).
    site.update(range_m=25000, pad_radius_m=6, photo_buildings_follow_m=PHOTO_BUILDINGS_FOLLOW_M)
    models = []
    delivery = has_delivery()
    for ident, profile in PROFILES.items():
        full = ident == "kp2a_v04"
        m = definition(ident)
        folder = "kp2a" if full else "drone_kp2_mini"
        asset = json.loads((assets / folder / "asset.json").read_text(encoding="utf-8"))
        if full:
            # The aircraft every other AeroDT view flies (four seats and a baggage bay, all four surface hinges).
            # Until 2026-11-29 this was the September rig `flight_model.glb`: six seats, and its cabin floor
            # showed through the belly from below.
            looks = [dict(kp2a_exterior(assets, where, m.span), exterior=key, name=name, name_en=name,
                          purpose=f"{ko}, {ident}", purpose_en=f"{en}, {ident}")
                     for key, where, name, ko, en in KP2A_EXTERIORS]
            drawn = {key: looks[0][key] for key in ("model_url", "preview_url", "clearance_m", "visual_scale",
                                                    "propellers", "tilt", "control_surfaces")}
        else:
            props, tilt = (asset["moving_parts"][k] for k in ("propellers", "tilt"))
            scale = m.span / asset["display"]["wing_span_m"]
            visual = asset["vdt_visual"]
            axes = {hinge["name"]: hinge["axis"] for hinge in visual["control_surfaces"]}
            drawn = dict(**kp2c_appearance(asset),
                         clearance_m=asset["display"]["ground_clearance_m"] * scale, visual_scale=scale,
                         propellers=props, tilt=tilt,
                         control_surfaces=[dict(node=name, axis=axes[name], channel=channel, sign=sign)
                                           for name, (channel, sign) in SURFACE_BINDINGS.items()])
            looks = None
        models.append(
            dict(
                id=ident,
                name=KP2_NAMES[folder],
                name_en=KP2_NAMES[folder],
                purpose="전기추진 전방 틸트로터, " + ident,
                purpose_en="Electric front tiltrotor, " + ident,
                dynamics_options={drive: dynamics.resolve_flight("vdt", ident, powertrain=drive).reference()
                                  for drive in POWERTRAINS if drive != "vdt_dynamic" or delivery},
                mass_kg=m.mass,
                span_m=m.span,
                rotor_span_m=m.span,
                minimum_pixel_size=0,
                handling=profile["handling"],
                rotor_blur=not full,
                model_yaw_offset_deg=-90 if full else 0,
                camera_offset_m=[m.chord * 0.65, m.span * 0.14],
                camera_hfov_deg=78,
                **drawn,
                **({"exteriors": looks} if looks else {}),
                **turnaround_facts(ident),
                cruise_supported=True,
                front_tilt_default_deg=90.0,
                heading_deg=250.0,
                rotor_blades=m.blades,
                rotor_diameter_m=m.diameter,
                hover_rpm=m.hover_rps * 60,
                speed_mps=profile["cruise_mps"],
                climb_mps=profile["climb_mps"],
                descent_mps=profile["descent_mps"],
                yaw_rate_deg_s=profile["yaw_rate_deg_s"],
                takeoff_height_m=25.0 if full else 12.0,
                collision_radius_m=m.span / 2,
                color="#97c7d6",
            )
        )
    scenarios = [
        dict(id=i, name=ko, name_en=en, description=d, description_en=e,
             waypoints=site["missions"]["vdt_seoul"]["waypoints"] if i == "seoul_route" else [])
        for i, ko, en, d, e in SCENARIOS
    ]
    route = site["missions"]["vdt_seoul"]["waypoints"]
    for identifier, (sweep, direction) in TURN_CHECKS.items():
        item = dict(id=identifier, procedure="seoul_route", name=f"서울 선회 시험, {sweep}° S자",
                    name_en=f"Seoul turn check, {sweep}° S-turn",
                    description=f"광나루에서 이륙해 180° 되돌이와 좌우 {sweep}° 연속 선회를 거쳐 잠실 모의 패드에 착륙합니다.",
                    description_en=f"Fly a 180° reversal and opposing {sweep}° turns before landing on the Jamsil simulation pad.",
                    waypoints=[])
        routes = {}
        for model in models:
            points = turn_waypoints(route[-1], route[0]["altitude_m"], model["speed_mps"], sweep, direction)
            routes[model["id"]] = dict(item, waypoints=points, ground_track=plot_path(points))
        scenarios.append(dict(item, aircraft_routes=routes))
    return dict(schema_version=1, family="vdt", site=site, models=models, modes=MODES, scenarios=scenarios)


class KP2Flight:
    """What a KP-2 flight in C++ has from Python: the engine chosen for it, the end of its aircraft, and what its tuning and
    transition panels offer, from the files of the aircraft."""

    def __init__(self, runtime, site, profile, *mission, setup_receipt=None, **options):
        self.dynamics = dynamics.resolve_flight("vdt", profile["id"], powertrain=runtime.powertrain)
        self.setup_receipt = setup_receipt
        super().__init__(runtime, site, profile, *mission, dynamics=self.dynamics.reference(), **options)

    def close(self, error=None, *, status="completed"):
        try:
            self.runtime.close()
        finally:
            super().close(error, status=status)

    @property
    def transition(self):
        return self.runtime.controller.transition

    def tuning_presets(self):
        """The tuning presets this flight may fly with: the package's, then any given to this flight alone."""
        return {**self.runtime.model.profile.get("tuning_presets", {}), **getattr(self, "extra_presets", {})}

    def instruments(self):
        presets = self.tuning_presets()
        return dict(
            setup=self.setup_receipt,
            presets=[dict(id=key, name=p["name"], name_en=p.get("name_en", p["name"]), summary=p.get("summary", ""),
                          summary_en=p.get("summary_en", p.get("summary", ""))) for key, p in presets.items()],
            transition_modes={direction: transition_options(direction) for direction in self.transition.selected},
            properties=sorted(self.runtime.catalog),
            defaults=self.runtime.controller.defaults,
            physics_step_s=self.runtime.dt,
            control_step_s=self.runtime.dt * self.runtime.control_ticks,
        )


class VdtFlight(KP2Flight, _native.VdtFlight):
    """A flight by hand or through a test procedure: include/aerodt/solutions/aam/flight_simulation/vdt_flight.hpp"""
