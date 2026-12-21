"""MUMT 임무 수행 in the dashboard process: one run at a time, paced here.

The run owns the state (digital_twin/runtime/mumt/run.py). This file chooses what it carries
out, starts and stops it and keeps it at the chosen speed:
- a plan saved on the planning screen (or a shipped example), routed by the stand-in planner
  (user_application/mumt_mission/standin_planner.py);
- or a DSS_KU run whose planner already wrote the routes: its run folder copied under the
  workspace (`mumt/runs/<name>`, the folder holding `SBC3` or `SBC3` itself), carried out as is.
In DSS_KU the SIM was told by 0903 which mission plan to load and by 0803 when to move on to the
next mission; here those are control('load') and control('next') (ADR 20261119_mumt_domain).

Steps run on a worker thread so the server keeps answering at 30x; the page reads the last
snapshot the worker left, never the run itself.
"""
import asyncio
import math
import threading
import time
from pathlib import Path

from user_application.mumt_mission.plan_payload import read_run_folder
from user_application.mumt_mission.standin_decision import StandinDecision, attack_candidates
from user_application.mumt_mission.standin_planner import plan_routes

TICK_S = 0.1
SPEEDS = (1, 2, 5, 10, 30)
# 30x is 45 steps of 1/15 s every 0.1 s. A batch may take more when the run is behind, but the
# backlog never grows past a second of wall time: the run slows down instead of freezing the
# server.
MAX_STEPS_PER_TICK = 120
MAX_BEHIND_S = 1.0
# The operator decides, as DSS_KU's pilot did, unless the run is left to go on by itself:
# - at the end of each collaborative base mission: go on to the next one, or fly it again
#   (DSS_KU's 협업기저임무 완료 prompt, 0503 then 0803);
# - a little after a UAV starts following a target: which option (DSS_KU's 임무 옵션 선택,
#   0701 then 0702).
# The run never stops for a question, as DSS_KU's SIM did not: the aircraft at a finished
# mission's end wait there flying, and while an option waits for approval the speed is held
# down to real time (SIM_REPLAN_HOLD_SPEED 1.0), for at most ten minutes
# (SIM_REPLAN_HOLD_APPROVAL_TIMEOUT_SEC 600).
HOLD_SPEED = 1
HOLD_TIMEOUT_S = 600.0
MODES = ('operator', 'auto')
ASK_EVERY_STEPS = 15
DECIDE_AFTER_TRACK_S = 5.0
REASK_AFTER_S = 120.0
CHOICES = {'mission': ('next', 'repeat'), 'done': ('ok',), 'options': ('attack', 'avoid', 'observe', 'keep')}
COMMANDS = ('hold', 'resume', 'rtb')
GROUND_NODE_DEG = 1e-4
GROUND_NODES_MAX = 400_000


class CachedGround:
    """ground(lat, lon) in metres above sea level, bilinear between nodes 1e-4 degrees apart, each
    node read from the terrain once. The run asks for the same few square kilometres many times a
    step (terrain clearance, camera rays, lines of sight); the terrain package answers each
    point with a file read. A cell's four corners are kept together, so a call is one lookup."""

    def __init__(self, sample):
        self.sample, self.nodes, self.cells, self.lock = sample, {}, {}, threading.Lock()

    def _node(self, i, j):
        key = (i, j)
        value = self.nodes.get(key)
        if value is None:
            height = self.sample(i * GROUND_NODE_DEG, j * GROUND_NODE_DEG)
            value = float(height) if height is not None and math.isfinite(height) else math.nan
            with self.lock:
                if len(self.nodes) >= GROUND_NODES_MAX:
                    self.nodes.clear()
                    self.cells.clear()
                self.nodes[key] = value
        return value

    def _cell(self, i, j):
        corners = (self._node(i, j), self._node(i, j + 1), self._node(i + 1, j), self._node(i + 1, j + 1))
        if any(math.isnan(value) for value in corners):
            near = [value for value in corners if not math.isnan(value)]
            cell = (None, sum(near) / len(near) if near else None)
        else:
            cell = (corners, None)
        self.cells[(i, j)] = cell
        return cell

    def __call__(self, lat, lon):
        y, x = float(lat) / GROUND_NODE_DEG, float(lon) / GROUND_NODE_DEG
        i, j = math.floor(y), math.floor(x)
        corners, fallback = self.cells.get((i, j)) or self._cell(i, j)
        if corners is None:
            return fallback
        fy, fx = y - i, x - j
        return (corners[0] * (1 - fx) + corners[1] * fx) * (1 - fy) + (corners[2] * (1 - fx) + corners[3] * fx) * fy


