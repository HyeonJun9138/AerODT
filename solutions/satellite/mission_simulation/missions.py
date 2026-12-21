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
import hashlib
import json

from solutions.satellite.verification.runtime.run import SdcRun
from solutions.satellite.mission_simulation import orbit as geometry
from solutions.satellite.mission_simulation.cluster_functions import ClusterFunctions
from solutions.satellite.mission_simulation.configuration import ISDC_CLUSTER, default_configuration, epoch_unix_s, validate

EPOCH_UTC = '2027-04-05T02:00:00Z'
MODEL = '기준 모사: 원 궤도, 구형 지구, 4기 군집 규칙'
HORIZON_S = 120.0           # a story not told by then has failed
SCENE_MB = 150.0
# The image selection AI at its inference target, 400 ms (본연구 자료 10쪽): a scene is analysed
# within the step it is asked for.
ANALYSIS_S = 0.4
LEAD_S = 20.0               # a1: start this long before D sees the station, if it does not yet
CUT_AFTER_S, CUT_S = 3.0, 300.0
RESTART_AFTER_S = 10.0
DOWN_S = 3600.0             # a3: B stays down for the whole mission
DAEJEON = {'id': 'GS-DAEJEON', 'name': '대전', 'latitude_deg': 36.37, 'longitude_deg': 127.36, 'min_elevation_deg': 10}
JEJU = {'id': 'TG-JEJU', 'name': '제주', 'latitude_deg': 33.36, 'longitude_deg': 126.53, 'radius_km': 50}
NAMES = {item['id']: item['name'] for item in ISDC_CLUSTER}
# What the 위성 시뮬레이션 offers, in this order. Number, name and situation are the viewer's.
SCENARIOS = {
    'n1': {'no': '정상 1', 'name': '기본 흐름', 'kind': 'normal', 'situation': '위성 A가 촬영 지역 위를 지남'},
    'n2': {'no': '정상 2', 'name': '긴급 이벤트 우선', 'kind': 'normal', 'situation': '위성 D에 일반 데이터 3건이 전송 대기 중'},
    'a1': {'no': '비정상 1', 'name': '위성 간 링크 단절', 'kind': 'abnormal', 'situation': '위성 A가 B로 데이터를 보내는 중'},
    'a3': {'no': '비정상 3', 'name': '노드 장애', 'kind': 'abnormal', 'situation': '원본 A, 사본 B와 C를 저장한 상태'},
}
FIELDS = ('no', 'name', 'kind')
# 결과 분석's representative missions: the stories the first stage is judged on.
MISSIONS = {key: {field: SCENARIOS[key][field] for field in FIELDS} for key in ('n2', 'a1', 'a3')}


def choices():
    """The scenarios a run can be started from, for the screen to offer."""
    return [{'id': key, **{field: value[field] for field in FIELDS}} for key, value in SCENARIOS.items()]


# ---- where a mission starts
def _first_second(holds, limit_s=6000):
    for second in range(limit_s + 1):
        if holds(float(second)):
            return float(second)
    raise ValueError('이 통과에서는 임무 조건이 맞지 않습니다.')


def _start_s(mission_id, config):
    """Where in the pass a mission starts: n1, n2 and a3 one second before A's ground point enters
    제주's circle, so the first step images it; a1 some seconds before D sees 대전."""
    orbits = {identifier: orbit for identifier, _plane, _slot, orbit in geometry.members_of(config['constellation'])}
    epoch = epoch_unix_s(config)

    def fixed(satellite, seconds):
        return geometry.earth_fixed_state(orbits[satellite], epoch, seconds)[0]
    if mission_id == 'a1':
        station = geometry.surface_point(DAEJEON['latitude_deg'], DAEJEON['longitude_deg'])
        seen = _first_second(lambda t: geometry.elevation_deg(station, fixed('SAT-D', t)) >= DAEJEON['min_elevation_deg'])
        return max(0.0, seen - LEAD_S)

    def over(t):
        latitude, longitude, _height = geometry.geodetic(fixed('SAT-A', t))
        return geometry.ground_distance_m(latitude, longitude, JEJU['latitude_deg'], JEJU['longitude_deg']) \
            <= JEJU['radius_km'] * 1000.0
    return max(0.0, _first_second(over) - 1.0)


def _seconds(value):
    return f'{value:g} s'


def _ranks(ranks):
    if not ranks:
        return None
    if ranks == list(range(ranks[0], ranks[-1] + 1)) and len(ranks) > 1:
        return f'{ranks[0]}~{ranks[-1]}번째'
    return f'{", ".join(str(rank) for rank in ranks)}번째'


def _check(name, passed, value, target=None):
    return {'name': name, 'passed': bool(passed), 'value': value, 'target': target}


