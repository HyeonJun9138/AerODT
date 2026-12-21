"""A vertiport-to-vertiport flight test whose mission profile is chosen, not fixed.

The procedure is the one the Seoul route flies (stand by, climb on the rotors, hover, convert, cruise,
return to the hover, land), with the heights of each part, the height the aircraft holds or changes
through the conversion, the cruise speed and the way each conversion is flown taken from a plan.
The controller still owns stability and allocation: the plan only chooses references it already
accepts (its transition modes, its tuning values) and the height the mission asks for.
"""

from math import atan2, ceil, cos, degrees, expm1, hypot, pi, radians, remainder, sin, sqrt

from engine.simulation.control.simple_flight.vdt_transition import smooth_progress
from solutions.aam.flight_simulation.mission.flight import clamp
from solutions.aam.flight_simulation.mission.vdt_flight import VdtFlight
from solutions.aam.flight_simulation.mission.vdt_seoul_route import (
    _course, _hover_velocity, _route_leg, _route_turn, _slew_velocity, _to_height, _turn, pad_error, runup_speed)
from solutions.aam.flight_simulation.mission.vdt_turn_course import plot_path, turn_leg

from .route_obstacles import (
    CLEARANCE_M, HOVER_SIDE_M, WING_SIDE_M, RouteHeights, climb_slope, hover_floor, route_field)
from .seoul_site import CEILING_M, route_waypoints
from .stopping import ENTRY_S, STOP_SHARE, STOP_SHORT_M, crosswind_reserve, ground_speed_for, ground_stop, stopping_table
from .transition_procedures import PRESETS, procedure_ids, procedure_levels, tilt_height

# What the aircraft does with its height while the nacelles go forward.
HEIGHT_SHAPES = {
    "hold": dict(name="고도 유지", name_en="Hold height", tip="천이 내내 같은 고도"),
    "climb": dict(name="상승하며 천이", name_en="Climb through", tip="천이가 끝날 때까지 고도 변화량만큼 상승"),
    "descend": dict(name="하강하며 천이", name_en="Descend through", tip="천이가 끝날 때까지 고도 변화량만큼 하강"),
    "bump": dict(name="상승 후 복귀", name_en="Rise and return", tip="천이 중간에 가장 높고 끝에 처음 고도"),
    "dip": dict(name="하강 후 복귀", name_en="Dip and return", tip="천이 중간에 가장 낮고 끝에 처음 고도"),
}
# The controller's own conversion references (profiles.json transition_modes). Its climbing ones are left
# out of the departure: the height through the conversion is the plan's.
DEPARTURE_METHODS = ("auto", "nacelle", "pitch", "attitude", "staged")
# Measured 2026-12-03 over the test route: the KP-2A converts in 55, 45 and 38 s, the KP-2C in 31, 19 and 16 s.
PACES = {
    "slow": dict(name="느림", name_en="Slow", acceleration=0.6, tilt=0.5, tip="천이 가속과 틸트 속도 낮춤"),
    "normal": dict(name="보통", name_en="Normal", acceleration=1.0, tilt=1.0, tip="기체 기본값"),
    "fast": dict(name="빠름", name_en="Fast", acceleration=1.6, tilt=2.0, tip="천이 가속과 틸트 속도 높임"),
}
# Climb on the wing and use the lower offered cruise speed to retain charge for the vertical landing.
MODEL_PRESETS = {
    "kp2c_v21": [dict(id="range_climb", name="KP-2C 절전 비행", name_en="KP-2C range flight",
                      tip="30 m에서 천이해 날개로 150 m까지 상승하고 20 m/s로 순항해 착륙에 쓸 전력을 남깁니다.",
                      plan=dict(transition_altitude_m=30, height_shape="climb", height_change_m=30,
                                cruise_altitude_m=150, cruise_speed_mps=20))],
}
# The conversion's length in seconds at a normal pace, as measured above (for drawing where the wing takes over).
CONVERSION_S = {"kp2a_v04": 45.0, "kp2c_v21": 19.0}
# The small aircraft's conversion stalls short of its cruise speed when its acceleration limit is lowered
# (at 0.9 of it already); its slow pace is its nacelles' alone.
LOWEST_ACCELERATION_FACTOR = {"kp2c_v21": 1.0}
TRANSITION_ALTITUDES_M = (30, 50, 100, 150, 300)
CRUISE_ALTITUDES_M = (100, 150, 300, 450, 600)
ARRIVAL_ALTITUDES_M = (30, 50, 100)
HEIGHT_CHANGES_M = (5, 10, 20, 30)
HOVER_TIMES_S = (3, 6, 10, 20)
# Cruise speeds offered, as shares of the aircraft's own. Each was flown along the route before it was listed.
CRUISE_FACTORS = (0.9, 1.0, 1.1, 1.2)
DEFAULT_PLAN = dict(
    transition_altitude_m=50, hover_s=6, height_shape="hold", height_change_m=10, method="auto", pace="normal",
    cruise_altitude_m=300, cruise_speed_mps=None, return_method="auto", arrival_altitude_m=30,
    departure_procedure="custom", arrival_procedure="mirror")
LOWEST_CONVERSION_M = 15.0
MAX_FLIGHT_S = 3600.0
# The wing-borne descent to the arrival height: about four degrees, inside the aircraft's own glide.
DESCENT_SLOPE = 0.07
# How far ahead of the aircraft the building heights are read, in seconds of its ground speed: the height loop
# (0.45 per second) then reaches a rise as it arrives instead of a few seconds after.
HEIGHT_LOOKAHEAD_S = 3.0
# The height loop lags its reference even on a nominal reconversion. Reserve
# this much on the moving trajectory, leaving the deck and collision tests alone.
HEIGHT_TRACKING_RESERVE_M = 1.5
PLANNED_CLEARANCE_M = CLEARANCE_M + HEIGHT_TRACKING_RESERVE_M
# How close beside the aircraft a building counts for the record's least clearance over the buildings.
CLEARANCE_SIDE_M = 25.0
# Below this share of its full-tilt speed the aircraft is guided onto the pad by distance (half was too late for the
# small aircraft's attitude-holding return, which barely slows while its nacelles stay forward).
LATE_GUIDANCE_SHARE = 0.65
# The approach speed, as a share of the full-tilt speed, and the wing-borne deceleration planned to reach it (the
# full-size aircraft slows near 0.6 m/s^2 on its drag, less while it comes down; at 0.5 and three seconds' margin it
# came into the last bend at 62 m/s, ran wide of the final and into a 100 m block beside it).
APPROACH_SHARE = 1.1
APPROACH_DECEL_MPS2 = 0.35
# The last part of braking asks for this share of the measured deceleration: tracked at the full figure it lagged
# and ran 15 m past the pad.
LATE_STOP_SHARE = 0.8
# Within this distance of the pad the last of the braking closes on it in proportion (a pad overflown at a few
# metres a second was turned back to at the same speed, and the aircraft circled it in a following wind).
LATE_CAPTURE_GAIN = 0.45
# Horizontal braking allowed while descending to the pad. Leave margin below the
# 0.65 m/s² command slew so a rotor descent and a level intercept join smoothly.
PAD_DECEL_MPS2 = .45
FINAL_ALIGNMENT = cos(radians(6.))
# The wing-borne descent ends this many seconds before the braking point. Two were too few: the aircraft began
# the reconversion still sinking nose down, and a method that holds its entry attitude then sped up past the pad.
LEVEL_BEFORE_BRAKING_S = 8.0
# Ground-track gradient on the rotor-borne T4 arrival, at 5 m/s forward and 1.5 m/s down.
ROTOR_DESCENT_SLOPE = .3


def sustained_tailwind(previous, wind, mean, north, east, dt, tau):
    """Filter the change along the final track, in m/s on the simulation clock."""
    along = (wind[0] - mean[0]) * north + (wind[1] - mean[1]) * east
    weight = -expm1(-max(0., dt) / tau)
    return previous * (1. - weight) + along * weight


def cruise_speeds(profile):
    return [round(profile["cruise_mps"] * factor) for factor in CRUISE_FACTORS]


