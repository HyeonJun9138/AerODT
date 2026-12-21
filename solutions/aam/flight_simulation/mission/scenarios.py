"""The selected field and the civil flight exercises available at it."""

from itertools import accumulate, pairwise
from math import atan2, copysign, cos, hypot, pi, radians, sin, tan


GRAVITY_MPS2 = 9.80665
DEPARTURE_GATE_RADIUS_M = 22.


def departure_path(waypoints, cruise_speed):
    """A 3D centerline in local north/east metres and height above the field."""
    if not waypoints:
        return []
    points = [(0., 0.), *((gate["north_m"], gate["east_m"]) for gate in waypoints)]
    track = points[:1]
    gate_indices = [0]
    design_radius = cruise_speed ** 2 / (GRAVITY_MPS2 * tan(radians(25)))
    for (an, ae), (bn, be), (cn, ce) in zip(points, points[1:], points[2:]):
        incoming = hypot(bn - an, be - ae)
        outgoing = hypot(cn - bn, ce - be)
        entry_course = atan2(be - ae, bn - an)
        exit_course = atan2(ce - be, cn - bn)
        turn = (exit_course - entry_course + pi) % (2 * pi) - pi
        half = abs(turn) / 2
        if min(incoming, outgoing) < 1. or not radians(3) <= half <= radians(82):
            gate_indices.append(len(track))
            track.append((bn, be))
            continue
        # Reserve part of each leg for the neighboring turn and stay inside
        # the gate's capture radius while cutting its corner.
        radius = min(design_radius, .44 * min(incoming, outgoing) / tan(half),
                     (DEPARTURE_GATE_RADIUS_M - 6.) / (1 / cos(half) - 1))
        tangent = radius * tan(half)
        signed_radius = copysign(radius, turn)
        center_n = bn - tangent * cos(entry_course) - signed_radius * sin(entry_course)
        center_e = be - tangent * sin(entry_course) + signed_radius * cos(entry_course)
        gate_indices.append(len(track) + 6)
        for sample in range(13):
            course = entry_course + turn * sample / 12
            track.append((center_n + signed_radius * sin(course), center_e - signed_radius * cos(course)))
    gate_indices.append(len(track))
    track.append(points[-1])

    distance = [0., *accumulate(hypot(bn - an, be - ae) for (an, ae), (bn, be) in pairwise(track))]
    heights = [0., *(gate["altitude_m"] for gate in waypoints)]
    path = [(*track[0], heights[0])]
    for (start, height), (end, next_height) in pairwise(zip(gate_indices, heights)):
        span = distance[end] - distance[start]
        for index in range(start + 1, end + 1):
            fraction = (distance[index] - distance[start]) / span if span > 0 else 1.
            path.append((*track[index], height + (next_height - height) * fraction))
    return path


def scenario_catalog(site):
    missions = site.get("missions", {})
    photo = missions.get("photo", {})
    subject = photo.get("subject") or (site.get("landmarks") or [
        {"north_m": -25, "east_m": 12, "height_m": 20}])[0]
    viewpoint = photo.get("waypoint", {"north_m": 20, "east_m": -18, "altitude_m": 18})
    course = missions.get("course") or [
        {"north_m": 20, "east_m": -12, "altitude_m": 18},
        {"north_m": 31, "east_m": -42, "altitude_m": 24},
        {"north_m": -4, "east_m": -40, "altitude_m": 20},
    ]
    # A field names its own exercises; the campus's names are the default.
    return [
        {"id": "free", "name": "자유 비행", "name_en": "Free flight",
         "description": missions.get("free_description", "이륙 후 조종 감각 익히기, 캠퍼스 둘러보기"),
         "description_en": missions.get("free_description_en", "Take off and explore the campus at your own pace."),
         "waypoints": []},
        {"id": "photo", "name": photo.get("name", "신공학관 사진 촬영"),
         "name_en": photo.get("name_en", "Engineering hall photo"),
         "description": photo.get("description", "촬영 지점으로 이동, 짐벌 조절 후 신공학관 촬영"),
         "description_en": photo.get("description_en", "Fly to the camera point and frame the engineering hall."),
         "waypoints": [viewpoint], "subject": subject},
        {"id": "course", "name": missions.get("course_name", "캠퍼스 경유점 순회"),
         "name_en": missions.get("course_name_en", "Campus circuit"),
         "description": "공중 경유점을 번호 순서대로 통과",
         "description_en": "Fly through the numbered gates in order.", "waypoints": course},
        {"id": "precision", "name": "복귀와 정밀 착륙", "name_en": "Precision landing",
         "description": "고도 5 m 이상, 이륙점에서 35 m 이상 떨어진 뒤 패드 중심 2.5 m 안에 착륙",
         "description_en": "Fly beyond 35 m at 5 m AGL or above, then land within 2.5 m of the pad center.",
         "waypoints": [{"north_m": 0, "east_m": 0, "altitude_m": 0}]},
    ]


def contains(polygon, north, east):
    inside = False
    n0, e0 = polygon[-1]
    for n1, e1 in polygon:
        if (e0 > east) != (e1 > east) and north < (n1 - n0) * (east - e0) / (e1 - e0) + n0:
            inside = not inside
        n0, e0 = n1, e1
    return inside


def distance_to_edge(polygon, north, east):
    nearest = float("inf")
    n0, e0 = polygon[-1]
    for n1, e1 in polygon:
        dn, de = n1 - n0, e1 - e0
        span = dn * dn + de * de
        if span:
            fraction = max(0, min(1, ((north - n0) * dn + (east - e0) * de) / span))
            nearest = min(nearest, hypot(north - n0 - fraction * dn, east - e0 - fraction * de))
        n0, e0 = n1, e1
    return nearest
