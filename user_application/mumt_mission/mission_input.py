"""Mission authoring for MUMT: the editing state of the planning screen and the 0201, 0203 and
TargetInfo documents it makes, in both directions.

Ported from DSS_KU `modules/info_manage/mission_creation_gui.py` (2026-11-19): the same state
keys, the same checks, the same documents, so a scenario saved by either reads in the other.
What changed is only where things come from: the ground height is asked of whoever builds the
documents (`ground(lat, lon)` in metres above sea level, or None where it is not known) instead
of local GeoTIFFs, and nothing here touches files or the network.

The editing state (what the screen holds):
    packageID, packageType (1..5)
    takeOver[3], handOver[3]: points for UAV#1..#3 (aircraft 4, 5, 6), in that order
    rtb[1..]: return-to-base points
    flightAreas[1..], prohibitedAreas[1..]: polygons as lists of points
    missions[1..]: {inputMissionType, regionType, isDone, coordinateList, lineList, areaList}
        lineList: [{width, points}], areaList: [{isHole, points}]
    targets[]: {targetType (1..6), inputMissionID, location}
    demEnabled, refAgl (height of the 0203 points above the ground), missionAlt (0201 altitude),
    areaLower, areaUpper (the altitude limits of the 0203 areas)
A point is {latitude, longitude} with an optional altitude; lat/lon/lng are accepted too.
"""
import math

from digital_twin.contracts.mumt import (
    ALTITUDE_RANGE_M, LINE_WIDTH_RANGE_M, MISSION_TYPES, PACKAGE_TYPES, REGION_TYPES, TARGET_TYPES,
    UNMANNED_AIRCRAFT, mission_shape, now_ms_2000,
)

DEFAULT_REF_AGL_M = 1000
DEFAULT_AREA_UPPER_M = 5000
DEFAULT_LINE_WIDTH_M = 1000


def _as_int(value, default=0):
    try:
        return int(value)
    except (TypeError, ValueError, OverflowError):
        return int(default)


def _as_float(value, default=0.0):
    try:
        return float(value)
    except (TypeError, ValueError):
        return float(default)


def _clamp(value, bounds):
    low, high = bounds
    return max(low, min(high, value))


def point_lat(point):
    return _as_float(point.get('latitude', point.get('lat')), math.nan)


def point_lon(point):
    return _as_float(point.get('longitude', point.get('lon', point.get('lng'))), math.nan)


def _coordinate(point, altitude):
    return {'latitude': round(point_lat(point), 8), 'longitude': round(point_lon(point), 8),
            'altitude': _clamp(int(round(altitude)), ALTITUDE_RANGE_M)}


def _area_latlon(point):
    return {'latitude': round(point_lat(point), 8), 'longitude': round(point_lon(point), 8)}


def area_self_intersects(points):
    """Whether a polygon's edges cross (a bow tie drawn by clicking in the wrong order)."""
    if len(points) < 4:
        return False
    center_lat = sum(point_lat(point) for point in points) / len(points)
    origin = (point_lon(points[0]), point_lat(points[0]))
    cos_lat = math.cos(math.radians(center_lat)) or 1.0
    coords = [((point_lon(point) - origin[0]) * cos_lat, point_lat(point) - origin[1]) for point in points]

    def orient(a, b, c):
        return (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])

    def crosses(a, b, c, d):
        eps = 1e-12
        return orient(a, b, c) * orient(a, b, d) < -eps and orient(c, d, a) * orient(c, d, b) < -eps

    count = len(coords)
    for left in range(count):
        left_next = (left + 1) % count
        for right in range(left + 1, count):
            right_next = (right + 1) % count
            if left_next == right or right_next == left or (left == 0 and right_next == 0):
                continue
            if crosses(coords[left], coords[left_next], coords[right], coords[right_next]):
                return True
    return False