class Mission:
    """One story on its run. Built where the story starts, with what it takes as given on board.
    advance() follows each step of the run: what is stored is measured, the plan is carried out
    where its time has come, and the story is followed until it is told. judge() says at any step
    how each check stands; a story not told by its horizon has failed."""

    targets = ()

    def __init__(self, mission_id, run_id=None, priority=True, reroute=True, rereplicate=True):
        self.id, self.priority, self.reroute, self.rereplicate = mission_id, priority, reroute, rereplicate
        self.peak_mb, self.told_s = 0.0, None
        # The faults the story brings, at seconds from its start; each says when it was carried out.
        self.plan = []
        self.run, self.start_s = self._setup(run_id)
        self.seed()
        self.measure()
        self.due()

    # ---- building
    def functions(self):
        return ClusterFunctions()

    def seed(self):
        """What is on board when the story starts."""

    def _setup(self, run_id):
        config = default_configuration()
        config['scenario'].update(id=f'ISDC-{self.id.upper()}', name=SCENARIOS[self.id]['name'], epoch_utc=EPOCH_UTC,
                                  step_s=1)
        config['constellation'].update(layout='orbits', orbits=[dict(orbit) for orbit in ISDC_CLUSTER])
        config['stations'], config['targets'] = [dict(DAEJEON)], [dict(target) for target in self.targets]
        config['parameters']['observation']['scene_mb'] = SCENE_MB
        config['parameters']['mission']['analysis_s_per_mb'] = ANALYSIS_S / SCENE_MB
        start = _start_s(self.id, validate(config))
        config['scenario']['duration_s'] = start + HORIZON_S
        run = SdcRun(config, run_id or config['scenario']['id'], functions=self.functions(), routes=True)
        while run.time_s < start:
            run.step(frozenset(run.order))   # before the mission nothing decides
        return run, start

    def plan_fault(self, at_s, kind, target, duration_s):
        self.plan.append({'at_s': float(at_s), 'kind': kind, 'target': target, 'duration_s': float(duration_s), 'done_s': None})

    def plan_restart(self, at_s, target, recovered):
        self.plan.append({'at_s': float(at_s), 'kind': 'restart', 'target': target, 'recovered': bool(recovered), 'done_s': None})

    # ---- telling
    @property
    def done(self):
        return self.told_s is not None

    def over(self):
        return self.run.time_s >= self.start_s + HORIZON_S

    @property
    def finished(self):
        return self.done or self.over()

    def advance(self):
        """What follows one step of the run."""
        self.measure()
        self.due()
        if self.told_s is None and self.follow():
            self.told_s = self.run.time_s

    def measure(self):
        # Storage in use on the satellites that are working: a failed one's is not the cluster's.
        dead = self.run.dead()
        self.peak_mb = max(self.peak_mb, sum(self.run.used_mb(s) for s in self.run.order if s not in dead))

    def due(self):
        for item in self.plan:
            if item['done_s'] is not None or self.run.time_s < self.start_s + item['at_s']:
                continue
            if item['kind'] != 'restart':
                self.run.inject_fault(item['kind'], item['target'], item['duration_s'])
            elif any(fault['kind'] == 'node' and fault['target'] == item['target'] for fault in self.run.faults):
                self.run.restart(item['target'], recovered=item['recovered'])
            # A satellite that was brought back by hand before its restart has nothing to restart.
            item['done_s'] = self.run.time_s

    def follow(self):
        """Whether the story has been told by now. Kept to what the run shows, with anything worth
        remembering on the way."""
        return False

    def planned(self, kind, target):
        return next((item['done_s'] for item in self.plan if item['kind'] == kind and item['target'] == target), None)

    def events(self, kind, **match):
        return [event for event in self.run.events if event['type'] == kind
                and all(event.get(key) == value for key, value in match.items())]

    def copies(self, datum_id):
        """The living satellites that hold a datum, other than the one that holds its original."""
        datum = self.run.data[datum_id]
        return [holder for holder in datum['holders'] if holder != datum['origin'] and holder not in self.run.dead()]

    # ---- judging
    def judge(self):
        """The checks as they stand, how long the story took and how long until it was whole again."""
        return [], None, None

    def digest(self):
        events = list(self.run.events)
        if len(events) != self.run.event_total:
            raise ValueError('임무 기록이 잘렸습니다.')
        text = json.dumps(events, sort_keys=True, ensure_ascii=False, separators=(',', ':'))
        return hashlib.sha256(text.encode('utf-8')).hexdigest()

    def entry(self):
        checks, duration, recovery = self.judge()
        return {'id': self.id, **{field: SCENARIOS[self.id][field] for field in FIELDS},
                'passed': all(check['passed'] for check in checks),
                'start_s': self.start_s, 'duration_s': duration, 'recovery_s': recovery,
                'stored_mb': round(self.peak_mb, 1), 'sent_mb': round(sum(self.run.carried_mb.values()), 1),
                'checks': checks, 'events': self.run.event_total, 'digest': self.digest()}

    def live(self):
        """The story as the 위성 시뮬레이션 shows it at this step. A check that has not come true is
        waited for while the story goes on, and failed once it is over."""
        checks, duration, recovery = self.judge()
        finished = self.finished
        passed = all(check['passed'] for check in checks)
        return {'id': self.id, **SCENARIOS[self.id], 'state': 'passed' if finished and passed else 'failed' if finished
                else 'running', 'start_s': self.start_s, 'horizon_s': self.start_s + HORIZON_S, 'told_s': self.told_s,
                'plan': [{key: value for key, value in item.items() if key != 'done_s'} | {'done': item['done_s'] is not None}
                         for item in self.plan],
                'checks': [{**check, 'status': 'pass' if check['passed'] else 'fail' if finished else 'waiting'} for check in checks],
                'duration_s': duration, 'recovery_s': recovery, 'stored_mb': round(self.peak_mb, 1),
                'sent_mb': round(sum(self.run.carried_mb.values()), 1)}


