"""Pilot intent and mission progress around one connection-owned native flight."""

from dataclasses import dataclass
from math import atan2, ceil, cos, degrees, floor, hypot, isfinite, radians, sin

from .catalog import MODES, kp2c_field_panels, wind_ned
from .places import building_shapes
from .scenarios import contains, distance_to_edge

# A place whose ground is not level says how far it stands above or below the pad (site["terrain"], written by
# tools/drone_places). The flight itself keeps one level ground at the pad's height. Ground up to
# this far above that level is flown over and landed on as if it were level (the picture sets the aircraft on the
# real surface); an aircraft a metre further under the real ground than this has flown into a hillside.
GROUND_RIDE_M = 5.
# Listed buildings are looked up through squares this wide once a site lists more than a few dozen.
BUILDING_CELL_M = 48.
# A return flies this far above whatever stands on its straight way home.
RETURN_MARGIN_M = 10.


def wind_reading(ned):
    north, east, down = ned
    return dict(ned_mps=(north, east, down), speed_mps=hypot(north, east),
                from_deg=degrees(atan2(-east, -north)) % 360 if north or east else 0.)


def clamp(value, low, high):
    return max(low, min(high, value))


def number(value):
    try:
        parsed = float(value)
    except (ValueError, TypeError, OverflowError) as error:
        raise ValueError("숫자 입력이 필요합니다.") from error
    if not isfinite(parsed):
        raise ValueError("유한한 숫자 입력이 필요합니다.")
    return parsed


@dataclass(frozen=True)
class PilotInput:
    forward: float = 0.0
    right: float = 0.0
    climb: float = 0.0
    yaw: float = 0.0

    @classmethod
    def parse(cls, axes):
        if not isinstance(axes, dict):
            raise ValueError("조종 입력 형식이 올바르지 않습니다.")
        return cls(*(clamp(number(axes.get(key, 0)), -1, 1)
                     for key in ("forward", "right", "climb", "yaw")))


