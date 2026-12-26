"""Composition and lifecycle of the SDC verification environment in the dashboard process.

One run at a time, paced here: as fast as asked while every satellite is simulated, at
wall-clock speed as soon as any satellite's operating functions run on an execution target
(an engineering model or a verification PC), because that target computes in real time.
The run owns the state (solutions/satellite/verification/runtime/run.py); this file starts and stops it,
carries views out to the targets and commands back in, and puts the two together for
display: which satellite is run by what, and how the line to each target is doing.

A run is either 자유 운용, the configuration 궤도 설계 applied with the stand-in rules, or one of
the scenarios the twin computes (solutions/satellite/mission_simulation/missions.py): its story's run on
the four satellite cluster, told here one step at a time as it is watched, with the faults its
plan brings at their times. A scenario's run ends where its story is told.
"""
import asyncio
import copy
import logging
import time
import uuid

from communication.sdc_link import OperationsLink
from solutions.satellite.verification.runtime.run import SdcRun
from solutions.satellite.mission_simulation import missions
from solutions.satellite.mission_simulation.configuration import default_configuration, target_address, validate

TICK_S = 0.1
STEPS_PER_TICK = 240
STEPS_AT_ONCE = 40  # some 4 ms: between them the server answers others
SPEEDS = (1, 10, 60, 300, 1200)
# 자유 운용 runs hours of an orbit; a scenario's story is told within a minute or two and is watched as it goes.
FREE_SPEED, SCENARIO_SPEED = 60, 1


def new_run_id():
    return f'SDC-{time.strftime("%Y%m%dT%H%M%SZ", time.gmtime())}-{uuid.uuid4().hex[:6]}'