def _point(coordinate):
    if not isinstance(coordinate, dict):
        return None
    try:
        lat = float(coordinate.get('latitude', coordinate.get('Latitude')))
        lon = float(coordinate.get('longitude', coordinate.get('Longitude')))
    except (TypeError, ValueError):
        return None
    if not (math.isfinite(lat) and math.isfinite(lon)):
        return None
    altitude = coordinate.get('altitude', coordinate.get('Altitude'))
    return {'latitude': lat, 'longitude': lon, 'altitude': float(altitude) if isinstance(altitude, (int, float)) else None}


def plan_view(payload):
    """What the map draws of a loaded plan, once: each aircraft's routes in order, the missions'
    lines and areas, and the reference points."""
    index = payload.get('pathMissionIndex') or {}
    routes = []
    for path in payload.get('flightPaths') or []:
        entry = index.get(path.get('pathID')) or index.get(str(path.get('pathID'))) or {}
        aircraft = path.get('aircraftID') or entry.get('aircraftID')
        waypoints = path.get('waypointList') or path.get('uavWaypointList') or path.get('lahWaypointList') or []
        points = [point for point in (_point(waypoint.get('coordinate')) for waypoint in waypoints if isinstance(waypoint, dict)) if point]
        if aircraft is None or len(points) < 1:
            continue
        routes.append({'aircraftID': int(aircraft), 'unmanned': int(aircraft) >= 4, 'pathID': path.get('pathID'),
                       'inputMissionID': entry.get('inputMissionID'), 'order': entry.get('order', 0), 'points': points})
    routes.sort(key=lambda route: (route['aircraftID'], route['order']))
    missions = []
    for plan in payload.get('inputMissionPlans') or []:
        for mission in (plan or {}).get('inputMissionList') or []:
            detail = mission.get('missionDetail') or {}
            missions.append({
                'inputMissionID': mission.get('inputMissionID'), 'inputMissionType': mission.get('inputMissionType'),
                'lines': [{'width': line.get('width') or 0, 'points': [p for p in map(_point, line.get('coordinateList') or []) if p]}
                          for line in detail.get('lineList') or []],
                'areas': [{'isHole': bool(area.get('isHole')), 'points': [p for p in map(_point, area.get('coordinateList') or []) if p]}
                          for area in detail.get('areaList') or []]})
    reference = {
        'takeOver': [{'aircraftID': entry.get('aircraftID'), **(_point(entry.get('coordinate')) or {})}
                     for entry in payload.get('takeOverInfoList') or [] if _point(entry.get('coordinate'))],
        'handOver': [{'aircraftID': entry.get('aircraftID'), **(_point(entry.get('coordinate')) or {})}
                     for entry in payload.get('handOverInfoList') or [] if _point(entry.get('coordinate'))],
        'rtb': [point for point in map(_point, payload.get('rtbCoordinateList') or []) if point]}
    return {'routes': routes, 'missions': missions, 'reference': reference}


# Display models kept on this computer only, beside the DSS_KU runs (workspace/mumt/models).
# DSS_KU drew the LAH with a UH-60 model whose terms forbid offering it as a download on its own,
# so it is not in the repository: a copy here is shown on this dashboard's pages, nothing more,
# and without it the page draws the library's helicopter.
LOCAL_MODELS = {'lah': ('uh60_blackhawk', 'model.glb')}


def _new_run(**options):
    # Imported when the first run is made, so a dashboard without it still starts.
    from digital_twin.runtime.mumt.run import MumtRun
    return MumtRun(**options)


