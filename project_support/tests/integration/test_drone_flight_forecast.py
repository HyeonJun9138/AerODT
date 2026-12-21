"""The flight's forecast (user_application/drone_mission/flight_forecast.py): where the command in hand takes the
native airframe over the next seconds, flown by its fitted response model in the wind, and what the campus flight
says of it to the page (campus_observation.py).

The native airframe is flown beside the forecast here, so these need the DroneSim native library.
"""
import json
import math
from pathlib import Path

import pytest

from communication.python.drone_runtime import DroneRuntime, load_profiles
from user_application.drone_mission.campus_observation import CampusObservationFlight, campus_courses, launch_site
from user_application.drone_mission.catalog import read_catalog, select_flight
from user_application.drone_mission.flight_forecast import RESPONSES, FlightForecast, FlightResponse, PilotLayer

ROOT = Path(__file__).resolve().parents[3]
FIELDS = ROOT / "data/simulation/drone"
ASSETS = ROOT / "digital_twin/model_library/visual_assets/aircraft/civilian"
DT = .04


def body_request(state, axes):
    """A command along the body's own axes (forward, right, climb in m/s, yaw in deg/s) as the airframe is given it."""
    forward, right, climb, yaw = axes
    heading = math.radians(state["heading_deg"])
    return (forward * math.cos(heading) - right * math.sin(heading), forward * math.sin(heading) + right * math.cos(heading), climb, yaw)


def at(script, time):
    for seconds, axes in script:
        if time < seconds:
            return axes
        time -= seconds
    return script[-1][1]


def fly(wind, script, response, height=7.):
    """The native flight of a script from the ground, with the pilot layer followed beside it: every step's state
    and layer, and the step the script begins at."""
    runtime = DroneRuntime("camera", heading_deg=0., wind_ned_mps=wind)
    states, pilots = [], []
    try:
        state = runtime.observe()
        pilot = PilotLayer(response, math.radians(state["heading_deg"]))
        states.append(state)
        pilots.append(pilot.copy())

        def step(request):
            nonlocal state
            before, state = state, runtime.step(*request, DT)
            pilot.follow(request, before, state)
            states.append(state)
            pilots.append(pilot.copy())

        while state["altitude_m"] < height - .05:
            step((0., 0., min(2., (height - state["altitude_m"]) * 1.2 + .1), 0.))
        for _ in range(125):
            step((0., 0., 0., 0.))
        first = len(states) - 1
        for index in range(round(sum(seconds for seconds, _ in script) / DT)):
            step(body_request(state, at(script, index * DT)))
    finally:
        runtime.close()
    return states, pilots, first


def forecast_errors(states, pilots, first, script, forecast, horizon=5., every=1.):
    """Distances between the forecast started at each `every` seconds of the script and the native flight `horizon`
    seconds on, the forecast flown under the script's own commands."""
    origin, rows = states[first]["time_s"], []
    for index in range(first + round(1 / DT), len(states) - 1 - round(horizon / DT), round(every / DT)):
        began = states[index]["time_s"] - origin
        model = forecast.start(states[index], states[index - 1], pilots[index])
        request = body_request(states[index], at(script, began))
        for _ in range(round(horizon / DT)):
            forecast.advance(model, request, DT)
            request = body_request(forecast.observed(model), at(script, began + model["time_s"]))
        truth = states[index + round(horizon / DT)]
        rows.append(math.dist((model["north_m"], model["east_m"], model["altitude_m"]),
                              (truth["north_m"], truth["east_m"], truth["altitude_m"])))
    return rows


def open_course(key, wind, level="low"):
    site, courses = campus_courses(FIELDS)
    course = courses[key].at_observation_level(level)
    local = launch_site(site, course)
    cfg = read_catalog(FIELDS / "konkuk_campus.json", load_profiles(), ASSETS)
    model, scenario, mode = select_flight(cfg, {"model": "camera", "scenario": "free", "mode": "normal"})
    origin = local["origin"]
    native = DroneRuntime("camera", heading_deg=course.heading_deg, wind_ned_mps=wind,
                          home=(origin["latitude"], origin["longitude"], origin["orthometric_height_m"]))
    return CampusObservationFlight(native, local, model, scenario, mode=mode, course=course, wind_ned_mps=wind)


