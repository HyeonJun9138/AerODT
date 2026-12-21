"""Assemble one VehicleTwin flight: flown by hand off the Jamsil deck, or by a test's mission profile."""

from functools import cached_property
import json
from math import atan2, ceil, degrees, hypot

from digital_twin.model_library.vdt_kp2 import PROFILES, TRANSITION_MODES
from digital_twin.simulation.control.simple_flight.vdt_controller import LIMITS
from user_application.drone_mission.vdt_flight import AERO_SETUPS, POWERTRAINS, SCENARIOS, VdtFlight, open_kp2, vdt_catalog
from user_application.drone_mission.vdt_turn_course import plot_path
from user_application.drone_mission.vertiport_sites import vertiport_files

from .flight_profile import APPROACH_SHARE, DESCENT_SLOPE, VdtProfileFlight, plan_options
from .manual_gate import GateFlight, manual_preview
from .flight_record import FlightRecord, column_catalog, metric_catalog, METRIC_GROUPS
from .route_obstacles import CLEARANCE_M, WING_SIDE_M, RouteHeights, climb_slope, route_field, route_polyline
from .seoul_site import DESTINATION_ID, TEST_DESTINATIONS, cached_site, route_waypoints
from .wind_field import INTENSITIES, KINDS, check_wind, wind_inputs

# What a controller tuning changes: the control law's gains and two of its hold limits.
GAINS = ("attitude_radps", "yaw_radps", "damping", "velocity_gain", "vertical_gain")
HOLDS = ("altitude_hold_gain_per_s", "position_hold_gain_per_s")


def twin_catalog(root, workspace, kfds_available=False):
    """What the VehicleTwin screens are built from: the aircraft, the site and what a flight test may choose."""
    base = vdt_catalog(root / "data/simulation/drone/gwangnaru_rotor.json",
                       root / "digital_twin/model_library/visual_assets/aircraft/civilian")
    files = vertiport_files(root, workspace)
    site = cached_site(files, DESTINATION_ID)
    site = dict(site, manual_gate=manual_preview(site))
    # Each aircraft with the values of its control law a tuning may change (controller_tuning.py).
    models = [dict(model, heading_deg=site["heading_deg"], test_destinations=TEST_DESTINATIONS[model["id"]],
                   controller=dict(gains={key: PROFILES[model["id"]][key] for key in GAINS},
                                   limits={key: LIMITS[key] for key in HOLDS}))
              for model in base["models"]]
    key, ko, en, _, _ = SCENARIOS[0]
    free = dict(id=key, name=ko, name_en=en, description="이륙 후 조종키와 틸트로 비행", description_en="Fly with the sticks and tilt controls.",
                waypoints=[])
    named = lambda table: [dict(id=k, name=v["name"], name_en=v["name_en"], tip=v.get("tip", "")) for k, v in table.items()]
    routes = {}
    for model in models:
        for destination in model["test_destinations"]:
            if destination not in routes:
                field_site = cached_site(files, destination)
                eligible = [item for item in models if destination in item["test_destinations"]]
                routes[destination] = dict(route_description(field_site), buildings=route_buildings(field_site, eligible))
    return dict(
        schema_version=1, family="vdt", site=site, models=models, modes=base["modes"], scenarios=[free],
        kfds_available=kfds_available,
        vdt_dynamic_available=vdt_dynamic_available(),
        test=dict(
            plan=plan_options([dict(id=model["id"], profile=PROFILES[model["id"]]) for model in models], TRANSITION_MODES),
            wind=dict(kinds=named(KINDS), intensities=named(INTENSITIES), speeds_mps=[0, 3, 6, 9, 12, 15],
                      default=check_wind()),
            record=dict(column_catalog(), metric_groups=METRIC_GROUPS, metrics=metric_catalog()),
            routes=routes, route=routes[DESTINATION_ID],
        ),
    )


def route_description(site):
    route = site["route"]
    ports = {port["id"]: port["name"] for port in site["vertiports"]}
    return dict(origin=route["origin"], destination=route["destination"], length_m=route["length_m"],
                origin_name=ports[route["origin"]], destination_name=ports[route["destination"]],
                via=[p["label"] for p in route["corners"][:-1]],
                line=[[round(n, 1), round(e, 1)] for n, e in route_polyline(site)])


def route_buildings(site, models):
    """What the test setup says of the buildings under the route: the tallest, and the lowest transition height
    each aircraft can climb out from over them at its own cruise speed (VdtProfileFlight.start_height)."""
    field = route_field(site)
    if not len(field):
        return None
    lowest, tallest = {}, []
    for model in models:
        speed = PROFILES[model["id"]]["cruise_mps"]
        approach = APPROACH_SHARE * PROFILES[model["id"]]["full_tilt_mps"]
        heights = RouteHeights(field, plot_path(route_waypoints(site, 300, speed, final_speed_mps=min(speed, approach))),
                               DESCENT_SLOPE, climb_slope(speed))
        lowest[model["id"]] = ceil(heights.safe_at(0.0))
        tallest = tallest or heights.summary()
    return dict(count=len(field), fetched=field.source.get("fetched"), covered=bool(field.source.get("covered")),
                clearance_m=CLEARANCE_M, side_m=WING_SIDE_M, tallest=tallest, transition_min_m=lowest)


