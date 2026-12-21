"""A stand-in for DSS_KU's mission planner (MMR): every aircraft's routes for a plan made on the
planning screen, in the same FlightPath / IndividualMissionPlan / MissionPlan shape the planner
wrote, so the run carries them out exactly as it carries out a run DSS_KU planned.

It is deliberately simple and says so in every route it makes (`source: "STANDIN"`): the real
planner (search optimisation, threat avoidance, replanning) is not brought over
(ADR 20261119_mumt_domain). Its rules:
- The UAVs (4, 5, 6) start at their take-over points and end at their hand-over points; the LAH
  (1, 2, 3) start beside the first mission and end at the RTB point.
- A movement or formation mission (a line) is flown by all six abreast across its corridor.
- An area mission is split into one band per UAV. Each UAV flies down the middle of its band
  while its camera rasters the band in short legs across it (operation mode 2, line search), the
  way DSS_KU's planner wrote its searches: a zigzag on the ground swept at a few hundred m/s.
  The LAH hover at the edge of the area meanwhile (`hovering.time`, as DSS_KU writes it).
- Elsewhere the UAV cameras look straight down (operation mode 6, as most DSS_KU waypoints do).
- Heights: the plan's 0201 altitude where it gives one, otherwise the ground plus DSS_KU's own
  defaults for a waypoint without height (LAH 300 m, UAV 1000 m).
"""
import math

from digital_twin.contracts.mumt import LINE_MISSION_TYPES, MANNED_AIRCRAFT, UNMANNED_AIRCRAFT

EARTH_M_PER_DEG = 111_320.0
LAH_AGL_M, UAV_AGL_M = 300.0, 1000.0
LAH_SPEED_MPS, UAV_SPEED_MPS = 40.0, 40.0
# The camera's swath on the ground about 1 km below through a 5.74° field of view is ~100 m;
# the legs of a search overlap a little.
SEARCH_SPACING_M = 90.0
MIN_SEARCH_SPEED_MPS = 60.0
HOVER_S = 120
LAH_SPACING_M = 250.0
FIELD_OF_VIEW_DEG = 5.74
# Straight down, as DSS_KU's planner wrote every mode-6 waypoint (gimbal pitch -90°).
NADIR_FILMING = {'fieldOfView': 10.0, 'sensorType': 1, 'operationMode': 6, 'aircraftFixed': {'gimbalPitch': -90.0, 'gimbalYaw': 0.0}}
PLAN_ID, PACKAGE_BASE, PATH_BASE = 700000001, 800000000, 100000000


def _xy(point, origin):
    lat0 = math.radians(origin[1])
    return ((point[0] - origin[0]) * EARTH_M_PER_DEG * math.cos(lat0), (point[1] - origin[1]) * EARTH_M_PER_DEG)


def _ll(xy, origin):
    lat0 = math.radians(origin[1])
    return (origin[0] + xy[0] / (EARTH_M_PER_DEG * (math.cos(lat0) or 1.0)), origin[1] + xy[1] / EARTH_M_PER_DEG)


def _coords(points):
    return [(float(p.get('longitude', p.get('Longitude'))), float(p.get('latitude', p.get('Latitude')))) for p in points or []]


def _search_bands(ring, count, spacing):
    """One band of a polygon (lon/lat ring) per searcher, side by side along its longest edge.

    Each band is (start, end, zigzag): the middle line a UAV flies from start to end, and the
    camera's raster over the band, legs across it `spacing` apart, all as lon/lat."""
    if len(ring) < 3 or count < 1:
        return []
    origin = ring[0]
    xy = [_xy(point, origin) for point in ring]
    edges = [(xy[i], xy[(i + 1) % len(xy)]) for i in range(len(xy))]
    (ax, ay), (bx, by) = max(edges, key=lambda e: math.hypot(e[1][0] - e[0][0], e[1][1] - e[0][1]))
    angle = math.atan2(by - ay, bx - ax)
    cos_a, sin_a = math.cos(-angle), math.sin(-angle)
    rotated = [(x * cos_a - y * sin_a, x * sin_a + y * cos_a) for x, y in xy]
    back = lambda x, y: _ll((x * math.cos(angle) - y * math.sin(angle), x * math.sin(angle) + y * math.cos(angle)), origin)

    def across(x):
        # Where a line across the polygon at x enters and leaves it (outermost crossings).
        hits = []
        for (x1, y1), (x2, y2) in zip(rotated, rotated[1:] + rotated[:1]):
            if (x1 <= x < x2) or (x2 <= x < x1):
                hits.append(y1 + (x - x1) * (y2 - y1) / (x2 - x1))
        return (min(hits), max(hits)) if len(hits) >= 2 else None

    low, high = min(y for _x, y in rotated), max(y for _x, y in rotated)
    west, east = min(x for x, _y in rotated), max(x for x, _y in rotated)
    width = (high - low) / count
    bands = []
    for slot in range(count):
        y0, y1 = low + slot * width, low + (slot + 1) * width
        legs, x = [], west + spacing / 2
        while x < east:
            span = across(x)
            if span:
                a, b = max(span[0], y0), min(span[1], y1)
                if b - a > 1.0:
                    legs.append((x, a, b))
            x += spacing
        if not legs:
            continue
        zigzag = []
        for number, (x, a, b) in enumerate(legs):
            ends = [(x, a), (x, b)] if number % 2 == 0 else [(x, b), (x, a)]
            zigzag.extend(back(px, py) for px, py in ends)
        start = back(legs[0][0], (legs[0][1] + legs[0][2]) / 2)
        end = back(legs[-1][0], (legs[-1][1] + legs[-1][2]) / 2)
        bands.append((start, end, zigzag))
    return bands


