"""Fly the mapped road centreline in launch-local metres using the native quad.

The flight is C++ (include/aerodt/solutions/aam/flight_simulation/campus_observation_flight.hpp). The courses are read here.
"""

from dataclasses import dataclass, replace
from itertools import accumulate, pairwise
import json
from math import atan2, degrees, dist, hypot, isfinite

from foundation.geodesy import from_ecef, to_ecef, velocity_ecef
from foundation.native import load
from .flight_forecast import FlightResponse

_native = load("campus_observation")
# Moves only the surveyed section of a course across the road, in metres to the right.
clearance_course = _native.clearance_course
validate_landing_layout = _native.validate_landing_layout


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


class CampusObservationFlight(_native.CampusObservationFlight):
    """With the response fitted for its airframe, where there is one (flight_forecast.py)."""

    def __init__(self, runtime, site, profile, scenario, **options):
        super().__init__(runtime, site, profile, scenario, response=FlightResponse.of(profile.get("id")), **options)