def flight_wind(raw):
    """A flight's wind from either wording: the manual flight's {speed_mps, from_deg, profile} or a test's own."""
    if isinstance(raw, bool) or raw is None:
        return check_wind(dict(speed_mps=2.75, from_deg=341) if raw else None)
    if not isinstance(raw, dict):
        raise ValueError("바람 설정 형식이 올바르지 않습니다.")
    wind = dict(raw)
    if "profile" in wind:
        wind.setdefault("kind", wind.pop("profile"))
    return check_wind(wind)


def _resolve_live_wind(raw):
    target = flight_wind(raw)
    return target, wind_inputs(target)


def start_heading(site, profile, base_wind):
    """Nose into a wind strong enough to matter on the pad, otherwise along the first leg."""
    if hypot(*base_wind[:2]) >= profile["landing_alignment_wind_mps"]:
        return degrees(atan2(-base_wind[1], -base_wind[0])) % 360
    return site["heading_deg"]


def vdt_dynamic_available():
    from digital_twin.dynamics.vdt import available
    return available()


def make_flight(site, model, package, *, wind, plan=None, controller=None, powertrain="python", aero_setup="flight_trim",
                mode="normal", logger=None, receipt=None, kfds_available=False, service=None):
    """One flight on the site. `plan` None is flown by hand; a plan is flown by itself once it takes off.

    `controller` is a stored controller record ({id, name, preset}); None flies the package's own."""
    base, profile_name, field = wind_inputs(wind)
    native, heading = open_kp2(
        model["id"], package, origin=site["origin"], heading_for=lambda profile: start_heading(site, profile, base),
        powertrain=powertrain, aero_setup=aero_setup, kfds_available=kfds_available, receipt=receipt,
        wind_ned_mps=base, wind_profile=profile_name, wind_field=field)
    try:
        aircraft = dict(model, mass_kg=native.model.mass)
        weather = dict(wind_resolver=_resolve_live_wind, initial_wind=wind)
        preset = dict(controller["preset"]) if controller else None
        if plan is None:
            if service is not None and not isinstance(service, dict):
                raise ValueError("게이트 설정을 확인하세요.")
            manual = VdtFlight if service is None else GateFlight
            options = {} if service is None else dict(service=service)
            flight = manual(native, site, aircraft, next(iter(_free(model))), mode=mode, logger=logger,
                            setup_receipt=receipt, **weather, **options)
            if controller:
                native.controller.check_tuning(preset)
                flight.extra_presets = {controller["id"]: _named(controller, preset)}
                flight.apply_tuning(controller["id"], preset)
        else:
            chosen = dict(preset, name=controller["id"]) if controller else None
            flight = VdtProfileFlight(native, site, aircraft, plan, controller=chosen, mode=mode, logger=logger, setup_receipt=receipt, **weather)
            if controller:
                flight.extra_presets = {controller["id"]: _named(controller, preset)}
        flight.start_heading_deg = heading
        return flight
    except Exception:
        native.close()
        raise


def _named(controller, preset):
    return dict(preset, name=controller.get("name", controller["id"]), name_en=controller.get("name", controller["id"]),
                summary="자동 튜닝 제어기", summary_en="Auto-tuned controller")


def _free(model):
    key, ko, en, _, _ = SCENARIOS[0]
    yield dict(id=key, name=ko, name_en=en, waypoints=[])