def plan_ranges(profile):
    """Continuous inputs for the Seoul test site and the aircraft's automatic cruise profile."""
    height = (LOWEST_CONVERSION_M, CEILING_M)
    return dict(transition_altitude_m=height, cruise_altitude_m=height, arrival_altitude_m=height,
                height_change_m=(0, CEILING_M - LOWEST_CONVERSION_M), hover_s=(0, MAX_FLIGHT_S),
                cruise_speed_mps=(profile["full_tilt_mps"], max(cruise_speeds(profile))))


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
    if raw is not None and not isinstance(raw, dict):
        raise ValueError("임무 프로파일 형식을 확인하세요.")
    plan = {**DEFAULT_PLAN, "cruise_altitude_m": profile.get("test_cruise_altitude_m", DEFAULT_PLAN["cruise_altitude_m"]), **(raw or {})}
    if plan.keys() - DEFAULT_PLAN.keys():
        raise ValueError("임무 프로파일 항목을 확인하세요.")
    if plan["cruise_speed_mps"] is None:
        plan["cruise_speed_mps"] = round(profile["cruise_mps"])
    offered = dict(
        height_shape=tuple(HEIGHT_SHAPES), pace=tuple(PACES), method=DEPARTURE_METHODS,
        return_method=tuple(transition_modes),
        departure_procedure=("custom", *PRESETS), arrival_procedure=("custom", "mirror", *PRESETS))
    words = dict(transition_altitude_m="천이 고도", cruise_altitude_m="순항 고도", arrival_altitude_m="도착 고도",
                 height_change_m="고도 변화량", hover_s="호버 시간", height_shape="천이 중 고도", pace="천이 속도",
                 method="천이 방식", return_method="복귀 방식", cruise_speed_mps="순항 속도",
                 departure_procedure="출발 천이 절차", arrival_procedure="도착 역천이 절차")
    for key, (low, high) in plan_ranges(profile).items():
        if type(plan[key]) not in (int, float) or not low <= plan[key] <= high:
            raise ValueError(f"{words[key]} 입력 범위는 {low:g}~{high:g}입니다.")
    for key, choices in offered.items():
        if not isinstance(plan[key], str) or plan[key] not in choices:
            raise ValueError(f"{words[key]} 선택을 확인하세요.")
    departure, arrival = procedure_ids(plan)
    for mode, field in ((departure, "transition_altitude_m"), (arrival, "arrival_altitude_m")):
        if mode in ("T4", "T5") and plan[field] >= plan["cruise_altitude_m"]:
            raise ValueError(f"{mode} 절차의 {'이륙' if field == 'transition_altitude_m' else '도착'} 고도는 순항 고도보다 낮아야 합니다.")
        levels = procedure_levels(mode, plan[field], plan["cruise_altitude_m"], plan["height_change_m"])
        if levels and not LOWEST_CONVERSION_M <= levels.wing_entry <= CEILING_M:
            raise ValueError(f"{mode} 천이 고도를 {LOWEST_CONVERSION_M:g}~{CEILING_M:g} m 안으로 설정하세요.")
    if departure == "custom" and plan["height_shape"] in ("descend", "dip") and plan["transition_altitude_m"] - plan["height_change_m"] < LOWEST_CONVERSION_M:
        raise ValueError("하강 천이는 천이 고도에서 고도 변화량을 뺀 값이 15 m 이상이어야 합니다.")
    if departure == "custom" and plan["height_shape"] in ("climb", "bump") and plan["transition_altitude_m"] + plan["height_change_m"] > CEILING_M:
        raise ValueError(f"상승 천이의 최고 고도는 {CEILING_M:g} m 이하여야 합니다.")
    return plan


def plan_tuning(model, profile, plan, controller=None):
    """The controller tuning a plan flies with: the chosen controller's values, then the plan's speed and pace."""
    preset = {key: dict(value) for key, value in (controller or {}).items() if key in ("limits", "profile", "handling", "gains") and value}
    values, gains = preset.setdefault("profile", {}), preset.setdefault("gains", {})
    pace = PACES[plan["pace"]]
    if plan["cruise_speed_mps"] != values.get("cruise_mps", profile["cruise_mps"]):
        values["cruise_mps"] = float(plan["cruise_speed_mps"])
    acceleration = max(pace["acceleration"], LOWEST_ACCELERATION_FACTOR.get(model, 0.0))
    if acceleration != 1:
        # Both limits default to the acceleration limit in the controller.
        # Preserve them before adjusting the pace of the forward conversion.
        nominal = values.get("acceleration_limit_mps2", profile["acceleration_limit_mps2"])
        for key in ("deceleration_limit_mps2", "hover_acceleration_limit_mps2"):
            values.setdefault(key, profile.get(key, nominal))
        values["acceleration_limit_mps2"] = nominal * acceleration
    if pace["tilt"] != 1:
        rate = gains.get("tilt_rate_deg_s", profile["tilt_rate_deg_s"]) * pace["tilt"]
        gains["tilt_rate_deg_s"] = clamp(rate, 0.4 * profile["tilt_rate_deg_s"], 2 * profile["tilt_rate_deg_s"])
        if pace["tilt"] > 1:
            values["conversion_tilt_rate_deg_s"] = gains["tilt_rate_deg_s"]
    return {key: value for key, value in preset.items() if value}


def approach_speed(profile, plan):
    """The wing-borne speed the last bend and the final are flown at: the plan's cruise, at most APPROACH_SHARE of the
    full-tilt speed. The full-size aircraft stops in 2.5 to 4 km from its cruise and the final off the river is 2 km."""
    return min(float(plan["cruise_speed_mps"]), APPROACH_SHARE * profile["full_tilt_mps"])


def profile_scenario(site, plan, approach_mps=None):
    """The scenario of one plan: the route's legs at its cruise speed, the last bend at its approach speed."""
    points = route_waypoints(site, plan["cruise_altitude_m"], plan["cruise_speed_mps"], final_speed_mps=approach_mps)
    track = plot_path(points)
    track[1][2] = plan["transition_altitude_m"]
    track[-2][2] = plan["arrival_altitude_m"]
    route = site["route"]
    names = {item["id"]: item for item in site["vertiports"]}
    start, goal = names[route["origin"]], names[route["destination"]]
    return dict(id="v2v_profile", procedure="seoul_route",
                name=f"{start['name']} 출발, {goal['name']} 도착 시험 비행", name_en=f"{start['name_en']} to {goal['name_en']} test flight",
                description="수직 이륙, 호버, 천이, 순항, 복귀 천이, 수직 착륙",
                description_en="Vertical take-off, hover, conversion, cruise, reconversion and vertical landing",
                waypoints=points, ground_track=track)


def leg_lengths(points):
    """How long the leg ending at each waypoint is, an arc by its own length."""
    lengths, previous = [], (0.0, 0.0)
    for point in points:
        arc = point.get("arc")
        here = (point["north_m"], point["east_m"])
        lengths.append(abs(radians(arc["sweep_deg"])) * arc["radius_m"] if arc else hypot(here[0] - previous[0], here[1] - previous[1]))
        previous = here
    return lengths


def cruise_wind_delay(points, lengths, cruise, wn, we):
    """Extra seconds to fly the ground track. Use each arc's mean direction and true length."""
    if not (wn or we):
        return 0.
    previous_n = previous_e = seconds = 0.
    for point, length in zip(points, lengths):
        course = atan2(point["east_m"] - previous_e, point["north_m"] - previous_n)
        previous_n, previous_e = point["north_m"], point["east_m"]
        north, east = cos(course), sin(course)
        along = wn * north + we * east
        across = we * north - wn * east
        # Reserve the airspeed component needed to cancel drift. An untrackable
        # leg keeps the existing timeout instead of granting an infinite delay.
        if abs(across) >= cruise:
            return 0.
        ground = along + sqrt(cruise * cruise - across * across)
        if ground <= 0.:
            return 0.
        seconds += length / ground
    return max(0., seconds - sum(lengths) / cruise)


def conversion_height(plan, progress):
    """The height asked for at a share of the way through the conversion (0 on the rotors, 1 on the wing)."""
    base, change, shape = plan["transition_altitude_m"], plan["height_change_m"], plan["height_shape"]
    progress = clamp(progress, 0.0, 1.0)
    eased = progress * progress * (3 - 2 * progress)
    if shape == "climb":
        return base + change * eased
    if shape == "descend":
        return base - change * eased
    if shape == "bump":
        return base + change * sin(pi * progress)
    if shape == "dip":
        return base - change * sin(pi * progress)
    return float(base)


