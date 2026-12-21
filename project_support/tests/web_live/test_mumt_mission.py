"""MUMT mission authoring (user_application/mumt_mission/mission_input.py) and saved plans
(data/simulation/mumt_mission_records.py): the 0201/0203/TargetInfo documents DSS_KU made,
made the same way here and read back."""
import json

import pytest

from data.simulation.mumt_mission_records import MumtMissionRecords, sanitize_name
from digital_twin.contracts.mumt import mission_shape, now_ms_2000
from user_application.mumt_mission.mission_input import (
    area_self_intersects, build_documents, normalize_area_points, plan_notes, state_from_documents, validate_state,
)


def point(lat, lon, **extra):
    return {'latitude': lat, 'longitude': lon, **extra}


def square(lat, lon, size=0.01):
    return [point(lat, lon), point(lat, lon + size), point(lat + size, lon + size), point(lat + size, lon)]


def plan():
    return {
        'packageID': 7, 'packageType': 2, 'demEnabled': True, 'refAgl': 300, 'missionAlt': 450,
        'areaLower': 100, 'areaUpper': 3000,
        'takeOver': [point(38.0, 127.0), point(38.0, 127.01), point(38.0, 127.02)],
        'handOver': [point(38.1, 127.0), point(38.1, 127.01), point(38.1, 127.02)],
        'rtb': [point(37.9, 127.0)],
        'flightAreas': [square(37.95, 126.95, 0.3)],
        'prohibitedAreas': [square(38.05, 127.05, 0.02)],
        'missions': [
            {'inputMissionType': 1, 'regionType': 3, 'lineList': [{'width': 800, 'points': [point(38.0, 127.0), point(38.05, 127.05)]}]},
            {'inputMissionType': 2, 'regionType': 6, 'areaList': [{'isHole': False, 'points': square(38.06, 127.06)}]},
        ],
        'targets': [{'targetType': 3, 'inputMissionID': 2, 'location': point(38.065, 127.065)}],
    }


def ground(lat, lon):
    # A slope: 100 m at 127°E rising 10 m per 0.01°.
    return 100 + (lon - 127.0) * 1000


def test_documents_carry_the_icd_fields_and_heights_above_the_ground():
    documents = build_documents(plan(), 7, ground=ground, timestamp=12345)
    plan_0201, ref_0203, targets = documents['0201'], documents['0203'], documents['TargetInfo']
    assert plan_0201['inputMissionPackageID'] == 7 and plan_0201['inputMissionPackageType'] == 2
    assert plan_0201['timestamp'] == ref_0203['timestamp'] == ref_0203['inputTimestamp'] == 12345
    assert [entry['aircraftID'] for entry in plan_0201['availableAircraftList']] == [1, 2, 3, 4, 5, 6]
    assert [mission['inputMissionID'] for mission in plan_0201['inputMissionList']] == [1, 2]
    line = plan_0201['inputMissionList'][0]['missionDetail']['lineList'][0]
    assert line['width'] == 800 and [c['altitude'] for c in line['coordinateList']] == [450, 450], '0201 is flown at its own altitude'
    # The 0203 points are the reference AGL above the ground; UAVs 4, 5, 6 in order.
    assert [entry['aircraftID'] for entry in ref_0203['takeOverInfoList']] == [4, 5, 6]
    assert [entry['coordinate']['altitude'] for entry in ref_0203['takeOverInfoList']] == [400, 410, 420]
    assert ref_0203['flightAreaList'][0]['flightAreaID'] == 1
    assert ref_0203['flightAreaList'][0]['altitudeLimits'] == {'lowerLimit': 100, 'upperLimit': 3000}
    assert targets['targetList'][0]['inputMissionID'] == 2 and targets['targetList'][0]['location']['altitude'] == 165
    assert targets['targetList'][0]['path'] == [targets['targetList'][0]['location']]


def test_a_saved_plan_opens_as_it_was_saved():
    documents = build_documents(plan(), 7, ground=ground)
    state = state_from_documents(documents['0201'], documents['0203'], documents['TargetInfo'], ground=ground)
    assert state['packageID'] == 7 and state['packageType'] == 2
    assert state['refAgl'] == 300, 'the AGL is read back from the heights over the same ground'
    assert state['missionAlt'] == 450 and (state['areaLower'], state['areaUpper']) == (100, 3000)
    assert len(state['takeOver']) == 3 and len(state['flightAreas']) == 1
    assert state['missions'][1]['areaList'][0]['points'][0]['latitude'] == 38.06
    assert state['targets'][0]['targetType'] == 3
    again = build_documents(state, 7, ground=ground, timestamp=documents['0201']['timestamp'])
    assert again['0201'] == documents['0201'] and again['0203'] == documents['0203']