class TwinFlights:
    """The flights of one server: its catalogue, and a flight for each connection that asks for one."""

    def __init__(self, root, workspace, controllers=None, tests=None):
        self.root, self.workspace, self.controllers, self.tests = root, workspace, controllers, tests

    @cached_property
    def kfds_available(self):
        from communication.python.vdt_kfds import available
        return available()

    @cached_property
    def catalog(self):
        catalog = twin_catalog(self.root, self.workspace, self.kfds_available)
        if self.tests is not None:
            catalog["test"]["execution"] = self.tests.limits
        return catalog

    @property
    def together(self):
        """The 동시 접속 비행 room of this site, shared by every workspace of the server process (together.py)."""
        from .together import room_for
        return room_for(self.catalog["site"])

    def model(self, identifier):
        model = next((item for item in self.catalog["models"] if item["id"] == identifier), None)
        if model is None:
            raise ValueError("KP-2 기체를 선택하세요.")
        return model

    def look(self, identifier, exterior):
        """A model and one of its exteriors as the free flight lists them (None: its first)."""
        model = self.model(identifier)
        looks = [look["exterior"] for look in model.get("exteriors") or []]
        if exterior is None:
            return model["id"], looks[0] if looks else None
        if exterior not in looks:
            raise ValueError("기체 외형을 확인하세요.")
        return model["id"], exterior

    def controller(self, identifier, model):
        if identifier in (None, "", "standard"):
            return None
        record = self.controllers.get(identifier) if self.controllers else None
        if record is None or record["model"] != model:
            raise ValueError("저장된 제어기를 확인하세요.")
        return record

    def open_live(self, request):
        """Keep screen tests in the server registry, give each plant its own interpreter."""
        from communication.web.flight_process import open_flight_process

        if request.get("test") is not None:
            return self.open(request)
        # A 동시 접속 flight names its seat; the room, which lives in this process, gives the gate it was handed.
        service = request.get("ground_service")
        if isinstance(service, dict) and "seat" in service:
            request = dict(request, ground_service=self.together.place(service))
        # The server's registry and its locks never enter a child process.
        opener = TwinFlights(self.root, self.workspace, self.controllers)
        return open_flight_process(opener.open, request)

    def open(self, request):
        """A flight for a browser connection (`WS /flight`). A request with `test` flies that test's case and keeps its record."""
        from data.python.aerodt.data.run_logger import RunLogger
        from digital_twin.model_library.vdt_configuration import materialize, resolve_setup

        if request.get("family", "vdt") != "vdt":
            raise ValueError("VehicleTwin의 KP-2 기체를 선택하세요.")
        ticket = request.get("test")
        if ticket is not None:
            if not isinstance(ticket, dict) or self.tests is None:
                raise ValueError("시험 번호를 확인하세요.")
            return self.tests.open_case(ticket.get("id"), ticket.get("case"))
        model = self.model(request.get("model"))
        mode = request.get("mode", "normal")
        if not isinstance(mode, str) or mode not in self.catalog["modes"]:
            raise ValueError("비행 모드를 선택하세요.")
        wind = flight_wind(request.get("wind", False))
        controller = self.controller(request.get("controller"), model["id"])
        drive = request.get("powertrain", "python")
        log = RunLogger(self.workspace, "vehicle_twin_vdt", {
            "site": self.catalog["site"]["id"], "model": model["id"], "scenario": "free", "family": "vdt", "mode": mode,
            "wind": wind, "controller": controller["id"] if controller else None})
        flight = None
        try:
            resolved = resolve_setup(model["id"], request.get("setup"))
            recipe, _, receipt = resolved
            package = materialize(resolved, log.run_dir / "model_package")
            (log.run_dir / "model_setup.json").write_text(json.dumps(recipe, ensure_ascii=False), encoding="utf-8")
            flight = make_flight(self.catalog["site"], model, package, wind=wind, controller=controller, powertrain=drive,
                                 aero_setup=request.get("aero_setup", "flight_trim"), mode=mode, logger=log, receipt=receipt,
                                 kfds_available=self.kfds_available, service=request.get("ground_service"))
            native = flight.runtime
            log.log("model_setup", "model_setup", data=dict(receipt, powertrain=drive, dynamics=flight.dynamics.reference(), wind_profile=native.wind_profile,
                    heading_deg=flight.start_heading_deg, reference_shift_chords=native.reference_shift,
                    gains=dict(native.controller.gains)))
            return flight
        except Exception as error:
            if flight is not None:
                flight.runtime.close()
            log.finish("failed", str(error))
            raise


class RecordedFlight:
    """A test's flight on a connection: the flight itself, with every step kept and the record handed over at its end."""

    def __init__(self, flight, on_result):
        self.flight, self.on_result = flight, on_result
        self.record = FlightRecord(flight.profile["mass_kg"])
        self.reported = False
        self.wind_changes = []
        self.logger = flight.logger

    def __getattr__(self, name):
        return getattr(self.flight, name)

    @property
    def playback_speed(self):
        return self.flight.playback_speed

    def action(self, name, value=None):
        if name == "wind" and self.reported:
            raise ValueError("이미 저장한 시험입니다.")
        self.flight.action(name, value)
        if name == "wind":
            snapshot = self.flight.snapshot()
            self.wind_changes.append(dict(time_s=snapshot["time_s"], **snapshot["wind_target"]))
            # Keep the first integrated response even if the connection ends before the
            # regular 80 ms sample. FlightRecord still suppresses duplicate paused rows.
            self.record.next_s = snapshot["time_s"]

    def step(self, elapsed_s):
        state = self.flight.step(elapsed_s)
        if not self.reported and state["time_s"] > 0.:
            self.record.sample(state)
            if state["mission"]["test_phase"] in ("complete", "failed"):
                self._report(state)
        return state

    def _report(self, state):
        self.reported = True
        self.on_result(self.record.result(state, dict(wind_changes=self.wind_changes)))

    def close(self, error=None):
        try:
            if not self.reported and self.record.rows:
                # Left before its end: what was flown is kept, as a flight that was stopped.
                self._report(self.flight.snapshot())
        finally:
            self.flight.close(error)