def normalize_area_points(points):
    """The points of a polygon; one whose edges cross is put in order around its centre."""
    normalized = [point for point in (points or []) if isinstance(point, dict)]
    if len(normalized) < 3 or not area_self_intersects(normalized):
        return normalized
    center_lat = sum(point_lat(point) for point in normalized) / len(normalized)
    center_lon = sum(point_lon(point) for point in normalized) / len(normalized)
    cos_lat = math.cos(math.radians(center_lat)) or 1.0
    return sorted(normalized, key=lambda point: math.atan2(point_lat(point) - center_lat,
                                                           (point_lon(point) - center_lon) * cos_lat))


# ---- reading documents: DSS_KU writes lowerCamelCase, some of its tools UpperCamelCase
def _first_list(payload, *keys):
    for key in keys:
        value = payload.get(key) if isinstance(payload, dict) else None
        if isinstance(value, list):
            return value
    return []


def _first_dict(payload, *keys):
    for key in keys:
        value = payload.get(key) if isinstance(payload, dict) else None
        if isinstance(value, dict):
            return value
    return {}


def _coord_value(coord, lower, default=math.nan):
    return _as_float(coord.get(lower, coord.get(lower[:1].upper() + lower[1:])), default)


def point_from_coord(coord):
    if not isinstance(coord, dict):
        return None
    lat, lon = _coord_value(coord, 'latitude'), _coord_value(coord, 'longitude')
    if not (math.isfinite(lat) and math.isfinite(lon)):
        return None
    point = {'latitude': round(lat, 8), 'longitude': round(lon, 8)}
    if 'altitude' in coord or 'Altitude' in coord:
        altitude = _coord_value(coord, 'altitude')
        if math.isfinite(altitude):
            point['altitude'] = int(round(altitude))
    return point


def points_from_coords(coords):
    if not isinstance(coords, list):
        return []
    return [point for point in (point_from_coord(coord) for coord in coords) if point]


def _infer_mission_altitude(missions):
    for mission in missions:
        detail = _first_dict(mission, 'missionDetail', 'MissionDetail')
        groups = [_first_list(detail, 'coordinateList', 'CoordinateList')]
        groups += [_first_list(line, 'coordinateList', 'CoordinateList')
                   for line in _first_list(detail, 'lineList', 'LineList', 'Polylines') if isinstance(line, dict)]
        groups += [_first_list(area, 'coordinateList', 'CoordinateList')
                   for area in _first_list(detail, 'areaList', 'AreaList') if isinstance(area, dict)]
        for coords in groups:
            for coord in coords:
                point = point_from_coord(coord)
                if point and point.get('altitude') is not None:
                    return int(point['altitude'])
    return 0


def _infer_ref_agl(points, ground):
    samples = []
    for point in points:
        if point.get('altitude') is None:
            continue
        height = ground(point_lat(point), point_lon(point)) if ground else None
        if height is None:
            continue
        agl = float(point['altitude']) - float(height)
        if math.isfinite(agl):
            samples.append(agl)
    if not samples:
        return DEFAULT_REF_AGL_M
    return _clamp(int(round(sum(samples) / len(samples))), ALTITUDE_RANGE_M)


def state_from_0203(payload, ground=None):
    def handover(key, upper):
        return [point for point in (point_from_coord(_first_dict(entry, 'coordinate', 'Coordinate', 'CoordinateList'))
                                    for entry in _first_list(payload, key, upper) if isinstance(entry, dict)) if point]
    take_over, hand_over = handover('takeOverInfoList', 'TakeOverInfoList'), handover('handOverInfoList', 'HandOverInfoList')
    rtb = points_from_coords(_first_list(payload, 'rtbCoordinateList', 'RTBCoordinateList'))
    areas = {'flightAreas': [], 'prohibitedAreas': []}
    lower, upper = 0, DEFAULT_AREA_UPPER_M
    for state_key, keys in (('flightAreas', ('flightAreaList', 'FlightAreaList')),
                            ('prohibitedAreas', ('prohibitedAreaList', 'ProhibitedAreaList'))):
        for area in _first_list(payload, *keys):
            if not isinstance(area, dict):
                continue
            points = points_from_coords(_first_list(area, 'areaLatLonList', 'AreaLatLonList'))
            if len(points) >= 3:
                areas[state_key].append(points)
            limits = _first_dict(area, 'altitudeLimits', 'AltitudeLimits')
            if limits:
                lower = _clamp(_as_int(limits.get('lowerLimit', limits.get('LowerLimit')), lower), ALTITUDE_RANGE_M)
                upper = max(lower, _clamp(_as_int(limits.get('upperLimit', limits.get('UpperLimit')), upper),
                                          ALTITUDE_RANGE_M))
    return {'takeOver': take_over, 'handOver': hand_over, 'rtb': rtb, **areas,
            'refAgl': _infer_ref_agl(take_over + hand_over + rtb, ground), 'areaLower': lower, 'areaUpper': upper}


