"""Adjust a simulated air route against local building heights in its flown lane."""

from functools import lru_cache
from math import ceil, cos, floor, inf, isfinite, log, radians

from digital_twin.model_library import flight_plan, scheduled_route
from digital_twin.model_library.flight_plan import haversine_m
from digital_twin.simulation.mission_phases import Phase

ROOF_MARGIN_M = 30.
TRACKING_MARGIN_M = 15.
SAMPLE_M = 50.
# Sample finely even along a long straight; hand the pilot only needed changes
# of slope, well separated compared to its normal 150 m waypoint capture.
PROFILE_SPAN_M = 500.
CLIMB_SLOPE = .05
DESCENT_SLOPE = .06
PAD_RADIUS_M = 15.
DEM_POSTS_PER_DEGREE = 3600


def deck_height(layout, ground_height):
    """Platform altitude from the same footprint samples as the actual flight."""
    frame = layout.get("frame") or {}
    platform = layout.get("platform") or {}
    reference = layout.get("ground_reference", "highest")
    if reference == "manual":
        ground = float(frame.get("altitude_m") or 0.0)
    else:
        points = [(0.0, 0.0)]
        corners = platform.get("corners_m") or []
        if len(corners) == 4:
            a, b, _, d = corners
            points += [(a[0]+i/4*(b[0]-a[0])+j/4*(d[0]-a[0]),
                        a[1]+i/4*(b[1]-a[1])+j/4*(d[1]-a[1])) for i in range(5) for j in range(5)]
        points += [x["center_m"] for x in [*layout.get("fatos", ()), *layout.get("gates", ())]]
        heights = [ground_height(*flight_plan._local_to_global(frame, *point), 0.0)
                   for point in points]
        ground = min(heights) if reference == "lowest" else (
            sum(heights) / len(heights) if reference == "mean" else max(heights))
    height = ground + float(platform.get("height_m") or 0.0)
    return height


def sample_height(elevation, latitude, longitude, fallback):
    """Metres above the ellipsoid under a point, or the fallback.

    The elevation source answers either a number or a (height, coverage)
    pair — the local terrain package uses the pair to say how much of the
    point it actually covers, and a weight of zero means it has no data
    there. Either shape is accepted, and no coverage falls back rather than
    putting a corridor at sea level over a hill.
    """
    if elevation is None:
        return fallback
    try:
        sampled = elevation(longitude, latitude)
    except Exception:  # An optional terrain package must never stop the day.
        return fallback
    if isinstance(sampled, (tuple, list)):
        if len(sampled) < 2 or not sampled[1]:
            return fallback
        sampled = sampled[0]
    try:
        height = float(sampled)
    except (TypeError, ValueError):
        return fallback
    return height if isfinite(height) else fallback


def resolve_height(altitude, datum, latitude, longitude, decks, deck_at, ground_height):
    """A planned height against its datum, as metres above the ellipsoid."""
    if datum == flight_plan.MSL:
        return float(altitude)
    if isinstance(datum, str) and datum.startswith("deck:"):
        return deck_at(datum.split(":", 1)[1]) + float(altitude)
    return ground_height(latitude, longitude, decks) + float(altitude)


def vertical_landing_s(height, rate):
    # Integrate RoutePilot's final commanded sink rate, clamp(0.25*h, 0.18, rate),
    # followed by its two seconds of observed contact. No recorded landing is used.
    cap, floor = rate / .25, min(rate, .18) / .25
    flare = min(height, cap)
    final = (height - flare) / rate + min(flare, floor) / (.25 * floor) + 2.
    if flare > floor:
        final += log(flare / floor) / .25
    return final


def projected_phases(plan, supplied, decks, resolve, clearance, deck_at, origin, destination):
    """Use the supplied lane and terrain protection before timing either end."""
    phases = []
    for leg in plan["legs"]:
        if leg["stage"] == "charge":
            continue  # The turnaround is the schedule's business, not the plan's.
        points = [(point[1], point[0], resolve(point[2], point[3], point[1], point[0], decks))
                  for point in leg["path"]]
        offset = 0.0
        if leg["stage"] == "cruise":
            widths = [float(link.get("width_m") or 300.0) for link in (supplied or {}).get("links", ()) if link.get("segment") == "F"]
            offset = min(scheduled_route.RIGHT_OFFSET_M, min(widths, default=300.0)/4)
            points = scheduled_route.right_cruise(points, offset)
        speed, duration = leg["speed_mps"], leg["duration_s"]
        phases.append(Phase(leg["stage"], leg["name"], points, duration, speed or leg["speed_mps"],
                            {"segment": leg.get("segment"), "right_offset_m": offset,
                             "right_room_m": max(0.0, min(widths, default=300.0)/2-offset-20.0) if leg["stage"] == "cruise" else 0.0,
                             "supplied_waypoints": leg.get("waypoints", []),
                             "taxi_nodes": leg.get("taxi_nodes", []),
                             # Where the rotors point through this stage, so
                             # a flight nobody is measuring still reports the
                             # mode it is being flown in.
                             "tilt": (leg.get("tilt_start_deg", 0.0), leg.get("tilt_end_deg", 0.0)),
                             "ground_motion": leg.get("ground_motion")}))
    if clearance is not None:
        pad_ground = {stage: deck_at(port) - plan[end]['deck_height_m']
                      for stage, port, end in (('takeoff', origin, 'departure'),
                                              ('landing', destination, 'arrival'))}
        phases = clearance.protect(phases, sum(pad_ground.values()) / 2., pad_ground)
    return phases


