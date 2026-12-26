"""A vertiport-to-vertiport flight test whose mission profile is chosen, not fixed.

Calculated in C++: include/aerodt/solutions/aam/aircraft_analysis/flight_plan.hpp says what a plan is and
flight_profile.hpp how it is flown. Here are the words of the setup form and the files a flight opens with.
"""

from foundation.native import load
from solutions.aam.flight_simulation.mission.vdt_flight import KP2Flight

from .route_obstacles import route_field
from .stopping import stopping_distances
from .transition_procedures import PRESETS

_native = load("flight_profile")
LOWEST_CONVERSION_M, MAX_FLIGHT_S = _native.LOWEST_CONVERSION_M, _native.MAX_FLIGHT_S
DESCENT_SLOPE, APPROACH_SHARE = _native.DESCENT_SLOPE, _native.APPROACH_SHARE
DEPARTURE_METHODS = _native.DEPARTURE_METHODS
DEFAULT_PLAN = _native.default_plan()

# What the aircraft does with its height while the nacelles go forward.
HEIGHT_SHAPES = {
    "hold": dict(name="고도 유지", name_en="Hold height", tip="천이 내내 같은 고도"),
    "climb": dict(name="상승하며 천이", name_en="Climb through", tip="천이가 끝날 때까지 고도 변화량만큼 상승"),
    "descend": dict(name="하강하며 천이", name_en="Descend through", tip="천이가 끝날 때까지 고도 변화량만큼 하강"),
    "bump": dict(name="상승 후 복귀", name_en="Rise and return", tip="천이 중간에 가장 높고 끝에 처음 고도"),
    "dip": dict(name="하강 후 복귀", name_en="Dip and return", tip="천이 중간에 가장 낮고 끝에 처음 고도"),
}
PACES = {
    "slow": dict(name="느림", name_en="Slow", tip="천이 가속과 틸트 속도 낮춤"),
    "normal": dict(name="보통", name_en="Normal", tip="기체 기본값"),
    "fast": dict(name="빠름", name_en="Fast", tip="천이 가속과 틸트 속도 높임"),
}
# Climb on the wing and use the lower offered cruise speed to retain charge for the vertical landing.
MODEL_PRESETS = {
    "kp2c_v21": [dict(id="range_climb", name="KP-2C 절전 비행", name_en="KP-2C range flight",
                      tip="30 m에서 천이해 날개로 150 m까지 상승하고 20 m/s로 순항해 착륙에 쓸 전력을 남깁니다.",
                      plan=dict(transition_altitude_m=30, height_shape="climb", height_change_m=30,
                                cruise_altitude_m=150, cruise_speed_mps=20))],
}
TRANSITION_ALTITUDES_M = (30, 50, 100, 150, 300)
CRUISE_ALTITUDES_M = (100, 150, 300, 450, 600)
ARRIVAL_ALTITUDES_M = (30, 50, 100)
HEIGHT_CHANGES_M = (5, 10, 20, 30)
HOVER_TIMES_S = (3, 6, 10, 20)

plan_ranges = _native.plan_ranges
leg_lengths = _native.leg_lengths
cruise_wind_delay = _native.cruise_wind_delay
sustained_tailwind = _native.sustained_tailwind
plan_tuning = _native.plan_tuning


def cruise_speeds(profile):
    return _native.offered_cruise_speeds(profile["cruise_mps"])


def plan_options(models, transition_modes):
    """Recommended values, allowed numeric ranges and named procedures for the setup form."""
    named = lambda table: [dict(id=key, name=item["name"], name_en=item["name_en"], tip=item.get("tip", "")) for key, item in table.items()]
    method = lambda key, direction: dict(
        id=key, name=transition_modes[key].get(f"{direction}_name", transition_modes[key]["name"]),
        name_en=transition_modes[key].get(f"{direction}_name_en", transition_modes[key]["name_en"]))
    return dict(
        transition_altitudes_m=list(TRANSITION_ALTITUDES_M), cruise_altitudes_m=list(CRUISE_ALTITUDES_M),
        arrival_altitudes_m=list(ARRIVAL_ALTITUDES_M), height_changes_m=list(HEIGHT_CHANGES_M), hover_times_s=list(HOVER_TIMES_S),
        height_shapes=named(HEIGHT_SHAPES), paces=named(PACES),
        methods=[method(key, "forward") for key in DEPARTURE_METHODS],
        return_methods=[method(key, "reverse") for key in transition_modes],
        cruise_speeds_mps={model["id"]: cruise_speeds(model["profile"]) for model in models},
        numeric_ranges={model["id"]: plan_ranges(model["profile"]) for model in models},
        cruise_altitude_by_model_m={model["id"]: model["profile"]["test_cruise_altitude_m"] for model in models},
        presets=[dict(id=key, **item) for key, item in PRESETS.items()],
        model_presets={m["id"]: MODEL_PRESETS[m["id"]] for m in models if m["id"] in MODEL_PRESETS},
        default=dict(DEFAULT_PLAN),
    )


def check_plan(profile, transition_modes, raw=None):
    """Validate the numeric references and procedures before expanding or flying a case."""
    return _native.check_plan(profile, list(transition_modes), raw)


def conversion_height(plan, progress):
    """The height asked for at a share of the way through the conversion (0 on the rotors, 1 on the wing)."""
    return _native.conversion_height(plan["height_shape"], plan["transition_altitude_m"], plan["height_change_m"], progress)


def profile_scenario(site, plan, approach_mps=None):
    """The scenario of one plan: the route's legs at its cruise speed, the last bend at its approach speed."""
    points, track = _native.profile_course(site["route"]["corners"], plan, approach_mps)
    route = site["route"]
    names = {item["id"]: item for item in site["vertiports"]}
    start, goal = names[route["origin"]], names[route["destination"]]
    return dict(id="v2v_profile", procedure="seoul_route",
                name=f"{start['name']} 출발, {goal['name']} 도착 시험 비행", name_en=f"{start['name_en']} to {goal['name_en']} test flight",
                description="수직 이륙, 호버, 천이, 순항, 복귀 천이, 수직 착륙",
                description_en="Vertical take-off, hover, conversion, cruise, reconversion and vertical landing",
                waypoints=points, ground_track=track)


class VdtProfileFlight(KP2Flight, _native.ProfileFlight):
    """A KP-2 flight along the test route by a plan. Take-off starts it; it lands and parks by itself."""

    def __init__(self, runtime, site, profile, plan, *, controller=None, **options):
        self.plan = plan
        approach_mps = _native.approach_speed(runtime.model.profile["full_tilt_mps"], plan["cruise_speed_mps"])
        super().__init__(runtime, site, profile, profile_scenario(site, plan, approach_mps), plan, controller=controller,
                         buildings=route_field(site), stopping=stopping_distances(),
                         route_length_m=site["route"]["length_m"], **options)

    def instruments(self):
        # The display draws the course this flight flies; it is not one of the catalogue's.
        return dict(super().instruments(), scenario=self.scenario, plan=self.plan, obstacles=self.scenario["obstacles"])
