"""Where a multirotor flight goes over the next seconds: the airframe's response model flown ahead of the flight.

The native airframe (user_application/apps/drone_native/drone_runtime.cpp) is flown by a velocity command. Its pilot
layer shapes the command: a limit on acceleration and on braking, a preview that leads the attitude lag, the point
and the height held once the sticks are let go, a heading that leads the nose by a bounded angle. Under it the
cascade controller tilts the airframe towards the command, and the air drags on it as it moves through the wind.

The forecast flies the same pilot layer (`PilotLayer`, written out here as the native one is, and followed
alongside the flight so that a forecast starts from the command the airframe really has in hand) over a response
model of the rest: an acceleration that follows the velocity error up to the tilt limit, a lag for the attitude,
drag on the speed through the air (so a wind bends the path and slows a flight into it), a first order climb and a
second order heading. The response's figures are fitted to the native airframe (flight_response.json, written by
data/workspace/logs/runs/20261212-weekend/tools/forecast_fit.py) and checked against it
(project_support/tests/integration/test_drone_flight_forecast.py).

The command is asked again at every step (`command(state)`), so a stick held to the side turns with the forecast
heading and a course is followed round its corners. It is a forecast of the command in hand: a pilot who moves the
sticks, or a gust, makes another one.
"""
from dataclasses import dataclass
import json
from math import degrees, exp, hypot, pi, radians, tan
from pathlib import Path

RESPONSES = Path(__file__).with_name("flight_response.json")
# How far the commanded heading may lead the nose (drone_runtime.cpp StepVelocity).
HEADING_LEAD_RAD = .55
GRAVITY_MPS2 = 9.80665


@dataclass(frozen=True)
class FlightResponse:
    """One airframe's response to a velocity command.

    The first four are the pilot layer's own limits (the airframe package's pilot-response) and `max_tilt_deg` its
    tilt limit. The rest are fitted: `response_s` the pilot layer's own figure for how long the velocity loop takes
    (what it previews and stops by), `velocity_s` the time the velocity loop takes to close an error, `attitude_s`
    the lag of the tilt behind what is asked, `drag_per_s` and `drag_per_m` the deceleration per m/s and per (m/s)
    squared of speed through the air, `climb_s` the lag of the climb, `heading_radps` and `heading_damping` the
    natural frequency and damping of the heading.
    """
    acceleration_mps2: float
    brake_mps2: float
    vertical_mps2: float
    yaw_acceleration_deg_s2: float
    max_tilt_deg: float
    response_s: float = .6
    velocity_s: float = .6
    attitude_s: float = .15
    drag_per_s: float = .03
    drag_per_m: float = .002
    climb_s: float = .25
    heading_radps: float = 6.6
    heading_damping: float = .42

    @classmethod
    def of(cls, model_id, path=RESPONSES):
        """The fitted response of a model, or None when none was fitted for it."""
        if not path.is_file():
            return None
        row = json.loads(path.read_text(encoding="utf-8"))["models"].get(model_id)
        return cls(**row["response"]) if row else None


def _limit(x, y, length):
    norm = hypot(x, y)
    return (x * length / norm, y * length / norm) if norm > length else (x, y)


def _slew(value, target, delta):
    return value + max(-delta, min(delta, target - value))


def _wrap(angle):
    return (angle + pi) % (2 * pi) - pi