def test_the_camera_quad_has_a_fitted_response_with_its_own_pilot_limits():
    response = FlightResponse.of("camera")
    package = json.loads((ROOT / "digital_twin/model_library/packages/vehicles/air/multirotor/aerodt_quadrotor/civil_profiles.json")
                         .read_text(encoding="utf8"))["models"]["camera"]
    limits = package["pilot-response"]
    assert (response.acceleration_mps2, response.brake_mps2, response.vertical_mps2, response.yaw_acceleration_deg_s2,
            response.max_tilt_deg) == (limits["acceleration_mps2"], limits["brake_mps2"], limits["vertical_mps2"],
                                       limits["yaw_acceleration_deg_s2"], package["max_tilt_deg"]), \
        "the pilot layer's limits changed: fit the response again (tools/forecast_fit.py --write)"
    assert .3 < response.velocity_s < 1.5 and .05 < response.attitude_s < .4 and 0 < response.drag_per_m < .02
    assert FlightResponse.of("no such airframe") is None
    assert json.loads(RESPONSES.read_text(encoding="utf8"))["models"]["camera"]["error_m"]["held_out"]["5"]["mean"] < 1


def test_a_forecast_lands_near_the_native_flight_five_seconds_on_also_in_a_wind():
    response = FlightResponse.of("camera")
    # Manoeuvres the fit did not see: a figure of eight, a climb while turning, a stop and a sidestep.
    scripts = [
        [(4, (5, 0, 0, 55)), (4, (5, 0, 0, -55)), (3, (0, 0, 0, 0))],
        [(3, (4, 0, 2, 30)), (3, (6, -2, -1, 0)), (2, (0, 0, 0, 0)), (3, (0, 5, 0, 0))],
    ]
    for wind in ((0., 0., 0.), (4., -7., 0.)):
        forecast, still = FlightForecast(response, wind), []
        for script in scripts:
            states, pilots, first = fly(wind, script, response)
            errors = forecast_errors(states, pilots, first, script, forecast)
            # Weaving at 55 deg/s across an 8 m/s wind is the worst of it: about a metre, of the 25 m flown.
            assert sum(errors) / len(errors) < (.9 if any(wind) else .6) and max(errors) < 1.6, (wind, errors)
            # Carried on at the velocity in hand, the flight is put many metres from where it goes.
            for index in range(first + 25, len(states) - 126, 25):
                state, truth = states[index], states[index + 125]
                still.append(math.dist((state["north_m"] + 5 * state["north_mps"], state["east_m"] + 5 * state["east_mps"]),
                                       (truth["north_m"], truth["east_m"])))
        assert sum(still) / len(still) > 6


def test_a_wind_bends_the_forecast_as_it_bends_the_flight():
    response = FlightResponse.of("camera")
    script, wind = [(8, (6, 0, 0, 0))], (0., 12., 0.)   # flown north across a 12 m/s wind blowing to the east
    states, pilots, first = fly(wind, script, response)
    start = first + 25
    truth = states[start + 125]["east_m"] - states[start]["east_m"]

    def drift(forecast):
        model = forecast.start(states[start], states[start - 1], pilots[start])
        for _ in range(125):
            forecast.advance(model, body_request(forecast.observed(model), script[0][1]), DT)
        return model["east_m"] - states[start]["east_m"]

    with_wind, without = drift(FlightForecast(response, wind)), drift(FlightForecast(response))
    assert truth > .8, "the airframe is carried downwind"
    # Told of no wind, the forecast only lets the drift in hand die away.
    assert abs(with_wind - truth) < .35 and abs(without) < .4 and abs(with_wind - truth) < abs(without - truth) / 3
    # Into the wind it is slower over the ground than with it.
    head, tail = FlightForecast(response, (-12., 0., 0.)), FlightForecast(response, (12., 0., 0.))
    calm = fly((0., 0., 0.), script, response)
    reach = []
    for forecast in (head, tail):
        model = forecast.start(calm[0][calm[2]], calm[0][calm[2] - 1], calm[1][calm[2]])
        for _ in range(125):
            forecast.advance(model, (6., 0., 0., 0.), DT)
        reach.append(model["north_m"] - calm[0][calm[2]]["north_m"])
    assert reach[0] < reach[1] - .5