def state_from_0201(payload):
    missions = []
    raw = _first_list(payload, 'inputMissionList', 'InputMissionList')
    for mission in raw:
        if not isinstance(mission, dict):
            continue
        detail = _first_dict(mission, 'missionDetail', 'MissionDetail')
        lines = []
        for line in _first_list(detail, 'lineList', 'LineList', 'Polylines'):
            points = points_from_coords(_first_list(line, 'coordinateList', 'CoordinateList')) if isinstance(line, dict) else []
            if len(points) >= 2:
                width = _as_int(line.get('width', line.get('Width')), DEFAULT_LINE_WIDTH_M)
                lines.append({'width': _clamp(width, LINE_WIDTH_RANGE_M), 'points': points})
        areas = []
        for area in _first_list(detail, 'areaList', 'AreaList'):
            points = points_from_coords(_first_list(area, 'coordinateList', 'CoordinateList')) if isinstance(area, dict) else []
            if len(points) >= 3:
                areas.append({'isHole': bool(area.get('isHole', area.get('IsHole', False))), 'points': points})
        missions.append({
            'inputMissionType': _as_int(mission.get('inputMissionType', mission.get('InputMissionType')), 0),
            'regionType': _as_int(mission.get('regionType', mission.get('RegionType')), 0),
            'lineList': lines, 'areaList': areas,
            'coordinateList': points_from_coords(_first_list(detail, 'coordinateList', 'CoordinateList')),
            'isDone': bool(mission.get('isDone', mission.get('IsDone', False))),
        })
    package_type = _as_int(payload.get('inputMissionPackageType', payload.get('InputMissionPackageType')), 1)
    return {'packageID': _as_int(payload.get('inputMissionPackageID', payload.get('InputMissionPackageID')), 0) or None,
            'packageType': package_type if package_type in PACKAGE_TYPES else 1,
            'missions': missions, 'missionAlt': _infer_mission_altitude(raw)}


def targets_from_payload(payload):
    targets = []
    for index, target in enumerate(_first_list(payload, 'targetList', 'TargetList'), start=1):
        if not isinstance(target, dict):
            continue
        location = point_from_coord(_first_dict(target, 'location', 'Location', 'coordinate', 'Coordinate'))
        if location is None:
            path = _first_list(target, 'path', 'Path')
            location = point_from_coord(path[0]) if path else None
        if location is None:
            continue
        targets.append({
            'targetID': _as_int(target.get('targetID', target.get('TargetID')), index) or index,
            'targetType': _clamp(_as_int(target.get('targetType', target.get('TargetType')), 1), (1, 6)),
            'inputMissionID': max(1, _as_int(target.get('inputMissionID', target.get('InputMissionID')), 1)),
            'location': location,
        })
    return targets


def empty_state():
    return {'packageID': None, 'packageType': 1, 'takeOver': [], 'handOver': [], 'rtb': [], 'flightAreas': [],
            'prohibitedAreas': [], 'missions': [], 'targets': [], 'demEnabled': True, 'refAgl': DEFAULT_REF_AGL_M,
            'missionAlt': 0, 'areaLower': 0, 'areaUpper': DEFAULT_AREA_UPPER_M}


def state_from_documents(payload_0201, payload_0203, target_payload=None, ground=None):
    """The editing state a saved 0201/0203 (and TargetInfo) pair opens as."""
    state = empty_state()
    state.update(state_from_0203(payload_0203 or {}, ground))
    state.update(state_from_0201(payload_0201 or {}))
    state['targets'] = targets_from_payload(target_payload or {})
    return state