class PilotLayer:
    """What the native pilot layer has in hand: the shaped velocity command, the commanded turn and heading, and
    the point and height it holds (drone_runtime.cpp ShapeVelocity, StepVelocity, ResetPilot).

    The airframe does not report these. They follow from the commands it was given and the motion it answered with,
    so the flight keeps one beside its airframe (`follow`), and a forecast carries a copy on.
    """

    def __init__(self, response, heading_rad=0.):
        self.response = response
        self.reset(heading_rad)

    def reset(self, heading_rad):
        """On the ground with no climb asked: the layer lets everything go."""
        self.command_n = self.command_e = self.command_climb = self.command_yaw = 0.
        self.target_heading = heading_rad
        self.hover = self.hold_altitude = None

    def copy(self):
        other = PilotLayer.__new__(PilotLayer)
        other.__dict__.update(self.__dict__)
        return other

    def shape(self, request, motion, dt):
        """One step of `dt` seconds under a velocity command (north, east, climb in m/s, yaw rate in deg/s) with the
        airframe at `motion` (north_m, east_m, altitude_m, north_mps, east_mps, climb_mps, heading_rad, accel_n,
        accel_e): the velocity goal (north, east, climb) handed to the controller. The heading goal is
        `target_heading`."""
        r = self.response
        north, east, climb, yaw_rate = request
        # The command moves towards the request no faster than the airframe accelerates or brakes, and what is
        # still to come is previewed by the velocity loop's own time.
        change_n, change_e = north - self.command_n, east - self.command_e
        rate = r.brake_mps2 if change_n * self.command_n + change_e * self.command_e < 0 else r.acceleration_mps2
        step_n, step_e = _limit(change_n, change_e, rate * dt)
        self.command_n += step_n
        self.command_e += step_e
        self.command_climb = _slew(self.command_climb, climb, r.vertical_mps2 * dt)
        preview_n, preview_e = _limit(north - self.command_n, east - self.command_e, rate * .8 * r.response_s)
        # Let go, the sticks hold the point the airframe will stop at and the height it has settled at.
        if north * north + east * east > 1e-8:
            self.hover = None
        elif self.hover is None and self.command_n ** 2 + self.command_e ** 2 < .01:
            speed2 = motion["north_mps"] ** 2 + motion["east_mps"] ** 2
            if speed2 < .06 or (speed2 < 2.25 and motion["accel_n"] ** 2 + motion["accel_e"] ** 2 < .01):
                self.hover = (motion["north_m"] + motion["north_mps"] * r.response_s,
                              motion["east_m"] + motion["east_mps"] * r.response_s)
        if abs(climb) > 1e-4:
            self.hold_altitude = None
        elif self.hold_altitude is None and abs(self.command_climb) < .06 and abs(motion["climb_mps"]) < .16:
            self.hold_altitude = motion["altitude_m"]
        goal_n, goal_e, goal_climb = self.command_n + preview_n, self.command_e + preview_e, self.command_climb
        if self.hover is not None:
            correct_n, correct_e = _limit((self.hover[0] - motion["north_m"]) * .65,
                                          (self.hover[1] - motion["east_m"]) * .65, 1.5)
            goal_n, goal_e = goal_n + correct_n, goal_e + correct_e
        if self.hold_altitude is not None:
            goal_climb += max(-.85, min(.85, (self.hold_altitude - motion["altitude_m"]) * .65))
        # The commanded heading turns at the commanded rate, no further ahead of the nose than its lead.
        self.command_yaw = _slew(self.command_yaw, radians(yaw_rate), radians(r.yaw_acceleration_deg_s2) * dt)
        lead, increment = _wrap(self.target_heading - motion["heading_rad"]), self.command_yaw * dt
        self.target_heading = _wrap(self.target_heading + max(min(0., -HEADING_LEAD_RAD - lead),
                                                              min(max(0., HEADING_LEAD_RAD - lead), increment)))
        return goal_n, goal_e, goal_climb

    def follow(self, request, previous, state, steps=4):
        """Carry the layer over one step of the flight: `request` was held from `previous` to `state` (flight
        states). The airframe shapes its command many times in that step, so it is followed in parts."""
        span = state["time_s"] - previous["time_s"]
        if span <= 0:
            return
        if previous["grounded"] and request[2] <= 0:
            self.reset(radians(state["heading_deg"]))
            return
        turn = radians((state["heading_deg"] - previous["heading_deg"] + 180) % 360 - 180)
        accel_n, accel_e = (state["north_mps"] - previous["north_mps"]) / span, (state["east_mps"] - previous["east_mps"]) / span
        start = radians(previous["heading_deg"])
        for index in range(steps):
            f = index / steps
            motion = {key: previous[key] + (state[key] - previous[key]) * f
                      for key in ("north_m", "east_m", "altitude_m", "north_mps", "east_mps", "climb_mps")}
            motion.update(heading_rad=start + turn * f, accel_n=accel_n, accel_e=accel_e)
            self.shape(request, motion, span / steps)


