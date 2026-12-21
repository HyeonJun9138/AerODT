"""Fly the mapped road centreline in launch-local metres using the native quad."""

from dataclasses import dataclass, replace
from bisect import bisect_right
from itertools import accumulate, pairwise
import json
from math import atan2, degrees, dist, hypot, isfinite, radians

from foundation.geodesy import from_ecef, to_ecef, velocity_ecef
from .flight import DroneFlight, PilotInput, clamp
from .flight_forecast import FlightForecast, FlightResponse, PilotLayer
from .scenarios import contains, distance_to_edge

# Flown by hand over the streets it goes no faster than the course is flown.
HAND_SPEED_MPS = 6.


@dataclass(frozen=True)
class CampusCourse:
    key: str
    label: str
    label_en: str
    cruise_height_m: float
    launch_ne_m: tuple
    points: tuple
    chainage: tuple
    road_reference_m: float
    low_observation_height_m: float | None = None
    traffic_profile: str | None = None
    landing: dict | None = None
    high_observation_height_m: float | None = None

    def at_observation_level(self, level):
        if level == "standard":
            return self
        if level == "low" and self.low_observation_height_m is not None:
            return replace(self, cruise_height_m=self.low_observation_height_m)
        if level == "high" and self.high_observation_height_m is not None:
            return replace(self, cruise_height_m=self.high_observation_height_m)
        raise ValueError("Unsupported campus observation level")

    @property
    def heading_deg(self):
        north, east = self.points[1]
        return degrees(atan2(east, north)) % 360

    def description(self):
        return dict(id=self.key, label=self.label, label_en=self.label_en,
                    launch_ne_m=self.launch_ne_m, heading_deg=self.heading_deg,
                    length_m=self.chainage[-1], road_reference_m=self.road_reference_m, cruise_height_m=self.cruise_height_m,
                    **({"low_observation_height_m": self.low_observation_height_m} if self.low_observation_height_m else {}),
                    **({"high_observation_height_m": self.high_observation_height_m} if self.high_observation_height_m else {}),
                    **({"traffic_profile": self.traffic_profile} if self.traffic_profile else {}),
                    **({"landing": self.landing} if self.landing else {}))


def clearance_course(points,chainage,offsets):
    """Move only the surveyed section of a simulated route across the road, in metres to the right."""
    if not offsets:return points,chainage
    marks=[s for s,_ in offsets]
    if (marks!=sorted(set(marks)) or not 0<marks[0]<marks[-1]<chainage[-1]
            or offsets[0][1]!=0 or offsets[-1][1]!=0):
        raise ValueError("Invalid campus clearance profile")
    adjusted=[]
    for s in sorted(set(chainage)|set(marks)):
        i=min(len(points)-2,bisect_right(chainage,s)-1)
        length=chainage[i+1]-chainage[i];dn,de=((v-u)/length for u,v in zip(points[i],points[i+1]))
        f=s-chainage[i];n=points[i][0]+dn*f;e=points[i][1]+de*f
        k=bisect_right(marks,s)-1
        if 0<=k<len(offsets)-1:
            a,x=offsets[k];b,y=offsets[k+1];shift=x+(y-x)*(s-a)/(b-a)
            n-=de*shift;e+=dn*shift
        adjusted.append((n,e))
    return tuple(adjusted),tuple(accumulate((dist(a,b) for a,b in pairwise(adjusted)),initial=0.))


def validate_landing_layout(layout, site, launch):
    area, pads = layout["area"], layout["pads"]
    n, e, radius = area["north_m"], area["east_m"], area["radius_m"]
    if not all(isfinite(x) for x in (n, e, radius)) or radius <= 0:
        raise ValueError("Invalid campus landing area")
    center = (launch[0] + n, launch[1] + e)
    if not any(contains(p["points"], *center) and distance_to_edge(p["points"], *center) > radius
               for p in site["paved"]):
        raise ValueError("Campus landing area must fit on surveyed pavement")
    if len(pads) != 2 or {pad["symbol"] for pad in pads} != {"H", "V"}:
        raise ValueError("Campus landing requires one H and one V marking")
    for pad in pads:
        x, y, side, heading = (pad[k] for k in ("north_m", "east_m", "side_m", "heading_deg"))
        if (not all(isfinite(v) for v in (x, y, side, heading)) or side <= 0 or not 0 <= heading < 360
                or hypot(x - n, y - e) + side / (2 ** .5) > radius):
            raise ValueError("Invalid campus landing marking")