def test_the_pilot_layer_shapes_the_command_as_the_airframe_does():
    response = FlightResponse.of("camera")
    pilot = PilotLayer(response)
    motion = dict(north_m=0., east_m=0., altitude_m=7., north_mps=0., east_mps=0., climb_mps=0., heading_rad=0., accel_n=0., accel_e=0.)
    goal = pilot.shape((6., 0., 0., 0.), motion, .1)
    assert pilot.command_n == pytest.approx(response.acceleration_mps2 * .1), "no faster than it accelerates"
    assert goal[0] == pytest.approx(pilot.command_n + response.acceleration_mps2 * .8 * response.response_s), "and previewed"
    for _ in range(40):
        pilot.shape((6., 0., 0., 0.), motion, .1)
    assert pilot.command_n == pytest.approx(6.) and pilot.hover is None
    # Let go at speed, it brakes at its braking limit and then holds the point it will stop at, and its height.
    moving = dict(motion, north_m=40., north_mps=6.)
    pilot.shape((0., 0., 0., 0.), moving, .1)
    assert pilot.command_n == pytest.approx(6. - response.brake_mps2 * .1) and pilot.hover is None
    for _ in range(20):
        pilot.shape((0., 0., 0., 0.), moving, .1)
    slow = dict(motion, north_m=44., north_mps=.2)
    goal = pilot.shape((0., 0., 0., 0.), slow, .1)
    assert pilot.hover == pytest.approx((44. + .2 * response.response_s, 0.)) and pilot.hold_altitude == 7.
    assert goal[0] == pytest.approx(.65 * .2 * response.response_s)
    # The commanded heading leads the nose by no more than its bound, however long the turn is asked for.
    for _ in range(50):
        pilot.shape((0., 0., 0., 60.), motion, .1)
    assert pilot.target_heading == pytest.approx(.55)
    # On the ground with no climb asked everything is let go.
    pilot.follow((0., 0., 0., 0.), dict(grounded=True, time_s=0., heading_deg=10., north_mps=0., east_mps=0.),
                 dict(grounded=True, time_s=.04, heading_deg=10., north_mps=0., east_mps=0.))
    assert (pilot.command_n, pilot.command_yaw, pilot.hover, pilot.hold_altitude) == (0., 0., None, None)
    assert pilot.target_heading == pytest.approx(math.radians(10))


def test_the_campus_flight_says_where_its_course_takes_it_and_the_wind_it_flies_in():
    flight = open_course("campus_lakeside", (0., 6., 0.))
    try:
        ready = flight.snapshot()
        assert "forecast" not in ready and ready["wind"] == dict(speed_mps=6., from_deg=270.), "blowing from the west"
        flight.action("takeoff")
        states, made = [], []
        for _ in range(1500):
            state = flight.step(DT)
            states.append(state)
            forecast = state.get("forecast")
            if forecast and (not made or made[-1][1]["time_s"] != forecast["time_s"]):
                made.append((len(states) - 1, forecast))
        first = made[0][1]
        assert first["interval_s"] == .25 and len(first["points"]) == 20 and len(first["points"][0]) == 4
        assert first["altitude_m"] == pytest.approx(states[made[0][0]]["altitude_m"], abs=.01)
        # Made anew every third step of the flight: about eight a second.
        assert 8 < len(made) / (states[-1]["time_s"] - states[made[0][0]]["time_s"]) < 10.5
        errors = []
        for index, forecast in made:
            if index + 125 < len(states):
                point, then = forecast["points"][19], states[index + 125]
                errors.append(math.dist(point[:3], (then["north_m"], then["east_m"], then["altitude_m"])))
        assert len(errors) > 400 and sum(errors) / len(errors) < .6 and sorted(errors)[int(.95 * len(errors))] < 1.2, \
            "round the course's corners too: the forecast asks the course at every step"
        # Paused, the last forecast stands; nothing of the flight was changed by asking the course ahead.
        segment = flight.segment
        flight.action("pause")
        assert flight.step(DT)["forecast"] == made[-1][1] and flight.segment == segment
    finally:
        flight.close()