def _metres(points):
    total = 0.0
    for a, b in zip(points, points[1:]):
        dx, dy = _xy(b, a)
        total += math.hypot(dx, dy)
    return total


def _offset_line(line, offset_m):
    if not offset_m or len(line) < 2:
        return line
    origin = line[0]
    xy = [_xy(point, origin) for point in line]
    out = []
    for index, (x, y) in enumerate(xy):
        ax, ay = xy[max(0, index - 1)]
        bx, by = xy[min(len(xy) - 1, index + 1)]
        length = math.hypot(bx - ax, by - ay) or 1.0
        out.append(_ll((x - (by - ay) / length * offset_m, y + (bx - ax) / length * offset_m), origin))
    return out


class _Route:
    def __init__(self, aircraft, ground, agl, speed):
        self.aircraft, self.ground, self.agl, self.speed = aircraft, ground, agl, speed
        self.unmanned = aircraft in UNMANNED_AIRCRAFT
        self.next_id = aircraft * 10000

    def altitude(self, lon, lat, given):
        if given:
            return int(round(given))
        base = self.ground(lat, lon) if self.ground else None
        return int(round((base or 0.0) + self.agl))

    def waypoint(self, lon, lat, given=0, **extra):
        self.next_id += 1
        point = {'waypointID': self.next_id, 'isDone': False,
                 'coordinate': {'latitude': round(lat, 7), 'longitude': round(lon, 7), 'altitude': self.altitude(lon, lat, given)},
                 'speed': self.speed, 'eta': 0, 'ecf': 0.0, 'nextWaypointID': 0}
        if self.unmanned:
            point['waypointPassType'] = extra.pop('passType', 1)
            point['filmingProperty'] = {**NADIR_FILMING, 'aircraftFixed': dict(NADIR_FILMING['aircraftFixed'])}
        else:
            point['attack'] = {'targetID': 0, 'weaponType': 0}
        point.update(extra)
        return point


def _chain(waypoints):
    for here, there in zip(waypoints, waypoints[1:]):
        here['nextWaypointID'] = there['waypointID']
    return waypoints