def validate_state(state):
    """The checks DSS_KU made before saving, with its words. Raises ValueError."""
    if len(state.get('takeOver') or []) != 3:
        raise ValueError('TakeOverInfoList[] 점 3개가 필요합니다.')
    if len(state.get('handOver') or []) != 3:
        raise ValueError('HandOverInfoList[] 점 3개가 필요합니다.')
    if not state.get('rtb'):
        raise ValueError('RTBCoordinateList[]가 1개 이상 필요합니다.')
    if not state.get('flightAreas'):
        raise ValueError('FlightAreaList[] 영역이 필요합니다.')
    if not state.get('prohibitedAreas'):
        raise ValueError('ProhibitedAreaList[] 영역이 필요합니다.')
    if not state.get('missions'):
        raise ValueError('InputMissionList[] 임무가 1개 이상 필요합니다.')


def plan_notes(state):
    """What the 0201 contract expects that a plan does not do. DSS_KU saved such plans, so these
    are told, not refused: a movement mission with no line, a search with no area, a target tied
    to no mission, codes outside the tables."""
    notes = []
    missions = state.get('missions') or []
    for index, mission in enumerate(missions, start=1):
        kind = _as_int(mission.get('inputMissionType'), 0)
        if kind not in MISSION_TYPES:
            notes.append(f'임무 {index}: inputMissionType {kind}은(는) 정의되지 않은 값입니다.')
        if _as_int(mission.get('regionType'), 0) not in REGION_TYPES:
            notes.append(f'임무 {index}: regionType이 정의되지 않은 값입니다.')
        shape = mission_shape(kind)
        if shape == 'line' and not mission.get('lineList'):
            notes.append(f'임무 {index}: {MISSION_TYPES[kind]}은(는) lineList로 그립니다.')
        if shape == 'area' and not mission.get('areaList'):
            notes.append(f'임무 {index}: {MISSION_TYPES[kind]}은(는) areaList로 그립니다.')
    for target in state.get('targets') or []:
        if _as_int(target.get('targetType'), 0) not in TARGET_TYPES:
            notes.append('표적 유형은 1~6입니다.')
        mission_id = _as_int(target.get('inputMissionID'), 0)
        if missions and not 1 <= mission_id <= len(missions):
            notes.append(f'표적의 관련 임무 {mission_id}이(가) 없습니다. 첫 임무로 묶습니다.')
    return notes


def _reference_coord(point, agl, dem_enabled, ground):
    height = ground(point_lat(point), point_lon(point)) if dem_enabled and ground else None
    return _coordinate(point, int(agl) + int(round(height or 0)))


