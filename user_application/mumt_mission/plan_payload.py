"""What one MUMT run is given to carry out: every aircraft's routes, the mission each route
serves, and the reference points of the package.

Ported from DSS_KU `modules/sim/mission/mission_plan_loader.py` (`build_mission_plan_payload`,
v1.7.69). There the SIM read these from the shared scenario folder when an 0903 named a mission
plan; here they are handed over as values. A DSS_KU run folder (`Logs/Scenario_*/SBC3`) still
reads as it is (`read_run_folder`), so a run DSS_KU planned can be carried out here unchanged.

The payload keeps DSS_KU's keys: flightPaths, inputMissionPlans, individualMissionPlans,
takeOverInfoList, handOverInfoList, rtbCoordinateList, plus missionPlanID, pathMissionIndex,
donePathIds and missingPathIds.
"""
import json
from pathlib import Path


def _int(value):
    try:
        return int(value)
    except (TypeError, ValueError):
        return None


def _get(mapping, *keys):
    for key in keys:
        if isinstance(mapping, dict) and key in mapping and mapping[key] is not None:
            return mapping[key]
    return None


def _list(mapping, *keys):
    value = _get(mapping, *keys)
    return value if isinstance(value, list) else []


def path_mission_index(individual_plans):
    """pathID -> {pathID, aircraftID, inputMissionID, individualMissionID, order}."""
    index = {}
    for plan in individual_plans:
        if not isinstance(plan, dict):
            continue
        aircraft = _int(_get(plan, 'aircraftID', 'AircraftID'))
        for order, mission in enumerate(_list(plan, 'individualMissionList', 'IndividualMissionList'), start=1):
            if not isinstance(mission, dict):
                continue
            path_id = _int(_get(mission, 'pathID', 'PathID'))
            if path_id is None:
                continue
            related = _get(mission, 'relatedMission', 'RelatedMission') or {}
            index[path_id] = {'pathID': path_id, 'aircraftID': aircraft,
                              'inputMissionID': _int(_get(related, 'inputMissionID', 'InputMissionID')
                                                     or _get(mission, 'inputMissionID', 'InputMissionID')),
                              'individualMissionID': _int(_get(mission, 'individualMissionID', 'IndividualMissionID')),
                              'order': order}
    return index


def build_payload(mission_plan, individual_plans, flight_paths, input_plan=None, reference=None):
    """The payload of one mission plan, from its documents."""
    individual_plans = [plan for plan in individual_plans or [] if isinstance(plan, dict)]
    wanted = {_int(_get(entry, 'individualMissionPackageID', 'IndividualMissionPackageID'))
              for entry in _list(mission_plan or {}, 'aircraftList', 'AircraftList') if isinstance(entry, dict)}
    wanted.discard(None)
    if wanted:
        individual_plans = [plan for plan in individual_plans
                            if _int(_get(plan, 'individualMissionPackageID', 'IndividualMissionPackageID')) in wanted]
    index = path_mission_index(individual_plans)
    by_id = {}
    for path in flight_paths or []:
        path_id = _int(_get(path, 'pathID', 'PathID')) if isinstance(path, dict) else None
        if path_id is not None:
            by_id[path_id] = path
    done = {}
    for plan in individual_plans:
        for mission in _list(plan, 'individualMissionList', 'IndividualMissionList'):
            path_id = _int(_get(mission, 'pathID', 'PathID')) if isinstance(mission, dict) else None
            if path_id is None:
                continue
            finished = bool(mission.get('isDone', False))
            # A path that any unfinished mission still uses stays to be flown.
            done[path_id] = finished if path_id not in done else (done[path_id] and finished)
    reference = reference or {}
    return {
        'missionPlanID': _int(_get(mission_plan or {}, 'missionPlanID', 'MissionPlanID')),
        'inputMissionPackageID': _int(_get(mission_plan or {}, 'inputMissionPackageID', 'InputMissionPackageID')
                                      or _get(input_plan or {}, 'inputMissionPackageID', 'InputMissionPackageID')),
        'flightPaths': [by_id[path_id] for path_id in sorted(by_id) if path_id in index or not index],
        'inputMissionPlans': [input_plan] if input_plan else [],
        'individualMissionPlans': individual_plans,
        'takeOverInfoList': _list(reference, 'takeOverInfoList', 'TakeOverInfoList'),
        'handOverInfoList': _list(reference, 'handOverInfoList', 'HandOverInfoList'),
        'rtbCoordinateList': _list(reference, 'rtbCoordinateList', 'RTBCoordinateList'),
        'pathMissionIndex': index,
        'donePathIds': sorted(path_id for path_id, finished in done.items() if finished),
        'missingPathIds': sorted(path_id for path_id in index if path_id not in by_id),
    }


def _read(path):
    try:
        value = json.loads(Path(path).read_text(encoding='utf-8'))
    except (OSError, ValueError):
        return {}
    return value if isinstance(value, dict) else {}


def _latest(folder):
    files = sorted(Path(folder).glob('*.json'), key=lambda path: path.stat().st_mtime) if Path(folder).is_dir() else []
    return _read(files[-1]) if files else {}


def read_run_folder(folder, mission_plan_id=None):
    """The payload of a DSS_KU run folder (its `SBC3` level): the mission plan named, or the
    latest one there, with its routes, the input plan and the reference it was made from, and
    the targets the run knew (DSS_Internal/targetInfo.json) under 'targets'."""
    base = Path(folder)
    if not (base / 'MissionPlan').is_dir():
        raise ValueError('MissionPlan 폴더가 없는 실행 폴더입니다.')
    plan = _read(base / 'MissionPlan' / f'{int(mission_plan_id)}.json') if mission_plan_id is not None else _latest(base / 'MissionPlan')
    if not plan:
        raise ValueError('MissionPlan을 읽을 수 없습니다.')
    individuals = [_read(base / 'IndividualMissionPlan' / f'{_int(_get(entry, "individualMissionPackageID"))}.json')
                   for entry in _list(plan, 'aircraftList', 'AircraftList') if isinstance(entry, dict)]
    individuals = [entry for entry in individuals if entry]
    paths = [_read(base / 'FlightPath' / f'{path_id}.json') for path_id in sorted(path_mission_index(individuals))]
    package = _int(_get(plan, 'inputMissionPackageID', 'InputMissionPackageID'))
    input_plan = (_read(base / 'InputMissionPlan' / f'{package}.json') if package is not None else {}) or _latest(base / 'InputMissionPlan')
    reference_id = _int(_get(plan, 'missionReferencePackageID', 'MissionReferencePackageID'))
    reference = (_read(base / 'MissionReferenceInfo' / f'{reference_id}.json') if reference_id is not None else {}) \
        or _latest(base / 'MissionReferenceInfo')
    payload = build_payload(plan, individuals, [path for path in paths if path], input_plan, reference)
    targets = _read(base / 'DSS_Internal' / 'targetInfo.json').get('targetList')
    payload['targets'] = list(targets.values()) if isinstance(targets, dict) else (targets if isinstance(targets, list) else [])
    return payload
