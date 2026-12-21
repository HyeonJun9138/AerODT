"""KP2 handling tests and pilot commands in the civil DroneSim workspace."""

import json
from math import atan2, degrees, hypot, radians, remainder, sin, sqrt
from digital_twin import dynamics
from digital_twin.model_library.vdt_kp2 import definition, PROFILES
from digital_twin.simulation.control.simple_flight.vdt_transition import transition_options
from digital_twin.model_library.visual_catalog import KP2_NAMES
from .catalog import MODES, kp2c_appearance, wind_ned
from .flight import DroneFlight, PilotInput
from .vdt_seoul_route import flare_velocity, flare_yaw_rate, pad_error, route_command
from .vdt_turn_course import plot_path, turn_waypoints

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
        "천이·순항·착륙 시험",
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
        "seoul_route", "서울 운항 · 광나루 → 잠실", "Seoul flight · Gwangnaru to Jamsil",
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
        from digital_twin.dynamics.vdt import setup_refusal
        from digital_twin.dynamics.vdt.definition import profile
        from digital_twin.dynamics.vdt.runtime import VdtRuntime as Runtime
        refusal = setup_refusal(receipt, identifier)
        if refusal:
            raise ValueError(refusal)
        aircraft = profile(identifier)
        options = {"dt": selected.step_s}
    elif selected.engine == "vdt_jsbsim":
        from digital_twin.runtime.vdt_kp2 import Kp2Runtime as Runtime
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
    from digital_twin.dynamics.vdt import available as has_delivery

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
                purpose="전기추진 전방 틸트로터 · " + ident,
                purpose_en="Electric front tiltrotor · " + ident,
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
        item = dict(id=identifier, procedure="seoul_route", name=f"서울 선회 시험 · {sweep}° S자",
                    name_en=f"Seoul turn check · {sweep}° S-turn",
                    description=f"광나루에서 이륙해 180° 되돌이와 좌우 {sweep}° 연속 선회를 거쳐 잠실 모의 패드에 착륙합니다.",
                    description_en=f"Fly a 180° reversal and opposing {sweep}° turns before landing on the Jamsil simulation pad.",
                    waypoints=[])
        routes = {}
        for model in models:
            points = turn_waypoints(route[-1], route[0]["altitude_m"], model["speed_mps"], sweep, direction)
            routes[model["id"]] = dict(item, waypoints=points, ground_track=plot_path(points))
        scenarios.append(dict(item, aircraft_routes=routes))
    return dict(schema_version=1, family="vdt", site=site, models=models, modes=MODES, scenarios=scenarios)