class MumtSession:
    def __init__(self, planning, runs_directory, *, ground=None, run_factory=_new_run, clock=time.monotonic):
        self.planning, self.runs_directory = planning, Path(runs_directory)
        self.ground = CachedGround(ground) if ground is not None else None
        self.run_factory, self.clock = run_factory, clock
        # What DSS_KU's decision processes did after a detection (standin_decision.py).
        self.decision = StandinDecision()
        self.mode, self.prompt, self.prompt_seq, self.hold_until = 'operator', None, 0, None
        self.followed_since, self.asked, self.ended = {}, {}, False
        self.run, self.source, self.view = None, None, None
        self.latest, self.revision = None, 0
        self.playing, self.speed = False, 5
        self.debt, self.last_tick, self.task = 0.0, None, None
        self.lock = asyncio.Lock()
        self.state_lock = threading.Lock()

    # ---- what can be carried out
    def _run_folders(self):
        if not self.runs_directory.is_dir():
            return []
        found = []
        for folder in sorted(self.runs_directory.iterdir()):
            if not folder.is_dir():
                continue
            sbc3 = folder / 'SBC3' if (folder / 'SBC3').is_dir() else folder
            if (sbc3 / 'MissionPlan').is_dir():
                found.append((folder.name, sbc3))
        return found

    def sources(self):
        plans = [{'key': row['key'], 'name': row['name'], 'kind': 'example' if str(row['key']).startswith('example:') else 'saved'}
                 for row in self.planning.list()]
        runs = [{'key': f'run:{name}', 'name': name, 'kind': 'run'} for name, _folder in self._run_folders()]
        return {'schema_version': 1, 'sources': plans + runs}

    def model_file(self, kind):
        """The local display model for an aircraft kind ('lah'), or None."""
        entry = LOCAL_MODELS.get(kind)
        if entry is None:
            return None
        path = self.runs_directory.parent / 'models' / entry[0] / entry[1]
        return path if path.is_file() else None

    def models(self):
        return {'schema_version': 1, **{kind: f'/api/mumt/run/models/{kind}.glb' if self.model_file(kind) else None
                                        for kind in LOCAL_MODELS}}

    def _payload(self, key):
        if not isinstance(key, str) or not key:
            raise ValueError('수행할 임무를 고르세요.')
        if key.startswith('run:'):
            folder = dict(self._run_folders()).get(key[4:])
            if folder is None:
                raise ValueError('실행 기록을 찾을 수 없습니다.')
            payload = read_run_folder(folder)
            return key[4:], payload, payload.get('targets') or []
        record = self.planning.records.read(key)
        documents = record['documents']
        payload = plan_routes(documents['0201'], documents['0203'], ground=self.ground)
        return record['name'], payload, (documents.get('TargetInfo') or {}).get('targetList') or []

    # ---- what is shown
    def _state(self):
        if self.run is None:
            return 'empty'
        if self.run.finished:
            return 'finished'
        if self.playing:
            return 'running'
        return 'paused' if self.run.sim_time_s > 0 else 'ready'

    def status(self):
        snapshot = dict(self.latest or {'agentStateList': [], 'targetList': []})
        run = {key: value for key, value in snapshot.items() if key not in ('agentStateList', 'targetList')}
        run.update(state=self._state(), speed=self.speed, speeds=list(SPEEDS), revision=self.revision,
                   key=(self.source or {}).get('key'), planName=(self.source or {}).get('name'),
                   mode=self.mode, prompt=self.prompt, waiting=self.prompt is not None,
                   holdSpeed=HOLD_SPEED if self._held() else None, canRepeat=hasattr(self.run, 'repeat_mission'))
        return {'schema_version': 1, 'run': run, 'agentStateList': snapshot['agentStateList'], 'targetList': snapshot['targetList']}

    def plan(self):
        return {'schema_version': 1, 'revision': self.revision, **(self.view or {'routes': [], 'missions': [], 'reference': {}})}

    # ---- the run
    def _keep(self):
        """The snapshot the page reads, taken after the run changed (under the state lock)."""
        self.latest = self.run.snapshot() if self.run is not None else None

    def _decide(self):
        """Left to go on by itself: the orders DSS_KU's decision loop would have given by now."""
        if self.mode != 'auto' or self.run is None or self.latest is None or not hasattr(self.run, 'assign_attack'):
            return
        if self.decision.after(self.run, self.latest):
            self._keep()

    # ---- the operator's questions
    def _open(self, prompt):
        self.prompt_seq += 1
        self.prompt = {'id': self.prompt_seq, **prompt}
        # Only an approval holds the speed down; a finished mission waits at full speed.
        self.hold_until = self.clock() + HOLD_TIMEOUT_S if prompt['kind'] == 'options' else None

    def _held(self):
        return self.prompt is not None and self.hold_until is not None and self.clock() < self.hold_until

    def effective_speed(self):
        """The speed the run goes at: the chosen one, or real time while an approval is awaited."""
        return min(self.speed, HOLD_SPEED) if self._held() else self.speed

    def _options(self, snapshot, target):
        """What the operator may do about a followed target, the way DSS_KU's options read: a
        name, whether it is recommended, and which way it moves survival, time and imagery."""
        candidates = attack_candidates(snapshot, target, self.decision.last_shooter)
        options = []
        if candidates:
            shooter, distance = candidates[0]
            options.append({'id': 'attack', 'name': '공격 특화', 'recommend': True, 'shooter': shooter, 'distanceM': round(distance),
                            'effects': {'survival': -1, 'time': -1, 'recognition': 0}})
        options.append({'id': 'avoid', 'name': '공격 배제', 'recommend': not candidates,
                        'effects': {'survival': 1, 'time': 1, 'recognition': 0}})
        options.append({'id': 'observe', 'name': '정찰 특화', 'recommend': False,
                        'effects': {'survival': 0, 'time': -1, 'recognition': 1}})
        return options

    def _ask(self):
        """The question the operator would be asked now, if any. True when one was opened."""
        snapshot, run = self.latest, self.run
        if self.mode != 'operator' or self.prompt is not None or snapshot is None or run is None:
            return False
        if run.finished:
            if not self.ended:
                self.ended = True
                self._open({'kind': 'done'})
                return True
            return False
        missions = snapshot.get('inputMissionIDs') or []
        current = snapshot.get('currentInputMissionID')
        if snapshot.get('missionComplete'):
            index = missions.index(current) if current in missions else -1
            self._open({'kind': 'mission', 'missionID': current, 'index': index + 1, 'count': len(missions),
                        'last': index + 1 >= len(missions)})
            return True
        now = float(snapshot.get('simTimeS') or 0.0)
        followed = {}
        for agent in snapshot.get('agentStateList') or []:
            following = ((agent.get('unmannedInfo') or {}).get('targetFollowing') or {}).get('targetID')
            if following:
                followed.setdefault(int(following), int(agent['aircraftID']))
        for target_id in [key for key in self.followed_since if key not in followed]:
            del self.followed_since[target_id]
        targets = {int(target['targetID']): target for target in snapshot.get('targetList') or [] if 'targetID' in target}
        for target_id, watcher in followed.items():
            target = targets.get(target_id)
            if target is None or int(target.get('isDestroyed') or 0) or target.get('assignedTo'):
                continue
            since = self.followed_since.setdefault(target_id, now)
            if now - since < DECIDE_AFTER_TRACK_S or now - self.asked.get(target_id, -REASK_AFTER_S) < REASK_AFTER_S:
                continue
            self.asked[target_id] = now
            self._open({'kind': 'options', 'targetID': target_id, 'targetType': target.get('targetType'), 'trackedBy': watcher,
                        'options': self._options(snapshot, target)})
            return True
        return False

    def _answer(self, choice):
        prompt, run = self.prompt, self.run
        with self.state_lock:
            if prompt['kind'] == 'mission':
                if choice == 'next':
                    run.next_mission()
                elif not hasattr(run, 'repeat_mission'):
                    raise ValueError('이 실행에서는 임무를 다시 수행할 수 없습니다.')
                else:
                    run.repeat_mission()
            elif prompt['kind'] == 'options':
                target_id = prompt['targetID']
                if choice == 'attack' and self.decision.attack(run, self.latest, target_id) is None:
                    raise ValueError('지금 공격할 수 있는 편대기가 없습니다.')
                if choice == 'avoid' and not run.ignore_target(target_id):
                    raise ValueError('이 표적은 지금 바꿀 수 없습니다.')
                # 정찰 특화 and 현재 임무 유지 leave the UAV following; asked again later if it still is.
            self.prompt, self.hold_until = None, None
            self._keep()
            self._ask()

    def _load(self, key):
        try:
            name, payload, targets = self._payload(key)
            run = self.run_factory(ground=self.ground, auto_advance=self.mode == 'auto')
            run.load(payload, name=name, targets=targets)
        except (KeyError, IndexError, TypeError, AttributeError) as error:
            # A plan whose documents are malformed is refused, not a server error.
            raise ValueError('이 계획은 수행할 수 없습니다.') from error
        view = plan_view(payload)
        points = [point for route in view['routes'] for point in route['points']]
        geoid = getattr(self.planning, 'geoid', None)
        if points and geoid is not None:
            view['geoidM'] = geoid(sum(p['latitude'] for p in points) / len(points), sum(p['longitude'] for p in points) / len(points))
        with self.state_lock:
            self.run, self.view = run, view
            self.source = {'key': key, 'name': name}
            self.revision += 1
            self._forget()
            self._keep()

    def _forget(self):
        """A new or rewound run: no question open, nothing asked yet."""
        self.decision.reset()
        self.prompt, self.hold_until, self.followed_since, self.asked, self.ended = None, None, {}, {}, False

    def _advance(self, steps):
        with self.state_lock:
            done = 0
            while done < steps:
                # A pause stops the batch in flight too. A question does not: the aircraft fly on.
                if not self.playing or self.run is None or self.run.finished:
                    break
                chunk = min(ASK_EVERY_STEPS, steps - done)
                for _ in range(chunk):
                    if self.run.finished:
                        break
                    self.run.step()
                done += chunk
                self._keep()
                self._decide()
                # A question just asked ends the batch, so the next one goes at the held speed.
                if self._ask():
                    break

    def _change(self, action):
        with self.state_lock:
            if action == 'reset':
                self.run.reset()
                self._forget()
            elif action == 'next':
                if self.prompt is not None and self.prompt['kind'] == 'mission':
                    self.prompt, self.hold_until = None, None
                self.run.next_mission()
            self._keep()

    def _command(self, aircraft, kind):
        with self.state_lock:
            if not self.run.command(aircraft, kind):
                raise ValueError('이 기체에는 지금 그 명령을 줄 수 없습니다.')
            self._keep()

    def _set_mode(self, mode):
        with self.state_lock:
            self.mode = mode
            if self.run is not None and hasattr(self.run, 'auto_advance'):
                self.run.auto_advance = mode == 'auto'
            # Left to go on alone, an open question is answered the way it would go by itself.
            if mode == 'auto' and self.prompt is not None:
                if self.prompt['kind'] == 'mission':
                    self.run.next_mission()
                self.prompt, self.hold_until = None, None
            self._keep()

    def _ensure_loop(self):
        if self.task is None or self.task.done():
            self.last_tick = None
            self.task = asyncio.create_task(self._loop())

    async def _loop(self):
        try:
            while self.playing and self.run is not None:
                started = self.clock()
                elapsed = 0.0 if self.last_tick is None else min(1.0, max(0.0, started - self.last_tick))
                self.last_tick = started
                step_s, speed = self.run.STEP_S, self.effective_speed()
                self.debt = min(self.debt + elapsed * speed, speed * MAX_BEHIND_S)
                steps = min(MAX_STEPS_PER_TICK, int(self.debt / step_s))
                if steps:
                    await asyncio.to_thread(self._advance, steps)
                    self.debt = max(0.0, self.debt - steps * step_s)
                if self.run is None or self.run.finished:
                    self.playing = False
                    break
                # The next tick comes TICK_S after this one began: a long batch is not followed
                # by a full wait as well.
                await asyncio.sleep(max(0.01, TICK_S - (self.clock() - started)))
        finally:
            self.last_tick = None

    async def control(self, action, value=None):
        async with self.lock:
            if action == 'load':
                self.playing, self.debt = False, 0.0
                await asyncio.to_thread(self._load, value)
            elif action == 'play':
                if self.run is None:
                    raise ValueError('수행할 임무를 먼저 고르세요.')
                if self.run.finished:
                    await asyncio.to_thread(self._change, 'reset')
                self.playing, self.debt = True, 0.0
                self._ensure_loop()
            elif action == 'pause':
                self.playing = False
            elif action == 'speed':
                if value not in SPEEDS:
                    raise ValueError(f'배속은 {", ".join(map(str, SPEEDS))} 가운데 하나입니다.')
                self.speed = value
            elif action in ('reset', 'next'):
                if self.run is None:
                    raise ValueError('수행할 임무를 먼저 고르세요.')
                if action == 'reset':
                    self.playing, self.debt = False, 0.0
                await asyncio.to_thread(self._change, action)
            elif action == 'mode':
                if value not in MODES:
                    raise ValueError('진행 방식은 operator 또는 auto입니다.')
                await asyncio.to_thread(self._set_mode, value)
            elif action == 'command':
                # DSS_KU's forced commands (0802): 임무 대기, 임무 복귀, 귀환.
                order = value if isinstance(value, dict) else {}
                if self.run is None or not hasattr(self.run, 'command'):
                    raise ValueError('수행할 임무를 먼저 고르세요.')
                if order.get('kind') not in COMMANDS:
                    raise ValueError('모르는 명령입니다.')
                await asyncio.to_thread(self._command, order.get('aircraft'), order['kind'])
            elif action == 'answer':
                answer = value if isinstance(value, dict) else {}
                if self.prompt is None or answer.get('id') != self.prompt['id']:
                    raise ValueError('이미 지난 질문입니다.')
                if answer.get('choice') not in CHOICES[self.prompt['kind']]:
                    raise ValueError('고를 수 없는 답입니다.')
                await asyncio.to_thread(self._answer, answer['choice'])
            else:
                raise ValueError('모르는 동작입니다.')
            return self.status()

    async def close(self):
        self.playing = False
        if self.task is not None:
            self.task.cancel()