def campus_courses(fields):
    site = json.loads((fields / "konkuk_campus.json").read_text(encoding="utf8"))
    definitions = json.loads((fields / "konkuk_observation_courses.json").read_text(encoding="utf8"))
    if definitions["site_id"] != site["id"]:
        raise ValueError("Campus course and site do not match")
    ways = {path["osm"]: path["points"] for path in site["paths"]}
    courses = {}
    for key, spec in definitions["courses"].items():
        if ("camera_track_ne_m" in spec) == ("spans" in spec):
            raise ValueError(f"Choose one source of campus course coordinates in {key}")
        line = list(spec.get("camera_track_ne_m", ()))
        for way, first, last in spec.get("spans", ()):
            source = ways[way]
            if not (0 <= first < len(source) and 0 <= last < len(source)) or first == last:
                raise ValueError(f"Invalid way span in {key}: {way}")
            step = 1 if last > first else -1
            section = [source[i] for i in range(first, last + step, step)]
            if line and line[-1] != section[0]:
                raise ValueError(f"Disconnected campus course: {key}")
            line.extend(section[1:] if line else section)
        if len(line) < 2 or any(len(p) != 2 or not all(isfinite(x) for x in p) for p in line):
            raise ValueError(f"Invalid campus coordinates in {key}")
        if spec["return_along_path"]:
            line.extend(line[-2::-1])
        landing = spec.get("landing")
        if landing is None and line[0] != line[-1]:
            raise ValueError(f"Open campus course: {key}")
        n0, e0 = line[0]
        if landing is not None:
            validate_landing_layout(landing, site, (n0, e0))
        points = tuple((n - n0, e - e0) for n, e in line)
        lengths = [dist(a, b) for a, b in pairwise(points)]
        if not all(lengths):
            raise ValueError(f"Empty segment in {key}")
        original=tuple(accumulate(lengths,initial=0.))
        points,chainage=clearance_course(points,original,spec.get("lateral_clearance_m"))
        if landing is not None and "approach_height_m" in landing:
            height = landing["approach_height_m"]
            if (not 0 < height < spec["cruise_height_m"] or len(points) < 3
                    or points[0] == points[-1] or chainage[-1] - chainage[-2] <= 10):
                raise ValueError(f"Invalid high campus approach: {key}")
            entry, hold = points[-2:]
            landing = dict(landing,
                           approach_entry=dict(north_m=entry[0], east_m=entry[1], altitude_m=spec["cruise_height_m"]),
                           visual_hold=dict(north_m=hold[0], east_m=hold[1], altitude_m=height))
        high = spec.get("high_observation_height_m")
        if high is not None and (landing is not None or not isfinite(high) or high <= spec["cruise_height_m"]):
            raise ValueError(f"Invalid high observation level: {key}")
        courses[key] = CampusCourse(key, spec["label"], spec["label_en"], spec["cruise_height_m"],
                                    (n0, e0), points, chainage, original[-1], spec.get("low_observation_height_m"),
                                    spec.get("traffic_profile"), landing, high)
    return site, courses


def launch_site(site, course):
    north, east = course.launch_ne_m
    origin = site["origin"]
    lat, lon = origin["latitude"], origin["longitude"]
    base = to_ecef(lat, lon, origin["height_m"])
    offset = velocity_ecef(lat, lon, degrees(atan2(east, north)), hypot(north, east), 0.)
    lat, lon, height = from_ecef(tuple(a + b for a, b in zip(base, offset)))
    local_origin = dict(origin, latitude=lat, longitude=lon, height_m=height,
                        orthometric_height_m=origin["orthometric_height_m"] + height - origin["height_m"])
    buildings = [dict(b, footprint=[[n - north, e - east] for n, e in b["footprint"]])
                 for b in site["buildings"]]
    return dict(site, origin=local_origin, buildings=buildings)