def test_upper_camel_case_documents_from_other_tools_read_too():
    upper = {'InputMissionPackageID': 3, 'InputMissionPackageType': 4, 'InputMissionList': [
        {'InputMissionType': 3, 'RegionType': 7, 'MissionDetail': {'AreaList': [
            {'IsHole': True, 'CoordinateList': [{'Latitude': 1, 'Longitude': 2, 'Altitude': 5}] * 3}]}}]}
    state = state_from_documents(upper, {'RTBCoordinateList': [{'Latitude': 1, 'Longitude': 2}]})
    assert state['packageType'] == 4 and state['missions'][0]['areaList'][0]['isHole'] is True
    assert state['missionAlt'] == 5 and state['rtb'] == [{'latitude': 1.0, 'longitude': 2.0}]


def test_without_the_ground_the_agl_is_the_altitude():
    state = plan()
    state['demEnabled'] = False
    ref = build_documents(state, 7, ground=ground)['0203']
    assert {entry['coordinate']['altitude'] for entry in ref['takeOverInfoList']} == {300}


@pytest.mark.parametrize(('change', 'message'), [
    (lambda s: s['takeOver'].pop(), 'TakeOverInfoList'), (lambda s: s['handOver'].pop(), 'HandOverInfoList'),
    (lambda s: s.update(rtb=[]), 'RTBCoordinateList'), (lambda s: s.update(flightAreas=[]), 'FlightAreaList'),
    (lambda s: s.update(prohibitedAreas=[]), 'ProhibitedAreaList'), (lambda s: s.update(missions=[]), 'InputMissionList'),
])
def test_a_plan_missing_a_part_is_refused_with_dss_ku_words(change, message):
    state = plan()
    change(state)
    with pytest.raises(ValueError, match=message):
        validate_state(state)


def test_a_bow_tie_area_is_put_in_order_around_its_centre():
    crossed = [point(0, 0), point(1, 1), point(1, 0), point(0, 1)]
    assert area_self_intersects(crossed)
    assert not area_self_intersects(normalize_area_points(crossed))
    assert normalize_area_points(square(0, 0)) == square(0, 0), 'a clean polygon is kept as drawn'


def test_the_shape_contract_is_told_not_refused():
    state = plan()
    state['missions'][0] = {'inputMissionType': 1, 'regionType': 3, 'areaList': [{'points': square(0, 0)}]}
    state['targets'][0]['inputMissionID'] = 9
    notes = plan_notes(state)
    assert any('lineList' in note for note in notes) and any('관련 임무 9' in note for note in notes)
    assert mission_shape(1) == 'line' and mission_shape(7) == 'line' and mission_shape(4) == 'area' and mission_shape(0) is None
    documents = build_documents(state, 7)
    assert documents['TargetInfo']['targetList'][0]['inputMissionID'] == 1, 'an unknown mission falls back to the first'


def test_the_icd_time_counts_from_2000():
    from datetime import datetime, timezone
    assert now_ms_2000(datetime(2000, 1, 1, 0, 0, 1, tzinfo=timezone.utc)) == 1000


def test_saved_plans_live_in_one_folder_each_and_number_on(tmp_path):
    records = MumtMissionRecords(tmp_path / 'workspace', examples=tmp_path / 'examples')
    example = tmp_path / 'examples' / 'Type2_Test_1'
    example.mkdir(parents=True)
    documents = build_documents(plan(), 41, ground=ground)
    for prefix in ('0201', '0203'):
        (example / f'{prefix}_Type2_Test_1.json').write_text(json.dumps(documents[prefix]), encoding='utf-8')
    assert records.next_package_id() == 42, 'counted on from the examples too'
    row = records.save('정찰 1안', build_documents(plan(), 42, ground=ground))
    assert row['key'] == 'saved:정찰_1안' and row['missionCount'] == 2 and row['targetCount'] == 1 and row['writable']
    assert sorted(path.name for path in (tmp_path / 'workspace/mumt/missions/정찰_1안').iterdir()) == [
        '0201_정찰_1안.json', '0203_정찰_1안.json', 'TargetInfo_정찰_1안.json']
    assert [entry['key'] for entry in records.list()] == ['saved:정찰_1안', 'example:Type2_Test_1']
    assert records.read('example:Type2_Test_1')['documents']['TargetInfo'] == {}
    assert records.next_package_id() == 43
    # Saving under the same name replaces the plan, leaving nothing half-written behind.
    records.save('정찰 1안', build_documents({**plan(), 'targets': []}, 42))
    assert records.list()[0]['targetCount'] == 0
    assert [path.name for path in (tmp_path / 'workspace/mumt/missions').iterdir()] == ['정찰_1안']
    for bad in ('saved:../examples/Type2_Test_1', 'example:..', 'nowhere:x', 'saved:'):
        with pytest.raises(ValueError):
            records.read(bad)
    with pytest.raises(ValueError):
        records.delete('example:Type2_Test_1')
    records.delete('saved:정찰_1안')
    assert [entry['key'] for entry in records.list()] == ['example:Type2_Test_1']
    with pytest.raises(ValueError, match='0201'):
        records.save('x', {'0203': {}})