def build_payloads(state, package_id, ground=None, timestamp=None):
    """(0201, 0203) for an editing state, as DSS_KU built them. `package_id` is given by whoever
    keeps the packages (data/simulation/mumt_mission_records.py)."""
    validate_state(state)
    timestamp = now_ms_2000() if timestamp is None else int(timestamp)
    package_type = _as_int(state.get('packageType'), 1)
    package_type = package_type if package_type in PACKAGE_TYPES else 1
    ref_agl = _clamp(_as_int(state.get('refAgl'), DEFAULT_REF_AGL_M), ALTITUDE_RANGE_M)
    mission_alt = _clamp(_as_int(state.get('missionAlt'), 0), ALTITUDE_RANGE_M)
    lower = _clamp(_as_int(state.get('areaLower'), 0), ALTITUDE_RANGE_M)
    upper = max(lower, _clamp(_as_int(state.get('areaUpper'), DEFAULT_AREA_UPPER_M), ALTITUDE_RANGE_M))
    dem_enabled = bool(state.get('demEnabled', True))

    def handovers(points):
        return [{'aircraftID': UNMANNED_AIRCRAFT[index], 'coordinate': _reference_coord(point, ref_agl, dem_enabled, ground)}
                for index, point in enumerate((points or [])[:3])]

    def areas(polygons, id_key):
        built = []
        for polygon in polygons or []:
            points = normalize_area_points(polygon)
            if len(points) >= 3:
                built.append({id_key: len(built) + 1, 'areaLatLonList': [_area_latlon(point) for point in points],
                              'altitudeLimits': {'lowerLimit': lower, 'upperLimit': upper}})
        return built

    payload_0203 = {
        'timestamp': timestamp, 'missionReferencePackageID': int(package_id), 'inputTimestamp': timestamp,
        'takeOverInfoList': handovers(state.get('takeOver')), 'handOverInfoList': handovers(state.get('handOver')),
        'rtbCoordinateList': [_reference_coord(point, ref_agl, dem_enabled, ground) for point in state.get('rtb') or []],
        'flightAreaList': areas(state.get('flightAreas'), 'flightAreaID'),
        'prohibitedAreaList': areas(state.get('prohibitedAreas'), 'prohibitedAreaID'),
    }
    missions = []
    for index, mission in enumerate(state.get('missions') or [], start=1):
        lines = [{'width': _clamp(_as_int(line.get('width'), DEFAULT_LINE_WIDTH_M), LINE_WIDTH_RANGE_M),
                  'coordinateList': [_coordinate(point, mission_alt) for point in points]}
                 for line in mission.get('lineList') or []
                 for points in [line.get('points') or line.get('coordinateList') or []] if len(points) >= 2]
        polygons = [{'isHole': bool(area.get('isHole', False)),
                     'coordinateList': [_coordinate(point, mission_alt) for point in points]}
                    for area in mission.get('areaList') or []
                    for points in [normalize_area_points(area.get('points') or area.get('coordinateList') or [])]
                    if len(points) >= 3]
        missions.append({
            'inputMissionID': index,
            'inputMissionType': _as_int(mission.get('inputMissionType', mission.get('missionType')), 0),
            'regionType': _as_int(mission.get('regionType'), 0),
            'isDone': bool(mission.get('isDone', False)),
            'missionDetail': {'coordinateList': [_coordinate(point, mission_alt) for point in mission.get('coordinateList') or []],
                              'lineList': lines, 'areaList': polygons},
        })
    payload_0201 = {
        'timestamp': timestamp, 'inputMissionPackageID': int(package_id), 'inputMissionPackageType': package_type,
        'mainSensor': 1, 'availableAircraftList': [{'aircraftID': aircraft} for aircraft in range(1, 7)],
        'inputMissionList': missions,
    }
    return payload_0201, payload_0203


def build_target_info(state, package_id, mission_ids, ground=None, timestamp=None):
    """TargetInfo: the enemy laid out, each tied to a mission of the plan (the first if unknown)."""
    fallback = min(mission_ids) if mission_ids else 1
    targets = []
    for target in state.get('targets') or []:
        source = target.get('location') or target
        lat, lon = round(point_lat(source), 8), round(point_lon(source), 8)
        if not (math.isfinite(lat) and math.isfinite(lon)):
            continue
        altitude = source.get('altitude')
        if altitude is None and ground:
            altitude = ground(lat, lon)
        height = _as_float(altitude, 0.0)
        coord = {'latitude': lat, 'longitude': lon,
                 'altitude': _clamp(int(round(height)) if math.isfinite(height) else 0, ALTITUDE_RANGE_M)}
        kind = _as_int(target.get('targetType'), 1)
        mission_id = _as_int(target.get('inputMissionID'), fallback)
        targets.append({'targetID': len(targets) + 1, 'targetType': kind if kind in TARGET_TYPES else 1,
                        'inputMissionID': mission_id if mission_id in mission_ids else fallback,
                        'location': coord, 'path': [coord]})
    return {'timestamp': now_ms_2000() if timestamp is None else int(timestamp), 'inputMissionPackageID': int(package_id),
            'missionReferencePackageID': int(package_id), 'targetList': targets}


def build_documents(state, package_id, ground=None, timestamp=None):
    """Everything a plan saves as: {'0201': ..., '0203': ..., 'TargetInfo': ...}."""
    payload_0201, payload_0203 = build_payloads(state, package_id, ground, timestamp)
    mission_ids = {mission['inputMissionID'] for mission in payload_0201['inputMissionList']}
    return {'0201': payload_0201, '0203': payload_0203,
            'TargetInfo': build_target_info(state, package_id, mission_ids, ground, payload_0201['timestamp'])}