class SdcSession:
    def __init__(self, audit=lambda *args, **kwargs: None, clock=time.monotonic):
        self.audit, self.clock = audit, clock
        # 자유 운용's configuration, the one 궤도 설계 reads and applies; `mission` is the scenario
        # being told instead, or None.
        self.config = default_configuration()
        self.mission = None
        self.run = SdcRun(self.config, new_run_id())
        self.links = {}
        self.playing, self.speed = False, FREE_SPEED
        self.debt, self.last_tick = 0.0, None
        self.task = None
        self.lock = asyncio.Lock()
        self.notes = []

    # ---- what is shown
    def note(self, text):
        self.notes = [*self.notes[-19:], {'at_unix_ms': int(time.time() * 1000), 'message': text}]
        self.audit('sdc', message=text)

    def realtime(self):
        return bool(self.links)

    def target_facts(self):
        links = list(self.links.values())
        return {'bound': len(links), 'sent': sum(link.sent for link in links),
                'missing': sum(link.missing for link in links),
                'latencies_ms': [value for link in links for value in link.latencies_ms]}

    def status(self):
        sources = {identifier: link.kind for identifier, link in self.links.items()}
        snapshot = self.run.snapshot(sources)
        snapshot['run'].update(state='finished' if self.run.finished else 'running' if self.playing else 'paused'
                               if self.run.sequence else 'ready',
                               speed=1 if self.realtime() else self.speed, realtime=self.realtime(), speeds=list(SPEEDS))
        snapshot['bindings'] = [link.describe() for _identifier, link in sorted(self.links.items())]
        snapshot['verification'] = self.run.verify(self.target_facts())
        snapshot['notes'] = list(self.notes)
        snapshot['scenarios'] = missions.choices()
        snapshot['scenario_run'] = self.mission.live() if self.mission else None
        return snapshot

    def configuration(self):
        return copy.deepcopy(self.config)

    def record(self):
        """The run's record as one document: what was run, what happened, how it was judged."""
        configuration = self.configuration() if self.mission is None else copy.deepcopy(self.run.config)
        return {'schema_version': 1, 'run_id': self.run.run_id, 'configuration': configuration,
                'scenario_run': self.mission.live() if self.mission else None,
                'sim_time_s': self.run.time_s, 'utc': self.run.utc(), 'events': list(self.run.events),
                'events_recorded': len(self.run.events), 'events_total': self.run.event_total,
                'verification': self.run.verify(self.target_facts()),
                'bindings': [{key: value for key, value in link.describe().items()
                              if key not in ('last_input', 'last_result', 'last_injected')} for link in self.links.values()]}

    # ---- the run
    def _begin(self, scenario):
        """A new run: of a scenario's story, or of 자유 운용's configuration with None."""
        if scenario is None:
            self.mission, self.run = None, SdcRun(self.config, new_run_id())
            return
        self.mission = missions.begin(scenario, run_id=new_run_id())
        self.run = self.mission.run
        for identifier, link in self.links.items():
            if identifier in self.run.order:
                self.run.config['bindings'][identifier] = {'kind': link.kind, 'host': link.host, 'port': link.port}

    def _ending(self):
        if self.mission is None:
            return '실행 종료'
        checks, _duration, _recovery = self.mission.judge()
        story = missions.SCENARIOS[self.mission.id]
        return f'{story["no"]} {story["name"]} {"완주" if all(check["passed"] for check in checks) else "미완주"}'

    async def choose(self, scenario):
        """Start over from a scenario, by its id in missions.SCENARIOS, or from 자유 운용 with None.
        A scenario keeps the targets of the satellites it has, and lets the others go; 자유 운용
        goes back to the targets its configuration names."""
        async with self.lock:
            if scenario is not None and scenario not in missions.SCENARIOS:
                raise ValueError('모르는 시나리오입니다.')
            self.playing, self.debt = False, 0.0
            self.speed = FREE_SPEED if scenario is None else SCENARIO_SPEED
            self._begin(scenario)
            wanted = self.run.config['bindings']
            for identifier in [identifier for identifier in self.links if identifier not in wanted]:
                await self.links.pop(identifier).close()
            for identifier, target in wanted.items():
                await self._bind(identifier, target)
            story = missions.SCENARIOS.get(scenario)
            self.note(f'시나리오 선택: {story["no"]} {story["name"]}' if story else '자유 운용 선택')
            return self.status()

    def _ensure_loop(self):
        if self.task is None or self.task.done():
            self.last_tick = None
            self.task = asyncio.create_task(self._loop())

    async def configure(self, config):
        """A new configuration makes a new run. Targets it no longer names are let go."""
        async with self.lock:
            merged = validate(config)
            self.playing, self.debt = False, 0.0
            if self.mission is not None:
                self.mission, self.speed = None, FREE_SPEED
            self.config = merged
            self.run = SdcRun(merged, new_run_id())
            wanted = merged['bindings']
            for identifier in [identifier for identifier in self.links if identifier not in wanted]:
                await self.links.pop(identifier).close()
            for identifier, target in wanted.items():
                await self._bind(identifier, target)
            self.note(f'실행 구성 적용: 위성 {len(self.run.order)}기, 실행 대상 {len(self.links)}개')
            return self.status()

    async def control(self, action, value=None):
        async with self.lock:
            if action == 'start':
                if self.run.finished:
                    raise ValueError('끝난 실행입니다. 초기화한 뒤 시작하세요.')
                self.playing, self.debt, self.last_tick = True, 0.0, None
                self._ensure_loop()
                self.note('실행 시작' + (' (실시간 동기화)' if self.realtime() else ''))
            elif action == 'pause':
                self.playing = False
                self.note('일시정지')
            elif action == 'step':
                count = 1 if value is None else value
                if isinstance(count, bool) or not isinstance(count, int) or not 1 <= count <= 1000:
                    raise ValueError('단계 수: 1~1000이어야 합니다.')
                self.playing = False
                was = self.run.finished
                self._steps(count)
                if self.mission is not None and self.run.finished and not was:
                    self.note(self._ending())
            elif action == 'speed':
                if value not in SPEEDS:
                    raise ValueError(f'배속: {SPEEDS} 가운데 하나여야 합니다.')
                self.speed = value
            elif action == 'reset':
                self.playing, self.debt = False, 0.0
                self._begin(self.mission.id if self.mission else None)
                self.note('초기화')
            else:
                raise ValueError('모르는 동작입니다.')
            return self.status()

    def _step(self):
        """One step of the run, with commands from the targets in and views to them out."""
        incoming, answered = {}, {}
        for identifier, link in self.links.items():
            results = link.take_results()
            if results:
                incoming[identifier] = [(result['commands'], link.kind) for result in results]
                answered[identifier] = results
        views = self.run.step(frozenset(self.links), incoming)
        if self.mission is not None:
            self.mission.advance()
            if self.mission.done:
                # The run ends where its story is told.
                self.run.duration_s = min(self.run.duration_s, self.run.time_s)
        for identifier, results in answered.items():
            for result, outcome in zip(results, self.run.outcomes.get(identifier, ())):
                self.links[identifier].acknowledge(result['seq'], outcome)
        for identifier, view in views.items():
            self.links[identifier].send_input(view)

    def _steps(self, count):
        """Up to `count` steps, until the run is finished. With every satellite simulated they are one call."""
        if not self.links:
            (self.run.advance if self.mission is None else self.mission.tell)(count)
            return
        for _ in range(count):
            if self.run.finished:
                break
            self._step()

    async def _loop(self):
        while True:
            await asyncio.sleep(TICK_S)
            now = self.clock()
            elapsed, self.last_tick = (0.0 if self.last_tick is None else now - self.last_tick), now
            if not self.playing:
                continue
            async with self.lock:
                try:
                    self.debt += elapsed * (1 if self.realtime() else self.speed)
                    steps = min(STEPS_PER_TICK, int(self.debt // self.run.step_s))
                    # A page left in the background must not come back to an hour of catching up.
                    self.debt = min(self.debt - steps * self.run.step_s, self.run.step_s)
                    while steps > STEPS_AT_ONCE and not self.run.finished:
                        self._steps(STEPS_AT_ONCE)
                        steps -= STEPS_AT_ONCE
                        await asyncio.sleep(0)
                    self._steps(steps)
                    if self.run.finished:
                        self.playing = False
                        self.note(self._ending())
                except Exception as error:
                    # The run stands where it failed, and says so: the loop itself goes on for the next start.
                    self.playing, self.debt = False, 0.0
                    logging.getLogger(__name__).exception('a step of the satellite run failed')
                    self.note(f'계산 오류로 일시정지: {str(error) or type(error).__name__}')

    async def fault(self, kind, target, duration_s):
        async with self.lock:
            fault = self.run.inject_fault(kind, target, duration_s)
            self.note(f'장애 주입 {fault["id"]}: {kind} {target} {duration_s}s')
            return self.status()

    async def clear_fault(self, fault_id):
        async with self.lock:
            if not self.run.clear_fault(fault_id):
                raise ValueError('그런 장애가 없습니다.')
            return self.status()

    # ---- execution targets
    async def _bind(self, satellite, target):
        held = self.links.get(satellite)
        if held and (held.kind, held.host, held.port) == (target['kind'], target['host'], target['port']):
            return held
        if held:
            await held.close()
        link = OperationsLink(satellite, target['kind'], target['host'], target['port'], on_event=self.note)
        self.links[satellite] = link
        link.open()
        return link

    async def bind(self, satellite, kind, host, port):
        async with self.lock:
            if satellite not in self.run.order:
                raise ValueError('그런 위성이 없습니다.')
            if kind not in ('em', 'sw'):
                raise ValueError('실행 대상 종류: em 또는 sw여야 합니다.')
            host, port = target_address(host, port)
            target = {'kind': kind, 'host': host, 'port': port}
            # A scenario's satellites are its own: 자유 운용's configuration is left as it was.
            if self.mission is None:
                self.config['bindings'][satellite] = target
            self.run.config['bindings'][satellite] = dict(target)
            await self._bind(satellite, target)
            self.note(f'{satellite} 실행 대상 지정: {kind.upper()} {host}:{port}')
            return self.status()

    async def unbind(self, satellite):
        async with self.lock:
            link = self.links.pop(satellite, None)
            if self.mission is None:
                self.config['bindings'].pop(satellite, None)
            self.run.config['bindings'].pop(satellite, None)
            if link:
                await link.close()
                self.note(f'{satellite} 실행 대상 해제')
            return self.status()

    async def inject(self, satellite, changes):
        """Send one view to a target with values set by hand. The answer is shown and never
        carried out: it is a bench check of the target, not part of the run."""
        async with self.lock:
            link = self.links.get(satellite)
            if link is None:
                raise ValueError('이 위성에는 실행 대상이 지정되어 있지 않습니다.')
            if not isinstance(changes, dict):
                raise ValueError('주입 값이 객체가 아닙니다.')
            view = copy.deepcopy(self.run.view(satellite))
            for key, value in changes.items():
                if key in ('battery_soc', 'storage_used_mb', 'next_ground_contact_s'):
                    if value is not None and (isinstance(value, bool) or not isinstance(value, (int, float)) or not 0 <= value <= 1e7):
                        raise ValueError(f'{key}: 0 이상의 수여야 합니다.')
                elif key in ('sunlit', 'compute_busy', 'ground_in_view'):
                    if not isinstance(value, bool):
                        raise ValueError(f'{key}: 참 또는 거짓이어야 합니다.')
                elif key != 'scene':
                    raise ValueError(f'주입할 수 없는 항목: {key}')
            for key in ('battery_soc', 'sunlit'):
                if key in changes:
                    view['satellite'][key] = changes[key]
            for key in ('compute_busy', 'storage_used_mb'):
                if key in changes:
                    view['resources'][key] = changes[key]
            if 'next_ground_contact_s' in changes:
                view['next_ground_contact_s'] = changes['next_ground_contact_s']
            if changes.get('ground_in_view') and self.config['stations']:
                station = self.config['stations'][0]['id']
                view['links'] = [link_ for link_ in view['links'] if link_['to'] != station]
                view['links'].append({'to': station, 'kind': 'ground', 'available': True, 'delay_ms': 4.0, 'loss': 0.01,
                                      'capacity_mbps': self.config['parameters']['communication']['ground_capacity_mbps'],
                                      'range_km': 1200.0})
            scene = changes.get('scene')
            if scene is not None:
                if not isinstance(scene, dict):
                    raise ValueError('scene: 객체여야 합니다.')
                cloud, objects, size = scene.get('cloud_fraction', 0.2), scene.get('objects', 3), scene.get('size_mb', 150.0)
                for name, value, high in (('cloud_fraction', cloud, 1), ('objects', objects, 1000), ('size_mb', size, 1e5)):
                    if isinstance(value, bool) or not isinstance(value, (int, float)) or not 0 <= value <= high:
                        raise ValueError(f'scene.{name}: 0~{high} 사이의 수여야 합니다.')
                view['data'].append({'id': 'INJ-00001', 'size_mb': size, 'created_s': view['sim_time_s'], 'target_id': 'INJECTED',
                                     'state': 'raw', 'replicas': [], 'moving': False, 'copying': False, 'delivered': False,
                                     'scene': {'content': 'standin_descriptor', 'cloud_fraction': cloud, 'objects': int(objects)}})
            sequence = link.send_input(view, injected=True)
            if sequence is None:
                raise ValueError('실행 대상이 연결되어 있지 않습니다.')
            self.note(f'{satellite} 상태 주입 송신 #{sequence}')
            return {'seq': sequence, 'binding': link.describe()}

    async def close(self):
        self.playing = False
        task, self.task = self.task, None
        if task:
            task.cancel()
            await asyncio.gather(task, return_exceptions=True)
        for link in list(self.links.values()):
            await link.close()
        self.links = {}