# ---- the missions
class _BasicFlow(Mission):
    targets = (JEJU,)

    def image(self):
        return next((datum for datum in self.run.data.values() if datum['origin'] == 'SAT-A'
                     and datum['target_id'] == JEJU['id'] and datum['scene'] is not None), None)

    def follow(self):
        image = self.image()
        return image is not None and image['delivered_s'] is not None and len(self.copies(image['id'])) >= 2

    def judge(self):
        image = self.image()
        landed = self.events('data.delivered', data=image['id']) if image else []
        station = {item['id']: item['name'] for item in self.run.config['stations']}
        checks = [_check('결과가 지상국에 도착', bool(landed), f'{station.get(landed[0]["station"], landed[0]["station"])} 수신'
                         if landed else '영상 없음' if image is None else '미도착')]
        copies = self.copies(image['id']) if image else []
        checks.append(_check('사본 2개 이상 유지', len(copies) >= 2,
                             f'사본 {len(copies)}개' + (f', {", ".join(NAMES[h] for h in copies)}' if copies else '')))
        prefix = image['hash'][:8] if image else ''
        checks.append(_check('해시 일치', bool(landed) and landed[0]['hash_match'] is True,
                             '지상 미전달' if not landed else f'sha256 {prefix} 일치' if landed[0]['hash_match'] else f'sha256 {prefix} 불일치'))
        duration = image['delivered_s'] - image['created_s'] if image and image['delivered_s'] is not None else None
        return checks, duration, None


class _UrgentFirst(Mission):
    targets = (JEJU,)

    def functions(self):
        return ClusterFunctions(watch={JEJU['id']}, urgent=self.priority)

    def seed(self):
        self.waiting = [self.run.seed(['SAT-D'], SCENE_MB, origin='SAT-A') for _ in range(3)]

    def alert(self):
        return next((datum for datum in self.run.data.values() if datum['source'] is not None), None)

    def follow(self):
        found = self.alert()
        return bool(found) and all(self.run.data[d]['delivered_s'] is not None for d in [found['id'], *self.waiting])

    def judge(self):
        run, found = self.run, self.alert()
        order = [event['data'] for event in self.events('data.delivered')
                 if found and event['data'] == found['id'] or event['data'] in self.waiting]
        first = found is not None and found['id'] in order and all(order.index(found['id']) < order.index(d)
                                                                    for d in self.waiting if d in order)
        if found is None or found['id'] not in order:
            said = '경보 미전달'
        else:
            normal = _ranks([order.index(d) + 1 for d in self.waiting if d in order])
            missing = sum(1 for d in self.waiting if d not in order)
            said = ', '.join(part for part in (f'경보 {order.index(found["id"]) + 1}번째', normal and f'일반 {normal}',
                                               missing and f'일반 {missing}건 미전달') if part)
        checks = [_check('경보가 일반 데이터보다 먼저 도착', first, said)]
        image = run.data.get(found['source']) if found else None
        kept = image is not None and 'SAT-A' in image['holders'] and 'SAT-A' not in run.dead()
        checks.append(_check('영상 원본은 궤도에 보관', kept,
                             '영상 없음' if image is None else f'원본 {NAMES["SAT-A"]} 보관' if kept else f'원본 {NAMES["SAT-A"]}에 없음'))
        duration = found['delivered_s'] - found['created_s'] if found and found['delivered_s'] is not None else None
        return checks, duration, None


