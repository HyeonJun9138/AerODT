"""What a MUMT run is given to carry out (user_application/mumt_mission/plan_payload.py): a DSS_KU
run folder read as it is, and the stand-in planner's routes (standin_planner.py) for a plan made on
the planning screen, in the same shape."""
import json
import math
from pathlib import Path

import pytest

from user_application.mumt_mission.plan_payload import build_payload, path_mission_index, read_run_folder
from user_application.mumt_mission.standin_planner import plan_routes

ROOT = Path(__file__).resolve().parents[3]
EXAMPLES = ROOT / 'data/simulation/examples/mumt'
GROUND_M = 200.0


def write(path, value):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(value), encoding='utf-8')


def waypoint(number, lat, lon):
    return {'waypointID': number, 'coordinate': {'latitude': lat, 'longitude': lon, 'altitude': 900}, 'nextWaypointID': 0}


def run_folder(base):
    write(base / 'MissionPlan/700000001.json', {
        'missionPlanID': 700000001, 'inputMissionPackageID': 5, 'missionReferencePackageID': 9,
        'aircraftList': [{'aircraftID': 4, 'individualMissionPackageID': 804}, {'aircraftID': 1, 'individualMissionPackageID': 801}]})
    write(base / 'IndividualMissionPlan/804.json', {'individualMissionPackageID': 804, 'aircraftID': 4, 'individualMissionList': [
        {'individualMissionID': 41, 'isDone': True, 'relatedMission': {'inputMissionID': 1}, 'pathID': 4001},
        {'individualMissionID': 42, 'isDone': False, 'relatedMission': {'inputMissionID': 2}, 'pathID': 4002}]})
    write(base / 'IndividualMissionPlan/801.json', {'individualMissionPackageID': 801, 'aircraftID': 1, 'individualMissionList': [
        {'individualMissionID': 11, 'relatedMission': {'inputMissionID': 1}, 'pathID': 1001}]})
    # A plan the mission plan does not name is not read.
    write(base / 'IndividualMissionPlan/805.json', {'individualMissionPackageID': 805, 'aircraftID': 5, 'individualMissionList': [
        {'individualMissionID': 51, 'relatedMission': {'inputMissionID': 1}, 'pathID': 5001}]})
    write(base / 'FlightPath/4001.json', {'pathID': 4001, 'waypointList': [waypoint(1, 38.0, 127.0)]})
    write(base / 'FlightPath/4002.json', {'pathID': 4002, 'waypointList': [waypoint(2, 38.1, 127.1)]})
    write(base / 'FlightPath/5001.json', {'pathID': 5001, 'waypointList': [waypoint(3, 38.2, 127.2)]})
    write(base / 'InputMissionPlan/5.json', {'inputMissionPackageID': 5, 'inputMissionList': []})
    write(base / 'MissionReferenceInfo/9.json', {'missionReferencePackageID': 9,
                                                 'takeOverInfoList': [{'aircraftID': 4, 'coordinate': {'latitude': 38, 'longitude': 127}}],
                                                 'handOverInfoList': [], 'rtbCoordinateList': [{'latitude': 37.9, 'longitude': 127}]})
    write(base / 'DSS_Internal/targetInfo.json', {'targetList': {'1': {'targetID': 1, 'targetType': 3}}})
    return base


