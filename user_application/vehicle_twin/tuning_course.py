"""The flight a controller tuning is judged by: the same steps for every candidate, measured the same way.

One flight goes through the parts chosen for the tuning (hover, conversion, wing-borne cruise, the
return to the hover) and asks the controller for steps it must follow: a climb rate, a speed, a turn.
What is measured is how far the aircraft was from what was asked, and how much it shook on the way.
The commands are the controller's own inputs (ground velocity or cruise speed offset, climb rate,
yaw rate), given to the runtime directly, with no mission and no pilot shaping between.
"""

from math import cos, degrees, hypot, radians, sin, sqrt

STEP_S = 0.04
SEGMENTS = {
    "hover": dict(name="호버", name_en="Hover", tip="수직속도, 전진속도, 요 계단응답과 정지비행 유지"),
    "transition": dict(name="천이", name_en="Conversion", tip="호버에서 순항까지 천이 중 고도와 자세"),
    "cruise": dict(name="고정익 순항", name_en="Wing-borne cruise", tip="순항 고도와 속도 유지, 상승 계단응답, 선회"),
    "reconversion": dict(name="복귀 천이", name_en="Reconversion", tip="순항에서 호버로 돌아오는 동안 고도와 자세"),
}
# What a figure is worth at least when it is compared with the untuned controller's (its unit's noise floor).
FLOORS = dict(rms_m=0.05, max_m=0.15, rate_dps=0.3, iae=0.2, time_s=2.0, deg=0.1, mps=0.1)


class CourseFailure(Exception):
    pass


def _rms(values):
    return sqrt(sum(v * v for v in values) / len(values)) if values else 0.0


class Course:
    def __init__(self, flight):
        self.runtime = flight.runtime
        self.state = self.runtime.observe()
        self.airborne = False
        self.cruise_mps = self.runtime.controller.cfg("cruise_mps")

    def fly(self, seconds, command=(0.0, 0.0, 0.0, 0.0), until=None):
        """Fly for a time, or until `until(state, elapsed)` says so. Answers the states flown."""
        states, elapsed = [], 0.0
        while elapsed < seconds:
            given = command(self.state, elapsed) if callable(command) else command
            try:
                self.state = s = self.runtime.step(*given, STEP_S)
            except RuntimeError as error:
                raise CourseFailure("diverged") from error
            elapsed += STEP_S
            states.append(s)
            self.airborne |= s["altitude_m"] > 2.0
            if self.airborne and s["grounded"]:
                raise CourseFailure("ground")
            if abs(s["roll_deg"]) > 75 or abs(s["pitch_deg"]) > 60:
                raise CourseFailure("attitude")
            if until is not None and until(s, elapsed):
                break
        return states


def fly_course(flight, segments, preset=None):
    """Fly the chosen parts with a candidate tuning. Answers {metrics, failed, sim_s}; a failed flight keeps what it measured."""
    course = Course(flight)
    controller = flight.runtime.controller
    if preset:
        controller.apply_tuning("candidate", preset)
        course.cruise_mps = controller.cfg("cruise_mps")
    metrics, failed = {}, None
    wanted = [key for key in SEGMENTS if key in segments]
    try:
        _climb(course, 20.0)
        if "hover" in wanted:
            _hover(course, metrics)
        if any(key in wanted for key in ("transition", "cruise", "reconversion")):
            _transition(course, metrics if "transition" in wanted else {})
            if "cruise" in wanted:
                _cruise(course, metrics)
            if "reconversion" in wanted:
                _reconversion(course, metrics)
    except CourseFailure as failure:
        failed = str(failure)
    return dict(metrics=metrics, failed=failed, sim_s=round(course.state["time_s"], 1))


def _climb(course, height):
    course.fly(40.0, lambda s, t: (0.0, 0.0, max(-1.5, min(2.0, 0.8 * (height - s["altitude_m"]))), 0.0),
               until=lambda s, t: abs(s["altitude_m"] - height) < 0.4 and abs(s["climb_mps"]) < 0.3)
    if abs(course.state["altitude_m"] - height) > 3.0:
        raise CourseFailure("climb")
    course.fly(3.0)


def _hover(course, metrics):
    # Climb-rate step up and back.
    up = course.fly(4.0, (0.0, 0.0, 1.5, 0.0))
    back = course.fly(4.0)
    metrics["hover_climb_iae"] = (sum(abs(s["climb_mps"] - 1.5) for s in up) + sum(abs(s["climb_mps"]) for s in back)) * STEP_S
    metrics["hover_climb_overshoot_mps"] = max(0.0, max(s["climb_mps"] for s in up) - 1.5) + max(0.0, -min(s["climb_mps"] for s in back))
    # Forward speed step along the nose and back to rest.
    heading = radians(course.state["heading_deg"])
    direction = (cos(heading), sin(heading))
    height = course.state["altitude_m"]
    along = lambda s: s["north_mps"] * direction[0] + s["east_mps"] * direction[1]
    go = course.fly(6.0, (4.0 * direction[0], 4.0 * direction[1], 0.0, 0.0))
    stop = course.fly(6.0)
    metrics["hover_speed_iae"] = (sum(abs(along(s) - 4.0) for s in go) + sum(abs(along(s)) for s in stop)) * STEP_S
    metrics["hover_step_height_rms_m"] = _rms([s["altitude_m"] - height for s in go + stop])
    metrics["hover_step_pitch_rate_dps"] = _rms([s["vdt"]["rates_deg_s"][1] for s in go + stop])
    # Yaw-rate step.
    turn = course.fly(3.0, (0.0, 0.0, 0.0, 15.0))
    rest = course.fly(4.0)
    metrics["hover_yaw_iae"] = (sum(abs(s["vdt"]["rates_deg_s"][2] - 15.0) for s in turn) + sum(abs(s["vdt"]["rates_deg_s"][2]) for s in rest)) * STEP_S
    # Hold still, in whatever wind there is.
    north, east, height = course.state["north_m"], course.state["east_m"], course.state["altitude_m"]
    hold = course.fly(6.0)
    metrics["hover_position_rms_m"] = _rms([hypot(s["north_m"] - north, s["east_m"] - east) for s in hold])
    metrics["hover_height_rms_m"] = _rms([s["altitude_m"] - height for s in hold])
    metrics["hover_rate_dps"] = _rms([hypot(*s["vdt"]["rates_deg_s"][:2]) for s in hold])