class _LinkCut(Mission):
    def functions(self):
        return ClusterFunctions(reroute=self.reroute)

    def seed(self):
        self.datum = self.run.seed(['SAT-A'], SCENE_MB, target_id=JEJU['id'])
        self.plan_fault(CUT_AFTER_S, 'link', 'SAT-A|SAT-B', CUT_S)

    def follow(self):
        return self.run.data[self.datum]['delivered_s'] is not None

    def judge(self):
        run, datum, cut = self.run, self.datum, self.planned('link', 'SAT-A|SAT-B')
        lost = sum(1 for d in run.data.values() if d['lost'])
        held = 'SAT-A' in run.data[datum]['holders']
        checks = [_check('원본 손실 없음', held and not lost,
                         f'원본 {NAMES["SAT-A"]} 보관, 손실 {lost}건' if held else f'원본 {NAMES["SAT-A"]}에 없음, 손실 {lost}건')]
        arrived = [event['time_s'] for event in self.events('data.replicated', data=datum, target='SAT-D')
                   + self.events('data.forwarded', data=datum, target='SAT-D')]
        recovery = min(arrived) - cut if cut is not None and arrived else None
        checks.append(_check('우회 전송 30 s 이내 (목표)', recovery is not None and recovery <= 30.0,
                             '미도착' if recovery is None else _seconds(recovery), '30 s 이내'))
        landed = self.events('data.delivered', data=datum)
        prefix = run.data[datum]['hash'][:8]
        checks.append(_check('해시 일치', bool(landed) and landed[0]['hash_match'] is True,
                             '지상 미전달' if not landed else f'sha256 {prefix} 일치' if landed[0]['hash_match'] else f'sha256 {prefix} 불일치'))
        duration = landed[0]['time_s'] - cut if cut is not None and landed else None
        return checks, duration, recovery


class _NodeFailure(Mission):
    targets = (JEJU,)

    def functions(self):
        return ClusterFunctions(rereplicate=self.rereplicate)

    def seed(self):
        self.original = self.run.seed(['SAT-A', 'SAT-B', 'SAT-C'], SCENE_MB, target_id=JEJU['id'], delivered=True)
        self.waiting = self.run.seed(['SAT-D'], SCENE_MB, origin='SAT-A')
        self.recovered = None
        self.plan_fault(0.0, 'node', 'SAT-B', DOWN_S)
        self.plan_restart(RESTART_AFTER_S, 'SAT-B', recovered=False)

    def follow(self):
        if self.recovered is None and len(self.copies(self.original)) >= 2:
            self.recovered = self.run.time_s
        restarted = self.planned('restart', 'SAT-B')
        return self.recovered is not None and restarted is not None and self.run.data[self.waiting]['delivered_s'] is not None

    def judge(self):
        failed, now = self.planned('node', 'SAT-B'), self.copies(self.original)
        checks = [_check('사본 2개 회복', self.recovered is not None and len(now) >= 2,
                         f'사본 {len(now)}개' + (f', {", ".join(NAMES[h] for h in now)}' if now else ''))]
        recovery = self.recovered - failed if self.recovered is not None else None
        checks.append(_check('장애에서 재구성까지 60 s 이내 (목표)', recovery is not None and recovery <= 60.0,
                             '미회복' if recovery is None else _seconds(recovery), '60 s 이내'))
        lost = sum(1 for d in self.run.data.values() if d['lost'])
        analysed = sum(1 for event in self.events('data.analysed') if event['time_s'] > failed)
        landed = sum(1 for event in self.events('data.delivered') if event['time_s'] > failed)
        checks.append(_check('작업 중단 없음', not lost and analysed + landed > 0,
                             f'손실 {lost}건, 장애 뒤 분석 {analysed}건, 지상 전달 {landed}건'))
        duration = self.told_s - failed if self.told_s is not None else None
        return checks, duration, recovery


STORIES = {'n1': _BasicFlow, 'n2': _UrgentFirst, 'a1': _LinkCut, 'a3': _NodeFailure}


def begin(mission_id, run_id=None, priority=True, reroute=True, rereplicate=True):
    """A mission at its start, to be told step by step. `priority`, `reroute` and `rereplicate`
    switch off the cluster rule a story depends on (n2, a1, a3), to show that its check then fails."""
    if mission_id not in STORIES:
        raise ValueError(f'모르는 임무: {mission_id}')
    return STORIES[mission_id](mission_id, run_id, priority=priority, reroute=reroute, rereplicate=rereplicate)


def play(mission_id, priority=True, reroute=True, rereplicate=True):
    """Play one mission once, to the end."""
    mission = begin(mission_id, priority=priority, reroute=reroute, rereplicate=rereplicate)
    while not mission.finished:
        mission.run.step()
        mission.advance()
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
