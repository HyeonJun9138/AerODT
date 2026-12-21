"""Assemble a standalone native DroneSim flight per browser socket."""

from functools import lru_cache
from contextlib import asynccontextmanager
import asyncio
import json
from zipfile import BadZipFile

from data.python.aerodt.data.run_logger import RunLogger
from data.python.aerodt.data.drone_camera_recording import DroneCameraRecordings
from engine.dynamics import resolve_flight

from communication.python.drone_conventional_runtime import ConventionalDroneRuntime, load_profiles as load_runway_profiles
from communication.python.drone_runtime import DroneRuntime, load_profiles
from communication.web.domains.drone.flight_routes import create_drone_router
from solutions.aam.flight_simulation.mission.catalog import read_catalog, read_runway_catalog, select_flight, wind_ned
from solutions.aam.flight_simulation.mission.places import FlightSurroundings, place_file, place_overrides, place_summaries
from user_application.apps.web_dashboard.domains.uam.kp2_flight import VehicleVdtFlights
from solutions.aam.flight_simulation.mission.conventional_flight import ConventionalFlight
from solutions.aam.flight_simulation.mission.flight import DroneFlight
from solutions.aam.flight_simulation.mission.vertiport_sites import vertiport_files, practice_ports, practice_places, practice_site
from solutions.aam.flight_simulation.mission.manual_gate import manual_preview, PracticeGateFlight
from solutions.aam.flight_simulation.mission.aam_practice import AIRCRAFT, AamPractice, practice_models
from user_application.apps.web_dashboard.domains.drone_urban import UrbanPerception
from communication.web.domains.drone.urban_routes import add_urban_routes
from user_application.apps.web_dashboard.photoreal_process import PhotorealProcess, add_photoreal_routes
from user_application.apps.web_dashboard.visual_fix_process import VisualFixProcess, add_visual_fix_routes
from communication.web.domains.drone.camera_renderer import add_camera_renderer
from solutions.aam.flight_simulation.mission.urban_observation_flight import UrbanObservationFlight
from solutions.aam.flight_simulation.mission.campus_observation import CampusObservationFlight, campus_courses, launch_site
from solutions.aam.flight_simulation.mission.campus_landing import CampusLandingFlight
from engine.simulation.campus_street_traffic import (
    CampusAirTraffic, CampusLandingRouteTraffic, CampusLandingTraffic, CampusStreetTraffic,
)


@lru_cache(maxsize=1)
def _return_roofs(path):
    """Share the optional, read-only city height grid across simulation tabs."""
    try:
        from models.operations_buildings import OperationsBuildings
        return OperationsBuildings(path, ()).top_agl
    except (ImportError, OSError, KeyError, ValueError, BadZipFile):
        return None