def _transition(course, metrics):
    height = course.state["altitude_m"]
    course.runtime.set_cruise(True)
    flown = course.fly(110.0, until=lambda s, t: s["flight_regime"] == "cruise" and s["airspeed_mps"] >= 0.95 * course.cruise_mps)
    if flown[-1]["flight_regime"] != "cruise":
        raise CourseFailure("conversion")
    metrics["transition_height_rms_m"] = _rms([s["altitude_m"] - height for s in flown])
    metrics["transition_height_max_m"] = max(abs(s["altitude_m"] - height) for s in flown)
    metrics["transition_pitch_rate_dps"] = _rms([s["vdt"]["rates_deg_s"][1] for s in flown])
    metrics["transition_time_s"] = len(flown) * STEP_S


def _cruise(course, metrics):
    course.fly(4.0)
    height = course.state["altitude_m"]
    hold = course.fly(6.0)
    metrics["cruise_height_rms_m"] = _rms([s["altitude_m"] - height for s in hold])
    metrics["cruise_speed_rms_mps"] = _rms([s["airspeed_mps"] - course.cruise_mps for s in hold])
    rate = 0.05 * course.cruise_mps
    up = course.fly(6.0, (0.0, 0.0, rate, 0.0))
    level = course.fly(8.0)
    metrics["cruise_climb_iae"] = (sum(abs(s["climb_mps"] - rate) for s in up) + sum(abs(s["climb_mps"]) for s in level)) * STEP_S / rate
    height = course.state["altitude_m"]
    turn_rate = degrees(1.5 / course.cruise_mps)
    turn = course.fly(10.0, (0.0, 0.0, 0.0, turn_rate))
    out = course.fly(8.0)
    flown = turn + out
    metrics["cruise_turn_height_rms_m"] = _rms([s["altitude_m"] - height for s in flown])
    metrics["cruise_sideslip_deg"] = _rms([s["vdt"]["aero"]["beta_deg"] for s in flown])
    metrics["cruise_roll_rate_dps"] = _rms([s["vdt"]["rates_deg_s"][0] for s in flown])


def _reconversion(course, metrics):
    height = course.state["altitude_m"]
    course.runtime.set_cruise(False)
    settled = {"since": None}

    def done(s, elapsed):
        still = s["front_tilt_deg"] > 89 and hypot(s["north_mps"], s["east_mps"]) < 0.6 and abs(s["climb_mps"]) < 0.35
        settled["since"] = (settled["since"] if settled["since"] is not None else elapsed) if still else None
        return still and elapsed - settled["since"] >= 2.0

    flown = course.fly(150.0, until=done)
    if flown[-1]["front_tilt_deg"] <= 89:
        raise CourseFailure("reconversion")
    metrics["reconversion_height_rms_m"] = _rms([s["altitude_m"] - height for s in flown])
    metrics["reconversion_height_max_m"] = max(abs(s["altitude_m"] - height) for s in flown)
    metrics["reconversion_pitch_rate_dps"] = _rms([s["vdt"]["rates_deg_s"][1] for s in flown])
    metrics["reconversion_time_s"] = len(flown) * STEP_S


def floor_of(key):
    """The least a figure counts as when a candidate's is divided by the untuned controller's."""
    for suffix, value in (("rms_m", FLOORS["rms_m"]), ("max_m", FLOORS["max_m"]), ("_dps", FLOORS["rate_dps"]),
                          ("_iae", FLOORS["iae"]), ("_time_s", FLOORS["time_s"]), ("_deg", FLOORS["deg"]), ("_mps", FLOORS["mps"])):
        if key.endswith(suffix):
            return value
    return 0.1


def course_cost(metrics, baseline):
    """How a candidate did against the untuned controller, 1 being the same. Times count for less than errors."""
    total = weight = worst = 0.0
    for key, reference in baseline.items():
        if key not in metrics:
            return 50.0
        floor = floor_of(key)
        ratio = max(metrics[key], floor) / max(reference, floor)
        share = 0.3 if key.endswith("_time_s") else 1.0
        total += share * ratio
        weight += share
        worst = max(worst, ratio)
    if not weight:
        return 50.0
    # No part may pay for another: a figure half as bad again as the untuned one's costs extra.
    return total / weight + 2.0 * max(0.0, worst - 1.5)
