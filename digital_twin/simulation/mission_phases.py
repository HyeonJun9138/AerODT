"""Mission Model: one flight's task sequence as geometry and time.

A `Phase` is one stretch of a flight (taxi, climb, cruise, hold, landing, ...)
with its path in absolute metres and its duration; a `Route` is the ordered
phases between two stands. They were defined inside the day engine until
2026-11-18 and moved here unchanged, so that a role (the PSU's arrival
allocation) can build a route without importing the engine. The engine
re-exports both names.
"""
import math
from bisect import bisect_left

from digital_twin.model_library import flight_plan, ground_motion


def _bearing(a, b):
    """Degrees clockwise from north, from (lat, lon) `a` to `b`."""
    lat1, lat2 = math.radians(a[0]), math.radians(b[0])
    delta = math.radians(b[1] - a[1])
    y = math.sin(delta) * math.cos(lat2)
    x = math.cos(lat1) * math.sin(lat2) - math.sin(lat1) * math.cos(lat2) * math.cos(delta)
    return (math.degrees(math.atan2(y, x)) + 360.0) % 360.0


class Phase:
    """One stretch of a flight: a path in absolute metres, and how long it takes.

    The path is `[(lat, lon, altitude_m), ...]` with the altitude already
    resolved, plus the running distance to each point so a position at a moment
    is a lookup rather than a walk from the start.
    """

    __slots__ = ("stage", "label", "points", "marks", "distance_m", "duration_s", "speed_mps", "detail",
                 "_ground_projection", "_leg_etas")

    def __init__(self, stage, label, points, duration_s, speed_mps=0.0, detail=None):
        self.stage, self.label, self.detail = stage, label, detail or {}
        self.points = points
        self.marks = [0.0]
        total = 0.0
        for first, second in zip(points, points[1:]):
            total += flight_plan.haversine_m((first[0], first[1]), (second[0], second[1]))
            self.marks.append(total)
        self.distance_m = total
        self.duration_s = max(0.0, float(duration_s))
        self.speed_mps = float(speed_mps)
        self._ground_projection = self._leg_etas = None

    def at(self, elapsed):
        """(lat, lon, altitude_m, heading_deg) this far into the phase."""
        points = self.points
        if len(points) == 1:
            point = points[0]
            return point[0], point[1], point[2], None
        fraction = 0.0 if self.duration_s <= 0 else min(1.0, max(0.0, elapsed / self.duration_s))
        profile = self.detail.get("ground_motion")
        if profile:
            fraction, _ = ground_motion.at(profile, elapsed)
        return self.at_fraction(fraction, elapsed)

    def at_fraction(self, fraction, elapsed=0.0):
        points = self.points
        profile = self.detail.get('ground_motion')
        if len(points) == 1:
            return (*points[0], None)
        wanted = self.distance_m * fraction
        # A vertical or hovering phase covers no ground: the height moves instead.
        if self.distance_m <= 0.0:
            first, last = points[0], points[-1]
            altitude = first[2] + (last[2] - first[2]) * fraction
            return first[0], first[1], altitude, None
        # The first mark at or past the wanted distance, or the last segment.
        # Marks never decrease, so this is the walk it replaces, done in log
        # time: a taxi phase has a few hundred of them and asks every step.
        index = bisect_left(self.marks, wanted, 1, len(self.marks) - 1)
        start, end = points[index - 1], points[index]
        span = self.marks[index] - self.marks[index - 1]
        share = 0.0 if span <= 0 else (wanted - self.marks[index - 1]) / span
        return (start[0] + (end[0] - start[0]) * share,
                start[1] + (end[1] - start[1]) * share,
                start[2] + (end[2] - start[2]) * share,
                ground_motion.heading_at(profile, fraction, elapsed) if profile else
                _bearing((start[0], start[1]), (end[0], end[1])))


# How close to the corridor's end, walking the route, counts as "near the
# queue entry": the pilot asks PSU for a sequence from here at the latest.
QUEUE_ENTRY_NEAR_M = 1500.0


class Route:
    """A flight's geometry, built once and shared by everything that flies it."""

    __slots__ = ("key", "phases", "descent_index", "landing_index", "arrival", "departure",
                 "distance_m", "duration_s", "direct", "boarding", "alighting",
                 "terminal_scope", "flight_model")

    def __init__(self, key, phases, arrival, departure, flight_model=None):
        self.key, self.phases, self.arrival, self.departure = key, phases, arrival, departure
        self.flight_model = flight_model
        self.terminal_scope = None
        # The walk to and from the aircraft, as the plan drew it. Geometry and
        # timing both, so the day can replay it without building anything.
        self.boarding = self.alighting = None
        self.landing_index = next((index for index, phase in enumerate(phases) if phase.stage == "landing"), None)
        # The corridor the aircraft would leave to hold: the last airborne phase
        # before the vertical landing.
        self.descent_index = next((index for index in range(len(phases) - 1, -1, -1)
                                   if phases[index].stage in ("descent", "cruise", "climb")), None)
        self.distance_m = sum(phase.distance_m for phase in phases)
        self.duration_s = sum(phase.duration_s for phase in phases)
        # Set by the builder: a corridor made up because nothing joined the decks.
        self.direct = False

    def elapsed_at(self, index, elapsed):
        """Seconds into the flight, counting the phases already flown.

        A hold is inserted into the route as it is granted, so this counts the
        wait as part of the flight — which is what it is. The share it gives is
        against the route as it now stands, not as it was first built.
        """
        index = max(0, min(index, len(self.phases)))
        return sum(phase.duration_s for phase in self.phases[:index]) + max(0.0, float(elapsed))

    def share_at(self, index, elapsed):
        """How far through the flight, 0 at the stand and 1 on the far stand."""
        if self.duration_s <= 0:
            return 1.0 if index >= len(self.phases) else 0.0
        return min(1.0, max(0.0, self.elapsed_at(index, elapsed) / self.duration_s))

    def remaining_to_touchdown(self, index, elapsed):
        """Seconds from here to the wheels being on the pad."""
        if self.landing_index is None or index > self.landing_index:
            return 0.0
        total = max(0.0, self.phases[index].duration_s - elapsed)
        for phase in self.phases[index + 1:self.landing_index + 1]:
            total += phase.duration_s
        return total
