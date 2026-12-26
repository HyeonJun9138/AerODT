"""The selected field and the civil flight exercises available at it.

The way of a departure and the outlines on a field are calculated in C++: src/mission_scenarios.cpp."""
from foundation.native import load

_native = load('mission_scenarios')
GRAVITY_MPS2 = _native.GRAVITY_MPS2
DEPARTURE_GATE_RADIUS_M = _native.DEPARTURE_GATE_RADIUS_M
departure_path = _native.departure_path
contains = _native.contains
distance_to_edge = _native.distance_to_edge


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