def test_a_dss_ku_run_folder_reads_as_one_payload(tmp_path):
    payload = read_run_folder(run_folder(tmp_path / 'SBC3'))
    assert payload['missionPlanID'] == 700000001 and payload['inputMissionPackageID'] == 5
    assert [path['pathID'] for path in payload['flightPaths']] == [4001, 4002]
    assert [plan['aircraftID'] for plan in payload['individualMissionPlans']] == [4, 1]
    assert payload['donePathIds'] == [4001]
    # The LAH route was never written: the run is told, not left guessing.
    assert payload['missingPathIds'] == [1001]
    assert payload['pathMissionIndex'][4002] == {'pathID': 4002, 'aircraftID': 4, 'inputMissionID': 2, 'individualMissionID': 42, 'order': 2}
    assert payload['inputMissionPlans'] == [{'inputMissionPackageID': 5, 'inputMissionList': []}]
    assert payload['takeOverInfoList'][0]['aircraftID'] == 4 and payload['rtbCoordinateList'][0]['latitude'] == 37.9
    assert payload['targets'] == [{'targetID': 1, 'targetType': 3}]
    # Naming the plan reads the same one.
    assert read_run_folder(tmp_path / 'SBC3', mission_plan_id=700000001)['flightPaths'] == payload['flightPaths']


def test_a_folder_without_a_mission_plan_is_refused(tmp_path):
    with pytest.raises(ValueError):
        read_run_folder(tmp_path)


def test_a_path_two_missions_share_stays_to_fly_until_both_are_done():
    plans = [{'aircraftID': 4, 'individualMissionList': [
        {'individualMissionID': 1, 'isDone': True, 'relatedMission': {'inputMissionID': 1}, 'pathID': 7},
        {'individualMissionID': 2, 'isDone': False, 'relatedMission': {'inputMissionID': 2}, 'pathID': 7}]}]
    payload = build_payload({'missionPlanID': 1}, plans, [{'pathID': 7}])
    assert payload['donePathIds'] == [] and payload['missingPathIds'] == []
    assert path_mission_index(plans)[7]['inputMissionID'] == 2, 'the later mission on the path is the one it serves'


def example(name):
    folder = EXAMPLES / name
    return (json.loads((folder / f'0201_{name}.json').read_text(encoding='utf-8')),
            json.loads((folder / f'0203_{name}.json').read_text(encoding='utf-8')))


def routes_by_aircraft(payload):
    order = {path_id: entry['order'] for path_id, entry in payload['pathMissionIndex'].items()}
    routes = {}
    for path in sorted(payload['flightPaths'], key=lambda p: (p['aircraftID'], order[p['pathID']])):
        routes.setdefault(path['aircraftID'], []).append(path.get('waypointList') or path.get('lahWaypointList'))
    return routes


def at(waypoint, coordinate):
    here = waypoint['coordinate']
    return abs(here['latitude'] - coordinate['latitude']) < 1e-6 and abs(here['longitude'] - coordinate['longitude']) < 1e-6


def inside(point, ring, slack_deg=1e-6):
    """In the polygon, or on its edge within the slack (a strip ends on the edge)."""
    lon, lat = point['longitude'], point['latitude']
    corners = [(p['longitude'], p['latitude']) for p in ring]
    crossings = 0
    for (x1, y1), (x2, y2) in zip(corners, corners[1:] + corners[:1]):
        if (y1 > lat) != (y2 > lat) and lon < x1 + (lat - y1) * (x2 - x1) / (y2 - y1):
            crossings += 1
        dx, dy = x2 - x1, y2 - y1
        t = max(0.0, min(1.0, ((lon - x1) * dx + (lat - y1) * dy) / ((dx * dx + dy * dy) or 1.0)))
        if math.hypot(lon - (x1 + t * dx), lat - (y1 + t * dy)) < slack_deg:
            return True
    return crossings % 2 == 1