class VdtFlight(DroneFlight):
    def __init__(self, *args, setup_receipt=None, wind_resolver=None, initial_wind=None, **kwargs):
        super().__init__(*args, fixed_area=True, **kwargs)
        self.dynamics = dynamics.resolve_flight("vdt", self.profile["id"], powertrain=self.runtime.powertrain)
        self.setup_receipt = setup_receipt
        self.scenario = self.scenario.get("aircraft_routes", {}).get(self.profile.get("id"), self.scenario)
        self.seoul_operation = self.scenario.get("procedure", self.scenario["id"]) == "seoul_route"
        self.turn_course = any("arc" in waypoint for waypoint in self.scenario["waypoints"])
        self.wind_resolver = wind_resolver
        north, east = self.runtime.base_wind[:2]
        self.wind_target = dict(initial_wind or dict(speed_mps=hypot(north, east),
            from_deg=degrees(atan2(-east, -north)) % 360 if north or east else 0., kind=self.runtime.wind_profile))
        self._wind_guidance()
        self.test_phase = "idle"
        self.phase_start = 0.0
        self.stable_s = None
        self.metrics = {}
        self.failure_reason = None
        self.failed_stage = None
        self.flare_wait_start = None
        self.flare_saw_gust = False
        self.flare_released = False
        self.armed_test = False
        self._landing_input_ready = False
        self.arrival_transition = "auto"
        self.arrival_height = None
        self.arrival_hover_height = None
        self.runtime.controller.transition.height_bounds = (4., self.ceiling_m)

    @property
    def transition(self):
        return self.runtime.controller.transition

    def cruise_mps(self):
        """The cruise airspeed the controller flies, as the active tuning preset sets it."""
        return self.runtime.controller.cfg("cruise_mps")

    def braking_mps2(self):
        """The controller's deceleration limit, as the active tuning preset sets it."""
        controller = self.runtime.controller
        mode = self.transition.selected["reverse"]
        if mode != "auto":
            return self.transition.deceleration_for(mode)
        return controller.cfg("deceleration_limit_mps2", controller.cfg("acceleration_limit_mps2"))

    def apply_tuning(self, name, preset):
        """Fly with a controller tuning preset (profiles.json `tuning_presets`); None returns to the profile."""
        self.runtime.controller.apply_tuning(name, preset)
        self._event("tuning_preset", time_s=self.runtime.tick * self.runtime.dt, preset=name)

    def _preset_refusal(self, preset):
        """Why the tuning cannot change now, or None. A new preset applies its limits at once, so
        it changes only on the ground or in settled manual flight with the sticks centred."""
        if self.armed_test:
            return "자동 시험 중에는 튜닝 프리셋을 바꿀 수 없습니다."
        s = self.runtime.observe()
        if s["grounded"]:
            return None
        if self.phase != "flying" or self.paused:
            return "튜닝 프리셋은 지상이나 수동 비행 중에 바꾸세요."
        if self.controls != PilotInput() or abs(s["roll_deg"]) > 5 or abs(s["climb_mps"]) > 1:
            return "조종간을 놓고 수평으로 안정된 뒤 튜닝 프리셋을 바꾸세요."
        # front_tilt_deg is measured from horizontal: 90 in hover, 0 wing-borne.
        if s["front_tilt_deg"] >= 89.5:
            if hypot(s["north_mps"], s["east_mps"]) <= 1.0:
                return None
            return "정지비행에서는 멈춘 뒤 튜닝 프리셋을 바꾸세요."
        if s["front_tilt_deg"] <= 0.5:
            profile, values = self.runtime.model.profile, (preset or {}).get("profile", {})
            handling = {**profile["handling"][self.mode], **(preset or {}).get("handling", {}).get(self.mode, {})}
            lowest = 1.1 * values.get("full_tilt_mps", profile["full_tilt_mps"])
            highest = values.get("cruise_mps", profile["cruise_mps"]) + handling["speed_up_mps"] + 2
            speed = s["airspeed_mps"]
            if lowest <= speed <= highest and abs(speed - s["vdt"]["control"]["speed_ref_mps"]) <= 3:
                return None
            return "순항 속도가 안정되고 새 프리셋의 순항 범위 안일 때 바꾸세요."
        return "틸트가 끝까지 서거나 누운 뒤 튜닝 프리셋을 바꾸세요."

    def set_input(self, axes):
        pilot = PilotInput.parse(axes)
        if self.phase == "landing" and not self.paused and not self.armed_test:
            if pilot == PilotInput():
                self._landing_input_ready = True
            elif self._landing_input_ready and self._can_resume_manual(self.runtime.observe()):
                self.action("cancel_assist")
        self.controls = pilot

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

    def _wind_guidance(self):
        profile = self.runtime.model.profile
        speed = hypot(*self.runtime.base_wind[:2])
        self.turbulence_flare = (
            profile.get("turbulence_flare") if self.seoul_operation and self.runtime.wind_profile == "turbulence"
            and speed > .35 * profile["cruise_mps"] else None
        )
        self.veering_approach = (
            profile.get("veering_approach") if self.seoul_operation and self.runtime.wind_profile == "veer"
            and speed >= profile["landing_alignment_wind_mps"] else None
        )
        self._reset_rollout()

    def can_change_wind(self):
        return self.phase != "collision" and self.test_phase not in ("complete", "failed")

    def change_wind(self, value):
        if not self.can_change_wind():
            raise ValueError("이미 종료된 시험입니다.")
        if not isinstance(value, dict) or not {"speed_mps", "from_deg"} <= value.keys():
            raise ValueError("풍향과 풍속을 함께 지정하세요.")
        if self.wind_resolver:
            target, inputs = self.wind_resolver(value)
        else:
            if value.keys() - {"speed_mps", "from_deg", "profile"}:
                raise ValueError("이 비행의 바람 설정을 확인하세요.")
            inputs = wind_ned(value), value.get("profile", "steady"), None
            target = dict(speed_mps=value["speed_mps"], from_deg=value["from_deg"] % 360, kind=inputs[1])
        self.runtime.change_wind(*inputs)
        self.wind_target = target
        self._wind_guidance()
        self.flare_wait_start = None
        self.flare_saw_gust = False
        self._event("wind_change", time_s=self.runtime.tick * self.runtime.dt, **target)

    def _reset_rollout(self):
        self.rollout_gust = None
        self.runtime.controller.rollout_trim = self.runtime.model.profile.get("ground_wind_trim")
        if self.turbulence_flare and (rollout := self.turbulence_flare.get("rollout")):
            # Only this flight's controller uses the new schedule.
            self.runtime.controller.rollout_trim = {**self.runtime.model.profile["ground_wind_trim"], **rollout}
            self.rollout_gust = rollout.get("vertical_gust")

    def _rollout_wind(self, height, down):
        # A sharp change in normal load makes a large steering correction
        # rock the gear. Latch the lower gain through spool-down and rebounds.
        gust = self.rollout_gust
        if gust and height < gust["height_m"] and abs(down) > gust["speed_mps"]:
            control = self.runtime.controller
            control.rollout_trim = {**control.rollout_trim, "crossload": gust["crossload"]}
            self.rollout_gust = None

    def _stage(self, stage, t):
        self.test_phase, self.phase_start, self.stable_s = stage, t, None
        self._event("test_phase", stage=stage, time_s=t)

    def action(self, action, value=None):
        t = self.runtime.tick * self.runtime.dt
        route = self.seoul_operation
        if action == "takeoff" and route and (self.armed_test or self.snapshot()["distance_m"] > self.site["pad_radius_m"]):
            raise ValueError("운항은 출발 패드에서 시작하세요.")
        if action == "playback_speed":
            return super().action(action, value)
        elif action == "watch":
            if (
                not isinstance(value, list)
                or len(value) > 32
                or any(type(k) is not str or k not in self.runtime.catalog for k in value)
            ):
                raise ValueError("목록에서 최대 32개 신호를 선택하세요.")
            self.runtime.raw_keys = tuple(dict.fromkeys(value))
        elif action == "tune":
            self.runtime.controller.tune(value)
            self._event("controller_gains", time_s=t, gains=dict(self.runtime.controller.gains))
        elif action == "preset":
            presets = self.tuning_presets()
            name = None if value in (None, "standard") else value
            if name is not None and (type(name) is not str or name not in presets):
                raise ValueError("튜닝 프리셋을 확인하세요.")
            if name is not None:
                # A malformed package entry is refused with its own reason before the flight state is judged.
                self.runtime.controller.check_tuning(presets[name])
            refusal = self._preset_refusal(presets.get(name) if name else None)
            if refusal:
                raise ValueError(refusal)
            self.apply_tuning(name, presets.get(name) if name else None)
        elif action == "transition_mode":
            if not isinstance(value, dict) or any(type(value.get(k)) is not str for k in ("direction", "mode")):
                raise ValueError("출발 또는 복귀 틸트 시나리오를 확인하세요.")
            self.transition.select(value["direction"], value["mode"])
            self._event("transition_mode", time_s=t, direction=value["direction"], mode=value["mode"])
        elif action == "tilt":
            if value is not None and (type(value) not in (int, float) or not 0 <= value <= 90):
                raise ValueError("수직 기준 0~90° 또는 자동 틸트를 선택하세요.")
            if self.phase != "flying" or self.paused or self.armed_test:
                raise ValueError("수동 비행 중에 틸트 지령을 설정하세요.")
            if value in (0, 90) and self.cruise_requested != (value == 90):
                # The endpoints transfer the speed reference along with the hinge.
                super().action("cruise", value == 90)
            self.runtime.controller.manual_tilt = value
            self._event("tilt_reference", time_s=t, degrees=value)
        else:
            previous_input = self.controls
            super().action(action, value)
            if action == "land":
                # A key held across the command keeps sending identical packets until release.
                self._landing_input_ready = previous_input == PilotInput()
            if action == "takeoff" and self.scenario["id"] != "free":
                self._reset_rollout()
                self.armed_test = True
                self.metrics = {}
                self.failure_reason = None
                self.failed_stage = None
                self.flare_wait_start = None
                self.flare_saw_gust = False
                self.flare_released = False
                self.mission_complete = False
                self.mission_index = 0
                self._stage("depart_wait" if route else "climb", t)
            elif action in ("land", "return", "cancel_assist", "cruise") and self.armed_test:
                self.armed_test = False
                self._stage("manual", t)

    def _request_hover(self):
        super()._request_hover()
        self.runtime.controller.manual_tilt = None

    def _pilot_velocity(self, state):
        north, east, climb, turn = super()._pilot_velocity(state, cruise_steering=self.controls.right)
        if not self.cruise_requested:
            return north, east, climb, turn
        limits = self.runtime.controller.handling(self.mode)
        axes = self.controls
        # Scale the range-limited horizontal input into a cruise airspeed offset.
        offset_limit = limits["speed_up_mps" if axes.forward >= 0 else "speed_down_mps"]
        speed_scale = offset_limit / (MODES[self.mode]["horizontal"] * self.profile["speed_mps"])
        # Blend rotorcraft climb authority into a flight-path angle as the wings take over.
        # front_tilt_deg is measured from horizontal (90° in hover).
        wing = max(0.0, min(1.0, (25 - state["front_tilt_deg"]) / 20))
        angle = limits["climb_angle_deg" if axes.climb >= 0 else "descent_angle_deg"]
        wing_climb = state["airspeed_mps"] * sin(radians(angle) * axes.climb)
        climb += wing * (wing_climb - climb)
        # Reserve braking distance as a fast climb or descent approaches the field limits.
        # Reserve two seconds of measured motion for the pitch response before braking.
        room = (self.ceiling_m - state["altitude_m"] - 2 * max(0.0, state["climb_mps"])
                if climb >= 0 else state["altitude_m"] - 4.0 - 2 * max(0.0, -state["climb_mps"]))
        room = max(0.0, room)
        vertical_limit = min(0.4 * room, sqrt(3.0 * room))
        climb = max(-vertical_limit, min(vertical_limit, climb))
        return north * speed_scale, east * speed_scale, climb, turn

    def _steady(self, condition, now, duration):
        if not condition:
            self.stable_s = None
            return False
        if self.stable_s is None:
            self.stable_s = now
        return now - self.stable_s >= duration

    def _guidance(self, state):
        if self.armed_test and self.test_phase == "land" and self.rollout_gust:
            self._rollout_wind(state["altitude_m"], state["vdt"]["wind"]["ned_mps"][2])
        command = self._flight_command(state)
        if self.veering_approach and self.armed_test and self.test_phase == "land":
            return command
        landing = self.phase in ("landing", "return_descend")
        # At an idle hover stick, weathercock in high wind to preserve altitude.
        # Any pilot yaw or translation immediately takes authority again.
        idle_hover = (self.phase == "flying" and not self.cruise_requested and not self.armed_test
                      and not any((self.controls.forward, self.controls.right, self.controls.yaw)))
        assisted = idle_hover or self.phase in ("takeoff", "return_climb", "return_travel") or (
            self.armed_test and self.test_phase in ("climb", "hover", "step", "recover"))
        if not (assisted or landing) or state["grounded"]:
            return command
        wind_n, wind_e, _ = state["vdt"]["wind"]["ned_mps"]
        speed = hypot(wind_n, wind_e)
        groundspeed = hypot(state["north_mps"], state["east_mps"])
        profile = self.runtime.model.profile
        mean_speed = hypot(*self.runtime.base_wind[:2])
        veering_final = (self.armed_test and self.seoul_operation and self.runtime.wind_profile == "veer"
                         and mean_speed > profile["hover_trim_groundspeed_mps"])
        gust_approach = (landing and self.runtime.wind_profile != "steady" and state["front_tilt_deg"] >= 87
                         and (veering_final or mean_speed > 0.35 * profile["cruise_mps"]))
        aligning = (speed >= profile["hover_wind"]["alignment_cruise_fraction"] * self.profile["speed_mps"]
                    and state["front_tilt_deg"] > 60 and groundspeed < 7)
        vertical = state["front_tilt_deg"] >= 87
        if landing and not vertical and (assist := profile.get("rotor_crossflow", {}).get("hover_yaw")):
            # A one-sided turn from the vertical stop still needs the hover
            # heading command. The mean angle alone would interrupt the turn.
            a, b = sorted(state["vdt"]["tilt_from_vertical_deg"])
            vertical = (a <= .01 and b <= assist["max_tilt_deg"] + .01
                        and state["vdt"]["control"]["tilt_ref_deg"] <= .01)
        landing_hover = landing and speed >= profile["landing_alignment_wind_mps"] and vertical and groundspeed <= 1
        if not (aligning or landing_hover or gust_approach):
            return command
        # Unload the broadside of the wing during automatic low-speed flight.
        # On final also align the unbraked wheels before descending.
        destination_approach = self.armed_test and self.seoul_operation and landing
        if destination_approach and not veering_final and mean_speed >= profile["landing_alignment_wind_mps"]:
            wind_n, wind_e = self.runtime.base_wind[:2]
        into_wind = degrees(atan2(-wind_e, -wind_n))
        heading_ref = state["vdt"]["control"]["heading_ref_deg"]
        yaw = max(-24.0, min(24.0, 1.2 * remainder(into_wind - heading_ref, 360)))
        north, east, climb, _ = command
        heading_error = abs(remainder(into_wind - state["heading_deg"], 360))
        if gust_approach:
            dn, de = pad_error(self, state) if destination_approach else (-state["north_m"], -state["east_m"])
            pad_distance = hypot(dn, de)
            over_pad = not (destination_approach or self.phase == "return_descend") or pad_distance <= 1
            if not over_pad:
                correction = min(0.68, 5.5 / pad_distance)
                north, east = dn * correction, de * correction
            veering = self.runtime.wind_profile == "veer"
            flare_speed = mean_speed * (1.05 if veering else 1.12)
            stable = (over_pad and groundspeed < 0.4 and heading_error < 12
                      and speed <= flare_speed and abs(state["vdt"]["rates_deg_s"][2]) < 10)
            # Hold a fixed clearance through a gust. The lighter aircraft needs
            # more recovery height as its wind speed approaches cruise speed.
            clearance = 2.0
            if veering:
                clearance += max(0.0, mean_speed - 0.4 * profile["cruise_mps"]) * 1.1
            height = state["altitude_m"]
            if destination_approach and (trim := self.turbulence_flare):
                if over_pad:
                    # Leave room for the observed crosswind on the unbraked
                    # gear, still relative to the surveyed centre of the pad.
                    correction_wind = (state["vdt"]["wind"]["ned_mps"] if trim.get("local_wind_trim")
                                       else self.runtime.base_wind)
                    north, east = flare_velocity(north, east, correction_wind, height, trim)
                wn, we, _ = state["vdt"]["wind"]["ned_mps"]
                yaw = flare_yaw_rate(yaw, speed, degrees(atan2(-we, -wn)), heading_ref, trim)
            if veering_final and not self.flare_released:
                # Settle above the pad, then take the start of a lull. Touching down late in a lull
                # can expose the unbraked wheels to the next broadside gust before they are parked.
                if height <= clearance + .3:
                    now = state["time_s"]
                    if self.flare_wait_start is None:
                        self.flare_wait_start = now
                    self.flare_saw_gust = self.flare_saw_gust or speed > flare_speed
                    self.flare_released = (stable and abs(state["climb_mps"]) < .3 and
                                           (self.flare_saw_gust or now - self.flare_wait_start >= 15.))
                stable = self.flare_released
            climb = (-max(0.24, min(1.4, 0.65 * height)) if stable else
                     max(-1.4, min(2.0, 0.65 * (clearance - height))))
        elif landing_hover and heading_error > 12:
            climb = 0.0
        return north, east, climb, yaw

    def _flight_command(self, s):
        pilot_landing = self.phase == "landing" and self._can_resume_manual(s)
        pilot_handling = not self.armed_test and (self.phase == "flying" or pilot_landing)
        controller = self.runtime.controller
        controller.transition.handling = self.mode
        controller.transition.pilot_vertical = pilot_handling and abs(self.controls.climb) > .001
        controller.transition.pilot_lateral = pilot_handling and abs(self.controls.right) > .001
        controller.transition.pilot_forward = self.controls.forward if pilot_handling else 0.
        controller.transition.route_height = None
        controller.wind_tilt_deg = 0.
        controller.handling_mode = self.mode if pilot_handling else None
        controller.pilot_pedal = (
            MODES[self.mode]["yaw"] * self.controls.yaw if pilot_handling and self.cruise_requested else None
        )
        if not self.armed_test:
            return super()._guidance(s)
        if self.seoul_operation:
            return self.route_command(s)
        stage, now = self.test_phase, s["time_s"]
        elapsed = now - self.phase_start
        if stage == "climb":
            cmd = super()._guidance(s)
            if self.phase == "flying":
                self._stage("hover", now)
                return (0, 0, 0, 0)
            return cmd
        if stage == "hover" and self._steady(abs(s["climb_mps"]) < 0.25, now, 2.0):
            if self.scenario["id"] == "step":
                self.metrics = dict(peak_climb_mps=0.0, rise_90_s=None, integrated_abs_error_m=0.0)
                self._stage("step", now)
            else:
                self.runtime.set_cruise(True)
                self.cruise_requested = True
                self._stage("conversion", now)
        elif stage == "step":
            if elapsed < 6:
                return (0, 0, 1.0, 0)
            self._stage("recover", now)
        elif stage == "conversion":
            if s["flight_regime"] == "cruise" and s["airspeed_mps"] >= 0.92 * self.cruise_mps():
                self._stage("cruise", now)
        elif stage == "cruise" and self._steady(
            s["front_tilt_deg"] < 5
            and abs(s["climb_mps"]) < 1
            and s["wing_lift_n"] > 0.6 * self.profile["mass_kg"] * 9.80665,
            now,
            6.0,
        ):
            self.metrics.update(
                cruise_airspeed_mps=s["airspeed_mps"],
                cruise_tilt_deg=s["front_tilt_deg"],
                wing_load_fraction=s["wing_lift_n"] / (self.profile["mass_kg"] * 9.80665),
            )
            self._request_hover()
            self._stage("recover", now)
        elif stage == "recover" and self._steady(
            s["front_tilt_deg"] > 89.5
            and hypot(s["north_mps"], s["east_mps"]) < 0.45
            and abs(s["climb_mps"]) < 0.25,
            now,
            2.0,
        ):
            self.phase = "landing"
            self._stage("land", now)
        if self.test_phase == "land":
            return super()._guidance(s)
        return (0, 0, 0, 0)

    def route_command(self, s):
        """The point-to-point procedure's command. A flight with its own procedure answers here."""
        return route_command(self, s)

    def stage_timeout_s(self):
        """How long the present stage of an automatic flight may last before the flight is failed."""
        return 700 if self.test_phase == "route_cruise" else 180

    def step(self, elapsed_s):
        # Start a scripted experiment from its settled initial condition when
        # the pilot presses takeoff, independently of time spent in the UI.
        if self.scenario["id"] != "free" and self.phase == "ready" and self.runtime.tick == 0:
            return self.snapshot()
        stage = self.test_phase
        s = super().step(elapsed_s)
        if self.armed_test and not self.paused:
            if stage == "step" and self.test_phase == "step":
                response, t = s["climb_mps"], s["time_s"] - self.phase_start
                self.metrics["peak_climb_mps"] = max(self.metrics["peak_climb_mps"], response)
                self.metrics["integrated_abs_error_m"] += abs(1 - response) * elapsed_s
                if response >= 0.9 and self.metrics["rise_90_s"] is None:
                    self.metrics["rise_90_s"] = t
            route = self.seoul_operation
            # A tripped pack may retain charge. A powerless touchdown within
            # the pad boundary does not complete a powered flight test.
            powered = (s["vdt"]["battery"]["voltage_v"] or 0.) > 0.
            upright = abs(s["roll_deg"]) < 90. and abs(s["pitch_deg"]) < 90.
            stopped = s["grounded"] and abs(s["climb_mps"]) < .25 and hypot(s["north_mps"], s["east_mps"]) < .4
            if route:
                stopped = stopped and max(abs(v) for v in s["vdt"]["rates_deg_s"]) < 1.
            at_pad = not route or hypot(*pad_error(self, s)) < 1.
            if upright and powered and route and self.test_phase == "land" and stopped and at_pad:
                self.metrics["landing_pad_error_m"] = hypot(*pad_error(self, s))
                self._stage("arrive_wait", s["time_s"])
            final_stage = "arrive_wait" if route else "land"
            if upright and powered and self.test_phase == final_stage and self._steady(stopped and at_pad, s["time_s"], 10. if route else 1.):
                if route:
                    self.metrics["parked_pad_error_m"] = hypot(*pad_error(self, s))
                self.armed_test = False
                self._complete()
                self._stage("complete", s["time_s"])
                self._event("test_result", outcome="passed", time_s=s["time_s"], metrics=self.metrics)
            elif (
                self.obstacle
                or not powered
                or not upright
                or (s["grounded"] and self.test_phase not in ("depart_wait", "climb", "land", "arrive_wait"))
                or (route and s["grounded"] and self.test_phase in ("land", "arrive_wait") and not at_pad)
                or (self.test_phase == "depart_wait" and s["distance_m"] > self.site["pad_radius_m"])
                or (route and self.phase == "landing" and self.test_phase not in ("land", "arrive_wait"))
                or s["time_s"] - self.phase_start > self.stage_timeout_s()
            ):
                self.armed_test = False
                self._request_hover()
                if self.obstacle:
                    self.failure_reason = "collision"
                    self.phase = "collision"
                elif not powered:
                    self.failure_reason = "low_battery"
                    self.phase = "ready" if s["grounded"] else "landing"
                elif not upright:
                    self.failure_reason = "attitude_limit"
                    self.phase = "ready" if s["grounded"] else "landing"
                elif self.test_phase == "depart_wait":
                    self.failure_reason = "departure_unstable"
                    self.phase = "ready" if s["grounded"] else "landing"
                elif route and self.test_phase in ("land", "arrive_wait") and s["grounded"] and not at_pad:
                    self.failure_reason = "pad_miss"
                    self.phase = "ready"
                elif route and self.phase == "landing" and self.battery_pct <= 4:
                    self.failure_reason = "low_battery"
                elif s["grounded"]:
                    self.failure_reason = "unexpected_ground"
                    self.phase = "ready"
                else:
                    self.failure_reason = "phase_timeout"
                    self.phase = "landing"
                self.failed_stage = self.test_phase
                self._event(
                    "test_result",
                    outcome="failed",
                    reason=self.failure_reason,
                    stage=self.test_phase,
                    time_s=s["time_s"],
                    metrics=self.metrics,
                )
                self._stage("failed", s["time_s"])
        s["phase"] = self.phase
        s["mission"].update(
            complete=self.mission_complete, index=self.mission_index,
            test_phase=self.test_phase,
            metrics=dict(self.metrics),
            failure_reason=self.failure_reason,
            failed_stage=self.failed_stage,
        )
        return s

    def snapshot(self, state=None):
        sample = super().snapshot(state)
        sample["vdt"] = dict(sample["vdt"], dynamics=self.dynamics.reference())
        sample.update(live_wind=self.can_change_wind(), wind_target=dict(self.wind_target),
                      wind_turbulence=self.wind_resolver is not None)
        sample["mission"].update(
            test_phase=self.test_phase, metrics=dict(self.metrics), failure_reason=self.failure_reason, failed_stage=self.failed_stage
        )
        return sample