def test_a_stick_held_turns_with_the_forecast_heading():
    flight = open_course("campus_lakeside", (3., -5., 0.), "standard")
    try:
        flight.start_airborne()
        assert flight.forecasting, "the hidden climb to the starting height made no forecasts"
        states, made = [], []
        for index in range(450):
            flight.set_input(dict(forward=1, yaw=1) if index < 250 else dict())
            state = flight.step(DT)
            states.append(state)
            if state.get("forecast"):
                made.append((index, state["forecast"]))
        index, forecast = next(row for row in made if row[0] >= 50)
        headings = [point[3] for point in forecast["points"]]
        turned = sum((b - a + 180) % 360 - 180 for a, b in zip(headings, headings[1:]))
        assert turned > 250, "the nose comes most of the way round in the five seconds ahead"
        north = [point[0] for point in forecast["points"]]
        east = [point[1] for point in forecast["points"]]
        assert max(north) - min(north) < 12 and max(east) - min(east) < 12, "a circle, not a line"
        then = states[index + 125]
        assert math.dist(forecast["points"][19][:3], (then["north_m"], then["east_m"], then["altitude_m"])) < 1.
        # Let go, the forecast is a short stop and then nothing to draw: the point is held.
        stopped = made[-1][1]["points"]
        assert math.dist(stopped[0][:2], stopped[-1][:2]) < .3
    finally:
        flight.close()


def test_a_forecast_that_meets_a_building_ends_there_and_says_when():
    flight = open_course("campus_lakeside", (0., 0., 0.), "standard")
    try:
        flight.start_airborne()
        state = flight.runtime.observe()
        # The nearest building taller than the flight: flown at by hand.
        tall = [(math.hypot((n0 + n1) / 2 - state["north_m"], (e0 + e1) / 2 - state["east_m"]), (n0 + n1) / 2, (e0 + e1) / 2)
                for roof, n0, n1, e0, e1 in flight.building_bounds if roof["height_m"] > state["altitude_m"] + 2]
        _, north, east = min(tall)
        bearing = math.degrees(math.atan2(east - state["east_m"], north - state["north_m"])) % 360
        warned = []
        for _ in range(2500):
            state = flight.runtime.observe()
            turn = (bearing - state["heading_deg"] + 180) % 360 - 180
            flight.set_input(dict(yaw=max(-1., min(1., turn / 20)), forward=1 if abs(turn) < 15 else 0))
            state = flight.step(DT)
            forecast = state.get("forecast")
            if forecast and "hazard" in forecast:
                hazard = forecast["hazard"]
                assert len(forecast["points"]) == round(hazard["seconds"] / forecast["interval_s"]), "the path ends at the wall"
                assert flight._obstacle_at(*forecast["points"][-1][:3]) == hazard["obstacle"]
                warned.append((state["time_s"], hazard["seconds"]))
            if state["phase"] == "collision":
                break
        assert state["phase"] == "collision" and warned, "held on, the command strikes the building it warned of"
        assert state["obstacle"] == hazard["obstacle"]
        assert warned[0][1] > 3 and state["time_s"] - warned[0][0] >= warned[0][1] - .5, "said seconds before it happens"
        assert warned[-1][1] <= .5 and state["time_s"] - warned[-1][0] < .3, "and counted down to it"
    finally:
        flight.close()