def _interpolate(a, b, fraction):
    return tuple(x + (y - x) * fraction for x, y in zip(a, b))


class RouteClearance:
    def __init__(self, obstacles, ground_height, capture_m, *, terrain_window=None):
        self._sample_window = terrain_window
        self.obstacles = obstacles
        self.ground_height = ground_height
        self.require_coverage = getattr(obstacles, 'require_coverage', False)
        # Include the shortcut at a captured turn and room for the airframe.
        self.side_m = max(60., capture_m + 20.)
        # Many flights share corridor links even when their gates, times and
        # aircraft differ. Cache surveyed segments only within this environment.
        self.segment_floor = lru_cache(maxsize=16384)(self._segment_floor)
        self._terrain_post = lru_cache(maxsize=65536)(self._terrain_post)
        self._terrain_window = lru_cache(maxsize=16384)(self._terrain_window)

    def _terrain_post(self, row, col):
        return self.ground_height(row / DEM_POSTS_PER_DEGREE, col / DEM_POSTS_PER_DEGREE, None)

    def ground_peak(self, lat, lon, radius_m, fallback):
        # FABDEM's 1 arcsecond grid interpolates between posts. Include the
        # four boundary posts too, so a roof on a hillside beside a corridor
        # is referenced to the highest terrain in the entire building query.
        dy = radius_m / 111320
        dx = dy / max(.001, cos(radians(lat)))
        south, north = floor((lat - dy) * DEM_POSTS_PER_DEGREE), ceil((lat + dy) * DEM_POSTS_PER_DEGREE)
        west, east = floor((lon - dx) * DEM_POSTS_PER_DEGREE), ceil((lon + dx) * DEM_POSTS_PER_DEGREE)
        peak, missing = self._terrain_window(south, north, west, east)
        if missing:
            peak = max(peak, fallback)
        return peak, missing

    def _terrain_window(self, south, north, west, east):
        if self._sample_window is not None:
            try:
                return self._sample_window(south, north, west, east, DEM_POSTS_PER_DEGREE)
            except (ImportError, AttributeError, OSError, ValueError):
                # Optional batch readers can be unavailable. Keep every post
                # and the same coverage rules on the ordinary point path.
                self._sample_window = None
        peak, missing = -inf, False
        for row in range(south, north + 1):
            for col in range(west, east + 1):
                value = self._terrain_post(row, col)
                if value is None:
                    missing = True
                else:
                    peak = max(peak, value)
        return peak, missing

    def _segment_floor(self, a, b, fallback):
        length = haversine_m(a, b)
        count = max(1, ceil(length / SAMPLE_M))
        # Every point in the strip falls within a midpoint's query radius,
        # including a narrow building between successive samples.
        radius = self.side_m + length / (2 * count)
        highest, known, terrain_missing = -inf, 0, 0
        for k in range(count):
            lat, lon = _interpolate(a, b, (k + .5) / count)
            top = self.obstacles.top_agl(lat, lon, radius)
            if top is None:
                if self.require_coverage:
                    raise ValueError(f'비행 항로 주변 건물 자료 미확인 ({lat:.5f}, {lon:.5f})')
                continue
            known += 1
            if top > 0 or self.require_coverage:
                ground, missing = self.ground_peak(lat, lon, radius, fallback)
                if missing and self.require_coverage:
                    raise ValueError(f'비행 항로 주변 지형 자료 미확인 ({lat:.5f}, {lon:.5f})')
                terrain_missing += missing
                highest = max(highest, ground + top + ROOF_MARGIN_M + TRACKING_MARGIN_M)
        return highest, known, count, terrain_missing

    def check_pad(self, lat, lon, deck, ground_fallback, label):
        """The vertical shaft must be usable before any corridor is chosen."""
        roof = self.obstacles.top_agl(lat, lon, PAD_RADIUS_M)
        if roof is None and self.require_coverage:
            raise ValueError(f'{label}: FATO 건물 자료 미확인 ({lat:.5f}, {lon:.5f})')
        ground, missing = (self.ground_peak(lat, lon, PAD_RADIUS_M, ground_fallback)
                           if roof or self.require_coverage else (0., False))
        if missing and self.require_coverage:
            raise ValueError(f'{label}: FATO 지형 자료 미확인 ({lat:.5f}, {lon:.5f})')
        if roof and ground + roof >= deck:
            raise ValueError(f'{label}: FATO 수직 경로 {PAD_RADIUS_M:g} m 안에 데크 높이 이상의 건물이 있습니다')
        return dict(samples=1, covered_samples=int(roof is not None),
                    terrain_fallback_samples=int(missing), clearance_m=0., maximum_raise_m=0.)

    def _check_pads(self, phases, pad_ground):
        for phase in phases:
            if phase.stage not in ('takeoff', 'landing'):
                continue
            lat, lon, deck = phase.points[0 if phase.stage == 'takeoff' else -1]
            phase.detail['building_clearance'] = self.check_pad(
                lat, lon, deck, pad_ground[phase.stage], phase.label)

    def protect(self, phases, ground_fallback, pad_ground):
        self._check_pads(phases, pad_ground)
        # A complete survey rejects unknown elevations, so the endpoint ground
        # estimate is irrelevant. All flights can reuse the same corridor scan.
        if self.require_coverage:
            ground_fallback = 0.
        points, marks, floors, sections = [], [], [], {}
        for index, phase in enumerate(phases):
            if phase.stage not in ('climb', 'cruise', 'descent') or len(phase.points) < 2:
                continue
            start = len(points)
            points.append(phase.points[0])
            marks.append(marks[-1] if marks else 0.)
            floors.append(-inf)
            original = {start}
            known = total = missing = 0
            for a, b in zip(phase.points, phase.points[1:]):
                length = haversine_m(a[:2], b[:2])
                spans = max(1, ceil(length / PROFILE_SPAN_M))
                for k in range(1, spans + 1):
                    end = b if k == spans else _interpolate(a, b, k / spans)
                    floor, checked, samples, unknown_ground = self.segment_floor(points[-1][:2], end[:2], ground_fallback)
                    floors[-1] = max(floors[-1], floor)
                    floors.append(floor)
                    points.append(end)
                    marks.append(marks[-1] + length / spans)
                    known += checked
                    total += samples
                    missing += unknown_ground
                original.add(len(points) - 1)
            sections[index] = start, len(points) - 1, original
            phase.detail['building_clearance'] = dict(samples=total, covered_samples=known,
                terrain_fallback_samples=missing, clearance_m=ROOF_MARGIN_M, maximum_raise_m=0.)
        if not sections:
            return phases

        # Propagate a roof ahead backwards at climb grade and a roof behind
        # forwards at descent grade. Duplicated phase joints have zero distance,
        # so the ending and starting waypoint receive the same floor.
        for k in range(len(floors) - 2, -1, -1):
            floors[k] = max(floors[k], floors[k + 1] - CLIMB_SLOPE * (marks[k + 1] - marks[k]))
        for k in range(1, len(floors)):
            floors[k] = max(floors[k], floors[k - 1] - DESCENT_SLOPE * (marks[k] - marks[k - 1]))
        heights = [max(point[2], floor) for point, floor in zip(points, floors)]
        for index, (start, stop, original) in sections.items():
            phase = phases[index]
            rise = max(heights[k] - points[k][2] for k in range(start, stop + 1))
            if rise <= .001:
                continue
            phase.detail['building_clearance']['maximum_raise_m'] = round(rise, 2)
            kept = [start]
            for k in range(start + 1, stop):
                left, right = marks[k] - marks[k - 1], marks[k + 1] - marks[k]
                if k in original or (left + right > 0 and abs(heights[k] -
                        (heights[k - 1] * right + heights[k + 1] * left) / (left + right)) > 1.e-6):
                    kept.append(k)
            kept.append(stop)
            path = [(*points[k][:2], heights[k]) for k in kept]
            phases[index] = Phase(phase.stage, phase.label, path, phase.duration_s, phase.speed_mps, phase.detail)
        # Rise over the departure pad before moving, and keep the arrival roof
        # clearance until directly over the pad. The wheel contact points stay fixed.
        for i, phase in enumerate(phases):
            if phase.stage == 'takeoff':
                path = [phase.points[0], (*phase.points[-1][:2], heights[0])]
            elif phase.stage == 'landing':
                path = [(*phase.points[0][:2], heights[-1]), phase.points[-1]]
            else:
                continue
            if path != phase.points:
                phase.detail['building_clearance']['maximum_raise_m'] = round(max(
                    new[2] - old[2] for new, old in zip(path, phase.points)), 2)
                seconds = abs(path[1][2] - path[0][2]) / max(.1, phase.speed_mps)
                phases[i] = Phase(phase.stage, phase.label, path, seconds, phase.speed_mps, phase.detail)
        return phases