class FlightForecast:
    """The response model of one airframe in one wind.

    wind_ned_mps is the air's own velocity (north, east, down), as the native airframe is given it.
    """

    def __init__(self, response, wind_ned_mps=(0., 0., 0.)):
        self.response = response
        self.wind = (float(wind_ned_mps[0]), float(wind_ned_mps[1]))

    def start(self, state, previous=None, pilot=None):
        """The model's state at a flight state (north_m, east_m, altitude_m, north_mps, east_mps, climb_mps,
        heading_deg, time_s). `previous` is the flight state before it, which says the acceleration and the turn in
        hand; `pilot` the pilot layer followed beside the flight (a copy is carried on). Without one the layer is
        taken as what the motion in hand implies."""
        r = self.response
        vn, ve, vh = state["north_mps"], state["east_mps"], state["climb_mps"]
        an = ae = rate = 0.
        if previous is not None and state["time_s"] - previous["time_s"] > 1e-6:
            span = state["time_s"] - previous["time_s"]
            an, ae = (vn - previous["north_mps"]) / span, (ve - previous["east_mps"]) / span
            rate = radians((state["heading_deg"] - previous["heading_deg"] + 180) % 360 - 180) / span
        heading = radians(state["heading_deg"])
        if pilot is None:
            pilot = PilotLayer(r, heading)
            # The shaped command leads the velocity by what the velocity loop still has to close.
            lead_n, lead_e = _limit(an * r.velocity_s, ae * r.velocity_s, max(r.acceleration_mps2, r.brake_mps2) * r.velocity_s)
            pilot.command_n, pilot.command_e, pilot.command_climb, pilot.command_yaw = vn + lead_n, ve + lead_e, vh, rate
            pilot.target_heading = _wrap(heading + max(-HEADING_LEAD_RAD, min(HEADING_LEAD_RAD,
                                                                              2 * r.heading_damping / r.heading_radps * rate)))
        else:
            pilot = pilot.copy()
        return dict(time_s=0., north_m=state["north_m"], east_m=state["east_m"], altitude_m=state["altitude_m"],
                    north_mps=vn, east_mps=ve, climb_mps=vh, heading_rad=heading, yaw_radps=rate,
                    accel_n=an, accel_e=ae, pilot=pilot)

    def advance(self, model, request, dt):
        """One step of `dt` seconds under a velocity command (north, east, climb in m/s, yaw rate in deg/s)."""
        r, m = self.response, model
        goal_n, goal_e, goal_climb = m["pilot"].shape(request, m, dt)
        # The airframe under the pilot layer: it tilts towards the velocity error, no further than its tilt limit,
        # the tilt lags, and the air drags on its speed through the wind.
        wanted_n, wanted_e = _limit((goal_n - m["north_mps"]) / r.velocity_s, (goal_e - m["east_mps"]) / r.velocity_s,
                                    GRAVITY_MPS2 * tan(radians(r.max_tilt_deg)))
        follow = 1 - exp(-dt / r.attitude_s)
        m["accel_n"] += (wanted_n - m["accel_n"]) * follow
        m["accel_e"] += (wanted_e - m["accel_e"]) * follow
        air_n, air_e = m["north_mps"] - self.wind[0], m["east_mps"] - self.wind[1]
        drag = r.drag_per_s + r.drag_per_m * hypot(air_n, air_e)
        m["north_mps"] += (m["accel_n"] - drag * air_n) * dt
        m["east_mps"] += (m["accel_e"] - drag * air_e) * dt
        m["climb_mps"] += (goal_climb - m["climb_mps"]) * (1 - exp(-dt / r.climb_s))
        m["north_m"] += m["north_mps"] * dt
        m["east_m"] += m["east_mps"] * dt
        m["altitude_m"] = max(0., m["altitude_m"] + m["climb_mps"] * dt)
        turn = (r.heading_radps ** 2 * _wrap(m["pilot"].target_heading - m["heading_rad"])
                - 2 * r.heading_damping * r.heading_radps * m["yaw_radps"])
        m["yaw_radps"] += turn * dt
        m["heading_rad"] = _wrap(m["heading_rad"] + m["yaw_radps"] * dt)
        m["time_s"] += dt
        return m

    @staticmethod
    def observed(model):
        """The model's state as a flight state, for the command to be asked of."""
        return dict(north_m=model["north_m"], east_m=model["east_m"], altitude_m=model["altitude_m"],
                    north_mps=model["north_mps"], east_mps=model["east_mps"], climb_mps=model["climb_mps"],
                    heading_deg=degrees(model["heading_rad"]) % 360, grounded=model["altitude_m"] <= 0.,
                    time_s=model["time_s"])

    def path(self, state, command, *, previous=None, pilot=None, horizon_s=5., interval_s=.25, step_s=.05):
        """Where the flight is every `interval_s` over the next `horizon_s`, as rows of [north_m, east_m,
        altitude_m, heading_deg]: `command(state)` gives the velocity command at each forecast state."""
        request = command(state)
        model = self.start(state, previous, pilot)
        rows, steps, every = [], round(horizon_s / step_s), round(interval_s / step_s)
        for index in range(1, steps + 1):
            self.advance(model, request, step_s)
            landed = model["altitude_m"] <= 0.
            if landed or index % every == 0:
                rows.append([round(model["north_m"], 2), round(model["east_m"], 2), round(model["altitude_m"], 2),
                             round(degrees(model["heading_rad"]) % 360, 1)])
            if landed:
                break
            request = command(self.observed(model))
        return rows
