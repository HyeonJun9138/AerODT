"""Runway training procedures around the native fixed-wing flight."""

from dataclasses import dataclass
from itertools import pairwise
from math import asin, atan, atan2, cos, degrees, hypot, radians, sin, sqrt, tan

from .catalog import kp2c_runway_panels
from .flight import DroneFlight, clamp
from .scenarios import DEPARTURE_GATE_RADIUS_M, GRAVITY_MPS2, contains, departure_path, distance_to_edge


PHASES = {"parked": "ready", "ground_roll": "takeoff_roll", "airborne": "flying", "landing_roll": "landing_roll"}
COURSE_LOOKAHEAD_S = 3.45
ROLL_LEAD_S = .9
# What a touchdown may be before it is a crash: the sink the gear takes, how far a wing may be
# down (the tip of a wing of this span reaches the ground at about this bank) and the nose.
HARD_LANDING_SINK_MPS = 3.
WING_STRIKE_ROLL_DEG = 22.
NOSE_STRIKE_PITCH_DEG = -12.
# Light on its wheels at speed, the aircraft leaves the ground for an instant and settles again.
# It has taken off once it is this far above the ground, and has landed once it stands still.
LIFTED_HEIGHT_M = .25
STOPPED_MPS = .5
M_PER_DEG = 111320.


def turn_to(target, heading):
    return (target - heading + 180) % 360 - 180


@dataclass(frozen=True, slots=True)
class DepartureLeg:
    north: float
    east: float
    altitude: float
    north_unit: float
    east_unit: float
    climb_per_m: float
    start_m: float
    end_m: float

    def project(self, north, east, start_m, end_m):
        along = (north - self.north) * self.north_unit + (east - self.east) * self.east_unit
        return clamp(self.start_m + along, start_m, end_m)

    def point_at(self, distance):
        along = distance - self.start_m
        return (self.north + along * self.north_unit, self.east + along * self.east_unit,
                self.altitude + min(along, self.end_m - self.start_m) * self.climb_per_m)


def departure_legs(path):
    legs = []
    distance = 0.
    for (north, east, altitude), (next_north, next_east, next_altitude) in pairwise(path):
        dn, de = next_north - north, next_east - east
        length = hypot(dn, de)
        if length > .001:
            legs.append(DepartureLeg(north, east, altitude, dn / length, de / length,
                                     (next_altitude - altitude) / length, distance, distance + length))
            distance += length
    return legs