@pytest.mark.parametrize('name', [f'Type{n}_Test_1' for n in range(1, 6)])
def test_the_standin_planner_routes_every_aircraft_from_take_over_to_hand_over(name):
    plan_0201, reference = example(name)
    payload = plan_routes(plan_0201, reference, ground=lambda lat, lon: GROUND_M)
    assert payload['planner'] == 'standin' and payload['missingPathIds'] == []
    routes = routes_by_aircraft(payload)
    assert sorted(routes) == [1, 2, 3, 4, 5, 6]
    mission_ids = {mission['inputMissionID'] for mission in plan_0201['inputMissionList']}
    assert {entry['inputMissionID'] for entry in payload['pathMissionIndex'].values()} <= mission_ids
    take_over = {entry['aircraftID']: entry['coordinate'] for entry in reference['takeOverInfoList']}
    hand_over = {entry['aircraftID']: entry['coordinate'] for entry in reference['handOverInfoList']}
    rtb = reference['rtbCoordinateList'][0]
    for aircraft, paths in routes.items():
        first, last = paths[0][0], paths[-1][-1]
        if aircraft >= 4:
            assert at(first, take_over[aircraft]) and at(last, hand_over[aircraft]), aircraft
            assert all('waypointPassType' in point for path in paths for point in path)
        else:
            assert at(last, rtb), aircraft
            assert all(point['attack'] == {'targetID': 0, 'weaponType': 0} for path in paths for point in path)
        for path in paths:
            # Each waypoint names the next; the last names none.
            assert [point['nextWaypointID'] for point in path] == [point['waypointID'] for point in path[1:]] + [0]
            assert all(point['coordinate']['altitude'] > GROUND_M for point in path), 'nothing is flown into the ground'


def test_an_area_is_swept_by_the_uavs_with_the_camera_scanning_each_strip_while_the_lah_hold():
    plan_0201, reference = example('Type3_Test_1')
    payload = plan_routes(plan_0201, reference, ground=lambda lat, lon: GROUND_M)
    area_missions = {mission['inputMissionID']: mission for mission in plan_0201['inputMissionList']
                     if mission['missionDetail'].get('areaList')}
    assert area_missions
    for path in payload['flightPaths']:
        served = payload['pathMissionIndex'][path['pathID']]['inputMissionID']
        if served not in area_missions:
            continue
        rings = [area['coordinateList'] for area in area_missions[served]['missionDetail']['areaList'] if not area.get('isHole')]
        if path['aircraftID'] >= 4:
            scans = [point['filmingProperty'] for point in path['waypointList'] if point['filmingProperty']['operationMode'] == 2]
            assert scans, path['pathID']
            for scan in scans:
                raster = scan['lineSearch']['coordinateList']
                assert len(raster) >= 4 and scan['lineSearch']['searchSpeed'] >= 60, 'a zigzag swept at speed'
                assert all(point['altitude'] == GROUND_M for point in raster)
                assert all(any(inside(point, ring) for ring in rings) for point in raster)
            # Elsewhere the camera looks straight down.
            assert {point['filmingProperty']['operationMode'] for point in path['waypointList']} <= {2, 6}
        else:
            # DSS_KU writes a hover as hovering.time.
            assert any(point.get('hovering', {}).get('time', 0) > 0 for point in path['lahWaypointList'])


def test_a_line_is_flown_abreast_inside_its_corridor():
    plan_0201, reference = example('Type1_Test_1')
    payload = plan_routes(plan_0201, reference, ground=lambda lat, lon: GROUND_M)
    line_mission = next(m for m in plan_0201['inputMissionList'] if m['missionDetail'].get('lineList'))
    line = line_mission['missionDetail']['lineList'][0]
    start, width = line['coordinateList'][0], float(line['width'])
    firsts = []
    for path in payload['flightPaths']:
        if payload['pathMissionIndex'][path['pathID']]['inputMissionID'] != line_mission['inputMissionID']:
            continue
        points = path.get('waypointList') or path.get('lahWaypointList')
        # The UAVs' first route opens at their take-over point; the line starts after it.
        on_line = points[1] if path['aircraftID'] >= 4 and len(points) > 1 and line_mission is plan_0201['inputMissionList'][0] else points[0]
        firsts.append(on_line['coordinate'])
    assert len(firsts) == 6
    lat0 = math.radians(start['latitude'])
    spread = [math.hypot((c['longitude'] - start['longitude']) * 111320 * math.cos(lat0), (c['latitude'] - start['latitude']) * 111320)
              for c in firsts]
    assert max(spread) <= width / 2 + 1 and len({round(s) for s in spread}) > 1