class CampusObservationFlight(DroneFlight):
    allow_live_wind = False

    # The forecast: where the command in hand takes the flight over the next seconds, said every quarter second of
    # them and made anew every tenth of a second of flight.
    FORECAST_S, FORECAST_INTERVAL_S, FORECAST_EVERY_S = 5., .25, .1

    def __init__(self, *args, course, traffic=None, wind_ned_mps=(0., 0., 0.), **kwargs):
        super().__init__(*args, fixed_area=True, **kwargs)
        self.course = course
        self.traffic = traffic
        # The wind the airframe flies in, as it is said to the page: its speed and the bearing it blows from.
        north, east = wind_ned_mps[0], wind_ned_mps[1]
        self.wind = dict(speed_mps=round(hypot(north, east), 2), from_deg=round(degrees(atan2(-east, -north)) % 360, 1))
        # The airframe's response model (flight_forecast.py), where one was fitted for it, and the pilot layer
        # followed beside the airframe so that a forecast starts from the command it really has in hand.
        response = FlightResponse.of(self.profile.get("id"))
        self.forecast = FlightForecast(response, wind_ned_mps) if response else None
        self.pilot_layer = PilotLayer(response, radians(self.runtime.observe()["heading_deg"])) if response else None
        self.command = (0., 0., 0., 0.)
        self.before = None
        self.forecast_path, self.forecast_at, self.forecast_from, self.forecast_hazard = None, None, None, None
        self.forecasting = True
        self.imu_samples = ()
        self.segment = 0
        self.lap = 1
        self.travel_m = self.travel_3d_m = self.progress_m = self.cross_track_m = 0.
        self.manual = self.at_end = False
        # Flown by hand from the start (start_airborne): the course is never flown for it.
        self.direct = False

    def action(self, action, value=None):
        super().action(action, value)
        if action == "takeoff":
            state = self.runtime.observe()
            self.manual = self.direct or hypot(state["north_m"], state["east_m"]) > 1.5
            self.at_end = False
            self.segment = 0
            self.lap = 1
            self.travel_m = self.travel_3d_m = self.progress_m = self.cross_track_m = 0.

    def start_airborne(self):
        """Begin in a hover at the course height over the launch point, the pilot's to fly from the first state.

        The takeoff and the climb are flown here, before anything is sent. Road traffic runs on the flight's
        clock, so it has simply been going for those few seconds.
        """
        self.direct = True
        self.action("takeoff")
        target = self.course.cruise_height_m
        # Nothing is shown of this climb: no forecast is made for it.
        self.forecasting = False
        try:
            for _ in range(int(60 / .04)):
                state = self.runtime.observe()
                if self.phase == "flying":
                    error = target - state["altitude_m"]
                    if abs(error) < .08 and abs(state["climb_mps"]) < .12:
                        break
                    self.controls = PilotInput(climb=clamp(error * .9, -1., 1.))
                self.step(.04)
            else:
                raise RuntimeError("기체가 시작 고도에 오르지 못했습니다.")
        finally:
            self.forecasting = True
        self.clear_input()
        self._event("campus_manual", course=self.course.key, time_s=self.runtime.observe()["time_s"], airborne=True)

    def set_input(self, axes):
        super().set_input(axes)
        if not self.manual and any(vars(self.controls).values()):
            self.manual = True
            self._event("campus_manual", course=self.course.key, time_s=self.runtime.observe()["time_s"])

    def _project(self, n, e, segment=None):
        segment = self.segment if segment is None else segment
        a, b = self.course.points[segment:segment + 2]
        length = self.course.chainage[segment + 1] - self.course.chainage[segment]
        along = clamp(((n - a[0]) * (b[0] - a[0]) + (e - a[1]) * (b[1] - a[1])) / length, 0., length)
        nearest = (a[0] + along * (b[0] - a[0]) / length, a[1] + along * (b[1] - a[1]) / length)
        return self.course.chainage[segment] + along, hypot(n - nearest[0], e - nearest[1])

    def _pilot_velocity(self, state, **options):
        if self.manual:
            north, east, climb, yaw = super()._pilot_velocity(state, **options)
            speed = hypot(north, east)
            if self.direct and speed > HAND_SPEED_MPS:
                north, east = north * HAND_SPEED_MPS / speed, east * HAND_SPEED_MPS / speed
            return north, east, climb, yaw
        command, self.segment, lapped, ended = self._course_velocity(state, self.segment, self.progress_m)
        if lapped:
            self.lap += 1
        if ended:
            self.at_end = True
            self.phase = "landing"
        return command

    def _course_velocity(self, state, segment, progress_m):
        """The course's velocity command at a state on its `segment`, with the segment it is then on, whether a lap
        was closed and whether the course has ended. Nothing of the flight is changed: the forecast asks it too."""
        n, e, h = state["north_m"], state["east_m"], state["altitude_m"]
        climb = clamp(self.course.cruise_height_m - h, -1.6, 2.2)
        if segment == 0 and progress_m < 1 and h < self.course.cruise_height_m - .7:
            return (clamp(-n, -1, 1), clamp(-e, -1, 1), climb, 0.), segment, False, False
        a, b = self.course.points[segment:segment + 2]
        remaining = hypot(b[0] - n, b[1] - e)
        last = segment + 2 == len(self.course.points)
        repeat = last and self.course.traffic_profile == "lakeside" and self.battery_pct > 15
        lapped = False
        if remaining < (.4 if last and not repeat else .8):
            if not last or repeat:
                segment, lapped = (0, True) if repeat else (segment + 1, False)
                a, b = self.course.points[segment:segment + 2]
                remaining = hypot(b[0] - n, b[1] - e)
            elif hypot(state["north_mps"], state["east_mps"]) < .35:
                return (0., 0., 0., 0.), segment, False, True
        return self._follow_segment(state, climb, remaining, segment), segment, lapped, False

    def _follow_segment(self, state, climb, remaining, segment=None):
        segment = self.segment if segment is None else segment
        n, e = state["north_m"], state["east_m"]
        a, b = self.course.points[segment:segment + 2]
        along, _ = self._project(n, e, segment)
        length = self.course.chainage[segment + 1] - self.course.chainage[segment]
        fraction = min(1., (along - self.course.chainage[segment] + 5.) / length)
        delta_n, delta_e = a[0] + fraction * (b[0] - a[0]) - n, a[1] + fraction * (b[1] - a[1]) - e
        speed = min(6., remaining * .9, 1.25 * hypot(delta_n, delta_e))
        scale = speed / max(.001, hypot(delta_n, delta_e))
        bearing = degrees(atan2(b[1] - a[1], b[0] - a[0]))
        yaw = clamp(((bearing - state["heading_deg"] + 180) % 360 - 180) * .9, -45., 45.)
        return delta_n * scale, delta_e * scale, climb, yaw

    def step(self, elapsed_s):
        previous = self.runtime.observe()
        if self.direct and self.phase == "ready" and self.controls.climb > 0 and not self.paused and self.battery_pct >= 8:
            # Set down by hand, it lifts off again on the climb key, the same flight going on.
            held = self.controls
            super().action("takeoff")
            self.controls = held
        state = super().step(elapsed_s)
        if self.traffic:
            # The shore column stands while the aircraft is still low over its lane (campus_street_traffic.py).
            self.traffic.follow(state)
        delta = hypot(state["north_m"] - previous["north_m"], state["east_m"] - previous["east_m"])
        self.travel_m += delta
        self.travel_3d_m += hypot(delta, state["altitude_m"] - previous["altitude_m"])
        self.progress_m, self.cross_track_m = self._project(state["north_m"], state["east_m"])
        state["urban_course"] = self._course_state(state)
        if state["time_s"] != previous["time_s"] and self.last_log == state["time_s"]:
            self._event("course_sample", time_s=state["time_s"], **state["urban_course"])
        return state

    def _course_state(self, state):
        return dict(id=self.course.key, segment=self.segment, planned_m=self.course.chainage[-1],road_reference_m=self.course.road_reference_m,
                    progress_m=self.progress_m, horizontal_m=self.travel_m, spatial_m=self.travel_3d_m,
                    cross_track_m=self.cross_track_m, manual=self.manual,
                    complete=self.at_end and not self.manual and state["grounded"],
                    **({"lap": self.lap} if self.course.traffic_profile == "lakeside" else {}))

    def _advance(self, command, elapsed_s):
        before = self.runtime.observe()
        state, self.imu_samples = self.runtime.step_camera_imu(command, elapsed_s)
        self.command, self.before = command, before
        if self.pilot_layer:
            self.pilot_layer.follow(command, before, state)
        return state

    def _forecast_command(self, state, memo):
        """The velocity command the flight would give at a forecast state: its guidance as it stands, asked without
        changing the flight (`memo` carries the phase and the course segment the forecast has reached)."""
        phase = memo["phase"]
        if phase == "takeoff":
            target = self.profile.get("takeoff_height_m", 4.6 if self.profile.get("cruise_supported") else 2.4)
            if state["altitude_m"] < target:
                return 0., 0., clamp((target + .4 - state["altitude_m"]) * 1.25, .45, 2.1), 0.
            memo["phase"] = phase = "flying"
        if phase == "landing":
            if hypot(state["north_mps"], state["east_mps"]) > .35:
                return 0., 0., 0., 0.
            return 0., 0., -clamp(state["altitude_m"] * .6, .25, 1.4), 0.
        if phase != "flying":
            return 0., 0., 0., 0.
        if self.manual:
            # A stick held is held: it turns with the forecast heading.
            return self._pilot_velocity(state)
        progress, _ = self._project(state["north_m"], state["east_m"], memo["segment"])
        command, memo["segment"], _, ended = self._course_velocity(state, memo["segment"], progress)
        if ended:
            memo["phase"] = "landing"
        return command

    def _forecast(self, state):
        """Where the command in hand takes the flight (flight_forecast.py), made anew every FORECAST_EVERY_S of
        flight; None on the ground, after a collision or for an airframe without a fitted response."""
        if (not self.forecast or not self.forecasting or self.before is None or state["grounded"]
                or self.phase in ("ready", "collision")):
            self.forecast_path = self.forecast_at = None
            return None
        due = self.forecast_at is None or state["time_s"] - self.forecast_at >= self.FORECAST_EVERY_S - 1e-9
        if due and not self.paused and state["time_s"] > self.before["time_s"]:
            memo = dict(phase=self.phase, segment=self.segment)
            self.forecast_path = self.forecast.path(
                state, lambda forecast_state: self._forecast_command(forecast_state, memo), previous=self.before,
                pilot=self.pilot_layer, horizon_s=self.FORECAST_S, interval_s=self.FORECAST_INTERVAL_S)
            self.forecast_at, self.forecast_from = state["time_s"], round(state["altitude_m"], 2)
            # Where the path first meets a building it ends: the airframe would strike it there.
            self.forecast_hazard = None
            for index, (north, east, altitude, _) in enumerate(self.forecast_path):
                obstacle = self._obstacle_at(north, east, altitude)
                if obstacle:
                    self.forecast_hazard = dict(seconds=round((index + 1) * self.FORECAST_INTERVAL_S, 2), obstacle=obstacle)
                    del self.forecast_path[index + 1:]
                    break
        if self.forecast_path is None:
            return None
        # When it was made and the height the flight then had, the seconds between its points, and the points as
        # [north_m, east_m, altitude_m, heading_deg]; `hazard` where the path ends at a building.
        return dict(time_s=self.forecast_at, altitude_m=self.forecast_from, interval_s=self.FORECAST_INTERVAL_S,
                    points=self.forecast_path, **({"hazard": self.forecast_hazard} if self.forecast_hazard else {}))

    def snapshot(self, state=None):
        snapshot = super().snapshot(state)
        snapshot["urban_course"] = self._course_state(snapshot)
        snapshot["camera_imu"] = () if self.paused or self.phase == "collision" else self.imu_samples
        snapshot["wind"] = self.wind
        forecast = self._forecast(snapshot)
        if forecast:
            snapshot["forecast"] = forecast
        if self.traffic:
            snapshot["urban_actors"] = self.traffic.sample(snapshot["time_s"])
        return snapshot