class DroneFlight:
    allow_battery_autoland = True
    # A flight with a fixed forecast or a prescribed test field opts out.
    allow_live_wind = True

    def __init__(self, runtime, site, profile, scenario, *, mode="normal", logger=None,
                 fixed_area=False, surroundings=None):
        if mode not in MODES:
            raise ValueError("비행 모드를 선택하세요.")
        self.runtime, self.site, self.profile, self.scenario = runtime, site, profile, scenario
        # The radius describes a training exercise and the local survey. Only
        # the simulator's ordinary free flight continues beyond the survey.
        self.free_flight = scenario.get("id") == "free" and not fixed_area
        self.surroundings = surroundings if self.free_flight else None
        self.logger = logger
        self.mode = mode
        self.controls = PilotInput()
        self.phase = "ready" if runtime.observe()["grounded"] else "flying"
        self.paused = False
        self.playback_speed = 1
        self.cruise_requested = False
        self.battery_pct = 100.0
        self.gimbal_deg = -12.0
        self.obstacle = None
        self.photos = 0
        self.recording = False
        self.mission_index = 0
        self.mission_complete = False
        self.precision_outbound = False
        grid = self.site.get("terrain")
        self.terrain = (float(grid["spacing_m"]), int(grid["half_cells"]), grid["rise_m"]) if grid else None
        self.building_bounds = []
        self.building_shapes = building_shapes(site)
        for roof in self.site.get("buildings", []):
            shape = self.building_shapes.get(id(roof))
            if hasattr(shape, "plan_bounds"):
                self.building_bounds.append((roof, *shape.plan_bounds()))
                continue
            north, east = zip(*roof["footprint"])
            self.building_bounds.append((roof, min(north), max(north), min(east), max(east)))
        # A roof's height over the flight's level ground: its own height, and on uneven ground how far the ground it
        # stands on is above or below the pad (a tower in the valley under a hilltop pad is no obstacle up here).
        self.roof_tops = {id(roof): float(roof["height_m"]) + self._ground_rise((n0 + n1) / 2, (e0 + e1) / 2)
                          for roof, n0, n1, e0, e1 in self.building_bounds}
        for key, shape in self.building_shapes.items():
            self.roof_tops[key] = shape.HEIGHT + self._ground_rise(shape.NORTH, shape.EAST)
        self.building_cells = self._building_cells() if len(self.building_bounds) > 48 else None
        # How high a return flies: what the site says (a place among towers names a height, and each return then
        # looks along its own way home), else above the tallest thing the site lists.
        tallest = max((float(roof["height_m"]) for roof in self.site.get("buildings", [])), default=15) + 7
        self.roof_clearance_m = float(self.site.get("return_altitude_m", tallest))
        self.ceiling_m = max(self.roof_clearance_m + 5, self.site.get("ceiling_m", 100))
        self.return_altitude_m = self.roof_clearance_m
        self.last_log = 0.0

    def set_input(self, axes):
        self.controls = PilotInput.parse(axes)

    def clear_input(self):
        self.controls = PilotInput()

    def _can_resume_manual(self, state):
        return not state["grounded"] and self.battery_pct > 4

    def _event(self, event, **data):
        if self.logger:
            self.logger.log(event, event, data=data)

    def can_change_wind(self):
        # A legacy practice library may still be installed without a live wind input.
        calm = self.profile.get("aam_practice") and not self.profile.get("wind_profiles")
        return (self.allow_live_wind and not calm
                and self.phase != "collision" and bool(getattr(self.runtime, "live_wind", None)))

    def change_wind(self, value):
        if not self.can_change_wind():
            raise ValueError("이 비행에서는 바람을 변경할 수 없습니다.")
        profiled = (isinstance(value, dict) and set(value) == {"speed_mps", "from_deg", "profile"}
                    and value["profile"] in self.profile.get("wind_profiles", ()))
        if not profiled and (not isinstance(value, dict) or set(value) != {"speed_mps", "from_deg"}):
            raise ValueError("풍향과 풍속을 함께 지정하세요.")
        if profiled:
            self.runtime.change_wind(wind_ned(value), value["profile"])
        else:
            self.runtime.set_wind(wind_ned(value))
        self._event("wind_change", time_s=self.runtime.observe()["time_s"], **value)

    def action(self, action, value=None):
        if action == "wind":
            return self.change_wind(value)
        state = self.runtime.observe()
        if action == "playback_speed":
            if type(value) is not int or value not in (1, 2, 4, 8):
                raise ValueError("비행 배속은 1, 2, 4, 8 중 하나를 선택하세요.")
            self.playback_speed = value
            self._event("playback_speed", time_s=state["time_s"], speed=value)
            return
        if action == "mode":
            if not isinstance(value, str) or value not in MODES:
                raise ValueError("알 수 없는 비행 모드입니다.")
            self.mode = value
        elif action == "gimbal":
            self.gimbal_deg = clamp(number(value), -90., 20.)
        elif action == "pause":
            self.paused = not self.paused
            self.clear_input()
        elif action == "photo":
            self.capture(self.snapshot(state))
            return
        elif action == "record":
            if not isinstance(value, bool):
                raise ValueError("녹화 시작 또는 정지를 선택하세요.")
            self.recording = value
        elif action == "cruise":
            if not self.profile.get("cruise_supported") or not isinstance(value, bool):
                raise ValueError("이 기체에서는 순항 전환을 사용할 수 없습니다.")
            if self.paused or self.phase != "flying" or (value and state["altitude_m"] < 4.):
                raise ValueError("이륙 후 고도 4 m 이상에서 순항으로 전환하세요.")
            self.runtime.set_cruise(value)
            self.cruise_requested = value
        elif action in {"takeoff", "land", "return", "cancel_assist"}:
            if self.phase == "collision":
                raise ValueError("충돌 후에는 비행을 다시 시작하세요.")
            if self.paused:
                raise ValueError("재개한 뒤 조종하세요.")
            if action == "takeoff":
                if self.phase != "ready" or self.battery_pct < 8:
                    raise ValueError("이륙하려면 착륙 상태와 배터리 잔량을 확인하세요.")
                self.phase = "takeoff"
            elif action == "land":
                if self.phase != "ready":
                    if self._ground_rise(state["north_m"], state["east_m"]) > GROUND_RIDE_M:
                        raise ValueError("이 지점은 지면이 이륙장보다 높아 착륙할 수 없습니다. 이륙점 복귀를 사용하세요.")
                    self._request_hover()
                    self.phase = "landing"
            elif action == "return":
                if self.phase != "ready":
                    altitude = max(self.roof_clearance_m, state["altitude_m"], self._clear_way_home(state))
                    # An open passage can be flown through, but a vertical return climb may hit its ceiling.
                    for key, shape in self.building_shapes.items():
                        base = self.roof_tops[key] - shape.HEIGHT
                        radius = self.profile.get("collision_radius_m", self.profile["rotor_span_m"] / 2)
                        if shape.touches(state["north_m"], state["east_m"], state["altitude_m"] - base, altitude - base, radius):
                            raise ValueError(f"{shape.NAME} 아래에서 벗어난 후 이륙점 복귀를 요청하세요.")
                    self._request_hover()
                    self.return_altitude_m = altitude
                    self.phase = "return_climb"
            elif self._can_resume_manual(state):
                self.phase = "flying"
            self.clear_input()
        else:
            raise ValueError("알 수 없는 비행 조작입니다.")
        self._event("action", action=action, value=value, time_s=state["time_s"])

    def _request_hover(self):
        if self.cruise_requested:
            self.runtime.set_cruise(False)
            self.cruise_requested = False

    def capture(self, frame):
        self.photos += 1
        if self._photo_ready(frame):
            self._complete()
        self._event("photo", time_s=frame["time_s"], north_m=frame["north_m"], east_m=frame["east_m"],
                    altitude_m=frame["altitude_m"], heading_deg=frame["heading_deg"],
                    pitch_deg=frame["gimbal_deg"], number=self.photos)

    def _pilot_velocity(self, state, *, cruise_steering=None):
        controls, limits = self.controls, MODES[self.mode]
        heading = radians(state["heading_deg"])
        lateral = 0. if self.cruise_requested else controls.right
        speed = limits["horizontal"] * self.profile["speed_mps"] / max(1., hypot(controls.forward, lateral))
        north = speed * (controls.forward * cos(heading) - lateral * sin(heading))
        east = speed * (controls.forward * sin(heading) + lateral * cos(heading))
        vertical_limit = self.profile["climb_mps" if controls.climb >= 0 else "descent_mps"]
        climb = limits["vertical"] * vertical_limit * controls.climb
        steering = controls.yaw
        if self.cruise_requested:
            steering = clamp(steering + controls.right, -1., 1.) if cruise_steering is None else cruise_steering
        yaw = limits["yaw"] * self.profile["yaw_rate_deg_s"] * steering
        climb = min(climb, max(0., (self.ceiling_m - state["altitude_m"]) * .65))
        n, e = state["north_m"], state["east_m"]
        if climb < 0:
            # Down to the level ground, or no lower than ground that stands well above it (a hillside).
            floor_m = max(0., self._ground_rise(n, e) - GROUND_RIDE_M)
            climb = max(climb, -.38 - (state["altitude_m"] - floor_m) * .85)
        if self.free_flight:
            return north, east, climb, yaw
        distance = hypot(n, e)
        range_m = self.site["range_m"]
        if distance > max(0., range_m - 32):
            away = (north * n + east * e) / distance
            excess = max(0., away - max(0., (range_m - distance) * .55))
            north -= excess * n / distance
            east -= excess * e / distance
        return north, east, climb, yaw

    def _guidance(self, state):
        altitude = state["altitude_m"]
        if self.phase == "ready":
            return 0., 0., 0., 0.
        if self.phase == "takeoff":
            target = self.profile.get("takeoff_height_m", 4.6 if self.profile.get("cruise_supported") else 2.4)
            if altitude < target:
                return 0., 0., clamp((target + .4 - altitude) * 1.25, .45, 2.1), 0.
            self.phase = "flying"
        if self.phase in {"landing", "return_climb"}:
            moving = hypot(state["north_mps"], state["east_mps"]) > .35
            if moving or state.get("flight_regime", "hover") != "hover":
                return 0., 0., 0., 0.
        if self.phase == "return_climb":
            if altitude < self.return_altitude_m - .6:
                return 0., 0., clamp((self.return_altitude_m - altitude) * .65, .4, 2.4), 0.
            self.phase = "return_travel"
        if self.phase == "return_travel":
            n, e = -state["north_m"], -state["east_m"]
            distance = hypot(n, e)
            if distance > .75 or hypot(state["north_mps"], state["east_mps"]) > .85:
                scale = min(.68, 5.5 / max(1., distance))
                return n * scale, e * scale, clamp((self.return_altitude_m - altitude) * .6, -1.5, 1.5), 0.
            self.phase = "return_descend"
        if self.phase == "return_descend":
            return clamp(-state["north_m"] * .6, -1.6, 1.6), clamp(-state["east_m"] * .6, -1.6, 1.6), -clamp(altitude * .65, .24, 1.5), 0.
        if self.phase == "landing":
            return 0., 0., -clamp(altitude * .6, .25, 1.4), 0.
        return self._pilot_velocity(state)

    def _contact(self, roof, north, east, altitude, radius):
        shape = self.building_shapes.get(id(roof))
        if shape:
            height = altitude - self.roof_tops[id(roof)] + shape.HEIGHT
            return shape.NAME if shape.touches(north, east, height, height, radius) else None
        footprint = roof["footprint"]
        if contains(footprint, north, east) or distance_to_edge(footprint, north, east) < radius:
            return roof.get("label") or "건물"
        return None

    def _obstacle_at(self, north, east, altitude):
        """The building a flight at this point would strike (its label), or None: a point is judged as a flown
        state is (`_check_buildings`). The forecast asks it of where the command in hand leads."""
        radius = self.profile.get("collision_radius_m", self.profile["rotor_span_m"] / 2)
        for roof, n0, n1, e0, e1 in self._buildings_near(north - radius, north + radius, east - radius, east + radius):
            if (altitude > self.roof_tops[id(roof)] + radius or not n0 - radius <= north <= n1 + radius
                    or not e0 - radius <= east <= e1 + radius):
                continue
            obstacle = self._contact(roof, north, east, altitude, radius)
            if obstacle:
                return obstacle
        return None

    def _check_buildings(self, state, previous):
        radius = self.profile.get("collision_radius_m", self.profile["rotor_span_m"] / 2)
        n, e = state["north_m"], state["east_m"]
        pn, pe = previous["north_m"], previous["east_m"]
        for roof, n0, n1, e0, e1 in self._buildings_near(min(n, pn) - radius, max(n, pn) + radius,
                                                         min(e, pe) - radius, max(e, pe) + radius):
            if state["altitude_m"] > self.roof_tops[id(roof)] + radius:
                continue
            if (max(n, pn) < n0 - radius or min(n, pn) > n1 + radius
                    or max(e, pe) < e0 - radius or min(e, pe) > e1 + radius):
                continue
            for sample in (state, previous):
                north, east = sample["north_m"], sample["east_m"]
                obstacle = self._contact(roof, north, east, sample["altitude_m"], radius)
                if obstacle:
                    self.phase = "collision"
                    self.obstacle = obstacle
                    self.clear_input()
                    self._event("collision", obstacle=self.obstacle, time_s=state["time_s"])
                    return

    def _ground_rise(self, north, east):
        """The native simulation keeps its level fallback beyond known terrain."""
        return self._terrain_rise(north, east) or 0.

    def _terrain_rise(self, north, east):
        """Metres above the pad. Unknown coverage is distinct from a flat field."""
        if self.terrain is None:
            if self.surroundings is not None and hypot(north, east) > self.surroundings.radius:
                return self.surroundings.rise(north, east)
            return 0. if hypot(north, east) <= self.site.get("range_m", 0.) else None
        spacing, half, rows = self.terrain
        size = 2 * half
        row, col = north / spacing + half, east / spacing + half
        edge = min(row, col, size - row, size - col)
        if edge < 0:
            return self.surroundings.rise(north, east) if self.surroundings else None
        r0, c0 = min(int(row), size - 1), min(int(col), size - 1)
        fr, fc = row - r0, col - c0
        low, high = rows[r0], rows[r0 + 1]
        local = ((low[c0] * (1 - fc) + low[c0 + 1] * fc) * (1 - fr)
                 + (high[c0] * (1 - fc) + high[c0 + 1] * fc) * fr)
        # Only the last cell, outside the exercise, joins the regional DEM.
        if edge < 1. and self.surroundings is not None:
            regional = self.surroundings.rise(north, east)
            if regional is not None:
                return regional + (local - regional) * edge
        return local

    def _building_cells(self):
        cells = {}
        for item in self.building_bounds:
            _, n0, n1, e0, e1 = item
            for i in range(floor(n0 / BUILDING_CELL_M), floor(n1 / BUILDING_CELL_M) + 1):
                for j in range(floor(e0 / BUILDING_CELL_M), floor(e1 / BUILDING_CELL_M) + 1):
                    cells.setdefault((i, j), []).append(item)
        return cells

    def _buildings_near(self, n0, n1, e0, e1):
        """The listed buildings whose bounds may reach into a box of the field."""
        if self.building_cells is None:
            return self.building_bounds
        found = {}
        for i in range(floor(n0 / BUILDING_CELL_M), floor(n1 / BUILDING_CELL_M) + 1):
            for j in range(floor(e0 / BUILDING_CELL_M), floor(e1 / BUILDING_CELL_M) + 1):
                for item in self.building_cells.get((i, j), ()):
                    found[id(item[0])] = item
        return found.values()

    def _clear_way_home(self, state):
        """The height a straight return from here must fly to pass over what stands in its way: the ground and the
        listed buildings within reach of the line, and a margin. Nothing on a level field with a few buildings,
        whose returns fly at the site's own height."""
        n, e = state["north_m"], state["east_m"]
        distance = hypot(n, e)
        if distance < 1. or (self.terrain is None and self.building_cells is None and self.surroundings is None):
            return 0.
        reach = self.profile.get("collision_radius_m", self.profile["rotor_span_m"] / 2) + 6.
        highest = 0.
        steps = max(1, ceil(distance / 10.))
        for k in range(steps + 1):
            pn, pe = n * (1 - k / steps), e * (1 - k / steps)
            ground = self._ground_rise(pn, pe)
            # A coarse cell is useful for return clearance, never as a wall
            # at an aircraft's exact position. Contact uses surveyed polygons.
            roof_height = self.surroundings.roof(pn, pe, reach) if self.surroundings else 0.
            highest = max(highest, ground + roof_height)
            for roof, n0, n1, e0, e1 in self._buildings_near(pn - reach, pn + reach, pe - reach, pe + reach):
                if (n0 - reach <= pn <= n1 + reach and e0 - reach <= pe <= e1 + reach
                        and (contains(roof["footprint"], pn, pe) or distance_to_edge(roof["footprint"], pn, pe) < reach)):
                    highest = max(highest, self.roof_tops[id(roof)])
        if self.free_flight and highest > 0 and highest + RETURN_MARGIN_M > self.ceiling_m:
            raise ValueError("직선 복귀에 필요한 높이가 비행 고도 한도를 넘습니다. 다른 위치에서 복귀를 시도하세요.")
        return min(self.ceiling_m, highest + RETURN_MARGIN_M) if highest > 0 else 0.

    def _check_ground(self, state):
        """Ground that stands well above the flight's level ground is flown into like a wall (a hillside)."""
        if (self.terrain is None and self.surroundings is None) or self.phase == "collision":
            return
        if state["altitude_m"] < self._ground_rise(state["north_m"], state["east_m"]) - GROUND_RIDE_M - 1.:
            self.phase = "collision"
            self.obstacle = "지면"
            self.clear_input()
            self._event("collision", obstacle=self.obstacle, time_s=state["time_s"])

    def _photo_ready(self, state):
        if self.scenario["id"] != "photo" or self.mission_complete or state["grounded"] or state.get("obstacle", self.obstacle):
            return False
        point, subject = self.scenario["waypoints"][0], self.scenario["subject"]
        if hypot(point["north_m"] - state["north_m"], point["east_m"] - state["east_m"]) > 15:
            return False
        if abs(point["altitude_m"] - state["altitude_m"]) > 12:
            return False
        n = subject["north_m"] - state["north_m"]
        e = subject["east_m"] - state["east_m"]
        heading_error = (degrees(atan2(e, n)) - state["heading_deg"] + 180) % 360 - 180
        pitch_error = degrees(atan2(subject["height_m"] - state["altitude_m"], hypot(n, e))) - state.get("gimbal_deg", self.gimbal_deg)
        return abs(heading_error) <= 24 and abs(pitch_error) <= 17

    def _complete(self):
        if not self.mission_complete:
            self.mission_complete = True
            self.mission_index = len(self.scenario["waypoints"])
            self._event("mission_complete", scenario=self.scenario["id"], time_s=self.runtime.observe()["time_s"])

    def _check_mission(self, state):
        if self.mission_complete or self.obstacle:
            return
        mission = self.scenario["id"]
        if mission == "course":
            target = self.scenario["waypoints"][self.mission_index]
            if (hypot(target["north_m"] - state["north_m"], target["east_m"] - state["east_m"]) <= 8
                    and abs(target["altitude_m"] - state["altitude_m"]) <= 6):
                self.mission_index += 1
                self._event("waypoint", index=self.mission_index, time_s=state["time_s"])
                if self.mission_index >= len(self.scenario["waypoints"]):
                    self._complete()
        elif mission == "precision":
            distance = hypot(state["north_m"], state["east_m"])
            self.precision_outbound |= distance >= 35 and state["altitude_m"] >= 5
            if self.precision_outbound and distance <= 2.5 and state["grounded"]:
                self._complete()

    def step(self, elapsed_s):
        previous = self.runtime.observe()
        if self.paused or self.phase == "collision":
            return self.snapshot(previous)
        command = self._guidance(previous)
        state = self._advance(command, elapsed_s)
        if "battery_pct" in state:
            self.battery_pct = state["battery_pct"]
        elif any(state["rotors_rpm"]):
            intensity = .74 + .40 * hypot(command[0], command[1]) / self.profile["speed_mps"] + .12 * abs(command[2])
            self.battery_pct = max(0., self.battery_pct - elapsed_s * 100 * intensity / (self.profile["endurance_minutes"] * 60))
        if not state["grounded"]:
            self._check_buildings(state, previous)
            self._check_ground(state)
            if self.phase == "flying" and self.battery_pct <= 4 and self.allow_battery_autoland:
                self._request_hover()
                self.phase = "landing"
        elif self.phase in {"flying", "landing", "return_descend"}:
            self._request_hover()
            self.phase = "ready"
            self.clear_input()
        self._check_mission(state)
        if state["time_s"] >= self.last_log + .2:
            self.last_log = state["time_s"]
            self._event("flight_sample", phase=self.phase, **state)
        return self.snapshot(state)

    def _advance(self, command, elapsed_s):
        return self.runtime.step(*command, elapsed_s)

    def snapshot(self, state=None):
        state = dict(self.runtime.observe() if state is None else state)
        if self.surroundings is not None or (self.terrain and self.site.get("ground") == "terrain"):
            state["terrain_rise_m"] = self._terrain_rise(state["north_m"], state["east_m"])
        if self.allow_live_wind and hasattr(self.runtime, "wind_ned_mps"):
            base = self.runtime.wind_ned_mps
            local = getattr(self.runtime, "local_wind_ned_mps", base)
            state["wind"] = wind_reading(local)
            if hasattr(self.runtime, "wind_profile"):
                state["wind"]["kind"] = self.runtime.wind_profile
                if self.profile.get("wind_profiles"):
                    state["wind_target"] = dict(wind_reading(base), kind=self.runtime.wind_profile)
            state["live_wind"] = self.can_change_wind()
        surfaces = state.get("surfaces_deg")
        if surfaces and self.profile.get("control_surfaces"):
            # The KP2 Mini is the field aircraft drawn with separate panels: they follow the flight model's surfaces.
            wind = getattr(self.runtime, "wind_ned_mps", (0., 0., 0.))
            airspeed = hypot(state["north_mps"] - wind[0], state["east_mps"] - wind[1], state["climb_mps"] + wind[2])
            state["surface_deg"] = kp2c_field_panels(surfaces, airspeed, self.profile["wing_speed_mps"])
        state.update(mode=self.mode, phase=self.phase, paused=self.paused,
                     playback_requested=self.playback_speed,
                     battery_pct=round(self.battery_pct, 2), gimbal_deg=self.gimbal_deg,
                     cruise_requested=self.cruise_requested,
                     distance_m=hypot(state["north_m"], state["east_m"]), obstacle=self.obstacle,
                     photos=self.photos, recording=self.recording,
                     mission={"index": self.mission_index, "complete": self.mission_complete,
                              "photo_ready": self._photo_ready(state), "precision_outbound": self.precision_outbound})
        return state

    def close(self, error=None, *, status="completed"):
        try:
            self.runtime.close()
        finally:
            if self.logger:
                self.logger.finish("failed" if error else status, error)