class SlopeDem:
    """A ground of 100 m at 127°E rising 10 m per 0.01° east, kept on EGM96."""

    def sample_msl(self, lon, lat):
        return 100 + (lon - 127.0) * 1000


def planning_app(tmp_path, dem=SlopeDem()):
    from fastapi import FastAPI
    from fastapi.testclient import TestClient
    from communication.web.domains.mumt.mission_routes import create_mumt_mission_router
    from user_application.apps.web_dashboard.domains.mumt.planning import MumtPlanning
    planning = MumtPlanning(MumtMissionRecords(tmp_path / 'workspace', examples=tmp_path / 'examples'), dem=dem)
    app = FastAPI()
    app.include_router(create_mumt_mission_router(planning))
    return TestClient(app), planning


def test_the_planning_api_saves_opens_and_reads_the_ground(tmp_path):
    client, _planning = planning_app(tmp_path)
    catalog = client.get('/api/mumt/catalog').json()
    assert catalog['missionTypes']['2'] == '협업수색공격임무' and catalog['demAvailable'] is True
    assert [region['id'] for region in catalog['missionRegions']] == ['inje', 'hongik', 'jipo']
    assert client.get('/api/mumt/elevation', params={'lat': 38, 'lon': 127.01}).json() == {'ground': 110.0}
    assert client.get('/api/mumt/elevation', params={'lat': 91, 'lon': 127}).status_code == 400
    state = plan()
    state['packageID'] = None
    saved = client.post('/api/mumt/plans', json={'name': '정찰 1안', 'state': state}).json()
    assert saved['row']['key'] == 'saved:정찰_1안' and saved['state']['packageID'] == 1
    documents = MumtMissionRecords(tmp_path / 'workspace').read('saved:정찰_1안')['documents']
    assert documents['0203']['takeOverInfoList'][0]['coordinate']['altitude'] == 400, 'the AGL above the server\'s ground'
    assert [row['key'] for row in client.get('/api/mumt/plans').json()['plans']] == ['saved:정찰_1안']
    opened = client.get('/api/mumt/plans/saved:정찰_1안').json()
    assert opened['state']['refAgl'] == 300 and opened['writable'] is True and len(opened['state']['missions']) == 2
    from_files = client.post('/api/mumt/plans/documents', json={'documents': documents}).json()
    assert from_files['state']['packageID'] == 1 and from_files['notes'] == []
    assert client.post('/api/mumt/plans/documents', json={'documents': {'0201': documents['0201']}}).status_code == 400
    refused = client.post('/api/mumt/plans', json={'name': 'x', 'state': {**state, 'rtb': []}})
    assert refused.status_code == 400 and 'RTBCoordinateList' in refused.json()['error']
    # Writing needs the dashboard's own origin.
    assert client.post('/api/mumt/plans', json={'name': 'x', 'state': state},
                       headers={'origin': 'http://elsewhere.example'}).status_code == 403
    assert client.delete('/api/mumt/plans/saved:정찰_1안', headers={'origin': 'http://elsewhere.example'}).status_code == 403
    assert client.delete('/api/mumt/plans/saved:정찰_1안').status_code == 200
    assert client.get('/api/mumt/plans/saved:정찰_1안').status_code == 404


def test_without_the_ground_package_the_page_is_told(tmp_path):
    client, planning = planning_app(tmp_path, dem=None)
    assert client.get('/api/mumt/catalog').json()['demAvailable'] is False
    assert client.get('/api/mumt/elevation', params={'lat': 38, 'lon': 127}).json() == {'ground': None}
    assert planning.save('a', plan())['row']['key'] == 'saved:a'


def test_the_shipped_examples_open(tmp_path):
    from pathlib import Path
    from user_application.apps.web_dashboard.domains.mumt.planning import MumtPlanning
    examples = Path(__file__).resolve().parents[3] / 'data/simulation/examples/mumt'
    planning = MumtPlanning(MumtMissionRecords(tmp_path, examples=examples))
    rows = planning.list()
    # DSS_KU's five test scenarios, and one of ours: the Type 2 plan with enemy placed in its areas.
    assert sorted(row['name'] for row in rows) == sorted([f'Type{n}_Test_1' for n in range(1, 6)] + ['Type2_Targets_1'])
    assert all(not row['writable'] for row in rows)
    targets = planning.records.read('example:Type2_Targets_1')['documents']['TargetInfo']['targetList']
    assert len(targets) == 5 and {target['inputMissionID'] for target in targets} == {3, 5}
    for row in rows:
        state = planning.open(row['key'])['state']
        assert state['packageType'] == int(row['name'][4]) and state['missions'], row['name']


def test_names_are_made_safe_for_a_folder():
    assert sanitize_name('  a/b:c*  d  ') == 'a_b_c__d', 'DSS_KU\'s own rule, so names match across the two'
    assert sanitize_name('..') != '..' and sanitize_name('')