def profile_command(flight, s):
    """Velocity, climb and yaw-rate for the planned profile, by the same inputs as the manual controller."""
    plan = flight.plan
    stage, now = flight.test_phase, s["time_s"]
    points = flight.scenario["waypoints"]
    cruise_height, arrive_height = plan["cruise_altitude_m"], plan["arrival_altitude_m"]
    # The plan's transition height, or higher where the buildings past the pad need it (VdtProfileFlight.start_height).
    start_height = flight.start_height
    heights = flight.heights
    approach = flight.veering_approach
    departure, returning = flight.departure_levels, flight.arrival_levels
    arrival = flight.arrival_transition if stage in ("recover", "rotor_descent", "pad_approach", "arrival_hover", "land") else (
        flight.transition.selected["reverse"])
    tuning = flight.transition.tuning
    recovery_height = arrive_height
    if stage == "recover" and flight.arrival_height is not None:
        recovery_height = flight.arrival_height
    speed = hypot(s["north_mps"], s["east_mps"])
    stop = (0., 0., 0., 0.)
    flight.height_ref = None
    if stage == "depart_wait":
        quiet = s["grounded"] and speed < .35 and max(abs(rate) for rate in s["vdt"]["rates_deg_s"]) < 1.
        if flight._steady(quiet, now, 6.):
            flight._stage("climb", now)
        return stop
    if stage in ("climb", "depart_hover"):
        recovery = flight.departure_correction
        north, east = _hover_velocity(-s["north_m"], -s["east_m"], recovery.get("position_speed_mps", 2.))
        heading = flight.hover_departure_heading(s)
        at_height = abs(s["altitude_m"] - start_height) < .55 and abs(s["climb_mps"]) < .3
        if stage == "climb" and at_height:
            flight.phase = "flying"
            flight._stage("depart_hover", now)
        if stage == "depart_hover" and flight._steady(
            at_height and speed < .5 and abs(remainder(heading - s["heading_deg"], 360)) < 3., now, float(plan["hover_s"])
        ):
            flight.route_velocity = (now, s["north_mps"], s["east_mps"])
            flight.route_turn = (now, 0.)
            flight._stage("rotor_climb" if flight.departure_procedure == "T4" else "conversion", now)
        turn_height = flight.runtime.model.profile.get("departure_turn_height_m", start_height)
        turn_rate = approach["departure_yaw_limit_deg_s"] if approach else 5.
        turn_rate = recovery.get("yaw_limit_deg_s", turn_rate)
        yaw = 0.
        if stage == "depart_hover" or s["altitude_m"] >= turn_height:
            # A moving wind reference must be tracked throughout the same
            # uninterrupted hover interval as in still air.
            assist = flight.departure_yaw if flight.wind_departure else None
            yaw = (_turn(s, heading, assist["limit_deg_s"], gain_per_s=assist["gain_per_s"])
                   if assist else _turn(s, heading, turn_rate))
        flight.height_ref = start_height
        return north, east, _to_height(start_height, s, 2.1), yaw
    along = flight.track_position(s)
    # The lowest height the buildings allow a little ahead, where the aircraft will be when the height loop has answered.
    clear = max(heights.safe_at(along + HEIGHT_LOOKAHEAD_S * speed), flight.local_floor(s))
    if stage in ("rotor_climb", "conversion", "route_cruise"):
        heading, distance, passed, feedforward, offset = flight.profile_leg(s, speed)
        capture = stage == "route_cruise" and not passed and flight.capturing_final(s, speed, distance, arrival)
        if flight.mission_index < len(points) - 1 and (passed or capture):
            flight.mission_index += 1
            flight._event("waypoint", index=flight.mission_index, distance_m=distance, time_s=now,
                          **({"capture": "final_tangent"} if capture else {}))
            heading, distance, _, feedforward, offset = flight.profile_leg(s, speed)
        if stage in ("rotor_climb", "conversion") and not flight.cruise_requested:
            diagonal = stage == "rotor_climb"
            entry = max(start_height, departure.rotor_end if diagonal else start_height, clear)
            if flight.departure_procedure != "T5" or flight.wind_departure:
                runup = flight.runup_command(s, heading, speed, entry, diagonal=diagonal)
                if runup is not None:
                    return runup
            if diagonal:
                flight._stage("conversion", now)
                stage = "conversion"
            flight.runtime.set_cruise(True)
            flight.cruise_requested = True
            if departure and departure.rotor_end != departure.wing_entry:
                # A rapid small-aircraft conversion needs enough nacelle travel time to fly the height excursion.
                flight.transition.forward_rate_limit_deg_s = 90 * 1.6 / abs(departure.wing_entry - departure.rotor_end)
        on_wing = s["flight_regime"] == "cruise" and s["airspeed_mps"] > .92 * flight.cruise_mps()
        if stage == "conversion" and on_wing:
            flight.transition.forward_rate_limit_deg_s = None
            flight.height_ramp = None
            flight._stage("route_cruise", now)
            stage = "route_cruise"
        if stage == "conversion":
            # The nacelles' own progress: 90 degrees from horizontal on the rotors, 0 on the wing.
            progress = 1 - s["front_tilt_deg"] / 90
            if departure:
                height = max(flight.tilt_reference(departure.rotor_end, departure.wing_entry, progress, now), clear)
                vertical = 3.
            else:
                height = max(conversion_height(dict(plan, transition_altitude_m=start_height), progress), clear)
                vertical = 2.
        else:
            remaining = distance + sum(flight.leg_lengths[flight.mission_index + 1:])
            # Slow on the wing to the approach speed before the last bend, and keep to it from there.
            # A calibration measures the full entry speed with the normal braking guidance disconnected.
            approach_mps = flight.approach_in_gust()
            final = flight.leg_lengths[-1] + flight.leg_lengths[-2] if len(flight.leg_lengths) > 1 else 0.
            slow_from = final + max(0., speed * speed - approach_mps ** 2) / (2 * APPROACH_DECEL_MPS2) + 5 * speed
            if approach_mps < speed and not flight.approaching:
                flight.approaching = remaining <= slow_from
            flight.runtime.controller.route_speed_limit_mps = approach_mps if flight.approaching else None
            braking_distance = flight.braking_distance(speed, arrival) + flight.rotor_approach_distance
            # Level before the slowing begins: coming down while slowing turns height back into speed (a late
            # descent reached the last bend at 65 m/s).
            level_from = max(braking_distance + LEVEL_BEFORE_BRAKING_S * speed, slow_from if flight.approaching or approach_mps < speed else 0.)
            if returning:
                # A changing speed or a new waypoint must not undo a wing-borne climb/descent already flown.
                # Use the route station and the same approach reserve as the drawn profile.
                remaining = max(0., heights.length - along)
                level_from = max(flight.approach_level_from_m, braking_distance + LEVEL_BEFORE_BRAKING_S * approach_mps)
            # The arrival height is kept over the reconversion's whole stretch, so it is at least what the
            # buildings between the braking point and the pad need.
            level = max(returning.wing_entry if returning else arrive_height,
                        heights.remaining_at(along + max(0., remaining - braking_distance)) + flight.downflow_margin_m)
            # Come down on the wing to be level at the arrival height by the braking point. A descending
            # approach keeps its own shallow slope over its last metres, down to the pad.
            if returning:
                height = flight.wing_approach_height(level, remaining - level_from)
            else:
                height = level + DESCENT_SLOPE * max(0., remaining - level_from)
                if arrival == "path":
                    height += flight.path_offset(remaining)
            # Over the buildings first: above the cruise height too where a tower needs it.
            descending = height < cruise_height
            height = max(height if returning else min(float(cruise_height), height), clear)
            if descending:
                # Once coming down, not below anything still ahead before the braking point: a tower near the end
                # would otherwise be dived under and climbed back over.
                height = max(height, heights.highest_between(along, along + max(0., remaining - braking_distance)))
            vertical = flight.wing_climb_mps if height >= s["altitude_m"] else flight.wing_descent_mps
            if flight.mission_index == len(points) - 1 and distance <= braking_distance:
                flight.arrival_transition = arrival
                flight.arrival_hover_height = None
                flight.arrival_height = None
                if returning and returning.rotor_end == returning.wing_entry:
                    # Hold the actual entry height over the obstacle that raised the approach.
                    flight.arrival_height = max(returning.wing_entry, s["altitude_m"], heights.remaining_at(along))
                elif not returning and arrival == "auto":
                    # A strong headwind can put the braking point just past a
                    # tall building. Hold the entry height until the nacelles
                    # are upright. The pad approach owns the remaining descent.
                    flight.arrival_height = max(arrive_height, s["altitude_m"])
                    flight.height_ramp = None
                elif not returning and arrival not in ("auto", "path"):
                    climb_height = tuning["climb_height_m"] if arrival == "climb" else 0.
                    flight.arrival_height = min(flight.ceiling_m, s["altitude_m"] + climb_height)
                if arrival == "path":
                    flight.transition.route_height = height
                flight.brake_ref = flight.recover_floor = None
                flight.tilt_sample = None
                flight.runtime.controller.route_speed_limit_mps = None
                flight._request_hover()
                flight._stage("recover", now)
                return stop
        # What is recorded as asked for on the wing is the climb or descent itself, at the rate allowed, so the
        # record's height error is the tracking error and not the distance still to go.
        flight.height_ref = height if stage == "conversion" else flight.ramped_height(height, s, vertical)
        bearing = radians(s["heading_deg"])
        return offset * cos(bearing), offset * sin(bearing), _to_height(height, s, vertical), _route_turn(flight, s, heading, speed, feedforward)
    dn, de = pad_error(flight, s)
    distance = hypot(dn, de)
    wn, we, _ = flight.runtime.base_wind
    align = hypot(wn, we) >= flight.runtime.model.profile["landing_alignment_wind_mps"]
    if approach:
        wn, we, _ = s["vdt"]["wind"]["ned_mps"]
    arrival_heading = (atan2(-we, -wn) * 180 / pi)
    if approach:
        heading_error = remainder(arrival_heading - s["vdt"]["control"]["heading_ref_deg"], 360)
        yaw = clamp(approach["heading_gain_per_s"] * heading_error, -approach["yaw_limit_deg_s"], approach["yaw_limit_deg_s"])
    else:
        yaw = _turn(s, arrival_heading, 6.) if align else 0.
    lined_up = not align or abs(remainder(arrival_heading - s["heading_deg"], 360)) < 12.
    if stage == "recover":
        if returning:
            recovery_height = flight.tilt_reference(returning.wing_entry, returning.rotor_end, s["front_tilt_deg"] / 90, now)
            if flight.arrival_height is not None:
                recovery_height = flight.arrival_height
        speed_limit = flight.runup_speed if flight.rotor_approach_distance else .38
        level = s["front_tilt_deg"] > 89 and speed < speed_limit and abs(s["climb_mps"]) < .35
        if returning:
            level = level and abs(s["altitude_m"] - max(recovery_height, flight.recover_floor or 0., flight.local_floor(s))) < 1.
        if arrival != "auto":
            level = level and abs(s["roll_deg"]) < 8. and abs(s["vdt"]["rates_deg_s"][2]) < 8.
        if flight._steady(level and abs(s["vdt"]["rates_deg_s"][1]) < 2., now, 1.5):
            if flight.rotor_approach_distance:
                # Use the distance actually left after braking; wind and the final bend change it.
                flight.rotor_descent_gradient = (s["altitude_m"] - arrive_height) / max(1., distance)
                flight.route_velocity = (now, s["north_mps"], s["east_mps"])
            else:
                flight.route_velocity = (now, 0., 0.)
            flight._stage("rotor_descent" if flight.rotor_approach_distance else "pad_approach", now)
        # Never lower than the buildings between the braking point and the pad need (the deck itself excepted),
        # held from where braking began: coming down while braking turns height into speed, and the stop runs long.
        if flight.recover_floor is None:
            flight.recover_floor = heights.remaining_at(along)
        if arrival == "path" and not returning:
            base = max(recovery_height, flight.recover_floor)
            recovery_height = min(float(cruise_height), base + flight.path_offset(distance))
        recovery_height = max(recovery_height, max(flight.recover_floor, flight.local_floor(s)) + flight.downflow_margin_m)
        if arrival != "auto":
            flight.transition.route_height = recovery_height
        # Fade in wind alignment as braking finishes.
        alignment = clamp((9. - speed) / 4., 0., 1.)
        if arrival != "auto":
            alignment = min(alignment, clamp((s["front_tilt_deg"] - 76.) / 12., 0., 1.))
        alignment = smooth_progress(alignment)
        flight.height_ref = recovery_height
        # Stop short in gusts. The rotor-borne approach closes the reserved distance to the actual pad.
        reserve = flight.rotor_approach_distance + LEVEL_BEFORE_BRAKING_S * flight.approach_gust_mps
        stop_n = dn - reserve * flight.final_north
        stop_e = de - reserve * flight.final_east
        north, east = flight.braking_velocity(s, stop_n, stop_e, arrival)
        return north, east, _to_height(recovery_height, s, 3. if returning else 1.4), yaw * alignment
    if stage == "rotor_descent":
        floor = flight.pad_floor(s, distance)
        slope = flight.rotor_descent_gradient
        height = max(floor, min(returning.rotor_end, arrive_height + slope * distance))
        # Slow the approach if the aircraft is still above its descent path.
        speed_limit = clamp(1.5 / max(ROTOR_DESCENT_SLOPE, slope) - .15 * max(0., s["altitude_m"] - height), .5, 5.)
        speed_limit = min(speed_limit, sqrt(2 * PAD_DECEL_MPS2 * distance))
        north, east = _hover_velocity(dn, de, speed_limit) if s["altitude_m"] >= floor - 3. else (0., 0.)
        north, east = _slew_velocity(flight, s, north, east, .65)
        if distance < 3. and abs(s["altitude_m"] - arrive_height) < 3.:
            flight._stage("pad_approach", now)
        flight.height_ref = height
        return north, east, _to_height(height, s, 1.8), yaw
    if stage in ("pad_approach", "arrival_hover"):
        gust_transition = arrival != "auto" and approach is not None
        hold_height = flight.arrival_hover_height or float(arrive_height)
        reserve = (flight.turbulence_flare or {}).get("landing_reserve")
        limited = reserve and s["vdt"]["battery"].get("discharge_limit_w", float("inf")) < reserve["min_power_w"]
        if (gust_transition or limited) and stage == "arrival_hover":
            if (distance < .85 and speed < .35 and s["climb_mps"] < -.20
                    and s["altitude_m"] < hold_height - .35):
                hold_height = max(2., s["altitude_m"] + .25 * s["climb_mps"])
                flight.arrival_hover_height = hold_height
        # On the rotors to the pad over whatever stands between (decks excepted): climb first if below it.
        floor = flight.pad_floor(s, distance)
        below = s["altitude_m"] < floor - 3.
        speed_limit = min(7., sqrt(2 * PAD_DECEL_MPS2 * distance))
        north, east = (0., 0.) if below else _hover_velocity(dn, de, speed_limit)
        north, east = _slew_velocity(flight, s, north, east, .65)
        # Intercept the pad at height and descend into the arrival hover.
        target_height = min(float(cruise_height), hold_height + .12 * distance) if lined_up or approach else s["altitude_m"]
        if arrival != "auto" and approach and target_height < s["altitude_m"]:
            quiet = abs(s["roll_deg"]) < 10. and max(map(abs, s["vdt"]["rates_deg_s"])) < 14.
            if not (lined_up and quiet):
                target_height = s["altitude_m"]
        target_height = max(target_height, floor)
        height_window, climb_window = (.65, .4) if gust_transition else (.45, .25)
        on_station = (distance < .85 and speed < .35 and abs(s["altitude_m"] - hold_height) < height_window
                      and abs(s["climb_mps"]) < climb_window)
        if stage == "pad_approach" and lined_up and on_station:
            flight.arrival_hover_height = hold_height
            flight._stage("arrival_hover", now)
        if stage == "arrival_hover":
            # Keep at least eight seconds over the pad. With little lift reserve,
            # don't spend it climbing back into the same gust after a sink.
            settled = flight._steady(on_station and (lined_up or gust_transition), now,
                                     reserve["settle_s"] if limited else 8.)
            if settled and lined_up and now - flight.phase_start >= 8.:
                if limited:
                    flight.metrics["landing_reserve_w"] = s["vdt"]["battery"]["discharge_limit_w"]
                    flight.metrics["landing_settled_s"] = now - flight.stable_s
                flight.phase = "landing"
                flight._stage("land", now)
        flight.height_ref = target_height
        trim = flight.hover_tilt_trim
        if stage == "pad_approach" and not returning and arrival == "auto":
            # As on the wing, record the rate-limited reference along the
            # descent. The velocity loop takes the final height directly:
            # feeding it the ramp a second time delays gust recovery.
            rate = trim["approach_descent_mps"] if trim else 1.8
            flight.height_ref = max(floor, flight.ramped_height(target_height, s, rate))
        if trim and flight.test_phase == "pad_approach":
            climb = trim["approach_height_gain_per_s"] * (target_height - s["altitude_m"])
            return north, east, clamp(climb, -trim["approach_descent_mps"], 2.), yaw
        return north, east, _to_height(target_height, s, 1.8), yaw
    if stage == "land" and not s["grounded"] and flight.landing_correction:
        return flight.landing_in_gust(s, dn, de, heading_error)
    if stage == "land" and not s["grounded"]:
        north, east = _hover_velocity(dn, de, 2.)
        height = s["altitude_m"]
        if approach:
            clearance = max(0., height + approach["flare_lookahead_s"] * min(0., s["climb_mps"]))
            sink = clamp(approach["flare_gain_per_s"] * clearance, .18, 1.25)
        else:
            sink = clamp(.55 * height, .20, 1.25)
        climb = -sink if distance < 1. else 0.
        flight.height_ref = 0.
        return north, east, climb, yaw
    return stop