def plan_routes(plan_0201, reference_0203, ground=None):
    """The payload (as plan_payload.build_payload makes it) for a plan from the planning screen."""
    missions = [m for m in plan_0201.get('inputMissionList') or [] if isinstance(m, dict)]
    take_over = {entry.get('aircraftID'): entry.get('coordinate') for entry in reference_0203.get('takeOverInfoList') or []}
    hand_over = {entry.get('aircraftID'): entry.get('coordinate') for entry in reference_0203.get('handOverInfoList') or []}
    rtb = (reference_0203.get('rtbCoordinateList') or [None])[0]
    routes = {aircraft: _Route(aircraft, ground, LAH_AGL_M if aircraft in MANNED_AIRCRAFT else UAV_AGL_M,
                               LAH_SPEED_MPS if aircraft in MANNED_AIRCRAFT else UAV_SPEED_MPS)
              for aircraft in (*MANNED_AIRCRAFT, *UNMANNED_AIRCRAFT)}
    paths, individual = [], {aircraft: [] for aircraft in routes}
    for mission_index, mission in enumerate(missions, start=1):
        detail = mission.get('missionDetail') or {}
        kind = int(mission.get('inputMissionType') or 0)
        legs = {aircraft: [] for aircraft in routes}
        lines = [line for line in detail.get('lineList') or [] if len(line.get('coordinateList') or []) >= 2]
        areas = [area for area in detail.get('areaList') or [] if not area.get('isHole') and len(area.get('coordinateList') or []) >= 3]
        if kind in LINE_MISSION_TYPES or (lines and not areas):
            for line in lines:
                coords, width = _coords(line['coordinateList']), float(line.get('width') or 0)
                given = (line['coordinateList'][0] or {}).get('altitude') or 0
                order = list(routes)
                for slot, aircraft in enumerate(order):
                    offset = (slot - (len(order) - 1) / 2) * (width / (len(order) + 1) if width else 60.0)
                    for lon, lat in _offset_line(coords, offset):
                        legs[aircraft].append(routes[aircraft].waypoint(lon, lat, given))
        for area in areas:
            ring = _coords(area['coordinateList'])
            given = (area['coordinateList'][0] or {}).get('altitude') or 0
            for aircraft, (start, end, zigzag) in zip(UNMANNED_AIRCRAFT, _search_bands(ring, len(UNMANNED_AIRCRAFT), SEARCH_SPACING_M)):
                # The raster takes as long as the flight down the band.
                flight_s = max(30.0, _metres([start, end]) / UAV_SPEED_MPS)
                ground_line = [{'latitude': round(lat, 7), 'longitude': round(lon, 7),
                                'altitude': int(round((ground(lat, lon) if ground else 0) or 0))} for lon, lat in zigzag]
                filming = {'fieldOfView': FIELD_OF_VIEW_DEG, 'sensorType': 1, 'operationMode': 2,
                           'lineSearch': {'coordinateList': ground_line,
                                          'searchSpeed': round(max(MIN_SEARCH_SPEED_MPS, _metres(zigzag) / flight_s), 2)}}
                legs[aircraft].append(routes[aircraft].waypoint(start[0], start[1], given))
                legs[aircraft].append(routes[aircraft].waypoint(end[0], end[1], given, filmingProperty=filming))
            # The LAH hold along the first edge of the area, a little apart from one another.
            (ex, ey) = _xy(ring[1], ring[0])
            edge_m = math.hypot(ex, ey) or 1.0
            for slot, aircraft in enumerate(MANNED_AIRCRAFT):
                along = min(edge_m / 2, LAH_SPACING_M * slot)
                lon, lat = _ll((ex / edge_m * along, ey / edge_m * along), ring[0])
                legs[aircraft].append(routes[aircraft].waypoint(lon, lat, 0, hovering={'time': HOVER_S}))
        for aircraft, waypoints in legs.items():
            if mission_index == 1 and aircraft in UNMANNED_AIRCRAFT and take_over.get(aircraft):
                start = take_over[aircraft]
                waypoints.insert(0, routes[aircraft].waypoint(start['longitude'], start['latitude'], start.get('altitude') or 0))
            if mission_index == len(missions):
                end = hand_over.get(aircraft) if aircraft in UNMANNED_AIRCRAFT else rtb
                if end:
                    waypoints.append(routes[aircraft].waypoint(end['longitude'], end['latitude'], end.get('altitude') or 0))
            if not waypoints:
                continue
            path_id = aircraft * PATH_BASE + mission_index
            paths.append({'source': 'STANDIN', 'pathID': path_id, 'aircraftID': aircraft,
                          'individualMissionID': 900000000 + aircraft * 1000 + mission_index,
                          ('waypointList' if aircraft in UNMANNED_AIRCRAFT else 'lahWaypointList'): _chain(waypoints)})
            individual[aircraft].append({'individualMissionID': 900000000 + aircraft * 1000 + mission_index, 'isDone': False,
                                         'relatedMission': {'relatedMissionType': 1, 'inputMissionID': mission.get('inputMissionID', mission_index),
                                                            'priorMissionID': 0},
                                         'pathID': path_id})
    individual_plans = [{'Source': 'STANDIN', 'individualMissionPackageID': PACKAGE_BASE + aircraft, 'aircraftID': aircraft,
                         'individualMissionList': entries} for aircraft, entries in individual.items() if entries]
    mission_plan = {'missionPlanID': PLAN_ID, 'plannerID': 0, 'source': 'STANDIN',
                    'inputMissionPackageID': plan_0201.get('inputMissionPackageID'),
                    'missionReferencePackageID': reference_0203.get('missionReferencePackageID'),
                    'aircraftList': [{'aircraftID': plan['aircraftID'], 'individualMissionPackageID': plan['individualMissionPackageID']}
                                     for plan in individual_plans]}
    from user_application.mumt_mission.plan_payload import build_payload
    payload = build_payload(mission_plan, individual_plans, paths, plan_0201, reference_0203)
    payload['planner'] = 'standin'
    return payload
