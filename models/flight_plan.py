"""Model Library: a whole UAM flight, from the gate it leaves to the charger it comes back to. Calculated in C++:
src/flight_plan.cpp, src/vertiport_layout.cpp (the deck), src/route_network.cpp (the air).

Here are the aircraft that can be chosen, what a page may ask for, and which files a plan is made with.
"""
from engine.contracts import flight_weather
from foundation.native import load
from models import passenger_boarding, uam_operating_profile, vehicle_flight_models
from models.passenger_boarding import cabin_profile
from models.uam_energy import energy_profile

_native = load('flight_plan')
SCHEMA_VERSION = _native.SCHEMA_VERSION
HOVER_CAPTURE_M, ROUTE_CAPTURE_M = _native.HOVER_CAPTURE_M, _native.ROUTE_CAPTURE_M
MAXIMUM_SEATS = _native.MAXIMUM_SEATS
DEFAULT_BATTERY_START_PCT = _native.DEFAULT_BATTERY_START_PCT
DEFAULT_CHARGE_TARGET_PCT = _native.DEFAULT_CHARGE_TARGET_PCT
GATE_HOLD_SECONDS = _native.GATE_HOLD_SECONDS
STAGES = _native.STAGES
STAGE_IDS = tuple(stage["id"] for stage in STAGES)
AIRCRAFT = _native.air_taxi(energy_profile(2))
MSL = "msl"  # the datum of a path point whose height counts from the sea; the others are in height_datum.hpp

waypoint_capture_m, haversine_m = _native.waypoint_capture_m, _native.haversine_m
_local_to_global = _native.local_to_global
deck_graph, taxi_path, taxi_path_from_position = _native.deck_graph, _native.taxi_path, _native.taxi_path_from_position
air_path, linked_fatos, _fato_for = _native.air_path, _native.linked_fatos, _native.fato_for
_ground_leg = _native.ground_leg


# Visual aircraft with explicit research dynamics/controller bindings.
VISUAL_MODELS = [
    {"id": "projectairsim_airtaxi", "name": "AirTaxi", "note": "쿼드 틸트로터, 기준 기체"},
    {"id": "x_57", "name": "X-57", "note": "날개 끝 틸트, 가상 VTOL 외형"},
    {"id": "joby_s4", "name": "Joby S4", "note": "전방 4개 / 후방 2개 역방향 틸트"},
    {"id": "kp2a", "name": "KP-2A", "note": "전방 로터 틸트 / 후방 수직 로터"},
    {"id": "kp2a_skid", "name": "KP2A-SKID", "note": "스키드 착륙장치 / 전방 로터 틸트 / 후방 수직 로터"},
    {"id": "amvlab_evtol", "name": "EVTOL", "note": "순항과 수직 이착륙 전환, 원본 크기 미보정"},
    # NASA UAM reference vehicles. Published as OpenVSP parametric models and
    # converted here, so the rotors and the tilt hinges are the shapes' own
    # declared parts rather than anything guessed from the mesh. They are
    # concepts for analysis, not certified aircraft, and like every entry above
    # their research dynamics are selected by the aircraft binding catalog.
    {"id": "nasa_lift_cruise", "name": "NASA Lift+Cruise", "note": "양력 로터 8 + 추진 프로펠러, 6인승 기준기체"},
    {"id": "nasa_tiltwing", "name": "NASA Tiltwing", "note": "주익 전체 틸트, 로터 8"},
    {"id": "nasa_multi_tiltrotor", "name": "NASA Multi-tiltrotor", "note": "틸트로터 8, 최신 eVTOL 배치"},
    {"id": "nasa_tiltduct_direct", "name": "NASA Tiltduct (직결)", "note": "덕티드 틸트 6, 베인 5"},
    {"id": "nasa_tiltduct_cross", "name": "NASA Tiltduct (교차축)", "note": "덕티드 틸트 6, 베인 없음"},
    {"id": "nasa_quadrotor_collflap", "name": "NASA Quadrotor (콜렉티브)", "note": "대형 4로터, 콜렉티브/플랩 제어"},
    {"id": "nasa_quadrotor_rpm", "name": "NASA Quadrotor (RPM)", "note": "대형 4로터, 강성 로터 RPM 제어"},
    {"id": "nasa_side_by_side", "name": "NASA Side-by-Side", "note": "좌우 대형 로터 2, 회전익에 가장 가까움"},
    {"id": "nasa_qsmr", "name": "NASA 저소음 단일주회전익", "note": "단일 주회전익, 테일로터 없음"},
]


def visual_model(identifier=None):
    identifier = identifier or "projectairsim_airtaxi"
    for model in VISUAL_MODELS:
        if model["id"] == identifier:
            return model
    raise ValueError("visual_asset_id: unknown visual model")


# ---------------------------------------------------------------- what a page may ask for