class VdtProfileFlight(VdtFlight):
    """A KP-2 flight along the test route by a plan. Take-off starts it; it lands and parks by itself."""

    def __init__(self, runtime, site, profile, plan, *, controller=None, **kwargs):
        self.plan = plan
        self.departure_procedure, self.arrival_procedure = procedure_ids(plan)
        cruise_height, change = plan["cruise_altitude_m"], plan["height_change_m"]
        self.departure_levels = procedure_levels(self.departure_procedure, plan["transition_altitude_m"], cruise_height, change)
        self.arrival_levels = procedure_levels(self.arrival_procedure, plan["arrival_altitude_m"], cruise_height, change)
        self.rotor_approach_distance = ((self.arrival_levels.rotor_end - self.arrival_levels.hover) / ROTOR_DESCENT_SLOPE
                                       if self.arrival_procedure == "T4" else 0.)
        self.rotor_descent_gradient = ROTOR_DESCENT_SLOPE
        self.tilt_sample = None
        self.approach_speed_mps = approach_speed(runtime.model.profile, plan)
        self.approach_gust_mps = 0.
        self.entry_wind_sample = None
        self.downflow_margin_m = 0.
        self.approaching = False
        scenario = profile_scenario(site, plan, self.approach_speed_mps)
        super().__init__(runtime, site, profile, scenario, **kwargs)
        self.leg_lengths = leg_lengths(self.scenario["waypoints"])
        self.height_ref = None
        self.height_ramp = None
        self.runup_speed = runup_speed(profile)
        self.wind_departure = False
        self.wind_sample = (0., *runtime.base_wind[:2])
        package = runtime.model.profile
        self._wind_corrections()
        self.transition.select("forward", plan["method"])
        self.transition.select("reverse", plan["return_method"])
        self.transition.follow_route_height = self.arrival_levels is not None
        tuning = plan_tuning(runtime.identifier, package, plan, controller)
        self.controller_name = (controller or {}).get("name")
        if tuning:
            self.runtime.controller.apply_tuning(self.controller_name or "plan", tuning)
        cruise = self.cruise_mps()
        # Wing-borne climb and descent the mission asks for at most; the descent keeps up with the approach slope.
        self.wing_climb_mps = min(6.0, 0.1 * cruise)
        self.wing_descent_mps = max(1.2, 1.4 * DESCENT_SLOPE * cruise)
        # The buildings under the track and the heights kept over them (route_obstacles.py).
        self.field = route_field(site)
        points = self.scenario["waypoints"]
        pad = points[-1]
        before = points[-2] if len(points) > 1 else dict(north_m=0., east_m=0.)
        final = atan2(pad["east_m"] - before["east_m"], pad["north_m"] - before["north_m"])
        self.final_north, self.final_east = cos(final), sin(final)
        wn, we = runtime.base_wind[:2]
        delay = cruise_wind_delay(points, self.leg_lengths, cruise, wn, we)
        self.cruise_timeout_s = min(MAX_FLIGHT_S, 240 + 1.6 * site["route"]["length_m"] / cruise + delay)
        self.route_energy = package.get("route_energy")
        self.route_time_s = sum(self.leg_lengths) / cruise + delay
        # During flare and braking the aircraft cannot correct lateral drift instantly. Reserve the
        # observed hover footprint plus the crosswind drift over the time reserved for levelling off.
        crosswind = abs(we * cos(final) - wn * sin(final))
        self.final_crosswind_mps = crosswind
        # Use the wind field's horizontal RMS envelope for planning, without
        # looking ahead in a seeded trace. Keep the mean for the speed law.
        spread = getattr(runtime.wind_field, "sigma", 0.)
        drift = hypot(crosswind, spread) * LEVEL_BEFORE_BRAKING_S
        approach_side = max(WING_SIDE_M, HOVER_SIDE_M + drift)
        if before.get("arc"):
            sweep = radians(before["arc"]["sweep_deg"])
            inbound = final - sweep
            tailwind = max(wn * cos(inbound) + we * sin(inbound), wn * cos(final) + we * sin(final))
            turn_to_wind = remainder(atan2(we, wn) - inbound, 2 * pi)
            if min(0., sweep) <= turn_to_wind <= max(0., sweep):
                tailwind = hypot(wn, we)
            if tailwind > self.runup_speed:
                # Slow for the bend without commanding rotor-borne speed on
                # the straight. The final leg has its own braking-distance check.
                wing_speed = min(self.approach_speed_mps, self.runtime.controller.cfg("full_tilt_mps"))
                self.approach_speed_mps = max(wing_speed, self.approach_speed_mps - tailwind)
        self.heights = RouteHeights(self.field, self.scenario["ground_track"], DESCENT_SLOPE, climb_slope(cruise),
                                   clearance=PLANNED_CLEARANCE_M,
                                   approach_length_m=sum(self.leg_lengths[-2:]), approach_side_m=approach_side)
        self.along_m = None
        self.pad_floor_cache = None
        self.local_floor_cache = (-1., 0.)
        # The plan's transition height, raised where a building ahead needs more than it.
        self.nominal_hover = self.departure_levels.hover if self.departure_levels else plan["transition_altitude_m"]
        # Keep the selected stationary hover and the setup's minimum. The
        # moving reference picks up the tracking reserve as conversion starts.
        self.start_height = float(max(self.nominal_hover, ceil(self.heights.safe_at(0.) - HEIGHT_TRACKING_RESERVE_M)))
        self.climb_timeout_s = 120 + self.start_height / 1.4
        # A calibration flight brakes this far from the pad with the zero-velocity command alone (stopping.py).
        self.brake_from_m = None
        self.stop_tables = {}
        self.nominal_approach_mps = self.approach_speed_mps
        self.approach_speed_mps = self.final_airspeed(plan["return_method"])
        # The falling speed reference of the last part of braking, and the height held through the reconversion.
        self.brake_ref = None
        self.recover_floor = None
        self.next_wind_sample_s = 0.
        approach = self.approach_speed_mps
        braking = self.braking_distance(approach, plan["return_method"]) + self.rotor_approach_distance
        final_run = sum(self.leg_lengths[-2:]) if len(self.leg_lengths) > 1 else 0.
        self.approach_level_from_m = max(braking + LEVEL_BEFORE_BRAKING_S * approach,
                                         final_run + max(0., cruise ** 2 - approach ** 2) / (2 * APPROACH_DECEL_MPS2) + 5 * cruise)
        self.scenario = dict(self.scenario, ground_track=self.planned_track(), obstacles=self.obstacle_summary())

    def _wind_corrections(self):
        package = self.runtime.model.profile
        self.departure_correction = (
            package.get("strong_wind_departure", {})
            if self.veering_approach and hypot(*self.runtime.base_wind[:2]) > self.runup_speed else {}
        )
        self.departure_yaw = (package.get("strong_wind_departure", {}).get("turbulence_yaw")
                              if self.turbulence_flare else None)
        self.landing_correction = package.get("strong_wind_landing") if self.departure_correction else None
        self.hover_tilt_trim = package.get("hover_tilt_trim") if self.landing_correction else None

    def change_wind(self, value):
        super().change_wind(value)
        self._wind_corrections()
        north, east = self.runtime.base_wind[:2]
        self.wind_sample = (self.runtime.tick * self.runtime.dt, north, east)
        self.next_wind_sample_s = 0.
        self.entry_wind_sample = None
        self.final_crosswind_mps = abs(east * self.final_north - north * self.final_east)
        spread = getattr(self.runtime.wind_field, "vertical_sigma", 0.)
        margin = self._downflow_height(spread * (self.turbulence_flare or {}).get("downflow_sigma", 0.))
        self.downflow_margin_m = max(self.downflow_margin_m, margin)

    def route_command(self, s):
        command = profile_command(self, s)
        if self.hover_tilt_trim and not s["grounded"]:
            self.trim_in_headwind(s)
        return command

    def trim_in_headwind(self, s):
        """Use some front thrust to hold station without pitching the wing down."""
        departing = self.test_phase in ("climb", "depart_hover")
        if not departing and self.test_phase not in ("pad_approach", "arrival_hover", "land"):
            return
        trim = self.hover_tilt_trim
        heading = radians(s["heading_deg"])
        wn, we, down = s["vdt"]["wind"]["ned_mps"]
        headwind = -(cos(heading) * wn + sin(heading) * we)
        wind = smooth_progress((headwind - trim["start_mps"]) / (trim["full_mps"] - trim["start_mps"]))
        speed = hypot(s["north_mps"], s["east_mps"])
        slow = smooth_progress(1. - speed / self.runtime.model.profile["hover_trim_groundspeed_mps"])
        # During approach release trim in level flow to keep the pad centred.
        tilt = self.landing_correction["max_tilt_deg"]
        if not departing:
            tilt *= smooth_progress(down / trim["full_downflow_mps"])
        controller = self.runtime.controller
        controller.wind_tilt_deg = max(controller.wind_tilt_deg, tilt * wind * slow)

    def profile_leg(self, s, speed):
        """Keep a gust-driven turn on the same wind estimate as the wing controller."""
        if (self.turn_course and self.test_phase == "route_cruise"
                and self.departure_correction.get("track_filtered_wind")):
            wind = self.runtime.controller.track_wind
            if wind is not None:
                return turn_leg(self.scenario["waypoints"], self.mission_index, s, self.cruise_mps(), (*wind, 0.))
        return _route_leg(self, s, speed)

    def hover_departure_heading(self, s):
        """Commit to an upwind hover if turning to the route would expose the wing broadside beyond run-up speed."""
        route_heading, _ = _course(self, s)
        wn, we = self.departure_wind(s)
        course = radians(route_heading)
        crosswind = abs(we * cos(course) - wn * sin(course))
        # A plant that the air from behind the beam turns away from the wind (the new VDT delivery's) departs nose into
        # the wind when the route would put the wind further off the nose than its profile allows.
        off_nose_limit = self.runtime.model.profile.get("hover_wind_off_nose_limit_deg")
        if (not self.wind_departure and off_nose_limit is not None
                and hypot(wn, we) >= self.runtime.model.profile["landing_alignment_wind_mps"]
                and abs(remainder(degrees(atan2(-we, -wn)) - route_heading, 360)) > off_nose_limit):
            crosswind = max(crosswind, self.runup_speed + 1e-6)
        if not self.wind_departure and crosswind > self.runup_speed:
            self.wind_departure = True
            self.stable_s = None
            self._event("upwind_departure", time_s=s["time_s"], crosswind_mps=crosswind, runup_mps=self.runup_speed)
        if self.wind_departure and hypot(wn, we) >= self.runtime.model.profile["landing_alignment_wind_mps"]:
            return degrees(atan2(-we, -wn))
        return route_heading

    def landing_in_gust(self, s, dn, de, heading_error):
        """Trim against a downdraft without pitching the wing further into it."""
        limits = self.landing_correction
        height = s["altitude_m"]
        wn, we, down = s["vdt"]["wind"]["ned_mps"]
        wind = hypot(wn, we)
        mean = hypot(*self.runtime.base_wind[:2])
        gust = clamp(2. * (wind / mean - 1.), 0., 1.)
        downflow = clamp(down / limits["full_downflow_mps"], 0., 1.)
        self.runtime.controller.wind_tilt_deg = limits["max_tilt_deg"] * gust * downflow
        distance = hypot(dn, de)
        gain = min(limits["position_gain_per_s"], limits["position_speed_mps"] / max(.1, distance))
        # Gradually move the aim point slightly upwind during the flare. Preserve
        # the original pad centre for the descent, touchdown and parking gates.
        floor = limits["min_recovery_height_m"]
        offset = limits["upwind_mps"] * clamp((2. * floor - height) / (floor + 1.), 0., 1.)
        offset *= clamp(wind / mean, 0., 1.) / max(.1, wind)
        north, east = dn * gain - offset * wn, de * gain - offset * we
        bearing = degrees(atan2(-we, -wn))
        error = abs(remainder(bearing - s["heading_deg"], 360.))
        yaw_limit = self.veering_approach["yaw_limit_deg_s"]
        yaw = clamp(limits["heading_gain_per_s"] * heading_error, -yaw_limit, yaw_limit)
        drift = hypot(s["north_mps"], s["east_mps"])
        clearance = height + self.veering_approach["flare_lookahead_s"] * min(0., s["climb_mps"])
        climb = -clamp(limits["flare_gain_per_s"] * clearance,
                       limits.get("min_sink_mps", .18), limits.get("max_sink_mps", 1.25))
        self.height_ref = 0.
        if distance >= 1. or gust > .1 or error > limits["alignment_deg"] or drift > limits["drift_mps"]:
            self.height_ref = max(floor, height)
            climb = clamp(.65 * (floor - height), 0., 1.)
        return north, east, climb, yaw

    def wing_approach_height(self, entry, distance_to_level):
        cruise = self.plan["cruise_altitude_m"]
        distance = max(0., distance_to_level)
        if entry > cruise:
            return max(cruise, entry - climb_slope(self.cruise_mps()) * distance)
        return min(cruise, entry + DESCENT_SLOPE * distance)

    def tilt_reference(self, start, end, fraction, now):
        # Lead the height loop by its measured response time while the nacelles move.
        # A paused or staged tilt holds the corresponding height.
        last, previous, rate, reference = self.tilt_sample or (now, 0., 0., 0.)
        dt = now - last
        progress = max(fraction, previous)
        if dt > 0.:
            rate += -expm1(-dt / 1.5) * ((progress - previous) / dt - rate)
        reference = max(reference, min(1., progress + 3. * rate))
        self.tilt_sample = now, progress, rate, reference
        return tilt_height(start, end, reference)

    def runup_command(self, s, heading, speed, height, *, diagonal=False):
        """Build ground speed along the first leg on the rotors. Return None when the selected tilt may start."""
        first = self.scenario["waypoints"][self.mission_index]
        dn, de = first["north_m"] - s["north_m"], first["east_m"] - s["east_m"]
        angle = atan2(de, dn)
        north, east = cos(angle), sin(angle)
        target = self.runup_speed
        yaw_rate = 2.
        if self.wind_departure:
            wn, we = self.departure_wind(s)
            along = s["north_mps"] * north + s["east_mps"] * east
            crosswind = abs(we * north - wn * east)
            target = hypot(target, crosswind)
            # The air heading for this ground track is V_ground - V_wind. Lead it towards the
            # cruise crab as forward speed builds and the wing gains directional authority.
            air_heading = degrees(atan2(along * east - we, along * north - wn))
            heading = air_heading + clamp(along / target, 0., 1.) * remainder(heading - air_heading, 360)
            aligned = abs(remainder(heading - s["heading_deg"], 360)) < 3.
            level = diagonal or (abs(s["altitude_m"] - height) < .55 and abs(s["climb_mps"]) < .3)
            ready = along >= .9 * target and aligned and level
            correction = self.departure_correction
            if self.runtime.wind_profile == "steady" and crosswind > self.runup_speed:
                correction = self.runtime.model.profile.get("strong_wind_departure")
            if correction and not diagonal and level:
                # Facing a strong wind, the wing can have enough airflow
                # before the ground track reaches the normal run-up speed.
                vn, ve, _ = s["vdt"]["wind"]["ned_mps"]
                n, e = s["north_mps"] - vn, s["east_mps"] - ve
                slip = remainder(degrees(atan2(e, n)) - s["heading_deg"], 360.)
                handover = self.runtime.controller.cfg("full_tilt_mps") * correction["runup_airspeed_share"]
                if hypot(n, e) >= handover and max(abs(slip), abs(s["roll_deg"])) < correction["alignment_deg"]:
                    return None
            # If a gust delays handover, leave distance to stop on the first leg.
            target = min(target, sqrt(2 * .7 * hypot(dn, de)))
            yaw_rate = 5.
        else:
            ready = self.transition.selected["forward"] != "auto" or speed >= .9 * target
        vn, ve = _slew_velocity(self, s, target * north, target * east, .7)
        if ready and (not diagonal or (speed >= .9 * self.runup_speed and s["altitude_m"] >= height - .8)):
            return None
        self.height_ref = self.ramped_height(height, s, 2.1) if diagonal else height
        return vn, ve, _to_height(height, s, 2.1 if diagonal else 1.2), _turn(s, heading, yaw_rate)

    def departure_wind(self, s):
        """Low-pass the observed horizontal wind on simulation time, so the nose does not chase each gust."""
        now = s["time_s"]
        previous, wn, we = self.wind_sample
        north, east, _ = s["vdt"]["wind"]["ned_mps"]
        weight = -expm1(-max(0., now - previous) / self.departure_correction.get("wind_filter_s", 3.))
        wn += weight * (north - wn)
        we += weight * (east - we)
        self.wind_sample = (now, wn, we)
        return wn, we

    def track_position(self, s):
        """How far along the flown track the aircraft is (searched near where it last was)."""
        self.along_m = self.heights.project(s["north_m"], s["east_m"], self.along_m)
        return self.along_m

    def local_floor(self, s):
        """The height to keep over what is under the aircraft and where it will be in a few seconds, wherever that
        is: the course's own heights assume it is on its track, and a wide bend or a crosswind takes it off."""
        if s["time_s"] < self.local_floor_cache[0]:
            return self.local_floor_cache[1]
        # Returning the nacelles upright does not stop the aircraft. Retain
        # the wing corridor until it is back below the rotor run-up speed.
        slow = self.test_phase in ("rotor_descent", "pad_approach", "arrival_hover", "land") or (
            self.test_phase == "recover" and hypot(s["north_mps"], s["east_mps"]) <= self.runup_speed)
        side = HOVER_SIDE_M if slow else WING_SIDE_M
        n, e = s["north_m"], s["east_m"]
        floor = hover_floor(self.field, n, e, n + HEIGHT_LOOKAHEAD_S * s["north_mps"],
                            e + HEIGHT_LOOKAHEAD_S * s["east_mps"], side=side,
                            clearance=PLANNED_CLEARANCE_M, step=.5 * side)
        self.local_floor_cache = (s["time_s"] + .2, floor)
        return floor

    def pad_floor(self, s, distance):
        """The height to keep on the rotors from here to the pad, over the buildings between (the decks excepted)."""
        key = (round(s["north_m"] / 2), round(s["east_m"] / 2))
        if self.pad_floor_cache is None or self.pad_floor_cache[0] != key:
            pad = self.scenario["waypoints"][-1]
            self.pad_floor_cache = (key, hover_floor(self.field, s["north_m"], s["east_m"], pad["north_m"], pad["east_m"],
                                                     clearance=PLANNED_CLEARANCE_M))
        floor = self.pad_floor_cache[1]
        return floor + self.downflow_margin_m if floor else floor

    def _stopping(self, mode):
        if mode not in self.stop_tables:
            self.stop_tables[mode] = stopping_table(self.runtime.identifier, mode, engine=self.runtime.powertrain)
        return self.stop_tables[mode]

    def path_offset(self, remaining):
        """Apply the controller's excursion limit even when the route supplies its own vertical reference."""
        tuning = self.transition.tuning
        return min(tuning["path_height_m"], max(0., remaining) * tuning["path_slope"])

    def final_airspeed(self, mode):
        """Reserve the measured stop on the straight after the last turn, while still on the wing."""
        usable = self.leg_lengths[-1] - self.rotor_approach_distance
        tailwind = self.tailwind()
        high = self.nominal_approach_mps
        if self.braking_distance(max(0., high + tailwind), mode) <= usable:
            return high
        low = min(high, max(self.runtime.controller.cfg("transition_start_mps"),
                            .8 * self.runtime.controller.cfg("full_tilt_mps")))
        for _ in range(18):
            airspeed = (low + high) / 2
            if self.braking_distance(max(0., airspeed + tailwind), mode) <= usable:
                low = airspeed
            else:
                high = airspeed
        return low

    def approach_in_gust(self):
        """Keep wing control through the last bend. Leave the rest of the gust reserve in metres."""
        target = self.nominal_approach_mps if self.brake_from_m is not None else self.approach_speed_mps
        # Wind can veer across the track. Subtracting the entire vector change
        # from airspeed drove a 22 m/s cruise down to 5 m/s before the turn.
        low = min(target, self.runtime.controller.cfg("full_tilt_mps"))
        return max(low, target - self.approach_gust_mps)

    def tailwind(self):
        """The mean wind along the last leg, positive behind the aircraft."""
        points = self.scenario["waypoints"]
        before = points[-2] if len(points) > 1 else {"north_m": 0., "east_m": 0.}
        dn, de = points[-1]["north_m"] - before["north_m"], points[-1]["east_m"] - before["east_m"]
        length = hypot(dn, de) or 1.
        wn, we, _ = self.runtime.base_wind
        return (wn * dn + we * de) / length

    def capturing_final(self, s, speed, to_exit, mode):
        """Anticipate the final tangent only inside the roll-out and braking envelopes."""
        points = self.scenario["waypoints"]
        if (self.mission_index != len(points) - 2 or not points[-2].get("arc")
                or self.brake_from_m is not None or speed <= 0. or to_exit > speed * ENTRY_S
                or self.tailwind() <= 0.):
            return False
        # At higher ground speed waiting for the exact exit section can use up
        # the whole entry margin. A beam crossing must not count as alignment.
        dn, de = pad_error(self, s)
        along = s["north_mps"] * self.final_north + s["east_mps"] * self.final_east
        return (along >= FINAL_ALIGNMENT * speed
                and abs(dn * self.final_east - de * self.final_north) < WING_SIDE_M
                and hypot(dn, de) <= self.braking_distance(speed, mode) + self.rotor_approach_distance)

    def braking_distance(self, speed, mode):
        """How far before the pad the reconversion begins, from the measured stopping distance of the method."""
        if self.brake_from_m is not None:
            return self.brake_from_m
        # Each table was flown with the package's hinge rate. Reserve the extra
        # sweep time at entry speed when a plan or controller slows that rate.
        # A faster hinge alone does not guarantee more aerodynamic deceleration.
        controller = self.runtime.controller
        sweep_delay = max(0., 90. / controller.gains["tilt_rate_deg_s"]
                          - 90. / controller.defaults["tilt_rate_deg_s"])
        if mode == "short_stop":
            sweep_delay /= self.transition.tuning["short_stop_tilt_factor"]
        table = self._stopping(mode)
        if table is None:
            tuning = self.transition.tuning
            deceleration = min(tuning.get("route_max_deceleration_mps2", 2.),
                               self.braking_mps2() * tuning.get("route_braking_scale", 1.))
            distance = max(75., speed * speed / (2.0 * deceleration) + 2.0 * speed)
            if mode == "staged":
                # Time in the intermediate hold still uses up approach distance.
                distance += speed * tuning["staged_fraction"] * tuning["staged_dwell_s"]
            return distance + speed * sweep_delay
        tailwind = self.tailwind()
        distance = (ground_stop(table, speed, tailwind) + ENTRY_S * speed) / STOP_SHARE + STOP_SHORT_M
        if mode == "path" and not self.arrival_levels:
            # Only the scheduled height loss is available as extra kinetic energy.
            equivalent = sqrt(speed * speed + 2 * 9.80665 * self.path_offset(distance))
            distance = (ground_stop(table, equivalent, tailwind) + ENTRY_S * speed) / STOP_SHARE + STOP_SHORT_M
        # The stop table was measured in steady air. Leave room for an observed gust to persist
        # through the levelling interval, then close the remaining distance on the rotors.
        # Above the lateral speed available on the rotors allow for the drift
        # during entry, discounting wind already covered by the gust reserve.
        drift = max(0., self.final_crosswind_mps - self.runup_speed - self.approach_gust_mps)
        if drift > 0.:
            # When the crosswind alone exceeds the late guidance threshold,
            # a small closing speed can conceal a wing still carrying lift.
            # Blend from the rotor run-up limit to the projected wing stop.
            handover = LATE_GUIDANCE_SHARE * controller.cfg("full_tilt_mps")
            wing = smooth_progress(drift / max(.1, handover - self.runup_speed))
            distance += wing * crosswind_reserve(table, speed, tailwind, self.final_crosswind_mps) / STOP_SHARE
        return (distance + speed * sweep_delay + LEVEL_BEFORE_BRAKING_S * self.approach_gust_mps
                + ENTRY_S * drift)

    def braking_velocity(self, s, dn, de, mode):
        """The velocity asked for while braking. Fast, the method's own braking (the zero-velocity command it was
        measured with): a held speed there let a method that keeps its nacelles forward speed up past the pad.
        Late in the stop, on the rotors, toward the pad at no more than the speed from which the
        measured stop ends at it, a reference that only falls: it finishes a short stop and trims a long one."""
        transition = self.transition
        table = self._stopping(mode)
        holding = transition.mode == "staged" and getattr(transition, "intermediate", False)
        distance = hypot(dn, de)
        if self.brake_from_m is not None or table is None or holding or distance <= STOP_SHORT_M:
            return 0., 0.
        toward = (s["north_mps"] * dn + s["east_mps"] * de) / distance
        if self.brake_ref is None:
            full = self.runtime.controller.cfg("full_tilt_mps")
            # A crosswind can hide wing-borne airspeed behind a small ground
            # closure. Wait for sustained deceleration or nearly upright rotors.
            wing_borne = s["front_tilt_deg"] < 60. and s["airspeed_mps"] > full + self.approach_gust_mps
            if wing_borne or toward > LATE_GUIDANCE_SHARE * full:
                return 0., 0.
            self.brake_ref = max(0., toward)
        # A gentler stop than the measured one: following it exactly lags it by the speed error the brake needs. On
        # the rotors the controller holds ground speed, so the wind is no help or hindrance here.
        budget = distance - STOP_SHORT_M
        if mode == "short_stop":
            # The rapid sweep is already over. Do not credit its extra
            # deceleration to the low-speed, upright-rotor part of the stop.
            budget /= max(1., transition.tuning["short_stop_tilt_factor"])
        if mode == "path" and not self.arrival_levels:
            # A descending terminal segment spends part of the response time arresting
            # sink. Look ahead by the closing distance over that time, never past the stop.
            descent = clamp(-s["climb_mps"] / transition.tuning["vertical_rate_mps"], 0., 1.)
            budget -= min(.5 * budget, ENTRY_S * max(0., toward) * descent)
        allowed = min(ground_speed_for(table, LATE_STOP_SHARE * budget, 0.),
                      LATE_CAPTURE_GAIN * distance)
        self.brake_ref = min(self.brake_ref, allowed)
        if self.brake_ref < .3:
            return 0., 0.
        return dn / distance * self.brake_ref, de / distance * self.brake_ref

    def planned_track(self):
        """The ground track drawn at the heights the flight means to keep: up to the transition height, the
        climb on the wing to cruise, the descent to the arrival height before the braking point, and over every
        building by its clearance."""
        plan, heights = self.plan, self.heights
        cruise = self.cruise_mps()
        length = heights.length
        # Where the wing takes over: the measured conversion times at a normal pace (PACES), the speed half built.
        converted = 0.5 * cruise * CONVERSION_S.get(self.runtime.identifier, 30.) / PACES[plan["pace"]]["acceleration"]
        brake_run = self.braking_distance(self.approach_speed_mps, plan["return_method"])
        braking = brake_run + self.rotor_approach_distance
        departure, returning = self.departure_levels, self.arrival_levels
        cruise_height = plan["cruise_altitude_m"]
        level = max(returning.wing_entry if returning else plan["arrival_altitude_m"],
                    heights.remaining_at(max(0., length - braking)))
        level_from = self.approach_level_from_m
        track, s = [[0., 0., .25], [0., 0., self.start_height]], 0.
        rotor_run = (max(0., departure.rotor_end - self.start_height) * self.runup_speed / 2.1
                     if self.departure_procedure == "T4" else 0.)
        stations = sorted({*heights.cumulative, *range(100, int(length), 100),
                           rotor_run, rotor_run + converted, length - braking, length - self.rotor_approach_distance})
        for s in stations:
            if s <= 0 or s >= length:
                continue
            remaining = length - s
            if departure and s < rotor_run:
                outbound = self.start_height + (departure.rotor_end - self.start_height) * s / rotor_run
            elif departure and s <= rotor_run + converted:
                outbound = tilt_height(departure.rotor_end, departure.wing_entry, (s - rotor_run) / converted)
            else:
                entry = departure.wing_entry if departure else self.start_height
                run = max(0., s - rotor_run - converted)
                outbound = (max(cruise_height, entry - DESCENT_SLOPE * run) if departure and entry > cruise_height
                            else min(cruise_height, entry + (climb_slope(cruise) if departure else .1) * run))
            inbound = self.wing_approach_height(level, remaining - level_from)
            if not returning and plan["return_method"] == "path":
                inbound = min(cruise_height, inbound + self.path_offset(remaining))
            target = min(inbound, outbound)
            if outbound > cruise_height and inbound == cruise_height:
                target = outbound
            if returning and inbound > cruise_height and s > rotor_run + converted:
                target = inbound
            floor = heights.safe_at(s)
            if remaining <= braking:
                target = level
                if not returning and plan["return_method"] == "path":
                    target = min(cruise_height, level + self.path_offset(remaining))
                if returning and returning.rotor_end != returning.wing_entry:
                    target = tilt_height(level, returning.rotor_end, (braking - remaining) / brake_run)
                if remaining < self.rotor_approach_distance:
                    target = returning.hover + remaining * ROTOR_DESCENT_SLOPE
                floor = max(floor, heights.remaining_at(s))
            elif inbound < cruise_height and s > rotor_run + converted:
                floor = max(floor, heights.highest_between(s, length - braking))
            z = max(target, floor)
            n, e = heights.at(s)
            track.append([round(n, 1), round(e, 1), round(z, 1)])
        pad = self.scenario["waypoints"][-1]
        pad_height = returning.hover if returning else max(float(plan["arrival_altitude_m"]), track[-1][2])
        track.append([pad["north_m"], pad["east_m"], pad_height])
        if returning and plan["arrival_altitude_m"] < pad_height:
            track.append([pad["north_m"], pad["east_m"], float(plan["arrival_altitude_m"])])
        track.append([pad["north_m"], pad["east_m"], .25])
        return track

    def obstacle_summary(self):
        """What the display and the result say of the buildings: how many, the tallest under the track, and what
        the plan was raised to."""
        source = self.field.source
        return dict(buildings=len(self.field), missing=bool(source.get("missing")), covered=bool(source.get("covered")),
                    fetched=source.get("fetched"),
                    clearance_m=CLEARANCE_M, tallest=self.heights.summary(),
                    transition_height_m=self.start_height,
                    raised=self.start_height > self.nominal_hover)

    def _check_buildings(self, state, previous):
        """A building entered ends the flight as a collision (the base class checks the site's own roofs)."""
        radius = self.profile.get("collision_radius_m", self.profile["rotor_span_m"] / 2)
        for sample in (state, previous):
            for building in self.field.near(sample["north_m"], sample["east_m"], radius):
                if sample["altitude_m"] < building.top:
                    self.phase = "collision"
                    self.obstacle = building.name or f"건물 {building.top:.0f} m"
                    self.clear_input()
                    self._event("collision", obstacle=self.obstacle, height_m=building.top, time_s=state["time_s"])
                    return

    def ramped_height(self, target, s, rate_mps):
        """The height asked for on the way to a target, moving at the allowed rate from where the aircraft was."""
        now = s["time_s"]
        last, value = self.height_ramp or (now, s["altitude_m"])
        step = rate_mps * max(0., min(.2, now - last))
        value += clamp(target - value, -step, step)
        self.height_ramp = (now, value)
        return value

    def stage_timeout_s(self):
        if self.test_phase == "route_cruise":
            return self.cruise_timeout_s
        if self.test_phase in ("rotor_climb", "rotor_descent", "pad_approach") and (self.departure_levels or self.arrival_levels):
            return 180. + self.plan["cruise_altitude_m"] / 1.3
        if self.test_phase in ("climb", "pad_approach"):
            return max(180., self.climb_timeout_s)
        return 180.

    def instruments(self):
        # The display draws the course this flight flies; it is not one of the catalogue's.
        return dict(super().instruments(), scenario=self.scenario, plan=self.plan, obstacles=self.scenario["obstacles"])

    def step(self, elapsed_s):
        s = super().step(elapsed_s)
        stage = s["mission"]["test_phase"]
        if stage in ("idle", "depart_wait", "complete", "failed") or s["grounded"]:
            return s
        if stage == "route_cruise" and not self.approaching:
            # An upwind departure already reserves the full observed gust.
            # On other tracks the headwind can still drop before conversion.
            # Keep the largest sustained increase in speed along the final leg.
            if not self.wind_departure and self.turbulence_flare:
                tau = self.turbulence_flare.get("entry_wind_filter_s")
                if tau and not self.paused:
                    now = s["time_s"]
                    last, previous = self.entry_wind_sample or (now - elapsed_s, 0.)
                    along = sustained_tailwind(previous, s["vdt"]["wind"]["ned_mps"], self.runtime.base_wind,
                                               self.final_north, self.final_east, now - last, tau)
                    self.entry_wind_sample = now, along
                    self.approach_gust_mps = max(self.approach_gust_mps, along)
            down = s["vdt"]["wind"]["ned_mps"][2]
            self.downflow_margin_m = max(self.downflow_margin_m, self._downflow_height(down))
        # The figures of the route's safety: the least height over a building close under the aircraft, and how
        # far the arrival ran past the pad along the last leg.
        if s["time_s"] >= self.next_wind_sample_s:
            self.next_wind_sample_s = s["time_s"] + .2
            if self.wind_departure and stage == "route_cruise" and not self.approaching:
                # Keep room for the gusts actually encountered before committing to the final bend.
                wn, we, _ = s["vdt"]["wind"]["ned_mps"]
                mean_n, mean_e, _ = self.runtime.base_wind
                self.approach_gust_mps = max(self.approach_gust_mps, hypot(wn - mean_n, we - mean_e))
        # Read the clearance at every guidance sample, even when the browser
        # only receives the last pose in an accelerated group of steps.
        building = self.field.highest(s["north_m"], s["east_m"], CLEARANCE_SIDE_M)
        if building is not None:
            gap = s["altitude_m"] - building.top
            if gap < self.metrics.get("building_clearance_m", float("inf")):
                self.metrics["building_clearance_m"] = gap
        if stage in ("recover", "rotor_descent", "pad_approach", "arrival_hover", "land"):
            points = self.scenario["waypoints"]
            pad, before = points[-1], points[-2] if len(points) > 1 else {"north_m": 0., "east_m": 0.}
            dn, de = pad["north_m"] - before["north_m"], pad["east_m"] - before["east_m"]
            length = hypot(dn, de) or 1.
            past = ((s["north_m"] - pad["north_m"]) * dn + (s["east_m"] - pad["east_m"]) * de) / length
            self.metrics["pad_overshoot_m"] = max(self.metrics.get("pad_overshoot_m", 0.), past)
        s["mission"]["metrics"] = dict(self.metrics)
        return s

    def _downflow_height(self, down_mps):
        """Extra height to level off in a downdraft beyond the recovery envelope."""
        allowance = self.runtime.model.profile.get("downflow_allowance_mps")
        return 0. if allowance is None else max(0., down_mps - allowance) * LEVEL_BEFORE_BRAKING_S

    def action(self, action, value=None):
        super().action(action, value)
        if not self.armed_test:
            self.transition.forward_rate_limit_deg_s = None
        if action == "takeoff":
            self.tilt_sample = None
            self.transition.forward_rate_limit_deg_s = None
            self.next_wind_sample_s = 0.
            self.approaching = False
            self.approach_gust_mps = 0.
            self.entry_wind_sample = None
            # A peak first encountered during braking is too late to climb for.
            # Use the field's design spread, then increase only on measured flow.
            spread = getattr(self.runtime.wind_field, "vertical_sigma", 0.)
            self.downflow_margin_m = self._downflow_height(spread * (self.turbulence_flare or {}).get("downflow_sigma", 0.))
            self.wind_departure = False
            self.wind_sample = (self.phase_start, *self.runtime.base_wind[:2])
            self.runtime.controller.route_speed_limit_mps = None
            if self.route_energy:
                self._check_departure_energy()

    def _check_departure_energy(self):
        """Screen the requested route after computing every preflight reserve."""
        capacity = self.runtime.model.capacity_ah
        # KP-2C measured level-flight pack currents at the range and normal
        # settings. Do not extrapolate a saving at speeds below the range trim.
        low, high = self.route_energy["current_at_20_mps_a"], self.route_energy["current_at_22_mps_a"]
        amps = low + max(0., (self.cruise_mps() - 20.) / 2.) * (high - low)
        required = (self.route_time_s * amps / 3600.
                    + capacity * self.route_energy["terminal_reserve_share"])
        available = capacity * self.runtime.battery.soc
        self.metrics.update(required_ah=required, available_ah=available)
        if required <= available:
            return
        self.armed_test = False
        self.phase = "ready"
        self.failed_stage = self.test_phase
        self.failure_reason = "insufficient_range"
        self._event("test_result", outcome="failed", reason=self.failure_reason,
                    stage=self.failed_stage, time_s=self.phase_start, metrics=self.metrics)
        self._stage("failed", self.phase_start)

    def snapshot(self, state=None):
        sample = super().snapshot(state)
        sample["mission"]["height_ref_m"] = self.height_ref
        if self.wind_departure and self.test_phase in ("climb", "depart_hover", "conversion"):
            sample["mission"]["departure_guidance"] = "join_route" if self.test_phase == "conversion" else "into_wind"
        return sample