class ConventionalFlight(DroneFlight):
    def __init__(self, runtime, site, profile, scenario, *, logger=None):
        super().__init__(runtime, site, profile, scenario, logger=logger)
        self.throttle = 0.
        self.departure_assist = False
        self.departure_assist_end_reason = None
        self.gimbal_deg = 0.
        self.assist_bank_deg = 0.
        self.assist_trim_throttle = .57
        paths = scenario.get("departure_paths", {})
        path = paths.get(profile.get("id"))
        if path is None:
            path = departure_path(scenario["waypoints"], profile["cruise_speed_mps"])
        self.departure_track = departure_legs(path)
        self.departure_progress_m = None
        self.lifted = False
        self.reach_m = profile.get("collision_radius_m", profile["wingspan_m"] / 2)
        self.poles = self._poles(site)

    @staticmethod
    def _poles(site):
        """Thin things standing on the field: the windsock. North, east, height."""
        sock = site.get("field", {}).get("windsock")
        if not sock:
            return []
        origin = site["origin"]
        north = (sock["at"][0] - origin["latitude"]) * M_PER_DEG
        east = (sock["at"][1] - origin["longitude"]) * M_PER_DEG * cos(radians(origin["latitude"]))
        return [{"label": "풍향계 기둥", "north_m": north, "east_m": east, "height_m": sock.get("pole_m", 5.4)}]

    def _departure_block(self, state):
        """Share the current start decision with the cockpit without caching it."""
        if not state["grounded"]:
            return "airborne"
        if not state["on_runway"]:
            return "off_runway"
        if self.battery_pct < 8:
            return "battery"
        if state["along_runway_m"] > self.site["runway"]["length_m"] - 45:
            return "short_runway"
        if abs(turn_to(self.site["heading_deg"], state["heading_deg"])) > 15:
            return "heading"
        return None

    def action(self, action, value=None):
        if action in {"pause", "photo", "record", "gimbal", "playback_speed", "wind"}:
            return super().action(action, value)
        if action not in {"takeoff", "cancel_assist"}:
            raise ValueError("고정익 조종에 사용할 수 없는 동작입니다.")
        if self.paused or self.phase == "collision":
            raise ValueError("현재 비행 상태에서 이륙 보조를 조작할 수 없습니다.")
        state = self.runtime.observe()
        if action == "takeoff":
            if self._departure_block(state):
                raise ValueError("이륙 보조를 사용하려면 활주로 안에서 출발 방향을 확인하세요.")
            self.departure_assist = True
            self.departure_assist_end_reason = None
            self.assist_bank_deg = 0.
            self.assist_trim_throttle = .57
            self.departure_progress_m = None
        else:
            self._end_assist(state, stop_on_ground=True)
        self.clear_input()
        self._event("action", action=action, time_s=state["time_s"])

    def _end_assist(self, state, *, stop_on_ground=False, reason=None):
        if self.departure_assist:
            self.departure_assist = False
            self.departure_assist_end_reason = reason
            if stop_on_ground and state["grounded"]:
                self.throttle = 0.
            self._event("departure_assist_ended", time_s=state["time_s"], reason=reason)

    def _command(self, state, elapsed_s):
        controls = self.controls
        if any((controls.forward, controls.right, controls.climb, controls.yaw)):
            self._end_assist(state)
        grounded = state["grounded"]
        if not self.departure_assist:
            self.throttle = clamp(self.throttle + controls.forward * .4 * elapsed_s, 0., 1.)
            yaw = clamp(controls.yaw + controls.right, -1., 1.) if grounded else controls.yaw
            return self.throttle, controls.climb, controls.right, yaw

        heading = self.site["heading_deg"]
        if grounded:
            runway = self.site["runway"]
            if not state["on_runway"] or state["along_runway_m"] > runway["length_m"] - 12:
                self._end_assist(state, stop_on_ground=True)
                return 0., 0., 0., 0.
            runway_rad = radians(heading)
            cross_speed = cos(runway_rad) * state["east_mps"] - sin(runway_rad) * state["north_mps"]
            error = turn_to(heading, state["heading_deg"]) - 2.5 * state["cross_runway_m"] - 5. * cross_speed
            self.throttle = 1.
            rotation_speed = self.profile["rotation_speed_mps"]
            rotate = (.55 * clamp((state["airspeed_mps"] - rotation_speed) / (.09 * rotation_speed), 0., 1.)
                      if state["ground_speed_mps"] > .35 * rotation_speed else 0.)
            return self.throttle, rotate, 0., clamp(error * .07, -.45, .45)

        return self._departure_command(state, elapsed_s)

    def _track_goal(self, state, elapsed_s):
        legs = self.departure_track
        north, east = state["north_m"], state["east_m"]
        ground_speed = state["ground_speed_mps"]
        if self.departure_progress_m is None:
            # The initial roll reaches part of the first straight before liftoff.
            self.departure_progress_m = legs[0].project(north, east, 0., legs[0].end_m)
        start = self.departure_progress_m
        # Project along the current stretch. A nearby future leg must not
        # steal the aircraft's target, and a brief drift cannot undo progress.
        end = min(legs[-1].end_m, start + 1. + 2. * ground_speed * elapsed_s)
        nearest = float("inf")
        for leg in legs:
            if leg.end_m < start:
                continue
            if leg.start_m > end:
                break
            distance = leg.project(north, east, max(start, leg.start_m), min(end, leg.end_m))
            projected_n, projected_e, _ = leg.point_at(distance)
            offset = hypot(north - projected_n, east - projected_e)
            if offset < nearest:
                nearest, self.departure_progress_m = offset, distance

        lookahead = clamp(COURSE_LOOKAHEAD_S * ground_speed, 28., 55.)
        aim = self.departure_progress_m + lookahead
        goal_leg = next((leg for leg in legs if aim < leg.end_m), legs[-1])
        aim_north, aim_east, goal_altitude = goal_leg.point_at(aim)
        offset_n, offset_e = aim_north - north, aim_east - east

        wind_n, wind_e, _ = self.runtime.wind_ned_mps
        air_n, air_e = state["north_mps"] - wind_n, state["east_mps"] - wind_e
        airspeed = hypot(air_n, air_e)
        if airspeed < 2.:
            return 0., goal_altitude

        ground_course = atan2(offset_e, offset_n)
        # Compensate wind and forecast how far the air course will turn as
        # the current bank persists. This avoids chasing the last correction.
        crosswind = wind_e * cos(ground_course) - wind_n * sin(ground_course)
        crab = asin(clamp(-crosswind / airspeed, -.93, .93))
        turn_rate = GRAVITY_MPS2 * tan(radians(state["roll_deg"])) / airspeed
        predicted_course = atan2(air_e, air_n) + ROLL_LEAD_S * turn_rate
        course_error = clamp(turn_to(degrees(ground_course + crab), degrees(predicted_course)), -90., 90.)
        horizon = max(2.5, hypot(offset_n, offset_e) / max(4., ground_speed))
        lateral_acceleration = 2 * airspeed / horizon * sin(radians(course_error))
        bank = clamp(degrees(atan(lateral_acceleration / GRAVITY_MPS2)), -34., 34.)
        return bank, goal_altitude

    def _departure_command(self, state, elapsed_s):
        desired_bank, goal_altitude = self._track_goal(state, elapsed_s) if self.departure_track else (0., 9.)
        self.assist_bank_deg += clamp(desired_bank - self.assist_bank_deg, -30 * elapsed_s, 30 * elapsed_s)

        # Retain stall margin as the wing loads up. Airspeed controls thrust
        # while height error and measured climb rate control flight path.
        airspeed = state["airspeed_mps"]
        load = 1 / max(.5, cos(radians(state["roll_deg"])))
        safe_speed = self.profile["approach_speed_mps"] * sqrt(max(1., load))
        speed_target = max(self.profile["cruise_speed_mps"], 1.08 * safe_speed)
        speed_error = speed_target - airspeed
        climb_limit = clamp((airspeed - .88 * safe_speed) * .9, .6, 2.8)
        climb_target = clamp((goal_altitude - state["altitude_m"]) * .42, -1.6, climb_limit)
        climb_correction = climb_target + .50 * (climb_target - state["climb_mps"])
        pitch_offset = degrees(atan2(climb_correction, max(airspeed, safe_speed)))
        if state["stalled"]:
            pitch_offset = min(pitch_offset, -4.)

        throttle = self.assist_trim_throttle + .12 * speed_error + .07 * climb_target
        if 0. <= throttle <= 1. or (throttle > 1. and speed_error < 0.) or (throttle < 0. and speed_error > 0.):
            self.assist_trim_throttle = clamp(self.assist_trim_throttle + .05 * speed_error * elapsed_s, .15, .95)
        self.throttle = clamp(throttle, 0., 1.)
        return self.throttle, clamp(pitch_offset, -11., 14.) / 28., self.assist_bank_deg / 42., 0.

    def _check_mission(self, state):
        if self.mission_complete or self.obstacle or state["grounded"] or self.scenario["id"] != "departure":
            return
        target = self.scenario["waypoints"][self.mission_index]
        if (hypot(target["north_m"] - state["north_m"], target["east_m"] - state["east_m"]) <= DEPARTURE_GATE_RADIUS_M
                and abs(target["altitude_m"] - state["altitude_m"]) <= 10.):
            self.mission_index += 1
            self._event("waypoint", index=self.mission_index, time_s=state["time_s"])
            if self.mission_index == len(self.scenario["waypoints"]):
                self._complete()

    def _past_departure_end(self, state):
        if self.departure_progress_m is None or state["grounded"]:
            return False
        final = self.departure_track[-1]
        if self.departure_progress_m < max(final.start_m, final.end_m - DEPARTURE_GATE_RADIUS_M):
            return False
        north, east, _ = final.point_at(final.end_m)
        passed = (state["north_m"] - north) * final.north_unit + (state["east_m"] - east) * final.east_unit
        return passed > DEPARTURE_GATE_RADIUS_M

    def _phase(self, state):
        """Where the flight is. The runtime calls an aircraft that is light on its wheels airborne
        and then landing, many times a second; here it has flown only once it is clear of the ground."""
        flying = not state["grounded"] and state["altitude_m"] > LIFTED_HEIGHT_M
        if flying:
            self.lifted = True
        elif state["grounded"] and state["ground_speed_mps"] < STOPPED_MPS:
            self.lifted = False
        if self.departure_assist and state["grounded"]:
            return "takeoff"
        if flying:
            return "flying"
        if self.lifted:
            return "landing_roll"
        return PHASES["parked" if state["flight_phase"] == "parked" else "ground_roll"]

    @staticmethod
    def _ground_strike(previous, state):
        """What struck the ground first, if coming down was more than a landing."""
        if previous["grounded"] or not state["grounded"]:
            return None
        sink = -previous["climb_mps"]
        if sink > HARD_LANDING_SINK_MPS:
            return f"지면, 하강률 {sink:.1f} m/s"
        if abs(previous["roll_deg"]) > WING_STRIKE_ROLL_DEG:
            return "지면, 날개 접지"
        if previous["pitch_deg"] < NOSE_STRIKE_PITCH_DEG:
            return "지면, 기수 접지"
        return None

    def _standing_in_the_way(self, state, previous):
        """A shelter or a pole within a wing's reach, on the ground or flying lower than its top."""
        for sample in (state, previous):
            north, east = sample["north_m"], sample["east_m"]
            for roof in self.site.get("buildings", []):
                if sample["altitude_m"] > roof["height_m"] + .3:
                    continue
                footprint = roof["footprint"]
                if contains(footprint, north, east) or distance_to_edge(footprint, north, east) < self.reach_m:
                    return roof.get("label") or "건물"
            for pole in self.poles:
                if sample["altitude_m"] <= pole["height_m"] and hypot(north - pole["north_m"], east - pole["east_m"]) < self.reach_m:
                    return pole["label"]
        return None

    def _crash(self, state, obstacle):
        self.phase, self.obstacle = "collision", obstacle
        self._end_assist(state, stop_on_ground=True)
        self.throttle = 0.
        self.clear_input()
        self._event("collision", obstacle=obstacle, time_s=state["time_s"])

    def step(self, elapsed_s):
        previous = self.runtime.observe()
        if self.paused or self.phase == "collision":
            return self.snapshot(previous)
        state = self.runtime.step(*self._command(previous, elapsed_s), elapsed_s)
        self.battery_pct = state["battery_pct"]
        self.phase = self._phase(state)
        struck = self._ground_strike(previous, state) or self._standing_in_the_way(state, previous)
        if struck:
            self._crash(state, struck)
        elif state["grounded"] and any(contains(water["points"], state["north_m"], state["east_m"])
                                       for water in self.site.get("water", [])):
            self._crash(state, "한강 수면")
        self._check_mission(state)
        if self.mission_complete or (self.scenario["id"] == "free" and state["altitude_m"] >= 8.):
            self._end_assist(state)
        elif self.departure_assist and self._past_departure_end(state):
            self._end_assist(state, reason="missed_gate")
        if state["time_s"] >= self.last_log + .2:
            self.last_log = state["time_s"]
            self._event("flight_sample", phase=self.phase, departure_assist=self.departure_assist, **state)
        return self.snapshot(state)

    def snapshot(self, state=None):
        result = super().snapshot(state)
        result.update(departure_assist=self.departure_assist,
                      departure_assist_end_reason=self.departure_assist_end_reason,
                      departure_assist_block=None if self.departure_assist else self._departure_block(result))
        loads = result.get("runway_loads")
        if loads and self.profile.get("control_surfaces"):
            # The KP2C is the runway aircraft drawn with separate panels: they follow the flight model's surfaces.
            result["surface_deg"] = kp2c_runway_panels(loads)
        return result