def plan_options(vertiports, network):
    """What a test flight can be built from: the vertiports that have both a
    stand and a usable FATO, and — because a plan needs the network to join
    them — which of them the links actually reach from each departure."""
    places, reachable = _native.plan_choices(vertiports, network)
    return {"schema_version": SCHEMA_VERSION, "vertiports": places, "reachable": reachable,
            "aircraft": [dict(AIRCRAFT)], "visual_models": [
                dict(model, passenger_capacity=cabin_profile(model['id']).get('passenger_seats', AIRCRAFT['passenger_capacity']),
                     flight_model=vehicle_flight_models.for_aircraft(model['id']).reference(),
                     dynamics_asset_id=vehicle_flight_models.for_aircraft(model['id']).visual_asset_id)
                for model in VISUAL_MODELS],
            "stages": [dict(stage) for stage in STAGES],
            "defaults": {"aircraft": AIRCRAFT["id"], "passengers": 2,
                         "battery_start_pct": DEFAULT_BATTERY_START_PCT,
                         "charge_target_pct": DEFAULT_CHARGE_TARGET_PCT}}


def validate_request(raw, options, *, electric=None):
    """A normalised plan request or ValueError('field: reason')."""
    if not isinstance(raw, dict):
        raise ValueError("plan: object expected")
    visual = electric or visual_model(raw.get("visual_asset_id"))
    by_id = {item["id"]: item for item in options["vertiports"]}
    start = str(raw.get("from_vertiport") or "").strip()
    end = str(raw.get("to_vertiport") or "").strip()
    if start not in by_id:
        raise ValueError("from_vertiport: unknown vertiport")
    if end not in by_id:
        raise ValueError("to_vertiport: unknown vertiport")
    if start == end:
        raise ValueError("to_vertiport: must differ from the departure")
    # An explicit fleet capacity belongs to its schedule, including old studies
    # which intentionally substitute another aircraft's visual model.
    capacity = cabin_profile(visual['id']).get('passenger_seats', AIRCRAFT['passenger_capacity'])
    if electric:
        capacity = electric["passenger_capacity"]
    elif raw.get("seat_capacity") is not None:
        try:
            capacity = int(raw["seat_capacity"])
        except (TypeError, ValueError):
            raise ValueError("seat_capacity: whole number expected") from None
        if not 1 <= capacity <= MAXIMUM_SEATS:
            raise ValueError(f"seat_capacity: 1 to {MAXIMUM_SEATS}")
    passengers = raw.get("passengers", min(capacity, options["defaults"]["passengers"]))
    try:
        passengers = int(passengers)
    except (TypeError, ValueError):
        raise ValueError("passengers: whole number expected") from None
    if not 0 <= passengers <= capacity:
        raise ValueError(f"passengers: 0 to {capacity}")

    def percent(key, fallback):
        value = raw.get(key, fallback)
        try:
            value = float(value)
        except (TypeError, ValueError):
            raise ValueError(f"{key}: number expected") from None
        if not 0.0 <= value <= 100.0:
            raise ValueError(f"{key}: 0 to 100")
        return value

    return {"from_vertiport": start, "to_vertiport": end,
            **flight_weather.fields(raw.get("flight_weather")),
            **flight_weather.profile_fields(raw),
            "visual_asset_id": visual["id"],
            "from_gate": str(raw.get("from_gate") or "").strip() or None,
            "to_gate": str(raw.get("to_gate") or "").strip() or None,
            "passengers": passengers, "seat_capacity": capacity,
            "battery_start_pct": percent("battery_start_pct", DEFAULT_BATTERY_START_PCT),
            "charge_target_pct": percent("charge_target_pct", DEFAULT_CHARGE_TARGET_PCT)}


# ---------------------------------------------------------------- the plan

class UnconnectedAirRoute(ValueError):
    """Only a missing path in the fixed air network, never a live taxi or permit refusal."""

    def __init__(self):
        super().__init__("to_vertiport: the route network does not join these two vertiports")


def build_plan(request, vertiports, network, *, supplied_air_path=None, profile=None, departure_taxi=None,
               electric=None, design=None):
    """The whole flight as timed legs, or ValueError naming what stopped it.

    `profile` is how fast the aircraft is flown — the taxi, the lift, the
    cruise — in the numbers a pilot sets. Without one the operating figures'
    own values are used. It decides speeds and nothing else: where the flight
    goes and how high are the route network's, and the aircraft climbs and
    descends along the route it was assigned.

    `electric` and `design` are an aircraft of the Flight Lab.
    """
    profile = uam_operating_profile.validate(profile if isinstance(profile, dict) else None)
    visual = electric or visual_model(request.get("visual_asset_id"))
    if electric:
        from .packages.electric_lab.design import report
        figures = report(design)
        model = {"flight_model": visual["flight_model"], "flight_model_label": "Flight Lab 6-DOF",
                 "design": {"visual": visual, "hover_kw": figures["hover_kw"], "cruise_kw": figures["cruise_kw"],
                            "battery_kwh": design["battery_kwh"], "cruise_mps": design["cruise_mps"]}}
    else:
        selected = vehicle_flight_models.for_aircraft(visual["id"])
        model = {"flight_model": selected.reference(), "flight_model_label": selected.label}
    plan = _native.build_plan(request, vertiports, network, air_taxi=AIRCRAFT, profile=profile,
                              aircraft={"asset_id": visual["id"], "name": visual["name"], **model},
                              door=passenger_boarding.door_spec(visual["id"]),
                              supplied_air_path=supplied_air_path, departure_taxi=departure_taxi)
    if plan is None:
        raise UnconnectedAirRoute()
    return plan
