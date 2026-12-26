"""Missions of the ISDC close cluster: the stories of the 운용 시나리오 viewer
(solutions/satellite/verification/ui/odt/scenario/odt_scenario_data.js) that the twin computes,
under the viewer's ids, numbers and names. The 위성 시뮬레이션 offers four of them (SCENARIOS); three
are 결과 분석's representative missions (MISSIONS).

Each mission is an SdcRun of the four satellites of configuration.ISDC_CLUSTER at the viewer's
pass epoch, one second a step, run by the cluster's rules (cluster_functions.py) with routes in
the views. What a story takes as given is put into the run: data already on board, and its plan,
the faults it brings at set times (a cut link, a failed satellite and how its restart ends). A
Mission is told one step at a time, here all at once (play) or by the dashboard's session at the
pace it is watched (platform/server/web_dashboard/sdc_session.py), and can be judged at any
step from what the run records. Nothing in a run is random, so a mission played again gives the
same record, and one watched gives the record of one played here; each result says whether it did.

The stories, their checks and what they show are calculated in C++:
solutions/satellite/verification/runtime/include/.../missions.hpp and src/missions*.cpp. This file puts
together the configuration they run on.

    n1  A images 제주. The scene is analysed and kept, a copy goes A to B to D and down, and once
        down it is kept in orbit as the original and two copies.
    n2  D has three normal data waiting for the ground. A images 제주, finds an event and raises
        an urgent alert, which goes A to B to D and down before them.
    a1  A is sending a datum for the ground by way of B when the A-B link is cut for 300 s. A
        keeps it, goes round by C, and the ground checks its hash.
    a3  A holds an original, B and C its copies. B fails and its restart does not help; the
        copy it held is made again on D while the cluster's work goes on.

At this epoch A is over 제주 and D has been in contact with 대전 since 261 s before it (until
176 s after). A run starts at its epoch, so every mission starts there.
"""
from foundation.native import load
from solutions.satellite.verification.runtime.run import SdcRun
from solutions.satellite.mission_simulation.configuration import ISDC_CLUSTER, default_configuration, epoch_unix_s, validate

_native = load('satellite_missions')
EPOCH_UTC = '2027-04-05T02:00:00Z'
MODEL = '기준 모사: 원 궤도, 구형 지구, 4기 군집 규칙'
HORIZON_S, SCENE_MB = _native.HORIZON_S, _native.SCENE_MB
# The image selection AI at its inference target, 400 ms (본연구 자료 10쪽): a scene is analysed
# within the step it is asked for.
ANALYSIS_S = 0.4
DAEJEON = {'id': 'GS-DAEJEON', 'name': '대전', 'latitude_deg': 36.37, 'longitude_deg': 127.36, 'min_elevation_deg': 10}
JEJU = {'id': 'TG-JEJU', 'name': '제주', 'latitude_deg': 33.36, 'longitude_deg': 126.53, 'radius_km': 50}
NAMES = {item['id']: item['name'] for item in ISDC_CLUSTER}
# What the 위성 시뮬레이션 offers, in this order: number, name, kind and situation by id, the viewer's.
SCENARIOS = _native.SCENARIOS
FIELDS = ('no', 'name', 'kind')
# 결과 분석's representative missions: the stories the first stage is judged on.
MISSIONS = {key: {field: SCENARIOS[key][field] for field in FIELDS} for key in ('n2', 'a1', 'a3')}


def choices():
    """The scenarios a run can be started from, for the screen to offer."""
    return [{'id': key, **{field: value[field] for field in FIELDS}} for key, value in SCENARIOS.items()]


def configuration_of(mission_id):
    """What a mission runs on, and where in the pass it starts."""
    config = default_configuration()
    config['scenario'].update(id=f'ISDC-{mission_id.upper()}', name=SCENARIOS[mission_id]['name'], epoch_utc=EPOCH_UTC, step_s=1)
    config['constellation'].update(layout='orbits', orbits=[dict(orbit) for orbit in ISDC_CLUSTER])
    config['stations'], config['targets'] = [dict(DAEJEON)], [dict(JEJU)] if mission_id in _native.IMAGING else []
    config['parameters']['observation']['scene_mb'] = SCENE_MB
    config['parameters']['mission']['analysis_s_per_mb'] = ANALYSIS_S / SCENE_MB
    checked = validate(config)
    start_s = _native.start_s(mission_id, checked, epoch_unix_s(checked), JEJU)
    config['scenario']['duration_s'] = start_s + HORIZON_S
    return config, start_s


class Mission(_native.Mission):
    """One story on its run. advance() follows each step of the run, tell(steps) and play() do both;
    judge(), entry() and live() say at any step how it stands. A story not told by its horizon has failed."""

    def __init__(self, mission_id, run_id=None, priority=True, reroute=True, rereplicate=True):
        if mission_id not in SCENARIOS:
            raise ValueError(f'모르는 임무: {mission_id}')
        self.priority, self.reroute, self.rereplicate = priority, reroute, rereplicate
        config, start_s = configuration_of(mission_id)
        functions = _native.functions_of(mission_id, bool(priority), bool(reroute), bool(rereplicate), JEJU['id'])
        self.run = SdcRun(config, run_id or config['scenario']['id'], functions=functions, routes=True)
        super().__init__(mission_id, self.run, start_s, JEJU['id'])


def begin(mission_id, run_id=None, priority=True, reroute=True, rereplicate=True):
    """A mission at its start, to be told step by step. `priority`, `reroute` and `rereplicate`
    switch off the cluster rule a story depends on (n2, a1, a3), to show that its check then fails."""
    return Mission(mission_id, run_id, priority=priority, reroute=reroute, rereplicate=rereplicate)


def play(mission_id, priority=True, reroute=True, rereplicate=True):
    """Play one mission once, to the end."""
    mission = begin(mission_id, priority=priority, reroute=reroute, rereplicate=rereplicate)
    mission.play()
    return mission


def run_mission(mission_id, priority=True, reroute=True, rereplicate=True):
    """One mission's result, played twice to show that its record comes out the same."""
    first, second = (play(mission_id, priority, reroute, rereplicate) for _ in range(2))
    return {**first.entry(), 'same_log': first.digest() == second.digest()}


def run_missions():
    """The representative missions as one document (schema_version 1)."""
    return {'schema_version': 1, 'model': MODEL, 'epoch_utc': EPOCH_UTC,
            'satellites': [{'id': item['id'], 'name': item['name']} for item in ISDC_CLUSTER],
            'missions': [run_mission(mission_id) for mission_id in MISSIONS]}
