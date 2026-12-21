"""MUMT (manned-unmanned teaming: LAH helicopters with UAVs): the values a mission is made of.

Carried over from the LAH MUMT decision-support system (DSS_KU, 2026-11-19 user request). Its
modules exchanged ICD messages over the nFusion middleware; here the same contents are typed
values passed by call inside one process, and JSON only where a person or a file meets them
(project_support/docs/adr/20261119_mumt_domain.md). The keys and codes below are the ICD's, so
a 0201/0203/TargetInfo file written by DSS_KU reads here unchanged and a plan written here reads
there.

- 0201 InputMissionPlan: the mission package and its missions (shapes: points, lines, areas).
- 0203 MissionReferenceInfo (FlightReferenceInfoData): take-over and hand-over points of the
  UAVs, return-to-base points, the flight areas and the prohibited areas.
- TargetInfo: the enemy laid out for a scenario (a simulation input, not an ICD message).

Times on the wire are milliseconds since 2000-01-01T00:00:00Z, as in the ICD.
"""
from datetime import datetime, timezone

EPOCH_2000 = datetime(2000, 1, 1, tzinfo=timezone.utc)

# inputMissionPackageType
PACKAGE_TYPES = {
    1: '대기갑항공타격작전',
    2: '지상작전부대 기동여건 보장 작전',
    3: '공중강습작전부대 엄호 작전',
    4: '항공지원작전-중요시설 방호',
    5: '도시지역 작전',
}

# regionType of a mission
REGION_TYPES = {
    0: '지정되지 않음',
    1: '전술집결지',
    2: '통제권변경지역',
    3: 'ACP',
    4: '공격대기지역',
    5: '전투진지',
    6: '목표지역',
    7: '경계지역',
    8: '탑재지대',
    9: '착륙지대',
    10: '중요시설',
    11: '도서지역',
}

# inputMissionType
MISSION_TYPES = {
    0: 'Not used',
    1: '협업기동임무',
    2: '협업수색공격임무',
    3: '협업경계임무',
    4: '협업공중부대엄호임무',
    5: '협업지상부대엄호임무',
    6: '협업도심수색공격임무',
    7: '편대비행모드',
}
# The shape each mission type is drawn with (the 0201 contract confirmed 2026-07-09 in DSS_KU):
# movement and formation flight follow lines, the others work over areas.
LINE_MISSION_TYPES = frozenset({1, 7})
AREA_MISSION_TYPES = frozenset({2, 3, 4, 5, 6})

# targetType in TargetInfo. DSS_KU calls type 6 '군인' (soldiers); here it is a guard post, the
# same fixed target with the same short-range fire, so no person is drawn or named as a target
# (2026-11-20 user request). The number on the wire is unchanged.
TARGET_TYPES = {
    1: '전차',
    2: '장갑차',
    3: '방사포',
    4: '곡사포',
    5: '고정고사포',
    6: '경계초소',
}

# aircraftID: three manned LAH and three UAVs.
AIRCRAFT = {
    1: {'role': 'commander', 'label': '지휘기', 'manned': True},
    2: {'role': 'wing1', 'label': '편대기1', 'manned': True},
    3: {'role': 'wing2', 'label': '편대기2', 'manned': True},
    4: {'role': 'uav1', 'label': 'UAV#1', 'manned': False},
    5: {'role': 'uav2', 'label': 'UAV#2', 'manned': False},
    6: {'role': 'uav3', 'label': 'UAV#3', 'manned': False},
}
MANNED_AIRCRAFT = (1, 2, 3)
UNMANNED_AIRCRAFT = (4, 5, 6)

# Where DSS_KU's scenarios are laid out: the outer bounds of its regional elevation rasters
# (west, south, east, north in degrees), and the place its maps opened on.
MISSION_REGIONS = (
    {'id': 'inje', 'label': '인제', 'bounds': (127.99106914, 37.62045613, 128.55421143, 38.06523639)},
    {'id': 'hongik', 'label': '홍익', 'bounds': (126.79612249, 36.92543226, 127.35105864, 37.36832596)},
    {'id': 'jipo', 'label': '지포', 'bounds': (127.13058827, 37.83663856, 127.69067098, 38.27814749)},
)
DEFAULT_VIEW = {'latitude': 38.057393, 'longitude': 127.410630}

# Value ranges the ICD gives.
ALTITUDE_RANGE_M = (0, 50000)
LINE_WIDTH_RANGE_M = (0, 50000)
MAIN_SENSORS = (0, 1, 2)


def now_ms_2000(now=None):
    """Milliseconds since 2000-01-01T00:00:00Z: the ICD's timestamp."""
    moment = now or datetime.now(timezone.utc)
    return int((moment - EPOCH_2000).total_seconds() * 1000)


def mission_shape(mission_type):
    """'line' or 'area' for a mission type, None for one with no fixed shape."""
    if mission_type in LINE_MISSION_TYPES:
        return 'line'
    if mission_type in AREA_MISSION_TYPES:
        return 'area'
    return None