def drone_router(root, workspace, *, flights_only=False, elevation_msl=None, hangar=None, training_directory=None):
    fields = root / "data/simulation/drone"
    assets = root / "models/visual_assets/aircraft/civilian"

    vdt = VehicleVdtFlights(root, workspace)

    def campus():
        return campus_courses(fields)

    # One catalog a family and a flying place. The rotor aircraft fly from the home field or any listed place
    # (drone_mission/places.py); the runway aircraft need the field's runway, and VDT has its own sites.
    @lru_cache(maxsize=64)
    def field_catalog(family="multirotor", *, include_aam=False, place=None):
        if family != "multirotor":
            place = None
        if include_aam and family == "multirotor":
            field = field_catalog(family, place=place)
            return {**field, "models": [*field["models"], *practice_models(root)]}
        if family == "vdt":
            return vdt.catalog
        if family == "conventional":
            return read_runway_catalog(fields / "gwangnaru_runway.json", load_runway_profiles(), assets)
        # `sites` is the list a chooser shows; `site` is the one this catalog's missions and headings are for.
        values = read_catalog(place_file(fields, place), load_profiles(), assets)
        # The list may lay keys over a record for this room alone (the home field's far city: places.py).
        return {**values, "site": {**values["site"], **place_overrides(fields, place)}, "sites": place_summaries(fields)}

    def catalog(family="multirotor", *, include_aam=False, place=None):
        if family != "multirotor":
            return field_catalog(family)
        ports = practice_ports(vertiport_files(root, workspace))
        deck = place and place.startswith("vertiport_")
        base = field_catalog(family, include_aam=include_aam, place=None if deck else place)
        values = dict(base, vertiport_sites=practice_places(ports))
        if deck:
            site = practice_site(ports, place, elevation_msl)
            site["manual_gate"] = manual_preview(site)
            values.update(site=site, models=[dict(m, heading_deg=site["heading_deg"]) for m in base["models"]],
                          scenarios=[s for s in base["scenarios"] if s["id"] == "free"])
        if hangar:
            # Never insert a private design into the cached field catalog.
            values["models"] = [*values["models"], *hangar.drone_models(values["site"])]
        return values

    def check_native(family, model, native, log):
        binding = resolve_flight(family, model["id"])
        actual = native.model_info()
        if actual is None:
            if len(native.observe()["rotors_rpm"]) != binding.rotor_count:
                raise ValueError("flight_model: 드론 로터 개수가 맞지 않습니다.")
            log.log("native_model", "Legacy library supplies rotor count only", data={"verified": False})
            return
        binding.check_native(actual)
        log.log("native_model", "Verified compiled aircraft", data={"verified": True, **actual})

    def open_flight(request):
        family = request.get("family", "multirotor")
        trial = request.get("urban_trial")
        if str(request.get("site", "")).startswith("vertiport_") and (family != "multirotor" or trial):
            raise ValueError("버티포트는 수직 이착륙 자유 비행 전용입니다.")
        if trial in ("campus_landing", "campus_landing_route") and family != "multirotor":
            raise ValueError("카메라 드론을 선택하세요.")
        if family not in ("multirotor", "conventional", "vdt"):
            raise ValueError("비행 방식을 다시 선택하세요.")
        if family == "vdt":
            from communication.web.flight_process import open_flight_process
            return open_flight_process(VehicleVdtFlights(root, workspace).open, request)
        selected = request.get("model")
        practice = family == "multirotor" and isinstance(selected, str) and selected in AIRCRAFT
        # A flight from a listed place. The campus trials launch from their own courses and take none.
        place = request.get("site") if family == "multirotor" and not trial else None
        if place is not None and not isinstance(place, str):
            raise ValueError("비행 장소를 다시 선택하세요.")
        values = catalog(family, include_aam=True, place=place) if practice else catalog(family, place=place)
        model, scenario, mode = select_flight(values, request)
        if model.get("electric_design") and trial:
            raise ValueError("실험 기체는 비행장의 임무 또는 자유 비행을 선택하세요.")
        site = values["site"]
        surroundings = None
        if family == "multirotor" and scenario["id"] == "free" and not trial:
            surroundings = FlightSurroundings(site, elevation_msl=elevation_msl,
                roof_agl=_return_roofs(root / "data/simulation/operations_buildings.zip"))
        if not surroundings and model.get("aam_practice") and model.get("range_m", 0) > site["range_m"]:
            # A practice aircraft that cruises (the VoloCity, 25 m/s) needs a wider circle than the field's drones.
            site = {**site, "range_m": model["range_m"]}
        course = None
        if trial and trial not in ("street_pass", "manual"):
            source_site, courses = campus()
            if trial not in courses or family != "multirotor" or model["id"] != "camera" or scenario["id"] != "free":
                raise ValueError("도심 촬영 코스를 다시 선택하세요.")
            course = courses[trial].at_observation_level(request.get("observation_level", "standard"))
            site = launch_site(source_site, course)
        home = site["origin"]
        wind = request.get("wind", False)
        wind_velocity = wind_ned(wind)
        # An older installed manual library may not support wind.
        profiles = model.get("wind_profiles") if model.get("aam_practice") else None
        wind_profile = wind.get("profile", "steady") if profiles and isinstance(wind, dict) else "steady"
        if model.get("aam_practice") and trial:
            raise ValueError("조종 연습 기체에서는 도심 촬영 시험을 선택할 수 없습니다.")
        if model.get("aam_practice") and any(wind_velocity) and not profiles:
            raise ValueError("이 기체의 비행 모델을 업데이트한 후 바람을 설정하세요.")
        if profiles and wind_profile not in profiles:
            raise ValueError("바람 변화를 다시 선택하세요.")
        log = RunLogger(workspace, "civil_drone_flight", {
            "site": site["id"], "model": model["id"], "scenario": scenario["id"],
            "family": family, "mode": mode, "wind_ned_mps": wind_velocity, "dynamics": model["dynamics"],
            **({"wind_profile": wind_profile} if profiles else {}),
            **({"course": course.description(), "launch": home, "traffic": request.get("traffic", "standard")} if course else {}),
        })
        native = None
        try:
            origin = (home["latitude"], home["longitude"], home["orthometric_height_m"])
            heading = course.heading_deg if course else model.get("heading_deg", site.get("heading_deg", 0.))
            if family == "conventional":
                runway = site["runway"]
                native = ConventionalDroneRuntime(model["id"], heading_deg=heading, home=origin,
                                                  wind_ned_mps=wind_velocity, runway_length_m=runway["length_m"],
                                                  runway_width_m=runway["width_m"])
                check_native(family, model, native, log)
                return ConventionalFlight(native, site, model, scenario, logger=log)
            if model.get("electric_design"):
                native = hangar.drone(model["id"], heading, wind_velocity)
                log.log("electric_design", "Flight Lab 6-DOF", data=model["dynamics"])
                return DroneFlight(native, site, model, scenario, mode=mode, logger=log, surroundings=surroundings)
            if model.get("aam_practice"):
                native = AamPractice(model["id"], heading_deg=heading, root=root, wind_ned_mps=wind_velocity,
                                     wind_profile=wind_profile)
                if site.get("manual_gate"):
                    service = request.get("ground_service", {})
                    if not isinstance(service, dict) or service.get("exterior") not in (None, "wheels", "skid"):
                        raise ValueError("지상 이동 설정을 다시 확인하세요.")
                    return PracticeGateFlight(native, site, model, scenario, mode=mode, logger=log,
                        surroundings=surroundings, service=dict(exterior=service.get("exterior"),
                        passengers=service.get("passengers", 2 if selected == "kp2a" else 0)))
                return DroneFlight(native, site, model, scenario, mode=mode, logger=log, surroundings=surroundings)
            native = DroneRuntime(model["id"], heading_deg=heading, home=origin, wind_ned_mps=wind_velocity)
            check_native(family, model, native, log)
            if course and course.landing:
                area = course.landing["area"]
                traffic = (CampusLandingRouteTraffic(area, source_site, course.launch_ne_m)
                           if "approach_entry" in course.landing else CampusLandingTraffic(area))
                return CampusLandingFlight(native, site, model, scenario, mode=mode, logger=log, course=course,
                                           traffic=traffic, wind_ned_mps=wind_velocity)
            if course:
                lakeside = course.traffic_profile == "lakeside"
                aircraft = CampusAirTraffic(course.points, course.chainage, lakeside=lakeside) if course.traffic_profile else None
                traffic_mode = request.get("traffic", "crossing" if lakeside else "standard")
                parking_pass = lakeside and traffic_mode == "parking_pass"
                crossings = bool(course.traffic_profile) and (traffic_mode == "crossing" or parking_pass)
                traffic = CampusStreetTraffic(source_site, course.launch_ne_m, aircraft, crossings=crossings,
                                             lakeside=lakeside, parking_pass=parking_pass)
                flight = CampusObservationFlight(native, site, model, scenario, mode=mode, logger=log,
                                                 course=course, traffic=traffic, wind_ned_mps=wind_velocity)
                # Flown by hand: it begins in a hover at the course height, and the course is not flown for it.
                pilot = request.get("pilot", "auto")
                if pilot not in ("auto", "manual"):
                    raise ValueError("조종 방식을 다시 선택하세요.")
                if pilot == "manual":
                    flight.start_airborne()
                return flight
            if request.get("urban_trial")=="street_pass" and model["id"]=="camera" and scenario["id"]=="free":
                return UrbanObservationFlight(native,{**site,"buildings":[]},model,scenario,mode=mode,logger=log)
            return DroneFlight(native, site, model, scenario, mode=mode, logger=log,
                               fixed_area=bool(trial), surroundings=surroundings)
        except (RuntimeError, ValueError, OSError) as error:
            if native is not None:
                native.close()
            log.finish("failed", str(error))
            raise

    if flights_only:
        return create_drone_router(catalog, open_flight, DroneCameraRecordings(workspace))

    urban = UrbanPerception(training_directory or workspace)
    # The flight picture as a photograph (실사화), painted by the photoreal student in a process of its own.
    photoreal = PhotorealProcess()
    # Where the down lens's pictures put the aircraft once GPS is lost (GPS 끊김), in a process of its own.
    visual_fix = VisualFixProcess(log=workspace / "logs/visual_fix_worker.log")

    @asynccontextmanager
    async def lifespan(_app):
        try:
            yield
        finally:
            await asyncio.to_thread(urban.wide_detector.close)
            await asyncio.to_thread(photoreal.close)
            await asyncio.to_thread(visual_fix.close)

    router = create_drone_router(catalog, open_flight, DroneCameraRecordings(workspace), lifespan=lifespan)
    @router.get("/urban/campus")
    def campus_config():
        site, courses = campus()
        return {"site": site, "courses": [dict(course.description(), origin=launch_site(site, course)["origin"])
                                          for course in courses.values()]}

    add_urban_routes(router, urban)
    add_photoreal_routes(router, photoreal)
    add_visual_fix_routes(router, visual_fix)
    renderer=json.loads((root/"configs/web_dashboard/drone_camera_renderer.json").read_bytes())
    add_camera_renderer(router,workspace/"web_libraries"/renderer["package"]/renderer["version"],renderer)
    jpeg=json.loads((root/"configs/web_dashboard/drone_camera_jpeg.json").read_bytes())
    add_camera_renderer(router,workspace/"web_libraries"/jpeg["package"]/jpeg["version"],jpeg,"camera-jpeg")
    return router
